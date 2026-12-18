/** Shared owner grants: actual HTTP/session/SQLite with inert AD GUID facts. No account or live directory. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { ownerServiceFixture } from "./helpers/hub-owner-service-fixture.js";
import { person, s3bRig } from "./helpers/hub-s3b-rig.js";
import { HUB_ELIGIBILITY_STALE_MS } from "../src/hub/kept-age.js";
import { createHubGroupPolicyStore, groupPolicyMigration } from "../src/hub/group-policy/store.js";
import type { PersonKey } from "../src/hub/types.js";
import { createHubDirectoryAdmission } from "../src/hub/directory/admission.js";
import { projectGrantList, type HubGrantSubjectProof } from "../src/hub/grant-access.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubPolicyService, messageFacts, readMessage } from "../src/hub/policy.js";
import { buildHubGroupImpact } from "../src/hub/group-policy/admin-impact.js";
import { initialGroupPolicy } from "../src/hub/group-policy/model.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { buttonsDigest } from "../src/hub/buttons-model.js";
import { messageContentDigest, personKeyString } from "../src/hub/identity.js";
import { grantOf, grantApplies, exposureOf } from "../src/hub/catalog.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
const rigs: Rig[] = [];
afterEach(async () => { for (const r of rigs.splice(0)) await r.close(); vi.restoreAllMocks(); });
const held = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };

async function world() {
  let at = Date.now();
  // M-4147: only a Hub admin grants a whole AD group, so the owner here is the Hub's administrator.
  const ownerKey = person();
  const r = await s3bRig({ now: () => at, administrator: ownerKey }); rigs.push(r);
  const owner = r.addPerson("olivia", "olivia", ownerKey), recipient = r.addPerson("alex", "Alex Chen"), stranger = r.addPerson("outsider");
  const group = { realm: "corp", objectId: randomUUID() }, dn = "CN=Engineering,DC=example,DC=test";
  let memberships: readonly string[] | null = [group.objectId];
  Object.assign(r.directory, {
    groupPolicy: "ad-direct-guid",
    resolvePolicyGroup: vi.fn(async (input: string) => input === dn ? { ok: true, group: { key: group, dn } } : { ok: false, reason: "not-found" }),
    readPolicyGroups: vi.fn(async (key: PersonKey) => memberships === null ? { kind: "unknown" }
      : { kind: "complete", person: { ...key }, groups: key.objectId === recipient.objectId ? [...memberships] : [], observedAt: at }),
    searchPolicyGroups: vi.fn(async () => ({ ok: true, groups: [{ objectId: group.objectId, cn: "Engineering", dn }], truncated: false })),
    searchGrantPeople: vi.fn(async () => ({ ok: true, people: [{ person: recipient, login: "alex", displayName: "Alex Chen" }], truncated: false })),
    lookupForGrant: vi.fn(async (login: string) => login === "alex" ? { ok: true, person: { key: recipient, login, dn: "private", groups: [] } } : { ok: false, reason: "not-found" }),
  });
  groupPolicyMigration(r.hubId, "corp", "directory-v1").up(r.db);
  const policy = createHubGroupPolicyStore({ db: r.db, hubId: r.hubId, realm: "corp", generation: "directory-v1", directory: r.directory,
    audit: { appendInTransaction() {} } as never, current: () => true, now: () => at });
  (r.httpDeps as any).grantDirectory = { policy: () => policy, binding: () => ({ kind: "ready" }) };
  r.httpDeps.directoryReads = createHubDirectoryAdmission(() => r.httpDeps.current().serverEnabled());
  await r.restartHttp();
  const browser = await r.signIn("olivia"), other = await r.signIn("outsider"), asker = await r.signIn("alex");
  const exposureId = randomUUID(), link = r.link(randomUUID(), owner);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId: link.fleetId, owner,
    displayName: "Shared agent", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const ownerService = ownerServiceFixture(new HubCore(r.httpDeps, r.sql));
  const grant = (extra: Record<string, unknown> = {}, b = browser) => ownerService.grant(b, {
    exposureId, exposureRevision: 1, days: 90, subject: { kind: "group", group, dn }, ...extra,
  });
  const search = (kind: "person" | "group", b = browser, extra: Record<string, unknown> = {}) => ownerService.search(b, exposureId, { exposureRevision: 1, kind, q: "Al", ...extra });
  return { r, ownerService, owner, recipient, stranger, group, dn, browser, other, asker, exposureId, link, grant, search,
    // M-4150 B: the Hub keeps each person's AD group facts (up to 13 h) and reads them again in the background or at an
    // administrator's "Check with directory now". A membership change in these tests stands for the directory's change
    // reaching the Hub that way: the kept facts go, so the next check reads the directory.
    forgetGroups: () => { r.db.prepare("DELETE FROM hub_people_groups").run(); },
    setMembership: (value: readonly string[] | null) => { memberships = value; r.db.prepare("DELETE FROM hub_people_groups").run(); },
    /** The directory changes, and nothing has told the Hub yet. */
    directoryOnly: (value: readonly string[] | null) => { memberships = value; },
    advance: (ms: number) => { at += ms; }, now: () => at };
}

