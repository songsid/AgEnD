import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { CodexBackend, codexAppServerDisconnected } from "../src/backend/codex.js";
import { CODEX_HUMAN_REVIEWER } from "../src/windows-cli-providers.js";
import { persistentNativeArguments } from "../src/runtime-pane-native.js";

// M-4286: codex 0.174.0 → 0.175.0, captured on loopback mocks (tests/fixtures/codex-audit-0175/README.md).
const home = mkdtempSync(join(tmpdir(), "codex-0175-fixtures-"));
writeFileSync(join(home, "config.toml"), "");
const backend = new CodexBackend(join(home, "missing-instance"));
(backend as any).isolatedCodexHome = home;
(backend as any).sharedCodexHome = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
const versions = ["01740", "01750"];
const frame = (v: string, name: string) => readFileSync(new URL(`./fixtures/codex-audit-0175/${v}/${name}.pane.txt`, import.meta.url), "utf8");
const active = (d: any, pane: string) => {
  if (d.isActive) return d.isActive(pane);
  d.pattern.lastIndex = 0;
  return d.pattern.test(pane);
};
const matching = (pane: string) => backend.getErrorPatterns().filter(p => { p.pattern.lastIndex = 0; return p.pattern.test(pane); });
function reading(pane: string) {
  const dialogs = (ds: readonly any[]) => ds.filter(d => active(d, pane)).map(d => ({ description: d.description, keys: d.keys, hold: !!d.holdOnly }));
  return {
    ready: backend.getReadyPattern().test(pane), busy: backend.getBusyPattern().test(pane),
    deliverable: backend.isDeliveryInputReadyPane(pane), redraw: backend.isPeriodicRedrawIdlePane(pane),
    stable: backend.isStableUnknownLayoutIdlePane(pane), disconnected: codexAppServerDisconnected(pane),
    resume: backend.getInputUnavailableTransients().some(d => d.isActive(pane)),
    runtime: dialogs(backend.getRuntimeDialogs()), startup: dialogs(backend.getStartupDialogs()),
    errors: [...new Set(matching(pane).map(p => p.type))].sort(),
  };
}
const surfaces = ["idle", "turn-idle", "busy", "near-suppressed", "usage", "ws-credits", "ws-credits-dismissed", "ws-spend", "ws-spend-dismissed",
  "e401", "e500", "capacity", "model-not-found", "compact", "resume-loading", "resumed", "resumed-turn", "app-server-killed", "trust", "plain-dir",
  "rate-picker", "rate-dismissed", "rate-picker-80", "approval-prompt", "approval-escaped", "approval-bypass", "new-worktree-picker",
  "status-ask", "status-approve-for-me", "status-resume-no-pin", "status-resume-pin-user", "status-new", "status-bypass",
  "update-picker-150", "update-picker-80"];
const updateDialog = () => backend.getRuntimeDialogs().find(d => d.description === "Codex startup update-available picker")!;

describe("Codex 0.174 versus 0.175: captured mock-provider surfaces", () => {
  it("keeps session identities and profile paths synthetic", () => {
    let checked = 0;
    for (const v of versions) {
      const dir = new URL(`./fixtures/codex-audit-0175/${v}/`, import.meta.url);
      for (const name of readdirSync(dir).filter(n => n.endsWith(".txt"))) {
        const raw = readFileSync(new URL(name, dir), "utf8");
        const visible = stripVTControlCharacters(raw);
        for (const match of visible.matchAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu)) {
          expect(match[0], `${v}/${name}`).toBe(`00000000-0000-7000-8000-000000000${v === "01740" ? "174" : "175"}`);
        }
        expect(visible, `${v}/${name}`).not.toMatch(/\/(?:home|Users)\/[^\s/]+|[A-Za-z]:\\Users\\|~\/Projects|codex-audit-0175/);
        expect(visible.replace(/\s/g, ""), `${v}/${name}`).not.toContain("AgEnD-agend-");
        expect(raw, `${v}/${name}`).not.toContain("\u001b]");
        checked++;
      }
    }
    expect(checked).toBe(70);
  });

  it.each(surfaces)("%s keeps the same detector reading", name => {
    expect(reading(frame("01750", name))).toEqual(reading(frame("01740", name)));
  });

  it("has positive idle proof while busy, loading and prompts keep their own guards", () => {
    for (const v of versions) {
      expect(reading(frame(v, "idle"))).toMatchObject({ ready: true, busy: false, deliverable: true, resume: false, disconnected: false });
      expect(reading(frame(v, "busy")).busy).toBe(true);
      expect(reading(frame(v, "resume-loading"))).toMatchObject({ ready: false, deliverable: false, resume: true });
      // The human approval prompt and the /new worktree picker take no delivery; AgEnD presses nothing on them.
      for (const name of ["approval-prompt", "new-worktree-picker"]) {
        const r = reading(frame(v, name));
        expect(r.deliverable, `${v}/${name}`).toBe(false);
        expect(r.runtime.filter(d => !d.hold), `${v}/${name}`).toEqual([]);
      }
      for (const name of surfaces) expect(codexAppServerDisconnected(frame(v, name)), `${v}/${name}`).toBe(false);
    }
  });
});

