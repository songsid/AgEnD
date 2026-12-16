/** Actual SQL/audit, session contexts and shared directory admission; synthetic directory and resource effects only. */
import Database from "better-sqlite3";
import {mergeRoleAllowedList,projectRoleAllowedList} from "../src/hub/roles/allowed-list.js";
import {personKeyString} from "../src/hub/identity.js";
import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { createHubUnitOfWork, hubTxDatabase } from "../src/hub/db.js";
import { HUB_HTTP_MIGRATIONS } from "../src/hub/http/compose.js";
import { HubPairingService } from "../src/hub/pairing.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions, hubCookieName } from "../src/hub/sessions.js";
import { HubTransportStore, HUB_TRANSPORT_MIGRATION } from "../src/hub/store.js";
import { createHubGroupPolicyStore, groupPolicyMigration } from "../src/hub/group-policy/store.js";
import { builtinRoles, BUILTIN_ROLE_IDS, type HubRolePolicy, type HubRoleAssignment } from "../src/hub/roles/model.js";
import { createHubRoleWriter, HUB_ROLE_WRITER_MIGRATION, type RoleWriteEffects } from "../src/hub/roles/writer.js";
import type { GroupImpact } from "../src/hub/group-policy/admin-dto.js";
import { createHubRoleResourceEffects } from "../src/hub/roles/resource-effects.js";
import { HUB_GROUP_RESOURCES_MIGRATION } from "../src/hub/group-policy/resources.js";
import type { HubDirectory } from "../src/hub/directory/types.js";
import type { PolicyGroupFacts } from "../src/hub/directory/groups.js";
import type { HubRequestContext, PersonKey } from "../src/hub/types.js";
const dbs: Database.Database[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); vi.restoreAllMocks(); });
function gate<T>() { let resolve!: (x: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
const copy = <T>(p: T): T => structuredClone(p);
const key = (): PersonKey => ({ realm: "corp", objectId: randomUUID() });
const a = (id: string, subject: PersonKey, roleId: string = BUILTIN_ROLE_IDS.member): HubRoleAssignment => ({ id, roleId, subject: { kind: "person", person: subject }, scope: { kind: "hub" }, maxFleets: null, startsAt: 0, expiresAt: null, assignedBy: subject, assignedAt: 0 });
async function fixture() {
  const db = new Database(":memory:"); dbs.push(db); db.pragma("foreign_keys=ON");
  for (const m of [HUB_AUDIT_MIGRATION, HUB_TRANSPORT_MIGRATION, ...HUB_HTTP_MIGRATIONS, groupPolicyMigration("hub1", "corp", "g1"), HUB_ROLE_WRITER_MIGRATION]) m.up(db);
  db.exec("CREATE TABLE synthetic_resources(id TEXT PRIMARY KEY,state TEXT); INSERT INTO synthetic_resources VALUES('resource1','active')");
  const root = key(), actor = key(), target = key(), other = key(), group = key(); let time = 100, monotonic = 0, current = true, floor = 0, bodyVersion = 0;
  const audit = createHubAudit({ db, contentKey: randomBytes(32), now: () => time });
  const append = vi.fn((...args: Parameters<typeof audit.appendInTransaction>) => audit.appendInTransaction(...args));
  const store = new HubTransportStore(db, { floor: { read: () => floor, raise: n => { floor = n; } }, appendAudit: (event, tx) => { audit.appendInTransaction(event, tx); } }); store.initialize();
  const people = [root, actor, target, other], memberships = new Map<string, string[]>(), disabled = new Set<string>();
  const found = (p: PersonKey) => ({ key: copy(p), login: p.objectId, dn: `CN=${p.objectId}`, groups: [] });
  const read = vi.fn(async (p: PersonKey): Promise<PolicyGroupFacts> => ({ kind: "complete", person: copy(p), groups: [...(memberships.get(p.objectId) ?? [])], observedAt: time }));
  const eligible = vi.fn(async (p: PersonKey) => disabled.has(p.objectId) ? { eligible: false as const, reason: "disabled" as const } : { eligible: true as const, person: found(p) });
  const resolve = vi.fn(async (dn: string) => ({ ok: true as const, group: { key: copy(group), dn } }));
  const directory: HubDirectory = { realm: "corp", groupPolicy: "ad-direct-guid", readPolicyGroups: read, resolvePolicyGroup: resolve,
    checkEligibility: eligible, async signIn(login, password) { const p = people.find(p => p.objectId === login); return p && password === "synthetic" ? { ok: true, person: found(p) } : { ok: false, reason: "invalid-credentials" }; }, async close() {} };
  const pool = createHubGroupPolicyStore({ db, hubId: "hub1", realm: "corp", generation: "g1", directory, audit, current: () => current, now: () => time });
  const admission = vi.spyOn(pool, "withDirectoryRead");
  const policy: HubRolePolicy = { realm: "corp", generation: "g1", revision: 1, rolesActive: true, state: "enabled", everEnabled: true, roles: builtinRoles(), assignments: [a("admin1", actor, BUILTIN_ROLE_IDS.admin)], denies: [] };
  db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
  const deps = { store, directory, config: { hubId: "hub1", name: "Synthetic Hub", memberOrigin: "https://member.example.test", webOrigin: "https://hub.example.test", administrator: root },
    uow: createHubUnitOfWork(db), audit, current: () => ({ serverEnabled: () => current, memberEnabled: () => false, epoch: () => 0 }), now: () => time,
  pairing: new HubPairingService({ store, directory, enabled: () => true, fenceFleet() {}, identity: { hubId: "hub1", webOrigin: "https://hub.example.test", memberOrigin: "https://member.example.test", spkiSha256: "a".repeat(64), issuerPublicKey: "unused-synthetic-key" } }),
    issuer: { keyId: "unused-synthetic", sign(): never { throw Error("unused"); } }, transport: () => null,
    content: { put(): never { throw Error("unused"); }, get() { return undefined; } },
  } satisfies ConstructorParameters<typeof HubCore>[0];
  const sessions = new HubSessions(new HubCore(deps, hubTxDatabase));
  const context = async (who = actor) => { const signed = await sessions.signIn(who.objectId, "synthetic");
    return { ctx: sessions.context({ headers: { cookie: `${hubCookieName("hub1")}=${signed.token}` } } as IncomingMessage), token: signed.token }; };
  const browser = await context();
  const snapshot = () => ({ fingerprint: JSON.stringify([bodyVersion, db.prepare("SELECT * FROM synthetic_resources ORDER BY id").all()]), ordinaryFingerprint: JSON.stringify([bodyVersion, db.prepare("SELECT id FROM synthetic_resources ORDER BY id").all()]), people: copy(people) });
  const commit = vi.fn((tx: Database.Database) => { expect(tx).toBe(db); expect(tx.inTransaction).toBe(true); });
  const effects: RoleWriteEffects = { snapshot, async prepare() { const before = snapshot().fingerprint; return { fingerprint: before, changed: false, impact: { retained: ["resource1"] },
    assertCurrent() { if (snapshot().fingerprint !== before) throw Error("changed resources"); }, commit, assertCommitted() {} }; } };
  const advance = vi.fn((tx: Database.Database) => { expect(tx).toBe(db); store.mutate({ at: time, requestId: randomUUID(), actor: { kind: "local-host" }, action: "synthetic.epoch", result: "completed" }, s => { s.revocationVersion++; }); });
  const refresh = vi.fn(() => { expect(db.inTransaction).toBe(false); });
  const options = { db, hubId: "hub1", realm: "corp", generation: "g1", root, audit: { appendInTransaction: append }, directory, reads: pool, effects,
    current: () => current, now: () => time, elapsedNow: () => monotonic, version: () => store.read().revocationVersion, advanceAuthorization: advance, refreshAuthorization: refresh };
  const writer = createHubRoleWriter(options), saved = () => JSON.parse((db.prepare("SELECT body FROM hub_group_policy").get() as { body: string }).body) as HubRolePolicy;
  const proposal = () => { const p = saved(); p.assignments.push(a("member1", target)); return p; };
  const apply = async (p = proposal(), ctx: HubRequestContext = browser.ctx) => { const preview = await writer.preview(p, ctx); expect(preview.ok).toBe(true); if (!preview.ok) throw Error("preview refused"); return writer.apply(p, preview.previewDigest, ctx); };
  return { db, root, actor, target, other, group, directory, read, eligible, resolve, memberships, disabled, admission, pool, audit, append, store, sessions, context, browser, writer, options, saved, proposal, apply, commit, effects, advance, refresh,
    time: (ms: number) => { time += ms; }, elapsed: (ms: number) => { monotonic += ms; }, stop: () => { current = false; }, changed: () => { bodyVersion++; } };
}
describe("inactive SQL role writer", () => {
  it("uses real auxiliary-admin sessions rather than the root-only display flag, then commits one audited CAS/epoch", async () => {
    const w = await fixture(); await expect(w.browser.ctx.requireAdmin()).rejects.toMatchObject({ code: "denied" });
    const p = w.proposal(), before = w.saved(), preview = await w.writer.preview(p, w.browser.ctx); expect(preview.ok).toBe(true);
    expect(w.saved()).toEqual(before); expect(w.advance).not.toHaveBeenCalled(); expect(w.commit).not.toHaveBeenCalled();
    if (!preview.ok) throw Error("preview refused"); w.time(10);
    expect(await w.writer.apply(p, preview.previewDigest, w.browser.ctx)).toMatchObject({ ok: true, revision: 2 });
    expect(w.saved().assignments.find(a => a.id === "member1")).toMatchObject({ assignedBy: w.actor, assignedAt: 110 });
    expect(w.advance).toHaveBeenCalledOnce(); expect(w.refresh).toHaveBeenCalledOnce(); expect(w.commit).toHaveBeenCalledOnce();
    expect((w.db.prepare("SELECT actor FROM hub_audit WHERE action='role.policy-changed'").all() as { actor: string }[]).map(r => JSON.parse(r.actor))).toEqual([{ kind: "person", person: w.actor }]);
    expect(w.audit.verifyChain()).toMatchObject({ ok: true }); expect(w.admission).toHaveBeenCalled();
    expect(await w.writer.apply(p, preview.previewDigest, w.browser.ctx)).toMatchObject({ ok: false, code: "stale-preview" });
  });
  it.each(["body", "session", "ended", "policy", "epoch", "resources", "expired", "backwards", "membership"] as const)("consumes the preview and refuses changed %s", async change => {
    const w = await fixture(), p = w.proposal(), before = w.saved(), preview = await w.writer.preview(p, w.browser.ctx); if (!preview.ok) throw Error("preview refused");
    let ctx: HubRequestContext = w.browser.ctx;
    if (change === "body") p.assignments.at(-1)!.maxFleets = 0;
    if (change === "session") ctx = (await w.context()).ctx;
    if (change === "ended") w.sessions.signOut(w.browser.token);
    if (change === "policy") w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify({ ...before, revision: 2 }));
    if (change === "epoch") w.advance(w.db);
    if (change === "resources") w.changed();
    if (change === "expired") w.time(120_000);
    if (change === "backwards") w.time(-1);
    if (change === "membership") w.memberships.set(w.actor.objectId, [w.group.objectId]);
    expect(await w.writer.apply(p, preview.previewDigest, ctx)).toMatchObject({ ok: false });
    expect(w.saved()).toEqual(change === "policy" ? { ...before, revision: 2 } : before); expect(w.commit).not.toHaveBeenCalled(); expect(w.refresh).not.toHaveBeenCalled();
    expect(await w.writer.apply(p, preview.previewDigest, w.browser.ctx)).toMatchObject({ ok: false });
  });
  it("audits denied self-grants and ineligible targets without touching policy", async () => {
    const w = await fixture(), before = w.saved(), self = w.proposal(); self.assignments.at(-1)!.subject = { kind: "person", person: w.actor };
    expect(await w.writer.preview(self, w.browser.ctx)).toMatchObject({ ok: false, code: "self-target" });
    w.disabled.add(w.target.objectId); expect(await w.writer.preview(w.proposal(), w.browser.ctx)).toMatchObject({ ok: false, code: "denied" });
    expect(w.saved()).toEqual(before); expect(w.db.prepare("SELECT id FROM hub_audit WHERE action='role.write-refused'").all()).toHaveLength(2);
  });
  it("fences an actual sign-out while a physical directory read is held, and retains its shared-pool slot", async () => {
    const w = await fixture(), entered = gate<void>(), release = gate<PolicyGroupFacts>(), before = w.saved();
    w.read.mockImplementationOnce(() => { entered.resolve(); return release.promise; }); const pending = w.writer.preview(w.proposal(), w.browser.ctx); await entered.promise;
    const blockers = [gate<void>(), gate<void>(), gate<void>()], otherReads = blockers.map(b => w.pool.withDirectoryRead(w.actor, () => b.promise));
    await expect(w.pool.withDirectoryRead(w.actor, async () => undefined)).rejects.toBeTruthy();
    w.sessions.signOut(w.browser.token); release.resolve({ kind: "complete", person: w.actor, groups: [], observedAt: 100 });
    expect(await pending).toMatchObject({ ok: false }); for (const b of blockers) b.resolve(); await Promise.all(otherReads);
    expect(w.saved()).toEqual(before); expect(w.commit).not.toHaveBeenCalled();
  });
  it.each(["audit", "async-audit", "final-session", "final-policy", "final-epoch", "effects"] as const)("rolls back policy, notices and effects on %s failure", async mode => {
    const w = await fixture(), before = w.saved(), p = w.proposal(), preview = await w.writer.preview(p, w.browser.ctx); if (!preview.ok) throw Error("preview refused");
    w.append.mockImplementation((event, tx) => {
      if (event.action !== "role.policy-changed") return w.audit.appendInTransaction(event, tx);
      if (mode === "audit") throw Error("audit offline");
      if (mode === "async-audit") { w.audit.appendInTransaction(event,tx); return Promise.resolve() as never; }
      w.audit.appendInTransaction(event, tx);
      if (mode === "final-session") w.sessions.signOut(w.browser.token);
      if (mode === "final-policy") tx.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify({ ...before, revision: 90 }));
      if (mode === "final-epoch") w.advance(tx);
    });
    if (mode === "effects") w.commit.mockImplementation(tx => { tx.prepare("UPDATE synthetic_resources SET state='suspended'").run(); throw Error("effect failure"); });
    expect(await w.writer.apply(p, preview.previewDigest, w.browser.ctx)).toMatchObject({ ok: false });
    expect(w.saved()).toEqual(before); expect(w.db.prepare("SELECT * FROM hub_role_notices").all()).toEqual([]);
    expect(w.db.prepare("SELECT state FROM synthetic_resources").get()).toEqual({ state: "active" }); expect(w.refresh).not.toHaveBeenCalled();
  });
  it("records management notices for every effective admin and ends access after role loss", async () => {
    const w = await fixture(), p = w.proposal(); p.assignments.at(-1)!.roleId = BUILTIN_ROLE_IDS.admin;
    expect(await w.apply(p)).toMatchObject({ ok: true });
    const recipients = (w.db.prepare("SELECT person FROM hub_role_notices ORDER BY person").all() as { person: string }[]).map(r => r.person);
    expect(recipients.sort()).toEqual([w.root, w.actor, w.target].map(p => `${p.realm}/${p.objectId}`).sort());
    const next = w.saved(); next.assignments = next.assignments.filter(a => a.subject.kind !== "person" || a.subject.person.objectId !== w.target.objectId);
    expect(await w.apply(next)).toMatchObject({ ok: true });
    const removed = await w.context(w.target);
    expect(await w.writer.notices(removed.ctx)).toMatchObject({ ok: false, code: "denied" });
    const visible = await w.writer.notices(w.browser.ctx); expect(visible.ok).toBe(true);
    if (!visible.ok) throw Error("notice read refused"); expect(visible.notices).toHaveLength(2);
    expect(await w.writer.acknowledge(visible.notices[0]!.id, w.browser.ctx)).toEqual({ ok: true });
    expect(await w.writer.acknowledge(visible.notices[0]!.id, w.browser.ctx)).toEqual({ ok: true });
    expect(w.db.prepare("SELECT id FROM hub_audit WHERE action='role.notice-acknowledged'").all()).toHaveLength(1);
    const outsider = await w.context(w.other); expect(await w.writer.acknowledge(visible.notices[0]!.id, outsider.ctx)).toMatchObject({ ok: false, code: "denied" });
    const r = await w.writer.notices(w.browser.ctx); if (!r.ok) throw Error("notice read refused"); expect(r.notices).toHaveLength(1);
    const rootBrowser = await w.context(w.root), rootNotices = await w.writer.notices(rootBrowser.ctx);
    if(!rootNotices.ok) throw Error("root notice read refused"); expect(rootNotices.notices).toHaveLength(2);
  });
  it("refuses group-administrator documents at both proposal and notice boundaries", async () => {
    const w = await fixture(), p = w.proposal();
    p.assignments.at(-1)!.roleId = BUILTIN_ROLE_IDS.admin;
    p.assignments.at(-1)!.subject = { kind: "group", group: w.group, dn: "CN=Admins,DC=test" };
    w.memberships.set(w.target.objectId, [w.group.objectId]);
    expect(await w.writer.preview(p, w.browser.ctx)).toMatchObject({ ok: false, code: "invalid" });
    expect(w.saved().revision).toBe(1); expect(w.commit).not.toHaveBeenCalled();
    // A corrupt/externally written row must not manufacture the unsupported administrator shape.
    w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(p));
    const member = await w.context(w.target);
    expect(await w.writer.notices(member.ctx)).toMatchObject({ ok: false, code: "invalid" });
    expect(await w.writer.acknowledge("synthetic-notice", member.ctx)).toMatchObject({ ok: false });
    expect(w.db.prepare("SELECT * FROM hub_role_notices").all()).toEqual([]);
  });
  it("includes a personal administrator outside inventory and proves current authority for read and acknowledgement", async () => {
    const w = await fixture(), p = w.proposal(); p.assignments.at(-1)!.roleId = BUILTIN_ROLE_IDS.admin;
    const original = w.effects.snapshot;
    vi.spyOn(w.effects, "snapshot").mockImplementation(() => ({ ...original(), people: [w.actor] }));
    expect(await w.apply(p)).toMatchObject({ ok: true });
    const target = await w.context(w.target), result = await w.writer.notices(target.ctx);
    if (!result.ok) throw Error("current administrator notice refused"); expect(result.notices).toHaveLength(1);
    expect(await w.writer.acknowledge(result.notices[0]!.id, target.ctx)).toEqual({ ok: true });
    const next = w.saved(); next.assignments = next.assignments.filter(a => a.id !== "member1");
    expect(await w.apply(next)).toMatchObject({ ok: true });
    expect(await w.writer.notices(target.ctx)).toMatchObject({ ok: false, code: "denied" });
    expect(await w.writer.acknowledge(result.notices[0]!.id, target.ctx)).toMatchObject({ ok: false, code: "denied" });
  });
  it("reserves root-self assignment ids without obstructing the genuine root operation", async () => {
    const w = await fixture(), p = w.proposal(); p.assignments.at(-1)!.id = `root-self:${w.root.objectId}`;
    expect(await w.writer.preview(p, w.browser.ctx)).toMatchObject({ ok: false, code: "invalid" });
    expect(w.saved().revision).toBe(1); expect(w.commit).not.toHaveBeenCalled();
    const root = await w.context(w.root);
    expect(await w.writer.previewRootSelf(root.ctx)).toMatchObject({ ok: true });
  });
  it("keeps root self-use out of migration and permits only its once-only separate previewed operation", async () => {
    const w = await fixture(), rootBrowser = await w.context(w.root), before = w.saved();
    expect(before.assignments.some(a => a.subject.kind === "person" && a.subject.person.objectId === w.root.objectId)).toBe(false);
    expect(await w.writer.previewRootSelf(w.browser.ctx)).toMatchObject({ ok: false, code: "denied" });
    const preview = await w.writer.previewRootSelf(rootBrowser.ctx); expect(preview.ok).toBe(true); if (!preview.ok) throw Error("root preview refused");
    expect(w.saved()).toEqual(before);
    expect(await w.writer.applyRootSelf(preview.previewDigest, rootBrowser.ctx)).toMatchObject({ ok: true, revision: 2 });
    const saved = w.saved(), own = saved.assignments.find(a => a.subject.kind === "person" && a.subject.person.objectId === w.root.objectId)!;
    expect(own).toMatchObject({ scope: { kind: "hub" }, maxFleets: 8, assignedBy: w.root });
    expect(saved.roles.find(r => r.id === own.roleId)!.permissions.sort()).toEqual(["ask_agents", "pair_fleet", "publish_agents"]);
    expect(saved.state).toBe(before.state); expect(saved.rolesActive).toBe(before.rolesActive); expect(saved.denies).toEqual(before.denies);
    expect(w.db.prepare("SELECT person FROM hub_role_root_self").all()).toEqual([{ person: `${w.root.realm}/${w.root.objectId}` }]);
    expect(w.db.prepare("SELECT id FROM hub_audit WHERE action='role.root-self-use-activated'").all()).toHaveLength(1);
    expect(w.db.prepare("SELECT id FROM hub_role_notices").all()).toHaveLength(2);
    expect(await w.writer.previewRootSelf(rootBrowser.ctx)).toMatchObject({ ok: false, code: "conflict" });
    const ordinary = w.saved(); ordinary.assignments.push(a("root-generic", w.root));
    expect(await w.writer.preview(ordinary, rootBrowser.ctx)).toMatchObject({ ok: true });
    const revoked = w.saved(); revoked.assignments = revoked.assignments.filter(a => a.id !== own.id); revoked.roles = revoked.roles.filter(r => r.id !== own.roleId);
    expect(await w.apply(revoked)).toMatchObject({ok:true});
    expect(await w.writer.previewRootSelf(rootBrowser.ctx)).toMatchObject({ok:false,code:"conflict"});
  });
  it("cannot smuggle another permission, subject or scope through the named root operation", async () => {
    const w = await fixture(), rootBrowser = await w.context(w.root), p = w.saved();
    p.roles.push({ id: `root-self:${w.root.objectId}`, name: "Forged", kind: "custom", permissions: ["join.manage"], defaultMaxFleets: 8 });
    expect(await w.writer.preview(p, rootBrowser.ctx)).toMatchObject({ ok: false, code: "invalid" });
    const preview = await w.writer.previewRootSelf(rootBrowser.ctx); if (!preview.ok) throw Error("root preview refused");
    expect(await w.writer.apply(w.proposal(), preview.previewDigest, rootBrowser.ctx)).toMatchObject({ ok: false, code: "stale-preview" });
    expect(w.saved().revision).toBe(1); expect(w.db.prepare("SELECT * FROM hub_role_root_self").all()).toEqual([]);
    expect(await w.writer.applyRootSelf(preview.previewDigest, rootBrowser.ctx)).toMatchObject({ ok: false });
  });

  it.each(["during-effects", "during-audit"] as const)("refuses authority expiry %s with the original deadline and full rollback", async when => {
    const w = await fixture(), before = w.saved(); before.assignments[0]!.expiresAt = 200;
    w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(before));
    const p = w.proposal(), preview = await w.writer.preview(p,w.browser.ctx); if(!preview.ok) throw Error("preview refused");
    if(when === "during-effects") {
      const original = w.effects.prepare; vi.spyOn(w.effects,"prepare").mockImplementation(async (...args) => { const result = await original(...args); w.time(100); return result; });
    } else w.append.mockImplementation((event,tx) => { w.audit.appendInTransaction(event,tx); if(event.action === "role.policy-changed") w.time(100); });
    expect(await w.writer.apply(p,preview.previewDigest,w.browser.ctx)).toMatchObject({ok:false});
    expect(w.saved()).toEqual(before); expect(w.refresh).not.toHaveBeenCalled();
  });
  it.each(["fingerprint","impact","changed"] as const)("binds unseen effect-plan %s and consumes malformed apply attempts", async field => {
    const w = await fixture(), p = w.proposal(), preview = await w.writer.preview(p,w.browser.ctx); if(!preview.ok) throw Error("preview refused");
    const original = w.effects.prepare; vi.spyOn(w.effects,"prepare").mockImplementation(async (...args) => ({...await original(...args),[field]:field === "fingerprint" ? "a different effect with the same public impact" : field === "impact" ? {unseen:"a different impact"} : true}));
    expect(await w.writer.apply(p,preview.previewDigest,w.browser.ctx)).toMatchObject({ok:false,code:"stale-preview"});
    const next = await w.writer.preview(p,w.browser.ctx); if(!next.ok) throw Error("preview refused");
    expect(await w.writer.apply({unexpected:true},next.previewDigest,w.browser.ctx)).toMatchObject({ok:false});
    expect(await w.writer.apply(p,next.previewDigest,w.browser.ctx)).toMatchObject({ok:false,code:"stale-preview"});
  });
  it("advances the epoch for retained-resource changes even when the policy itself is unchanged", async () => {
    const w = await fixture(), p = w.saved();
    vi.spyOn(w.effects,"prepare").mockImplementation(async () => ({fingerprint:"suspend one retained resource",changed:true,impact:{suspended:["resource1"]},assertCurrent(){},
      commit(tx) { tx.prepare("UPDATE synthetic_resources SET state='suspended'").run(); },
      assertCommitted() { expect(w.db.prepare("SELECT state FROM synthetic_resources").get()).toEqual({state:"suspended"}); } }));
    expect(await w.apply(p)).toMatchObject({ok:true,revision:1}); expect(w.advance).toHaveBeenCalledOnce(); expect(w.refresh).toHaveBeenCalledOnce();
    expect(w.saved()).toEqual(p);
  });
  it.each(["marker", "audit"] as const)("rolls back the isolated root activation on %s failure", async mode => {
    const w = await fixture(), browser = await w.context(w.root), before = w.saved(), preview = await w.writer.previewRootSelf(browser.ctx);
    if(!preview.ok) throw Error("root preview refused");
    w.append.mockImplementation((event,tx) => { w.audit.appendInTransaction(event,tx); if(event.action === "role.root-self-use-activated") {
      if(mode === "audit") throw Error("required audit unavailable");
      tx.prepare("INSERT INTO hub_role_root_self VALUES(?,?,?,?)").run(`${w.root.realm}/${w.root.objectId}`,"foreign-role","foreign-assignment",event.id);
    } });
    expect(await w.writer.applyRootSelf(preview.previewDigest,browser.ctx)).toMatchObject({ok:false});
    expect(w.saved()).toEqual(before); expect(w.db.prepare("SELECT * FROM hub_role_root_self").all()).toEqual([]); expect(w.db.prepare("SELECT * FROM hub_role_notices").all()).toEqual([]);
  });

  it.each([-1,19_999,20_000])("checks the monotonic preparation budget even with unchanged wall time (%s)",async elapsed => {
    const w=await fixture(),p=w.proposal(),preview=await w.writer.preview(p,w.browser.ctx);if(!preview.ok)throw Error("preview refused");
    const original=w.effects.prepare;vi.spyOn(w.effects,"prepare").mockImplementation(async(...args)=>{const result=await original(...args);w.elapsed(elapsed);return result;});
    expect(await w.writer.apply(p,preview.previewDigest,w.browser.ctx)).toMatchObject({ok:elapsed===19_999});
    expect(w.saved().revision).toBe(elapsed===19_999 ? 2 : 1);
  });

  it.each(["commit","proof"] as const)("refuses a thenable resource %s and rolls back its synchronous prelude",async mode => {
    const w=await fixture(),p=w.proposal(),preview=await w.writer.preview(p,w.browser.ctx);if(!preview.ok)throw Error("preview refused");
    if(mode === "commit") w.commit.mockImplementation(tx => {tx.prepare("UPDATE synthetic_resources SET state='suspended'").run();return Promise.resolve() as never;});
    else { const original=w.effects.prepare;vi.spyOn(w.effects,"prepare").mockImplementation(async(...args)=>({...await original(...args),assertCommitted(){return Promise.resolve() as never;}})); }
    expect(await w.writer.apply(p,preview.previewDigest,w.browser.ctx)).toMatchObject({ok:false});
    expect(w.saved().revision).toBe(1);expect(w.db.prepare("SELECT state FROM synthetic_resources").get()).toEqual({state:"active"});expect(w.refresh).not.toHaveBeenCalled();
  });

  it("refuses a person without delegation authority before full inventory or other-person reads",async()=>{
    const w=await fixture(),outsider=await w.context(w.other),snapshot=vi.spyOn(w.effects,"snapshot");w.read.mockClear();
    expect(await w.writer.preview(w.proposal(),outsider.ctx)).toMatchObject({ok:false,code:"denied"});
    expect(snapshot).not.toHaveBeenCalled();expect(w.read.mock.calls.map(([p])=>p)).toEqual([w.other]);
  });

  it("reports a post-commit refresh failure as uncertain without recording the committed write as refused",async()=>{
    const w=await fixture(),p=w.proposal(),preview=await w.writer.preview(p,w.browser.ctx);if(!preview.ok)throw Error("preview refused");
    w.refresh.mockImplementation(()=>{throw Error("postcommit refresh unavailable");});
    expect(await w.writer.apply(p,preview.previewDigest,w.browser.ctx)).toEqual({ok:false,code:"unavailable"});
    expect(w.saved().revision).toBe(2);expect(w.db.prepare("SELECT id FROM hub_audit WHERE action='role.policy-changed'").all()).toHaveLength(1);
    expect(w.db.prepare("SELECT id FROM hub_audit WHERE action='role.write-refused'").all()).toHaveLength(0);
  });

  it("refuses an oversized private impact before retaining a candidate or writing policy",async()=>{
    const w=await fixture(),original=w.effects.prepare;vi.spyOn(w.effects,"prepare").mockImplementation(async(...args)=>({...await original(...args),impact:{data:"x".repeat(256*1024)}}));
    expect(await w.writer.preview(w.proposal(),w.browser.ctx)).toMatchObject({ok:false,code:"unknown"});expect(w.saved().revision).toBe(1);
  });

});

