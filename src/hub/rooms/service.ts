import { prepareRoomDispatch, type RoomDispatch } from "./room-frame.js";
import { readHubSqlRow, runHubSql } from "../read-statement.js";
import * as gateway from "../gateway/rooms.js";
import { bindSecretOperation, consumeSecretOperation, secretEventName } from "./secret-events.js";
import type { SecretTarget, SecretResult } from "../secret-transfer.js";
import { retireQuestion, OPEN_DELIVERIES } from "./delivery-state.js";
import { previewSharePage, type PreviewPage } from "../preview-share-source.js";
import { ownerPreview, type OwnerMessagePreview } from "./owner-preview.js";
import { redactSavedRoomContext } from "./context.js";
import {HUB_ROOM_HISTORY_CAPABILITY,ROOM_HISTORY_BYTES,ROOM_HISTORY_NOTE,roomHistorySchema,type HubRoomHistoryResult} from "../room-history-model.js";
import { HUB_ROOM_FILE_COUNT_CAPABILITY } from "../room-file-count-model.js";
import { validPeopleQuery } from "../people-query.js";
import {spendRoomHistory,historyBinding,historyCursor,readHistoryCursor} from "./history.js";
import {boundedRoomText} from "./context.js";
import {HUB_ROOM_MEMBERS_CAPABILITY} from "../room-members-model.js";
import {pageRoomMembers} from "./members-page.js";
import {normalizeRoomPurpose} from "./purpose.js";
import { ROOM_OFFICE_STYLES, newRoomOffice, officeAgent, officeOn, roomOfficeView, withLook, memberLook, type RoomOfficeLook, type RoomPresence } from "./office.js";
import { agentIntro } from "../agent-intro.js";
import { countChainStop } from "../admin-dashboard.js";
import { performance } from "node:perf_hooks";
import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import { HubCatalogService, exposureOf, readExposure } from "../catalog.js";
import { RoomPostReplies } from "./post-replies.js";
import { HubGrantSearch } from "../grant-search.js";
import { HubRoomAssistant } from "./assistant.js";
import { canCreateRoom, everyoneRoomCreation, prepareRoomCreation } from "./admin.js";
import { HubRoomAgents, type RoomPostRow } from "./agents.js";
import { systemLines, systemPostLine } from "./system-text.js";
import { personKeyString } from "../identity.js";
import { teamInScope, teamVisibility } from "../teams/store.js";
import { HubCore, listCheckpoint, personFromString, type HubOperationPermit } from "../http/core.js";
import { uuid, plain, validated, HubProtocolError } from "../validation.js";
import { HUB_ROOM_POST_FILES_CAPABILITY } from "../room-post-files-model.js";
import { HUB_ROOM_POST_CAPABILITY, roomListSchema, roomPostSchema, roomMembersSchema, peopleSearchSchema } from "../protocol.js";
import type { HubLinkContext } from "../server.js";
import { RoomAutomation } from "./automation.js";
import { PersonAgentPacer } from "../fairness.js";
import { finishExternalAnswer } from "./delivery-state.js";
import { missedInRoom, missedRead, unansweredInRoom } from "./unanswered.js";
import { resolveRoomMentions, type MentionMember } from "./mentions.js";
import type { HubRoomListResult, HubRoomPostResult, HubRoomMembersResult, HubPeopleSearchResult, HubRequestContext, HubTx } from "../types.js";
import type { RoomEvent, RoomMessage, RoomSystemEvent } from "./types.js";
import type { RoomInvitationHost } from "../invitations.js";
import { RoomButtons, type RoomButtonsRow, setKey } from "./buttons.js";
import { HubButtonRefusal, parseHubButtonPress } from "../answer-button-set.js";
import { HUB_ROOM_REACT_CAPABILITY, roomReactSchema } from "../protocol.js";
import { replyButtonClickText } from "../../reply-button-format.js";
import { pollResultsText, type PollBallot } from "../../reply-polls.js";
import { RoomDirectoryCandidates, rememberRoomPeople, roomPersonLabels, type RoomPersonSelection } from "./directory.js";
import type { HubAttachmentStore } from "../attachments/store.js";
import type { HubAttachmentRef } from "../types.js";
import { isInlineImage, shownFileName } from "../attachments/limits.js";
import {HUB_ROOM_MENTION_FEEDBACK_CAPABILITY} from "../room-mention-feedback-model.js";
import {personalMentionRefusals,recordPersonalMentionRefusals} from "../personal/refusals.js";
import { hubAdminForGroups } from "../group-admin.js";

type DB = Database.Database;
export const ROOM_CREATION_HINT_MS = 60_000;
const ROOM_CREATION_HINT_LIMIT = 256;
interface RoomCreationHint { wall: number; elapsed: number; provider: HubCore["deps"]["roomCreation"]; value: Promise<boolean> }
interface RoomRow { id: string; name: string; purpose:string; created_by: string; created_at: number; archived: number; all_mention: number; members_add_own_agents: number; history_for_new: "since-join" | "all"; assistant_for: string | null; office_enabled: number | null; office_style: string }
interface MemberRow { id: string; room_id: string; kind: "person" | "agent" | "assistant"; subject: string; role: "manager" | "member"; joined_sequence: number; read_sequence: number; owner_at_join: string | null }
type PostRow = RoomPostRow;
/** M-4254 S-360: steps an AI app's handoff runs inside a room post's own transaction (HubGroupRooms.post). */
type PostHooks = { before?: (db: DB, tx: HubTx, me: string) => void; after?: (db: DB, post: PostRow) => void; assertCurrent?: () => void };
type UnreadMember = Pick<MemberRow, "id" | "subject" | "joined_sequence" | "read_sequence">;
type UnreadSnapshot = UnreadMember & { count: number };
// Created once per routed event and viewer. Never shared across people or retained by the service.
interface StreamRoute {
  member: UnreadMember;
  multiple: boolean;
  cached?: { version: number; data: Record<string, unknown> | null };
}
export type RoomListener = (event: RoomEvent, unread?: UnreadSnapshot, route?: StreamRoute, dispatch?: RoomDispatch) => void;
const STREAM_UNREAD_POSTS = 1024;
const unreadPosts = (room: "?" | "viewer.room_id") => `FROM hub_room_posts p
  LEFT JOIN hub_room_post_lineage l ON l.post_id=p.id
  LEFT JOIN hub_room_posts original ON original.id=p.answer_to
  WHERE p.room_id=${room} AND p.deleted_at IS NULL AND p.author_kind<>'system' AND (p.stage IS NULL OR p.stage='answered')`;
// S-679: and the viewer's own questions that ended with no answer since they last read the room.
const UNREAD_FOR_VIEWER = `SELECT (SELECT COUNT(*) FROM hub_room_missed x WHERE x.member_id=viewer.id)+COUNT(*) ${unreadPosts("viewer.room_id")}
  AND p.sequence>=viewer.joined_sequence AND COALESCE(l.audience_sequence,p.sequence)>=viewer.joined_sequence
  AND p.sequence>viewer.read_sequence AND (p.author_kind<>'person' OR p.author_subject<>viewer.subject)
  AND (p.answer_to IS NULL OR original.sequence>=viewer.joined_sequence)`;
const label = plain(120).transform(s => s.trim()).refine(s => s.length > 0 && !/[\u0000-\u001f\u007f]/.test(s));
const personId = z.string().max(128).refine(s => /^[a-z][a-z0-9_-]{0,63}\/[a-f0-9-]{36}$/.test(s));
const purpose=z.string().transform(normalizeRoomPurpose);
const createSchema = z.strictObject({ name: label, purpose:purpose.default(""), people: z.array(personId).max(100).default([]), teams: z.array(uuid).max(100).default([]),
  groups: z.array(uuid).max(100).default([]), agents: z.array(uuid).max(64).default([]), assistant: z.boolean().default(false) });
// M-3125: a post carries up to 10 of the poster's own pending uploads in this room; with files the text may be empty.
const postSchema = z.strictObject({ text: plain(64 * 1024), mentions: z.array(z.string().max(128)).max(100).default([]),
  replyTo: uuid.optional(), files: z.array(uuid).max(10).optional(), idempotencyKey: uuid })
  .refine(b => b.text.trim().length > 0 || (b.files?.length ?? 0) > 0);
export interface GroupRoomFileView { id: string; name: string; size: number; mime: string; url: string }
const groupFileView = (roomId: string, r: HubAttachmentRef): GroupRoomFileView => ({ id: r.id, name: shownFileName(r.name), size: r.size, mime: r.mime, url: `/hub/v1/rooms/${roomId}/files/${r.id}` });
/** M-3127 C: how many posts one search reads at most, and the most hits it returns. */
export const ROOM_SEARCH_SCAN = 2000, ROOM_SEARCH_LIMIT = 50, ROOM_SEARCH_PER_MINUTE = 30;
const fold = (s: string) => s.normalize("NFKC").toLowerCase();
/**
 * M-3127 C: a hit's words — up to `width` characters around its first term, on whole characters, with every term's places
 * in that snippet (`marks`: [start, end) ranges, merged). The page marks them; it never parses HTML.
 */
export function searchSnippet(text: string, terms: string[], width = 120): { snippet: string; marks: [number, number][] } {
  const chars = [...text], lower = fold(text);
  const first = Math.min(...terms.map(t => lower.indexOf(t)).filter(i => i >= 0), Number.MAX_SAFE_INTEGER);
  // A code-unit index → a character index (an emoji is two units): count the characters before it.
  const at = first === Number.MAX_SAFE_INTEGER ? 0 : [...text.slice(0, first)].length;
  const start = Math.max(0, Math.min(at - Math.floor(width / 3), chars.length - width)), end = Math.min(chars.length, start + width);
  const snippet = `${start > 0 ? "…" : ""}${chars.slice(start, end).join("").replace(/\s+/g, " ")}${end < chars.length ? "…" : ""}`;
  const low = snippet.toLowerCase(), ranges: [number, number][] = [];
  for (const t of terms) for (let i = low.indexOf(t); i !== -1 && ranges.length < 64; i = low.indexOf(t, i + Math.max(1, t.length))) ranges.push([i, i + t.length]);
  ranges.sort((a, b) => a[0] - b[0]);
  const marks: [number, number][] = [];
  for (const r of ranges) { const last = marks[marks.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else marks.push([...r]); }
  return { snippet, marks };
}
const reactSchema = z.strictObject({ emoji: z.string().min(1).max(16), on: z.boolean() });
/** M-3127: the most distinct emoji one post carries. */
export const ROOM_REACTION_LIMIT = 12;
/** M-3340: a person's pins per room (the Fleet chat's own limit, chat-pins.js PINS_MAX). */
export const ROOM_PINS_MAX = 50;
/** One emoji as a person picks it: one grapheme, a pictograph (ZWJ sequences, FE0F and skin tones kept), no controls. */
export function validRoomEmoji(s: unknown): s is string {
  if (typeof s !== "string" || s.length < 1 || s.length > 16 || /[\u0000-\u001f\u007f\s]/u.test(s)) return false;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s)) return false;
  return [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].length === 1;
}
const patchSchema = z.strictObject({ external:z.strictObject({id:uuid,allow:z.boolean()}).optional(), name: label.optional(), purpose:purpose.optional(), allMention: z.boolean().optional(), membersCanAddOwnAgents: z.boolean().optional(), historyForNew: z.enum(["since-join", "all"]).optional(), archived: z.boolean().optional(), assistant: z.boolean().optional(),
  office: z.strictObject({ enabled: z.boolean().optional(), style: z.enum(ROOM_OFFICE_STYLES).optional() }).optional() });

/** An event's data as this person may see it: an agent's owner also gets why it can't answer. The shared data itself for everyone else. */
const ownerPresence = (event: RoomEvent, person: string): Record<string, unknown> =>
  event.ownerOnly && event.ownerOnly.person === person ? { ...event.data, ...event.ownerOnly.data } : event.data;

export class HubRoomRefusal extends Error {
  constructor(readonly status: number, readonly code: string, readonly details: Record<string, string | number> = {}) { super(`Room: ${code}`); }
}
/** People chat first; direct agent conversations remain in HubRoomsService. No timers or I/O on import. */
/** W2-19 (P8f): direct-room 32-item batch precedent for bounded group button/poll expiry. */
export const ROOM_BUTTONS_CLOSE_BATCH = 32;
/** W2-19 (P8f): backoff after a failed expiry batch so transient errors never hot-spin. */
export const ROOM_BUTTONS_BACKOFF_MS = 30_000;
const ROOM_BUTTONS_YIELD_MS = 1;

