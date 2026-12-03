/**
 * #4567 (review 7376353133 §7): the person-removal hook. A person taken off a connection's allowed users, or whose guest
 * grant is removed, runs every registered cleanup once — the Test Room's scenes and sessions among them — and nobody
 * else's data is touched. A cleanup that throws does not stop the others.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fleetPeople, PersonRemoval, removedPeople } from "../src/person-removal.js";
import { createSceneStore } from "../src/web-scenes.js";

const cfg = (users: Array<string | number>, grants: Record<string, unknown> = {}) => ({
  channels: [{ id: "dc", type: "discord", access: { allowed_users: users } }],
  web: { guests: { grants } },
});

describe("fleetPeople / removedPeople", () => {
  it("admins on each connection and guests with a grant, as web person keys", () => {
    expect([...fleetPeople(cfg(["1", 2], { "dc:9": { tier: "guest" }, "dc:8": null }))].sort()).toEqual(["person:dc:1", "person:dc:2", "person:dc:9"]);
  });
  it("a single legacy channel uses its type as the connection id", () => {
    expect([...fleetPeople({ channel: { type: "telegram", access: { allowed_users: [5] } } })]).toEqual(["person:telegram:5"]);
  });
  it("removed: in before, not in after", () => {
    expect(removedPeople(cfg(["1", "2"], { "dc:9": {} }), cfg(["1"]))).toEqual(["person:dc:2", "person:dc:9"]);
    expect(removedPeople(cfg(["1"]), cfg(["1", "3"]))).toEqual([]);
  });
});

describe("PersonRemoval", () => {
  it("runs every cleanup once for each removed person, and keeps going past one that throws", () => {
    const warn = vi.fn();
    const r = new PersonRemoval(warn);
    const seen: string[] = [];
    r.register("broken", () => { throw new Error("disk"); });
    r.register("sessions", p => seen.push(`sessions:${p}`));
    expect(r.configChanged(cfg(["1", "2"]), cfg(["1"]))).toEqual(["person:dc:2"]);
    expect(seen).toEqual(["sessions:person:dc:2"]);
    expect(warn).toHaveBeenCalledWith(expect.any(Error), "broken", "person:dc:2");
  });
  it("registering under the same name replaces the cleanup", () => {
    const r = new PersonRemoval();
    const a = vi.fn(), b = vi.fn();
    r.register("x", a); r.register("x", b);
    r.removed("person:dc:1");
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledOnce();
  });
  it("wired to the scene store: the removed person's scenes and saved state go, another person's stay", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-person-removal-"));
    try {
      const store = createSceneStore(dir);
      const manifest = { state: { mood: { enum: ["calm", "sulky"], persist: true } } };
      const a = store.put("person:dc:1", { name: "A", html: "<p>a</p>", manifest });
      const b = store.put("person:dc:2", { name: "B", html: "<p>b</p>", manifest });
      if (!a.ok || !b.ok) throw new Error("upload");
      store.writeSaved("person:dc:2", b.value.id, { mood: "sulky" });
      const r = new PersonRemoval();
      r.register("test-room-scenes", p => { store.purge(p); });
      r.configChanged(cfg(["1", "2"]), cfg(["1"]));
      expect(store.list("person:dc:2")).toEqual([]);
      expect(store.readSaved("person:dc:2", b.value.id)).toEqual({});
      expect(store.list("person:dc:1")).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
