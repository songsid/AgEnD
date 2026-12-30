import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeProjectKey } from "../src/backend/claude-code.js";
import { confirmedLoss, instructionFileSizes, instructionLossState } from "../src/instruction-file-sizes.js";
import { WebNotices } from "../src/web-notices.js";

// Force failures even when the test account can read chmod 000 files.
const fault = vi.hoisted(() => ({ path: "", kind: "" }));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    lstatSync(path: string, ...args: unknown[]) {
      if (path === fault.path && fault.kind === "stat") throw Object.assign(new Error(), { code: "EACCES" });
      return Reflect.apply(fs.lstatSync, fs, [path, ...args]);
    },
    openSync(path: string, flags: number, mode?: number) {
      if (path === fault.path) {
        if (fault.kind === "open") throw Object.assign(new Error(), { code: "EACCES" });
        if (fault.kind === "changed") fs.appendFileSync(path, "x");
      }
      return fs.openSync(path, flags, mode);
    },
  };
});

let root: string, home: string, cwd: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-limits-"));
  home = join(root, "home");
  cwd = join(root, "project");
  mkdirSync(join(cwd, ".git"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function put(name: string, text: string, base = cwd) {
  const path = join(base, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
const scan = (backend: string, working_directory = cwd) => instructionFileSizes({ working_directory }, backend, { home });

it.each([
  ["codex", "AGENTS.md", 32768, "truncate"],
  ["antigravity", ".agents/AGENTS.md", 24000, "truncate"],
  ["opencode2", "AGENTS.md", 524288, "skip"],
  ["kiro-cli", ".kiro/steering/project.md", 40000, "guide"],
  ["claude-code", "MEMORY.md", 25600, "truncate"],
] as const)("checks %s below, near, at and over the limit", (backend, name, max, effect) => {
  const file = backend === "claude-code" ? join(home, "projects", claudeProjectKey(cwd), "memory", name) : join(cwd, name);
  const near = Math.ceil(max * 0.8);
  for (const [used, status] of [[near - 1, "ok"], [near, "near"], [max, "full"], [max + 1, "over"]] as const) {
    put(file, (backend === "kiro-cli" ? "字" : "x").repeat(used), "");
    const r = scan(backend);
    expect(r.files[0].budgets?.[0]).toMatchObject({ used, max, status, effect });
    expect(confirmedLoss(r)).toBe(status === "over" && effect !== "guide");
  }
});
it("counts the Claude index's last unterminated line and tracks rewrites", () => {
  const dir = join(home, "projects", claudeProjectKey(cwd), "memory");
  for (const [used, status] of [[160, "near"], [200, "full"], [201, "over"]] as const) {
    put("MEMORY.md", "a\r\n".repeat(used - 1) + "b", dir);
    expect(scan("claude-code").files[0].budgets?.[1]).toMatchObject({ used, status });
  }
  put("MEMORY.md", "x\n".repeat(200), dir);
  expect(confirmedLoss(scan("claude-code"))).toBe(false);
});
it("honours Codex precedence, project fallbacks and the shared budget separately from global rules", () => {
  put("config.toml", 'project_doc_max_bytes = 10\nproject_doc_fallback_filenames = ["docs.md"]', home);
  put("AGENTS.md", "global", home);
  put("AGENTS.md", "ignored ignored");
  put("AGENTS.override.md", "012345678");
  put("sub/docs.md", "xx");
  const r = scan("codex", join(cwd, "sub"));
  expect(r.files.map(x => x.bytes)).toEqual([6, 9, 2]);
  expect(r.files[2].budgets).toMatchObject([{ max: 1, status: "over" }, { shared: true, used: 11, max: 10 }]);
  expect(confirmedLoss(r)).toBe(true);
  put("sub/.codex/config.toml", "project_doc_max_bytes = 2000");
  expect(confirmedLoss(scan("codex", join(cwd, "sub")))).toBe(false);
});
it("counts always-on Kiro steering only, and keeps the total advisory", () => {
  for (const file of ["a", "b", "c"]) put(".kiro/steering/" + file + ".md", "a".repeat(35000));
  put(".kiro/steering/manual.md", "---\ninclusion: manual\n---\noptional");
  const r = scan("kiro-cli");
  expect(r.files).toHaveLength(3);
  expect(r.files[2].budgets?.[1]).toMatchObject({ shared: true, used: 105000, status: "over" });
  expect(confirmedLoss(r)).toBe(false);
});
it.each(["grok", "muse", "opencode", "claude-code"])("%s shows sizes only for unbounded project instructions", backend => {
  put(backend === "claude-code" ? "CLAUDE.md" : "AGENTS.md", "a".repeat(60000));
  put("soul.md", "b".repeat(70000));
  const report = scan(backend);
  expect(report.total).toBe(60000);
  expect(report.soulBytes).toBe(70000);
  expect(report.files[0].budgets).toBeUndefined();
  expect(confirmedLoss(report)).toBe(false);
});
it("keeps one private warning across a restart and re-arms on recovery", () => {
  const reopen = () => new WebNotices(join(root, "notices.json"), { warn() {} });
  const store = reopen();
  expect(store.instructionWarning("build", true, "loss")?.id).toBe(1);
  expect(reopen().instructionWarning("build", true, "loss")).toBeNull();
  reopen().instructionWarning("build", false, "");
  expect(reopen().instructionWarning("build", true, "loss")?.id).toBe(2);
});

it("counts Grok aliases and overlapping home/project paths once per physical file", () => {
  for (const name of ["AGENTS", "CLAUDE"]) {
    put(name + ".md", "abc");
    const alias = join(cwd, name[0] + name.slice(1).toLowerCase() + ".md");
    if (!existsSync(alias)) linkSync(join(cwd, name + ".md"), alias);
  }
  const report = instructionFileSizes({ working_directory: cwd }, "grok", { home: cwd });
  expect(report.files.map(f => f.label)).toEqual(["~/AGENTS.md", "CLAUDE.md"]);
  expect(report.total).toBe(6);
});
it("checks only the rule header for inclusion but budgets the full size above 512 KiB", () => {
  const body = "x".repeat(512 * 1024 + 1);
  put(".agents/rules/always.md", body);
  put(".agents/rules/manual.md", "---\ntrigger: manual\n---\n" + body);
  const report = scan("antigravity");
  expect(report.files).toMatchObject([{ bytes: body.length, budgets: [{ status: "over", max: 24000 }] }]);
  expect(confirmedLoss(report)).toBe(true);
});

it.each(["stat", "open", "changed"])("preserves the warning across a transient %s failure until confirmed recovery", kind => {
  const dir = join(home, "projects", claudeProjectKey(cwd), "memory");
  const check = () => {
    const lost = instructionLossState(scan("claude-code"));
    if (lost === undefined) return undefined;
    const store = new WebNotices(join(root, "notices.json"), { warn() {} });
    return store.instructionWarning("build", lost, "loss");
  };
  put("MEMORY.md", "a\n".repeat(201), dir);
  expect(check()?.id).toBe(1);
  // Change size to force a fresh measurement despite the stamp cache.
  put("MEMORY.md", "ab\n".repeat(201), dir);
  fault.path = join(dir, "MEMORY.md");
  fault.kind = kind;
  try { expect(check()).toBeUndefined(); }
  finally { fault.path = ""; }
  expect(check()).toBeNull();
  put("MEMORY.md", "b\n".repeat(200), dir);
  expect(check()).toBeNull();
  put("MEMORY.md", "b\n".repeat(201), dir);
  expect(check()?.id).toBe(2);
});

it.each([false, true])("omits the Kiro shared meter when a count is unknown (mixed=%s)", mixed => {
  put(".kiro/steering/a.md", "a".repeat(513 * 1024));
  if (mixed) put(".kiro/steering/b.md", "small");
  const { files } = scan("kiro-cli");
  expect(files).toHaveLength(mixed ? 2 : 1);
  expect(files[0].bytes).toBe(513 * 1024);
  expect(files.flatMap(f => f.budgets ?? []).some(b => b.shared)).toBe(false);
  if (mixed) expect(files[1].budgets).toMatchObject([{ used: 5, unit: "chars" }]);
});
