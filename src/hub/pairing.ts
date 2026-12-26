import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { revokeHubFleet } from "./fleet-revocation.js";
import { z } from "zod";
import { HubProtocolError, hash, person, token, uuid, plain, identifier, validated } from "./validation.js";
import { personKeyString, sha256 } from "./identity.js";
import { addHubFleet, type HubTransportState, type HubTransportStore } from "./store.js";
import type { HubActor, HubDirectory, HubRequestContext, PersonKey } from "./types.js";
import type Database from "better-sqlite3";
import { HubGroupAuthorizationError, type HubGroupAuthorization, type HubGroupEnrollmentPermit } from "./group-policy/authorization.js";
import { HubGroupPolicyError, HubGroupReadOverload } from "./group-policy/store.js";
import { HubGroupEnrollmentRefusal } from "./group-policy/resources.js";
import { automaticFleetSlots } from "./enrollment-budget.js";
import { HUB_REVOCATION_CATCH_UP_INTERVAL_MS, HUB_REVOCATION_CATCH_UP_MAX } from "./protocol.js";
import type { HubManagementAuthority, HubManagementPermission } from "./roles/authority.js";
const OWNER_CANCEL_PER_MINUTE = 10;
const TTL = 10 * 60_000;
const secret = () => randomBytes(32).toString("hex");
export interface HubPairingIdentity {
  hubId: string; memberOrigin: string; webOrigin: string; spkiSha256: string; issuerPublicKey: string;
}
export function hubPairingFingerprint(identity: HubPairingIdentity, pairId: string, owner: PersonKey, claimDigest: string): string {
  validated(uuid, identity.hubId); validated(hash, identity.spkiSha256); validated(uuid, pairId); validated(hash, claimDigest); validated(person, owner);
  return sha256(JSON.stringify(["agend-hub-pair-v1", identity.hubId, identity.memberOrigin, identity.spkiSha256,
    identity.issuerPublicKey, identity.webOrigin, pairId, owner.realm, owner.objectId, claimDigest]));
}
export function displayHubFingerprint(fingerprint: string): string {
  return validated(hash, fingerprint).slice(0, 32).toUpperCase().match(/.{4}/g)!.join("-");
}
const pairBody = z.strictObject({ code: z.string().regex(/^[a-f0-9]{12}$/) });
const claimBody = z.strictObject({ pairingId: uuid, fleetId: uuid, claimSecret: token });
export type HubQuickPairingNotice = {
  fleetId: string; generation: number; owner: PersonKey; label: string; at: number; initiatingSessionId: string;
} & ({ source?: "group" | "manual"; codeId?: never } | { source: "code"; codeId: string });
const quickBody = z.strictObject({ label: plain(120).refine(s => s.trim().length > 0) });
export class HubPairingService {
  constructor(private readonly options: { store: HubTransportStore; identity: HubPairingIdentity; directory: HubDirectory;
    enabled(): boolean; now?: () => number; fenceFleet(fleetId: string, reason: "replaced" | "revoked"): void;
    /** M-3205 (Fable #4081 F1): a monotonic clock for the Hub-wide catch-up limit; tests inject one. */
    monotonic?: () => number;
    /** Required when composed with a live member server; reconnect other links after a global version commit. */
    refreshAuthorization?(): void;
    management?: Pick<HubManagementAuthority, "require">;
    directoryReads?: Pick<import("./directory/admission.js").HubDirectoryReads, "withDirectoryRead">;
    /** S5 owns this DB. No transaction is held across directory work; provenance and the actual fleet commit together. */
    enrollment?: { prepare: HubGroupAuthorization["prepareEnrollment"]; prepareManual?: HubGroupAuthorization["prepareManualEnrollment"];
      atomic<T>(work: (database: Database.Database) => T): T };
    /** Required durable outbox. Delivery begins only after the credential transaction has committed. */
    quick?: { enqueue(database: Database.Database, notice: HubQuickPairingNotice, state: HubTransportState): void; committed(): void; prepareCapacity?(): Promise<void> };
    /** New company joins reserve against the SAME personal slots and global automatic headroom. */
    automaticReservations?: { count(owner: PersonKey): number; retained(): number } }) {}
  private now(): number { return this.options.now?.() ?? Date.now(); }
  private check(): void { if (!this.options.enabled()) throw new HubProtocolError("unavailable"); }
  private async eligible(who: PersonKey) {
    this.check(); const owner = Object.freeze(validated(person, who));
    const work = () => this.options.directory.checkEligibility(owner);
    try { return await (this.options.directoryReads ? this.options.directoryReads.withDirectoryRead(owner, work) : work()); }
    catch (error) {
      if (error instanceof HubGroupReadOverload) throw new HubProtocolError("backpressure");
      throw error;
    }
  }
  private async manage(ctx: HubRequestContext, permission: HubManagementPermission) {
    if (this.options.management) return this.options.management.require(ctx, permission);
    const actor = await ctx.requireAdmin(), current = ctx.isCurrent?.bind(ctx);
    return { actor, assertCurrent: () => { this.check(); if (current && current() !== true) throw new HubProtocolError("revoked"); } };
  }
  private audit(actor: HubActor | { kind: "member"; fleetId: string }, action: string, requestId: string, pairingId?: string) {
    // Pairing codes have a public UUID. Only that ID goes in the audit store’s code_id column.
    return { at: this.now(), requestId, ...(pairingId ? { codeId: pairingId } : {}), actor: actor.kind === "directory" ? { kind: "person" as const, person: actor.person } : actor.kind === "member" ? actor : { kind: "local-host" as const }, action, result: "allowed" as "allowed" | "denied" };
  }
  private budget(state: HubTransportState, key: string, maximum = 10): boolean {
    const now = this.now(); state.buckets = state.buckets.filter(x => now - x.since < 60_000);
    const digest = sha256(key), row = state.buckets.find(x => x.key === digest);
    if (!row) { if (state.buckets.length >= 1024) return false; state.buckets.push({ key: digest, since: now, attempts: 1 }); return true; }
    row.attempts = Math.min(row.attempts + 1, maximum + 1); return row.attempts <= maximum;
  }
  private slots(state: HubTransportState, owner: PersonKey, except?: string): number {
    return automaticFleetSlots(state, owner, this.now(), this.options.automaticReservations?.count(owner) ?? 0, except);
  }
  private preparationError(error: unknown): never {
    if ((error instanceof HubGroupAuthorizationError && error.reason === "denied")
      || (error instanceof HubGroupEnrollmentRefusal && error.outcome === "denied")) throw new HubProtocolError("denied");
    if (error instanceof HubGroupPolicyError) throw new HubProtocolError("unavailable");
    throw error;
  }
  /** An admission preparation is discarded uncommitted; claim must obtain its own exact fresh permit. */
  async createQuick(ctx: HubRequestContext, input: unknown): Promise<{ pairingId: string; code: string; expiresAt: number }> {
    const { label } = validated(quickBody, input), enrollment = this.options.enrollment, notices = this.options.quick;
    this.check(); if (!enrollment || !notices) throw new HubProtocolError("unavailable");
    const current = ctx.isCurrent?.bind(ctx), live = () => this.options.enabled() && current?.() === true;
    const owner = validated(person, await ctx.requirePerson()), actor = await ctx.current();
    if (!live() || actor.kind !== "directory" || personKeyString(actor.person) !== personKeyString(owner)) throw new HubProtocolError("revoked");
    const sessionId = validated(identifier, actor.sessionId), id = randomUUID(), fleetId = randomUUID();
    const initial = this.options.store.read();
    if (this.throttled(initial, `quick:${personKeyString(owner)}`, 5) || this.throttled(initial, "quick:all", 48)) throw new HubProtocolError("backpressure");
    // Charge every admitted lookup, including denial/outage, before directory I/O. A failed proof reserves no slot.
    enrollment.atomic(() => {
      if (!live()) throw new HubProtocolError("revoked");
      this.options.store.mutate(this.audit(actor, "pairing.quick-admission", ctx.requestId, id), state => {
        if (!this.budget(state, `quick:${personKeyString(owner)}`, 5) || !this.budget(state, "quick:all", 48)) throw new HubProtocolError("backpressure");
      });
      if (!live()) throw new HubProtocolError("revoked");
    });
    let permit: HubGroupEnrollmentPermit;
    try { permit = await enrollment.prepare({ kind: "fleet", id: fleetId, revision: 1, owner }, { requestId: ctx.requestId, current: live }); }
    catch (error) {
      if (!live()) throw new HubProtocolError("revoked");
      if ((error instanceof HubGroupEnrollmentRefusal && error.outcome === "denied")
        || (error instanceof HubGroupAuthorizationError && error.reason === "denied")) {
        enrollment.atomic(() => {
          if (!live()) throw new HubProtocolError("revoked");
          const current = this.options.store.read();
          for (const old of current.pairings) {
            if (!old.automatic || personKeyString(old.owner) !== personKeyString(owner) || !["offered", "pending"].includes(old.state)) continue;
            this.options.store.mutate(this.audit(actor, "pairing.permission-removed", ctx.requestId, old.id), state => {
              state.pairings = state.pairings.filter(p => p.id !== old.id);
            });
          }
          if (!live()) throw new HubProtocolError("revoked");
        });
      }
      return this.preparationError(error);
    }
    if (!live()) throw new HubProtocolError("revoked");
    if (permit.source !== "group" || permit.maxFleets < 1) throw new HubProtocolError("denied");
    const code = randomBytes(6).toString("hex"), expiresAt = this.now() + TTL;
    enrollment.atomic(() => {
      permit.assertCurrent(); if (!live()) throw new HubProtocolError("revoked");
      this.options.store.mutate(this.audit(actor, "pairing.quick-offered", ctx.requestId, id), state => {
        state.pairings = state.pairings.filter(p => p.expiresAt > this.now());
        const own = state.pairings.filter(p => personKeyString(p.owner) === personKeyString(owner) && (p.state === "offered" || p.state === "pending"));
        if (own.some(p => !p.automatic)) throw new HubProtocolError("conflict");
        // Replace, never accumulate, this person's automatic reservations. Old code/claim secrets stop matching.
        state.pairings = state.pairings.filter(p => !own.some(old => old.id === p.id));
        if ((this.options.automaticReservations?.count(owner) ?? 0) > 0) throw new HubProtocolError("conflict");
        if (state.pairings.length + (this.options.automaticReservations?.retained() ?? 0) >= 48) throw new HubProtocolError("backpressure");
        if (this.slots(state, owner) >= permit.maxFleets) throw new HubProtocolError("backpressure");
        state.pairings.push({ id, owner, codeHash: sha256(code), expiresAt, fleetId, claimHash: null, fingerprint: null,
          ownerConfirmed: false, adminApproved: false, state: "offered", automatic: { label, initiatingSessionId: sessionId } });
      });
      permit.assertCurrent(); if (!live()) throw new HubProtocolError("revoked");
    });
    return { pairingId: id, code, expiresAt };
  }
  async stopQuick(ctx: HubRequestContext, pairId: string): Promise<void> { return this.endOwned(ctx, pairId, "pairing.quick-stopped", true); }
  /** M-5221: a person ends their own pairing before it connects, whoever made its code. It only removes the row: nothing is
   *  granted, and one that is already claimed (a Fleet) is not found here. */
  async cancelOwned(ctx: HubRequestContext, pairId: string): Promise<void> { return this.endOwned(ctx, pairId, "pairing.owner-cancelled", false); }
  private async endOwned(ctx: HubRequestContext, pairId: string, action: string, automaticOnly: boolean): Promise<void> {
    validated(uuid, pairId); const owner = validated(person, await ctx.requirePerson()); this.check();
    if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
    const key = `cancel:${personKeyString(owner)}`;
    if (!automaticOnly && this.throttled(this.options.store.read(), key, OWNER_CANCEL_PER_MINUTE)) throw new HubProtocolError("backpressure");
    const event = this.audit({ kind: "directory", person: owner, sessionId: "" }, action, ctx.requestId, pairId);
    const write = () => this.options.store.mutate(event, state => {
      if (!automaticOnly && !this.budget(state, key, OWNER_CANCEL_PER_MINUTE)) throw new HubProtocolError("backpressure");
      const p = state.pairings.find(p => p.id === pairId);
      if (!p || personKeyString(p.owner) !== personKeyString(owner) || !["offered", "pending"].includes(p.state) || (automaticOnly && !p.automatic)) {
        if (automaticOnly) throw new HubProtocolError("not-found");
        // Commit the attempt even on a miss. Return the same 404 for every inaccessible ID.
        event.result = "denied";
        return;
      }
      if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
      state.pairings = state.pairings.filter(p => p.id !== pairId);
    });
    if (this.options.enrollment) {
      this.options.enrollment.atomic(() => { write(); if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); });
    } else {
      if (automaticOnly) throw new HubProtocolError("unavailable");
      write();
    }
    if (event.result === "denied") throw new HubProtocolError("not-found");
  }
  async create(ctx: HubRequestContext, owner: PersonKey): Promise<{ pairingId: string; code: string; expiresAt: number }> {
    owner = validated(person, owner); this.check();
    const permit = await this.manage(ctx, "join.manage"); permit.assertCurrent();
    const eligible = await this.eligible(owner);
    permit.assertCurrent();
    if (!eligible.eligible || personKeyString(eligible.person.key) !== personKeyString(owner)) throw new HubProtocolError("denied");
    const id = randomUUID(), code = randomBytes(6).toString("hex"), expiresAt = this.now() + TTL;
    this.options.store.mutate(this.audit(permit.actor, "pairing.created", ctx.requestId, id), state => {
      permit.assertCurrent();
      state.pairings = state.pairings.filter(p => p.expiresAt > this.now());
      if (state.pairings.length + (this.options.automaticReservations?.retained() ?? 0) >= 64) throw new HubProtocolError("backpressure");
      state.pairings.push({ id, owner: { ...owner }, codeHash: sha256(code), expiresAt, fleetId: null, claimHash: null, fingerprint: null,
        ownerConfirmed: false, adminApproved: false, state: "offered" });
    }, () => permit.assertCurrent());
    permit.assertCurrent();
    return { pairingId: id, code, expiresAt };
  }
  /** Unauthenticated bootstrap accepts a code only: no cookies, passwords, exports or directory attributes. */
  pair(input: unknown): { pairingId: string; fleetId: string; claimSecret: string; fingerprint: string; expiresAt: number; hub: HubPairingIdentity; owner: PersonKey } {
    const { code } = validated(pairBody, input); this.check();
    const invalid = this.options.store.read().buckets.find(b => b.key === sha256("pair:invalid"));
    if (invalid && this.now() - invalid.since < 60_000 && invalid.attempts > 10
      && !this.options.store.read().pairings.some(p => p.codeHash === sha256(code))) throw new HubProtocolError("denied");
    const claimSecret = secret(), claimHash = sha256(claimSecret), fleetId = randomUUID();
    const event = this.audit({ kind: "member", fleetId }, "pairing.claim-requested", randomUUID());
    const result = this.options.store.mutate(event, state => {
      const p = state.pairings.find(p => p.codeHash === sha256(code) && p.state === "offered" && p.expiresAt > this.now());
      if (!p) { this.budget(state, "pair:invalid"); event.result = "denied"; return null; }
      event.codeId = p.id;
      if (!this.budget(state, `pair:${p.id}`)) { event.result = "denied"; return null; }
      p.codeHash = null; p.claimHash = claimHash; p.fleetId = p.automatic ? p.fleetId : fleetId; p.state = "pending";
      if (event.actor.kind === "member" && p.fleetId) event.actor.fleetId = p.fleetId;
      p.fingerprint = hubPairingFingerprint(this.options.identity, p.id, p.owner, claimHash);
      return { pairingId: p.id, fleetId: p.fleetId!, claimSecret, fingerprint: p.fingerprint, expiresAt: p.expiresAt, hub: { hubId: this.options.identity.hubId, memberOrigin: this.options.identity.memberOrigin, webOrigin: this.options.identity.webOrigin, spkiSha256: this.options.identity.spkiSha256, issuerPublicKey: this.options.identity.issuerPublicKey }, owner: { ...p.owner } };
    });
    if (!result) throw new HubProtocolError("denied"); return result;
  }
  async confirmOwner(ctx: HubRequestContext, pairId: string, fingerprint: string): Promise<void> {
    validated(uuid, pairId); validated(hash, fingerprint); const owner = await ctx.requirePerson(); this.check();
    const automatic = !!this.options.store.read().pairings.find(p => p.id === pairId)?.automatic;
    const write = () => this.options.store.mutate(this.audit({ kind: "directory", person: owner, sessionId: "" }, "pairing.owner-confirmed", ctx.requestId, pairId), state => {
      const p = state.pairings.find(p => p.id === pairId);
      if (!p || p.state !== "pending" || p.expiresAt <= this.now() || p.fingerprint !== fingerprint || personKeyString(p.owner) !== personKeyString(owner)) throw new HubProtocolError("denied");
      p.ownerConfirmed = true;
    });
    if (automatic) {
      if (!this.options.enrollment || ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
      this.options.enrollment.atomic(() => { write(); if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); });
    } else write();
  }
  async approve(ctx: HubRequestContext, pairId: string, fingerprint: string): Promise<void> {
    validated(uuid, pairId); validated(hash, fingerprint); const permit = await this.manage(ctx, "join.manage"); permit.assertCurrent();
    const found = permit.actor; this.check();
    const admin = found.kind === "directory" ? { ...found, person: validated(person, found.person) } : found;
    const enrollment = this.options.enrollment;
    let proof: HubGroupEnrollmentPermit | undefined;
    const selected = this.options.store.read().pairings.find(p => p.id === pairId);
    if (enrollment?.prepareManual) {
      if (admin.kind !== "directory" || !selected || selected.state !== "pending" || !selected.ownerConfirmed
        || selected.expiresAt <= this.now() || selected.fingerprint !== fingerprint || !selected.fleetId) throw new HubProtocolError("denied");
      const owner = validated(person, selected.owner), who = validated(person, admin.person);
      const eligible = await this.eligible(owner);
      // Keep the existing signed-out response after a held read; the permit still proves all authority below.
      if (ctx.isCurrent?.() === false) await ctx.current();
      permit.assertCurrent();
      if (!eligible.eligible) throw new HubProtocolError(eligible.reason === "unavailable" ? "unavailable" : "denied");
      if (personKeyString(eligible.person.key) !== personKeyString(owner)) throw new HubProtocolError("denied");
      if (!this.options.management) {
        const again = await ctx.requireAdmin(); this.check();
        if (again.kind !== "directory" || personKeyString(again.person) !== personKeyString(who)) throw new HubProtocolError("denied");
      }
      try {
        proof = await enrollment.prepareManual({ kind: "fleet", id: selected.fleetId, revision: 1, owner }, who,
          { requestId: ctx.requestId, current: () => { permit.assertCurrent(); return this.options.enabled() && selected.expiresAt > this.now() && (ctx.isCurrent?.() ?? true); } });
      } catch (error) {
        if ((error instanceof HubGroupEnrollmentRefusal && error.outcome === "denied")
          || (error instanceof HubGroupAuthorizationError && error.reason === "denied")) throw new HubProtocolError("denied");
        if (error instanceof HubGroupPolicyError) throw new HubProtocolError("unavailable");
        throw error;
      }
    }
    const write = () => this.options.store.mutate(this.audit(admin, "pairing.approved", ctx.requestId, pairId), state => {
      permit.assertCurrent();
      const p = state.pairings.find(p => p.id === pairId);
      if (!p || p.state !== "pending" || p.expiresAt <= this.now() || p.fingerprint !== fingerprint || !p.ownerConfirmed) throw new HubProtocolError("denied");
      if (proof && (!selected || p.fleetId !== selected.fleetId || personKeyString(p.owner) !== personKeyString(selected.owner))) throw new HubProtocolError("denied");
      proof?.assertCurrent();
      p.adminApproved = true;
      if (admin.kind === "directory") p.approvedBy = validated(person, admin.person);
    }, () => { permit.assertCurrent(); proof?.assertCurrent(); });
    try {
      if (proof && enrollment) enrollment.atomic(() => { write(); proof!.assertCurrent(); });
      else write();
    } catch (error) {
      if (error instanceof HubGroupPolicyError) throw new HubProtocolError("unavailable");
      throw error;
    }
  }
  private throttled(state: HubTransportState, key: string, maximum: number): boolean {
    const bucket = state.buckets.find(b => b.key === sha256(key));
    return !!bucket && this.now() - bucket.since < 60_000 && bucket.attempts >= maximum;
  }
  async claim(input: unknown): Promise<{ status: "pending" } | { status: "approved"; fleetId: string; credential: string }> {
    const body = validated(claimBody, input); this.check(); const credential = secret();
    const matches = (p: HubTransportState["pairings"][number]) => p.id === body.pairingId && p.fleetId === body.fleetId && p.claimHash === sha256(body.claimSecret)
      && p.state === "pending" && p.expiresAt > this.now();
    const initial = this.options.store.read(), offered = initial.pairings.find(matches);
    const owner = offered ? validated(person, offered.owner) : null, enrollment = this.options.enrollment;
    const key = offered ? `claim:${offered.id}` : "claim:invalid", maximum = offered ? 60 : 10;
    // Already-throttled requests publish no additional audit/floor write. Valid claims have their own budget.
    if (this.throttled(initial, key, maximum)) throw new HubProtocolError("denied");
    let eligible = false;
    if (owner) {
      const result = await this.eligible(owner);
      eligible = result.eligible && personKeyString(result.person.key) === personKeyString(owner);
    }
    this.check();
    let prepared: HubGroupEnrollmentPermit | undefined, enrollmentRefusal: HubProtocolError | undefined;
    const selected = this.options.store.read().pairings.find(matches);
    if (enrollment && eligible && owner && selected?.ownerConfirmed && (selected.adminApproved || selected.automatic)
      && personKeyString(selected.owner) === personKeyString(owner) && selected.fingerprint === offered?.fingerprint) {
      try {
        const resource = { kind: "fleet" as const, id: body.fleetId, revision: 1, owner };
        const context = { requestId: randomUUID(), current: () => this.options.enabled() && selected.expiresAt > this.now() };
        if (selected.automatic) prepared = await enrollment.prepare(resource, context);
        else if (enrollment.prepareManual) {
          // An old boolean approval is not an authenticated manual-grant identity. It needs a new explicit approval.
          if (selected.approvedBy) prepared = await enrollment.prepareManual(resource, selected.approvedBy, context);
        } else prepared = await enrollment.prepare(resource, context);
      } catch (error) {
        if ((error instanceof HubGroupAuthorizationError && error.reason === "denied")
          || (error instanceof HubGroupEnrollmentRefusal && error.outcome === "denied")) enrollmentRefusal = new HubProtocolError("denied");
        else if (error instanceof HubGroupPolicyError) enrollmentRefusal = new HubProtocolError("unavailable");
        else throw error;
      }
    }
    if (selected?.automatic && this.options.quick?.prepareCapacity) {
      await this.options.quick.prepareCapacity();
    }
    this.check();
    const event = { ...this.audit({ kind: "member" as const, fleetId: body.fleetId }, "pairing.claimed", randomUUID()), result: "denied" as "allowed" | "denied" };
    const write = () => this.options.store.mutate(event, (state, database) => {
      // Recheck after directory I/O: concurrent polling or claim consumption cannot bypass the durable budget.
      const p = state.pairings.find(matches), liveKey = p ? `claim:${p.id}` : "claim:invalid", limit = p ? 60 : 10;
      // Only the live match can identify the audit target, even when authorization later denies the claim.
      if (p) event.codeId = p.id;
      if (this.throttled(state, liveKey, limit)) throw new HubProtocolError("denied");
      if (!this.budget(state, liveKey, limit) || !p || !eligible || !owner || personKeyString(p.owner) !== personKeyString(owner)
        || p.fingerprint !== offered?.fingerprint) return null;
      // Group refusal still consumes the existing durable claim budget, without issuing authority or provenance.
      if (enrollmentRefusal) {
        if (p.automatic && enrollmentRefusal.code === "denied") state.pairings = state.pairings.filter(row => row.id !== p.id);
        return null;
      }
      if (!p.ownerConfirmed || (!p.adminApproved && !p.automatic)) { event.result = "allowed"; event.action = "pairing.claim-pending"; return { status: "pending" as const }; }
      // Confirmations may arrive during the eligibility await. A later claim must obtain its own preparation first.
      if (enrollment && !prepared) { event.result = "allowed"; event.action = "pairing.claim-pending"; return { status: "pending" as const }; }
      prepared?.assertCurrent();
      if (p.automatic && (!prepared || prepared.source !== "group" || !this.options.quick)) return null;
      if (prepared?.source === "group" && state.fleets.filter(f => f.status === "active" && f.credentialHash
        && personKeyString(f.owner) === personKeyString(owner)).length >= prepared.maxFleets) return null;
      if (p.automatic && prepared && this.slots(state, owner, p.id) >= prepared.maxFleets) return null;
      p.state = "claimed"; p.claimHash = null;
      addHubFleet(state, database, { id: body.fleetId, owner: p.owner, credentialHash: sha256(credential), generation: 1, status: "active",
        ...(p.automatic ? { label: p.automatic.label } : {}) });
      if (p.automatic) event.action = "pairing.automatically-approved";
      event.result = "allowed";
      return { status: "approved" as const, fleetId: body.fleetId, credential };
    }, prepared ? () => prepared.assertCurrent() : undefined);
    let outcome: ReturnType<typeof write>;
    try {
      outcome = prepared && enrollment ? enrollment.atomic(database => {
        const result = write();
        if (result?.status === "approved") {
          prepared.commit(database);
          if (selected?.automatic) {
            if (!this.options.quick || !owner) throw new HubProtocolError("unavailable");
            this.options.quick.enqueue(database, { fleetId: body.fleetId, generation: 1, owner, label: selected.automatic.label,
              at: this.now(), initiatingSessionId: selected.automatic.initiatingSessionId }, this.options.store.read());
          }
          const committed = this.options.store.read(), fleet = committed.fleets.find(f => f.id === body.fleetId), pairing = committed.pairings.find(p => p.id === body.pairingId);
          if (!fleet || fleet.status !== "active" || fleet.generation !== 1 || fleet.credentialHash !== sha256(credential)
            || !owner || personKeyString(fleet.owner) !== personKeyString(owner) || pairing?.state !== "claimed" || pairing.claimHash !== null
            || pairing.fleetId !== body.fleetId || personKeyString(pairing.owner) !== personKeyString(owner) || !pairing.ownerConfirmed
            || (!pairing.adminApproved && !pairing.automatic) || JSON.stringify(pairing.automatic) !== JSON.stringify(selected?.automatic)
            || pairing.fingerprint !== selected?.fingerprint || pairing.expiresAt !== selected.expiresAt
            || JSON.stringify(pairing.approvedBy) !== JSON.stringify(selected.approvedBy)) throw new HubProtocolError("unavailable");
        }
        prepared.assertCurrent(); return result;
      }) : write();
    } catch (error) {
      if (error instanceof HubGroupPolicyError) throw new HubProtocolError("unavailable");
      throw error;
    }
    if (enrollmentRefusal) throw enrollmentRefusal;
    if (!outcome) throw new HubProtocolError("denied");
    // Delivery failure cannot erase a committed credential response; the durable outbox retains the work.
    if (outcome.status === "approved" && selected?.automatic) { try { this.options.quick?.committed(); } catch { /* durable retry */ } }
    return outcome;
  }
  authenticate(credential: string): { fleetId: string; owner: PersonKey; generation: number } {
    validated(token, credential); this.check(); const digest = Buffer.from(sha256(credential), "hex");
    const fleet = this.options.store.read().fleets.find(f => f.status === "active" && f.credentialHash && timingSafeEqual(digest, Buffer.from(f.credentialHash, "hex")));
    if (!fleet) throw new HubProtocolError("denied"); return { fleetId: fleet.id, owner: fleet.owner, generation: fleet.generation };
  }
  /**
   * #3429 B: the transport row alone — active at this generation with exactly this authorization version — without the
   * Hub's liveness gate. Only for a recheck inside the caller's own uncommitted decision, whose own head advance already
   * makes the Hub's liveness say no (compose live()); never an admission check.
   */
  bindingRow(fleetId: string, generation: number, revocationVersion: number): boolean {
    try { const f = this.options.store.fleetHead(fleetId);
      return f?.status === "active" && f.generation === generation && f.revocationVersion === revocationVersion;
    } catch { return false; }
  }
  bindingCurrent(fleetId: string, generation: number, revocationVersion?: number): boolean {
    try { this.check(); const f = this.options.store.fleetHead(fleetId);
      return f?.status === "active" && f.generation === generation && (revocationVersion === undefined || f.revocationVersion === revocationVersion);
    } catch { return false; }
  }
  async connect(credential: string, revocationFloor?: number): Promise<{ fleetId: string; owner: PersonKey; generation: number; linkEpoch: number; revocationVersion: number; caughtUp?: { from: number; to: number } }> {
    let f = this.authenticate(credential);
    const eligible = await this.eligible(f.owner);
    if (!eligible.eligible || personKeyString(eligible.person.key) !== personKeyString(f.owner)) throw new HubProtocolError("denied");
    f = this.authenticate(credential);
    // M-3205: only after the credential and its owner check out, and only upward.
    const caughtUp = revocationFloor === undefined ? undefined : this.catchUpRevocation(f.fleetId, revocationFloor);
    this.options.fenceFleet(f.fleetId, "replaced");
    return this.options.store.mutate(this.audit({ kind: "member", fleetId: f.fleetId }, "member.connected", randomUUID()), state => {
      const current = state.fleets.find(x => x.id === f.fleetId);
      if (!current || current.generation !== f.generation || current.status !== "active") throw new HubProtocolError("stale");
      state.nextLinkEpoch++; return { ...f, linkEpoch: state.nextLinkEpoch, revocationVersion: state.revocationVersion, ...(caughtUp ? { caughtUp } : {}) };
    });
  }
  /**
   * M-3205: an authenticated member has seen a higher authorization version than this Hub holds — the Hub was restored from
   * a backup (or its upgrade's own changes were rolled back with it). Raise the version to that floor in one audited change.
   * Raising only invalidates older leases (every connected Fleet reconnects, as after any authorization change); it never
   * restores anything a restore took away. Out-of-range floors are ignored, and the member then stays held as before.
   */
  private lastCatchUp: number | null = null;
  private catchUpRevocation(fleetId: string, floor: number): { from: number; to: number } | undefined {
    const from = this.options.store.read().revocationVersion;
    if (!Number.isSafeInteger(floor) || floor <= from || floor - from > HUB_REVOCATION_CATCH_UP_MAX) return undefined;
    // Fable #4081 F1: each catch-up reconnects every Fleet, so one member must not be able to churn the Hub on demand.
    // At most one catch-up per interval, Hub-wide (a restored Hub catches up once); a member refused here stays held as
    // before this change and catches the Hub up on a retry after the interval.
    const at = (this.options.monotonic ?? performance.now.bind(performance))();
    if (this.lastCatchUp !== null && at - this.lastCatchUp < HUB_REVOCATION_CATCH_UP_INTERVAL_MS) return undefined;
    const result = this.options.store.mutate({ ...this.audit({ kind: "member", fleetId }, "member.revocation-caught-up", randomUUID()), fleetId }, state => {
      if (floor <= state.revocationVersion) return undefined;
      const before = state.revocationVersion; state.revocationVersion = floor; return { from: before, to: floor };
    });
    if (result) this.lastCatchUp = at;
    return result;
  }
  async revoke(ctx: HubRequestContext, fleetId: string): Promise<void> {
    validated(uuid, fleetId); const permit = await this.manage(ctx, "fleets.manage"); permit.assertCurrent(); this.check(); this.options.fenceFleet(fleetId, "revoked");
    this.options.store.mutate({ ...this.audit(permit.actor, "member.revoked", ctx.requestId), fleetId }, state => {
      permit.assertCurrent();
      const f = state.fleets.find(f => f.id === fleetId); if (!f) throw new HubProtocolError("not-found");
      revokeHubFleet(state, f);
    }, () => permit.assertCurrent());
    // The version is global. Other members keep their credentials and reconnect immediately,
    // rather than keeping a stale socket until its next heartbeat. Never refresh before commit.
    this.options.refreshAuthorization?.();
  }
  /** Only the exact authenticated current link can remove itself; payloads carry no target. */
  leave(link: { fleetId: string; owner: PersonKey; current(): boolean }, requestId: string): void {
    validated(uuid, requestId); this.check();
    if (!link.current()) throw new HubProtocolError("stale");
    this.options.store.mutate({ ...this.audit({ kind: "member", fleetId: link.fleetId }, "member.left", requestId), fleetId: link.fleetId }, state => {
      const f = state.fleets.find(f => f.id === link.fleetId);
      if (!link.current() || !f || f.status !== "active" || !f.credentialHash
        || personKeyString(f.owner) !== personKeyString(link.owner)) throw new HubProtocolError("denied");
      revokeHubFleet(state, f);
    }, () => { if (!link.current()) throw new HubProtocolError("stale"); });
    this.options.fenceFleet(link.fleetId, "revoked");
    this.options.refreshAuthorization?.();
  }
  /** Narrowing only: neither a group allowance nor knowledge of another fleet's ID confers ownership. */
  async revokeOwned(ctx: HubRequestContext, fleetId: string, generation: number): Promise<void> {
    validated(uuid, fleetId);
    if (!Number.isSafeInteger(generation) || generation < 1) throw new HubProtocolError("invalid");
    const current = ctx.isCurrent?.bind(ctx), owner = validated(person, await ctx.requirePerson()); this.check();
    if (current?.() !== true) throw new HubProtocolError("revoked");
    const same = (f: HubTransportState["fleets"][number] | undefined) => f?.status === "active" && f.generation === generation
      && personKeyString(f.owner) === personKeyString(owner);
    if (!same(this.options.store.read().fleets.find(f => f.id === fleetId))) throw new HubProtocolError("not-found");
    const enrollment = this.options.enrollment;
    if (!enrollment) throw new HubProtocolError("unavailable");
    enrollment.atomic(() => {
      const event = { ...this.audit({ kind: "directory" as const, person: owner, sessionId: "" }, "member.owner-revoked", ctx.requestId), fleetId };
      this.options.store.mutate(event, state => {
        const f = state.fleets.find(f => f.id === fleetId);
        if (!current?.() || !same(f)) throw new HubProtocolError("not-found");
        revokeHubFleet(state, f!);
      });
      const f = this.options.store.read().fleets.find(f => f.id === fleetId);
      if (!current?.() || f?.status !== "revoked" || f.generation !== generation + 1 || f.credentialHash !== null
        || personKeyString(f.owner) !== personKeyString(owner)) throw new HubProtocolError("unavailable");
    });
    this.options.fenceFleet(fleetId, "revoked");
    this.options.refreshAuthorization?.();
  }
}
