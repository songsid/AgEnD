/** Durable group-derived resource lifecycle. Internal only; this is not a consent or HTTP authority adapter. */
import { readHubSqlRow } from "../read-statement.js";
import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { HubMigration } from "../db.js";
import type { HubAuditStore } from "../audit/index.js";
import type { PersonKey } from "../types.js";
import type { Eligibility, HubDirectory } from "../directory/types.js";
import { personKeyString } from "../identity.js";
import { identifier, person, uuid, parseStrictJson, validated } from "../validation.js";
import { assertHubSelfUseDecisionCurrent, hubOperationalPolicyImage, readHubOperationalPolicy, type HubSelfUseDecision, HubGroupPolicyError, type GroupCheckContext, type HubGroupPolicyStore } from "./store.js";
import type { GroupCapability } from "./model.js";

const resourceSchema = z.strictObject({ kind: z.enum(["fleet", "exposure", "asker"]), id: identifier,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), owner: person });
export type HubGroupResource = z.infer<typeof resourceSchema>;
export function parseHubGroupResource(input: unknown): HubGroupResource { return validated(resourceSchema, input); }
const codeResourceSchema = resourceSchema.extend({ codeId: uuid, approvedBy: person });
export function parseStoredHubGroupResource(input: unknown, source: string) {
  if (source !== "code") return { resource: parseHubGroupResource(input) };
  const { codeId, approvedBy, ...resource } = validated(codeResourceSchema, input);
  if (resource.kind !== "fleet" || resource.owner.realm !== approvedBy.realm) throw new HubGroupPolicyError("unavailable");
  return { resource: parseHubGroupResource(resource), code: { codeId, approvedBy } };
}
const storedBody = (view: HubGroupResourceView) => JSON.stringify({ ...view.resource, ...view.code });
export interface HubGroupResourceView {
  resource: HubGroupResource; code?: { codeId: string; approvedBy: PersonKey }; source: "manual" | "group" | "code"; state: "active" | "suspended"; revision: number;
}
export interface HubGroupResourceDecision {
  outcome: "allow" | "deny" | "held" | "resume-required";
  decision?: HubSelfUseDecision;
}
/** Enrollment has no row to suspend; preserve authoritative deny versus uncertain read for its caller. */
export class HubGroupEnrollmentRefusal extends HubGroupPolicyError {
  constructor(readonly outcome: "denied" | "held") { super("unavailable"); }
}
export const HUB_GROUP_RESOURCES_MIGRATION: HubMigration = Object.freeze({ component: "s5-group-resources", version: 2, up(db: Database.Database) {
  const old = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='hub_group_resources'").get() as { sql: string } | undefined;
  if (old && !old.sql.includes("'code'")) db.exec("ALTER TABLE hub_group_resources RENAME TO hub_group_resources_v1");
  db.exec(`CREATE TABLE IF NOT EXISTS hub_group_resources(resource_key TEXT PRIMARY KEY, body TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('manual','group','code')), state TEXT NOT NULL CHECK(state IN ('active','suspended')),
    revision INTEGER NOT NULL CHECK(revision>0));
    CREATE TABLE IF NOT EXISTS hub_group_resource_events(id TEXT PRIMARY KEY REFERENCES hub_audit(id) ON DELETE CASCADE, body TEXT NOT NULL);`);
  if (old && !old.sql.includes("'code'")) db.exec("INSERT INTO hub_group_resources SELECT * FROM hub_group_resources_v1; DROP TABLE hub_group_resources_v1");
} });
const capability = (r: HubGroupResource): GroupCapability => r.kind === "fleet" ? "pair_fleet" : r.kind === "exposure" ? "publish_agents" : "ask_agents";
const keyOf = (r: HubGroupResource) => JSON.stringify([r.kind, r.id, r.revision]);
const snapshotContext = (ctx: GroupCheckContext) => ({ requestId: validated(identifier, ctx.requestId), current: ctx.current.bind(ctx),
  ...(ctx.fresh === true ? { fresh: true as const } : {}) });

