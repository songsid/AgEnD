/** The caller owns the audited transaction, permission checks and post-commit events.
 * Only a successful guarded transition may change its own reply placeholder. */
import type Database from "better-sqlite3";
import { HubProtocolError } from "../validation.js";
import { agentAnswered, questionGone, questionMissed } from "./unanswered.js";

type DB = Database.Database;
type Reply = { reply_id: string };
type Answer = { ref: string; at: number };
type Event =
  | { kind: "dispatch"; epoch: number; at: number }
  | { kind: "retry"; epoch: number }
  | { kind: "missing" }
  | { kind: "reaction"; at: number }
  | { kind: "answer"; answerId: string; digest: string | null; answer: Answer }
  | { kind: "discard"; answerId: string; digest: string }
  | { kind: "expired" | "retired"; reason: string | null }
  | { kind: "stop-sharing" };

function finish(db: DB, row: Reply, answer?: Answer) {
  if (answer) {
    const seq = (db.prepare("SELECT COALESCE(MAX(sequence),0)+1 n FROM hub_room_posts WHERE room_id=(SELECT room_id FROM hub_room_posts WHERE id=?)")
      .get(row.reply_id) as { n: number }).n;
    db.prepare("UPDATE hub_room_posts SET content_ref=?,stage='answered',together_reply=NULL,sequence=?,created_at=? WHERE id=?")
      .run(answer.ref, seq, answer.at, row.reply_id);
  } else {
    db.prepare("UPDATE hub_room_posts SET stage='not-answered' WHERE id=? AND stage<>'answered'").run(row.reply_id);
  }
}

const pending = "state IN ('queued','sent')";
// #6097: the question's sequence is the cutoff, even if several questions share a
// timestamp or another one arrived while the agent was composing the answer.
// Keep placeholders out of context, search and post counts. Only the real reply
// is a post. A separate answer already in flight can still fill its own row.
function closeEarlierQuestions(db: DB, id: string, reply: string, at: number): void {
  const earlier = db.prepare(`SELECT d.id,d.reply_id FROM hub_room_deliveries a
    JOIN hub_room_posts q ON q.id=a.parent_id
    JOIN hub_room_deliveries d ON d.room_id=a.room_id AND d.agent_member=a.agent_member
      AND d.exposure_id=a.exposure_id AND d.exposure_revision=a.exposure_revision
      AND d.asker_member=a.asker_member AND d.asker=a.asker
    JOIN hub_room_posts p ON p.id=d.parent_id
    JOIN hub_room_posts r ON r.id=d.reply_id
    WHERE a.id=? AND q.author_kind='person' AND q.deleted_at IS NULL
      AND p.author_kind='person' AND p.deleted_at IS NULL AND p.sequence<q.sequence
      AND (a.source_exposure_id IS NULL OR a.on_behalf=1)
      AND (d.source_exposure_id IS NULL OR d.on_behalf=1)
      AND d.state='sent' AND d.sent_epoch>0 AND d.answer_id IS NULL AND d.expires_at>?
      AND (d.reason_code IS NULL OR d.reason_code='sharing-policy-released')
      AND r.deleted_at IS NULL AND r.stage='working'`).all(id, at) as (Reply & { id: string })[];
  if (!earlier.length) return;
  const settle = db.prepare("UPDATE hub_room_deliveries SET state='answered',reason_code='answered-together',answered_at=? WHERE id=?");
  const link = db.prepare("UPDATE hub_room_posts SET stage='answered-together',together_reply=? WHERE id=?");
  for (const d of earlier) {
    settle.run(at, d.id);
    link.run(reply, d.reply_id);
  }
}

