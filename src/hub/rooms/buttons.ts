/**
 * M-3127 B: an agent answer's buttons or poll in a group room (docs/design/hub-rooms-reactions-polls-search.md §B).
 * Pure SQL helpers on the caller's transaction — HubGroupRooms owns the orchestration (click → the asker's post,
 * close → a room line + the results delivered to the agent). A button is data, never an approval.
 */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { HubAnswerButtonSet, type HubButtonSetRow, type HubButtonSetView } from "../answer-button-set.js";
import type { HubAnswerButtons, HubTx } from "../types.js";
import type { HubContentStore } from "../http/deps.js";

type DB = Database.Database;
/** M-3127: one press per set — its click post's idempotency key, a UUID shape derived from the set id. */
export const setKey = (setId: string) => { const h = createHash("sha256").update(`room-button:${setId}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
/** M-5375: is this post a press of a button on the answer it replies to (not something its author wrote)? */
export function isButtonPress(db: DB, post: { reply_to: string | null; idempotency_key: string | null }): boolean {
  const set = post.reply_to ? db.prepare("SELECT id FROM hub_room_buttons WHERE post_id=?").get(post.reply_to) as { id: string } | undefined : undefined;
  return !!set && post.idempotency_key === setKey(set.id);
}
export interface RoomButtonsRow extends HubButtonSetRow {
  post_id: string; room_id: string; delivery_id: string; asker_member: string; content_ref: string;
  created_at: number; chosen_member: string | null; result_post: string | null;
}
export interface RoomVote { member_id: string; options: number[]; at: number }
export interface RoomButtonsView extends HubButtonSetView {
  asker: { id: string; name: string };
}

export class RoomButtons extends HubAnswerButtonSet<RoomButtonsRow> {
  constructor(private readonly content: HubContentStore, private readonly openedAt: () => number) { super("room", openedAt); }
  /** At the answer's disclosure, in its transaction: the set opens (a poll for its seconds, buttons for a day). */
  /**
   * Returns the choices' content ref (the caller audits it: the content store reads only what an audit record binds), or
   * null when that set id (the Fleet's) is already taken — the answer then carries no buttons, and nothing is stored or
   * audited for it (Fable #3931 P3: never an "opened" audit for a set that was not opened).
   */
  record(db: DB, tx: HubTx, d: { id: string; room_id: string; reply_id: string; asker_member: string }, b: HubAnswerButtons): string | null {
    if (db.prepare("SELECT 1 FROM hub_room_buttons WHERE id=? OR post_id=?").get(b.id, d.reply_id)) return null;
    const now = this.openedAt(), ref = this.content.put(tx, { buttons: b });
    db.prepare(`INSERT INTO hub_room_buttons(id,post_id,room_id,delivery_id,asker_member,content_ref,created_at,expires_at,state)
      VALUES(?,?,?,?,?,?,?,?,'open')`).run(b.id, d.reply_id, d.room_id, d.id, d.asker_member, ref, now, this.deadlineAt(b, now));
    return ref;
  }
  row(db: DB, setId: string): RoomButtonsRow | undefined { return db.prepare("SELECT * FROM hub_room_buttons WHERE id=?").get(setId) as RoomButtonsRow | undefined; }
  forPost(db: DB, postId: string): RoomButtonsRow | undefined { return db.prepare("SELECT * FROM hub_room_buttons WHERE post_id=?").get(postId) as RoomButtonsRow | undefined; }
  /** W2-19 (P8f): due button sets scoped to one room, using the existing (state, expires_at) index and bounded by limit. */
  dueInRoom(db: DB, roomId: string, limit = 32): RoomButtonsRow[] {
    return db.prepare("SELECT * FROM hub_room_buttons WHERE state='open' AND expires_at<=? AND room_id=? ORDER BY expires_at,id LIMIT ?")
      .all(this.openedAt(), roomId, limit) as RoomButtonsRow[];
  }
  /** The choices, from the content store; undefined once retention removed them (the set is then inert). */
  choices(row: RoomButtonsRow): HubAnswerButtons | undefined { return this.content.get(row.content_ref)?.buttons; }
  votes(db: DB, setId: string): RoomVote[] {
    return (db.prepare("SELECT member_id,options,at FROM hub_room_votes WHERE set_id=? ORDER BY at,member_id").all(setId) as { member_id: string; options: string; at: number }[])
      .map(v => ({ member_id: v.member_id, options: JSON.parse(v.options) as number[], at: v.at })).filter(v => v.options.length > 0);
  }
  /**
   * A message's view for every viewer alike (the page keeps its own vote, as in direct chats). Counts when revealed (live,
   * or closed); voters' names only when closed with showVoters. `name(memberId)`: a member's display name.
   */
  view(db: DB, postId: string, name: (memberId: string) => string): RoomButtonsView | undefined {
    const row = this.forPost(db, postId); if (!row) return undefined;
    const b = this.choices(row); if (!b) return undefined;
    return {
      ...this.project(row, b, () => this.votes(db, row.id).map(v => ({ voter: v.member_id, name: "", options: v.options, at: v.at })),
        () => name(row.chosen_member ?? row.asker_member), name),
      asker: { id: row.asker_member, name: name(row.asker_member) },
    };
  }
}
