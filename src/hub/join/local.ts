/** One private Fleet operation. Original requester + confirmer authority survives Settings completion, never its execution token. */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomInt, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CompanyJoinClient, CompanyJoinClockError, CompanyJoinRemoteError, CompanyJoinReachError, type CompanyJoinRequestTrace } from "./client.js";
import { HUB_CLOCK_WARN_MS } from "../clock.js";
import { CompanyCertificateTrust, pilotTrustChoice, type PilotTrustChoice } from "./certificate-trust.js";
import { hostname } from "node:os";
import { readDisplay, saveStartDisplay, settleDisplay, type CompanyDisplay } from "./display.js";
import { saveHubOwnerName } from "../display-name.js";
import { CompanyTrustStore, CompanyIdentityChanged } from "./trust.js";
import { ENROLMENT_CODE, normalEnrolmentCode, parseCompanyAddress, verifyCompanyDescriptor } from "./descriptor.js";
export { ENROLMENT_CODE, normalEnrolmentCode } from "./descriptor.js";
import { canonicalFleetOrigin, companyIdentityDigest, type JoinIdentity, pkceChallenge, requireSeparateJoinHosts, CompanyBrowserHostnameConflict } from "./protocol.js";
import { hash, uuid, epoch, person, token, validated, HubProtocolError, parseStrictJson } from "../validation.js";
import { sha256, issuerKeyId } from "../identity.js";
import { HubMemberProfileStore, profileSchema, validateHubBinding, type HubMemberProfile } from "../profile.js";
import { HubMemberWebOriginStore } from "../web-origin.js";
import { HubMemberRelocationStore, completeRelocationPin, knownMemberOrigins } from "../member-origin.js";
import { ensurePrivateDirectory, readPrivateFile } from "../private-files.js";
import { syncJoinPrivate, syncJoinDirectory, writeJoinPrivate, createJoinPrivate } from "./private.js";
import { createLocalJoin, currentLocalJoinId, deleteLocalJoin, LOCAL_JOIN_OPEN_LIMIT, LOCAL_JOIN_RETENTION_MS, readLocalJoin, saveLocalJoin, selectLocalJoin,
  type LocalJoinJournal, type JoinLocalSnapshot, type JoinLocalAuthority, type JoinLocalSession } from "./local-journal.js";
export type { JoinLocalAuthority, JoinLocalSession } from "./local-journal.js";
const remoteSchema = z.strictObject({ state: z.enum(["pending", "identity-approved", "issued", "acknowledged", "undeliverable", "ended", "revoked"]),
  reason: z.string().max(64).nullable(), issued: z.boolean(), fleetId: uuid.nullable(), generation: epoch.nullable(),
  outerDeadline: epoch, redeemDeadline: epoch.nullable(), deliveryDeadline: epoch.nullable() });
const deliveredSchema = remoteSchema.extend({ owner: person, credential: token, hub: profileSchema.shape.hub, certificatePem: profileSchema.shape.certificatePem,
  // M-2921 / S1.3: display only, sent when asked for (X-AgEnD-Join-Display); a Hub that predates them sends neither.
  ownerLabel: z.string().max(200).optional(), hubName: z.string().max(200).optional() });
const pushedSchema = z.strictObject({ requestId: uuid, expiresAt: epoch, browserAction: z.string().max(2048) });
/** #4982 r2: the client's shape check for a remote-state answer (the same validation the caller runs after). */
const remote = (value: unknown) => validated(remoteSchema, value);
interface Options {
  home: string; client?: Pick<CompanyJoinClient, "discover" | "command"> & Partial<Pick<CompanyJoinClient, "inspectCertificate">>; now?(): number; schedule?: false;
  pilotTrustEnabled?(): boolean;
  /**
   * M-4266 (S-362's held line, grown): one line per join step for the Fleet log, keyed by operationId — start (accepted or
   * refused, with its code), each Hub request (client.ts trace; repeated status polls only when they change), the Hub's
   * status, redeem, saved, held / expired, cancel, resume, retire. Words, numbers, host names and addresses only: never a
   * key, token, verifier, proof, code, label, body or person.
   */
  log?(event: string, fields: Record<string, string | number | boolean | null>): void;
  /** Relevant membership/binding incarnation only; unrelated Settings edits do not revoke consent. */
  snapshot(): JoinLocalSnapshot;
  /** Synchronous, already-confirmed internal patch. accept() captures ONLY that owned write, before yielding. */
  enableMembership(current: () => boolean, accept: () => void): void;
  activate(): void; link(): "online" | "offline";
}
interface Operation { record: LocalJoinJournal; authority: JoinLocalAuthority; generation: number; busy?: Promise<void>; nextPollAt?: number;
  /** S1 (M-2921): what holds the pending request at the Hub right now (from its last status; not saved — the next poll says again). */
  waiting?: JoinWaiting | null;
  /** M-4266: the Hub status last logged (state, reason, issued), so the log says a change once, not every poll. */
  logged?: string }