export function settleDelivery(db: DB, id: string, event: Event): boolean {
  const change = (set: string, guard: string, ...args: (string | number | null)[]) =>
    db.prepare(`UPDATE hub_room_deliveries SET ${set} WHERE id=? AND ${guard} RETURNING reply_id`)
      .get(...args, id) as Reply | undefined;
  let row: Reply | undefined, endedBefore = false;
  switch (event.kind) {
    case "dispatch":
      row = change("state='sent',sent_epoch=?,last_sent_at=?", pending + " AND COALESCE(reason_code,'')<>'finished-without-answer'", event.epoch, event.at);
      if (row) db.prepare("UPDATE hub_room_posts SET stage='working' WHERE id=? AND stage='queued'").run(row.reply_id);
      return !!row;
    case "retry":
      row = db.prepare(`UPDATE hub_room_deliveries SET state='queued',sent_epoch=0,last_sent_at=0
        WHERE id=? AND state='sent' AND sent_epoch=? AND answer_id IS NULL
        AND COALESCE(reason_code,'')<>'finished-without-answer' RETURNING reply_id`).get(id, event.epoch) as Reply | undefined;
      if (row) db.prepare("UPDATE hub_room_posts SET stage='queued' WHERE id=? AND stage='working'").run(row.reply_id);
      return !!row;
    case "missing":
      // The visible placeholder ends, but an answer already in flight may still arrive.
      row = change("reason_code='finished-without-answer'", pending + " AND answer_id IS NULL");
      break;
    case "reaction":
      row = change("state='answered',reason_code='acknowledged-by-reaction',answered_at=COALESCE(answered_at,?)",
        pending + " AND answer_id IS NULL", event.at);
      if (!row) throw new HubProtocolError("stale");
      db.prepare("UPDATE hub_room_posts SET stage='answered' WHERE id=?").run(row.reply_id);
      agentAnswered(db, id, event.at);
      return true;
    case "answer":
      row = change("state='answered',reason_code=NULL,answer_id=?,answer_digest=?,answered_at=COALESCE(answered_at,?)",
        `answer_id IS NULL AND (${pending} OR (state='answered' AND reason_code IN ('acknowledged-by-reaction','answered-together')))`,
        event.answerId, event.digest, event.answer.at);
      if (!row) throw new HubProtocolError("stale");
      finish(db, row, event.answer);
      agentAnswered(db, id, event.answer.at);
      closeEarlierQuestions(db, id, row.reply_id, event.answer.at);
      return true;
    case "discard":
      // Pin late-answer identity for replay without publishing its content or replacing an answer.
      row = change("state='retired',answer_id=?,answer_digest=?", "state<>'answered' AND answer_id IS NULL", event.answerId, event.digest);
      break;
    case "stop-sharing":
      row = change("state='retired',reason_code='owner-stopped-sharing'",
        `(${pending} OR (state='retired' AND reason_code='publication-changed'))`);
      break;
    case "expired":
    case "retired":
      // S-679 (Prism): it ended before, when its agent finished without an answer. That end was counted and told; this one isn't another.
      endedBefore = db.prepare("SELECT 1 FROM hub_room_deliveries WHERE id=? AND reason_code='finished-without-answer'").get(id) !== undefined;
      row = change("state=?,reason_code=?", pending, event.kind, event.reason);
      break;
  }
  if (row) finish(db, row);
  // S-679: ended by the agent's silence, not by a change to its sharing or its place in the room.
  if (row && !endedBefore && (event.kind === "missing" || event.kind === "expired" || event.kind === "retired" && event.reason === "cannot-answer")) questionMissed(db, id);
  return !!row;
}

export function settleAssistant(db: DB, id: string, event: "working" | "failed" | Answer): boolean {
  if (event === "failed") {
    const row = db.prepare(`UPDATE hub_room_assistant_calls SET state='failed',reason='unavailable'
      WHERE id=? AND state IN ('queued','working') RETURNING reply_id`).get(id) as Reply | undefined;
    if (row) finish(db, row);
    return !!row;
  }
  const row = db.prepare(`UPDATE hub_room_assistant_calls SET state=?,reason=NULL
    WHERE id=? AND state=? RETURNING reply_id`).get(event === "working" ? "working" : "answered", id,
    event === "working" ? "queued" : "working") as Reply | undefined;
  if (!row) throw new HubProtocolError("stale");
  if (event === "working") db.prepare("UPDATE hub_room_posts SET stage='working' WHERE id=?").run(row.reply_id);
  else finish(db, row, event);
  return true;
}

