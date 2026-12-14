import { readdirSync, statSync, readFileSync, existsSync, mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sceneAssetSuite, sceneLibraryPackLimit, SCENE_LIBRARY_PACKS } from "../src/scene-asset-suite.js";
import { SceneAssetLibrary, SCENE_LIBRARY_LIMITS } from "../src/web-scene-asset-library.js";
import { checkSkinUpload, officeSkinPackLimit } from "../src/web-office-skins.js";
import { createSceneStore } from "../src/web-scenes.js";

vi.mock("node:fs", async load => {
  const fs = await load<typeof import("node:fs")>();
  return { ...fs, rmSync: vi.fn(fs.rmSync) };
});

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9ZeLkAAAAASUVORK5CYII=";
const name = "ui/atlas.png", versionTag = "meta/build-0123456789abcdef.png";
const assetPack = (id = "fixture-common", title = "Example", second = versionTag) => ({
  name: title, manifest: { format: 1, id, characters: { default: {
    idle: { src: name, frames: 1, w: 1, h: 1, row: 0, col: 0, fps: 0 },
    stand: { src: second, frames: 1, w: 1, h: 1, row: 0, col: 0, fps: 0 },
  } } }, files: { [name]: pixel, [second]: pixel },
});
const dirs: string[] = [];
const ownerDir = (person: string) => createHash("sha256").update(`agend-scene-assets:${person}`).digest("hex").slice(0, 32);
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "scene-asset-test-")); dirs.push(dir);
  const library = new SceneAssetLibrary(dir);
  const scenes = createSceneStore(dir);
  const add = (person: string) => {
    const scene = scenes.put(person, { html: "<p>Example</p>", manifest: {}, name: "Example" });
    if (!scene.ok) throw new Error(scene.error);
    const enabled = scenes.setSettings(person, scene.value.id, { features: { assetCatalog: true } });
    if (!enabled.ok) throw new Error(enabled.error);
    return enabled.value;
  };
  return { library, dir, add };
}
function markup(version: number, files: string[], members: unknown[]) {
  return `<script id="content" type="application/json">${JSON.stringify({ artwork: {
    files, atlas: name, packId: "fixture-common", versionTag, packageSet: { legacyId: "fixture", version, members },
  } })}</script>`;
}

describe("pinned scene asset declarations", () => {
  it("has independent flags and refuses duplicate files or changed version names", () => {
    const member = { id: "fixture-common", sha: "a".repeat(32), versionTag, files: [name, versionTag] };
    const html = markup(2, member.files, [member]);
    expect(sceneAssetSuite(html, false, false)).toBeUndefined();
    expect(sceneAssetSuite(html, false, true)).toBeNull();
    expect(sceneAssetSuite(html, true, false)?.catalog).toBe(true);
    const split = markup(1, member.files, [member]);
    expect(sceneAssetSuite(split, true, false)).toBeNull();
    expect(sceneAssetSuite(split, false, true)?.catalog).toBe(false);
    expect(sceneAssetSuite(markup(1, member.files, [member, member]), false, true)).toBeNull();
    expect(sceneAssetSuite(markup(1, member.files, [{ ...member, sha: "../unsafe" }]), false, true)).toBeNull();
    expect(sceneAssetSuite(markup(1, member.files, [{ ...member, files: [name, versionTag, "../unsafe.png"] }]), false, true)).toBeNull();
    expect(officeSkinPackLimit()).toBe(16);
    expect(officeSkinPackLimit("22")).toBe(22);
    expect(officeSkinPackLimit("160")).toBe(160);
    expect(officeSkinPackLimit("250")).toBe(250);
    expect(officeSkinPackLimit("100000")).toBe(100000);
    expect(officeSkinPackLimit("9007199254740992")).toBe(16);
    expect(officeSkinPackLimit("1e5")).toBe(16);
    expect(sceneLibraryPackLimit()).toBe(200);
    expect(sceneLibraryPackLimit("160")).toBe(160);
    expect(sceneLibraryPackLimit("250")).toBe(250);
    expect(sceneLibraryPackLimit("0")).toBe(200);
  });
});

