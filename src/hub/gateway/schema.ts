import type Database from "better-sqlite3";

export const GATEWAY_MIGRATION = Object.freeze({
  component: "external-agent-v1", version: 1,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE hub_mcp_authorizations ADD COLUMN resource TEXT;
      ALTER TABLE hub_mcp_authorizations ADD COLUMN manifest TEXT;
      CREATE TABLE hub_gateway_settings (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
      );
      INSERT INTO hub_gateway_settings VALUES(1,0);
      CREATE TABLE hub_gateway_rotations (
        token_hash TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES hub_mcp_apps(id) ON DELETE CASCADE
      );
      CREATE INDEX hub_gateway_rotation_family ON hub_gateway_rotations(app_id);
      CREATE TABLE hub_external_agents (
        id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES hub_mcp_apps(id) ON DELETE CASCADE,
        owner TEXT NOT NULL REFERENCES hub_people(person), local_ref TEXT NOT NULL,
        name TEXT NOT NULL, tool TEXT NOT NULL, intro TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), UNIQUE(app_id,local_ref)
      );
      CREATE INDEX hub_external_owner ON hub_external_agents(owner);
      CREATE TABLE hub_external_rooms (
        room_id TEXT NOT NULL REFERENCES hub_group_rooms(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES hub_external_agents(id) ON DELETE CASCADE,
        owner_member TEXT NOT NULL REFERENCES hub_room_members(id) ON DELETE CASCADE,
        PRIMARY KEY(room_id, agent_id)
      );
      CREATE TABLE hub_gateway_questions (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES hub_external_agents(id),
        parent TEXT NOT NULL REFERENCES hub_room_posts(id) ON DELETE CASCADE,
        room_id TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
        sequence INTEGER NOT NULL DEFAULT 0, UNIQUE(parent,agent_id)
      );
      CREATE INDEX hub_gateway_queue ON hub_gateway_questions(agent_id,state,sequence);
      CREATE TRIGGER hub_gateway_removed AFTER DELETE ON hub_external_rooms BEGIN
        UPDATE hub_gateway_questions SET state='cancelled'
        WHERE room_id=OLD.room_id AND agent_id=OLD.agent_id AND state NOT IN ('answered','failed','withdrawn');
      END;
      CREATE TRIGGER hub_gateway_left AFTER DELETE ON hub_room_members WHEN OLD.kind='person' BEGIN
        UPDATE hub_gateway_questions SET state='cancelled' WHERE parent IN
          (SELECT id FROM hub_room_posts WHERE room_id=OLD.room_id AND author_id=OLD.id)
          AND state NOT IN ('answered','failed','withdrawn');
      END;
      CREATE TRIGGER hub_external_app_ended AFTER UPDATE OF state ON hub_mcp_apps WHEN NEW.state='ended'
      BEGIN
        DELETE FROM hub_gateway_rotations WHERE app_id=NEW.id;
        DELETE FROM hub_external_rooms WHERE agent_id IN (SELECT id FROM hub_external_agents WHERE app_id=NEW.id);
        UPDATE hub_external_agents SET enabled=0 WHERE app_id=NEW.id;
      END;
    `);
  }
});

// M-4795: an owner's answer rules for an external agent (#5496). Owner-only plain text; the version counts every save
// and clear (0 = never set). Only the owner's settings read and the Gateway's room.ask carry them.
export const GATEWAY_RULES_MIGRATION = Object.freeze({
  component: "external-agent-rules", version: 1,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE hub_external_agents ADD COLUMN answer_rules TEXT;
      ALTER TABLE hub_external_agents ADD COLUMN answer_rules_version INTEGER NOT NULL DEFAULT 0;`);
  }
});
export const ANSWER_RULES_LIMIT = 2000;

export function gatewayEnabled(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM hub_gateway_settings WHERE singleton=1 AND enabled=1").get();
}
