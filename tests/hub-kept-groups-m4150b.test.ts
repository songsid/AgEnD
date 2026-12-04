/**
 * M-4150 B (the user, 12-04: no directory read on ordinary requests; 12-hour sync; an admin's check for urgent cases): a
 * person's AD group facts are kept per (person, nested-group set) on hub_people_groups (HubCore.keptGroups), as their
 * eligibility is kept on hub_people. The leader's bounds: refreshed every 12 hours only while used in the last 7 days,
 * dropped after 7 days unused, last use written at most hourly; "Check with directory now" drops and re-reads them.
 */
import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { roleAuthorityWorld } from "./support/hub-role-authority-rig.js";
import { createHubManagementAuthority } from "../src/hub/roles/authority.js";
import { createHubGroupPolicyStore } from "../src/hub/group-policy/store.js";
import { createHubEligibilityRefresh, HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_STALE_MS } from "../src/hub/eligibility-refresh.js";
import { HUB_GROUPS_TOUCH_MS, HUB_GROUPS_UNUSED_MS } from "../src/hub/http/core.js";
import { advanceHubSessionEpoch, readHubSessionEpoch } from "../src/hub/session-epoch.js";
import { HubGroupReadOverload } from "../src/hub/group-policy/errors.js";
import { assertHubSelfUseDecisionCurrent } from "../src/hub/group-policy/store.js";
import { HubMcpPolicy } from "../src/hub/mcp/policy.js";
import { personKeyString } from "../src/hub/identity.js";
import type { PersonKey } from "../src/hub/types.js";
import type { PolicyGroupFacts } from "../src/hub/directory/groups.js";

const G1 = randomUUID(), G2 = randomUUID();
async function world() {
  const w = await roleAuthorityWorld();
  let groups: string[] | null = [G1], ineligible = false, gate: Promise<void> | null = null;
  const reads = vi.fn(async (who: PersonKey, nested: readonly string[] = []): Promise<PolicyGroupFacts> => {
    if (gate) await gate;
    if (groups === null) return { kind: "unknown" };
    if (ineligible) return { kind: "ineligible", person: { ...who }, reason: "disabled", observedAt: w.core.now() };
    return { kind: "complete", person: { ...who }, groups: [...groups], ...(nested.length ? { nestedGroups: nested.filter((id) => groups!.includes(id)) } : {}), observedAt: w.core.now() };
  });
  Object.assign(w.directory, { groupPolicy: "ad-direct-guid", readPolicyGroups: reads });
  const id = personKeyString(w.admin);
  const rows = (who = id) => w.db.prepare("SELECT nested, observed_at AS observed, last_used_at AS used FROM hub_people_groups WHERE person=? ORDER BY nested").all(who) as
    { nested: string; observed: number; used: number }[];
  const status = (who = id) => (w.db.prepare("SELECT status FROM hub_people WHERE person=?").get(who) as { status: string }).status;
  w.eligible.mockClear();
  return { ...w, reads, id, rows, status,
    setGroups: (value: string[] | null) => { groups = value; }, disable: () => { ineligible = true; },
    hold: () => { let release!: () => void; gate = new Promise<void>((y) => { release = y; }); return () => { gate = null; release(); }; } };
}
const complete = (f: PolicyGroupFacts) => { if (f.kind !== "complete") throw Error(`expected complete, got ${f.kind}`); return f; };

it("kept per person and nested set: one directory read each, then none; the answer keeps its own read time", async () => {
  const w = await world();
  const first = complete(await w.core.keptGroups(w.admin));
  expect(first.groups).toEqual([G1]);
  await w.core.keptGroups(w.admin); await w.core.keptGroups(w.admin);
  expect(w.reads).toHaveBeenCalledTimes(1);
  expect(complete(await w.core.keptGroups(w.admin, [G2, G1])).nestedGroups).toEqual([G1]);
  await w.core.keptGroups(w.admin, [G1, G2]);                                        // the same set, any order
  expect(w.reads).toHaveBeenCalledTimes(2);
  expect(w.rows().map((r) => r.nested)).toEqual(["", [G1, G2].sort().join(",")]);
  w.time(60_000);
  expect(complete(await w.core.keptGroups(w.admin)).observedAt).toBe(first.observedAt);
  expect(w.reads).toHaveBeenCalledTimes(2);
});

