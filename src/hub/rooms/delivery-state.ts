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
      AND d.state IN ('queued','sent') AND d.answer_id IS NULL AND d.expires_at>?
      AND (d.reason_code IS NULL OR d.reason_code='sharing-policy-released')
      AND r.deleted_at IS NULL AND r.stage IN ('queued','working')`).all(id, at) as (Reply & { id: string })[];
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
