/**
 * S-394 (M-4541 P1-3, Company Join on): unauthenticated push (and push + cancel) rows were kept for the audit days and filled
 * the 1024-row request table, so real redemptions were refused (429 backpressure) for weeks. Behaviour-neutral fix (Fable,
 * the leader's security-fix rule): only when the cap would refuse does insert() make room, from requests nobody took up
 * (no person bound, nothing issued) whose ten-minute outer deadline has passed, oldest first. Without cap pressure such a
 * record is still read as before; a bound row is never evicted and keeps its retention. Real store + migration (SQLite).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { provisionHubIdentity } from "../src/hub/tls.js";
import { pkceChallenge } from "../src/hub/join/protocol.js";
import { CompanyJoinRecords, HUB_COMPANY_JOIN_MIGRATION, type JoinRecord } from "../src/hub/join/store.js";
import { sha256 } from "../src/hub/identity.js";

const DAY = 86_400_000, OUTER = 600_000;
let hub: JoinRecord["binding"]["hub"], publicKey: string, home: string;
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "agend-s394-")); chmodSync(home, 0o700);
  const id = await provisionHubIdentity({ home, memberOrigin: "https://hub.example.test:9443" });
  hub = { hubId: id.hubId, spkiSha256: id.spkiSha256, issuerPublicKey: id.issuerPublicKey, memberOrigin: "https://hub.example.test:9443", webOrigin: "https://hub.example.test" };
  publicKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
}, 60_000);
const dbs: Database.Database[] = [];
afterEach(() => { for (const d of dbs.splice(0)) d.close(); });

function store() {
  const db = new Database(":memory:"); dbs.push(db); HUB_COMPANY_JOIN_MIGRATION.up(db);
  const clock = { now: 1_800_000_000_000 };
  const records = new CompanyJoinRecords(db, () => clock.now);
  /** A push as the service makes it: unbound, pending (or ended as cancelled), outer deadline in ten minutes, kept 30 days. */
  const record = (stage: JoinRecord["stage"] = "pending"): JoinRecord => {
    const requestId = randomUUID(), createdAt = clock.now;
    return { v: 1, binding: { hub, requestId, operationId: randomUUID(), fleetId: randomUUID(), publicKey, fleetOrigin: "http://127.0.0.1:43210",
      verifierS256: pkceChallenge(randomBytes(32).toString("base64url")) }, version: 1, label: "Fleet", stateHash: sha256(requestId), stage, createdAt,
      outerDeadline: createdAt + OUTER, retainUntil: createdAt + 30 * DAY, browserHash: null, browserOrigin: null, owner: null, sessionId: null,
      approvedAt: null, redeemDeadline: null, deliveryDeadline: null, issuedHash: null, reason: stage === "ended" ? "cancelled" : null,
      delivery: null, receipt: null, invitationId: null, approvedBy: null, supersedesFleetId: null, enrolmentCodeId: null } as JoinRecord;
  };
  const insert = (r: JoinRecord) => db.transaction(() => records.insert(r))();
  const count = () => (db.prepare("SELECT COUNT(*) n FROM hub_company_join_requests").get() as { n: number }).n;
  /**
   * `n` unauthenticated rows. Cancelled (push + cancel): all at once — an ended row is not live-pending. Not cancelled: in
   * rounds of 200 ten minutes apart, as the 256 live-pending cap lets an attacker push them.
   */
  const flood = (n: number, cancelled: boolean) => {
    const ids: string[] = [];
    while (ids.length < n) {
      for (let i = 0; i < 200 && ids.length < n || cancelled && ids.length < n; i++) { const r = record(cancelled ? "ended" : "pending"); insert(r); ids.push(r.binding.requestId); }
      if (!cancelled && ids.length < n) clock.now += OUTER;
    }
    return ids;
  };
  /** A person bound to it (as approval does): its row carries the person, and it is never a request nobody took up. */
  const bind = (id: string) => db.transaction(() => {
    const r = records.get(id);
    records.save({ ...r, owner: { realm: "corp", objectId: randomUUID() }, version: r.version + 1 }, r.version);
  })();
  return { db, clock, records, record, insert, count, flood, bind };
}

