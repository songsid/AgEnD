/**
 * AgEnD Hub P1, slice 3: the pieces every S3 service shares — the clock, one atomic unit with its audit, the person
 * rows and their directory answers (M-4143: kept per person, read again in the background; the read is bounded). No I/O on import.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import { recordHubWork } from "../../hub-stall-work.js";
import { noteSyncWork } from "../../sync-work-attribution.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { HubProtocolError, person as personSchema, uuid, validated } from "../validation.js";
import { personKeyString } from "../identity.js";
import type { HubAuditRecord, HubExposure, HubRequestContext, HubTx, PersonKey } from "../types.js";
import { exposureOf, readExposure, readDirectAccess, grantOf } from "../catalog.js";
import { HubGroupAuthorizationError, type HubGroupPermit } from "../group-policy/authorization.js";
import { HubGroupPolicyError, HubGroupReadOverload, type GroupCheckContext } from "../group-policy/store.js";
import type { DirectoryPerson, Eligibility } from "../directory/types.js";
import { MAX_POLICY_MEMBERSHIPS, type PolicyGroupFacts } from "../directory/groups.js";
import { HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_STALE_MS } from "../kept-age.js";
import { localGrantAccess, prepareGrantAccess, type HubGrantSubjectProof } from "../grant-access.js";
import type { HubHttpDeps, HubTxDatabase } from "./deps.js";
import { readHubSessionEpoch } from "../session-epoch.js";
import type { HubManagementPermission } from "../roles/authority.js";
import { createHubDirectoryAdmission, type HubDirectoryReads } from "../directory/admission.js";
import { createHubSendTiming, type HubSendTiming } from "../send-timing.js";
import { auditHubRemoval, isHubRemoval } from "../audit/removals.js";
export { DIRECTORY_PER_PERSON, DIRECTORY_TOTAL } from "../directory/admission.js";

export type HubAuditEvent = Omit<HubAuditRecord, "id" | "sequence" | "at" | "policyVersion"> & { at?: number };

export interface HubOperationPermit { readonly source?: HubGroupPermit["source"]; readonly grant?: HubGrantSubjectProof; assertCurrent(): void }
const LEGACY_OPERATION: HubOperationPermit = Object.freeze({ source: "legacy", assertCurrent() {} });

// Carry only the operation label across awaits. Never charge directory or network
// waits to the main thread, or leave a detached timer labelled as its creator.
const operation = new AsyncLocalStorage<{ caller?: string }>();
export function withHubOperation<T>(caller: string, run: () => Promise<T>): Promise<T> {
  const scope: { caller?: string } = { caller };
  return operation.run(scope, run).finally(() => { delete scope.caller; });
}

/** Synchronous callback entry. Detached work gets its own scope at dispatch. */
export function withHubCallback<T>(caller: string, run: () => T): T {
  const scope: { caller?: string } = { caller };
  try { return operation.run(scope, run); }
  finally { delete scope.caller; }
}

/** Kept directory answers resolve in microtasks. Give I/O a turn on long
 * lists, only between independent lookups, before the final authority fence. */
export function listCheckpoint() {
  let next = performance.now() + 16;
  return async () => {
    if (performance.now() < next) return;
    await new Promise<void>(resolve => setImmediate(resolve));
    next = performance.now() + 16;
  };
}

type PersonDisplay = Pick<DirectoryPerson, "login" | "displayName" | "department" | "email">;
interface DisplaySlot {
  checked: number | undefined;
  directory: HubHttpDeps["directory"];
  saved?: { at: number; fields: PersonDisplay };
}

