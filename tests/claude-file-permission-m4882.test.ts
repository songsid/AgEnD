import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { claudeFilePermission as dialog } from "../src/backend/claude-file-permission.js";
import { answerRemoteCard, type RemoteCardIo } from "../src/remote-card-answer.js";
import { SELECTION_REQUEST_MAX } from "../src/selection-card.js";
import { remoteCardPrompt } from "../src/remote-card-prompt.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/claude-${name}.pane.txt`, import.meta.url), "utf8");
const frame = (op: string) => pane("2.1.353-m4882-" + op);
const read = dialog.remoteCard!;
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function launch(skipPermissions: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "agend-m4882-"));
  dirs.push(dir);
  vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
  const backend = new ClaudeCodeBackend(dir);
  backend.buildCommand({ instanceName: "test", workingDirectory: dir, mcpServers: {}, skipPermissions } as Parameters<typeof backend.buildCommand>[0]);
  return backend;
}

describe("M-4882 Claude manual file permissions", () => {
  it("omits the manual file dialog when the table is read without a launch", () => {
    expect(ClaudeCodeBackend.prototype.getRuntimeDialogs.call(null)).not.toContain(dialog);
  });
  it.each(["ro", "edit", "new", "overwrite"])("holds %s without any automatic key and offers the complete choices", op => {
    const p = frame(op);
    const backend = launch(false);
    const dialogs = backend.getRuntimeDialogs();
    const active = dialogs.filter(d => d.isActive ? d.isActive(p) : d.pattern.test(p));
    expect(active[0]).toBe(dialog);
    expect(active.filter(d => !d.holdOnly)).toEqual([]);
    expect(dialog).toMatchObject({ humanOnly: true, holdOnly: true, inputBlocked: true, blocksDelivery: true, interactionKind: "permission", keys: [] });
    expect(launch(true).getRuntimeDialogs()).not.toContain(dialog);
    const card = read(p)!;
    expect(card).toMatchObject({ humanOnly: true, webOnly: true, noSkip: true, cursor: 0, freeText: false });
    expect(dialog.requestIdentity!(p)).toBe(card.identity);
    const prompt = remoteCardPrompt("test", card);
    expect(prompt.choices.map(c => c.action)).toEqual(["opt-1", "opt-2", "opt-3"]);
    expect(prompt.message).toContain(op === "new" ? "../out/new.txt" : "/out/notes.txt");
    expect(prompt.message).toContain(op === "ro" ? "allow reading from /tmp/out during this session"
      : "switch to accept edits (auto-approve file edits and common file commands) for this session; Yes, and always allow access to /tmp/out for this session (shift+tab)");
    expect(prompt.message).not.toContain("API Usage Billing");
    expect(dialog.isActive!(p + "\n❯ ")).toBe(false);
    expect(read(p + "\n❯ ")).toBeNull();
  });
  it("also recognizes the original outside Read and the audited 353 pane", () => {
    for (const name of ["2.1.346-read-outside-prompt", "2.1.353-m4821-read-outside-card"]) {
      expect(read(pane(name).replaceAll("\n", "\r\n"))).toMatchObject({ humanOnly: true, cursor: 0 });
    }
  });
  it("holds changed, ambiguous and incomplete choices without buttons", () => {
    const p = frame("ro");
    for (const bad of [p.replace("1. Yes", "1. Always"), p.replace("   3.", " ❯ 3."), p.replace("❯ 1.", "  1."),
      p.replace("allow reading", "allow writing"), p.slice(p.indexOf(" Read(/tmp/out")), p.replace("   3. No", ""), p.replace("notes.txt)", "…txt)"), p.replace("Read(/tmp/out/notes.txt)", "…")]) {
      expect(dialog.isActive!(bad)).toBe(true);
      expect(read(bad)).toBeNull();
    }
  });
  it.each([
    ["clipped Read grant", frame("ro").replace("reading from /tmp/out", "reading from /tmp/…")],
    ["clipped Edit grant", frame("edit").replace("access to /tmp/out", "access to /tmp/…")],
    ["clipped Edit path", frame("edit").replace("../out/", "../…/")],
    ["clipped Create path", frame("new").replace("../out/", "../…/")],
    ["clipped Overwrite path", frame("overwrite").replace("../out/", "../…/")],
    ["non-diff preview row", frame("edit").replace(" 2 +TWO", "  … omitted lines")],
    ["oversized pane", frame("ro").padStart(SELECTION_REQUEST_MAX + 1, "x")],
  ])("holds a %s without keys or a card", (_, screen) => {
    const active = launch(false).getRuntimeDialogs().filter(d => d.isActive ? d.isActive(screen) : d.pattern.test(screen));
    expect(active[0]).toBe(dialog);
    expect(active[0]).toMatchObject({ holdOnly: true, blocksDelivery: true, inputBlocked: true, humanOnly: true, keys: [] });
    expect(active[0]!.remoteCard!(screen)).toBeNull();
    expect(active.filter(d => !d.holdOnly)).toEqual([]);
  });
  it("binds the path, diff and folder, and stops before Enter if the request changes mid-walk", async () => {
    const base = frame("edit");
    const id = read(base)!.identity;
    for (const changed of [base.replace("../out/", "../other/"), base.replace("+TWO", "+THREE"), base.replace("access to /tmp/out", "access to /tmp/other")])
      expect(read(changed)!.identity).not.toBe(id);
    const at = (n: number) => base.replace("❯ 1.", "  1.").replace(`   ${n}. `, ` ❯ ${n}. `);
    expect(read(at(2))!.identity).toBe(id);
    for (const changed of [true, false]) {
      let screen = base, time = 0;
      const keys: string[] = [];
      const io: RemoteCardIo = {
        locked: fn => fn(), read: async () => screen, sleep: async () => {}, now: () => time += 50, paste: async () => false,
        key: async key => {
          keys.push(key);
          screen = key === "Enter" ? "" : changed ? at(2).replace("+TWO", "+THREE") : at(keys.length + 1);
          return true;
        },
      };
      await answerRemoteCard(io, read, id, { kind: "option", n: 3 });
      expect(keys).toEqual(changed ? ["Down"] : ["Down", "Down", "Enter"]);
    }
  });
});
