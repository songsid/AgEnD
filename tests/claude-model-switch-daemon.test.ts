import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { outboundHandlers } from "../src/outbound-handlers.js";

vi.mock("../src/backend/types.js", async original => ({ ...await original<any>(), resolveBinary: (name: string) => name }));
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function rig() {
  const dir = mkdtempSync(join(tmpdir(), "agend-model-daemon-")); dirs.push(dir);
  const launch = { id: "launch-current", startedAt: Date.now() - 1000 };
  const backend: any = { binaryName: "claude", modelObservationLaunch: () => launch };
  const d: any = new Daemon("worker", { backend: "claude-code", model: "claude-opus-5-5", working_directory: dir, log_level: "silent" } as any,
    dir, false, backend, undefined, pino({ level: "silent" }) as any);
  const m = d.buildTranscriptMonitor(null); d.transcriptMonitor = m;
  writeFileSync(join(dir, "statusline.json"), JSON.stringify({ _agendLaunchId: launch.id, session_id: "session-A", transcript_path: join(dir, "session-A.jsonl"), model: { id: "claude-opus-4-8" } }));
  const record = { type: "system", subtype: "model_refusal_fallback", sessionId: "session-A", uuid: "notice-A", timestamp: new Date().toISOString(),
    originalModel: "claude-opus-5-5", fallbackModel: "claude-opus-4-8", scope: "session" };
  return { dir, launch, backend, d, m, record };
}
it("the actual daemon wires metadata to read-only presentation, persists it, and fences replaced monitors/launches", () => {
  const { d, m, record, dir } = rig(); const attention = vi.fn(), pty = vi.fn();
  d.on("model_observation", attention); d.on("pty_error", pty);
  expect(d.modelObservation()).toBeNull(); m.processEntry(record);
  expect(d.modelObservation()).toMatchObject({ configured: "claude-opus-5-5", active: { cause: "safeguards" } });
  expect(attention).toHaveBeenCalledTimes(1); expect(pty).not.toHaveBeenCalled(); expect(d.modelOverride).toBeUndefined();
  expect(JSON.parse(readFileSync(join(dir, "claude-model-observation.json"), "utf8")).active.original).toBe("claude-opus-5-5");
  d.launchFenceEpoch++; m.processEntry({ ...record, uuid: "stale-generation", fallbackModel: "claude-haiku-4-5" });
  expect(attention).toHaveBeenCalledTimes(1); expect(d.modelObservation().active.served).toBe("claude-opus-4-8");
  d.launchFenceEpoch--; d.transcriptMonitor = {}; m.processEntry({ ...record, uuid: "stale-monitor", fallbackModel: "claude-haiku-4-5" });
  expect(attention).toHaveBeenCalledTimes(1);
});
it("the generated hook stamps the inherited launch owner even when an older process runs the rewritten script", () => {
  const { dir } = rig(); const b = new ClaudeCodeBackend(dir) as any;
  const path = b.writeStatusLineScript();
  const input = JSON.stringify({ session_id: "session-A", transcript_path: join(dir, "session-A.jsonl"), model: { id: "claude-opus-5-5" } });
  execFileSync(process.execPath, [path], { input, env: { ...process.env, AGEND_CLAUDE_LAUNCH_ID: "old-owner" } });
  expect(JSON.parse(readFileSync(join(dir, "statusline.json"), "utf8"))).toMatchObject({ _agendLaunchId: "old-owner", session_id: "session-A" });
  execFileSync(process.execPath, [path], { input, env: { ...process.env, AGEND_CLAUDE_LAUNCH_ID: b.modelObservationLaunch().id } });
  expect(JSON.parse(readFileSync(join(dir, "statusline.json"), "utf8"))).toMatchObject({ _agendLaunchId: b.modelObservationLaunch().id });
});
it("describe_instance keeps the switch compact by default and exposes the bounded observation only on detail", async () => {
  const { d, m, record } = rig(); m.processEntry(record);
  const ctx: any = { fleetConfig: { instances: { worker: { backend: "claude-code", model: "claude-opus-5-5", working_directory: "/fixture" } } },
    lifecycle: { isPaused: () => false, daemons: new Map([["worker", d]]), getLastPausedAt: () => null },
    lastActivityMs: () => 0, modelObservationForInstance: () => d.modelObservation() };
  const handler = outboundHandlers.get("describe_instance")!;
  let compact: any, detail: any;
  await handler(ctx, { name: "worker" }, value => { compact = value; }, {} as any);
  await handler(ctx, { name: "worker", detail: true }, value => { detail = value; }, {} as any);
  expect(compact.model_switch).toEqual({ original: "claude-opus-5-5", served: "claude-opus-4-8", cause: "safeguards", scope: "session" });
  expect(compact).not.toHaveProperty("model_observation"); expect(JSON.stringify(compact)).not.toContain("notice-A");
  expect(detail.model_observation).toMatchObject({ configured: "claude-opus-5-5", session: "claude-opus-4-8", active: { scope: "session" } });
  expect(detail).not.toHaveProperty("model_switch");
});
it("native observations need the exact source and current native lifecycle, with session selection unresolved", async () => {
  const { d, backend } = rig(); let live = true;
  const source: any = { poll: async () => ({ toolUses: [], toolResults: [], assistantTexts: [], records: [] }), reset() {}, modelObservationSession: () => "native-session" };
  d.nativeTranscriptSource = source; d.nativePaneLifecycle = { current: () => live };
  const m = d.buildTranscriptMonitor(source); d.transcriptMonitor = m;
  const record = { kind: "switch", id: "native-notice", sessionId: "native-session", at: Date.now(), original: "claude-opus-5-5", served: "claude-opus-4-8", cause: "availability", scope: "unknown" };
  m.emit("model_observation", record, undefined, false);
  expect(d.modelObservation()).toMatchObject({ session: null, active: { cause: "availability" } });
  live = false; m.emit("model_observation", { ...record, id: "late", served: "claude-haiku-4-5" }, undefined, false);
  expect(d.modelObservation().active.served).toBe("claude-opus-4-8");
  const unowned = d.buildTranscriptMonitor({ ...source }); d.transcriptMonitor = unowned;
  unowned.emit("model_observation", record); expect(d.modelObservation()).toBeNull();
  expect(backend.modelObservationLaunch).toBeDefined();
});
it.each(["opus", "", "claude-sonnet-5-5"])("the actual daemon preserves unconfirmed /model %s through disk restore and replay", requested => {
  const { d, m, dir, backend } = rig();
  const intent = { type: "user", uuid: "pending-intent", sessionId: "session-A", timestamp: new Date().toISOString(),
    message: { role: "user", content: `<command-message>model</command-message>\n<command-name>/model</command-name>${requested ? `<command-args>${requested}</command-args>` : ""}` } };
  const served = (id: string) => ({ type: "assistant", sessionId: "session-A", uuid: `record-${id}`, timestamp: new Date().toISOString(),
    message: { id, role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: "end_turn" } });
  m.processEntry(intent); m.processEntry(served("before-resume"));
  expect(d.modelObservation().active).toBeNull();
  const checkpoint = JSON.parse(readFileSync(join(dir, "claude-model-observation.json"), "utf8"));
  expect(checkpoint.seen.some((id: string) => id.includes("pending-intent"))).toBe(true);
  const resumed: any = new Daemon("worker", { backend: "claude-code", model: "claude-opus-5-5", working_directory: dir, log_level: "silent" } as any,
    dir, false, backend, undefined, pino({ level: "silent" }) as any);
  const monitor = resumed.buildTranscriptMonitor(null); resumed.transcriptMonitor = monitor;
  monitor.processEntry(intent); monitor.processEntry(served("after-resume"));
  expect(resumed.modelObservation().active).toBeNull();
  expect(resumed.modelObservation()).toMatchObject({ lastServed: "claude-sonnet-5-5" });
});
it("a legacy quiet daemon incident recovers on fresh original metadata while inference stays conservative", () => {
  const { d, m, dir, backend, record } = rig(); m.processEntry(record);
  const path = join(dir, "claude-model-observation.json"), saved = JSON.parse(readFileSync(path, "utf8"));
  delete saved.intent; saved.v = 1; writeFileSync(path, JSON.stringify(saved));
  const resumed: any = new Daemon("worker", { backend: "claude-code", model: "claude-opus-5-5", working_directory: dir, log_level: "silent" } as any,
    dir, false, backend, undefined, pino({ level: "silent" }) as any);
  const monitor = resumed.buildTranscriptMonitor(null); resumed.transcriptMonitor = monitor;
  const served = (id: string, model: string) => ({ type: "assistant", sessionId: "session-A", timestamp: new Date().toISOString(),
    message: { id, role: "assistant", model, content: [], stop_reason: "end_turn" } });
  monitor.processEntry(served("legacy-fresh-return", "claude-opus-5-5"));
  expect(resumed.modelObservation()).toMatchObject({ lastServed: "claude-opus-5-5", active: null });
  monitor.processEntry(served("legacy-unconfirmed", "claude-sonnet-5-5"));
  expect(resumed.modelObservation().active).toBeNull();
  expect(JSON.parse(readFileSync(path, "utf8")).intent).toEqual({ kind: "unresolved" });
});