export class HubCore {
  private readonly displays = new Map<string, DisplaySlot>();
  private measuring = false;
  readonly sendTiming: HubSendTiming | undefined;
  /** Captured at HTTP mount. A held continuation never silently adopts a newer directory epoch. */
  readonly directoryEpoch: number;
  private readonly directoryReads: HubDirectoryReads;
  constructor(readonly deps: HubHttpDeps, private readonly sql: HubTxDatabase, private readonly lifetime: () => boolean = () => true) {
    this.sendTiming = createHubSendTiming(deps.log);
    this.directoryEpoch = deps.uow.atomic(tx => readHubSessionEpoch(sql(tx)));
    this.directoryReads = deps.directoryReads ?? createHubDirectoryAdmission(() => this.live());
  }
  canRefresh(subject: PersonKey): boolean {
    return this.directoryReads.canRefresh?.(subject) ?? true;
  }
  now(): number { return this.deps.now?.() ?? Date.now(); }
  /** Refuses once the server is fenced (and before every write: a stale continuation never commits). */
  live(): boolean { try { return this.lifetime() === true && this.deps.current().serverEnabled() === true; } catch { return false; } }
  check(): void { if (!this.live()) throw new HubProtocolError("unavailable"); }
  async management(ctx: HubRequestContext, permission: HubManagementPermission) {
    this.check();
    if (this.deps.management) return this.deps.management.require(ctx, permission);
    const actor = await ctx.requireAdmin(), current = ctx.isCurrent?.bind(ctx);
    const assertCurrent = () => { this.check(); if (current && current() !== true) throw new HubProtocolError("revoked"); };
    assertCurrent(); return { actor, assertCurrent };
  }
  /** One synchronous unit of work on the Hub DB; a promise returned from `work` is refused. */
  atomic<T>(work: (db: Database.Database, tx: HubTx) => T, permit?: HubOperationPermit): T {
    return this.measure(work, permit, false);
  }
  /** Directory and group decisions (including denial audits) must finish before this snapshot. */
  readAtomic<T>(work: (db: Database.Database) => T, permit?: HubOperationPermit): T {
    return this.measure(work, permit, true);
  }
  private measure<T>(work: (db: Database.Database, tx: HubTx) => T, permit: HubOperationPermit | undefined, read: boolean): T {
    // Nested savepoints are part of the outer transaction, not extra CPU time.
    if (this.measuring) return this.transaction(work, permit, read);
    const caller = operation.getStore()?.caller ?? "hub.atomic";
    const start = performance.now();
    this.measuring = true;
    try { return this.transaction(work, permit, read); }
    finally {
      this.measuring = false;
      const end = performance.now();
      noteSyncWork(caller, start, end);
      recordHubWork(caller, end - start);
    }
  }
  private transaction<T>(work: (db: Database.Database, tx: HubTx) => T, permit: HubOperationPermit | undefined, read: boolean): T {
    // S-346 F7: the liveness fence runs once, inside the transaction, before any work. A fenced Hub whose database is
    // already closed fails to open the transaction instead; that failure still reads as "unavailable".
    // The lifetime pre-check reads no SQL: a fenced process refuses before BEGIN IMMEDIATE takes the write lock.
    let alive = false; try { alive = this.lifetime() === true; } catch { /* fenced */ }
    if (!alive) throw new HubProtocolError("unavailable");
    try { return this.deps.uow.atomic((tx) => {
      const db = this.sql(tx);
      // DEFERRED alone permits a write upgrade. Fence nested callbacks as well,
      // preserving an outer snapshot's query_only flag even on refusal.
      const restore = read && !db.pragma("query_only", { simple: true });
      if (restore) db.pragma("query_only=ON");
      try {
        this.check();
        const assertEpoch = () => { if (readHubSessionEpoch(db) !== this.directoryEpoch) throw new HubProtocolError("unavailable"); };
        assertEpoch();
        permit?.assertCurrent();
        const out = work(db, tx);
        if (out && typeof (out as { then?: unknown }).then === "function") throw new HubProtocolError("invalid");
        permit?.assertCurrent();
        assertEpoch();
        return out;
      } finally {
        if (restore) db.pragma("query_only=OFF");
      }
    }, read ? "deferred" : undefined); } catch (error) {
      if (!(error instanceof HubProtocolError) && !this.live()) throw new HubProtocolError("unavailable");
      throw error;
    }
  }
  /** A group refusal is bounded protocol data, never a directory exception or DN. */
  private async group(work: () => Promise<HubGroupPermit>): Promise<HubOperationPermit> {
    try {
      const permit = await work();
      return { source: permit.source, assertCurrent() {
        try { permit.assertCurrent(); } catch { throw new HubProtocolError("unavailable"); }
      } };
    } catch (error) {
      if (error instanceof HubGroupAuthorizationError && (error.reason === "denied" || error.reason === "resume-required")) throw new HubProtocolError("denied", { cause: error });
      if (error instanceof HubGroupPolicyError) throw new HubProtocolError("unavailable", { cause: error });
      throw error;
    }
  }
  /** A synchronous session fence is mandatory when group checks can await LDAP. */
  groupContext(ctx: HubRequestContext): GroupCheckContext {
    const fence = ctx.isCurrent?.bind(ctx);
    return { requestId: ctx.requestId, current: () => this.live() && fence?.() === true };
  }
  /** Only display attributes can be reused. A removed slot also fences any
   * lookup that started before a sign-in, recheck or definitive refusal. */
  async personDisplay(viewer: PersonKey, ctx: GroupCheckContext, key: PersonKey) {
    const id = personKeyString(key), directory = this.deps.directory;
    const stamp = (db: Database.Database) => {
      const row = db.prepare("SELECT status,last_checked_at FROM hub_people WHERE person=?").get(id) as
        { status: string; last_checked_at: number } | undefined;
      if (row?.status === "disabled") throw new HubProtocolError("not-found");
      return row?.status === "active" ? row.last_checked_at : undefined;
    };
    const checked = this.atomic(stamp);
    let slot = this.displays.get(id);
    if (!slot || slot.checked !== checked || slot.directory !== directory) {
      slot = { checked, directory };
      this.displays.set(id, slot);
      if (this.displays.size > 256) this.displays.delete(this.displays.keys().next().value!);
    }
    const now = this.now(), saved = slot.saved;
    const reusable = (at: number) => saved && checked !== undefined && checked <= at
      && at - checked < HUB_ELIGIBILITY_STALE_MS && saved.at <= at && at - saved.at < 60_000;
    const hit = reusable(now);
    const assertCurrent = (db: Database.Database) => {
      if ((hit && !reusable(this.now())) || this.displays.get(id) !== slot || this.deps.directory !== directory || stamp(db) !== checked)
        throw new HubProtocolError("revoked");
    };
    if (saved && hit) return { fields: saved.fields, assertCurrent };
    const result = await this.freshPerson(viewer, ctx, key);
    if (!result.eligible) throw new HubProtocolError(result.reason === "unavailable" ? "unavailable" : "not-found");
    if (personKeyString(result.person.key) !== id) throw new HubProtocolError("not-found");
    this.atomic(assertCurrent);
    const { login, displayName, department, email } = result.person;
    const fields = { login, displayName, department, email };
    if (checked !== undefined) slot.saved = { at: now, fields };
    return { fields, assertCurrent };
  }

  async freshPerson(actor: PersonKey, ctx: GroupCheckContext, key: PersonKey) {
    return this.readDirectory(actor, ctx, async () => {
      const result = await this.deps.directory.checkEligibility(key);
      if (result.eligible ? personKeyString(result.person.key) !== personKeyString(key) : result.reason !== "unavailable")
        this.displays.delete(personKeyString(key));
      return result;
    });
  }

