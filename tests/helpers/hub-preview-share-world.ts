import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { hubPreviewRig, seedPreviewAnswer } from "./hub-preview-rig.js";
import { personKeyString } from "../../src/hub/identity.js";
import type { PreviewShareSource as Source } from "../../src/hub/preview-share-access.js";

export const PAGE = "<!doctype html><title>Sample title</title><p>Sample page</p>";
const ANSWER = "```html\n" + PAGE + "\n```";
const SETTINGS = "/hub/v1/admin/preview-shares/settings";

/** A sharer ("asker") with one answer in a one-to-one chat and one in a room, each holding PAGE. Sharing is on. */
export async function previewShareWorld(opts: Parameters<typeof hubPreviewRig>[0] = {}) {
  const rig = await hubPreviewRig(opts);
  try {
    const sample = await rig.htmlWorld("<p>Page</p>"), admin = await rig.signIn("admin");
    const save = async (change: Record<string, unknown>) => {
      const prior = (await rig.call(admin, "GET", SETTINGS)).json;
      const saved = await rig.call(admin, "PUT", SETTINGS, { ...prior, ...change });
      expect(saved.status, saved.text).toBe(200);
    };
    await save({ enabled: true });
    const sharer = personKeyString(rig.people.get("asker")!.person.key), owner = personKeyString(rig.people.get("owner")!.person.key);
    const message = seedPreviewAnswer(rig, sample, ANSWER), room = randomUUID(), ask = randomUUID(), reply = randomUUID(), member = randomUUID();
    rig.write((db, put) => {
      db.prepare("INSERT INTO hub_group_rooms(id,name,created_by,created_at) VALUES(?,?,?,?)").run(room, "Sample room", sharer, Date.now());
      db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'member',0)").run(member, room, sharer);
      const post = db.prepare(`INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,
        digest,mentions,created_at,answer_to,stage) VALUES (?,?,?,?,?,?,?,?,'digest','[]',?,?,?)`);
      post.run(ask, room, 1, "person", member, sharer, "asker", put({ question: "A page?" }), Date.now(), null, null);
      post.run(reply, room, 2, "agent", sample.exposureId, owner, "Atlas", put({ question: ANSWER }), Date.now(), ask, "answered");
    });
    const direct: Source = { sharer, kind: "direct", room: sample.room.id, answer: message + ":answer" };
    const group: Source = { sharer, kind: "group", room, answer: reply };
    const ids = { sharer, owner, message, room, ask, reply, member, grant: sample.grant.id, exposure: sample.exposureId, direct: sample.room.id };
    /** Changes the Hub's own data, asks, and puts it back. */
    const during = async (sql: string, undo: string, id: string, source: Source) => {
      expect(await rig.previewShareAccess(source), "before").toBe("open");
      rig.write(db => expect(db.prepare(sql).run(id).changes).toBe(1));
      try { return await rig.previewShareAccess(source); }
      finally { rig.write(db => db.prepare(undo).run(id)); }
    };
    const share = (source: Source, minutes = 60, by = sample.asker) => rig.call(by, "POST", "/hub/v1/preview-shares",
      { kind: source.kind, room: source.room, answer: source.answer, page: { kind: "fence", index: 0 }, minutes });
    const made = async (source: Source, minutes = 60, by = sample.asker) => {
      const r = await share(source, minutes, by);
      expect(r.status, r.text).toBe(201);
      return { path: new URL(r.json.url).pathname, ...r.json.share as { id: string; createdAt: number; expiresAt: number } };
    };
    const read = (path: string, frame = false) => rig.call(null, "GET", path, undefined, frame ? { "Sec-Fetch-Dest": "iframe" } : {}, "preview");
    /** Opens an address as a reader's browser does: the wrapper, then its frame. The page, or the status that refused it. */
    const view = async (path: string) => {
      const outer = await read(path);
      if (outer.status !== 200) return outer.status;
      const inner = await read(outer.text.match(/\/p\/f\/[A-Za-z0-9_-]{43}/)![0], true);
      return inner.status === 200 ? inner.text : inner.status;
    };
    return { rig, sample, admin, save, direct, group, ids, during, share, made, read, view };
  } catch (error) { await rig.close(); throw error; }
}
