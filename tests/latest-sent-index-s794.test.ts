/** S-794: when an agent last sent something is one step in an index, not a read of everything it ever sent; and the sweep's jobs are named apart. */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { FleetManager } from "../src/fleet-manager.js";
import { resetSyncWorkAttributionForTests, slowSyncWorkSince } from "../src/sync-work-attribution.js";

const roots: string[] = [], open: DeliveryOutbox[] = [];
afterEach(() => { for (const o of open.splice(0)) o.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const at = (root: string) => { const o = new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-1"); open.push(o); return o; };
const fresh = () => { const root = mkdtempSync(join(tmpdir(), "agend-s794-")); roots.push(root); return root; };
const db = (o: DeliveryOutbox) => (o as unknown as { db: { prepare(sql: string): { all(...a: unknown[]): any[]; run(...a: unknown[]): unknown }; exec(sql: string): void } }).db;
let seq = 0;
const send = (o: DeliveryOutbox, from: string, time: string) => {
  const id = `op-${++seq}`;
  const { delivery } = o.admit({ operationId: id, sourceKey: `mcp:${from}:${id}:b:fleet_inbound`, sourceInstance: from, sourceDaemonBootId: "boot", targetInstance: "b", kind: "fleet_inbound", payload: { type: "fleet_inbound", content: id, meta: {} } }) as any;
  db(o).prepare("UPDATE deliveries SET created_at=? WHERE delivery_id=?").run(time, delivery.deliveryId);
};
const plan = (o: DeliveryOutbox) => db(o).prepare("EXPLAIN QUERY PLAN SELECT MAX(created_at) AS at FROM deliveries WHERE source_instance=?").all("a").map((r) => r.detail).join(" | ");

describe("latestSentAt", () => {
  it("answers from the index alone, whatever order the messages came in", () => {
    const o = at(fresh()); expect(o.latestSentAt("a")).toBeNull();
    send(o, "a", "2026-12-24T10:00:00.000Z"); send(o, "a", "2026-12-24T12:00:00.000Z"); send(o, "a", "2026-12-24T11:00:00.000Z"); send(o, "c", "2026-12-24T15:00:00.000Z");
    expect([o.latestSentAt("a"), o.latestSentAt("c"), o.latestSentAt("nobody")]).toEqual([Date.parse("2026-12-24T12:00:00.000Z"), Date.parse("2026-12-24T15:00:00.000Z"), null]);
    expect(plan(o)).toMatch(/USING COVERING INDEX idx_delivery_source_created/);
  });
  it("a database from before gets the index when it is opened, and keeps its messages", () => {
    const root = fresh(), old = at(root); send(old, "a", "2026-12-24T10:00:00.000Z"); db(old).exec("DROP INDEX idx_delivery_source_created"); expect(plan(old)).not.toContain("idx_delivery_source_created");
    old.close(); open.splice(open.indexOf(old), 1);
    const o = at(root); expect(plan(o)).toContain("idx_delivery_source_created"); expect(o.latestSentAt("a")).toBe(Date.parse("2026-12-24T10:00:00.000Z"));
    // Opened again, with the index there already: nothing happens to it.
    o.close(); open.splice(open.indexOf(o), 1); const again = at(root), made = db(again).prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='idx_delivery_source_created'").all()[0]!.n; expect([made, again.latestSentAt("a")]).toEqual([1, Date.parse("2026-12-24T10:00:00.000Z")]);
  });
});
describe("the sweep on the 30 s timer", () => {
  it("runs its four jobs in the same order as before, each under a name of its own", () => {
    resetSyncWorkAttributionForTests(); const ran: string[] = [], since = performance.now(), slow = (job: string) => { ran.push(job); const end = performance.now() + 55; while (performance.now() < end); };
    const fleet = { deliveryOutbox: { remindReplyObligations: (name: string) => slow("remind " + name) }, shuttingDown: false, daemons: new Map([["idle", { getInstanceState: () => "idle" }], ["busy", { getInstanceState: () => "working" }]]),
      logger: { error() {} }, sweepContactAuthorizationOutcomes: () => slow("contacts"), expireReplyObligations: () => slow("expire"), tickDispatcherLiveness: () => slow("liveness") };
    FleetManager.prototype.sweepReplyObligations.call(fleet as never);
    expect(ran).toEqual(["contacts", "expire", "remind idle", "liveness"]);
    const named = slowSyncWorkSince(since, performance.now()).map((w) => w.caller);
    expect(named).toEqual(expect.arrayContaining(["fleet.contactOutcomes", "fleet.replyExpiry", "fleet.replyReminders", "fleet.dispatcherLiveness"]));
  });
});
