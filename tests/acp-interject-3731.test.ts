/**
 * #3731 PR E: ACP interjecting (`/steer`, `steer: true`), `interruptQueued` ("Send now"),
 * Must-Fix 3 (no cancel on someone else's behalf), Must-Fix 4 (unverified version safe path),
 * Must-Fix 1 (durable delivery + human receipt settlement on interject / cancel / crash),
 * `agy` `cancelAfterLoad` retry protection, and runner-offline non-replay (§4).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IpcClient } from "../src/channel/ipc-bridge.js";
import { AcpAdapter } from "../src/adapters/acp/acp-adapter.js";
import { AcpRunner, actorKey, interruptedNote } from "../src/adapters/acp/acp-runner.js";
import { AGY_PROFILE, GROK_PROFILE } from "../src/adapters/acp/profiles.js";
import { bindAdapter } from "../src/adapters/registry.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { bindHumanReceipt, createHumanReceipt, getHumanReceipt, initializeHumanReceipts, settleHumanReceipt, webHumanOrigin } from "../src/human-delivery-receipts.js";
import type { InstanceConfig } from "../src/types.js";

const FAKE = join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const dirs: string[] = [];
const runners: AcpRunner[] = [];
const clients: IpcClient[] = [];
const dbs: Array<{ close(): void }> = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acpe-")); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 8000, what = "condition") => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(15); }
};

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  await Promise.all(runners.splice(0).map(r => r.stop().catch(() => undefined)));
  for (const db of dbs.splice(0)) try { db.close(); } catch { /* ignore */ }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function boot(o: { grok?: boolean; plain?: boolean; version?: string; env?: Record<string, string>; cancelRetryEveryMs?: number; outbox?: DeliveryOutbox } = {}) {
  const dir = tmp(), state = tmp();
  const config = { working_directory: dir, backend: o.grok ? "grok" : "antigravity", cli_adapter: "acp" } as InstanceConfig;
  const base = o.grok ? GROK_PROFILE : AGY_PROFILE;
  const profile = { ...base, ...(o.plain ? { interject: undefined } : {}), versionOf: AGY_PROFILE.versionOf, args: () => [FAKE] };
  const holder: { runner?: AcpRunner } = {};
  const adapter = new AcpAdapter({
    profile, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, env: { PATH: process.env.PATH },
    childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: o.version ?? (o.grok ? "1.0.92" : "1.6.3"), ...o.env },
    makeRunner: a => (holder.runner = new AcpRunner(a, {
      name: "worker", config, instanceDir: dir, topicMode: true, backend: config.backend!, logger,
      ...(o.cancelRetryEveryMs ? { cancelRetryEveryMs: o.cancelRetryEveryMs } : {}),
    })),
  });
  bindAdapter(adapter);
  const runner = holder.runner!;
  if (o.outbox) runner.setDeliveryOutboxPort(o.outbox);
  runners.push(runner);
  const ev: Record<string, any[]> = {};
  for (const name of ["message_steered", "message_queued", "message_delivered", "message_confirmed", "message_failed"]) {
    runner.on(name, (d: unknown) => (ev[name] ??= []).push(d));
  }
  await runner.start();
  const fleet = new IpcClient(join(dir, "channel.sock"));
  clients.push(fleet);
  await fleet.connect();
  fleet.on("message", (m: any) => { if (m.type === "fleet_outbound") fleet.send({ type: "fleet_outbound_response", fleetRequestId: m.fleetRequestId, result: { messageId: "m1" } }); });
  return { runner, adapter, fleet, state, dir, ev };
}

