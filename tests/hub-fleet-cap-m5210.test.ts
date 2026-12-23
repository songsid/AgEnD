/** M-5210: the 256 limit counts active Fleets; a revoked row may leave the state, and its id stays refused for good. */
import Database from "better-sqlite3";
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { addHubFleet, freeHubFleetPlaces, HUB_MAX_FLEETS, HUB_TRANSPORT_MIGRATION, HubTransportStore, type HubTransportState } from "../src/hub/store.js";
import { revokeHubFleet } from "../src/hub/fleet-revocation.js";
import { applyHubMigrations } from "../src/hub/db.js";
import { HubCore } from "../src/hub/http/core.js";
import { personKeyString } from "../src/hub/identity.js";
import type { PersonKey } from "../src/hub/types.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

type Row = HubTransportState["fleets"][number];
const owner: PersonKey = { realm: "corp", objectId: randomUUID() };
const active = (id: string = randomUUID(), who = owner): Row => ({ id, owner: who, credentialHash: randomBytes(32).toString("hex"), generation: 1, status: "active" });
const revoked = (id: string = randomUUID(), who = owner): Row => ({ id, owner: who, credentialHash: null, generation: 2, status: "revoked" });
const many = (n: number, make: () => Row) => Array.from({ length: n }, () => make());
const event = () => ({ at: 1, requestId: randomUUID(), actor: { kind: "local-host" as const }, action: "fixture.change", result: "completed" as const });
const ids = (db: Database.Database) => (db.prepare("SELECT fleet_id FROM hub_retired_fleets").all() as { fleet_id: string }[]).map(r => r.fleet_id);

const databases: Database.Database[] = [];
let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { databases.splice(0).forEach(db => db.close()); await rig?.close(); rig = undefined; });
function stored(fleets: Row[] = [], migrate = (db: Database.Database) => applyHubMigrations(db, [HUB_TRANSPORT_MIGRATION])) {
  const db = new Database(":memory:"); databases.push(db); migrate(db);
  let floor = 0;
  const open = () => new HubTransportStore(db, { floor: { read: () => floor, raise: n => { floor = n; } }, appendAudit() {} });
  const store = open(); store.initialize();
  if (fleets.length) store.mutate(event(), s => { s.fleets = fleets; });
  const add = (row: Row) => store.mutate(event(), (s, tx) => addHubFleet(s, tx, row));
  return { db, store, open, add, state: () => store.read() };
}

describe("the limit and what leaves the state", () => {
  it("refuses the 257th active Fleet and changes nothing", () => {
    const w = stored(many(HUB_MAX_FLEETS, active)), before = w.state();
    expect(freeHubFleetPlaces(before)).toBe(0);
    expect(() => w.add(active())).toThrow("backpressure");
    expect(w.state()).toEqual(before); expect(ids(w.db)).toEqual([]);
  });
  it("leaves every row alone while the state has room", () => {
    const old = revoked(), w = stored([old]), next = active();
    w.add(next); expect(w.state().fleets).toEqual([old, next]); expect(ids(w.db)).toEqual([]);
  });
  it("only a revoked row gives up its place, the one that joined first, and one per join", () => {
    const first = revoked(), second = revoked(), kept = many(HUB_MAX_FLEETS - 2, active), next = active();
    const w = stored([kept[0]!, first, ...kept.slice(1), second]);
    w.add(next);
    expect(w.state().fleets).toEqual([...kept, second, next]); expect(ids(w.db)).toEqual([first.id]);
    w.add(active()); expect(ids(w.db).sort()).toEqual([first.id, second.id].sort());
    expect(w.state().fleets.every(f => f.status === "active")).toBe(true);
    expect(() => w.add(active())).toThrow("backpressure");
  });
  it("takes joins past 256 over a Hub's life, with a bounded state and every id remembered across a reopen", () => {
    const w = stored(), used: string[] = [];
    for (let i = 0; i < 600; i++) {
      const row = active(); used.push(row.id); w.add(row);
      w.store.mutate(event(), s => revokeHubFleet(s, s.fleets.find(f => f.id === row.id)!));
    }
    expect(w.state().fleets).toHaveLength(HUB_MAX_FLEETS); expect(ids(w.db)).toHaveLength(600 - HUB_MAX_FLEETS);
    const again = w.open(), gone = again.revokedFleets();
    expect(used.every(id => gone.has(id))).toBe(true); expect(gone.has(randomUUID())).toBe(false);
  });
  it("refuses a used id whether its row is active, revoked or gone", () => {
    const [gone, here] = [revoked(), revoked()], live = active();
    const w = stored([gone, here, live, ...many(HUB_MAX_FLEETS - 3, revoked)]); w.add(active());
    expect(ids(w.db)).toEqual([gone.id]); const before = w.state();
    for (const id of [gone.id, here.id, live.id]) expect(() => w.add(active(id))).toThrow("backpressure");
    expect(w.state()).toEqual(before); expect(ids(w.db)).toEqual([gone.id]);
    const known = w.store.revokedFleets();
    expect([gone.id, here.id, live.id].map(id => known.has(id))).toEqual([true, true, false]);
  });
  it("a join that fails later in its transaction puts the revoked row back", () => {
    const w = stored(many(HUB_MAX_FLEETS, revoked)), before = w.state();
    expect(() => w.store.mutate(event(), (s, tx) => { addHubFleet(s, tx, active()); throw Error("later refusal"); })).toThrow("later refusal");
    expect(w.state()).toEqual(before); expect(ids(w.db)).toEqual([]);
    expect(() => addHubFleet(w.state(), w.db, active())).toThrow("unavailable");
  });
});

