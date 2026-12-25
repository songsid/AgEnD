/**
 * S-679: an agent that keeps ending questions in a room without an answer, and the asker's room that is marked unread for it.
 * One row per ended question since the agent's last answer in that room, so a count reads only those rows, never the room's
 * history. Rows belong to memberships: they go when the agent (or the asker) leaves, and one that joins again starts at none.
 */
import type Database from "better-sqlite3";

type DB = Database.Database;

/** How many in a row before the room says so (user decision 12-24). */
export const UNANSWERED_SHOWN = 2;

/** A question a person asked, themselves or through their agent: not an agent's own mention of another, nor a line of the Hub's. */
const PERSON_ASKED = `p.author_kind='person' AND (d.source_exposure_id IS NULL OR d.on_behalf=1)`;
/** A member counts only questions they may see: as everywhere, one from before they joined (its place, or its root's) is not theirs. */
const AUDIENCE = "MIN(p.sequence,COALESCE(l.audience_sequence,p.sequence))";

export const HUB_ROOM_UNANSWERED_MIGRATION = Object.freeze({ component: "s3-room-unanswered", version: 1, up(db: DB) {
  db.exec(`CREATE TABLE hub_room_unanswered(agent_member TEXT NOT NULL REFERENCES hub_room_members(id) ON DELETE CASCADE,
  asked_at INTEGER NOT NULL,delivery_id TEXT NOT NULL,audience INTEGER NOT NULL,asker_member TEXT NOT NULL,
  counted INTEGER NOT NULL CHECK(counted IN (0,1)),notice INTEGER NOT NULL CHECK(notice IN (0,1)),
  PRIMARY KEY(agent_member,asked_at,delivery_id)) WITHOUT ROWID;
CREATE TABLE hub_room_missed(member_id TEXT NOT NULL REFERENCES hub_room_members(id) ON DELETE CASCADE,delivery_id TEXT NOT NULL,
  PRIMARY KEY(member_id,delivery_id)) WITHOUT ROWID;
CREATE INDEX hub_room_deliveries_last_answer ON hub_room_deliveries(agent_member,answered_at) WHERE answered_at IS NOT NULL;
INSERT INTO hub_room_unanswered SELECT d.agent_member,d.created_at,d.id,${AUDIENCE},d.asker_member,1,0
  FROM hub_room_deliveries d JOIN hub_room_members m ON m.id=d.agent_member
  JOIN hub_room_posts p ON p.id=d.parent_id LEFT JOIN hub_room_post_lineage l ON l.post_id=p.id
  LEFT JOIN (SELECT agent_member,MAX(COALESCE(answered_at,created_at)) at FROM hub_room_deliveries WHERE state='answered' GROUP BY agent_member) a ON a.agent_member=d.agent_member
  WHERE (d.state='expired' OR d.reason_code='finished-without-answer' AND d.state<>'answered' OR d.reason_code='cannot-answer')
  AND p.deleted_at IS NULL AND ${PERSON_ASKED} AND d.created_at>COALESCE(a.at,-1)`);
} });

/**
 * S-699: when an agent last responded in a room: a reaction, or an answer, also one that follows its reaction to the same
 * question (`answered_at` keeps the first; an answer's own time is its reply's). It outlives the agent's membership and the
 * room's questions, so leaving a room brings back nothing that an answer there had ended. An upgrade also takes out of a
 * room's row what S-679's own upgrade step counted by the reaction's time.
 */
export const HUB_ROOM_RESPONSE_MIGRATION = Object.freeze({ component: "s3-room-response", version: 1, up(db: DB) {
  db.exec(`CREATE TABLE hub_room_responses(exposure_id TEXT NOT NULL,room_id TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(exposure_id,room_id)) WITHOUT ROWID;
INSERT INTO hub_room_responses SELECT d.exposure_id,d.room_id,MAX(MAX(COALESCE(d.answered_at,d.created_at),
    CASE WHEN d.state='answered' AND d.answer_id IS NOT NULL THEN COALESCE(p.created_at,0) ELSE 0 END))
  FROM hub_room_deliveries d LEFT JOIN hub_room_posts p ON p.id=d.reply_id
  WHERE d.state='answered' OR d.answered_at IS NOT NULL GROUP BY d.exposure_id,d.room_id;
UPDATE hub_room_unanswered SET counted=0 WHERE counted=1 AND EXISTS(SELECT 1 FROM hub_room_members m
  JOIN hub_room_responses a ON a.exposure_id=m.subject AND a.room_id=m.room_id WHERE m.id=agent_member AND a.at>=asked_at)`);
} });