it("audits assignment metadata in the owning policy transaction",async()=>{
 const w=await fixture(),next=w.proposal();expect(await w.apply(next)).toMatchObject({ok:true});
 const rows=w.db.prepare("SELECT e.body FROM hub_role_events e JOIN hub_audit a ON a.id=e.id WHERE a.action='role.assigned'").all() as {body:string}[];
 expect(rows).toHaveLength(1);expect(JSON.parse(rows[0]!.body)).toMatchObject({before:null,after:{id:"member1",roleId:BUILTIN_ROLE_IDS.member,subject:{kind:"person",person:w.target}}});
 expect(w.audit.verifyChain().ok).toBe(true);
});
it("rolls back policy and metadata together when a detailed role event cannot append",async()=>{
 const w=await fixture(),before=w.saved();w.append.mockImplementation((event,db)=>{if(event.action==="role.assigned")throw Error("audit unavailable");return w.audit.appendInTransaction(event,db);});
 expect(await w.apply()).toMatchObject({ok:false});expect(w.saved()).toEqual(before);expect(w.db.prepare("SELECT id FROM hub_audit WHERE action='role.assigned'").all()).toEqual([]);
});

it("seals carried-person edits only through the internal allowed-list operation",async()=>{
 const w=await fixture(),next=w.saved();next.people=[{person:w.target,name:"Target",allow:["ask_agents"],maxFleets:0}];
 expect(await w.writer.preview(next,w.browser.ctx)).toMatchObject({ok:false,code:"invalid"});
 const checked=await w.writer.previewAllowedList(next,w.browser.ctx);if(!checked.ok)throw Error(checked.code);
 expect(await w.writer.apply(next,checked.previewDigest,w.browser.ctx)).toMatchObject({ok:false,code:"stale-preview"});
 const fresh=await w.writer.previewAllowedList(next,w.browser.ctx);if(!fresh.ok)throw Error(fresh.code);
 expect(await w.writer.applyAllowedList(next,fresh.previewDigest,w.browser.ctx)).toMatchObject({ok:true});expect(w.saved().people).toEqual(next.people);
});
it("the allowed-list operation cannot add the caller's own person permission",async()=>{
 const w=await fixture(),next=w.saved();next.people=[{person:w.actor,name:"Self",allow:["ask_agents"],maxFleets:0}];
 expect(await w.writer.previewAllowedList(next,w.browser.ctx)).toMatchObject({ok:false,code:"self-target"});expect(w.saved().people).toBeUndefined();
});
it("the allowed-list operation cannot widen a team containing its own caller or use a missing team",async()=>{
 const w=await fixture(),{HUB_TEAMS_MIGRATION,HUB_TEAM_MANAGEMENT_MIGRATION}=await import("../src/hub/teams/store.js");HUB_TEAMS_MIGRATION.up(w.db);HUB_TEAM_MANAGEMENT_MIGRATION.up(w.db);
 const id=randomUUID(),member=personKeyString(w.actor);w.db.prepare("INSERT INTO hub_teams VALUES(?,1,'Fixture','corp','','',?,0,0,0)").run(id,member);w.db.prepare("INSERT INTO hub_team_members VALUES(?,?,'Actor','actor','')").run(id,member);
 const next=w.saved();next.teams=[{teamId:id,name:"Fixture",allow:["ask_agents"],maxFleets:0}];expect(await w.writer.previewAllowedList(next,w.browser.ctx)).toMatchObject({ok:false,code:"self-target"});
 next.teams[0]!.teamId=randomUUID();expect(await w.writer.previewAllowedList(next,w.browser.ctx)).toMatchObject({ok:false,code:"invalid"});
});
it("a role assigner without hub.admin cannot use the internal allowed-list operation",async()=>{
 const w=await fixture(),before=w.saved();before.roles.push({id:"assigner",name:"Assigner",kind:"custom",permissions:["roles.assign"],defaultMaxFleets:0});before.assignments=[{id:"assigner",roleId:"assigner",subject:{kind:"person",person:w.actor},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:w.root,assignedAt:0}];w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(before));
 const next=copy(before);next.people=[{person:w.target,name:"Target",allow:["ask_agents"],maxFleets:0}];expect(await w.writer.previewAllowedList(next,w.browser.ctx)).toMatchObject({ok:false,code:"denied"});expect(w.saved().people).toBeUndefined();
});