describe("M-3016 owner person/group grants", () => {
  it("previews the effective change, rechecks it on save, and keeps nested proof separate from a direct grant", async () => {
    const w = await world(), { r, group, dn, recipient, stranger } = w;
    let members = [recipient, stranger];
    Object.assign(r.directory, {
      roomGroupMembers: async (_key: PersonKey, nested: boolean) => ({ ok: true, group: { key: group, name: "Engineering" },
        people: (nested ? members : []).map(key => ({ key, login: key.objectId === recipient.objectId ? "Alex" : "Sam" })) }),
      readPolicyGroups: async (key: PersonKey, requested: string[] = []) => ({ kind: "complete", person: key, groups: [],
        nestedGroups: members.some(member => member.objectId === key.objectId) ? requested : [], observedAt: w.now() }),
    });
    const original = await w.grant(); expect(original.status).toBe(200);
    expect((await r.call(w.asker, "GET", "/hub/v1/exposures")).json.askable).toEqual([]);
    expect((await w.grant({ login: "alex", subject: { kind: "person", person: recipient } })).status).toBe(200);
    const input = { exposureId: w.exposureId, exposureRevision: 1, days: 90, subject: { kind: "group", group, dn, includeNested: true } };
    const preview = (body = input) => w.ownerService.preview(w.browser, body);
    const first = await preview();
    expect(first.status).toBe(200);
    expect((await w.ownerService.preview(w.other, input)).status).toBe(403);   // M-4147: not a Hub admin — refused before any exposure lookup
    expect((await w.grant(input)).status).toBe(409);
    expect(first.json.gained).toEqual([{ id: personKeyString(stranger), name: "Sam" }]);
    expect(first.json.lost).toEqual([]);
    members = [recipient];
    expect((await w.grant({ ...input, previewDigest: first.json.digest })).status).toBe(409);
    expect(r.db.prepare("SELECT state FROM hub_grants WHERE id=?").get(original.json.grant.id)).toEqual({ state: "active" });
    members = [stranger, recipient];
    const saved = await w.grant({ ...input, previewDigest: (await preview()).json.digest });
    expect(saved.json.grant.subject).toEqual({ kind: "group", group, includeNested: true });
    expect((await r.call(w.other, "GET", "/hub/v1/exposures")).json.askable[0].grant.id).toBe(saved.json.grant.id);
    members = [recipient]; w.forgetGroups();   // M-4150 B: the change reaches the Hub (refresh or admin check)
    expect((await r.call(w.other, "GET", "/hub/v1/exposures")).json.askable).toEqual([]);
    members = [stranger, recipient];
    const direct = { ...input, subject: { ...input.subject, includeNested: false } };
    expect((await w.grant(direct)).status).toBe(409);
    expect((await preview(direct)).json.lost).toEqual([{ id: personKeyString(stranger), name: "Sam" }]);
    r.directory.roomGroupMembers = async () => ({ ok: false, reason: "unknown" });
    expect((await preview()).status).toBe(503);
  });
  it("isolates grants to the same GUID in the same live membership proof", async () => {
    const w = await world(), direct = (await w.grant()).json.grant, nestedId = randomUUID();
    w.r.db.prepare(`INSERT INTO hub_grants(id,revision,owner,exposure_id,exposure_revision,approved_by,approved_at,subject,permissions,starts_at,expires_at,state,subject_kind,subject_label,include_nested)
      SELECT ?,revision,owner,exposure_id,exposure_revision,approved_by,approved_at,subject,permissions,starts_at,expires_at,state,subject_kind,subject_label,1 FROM hub_grants WHERE id=?`).run(nestedId, direct.id);
    const nested = grantOf(w.r.db.prepare("SELECT * FROM hub_grants WHERE id=?").get(nestedId) as Parameters<typeof grantOf>[0]);
    w.r.directory.readPolicyGroups = async (key, requested) => ({ kind: "complete", person: key, groups: [], nestedGroups: requested, observedAt: w.now() }); w.forgetGroups();
    const core = new HubCore(w.r.httpDeps, w.r.sql), ctx = { requestId: randomUUID(), current: () => true };
    const access = () => core.grantAccess([nestedId, direct.id], w.recipient, ctx);
    const proof = await access(); expect(proof.allows(direct, w.recipient)).toBe(false); expect(proof.allows(nested, w.recipient)).toBe(true);
    w.r.directory.readPolicyGroups = async key => ({ kind: "complete", person: key, groups: [w.group.objectId], observedAt: w.now() }); w.forgetGroups();
    await expect(access()).rejects.toMatchObject({ code: "unavailable" });
  });
  it("creates a GUID-bound group grant, without materializing its members as personal grants", async () => {
    const w = await world(), out = await w.grant();
    expect(out.status).toBe(200);
    expect(out.json.grant).toMatchObject({ owner: w.owner, approvedBy: w.owner, subject: { kind: "group", group: w.group },
      exposureId: w.exposureId, exposureRevision: 1, expiresAt: w.now() + 90 * 86_400_000 });
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_grants").get()).toEqual({ n: 1 });
  });
  it.each([
    ["CN=Owners,DC=example,DC=test", "Owners"],
    ["cn=Owners,DC=example,DC=test", "Owners"],
    [String.raw`CN=Ops\, East,DC=example,DC=test`, "Ops, East"],
    [String.raw`CN=Ops\+East+UID=42,DC=example,DC=test`, "Ops+East"],
    [String.raw`CN=R\C3\A9seau,DC=example,DC=test`, "Réseau"],
    ["CN=研究者,DC=example,DC=test", "研究者"],
    [String.raw`CN=\#Owners\=Core,DC=example,DC=test`, "#Owners=Core"],
    [String.raw`CN=Back\\Office,DC=example,DC=test`, String.raw`Back\Office`],
    [String.raw`CN=\ Owners\ ,DC=example,DC=test`, " Owners "],
    ["Owners", "Owners"],
    ["OU=Teams,CN=Parent,DC=example,DC=test", "OU=Teams,CN=Parent,DC=example,DC=test"],
    ["CN=#0C064F776E657273,DC=example,DC=test", "CN=#0C064F776E657273,DC=example,DC=test"],
    [String.raw`CN=Broken\q,DC=example,DC=test`, String.raw`CN=Broken\q,DC=example,DC=test`],
    [String.raw`CN=Broken\C3\28,DC=example,DC=test`, String.raw`CN=Broken\C3\28,DC=example,DC=test`],
    [String.raw`CN=Hidden\00,DC=example,DC=test`, String.raw`CN=Hidden\00,DC=example,DC=test`],
    ["CN=,DC=example,DC=test", "CN=,DC=example,DC=test"],
  ])("projects group label %s without rewriting its grant", async (label, name) => {
    const w = await world(), out = await w.grant(); expect(out.status).toBe(200);
    // Includes existing DN rows and legacy plain labels; this read must neither resolve nor rewrite them.
    w.r.db.prepare("UPDATE hub_grants SET subject_label=? WHERE id=?").run(label, out.json.grant.id);
    const before = w.r.db.prepare("SELECT * FROM hub_grants WHERE id=?").get(out.json.grant.id);
    vi.mocked(w.r.directory.resolvePolicyGroup!).mockClear();
    const view = await w.r.call(w.browser, "GET", "/hub/v1/exposures");
    expect(view.status).toBe(200);
    expect(view.json.mine[0].grants[0]).toMatchObject({ id: out.json.grant.id, revision: 1,
      subject: { kind: "group", group: w.group }, subjectLabel: label, subjectName: name, subjectLogin: "",
      startsAt: out.json.grant.startsAt, expiresAt: out.json.grant.expiresAt });
    expect(w.r.db.prepare("SELECT * FROM hub_grants WHERE id=?").get(out.json.grant.id)).toEqual(before);
    expect(w.r.directory.resolvePolicyGroup).not.toHaveBeenCalled();
  });
  it("keeps a person's display name intact even if it looks like a group DN", async () => {
    const w = await world();
    const out = await w.ownerService.grant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "alex", days: 7 });
    expect(out.status).toBe(200);
    const name = "CN=Alex,DC=Personal name";
    w.r.db.prepare("UPDATE hub_people SET display_name=? WHERE person=?").run(name, `${w.recipient.realm}/${w.recipient.objectId}`);
    const view = await w.r.call(w.browser, "GET", "/hub/v1/exposures");
    expect(view.status).toBe(200);
    expect(view.json.mine[0].grants[0]).toMatchObject({ subject: { kind: "person", person: w.recipient }, subjectName: name });
  });
  it("caps all new person grants at90d while a90d control still works", async () => {
    const w = await world();
    const make = (days: number) => w.ownerService.grant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "alex", days });
    expect((await make(91)).status).toBe(400);
    expect((await make(90)).status).toBe(200);
  });
  it("preserves the recorded expiry of an existing longer personal grant", async () => {
    const w = await world(), out = await w.ownerService.grant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "alex", days: 7 });
    expect(out.status).toBe(200);
    const expiry = w.now() + 365 * 86_400_000;
    w.r.db.prepare("UPDATE hub_grants SET expires_at=? WHERE id=?").run(expiry, out.json.grant.id);
    const view = await w.r.call(w.browser, "GET", "/hub/v1/exposures");
    expect(view.status).toBe(200); expect(view.json.mine[0].grants[0].expiresAt).toBe(expiry);
  });
  it.each(["person", "group"] as const)("offers bounded %s suggestions only for the exact owner and exposure revision", async kind => {
    const w = await world(), out = await w.search(kind);
    expect(out.status).toBe(200); expect(out.json.ok).toBe(true);
    expect(kind === "person" ? out.json.people[0].person : out.json.groups[0].objectId).toEqual(kind === "person" ? w.recipient : w.group.objectId);
    expect((await w.search(kind, w.other)).status).toBe(404);
    expect((await w.search(kind, w.browser, { exposureRevision: 2 })).status).toBe(409);
  });
  it("selection binds the selected person key instead of silently retargeting a reused login", async () => {
    const w = await world();
    const out = await w.ownerService.grant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "alex", days: 7,
      subject: { kind: "person", person: { ...w.recipient, objectId: randomUUID() } } });
    expect(out.status).toBe(409); expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_grants").get()).toEqual({ n: 0 });
  });
  it("checks live direct membership for catalog, opening, history and questions without revoking the shared group grant", async () => {
    const w = await world(), grant = await w.grant(); expect(grant.status).toBe(200);
    const view = () => w.r.call(w.asker, "GET", "/hub/v1/exposures");
    expect((await view()).json.askable.map((x: any) => x.grant.id)).toEqual([grant.json.grant.id]);
    const room = await w.r.call(w.asker, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId: grant.json.grant.id }); expect(room.status).toBe(200);
    w.setMembership([]);
    expect((await view()).json.askable).toEqual([]);
    expect((await w.r.call(w.asker, "GET", `/hub/v1/rooms/${room.json.room.id}/messages`)).status).toBe(403);
    expect((await w.r.call(w.asker, "POST", `/hub/v1/rooms/${room.json.room.id}/messages`, { idempotencyKey: randomUUID(), text: "must not send" })).status).toBe(403);
    expect(w.r.db.prepare("SELECT state FROM hub_grants WHERE id=?").get(grant.json.grant.id)).toEqual({ state: "active" });
    w.setMembership([w.group.objectId]);
    expect((await w.r.call(w.asker, "GET", `/hub/v1/rooms/${room.json.room.id}/messages`)).status).toBe(200);
  });
  it("unknown membership is unavailable, never removal or an empty authoritative allow list", async () => {
    const w = await world(), grant = await w.grant(); expect(grant.status).toBe(200); w.setMembership(null);
    const out = await w.r.call(w.asker, "GET", "/hub/v1/exposures");
    expect(out.status).toBe(503); expect(out.json.code).toBe("unavailable");
    expect(w.r.db.prepare("SELECT state,revision FROM hub_grants WHERE id=?").get(grant.json.grant.id)).toEqual({ state: "active", revision: 1 });
  });
  it.each(["session", "owner", "revision", "group"] as const)("fences a held group resolve after %s changes", async change => {
    const w = await world(), entered = held<void>(), gate = held<any>();
    w.r.directory.resolvePolicyGroup = async () => { entered.resolve(); return gate.promise; };
    const pending = w.grant(); await entered.promise;
    if (change === "session") await w.r.call(w.browser, "DELETE", "/hub/v1/session");
    else if (change === "owner") w.r.db.prepare("UPDATE hub_exposures SET owner=? WHERE id=?").run(`${w.stranger.realm}/${w.stranger.objectId}`, w.exposureId);
    else if (change === "revision") w.r.db.prepare("UPDATE hub_exposures SET revision=2 WHERE id=?").run(w.exposureId);
    gate.resolve({ ok: true, group: { key: change === "group" ? { ...w.group, objectId: randomUUID() } : w.group, dn: w.dn } });
    expect((await pending).status).toBe(change === "session" ? 401 : change === "owner" ? 404 : 409);
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_grants").get()).toEqual({ n: 0 });
  });
  it("accepted durable phases survive browser sign-out, but use a fresh bounded grant proof", async () => {
    const w = await world(), grant = await w.grant(); expect(grant.status).toBe(200);
    const room = await w.r.call(w.asker, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId: grant.json.grant.id });
    const question = await w.r.call(w.asker, "POST", `/hub/v1/rooms/${room.json.room.id}/messages`, { idempotencyKey: randomUUID(), text: "recorded fixture" }); expect(question.status).toBe(200);
    await w.r.call(w.asker, "DELETE", "/hub/v1/session");
    const core = new HubCore(w.r.httpDeps, w.r.sql), policy = new HubPolicyService(core), msg = readMessage(w.r.db, question.json.receipt.messageId)!;
    const proof = await policy.operation(msg, w.link); proof.assertCurrent();
    w.advance(5_000); expect(() => proof.assertCurrent()).toThrow();
    const fresh = await policy.operation(msg, w.link); fresh.assertCurrent();
    w.setMembership([]); await expect(policy.operation(msg, w.link)).rejects.toThrow();
  });
  it.each(["person", "group"].flatMap(kind => ["within-window", "expired", "rollback"].map(clock => ({ kind, clock }))))(
    "permanently retires a $kind action proof after $clock clock regression, while a fresh proof works", async ({ kind, clock }) => {
      const w = await world(), out = kind === "group" ? await w.grant()
        : await w.ownerService.grant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "alex", days: 7 });
      expect(out.status).toBe(200);
      const core = new HubCore(w.r.httpDeps, w.r.sql), context = { requestId: randomUUID(), current: () => true };
      const grant = grantOf(w.r.db.prepare("SELECT * FROM hub_grants WHERE id=?").get(out.json.grant.id) as never);
      const proof = await core.grantAccess([grant.id], w.recipient, context);
      expect(proof.allows(grant, w.recipient)).toBe(true);
      if (clock === "within-window") {
        w.advance(3_000); proof.assertCurrent(); w.advance(-2_000);
      } else if (clock === "expired") {
        w.advance(5_000); expect(() => proof.assertCurrent()).toThrow();
        // Expiry retires the action permit, not its separate data-only selection fence.
        expect(() => proof.assertSelectionCurrent()).not.toThrow(); w.advance(-4_999);
      } else { w.advance(-1); expect(() => proof.assertCurrent()).toThrow(); w.advance(2); }
      expect(() => proof.assertCurrent()).toThrow();
      w.advance(3_000); expect(() => proof.allows(grant, w.recipient)).toThrow();
      expect(() => proof.assertSelectionCurrent()).toThrow();
      const reads = vi.mocked(w.r.directory.readPolicyGroups!).mock.calls.length;
      const fresh = await core.grantAccess([grant.id], w.recipient, context);
      expect(fresh.allows(grant, w.recipient)).toBe(true); fresh.assertCurrent();
      // M-4150 B: the fresh proof reads the asker's kept group facts, not the directory.
      expect(vi.mocked(w.r.directory.readPolicyGroups!).mock.calls.length).toBe(reads);
    });
  it("a group owner grant never bypasses the Hub's operational ask gate", async () => {
    const w = await world(), grant = await w.grant(); expect(grant.status).toBe(200);
    w.r.httpDeps.groups = { asker: async () => { throw new HubProtocolError("denied"); }, check: async () => ({ source: "legacy", assertCurrent() {} }) } as never;
    const out = await w.r.call(w.asker, "GET", "/hub/v1/exposures"); expect(out.status).toBe(200); expect(out.json.askable).toEqual([]);
    expect((await w.r.call(w.asker, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId: grant.json.grant.id })).status).toBe(403);
  });
  it.each([true, false])("impact evaluates known-person group grants with fresh facts; complete=%s", async complete => {
    const w = await world(), before = initialGroupPolicy("corp", "directory-v1");
    const out = buildHubGroupImpact({ before, next: { ...before, state: "enabled", denies: [{ person: w.recipient, deny: ["ask_agents"] }] }, administrator: w.r.admin,
      people: [{ key: w.recipient, name: "Alex", login: "alex", hasAskGrant: false, askGroups: [w.group] }], resources: [],
      facts: new Map([[`${w.recipient.realm}/${w.recipient.objectId}`, complete
        ? { kind: "complete" as const, person: w.recipient, groups: [w.group.objectId], observedAt: w.now() } : { kind: "unknown" as const }]]) });
    const id = `${w.recipient.realm}/${w.recipient.objectId}`;
    if (complete) expect(out.impact.losingActions.find(p => p.personId === id)?.capabilities).toContain("ask_agents");
    else { expect(out.impact.losingActions.some(p => p.personId === id)).toBe(false); expect(out.impact.held.find(p => p.personId === id)?.capabilities).toContain("ask_agents"); }
  });
  it("uses each owner's selected mode in the administrative impact preview", async () => {
    const w = await world(), before = initialGroupPolicy("corp", "directory-v1"), id = personKeyString(w.recipient);
    const impact = (includeNested: boolean, nestedGroups?: readonly string[]) => buildHubGroupImpact({
      before, next: { ...before, state: "enabled", denies: [{ person: w.recipient, deny: ["ask_agents"] }] }, administrator: w.r.admin,
      people: [{ key: w.recipient, name: "Alex", login: "alex", hasAskGrant: false, askGroups: [{ ...w.group, includeNested }] }], resources: [],
      facts: new Map([[id, { kind: "complete", person: w.recipient, groups: [], nestedGroups, observedAt: w.now() }]]),
    }).impact;
    expect(impact(true, [w.group.objectId]).losingActions.find(p => p.personId === id)?.capabilities).toContain("ask_agents");
    expect(impact(false, [w.group.objectId]).losingActions.some(p => p.personId === id)).toBe(false);
    expect(impact(true).held.find(p => p.personId === id)?.capabilities).toContain("ask_agents");
  });
  it("shows one askable agent for overlapping grants, retaining its still-authorized conversation", async () => {
    const w = await world(), first = await w.grant(); expect(first.status).toBe(200);
    const room = await w.r.call(w.asker, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId: first.json.grant.id }); expect(room.status).toBe(200);
    const personal = await w.ownerService.grant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "alex", days: 90 }); expect(personal.status).toBe(200);
    expect((await w.r.call(w.asker, "GET", "/hub/v1/exposures")).json.askable.map((x: any) => x.grant.id)).toEqual([first.json.grant.id]);
    w.setMembership([]);
    expect((await w.r.call(w.asker, "GET", "/hub/v1/exposures")).json.askable.map((x: any) => x.grant.id)).toEqual([personal.json.grant.id]);
    expect((await w.r.call(w.asker, "GET", `/hub/v1/rooms/${room.json.room.id}/messages`)).status).toBe(403);
  });
  it.each(["asker", "stale", "future"])("rejects %s membership observations without changing grants", async mode => {
    const w = await world(), g = await w.grant(); expect(g.status).toBe(200);
    w.r.directory.readPolicyGroups = async () => ({ kind: "complete", person: mode === "asker" ? w.owner : w.recipient,
      // M-4150 B: "stale" is now older than the 13-hour bound a kept answer may have (it was: before this read started).
      groups: [w.group.objectId], observedAt: w.now() + (mode === "stale" ? -HUB_ELIGIBILITY_STALE_MS - 1 : mode === "future" ? 1 : 0) });
    w.forgetGroups();
    const out = await w.r.call(w.asker, "GET", "/hub/v1/exposures"); expect(out.status).toBe(503);
    expect(w.r.db.prepare("SELECT state,revision FROM hub_grants WHERE id=?").get(g.json.grant.id)).toEqual({ state: "active", revision: 1 });
  });
  it("bounds feedback per real session and rejects malformed/CSRF/frozen reads before directory work", async () => {
    const w = await world(), lookup = vi.mocked(w.r.directory.searchGrantPeople!);
    for (const q of ["a", "a".repeat(65), " a", "a\u0000b"]) expect((await w.search("person", w.browser, { q })).status).toBe(400);
    expect((await w.r.call(w.browser,"POST",`/hub/v1/exposures/${w.exposureId}/grant-subjects/search`,{exposureRevision:1,kind:"person",q:"Al"},{"X-AgEnD-Hub-CSRF":"wrong"})).status).toBe(403);   // M-4225: the browser route is back
    expect(lookup).not.toHaveBeenCalled();
    for (let i=0;i<30;i++) expect((await w.search("person")).json.ok).toBe(true);
    const limited = await w.search("person"); expect(limited.status).toBe(429); expect(limited.json).toEqual({ ok:false, reason:"limited" }); expect(lookup).toHaveBeenCalledTimes(30);
    w.advance(60_000); expect((await w.search("person")).json.ok).toBe(true);
    w.r.db.prepare("UPDATE hub_exposures SET state='frozen' WHERE id=?").run(w.exposureId);
    expect((await w.search("person")).status).toBe(403); expect(lookup).toHaveBeenCalledTimes(31);
  });
  it.each(["session", "owner", "revision", "method"])("does not disclose a held search after %s changes", async mode => {
    const w = await world(), entered = held<void>(), gate = held<any>();
    w.r.directory.searchGrantPeople = async () => { entered.resolve(); return gate.promise; };
    const pending = w.search("person"); await entered.promise;
    try {
      if (mode === "session") await w.r.call(w.browser,"DELETE","/hub/v1/session");
      else if (mode === "owner") w.r.db.prepare("UPDATE hub_exposures SET owner=? WHERE id=?").run(`${w.stranger.realm}/${w.stranger.objectId}`,w.exposureId);
      else if (mode === "revision") w.r.db.prepare("UPDATE hub_exposures SET revision=2 WHERE id=?").run(w.exposureId);
      else w.r.directory.searchGrantPeople = async () => ({ok:true,people:[],truncated:false});
    } finally { gate.resolve({ok:true,people:[{person:w.recipient,login:"alex",displayName:"Alex Chen"}],truncated:false}); }
    const out = await pending; expect(out.status).not.toBe(200); expect(out.text).not.toContain("Alex Chen");
  });
  it("the owner suggestion route shares the four-physical-read pool, without opening a fifth operation", async () => {
    const w = await world(), gate = held<void>(); let entered = 0;
    w.r.directory.searchGrantPeople = async () => { entered++; await gate.promise; return {ok:true,people:[],truncated:false}; };
    const running = Array.from({length:4},()=>w.search("person"));
    let fifth: ReturnType<typeof w.search> | undefined;
    try {
      await vi.waitFor(()=>expect(entered).toBe(4)); fifth=w.search("person");
      const out = await Promise.race([fifth,new Promise<null>(r=>setTimeout(()=>r(null),100))]);
      expect(out?.status).toBe(429); expect(entered).toBe(4);
    } finally { gate.resolve(); await Promise.all([...running,...(fifth?[fifth]:[])]); }
  });

  it("fences the whole list before returning and never lends a projection to a later turn", async () => {
    const w = await world(), out = await w.grant();
    const core = new HubCore(w.r.httpDeps, w.r.sql);
    const grant = grantOf(w.r.db.prepare("SELECT * FROM hub_grants WHERE id=?").get(out.json.grant.id) as never);
    const proof = await core.grantAccess([grant.id], w.recipient, { requestId: randomUUID(), current: () => true });
    let leaked!: HubGrantSubjectProof;
    expect(projectGrantList(proof, p => { leaked = p; return p.allows(grant, w.recipient); })).toBe(true);
    expect(() => leaked.allows(grant, w.recipient)).toThrow();
    expect(() => projectGrantList(proof, async () => true)).toThrow();
    expect(() => projectGrantList(proof, p => {
      expect(p.allows(grant, w.recipient)).toBe(true);
      w.r.db.prepare("UPDATE hub_grants SET revision=revision+1 WHERE id=?").run(grant.id);
    })).toThrow();
  });

  it("group identity alone is no permit, and an operation proof binds rows, time, caller and message", async () => {
    const w=await world(), out=await w.grant(); expect(out.status).toBe(200);
    const core=new HubCore(w.r.httpDeps,w.r.sql), grant=grantOf(w.r.db.prepare("SELECT * FROM hub_grants WHERE id=?").get(out.json.grant.id) as never), exposure=exposureOf(w.r.db.prepare("SELECT * FROM hub_exposures WHERE id=?").get(w.exposureId) as never);
    expect(grantApplies(grant,exposure,w.recipient,w.now())).toBe(false);
    let current=true; const context={requestId:randomUUID(),current:()=>current};
    const proof=await core.grantAccess([grant.id],w.recipient,context);
    expect(proof.allows(grant,w.stranger)).toBe(false); expect(proof.allows(grant,w.recipient)).toBe(true);
    current=false; expect(()=>proof.assertCurrent()).toThrow(); current=true;
    w.advance(-1); expect(()=>proof.assertCurrent()).toThrow(); w.advance(1);
    w.r.db.prepare("UPDATE hub_grants SET revision=revision+1 WHERE id=?").run(grant.id); expect(()=>proof.assertCurrent()).toThrow();
  });
  it("durable proof refuses an altered asker or a replaced member link", async () => {
    const w=await world(), g=await w.grant(); expect(g.status).toBe(200);
    const room=await w.r.call(w.asker,"POST","/hub/v1/rooms",{exposureId:w.exposureId,grantId:g.json.grant.id});
    const sent=await w.r.call(w.asker,"POST",`/hub/v1/rooms/${room.json.room.id}/messages`,{idempotencyKey:randomUUID(),text:"persisted actor"}); expect(sent.status).toBe(200);
    const policy=new HubPolicyService(new HubCore(w.r.httpDeps,w.r.sql)), msg=readMessage(w.r.db,sent.json.receipt.messageId)!;
    await expect(policy.operation({...msg,asker:`${w.owner.realm}/${w.owner.objectId}`},w.link)).rejects.toThrow();
    const proof=await policy.operation(msg,w.link); w.link.alive=false; expect(()=>proof.assertCurrent()).toThrow();
  });

  it("without a chat, an overlapping grant uses the longer valid window", async () => {
    const w=await world(), group=await w.grant({days:7});expect(group.status).toBe(200);
    const personal=await w.ownerService.grant(w.browser, {exposureId:w.exposureId,exposureRevision:1,login:"alex",days:90});expect(personal.status).toBe(200);
    expect((await w.r.call(w.asker,"GET","/hub/v1/exposures")).json.askable.map((x:any)=>x.grant.id)).toEqual([personal.json.grant.id]);
  });

  it.each([false,true])("group grants flow through answer release and button/poll continuation; poll=%s", async poll => {
    const w=await world(), g=await w.grant();expect(g.status).toBe(200);(w.link.features as Set<string>).add("buttons-v1");
    const opened=await w.r.call(w.asker,"POST","/hub/v1/rooms",{exposureId:w.exposureId,grantId:g.json.grant.id}), roomId=opened.json.room.id;
    const sent=await w.r.call(w.asker,"POST",`/hub/v1/rooms/${roomId}/messages`,{idempotencyKey:randomUUID(),text:"group-owned continuation"});expect(sent.status).toBe(200);
    const messageId=sent.json.receipt.messageId,buttons={id:randomUUID().replaceAll("-",""),labels:["Yes","No"],...(poll?{poll:{seconds:10,multi:false,reveal:"close" as const,showVoters:true,question:"Pick"}}:{})};
    const text="Choose",answerId=randomUUID(),contentDigest=messageContentDigest("answer",text,{buttonsDigest:buttonsDigest(buttons)});
    const auth=await w.r.http.receive(w.r.frame("authorize.request",{messageId,operationId:randomUUID(),exposureRevision:1,phase:"release-answer",answer:{answerId,contentDigest}},w.link) as never,w.link) as any;
    expect(auth.payload.ok).toBe(true);
    await w.r.http.receive(w.r.frame("answer",{messageId,answerId,text,contentDigest,buttons,releaseLease:auth.payload.lease},w.link) as never,w.link);
    w.setMembership([]); const click=()=>w.r.call(w.asker,"POST",`/hub/v1/rooms/${roomId}/buttons`,{setId:buttons.id,idempotencyKey:randomUUID(),...(poll?{options:[0]}:{index:0})});
    expect((await click()).status).toBe(403);expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages WHERE room_id=?").get(roomId)).toEqual({n:1});
    w.setMembership([w.group.objectId]);expect((await click()).status).toBe(200);expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_messages WHERE room_id=?").get(roomId)).toEqual({n:2});
  });
  it("group grants retain quota only in their currently authorized room projections", async () => {
    const w=await world(), g=await w.grant();expect(g.status).toBe(200);for(const f of ["welcome-caps-v1","quota-band-v1"])(w.link.features as Set<string>).add(f);
    await w.r.http.receive(w.r.frame("exposure.quota",{exposureId:w.exposureId,quota:{band:"near_limit"}},w.link) as never,w.link);
    const opened=await w.r.call(w.asker,"POST","/hub/v1/rooms",{exposureId:w.exposureId,grantId:g.json.grant.id});expect(opened.status).toBe(200);expect(opened.json.room.quota).toEqual({band:"near_limit"});
    expect((await w.r.call(w.asker,"GET","/hub/v1/rooms")).json.rooms[0].quota).toEqual({band:"near_limit"});
    w.setMembership([]);const held=await w.r.call(w.asker,"GET","/hub/v1/rooms");expect(held.status).toBe(200);expect(held.json.rooms[0]).not.toHaveProperty("quota");expect(held.json.rooms[0].state).toBe("held");
  });

  it.each([false,true])("catalog refreshes an aged subject observation after slow operational reads; memberLeft=%s", async left => {
    const w=await world(), grant=await w.grant();expect(grant.status).toBe(200);
    // Inert operational-policy boundary; production grant reads, HTTP/session, DB and membership remain real.
    vi.spyOn(HubCore.prototype,"groupExposure").mockImplementation(async()=>{w.advance(6_000);if(left)w.setMembership([]);return {assertCurrent(){}};});
    const out=await w.r.call(w.asker,"GET","/hub/v1/exposures");expect(out.status).toBe(200);
    expect(out.json.askable.map((x:any)=>x.grant.id)).toEqual(left?[]:[grant.json.grant.id]);
    // M-4150 B: the refreshed proof reads the kept facts (one directory read in all); a membership change that has reached
    // the Hub (memberLeft: the kept facts went) is read once more.
    expect(vi.mocked(w.r.directory.readPolicyGroups!)).toHaveBeenCalledTimes(left ? 2 : 1);
  });
  it("room-list subject proof is acquired after slow operational reads", async()=>{
    const w=await world(), g=await w.grant();expect(g.status).toBe(200);
    const room=await w.r.call(w.asker,"POST","/hub/v1/rooms",{exposureId:w.exposureId,grantId:g.json.grant.id});expect(room.status).toBe(200);
    vi.spyOn(HubCore.prototype,"groupExposure").mockImplementation(async()=>{w.advance(6_000);return {assertCurrent(){}};});
    const out=await w.r.call(w.asker,"GET","/hub/v1/rooms");expect(out.status).toBe(200);expect(out.json.rooms[0].state).toBe("active");
  });

  it("an aged catalog selection cannot revive under a replacement directory method", async()=>{
    const w=await world(), g=await w.grant();expect(g.status).toBe(200);const read=w.r.directory.readPolicyGroups!;
    vi.spyOn(HubCore.prototype,"groupExposure").mockImplementation(async()=>{w.advance(6_000);w.r.directory.readPolicyGroups=key=>read(key);return {assertCurrent(){}};});
    const out=await w.r.call(w.asker,"GET","/hub/v1/exposures");expect(out.status).toBe(503);expect(w.r.db.prepare("SELECT state FROM hub_grants WHERE id=?").get(g.json.grant.id)).toEqual({state:"active"});
  });

});

