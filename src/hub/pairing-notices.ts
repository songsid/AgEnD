import { HUB_STREAM_LIMIT } from "./stream-budget.js";
/** S-90 security notices. The queue is in the credential's database transaction; sockets are only delivery. */
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type { HubMigration } from "./db.js";
import type { HubAuditStore } from "./audit/index.js";
import type { HubDirectory, HubRequestContext, PersonKey, HubServerTransport } from "./types.js";
import type { HubQuickPairingNotice } from "./pairing.js";
import type { HubTransportState, HubTransportStore } from "./store.js";
import type { HubLinkContext } from "./server.js";
import { personKeyString } from "./identity.js";
import { HubProtocolError, identifier, person as personSchema, uuid, validated, parseStrictJson } from "./validation.js";
import { HUB_PAIRING_NOTICE_REVIEW_CAPABILITY, pairingNoticeV3Schema } from "./protocol.js";

export const HUB_PAIRING_NOTICES_MIGRATION: HubMigration = Object.freeze({ component: "s90-pairing-notices", version: 2, up(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS hub_pairing_notices(id TEXT PRIMARY KEY, fleet_id TEXT NOT NULL, generation INTEGER NOT NULL,
    owner TEXT NOT NULL, initiating_session TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(fleet_id,generation));
    CREATE TABLE IF NOT EXISTS hub_pairing_notice_targets(notice_id TEXT NOT NULL REFERENCES hub_pairing_notices(id),
    kind TEXT NOT NULL CHECK(kind IN ('person','fleet','session')), target TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','delivered','failed')), PRIMARY KEY(notice_id,kind,target));
    CREATE TABLE IF NOT EXISTS hub_pairing_notice_reviews(notice_id TEXT NOT NULL REFERENCES hub_pairing_notices(id),
      kind TEXT NOT NULL CHECK(kind IN ('person','fleet')), target TEXT NOT NULL, PRIMARY KEY(notice_id,kind,target));`);
} });
export type PairingNoticeView = import("zod").infer<typeof pairingNoticeV3Schema> & { reviewed?: true };
interface NoticeRow { reviewed?: number; id: string; fleet_id: string; generation: number; owner: string; initiating_session: string; body: string }
export const PAIRING_NOTICE_RETRY_MS = 5_000;
export const PAIRING_NOTICE_RECOVERY_MS = 60_000;
export const PAIRING_NOTICE_IDLE_SWEEP_MIN_MS = 1_000;
export const PAIRING_NOTICE_IDLE_SWEEP_MAX_MS = 30_000;
export const PAIRING_NOTICE_FLUSH_BATCH = 32;
export const PAIRING_NOTICE_RECONCILE_INTERVAL_MS = 60 * 60 * 1000;

// A session ACK proves delivery only. Every distinct eligible person targeted at join time
// must review the notice (targets positively confirmed ineligible by the directory are marked
// 'failed' and stop counting; a row with no person targets at all still fails closed).
const unread = `(
  (EXISTS (SELECT 1 FROM hub_pairing_notice_targets o
     WHERE o.notice_id=n.id AND o.kind='person' AND o.target=n.owner AND o.state='queued')
   AND NOT EXISTS (SELECT 1 FROM hub_pairing_notice_reviews r
     WHERE r.notice_id=n.id AND r.kind='person' AND r.target=n.owner))
  OR EXISTS (SELECT 1 FROM hub_pairing_notice_targets p
     WHERE p.notice_id=n.id AND p.kind='person' AND p.state='queued' AND NOT EXISTS
       (SELECT 1 FROM hub_pairing_notice_reviews r WHERE r.notice_id=n.id AND r.kind='person' AND r.target=p.target))
  OR NOT EXISTS (SELECT 1 FROM hub_pairing_notice_targets a
     WHERE a.notice_id=n.id AND a.kind='person')
)`;
const retentionMs = 30 * 24 * 60 * 60 * 1000;

function parsePersonTarget(target: string): PersonKey | null {
  const slash = target.indexOf("/");
  if (slash <= 0 || slash >= target.length - 1) return null;
  const parsed = personSchema.safeParse({ realm: target.slice(0, slash), objectId: target.slice(slash + 1) });
  return parsed.success ? parsed.data : null;
}

export class HubPairingNotices {
  private closed = false;
  private started = false;
  private readonly listeners = new Set<() => void>();
  private readonly links = new Map<string, HubLinkContext>();
  private readonly sending = new Set<string>();
  private readonly sentAt = new Map<string, { at: number; wallAt: number }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private armedAt: number | null = null;
  private nextQueueCheckAt: number | null = null;
  private nextLinkSweepAt: number | null = null;
  private idleSweepDelayMs = PAIRING_NOTICE_IDLE_SWEEP_MIN_MS;
  private idleSweep: MapIterator<[string, HubLinkContext]> | undefined;
  private pendingBatch: string[] = [];
  private lastReconciledAt: number | null = null;
  private reconciling: Promise<number> | null = null;
  constructor(private readonly options: {
    db: Database.Database; store: HubTransportStore; administrator: PersonKey; directory: HubDirectory;
    directoryReads?: Pick<import("./directory/admission.js").HubDirectoryReads, "withDirectoryRead">;
    audit: Pick<HubAuditStore, "appendInTransaction">; current(): boolean;
    transport(): Pick<HubServerTransport, "send"> | null; now?: () => number;
  }) {}
  private now() { return this.options.now?.() ?? Date.now(); }
  private check() { if (this.closed || !this.options.current()) throw new HubProtocolError("unavailable"); }
  private audit(db: Database.Database, action: string, fleetId: string, actor: PersonKey | null, requestId: string,
    result: "completed" | "allowed" | "denied" = "completed") {
    this.check();
    if (db !== this.options.db || !db.inTransaction) throw new HubProtocolError("unavailable");
    const out: unknown = this.options.audit.appendInTransaction({ id: randomUUID(), sequence: 0, at: this.now(), requestId,
      actor: actor ? { kind: "person", person: actor } : { kind: "local-host" }, action, fleetId, result,
      policyVersion: this.options.store.read().revocationVersion }, db);
    if (out && typeof (out as { then?: unknown }).then === "function") {
      void Promise.resolve(out).catch(() => undefined); throw new HubProtocolError("unavailable");
    }
    this.check();
  }
  private view(row: NoticeRow): PairingNoticeView {
    const notice = validated(pairingNoticeV3Schema, parseStrictJson(row.body));
    if (notice.id !== row.id || notice.fleetId !== row.fleet_id || notice.generation !== row.generation) throw new HubProtocolError("uncertain");
    const fleet = this.options.store.read().fleets.find(f => f.id === notice.fleetId);
    return { ...notice, ...(row.reviewed === 1 ? { reviewed: true as const } : {}), revoked: !fleet || fleet.status !== "active" || fleet.generation !== notice.generation };
  }
  /** Synchronously retire person targets from a different directory realm (they can never sign in here). */
  private retireWrongRealmTargets(): void {
    const db = this.options.db;
    const realm = this.options.directory.realm;
    const rows = db.prepare("SELECT DISTINCT target FROM hub_pairing_notice_targets WHERE kind='person' AND state='queued'").all() as { target: string }[];
    for (const { target } of rows) {
      const parsed = parsePersonTarget(target);
      if (!parsed || parsed.realm !== realm) {
        db.prepare("UPDATE hub_pairing_notice_targets SET state='failed' WHERE kind='person' AND target=? AND state='queued'").run(target);
      }
    }
  }
  private markRecipientIneligible(target: string, state?: HubTransportState): number {
    return this.options.db.transaction(() => {
      this.check();
      const changes = this.options.db.prepare(
        "UPDATE hub_pairing_notice_targets SET state='failed' WHERE kind='person' AND target=? AND state='queued'",
      ).run(target).changes;
      this.prune(state);
      return changes;
    }).immediate();
  }
  /**
   * Re-check unreviewed person recipients against the directory at most once per
   * `PAIRING_NOTICE_RECONCILE_INTERVAL_MS` (single-flight) and retire any positively confirmed
   * ineligible ("gone" or "disabled", or from another realm) so they stop counting toward the
   * 1,024 cap and follow the 30-day rule. Directory unavailability or errors fail closed.
   */
  async reconcileRecipients(opts: { skip?: ReadonlySet<string> } = {}): Promise<number> {
    this.check();
    // Always prune already-retired expired notices synchronously even within the directory throttle window.
    this.options.db.transaction(() => { this.check(); this.prune(); }).immediate();
    if (this.reconciling) return this.reconciling;
    const now = this.now();
    if (this.lastReconciledAt !== null && now - this.lastReconciledAt < PAIRING_NOTICE_RECONCILE_INTERVAL_MS) {
      return 0;
    }
    const candidates = (this.options.db.prepare(`SELECT DISTINCT t.target FROM hub_pairing_notice_targets t
      WHERE t.kind='person' AND t.state='queued' AND NOT EXISTS
        (SELECT 1 FROM hub_pairing_notice_reviews r WHERE r.notice_id=t.notice_id AND r.kind='person' AND r.target=t.target)`)
      .all() as { target: string }[]).filter(({ target }) => !opts.skip?.has(target));
    if (candidates.length === 0) return 0;
    this.lastReconciledAt = now;
    const run = (async () => {
      let retired = 0;
      for (const { target } of candidates) {
        this.check();
        const parsed = parsePersonTarget(target);
        if (!parsed || parsed.realm !== this.options.directory.realm) {
          if (this.markRecipientIneligible(target) > 0) retired++;
          continue;
        }
        let eligible;
        try {
          const read = () => this.options.directory.checkEligibility(parsed);
          eligible = await (this.options.directoryReads ? this.options.directoryReads.withDirectoryRead(parsed, read) : read());
        } catch {
          continue; // Fail closed on transient directory errors.
        }
        this.check();
        if (!eligible.eligible && (eligible.reason === "gone" || eligible.reason === "disabled")) {
          if (this.markRecipientIneligible(target) > 0) retired++;
        }
      }
      this.options.db.transaction(() => { this.check(); this.prune(); }).immediate();
      return retired;
    })();
    this.reconciling = run;
    try {
      return await run;
    } finally {
      if (this.reconciling === run) this.reconciling = null;
    }
  }
  /** Async pre-enqueue check: reconciles ineligible recipients only when at capacity or holding expired unread notices. */
  prepareCapacity = async (): Promise<void> => {
    this.check();
    const db = this.options.db;
    const count = (db.prepare(`SELECT count(*) n FROM hub_pairing_notices n WHERE ${unread}`).get() as { n: number }).n;
    const hasExpiredUnread = count < 1024 && !!db.prepare(
      `SELECT 1 FROM hub_pairing_notices n WHERE json_extract(n.body,'$.at') < ? AND ${unread} LIMIT 1`,
    ).get(this.now() - retentionMs);
    if (count >= 1024 || hasExpiredUnread) {
      await this.reconcileRecipients();
    }
  };
  /** Runs inside the caller's transaction. Keep the outbox until active members
   * have received both the notice and the owner's review, even while offline. */
  private prune(state?: HubTransportState): void {
    const db = this.options.db;
    this.retireWrongRealmTargets();
    const expired = db.prepare(`SELECT n.id,n.owner FROM hub_pairing_notices n
      WHERE json_extract(n.body,'$.at') < ? AND NOT ${unread}`).all(this.now() - retentionMs) as { id: string; owner: string }[];
    if (!expired.length) return;
    const active = new Map((state ?? this.options.store.read()).fleets
      .filter(f => f.status === "active" && f.credentialHash).map(f => [f.id, personKeyString(f.owner)]));
    const activeOwner = db.prepare(`SELECT 1 FROM hub_pairing_notice_targets
      WHERE notice_id=? AND kind='person' AND target=? AND state='queued'`);
    const pending = db.prepare(`SELECT t.target FROM hub_pairing_notice_targets t
      WHERE t.notice_id=? AND t.kind='fleet' AND (t.state<>'delivered' OR NOT EXISTS
        (SELECT 1 FROM hub_pairing_notice_reviews r WHERE r.notice_id=t.notice_id AND r.kind='fleet' AND r.target=t.target))`);
    const reviews = db.prepare("DELETE FROM hub_pairing_notice_reviews WHERE notice_id=?");
    const targets = db.prepare("DELETE FROM hub_pairing_notice_targets WHERE notice_id=?");
    const notices = db.prepare("DELETE FROM hub_pairing_notices WHERE id=?");
    for (const { id, owner } of expired) {
      // If the owner can no longer review (retired), do not hold expired notices forever waiting on fleet review ACKs.
      if (activeOwner.get(id, owner) && (pending.all(id) as { target: string }[]).some(t => active.get(t.target) === owner)) continue;
      reviews.run(id);
      targets.run(id);
      notices.run(id);
    }
  }
  /** Must fail the outer credential transaction if any recipient or required queued audit cannot be retained. */
  enqueue = (db: Database.Database, input: HubQuickPairingNotice, state: HubTransportState): void => {
    this.check();
    if (db !== this.options.db || !db.inTransaction) throw new HubProtocolError("unavailable");
    const notice = validated(pairingNoticeV3Schema, { id: randomUUID(), fleetId: input.fleetId, generation: input.generation,
      label: input.label, at: input.at, source: input.source ?? "group", ...(input.source === "code" ? { codeId: input.codeId } : {}), revoked: false });
    const owner = personKeyString(input.owner);
    const fleet = state.fleets.find(f => f.id === notice.fleetId);
    if (!fleet || fleet.status !== "active" || fleet.generation !== notice.generation || personKeyString(fleet.owner) !== owner) throw new HubProtocolError("unavailable");
    this.prune(state);
    const count = (db.prepare(`SELECT count(*) n FROM hub_pairing_notices n WHERE ${unread}`).get() as { n: number }).n;
    if (count >= 1024) throw new HubProtocolError("backpressure"); // Never evict unread offline security notices.
    db.prepare("INSERT INTO hub_pairing_notices VALUES(?,?,?,?,?,?)").run(notice.id, notice.fleetId, notice.generation, owner,
      validated(identifier, input.initiatingSessionId), JSON.stringify(notice));
    const people = new Set([owner, personKeyString(this.options.administrator)]);
    for (const person of people) {
      db.prepare("INSERT INTO hub_pairing_notice_targets VALUES(?,'person',?,'queued')").run(notice.id, person);
      this.audit(db, "pairing.notice-queued", notice.fleetId, input.owner, notice.id);
    }
    for (const other of state.fleets.filter(f => f.id !== notice.fleetId && f.status === "active" && f.credentialHash && personKeyString(f.owner) === owner)) {
      db.prepare("INSERT INTO hub_pairing_notice_targets VALUES(?,'fleet',?,'queued')").run(notice.id, other.id);
      this.audit(db, "pairing.notice-queued", notice.fleetId, input.owner, notice.id);
    }
  };
  /** Called after commit, or when a ready member reconnects. Queue retention never depends on this callback. */
  committed = (): void => {
    for (const listener of this.listeners) { try { listener(); } catch { /* its authenticated read retries */ } }
    this.flushQueued();
    this.arm();
  };
  subscribe(listener: () => void): () => void {
    this.check(); if (this.listeners.size >= HUB_STREAM_LIMIT) throw new HubProtocolError("backpressure");
    this.listeners.add(listener); return () => this.listeners.delete(listener);
  }
  /** Read/ack uses current eligible person authority, never pair/publish permission or a URL bearer token. */
  async forSession(ctx: HubRequestContext, version = 1): Promise<PairingNoticeView[]> {
    const who = await ctx.requirePerson(), actor = await ctx.current(); this.check();
    if (ctx.isCurrent?.() !== true || actor.kind !== "directory" || personKeyString(actor.person) !== personKeyString(who)) throw new HubProtocolError("revoked");
    const person = personKeyString(who);
    return this.options.db.transaction(() => {
      this.check(); if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
      // The caller just proved directory eligibility: restore any prior failed target state for them.
      this.options.db.prepare("UPDATE hub_pairing_notice_targets SET state='queued' WHERE kind='person' AND target=? AND state='failed'").run(person);
      this.prune();
      // Reserve space for unread notices before filling the remaining history.
      const rows = this.options.db.prepare(`SELECT * FROM (SELECT n.*, n.rowid seq, EXISTS(SELECT 1 FROM hub_pairing_notice_reviews r
        WHERE r.notice_id=n.id AND r.kind='person' AND r.target=t.target) reviewed
        FROM hub_pairing_notices n JOIN hub_pairing_notice_targets t ON t.notice_id=n.id
        WHERE t.kind='person' AND t.target=? AND n.initiating_session<>?
          AND (json_extract(n.body,'$.at') >= ? OR ${unread})
        ORDER BY reviewed, seq DESC LIMIT 1024) ORDER BY seq DESC`).all(person, actor.sessionId, this.now() - retentionMs) as NoticeRow[];
      const notices = rows.map(row => this.view(row)).filter(notice => notice.source === "group" || notice.source === "manual" && version >= 2 || notice.source === "code" && version >= 3);
      for (const notice of notices) this.audit(this.options.db, "pairing.notice-disclosed", notice.fleetId, who, ctx.requestId, "allowed");
      if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
      return notices;
    }).immediate();
  }
  async acknowledgeSession(ctx: HubRequestContext, noticeId: string): Promise<void> {
    validated(uuid, noticeId);
    const who = await ctx.requirePerson(), actor = await ctx.current(); this.check();
    if (actor.kind !== "directory" || ctx.isCurrent?.() !== true || personKeyString(actor.person) !== personKeyString(who)) throw new HubProtocolError("revoked");
    this.options.db.transaction(() => {
      this.check(); const db = this.options.db;
      const recipient = db.prepare(`SELECT n.* FROM hub_pairing_notice_targets t JOIN hub_pairing_notices n ON n.id=t.notice_id
        WHERE t.notice_id=? AND t.kind='person' AND t.target=? AND n.initiating_session<>?`).get(noticeId, personKeyString(actor.person), actor.sessionId);
      if (!recipient) throw new HubProtocolError("not-found");
      const notice = this.view(recipient as NoticeRow);
      if (db.prepare("SELECT 1 FROM hub_pairing_notice_targets WHERE notice_id=? AND kind='session' AND target=? AND state='delivered'").get(noticeId, actor.sessionId)) {
        if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
        return;
      }
      this.audit(db, "pairing.notice-delivered", notice.fleetId, actor.person, ctx.requestId);
      db.prepare("INSERT OR REPLACE INTO hub_pairing_notice_targets VALUES(?,'session',?,'delivered')").run(noticeId, actor.sessionId);
      if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
    }).immediate();
  }
  /** Explicit review is person-scoped. Only the notice owner can mark their Fleet copies reviewed. */
  async reviewSession(ctx: HubRequestContext, noticeId: string): Promise<void> {
    validated(uuid, noticeId);
    const who = await ctx.requirePerson(), actor = await ctx.current();
    const person = personKeyString(who), db = this.options.db;
    this.check();
    if (actor.kind !== "directory" || personKeyString(actor.person) !== person || ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
    const changed = db.transaction(() => {
      const row = db.prepare(`SELECT n.* FROM hub_pairing_notice_targets t JOIN hub_pairing_notices n ON n.id=t.notice_id
        WHERE n.id=? AND t.kind='person' AND t.target=? AND n.initiating_session<>?`).get(noticeId, person, actor.sessionId) as NoticeRow | undefined;
      if (!row) throw new HubProtocolError("not-found");
      this.view(row);
      db.prepare("UPDATE hub_pairing_notice_targets SET state='queued' WHERE notice_id=? AND kind='person' AND target=? AND state='failed'").run(noticeId, person);
      const inserted = db.prepare("INSERT OR IGNORE INTO hub_pairing_notice_reviews VALUES(?,'person',?)").run(noticeId, person).changes;
      if (inserted) this.audit(db, "pairing.notice-reviewed", row.fleet_id, who, ctx.requestId);
      this.prune();
      if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
      return inserted !== 0;
    }).immediate();
    const stillHeld = !!db.prepare(
      `SELECT 1 FROM hub_pairing_notices n WHERE n.id=? AND json_extract(n.body,'$.at') < ? AND ${unread}`,
    ).get(noticeId, this.now() - retentionMs);
    if (stillHeld) {
      // Throttled and non-blocking so a slow directory never stalls reviewSession.
      void this.reconcileRecipients({ skip: new Set([person]) }).catch(() => undefined);
    }
    if (changed) this.committed();
  }
  private reviewEnabled(link: HubLinkContext): boolean {
    return link.features.has("welcome-caps-v1") && link.features.has("pairing-notices-v1") && link.features.has(HUB_PAIRING_NOTICE_REVIEW_CAPABILITY);
  }
  acknowledgeReviewFleet(link: HubLinkContext, noticeId: string): void {
    validated(uuid, noticeId); this.check();
    if (!link.current() || !this.reviewEnabled(link)) throw new HubProtocolError("denied");
    const db = this.options.db;
    db.transaction(() => {
      const row = db.prepare(`SELECT n.* FROM hub_pairing_notices n JOIN hub_pairing_notice_targets t ON n.id=t.notice_id
        JOIN hub_pairing_notice_reviews r ON r.notice_id=n.id AND r.kind='person' AND r.target=n.owner
        WHERE n.id=? AND n.owner=? AND t.kind='fleet' AND t.target=? AND t.state='delivered'`)
        .get(noticeId, personKeyString(link.owner), link.fleetId) as NoticeRow | undefined;
      if (!row) throw new HubProtocolError("not-found");
      const written = db.prepare("INSERT OR IGNORE INTO hub_pairing_notice_reviews VALUES(?,'fleet',?)").run(noticeId, link.fleetId).changes;
      if (written) this.audit(db, "pairing.notice-review-delivered", row.fleet_id, link.owner, noticeId);
      this.prune();
      if (!link.current()) throw new HubProtocolError("revoked");
    }).immediate();
    this.sentAt.delete(`${link.fleetId}/${noticeId}/review/${link.linkEpoch}`);
    this.arm();
  }
  private pendingReviews(fleetId: string, owner: PersonKey): NoticeRow[] {
    return this.options.db.prepare(`SELECT n.* FROM hub_pairing_notice_targets t JOIN hub_pairing_notices n ON n.id=t.notice_id
      JOIN hub_pairing_notice_reviews r ON r.notice_id=n.id AND r.kind='person' AND r.target=n.owner
      WHERE t.kind='fleet' AND t.state='delivered' AND t.target=? AND n.owner=? AND NOT EXISTS
        (SELECT 1 FROM hub_pairing_notice_reviews a WHERE a.notice_id=n.id AND a.kind='fleet' AND a.target=t.target)
      ORDER BY n.rowid LIMIT 100`).all(fleetId, personKeyString(owner)) as NoticeRow[];
  }
  noteLink(link: HubLinkContext): void {
    if (link.current()) {
      const changed = this.links.get(link.fleetId) !== link;
      if (changed) for (const key of this.sentAt.keys()) if (key.startsWith(`${link.fleetId}/`)) this.sentAt.delete(key);
      this.links.set(link.fleetId, link);
      if (this.started && !this.closed) {
        this.idleSweepDelayMs = PAIRING_NOTICE_IDLE_SWEEP_MIN_MS;
        const now = Date.now();
        if (this.nextLinkSweepAt === null || now + this.idleSweepDelayMs < this.nextLinkSweepAt) this.nextLinkSweepAt = now + this.idleSweepDelayMs;
        if (changed && (this.nextQueueCheckAt === null || now + PAIRING_NOTICE_IDLE_SWEEP_MIN_MS < this.nextQueueCheckAt)) {
          this.nextQueueCheckAt = now + PAIRING_NOTICE_IDLE_SWEEP_MIN_MS;
        }
        this.arm();
      }
    }
  }
  dropLink(fleetId: string): void {
    if (this.links.delete(fleetId)) {
      for (const key of this.sentAt.keys()) if (key.startsWith(`${fleetId}/`)) this.sentAt.delete(key);
      if (this.links.size === 0) {
        this.idleSweep = undefined;
        this.nextLinkSweepAt = null;
        this.nextQueueCheckAt = null;
        this.pendingBatch.length = 0;
      }
      this.arm();
    }
  }
  async flushFleet(link: HubLinkContext): Promise<void> {
    this.check();
    if (!link.current() || !link.features.has("welcome-caps-v1") || !link.features.has("pairing-notices-v1") || this.sending.has(link.fleetId)) return;
    this.sending.add(link.fleetId);
    try {
      const rows = this.options.db.prepare(`SELECT n.* FROM hub_pairing_notices n JOIN hub_pairing_notice_targets t ON t.notice_id=n.id
        WHERE t.kind='fleet' AND t.target=? AND t.state<>'delivered' AND (json_extract(n.body,'$.source')='group' OR (?=1 AND json_extract(n.body,'$.source')='manual') OR (?=1 AND json_extract(n.body,'$.source')='code')) ORDER BY n.rowid LIMIT 100`).all(link.fleetId, Number(link.features.has("pairing-notices-v2")), Number(link.features.has("pairing-notices-v3"))) as NoticeRow[];
      const due = rows.filter(row => { const entry = this.sentAt.get(`${link.fleetId}/${row.id}/${link.linkEpoch}`); return entry === undefined || this.now() - entry.at >= PAIRING_NOTICE_RETRY_MS || Date.now() - entry.wallAt >= PAIRING_NOTICE_RETRY_MS; });
      const reviewKey = (id: string) => `${link.fleetId}/${id}/review/${link.linkEpoch}`;
      const reviews = this.reviewEnabled(link) ? this.pendingReviews(link.fleetId, link.owner).filter(row => {
        const entry = this.sentAt.get(reviewKey(row.id));
        return entry === undefined || this.now() - entry.at >= PAIRING_NOTICE_RETRY_MS || Date.now() - entry.wallAt >= PAIRING_NOTICE_RETRY_MS;
      }) : [];
      if (!due.length && !reviews.length) return; // No directory polling for an empty or not-yet-due queue.
      const read = () => this.options.directory.checkEligibility(link.owner);
      const eligible = await (this.options.directoryReads ? this.options.directoryReads.withDirectoryRead(link.owner, read) : read());
      this.check();
      if (!eligible.eligible) {
        if (eligible.reason === "gone" || eligible.reason === "disabled") {
          this.markRecipientIneligible(personKeyString(link.owner));
        }
        return;
      }
      if (!link.current() || personKeyString(eligible.person.key) !== personKeyString(link.owner)) return;
      const fleet = this.options.store.read().fleets.find(f => f.id === link.fleetId);
      if (!fleet || fleet.status !== "active" || !fleet.credentialHash || personKeyString(fleet.owner) !== personKeyString(link.owner)) return;
      for (const row of due) {
        const key = `${link.fleetId}/${row.id}/${link.linkEpoch}`, before = this.sentAt.get(key);
        if (before !== undefined && this.now() - before.at < PAIRING_NOTICE_RETRY_MS && Date.now() - before.wallAt < PAIRING_NOTICE_RETRY_MS) continue;
        const notice = this.view(row);
        if (row.owner !== personKeyString(link.owner) || !link.current()) throw new HubProtocolError("denied");
        this.options.db.transaction(() => this.audit(this.options.db, "pairing.notice-dispatched", notice.fleetId, link.owner, row.id, "allowed")).immediate();
        if (!link.current()) return;
        try {
          const transport = this.options.transport(); if (!transport) throw new HubProtocolError("unavailable");
          if (notice.source === "code") await transport.send(link.fleetId, { v: 1, type: "pairing.notice-v3", requestId: notice.id, linkEpoch: link.linkEpoch, payload: notice });
          else if (notice.source === "manual") await transport.send(link.fleetId, { v: 1, type: "pairing.notice-v2", requestId: notice.id, linkEpoch: link.linkEpoch, payload: notice });
          else await transport.send(link.fleetId, { v: 1, type: "pairing.notice", requestId: notice.id, linkEpoch: link.linkEpoch, payload: { ...notice, source: "group" } });
          this.sentAt.set(key, { at: this.now(), wallAt: Date.now() }); // Only a retained member ACK means delivered.
        } catch {
          this.sentAt.set(key, { at: this.now(), wallAt: Date.now() });
          this.options.db.transaction(() => {
            this.audit(this.options.db, "pairing.notice-failed", notice.fleetId, link.owner, row.id, "denied");
            this.options.db.prepare("UPDATE hub_pairing_notice_targets SET state='failed' WHERE notice_id=? AND kind='fleet' AND target=? AND state<>'delivered'").run(row.id, link.fleetId);
          }).immediate();
        }
      }
      for (const row of reviews) {
        if (!link.current()) return;
        const transport = this.options.transport();
        if (!transport) return;
        this.sentAt.set(reviewKey(row.id), { at: this.now(), wallAt: Date.now() });
        try {
          await transport.send(link.fleetId, { v: 1, type: "pairing.notice-reviewed", requestId: row.id, linkEpoch: link.linkEpoch, payload: { id: row.id } });
        } catch { /* A reviewed notice is retained until the Fleet durably acknowledges it. */ }
      }
    } finally {
      this.sending.delete(link.fleetId);
      if (this.started && !this.closed) this.arm();
    }
  }
  acknowledgeFleet(link: HubLinkContext, noticeId: string): void {
    validated(uuid, noticeId); this.check();
    if (!link.current() || !link.features.has("welcome-caps-v1") || !link.features.has("pairing-notices-v1")) throw new HubProtocolError("denied");
    this.options.db.transaction(() => {
      const row = this.options.db.prepare(`SELECT n.* FROM hub_pairing_notices n JOIN hub_pairing_notice_targets t ON t.notice_id=n.id
        WHERE n.id=? AND t.kind='fleet' AND t.target=?`).get(noticeId, link.fleetId) as NoticeRow | undefined;
      if (!row || row.owner !== personKeyString(link.owner) || !link.current()) throw new HubProtocolError("not-found");
      if (this.view(row).source === "code" && !link.features.has("pairing-notices-v3")) throw new HubProtocolError("incompatible");
      if (this.view(row).source === "manual" && !link.features.has("pairing-notices-v2")) throw new HubProtocolError("incompatible");
      const target = this.options.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE notice_id=? AND kind='fleet' AND target=?").get(noticeId, link.fleetId) as { state: string };
      if (target.state === "delivered") return;
      this.audit(this.options.db, "pairing.notice-delivered", row.fleet_id, link.owner, noticeId);
      this.options.db.prepare("UPDATE hub_pairing_notice_targets SET state='delivered' WHERE notice_id=? AND kind='fleet' AND target=?").run(noticeId, link.fleetId);
      for (const key of this.sentAt.keys()) if (key.startsWith(`${link.fleetId}/${noticeId}/`)) this.sentAt.delete(key);
      if (!link.current()) throw new HubProtocolError("revoked");
    }).immediate();
    this.arm();
  }
  private earliestRetryAt(): number | null {
    let earliest: number | null = null;
    const domainNow = this.now(), wallNow = Date.now();
    for (const [key, entry] of this.sentAt) {
      const slash = key.indexOf("/");
      if (slash <= 0 || !this.links.has(key.slice(0, slash))) continue;
      const remaining = Math.min(
        Math.max(0, PAIRING_NOTICE_RETRY_MS - (domainNow - entry.at)),
        Math.max(0, PAIRING_NOTICE_RETRY_MS - (wallNow - entry.wallAt)),
      );
      const dueAt = wallNow + remaining;
      if (earliest === null || dueAt < earliest) earliest = dueAt;
    }
    return earliest;
  }
  private drainBatch(): void {
    const slice = this.pendingBatch.splice(0, PAIRING_NOTICE_FLUSH_BATCH);
    for (const target of slice) {
      const link = this.links.get(target);
      if (link) void this.flushFleet(link).catch(() => undefined);
    }
  }
  /** Queue lookup schedules work only; flushFleet retains every disclosure/epoch/eligibility fence. */
  private flushQueued(): void {
    if (this.closed) return;
    const now = Date.now();
    if (this.links.size === 0) {
      this.pendingBatch.length = 0;
      this.nextQueueCheckAt = null;
      return;
    }
    try {
      const dueTargets = new Set<string>();
      const targets = this.options.db.prepare(`SELECT DISTINCT target FROM hub_pairing_notice_targets
        WHERE kind='fleet' AND state<>'delivered'`).all() as Array<{ target: string }>;
      for (const { target } of targets) if (this.links.has(target)) dueTargets.add(target);
      const reviews = this.options.db.prepare(`SELECT DISTINCT t.target FROM hub_pairing_notice_targets t
        JOIN hub_pairing_notices n ON n.id=t.notice_id JOIN hub_pairing_notice_reviews r ON r.notice_id=n.id AND r.kind='person' AND r.target=n.owner
        WHERE t.kind='fleet' AND t.state='delivered' AND NOT EXISTS
          (SELECT 1 FROM hub_pairing_notice_reviews a WHERE a.notice_id=t.notice_id AND a.kind='fleet' AND a.target=t.target)`).all() as { target: string }[];
      for (const { target } of reviews) {
        const link = this.links.get(target);
        if (link && this.reviewEnabled(link)) dueTargets.add(target);
      }
      this.pendingBatch = [...dueTargets];
      this.drainBatch();
      // Bounded recovery sweep when idle or waiting on disconnected targets; unacked items arm via earliestRetryAt().
      this.nextQueueCheckAt = now + PAIRING_NOTICE_RECOVERY_MS;
    } catch {
      // Delivery is post-commit; retry on a bounded short delay if SQL failed transiently.
      this.nextQueueCheckAt = now + PAIRING_NOTICE_RETRY_MS;
    }
  }
  private sweepOneIdleLink(): void {
    if (this.links.size === 0) {
      this.idleSweep = undefined;
      this.nextLinkSweepAt = null;
      return;
    }
    let next = (this.idleSweep ??= this.links.entries()).next();
    if (next.done) {
      this.idleSweep = this.links.entries();
      next = this.idleSweep.next();
    }
    let retired = false;
    if (!next.done) {
      const [id, link] = next.value;
      if (!link.current() && this.links.get(id) === link) {
        retired = true;
        this.links.delete(id);
        for (const key of this.sentAt.keys()) if (key.startsWith(`${id}/`)) this.sentAt.delete(key);
      }
    }
    if (this.links.size === 0) {
      this.idleSweep = undefined;
      this.nextLinkSweepAt = null;
      this.nextQueueCheckAt = null;
      this.pendingBatch.length = 0;
      return;
    }
    this.idleSweepDelayMs = retired
      ? PAIRING_NOTICE_IDLE_SWEEP_MIN_MS
      : Math.min(PAIRING_NOTICE_IDLE_SWEEP_MAX_MS, this.idleSweepDelayMs * 3);
    this.nextLinkSweepAt = Date.now() + this.idleSweepDelayMs;
  }
  private nextWakeAt(): number | null {
    if (!this.started || this.closed || this.links.size === 0) return null;
    if (this.pendingBatch.length > 0) return Date.now();
    let best: number | null = null;
    for (const candidate of [this.earliestRetryAt(), this.nextQueueCheckAt, this.nextLinkSweepAt]) {
      if (candidate !== null && (best === null || candidate < best)) best = candidate;
    }
    return best;
  }
  private arm(): void {
    const target = this.nextWakeAt();
    if (target === null) {
      if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
      this.armedAt = null;
      return;
    }
    if (this.timer && this.armedAt !== null && this.armedAt <= target) return;
    if (this.timer) clearTimeout(this.timer);
    this.armedAt = target;
    const delay = Math.max(0, target - Date.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.armedAt = null;
      if (this.closed) return;
      const now = Date.now();
      if (this.pendingBatch.length > 0) {
        this.drainBatch();
      } else {
        if (this.nextLinkSweepAt !== null && this.nextLinkSweepAt <= now) {
          this.sweepOneIdleLink();
        }
        const retryAt = this.earliestRetryAt();
        if ((retryAt !== null && retryAt <= now) || (this.nextQueueCheckAt !== null && this.nextQueueCheckAt <= now)) {
          this.flushQueued();
        }
      }
      this.arm();
    }, delay);
    this.timer.unref?.();
  }
  start(): void {
    this.check();
    if (this.started) return;
    this.started = true;
    const now = Date.now();
    if (this.links.size > 0) {
      this.idleSweepDelayMs = PAIRING_NOTICE_IDLE_SWEEP_MIN_MS;
      this.nextLinkSweepAt = now + PAIRING_NOTICE_IDLE_SWEEP_MIN_MS;
      this.nextQueueCheckAt = now + PAIRING_NOTICE_IDLE_SWEEP_MIN_MS;
      this.arm();
    }
  }
  close(): void {
    this.closed = true;
    this.started = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    this.armedAt = null;
    this.nextQueueCheckAt = null;
    this.nextLinkSweepAt = null;
    this.pendingBatch.length = 0;
    this.listeners.clear();
    this.links.clear();
    this.sentAt.clear();
    this.idleSweep = undefined;
    this.lastReconciledAt = null;
    this.reconciling = null;
  }
}
