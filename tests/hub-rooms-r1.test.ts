/** Track R1: real HTTP + SQLite; directory/transport/content are the owned S3 fixture ports. */
import { afterEach, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubPairingNotices, HUB_PAIRING_NOTICES_MIGRATION } from "../src/hub/pairing-notices.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import type { IncomingMessage } from "node:http";
import { HubGroupReadOverload } from "../src/hub/group-policy/errors.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
async function world() {
  r = await s3bRig();
  const alex = r.addPerson("alex", "Alex"), bob = r.addPerson("bob", "Bob"), cara = r.addPerson("cara", "Cara");
  const [admin, a, b, c] = await Promise.all([r.signIn("admin"), r.signIn("alex"), r.signIn("bob"), r.signIn("cara")]);
  const created = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex), personKeyString(bob)], teams: [], groups: [], agents: [], assistant: false });
  expect(created.status).toBe(200);
  return { admin, a, b, c, alex, bob, cara, id: created.json.room.id as string };
}

it("keeps the author's deleted room message in place without its content, reactions or pins", async () => {
  r = await s3bRig({ realAudit: true });
  const alex = r.addPerson("alex", "Alex");
  const [admin, author] = await Promise.all([r.signIn("admin"), r.signIn("alex")]);
  const created = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex)] });
  expect(created.status).toBe(200);
  const room = created.json.room.id, messages = `/hub/v1/rooms/${room}/messages`;
  const original = await r.call(author, "POST", messages, { text: "Private notes", mentions: ["all"], idempotencyKey: randomUUID() });
  expect(original.status).toBe(200);
  const id = original.json.id;
  expect(original.json.mentions).toEqual(["all"]);
  expect((await r.call(admin, "PUT", `/hub/v1/rooms/${room}/pins/${id}`)).status).toBe(200);
  expect((await r.call(admin, "POST", `${messages}/${id}/reactions`, { emoji: "👍", on: true })).status).toBe(200);
  expect((await r.call(author, "DELETE", `${messages}/${id}`)).status).toBe(200);
  expect((await r.call(author, "DELETE", `${messages}/${id}`)).status).toBe(200);
  expect((await r.call(admin, "GET", messages)).json.messages.at(-1)).toMatchObject({
    id, removed: "author", text: "", mentions: [], author: { name: "Alex" }, sequence: original.json.sequence,
  });
  expect((await r.call(admin, "GET", `/hub/v1/rooms/${room}/pins`)).json.pins).toEqual([]);
  expect(r.db.prepare("SELECT 1 FROM hub_room_reactions WHERE post_id=?").get(id)).toBeUndefined();
  expect((await r.call(admin, "GET", "/hub/v1/rooms?v=2")).json.rooms[0]).toMatchObject({ lastText: "", lastRemoved: "author" });
  const erased = r.db.prepare("SELECT content_ref,mentions FROM hub_room_posts WHERE id=?").get(id) as { content_ref: string; mentions: string };
  expect(erased.mentions).toBe("[]");
  const ref = erased.content_ref;
  expect(r.auditStore?.content.get(ref)).toBeUndefined();
  expect(r.db.prepare("SELECT reason_code,content_ref FROM hub_audit WHERE action='room.message-deleted'").all())
    .toEqual([{ reason_code: "author", content_ref: null }]);
});

it("allows room managers to remove other people's posts, with no global admin override", async () => {
  r = await s3bRig({ realAudit: true });
  const lead = r.addPerson("lead", "Lead"), author = r.addPerson("author", "Author"), reader = r.addPerson("reader", "Reader");
  const [admin, manager, speaker, member] = await Promise.all([r.signIn("admin"), r.signIn("lead"), r.signIn("author"), r.signIn("reader")]);
  const created = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Moderated", people: [lead, author, reader].map(personKeyString) });
  expect(created.status).toBe(200);
  const room = `/hub/v1/rooms/${created.json.room.id}`, messages = room + "/messages";
  const detail = (await r.call(admin, "GET", room)).json;
  const managerId = detail.members.find((item: { name: string }) => item.name === "Lead").id;
  expect((await r.call(admin, "PATCH", room + "/members/" + managerId, { role: "manager" })).status).toBe(200);
  expect((await r.call(manager, "PATCH", room + "/members/" + detail.me.id, { role: "member" })).status).toBe(200);
  const post = (await r.call(speaker, "POST", messages, { text: "Remove this post", idempotencyKey: randomUUID() })).json;
  const target = `${messages}/${post.id}`;
  expect((await r.call(member, "DELETE", target)).status).toBe(403);
  expect((await r.call(admin, "DELETE", target)).status).toBe(403);
  expect((await r.call(manager, "DELETE", target)).json).toMatchObject({ ok: true, removed: "manager" });
  const history = (await r.call(member, "GET", messages)).json.messages;
  expect(history.at(-1)).toMatchObject({ id: post.id, text: "", removed: "manager" });
  expect((await r.call(manager, "DELETE", `${messages}/${history[0].id}`)).status).toBe(403);
  const audit = r.db.prepare("SELECT actor,reason_code,content_ref FROM hub_audit WHERE action='room.message-deleted'").get();
  expect(audit).toMatchObject({ reason_code: "room-manager", content_ref: null });
  expect(JSON.parse((audit as { actor: string }).actor)).toEqual({ kind: "person", person: lead });
});

