// M-4183 S-317: the Hub side of owner-manage-v1 (docs/design/hub-owner-management-in-fleet.md §2 G3–G10, §5).
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { person } from "./helpers/hub-s3b-rig.js";
import { asGroup, DAY, FEATURES, groupProfile, groupRoom, rigs, world } from "./helpers/hub-owner-manage-world.js";
import { hubRig } from "./helpers/hub-rig.js";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { hubLinkCapabilities } from "../src/hub/compose/server.js";
import { hubWelcomeCapabilities, OWNER_IN_FLIGHT } from "../src/hub/server.js";
import { HUB_FLEET_UPDATE_CAPABILITY, HUB_OPTIONAL_CAPABILITIES } from "../src/hub/protocol.js";
import { HUB_OWNER_MANAGE_CAPABILITY, OWNER_PAGE_BYTES, ownerResultSchema, type HubOwnerResult } from "../src/hub/owner-manage-model.js";
import { HubGrantSearch } from "../src/hub/grant-search.js";
import { createPrivateKey, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyHubMigrations, createHubUnitOfWork, hubTxDatabase } from "../src/hub/db.js";
import { createHubHttp, HUB_HTTP_MIGRATIONS } from "../src/hub/http/compose.js";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { signAsker } from "../src/hub/identity.js";
import { HubOwnerManage, ownerPage } from "../src/hub/owner-manage.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { HubRoomAgents } from "../src/hub/rooms/agents.js";

let net: Awaited<ReturnType<typeof hubRig>> | undefined, ports: ReturnType<typeof hubListenerPorts> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  for (const r of rigs.splice(0)) await r.close();
  await net?.close(); await ports?.close(); net = undefined; ports = undefined;
});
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
  // Two copies of one call at once: one effect, and both get its answer; a changed copy still conflicts.
  const twin = randomUUID();
  const [x, y, z] = await Promise.all([w.grant("second", twin), w.grant("second", twin), w.grant("second", twin, { days: 9 })]);
  expect(y).toEqual(x); expect(x).toHaveProperty("grantId"); expect(z).toEqual(w.refused("conflict"));
  expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_grants WHERE state='active' AND id=?").get(x.grantId)).toEqual({ n: 1 });
  // Past 24 hours the same id answers nothing recorded: the call runs again as new.
  w.advance(DAY + 1);
  const again = await w.grant("reader", op);
  expect(again).toHaveProperty("grantId"); expect(again.grantId).not.toBe(first.grantId);
  // Kept a day: the next write prunes it.
  w.advance(DAY + 1);
  expect(await w.call(w.link, "revoke", { grantId: again.grantId, revision: 1 }, randomUUID())).toEqual({});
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
  const plain = await world(), g = await plain.grant(); asGroup(plain, g.grantId); groupProfile(plain);
  expect(await plain.call(plain.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, randomUUID())).toEqual(plain.refused("denied"));
  const admin = await world({ ownerAdmin: true }), h = await admin.grant(); asGroup(admin, h.grantId);
  // G6: without the GUID-bound group profile not even a Hub admin extends a group grant; revoking it stays the owner's.
  expect(await admin.call(admin.link, "extend", { grantId: h.grantId, revision: 1, days: 30 }, randomUUID())).toEqual(admin.refused("unsupported"));
  groupProfile(admin);
  const op = randomUUID();
  expect(await admin.call(admin.link, "extend", { grantId: h.grantId, revision: 1, days: 30 }, op)).toMatchObject({ revision: 2 });
  // Its replay needs the profile as it is now.
  groupProfile(admin, false);
  expect(await admin.call(admin.link, "extend", { grantId: h.grantId, revision: 1, days: 30 }, op)).toEqual(admin.refused("unsupported"));
  expect(await admin.call(admin.link, "revoke", { grantId: h.grantId, revision: 2 }, randomUUID())).toEqual({});
});