it("an answer 13 hours old is read again on use; with the directory down then, it is not used (unknown), unlike eligibility", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin);
  w.time(HUB_ELIGIBILITY_STALE_MS - 1); expect(complete(await w.core.keptGroups(w.admin)).groups).toEqual([G1]);
  expect(w.reads).toHaveBeenCalledTimes(1);
  w.time(1); w.setGroups([G2]);
  expect(complete(await w.core.keptGroups(w.admin)).groups).toEqual([G2]);
  expect(w.reads).toHaveBeenCalledTimes(2);
  w.time(HUB_ELIGIBILITY_STALE_MS); w.setGroups(null);
  expect(await w.core.keptGroups(w.admin)).toEqual({ kind: "unknown" });
});

it("busy with nothing kept is busy (HubGroupReadOverload); a kept answer takes no directory slot", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin);
  const release = w.hold();
  const busy = Array.from({ length: 4 }, () => w.core.keptGroups(w.admin, [randomUUID()]));   // four misses fill the person's slots
  await new Promise((y) => setTimeout(y, 10));
  await expect(w.core.keptGroups(w.admin, [G1])).rejects.toBeInstanceOf(HubGroupReadOverload);
  expect(complete(await w.core.keptGroups(w.admin)).groups).toEqual([G1]);
  release(); await Promise.all(busy);
});

it("a definitive 'disabled' marks the person disabled, ends their sessions and drops all their group rows; none is kept while not active", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin); await w.core.keptGroups(w.admin, [G1]);
  expect(w.rows()).toHaveLength(2);
  w.time(HUB_ELIGIBILITY_STALE_MS); w.disable();
  expect(await w.core.keptGroups(w.admin)).toMatchObject({ kind: "ineligible", reason: "disabled" });
  expect([w.status(), w.rows()]).toEqual(["disabled", []]);
  expect(w.db.prepare("SELECT COUNT(*) n FROM hub_sessions WHERE person=? AND state='active'").get(w.id)).toEqual({ n: 0 });
});

it("a complete answer for someone the Hub holds no 'active' answer for is used, not kept", async () => {
  const w = await world();
  w.db.prepare("UPDATE hub_people SET status='unknown' WHERE person=?").run(w.id);
  expect(complete(await w.core.keptGroups(w.admin)).groups).toEqual([G1]);
  expect(w.rows()).toEqual([]);
});

it("last use is written at most once an hour", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin); const t0 = w.rows()[0]!.used;
  w.time(HUB_GROUPS_TOUCH_MS - 1); await w.core.keptGroups(w.admin);
  expect(w.rows()[0]!.used).toBe(t0);
  w.time(1); await w.core.keptGroups(w.admin);
  expect(w.rows()[0]!.used).toBe(t0 + HUB_GROUPS_TOUCH_MS);
});

it("the background refresh re-reads due group rows after eligibility, within the same pace, without counting as use", async () => {
  const w = await world(), refresh = createHubEligibilityRefresh(w.core);
  for (const nested of [[], [G1], [G2], [G1, G2], [randomUUID()]]) await w.core.keptGroups(w.admin, nested);
  expect(w.rows()).toHaveLength(5); const used = w.rows().map((r) => r.used);
  w.reads.mockClear(); w.time(HUB_ELIGIBILITY_REFRESH_MS + 1); w.setGroups([G1, G2]);
  expect(await refresh.tick()).toBe(4);                                              // the administrator's eligibility, then 3 group rows
  expect([w.eligible.mock.calls.length, w.reads.mock.calls.length]).toEqual([1, 3]);
  expect(await refresh.tick()).toBe(2);
  expect(await refresh.tick()).toBe(0);
  expect(w.rows().every((r) => r.observed === w.core.now())).toBe(true);
  expect(w.rows().map((r) => r.used)).toEqual(used);                                 // a refresh is not a use
  expect(complete(await w.core.keptGroups(w.admin)).groups).toEqual([G1, G2].sort());
  expect(w.reads).toHaveBeenCalledTimes(5);
});

it("group rows unused for 7 days are dropped, not refreshed; rows in use are kept", async () => {
  const w = await world(), refresh = createHubEligibilityRefresh(w.core);
  await w.core.keptGroups(w.admin); await w.core.keptGroups(w.admin, [G1]);
  w.time(HUB_GROUPS_UNUSED_MS - HUB_ELIGIBILITY_REFRESH_MS);
  await w.core.readGroups(w.admin, [G1], true);                                      // the [G1] set is used again
  w.time(HUB_ELIGIBILITY_REFRESH_MS + 1); w.reads.mockClear();
  await refresh.tick();
  expect(w.rows().map((r) => r.nested)).toEqual([G1]);
  expect(w.reads.mock.calls.map((c) => c[1] ?? [])).toEqual([[G1]]);
});

