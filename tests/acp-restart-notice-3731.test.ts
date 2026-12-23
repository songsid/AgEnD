/**
 * #3731 review section 4 / must-fix 1: a turn the daemon did not live to finish (kill -9, OOM, a reboot) is never dropped silently. The runner keeps
 * the running turn's message in the instance directory (`acp-turn.json`, AgEnD's own data only) and clears it when the turn ends, whichever way.
 * The next start finds a record left behind, removes it, and tells the sender once: a person where the message was written, another instance
 * through the outbox (idempotent per turn).
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IpcClient } from "../src/channel/ipc-bridge.js";
import { AcpAdapter } from "../src/adapters/acp/acp-adapter.js";
import { AcpRunner, TURN_RECORD_FILE, readTurnRecord } from "../src/adapters/acp/acp-runner.js";
import { AGY_PROFILE } from "../src/adapters/acp/profiles.js";
import { FleetManager } from "../src/fleet-manager.js";
import { InstanceLifecycle } from "../src/instance-lifecycle.js";
import { setLocale } from "../src/locale.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { decideWorkingRecovery } from "../src/working-recovery.js";
import type { InstanceConfig } from "../src/types.js";

const FAKE = join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const dirs: string[] = [];
const runners: AcpRunner[] = [];
const clients: IpcClient[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acp-restart-")); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const settle = async (cond: () => boolean, ms = 6000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await sleep(20); };
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  await Promise.all(runners.splice(0).map(r => r.stop().catch(() => undefined)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A runner on the fake agent in `dir`, its interrupted-turn events, and the fleet's end of its socket. */
async function boot(dir: string, outbox?: { admitSystemNotice: (...a: unknown[]) => boolean }) {
  const state = tmp();
  const config = { working_directory: dir, backend: "antigravity", cli_adapter: "acp" } as InstanceConfig;
  let runner!: AcpRunner;
  new AcpAdapter({ profile: { ...AGY_PROFILE, args: () => [FAKE] }, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger,
    env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.9" },
    makeRunner: a => (runner = new AcpRunner(a, { name: "worker", config, instanceDir: dir, topicMode: true, backend: "antigravity", logger })) });
  runners.push(runner);
  if (outbox) runner.setDeliveryOutboxPort(outbox as never);
  const interrupted: unknown[] = [];
  runner.on("human_turn_interrupted", d => interrupted.push(d));
  await runner.start();
  const fleet = new IpcClient(join(dir, "channel.sock")); clients.push(fleet); await fleet.connect();
  fleet.on("message", (m: any) => { if (m.type === "fleet_outbound") fleet.send({ type: "fleet_outbound_response", fleetRequestId: m.fleetRequestId, result: { messageId: "r1" } }); });
  return { runner, fleet, interrupted, state };
}
const web = (text: string, id: string) => ({ type: "fleet_inbound", content: text, meta: { message_id: id, user: "alice", user_id: "u1", source: "web", ts: "2026-12-15T06:58:37.000Z" } });
const fromInstance = (text: string) => ({ type: "fleet_inbound", content: text, meta: { from_instance: "lead", from_display: "Lead", message_id: "i-1", source: "agend" } });
const stopRunner = async (r: AcpRunner) => { await r.stop(); runners.splice(runners.indexOf(r), 1); };

