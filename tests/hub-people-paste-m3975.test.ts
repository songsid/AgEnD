/**
 * M-3975 PR 2: paste a list of people. The index resolves entries (exact / possible / choose / none); each place's
 * existing search route takes `entries` under its own authority and bucket (rooms and grants through the real Hub HTTP
 * server, teams through the real service); People search off answers `resolved: null`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { indexedPicker } from "./helpers/hub-indexed-picker.js";
import { FEATURES } from "./helpers/hub-owner-manage-world.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { createHubPeopleIndex, withHubPeopleIndex } from "../src/hub/directory/people-index.js";
import { mapResolved } from "../src/hub/people-resolve.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { createHubTeams, HUB_TEAM_MANAGEMENT_MIGRATION, HUB_TEAMS_MIGRATION } from "../src/hub/teams/index.js";
import { createHubGroupPolicyStore, groupPolicyMigration } from "../src/hub/group-policy/store.js";
import type { IndexPerson } from "../src/hub/directory/types.js";

const uuidOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const people: IndexPerson[] = [
  { objectId: uuidOf(1), login: "xming", displayName: "UX7-王小明", email: "xiaoming.wang@example.test", department: "Unit 7" },
  { objectId: uuidOf(2), login: "awang", displayName: "Alex Wang", email: "alex.wang@example.test", department: "Sales" },
  { objectId: uuidOf(3), login: "awang2", displayName: "Alex Wang", department: "Support" },
  { objectId: uuidOf(4), login: "dlee", displayName: "Dana Lee" },
];
let home = "";
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "m3975-paste-")); chmodSync(home, 0o700); mkdirSync(join(home, "hub"), { mode: 0o700 }); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });
const index = async (on = true) => {
  const i = createHubPeopleIndex({ home, realm: "corp", generation: "g", scope: () => ({ all: true }), current: () => true, read: async () => ({ ok: true, people, missingGroups: 0 }) });
  if (on) { i.setEnabled(true); await i.refresh(); }
  return i;
};

describe("the index resolves a pasted list", () => {
  it("ticks only an exact account, email or whole name with one holder; one partial is 'possible'; several 'choose'; none 'none'", async () => {
    const i = await index(), out = i.resolve(["xming", "ALEX.WANG@example.test", "Dana Lee", "Alex Wang", "小明", "Dana", "wang", "nobody here", ""]);
    expect(out && out.ok && out.rows.map(r => [r.entry, r.match, r.people.map(p => p.login)])).toEqual([
      ["xming", "exact", ["xming"]], ["ALEX.WANG@example.test", "exact", ["awang"]], ["Dana Lee", "exact", ["dlee"]],
      ["Alex Wang", "choose", ["awang", "awang2"]], ["小明", "possible", ["xming"]], ["Dana", "possible", ["dlee"]],
      ["wang", "choose", ["awang", "awang2", "xming"]], ["nobody here", "none", []], ["", "none", []]]);
    // Email is matched, never returned; department only when asked.
    expect(JSON.stringify(out)).not.toContain("@example.test\"}");
    const withDept = i.resolve(["Alex Wang"], { includeDepartment: true });
    expect(withDept && withDept.ok && withDept.rows[0]!.people.map(p => p.department)).toEqual(["Sales", "Support"]);
  });
  it("refuses more than 50 entries or control characters, and answers null while off (the wrapper says unsupported)", async () => {
    const i = await index();
    expect(i.resolve(Array.from({ length: 51 }, (_, n) => `p${n}`))).toEqual({ ok: false, reason: "unknown" });
    expect(i.resolve(["a\u0000b"])).toEqual({ ok: false, reason: "unknown" });
    const off = await index(); off.setEnabled(false);
    expect(off.resolve(["xming"])).toBeNull();
    const wrapped = withHubPeopleIndex({ async searchGrantPeople() { return { ok: true as const, people: [], truncated: false }; } }, off) as any;
    expect(await wrapped.resolveGrantPeople(["xming"])).toEqual({ ok: false, reason: "unsupported" });
  });
  it("mapResolved checks the rows: realm, duplicates, shape and count", () => {
    const row = (match: string, ids: number[]) => ({ entry: "e", match, people: ids.map(n => ({ person: { realm: "corp", objectId: uuidOf(n) }, login: `u${n}`, displayName: `U ${n}` })) });
    const map = (rows: any[], n = rows.length) => mapResolved({ ok: true, rows } as any, "corp", Array.from({ length: n }, () => "e"), p => p.login);
    expect(map([row("exact", [1])])).toEqual({ resolved: [{ entry: "e", match: "exact", candidates: ["u1"] }] });
    expect(mapResolved({ ok: false, reason: "unsupported" }, "corp", ["e"], p => p)).toEqual({ resolved: null, reason: "people-search-off" });
    for (const bad of [[row("exact", [1, 2])], [row("none", [1])], [row("choose", [1, 1])], [{ ...row("exact", [1]), people: [{ person: { realm: "other", objectId: uuidOf(1) }, login: "u", displayName: "U" }] }]])
      expect(() => map(bad)).toThrow();
    expect(() => map([row("exact", [1])], 2)).toThrow();
  });
});

describe("the places' routes take a pasted list", () => {
  let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
  afterEach(async () => { await r?.close(); r = undefined; });
  it("#5359 shares the room bucket across exact search and paste, with no member fallback", async () => {
    r = await s3bRig(); const key = r.addPerson("member", "Member");
    const admin = await r.signIn("admin"), member = await r.signIn("member");
    await r.call(admin, "PUT", "/hub/v1/admin/rooms/creators", { people: [personKeyString(key)], teams: [] });
    const exact = await indexedPicker(r.directory);
    await r.restartHttp();
    const url = "/hub/v1/rooms/candidates", search = url + "?kind=person&q=";
    expect((await r.call(member, "GET", search + "outside")).json).toEqual({ candidates: [] });
    expect((await r.call(member, "POST", url, { entries: ["outside"] })).json).toMatchObject({ resolved: [{ match: "none" }] });
    expect(exact).not.toHaveBeenCalled();
    expect((await r.call(admin, "GET", search + "outside")).json).toMatchObject({ candidates: [{ name: "Outside", fromDirectory: true }] });
    expect((await r.call(admin, "GET", search + "disabled")).json).toEqual({ candidates: [], accountUnavailable: true });
    expect((await r.call(admin, "POST", url, { entries: ["outside", "disabled"] })).json).toMatchObject({
      resolved: [{ candidates: [{ fromDirectory: true }] }, { candidates: [], accountUnavailable: true }] });
    for (let i = 0; i < 27; i++) expect((await r.call(admin, "GET", search + "xming")).status).toBe(200);
    expect((await r.call(admin, "GET", search + "outside")).status).toBe(429);
    expect(exact).toHaveBeenCalledTimes(3);
  });
  it("rooms: POST /hub/v1/rooms/candidates resolves for whoever may search room candidates, in the room labels", async () => {
    r = await s3bRig(); const unseen = r.addPerson("new-person", "New Person"); const admin = await r.signIn("admin");
    r.directory.searchGrantPeople = async () => ({ ok: true, people: [], truncated: false });
    const resolve = vi.fn(async (entries: readonly string[]) => ({ ok: true as const, rows: entries.map(entry => entry === "new-person"
      ? { entry, match: "exact" as const, people: [{ person: unseen, login: "new-person", displayName: "New Person" }] } : { entry, match: "none" as const, people: [] }) }));
    (r.directory as any).resolveGrantPeople = resolve; await r.restartHttp();
    const out = await r.call(admin, "POST", "/hub/v1/rooms/candidates", { entries: ["new-person", "nobody"] });
    expect(out.status).toBe(200);
    expect(out.json).toEqual({ resolved: [{ entry: "new-person", match: "exact", candidates: [{ kind: "person", id: personKeyString(unseen), name: "New Person", detail: "new-person" }] },
      { entry: "nobody", match: "none", candidates: [] }] });
    expect(resolve).toHaveBeenCalledWith(["new-person", "nobody"], { includeDepartment: true, exactAdmin: expect.any(Function) });
    expect((await r.call(null, "POST", "/hub/v1/rooms/candidates", { entries: ["x"] })).status).toBe(401);
    for (const bad of [{}, { entries: [] }, { entries: "x" }, { entries: ["x"], q: "y" }, { entries: Array.from({ length: 51 }, (_, n) => `p${n}`) }])
      expect((await r.call(admin, "POST", "/hub/v1/rooms/candidates", bad)).status, JSON.stringify(bad)).toBe(400);
    (r.directory as any).resolveGrantPeople = async () => ({ ok: false, reason: "unsupported" }); await r.restartHttp();
    expect((await r.call(admin, "POST", "/hub/v1/rooms/candidates", { entries: ["x"] })).json).toEqual({ resolved: null, reason: "people-search-off" });
  });
  it("rooms: a list costs one unit per 10 entries of the 30-a-minute bucket (Fable, #4652)", async () => {
    r = await s3bRig(); const admin = await r.signIn("admin");
    r.directory.searchGrantPeople = async () => ({ ok: true, people: [], truncated: false });
    (r.directory as any).resolveGrantPeople = async (entries: readonly string[]) => ({ ok: true, rows: entries.map(entry => ({ entry, match: "none", people: [] })) });
    await r.restartHttp();
    const fifty = Array.from({ length: 50 }, (_, n) => `p${n}`);
    for (let n = 0; n < 25; n++) expect((await r.call(admin, "GET", "/hub/v1/rooms/candidates?kind=person&q=Ne")).status).toBe(200);
    expect((await r.call(admin, "POST", "/hub/v1/rooms/candidates", { entries: fifty })).status).toBe(200);   // 25 + 5 = 30
    expect((await r.call(admin, "POST", "/hub/v1/rooms/candidates", { entries: ["one"] })).status).not.toBe(200); // 31
  });
  it("who may ask: the owner's grant-subject search takes entries (people only); an outsider can't", async () => {
    let at = Date.now();
    r = await s3bRig({ now: () => at }); const owner = r.addPerson("olivia"), recipient = r.addPerson("alex", "Alex Chen"), outsider = r.addPerson("outsider");
    Object.assign(r.directory, { groupPolicy: "ad-direct-guid", searchGrantPeople: vi.fn(async () => ({ ok: true, people: [], truncated: false })),
      resolveGrantPeople: vi.fn(async (entries: readonly string[]) => ({ ok: true, rows: entries.map(entry => ({ entry, match: "possible", people: [{ person: recipient, login: "alex", displayName: "Alex Chen" }] })) })) });
    groupPolicyMigration(r.hubId, "corp", "directory-v1").up(r.db);
    const policy = createHubGroupPolicyStore({ db: r.db, hubId: r.hubId, realm: "corp", generation: "directory-v1", directory: r.directory,
      audit: { appendInTransaction() {} } as never, current: () => true, now: () => at });
    (r.httpDeps as any).grantDirectory = { policy: () => policy, binding: () => ({ kind: "ready" }) };
    await r.signIn("olivia");
    await r.signIn("outsider");
    const exposureId = randomUUID(), fleetId = randomUUID(), otherFleet = randomUUID();
    r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed", at }, state => {
      state.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active" },
        { id: otherFleet, owner: outsider, generation: 1, credentialHash: "b".repeat(64), status: "active" });
    });
    const link = r.link(fleetId, owner, 1, FEATURES), otherLink = r.link(otherFleet, outsider, 1, FEATURES);
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId: link.fleetId, owner,
      displayName: "Shared agent", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
    const find = async (query: object, peer = link) => (await r!.http.owner({ op: "search", input: { exposureId, exposureRevision: 1, ...query } } as never, peer)).result;
    const out = await find({ kind: "person", entries: ["alex"] });
    expect(out).toMatchObject({ ok: true, value: { ok: true, resolved: [{ entry: "alex", match: "possible",
      candidates: [{ person: recipient, login: "alex", displayName: "Alex Chen" }] }] } });
    expect(await find({ kind: "person", entries: ["alex"] }, otherLink)).toMatchObject({ ok: false, code: "not-found" });
    for (const bad of [{ kind: "group", entries: ["x"] }, { kind: "person", entries: ["x"], q: "al" }, { kind: "person" }])
      expect(await find(bad), JSON.stringify(bad)).toMatchObject({ ok: false, code: "invalid" });
    // #5359: owning the exposure permits index search but grants no Hub admin authority.
    const exact = await indexedPicker(r.directory);
    expect(await find({ kind: "person", q: "xming" })).toMatchObject({ ok: true, value: { people: [{ login: "xming" }] } });
    expect(await find({ kind: "person", q: "outside" })).toMatchObject({ ok: true, value: { ok: true, people: [] } });
    expect(await find({ kind: "person", entries: ["outside"] })).toMatchObject({ ok: true, value: { resolved: [{ match: "none", candidates: [] }] } });
    expect(exact).not.toHaveBeenCalled();
    // The directory's resolve changing under a running list is refused (Fable, #4652: the fence was untested).
    (r.directory as any).resolveGrantPeople = vi.fn(async (entries: readonly string[]) => { (r!.directory as any).resolveGrantPeople = async () => ({ ok: false, reason: "unsupported" });
      return { ok: true, rows: entries.map(entry => ({ entry, match: "possible", people: [{ person: recipient, login: "alex", displayName: "Alex Chen" }] })) }; });
    expect(await find({ kind: "person", entries: ["alex"] })).toMatchObject({ ok: false });
    // On the next rate window, 25 searches and a 50-entry list use exactly 30 units.
    at += 61_000;
    (r.directory as any).resolveGrantPeople = async (entries: readonly string[]) => ({ ok: true, rows: entries.map(entry => ({ entry, match: "none", people: [] })) });
    const fifty = Array.from({ length: 50 }, (_, n) => `p${n}`);
    for (let n = 0; n < 25; n++) expect(await find({ kind: "person", q: "Al" })).toMatchObject({ ok: true, value: { ok: true } });
    expect(await find({ kind: "person", entries: fifty })).toMatchObject({ ok: true, value: { ok: true } });
    expect(await find({ kind: "person", entries: ["one"] })).toMatchObject({ ok: true, value: { ok: false, reason: "limited" } });
  });
  it("#5359 keeps a non-admin team creator's suggestions inside the index", async () => {
    r = await s3bRig();
    const creator = r.addPerson("creator"), exact = await indexedPicker(r.directory);
    r.httpDeps.uow.atomic(tx => { HUB_TEAMS_MIGRATION.up(r!.sql(tx)); HUB_TEAM_MANAGEMENT_MIGRATION.up(r!.sql(tx)); });
    const core = new HubCore(r.httpDeps, r.sql), sessions = new HubSessions(core), teams = createHubTeams(core);
    const context = async (login: string) => sessions.context({ headers: { cookie: (await r!.signIn(login)).cookie } } as IncomingMessage);
    const admin = await context("admin"), member = await context("creator");
    await teams.saveSettings(admin, { revision: (await teams.settings(admin)).revision, creators: [{ kind: "person", id: personKeyString(creator) }] });
    expect(await teams.suggestions(member, { kind: "person", q: "xming" })).toMatchObject([{ login: "xming" }]);
    const miss = { kind: "person", q: "outside" };
    expect(await teams.suggestions(member, miss)).toEqual([]);
    expect(exact).not.toHaveBeenCalled();
    expect(await teams.suggestions(admin, miss)).toMatchObject([{ login: "outside", fromDirectory: true }]);
  });
  it("teams: suggestions take entries for an admin or the team's lead, never for others, and count as one search", async () => {
    r = await s3bRig(); const lead = r.addPerson("lead"), member = r.addPerson("member"); r.addPerson("other");
    const resolve = vi.fn(async (entries: readonly string[]) => ({ ok: true as const, rows: entries.map(entry => ({ entry, match: "exact" as const, people: [{ person: member, login: "member", displayName: "Riley" }] })) }));
    Object.assign(r.directory, { groupPolicy: "ad-direct-guid", searchGrantPeople: vi.fn(async () => ({ ok: true, people: [], truncated: false })), resolveGrantPeople: resolve,
      searchPolicyGroups: vi.fn(async () => ({ ok: true, groups: [], truncated: false })) });
    r.directory.checkPolicyGroup = async key => ({ ok: true, group: { key, dn: "CN=Unit,DC=example,DC=test" } });
    r.httpDeps.uow.atomic(tx => { HUB_TEAMS_MIGRATION.up(r!.sql(tx)); HUB_TEAM_MANAGEMENT_MIGRATION.up(r!.sql(tx)); });
    const core = new HubCore(r.httpDeps, r.sql), sessions = new HubSessions(core), teams = createHubTeams(core);
    const context = async (login: string) => sessions.context({ headers: { cookie: (await r!.signIn(login)).cookie } } as IncomingMessage);
    const admin = await context("admin"), leadCtx = await context("lead"), otherCtx = await context("other");
    const made = await teams.create(admin, { name: "Project", department: randomUUID(), members: [personKeyString(lead)] });
    const team = await teams.update(admin, made.id, { leads: [personKeyString(lead)], members: [personKeyString(lead)] });
    expect(await teams.suggestions(admin, { kind: "person", entries: ["member"] })).toEqual({ resolved: [{ entry: "member", match: "exact",
      candidates: [{ kind: "person", id: personKeyString(member), name: "Riley", login: "member" }] }] });
    expect(await teams.suggestions(leadCtx, { kind: "person", entries: ["member"], teamId: team.id })).toMatchObject({ resolved: [{ match: "exact" }] });
    await expect(teams.suggestions(otherCtx, { kind: "person", entries: ["member"], teamId: team.id })).rejects.toMatchObject({ code: "denied" });
    await expect(teams.suggestions(admin, { kind: "group", entries: ["x"] })).rejects.toBeTruthy();
    await expect(teams.suggestions(admin, { kind: "person", entries: ["x"], q: "al" })).rejects.toBeTruthy();
    expect(resolve).toHaveBeenCalledTimes(2);
    // Units for the admin: 1 so far (a 1-entry list); 2 lists of 50 (10) and 19 searches make 30; one more entry is refused.
    const fifty = Array.from({ length: 50 }, (_, n) => `p${n}`);
    await teams.suggestions(admin, { kind: "person", entries: fifty }); await teams.suggestions(admin, { kind: "person", entries: fifty });
    for (let n = 0; n < 19; n++) await teams.suggestions(admin, { kind: "person", q: "Ri" });
    await expect(teams.suggestions(admin, { kind: "person", entries: ["one"] })).rejects.toMatchObject({ code: "backpressure" });
  });
});
