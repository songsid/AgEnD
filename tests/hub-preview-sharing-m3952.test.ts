import { page } from "./helpers/app-harness.js";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { HubPreviewShares } from "../src/hub/preview-shares.js";
import { hubPreviewRig, seedPreviewAnswer } from "./helpers/hub-preview-rig.js";
import { personKeyString } from "../src/hub/identity.js";

const ROOT = "/hub/v1/preview-shares";
const ADMIN = "/hub/v1/admin/preview-shares";
const HTML = "<!doctype html><title>Private sample title</title><p>Shared sample page</p>";
const answer = `\`\`\`html\n${HTML}\n\`\`\``;

async function world() {
  const rig = await hubPreviewRig();
  try {
    const sample = await rig.htmlWorld(HTML);
    const { asker, other, room, grant, exposureId } = sample;
    const admin = await rig.signIn("admin"), person = personKeyString(rig.people.get("asker")!.person.key);
    const message = seedPreviewAnswer(rig, sample, answer);
    const input = { kind: "direct", room: room.id, answer: message + ":answer", page: { kind: "fence", index: 0 }, minutes: 60 };
    const mint = () => rig.call(asker, "POST", ROOT, input);
    const enable = async () => {
      const prior = await rig.call(admin, "GET", ADMIN + "/settings");
      expect(prior.status, prior.text).toBe(200);
      const saved = await rig.call(admin, "PUT", ADMIN + "/settings", { ...prior.json, enabled: true });
      expect(saved.status, saved.text).toBe(200);
      return saved.json;
    };
    const read = (path: string, frame = false) => rig.call(null, "GET", path, undefined,
      frame ? { "Sec-Fetch-Dest": "iframe" } : {}, "preview");
    return { rig, file: sample.file, asker, other, admin, room, grant, exposureId, message, person, input, mint, enable, read };
  } catch (error) { await rig.close(); throw error; }
}

type PreviewWorld = Awaited<ReturnType<typeof world>>;

function seedGroupAnswer(w: PreviewWorld) {
  const room = randomUUID(), ask = randomUUID(), reply = randomUUID(), member = randomUUID();
  const other = personKeyString(w.rig.people.get("other")!.person.key);
  w.rig.write((db, put) => {
    db.prepare("INSERT INTO hub_group_rooms(id,name,created_by,created_at) VALUES(?,?,?,?)").run(room, "Sample room", w.person, Date.now());
    const join = db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'member',0)");
    join.run(member, room, w.person);
    join.run(randomUUID(), room, other);
    const post = db.prepare(`INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,
      digest,mentions,created_at,answer_to,stage) VALUES (?,?,?,?,?,?,?,?,'digest','[]',?,?,?)`);
    post.run(ask, room, 1, "person", member, w.person, "asker", put({ question: "Please make a page" }), Date.now(), null, null);
    post.run(reply, room, 2, "agent", w.exposureId, personKeyString(w.rig.people.get("owner")!.person.key), "Atlas",
      put({ question: answer }), Date.now(), ask, "answered");
  });
  return { room, ask, reply, member };
}