it("upgrades a full version 2 Hub in place: its bytes stay, and the next Fleet can join", () => {
  // Version 2 as shipped: the one state table.
  const v2 = { component: "s1-transport", version: 2, up: (db: Database.Database) => {
    db.exec("CREATE TABLE IF NOT EXISTS hub_transport_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), state TEXT NOT NULL)"); } };
  const live = active(), w = stored([...many(HUB_MAX_FLEETS - 1, revoked), live], db => applyHubMigrations(db, [v2]));
  const raw = () => w.db.prepare("SELECT state FROM hub_transport_state").get(), before = raw(), first = w.state().fleets[0]!.id;
  applyHubMigrations(w.db, [HUB_TRANSPORT_MIGRATION]);
  expect(raw()).toEqual(before); expect(ids(w.db)).toEqual([]);
  expect(w.db.prepare("SELECT version FROM hub_schema WHERE component='s1-transport'").get()).toEqual({ version: 3 });
  const next = active(); w.add(next);
  expect(w.state().fleets).toHaveLength(HUB_MAX_FLEETS); expect(w.state().fleets.filter(f => f.status === "active")).toEqual([live, next]);
  expect(ids(w.db)).toEqual([first]);
  applyHubMigrations(w.db, [HUB_TRANSPORT_MIGRATION]); expect(ids(w.db)).toEqual([first]);
});

describe("on a serving Hub", () => {
  const seed = (rows: Row[]) => rig!.store.mutate(event(), s => { s.fleets.push(...rows); });
  /** Fill the state, then let one more Fleet in: the first revoked row leaves. */
  const pushOut = () => { seed(many(HUB_MAX_FLEETS - rig!.store.read().fleets.length, revoked)); rig!.store.mutate(event(), (s, tx) => addHubFleet(s, tx, active())); };
  async function pair() {
    const r = rig!, admin = await r.signIn("admin");
    const offer = await r.call(admin, "POST", "/hub/v1/admin/pairings", { login: "admin" }); expect(offer.status, offer.text).toBe(200);
    const p = r.pairing.pair({ code: offer.json.code });
    const ctx = { requestId: randomUUID(), requirePerson: async () => r.admin, requireAdmin: async () => ({ kind: "directory", person: r.admin, sessionId: "s" }) } as never;
    await r.pairing.confirmOwner(ctx, p.pairingId, p.fingerprint); await r.pairing.approve(ctx, p.pairingId, p.fingerprint);
    return r.pairing.claim({ pairingId: p.pairingId, fleetId: p.fleetId, claimSecret: p.claimSecret });
  }
  it("pairs a Fleet when 256 were revoked, and refuses one when 256 are active", async () => {
    rig = await s3bRig(); seed(many(HUB_MAX_FLEETS, revoked));
    const result = await pair(); if (result.status !== "approved") throw Error("not approved");
    expect(rig.pairing.authenticate(result.credential)).toMatchObject({ fleetId: result.fleetId, generation: 1 });
    expect(rig.store.read().fleets).toHaveLength(HUB_MAX_FLEETS); expect(ids(rig.db)).toHaveLength(1);
    rig.store.mutate(event(), s => { s.fleets = many(HUB_MAX_FLEETS, active); });
    await expect(pair()).rejects.toThrow("backpressure"); expect(ids(rig.db)).toHaveLength(1);
  });
  it.each(["revoked", "gone"] as const)("keeps the agents of a Fleet whose row is %s hidden and unaskable, without group policy", async how => {
    const r = rig = await s3bRig(), member = r.addPerson("member", "Member"), browser = await r.signIn("admin");
    const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, r.admin); seed([active(fleetId, r.admin)]);
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner: r.admin, displayName: "Report helper",
      revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
    const room = await r.call(browser, "POST", "/hub/v1/rooms", { name: "Reports", people: [personKeyString(member)], agents: [exposureId] });
    expect(room.status, room.text).toBe(200);
    const core = new HubCore(r.httpDeps, r.sql), check = { requestId: randomUUID(), current: () => true };
    const mine = async () => (await r.call(browser, "GET", "/hub/v1/exposures")).json.mine.map((e: { id: string }) => e.id);
    const canAsk = async () => (await r.call(browser, "GET", `/hub/v1/rooms/${room.json.room.id}`)).json.members.find((m: { id: string }) => m.id === exposureId).canAsk;
    expect(r.httpDeps.groups).toBeUndefined();
    expect(await mine()).toEqual([exposureId]); expect(await canAsk()).toBe(true);
    expect((await core.groupExposure(exposureId, null, check)).source).toBe("legacy");

    link.alive = false; r.store.mutate(event(), s => revokeHubFleet(s, s.fleets.find(f => f.id === fleetId)!));
    if (how === "gone") pushOut();
    expect(r.store.read().fleets.some(f => f.id === fleetId)).toBe(how === "revoked");
    expect(r.db.prepare("SELECT state FROM hub_exposures WHERE id=?").get(exposureId)).toEqual({ state: "published" });
    expect(await mine()).toEqual([]); expect(await canAsk()).toBe(false);
    await expect(core.groupExposure(exposureId, null, check)).rejects.toMatchObject({ code: "revoked" });
  });
});
