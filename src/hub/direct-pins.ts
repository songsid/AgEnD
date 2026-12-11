/**
 * M-4395 (PR-B): personal pins in an agent's one-to-one chat (a direct room) — the asker's own, as M-3340's are in a group
 * room. Only the room's asker reads or changes them (anyone else: not-found, as the group routes hide rooms); at most
 * ROOM_PINS_MAX per person per room. A pin is a reference — the message stays the one copy and its visibility applies at
 * every read — to a view id the page holds: a question (`<id>`), its answer (`<id>:answer`) or an owner's post (`<id>`).
 *
 * Additive only: one new table and its index; no existing table changes. As with every registered Hub migration, a build
 * older than this one refuses the upgraded database (applyHubMigrations: an unknown component), so going back below this
 * version means restoring the backup taken before the upgrade.
 */
import type Database from "better-sqlite3";
import type { HubHttpMigration } from "./http/schema.js";

export const HUB_DIRECT_PINS_MIGRATION: HubHttpMigration = Object.freeze({ component: "s3-direct-pins", version: 1, up(db: Database.Database) {
  db.exec(`CREATE TABLE hub_direct_room_pins(room_id TEXT NOT NULL REFERENCES hub_rooms(id) ON DELETE CASCADE,person TEXT NOT NULL,
  message_id TEXT NOT NULL,pinned_at INTEGER NOT NULL,PRIMARY KEY(room_id,person,message_id));
CREATE INDEX hub_direct_room_pins_person ON hub_direct_room_pins(person,room_id,pinned_at);`);
} });

/** A view id a direct room's page holds: a message or post id, or a question's answer (`<id>:answer`). */
export const DIRECT_PIN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?::answer)?$/;

/** Whether this database has the table (a store opened by an older schema step has not). */
export function directPinsAvailable(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_direct_room_pins'").get();
}

/** The person's pins in the room, newest first: references only (the route projects each as the room shows it). */
export function directPinRows(db: Database.Database, roomId: string, person: string): Array<{ messageId: string; pinnedAt: number }> {
  if (!directPinsAvailable(db)) return [];
  return (db.prepare("SELECT message_id,pinned_at FROM hub_direct_room_pins WHERE room_id=? AND person=? ORDER BY pinned_at DESC,rowid DESC")
    .all(roomId, person) as Array<{ message_id: string; pinned_at: number }>).map((r) => ({ messageId: r.message_id, pinnedAt: r.pinned_at }));
}

/**
 * #5153 review: whether a pin's target is still something the room shows its asker — the projection's own rules
 * (rooms.ts readCurrent): a question not deleted and its content kept; an answer that exists, not deleted by its owner
 * nor taken with its question (a derived deletion, or its content cleared with it), and kept — so the late answer to a
 * question deleted while its agent was already working, which the room shows, can be pinned; an owner's post not
 * deleted and kept. Retention removes content, never the rows: a
 * target whose content is gone is a tombstone, never shown, so it holds no pin slot.
 */
export function directPinLive(db: Database.Database, content: { get(ref: string): unknown }, roomId: string, viewId: string): boolean {
  const answer = viewId.endsWith(":answer"), id = answer ? viewId.slice(0, -7) : viewId;
  const m = db.prepare("SELECT question_ref,answer_ref,deleted_at,answer_deleted_at,reason_code FROM hub_messages WHERE id=? AND room_id=?").get(id, roomId) as
    { question_ref: string; answer_ref: string | null; deleted_at: number | null; answer_deleted_at: number | null; reason_code: string | null } | undefined;
  if (m) {
    if (!answer) return m.deleted_at == null && content.get(m.question_ref) !== undefined;
    const derived = m.deleted_at != null && m.reason_code === "author-deleted-derived";
    return !derived && m.answer_ref != null && m.answer_deleted_at == null && content.get(m.answer_ref) !== undefined;
  }
  if (answer) return false;
  const post = db.prepare("SELECT content_ref,deleted_at FROM hub_direct_posts WHERE id=? AND room_id=?").get(id, roomId) as
    { content_ref: string; deleted_at: number | null } | undefined;
  return !!post && post.deleted_at == null && content.get(post.content_ref) !== undefined;
}

/** The messages that went (a deleted question takes its answer with it): their pins go, whoever made them. */
export function dropDirectPins(db: Database.Database, roomId: string, messageIds: readonly string[]): void {
  if (!messageIds.length || !directPinsAvailable(db)) return;
  db.prepare(`DELETE FROM hub_direct_room_pins WHERE room_id=? AND message_id IN (${messageIds.map(() => "?").join(",")})`).run(roomId, ...messageIds);
}
