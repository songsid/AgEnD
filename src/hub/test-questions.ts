/**
 * #5946: the Hub's test questions (see test-question-model.ts). One automatic test the first time an agent is shared on
 * this Hub, and one whenever its owner asks for it.
 *
 * They have their own table: nothing that reads questions (chats, unread counts, the administrator's numbers, the
 * "hasn't answered" notices, email, connected apps) ever sees one. Sending, receipts and the answer follow the same steps
 * as a real question, with the same authorization at each of them (policy.ts): only the owner, only while the agent is
 * shared, and only on the owner's own Fleet. The answer's words are not kept: that there was one is the result.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import { readExposure, exposureOf, type ExposureRow } from "./catalog.js";
import { exposureSharedSql } from "./exposure-state.js";
import type { HubCore } from "./http/core.js";
import { personFromString, type HubOperationPermit } from "./http/core.js";
import { messageContentDigest, personKeyString } from "./identity.js";
import { messageFacts, QUESTION_LIFETIME_MS, readTestQuestion, TERMINAL, type HubPolicyService } from "./policy.js";
import { receiptForPeer, CANNOT_ANSWER, FINISHED_WITHOUT_ANSWER } from "./receipt-reason.js";
import { answerSchema } from "./protocol.js";
import { buttonsDigest } from "./buttons-model.js";
import type { HubLinkContext } from "./server.js";
import type { HubSharingWait } from "./sharing-wait-model.js";
import { HUB_TEST_INTERVAL_MS, HUB_TEST_QUESTION_CAPABILITY, HUB_TEST_QUESTION_TEXT, HUB_TEST_SLOW_MS,
  TEST_AGENT_STOPPED, TEST_APPROVAL_EXPIRED, TEST_DECLINED, TEST_NO_POLICY, type HubTestReason, type HubTestView } from "./test-question-model.js";
import { sourceFor } from "./question-source.js";
import type { HubAnswer, HubReceipt, HubRequestContext, HubServerFrame, HubTx, PersonKey } from "./types.js";
import { HubProtocolError, validated } from "./validation.js";

export const HUB_TEST_QUESTIONS_MIGRATION = Object.freeze({ component: "s3-test-questions" as const, version: 1, up(db: Database.Database) {
  db.exec(`CREATE TABLE hub_test_questions (
      id TEXT PRIMARY KEY, exposure_id TEXT NOT NULL, exposure_revision INTEGER NOT NULL, fleet_id TEXT NOT NULL, owner TEXT NOT NULL,
      automatic INTEGER NOT NULL CHECK(automatic IN (0,1)), content_digest TEXT NOT NULL,
      stage TEXT NOT NULL, reason_code TEXT, stage_at INTEGER NOT NULL, member_sequence INTEGER NOT NULL DEFAULT 0, sent_epoch INTEGER NOT NULL DEFAULT -1,
      answer_id TEXT, answer_digest TEXT, answered_at INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX hub_test_questions_agent ON hub_test_questions(exposure_id, created_at);
    CREATE INDEX hub_test_questions_queue ON hub_test_questions(fleet_id) WHERE stage='queued';
    CREATE TABLE hub_test_first (exposure_id TEXT PRIMARY KEY, owed INTEGER NOT NULL CHECK(owed IN (0,1,2)));
    CREATE TABLE hub_test_settings (singleton INTEGER PRIMARY KEY CHECK(singleton=1), automatic INTEGER NOT NULL CHECK(automatic IN (0,1)),
      revision INTEGER NOT NULL CHECK(revision>=1), set_at INTEGER NOT NULL);
    INSERT INTO hub_test_first SELECT id, 0 FROM hub_exposures;`);   // agents shared before this version: never an automatic test
} });

const ENVELOPE_MS = 120_000;
/** Finished tests are only the last result a page shows; older rows go when the agent is next tested. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const RANK: Record<string, number> = { queued: 1, delivered: 2, consumed: 3, answered: 4 };
const APPROVAL = "sharing-owner-decision";
const OFFLINE = "fleet-offline";
/** hub_test_first.owed, an agent's automatic test: none, one as soon as it can go out, or one once its sharing policy is saved. */
const NOT_OWED = 0, OWED = 1, AFTER_POLICY = 2;
const DIGEST = messageContentDigest("question", HUB_TEST_QUESTION_TEXT);

