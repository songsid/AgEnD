// M-4183 S-317: the Hub side of owner-manage-v1 (docs/design/hub-owner-management-in-fleet.md §2 G3–G10, §5).
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { person, s3bRig } from "./helpers/hub-s3b-rig.js";
import { hubRig } from "./helpers/hub-rig.js";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { hubLinkCapabilities } from "../src/hub/compose/server.js";
import { hubWelcomeCapabilities, OWNER_IN_FLIGHT } from "../src/hub/server.js";
import { HUB_FLEET_UPDATE_CAPABILITY, HUB_OPTIONAL_CAPABILITIES } from "../src/hub/protocol.js";
import { HUB_OWNER_MANAGE_CAPABILITY, OWNER_PAGE_BYTES, ownerResultSchema, type HubOwnerResult } from "../src/hub/owner-manage-model.js";
import { ownerPage } from "../src/hub/owner-manage.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { HubRoomAgents } from "../src/hub/rooms/agents.js";
import type { HubLinkContext } from "../src/hub/server.js";
import type { PersonKey } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
const rigs: Rig[] = [];
let net: Awaited<ReturnType<typeof hubRig>> | undefined, ports: ReturnType<typeof hubListenerPorts> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  for (const r of rigs.splice(0)) await r.close();
  await net?.close(); await ports?.close(); net = undefined; ports = undefined;
});
const DAY = 86_400_000;
const FEATURES = ["welcome-caps-v1", HUB_FLEET_UPDATE_CAPABILITY, HUB_OWNER_MANAGE_CAPABILITY];

async function world(o: { ownerAdmin?: boolean } = {}) {
  let now = 1_800_000_000_000;
  const ownerKey = person();
  const r = await s3bRig({ now: () => now, ...(o.ownerAdmin ? { administrator: ownerKey } : {}) }); rigs.push(r);
  const owner = r.addPerson("owner", "Owner", ownerKey); r.addPerson("reader", "Reader"); r.addPerson("second", "Second");
  for (const login of ["owner", "reader", "second"]) await r.signIn(login);   // a grant names people the Hub has seen
  const fleetId = randomUUID(), fleet2 = randomUUID();
  r.store.mutate({ requestId: randomUUID(), at: now, actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active" },
      { id: fleet2, owner, generation: 1, credentialHash: "b".repeat(64), status: "active" });
  });
  const link = r.link(fleetId, owner, 1, FEATURES), link2 = r.link(fleet2, owner, 1, FEATURES);
  const e1 = randomUUID(), e2 = randomUUID();
  const exposure = (id: string, fleet: string, revision = 1) => ({ id, fleetId: fleet, owner, revision, displayName: "Documents", state: "published" as const,
    dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const snapshot = (revision: number, l: HubLinkContext, rows: ReturnType<typeof exposure>[]) => r.http.receive(r.frame("exposure.snapshot", { revision, exposures: rows }, l) as never, l);
  await snapshot(1, link, [exposure(e1, fleetId)]); await snapshot(1, link2, [exposure(e2, fleet2)]);
  const raw = (l: HubLinkContext, op: string, input: unknown, operationId?: string) => r.http.owner({ op, input, ...(operationId ? { operationId } : {}) } as never, l);
  const call = async (l: HubLinkContext, op: string, input: unknown, operationId?: string): Promise<any> => {
    const out = (await raw(l, op, input, operationId)).result;
    expect(ownerResultSchema.safeParse(out).success).toBe(true);
    return out.ok ? out.value : out;
  };
  const grant = (login = "reader", operationId = randomUUID(), extra: Record<string, unknown> = {}) =>
    call(link, "grant", { exposureId: e1, exposureRevision: 1, subject: { kind: "person", person: r.people.get(login)!.key }, login, days: 7, ...extra }, operationId);
  const refused = (code: string) => expect.objectContaining({ ok: false, code });
  return { r, owner, link, link2, fleetId, fleet2, e1, e2, exposure, snapshot, raw, call, grant, refused, now: () => now, advance: (ms: number) => { now += ms; } };
}
type World = Awaited<ReturnType<typeof world>>;
/** A group grant, as M-4147's admin route leaves it (the person grant's row re-pointed at a GUID-bound group). */
function asGroup(w: World, grantId: string): PersonKey {
  const group = { realm: "corp", objectId: randomUUID() };
  w.r.db.prepare("UPDATE hub_grants SET subject_kind='group', subject=?, subject_label='CN=Ops,DC=corp' WHERE id=?").run(personKeyString(group), grantId);
  return group;
}
function groupRoom(w: World, name: string, exposureId = w.e1, owner = personKeyString(w.owner)) {
  const id = randomUUID(), db = w.r.db;
  db.prepare("INSERT INTO hub_group_rooms(id,name,created_by,created_at) VALUES(?,?,?,?)").run(id, name, owner, w.now());
  db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'manager',0)").run(randomUUID(), id, personKeyString(w.r.people.get("reader")!.key));
  db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence,owner_at_join) VALUES(?,?,'agent',?,'member',0,?)").run(randomUUID(), id, exposureId, owner);
  return id;
}