it("rolls back a group deletion if its session ends at commit", async () => {
  r = await s3bRig({ realAudit: true });
  const admin = await r.signIn("admin");
  const room = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Planning" })).json.room.id;
  const message = (await r.call(admin, "POST", `/hub/v1/rooms/${room}/messages`, { text: "Must survive", idempotencyKey: randomUUID() })).json.id;
  const core = new HubCore(r.httpDeps, r.sql);
  const rooms = new HubGroupRooms(core);
  const ctx = new HubSessions(core).context({ headers: { cookie: admin.cookie } } as IncomingMessage);
  let checks = 0;
  try {
    await expect(rooms.deleteMessage({ ...ctx, isCurrent: () => ++checks < 3 }, room, message)).rejects.toMatchObject({ code: "revoked" });
    expect((await r.call(admin, "GET", `/hub/v1/rooms/${room}/messages`)).json.messages.at(-1)).toMatchObject({ id: message, text: "Must survive" });
    expect(r.db.prepare("SELECT 1 FROM hub_audit WHERE action='room.message-deleted'").get()).toBeUndefined();
  } finally { await rooms.close(); }
});

it("creates a group room with the creator as manager and lists it only for its members", async () => {
  const w = await world();
  const list = await r!.call(w.a, "GET", "/hub/v1/rooms?v=2");
  expect(list.json).toMatchObject({ me: { canCreateRooms: false }, invitations: 0, rooms: [{ id: w.id, kind: "group", name: "Weekly", people: 3, agents: 0, unread: 0 }] });
  expect((await r!.call(w.c, "GET", "/hub/v1/rooms?v=2")).json.rooms).toEqual([]);
  expect((await r!.call(w.a, "GET", "/hub/v1/rooms")).json).toEqual({ rooms: [] }); // cached direct renderer
  const detail = await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.id}`);
  expect(detail.json.members.find((m: any) => m.id === detail.json.me.id)).toMatchObject({ name: "Hub Admin", role: "manager", kind: "person" });
  expect(detail.json.settings).toEqual({ allMention: true, membersCanAddOwnAgents: false, historyForNew: "since-join", aiApps: true });
  expect((await r!.call(w.c, "GET", `/hub/v1/rooms/${w.id}`)).status).toBe(403);
  expect((await r!.call(w.a, "POST", "/hub/v1/rooms", { name: "No privilege" })).status).toBe(403);
  expect((await r!.call(w.admin, "GET", "/hub/v1/rooms/candidates?kind=person&q=Al")).json.candidates).toEqual([{ kind: "person", id: personKeyString(w.alex), name: "Alex", detail: "alex" }]);
  r!.setEligible("alex", false); await r!.refreshPerson("alex");
  expect((await r!.call(w.admin, "GET", "/hub/v1/rooms/candidates?kind=person&q=Al")).json.candidates).toEqual([]);
});

it("stores messages once, refuses conflicting idempotency, and pages newest-last without plaintext in SQL", async () => {
  const w = await world(), key = randomUUID(), input = { text: "private room text", mentions: [], idempotencyKey: key };
  const one = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, input);
  expect(one.status).toBe(200); expect(one.json).toMatchObject({ roomId: w.id, text: input.text, idempotencyKey: key, author: { name: "Alex", kind: "person" } });
  expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, input)).json.id).toBe(one.json.id);
  expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { ...input, text: "different" })).status).toBe(409);
  const page = await r!.call(w.b, "GET", `/hub/v1/rooms/${w.id}/messages?limit=1`);
  expect(page.json).toMatchObject({ messages: [{ id: one.json.id }], more: true });
  const previous = await r!.call(w.b, "GET", `/hub/v1/rooms/${w.id}/messages?before=${one.json.id}&limit=1`);
  expect(previous.json.messages[0].author.kind).toBe("system");
  expect(JSON.stringify(r!.db.prepare("SELECT * FROM hub_room_posts").all())).not.toContain(input.text);
  expect((await r!.call(w.c, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.code).toBe("not-member");
});

it("keeps last-manager, member-only settings and all-mention restrictions distinct", async () => {
  const w = await world(), detail = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.id}`)).json;
  expect((await r!.call(w.a, "PATCH", `/hub/v1/rooms/${w.id}`, { name: "No" })).status).toBe(403);
  expect((await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`)).json.code).toBe("last-manager");
  expect((await r!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`, { role: "member" })).json.code).toBe("last-manager");
  expect((await r!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.id}`, { allMention: false })).status).toBe(200);
  expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "all", mentions: ["all"], idempotencyKey: randomUUID() })).json.code).toBe("all-mention-off");
  const a = detail.members.find((m: any) => m.name === "Alex");
  expect((await r!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.id}/members/${a.id}`, { role: "manager" })).status).toBe(200);
  expect((await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`)).status).toBe(200);
});

it("since-join history does not reappear on removal/re-add, while all-history is explicit", async () => {
  const w = await world();
  const old = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "before Cara", mentions: [], idempotencyKey: randomUUID() });
  const add = () => r!.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/members`, { kind: "person", id: personKeyString(w.cara) });
  expect((await add()).status).toBe(200);
  expect((await r!.call(w.c, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.some((m: any) => m.id === old.json.id)).toBe(false);
  const detail = (await r!.call(w.c, "GET", `/hub/v1/rooms/${w.id}`)).json;
  await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`);
  expect((await r!.call(w.c, "GET", `/hub/v1/rooms/${w.id}/messages`)).status).toBe(403);
  await r!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.id}`, { historyForNew: "all" }); await add();
  expect((await r!.call(w.c, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.some((m: any) => m.id === old.json.id)).toBe(true);
});

it("marks only an owned message read and keeps archived rooms readable but unsendable", async () => {
  const w = await world(), posted = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "hello", mentions: [], idempotencyKey: randomUUID() });
  expect((await r!.call(w.b, "POST", `/hub/v1/rooms/${w.id}/read`, { upTo: randomUUID() })).status).toBe(404);
  expect((await r!.call(w.b, "POST", `/hub/v1/rooms/${w.id}/read`, { upTo: posted.json.id })).status).toBe(200);
  expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).json.rooms[0].unread).toBe(0);
  await r!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.id}`, { archived: true });
  expect((await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).status).toBe(200);
  expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "late", mentions: [], idempotencyKey: randomUUID() })).json.code).toBe("archived");
});

it("required audit failure rolls back the room and every membership", async () => {
  r = await s3bRig(); const admin = await r.signIn("admin"); r.setAuditFails(true, "room.created");
  expect((await r.call(admin, "POST", "/hub/v1/rooms", { name: "Not saved", people: [], teams: [], groups: [], agents: [], assistant: false })).status).toBe(500);
  expect(r.db.prepare("SELECT count(*) AS n FROM hub_group_rooms").get()).toEqual({ n: 0 });
  expect(r.db.prepare("SELECT count(*) AS n FROM hub_room_members").get()).toEqual({ n: 0 });
});

it("emits named events only to current members, including a removal marker and no later room content", async () => {
  const w = await world(), stopB = new AbortController(), stopC = new AbortController();
  const timer = setTimeout(() => { stopB.abort(); stopC.abort(); }, 5000);
  const open = async (browser: typeof w.b, signal: AbortSignal) => {
    const res = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: browser.cookie }, signal });
    expect(res.status).toBe(200); const reader = res.body!.getReader(); let text = "";
    return { async until(needle: string) { while (!text.includes(needle)) { const chunk = await reader.read(); if (chunk.done) throw new Error("stream ended"); text += new TextDecoder().decode(chunk.value); } return text; } };
  };
  try {
    const b = await open(w.b, stopB.signal), c = await open(w.c, stopC.signal);
    await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "members only", mentions: [], idempotencyKey: randomUUID() });
    expect(await b.until("members only")).toContain("event: message.added");
    const own = await r!.call(w.admin, "POST", "/hub/v1/rooms", { name: "Other room", people: [personKeyString(w.bob), personKeyString(w.cara)] });
    await r!.call(w.admin, "POST", `/hub/v1/rooms/${own.json.room.id}/messages`, { text: "other marker", idempotencyKey: randomUUID() });
    expect(await c.until("other marker")).not.toContain("members only");
    const detail = (await r!.call(w.b, "GET", `/hub/v1/rooms/${w.id}`)).json;
    await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`);
    expect(await b.until('"removed":true')).toContain("event: room.changed");
    await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "after removal private", idempotencyKey: randomUUID() });
    await r!.call(w.admin, "POST", `/hub/v1/rooms/${own.json.room.id}/messages`, { text: "final marker", idempotencyKey: randomUUID() });
    expect(await b.until("final marker")).not.toContain("after removal private");
  } finally { clearTimeout(timer); stopB.abort(); stopC.abort(); }
});

