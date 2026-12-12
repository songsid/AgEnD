import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";

it("reads exact viewer counts in a bounded number of statements across rooms", async () => {
  const r = await s3bRig();
  try {
    const admin = await r.signIn("admin"), me = personKeyString(r.admin);
    const ids = Array.from({ length: 20 }, () => randomUUID());
    for (const id of ids) {
      r.db.prepare("INSERT INTO hub_group_rooms(id,name,created_by,created_at) VALUES(?,?,?,1)").run(id, id, me);
      r.db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'manager',0)").run(randomUUID(), id, me);
    }
    const post = r.db.prepare(`INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,
      author_subject,author_name,content_ref,digest,mentions,created_at) VALUES(?,?,?,'person','author',?,'Reader','ref','digest','[]',1)`);
    for (let i = 1; i <= 105; i++) post.run(randomUUID(), ids[0], i, i === 105 ? me : "other");
    r.db.prepare("UPDATE hub_room_members SET read_sequence=3 WHERE room_id=?").run(ids[0]);
    const prepare = vi.spyOn(r.db, "prepare");
    const view = await r.call(admin, "GET", "/hub/v1/rooms?v=2");
    const counts = prepare.mock.calls.filter(([sql]) => /count\s*\(/i.test(sql) && /hub_room_members|hub_room_posts/i.test(sql));
    prepare.mockRestore();
    expect(view.json.rooms).toHaveLength(ids.length);
    for (const row of view.json.rooms) expect(row).toMatchObject({ people: 1, online: 1, agents: 0, unread: row.id === ids[0] ? 101 : 0 });
    expect(counts.length).toBe(1);
  } finally { await r.close(); }
});