it("negotiates owner-manage-v1 only with a member that reads the newer welcome", () => {
  const caps = hubLinkCapabilities({ ownerManageV1: true, features: [HUB_FLEET_UPDATE_CAPABILITY] });
  expect(caps).toContain(HUB_OWNER_MANAGE_CAPABILITY);
  expect(hubLinkCapabilities({ features: [HUB_FLEET_UPDATE_CAPABILITY] })).not.toContain(HUB_OWNER_MANAGE_CAPABILITY);
  expect(hubWelcomeCapabilities(caps, ["welcome-caps-v1"])).not.toContain(HUB_OWNER_MANAGE_CAPABILITY);
  expect(hubWelcomeCapabilities(caps, ["welcome-caps-v1", HUB_FLEET_UPDATE_CAPABILITY])).toContain(HUB_OWNER_MANAGE_CAPABILITY);
});

it("answers only for this Fleet's own exposures, never a personal agent (G4)", async () => {
  const w = await world();
  const view = await w.call(w.link, "view", {});
  expect(view.exposures.map((e: { id: string }) => e.id)).toEqual([w.e1]);
  expect(view).toMatchObject({ canGrantGroups: false, ownerName: "Owner" });
  expect(await w.call(w.link, "detail", { exposureId: w.e2 })).toEqual(w.refused("not-found"));
  expect(await w.grant("reader", randomUUID(), { exposureId: w.e2 })).toEqual(w.refused("not-found"));
  expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_grants").get()).toEqual({ n: 0 });
  // Another owner's Fleet link (the same Fleet id, a different paired owner) is stale, not a way in.
  const other = w.r.link(w.fleetId, w.r.people.get("second")!.key, 1, FEATURES);
  expect(await w.call(other, "view", {})).toEqual(w.refused("stale"));
  // The same owner's personal agent (no Fleet): never reachable from a Fleet link.
  const agent = randomUUID(), personal = randomUUID(), db = w.r.db, owner = personKeyString(w.owner);
  db.prepare("INSERT INTO hub_personal_agents(id,owner,machine_id,cli,created_at,updated_at) VALUES(?,?,?,'codex',?,?)").run(agent, owner, randomUUID(), w.now(), w.now());
  const row = { ...(db.prepare("SELECT * FROM hub_exposures WHERE id=?").get(w.e1) as Record<string, unknown>), id: personal, source_kind: "personal", fleet_id: null,
    data_view_id: null, allowed_tools: null, policy_digest: null, personal_agent_id: agent };
  db.prepare(`INSERT INTO hub_exposures(${Object.keys(row).join(",")}) VALUES(${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row));
  expect(await w.call(w.link, "detail", { exposureId: personal })).toEqual(w.refused("not-found"));
  expect(await w.call(w.link, "intro", { exposureId: personal, revision: 1, text: "Hi" }, randomUUID())).toEqual(w.refused("not-found"));
  expect((await w.call(w.link, "view", {})).exposures.map((e: { id: string }) => e.id)).toEqual([w.e1]);
  // An exposure on this Fleet that belongs to someone else (a row left from an earlier owner) is not this owner's.
  db.prepare("UPDATE hub_exposures SET owner=? WHERE id=?").run(personKeyString(w.r.people.get("second")!.key), w.e1);
  expect(await w.call(w.link, "detail", { exposureId: w.e1 })).toEqual(w.refused("not-found"));
  db.prepare("UPDATE hub_exposures SET owner=? WHERE id=?").run(owner, w.e1);
  // A withdrawn exposure leaves the list.
  await w.snapshot(2, w.link, []);
  expect((await w.call(w.link, "view", {})).exposures).toEqual([]);
});

it("records a write with its effect and replays it only to the same Fleet, generation, owner and input (G10)", async () => {
  const w = await world(), op = randomUUID();
  const first = await w.grant("reader", op);
  expect(first).toMatchObject({ revision: 1, expiresAt: w.now() + 7 * DAY });
  expect(await w.grant("reader", op)).toEqual(first);
  expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_grants").get()).toEqual({ n: 1 });
  expect(w.r.audits.filter(a => a.action === "owner.fleet-request")).toEqual([expect.objectContaining({ fleetId: w.fleetId, exposureId: w.e1, reasonCode: "grant" })]);
  expect(await w.grant("reader", op, { days: 8 })).toEqual(w.refused("conflict"));
  // The operation id is the Fleet's own: another Fleet of the same owner gets no recorded answer.
  expect(await w.call(w.link2, "grant", { exposureId: w.e1, exposureRevision: 1, subject: { kind: "person", person: w.r.people.get("reader")!.key }, login: "reader", days: 7 }, op))
    .toEqual(w.refused("not-found"));
  // A replay passes the same checks a fresh call does: a disabled owner gets no stored answer.
  w.r.setEligible("owner", false); w.r.forgetEligibility("owner");
  expect(await w.grant("reader", op)).toEqual(w.refused("owner-ineligible"));
  w.r.setEligible("owner", true); w.r.forgetEligibility("owner");
  w.r.store.mutate({ requestId: randomUUID(), at: w.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => { state.fleets.find(f => f.id === w.fleetId)!.generation++; });
  expect(await w.grant("reader", op)).toEqual(w.refused("stale"));
  w.r.store.mutate({ requestId: randomUUID(), at: w.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => { state.fleets.find(f => f.id === w.fleetId)!.generation--; });
  expect(await w.grant("reader", op)).toEqual(first);
  // A replay re-checks G4: an exposure no longer on this Fleet gets no stored answer.
  w.r.db.prepare("UPDATE hub_exposures SET fleet_id=? WHERE id=?").run(w.fleet2, w.e1);
  expect(await w.grant("reader", op)).toEqual(w.refused("not-found"));
  w.r.db.prepare("UPDATE hub_exposures SET fleet_id=? WHERE id=?").run(w.fleetId, w.e1);
  // Kept a day: the next write prunes it.
  w.advance(DAY + 1);
  expect(await w.call(w.link, "revoke", { grantId: first.grantId, revision: 1 }, randomUUID())).toEqual({});
  expect(w.r.db.prepare("SELECT op FROM hub_owner_operations").all()).toEqual([{ op: "revoke" }]);
});

it("refuses stale revisions and a shorter extension; an extension keeps the room open", async () => {
  const w = await world(), g = await w.grant();
  expect(await w.grant("second", randomUUID(), { exposureRevision: 2 })).toEqual(w.refused("conflict"));
  const reader = await w.r.signIn("reader");
  const room = await w.r.call(reader, "POST", "/hub/v1/rooms", { exposureId: w.e1, grantId: g.grantId }); expect(room.status).toBe(200);
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 2, days: 30 }, randomUUID())).toEqual(w.refused("conflict"));
  const longer = await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, randomUUID());
  expect(longer).toEqual({ grantId: g.grantId, revision: 2, expiresAt: w.now() + 30 * DAY });
  expect(w.r.audits.filter(a => a.action === "grant.extended")).toEqual([expect.objectContaining({ exposureId: w.e1 })]);
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 2, days: 3 }, randomUUID())).toEqual(w.refused("not-longer"));
  expect(w.r.db.prepare("SELECT state, grant_id FROM hub_rooms WHERE id=?").get(room.json.room.id)).toEqual({ state: "active", grant_id: g.grantId });
  expect(await w.call(w.link, "revoke", { grantId: g.grantId, revision: 1 }, randomUUID())).toEqual(w.refused("conflict"));
  expect(await w.call(w.link, "revoke", { grantId: g.grantId, revision: 2 }, randomUUID())).toEqual({});
  expect(await w.call(w.link2, "extend", { grantId: g.grantId, revision: 3, days: 30 }, randomUUID())).toEqual(w.refused("not-found"));
});

it("leaves AD groups to a Hub administrator: Roles off reads the configured administrator", async () => {
  const plain = await world(), g = await plain.grant(); asGroup(plain, g.grantId);
  expect(await plain.call(plain.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, randomUUID())).toEqual(plain.refused("denied"));
  const admin = await world({ ownerAdmin: true }), h = await admin.grant(); asGroup(admin, h.grantId);
  expect(await admin.call(admin.link, "extend", { grantId: h.grantId, revision: 1, days: 30 }, randomUUID())).toMatchObject({ revision: 2 });
});

it("leaves AD groups to a Hub administrator: Roles on asks the authority with the owner's own context", async () => {
  const w = await world(), g = await w.grant(); asGroup(w, g.grantId);
  const seen: unknown[] = []; let allow = false;
  (w.r.httpDeps as { management?: unknown }).management = { require: async (ctx: any, permission: string) => {
    const actor = await ctx.current(); seen.push({ actor, permission, identity: ctx.isIdentityCurrent(actor.person, actor.sessionId),
      otherSession: ctx.isIdentityCurrent(actor.person, "member:other"), otherPerson: ctx.isIdentityCurrent(person(), actor.sessionId) });
    if (!allow) throw new HubProtocolError("denied");
    return { actor, assertCurrent: () => {} };
  } };
  await w.r.restartHttp();
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, randomUUID())).toEqual(w.refused("denied"));
  allow = true;
  const op = randomUUID(), extended = await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op);
  expect(extended).toMatchObject({ revision: 2 });
  expect(seen.at(-1)).toEqual({ actor: { kind: "directory", person: w.owner, sessionId: `member:${w.fleetId}` }, permission: "hub.admin", identity: true,
    otherSession: false, otherPerson: false });
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op)).toEqual(extended);
  // A group write's replay asks the authority again: without Hub admin now, the stored answer is not given.
  allow = false;
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op)).toEqual(w.refused("denied"));
});

it("restores a previous list's people and teams and skips its AD groups for an owner who is no Hub administrator", async () => {
  for (const ownerAdmin of [false, true]) {
    const w = await world({ ownerAdmin });
    await w.grant(); const g = await w.grant("second"); asGroup(w, g.grantId);
    await w.snapshot(2, w.link, []); await w.snapshot(3, w.link, [w.exposure(w.e1, w.fleetId, 3)]);
    const view = await w.call(w.link, "previous-view", { exposureId: w.e1 });
    expect(view.previous).toMatchObject({ count: 2, groupCount: 1 });
    expect((await w.call(w.link, "view", {})).exposures[0].previousList).toBe(true);
    const used = await w.call(w.link, "previous-use", { exposureId: w.e1, revision: 3, digest: view.previous.digest }, randomUUID());
    expect(used).toEqual(ownerAdmin ? { count: 2, groupsSkipped: 0 } : { count: 1, groupsSkipped: 1 });
    expect(w.r.db.prepare("SELECT subject_kind FROM hub_grants WHERE state='active' ORDER BY subject_kind").all())
      .toEqual(ownerAdmin ? [{ subject_kind: "group" }, { subject_kind: "person" }] : [{ subject_kind: "person" }]);
  }
});

it("refuses a disabled owner with owner-ineligible before reading anything (G3)", async () => {
  const w = await world();
  w.r.setEligible("owner", false); w.r.forgetEligibility("owner");
  expect(await w.call(w.link, "view", {})).toEqual({ ok: false, code: "owner-ineligible", retryable: false });
  w.link.current = () => false;
  expect(await w.call(w.link, "view", {})).toEqual({ ok: false, code: "stale", retryable: true });
});

it("removes only the owner's own agent row from a room, then sweeps and tells the room", async () => {
  const w = await world();
  const emit = vi.spyOn(HubGroupRooms.prototype as never, "emit" as never), sweep = vi.spyOn(HubRoomAgents.prototype, "sweep");
  const room = groupRoom(w, "Alpha"), empty = groupRoom(w, "Beta", w.e2);
  const otherAgent = randomUUID(); w.r.db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence,owner_at_join) VALUES(?,?,'agent',?,'member',0,?)")
    .run(randomUUID(), room, otherAgent, personKeyString(w.r.people.get("second")!.key));
  expect(await w.call(w.link, "room-remove", { exposureId: w.e1, roomId: empty }, randomUUID())).toEqual(w.refused("not-found"));
  // The agent joined under another owner: not this owner's row to remove.
  const before = groupRoom(w, "Gamma", w.e1, personKeyString(w.r.people.get("second")!.key));
  expect(await w.call(w.link, "room-remove", { exposureId: w.e1, roomId: before }, randomUUID())).toEqual(w.refused("not-found"));
  // A person's assistant room keeps its agent.
  const assistant = groupRoom(w, "Delta"); w.r.db.prepare("UPDATE hub_group_rooms SET assistant_for=? WHERE id=?").run(personKeyString(w.owner), assistant);
  expect(await w.call(w.link, "room-remove", { exposureId: w.e1, roomId: assistant }, randomUUID())).toEqual(w.refused("denied"));
  expect(await w.call(w.link, "room-remove", { exposureId: w.e2, roomId: empty }, randomUUID())).toEqual(w.refused("not-found"));
  expect(await w.call(w.link, "room-remove", { exposureId: w.e1, roomId: room }, randomUUID())).toEqual({});
  expect(w.r.db.prepare("SELECT kind, subject FROM hub_room_members WHERE room_id=? ORDER BY kind").all(room))
    .toEqual([{ kind: "agent", subject: otherAgent }, { kind: "person", subject: personKeyString(w.r.people.get("reader")!.key) }]);
  expect(sweep).toHaveBeenCalledWith(room);
  expect(emit.mock.calls.map(c => c[0] as any)).toContainEqual({ type: "member.changed", roomId: room, data: { roomId: room } });
  expect(w.r.audits.filter(a => a.action === "room.member-removed" || a.action === "owner.fleet-request").map(a => a.action)).toEqual(["room.member-removed", "owner.fleet-request"]);
  expect(await w.call(w.link, "room-remove", { exposureId: w.e1, roomId: room }, randomUUID())).toEqual(w.refused("not-found"));
});

it("pages rooms past 100 by name then id, and refuses a forged cursor", async () => {
  const w = await world();
  const ids = Array.from({ length: 150 }, (_, i) => ({ id: groupRoom(w, `Room ${String(i % 75).padStart(3, "0")}`), name: `Room ${String(i % 75).padStart(3, "0")}` }));
  const first = await w.call(w.link, "rooms", { exposureId: w.e1 });
  expect(first.rooms).toHaveLength(100); expect(first.cursor).toBeTruthy();
  const second = await w.call(w.link, "rooms", { exposureId: w.e1, cursor: first.cursor });
  expect(second.rooms).toHaveLength(50); expect(second.cursor).toBeUndefined();
  const expected = [...ids].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1).map(x => x.id);
  expect([...first.rooms, ...second.rooms].map((x: { id: string }) => x.id)).toEqual(expected);
  expect(await w.call(w.link, "rooms", { exposureId: w.e1, cursor: Buffer.from(JSON.stringify({ id: "x" })).toString("base64url") })).toEqual(w.refused("invalid"));
  expect(await w.call(w.link2, "rooms", { exposureId: w.e1 })).toEqual(w.refused("not-found"));
});

it("keeps every page under its byte bound and its row cap, and pages grants with a cursor", async () => {
  const big = Array.from({ length: 300 }, (_, i) => ({ i, pad: "x".repeat(1000) }));
  const capped = ownerPage(big, 1000);
  expect(capped.rows.length).toBeLessThan(big.length); expect(capped.more).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(capped.rows))).toBeLessThan(OWNER_PAGE_BYTES);
  expect(ownerPage(big.slice(0, 10), 100)).toEqual({ rows: big.slice(0, 10), more: false });
  expect(ownerPage(big.slice(0, 10), 4)).toEqual({ rows: big.slice(0, 4), more: true });
  const w = await world();
  for (let i = 0; i < 130; i++) { w.r.addPerson(`p${i}`, `${"Long Name ".repeat(25)}${i}`); await w.r.signIn(`p${i}`); expect(await w.grant(`p${i}`)).toHaveProperty("grantId"); }
  const detail = await w.call(w.link, "detail", { exposureId: w.e1 });
  expect(detail.grants).toHaveLength(100); expect(detail.exposure.grantCount).toBe(130);
  const rest = await w.call(w.link, "grants", { exposureId: w.e1, cursor: detail.cursor });
  expect(rest.grants).toHaveLength(30); expect(rest.cursor).toBeUndefined();
  expect(new Set([...detail.grants, ...rest.grants].map((g: { id: string }) => g.id)).size).toBe(130);
  for (const page of [detail, rest]) expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(OWNER_PAGE_BYTES);
  // A new exposure revision starts with no grants: the earlier revision's are not shown as current.
  await w.snapshot(2, w.link, [w.exposure(w.e1, w.fleetId, 2)]);
  const fresh = await w.call(w.link, "detail", { exposureId: w.e1 });
  expect(fresh.grants).toEqual([]); expect(fresh.exposure.grantCount).toBe(0);
});

it("pauses sharing and reconnects the Fleets only after the result is sent", async () => {
  const w = await world(), refresh = vi.fn();
  w.r.httpDeps.refreshAuthorization = refresh;
  const out = await w.raw(w.link, "sharing", { exposureId: w.e1, revision: 1, sharingEpoch: 0, paused: true }, randomUUID());
  expect(out.result).toEqual({ ok: true, op: "sharing", value: {} });
  expect(refresh).not.toHaveBeenCalled();
  out.after?.(); expect(refresh).toHaveBeenCalledTimes(1);
  expect((await w.call(w.link, "detail", { exposureId: w.e1 })).exposure.state).toBe("paused");
});

it("audits an activity read with the Fleet beside it", async () => {
  const w = await world();
  expect(await w.call(w.link, "activity", { exposureId: w.e1 })).toEqual({ activity: [] });
  expect(w.r.audits.filter(a => a.action === "owner.fleet-request").map(a => a.reasonCode)).toEqual(["activity"]);
});

it("answers over a real link, caps calls in flight, and ends an older member's link on owner.request", async () => {
  ports = hubListenerPorts();
  let release!: () => void; const held = new Promise<void>(r => { release = r; }); let calls = 0;
  const answer: HubOwnerResult = { ok: true, op: "activity", value: { activity: [] } };
  net = await hubRig({ memberPort: await ports.next(), serverCapabilities: hubLinkCapabilities({ ownerManageV1: true, features: [HUB_FLEET_UPDATE_CAPABILITY] }),
    serverOwner: async () => { calls++; await held; return { result: answer }; } });
  await net.pair();
  const member = net.client(undefined, undefined, [...HUB_OPTIONAL_CAPABILITIES, HUB_FLEET_UPDATE_CAPABILITY, HUB_OWNER_MANAGE_CAPABILITY]); await member.value.start();
  const link = member.state.link!;
  const request = () => link.exchange({ v: 1, type: "owner.request", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: { op: "activity", input: { exposureId: randomUUID() } } } as never, "owner.result" as never);
  const running = Array.from({ length: OWNER_IN_FLIGHT }, request);
  await vi.waitFor(() => expect(calls).toBe(OWNER_IN_FLIGHT));
  expect((await request()).payload).toEqual({ ok: false, code: "limited", retryable: true });
  release();
  for (const r of await Promise.all(running)) expect(r.payload).toEqual(answer);
  const old = net.client(undefined, undefined, [], net.memberHome); await old.value.start();
  const oldLink = old.state.link!;
  await expect(oldLink.exchange({ v: 1, type: "owner.request", requestId: randomUUID(), linkEpoch: oldLink.linkEpoch, payload: { op: "activity", input: { exposureId: randomUUID() } } } as never, "owner.result" as never)).rejects.toBeTruthy();
  expect(calls).toBe(OWNER_IN_FLIGHT);
});