  /** Room pickers share the mount's physical directory owner; callers keep their own room/creator checks. */
  async readDirectory<T>(actor: PersonKey, ctx: GroupCheckContext, read: () => Promise<T>): Promise<T> {
    const directory = this.deps.directory;
    const assert = () => {
      this.check();
      if (!ctx.current()) throw new HubProtocolError("revoked");
      if (this.deps.directory !== directory) throw new HubProtocolError("unavailable");
      this.atomic(() => {});
    };
    assert();
    try { const value = await this.directoryReads.withDirectoryRead(actor, read); assert(); return value; }
    catch (error) { assert();
      if (error instanceof HubGroupReadOverload) throw new HubProtocolError("backpressure");
      if (error instanceof HubGroupPolicyError) throw new HubProtocolError("unavailable");
      throw error;
    }
  }
  /**
   * Shared physical read owner; the returned fence retains the exact policy, binding and caller. M-4150 B: `slot` false
   * for a read that owns its own admission (keptGroups reads the directory, when it must, through the same pool).
   */
  async grantDirectoryRead<T>(actor: PersonKey, ctx: GroupCheckContext, read: () => Promise<T>, slot = true): Promise<{ value: T; permit: HubOperationPermit }> {
    const selected = this.deps.grantDirectory;
    if (!selected) throw new HubProtocolError("unavailable");
    let policy: ReturnType<typeof selected.policy>, image: string, binding: string;
    // M-3566: fence on the complete stored policy, whatever its kind. read() serves the group-kind policy only and refuses an
    // active roles policy, which made every grant-subject search and group-grant check "unavailable" once roles were on.
    const imageOf = (p: typeof policy) => p.canonical ? p.canonical().raw : JSON.stringify(p.read());
    try {
      if (selected.binding().kind !== "ready") throw new Error("binding unavailable");
      policy = selected.policy(); image = imageOf(policy); binding = JSON.stringify(selected.binding());
    } catch { throw new HubProtocolError("unavailable"); }
    const assertCurrent = () => {
      this.check();
      if (!ctx.current()) throw new HubProtocolError("revoked");
      try {
        if (this.deps.grantDirectory !== selected || selected.policy() !== policy
          || imageOf(policy) !== image || JSON.stringify(selected.binding()) !== binding) throw new Error("binding changed");
      } catch { throw new HubProtocolError("unavailable"); }
    };
    assertCurrent();
    let value: T;
    try { value = slot ? await policy.withDirectoryRead(actor, read) : await read(); }
    catch (e) { assertCurrent(); throw new HubProtocolError(e instanceof HubGroupReadOverload ? "backpressure" : "unavailable"); }
    assertCurrent(); return { value, permit: { assertCurrent } };
  }
  grantAccess(ids: readonly string[], asker: PersonKey, ctx: GroupCheckContext): Promise<HubGrantSubjectProof> {
    return prepareGrantAccess(this, ids, asker, ctx);
  }
  async withGrant(permit: HubOperationPermit, ids: readonly string[], asker: PersonKey, ctx: GroupCheckContext, refusal: "revoked" | "not-found" = "revoked"): Promise<HubOperationPermit> {
    return this.bindGrant(permit, ids, asker, await this.grantAccess(ids, asker, ctx), refusal);
  }
  private bindGrant(permit: HubOperationPermit, ids: readonly string[], asker: PersonKey, grant: HubGrantSubjectProof, refusal: "revoked" | "not-found") {
    this.atomic(db => { for (const id of ids) {
      const row = readDirectAccess(db, id);
      if (!row || !grant.allows(grantOf(row), asker)) throw new HubProtocolError(refusal);
    } }, grant);
    return { grant, assertCurrent() { grant.assertCurrent(); permit.assertCurrent(); } };
  }
  async exposureGrant(exposureId: string, grantId: string, asker: PersonKey, ctx: GroupCheckContext, refusal: "revoked" | "not-found" = "revoked"): Promise<HubOperationPermit> {
    // A provider can suspend a resource or record a refusal. Always finish
    // that work outside the transaction used for the local grant proof.
    let base: HubOperationPermit | undefined;
    if (ctx.listingRead) {
      if (this.deps.groups) base = await this.groupExposure(exposureId, asker, ctx);
      const local = this.atomic(db => {
        let permission = base;
        if (!permission) {
          const row = readExposure(db, exposureId);
          if (!row || row.source_kind === "personal" || this.deps.groups) return;
          const { assertExposure } = this.fleetFence(exposureOf(row), ctx, false);
          assertExposure();
          permission = { source: "legacy", assertCurrent: assertExposure };
        }
        const grant = localGrantAccess(this, grantId, asker, ctx);
        if (!grant) return;
        const permit = this.bindGrant(permission, [grantId], asker, grant, refusal);
        return this.checkGrantOwner(exposureId, grantId, permit, refusal);
      });
      if (local) return local;
    }
    base ??= await this.groupExposure(exposureId, asker, ctx);
    const permit = await this.withGrant(base, [grantId], asker, ctx, refusal);
    return this.checkGrantOwner(exposureId, grantId, permit, refusal);
  }
  private checkGrantOwner(exposureId: string, grantId: string, permit: HubOperationPermit, refusal: "revoked" | "not-found") {
    this.atomic(db => {
      const grant = readDirectAccess(db, grantId), exposure = readExposure(db, exposureId);
      if (!grant || !exposure || grant.exposure_id !== exposure.id || grant.owner !== exposure.owner) throw new HubProtocolError(refusal);
    }, permit);
    return permit;
  }
  async groupAsker(person: PersonKey, ctx: GroupCheckContext): Promise<HubOperationPermit> {
    const groups = this.deps.groups;
    if (!groups) return LEGACY_OPERATION;
    const permit = await this.group(() => groups.asker(person, ctx));
    return { source: permit.source, assertCurrent: () => {
      if (this.deps.groups !== groups) throw new HubProtocolError("unavailable");
      permit.assertCurrent();
    } };
  }
  /** Fresh asker + exact fleet/exposure provenance. An allow is for this operation only. */
  async groupExposure(exposureId: string, asker: PersonKey | null, ctx: GroupCheckContext): Promise<HubOperationPermit> {
    return this.exposurePermission(exposureId, asker, ctx, false);
  }
  /** Only the owner-sharing writer: it separately fences the exact before/after row inside its transaction. */
  async sharingPermission(exposureId: string, ctx: GroupCheckContext): Promise<HubOperationPermit> {
    return this.exposurePermission(exposureId, null, ctx, true);
  }
  private async exposurePermission(exposureId: string, asker: PersonKey | null, ctx: GroupCheckContext, sharingChange: boolean): Promise<HubOperationPermit> {
    const groups = this.deps.groups;
    const exposure = this.atomic(db => { const row = readExposure(db, exposureId); return row && exposureOf(row); });
    if (!exposure) throw new HubProtocolError("not-found");
    if(exposure.kind==="personal"){
      const personal=this.deps.personal;if(!personal)throw new HubProtocolError("unavailable");
      const normalize=(e:HubExposure)=>{if(!sharingChange)return JSON.stringify(e);const {sharingEpoch:_epoch,...value}=e;return JSON.stringify({...value,state:value.state==="paused"?"published":value.state});};
      const image=normalize(exposure),assertSource=()=>{
        if(!this.live()||!ctx.current()||this.deps.personal!==personal||this.deps.groups!==groups)throw new HubProtocolError("unavailable");
        this.atomic(db=>{const row=readExposure(db,exposureId),e=row&&exposureOf(row);
          if(!e||e.kind!=="personal"||normalize(e)!==image)throw new HubProtocolError("stale");personal.assertSource(db,e);});
      };
      assertSource();const permits:HubOperationPermit[]=[];
      if(asker)permits.push(await this.groupAsker(asker,ctx));
      if(groups)permits.push(await this.group(()=>groups.check({kind:"exposure",id:exposure.id,revision:exposure.revision,owner:exposure.owner},ctx)));
      const permit={source:groups?undefined:"legacy" as const,assertCurrent:()=>{assertSource();for(const p of permits)p.assertCurrent();}};
      permit.assertCurrent();return permit;
    }
    const { fleet, assertExposure, bytes, serializedExposure } = this.fleetFence(exposure, ctx, sharingChange);
    if (!groups) { assertExposure(); return { source: "legacy", assertCurrent: assertExposure }; }
    if (!fleet || personKeyString(fleet.owner) !== personKeyString(exposure.owner)) throw new HubProtocolError("revoked");
    const serializedFleet = JSON.stringify(fleet), permits: HubOperationPermit[] = [];
    if (asker) permits.push(await this.groupAsker(asker, ctx));
    const fleetPermit = await this.group(() => groups.check({ kind: "fleet", id: fleet.id, revision: fleet.generation, owner: fleet.owner }, ctx));
    permits.push(fleetPermit);
    if (fleet.status !== "active" && fleetPermit.source !== "legacy") throw new HubProtocolError("revoked");
    permits.push(await this.group(() => groups.check({ kind: "exposure", id: exposure.id, revision: exposure.revision, owner: exposure.owner }, ctx)));
    const permit = { assertCurrent: () => {
      assertExposure();
      if (!this.live() || ctx.current() !== true || this.deps.groups !== groups) throw new HubProtocolError("unavailable");
      for (const proof of permits) proof.assertCurrent();
      const row = this.atomic(db => readExposure(db, exposure.id));
      if (!row || bytes(exposureOf(row)) !== serializedExposure
        || JSON.stringify(this.deps.store.read().fleets.find(f => f.id === fleet.id)) !== serializedFleet) throw new HubProtocolError("stale");
    } };
    permit.assertCurrent(); return permit;
  }
  private fleetFence(exposure: HubExposure, ctx: GroupCheckContext, sharingChange: boolean) {
    const groups = this.deps.groups, exposureId = exposure.id;
    const bytes = (e: HubExposure) => {
      if (!sharingChange) return JSON.stringify(e);
      const { sharingEpoch: _epoch, ...rest } = e;
      return JSON.stringify({ ...rest, state: rest.state === "paused" ? "published" : rest.state });
    };
    const serializedExposure = bytes(exposure);
    const assertExposure = () => {
      if (!this.live() || ctx.current() !== true) throw new HubProtocolError("unavailable");
      const row = this.atomic(db => readExposure(db, exposureId));
      if (this.deps.groups !== groups || !row || bytes(exposureOf(row)) !== serializedExposure) throw new HubProtocolError("stale");
    };
    const fleet = this.deps.store.read().fleets.find(f => f.id === exposure.fleetId);
    // Revocation advances generation without enrolling the retired Fleet again.
    // Refuse its retained publication before looking up that nonexistent generation.
    if (exposure.fleetId !== null && this.deps.store.revokedFleets().has(exposure.fleetId)) throw new HubProtocolError("revoked");
    return { fleet, assertExposure, bytes, serializedExposure };
  }
  /** Audit inside the caller's transaction: a failed append aborts the whole unit (hub.md §4), except when access is taken away (audit/removals.ts). */
  audit(tx: HubTx, event: HubAuditEvent): void {
    const finishTiming = this.sendTiming?.start("audit");
    try {
    const { at: given, ...rest } = event, at = given ?? this.now();
    const write = (): unknown => {
      let policyVersion = 0;
      try { policyVersion = this.deps.store.readVersion().revocationVersion; } catch { throw new HubProtocolError("uncertain"); }
      return this.deps.audit.append(tx, { ...rest, id: randomUUID(), sequence: 0, at, policyVersion });
    };
    if (isHubRemoval(event)) auditHubRemoval(this.sql(tx), { ...rest, at }, write);
    else write();
    } finally { finishTiming?.(); }
  }
  revocationVersion(): number {
    // A current version owns no transport graph; the scalar reader performs the same fresh checked image.
    try { return this.deps.store.readVersion().revocationVersion; } catch { throw new HubProtocolError("uncertain"); }
  }
  /** These wrappers share one bounded identity selection path; their callers own the operation's authority check. */
  async lookupPairingOwner(login: string): Promise<PersonKey | null> {
    return this.lookupSelectedPerson(login, "pairing");
  }
  async lookupGrantRecipient(login: string): Promise<PersonKey | null> {
    return this.lookupSelectedPerson(login, "grant");
  }
  /** One physical login read; callers retain their own sign-in throttle and authority fences. */
  async directoryLogin<T>(login: string, work: () => Promise<T>): Promise<T> {
    this.check();
    try { return await this.directoryReads.withLoginRead(login, work); }
    catch (error) {
      if (error instanceof HubGroupReadOverload) throw new HubProtocolError("backpressure");
      if (error instanceof HubGroupPolicyError) throw new HubProtocolError("unavailable");
      throw error;
    }
  }
  private async lookupSelectedPerson(login: string, operation: "pairing" | "grant"): Promise<PersonKey | null> {
    const lookup = operation === "pairing" ? this.deps.directory.lookupForPairing : this.deps.directory.lookupForGrant;
    if (!lookup) return personByLogin(this, login); // Older injected drivers retain the same known-person behavior.
    this.check();
    let result;
    try { result = await this.directoryLogin(login, () => lookup.call(this.deps.directory, login)); }
    catch (error) { throw new HubProtocolError(error instanceof HubProtocolError && error.code === "backpressure" ? "backpressure" : "unavailable"); }
    this.check();
    if (!result.ok) {
      if (result.reason === "unavailable") throw new HubProtocolError("unavailable");
      return null;
    }
    const selected = validated(personSchema, result.person.key);
    if (selected.realm !== this.deps.directory.realm || typeof result.person.login !== "string"
      || result.person.login.toLowerCase() !== login.toLowerCase()) throw new HubProtocolError("unavailable");
    // The directory's fresh immutable-id recheck, not the login or kept person rows, decides the selected identity. M-4143:
    // choosing who a grant or a pairing goes to is a write, not an ordinary request, so it reads the directory now.
    const current = await this.readEligibility(selected);
    return current && current.login.toLowerCase() === login.toLowerCase() ? selected : null;
  }
  /** Only a fresh affirmative answer can skip current() and its refresh path. */
  keptEligible(db: Database.Database, person: PersonKey): boolean {
    return !!db.prepare("SELECT 1 FROM hub_people WHERE person=? AND status='active' AND last_checked_at>?")
      .get(personKeyString(validated(personSchema, person)), this.now() - HUB_ELIGIBILITY_STALE_MS);
  }
  /**
   * Whether the person is eligible, by the Hub's kept directory answer (current(), M-4143). Ineligible or, for someone the
   * Hub holds no answer for, unreachable is denied. A directory read is bounded per person and in all — over is "backpressure".
   */
  async eligible(person: PersonKey): Promise<boolean> { return (await this.current(person)) !== null; }
  /**
   * M-3600: as eligible(), except that a directory which could not answer (its `unavailable` reply) throws
   * HubProtocolError("unavailable") instead of reading as ineligible, so a member's authorize can tell an outage from a
   * real refusal. The person's row and sessions are treated exactly as eligible() treats them.
   */
  async eligibleOrUnavailable(person: PersonKey): Promise<boolean> { return (await this.current(person, true)) !== null; }
  /**
   * The person as the Hub knows them (their login and name), or null when they are not eligible. M-4143 (the user,
   * 12-04): a person's eligibility is not read from the directory on ordinary requests (group-policy, role and other
   * directory facts are read where they were). Sign-in checks it and keeps the answer on the person's row; the
   * background refresh (eligibility-refresh.ts) reads it again every HUB_ELIGIBILITY_REFRESH_MS, and an administrator can
   * read one person now. Read here, once: a person the Hub holds no answer for (no row, or 'unknown', as after a
   * directory-settings save), and a kept answer older than HUB_ELIGIBILITY_STALE_MS (an outage keeps that one).
   * Everything the Hub itself decides (membership, grants, revocation, sign-out, role expiry) is read fresh as before.
   */
  async current(person: PersonKey, unavailableThrows = false): Promise<{ login: string; displayName?: string } | null> {
    const selected = Object.freeze(validated(personSchema, person)), id = personKeyString(selected);
    const row = this.atomic((db) => db.prepare("SELECT status, login_label, display_name, last_checked_at FROM hub_people WHERE person=?").get(id) as
      { status: "active" | "disabled" | "unknown"; login_label: string; display_name: string; last_checked_at: number } | undefined);
    if (row?.status === "active") {
      const kept = { login: row.login_label, ...(row.display_name ? { displayName: row.display_name } : {}) };
      if (row.last_checked_at > this.now() - HUB_ELIGIBILITY_STALE_MS) return kept;
      // Older than the refresh should ever leave it (Fable R2): read it now. A directory that cannot answer, or is busy,
      // changes nothing: the kept answer stands, as it does for the refresh.
      try { return await this.readEligibility(selected, true); }
      catch (error) { if (error instanceof HubProtocolError && (error.code === "unavailable" || error.code === "backpressure")) return kept; throw error; }
    }
    if (row?.status === "disabled") return null;
    return this.readEligibility(selected, unavailableThrows);
  }
  /**
   * M-4150: the person's kept directory answer in the directory's own shape, for the checks that used to ask the
   * directory each time (management, group policy without group rules, a manually connected Fleet's owner). The same
   * rules as current(): sign-in and the 12-hour refresh keep it, an older answer is read on use, an outage keeps it.
   * No row or 'unknown' → read now. A busy directory → HubGroupReadOverload, as a live read's admission would say.
   * Only `person.key` (and the login and name) are meaningful in an eligible answer.
   */
  async keptEligibility(person: PersonKey): Promise<Eligibility> {
    const key = Object.freeze(validated(personSchema, person));
    let found: { login: string; displayName?: string } | null;
    try { found = await this.current(key, true); }
    catch (error) {
      if (error instanceof HubProtocolError && error.code === "backpressure") throw new HubGroupReadOverload();
      if (error instanceof HubProtocolError && error.code === "unavailable") return { eligible: false, reason: "unavailable" };
      throw error;
    }
    if (found) return { eligible: true, person: Object.freeze({ key, login: found.login, dn: "", groups: Object.freeze([]), ...(found.displayName ? { displayName: found.displayName } : {}) }) };
    // Prism (#4802): "disabled" only when the row says so. An answer HubCore could not trust (it left the row 'unknown')
    // is no definitive refusal.
    const status = this.atomic((db) => (db.prepare("SELECT status FROM hub_people WHERE person=?").get(personKeyString(key)) as { status: string } | undefined)?.status);
    return { eligible: false, reason: status === "disabled" ? "disabled" : "unavailable" };
  }
  /**
   * M-4150 B: the person's AD group facts (PolicyGroupFacts), kept per (person, the sorted nested-group ids asked about),
   * for the checks that read them on each request (group policy and group roles, rooms.create group roles, group-subject
   * grants, the AI-app group rule). Kept, as eligibility is, while younger than HUB_ELIGIBILITY_STALE_MS (the
   * background refresh re-reads it every 12 hours while it is used); otherwise, or with nothing kept, read now through
   * the directory admission. Unlike eligibility, an answer older than that is never used, outage or not: busy →
   * HubGroupReadOverload, no answer → { kind: "unknown" }, as a live read said before M-4150. A definitive
   * "gone"/"disabled" marks the person disabled (their sessions end and their group rows go). Only a complete answer for
   * an active person is kept. The answer keeps its own observedAt: callers bound its age by HUB_ELIGIBILITY_STALE_MS.
   */
  async keptGroups(person: PersonKey, nestedIds: readonly string[] = []): Promise<PolicyGroupFacts> {
    const who = Object.freeze(validated(personSchema, person)), id = personKeyString(who);
    const nested = Object.freeze([...new Set(nestedIds)].sort());
    if (nested.length > MAX_POLICY_MEMBERSHIPS || nested.some((g) => !uuid.safeParse(g).success)) return { kind: "unknown" };
    const at = this.now(), kept = this.keptGroupRow(id, who, nested);
    if (kept && kept.observedAt > at - HUB_ELIGIBILITY_STALE_MS) {
      this.atomic((db) => db.prepare("UPDATE hub_people_groups SET last_used_at=? WHERE person=? AND nested=? AND last_used_at<=?")
        .run(at, id, nested.join(","), at - HUB_GROUPS_TOUCH_MS));
      return kept;
    }
    return this.readGroups(who, nested, true);
  }
  /**
   * The directory's group facts for this person now, kept when complete (`use`: counts as a use, for the 7-day rule).
   * Through the directory admission (over it: HubGroupReadOverload). Not kept, and no answer: { kind: "unknown" }.
   */
  async readGroups(who: PersonKey, nested: readonly string[], use: boolean): Promise<PolicyGroupFacts> {
    const directory = this.deps.directory, read = directory.readPolicyGroups, id = personKeyString(who);
    if (!read || directory.groupPolicy !== "ad-direct-guid" || directory.realm !== who.realm) return { kind: "unknown" };
    // Fable R1 (#4805): the drop generation when this read starts. A drop since (an administrator's check, a sign-in,
    // 'disabled') means this answer may predate a change the drop applied: it is neither used nor kept (see below).
    const generationNow = () => this.atomic((db) => (db.prepare("SELECT generation AS g FROM hub_people_groups_generation WHERE person=?").get(id) as { g: number } | undefined)?.g ?? 0);
    const generation = generationNow();
    let facts: PolicyGroupFacts;
    try { facts = await this.directoryReads.withDirectoryRead(who, () => nested.length ? read.call(directory, who, nested) : read.call(directory, who)); }
    catch (error) {
      if (error instanceof HubGroupReadOverload) throw error;
      return { kind: "unknown" };
    }
    if (this.deps.directory !== directory) return { kind: "unknown" };
    // Prism (#4805): a drop since this read started (an administrator's check, a sign-in, 'disabled') superseded it. Its
    // answer is neither used nor recorded — not a stale allow, and not an old refusal that would disable someone who has
    // signed in since. Checked synchronously before the decision and any write below (no await in between).
    if (generationNow() !== generation) return { kind: "unknown" };
    if (facts.kind === "ineligible") {
      if (!facts.person || personKeyString(facts.person) !== id || (facts.reason !== "gone" && facts.reason !== "disabled")) return { kind: "unknown" };
      this.recordIneligible(who);
      return facts;
    }
    const complete = facts.kind === "complete" ? keptFacts({ groups: facts.groups, nestedGroups: facts.nestedGroups }, who, nested, facts.observedAt) : null;
    if (!complete || personKeyString(facts.kind === "complete" ? facts.person : who) !== id || complete.observedAt > this.now()) return { kind: "unknown" };
    const body = JSON.stringify({ groups: complete.groups, ...(nested.length ? { nestedGroups: complete.nestedGroups } : {}) }), at = this.now();
    try {
      // Prism (#4805): the background refresh (not a use) updates a row that still exists, and never inserts one: a row
      // dropped meanwhile (7 days unused, an administrator's check) stays dropped and starts no new idle lifetime.
      if (!use) this.atomic((db) => db.prepare(`UPDATE hub_people_groups SET facts=?, observed_at=? WHERE person=? AND nested=? AND observed_at<?
        AND EXISTS (SELECT 1 FROM hub_people WHERE person=? AND status='active') AND ${UNCHANGED_GENERATION}`)
        .run(body, complete.observedAt, id, nested.join(","), complete.observedAt, id, id, generation));
      else this.atomic((db) => db.prepare(`INSERT INTO hub_people_groups(person, nested, facts, observed_at, last_used_at)
        SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM hub_people WHERE person=? AND status='active') AND ${UNCHANGED_GENERATION}
        ON CONFLICT(person, nested) DO UPDATE SET facts=excluded.facts, observed_at=excluded.observed_at, last_used_at=excluded.last_used_at
        WHERE excluded.observed_at > hub_people_groups.observed_at`)   // Fable R1: an older answer never replaces a newer one
        .run(id, nested.join(","), body, complete.observedAt, at, id, id, generation));
    } catch { /* not kept (the Hub is closing, or the directory settings changed): the answer is still this read's */ }
    return complete;
  }
  /**
   * M-4150 B, "Check with directory now": the person's kept group facts go, and each kept set (the most recently used
   * first, at most HUB_GROUPS_RECHECK_MAX) is read again now while they are eligible. Returns how many were read.
   */
  async recheckGroups(person: PersonKey): Promise<number> {
    const who = Object.freeze(validated(personSchema, person)), id = personKeyString(who);
    const sets = this.atomic((db) => {
      const rows = db.prepare("SELECT nested FROM hub_people_groups WHERE person=? ORDER BY last_used_at DESC, nested LIMIT ?").all(id, HUB_GROUPS_RECHECK_MAX) as { nested: string }[];
      this.dropKeptGroups(db, id);
      return rows.map((r) => (r.nested ? r.nested.split(",") : []));
    });
    let read = 0;
    for (const nested of sets) {
      const active = this.atomic((db) => (db.prepare("SELECT status FROM hub_people WHERE person=?").get(id) as { status: string } | undefined)?.status === "active");
      if (!active) break;
      read++;
      try { await this.readGroups(who, nested, true); } catch { break; }
    }
    return read;
  }
  /**
   * S-300: the person's kept group facts only — never a directory read, never a write (not even the last-used touch). An
   * answer older than HUB_ELIGIBILITY_STALE_MS, none, or a person not 'active' → { kind: "unknown" }. For an
   * administrator's read-only view of someone else's permissions.
   */
  peekKeptGroups(person: PersonKey, nestedIds: readonly string[] = []): PolicyGroupFacts {
    const who = Object.freeze(validated(personSchema, person)), nested = Object.freeze([...new Set(nestedIds)].sort());
    if (nested.length > MAX_POLICY_MEMBERSHIPS || nested.some((g) => !uuid.safeParse(g).success)) return { kind: "unknown" };
    const kept = this.keptGroupRow(personKeyString(who), who, nested);
    return kept && kept.observedAt > this.now() - HUB_ELIGIBILITY_STALE_MS ? kept : { kind: "unknown" };
  }
  /** S-300: the person's kept eligibility only (hub_people), never a directory read or a write; older than the bound → unknown. */
  peekKeptEligibility(person: PersonKey): Eligibility {
    const key = Object.freeze(validated(personSchema, person));
    const row = this.atomic((db) => db.prepare("SELECT status, login_label, display_name, last_checked_at FROM hub_people WHERE person=?").get(personKeyString(key)) as
      { status: string; login_label: string; display_name: string; last_checked_at: number } | undefined);
    if (row?.status === "disabled") return { eligible: false, reason: "disabled" };
    if (row?.status !== "active" || row.last_checked_at <= this.now() - HUB_ELIGIBILITY_STALE_MS) return { eligible: false, reason: "unavailable" };
    return { eligible: true, person: Object.freeze({ key, login: row.login_label, dn: "", groups: Object.freeze([]), ...(row.display_name ? { displayName: row.display_name } : {}) }) };
  }
  /**
   * M-4150 B: drop a person's kept group facts, in the caller's transaction, and advance their drop generation so a read
   * already in flight does not store its (possibly older) answer afterwards (Fable R1, #4805).
   */
  dropKeptGroups(db: Database.Database, id: string): void {
    this.displays.delete(id);
    db.prepare("DELETE FROM hub_people_groups WHERE person=?").run(id);
    db.prepare(`INSERT INTO hub_people_groups_generation(person, generation) VALUES(?, 1)
      ON CONFLICT(person) DO UPDATE SET generation=generation+1`).run(id);
  }
  private keptGroupRow(id: string, who: PersonKey, nested: readonly string[]): (PolicyGroupFacts & { kind: "complete" }) | null {
    const row = this.atomic((db) => db.prepare(`SELECT g.facts, g.observed_at FROM hub_people_groups g JOIN hub_people p ON p.person=g.person
      WHERE g.person=? AND g.nested=? AND p.status='active'`).get(id, nested.join(",")) as { facts: string; observed_at: number } | undefined);
    if (!row) return null;
    try { return keptFacts(JSON.parse(row.facts), who, nested, row.observed_at); } catch { return null; }
  }
  /**
   * The directory's answer for this person now, kept on their row: eligible → 'active' (and their current login); not
   * eligible → 'disabled' and every session of theirs ends (the next request is refused). A directory that cannot answer
   * changes nothing (the last answer stands; nobody is signed out) — it reads as not eligible to this caller only, or
   * throws "unavailable" when asked to. Bounded by the directory admission (over it: "backpressure").
   */
  async readEligibility(person: PersonKey, unavailableThrows = false, audit: string | false = "directory-answer", hooks?: HubEligibilityWriteHooks): Promise<{ login: string; displayName?: string } | null> {
    const selected = Object.freeze(validated(personSchema, person)), id = personKeyString(selected);
    try { return await this.directoryReads.withDirectoryRead(selected, async () => {
      const r = await this.deps.directory.checkEligibility(selected);
      const ok = r.eligible && personKeyString(r.person.key) === id, unavailable = !r.eligible && r.reason === "unavailable";
      this.check();
      if (!unavailable) this.recordEligibility(id, ok ? "active" : r.eligible ? "unknown" : "disabled", audit,
        ok && r.eligible && typeof r.person.login === "string" && r.person.login ? r.person.login : undefined, false, hooks);
      if (unavailableThrows && unavailable) throw new HubProtocolError("unavailable");
      return ok && r.eligible ? { login: r.person.login, ...(r.person.displayName ? { displayName: r.person.displayName } : {}) } : null;
    }); } catch (error) {
      if (error instanceof HubGroupReadOverload) throw new HubProtocolError("backpressure");
      if (error instanceof HubGroupPolicyError) throw new HubProtocolError("unavailable");
      throw error;
    }
  }
  /**
   * M-4143 (the user, 12-04): a definitive "not eligible" the directory gave another Hub path (a management or group
   * check) counts as the person's answer too: their row says so and their sessions end, as the refresh would. Only
   * "gone" or "disabled" count; an outage, a timeout or a busy directory change nothing. Never throws.
   */
  recordIneligible(person: PersonKey): void {
    try {
      const id = personKeyString(validated(personSchema, person));
      this.check();
      // Fable R1 (#4802): a row already 'disabled' is left as it is. A check that read the kept answer (keptEligibility)
      // reports it here too, and that is no new directory answer: stamping it would keep the 12-hour refresh from ever
      // reading the person again, so a person the directory re-enables would stay refused until they sign in.
      this.recordEligibility(id, "disabled", "directory-answer", undefined, true);
    } catch { /* the caller's own refusal stands either way */ }
  }
  /**
   * The one writer of a directory answer on a known person's row: status and check time (and the login, when eligible);
   * anything but 'active' ends their sessions (their next request is refused). A change between 'active' and 'disabled'
   * is audited as `person.eligibility-changed` (the audit log is admin-only), unless `audit` is false (the admin check
   * audits itself). A person with no row is not created here: sign-in does that.
   */
  private recordEligibility(id: string, to: "active" | "disabled" | "unknown", audit: string | false, login?: string, keepDisabled = false, hooks?: HubEligibilityWriteHooks): void {
    this.atomic((db, tx) => {
      hooks?.before();
      this.writeEligibility(db, tx, id, to, audit, login, keepDisabled);
      hooks?.after(db, tx, to);
    });
  }
  private writeEligibility(db: Database.Database, tx: HubTx, id: string, to: "active" | "disabled" | "unknown", audit: string | false, login: string | undefined, keepDisabled: boolean): void {
    {
      this.displays.delete(id);
      const before = db.prepare("SELECT status FROM hub_people WHERE person=?").get(id) as { status: string } | undefined;
      if (!before || (keepDisabled && before.status === "disabled")) return;
      db.prepare("UPDATE hub_people SET status=?, last_checked_at=? WHERE person=?").run(to, this.now(), id);
      if (login) db.prepare("UPDATE hub_people SET login_label=? WHERE person=?").run(login.slice(0, 256), id);
      if (to !== "active") db.prepare("UPDATE hub_sessions SET state='ended' WHERE person=? AND state='active'").run(id);
      if (to !== "active") this.dropKeptGroups(db, id);   // M-4150 B
      if (audit !== false && before.status !== to && (before.status === "active" || before.status === "disabled") && to !== "unknown")
        this.audit(tx, { requestId: audit, actor: { kind: "local-host" }, action: "person.eligibility-changed", result: "completed",
          reasonCode: `${before.status}-to-${to}:${id}` });
    }
  }
}