it("a checked role description cannot be changed at apply and is retained in historical audit metadata",async()=>{
 const w=await fixture(),next=w.saved();next.roles[1]!.description="Help colleagues connect";
 const preview=await w.writer.preview(next,w.browser.ctx);if(!preview.ok)throw Error(preview.code);
 const altered=copy(next);altered.roles[1]!.description="Different unchecked purpose";
 expect(await w.writer.apply(altered,preview.previewDigest,w.browser.ctx)).toEqual({ok:false,code:"stale-preview"});expect(w.saved().roles[1]!.description).toBeUndefined();
 const fresh=await w.writer.preview(next,w.browser.ctx);if(!fresh.ok)throw Error(fresh.code);
 expect(await w.writer.apply(next,fresh.previewDigest,w.browser.ctx)).toMatchObject({ok:true});expect(w.saved().roles[1]!.description).toBe("Help colleagues connect");
 const events=w.db.prepare("SELECT body FROM hub_role_events e JOIN hub_audit a ON a.id=e.id WHERE a.action='role.changed'").all() as {body:string}[];
 expect(events.map(e=>JSON.parse(e.body).details.after.description)).toContain("Help colleagues connect");expect(w.audit.verifyChain()).toMatchObject({ok:true});
});

it.each(["ineligible","unknown"] as const)("cannot turn roles off when the configured root is %s and the acting admin would be the last",async kind=>{
 const w=await fixture();w.read.mockImplementation(async who=>who.objectId===w.root.objectId?(kind==="unknown"?{kind:"unknown"}:{kind:"ineligible",person:copy(who),reason:"disabled",observedAt:100}):{kind:"complete",person:copy(who),groups:[],observedAt:100});
 const next=w.saved();next.rolesActive=false;
 expect(await w.writer.preview(next,w.browser.ctx)).toEqual({ok:false,code:"last-administrator"});expect(w.saved().rolesActive).toBe(true);expect(w.commit).not.toHaveBeenCalled();
});
it("rechecks last-administrator continuity after preview before committing a turn-off",async()=>{
 const w=await fixture(),next=w.saved();next.rolesActive=false;
 const preview=await w.writer.preview(next,w.browser.ctx);if(!preview.ok)throw Error(preview.code);
 w.read.mockImplementation(async who=>who.objectId===w.root.objectId?{kind:"ineligible",person:copy(who),reason:"disabled",observedAt:100}:{kind:"complete",person:copy(who),groups:[],observedAt:100});
 expect(await w.writer.apply(next,preview.previewDigest,w.browser.ctx)).toEqual({ok:false,code:"last-administrator"});expect(w.saved().rolesActive).toBe(true);expect(w.commit).not.toHaveBeenCalled();
});