export function createHubGroupResources(options: {
  db: Database.Database; policy: HubGroupPolicyStore; audit: Pick<HubAuditStore, "appendInTransaction">;
  current(): boolean; now?: () => number;
  directory?: Pick<HubDirectory, "checkEligibility">;
  /** M-4143: told of a definitive "not eligible" ("gone"/"disabled") for a resource's owner. Must not throw. */
  onIneligible?(person: PersonKey): void;
  /** M-4150: the owner's kept directory answer (HubCore.keptEligibility); read instead of the directory, with no directory slot. */
  keptEligibility?(person: PersonKey): Promise<Eligibility>;
  /** Synchronous same-DB authorization-version advance inside the lifecycle transaction, never socket I/O. */
  invalidate?(db: Database.Database, resource: HubGroupResource): void;
}) {
  const { db, policy, audit, current, invalidate } = options, now = options.now ?? Date.now;
  const assert = (ctx: ReturnType<typeof snapshotContext>) => {
    if (current() !== true || ctx.current() !== true) throw new HubGroupPolicyError("unavailable");
  };
  const capture = parseHubGroupResource;
  const row = (r: HubGroupResource): HubGroupResourceView | null => {
    const raw = readHubSqlRow(db, "SELECT body, source, state, revision FROM hub_group_resources WHERE resource_key=?", keyOf(r)) as
      { body: string; source: "manual" | "group" | "code"; state: "active" | "suspended"; revision: number } | undefined;
    if (!raw) return null;
    const { resource, code } = parseStoredHubGroupResource(parseStrictJson(raw.body), raw.source);
    if (JSON.stringify(resource) !== JSON.stringify(r) || !["manual", "group", "code"].includes(raw.source)
      || !["active", "suspended"].includes(raw.state) || !Number.isSafeInteger(raw.revision) || raw.revision < 1) throw new HubGroupPolicyError("unavailable");
    return { resource, ...(code ? { code } : {}), source: raw.source, state: raw.state, revision: raw.revision };
  };
  const record = (r: HubGroupResource, actor: PersonKey | {kind:"local-host"}, action: string, ctx: ReturnType<typeof snapshotContext>, payload: unknown) => {
    const p = readHubOperationalPolicy(policy), id = randomUUID(), body = JSON.stringify({ resource: r, generation: p.generation, policyRevision: p.revision, payload });
    const result: unknown = audit.appendInTransaction({ id, sequence: 0, at: now(), requestId: ctx.requestId, actor: "kind" in actor ? actor : { kind: "person", person: actor },
      action, result: "completed", policyVersion: p.revision, reasonCode: createHash("sha256").update(body).digest("hex") }, db);
    if (result && (typeof result === "object" || typeof result === "function") && typeof (result as { then?: unknown }).then === "function") {
      try { (result as PromiseLike<unknown>).then(undefined, () => undefined); } catch { /* refuse */ }
      throw new HubGroupPolicyError("audit");
    }
    assert(ctx);
    if (readHubOperationalPolicy(policy).revision !== p.revision) throw new HubGroupPolicyError("conflict");
    db.prepare("INSERT INTO hub_group_resource_events VALUES(?,?)").run(id, body);
  };
  const update = (before: HubGroupResourceView, state: "active" | "suspended", actor: PersonKey | {kind:"local-host"}, ctx: ReturnType<typeof snapshotContext>) => {
    if (before.state === state) return;
    if (before.revision === Number.MAX_SAFE_INTEGER) throw new HubGroupPolicyError("conflict");
    const policyRevision = readHubOperationalPolicy(policy).revision;
    record(before.resource, actor, `group-resource.${state === "active" ? "resumed" : "suspended"}`, ctx, { from: before.state, to: state });
    const changed = db.prepare("UPDATE hub_group_resources SET state=?, revision=revision+1 WHERE resource_key=? AND body=? AND revision=? AND source=? AND state=?")
      .run(state, keyOf(before.resource), storedBody(before), before.revision, before.source, before.state);
    if (changed.changes !== 1) throw new HubGroupPolicyError("conflict");
    const invalidated: unknown = invalidate?.(db, before.resource);
    if (invalidated && typeof (invalidated as { then?: unknown }).then === "function") {
      void Promise.resolve(invalidated).catch(() => undefined); throw new HubGroupPolicyError("audit");
    }
    // Suspending an old-version link deliberately makes its caller fence false. A resumption
    // broadens access, so its independent administrator/session fence must still hold.
    if (current() !== true) throw new HubGroupPolicyError("unavailable");
    if (readHubOperationalPolicy(policy).revision !== policyRevision) throw new HubGroupPolicyError("conflict");
    if (state === "active") assert(ctx);
  };
  /**
   * M-4227: true only when the audit proves this group record's latest lifecycle event is a suspension whose own cause was
   * the switch-off. Before M-4227 both of these suspended per-person records; now neither does:
   * - group store: the nearest preceding hub_group_events row of that request is the policy saved with state "suspended"
   *   (group-policy.changed), or this owner's decision for this record's capability refused with reason "suspended";
   * - roles writer (it records the policy after its suspensions): the nearest following hub_role_events row of that
   *   request saved the policy with state "suspended".
   * Fable (#4926 F1): request ids are not unique (a Fleet chooses its own frame ids), so any other event that merely shares
   * the id is no evidence: only the suspension's own cause counts.
   */
  // request_id has no index: bound both cause lookups to the audit rows next to the suspension (one request's events are
  // adjacent), so a record with no switch-off cause never scans the whole later audit inside check's transaction.
  const CAUSE_WINDOW = 10_000;
  const switchedOffOnly = (v: HubGroupResourceView): boolean => {
    if (v.source !== "group" || v.state !== "suspended") return false;
    const prefix = `{"resource":${JSON.stringify(v.resource)},`;
    const last = db.prepare(`SELECT a.sequence, a.action, a.request_id FROM hub_group_resource_events e JOIN hub_audit a ON a.id=e.id
      WHERE substr(e.body,1,?)=? ORDER BY a.sequence DESC LIMIT 1`).get(prefix.length, prefix) as { sequence: number; action: string; request_id: string } | undefined;
    if (!last || last.action !== "group-resource.suspended") return false;
    const parse = (body: string | undefined): Record<string, unknown> | null => {
      if (body === undefined) return null;
      try { const value: unknown = JSON.parse(body); return value && typeof value === "object" ? value as Record<string, unknown> : null; } catch { return null; }
    };
    const before = db.prepare(`SELECT a.action, g.body FROM hub_audit a JOIN hub_group_events g ON g.id=a.id
      WHERE a.request_id=? AND a.sequence BETWEEN ? AND ? ORDER BY a.sequence DESC LIMIT 1`).get(last.request_id, last.sequence - CAUSE_WINDOW, last.sequence - 1) as { action: string; body: string } | undefined;
    const cause = parse(before?.body)?.payload as Record<string, unknown> | undefined;
    if (cause && typeof cause === "object") {
      if (before!.action === "group-policy.changed" && cause.state === "suspended") return true;
      if (before!.action === `group-policy.${capability(v.resource).replaceAll("_", "-")}` && cause.reason === "suspended"
        && cause.capability === capability(v.resource)) {
        try { if (personKeyString(validated(person, cause.person)) === personKeyString(v.resource.owner)) return true; } catch { /* no evidence */ }
      }
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_role_events'").get() === undefined) return false;
    const after = db.prepare(`SELECT r.body FROM hub_audit a JOIN hub_role_events r ON r.id=a.id
      WHERE a.request_id=? AND a.sequence BETWEEN ? AND ? ORDER BY a.sequence ASC LIMIT 1`).get(last.request_id, last.sequence + 1, last.sequence + CAUSE_WINDOW) as { body: string } | undefined;
    const policy = parse(after?.body)?.policy as Record<string, unknown> | undefined;
    return !!policy && typeof policy === "object" && policy.state === "suspended";
  };
  /** Caller must use this result before every protected action, dispatch and release; it creates no underlying resource. */
  const check = async (input: HubGroupResource, incoming: GroupCheckContext, resumeActor?: PersonKey): Promise<HubGroupResourceDecision> => {
    const r = capture(input), ctx = snapshotContext(incoming), actor = resumeActor === undefined ? undefined : validated(person, resumeActor);
    assert(ctx); const p = readHubOperationalPolicy(policy), before = row(r), image = hubOperationalPolicyImage(policy, p);
    if (!before || r.owner.realm !== p.realm || (actor && actor.realm !== p.realm)) throw new HubGroupPolicyError("invalid");
    const explicitlyDenied = (before.source === "code" || p.state !== "never-enabled")
      && p.denies.some(d => d.person.objectId === r.owner.objectId && d.deny.includes(capability(r)));
    let eligibility: Eligibility | undefined;
    if ((before.source === "manual" || before.source === "code") && !explicitlyDenied && r.kind === "fleet" && options.directory) {
      try {
        eligibility = options.keptEligibility && !ctx.fresh ? await options.keptEligibility(Object.freeze({ ...r.owner }))
          : await policy.withDirectoryRead(r.owner, () => options.directory!.checkEligibility(Object.freeze({ ...r.owner })));
      } catch { eligibility = { eligible: false, reason: "unavailable" }; }
      // Prism (#4802): a kept answer is read-only here (HubCore recorded every directory answer it read).
      if (!(options.keptEligibility && !ctx.fresh) && !eligibility.eligible && eligibility.reason !== "unavailable") { try { options.onIneligible?.(r.owner); } catch { /* denied either way */ } }
    }
    if ((before.source === "manual" || before.source === "code")) return db.transaction((): HubGroupResourceDecision => {
      assert(ctx);
      if (hubOperationalPolicyImage(policy) !== image || JSON.stringify(row(r)) !== JSON.stringify(before)) throw new HubGroupPolicyError("conflict");
      // Grandfathering exempts membership, never an explicit person deny or ordinary account/resource revocation.
      if (explicitlyDenied) { update(before, "suspended", r.owner, ctx); return { outcome: "deny" }; }
      if (eligibility) {
        if (!eligibility.eligible) {
          if (eligibility.reason === "unavailable") return { outcome: "held" };
          // M-4143 (the user, 12-04; a deliberate change to the #3298 rule): an owner the directory no longer allows is
          // denied, not suspended. The directory is the authority on the person: while they are disabled everything of
          // theirs is refused (and their sessions end); once it allows them again their shared agents work again, with no
          // administrator resume. A resource's own reasons (an explicit deny above, a revoked Fleet, a removal) still suspend.
          return { outcome: "deny" };
        }
        if (personKeyString(eligibility.person.key) !== personKeyString(r.owner)) return { outcome: "held" };
      }
      if (before.state === "suspended") {
        if (!actor) return { outcome: "resume-required" };
        update(before, "active", actor, ctx);
      }
      return { outcome: "allow" }; // Exactly the captured revision; never another revision or a new publication.
    }).immediate();
    // Directory reads can overlap a resource change. Re-read in the policy audit transaction so a
    // suspension or recovery keeps its evidence even if the check started with an active row.
    const omitAllowedAudit = incoming.listingRead === true && !actor && before.state === "active"
      ? () => {
        const retained = row(r);
        return retained?.state === "active" && retained.revision === before.revision;
      } : undefined;
    const decision = await policy.check(r.owner, capability(r), { ...ctx, resource: { ...incoming.resource, revision: r.revision,
      ...(r.kind === "fleet" ? { fleetId: r.id } : r.kind === "exposure" ? { exposureId: r.id } : {}) } }, omitAllowedAudit);
    return db.transaction(() => {
      assert(ctx);
      assertHubSelfUseDecisionCurrent(decision, now());
      const current = row(r);
      if (readHubOperationalPolicy(policy).revision !== p.revision || !current || current.revision !== before.revision) throw new HubGroupPolicyError("conflict");
      if (decision.outcome === "unknown") return { outcome: "held" as const, decision };
      if (decision.outcome !== "allow") {
        // M-4227: group permissions switched off refuses everyone and leaves no per-person state behind; switching back on
        // restores exactly the access people had. Only a refusal about this person or resource suspends it.
        if (decision.outcome === "deny" && decision.authoritative && decision.reason !== "suspended") update(current, "suspended", r.owner, ctx);
        return { outcome: "deny" as const, decision };
      }
      if (current.state === "suspended") {
        // M-4227: a suspension that the switch-off alone made (before this fix) is repaired here, not left for an administrator.
        if (actor) update(current, "active", actor, ctx);
        else if (switchedOffOnly(current)) update(current, "active", { kind: "local-host" }, ctx);
        else return { outcome: "resume-required" as const, decision };
      }
      // Required audit and invalidation can cross the decision deadline. Refuse inside
      // this transaction so an expired Resume cannot commit before the caller rechecks.
      assertHubSelfUseDecisionCurrent(decision, now());
      return { outcome: "allow" as const, decision };
    }).immediate();
  };
  /** Directory work outside SQL; publish provenance only inside the actual resource's transaction. */
  const prepareRegistration = async (input: HubGroupResource, incoming: GroupCheckContext) => {
    const r = capture(input), ctx = snapshotContext(incoming); assert(ctx); const p = readHubOperationalPolicy(policy);
    // M-4226: group permissions switched off (suspended) is a deliberate refusal, not an outage: a first ask, pairing or
    // publication is denied exactly as someone already known is (the policy's own decision is deny/suspended) — never the
    // "invalid" policy error, which callers report as 503 unavailable. Nothing is registered and nothing more is said.
    if (p.state === "suspended" && r.owner.realm === p.realm) throw new HubGroupEnrollmentRefusal("denied");
    if (p.state !== "enabled" || r.owner.realm !== p.realm) throw new HubGroupPolicyError("invalid");
    // M-4150 B: registering records new provenance (and a first ask's asker): read the owner's AD facts now, not kept ones.
    const decision = await policy.check(r.owner, capability(r), { ...ctx, fresh: true, resource: { ...incoming.resource, revision: r.revision,
      ...(r.kind === "fleet" ? { fleetId: r.id } : r.kind === "exposure" ? { exposureId: r.id } : {}) } });
    assert(ctx);
    if (readHubOperationalPolicy(policy).revision !== p.revision) throw new HubGroupPolicyError("conflict");
    if (decision.outcome !== "allow") throw new HubGroupEnrollmentRefusal(decision.outcome === "unknown" ? "held" : "denied");
    let used = false;
    return { decision,
      commit(database: Database.Database): void {
        if (database !== db || !db.inTransaction || used) throw new HubGroupPolicyError("invalid");
        used = true; // A rolled-back attempt needs another fresh preparation, never replay this allowance.
        assertHubSelfUseDecisionCurrent(decision, now());
        assert(ctx); if (readHubOperationalPolicy(policy).revision !== p.revision || row(r)) throw new HubGroupPolicyError("conflict");
        record(r, r.owner, "group-resource.registered", ctx, { source: "group" });
        assertHubSelfUseDecisionCurrent(decision, now());
        db.prepare("INSERT INTO hub_group_resources VALUES(?,?,'group','active',1)").run(keyOf(r), JSON.stringify(r));
        assert(ctx);
      },
    };
  };
  return {
    read(input: HubGroupResource) { assert({ requestId: "read", current: () => true }); readHubOperationalPolicy(policy); return row(capture(input)); },
    /** Only the pre-enable inventory may be grandfathered; no typed person/HTTP path may call this. */
    captureManual(input: HubGroupResource, incoming: GroupCheckContext, confirmedBy?: PersonKey): void {
      const r = capture(input), ctx = snapshotContext(incoming), actor = confirmedBy ? validated(person, confirmedBy) : r.owner;
      db.transaction(() => {
        assert(ctx); const p = readHubOperationalPolicy(policy);
        if (p.state !== "never-enabled" || r.kind === "asker" || r.owner.realm !== p.realm || actor.realm !== p.realm) throw new HubGroupPolicyError("invalid");
        const before = row(r); if (before) { if (before.source !== "manual") throw new HubGroupPolicyError("conflict"); return; }
        record(r, actor, "group-resource.manual-captured", ctx, { source: "manual" });
        db.prepare("INSERT INTO hub_group_resources VALUES(?,?,'manual','active',1)").run(keyOf(r), JSON.stringify(r));
      }).immediate();
    },
    /** Registers provenance after a fresh allowance. Caller still owes normal local consent/owner grant and quota checks. */
    async register(input: HubGroupResource, incoming: GroupCheckContext): Promise<HubSelfUseDecision> {
      const prepared = await prepareRegistration(input, incoming);
      db.transaction(() => prepared.commit(db)).immediate();
      return prepared.decision;
    },
    prepareRegistration,
    /** A distinct explicit-admin grant, never inferred from group membership or pre-enable inventory. */
    prepareManualRegistration(input: HubGroupResource, confirmedBy: PersonKey, incoming: GroupCheckContext) {
      const r = capture(input), actor = validated(person, confirmedBy), ctx = snapshotContext(incoming);
      assert(ctx); const p = readHubOperationalPolicy(policy), image = hubOperationalPolicyImage(policy, p);
      if (r.kind !== "fleet" || r.owner.realm !== p.realm || actor.realm !== p.realm) throw new HubGroupPolicyError("invalid");
      if (p.state !== "never-enabled" && p.denies.some(d => d.person.objectId === r.owner.objectId && d.deny.includes("pair_fleet"))) {
        throw new HubGroupEnrollmentRefusal("denied");
      }
      let used = false;
      return { commit(database: Database.Database): void {
        if (database !== db || !db.inTransaction || used) throw new HubGroupPolicyError("invalid");
        used = true; assert(ctx);
        if (hubOperationalPolicyImage(policy) !== image || row(r)) throw new HubGroupPolicyError("conflict");
        record(r, actor, "group-resource.admin-granted", ctx, { source: "manual", approval: "explicit-admin", selfServicePermission: "not-required" });
        db.prepare("INSERT INTO hub_group_resources VALUES(?,?,'manual','active',1)").run(keyOf(r), JSON.stringify(r));
        assert(ctx);
      } };
    },
    prepareCodeRegistration(input: HubGroupResource, grant: { codeId: string; approvedBy: PersonKey }, incoming: GroupCheckContext) {
      const r = capture(input), code = { codeId: validated(uuid, grant.codeId), approvedBy: validated(person, grant.approvedBy) }, ctx = snapshotContext(incoming);
      assert(ctx); const p = readHubOperationalPolicy(policy), image = hubOperationalPolicyImage(policy, p);
      if (r.kind !== "fleet" || r.owner.realm !== p.realm || code.approvedBy.realm !== p.realm) throw new HubGroupPolicyError("invalid");
      if (p.denies.some(d => personKeyString(d.person) === personKeyString(r.owner) && d.deny.includes("pair_fleet"))) throw new HubGroupEnrollmentRefusal("denied");
      let used = false;
      return { commit(database: Database.Database): void {
        if (database !== db || !db.inTransaction || used) throw new HubGroupPolicyError("invalid");
        used = true; assert(ctx);
        if (hubOperationalPolicyImage(policy) !== image || row(r)) throw new HubGroupPolicyError("conflict");
        record(r, code.approvedBy, "group-resource.code-granted", ctx, { source: "code", ...code });
        db.prepare("INSERT INTO hub_group_resources VALUES(?,?,'code','active',1)").run(keyOf(r), JSON.stringify({ ...r, ...code }));
        assert(ctx);
      } };
    },
    check(input: HubGroupResource, incoming: GroupCheckContext) { return check(input, incoming); },
    /** Caller must freshly authenticate a Hub administrator and confirm the exact resource. */
    resume(input: HubGroupResource, actor: PersonKey, incoming: GroupCheckContext) { return check(input, incoming, actor); },
    /** Exact confirmed batch narrowing. Caller owns the outer same-DB policy/version transaction and administrator check. */
    suspend(input: HubGroupResource, actor: PersonKey, incoming: GroupCheckContext): void {
      const r = capture(input), who = validated(person, actor), ctx = snapshotContext(incoming);
      if (!db.inTransaction) throw new HubGroupPolicyError("invalid");
      assert(ctx); const p = readHubOperationalPolicy(policy), before = row(r);
      if (!before || who.realm !== p.realm || r.owner.realm !== p.realm || p.state === "never-enabled"
        && (before.source !== "code" || !p.denies.some(d => personKeyString(d.person) === personKeyString(r.owner) && d.deny.includes(capability(r))))) throw new HubGroupPolicyError("invalid");
      update(before, "suspended", who, ctx);
    },
    /** Owned expiry settlement only; never attributes an automatic suspension to a person. */
    suspendExpired(input:HubGroupResource,incoming:GroupCheckContext):void{
      const r=capture(input),ctx=snapshotContext(incoming);
      if(!db.inTransaction)throw new HubGroupPolicyError("invalid");assert(ctx);
      const p=readHubOperationalPolicy(policy),before=row(r);
      if(!("rolesActive" in p)||!before||before.source!=="group"||r.owner.realm!==p.realm||p.state==="never-enabled")throw new HubGroupPolicyError("invalid");
      update(before,"suspended",{kind:"local-host"},ctx);
    },
    /**
     * M-4227 (on upgrade): resumes every group record whose suspension the switch-off alone made before this fix, as the
     * audit proves it (see switchedOffOnly). A suspension for any other reason, or one whose evidence retention removed,
     * stays for an administrator. Policy state is untouched; a switched-off Hub still refuses everyone.
     */
    repairSwitchedOff(incoming: GroupCheckContext): number {
      const ctx = snapshotContext(incoming);
      return db.transaction(() => {
        assert(ctx); readHubOperationalPolicy(policy); let changed = 0;
        const rows = db.prepare("SELECT body FROM hub_group_resources WHERE source='group' AND state='suspended'").all() as { body: string }[];
        for (const raw of rows) {
          const before = row(capture(parseStrictJson(raw.body) as HubGroupResource))!;
          if (switchedOffOnly(before)) { update(before, "active", { kind: "local-host" }, ctx); changed++; }
        }
        return changed;
      }).immediate();
    },
  };
}
