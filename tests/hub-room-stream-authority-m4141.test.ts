import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HUB_ELIGIBILITY_STALE_MS } from "../src/hub/http/core.js";
import { createRoomStreamAuthority, installRoomStreamTriggers, sqliteRoomStreamVersion } from "../src/hub/http/stream-authority.js";
import { HUB_DIRECTORY_SETTINGS_MIGRATION } from "../src/hub/settings-directory-decision.js";
import { HUB_WEB_ADDRESS_MIGRATION } from "../src/hub/settings-web-address-decision.js";
import { HUB_MEMBER_ADDRESS_MIGRATION } from "../src/hub/settings-member-address-decision.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { personKeyString } from "../src/hub/identity.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

function migrateMountHeads(db: Database.Database): void {
  for (const migration of [HUB_DIRECTORY_SETTINGS_MIGRATION, HUB_WEB_ADDRESS_MIGRATION, HUB_MEMBER_ADDRESS_MIGRATION]) {
    migration.up(db);
  }
}

// Only standalone cursor blocks differ. Keep the entire dispatched wire byte comparison.
const withoutIds = (wire: string) => wire.replace(/^id: [a-f0-9-]{36}\n\n/gm, "");

async function openStream(base: string, cookie: string, signal: AbortSignal, last?: string) {
  const response = await fetch(base + "/hub/v1/rooms/events?postUnread=1", { headers: { Cookie: cookie, ...(last ? { "Last-Event-ID": last } : {}) }, signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  let wire = "";
  return {
    async until(marker: string) {
      while (!wire.includes(marker)) {
        const next = await reader.read();
        if (next.done) throw Error("Stream ended before marker");
        wire += new TextDecoder().decode(next.value);
      }
      return wire;
    },
    async remaining() {
      for (;;) {
        const next = await reader.read();
        if (next.done) return wire;
        wire += new TextDecoder().decode(next.value);
      }
    },
  };
}

async function mountAuthority(hub: Awaited<ReturnType<typeof s3bRig>>, now = Date.now) {
  migrateMountHeads(hub.db);
  const authority = createRoomStreamAuthority({ dataVersion: sqliteRoomStreamVersion(hub.db),
    now, held: () => true, retired: vi.fn() });
  expect(installRoomStreamTriggers(hub.db, authority)).toBe(true);
  hub.httpDeps.roomStreamAuthority = () => authority;
  await hub.restartHttp();
  return authority;
}

const proof = { person: "alice", session: "a", rooms: new Set(["room"]), deadline: 200 };

function rig() {
  let now = 100;
  const retired = vi.fn(), held = vi.fn(() => true), version = vi.fn<() => unknown>(() => 1);
  const authority = createRoomStreamAuthority({ dataVersion: version, now: () => now, held, retired });
  return { authority, retired, held, version, setTime: (value: number) => { now = value; } };
}

describe("mounted room stream authority", () => {
  it("fences a queued frame in the invalidating turn and rejects proofs that span it", async () => {
    const { authority } = rig();
    const disconnect = vi.fn();
    const before = authority.beginProof()!;
    const alice = authority.enroll(before, proof, disconnect)!;
    const bob = authority.enroll(before, { ...proof, person: "bob", session: "b" }, vi.fn())!;
    authority.invalidate("person", "alice");
    expect(alice.current()).toBe(false);
    expect(bob.current()).toBe(true);
    expect(disconnect).not.toHaveBeenCalled();
    expect(authority.enroll(before, proof, disconnect)).toBeNull();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(authority.enroll(authority.beginProof()!, proof, vi.fn())?.current()).toBe(true);
  });

  it("renews the session proof without extending a direct proof past the owner's eligibility deadline", () => {
    const { authority, setTime } = rig();
    const start = authority.beginProof()!;
    const session = authority.enroll(start, proof, vi.fn())!;
    const direct = authority.enroll(start, { ...proof,
      direct: { room: "direct", grant: "g", exposure: "e", owner: "bob" } }, vi.fn())!;
    setTime(proof.deadline - 1);
    expect(direct.current()).toBe(true);
    session.renew(300);
    direct.renew(300);
    setTime(proof.deadline);
    expect(session.current()).toBe(true);
    expect(direct.current()).toBe(false);
  });

  it("refuses at the exact deadline and retires all streams after clock setback", () => {
    const { authority, retired, setTime } = rig();
    const alice = authority.enroll(authority.beginProof()!, proof, vi.fn())!;
    const bob = authority.enroll(authority.beginProof()!, { ...proof, deadline: 300 }, vi.fn())!;
    setTime(200);
    expect(alice.current()).toBe(false);
    expect(bob.current()).toBe(true);
    setTime(199);
    expect(bob.current()).toBe(false);
    expect(authority.beginProof()).toBeNull();
    expect(retired).toHaveBeenCalledExactlyOnceWith("clock");
  });

  it("retires an enrolled stream when the owner lease goes away", () => {
    const { authority, held, retired } = rig();
    const stream = authority.enroll(authority.beginProof()!, proof, vi.fn())!;
    expect(stream.current()).toBe(true);
    held.mockReturnValue(false);
    expect(stream.current()).toBe(false);
    expect(retired).toHaveBeenCalledExactlyOnceWith("owner");
    held.mockReturnValue(true);
    expect(authority.beginProof()).toBeNull();
  });

  it("retires queued work after a bad sample and leaves reconnect on the fresh path", () => {
    const { authority, version, retired } = rig();
    const queued = authority.enroll(authority.beginProof()!, proof, vi.fn())!;
    version.mockImplementationOnce(() => { throw Error("read failed"); });
    expect(queued.current()).toBe(false);
    expect(authority.beginProof()).toBeNull();
    expect(retired).toHaveBeenCalledExactlyOnceWith("foreign-write");
  });

  it("keeps the version after an owner commit and drops queued frames after another connection commits", () => {
    const directory = mkdtempSync(join(tmpdir(), "hub-stream-authority-"));
    const path = join(directory, "authority.db");
    const owner = new Database(path);
    const foreign = new Database(path);
    try {
      owner.pragma("journal_mode = WAL");
      owner.exec("CREATE TABLE authority (id INTEGER PRIMARY KEY)");
      const sample = sqliteRoomStreamVersion(owner);
      const enrolled = sample();
      const retired = vi.fn();
      const authority = createRoomStreamAuthority({ dataVersion: sample, now: () => 100, held: () => true, retired });
      const queued = authority.enroll(authority.beginProof()!, proof, vi.fn())!;
      owner.exec("INSERT INTO authority VALUES (1)");
      expect(sample()).toBe(enrolled);
      expect(queued.current()).toBe(true);
      foreign.exec("DELETE FROM authority");
      expect(sample()).not.toBe(enrolled);
      expect(queued.current()).toBe(false);
      expect(retired).toHaveBeenCalledExactlyOnceWith("foreign-write");
    } finally {
      foreign.close();
      owner.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

it("installs only the classified schema and observes both sides of REPLACE", async () => {
  const hub = await s3bRig({ realAudit: true });
  try {
    const { db } = hub;
    migrateMountHeads(db);
    const { authority } = rig();
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(installRoomStreamTriggers(db, authority)).toBe(true);
    db.prepare("INSERT INTO hub_group_rooms(id,name,created_by,created_at) VALUES ('room','R','alice',1)").run();
    db.prepare(`INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence)
      VALUES ('row','room','person','alice','member',0)`).run();
    const alice = authority.enroll(authority.beginProof()!, proof, vi.fn())!;
    const bob = authority.enroll(authority.beginProof()!, { ...proof, person: "bob", session: "b" }, vi.fn())!;
    db.prepare("UPDATE hub_room_members SET read_sequence=1 WHERE id='row'").run();
    expect(alice.current()).toBe(true);
    db.prepare(`REPLACE INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence)
      VALUES ('row','room','person','bob','member',1)`).run();
    expect(alice.current()).toBe(false);
    expect(bob.current()).toBe(false);
  } finally { await hub.close(); }
});

it("closes a mounted stream on membership removal and reopens at the new history floor", async () => {
  const hub = await s3bRig({ realAudit: true });
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 4000);
  try {
    await mountAuthority(hub);
    const person = personKeyString(hub.addPerson("viewer", "Viewer"));
    const [admin, viewer] = await Promise.all([hub.signIn("admin"), hub.signIn("viewer")]);
    const room = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Private", people: [person] })).json.room.id;
    const post = (text: string) => hub.call(admin, "POST", `/hub/v1/rooms/${room}/messages`, { text, idempotencyKey: randomUUID() });
    const open = () => openStream(hub.base, viewer.cookie, abort.signal);
    const stream = await open();
    expect((await post("visible before removal")).status).toBe(200);
    expect(await stream.until("visible before removal")).toContain("event: message.added");
    const member = (await hub.call(viewer, "GET", `/hub/v1/rooms/${room}`)).json.me.id;
    expect((await hub.call(admin, "DELETE", `/hub/v1/rooms/${room}/members/${member}`)).status).toBe(200);
    expect((await post("absent private interval")).status).toBe(200);
    expect(await stream.remaining()).not.toContain("absent private interval");
    expect((await hub.call(admin, "POST", `/hub/v1/rooms/${room}/members`, { kind: "person", id: person })).status).toBe(200);
    const reopened = await open();
    expect((await post("visible after rejoin")).status).toBe(200);
    expect(await reopened.until("visible after rejoin")).not.toContain("absent private interval");
    expect(JSON.stringify((await hub.call(viewer, "GET", `/hub/v1/rooms/${room}/messages`)).json)).not.toContain("absent private interval");
  } finally { abort.abort(); clearTimeout(timeout); await hub.close(); }
});

it("retires queued work after a second process commits", () => {
  const directory = mkdtempSync(join(tmpdir(), "hub-stream-child-"));
  const path = join(directory, "authority.db");
  const db = new Database(path);
  try {
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE authority (id INTEGER PRIMARY KEY); INSERT INTO authority VALUES (1)");
    const retired = vi.fn();
    const authority = createRoomStreamAuthority({ dataVersion: sqliteRoomStreamVersion(db),
      now: () => 100, held: () => true, retired });
    const queued = authority.enroll(authority.beginProof()!, proof, vi.fn())!;
    const modulePath = createRequire(import.meta.url).resolve("better-sqlite3");
    const child = spawnSync(process.execPath, ["-e",
      "const db = new (require(process.argv[1]))(process.argv[2]); db.exec('DELETE FROM authority'); db.close();",
      modulePath, path], { encoding: "utf8", timeout: 5000 });
    expect(child.status, child.stderr).toBe(0);
    expect(queued.current()).toBe(false);
    expect(retired).toHaveBeenCalledExactlyOnceWith("foreign-write");
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("refuses an unclassified schema and installs a complete TEMP matrix on the next mount", async () => {
  const hub = await s3bRig({ realAudit: true });
  try {
    migrateMountHeads(hub.db);
    hub.db.exec("ALTER TABLE hub_sessions ADD COLUMN future_authority TEXT");
    expect(installRoomStreamTriggers(hub.db, rig().authority)).toBe(false);
    expect(hub.db.prepare("SELECT name FROM sqlite_temp_master WHERE type='trigger' AND name GLOB 'agend_stream_*'").all()).toEqual([]);
    hub.db.exec("ALTER TABLE hub_sessions DROP COLUMN future_authority");
    expect(installRoomStreamTriggers(hub.db, rig().authority)).toBe(true);
  } finally { await hub.close(); }
});

it("fences session, directory and content changes with the production table matrix", async () => {
  const hub = await s3bRig({ realAudit: true });
  try {
    migrateMountHeads(hub.db);
    const { db } = hub;
    const { authority } = rig();
    expect(installRoomStreamTriggers(db, authority)).toBe(true);
    const person = personKeyString(hub.addPerson("viewer"));
    expect((await hub.signIn("viewer")).status).toBe(200);
    const { id: session } = db.prepare("SELECT id FROM hub_sessions WHERE person=?").get(person) as { id: string };
    const open = () => authority.enroll(authority.beginProof()!, { ...proof, person, session }, vi.fn())!;
    const current = open();
    db.prepare("UPDATE hub_people SET last_checked_at=last_checked_at+1 WHERE person=?").run(person);
    db.prepare("UPDATE hub_sessions SET seen_at=seen_at+1 WHERE id=?").run(session);
    expect(current.current()).toBe(true);
    db.prepare("UPDATE hub_sessions SET seen_at=seen_at-1 WHERE id=?").run(session);
    expect(current.current()).toBe(false);
    const observed = open();
    db.prepare("UPDATE hub_people SET status='unknown' WHERE person=?").run(person);
    expect(observed.current()).toBe(false);
    const activeAgain = open();
    db.prepare("UPDATE hub_sessions SET state='ended' WHERE id=?").run(session);
    expect(activeAgain.current()).toBe(false);
    const afterEpoch = open();
    db.exec("UPDATE hub_directory_epoch SET epoch=epoch+1");
    expect(afterEpoch.current()).toBe(false);
    const expired = open();
    db.exec("INSERT INTO hub_session_limits VALUES (1,60,15,1,1)");
    expect(expired.current()).toBe(false);
    db.exec("INSERT INTO hub_audit_content VALUES ('queued','bound',x'00',x'00',1)");
    const payload = open();
    db.exec("DELETE FROM hub_audit_content WHERE ref='queued'");
    expect(payload.current()).toBe(false);
    for (const table of ["hub_web_address_head", "hub_member_address_head", "hub_settings_head"]) {
      const stream = open();
      db.exec(`DELETE FROM ${table}`);
      expect(stream.current(), table).toBe(false);
    }
  } finally { await hub.close(); }
});

it("invalidates immediately and yields between batches of socket closes", async () => {
  const { authority } = rig();
  const disconnect = vi.fn();
  const streams = Array.from({ length: 20 }, () => authority.enroll(authority.beginProof()!, proof, disconnect)!);
  authority.invalidate("all");
  expect(streams.every(stream => !stream.current())).toBe(true);
  expect(disconnect).not.toHaveBeenCalled();
  streams[19]!.release();
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(disconnect).toHaveBeenCalledTimes(8);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(disconnect).toHaveBeenCalledTimes(16);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(disconnect).toHaveBeenCalledTimes(19);
});

it("drops a frame queued before its viewer loses eligibility and delivers it to another current viewer", async () => {
  const hub = await s3bRig({ realAudit: true });
  const signal = AbortSignal.timeout(5000);
  try {
    await mountAuthority(hub);
    const people = ["one", "two"].map(login => personKeyString(hub.addPerson(login)));
    const [admin, one, two] = await Promise.all(["admin", "one", "two"].map(login => hub.signIn(login)));
    const room = (await hub.call(admin!, "POST", "/hub/v1/rooms", { name: "Queued", people })).json.room.id;
    const path = `/hub/v1/rooms/${room}/messages`;
    const [oneStream, twoStream] = await Promise.all([
      openStream(hub.base, one!.cookie, signal), openStream(hub.base, two!.cookie, signal),
    ]);
    await Promise.all([oneStream.until(": connected"), twoStream.until(": connected")]);
    hub.server.prependOnceListener("request", (req, res) => {
      expect(req.url).toBe(path);
      const end = res.end;
      res.end = function (...args: unknown[]) {
        // The route just queued its event. Invalidate before timers run projection.
        hub.db.prepare("UPDATE hub_people SET status='disabled' WHERE person=?").run(people[0]);
        return Reflect.apply(end, res, args);
      } as typeof end;
    });
    const text = "Not for the revoked stream";
    expect((await hub.call(admin!, "POST", path, { text, idempotencyKey: randomUUID() })).status).toBe(200);
    expect(await twoStream.until(text)).toContain("event: message.added");
    expect(await oneStream.remaining()).not.toContain(text);
  } finally { await hub.close(); }
});

it("retires a stream at socket backpressure and drops its following frames", async () => {
  const hub = await s3bRig({ realAudit: true });
  const signal = AbortSignal.timeout(5000);
  try {
    await mountAuthority(hub);
    const person = personKeyString(hub.addPerson("viewer"));
    const [admin, viewer] = await Promise.all([hub.signIn("admin"), hub.signIn("viewer")]);
    const others = Array.from({ length: 6 }, (_, i) => "fanout" + i);
    const people = [person, ...others.map(login => personKeyString(hub.addPerson(login)))];
    const room = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Full socket", people })).json.room.id;
    const readers = [];
    for (const login of others) readers.push(await openStream(hub.base, (await hub.signIn(login)).cookie, signal));
    let writes = 0;
    hub.server.prependOnceListener("request", (_req, res) => {
      const write = res.write;
      res.write = function (chunk: unknown, ...args: unknown[]) {
        const accepted = Reflect.apply(write, res, [chunk, ...args]);
        if (typeof chunk === "string" && chunk.startsWith("event: message.added")) { writes++; return false; }
        return accepted;
      } as typeof write;
    });
    const stream = await openStream(hub.base, viewer.cookie, signal);
    await stream.until(": connected");
    const sibling = await openStream(hub.base, viewer.cookie, signal);
    const sender = await openStream(hub.base, admin.cookie, signal);
    const encoded = vi.spyOn(JSON, "stringify");
    try {
      const path = `/hub/v1/rooms/${room}/messages`;
      for (const text of ["Last accepted frame", "Must never be written"]) {
        expect((await hub.call(admin, "POST", path, { text, idempotencyKey: randomUUID() })).status).toBe(200);
      }
      const tail = await stream.remaining();
      expect(tail).toContain("Last accepted frame");
      expect(tail).not.toContain("Must never be written");
      expect(writes).toBe(1);
      const delivered = await sibling.until("Must never be written");
      expect(delivered.indexOf("Last accepted frame")).toBeGreaterThan(-1);
      expect(delivered.indexOf("Last accepted frame")).toBeLessThan(delivered.indexOf("Must never be written"));
      expect(delivered).toContain('"unread":2');
      expect(await sender.until("Must never be written")).toContain('"unread":0');
      for (const reader of readers) expect(await reader.until("Must never be written")).toContain('"unread":2');
      expect(encoded.mock.calls.filter(([v]) => v?.message?.text === "Last accepted frame" && v?.roomId === room)).toHaveLength(1);
    } finally { encoded.mockRestore(); }
  } finally { await hub.close(); }
});

it("drops a fast proof if membership changes while stream-open eligibility awaits", async () => {
  const hub = await s3bRig({ realAudit: true });
  const signal = AbortSignal.timeout(5000);
  const check = hub.directory.checkEligibility.bind(hub.directory);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const checking = new Promise<void>(resolve => { entered = resolve; });
  try {
    const authority = await mountAuthority(hub);
    const enrolled = vi.spyOn(authority, "enroll");
    const viewerKey = hub.addPerson("viewer"), person = personKeyString(viewerKey);
    const [admin, viewer] = await Promise.all([hub.signIn("admin"), hub.signIn("viewer")]);
    const room = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Private", people: [person] })).json.room.id;
    hub.forgetEligibility("viewer");
    hub.directory.checkEligibility = async key => {
      if (key.objectId === viewerKey.objectId) { entered(); await held; }
      return check(key);
    };
    const pending = openStream(hub.base, viewer.cookie, signal);
    void pending.catch(() => {});
    await Promise.race([checking, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(Error("Eligibility read did not start")), { once: true }))]);
    hub.db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND subject=?").run(room, person);
    release();
    const stream = await pending;
    await stream.until(": connected");
    expect(enrolled).toHaveReturnedWith(null);
    expect((await hub.call(viewer, "GET", `/hub/v1/rooms/${room}/messages`)).status).toBe(403);
  } finally { release(); hub.directory.checkEligibility = check; await hub.close(); }
});

it("closes a viewer's 64-entry queue on overflow and abort releases its subscription", async () => {
  const hub = await s3bRig({ realAudit: true });
  const external = AbortSignal.timeout(5000);
  const browser = new AbortController();
  const original = HubGroupRooms.prototype.subscribe;
  const listeners = new Set<Parameters<typeof original>[1]>();
  const subscribe = vi.spyOn(HubGroupRooms.prototype, "subscribe").mockImplementation(function (this: HubGroupRooms, person, listener) {
    listeners.add(listener);
    const off = original.call(this, person, listener);
    return () => { listeners.delete(listener); off(); };
  });
  try {
    await mountAuthority(hub);
    const admin = await hub.signIn("admin");
    const open = () => openStream(hub.base, admin.cookie, AbortSignal.any([external, browser.signal]));
    const stream = await open();
    expect(listeners.size).toBe(1);
    const send = listeners.values().next().value!;
    for (let i = 0; i < 64; i++) send({ type: "member.changed", roomId: randomUUID(), data: {} });
    expect(listeners.size).toBe(1);
    send({ type: "member.changed", roomId: randomUUID(), data: {} });
    expect(listeners.size).toBe(0);
    expect(await stream.remaining()).not.toContain("event: member.changed");
    const next = await open();
    await next.until(": connected");
    browser.abort();
    await vi.waitFor(() => expect(listeners.size).toBe(0));
  } finally { browser.abort(); subscribe.mockRestore(); await hub.close(); }
});

it("projects the same posted and read frames as the fresh path for an admitted viewer", async () => {
  const hub = await s3bRig({ realAudit: true });
  const signal = AbortSignal.timeout(5000);
  try {
    const authority = await mountAuthority(hub);
    const person = personKeyString(hub.addPerson("viewer"));
    const [admin, viewer] = await Promise.all([hub.signIn("admin"), hub.signIn("viewer")]);
    const room = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Shadow", people: [person] })).json.room.id;
    const fast = await openStream(hub.base, viewer.cookie, signal);
    hub.httpDeps.roomStreamAuthority = () => undefined;
    const fresh = await openStream(hub.base, viewer.cookie, signal);
    hub.httpDeps.roomStreamAuthority = () => authority;
    const text = "Same authorized post";
    const path = `/hub/v1/rooms/${room}`;
    expect((await hub.call(admin, "POST", path + "/messages", { text, idempotencyKey: randomUUID() })).status).toBe(200);
    const [fastPost, freshPost] = await Promise.all([fast.until(text), fresh.until(text)]);
    expect(withoutIds(fastPost)).toBe(withoutIds(freshPost));
    expect((await hub.call(viewer, "POST", path + "/read", {})).status).toBe(200);
    const [fastRead, freshRead] = await Promise.all([fast.until('"unread":0'), fresh.until('"unread":0')]);
    expect(withoutIds(fastRead)).toBe(withoutIds(freshRead));
  } finally { await hub.close(); }
});

it("fences the affected room's proof when a queued post changes content or is deleted", async () => {
  const hub = await s3bRig({ realAudit: true });
  try {
    const authority = await mountAuthority(hub);
    const admin = await hub.signIn("admin");
    const room = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Affected room" })).json.room.id as string;
    const otherRoom = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Other room" })).json.room.id as string;
    const post = await hub.call(admin, "POST", `/hub/v1/rooms/${room}/messages`,
      { text: "Pending announcement", idempotencyKey: randomUUID() });
    expect(post.status).toBe(200);
    const open = (id: string) => authority.enroll(authority.beginProof()!,
      { ...proof, rooms: new Set([id]), deadline: Date.now() + 5000 }, vi.fn())!;
    const queued = open(room), unrelated = open(otherRoom);
    expect(queued.current()).toBe(true);
    expect(hub.db.prepare("UPDATE hub_room_posts SET content_ref=? WHERE id=?")
      .run("other-content-reference", post.json.id).changes).toBe(1);
    expect(queued.current()).toBe(false);
    expect(unrelated.current()).toBe(true);
    const pendingRemoval = open(room);
    expect(pendingRemoval.current()).toBe(true);
    hub.db.transaction(() => {
      hub.db.prepare("DELETE FROM hub_room_post_lineage WHERE post_id=?").run(post.json.id);
      expect(hub.db.prepare("DELETE FROM hub_room_posts WHERE id=?").run(post.json.id).changes).toBe(1);
    })();
    expect(pendingRemoval.current()).toBe(false);
    expect(unrelated.current()).toBe(true);
  } finally { await hub.close(); }
});

it("closes a passive stream exactly when its kept directory answer becomes stale", async () => {
  let now = Date.now();
  const clock = () => now;
  const hub = await s3bRig({ realAudit: true, now: clock });
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
  try {
    const authority = await mountAuthority(hub, clock);
    const enrolled = vi.spyOn(authority, "enroll");
    hub.db.exec("INSERT INTO hub_session_limits VALUES (1,1440,60,1,1)");
    const person = personKeyString(hub.addPerson("viewer"));
    const [admin, viewer] = await Promise.all([hub.signIn("admin"), hub.signIn("viewer")]);
    const room = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Eligibility deadline", people: [person] })).json.room.id;
    const cutoff = now + 1000;
    hub.db.prepare("UPDATE hub_people SET last_checked_at=? WHERE person=?").run(cutoff - HUB_ELIGIBILITY_STALE_MS, person);
    const stream = await openStream(hub.base, viewer.cookie, signal);
    await stream.until(": connected");
    expect(enrolled).toHaveBeenCalledWith(expect.any(Symbol), expect.objectContaining({ person, deadline: cutoff }), expect.any(Function));
    const post = (text: string) => hub.call(admin, "POST", `/hub/v1/rooms/${room}/messages`,
      { text, idempotencyKey: randomUUID() });
    now = cutoff - 1;
    expect((await post("Still eligible")).status).toBe(200);
    expect(await stream.until("Still eligible")).toContain("event: message.added");
    now = cutoff;
    expect((await post("Needs a fresh eligibility answer")).status).toBe(200);
    expect(await stream.remaining()).not.toContain("Needs a fresh eligibility answer");
  } finally { stop.abort(); await hub.close(); }
});

it("disconnects an idle viewer on directory revocation without a member-link frame or another post", async () => {
  const hub = await s3bRig({ realAudit: true });
  try {
    await mountAuthority(hub);
    hub.addPerson("viewer");
    const viewer = await hub.signIn("viewer");
    const stream = await openStream(hub.base, viewer.cookie, AbortSignal.timeout(5000));
    await stream.until(": connected");
    hub.setEligible("viewer", false);
    await hub.refreshPerson("viewer");
    expect(await stream.remaining()).not.toContain("event: message.added");
    expect([401, 403]).toContain((await hub.call(viewer, "GET", "/hub/v1/rooms?v=2")).status);
  } finally { await hub.close(); }
});

it("fences pending direct enrollment and queued writes when a direct authority source narrows", async () => {
  const hub = await s3bRig({ realAudit: true });
  try {
    const { db } = hub;
    migrateMountHeads(db);
    const { authority } = rig();
    expect(installRoomStreamTriggers(db, authority)).toBe(true);
    const owner = personKeyString(hub.addPerson("owner", "Owner"));
    await hub.signIn("owner");
    db.prepare(`INSERT INTO hub_exposures(id,fleet_id,owner,display_name,revision,state,data_view_id,allowed_tools,policy_digest,updated_at)
      VALUES ('e','fleet',?,'Agent',1,'published','v','[]','digest',1)`).run(owner);
    db.prepare(`INSERT INTO hub_grants(id,revision,owner,exposure_id,exposure_revision,approved_by,approved_at,subject,permissions,starts_at,expires_at,state)
      VALUES ('g',1,?,'e',1,?,1,'alice','[]',1,200,'active')`).run(owner, owner);
    db.prepare(`INSERT INTO hub_rooms(id,asker,exposure_id,owner_at_creation,grant_id,state,created_at)
      VALUES ('direct','alice','e',?,'g','active',1)`).run(owner);
    const direct = { ...proof, direct: { room: "direct", grant: "g", exposure: "e", owner } };
    const group = authority.enroll(authority.beginProof()!, proof, vi.fn())!;
    for (const sql of [
      "UPDATE hub_rooms SET state='held' WHERE id='direct'",
      "UPDATE hub_grants SET state='revoked' WHERE id='g'",
      "UPDATE hub_exposures SET sharing_paused=1 WHERE id='e'",
      "UPDATE hub_people SET status='unknown' WHERE person=?",
    ]) {
      const start = authority.beginProof()!;
      const queued = authority.enroll(start, direct, vi.fn())!;
      db.exec("SAVEPOINT narrow");
      try {
        expect(db.prepare(sql).run(...(sql.includes("?") ? [owner] : [])).changes).toBe(1);
        expect(queued.current(), sql).toBe(false);
        expect(authority.enroll(start, direct, vi.fn()), sql).toBeNull();
        expect(group.current(), sql).toBe(true);
      } finally { db.exec("ROLLBACK TO narrow; RELEASE narrow"); }
      expect(queued.current()).toBe(false);
    }
  } finally { await hub.close(); }
});

it("shares group updates only between proven tabs of one viewer and matches fresh bytes", async () => {
  const hub = await s3bRig({ realAudit: true });
  const signal = AbortSignal.timeout(9000);
  const subscribe = vi.spyOn(HubGroupRooms.prototype, "subscribe");
  const fast = vi.spyOn(HubGroupRooms.prototype, "streamEvent");
  const fresh = vi.spyOn(HubGroupRooms.prototype, "event");
  try {
    const authority = await mountAuthority(hub);
    const person = personKeyString(hub.addPerson("reader"));
    const admin = await hub.signIn("admin"), viewer = await hub.signIn("reader");
    const roomId = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Parity", people: [person] })).json.room.id;
    const open = () => openStream(hub.base, viewer.cookie, signal);
    const tabs = [await open(), await open()];
    hub.httpDeps.roomStreamAuthority = () => undefined;
    tabs.push(await open());
    hub.httpDeps.roomStreamAuthority = () => authority;
    const rooms = subscribe.mock.contexts[0] as HubGroupRooms;
    const compare = async (marker: string) => {
      const frames = await Promise.all(tabs.map(tab => tab.until(marker)));
      expect(frames[0]).not.toBe(frames[1]);
      expect(withoutIds(frames[0])).toBe(withoutIds(frames[2]));
      expect(withoutIds(frames[1])).toBe(withoutIds(frames[2]));
    };
    const post = await hub.call(admin, "POST", `/hub/v1/rooms/${roomId}/messages`,
      { text: "shared-event", idempotencyKey: randomUUID() });
    expect(post.status).toBe(200);
    await compare("shared-event");
    const message = { id: post.json.id, sequence: 100, text: "placeholder", stage: "queued" };
    const update = { type: "message.updated", roomId, sequence: 100, data: { roomId, message } } as const;
    rooms.publish(update);
    await compare("placeholder");
    expect(fast.mock.calls.filter(call => call[1] === update)).toHaveLength(2);
    expect(fresh.mock.calls.filter(call => call[1] === update)).toHaveLength(1);
    const [member, , snapshot, route] = fast.mock.calls.find(call => call[1] === update)!;
    expect(route.cached?.data).toBe(update.data);
    // A writer between tabs can change visibility without changing membership.
    const lineage = hub.db.prepare("UPDATE hub_room_post_lineage SET audience_sequence=? WHERE post_id=?");
    expect(lineage.run(member.joined_sequence - 1, post.json.id).changes).toBe(1);
    expect(rooms.streamEvent(member, update, snapshot, route)).toBeNull();
    expect(lineage.run(100, post.json.id).changes).toBe(1);
    expect(rooms.streamEvent(member, update, snapshot, route)).toBe(update.data);
    expect(rooms.streamEvent({ ...member, id: randomUUID() }, update, snapshot, route)).toBeUndefined();
    for (const extra of [{ buttons: { poll: true } }, { reactions: [{ count: 2 }] }, { removed: "author" }]) {
      rooms.publish({ ...update, data: { roomId, message: { ...message, ...extra } } });
      await compare('"' + Object.keys(extra)[0] + '":');
    }
    rooms.publish({ ...update, data: { roomId, message: { ...message, text: "hidden", answerTo: randomUUID() } } });
    for (const type of ["presence.changed", "member.changed", "room.changed"] as const) {
      rooms.publish({ type, roomId, data: { roomId } });
      await compare("event: " + type);
    }
    expect(await tabs[0]!.until("event: room.changed")).not.toContain("hidden");
    const insert = hub.db.prepare(`INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,
      author_subject,author_name,content_ref,digest,mentions,created_at) VALUES(?,?,?,'person','author','other','Reader','ref','digest','[]',1)`);
    hub.db.transaction(() => {
      for (let i = 0; i < 1025; i++) insert.run(randomUUID(), roomId, 200 + i);
    })();
    const overflow = { type: "unread.changed", roomId, data: { roomId } } as const;
    rooms.publish(overflow);
    await compare('"unread":1026');
    expect(fresh.mock.calls.filter(call => call[1] === overflow)).toHaveLength(3);
    rooms.publish({ type: "room.changed", roomId, removedPerson: person, data: { roomId, removed: true } });
    await compare('"removed":true');
    expect(fast.mock.calls.some(call => call[1].removedPerson)).toBe(false);
  } finally {
    subscribe.mockRestore(); fast.mockRestore(); fresh.mockRestore();
    await hub.close();
  }
});

it("replays a missed group post before live updates and refuses a foreign or revoked cursor", async () => {
  const hub = await s3bRig({ realAudit: true });
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]);
  try {
    await mountAuthority(hub);
    const person = personKeyString(hub.addPerson("reader"));
    const admin = await hub.signIn("admin"), viewer = await hub.signIn("reader");
    const id = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Replay", people: [person] })).json.room.id;
    const post = async (text: string) => expect((await hub.call(admin, "POST", `/hub/v1/rooms/${id}/messages`,
      { text, idempotencyKey: randomUUID() })).status).toBe(200);
    const first = new AbortController();
    const stream = await openStream(hub.base, viewer.cookie, AbortSignal.any([first.signal, signal]));
    const cursor = (await stream.until("id: ")).match(/^id: (.+)$/m)![1];
    first.abort();
    await post("missed text");
    const foreign = await openStream(hub.base, admin.cookie, signal, cursor);
    expect(await foreign.until("room.resume")).toContain('{"complete":false}');
    const resumed = await openStream(hub.base, viewer.cookie, signal, cursor);
    await post("live text");
    const wire = await resumed.until("live text");
    expect(wire).toMatch(/missed text[\s\S]*event: room.resume\ndata: {"complete":true}\n\nid: [^\n]+\n\n[\s\S]*live text/);
    expect(wire.match(/missed text/g)).toHaveLength(1);
    expect(wire).toContain('"unread":');
    const last = [...wire.matchAll(/^id: (.+)$/gm)].at(-1)![1];
    hub.db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND subject=?").run(id, person);
    await post("hidden text");
    const denied = await openStream(hub.base, viewer.cookie, signal, last);
    const fallback = await denied.until("room.resume");
    expect(fallback).toContain('{"complete":false}');
    expect(fallback).not.toContain("hidden text");
  } finally { stop.abort(); await hub.close(); }
});

it.each(["epoch", "missing-post", "unrecordable", "routing"] as const)(
  "never signals complete after a replay gap (%s)", async fault => {
    const hub = await s3bRig({ realAudit: true });
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
    const attach = HubGroupRooms.prototype.subscribe;
    const subscribe = vi.spyOn(HubGroupRooms.prototype, "subscribe");
    try {
      const authority = await mountAuthority(hub);
      const admin = await hub.signIn("admin");
      const roomId = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Gap", people: [] })).json.room.id;
      const stream = await openStream(hub.base, admin.cookie, signal);
      const cursor = (await stream.until("id: ")).match(/^id: (.+)$/m)![1];
      const rooms = subscribe.mock.contexts[0] as HubGroupRooms;
      if (fault === "epoch") {
        // Invalidate after journal selection but before the empty replay's
        // promise continuation. Neither stream is itself marked for close.
        subscribe.mockImplementationOnce((person, listener) => {
          const off = attach.call(rooms, person, listener);
          authority.invalidate("person", "other");
          return off;
        });
      } else if (fault === "routing") {
        const prepare = vi.spyOn(hub.db, "prepare").mockImplementationOnce(() => { throw Error("routing failed"); });
        try {
          rooms.publish({ type: "member.changed", roomId, data: { roomId } });
          expect(prepare).toHaveBeenCalled();
        } finally { prepare.mockRestore(); }
      } else {
        const message = fault === "missing-post" ? { id: randomUUID() } : {};
        rooms.publish({ type: "message.updated", roomId, sequence: 1, data: { roomId, message } });
      }
      const reconnected = await openStream(hub.base, admin.cookie, signal, cursor);
      const wire = await reconnected.until("event: room.resume");
      expect(wire).toContain('event: room.resume\ndata: {"complete":false}');
      expect(wire).not.toContain("event: message.updated");
    } finally {
      stop.abort();
      subscribe.mockRestore();
      await hub.close();
    }
  },
);

it("replays one group post only to the tab whose own history floor permits it", async () => {
  const hub = await s3bRig({ realAudit: true });
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
  try {
    await mountAuthority(hub);
    const people = ["early", "late"].map(name => personKeyString(hub.addPerson(name)));
    const admin = await hub.signIn("admin");
    const viewers = [await hub.signIn("early"), await hub.signIn("late")];
    const id = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Floors", people })).json.room.id;
    const post = await hub.call(admin, "POST", `/hub/v1/rooms/${id}/messages`,
      { text: "only for early", idempotencyKey: randomUUID() });
    const sequence = hub.db.prepare("SELECT sequence FROM hub_room_posts WHERE id=?").pluck().get(post.json.id) as number;
    hub.db.prepare("UPDATE hub_room_members SET joined_sequence=? WHERE room_id=? AND subject=?")
      .run(sequence + 1, id, people[1]);
    const subscribe = vi.spyOn(HubGroupRooms.prototype, "subscribe");
    try {
      const first = new AbortController();
      const cursors = await Promise.all(viewers.map(async v => {
        const stream = await openStream(hub.base, v.cookie, AbortSignal.any([signal, first.signal]));
        return (await stream.until("id: ")).match(/^id: (.+)$/m)![1];
      }));
      first.abort();
      const rooms = subscribe.mock.contexts[0] as HubGroupRooms;
      rooms.publish({ type: "message.updated", roomId: id, sequence,
        data: { roomId: id, message: { id: post.json.id, text: "discard producer bytes" } } });
      const [early, late] = await Promise.all(viewers.map(async (v, i) =>
        (await openStream(hub.base, v.cookie, signal, cursors[i])).until("room.resume")));
      expect(early).toContain("only for early");
      expect(early).not.toContain("discard producer bytes");
      expect(early).toContain('{"complete":true}');
      expect(late).not.toContain("event: message.updated");
      expect(late).not.toContain("only for early");
      expect(late).toContain('{"complete":false}');
    } finally { subscribe.mockRestore(); }
  } finally { stop.abort(); await hub.close(); }
});

it("withholds a pending group post when policy changes after enrollment without a membership change", async () => {
  const hub = await s3bRig({ realAudit: true });
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
  const attach = HubGroupRooms.prototype.subscribe;
  const subscribe = vi.spyOn(HubGroupRooms.prototype, "subscribe");
  try {
    const authority = await mountAuthority(hub);
    const person = personKeyString(hub.addPerson("reader"));
    const admin = await hub.signIn("admin"), viewer = await hub.signIn("reader");
    const roomId = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Policy", people: [person] })).json.room.id;
    const first = new AbortController();
    const stream = await openStream(hub.base, viewer.cookie, AbortSignal.any([signal, first.signal]));
    const cursor = (await stream.until("id: ")).match(/^id: (.+)$/m)![1];
    first.abort();
    const text = "pending before policy change";
    expect((await hub.call(admin, "POST", `/hub/v1/rooms/${roomId}/messages`,
      { text, idempotencyKey: randomUUID() })).status).toBe(200);

    const epoch = authority.beginProof();
    const version = hub.store.readVersion().revocationVersion;
    subscribe.mockImplementationOnce(function (this: HubGroupRooms, subject, listener) {
      const off = attach.call(this, subject, listener);
      hub.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" },
        action: "test.policy-changed", result: "completed" }, state => { state.revocationVersion++; });
      return off;
    });
    const reconnected = await openStream(hub.base, viewer.cookie, signal, cursor);
    const wire = await reconnected.until("event: room.resume");
    expect(hub.store.readVersion().revocationVersion).toBe(version + 1);
    expect(authority.beginProof()).toBe(epoch);
    expect(wire).not.toContain("event: message.added");
    expect(wire).not.toContain(text);
    expect(wire).toContain('event: room.resume\ndata: {"complete":false}');
    expect(wire).not.toContain('{"complete":true}');
  } finally {
    stop.abort();
    subscribe.mockRestore();
    await hub.close();
  }
});
