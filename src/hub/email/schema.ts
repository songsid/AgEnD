import type { HubHttpMigration } from "../http/schema.js";

const active = "(SELECT enabled FROM hub_email_settings WHERE id=1)=1";
const mentionRows = `
  INSERT OR IGNORE INTO hub_email_queue(person,kind,room_id,message_id,at)
    SELECT m.subject,'mention',NEW.room_id,NEW.id,NEW.created_at
    FROM json_each(NEW.mentions) j JOIN hub_room_members m
      ON m.room_id=NEW.room_id AND m.kind='person' AND (m.id=j.value OR m.subject=j.value)
    WHERE (NEW.author_kind='agent' OR m.subject<>NEW.author_subject) AND m.joined_sequence<=NEW.sequence
      AND COALESCE((SELECT enabled AND mention FROM hub_email_prefs WHERE person=m.subject),1);
`;

export const HUB_EMAIL_MIGRATION: HubHttpMigration = {
  component: "s3-email-notifications",
  version: 1,
  up(db) {
    // Queue only durable event identities. The SMTP worker projects their current audience and read state.
    db.exec(`
      CREATE TABLE hub_email_settings(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL,
        config TEXT NOT NULL, credential TEXT, skipped INTEGER NOT NULL DEFAULT 0,
        failure TEXT, failed_at INTEGER);
      INSERT INTO hub_email_settings(id,enabled,config) VALUES(1,0,'{}');
      CREATE TABLE hub_email_prefs(person TEXT PRIMARY KEY REFERENCES hub_people(person),
        enabled INTEGER NOT NULL DEFAULT 1, mention INTEGER NOT NULL DEFAULT 1, direct INTEGER NOT NULL DEFAULT 1,
        answer INTEGER NOT NULL DEFAULT 0, lang TEXT NOT NULL DEFAULT 'en',
        mention_rev INTEGER NOT NULL DEFAULT 0, direct_rev INTEGER NOT NULL DEFAULT 0, answer_rev INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE hub_email_queue(person TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('mention','direct','answer')),
        room_id TEXT NOT NULL,message_id TEXT NOT NULL,at INTEGER NOT NULL,
        PRIMARY KEY(person,kind,room_id,message_id));
      CREATE INDEX hub_email_queue_age ON hub_email_queue(at);
      CREATE TABLE hub_email_delivery(person TEXT PRIMARY KEY, next_at INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0);

      CREATE TRIGGER hub_email_room_mention_insert AFTER INSERT ON hub_room_posts
        WHEN NEW.author_kind IN ('person','agent') AND NEW.stage IS NULL AND ${active}
        BEGIN ${mentionRows} END;
      CREATE TRIGGER hub_email_room_mention_update AFTER UPDATE OF mentions ON hub_room_posts
        WHEN OLD.mentions IS NOT NEW.mentions AND NEW.author_kind IN ('person','agent') AND NEW.stage IS NULL AND ${active}
        BEGIN ${mentionRows} END;

      CREATE TRIGGER hub_email_room_answer AFTER UPDATE OF content_ref ON hub_room_posts
        WHEN NEW.stage='answered' AND OLD.content_ref IS NOT NEW.content_ref AND NEW.answer_to IS NOT NULL AND ${active}
        BEGIN
          INSERT OR IGNORE INTO hub_email_queue(person,kind,room_id,message_id,at)
            SELECT q.author_subject,'answer',NEW.room_id,NEW.id,NEW.created_at
            FROM hub_room_posts q JOIN hub_email_prefs p ON p.person=q.author_subject
            WHERE q.id=NEW.answer_to AND q.room_id=NEW.room_id AND q.author_kind='person' AND p.enabled AND p.answer;
        END;

      CREATE TRIGGER hub_email_direct_post AFTER INSERT ON hub_direct_posts WHEN ${active}
        BEGIN
          INSERT OR IGNORE INTO hub_email_queue(person,kind,room_id,message_id,at)
            SELECT r.asker,'direct',r.id,NEW.id,NEW.created_at
            FROM hub_rooms r WHERE r.id=NEW.room_id AND r.asker<>NEW.owner
              AND COALESCE((SELECT enabled AND direct FROM hub_email_prefs WHERE person=r.asker),1);
        END;
      CREATE TRIGGER hub_email_direct_answer AFTER UPDATE OF answer_ref ON hub_messages
        WHEN NEW.answer_ref IS NOT NULL AND OLD.answer_ref IS NOT NEW.answer_ref AND NEW.stage='answered' AND ${active}
        BEGIN
          INSERT OR IGNORE INTO hub_email_queue(person,kind,room_id,message_id,at)
            SELECT NEW.asker,'answer',NEW.room_id,NEW.id,NEW.stage_at
            FROM hub_email_prefs p WHERE p.person=NEW.asker AND p.enabled AND p.answer;
        END;

      CREATE TRIGGER hub_email_room_read AFTER UPDATE OF read_sequence ON hub_room_members
        WHEN NEW.kind='person' AND NEW.read_sequence>OLD.read_sequence
        BEGIN
          DELETE FROM hub_email_queue WHERE person=NEW.subject AND room_id=NEW.room_id
            AND message_id IN (SELECT id FROM hub_room_posts WHERE room_id=NEW.room_id AND sequence<=NEW.read_sequence);
        END;
      CREATE TRIGGER hub_email_direct_post_read AFTER INSERT ON hub_direct_post_reads
        BEGIN DELETE FROM hub_email_queue WHERE kind='direct' AND message_id=NEW.post_id; END;
      CREATE TRIGGER hub_email_direct_answer_read AFTER INSERT ON hub_direct_room_reads
        BEGIN DELETE FROM hub_email_queue WHERE kind='answer' AND message_id=NEW.message_id; END;
      CREATE TRIGGER hub_email_direct_answer_reread AFTER UPDATE OF answer_id ON hub_direct_room_reads
        BEGIN DELETE FROM hub_email_queue WHERE kind='answer' AND message_id=NEW.message_id; END;

      CREATE VIEW hub_email_unread AS
        SELECT q.*,p.author_name AS who,r.name AS place,NULL AS exposure_id,NULL AS grant_id
        FROM hub_email_queue q JOIN hub_room_posts p ON p.id=q.message_id AND p.room_id=q.room_id
          JOIN hub_group_rooms r ON r.id=q.room_id
          JOIN hub_room_members m ON m.room_id=r.id AND m.kind='person' AND m.subject=q.person
          LEFT JOIN hub_email_prefs f ON f.person=q.person
          LEFT JOIN hub_room_post_lineage l ON l.post_id=p.id
        WHERE NOT r.archived AND COALESCE(f.enabled,1)
          AND p.sequence>m.read_sequence AND COALESCE(l.audience_sequence,p.sequence)>=m.joined_sequence
          AND p.sequence>=m.joined_sequence
          AND (q.kind='mention' AND COALESCE(f.mention,1) AND p.stage IS NULL
            OR q.kind='answer' AND f.answer AND p.stage='answered'
              AND EXISTS (SELECT 1 FROM hub_room_posts parent WHERE parent.id=p.answer_to AND parent.sequence>=m.joined_sequence))
        UNION ALL
        SELECT q.*,e.display_name,e.display_name,r.exposure_id,r.grant_id
        FROM hub_email_queue q JOIN hub_direct_room_access r ON r.id=q.room_id AND r.asker=q.person
          JOIN hub_exposures e ON e.id=r.exposure_id
          LEFT JOIN hub_email_prefs f ON f.person=q.person
          LEFT JOIN hub_direct_posts d ON q.kind='direct' AND d.id=q.message_id AND d.room_id=r.id
          LEFT JOIN hub_messages a ON q.kind='answer' AND a.id=q.message_id AND a.room_id=r.id
        WHERE r.state='active' AND COALESCE(f.enabled,1)
          AND (d.id IS NOT NULL AND COALESCE(f.direct,1)
               AND NOT EXISTS (SELECT 1 FROM hub_direct_post_reads dr WHERE dr.post_id=d.id)
            OR a.answer_ref IS NOT NULL AND a.stage='answered' AND f.answer
               AND NOT EXISTS (SELECT 1 FROM hub_direct_room_reads ar WHERE ar.room_id=r.id AND ar.message_id=a.id AND ar.answer_id=a.answer_id));
    `);
  },
};