it("does not turn a root directory blip into a last-admin refusal for an unrelated delegated Member assignment",async()=>{
 const w=await fixture(),before=w.saved();before.roles.push({id:"delegate",name:"Delegated assigner",kind:"custom",permissions:["roles.assign","ask_agents","publish_agents","pair_fleet"],defaultMaxFleets:8});before.assignments[0]!.roleId="delegate";w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(before));
 w.read.mockImplementation(async who=>who.objectId===w.root.objectId?{kind:"unknown"}:{kind:"complete",person:copy(who),groups:[],observedAt:100});
 const next=w.proposal(),preview=await w.writer.preview(next,w.browser.ctx);if(!preview.ok)throw Error(preview.code);
 expect(await w.writer.apply(next,preview.previewDigest,w.browser.ctx)).toMatchObject({ok:true});expect(w.saved().assignments.some(a=>a.id==="member1")).toBe(true);
});

it.each(["person", "group"] as const)("lets a delegated manager reduce their own %s quota but refuses an increase", async kind => {
  const w = await fixture(), before = w.saved();
  before.roles.push({id:"delegate", name:"Assigner", kind:"custom", permissions:["roles.assign"], defaultMaxFleets:0});
  before.assignments[0]!.roleId = "delegate";
  before.assignments.push({
    ...a("managed", w.actor), maxFleets:2,
    subject: kind === "person" ? {kind, person:w.actor} : {kind, group:w.group, dn:"CN=Members"},
  });
  if (kind === "group") w.memberships.set(w.actor.objectId, [w.group.objectId]);
  w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(before));
  const next = w.saved();
  next.assignments[1]!.maxFleets = 3;
  expect(await w.writer.preview(next, w.browser.ctx)).toEqual({ok:false, code:"self-target"});
  expect(w.saved()).toEqual(before);
  next.assignments[1]!.maxFleets = 1;
  expect(await w.apply(next)).toMatchObject({ok:true, revision:2});
  expect(w.saved().assignments.find(row => row.id === "managed")!.maxFleets).toBe(1);
});
it.each(["root","auxiliary"] as const)("M3259 %s own-group raise through the allowed list",async who=>{
 const w=await fixture(),actor=who==="root"?w.root:w.actor,ctx=(await w.context(actor)).ctx;
 w.memberships.set(actor.objectId,[w.group.objectId]);
 const shortcut=projectRoleAllowedList(w.saved());shortcut.groups=[{group:w.group,dn:"CN=Members",allow:["pair_fleet"],maxFleets:2}];
 const next=mergeRoleAllowedList(w.saved(),shortcut,w.root),preview=await w.writer.previewAllowedList(next,ctx);
 if(who==="root"){
  expect(preview).toMatchObject({ok:true});if(!preview.ok)throw Error(preview.code);
  expect(await w.writer.applyAllowedList(next,preview.previewDigest,ctx)).toMatchObject({ok:true});
  expect(projectRoleAllowedList(w.saved()).groups[0]).toMatchObject({allow:["pair_fleet"],maxFleets:2});
 }else expect(preview).toMatchObject({ok:false,code:"self-target"});
});
it.each(["root","auxiliary"] as const)("M3259 %s own-team raise is scoped to the allowed-list operation",async who=>{
 const w=await fixture(),actor=who==="root"?w.root:w.actor,ctx=(await w.context(actor)).ctx;
 const {HUB_TEAMS_MIGRATION,HUB_TEAM_MANAGEMENT_MIGRATION}=await import("../src/hub/teams/store.js");HUB_TEAMS_MIGRATION.up(w.db);HUB_TEAM_MANAGEMENT_MIGRATION.up(w.db);
 const id=randomUUID(),member=personKeyString(actor);w.db.prepare("INSERT INTO hub_teams VALUES(?,1,'Fixture','corp','','',?,0,0,0)").run(id,member);w.db.prepare("INSERT INTO hub_team_members VALUES(?,?,'Actor','actor','')").run(id,member);
 const shortcut=projectRoleAllowedList(w.saved());shortcut.teams=[{teamId:id,name:"Fixture",allow:["pair_fleet"],maxFleets:2}];
 const next=mergeRoleAllowedList(w.saved(),shortcut,w.root),preview=await w.writer.previewAllowedList(next,ctx);
 if(who==="root"){
  expect(preview).toMatchObject({ok:true});if(!preview.ok)throw Error(preview.code);
  expect(await w.writer.applyAllowedList(next,preview.previewDigest,ctx)).toMatchObject({ok:true});
  expect(w.saved().teams?.[0]).toMatchObject({allow:["pair_fleet"],maxFleets:2});
 }else expect(preview).toMatchObject({ok:false,code:"self-target"});
});
it.each(["root","auxiliary"] as const)("checks %s own-group increases through the roles editor",async who=>{
 const w=await fixture(),actor=who==="root"?w.root:w.actor,ctx=(await w.context(actor)).ctx;w.memberships.set(actor.objectId,[w.group.objectId]);
 const next=w.saved();next.assignments.push({id:"strict-group",roleId:BUILTIN_ROLE_IDS.member,subject:{kind:"group",group:w.group,dn:"CN=Members"},scope:{kind:"hub"},maxFleets:2,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:0});
 if (who === "auxiliary") {
   expect(await w.writer.preview(next,ctx)).toMatchObject({ok:false,code:"self-target"});
   return;
 }
 expect(await w.apply(next,ctx)).toMatchObject({ok:true,revision:2});
 const row = w.db.prepare("SELECT e.body FROM hub_role_events e JOIN hub_audit a ON a.id=e.id WHERE a.action='role.assigned'").get() as {body:string};
 expect(JSON.parse(row.body)).toMatchObject({before:null,after:{id:"strict-group",subject:{kind:"group",group:w.group}}});
 expect(w.audit.verifyChain().ok).toBe(true);
});
it("audits a configured administrator's own person assignment and quota edit", async () => {
  const w = await fixture(), {ctx} = await w.context(w.root);
  const initial = w.saved();
  initial.assignments.push({...a("own", w.root), maxFleets: 1});
  expect(await w.apply(initial, ctx)).toMatchObject({ok:true, revision:2});
  const edit = w.saved();
  edit.assignments.find(row => row.id === "own")!.maxFleets = 2;
  expect(await w.apply(edit, ctx)).toMatchObject({ok:true, revision:3});
  const rows = w.db.prepare("SELECT e.body FROM hub_role_events e JOIN hub_audit a ON a.id=e.id WHERE a.action='role.assigned'").all() as {body:string}[];
  expect(rows).toHaveLength(2);
  expect(rows.map(row => JSON.parse(row.body))).toContainEqual(expect.objectContaining({
    before: expect.objectContaining({id:"own", maxFleets:1}),
    after: expect.objectContaining({id:"own", maxFleets:2, subject:expect.objectContaining({kind:"person", person:w.root})}),
  }));
  expect(w.audit.verifyChain().ok).toBe(true);
});
it("M3259 configured root can raise an upgraded own-group Fleet limit from1to2",async()=>{
 const w=await fixture(),ctx=(await w.context(w.root)).ctx;w.memberships.set(w.root.objectId,[w.group.objectId]);
 const before=projectRoleAllowedList(w.saved());before.groups=[{group:w.group,dn:"CN=Members",allow:["pair_fleet"],maxFleets:1}];
 w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(mergeRoleAllowedList(w.saved(),before,w.root)));
 const shortcut=projectRoleAllowedList(w.saved());shortcut.groups[0]!.maxFleets=2;
 const next=mergeRoleAllowedList(w.saved(),shortcut,w.root),preview=await w.writer.previewAllowedList(next,ctx);expect(preview).toMatchObject({ok:true});if(!preview.ok)throw Error(preview.code);
 expect(await w.writer.applyAllowedList(next,preview.previewDigest,ctx)).toMatchObject({ok:true});expect(projectRoleAllowedList(w.saved()).groups[0]!.maxFleets).toBe(2);
});