/** S1: the Hub's nonterminal obstructions on a pending request (cleared once approved; the same request can go on after). */
const JOIN_WAITING = ["offer-pending", "limit-reached", "denied", "backpressure"] as const;
export type JoinWaiting = typeof JOIN_WAITING[number];
const sameSnapshot = (a: JoinLocalSnapshot, b: JoinLocalSnapshot) => a.membership === b.membership && a.binding === b.binding;
export class CompanyJoinController {
  private readonly client: NonNullable<Options["client"]>;
  private active: Operation | null = null; private generation = 0; private closed = false; private timer?: NodeJS.Timeout; private starting = false;
  constructor(private readonly options: Options) {
    this.client = options.client ?? new CompanyJoinClient({ trace: entry => this.traced(entry) });
    if (options.schedule !== false) {
      const schedule = () => { this.timer = setTimeout(() => {
        if (this.closed) return; const op = this.active; if (op) void this.advance(op); schedule();
      }, 1250 + randomInt(501)); this.timer.unref(); };
      schedule();
    }
  }
  private now() { return this.options.now?.() ?? Date.now(); }
  /** M-4266: a log line, never failing the step it describes. Only bounded words reach it (see Options.log). */
  private note(event: string, fields: Record<string, unknown>): void {
    try {
      const out: Record<string, string | number | boolean | null> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (v === undefined) continue;
        out[k] = typeof v === "number" || typeof v === "boolean" || v === null ? v : logWord(v) ?? "?";
      }
      this.options.log?.(event, out);
    } catch { /* logging only */ }
  }
  private readonly polls = new Map<string, string>();
  /** M-4266: a Hub request's trace (client.ts). A status poll every ~1.5 s is logged when its outcome changes, not each time. */
  traced(entry: CompanyJoinRequestTrace): void {
    if (entry.request === "status" || entry.request === "status.challenge") {
      const id = `${entry.operationId ?? ""}:${entry.request}`, key = [entry.result, entry.status, entry.error, entry.hubCode, entry.ip, entry.phase,
        Math.abs(entry.clockOffsetMs ?? 0) > HUB_CLOCK_WARN_MS].join("|");
      if (this.polls.get(id) === key) return;
      this.polls.delete(id); this.polls.set(id, key);
      if (this.polls.size > 64) this.polls.delete(this.polls.keys().next().value!);
    }
    this.note("request", { ...entry });
  }
  private pilotEnabled() { return this.options.pilotTrustEnabled?.() === true; }
  private async discover(origin: string, current: () => boolean, display = false, choice?: PilotTrustChoice, descriptor = false, operationId?: string,
    clock?: (offsetMs: number) => void) {
    const extras = { ...(display ? { display: true } : {}), ...(descriptor ? { descriptor: true } : {}), ...(operationId ? { operationId } : {}), ...(clock ? { clock } : {}) };
    try { return { metadata: await this.client.discover(origin, current, extras), pilot: false }; }
    catch (error) {
      if (!(error instanceof CompanyJoinReachError) || error.kind !== "certificate" || !this.pilotEnabled()) throw error;
      const store = new CompanyCertificateTrust(this.options.home), previous = store.read(origin);
      if (choice && choice.previous !== previous) throw new HubProtocolError("stale");
      const fingerprint = choice?.fingerprint ?? previous;
      if (!fingerprint) throw error;
      const enabled = () => current() && this.pilotEnabled();
      const metadata = await this.client.discover(origin, enabled, { ...extras, certificateFingerprint: fingerprint });
      if (!enabled()) throw new HubProtocolError("stale");
      return { metadata, pilot: true };
    }
  }
  private own(r: LocalJoinJournal, session: JoinLocalSession): void {
    if (this.closed || !session.current() || r.sessionId !== session.sessionId || r.authorityEpoch !== session.authorityEpoch)
      throw new HubProtocolError("denied");
  }
  private live(op: Operation): boolean {
    return !this.closed && this.active === op && op.generation === this.generation && op.authority.session.current()
      && op.authority.confirmedCurrent() && sameSnapshot(op.record.snapshot, this.options.snapshot()) && this.now() < op.record.deadline
      && !["cancelled", "ended"].includes(op.record.stage);
  }
  private persist(op: Operation, patch: Partial<LocalJoinJournal>, current: () => boolean = () => this.live(op)): void {
    const next = { ...op.record, ...patch }; saveLocalJoin(this.options.home, next, current); op.record = next;
  }
  private expiredUnissued(r: LocalJoinJournal): boolean {
    // A lost redeem reply may have issued a credential. Its exact recovery remains required after expiry.
    return !r.issued && r.outcomeKnown && this.now() >= r.deadline;
  }
  private view(r: LocalJoinJournal) {
    const expired = this.expiredUnissued(r) && !["cancelled", "ended"].includes(r.stage);
    return { operationId: r.operationId, handoffId: r.handoffId, state: expired ? "ended" : r.stage === "active" ? "saved" : r.stage === "pending" ? "awaiting-sign-in" : r.stage === "preparing" ? "joining" : r.stage,
      // #4977: a held attempt past its deadline can no longer be recovered (resume answers "expired"): say so, not its old reason.
      reason: expired || r.stage === "held" && this.now() >= r.deadline ? "expired" : r.reason, hubOrigin: r.binding.hub.webOrigin, memberOrigin: r.binding.hub.memberOrigin, expiresAt: r.deadline, issued: r.issued, outcomeKnown: r.outcomeKnown,
      fleetId: r.issued ? r.binding.fleetId : null, ...(r.stage === "active" ? { link: this.options.link() } : {}),
      waiting: r.stage === "pending" && !expired && this.active?.record.operationId === r.operationId ? this.active.waiting ?? null : null };
  }
  private assertUnbound(): void {
    if (this.bound()) throw new HubProtocolError("conflict");
  }
  bound(): boolean {
    const state = this.memberState();
    // Even an incomplete/disconnected binding must be explicitly retired through its existing local flow first.
    if (state.hubId !== undefined) return true;
    const root = join(this.options.home, "hub-member");
    if (!existsSync(root)) return false;
    return readdirSync(root, { withFileTypes: true }).some(entry => {
      if (!uuid.safeParse(entry.name).success) return false;
      if (!entry.isDirectory() || existsSync(join(root, entry.name, "pending.json"))) return true;
      const digest = new HubMemberProfileStore(this.options.home, entry.name).profileDigest();
      return digest !== null && !state.retired.some(r => r.hubId === entry.name && r.profile === digest);
    });
  }
  private memberState() {
    const path = "hub-member/state.json";
    const raw = existsSync(join(this.options.home, path)) ? parseStrictJson(readPrivateFile(this.options.home, path)) : {};
    return validated(z.object({
      hubId: uuid.optional(),
      companyJoin: z.strictObject({ operationId: uuid, profileDigest: hash, journalCommitId: uuid }).optional(),
      retryReconnect: z.strictObject({ hubId: uuid, profile: hash, identity: hash }).optional(),
      retired: z.array(z.strictObject({ hubId: uuid, profile: hash.nullable() })).max(1024).default([]),
    }).passthrough(), raw);
  }
  /** True while a local join journal still represents live work or unresolved issuance/recovery state. */
  private isOpenJournal(r: LocalJoinJournal, now: number): boolean {
    if (r.stage === "active") return !r.issued || !r.outcomeKnown || !r.profileDigest;
    if (r.issued || !r.outcomeKnown || r.stage === "durable") return true;
    if (r.stage === "cancelled" || r.stage === "ended") return false;
    return now < r.deadline;
  }
  /** True when a finished journal is still referenced by current selection, active memory, binding marker or live profile. */
  private isProtectedJournal(
    r: LocalJoinJournal,
    protectedIds: ReadonlySet<string>,
    retired: ReadonlySet<string>,
    liveDigests: Map<string, string | null>,
  ): boolean {
    if (protectedIds.has(r.operationId)) return true;
    if (r.stage === "active" && r.profileDigest) {
      const hubId = r.binding.hub.hubId;
      if (!liveDigests.has(hubId)) {
        try { liveDigests.set(hubId, new HubMemberProfileStore(this.options.home, hubId).profileDigest()); }
        catch { return true; } // Unreadable profile store: fail closed, keep journal.
      }
      const live = liveDigests.get(hubId);
      if (live === r.profileDigest && !retired.has(`${hubId}:${r.profileDigest}`)) return true;
    }
    return false;
  }
  /**
   * M-5639: count only open local join records toward 1,024, and prune unprotected finished records strictly older
   * than 30 days. Corrupt/unknown entries fail closed (counted as open, never deleted); unresolved issuance/recovery
   * records and active binding proofs (company-join-current, state.companyJoin, live profile) are never deleted.
   */
  private pruneAndCountOpenJoins(folder: string, now: number, current: () => boolean): number {
    const state = this.memberState();
    const currentId = currentLocalJoinId(this.options.home);
    const activeId = this.active?.record.operationId ?? null;
    const protectedIds = new Set<string>();
    if (currentId) protectedIds.add(currentId);
    if (activeId) protectedIds.add(activeId);
    if (state.companyJoin?.operationId) protectedIds.add(state.companyJoin.operationId);
    const retired = new Set(state.retired.filter(x => x.profile !== null).map(x => `${x.hubId}:${x.profile}`));
    const liveDigests = new Map<string, string | null>();
    const cutoff = now - LOCAL_JOIN_RETENTION_MS;
    let open = 0, deleted = false;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) { open++; continue; }
      const parsedId = uuid.safeParse(entry.name.slice(0, -5));
      if (!parsedId.success) { open++; continue; }
      const id = parsedId.data;
      let record: LocalJoinJournal;
      try { record = readLocalJoin(this.options.home, id); }
      catch { open++; continue; } // Unreadable or tampered journal: fail closed.
      if (this.isOpenJournal(record, now)) { open++; continue; }
      if (!this.isProtectedJournal(record, protectedIds, retired, liveDigests) && record.createdAt < cutoff) {
        if (!current()) throw new HubProtocolError("stale");
        deleteLocalJoin(this.options.home, id, current, false);
        deleted = true;
      }
    }
    if (deleted) syncJoinDirectory(this.options.home, "hub-member/company-joins");
    return open;
  }
  private retiredProfile(hubId: string): string | null {
    const digest = new HubMemberProfileStore(this.options.home, hubId).profileDigest();
    return digest !== null && this.memberState().retired.some(r => r.hubId === hubId && r.profile === digest) ? digest : null;
  }
  private priorBlocks(prior: LocalJoinJournal): boolean {
    if (prior.issued) return !(prior.outcomeKnown && prior.stage === "active" && prior.profileDigest && this.retiredProfile(prior.binding.hub.hubId) === prior.profileDigest);
    return !this.expiredUnissued(prior) && (!prior.outcomeKnown || !["cancelled", "ended"].includes(prior.stage));
  }
  /**
   * alpha.2 findings 3/4: a HELD attempt another private admin session started (another tab, a new browser session, a
   * restart's new cookie) is taken over by this one: its journal is re-bound to this session, so Recover (a confirmed
   * resume) and Cancel work from any admin session, not only the tab that started it. An attempt still in flight
   * (preparing / pending / durable) is never taken: its own tab is mid-sign-in. Re-binding adds no authority — resume still
   * needs this session's confirmation, and cancel only withdraws.
   */
  private adopt(id: string, session: JoinLocalSession, hostConfirmed: boolean): void {
    const r = readLocalJoin(this.options.home, id);
    if (r.sessionId === session.sessionId && r.authorityEpoch === session.authorityEpoch) return;
    if (this.closed || !session.current() || currentLocalJoinId(this.options.home) !== id || r.stage !== "held" || !this.priorBlocks(r))
      throw new HubProtocolError("denied");
    if (this.active?.record.operationId === id) this.active = null;
    ++this.generation;
    saveLocalJoin(this.options.home, { ...r, sessionId: session.sessionId, authorityEpoch: session.authorityEpoch, hostConfirmed },
      () => !this.closed && session.current());
  }
  /**
   * alpha.2 finding 3: a new Start retires a held attempt that never issued a credential — only when the Hub confirms it
   * cannot: its cancel answers issued:false, or the Hub has no such request (its push was refused, e.g. an ended join code).
   * Any other answer (unreachable, issued, unknown) keeps the fence: no second enrolment while one may still complete.
   */
  private async retireRefused(prior: LocalJoinJournal, current: () => boolean): Promise<boolean> {
    if (prior.stage !== "held" || prior.issued || !prior.outcomeKnown) return false;
    let patch: Partial<LocalJoinJournal>;
    try {
      const result = validated(remoteSchema, await this.client.command(prior.binding, "cancel", {}, createPrivateKey(prior.privateKey), current, { check: remote }));
      if (result.issued) { this.note("retire", { operationId: prior.operationId, outcome: "kept", code: "issued" }); return false; }
      patch = { stage: "cancelled", reason: "superseded", outcomeKnown: true, remoteState: result.state };
    } catch (error) {
      if (!(error instanceof CompanyJoinRemoteError && error.code === "not-found")) { this.note("retire", { operationId: prior.operationId, outcome: "kept", code: this.logCode(error) }); return false; }
      patch = { stage: "cancelled", reason: "superseded" };
    }
    this.note("retire", { operationId: prior.operationId, outcome: "retired" });
    if (!current() || currentLocalJoinId(this.options.home) !== prior.operationId) return false;
    if (this.active?.record.operationId === prior.operationId) this.active = null;
    ++this.generation;
    saveLocalJoin(this.options.home, { ...prior, ...patch }, current);
    return !this.priorBlocks(readLocalJoin(this.options.home, prior.operationId));
  }
  current(session: JoinLocalSession) {
    if (this.closed || !session.current()) throw new HubProtocolError("denied");
    const id = currentLocalJoinId(this.options.home); if (!id) return null;
    const r = readLocalJoin(this.options.home, id);
    // The no-handle discovery route reveals this session's operation. Another session's attempt is shown only while it
    // blocks a new one (alpha.2 rehearsal findings 3/4: a new tab saw an empty box and every Start refused "conflict"):
    // flagged foreign, without its handoff. Acting on it still goes through adopt() (held only) or a new Start.
    if (r.sessionId !== session.sessionId || r.authorityEpoch !== session.authorityEpoch)
      return this.priorBlocks(r) ? { ...this.view(r), handoffId: null, foreign: true } : null;
    this.own(r, session); return this.view(r);
  }
  async repairTrust(addressInput: string, authority: JoinLocalAuthority): Promise<void> {
    this.assertUnbound();
    const address = parseCompanyAddress(addressInput);
    if (address.expected === null || address.invitation) throw new HubProtocolError("invalid");
    const id = currentLocalJoinId(this.options.home), prior = id ? readLocalJoin(this.options.home, id) : null;
    if (prior && this.priorBlocks(prior)) throw new HubProtocolError("conflict");
    const snapshot = this.options.snapshot(), generation = this.generation;
    const current = () => !this.closed && !this.starting && generation === this.generation && sameSnapshot(snapshot, this.options.snapshot())
      && authority.session.current() && authority.confirmedCurrent();
    if (!current()) throw new HubProtocolError("denied");
    const { metadata } = await this.discover(address.webOrigin, current);
    if (!current()) throw new HubProtocolError("stale");
    new CompanyTrustStore(this.options.home).repair(metadata.hub, address.expected, current);
  }
  private probes = new Map<string, number[]>();
  /**
   * M-2921 (spec 1.1, "Probe"): what the Fleet would join, READ ONLY — the Hub's public metadata over CA-validated HTTPS,
   * exactly as start fetches it, and nothing else: no pin, no journal, no handoff, no push (A-L4). 10 per session per
   * minute. Answers the display name (an older Hub: null, and the page shows the host), whether the Hub takes company
   * joins, how its identity compares with the saved pin, whether the two host names differ, and this computer's name as
   * the suggested Fleet label. A Hub that cannot be read: { ok: false, reason: unreachable | certificate | not-hub }.
   * `clockOffsetMs`: the Hub's time minus this computer's, when its answer said; past the limit, { ok: false, reason: clock }
   * — said before any sign-in, with how far this computer's clock is off.
   */
  async probe(input: { address: string; fleetOrigin: string }, session: JoinLocalSession): Promise<
    | { ok: true; hubName: string | null; webOrigin: string; companyJoin: boolean; identity: "new" | "known" | "changed"; separateHosts: boolean; suggestedLabel: string; features: string[]; pilotTrusted?: boolean; clockOffsetMs?: number }
    | { ok: false; reason: "unreachable" | "certificate" | "not-hub" | "redirect" | "limited"; selfSigned?: boolean; trust?: { fingerprint: string; previous: string | null; expiresAt: number } }
    | { ok: false; reason: "clock"; clockOffsetMs: number }> {
    const body = validated(z.strictObject({ address: z.string().max(8192), fleetOrigin: z.string().max(2048) }), input);
    canonicalFleetOrigin(body.fleetOrigin);
    if (this.closed || !session.current()) throw new HubProtocolError("denied");
    const now = this.now(), recent = (this.probes.get(session.sessionId) ?? []).filter(t => t > now - 60_000);
    if (recent.length >= 10) return { ok: false, reason: "limited" };
    recent.push(now); this.probes.set(session.sessionId, recent);
    if (this.probes.size > 256) for (const [k, v] of this.probes) if (!v.some(t => t > now - 60_000)) this.probes.delete(k);
    const address = parseCompanyAddress(body.address);
    const current = () => !this.closed && session.current();
    const suggestedLabel = probeLabel();
    let metadata, pilot = false, clockOffsetMs: number | undefined;
    try { ({ metadata, pilot } = await this.discover(address.webOrigin, current, true, undefined, false, undefined, ms => { clockOffsetMs = ms; })); }
    catch (error) {
      if (error instanceof CompanyJoinClockError) return { ok: false, reason: "clock", clockOffsetMs: error.offsetMs };
      if (error instanceof CompanyJoinReachError) {
        if (error.kind === "certificate" && this.client.inspectCertificate) {
          try {
            const certificate = await this.client.inspectCertificate(address.webOrigin, current);
            if (!current()) throw new HubProtocolError("stale");
            return { ok: false, reason: "certificate", selfSigned: true, ...(this.pilotEnabled() ? { trust: {
              ...certificate, previous: new CompanyCertificateTrust(this.options.home).read(address.webOrigin) } } : {}) };
          } catch { /* Expired, wrong-name and untrusted-chain failures retain the ordinary certificate message. */ }
        }
        // Discovery never reads the member port (its kinds are the challenge's); a redirect is named (S-363).
        return { ok: false, reason: error.kind === "member-unreachable" || error.kind === "member-certificate" || error.kind === "hub-unavailable" ? "unreachable" : error.kind };
      }
      if (error instanceof CompanyJoinRemoteError && error.code === "incompatible")
        return { ok: true, hubName: null, webOrigin: address.webOrigin, companyJoin: false, identity: "new", separateHosts: separateHosts(body.fleetOrigin, address.webOrigin), suggestedLabel, features: [] };
      if (error instanceof CompanyIdentityChanged)
        return { ok: true, hubName: null, webOrigin: address.webOrigin, companyJoin: true, identity: "changed", separateHosts: separateHosts(body.fleetOrigin, address.webOrigin), suggestedLabel, features: [] };
      throw error;
    }
    let existing = null;
    try {
      if (existsSync(join(this.options.home, "hub-member/state.json"))) {
        const s = parseStrictJson(readPrivateFile(this.options.home, "hub-member/state.json")) as { hubId?: string };
        if (s.hubId) existing = new HubMemberProfileStore(this.options.home, s.hubId).readProfile().hub;
      }
    } catch { existing = null; }
    const fingerprint = companyIdentityDigest(metadata.hub);
    const identity = address.expected !== null && address.expected !== fingerprint ? "changed" : new CompanyTrustStore(this.options.home).peek(metadata.hub, existing);
    return { ok: true, hubName: metadata.name ?? null, webOrigin: metadata.hub.webOrigin, companyJoin: true, identity,
      separateHosts: separateHosts(body.fleetOrigin, metadata.hub.webOrigin), suggestedLabel, features: [...metadata.features], ...(pilot ? { pilotTrusted: true } : {}),
      ...(clockOffsetMs !== undefined ? { clockOffsetMs } : {}) };
  }
  /** M-2921: what the connected card shows about the current Hub connection (display only), or null. */
  display(): CompanyDisplay | null {
    try {
      if (!existsSync(join(this.options.home, "hub-member/state.json"))) return null;
      const s = parseStrictJson(readPrivateFile(this.options.home, "hub-member/state.json")) as { hubId?: string };
      const display = s.hubId ? readDisplay(this.options.home, s.hubId) : null;
      // M-2901: once the Hub has told this Fleet its pages moved (verified), the card shows and acts on the new address.
      const moved = display && s.hubId ? this.movedWebOrigin(s.hubId) : null;
      return display && moved ? { ...display, webOrigin: moved.webOrigin } : display;
    } catch { return null; }
  }
  /**
   * M-2901: the Hub's web address after a #3428 change, when this Fleet holds the Hub's own statement of it — verified
   * against the issuer key pinned at pairing (web-origin.ts) — and it differs from the one it paired with; else null.
   */
  private movedWebOrigin(hubId: string, profile?: HubMemberProfile): { webOrigin: string; hub: HubMemberProfile["hub"] } | null {
    try {
      const p = profile ?? new HubMemberProfileStore(this.options.home, hubId).readProfile();
      const digest = new HubMemberProfileStore(this.options.home, hubId).profileDigest();
      const webOrigin = new HubMemberWebOriginStore(this.options.home, hubId).effective(p, knownMemberOrigins(this.options.home, p, digest));
      return webOrigin !== p.hub.webOrigin ? { webOrigin, hub: { ...p.hub, webOrigin } } : null;
    } catch { return null; }
  }
  /**
   * #3429 B: the identity this Fleet holds now — the pinned one, with the Hub's verified web address (#3797) and the member
   * address its confirmed relocations lead to (member-origin.ts; the profile's own when none). Completes a company pin a
   * crash left at an older confirmed hop first, so that pin is this identity's (design r3).
   */
  private currentIdentity(hubId: string, profile: HubMemberProfile, webOrigin: string): HubMemberProfile["hub"] {
    const digest = new HubMemberProfileStore(this.options.home, hubId).profileDigest();
    const r = digest ? new HubMemberRelocationStore(this.options.home, hubId).read(profile, digest) : null;
    const memberOrigin = r && r.kind !== "corrupt" ? r.anchor : profile.hub.memberOrigin;
    if (digest && r?.kind === "ok") {
      try { completeRelocationPin(this.options.home, profile, digest, webOrigin, () => !this.closed, new CompanyTrustStore(this.options.home)); }
      catch { /* left as it is: Reconnect then refuses a pin that is not this identity's */ }
    }
    return { ...profile.hub, webOrigin, memberOrigin };
  }
  /**
   * M-2921 (spec 1.3): one press repairs a held connection — as one claimed operation: disconnect it (if it is not yet),
   * start over (the binding retires), then start again with the address and label saved for it, expecting the saved
   * identity (a changed Hub still stops at E8), and asking the Hub to retire the old Fleet in the same issue
   * (`supersedes`, when the Hub takes it). The admin's press is the consent for all of it (O1). A step that fails leaves
   * what the steps before it did, and the button can be pressed again. No saved address: "invalid" (the page offers 其他方式).
   */
  async reconnect(input: { hubId: string; binding: string; address: string; fleetOrigin: string; handoffId?: string }, authority: JoinLocalAuthority, pairing: ReconnectPairing) {
    const body = validated(z.strictObject({ hubId: uuid, binding: hash, address: z.string().max(2048), fleetOrigin: z.string().max(2048), handoffId: uuid.optional() }), input);
    if (this.closed || !authority.session.current() || !authority.confirmedCurrent()) throw new HubProtocolError("denied");
    const bound = pairing.boundHub();
    if (!bound || bound.hubId !== body.hubId || bound.binding !== body.binding) throw new HubProtocolError("conflict");
    const display = readDisplay(this.options.home, body.hubId);
    if (!display) throw new HubProtocolError("invalid");
    let profile: HubMemberProfile;
    try { profile = new HubMemberProfileStore(this.options.home, body.hubId).readProfile(); } catch { throw new HubProtocolError("uncertain"); }
    // M-2901: after a #3428 change the Hub's pages are at the address it told this Fleet (verified); its identity is the
    // pinned one with that address — the same Hub, keys and member address — so Reconnect expects exactly that.
    const moved = this.movedWebOrigin(body.hubId, profile), address = moved?.webOrigin ?? display.webOrigin;
    // The address the admin confirmed is the saved one (or, after a change, the Hub's current one; an older tab sends the saved).
    if (body.address !== address && body.address !== display.webOrigin) throw new HubProtocolError("conflict");
    // M-2901 (#3429): the anchor, read BEFORE the binding retires — the pinned identity (with a verified moved web address)
    // and the exact bytes of that web address's trust pin (or none). A moved member address is accepted only against it.
    // #3429 B: with the member address its confirmed relocations lead to; a lagging company pin is completed first.
    const anchor = { hub: this.currentIdentity(body.hubId, profile, moved?.webOrigin ?? profile.hub.webOrigin), pin: null as string | null };
    anchor.pin = new CompanyTrustStore(this.options.home).pinBytes(address);
    await this.leaveExactly(body, authority, pairing, companyIdentityDigest(anchor.hub));
    // The page's waiting tab (opened in the press) follows this handoff to the Hub's sign-in, as Start's does.
    return this.start({ address, label: display.label || probeLabel() || "Fleet", fleetOrigin: body.fleetOrigin, ...(body.handoffId ? { handoffId: body.handoffId } : {}) }, authority,
      { expected: companyIdentityDigest(anchor.hub), supersedes: { fleetId: profile.fleetId, credential: profile.credential }, anchor });
  }
  /**
   * M-2921 (spec 1.3): 「移除這個連接」 — one confirmed press: disconnect (member.leave first, when the Hub takes it) and
   * start over, so the Fleet is unpaired and the old binding retired. A disconnected binding only starts over.
   */
  async remove(input: { hubId: string; binding: string; address: string }, authority: JoinLocalAuthority, pairing: ReconnectPairing) {
    const body = validated(z.strictObject({ hubId: uuid, binding: hash, address: z.string().max(2048) }), input);
    if (this.closed || !authority.session.current() || !authority.confirmedCurrent()) throw new HubProtocolError("denied");
    const bound = pairing.boundHub();
    if (!bound || bound.hubId !== body.hubId || bound.binding !== body.binding) throw new HubProtocolError("conflict");
    const display = readDisplay(this.options.home, body.hubId);                         // the address the admin confirmed (none saved: the Hub's own)
    let origin: string | null = display?.webOrigin ?? null;
    if (!origin) { try { origin = new HubMemberProfileStore(this.options.home, body.hubId).readProfile().hub.webOrigin; } catch { origin = null; } }
    // M-2901: after a #3428 change the card shows the Hub's current address (verified); either one names this connection.
    if (origin !== body.address && this.movedWebOrigin(body.hubId)?.webOrigin !== body.address) throw new HubProtocolError("conflict");
    return { left: await this.leaveExactly(body, authority, pairing) };
  }
  /**
   * Reconnect's and remove's shared first half: disconnect exactly this pairing (unless it already is), then start over.
   * #3675 r1 P2: the confirmation is asked again after the disconnect's member.leave wait — inside the disconnect, before its
   * fence and tombstone, and here before the start over — and the start over is only for the same exact binding.
   */
  private async leaveExactly(body: { hubId: string; binding: string }, authority: JoinLocalAuthority, pairing: ReconnectPairing, reconnectIdentity?: string): Promise<boolean> {
    const live = () => !this.closed && authority.session.current() && authority.confirmedCurrent();
    const view = pairing.view();
    let left = false;
    if (view.state === "paired" || view.state === "held" && view.hold !== "disconnected") {
      const out = await pairing.disconnect({ hubId: body.hubId, binding: body.binding }, live);
      if (!live()) throw new HubProtocolError("denied");
      if (!out.ok) throw new HubProtocolError(out.error === "unsaved" ? "unavailable" : "conflict");
      left = out.left === true;
    }
    if (!live()) throw new HubProtocolError("denied");
    const still = pairing.boundHub();
    if (!still || still.hubId !== body.hubId || still.binding !== body.binding) throw new HubProtocolError("conflict");
    pairing.cancel(reconnectIdentity);
    return left;
  }
  /**
   * M-2901 (#3429): may Reconnect follow the Hub to a new member address? Only when the Hub's issuer-signed descriptor
   * names exactly the identity this answer names, signed by the issuer key pinned before the binding retired, and only
   * memberOrigin differs from that pinned identity (Hub ID, member key, issuer key and web address the same). The new
   * digest is never its own proof: every field is compared with the anchor. A pin for this web address, when there is one,
   * is replaced only if it is still exactly the bytes read before the binding retired. Returns the new expected digest.
   */
  private reanchor(anchor: { hub: JoinIdentity; pin: string | null }, metadata: { hub: JoinIdentity; descriptor?: unknown }, current: () => boolean, acceptAlreadyPinned = false): string {
    const a = anchor.hub, h = metadata.hub;
    if (!metadata.descriptor || !current()) throw new CompanyIdentityChanged();
    let d: ReturnType<typeof verifyCompanyDescriptor>;
    try { d = verifyCompanyDescriptor(metadata.descriptor); } catch { throw new CompanyIdentityChanged(); }
    const next = companyIdentityDigest(h);
    if (d.fingerprint !== next || companyIdentityDigest(d.hub) !== next
      || h.hubId !== a.hubId || h.spkiSha256 !== a.spkiSha256 || h.issuerPublicKey !== a.issuerPublicKey || d.hub.issuerPublicKey !== a.issuerPublicKey
      || h.webOrigin !== a.webOrigin || h.memberOrigin === a.memberOrigin) throw new CompanyIdentityChanged();
    const store = new CompanyTrustStore(this.options.home);
    // A previous retry may have pinned this signed move before enrollment failed.
    if (acceptAlreadyPinned && anchor.pin !== null && store.pinBytes(h.webOrigin) === anchor.pin && store.peek(h, null) === "known") return next;
    if (anchor.pin === null) { if (store.pinBytes(h.webOrigin) !== null) throw new CompanyIdentityChanged(); }   // none then, none now: a first pin
    else store.reanchor(a, h, anchor.pin, current);
    if (!current()) throw new HubProtocolError("stale");
    return next;
  }
  async start(input: { address: string; label: string; fleetOrigin: string; handoffId?: string; code?: string; trust?: PilotTrustChoice }, authority: JoinLocalAuthority,
    internal: { expected?: string; supersedes?: { fleetId: string; credential: string }; anchor?: { hub: JoinIdentity; pin: string | null } } = {}) {
    // M-4266: the attempt's operation id from the first step, so a refusal before its journal is keyed as its requests are.
    const operationId = randomUUID(), via = internal.anchor ? "reconnect" : "start";
    try {
      const view = await this.startOnce(input, authority, internal, operationId);
      this.note("start", { operationId: view.operationId, via, outcome: "accepted", state: view.state, reason: view.reason });
      return view;
    } catch (error) {
      this.note("start", { operationId, via, outcome: "refused", code: this.logCode(error, true), kind: error instanceof CompanyJoinReachError ? error.kind : undefined });
      throw error;
    }
  }
  private async startOnce(input: { address: string; label: string; fleetOrigin: string; handoffId?: string; code?: string; trust?: PilotTrustChoice }, authority: JoinLocalAuthority,
    internal: { expected?: string; supersedes?: { fleetId: string; credential: string }; anchor?: { hub: JoinIdentity; pin: string | null } }, operationId: string) {

    // M-2921 / Phase B: an enrolment code typed with the address goes to the Hub only when it takes one (enrolment-code-v1).
    const body = validated(z.strictObject({ address: z.string().max(8192), label: z.string().trim().min(1).max(120), fleetOrigin: z.string().max(2048), handoffId: uuid.optional(),
      code: z.string().regex(ENROLMENT_CODE).optional(), trust: pilotTrustChoice.optional() }), input);
    canonicalFleetOrigin(body.fleetOrigin);
    const code = body.code ? normalEnrolmentCode(body.code) : undefined;
    // S-363: a Start while another is still starting (a second tab, a double press) is that attempt's conflict, not a refusal of the account.
    if (!this.closed && this.starting) throw new HubProtocolError("conflict");
    if (this.closed || !authority.session.current() || !authority.confirmedCurrent()) throw new HubProtocolError("denied");
    this.assertUnbound();
    const priorId = currentLocalJoinId(this.options.home);
    if (priorId) {
      const prior = readLocalJoin(this.options.home, priorId);
      if (this.priorBlocks(prior)) {
        this.starting = true;
        try {
          const retired = await this.retireRefused(prior, () => !this.closed && authority.session.current() && authority.confirmedCurrent());
          if (!retired) throw new HubProtocolError("conflict");
        } finally { this.starting = false; }
        if (!this.closed && this.starting) throw new HubProtocolError("conflict");
        if (this.closed || !authority.session.current() || !authority.confirmedCurrent()) throw new HubProtocolError("denied");
        this.assertUnbound();
      }
    }
    this.starting = true; const gen = ++this.generation, snapshot = this.options.snapshot(), started = this.now();
    const current = () => !this.closed && gen === this.generation && sameSnapshot(snapshot, this.options.snapshot())
      && authority.session.current() && authority.confirmedCurrent() && this.now() < started + 600_000;
    try {
      const address = parseCompanyAddress(body.address);
      if (code && address.invitation) throw new HubProtocolError("invalid");   // B1: a code and an invitation together are refused
      requireSeparateJoinHosts(body.fleetOrigin, address.webOrigin);
      if (body.trust && !this.pilotEnabled()) throw new HubProtocolError("denied");
      const retry = internal.anchor ? undefined : this.memberState().retryReconnect;
      const trust = new CompanyTrustStore(this.options.home);
      const previousPin = retry ? trust.pinBytes(address.webOrigin) : null;
      const { metadata, pilot } = await this.discover(address.webOrigin, current, false, body.trust, !!internal.anchor || !!retry, operationId);
      if (!current()) throw new HubProtocolError("stale");
      requireSeparateJoinHosts(body.fleetOrigin, metadata.hub.webOrigin);
      if (code && !metadata.features.includes("enrolment-code-v1")) throw new CompanyJoinRemoteError("incompatible");   // before any pin or journal
      // An established legacy binding is an additional trust anchor, never a way to forget a mismatched pin.
      let existing = null;
      try {
        if (existsSync(join(this.options.home, "hub-member/state.json"))) {
          const s = parseStrictJson(readPrivateFile(this.options.home, "hub-member/state.json")) as { hubId?: string };
          if (s.hubId) existing = new HubMemberProfileStore(this.options.home, s.hubId).readProfile().hub;
        }
      } catch { throw new HubProtocolError("uncertain"); }
      let expected = address.expected ?? internal.expected ?? null;
      // M-2901 (#3429): Reconnect after the Hub's member address moved — its signed descriptor, anchored to the identity
      // pinned before the binding retired, may change memberOrigin and nothing else; the pin is replaced exactly. Anything
      // else stays a changed identity (the checks below refuse it).
      if (internal.anchor && address.expected === null && expected !== null && companyIdentityDigest(metadata.hub) !== expected)
        expected = this.reanchor(internal.anchor, metadata, current);
      const replaceProfile = this.retiredProfile(metadata.hub.hubId);
      let supersedes = internal.supersedes;
      if (!supersedes && replaceProfile && retry?.hubId === metadata.hub.hubId && retry.profile === replaceProfile) {
        const next = companyIdentityDigest(metadata.hub);
        if (retry.identity !== next && (!metadata.features.includes("join-supersedes-v1") || (expected !== null && expected !== next)))
          throw new CompanyIdentityChanged();
        if (metadata.features.includes("join-supersedes-v1")) {
          const bytes = readPrivateFile(this.options.home, `hub-member/${retry.hubId}/pairing.json`);
          if (sha256(bytes) !== replaceProfile) throw new HubProtocolError("conflict");
          const profile = validateHubBinding(validated(profileSchema, parseStrictJson(bytes)), null);
          if (retry.identity !== next) {
            const web = this.movedWebOrigin(retry.hubId, profile)?.webOrigin ?? profile.hub.webOrigin;
            const relocation = new HubMemberRelocationStore(this.options.home, retry.hubId).read(profile, replaceProfile);
            if (relocation?.kind === "corrupt") throw new CompanyIdentityChanged();
            const hub = { ...profile.hub, webOrigin: web, memberOrigin: relocation?.anchor ?? profile.hub.memberOrigin };
            if (companyIdentityDigest(hub) !== retry.identity || address.webOrigin !== web) throw new CompanyIdentityChanged();
            expected = this.reanchor({ hub, pin: previousPin }, metadata, current, true);
          }
          supersedes = { fleetId: profile.fleetId, credential: profile.credential };
        }
      }
      trust.checkAndPin(metadata.hub, expected, existing, current);
      if (pilot && body.trust) new CompanyCertificateTrust(this.options.home).save(address.webOrigin, body.trust, () => current() && this.pilotEnabled());
      if (!current() || pilot && !this.pilotEnabled()) throw new HubProtocolError("stale");
      const folder = ensurePrivateDirectory(this.options.home, "hub-member/company-joins");
      if (this.pruneAndCountOpenJoins(folder, started, current) >= LOCAL_JOIN_OPEN_LIMIT) throw new HubProtocolError("backpressure");
      const key = generateKeyPairSync("ed25519"), verifier = randomBytes(32).toString("base64url"), browserState = randomBytes(32).toString("hex");
      const record: LocalJoinJournal = { v: 1, operationId, handoffId: body.handoffId ?? randomUUID(), binding: { hub: metadata.hub, requestId: randomUUID(), operationId, fleetId: randomUUID(),
        publicKey: key.publicKey.export({ type: "spki", format: "pem" }).toString(), fleetOrigin: body.fleetOrigin, verifierS256: pkceChallenge(verifier) },
        privateKey: key.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), verifier, browserState, certificatePem: metadata.certificatePem,
        sessionId: authority.session.sessionId, authorityEpoch: authority.session.authorityEpoch, hostConfirmed: authority.session.hostHere,
        snapshot, createdAt: started, deadline: started + 600_000, stage: "preparing", reason: null, issued: false, outcomeKnown: true, issuedHash: null,
        profileDigest: null, replaceProfile, intendedBinding: null, enableIntent: false, journalCommitId: randomUUID(), remoteState: null };
      createLocalJoin(this.options.home, record, current); selectLocalJoin(this.options.home, operationId, current);
      // Now that company-join-current points to operationId, prune a superseded finished prior journal if past 30 days.
      if (priorId && priorId !== operationId) {
        try {
          const priorRec = readLocalJoin(this.options.home, priorId);
          const state = this.memberState();
          const protectedIds = new Set<string>([operationId]);
          if (state.companyJoin?.operationId) protectedIds.add(state.companyJoin.operationId);
          const retired = new Set(state.retired.filter(x => x.profile !== null).map(x => `${x.hubId}:${x.profile}`));
          if (!this.isOpenJournal(priorRec, started)
            && !this.isProtectedJournal(priorRec, protectedIds, retired, new Map())
            && priorRec.createdAt < started - LOCAL_JOIN_RETENTION_MS
            && current()) {
            deleteLocalJoin(this.options.home, priorId, current, true);
          }
        } catch { /* best-effort cleanup of superseded prior journal */ }
      }
      const op: Operation = { record, authority, generation: gen }; this.active = op;
      try {
        try { saveStartDisplay(this.options.home, operationId, metadata.hub.webOrigin, body.label); } catch { /* display only */ }
        const pushed = validated(pushedSchema, await this.client.command(record.binding, "push", { label: body.label, stateHash: sha256(browserState), invitation: address.invitation ?? null,
          ...(code ? { code } : {}),
          // S1.4: retire the old Fleet in the same issue — only when the Hub takes it (an older Hub's push is strict).
          ...(supersedes && metadata.features.includes("join-supersedes-v1") ? { supersedes } : {}) }, key.privateKey, () => this.live(op), { check: v => validated(pushedSchema, v) }));
        if (pushed.requestId !== record.binding.requestId || pushed.browserAction !== metadata.hub.webOrigin + "/hub/join/open" || pushed.expiresAt <= this.now()) throw new HubProtocolError("denied");
        this.persist(op, { stage: "pending", deadline: Math.min(record.deadline, pushed.expiresAt) });
      } catch (error) {
        // alpha.2 finding 3: the Hub refusing the push of a join code is about the code (ended, mistyped) as much as the account.
        this.hold(op, code && op.record.stage === "preparing" && error instanceof CompanyJoinRemoteError && error.code === "denied" ? new CompanyJoinRemoteError("code-denied") : error,
          op.record.stage === "preparing");
      }
      return this.view(op.record);
    } finally { this.starting = false; }
  }
  /** `initialPush`: the first push, which never sent its purpose request when its challenge failed (#4977 r1 P2). */
  private reason(error: unknown, initialPush = false): string {
    if (error instanceof CompanyBrowserHostnameConflict) return "separate-hostnames";
    if (error instanceof CompanyIdentityChanged) return "identity-changed";
    if (error instanceof CompanyJoinRemoteError) return error.code;
    // #4987 F1: as member-unreachable — the first push's challenge sent no proof (start again); a later command's clock
    // (a clock that jumped while the Hub holds the request) keeps Recover once the time is corrected.
    if (error instanceof CompanyJoinClockError) return initialPush ? error.reason : `${error.reason}-recover`;
    // Only there is "nothing reached the Hub" known (cancel and start again); any later command (status, redeem, cancel…)
    // keeps recovery as before.
    // Later (#4977 r2): the address is still named, with Recover — the Hub may already hold the request.
    if (error instanceof CompanyJoinReachError && error.kind === "member-unreachable") return initialPush ? "member-unreachable" : "member-unreachable-recover";
    // S-363: the same for a member port answering with another certificate (TLS inspection) and the Hub's own 503 (restarting).
    if (error instanceof CompanyJoinReachError && (error.kind === "member-certificate" || error.kind === "hub-unavailable")) return initialPush ? error.kind : `${error.kind}-recover`;
    if (error instanceof HubProtocolError) return error.code;
    return "unsaved";
  }
  /** M-4266: a refusal's word for the log: its reason, or an unexpected error's class instead of "unsaved". */
  /**
   * S-363: a refused Start sent no purpose request (`initialPush`: its clock code has no -recover), and a local write that
   * failed (the journal, the pin: EACCES, ENOSPC…) logs its errno, not just "Error".
   */
  private logCode(error: unknown, initialPush = false): string {
    const r = this.reason(error, initialPush);
    if (r !== "unsaved" || !(error instanceof Error) || error instanceof HubProtocolError) return r;
    const errno = (error as NodeJS.ErrnoException).code;
    return typeof errno === "string" && /^E[A-Z0-9]{1,15}$/.test(errno) ? errno : error.constructor.name;
  }
  private hold(op: Operation, error: unknown, initialPush = false): void {
    if (this.closed || this.active !== op || op.generation !== this.generation || ["cancelled", "ended", "active"].includes(op.record.stage)) return;
    try { this.reconcileSettlement(op); } catch { /* Preserve the intent for a later exact recovery. */ }
    // Persist the fence even after authority loss. This only withdraws the existing operation; it never adds authority.
    const reason = !op.authority.session.current() || !op.authority.confirmedCurrent() || !sameSnapshot(op.record.snapshot, this.options.snapshot()) ? "authority"
      : this.now() >= op.record.deadline ? "expired" : this.reason(error, initialPush);
    try { this.persist(op, { stage: "held", reason }, () => !this.closed && this.active === op && op.generation === this.generation); }
    catch { op.record = { ...op.record, stage: "held", reason: "unsaved" }; }
    // S-362: a held attempt was silent in daemon.log ("applied" was its last line); say why, never failing the hold.
    // M-4266: one past its deadline is said as "expired".
    try {
      const e = error as { name?: unknown; kind?: unknown; code?: unknown } | null, word = (v: unknown) => typeof v === "string" && /^[A-Za-z_-]{1,64}$/.test(v) ? v : undefined;
      const said = op.record.reason ?? reason;
      this.note(said === "expired" ? "expired" : "held", { operationId: op.record.operationId, reason: said, stage: op.record.stage, error: (error instanceof Error && word(error.constructor.name)) || typeof error,
        kind: word(e?.kind), code: word(e?.code) });
    } catch { /* logging only */ }
  }
  private restore(id: string, session: JoinLocalSession): Operation {
    const r = readLocalJoin(this.options.home, id); this.own(r, session);
    if (this.active?.record.operationId === id) return this.active;
    if (currentLocalJoinId(this.options.home) !== id) throw new HubProtocolError("conflict");
    const op: Operation = { record: r, authority: { session, confirmedCurrent: () => r.hostConfirmed && session.hostHere && session.current() }, generation: ++this.generation };
    this.active = op;
    if (r.stage !== "active" && (!r.hostConfirmed || !session.hostHere)) {
      if (!["cancelled", "ended"].includes(r.stage) && r.reason !== "authority" && !(r.stage === "held" && r.reason === "confirmation-required")) {
        this.persist(op, { stage: "held", reason: "confirmation-required" }, () => !this.closed && session.current());
        this.note("held", { operationId: id, reason: "confirmation-required" });
      }
    } else this.reconcileSettlement(op);
    return op;
  }
  /** Intent precedes every owned marker/config write. Recovery adopts only its exact digest and switch value. */
  private reconcileSettlement(op: Operation): void {
    const r = op.record, actual = this.options.snapshot();
    if (sameSnapshot(r.snapshot, actual) || !r.intendedBinding || r.reason === "authority" || ["cancelled", "ended", "active"].includes(r.stage)) return;
    if (!op.authority.session.current() || !op.authority.confirmedCurrent() || this.now() >= r.deadline
      || actual.binding !== r.intendedBinding || actual.membership !== r.snapshot.membership && !(r.enableIntent && actual.membership)) return;
    this.persist(op, { snapshot: actual }, () => !this.closed && this.active === op && op.generation === this.generation
      && op.authority.session.current() && op.authority.confirmedCurrent() && sameSnapshot(actual, this.options.snapshot()));
  }
  async status(id: string, session: JoinLocalSession) {
    const op = this.restore(id, session);
    if (!op.record.outcomeKnown && ["held", "cancelled", "ended"].includes(op.record.stage)) {
      try {
        const result = validated(remoteSchema, await this.client.command(op.record.binding, "tombstone", {}, createPrivateKey(op.record.privateKey), () => !this.closed && session.current(), { check: remote }));
        this.persist(op, { issued: result.issued, outcomeKnown: true, remoteState: result.state }, () => !this.closed && session.current());
      } catch { /* Retain the unknown result; no fresh enrollment. */ }
    }
    await this.advance(op); return this.view(op.record);
  }
  /** #6243: over the fixed public link, only an attempt that returns to that link's own address goes on. */
  private sameReturn(r: LocalJoinJournal, session: JoinLocalSession): void {
    if (session.overLink && session.fleetOrigin !== r.binding.fleetOrigin) throw new HubProtocolError("denied");
  }
  bridge(id: string, session: JoinLocalSession) {
    const op = this.restore(id, session); this.sameReturn(op.record, session);
    if (!this.live(op) || op.record.stage !== "pending") throw new HubProtocolError("expired");
    return { action: op.record.binding.hub.webOrigin + "/hub/join/open", requestId: op.record.binding.requestId, state: op.record.browserState };
  }
  async resume(id: string, authority: JoinLocalAuthority) {
    try {
      const view = await this.resumeOnce(id, authority);
      this.note("resume", { operationId: id, outcome: "accepted", state: view.state, reason: view.reason });
      return view;
    } catch (error) {
      const code = this.logCode(error);
      this.note(code === "expired" ? "expired" : "resume", { operationId: id, ...(code === "expired" ? { via: "resume" } : {}), outcome: "refused", code });
      throw error;
    }
  }
  private async resumeOnce(id: string, authority: JoinLocalAuthority) {
    if (!authority.confirmedCurrent()) throw new HubProtocolError("denied");
    // #4977: Recover after the attempt's 10 minutes (opening a blocked port can take longer) says "expired" — its words name
    // the next step — instead of a bare refusal (the member's 403). Nothing is resumed either way.
    // Only for a row this session could recover: its own (not finished), or the current held one offered to any session (#4977 r3).
    const late = readLocalJoin(this.options.home, id), session = authority.session;
    const recoverable = late.sessionId === session.sessionId && late.authorityEpoch === session.authorityEpoch ? !["cancelled", "ended", "active"].includes(late.stage)
      : currentLocalJoinId(this.options.home) === id && late.stage === "held";
    if (recoverable && late.reason !== "authority" && this.now() >= late.deadline) throw new HubProtocolError("expired");
    this.sameReturn(late, session);
    this.adopt(id, authority.session, authority.session.hostHere);
    const r = readLocalJoin(this.options.home, id); this.own(r, authority.session);
    if (!authority.confirmedCurrent() || r.reason === "authority"
      || ["cancelled", "ended"].includes(r.stage) || this.now() >= r.deadline) throw new HubProtocolError("denied");
    const op: Operation = { record: r, authority, generation: ++this.generation }; this.active = op;
    this.reconcileSettlement(op);
    if (!sameSnapshot(op.record.snapshot, this.options.snapshot())) throw new HubProtocolError("denied");
    this.persist(op, { stage: r.profileDigest ? "durable" : "pending", reason: null });
    await this.advance(op); return this.view(op.record);
  }
  private advance(op: Operation): Promise<void> {
    if (op.busy) return op.busy;
    if (["active", "held", "cancelled", "ended"].includes(op.record.stage)) return Promise.resolve();
    if (this.now() < (op.nextPollAt ?? 0)) return Promise.resolve();
    op.nextPollAt = this.now() + 1250 + randomInt(501);
    op.busy = this.step(op).catch(error => this.hold(op, error)).finally(() => { op.busy = undefined; });
    return op.busy;
  }
  private async step(op: Operation): Promise<void> {
    const current = () => this.live(op); if (!current()) throw new HubProtocolError("stale");
    const r = op.record, key = createPrivateKey(r.privateKey);
    const status = validated(remoteSchema, await this.client.command(r.binding, "status", {}, key, current, { check: remote }));
    if (!current()) throw new HubProtocolError("stale");
    if (status.issued && (status.fleetId !== r.binding.fleetId || status.generation !== 1)) throw new HubProtocolError("denied");
    this.persist(op, { issued: status.issued, outcomeKnown: true, remoteState: status.state });
    const said = `${status.state}|${status.reason}|${status.issued}`;
    if (op.logged !== said) { op.logged = said; this.note("status", { operationId: r.operationId, state: status.state, reason: status.reason, issued: status.issued }); }
    op.waiting = status.state === "pending" && (JOIN_WAITING as readonly string[]).includes(status.reason ?? "") ? status.reason as JoinWaiting : null;
    if (["ended", "undeliverable", "revoked"].includes(status.state)) {
      this.persist(op, { stage: "ended", reason: status.reason ?? status.state }); this.note("ended", { operationId: r.operationId, reason: status.reason ?? status.state }); return;
    }
    if (status.state === "pending") return;
    if (status.state === "acknowledged") {
      if (!r.profileDigest || !r.issuedHash) throw new HubProtocolError("uncertain");
      return this.activate(op, current);
    }
    this.persist(op, { outcomeKnown: false }); // A dropped response may follow a completed Hub issuance.
    const delivered = validated(deliveredSchema, await this.client.command(r.binding, "redeem", { verifier: r.verifier }, key, current, { display: true, check: v => validated(deliveredSchema, v) }));
    if (!current() || delivered.state !== "issued" || delivered.fleetId !== r.binding.fleetId || delivered.generation !== 1
      || companyIdentityDigest(delivered.hub) !== companyIdentityDigest(r.binding.hub)) throw new HubProtocolError("denied");
    this.persist(op, { issued: true, outcomeKnown: true, issuedHash: sha256(delivered.credential) });
    this.note("redeem", { operationId: r.operationId, outcome: "issued" });
    const profile: HubMemberProfile = validateHubBinding(validated(profileSchema, { v: 1, hub: delivered.hub, owner: delivered.owner,
      fleetId: r.binding.fleetId, credential: delivered.credential, issuerKeyId: issuerKeyId(createPublicKey(delivered.hub.issuerPublicKey)), certificatePem: delivered.certificatePem }));
    const store = new HubMemberProfileStore(this.options.home, profile.hub.hubId), prior = store.profileDigest();
    if (prior !== null && prior !== r.profileDigest && prior !== r.replaceProfile) throw new HubProtocolError("conflict");
    if (r.issuedHash && r.issuedHash !== sha256(profile.credential)) throw new HubProtocolError("denied");
    // Adopt a journal-aware marker BEFORE saving a profile. Any crash from here fails closed until that exact journal is active.
    const statePath = "hub-member/state.json";
    const state = existsSync(join(this.options.home, statePath)) ? parseStrictJson(readPrivateFile(this.options.home, statePath)) as Record<string, unknown> : {};
    if (state.hubId && state.hubId !== profile.hub.hubId) throw new HubProtocolError("conflict");
    const expectedDigest = sha256(JSON.stringify(profile));
    const marker = { operationId: r.operationId, profileDigest: expectedDigest, journalCommitId: r.journalCommitId };
    delete state.retryReconnect; // This operation now owns its issued Fleet and exact recovery journal.
    const stateValue = JSON.stringify({ ...state, hubId: profile.hub.hubId, companyJoin: marker });
    this.persist(op, { profileDigest: expectedDigest, intendedBinding: sha256(stateValue) });
    if (!current()) throw new HubProtocolError("stale");
    if (existsSync(join(this.options.home, statePath))) writeJoinPrivate(this.options.home, statePath, stateValue, current);
    else createJoinPrivate(this.options.home, statePath, stateValue);
    op.record = { ...op.record, snapshot: this.options.snapshot() };
    store.saveProfile(profile, prior, current);
    try { settleDisplay(this.options.home, r.operationId, profile.hub.hubId, { hubName: delivered.hubName, ownerLabel: delivered.ownerLabel }); } catch { /* display only */ }
    try { saveHubOwnerName(this.options.home, profile, delivered.ownerLabel ?? "", current); } catch { /* display only */ }
    syncJoinPrivate(this.options.home, `hub-member/${profile.hub.hubId}/pairing.json`);
    if (store.profileDigest() !== expectedDigest || !current()) throw new HubProtocolError("stale");
    this.persist(op, { stage: "durable", issued: true, issuedHash: sha256(profile.credential), profileDigest: expectedDigest });
    this.persist(op, { enableIntent: true });
    this.options.enableMembership(current, () => { if (!op.authority.session.current() || !op.authority.confirmedCurrent()) throw new HubProtocolError("stale"); op.record = { ...op.record, snapshot: this.options.snapshot() }; });
    this.persist(op, {});
    const ack = validated(remoteSchema, await this.client.command(r.binding, "ack", { verifier: r.verifier, credentialHash: sha256(profile.credential),
      profileDigest: expectedDigest, journalCommitId: r.journalCommitId }, key, current, { check: remote }));
    if (ack.state !== "acknowledged" || !current()) throw new HubProtocolError("stale");
    this.activate(op, current);
  }
  private activate(op: Operation, current: () => boolean): void {
    const r = op.record, store = new HubMemberProfileStore(this.options.home, r.binding.hub.hubId);
    if (!current() || !r.profileDigest || !r.issuedHash || store.profileDigest() !== r.profileDigest || sha256(store.readProfile().credential) !== r.issuedHash)
      throw new HubProtocolError("stale");
    syncJoinPrivate(this.options.home, `hub-member/${r.binding.hub.hubId}/pairing.json`);
    this.persist(op, { stage: "active", reason: null });
    this.note("saved", { operationId: r.operationId });
    if (!current()) throw new HubProtocolError("stale");
    this.options.activate();
  }
  async cancel(id: string, session: JoinLocalSession) {
    try { this.adopt(id, session, false); }
    catch (error) { this.note("cancel", { operationId: id, outcome: "refused", code: this.logCode(error) }); throw error; }
    const op = this.restore(id, session); this.own(op.record, session);
    if (op.record.stage === "active") throw new HubProtocolError("conflict");
    op.generation = ++this.generation;
    this.persist(op, { stage: "cancelled", reason: "cancelled" }, () => !this.closed && session.current());
    const current = () => !this.closed && session.current() && this.active === op && op.record.stage === "cancelled";
    try {
      const result = validated(remoteSchema, await this.client.command(op.record.binding, "cancel", {}, createPrivateKey(op.record.privateKey), current, { check: remote }));
      this.persist(op, { issued: result.issued, outcomeKnown: true, remoteState: result.state }, current);
      this.note("cancel", { operationId: id, outcome: "cancelled", remote: result.state, issued: result.issued });
    } catch (error) {
      // Exact result may be unknown; retain this journal, key and cancellation. Never start another issuance.
      this.note("cancel", { operationId: id, outcome: "cancelled", remote: "unknown", code: this.logCode(error) });
    }
    return this.view(op.record);
  }
  invalidate(): void { const op = this.active; if (op && op.record.stage !== "active") {
    if (!["cancelled", "ended"].includes(op.record.stage) && op.record.reason !== "authority") this.note("held", { operationId: op.record.operationId, reason: "authority" });
    try { this.persist(op, { stage: "held", reason: "authority" }, () => !this.closed); } catch { op.record = { ...op.record, stage: "held", reason: "authority" }; }
    ++this.generation;
  } else if (!op && !this.closed) {
    // A config change can precede the first status read after restart. Withdraw the durable pending consent too.
    try { const id = currentLocalJoinId(this.options.home); if (id) { const r = readLocalJoin(this.options.home, id);
      if (!["active", "cancelled", "ended"].includes(r.stage)) saveLocalJoin(this.options.home, { ...r, stage: "held", reason: "authority" }, () => !this.closed);
    } } catch { /* Unreadable private state already refuses recovery. */ }
    ++this.generation;
  } }
  close(): void { this.closed = true; ++this.generation; if (this.timer) clearTimeout(this.timer); }
}

