/**
 * S-345 (Fable S-343 F1/F2): Stop sharing keeps the owner's Pause, and every reader derives an exposure's state from the
 * one helper, so a Hub freeze (frozen_through only) and a member freeze (state='frozen') read the same.
 */
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import Database from "better-sqlite3";
import { person, s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { HubSharingService } from "../src/hub/sharing.js";
import { HubAgentPictures } from "../src/hub/agent-pictures.js";
import { createHubGroupImpactInventory } from "../src/hub/group-policy/impact-inventory.js";
import { createHubGroupAdminInventory } from "../src/hub/group-policy/admin-inventory.js";
import { HUB_GROUP_RESOURCES_MIGRATION } from "../src/hub/group-policy/resources.js";
import { agentPolicyDigest } from "../src/hub/representative.js";
import { clearStaleAgentCatalogs, HUB_AGENT_CATALOG_MIGRATION } from "../src/hub/agent-catalog.js";
import { effectiveExposureState, exposurePublishedSql, exposureShared, exposureSharedSql } from "../src/hub/exposure-state.js";

describe("effectiveExposureState", () => {
  const rows = [
    { state: "published", revision: 1, frozen_through: 0, sharing_paused: 0, want: "published" },
    { state: "published", revision: 1, frozen_through: 0, sharing_paused: 1, want: "paused" },
    { state: "published", revision: 2, frozen_through: 2, sharing_paused: 0, want: "frozen" },   // Hub freeze (owner Stop / admin)
    { state: "published", revision: 2, frozen_through: 2, sharing_paused: 1, want: "frozen" },   // a freeze outranks a pause
    { state: "published", revision: 3, frozen_through: 2, sharing_paused: 1, want: "paused" },   // republished after a Stop
    { state: "frozen", revision: 2, frozen_through: 2, sharing_paused: 0, want: "frozen" },      // member / personal freeze
    { state: "withdrawn", revision: 2, frozen_through: 0, sharing_paused: 0, want: "withdrawn" },
  ] as const;
  it.each(rows)("$state rev $revision frozen_through $frozen_through paused $sharing_paused → $want", row => {
    expect(effectiveExposureState(row)).toBe(row.want);
    expect(exposureShared(row)).toBe(row.want === "published" || row.want === "paused");
  });
  it("the SQL forms select exactly the rows the helper calls shared / published", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE hub_exposures(id TEXT PRIMARY KEY, state TEXT, revision INTEGER, frozen_through INTEGER, sharing_paused INTEGER)");
    rows.forEach((row, i) => db.prepare("INSERT INTO hub_exposures VALUES(?,?,?,?,?)").run(String(i), row.state, row.revision, row.frozen_through, row.sharing_paused));
    const ids = (where: string) => (db.prepare(`SELECT e.id FROM hub_exposures e WHERE ${where} ORDER BY e.id`).all() as { id: string }[]).map(r => r.id);
    expect(ids(exposureSharedSql("e"))).toEqual(rows.flatMap((row, i) => exposureShared(row) ? [String(i)] : []));
    expect(ids(exposurePublishedSql("e"))).toEqual(rows.flatMap((row, i) => effectiveExposureState(row) === "published" ? [String(i)] : []));
    expect(db.prepare(`SELECT COUNT(*) n FROM hub_exposures WHERE ${exposureSharedSql()}`).get()).toEqual({ n: rows.filter(row => exposureShared(row)).length });
  });
  it("no Hub reader re-derives the state inline (one owner: exposure-state.ts)", () => {
    // Writers that freeze a row may name the columns; personal/retirement.ts freezes every personal exposure once.
    const writers = ["exposure-state.ts", "personal/retirement.ts"], files: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts")) files.push(p); } };
    walk(join(__dirname, "../src/hub"));
    const offenders = files.filter(f => !writers.some(w => f.endsWith(w))).flatMap(f => readFileSync(f, "utf8").split("\n").map((line, i) => ({ f, i: i + 1, line })))
      .filter(({ line }) => /frozen_through\s*(>=|<)\s*\w*\.?revision\b/.test(line) || /\bstate\s*=\s*'published'/.test(line) && !/VALUES|CHECK/.test(line));
    expect(offenders.map(o => `${o.f}:${o.i}`)).toEqual([]);
  });
});

