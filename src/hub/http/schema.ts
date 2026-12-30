import { HUB_QUESTION_ENTRY_MIGRATION } from "../question-source.js";
import { HUB_PREVIEW_SHARES_MIGRATION } from "../preview-share-schema.js";
import { GATEWAY_MIGRATION, GATEWAY_RULES_MIGRATION } from "../gateway/schema.js";
import { ACCESS_REQUESTS_MIGRATION } from "../access-requests.js";
import { HUB_SECRET_EVENTS_MIGRATION } from "../rooms/secret-events.js";
import { HUB_EMAIL_ACTIVITY_MIGRATION } from "../email/schema.js";
import { HUB_SESSION_ORIGIN_MIGRATION } from "../web-aliases.js";
import { HUB_DEVICES_MIGRATION } from "../device-gate/devices.js";
import {HUB_ROOM_HISTORY_MIGRATION} from "../rooms/history.js";
import { HUB_ROOM_AGENT_DISCOVERY_MIGRATION } from "../room-agent-discovery-model.js";
import { HUB_LAPSE_EVIDENCE_MIGRATION } from "../lapse-carry.js";
import { HUB_ROOM_RESPONSE_MIGRATION, HUB_ROOM_UNANSWERED_MIGRATION } from "../rooms/unanswered.js";
import {HUB_ROOM_PURPOSE_MIGRATION} from "../rooms/purpose.js";
import { HUB_ROOM_OFFICE_MIGRATION, HUB_ROOM_OFFICE_STYLE_MIGRATION } from "../rooms/office.js";
import { HUB_SESSION_LIMITS_MIGRATION } from "../session-limits.js";
import { HUB_ROOM_AGENT_REQUESTS_MIGRATION } from "../room-agent-requests.js";
import { HUB_AGENT_INTRO_TOOL_MIGRATION } from "../agent-intro-tool.js";
import { HUB_AGENT_INTROS_MIGRATION } from "../agent-intro.js";
import { HUB_AGENT_CHARACTERS_MIGRATION, HUB_AGENT_PICTURES_MIGRATION } from "../agent-pictures.js";
import { HUB_SHARING_WITHDRAWAL_MIGRATION } from "../sharing-withdrawal.js";
import { HUB_SHARING_REQUESTS_MIGRATION } from "../sharing-requests.js";
import { HUB_SHARING_RETENTION_MIGRATION } from "../sharing-retention.js";
import { HUB_AGENT_CATALOG_MIGRATION } from "../agent-catalog.js";
import { HUB_PERSONAL_AGENTS_MIGRATION, HUB_PERSONAL_ANSWER_ONLY_MIGRATION } from "../personal/schema.js";
import {HUB_ROOM_BRIEF_MIGRATION} from "../rooms/brief.js";
import { HUB_ROOM_CONTEXT_MIGRATION } from "../rooms/context-cursor.js";
import { HUB_MCP_AUTH_MIGRATION, HUB_MCP_CLIENT_USAGE_MIGRATION } from "../mcp/auth-schema.js";
import { HUB_MCP_DOOR_MIGRATION, HUB_MCP_FILE_LINKS_MIGRATION, HUB_MCP_UPLOAD_LINKS_MIGRATION } from "../mcp/door-schema.js";
/**
 * AgEnD Hub P1, slice 3: S3's own tables in the Hub server DB (`hub/hub.sqlite`), as S5 `HubMigration`s (component
 * "s3-http"). Nothing migrates on import; S5 runs `up` inside its immediate migration transaction.
 *
 * No question or answer text lives here: rooms keep S5 content refs (encrypted under content.key). Session and CSRF
 * secrets are kept only as SHA-256 digests.
 */