const roomMentionPost = (post: "NEW" | "p") =>
  `(${post}.stage IS NULL OR (${post}.author_kind='agent' AND ${post}.stage='answered'))`;

export const HUB_EMAIL_ANSWER_MENTIONS_MIGRATION: HubHttpMigration = {
  component: HUB_EMAIL_MIGRATION.component,
  version: 2,
  up(db) {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hub_email_settings'").get()) {
      HUB_EMAIL_MIGRATION.up(db);
    }
    // Keep pending events and preferences. Existing answers are not backfilled.
    db.exec(`
      DROP TRIGGER hub_email_room_mention_insert;
      DROP TRIGGER hub_email_room_mention_update;
      DROP VIEW hub_email_unread;

      CREATE TRIGGER hub_email_room_mention_insert AFTER INSERT ON hub_room_posts
        WHEN NEW.author_kind IN ('person','agent') AND ${roomMentionPost("NEW")} AND ${active}
        BEGIN ${mentionRows} END;
      CREATE TRIGGER hub_email_room_mention_update AFTER UPDATE OF mentions ON hub_room_posts
        WHEN OLD.mentions IS NOT NEW.mentions AND NEW.author_kind IN ('person','agent') AND ${roomMentionPost("NEW")} AND ${active}
        BEGIN ${mentionRows} END;

      CREATE VIEW hub_email_unread AS
        SELECT q.*,p.author_name AS who,r.name AS place,NULL AS exposure_id,NULL AS grant_id
        FROM hub_email_queue q JOIN hub_room_posts p ON p.id=q.message_id AND p.room_id=q.room_id
          JOIN hub_group_rooms r ON r.id=q.room_id
          JOIN hub_room_members m ON m.room_id=r.id AND m.kind='person' AND m.subject=q.person
          LEFT JOIN hub_email_prefs f ON f.person=q.person
          LEFT JOIN hub_room_post_lineage l ON l.post_id=p.id
        WHERE NOT r.archived AND COALESCE(f.enabled,1)
          AND p.sequence>m.read_sequence AND COALESCE(l.audience_sequence,p.sequence)>=m.joined_sequence
          AND p.sequence>=m.joined_sequence
          AND (q.kind='mention' AND COALESCE(f.mention,1) AND ${roomMentionPost("p")}
            OR q.kind='answer' AND f.answer AND p.stage='answered'
              AND EXISTS (SELECT 1 FROM hub_room_posts parent WHERE parent.id=p.answer_to AND parent.sequence>=m.joined_sequence)
              AND NOT (COALESCE(f.mention,1) AND ${roomMentionPost("p")} AND EXISTS (
                SELECT 1 FROM hub_email_queue mention WHERE mention.person=q.person AND mention.kind='mention'
                  AND mention.room_id=q.room_id AND mention.message_id=q.message_id)))
        UNION ALL
        SELECT q.*,e.display_name,e.display_name,r.exposure_id,r.grant_id
        FROM hub_email_queue q JOIN hub_direct_room_access r ON r.id=q.room_id AND r.asker=q.person
          JOIN hub_exposures e ON e.id=r.exposure_id
          LEFT JOIN hub_email_prefs f ON f.person=q.person
          LEFT JOIN hub_direct_posts d ON q.kind='direct' AND d.id=q.message_id AND d.room_id=r.id
          LEFT JOIN hub_messages a ON q.kind='answer' AND a.id=q.message_id AND a.room_id=r.id
        WHERE r.state='active' AND COALESCE(f.enabled,1)
          AND (d.id IS NOT NULL AND COALESCE(f.direct,1)
               AND NOT EXISTS (SELECT 1 FROM hub_direct_post_reads dr WHERE dr.post_id=d.id)
            OR a.answer_ref IS NOT NULL AND a.stage='answered' AND f.answer
               AND NOT EXISTS (SELECT 1 FROM hub_direct_room_reads ar WHERE ar.room_id=r.id AND ar.message_id=a.id AND ar.answer_id=a.answer_id));
    `);
  },
};

export const HUB_EMAIL_ACTIVITY_MIGRATION: HubHttpMigration = {
  component: HUB_EMAIL_MIGRATION.component,
  version: 3,
  up(db) {
    // Some isolated compositions apply the registry entry directly without a schema table.
    const hasRegistry = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hub_schema'").get();
    if (!hasRegistry || !db.prepare("SELECT 1 FROM hub_schema WHERE component=? AND version>=2").get(HUB_EMAIL_MIGRATION.component)) {
      HUB_EMAIL_ANSWER_MENTIONS_MIGRATION.up(db);
    }
    db.exec(`
      CREATE TABLE hub_email_activity (
        id INTEGER PRIMARY KEY CHECK(id=1), last_sent_at INTEGER, last_failure TEXT, last_failed_at INTEGER
      );
      INSERT INTO hub_email_activity(id,last_failure,last_failed_at)
        SELECT id,failure,failed_at FROM hub_email_settings;
      CREATE TABLE hub_email_daily (
        day INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('mention','direct','answer','test')),
        sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(day,kind)
      );
    `);
  },
};