it("M4080 seals nested membership separately from direct groups and refuses a delegated self-increase", async () => {
  const w = await fixture(), shortcut = projectRoleAllowedList(w.saved());
  shortcut.groups = [{group:w.group,dn:"CN=Members",allow:["ask_agents"],maxFleets:1,includeNested:true}];
  const next = mergeRoleAllowedList(w.saved(),shortcut,w.root);
  const nested = new Set([w.actor.objectId]);
  w.read.mockImplementation(async who => ({kind:"complete", person:who, groups:[],
    nestedGroups:nested.has(who.objectId) ? [w.group.objectId] : [], observedAt:100}));
  expect(await w.writer.previewAllowedList(next,w.browser.ctx)).toMatchObject({ok:false,code:"self-target"});

  const {ctx} = await w.context(w.root);
  const preview = await w.writer.previewAllowedList(next,ctx);
  expect(preview.ok).toBe(true);
  if (!preview.ok) throw Error(preview.code);
  expect(w.read).toHaveBeenCalledWith(w.actor,[w.group.objectId]);
  nested.add(w.target.objectId);
  expect(await w.writer.applyAllowedList(next,preview.previewDigest,ctx)).toMatchObject({ok:false,code:"stale-preview"});
  expect(projectRoleAllowedList(w.saved()).groups).toEqual([]);
  expect(w.commit).not.toHaveBeenCalled();
});