export interface TestRow {
  id: string; exposure_id: string; exposure_revision: number; fleet_id: string; owner: string; automatic: number; content_digest: string;
  stage: string; reason_code: string | null; stage_at: number; member_sequence: number; sent_epoch: number;
  answer_id: string | null; answer_digest: string | null; answered_at: number | null; created_at: number; expires_at: number;
}
const readTest = (db: Database.Database, id: string) => db.prepare("SELECT * FROM hub_test_questions WHERE id=?").get(id) as TestRow | undefined;
const latest = (db: Database.Database, exposureId: string) =>
  db.prepare("SELECT * FROM hub_test_questions WHERE exposure_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(exposureId) as TestRow | undefined;
const open = (t: TestRow, now: number) => t.stage !== "answered" && !TERMINAL.has(t.stage) && t.expires_at > now;
const REASONS: Readonly<Record<string, HubTestReason>> = { [TEST_NO_POLICY]: "policy", [TEST_DECLINED]: "declined", [TEST_APPROVAL_EXPIRED]: "approval-expired",
  [TEST_AGENT_STOPPED]: "stopped", [CANNOT_ANSWER]: "cannot-answer", [FINISHED_WITHOUT_ANSWER]: "no-answer", [OFFLINE]: "offline", revoked: "not-allowed" };

export class HubTestRefusal extends Error {
  /** running: a test of this agent is still open; limited: the last one started less than a minute ago. */
  constructor(readonly code: "running" | "limited") { super(code); }
}
export interface HubTestDeps {
  /** The Fleet's current link, if it is connected. */
  link(fleetId: string): HubLinkContext | undefined;
  send(fleetId: string, frame: HubServerFrame): Promise<unknown> | undefined;
  /** Something is waiting for this link: send it once the link takes questions. */
  wake(link: HubLinkContext): void;
}
type Effect = (db: Database.Database, tx: HubTx, view: HubTestView) => void;

export class HubTestQuestions {
  private readonly flushing = new Set<string>();
  /** Fleets woken while their flush was under way: that pass may not have seen what they were woken for. */
  private readonly woken = new Set<string>();
  /** Agents whose owner has just saved a sharing policy: the no-policy result of a test may still be on its way. */
  private readonly policySaved = new Set<string>();
  constructor(private readonly core: HubCore, private readonly policy: HubPolicyService, private readonly deps: HubTestDeps) {}

  owns(messageId: string): boolean { return this.core.atomic(db => !!readTest(db, messageId)); }

  // ── What the pages show ─────────────────────────────────────────────────────────────────────────────────────────

  /** Undefined: this agent is not one a test can be asked of (not shared now, or not a Fleet's). */
  view(db: Database.Database, row: ExposureRow): HubTestView | undefined {
    const fleetId = row.fleet_id;
    if (!fleetId || row.source_kind === "personal" || exposureOf(row).state !== "published") return undefined;
    const link = this.deps.link(fleetId), online = !!link?.current(), now = this.core.now();
    if (online && !link!.features.has(HUB_TEST_QUESTION_CAPABILITY)) return { state: "update-fleet" };
    const t = latest(db, row.id);
    if (!t) return { state: "none" };
    if (t.answered_at !== null) return { state: "answered", at: t.answered_at };
    if (t.reason_code === TEST_NO_POLICY) return { state: "failed", reason: "policy", at: t.stage_at, ...(this.owed(db, row.id) ? { runs: true as const } : {}) };
    if (!open(t, now)) return { state: "failed", at: t.expires_at <= now && !TERMINAL.has(t.stage) ? t.expires_at : t.stage_at,
      reason: t.reason_code === APPROVAL ? "approval-expired" : REASONS[t.reason_code ?? ""] ?? "failed" };
    if (t.exposure_revision !== row.revision) return { state: "none" };   // shared again since: that test can't be answered any more
    if (!online) return { state: "failed", reason: "offline", at: now };
    if (t.reason_code === APPROVAL) return { state: "approval" };
    if (t.stage === "uncertain") return { state: "failed", reason: "failed", at: t.stage_at };
    return now - t.created_at >= HUB_TEST_SLOW_MS ? { state: "failed", reason: "slow", at: t.created_at + HUB_TEST_SLOW_MS } : { state: "testing" };
  }

  /** An automatic test that needs to hear of a sharing policy: it waits for one, or may be about to end for want of one. Whatever the last result shows. */
  waitsForPolicy(db: Database.Database, exposureId: string): boolean {
    if (!this.automatic(db)) return false;
    const last = latest(db, exposureId);
    return !!last?.automatic && open(last, this.core.now()) || !!db.prepare("SELECT 1 FROM hub_test_first WHERE exposure_id=? AND owed=?").get(exposureId, AFTER_POLICY);
  }

  // ── Starting one ────────────────────────────────────────────────────────────────────────────────────────────────

  /** The owner's own request, from the Hub page or from their Fleet. */
  async start(ctx: HubRequestContext, exposureId: string, effect?: Effect): Promise<HubTestView> {
    const person = await ctx.requirePerson(), me = personKeyString(person);
    this.core.atomic(db => this.testable(db, exposureId, me));
    const permit = await this.core.groupExposure(exposureId, person, this.core.groupContext(ctx));
    const { view, link } = this.core.atomic((db, tx) => {
      const row = this.testable(db, exposureId, me), last = latest(db, exposureId), now = this.core.now(), shown = this.view(db, row);
      if (shown?.state === "testing" || shown?.state === "approval") throw new HubTestRefusal("running");
      if (last && now - last.created_at < HUB_TEST_INTERVAL_MS) throw new HubTestRefusal("limited");
      const current = this.deps.link(row.fleet_id!), at = current?.current() ? current : undefined;
      if (at && !at.features.has(HUB_TEST_QUESTION_CAPABILITY)) throw new HubProtocolError("incompatible");
      // Not connected, and a test is still open: that one goes on once the Fleet is back, so it stays the one there is.
      if (at || !last || !open(last, now) || last.exposure_revision !== row.revision) this.insert(db, tx, row, { automatic: false, requestId: ctx.requestId, person, offline: !at });
      const after = this.view(db, row)!;
      effect?.(db, tx, after);
      return { view: after, link: at };
    }, permit);
    if (link) this.deps.wake(link);
    return view;
  }
  private testable(db: Database.Database, exposureId: string, owner: string): ExposureRow {
    const row = readExposure(db, exposureId);
    if (!row || row.owner !== owner || !row.fleet_id || row.source_kind === "personal") throw new HubProtocolError("not-found");
    if (exposureOf(row).state !== "published") throw new HubProtocolError("conflict");
    return row;
  }

  /**
   * After this Fleet's shared agents arrived, or its link came up: each agent shared here for the first time is owed one
   * automatic test. It is owed no longer once one was sent. A test that ended for want of a sharing policy leaves one that
   * waits for that policy (policyReady), and for nothing else that happens to the shared agents. Not owed at all:
   * agents shared before this version, from a Fleet that can't take a test, or while automatic tests are off. Their owner
   * has the button.
   */
  shared(link: HubLinkContext): void {
    if (!link.current()) return;
    const capable = link.features.has(HUB_TEST_QUESTION_CAPABILITY), owner = personKeyString(link.owner);
    const started = this.core.atomic((db, tx) => {
      const automatic = capable && this.automatic(db);
      const rows = db.prepare(`SELECT e.*, f.owed AS owed FROM hub_exposures e LEFT JOIN hub_test_first f ON f.exposure_id=e.id
        WHERE e.fleet_id=? AND e.owner=? AND ${exposureSharedSql("e")} AND (f.owed IS NULL OR f.owed=?)`).all(link.fleetId, owner, OWED) as (ExposureRow & { owed: number | null })[];
      let n = 0;
      for (const { owed, ...row } of rows) {
        if (owed === null) db.prepare("INSERT INTO hub_test_first VALUES(?,?)").run(row.id, automatic ? OWED : NOT_OWED);
        const last = latest(db, row.id);
        if (!automatic || exposureOf(row).state !== "published" || last && open(last, this.core.now())) continue;
        this.insert(db, tx, row, { automatic: true, requestId: randomUUID() });
        this.owe(db, row.id, NOT_OWED);
        n++;
      }
      return n;
    });
    if (started) this.deps.wake(link);
  }
  private owe(db: Database.Database, exposureId: string, owed: number): void { db.prepare("UPDATE hub_test_first SET owed=? WHERE exposure_id=?").run(owed, exposureId); }
  private due(db: Database.Database, exposureId: string): void { db.prepare("UPDATE hub_test_first SET owed=? WHERE exposure_id=? AND owed=?").run(OWED, exposureId, AFTER_POLICY); }
  /** This agent (the link's own) has a sharing policy now: its first test, if it waits for that, runs, or runs once sharing is resumed. */
  policyReady(link: HubLinkContext, exposureId: string): void {
    const waiting = this.core.atomic(db => {
      const last = latest(db, exposureId), wait = !!last && open(last, this.core.now());
      if (!wait) this.due(db, exposureId);
      return wait;
    });
    if (waiting) this.policySaved.add(exposureId); else this.shared(link);
  }

  private insert(db: Database.Database, tx: HubTx, row: ExposureRow, input: { automatic: boolean; requestId: string; person?: PersonKey; offline?: boolean }): void {
    const now = this.core.now(), id = randomUUID(), stage = input.offline ? "failed" : "queued";
    // One test at a time: an older one still open (a slow one) can no longer be answered.
    db.prepare("UPDATE hub_test_questions SET stage='cancelled', reason_code='superseded', stage_at=? WHERE exposure_id=? AND stage IN ('queued','delivered','consumed','uncertain')").run(now, row.id);
    db.prepare("DELETE FROM hub_test_questions WHERE exposure_id=? AND created_at<?").run(row.id, now - KEEP_MS);
    db.prepare(`INSERT INTO hub_test_questions(id,exposure_id,exposure_revision,fleet_id,owner,automatic,content_digest,stage,reason_code,stage_at,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, row.id, row.revision, row.fleet_id, row.owner, input.automatic ? 1 : 0, DIGEST, stage, input.offline ? OFFLINE : null, now, now, now + QUESTION_LIFETIME_MS);
    this.core.audit(tx, { requestId: input.requestId, actor: input.person ? { kind: "person", person: input.person } : { kind: "local-host" }, action: "agent-test.started",
      result: input.offline ? "held" : "completed", reasonCode: input.offline ? OFFLINE : input.automatic ? "first-share" : undefined, messageId: id, fleetId: row.fleet_id!, exposureId: row.id, ownerAtEvent: personFromString(row.owner) });
  }

  // ── On the link ─────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Sends what is queued for this Fleet. Resolves false when a send was refused: the caller may try again shortly. Woken
   * again meanwhile (another test started, or the Fleet is on a new link), it goes over the queue once more before it ends.
   */
  async flush(fleetId: string): Promise<boolean> {
    if (this.flushing.has(fleetId)) { this.woken.add(fleetId); return true; }
    this.flushing.add(fleetId);
    try {
      let sent: boolean;
      do { this.woken.delete(fleetId); sent = await this.send(fleetId); } while (this.woken.has(fleetId));
      return sent;
    } finally { this.flushing.delete(fleetId); this.woken.delete(fleetId); }
  }
  private async send(fleetId: string): Promise<boolean> {
    const link = this.deps.link(fleetId);
    if (!link?.current() || !link.features.has(HUB_TEST_QUESTION_CAPABILITY)) return !!link?.current();
    const pending = this.core.atomic(db => db.prepare("SELECT * FROM hub_test_questions WHERE fleet_id=? AND stage='queued' AND sent_epoch<>? ORDER BY created_at")
      .all(fleetId, link.linkEpoch) as TestRow[]);
    for (const first of pending) {
      if (!link.current()) return false;
      let permit: HubOperationPermit | undefined;
      try { permit = await this.policy.operation(this.core.atomic(db => readTestQuestion(db, first.id)!), link); }
      catch (e) { if (!(e instanceof HubProtocolError && (e.code === "revoked" || e.code === "denied"))) return false; }
      const now = this.core.now();
      const frame = this.core.atomic((db, tx): HubServerFrame | null => {
        const t = readTest(db, first.id), msg = readTestQuestion(db, first.id);
        if (!t || !msg || t.stage !== "queued" || t.sent_epoch === link.linkEpoch || !link.current()) return null;
        const facts = permit ? messageFacts(db, msg, now, permit) : { ok: false as const, reason: "revoked" as const };
        if (!facts.ok) { this.end(db, tx, t, facts.reason === "expired" ? "failed" : "cancelled", facts.reason, now); return null; }
        const identity = this.core.deps.issuer.sign({ v: 1, issuer: this.core.deps.config.hubId, issuerKeyId: this.core.deps.issuer.keyId, messageId: t.id,
          asker: personFromString(t.owner), owner: personFromString(t.owner), destinationFleetId: fleetId, exposureId: t.exposure_id, roomId: t.id,
          grantId: t.id, grantRevision: t.exposure_revision, exposureRevision: t.exposure_revision, revocationVersion: this.core.revocationVersion(),
          contentDigest: t.content_digest, issuedAt: now, expiresAt: now + ENVELOPE_MS, nonce: randomBytes(32).toString("hex") });
        return { v: 1, type: "question", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: { text: HUB_TEST_QUESTION_TEXT, identity, ...sourceFor(link, this.core.deps.issuer, identity, "unknown") } };
      });
      if (!frame) continue;
      try { permit!.assertCurrent(); if (!link.current()) return false; await this.deps.send(fleetId, frame); } catch { return false; }
      this.core.atomic(db => { db.prepare("UPDATE hub_test_questions SET sent_epoch=? WHERE id=? AND stage='queued'").run(link.linkEpoch, first.id); });
    }
    return true;
  }
  private end(db: Database.Database, tx: HubTx, t: TestRow, stage: "failed" | "cancelled", reason: string, now: number): void {
    db.prepare("UPDATE hub_test_questions SET stage=?, reason_code=?, stage_at=? WHERE id=?").run(stage, reason, now, t.id);
    this.audit(tx, t, "agent-test.ended", { kind: "local-host" }, reason);
  }
  private audit(tx: HubTx, t: TestRow, action: string, actor: { kind: "local-host" } | { kind: "member"; fleetId: string }, reasonCode?: string): void {
    this.core.audit(tx, { requestId: randomUUID(), actor, action, result: "completed", ...(reasonCode ? { reasonCode } : {}),
      messageId: t.id, fleetId: t.fleet_id, exposureId: t.exposure_id, ownerAtEvent: personFromString(t.owner) });
  }

  /** The owner's approval is waited for (a sharing policy that asks them about each question), or no longer. */
  policyWait(body: HubSharingWait, link: HubLinkContext): void {
    if (body.reason !== "owner-decision") return;
    this.core.atomic(db => link.current() && db.prepare(`UPDATE hub_test_questions SET reason_code=? WHERE id=? AND exposure_id=? AND fleet_id=? AND sent_epoch=? AND stage='queued'`)
      .run(body.waiting ? APPROVAL : null, body.messageId, body.exposureId, link.fleetId, link.linkEpoch));
  }

  /** As HubRoomsService.receipt: the same evidence rules, on a test. */
  receipt(r: HubReceipt, link: HubLinkContext): HubReceipt {
    const now = this.core.now();
    const again = this.core.atomic((db, tx) => {
      const t = readTest(db, r.messageId);
      if (!t || t.fleet_id !== link.fleetId) throw new HubProtocolError("not-found");
      if (t.content_digest !== r.contentDigest) throw new HubProtocolError("conflict");
      const seen = db.prepare("SELECT message_id, stage, content_digest FROM hub_receipts WHERE fleet_id=? AND sequence=?").get(link.fleetId, r.sequence) as { message_id: string; stage: string; content_digest: string } | undefined;
      if (seen) {
        if (seen.message_id !== r.messageId || seen.stage !== r.stage || seen.content_digest !== r.contentDigest) throw new HubProtocolError("conflict");
        return false;
      }
      if (r.sequence <= t.member_sequence) throw new HubProtocolError("stale");
      const known = RANK[t.stage] ?? 0, next = RANK[r.stage] ?? 0;
      if (known > 1 && next !== 0 && next < known) throw new HubProtocolError("stale");
      db.prepare("INSERT INTO hub_receipts(fleet_id, sequence, message_id, content_digest, stage, at, member_delivery_id, reason_code) VALUES(?,?,?,?,?,?,?,?)")
        .run(link.fleetId, r.sequence, r.messageId, r.contentDigest, r.stage, r.at, r.memberDeliveryId ?? null, r.reasonCode ?? null);
      // Its result is settled once it was answered or ended: later evidence is recorded, not shown.
      if (t.answered_at !== null || TERMINAL.has(t.stage)) { db.prepare("UPDATE hub_test_questions SET member_sequence=? WHERE id=?").run(r.sequence, t.id); return false; }
      // An approval stays waited for while the question is only queued.
      const reason = r.reasonCode ?? (r.stage === "queued" ? t.reason_code : null);
      db.prepare("UPDATE hub_test_questions SET stage=?, member_sequence=?, reason_code=?, stage_at=? WHERE id=?").run(r.stage, r.sequence, reason, now, t.id);
      if (TERMINAL.has(r.stage)) this.audit(tx, t, "agent-test.ended", { kind: "member", fleetId: link.fleetId }, r.reasonCode ?? r.stage);
      if (!TERMINAL.has(r.stage)) return false;
      const saved = this.policySaved.delete(t.exposure_id);
      if (r.reasonCode !== TEST_NO_POLICY) { if (saved) this.owe(db, t.exposure_id, NOT_OWED); return false; }   // one more would only say the same
      if (t.automatic) this.owe(db, t.exposure_id, AFTER_POLICY);
      if (saved) this.due(db, t.exposure_id);
      return saved;
    });
    if (again) this.shared(link);
    return r;
  }

  /** As HubRoomsService.answer: only under the Hub's own release lease for exactly it. The words are not kept. */
  async answer(incoming: HubAnswer, link: HubLinkContext): Promise<HubReceipt> {
    const a = validated(answerSchema, incoming);
    if (a.reaction || messageContentDigest("answer", a.text, { attachments: a.attachments, buttonsDigest: buttonsDigest(a.buttons) }) !== a.contentDigest) throw new HubProtocolError("invalid");
    const first = this.core.atomic(db => readTestQuestion(db, a.messageId));
    if (!first || first.fleet_id !== link.fleetId) throw new HubProtocolError("not-found");
    const settled = (t: TestRow): HubReceipt => {
      if (t.answer_id !== a.answerId || t.answer_digest !== a.contentDigest) throw new HubProtocolError("conflict");
      return receiptForPeer({ messageId: t.id, contentDigest: t.content_digest, stage: "answered", sequence: Math.max(1, t.member_sequence), at: t.answered_at! }, link.features);
    };
    const before = this.core.atomic(db => readTest(db, a.messageId)!);
    if (before.answer_id) return settled(before);
    const permit = await this.policy.operation(first, link);
    if (!link.current()) throw new HubProtocolError("stale");
    const now = this.core.now();
    return this.core.atomic((db, tx) => {
      const t = readTest(db, a.messageId)!;
      this.policy.spendReleaseLease(db, a.releaseLease, a, link, now);
      if (t.answer_id) return settled(t);
      const facts = messageFacts(db, readTestQuestion(db, t.id)!, now, permit);
      if (!facts.ok) throw new HubProtocolError(facts.reason);
      db.prepare("UPDATE hub_test_questions SET answer_id=?, answer_digest=?, stage='answered', reason_code=NULL, stage_at=?, answered_at=? WHERE id=?").run(a.answerId, a.contentDigest, now, now, t.id);
      this.policySaved.delete(t.exposure_id); this.owe(db, t.exposure_id, NOT_OWED);   // answered, whoever asked: nothing is left to find out when a policy is saved
      this.audit(tx, t, "agent-test.answered", { kind: "member", fleetId: link.fleetId });
      return settled(readTest(db, t.id)!);
    }, permit);
  }

  // ── The administrator's switch ──────────────────────────────────────────────────────────────────────────────────

  private setting(db: Database.Database): { automatic: boolean; revision: number } {
    const row = db.prepare("SELECT automatic, revision FROM hub_test_settings WHERE singleton=1").get() as { automatic: number; revision: number } | undefined;
    return { automatic: row ? row.automatic === 1 : true, revision: row?.revision ?? 0 };
  }
  private owed(db: Database.Database, exposureId: string): boolean {
    return this.automatic(db) && !!db.prepare("SELECT 1 FROM hub_test_first WHERE exposure_id=? AND owed<>?").get(exposureId, NOT_OWED);
  }
  private automatic(db: Database.Database): boolean { return this.setting(db).automatic; }
  async settings(ctx: HubRequestContext): Promise<{ automatic: boolean; revision: number }> {
    const permit = await this.core.management(ctx, "hub.admin");
    return this.core.atomic(db => { permit.assertCurrent(); return this.setting(db); });
  }
  /** Off: no automatic test for agents shared from now on. The owners' own tests are unchanged. */
  async save(ctx: HubRequestContext, value: unknown): Promise<{ automatic: boolean; revision: number }> {
    const permit = await this.core.management(ctx, "hub.admin");
    const input = validated(z.strictObject({ automatic: z.boolean(), ifRevision: z.number().int().min(0) }), value);
    return this.core.atomic((db, tx) => {
      this.core.check(); permit.assertCurrent();
      if (ctx.isCurrent?.() === false) throw new HubProtocolError("revoked");
      const before = this.setting(db);
      if (input.ifRevision !== before.revision) throw new HubProtocolError("conflict");
      if (input.automatic === before.automatic) return before;
      db.prepare("INSERT INTO hub_test_settings VALUES(1,?,?,?) ON CONFLICT(singleton) DO UPDATE SET automatic=excluded.automatic, revision=excluded.revision, set_at=excluded.set_at")
        .run(input.automatic ? 1 : 0, before.revision + 1, this.core.now());
      this.core.audit(tx, { requestId: ctx.requestId, actor: permit.actor.kind === "directory" ? { kind: "person", person: permit.actor.person } : { kind: "local-host" },
        action: "agent-test.settings-updated", result: "completed", reasonCode: input.automatic ? "automatic:on" : "automatic:off" });
      return this.setting(db);
    });
  }
}