// Exercise the chat's actual attachment mapping and the preview panel's POST payload together.
async function shareInputs(w: PreviewWorld, kind: "direct" | "group") {
  const direct = kind === "direct";
  const { room, ask, reply, member } = direct
    ? { room: w.room.id, ask: w.message, reply: w.message + ":answer", member: "me" }
    : seedGroupAnswer(w);
  // Use the real HTML blob from the upload fixture, bound to this answer.
  w.rig.write(db => db.prepare(`UPDATE hub_attachments SET direction='answer', state='bound',
    room_id=?, message_id=?, position=0, expires_at=NULL WHERE id=?`).run(room, direct ? ask : reply, w.file.id));
  const file = { ...w.file, url: `/hub/v1/rooms/${room}/files/${w.file.id}` };
  const pg = page();
  try {
    const { toThreadMessages } = await import("/ui/js/hub-room-thread.js");
    const { roomPreviewSharing } = await import("/ui/js/hub-preview.js");
    const messages = toThreadMessages([
      { id: ask, author: { kind: "person", id: member }, text: "Page?", at: 1 },
      { id: reply, author: { kind: "agent", id: w.exposureId }, text: answer, files: [file], answerTo: ask, at: 2 },
    ], { meId: member, ids: new Map(), direct });
    const message = messages[1], att = message.attachments[0];
    expect(att.id).toBe(file.id.replaceAll("-", ""));
    const resolve = roomPreviewSharing({ previewShareScope: () => "scope" }, room, kind, true)!;
    return {
      file: { ...resolve({ key: "file", att }, message)!.input, minutes: 1440 },
      fence: { ...resolve({ key: "inline", n: 0 }, message)!.input, minutes: 1440 },
    };
  } finally { pg.restore(); }
}