it("leaves AD groups to a Hub administrator: Roles on asks the authority with the owner's own context", async () => {
  const w = await world(), g = await w.grant(); asGroup(w, g.grantId); groupProfile(w);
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
  for (const [ownerAdmin, profile] of [[false, true], [true, true], [true, false]] as const) {
    const w = await world({ ownerAdmin }); groupProfile(w, profile);
    await w.grant(); const g = await w.grant("second"); asGroup(w, g.grantId);
    await w.snapshot(2, w.link, []); await w.snapshot(3, w.link, [w.exposure(w.e1, w.fleetId, 3)]);
    const view = await w.call(w.link, "previous-view", { exposureId: w.e1 });
    expect(view.previous).toMatchObject({ count: 2, groupCount: 1 });
    expect((await w.call(w.link, "view", {})).exposures[0].previousList).toBe(true);
    const used = await w.call(w.link, "previous-use", { exposureId: w.e1, revision: 3, digest: view.previous.digest }, randomUUID());
    const restored = ownerAdmin && profile;
    expect(used).toEqual(restored ? { count: 2, groupsSkipped: 0 } : { count: 1, groupsSkipped: 1 });
    expect(w.r.db.prepare("SELECT subject_kind FROM hub_grants WHERE state='active' ORDER BY subject_kind").all())
      .toEqual(restored ? [{ subject_kind: "group" }, { subject_kind: "person" }] : [{ subject_kind: "person" }]);
  }
});

it("refuses a disabled owner with owner-ineligible before reading anything (G3)", async () => {
  const w = await world();
  w.r.setEligible("owner", false); w.r.forgetEligibility("owner");
  expect(await w.call(w.link, "view", {})).toEqual({ ok: false, code: "owner-ineligible", retryable: false });
  w.r.setEligible("owner", true); await w.r.refreshPerson("owner");
  expect(await w.call(w.link, "view", {})).toHaveProperty("exposures");
  w.link.current = () => false;
  expect(await w.call(w.link, "view", {})).toEqual({ ok: false, code: "stale", retryable: true });
});

