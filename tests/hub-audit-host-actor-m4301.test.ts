/** M-4301: the Hub audit actor of a host change made over the fixed link, and what the audit accepts as one. */
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { randomBytes, randomUUID } from "node:crypto";
import { applyHubMigrations } from "../src/hub/db.js";
import { createHubAudit, HUB_AUDIT_MIGRATION, HUB_AUDIT_LINK_WHO_MAX } from "../src/hub/audit/index.js";
import { hostAuditActor } from "../src/hub/audit/host-actor.js";

const dbs: Database.Database[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });
function store() {
  const db = new Database(":memory:"); dbs.push(db);
  applyHubMigrations(db, [HUB_AUDIT_MIGRATION]);
  const audit = createHubAudit({ db, contentKey: randomBytes(32), now: () => 1000 });
  const write = (actor: unknown) => db.transaction(() => audit.appendInTransaction(
    { id: randomUUID(), sequence: 1, at: 1000, requestId: "r", actor: actor as never, action: "hub.web-address.changed", result: "completed", policyVersion: 1 }, db)).immediate();
  return { db, audit, write };
}

describe("hostAuditActor", () => {
  it("on the computer: plain local-host; over the link: via link with the session's label", () => {
    expect(hostAuditActor()).toEqual({ kind: "local-host" });
    expect(hostAuditActor(null)).toEqual({ kind: "local-host" });
    expect(hostAuditActor({ who: "Alex" })).toEqual({ kind: "local-host", via: "link", who: "Alex" });
  });
  it("a label the audit would refuse is made one it keeps, so the 'via link' fact is never lost", () => {
    expect(hostAuditActor({ who: "A\u0000l\nex" })).toEqual({ kind: "local-host", via: "link", who: "A l ex" });
    expect((hostAuditActor({ who: "x".repeat(500) }) as { who?: string }).who).toHaveLength(HUB_AUDIT_LINK_WHO_MAX);
    expect(hostAuditActor({ who: " \n " })).toEqual({ kind: "local-host", via: "link", who: "?" });
    const s = store();
    for (const who of ["A\u0000l\nex", "x".repeat(500), " \n "]) expect(() => s.write(hostAuditActor({ who }))).not.toThrow();
  });
});

describe("the audit's write check for a host actor", () => {
  it("takes plain local-host and local-host via link with a label; the chain verifies", () => {
    const s = store();
    s.write({ kind: "local-host" }); s.write({ kind: "local-host", via: "link", who: "Alex" });
    expect(s.audit.verifyChain()).toEqual({ ok: true, checked: 2 });
  });
  it.each([
    ["another via", { kind: "local-host", via: "lan", who: "Alex" }],
    ["via without who", { kind: "local-host", via: "link" }],
    ["who without via", { kind: "local-host", who: "Alex" }],
    ["an extra key", { kind: "local-host", via: "link", who: "Alex", sessionId: "s" }],
    ["an extra key after who", { kind: "local-host", via: "link", who: "Alex", zone: "z" }],
    ["an extra key on plain local-host", { kind: "local-host", sessionId: "s" }],
    ["an empty label", { kind: "local-host", via: "link", who: "" }],
    ["a control character", { kind: "local-host", via: "link", who: "Al\nex" }],
    ["a label too long", { kind: "local-host", via: "link", who: "x".repeat(HUB_AUDIT_LINK_WHO_MAX + 1) }],
    ["a non-string label", { kind: "local-host", via: "link", who: 7 }],
  ])("refuses %s", (_name, actor) => {
    const s = store();
    expect(() => s.write(actor)).toThrow("invalid actor");
    expect(s.db.prepare("SELECT count(*) n FROM hub_audit").get()).toEqual({ n: 0 });
  });
});