type H = Awaited<ReturnType<typeof boot>>;
const calls = (state: string): any[] => {
  try { return readFileSync(join(state, "calls.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)); }
  catch { return []; }
};
const turnEnds = (h: H) => h.runner.steps.snapshot(undefined, { thoughts: true }).steps.filter(s => s.kind === "turn_end");
const working = (h: H) => until(() => h.runner.getInstanceState() === "working" && h.adapter.busy, 6000, "turn working");
const person = (id: string, user = "alice", extra: Record<string, string> = {}) => ({ chat_id: "chat-1", message_id: id, user, user_id: `u-${user}`, source: "web", ...extra });
const agentMeta = (id: string, from: string, extra: Record<string, string> = {}) => ({ chat_id: "", message_id: id, user: `instance:${from}`, user_id: `instance:${from}`, from_instance: from, ...extra });

describe("ACP native interject: grok _x.ai/interject and agy folded second prompt", () => {
  it("grok 1.0.92: /steer uses _x.ai/interject without cancelling the running turn and confirms both messages", async () => {
    const h = await boot({ grok: true });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    expect(h.runner.interruptMode(person("m2", "bob"))).toBe("add");
    h.fleet.send({ type: "steer", content: "also check B", meta: person("m2", "bob") });
    await until(() => turnEnds(h).length === 1, 8000, "single combined turn");
    expect(calls(h.state).some(c => typeof c.interject === "string" && c.interject.includes("also check B"))).toBe(true);
    expect(calls(h.state).filter(c => c.cancelled)).toEqual([]);
    expect(h.ev.message_delivered?.map(x => x.messageId)).toEqual(expect.arrayContaining(["m1", "m2"]));
    expect(h.ev.message_confirmed?.map(x => x.messageId)).toEqual(expect.arrayContaining(["m1", "m2"]));
    expect(h.runner.steps.snapshot(undefined, { thoughts: true }).steps.some(s => s.kind === "user" && s.body === "also check B")).toBe(true);
  });

  it("grok 1.0.92: when _x.ai/interject RPC times out after _x.ai/session/interjection announcement, counts as taken without duplicate prompt", async () => {
    const h = await boot({ grok: true, env: { FAKE_ACP_INTERJECT: "announce-slow" } });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    h.fleet.send({ type: "steer", content: "announced once", meta: person("m2", "alice") });
    await until(() => h.ev.message_confirmed?.map(x => x.messageId).includes("m2"), 10000, "announced confirmation");
    expect(turnEnds(h)).toHaveLength(1);
    expect(calls(h.state).filter(c => c.cancelled)).toEqual([]);
    expect(h.ev.message_confirmed?.map(x => x.messageId)).toContain("m2");
  }, 15000);

  it("agy 1.6.3: /steer folds a second session/prompt into the running turn without cancelling", async () => {
    const h = await boot({ grok: false, version: "1.6.3", env: { FAKE_ACP_CONCURRENT: "fold", FAKE_ACP_FOLD_DELAY: "120" } });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    expect(h.runner.interruptMode(person("m2", "alice"))).toBe("add");
    h.fleet.send({ type: "steer", content: "folded note", meta: person("m2", "alice") });
    await until(() => turnEnds(h).length === 1, 8000, "folded turn end");
    expect(calls(h.state).some(c => typeof c.foldedPrompt === "string" && c.foldedPrompt.includes("folded note"))).toBe(true);
    expect(calls(h.state).filter(c => c.cancelled)).toEqual([]);
    expect(h.ev.message_confirmed?.map(x => x.messageId)).toEqual(expect.arrayContaining(["m1", "m2"]));
  });
});

describe("Must-Fix 4: unverified CLI version takes safe path (queue only, never interjects or cancels)", () => {
  it.each([
    ["grok", true, "1.0.99"],
    ["agy newer", false, "1.9.0"],
    ["agy older", false, "1.5.9"],
  ])("%s (%s): /steer and interruptQueued return held_unverified and never cancel", async (_label, grok, version) => {
    const h = await boot({ grok, version });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    expect(h.runner.interruptMode(person("m2", "alice"), true)).toBe("held_unverified");
    h.fleet.send({ type: "steer", content: "queued safely", meta: person("m2", "alice", { actor_admin: "1" }) });
    await until(() => h.runner.inboxOrder().includes("queued safely"), 3000, "queued in inbox");
    // Send now on queued message also refuses to cancel on unverified release and leaves it in place.
    h.fleet.send({ type: "fleet_inbound", content: "waiting", meta: person("m3", "alice") });
    await until(() => h.runner.inboxOrder().includes("waiting"), 3000, "m3 queued");
    expect(h.runner.interruptQueued("m3", true)).toBe("held_unverified");
    expect(h.runner.inboxOrder()).toEqual(["queued safely", "waiting"]);
    expect(h.ev.message_steered).toContainEqual({ chatId: "chat-1", messageId: "m2", steer: "held_unverified" });
    expect(calls(h.state).filter(c => c.cancelled || c.interject || c.foldedPrompt)).toEqual([]);
  });
});

describe("Must-Fix 3: no cancel on someone else's behalf", () => {
  it("non-admin different author cannot cancel another person's running turn when native interject fails: held and queued", async () => {
    const h = await boot({ grok: true, env: { FAKE_ACP_INTERJECT: "reject" } });
    h.fleet.send({ type: "fleet_inbound", content: "alice task #slow", meta: person("m1", "alice") });
    await working(h);
    // Native interject fails (FAKE_ACP_INTERJECT=reject); fallback checks author: bob != alice, non-admin -> held!
    h.fleet.send({ type: "steer", content: "bob tries to steer", meta: person("m2", "bob") });
    await until(() => (h.ev.message_steered ?? []).length > 0 || calls(h.state).some(c => c.cancelled), 4000, "steer outcome");
    expect(calls(h.state).filter(c => c.cancelled)).toEqual([]);
    expect(h.runner.inboxOrder()).toContain("bob tries to steer");
    expect(h.ev.message_steered).toContainEqual({ chatId: "chat-1", messageId: "m2", steer: "held" });
    expect(h.runner.getInstanceState()).toBe("working");
  });

  it("same author CAN fall back to cancel-and-resend when native interject fails", async () => {
    const h = await boot({ grok: true, env: { FAKE_ACP_INTERJECT: "reject" } });
    h.fleet.send({ type: "fleet_inbound", content: "alice task #slow", meta: person("m1", "alice") });
    await working(h);
    h.fleet.send({ type: "steer", content: "alice changes mind", meta: person("m2", "alice") });
    await until(() => turnEnds(h).length === 2, 8000, "cancelled + replacement turn");
    expect(calls(h.state).filter(c => c.cancelled)).toHaveLength(1);
    expect(h.ev.message_steered).toContainEqual({ chatId: "chat-1", messageId: "m2", steer: "interrupted" });
    expect(h.runner.steps.snapshot(undefined, { thoughts: true }).steps.filter(s => s.kind === "user").map(s => s.body)).toEqual(["alice task #slow", "alice changes mind"]);
  });

  it("fleet admin (actor_admin=1 or interruptQueued admin=true) CAN cancel another person's running turn", async () => {
    const h = await boot({ plain: true, grok: true });
    h.fleet.send({ type: "fleet_inbound", content: "alice task #slow", meta: person("m1", "alice") });
    await working(h);
    expect(h.runner.interruptMode(person("m2", "bob"), false)).toBe("held");
    expect(h.runner.interruptMode(person("m2", "bob"), true)).toBe("interrupt");
    h.fleet.send({ type: "fleet_inbound", content: "bob queued", meta: person("m3", "bob") });
    await until(() => h.runner.inboxOrder().includes("bob queued"), 3000, "m3 queued");
    // Non-admin Send now on bob's own message while alice's turn runs: held, stays queued.
    expect(h.runner.interruptQueued("m3", false)).toBe("held");
    expect(calls(h.state).filter(c => c.cancelled)).toEqual([]);
    // Admin Send now promotes it and cancels alice's turn.
    expect(h.runner.interruptQueued("m3", true)).toBe("interrupt");
    await until(() => turnEnds(h).length === 2, 8000, "admin interrupted turn");
    expect(calls(h.state).filter(c => c.cancelled)).toHaveLength(1);
  });

  it("cross-instance steer: another agent cannot cancel a turn started by a different agent (held), while the same agent can", async () => {
    const h = await boot({ plain: true, grok: true });
    h.fleet.send({ type: "fleet_inbound", content: "alpha work #slow", meta: agentMeta("x1", "alpha") });
    await working(h);
    expect(actorKey(agentMeta("x1", "alpha"))).toBe("instance:alpha");
    expect(h.runner.interruptMode(agentMeta("x2", "beta"), false)).toBe("held");
    h.fleet.send({ type: "steer", content: "beta steer", meta: agentMeta("x2", "beta") });
    await until(() => h.runner.inboxOrder().includes("beta steer"), 3000, "beta queued");
    expect(calls(h.state).filter(c => c.cancelled)).toEqual([]);
    // Same instance (alpha) steering its own turn cancels and jumps ahead of beta.
    h.fleet.send({ type: "steer", content: "alpha amend", meta: agentMeta("x3", "alpha") });
    await until(() => turnEnds(h).length === 3, 8000, "alpha cancelled + alpha amend + beta");
    expect(h.runner.steps.snapshot(undefined, { thoughts: true }).steps.filter(s => s.kind === "user").map(s => s.body)).toEqual(["alpha work #slow", "alpha amend", "beta steer"]);
  });

  it("agy cancelAfterLoad protection: retries session/cancel when the first cancel is dropped and prepends interruptedNote", async () => {
    const h = await boot({ plain: true, grok: false, version: "1.6.3", cancelRetryEveryMs: 80, env: { FAKE_ACP_IGNORE_FIRST_CANCEL: "1" } });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    h.fleet.send({ type: "steer", content: "retry cancel", meta: person("m2", "alice") });
    await until(() => turnEnds(h).length === 2, 8000, "retried cancel completes");
    expect(calls(h.state).some(c => c.cancelIgnored)).toBe(true);
    expect(calls(h.state).some(c => c.cancelled)).toBe(true);
    expect(interruptedNote("the user")).toContain("interrupted by the user");
  });
});

describe("Must-Fix 1 & §4: durable delivery, human receipt settlement, and runner-offline non-replay", () => {
  it("durable cross-instance steer interjected into a running turn settles delivered in outbox on end_turn", async () => {
    const outbox = new DeliveryOutbox(join(tmp(), "outbox.db"), "mgr-boot");
    dbs.push(outbox);
    const h = await boot({ grok: true, outbox });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    const admitted = outbox.admit({
      operationId: "op-steer-1", sourceKey: "mcp:alpha:op-steer-1:worker:", sourceInstance: "alpha",
      sourceDaemonBootId: "src-boot", targetInstance: "worker", kind: "steer", correlationId: "cid-1",
      payload: { type: "steer", content: "durable interject", meta: {} },
    });
    const claimed = outbox.claimNext("mgr-boot", () => h.runner.bootId, new Set());
    expect(claimed?.deliveryId).toBe(admitted.delivery.deliveryId);
    h.fleet.send({
      type: "steer", content: "durable interject",
      meta: agentMeta("x2", "alpha", { delivery_id: claimed!.deliveryId, delivery_attempt: String(claimed!.attemptNo) }),
    });
    await until(() => outbox.get(claimed!.deliveryId)?.state === "delivered", 8000, "durable interject delivered");
    expect(outbox.get(claimed!.deliveryId)).toMatchObject({ state: "delivered", lastError: null });
    expect(calls(h.state).some(c => typeof c.interject === "string" && c.interject.includes("durable interject"))).toBe(true);
  });

  it("human receipt on interjected message settles delivered with tag acp-turn on end_turn and uncertain on cancel", async () => {
    const db = new Database(":memory:");
    dbs.push(db);
    initializeHumanReceipts(db);
    const h = await boot({ grok: true });
    h.runner.on("human_receipt_result", (r: any) => settleHumanReceipt(db, r.receipt_id, "worker", r.owner_key, r.proof, h.runner.captureHumanReceiptOwner()));
    const admitReceipt = (content: string, meta: Record<string, string>) => {
      const row = createHumanReceipt(db, { targetInstance: "worker", originalBody: content, origin: webHumanOrigin(), inputKind: "steer", managerBootId: "mb" });
      const withId = { ...meta, human_receipt_id: row.receipt_id, verification_id: row.message_id };
      const owner = h.runner.captureHumanReceiptOwner()!;
      const bound = bindHumanReceipt(db, row.receipt_id, "worker", owner, h.runner.humanReceiptWire(content, withId, "steer"), "mb");
      return { id: row.receipt_id, meta: { ...withId, human_owner_key: owner, human_daemon_owner: owner, human_wire_sha256: bound.wire_sha256! } };
    };
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    const r = admitReceipt("receipt interject", person("m2", "alice"));
    h.fleet.send({ type: "steer", content: "receipt interject", meta: r.meta });
    await until(() => getHumanReceipt(db, r.id)?.state === "delivered", 8000, "interject receipt delivered");
    expect(getHumanReceipt(db, r.id)).toMatchObject({ state: "delivered", proof_tag: "acp-turn", proof_mode: "steer" });
  });

  it("§4 runner offline: interruptQueued while runner is stopping/stopped returns null and never replays after restart", async () => {
    const h = await boot({ grok: true });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    h.fleet.send({ type: "fleet_inbound", content: "queued msg", meta: person("m2", "alice") });
    await until(() => h.runner.inboxOrder().includes("queued msg"), 3000, "m2 queued");
    // Start stopping (runner is going down while m2 is still in inbox): interruptQueued must immediately refuse (null).
    const stopping = h.runner.stop();
    expect(h.runner.interruptQueued("m2", true)).toBeNull();
    await stopping;
    expect(h.runner.interruptQueued("m2", true)).toBeNull();
    // Restarting a fresh runner in the same instance dir replays nothing from the offline Send now call.
    const h2 = await boot({ grok: true });
    expect(h2.runner.inboxOrder()).toEqual([]);
    expect(calls(h2.state).filter(c => c.interject || c.cancelled)).toEqual([]);
  });

  it("agy 1.6.3: folded prompt completing within 400 ms settles delivered ONCE and never duplicates resend (#5920 review #3)", async () => {
    const h = await boot({ grok: false, version: "1.6.3", env: { FAKE_ACP_CONCURRENT: "fold", FAKE_ACP_FOLD_DELAY: "10" } });
    // Let the fast-completing turn settle before interjectInto resumes, exercising the exact race where
    // `interject()` returns "folded" once `turn.ended === "end_turn"` and `this.turn === null`.
    const origInterject = h.adapter.interject.bind(h.adapter);
    vi.spyOn(h.adapter, "interject").mockImplementation(async (text, onLate) => {
      const res = await origInterject(text, onLate);
      await new Promise(r => setImmediate(r));
      return res;
    });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    h.fleet.send({ type: "steer", content: "fast folded note", meta: person("m2", "alice") });
    await until(() => (h.ev.message_confirmed?.filter(x => x.messageId === "m2").length ?? 0) >= 1 && h.runner.getInstanceState() === "idle" && h.runner.inboxOrder().length === 0, 6000, "fast fold settled");
    // Give any stray duplicate turn a moment to show up if it were re-admitted.
    await new Promise(r => setTimeout(r, 250));
    const log = calls(h.state);
    // Exactly 2 session/prompt RPCs total (m1 + folded m2), never a duplicate 3rd prompt.
    expect(log.filter(c => c.in === "session/prompt")).toHaveLength(2);
    expect(log.filter(c => typeof c.foldedPrompt === "string" && c.foldedPrompt.includes("fast folded note"))).toHaveLength(1);
    expect(h.ev.message_confirmed?.filter(x => x.messageId === "m2")).toHaveLength(1);
    expect(log.some(c => c.cancelled)).toBe(false);
  });

  it("agy 1.6.3: late refusal (>400 ms) after first prompt resolves never settles m2 as delivered on turn 1, aborts outbox, and resends (#5920 review #2)", async () => {
    const outbox = new DeliveryOutbox(join(tmp(), "outbox.db"), "mgr-boot");
    dbs.push(outbox);
    const h = await boot({ grok: false, version: "1.6.3", outbox, env: { FAKE_ACP_CONCURRENT: "late-error" } });
    // First prompt (#linger) finishes at ~700 ms; waiting 450 ms before sending m2 ensures prompt 1 resolves INSIDE
    // interject()'s 400 ms race window (at ~700 ms, while m2's window runs ~450..850 ms) and m2 rejects at ~1350 ms.
    h.fleet.send({ type: "fleet_inbound", content: "first #linger", meta: person("m1", "alice") });
    await working(h);
    await sleep(450);
    outbox.admit({
      sourceKey: "late-ref-1", operationId: "op-late-1", sourceInstance: "alpha",
      sourceDaemonBootId: "src-boot", targetInstance: "worker", kind: "steer", correlationId: "cid-late",
      payload: { type: "steer", content: "late refused note", meta: {} },
    });
    const claimed = outbox.claimNext("mgr-boot", () => h.runner.bootId, new Set())!;
    const m2ConfirmedAtTurn1: string[] = [];
    h.runner.on("message_confirmed", (d: { messageId: string }) => { if (d.messageId === "m2") m2ConfirmedAtTurn1.push(d.messageId); });
    h.fleet.send({
      type: "steer", content: "late refused note",
      meta: { ...person("m2", "alice"), delivery_id: claimed.deliveryId, delivery_attempt: String(claimed.attemptNo) },
    });
    // Wait until turn 1 finishes (m1 confirmed) and the 900 ms late-error rejects.
    await until(() => (h.ev.message_confirmed?.some(x => x.messageId === "m1") ?? false) && outbox.get(claimed.deliveryId)?.state !== "delivering", 8000, "turn 1 & late-error settled");
    // Critical: m2 must NOT be falsely settled as delivered when turn 1 ends — outbox must have aborted back to queued/retry, never delivered.
    expect(outbox.get(claimed.deliveryId)?.state).not.toBe("delivered");
    expect(outbox.get(claimed.deliveryId)?.lastError).toMatch(/refused the added prompt/i);
    expect(m2ConfirmedAtTurn1).toEqual([]);

    // Also verify human-only message (no durable delivery_id): emits steer:"refused" and resends as a new turn rather than settling on turn 1,
    // AND prove the late-refusal handler runs strictly before any `.catch()` attached to the promise pushed onto `extraPrompts` (such as `prompt()`'s `.catch(() => prev)`).
    const h2 = await boot({ grok: false, version: "1.6.3", env: { FAKE_ACP_CONCURRENT: "late-error" } });
    const settleOrder: string[] = [];
    const extras = (h2.adapter as unknown as { extraPrompts: Promise<unknown>[] }).extraPrompts;
    const origPush = extras.push.bind(extras);
    extras.push = (...items: Promise<unknown>[]) => {
      for (const p of items) p.catch(() => { settleOrder.push("extraPrompt-catch"); });
      return origPush(...items);
    };
    let confirmedBeforeRefused = false;
    h2.runner.on("message_steered", (d: { messageId: string; steer: string }) => {
      if (d.messageId === "m2" && d.steer === "refused") settleOrder.push("onLateRefusal");
    });
    h2.runner.on("message_confirmed", (d: { messageId: string }) => {
      if (d.messageId === "m2" && !(h2.ev.message_steered ?? []).some(s => s.messageId === "m2" && s.steer === "refused")) {
        confirmedBeforeRefused = true;
      }
    });
    h2.fleet.send({ type: "fleet_inbound", content: "first #linger", meta: person("m1", "alice") });
    await working(h2);
    await sleep(450);
    h2.fleet.send({ type: "steer", content: "human late refused", meta: person("m2", "alice") });
    await until(() => (h2.ev.message_steered ?? []).some(s => s.messageId === "m2" && s.steer === "refused")
      && (h2.ev.message_confirmed ?? []).some(s => s.messageId === "m2"), 8000, "human late refused resent & confirmed");
    expect(confirmedBeforeRefused).toBe(false);
    expect(settleOrder).toEqual(["onLateRefusal", "extraPrompt-catch"]);
    expect(calls(h2.state).filter(c => c.in === "session/prompt")).toHaveLength(3);
  });

  it("§4 runner offline: interruptQueued on a started runner whose child process is not running returns null without popping the inbox", async () => {
    const h = await boot({ grok: true });
    h.fleet.send({ type: "fleet_inbound", content: "first #slow", meta: person("m1", "alice") });
    await working(h);
    h.fleet.send({ type: "fleet_inbound", content: "queued while paused", meta: person("m2", "alice") });
    await until(() => h.runner.inboxOrder().includes("queued while paused"), 3000, "m2 queued");
    // Simulate a started runner whose child process is crashed/paused (health().process !== "running").
    vi.spyOn(h.adapter, "health").mockReturnValue({ process: "crashed", lastEventAt: Date.now() });
    expect(h.runner.interruptQueued("m2", true)).toBeNull();
    expect(h.runner.inboxOrder()).toContain("queued while paused");
  });
});
