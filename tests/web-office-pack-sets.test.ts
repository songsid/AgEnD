import { describe, expect, it } from "vitest";
import { checkPackSet, resolvePackFile, type PackSet } from "../src/web-office-pack-sets.js";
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
