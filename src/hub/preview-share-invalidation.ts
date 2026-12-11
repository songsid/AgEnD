import type Database from "better-sqlite3";
import type { HubPreviewShares } from "./preview-shares.js";

export type HubPreviewSourceKeys = Readonly<{
  person: string;
  session: string;
  room: string;
  posts: readonly string[];
  exposure: string;
  grant?: string;
  content: readonly string[];
  attachment?: string;
}>;

type Scope = Exclude<keyof HubPreviewSourceKeys, "posts"> | "post" | "all";
type Rule = readonly [table: string, scope: Scope, key: string | null, changes: readonly string[], insert?: true];

const rules: readonly Rule[] = [
  ["hub_people", "person", "person", ["person", "status", "object_id", "realm"]],
  ["hub_sessions", "session", "id", ["id", "person", "token_hash", "state", "expires_at", "directory_epoch"]],
  ["hub_directory_epoch", "all", null, ["epoch"]],
  ["hub_session_limits", "all", null, ["absolute_minutes", "idle_minutes"]],
  ["hub_rooms", "room", "id", ["id", "asker", "exposure_id", "grant_id", "state"]],
  ["hub_group_rooms", "room", "id", ["id", "archived", "history_for_new"]],
  ["hub_room_members", "room", "room_id", ["room_id", "kind", "subject", "joined_sequence"]],
  ["hub_messages", "post", "id", ["id", "room_id", "question_ref", "content_digest", "answer_ref", "answer_digest", "deleted_at", "answer_deleted_at", "deleted_answer"]],
  ["hub_room_posts", "post", "id", ["id", "room_id", "author_kind", "author_subject", "author_id", "content_ref", "digest", "answer_to", "reply_to", "deleted_at", "stage"]],
  ["hub_room_post_lineage", "post", "post_id", ["root_id", "depth", "audience_sequence", "return_post_id"], true],
  ["hub_grants", "grant", "id", ["id", "revision", "subject", "permissions", "state", "starts_at", "expires_at"]],
  ["hub_exposures", "exposure", "id", ["id", "owner", "state", "policy_digest", "frozen_through", "sharing_paused", "sharing_epoch"]],
  ["hub_people_groups_generation", "person", "person", ["person", "generation"], true],
  ["hub_people_groups", "person", "person", ["person", "facts"]],
  ["hub_audit_content", "content", "ref", ["ref", "ciphertext"]],
  ["hub_attachments", "attachment", "id", ["id", "sha256", "direction", "state", "room_id", "message_id"]],
  ["hub_team_members", "person", "person", ["person", "team_id"]],
  ["hub_teams", "all", null, ["deleted", "department_realm", "department_guid"]],
];

/** Invalidate on the owner connection before SQLite returns control. No database access from the SQL callback. */
export function installPreviewShareInvalidation(db: Database.Database, shares: HubPreviewShares): () => boolean {
  const dataVersion = db.prepare("PRAGMA data_version").pluck();
  const version = dataVersion.get();
  const name = "agend_invalidate_preview_share";

  db.pragma("recursive_triggers = ON");
  db.function(name, (scope: Scope, key: string | null) => shares.invalidate(scope, key));
  db.transaction(() => {
    for (const [table, scope, key, changes, insert] of rules) {
      if ((table === "hub_team_members" || table === "hub_teams") &&
          !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
      const cols = new Set((db.pragma(`table_info(${table})`) as { name: string }[]).map(col => col.name));
      if (changes.some(col => !cols.has(col)) || key && !cols.has(key)) throw Error("Invalid preview share authority schema");
      const emit = (row: "OLD" | "NEW") => `SELECT ${name}('${scope}', ${key ? `${row}.${key}` : "NULL"});`;
      const trigger = (kind: string, predicate: string, body: string) => db.exec(
        `CREATE TEMP TRIGGER preview_share_${table}_${kind} AFTER ${kind} ON main.${table} ${predicate} BEGIN ${body} END`,
      );
      trigger("DELETE", "", emit("OLD"));
      trigger("UPDATE", `WHEN ${changes.map(col => `NEW.${col} IS NOT OLD.${col}`).join(" OR ")}`,
        emit("OLD") + (key ? `SELECT ${name}('${scope}', NEW.${key}) WHERE NEW.${key} IS NOT OLD.${key};` : ""));
      if (insert) trigger("INSERT", "", emit("NEW"));
    }
  })();
  let valid = true;
  return () => {
    if (valid) {
      try { valid = dataVersion.get() === version; } catch { valid = false; }
      if (!valid) shares.endAll();
    }
    return valid;
  };
}