it("removes only the owner's own agent row from a room, then sweeps and tells the room", async () => {
  const w = await world();
  const emit = vi.spyOn(HubGroupRooms.prototype as unknown as { emit(event: unknown): void }, "emit"), sweep = vi.spyOn(HubRoomAgents.prototype, "sweep");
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
  expect(emit.mock.calls.map(c => c[0])).toContainEqual({ type: "member.changed", roomId: room, data: { roomId: room } });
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

/** Roles on, with an authority whose answer waits on the test (`hold`) and can be refused (`allow`). */
async function heldAuthority(w: Awaited<ReturnType<typeof world>>) {
  const a = { allow: true, permit: true, hold: null as Promise<void> | null, entered: 0, during: (() => {}) as () => void };
  (w.r.httpDeps as { management?: unknown }).management = { require: async (ctx: any) => {
    const actor = await ctx.current(); a.entered++;
    if (a.hold) { a.during(); await a.hold; }
    if (!a.allow) throw new HubProtocolError("denied");
    return { actor, assertCurrent: () => { if (!a.allow || !a.permit) throw new HubProtocolError("revoked"); } };
  } };
  await w.r.restartHttp();
  return a;
}
const gate = () => { let release!: () => void; const hold = new Promise<void>(r => { release = r; }); return { hold, release }; };

it("tells a disabled owner so even when a group check is what found it (G3)", async () => {
  const w = await world(); groupProfile(w);
  const a = await heldAuthority(w);
  a.hold = Promise.resolve(); a.allow = false;
  a.during = () => { w.r.db.prepare("UPDATE hub_people SET status='disabled' WHERE person=?").run(personKeyString(w.owner)); };
  expect(await w.call(w.link, "view", {})).toEqual({ ok: false, code: "owner-ineligible", retryable: false });
});

it("checks the group profile and the admin permit at the effect, after a pending authority check (G6)", async () => {
  const w = await world(), g = await w.grant(); asGroup(w, g.grantId); groupProfile(w);
  const a = await heldAuthority(w);
  let release!: () => void; a.hold = new Promise<void>(r => { release = r; });
  a.during = () => { groupProfile(w, false); release(); };
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, randomUUID())).toEqual(w.refused("unsupported"));
  expect(w.r.db.prepare("SELECT revision FROM hub_grants WHERE id=?").get(g.grantId)).toEqual({ revision: 1 });
  // The control: the same pending check with the profile kept extends it.
  groupProfile(w); a.hold = new Promise<void>(r => { release = r; }); a.during = () => { release(); };
  const op = randomUUID();
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op)).toMatchObject({ revision: 2 });
  // A group replay re-checks the exposure's binding after its authority await.
  a.hold = new Promise<void>(r => { release = r; });
  a.during = () => { w.r.db.prepare("UPDATE hub_exposures SET fleet_id=? WHERE id=?").run(w.fleet2, w.e1); release(); };
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op)).toEqual(w.refused("not-found"));
  w.r.db.prepare("UPDATE hub_exposures SET fleet_id=? WHERE id=?").run(w.fleetId, w.e1);
  // ... and the profile and the permit after that await.
  let held = gate(); a.hold = held.hold; a.during = () => { groupProfile(w, false); held.release(); };
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op)).toEqual(w.refused("unsupported"));
  groupProfile(w); held = gate(); a.hold = held.hold; a.during = () => { a.permit = false; held.release(); };
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op)).toEqual(w.refused("stale"));
  a.permit = true; a.hold = null;
  // Without the profile, neither a replay nor a new extension asks the authority at all.
  groupProfile(w, false); const asked = a.entered;
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op)).toEqual(w.refused("unsupported"));
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 2, days: 60 }, randomUUID())).toEqual(w.refused("unsupported"));
  expect(a.entered).toBe(asked);
  groupProfile(w); a.allow = false;
  expect(await w.call(w.link, "extend", { grantId: g.grantId, revision: 1, days: 30 }, op)).toEqual(w.refused("denied"));
});

it("keeps a pasted search within the byte bound and says how many entries to send again", async () => {
  const w = await world(), long = "名".repeat(85);   // 255 bytes: the longest valid name
  const candidate = () => ({ person: { realm: "corp", objectId: randomUUID() }, login: long, displayName: long });
  vi.spyOn(HubGrantSearch.prototype, "search").mockResolvedValue({ ok: true,
    resolved: Array.from({ length: 50 }, (_, i) => ({ entry: `person ${i}`, match: "choose" as const, candidates: Array.from({ length: 10 }, candidate) })) } as never);
  const out = (await w.raw(w.link, "search", { exposureId: w.e1, exposureRevision: 1, kind: "person", entries: ["person 0"] })).result as any;
  expect(ownerResultSchema.safeParse(out).success).toBe(true);
  const value = out.value;
  expect(value.resolved.length).toBeGreaterThan(0); expect(value.resolved.length).toBeLessThan(50);
  expect(value.remaining).toBe(50 - value.resolved.length);
  expect(value.resolved.map((r: { entry: string }) => r.entry)).toEqual(Array.from({ length: value.resolved.length }, (_, i) => `person ${i}`));
  expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(OWNER_PAGE_BYTES);
});

