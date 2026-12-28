import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { claudeSafeguardError } from "../src/claude-safeguards.js";
import { inspectSafeguardTurn, cutSafeguardTurn, readSafeguardHold, saveSafeguardHold } from "../src/claude-safeguard-recovery.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function setup(kind = "message") {
  const dir = mkdtempSync(join(tmpdir(), "claude-stop-"));
  dirs.push(dir);
  const text = readFileSync(join(import.meta.dirname, "fixtures/claude-safeguards-6086", "2.1.358-" + kind + ".jsonl"), "utf8");
  const lines = text.trim().split("\n").map(line => JSON.parse(line));
  const hold = claudeSafeguardError(lines.at(-1))!;
  const path = join(dir, hold.session + ".jsonl");
  const prefix = JSON.stringify({ type: "assistant", message: { role: "assistant", content: "前一則" } }) + "\n";
  lines.splice(1, 0, { ...lines[0], isMeta: true, uuid: "internal" });
  const all = prefix + lines.map(line => JSON.stringify(line)).join("\n") + "\n";
  writeFileSync(path, all);
  return { dir, path, all, prefix, hold, lines };
}

it.each(["message", "switch-stop"])("rewinds %s at the original user UUID and preserves a private byte-exact backup", kind => {
  const { dir, path, all, prefix, hold } = setup(kind);
  saveSafeguardHold(dir, hold);
  const turn = inspectSafeguardTurn(dir, path, hold);
  expect(turn.promptText).toBe("CAPTURE6086 synthetic greeting");
  const backup = cutSafeguardTurn(dir, turn, hold);
  expect(statSync(backup).mode & 0o777).toBe(0o600);
  expect(readFileSync(backup, "utf8")).toBe(all);
  expect(readFileSync(path, "utf8")).toBe(prefix);
  expect(readSafeguardHold(dir)).toEqual({ ...hold, backup });
  expect(() => cutSafeguardTurn(dir, turn, hold)).toThrow();
});

it("refuses a stale stopped file, a later input, or pane-only evidence", () => {
  const { dir, path, all, hold, lines } = setup();
  saveSafeguardHold(dir, hold);
  expect(() => inspectSafeguardTurn(dir, path, { ...hold, paneOnly: true })).toThrow();
  const turn = inspectSafeguardTurn(dir, path, hold);
  const later = JSON.stringify(lines[0]) + "\n";
  appendFileSync(path, later);
  expect(() => cutSafeguardTurn(dir, turn, hold)).toThrow();
  expect(() => inspectSafeguardTurn(dir, path, hold)).toThrow();
  expect(readFileSync(path, "utf8")).toBe(all + later);
});

it("rejects another project, symlinks and a changed refusal link", () => {
  const { dir, path, hold, all, lines } = setup();
  expect(() => inspectSafeguardTurn(join(dir, "other"), path, hold)).toThrow();
  writeFileSync(path, all.replace(lines[0].uuid, "changed"));
  expect(() => inspectSafeguardTurn(dir, path, hold)).toThrow();
  rmSync(path);
  symlinkSync(join(dir, "copy"), path);
  writeFileSync(join(dir, "copy"), all);
  expect(() => inspectSafeguardTurn(dir, path, hold)).toThrow();
});