it.each([false, true])("M-3915 direct message SSE refuses removed or unknown group membership: unknown=%s", async unknown => {
  const w = await world(), granted = await w.grant(); expect(granted.status).toBe(200);
  const opened = await w.r.call(w.asker, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId: granted.json.grant.id }); expect(opened.status).toBe(200);
  const text = "protected group-granted direct event", asked = await w.r.call(w.asker, "POST", `/hub/v1/rooms/${opened.json.room.id}/messages`, { text, idempotencyKey: randomUUID() }); expect(asked.status).toBe(200);
  const stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 3000);
  try {
    const response = await fetch(`${w.r.base}/hub/v1/rooms/events`, { headers: { Cookie: w.asker.cookie }, signal: stop.signal }); expect(response.status).toBe(200);
    const reader = response.body!.getReader(); expect((await reader.read()).done).toBe(false);
    w.setMembership(unknown ? null : []);
    await w.r.http.receive(w.r.frame("receipt", { messageId: asked.json.id, contentDigest: messageContentDigest("question", text), stage: "delivered", sequence: 1, at: w.now() }, w.link) as never, w.link);
    let output = "", ended = false;
    while (true) { const chunk = await reader.read(); if (chunk.done) { ended = true; break; } output += new TextDecoder().decode(chunk.value); }
    expect(ended).toBe(true); expect(output).not.toContain(text); expect(output).not.toMatch(/event: message\.(?:added|updated)/);
  } finally { clearTimeout(deadline); stop.abort(); }
});

