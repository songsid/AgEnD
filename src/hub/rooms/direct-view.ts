/** Seam-1 projections keep the direct service's grant, execution and receipt machinery intact. */
import { directPostsAvailable } from "../direct-posts.js";
import type { HubRoomEntryView, HubRoomListItem } from "../rooms.js";
import type { RoomMessage } from "./types.js";
import { personKeyString } from "../identity.js";
import type { HubCore } from "../http/core.js";
import type Database from "better-sqlite3";
import { HubProtocolError } from "../validation.js";

export function directRoomView(room: HubRoomListItem, presence: "idle" | "working" | "paused" | "offline" | "later" = "offline", unread = 0, intro: {intro?:string} = {}, reported = false) {
  return { ...room, kind: "direct" as const, name: room.exposureName, people: 1, agents: 1, online: presence === "idle" || presence === "working" ? 1 : 0, unread,
    lastText: "", lastAuthor: "", archived: room.state === "closed",
    agent: { ...intro, ...(room.answerOnly?{answerOnly:true}:{}), ...(room.agentKind?{agentKind:room.agentKind}:{}), exposureId: room.exposureId, owner: { name: room.ownerName, ...(personKeyString(room.asker) === personKeyString(room.ownerAtCreation) ? { mine: true } : {}) }, presence, ...(reported ? { reported: true } : {}) } };
}
export function directMessages(room: HubRoomListItem, entries: readonly HubRoomEntryView[], askerName: string): RoomMessage[] {
  return entries.flatMap<RoomMessage>(entry => {
    const base = { roomId: room.id, mentions: [] as string[] };
    if(entry.reopened)return [{...base,id:entry.messageId,at:entry.receipt.at,author:{kind:"system" as const,id:"hub",name:""},system:{kind:"direct-reopened" as const,name:""},text:"Reopened"}];
    if(entry.ownPost)return [{...base,id:entry.messageId,at:entry.receipt.at,author:{kind:"agent" as const,id:room.exposureId,name:room.exposureName,owner:{name:room.ownerName}},text:entry.answer??"",...(entry.answerRemoved ? {removed:entry.answerRemoved,retentionDays:entry.retentionDays}:{}),...(entry.answerFiles?.length?{files:entry.answerFiles}:{})}];
    const question: RoomMessage = { ...base, id: entry.messageId, at: entry.askedAt ?? entry.receipt.at,
      author: { kind: "person", id: personKeyString(room.asker), name: askerName,...(entry.via?{via:{...entry.via,kind:"app" as const}}:{}) }, text: entry.question ?? "",
      stage: entry.receipt.stage === "answered" ? "answered" : ["queued", "delivered", "consumed"].includes(entry.receipt.stage) ? "working" : "not-answered",
      // M-3951: the stage its delivery mark shows. An agent that finished without replying had the question (its status line says so).
      receiptStage: entry.receipt.reasonCode === "finished-without-answer" ? "consumed" : entry.receipt.stage,
      ...(entry.receipt.reasonCode === "sharing-policy-wait" || entry.receipt.reasonCode === "sharing-policy-expired" || entry.receipt.reasonCode === "sharing-owner-decision" || entry.receipt.reasonCode === "sharing-owner-expired" ? { reasonCode: entry.receipt.reasonCode } : {}),
      ...(entry.receipt.reasonCode === "access-ended" ? { reasonCode: "access-ended" as const } : {}),
      ...(entry.receipt.reasonCode === "cannot-answer" ? { reasonCode: "cannot-answer" as const } : {}),
      ...(entry.receipt.reasonCode === "owner-declined" ? { reasonCode: "owner-declined" as const } : {}),
      // M-4399: the asker withdrew it (the question stays; the thread says so where the answer would be).
      ...(entry.receipt.reasonCode === "author-withdrawn" ? { reasonCode: "asker-withdrawn" as const } : {}),
      ...(entry.receipt.reasonCode === "share-needs-reshare" ? { reasonCode: "share-needs-reshare" as const } : {}),
      ...(entry.idempotencyKey ? { idempotencyKey: entry.idempotencyKey } : {}), ...(entry.questionFiles?.length ? { files: entry.questionFiles } : {}),
      ...(entry.replyTo ? { replyTo: entry.replyTo } : {}) };
    const agent = { kind: "agent" as const, id: room.exposureId, name: room.exposureName, owner: { name: room.ownerName } };
    // M-3596: an open question's answer row before it has text, as a group room's (the thread's work bar reads it): working
    // once the agent was handed it, else queued (with how many open questions to it came first). The answer replaces it.
    if (entry.questionRemoved) {
      question.removed = entry.questionRemoved;
      question.retentionDays = entry.retentionDays;
      if (entry.deletedQuestionAndAnswer) question.deletedQuestionAndAnswer = true;
      delete question.stage;
      delete question.receiptStage;
    }
    const pending: RoomMessage[] = entry.answer === undefined && question.stage === "working" && !question.reasonCode && (entry.startedAt !== undefined || entry.ahead !== undefined)
      ? [{ ...base, id: `${entry.messageId}:answer`, at: entry.startedAt ?? question.at, author: agent, text: "", answerTo: entry.messageId,
        stage: entry.startedAt !== undefined ? "working" : "queued", ...(entry.startedAt !== undefined ? { startedAt: entry.startedAt } : { ahead: entry.ahead }) }]
      : [];
    return [question, ...pending, ...(entry.answer === undefined && !entry.answerRemoved ? [] : [{ ...base, id: `${entry.messageId}:answer`, at: entry.receipt.at,
      author: agent, text: entry.answer ?? "", ...(entry.reaction ? { directReaction: true as const } : {}), ...(entry.answerRemoved ? { removed: entry.answerRemoved, retentionDays: entry.retentionDays } : {}),
      replyTo: entry.messageId, ...(entry.answerFiles?.length ? { files: entry.answerFiles } : {}),
      ...(entry.buttons ? { buttons: { ...entry.buttons, asker: { id: personKeyString(room.asker), name: askerName } } } : {}) }])];
  });
}

