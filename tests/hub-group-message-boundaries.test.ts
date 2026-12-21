/** Group checks through real HTTP/room/policy services and real SQLite; all people and directory facts are fake. */
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HUB_AUDIT_MIGRATION, createHubAudit } from "../src/hub/audit/index.js";
import { groupPolicyMigration, createHubGroupPolicyStore, inspectHubGroupPolicyBinding } from "../src/hub/group-policy/store.js";
import { HUB_GROUP_RESOURCES_MIGRATION, createHubGroupResources } from "../src/hub/group-policy/resources.js";
import { createHubGroupWelcome } from "../src/hub/group-policy/welcome.js";
import { createHubGroupAuthorization } from "../src/hub/group-policy/authorization.js";
import { createHubTeams, HUB_TEAM_MANAGEMENT_MIGRATION, HUB_TEAMS_MIGRATION, HUB_TEAM_GRANTS_MIGRATION } from "../src/hub/teams/index.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubPolicyService } from "../src/hub/policy.js";
import { HubSessions } from "../src/hub/sessions.js";
import type { IncomingMessage } from "node:http";
import { HubRoomsService } from "../src/hub/rooms.js";
import { buttonsDigest } from "../src/hub/buttons-model.js";
import { messageContentDigest } from "../src/hub/identity.js";
import type { HubAnswerButtons, HubExposure, PersonKey } from "../src/hub/types.js";
import type { PolicyGroupFacts } from "../src/hub/directory/groups.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let rig: Rig | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; vi.restoreAllMocks(); });
const group = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
async function world(options: { manual?: boolean; enable?: boolean; realAudit?: boolean } = {}) {
  let time = 100_000; const now = () => time;
  const r = rig = await s3bRig({ now, attachments: true, realAudit: options.realAudit });
  const owner = r.addPerson("owner"), asker = r.addPerson("asker"), fleetId = randomUUID();
  r.store.mutate({ at: now(), requestId: randomUUID(), actor: { kind: "person", person: owner }, action: "fixture.fleet", result: "completed" }, s => {
    s.fleets.push({ id: fleetId, owner, credentialHash: options.realAudit ? "a".repeat(64) : null, generation: 1, status: "active" });
  });
  const link = r.link(fleetId, owner, 1, ["attachments-v1", "buttons-v1"]);
  const exposure: HubExposure = { id: randomUUID(), fleetId, owner, displayName: "Representative", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [exposure] }, link) as never, link);
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const grant = await r.fixtureGrant(o, { exposureId: exposure.id, exposureRevision: 1, login: "asker", days: 7 });
  expect(grant.status).toBe(200);
  const opened = await r.call(a, "POST", "/hub/v1/rooms", { exposureId: exposure.id, grantId: grant.json.grant.id });
  expect(opened.status).toBe(200);
  const roomId = opened.json.room.id as string;
  if (!r.auditStore) HUB_AUDIT_MIGRATION.up(r.db);
  groupPolicyMigration(r.hubId, "corp", "generation-1").up(r.db); HUB_GROUP_RESOURCES_MIGRATION.up(r.db);
  const audit = r.auditStore ?? createHubAudit({ db: r.db, contentKey: randomBytes(32), now });
  const facts = new Map<string, "allow" | "deny" | "unknown">();
  const read = vi.fn(async (person: PersonKey): Promise<PolicyGroupFacts> => {
    const state = facts.get(person.objectId) ?? "allow";
    return state === "unknown" ? { kind: "unknown" } : { kind: "complete", person, groups: [state === "allow" ? group : other], observedAt: now() };
  });
  Object.assign(r.directory, { groupPolicy: "ad-direct-guid", readPolicyGroups: read });
  const current = () => r.httpDeps.current().serverEnabled();
  const ctx = { requestId: randomUUID(), current };
  const policy = createHubGroupPolicyStore({ db: r.db, hubId: r.hubId, realm: "corp", generation: "generation-1", directory: r.directory, audit, current, now });
  const resources = createHubGroupResources({ db: r.db, policy, audit, current, now });
  const fleetResource = { kind: "fleet" as const, id: fleetId, revision: 1, owner };
  const exposureResource = { kind: "exposure" as const, id: exposure.id, revision: 1, owner };
  if (options.manual) { resources.captureManual(fleetResource, ctx); resources.captureManual(exposureResource, ctx); }
  if (options.enable !== false) policy.replace({ ...policy.read(), state: "enabled", groups: [{ group: { realm: "corp", objectId: group }, dn: "CN=Members,DC=example,DC=test", allow: ["ask_agents", "publish_agents", "pair_fleet"], maxFleets: 2 }] }, r.admin, ctx);
  const refresh = vi.fn();
  const actions = createHubGroupAuthorization({ db: r.db, administrator: r.admin, policy: () => policy,
    binding: () => inspectHubGroupPolicyBinding(r.db, r.hubId, "corp", "generation-1"), audit, current, now,
    version: () => r.store.read().revocationVersion,
    advanceAuthorization: () => r.store.mutate({ at: now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.authorization", result: "completed" }, s => { s.revocationVersion++; }),
    refreshAuthorization: refresh });
  if (!options.manual && options.enable !== false) { await actions.enroll(fleetResource, ctx); await actions.enroll(exposureResource, ctx); }
  r.httpDeps.groups = actions;
  await r.restartHttp();
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [exposure] }, link) as never, link);
  const core = new HubCore(r.httpDeps, r.sql), messagePolicy = new HubPolicyService(core), rooms = new HubRoomsService(core, messagePolicy);
  rooms.noteLink(link);
  const ask = (files: string[] = []) => r.call(a, "POST", `/hub/v1/rooms/${roomId}/messages`, { idempotencyKey: randomUUID(), text: "Private question", ...(files.length ? { files } : {}) });
  const message = () => r.db.prepare("SELECT * FROM hub_messages ORDER BY created_at LIMIT 1").get() as import("../src/hub/policy.js").MessageRow;
  const authorize = (phase: "admit" | "begin") => messagePolicy.authorize({ messageId: message().id, operationId: randomUUID(), exposureRevision: 1, phase }, link);
  const answer = async (buttons?: HubAnswerButtons) => {
    const text = "Private answer", answerId = randomUUID(), contentDigest = messageContentDigest("answer", text, { buttonsDigest: buttonsDigest(buttons) }), msg = message();
    const authorization = await messagePolicy.authorize({ messageId: msg.id, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest } }, link);
    if (!authorization.ok) throw Error("answer control refused");
    return { messageId: msg.id, answerId, text, contentDigest, ...(buttons ? { buttons } : {}), releaseLease: authorization.lease };
  };
  return { r, owner, asker, exposure, fleetId, link, o, a, roomId, grant: grant.json.grant, facts, read, actions, resources, policy, refresh, rooms, core, messagePolicy, ask, authorize, answer, message, audit, advance: (ms: number) => { time += ms; } };
}