/**
 * Prism (#4802): a caller's own steps in the transaction that writes a directory answer. `before` runs after the directory
 * has answered and before anything is written (a caller's authority check: throwing writes nothing); `after` runs once
 * it is written, in the same transaction (the caller's audit), so the answer, any session ending and the audit commit together.
 */
export interface HubEligibilityWriteHooks {
  before(): void;
  after(db: Database.Database, tx: HubTx, to: "active" | "disabled" | "unknown"): void;
}

export { HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_STALE_MS };
/** M-4150 B (the leader): kept group facts are refreshed only while used in the last 7 days, and dropped after 7 days unused. */
export const HUB_GROUPS_UNUSED_MS = 7 * 24 * 60 * 60_000;
/** A kept group row's last use is written at most once an hour. */
export const HUB_GROUPS_TOUCH_MS = 60 * 60_000;
/** "Check with directory now" reads again at most this many of the person's kept group sets. */
export const HUB_GROUPS_RECHECK_MAX = 8;
/** Fable R1 (#4805): the person's group rows were not dropped since the read started (parameters: person, generation). */
const UNCHANGED_GENERATION = "COALESCE((SELECT generation FROM hub_people_groups_generation WHERE person=?), 0)=?";
/** A kept group answer, checked as strictly as a live one: the person, ≤ 256 group ids, and only the nested ids asked about. */
function keptFacts(value: unknown, who: PersonKey, nested: readonly string[], observedAt: number): (PolicyGroupFacts & { kind: "complete" }) | null {
  if (!value || typeof value !== "object" || !Number.isSafeInteger(observedAt) || observedAt < 0) return null;
  const { groups, nestedGroups } = value as { groups?: unknown; nestedGroups?: unknown };
  if (!Array.isArray(groups) || groups.length > MAX_POLICY_MEMBERSHIPS || groups.some((g) => !uuid.safeParse(g).success)) return null;
  if (nested.length && (!Array.isArray(nestedGroups) || nestedGroups.length > nested.length
    || nestedGroups.some((g) => typeof g !== "string" || !nested.includes(g)) || new Set(nestedGroups).size !== nestedGroups.length)) return null;
  return Object.freeze({ kind: "complete" as const, person: Object.freeze({ realm: who.realm, objectId: who.objectId }),
    groups: Object.freeze([...new Set(groups as string[])].sort()), ...(nested.length ? { nestedGroups: Object.freeze([...(nestedGroups as string[])].sort()) } : {}), observedAt });
}
export const personFromRow = (row: { realm: string; object_id: string }): PersonKey => ({ realm: row.realm, objectId: row.object_id });
export function personFromString(id: string): PersonKey {
  const at = id.indexOf("/");
  return { realm: id.slice(0, at), objectId: id.slice(at + 1) };
}