/** A question ended with no answer: its time ran out, its agent finished without one, or its agent takes no Hub question. */
export function questionMissed(db: DB, delivery: string): void {
  const d = db.prepare(`SELECT d.agent_member,d.asker_member,d.created_at,${AUDIENCE} audience,p.deleted_at IS NULL AND NOT EXISTS(
      SELECT 1 FROM hub_room_responses a WHERE a.exposure_id=d.exposure_id AND a.room_id=d.room_id AND a.at>=d.created_at) in_a_row
    FROM hub_room_deliveries d JOIN hub_room_members m ON m.id=d.agent_member JOIN hub_room_posts p ON p.id=d.parent_id
    LEFT JOIN hub_room_post_lineage l ON l.post_id=p.id WHERE d.id=? AND ${PERSON_ASKED}`).get(delivery) as
    { agent_member: string; asker_member: string; created_at: number; audience: number; in_a_row: number } | undefined;
  if (!d) return;
  // The asker's first since this agent last answered here is the one that may notify them.
  const added = db.prepare(`INSERT OR IGNORE INTO hub_room_unanswered SELECT ?,?,?,?,?,?,
    NOT EXISTS(SELECT 1 FROM hub_room_unanswered WHERE agent_member=? AND asker_member=?)`)
    .run(d.agent_member, d.created_at, delivery, d.audience, d.asker_member, d.in_a_row, d.agent_member, d.asker_member).changes;
  if (added) db.prepare("INSERT OR IGNORE INTO hub_room_missed SELECT id,? FROM hub_room_members WHERE id=? AND kind='person'").run(delivery, d.asker_member);
}

/** The agent answered or reacted to a question here: nothing is unanswered in a row any more. */
export function agentAnswered(db: DB, delivery: string, at: number): void {
  db.prepare(`INSERT INTO hub_room_responses SELECT exposure_id,room_id,? FROM hub_room_deliveries WHERE id=?
    ON CONFLICT(exposure_id,room_id) DO UPDATE SET at=MAX(at,excluded.at)`).run(at, delivery);
  db.prepare("DELETE FROM hub_room_unanswered WHERE agent_member=(SELECT agent_member FROM hub_room_deliveries WHERE id=?)").run(delivery);
  db.prepare("DELETE FROM hub_room_missed WHERE member_id=(SELECT asker_member FROM hub_room_deliveries WHERE id=?) AND delivery_id=?").run(delivery, delivery);
}

/** A withdrawn or deleted question counts for nothing; its row stays, so its asker is not notified a second time. */
export function questionGone(db: DB, parent: string): void {
  for (const d of db.prepare("SELECT id,agent_member,asker_member,created_at FROM hub_room_deliveries WHERE parent_id=?").all(parent) as
    { id: string; agent_member: string; asker_member: string; created_at: number }[]) {
    db.prepare("UPDATE hub_room_unanswered SET counted=0 WHERE agent_member=? AND asked_at=? AND delivery_id=?").run(d.agent_member, d.created_at, d.id);
    db.prepare("DELETE FROM hub_room_missed WHERE member_id=? AND delivery_id=?").run(d.asker_member, d.id);
  }
}

/** Whether this ended question may notify its asker; asked once, as its end is announced. */
export function takeMissNotice(db: DB, delivery: { id: string; agent_member: string; created_at: number }): boolean {
  return db.prepare("UPDATE hub_room_unanswered SET notice=0 WHERE agent_member=? AND asked_at=? AND delivery_id=? AND notice=1")
    .run(delivery.agent_member, delivery.created_at, delivery.id).changes > 0;
}

