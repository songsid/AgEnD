import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { IN_FLIGHT_TURN_FILE, writeInFlightTurnMarker } from "../src/turn-resume.js";
import { Daemon } from "../src/daemon.js";
import { launchIdentity } from "../src/compact-watch.js";
import type { TranscriptSource } from "../src/transcript-sources.js";

// User-visible diagnostics and native error fields from the 2.1.332 / 2.1.333 binaries.
const old = "This session belongs to another account, so nothing was sent. Send a message to choose which account to use.";
const prefix = "Nothing was sent: this session can't continue on your current sign-in. ";
const ordinary = "To continue it here, sign in again with the account or API key it began with. To keep your current sign-in, start a new session";
const fixed = "ANTHROPIC_PROFILE or a workload identity sets that sign-in, so a claude.ai login won't take its place. To continue this session, change ANTHROPIC_PROFILE or the workload identity. To keep your current sign-in, start a new session";
const copy = ", or run /fork to continue in a copy. The copy sends this session's earlier messages with your current sign-in.";
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "session-refusal-")); dirs.push(dir);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("worker", { working_directory: dir, backend: "claude-code",
    restart_policy: { max_retries: 0 }, context_guardian: { grace_period_ms: 600000 } } as any,
    dir, false, undefined, undefined, { child: () => logger } as any) as any;
  const launch = { id: "current-launch", startedAt: Date.now() - 1000 };
  d.backend = { binaryName: "claude", modelObservationLaunch: () => launch };
  const monitor = d.buildTranscriptMonitor(null);
  d.transcriptMonitor = monitor;
  const at = Date.now(), sessionId = "original";
  const row = (text: string) => ({ type: "assistant", sessionId, isSidechain: false, isApiErrorMessage: true,
    error: "invalid_request", apiError: "stored_login_refused", timestamp: new Date(at).toISOString(),
    message: { role: "assistant", content: [{ type: "text", text }] } });
  const path = join(dir, sessionId + ".jsonl");
  const hook = (id: string, session: string, transcript: string) => writeFileSync(join(dir, "statusline.json"),
    JSON.stringify({ _agendLaunchId: id, session_id: session, transcript_path: transcript }));
  hook(launch.id, sessionId, path);
  monitor.transcriptPath = path;
  return { d, monitor, row, at, dir, hook, launch, path };
}

it.each([old, ...[ordinary, fixed].flatMap(body => [prefix + body + ".", prefix + body + copy])])(
  "keeps the original message pending on Claude's diagnostic %s", text => {
    const { d, monitor, row, at } = setup();
    d.turnReplyGuard.arm({ chatId: "test", deliveredText: "original message", deliveredAt: at }, at);
    monitor.processEntry(row(text));
    expect(d.claudeSessionIssue()).toEqual({ since: at });
    d.instanceState = "working";
    d.applyInstanceStateSnapshot({ state: "idle", observedAt: at + 60000, stateChangedAt: at, unchangedForMs: 60000 });
    expect(d.getInstanceState()).toBe("idle");
    expect(d.acceptedInstanceSnapshot.state).toBe("idle");
    d.maybeProxyReplyOnTurnEnd();
    expect(d.turnReplyGuard.snapshot()?.target.deliveredText).toBe("original message");
    expect(d.pendingWork.hasPendingWork()).toBe(true);
    const verdict = { reached: false, durableAttempt: true };
    expect(d.refuseBlockedDelivery(verdict)).toBe(true);
    expect(verdict).toMatchObject({ phase: "pre-write", proof: "claude-session-refused" });
    expect(d.notAcceptingReason()).toContain("restart the agent before resending");
    monitor.emit("model_context", "original");
    expect(d.claudeSessionIssue()).toEqual({ since: at });
    monitor.emit("model_context", "fresh");
    expect(d.claudeSessionIssue()).toBeNull();
    expect(d.turnReplyGuard.snapshot()).toBeNull();
  });

it("ignores conversation quotes, unrelated diagnostics, subagents, history and a superseded monitor", () => {
  const { d, monitor, row, at } = setup();
  for (const patch of [{ isApiErrorMessage: false }, { type: "user" }, { agentId: "child" }, { isSidechain: true },
    { apiError: "named_profile_unusable" }, { timestamp: "invalid" }]) monitor.processEntry({ ...row(old), ...patch });
  monitor.processEntry(row("Nothing was sent: this session's sign-in couldn't be confirmed. Try again."));
  monitor.historyBefore = at;
  monitor.processEntry(row(old));
  monitor.historyBefore = 0;
  d.transcriptMonitor = d.buildTranscriptMonitor(null);
  monitor.processEntry(row(old));
  expect(d.claudeSessionIssue()).toBeNull();
});