/** M-4266: a log field's text: a bounded word, host name, address or content type (no spaces, quotes or @), else "?". */
function logWord(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_.:\[\]\/+-]{1,64}$/.test(value) ? value : undefined;
}
/** M-2921: this computer's name as the suggested Fleet label (its first label, at most 120 characters); "" when none. */
export function probeLabel(name: string = hostname()): string {
  return (name.split(".")[0] ?? "").trim().slice(0, 120);
}
/** M-2921: the Fleet's and the Hub's browser host names differ (a different port is not enough). */
function separateHosts(fleetOrigin: string, hubWebOrigin: string): boolean {
  try { requireSeparateJoinHosts(fleetOrigin, hubWebOrigin); return true; } catch (error) { if (error instanceof CompanyBrowserHostnameConflict) return false; throw error; }
}

/** M-2921: what reconnect needs of the member pairing (pairing-api's own methods). */
export interface ReconnectPairing {
  boundHub(): { hubId: string; binding: string | null } | null;
  view(): { state: string; hold?: string };
  disconnect(expected: { hubId?: unknown; binding?: unknown }, current?: () => boolean): Promise<{ ok: true; remote: "pending"; left?: boolean } | { ok: false; error: "unsaved" | "conflict" }>;
  cancel(reconnectIdentity?: string): unknown;
}