it("distinct same-model responses preserve human cadence and an outstanding write stamp (#3074)", () => {
  const { d, m } = rig(); const model = "claude-opus-5-5";
  m.emit("model_context", "session-A", model); d.installCompactInboundInstructions();
  const hints: number[] = [], stamps: any[] = [];
  for (let n = 1; n <= 12; n++) {
    const stamp = d.humanReminders.prepare(String(n)); stamps.push(stamp);
    if (stamp.replyHint) hints.push(n); d.humanReminders.settle(stamp, true);
    m.emit("model_observation", { kind: "served", id: `response:${n}`, sessionId: "session-A", at: n, served: model }, model);
  }
  expect(hints).toEqual([1, 11]);
  expect(stamps.every(stamp => d.humanReminders.current(stamp))).toBe(true);
});
it("genuine model and compact boundaries reset reminders, while repeated metadata does not (#3074)", () => {
  const { d, m } = rig(); const model = "claude-opus-5-5";
  m.emit("model_context", "session-A", model); d.installCompactInboundInstructions();
  const old = d.humanReminders.prepare("old"); d.humanReminders.settle(old, true);
  const record = { kind: "switch", id: "notice:changed", sessionId: "session-A", at: 1,
    original: model, served: "claude-haiku-4-5", cause: "availability", scope: "session" };
  m.emit("model_observation", record, model);
  expect(d.humanReminders.current(old)).toBe(false);
  const next = d.humanReminders.prepare("new"); expect(next.replyHint).toBe(true); d.humanReminders.settle(next, true);
  m.emit("model_observation", record, model);
  expect(d.humanReminders.current(next)).toBe(true); expect(d.humanReminders.prepare("later").replyHint).toBe(false);
  m.emit("context_reset"); expect(d.humanReminders.prepare("compact").replyHint).toBe(true);
});
it("owned session replacement resets human reminders but an unchanged context does not (#3074)", () => {
  const { d, m } = rig(); const model = "claude-opus-5-5";
  m.emit("model_context", "session-A", model); d.installCompactInboundInstructions();
  const old = d.humanReminders.prepare("old"); d.humanReminders.settle(old, true);
  m.emit("model_context", "session-A", model); expect(d.humanReminders.current(old)).toBe(true);
  m.emit("model_context", "session-B", model);
  expect(d.humanReminders.current(old)).toBe(false); expect(d.humanReminders.prepare("new").replyHint).toBe(true);
});
it("an owned selected-model change invalidates the human stamp even before another served response (#3074)", () => {
  const { d, m } = rig(); const model = "claude-opus-5-5";
  m.emit("model_context", "session-A", model);
  m.emit("model_observation", { kind: "served", id: "response:old", sessionId: "session-A", at: 1, served: model }, model);
  d.installCompactInboundInstructions(); const old = d.humanReminders.prepare("old"); d.humanReminders.settle(old, true);
  m.emit("model_context", "session-A", "claude-sonnet-5-5");
  expect(d.humanReminders.current(old)).toBe(false); expect(d.humanReminders.prepare("next").replyHint).toBe(true);
});