async function openRoomStream(cookie: string, signal: AbortSignal, query = "?postUnread=1") {
  const response = await fetch(`${r!.base}/hub/v1/rooms/events${query}`, { headers: { Cookie: cookie }, signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let wire = "";
  return async (marker: string) => {
    while (!wire.includes(marker)) {
      const chunk = await reader.read();
      if (chunk.done) throw Error("stream ended");
      wire += decoder.decode(chunk.value, { stream: true });
    }
    return wire;
  };
}

it("sends a single combined post to opted-in listeners and the original two frames to older clients", async () => {
  const w = await world(), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 4000);
  try {
    const own = await openRoomStream(w.a.cookie, stop.signal), peer = await openRoomStream(w.b.cookie, stop.signal);
    const legacy = await openRoomStream(w.admin.cookie, stop.signal, "");
    const post = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "combined post", idempotencyKey: randomUUID() });
    expect(post.status).toBe(200);
    expect(await own('"unread":0')).toContain('"text":"combined post"');
    expect(await peer('"unread":1')).toContain('"text":"combined post"');
    expect(await legacy('"unread":1')).toMatch(/event: message\.added\ndata: [^\n]*"text":"combined post"[^\n]*\n\nevent: unread\.changed/);
    expect((await r!.call(w.b, "POST", `/hub/v1/rooms/${w.id}/read`, {})).status).toBe(200);
    expect((await peer('"unread":0')).match(/event: unread\.changed/g)).toHaveLength(1);
  } finally { clearTimeout(deadline); stop.abort(); }
});

