import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPackSet, PACK_SET_LIMITS, PackSetStore, parsePackSet, resolvePackFile, type PackSet } from "../src/web-office-pack-sets.js";
import { SKIN_LIMITS, type SkinRecord } from "../src/web-office-skins.js";

const MiB = 1024 * 1024;
function pack(id: string, files: Record<string, number> = { [`${id}-a.png`]: 100 }, sha = `${id}-v1`): SkinRecord {
  return {
    version: 1, id, name: id, sha, bytes: Object.values(files).reduce((a, b) => a + b, 0), uploaded_at: 0, by: "alice", manifest: {},
    files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, { id: name, bytes, width: 1, height: 1 }])),
  };
}
const store = (...packs: SkinRecord[]) => new Map(packs.map(p => [p.id, p] as const));
const set = (members: PackSet["members"]): PackSet => ({ id: "class-a", name: "Class A", members });

describe("checkPackSet", () => {
  it("accepts a shared pack plus student packs at the versions named", () => {
    const packs = store(pack("shared", { "bg.png": 10 }), pack("mina", { "mina-1.png": 10 }), pack("bo", { "bo-1.png": 10 }));
    expect(checkPackSet(set([{ pack: "shared", sha: "shared-v1" }, { pack: "mina", sha: "mina-v1" }, { pack: "bo", sha: "bo-v1" }]), packs)).toEqual({ ok: true });
  });
  it("refuses a member that is not in the store", () => {
    const packs = store(pack("shared"));
    expect(checkPackSet(set([{ pack: "shared", sha: "shared-v1" }, { pack: "ghost", sha: "x" }]), packs)).toMatchObject({ error: "missing" });
  });
  it("refuses a member named at another version", () => {
    const packs = store(pack("shared"));
    expect(checkPackSet(set([{ pack: "shared", sha: "shared-v0" }]), packs)).toMatchObject({ error: "version" });
  });
  it("refuses the same pack twice", () => {
    const packs = store(pack("shared"));
    expect(checkPackSet(set([{ pack: "shared", sha: "shared-v1" }, { pack: "shared", sha: "shared-v1" }]), packs)).toMatchObject({ error: "duplicate_pack" });
  });
  it("refuses a file name used by two members", () => {
    const packs = store(pack("shared", { "same.png": 10 }), pack("mina", { "same.png": 10 }));
    expect(checkPackSet(set([{ pack: "shared", sha: "shared-v1" }, { pack: "mina", sha: "mina-v1" }]), packs)).toMatchObject({ error: "file_name" });
  });
  it("refuses more members than the pack cap", () => {
    const many = Array.from({ length: SKIN_LIMITS.packs + 1 }, (_, i) => pack(`p${i}`));
    const packs = store(...many);
    expect(checkPackSet(set(many.map(p => ({ pack: p.id, sha: p.sha }))), packs)).toMatchObject({ error: "members" });
  });
  it("refuses a member over the per-pack file count or byte limit", () => {
    const tooMany = Object.fromEntries(Array.from({ length: SKIN_LIMITS.files + 1 }, (_, i) => [`f${i}.png`, 1]));
    expect(checkPackSet(set([{ pack: "big", sha: "big-v1" }]), store(pack("big", tooMany)))).toMatchObject({ error: "limits" });
    expect(checkPackSet(set([{ pack: "heavy", sha: "heavy-v1" }]), store(pack("heavy", { "h.png": SKIN_LIMITS.packBytes + MiB })))).toMatchObject({ error: "limits" });
  });
  it("refuses an id that is not a plain name", () => {
    expect(checkPackSet({ id: "../x", name: "x", members: [] }, store())).toMatchObject({ error: "id" });
  });
});

describe("resolvePackFile", () => {
  const packs = () => store(pack("shared", { "bg.png": 10 }), pack("mina", { "mina-1.png": 10 }));
  const s = set([{ pack: "shared", sha: "shared-v1" }, { pack: "mina", sha: "mina-v1" }]);
  it("answers an exact file name from the members of the set", () => {
    expect(resolvePackFile(s, packs(), "mina-1.png")).toMatchObject({ ok: true, pack: "mina" });
    expect(resolvePackFile(s, packs(), "bg.png")).toMatchObject({ ok: true, pack: "shared" });
  });
  it("is unavailable for a name no member holds, and for a path", () => {
    expect(resolvePackFile(s, packs(), "other.png")).toMatchObject({ ok: false, error: "unavailable" });
    expect(resolvePackFile(s, packs(), "../mina/mina-1.png")).toMatchObject({ ok: false, error: "unavailable" });
    expect(resolvePackFile(s, packs(), "__proto__")).toMatchObject({ ok: false, error: "unavailable" });
  });
  it("is unavailable only for a member replaced in place, not for the rest", () => {
    const replaced = store(pack("shared", { "bg.png": 10 }), pack("mina", { "mina-1.png": 10 }, "mina-v2"));
    expect(resolvePackFile(s, replaced, "mina-1.png")).toMatchObject({ ok: false, error: "unavailable" });
    expect(resolvePackFile(s, replaced, "bg.png")).toMatchObject({ ok: true, pack: "shared" });
  });
  it("is unavailable for a member removed from the store, and the rest keeps working", () => {
    const removed = store(pack("shared", { "bg.png": 10 }));
    expect(resolvePackFile(s, removed, "mina-1.png")).toMatchObject({ ok: false, error: "unavailable" });
    expect(resolvePackFile(s, removed, "bg.png")).toMatchObject({ ok: true });
  });
});