export class HubGroupRooms {
  gatewayWake?:()=>void;
  gatewayPresence?:(id:string)=>string;
  private externalRoster(db:DB,room:string){
    return gateway.candidates(db,room,this.core.now()).filter(a=>a.approved).map(a=>({
      id:a.id,name:a.name,kind:"external" as const,intro:a.intro,owner:{name:a.ownerName},
      presence:this.gatewayPresence?.(a.id)??"offline"
    }));
  }
  publishExternal(db:DB,tx:HubTx,q:gateway.Question,text:string) {
    const parent=db.prepare("SELECT * FROM hub_room_posts WHERE id=?").get(q.parent) as PostRow;
    if(this.automation.admit(db,q.room_id,q.agent_id))throw new HubProtocolError("backpressure");
    const row=this.insert(db,tx,q.room_id,{kind:"agent",id:q.agent_id,subject:q.owner,name:q.agentName},text);
    finishExternalAnswer(db,row.id,parent.id,q.agent_id);
    this.automation.child(db,parent,row.id,q.agent_id);
    // M-4809: the audit binds the answer's text (contentRef), as every other post does; unbound content reads back empty
    // on a real Hub (the page showed it as removed by retention).
    this.core.audit(tx,{requestId:q.id,actor:{kind:"person",person:personFromString(q.owner)},action:"room.message",result:"completed",roomId:q.room_id,messageId:row.id,contentRef:row.content_ref});
    return ()=>{
      const message=this.projection({...row,answer_to:parent.id,stage:"answered"});
      this.emit({type:"message.added",roomId:q.room_id,data:{roomId:q.room_id,message},sequence:row.sequence,includeUnread:true});
    };
  }
  private readonly appPosts: boolean;
  /** M-4217: a person's messages that reach agents, at 10 a minute across the browser and AI apps; agents' own pace is automation.admit. */
  private readonly agentPace = new PersonAgentPacer(() => this.core.now());
  /** Display hints only: never retain or reuse an operation permit. */
  private readonly creationHints = new Map<string, RoomCreationHint>();
  private readonly listeners = new Map<string, Set<RoomListener>>();
  readonly agents: HubRoomAgents;
  readonly assistant: HubRoomAssistant;
  readonly postReplies: RoomPostReplies;
  private readonly directory: RoomDirectoryCandidates;
  private readonly automation: RoomAutomation;
  /** M-3127 B / W2-19: answers' buttons and polls; one timer for the next deadline (cleared by close()). */
  private readonly buttons: RoomButtons;
  private buttonsTimer: NodeJS.Timeout | null = null;
  private buttonsArmedAt: number | null = null;
  private buttonsYielding = false;
  private buttonsBackoffUntil = 0;
  private buttonsClosed = false;
  /** M-3127 C (Fable P3b): each person's recent searches (their times), for ROOM_SEARCH_PER_MINUTE. */
  private readonly searches = new Map<string, number[]>();
  private readonly agentSearch: HubGrantSearch;
  private readonly agentReadBuckets = new Map<string, { at: number; count: number }>();
  /** M-3533 R1: `office` true once the Hub offers the room office (room-office-v1); until then its field and route are refused. */
  /**
   * M-3533 R2a: a Fleet's shared agents' looks (exposure id → colour, emoji) from its owner's agent catalog, set by the
   * composition (agent-catalog.ts); none: the room office draws no look.
   */
  looks: ((fleetId: string, batchDb?: DB, state?: ReturnType<HubCore["deps"]["store"]["read"]>) => Map<string, RoomOfficeLook> | null) | null = null;
  /** M-3533 R2b: a held picture's bytes by its hash (agent-pictures.ts), set by the composition; none: no picture is served. */
  pictureFile: ((sha256: string) => { mime: string; bytes: Buffer } | null) | null = null;
  /** M-3533 R2b: a room agent's disc or portrait, for the room's members only — the hash the room shows for it now. */
  async picture(ctx: HubRequestContext, id: string, exposureId: string, slot: "disc" | "portrait") {
    const me = await this.who(ctx);
    const sha256 = this.core.atomic(db => {
      this.member(db, id, me);
      if (!db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(id, exposureId)) throw new HubRoomRefusal(404, "not-found");
      const e = readExposure(db, exposureId);
      const h = e?.fleet_id && this.looks ? this.looks(e.fleet_id)?.get(exposureId)?.[slot] : undefined;
      if (!h) throw new HubRoomRefusal(404, "not-found");
      return h;
    }, this.fence(ctx));
    const file = this.pictureFile?.(sha256);
    if (!file) throw new HubRoomRefusal(404, "not-found");
    return { sha256, ...file };
  }
  /** M-3533 R2c: one pose of a room agent's own character, for the room's members only — the strip the room shows for it now. */
  async characterStrip(ctx: HubRequestContext, id: string, exposureId: string, pose: string) {
    const me = await this.who(ctx);
    const sha256 = this.core.atomic(db => {
      this.member(db, id, me);
      if (!db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(id, exposureId)) throw new HubRoomRefusal(404, "not-found");
      const e = readExposure(db, exposureId);
      const character = e?.fleet_id && this.looks ? this.looks(e.fleet_id)?.get(exposureId)?.character : undefined;
      const h = character && Object.hasOwn(character, pose) ? character[pose]?.sha256 : undefined;
      if (!h) throw new HubRoomRefusal(404, "not-found");
      return h;
    }, this.fence(ctx));
    const file = this.pictureFile?.(sha256);
    if (!file) throw new HubRoomRefusal(404, "not-found");
    return { sha256, ...file };
  }
  /** M-3533 R2b: these agents' pictures changed — every room holding one re-reads its members (open pages follow). */
  lookChanged(exposureIds: readonly string[]): void {
    const ids = [...new Set(exposureIds)].slice(0, 512);
    if (!ids.length) return;
    const rooms = this.core.atomic(db => db.prepare(`SELECT DISTINCT room_id FROM hub_room_members WHERE kind='agent' AND subject IN (${ids.map(() => "?").join(",")})`).all(...ids) as { room_id: string }[]);
    for (const { room_id: roomId } of rooms) this.emit({ type: "member.changed", roomId, data: { roomId } });
  }
  constructor(private readonly core: HubCore, private readonly office = false,
    private readonly replay?: { record(event: RoomEvent): void; gap(): void }) { this.appPosts=core.atomic(db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_mcp_room_posts'").get()); this.postReplies = new RoomPostReplies(core); this.automation = new RoomAutomation(() => core.now()); this.agentSearch = new HubGrantSearch(core);
    this.agents = new HubRoomAgents(core, event => this.emit(event), post => this.projection(post), this.automation,
      (db, tx, post) => { this.agentMentions(db, tx, post); this.postReplies.enqueue(db, tx, post); }, id => { this.agentEffects(id); this.postReplies.wake(); });
    this.assistant = new HubRoomAssistant(core, event => this.emit(event), post => this.projection(post)); this.directory = new RoomDirectoryCandidates(core);
    this.buttons = new RoomButtons(core.deps.content, () => core.now());
    this.agents.onAnswerButtons = (db, tx, d, b) => {
      const ref = this.buttons.record(db, tx, d, b);
      if (!ref) return;   // that set id is taken: no buttons on this answer, nothing opened
      this.core.audit(tx, { requestId: d.id, actor: { kind: "local-host" }, action: b.poll ? "room.poll-opened" : "room.buttons-opened", result: "completed", roomId: d.room_id, messageId: d.reply_id, contentRef: ref });
      queueMicrotask(() => this.armButtons());
    };
    this.armButtons(); }
  has(id: string): boolean { return this.core.atomic(db => !!db.prepare("SELECT 1 FROM hub_group_rooms WHERE id=?").get(id)); }
  subscribe(person: string, listener: RoomListener): () => void {
    const listeners = this.listeners.get(person) ?? new Set<RoomListener>();
    listeners.add(listener);
    this.listeners.set(person, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.listeners.get(person) === listeners) this.listeners.delete(person);
    };
  }
  async close(): Promise<void> { this.buttonsClosed = true; if (this.buttonsTimer) clearTimeout(this.buttonsTimer); this.buttonsTimer = null; this.buttonsArmedAt = null; this.buttonsYielding = false; this.listeners.clear(); this.creationHints.clear(); this.directory.close(); this.agentSearch.close(); this.agentReadBuckets.clear(); this.assistant.close(); await this.agents.close(); await this.postReplies.close(); }
  /** The direct-chat receiver shares this stream without changing its grant-backed delivery path. */
  publish(event: RoomEvent): void { this.emit(event); }
  /** C owns invitation checks; these synchronous effects remain on its current SQL transaction. */
  invitationHost(): RoomInvitationHost {
    const room = (db: DB, id: string) => {
      const row = this.room(db, id);
      if (row.assistant_for) throw new HubRoomRefusal(403, "denied");
      if (row.archived) throw new HubRoomRefusal(409, "archived");
      return { id, name: row.name, people: (db.prepare("SELECT COUNT(*) n FROM hub_room_members WHERE room_id=? AND kind='person'").get(id) as { n: number }).n };
    };
    const owned = (db: DB, id: string, owner?: string) => {
      const e = readExposure(db, id);
      if (!e || owner !== undefined && e.owner !== owner) throw new HubRoomRefusal(404, "not-found"); return e;
    };
    return Object.freeze({
      managerRoom: (db: DB, id: string, actor: string) => { this.member(db, id, actor, true); return room(db, id); },
      room,
      publishedExposure: (db: DB, id: string) => { const e = owned(db, id);
        if (exposureOf(e).state !== "published") throw new HubRoomRefusal(403, "denied");
        return { id, name: e.display_name, owner: { id: e.owner, name: this.name(db, e.owner) } }; },
      addAgentMember: (db: DB, tx: HubTx, id: string, exposure: string, owner: string) => this.addAgentMember(db, tx, id, exposure, owner),
      roomsForExposure: (db: DB, id: string, owner: string) => { owned(db, id, owner);
        return db.prepare(`SELECT r.id,r.name,m.id memberId,(SELECT COUNT(*) FROM hub_room_members p WHERE p.room_id=r.id AND p.kind='person') people
          FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id WHERE m.kind='agent' AND m.subject=? AND m.owner_at_join=? ORDER BY r.name,r.id`)
          .all(id, owner) as { id: string; name: string; memberId: string; people: number }[]; },
      changed: ({ roomId, ownerId, membershipChanged }) => {
        if (!this.core.live()) return;
        this.emit({ type: "invitation.changed", roomId, data: {}, audiencePerson: ownerId });
        if (!membershipChanged) return;
        this.emit({ type: "member.changed", roomId, data: { roomId } });
        this.emit({ type: "room.changed", roomId, data: { roomId } });
        const latest = this.core.atomic(db => db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? ORDER BY sequence DESC LIMIT 1").get(roomId) as PostRow | undefined);
        if (latest?.author_kind === "system") this.emit({ type: "message.added", roomId, data: { roomId, message: this.projection(latest) }, sequence: latest.sequence });
      },
    } satisfies RoomInvitationHost);
  }
  async roomsForExposure(ctx: HubRequestContext, exposure: string) {
    const me = await this.who(ctx); return this.core.atomic(db => this.invitationHost().roomsForExposure(db, exposure, me), this.fence(ctx));
  }
  /**
   * M-4183 owner-manage-v1 `rooms`: one page of the rooms this owner's agent is in, by room name then id, after `after`.
   * `limit` rows at most; the owner handler adds its byte bound. Same rows as roomsForExposure.
   */
  async roomsForExposurePage(ctx: HubRequestContext, exposure: string, after: { name: string; id: string } | null, limit: number) {
    const me = await this.who(ctx);
    return this.core.atomic(db => {
      const e = readExposure(db, exposure); if (!e || e.owner !== me) throw new HubProtocolError("not-found");
      return db.prepare(`SELECT r.id,r.name,(SELECT COUNT(*) FROM hub_room_members p WHERE p.room_id=r.id AND p.kind='person') people
        FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id WHERE m.kind='agent' AND m.subject=? AND m.owner_at_join=?
        ${after ? "AND (r.name>? OR (r.name=? AND r.id>?))" : ""} ORDER BY r.name,r.id LIMIT ?`)
        .all(...[exposure, me, ...(after ? [after.name, after.name, after.id] : []), limit]) as { id: string; name: string; people: number }[];
    }, this.fence(ctx));
  }
  /**
   * M-4183 owner-manage-v1 `room-remove` (design §5, G4): the owner's own agent leaves one room. In one write fence: the
   * exposure is this owner's, on this Fleet, not personal; the room's member row is that agent's (`kind='agent'`, the
   * exposure, `owner_at_join` the owner). No member id is taken, so no person and no other agent can be removed, and a room
   * manager's rights never apply. Afterwards, as changeMember: the agent sweep and `member.changed`.
   */
  async removeAgent(ctx: HubRequestContext, roomId: string, exposureId: string, fleetId: string, record?: import("../catalog.js").HubOwnerRecord<void>) {
    const me = await this.who(ctx);
    this.core.atomic((db, tx) => {
      const e = readExposure(db, exposureId);
      if (!e || e.owner !== me || e.fleet_id !== fleetId || e.source_kind === "personal") throw new HubProtocolError("not-found");
      const target = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=? AND owner_at_join=?").get(roomId, exposureId, me) as MemberRow | undefined;
      if (!target) throw new HubProtocolError("not-found");
      if (this.room(db, roomId).assistant_for) throw new HubProtocolError("denied");
      db.prepare("DELETE FROM hub_room_members WHERE id=?").run(target.id);
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.member-removed", result: "completed",
        roomId, exposureId, ownerAtEvent: personFromString(me), fleetId });
      record?.(db, tx, undefined);
    }, this.fence(ctx));
    this.agents.sweep(roomId);
    this.emit({ type: "member.changed", roomId, data: { roomId } });
  }
  /** S-699: called after a change that can alter which agents leave questions unanswered. */
  onAnswersChanged?: () => void;
  private emit(event: RoomEvent): void {
    if (event.type === "message.added" || event.type === "message.updated" || event.type === "member.changed" || event.type === "room.changed") this.onAnswersChanged?.();
    this.replay?.record(event);
    let dispatch: RoomDispatch | undefined;
    const notify = (person: string, unread?: UnreadSnapshot, member?: UnreadMember) => {
      const listeners = this.listeners.get(person);
      if (!listeners) return;
      const route = member && { member, multiple: listeners.size > 1 };
      for (const listener of listeners) {
        try { listener(event, unread, route, dispatch); } catch { /* a disconnected viewer cannot fail a committed write */ }
      }
    };
    const addressed = event.audiencePerson ?? event.removedPerson;
    if (addressed) return notify(addressed);
    if (!this.listeners.size || event.readPerson && !this.listeners.has(event.readPerson)) return;
    const people = event.readPerson ? [event.readPerson] : [...this.listeners.keys()];
    let routing: { members: UnreadMember[]; unread: Map<string, UnreadSnapshot> | undefined };
    try {
      routing = this.core.atomic(db => {
        const members = db.prepare(`SELECT id,subject,joined_sequence,read_sequence FROM hub_room_members
          WHERE room_id=? AND kind='person' AND subject IN (SELECT value FROM json_each(?))`)
          .all(event.roomId, JSON.stringify(people)) as UnreadMember[];
        return { members, unread: event.includeUnread || event.type === "unread.changed" ? this.streamUnread(db, event.roomId, members) : undefined };
      });
    } catch { this.replay?.gap(); return; /* a routing failure cannot fail a committed write */ }
    dispatch = prepareRoomDispatch(event, routing.members.length);
    if (dispatch) event = dispatch.event;
    for (const member of routing.members) notify(member.subject, routing.unread?.get(member.subject), member);
  }
  /** One bounded read of the unread ranges for this event's subscribers. Only the aggregate leaves this transaction. */
  private streamUnread(db: DB, roomId: string, members: UnreadMember[]): Map<string, UnreadSnapshot> | undefined {
    if (!members.length) return;
    const start = Math.min(...members.map(member => Math.max(member.joined_sequence, member.read_sequence + 1)));
    const posts = db.prepare(`SELECT p.sequence, p.author_kind, p.author_subject, COALESCE(l.audience_sequence,p.sequence) audience,
      p.answer_to, original.sequence parent ${unreadPosts("?")} AND p.sequence>=? LIMIT ?`)
      .all(roomId, start, STREAM_UNREAD_POSTS + 1) as { sequence: number; author_kind: string; author_subject: string; audience: number; answer_to: string | null; parent: number | null }[];
    if (posts.length > STREAM_UNREAD_POSTS) return;
    const counts = new Map<string, UnreadSnapshot>(), missed = missedInRoom(db, roomId);
    for (const member of members) {
      const floor = member.joined_sequence;
      let count = missed.get(member.id) ?? 0;
      for (const post of posts) {
        if (post.sequence >= floor && post.sequence > member.read_sequence && post.audience >= floor &&
          (post.author_kind !== "person" || post.author_subject !== member.subject) &&
          (post.answer_to === null || post.parent !== null && post.parent >= floor)) count++;
      }
      counts.set(member.subject, { ...member, count });
    }
    return counts;
  }
  private fence(ctx: HubRequestContext) { return { assertCurrent: () => { this.core.check(); if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); } }; }
  private async who(ctx: HubRequestContext): Promise<string> { const person = await ctx.requirePerson(); this.fence(ctx).assertCurrent(); return personKeyString(person); }
  private room(db: DB, id: string): RoomRow {
    const row = readHubSqlRow(db, "SELECT * FROM hub_group_rooms WHERE id=?", id) as RoomRow | undefined;
    if (!row) throw new HubRoomRefusal(404, "not-found"); return row;
  }
  private member(db: DB, id: string, person: string, manager = false): MemberRow {
    this.room(db, id);
    const row = readHubSqlRow(db, "SELECT * FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?", id, person) as MemberRow | undefined;
    if (!row) throw new HubRoomRefusal(403, "not-member");
    if (manager && row.role !== "manager") throw new HubRoomRefusal(403, "denied"); return row;
  }
  private name(db: DB, person: string): string {
    return (readHubSqlRow(db, "SELECT display_name FROM hub_people WHERE person=? UNION ALL SELECT display_name FROM hub_room_people WHERE person=? LIMIT 1", person, person) as { display_name: string } | undefined)?.display_name ?? person;
  }
  private maximum(db: DB, id: string): number { return (readHubSqlRow(db, "SELECT COALESCE(MAX(sequence),0) AS n FROM hub_room_posts WHERE room_id=?", id) as { n: number }).n; }
  private projection(row: PostRow, batchDb?: DB): RoomMessage {
    // A history page already owns a synchronous, fenced transaction. Reuse its
    // database for projection; nested atomic calls would reparse mount state per row.
    const read = <T>(work: (db: DB) => T): T => batchDb ? work(batchDb) : this.core.atomic(work);
    const content = row.deleted_at == null ? this.core.deps.content.get(row.content_ref) : undefined;
    const delivery = row.delivery_id && row.deleted_at == null ? read(db => db.prepare(
      "SELECT state,reason_code,answer_id FROM hub_room_deliveries WHERE id=?").get(row.delivery_id)) as
      { state: string; reason_code: string | null; answer_id: string | null } | undefined : undefined;
    const reactionAck = row.stage === "answered" && delivery?.state === "answered"
      && delivery.reason_code === "acknowledged-by-reaction" && delivery.answer_id === null;
    if (row.deleted_at != null || content === undefined && row.author_kind !== "system"
      && (!row.stage || row.stage === "answered" && !reactionAck)) {
      return { id: row.id, roomId: row.room_id, at: row.created_at, sequence: row.sequence,
        author: { kind: row.author_kind, id: row.author_id, name: row.author_name },
        removed: row.deleted_at != null ? row.deleted_by ?? "author" : "retention", text: "", mentions: [],
        ...(row.deleted_at == null ? { retentionDays: this.core.deps.contentRetentionDays?.() } : {}),
        ...(row.answer_to ? { answerTo: row.answer_to } : {}) };
    }
    let system: RoomSystemEvent | undefined = row.author_kind === "system" && ["room-created", "member-joined", "admin-joined", "poll-closed", "app-rate-limited"].includes(row.author_id)
      ? { kind: row.author_id as "room-created" | "member-joined" | "admin-joined" | "poll-closed" | "app-rate-limited", name: row.author_name } : undefined;
    if (row.author_kind === "system" && row.author_id === "secret-sent") {
      const event = read(db => db.prepare("SELECT agent_name FROM hub_room_secret_events WHERE post_id=?").get(row.id)) as { agent_name: string } | undefined;
      if (event) system = { kind: "secret-sent", name: row.author_name, agent: event.agent_name };
    }
    if(row.author_kind==="system"&&row.author_id==="purpose-changed"){
      const event=read(db=>db.prepare("SELECT purpose FROM hub_room_purpose_events WHERE post_id=?").get(row.id)) as {purpose:string}|undefined;
      if(event)system={kind:"purpose-changed",name:row.author_name,purpose:event.purpose};
    }
    if (row.author_kind === "system" && row.author_id === "office-style-changed") {
      const event = read(db => db.prepare("SELECT style FROM hub_room_office_style_events WHERE post_id=?").get(row.id)) as { style: string } | undefined;
      if (event) system = { kind: "office-style-changed", name: row.author_name, style: event.style };
    }
    if (row.author_kind === "system" && row.author_id === "office-changed") {
      const event = read(db => db.prepare("SELECT enabled FROM hub_room_office_events WHERE post_id=?").get(row.id)) as { enabled: number } | undefined;
      if (event) system = { kind: "office-changed", name: row.author_name, enabled: event.enabled === 1 };
    }
    // Agent rows retain their owner-at-message in author_subject; a later exposure transfer must not relabel history.
    const agent = row.author_kind === "agent" ? read(db => { const e = readExposure(db, row.author_id);
      if(!e && db.prepare("SELECT 1 FROM hub_external_agents WHERE id=?").get(row.author_id))
        return {owner:{name:this.name(db,row.author_subject)},agentKind:"external" as const};
      return { owner: { name: this.name(db, row.author_subject) }, ...(e ? { agentKind: e.source_kind === "personal" ? "personal" as const : "fleet" as const } : {}) }; }) : undefined;
    return { id: row.id, roomId: row.room_id, at: row.created_at, sequence: row.sequence, author: { kind: row.author_kind, id: row.author_id, name: row.author_name, ...agent, ...this.viaAuthor(row, batchDb) },
      ...(system ? { system } : {}), ...this.agentMetadata(row, batchDb), text: content?.question ?? read(db => systemPostLine(db, row)) ?? "", mentions: JSON.parse(row.mentions) as string[],
      ...(row.reply_to ? { replyTo: row.reply_to } : {}), ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
      ...(row.stage === "answered-together" ? { stage: "answered" as const, answeredTogether: row.together_reply ?? undefined } : row.stage ? { stage: row.stage } : {}), ...(row.answer_to ? { answerTo: row.answer_to } : {}), ...this.filesOf(row, batchDb),
      ...read(db => { const a = this.agents.progress(db, row.id), b = this.assistant.progress(db, row.id), gw = this.gatewayProgress(db, row.id);
        const total = (a?.total ?? 0)+(b?.total ?? 0)+(gw?.total ?? 0), failed = (a?.failed ?? 0)+(b?.failed ?? 0)+(gw?.failed ?? 0), blocked = (a?.blocked ?? 0)+(b?.blocked ?? 0)+(gw?.blocked ?? 0);
        const withdrawn = (a?.withdrawn ?? 0)+(b?.withdrawn ?? 0)+(gw?.withdrawn ?? 0);   // M-4399
        const ask = a || b || gw ? { total, answered: (a?.answered ?? 0)+(b?.answered ?? 0)+(gw?.answered ?? 0), working: (a?.working ?? 0)+(b?.working ?? 0)+(gw?.working ?? 0), later: (a?.later ?? 0)+(b?.later ?? 0)+(gw?.later ?? 0),
          ...(failed ? { failed } : {}), ...(blocked ? { blocked } : {}), ...(withdrawn ? { withdrawn } : {}),
          ...(a?.withdrawnBy === "other" || b?.withdrawnBy === "other" ? { withdrawnBy: "other" as const } : {}),   // M-5127
          ...(total === 1 && (failed === 1 || blocked === 1 || withdrawn === 1) && (a?.reason || b?.reason || gw?.reason) ? { reason: (a?.reason || b?.reason || gw?.reason)! } : {}) } : undefined;
        // The retained parent records who asked when the answer was queued. Do not infer from this viewer or the
        // delivery's owner: an agent can ask too, and an absent owner's via post uses its agent member as a fallback id.
        const asker = row.answer_to ? db.prepare(`SELECT p.author_id AS id FROM hub_room_posts p
          WHERE p.id=? AND p.room_id=? AND p.author_kind='person' AND NOT EXISTS
          (SELECT 1 FROM hub_room_agent_operations op WHERE op.post_id=p.id AND op.member_id=p.author_id)`)
          .get(row.answer_to, row.room_id) as { id: string } | undefined : undefined;
        const reason = delivery?.reason_code;
        const policyStatus = reason === "sharing-owner-expired" || reason === "sharing-policy-expired" || reason === "sharing-policy-wait" || reason === "sharing-owner-decision" ? reason
          : reason === "sharing-policy-released" && (row.stage === "working" || row.stage === "queued") ? reason : undefined;
        const stopped = row.stage === "not-answered" && reason === "owner-stopped-sharing";
        const missing = row.stage === "not-answered" && reason === "finished-without-answer";
        const lapsed = row.stage === "not-answered" && reason === "share-needs-reshare";
        // M-4399: an answer that ended because its asker withdrew the question (an agent's delivery, or the room assistant's call).
        const withdrawnRow = row.stage === "not-answered" && (reason === "asker-withdrawn" || reason === "withdrawn-by-other" || row.author_kind === "assistant"
          && !!db.prepare("SELECT 1 FROM hub_room_assistant_calls WHERE reply_id=? AND reason IN ('withdrawn','withdrawn-by-other')").get(row.id));
        const reactions = this.reactions(db, row.id), buttons = row.author_kind === "agent" ? this.buttons.view(db, row.id, id => this.memberName(db, id)) : undefined;
        return { ...(policyStatus ? {reasonCode: policyStatus} : {}), ...(row.stage === "not-answered" && reason === "cannot-answer" ? {reasonCode:"cannot-answer" as const} : {}), ...(reactionAck ? {acknowledgedByReaction:true as const} : {}), ...(lapsed ? {reasonCode:"share-needs-reshare" as const} : {}), ...(withdrawnRow ? { reasonCode: "asker-withdrawn" as const } : {}), ...(missing?{reasonCode:"finished-without-answer" as const}:{}),...(stopped ? { reasonCode: "owner-stopped-sharing" as const } : {}), ...(ask ? { ask } : {}), ...(asker ? { askedBy: asker.id } : {}), ...(this.assistant.warning(db, row.id) ? { warning: "assistant-unavailable" as const } : {}), ...(reactions.length ? { reactions } : {}), ...(buttons ? { buttons } : {}) }; }) };
  }
  /** M-3127: a post's reactions, each emoji in the order it first appeared, its members in the order they reacted. */
  private reactions(db: DB, postId: string): NonNullable<RoomMessage["reactions"]> {
    const rows = db.prepare("SELECT emoji,member_id FROM hub_room_reactions WHERE post_id=? ORDER BY created_at,rowid").all(postId) as { emoji: string; member_id: string }[];
    const out = new Map<string, string[]>();
    for (const r of rows) out.set(r.emoji, [...(out.get(r.emoji) ?? []), r.member_id]);
    return [...out].map(([emoji, members]) => ({ emoji, count: members.length, members }));
  }
  private filesStore(): HubAttachmentStore | undefined { return this.core.deps.attachments ?? undefined; }
  private store(): HubAttachmentStore { const s = this.filesStore(); if (!s) throw new HubProtocolError("incompatible"); return s; }
  /** M-3125: a post's files, in order (none when the Hub has no attachment store). */
  private filesOf(row: PostRow, batchDb?: DB): { files?: GroupRoomFileView[] } {
    const store = this.filesStore(); if (!store) return {};
    const read = <T>(work: (db: DB) => T): T => batchDb ? work(batchDb) : this.core.atomic(work);
    const refs = read(db => [...store.forMessage(db, row.id, "question"), ...store.forMessage(db, row.id, "answer")]);
    return refs.length ? { files: refs.map(r => groupFileView(row.room_id, r)) } : {};
  }
  private viaAuthor(row: PostRow, batchDb?: DB): { name?: string; via?: { id: string; name: string; kind: "app" | "agent" } } {
    const read = <T>(work: (db: DB) => T): T => batchDb ? work(batchDb) : this.core.atomic(work);
    return read(db => {
      const app = this.appPosts ? db.prepare("SELECT app_id,app_name FROM hub_mcp_room_posts WHERE post_id=?").get(row.id) as { app_id: string; app_name: string } | undefined : undefined;
      if(app)return {via:{id:app.app_id,name:app.app_name,kind:"app" as const}};
      const op = db.prepare("SELECT exposure_id,person_name,via_name FROM hub_room_agent_operations WHERE post_id=? AND receipt_id IS NOT NULL").get(row.id) as { exposure_id: string; person_name: string; via_name: string } | undefined;
      return op ? { name: op.person_name, via: { id: op.exposure_id, name: op.via_name,kind:"agent" as const } } : {}; });
  }
  private agentMetadata(row: PostRow, batchDb?: DB): { proactive?: true; system?: RoomSystemEvent } {
    const read = <T>(work: (db: DB) => T): T => batchDb ? work(batchDb) : this.core.atomic(work);
    return read(db => {
      const stop = db.prepare("SELECT source_id,reason,name,retry_at FROM hub_room_agent_stops WHERE post_id=?").get(row.id) as { source_id: string; reason: "all" | "ambiguous" | "depth" | "rate" | "capacity"; name: string; retry_at: number | null } | undefined;
      if (stop) return { system: { kind: "agent-mention-stopped", reason: stop.reason, name: stop.name, sourceId: stop.source_id, ...(stop.retry_at !== null ? { retryAt: stop.retry_at } : {}) } };
      return db.prepare("SELECT 1 FROM hub_room_agent_operations WHERE post_id=? AND receipt_id IS NULL").get(row.id) ? { proactive: true } : {};
    });
  }
  private stop(db: DB, tx: HubTx, source: PostRow, reason: "all" | "ambiguous" | "depth" | "rate" | "capacity", name = source.author_name, retryAt?: number): void {
    const sourceAgent = (db.prepare("SELECT exposure_id FROM hub_room_agent_operations WHERE post_id=?").get(source.id) as { exposure_id: string } | undefined)?.exposure_id ?? source.author_id;
    const coalesce = reason === "rate" ? JSON.stringify(["rate", source.room_id, sourceAgent, Math.ceil(retryAt! / 60_000)]) : JSON.stringify([source.id, reason, name]);
    if (db.prepare("SELECT 1 FROM hub_room_agent_stops WHERE coalesce_key=?").get(coalesce)) return;
    const text = systemLines.mentionStopped(reason, name, retryAt);
    const row = this.insert(db, tx, source.room_id, { kind: "system", id: "agent-mention-stopped", subject: "system", name }, text);
    if (source.sequence !== undefined) { const l = this.automation.lineage(db, source);
      db.prepare("INSERT INTO hub_room_post_lineage VALUES(?,?,?,?,NULL)").run(row.id, l.root_id, l.depth, l.audience_sequence); }
    db.prepare("INSERT INTO hub_room_agent_stops VALUES(?,?,?,?,?,?)").run(row.id, source.id, reason, name, retryAt ?? null, coalesce);
    countChainStop(db, reason, this.core.now());
    this.core.audit(tx, { requestId: source.id, actor: { kind: "person", person: personFromString(source.author_subject) }, action: "room.agent-mention-stopped", result: "completed", roomId: source.room_id, messageId: row.id, contentRef: row.content_ref });
  }
  /** Both answers and proactive posts use this transaction, once, before any external delivery. */
  /** The room's members by the names an @ can use: people (and their login), and agents whose owner still publishes them. */
  private mentionMembers(db: DB, roomId: string): MentionMember[] {
    return (db.prepare("SELECT * FROM hub_room_members WHERE room_id=?").all(roomId) as MemberRow[]).flatMap(m => {
      if (m.kind === "person") { const p = db.prepare("SELECT login_label FROM hub_people WHERE person=? UNION ALL SELECT login_label FROM hub_room_people WHERE person=? LIMIT 1").get(m.subject, m.subject) as { login_label: string } | undefined;
        return [{ ...m, name: this.name(db, m.subject), login: p?.login_label }]; }
      const e = m.kind === "agent" ? readExposure(db, m.subject) : undefined;
      return e && e.owner === m.owner_at_join ? [{ ...m, name: e.display_name }] : [];
    }) as MentionMember[];
  }
  /** Routes a post's @s; returns how many agents it reached. */
  private agentMentions(db: DB, tx: HubTx, post: PostRow): number {
    const operation = db.prepare("SELECT exposure_id,receipt_id FROM hub_room_agent_operations WHERE post_id=?").get(post.id) as { exposure_id: string; receipt_id: string | null } | undefined;
    const sourceId = operation?.exposure_id ?? post.author_id, onBehalf = !!operation?.receipt_id;
    const source = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=? AND owner_at_join=?").get(post.room_id, sourceId, post.author_subject) as MemberRow | undefined;
    if (!source) return 0;
    const members = this.mentionMembers(db, post.room_id);
    const resolved = resolveRoomMentions(this.core.deps.content.get(post.content_ref)?.question ?? "", members, onBehalf ? "" : sourceId), accepted: string[] = [],refusedPersonal:string[]=[];
    if (resolved.all && !onBehalf) this.stop(db, tx, post, "all");
    const targets = resolved.all && onBehalf ? members.filter(m => m.kind === "agent"
      && (readExposure(db,m.subject)?.source_kind!=="personal"||resolved.agents.includes(m.subject))).map(m => m.subject) : resolved.all ? [] : resolved.agents;
    for (const name of resolved.ambiguous) this.stop(db, tx, post, "ambiguous", name);
    let paceChecked = false;
    for (const target of [...resolved.people, ...targets]) {
      const agent = targets.includes(target);
      if(agent&&readExposure(db,target)?.source_kind==="personal"&&!onBehalf){refusedPersonal.push(readExposure(db,target)!.display_name);continue;}
      const recipient = members.find(m => agent ? m.kind === "agent" && m.subject === target : m.kind === "person" && m.id === target);
      if (recipient && (db.prepare("SELECT joined_sequence FROM hub_room_members WHERE id=?").get(recipient.id) as { joined_sequence: number }).joined_sequence > this.automation.lineage(db, post).audience_sequence) continue;
      if (agent && (db.prepare("SELECT COUNT(*) n FROM hub_room_deliveries WHERE state IN ('queued','sent')").get() as { n: number }).n + accepted.filter(id => targets.includes(id)).length >= 4096) { this.stop(db, tx, post, "capacity"); continue; }
      if (agent && this.automation.depth(db, post) >= 3) { this.stop(db, tx, post, "depth"); continue; }
      // M-4239: a person's own message, posted by their agent, spent the agent's action when it was posted: who it
      // @-mentions is theirs to choose, each target bounded by the room's 30 a minute only. Each target of an agent's own
      // post is one of the agent's actions too (the loop guard). Prism on #4954: the first agent it would reach takes the
      // person's M-4217 turn (shared with their browser and AI-app posts); it is charged only when one is reached.
      if (agent && onBehalf && !paceChecked) {
        paceChecked = true; const paced = this.agentPace.admit(post.author_subject);
        if (paced !== null) { this.stop(db, tx, post, "rate", post.author_name, paced); break; }
      }
      const retryAt = this.automation.admit(db, post.room_id, sourceId, onBehalf);
      if (retryAt !== null) { this.stop(db, tx, post, "rate", post.author_name, retryAt); break; }
      accepted.push(target);
    }
    if (resolved.all && onBehalf) accepted.push("all");
    recordPersonalMentionRefusals(this.core,db,tx,post,sourceId,[...new Set(refusedPersonal)]);
    runHubSql(db, "UPDATE hub_room_posts SET mentions=? WHERE id=?", JSON.stringify(accepted), post.id);
    this.agents.enqueue(db, tx, { ...post, mentions: JSON.stringify(accepted.filter(id => id !== "all")) }, source.id);
    return accepted.filter(id => targets.includes(id)).length;
  }
  private agentEffects(id: string): void {
    this.agents.publishQueued(id);
    const rows = this.core.atomic(db => db.prepare("SELECT p.* FROM hub_room_agent_stops s JOIN hub_room_posts p ON p.id=s.post_id WHERE s.source_id=? ORDER BY p.sequence").all(id) as PostRow[]);
    for (const row of rows) this.emit({ type: "message.added", roomId: row.room_id, data: { roomId: row.room_id, message: this.projection(row) }, sequence: row.sequence });
  }
  private async agentSource(exposureId: string, link: HubLinkContext) {
    const current = () => this.core.live() && link.current();
    if (!current()) throw new HubProtocolError("stale");
    if (!["welcome-caps-v1", "room-ask-v1", HUB_ROOM_POST_CAPABILITY].every(f => link.features.has(f))) throw new HubProtocolError("denied");
    const owned = (db: DB) => {
      const e = readExposure(db, exposureId);
      if (!e || e.owner !== personKeyString(link.owner) || e.fleet_id !== link.fleetId || exposureOf(e).state !== "published") throw new HubProtocolError("denied");
      return e;
    };
    this.core.atomic(owned);
    const permit = await this.core.groupExposure(exposureId, null, { requestId: exposureId, current });
    if (!await this.core.eligible(link.owner)) throw new HubProtocolError("denied");
    const fence = { assertCurrent: () => { permit.assertCurrent(); if (!current()) throw new HubProtocolError("stale"); } };
    const source = this.core.atomic(owned, fence); return { source, fence };
  }
  async agentRooms(input: unknown, link: HubLinkContext): Promise<HubRoomListResult> {
    const body = validated(roomListSchema, input), { source, fence } = await this.agentSource(body.exposureId, link);
    return this.core.atomic(db => {
      this.agentRead(source.owner);
      const rooms = this.agentRoomChoices(db, source.id, source.owner);
      return { ok: true, exposureId: source.id, rooms: rooms.slice(0, 200), ...(rooms.length > 200 ? { truncated: true } : {}) };
    }, fence);
  }
  private agentRead(owner: string): void {
    const at = this.core.now(); for (const [key, b] of this.agentReadBuckets) if (at < b.at || at - b.at >= 60_000) this.agentReadBuckets.delete(key);
    const b = this.agentReadBuckets.get(owner);
    if (b ? b.count >= 30 : this.agentReadBuckets.size >= 1024) throw new HubProtocolError("backpressure");
    this.agentReadBuckets.set(owner, { at: b?.at ?? at, count: (b?.count ?? 0) + 1 });
  }
  async agentHistory(input:unknown,link:HubLinkContext):Promise<HubRoomHistoryResult>{
    const body=validated(roomHistorySchema,input);
    if(!link.features.has(HUB_ROOM_HISTORY_CAPABILITY))throw new HubProtocolError("incompatible");
    const {source,fence}=await this.agentSource(body.exposureId,link);
    return this.core.atomic(db=>{
      this.agentRead(source.owner);
      const rooms=db.prepare(`SELECT r.id,m.id AS member,m.joined_sequence AS floor FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id
        WHERE m.kind='agent' AND m.subject=? AND m.owner_at_join=? AND r.assistant_for IS NULL AND (r.id=? OR r.name=?) ORDER BY r.id LIMIT 2`).all(source.id,source.owner,body.room,body.room) as {id:string;member:string;floor:number}[];
      const room=rooms.find(r=>r.id===body.room)??(rooms.length===1?rooms[0]:undefined);
      if(!room)return {ok:false,code:"not-found"};
      const binding=historyBinding(source.id,source.owner,room.id,room.member,room.floor);
      // Exactly the member floor and inherited audience boundary, including the original question of an answer.
      // Exclude human-only notices before pagination, including cursor validation.
      const visible=`room_id=? AND NOT (author_kind='system' AND author_id='secret-sent') AND sequence>=? AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=hub_room_posts.id),sequence)>=?
        AND (answer_to IS NULL OR EXISTS(SELECT 1 FROM hub_room_posts original WHERE original.id=hub_room_posts.answer_to AND original.room_id=hub_room_posts.room_id AND original.sequence>=?))`;
      let until=Number.MAX_SAFE_INTEGER;
      if(body.cursor){
        const id=readHistoryCursor(body.cursor,binding);if(!id)return {ok:false,code:"stale"};
        const row=db.prepare(`SELECT sequence FROM hub_room_posts WHERE id=? AND ${visible}`).get(id,room.id,room.floor,room.floor,room.floor) as {sequence:number}|undefined;
        if(!row)return {ok:false,code:"stale"};until=row.sequence;
      }
      if(!spendRoomHistory(db,source.id,this.core.now()))return {ok:false,code:"rate-limited",retryAt:(Math.floor(this.core.now()/3600_000)+1)*3600_000};
      const rows=db.prepare(`SELECT * FROM hub_room_posts WHERE ${visible} AND sequence<? AND (stage IS NULL OR stage='answered')
        AND NOT EXISTS(SELECT 1 FROM hub_room_deliveries d WHERE d.id=hub_room_posts.delivery_id AND d.state='answered' AND d.reason_code='acknowledged-by-reaction' AND d.answer_id IS NULL)
        ORDER BY sequence DESC LIMIT ?`).all(room.id,room.floor,room.floor,room.floor,until,(body.limit??20)+1) as PostRow[];
      const messages:Extract<HubRoomHistoryResult,{ok:true}>["messages"]=[];
      const page = rows.slice(0,body.limit??20);
      const files = link.features.has(HUB_ROOM_FILE_COUNT_CAPABILITY)
        ? this.filesStore()?.countsForMessages(db, room.id, page.filter(row => row.deleted_at === null).map(row => row.id))
        : undefined;
      const result=()=>({ok:true as const,roomId:room.id,note:ROOM_HISTORY_NOTE as typeof ROOM_HISTORY_NOTE,messages:[...messages].reverse(),
        ...(messages.length<rows.length&&messages.length?{next_cursor:historyCursor(binding,messages[messages.length-1]!.id)}:{})});
      for(const row of page){
        const raw=this.core.deps.content.get(row.content_ref)?.question??systemPostLine(db,row)??"",text=boundedRoomText(raw,2048);
        const by=this.viaAuthor(row);
        const fileCount = files?.get(row.id);
        messages.push({id:row.id,sequence:row.sequence,at:row.created_at,author:{kind:row.author_kind,name:boundedRoomText(by.name??row.author_name,256),...(by.via?{via:{kind:by.via.kind,name:boundedRoomText(by.via.name,256)}}:{})},text,...(text!==raw?{truncated:true as const}:{}),...(fileCount?{fileCount}:{})});
        if(Buffer.byteLength(JSON.stringify(result()))>ROOM_HISTORY_BYTES){messages.pop();break;}
      }
      return result();
    },fence);
  }
  async agentMembers(input: unknown, link: HubLinkContext): Promise<HubRoomMembersResult> {
    const body = validated(roomMembersSchema, input);if(body.v2&&!link.features.has(HUB_ROOM_MEMBERS_CAPABILITY))throw new HubProtocolError("incompatible");
    const { source, fence } = await this.agentSource(body.exposureId, link); this.agentRead(source.owner);
    return this.core.atomic(db => {
      const rows = db.prepare(`SELECT r.id,r.name FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id WHERE m.kind='agent' AND m.subject=? AND m.owner_at_join=? AND r.archived=0 AND r.assistant_for IS NULL AND (r.id=? OR r.name=?) ORDER BY r.id LIMIT 201`).all(source.id, source.owner, body.room, body.room) as { id: string; name: string }[];
      const room = rows.find(r => r.id === body.room) ?? (rows.length === 1 ? rows[0] : undefined);
      if (!room) {const choices=rows.slice(0,200);if(body.v2)while(Buffer.byteLength(JSON.stringify({ok:false,code:"ambiguous-room",rooms:choices}))>8192)choices.pop();return rows.length?{ok:false,code:"ambiguous-room",rooms:choices}:{ok:false,code:"not-found"};}
      if(body.v2){
        const roomRow=this.room(db,room.id);
        const roster=(db.prepare("SELECT * FROM hub_room_members WHERE room_id=? ORDER BY kind,id").all(room.id) as MemberRow[]).map(m=>{
          if(m.kind==="assistant")return {id:"assistant",kind:"assistant" as const,name:"Hub assistant",presence:this.assistant.presence(room.id),intro:"Hub assistant. Answers from this room's chat.",mentionable:false as const};
          if(m.kind==="agent"){const e=readExposure(db,m.subject);return {id:m.subject,kind:m.kind,name:e?.display_name??m.subject,presence:this.agents.presence(m.subject).presence,owner:{name:this.name(db,m.owner_at_join??"")},intro:agentIntro(db,m.subject).intro};}
          // M-3594: a person's id is their stable Hub person id (realm/objectId, as a 1:1 question's asker id), not this
          // room's membership row, so an agent can tell one person apart across rooms and private questions.
          return {id:m.subject,kind:m.kind,name:this.name(db,m.subject),presence:db.prepare("SELECT 1 FROM hub_sessions WHERE person=? AND state='active' AND expires_at>?").get(m.subject,this.core.now())?"online":"offline"};
        });
        return pageRoomMembers(room.id,roomRow.purpose,link.features.has("external-agent-v1")?[...roster,...this.externalRoster(db,room.id)]:roster,body,JSON.stringify([source.id,source.owner]));
      }
      const members = (db.prepare("SELECT * FROM hub_room_members WHERE room_id=? ORDER BY kind,id LIMIT 201").all(room.id) as MemberRow[]).map(m => {
        if (m.kind === "assistant") return { id: "assistant", kind: m.kind, name: "Hub assistant", presence: this.assistant.presence(room.id) };
        if (m.kind === "agent") { const e = readExposure(db, m.subject); return { id: m.subject, kind: m.kind, name: e?.display_name ?? m.subject, owner: { name: this.name(db, m.owner_at_join ?? "") }, ...this.agents.presenceFor(m.subject, personKeyString(link.owner), db) }; }
        return { id: m.subject, kind: m.kind, name: this.name(db, m.subject), presence: db.prepare("SELECT 1 FROM hub_sessions WHERE person=? AND state='active' AND expires_at>?").get(m.subject, this.core.now()) ? "online" : "offline" };
      });
      const visible=link.features.has("external-agent-v1")?[...members,...this.externalRoster(db,room.id).map(({intro,...m})=>m)]:members;
      if(visible.length>200)throw new HubProtocolError("backpressure");
      return {ok:true,roomId:room.id,members:visible};
    }, fence);
  }
  async agentPeople(input: unknown, link: HubLinkContext): Promise<HubPeopleSearchResult> {
    const body = validated(peopleSearchSchema, input), { source, fence } = await this.agentSource(body.exposureId, link); this.agentRead(source.owner);
    const current = async () => { fence.assertCurrent(); if (!await this.core.eligible(link.owner)) throw new HubProtocolError("denied"); fence.assertCurrent(); return { kind: "directory" as const, person: link.owner, sessionId: `member:${source.owner}` }; };
    const ctx: HubRequestContext = { requestId: randomUUID(), isCurrent: () => { try { fence.assertCurrent(); return true; } catch { return false; } },
      current, requirePerson: async () => (await current()).person, requireAdmin: async () => { throw new HubProtocolError("denied"); } };
    const raw = await this.agentSearch.search(ctx, source.id, { exposureRevision: source.revision, kind: "person", q: body.q }); fence.assertCurrent();
    const found = validated(z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), people: z.array(z.object({ person: z.object({ realm: z.string(), objectId: uuid }), login: z.string(), displayName: z.string() })).max(20), truncated: z.boolean() }), z.object({ ok: z.literal(false), reason: z.string() })]), raw);
    if (!found.ok) return { ok: false, code: found.reason === "limited" ? "backpressure" : "unavailable" };
    return { ok: true, people: found.people.map(p => ({ id: personKeyString(p.person), name: p.displayName, login: p.login })), truncated: found.truncated };
  }
  private agentRoomChoices(db: DB, exposure: string, owner: string) {
    return db.prepare(`SELECT r.id,r.name FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id
      WHERE m.kind='agent' AND m.subject=? AND m.owner_at_join=? AND r.archived=0 AND r.assistant_for IS NULL ORDER BY r.name,r.id LIMIT 201`).all(exposure, owner) as { id: string; name: string }[];
  }
  async agentPost(input: unknown, link: HubLinkContext): Promise<HubRoomPostResult> {
    const body = validated(roomPostSchema, input), { source, fence } = await this.agentSource(body.exposureId, link);
    if(body.direct||body.attachments&&(!link.features.has(HUB_ROOM_POST_FILES_CAPABILITY)||!this.core.deps.attachments))throw new HubProtocolError("incompatible");
    if(body.mentionFeedback&&!link.features.has(HUB_ROOM_MENTION_FEEDBACK_CAPABILITY))throw new HubProtocolError("incompatible");
    const {mentionFeedback:_feedback,...operation}=body;
    const digest = createHash("sha256").update(JSON.stringify(operation)).digest("hex"); let added = false, paced = false; let refusedEffects: string | undefined;
    const result = this.core.atomic((db, tx): HubRoomPostResult => {
      const old = db.prepare("SELECT * FROM hub_room_agent_operations WHERE exposure_id=? AND idempotency_key=?").get(source.id, body.idempotencyKey) as { digest: string; room_id: string; post_id: string; owner: string; fleet_id: string; at: number; member_id: string } | undefined;
      if (old) {
        if (old.digest !== digest) return { ok: false, code: "conflict" };
        const member = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=? AND owner_at_join=?").get(old.room_id, source.id, source.owner) as MemberRow | undefined;
        const row = db.prepare("SELECT * FROM hub_room_posts WHERE id=?").get(old.post_id) as PostRow;
        if (!member || member.id !== old.member_id || row.sequence < member.joined_sequence || old.owner !== source.owner || old.fleet_id !== source.fleet_id || this.room(db, old.room_id).archived) return { ok: false, code: "denied" };
        return { ok: true, roomId: old.room_id, messageId: old.post_id, at: old.at };
      }
      const matches = (byId: boolean) => db.prepare(`SELECT r.id,r.name FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id
        WHERE m.kind='agent' AND m.subject=? AND m.owner_at_join=? AND r.archived=0 AND r.assistant_for IS NULL AND ${byId ? "r.id" : "r.name"}=? ORDER BY r.id LIMIT 201`)
        .all(source.id, source.owner, body.room) as { id: string; name: string }[];
      const exact = matches(true)[0], named = exact ? [] : matches(false), room = exact ?? (named.length === 1 ? named[0] : undefined);
      if (!room) return named.length > 1 ? { ok: false, code: "ambiguous-room", rooms: named.slice(0, 200) } : { ok: false, code: "not-found" };
      const membership = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(room.id, source.id) as MemberRow;
      if (body.onBehalfOf) { const all = resolveRoomMentions(body.text, [], "").all;
        if (all && !this.room(db, room.id).all_mention && !db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=? AND role='manager'").get(room.id, source.owner)) return { ok: false, code: "denied" }; }
      const retryAt = this.automation.admit(db, room.id, source.id);
      if (retryAt !== null) {
        const prior = db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? AND author_kind='agent' AND author_id=? AND stage IS NULL ORDER BY sequence DESC LIMIT 1").get(room.id, source.id) as PostRow | undefined;
        const notice = prior ?? { id: `rate:${source.id}:${room.id}:${retryAt}`, room_id: room.id, author_id: source.id, author_name: source.display_name, author_subject: source.owner } as PostRow;
        // M-4239: on a person's behalf, the notice names them as their posts read ("<person> via <agent>").
        this.stop(db, tx, notice, "rate", body.onBehalfOf ? `${this.name(db, source.owner)} via ${source.display_name}` : source.display_name, retryAt); refusedEffects = notice.id;
        return { ok: false, code: "rate-limited", retryAt };
      }
      const humanName = body.onBehalfOf ? this.name(db, source.owner) : null;
      const ownerMember = body.onBehalfOf ? db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(room.id, source.owner) as { id: string } | undefined : undefined;
      const post = this.insert(db, tx, room.id, { kind: body.onBehalfOf ? "person" : "agent", id: body.onBehalfOf ? ownerMember?.id ?? membership.id : source.id,
        subject: source.owner, name: body.onBehalfOf ? `${humanName} via ${source.display_name}` : source.display_name }, body.text);
      // #5845: the files bind in the post's own transaction; one that is refused undoes the post.
      if (body.attachments) this.core.deps.attachments!.bindAnswer(db, body.attachments, post.id, room.id, link.fleetId);
      db.prepare("INSERT INTO hub_room_agent_operations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(source.id, body.idempotencyKey, digest, body.room, room.id, post.id, source.owner, source.fleet_id, post.created_at,
        membership.id, body.onBehalfOf?.receiptId ?? null, humanName, body.onBehalfOf ? source.display_name : null);
      if (body.onBehalfOf) this.automation.onBehalf(db, post, source.owner, body.onBehalfOf.receiptId, source.id); else this.automation.proactive(db, post);
      this.core.audit(tx, { requestId: post.id, actor: { kind: "person", person: link.owner }, action: "room.agent-post", result: "completed", roomId: room.id, messageId: post.id, exposureId: source.id, fleetId: link.fleetId, contentRef: post.content_ref });
      paced = this.agentMentions(db, tx, post) > 0 && !!body.onBehalfOf; added = true;
      return { ok: true, roomId: room.id, messageId: post.id, at: post.created_at };
    }, fence);
    // M-4239: the person's turn, counted once committed (Prism #4909) and only when it reached an agent.
    if (added && paced) this.agentPace.record(source.owner);
    if (added && result.ok) {
      const row = this.core.atomic(db => db.prepare("SELECT * FROM hub_room_posts WHERE id=?").get(result.messageId) as PostRow);
      this.emit({ type: "message.added", roomId: row.room_id, data: { roomId: row.room_id, message: this.projection(row) }, sequence: row.sequence, includeUnread: true });
      this.agentEffects(row.id); this.agents.wake();
    }
    if (refusedEffects) this.agentEffects(refusedEffects);
    if(result.ok&&body.mentionFeedback&&link.features.has(HUB_ROOM_MENTION_FEEDBACK_CAPABILITY)){
      const mentionRefusals=personalMentionRefusals(this.core,result.messageId,body.exposureId);
      if(mentionRefusals)return {...result,mentionRefusals};
    }
    return result;
  }
  private insert(db: DB, tx: HubTx, roomId: string, author: { kind: PostRow["author_kind"]; id: string; subject: string; name: string }, text: string,
    mentions: string[] = [], key: string | null = null, digest = "", replyTo: string | null = null): PostRow {
    const row: PostRow = { id: randomUUID(), room_id: roomId, sequence: this.maximum(db, roomId) + 1, author_kind: author.kind, author_id: author.id,
      author_subject: author.subject, author_name: author.name, content_ref: this.core.deps.content.put(tx, { question: text }), digest, mentions: JSON.stringify(mentions),
      reply_to: replyTo, idempotency_key: key, created_at: this.core.now() };
    runHubSql(db, `INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,digest,mentions,reply_to,idempotency_key,created_at)
      VALUES(@id,@room_id,@sequence,@author_kind,@author_id,@author_subject,@author_name,@content_ref,@digest,@mentions,@reply_to,@idempotency_key,@created_at)`, row);
    return row;
  }
  bindSecret(operation: string, target: SecretTarget): void {
    this.core.atomic(db => bindSecretOperation(db, operation, target, this.core.now()));
  }

  /** Only a confirmed save or its authenticated status check calls this. No generic post,
   * mentions, notification delivery or agent input. Neither id is a client idempotency key. */
  confirmSecret(operation: string, t: SecretTarget, result: SecretResult, eligible: (db: DB) => boolean): void {
    if (result.state !== "stored") return;
    const post = this.core.atomic((db, tx) => {
      if (!eligible(db) || !consumeSecretOperation(db, operation, t) || t.source !== "room") return;
      const room = t.conversation;
      const me = personKeyString({ realm: t.realm, objectId: t.person });
      const e = readExposure(db, t.exposure);
      if (!e || e.fleet_id !== t.fleet || e.source_kind === "personal" || exposureOf(e).state !== "published" ||
          !db.prepare("SELECT 1 FROM hub_group_rooms WHERE id=? AND archived=0").get(room) ||
          !db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(room, me) ||
          !db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=? AND owner_at_join=?")
            .get(room, t.exposure, e.owner)) return;
      const name = secretEventName(this.name(db, me)), agent = secretEventName(e.display_name);
      if (!name || !agent) return;
      const row = this.insert(db, tx, room, { kind: "system", id: "secret-sent", subject: "system", name },
        name + " sent a secret to " + agent);
      this.core.deps.content.bindMessage?.(tx, row.content_ref, row.id);
      this.core.audit(tx, { requestId: operation, actor: { kind: "person", person: personFromString(me) },
        action: "room.secret-sent", result: "completed", roomId: room, messageId: row.id, exposureId: t.exposure });
      db.prepare("INSERT INTO hub_room_secret_events(post_id,operation,agent_name) VALUES(?,?,?)").run(row.id, operation, agent);
      return row;
    });
    if (post) this.emit({ type: "message.added", roomId: post.room_id,
      data: { roomId: post.room_id, message: this.projection(post) }, sequence: post.sequence });
  }

  private recordPurpose(db:DB,tx:HubTx,id:string,me:string,purpose:string,requestId:string):PostRow{
    const name=this.name(db,me),text=purpose?`${name} set the purpose: ${purpose}`:`${name} cleared the purpose.`;
    const post=this.insert(db,tx,id,{kind:"system",id:"purpose-changed",subject:me,name},text);
    db.prepare("INSERT INTO hub_room_purpose_events VALUES(?,?)").run(post.id,purpose);
    this.core.audit(tx,{requestId,actor:{kind:"person",person:personFromString(me)},action:"room.purpose-changed",result:"completed",roomId:id,messageId:post.id,contentRef:post.content_ref});
    return post;
  }
  /** M-3533 R1: a manager turned the room office on or off — one line, as a purpose change has (§2.1). */
  private recordOffice(db: DB, tx: HubTx, id: string, me: string, enabled: boolean, requestId: string): PostRow {
    const name = this.name(db, me), text = `${name} turned the room office ${enabled ? "on" : "off"}.`;
    const post = this.insert(db, tx, id, { kind: "system", id: "office-changed", subject: me, name }, text);
    db.prepare("INSERT INTO hub_room_office_events VALUES(?,?)").run(post.id, Number(enabled));
    this.core.audit(tx, { requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.office-changed", result: "completed", roomId: id, messageId: post.id, contentRef: post.content_ref });
    return post;
  }
  /** M-3533 R1b: a manager changed the office's style — one line per save (§2.1b), the style by id. */
  private recordOfficeStyle(db: DB, tx: HubTx, id: string, me: string, style: string, requestId: string): PostRow {
    const name = this.name(db, me), text = `${name} changed the room office's style to "${style}"`;
    const post = this.insert(db, tx, id, { kind: "system", id: "office-style-changed", subject: me, name }, text);
    db.prepare("INSERT INTO hub_room_office_style_events VALUES(?,?)").run(post.id, style);
    this.core.audit(tx, { requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.office-style-changed", result: "completed", roomId: id, messageId: post.id, contentRef: post.content_ref });
    return post;
  }
  private unread(db: DB, roomId: string, member: UnreadMember): number {
    return (db.prepare(`SELECT (${UNREAD_FOR_VIEWER}) AS n FROM
      (SELECT ? AS id, ? AS room_id, ? AS joined_sequence, ? AS read_sequence, ? AS subject) viewer`)
      .get(member.id, roomId, member.joined_sequence, member.read_sequence, member.subject) as { n: number }).n;
  }
  /** The viewer index bounds the scan to joined rooms. Count posts separately from
   * members so a room with many readers never multiplies its post history. */
  private countedMembers(db: DB, person: string, roomId?: string) {
    return db.prepare(`SELECT viewer.*,
      COUNT(*) FILTER (WHERE m.kind='person') people,
      COUNT(*) FILTER (WHERE m.kind='agent') agents,
      COUNT(*) FILTER (WHERE m.kind='person' AND EXISTS (
        SELECT 1 FROM hub_sessions s WHERE s.person=m.subject AND s.state='active' AND s.expires_at>?
      )) online,
      (${UNREAD_FOR_VIEWER}) unread
      FROM hub_room_members viewer JOIN hub_room_members m ON m.room_id=viewer.room_id
      WHERE viewer.kind='person' AND viewer.subject=? ${roomId === undefined ? "" : "AND viewer.room_id=?"}
      GROUP BY viewer.room_id`).all(this.core.now(), person, ...(roomId === undefined ? [] : [roomId])) as
      (MemberRow & { people: number; agents: number; online: number; unread: number })[];
  }
  /** A room's row for `member` — always the viewer's own membership (the list, a room.changed projected per recipient).
   *  M-4169: a group room's row carries that viewer's own `role` (no one else's), so a page can draw the room's frame from it.
   *  M-4170: every row carries that viewer's own member id (`memberId`, the room read's `me.id`), so a page whose room read
   *  failed still tells the viewer's own messages from others'. */
  private summary(db: DB, room: RoomRow, member: MemberRow, counts = this.countedMembers(db, member.subject, room.id)[0]) {
    const { people, agents, online, unread } = counts;
    const floor = member.joined_sequence;
    const last = db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? AND sequence>=? AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=hub_room_posts.id),sequence)>=? AND (stage IS NULL OR stage='answered') AND (answer_to IS NULL OR EXISTS(SELECT 1 FROM hub_room_posts original WHERE original.id=hub_room_posts.answer_to AND original.sequence>=?)) ORDER BY sequence DESC LIMIT 1").get(room.id, floor, floor, floor) as PostRow | undefined;
    const mentioned = !!db.prepare(`SELECT 1 FROM hub_room_posts p,json_each(p.mentions) j WHERE p.room_id=? AND p.sequence>=? AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=p.id),p.sequence)>=? AND p.sequence>?
      AND (p.author_kind<>'person' OR p.author_subject<>?) AND j.value IN (?,?) LIMIT 1`).get(room.id, floor, floor, member.read_sequence, member.subject, member.id, member.subject);
    const projected = last ? this.projection(last, db) : undefined;
    const summary = { id: room.id, kind: "group" as const, name: room.name, purpose:room.purpose??"", people, agents, online, unread, lastAt: last?.created_at ?? room.created_at,
      lastText: projected?.text.slice(0, 240) ?? "", ...(projected?.removed ? { lastRemoved: projected.removed } : {}), ...(projected?.system ? { lastSystem: projected.system } : {}), lastAuthor: last?.author_name ?? "", canDeleteOwn: this.core.deps.content.removeMessage !== undefined, mentioned, archived: room.archived === 1, memberId: member.id };
    return room.assistant_for ? { ...summary, kind: "direct" as const, assistant: true,
      ...(db.prepare("SELECT 1 FROM hub_hidden_assistant_chats WHERE room_id=?").get(room.id) ? { hiddenFromList: true } : {}),
      presence: this.assistant.presence(room.id) } : { ...summary, role: member.role };
  }
  async setAssistantChatHidden(ctx: HubRequestContext, roomId: string, hidden: boolean): Promise<void> {
    const person = await this.who(ctx);
    this.core.atomic(db => {
      if (this.room(db, roomId).assistant_for !== person) throw new HubRoomRefusal(404, "not-found");
      if (hidden) db.prepare("INSERT OR IGNORE INTO hub_hidden_assistant_chats(room_id) VALUES(?)").run(roomId);
      else db.prepare("DELETE FROM hub_hidden_assistant_chats WHERE room_id=?").run(roomId);
    }, this.fence(ctx));
  }
  private addAssistant(db: DB, roomId: string): void {
    if (db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='assistant'").get(roomId)) return;
    const room = this.room(db, roomId);
    db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'assistant','assistant','member',?)")
      .run(randomUUID(), roomId, room.history_for_new === "all" ? 0 : this.maximum(db, roomId) + 1);
  }
  private assistantRoom(db: DB, me: string): void {
    if (!this.assistant.availability()?.enabled || db.prepare("SELECT 1 FROM hub_group_rooms WHERE assistant_for=?").get(me)) return;
    const id = randomUUID(); db.prepare("INSERT INTO hub_group_rooms(id,name,created_by,created_at,assistant_for) VALUES(?,'Hub assistant',?,?,?)").run(id, me, this.core.now(), me);
    db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'member',0)").run(randomUUID(), id, me);
    this.addAssistant(db, id);
  }
  private async creationHint(ctx: HubRequestContext, me: string): Promise<boolean> {
    const provider = this.core.deps.roomCreation;
    if (!provider || this.core.atomic(db => canCreateRoom(this.core, db, me))) return false;
    const actor = await ctx.current();
    if (actor.kind !== "directory" || personKeyString(actor.person) !== me) return false;
    const assertSession = () => {
      this.fence(ctx).assertCurrent();
      if (ctx.isIdentityCurrent?.(actor.person, actor.sessionId) !== true) throw new HubProtocolError("revoked");
    };
    assertSession();
    const wall = this.core.now(), elapsed = performance.now();
    const valid = (hint: RoomCreationHint) => hint.provider === provider && wall >= hint.wall && wall < hint.wall + ROOM_CREATION_HINT_MS
      && elapsed >= hint.elapsed && elapsed < hint.elapsed + ROOM_CREATION_HINT_MS;
    for (const [key, hint] of this.creationHints) if (!valid(hint)) this.creationHints.delete(key);
    const key = JSON.stringify([me, actor.sessionId, ctx.application?.id ?? null]);
    let hint = this.creationHints.get(key);
    if (!hint) {
      const value = (async () => {
        try {
          const role = await provider.requireRoomCreation(ctx);
          if (provider !== this.core.deps.roomCreation) return false;
          role.assertCurrent();
          return true;
        }
        catch { return false; } // An unavailable display hint never narrows membership reads.
      })();
      hint = { wall, elapsed, provider, value };
      if (this.creationHints.size >= ROOM_CREATION_HINT_LIMIT) this.creationHints.delete(this.creationHints.keys().next().value!);
      this.creationHints.set(key, hint);
    }
    const result = await hint.value;
    assertSession(); return result;
  }
  async list(ctx: HubRequestContext, chatUse?: { person: string; permit: HubOperationPermit }) {
    const me = await this.who(ctx);
    let roleHint = false;
    try { roleHint = await this.creationHint(ctx, me); } catch { /* Membership/session read retains its own fence. */ }
    let everyone: Awaited<ReturnType<typeof everyoneRoomCreation>>;
    if (!roleHint && !this.core.atomic(db => canCreateRoom(this.core, db, me))) {
      try { everyone = await everyoneRoomCreation(this.core, ctx, me, chatUse); } catch { /* A missing create hint does not hide existing rooms. */ }
    }
    this.agents.sweep();
    return this.core.atomic(db => {
      if(!ctx.application)this.assistantRoom(db, me);
      let canCreateRooms = canCreateRoom(this.core, db, me);
      canCreateRooms ||= roleHint;
      if (!canCreateRooms && everyone) {
        try { canCreateRooms = everyone(db); } catch { /* Permission changed while loading the list. */ }
      }
      return { rooms: this.countedMembers(db, me)
        .map(m => this.summary(db, this.room(db, m.room_id), m, m)).sort((a, b) => b.lastAt - a.lastAt),
        me: { canCreateRooms, assistant: this.assistant.availability()?.enabled === true }, invitations: 0 };
    }, this.fence(ctx));
  }
  /** M-3975: a pasted list of people, for whoever may search room candidates (the same access as `candidates`). */
  async resolveCandidates(ctx: HubRequestContext, input: unknown) {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).join() !== "entries") throw new HubProtocolError("invalid");
    const entries = (input as { entries: unknown }).entries;
    if (!Array.isArray(entries)) throw new HubProtocolError("invalid");
    const me = await this.who(ctx), access = await prepareRoomCreation(this.core, ctx, me,
      db => !!db.prepare(`SELECT 1 FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id
        WHERE m.kind='person' AND m.subject=? AND m.role='manager' AND r.archived=0`).get(me));
    const allowed = access.allows;
    return this.directory.resolve(ctx, me, entries as string[], () => this.core.atomic(db => {
      if (!allowed(db)) throw new HubRoomRefusal(403, "denied");
    }, this.fence(ctx)));
  }
  async candidates(ctx: HubRequestContext, q: string, kind: string, discovery = false, feedback: import("../people-resolve.js").SearchFeedback = {}) {
    if (q.length > 64 || /[\u0000-\u001f\u007f]/.test(q) || !["person", "team", "group", "agent"].includes(kind)) throw new HubProtocolError("invalid");
    const me = await this.who(ctx), access = await prepareRoomCreation(this.core, ctx, me,
      db => !!db.prepare(`SELECT 1 FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id
        WHERE m.kind='person' AND m.subject=? AND m.role='manager' AND r.archived=0`).get(me));
    const allowed = access.allows;
    if (kind === "agent") {
      this.core.atomic(db => { if (!allowed(db)) throw new HubRoomRefusal(403, "denied"); }, this.fence(ctx));
      const catalog = new HubCatalogService(this.core);
      return catalog.withVisible(ctx, view => {
        const hits = [...view.mine.map(e => ({ kind: "agent" as const, id: e.id, name: e.displayName, mine: true, owner: { name: this.core.atomic(db => this.name(db, me)) } })),
          ...view.askable.map(({ exposure: e, ownerName }) => ({ kind: "agent" as const, id: e.id, name: e.displayName, mine: false, owner: { name: ownerName } })),
          ...(view.findable ?? []).map(({ exposure: e, ownerName }) => ({ kind: "agent" as const, id: e.id, name: e.displayName, mine: false, discoverable: true, owner: { name: ownerName } }))]
          .filter(e => e.name.toLowerCase().startsWith(q.trim().toLowerCase())).slice(0, 20);
        this.fence(ctx).assertCurrent(); return this.core.atomic(db => {
          if (!allowed(db)) throw new HubRoomRefusal(403, "denied");
          return hits.map(row => ({ ...row, ...agentIntro(db, row.id) }));
        }, this.fence(ctx));
      }, { roomDiscovery: discovery ? true : undefined, listingRead: true });
    }
    const groupAdmin = kind === "group" ? await this.groupAdmin(ctx) : () => {};
    if (validPeopleQuery(q.trim()) && (kind === "group" && this.core.deps.directory.searchPolicyGroups || kind === "person" && this.core.deps.directory.searchGrantPeople)) {
      return this.directory.search(ctx, me, q.trim(), kind as "person" | "group", () => this.core.atomic(db => {
        if (!allowed(db)) throw new HubRoomRefusal(403, "denied");
        groupAdmin();
      }, this.fence(ctx)), feedback);
    }
    if (kind === "team") {
      const viewer = await teamVisibility(ctx, me);
      return this.core.atomic(db => {
        if (!allowed(db)) throw new HubRoomRefusal(403, "denied");
        return (this.core.deps.roomTeamCandidates?.(db, q.trim(), viewer) ?? []).slice(0, 20).map(row => ({ kind: "team" as const, ...row }));
      }, this.fence(ctx));
    }
    const rows = this.core.atomic(db => {
      if (!allowed(db)) throw new HubRoomRefusal(403, "denied");
      if (kind !== "person") return [];
      const prefix = `${q.trim().replace(/[\\%_]/g, c => `\\${c}`)}%`;
      return db.prepare("SELECT person,display_name,login_label FROM hub_people WHERE status='active' AND (display_name LIKE ? ESCAPE '\\' OR login_label LIKE ? ESCAPE '\\') ORDER BY display_name,person LIMIT 20")
        .all(prefix, prefix) as { person: string; display_name: string; login_label: string }[];
    }, this.fence(ctx));
    const hits: { id: string; name: string; account: string }[] = [];
    for (const row of rows) if (await this.core.eligible(personFromString(row.person))) hits.push({ id: row.person, name: row.display_name, account: row.login_label });
    return this.core.atomic(db => { if (!allowed(db)) throw new HubRoomRefusal(403, "denied");
      return roomPersonLabels(hits);
    }, this.fence(ctx));
  }
  private candidateAccess(ctx: HubRequestContext, me: string) {
    return prepareRoomCreation(this.core, ctx, me, db => !!db.prepare(`SELECT 1 FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id
      WHERE m.kind='person' AND m.subject=? AND m.role='manager' AND r.archived=0 AND r.assistant_for IS NULL`).get(me));
  }
  /**
   * M-4147: only a Hub admin (hub.admin) adds a whole AD group to a room — create, add members, the group preview and
   * the group search. Anyone else picks people or teams; their refusal is 403 `groups-admin-only`. People already in a
   * room through a group stay members (a group is snapshotted into person rows), and removing them is unchanged.
   */
  private groupAdmin(ctx: HubRequestContext): Promise<() => void> {
    return hubAdminForGroups(this.core, ctx, () => new HubRoomRefusal(403, "groups-admin-only"));
  }
  private async groupSelection(ctx: HubRequestContext, me: string, id: string,
    prepared?: Awaited<ReturnType<typeof prepareRoomCreation>>) {
    const access = prepared ?? await this.candidateAccess(ctx, me);
    const admin = await this.groupAdmin(ctx);
    const assertCurrent = () => { this.fence(ctx).assertCurrent(); access.assertCurrent(); admin(); };
    try { return await this.directory.roster(ctx, me, id, assertCurrent); }
    catch (e) {
      if (e instanceof HubRoomRefusal || e instanceof HubProtocolError && ["revoked", "denied", "backpressure"].includes(e.code)) throw e;
      throw new HubRoomRefusal(503, "group-unavailable", { group: id });
    }
  }
  async groupCandidate(ctx: HubRequestContext, id: string) {
    const me = await this.who(ctx), selection = await this.groupSelection(ctx, me, id);
    return { kind: "group", id, name: selection.name, people: selection.people.length };
  }
  async create(ctx: HubRequestContext, input: unknown) {
    const body = validated(createSchema, input), me = await this.who(ctx), access = await prepareRoomCreation(this.core, ctx, me);
    access.assertCurrent();
    const viewer = body.teams.length ? await teamVisibility(ctx, me) : me;
    const teams = this.core.deps.roomTeams;
    const expansion = (db: DB) => {
      if (!body.teams.length) return { teams: [], people: [], missing: [] };
      if (!teams || teams !== this.core.deps.roomTeams) throw new HubProtocolError("unavailable");
      if (body.teams.some(id => !teamInScope(teams, db, id, viewer))) throw new HubProtocolError("invalid");
      const found = teams.expand(db, body.teams); if (found.missing.length) throw new HubProtocolError("invalid"); return found;
    };
    const selected = this.core.atomic(expansion, this.fence(ctx)), image = JSON.stringify(selected);
    const groupPeople: string[] = [];
    for (const group of new Set(body.groups)) groupPeople.push(...(await this.groupSelection(ctx, me, group, access)).people.map(p => p.id));
    const people = [...new Set([me, ...body.people, ...selected.people, ...groupPeople])];
    if (people.length > 100) throw new HubRoomRefusal(409, "people-limit", { people: people.length, limit: 100 });
    const selectedPeople: RoomPersonSelection[] = [];
    for (const person of people) if (person !== me) {
      const current = await this.core.current(personFromString(person)); if (!current) throw new HubRoomRefusal(400, "invalid-person"); selectedPeople.push({ id: person, ...current });
    }
    const permits = await Promise.all(body.agents.map(id => this.core.groupExposure(id, null, this.core.groupContext(ctx))));
    const room = this.core.atomic((db, tx) => {
      for (const permit of permits) permit.assertCurrent();
      if (JSON.stringify(expansion(db)) !== image) throw new HubProtocolError("conflict");
      if (!access.allows(db)) throw new HubRoomRefusal(403, "denied");
      rememberRoomPeople(db, selectedPeople, this.core.now());
      const id = randomUUID(); db.prepare("INSERT INTO hub_group_rooms(id,name,purpose,created_by,created_at,office_enabled) VALUES(?,?,?,?,?,?)").run(id, body.name, body.purpose, me, this.core.now(), newRoomOffice());
      for (const person of people) db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,?,0)").run(randomUUID(), id, person, person === me ? "manager" : "member");
      this.insert(db, tx, id, { kind: "system", id: "room-created", subject: me, name: this.name(db, me) }, systemLines.roomCreated(this.name(db, me)));
      for (const agent of body.agents) this.addAgentMember(db, tx, id, agent, me);
      if (body.assistant) this.addAssistant(db, id);
      if(body.purpose)this.recordPurpose(db,tx,id,me,body.purpose,ctx.requestId);
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.created", result: "completed", roomId: id });
      return this.summary(db, this.room(db, id), this.member(db, id, me));
    }, { assertCurrent: () => { this.fence(ctx).assertCurrent(); access.assertCurrent(); for (const permit of permits) permit.assertCurrent(); } });
    this.emit({ type: "room.changed", roomId: room.id, data: { roomId: room.id } }); return { room };
  }
  async detail(ctx: HubRequestContext, id: string) {
    const me = await this.who(ctx); this.agents.sweep(id);
    this.core.atomic(db => { this.member(db, id, me); }, this.fence(ctx));
    const canAsk = new Set<string>(), directProofs: HubOperationPermit[] = [];
    const candidates = this.core.atomic(db => db.prepare(`SELECT g.id,g.exposure_id FROM hub_grants g JOIN hub_room_members m ON m.subject=g.exposure_id
      WHERE m.room_id=? AND m.kind='agent' AND g.state='active' AND g.starts_at<=? AND g.expires_at>? AND (g.subject_kind IN ('group','team') OR g.subject=?)`)
      .all(id, this.core.now(), this.core.now(), me) as { id: string; exposure_id: string }[]);
    const checkpoint = listCheckpoint();
    for (const g of candidates) {
      await checkpoint();
      try { const permit = await this.core.exposureGrant(g.exposure_id, g.id, personFromString(me), { ...this.core.groupContext(ctx), listingRead: true }); permit.assertCurrent(); directProofs.push(permit); canAsk.add(g.exposure_id); }
      catch { /* A room member may still read the room when a separate direct-chat allowance is held. */ }
    }
    // M-4250: the owner of a published agent in this room may ask it with no grant, as New chat offers (#4728): one
    // groupAsker permit for all the viewer's own agents, as the catalog's canAskAsOwner (catalog.ts). Only a hint: the
    // projection below rechecks it and each agent's row, a stale one drops the hint, never the reply (Prism #4968), and
    // the owner chat's open() checks the exact exposure again.
    let ownerPermit: HubOperationPermit | null = null;
    const ownsAny = this.core.atomic(db => !!db.prepare(`SELECT 1 FROM hub_room_members m JOIN hub_exposures e ON e.id=m.subject
      WHERE m.room_id=? AND m.kind='agent' AND e.owner=? LIMIT 1`).get(id, me));
    if (ownsAny && await this.core.eligible(personFromString(me))) {
      try { ownerPermit = await this.core.groupAsker(personFromString(me), { ...this.core.groupContext(ctx), listingRead: true }); }
      catch { /* Not offered: group policy does not let this person ask. */ }
    }
    return this.core.atomic(db => {
      const own = this.member(db, id, me), room = this.room(db, id);
      // M-3533 R2a: each shared agent's look (its owner's catalog colour and emoji), each Fleet's catalog read once.
      const catalogs = new Map<string, Map<string, RoomOfficeLook> | null>();
      const transportState = this.core.deps.store.read();
      // M-4250: the owner's hint as of this projection: still theirs, published (not paused, frozen or withdrawn), its
      // Fleet not removed now, and the asker permit still current.
      const removedFleets = this.core.deps.store.revokedFleets();
      // The shared asker permit is asserted once for this reply (Prism #4968: a configured Hub's assertion rereads its
      // operational policy), the first time an owned agent needs it; each agent's row and Fleet are checked on their own.
      let ownerCurrent: boolean | undefined;
      const ownerAsks = (exposureId: string): boolean => {
        if (!ownerPermit) return false;
        try {
          const row = readExposure(db, exposureId);
          if (!row || row.owner !== me || exposureOf(row).state !== "published" || (row.fleet_id !== null && removedFleets.has(row.fleet_id))) return false;
        } catch { return false; }
        if (ownerCurrent === undefined) { try { ownerPermit.assertCurrent(); ownerCurrent = true; } catch { ownerCurrent = false; } }
        return ownerCurrent;
      };
      const lookOf = (fleetId: string, exposureId: string) => {
        if (!catalogs.has(fleetId)) catalogs.set(fleetId, this.looks ? this.looks(fleetId, db, transportState) : null);
        return catalogs.get(fleetId)?.get(exposureId) ?? null;
      };
      // S-679: how many questions in a row each agent left unanswered here. Not for an AI app: its people see it on the page.
      const silent = ctx.application ? undefined : unansweredInRoom(db, id, own.joined_sequence);
      const members = (db.prepare("SELECT * FROM hub_room_members WHERE room_id=? ORDER BY kind,id").all(id) as MemberRow[]).map(m => {
        if (m.kind === "assistant") return { id: "assistant", kind: m.kind, name: "Hub assistant", role: m.role, presence: this.assistant.presence(id) };
        if (m.kind === "agent") { const e = readExposure(db, m.subject), look = memberLook(e?.fleet_id ? lookOf(e.fleet_id, m.subject) : null); return { id: m.subject, kind: m.kind, name: e?.display_name ?? m.subject, ...(look ? { look } : {}), ...agentIntro(db,m.subject), role: m.role,
          ...(e ? { agentKind: e.source_kind === "personal" ? "personal" as const : "fleet" as const } : {}),
          ...(e?.answer_only===1?{answerOnly:true}:{}), owner: { name: this.name(db, m.owner_at_join ?? ""), ...(m.owner_at_join ? { id: m.owner_at_join } : {}), ...(m.owner_at_join === me ? { mine: true } : {}) }, ...this.agents.presenceFor(m.subject, me, db), ...(silent?.has(m.subject) ? { unanswered: silent.get(m.subject) } : {}), canAsk: canAsk.has(m.subject) || ownerAsks(m.subject) }; }
        return { id: m.id, kind: m.kind, name: this.name(db, m.subject), role: m.role,
          signedIn: !!db.prepare("SELECT 1 FROM hub_people WHERE person=?").get(m.subject),
          presence: db.prepare("SELECT 1 FROM hub_sessions WHERE person=? AND state='active' AND expires_at>?").get(m.subject, this.core.now()) ? "online" : "offline" };
      });
      // M-3125: the room takes people's files when this Hub stores files (the 1:1 chat's own attachments-v1 mark).
      // M-5858: visible waiting-question ids for group room managers (powers "Withdraw all waiting" snapshot even past 50 rows).
      const waitingQuestionIds = own.role === "manager" && !room.assistant_for && !ctx.application ? this.waitingQuestionIds(db, id, own) : undefined;
      return { room: { ...this.summary(db, room, own), ...(this.filesStore() ? { features: ["attachments-v1"] } : {}), ...(waitingQuestionIds !== undefined ? { waitingQuestions: waitingQuestionIds.length, waitingQuestionIds } : {}) }, me: { id: own.id, role: own.role }, members:ctx.application?members:[...members,...this.externalRoster(db,id)],
        settings: {
          ...(own.role==="manager"&&!ctx.application?{external:gateway.candidates(db,id,this.core.now()).map(a=>({id:a.id,name:a.name,tool:a.tool,owner:a.ownerName,approved:!!a.approved}))}:{}),
          allMention: room.all_mention === 1, membersCanAddOwnAgents: room.members_add_own_agents === 1, historyForNew: room.history_for_new,
          ...(this.appPosts?{aiApps:(db.prepare("SELECT enabled FROM hub_mcp_room_policy WHERE room_id=?").get(id) as {enabled:number}|undefined)?.enabled!==0}:{}),
          ...(members.some(m => m.kind === "assistant") ? { assistant: true } : {}),
          ...(this.office ? { office: { enabled: officeOn(room.office_enabled), style: room.office_style } } : {}) }, invited: [] };
    }, { assertCurrent: () => { this.fence(ctx).assertCurrent(); for (const proof of directProofs) proof.assertCurrent(); } });
  }
  async patch(ctx: HubRequestContext, id: string, input: unknown) {
    const body = validated(patchSchema, input), me = await this.who(ctx);
    if (body.office && !this.office) throw new HubProtocolError("invalid");
    const posts=this.core.atomic((db, tx) => {
      this.member(db, id, me, true); const row = this.room(db, id);
      if (row.assistant_for) throw new HubRoomRefusal(403, "denied");
      if(body.external){
        if(ctx.application)throw new HubProtocolError("denied");
        gateway.approveAgent(db,id,this.core.now(),body.external);
      }
      if (body.assistant === true) this.addAssistant(db, id);
      else if (body.assistant === false) db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND kind='assistant'").run(id);
      const was = officeOn(row.office_enabled), office = body.office?.enabled === undefined ? row.office_enabled : Number(body.office.enabled);
      const style = body.office?.style ?? row.office_style;
      db.prepare("UPDATE hub_group_rooms SET name=?,purpose=?,all_mention=?,history_for_new=?,archived=?,office_enabled=?,office_style=?,members_add_own_agents=? WHERE id=?")
        .run(body.name ?? row.name, body.purpose??row.purpose, body.allMention === undefined ? row.all_mention : Number(body.allMention), body.historyForNew ?? row.history_for_new, body.archived === undefined ? row.archived : Number(body.archived), office, style, body.membersCanAddOwnAgents === undefined ? row.members_add_own_agents : Number(body.membersCanAddOwnAgents), id);
      const changed:PostRow[]=[];
      if(body.purpose!==undefined&&body.purpose!==row.purpose)changed.push(this.recordPurpose(db,tx,id,me,body.purpose,ctx.requestId));
      if(body.office?.enabled!==undefined&&body.office.enabled!==was)changed.push(this.recordOffice(db,tx,id,me,body.office.enabled,ctx.requestId));
      if(body.office?.style!==undefined&&body.office.style!==row.office_style)changed.push(this.recordOfficeStyle(db,tx,id,me,body.office.style,ctx.requestId));
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.updated", result: "completed", roomId: id });
      return changed;
    }, this.fence(ctx));
    if (body.archived || body.assistant === false) this.assistant.forget(id);
    this.agents.sweep(id);
    for(const post of posts)this.emit({type:"message.added",roomId:id,data:{roomId:id,message:this.projection(post)},sequence:post.sequence});
    this.emit({ type: "room.changed", roomId: id, data: { roomId: id } }); return this.detail(ctx, id);
  }
  async add(ctx: HubRequestContext, id: string, input: unknown) {
    const body = validated(z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("person"), id: personId }), z.strictObject({ kind: z.literal("agent"), id: uuid }),
      z.strictObject({ kind: z.literal("team"), id: uuid }), z.strictObject({ kind: z.literal("group"), id: uuid }), z.strictObject({ kind: z.literal("assistant") })]), input), me = await this.who(ctx);
    if (body.kind === "assistant") return this.patch(ctx, id, { assistant: true });
    if (body.kind === "agent") {
      this.core.atomic(db => { this.memberAgentAddition(db, id, me); }, this.fence(ctx));
      const permit = await this.core.groupExposure(body.id, null, this.core.groupContext(ctx));
      this.core.atomic((db, tx) => {
        this.memberAgentAddition(db, id, me); this.addAgentMember(db, tx, id, body.id, me);
        this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.agent-added", result: "completed", roomId: id, exposureId: body.id });
        this.memberAgentAddition(db, id, me);
      }, { assertCurrent: () => { this.fence(ctx).assertCurrent(); permit.assertCurrent(); } });
      this.emit({ type: "member.changed", roomId: id, data: { roomId: id } }); return { ok: true };
    }
    this.core.atomic(db => { this.member(db, id, me, true); }, this.fence(ctx));
    const viewer = body.kind === "team" ? await teamVisibility(ctx, me) : me;
    const teams = this.core.deps.roomTeams;
    const expansion = (db: DB) => {
      if (body.kind !== "team") return null;
      if (!teams || this.core.deps.roomTeams !== teams) throw new HubProtocolError("unavailable");
      if (!teamInScope(teams, db, body.id, viewer)) throw new HubProtocolError("invalid");
      const out = teams.expand(db, [body.id]); if (out.missing.length) throw new HubProtocolError("invalid"); return out;
    };
    const selectedTeam = this.core.atomic(expansion, this.fence(ctx)), teamImage = JSON.stringify(selectedTeam);
    const people = body.kind === "person" ? [body.id] : body.kind === "team" ? selectedTeam!.people : (await this.groupSelection(ctx, me, body.id)).people.map(p => p.id);
    const ids = [...new Set(people)];
    const assertCount = (db: DB) => {
      const current = (db.prepare("SELECT subject FROM hub_room_members WHERE room_id=? AND kind='person'").all(id) as { subject: string }[]).map(m => m.subject);
      const count = new Set([...current, ...ids]).size; if (count > 100) throw new HubRoomRefusal(409, "people-limit", { people: count, limit: 100 });
    };
    this.core.atomic(assertCount, this.fence(ctx));
    const selectedPeople: RoomPersonSelection[] = [];
    for (const person of ids) {
      const selected = await this.core.current(personFromString(person)); if (!selected) throw new HubRoomRefusal(400, "invalid-person"); selectedPeople.push({ id: person, ...selected });
    }
    this.core.atomic((db, tx) => {
      this.member(db, id, me, true); const room = this.room(db, id); if (room.assistant_for) throw new HubRoomRefusal(403, "denied"); if (room.archived) throw new HubRoomRefusal(409, "archived");
      if (JSON.stringify(expansion(db)) !== teamImage) throw new HubProtocolError("conflict"); assertCount(db);
      rememberRoomPeople(db, selectedPeople, this.core.now());
      for (const person of ids) {
        if (db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(id, person)) continue;
        const seq = this.maximum(db, id) + 1;
        db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence,read_sequence) VALUES(?,?,'person',?,'member',?,?)")
          .run(randomUUID(), id, person, room.history_for_new === "all" ? 0 : seq, 0);
        this.insert(db, tx, id, { kind: "system", id: "member-joined", subject: person, name: this.name(db, person) }, systemLines.memberJoined(this.name(db, person)));
      }
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.member-added", result: "completed", roomId: id });
    }, this.fence(ctx));
    this.emit({ type: "room.changed", roomId: id, data: { roomId: id } });
    this.emit({ type: "member.changed", roomId: id, data: { roomId: id } }); return { ok: true };
  }
  /** Member authority is local to this room and never permits people, assistants or another owner's agents. */
  private memberAgentAddition(db: DB, id: string, me: string): void {
    const member = this.member(db, id, me), room = this.room(db, id);
    if (room.assistant_for || (member.role !== "manager" && room.members_add_own_agents !== 1)) throw new HubRoomRefusal(403, "denied");
    if (room.archived) throw new HubRoomRefusal(409, "archived");
  }
  async ownAgentCandidates(ctx: HubRequestContext, id: string, q: string) {
    if (q.length > 64 || /[\u0000-\u001f\u007f]/.test(q)) throw new HubProtocolError("invalid");
    const me = await this.who(ctx);
    const check = () => this.core.atomic(db => this.memberAgentAddition(db, id, me), this.fence(ctx));
    check();
    return new HubCatalogService(this.core).withVisible(ctx, view => {
      check();
      return view.mine.filter(e => e.state === "published" && e.displayName.toLowerCase().startsWith(q.trim().toLowerCase()))
        .slice(0, 20).map(e => ({ kind: "agent" as const, id: e.id, name: e.displayName, mine: true,
          owner: { name: this.core.atomic(db => this.name(db, me)) } }));
    });
  }
  /** C invitation acceptance calls this only inside its guarded exact-invitation transaction. */
  addAgentMember(db: DB, tx: HubTx, roomId: string, exposureId: string, owner: string): void {
    const room = this.room(db, roomId); if (room.assistant_for) throw new HubRoomRefusal(403, "denied"); if (room.archived) throw new HubRoomRefusal(409, "archived");
    const e = readExposure(db, exposureId);
    if (!e) throw new HubRoomRefusal(404, "not-found");
    if (e.owner !== owner || exposureOf(e).state !== "published") throw new HubRoomRefusal(403, "denied");
    const old = db.prepare("SELECT owner_at_join FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(roomId, exposureId) as { owner_at_join: string } | undefined;
    if (old) { if (old.owner_at_join !== owner) throw new HubProtocolError("conflict"); return; }
    const seq = this.maximum(db, roomId) + 1;
    db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence,owner_at_join) VALUES(?,?,'agent',?,'member',?,?)")
      .run(randomUUID(), roomId, exposureId, room.history_for_new === "all" ? 0 : seq, owner);
    this.insert(db, tx, roomId, { kind: "system", id: "member-joined", subject: exposureId, name: e.display_name }, systemLines.memberJoined(e.display_name));
  }
  async changeMember(ctx: HubRequestContext, id: string, memberId: string, role?: "manager" | "member") {
    const me = await this.who(ctx);
    const removed = this.core.atomic((db, tx) => {
      if (this.room(db, id).assistant_for) throw new HubRoomRefusal(403, "denied");
      const own = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(id, me) as MemberRow | undefined;
      const target = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND (id=? OR (kind='agent' AND subject=?))").get(id, memberId, memberId) as MemberRow | undefined;
      if (!target) throw new HubRoomRefusal(404, "not-found");
      const ownerRemovesAgent = role === undefined && target.kind === "agent" && target.owner_at_join === me;
      if (own?.role !== "manager" && !(role === undefined && target.id === own?.id) && !ownerRemovesAgent) throw new HubRoomRefusal(403, "denied");
      if (role && target.kind !== "person") throw new HubProtocolError("invalid");
      if (target.role === "manager" && role !== "manager" && (db.prepare("SELECT COUNT(*) AS n FROM hub_room_members WHERE room_id=? AND role='manager'").get(id) as { n: number }).n <= 1) throw new HubRoomRefusal(409, "last-manager");
      if (role) db.prepare("UPDATE hub_room_members SET role=? WHERE id=?").run(role, target.id);
      else db.prepare("DELETE FROM hub_room_members WHERE id=?").run(target.id);
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: role ? "room.member-role" : "room.member-removed", result: "completed", roomId: id });
      return !role && target.kind === "person" ? target.subject : null;
    }, this.fence(ctx));
    this.agents.sweep(id);
    if (removed) this.emit({ type: "room.changed", roomId: id, data: { roomId: id, removed: true }, removedPerson: removed });
    this.emit({ type: "member.changed", roomId: id, data: { roomId: id } }); return { ok: true };
  }
  async messages(ctx: HubRequestContext, id: string, before: string | null, limit = 50) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new HubProtocolError("invalid");
    const me = await this.who(ctx); this.agents.sweep(id); this.settleButtons(id);
    return this.core.atomic(db => {
      const member = this.member(db, id, me); let until = Number.MAX_SAFE_INTEGER;
      // An app must not learn the notice through an anchor or a page boundary.
      const filter = ctx.application ? " AND NOT (author_kind='system' AND author_id='secret-sent')" : "";
      if (before) { const row = db.prepare("SELECT sequence FROM hub_room_posts WHERE id=? AND room_id=? AND sequence>=?" + filter).get(validated(uuid, before), id, member.joined_sequence) as { sequence: number } | undefined;
        if (!row) throw new HubRoomRefusal(404, "not-found"); until = row.sequence; }
      const rows = db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? AND sequence>=?" + filter + " AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=hub_room_posts.id),sequence)>=? AND sequence<? AND (answer_to IS NULL OR EXISTS(SELECT 1 FROM hub_room_posts original WHERE original.id=hub_room_posts.answer_to AND original.sequence>=?)) ORDER BY sequence DESC LIMIT ?").all(id, member.joined_sequence, member.joined_sequence, until, member.joined_sequence, limit + 1) as PostRow[];
      return { messages: rows.slice(0, limit).reverse().map(row => this.projectForMember(db, row, member)), more: rows.length > limit };
    }, this.fence(ctx));
  }
  /** Called within the owner list's fenced read, using the same member and history gates as room messages. */
  ownerMessagePreview(db: DB, person: string, roomId: string, postId: string): OwnerMessagePreview {
    let roomTitle: string | undefined;
    try {
      const member = this.member(db, roomId, person);
      roomTitle = this.room(db, roomId).name;
      const post = this.visiblePost(db, roomId, member, postId);
      const message = this.projection(post, db);
      const preview = ownerPreview(message.removed ? undefined : message.text, !!message.files?.length);
      let questionAt: number | undefined;
      if (preview.kind !== "text" && post.answer_to) {
        try {
          const question = this.visiblePost(db, roomId, member, post.answer_to);
          if (question.deleted_by !== "with-question") questionAt = question.created_at;
        } catch (error) { if (!(error instanceof HubRoomRefusal)) throw error; }
      }
      return { preview, roomTitle, ...(questionAt === undefined ? {} : { questionAt }) };
    } catch (error) {
      if (!(error instanceof HubRoomRefusal)) throw error;
      return { preview: { kind: "unavailable" }, ...(roomTitle === undefined ? {} : { roomTitle }) };
    }
  }

  /**
   * `hooks` (M-4254 S-360, an AI app's handoff): `before` runs in the post's transaction after its replay check and before
   * mentions are routed; `after` once the post and its deliveries are written; `assertCurrent` joins the fence. A throw in
   * either undoes the whole post.
   */
  async post(ctx: HubRequestContext, id: string, input: unknown, hooks?: PostHooks): Promise<RoomMessage> {
    const body = validated(postSchema, input), me = await this.who(ctx);
    const files = body.files ?? [];
    const digest = createHash("sha256").update(JSON.stringify(files.length ? { text: body.text, mentions: body.mentions, replyTo: body.replyTo ?? null, files }
      : { text: body.text, mentions: body.mentions, replyTo: body.replyTo ?? null })).digest("hex");
    let added = false, counted = false;
    const row = this.core.atomic((db, tx) => {
      const member = this.member(db, id, me), room = this.room(db, id);
      if (room.archived) throw new HubRoomRefusal(409, "archived");
      if(ctx.application && ((db.prepare("SELECT enabled FROM hub_mcp_room_policy WHERE room_id=?").get(id) as {enabled:number}|undefined)?.enabled===0
        || room.assistant_for || body.mentions.includes("all") || body.mentions.includes("assistant") || /@all\b/iu.test(body.text))) throw new HubRoomRefusal(403,"denied");
      if (body.mentions.includes("all") && !room.all_mention && member.role !== "manager") throw new HubRoomRefusal(403, "all-mention-off");
      const old = db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? AND author_subject=? AND idempotency_key=?").get(id, me, body.idempotencyKey) as PostRow | undefined;
      if (old) { if (old.digest !== digest || old.sequence < member.joined_sequence) throw new HubRoomRefusal(409, "conflict"); return old; }
      if (body.replyTo && !db.prepare("SELECT 1 FROM hub_room_posts WHERE id=? AND room_id=? AND sequence>=? AND NOT (author_kind='system' AND author_id='secret-sent')").get(body.replyTo, id, member.joined_sequence)) throw new HubRoomRefusal(404, "not-found");
      hooks?.before?.(db, tx, me);
      const refs = files.length ? this.store().pending(db, id, me, files) : [];
      // M-3298: an "@Name" a person types reminds that person (the room list's @, their page's ping). The Hub alone says who:
      // the people the text names, resolved as an agent post's are (agentMentions) — not oneself; an ambiguous name, code and
      // email addresses are no one (mentions.ts). Of what the page sent only what routes is kept (@all, the assistant, the
      // room's agents): a person id in it is never taken on trust (#4132 review F1: a page's pick of one of two same-named
      // people, or a crafted id the text does not name, would remind someone the text did not).
      const agentIds = new Set((db.prepare("SELECT subject FROM hub_room_members WHERE room_id=? AND kind='agent'").all(id) as { subject: string }[]).map(m => m.subject));
      const external=ctx.application?[]:gateway.addressed(db,id,this.core.now(),body.text,body.mentions);
      const routed = body.mentions.filter(m => m === "all" || m === "assistant" || agentIds.has(m));
      // M-4217: one person can't keep the room's agents working: a message that reaches an agent waits its turn (a retry of
      // an accepted one returned above). The Hub's own assistant and posts without agents are not counted.
      const reachesAgents = external.length>0 || routed.some(m => agentIds.has(m)) || (routed.includes("all") && agentIds.size > 0);
      const paced = reachesAgents ? this.agentPace.admit(me) : null;
      if (paced !== null) throw new HubRoomRefusal(429, "agents-paced", { retryAt: paced });
      const people = resolveRoomMentions(body.text, this.mentionMembers(db, id), "").people.filter(p => p !== member.id);
      const post = this.insert(db, tx, id, { kind: "person", id: member.id, subject: me, name: this.name(db, me) }, body.text, [...new Set([...routed,...external.map(a=>a.id), ...people])], body.idempotencyKey, digest, body.replyTo ?? null);
      gateway.enqueue(db,external,id,post.id,this.core.now());
      if(ctx.application)db.prepare("INSERT INTO hub_mcp_room_posts VALUES(?,?,?)").run(post.id,ctx.application.id,ctx.application.name);
      if (refs.length) this.store().bindPost(db, refs, post.id);
      if(ctx.application){if(!this.core.deps.content.bindMessage)throw new HubProtocolError("unavailable");this.core.deps.content.bindMessage(tx,post.content_ref,post.id);}
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.message", result: "completed", roomId: id, messageId: post.id, ...(ctx.application?{}:{contentRef: post.content_ref}) });
      this.automation.human(db, post);
      this.agents.enqueue(db, tx, { ...post, mentions: JSON.stringify(body.mentions.filter(m => m !== "assistant" && !external.some(a=>a.id===m))) }, member.id,
        ctx.application?{asker:me,name:`${post.author_name} via ${ctx.application.name}`,text:body.text}:undefined);
      if(!ctx.application)this.assistant.enqueue(db, tx, post, member.id, room.assistant_for !== null);
      hooks?.after?.(db, post);
      counted = reachesAgents;
      added = true; return post;
    }, hooks?.assertCurrent ? { assertCurrent: () => { this.fence(ctx).assertCurrent(); hooks.assertCurrent!(); } } : this.fence(ctx));
    // Prism #4909: counted only once it is committed (a failed fence or commit spends nothing), before any await.
    if (added && counted) this.agentPace.record(me);
    const message = this.projection(row);
    if (added) { this.emit({ type: "message.added", roomId: id, data: { roomId: id, message }, sequence: row.sequence, includeUnread: true }); }
    if (added) { this.agents.publishQueued(row.id); this.assistant.publishQueued(row.id); this.gatewayWake?.(); }
    this.agents.wake(); this.assistant.wake(); return message;
  }
  /**
   * M-4254 S-360: an AI app hands the room to one of the person's own Fleet agents. One transaction: the agent joins (under
   * the room's own rule, if not a member), it must be online and not paused at that moment, the brief is posted mentioning
   * it, its delivery must be written, and `settle` records the app's receipt. Any refusal leaves nothing behind.
   */
  async handoff(ctx: HubRequestContext, id: string, exposureId: string, text: string, idempotencyKey: string, settle: (db: DB, postId: string) => void) {
    const me = await this.who(ctx);
    const permit = await this.core.groupExposure(exposureId, null, this.core.groupContext(ctx));
    let joined = false;
    const message = await this.post(ctx, id, { text, mentions: [exposureId], idempotencyKey }, { assertCurrent: () => permit.assertCurrent(),
      before: (db, tx) => {
        joined = false;
        const presence = this.agents.presence(exposureId, db).presence;
        if (presence === "offline" || presence === "paused") throw new HubRoomRefusal(409, presence === "offline" ? "agent-offline" : "agent-paused");
        if (!db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(id, exposureId)) {
          // Fable #4980: the add rule's own refusal is told apart from the post's (room setting, @all), which keep their own codes.
          try { this.memberAgentAddition(db, id, me); this.addAgentMember(db, tx, id, exposureId, me); }
          catch (error) { if (error instanceof HubRoomRefusal && error.status === 403) throw new HubRoomRefusal(403, "add-agent-denied"); throw error; }
          this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.agent-added", result: "completed", roomId: id, exposureId,
            ...(ctx.application ? { codeId: ctx.application.id } : {}) });
          joined = true;
        }
      },
      after: (db, post) => {
        if (!db.prepare("SELECT 1 FROM hub_room_deliveries WHERE parent_id=? AND exposure_id=? AND state IN ('queued','sent')").get(post.id, exposureId))
          throw new HubRoomRefusal(409, "not-delivered");
        settle(db, post.id);
      } });
    if (joined) this.emit({ type: "member.changed", roomId: id, data: { roomId: id } });
    return message;
  }
  /** A quiet, coalesced line after the third rejected app post; no question or agent delivery. */
  async appRateLimited(ctx:HubRequestContext,id:string):Promise<void> {
    if(!ctx.application)throw new HubProtocolError("denied");
    const me=await this.who(ctx);
    const post=this.core.atomic((db,tx)=>{
      this.member(db,id,me);if(this.room(db,id).archived)return null;
      const now=this.core.now(),window=Math.floor(now/60_000)*60_000;
      db.prepare("DELETE FROM hub_mcp_rate_notices WHERE person=? AND window<?").run(me,now-60*60_000);
      db.prepare("INSERT INTO hub_mcp_rate_notices VALUES(?,?,?,1,NULL) ON CONFLICT(person,room_id,window) DO UPDATE SET refused=refused+1").run(me,id,window);
      const notice=db.prepare("SELECT refused,post_id FROM hub_mcp_rate_notices WHERE person=? AND room_id=? AND window=?").get(me,id,window) as {refused:number;post_id:string|null};
      if(notice.refused!==3||notice.post_id)return null;
      const name=this.name(db,me),row=this.insert(db,tx,id,{kind:"system",id:"app-rate-limited",subject:me,name},systemLines.appRateLimited(name));
      db.prepare("UPDATE hub_mcp_rate_notices SET post_id=? WHERE person=? AND room_id=? AND window=?").run(row.id,me,id,window);return row;
    },this.fence(ctx));
    if(post)this.emit({type:"message.added",roomId:id,data:{roomId:id,message:this.projection(post)},sequence:post.sequence});
  }
  private ownsAgentPost(db: DB, post: PostRow, person: string): boolean {
    return post.author_kind === "agent"
      && (post.author_subject === person || readExposure(db, post.author_id)?.owner === person);
  }

  private projectForMember(db: DB, row: PostRow, member: MemberRow): RoomMessage {
    const message = this.projection(row, db);
    if (!message.removed && this.ownsAgentPost(db, row, member.subject)) message.canDeleteAsOwner = true;
    return message;
  }

  private erasePost(db: DB, tx: HubTx, post: PostRow, by: NonNullable<PostRow["deleted_by"]>, now: number, extraRefs: string[] = []) {
    const content = this.core.deps.content;
    if (!content.removeMessage) throw new HubProtocolError("unavailable");
    db.prepare("UPDATE hub_room_posts SET deleted_at=?, deleted_by=?, mentions='[]' WHERE id=?").run(now, by, post.id);
    db.prepare("DELETE FROM hub_room_reactions WHERE post_id=?").run(post.id);
    const pins = db.prepare("SELECT person FROM hub_room_pins WHERE post_id=?").all(post.id) as { person: string }[];
    db.prepare("DELETE FROM hub_room_pins WHERE post_id=?").run(post.id);
    redactSavedRoomContext(this.core, db, tx, post);
    // M-5127: the Fleets already sent this question, told after commit (as a withdraw tells them) so the agent stops.
    const sent = (db.prepare(`SELECT id,fleet_id FROM hub_room_deliveries WHERE ${OPEN_DELIVERIES} AND state='sent' AND fleet_id IS NOT NULL`)
      .all(post.id) as { id: string; fleet_id: string }[]).map(d => ({ id: d.id, fleetId: d.fleet_id, roomId: post.room_id }));
    const retired = retireQuestion(db, post.id, "deleted");
    content.removeMessage(tx, post.id, [post.content_ref, ...extraRefs]);
    this.core.deps.attachments?.removeMessage(db, post.room_id, post.id);
    // Prism #5751 P2: the answers it ended changed too (not answered): an open thread must see them, or its working line
    // keeps the agent. Emitted after commit with the deleted post, as a withdraw emits its replies.
    const replies = retired.map(id => this.projection(db.prepare("SELECT * FROM hub_room_posts WHERE id=?").get(id) as PostRow, db));
    return { message: this.projection({ ...post, deleted_at: now, deleted_by: by }, db), pins, sent, replies };
  }

  roomOfPost(messageId: string): string | undefined {
    return this.core.atomic(db => (db.prepare("SELECT room_id FROM hub_room_posts WHERE id=? AND author_kind='agent'")
      .get(messageId) as { room_id: string } | undefined)?.room_id);
  }

  async deleteMessage(ctx: HubRequestContext, roomId: string, messageId: string, ownerOnly = false): Promise<{ ok: true; removed: "author" | "owner" | "manager" }> {
    if (ctx.application) throw new HubProtocolError("denied");
    const person = await this.who(ctx);
    const removed = this.core.atomic((db, tx) => {
      const room = this.room(db, roomId);
      const post = db.prepare("SELECT * FROM hub_room_posts WHERE id=? AND room_id=?").get(messageId, roomId) as PostRow | undefined;
      if (!post) throw new HubRoomRefusal(404, "not-found");
      const member = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?")
        .get(roomId, person) as MemberRow | undefined;
      let by: "author" | "owner" | "manager";
      if (ownerOnly && !this.ownsAgentPost(db, post, person)) throw new HubProtocolError("not-found");
      if (member && post.author_kind === "person" && post.author_subject === person) {
        this.visiblePost(db, roomId, member, messageId);
        by = "author";
      } else if (this.ownsAgentPost(db, post, person)) {
        by = "owner";
      } else if (member?.role === "manager" && !room.assistant_for) {
        by = "manager";
      } else {
        throw new HubProtocolError(member ? "denied" : "not-found");
      }
      if (post.author_kind === "system" || post.stage && post.stage !== "answered") throw new HubProtocolError("denied");
      if (post.deleted_at != null) return { by: post.deleted_by === "with-question" ? by : post.deleted_by ?? "author", erased: [] };
      const now = this.core.now();
      const set = this.buttons.forPost(db, post.id);
      const erased = [this.erasePost(db, tx, post, by, now, set ? [set.content_ref] : [])];
      if (set) {
        const result = db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? AND (id=? OR idempotency_key=?) AND deleted_at IS NULL")
          .all(roomId, set.result_post, setKey(set.id)) as PostRow[];
        for (const row of result) erased.push(this.erasePost(db, tx, row, "with-question", now));
        db.prepare("DELETE FROM hub_room_votes WHERE set_id=?").run(set.id);
        db.prepare("DELETE FROM hub_room_button_operations WHERE set_id=?").run(set.id);
        db.prepare("DELETE FROM hub_room_buttons WHERE id=?").run(set.id);
      }
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(person) },
        action: "room.message-deleted", result: "completed", reasonCode: by === "manager" ? "room-manager" : by, roomId, messageId: post.id });
      return { by, erased };
    }, this.fence(ctx));
    const sent = removed.erased.flatMap(e => e.sent);
    if (sent.length) void this.agents.withdrawn(sent);   // after commit, never awaited (as withdrawQuestion)
    for (const { message, pins, replies } of removed.erased) {
      this.emit({ type: "message.updated", roomId, data: { roomId, message }, sequence: message.sequence });
      for (const reply of replies) this.emit({ type: "message.updated", roomId, data: { roomId, message: reply }, sequence: reply.sequence });
      for (const pin of pins) this.emit({ type: "pins.changed", roomId, data: { roomId }, audiencePerson: pin.person });
    }
    if (removed.erased.length) this.emit({ type: "room.changed", roomId, data: { roomId } });
    return { ok: true, removed: removed.by };
  }

  /**
   * M-4399: withdraw a question while an answer to it is still open (queued or being worked on). M-5127 (Fable's scope):
   * its author; the owner of the agent that asked it (ownsAgentPost: the agent's subject or its exposure's owner); or a
   * manager of a group room, never in an assistant's room. Room membership comes first, and visiblePost holds for every
   * role (delete's owner-only route needs neither; a withdraw acts inside the room). Audited with reasonCode author, owner
   * or manager; withdrawn by owner or manager, its deliveries record `withdrawn-by-other` (the page says it neutrally). An
   * app is refused. The question stays, with
   * its text; every open answer to it ends as not answered with the reason `asker-withdrawn`, whether or not an agent
   * already started (its delivery is retired, so an answer that arrives later is discarded; a room-assistant call is
   * failed, so its answer is refused at commit). Nothing open: 409 not-open. Audited room.question-withdrawn.
   */
  async withdrawQuestion(ctx: HubRequestContext, roomId: string, messageId: string): Promise<{ ok: true; withdrawn: number }> {
    if (ctx.application) throw new HubProtocolError("denied");
    const person = await this.who(ctx);
    const done = this.core.atomic((db, tx) => {
      const room = this.room(db, roomId);
      const post = db.prepare("SELECT * FROM hub_room_posts WHERE id=? AND room_id=?").get(messageId, roomId) as PostRow | undefined;
      if (!post) throw new HubRoomRefusal(404, "not-found");
      const member = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?")
        .get(roomId, person) as MemberRow | undefined;
      if (!member) throw new HubProtocolError("not-found");
      // M-5127: the same people who may delete it may withdraw it: its author (a question relayed for me is mine), the
      // owner of the agent that asked it, or a manager of a group room (not an assistant's room).
      const by: "author" | "owner" | "manager" = post.author_kind === "person" && post.author_subject === person ? "author"
        : this.ownsAgentPost(db, post, person) ? "owner"
        : member.role === "manager" && !room.assistant_for ? "manager"
        : (() => { throw new HubProtocolError("denied"); })();
      this.visiblePost(db, roomId, member, messageId);
      if (post.deleted_at != null) throw new HubRoomRefusal(409, "not-open");
      // Open as the asker sees it: a delivery whose agent finished without replying stays `sent` (a late answer can still
      // land: agents.ts room.answer-missing) but its reply already shows not answered, so it is not withdrawn (Prism #5154).
      const open = db.prepare(`SELECT reply_id FROM hub_room_deliveries WHERE ${OPEN_DELIVERIES}`)
        .all(post.id) as Array<{ reply_id: string }>;
      const calls = db.prepare("SELECT reply_id FROM hub_room_assistant_calls WHERE parent_id=? AND state IN ('queued','working')")
        .all(post.id) as Array<{ reply_id: string }>;
      const withdrawn=db.prepare("UPDATE hub_gateway_questions SET state='withdrawn' WHERE parent=? AND state IN ('queued','sent','admitted','delivered','consumed','uncertain')").run(post.id).changes;
      if (!open.length && !calls.length && !withdrawn) throw new HubRoomRefusal(409, "not-open");
      const replies = [...open.map(d => d.reply_id), ...calls.map(c => c.reply_id)];
      // M-4399 PR2: the Fleets already sent the question (their agent may be answering it now), told after commit.
      const sent = (db.prepare(`SELECT id,fleet_id FROM hub_room_deliveries WHERE ${OPEN_DELIVERIES} AND state='sent' AND fleet_id IS NOT NULL`).all(post.id) as { id: string; fleet_id: string }[])
        .map(d => ({ id: d.id, fleetId: d.fleet_id, roomId }));
      retireQuestion(db, post.id, "withdrawn", by !== "author");
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(person) },
        action: "room.question-withdrawn", result: "completed", reasonCode: by, roomId, messageId: post.id });
      const rows = [post.id, ...replies].map(id => db.prepare("SELECT * FROM hub_room_posts WHERE id=?").get(id) as PostRow);
      return { count: replies.length+withdrawn, rows, sent };
    }, this.fence(ctx));
    void this.agents.withdrawn(done.sent);   // Prism #5158: after commit, never awaited
    for (const row of done.rows) this.emit({ type: "message.updated", roomId, data: { roomId, message: this.projection(row) }, sequence: row.sequence });
    this.emit({ type: "room.changed", roomId, data: { roomId } });
    return { ok: true, withdrawn: done.count };
  }

  /** M-5858: emit standard `message.updated` events for posts modified by a committed room-admin clean-up transaction. */
  emitUpdatedPosts(roomId: string, postIds: readonly string[]): void {
    const rows = this.core.atomic(db => postIds.map(id => db.prepare("SELECT * FROM hub_room_posts WHERE id=? AND room_id=?").get(id, roomId) as PostRow | undefined).filter((r): r is PostRow => !!r));
    for (const row of rows) this.emit({ type: "message.updated", roomId, data: { roomId, message: this.projection(row) }, sequence: row.sequence });
  }

  /** M-5858: external-agent (gateway) progress for a question post so open gateway questions appear in `ask` and Withdraw. */
  private gatewayProgress(db: DB, parentId: string): RoomMessage["ask"] {
    const rows = db.prepare("SELECT state, COUNT(*) AS n FROM hub_gateway_questions WHERE parent=? GROUP BY state").all(parentId) as { state: string; n: number }[];
    if (!rows.length) return undefined;
    let total = 0, answered = 0, working = 0, later = 0, failed = 0, blocked = 0, withdrawn = 0;
    for (const r of rows) {
      total += r.n;
      if (r.state === "answered") answered += r.n;
      else if (r.state === "queued") later += r.n;
      else if (r.state === "sent" || r.state === "admitted" || r.state === "delivered" || r.state === "consumed" || r.state === "uncertain") working += r.n;
      else if (r.state === "withdrawn") withdrawn += r.n;
      else if (r.state === "failed") failed += r.n;
      else blocked += r.n;
    }
    return { total, answered, working, later, ...(failed ? { failed } : {}), ...(blocked ? { blocked } : {}), ...(withdrawn ? { withdrawn } : {}),
      ...(total === 1 && withdrawn === 1 ? { reason: "withdrawn" as const } : total === 1 && failed === 1 ? { reason: "unknown" as const } : total === 1 && blocked === 1 ? { reason: "retired" as const } : {}) };
  }

  /** M-5858: ordered ids of distinct non-deleted waiting questions visible to `member` in a group room (capped at 500). */
  private waitingQuestionIds(db: DB, roomId: string, member: MemberRow): string[] {
    return (db.prepare(`SELECT p.id FROM hub_room_posts p
      WHERE p.room_id=? AND p.deleted_at IS NULL
        AND p.sequence>=?
        AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=p.id), p.sequence)>=?
        AND (p.answer_to IS NULL OR EXISTS(SELECT 1 FROM hub_room_posts original WHERE original.id=p.answer_to AND original.room_id=p.room_id AND original.sequence>=?))
        AND (
          EXISTS(SELECT 1 FROM hub_room_deliveries d WHERE d.parent_id=p.id AND d.state IN ('queued','sent') AND COALESCE(d.reason_code,'')<>'finished-without-answer')
          OR EXISTS(SELECT 1 FROM hub_room_assistant_calls c WHERE c.parent_id=p.id AND c.state IN ('queued','working'))
          OR EXISTS(SELECT 1 FROM hub_gateway_questions g WHERE g.parent=p.id AND g.state IN ('queued','sent','admitted','delivered','consumed','uncertain'))
        )
      ORDER BY p.sequence ASC LIMIT 500`).all(roomId, member.joined_sequence, member.joined_sequence, member.joined_sequence) as { id: string }[]).map(r => r.id);
  }

  /**
   * M-5858: room managers withdraw ONLY the confirmed `questionIds` that are still waiting and visible to them in a
   * non-archived group room (never newer questions that arrived after the confirm dialog opened). Interactive person
   * manager only (never AI apps, ordinary members, or non-manager Hub admins). Keeps question text; retires deliveries,
   * assistant calls and gateway questions via `retireQuestion`; notifies Fleets post-commit; writes one per-question
   * `room.question-withdrawn` audit row plus one `room.questions-withdrawn-all` row in the same transaction.
   */
  async withdrawAllWaiting(ctx: HubRequestContext, roomId: string, input: unknown): Promise<{ ok: true; questions: number; withdrawn: number }> {
    if (ctx.application) throw new HubProtocolError("denied");
    const body = validated(z.strictObject({ questionIds: z.array(uuid).min(1).max(500) }), input);
    const uniqueIds = [...new Set(body.questionIds)];
    const person = await this.who(ctx);
    const done = this.core.atomic((db, tx) => {
      const room = this.room(db, roomId);
      if (room.assistant_for) throw new HubRoomRefusal(403, "denied");
      const member = this.member(db, roomId, person, true);
      if (room.archived) throw new HubRoomRefusal(409, "archived");
      const placeholders = uniqueIds.map(() => "?").join(",");
      const posts = db.prepare(`SELECT p.* FROM hub_room_posts p
        WHERE p.room_id=? AND p.deleted_at IS NULL
          AND p.id IN (${placeholders})
          AND p.sequence>=?
          AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=p.id), p.sequence)>=?
          AND (p.answer_to IS NULL OR EXISTS(SELECT 1 FROM hub_room_posts original WHERE original.id=p.answer_to AND original.room_id=p.room_id AND original.sequence>=?))
          AND (
            EXISTS(SELECT 1 FROM hub_room_deliveries d WHERE d.parent_id=p.id AND d.state IN ('queued','sent') AND COALESCE(d.reason_code,'')<>'finished-without-answer')
            OR EXISTS(SELECT 1 FROM hub_room_assistant_calls c WHERE c.parent_id=p.id AND c.state IN ('queued','working'))
            OR EXISTS(SELECT 1 FROM hub_gateway_questions g WHERE g.parent=p.id AND g.state IN ('queued','sent','admitted','delivered','consumed','uncertain'))
          )
        ORDER BY p.sequence ASC`).all(roomId, ...uniqueIds, member.joined_sequence, member.joined_sequence, member.joined_sequence) as PostRow[];
      if (!posts.length) throw new HubRoomRefusal(409, "not-open");
      const sent: { id: string; fleetId: string; roomId: string }[] = [];
      const changedIds = new Set<string>();
      let withdrawnCount = 0;
      const actor = { kind: "person" as const, person: personFromString(person) };
      for (const post of posts) {
        const sentRows = db.prepare(`SELECT id,fleet_id FROM hub_room_deliveries WHERE ${OPEN_DELIVERIES} AND state='sent' AND fleet_id IS NOT NULL`)
          .all(post.id) as { id: string; fleet_id: string }[];
        for (const d of sentRows) sent.push({ id: d.id, fleetId: d.fleet_id, roomId });
        const gwWithdrawn = db.prepare("UPDATE hub_gateway_questions SET state='withdrawn' WHERE parent=? AND state IN ('queued','sent','admitted','delivered','consumed','uncertain')").run(post.id).changes;
        const byOther = !(post.author_kind === "person" && post.author_subject === person);
        const retiredReplies = retireQuestion(db, post.id, "withdrawn", byOther);
        withdrawnCount += retiredReplies.length + gwWithdrawn;
        changedIds.add(post.id);
        for (const rid of retiredReplies) changedIds.add(rid);
        this.core.audit(tx, { requestId: ctx.requestId, actor, action: "room.question-withdrawn",
          result: "completed", reasonCode: "manager", roomId, messageId: post.id });
      }
      this.core.audit(tx, { requestId: ctx.requestId, actor,
        action: "room.questions-withdrawn-all", result: "completed", reasonCode: "manager", roomId });
      const rows = [...changedIds].map(id => db.prepare("SELECT * FROM hub_room_posts WHERE id=?").get(id) as PostRow).filter(Boolean);
      return { questions: posts.length, count: withdrawnCount, rows, sent };
    }, this.fence(ctx));
    if (done.sent.length) void this.agents.withdrawn(done.sent);
    for (const row of done.rows) this.emit({ type: "message.updated", roomId, data: { roomId, message: this.projection(row) }, sequence: row.sequence });
    this.emit({ type: "room.changed", roomId, data: { roomId } });
    return { ok: true, questions: done.questions, withdrawn: done.count };
  }

  /**
   * M-3127: add or take back my reaction on a post I can see (since my joined_sequence; not a room line, not an answer
   * still to come). Set semantics: adding twice or removing what is not there changes nothing and emits nothing.
   */
  async react(ctx: HubRequestContext, id: string, postId: unknown, input: unknown): Promise<{ reactions: NonNullable<RoomMessage["reactions"]> }> {
    const body = validated(reactSchema, input), target = validated(uuid, postId);
    if (!validRoomEmoji(body.emoji)) throw new HubProtocolError("invalid");
    const me = await this.who(ctx);
    const done = this.core.atomic(db => {
      const member = this.member(db, id, me);
      if (this.room(db, id).archived) throw new HubRoomRefusal(409, "archived");
      const post = this.visiblePost(db, id, member, target);
      if (post.deleted_at != null || post.author_kind === "system" || post.stage && post.stage !== "answered") throw new HubRoomRefusal(409, "invalid");
      let changed: boolean;
      if (body.on) {
        const has = db.prepare("SELECT emoji FROM hub_room_reactions WHERE post_id=? GROUP BY emoji").all(post.id) as { emoji: string }[];
        if (!has.some(r => r.emoji === body.emoji) && has.length >= ROOM_REACTION_LIMIT) throw new HubRoomRefusal(409, "limit");
        changed = db.prepare("INSERT OR IGNORE INTO hub_room_reactions(room_id,post_id,member_id,emoji,created_at) VALUES(?,?,?,?,?)").run(id, post.id, member.id, body.emoji, this.core.now()).changes > 0;
      } else changed = db.prepare("DELETE FROM hub_room_reactions WHERE post_id=? AND member_id=? AND emoji=?").run(post.id, member.id, body.emoji).changes > 0;
      return { post, changed, reactions: this.reactions(db, post.id) };
    }, this.fence(ctx));
    // The post as it now is, on the stream every open tab already reads (message.updated): no new event name.
    if (done.changed) this.emit({ type: "message.updated", roomId: id, data: { roomId: id, message: this.projection(done.post) }, sequence: done.post.sequence });
    return { reactions: done.reactions };
  }
  /**
   * M-3340: the signed-in person's own pins in a group room — newest first, each with the message as messages() shows it to
   * them now. A pin whose message they can no longer see (it is older than their joining, or its question is not theirs)
   * is left out. Nobody else's pins are ever read, and nobody else learns of these.
   */
  /**
   * M-3533 R1: the room's office for a member (office.ts roomOfficeView): its agents and assistant, each in the state the
   * member list shows, "answering" while the Hub waits on its answer to a question asked here. 409 office-off when a
   * manager turned it off; a 1:1 assistant chat has none.
   */
  async officeState(ctx: HubRequestContext, id: string) {
    if (!this.office) throw new HubRoomRefusal(404, "not-found");
    const me = await this.who(ctx); this.agents.sweep(id);
    return this.core.atomic(db => {
      this.member(db, id, me); const room = this.room(db, id);
      if (room.assistant_for) throw new HubRoomRefusal(404, "not-found");
      if (!officeOn(room.office_enabled)) throw new HubRoomRefusal(409, "office-off");
      // What a message's progress says (agents.ts), so the two never disagree; a wait that ran out was settled by the sweep above.
      const answering = this.agents.answering(db, id);
      // R2a: each Fleet's catalog read once (it is the owner's latest, kept by the Hub: there when the Fleet is offline).
      const catalogs = new Map<string, Map<string, RoomOfficeLook> | null>();
      const transportState = this.core.deps.store.read();
      const lookOf = (fleetId: string, exposureId: string) => {
        if (!catalogs.has(fleetId)) catalogs.set(fleetId, this.looks ? this.looks(fleetId, db, transportState) : null);
        return catalogs.get(fleetId)?.get(exposureId) ?? null;
      };
      const agents = (db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind IN ('agent','assistant') ORDER BY kind,id").all(id) as MemberRow[]).map(m => {
        if (m.kind === "assistant") { const p = this.assistant.presence(id); return officeAgent("assistant", "Hub assistant", p, p === "working", true); }
        const e = readExposure(db, m.subject), p = this.agents.presence(m.subject).presence as RoomPresence;
        return withLook(officeAgent(m.subject, e?.display_name ?? m.subject, p, answering.has(m.subject)), e?.fleet_id ? lookOf(e.fleet_id, m.subject) : null);
      });
      return roomOfficeView({ name: room.name, style: room.office_style }, agents, this.core.now());
    }, this.fence(ctx));
  }
  async pins(ctx: HubRequestContext, id: string): Promise<{ pins: Array<{ messageId: string; pinnedAt: number; message: RoomMessage }> }> {
    const me = await this.who(ctx);
    return this.core.atomic(db => ({ pins: this.pinList(db, id, this.member(db, id, me), me) }), this.fence(ctx));
  }
  /** M-3340: pin (on) or unpin a message the person can see; answers with their pins. Past ROOM_PINS_MAX: 409 pins-full. */
  async pin(ctx: HubRequestContext, id: string, postId: unknown, on: boolean) {
    const target = validated(uuid, postId), me = await this.who(ctx);
    const out = this.core.atomic(db => {
      const member = this.member(db, id, me);
      if (on) {
        const post = this.visiblePost(db, id, member, target);
        if (post.deleted_at != null || post.author_kind === "system") throw new HubRoomRefusal(409, "invalid");
        const has = db.prepare("SELECT 1 FROM hub_room_pins WHERE room_id=? AND person=? AND post_id=?").get(id, me, post.id);
        if (!has && (db.prepare("SELECT COUNT(*) n FROM hub_room_pins WHERE room_id=? AND person=?").get(id, me) as { n: number }).n >= ROOM_PINS_MAX) throw new HubRoomRefusal(409, "pins-full");
        if (!has) db.prepare("INSERT INTO hub_room_pins(room_id,person,post_id,pinned_at) VALUES(?,?,?,?)").run(id, me, post.id, this.core.now());
      } else db.prepare("DELETE FROM hub_room_pins WHERE room_id=? AND person=? AND post_id=?").run(id, me, target);
      return { pins: this.pinList(db, id, member, me) };
    }, this.fence(ctx));
    // The person's other tabs and devices read their pins again; the event says only which room.
    this.emit({ type: "pins.changed", roomId: id, data: { roomId: id }, audiencePerson: me });
    return out;
  }
  private pinList(db: DB, id: string, member: MemberRow, me: string) {
    const rows = db.prepare("SELECT post_id,pinned_at FROM hub_room_pins WHERE room_id=? AND person=? ORDER BY pinned_at DESC,rowid DESC").all(id, me) as { post_id: string; pinned_at: number }[];
    const out: Array<{ messageId: string; pinnedAt: number; message: RoomMessage }> = [];
    for (const row of rows) {
      let post: PostRow;
      try { post = this.visiblePost(db, id, member, row.post_id); } catch { continue; }
      out.push({ messageId: row.post_id, pinnedAt: row.pinned_at, message: this.projection(post) });
    }
    return out;
  }
  /**
   * M-3127: a post exactly as messages() shows it to `member` — since their joined_sequence, its lineage's audience floor
   * too (Ridge, M-3118: the descendants of a question older than them stay hidden), and an answer only when its question
   * is theirs to see. 404 otherwise.
   */
  private visiblePost(db: DB, roomId: string, member: MemberRow, postId: string): PostRow {
    const post = db.prepare("SELECT * FROM hub_room_posts WHERE id=? AND room_id=? AND sequence>=? AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=hub_room_posts.id),sequence)>=?")
      .get(postId, roomId, member.joined_sequence, member.joined_sequence) as PostRow | undefined;
    if (!post || post.answer_to && !db.prepare("SELECT 1 FROM hub_room_posts WHERE id=? AND room_id=? AND sequence>=?").get(post.answer_to, roomId, member.joined_sequence)) throw new HubRoomRefusal(404, "not-found");
    return post;
  }
  async preparePreviewShare(ctx: HubRequestContext, roomId: string, answerId: string, page: PreviewPage) {
    const me = await this.who(ctx);
    validated(uuid, answerId);
    return (db: DB) => {
      this.fence(ctx).assertCurrent();
      if (this.room(db, roomId).archived) throw new HubProtocolError("not-found");
      const member = this.member(db, roomId, me);
      const answer = this.visiblePost(db, roomId, member, answerId);
      if (answer.author_kind !== "agent" || !answer.answer_to || answer.stage !== "answered" || answer.deleted_at != null)
        throw new HubProtocolError("not-found");
      const ask = this.visiblePost(db, roomId, member, answer.answer_to);
      const exposure = readExposure(db, answer.author_id);
      if (ask.author_kind !== "person" || ask.author_subject !== me || db.prepare("SELECT 1 FROM hub_mcp_room_posts WHERE post_id=?").get(ask.id) || ask.deleted_at != null || !exposure || exposureOf(exposure).state !== "published")
        throw new HubProtocolError("not-found");
      if ([ask.content_ref, answer.content_ref].some(ref => !this.core.deps.content.get(ref))) throw new HubProtocolError("not-found");
      const result = previewSharePage(db, this.core.deps, roomId, answer.id, answer.content_ref, "question", page);
      return { html: result.html, title: result.title || exposure.display_name, place: this.room(db, roomId).name, exposure: exposure.id,
        question: ask.id, answer: answer.id, until: Infinity };
    };
  }

  /** #5914: throws unless the asker is still in the room and can still open this answer there, and its agent is still shared. */
  async previewShareOpen(ctx: HubRequestContext, roomId: string, answerId: string) {
    const me = await this.who(ctx);
    validated(uuid, answerId);
    return (db: DB) => {
      this.fence(ctx).assertCurrent();
      if (this.room(db, roomId).archived) throw new HubProtocolError("not-found");
      const member = this.member(db, roomId, me), answer = this.visiblePost(db, roomId, member, answerId);
      if (answer.author_kind !== "agent" || !answer.answer_to || answer.stage !== "answered" || answer.deleted_at != null)
        throw new HubProtocolError("not-found");
      const ask = this.visiblePost(db, roomId, member, answer.answer_to), exposure = readExposure(db, answer.author_id);
      if (ask.author_kind !== "person" || ask.author_subject !== me || ask.deleted_at != null || !exposure || exposureOf(exposure).state === "withdrawn")
        throw new HubProtocolError("not-found");
    };
  }

  /** M-3127: a member's name as the room shows it (a person's display name, an agent's exposure name, the assistant). */
  private memberName(db: DB, memberId: string): string {
    const m = db.prepare("SELECT * FROM hub_room_members WHERE id=?").get(memberId) as MemberRow | undefined;
    if (!m) return "";
    if (m.kind === "person") return this.name(db, m.subject);
    if (m.kind === "assistant") return "Room assistant";
    return readExposure(db, m.subject)?.display_name ?? "";
  }
  /**
   * M-3127 B: press an answer's button, or vote in its poll (the direct chat's body: { setId, index | options,
   * idempotencyKey }). Plain buttons: the question's asker only (403 not-asker), the first press wins, and it becomes the
   * asker's own room message — the button's label, replying to the answer, to that agent — delivered by the ordinary room
   * ask (the agent gets the click line). Polls: every person who can see it; a later vote replaces mine until it closes.
   */
  async click(ctx: HubRequestContext, id: string, input: unknown): Promise<{ ok: true }> {
    const body = parseHubButtonPress(input), me = await this.who(ctx);
    const done = this.core.atomic((db, tx) => {
      const member = this.member(db, id, me);
      if (this.room(db, id).archived) throw new HubRoomRefusal(409, "archived");
      const row = this.buttons.row(db, body.setId);
      if (!row || row.room_id !== id) throw new HubRoomRefusal(404, "not-found");
      const answer = this.visiblePost(db, id, member, row.post_id), b = this.buttons.choices(row);
      if (!b) throw new HubRoomRefusal(409, "expired");
      if (!b.poll && row.asker_member !== member.id) throw new HubButtonRefusal("not-asker");
      const { picked, digest } = this.buttons.selection(b, body);
      const dup = db.prepare("SELECT set_id,digest FROM hub_room_button_operations WHERE room_id=? AND member_id=? AND idempotency_key=?").get(id, member.id, body.idempotencyKey) as { set_id: string; digest: string } | undefined;
      if (dup) { if (dup.set_id !== body.setId || dup.digest !== digest) throw new HubRoomRefusal(409, "conflict"); return { answer, click: null as PostRow | null, expiredClosed: null as { roomId: string; answerSequence: number; answerMessage: RoomMessage; lineId: string | null; lineSequence: number; lineMessage: RoomMessage | null } | null, changed: false, expiredNow: false, next: null as number | null }; }
      // W2-19 (P8f): enforce the deadline authoritatively inside click without stalling on unrelated due sets;
      // if this target set is already past its deadline, close only this row once, emit its transition, and refuse.
      const now = this.core.now();
      if (row.state === "open" && now >= row.expires_at) {
        const closed = this.closeButtonRow(db, tx, row, now);
        return {
          answer,
          click: null as PostRow | null,
          expiredClosed: closed,
          changed: !!closed,
          expiredNow: true,
          next: this.buttons.nextDeadline(db),
        };
      }
      this.buttons.assertOpen(row);
      let click: PostRow | null = null;
      if (!b.poll) {
        const i = picked[0]!, label = b.labels[i]!, value = b.values?.[i] ?? label, name = this.name(db, me);
        // One click per set, whatever the browser's key: the set's own key makes a second press a conflict, not a post.
        const key = setKey(body.setId), clickDigest = createHash("sha256").update(JSON.stringify({ text: label, mentions: [answer.author_id], replyTo: answer.id })).digest("hex");
        click = this.insert(db, tx, id, { kind: "person", id: member.id, subject: me, name }, label, [answer.author_id], key, clickDigest, answer.id);
        this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "room.message", result: "completed", roomId: id, messageId: click.id, contentRef: click.content_ref });
        this.automation.human(db, click);
        if (db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(id, answer.author_id))
          this.agents.enqueue(db, tx, click, member.id, { asker: me, name, text: replyButtonClickText({ label, value }) });
        this.buttons.choose(db, row, i, now, member.id);
      } else {
        db.prepare("INSERT INTO hub_room_votes(set_id,member_id,options,at) VALUES(?,?,?,?) ON CONFLICT(set_id,member_id) DO UPDATE SET options=excluded.options,at=excluded.at")
          .run(row.id, member.id, JSON.stringify(picked), now);
        this.buttons.voted(db, row);
      }
      db.prepare("INSERT INTO hub_room_button_operations VALUES(?,?,?,?,?)").run(id, member.id, body.idempotencyKey, body.setId, digest);
      return { answer, click, expiredClosed: null as { roomId: string; answerSequence: number; answerMessage: RoomMessage; lineId: string | null; lineSequence: number; lineMessage: RoomMessage | null } | null, changed: true, expiredNow: false, next: null as number | null };
    }, this.fence(ctx));
    if (done.expiredNow) {
      if (done.expiredClosed) this.publishClosedButtons([done.expiredClosed]);
      this.armButtons(undefined, done.next);
      throw new HubButtonRefusal("expired", 409);
    }
    if (done.changed) this.emit({ type: "message.updated", roomId: id, data: { roomId: id, message: this.projection(done.answer) }, sequence: done.answer.sequence });
    if (done.click) {
      this.emit({ type: "message.added", roomId: id, data: { roomId: id, message: this.projection(done.click) }, sequence: done.click.sequence, includeUnread: true });
      this.agents.publishQueued(done.click.id); this.agents.wake();
    }
    return { ok: true };
  }
  /** M-3127 B / W2-19: arm one timer for the next open set's deadline; yield and rearm while more sets remain due. */
  private armButtons(delay?: number, knownNext?: number | null): void {
    if (this.buttonsClosed || !this.core.live()) return;
    const now = this.core.now();
    let wait: number;
    let targetAt: number;
    let yielding = false;
    if (delay !== undefined) {
      wait = Math.max(0, delay);
      targetAt = now + wait;
    } else {
      let next: number | null;
      if (knownNext !== undefined) {
        next = knownNext;
      } else {
        try { next = this.core.readAtomic(db => this.buttons.nextDeadline(db)); }
        catch {
          this.buttonsBackoffUntil = Math.max(this.buttonsBackoffUntil, now + ROOM_BUTTONS_BACKOFF_MS);
          this.armButtons(ROOM_BUTTONS_BACKOFF_MS);
          return;
        }
      }
      if (next === null) {
        if (this.buttonsTimer) clearTimeout(this.buttonsTimer);
        this.buttonsTimer = null;
        this.buttonsArmedAt = null;
        this.buttonsYielding = false;
        return;
      }
      targetAt = Math.max(next, this.buttonsBackoffUntil);
      if (targetAt <= now) {
        // Yield a loop turn (direct-room buttons.ts precedent: >=1 ms) so sends/reads interleave while due bursts drain.
        wait = ROOM_BUTTONS_YIELD_MS;
        yielding = true;
      } else {
        wait = targetAt - now;
      }
    }
    if (this.buttonsTimer !== null && this.buttonsArmedAt !== null) {
      if (yielding && this.buttonsYielding) return;
      if (!yielding && !this.buttonsYielding && targetAt >= this.buttonsArmedAt && this.buttonsArmedAt > now) return;
    }
    if (this.buttonsTimer) clearTimeout(this.buttonsTimer);
    this.buttonsArmedAt = targetAt;
    this.buttonsYielding = yielding;
    this.buttonsTimer = setTimeout(() => {
      this.buttonsTimer = null;
      this.buttonsArmedAt = null;
      this.buttonsYielding = false;
      if (this.buttonsClosed || !this.core.live()) return;
      try {
        const res = this.closeDueButtons();
        this.buttonsBackoffUntil = 0;
        this.armButtons(undefined, res.next);
      } catch {
        this.buttonsBackoffUntil = this.core.now() + ROOM_BUTTONS_BACKOFF_MS;
        this.armButtons(ROOM_BUTTONS_BACKOFF_MS);
      }
    }, Math.min(wait, 2 ** 31 - 1));
    this.buttonsTimer.unref?.();
  }
  /** Close one due button/poll row inside an open write transaction; projects messages using `db` (zero extra atomic() calls). */
  private closeButtonRow(db: DB, tx: HubTx, row: RoomButtonsRow, now: number): {
    roomId: string; answerSequence: number; answerMessage: RoomMessage;
    lineId: string | null; lineSequence: number; lineMessage: RoomMessage | null;
  } | null {
    const b = this.buttons.choices(row);
    const answer = db.prepare("SELECT * FROM hub_room_posts WHERE id=?").get(row.post_id) as PostRow | undefined;
    if (!b?.poll || !answer) {
      if (!this.buttons.close(db, row, now, "expired")) return null;
      return answer ? { roomId: answer.room_id, answerSequence: answer.sequence, answerMessage: this.projection(answer, db), lineId: null, lineSequence: 0, lineMessage: null } : null;
    }
    if (!this.buttons.close(db, row, now, "closed")) return null;
    const votes = this.buttons.votes(db, row.id);
    const ballots: PollBallot[] = votes.map(v => ({ voter: v.member_id, name: this.memberName(db, v.member_id), options: v.options, at: v.at }));
    const text = pollResultsText({ id: row.id, buttons: b.labels.map((label, i) => ({ label, value: b.values?.[i] ?? label })), createdAt: row.created_at, expiresAt: row.expires_at }, b.poll, ballots, now);
    // The room line says only that it closed (counts are on the poll; names only with showVoters, on the poll too).
    const line = this.insert(db, tx, row.room_id, { kind: "system", id: "poll-closed", subject: "system", name: answer.author_name }, systemLines.pollClosed(votes.length));
    const l = this.automation.lineage(db, answer);
    db.prepare("INSERT INTO hub_room_post_lineage VALUES(?,?,?,?,NULL)").run(line.id, l.root_id, l.depth, l.audience_sequence);
    db.prepare("UPDATE hub_room_buttons SET result_post=? WHERE id=?").run(line.id, row.id);
    const d = db.prepare("SELECT asker,asker_member FROM hub_room_deliveries WHERE id=?").get(row.delivery_id) as { asker: string; asker_member: string } | undefined;
    const room = this.room(db, row.room_id);
    const agentHere = db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(row.room_id, answer.author_id);
    const askerHere = d && db.prepare("SELECT 1 FROM hub_room_members WHERE id=? AND room_id=?").get(d.asker_member, row.room_id);
    if (d && agentHere && askerHere && !room.archived)
      this.agents.enqueue(db, tx, { ...line, mentions: JSON.stringify([answer.author_id]) }, d.asker_member, { asker: d.asker, name: "Poll results", text });
    this.core.audit(tx, { requestId: row.id, actor: { kind: "local-host" }, action: "room.poll-closed", result: "completed", roomId: row.room_id, messageId: line.id, contentRef: line.content_ref });
    return {
      roomId: answer.room_id,
      answerSequence: answer.sequence,
      answerMessage: this.projection(answer, db),
      lineId: line.id,
      lineSequence: line.sequence,
      lineMessage: this.projection(line, db),
    };
  }
  private publishClosedButtons(closed: Array<{ roomId: string; answerSequence: number; answerMessage: RoomMessage; lineId: string | null; lineSequence: number; lineMessage: RoomMessage | null }>): void {
    for (const item of closed) {
      this.emit({ type: "message.updated", roomId: item.roomId, data: { roomId: item.roomId, message: item.answerMessage }, sequence: item.answerSequence });
      if (item.lineId && item.lineMessage) {
        this.emit({ type: "message.added", roomId: item.roomId, data: { roomId: item.roomId, message: item.lineMessage }, sequence: item.lineSequence });
        this.agents.publishQueued(item.lineId);
      }
    }
    if (closed.some(x => x.lineId !== null)) this.agents.wake();
  }
  /**
   * M-3127 B / W2-19: close at most ROOM_BUTTONS_CLOSE_BATCH (32) sets past their deadline in one transaction,
   * returning the next open deadline so the scheduler can yield and rearm cleanly without a second transaction.
   */
  private closeDueButtons(scope?: { roomId?: string; limit?: number }): { closed: number; next: number | null } {
    if (this.buttonsClosed || !this.core.live()) return { closed: 0, next: null };
    const limit = scope?.limit ?? ROOM_BUTTONS_CLOSE_BATCH;
    const out = this.core.atomic((db, tx) => {
      const changed: Array<{ roomId: string; answerSequence: number; answerMessage: RoomMessage; lineId: string | null; lineSequence: number; lineMessage: RoomMessage | null }> = [];
      const rows = scope?.roomId ? this.buttons.dueInRoom(db, scope.roomId, limit) : this.buttons.due(db, limit);
      for (const row of rows) {
        const res = this.closeButtonRow(db, tx, row, this.core.now());
        if (res) changed.push(res);
      }
      return { changed, next: this.buttons.nextDeadline(db) };
    });
    this.publishClosedButtons(out.changed);
    return { closed: out.changed.length, next: out.next };
  }
  /**
   * M-3127 (agent reactions, on room-answer-buttons-v1): an agent's reaction (its `react`) to the room question it was asked — only on that delivery's
   * own question, from the Fleet and owner it went to, while the agent is still in the room. One reaction per agent and
   * post (a later one replaces it; "" takes it back), stored under the agent's membership; the post as it now is goes out
   * on the room stream (message.updated).
   */
  async agentReact(input: import("../types.js").HubRoomReact, link: import("../server.js").HubLinkContext): Promise<import("../types.js").HubRoomReactResult> {
    const body = validated(roomReactSchema, input);
    if (body.emoji !== "" && !validRoomEmoji(body.emoji)) throw new HubProtocolError("invalid");
    if (!link.current() || !link.features.has(HUB_ROOM_REACT_CAPABILITY)) throw new HubProtocolError("revoked");
    const apply = (db: Database.Database) => {
      const d = db.prepare("SELECT * FROM hub_room_deliveries WHERE id=?").get(body.messageId) as { room_id: string; parent_id: string; exposure_id: string; fleet_id: string; owner: string; agent_member: string } | undefined;
      if (!d || d.fleet_id !== link.fleetId || d.owner !== personKeyString(link.owner) || d.room_id !== body.roomId || d.exposure_id !== body.exposureId) throw new HubProtocolError("denied");
      const room = this.room(db, d.room_id);
      if (room.archived) return { post: null, changed: false, archived: true };   // a result, never a broken member link
      if (!db.prepare("SELECT 1 FROM hub_room_members WHERE id=? AND room_id=? AND kind='agent' AND subject=?").get(d.agent_member, d.room_id, d.exposure_id)) throw new HubProtocolError("revoked");
      const post = db.prepare("SELECT * FROM hub_room_posts WHERE id=? AND room_id=?").get(d.parent_id, d.room_id) as PostRow | undefined;
      if (!post) throw new HubProtocolError("not-found");
      // Under the agent as the room lists it (its exposure id: the members panel's id for an agent), so the page can name it.
      const who = d.exposure_id;
      const had = db.prepare("SELECT emoji FROM hub_room_reactions WHERE post_id=? AND member_id=?").all(post.id, who) as { emoji: string }[];
      if (had.length === (body.emoji ? 1 : 0) && (!body.emoji || had[0]!.emoji === body.emoji)) return { post, changed: false };
      if (body.emoji && !had.some(r => r.emoji === body.emoji)
        && (db.prepare("SELECT COUNT(DISTINCT emoji) n FROM hub_room_reactions WHERE post_id=? AND member_id<>?").get(post.id, who) as { n: number }).n >= ROOM_REACTION_LIMIT
        && !(db.prepare("SELECT 1 FROM hub_room_reactions WHERE post_id=? AND emoji=?").get(post.id, body.emoji))) throw new HubProtocolError("invalid");
      db.prepare("DELETE FROM hub_room_reactions WHERE post_id=? AND member_id=?").run(post.id, who);
      if (body.emoji) db.prepare("INSERT INTO hub_room_reactions(room_id,post_id,member_id,emoji,created_at) VALUES(?,?,?,?,?)").run(d.room_id, post.id, who, body.emoji, this.core.now());
      return { post, changed: true };
    };
    const done = body.acknowledge ? await this.agents.acknowledgeReaction(body, link, apply) : this.core.atomic(apply);
    if ("archived" in done) return { messageId: body.messageId, ok: false, code: "archived" };
    if (done.changed && done.post) this.emit({ type: "message.updated", roomId: done.post.room_id, data: { roomId: done.post.room_id, message: this.projection(done.post) }, sequence: done.post.sequence });
    return { messageId: body.messageId, ok: true, ...(body.acknowledge ? { acknowledged: true as const } : {}) };
  }
  /** A read first settles due sets in that room (bounded to ROOM_BUTTONS_CLOSE_BATCH) and rearms the scheduler for any rest. */
  private settleButtons(roomId?: string): void {
    if (this.buttonsClosed || !this.core.live()) return;
    const now = this.core.now();
    const check = this.core.readAtomic(db => {
      const next = this.buttons.nextDeadline(db);
      if (next === null || next > now) return { next, roomHasDue: false };
      const roomHasDue = roomId ? this.buttons.dueInRoom(db, roomId, 1).length > 0 : true;
      return { next, roomHasDue };
    });
    if (check.next === null || check.next > now) return;
    if (!check.roomHasDue) { this.armButtons(undefined, check.next); return; }
    const res = this.closeDueButtons(roomId ? { roomId } : undefined);
    this.armButtons(undefined, res.next);
  }
  /**
   * M-3127 C: messages with these words in the group rooms I am in, newest first — exactly what messages() would show me
   * (since my joined_sequence, the lineage floor, answered rows only, no room lines). The text is encrypted at rest and
   * retention deletes it, so there is no plaintext index: a bounded scan (ROOM_SEARCH_SCAN posts a request), and `cursor`
   * when more remain ("search older messages"). Every word must appear (NFKC, case-folded). ROOM_SEARCH_PER_MINUTE each.
   */
  async search(ctx: HubRequestContext, q: unknown, limit: unknown = 20, cursor: unknown = null, connected = () => true) {
    const query = typeof q === "string" ? q.trim() : "", n = typeof limit === "number" ? limit : Number(limit);
    const terms = [...new Set(fold(query).split(/\s+/).filter(Boolean))].slice(0, 8);
    if (query.length < 1 || query.length > 100 || !terms.length || !Number.isSafeInteger(n) || n < 1 || n > ROOM_SEARCH_LIMIT) throw new HubProtocolError("invalid");
    let after: { at: number; id: string } | null = null;
    if (cursor !== null && cursor !== undefined && cursor !== "") {
      const c = typeof cursor === "string" ? /^(\d{1,15})\.([a-f0-9-]{36})$/.exec(cursor) : null;
      if (!c) throw new HubProtocolError("invalid");
      after = { at: Number(c[1]), id: c[2]! };
    }
    const me = await this.who(ctx);
    // A search reads and decrypts up to ROOM_SEARCH_SCAN posts on the event loop: at most ROOM_SEARCH_PER_MINUTE a minute
    // each (429 busy, the page says to try again in a moment). One person's map entry; old times drop on every call.
    const now = this.core.now(), recent = (this.searches.get(me) ?? []).filter(t => t > now - 60_000);
    if (recent.length >= ROOM_SEARCH_PER_MINUTE) { this.searches.set(me, recent); throw new HubRoomRefusal(429, "busy"); }
    this.searches.set(me, [...recent, now]);
    if (this.searches.size > 10_000) for (const [k, v] of this.searches) if (!v.some(t => t > now - 60_000)) this.searches.delete(k);
    // Freeze the original ordering and scan budget once. Only carry keys across
    // turns, so a new arrival cannot move the cursor or displace a candidate.
    const scope = `FROM hub_room_posts p
      JOIN hub_room_members m ON m.room_id=p.room_id AND m.kind='person' AND m.subject=?
      JOIN hub_group_rooms r ON r.id=p.room_id
      WHERE p.sequence>=m.joined_sequence AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=p.id),p.sequence)>=m.joined_sequence
        AND p.author_kind<>'system' AND (p.stage IS NULL OR p.stage='answered')
        AND (p.answer_to IS NULL OR EXISTS(SELECT 1 FROM hub_room_posts o WHERE o.id=p.answer_to AND o.sequence>=m.joined_sequence))`;
    const fence = this.fence(ctx);
    const check = () => { if (!connected()) throw new HubProtocolError("stale"); };
    check();
    const candidates = this.core.readAtomic(db => db.prepare(`SELECT p.id, p.created_at ${scope}
      AND (? IS NULL OR p.created_at<? OR p.created_at=? AND p.id<?)
      ORDER BY p.created_at DESC,p.id DESC LIMIT ?`).all(me, after?.at ?? null, after?.at ?? 0, after?.at ?? 0, after?.id ?? "", ROOM_SEARCH_SCAN) as Pick<PostRow, "id" | "created_at">[], fence);
    const visible = (db: DB) => {
      const query = db.prepare(`SELECT p.*, r.name AS room_name ${scope} AND p.id=? AND p.created_at=?`);
      return (index: number) => {
        const key = candidates[index]!;
        return query.get(me, key.id, key.created_at) as (PostRow & { room_name: string }) | undefined;
      };
    };
    const match = (row: PostRow | undefined) => {
      if (!row || row.deleted_at != null) return;
      const text = this.core.deps.content.get(row.content_ref)?.question;
      if (!text) return;
      const lower = fold(text);
      if (terms.every(term => lower.includes(term))) return text;
    };
    const matches: number[] = [];
    let scanned = 0;
    while (scanned < candidates.length && matches.length < n) {
      if (scanned) await new Promise<void>(resolve => setImmediate(resolve));
      check();
      this.core.readAtomic(db => {
        const current = visible(db), end = Math.min(scanned + 32, candidates.length);
        while (scanned < end && matches.length < n) {
          if (match(current(scanned))) matches.push(scanned);
          scanned++;
        }
      }, fence);
    }
    // A previous slice may predate a withdrawal, retention sweep or loss of
    // membership. Rebuild only surviving hits in one final read snapshot.
    check();
    return this.core.readAtomic(db => {
      const current = visible(db);
      const hits = matches.flatMap(index => {
        const row = current(index), text = match(row);
        if (!row || !text) return [];
        const author = { kind: row.author_kind, name: this.viaAuthor(row, db).name ?? row.author_name };
        return [{ roomId: row.room_id, roomName: row.room_name, messageId: row.id, sequence: row.sequence,
          at: row.created_at, author, ...searchSnippet(text, terms) }];
      });
      const more = scanned < candidates.length || scanned === ROOM_SEARCH_SCAN;
      const last = more && current(scanned - 1);
      return { hits, ...(last ? { cursor: `${last.created_at}.${last.id}` } : {}) };
    }, fence);
  }
  /** M-3125: before any upload body is read — a member of a room that is not archived, and room in their pending budget. */
  async uploadAdmit(ctx: HubRequestContext, id: string, declaredBytes: number): Promise<void> {
    const me = await this.who(ctx), store = this.store();
    this.core.atomic(db => { this.member(db, id, me); if (this.room(db, id).archived) throw new HubRoomRefusal(409, "archived"); store.admit(db, { uploader: me }, declaredBytes); }, this.fence(ctx));
  }
  /**
   * M-3125: a member's file for a later post in this room, pending one hour (as in a 1:1 chat). M-4254: `settle` runs in the
   * same transaction (an AI app's operation receipt), so the file and its receipt commit together or not at all.
   */
  async upload(ctx: HubRequestContext, id: string, name: string, bytes: Buffer, settle?: (db: DB, fileId: string) => void, connected = () => true): Promise<GroupRoomFileView> {
    const me = await this.who(ctx), store = this.store();
    const check = () => { if (!connected() || !this.core.live() || ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); };
    this.core.readAtomic(db => {
      this.member(db, id, me); if (this.room(db, id).archived) throw new HubRoomRefusal(409, "archived");
    }, this.fence(ctx));
    return store.upload(name, bytes, check, save => this.core.atomic((db, tx) => {
      this.member(db, id, me); if (this.room(db, id).archived) throw new HubRoomRefusal(409, "archived");
      const ref = save(db, id, me);
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "file.upload", result: "allowed",
        reasonCode: `question:${ref.size}:${ref.mime}:${ref.sha256}`, contentRef: this.core.deps.content.put(tx, { question: ref.name }), roomId: id,
        ...(ctx.application ? { codeId: ctx.application.id } : {}) });   // M-4254: an upload through an AI app names the app
      settle?.(db, ref.id);
      return groupFileView(id, ref);
    }, this.fence(ctx)), true);
  }
  /**
   * M-3125: one of this room's files, for a current member: a file on a post they can see (at or after their join floor, the
   * room's history rule) or their own pending upload. Every read is audited.
   */
  async download(ctx: HubRequestContext, id: string, fileId: string, connected = () => true): Promise<{ name: string; mime: string; image: boolean; bytes: Buffer }> {
    const me = await this.who(ctx), store = this.store();
    const check = () => { if (!connected() || !this.core.live() || ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); };
    const before = this.core.readAtomic(db => this.readableFile(db, store, id, me, fileId, this.core.now()), this.fence(ctx));
    const bytes = await store.download(before, work => this.core.readAtomic(work), check);
    check();
    return this.core.atomic((db, tx) => {
      const row = this.readableFile(db, store, id, me, fileId, this.core.now());
      store.assertSameFile(db, before, row);
      // M-4254: a read through an AI app names the app (its grant id) in the record.
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: personFromString(me) }, action: "file.read", result: "allowed",
        reasonCode: `${row.direction}:${row.size}:${row.mime}:${row.sha256}`, ...(row.message_id ? { messageId: row.message_id } : {}), roomId: id,
        ...(ctx.application ? { codeId: ctx.application.id } : {}) });
      return { name: shownFileName(row.name), mime: row.mime, image: isInlineImage(row.mime), bytes };
    }, this.fence(ctx));
  }
  /** M-4254: what `download` would serve this person (same visibility rule), without reading or auditing the bytes. */
  async fileInfo(ctx: HubRequestContext, id: string, fileId: string): Promise<{ id: string; name: string; size: number; mime: string; image: boolean; shared: boolean }> {
    const me = await this.who(ctx), store = this.store(), now = this.core.now();
    return this.core.atomic(db => {
      const row = this.readableFile(db, store, id, me, fileId, now);
      return { id: fileId, name: shownFileName(row.name), size: row.size, mime: row.mime, image: isInlineImage(row.mime), shared: row.state === "bound" };
    }, this.fence(ctx));
  }
  private readableFile(db: DB, store: HubAttachmentStore, id: string, me: string, fileId: string, now: number) {
    const member = this.member(db, id, me), row = store.row(db, fileId);
    if (!row || row.room_id !== id) throw new HubProtocolError("not-found");
    // The listing's own visibility rule (Ridge, M-3118): the post at or after the floor, its lineage's audience at or after it, and the
    // post it answers too — a chained answer after a viewer joined does not reveal a hidden question's files, nor its own.
    const visible = row.state === "bound" && !!row.message_id && !!db.prepare(`SELECT 1 FROM hub_room_posts p WHERE p.id=? AND p.room_id=? AND p.sequence>=?
      AND (p.stage IS NULL OR p.stage='answered')
      AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=p.id),p.sequence)>=?
      AND (p.answer_to IS NULL OR EXISTS(SELECT 1 FROM hub_room_posts o WHERE o.id=p.answer_to AND o.sequence>=?))`).get(row.message_id, id, member.joined_sequence, member.joined_sequence, member.joined_sequence);
    const own = row.state === "pending" && row.uploader === me && (row.expires_at ?? 0) > now;
    if (!own && !visible) throw new HubProtocolError("not-found");
    return row;
  }
  /** Read through `upTo` (a post id), or through the room's newest post when `upTo` is absent (M-4116: Mark as read). */
  async markRead(ctx: HubRequestContext, id: string, upTo: unknown) {
    const target = upTo === undefined ? null : validated(uuid, upTo), me = await this.who(ctx);
    this.core.atomic(db => { const member = this.member(db, id, me);
      const row = target === null
        ? db.prepare("SELECT MAX(sequence) AS sequence FROM hub_room_posts WHERE room_id=? AND sequence>=?").get(id, member.joined_sequence) as { sequence: number | null }
        : db.prepare("SELECT sequence FROM hub_room_posts WHERE id=? AND room_id=? AND sequence>=?").get(target, id, member.joined_sequence) as { sequence: number } | undefined;
      if (!row) throw new HubRoomRefusal(404, "not-found");
      if (row.sequence === null) return;                                    // nothing posted since I joined: nothing to read
      runHubSql(db, "UPDATE hub_room_members SET read_sequence=MAX(read_sequence,?) WHERE id=?", row.sequence, member.id);
      missedRead(db, member.id, row.sequence);
    }, this.fence(ctx));
    this.emit({ type: "unread.changed", roomId: id, data: { roomId: id }, readPerson: me }); return { ok: true };
  }
  /** Membership and history bounds for this exact person at the final open fence. */
  streamMembership(ctx: HubRequestContext, person: string): ReadonlyMap<string, MemberRow> {
    return this.core.atomic(db => new Map((db.prepare(
      "SELECT * FROM hub_room_members WHERE kind='person' AND subject=?",
    ).all(person) as MemberRow[]).map(row => [row.room_id, row])), this.fence(ctx));
  }

  private streamChanges?: Database.Statement;

  /** Undefined requests the fresh path. Null is an authorized projection with no visible frame.
   * The caller checks its own proof on both sides of this synchronous projection, including cache hits. */
  streamEvent(member: MemberRow, event: RoomEvent, snapshot: UnreadSnapshot | undefined, route: StreamRoute) {
    const routed = route.member;
    if (event.removedPerson || event.audiencePerson || event.roomId !== member.room_id ||
      routed.subject !== member.subject || routed.id !== member.id || routed.joined_sequence !== member.joined_sequence ||
      event.readPerson && event.readPerson !== member.subject) return undefined;
    if ((event.includeUnread || event.type === "unread.changed") && !snapshot) return undefined;
    if (snapshot && (snapshot.subject !== member.subject || snapshot.id !== member.id ||
      snapshot.joined_sequence !== member.joined_sequence)) return undefined;
    if (event.type === "unread.changed") return { roomId: event.roomId, unread: snapshot!.count };
    if ((event.type === "presence.changed" || event.type === "member.changed") &&
      !event.includeUnread && event.sequence === undefined && !event.data.message) return ownerPresence(event, member.subject);
    if (event.type === "room.changed" && event.sequence === undefined && !event.includeUnread && !event.data.message) {
      // Session expiry and assistant presence can change without any SQL writes.
      return this.core.atomic(db => {
        const current = this.countedMembers(db, member.subject, event.roomId)[0];
        if (!current || current.id !== member.id || current.joined_sequence !== member.joined_sequence) return undefined;
        return { roomId: event.roomId, room: this.summary(db, this.room(db, event.roomId), current, current) };
      });
    }
    if (event.type !== "message.added" && event.type !== "message.updated") return undefined;

    // A local write between paced tabs can change lineage, deletion or agent ownership.
    // total_changes() covers writes on this handle. The stream proof fences foreign writers.
    const cached = route.cached;
    if (cached && this.streamChanges?.get() === cached.version) return cached.data;
    return this.core.atomic(db => {
      const data = this.projectEvent(db, { ...member, read_sequence: routed.read_sequence }, event, snapshot);
      if (route.multiple) {
        const changes = this.streamChanges ??= db.prepare("SELECT total_changes()").pluck();
        const version = changes.get();
        if (typeof version === "number" && Number.isSafeInteger(version)) route.cached = { version, data };
      }
      return data;
    });
  }

  /** Deliver in the same synchronous turn as the fresh membership and history-floor checks. */
  async event(ctx: HubRequestContext, event: RoomEvent, snapshot: UnreadSnapshot | undefined,
    deliver: (data: Record<string, unknown> | null) => void): Promise<void> {
    const me = await this.who(ctx);
    const data = this.core.atomic(db => {
      if (event.removedPerson) return event.removedPerson === me ? event.data : null;
      const member = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(event.roomId, me) as MemberRow | undefined;
      return member ? this.projectEvent(db, member, event, snapshot) : null;
    }, this.fence(ctx));
    deliver(data);
  }

  /** Replay uses this tab's fresh stream enrollment, never another tab's
   * projection. The caller checks its authority epoch and policy version
   * immediately before this read and again before writing, without yielding. */
  replayEvent(enrolled: MemberRow, event: RoomEvent) {
    if (event.audiencePerson || event.removedPerson || enrolled.room_id !== event.roomId) return null;
    return this.core.atomic(db => {
      const member = db.prepare("SELECT * FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?")
        .get(event.roomId, enrolled.subject) as MemberRow | undefined;
      if (!member || member.id !== enrolled.id || member.joined_sequence !== enrolled.joined_sequence ||
          member.role !== enrolled.role) return null;
      const { roomId, data } = event;
      if (event.type === "message.added" || event.type === "message.updated") {
        const row = db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? AND id=?").get(roomId, data.messageId) as PostRow | undefined;
        if (!row || row.sequence !== event.sequence || row.sequence < member.joined_sequence) return null;
        const projected: Record<string, unknown> = { roomId, message: this.projection(row, db) };
        if (data.parentId !== undefined) {
          if (row.answer_to !== data.parentId) return null;
          const parent = db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? AND id=? AND sequence>=?")
            .get(roomId, row.answer_to, member.joined_sequence) as PostRow | undefined;
          if (!parent) return null;
          projected.parent = { id: parent.id, ask: this.projection(parent, db).ask };
        }
        if (data.missNotice === true && row.stage === "not-answered") projected.missNotice = true;
        event = { ...event, data: projected };
      } else if (event.type === "presence.changed") {
        const memberId = data.memberId;
        if (typeof memberId !== "string" || !db.prepare(
          "SELECT 1 FROM hub_room_members WHERE room_id=? AND kind IN ('assistant','agent') AND subject=?"
        ).get(roomId, memberId)) return null;
        const status = memberId === "assistant" ? { presence: this.assistant.presence(roomId) } : this.agents.presenceFor(memberId, enrolled.subject, db);
        event = { ...event, data: { roomId, memberId, ...status } };
      }
      return this.projectEvent(db, member, event, undefined);
    });
  }

  private projectEvent(db: DB, member: MemberRow, event: RoomEvent, snapshot: UnreadSnapshot | undefined) {
    const me = member.subject;
    if (event.roomId !== member.room_id || event.readPerson && event.readPerson !== me) return null;
    const unreadData = () => ({
      roomId: event.roomId,
      // A captured count is display data for this event. It is usable only under the fresh member's exact read bounds.
      unread: snapshot && snapshot.subject === me && snapshot.id === member.id &&
        snapshot.joined_sequence === member.joined_sequence && snapshot.read_sequence === member.read_sequence
        ? snapshot.count : this.unread(db, event.roomId, member),
    });
    if (event.type === "unread.changed") return unreadData();
    const message = event.data.message as RoomMessage | undefined;
    if (event.sequence !== undefined && event.sequence < member.joined_sequence ||
      message && db.prepare("SELECT 1 FROM hub_room_post_lineage WHERE post_id=? AND audience_sequence<?").get(message.id, member.joined_sequence) ||
      message?.answerTo && !db.prepare("SELECT 1 FROM hub_room_posts WHERE id=? AND room_id=? AND sequence>=?").get(message.answerTo, event.roomId, member.joined_sequence)) {
      return event.includeUnread ? unreadData() : null;
    }
    if (message && (!message.removed || message.removed === "retention")) {
      const post = db.prepare("SELECT * FROM hub_room_posts WHERE id=? AND room_id=?").get(message.id, event.roomId) as PostRow | undefined;
      if (post?.deleted_at != null) {
        return { ...event.data, message: this.projection(post, db), ...(event.includeUnread ? unreadData() : {}) };
      }
      if (post && !message.removed && this.ownsAgentPost(db, post, me)) {
        return { ...event.data, message: { ...message, canDeleteAsOwner: true }, ...(event.includeUnread ? unreadData() : {}) };
      }
    }
    if (event.includeUnread) return { ...event.data, ...unreadData() };
    if (event.type === "room.changed") return { roomId: event.roomId, room: this.summary(db, this.room(db, event.roomId), member) };
    return ownerPresence(event, me);
  }
}
