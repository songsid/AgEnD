/** Historical migration only. Keep the schema ledger and existing rows intact on upgrade. */
import type Database from "better-sqlite3";

export const HUB_MEMBER_SHARING_MIGRATION = Object.freeze({ component:"s3c-hub-sharing",version:1,up(db:Database.Database) {
  db.exec(`CREATE TABLE hub_member_sharing_requests(id TEXT PRIMARY KEY,binding TEXT NOT NULL,notice_key TEXT UNIQUE NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE INDEX hub_member_sharing_binding ON hub_member_sharing_requests(binding);`);
} });