it("'Check with directory now' drops the person's group rows and reads each kept set again", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin); await w.core.keptGroups(w.admin, [G2]);
  w.reads.mockClear(); w.setGroups([G2]);
  expect(await w.core.recheckGroups(w.admin)).toBe(2);
  expect(w.reads).toHaveBeenCalledTimes(2);
  expect(complete(await w.core.keptGroups(w.admin)).groups).toEqual([G2]);
  expect(complete(await w.core.keptGroups(w.admin, [G2])).nestedGroups).toEqual([G2]);
  expect(w.reads).toHaveBeenCalledTimes(2);
});

it("'Check with directory now' with the directory unable to answer still drops the old group rows: nothing old is used after it", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin); await w.core.keptGroups(w.admin, [G2]);
  expect(w.rows()).toHaveLength(2);
  w.reads.mockClear(); w.setGroups(null);
  await w.core.recheckGroups(w.admin);
  expect(w.rows()).toEqual([]);
  expect(await w.core.keptGroups(w.admin)).toEqual({ kind: "unknown" });
  expect(await w.core.keptGroups(w.admin, [G2])).toEqual({ kind: "unknown" });
});

it("a directory-settings save drops every kept group row", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin); await w.core.keptGroups(w.admin, [G1]);
  w.db.transaction(() => advanceHubSessionEpoch(w.db, readHubSessionEpoch(w.db)))();
  expect(w.db.prepare("SELECT COUNT(*) n FROM hub_people_groups").get()).toEqual({ n: 0 });
});

// The sites. Roles active with a group assignment: the group policy store and the role authority read the kept facts.
async function groupRoles() {
  const w = await world();
  w.policy.roles.push({ id: "room-creators", name: "Room creators", kind: "custom", permissions: ["rooms.create", "ask_agents"], defaultMaxFleets: 0 });
  w.policy.assignments.push({ id: "engineering", roleId: "room-creators", subject: { kind: "group", group: { realm: "corp", objectId: G1 }, dn: "CN=Engineering,DC=example,DC=test" },
    scope: { kind: "hub" }, maxFleets: null, startsAt: 0, expiresAt: null, assignedBy: w.root, assignedAt: 0 });
  w.save(w.policy);
  const kept = { keptEligibility: (p: PersonKey) => w.core.keptEligibility(p), keptGroups: (p: PersonKey, n?: readonly string[]) => w.core.keptGroups(p, n) };
  const store = createHubGroupPolicyStore({ db: w.db, hubId: w.hubId, realm: "corp", generation: "g1", directory: w.directory, audit: w.audit,
    current: () => true, now: () => w.core.now(), roles: { root: w.root, assertAuthorizationTime() {} }, reads: w.pool, ...kept });
  const authority = createHubManagementAuthority({ ...w.options, ...kept, onIneligible: (p) => w.core.recordIneligible(p) });
  // Asks are checked for `other`, whose only route to ask_agents is the group (the administrator's own role allows it).
  // Room creation is checked for the administrator: the built-in admin role leaves rooms.create out, so only the group grants it.
  await w.browser(w.other);
  return { ...w, store, authority, check: (extra: { fresh?: true } = {}) => store.check(w.other, "ask_agents", { requestId: randomUUID(), current: () => true, ...extra }) };
}

it("group roles: ask checks and the room-creation permission read the kept facts — one directory read in all", async () => {
  const w = await groupRoles();
  for (let i = 0; i < 3; i++) expect((await w.check()).outcome).toBe("allow");
  for (let i = 0; i < 3; i++) await expect(w.authority.requireRoomCreation(w.ctx.ctx)).resolves.toBeTruthy();
  expect([w.reads.mock.calls.length, w.eligible.mock.calls.length]).toEqual([2, 0]);   // one per person
  // Removed from the group: kept until the Hub reads them again (12 h refresh, or 13 h on use, or an admin's check).
  w.setGroups([]);
  expect((await w.check()).outcome).toBe("allow");
  await expect(w.authority.requireRoomCreation(w.ctx.ctx)).resolves.toBeTruthy();
  await w.core.recheckGroups(w.other); await w.core.recheckGroups(w.admin);
  expect((await w.check()).outcome).not.toBe("allow");
  await expect(w.authority.requireRoomCreation(w.ctx.ctx)).rejects.toMatchObject({ code: "denied" });
});