describe("Hub preview page share", () => {
  it.each(["direct", "group"] as const)("shares inline HTML and an attached HTML file for 24 hours in a %s chat", async kind => {
    const w = await world();
    try {
      await w.enable();
      const { file, fence } = await shareInputs(w, kind);
      const inline = await w.rig.call(w.asker, "POST", ROOT, fence);
      expect(inline.status, inline.text).toBe(201);
      const made = await w.rig.call(w.asker, "POST", ROOT, file);
      expect(made.status, made.text).toBe(201);
      expect(file.page).toEqual({ kind: "file", id: w.file.id });
      expect(made.json.share.title).toBe(w.file.name);
      expect((await w.rig.call(w.other, "POST", ROOT, file)).status).toBe(404);
    } finally { await w.rig.close(); }
  }, 30_000);

  it("keeps its own policy and shares one page with a single-use sandboxed frame ticket", async () => {
    const w = await world();
    try {
      const { rig, asker, other, admin, mint, enable, read, input } = w;
      expect((await mint()).status).toBe(403);
      const before = rig.write(db => db.prepare("SELECT * FROM hub_mcp_settings").get());
      const rules = await enable();
      expect(rules.revision).toBe(2);
      expect(rig.write(db => db.prepare("SELECT * FROM hub_mcp_settings").get())).toEqual(before);
      expect((await rig.call(other, "POST", ROOT, input)).status).toBe(404);
      expect((await rig.call(admin, "POST", ROOT, input)).status).toBe(404);
      expect((await rig.call(asker, "POST", ROOT, { ...input, minutes: 30 })).status).toBe(400);
      const made = await mint();
      expect(made.status, made.text).toBe(201);
      const path = new URL(made.json.url).pathname, id = made.json.share.id;
      const wrapper = await read(path);
      expect(wrapper.status).toBe(200);
      expect(wrapper.headers["content-security-policy"]).toContain("script-src 'none'");
      expect(wrapper.headers["referrer-policy"]).toBe("no-referrer");
      expect(wrapper.text).not.toContain(path);
      const ticket = wrapper.text.match(/\/p\/f\/[A-Za-z0-9_-]{43}/)?.[0];
      expect(ticket).toBeTruthy();
      expect((await read(ticket!)).status).toBe(404);
      const snapshot = await read(ticket!, true);
      expect(snapshot.status).toBe(200);
      expect(snapshot.text.trim()).toBe(HTML);
      expect(snapshot.headers["content-security-policy"]).toContain("sandbox allow-scripts");
      expect(snapshot.headers["set-cookie"]).toBeUndefined();
      expect((await read(ticket!, true)).status).toBe(404);
      for (const invalid of [path + "/frame", path + "?x", "/hub/v1/session", "/p/" + id])
        expect((await read(invalid)).status).toBe(404);
      const own = await rig.call(asker, "GET", ROOT);
      const managed = await rig.call(admin, "GET", ADMIN);
      expect(own.json.shares[0]).toMatchObject({ id, title: "Private sample title" });
      expect(own.text).not.toContain(path);
      // #5914: the administrator's list names the page and where it is from, never its address or its content.
      expect(managed.json.shares[0]).toMatchObject({ id, sharer: "asker", title: "Private sample title", kind: "direct", place: "Atlas" });
      expect(managed.text).not.toContain(path);
      expect(managed.text).not.toContain("Shared sample page");
      expect([own.json.maxMinutes, managed.json.maxMinutes]).toEqual([43_200, 43_200]);
      await rig.call(admin, "PUT", ADMIN + "/settings", { ...(await rig.call(admin, "GET", ADMIN + "/settings")).json, maxMinutes: 15 });
      const over = await mint();
      expect([over.status, over.json.code]).toEqual([400, "duration"]);
      expect((await rig.call(asker, "GET", ROOT)).json.maxMinutes).toBe(15);
      expect((await rig.call(other, "DELETE", `${ROOT}/${id}`)).status).toBe(404);
      expect((await rig.call(admin, "DELETE", `${ADMIN}/${id}`)).status).toBe(200);
      const ended = await read(path), missing = await read("/p/" + "a".repeat(43));
      expect([ended.status, ended.text]).toEqual([missing.status, missing.text]);
    } finally { await w.rig.close(); }
  }, 30_000);

  it.each(["wrapper", "frame"] as const)("retires the share store when the %s sees a second connection's write", async first => {
    const w = await world();
    try {
      await w.enable();
      const made = await w.mint();
      expect(made.status, made.text).toBe(201);
      const path = new URL(made.json.url).pathname;
      const wrapper = await w.read(path);
      expect(wrapper.status).toBe(200);
      const ticket = wrapper.text.match(/\/p\/f\/[A-Za-z0-9_-]{43}/)![0];

      // An extension leaves the grant usable. Only the foreign-write fence should retire the store.
      const other = new Database(w.rig.write(db => db.name), { fileMustExist: true });
      try {
        expect(other.prepare("UPDATE hub_grants SET expires_at=expires_at+60000 WHERE id=?").run(w.grant.id).changes).toBe(1);
      } finally { other.close(); }

      const openWrapper = () => w.read(path), openFrame = () => w.read(ticket, true);
      const reads = first === "wrapper" ? [openWrapper, openFrame] : [openFrame, openWrapper];
      for (const open of reads) expect((await open()).status).toBe(404);
      const refused = await w.mint();
      expect(refused.status).toBe(503);
      expect(refused.json).toEqual({ code: "unavailable" });
    } finally { await w.rig.close(); }
  }, 30_000);

  it.each([
    "person", "session", "grant", "question edit", "question delete", "answer edit", "answer delete", "room", "exposure", "consent", "narrow", "feature off",
  ])("invalidates the wrapper and outstanding ticket when %s changes", async loss => {
    const w = await world();
    try {
      const { rig, asker, admin, mint, enable, read } = w;
      const rules = await enable();
      const made = await mint();
      expect(made.status, made.text).toBe(201);
      const path = new URL(made.json.url).pathname;
      const ticket = (await read(path)).text.match(/\/p\/f\/[A-Za-z0-9_-]{43}/)![0];
      if (loss === "session") expect((await rig.call(asker, "DELETE", "/hub/v1/session")).status).toBe(200);
      else if (loss === "narrow" || loss === "feature off")
        expect((await rig.call(admin, "PUT", ADMIN + "/settings", { ...rules, everyone: false, enabled: loss !== "feature off" })).status).toBe(200);
      else rig.write(db => {
        const mutations: Record<string, [string, string]> = {
          person: ["UPDATE hub_people SET status='disabled' WHERE person=?", w.person],
          grant: ["UPDATE hub_grants SET permissions='[]' WHERE id=?", w.grant.id],
          "question edit": ["UPDATE hub_messages SET content_digest='changed' WHERE id=?", w.message],
          "question delete": ["UPDATE hub_messages SET deleted_at=1 WHERE id=?", w.message],
          "answer edit": ["UPDATE hub_messages SET answer_digest='changed' WHERE id=?", w.message],
          "answer delete": ["UPDATE hub_messages SET answer_deleted_at=1 WHERE id=?", w.message],
          room: ["UPDATE hub_rooms SET state='closed' WHERE id=?", w.room.id],
          exposure: ["UPDATE hub_exposures SET state='withdrawn' WHERE id=?", w.exposureId],
          consent: ["UPDATE hub_exposures SET sharing_paused=1, sharing_epoch=sharing_epoch+1 WHERE id=?", w.exposureId],
        };
        const [sql, id] = mutations[loss]!;
        expect(db.prepare(sql).run(id).changes).toBe(1);
      });
      const gone = await read(path), miss = await read("/p/" + "a".repeat(43));
      expect([gone.status, gone.text]).toEqual([404, miss.text]);
      expect((await read(ticket, true)).status).toBe(404);
    } finally { await w.rig.close(); }
  }, 30_000);
  it("shares a room answer only with its asker and ends the link when visibility is lost and restored", async () => {
    const w = await world();
    try {
      await w.enable();
      const { room, reply, member } = seedGroupAnswer(w);
      const input = { ...w.input, kind: "group", room, answer: reply };
      expect((await w.rig.call(w.other, "POST", ROOT, input)).status).toBe(404);
      const made = await w.rig.call(w.asker, "POST", ROOT, input);
      expect(made.status, made.text).toBe(201);
      const path = new URL(made.json.url).pathname;
      const ticket = (await w.read(path)).text.match(/\/p\/f\/[A-Za-z0-9_-]{43}/)![0];
      w.rig.write(db => {
        db.prepare("UPDATE hub_room_members SET joined_sequence=2 WHERE id=?").run(member);
        db.prepare("UPDATE hub_room_members SET joined_sequence=0 WHERE id=?").run(member);
      });
      const gone = await w.read(path), miss = await w.read("/p/" + "a".repeat(43));
      expect([gone.status, gone.text]).toEqual([404, miss.text]);
      expect((await w.read(ticket, true)).status).toBe(404);
      expect((await w.rig.call(w.asker, "POST", ROOT, input)).status).toBe(201);
    } finally { await w.rig.close(); }
  }, 30_000);

});