export function interruptAssistantCalls(db: DB) {
  const rows = db.prepare("UPDATE hub_room_assistant_calls SET state='failed',reason='interrupted' WHERE state='working' RETURNING reply_id").all() as Reply[];
  for (const row of rows) finish(db, row);
}

export const OPEN_DELIVERIES = `parent_id=? AND ${pending} AND COALESCE(reason_code,'')<>'finished-without-answer'`;
/** Retires a question's open answers; returns the answer rows it ended (their posts changed: callers emit them). */
export function retireQuestion(db: DB, parent: string, reason: "deleted" | "withdrawn", byOther = false): string[] {
  const withdrawing = reason === "withdrawn";
  // M-5127: withdrawn by someone other than its asker (an agent's owner, a room manager): its own code, so the page can say so.
  const withdrawnCode = byOther ? "withdrawn-by-other" : "asker-withdrawn";
  const rows = withdrawing
    ? db.prepare(`UPDATE hub_room_deliveries SET state='retired',reason_code=? WHERE ${OPEN_DELIVERIES} RETURNING reply_id`).all(withdrawnCode, parent)
    // M-5127: a deleted question retires every open delivery, sent ones too (the agent is told after commit, as for a
    // withdraw), so none stays `sent` until its expiry and a late answer is discarded. Its reason stays unset, as before.
    : db.prepare(`UPDATE hub_room_deliveries SET state='retired' WHERE ${OPEN_DELIVERIES} RETURNING reply_id`).all(parent);
  // Keep the visible miss and its reason, but discard any late answer after withdrawal or deletion.
  db.prepare(`UPDATE hub_room_deliveries SET state='retired' WHERE parent_id=? AND ${pending}
    AND reason_code='finished-without-answer'`).run(parent);
  const calls = db.prepare(`UPDATE hub_room_assistant_calls SET state='failed',reason=? WHERE parent_id=?
    AND ${withdrawing ? "state IN ('queued','working')" : "state='queued'"} RETURNING reply_id`).all(withdrawing && byOther ? "withdrawn-by-other" : reason, parent);
  for (const row of [...rows, ...calls] as Reply[]) finish(db, row);
  questionGone(db, parent);
  return ([...rows, ...calls] as Reply[]).map(r => r.reply_id);
}

/** The gateway publishes a completed answer without a Fleet delivery placeholder.
 * Bind only its fresh post, inside the same transaction that consumes the lease. */
export function finishExternalAnswer(db:DB, replyId:string, parentId:string, agentId:string) {
  const result=db.prepare(`UPDATE hub_room_posts SET answer_to=?, stage='answered'
    WHERE id=? AND author_kind='agent' AND author_id=? AND answer_to IS NULL AND stage IS NULL
    AND room_id=(SELECT room_id FROM hub_room_posts WHERE id=?)`).run(parentId,replyId,agentId,parentId);
  if(result.changes!==1)throw new HubProtocolError("denied");
}

/** M-5858: metadata-only per-room counts for the one-time pre-#6099 waiting-questions clean-up. */
export interface WaitingCleanupRoom {
  id: string; name: string; archived: boolean; closable: number; otherWaiting: number;
}
export interface WaitingCleanupPreview {
  done: boolean; completedAt?: number; closedCount?: number; roomCount?: number;
  totalClosable: number; totalOtherWaiting: number; rooms: WaitingCleanupRoom[];
}
interface CleanupCandidate {
  id: string; room_id: string; parent_id: string; reply_id: string; created_at: number;
  target_reply_id: string; target_answered_at: number | null;
}

/**
 * M-5858: deliveries left waiting from before #6099 that qualify to close as "answered together":
 * already handed to the agent (`state='sent' AND sent_epoch>0`, `r.stage='working'`), not policy-held or deleted,
 * from the SAME asker to the SAME agent in the SAME room, strictly before the original question of that agent's
 * latest real reply to that asker in that room (ignoring exposure_revision so pre-#6099 restarts/reshares still match).
 */
