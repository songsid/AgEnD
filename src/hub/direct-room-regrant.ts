import { exposurePublishedSql } from "./exposure-state.js";
import { randomUUID } from "node:crypto";
import { nextDirectSequence } from "./direct-posts.js";
import type Database from "better-sqlite3";

/** Called inside the transaction creating or opening the owner's current person grant. Messages keep their original grants. */
export function reopenDirectRoom(db: Database.Database, grantId: string, now: number): void {
  const row = db.prepare(`SELECT r.id FROM hub_grants fresh
    JOIN hub_exposures e ON e.id=fresh.exposure_id AND e.owner=fresh.owner AND e.revision=fresh.exposure_revision
    JOIN hub_rooms r ON r.exposure_id=e.id AND r.owner_at_creation=e.owner AND r.asker=fresh.subject
    JOIN hub_grants old ON old.id=r.grant_id
    WHERE fresh.id=? AND fresh.subject_kind='person' AND fresh.state='active' AND fresh.starts_at<=? AND fresh.expires_at>?
      AND ${exposurePublishedSql("e")}
      AND NOT EXISTS (SELECT 1 FROM hub_rooms current WHERE current.asker=fresh.subject AND current.exposure_id=e.id AND current.grant_id=fresh.id)
      AND r.state IN ('active','closed') AND (old.state='revoked' OR old.expires_at<=?)
    ORDER BY r.created_at DESC,r.id DESC LIMIT 1`).get(grantId, now, now, now) as { id: string } | undefined;
  if (row) bindReopenedRoom(db, row.id, grantId, now);
}

/** Only from open(), after grantApplies verifies the requesting person's current group or team membership. */
export function reopenMembershipRoom(db: Database.Database, asker: string, exposure: string, owner: string, grantId: string, now: number): void {
  const latest = db.prepare(`SELECT id,state FROM hub_rooms
    WHERE asker=? AND exposure_id=? AND owner_at_creation=? AND grant_id IS NOT NULL
    ORDER BY created_at DESC,id DESC LIMIT 1`).get(asker, exposure, owner) as { id: string; state: string } | undefined;
  if (latest?.state !== "closed") return;
  const existing = db.prepare(`SELECT 1 FROM hub_rooms WHERE asker=? AND exposure_id=?
    AND (state='active' OR grant_id=?)`).get(asker, exposure, grantId);
  if (!existing) bindReopenedRoom(db, latest.id, grantId, now);
}

function bindReopenedRoom(db: Database.Database, roomId: string, grantId: string, now: number): void {
  // Pending uploads were admitted under the earlier grant. Bound files remain part of chat history.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_attachments'").get()) {
    db.prepare("UPDATE hub_attachments SET expires_at=0 WHERE room_id=? AND state='pending' AND direction='question'").run(roomId);
  }
  db.prepare("INSERT INTO hub_direct_reopens(id,room_id,sequence,at) VALUES(?,?,?,?)")
    .run(randomUUID(), roomId, nextDirectSequence(db, roomId), now);
  db.prepare("UPDATE hub_rooms SET grant_id=?,state='active' WHERE id=?").run(grantId, roomId);
}