it.each(["person", "group"] as const)("only the configured admin can widen Member permissions through an existing own %s assignment", async subjectKind => {
  const w = await fixture();
  const assignMember = (id: string, who: PersonKey): HubRoleAssignment => ({
    ...a(id, who),
    subject: subjectKind === "group" ? { kind: "group", group: w.group, dn: "CN=Members" } : { kind: "person", person: who },
  });
  const before = w.saved();
  before.assignments.push(assignMember("root-member", w.root));
  if (subjectKind === "person") before.assignments.push(assignMember("delegated-member", w.actor));
  else for (const who of [w.root, w.actor]) w.memberships.set(who.objectId, [w.group.objectId]);
  w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(before));
  const next = w.saved();
  next.roles.find(role => role.id === BUILTIN_ROLE_IDS.member)!.permissions.push("rooms.create");

  expect(await w.writer.preview(next, w.browser.ctx)).toEqual({ ok: false, code: "self-target" });
  expect(w.saved()).toEqual(before);
  const { ctx } = await w.context(w.root);
  expect(await w.apply(next, ctx)).toMatchObject({ ok: true, revision: 2 });
  expect(w.saved().roles.find(role => role.id === BUILTIN_ROLE_IDS.member)!.permissions).toContain("rooms.create");
  expect(w.saved().assignments).toEqual(expect.arrayContaining(before.assignments));
});