it("M-4150 B: a group-granted asker's AD facts are read once, then kept — catalog, opening, history, questions and SSE; an admin's check reads them again", async () => {
  const w = await world(), granted = await w.grant(); expect(granted.status).toBe(200);
  const reads = vi.mocked(w.r.directory.readPolicyGroups!), mine = () => reads.mock.calls.filter(c => c[0].objectId === w.recipient.objectId).length;
  const view = () => w.r.call(w.asker, "GET", "/hub/v1/exposures"), before = mine();
  expect((await view()).json.askable).toHaveLength(1);
  const once = mine(); expect(once - before).toBe(1);
  for (let i = 0; i < 2; i++) expect((await view()).json.askable).toHaveLength(1);
  const opened = await w.r.call(w.asker, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId: granted.json.grant.id }); expect(opened.status).toBe(200);
  const roomId = opened.json.room.id as string;
  for (let i = 0; i < 2; i++) expect((await w.r.call(w.asker, "GET", `/hub/v1/rooms/${roomId}/messages`)).status).toBe(200);
  const text = "kept-facts question", asked = await w.r.call(w.asker, "POST", `/hub/v1/rooms/${roomId}/messages`, { text, idempotencyKey: randomUUID() }); expect(asked.status).toBe(200);
  const stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 3000);
  try {
    const response = await fetch(`${w.r.base}/hub/v1/rooms/events`, { headers: { Cookie: w.asker.cookie }, signal: stop.signal }); expect(response.status).toBe(200);
    const reader = response.body!.getReader(); let output = "";
    await w.r.http.receive(w.r.frame("receipt", { messageId: asked.json.id, contentDigest: messageContentDigest("question", text), stage: "delivered", sequence: 1, at: w.now() }, w.link) as never, w.link);
    while (!output.includes(text)) { const chunk = await reader.read(); if (chunk.done) break; output += new TextDecoder().decode(chunk.value); }
    expect(output).toContain(text);
  } finally { clearTimeout(deadline); stop.abort(); }
  expect(mine()).toBe(once);                                                        // nothing after the first view
  // Removed from the group in the directory: the kept facts stand until the Hub reads them again. An administrator's
  // "Check with directory now" drops and re-reads them (one read), and the change applies at once.
  w.directoryOnly([]);
  expect((await view()).json.askable).toHaveLength(1);
  const checked = await w.r.call(w.browser, "POST", "/hub/v1/admin/people/check", { person: personKeyString(w.recipient) });
  expect([checked.status, checked.json.eligible]).toEqual([200, true]);
  expect(mine()).toBe(once + 1);
  expect((await view()).json.askable).toEqual([]);
  expect(mine()).toBe(once + 1);
});

