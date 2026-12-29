import Database from "better-sqlite3";
import { settleDelivery } from "../src/hub/rooms/delivery-state.js";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it.each(["rooms/agents", "rooms/assistant", "rooms/service", "sharing-withdrawal"])(
  "%s delegates stage and delivery state changes to the transition owner", file => {
    const source = readFileSync("src/hub/" + file + ".ts", "utf8");
    expect(source.match(/UPDATE hub_room_(?:posts SET [^"`]*?\bstage\s*=|deliveries SET [^"`]*?\bstate\s*=)/gi)).toBeNull();
  });

it("keeps the reply and delivery together across a stale retry, a miss and a late answer", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`
      CREATE TABLE hub_room_deliveries(id, reply_id, state, reason_code, sent_epoch, last_sent_at, answer_id, answer_digest, answered_at,
        agent_member, asker_member, parent_id, created_at, source_exposure_id, on_behalf, exposure_id, room_id, asker, exposure_revision, expires_at);
      CREATE TABLE hub_room_posts(id, room_id, stage, sequence, content_ref, created_at, author_kind, deleted_at, together_reply);
      CREATE TABLE hub_room_members(id, kind); CREATE TABLE hub_room_post_lineage(post_id, audience_sequence);
      CREATE TABLE hub_room_unanswered(agent_member, asked_at, delivery_id, audience, asker_member, counted, notice); CREATE TABLE hub_room_missed(member_id, delivery_id);
      CREATE TABLE hub_room_responses(exposure_id, room_id, at, PRIMARY KEY(exposure_id, room_id));
      INSERT INTO hub_room_deliveries(id,reply_id,state) VALUES ('d','reply','queued');
      INSERT INTO hub_room_posts(id,room_id,stage,sequence) VALUES ('reply','room','queued',1),('other','room',NULL,2);
    `);
    const read = () => db.prepare("SELECT state,stage,sequence,content_ref FROM hub_room_deliveries d JOIN hub_room_posts p ON p.id=d.reply_id").get();
    const apply = db.transaction((event: Parameters<typeof settleDelivery>[2]) => settleDelivery(db, "d", event));
    expect(apply({ kind: "dispatch", epoch: 2, at: 10 })).toBe(true);
    expect(apply({ kind: "retry", epoch: 1 })).toBe(false);
    expect(read()).toMatchObject({ state: "sent", stage: "working" });
    expect(apply({ kind: "retry", epoch: 2 })).toBe(true);
    expect(read()).toMatchObject({ state: "queued", stage: "queued" });
    apply({ kind: "dispatch", epoch: 3, at: 11 });
    apply({ kind: "missing" });
    expect(read()).toMatchObject({ state: "sent", stage: "not-answered" });
    expect(apply({ kind: "retry", epoch: 3 })).toBe(false);
    expect(apply({ kind: "dispatch", epoch: 4, at: 12 })).toBe(false);
    apply({ kind: "answer", answerId: "a", digest: "hash", answer: { ref: "text", at: 13 } });
    expect(apply({ kind: "stop-sharing" })).toBe(false);
    expect(apply({ kind: "discard", answerId: "b", digest: "other" })).toBe(false);
    expect(read()).toEqual({ state: "answered", stage: "answered", sequence: 3, content_ref: "text" });
  } finally { db.close(); }
});
