/** M-5134: Administration's overview reads when each Fleet joined without walking that Fleet's audit history. */
import { afterEach, expect, it, vi } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { roleAuthorityWorld } from "./support/hub-role-authority-rig.js";
import { createHubGroupAuthorization } from "../src/hub/group-policy/authorization.js";
import { inspectHubGroupPolicyBinding } from "../src/hub/group-policy/store.js";
import { HubCompanyJoin } from "../src/hub/join/service.js";
import { HUB_COMPANY_JOIN_MIGRATION } from "../src/hub/join/store.js";
import { signCompanyDescriptor } from "../src/hub/join/descriptor.js";
import { signCompanyInvitation } from "../src/hub/join/invitation.js";
import { HUB_ENROLMENT_CODE_MIGRATION } from "../src/hub/enrolment-code.js";
import { HUB_PAIRING_NOTICES_MIGRATION, HubPairingNotices } from "../src/hub/pairing-notices.js";

const homes: string[] = [];
afterEach(() => { for (const p of homes.splice(0)) rmSync(p, { recursive: true, force: true }); });

async function world() {
  const w = await roleAuthorityWorld(), home = mkdtempSync(join(tmpdir(), "agend-fleet-joined-")); homes.push(home);
  for (const m of [HUB_COMPANY_JOIN_MIGRATION, HUB_ENROLMENT_CODE_MIGRATION, HUB_PAIRING_NOTICES_MIGRATION]) m.up(w.db);
  const groups = createHubGroupAuthorization({ db: w.db, administrator: w.root, directory: w.directory, policy: () => w.pool,
    binding: () => inspectHubGroupPolicyBinding(w.db, w.hubId, "corp", "g1"), audit: w.audit, current: w.options.current, now: w.options.now,
    version: w.options.version, advanceAuthorization: w.advance, refreshAuthorization() {}, management: w.authority });
  const key = generateKeyPairSync("ed25519"), identity = { hubId: w.hubId, webOrigin: "https://hub.example.test", memberOrigin: "https://member.example.test",
    spkiSha256: "a".repeat(64), issuerPublicKey: key.publicKey.export({ type: "spki", format: "pem" }).toString() };
  const notices = new HubPairingNotices({ db: w.db, store: w.store, administrator: w.root, directory: w.directory, audit: w.audit,
    current: w.options.current, now: w.options.now, transport: () => null });
  const mount = () => new HubCompanyJoin({ home, db: w.db, store: w.store, audit: w.audit, groups, notices, identity, certificatePem: "synthetic",
    administrator: w.root, eventDays: 30, current: w.options.current, now: w.options.now, management: w.authority,
    descriptor: signCompanyDescriptor(identity, key.privateKey), signInvitation: claims => signCompanyInvitation(claims, key.privateKey) });
  const record = (fleetId: string, action: string, at: number, result: "allowed" | "denied" | "completed" = "allowed") =>
    w.db.transaction(() => { w.audit.appendInTransaction({ id: randomUUID(), sequence: 0, at, requestId: randomUUID(), actor: { kind: "local-host" }, action, result, policyVersion: 1, fleetId }, w.db); })();
  return { db: w.db, mount, record };
}
const indexes = (db: Awaited<ReturnType<typeof world>>["db"]) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='hub_audit'").all() as { name: string }[]).map(r => r.name);

it("answers when each Fleet joined exactly as a read of its whole audit history does", async () => {
  const w = await world(), service = w.mount(), fleet = () => randomUUID();
  const joined = ["pairing.claimed", "company-join.group-approved", "company-join.admin-approved", "company-join.code-approved"].map((action, i) => {
    const id = fleet(); w.record(id, "group-policy.pair-fleet", 10); w.record(id, action, 100 + i); w.record(id, "member.connected", 500); return id;
  });
  const twice = fleet(); w.record(twice, "company-join.code-approved", 900); w.record(twice, "pairing.claimed", 300);   // the first written, not the lowest time
  const refusedThenJoined = fleet(); w.record(refusedThenJoined, "pairing.claimed", 200, "denied"); w.record(refusedThenJoined, "pairing.claimed", 700);
  const refused = fleet(); w.record(refused, "pairing.claimed", 200, "denied");
  const automatic = fleet(); w.record(automatic, "pairing.automatically-approved", 200);
  const busy = fleet(); for (let i = 0; i < 50; i++) w.record(busy, "group-policy.pair-fleet", i);
  const unknown = fleet(), all = [...joined, twice, refusedThenJoined, refused, automatic, busy, unknown];

  const walked = (id: string) => (w.db.prepare("SELECT at,action,result FROM hub_audit NOT INDEXED WHERE fleet_id=? ORDER BY sequence").all(id) as { at: number; action: string; result: string }[])
    .find(r => r.result === "allowed" && ["pairing.claimed", "company-join.group-approved", "company-join.admin-approved", "company-join.code-approved"].includes(r.action))?.at ?? null;
  const batch = service.fleetDisplays(all);
  expect(all.map(id => batch.get(id)!.createdAt)).toEqual(all.map(walked));
  expect(all.map(id => batch.get(id)!.createdAt)).toEqual([100, 101, 102, 103, 900, 700, null, null, null, null]);
  for (const id of all) expect(service.fleetDisplay(id)).toEqual(batch.get(id));
});

it("adds the index to a Hub that has none, and the query it runs uses only that index", async () => {
  const w = await world(); w.mount();
  w.db.exec("DROP INDEX hub_audit_fleet_joined");
  const service = w.mount();
  expect(indexes(w.db)).toContain("hub_audit_fleet_joined");
  expect(() => w.mount()).not.toThrow();   // every later start finds it there

  const id = randomUUID(); for (let i = 0; i < 200; i++) w.record(id, "group-policy.pair-fleet", i);
  expect(w.db.prepare("SELECT COUNT(*) AS n FROM hub_audit INDEXED BY hub_audit_fleet_joined WHERE action IN('pairing.claimed','company-join.group-approved','company-join.admin-approved','company-join.code-approved') AND result='allowed'").get()).toEqual({ n: 0 });
  const prepare = vi.spyOn(w.db, "prepare");
  service.fleetDisplay(id);
  const sql = prepare.mock.calls.map(([text]) => text).filter(text => text.includes("FROM hub_audit "));
  prepare.mockRestore();
  expect(sql).toHaveLength(1);
  expect((w.db.prepare(`EXPLAIN QUERY PLAN ${sql[0]}`).all(id) as { detail: string }[]).map(r => r.detail))
    .toEqual(["SEARCH hub_audit USING INDEX hub_audit_fleet_joined (fleet_id=?)"]);
});