it("allows a configured administrator's role edit bundled with a widening of their own group assignment", async () => {
  const w = await fixture();
  w.memberships.set(w.root.objectId, [w.group.objectId]);
  const before = w.saved();
  before.assignments.push({
    ...a("root-group", w.root),
    subject: { kind: "group", group: w.group, dn: "CN=Members" },
    maxFleets: 1,
  });
  w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(before));
  const next = w.saved();
  next.roles.find(role => role.id === BUILTIN_ROLE_IDS.member)!.permissions.push("rooms.create");
  next.assignments.find(assignment => assignment.id === "root-group")!.maxFleets = 2;

  const { ctx } = await w.context(w.root);
  expect(await w.apply(next, ctx)).toMatchObject({ok:true, revision:2});
  expect(w.saved().assignments.find(row => row.id === "root-group")!.maxFleets).toBe(2);
  expect(w.saved().roles.find(row => row.id === BUILTIN_ROLE_IDS.member)!.permissions).toContain("rooms.create");
});

it("M4080 re-observes the acting admin for a nested group used only by an owner grant", async () => {
  const w = await fixture();
  HUB_GROUP_RESOURCES_MIGRATION.up(w.db);
  const fleetId = randomUUID(), exposureId = randomUUID(), owner = personKeyString(w.other);
  w.store.mutate({ at: 100, requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.fleets.push({ id: fleetId, owner: w.other, generation: 1, status: "active", credentialHash: "a".repeat(64) });
  });
  w.db.prepare(`INSERT INTO hub_exposures(id,fleet_id,owner,display_name,revision,state,data_view_id,allowed_tools,policy_digest,updated_at)
    VALUES(?,?,?,'Helper',1,'published','agent','[]',?,100)`).run(exposureId, fleetId, owner, "b".repeat(64));
  w.db.prepare(`INSERT INTO hub_grants(id,revision,owner,exposure_id,exposure_revision,approved_by,approved_at,subject,permissions,starts_at,expires_at,state,subject_kind,subject_label,include_nested)
    VALUES(?,1,?,?,1,?,100,?,'["ask"]',100,200,'active','group','Members',1)`).run(randomUUID(), owner, exposureId, owner, personKeyString(w.group));
  const subjectId = personKeyString(w.actor);
  w.read.mockImplementation(async (who: PersonKey, requested?: readonly string[]) => ({
    kind: "complete", person: who, groups: [], observedAt: 100,
    ...(requested?.includes(w.group.objectId) ? { nestedGroups: personKeyString(who) === subjectId ? [w.group.objectId] : [] } : {}),
  }));

  const policy = createHubGroupPolicyStore({ ...w.options, roles: { root: w.root, assertAuthorizationTime() {} } });
  const effects = createHubRoleResourceEffects({ ...w.options, transport: w.store, policy });
  const writer = createHubRoleWriter({ ...w.options, effects });
  try {
    const preview = await writer.preview(w.proposal(), w.browser.ctx);
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw Error(preview.code);
    const impact = preview.impact as GroupImpact;
    expect(impact.held.find(row => row.personId === subjectId)).toBeUndefined();
    expect(impact.losingActions.find(row => row.personId === subjectId)).toBeUndefined();
    expect(w.read.mock.calls.filter(([who]) => personKeyString(who) === subjectId)).toEqual([[w.actor], [w.actor, [w.group.objectId]]]);
  } finally {
    writer.close();
  }
});