import type Database from "better-sqlite3";
import { HUB_DIRECT_POSTS_MIGRATION } from "../direct-posts.js";
import { HUB_DIRECT_PINS_MIGRATION } from "../direct-pins.js";
import { HUB_ADMIN_DASHBOARD_MIGRATION } from "../admin-dashboard.js";
import { HUB_PERSON_PREFS_MIGRATION } from "../person-prefs.js";
import { HUB_BUTTONS_MIGRATION } from "../buttons.js";
import { HUB_SESSION_AUTHENTICATION_MIGRATION } from "../session-directory-transition.js";
import { HUB_SESSION_EPOCH_MIGRATION } from "../session-epoch.js";
import { HUB_ROOMS_MIGRATION, HUB_ROOM_AGENTS_MIGRATION, HUB_ROOM_RETRY_MIGRATION, HUB_ROOM_CREATORS_MIGRATION, HUB_ROOM_ASSISTANT_MIGRATION, HUB_ROOM_DIRECTORY_MIGRATION, HUB_ROOM_AGENT_POSTS_MIGRATION, HUB_ROOM_REACTIONS_MIGRATION, HUB_ROOM_BUTTONS_MIGRATION, HUB_ROOM_PINS_MIGRATION, HUB_ROOM_MEMBER_AGENTS_MIGRATION } from "../rooms/schema.js";

import { HUB_FLEET_UPDATES_MIGRATION } from "../fleet-updates.js";
import { HUB_RECOMMENDATIONS_MIGRATION } from "../recommendations.js";
import { HUB_FLEET_VERSIONS_MIGRATION } from "../fleet-versions.js";
import { HUB_TEST_QUESTIONS_MIGRATION } from "../test-questions.js";
export interface HubHttpMigration { readonly component: string; readonly version: number; up(db: Database.Database): void }

const V1 = `
CREATE TABLE hub_people (
  person TEXT PRIMARY KEY,                       -- personKeyString(key)
  realm TEXT NOT NULL, object_id TEXT NOT NULL,
  display_name TEXT NOT NULL, login_label TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','disabled','unknown')),
  last_checked_at INTEGER NOT NULL
);
CREATE INDEX hub_people_login ON hub_people(login_label);
CREATE TABLE hub_sessions (
  token_hash TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  person TEXT NOT NULL REFERENCES hub_people(person),
  created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active','ended'))
);
CREATE INDEX hub_sessions_person ON hub_sessions(person, state);
CREATE TABLE hub_catalog_cursor (
  fleet_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, digest TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE TABLE hub_exposures (
  id TEXT PRIMARY KEY, fleet_id TEXT NOT NULL, owner TEXT NOT NULL,
  display_name TEXT NOT NULL, revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('published','withdrawn','frozen')),
  data_view_id TEXT NOT NULL, allowed_tools TEXT NOT NULL, policy_digest TEXT NOT NULL,
  frozen_through INTEGER NOT NULL DEFAULT -1,     -- a Hub-side freeze holds every revision up to this one
  updated_at INTEGER NOT NULL
);
CREATE INDEX hub_exposures_owner ON hub_exposures(owner);
CREATE INDEX hub_exposures_fleet ON hub_exposures(fleet_id);
CREATE TABLE hub_grants (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL, owner TEXT NOT NULL,
  exposure_id TEXT NOT NULL REFERENCES hub_exposures(id), exposure_revision INTEGER NOT NULL,
  approved_by TEXT NOT NULL, approved_at INTEGER NOT NULL, subject TEXT NOT NULL,
  permissions TEXT NOT NULL, starts_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active','revoked'))
);
CREATE INDEX hub_grants_subject ON hub_grants(subject, state);
CREATE INDEX hub_grants_exposure ON hub_grants(exposure_id, state);
CREATE TABLE hub_rooms (
  id TEXT PRIMARY KEY, asker TEXT NOT NULL, exposure_id TEXT NOT NULL, owner_at_creation TEXT NOT NULL,
  grant_id TEXT NOT NULL REFERENCES hub_grants(id),
  state TEXT NOT NULL CHECK (state IN ('active','held','closed')), created_at INTEGER NOT NULL,
  UNIQUE (asker, exposure_id, grant_id)
);
CREATE TABLE hub_messages (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES hub_rooms(id),
  idempotency_key TEXT NOT NULL, sequence INTEGER NOT NULL,
  fleet_id TEXT NOT NULL, exposure_id TEXT NOT NULL, exposure_revision INTEGER NOT NULL,
  grant_id TEXT NOT NULL, grant_revision INTEGER NOT NULL, asker TEXT NOT NULL, owner TEXT NOT NULL,
  content_digest TEXT NOT NULL, question_ref TEXT NOT NULL,
  stage TEXT NOT NULL, member_sequence INTEGER NOT NULL DEFAULT 0, reason_code TEXT, stage_at INTEGER NOT NULL,
  sent_epoch INTEGER NOT NULL DEFAULT 0,
  answer_id TEXT, answer_digest TEXT, answer_ref TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  UNIQUE (room_id, idempotency_key), UNIQUE (room_id, sequence)
);
CREATE INDEX hub_messages_fleet ON hub_messages(fleet_id, stage);
CREATE TABLE hub_receipts (
  fleet_id TEXT NOT NULL, sequence INTEGER NOT NULL, message_id TEXT NOT NULL, content_digest TEXT NOT NULL,
  stage TEXT NOT NULL, at INTEGER NOT NULL, member_delivery_id TEXT, reason_code TEXT,
  PRIMARY KEY (fleet_id, sequence)
);
CREATE TABLE hub_leases (
  decision_id TEXT PRIMARY KEY, fleet_id TEXT NOT NULL, link_epoch INTEGER NOT NULL,
  message_id TEXT NOT NULL, operation_id TEXT NOT NULL, phase TEXT NOT NULL, operation_digest TEXT NOT NULL,
  exposure_revision INTEGER NOT NULL, revocation_version INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX hub_leases_message ON hub_leases(message_id);
`;