describe("the running turn is recorded until it ends", () => {
  it("a person's turn writes AgEnD's own data about the message, and the record goes when the turn ends", async () => {
    const dir = tmp(), h = await boot(dir);
    h.fleet.send(web("work #slow", "web-0001"));
    await settle(() => readTurnRecord(dir) !== null);
    const record = readTurnRecord(dir);
    expect(record).toMatchObject({ v: 1, person: { messageId: "web-0001", chatId: "", ts: "2026-12-15T06:58:37.000Z" } });
    expect(Object.keys(record!).sort()).toEqual(["generation", "person", "startedAt", "turnId", "v"]);
    expect(JSON.stringify(record)).not.toMatch(/thinking|slowly/);              // nothing the agent wrote
    await h.runner.adapter.cancel();                                           // the turn ends (here: Stop)
    await settle(() => !existsSync(join(dir, TURN_RECORD_FILE)));
    expect(existsSync(join(dir, TURN_RECORD_FILE)), "the record outlived its turn").toBe(false);
  }, 20000);

  it("M-5450: cut off while working, its record says the origin is unknown, not that an older version left none; it is never continued", async () => {
    const dir = tmp(), h = await boot(dir), outbox = new DeliveryOutbox(join(dir, "outbox.db"), "run-1");
    try {
      h.fleet.send(web("work #slow", "web-0003"));
      await settle(() => h.runner.getWorkingStateObservation().executionState === "working");
      const entry = outbox.observeWorkingState("worker", { version: 1, observedAt: 1, reason: "before_stop", lastActivityAt: 1,
        observation: h.runner.getWorkingStateObservation(), references: [], totalReferences: 0, unavailable: [] });
      const snapshot = entry!.current;
      expect(snapshot.observation).toMatchObject({ executionState: "working", workOrigin: "unknown" });
      expect(decideWorkingRecovery({ instance: "worker", key: "k", group: "g", snapshot, outcome: "deferred", reason: "", deliveryId: null },
        h.runner.getWorkingRecoveryState(), true, () => undefined)).toEqual({ outcome: "excluded", reason: "origin_unknown" });
      expect(h.runner.getWorkingRecoveryState().cancelled).toBe(true);
    } finally { outbox.close(); }
    await h.runner.adapter.cancel();
  }, 20000);

  it("a turn that ends normally leaves nothing, so the next start tells nobody", async () => {
    const dir = tmp(), a = await boot(dir);
    a.fleet.send(web("hello", "web-0002"));
    await settle(() => a.runner.steps.snapshot(undefined, { thoughts: false }).steps.some(s => s.kind === "turn_end"));
    await settle(() => !existsSync(join(dir, TURN_RECORD_FILE)));
    await stopRunner(a.runner);
    const b = await boot(dir);
    await sleep(200);
    expect(b.interrupted).toEqual([]);
  }, 20000);
});

describe("a turn an earlier daemon never finished", () => {
  /** A daemon killed mid-turn leaves exactly what this captures: the record as the turn wrote it. */
  async function leftBehind(dir: string, message: object): Promise<string> {
    const a = await boot(dir);
    a.fleet.send(message);
    await settle(() => readTurnRecord(dir) !== null);
    const written = readFileSync(join(dir, TURN_RECORD_FILE), "utf8");
    await stopRunner(a.runner);                                               // (a clean stop clears it; a kill -9 would not have)
    writeFileSync(join(dir, TURN_RECORD_FILE), written);
    return written;
  }

  it("a person's message: the next start tells them once, where it was written; a second start says nothing", async () => {
    const dir = tmp();
    const written = JSON.parse(await leftBehind(dir, web("work #slow", "web-0003")));
    const b = await boot(dir);
    await settle(() => b.interrupted.length > 0);
    expect(b.interrupted).toEqual([{ messageId: "web-0003", chatId: "", ts: "2026-12-15T06:58:37.000Z", startedAt: written.startedAt }]);
    expect(existsSync(join(dir, TURN_RECORD_FILE))).toBe(false);
    await stopRunner(b.runner);
    const c = await boot(dir);
    await sleep(300);
    expect(c.interrupted, "told twice").toEqual([]);
  }, 30000);

  it("the person is told even though the lifecycle listens only after the start has returned (its real order)", async () => {
    const dir = tmp();
    await leftBehind(dir, web("work #slow", "web-0005"));
    const state = tmp();
    let runner!: AcpRunner;
    new AcpAdapter({ profile: { ...AGY_PROFILE, args: () => [FAKE] }, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger,
      env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.9" },
      makeRunner: a => (runner = new AcpRunner(a, { name: "worker", config: { working_directory: dir, backend: "antigravity", cli_adapter: "acp" } as InstanceConfig, instanceDir: dir, topicMode: true, backend: "antigravity", logger })) });
    runners.push(runner);
    await runner.start();                                                       // nobody listens yet
    const heard: any[] = [];
    runner.on("human_turn_interrupted", d => heard.push(d));                   // as InstanceLifecycle attaches it, after start()
    await settle(() => heard.length > 0, 3000);
    expect(heard.map(d => d.messageId), "the notice was raised before anyone listened").toEqual(["web-0005"]);
  }, 30000);

  it("another instance's delivery: its sender gets one notice from AgEnD through the outbox, keyed by the turn", async () => {
    const dir = tmp();
    const written = JSON.parse(await leftBehind(dir, fromInstance("work #slow")));
    expect(written.instance).toEqual({ from: "lead" });
    const outbox = { admitSystemNotice: vi.fn((..._a: unknown[]) => true), begin: () => "begun", markEnterStarted: () => true, complete: () => true, retryBeforeBegin: () => true, abort: () => true };
    const b = await boot(dir, outbox);
    expect(outbox.admitSystemNotice).toHaveBeenCalledTimes(1);
    const [to, key, text] = outbox.admitSystemNotice.mock.calls[0]! as [string, string, string];
    expect([to, key]).toEqual(["lead", `acp-turn-interrupted:worker:${written.turnId}`]);
    expect(text).toMatch(/restarted while worker was working on your message .*may be lost/);
    expect(b.interrupted).toEqual([]);
  }, 30000);
});