describe("group audit on HTTP lists", () => {
  function observeAudit(db: Rig["db"]) {
    const latest = db.prepare("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM hub_audit");
    const events = db.prepare(`SELECT a.action, a.result, g.id IS NOT NULL AS companion
      FROM hub_audit a LEFT JOIN hub_group_events g ON g.id=a.id WHERE a.sequence>? ORDER BY a.sequence`);
    return async <T>(request: () => Promise<T>) => {
      const { sequence } = latest.get() as { sequence: number };
      const response = await request();
      return { response, events: events.all(sequence) };
    };
  }

  it.each(["/hub/v1/exposures", "/hub/v1/rooms?v=2", "/hub/v1/rooms"])("keeps the first registration and omits only routine allows on %s", async route => {
    const w = await world({ realAudit: true }), observe = observeAudit(w.r.db);
    const list = () => w.r.call(w.a, "GET", route);
    const first = await observe(list);
    expect(first.response.status).toBe(200);
    expect(first.events).toEqual([
      { action: "group-policy.ask-agents", result: "allowed", companion: 1 },
      { action: "group-resource.registered", result: "completed", companion: 0 },
      { action: "group-policy.ask-agents", result: "allowed", companion: 1 },
    ]);
    const reads = w.read.mock.calls.length;
    for (let i = 0; i < 2; i++) {
      const next = await observe(list);
      expect(next.response.status).toBe(200);
      expect(next.response.json).toEqual(first.response.json);
      expect(route === "/hub/v1/exposures" ? next.response.json.askable : next.response.json.rooms).toHaveLength(1);
      expect(next.events).toEqual([]);
    }
    expect(w.read.mock.calls.slice(reads).map(([person]) => person)).toEqual([
      w.asker, w.owner, w.owner, w.asker, w.owner, w.owner,
    ]);
    const history = await observe(() => w.r.call(w.a, "GET", `/hub/v1/rooms/${w.roomId}/messages`));
    expect(history.response.status).toBe(200);
    expect(history.events).toEqual([]);
    w.r.setTransport(false);
    const asked = await observe(() => w.ask());
    expect(asked.response.status).toBe(200);
    expect(asked.events).toEqual(expect.arrayContaining(["ask-agents", "pair-fleet", "publish-agents"].map(capability =>
      ({ action: "group-policy." + capability, result: "allowed", companion: 1 }))));
    const published = await observe(() => w.r.http.receive(w.r.frame("exposure.snapshot", {
      revision: 2, exposures: [{ ...w.exposure, revision: 2 }],
    }, w.link) as never, w.link));
    expect(published.events).toContainEqual({ action: "group-policy.publish-agents", result: "allowed", companion: 1 });
    expect(w.audit.verifyChain()).toMatchObject({ ok: true });
  });

  it.each(["/hub/v1/exposures", "/hub/v1/rooms?v=2", "/hub/v1/rooms"])("keeps hold, denial and suspension evidence on %s", async route => {
    const w = await world({ realAudit: true }), observe = observeAudit(w.r.db);
    const list = () => w.r.call(w.a, "GET", route);
    expect((await list()).status).toBe(200);
    w.facts.set(w.owner.objectId, "unknown");
    const held = await observe(list);
    expect(held.response.status).toBe(503);
    expect(held.events).toEqual([{ action: "group-policy.pair-fleet", result: "held", companion: 1 }]);
    w.facts.set(w.owner.objectId, "deny");
    const denied = await observe(list);
    // Suspending the Fleet invalidates the already acquired asker permit for this request.
    expect(denied.response.status).toBe(503);
    expect(denied.events).toEqual(expect.arrayContaining([
      { action: "group-policy.pair-fleet", result: "denied", companion: 1 },
      { action: "group-resource.suspended", result: "completed", companion: 0 },
    ]));
    w.facts.set(w.owner.objectId, "allow");
    const suspended = await observe(list);
    expect(suspended.events).toContainEqual({ action: "group-policy.pair-fleet", result: "allowed", companion: 1 });
    expect(w.audit.verifyChain()).toMatchObject({ ok: true });
  });

  it("keeps holds, denials and suspensions on direct history and skips routine room detail and pin reads", async () => {
    const w = await world({ realAudit: true }), observe = observeAudit(w.r.db);
    const path = `/hub/v1/rooms/${w.roomId}`;
    const history = () => w.r.call(w.a, "GET", path + "/messages");
    const first = await observe(history);
    expect(first.events).toContainEqual({ action: "group-resource.registered", result: "completed", companion: 0 });
    expect((await observe(history)).events).toEqual([]);
    const detail = await observe(() => w.r.call(w.a, "GET", path));
    expect(detail.response.status).toBe(200);
    expect(detail.events).toEqual([]);
    const pins = await observe(() => w.r.call(w.a, "GET", path + "/pins"));
    expect(pins.response.status).toBe(200);
    expect(pins.events).toEqual([]);
    w.facts.set(w.owner.objectId, "unknown");
    expect((await observe(history)).events).toContainEqual({ action: "group-policy.pair-fleet", result: "held", companion: 1 });
    w.facts.set(w.owner.objectId, "deny");
    expect((await observe(history)).events).toEqual(expect.arrayContaining([
      { action: "group-policy.pair-fleet", result: "denied", companion: 1 },
      { action: "group-resource.suspended", result: "completed", companion: 0 },
    ]));
    expect(w.audit.verifyChain()).toMatchObject({ ok: true });
  });

  it("keeps the allowed check if the Fleet is suspended during the listing's directory read", async () => {
    const w = await world({ realAudit: true }), observe = observeAudit(w.r.db);
    const list = () => w.r.call(w.a, "GET", "/hub/v1/exposures");
    expect((await list()).status).toBe(200);
    const fleet = { kind: "fleet" as const, id: w.fleetId, revision: 1, owner: w.owner };
    const read = w.read.getMockImplementation()!;
    w.read.mockImplementation(async person => {
      if (person.objectId === w.owner.objectId) {
        w.r.db.transaction(() => w.resources.suspend(fleet, w.r.admin, { requestId: randomUUID(), current: () => true }))();
      }
      return read(person);
    });
    const raced = await observe(list);
    expect(raced.response.status).toBe(503);
    expect(w.resources.read(fleet)).toMatchObject({ state: "suspended" });
    expect(raced.events).toEqual([
      { action: "group-resource.suspended", result: "completed", companion: 0 },
      { action: "group-policy.pair-fleet", result: "allowed", companion: 1 },
    ]);
    expect(w.audit.verifyChain()).toMatchObject({ ok: true });
  });
});