describe("Codex approvals reviewer (M-4286)", () => {
  // Captured /status → Configuration on a loopback mock: identical on 0.174 and 0.175.
  it.each([
    ["status-ask", "Ask for approval"], ["status-approve-for-me", "Approve for me"], ["status-resume-no-pin", "Approve for me"],
    ["status-resume-pin-user", "Ask for approval"], ["status-new", "Ask for approval"], ["status-bypass", "Full Access"],
  ])("%s shows %s on both versions", (name, permissions) => {
    for (const v of versions) expect(stripVTControlCharacters(frame(v, name)), `${v}/${name}`).toContain(permissions);
  });

  it("pins the human reviewer on the Linux on-request launch, not on bypass", () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-0175-cmd-")), work = mkdtempSync(join(tmpdir(), "codex-0175-work-"));
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), "codex-0175-shared-"));
    try {
      const config = (skipPermissions: boolean) => ({ workingDirectory: work, instanceDir: dir, instanceName: "audit-codex", mcpServers: {}, skipPermissions, skipResume: true });
      const ask = new CodexBackend(dir).buildCommand(config(false));
      expect(ask).toContain(` --sandbox workspace-write --ask-for-approval on-request -c 'approvals_reviewer="user"' `);
      const bypass = new CodexBackend(dir).buildCommand(config(true));
      expect(bypass).toContain("--dangerously-bypass-approvals-and-sandbox");
      expect(bypass).not.toContain("approvals_reviewer");
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous;
      for (const d of [dir, work]) rmSync(d, { recursive: true, force: true });
    }
  });

  it("every Linux launch shape, resume included, carries the same approval value", () => {
    const source = readFileSync(new URL("../src/backend/codex.ts", import.meta.url), "utf8");
    const launches = [...source.matchAll(/`\$\{this\.binaryPath\}[^`]*`/g)].map(m => m[0]);
    expect(launches.filter(l => /\bresume\b/.test(l)).length).toBeGreaterThanOrEqual(3);
    for (const l of launches) expect(l, l).toMatch(/ \$\{approvalFlag\}`$/);
  });

  it.each([false, true])("pins the human reviewer on the Windows native pane (resume=%s)", resume => {
    const args = persistentNativeArguments({ cli: "codex", sandbox: "workspace-write", cwd: "C:\\work", ...(resume ? { sessionId: "00000000-0000-7000-8000-000000000175" } : {}) } as any);
    const at = args.indexOf(CODEX_HUMAN_REVIEWER);
    expect(at).toBeGreaterThan(0);
    expect(args[at - 1]).toBe("-c");
    expect(args.slice(args.indexOf("--ask-for-approval"), args.indexOf("--ask-for-approval") + 2)).toEqual(["--ask-for-approval", "on-request"]);
    expect(CODEX_HUMAN_REVIEWER).toBe('approvals_reviewer="user"');
  });
});