describe("private immutable scene asset library", () => {
  it("reads pin versions independently, keeps both versions and isolates scenes/accounts", () => {
    const { library, dir, add } = setup();
    const scene = add("alice"), other = add("alice");
    const first = library.put("alice", scene, assetPack());
    const newMarker = "meta/build-fedcba9876543210.png";
    const second = library.put("alice", scene, assetPack("fixture-common", "Second", newMarker));
    if (!first.ok || !second.ok) throw new Error("could not store both versions");
    expect(first.sha).not.toBe(second.sha);
    const member = { id: first.id, sha: first.sha, versionTag, label: "Example", files: [name, versionTag] };
    const reloaded = new SceneAssetLibrary(dir);
    const bytes = reloaded.picture("alice", scene.id, member, name);
    expect(bytes?.length).toBeGreaterThan(0);
    expect(reloaded.picture("alice", scene.id, { ...member, sha: second.sha }, name)).toBeNull();
    expect(reloaded.picture("alice", other.id, member, name)).toBeNull();
    expect(reloaded.picture("bob", scene.id, member, name)).toBeNull();
    expect(reloaded.put("alice", scene, assetPack())).toEqual(first);
    expect(reloaded.list("alice", scene.id)).toHaveLength(2);
    expect(reloaded.remove("alice", scene.id, first.id, first.sha)).toBe(true);
    expect(reloaded.picture("alice", scene.id, member, name)).toBeNull();
    expect(reloaded.matches("alice", scene.id, { ...member, sha: second.sha, files: [name, newMarker] })).toBe(true);
  });

  it("refuses a new catalog pack after the distinct-name cap or disk quota", () => {
    const { dir, library, add } = setup();
    const scene = add("alice");
    const owner = ownerDir("alice");
    const root = join(dir, "web-scene-assets");
    mkdirSync(root);
    const saveIndex = (entries: unknown[]) => writeFileSync(join(root, "index.json"), JSON.stringify({ version: 1, entries }));
    const entry = { owner, scene: scene.id, id: "fixture-old", sha: "b".repeat(32), bytes: 1 };
    saveIndex(Array.from({ length: SCENE_LIBRARY_PACKS }, (_, i) => ({ ...entry, id: "fixture-old-" + i })));
    expect(library.put("alice", scene, assetPack())).toMatchObject({ ok: false, error: "scene_library_quota" });
    saveIndex([{ ...entry, bytes: SCENE_LIBRARY_LIMITS.bytes }]);
    expect(library.put("alice", scene, assetPack())).toMatchObject({ ok: false, error: "scene_library_quota" });
    expect(library.acquireUpload()).toBeTypeOf("function");
    expect(library.acquireUpload()).toBeNull();
  });

  it("reclaims a staged or unpublished version after restart while keeping published versions", () => {
    const { library, dir, add } = setup();
    const scene = add("alice"), other = add("bob");
    const first = library.put("alice", scene, assetPack());
    const second = library.put("bob", other, assetPack());
    if (!first.ok || !second.ok) throw new Error("could not store the published fixtures");
    const libraryDir = join(dir, "web-scene-assets");
    const parent = join(libraryDir, ownerDir("alice"), scene.id, first.id);
    const staged = mkdtempSync(join(parent, ".stage-"));
    const previousStage = mkdtempSync(join(parent, ".stage-"));
    const orphan = join(parent, "f".repeat(32));
    writeFileSync(join(previousStage, "pack.json"), "{}");
    renameSync(previousStage, orphan);
    const unrelated = join(parent, "notes");
    mkdirSync(unrelated);

    const reloaded = new SceneAssetLibrary(dir);
    expect(reloaded.list("alice", scene.id)).toEqual([{ id: first.id, sha: first.sha, bytes: first.bytes }]);
    expect(existsSync(orphan)).toBe(true);
    expect(reloaded.put("alice", scene, assetPack())).toEqual(first);
    expect(existsSync(staged)).toBe(false);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(unrelated)).toBe(true);
    for (const [person, id, pack] of [["alice", scene.id, first], ["bob", other.id, second]] as const) {
      expect(reloaded.picture(person, id, { ...pack, files: [name, versionTag], label: "Example", versionTag }, name)).toBeInstanceOf(Buffer);
    }
  });

  it("keeps directories untouched when the index cannot be validated", () => {
    const { dir, add } = setup();
    const scene = add("alice");
    const root = join(dir, "web-scene-assets");
    const candidate = join(root, ownerDir("alice"), scene.id, "fixture-common", "e".repeat(32));
    mkdirSync(candidate, { recursive: true });
    writeFileSync(join(root, "index.json"), JSON.stringify({ version: 1, entries: [{}] }));
    expect(() => new SceneAssetLibrary(dir).put("alice", scene, assetPack())).toThrow("Invalid scene asset entry");
    expect(existsSync(candidate)).toBe(true);
  });

  it("only clears staging when versions exist but the index is missing", () => {
    const { library, dir, add } = setup();
    const scene = add("alice");
    const first = library.put("alice", scene, assetPack());
    if (!first.ok) throw new Error("could not store the published fixture");
    const root = join(dir, "web-scene-assets");
    const parent = join(root, ownerDir("alice"), scene.id, first.id);
    const version = join(parent, first.sha, "pack.json");
    const staged = mkdtempSync(join(parent, ".stage-"));
    const index = join(root, "index.json");
    const backup = join(root, "original-index.json");
    renameSync(index, backup);

    const reloaded = new SceneAssetLibrary(dir);
    expect(reloaded.put("alice", scene, assetPack())).toMatchObject({ ok: false, error: "scene_library_index_missing" });
    expect(reloaded.put("alice", scene, assetPack("another-pack"))).toMatchObject({ ok: false, error: "scene_library_index_missing" });
    expect(existsSync(staged)).toBe(false);
    expect(existsSync(version)).toBe(true);
    expect(existsSync(index)).toBe(false);
    renameSync(backup, index);
    expect(reloaded.put("alice", scene, assetPack())).toEqual(first);
  });

  it("continues past an inaccessible orphan and does not attempt recovery again", () => {
    const { library, dir, add } = setup();
    const scene = add("alice");
    const first = library.put("alice", scene, assetPack());
    if (!first.ok) throw new Error("could not store the published fixture");
    const parent = join(dir, "web-scene-assets", ownerDir("alice"), scene.id, first.id);
    const blocked = join(parent, "d".repeat(32));
    mkdirSync(blocked);
    const staged = mkdtempSync(join(parent, ".stage-"));
    const originalRemove = vi.mocked(rmSync).getMockImplementation()!;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let attempts = 0;
    vi.mocked(rmSync).mockImplementation((path, options) => {
      if (path === blocked) {
        attempts++;
        throw Object.assign(new Error("read only"), { code: "EACCES" });
      }
      originalRemove(path, options);
    });
    try {
      const reloaded = new SceneAssetLibrary(dir);
      expect(reloaded.put("alice", scene, assetPack("second-pack"))).toMatchObject({ ok: true });
      expect(reloaded.put("alice", scene, assetPack("third-pack"))).toMatchObject({ ok: true });
      expect(reloaded.list("alice", scene.id)).toHaveLength(3);
      expect(existsSync(blocked)).toBe(true);
      expect(existsSync(staged)).toBe(false);
      expect(attempts).toBe(1);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("EACCES"));
    } finally {
      vi.mocked(rmSync).mockImplementation(originalRemove);
      warn.mockRestore();
    }
  });
});

