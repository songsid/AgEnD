/**
 * M-4395 (PR-B): personal pins in an agent's one-to-one chat (a direct room) — the asker's own, as M-3340's are in a group
 * room. Only the room's asker reads or changes them (anyone else: not-found, as the group routes hide rooms); at most
 * ROOM_PINS_MAX per person per room. A pin is a reference — the message stays the one copy and its visibility applies at
 * every read — to a view id the page holds: a question (`<id>`), its answer (`<id>:answer`) or an owner's post (`<id>`).
 *
 * Additive only: one new table, nothing else changes, so an older build that opens the database still works (it never
 * reads the table) and a rollback needs no restore.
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

/** The messages that went (a deleted question takes its answer with it): their pins go, whoever made them. */
export function dropDirectPins(db: Database.Database, roomId: string, messageIds: readonly string[]): void {
  if (!messageIds.length || !directPinsAvailable(db)) return;
  db.prepare(`DELETE FROM hub_direct_room_pins WHERE room_id=? AND message_id IN (${messageIds.map(() => "?").join(",")})`).run(roomId, ...messageIds);
}
