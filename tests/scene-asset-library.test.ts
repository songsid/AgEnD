import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { sceneAssetSuite, sceneLibraryPackLimit, SCENE_LIBRARY_PACKS } from "../src/scene-asset-suite.js";
import { SceneAssetLibrary, SCENE_LIBRARY_LIMITS } from "../src/web-scene-asset-library.js";
import { officeSkinPackLimit } from "../src/web-office-skins.js";
import { createSceneStore } from "../src/web-scenes.js";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9ZeLkAAAAASUVORK5CYII=";
const name = "ui/atlas.png", versionTag = "meta/build-0123456789abcdef.png";
const assetPack = (id = "fixture-common", title = "Example", second = versionTag) => ({
  name: title, manifest: { format: 1, id, characters: { default: {
    idle: { src: name, frames: 1, w: 1, h: 1, row: 0, col: 0, fps: 0 },
    stand: { src: second, frames: 1, w: 1, h: 1, row: 0, col: 0, fps: 0 },
  } } }, files: { [name]: pixel, [second]: pixel },
});
const dirs: string[] = [];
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
    const owner = createHash("sha256").update("agend-scene-assets:alice").digest("hex").slice(0, 32);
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
});
