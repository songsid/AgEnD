/** Durable policy state; composed never-enabled. Activation still requires the confirmed impact/enrollment flow. */
import { readHubSqlRow } from "../read-statement.js";
import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { HubMigration } from "../db.js";
import type { HubAuditStore } from "../audit/index.js";
import type { HubAuditRecord, PersonKey } from "../types.js";
import type { Eligibility, HubDirectory } from "../directory/types.js";
import type { PolicyGroupFacts } from "../directory/groups.js";
import { identifier, person, uuid, validated } from "../validation.js";
import { GROUP_CAPABILITIES, evaluateGroupPolicy, initialGroupPolicy, parseGroupCapability, parseGroupPolicy, type GroupCapability, type HubGroupDecision, type HubGroupPolicy } from "./model.js";
import { createHubCanonicalPolicyReader, parseCanonicalPolicy, type HubCanonicalPolicy } from "../roles/read.js";
import { evaluateRolePolicy, snapshotRolePersonFacts, type RoleDecision, type RolePersonFacts } from "../roles/evaluate.js";
import { createHubRoleClockFence, type HubRoleClockFence } from "../roles/clock-step.js";
import { HubGroupPolicyError, HubGroupReadOverload } from "./errors.js";
import { createHubDirectoryAdmission, type HubDirectoryReads } from "../directory/admission.js";
import { readAllowedListTeams } from "./team-subjects.js";
import { HUB_ELIGIBILITY_STALE_MS } from "../kept-age.js";
export { HubGroupPolicyError, HubGroupReadOverload } from "./errors.js";