export const HUB_HTTP_MIGRATIONS: readonly HubHttpMigration[] = Object.freeze([
  // Group rooms are independent of the retained direct-chat delivery tables.
  Object.freeze({ component: "s3-http" as const, version: 1, up: (db: Database.Database) => { db.exec(V1); } }),
  Object.freeze({ component: "s3-quota" as const, version: 1, up: (db: Database.Database) => {
    db.exec("CREATE TABLE hub_quota_preferences(exposure_id TEXT PRIMARY KEY REFERENCES hub_exposures(id), visible INTEGER NOT NULL CHECK(visible IN (0,1)))");
  } }),
  HUB_BUTTONS_MIGRATION,
  HUB_SESSION_EPOCH_MIGRATION,
  HUB_SESSION_AUTHENTICATION_MIGRATION,
  Object.freeze({ component: "s3-grant-subjects", version: 1, up(db: Database.Database) {
    const columns = new Set((db.prepare("PRAGMA table_info(hub_grants)").all() as { name: string }[]).map(c => c.name));
    if (!columns.has("subject_kind")) db.exec("ALTER TABLE hub_grants ADD COLUMN subject_kind TEXT NOT NULL DEFAULT 'person' CHECK(subject_kind IN ('person','group'))");
    if (!columns.has("subject_label")) db.exec("ALTER TABLE hub_grants ADD COLUMN subject_label TEXT NOT NULL DEFAULT ''");
  } }),
  Object.freeze({ component: "s3-sharing-pause", version: 1, up(db: Database.Database) {
    db.exec("ALTER TABLE hub_exposures ADD COLUMN sharing_paused INTEGER NOT NULL DEFAULT 0 CHECK(sharing_paused IN (0,1))");
    db.exec("ALTER TABLE hub_exposures ADD COLUMN sharing_epoch INTEGER NOT NULL DEFAULT 0 CHECK(sharing_epoch>=0)");
  } }),
  HUB_ROOMS_MIGRATION,
  HUB_ROOM_MEMBER_AGENTS_MIGRATION,
  HUB_ROOM_HISTORY_MIGRATION,
  HUB_ROOM_PURPOSE_MIGRATION,
  HUB_SECRET_EVENTS_MIGRATION,
  HUB_ROOM_AGENTS_MIGRATION,
  HUB_SHARING_WITHDRAWAL_MIGRATION,
  HUB_ROOM_RETRY_MIGRATION,
  HUB_ROOM_CREATORS_MIGRATION,
  HUB_ROOM_ASSISTANT_MIGRATION,
  HUB_ROOM_DIRECTORY_MIGRATION,
  HUB_PERSON_PREFS_MIGRATION,
  HUB_ROOM_AGENT_POSTS_MIGRATION,
  HUB_ROOM_REACTIONS_MIGRATION,
  HUB_ROOM_BUTTONS_MIGRATION,
  HUB_FLEET_VERSIONS_MIGRATION,
  HUB_AGENT_CATALOG_MIGRATION,
  HUB_SHARING_REQUESTS_MIGRATION, HUB_SHARING_RETENTION_MIGRATION,
  HUB_RECOMMENDATIONS_MIGRATION, HUB_FLEET_UPDATES_MIGRATION,
  HUB_ADMIN_DASHBOARD_MIGRATION,
  HUB_ROOM_CONTEXT_MIGRATION,
  HUB_ROOM_BRIEF_MIGRATION,
  HUB_MCP_AUTH_MIGRATION, HUB_MCP_DOOR_MIGRATION,
  HUB_PERSONAL_AGENTS_MIGRATION,
  HUB_PERSONAL_ANSWER_ONLY_MIGRATION,
  HUB_AGENT_INTROS_MIGRATION,
  HUB_AGENT_INTRO_TOOL_MIGRATION,
  HUB_ROOM_PINS_MIGRATION,
  HUB_ROOM_AGENT_REQUESTS_MIGRATION,
  HUB_ROOM_AGENT_DISCOVERY_MIGRATION,
  HUB_ROOM_OFFICE_MIGRATION,
  HUB_LAPSE_EVIDENCE_MIGRATION,
  HUB_ROOM_OFFICE_STYLE_MIGRATION,
  HUB_SESSION_LIMITS_MIGRATION,
  HUB_AGENT_PICTURES_MIGRATION,
  HUB_DIRECT_POSTS_MIGRATION,
  Object.freeze({ component: "s3-direct-reopens", version: 1, up(db: Database.Database) {
    db.exec(`CREATE TABLE hub_direct_reopens(id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES hub_rooms(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL, at INTEGER NOT NULL, UNIQUE(room_id,sequence))`);
  } }),
  HUB_AGENT_CHARACTERS_MIGRATION,
  Object.freeze({ component: "s3-hidden-direct-chats", version: 1, up(db: Database.Database) {
    db.exec(`CREATE TABLE hub_hidden_direct_chats (
      room_id TEXT PRIMARY KEY REFERENCES hub_rooms(id) ON DELETE CASCADE, grant_id TEXT NOT NULL);
      CREATE TRIGGER hub_show_chat_on_question AFTER INSERT ON hub_messages BEGIN
        DELETE FROM hub_hidden_direct_chats WHERE room_id=NEW.room_id; END;
      CREATE TRIGGER hub_show_chat_on_answer AFTER UPDATE OF answer_ref ON hub_messages
        WHEN NEW.answer_ref IS NOT NULL AND OLD.answer_ref IS NOT NEW.answer_ref BEGIN
        DELETE FROM hub_hidden_direct_chats WHERE room_id=NEW.room_id; END;
      CREATE TRIGGER hub_show_chat_on_post AFTER INSERT ON hub_direct_posts BEGIN
        DELETE FROM hub_hidden_direct_chats WHERE room_id=NEW.room_id; END;
      CREATE TABLE hub_hidden_assistant_chats(room_id TEXT PRIMARY KEY REFERENCES hub_group_rooms(id) ON DELETE CASCADE);
      CREATE TRIGGER hub_show_assistant_chat_on_post AFTER INSERT ON hub_room_posts
        WHEN NEW.author_kind='person' OR (NEW.author_kind='assistant' AND NEW.stage='answered') BEGIN
        DELETE FROM hub_hidden_assistant_chats WHERE room_id=NEW.room_id; END;
      CREATE TRIGGER hub_show_assistant_chat_on_answer AFTER UPDATE OF stage ON hub_room_posts
        WHEN NEW.author_kind='assistant' AND NEW.stage='answered' AND OLD.stage IS NOT NEW.stage BEGIN
        DELETE FROM hub_hidden_assistant_chats WHERE room_id=NEW.room_id; END;`);
  } }),
  Object.freeze({ component: "s3-owner-direct", version: 1, up(db: Database.Database) {
    db.exec(`ALTER TABLE hub_rooms ALTER COLUMN grant_id DROP NOT NULL;
      CREATE UNIQUE INDEX hub_owner_direct_active ON hub_rooms(asker,exposure_id)
        WHERE grant_id IS NULL AND state='active';
      CREATE VIEW hub_direct_room_access AS SELECT id,asker,exposure_id,owner_at_creation,
        COALESCE(grant_id,id) AS grant_id,state,created_at FROM hub_rooms;`);
  } }),
  Object.freeze({ component: "s3-room-creation-everyone", version: 1, up(db: Database.Database) {
    db.exec("CREATE TABLE hub_room_creation_everyone(enabled INTEGER PRIMARY KEY CHECK(enabled=1))");
  } }),
  Object.freeze({ component: "s3-nested-grants", version: 1, up(db: Database.Database) {
    db.exec("ALTER TABLE hub_grants ADD COLUMN include_nested INTEGER NOT NULL DEFAULT 0 CHECK(include_nested IN (0,1))");
  } }),
  HUB_EMAIL_ACTIVITY_MIGRATION,
  // M-4150 B: a person's AD group facts, kept per (person, the nested-group ids a check asks about), as their eligibility
  // is kept on hub_people (HubCore.keptGroups). Only a complete answer for an active person; refreshed every 12 hours
  // while used in the last 7 days, dropped after 7 days unused, on 'disabled'/'unknown', and on a directory-settings save.
  // Fable R1 (#4805): hub_people_groups_generation counts the drops of a person's rows; a read stores its answer only
  // if no drop happened since it started, so an older in-flight read cannot bring back what a drop removed. (Its own
  // table: hub_people's columns are classified by the room-stream authority, and group facts are no stream input.)
  Object.freeze({ component: "s3-people-groups", version: 1, up(db: Database.Database) {
    db.exec(`CREATE TABLE hub_people_groups (
      person TEXT NOT NULL, nested TEXT NOT NULL, facts TEXT NOT NULL,
      observed_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL,
      PRIMARY KEY (person, nested));
      CREATE INDEX hub_people_groups_due ON hub_people_groups(observed_at);
      CREATE TABLE hub_people_groups_generation (person TEXT PRIMARY KEY, generation INTEGER NOT NULL);`);
  } }),
  // M-4183 S-317 (G10): a Fleet's owner-manage write and its result, recorded with the effect, so a retry of the same
  // operation id from the same Fleet, credential generation and owner gets the first answer. Kept 24 hours.
  Object.freeze({ component: "s3-owner-operations", version: 1, up(db: Database.Database) {
    db.exec(`CREATE TABLE hub_owner_operations (
      fleet_id TEXT NOT NULL, operation_id TEXT NOT NULL, generation INTEGER NOT NULL, owner TEXT NOT NULL,
      op TEXT NOT NULL, digest TEXT NOT NULL, exposure_id TEXT, groups INTEGER NOT NULL DEFAULT 0, result TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (fleet_id, operation_id));
      CREATE INDEX hub_owner_operations_at ON hub_owner_operations(at);`);
  } }),
  Object.freeze({ component: "s3-message-deletion", version: 1, up(db: Database.Database) {
    db.exec("ALTER TABLE hub_room_posts ADD COLUMN deleted_at INTEGER; ALTER TABLE hub_messages ADD COLUMN deleted_at INTEGER; ALTER TABLE hub_messages ADD COLUMN deleted_answer INTEGER NOT NULL DEFAULT 0; ALTER TABLE hub_room_deliveries ADD COLUMN payload_redacted INTEGER NOT NULL DEFAULT 0;");
  } }),
  Object.freeze({ component: "s3-message-moderation", version: 1, up(db: Database.Database) {
    db.exec(`ALTER TABLE hub_room_posts ADD COLUMN deleted_by TEXT CHECK(deleted_by IN ('author','manager','owner','with-question'));
      ALTER TABLE hub_messages ADD COLUMN answer_deleted_at INTEGER;
      ALTER TABLE hub_direct_posts ADD COLUMN deleted_at INTEGER;
      CREATE INDEX hub_answer_delete_owner ON hub_messages(owner) WHERE answer_ref IS NOT NULL AND answer_deleted_at IS NULL AND deleted_answer=0;
      CREATE INDEX hub_answer_delete_exposure ON hub_messages(exposure_id) WHERE answer_ref IS NOT NULL AND answer_deleted_at IS NULL AND deleted_answer=0;
      CREATE INDEX hub_direct_post_delete_owner ON hub_direct_posts(owner) WHERE deleted_at IS NULL;
      CREATE INDEX hub_direct_post_delete_exposure ON hub_direct_posts(exposure_id) WHERE deleted_at IS NULL;
      CREATE INDEX hub_room_post_delete_owner ON hub_room_posts(author_subject) WHERE author_kind='agent' AND deleted_at IS NULL;
      CREATE INDEX hub_room_post_delete_exposure ON hub_room_posts(author_id) WHERE author_kind='agent' AND deleted_at IS NULL;`);
  } }),
  HUB_MCP_FILE_LINKS_MIGRATION,
  HUB_MCP_UPLOAD_LINKS_MIGRATION,
  HUB_SESSION_ORIGIN_MIGRATION,   // M-4300
  Object.freeze({ component: "preview-share-settings", version: 1, up(db: Database.Database) {
    db.exec(`CREATE TABLE hub_preview_share_settings (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), everyone INTEGER NOT NULL CHECK(everyone IN (0,1)), subjects TEXT NOT NULL
    ); INSERT INTO hub_preview_share_settings VALUES(1,1,0,1,'[]');`);
  } }),
  HUB_DIRECT_PINS_MIGRATION,   // M-4395: one new table (hub_direct_room_pins), nothing else changes
  ACCESS_REQUESTS_MIGRATION,
  GATEWAY_MIGRATION,
  GATEWAY_RULES_MIGRATION,   // M-4795: two nullable/defaulted columns on hub_external_agents
  HUB_ROOM_UNANSWERED_MIGRATION,   // S-679: two new tables and an index, filled from the questions already ended
  HUB_ROOM_RESPONSE_MIGRATION,   // S-699: one new table, filled from the answers there are
  HUB_MCP_CLIENT_USAGE_MIGRATION,
  HUB_PREVIEW_SHARES_MIGRATION,   // #5914: preview links kept in the database, and the longest one may last
  HUB_TEST_QUESTIONS_MIGRATION,   // #5946: three new tables. Every agent shared before it is marked as such: no automatic test
  Object.freeze({ component: "s3-room-answered-together", version: 1, up(db: Database.Database) {
    db.exec(`ALTER TABLE hub_room_posts ADD COLUMN together_reply TEXT;
      CREATE INDEX hub_room_together_reply ON hub_room_posts(together_reply) WHERE together_reply IS NOT NULL;
      CREATE INDEX hub_room_waiting_asker ON hub_room_deliveries(room_id,agent_member,asker_member) WHERE state='sent';`);
  } }),
  HUB_DEVICES_MIGRATION,   // #6110: two new tables, nothing else changes
  Object.freeze({ component: "s3-room-waiting-cleanup", version: 1, up(db: Database.Database) {
    db.exec(`CREATE TABLE hub_room_waiting_cleanup (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      completed_at INTEGER NOT NULL,
      actor TEXT NOT NULL,
      closed_count INTEGER NOT NULL,
      room_count INTEGER NOT NULL
    );`);
  } }),
  HUB_QUESTION_ENTRY_MIGRATION,   // M-5945: one nullable column on hub_messages; older questions stay without a proven door
]);
