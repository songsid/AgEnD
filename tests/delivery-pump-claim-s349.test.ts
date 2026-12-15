import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeliveryOutbox, deliveryPayloadParseCount, type NewOutboxDelivery } from "../src/delivery-outbox.js";

// S-349 (M-4234, S-342 finding 1): a pump reads each target lane's head, not the whole waiting queue.
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function open(): DeliveryOutbox {
  const root = mkdtempSync(join(tmpdir(), "agend-s349-"));
  roots.push(root);
  return new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-1");
}
let seq = 0;
function input(target: string, overrides: Partial<NewOutboxDelivery> = {}): NewOutboxDelivery {
  const id = `op-${++seq}`;
  return {
    operationId: id, sourceKey: `mcp:source:${id}:${target}:fleet_inbound`, sourceInstance: "source", sourceDaemonBootId: "source-boot",
    targetInstance: target, kind: "fleet_inbound", correlationId: `c-${id}`,
    payload: { type: "fleet_inbound", content: `message ${id}`, meta: {} }, ...overrides,
  };
}
type Db = { prepare(sql: string): { all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } & Record<string, unknown>;
const dbOf = (outbox: DeliveryOutbox) => (outbox as unknown as { db: Db }).db;
/** Every row any statement hands back to JS while `fn` runs. */
function rowsRead<T>(outbox: DeliveryOutbox, fn: () => T): { result: T; rows: number } {
  const db = dbOf(outbox), prepare = db.prepare.bind(db);
  let rows = 0;
  db.prepare = (sql: string) => {
    const stmt = prepare(sql);
    return new Proxy(stmt, { get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === "all") return (...a: unknown[]) => { const out = (value as Function).apply(target, a) as unknown[]; rows += out.length; return out; };
      if (prop === "get") return (...a: unknown[]) => { const out = (value as Function).apply(target, a); if (out !== undefined) rows += 1; return out; };
      return typeof value === "function" ? value.bind(target) : value;
    } });
  };
  try { return { result: fn(), rows }; } finally { db.prepare = prepare; }
}
/** A silent schedule's tick (#2815): only these replace older ones of their own thread since M-4561. */
const tick = (target: string, run: string, sourceKey: string) => input(target, {
  kind: "raw_paste", correlationId: `schedule:s1:${run}`, sourceKey, payload: { type: "raw_paste", content: `tick ${run}`, meta: {} },
});
const setState = (outbox: DeliveryOutbox, id: string, state: string, nextAttemptAt: string | null = null) =>
  dbOf(outbox).prepare("UPDATE deliveries SET state=?, next_attempt_at=? WHERE delivery_id=?").run(state, nextAttemptAt, id);

