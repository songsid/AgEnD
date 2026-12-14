import type Database from "better-sqlite3";
import type { SecretTarget } from "../secret-transfer.js";
import { uuid } from "../validation.js";

export const HUB_SECRET_EVENTS_MIGRATION = Object.freeze({
  component: "s3-room-secret-events", version: 1,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE hub_secret_operations (
        operation TEXT PRIMARY KEY, binding TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE hub_room_secret_events (
        post_id TEXT PRIMARY KEY REFERENCES hub_room_posts(id) ON DELETE CASCADE,
        operation TEXT NOT NULL UNIQUE, agent_name TEXT NOT NULL
      );
    `);
  },
});

// Never serialize a request or a value. A reconnect can change the link-local serial,
// but only the original identity, membership, exposure and conversation can verify.
function binding(t: SecretTarget): string {
  return JSON.stringify([t.issuer, t.realm, t.person, t.membership, t.fleet, t.agent, t.generation,
    t.source, t.conversation, t.exposure, t.ask ?? null, t.setting]);
}

export function bindSecretOperation(db: Database.Database, operation: string, t: SecretTarget, now: number): void {
  db.prepare("INSERT INTO hub_secret_operations(operation,binding,created_at) VALUES(?,?,?)")
    .run(uuid.parse(operation), binding(t), now);
}

/** Called inside the post transaction. A failed insert rolls this deletion back.
 * Consuming a binding never authorizes another transmission of the original paste. */
export function consumeSecretOperation(db: Database.Database, operation: string, t: SecretTarget): boolean {
  return db.prepare("DELETE FROM hub_secret_operations WHERE operation=? AND binding=?").run(operation, binding(t)).changes === 1;
}

export function secretEventName(input: string): string {
  return [...input.replace(/[^\p{L}\p{M}\p{N} .-]/gu, " ").replace(/ +/g, " ").trim()].slice(0, 48).join("");
}