it("a first known model does not retire an owned human stamp from an unknown-model launch (#3074)", () => {
  const { dir, backend } = rig();
  const d: any = new Daemon("default-worker", { backend: "claude-code", working_directory: dir, log_level: "silent" } as any,
    dir, false, backend, undefined, pino({ level: "silent" }) as any);
  const m = d.buildTranscriptMonitor(null); d.transcriptMonitor = m; d.installCompactInboundInstructions();
  const first = d.humanReminders.prepare("first"); d.humanReminders.settle(first, true);
  m.emit("model_context", "session-A", "claude-opus-5-5");
  expect(d.humanReminders.current(first)).toBe(true); expect(d.humanReminders.prepare("next").replyHint).toBe(false);
});

it("source-poll compaction reaches the owned daemon reminder exactly once (#3074)", async () => {
  const { d } = rig();
  const empty = { toolUses: [], toolResults: [], assistantTexts: [] };
  const source = { poll: vi.fn().mockResolvedValueOnce({ ...empty, contextResets: 1 }).mockResolvedValue(empty), reset: vi.fn() };
  const m = d.buildTranscriptMonitor(source); d.transcriptMonitor = m; d.installCompactInboundInstructions();
  let resets = 0; m.on("context_reset", () => resets++);
  const old = d.humanReminders.prepare("old"); d.humanReminders.settle(old, true);
  await m.pollIncrement();
  expect(resets).toBe(1); expect(d.humanReminders.current(old)).toBe(false);
  const next = d.humanReminders.prepare("next"); expect(next.replyHint).toBe(true); d.humanReminders.settle(next, true);
  await m.pollIncrement();
  expect(resets).toBe(1); expect(d.humanReminders.current(next)).toBe(true);
  expect(d.humanReminders.prepare("quiet").replyHint).toBe(false);
});
it("actual monitor reset invalidates an outstanding stamp only for the attached monitor (#3074)", () => {
  const { d, m } = rig(); d.installCompactInboundInstructions();
  const old = d.humanReminders.prepare("old"); d.humanReminders.settle(old, true);
  m.resetOffset();
  expect(d.humanReminders.current(old)).toBe(false);
  const next = d.humanReminders.prepare("next"); expect(next.replyHint).toBe(true); d.humanReminders.settle(next, true);
  d.transcriptMonitor = null; m.resetOffset();
  expect(d.humanReminders.current(next)).toBe(true); expect(d.humanReminders.prepare("quiet").replyHint).toBe(false);
});