it("reuses the asker's closed direct room only when they open with a current group grant", async () => {
  const w = await world();
  const initial = await w.ownerService.grant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, days: 7, login: "alex" });
  const open = (who: typeof w.asker, grantId: string) => w.r.call(who, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId });
  const room = (await open(w.asker, initial.json.grant.id)).json.room.id;
  const key = randomUUID();
  const ask = (idempotencyKey: string) => w.r.call(w.asker, "POST", `/hub/v1/rooms/${room}/messages`, { idempotencyKey, text: "Hello" });
  expect((await ask(key)).status).toBe(200);
  expect((await w.ownerService.revoke(w.browser, initial.json.grant.id, 1)).status).toBe(200);
  const fresh = (await w.grant()).json.grant.id;
  expect((await open(w.other, fresh)).status).not.toBe(200);
  expect(w.r.db.prepare("SELECT state FROM hub_rooms WHERE id=?").get(room)).toEqual({ state: "closed" });
  expect((await open(w.asker, fresh)).json.room).toMatchObject({ id: room, grantId: fresh, state: "active" });
  expect((await ask(key)).status).toBe(409);
  expect((await ask(randomUUID())).status).toBe(200);
  const markerCount = () => w.r.db.prepare("SELECT COUNT(*) n FROM hub_direct_reopens WHERE room_id=?").get(room);
  expect(markerCount()).toEqual({n:1});
  expect((await open(w.asker, fresh)).json.room.id).toBe(room);
  expect(markerCount()).toEqual({n:1});
  const renewed = (await w.grant()).json.grant.id;
  expect((await open(w.other, renewed)).status).not.toBe(200);
  expect((await open(w.asker, renewed)).json.room).toMatchObject({ id: room, grantId: renewed, state: "active" });
});

