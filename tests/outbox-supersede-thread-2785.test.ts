/**
 * #2785 (b) → M-4561 (user decision 12-15). #2785 (b) dropped a message still waiting when a newer one from the same
 * sender to the same target on the same thread (correlation_id) waited behind it. That is reversed: an agent's follow-up
 * (fleet_inbound or steer) queues behind its predecessor and both are delivered, in order, so the steer notice "queued
 * behind it" is true. Only a silent schedule's ticks still replace older ones (#2815, tests/schedule-tick-supersede-2815).
 *
 * Isolation: a temp outbox database; nothing starts.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DeliveryOutbox } from "../src/delivery-outbox.js";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function outbox() {
  const root = mkdtempSync(join(tmpdir(), "agend-2785b-")); roots.push(root);
  const o = new DeliveryOutbox(join(root, "outbox.db"), "manager");
  let n = 0;
  const admit = (source: string, target: string, content: string, cid?: string, kind = "fleet_inbound", requiresReply = false) => o.admit({
    operationId: `op-${++n}`, sourceKey: `k-${n}`, sourceInstance: source, sourceDaemonBootId: "sb", targetInstance: target, kind,
    ...(cid ? { correlationId: cid } : {}),
    payload: { type: kind, content, meta: { ...(cid ? { correlation_id: cid } : {}), ...(requiresReply ? { requires_reply: "true" } : {}) } },
  }).delivery;
  const states: string[] = [];
  o.on("state", (e: { deliveryId: string; state: string }) => states.push(`${e.deliveryId}:${e.state}`));
  /** Claim, begin and deliver the next row for `target`; what was delivered. */
  const deliverNext = (target = "grok") => {
    const c = o.claimNext("manager", (t) => (t === target ? "boot" : null), new Set());
    if (!c) return null;
    expect(o.begin(c.deliveryId, "boot", c.attemptNo)).toBe("begun");
    o.complete(c.deliveryId, "boot", c.attemptNo, "delivered");
    return c;
  };
  return { o, admit, deliverNext, states };
}