describe("Codex installer picker (M-4286)", () => {
  it("the current picker gets the update dialog (Escape, blocks delivery) as well as the generic hold", () => {
    for (const v of versions) for (const name of ["update-picker-150", "update-picker-80"]) {
      const pane = frame(v, name), r = reading(pane);
      expect(r.deliverable, `${v}/${name}`).toBe(false);
      expect(r.runtime.map(d => d.description), `${v}/${name}`).toEqual(["Codex startup update-available picker", "Codex interactive selection needs human input"]);
      expect(updateDialog().keys).toEqual(["Escape"]);
      expect(updateDialog().blocksDelivery).toBe(true);
      const d = updateDialog(); d.pattern.lastIndex = 0;
      expect(d.pattern.test(pane), `${v}/${name} pre-filter`).toBe(true);
    }
  });

  it("still recognises the 0.153-era picker", () => {
    expect(updateDialog().isActive!(readFileSync(new URL("./fixtures/codex-update-picker.pane.txt", import.meta.url), "utf8"))).toBe(true);
  });

  const real = frame("01750", "update-picker-150");
  it.each([
    ["Enter-only footer", (p: string) => p.replace("enter continue · esc skip", "enter continue")],
    ["no release notes row", (p: string) => p.replace(/^.*Release notes:.*$/m, "")],
    ["another release URL", (p: string) => p.replace("/releases/latest", "/releases/tag/x")],
    ["no version arrow", (p: string) => p.replace(/Update available · \S+ → \S+/, "Update available")],
    ["option 2 renamed", (p: string) => p.replace("2. Skip", "2. Skip it")],
    ["option 3 missing", (p: string) => p.replace(/^.*3\. Skip until next version.*$/m, "")],
    ["option 1 missing", (p: string) => p.replace(/^.*1\. Update now.*$/m, "")],
    ["two cursors", (p: string) => p.replace("  2. Skip", "› 2. Skip")],
    ["no cursor", (p: string) => p.replace("› 1. Update now", "  1. Update now")],
    ["quoted above the composer", (p: string) => `${p}\n› Ask Codex to do anything\n`],
    ["an unindented row inside the options", (p: string) => p.replace("  2. Skip", "agent text\n  2. Skip")],
    // Prism #5019 review: the block must be contiguous, with one cursor, and option 1 must be exactly the installer row.
    ["a composer between the release notes and option 1", (p: string) => p.replace(/(Release notes:.*\n)/, "$1› Ask Codex to do anything\n")],
    ["a composer between the header and the release notes", (p: string) => p.replace(/(Update available · .*\n)/, "$1› Ask Codex to do anything\n")],
    ["text between the release notes and option 1", (p: string) => p.replace(/(Release notes:.*\n)/, "$1  something else\n")],
    ["an indented second cursor as option 1's continuation", (p: string) => p.replace(/(1\. Update now.*\n)/, "$1  › A separate action\n")],
    ["a second cursor below the options", (p: string) => p.replace(/(3\. Skip until next version.*\n)/, "$1› stray\n")],
    ["arbitrary text after Update now", (p: string) => p.replace("1. Update now (runs `npm install -g @openai/codex`)", "1. Update now and also delete the repo")],
    ["a second backticked command in option 1", (p: string) => p.replace("(runs `npm install -g @openai/codex`)", "(runs `npm install -g @openai/codex`) then `rm x`")],
    ["a wrapped continuation carrying a second cursor", (p: string) => p.replace("› 1. Update now (runs `npm install -g @openai/codex`)", "› 1. Update now (runs `npm install -g\n  › @openai/codex`)")],
    ["the sole cursor on a wrapped continuation (Prism, 7512e970)", (p: string) => p.replace("› 1. Update now (runs `npm install -g @openai/codex`)", "  1. Update now (runs `npm install -g\n  › @openai/codex`)")],
    ["a wrapped continuation that is a numbered row", (p: string) => p.replace("› 1. Update now (runs `npm install -g @openai/codex`)", "› 1. Update now (runs `npm install -g\n  4. @openai/codex`)")],
    ["two commands inside one (runs …)", (p: string) => p.replace("(runs `npm install -g @openai/codex`)", "(runs `npm install -g @openai/codex` and `rm -rf x`)")],
    ["option 2 not directly above option 3", (p: string) => p.replace("  2. Skip\n", "  2. Skip\n\n")],
    ["option 1 wrapped past four rows", (p: string) => p.replace("› 1. Update now (runs `npm install -g @openai/codex`)", "› 1. Update now (runs\n  `npm\n  install\n  -g\n  @openai/\n  codex`)")],
  ])("does not press Escape on a near miss: %s", (_name, mutate) => {
    const pane = mutate(real);
    expect(pane).not.toBe(real);
    expect(updateDialog().isActive!(pane)).toBe(false);
  });

  it.each([1, 4])("a wrapped installer row (narrow pane, %i continuation rows) still reads as option 1", rows => {
    const tail = ["`npm", "install", "-g", "@openai/codex`)"];
    const head = "› 1. Update now (runs" + (rows === 1 ? " " + tail.slice(0, 3).join(" ") : "");
    const body = rows === 1 ? [tail[3]] : tail;
    const wrapped = real.replace("› 1. Update now (runs `npm install -g @openai/codex`)", [head, ...body.map(t => `  ${t}`)].join("\n"));
    expect(wrapped).not.toBe(real);
    expect(updateDialog().isActive!(wrapped)).toBe(true);
  });
});
