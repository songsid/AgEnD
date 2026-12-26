/** Internal action permits. No routes, startup migrations or enable switch are installed by this module. */
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { HubAuditStore } from "../audit/index.js";
import type { HubActor, PersonKey } from "../types.js";
import { enrolmentScope, type EnrolmentScope } from "../enrolment-code.js";
import type { Eligibility, HubDirectory } from "../directory/types.js";
import { personKeyString } from "../identity.js";
import { identifier, person, uuid, validated } from "../validation.js";
import type { HubManagementAuthority, HubJoinIssuerPermit } from "../roles/authority.js";
import { createHubGroupResources, HubGroupEnrollmentRefusal, parseHubGroupResource, type HubGroupResource, type HubGroupResourceView } from "./resources.js";
import { assertHubSelfUseDecisionCurrent, readHubOperationalPolicy, type HubSelfUseDecision, HubGroupPolicyError, type GroupCheckContext, type HubGroupPolicyBinding, type HubGroupPolicyStore } from "./store.js";

export class HubGroupAuthorizationError extends HubGroupPolicyError {
  /** `switchedOff`: group permissions are off for the whole Hub (they come back as they were), not a decision about this person. */
  constructor(readonly reason: "denied" | "held" | "resume-required" | "repair-required", readonly switchedOff = false) { super("unavailable"); }
}
/** Feedback only after the authenticated owner's exact group-scope check. */
export class HubCodeScopeRefusal extends HubGroupAuthorizationError {
  constructor() { super("denied"); }
}
/** An operation must assert again immediately before committing, dispatching or disclosing protected data. */
export interface HubGroupPermit {
  readonly source: "legacy" | "manual" | "group" | "code";
  assertCurrent(): void;
}
/** Commit in the same transaction as the actual new fleet/publication, after ordinary consent/quota checks. */
export interface HubGroupEnrollmentPermit extends HubGroupPermit {
  readonly maxFleets: number;
  commit(database: Database.Database): void;
}
export interface HubGroupAuthorizationOptions {
  db: Database.Database;
  administrator: PersonKey;
  /** Lazy: a repair-required never-enabled binding must not construct/read the strict mismatched store. */
  /** Stable per composition generation. Replacing the store invalidates outstanding permits. */
  policy(): HubGroupPolicyStore;
  binding(): HubGroupPolicyBinding;
  audit: Pick<HubAuditStore, "appendInTransaction">;
  /** Server/composition lifetime only; per-request/session/link fences belong in the context. */
  current(): boolean;
  version(): number;
  /** Must synchronously advance the transport version on db in this same transaction; no socket effects. */
  advanceAuthorization(db: Database.Database, resource: HubGroupResource): void;
  /** Synchronous socket refresh only after the resource transaction returns successfully. */
  refreshAuthorization(): void;
  now?: () => number;
  directory?: Pick<HubDirectory, "checkEligibility">;
  /** M-4143: told of a definitive "not eligible" ("gone"/"disabled") the directory gave a check here. Must not throw. */
  onIneligible?(person: PersonKey): void;
  /** M-4150: the owner's kept directory answer (HubCore.keptEligibility); read instead of the directory, with no directory slot. */
  keptEligibility?(person: PersonKey): Promise<Eligibility>;
  /** Current issuer permission before first issuance; exact committed redelivery is checked by its owning service first. */
  management?: Pick<HubManagementAuthority, "requireJoinIssuer">;
  /** Mounted callers require hub.admin before resuming, including in group mode. */
  roleAdministrators?: boolean;
}
function synchronous(result: unknown): void {
  if (result && typeof (result as { then?: unknown }).then === "function") {
    void Promise.resolve(result).catch(() => undefined); throw new HubGroupPolicyError("audit");
  }
}
export function createHubGroupAuthorization(options: HubGroupAuthorizationOptions) {
  const roleAdministrators = options.roleAdministrators === true;
  const { db, policy: policyOf, binding: bindingOf, audit, current, version: versionOf,
    advanceAuthorization, refreshAuthorization, now } = options;
  const administrator = validated(person, options.administrator);
  let closed = false;
  const alive = () => !closed && current() === true;
  const assert = (caller: () => boolean) => {
    if (!alive() || caller() !== true) throw new HubGroupPolicyError("unavailable");
  };
  const version = () => {
    const value = versionOf();
    if (!Number.isSafeInteger(value) || value < 0) throw new HubGroupPolicyError("unavailable");
    return value;
  };
  const capture = (incoming: GroupCheckContext) => {
    const caller = incoming.current.bind(incoming);
    return { requestId: validated(identifier, incoming.requestId), current: () => alive() && caller() === true,
      ...(incoming.resource ? { resource: { ...incoming.resource } } : {}), ...(incoming.fresh === true ? { fresh: true as const } : {}),
      ...(incoming.listingRead === true ? { listingRead: true as const } : {}) };
  };
  const issuer = async (who: PersonKey, ctx: GroupCheckContext): Promise<HubJoinIssuerPermit> => {
    if (options.management) return options.management.requireJoinIssuer(who, ctx);
    // Legacy injected drivers retain only the existing configured-root path.
    if (personKeyString(who) !== personKeyString(administrator)) throw new HubGroupAuthorizationError("denied");
    return { approvedBy: who, source: "legacy", assertCurrent() { assert(ctx.current); } };
  };
  const sameRow = (a: HubGroupResourceView | null, b: HubGroupResourceView) => a !== null
    && a.state === "active" && a.revision === b.revision && a.source === b.source
    && JSON.stringify(a.resource) === JSON.stringify(b.resource) && JSON.stringify(a.code) === JSON.stringify(b.code);

  const run = async (input: HubGroupResource, incoming: GroupCheckContext,
    operation: "check" | "enroll" | "resume" | "asker", requireAdmin?: () => Promise<HubActor>): Promise<HubGroupPermit> => {
    // Capture caller-owned inputs and callbacks before any directory or administrator await.
    const resource = parseHubGroupResource(input), ctx = capture(incoming);
    assert(ctx.current);
    if (resource.kind === "asker" && (resource.id !== resource.owner.objectId || resource.revision !== 1)) throw new HubGroupPolicyError("invalid");
    if (resource.owner.realm !== administrator.realm) throw new HubGroupAuthorizationError("denied");
    const epoch = version();
    if (db.inTransaction) throw new HubGroupPolicyError("invalid"); // Never hold an outer SQL transaction across LDAP.
    const binding = bindingOf();
    if (binding.kind !== "ready") {
      if (resource.kind === "fleet" && (db.prepare("SELECT source FROM hub_group_resources WHERE resource_key=?").get(JSON.stringify([resource.kind, resource.id, resource.revision])) as { source: string } | undefined)?.source === "code") throw new HubGroupAuthorizationError("repair-required");
      if (binding.kind !== "repair-required" || !binding.legacy || operation === "resume") throw new HubGroupAuthorizationError("repair-required");
      const fingerprint = binding.fingerprint;
      if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint)) throw new HubGroupAuthorizationError("repair-required");
      return Object.freeze({ source: "legacy" as const, assertCurrent() {
        assert(ctx.current); const next = bindingOf();
        if (next.kind !== "repair-required" || !next.legacy || next.fingerprint !== fingerprint || version() !== epoch) throw new HubGroupPolicyError("conflict");
      } });
    }
    const policy = policyOf(), before = readHubOperationalPolicy(policy), serializedPolicy = JSON.stringify(before);
    let selfUseDecision: HubSelfUseDecision | undefined, retired = false;
    if (before.realm !== administrator.realm) throw new HubGroupPolicyError("unavailable");
    const policyCurrent = () => {
      try {
        if (retired) throw new HubGroupPolicyError("conflict");
        assert(ctx.current); assertHubSelfUseDecisionCurrent(selfUseDecision, now?.() ?? Date.now());
        if (bindingOf().kind !== "ready" || policyOf() !== policy || JSON.stringify(readHubOperationalPolicy(policy)) !== serializedPolicy) throw new HubGroupPolicyError("conflict");
      } catch (error) { retired = true; throw error; }
    };
    const retainedSource = operation === "check" || operation === "resume" ? (db.prepare("SELECT source FROM hub_group_resources WHERE resource_key=?")
      .get(JSON.stringify([resource.kind, resource.id, resource.revision])) as { source: string } | undefined)?.source : undefined;
    // Code approval survives policy enablement state; explicit resume still takes every administrator/eligibility fence below.
    const retainedApproval = retainedSource === "code" || operation === "check" && retainedSource === "manual";
    if (before.state === "never-enabled" && !retainedApproval) {
      if (operation === "resume") throw new HubGroupPolicyError("invalid");
      return Object.freeze({ source: "legacy" as const, assertCurrent() {
        policyCurrent(); if (version() !== epoch) throw new HubGroupPolicyError("conflict");
      } });
    }
    let actor: PersonKey | undefined;
    if (operation === "resume") {
      if (!requireAdmin) throw new HubGroupPolicyError("invalid");
      const authenticated = await requireAdmin();
      policyCurrent();
      if (authenticated.kind !== "directory")throw new HubGroupAuthorizationError("denied");
      const who=validated(person,authenticated.person);
      if (who.realm !== administrator.realm || !roleAdministrators && personKeyString(who) !== personKeyString(administrator)) throw new HubGroupAuthorizationError("denied");
      actor = { ...who };
      if (version() !== epoch) throw new HubGroupPolicyError("conflict");
    }
    let invalidated = false;
    const resources = createHubGroupResources({ db, policy, audit, current: alive, now, directory: options.directory, onIneligible: options.onIneligible, keptEligibility: options.keptEligibility, invalidate(tx, changed) {
      if (tx !== db || !db.inTransaction) throw new HubGroupPolicyError("invalid");
      const previous = version();
      // A resume may advance only its captured epoch. This check is inside the lifecycle
      // transaction: a raced membership read or reentrant audit rolls back the pending broadening.
      if (operation === "resume" && previous !== epoch) throw new HubGroupPolicyError("conflict");
      synchronous(advanceAuthorization(tx, parseHubGroupResource(changed)));
      if (version() <= previous) throw new HubGroupPolicyError("unavailable");
      invalidated = true;
    } });
    let outcome: "allow" | "deny" | "held" | "resume-required";
    if (operation === "asker" && !resources.read(resource)) {
      // Only canonical asker provenance is created on first use. Fleet/exposure enrollment
      // remains the explicit owner-consent path; it can never be inferred from a question.
      try { await resources.register(resource, ctx); }
      catch (error) {
        // Two first actions can race. A newly present row must pass another fresh check;
        // neither a conflict nor a previous positive result stands in for that check.
        if (error instanceof HubGroupEnrollmentRefusal) throw new HubGroupAuthorizationError(error.outcome, before.state === "suspended");
        if (!(error instanceof HubGroupPolicyError) || error.code !== "conflict" || !resources.read(resource)) throw error;
      }
      const checked = await resources.check(resource, { ...ctx, listingRead: undefined }); outcome = checked.outcome; selfUseDecision = checked.decision;
    } else if (operation === "enroll") {
      selfUseDecision = await resources.register(resource, ctx); outcome = "allow";
    } else {
      const decision = actor ? await resources.resume(resource, actor, ctx) : await resources.check(resource, ctx);
      outcome = decision.outcome; selfUseDecision = decision.decision;
    }
    // No finally refresh: a thrown/audit-failed transaction never publishes an authorization refresh.
    if (invalidated) {
      if (db.inTransaction) throw new HubGroupPolicyError("invalid");
      synchronous(refreshAuthorization());
    }
    if (outcome !== "allow") throw new HubGroupAuthorizationError(outcome === "deny" ? "denied" : outcome, before.state === "suspended");
    policyCurrent();
    const permittedVersion = version();
    if (!invalidated && permittedVersion !== epoch) throw new HubGroupPolicyError("conflict");
    const record = resources.read(resource);
    if (!record || record.state !== "active") throw new HubGroupPolicyError("conflict");
    return Object.freeze({ source: record.source, assertCurrent() {
      policyCurrent();
      if (version() !== permittedVersion || !sameRow(resources.read(resource), record)) throw new HubGroupPolicyError("conflict");
    } });
  };
  return {
    /** New automatic/manual issuance needs fresh immutable-owner eligibility before any underlying Fleet exists.
     * Share the policy's physical 4/person,32/total directory pool; a permit is only a final synchronous fence. */
    async prepareOwnerEligibility(input: PersonKey, incoming: GroupCheckContext) {
      const owner = validated(person, input), ctx = capture(incoming); assert(ctx.current);
      if (owner.realm !== administrator.realm || !options.directory) throw new HubGroupAuthorizationError("denied");
      const policy = policyOf(), image = JSON.stringify(readHubOperationalPolicy(policy)), binding = JSON.stringify(bindingOf()), epoch = version();
      const assertCurrent = () => { assert(ctx.current);
        if (policyOf() !== policy || JSON.stringify(readHubOperationalPolicy(policy)) !== image || JSON.stringify(bindingOf()) !== binding || version() !== epoch)
          throw new HubGroupPolicyError("conflict");
      };
      // M-4150: issuance stays a fresh directory read (not the kept answer): it creates a credential, rarely.
      const result = await policy.withDirectoryRead(owner, () => options.directory!.checkEligibility(Object.freeze({ ...owner })));
      if (!result.eligible && result.reason !== "unavailable") { try { options.onIneligible?.(owner); } catch { /* denied either way */ } }
      assertCurrent();
      if (!result.eligible) throw new HubGroupAuthorizationError(result.reason === "unavailable" ? "held" : "denied");
      if (personKeyString(result.person.key) !== personKeyString(owner)) throw new HubGroupAuthorizationError("denied");
      return Object.freeze({ assertCurrent });
    },
    /** Display-only exact lifecycle projection: no directory read, allowance, audit or provenance mutation. */
    resourceState(input: HubGroupResource) {
      const resource = parseHubGroupResource(input); assert(() => true);
      if (resource.owner.realm !== administrator.realm || bindingOf().kind !== "ready") throw new HubGroupPolicyError("unavailable");
      const resources = createHubGroupResources({ db, policy: policyOf(), audit, current: alive, now }), row = resources.read(resource);
      return row ? Object.freeze({ source: row.source, state: row.state, revision: row.revision }) : null;
    },
    asker(input: PersonKey, ctx: GroupCheckContext) {
      const owner = validated(person, input);
      return run({ kind: "asker", id: owner.objectId, revision: 1, owner }, ctx, "asker");
    },
    check(resource: HubGroupResource, ctx: GroupCheckContext) { return run(resource, ctx, "check"); },
    /** Only after ordinary owner/local-consent/grant/quota checks; this creates provenance, not the actual resource. */
    enroll(resource: HubGroupResource, ctx: GroupCheckContext) { return run(resource, ctx, "enroll"); },
    /** No provenance before the actual-resource transaction. A commit attempt is consumed even if its transaction rolls back. */
    async prepareEnrollment(input: HubGroupResource, incoming: GroupCheckContext): Promise<HubGroupEnrollmentPermit> {
      const resource = parseHubGroupResource(input), ctx = capture(incoming);
      if (resource.kind === "asker") throw new HubGroupPolicyError("invalid"); // Canonical first-use askers use asker().
      assert(ctx.current);
      if (resource.owner.realm !== administrator.realm) throw new HubGroupAuthorizationError("denied");
      const epoch = version();
      if (db.inTransaction) throw new HubGroupPolicyError("invalid");
      // Legacy/repair behavior is identical to current action permits and creates no provenance.
      const selectedBinding = bindingOf();
      if (selectedBinding.kind !== "ready" || readHubOperationalPolicy(policyOf()).state === "never-enabled") {
        const legacy = await run(resource, ctx, "enroll");
        let used = false;
        return Object.freeze({ ...legacy, maxFleets: 0, commit(database: Database.Database) {
          if (database !== db || !db.inTransaction || used) throw new HubGroupPolicyError("invalid");
          used = true; legacy.assertCurrent();
        } });
      }
      const policy = policyOf(), before = readHubOperationalPolicy(policy), serialized = JSON.stringify(before);
      if (before.realm !== administrator.realm) throw new HubGroupPolicyError("unavailable");
      const assertPreparation = () => {
        assert(ctx.current);
        if (bindingOf().kind !== "ready" || policyOf() !== policy || JSON.stringify(readHubOperationalPolicy(policy)) !== serialized || version() !== epoch) throw new HubGroupPolicyError("conflict");
      };
      assertPreparation();
      const resources = createHubGroupResources({ db, policy, audit, current: alive, now });
      const prepared = await resources.prepareRegistration(resource, { ...ctx, current: () => {
        try { assertPreparation(); return true; } catch { return false; }
      } });
      let retired = false;
      const assertPrepared = () => {
        try {
          if (retired) throw new HubGroupPolicyError("conflict");
          assertPreparation(); assertHubSelfUseDecisionCurrent(prepared.decision, now?.() ?? Date.now());
        } catch (error) { retired = true; throw error; }
      };
      assertPrepared(); let committed: HubGroupResourceView | null = null;
      return Object.freeze({ source: "group", maxFleets: prepared.decision.maxFleets,
        assertCurrent() {
          assertPrepared(); const row = resources.read(resource);
          if (committed ? !sameRow(row, committed) : row !== null) throw new HubGroupPolicyError("conflict");
        },
        commit(database: Database.Database) {
          assertPrepared(); prepared.commit(database); committed = resources.read(resource);
          if (!committed || committed.state !== "active") throw new HubGroupPolicyError("conflict");
          assertPrepared();
        },
      });
    },
    /** Only the real pairing service's persisted authenticated approval may select this issuer. */
    async prepareManualEnrollment(input: HubGroupResource, confirmedBy: PersonKey, incoming: GroupCheckContext): Promise<HubGroupEnrollmentPermit> {
      const resource = parseHubGroupResource(input), actor = validated(person, confirmedBy), ctx = capture(incoming);
      assert(ctx.current);
      if (db.inTransaction || resource.kind !== "fleet"
        || resource.owner.realm !== administrator.realm) throw new HubGroupAuthorizationError("denied");
      const approval = await issuer(actor, ctx); approval.assertCurrent();
      if (bindingOf().kind !== "ready") {
        // Intact never-enabled generation repair must not take the ordinary admin pairing path down.
        // The actual pairing still records the exact approver; no mismatched strict group store is opened.
        const legacy = await run(resource, ctx, "enroll"); let used = false;
        return Object.freeze({ ...legacy, maxFleets: 0, assertCurrent() { approval.assertCurrent(); legacy.assertCurrent(); }, commit(database: Database.Database) {
          if (database !== db || !db.inTransaction || used) throw new HubGroupPolicyError("invalid");
          used = true; approval.assertCurrent(); legacy.assertCurrent();
        } });
      }
      const epoch = version(), policy = policyOf(), image = JSON.stringify(readHubOperationalPolicy(policy));
      const assertPreparation = () => {
        assert(ctx.current); approval.assertCurrent();
        if (bindingOf().kind !== "ready" || policyOf() !== policy || JSON.stringify(readHubOperationalPolicy(policy)) !== image || version() !== epoch) throw new HubGroupPolicyError("conflict");
      };
      if (readHubOperationalPolicy(policy).realm !== administrator.realm) throw new HubGroupAuthorizationError("denied");
      const resources = createHubGroupResources({ db, policy, audit, current: alive, now });
      const prepared = resources.prepareManualRegistration(resource, actor, { ...ctx, current: () => {
        try { assertPreparation(); return true; } catch { return false; }
      } });
      let committed: HubGroupResourceView | null = null;
      return Object.freeze({ source: "manual", maxFleets: 0, assertCurrent() {
        assertPreparation(); const row = resources.read(resource);
        if (committed ? !sameRow(row, committed) : row !== null) throw new HubGroupPolicyError("conflict");
      }, commit(database: Database.Database) {
        assertPreparation(); prepared.commit(database); committed = resources.read(resource);
        if (!committed || committed.source !== "manual" || committed.state !== "active") throw new HubGroupPolicyError("conflict");
        assertPreparation();
      } });
    },
    async validateCodeScope(input: EnrolmentScope, incoming: GroupCheckContext, acting: PersonKey = administrator) {
      const scope = validated(enrolmentScope, input), subject = validated(person, acting), ctx = capture(incoming); assert(ctx.current);
      if (db.inTransaction || subject.realm !== administrator.realm || bindingOf().kind !== "ready") throw new HubGroupAuthorizationError("denied");
      const policy = policyOf(), image = JSON.stringify(readHubOperationalPolicy(policy)), epoch = version();
      const assertCurrent = () => { assert(ctx.current); if (bindingOf().kind !== "ready" || policyOf() !== policy || JSON.stringify(readHubOperationalPolicy(policy)) !== image || version() !== epoch) throw new HubGroupPolicyError("conflict"); };
      if (scope.kind === "group" && (!policy.resolveEnrolmentGroup || !await policy.resolveEnrolmentGroup(subject, { realm: scope.realm, objectId: scope.objectId }, scope.dn, ctx))) throw new HubGroupAuthorizationError("denied");
      assertCurrent(); return { assertCurrent };
    },
    async prepareCodeEnrollment(input: HubGroupResource, inputGrant: { codeId: string; approvedBy: PersonKey; scope: EnrolmentScope; perPersonFleets: number }, incoming: GroupCheckContext): Promise<HubGroupEnrollmentPermit> {
      const resource = parseHubGroupResource(input), ctx = capture(incoming), grant = { codeId: validated(uuid, inputGrant.codeId),
        approvedBy: validated(person, inputGrant.approvedBy), scope: validated(enrolmentScope, inputGrant.scope), perPersonFleets: inputGrant.perPersonFleets };
      assert(ctx.current);
      if (db.inTransaction || resource.kind !== "fleet"
        || resource.owner.realm !== administrator.realm || !Number.isInteger(grant.perPersonFleets) || grant.perPersonFleets < 1 || grant.perPersonFleets > 8
        || bindingOf().kind !== "ready") throw new HubGroupAuthorizationError("denied");
      const approval = await issuer(grant.approvedBy, ctx); approval.assertCurrent();
      const epoch = version(), policy = policyOf(), image = JSON.stringify(readHubOperationalPolicy(policy));
      const assertPreparation = () => { assert(ctx.current); approval.assertCurrent();
        if (bindingOf().kind !== "ready" || policyOf() !== policy || JSON.stringify(readHubOperationalPolicy(policy)) !== image || version() !== epoch) throw new HubGroupPolicyError("conflict");
      };
      if (readHubOperationalPolicy(policy).realm !== administrator.realm) throw new HubGroupAuthorizationError("denied");
      if (grant.scope.kind === "group" && (!policy.checkEnrolmentGroup || !await policy.checkEnrolmentGroup(resource.owner,
        { realm: grant.scope.realm, objectId: grant.scope.objectId }, ctx))) throw new HubCodeScopeRefusal();
      assertPreparation();
      const resources = createHubGroupResources({ db, policy, audit, current: alive, now });
      const prepared = resources.prepareCodeRegistration(resource, grant, { ...ctx, current: () => { try { assertPreparation(); return true; } catch { return false; } } });
      let committed: HubGroupResourceView | null = null;
      return Object.freeze({ source: "code", maxFleets: grant.perPersonFleets, assertCurrent() {
        assertPreparation(); const row = resources.read(resource); if (committed ? !sameRow(row, committed) : row !== null) throw new HubGroupPolicyError("conflict");
      }, commit(database: Database.Database) {
        assertPreparation(); prepared.commit(database); committed = resources.read(resource);
        if (!committed || committed.source !== "code" || committed.state !== "active") throw new HubGroupPolicyError("conflict"); assertPreparation();
      } });
    },
    resume(resource: HubGroupResource, ctx: GroupCheckContext & { requireAdmin(): Promise<HubActor> }) {
      const authenticate = ctx.requireAdmin.bind(ctx);
      return run(resource, ctx, "resume", authenticate);
    },
    /**
     * M-4227 (on upgrade, at startup before members connect): resumes the group records that switching group permissions
     * off suspended before this fix, as the audit proves. Does nothing while the binding is not ready or the policy was
     * never enabled. Returns how many it resumed.
     */
    repairSwitchedOff(): number {
      if (!alive() || db.inTransaction || bindingOf().kind !== "ready") return 0;
      const policy = policyOf();
      if (readHubOperationalPolicy(policy).state === "never-enabled") return 0;
      return createHubGroupResources({ db, policy, audit, current: alive, now })
        .repairSwitchedOff({ requestId: `group-switch-off-repair-${randomUUID()}`, current: () => true });
    },
    close(): void { closed = true; },
  };
}
export type HubGroupAuthorization = ReturnType<typeof createHubGroupAuthorization>;