it("group roles: a kept answer up to 13 hours old is accepted (the deliberate fence change); older is read first", async () => {
  const w = await groupRoles();
  await w.check(); await w.authority.requireRoomCreation(w.ctx.ctx);
  expect(w.reads).toHaveBeenCalledTimes(2);
  w.time(HUB_ELIGIBILITY_STALE_MS - 1);
  expect((await w.check()).outcome).toBe("allow");                                   // 12 h 59 m old: kept, no read
  expect(w.reads).toHaveBeenCalledTimes(2);
  // Fable R2 (#4805): a sign-in drops the person's kept group facts (the earlier session has run out by now), so the
  // room-creation check after it reads once again.
  const again = await w.browser();
  await expect(w.authority.requireRoomCreation(again.ctx)).resolves.toBeTruthy();
  expect(w.reads).toHaveBeenCalledTimes(3);
  w.time(HUB_ELIGIBILITY_STALE_MS); w.setGroups([]);
  expect((await w.check()).outcome).not.toBe("allow");                               // 13 h old: read first
  expect(w.reads).toHaveBeenCalledTimes(4);
});

it("a check marked fresh (credential delivery, registration) reads the directory every time and takes a slot", async () => {
  const w = await groupRoles();
  await w.check();
  for (let i = 0; i < 2; i++) expect((await w.check({ fresh: true })).outcome).toBe("allow");
  expect(w.reads).toHaveBeenCalledTimes(3);
  let release!: () => void; const held = new Promise<void>((y) => { release = y; });
  const busy = Array.from({ length: 4 }, () => w.pool.withDirectoryRead(w.other, () => held));   // other's four slots
  await expect(w.check({ fresh: true })).rejects.toBeInstanceOf(HubGroupReadOverload);
  expect((await w.check()).outcome).toBe("allow");                                    // the kept answer needs no slot
  release(); await Promise.all(busy);
});

it("a kept refusal is reported by nobody: the group check reads HubCore's answer, which recorded it already", async () => {
  const w = await groupRoles(), reported: string[] = [];
  const store = createHubGroupPolicyStore({ db: w.db, hubId: w.hubId, realm: "corp", generation: "g1", directory: w.directory, audit: w.audit,
    current: () => true, now: () => w.core.now(), roles: { root: w.root, assertAuthorizationTime() {} }, reads: w.pool,
    keptGroups: (p, n) => w.core.keptGroups(p, n), onIneligible: (p) => { reported.push(personKeyString(p)); } });
  w.disable();
  expect((await store.check(w.admin, "ask_agents", { requestId: randomUUID(), current: () => true })).outcome).not.toBe("allow");
  expect([reported, w.status()]).toEqual([[], "disabled"]);
});

// Fable R1 / Prism P2 (#4805): a read that started before a drop, or answered earlier than what is kept, never lands.
/** The next directory read answers [G1] as of now, but is held: an answer the directory gave before a change in AD. */
function heldOldAnswer(w: Awaited<ReturnType<typeof world>>) {
  let release!: () => void; const gate = new Promise<void>((y) => { release = y; });
  w.reads.mockImplementationOnce(async (who: PersonKey) => {
    const facts: PolicyGroupFacts = { kind: "complete", person: { ...who }, groups: [G1], observedAt: w.core.now() };
    await gate; return facts;
  });
  return release;
}
it("an answer read before an administrator's check, landing after it, does not bring the group back (Fable R1)", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin);
  w.time(1_000); const release = heldOldAnswer(w);
  const old = w.core.readGroups(w.admin, [], true);                    // in flight with [G1]
  w.time(1_000); w.setGroups([G2]);                                     // removed from G1 in AD
  expect(await w.core.recheckGroups(w.admin)).toBe(1);
  release(); expect(await old).toEqual({ kind: "unknown" });            // superseded: not used either (Prism, #4805)
  w.reads.mockClear();
  expect(complete(await w.core.keptGroups(w.admin)).groups).toEqual([G2]);
  expect(w.reads).not.toHaveBeenCalled();
});
it("with the check's own re-read failing, the older answer still does not fill the emptied slot (Fable R1)", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin);
  w.time(1_000); const release = heldOldAnswer(w);
  const old = w.core.readGroups(w.admin, [], true);
  w.time(1_000); w.setGroups(null);                                     // the directory cannot answer the check
  await w.core.recheckGroups(w.admin);
  release(); await old;
  expect(w.rows()).toEqual([]);
  expect(await w.core.keptGroups(w.admin)).toEqual({ kind: "unknown" });
});
it("two reads with no drop between: the older answer landing last never replaces the newer one (Prism P2)", async () => {
  const w = await world();
  const release = heldOldAnswer(w);
  const old = w.core.readGroups(w.admin, [], true);                    // answered [G1] at t0, held
  w.time(1_000); w.setGroups([G2]);
  expect(complete(await w.core.readGroups(w.admin, [], true)).groups).toEqual([G2]);
  release(); await old;
  expect(w.rows()).toEqual([expect.objectContaining({ nested: "", observed: w.core.now() })]);
  expect(complete(await w.core.keptGroups(w.admin)).groups).toEqual([G2]);
});
it("the background refresh updates a row that still exists, and never brings back one dropped while it read (Prism P2)", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin);
  const release = w.hold();
  const refresh = w.core.readGroups(w.admin, [], false);
  w.db.prepare("DELETE FROM hub_people_groups WHERE person=?").run(w.id);   // as the 7-day drop does
  w.time(1_000); release(); await refresh;
  expect(w.rows()).toEqual([]);
});
it("a sign-in drops the person's kept group facts; the next check reads them again (Fable R2)", async () => {
  const w = await world();
  await w.core.keptGroups(w.admin); await w.core.keptGroups(w.admin, [G2]);
  expect(w.rows()).toHaveLength(2);
  const release = heldOldAnswer(w);
  const old = w.core.readGroups(w.admin, [], true);
  await w.browser();
  release(); await old;
  expect(w.rows()).toEqual([]);
  w.reads.mockClear(); await w.core.keptGroups(w.admin);
  expect(w.reads).toHaveBeenCalledTimes(1);
});

