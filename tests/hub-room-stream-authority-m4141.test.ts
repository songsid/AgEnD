import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRoomStreamAuthority, sqliteRoomStreamVersion } from "../src/hub/http/stream-authority.js";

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
  const { s3bRig } = await import("./helpers/hub-s3b-rig.js");
  const { installRoomStreamTriggers } = await import("../src/hub/http/stream-authority.js");
  const hub = await s3bRig({ realAudit: true });
  try {
    const { db } = hub;
    db.exec(`
      CREATE TABLE hub_settings_head(singleton INTEGER PRIMARY KEY, operation_id TEXT, directory_epoch INTEGER);
      CREATE TABLE hub_web_address_head(singleton INTEGER PRIMARY KEY, revision INTEGER, operation_id TEXT);
      CREATE TABLE hub_member_address_head(singleton INTEGER PRIMARY KEY, revision INTEGER, operation_id TEXT);
    `);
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
  const { randomUUID } = await import("node:crypto");
  const { personKeyString } = await import("../src/hub/identity.js");
  const { s3bRig } = await import("./helpers/hub-s3b-rig.js");
  const { installRoomStreamTriggers } = await import("../src/hub/http/stream-authority.js");
  const hub = await s3bRig({ realAudit: true });
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 4000);
  try {
    hub.db.exec(`
      CREATE TABLE hub_settings_head(singleton INTEGER PRIMARY KEY, operation_id TEXT, directory_epoch INTEGER);
      CREATE TABLE hub_web_address_head(singleton INTEGER PRIMARY KEY, revision INTEGER, operation_id TEXT);
      CREATE TABLE hub_member_address_head(singleton INTEGER PRIMARY KEY, revision INTEGER, operation_id TEXT);
    `);
    const authority = createRoomStreamAuthority({ dataVersion: sqliteRoomStreamVersion(hub.db),
      now: Date.now, held: () => true, retired: vi.fn() });
    expect(installRoomStreamTriggers(hub.db, authority)).toBe(true);
    hub.httpDeps.roomStreamAuthority = () => authority;
    await hub.restartHttp();
    const person = personKeyString(hub.addPerson("viewer", "Viewer"));
    const [admin, viewer] = await Promise.all([hub.signIn("admin"), hub.signIn("viewer")]);
    const room = (await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Private", people: [person] })).json.room.id;
    const post = (text: string) => hub.call(admin, "POST", `/hub/v1/rooms/${room}/messages`, { text, idempotencyKey: randomUUID() });
    const open = async () => {
      const response = await fetch(hub.base + "/hub/v1/rooms/events?postUnread=1", { headers: { Cookie: viewer.cookie }, signal: abort.signal });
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
    };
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
