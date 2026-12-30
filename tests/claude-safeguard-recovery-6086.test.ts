import { appendFileSync, existsSync, mkdirSync, utimesSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { claudeProjectKey } from "../src/backend/claude-code.js";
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

function heldAgent(kind = "message") {
  const { dir, hold, all, lines } = setup(kind);
  saveSafeguardHold(dir, hold);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("worker", { working_directory: dir, backend: "claude-code",
    restart_policy: { max_retries: 0 }, context_guardian: { grace_period_ms: 600000 } } as any,
    dir, false, undefined, undefined, { child: () => logger } as any) as any;
  d.backend = { binaryName: "claude", modelObservationLaunch: () => ({ id: "launch", startedAt: Date.now() }) };
  d.processStatus = "running";
  d.claudeConfigDir = () => dir;
  const root = join(dir, "projects", claudeProjectKey(dir));
  mkdirSync(root, { recursive: true });
  const bind = (session: string, launch = "launch") => writeFileSync(join(dir, "statusline.json"), JSON.stringify({
    session_id: session, _agendLaunchId: launch, transcript_path: join(root, session + ".jsonl"),
  }));
  const path = join(root, hold.session + ".jsonl");
  writeFileSync(path, all);
  bind(hold.session);
  const changed = vi.fn();
  d.on("claude_safeguard_stop", changed);
  const released = (expected: string) => {
    expect(d.claudeSafeguardIssue()).toBeNull();
    expect(readSafeguardHold(dir)).toBeNull();
    expect(changed).toHaveBeenCalledExactlyOnceWith({ announce: false, released: true });
    expect(readFileSync(path, "utf8")).toBe(expected);
  };
  return { d, dir, bind, hold, lines, path, all, released };
}

it("a successful fresh launch releases the old hold before any statusline is written", async () => {
  const { d, dir, all, released } = heldAgent();
  rmSync(join(dir, "statusline.json"));
  d.skipResume = true;
  d.trySpawn = async () => true;
  d.backend.launchedConversation = () => "fresh";
  await d.spawnClaudeWindow();
  released(all);
});

it("Start a new session releases only on a different current-launch session", () => {
  const { d, bind, all, released, hold } = heldAgent("switch-stop");
  const other = "12345678-1234-4234-8234-123456789abc";
  bind(other, "previous");
  d.reconcileSafeguard();
  expect(d.claudeSafeguardIssue()).toEqual(hold);
  bind(other);
  d.reconcileSafeguard();
  released(all);
});

it.each(["user", "assistant"])("later terminal %s releases without editing the conversation or replaying", async role => {
  const { d, hold, path, all, released } = heldAgent();
  const waiting = d.waitForSafeguard(() => false);
  const later = { sessionId: hold.session, timestamp: new Date(hold.since + 5000).toISOString(),
    type: role, uuid: "12345678-1234-4234-8234-123456789abc", message: { role, content: "continued" } };
  const metadata = [ { type: "cost-state", sessionId: hold.session }, { ...later, isMeta: true },
    { ...later, isSidechain: true } ].map(r => JSON.stringify(r) + "\n").join("");
  appendFileSync(path, metadata);
  d.reconcileSafeguard();
  expect(d.claudeSafeguardIssue()).toEqual(hold);
  const line = JSON.stringify(later) + "\n";
  appendFileSync(path, line);
  d.reconcileSafeguard();
  expect(await waiting).toBe(true);
  released(all + metadata + line);
});

it("never clears a replacement stop from disk", () => {
  const { d, dir, hold, bind } = heldAgent();
  const replacement = { ...hold, id: "12345678-1234-4234-8234-123456789abc" };
  saveSafeguardHold(dir, replacement);
  bind(replacement.id);
  d.reconcileSafeguard();
  expect(readSafeguardHold(dir)).toEqual(replacement);
  expect(d.claudeSafeguardIssue()).toEqual(hold);
});

it("retains the newest five verified backups across sessions and ignores unrelated files", () => {
  const { dir, path, all, hold } = setup();
  const folder = join(dir, "safeguard-backups");
  mkdirSync(folder);
  const baseSec = Math.floor(Date.now() / 1000) - 100;
  const old = Array.from({ length: 6 }, (_, i) => {
    const file = join(folder, "12345678-1234-4234-8234-123456789abc-12345678-1234-4234-8234-123456789ab" + i + ".jsonl");
    writeFileSync(file, "old");
    utimesSync(file, baseSec + i, baseSec + i);
    return file;
  });
  writeFileSync(join(folder, "manual.jsonl"), "keep");
  saveSafeguardHold(dir, hold);
  const before = inspectSafeguardTurn(dir, path, hold);
  appendFileSync(path, "incomplete");
  expect(() => cutSafeguardTurn(dir, before, hold)).toThrow();
  expect(old.every(p => existsSync(p))).toBe(true);
  writeFileSync(path, all);
  const backup = cutSafeguardTurn(dir, before, hold);
  expect(readFileSync(backup, "utf8")).toBe(all);
  expect(old.map(p => existsSync(p))).toEqual([false, false, true, true, true, true]);
  expect(readFileSync(join(folder, "manual.jsonl"), "utf8")).toBe("keep");
});