type Rig = Awaited<ReturnType<typeof s3bRig>>;
const rigs: Rig[] = [];
afterEach(async () => { for (const r of rigs.splice(0)) await r.close(); });
async function world() {
  let at = Date.now(); const ownerKey = person(); const r = await s3bRig({ now: () => at, administrator: ownerKey }); rigs.push(r);
  const owner = r.addPerson("owner", "owner", ownerKey); r.addPerson("asker");
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const link = r.link(randomUUID(), owner);
  const e = { id: randomUUID(), fleetId: link.fleetId, owner, displayName: "Helper", revision: 1,
    state: "published" as const, dataViewId: "agent", allowedTools: [], policyDigest: agentPolicyDigest("helper") };
  let snapshotRevision = 0;
  const publish = (revision: number) => r.http.receive(r.frame("exposure.snapshot", { revision: ++snapshotRevision, exposures: [{ ...e, revision }] }, link) as never, link);
  await publish(1);
  const granted = await r.fixtureGrant(o, { exposureId: e.id, exposureRevision: 1, login: "asker", days: 7 }); expect(granted.status).toBe(200);
  const core = new HubCore(r.httpDeps, r.sql), sessions = new HubSessions(core), sharing = new HubSharingService(core);
  const pause = async (paused: boolean, revision: number, sharingEpoch: number) =>
    sharing.change(sessions.context({ headers: { cookie: o.cookie } } as IncomingMessage), e.id, { revision, sharingEpoch, paused });
  const row = () => r.db.prepare("SELECT state,revision,frozen_through,sharing_paused,sharing_epoch FROM hub_exposures WHERE id=?").get(e.id) as
    { state: string; revision: number; frozen_through: number; sharing_paused: number; sharing_epoch: number };
  const mine = async () => (await r.call(o, "GET", "/hub/v1/exposures")).json.mine[0];
  const askable = async () => (await r.call(a, "GET", "/hub/v1/exposures")).json.askable;
  const activeFleet = () => r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.fleet", result: "completed", at }, state => {
    state.fleets.push({ id: link.fleetId, owner, generation: 1, status: "active", credentialHash: "a".repeat(64) });
  });
  return { r, o, e, link, core, publish, pause, row, mine, askable, activeFleet, now: () => at };
}

describe("F1: Stop sharing keeps the owner's Pause", () => {
  it("pause → Stop sharing → republish at the next revision stays paused", async () => {
    const w = await world();
    await w.pause(true, 1, 0);
    expect(await w.mine()).toMatchObject({ state: "paused" });
    await w.r.fixtureFreeze(w.o, w.e.id, 1);
    expect(w.row()).toMatchObject({ frozen_through: 1, sharing_paused: 1, sharing_epoch: 2 });   // Stop still bumps the epoch
    expect(await w.mine()).toMatchObject({ state: "frozen" });
    await w.publish(2);
    expect(w.row()).toMatchObject({ revision: 2, frozen_through: 1, sharing_paused: 1 });
    expect(await w.mine()).toMatchObject({ state: "paused", revision: 2 });
    expect(await w.askable()).toEqual([]);
    // The owner's own Resume still lifts it.
    await w.pause(false, 2, 2);
    expect(await w.mine()).toMatchObject({ state: "published", revision: 2 });
  });
  it("Stop without a Pause republishes as published", async () => {
    const w = await world();
    await w.r.fixtureFreeze(w.o, w.e.id, 1);
    await w.publish(2);
    expect(await w.mine()).toMatchObject({ state: "published", revision: 2 });
  });
});

describe("F2: readers see a Hub freeze", () => {
  it("the group impact inventory drops an exposure the owner stopped", async () => {
    const w = await world(); w.activeFleet(); HUB_GROUP_RESOURCES_MIGRATION.up(w.r.db);
    const inventory = createHubGroupImpactInventory({ db: w.r.db, transport: w.r.store, administrator: w.e.owner,
      inventory: createHubGroupAdminInventory({ db: w.r.db, transport: w.r.store, realm: "corp" }), current: () => true, now: w.now });
    const exposures = () => JSON.stringify(inventory.snapshot()).includes(w.e.id);
    expect(exposures()).toBe(true);
    await w.r.fixtureFreeze(w.o, w.e.id, 1);
    expect(w.row().state).toBe("published");   // the Hub freeze writes frozen_through only
    expect(exposures()).toBe(false);
  });
  it("agent pictures stop drawing an exposure the owner stopped", async () => {
    const w = await world(); w.activeFleet();
    w.r.db.prepare("INSERT INTO hub_agent_pictures(exposure_id,fleet_id,generation,updated_at) VALUES(?,?,1,?)").run(w.e.id, w.link.fleetId, w.now());
    const pictures = new HubAgentPictures(w.core);
    expect([...pictures.looksOf(w.link.fleetId).keys()]).toEqual([w.e.id]);
    await w.r.fixtureFreeze(w.o, w.e.id, 1);
    expect([...pictures.looksOf(w.link.fleetId).keys()]).toEqual([]);
  });
});

describe("F4: stale agent catalog rows", () => {
  it("are cleared at Hub start, and clearing an empty table is a no-op", () => {
    const db = new Database(":memory:"); HUB_AGENT_CATALOG_MIGRATION.up(db);
    db.prepare("INSERT INTO hub_agent_catalogs VALUES(?,?,?,?,?,?)").run(randomUUID(), "corp:owner", 1, "r1", "{}", 1);
    expect(clearStaleAgentCatalogs(db)).toBe(1);
    expect(db.prepare("SELECT COUNT(*) n FROM hub_agent_catalogs").get()).toEqual({ n: 0 });
    expect(clearStaleAgentCatalogs(db)).toBe(0);
  });
});