describe("S-349: the pump reads lane heads, not the whole waiting queue", () => {
  it("with thousands of waiting rows, one claim reads a handful of rows and parses only what it claims", () => {
    const outbox = open();
    for (let i = 0; i < 3000; i++) outbox.admit(input(i % 3 === 0 ? "held" : "busy"));
    const ready = outbox.admit(input("ready")).delivery;
    const before = deliveryPayloadParseCount();
    // "busy" has no running daemon, "held" is blocked: their heads are looked at and passed, "ready" is claimed.
    const { result: claimed, rows } = rowsRead(outbox, () => outbox.claimNext("manager-1", t => t === "ready" ? "boot-ready" : null, new Set(["held"])));
    expect(claimed?.deliveryId).toBe(ready.deliveryId);
    expect(rows).toBeLessThanOrEqual(12);
    expect(deliveryPayloadParseCount() - before).toBeLessThanOrEqual(1);
    outbox.close();
  });

  it("listPending parses a payload only when it is read; pendingTargets parses none", () => {
    const outbox = open();
    for (let i = 0; i < 3000; i++) outbox.admit(input(`t${i % 4}`));
    const before = deliveryPayloadParseCount();
    const pending = outbox.listPending();
    expect(pending).toHaveLength(3000);
    expect(new Set(pending.map(row => row.targetInstance))).toEqual(outbox.pendingTargets());
    expect(deliveryPayloadParseCount() - before).toBe(0);
    expect(pending[5]!.payload).toMatchObject({ type: "fleet_inbound" });
    expect(pending[5]!.payload).toBe(pending[5]!.payload);
    expect(deliveryPayloadParseCount() - before).toBe(1);
    expect(Object.keys(pending[0]!)).toEqual(Object.keys(outbox.get(pending[0]!.deliveryId)!));
    expect(JSON.parse(JSON.stringify(pending[0]))).toEqual(JSON.parse(JSON.stringify(outbox.get(pending[0]!.deliveryId))));
    outbox.close();
  });

  it("lanes go oldest head first, after a head overtaken by its own thread gives way", () => {
    const outbox = open();
    const a1 = outbox.admit(tick("a", "r1", "k-a1")).delivery;   // overtaken by a3
    const b1 = outbox.admit(input("b")).delivery;
    const a3 = outbox.admit(tick("a", "r3", "k-a3")).delivery;
    const boot = () => "boot";
    expect(outbox.claimNext("manager-1", boot, new Set())?.deliveryId).toBe(b1.deliveryId);
    expect(outbox.get(a1.deliveryId)?.state).toBe("cancelled");
    expect(outbox.get(a1.deliveryId)?.lastError).toBe(`superseded by ${a3.deliveryId}`);
    expect(outbox.claimNext("manager-1", boot, new Set())?.deliveryId).toBe(a3.deliveryId);
    outbox.close();
  });

  it("an overtaken thread is settled in one pass when its head is reached, oldest first", () => {
    const outbox = open();
    const thread = Array.from({ length: 50 }, (_, i) => outbox.admit(tick("a", `r${i}`, `k-${i}`)).delivery);
    const cancelled: string[] = [];
    outbox.on("state", (event: { deliveryId: string; state: string }) => { if (event.state === "cancelled") cancelled.push(event.deliveryId); });
    const { result: claimed, rows } = rowsRead(outbox, () => outbox.claimNext("manager-1", () => "boot", new Set()));
    expect(claimed?.deliveryId).toBe(thread[49]!.deliveryId);
    expect(cancelled).toEqual(thread.slice(0, 49).map(d => d.deliveryId));
    expect(rows).toBeLessThan(80);
    outbox.close();
  });

  it("M-4561: agents' messages on one thread are never replaced: the older one is claimed first, the newer waits behind it", () => {
    const outbox = open();
    const ask = outbox.admit(input("a", { correlationId: "t", sourceKey: "k-ask", payload: { type: "fleet_inbound", content: "q", meta: { requires_reply: "true" } } })).delivery;
    const upd = outbox.admit(input("a", { correlationId: "t", sourceKey: "k-upd" })).delivery;
    expect(outbox.claimNext("manager-1", () => "boot", new Set())?.deliveryId).toBe(ask.deliveryId);
    expect(outbox.get(upd.deliveryId)?.state).toBe("queued");
    outbox.close();
  });

  it("a retry still in backoff holds its lane; a later row of that target does not pass it", () => {
    const outbox = open();
    const first = outbox.admit(input("a")).delivery;
    outbox.admit(input("a"));
    setState(outbox, first.deliveryId, "retry_wait", new Date(Date.now() + 60_000).toISOString());
    expect(outbox.claimNext("manager-1", () => "boot", new Set())).toBeUndefined();
    setState(outbox, first.deliveryId, "retry_wait", new Date(Date.now() - 1).toISOString());
    expect(outbox.claimNext("manager-1", () => "boot", new Set())?.deliveryId).toBe(first.deliveryId);
    outbox.close();
  });

  it("the claim and expireStale run on indexes (the SQL they prepare, explained)", () => {
    const outbox = open();
    outbox.admit(tick("a", "r1", "k-1"));
    outbox.admit(tick("a", "r2", "k-2"));
    const db = dbOf(outbox), prepare = db.prepare.bind(db), seen: string[] = [];
    db.prepare = (sql: string) => { seen.push(sql); return prepare(sql); };
    try { outbox.claimNext("manager-1", () => "boot", new Set()); outbox.expireStale(); } finally { db.prepare = prepare; }
    const plans = seen.filter(sql => /^\s*SELECT/i.test(sql) && /FROM deliveries\b/.test(sql)).map(sql => {
      const params = (sql.match(/\?/g) ?? []).map(() => "x");
      return { sql: sql.replace(/\s+/g, " ").trim(), plan: JSON.stringify(prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params)) };
    });
    const planOf = (pattern: RegExp) => plans.find(p => pattern.test(p.sql))?.plan ?? "(not run)";
    expect(planOf(/SELECT DISTINCT target_instance/)).toContain("COVERING INDEX idx_delivery_state_target_seq");
    expect(planOf(/target_instance=\? AND state=\? ORDER BY created_seq LIMIT 1/)).toContain("idx_delivery_target_state_seq");
    expect(planOf(/created_at/)).toContain("idx_delivery_state_created");
    for (const { sql, plan } of plans) expect(plan, sql).not.toMatch(/"SCAN deliveries"/);
    outbox.close();
  });
});