function waitingCleanupCandidates(db: DB): CleanupCandidate[] {
  const rows = db.prepare(`SELECT d.id, d.room_id, d.parent_id, d.reply_id, d.created_at,
    (SELECT last_d.id FROM hub_room_deliveries last_d
      JOIN hub_room_posts last_q ON last_q.id=last_d.parent_id
      JOIN hub_room_posts last_r ON last_r.id=last_d.reply_id
      WHERE last_d.room_id=d.room_id AND last_d.agent_member=d.agent_member AND last_d.exposure_id=d.exposure_id
        AND last_d.asker_member=d.asker_member AND last_d.asker=d.asker
        AND last_d.state='answered' AND last_d.answer_id IS NOT NULL
        AND last_q.author_kind='person' AND last_q.deleted_at IS NULL
        AND (last_d.source_exposure_id IS NULL OR last_d.on_behalf=1)
        AND last_r.deleted_at IS NULL AND last_r.stage='answered'
        AND p.sequence<last_q.sequence
      ORDER BY last_r.sequence DESC, last_q.sequence DESC LIMIT 1) AS target_delivery_id
    FROM hub_room_deliveries d
    JOIN hub_group_rooms g ON g.id=d.room_id AND g.assistant_for IS NULL
    JOIN hub_room_posts p ON p.id=d.parent_id
    JOIN hub_room_posts r ON r.id=d.reply_id
    WHERE d.state='sent' AND d.sent_epoch>0 AND d.answer_id IS NULL
      AND COALESCE(d.reason_code,'') IN ('','sharing-policy-released')
      AND p.author_kind='person' AND p.deleted_at IS NULL
      AND (d.source_exposure_id IS NULL OR d.on_behalf=1)
      AND r.deleted_at IS NULL AND r.stage='working'
    ORDER BY d.room_id, p.sequence ASC`).all() as Array<{ id: string; room_id: string; parent_id: string; reply_id: string; created_at: number; target_delivery_id: string | null }>;
  const targetStmt = db.prepare("SELECT reply_id, answered_at FROM hub_room_deliveries WHERE id=?");
  const out: CleanupCandidate[] = [];
  for (const row of rows) {
    if (!row.target_delivery_id) continue;
    const t = targetStmt.get(row.target_delivery_id) as { reply_id: string; answered_at: number | null } | undefined;
    if (!t) continue;
    out.push({ id: row.id, room_id: row.room_id, parent_id: row.parent_id, reply_id: row.reply_id, created_at: row.created_at,
      target_reply_id: t.reply_id, target_answered_at: t.answered_at });
  }
  return out;
}

/** M-5858: total open waiting items per group room (deliveries + assistant calls + gateway questions). */
function totalOpenWaitingByRoom(db: DB): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (rows: { room_id: string; n: number }[]) => {
    for (const r of rows) counts.set(r.room_id, (counts.get(r.room_id) ?? 0) + r.n);
  };
  add(db.prepare(`SELECT d.room_id, COUNT(*) AS n FROM hub_room_deliveries d
    JOIN hub_group_rooms g ON g.id=d.room_id AND g.assistant_for IS NULL
    JOIN hub_room_posts p ON p.id=d.parent_id AND p.deleted_at IS NULL
    JOIN hub_room_posts r ON r.id=d.reply_id AND r.deleted_at IS NULL
    WHERE d.state IN ('queued','sent') AND COALESCE(d.reason_code,'')<>'finished-without-answer'
    GROUP BY d.room_id`).all() as { room_id: string; n: number }[]);
  add(db.prepare(`SELECT c.room_id, COUNT(*) AS n FROM hub_room_assistant_calls c
    JOIN hub_group_rooms g ON g.id=c.room_id AND g.assistant_for IS NULL
    JOIN hub_room_posts p ON p.id=c.parent_id AND p.deleted_at IS NULL
    WHERE c.state IN ('queued','working') GROUP BY c.room_id`).all() as { room_id: string; n: number }[]);
  add(db.prepare(`SELECT q.room_id, COUNT(*) AS n FROM hub_gateway_questions q
    JOIN hub_group_rooms g ON g.id=q.room_id AND g.assistant_for IS NULL
    JOIN hub_room_posts p ON p.id=q.parent AND p.deleted_at IS NULL
    WHERE q.state IN ('queued','sent','admitted','delivered','consumed','uncertain') GROUP BY q.room_id`).all() as { room_id: string; n: number }[]);
  return counts;
}