describe("M-4561: a newer message on the same thread queues behind an older one still waiting", () => {
  it("three review rounds under one correlation_id: all three are delivered, oldest first; none is cancelled", () => {
    const { o, admit, deliverNext, states } = outbox();
    const r1 = admit("prism", "grok", "REQUEST_CHANGES — PR #2683 @332105b", "cid-pr");
    const r2 = admit("prism", "grok", "REQUEST_CHANGES — PR #2683 @7b6c46a", "cid-pr");
    const r3 = admit("prism", "grok", "APPROVE — PR #2683 @824571f", "cid-pr");
    expect([deliverNext(), deliverNext(), deliverNext()].map((x) => x?.deliveryId)).toEqual([r1, r2, r3].map((r) => r.deliveryId));
    expect(deliverNext()).toBeNull();
    for (const r of [r1, r2, r3]) expect(o.get(r.deliveryId)?.state).toBe("delivered");
    expect(states.some((e) => e.endsWith(":cancelled"))).toBe(false);
  });

  it("other threads, senders, targets and kinds keep their place, in order", () => {
    const { o, admit, deliverNext } = outbox();
    const a = admit("prism", "grok", "review A", "cid-a");
    const b = admit("prism", "grok", "review B", "cid-b");                     // another thread
    const c = admit("coordinator", "grok", "CI on A", "cid-a");               // another sender
    const d = admit("prism", "sol", "review A for sol", "cid-a");             // another target
    const e = admit("prism", "grok", "no thread at all");                     // no correlation id
    const e2 = admit("prism", "grok", "no thread either");                    // …nor this one: both go
    const f = admit("leader", "grok", "Follow-up check", "cid-sched", "raw_paste");
    const g = admit("leader", "grok", "Follow-up check again", "cid-sched", "raw_paste");   // not a schedule's tick: both go
    const order = [deliverNext(), deliverNext(), deliverNext(), deliverNext(), deliverNext(), deliverNext(), deliverNext()].map((x) => x?.deliveryId);
    expect(order).toEqual([a, b, c, e, e2, f, g].map((x) => x.deliveryId));
    expect(deliverNext("sol")?.deliveryId).toBe(d.deliveryId);
    for (const x of [a, b, c, d, e, e2, f, g]) expect(o.get(x.deliveryId)?.state).toBe("delivered");
  });

  it("a steer on the thread waits behind the message it supplements, then is delivered", () => {
    const { o, admit, deliverNext } = outbox();
    const old = admit("leader", "grok", "#2683 CI is red", "cid-l");
    const newer = admit("leader", "grok", "#2683: never mind, it's green", "cid-l", "steer");
    expect(deliverNext()?.deliveryId).toBe(old.deliveryId);
    expect(deliverNext()?.deliveryId).toBe(newer.deliveryId);
    expect([old, newer].map((r) => o.get(r.deliveryId)?.state)).toEqual(["delivered", "delivered"]);
  });

  it("a follow-up behind a predecessor in retry backoff waits for it; it does not pass it or replace it", () => {
    const { o, admit, deliverNext } = outbox();
    const first = admit("prism", "grok", "round 1", "cid-pr");
    const c = o.claimNext("manager", () => "boot", new Set())!;
    expect(o.begin(c.deliveryId, "boot", c.attemptNo)).toBe("begun");
    expect(o.abort(c.deliveryId, "boot", c.attemptNo, "no pane write")).toBe(true);      // back to retry_wait, nothing written
    const second = admit("prism", "grok", "round 2", "cid-pr");
    (o as any).db.prepare("UPDATE deliveries SET next_attempt_at=? WHERE delivery_id=?").run(new Date(Date.now() + 60_000).toISOString(), first.deliveryId);
    expect(deliverNext()).toBeNull();                                                      // the lane is held by round 1
    expect(o.get(second.deliveryId)?.state).toBe("queued");
    (o as any).db.prepare("UPDATE deliveries SET next_attempt_at=NULL WHERE delivery_id=?").run(first.deliveryId);
    expect(deliverNext()?.deliveryId).toBe(first.deliveryId);
    expect(deliverNext()?.deliveryId).toBe(second.deliveryId);
  });

  it("two requests that need a reply on one thread: both are delivered and the thread's duty stays open", () => {
    const { o, admit, deliverNext } = outbox();
    const first = admit("leader", "grok", "what's left on #2683?", "cid-q", "fleet_inbound", true);
    const newer = admit("leader", "grok", "what's left on #2683? (head 824571f)", "cid-q", "fleet_inbound", true);
    expect(deliverNext()?.deliveryId).toBe(first.deliveryId);
    expect(deliverNext()?.deliveryId).toBe(newer.deliveryId);
    const rows = (o as any).db.prepare("SELECT state FROM reply_obligations WHERE correlation_id='cid-q'").all();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r: { state: string }) => r.state === "open")).toBe(true);
  });

  it("a request that needs a reply, then an update that doesn't: both go, the duty stays", () => {
    const { o, admit, deliverNext } = outbox();
    const request = admit("leader", "grok", "what's left on #2683? reply please", "cid-q", "fleet_inbound", true);
    const update = admit("leader", "grok", "fyi: CI is green now", "cid-q");                     // no requires_reply
    expect(deliverNext()?.deliveryId).toBe(request.deliveryId);
    expect(deliverNext()?.deliveryId).toBe(update.deliveryId);
    const rows = (o as any).db.prepare("SELECT request_delivery_id, state FROM reply_obligations").all();
    expect(rows).toEqual([{ request_delivery_id: request.deliveryId, state: "open" }]);
  });

  it("an update, then a request that needs a reply: both go, in order, and the request's duty opens", () => {
    const { o, admit, deliverNext } = outbox();
    const update = admit("leader", "grok", "fyi: CI is red", "cid-q");
    const request = admit("leader", "grok", "CI is red: what's the fix? reply please", "cid-q", "fleet_inbound", true);
    expect(deliverNext()?.deliveryId).toBe(update.deliveryId);
    expect(deliverNext()?.deliveryId).toBe(request.deliveryId);
    const rows = (o as any).db.prepare("SELECT request_delivery_id, state FROM reply_obligations").all();
    expect(rows).toEqual([{ request_delivery_id: request.deliveryId, state: "open" }]);
  });

  it("the 2026-10-26 #2683 burst to GrokCore: all eleven are delivered, in the order they were sent", () => {
    const { o, admit, deliverNext } = outbox();
    const burst: Array<[string, string]> = [
      ["prism", "cid-1792998007441-33a5lx"], ["coordinator", "cid-1792999285026-396ym5"], ["prism", "cid-1792999257536-ysoktl"],
      ["coordinator", "cid-1792999800510-e33zdx"], ["leader", "cid-1792997127376-dyjaxa"], ["prism", "cid-1792999257536-ysoktl"],
      ["coordinator", "cid-1793001650041-eln0qy"], ["prism", "cid-1792999257536-ysoktl"], ["coordinator", "cid-1793007347374-7s60b1"],
      ["leader", "cid-1792997127376-dyjaxa"], ["prism", "cid-1793008815372-22c4cp"],
    ];
    const rows = burst.map(([source, cid], i) => admit(source, "grok", `message ${i + 1}`, cid));
    const delivered: number[] = [];
    for (let next = deliverNext(); next; next = deliverNext()) delivered.push(rows.findIndex((r) => r.deliveryId === next!.deliveryId) + 1);
    expect(delivered).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(rows.every((r) => o.get(r.deliveryId)?.state === "delivered")).toBe(true);
  });
});