it("announces once, blocks every paste while held, and restores silently after restart", async () => {
  const { dir, hold } = setup();
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const create = () => new Daemon("worker", { working_directory: dir, backend: "claude-code",
    restart_policy: { max_retries: 0 }, context_guardian: { grace_period_ms: 600000 } } as any,
    dir, false, undefined, undefined, { child: () => logger } as any) as any;
  const d = create(), notice = vi.fn();
  d.on("claude_safeguard_stop", notice);
  d.holdClaudeSafeguard(hold);
  d.holdClaudeSafeguard(hold);
  expect(notice).toHaveBeenCalledTimes(1);
  const restarted = create();
  restarted.on("claude_safeguard_stop", notice);
  restarted.holdClaudeSafeguard(hold);
  expect(notice).toHaveBeenCalledTimes(1);
  expect(restarted.claudeSafeguardIssue()).toEqual(hold);
  expect(restarted.notAcceptingReason()).toContain(hold.model);
  const pasteBuffer = vi.fn();
  restarted.tmux = { pasteBuffer };
  expect(await restarted.submitSystemPaste("hello", "startup")).toBe(false);
  expect(await restarted.paneReadinessForDelivery("w")).toBe("dialog");
  expect(await restarted.finishSafeguardRecovery(hold.id, hold.session, "hello", () => false)).toBe(false);
  expect(pasteBuffer).not.toHaveBeenCalled();
  expect(readSafeguardHold(dir)).toEqual(hold);
});

it("keeps the same persisted stop actionable after restart and backs up Claude's final cost-state", () => {
  const { dir, path, all, prefix, hold } = setup();
  saveSafeguardHold(dir, hold);
  const cost = (totalDuration: number) => JSON.stringify({ type: "cost-state", sessionId: hold.session, totalDuration }) + "\n";
  appendFileSync(path, cost(3214));
  const restored = readSafeguardHold(dir)!;
  const before = inspectSafeguardTurn(dir, path, restored);
  appendFileSync(path, cost(4163));
  const backup = cutSafeguardTurn(dir, before, restored);
  expect(readFileSync(backup, "utf8")).toBe(all + cost(3214) + cost(4163));
  expect(readFileSync(path, "utf8")).toBe(prefix);
});

it("rejects an admin action for a different stop even if the transcript has not moved", () => {
  const { dir, path, all, hold } = setup();
  saveSafeguardHold(dir, hold);
  const before = inspectSafeguardTurn(dir, path, readSafeguardHold(dir)!);
  const next = { ...hold, id: "12345678-1234-4234-8234-123456789abc" };
  saveSafeguardHold(dir, next);
  expect(() => cutSafeguardTurn(dir, before, hold)).toThrow("Stale safeguard action");
  expect(readSafeguardHold(dir)).toEqual(next);
  expect(readFileSync(path, "utf8")).toBe(all);
});

it.each(["user", "assistant", "unknown", "foreign"])("refuses %s appended after the restart inspection", kind => {
  const { dir, path, all, hold, lines } = setup();
  saveSafeguardHold(dir, hold);
  const before = inspectSafeguardTurn(dir, path, readSafeguardHold(dir)!);
  const row = kind === "user" ? lines[0] : kind === "assistant" ? { type: "assistant", message: { role: "assistant", content: "later" } } : { type: kind === "foreign" ? "cost-state" : kind,
    sessionId: kind === "foreign" ? "other" : hold.session, totalDuration: 4163 };
  const tail = JSON.stringify(row) + "\n";
  appendFileSync(path, tail);
  expect(() => cutSafeguardTurn(dir, before, hold)).toThrow();
  expect(readSafeguardHold(dir)).toEqual(hold);
  expect(readFileSync(path, "utf8")).toBe(all + tail);
});

it.each(["shrink", "rewrite"])("rejects a %s even with the same refusal UUID intact", kind => {
  const { dir, path, all, hold } = setup();
  const cost = JSON.stringify({ type: "cost-state", sessionId: hold.session, totalDuration: 3214 }) + "\n";
  appendFileSync(path, cost);
  saveSafeguardHold(dir, hold);
  const before = inspectSafeguardTurn(dir, path, hold);
  const changed = kind === "shrink" ? all : all + cost.replace("3214", "9999");
  writeFileSync(path, changed);
  expect(() => cutSafeguardTurn(dir, before, hold)).toThrow("Changed transcript");
  expect(readFileSync(path, "utf8")).toBe(changed);
  expect(readSafeguardHold(dir)).toEqual(hold);
});