it("rechecks a viewer's room membership after a held eligibility read during a burst", async () => {
  const w = await world(), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 4000);
  const detail = (await r!.call(w.b, "GET", `/hub/v1/rooms/${w.id}`)).json;
  const barrier = await r!.call(w.admin, "POST", "/hub/v1/rooms", { name: "Other room", people: [personKeyString(w.bob)] });
  const eligibility = r!.directory.checkEligibility.bind(r!.directory);
  let entered!: () => void, release!: () => void;
  const checking = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const post = (roomId: string, text: string) => r!.call(w.admin, "POST", `/hub/v1/rooms/${roomId}/messages`, { text, idempotencyKey: randomUUID() });
  try {
    const removed = await openRoomStream(w.b.cookie, stop.signal), member = await openRoomStream(w.a.cookie, stop.signal);
    r!.forgetEligibility("bob"); // M-4143: no kept answer, so the projection reads the directory
    r!.directory.checkEligibility = async key => {
      if (key.objectId === w.bob.objectId) { entered(); await held; }
      return eligibility(key);
    };
    const first = post(w.id, "private queued one");
    await Promise.race([checking, new Promise((_, reject) => stop.signal.addEventListener("abort", () => reject(Error("eligibility never started")), { once: true }))]);
    const pre = await Promise.all([first, post(w.id, "private queued two"), post(w.id, "private queued three")]);
    expect(pre.map(result => result.status)).toEqual([200, 200, 200]);
    expect((await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`)).status).toBe(200);
    expect((await post(w.id, "private after removal")).status).toBe(200);
    expect((await post(barrier.json.room.id, "final other room marker")).status).toBe(200);
    release();
    const wire = await removed("final other room marker");
    expect(wire).toContain('"removed":true');
    expect(wire).not.toContain("private ");
    expect(wire.split("\n").filter(line => line.includes(w.id))).toHaveLength(1);
    expect(await member("private after removal")).toContain("private queued one");
  } finally { release(); clearTimeout(deadline); stop.abort(); }
});

it("keeps queued posts below a rejoined viewer's floor off both stream formats", async () => {
  const w = await world(), rig = r!;
  const detail = (await rig.call(w.b, "GET", `/hub/v1/rooms/${w.id}`)).json;
  const stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 5000);
  const eligibility = rig.directory.checkEligibility.bind(rig.directory);
  let entered!: () => void, release!: () => void;
  const checking = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const post = (text: string) => rig.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text, idempotencyKey: randomUUID() });
  try {
    const combined = await openRoomStream(w.b.cookie, stop.signal);
    const legacy = await openRoomStream(w.b.cookie, stop.signal, "");
    let pending = 2;
    rig.forgetEligibility("bob"); // M-4143: no kept answer, so the projection reads the directory
    rig.directory.checkEligibility = async key => {
      if (key.objectId === w.bob.objectId && pending > 0) {
        if (--pending === 0) entered();
        await held;
      }
      return eligibility(key);
    };
    const old = await post("queued before rejoin");
    expect(old.status).toBe(200);
    await Promise.race([checking, new Promise((_, reject) => stop.signal.addEventListener("abort", () => reject(Error("eligibility never started")), { once: true }))]);
    rig.directory.checkEligibility = eligibility;
    expect((await rig.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`)).status).toBe(200);
    expect((await rig.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/members`, { kind: "person", id: personKeyString(w.bob) })).status).toBe(200);
    release();
    expect((await post("visible after rejoin")).status).toBe(200);
    const wires = await Promise.all([combined("visible after rejoin"), legacy("visible after rejoin")]);
    for (const wire of wires) {
      expect(wire).not.toContain(old.json.id);
      expect(wire).not.toContain("queued before rejoin");
    }
    const unread = `event: unread.changed\ndata: ${JSON.stringify({ roomId: w.id, unread: 0 })}\n\n`;
    expect(wires[0]).toContain(unread);
  } finally { release(); clearTimeout(deadline); stop.abort(); }
});

it("paces simultaneous group projections while every viewer still gets the post", async () => {
  const rig = r = await s3bRig();
  const admin = await rig.signIn("admin"), viewers = Array.from({ length: 18 }, (_, i) => rig.addPerson(`guest${i}`, `Guest ${i}`));
  const room = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "Projection budget", people: viewers.map(personKeyString) });
  expect(room.status).toBe(200);
  const eligibility = rig.directory.checkEligibility.bind(rig.directory);
  const subjects = new Set(viewers.map(viewer => viewer.objectId));
  const controllers = viewers.map(() => new AbortController());
  const stop = () => controllers.forEach(controller => controller.abort());
  const deadline = setTimeout(stop, 9000);
  const closed = new Map<string, Promise<void>>();
  const streams = [];
  let release = () => {};
  const post = (text: string) => rig.call(admin, "POST", `/hub/v1/rooms/${room.json.room.id}/messages`, { text, idempotencyKey: randomUUID() });
  try {
    rig.server.prependListener("request", (req, res) => {
      if (req.url?.startsWith("/hub/v1/rooms/events") && req.headers.cookie) {
        closed.set(req.headers.cookie, new Promise(resolve => res.once("close", resolve)));
      }
    });
    for (const [index, person] of viewers.entries()) {
      const viewer = await rig.signIn(`guest${index}`);
      const controller = controllers[index]!;
      streams.push({ person, viewer, controller, read: await openRoomStream(viewer.cookie, controller.signal) });
    }
    const holdWave = (onFirst?: (started: Set<string>) => void) => {
      const checked = new Set<string>();
      viewers.forEach((_, i) => rig.forgetEligibility(`guest${i}`)); // M-4143: no kept answer, so the projection reads the directory
      const held = new Promise<void>(resolve => { release = resolve; });
      rig.directory.checkEligibility = async key => {
        if (subjects.has(key.objectId)) {
          if (checked.size === 0) onFirst?.(checked);
          checked.add(key.objectId);
          await held;
        }
        return eligibility(key);
      };
      return checked;
    };
    let afterIo!: (starts: number) => void;
    const ioTurn = new Promise<number>(resolve => { afterIo = resolve; });
    const first = holdWave(started => setImmediate(() => afterIo(started.size)));
    expect((await post("every stream")).status).toBe(200);
    // An I/O turn queued by the first check runs within two start batches,
    // even when every viewer is queued and holding its physical slot.
    expect(await ioTurn).toBeLessThanOrEqual(8);
    await expect.poll(() => first.size).toBe(16);
    release();
    const frames = await Promise.all(streams.map(stream => stream.read("every stream")));
    expect(frames.every(wire => wire.includes('"unread":1'))).toBe(true);
    expect(first.size).toBe(18);

    const second = holdWave();
    expect((await post("while two listeners close")).status).toBe(200);
    await expect.poll(() => second.size).toBe(16);
    const waiting = streams.filter(stream => !second.has(stream.person.objectId));
    const remaining = streams.filter(stream => second.has(stream.person.objectId));
    expect(waiting).toHaveLength(2);
    await Promise.all(waiting.map(async stream => {
      const ended = closed.get(stream.viewer.cookie);
      expect(ended).toBeDefined();
      stream.controller.abort();
      await ended;
    }));
    release();
    await Promise.all(remaining.map(stream => stream.read("while two listeners close")));
    expect(second.size).toBe(16);

    const third = holdWave();
    expect((await post("full capacity again")).status).toBe(200);
    await expect.poll(() => third.size).toBe(16);
    release();
    await Promise.all(remaining.map(stream => stream.read("full capacity again")));
  } finally { release(); clearTimeout(deadline); stop(); }
}, 12_000);

it("retains room membership, history and unread across an HTTP remount", async () => {
  const w = await world();
  const posted = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "retained", idempotencyKey: randomUUID() });
  await r!.restartHttp();
  expect((await r!.call(w.b, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.at(-1).id).toBe(posted.json.id);
  expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).json.rooms[0].unread).toBe(1);
});

it.each([{ version: "3", enrolment: true }, { version: "2", enrolment: false }, { version: "3", enrolment: false }])("the single rooms stream includes initial notices and updates: %j", async ({ version, enrolment }) => {
  r = await s3bRig(); const admin = await r.signIn("admin");
  HUB_PAIRING_NOTICES_MIGRATION.up(r.db);
  const notices = new HubPairingNotices({ db: r.db, store: r.store, administrator: r.admin, directory: r.directory,
    audit: { appendInTransaction(record, db) { db.prepare("INSERT INTO audit_rows VALUES(?)").run(JSON.stringify(record)); return record; } },
    current: () => r!.httpDeps.current().serverEnabled(), transport: () => null });
  // Availability-only marker: no company-join method is called by these room/notices routes.
  if (enrolment) r.httpDeps.companyJoin = {} as never;
  r.httpDeps.pairingNotices = notices; await r.restartHttp();
  const seed = (source: "manual" | "code" = "manual") => {
    const id = randomUUID(), fleetId = randomUUID(), body = { id, fleetId, generation: 1, label: "Fleet", at: 123, source, ...(source === "code" ? { codeId: randomUUID() } : {}), revoked: true };
    r!.db.transaction(() => {
      r!.db.prepare("INSERT INTO hub_pairing_notices VALUES(?,?,?,?,?,?)").run(id, fleetId, 1, personKeyString(r!.admin), "another-session", JSON.stringify(body));
      r!.db.prepare("INSERT INTO hub_pairing_notice_targets VALUES(?,'person',?,'queued')").run(id, personKeyString(r!.admin));
    }).immediate(); return id;
  };
  const initial = seed(), code = seed("code"), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 3000);
  try {
    const response = await fetch(`${r.base}/hub/v1/rooms/events?notices=${version}`, { headers: { Cookie: admin.cookie }, signal: stop.signal }), reader = response.body!.getReader();
    expect(response.status).toBe(200); let events = "";
    const until = async (id: string) => { while (!events.includes(id)) { const chunk = await reader.read(); if (chunk.done) throw new Error("stream ended"); events += new TextDecoder().decode(chunk.value); } };
    await until("\n\n"); expect(events).toContain("event: notices"); await until(initial);
    if (version === "3" && enrolment) expect(events).toContain(code); else expect(events).not.toContain(code);
    const update = seed(); notices.committed(); await until(update);
    expect(events.match(/event: notices/g)).toHaveLength(2);
  } finally { clearTimeout(deadline); stop.abort(); notices.close(); }
});

it.each(["", "?notices=invalid"])("rooms streams without a valid notices parameter send only room events: %s", async suffix => {
  const w = await world(), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 3000);
  HUB_PAIRING_NOTICES_MIGRATION.up(r!.db);
  const notices = new HubPairingNotices({ db: r!.db, store: r!.store, administrator: r!.admin, directory: r!.directory,
    audit: { appendInTransaction(record, db) { db.prepare("INSERT INTO audit_rows VALUES(?)").run(JSON.stringify(record)); return record; } },
    current: () => r!.httpDeps.current().serverEnabled(), transport: () => null });
  r!.httpDeps.pairingNotices = notices; await r!.restartHttp();
  const noticeId = randomUUID(), fleetId = randomUUID();
  r!.db.prepare("INSERT INTO hub_pairing_notices VALUES(?,?,?,?,?,?)").run(noticeId, fleetId, 1, personKeyString(w.alex), "another-session",
    JSON.stringify({ id: noticeId, fleetId, generation: 1, label: "Other notice", at: 123, source: "manual", revoked: true }));
  r!.db.prepare("INSERT INTO hub_pairing_notice_targets VALUES(?,'person',?,'queued')").run(noticeId, personKeyString(w.alex));
  try {
    const response = await fetch(`${r!.base}/hub/v1/rooms/events${suffix}`, { headers: { Cookie: w.a.cookie }, signal: stop.signal }), reader = response.body!.getReader();
    notices.committed();
    await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "room-only marker", idempotencyKey: randomUUID() });
    let text = ""; while (!text.includes("room-only marker")) { const chunk = await reader.read(); if (chunk.done) throw new Error("stream ended"); text += new TextDecoder().decode(chunk.value); }
    expect(text).not.toContain("event: notices");
  } finally { clearTimeout(deadline); stop.abort(); notices.close(); }
});

it("unrelated room traffic does not fill a viewer's SSE queue behind a held eligibility read", async () => {
  const w = await world();
  const own = await r!.call(w.admin, "POST", "/hub/v1/rooms", { name: "Cara room", people: [personKeyString(w.cara)] });
  const stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 5000);
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  const eligibility = r!.directory.checkEligibility.bind(r!.directory); let holding = true;
  try {
    const response = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: w.c.cookie }, signal: stop.signal }), reader = response.body!.getReader();
    r!.directory.checkEligibility = async key => { if (holding && key.objectId === w.cara.objectId) await held; return eligibility(key); };
    for (let n = 0; n < 40; n++) expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: `unrelated-${n}`, idempotencyKey: randomUUID() })).status).toBe(200);
    holding = false; release();
    await r!.call(w.admin, "POST", `/hub/v1/rooms/${own.json.room.id}/messages`, { text: "own final marker", idempotencyKey: randomUUID() });
    let text = ""; while (!text.includes("own final marker")) { const chunk = await reader.read(); if (chunk.done) throw new Error("stream ended"); text += new TextDecoder().decode(chunk.value); }
    expect(text).not.toContain("unrelated-");
  } finally { holding = false; release(); clearTimeout(deadline); stop.abort(); }
});

it.each([false, true])("room streams retry temporary read contention and bound persistent overload: %s", async persistent => {
  const w = await world(), own = await r!.call(w.admin, "POST", "/hub/v1/rooms", { name: "Cara stream", people: [personKeyString(w.cara)] });
  const stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 3000);
  try {
    const response = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: w.c.cookie }, signal: stop.signal }), reader = response.body!.getReader();
    r!.forgetEligibility("cara"); // M-4143: no kept answer, so the projection reads the directory
    const eligibility = r!.directory.checkEligibility.bind(r!.directory); let overloads = 0;
    r!.directory.checkEligibility = async key => {
      if (key.objectId === w.cara.objectId && (persistent || overloads === 0)) { overloads++; throw new HubGroupReadOverload(); }
      return eligibility(key);
    };
    await r!.call(w.admin, "POST", `/hub/v1/rooms/${own.json.room.id}/messages`, { text: "after temporary contention", idempotencyKey: randomUUID() });
    let text = "", ended = false;
    while (!text.includes("after temporary contention")) { const chunk = await reader.read(); if (chunk.done) { ended = true; break; } text += new TextDecoder().decode(chunk.value); }
    if (persistent) { expect(ended).toBe(true); expect(overloads).toBe(4); }
    else {
      expect(ended).toBe(false); expect(overloads).toBe(1);
      await r!.call(w.admin, "POST", `/hub/v1/rooms/${own.json.room.id}/messages`, { text: "same stream stays live", idempotencyKey: randomUUID() });
      while (!text.includes("same stream stays live")) { const chunk = await reader.read(); if (chunk.done) throw Error("stream ended after recovery"); text += new TextDecoder().decode(chunk.value); }
    }
  } finally { clearTimeout(deadline); stop.abort(); }
});

it("keeps direct-chat grants, receipts and old history shapes alongside seam-1 messages", async () => {
  r = await s3bRig(); const owner = r.addPerson("owner", "Owner"), alex = r.addPerson("alex", "Alex"), fleetId = randomUUID(), exposureId = randomUUID();
  const link = r.link(fleetId, owner); await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner,
    displayName: "Probe", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("owner"), a = await r.signIn("alex");
  const grant = await r.call(o, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login: "alex", days: 7 });
  const opened = await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.json.grant.id }), id = opened.json.room.id;
  const key = randomUUID(), ask = await r.call(a, "POST", `/hub/v1/rooms/${id}/messages`, { text: "Direct question", mentions: [], idempotencyKey: key });
  expect(ask.json).toMatchObject({ id: ask.json.receipt.messageId, text: "Direct question", idempotencyKey: key, receipt: { stage: "queued" } });
  const list = (await r.call(a, "GET", "/hub/v1/rooms?v=2")).json;
  expect(list.rooms[0]).toMatchObject({ id, kind: "direct", name: "Probe", exposureId, agent: { presence: "idle" } });
  const detail = (await r.call(a, "GET", `/hub/v1/rooms/${id}`)).json;
  expect(detail.me.id).toBe(personKeyString(alex)); expect(detail.members[1].canAsk).toBe(true);
  const page = (await r.call(a, "GET", `/hub/v1/rooms/${id}/messages`)).json;
  // M-3596: the open question's answer row (no text yet) rides along: queued, nobody ahead, until the agent is handed it.
  expect(page).toMatchObject({ messages: [{ id: ask.json.id, text: "Direct question" }, { id: `${ask.json.id}:answer`, answerTo: ask.json.id, text: "", stage: "queued", ahead: 0 }],
    entries: [{ messageId: ask.json.id, question: "Direct question", ahead: 0 }], more: false });
  expect((await r.call(a, "POST", `/hub/v1/rooms/${id}/read`, { upTo: ask.json.id })).status).toBe(200);
  const stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 5000);
  try {
    const stream = await fetch(`${r.base}/hub/v1/rooms/events`, { headers: { Cookie: a.cookie }, signal: stop.signal }), reader = stream.body!.getReader();
    const text = "Agent reply", answerId = randomUUID(), digest = createHash("sha256").update(text).digest("hex");
    const release = await r.http.receive(r.frame("authorize.request", { messageId: ask.json.id, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest: digest } }, link) as never, link) as any;
    expect(release.payload.ok).toBe(true);
    await r.http.receive(r.frame("answer", { messageId: ask.json.id, answerId, text, contentDigest: digest, releaseLease: release.payload.lease }, link) as never, link);
    let events = ""; while (!events.includes(text)) { const chunk = await reader.read(); expect(chunk.done).toBe(false); events += new TextDecoder().decode(chunk.value); }
    expect(events).toContain("event: message.added");
    expect((await r.call(a, "GET", "/hub/v1/rooms?v=2")).json.rooms[0].unread).toBe(1);
    expect((await r.call(a, "POST", `/hub/v1/rooms/${id}/read`, { upTo: `${ask.json.id}:answer` })).status).toBe(200);
    expect((await r.call(a, "GET", "/hub/v1/rooms?v=2")).json.rooms[0].unread).toBe(0);
    const latest = (await r.call(a, "GET", `/hub/v1/rooms/${id}/messages?limit=1`)).json;
    expect(latest).toMatchObject({ messages: [{ text }], more: true });
    expect((await r.call(a, "GET", `/hub/v1/rooms/${id}/messages?before=${latest.messages[0].id}&limit=1`)).json.messages[0].text).toBe("Direct question");
  } finally { clearTimeout(deadline); stop.abort(); }
  await r.call(o, "DELETE", `/hub/v1/grants/${grant.json.grant.id}?revision=1`);
  expect((await r.call(a, "GET", `/hub/v1/rooms/${id}/messages`)).status).toBe(403);
});