it("a 'disabled' answer read before a sign-in, landing after it, is not used and disables nobody (Prism, #4805)", async () => {
  const w = await world();
  let release!: () => void; const gate = new Promise<void>((y) => { release = y; });
  w.reads.mockImplementationOnce(async (who: PersonKey) => {
    const facts: PolicyGroupFacts = { kind: "ineligible", person: { ...who }, reason: "disabled", observedAt: w.core.now() };
    await gate; return facts;
  });
  const old = w.core.readGroups(w.admin, [], true);
  const signed = await w.browser();                                     // signs in: the directory says eligible now
  release(); expect(await old).toEqual({ kind: "unknown" });
  expect(w.status()).toBe("active");
  await expect(w.authority.require(signed.ctx, "hub.admin")).resolves.toBeTruthy();   // the new session still works
});

// Prism P2 (#4805): every decision or permit resting on AD group facts ends when those facts reach the 13-hour bound.
const age = (w: Pick<Awaited<ReturnType<typeof world>>, "db" | "core">, who: PersonKey, left: number) =>
  w.db.prepare("UPDATE hub_people_groups SET observed_at=? WHERE person=?").run(w.core.now() - HUB_ELIGIBILITY_STALE_MS + left, personKeyString(who));
it("a group-policy decision from kept group facts carries their 13-hour end", async () => {
  const w = await groupRoles(); w.time(HUB_ELIGIBILITY_STALE_MS);        // a clock far enough from 0 to age facts on
  await w.check(); age(w, w.other, 2_000);
  const decision = await w.check();
  expect(decision).toMatchObject({ outcome: "allow", nextExpiry: w.core.now() + 2_000 });
  expect(() => assertHubSelfUseDecisionCurrent(decision, w.core.now() + 1_999)).not.toThrow();
  expect(() => assertHubSelfUseDecisionCurrent(decision, w.core.now() + 2_000)).toThrow();
});
it("a room-creation permit from kept group facts ends with them, before its own 5-second proof", async () => {
  const w = await groupRoles(); w.time(HUB_ELIGIBILITY_STALE_MS);
  const signed = await w.browser();
  await w.authority.requireRoomCreation(signed.ctx); age(w, w.admin, 2_000);
  const permit = await w.authority.requireRoomCreation(signed.ctx);
  expect(permit.expiresAt).toBe(w.core.now() + 2_000);
  w.time(1_999); expect(() => permit.assertCurrent()).not.toThrow();
  w.time(1); expect(() => permit.assertCurrent()).toThrow();
});
it("an AI-app permit allowed by an AD group rule ends when the kept group facts do", async () => {
  const w = await world();
  w.db.prepare("UPDATE hub_mcp_settings SET enabled=1, everyone=0, subjects=? WHERE singleton=1").run(JSON.stringify([{ kind: "group", id: G1, name: "Engineering" }]));
  const policy = new HubMcpPolicy(w.core, () => {}); w.time(HUB_ELIGIBILITY_STALE_MS);
  await w.core.keptGroups(w.admin); age(w, w.admin, 2_000);
  const permit = await policy.authorize(w.admin, () => true);
  w.time(1_999); expect(() => permit.assertCurrent()).not.toThrow();
  w.time(1); expect(() => permit.assertCurrent()).toThrow();
});