describe("private dialogue fonts", () => {
  const fontFile = "fonts/body.woff2";
  const bytes = readFileSync("src/ui/shared/fonts/inter.woff2");
  const upload = (data = bytes, file = fontFile) => ({
    ...assetPack(), fontFile: file, files: { ...assetPack().files, [file]: data.toString("base64") },
  });

  it("charges both images and font against the per-pack byte limit", () => {
    const { library, add } = setup();
    const scene = add("alice");
    const images = checkSkinUpload(assetPack(), "alice", Date.now());
    if (!images.ok) throw new Error(images.error);
    const total = images.record.bytes + bytes.length;
    const original = SCENE_LIBRARY_LIMITS.packBytes;
    try {
      SCENE_LIBRARY_LIMITS.packBytes = total - 1;
      expect(library.put("alice", scene, upload())).toMatchObject({ ok: false, status: 413, error: "skin_too_large" });
      expect(library.list("alice", scene.id)).toEqual([]);
      SCENE_LIBRARY_LIMITS.packBytes = total;
      expect(library.put("alice", scene, upload()).ok).toBe(true);
    } finally { SCENE_LIBRARY_LIMITS.packBytes = original; }
  });

  it("counts the stored font in the persisted library quota alongside the manifest and unique pictures", () => {
    const { library, add, dir } = setup();
    const scene = add("alice");
    const put = library.put("alice", scene, upload());
    if (!put.ok) throw new Error(put.error);
    const folder = join(dir, "web-scene-assets", ownerDir("alice"), scene.id, put.id, put.sha);
    const stored = readdirSync(folder);
    expect(stored.filter(file => file.endsWith(".woff2"))).toHaveLength(1);
    const total = stored.reduce((sum, file) => sum + statSync(join(folder, file)).size, 0);
    expect(new SceneAssetLibrary(dir).list("alice", scene.id)).toEqual([{ id: put.id, sha: put.sha, bytes: total }]);
  });

  it("rejects noncanonical base64 even when the decoder recovers a valid WOFF2", () => {
    const { library, add } = setup();
    const scene = add("alice");
    const pack = upload();
    const encoded = bytes.toString("base64");
    const malformed = encoded.slice(0, 8) + "!!!!" + encoded.slice(8);
    expect(Buffer.from(malformed, "base64").equals(bytes)).toBe(true);
    expect(library.put("alice", scene, { ...pack, files: { ...pack.files, [fontFile]: malformed } }))
      .toMatchObject({ ok: false, status: 400, error: "skin_invalid" });
    expect(library.list("alice", scene.id)).toEqual([]);
  });

  it("pins the font to one owner, scene, complete member and version, separate from pictures", () => {
    const { library, add, dir } = setup();
    const a = add("alice"), b = add("alice");
    const put = library.put("alice", a, upload());
    if (!put.ok) throw new Error(put.error);
    const plain = library.put("alice", a, assetPack());
    if (!plain.ok) throw new Error(plain.error);
    expect(put.sha).not.toBe(plain.sha);
    const files = [name, versionTag, fontFile];
    const html = markup(2, files, [{ ...put, files, versionTag }]);
    const member = sceneAssetSuite(html, true, false)!.shared;
    expect(sceneAssetSuite(markup(1, files, [member]), false, true)?.catalog).toBe(false);
    expect(sceneAssetSuite(markup(1, files, [member]), true, false)).toBeNull();
    expect(library.font("alice", a.id, member, fontFile)).toEqual(bytes);
    expect(library.picture("alice", a.id, member, fontFile)).toBeNull();
    expect(library.font("alice", a.id, member, name)).toBeNull();
    expect(library.font("alice", b.id, member, fontFile)).toBeNull();
    expect(library.font("bob", a.id, member, fontFile)).toBeNull();
    expect(library.font("alice", a.id, { ...member, sha: plain.sha }, fontFile)).toBeNull();
    expect(library.font("alice", a.id, { ...member, files: [fontFile] }, fontFile)).toBeNull();
    const id = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
    const modified = Buffer.from(bytes);
    modified[42] = 1;
    writeFileSync(join(dir, "web-scene-assets", ownerDir("alice"), a.id, member.id, member.sha, id + ".woff2"), modified);
    expect(library.font("alice", a.id, member, fontFile)).toBeNull();
    expect(library.picture("alice", a.id, member, name)).toBeTruthy();
  });
  it("rejects URLs, traversal, extra files, bad containers and over-budget lengths before publication", () => {
    const { library, add } = setup();
    const a = add("alice");
    for (const file of ["../body.woff2", "https://host/font.woff2", "/font.woff2", "a%2fb.woff2", "body.ttf", "body.woff2?x"]) {
      expect(library.put("alice", a, upload(bytes, file)).ok).toBe(false);
    }
    const large = Buffer.alloc(2 * 1024 * 1024 + 1);
    bytes.copy(large); large.writeUInt32BE(large.length, 8);
    const inflated = Buffer.from(bytes); inflated.writeUInt32BE(17000000, 16);
    const badMagic = Buffer.from(bytes); badMagic.write("wOFF");
    const badLength = Buffer.from(bytes); badLength.writeUInt32BE(0, 8);
    const compressed = Buffer.from(bytes); compressed.writeUInt32BE(bytes.length, 20);
    for (const data of [large, inflated, badMagic, badLength, compressed, bytes.subarray(0, 50), Buffer.from(pixel, "base64")]) {
      expect(library.put("alice", a, upload(data)).ok).toBe(false);
    }
    expect(library.put("alice", a, { ...upload(), files: { ...upload().files, "another.woff2": pixel } }).ok).toBe(false);
    expect(library.list("alice", a.id)).toEqual([]);
  });
});