describe("group permits at message effects", () => {
  it.each([false, true])("checks a later Team member against current chat permissions (enabled=%s)", async enabled => {
    const w = await world({ enable: enabled });
    const { r } = w;
    const late = r.addPerson("later"), browser = await r.signIn("later"), admin = await r.signIn("admin");
    r.directory.checkPolicyGroup = async key => ({ ok: true, group: { key, dn: "CN=Team,DC=example,DC=test" } });
    for (const migration of [HUB_TEAMS_MIGRATION, HUB_TEAM_MANAGEMENT_MIGRATION, HUB_TEAM_GRANTS_MIGRATION]) migration.up(r.db);
    const teams = createHubTeams(w.core);
    r.httpDeps.roomTeams = teams;
    r.httpDeps.roomTeamCandidates = teams.candidates;
    const ctx = new HubSessions(w.core).context({ headers: { cookie: admin.cookie } } as IncomingMessage);
    const owner = personKeyString(w.owner);
    const team = await teams.create(ctx, { name: "Office", department: group, members: [owner] });
    await teams.update(ctx, team.id, { leads: [owner], members: [owner] });
    const shared = await r.fixtureGrant(w.o, { exposureId: w.exposure.id, exposureRevision: 1, days: 7, subject: { kind: "team", teamId: team.id } });
    expect(shared.status).toBe(200);
    const catalog = async () => {
      const res = await r.call(browser, "GET", "/hub/v1/exposures");
      expect(res.status).toBe(200);
      return res.json.askable;
    };
    const open = () => r.call(browser, "POST", "/hub/v1/rooms", { exposureId: w.exposure.id, grantId: shared.json.grant.id });
    w.facts.set(late.objectId, "deny");
    expect(await catalog()).toEqual([]);
    await teams.update(ctx, team.id, { members: [owner, personKeyString(late)] });
    if (enabled) {
      expect(await catalog()).toEqual([]);
      expect((await open()).status).toBe(403);
      const welcome = createHubGroupWelcome({ policy: () => w.policy, readiness: () => "ready", fleets: () => r.store.read().fleets });
      expect((await welcome({ requestId: randomUUID(), current: () => true, requirePerson: async () => late })).chat)
        .toEqual({ state: "deny", reason: "no-group" });
      w.facts.set(late.objectId, "allow");
    }
    expect(await catalog()).toMatchObject([{ exposure: { id: w.exposure.id }, grant: { id: shared.json.grant.id } }]);
    const room = await open();
    expect(room.status).toBe(200);
    expect((await r.call(browser, "POST", `/hub/v1/rooms/${room.json.room.id}/messages`, { idempotencyKey: randomUUID(), text: "First team question" })).status).toBe(200);
  });
  it("never-enabled preserves the ordinary path without a group directory read", async () => {
    const w = await world({ enable: false });
    w.facts.set(w.asker.objectId, "deny"); expect((await w.ask()).status).toBe(200);
    expect(w.read).not.toHaveBeenCalled(); expect(w.r.db.prepare("SELECT * FROM hub_group_resources").all()).toEqual([]);
  });
  it("refuses a fleet/exposure owner mismatch even while groups have never been enabled", async () => {
    const w = await world({ enable: false });
    expect((await w.ask()).status).toBe(200);
    w.r.store.mutate({ at: 100_000, requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.owner-changed", result: "completed" }, s => {
      s.fleets.find(f => f.id === w.fleetId)!.owner = w.r.admin;
    });
    await expect(w.core.groupExposure(w.exposure.id, w.asker, { requestId: randomUUID(), current: () => true })).rejects.toMatchObject({ code: "revoked" });
    expect((await w.ask()).status).toBe(403);
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 1 });
    expect(w.read).not.toHaveBeenCalled();
  });
  it("refuses an inactive fleet under enabled policy despite active group provenance", async () => {
    const w = await world();
    expect((await w.ask()).status).toBe(200);
    expect(w.resources.read({ kind: "fleet", id: w.fleetId, revision: 1, owner: w.owner })).toMatchObject({ state: "active" });
    w.r.store.mutate({ at: 100_000, requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.fleet-inactive", result: "completed" }, s => {
      s.fleets.find(f => f.id === w.fleetId)!.status = "revoked";
    });
    await expect(w.core.groupExposure(w.exposure.id, w.asker, { requestId: randomUUID(), current: () => true })).rejects.toMatchObject({ code: "revoked" });
    expect((await w.ask()).status).toBe(403);
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 1 });
    expect(w.policy.read().state).toBe("enabled");
  });
  it("denies an existing grant to a group-less asker, while sign-in and narrowing stay available", async () => {
    const w = await world(); w.facts.set(w.asker.objectId, "deny");
    expect((await w.r.signIn("asker")).status).toBe(200);
    expect((await w.ask()).status).toBe(403); // First denied action cannot create asker provenance.
    expect((await w.r.call(w.a, "POST", "/hub/v1/rooms", { exposureId: w.exposure.id, grantId: w.grant.id })).status).toBe(403);
    expect(w.r.db.prepare("SELECT * FROM hub_messages").all()).toEqual([]);
    expect((await w.r.fixtureRevokeGrant(w.o, w.grant.id, 1)).status).toBe(200);
  });
  it("a fresh allowance admits one question; a complete removal suspends its canonical asker and blocks later leases and reads", async () => {
    const w = await world(); expect((await w.ask()).status).toBe(200);
    expect(await w.authorize("admit")).toMatchObject({ ok: true });
    w.facts.set(w.asker.objectId, "deny"); expect(await w.authorize("begin")).toMatchObject({ ok: false, reasonCode: "denied" });
    expect(w.refresh).toHaveBeenCalledOnce();
    expect(w.resources.read({ kind: "asker", id: w.asker.objectId, revision: 1, owner: w.asker })).toMatchObject({ state: "suspended" });
    expect((await w.r.call(w.a, "GET", `/hub/v1/rooms/${w.roomId}/messages`)).status).toBe(403);
    expect((await w.r.call(w.a, "GET", "/hub/v1/rooms")).status).toBe(403);
    expect((await w.r.call(w.a, "GET", "/hub/v1/exposures")).json.askable).toEqual([]);
    w.facts.set(w.asker.objectId, "allow"); expect((await w.ask()).status).toBe(403);
  });
  it("unknown dispatch holds the queued row unchanged; a later complete read can dispatch it", async () => {
    const w = await world(); w.r.setTransport(false); expect((await w.ask()).status).toBe(200); w.r.setTransport(true);
    const before = w.message(), version = w.r.store.read().revocationVersion;
    w.facts.set(w.asker.objectId, "unknown"); expect(await w.rooms.flush(w.fleetId)).toBe(false);
    expect(w.message()).toEqual(before); expect(w.r.sent).toEqual([]); expect(w.r.store.read().revocationVersion).toBe(version);
    w.facts.set(w.asker.objectId, "allow"); expect(await w.rooms.flush(w.fleetId)).toBe(true);
    expect(w.r.sent.filter(s => s.frame.type === "question")).toHaveLength(1);
  });
  it("answer commit rechecks groups after the exact release lease was issued", async () => {
    const w = await world(); expect((await w.ask()).status).toBe(200); const answer = await w.answer();
    w.facts.set(w.owner.objectId, "deny"); await expect(w.rooms.answer(answer, w.link)).rejects.toMatchObject({ code: "denied" });
    expect(w.message().answer_id).toBeNull(); expect(w.r.db.prepare("SELECT consumed FROM hub_leases WHERE decision_id=?").get(answer.releaseLease.decisionId)).toEqual({ consumed: 0 });
  });
  it("an exposure revision cannot inherit a manual allowance from the previous revision", async () => {
    const w = await world({ manual: true }); expect((await w.ask()).status).toBe(200);
    w.r.db.prepare("UPDATE hub_exposures SET revision=2").run();
    await expect(w.core.groupExposure(w.exposure.id, w.asker, { requestId: randomUUID(), current: () => true })).rejects.toThrow();
    expect(w.resources.read({ kind: "exposure", id: w.exposure.id, revision: 2, owner: w.owner })).toBeNull();
  });
  it("the synchronous session fence refuses a held group lookup after sign-out", async () => {
    const w = await world(); expect((await w.ask()).status).toBe(200);
    let release!: (value: PolicyGroupFacts) => void, entered!: () => void;
    const enteredPromise = new Promise<void>(r => { entered = r; });
    w.read.mockImplementationOnce(() => { entered(); return new Promise(r => { release = r; }); });
    const pending = w.ask(); await enteredPromise;
    expect((await w.r.call(w.a, "DELETE", "/hub/v1/session")).status).toBe(200);
    release({ kind: "complete", person: w.asker, groups: [group], observedAt: 100_000 });
    expect((await pending).status).toBe(503);
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 1 });
  });
  it("withholds a permission reentrantly invalidated by the write audit and rolls back the question", async () => {
    const w = await world(); expect((await w.ask()).status).toBe(200);
    const append = w.r.httpDeps.audit.append.bind(w.r.httpDeps.audit);
    vi.spyOn(w.r.httpDeps.audit, "append").mockImplementation((tx, record) => {
      append(tx, record);
      if (record.action === "question.accepted") w.actions.close();
    });
    expect((await w.ask()).status).toBe(503);
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 1 });
  });
  it("every browser file read and member chunk rechecks the same group permission", async () => {
    const w = await world();
    const response = await fetch(`${w.r.base}/hub/v1/rooms/${w.roomId}/files`, { method: "POST", body: "private file", headers: {
      Origin: "https://hub.example.test", Cookie: w.a.cookie, "X-AgEnD-Hub-CSRF": w.a.csrf, "X-File-Name": "example.txt" } });
    expect(response.status).toBe(200); const file = (await response.json() as any).file;
    expect((await w.ask([file.id])).status).toBe(200);
    expect((await w.r.call(w.a, "GET", file.url)).status).toBe(200);
    expect(Buffer.from((await w.rooms.attachmentGet({ id: file.id, offset: 0 }, w.link)).data, "base64").toString()).toBe("private file");
    w.facts.set(w.asker.objectId, "deny");
    expect((await w.r.call(w.a, "GET", file.url)).status).toBe(403);
    await expect(w.rooms.attachmentGet({ id: file.id, offset: 0 }, w.link)).rejects.toMatchObject({ code: "denied" });
  });
  it("a button cannot enqueue a new question after group removal", async () => {
    const w = await world(); expect((await w.ask()).status).toBe(200);
    const buttons: HubAnswerButtons = { id: randomUUID().replaceAll("-", ""), labels: ["Continue"] };
    await w.rooms.answer(await w.answer(buttons), w.link);
    w.facts.set(w.asker.objectId, "deny");
    const result = await w.r.call(w.a, "POST", `/hub/v1/rooms/${w.roomId}/buttons`, { setId: buttons.id, index: 0, idempotencyKey: randomUUID() });
    expect(result.status).toBe(403);
    expect(w.r.db.prepare("SELECT state FROM hub_answer_buttons").get()).toEqual({ state: "open" });
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 1 });
  });
  it("automatic poll results hold on unknown groups, then use a new allowance when retried", async () => {
    const w = await world(); expect((await w.ask()).status).toBe(200);
    const buttons: HubAnswerButtons = { id: randomUUID().replaceAll("-", ""), labels: ["Continue", "Stop"], poll: { seconds: 10, multi: true, reveal: "close", showVoters: false, question: "Continue?" } };
    await w.rooms.answer(await w.answer(buttons), w.link);
    w.facts.set(w.asker.objectId, "unknown"); w.advance(10_001);
    await w.rooms.buttons.sweep();
    expect(w.r.db.prepare("SELECT state, result_state FROM hub_answer_buttons").get()).toEqual({ state: "closed", result_state: "held" });
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 1 });
    w.facts.set(w.asker.objectId, "allow"); w.advance(30_001); await w.rooms.buttons.sweep();
    expect(w.r.db.prepare("SELECT result_state FROM hub_answer_buttons").get()).toEqual({ result_state: "queued" });
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 2 });
  });

  it("concurrent first actions create one canonical asker record without losing either fresh check", async () => {
    const w = await world();
    expect((await Promise.all([w.ask(), w.ask()])).map(r => r.status)).toEqual([200, 200]);
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_group_resources WHERE json_extract(body,'$.kind')='asker'").get()).toEqual({ n: 1 });
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 2 });
  });
  it("a first unknown lookup creates no provenance or suspension and a later complete positive recovers", async () => {
    const w = await world(); w.facts.set(w.asker.objectId, "unknown");
    const version = w.r.store.read().revocationVersion;
    expect((await w.ask()).status).toBe(503);
    expect(w.resources.read({ kind: "asker", id: w.asker.objectId, revision: 1, owner: w.asker })).toBeNull();
    expect(w.r.store.read().revocationVersion).toBe(version); expect(w.refresh).not.toHaveBeenCalled();
    w.facts.set(w.asker.objectId, "allow"); expect((await w.ask()).status).toBe(200);
  });
  it.each(["pair_fleet", "publish_agents"] as const)("checks the separate %s manual-resource denial before using an existing grant", async capability => {
    const w = await world({ manual: true }); expect((await w.ask()).status).toBe(200);
    w.policy.replace({ ...w.policy.read(), denies: [{ person: w.owner, deny: [capability] }] }, w.r.admin, { requestId: randomUUID(), current: () => true });
    expect((await w.ask()).status).toBe(403);
    const kind = capability === "pair_fleet" ? "fleet" : "exposure", id = kind === "fleet" ? w.fleetId : w.exposure.id;
    expect(w.resources.read({ kind, id, revision: 1, owner: w.owner })).toMatchObject({ state: "suspended" });
  });
  it.each(["exposure", "fleet", "provider"] as const)("fences a captured permit when the %s binding changes during a group read", async changed => {
    const w = await world(); expect((await w.ask()).status).toBe(200);
    let release!: (value: PolicyGroupFacts) => void, entered!: () => void;
    const enteredPromise = new Promise<void>(r => { entered = r; });
    w.read.mockImplementationOnce(() => { entered(); return new Promise(r => { release = r; }); });
    const pending = w.core.groupExposure(w.exposure.id, w.asker, { requestId: randomUUID(), current: () => true });
    const rejected = expect(pending).rejects.toThrow(); await enteredPromise;
    if (changed === "exposure") w.r.db.prepare("UPDATE hub_exposures SET policy_digest=?").run("c".repeat(64));
    if (changed === "fleet") w.r.store.mutate({ at: 100_000, requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.replace", result: "completed" }, s => { s.fleets[0]!.credentialHash = "c".repeat(64); });
    if (changed === "provider") w.r.httpDeps.groups = { ...w.actions };
    release({ kind: "complete", person: w.asker, groups: [group], observedAt: 100_000 }); await rejected;
  });

  it("an old HTTP generation cannot commit a held action after replacement", async () => {
    const w = await world(); expect((await w.ask()).status).toBe(200);
    let release!: (value: PolicyGroupFacts) => void, entered!: () => void;
    const enteredPromise = new Promise<void>(r => { entered = r; });
    w.read.mockImplementationOnce(() => { entered(); return new Promise(r => { release = r; }); });
    const pending = w.ask(); await enteredPromise; await w.r.restartHttp();
    release({ kind: "complete", person: w.asker, groups: [group], observedAt: 100_000 });
    expect((await pending).status).toBe(503);
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 1 });
  });

  it("withholds room content when building its projection invalidates the permit", async () => {
    const w = await world(); expect((await w.ask()).status).toBe(200);
    const get = w.r.httpDeps.content.get.bind(w.r.httpDeps.content);
    vi.spyOn(w.r.httpDeps.content, "get").mockImplementation(ref => { const value = get(ref); w.actions.close(); return value; });
    const ctx = new HubSessions(w.core).context({ headers: { cookie: w.a.cookie } } as IncomingMessage);
    await expect(w.rooms.read(ctx, w.roomId, 0, "direct-projection")).rejects.toMatchObject({ code: "unavailable" });
  });
  it("a frame assembled after reentrant invalidation is withheld before transport hand-off", async () => {
    const w = await world(); w.r.setTransport(false); expect((await w.ask()).status).toBe(200); w.r.setTransport(true);
    const sign = w.r.httpDeps.issuer.sign.bind(w.r.httpDeps.issuer);
    vi.spyOn(w.r.httpDeps.issuer, "sign").mockImplementation(envelope => { const identity = sign(envelope); w.actions.close(); return identity; });
    expect(await w.rooms.flush(w.fleetId)).toBe(false); expect(w.r.sent).toEqual([]); expect(w.message().sent_epoch).toBe(0);
  });

});
