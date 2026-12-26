/** #5914: preview share links in the database, and what ends or marks one the moment it happens (preview-shares.ts). */
import type Database from "better-sqlite3";

export const HUB_PREVIEW_SHARES_MIGRATION = Object.freeze({ component: "preview-share-links", version: 1, up(db: Database.Database) {
  const mark = (table: string, column: string, links: string) => `CREATE TRIGGER hub_preview_share_${table}_${column} AFTER UPDATE OF ${column} ON ${table}
    WHEN NEW.${column} IS NOT OLD.${column} BEGIN UPDATE hub_preview_shares SET recheck=1 WHERE ${links}; END;`;
  db.exec(`ALTER TABLE hub_preview_share_settings ADD COLUMN max_minutes INTEGER NOT NULL DEFAULT 43200 CHECK(max_minutes IN (15,60,480,1440,4320,10080,43200));
    CREATE TABLE hub_preview_shares (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('direct','group')),
      room TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, exposure TEXT NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, bytes INTEGER NOT NULL, recheck INTEGER NOT NULL DEFAULT 0,
      info_nonce BLOB NOT NULL, info BLOB NOT NULL
    ) STRICT;
    CREATE INDEX hub_preview_shares_room ON hub_preview_shares(room);
    CREATE TABLE hub_preview_share_pages (share TEXT PRIMARY KEY, nonce BLOB NOT NULL, body BLOB NOT NULL) STRICT;
    CREATE TRIGGER hub_preview_share_ended AFTER DELETE ON hub_preview_shares BEGIN DELETE FROM hub_preview_share_pages WHERE share=OLD.id; END;
    CREATE TRIGGER hub_preview_share_answer AFTER UPDATE OF deleted_at, answer_deleted_at, deleted_answer ON hub_messages
      WHEN NEW.deleted_at IS NOT NULL OR NEW.answer_deleted_at IS NOT NULL OR NEW.deleted_answer=1
      BEGIN DELETE FROM hub_preview_shares WHERE kind='direct' AND room=NEW.room_id AND answer=NEW.id; END;
    CREATE TRIGGER hub_preview_share_post AFTER UPDATE OF deleted_at ON hub_room_posts WHEN NEW.deleted_at IS NOT NULL
      BEGIN DELETE FROM hub_preview_shares WHERE kind='group' AND room=NEW.room_id AND (answer=NEW.id OR question=NEW.id); END;
    CREATE TRIGGER hub_preview_share_person AFTER UPDATE OF status ON hub_people WHEN NEW.status='disabled'
      BEGIN DELETE FROM hub_preview_shares WHERE owner=NEW.person; END;
    CREATE TRIGGER hub_preview_share_left AFTER DELETE ON hub_room_members WHEN OLD.kind='person'
      BEGIN DELETE FROM hub_preview_shares WHERE kind='group' AND room=OLD.room_id AND owner=OLD.subject; END;
    ${mark("hub_rooms", "state", "kind='direct' AND room=NEW.id")}
    ${mark("hub_group_rooms", "archived", "kind='group' AND room=NEW.id")}
    ${mark("hub_room_members", "joined_sequence", "kind='group' AND room=NEW.room_id AND owner=NEW.subject")}
    ${mark("hub_exposures", "state", "exposure=NEW.id")}
    ${["state", "permissions", "expires_at"].map(column => mark("hub_grants", column, "kind='direct' AND exposure=NEW.exposure_id")).join("\n")}`);
} });