export function previewWaitingCleanup(db: DB): WaitingCleanupPreview {
  const done = db.prepare("SELECT completed_at, closed_count, room_count FROM hub_room_waiting_cleanup WHERE singleton=1")
    .get() as { completed_at: number; closed_count: number; room_count: number } | undefined;
  if (done) {
    return { done: true, completedAt: done.completed_at, closedCount: done.closed_count, roomCount: done.room_count,
      totalClosable: 0, totalOtherWaiting: 0, rooms: [] };
  }
  const candidates = waitingCleanupCandidates(db);
  const closableByRoom = new Map<string, number>();
  for (const c of candidates) closableByRoom.set(c.room_id, (closableByRoom.get(c.room_id) ?? 0) + 1);
  const totalOpenByRoom = totalOpenWaitingByRoom(db);
  const roomIds = new Set([...closableByRoom.keys(), ...totalOpenByRoom.keys()]);
  const rooms: WaitingCleanupRoom[] = [];
  if (roomIds.size) {
    const info = db.prepare("SELECT id, name, archived FROM hub_group_rooms WHERE assistant_for IS NULL ORDER BY name, id")
      .all() as { id: string; name: string; archived: number }[];
    for (const r of info) {
      if (!roomIds.has(r.id)) continue;
      const closable = closableByRoom.get(r.id) ?? 0;
      const otherWaiting = Math.max(0, (totalOpenByRoom.get(r.id) ?? 0) - closable);
      if (closable > 0 || otherWaiting > 0) rooms.push({ id: r.id, name: r.name, archived: r.archived === 1, closable, otherWaiting });
    }
  }
  rooms.sort((a, b) => b.closable - a.closable || b.otherWaiting - a.otherWaiting || a.name.localeCompare(b.name));
  const totalClosable = rooms.reduce((s, r) => s + r.closable, 0);
  const totalOtherWaiting = rooms.reduce((s, r) => s + r.otherWaiting, 0);
  return { done: false, totalClosable, totalOtherWaiting, rooms };
}

export function runWaitingCleanup(db: DB, now: number, actor: string):
  | { alreadyDone: true }
  | { alreadyDone: false; closedCount: number; roomCount: number; completedAt: number; changedPosts: Array<{ roomId: string; postIds: string[] }> } {
  if (db.prepare("SELECT 1 FROM hub_room_waiting_cleanup WHERE singleton=1").get()) return { alreadyDone: true };
  const candidates = waitingCleanupCandidates(db);
  const settle = db.prepare("UPDATE hub_room_deliveries SET state='answered', reason_code='answered-together', answered_at=? WHERE id=? AND state='sent' AND answer_id IS NULL");
  const link = db.prepare("UPDATE hub_room_posts SET stage='answered-together', together_reply=? WHERE id=? AND deleted_at IS NULL AND stage='working'");
  const byRoom = new Map<string, Set<string>>();
  let closedCount = 0;
  for (const c of candidates) {
    const answeredAt = c.target_answered_at != null && c.target_answered_at >= c.created_at ? c.target_answered_at : now;
    if (settle.run(answeredAt, c.id).changes !== 1) continue;
    link.run(c.target_reply_id, c.reply_id);
    closedCount++;
    let set = byRoom.get(c.room_id);
    if (!set) { set = new Set(); byRoom.set(c.room_id, set); }
    set.add(c.parent_id);
    set.add(c.reply_id);
  }
  const roomCount = byRoom.size;
  db.prepare("INSERT INTO hub_room_waiting_cleanup(singleton, completed_at, actor, closed_count, room_count) VALUES(1,?,?,?,?)")
    .run(now, actor, closedCount, roomCount);
  const changedPosts = [...byRoom].map(([roomId, postIds]) => ({ roomId, postIds: [...postIds] }));
  return { alreadyDone: false, closedCount, roomCount, completedAt: now, changedPosts };
}