/** The page says "99+" past this, so one agent silent for thousands of questions costs no more to read than one silent for 100. */
const COUNT_LIMIT = 100;
/** Per agent (its exposure id) of a room: how many questions in a row have no answer, of those a member who joined at `floor` can see. */
export function unansweredInRoom(db: DB, room: string, floor: number): Map<string, { count: number; since: number }> {
  const seen = "FROM hub_room_unanswered u WHERE u.agent_member=m.id AND u.counted=1 AND u.audience>=@floor";
  const rows = db.prepare(`SELECT * FROM (SELECT m.subject agent,(SELECT COUNT(*) FROM (SELECT 1 ${seen} LIMIT ${COUNT_LIMIT})) count,
    (SELECT u.asked_at ${seen} ORDER BY u.asked_at LIMIT 1) since FROM hub_room_members m WHERE m.room_id=@room AND m.kind='agent')
    WHERE count>=${UNANSWERED_SHOWN}`).all({ room, floor }) as { agent: string; count: number; since: number }[];
  return new Map(rows.map(r => [r.agent, { count: r.count, since: r.since }]));
}

/**
 * S-699, for the agent's owner: how many questions in a row have no answer over all the rooms this agent is in, and when the
 * first of them was asked. An answer or a reaction in any room, also one it has left since, ends the row everywhere: the agent
 * works. Undefined below two.
 */
export function unansweredAnywhere(db: DB, agent: string): { count: number; since: number } | undefined {
  const members = "FROM hub_room_members m WHERE m.kind='agent' AND m.subject=@agent";
  const { heard } = db.prepare("SELECT COALESCE(MAX(at),-1) heard FROM hub_room_responses WHERE exposure_id=?").get(agent) as { heard: number };
  const missed = "FROM hub_room_unanswered u WHERE u.agent_member=m.id AND u.counted=1 AND u.asked_at>@heard";
  const row = db.prepare(`SELECT (SELECT COUNT(*) FROM (SELECT 1 FROM hub_room_members m JOIN hub_room_unanswered u ON u.agent_member=m.id
      WHERE m.kind='agent' AND m.subject=@agent AND u.counted=1 AND u.asked_at>@heard LIMIT ${COUNT_LIMIT})) count,
    (SELECT MIN((SELECT u.asked_at ${missed} ORDER BY u.asked_at LIMIT 1)) ${members}) since`).get({ agent, heard }) as { count: number; since: number };
  return row.count >= UNANSWERED_SHOWN ? row : undefined;
}

/** The agents that can be in unansweredAnywhere, with whose they are: shared ones with two or more such questions in some rooms. */
export function silentAgents(db: DB): { id: string; fleet: string; owner: string }[] {
  return db.prepare(`SELECT e.id,e.fleet_id fleet,e.owner FROM hub_room_unanswered u JOIN hub_room_members m ON m.id=u.agent_member
    JOIN hub_exposures e ON e.id=m.subject WHERE u.counted=1 AND e.fleet_id IS NOT NULL AND e.state<>'withdrawn'
    GROUP BY e.id HAVING COUNT(*)>=${UNANSWERED_SHOWN} ORDER BY e.id`).all() as { id: string; fleet: string; owner: string }[];
}

/** The person has read the room through `sequence`: the ended questions up to there are no longer unread. One asked later still is. */
export function missedRead(db: DB, member: string, sequence: number): void {
  db.prepare(`DELETE FROM hub_room_missed WHERE member_id=? AND NOT EXISTS(SELECT 1 FROM hub_room_deliveries d JOIN hub_room_posts p ON p.id=d.parent_id
    WHERE d.id=hub_room_missed.delivery_id AND p.sequence>?)`).run(member, sequence);
}
/** Ended questions not read yet, per membership of a room. */
export function missedInRoom(db: DB, room: string): Map<string, number> {
  const rows = db.prepare(`SELECT x.member_id id,COUNT(*) n FROM hub_room_members m JOIN hub_room_missed x ON x.member_id=m.id
    WHERE m.room_id=? AND m.kind='person' GROUP BY x.member_id`).all(room) as { id: string; n: number }[];
  return new Map(rows.map(r => [r.id, r.n]));
}
