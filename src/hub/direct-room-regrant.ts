import type Database from "better-sqlite3";

/** Called inside the transaction creating or opening the owner's current person grant. Messages keep their original grants. */
export function reopenDirectRoom(db: Database.Database, grantId: string, now: number): void {
  const row = db.prepare(`SELECT r.id FROM hub_grants fresh
    JOIN hub_exposures e ON e.id=fresh.exposure_id AND e.owner=fresh.owner AND e.revision=fresh.exposure_revision
    JOIN hub_rooms r ON r.exposure_id=e.id AND r.owner_at_creation=e.owner AND r.asker=fresh.subject
    JOIN hub_grants old ON old.id=r.grant_id
    WHERE fresh.id=? AND fresh.subject_kind='person' AND fresh.state='active' AND fresh.starts_at<=? AND fresh.expires_at>?
      AND e.state='published' AND e.frozen_through<e.revision AND e.sharing_paused=0
      AND NOT EXISTS (SELECT 1 FROM hub_rooms current WHERE current.asker=fresh.subject AND current.exposure_id=e.id AND current.grant_id=fresh.id)
      AND r.state IN ('active','closed') AND (old.state='revoked' OR old.expires_at<=?)
    ORDER BY r.created_at DESC,r.id DESC LIMIT 1`).get(grantId, now, now, now) as { id: string } | undefined;
  if (!row) return;
  // Pending uploads were admitted under the earlier grant. Bound files remain part of chat history.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_attachments'").get()) {
    db.prepare("UPDATE hub_attachments SET expires_at=0 WHERE room_id=? AND state='pending' AND direction='question'").run(row.id);
  }
  db.prepare("UPDATE hub_rooms SET grant_id=?,state='active' WHERE id=?").run(grantId, row.id);
}