describe("preview share lifetimes", () => {
  it("supports the four choices and never runs beyond the source deadline", () => {
    const start = 1000;
    let clock = start;
    for (const minutes of [15, 60, 480, 1440]) {
      clock = start;
      const store = new HubPreviewShares(() => clock);
      const keys = { person: "person", session: "session", room: "room", exposure: "exposure", posts: [], content: [] };
      const made = store.create({ owner: "person", ownerLabel: "Asker", kind: "direct", place: "Atlas", html: HTML, title: "Page",
        minutes, maxLifetimeMs: Infinity, keys, current: () => true });
      if (!made.ok) throw Error(made.error);
      expect(made.share.expiresAt - made.share.createdAt).toBe(minutes * 60_000);
      const ticket = store.issueFrame(made.token)?.ticket;
      expect(ticket).toBeTruthy();
      clock += 30_000;
      expect(store.takeFrame(ticket!)).toBeNull();
      clock = start + minutes * 60_000;
      expect(store.issueFrame(made.token)).toBeNull();
    }
    const store = new HubPreviewShares(() => clock);
    const keys = { person: "person", session: "session", room: "room", exposure: "exposure", posts: [], content: [] };
    const made = store.create({ owner: "person", ownerLabel: "Asker", kind: "direct", place: "Atlas", html: HTML, title: "Page",
      minutes: 15, maxLifetimeMs: 50, keys, current: () => true });
    if (!made.ok) throw Error(made.error);
    clock += 50;
    expect(store.issueFrame(made.token)).toBeNull();
  });
});