/** M-4086: a wake/respawn on the same daemon and monitor, as trySpawn issues it: a new launch id and a new owner. */
function respawn(r: ReturnType<typeof rig>, id: string, model?: string, statusModel = model ?? "claude-opus-4-8") {
  const next = { id, startedAt: Date.now() - 50, ...(model ? { model } : {}) };
  r.backend.modelObservationLaunch = () => next;
  r.d.launchFenceEpoch++; r.d.spawnGeneration++; r.d.launchAttempt++;   // paused, then woken into a new launch
  r.d.issuedLaunchOwner = JSON.stringify([r.d.bootId, r.d.spawnGeneration, r.d.launchAttempt, r.d.launchFenceEpoch]);   // what trySpawn records
  writeFileSync(join(r.dir, "statusline.json"), JSON.stringify({ _agendLaunchId: id, session_id: "session-A", transcript_path: join(r.dir, "session-A.jsonl"), model: { id: statusModel } }));
  return next;
}
it("M-4086: after a wake/respawn the same monitor still records the new launch's model observation", () => {
  const r = rig(); const attention = vi.fn(); r.d.on("model_observation", attention);
  respawn(r, "launch-after-wake");
  r.m.processEntry({ ...r.record, uuid: "after-wake", timestamp: new Date().toISOString() });
  expect(attention).toHaveBeenCalledTimes(1);
  expect(r.d.modelObservation()).toMatchObject({ configured: "claude-opus-5-5", active: { cause: "safeguards", served: "claude-opus-4-8" } });
  expect(JSON.parse(readFileSync(join(r.dir, "claude-model-observation.json"), "utf8")).active.original).toBe("claude-opus-5-5");
});
it("M-4086: a stop/pause fence after that launch still drops records, and so does the previous launch's statusline", () => {
  const r = rig(); const attention = vi.fn(); r.d.on("model_observation", attention);
  respawn(r, "launch-after-wake");
  writeFileSync(join(r.dir, "statusline.json"), JSON.stringify({ _agendLaunchId: "launch-current", session_id: "session-A", transcript_path: join(r.dir, "session-A.jsonl") }));
  r.m.processEntry({ ...r.record, uuid: "old-launch", timestamp: new Date().toISOString() });
  expect(attention).not.toHaveBeenCalled();
  respawn(r, "launch-3"); r.d.launchFenceEpoch++;   // issued, then fenced (paused) without a new launch
  r.m.processEntry({ ...r.record, uuid: "after-fence", timestamp: new Date().toISOString() });
  expect(attention).not.toHaveBeenCalled();
});
it("M-4086: the monitor's other launch-owned handlers (an API error) follow the new launch too", () => {
  const r = rig(); const failure = vi.spyOn(r.d, "noteHubAnswerFailure").mockImplementation(() => {});
  respawn(r, "launch-after-wake");
  r.m.emit("api_error", "overloaded", 529, Date.now());
  expect(failure).toHaveBeenCalledTimes(1);
});
it("M-4086: the real spawn path records the owner each launch is issued under, for any backend", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agend-model-daemon-spawn-")); dirs.push(dir);
  const backend: any = { binaryName: "codex", writeConfig: () => {}, preTrust: () => {}, buildCommand: () => "true" };
  const d: any = new Daemon("worker", { backend: "codex", working_directory: dir, log_level: "silent", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } } as any, dir, false, backend, undefined, { debug() {}, info() {}, warn() {}, error() {}, child() { return this; } } as any);
  d.paneTransport = { ensureSession: async () => { throw new Error("stop after the launch is issued"); } };
  for (let i = 0; i < 2; i++) {
    await expect(d.trySpawnInsideGate()).rejects.toThrow(/stop after the launch is issued/);
    expect(d.issuedLaunchOwner).toBe(JSON.stringify([d.bootId, d.spawnGeneration, d.launchAttempt, d.launchFenceEpoch]));
  }
});

