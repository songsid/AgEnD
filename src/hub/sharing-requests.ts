/** Historical migration only. Keep the schema ledger and existing rows intact on upgrade. */
import type Database from "better-sqlite3";

export const HUB_SHARING_REQUESTS_MIGRATION = Object.freeze({ component: "s3-sharing-requests", version: 1, up(db: Database.Database) {
  db.exec(`CREATE TABLE hub_sharing_requests(id TEXT PRIMARY KEY,fleet_id TEXT NOT NULL,owner TEXT NOT NULL,generation INTEGER NOT NULL,
    digest TEXT NOT NULL,body TEXT NOT NULL,before_rows TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
    state TEXT NOT NULL,result TEXT,undo_id TEXT,undo TEXT,restores TEXT NOT NULL DEFAULT '{}',last_sent_at INTEGER NOT NULL DEFAULT 0,sent_epoch INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX hub_sharing_request_fleet ON hub_sharing_requests(fleet_id,created_at);`);
} });