it("removes the on-disk continuation marker when Claude refuses the send", () => {
  const { monitor, row, at, dir } = setup();
  const path = join(dir, IN_FLIGHT_TURN_FILE);
  writeInFlightTurnMarker(dir, { version: 1, chatId: "test", backend: "claude-code", cwd: dir, armedAt: at, before: null });
  expect(existsSync(path)).toBe(true);
  monitor.processEntry(row(old));
  expect(existsSync(path)).toBe(false);
});

it("reads only the active launch's session-owner refusal before clearing its recovery marker", async () => {
  const { d, monitor, row, at, dir, hook, launch, path } = setup();
  let stamp = at;
  const timestamp = () => new Date(++stamp).toISOString();
  const other = join(dir, "other.jsonl");
  writeFileSync(path, ""); writeFileSync(other, "");
  d.turnReplyGuard.arm({ chatId: "test", deliveredText: "keep this input", deliveredAt: at }, at);
  writeInFlightTurnMarker(dir, { version: 1, chatId: "test", backend: "claude-code", cwd: dir, armedAt: at, before: null });
  for (const [id, session, file, recordSession] of [
    ["retired-launch", "other", other, "other"], [launch.id, "original", other, "original"],
    [launch.id, "original", path, "other"],
  ]) {
    hook(id, session, file);
    await monitor.pollIncrement();
    appendFileSync(file, JSON.stringify({ ...row(old), sessionId: recordSession, timestamp: timestamp() }) + "\n");
    await monitor.pollIncrement();
    expect(d.claudeSessionIssue()).toBeNull();
    expect(existsSync(join(dir, IN_FLIGHT_TURN_FILE))).toBe(true);
    expect(d.turnReplyGuard.snapshot()?.target.deliveredText).toBe("keep this input");
  }
  appendFileSync(path, JSON.stringify({ ...row(old), timestamp: timestamp() }) + "\n");
  await monitor.pollIncrement();
  expect(d.claudeSessionIssue()).toBeTruthy();
  expect(existsSync(join(dir, IN_FLIGHT_TURN_FILE))).toBe(false);
});


it("follows the launch that owns the monitor after a respawn", () => {
  const { d, monitor, row, at, hook, launch, path } = setup();
  const refusal = row(old);
  d.spawnGeneration++;
  d.issuedLaunchOwner = launchIdentity(d.interactionOwner());
  launch.id = "replacement-launch";

  monitor.processEntry(refusal);
  expect(d.claudeSessionIssue()).toBeNull();
  hook(launch.id, refusal.sessionId, path);
  monitor.processEntry(refusal);
  expect(d.claudeSessionIssue()).toEqual({ since: at });
});

it("ignores an owned transcript refusal after the launch fence changes", () => {
  const { d, monitor, row, at, dir } = setup();
  d.issuedLaunchOwner = launchIdentity(d.interactionOwner());
  writeInFlightTurnMarker(dir, { version: 1, chatId: "test", backend: "claude-code", cwd: dir, armedAt: at, before: null });
  d.launchFenceEpoch++;

  monitor.processEntry(row(old));

  expect(d.claudeSessionIssue()).toBeNull();
  expect(existsSync(join(dir, IN_FLIGHT_TURN_FILE))).toBe(true);
});

it("releases a refusal hold when the daemon respawns", () => {
  const { d, monitor, row, at } = setup();
  monitor.processEntry(row(old));
  expect(d.claudeSessionIssue()).toEqual({ since: at });

  d.spawnGeneration++;

  expect(d.claudeSessionIssue()).toBeNull();
});

it("accepts a native refusal only for the current pane and selected session", async () => {
  const { d, at } = setup();
  let paneCurrent = true;
  let selectedSession = "replacement-session";
  const source: TranscriptSource = {
    modelObservationSession: () => selectedSession,
    async poll() {
      return {
        records: [["claude_session_refused", "refused-session", at]],
        toolUses: [], toolResults: [], assistantTexts: [],
      };
    },
    reset() {},
  };
  d.nativeTranscriptSource = source;
  d.nativePaneLifecycle = { current: () => paneCurrent };
  const monitor = d.buildTranscriptMonitor(source);
  d.transcriptMonitor = monitor;

  await monitor.pollIncrement();
  expect(d.claudeSessionIssue()).toBeNull();

  selectedSession = "refused-session";
  paneCurrent = false;
  await monitor.pollIncrement();
  expect(d.claudeSessionIssue()).toBeNull();

  paneCurrent = true;
  await monitor.pollIncrement();
  expect(d.claudeSessionIssue()).toEqual({ since: at });
});