describe("the fleet tells the person", () => {
  function fleet() {
    const fm = Object.create(FleetManager.prototype) as any;
    const row = { boot: "b", id: 7, role: "user", sender: "alice", text: "work please", ts: "2026-12-15T00:00:00.000Z", instance: "worker" };
    fm.webChatHistory = { findByMessageId: (_i: string, id: string) => (id === "web-0003" ? row : undefined), list: () => [row] };
    fm.emitSseEvent = vi.fn();
    fm.notifyInstanceTopic = vi.fn();
    fm.shownInstanceName = (n: string) => n;
    const adapter = { sendText: vi.fn().mockResolvedValue({ messageId: "n1" }) };
    fm.worlds = new Map([["tg", { adapter }]]);
    fm.getAdapterForInstance = () => undefined;
    return { fm, adapter };
  }
  it("a web message: a status line in its chat naming it (its time and the start of the person's words), in AgEnD's own words", () => {
    setLocale("en");
    const { fm } = fleet();
    fm.noticeInterruptedTurn("worker", { chatId: "", messageId: "web-0003", startedAt: Date.parse("2026-12-15T06:58:37Z") });
    expect(fm.emitSseEvent).toHaveBeenCalledTimes(1);
    const [event, data] = fm.emitSseEvent.mock.calls[0];
    expect(event).toBe("message");
    expect(data).toMatchObject({ instance: "worker", role: "status", sender: "AgEnD" });
    expect(data.text).toMatch(/AgEnD restarted while worker was working on your message from 06:58 UTC \(“work please”\)\. Its reply may be lost/);
  });
  it("after a restart the web chat keeps the row but not its message id: the notice still names it, found by its timestamp", () => {
    setLocale("en");
    const { fm } = fleet();
    fm.noticeInterruptedTurn("worker", { chatId: "", messageId: "web-gone", ts: "2026-12-15T00:00:00.000Z", startedAt: Date.parse("2026-12-15T00:00:01Z") });
    expect(fm.emitSseEvent.mock.calls[0][1]).toMatchObject({ role: "status" });
    expect(fm.emitSseEvent.mock.calls[0][1].text).toMatch(/from 00:00 UTC \(“work please”\)/);
  });
  it("a chat platform's message: a reply in its own chat and thread", async () => {
    setLocale("zh-TW");
    const { fm, adapter } = fleet();
    fm.noticeInterruptedTurn("worker", { chatId: "-100", messageId: "555", threadId: "9", adapterId: "tg", startedAt: Date.parse("2026-12-15T06:58:37Z") });
    expect(adapter.sendText).toHaveBeenCalledWith("-100", expect.stringMatching(/AgEnD 重新啟動時，worker 正在處理你在 06:58 UTC 傳的訊息，回覆可能已經遺失/), { threadId: "9", replyTo: "555" });
    expect(fm.notifyInstanceTopic).not.toHaveBeenCalled();
    setLocale("en");
  });
  it("the lifecycle hands the runner's event to the fleet", () => {
    const daemon = new EventEmitter();
    const noticeInterruptedTurn = vi.fn();
    const ctx = { logger, eventLog: { insert: vi.fn() }, noticeInterruptedTurn, reactMessageStatus: vi.fn(), notifyInstanceTopic: vi.fn() };
    InstanceLifecycle.prototype.attachDeliveryStatusHandlers.call({ ctx } as never, "worker", daemon as never);
    daemon.emit("human_turn_interrupted", { chatId: "", messageId: "web-0003", startedAt: 1 });
    expect(noticeInterruptedTurn).toHaveBeenCalledWith("worker", { chatId: "", messageId: "web-0003", startedAt: 1 });
  });
});
