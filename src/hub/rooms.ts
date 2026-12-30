import { readHubSqlRow, runHubSql } from "./read-statement.js";
import { uuid } from "./validation.js";
import { HUB_QUESTION_WITHDRAW_CAPABILITY, withinNotice } from "./question-withdraw-model.js";
import { HUB_ELIGIBILITY_STALE_MS } from "./kept-age.js";
import { previewSharePage, type PreviewPage } from "./preview-share-source.js";
import { effectiveExposureState, exposurePublishedSql, exposureShared } from "./exposure-state.js";
import { ownerPreview, type OwnerMessagePreview } from "./rooms/owner-preview.js";
import { sharingWaitReason, expiredSharingWait, type HubSharingWait } from "./sharing-wait-model.js";
import { reopenDirectRoom, reopenMembershipRoom } from "./direct-room-regrant.js";
import { HUB_QUESTION_CLOSE_CAPABILITY, questionCloseSchema, type HubQuestionClose, type HubQuestionCloseResult } from "./question-close-model.js";
/**
 * AgEnD Hub P1, slice 3: one-asker/one-exposure rooms and the Hub's half of durable delivery (hub.md §2, §5 HubRooms).
 *
 * - A direct room keeps its asker and exposure. An owner may reopen it under a fresh person grant; each question keeps its original grant.
 * - `ask` commits the question (an encrypted content ref, never the text) with its audit before answering "queued".
 *   A repeat of the same idempotency key with the same text returns the same message; different text is a conflict.
 * - Questions go to the member over the current link once it has reconciled. Each send carries a freshly signed
 *   envelope (120 s) for the same message id, and the member dedups by that id. Nothing is sent without a transport.
 * - The member's receipts are monotonic and never downgrade known evidence. An answer is accepted only under the
 *   release lease the Hub issued for exactly its id and digest, and only if authorization still holds at that moment.
 * - Reads re-check both people and the grant on every poll, and are paced.
 */
import { directPostsAvailable, nextDirectSequence, type DirectPostRow } from "./direct-posts.js";
import { questionEntry, sourceFor, storedSource } from "./question-source.js";
import { HUB_DIRECT_REPLY_CAPABILITY, directReplyText, type HubDirectReply } from "./direct-reply-model.js";
import { DIRECT_PIN_ID, directPinLive, directPinRows, directPinsAvailable, dropDirectPins } from "./direct-pins.js";
import { HubRoomRefusal, ROOM_PINS_MAX } from "./rooms/service.js";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { HubButtonsService, type HubButtonQuestion } from "./buttons.js";
import { buttonsDigest } from "./buttons-model.js";
import type { HubTx } from "./types.js";
import { HubProtocolError, scalarString, validated } from "./validation.js";
import { messageContentDigest, personKeyString } from "./identity.js";
import { HUB_ASKER_NAME_CAPABILITY, HUB_LIMITS, answerSchema } from "./protocol.js";
import { receiptForPeer } from "./receipt-reason.js";
import type { HubAttachmentChunk, HubAttachmentRef } from "./types.js";
import type { HubAttachmentStore } from "./attachments/store.js";
import { isInlineImage, shownFileName } from "./attachments/limits.js";
import { HUB_ANY_FILE_CAPABILITY } from "./any-file-model.js";
import type { HubAnswer, HubExposure, HubGrant, HubReceipt, HubReconcile, HubReconcileReply, HubRequestContext, HubRoom, HubRoomEntry, HubServerFrame } from "./types.js";
import type { HubLinkContext } from "./server.js";
import { exposureOf, grantApplies, grantSubjectApplies, grantOf, readExposure, readGrant, readDirectAccess } from "./catalog.js";
import { projectGrantList, type HubGrantSubjectProof } from "./grant-access.js";
import { LEASE_MS, POSITIVE, QUESTION_LIFETIME_MS, TERMINAL, messageFacts, readMessage, type HubPolicyService, type MessageRow } from "./policy.js";
import { withHubOperation, listCheckpoint, personFromString, type HubCore, type HubOperationPermit } from "./http/core.js";
import { RoomReadPacer, ROOM_READ_BURST } from "./room-read-pacer.js";
import { HubSharingPaused } from "./sharing.js";
import { HubOpenQuestionsLimit, OPEN_QUESTIONS_PER_AGENT } from "./fairness.js";
import type { PersonalQuestionAdapter } from "./personal/types.js";

/** The normal client poll interval; the shared session allowance replenishes over this interval. */
export const ROOM_POLL_MS = 10_000;
const ENVELOPE_MS = 120_000;
const DIRECT_SEND_PAGE = 32;
const RANK: Record<string, number> = { queued: 1, delivered: 2, consumed: 3, answered: 4 };
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

type RoomDb = Parameters<Parameters<HubCore["atomic"]>[0]>[0];
type OwnedRow = {
  id: string; at: number; agent: string | null; recipient: string | null;
  kind: "answer" | "post" | "room-answer" | "room-post";
  roomId: string; asker: string | null;
};
type ReadGroupPreview = (db: RoomDb, person: string, roomId: string, postId: string) => OwnerMessagePreview;

interface RoomRow { id: string; asker: string; exposure_id: string; owner_at_creation: string; grant_id: string; state: HubRoom["state"]; created_at: number }
/** A room as the conversation list shows it (#3226 B). */
export interface HubRoomListItem extends HubRoom {
  canDeleteOwn?: boolean;
  lastRemoved?: "author" | "owner" | "retention";
  agentKind?: "personal"; answerOnly?:true; exposureName: string; exposureState: HubExposure["state"]; ownerName: string;
  directMessagesMuted?:boolean; closureReason?: "owner-stopped-sharing";
  grantExpiresAt: number; lastAt: number; waiting: boolean; features: readonly string[];
}
type RoomViewRow = RoomRow & { fleet_id: string|null; answer_only:number; exposure_name: string; exposure_state: HubExposure["state"]; exposure_revision: number; frozen_through: number; sharing_paused: number;
  owner_stopped: number; owner_name: string | null; grant_expires_at: number | null; last_at: number; waiting: number };
const ROOM_VIEW_SQL = `SELECT r.*, e.answer_only, e.fleet_id AS fleet_id, e.display_name AS exposure_name, e.state AS exposure_state, e.revision AS exposure_revision, e.frozen_through,e.sharing_paused,
  EXISTS (SELECT 1 FROM hub_messages m WHERE m.room_id=r.id AND m.grant_id=r.grant_id AND m.reason_code='owner-stopped-sharing') AS owner_stopped,
  p.display_name AS owner_name, g.expires_at AS grant_expires_at,
  COALESCE((SELECT MAX(m.stage_at) FROM hub_messages m WHERE m.room_id = r.id), r.created_at) AS last_at,
  EXISTS (SELECT 1 FROM hub_messages m WHERE m.room_id = r.id AND m.grant_id=r.grant_id AND m.stage IN ('queued','delivered','consumed')) AS waiting
  FROM hub_direct_room_access r JOIN hub_exposures e ON e.id = r.exposure_id LEFT JOIN hub_people p ON p.person = e.owner LEFT JOIN hub_grants g ON g.id = r.grant_id`;
function roomListItem(r: RoomViewRow, features: readonly string[]): HubRoomListItem {
  // A closed room says which chat it was (its agent, its owner) and when it last moved (the list's order) — nothing of
  // its grant, its link or whether a question waited (#3246 review).
  if (r.state !== "active") return { ...roomOf(r), ...(r.answer_only===1?{answerOnly:true as const}:{}), ...(r.fleet_id===null?{agentKind:"personal" as const}:{}), exposureName: r.exposure_name, ownerName: r.owner_name ?? "", exposureState: r.exposure_state,
    ...(r.owner_stopped ? { closureReason: "owner-stopped-sharing" as const } : {}), grantExpiresAt: 0, lastAt: r.last_at, waiting: false, features: [] };
  return { ...roomOf(r), ...(r.answer_only===1?{answerOnly:true as const}:{}), ...(r.fleet_id===null?{agentKind:"personal" as const}:{}), exposureName: r.exposure_name, ownerName: r.owner_name ?? "",
    exposureState: effectiveExposureState({ state: r.exposure_state, revision: r.exposure_revision, frozen_through: r.frozen_through, sharing_paused: r.sharing_paused }),
    grantExpiresAt: r.grant_expires_at ?? 0, lastAt: r.last_at, waiting: !!r.waiting, features };
}
const roomOf = (r: RoomRow): HubRoom => ({ id: r.id, asker: personFromString(r.asker), exposureId: r.exposure_id, ownerAtCreation: personFromString(r.owner_at_creation), grantId: r.grant_id, state: r.state });
const receiptOf = (m: MessageRow): HubReceipt => ({ messageId: m.id, contentDigest: m.content_digest, stage: m.stage as HubReceipt["stage"],
  sequence: m.member_sequence, at: m.stage_at, ...(m.reason_code ? { reasonCode: m.reason_code } : {}) });

/** A file as the asker's browser sees it: always fetched through the room's own route. */
export interface HubFileView { id: string; name: string; size: number; mime: string; url: string }
const fileView = (roomId: string, r: HubAttachmentRef): HubFileView => ({ id: r.id, name: shownFileName(r.name), size: r.size, mime: r.mime, url: `/hub/v1/rooms/${roomId}/files/${r.id}` });
export interface HubRoomEntryView extends HubRoomEntry {
  reaction?: true;
  /** M-5924: the message of this chat the question replies to. */
  replyTo?: string;
  /** M-3596: an open question's progress — when it was handed to the agent, else how many open questions to it came first. */
  reopened?:true; ownPost?:true; startedAt?: number; ahead?: number; idempotencyKey?: string; via?:{id:string;name:string}; buttons?: import("./answer-button-set.js").HubButtonSetView; pollResult?: true; expired?: boolean; questionRemoved?: "author" | "retention" | "with-question"; answerRemoved?: "owner" | "retention" | "with-question"; deletedQuestionAndAnswer?: true; retentionDays?: number; questionFiles?: HubFileView[]; answerFiles?: HubFileView[] }
/** Internal event selection, never a browser-supplied history option. Authority and projection remain shared. */
interface DirectStreamBinding {
  room: RoomRow;
  ownerId: string;
  fleetId: string;
  deadline: number;
  generation: number;
  version: number;
}
type DirectReadAccess = Pick<DirectStreamBinding, "room" | "ownerId"> & {
  asker: import("./types.js").PersonKey;
  permit: HubOperationPermit;
};
type BrowserHistory = {
  person: import("./types.js").PersonKey;
  sessionId: string;
  project(db: RoomDb, room: HubRoomListItem, proof?: HubGrantSubjectProof): object;
};
type RoomPageSelection = { before: string | null; limit: number; messageId?: string; messageIds?: readonly string[] };
const FILES = "attachments-v1";
const b64 = (data: string): Buffer => { const b = Buffer.from(data, "base64"); if (b.toString("base64") !== data) throw new HubProtocolError("invalid"); return b; };

/**
 * M-5924: a reply names a message of the same one-to-one chat: a question, its answer (`<id>:answer`) or the agent's own
 * post. One since deleted still counts, as in a group room: the thread says it is gone.
 */
function directReplyTarget(db: Database.Database, roomId: string, viewId: string): boolean {
  const answer = viewId.endsWith(":answer"), id = answer ? viewId.slice(0, -7) : viewId;
  if (db.prepare(`SELECT 1 FROM hub_messages WHERE id=? AND room_id=?${answer ? " AND answer_id IS NOT NULL" : ""}`).get(id, roomId)) return true;
  return !answer && directPostsAvailable(db) && !!db.prepare("SELECT 1 FROM hub_direct_posts WHERE id=? AND room_id=?").get(id, roomId);
}

/**
 * M-5925: that message for the agent, as it is now: deleted since, or past retention, it is only said to be gone. Its text
 * comes from this chat alone (the reply was checked against it). A poll's result is the Hub's own prompt, not the asker's
 * words (the page leaves it out too). Whether the agent had the message at all is the Fleet's to know: it decides to quote it.
 */
function directReplyFor(core: HubCore, db: Database.Database, roomId: string, viewId: string): HubDirectReply {
  if (!directPinLive(db, core.deps.content, roomId, viewId)) return { gone: true };
  const answer = viewId.endsWith(":answer"), id = answer ? viewId.slice(0, -7) : viewId;
  const m = db.prepare("SELECT question_ref,answer_ref FROM hub_messages WHERE id=? AND room_id=?").get(id, roomId) as { question_ref: string; answer_ref: string | null } | undefined;
  const ref = m ? answer ? m.answer_ref : m.question_ref
    : (db.prepare("SELECT content_ref FROM hub_direct_posts WHERE id=? AND room_id=?").get(id, roomId) as { content_ref: string } | undefined)?.content_ref;
  const kept = ref ? core.deps.content.get(ref) : undefined, part = !m ? "post" as const : answer ? "answer" as const : "question" as const;
  if (!kept) return { gone: true };
  if (part === "question" && db.prepare("SELECT 1 FROM hub_answer_buttons WHERE room_id=? AND result_message_id=?").get(roomId, id)) return { unquoted: true };
  const files = core.deps.attachments?.forMessage(db, id, part === "question" ? "question" : "answer").length ?? 0;
  return { part, message: id, text: directReplyText((part === "question" ? kept.question : kept.answer) ?? ""), ...(files ? { files } : {}) };
}