describe("PackSetStore (#4567: sets kept with the packs, through the pack upload flow)", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  function skins(...initial: SkinRecord[]) {
    const dir = mkdtempSync(join(tmpdir(), "agend-pack-sets-")); dirs.push(dir);
    const packs = new Map(initial.map(p => [p.id, p] as const));
    return {
      packs,
      store: new PackSetStore({ dir, records: () => ({ packs: [...packs.values()], readable: true }), picture: (id, file) => packs.get(id)?.files[file] ? Buffer.from(`${id}/${file}`) : null }),
      dir,
    };
  }
  const body = { id: "class-a", name: "Class A", members: [{ pack: "shared", sha: "shared-v1" }, { pack: "mina", sha: "mina-v1" }] };

  it("saves a set that passes its check, in a file the pack store never reads as a pack", () => {
    const { store, dir } = skins(pack("shared", { "bg.png": 10 }), pack("mina", { "mina-1.png": 10 }));
    expect(store.put(body)).toMatchObject({ ok: true, set: body });
    expect(existsSync(join(dir, "pack-sets.json"))).toBe(true);
    expect(/^[A-Za-z0-9_-]{1,40}$/.test("pack-sets.json")).toBe(false);
    expect(store.list()).toEqual([{ ...body, ok: true }]);
  });
  it("keeps nothing on a refusal at save time", () => {
    const { store } = skins(pack("shared"));
    expect(store.put(body)).toMatchObject({ ok: false, error: "missing" });
    expect(store.put({ ...body, extra: 1 })).toMatchObject({ ok: false, error: "body" });
    expect(store.put({ ...body, name: "a\u202eb" })).toMatchObject({ ok: false, error: "name" });
    expect(store.list()).toEqual([]);
  });
  it("a member replaced after saving: unavailable at use for that member's files only, and listed as a problem", () => {
    const { store, packs } = skins(pack("shared", { "bg.png": 10 }), pack("mina", { "mina-1.png": 10 }));
    store.put(body);
    packs.set("mina", pack("mina", { "mina-1.png": 10 }, "mina-v2"));
    expect(store.file("class-a", "mina-1.png")).toMatchObject({ ok: false, error: "unavailable" });
    expect(store.file("class-a", "bg.png")).toEqual({ ok: true, pack: "shared", bytes: Buffer.from("shared/bg.png") });
    expect(store.list()[0]).toMatchObject({ ok: false, problem: expect.stringContaining("mina") });
  });
  it("a member deleted after saving, an unknown set or name: unavailable", () => {
    const { store, packs } = skins(pack("shared", { "bg.png": 10 }), pack("mina", { "mina-1.png": 10 }));
    store.put(body);
    packs.delete("mina");
    expect(store.file("class-a", "mina-1.png")).toMatchObject({ error: "unavailable" });
    expect(store.file("nope", "bg.png")).toMatchObject({ error: "unavailable" });
    expect(store.file("class-a", "../shared/bg.png")).toMatchObject({ error: "unavailable" });
  });
  it("replaces by id, removes, and caps the number of sets", () => {
    const { store } = skins(pack("shared"));
    const one = (id: string) => ({ id, name: id, members: [{ pack: "shared", sha: "shared-v1" }] });
    expect(store.put(one("a"))).toMatchObject({ ok: true });
    expect(store.put({ ...one("a"), name: "Renamed" })).toMatchObject({ ok: true });
    expect(store.list().map(s => s.name)).toEqual(["Renamed"]);
    expect(store.remove("a")).toBe(true);
    expect(store.remove("a")).toBe(false);
    for (let i = 0; i < PACK_SET_LIMITS.sets; i++) expect(store.put(one(`s${i}`))).toMatchObject({ ok: true });
    expect(store.put(one("over"))).toMatchObject({ ok: false, error: "sets" });
  });
  it("parsePackSet takes id, name and members of {pack, sha} only", () => {
    expect(parsePackSet({ id: "x", name: "X", members: [{ pack: "p", sha: "s", path: "../" }] })).toMatchObject({ ok: false, error: "members" });
    expect(parsePackSet({ id: "x", name: "<b>X</b>", members: [] })).toMatchObject({ ok: false, error: "name" });
    expect(parsePackSet({ id: "x", name: " X ", members: [] })).toEqual({ id: "x", name: "X", members: [] });
  });
});