/** A late answer is unread even when its question predates the last read action. */
export function directUnread(core: HubCore, room: HubRoomListItem): number {
  if (room.state !== "active") return 0;
  return core.atomic(db => directUnreadIn(db, [room.id]).get(room.id) ?? 0);
}
/**
 * S-346 F5: unread counts of many direct rooms in one pass (two grouped statements), inside the caller's transaction.
 * Rooms with nothing unread are absent from the map. Callers pass active rooms only (an ended room reads 0).
 */
export function directUnreadIn(db: Database.Database, roomIds: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (roomIds.length === 0) return out;
  const ids = JSON.stringify(roomIds), add = (rows: { room_id: string; n: number }[]) => { for (const r of rows) out.set(r.room_id, (out.get(r.room_id) ?? 0) + r.n); };
  if (directPostsAvailable(db)) add(db.prepare(`SELECT p.room_id, COUNT(*) AS n FROM hub_direct_posts p WHERE p.room_id IN (SELECT value FROM json_each(?))
    AND NOT EXISTS(SELECT 1 FROM hub_direct_post_reads r WHERE r.post_id=p.id) GROUP BY p.room_id`).all(ids) as { room_id: string; n: number }[]);
  add(db.prepare(`SELECT m.room_id, COUNT(*) AS n FROM hub_messages m WHERE m.room_id IN (SELECT value FROM json_each(?)) AND m.answer_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM hub_direct_room_reads r WHERE r.room_id=m.room_id AND r.message_id=m.id AND r.answer_id=m.answer_id) GROUP BY m.room_id`).all(ids) as { room_id: string; n: number }[]);
  return out;
}
/** Read through `upTo` (a message, `<id>:answer` or a post), or — `upTo` null (M-4116: Mark as read) — everything in the room. */
export function markDirectRead(core: HubCore, roomId: string, upTo: string | null): void {
  core.atomic(db => {
    if (upTo === null) {
      if (directPostsAvailable(db)) db.prepare("INSERT OR IGNORE INTO hub_direct_post_reads(post_id) SELECT id FROM hub_direct_posts WHERE room_id=?").run(roomId);
      db.prepare(`INSERT INTO hub_direct_room_reads(room_id,message_id,answer_id) SELECT room_id,id,answer_id FROM hub_messages WHERE room_id=? AND answer_id IS NOT NULL
        ON CONFLICT(room_id,message_id) DO UPDATE SET answer_id=excluded.answer_id`).run(roomId);
      return;
    }
    const answer = upTo.endsWith(":answer"), id = upTo.replace(/:answer$/, "");
    const own=directPostsAvailable(db)?db.prepare("SELECT sequence FROM hub_direct_posts WHERE room_id=? AND id=?").get(roomId,id) as {sequence:number}|undefined:undefined;
    const marker = db.prepare("SELECT sequence FROM hub_direct_reopens WHERE room_id=? AND id=?").get(roomId,id) as {sequence:number}|undefined;
    const target = marker??own??db.prepare("SELECT sequence,answer_id FROM hub_messages WHERE room_id=? AND id=?").get(roomId, id) as { sequence: number; answer_id: string | null } | undefined;
    if (!target || answer && !("answer_id" in target&&target.answer_id)) throw new HubProtocolError("not-found");
    if(directPostsAvailable(db))db.prepare(`INSERT OR IGNORE INTO hub_direct_post_reads(post_id) SELECT id FROM hub_direct_posts WHERE room_id=? AND sequence${own||answer?"<=":"<"}?`).run(roomId,target.sequence);
    db.prepare(`INSERT INTO hub_direct_room_reads(room_id,message_id,answer_id)
      SELECT room_id,id,answer_id FROM hub_messages WHERE room_id=? AND sequence${own || answer ? "<=" : "<"}? AND answer_id IS NOT NULL
      ON CONFLICT(room_id,message_id) DO UPDATE SET answer_id=excluded.answer_id`).run(roomId, target.sequence);
  });
}