it("pauses and resumes over a real link: commits, acknowledges on that link, reconnects, and fences the old link", async () => {
  ports = hubListenerPorts();
  let http!: ReturnType<typeof createHubHttp>;
  net = await hubRig({ memberPort: await ports.next(), serverCapabilities: hubLinkCapabilities({ ownerManageV1: true, features: [HUB_FLEET_UPDATE_CAPABILITY] }),
    serverOwner: (request, link) => http.owner(request, link) });
  const r = net; await r.pair();
  applyHubMigrations(r.db, [HUB_AUDIT_MIGRATION, ...HUB_HTTP_MIGRATIONS]);
  const audit = createHubAudit({ db: r.db, contentKey: randomBytes(32) });
  const issuerKey = createPrivateKey(readFileSync(join(r.root, "hub/keys/issuer-key.pem")));
  http = createHubHttp({ uow: createHubUnitOfWork(r.db), audit, content: audit.content, directory: r.directory, pairing: r.pairing, store: r.store,
    config: { hubId: r.identity.hubId, name: "Example Hub", webOrigin: "https://hub.example.test", memberOrigin: r.memberOrigin, administrator: r.owner },
    current: () => ({ serverEnabled: () => true, memberEnabled: () => false, epoch: () => 0 }),
    issuer: { keyId: r.identity.issuerKeyId, sign: envelope => signAsker(envelope, issuerKey) }, transport: () => r.server,
    refreshAuthorization: () => r.server.refreshAuthorization() }, hubTxDatabase);
  r.setReceive((frame, link) => http.receive(frame, link));
  try {
    const member = r.client(undefined, undefined, [...HUB_OPTIONAL_CAPABILITIES, HUB_FLEET_UPDATE_CAPABILITY, HUB_OWNER_MANAGE_CAPABILITY]); await member.value.start();
    const first = member.state.link!, fleetId = r.store.read().fleets[0]!.id, exposureId = randomUUID();
    await first.send({ v: 1, type: "exposure.snapshot", requestId: randomUUID(), linkEpoch: first.linkEpoch, payload: { revision: 1, exposures: [{ id: exposureId, fleetId, owner: r.owner,
      displayName: "Example helper", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] } });
    await vi.waitFor(() => expect(r.db.prepare("SELECT COUNT(*) n FROM hub_exposures").get()).toEqual({ n: 1 }));
    const ask = (l: typeof first, payload: unknown) => l.exchange({ v: 1, type: "owner.request", requestId: randomUUID(), linkEpoch: l.linkEpoch, payload } as never, "owner.result" as never)
      .then(f => (f as { payload: unknown }).payload);
    const pause = { op: "sharing", input: { exposureId, revision: 1, sharingEpoch: 0, paused: true }, operationId: randomUUID() };
    const version = r.store.read().revocationVersion;
    expect(await ask(first, pause)).toEqual({ ok: true, op: "sharing", value: {} });
    expect(r.db.prepare("SELECT sharing_paused, sharing_epoch FROM hub_exposures").get()).toEqual({ sharing_paused: 1, sharing_epoch: 1 });
    expect(r.store.read().revocationVersion).toBe(version + 1);
    // Every other call on the old link is refused; the member reconnects at the new version.
    await expect(ask(first, { op: "view", input: {} })).rejects.toBeTruthy();
    await vi.waitFor(() => expect(member.state.link && member.state.link !== first && member.state.link.revocationVersion === version + 1).toBe(true), { timeout: 10_000 });
    const second = member.state.link!;
    expect(((await ask(second, { op: "view", input: {} })) as any).value.exposures[0].state).toBe("paused");
    expect(await ask(second, pause)).toEqual({ ok: true, op: "sharing", value: {} });   // the recorded answer, no second change
    expect(r.store.read().revocationVersion).toBe(version + 1);
    const resume = { op: "sharing", input: { exposureId, revision: 1, sharingEpoch: 1, paused: false }, operationId: randomUUID() };
    expect(await ask(second, resume)).toEqual({ ok: true, op: "sharing", value: {} });
    expect(r.db.prepare("SELECT sharing_paused, sharing_epoch FROM hub_exposures").get()).toEqual({ sharing_paused: 0, sharing_epoch: 2 });
    await expect(ask(second, { op: "view", input: {} })).rejects.toBeTruthy();
    await vi.waitFor(() => expect(member.state.link && member.state.link !== second).toBe(true), { timeout: 10_000 });
    expect(((await ask(member.state.link!, { op: "view", input: {} })) as any).value.exposures[0].state).toBe("published");
  } finally { await http.close(); }
});

it("refuses a previous-list restore and a search answer once the owner is disabled meanwhile (G3)", async () => {
  const w = await world({ ownerAdmin: true }); groupProfile(w);
  await w.grant(); const g = await w.grant("second"); asGroup(w, g.grantId);
  await w.snapshot(2, w.link, []); await w.snapshot(3, w.link, [w.exposure(w.e1, w.fleetId, 3)]);
  const view = await w.call(w.link, "previous-view", { exposureId: w.e1 });
  const a = await heldAuthority(w), held = gate(), disable = () => w.r.db.prepare("UPDATE hub_people SET status='disabled' WHERE person=?").run(personKeyString(w.owner));
  a.hold = held.hold; a.during = () => { disable(); held.release(); };
  expect(await w.call(w.link, "previous-use", { exposureId: w.e1, revision: 3, digest: view.previous.digest }, randomUUID())).toEqual(w.refused("owner-ineligible"));
  expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_grants WHERE state='active'").get()).toEqual({ n: 0 });
  w.r.db.prepare("UPDATE hub_people SET status='active' WHERE person=?").run(personKeyString(w.owner));
  vi.spyOn(HubGrantSearch.prototype, "search").mockImplementation(async () => { disable(); return { ok: true, people: [], truncated: false } as never; });
  expect(await w.call(w.link, "search", { exposureId: w.e1, exposureRevision: 3, kind: "person", q: "ada" })).toEqual(w.refused("owner-ineligible"));
});

it("accepts a Pause's own version and nothing else (the transition fence and its acknowledgment)", async () => {
  // The fence: a link admitted at `base`, Pause advancing it by one is current; a second advance (another change) is not.
  for (const steps of [1, 2]) {
    const w = await world(), seen: boolean[] = [], l = w.link as typeof w.link & { authorizationVersion: number; currentAt(v: number): boolean };
    const version = () => w.r.store.read().revocationVersion;
    Object.assign(l, { authorizationVersion: version(), currentAt: (v: number) => version() === v });
    l.current = () => l.currentAt(l.authorizationVersion);
    const { HubSharingService } = await import("../src/hub/sharing.js");
    vi.spyOn(HubSharingService.prototype, "change").mockImplementation(async (ctx, _id, _input, call) => {
      for (let i = 0; i < steps; i++) w.r.store.mutate({ requestId: randomUUID(), at: w.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => { state.revocationVersion++; });
      call?.authorizationAdvanced?.(version()); seen.push(ctx.isCurrent?.() === true);
    });
    const out = await w.raw(l, "sharing", { exposureId: w.e1, revision: 1, sharingEpoch: 0, paused: true }, randomUUID());
    expect(seen).toEqual([steps === 1]);
    expect(out.acknowledgeAt).toBe(l.authorizationVersion + steps);
    vi.restoreAllMocks();
  }
});

it("sends an acknowledgment only at the admitted version plus one", async () => {
  ports = hubListenerPorts();
  let steps = 1;
  net = await hubRig({ memberPort: await ports.next(), serverCapabilities: hubLinkCapabilities({ ownerManageV1: true, features: [HUB_FLEET_UPDATE_CAPABILITY] }),
    serverOwner: async (_request, link) => {
      for (let i = 0; i < steps; i++) net!.store.mutate({ requestId: randomUUID(), at: Date.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => { state.revocationVersion++; });
      return { result: { ok: true, op: "sharing", value: {} }, acknowledgeAt: link.authorizationVersion! + steps };
    } });
  const r = net; await r.pair();
  const member = r.client(undefined, undefined, [...HUB_OPTIONAL_CAPABILITIES, HUB_FLEET_UPDATE_CAPABILITY, HUB_OWNER_MANAGE_CAPABILITY]); await member.value.start();
  const ask = (l: NonNullable<typeof member.state.link>) => l.exchange({ v: 1, type: "owner.request", requestId: randomUUID(), linkEpoch: l.linkEpoch,
    payload: { op: "sharing", input: { exposureId: randomUUID(), revision: 1, sharingEpoch: 0, paused: true }, operationId: randomUUID() } } as never, "owner.result" as never);
  expect((await ask(member.state.link!) as { payload: unknown }).payload).toEqual({ ok: true, op: "sharing", value: {} });
  r.server.refreshAuthorization();
  await vi.waitFor(() => expect(member.state.link?.revocationVersion).toBe(r.store.read().revocationVersion), { timeout: 10_000 });
  steps = 2;
  await expect(ask(member.state.link!)).rejects.toBeTruthy();
}, 20_000);

// Authority that ends between a write's last await (the service's requirePerson) and its transaction.
function endAtWrite(end: () => void) {
  const seen: { manage?: any } = {}, arm = { on: false };
  const original = (HubOwnerManage.prototype as any).context;
  vi.spyOn(HubOwnerManage.prototype as any, "context").mockImplementation(function (this: any, ...args: unknown[]) {
    seen.manage = this; const ctx = original.apply(this, args), requirePerson = ctx.requirePerson;
    return { ...ctx, requirePerson: async () => { const p = await requirePerson(); if (arm.on) { arm.on = false; end(); } return p; } };
  });
  return { seen, arm };
}

it("commits no revoke and no quota change, and records no answer, once authority ends just before the write (G3)", async () => {
  const w = await world(), owner = personKeyString(w.owner);
  const g = await w.grant(), ops = () => (w.r.db.prepare("SELECT COUNT(*) n FROM hub_owner_operations").get() as { n: number }).n;
  const disable = () => w.r.db.prepare("UPDATE hub_people SET status=? WHERE person=?");
  const cases: [string, () => void, string][] = [
    ["owner disabled", () => disable().run("disabled", owner), "owner-ineligible"],
    ["link replaced", () => { w.link.current = () => false; }, "stale"],
  ];
  for (const [, end, code] of cases) {
    const before = ops(), { arm } = endAtWrite(end);
    arm.on = true;
    expect(await w.call(w.link, "revoke", { grantId: g.grantId, revision: g.revision }, randomUUID())).toEqual(w.refused(code));
    expect(w.r.db.prepare("SELECT state, revision FROM hub_grants WHERE id=?").get(g.grantId)).toEqual({ state: "active", revision: g.revision });
    arm.on = true;
    expect(await w.call(w.link, "quota", { exposureId: w.e1, revision: 1, visible: false }, randomUUID())).toEqual(w.refused(code));
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_quota_preferences").get()).toEqual({ n: 0 });
    expect(ops()).toBe(before);
    vi.restoreAllMocks(); disable().run("active", owner); w.link.current = () => true;
  }
  // With authority intact both writes commit and are recorded.
  expect(await w.call(w.link, "quota", { exposureId: w.e1, revision: 1, visible: false }, randomUUID())).toEqual({ visible: false });
  expect(await w.call(w.link, "revoke", { grantId: g.grantId, revision: g.revision }, randomUUID())).toEqual({});
});

it("keeps the service's own permit on revoke and quota for any caller, recorder or not (G3)", async () => {
  const w = await world(), g = await w.grant(), { seen } = endAtWrite(() => {});
  expect(await w.call(w.link, "view", {})).toHaveProperty("exposures");
  const live = { on: true }, ctx = { requestId: randomUUID(), isCurrent: () => live.on,
    requirePerson: async () => { live.on = false; return w.owner; }, current: async () => ({ kind: "person", person: w.owner }) } as any;
  await expect(seen.manage.d.catalog.revokeGrant(ctx, g.grantId, g.revision)).rejects.toMatchObject({ code: "revoked" });
  expect(w.r.db.prepare("SELECT state FROM hub_grants WHERE id=?").get(g.grantId)).toEqual({ state: "active" });
  await expect(seen.manage.d.quota.setVisible(ctx, w.e1, 1, false)).rejects.toMatchObject({ code: "revoked" });
  expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_quota_preferences").get()).toEqual({ n: 0 });
});