export class HubRoomsService {
  private readonly appOrigins:boolean;
  private readonly ownerConversationKey: Buffer;
  /** The newest link seen per fleet (from S1's receive): dispatch uses it only while it is current. */
  private readonly links = new Map<string, HubLinkContext>();
  private readonly polls = new RoomReadPacer(ROOM_POLL_MS / ROOM_READ_BURST);
  private readonly flushing = new Map<string, { woken: boolean }>();
  readonly buttons: HubButtonsService;
  constructor(private readonly core: HubCore, private readonly policy: HubPolicyService) {
    this.ownerConversationKey = core.deps.ownerConversationKey ?? randomBytes(32);
    this.appOrigins=core.atomic(db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_mcp_direct_questions'").get());
    this.buttons = new HubButtonsService(core, {
      insert: (db, tx, input) => this.insertQuestion(db, tx, input).receipt,
      flush: fleetId => { if(fleetId)void this.flush(fleetId);this.core.deps.personal?.wake(); },
    });
  }

  noteLink(link: HubLinkContext): void {
    const old = this.links.get(link.fleetId);
    if (!old || old.linkEpoch <= link.linkEpoch) this.links.set(link.fleetId, link);
  }

  linkOf(fleetId: string): HubLinkContext | undefined { return this.links.get(fleetId); }
  forget(): void { this.links.clear(); this.polls.clear(); }
  presence(exposureId: string, batchDb?: Database.Database): "idle" | "working" | "paused" | "offline" | "later" {
    const exposure = batchDb ? readExposure(batchDb, exposureId) : this.core.atomic(db => readExposure(db, exposureId));
    if (!exposure || !exposureShared(exposure)) return "offline";
    if (effectiveExposureState(exposure) === "paused") return "paused";
    if(exposure.source_kind==="personal")return this.core.deps.personal?.presence(exposureId)??"offline";
    return exposure.fleet_id&&this.links.get(exposure.fleet_id)?.current() ? "idle" : "offline";
  }

  private roomListItem(db: RoomDb, r:RoomViewRow,features:readonly string[]):HubRoomListItem {
    const item = { ...roomListItem(r,features), canDeleteOwn: this.core.deps.content.removeMessage !== undefined };
    const own = directPostsAvailable(db);
    const lastPost = own ? db.prepare("SELECT created_at,content_ref,deleted_at FROM hub_direct_posts WHERE room_id=? ORDER BY sequence DESC LIMIT 1")
      .get(r.id) as { created_at:number; content_ref:string; deleted_at:number|null } | undefined : undefined;
    const mute = own ? db.prepare("SELECT muted FROM hub_direct_mutes WHERE room_id=?").get(r.id) as { muted:number } | undefined : undefined;
    let lastRemoved: HubRoomListItem["lastRemoved"];
    if (r.state === "active" && item.canDeleteOwn) {
      const message = db.prepare("SELECT deleted_at,answer_deleted_at,question_ref,answer_ref FROM hub_messages WHERE room_id=? ORDER BY sequence DESC LIMIT 1")
        .get(r.id) as Pick<MessageRow, "deleted_at" | "answer_deleted_at" | "question_ref" | "answer_ref"> | undefined;
      if (lastPost && lastPost.created_at >= item.lastAt) {
        if (lastPost.deleted_at != null) lastRemoved = "owner";
        else if (this.core.deps.content.get(lastPost.content_ref) === undefined) lastRemoved = "retention";
      } else if (message) {
        if (message.deleted_at != null && (!message.answer_ref || !this.core.deps.content.get(message.answer_ref))) lastRemoved = "author";
        else if (message.answer_deleted_at != null) lastRemoved = "owner";
        else if (this.core.deps.content.get(message.answer_ref ?? message.question_ref) === undefined) lastRemoved = "retention";
      }
    }
    return { ...item, ...(lastRemoved ? { lastRemoved } : {}), ...(own ? { lastAt: Math.max(item.lastAt,lastPost?.created_at ?? 0), directMessagesMuted: !!mute?.muted } : {}) };

  }
  private store(): HubAttachmentStore { const s = this.core.deps.attachments; if (!s) throw new HubProtocolError("incompatible"); return s; }
  /** The optional features of a fleet's current link (empty while it has none: nothing new is offered or sent). */
  features(fleetId: string|null): readonly string[] {
    if(fleetId===null)return [];
    const link = this.links.get(fleetId);
    return link?.current() ? [...link.features].filter(f => f !== "welcome-caps-v1" && (f !== FILES || this.core.deps.attachments !== undefined)) : [];
  }
  private requireFiles(fleetId: string|null): asserts fleetId is string { if (!fleetId||!this.features(fleetId).includes(FILES)) throw new HubProtocolError("incompatible"); }
  /** The asker's room, its grant applying now with `permission`, inside a transaction. */
  private askerRoom(db: Parameters<Parameters<HubCore["atomic"]>[0]>[0], roomId: string, asker: import("./types.js").PersonKey, now: number, permission: "ask" | "read-own-room", proof?: HubGrantSubjectProof) {
    const r = readHubSqlRow(db, "SELECT * FROM hub_direct_room_access WHERE id=?", roomId) as RoomRow | undefined;
    if (!r || r.asker !== personKeyString(asker)) throw new HubProtocolError("not-found");
    if (r.state !== "active") throw new HubProtocolError("revoked");
    const e = readExposure(db, r.exposure_id), g = readDirectAccess(db, r.grant_id);
    if (!e || !g) throw new HubProtocolError("revoked");
    const exposure = exposureOf(e), grant = grantOf(g);
    if (permission === "ask" && exposure.state === "paused" && grantApplies(grant, exposure, asker, now, proof)) throw new HubSharingPaused();
    if (permission === "ask" ? exposure.state !== "published" || !grantApplies(grant, exposure, asker, now, proof)
      : grant.state !== "active" || now >= grant.expiresAt || !grantSubjectApplies(grant, asker, proof) || !grant.permissions.includes("read-own-room") || exposure.state === "withdrawn")
      throw new HubProtocolError("revoked");
    return { room: r, exposure, grant };
  }
  private async ownerEligible(ctx: HubRequestContext, roomId: string, listingRead?: true, browser?: BrowserHistory): Promise<{ asker: import("./types.js").PersonKey; room: RoomRow; ownerId: string; permit: HubOperationPermit }> {
    const identity = ctx.isIdentityCurrent?.bind(ctx);
    if (browser && identity && !ctx.application) {
      const asker = browser.person;
      const kept = this.core.readAtomic(db => {
        if (!identity(asker, browser.sessionId)) throw new HubProtocolError("revoked");
        if (!this.core.keptEligible(db, asker)) return;
        const room = readHubSqlRow(db, "SELECT * FROM hub_direct_room_access WHERE id=?", roomId) as RoomRow | undefined;
        if (!room || room.asker !== personKeyString(asker)) throw new HubProtocolError("not-found");
        const ownerId = readExposure(db, room.exposure_id)?.owner;
        if (ownerId && this.core.keptEligible(db, personFromString(ownerId))) return { room, ownerId };
      });
      if (kept) {
        const permit = await this.core.exposureGrant(kept.room.exposure_id, kept.room.grant_id, asker, { ...this.core.groupContext(ctx), listingRead });
        return { asker, ...kept, permit };
      }
    }
    const asker = await ctx.requirePerson(), me = personKeyString(asker);
    const { room, ownerId } = this.core.readAtomic(db => {
      const room = readHubSqlRow(db, "SELECT * FROM hub_direct_room_access WHERE id=?", roomId) as RoomRow | undefined;
      if (!room || room.asker !== me) throw new HubProtocolError("not-found");
      return { room, ownerId: readExposure(db, room.exposure_id)?.owner };
    });
    if (!ownerId || !(await this.core.eligible(personFromString(ownerId)))) throw new HubProtocolError("revoked");
    await ctx.current();
    const permit = await this.core.exposureGrant(room.exposure_id, room.grant_id, asker, { ...this.core.groupContext(ctx), listingRead });
    return { asker, room, ownerId, permit };
  }

  /** Before any upload body is read: the asker, their room and grant, a link that takes files, and room in their budget. */
  async uploadAdmit(ctx: HubRequestContext, roomId: string, declaredBytes: number): Promise<void> {
    const store = this.store(), { asker, permit } = await this.ownerEligible(ctx, roomId), now = this.core.now();
    this.core.atomic((db) => {
      const { exposure } = this.askerRoom(db, roomId, asker, now, "ask", permit.grant);
      this.requireFiles(exposure.fleetId);
      store.admit(db, { uploader: personKeyString(asker) }, declaredBytes);
    }, permit);
  }
  /** The asker's file for a later question in this room: only while the fleet's link takes files. Pending one hour. */
  async upload(ctx: HubRequestContext, roomId: string, name: string, bytes: Buffer, _settle?: undefined, connected = () => true): Promise<HubFileView> {
    const store = this.store(), { asker, permit } = await this.ownerEligible(ctx, roomId);
    const check = () => { if (!connected() || !this.core.live() || ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); };
    // #5845: an older Fleet would hold a question with a type it doesn't know, so its room keeps the short list.
    const anyType = this.core.readAtomic(db => {
      const { exposure } = this.askerRoom(db, roomId, asker, this.core.now(), "ask", permit.grant);
      this.requireFiles(exposure.fleetId); return this.features(exposure.fleetId).includes(HUB_ANY_FILE_CAPABILITY);
    }, permit);
    return store.upload(name, bytes, check, save => this.core.atomic((db, tx) => {
      const { room, exposure, grant } = this.askerRoom(db, roomId, asker, this.core.now(), "ask", permit.grant);
      this.requireFiles(exposure.fleetId);
      if (!this.core.keptEligible(db, exposure.owner) || !this.core.keptEligible(db, asker)) throw new HubProtocolError("revoked");
      const ref = save(db, room.id, personKeyString(asker));
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: asker }, action: "file.upload", result: "allowed",
        reasonCode: `question:${ref.size}:${ref.mime}:${ref.sha256}`, contentRef: this.core.deps.content.put(tx, { question: ref.name }),
        roomId, fleetId: exposure.fleetId??undefined, exposureId: exposure.id, ownerAtEvent: exposure.owner, grantId: grant.id, grantRevision: grant.revision });
      return fileView(roomId, ref);
    }, permit), anyType);
  }
  /** One of this room's files, for its asker while read-own-room holds; every read is audited. */
  async download(ctx: HubRequestContext, roomId: string, fileId: string, connected = () => true): Promise<{ name: string; mime: string; image: boolean; bytes: Buffer }> {
    const store = this.store(), { asker, permit } = await this.ownerEligible(ctx, roomId);
    const check = () => { if (!connected() || !this.core.live() || ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); };
    const visible = (db: RoomDb) => {
      const now = this.core.now();
      const { exposure, grant } = this.askerRoom(db, roomId, asker, now, "read-own-room", permit.grant);
      const row = store.row(db, fileId);
      if (!row || row.room_id !== roomId || row.state !== "bound" && !(row.state === "pending" && row.uploader === personKeyString(asker) && (row.expires_at ?? 0) > now)) throw new HubProtocolError("not-found");
      return { row, exposure, grant };
    };
    const before = this.core.readAtomic(db => visible(db).row, permit);
    const bytes = await store.download(before, work => this.core.readAtomic(work), check);
    check();
    return this.core.atomic((db, tx) => {
      const { row, exposure, grant } = visible(db);
      if (!this.core.keptEligible(db, exposure.owner) || !this.core.keptEligible(db, asker)) throw new HubProtocolError("revoked");
      store.assertSameFile(db, before, row);
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: asker }, action: "file.read", result: "allowed",
        reasonCode: `${row.direction}:${row.size}:${row.mime}:${row.sha256}`, ...(row.message_id ? { messageId: row.message_id } : {}),
        roomId, fleetId: exposure.fleetId??undefined, exposureId: exposure.id, ownerAtEvent: exposure.owner, grantId: grant.id, grantRevision: grant.revision });
      return { name: shownFileName(row.name), mime: row.mime, image: isInlineImage(row.mime), bytes };
    }, permit);
  }

  /** Open (or find) the asker's room for one exposure under a current grant or their own published exposure. */
  async open(ctx: HubRequestContext, exposureId: string, grantId: string | undefined): Promise<HubRoom & { exposure: HubExposure; grantProof?: HubGrantSubjectProof }> {
    const asker = await ctx.requirePerson(), me = personKeyString(asker), now = this.core.now();
    const owner = this.core.atomic((db) => readExposure(db, exposureId)?.owner);
    if (!owner || (grantId === undefined && owner !== me) || !(await this.core.eligible(personFromString(owner)))) throw new HubProtocolError("not-found");
    await ctx.current();
    if (grantId === undefined) {
      const permit = await this.core.groupExposure(exposureId, asker, this.core.groupContext(ctx));
      return this.core.atomic((db, tx) => {
        const row = readExposure(db, exposureId);
        if (!row || row.owner !== me || exposureOf(row).state !== "published") throw new HubProtocolError("not-found");
        const exposure = exposureOf(row);
        const existing = db.prepare("SELECT id FROM hub_rooms WHERE asker=? AND owner_at_creation=? AND exposure_id=? AND grant_id IS NULL AND state='active'")
          .get(me, me, exposureId) as { id: string } | undefined;
        const id = existing?.id ?? randomUUID();
        if (existing) {
          db.prepare("DELETE FROM hub_hidden_direct_chats WHERE room_id=?").run(id);
        } else {
          db.prepare("INSERT INTO hub_rooms(id,asker,exposure_id,owner_at_creation,grant_id,state,created_at) VALUES(?,?,?,?,NULL,'active',?)")
            .run(id, me, exposureId, me, this.core.now());
          this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: asker }, action: "room.opened",
            result: "completed", roomId: id, exposureId, ownerAtEvent: asker });
        }
        return { id, asker, ownerAtCreation: asker, grantId: id, state: "active" as const, exposureId, exposure };
      }, permit);
    }
    const permit = await this.core.exposureGrant(exposureId, grantId, asker, this.core.groupContext(ctx), "not-found");
    return this.core.atomic((db, tx) => {
      const e = readExposure(db, exposureId), g = readGrant(db, grantId);
      if (!e || !g) throw new HubProtocolError("not-found");
      const exposure = exposureOf(e), grant = grantOf(g);
      if (exposure.state !== "published" || !grantApplies(grant, exposure, asker, this.core.now(), permit.grant)) throw new HubProtocolError("not-found");
      // A grant issued before this version may already be valid while its old chat is still closed.
      if (grant.subject.kind === "person") reopenDirectRoom(db, grant.id, this.core.now());
      else reopenMembershipRoom(db, me, exposureId, e.owner, grantId, this.core.now());
      const found = db.prepare("SELECT * FROM hub_rooms WHERE asker=? AND exposure_id=? AND grant_id=?").get(me, exposureId, grantId) as RoomRow | undefined;
      if (found) {
        if (found.state !== "active") throw new HubProtocolError("revoked");
        db.prepare("DELETE FROM hub_hidden_direct_chats WHERE room_id=?").run(found.id);
        return { ...roomOf(found), exposure, grantProof: permit.grant };
      }
      const room: RoomRow = { id: randomUUID(), asker: me, exposure_id: exposureId, owner_at_creation: e.owner, grant_id: grantId, state: "active", created_at: now };
      db.prepare("INSERT INTO hub_rooms(id, asker, exposure_id, owner_at_creation, grant_id, state, created_at) VALUES(?,?,?,?,?,?,?)")
        .run(room.id, room.asker, room.exposure_id, room.owner_at_creation, room.grant_id, room.state, room.created_at);
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: asker }, action: "room.opened", result: "completed",
        roomId: room.id, fleetId: exposure.fleetId??undefined, exposureId, ownerAtEvent: exposure.owner, grantId, grantRevision: grant.revision });
      return { ...roomOf(room), exposure, grantProof: permit.grant };
    }, permit);
  }

  /**
   * This person's rooms, the most recently active first, as the chat's conversation list draws them (#3226 B): the
   * exposure's name and state, who it represents (the owner's display name), the grant's end, when the room last moved
   * and whether a question there still waits for its answer, and what its fleet link negotiated (`features`). A closed room (its grant revoked, its agent withdrawn) is
   * listed too, as closed: the person keeps knowing which chat it was (its history is not readable any more). `features`: what the room's fleet link
   * has negotiated (D's link.features; none until then).
   */
  async list(ctx: HubRequestContext): Promise<readonly HubRoomListItem[]> {
    return (await this.listAuthorized(ctx)).rooms;
  }
  async hideChat(ctx: HubRequestContext, roomId: string, grantId: string): Promise<void> {
    const asker = personKeyString(await ctx.requirePerson());
    await ctx.current();
    this.core.atomic(db => {
      const room = db.prepare("SELECT state, grant_id FROM hub_direct_room_access WHERE id=? AND asker=?").get(roomId, asker) as Pick<RoomRow, "state" | "grant_id"> | undefined;
      if (!room) throw new HubProtocolError("not-found");
      if (room.grant_id !== grantId) throw new HubProtocolError("conflict");
      db.prepare(`INSERT INTO hub_hidden_direct_chats(room_id, grant_id) VALUES (?,?)
        ON CONFLICT(room_id) DO UPDATE SET grant_id=excluded.grant_id`).run(roomId, grantId);
    });
  }
  /** Internal projection carries its own short-lived proof to the synchronous quota renderer. */
  async listAuthorized(ctx: HubRequestContext, listingRead?: true): Promise<{ rooms: readonly HubRoomListItem[]; hasRemovedChat: boolean; chatUse: { person: string; permit: HubOperationPermit }; grantProof: HubGrantSubjectProof }> {
    const asker = await ctx.requirePerson(), me = personKeyString(asker), context = { ...this.core.groupContext(ctx), listingRead };
    const checkpoint = listCheckpoint();
    const askerPermit = await this.core.groupAsker(asker, context);
    const proofs = new Map<string, HubOperationPermit | null>();
    const selected = new Map<string, HubRoomListItem>();
    let hasRemovedChat = false;
    const openExposures = new Set<string>();
    const pages: HubGrantSubjectProof[] = [];
    // Active rooms sort first. Project authority before folding archived duplicates, and keep
    // paging until the caller has 100 visible conversations or has exhausted the candidates.
    for (let offset = 0; selected.size < 100; offset += 100) {
      const rows = this.core.atomic(db => db.prepare(`${ROOM_VIEW_SQL} WHERE r.asker=? ORDER BY (r.state='active') DESC,
        ${directPostsAvailable(db)?"MAX(last_at,COALESCE((SELECT MAX(created_at) FROM hub_direct_posts dp WHERE dp.room_id=r.id),0))":"last_at"} DESC,r.id LIMIT 100 OFFSET ?`).all(me, offset) as RoomViewRow[]);
      for (const row of rows) if (!proofs.has(row.exposure_id)) {
        await checkpoint();
        try { proofs.set(row.exposure_id, await this.core.groupExposure(row.exposure_id, null, context)); }
        catch (e) { if (e instanceof HubProtocolError && (e.code === "denied" || e.code === "revoked")) proofs.set(row.exposure_id, null); else throw e; }
      }
      await checkpoint();
      const subject = await this.core.grantAccess(rows.filter(r => r.state === "active").map(r => r.grant_id), asker, context);
      pages.push(subject);
      this.core.atomic(db => projectGrantList(subject, projection => {
        // S-346 F7: each distinct exposure proof once per transaction (rows of one exposure share its proof; nothing
        // else writes while this synchronous transaction runs).
        const readFresh = db.prepare(`SELECT v.*, EXISTS(SELECT 1 FROM hub_hidden_direct_chats h
            WHERE h.room_id=v.id AND h.grant_id=v.grant_id) AS hidden FROM (${ROOM_VIEW_SQL}) v
            WHERE v.id=? AND v.asker=?`);
        const asserted = new Set<object>();
        for (const row of rows) {
          const proof = proofs.get(row.exposure_id);
          if (!proof) continue;
          if (!asserted.has(proof)) { proof.assertCurrent(); asserted.add(proof); }
          const fresh = readFresh.get(row.id, me) as (RoomViewRow & { hidden: number }) | undefined;
          if (!fresh || fresh.state === "closed" && openExposures.has(fresh.exposure_id)) continue;
          if (fresh.state === "active") {
            const grant = readDirectAccess(db, fresh.grant_id);
            if (grant && grantSubjectApplies(grantOf(grant), asker, projection)) openExposures.add(fresh.exposure_id);
            else fresh.state = "held";
          }
          if (fresh.hidden) { hasRemovedChat = true; continue; }
          selected.set(fresh.id, this.roomListItem(db, fresh, fresh.state === "active" ? this.featuresOf(fresh.fleet_id) : []));
          if (selected.size === 100) break;
        }
      }), { assertCurrent() { askerPermit.assertCurrent(); subject.assertCurrent(); } });
      if (rows.length < 100) break;
    }
    for (const proof of proofs.values()) proof?.assertCurrent();
    const grantProof = pages.length === 1 ? pages[0]! : {
      expiresAt: pages.reduce((at, p) => Math.min(at, p.expiresAt), Infinity),
      allows: (g: HubGrant, person: import("./types.js").PersonKey) => pages.some(p => p.allows(g, person)),
      assertCurrent() { for (const p of pages) p.assertCurrent(); },
      assertSelectionCurrent() { for (const p of pages) p.assertSelectionCurrent(); },
    };
    grantProof.assertCurrent();
    return { rooms: [...selected.values()], hasRemovedChat, chatUse: { person: me, permit: askerPermit }, grantProof };
  }

  /**
   * #3226 C (the user's choice): who asked one of the owner's agents, when, and how it went — never what was asked or
   * answered. The owner only (another person: not-found); the latest 20; the read is audited like any metadata read.
   */
  async activity(ctx: HubRequestContext, exposureId: string, record?: import("./catalog.js").HubOwnerRecord<null>): Promise<readonly { askerName: string; askedAt: number; stage: HubReceipt["stage"] }[]> {
    const person = await ctx.requirePerson(), me = personKeyString(person);
    await ctx.current();
    return this.core.atomic((db, tx) => {
      const e = readExposure(db, exposureId);
      if (!e || e.owner !== me) throw new HubProtocolError("not-found");
      const rows = db.prepare(`SELECT m.created_at, m.stage, p.display_name,${this.appOrigins?"a.app_name":"NULL"} AS app_name FROM hub_messages m LEFT JOIN hub_people p ON p.person = m.asker
        ${this.appOrigins?"LEFT JOIN hub_mcp_direct_questions a ON a.message_id=m.id":""}
        WHERE m.exposure_id=? ORDER BY m.created_at DESC LIMIT 20`).all(exposureId) as { created_at: number; stage: HubReceipt["stage"]; display_name: string | null;app_name:string|null }[];
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person }, action: "exposure.activity-read", result: "completed",
        fleetId: e.fleet_id??undefined, exposureId, ownerAtEvent: person });
      record?.(db, tx, null);
      return rows.map((r) => ({ askerName:r.app_name?`${r.display_name??""} via ${r.app_name}`:r.display_name??"", askedAt: r.created_at, stage: r.stage }));
    });
  }

  /**
   * One room as `list` draws it — its asker only, else not-found (checked here, not left to the caller: the messages
   * route asks it after its own read, but this answers alone). The messages answer carries it, fresh each poll.
   */
  async view(ctx: HubRequestContext, roomId: string, listingRead?: true): Promise<HubRoomListItem> {
    const asker = await ctx.requirePerson(), me = personKeyString(asker);
    const row = this.core.atomic((db) => db.prepare(`${ROOM_VIEW_SQL} WHERE r.id=? AND r.asker=?`).get(roomId, me) as RoomViewRow | undefined);
    if (!row) throw new HubProtocolError("not-found");
    const context = { ...this.core.groupContext(ctx), listingRead }, base = await this.core.groupExposure(row.exposure_id, asker, context);
    const permit = row.state === "active" ? await this.core.withGrant(base, [row.grant_id], asker, context) : base;
    return this.core.atomic(db => {
      const fresh = db.prepare(`${ROOM_VIEW_SQL} WHERE r.id=? AND r.asker=?`).get(roomId, me) as RoomViewRow | undefined;
      if (!fresh) throw new HubProtocolError("not-found");
      if (fresh.state === "active") {
        const grant = readDirectAccess(db, fresh.grant_id);
        if (!grant || !grantSubjectApplies(grantOf(grant), asker, permit.grant)) return this.roomListItem(db, { ...fresh, state: "held" }, []);
      }
      return this.roomListItem(db, fresh, this.featuresOf(fresh.fleet_id));
    }, permit);
  }

  /** What the room's fleet link negotiated (D's link.features, #3241): none while it has no current link. */
  private featuresOf(fleetId: string|null): readonly string[] {
    return [...this.features(fleetId)].sort();
  }

  /** Ask in a room: committed with its audit before "queued" is reported; then sent if the member is on. */
  async ask(ctx: HubRequestContext, roomId: string, idempotencyKey: string, text: string, fileIds: readonly string[] = [], replyTo?: string): Promise<HubReceipt> {
    if (fileIds.length) this.store();
    // M-4144: with files the words may be empty, as in a group room (M-3125) and the Fleet chat: an image alone is a question.
    if (typeof text !== "string" || (!text.trim() && !fileIds.length) || Buffer.byteLength(text, "utf8") > HUB_LIMITS.question || !scalarString(text)) throw new HubProtocolError("invalid");
    if (!/^[a-f0-9-]{36}$/.test(idempotencyKey)) throw new HubProtocolError("invalid");
    const { asker, permit } = await this.ownerEligible(ctx, roomId);
    const out = this.core.atomic((db, tx) => this.insertQuestion(db, tx, {
      roomId, asker, idempotencyKey, text, requestId: ctx.requestId, actor: { kind: "person", person: asker }, grantProof: permit.grant, entry: questionEntry(ctx),
      ...(replyTo === undefined ? {} : { replyTo }),
    }, fileIds,ctx.application,true), permit);
    if (out.fleet) void this.flush(out.fleet);
    this.core.deps.personal?.wake();
    return out.receipt;
  }

  /** One queue/receipt/audit path for typed asks, button clicks and authorized automatic poll results. */
  private insertQuestion(db: Database.Database, tx: HubTx, input: HubButtonQuestion, fileIds: readonly string[] = [],application?:{readonly id:string;readonly name:string},typed=false): { receipt: HubReceipt; fleet: string | null } {
    const { roomId, asker, idempotencyKey, text } = input, now = this.core.now(), me = personKeyString(asker), store = this.core.deps.attachments;
    // M-4144: words, or files (a typed ask with an image alone); a button click or a poll result never comes without words.
    if ((!text.trim() && !fileIds.length) || Buffer.byteLength(text, "utf8") > HUB_LIMITS.question || !scalarString(text) || !/^[a-f0-9-]{36}$/.test(idempotencyKey)) throw new HubProtocolError("invalid");
    // Current room/grant checks precede idempotent returns as well: an old request never restores revoked access.
    const { exposure, grant } = this.askerRoom(db, roomId, asker, now, "ask", input.grantProof);
    const dup = db.prepare("SELECT * FROM hub_messages WHERE room_id=? AND idempotency_key=?").get(roomId, idempotencyKey) as MessageRow | undefined;
    if (dup) {
      if (dup.grant_id !== grant.id || dup.grant_revision !== grant.revision) throw new HubProtocolError("conflict");
      const bound = store?.forMessage(db, dup.id, "question") ?? [];
      if (dup.content_digest !== messageContentDigest("question", text, { attachments: bound }) || bound.map(f => f.id).join() !== fileIds.join()) throw new HubProtocolError("conflict");
      // M-5924: another reply is another message, as in a group room. Once the content is gone (deleted, retention) a named
      // reply can't be checked against it, and the target isn't checked here: refused, never answered with an unproven one.
      const kept = this.core.deps.content.get(dup.question_ref);
      if (kept ? kept.replyTo !== input.replyTo : input.replyTo !== undefined) throw new HubProtocolError("conflict");
      return { receipt: receiptOf(dup), fleet: null };
    }
    if (input.replyTo !== undefined && !directReplyTarget(db, roomId, input.replyTo)) throw new HubProtocolError("not-found");
    // M-4217: a typed question (the page's or an AI app's) waits behind the person's own open ones: at most 3 per shared
    // agent. A button click or a poll result answers the agent's own question, so it is never held. A retry of an
    // accepted question returned above, so it is never refused here.
    // Prism #4909: from the person's rooms with this agent (hub_rooms(asker,exposure_id,…)), then their messages by room
    // (hub_messages(room_id,…)): never a scan of all direct history inside the write.
    if (typed && (db.prepare(`SELECT COUNT(*) AS n FROM hub_rooms r JOIN hub_messages m ON m.room_id=r.id
      WHERE r.asker=? AND r.exposure_id=? AND m.answer_id IS NULL AND m.stage IN ('queued','delivered','consumed') AND m.expires_at>?`)
      .get(me, exposure.id, now) as { n: number }).n >= OPEN_QUESTIONS_PER_AGENT) throw new HubOpenQuestionsLimit();
    const files = fileIds.length ? (this.requireFiles(exposure.fleetId), store!.pending(db, roomId, me, fileIds)) : [];
    const digest = messageContentDigest("question", text, { attachments: files });
    const sequence = nextDirectSequence(db,roomId);
    const id = randomUUID(), ref = this.core.deps.content.put(tx, { question: text, ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }) });
    if(application){if(!this.core.deps.content.bindMessage)throw new HubProtocolError("unavailable");this.core.deps.content.bindMessage(tx,ref,id);}
    if (files.length) { this.requireFiles(exposure.fleetId);store!.bindQuestion(db, files, id, exposure.fleetId); }
    runHubSql(db, `INSERT INTO hub_messages(id, room_id, idempotency_key, sequence, fleet_id, exposure_id, exposure_revision, grant_id, grant_revision, asker, owner,
      content_digest, question_ref, stage, stage_at, created_at, expires_at, entry) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?,?,?)`,
      id, roomId, idempotencyKey, sequence, exposure.fleetId, exposure.id, exposure.revision, grant.id, grant.revision, me, personKeyString(exposure.owner), digest, ref, now, now, now + QUESTION_LIFETIME_MS, input.entry ?? null);
    if(application)db.prepare("INSERT INTO hub_mcp_direct_questions VALUES(?,?,?)").run(id,application.id,application.name);
    this.core.audit(tx, { requestId: input.requestId, actor: input.actor, action: "question.accepted", result: "allowed",
      messageId: id, roomId, fleetId: exposure.fleetId??undefined, exposureId: exposure.id, ownerAtEvent: exposure.owner, grantId: grant.id, grantRevision: grant.revision,...(application?{}:{contentRef:ref}) });
    if(exposure.kind==="personal"){
      const port=this.core.deps.personal;if(!port)throw new HubProtocolError("unavailable");port.enqueue(db,exposure,{direct:id});
    }
    return { receipt: { messageId: id, contentDigest: digest, stage: "queued", sequence: 0, at: now }, fleet: exposure.fleetId };
  }

  /** The personal executor reuses this room's fresh grant and people checks, without a Fleet release lease. */
  personalQuestions(changed:(messageId:string)=>void=()=>{}):PersonalQuestionAdapter {
    return {
      prepare:async job=>{
        const msg=this.core.atomic(db=>readMessage(db,job.direct_message_id!));
        if(!msg||msg.id!==job.id||msg.fleet_id!==null)throw new HubProtocolError("not-found");
        if(!await this.policy.peopleEligible(msg))throw new HubProtocolError("revoked");
        const permit=await this.core.exposureGrant(msg.exposure_id,msg.grant_id,personFromString(msg.asker),{requestId:job.id,current:()=>this.core.live()});
        return this.core.atomic(db=>{
          const current=readMessage(db,msg.id);if(!current)throw new HubProtocolError("not-found");
          const facts=messageFacts(db,current,this.core.now(),permit);if(!facts.ok)throw new HubProtocolError(facts.reason);
          if(facts.exposure.kind!=="personal"||facts.exposure.personalAgentId!==job.personal_agent_id)throw new HubProtocolError("revoked");
          const prompt=this.core.deps.content.get(current.question_ref)?.question;if(!prompt)throw new HubProtocolError("expired");
          return {prompt,permit};
        },permit);
      },
      settle:(db,tx,job,outcome)=>{
        const msg=readMessage(db,job.direct_message_id!);if(!msg||msg.id!==job.id||msg.fleet_id!==null)throw new HubProtocolError("not-found");
        if("text" in outcome&&TERMINAL.has(msg.stage))throw new HubProtocolError("revoked");
        if(msg.answer_id||TERMINAL.has(msg.stage))return;
        const now=this.core.now(),success="text" in outcome;
        const ref=success?this.core.deps.content.put(tx,{answer:outcome.text}):null;
        db.prepare("UPDATE hub_messages SET stage=?,stage_at=?,reason_code=?,answer_id=?,answer_digest=?,answer_ref=?,answered_at=CASE WHEN ? THEN COALESCE(answered_at,?) ELSE answered_at END WHERE id=?")
          .run(success?"answered":"failed",now,success?null:outcome.reason,success?job.id:null,success?messageContentDigest("answer",outcome.text):null,ref,success?1:0,now,msg.id);
        this.core.audit(tx,{requestId:job.id,actor:{kind:"person",person:personFromString(job.owner)},action:"personal.answer",result:success?"completed":"held",
          ...(ref?{contentRef:ref}:{}),messageId:msg.id,roomId:msg.room_id,exposureId:msg.exposure_id,ownerAtEvent:personFromString(job.owner),...(success?{}:{reasonCode:outcome.reason})});
      },
      changed:job=>changed(job.direct_message_id!),
    };
  }

  private ownedRows(db: RoomDb, owner: string, before: { at: number; id: string } | null, target?: string): OwnedRow[] {
    return db.prepare(`WITH owned AS (SELECT m.id, COALESCE(m.answered_at,m.stage_at) at, e.display_name agent,
        p.display_name recipient, 'answer' kind, m.room_id roomId, m.asker asker
      FROM hub_messages m LEFT JOIN hub_exposures e ON e.id=m.exposure_id LEFT JOIN hub_people p ON p.person=m.asker
      WHERE (m.owner=@owner OR m.exposure_id IN (SELECT id FROM hub_exposures WHERE owner=@owner)) AND m.answer_ref IS NOT NULL AND m.answer_deleted_at IS NULL AND m.deleted_answer=0
      UNION ALL
      SELECT d.id,d.created_at,e.display_name,p.display_name,'post',d.room_id,r.asker
      FROM hub_direct_posts d JOIN hub_rooms r ON r.id=d.room_id
      LEFT JOIN hub_exposures e ON e.id=d.exposure_id LEFT JOIN hub_people p ON p.person=r.asker
      WHERE (d.owner=@owner OR d.exposure_id IN (SELECT id FROM hub_exposures WHERE owner=@owner)) AND d.deleted_at IS NULL
      UNION ALL
      SELECT p.id,p.created_at,p.author_name,NULL,
        CASE WHEN p.answer_to IS NULL THEN 'room-post' ELSE 'room-answer' END,p.room_id,NULL
      FROM hub_room_posts p
      WHERE (p.author_subject=@owner OR p.author_id IN (SELECT id FROM hub_exposures WHERE owner=@owner))
        AND p.author_kind='agent' AND p.deleted_at IS NULL AND (p.stage IS NULL OR p.stage='answered')
        AND EXISTS(SELECT 1 FROM hub_audit_content a WHERE a.ref=p.content_ref)
      ) SELECT * FROM owned WHERE (@target IS NULL OR id=@target)
        AND (@at IS NULL OR at<@at OR (at=@at AND id<@id)) ORDER BY at DESC,id DESC LIMIT 51`)
      .all({ owner, at: before?.at ?? null, id: before?.id ?? null, target: target ?? null }) as OwnedRow[];
  }

  /** Deletion authority selects rows. Normal conversation reads alone can enrich a row. */
  async ownedMessages(ctx: HubRequestContext, before: { at: number; id: string } | null, groupPreview?: ReadGroupPreview, target?: string) {
    if (ctx.application) throw new HubProtocolError("denied");
    const person = await ctx.requirePerson(), me = personKeyString(person);
    const session = { assertCurrent() { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); } };
    const candidates = this.core.atomic(db => this.ownedRows(db, me, before, target).slice(0, 50), session);
    const direct = new Map<string, Awaited<ReturnType<HubRoomsService["ownerEligible"]>>>();
    for (const roomId of new Set(candidates.filter(row => row.asker === me).map(row => row.roomId))) {
      try { direct.set(roomId, await this.ownerEligible(ctx, roomId)); }
      catch (error) { if (!(error instanceof HubProtocolError)) throw error; }
      session.assertCurrent();
    }
    return this.core.atomic(db => {
      const selected = this.ownedRows(db, me, before, target);
      const messages = selected.slice(0, 50).map(({ roomId, asker, ...row }) => {
        let context: OwnerMessagePreview = { preview: { kind: "unavailable" } };
        if (row.kind.startsWith("room-") && groupPreview) context = groupPreview(db, me, roomId, row.id);
        else {
          const access = asker === me ? direct.get(roomId) : undefined;
          if (access) context = this.directOwnerPreview(db, roomId, row, access);
        }
        // Stable within this Hub and viewer, without exposing the room identifier.
        const conversationKey = createHmac("sha256", this.ownerConversationKey).update(JSON.stringify([me, roomId])).digest("base64url");
        return { ...row, conversationKey, ...context };
      });
      const last = messages.at(-1);
      return { messages, ...(selected.length > 50 && last ? { next: { at: last.at, id: last.id } } : {}) };
    }, session);
  }

  private directOwnerPreview(db: RoomDb, roomId: string, row: Pick<OwnedRow, "id" | "kind">, access: Awaited<ReturnType<HubRoomsService["ownerEligible"]>>): OwnerMessagePreview {
    const unavailable: OwnerMessagePreview = { preview: { kind: "unavailable" } };
    try {
      access.permit.assertCurrent();
      const { room, exposure, grant } = this.askerRoom(db, roomId, access.asker, this.core.now(), "read-own-room", access.permit.grant);
      if (room.grant_id !== access.room.grant_id || room.exposure_id !== access.room.exposure_id
        || personKeyString(exposure.owner) !== access.ownerId || personKeyString(grant.owner) !== access.ownerId) return unavailable;
      const status = db.prepare("SELECT status FROM hub_people WHERE person=?").pluck().get(access.ownerId);
      if (status !== undefined && status !== "active") return unavailable;
    } catch (error) {
      if (error instanceof HubProtocolError) return unavailable;
      throw error;
    }

    let ref: string | null, questionAt: number | undefined;
    if (row.kind === "post") {
      const post = db.prepare("SELECT content_ref FROM hub_direct_posts WHERE id=? AND room_id=? AND deleted_at IS NULL")
        .get(row.id, roomId) as { content_ref: string } | undefined;
      if (!post) return unavailable;
      ref = post.content_ref;
    } else {
      const message = readMessage(db, row.id);
      if (!message || message.room_id !== roomId || message.answer_deleted_at != null || message.deleted_answer) return unavailable;
      ref = message.answer_ref;
      // A derived result erased with its question is absent from the normal projection.
      if (message.deleted_at != null && message.reason_code === "author-deleted-derived") return unavailable;
      questionAt = message.created_at;
    }
    const text = ref ? this.core.deps.content.get(ref)?.answer : undefined;
    const hasFiles = text !== undefined && !text.trim() && !!this.core.deps.attachments?.forMessage(db, row.id, "answer").length;
    const preview = ownerPreview(text, hasFiles);
    return { preview, ...(preview.kind !== "text" && questionAt !== undefined ? { questionAt } : {}) };
  }

  async deleteOwnedMessage(ctx: HubRequestContext, id: string) {
    if (ctx.application) throw new HubProtocolError("denied");
    const person = await ctx.requirePerson(), me = personKeyString(person);
    return this.core.atomic((db, tx) => {
      const message = readMessage(db, id);
      const post = message ? undefined : db.prepare("SELECT * FROM hub_direct_posts WHERE id=?").get(id) as DirectPostRow | undefined;
      const row = message ?? post;
      if (!row || !(row.owner === me || readExposure(db, row.exposure_id)?.owner === me) || message && !message.answer_ref)
        throw new HubProtocolError("not-found");
      const room = db.prepare("SELECT asker FROM hub_rooms WHERE id=?").get(row.room_id) as { asker: string } | undefined;
      if (!room) throw new HubProtocolError("not-found");
      const target = { roomId: row.room_id, asker: room.asker, messageId: post ? id : id + ":answer", related: undefined as string | undefined };
      if (post?.deleted_at != null || message && (message.answer_deleted_at != null || message.deleted_answer === 1)) return target;
      const content = this.core.deps.content;
      if (!content.removeContent || !content.removeMessage) throw new HubProtocolError("unavailable");
      const now = this.core.now();
      if (post) {
        db.prepare("UPDATE hub_direct_posts SET deleted_at=? WHERE id=?").run(now, id);
        content.removeMessage(tx, id, [post.content_ref]);
      } else if (message?.answer_ref) {
        const { ballot, related } = this.eraseDirectButtons(db, tx, message, now);
        const oldBallots = db.prepare("SELECT content_ref FROM hub_audit WHERE message_id=? AND action='poll.voted' AND content_ref IS NOT NULL")
          .all(id) as {content_ref: string}[];
        db.prepare("UPDATE hub_messages SET answer_deleted_at=? WHERE id=?").run(now, id);
        content.removeContent(tx, [message.answer_ref, ...oldBallots.map(v => v.content_ref), ...(ballot ? [ballot] : [])]);
        target.related = related;
      }
      this.core.deps.attachments?.removeMessage(db, row.room_id, id, "answer");
      dropDirectPins(db, row.room_id, [target.messageId]);   // M-4395: the owner deleted the answer or post
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person },
        action: "answer.deleted", result: "completed", reasonCode: "owner", roomId: row.room_id, messageId: id, exposureId: row.exposure_id });
      return target;
    }, { assertCurrent() { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); } });
  }

  private eraseDirectButtons(db: import("better-sqlite3").Database, tx: HubTx, message: MessageRow, now: number) {
    const buttons = db.prepare("SELECT id,ballot_ref,result_key FROM hub_answer_buttons WHERE message_id=?").get(message.id) as
      { id: string; ballot_ref: string | null; result_key: string } | undefined;
    if (!buttons) return {};
    db.prepare("DELETE FROM hub_button_operations WHERE set_id=?").run(buttons.id);
    db.prepare("DELETE FROM hub_answer_buttons WHERE id=?").run(buttons.id);
    const result = db.prepare("SELECT * FROM hub_messages WHERE room_id=? AND idempotency_key=?")
      .get(message.room_id, buttons.result_key) as MessageRow | undefined;
    if (!result || result.id === message.id || result.asker !== message.asker) return { ballot: buttons.ballot_ref };
    db.prepare(`UPDATE hub_messages SET deleted_at=?, stage='cancelled', stage_at=?,
      reason_code='author-deleted-derived' WHERE id=?`).run(now, now, result.id);
    this.core.deps.content.removeMessage!(tx, result.id, [result.question_ref, ...(result.answer_ref ? [result.answer_ref] : [])]);
    this.core.deps.attachments?.removeMessage(db, message.room_id, result.id);
    return { ballot: buttons.ballot_ref, related: result.id };
  }

  /**
   * M-4395: the asker's own pins in their one-to-one chat — references, newest first (the route shows each as the room
   * does, through readStreamMessage's fences). The asker's own view of the room first: anyone else gets not-found.
   */
  async directPins(ctx: HubRequestContext, roomId: string): Promise<Array<{ messageId: string; pinnedAt: number }>> {
    if (ctx.application) throw new HubProtocolError("denied");
    const me = personKeyString(await ctx.requirePerson());
    await this.view(ctx, roomId, true);
    return this.core.atomic((db) => directPinRows(db, roomId, me));
  }
  /**
   * M-4395: pin (on) or unpin a message of the asker's one-to-one chat, for the asker only. The route found it among what
   * the room shows the asker (readStreamMessage); #5153 review: the target is checked again here, inside the write, so a
   * delete that finished meanwhile (and cleaned up its pins) is never pinned after it. At most ROOM_PINS_MAX live pins per
   * person per room (409 pins-full): a pin whose target is gone (deleted, or its content past retention) holds no slot and
   * is cleared when the cap is reached.
   */
  async setDirectPin(ctx: HubRequestContext, roomId: string, messageId: string, on: boolean): Promise<void> {
    if (ctx.application) throw new HubProtocolError("denied");
    if (typeof messageId !== "string" || !DIRECT_PIN_ID.test(messageId)) throw new HubProtocolError("invalid");
    const me = personKeyString(await ctx.requirePerson());
    await this.view(ctx, roomId);
    this.core.atomic((db) => {
      if (!directPinsAvailable(db)) throw new HubProtocolError("unavailable");
      if (!on) { db.prepare("DELETE FROM hub_direct_room_pins WHERE room_id=? AND person=? AND message_id=?").run(roomId, me, messageId); return; }
      const content = this.core.deps.content;
      if (!directPinLive(db, content, roomId, messageId)) throw new HubProtocolError("not-found");
      if (db.prepare("SELECT 1 FROM hub_direct_room_pins WHERE room_id=? AND person=? AND message_id=?").get(roomId, me, messageId)) return;
      const held = directPinRows(db, roomId, me);
      if (held.length >= ROOM_PINS_MAX) {
        const gone = held.filter((p) => !directPinLive(db, content, roomId, p.messageId)).map((p) => p.messageId);
        if (gone.length) db.prepare(`DELETE FROM hub_direct_room_pins WHERE room_id=? AND person=? AND message_id IN (${gone.map(() => "?").join(",")})`).run(roomId, me, ...gone);
        if (held.length - gone.length >= ROOM_PINS_MAX) throw new HubRoomRefusal(409, "pins-full");
      }
      db.prepare("INSERT INTO hub_direct_room_pins(room_id,person,message_id,pinned_at) VALUES(?,?,?,?)").run(roomId, me, messageId, this.core.now());
    }, { assertCurrent() { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); } });
  }

  async deleteOwnQuestion(ctx: HubRequestContext, roomId: string, messageId: string): Promise<{ ok: true; related?: string; clearedAnswer: boolean }> {
    if (ctx.application) throw new HubProtocolError("denied");
    const asker = await ctx.requirePerson(), me = personKeyString(asker);
    return this.core.atomic((db, tx) => {
      const msg = readMessage(db, messageId);
      if (!msg || msg.room_id !== roomId || msg.asker !== me) throw new HubProtocolError("not-found");
      const content = this.core.deps.content;
      if (msg.deleted_at != null && (msg.deleted_answer === 1 || msg.answer_ref === null)) {
        return { ok: true, clearedAnswer: msg.deleted_answer === 1 };
      }
      if (!content.removeMessage) throw new HubProtocolError("unavailable");
      const now = this.core.now();
      const clearedAnswer = msg.answer_ref !== null && msg.answer_deleted_at == null;
      db.prepare("UPDATE hub_messages SET deleted_at=COALESCE(deleted_at,?),deleted_answer=? WHERE id=?").run(now, Number(clearedAnswer), messageId);
      db.prepare(`UPDATE hub_messages SET stage='cancelled',reason_code='author-deleted',stage_at=?
        WHERE id=? AND stage IN ('queued','delivered')
          AND NOT EXISTS (SELECT 1 FROM hub_leases WHERE message_id=hub_messages.id AND phase='begin')
          AND NOT EXISTS (SELECT 1 FROM hub_personal_jobs WHERE direct_message_id=hub_messages.id AND state='working')`).run(now, messageId);
      const { ballot, related } = this.eraseDirectButtons(db, tx, msg, now);
      const refs = [msg.question_ref, msg.answer_ref, ballot].filter((ref): ref is string => !!ref);
      content.removeMessage(tx, messageId, refs);
      this.core.deps.attachments?.removeMessage(db, roomId, messageId);
      dropDirectPins(db, roomId, [messageId, `${messageId}:answer`]);   // M-4395: the question took its answer with it
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: asker },
        action: "question.deleted", result: "completed", reasonCode: "author", roomId, messageId });
      return { ok: true, clearedAnswer, ...(related ? { related } : {}) };
    }, { assertCurrent() { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); } });
  }

  /**
   * M-4399: the asker withdraws their own open question (including when delivery is uncertain). Unlike delete,
   * the question stays; it ends cancelled with `author-withdrawn` even while the agent works on it, so a late answer is
   * refused (messageFacts: terminal) and a late member receipt cannot revive it. Anything else (answered, failed,
   * cancelled, deleted): `{ ok: false }`, which the route sends as 409 not-open. Only the asker; apps are refused.
   * Audited question.withdrawn.
   */
  async withdrawOwnQuestion(ctx: HubRequestContext, roomId: string, messageId: string): Promise<{ ok: boolean }> {
    if (ctx.application) throw new HubProtocolError("denied");
    const asker = await ctx.requirePerson(), me = personKeyString(asker);
    const done = this.core.atomic((db, tx) => {
      const msg = readMessage(db, messageId);
      if (!msg || msg.room_id !== roomId || msg.asker !== me) throw new HubProtocolError("not-found");
      if (msg.deleted_at != null || msg.answer_id || !["queued", "delivered", "consumed", "uncertain"].includes(msg.stage)) return { ok: false, fleetId: null };
      const now = this.core.now();
      db.prepare("UPDATE hub_messages SET stage='cancelled',reason_code='author-withdrawn',stage_at=? WHERE id=?").run(now, messageId);
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: asker },
        action: "question.withdrawn", result: "completed", reasonCode: "author", roomId, messageId });
      // M-4399 PR2: a question already sent to its Fleet may be in its agent's hands: that Fleet is told after commit.
      return { ok: true, fleetId: msg.fleet_id && (msg.sent_epoch > 0 || msg.stage !== "queued") ? msg.fleet_id : null };
    }, { assertCurrent() { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); } });
    if (done.fleetId) void this.withdrawnNotice(done.fleetId, roomId, messageId);   // Prism #5158: after commit, never awaited
    return { ok: done.ok };
  }
  /** M-4399 PR2: the notice to the Fleet holding a withdrawn 1:1 question (its current link, question-withdraw-v1 only). */
  private async withdrawnNotice(fleetId: string, roomId: string, messageId: string): Promise<void> {
    const link = this.links.get(fleetId), transport = this.core.deps.transport();
    if (!transport || !link?.current() || !link.features.has(HUB_QUESTION_WITHDRAW_CAPABILITY)) return;
    await withinNotice(transport.send(fleetId, { v: 1, type: "question.withdraw", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: { roomId, messageId } }));
  }

  /** The room's entries after `after`, for its asker only — both people and the grant re-checked; paced per session. */
  async read(ctx: HubRequestContext, roomId: string, after: number, sessionKey: string): Promise<readonly HubRoomEntryView[]> {
    return (await this.readPage(ctx, roomId, after, sessionKey)).entries;
  }

  /**
   * M-3955: one message of the room, for its asker's live event stream. A stream's projection is not a poll: the Hub sends
   * it when the room changed, one at a time per stream, so it is not charged to the session's polling allowance (a burst
   * of sends used that up and closed the stream). Every other fence is readPage's: both people and the grant re-checked,
   * the same single-row selection, nothing retained.
   */
  async readStreamMessage(ctx: HubRequestContext, roomId: string, messageId: string): Promise<{ entries: readonly HubRoomEntryView[]; room: HubRoomListItem; grantProof?: HubGrantSubjectProof; more?: boolean }> {
    this.core.check();
    return this.readCurrent(ctx, roomId, 0, { before: null, limit: 100, messageId }, true);
  }

  /**
   * #5153 review: the messages a person pinned in their one-to-one chat, in one read — readStreamMessage's fences (both
   * people and the grant re-checked, nothing retained, not charged to the polling allowance) once for the whole set.
   */
  async readPinned(ctx: HubRequestContext, roomId: string, viewIds: readonly string[]): Promise<{ entries: readonly HubRoomEntryView[]; room: HubRoomListItem }> {
    this.core.check();
    return this.readCurrent(ctx, roomId, 0, { before: null, limit: 100, messageIds: viewIds }, true);
  }

  /** Keep the HTTP room projection under the same physical-work and disclosure fences as its history. */
  async preparePreviewShare(ctx: HubRequestContext, roomId: string, answerId: string, page: PreviewPage) {
    const id = validated(uuid, answerId.endsWith(":answer") ? answerId.slice(0, -7) : undefined);
    const { asker, permit } = await this.ownerEligible(ctx, roomId);
    return (db: RoomDb) => {
      permit.assertCurrent();
      const { grant, exposure } = this.askerRoom(db, roomId, asker, this.core.now(), "read-own-room", permit.grant);
      const row = readMessage(db, id);
      if (exposure.state !== "published" || !row?.answer_ref || row.room_id !== roomId ||
          row.asker !== personKeyString(asker) || db.prepare("SELECT 1 FROM hub_mcp_direct_questions WHERE message_id=?").get(id) || row.deleted_at != null || row.answer_deleted_at != null || row.deleted_answer)
        throw new HubProtocolError("not-found");
      if ([row.question_ref, row.answer_ref].some(ref => !this.core.deps.content.get(ref))) throw new HubProtocolError("not-found");
      const result = previewSharePage(db, this.core.deps, roomId, id, row.answer_ref, "answer", page);
      // The link ends with the grant at the latest. Whether the grant still holds is asked on every open.
      return { html: result.html, title: result.title || exposure.displayName, place: exposure.displayName, exposure: exposure.id, question: id, answer: id, until: grant.expiresAt };
    };
  }

  /** #5914: throws unless the asker can still open this answer. An agent that is only paused doesn't matter: it is still read. */
  async previewShareOpen(ctx: HubRequestContext, roomId: string, answerId: string) {
    const id = validated(uuid, answerId.endsWith(":answer") ? answerId.slice(0, -7) : undefined);
    // An outage while the agent's owner is looked up throws "unavailable"; ownerEligible alone would say "revoked".
    const owner = this.core.readAtomic(db => {
      const room = readHubSqlRow(db, "SELECT * FROM hub_direct_room_access WHERE id=?", roomId) as RoomRow | undefined;
      return room && readExposure(db, room.exposure_id)?.owner;
    });
    if (!owner || !await this.core.eligibleOrUnavailable(personFromString(owner))) throw new HubProtocolError("revoked");
    // As a list's read: an anonymous reader's open leaves no "allowed" audit row behind.
    const { asker, permit } = await this.ownerEligible(ctx, roomId, true);
    return (db: RoomDb) => {
      permit.assertCurrent();
      this.askerRoom(db, roomId, asker, this.core.now(), "read-own-room", permit.grant);
      const row = readMessage(db, id);
      if (!row?.answer_ref || row.room_id !== roomId || row.asker !== personKeyString(asker)
          || row.deleted_at != null || row.answer_deleted_at != null || row.deleted_answer) throw new HubProtocolError("not-found");
    };
  }

  async readPage(ctx: HubRequestContext, roomId: string, after: number, sessionKey: string, page?: RoomPageSelection, listingRead?: true, browser?: BrowserHistory): Promise<{ entries: readonly HubRoomEntryView[]; room: HubRoomListItem; grantProof?: HubGrantSubjectProof; more?: boolean }> {
    if (!Number.isSafeInteger(after) || after < 0) throw new HubProtocolError("invalid");
    this.core.check();
    const finish = this.polls.enter(sessionKey);
    try { return await this.readCurrent(ctx, roomId, after, page, listingRead, browser); }
    finally { finish(); }
  }

  /** Only bind active person grants on current Fleet publications. Other rooms
   * (including rooms created after open) retain the ordinary per-event lookup. */
  streamBindings(person: string, sessionDeadline: number): DirectStreamBinding[] {
    return this.core.readAtomic(db => {
      const rows = db.prepare(`SELECT r.*, e.owner, e.fleet_id, g.expires_at, p.last_checked_at
        FROM hub_rooms r JOIN hub_exposures e ON e.id=r.exposure_id AND e.owner=r.owner_at_creation
        JOIN hub_grants g ON g.id=r.grant_id AND g.exposure_id=e.id AND g.owner=e.owner
        JOIN hub_people p ON p.person=e.owner AND p.status='active'
        WHERE r.asker=? AND r.state='active' AND g.subject_kind='person' AND g.subject=r.asker
          AND g.state='active' AND g.starts_at<=? AND e.source_kind='fleet'
          AND e.revision=g.exposure_revision AND ${exposurePublishedSql("e")}
        LIMIT 64`).all(person, this.core.now()) as (RoomRow & {
          owner: string; fleet_id: string; expires_at: number; last_checked_at: number;
        })[];
      if (!rows.length) return [];
      const state = this.core.deps.store.read();
      const bindings: DirectStreamBinding[] = [];
      for (const row of rows) {
        const fleet = state.fleets.find(f => f.id === row.fleet_id);
        const deadline = Math.min(sessionDeadline, row.expires_at, row.last_checked_at + HUB_ELIGIBILITY_STALE_MS);
        if (fleet?.status !== "active" || personKeyString(fleet.owner) !== row.owner ||
          !Number.isSafeInteger(deadline) || deadline <= this.core.now()) continue;
        bindings.push({ room: row, ownerId: row.owner, fleetId: fleet.id, deadline,
          generation: fleet.generation, version: state.revocationVersion });
      }
      return bindings;
    });
  }

  /** The enrolled proof replaces repeated session/eligibility lookups only.
   * Obtain a fresh role/resource decision (and denial audit) for every event.
   * Keep projection synchronous from the last policy await through delivery. */
  async streamDirect(ctx: HubRequestContext, binding: DirectStreamBinding, current: () => boolean,
    messageId: string | undefined, deliver: (room: HubRoomListItem, entries: HubRoomEntryView[], check: () => void) => void) {
    const { room, ownerId } = binding, asker = personFromString(room.asker);
    const groups = this.core.deps.groups;
    const valid = () => {
      if (!current() || this.core.deps.groups !== groups) return false;
      const head = this.core.deps.store.fleetHead(binding.fleetId);
      return head?.status === "active" && head.generation === binding.generation &&
        head.revocationVersion === binding.version && this.core.now() < binding.deadline;
    };
    if (!valid()) throw new HubProtocolError("revoked");
    const policy = groups && await this.core.groupExposure(room.exposure_id, asker,
      { requestId: ctx.requestId, current: valid, listingRead: true });
    const assertCurrent = () => {
      policy?.assertCurrent();
      if (!valid()) throw new HubProtocolError("revoked");
    };
    const permit = { assertCurrent };
    if (messageId !== undefined) {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?::answer)?$/.test(messageId)) throw new HubProtocolError("invalid");
      const page = this.readSnapshot(ctx, room.id, 0, { before: null, limit: 100, messageId },
        { asker, room, ownerId, permit });
      deliver(page.room, page.entries, assertCurrent);
    } else {
      const view = this.core.readAtomic(db => {
        this.askerRoom(db, room.id, asker, this.core.now(), "read-own-room");
        const row = db.prepare(`${ROOM_VIEW_SQL} WHERE r.id=? AND r.asker=?`).get(room.id, room.asker) as RoomViewRow | undefined;
        if (!row || row.grant_id !== room.grant_id || row.exposure_id !== room.exposure_id) throw new HubProtocolError("revoked");
        return this.roomListItem(db, row, this.featuresOf(row.fleet_id));
      }, permit);
      deliver(view, [], assertCurrent);
    }
  }

  private async readCurrent(ctx: HubRequestContext, roomId: string, after: number, page?: RoomPageSelection, listingRead?: true, browser?: BrowserHistory): Promise<{ entries: readonly HubRoomEntryView[]; room: HubRoomListItem; grantProof?: HubGrantSubjectProof; more?: boolean }> {
    if (page && (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > 100)) throw new HubProtocolError("invalid");
    if (page?.messageId !== undefined && (typeof page.messageId !== "string" || page.before !== null || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?::answer)?$/.test(page.messageId))) throw new HubProtocolError("invalid");
    // #5153 review: a set of messages at once (a person's pins: at most ROOM_PINS_MAX), under the same single authorization.
    if (page?.messageIds !== undefined && (!Array.isArray(page.messageIds) || page.messageIds.length < 1 || page.messageIds.length > ROOM_PINS_MAX
      || page.before !== null || page.messageId !== undefined || !page.messageIds.every((id) => typeof id === "string" && DIRECT_PIN_ID.test(id)))) throw new HubProtocolError("invalid");
    const access = await this.ownerEligible(ctx, roomId, listingRead, browser);
    return this.readSnapshot(ctx, roomId, after, page, access, browser);
  }

  private readSnapshot(ctx: HubRequestContext, roomId: string, after: number, page: RoomPageSelection | undefined,
    { asker, room, ownerId, permit }: DirectReadAccess, browser?: BrowserHistory) {
    return this.core.readAtomic(db => {
      const fresh = db.prepare(`${ROOM_VIEW_SQL} WHERE r.id=? AND r.asker=?`).get(roomId, personKeyString(asker)) as RoomViewRow | undefined;
      if (!fresh || fresh.exposure_id !== room.exposure_id || fresh.grant_id !== room.grant_id
        || readExposure(db, fresh.exposure_id)?.owner !== ownerId) throw new HubProtocolError("revoked");
      this.askerRoom(db, roomId, asker, this.core.now(), "read-own-room", permit.grant);
      const view = this.roomListItem(db, fresh, this.featuresOf(fresh.fleet_id));
      let ownRows:DirectPostRow[]=[];
      let reopens: { id: string; sequence: number; at: number }[] = [];
      let selectedCount=0;
      const rows = (() => {
        const own=directPostsAvailable(db);
        const posts=own?"SELECT id,sequence,0 AS own FROM hub_messages WHERE room_id=@room UNION ALL SELECT id,sequence,1 AS own FROM hub_direct_posts WHERE room_id=@room":"SELECT id,sequence,0 AS own FROM hub_messages WHERE room_id=@room";
        const timeline = posts + " UNION ALL SELECT id,sequence,2 AS own FROM hub_direct_reopens WHERE room_id=@room";
        let before=Number.MAX_SAFE_INTEGER;
        if(page?.before){
          const id=page.before.replace(/:answer$/, ""), target=db.prepare(`SELECT * FROM (${timeline}) WHERE id=@id`).get({room:roomId,id}) as {sequence:number;own:number}|undefined;
          if(!target)throw new HubProtocolError("not-found");
          if(page.before.endsWith(":answer")&&(target.own||!db.prepare("SELECT 1 FROM hub_messages WHERE id=? AND answer_id IS NOT NULL").get(id)))throw new HubProtocolError("not-found");
          before=target.sequence;
        }
        const picked = page?.messageIds !== undefined ? [...new Set(page.messageIds.map((id) => id.replace(/:answer$/, "")))] : null;
        const selections=(picked
          ? db.prepare(`SELECT * FROM (${timeline}) WHERE id IN (${picked.map((_, i) => `@p${i}`).join(",")})`).all(Object.fromEntries([["room", roomId], ...picked.map((id, i) => [`p${i}`, id])]))
          : page?.messageId !== undefined
          ? db.prepare(`SELECT * FROM (${timeline}) WHERE id=@id`).all({room:roomId,id:page.messageId.replace(/:answer$/, "")})
          : db.prepare(`SELECT * FROM (${timeline}) WHERE sequence ${page?(page.before?.endsWith(":answer")?"<=":"<"):">"} @bound ORDER BY sequence ${page?"DESC":"ASC"} LIMIT @limit`).all({room:roomId,bound:page?before:after,limit:page?page.limit+1:100})) as {id:string;own:number}[];
        selectedCount=selections.length;if(page)selections.splice(page.limit);
        reopens=selections.filter(r=>r.own===2).map(r=>db.prepare("SELECT id,sequence,at FROM hub_direct_reopens WHERE id=?").get(r.id) as typeof reopens[number]);
        ownRows=selections.filter(r=>r.own===1).map(r=>db.prepare("SELECT * FROM hub_direct_posts WHERE id=?").get(r.id) as DirectPostRow);
        return selections.filter(r=>!r.own).map(r=>db.prepare("SELECT * FROM hub_messages WHERE id=?").get(r.id) as MessageRow).sort((a,b)=>a.sequence-b.sequence);
      })();
      const more = !!page && selectedCount > page.limit;
      const store = this.core.deps.attachments;
      const files = store ? new Map(rows.map(m => [m.id, { question: store.forMessage(db, m.id, "question"), answer: store.forMessage(db, m.id, "answer") }])) : null;
      const views = new Map(rows.map(m => [m.id, this.buttons.view(db, m.id)]));
      // The exact agent prompt stays in durable delivery, not in the asker's prose. Use the server-owned result
      // binding (including pre-existing rows), never a text prefix a person could also type. Bound the projection
      // query to this authorized page; no schema or delivery/digest change is needed.
      const pollResults = rows.length ? new Set((db.prepare(`SELECT result_message_id FROM hub_answer_buttons
        WHERE room_id=? AND result_message_id IN (${rows.map(() => "?").join(",")})`).all(roomId, ...rows.map(m => m.id)) as { result_message_id: string }[])
        .map(row => row.result_message_id)) : new Set<string>();
      const appOrigins=this.appOrigins&&rows.length?new Map((db.prepare(`SELECT message_id,app_id,app_name FROM hub_mcp_direct_questions
        WHERE message_id IN (${rows.map(()=>"?").join(",")})`).all(...rows.map(m=>m.id)) as {message_id:string;app_id:string;app_name:string}[])
        .map(a=>[a.message_id,{id:a.app_id,name:a.app_name}])):new Map<string,{id:string;name:string}>();
      // M-3596: an open question's progress, for its asker's status line: when it was last handed to the agent (the Hub's own
      // begin lease, issued right before the hand-off; never a member's say-so; a later attempt after a hold restarts it — the
      // thread also reads the agent's reported state, so a hand-off that never reached it does not read "working"), else how many open questions to the same agent
      // came first — a count only, never whose or what.
      const open = rows.filter(m => m.grant_id === room.grant_id && !m.answer_id && (m.stage === "queued" || m.stage === "delivered" || m.stage === "consumed"));
      const progress = open.length ? (() => {
        const begun = new Map((db.prepare(`SELECT message_id, MAX(expires_at) AS at FROM hub_leases WHERE phase='begin' AND message_id IN (${open.map(() => "?").join(",")})
          GROUP BY message_id`).all(...open.map(m => m.id)) as { message_id: string; at: number }[]).map(r => [r.message_id, r.at - LEASE_MS]));
        const ahead = db.prepare(`SELECT COUNT(*) AS n FROM hub_messages WHERE exposure_id=? AND id<>? AND created_at<? AND answer_id IS NULL
          AND stage IN ('queued','delivered','consumed')`);
        return new Map(open.map(m => [m.id, begun.has(m.id) ? { startedAt: begun.get(m.id)! }
          : { ahead: (ahead.get(m.exposure_id, m.id, m.created_at) as { n: number }).n }]));
      })() : new Map<string, { startedAt: number } | { ahead: number }>();
      const entries:HubRoomEntryView[] = rows.map((m) => {
        const derived = m.deleted_at != null && m.reason_code === "author-deleted-derived";
        const q = m.deleted_at == null ? this.core.deps.content.get(m.question_ref) : undefined;
        const a = m.answer_ref && !derived && m.answer_deleted_at == null ? this.core.deps.content.get(m.answer_ref) : undefined;
        const questionRemoved = derived ? "with-question" as const : m.deleted_at != null ? "author" as const : q === undefined ? "retention" as const : undefined;
        const answerRemoved = m.answer_deleted_at != null ? "owner" as const
          : m.deleted_at != null && a === undefined ? "with-question" as const
          : m.answer_ref !== null && a === undefined ? "retention" as const : undefined;
        const expired = questionRemoved === "retention" || answerRemoved === "retention";
        // #3226 B: when it was asked (the chat's time on the question), beside the receipt's stage time; D: the files, as B maps them.
        const f = files?.get(m.id), qf = f?.question.map(r => fileView(roomId, r)) ?? [], af = f?.answer.map(r => fileView(roomId, r)) ?? [];
        return { messageId: m.id, sequence: m.sequence, receipt: m.grant_id !== room.grant_id && !m.answer_id && (["queued","consumed","delivered","uncertain"].includes(m.stage) || ["revoked","owner-stopped-sharing","stale"].includes(m.reason_code ?? ""))
          ? { ...receiptOf(m), stage: "cancelled" as const, reasonCode: "access-ended" } : m.stage === "queued" && expiredSharingWait(m.reason_code) && this.core.now() >= m.expires_at
            ? { ...receiptOf(m), stage: "failed" as const, reasonCode: expiredSharingWait(m.reason_code)! } : receiptOf(m), askedAt: m.created_at, idempotencyKey: m.idempotency_key,...(appOrigins.has(m.id)?{via:appOrigins.get(m.id)!}:{}), ...(views.get(m.id) ? { buttons: views.get(m.id) } : {}),
          // Explicit blank also replaces the old prompt in a cached tab's merged entry; old renderers show no text.
          ...(pollResults.has(m.id) ? { pollResult: true as const, question: "" } : q?.question !== undefined ? { question: q.question, ...(q.replyTo ? { replyTo: q.replyTo } : {}) } : {}),
          // Keep the encrypted emoji as the text fallback for old tabs. The stored lease digest identifies its kind.
          ...(a?.answer && a.answer.length <= 16 && !answerRemoved && !questionRemoved && !pollResults.has(m.id)
            && m.answer_digest === messageContentDigest("answer", a.answer, { reaction: true }) ? { reaction: true as const } : {}),
          ...(a?.answer !== undefined ? { answer: a.answer } : {}), ...(expired ? { expired: true, retentionDays: this.core.deps.contentRetentionDays?.() } : {}),
          ...(questionRemoved ? { questionRemoved } : {}), ...(answerRemoved ? { answerRemoved } : {}),
          ...(questionRemoved === "author" && m.deleted_answer === 1 ? { deletedQuestionAndAnswer: true as const } : {}),
          ...(qf.length ? { questionFiles: qf } : {}), ...(af.length ? { answerFiles: af } : {}), ...(progress.get(m.id) ?? {}) };
      });
      for(const post of ownRows){
        const answer=post.deleted_at == null ? this.core.deps.content.get(post.content_ref)?.answer : undefined;
        const refs=this.core.deps.attachments?this.core.deps.attachments.forMessage(db,post.id,"answer"):[];
        entries.push({ownPost:true,messageId:post.id,sequence:post.sequence,askedAt:post.created_at,receipt:{messageId:post.id,contentDigest:post.digest,stage:"answered",sequence:0,at:post.created_at},...(post.deleted_at != null ? { answerRemoved: "owner" as const } : answer===undefined?{expired:true,answerRemoved:"retention" as const,retentionDays:this.core.deps.contentRetentionDays?.()}:{answer}),...(refs.length?{answerFiles:refs.map(f=>fileView(roomId,f))}:{})});
      }
      for (const event of reopens) entries.push({ reopened:true, messageId:event.id, sequence:event.sequence,
        receipt:{messageId:event.id,contentDigest:sha("direct-reopened"),stage:"answered",sequence:0,at:event.at} });
      entries.sort((a,b)=>a.sequence-b.sequence);
      const projected = browser?.project(db, view, permit.grant);
      // Recheck the room and grant after the final await and the message reads.
      this.askerRoom(db, roomId, asker, this.core.now(), "read-own-room", permit.grant);
      if (ctx.isCurrent && !ctx.isCurrent()) throw new HubProtocolError("revoked");
      return { entries, room: projected ? { ...view, ...projected } : view, grantProof: permit.grant, ...(page ? { more } : {}) };
    }, permit);
  }

  /**
   * Send this fleet's queued questions over its current, reconciled link (one flush at a time per fleet). Questions
   * whose facts no longer hold are cancelled. Expired ones fail. Without a transport or a current link nothing moves.
   */
  /** Resolves false when a send was refused (the link not ready yet, or gone): the caller may try again shortly. */
  flush(fleetId: string): Promise<boolean> {
    return withHubOperation("hub.queue.direct", () => this.flushDirect(fleetId));
  }
  private async flushDirect(fleetId: string): Promise<boolean> {
    // Each page is a snapshot. Coalesce wakes during policy checks or sends, keeping one sender per Fleet.
    const active = this.flushing.get(fleetId);
    if (active) { active.woken = true; return true; }
    const pass = { woken: false };
    this.flushing.set(fleetId, pass);
    try {
      let result: boolean | "more";
      do {
        pass.woken = false;
        result = await this.sendDirectPage(fleetId);
      } while (pass.woken || result === "more");
      return result;
    } finally { this.flushing.delete(fleetId); }
  }

  private async sendDirectPage(fleetId: string): Promise<boolean | "more"> {
    const finishTiming = this.core.sendTiming?.start("relay");
    try {
      const link = this.links.get(fleetId);
      if (!link || !link.current() || !this.core.deps.transport()) return false;
      const pending = this.core.atomic((db) => db.prepare("SELECT * FROM hub_messages WHERE fleet_id=? AND stage='queued' AND sent_epoch<>? ORDER BY created_at LIMIT ?")
        .all(fleetId, link.linkEpoch, DIRECT_SEND_PAGE) as MessageRow[]);
      for (const first of pending) {
        if (!link.current()) return false;
        let eligible = true, permit: HubOperationPermit | undefined;
        try { permit = await this.policy.operation(first, link); }
        catch (e) {
          if (e instanceof HubProtocolError && e.code === "revoked") eligible = false;
          else return false; // Group unknown/denied holds the queue; never fabricates delivery or cancellation.
        }
        const now = this.core.now();
        const frame = this.core.atomic((db, tx): HubServerFrame | null => {
          const msg = readMessage(db, first.id);
          if (!msg || msg.stage !== "queued" || msg.sent_epoch === link.linkEpoch || !link.current()) return null;
          const facts = eligible ? messageFacts(db, msg, now, permit) : { ok: false as const, reason: "revoked" as const };
          if (!facts.ok) {
            const stage = facts.reason === "expired" ? "failed" : "cancelled";
            const currentExposure = readExposure(db, msg.exposure_id);
            const reason = facts.reason === "expired" && expiredSharingWait(msg.reason_code) ? expiredSharingWait(msg.reason_code) : facts.reason === "revoked" && currentExposure && currentExposure.revision > msg.exposure_revision
              && currentExposure.owner === msg.owner && currentExposure.fleet_id === msg.fleet_id ? "publication-changed" : facts.reason;
            db.prepare("UPDATE hub_messages SET stage=?, reason_code=?, stage_at=? WHERE id=?").run(stage, reason, now, msg.id);
            this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "local-host" }, action: `question.${stage}`, result: "held", reasonCode: facts.reason,
              messageId: msg.id, roomId: msg.room_id, fleetId, exposureId: msg.exposure_id, ownerAtEvent: personFromString(msg.owner), grantId: msg.grant_id, grantRevision: msg.grant_revision });
            return null;
          }
          const asked = this.core.deps.content.get(msg.question_ref), text = asked?.question;
          const files = this.core.deps.attachments?.forMessage(db, msg.id, "question") ?? [];
          if (files.length && !link.features.has(FILES)) {
            // The fleet's link no longer takes files (an older member reconnected): fail it visibly, never send it without them.
            db.prepare("UPDATE hub_messages SET stage='failed', reason_code='incompatible', stage_at=? WHERE id=?").run(now, msg.id);
            this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "local-host" }, action: "question.failed", result: "held", reasonCode: "incompatible",
              messageId: msg.id, roomId: msg.room_id, fleetId, exposureId: msg.exposure_id, ownerAtEvent: personFromString(msg.owner), grantId: msg.grant_id, grantRevision: msg.grant_revision });
            return null;
          }
          if (text === undefined || messageContentDigest("question", text, { attachments: files }) !== msg.content_digest) throw new HubProtocolError("uncertain");
          const finishSign = this.core.sendTiming?.start("relay.sign");
          let identity: ReturnType<HubCore["deps"]["issuer"]["sign"]>;
          try { identity = this.core.deps.issuer.sign({ v: 1, issuer: this.core.deps.config.hubId, issuerKeyId: this.core.deps.issuer.keyId, messageId: msg.id,
            asker: personFromString(msg.asker), owner: personFromString(msg.owner), destinationFleetId: fleetId, exposureId: msg.exposure_id, roomId: msg.room_id,
            grantId: msg.grant_id, grantRevision: msg.grant_revision, exposureRevision: msg.exposure_revision, revocationVersion: this.core.revocationVersion(),
            contentDigest: msg.content_digest, issuedAt: now, expiresAt: now + ENVELOPE_MS, nonce: randomBytes(32).toString("hex") }); } finally { finishSign?.(); }
          // M-3594: the asker's display name from the Hub's own directory (the name room asks carry), never asker text.
          const askerName = link.features.has(HUB_ASKER_NAME_CAPABILITY) ? askerDisplayName(db, msg.asker) : undefined;
          const repliedTo = asked?.replyTo && link.features.has(HUB_DIRECT_REPLY_CAPABILITY) ? directReplyFor(this.core, db, msg.room_id, asked.replyTo) : undefined;
          return { v: 1, type: "question", requestId: randomUUID(), linkEpoch: link.linkEpoch,
            payload: { text, identity, ...sourceFor(link, this.core.deps.issuer, identity, storedSource(msg.entry)), ...(files.length ? { attachments: files } : {}), ...(askerName ? { askerName } : {}), ...(repliedTo ? { repliedTo } : {}) } };
        });
        if (!frame) continue;
        try { permit?.assertCurrent(); } catch { return false; }
        const transport = this.core.deps.transport();
        if (!transport || !link.current()) return false;
        // Socket acceptance only. Recorded as sent on this link after S1 accepted it; a crash in between re-sends the
        // same message id, which the member dedups.
        try { permit?.assertCurrent(); await transport.send(fleetId, frame); } catch { return false; }
        this.core.atomic((db, tx) => {
          runHubSql(db, "UPDATE hub_messages SET sent_epoch=? WHERE id=? AND stage='queued'", link.linkEpoch, first.id);
          this.core.audit(tx, { requestId: frame.requestId, actor: { kind: "local-host" }, action: "question.sent", result: "allowed",
            messageId: first.id, roomId: first.room_id, fleetId, exposureId: first.exposure_id, ownerAtEvent: personFromString(first.owner), grantId: first.grant_id, grantRevision: first.grant_revision });
        });
      }
      // Sent or settled rows leave the query. A refused send returns false above, even on a full page.
      return pending.length === DIRECT_SEND_PAGE ? "more" : true;
    } finally { finishTiming?.(); }
  }

  /** The verified owner stops one held question. This cannot erase an answer or create permission. */
  closeQuestion(input: HubQuestionClose, link: HubLinkContext): HubQuestionCloseResult {
    const request = validated(questionCloseSchema, input);
    if (!link.current() || !link.features.has(HUB_QUESTION_CLOSE_CAPABILITY)) throw new HubProtocolError("incompatible");
    return this.core.atomic((db, tx) => {
      if (!link.current()) throw new HubProtocolError("stale");
      const msg = readMessage(db, request.messageId);
      if (!msg || msg.fleet_id !== link.fleetId || msg.owner !== personKeyString(link.owner) || msg.exposure_id !== request.exposureId) throw new HubProtocolError("not-found");
      if (msg.answer_id) return { messageId: msg.id, outcome: "answered" };
      if (msg.reason_code !== "owner-declined") {
        db.prepare("UPDATE hub_messages SET stage='cancelled',reason_code='owner-declined',stage_at=? WHERE id=?").run(this.core.now(), msg.id);
        this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "member", fleetId: link.fleetId }, action: "question.owner-closed", result: "completed",
          messageId: msg.id, roomId: msg.room_id, fleetId: link.fleetId, exposureId: msg.exposure_id, ownerAtEvent: link.owner, reasonCode: "owner-declined" });
      }
      return { messageId: msg.id, outcome: "closed" };
    });
  }

  policyWait(body: HubSharingWait, link: HubLinkContext): boolean {
    const reason = sharingWaitReason(body);
    return this.core.atomic(db => link.current() && db.prepare(`UPDATE hub_messages SET reason_code=?
      WHERE id=? AND exposure_id=? AND fleet_id=? AND sent_epoch=? AND stage='queued' AND expires_at>?
      AND ((? AND (reason_code IS NULL OR (reason_code='sharing-policy-wait' AND ?='sharing-owner-decision')))
        OR (NOT ? AND reason_code=?))`)
      .run(body.waiting ? reason : null, body.messageId, body.exposureId, link.fleetId, link.linkEpoch, this.core.now(),
        Number(body.waiting), reason, Number(body.waiting), reason).changes === 1);
  }

  /** A member's receipt: its own durable evidence for one of the messages sent to it. Echoed back as the ACK. */
  receipt(r: HubReceipt, link: HubLinkContext): HubReceipt {
    const now = this.core.now();
    return this.core.atomic((db, tx) => {
      const msg = readMessage(db, r.messageId);
      if (!msg || msg.fleet_id !== link.fleetId) throw new HubProtocolError("not-found");
      if (msg.content_digest !== r.contentDigest) throw new HubProtocolError("conflict");
      const seen = readHubSqlRow(db, "SELECT message_id, stage, content_digest FROM hub_receipts WHERE fleet_id=? AND sequence=?", link.fleetId, r.sequence) as { message_id: string; stage: string; content_digest: string } | undefined;
      if (seen) {
        if (seen.message_id !== r.messageId || seen.stage !== r.stage || seen.content_digest !== r.contentDigest) throw new HubProtocolError("conflict");
        return r;                                          // the same evidence again: the same ACK
      }
      if (r.sequence <= msg.member_sequence) throw new HubProtocolError("stale");
      const known = RANK[msg.stage] ?? 0, next = RANK[r.stage] ?? 0;
      if (POSITIVE.includes(msg.stage) && next !== 0 && next < known) throw new HubProtocolError("stale");   // never downgrade evidence
      runHubSql(db, "INSERT INTO hub_receipts(fleet_id, sequence, message_id, content_digest, stage, at, member_delivery_id, reason_code) VALUES(?,?,?,?,?,?,?,?)",
        link.fleetId, r.sequence, r.messageId, r.contentDigest, r.stage, r.at, r.memberDeliveryId ?? null, r.reasonCode ?? null);
      const stopped = msg.stage === "cancelled" && (msg.reason_code === "owner-stopped-sharing" || msg.reason_code === "share-needs-reshare" || msg.reason_code === "owner-declined" || msg.reason_code === "author-deleted" || msg.reason_code === "author-deleted-derived" || msg.reason_code === "author-withdrawn");
      const policyExpired = r.stage === "failed" && (msg.reason_code === "sharing-policy-expired"
        || msg.reason_code === "sharing-policy-wait" && now >= msg.expires_at);
      const stage = stopped ? msg.stage : msg.stage === "answered" && r.stage !== "answered" && !TERMINAL.has(r.stage) ? msg.stage : r.stage;
      const expiredWait = expiredSharingWait(msg.reason_code);
      let reason = r.reasonCode ?? null;
      if (stopped || (r.stage === "queued" && expiredWait)) reason = msg.reason_code;
      else if (policyExpired) reason = expiredWait ?? "sharing-policy-expired";
      else if (r.stage === "failed" && now >= msg.expires_at && expiredWait) reason = expiredWait;
      runHubSql(db, "UPDATE hub_messages SET stage=?, member_sequence=?, reason_code=?, stage_at=? WHERE id=?",
        stage, r.sequence, reason, stopped ? msg.stage_at : now, msg.id);
      this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "member", fleetId: link.fleetId }, action: `receipt.${r.stage}`, result: r.stage === "uncertain" ? "held" : "completed",
        reasonCode: r.reasonCode, messageId: msg.id, roomId: msg.room_id, fleetId: link.fleetId, exposureId: msg.exposure_id, ownerAtEvent: personFromString(msg.owner),
        grantId: msg.grant_id, grantRevision: msg.grant_revision });
      return r;
    });
  }

  /** A member's final answer, accepted only under the Hub's own release lease for exactly it, authorization still holding. */
  async answer(a: HubAnswer, link: HubLinkContext): Promise<HubReceipt> {
    a = validated(answerSchema, a); // owned snapshot before the directory await; caller mutation cannot alter released metadata
    if (messageContentDigest("answer", a.text, { reaction: a.reaction, attachments: a.attachments, buttonsDigest: buttonsDigest(a.buttons) }) !== a.contentDigest) throw new HubProtocolError("invalid");
    if (a.reaction && !link.features.has("direct-react-v1")) throw new HubProtocolError("incompatible");
    if (a.buttons && !link.features.has("buttons-v1")) throw new HubProtocolError("incompatible");
    const first = this.core.atomic((db) => readMessage(db, a.messageId));
    if (!first || first.fleet_id !== link.fleetId) throw new HubProtocolError("not-found");
    if (first.reason_code === "owner-declined") throw new HubProtocolError("denied");
    if (first.answer_id) {
      if (first.answer_id !== a.answerId || first.answer_digest !== a.contentDigest) throw new HubProtocolError("conflict");
      return receiptForPeer({ ...receiptOf(first), contentDigest: first.content_digest, stage: "answered", sequence: Math.max(1, first.member_sequence) },link.features);
    }
    const permit = await this.policy.operation(first, link);
    if (!link.current()) throw new HubProtocolError("stale");
    const now = this.core.now();
    const receipt = this.core.atomic((db, tx) => {
      const msg = readMessage(db, a.messageId)!;
      if (msg.reason_code === "owner-declined") throw new HubProtocolError("denied");
      this.policy.spendReleaseLease(db, a.releaseLease, a, link, now);
      if (msg.answer_id) {
        if (msg.answer_id !== a.answerId || msg.answer_digest !== a.contentDigest) throw new HubProtocolError("conflict");
      } else {
        const facts = messageFacts(db, msg, now, permit);
        if (!facts.ok) throw new HubProtocolError(facts.reason);
        const ref = this.core.deps.content.put(tx, { answer: a.text, ...(a.buttons ? { buttons: a.buttons } : {}) });
        if (a.attachments?.length) {
          if (!link.features.has(FILES)) throw new HubProtocolError("incompatible");
          this.store().bindAnswer(db, a.attachments, msg.id, msg.room_id, link.fleetId);
          for (const f of a.attachments) this.core.audit(tx, { requestId: a.releaseLease.decisionId, actor: { kind: "member", fleetId: link.fleetId }, action: "file.transfer", result: "completed",
            reasonCode: `answer:${f.size}:${f.mime}:${f.sha256}`, contentRef: this.core.deps.content.put(tx, { answer: shownFileName(f.name) }), messageId: msg.id, roomId: msg.room_id, fleetId: link.fleetId,
            exposureId: msg.exposure_id, ownerAtEvent: personFromString(msg.owner), grantId: msg.grant_id, grantRevision: msg.grant_revision });
        }
        this.buttons.record(db, tx, msg, a, now);
        runHubSql(db, "UPDATE hub_messages SET answer_id=?, answer_digest=?, answer_ref=?, stage='answered', stage_at=?, answered_at=COALESCE(answered_at,?) WHERE id=?", a.answerId, a.contentDigest, ref, now, now, msg.id);
        this.core.audit(tx, { requestId: a.releaseLease.decisionId, actor: { kind: "member", fleetId: link.fleetId }, action: "answer.accepted", result: "completed",
          messageId: msg.id, roomId: msg.room_id, fleetId: link.fleetId, exposureId: msg.exposure_id, ownerAtEvent: personFromString(msg.owner),
          grantId: msg.grant_id, grantRevision: msg.grant_revision, contentRef: ref });
      }
      const done = readMessage(db, a.messageId)!;
      return { messageId: done.id, contentDigest: done.content_digest, stage: "answered" as const, sequence: Math.max(1, done.member_sequence), at: done.stage_at };
    }, permit);
    this.buttons.arm();
    return receipt;
  }

  /** attachments-v1: the member pulls one chunk of a file of a question sent to its fleet (in order, one in flight).
   * Every chunk is a disclosure: both people eligible now, the current link, and the message's room/grant/exposure facts
   * (messageFacts, as for sending) re-checked at the moment the bytes are read — a revoked grant stops the next chunk. */
  async attachmentGet(input: { id: string; offset: number }, link: HubLinkContext): Promise<HubAttachmentChunk> {
    if (!link.features.has(FILES)) throw new HubProtocolError("incompatible");
    const store = this.store();
    const located = this.core.atomic((db) => { const row = store.row(db, input.id); return { row, msg: row?.message_id ? readMessage(db, row.message_id) : undefined }; });
    const ours = (row: typeof located.row, msg: typeof located.msg) => !!row && row.direction === "question" && row.state === "bound" && !!msg && msg.fleet_id === link.fleetId;
    if (!ours(located.row, located.msg)) throw new HubProtocolError("not-found");
    const permit = await this.policy.operation(located.msg!, link);
    if (!link.current()) throw new HubProtocolError("stale");
    const now = this.core.now();
    return this.core.atomic((db, tx) => {
      const row = store.row(db, input.id), msg = row?.message_id ? readMessage(db, row.message_id) : undefined;
      if (!ours(row, msg) || row!.message_id !== located.msg!.id) throw new HubProtocolError("not-found");
      const facts = messageFacts(db, msg!, now, permit);
      if (!facts.ok) throw new HubProtocolError(facts.reason);
      if (!link.current()) throw new HubProtocolError("stale");
      const chunk = store.chunk(db, row!.sha256, input.offset);
      if (input.offset === 0) this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "member", fleetId: link.fleetId }, action: "file.transfer", result: "allowed",
        reasonCode: `question:${row!.size}:${row!.mime}:${row!.sha256}`, messageId: msg!.id, roomId: msg!.room_id, fleetId: link.fleetId, exposureId: msg!.exposure_id,
        ownerAtEvent: personFromString(msg!.owner), grantId: msg!.grant_id, grantRevision: msg!.grant_revision });
      return { id: row!.id, offset: input.offset, total: chunk.total, sha256: row!.sha256, data: chunk.data.toString("base64") };
    }, permit);
  }
  /** attachments-v1: one chunk of an answer's file from the member, before the answer that names it. */
  async attachmentPut(input: HubAttachmentChunk, link: HubLinkContext): Promise<{ id: string; offset: number }> {
    if (!link.features.has(FILES)) throw new HubProtocolError("incompatible");
    const store = this.store(), data = b64(input.data);
    const check = () => { if (!this.core.live() || !link.current()) throw new HubProtocolError("stale"); };
    const staged = await store.receive(link.fleetId, { id: input.id, offset: input.offset, total: input.total, sha256: input.sha256, data },
      work => this.core.readAtomic(work), work => this.core.atomic(work, { assertCurrent: check }), check);
    if (staged.discarded) throw new HubProtocolError("invalid");             // after its own commit dropped the chunks
    return { id: input.id, offset: input.offset };
  }

  /** The member's reconcile page: the retained receipts after its cursor (the Hub's ACKs), at most 128 per page. */
  reconcile(input: HubReconcile, link: HubLinkContext): HubReconcileReply {
    return this.core.atomic((db) => {
      for (const m of input.messages) {
        const msg = readMessage(db, m.messageId);
        if (msg && (msg.fleet_id !== link.fleetId || msg.content_digest !== m.contentDigest)) throw new HubProtocolError("conflict");
      }
      const rows = db.prepare("SELECT * FROM hub_receipts WHERE fleet_id=? AND sequence>? ORDER BY sequence LIMIT 129").all(link.fleetId, input.afterReceiptSequence) as
        { sequence: number; message_id: string; content_digest: string; stage: HubReceipt["stage"]; at: number; member_delivery_id: string | null; reason_code: string | null }[];
      const page = rows.slice(0, 128);
      return { receipts: page.map((r) => receiptForPeer({ messageId: r.message_id, contentDigest: r.content_digest, stage: r.stage, sequence: r.sequence, at: r.at,
        ...(r.member_delivery_id ? { memberDeliveryId: r.member_delivery_id } : {}), ...(r.reason_code ? { reasonCode: r.reason_code } : {}) },link.features)),
        nextReceiptSequence: page.length ? page[page.length - 1]!.sequence : input.afterReceiptSequence, more: rows.length > 128 };
    });
  }
}

/** M-3594: a person's directory display name as the Hub's rooms show it; undefined when the Hub has none or it is unusable. */
function askerDisplayName(db: Database.Database, person: string): string | undefined {
  let name: string | undefined;
  // A Hub without the people tables (or a read that fails) sends the question without a name, never holds it.
  try { name = (db.prepare("SELECT display_name FROM hub_people WHERE person=? UNION ALL SELECT display_name FROM hub_room_people WHERE person=? LIMIT 1").get(person, person) as { display_name: string } | undefined)?.display_name; }
  catch { return undefined; }
  return name && name.trim() && Buffer.byteLength(name, "utf8") <= 256 && scalarString(name) ? name : undefined;
}