export function groupPolicyMigration(hubId: string, realm: string, generation: string): HubMigration {
  const initial = JSON.stringify(initialGroupPolicy(realm, generation)), hub = validated(identifier, hubId);
  return { component: "s5-group-policy", version: 1, up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS hub_group_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1), hub_id TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_group_events(id TEXT PRIMARY KEY REFERENCES hub_audit(id) ON DELETE CASCADE, body TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS hub_group_events_at ON hub_group_events(at);`);
    db.prepare("INSERT OR IGNORE INTO hub_group_policy VALUES(1, ?, ?)").run(hub, initial);
  } };
}
export type HubGroupPolicyBinding = { readonly kind: "ready" } | {
  readonly kind: "repair-required";
  /** Only an intact, same-Hub/same-realm never-enabled record may preserve legacy behavior. */
  readonly legacy: true;
  /** Validated selected binding plus the complete stored policy; never a strict-store read. */
  readonly fingerprint: string;
} | { readonly kind: "repair-required"; readonly legacy: false };
/** Read-only composition probe: a directory-generation change must not take sign-in/admin repair down. */
export function inspectHubGroupPolicyBinding(db: Database.Database, hubId: string, realm: string, generation: string): HubGroupPolicyBinding {
  try {
    const binding = initialGroupPolicy(realm, generation);
    const row = readHubSqlRow(db, "SELECT hub_id, body FROM hub_group_policy WHERE singleton=1") as { hub_id: string; body: string } | undefined;
    if (!row || row.hub_id !== validated(identifier, hubId)) return { kind: "repair-required", legacy: false };
    const document = parseCanonicalPolicy(row.body), policy = document.policy;
    if (policy.realm !== binding.realm) return { kind: "repair-required", legacy: false };
    if (policy.generation === binding.generation) return { kind: "ready" };
    if (document.kind !== "group" || policy.state !== "never-enabled") return { kind: "repair-required", legacy: false };
    const fingerprint = createHash("sha256").update(JSON.stringify({ hubId: row.hub_id,
      realm: binding.realm, generation: binding.generation, policy })).digest("hex");
    return { kind: "repair-required", legacy: true, fingerprint };
  } catch { return { kind: "repair-required", legacy: false }; }
}

const resources = z.strictObject({ fleetId: identifier.optional(), exposureId: identifier.optional(), messageId: identifier.optional(), roomId: identifier.optional(),
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional() });
export interface GroupCheckContext {
  requestId: string;
  resource?: z.infer<typeof resources>;
  /** Fresh caller/session and server-generation fence. Not a role asserted by browser input. */
  current(): boolean;
  /**
   * M-4150 B: this check issues or delivers a credential, or records new provenance (company-join delivery, resource
   * registration): read the directory now, as before, not the person's kept answer. Server-set only.
   */
  fresh?: true;
  /** Opt in only for the HTTP agent and room lists, direct message history, and (M-5127) a room question's re-send on the
   *  link that already took it. Resource checks still verify active provenance. */
  listingRead?: true;
}
export type HubOperationalPolicy = HubCanonicalPolicy["policy"];
export type HubSelfUseDecision = HubGroupDecision | RoleDecision;
const decisionFences = new WeakMap<object, () => void>();
/** Full canonical metadata, with the mandatory role clock fence; old injected stores remain legacy-only. */
export const readHubOperationalPolicy = (store: HubGroupPolicyStore): HubOperationalPolicy => store.authorizationPolicy?.().policy ?? store.read();
/**
 * What an operation relies on from its start to its end, however long it waits in between (for the directory, say): the policy
 * document and, with roles, that the clock hasn't stepped back since (M-5955), also if it has caught up by then.
 */
export const hubOperationalPolicyImage = (store: HubGroupPolicyStore, policy = readHubOperationalPolicy(store)): string => imageOf(policy, store.clockSteps?.() ?? 0);
const imageOf = (policy: HubOperationalPolicy, steps: number): string => JSON.stringify("rolesActive" in policy ? [policy, steps] : [policy]);
export function assertHubSelfUseDecisionCurrent(decision: HubSelfUseDecision | undefined, at: number): void {
  if (decision) decisionFences.get(decision)?.();
  if (decision && "nextExpiry" in decision && decision.nextExpiry !== null && at >= decision.nextExpiry) throw new HubGroupPolicyError("conflict");
}
export interface KeptPeek {
  groups(person: PersonKey, nested: readonly string[]): RolePersonFacts;
  eligibility(person: PersonKey): { eligible: true } | { eligible: false; reason: string };
}
export interface HubGroupPolicyStore {
  read(): HubGroupPolicy;
  /** Complete canonical image for converted consumers; legacy injected drivers may omit it. */
  canonical?(): HubCanonicalPolicy;
  /** Unlike canonical(), this refuses role authority unless the real persistent clock fence is supplied. */
  authorizationPolicy?(): HubCanonicalPolicy;
  /** M-5955: how often the clock has stepped back, as role checks saw it (hubOperationalPolicyImage). */
  clockSteps?(): number;
  resolveEnrolmentGroup?(subject: PersonKey, group: PersonKey, dn: string, context: GroupCheckContext): Promise<boolean>;
  checkEnrolmentGroup?(subject: PersonKey, group: PersonKey, context: GroupCheckContext): Promise<boolean>;
  /** Admission only, never an allowance. Shares membership/welcome limits until the physical read settles. */
  withDirectoryRead<T>(subject: PersonKey, read: () => Promise<T>): Promise<T>;
  /** Caller must freshly require a Hub administrator and confirm the exact effective-access preview first. */
  replace(input: unknown, actor: PersonKey, context: GroupCheckContext): HubGroupPolicy;
  /** No cache. Result does not perform suspension; only authoritative negative may be used for that later. */
  check(subject: PersonKey, capability: GroupCapability, context: GroupCheckContext, omitAllowedAudit?: () => boolean): Promise<HubSelfUseDecision>;
  /**
   * S-89 welcome DISPLAY only: the current policy and the three pure decisions from ONE fresh membership read (no read when never
   * enabled). No audit, registration, suspension or permit; never reusable as authority — every action still calls `check` or a
   * permit. Shares `check`'s in-flight bounds and freshness rule; unknown stays unknown.
   */
  describe(subject: PersonKey, context: GroupCheckContext): Promise<{ readonly policy: HubOperationalPolicy; readonly decisions: Readonly<Record<GroupCapability, HubSelfUseDecision>> }>;
  /**
   * S-300: describe() from the person's kept directory answer only (`peek`: never a directory read, never a write, no audit),
   * for an administrator's read-only view. No kept answer → facts "unknown" (the decisions say unknown, never a guess).
   */
  describeKept(subject: PersonKey, peek: KeptPeek): { readonly policy: HubOperationalPolicy; readonly decisions: Readonly<Record<GroupCapability, HubSelfUseDecision>>; readonly teams: readonly string[]; readonly facts: RolePersonFacts["kind"] };
}
export function createHubGroupPolicyStore(options: {
  db: Database.Database; hubId: string; realm: string; generation: string; directory: HubDirectory;
  audit: Pick<HubAuditStore, "appendInTransaction">; current(): boolean; now?: () => number;
  /** `clock` (M-5955): the Hub's one fence against a clock that steps back, shared with the management authority; without it, one of its own. */
  roles?: { root: PersonKey; assertAuthorizationTime(): void; clock?: HubRoleClockFence };
  reads?: Pick<HubDirectoryReads, "withDirectoryRead">;
  /** M-4143: told of a definitive "not eligible" ("gone"/"disabled") the directory gave a check here. Must not throw. */
  onIneligible?(person: PersonKey): void;
  /**
   * M-4150: the person's kept directory answer (HubCore.keptEligibility). When given, a check that needs no group facts
   * reads it instead of the directory, and takes no directory slot (HubCore reads the directory itself if needed).
   */
  keptEligibility?(person: PersonKey): Promise<Eligibility>;
  /**
   * M-4150 B: the person's kept AD group facts (HubCore.keptGroups). When given, a check with group rules reads them
   * instead of the directory and takes no directory slot. A kept answer is accepted while younger than
   * HUB_ELIGIBILITY_STALE_MS (13 h), not only when observed after this check started.
   */
  keptGroups?(person: PersonKey, nestedIds?: readonly string[]): Promise<PolicyGroupFacts>;
}): HubGroupPolicyStore {
  const { db, directory, audit } = options, hubId = validated(identifier, options.hubId);
  const binding = initialGroupPolicy(options.realm, options.generation), current = options.current, now = options.now ?? Date.now;
  if (directory.realm !== binding.realm) throw new HubGroupPolicyError("unavailable");
  const reads = options.reads ?? createHubDirectoryAdmission(current);
  const assert = (caller: () => boolean = () => true) => { if (current() !== true || caller() !== true) throw new HubGroupPolicyError("unavailable"); };
  const reader = createHubCanonicalPolicyReader({ db, hubId, realm: binding.realm, generation: binding.generation, current });
  const canonical = (): HubCanonicalPolicy => {
    try { return reader(); } catch { throw new HubGroupPolicyError("unavailable"); }
  };
  const read = (): HubGroupPolicy => {
    const value = canonical();
    if (value.kind !== "group") throw new HubGroupPolicyError("unavailable");
    return value.policy;
  };
  const root = options.roles ? validated(person, options.roles.root) : null;
  const roleClock = options.roles?.assertAuthorizationTime.bind(options.roles);
  const eligibilityMethod = directory.checkEligibility, groupsMethod = directory.readPolicyGroups;
  const clockFence = options.roles?.clock ?? createHubRoleClockFence();
  const authorizationPolicy = (): HubCanonicalPolicy => {
    const selected = canonical();
    if (selected.kind === "roles") {
      if (!root || root.realm !== binding.realm || !roleClock || directory.realm !== binding.realm
        || directory.checkEligibility !== eligibilityMethod || directory.readPolicyGroups !== groupsMethod) throw new HubGroupPolicyError("unavailable");
      if (!clockFence.observe(now())) throw new HubGroupPolicyError("unavailable");
      const result: unknown = roleClock();
      if (result && typeof (result as { then?: unknown }).then === "function") {
        void Promise.resolve(result).catch(() => undefined); throw new HubGroupPolicyError("unavailable");
      }
      if (canonical().raw !== selected.raw) throw new HubGroupPolicyError("conflict");
    }
    return selected;
  };
  const operational = () => authorizationPolicy().policy;
  const image = (p: HubOperationalPolicy) => imageOf(p, clockFence.steps);
  const evaluate = (p: HubOperationalPolicy, who: PersonKey, cap: GroupCapability, facts: RolePersonFacts): HubSelfUseDecision => {
    const teams = readAllowedListTeams(db, p), memberships = teams.memberships(who);
    const evaluated = "rolesActive" in p ? evaluateRolePolicy(p,who,cap,null,{subject:facts,teams:memberships},now(),root!)
      : evaluateGroupPolicy(p,who,cap,facts,memberships);
    // Prism (#4805): a decision made from AD group facts ends when those facts reach the 13-hour bound; every later use
    // (assertHubSelfUseDecisionCurrent) refuses it after that, as a grant proof and a room-creation permit do.
    const until = facts.kind === "complete" ? facts.observedAt + HUB_ELIGIBILITY_STALE_MS : null;
    const prior = "nextExpiry" in evaluated ? evaluated.nextExpiry : null;
    const result = until === null || (prior !== null && prior <= until) ? evaluated
      : Object.freeze({ ...evaluated, nextExpiry: until }) as HubSelfUseDecision;
    // M-5955: a role decision from before the clock stepped back stays refused, also once the clock has caught up.
    const steps = "rolesActive" in p ? clockFence.steps : null;
    if (p.teams?.length || steps !== null) decisionFences.set(result, () => {
      if (steps !== null && clockFence.steps !== steps) throw new HubGroupPolicyError("conflict");
      if (!p.teams?.length) return;
      assert(); if (readAllowedListTeams(db, p).image !== teams.image) throw new HubGroupPolicyError("conflict");
    });
    return result;
  };
  const groupRules = (p: HubOperationalPolicy, caps: readonly GroupCapability[], at: number) => "rolesActive" in p
    ? p.assignments.flatMap(a => a.subject.kind === "group" && a.startsAt <= at && (a.expiresAt === null || a.expiresAt > at)
        && p.roles.find(r => r.id === a.roleId)!.permissions.some(c => caps.includes(c as GroupCapability)) ? [a.subject] : [])
    : p.groups.filter(rule => rule.allow.some(cap => caps.includes(cap)));
  const needsGroupsFor = (p: HubOperationalPolicy, selected: readonly unknown[]) => selected.length > 0 || !("rolesActive" in p) && !eligibilityMethod;
  /** M-4150: only a check that will read the directory itself takes a directory slot; the kept answer needs none. `at` is
   * the same instant observe() selects its rules at (Fable, #4802), so a slot decision and the read always agree. */
  const readsLive = (p: HubOperationalPolicy, caps: readonly GroupCapability[], at: number, fresh = false) =>
    p.state === "enabled" && (fresh || (needsGroupsFor(p, groupRules(p, caps, at)) ? !options.keptGroups : !options.keptEligibility));
  const observe = async (p: HubOperationalPolicy, who: PersonKey, caps: readonly GroupCapability[], at: number, fresh = false): Promise<RolePersonFacts> => {
    if (p.state !== "enabled") return { kind: "unknown" };
    const started = now(); let facts: RolePersonFacts = { kind: "unknown" };
    const selected = groupRules(p, caps, at);
    const needsGroups = needsGroupsFor(p, selected);
    const keptGroups = fresh ? undefined : options.keptGroups, keptEligibility = fresh ? undefined : options.keptEligibility;
    try {
      if (needsGroups && directory.groupPolicy === "ad-direct-guid" && groupsMethod) {
        const nested = selected.filter(rule => rule.includeNested).map(rule => rule.group.objectId);
        const key = Object.freeze({ ...who });
        facts = keptGroups ? await keptGroups(key, nested)
          : nested.length ? await groupsMethod.call(directory, key, nested) : await groupsMethod.call(directory, key);
      }
      else if (!needsGroups && (keptEligibility || eligibilityMethod)) {
        const result = keptEligibility ? await keptEligibility(Object.freeze({ ...who })) : await eligibilityMethod.call(directory, Object.freeze({ ...who }));
        facts = result.eligible === true ? { kind: "eligible", person: validated(person, result.person.key), observedAt: now() }
          : result.eligible === false && (result.reason === "gone" || result.reason === "disabled")
            ? { kind: "ineligible", person: who, reason: result.reason, observedAt: now() } : { kind: "unknown" };
      }
    } catch (error) {
      if (error instanceof HubGroupReadOverload) throw error;   // M-4150: a busy directory behind the kept answer is still "busy"
      /* Unknown never supplies negative authority. */
    }
    // Prism (#4802): a kept answer is read-only here (HubCore recorded every directory answer it read).
    const fromKept = needsGroups ? !!keptGroups : !!keptEligibility;   // M-4150 B: kept group facts too
    if (facts.kind === "ineligible" && !fromKept) { try { options.onIneligible?.(who); } catch { /* the decision stands either way */ } }
    const snapshot = snapshotRolePersonFacts(facts, who, now());
    // M-4150 B (a deliberate change, called out for review): kept group facts carry the time they were read, up to 13 h
    // ago (HubCore.keptGroups reads anything older first). A live read must still be observed after this check started.
    const oldest = needsGroups && keptGroups ? started - HUB_ELIGIBILITY_STALE_MS : started;
    return snapshot && snapshot.observedAt >= oldest ? snapshot : { kind: "unknown" };
  };
  const context = (input: GroupCheckContext) => ({ requestId: validated(identifier, input.requestId),
    resource: validated(resources, input.resource ?? {}), current: input.current, fresh: input.fresh === true });
  const record = (actor: HubAuditRecord["actor"], action: string, result: HubAuditRecord["result"], p: HubOperationalPolicy, ctx: ReturnType<typeof context>, payload: unknown) => {
    const id = randomUUID(), at = now(), body = JSON.stringify({ ...ctx.resource, generation: binding.generation, policyRevision: p.revision, payload });
    const { revision: _resourceRevision, ...resourceIds } = ctx.resource;
    const output: unknown = audit.appendInTransaction({ id, sequence: 0, at, requestId: ctx.requestId, actor, action, result, policyVersion: p.revision,
      ...resourceIds, reasonCode: createHash("sha256").update(body).digest("hex") }, db);
    if (output && (typeof output === "object" || typeof output === "function") && typeof (output as { then?: unknown }).then === "function") {
      try { (output as PromiseLike<unknown>).then(undefined, () => undefined); } catch { /* refused either way */ }
      throw new HubGroupPolicyError("audit");
    }
    assert(ctx.current);
    db.prepare("INSERT INTO hub_group_events VALUES(?, ?, ?)").run(id, body, at);
  };
  canonical(); // Missing/corrupt state is not an excuse to restore permissive legacy behavior.
  return { read, canonical, authorizationPolicy, clockSteps: () => clockFence.steps, async withDirectoryRead<T>(subject: PersonKey, read: () => Promise<T>): Promise<T> {
    const who = validated(person, subject); assert();
    return reads.withDirectoryRead(who, read);
  }, async resolveEnrolmentGroup(subject, group, dn, incoming) {
    const target = validated(person, group), who = validated(person, subject), ctx = context(incoming), before = image(operational()); assert(ctx.current);
    if (target.realm !== binding.realm || directory.groupPolicy !== "ad-direct-guid" || !directory.resolvePolicyGroup) return false;
    return this.withDirectoryRead(who, async () => {
      let result; try { result = await directory.resolvePolicyGroup!(dn); } catch { return false; }
      assert(ctx.current); if (image(operational()) !== before) throw new HubGroupPolicyError("conflict");
      return result.ok && result.group.key.realm === target.realm && result.group.key.objectId === target.objectId && result.group.dn.toLowerCase() === dn.toLowerCase();
    });
  }, async checkEnrolmentGroup(subject, group, incoming) {
    const who = validated(person, subject), target = validated(person, group), ctx = context(incoming), before = image(operational());
    assert(ctx.current);
    if (who.realm !== binding.realm || target.realm !== binding.realm || directory.groupPolicy !== "ad-direct-guid") return false;
    // withDirectoryRead owns physical admission. An overload remains retryable, not an authoritative scope refusal.
    return this.withDirectoryRead(who, async () => {
      const started = now(); let facts: PolicyGroupFacts;
      try { facts = await directory.readPolicyGroups?.(Object.freeze({ ...who })) ?? { kind: "unknown" }; } catch { facts = { kind: "unknown" }; }
      assert(ctx.current); if (image(operational()) !== before) throw new HubGroupPolicyError("conflict");
      return facts.kind === "complete" && facts.person.realm === who.realm && facts.person.objectId === who.objectId
        && Number.isSafeInteger(facts.observedAt) && facts.observedAt >= started && facts.observedAt <= now()
        && Array.isArray(facts.groups) && facts.groups.length <= 256 && facts.groups.every(id => uuid.safeParse(id).success)
        && facts.groups.includes(target.objectId);
    });
  }, replace(input, actor, incoming) {
    const next = parseGroupPolicy(input), who = validated(person, actor), ctx = context(incoming);
    // Removing the last new subject restores the legacy strict policy format, including stored JSON.
    if (next.teams?.length === 0) delete next.teams;
    if (next.people?.length === 0) delete next.people;
    if (who.realm !== binding.realm || next.realm !== binding.realm || next.generation !== binding.generation) throw new HubGroupPolicyError("invalid");
    if ((next.state === "enabled" || next.groups.length > 0) && directory.groupPolicy !== "ad-direct-guid") throw new HubGroupPolicyError("unsupported");
    return db.transaction(() => {
      assert(ctx.current);
      const before = read();
      if (before.revision !== next.revision || before.revision === Number.MAX_SAFE_INTEGER) throw new HubGroupPolicyError("conflict");
      if ((before.state !== "never-enabled" && next.state === "never-enabled") || (before.state === "never-enabled" && next.state === "suspended")) throw new HubGroupPolicyError("invalid");
      if (JSON.stringify(before) === JSON.stringify(next)) return before;
      const saved = { ...next, revision: before.revision + 1 };
      record({ kind: "person", person: who }, "group-policy.changed", "completed", saved, ctx, saved);
      const updated = db.prepare("UPDATE hub_group_policy SET body=? WHERE singleton=1 AND hub_id=? AND body=?").run(JSON.stringify(saved), hubId, JSON.stringify(before));
      if (updated.changes !== 1) throw new HubGroupPolicyError("conflict");
      return saved;
    }).immediate();
  }, async check(subject, capability, incoming, omitAllowedAudit) {
    const who = validated(person, subject), cap = parseGroupCapability(capability), ctx = context(incoming);
    assert(ctx.current); const before = operational(), started = image(before);
    if (before.state === "never-enabled") return evaluate(before, who, cap, { kind: "unknown" });
    const at = now(), observed = (work: () => Promise<HubSelfUseDecision>) => readsLive(before, [cap], at, ctx.fresh) ? this.withDirectoryRead(who, work) : work();
    return observed(async () => {
      const facts = await observe(before, who, [cap], at, ctx.fresh); assert(ctx.current);
      return db.transaction(() => {
        assert(ctx.current); const p = operational();
        if (image(p) !== started) throw new HubGroupPolicyError("conflict");
        const decision = evaluate(p, who, cap, facts);
        if (decision.outcome === "allow" && !ctx.fresh && omitAllowedAudit?.() === true) {
          assert(ctx.current);
        } else {
          record({ kind: "person", person: who }, `group-policy.${cap.replaceAll("_", "-")}`, decision.outcome === "allow" ? "allowed" : decision.outcome === "unknown" ? "held" : "denied", p, ctx,
            { person: who, capability: cap, ...decision });
        }
        if (image(operational()) !== started) throw new HubGroupPolicyError("conflict");
        assertHubSelfUseDecisionCurrent(decision, now()); return decision;
      }).immediate();
    });
  }, describeKept(subject, peek) {
    const who = validated(person, subject), p = operational();
    const memberships = readAllowedListTeams(db, p).memberships(who);
    let facts: RolePersonFacts = { kind: "unknown" };
    if (p.state === "enabled") {
      const selected = groupRules(p, GROUP_CAPABILITIES, now());
      if (needsGroupsFor(p, selected)) {
        if (directory.groupPolicy === "ad-direct-guid" && groupsMethod) facts = peek.groups(Object.freeze({ ...who }), selected.filter(rule => rule.includeNested).map(rule => rule.group.objectId));
      } else {
        const result = peek.eligibility(Object.freeze({ ...who }));
        facts = result.eligible === true ? { kind: "eligible", person: who, observedAt: now() }
          : result.reason === "disabled" ? { kind: "ineligible", person: who, reason: "disabled", observedAt: now() } : { kind: "unknown" };
      }
    }
    const snapshot = snapshotRolePersonFacts(facts, who, now()) ?? { kind: "unknown" as const };
    const decisions = Object.freeze(Object.fromEntries(GROUP_CAPABILITIES.map(cap => [cap, evaluate(p, who, cap, snapshot)]))) as Readonly<Record<GroupCapability, HubSelfUseDecision>>;
    return Object.freeze({ policy: p, decisions, teams: Object.freeze([...memberships]), facts: snapshot.kind });
  }, async describe(subject, incoming) {
    const who = validated(person, subject), ctx = context(incoming);
    assert(ctx.current); const before = operational(), started = image(before);
    const all = (p: HubOperationalPolicy, facts: RolePersonFacts) => Object.freeze(Object.fromEntries(GROUP_CAPABILITIES.map(cap => [cap, evaluate(p, who, cap, facts)]))) as Readonly<Record<GroupCapability, HubSelfUseDecision>>;
    if (before.state === "never-enabled") return Object.freeze({ policy: before, decisions: all(before, { kind: "unknown" }) });
    const at = now(), observed = <T>(work: () => Promise<T>) => readsLive(before, GROUP_CAPABILITIES, at) ? this.withDirectoryRead(who, work) : work();
    return observed(async () => {
      const facts = await observe(before, who, GROUP_CAPABILITIES, at); assert(ctx.current);
      const p = operational();
      return Object.freeze({ policy: p, decisions: all(p, image(p) === started ? facts : { kind: "unknown" }) });
    });
  } };
}