describe("M-4077 direct chat grant and owner bindings", () => {
  async function personalChat() {
    const w = await world();
    const allowPerson = () => w.ownerService.grant(w.browser, {
      exposureId: w.exposureId, exposureRevision: 1, login: "alex", days: 7,
    });
    const open = (grantId: string) => w.r.call(w.asker, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId });
    const grant = (await allowPerson()).json.grant;
    const room = (await open(grant.id)).json.room.id;
    const question = await w.r.call(w.asker, "POST", `/hub/v1/rooms/${room}/messages`, { text: "Question", idempotencyKey: randomUUID() });
    expect(question.status).toBe(200);
    const message = readMessage(w.r.db, question.json.id)!;
    return { ...w, room, message, personalGrant: grant.id, open, allowPerson };
  }

  it("refuses message facts when only the active room's grant has changed", async () => {
    const w = await personalChat();
    const group = (await w.grant()).json.grant.id;
    expect(messageFacts(w.r.db, w.message, w.now()).ok).toBe(true);
    w.r.db.prepare("UPDATE hub_rooms SET grant_id=? WHERE id=?").run(group, w.room);
    expect(messageFacts(w.r.db, w.message, w.now())).toEqual({ ok: false, reason: "revoked" });
  });

  it("rechecks the room grant when committing a direct post after directory lookup", async () => {
    const w = await personalChat();
    const group = (await w.grant()).json.grant.id;
    const link = w.r.link(w.link.fleetId, w.owner, 1, ["direct-posts-v1", "welcome-caps-v1", "room-ask-v1", "room-post-v1"]);
    w.r.forgetEligibility("olivia"); w.r.forgetEligibility("alex");   // M-4143: no kept answer, so the post reads the directory
    const check = w.r.directory.checkEligibility.bind(w.r.directory);
    vi.spyOn(w.r.directory, "checkEligibility").mockImplementationOnce(async person => {
      // Both grants remain valid. Only the room binding changes while the post waits.
      w.r.db.prepare("UPDATE hub_rooms SET grant_id=? WHERE id=?").run(group, w.room);
      return check(person);
    });
    const result = await w.r.http.receive(w.r.frame("room.post", {
      room: w.room, exposureId: w.exposureId, direct: true, text: "Follow-up", idempotencyKey: randomUUID(),
    }, link) as never, link);
    expect(result).toMatchObject({ payload: { ok: false, code: "revoked" } });
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_direct_posts").get()).toEqual({ n: 0 });
  });

  it.each(["person", "group"])("keeps a different original owner's chat closed on a fresh %s grant", async kind => {
    const w = await personalChat();
    expect((await w.ownerService.revoke(w.browser, w.personalGrant, 1)).status).toBe(200);
    w.r.db.prepare("UPDATE hub_rooms SET owner_at_creation=? WHERE id=?").run(personKeyString(w.stranger), w.room);
    const fresh = (await (kind === "person" ? w.allowPerson() : w.grant())).json.grant;
    const opened = await w.open(fresh.id);
    expect(opened.status).toBe(200);
    expect(opened.json.room.id).not.toBe(w.room);
    expect(w.r.db.prepare("SELECT state,grant_id FROM hub_rooms WHERE id=?").get(w.room))
      .toEqual({ state: "closed", grant_id: w.personalGrant });
    expect(w.r.db.prepare("SELECT COUNT(*) n FROM hub_direct_reopens WHERE room_id=?").get(w.room)).toEqual({ n: 0 });
  });
});