describe("S-394: the request table under an unauthenticated flood", () => {
  it.each([true, false])("a flood (cancelled: %s) cannot block a legitimate redemption once its outer deadlines pass", (cancelled) => {
    const s = store();
    const flood = s.flood(1024, cancelled);
    expect(s.count()).toBe(1024);
    const newest = s.records.get(flood.at(-1)!), oldest = s.records.get(flood[0]!);
    // While every flood row is inside its ten minutes (the cancelled flood came at once), the cap holds: nothing live goes.
    if (cancelled) {
      s.clock.now = newest.outerDeadline - 1;
      expect(() => s.insert(s.record())).toThrow(expect.objectContaining({ code: "backpressure" }));
    }
    // Past the flood rows' outer deadlines: a real redemption's push is admitted; the oldest flood row made room for it.
    s.clock.now = newest.outerDeadline + 1;
    const legit = s.record();
    expect(() => s.insert(legit)).not.toThrow();
    expect(s.count()).toBe(1024);
    expect(s.records.get(legit.binding.requestId).stage).toBe("pending");
    expect(() => s.records.get(oldest.binding.requestId)).toThrow(expect.objectContaining({ code: "not-found" }));   // oldest first
    expect(s.records.get(flood[1]!).stage).toBe(cancelled ? "ended" : "pending");                                     // only as many as needed
    // An attacker's next round is pending again, under the same rule: the table keeps taking real redemptions.
    for (let i = 0; i < 200; i++) s.insert(s.record());
    s.clock.now += OUTER + 1;
    expect(() => s.insert(s.record())).not.toThrow();
  });

  it("without cap pressure an expired unbound record is still read as before (status, tombstone)", () => {
    const s = store();
    const old = s.record(); s.insert(old);
    s.clock.now += OUTER + 1;
    s.insert(s.record());
    expect(s.records.get(old.binding.requestId)).toMatchObject({ stage: "pending", retainUntil: old.retainUntil });
  });

  it("bound rows are never evicted and keep their retention; the cap refuses instead", () => {
    const s = store();
    const flood = s.flood(1024, false);
    for (const id of flood) s.bind(id);
    s.clock.now = s.records.get(flood.at(-1)!).outerDeadline + 1;
    expect(() => s.insert(s.record())).toThrow(expect.objectContaining({ code: "backpressure" }));
    expect(s.count()).toBe(1024);
    expect(s.records.get(flood[0]!).retainUntil).toBe(s.records.get(flood[0]!).createdAt + 30 * DAY);
  });

  it("a mixed table gives up only its expired unbound rows, never a bound or an issued one", () => {
    const s = store();
    const flood = s.flood(1024, false);
    for (const id of flood.slice(0, 1023)) s.bind(id);                 // one unbound row left, the newest
    // An unbound row with an issued result (as the store would never write it, made by hand) is not evicted either.
    s.db.prepare("UPDATE hub_company_join_requests SET body=json_set(body,'$.issuedHash',?) WHERE id=?").run("a".repeat(64), flood[1023]);
    s.clock.now = s.records.get(flood[1023]!).outerDeadline + 1;
    expect(() => s.insert(s.record())).toThrow(expect.objectContaining({ code: "backpressure" }));
    s.db.prepare("UPDATE hub_company_join_requests SET body=json_set(body,'$.issuedHash',json('null')) WHERE id=?").run(flood[1023]);
    expect(() => s.insert(s.record())).not.toThrow();
    expect(s.db.prepare("SELECT COUNT(*) n FROM hub_company_join_requests WHERE person IS NOT NULL").get()).toEqual({ n: 1023 });
  });
});
afterEach(() => {});
process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* temp */ } });