/**
 * A login label → the one Hub person it names NOW: exactly one row carries it (a shared or unknown label is refused),
 * and the directory's current login for that person is still that label (a rename — and a colleague later given the old
 * login — never redirects a grant or a pairing to the wrong person). Null otherwise.
 */
export async function personByLogin(core: HubCore, login: string): Promise<PersonKey | null> {
  const label = login.trim();
  if (!label) return null;
  const id = core.atomic((db) => {
    const rows = db.prepare("SELECT person FROM hub_people WHERE login_label=? COLLATE NOCASE").all(label) as { person: string }[];
    return rows.length === 1 ? rows[0]!.person : null;
  });
  if (!id) return null;
  // M-4143: read live (not the kept row): the kept login label is what this check must not trust.
  const person = personFromString(id), now = await core.readEligibility(person);
  return now && now.login.toLowerCase() === label.toLowerCase() ? person : null;
}

/** Only the existing authenticated Hub-admin pairing operation may select an unsigned-in directory owner. */
export async function pairingOwnerByLogin(core: HubCore, ctx: HubRequestContext, input: string): Promise<PersonKey | null> {
  const permit = await core.management(ctx, "join.manage"); permit.assertCurrent();
  const login = input.trim();
  if (!login || login.length > 256) return null;
  const owner = await core.lookupPairingOwner(login);
  await ctx.current(); // No stale admin session may use a lookup completed after it was signed out.
  permit.assertCurrent();
  return owner;
}