const servedBy = (id: string, model: string) => ({ type: "assistant", sessionId: "session-A", uuid: `record-${id}`, timestamp: new Date().toISOString(),
  message: { id, role: "assistant", model, content: [], stop_reason: "end_turn" } });
it("M-4086: a respawn that explicitly launches another model is that launch's baseline, not a switch from the first launch", () => {
  const r = rig(); r.m.processEntry(r.record);   // launch A (claude-opus-5-5) fell back: a live switch
  expect(r.d.modelObservation().active).toMatchObject({ original: "claude-opus-5-5", cause: "safeguards" });
  respawn(r, "launch-B", "claude-opus-4-8");
  r.m.processEntry(servedBy("b-first", "claude-opus-4-8"));
  expect(r.d.modelObservation()).toMatchObject({ launch: "claude-opus-4-8", lastServed: "claude-opus-4-8", active: null });
  expect(JSON.parse(readFileSync(join(r.dir, "claude-model-observation.json"), "utf8"))).toMatchObject({ launch: "claude-opus-4-8", expected: "claude-opus-4-8", active: null });
});
it("M-4086: after that relaunch a genuine fallback or an unexplained served model still surfaces against the new launch", () => {
  const r = rig(); respawn(r, "launch-B", "claude-opus-4-8");
  r.m.processEntry({ ...r.record, uuid: "b-fallback", originalModel: "claude-opus-4-8", fallbackModel: "claude-sonnet-5-5" });
  expect(r.d.modelObservation().active).toMatchObject({ original: "claude-opus-4-8", served: "claude-sonnet-5-5", cause: "safeguards" });
  const s = rig(); respawn(s, "launch-B", "claude-opus-4-8");
  s.m.processEntry(servedBy("b-unexplained", "claude-sonnet-5-5"));
  expect(s.d.modelObservation().active).toMatchObject({ original: "claude-opus-4-8", served: "claude-sonnet-5-5", cause: "observed" });
});
it("M-4086: a same-model resume keeps a pending intentional switch and a live fallback", () => {
  const r = rig();
  r.m.processEntry({ type: "user", uuid: "pending-intent", sessionId: "session-A", timestamp: new Date().toISOString(),
    message: { role: "user", content: "<command-message>model</command-message>\n<command-name>/model</command-name><command-args>claude-sonnet-5-5</command-args>" } });
  respawn(r, "launch-B", "claude-opus-5-5", "claude-sonnet-5-5");
  r.m.processEntry(servedBy("b-intended", "claude-sonnet-5-5"));
  r.m.processEntry(servedBy("b-intended-2", "claude-sonnet-5-5"));
  expect(r.d.modelObservation()).toMatchObject({ launch: "claude-opus-5-5", lastServed: "claude-sonnet-5-5", active: null });
  const f = rig(); f.m.processEntry(f.record);
  respawn(f, "launch-B", "claude-opus-5-5");
  f.m.processEntry(servedBy("b-still-fallen-back", "claude-opus-4-8"));
  expect(f.d.modelObservation().active).toMatchObject({ original: "claude-opus-5-5", served: "claude-opus-4-8", cause: "safeguards" });
});
