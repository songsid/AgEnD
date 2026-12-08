import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9ZeLkAAAAASUVORK5CYII=";

it.each([16, 160, 257])("sizes the batch wire envelope for %i configured Office packs", async packs => {
  vi.stubEnv("AGEND_OFFICE_SKIN_PACK_LIMIT", String(packs));
  vi.resetModules();
  try {
    const { PACK_BATCH_LIMITS, PACK_BATCH_WIRE_BYTES } = await import("../src/web-office-pack-read.js");
    const { SKIN_LIMITS } = await import("../src/web-office-skins.js");
    const { ASSET_PART_BYTES } = await import("../src/web-asset-parts.js");
    const { OfficePackUploads } = await import("../src/web-office-pack-tools.js");
    expect(PACK_BATCH_LIMITS).toEqual({ packs, bytes: 100 * 1024 * 1024 });
    expect(PACK_BATCH_WIRE_BYTES).toBe(Math.ceil(PACK_BATCH_LIMITS.bytes * 4 / 3) +
      packs * (SKIN_LIMITS.manifestBytes + 64 * 1024));
    const uploads = new OfficePackUploads();
    const data_b64 = Buffer.alloc(ASSET_PART_BYTES).toString("base64");
    const first = (bytes: number) => uploads.accept("fixture", "office_pack_check", {
      data_b64, part: { index: 0, count: Math.ceil(bytes / ASSET_PART_BYTES), bytes, sha256: "0".repeat(64) },
    });
    expect(first(PACK_BATCH_WIRE_BYTES)).toMatchObject({ done: false, answer: { upload: expect.any(String) } });
    expect(first(PACK_BATCH_WIRE_BYTES + 1)).toMatchObject({ done: false, answer: { error: "pack_part" } });
  } finally { vi.unstubAllEnvs(); }
});

it.each([160, 257])("keeps and resolves %i packs in either asset mode with the site configured for that count", async count => {
  vi.stubEnv("AGEND_OFFICE_SKIN_PACK_LIMIT", String(count));
  vi.stubEnv("AGEND_SCENE_LIBRARY_PACK_LIMIT", String(count));
  vi.resetModules();
  const dir = mkdtempSync(join(tmpdir(), "scene-pack-capacity-"));
  try {
    const { OfficeSkinStore, SKIN_LIMITS } = await import("../src/web-office-skins.js");
    const { PackSetStore } = await import("../src/web-office-pack-sets.js");
    const { sceneAssetSuite } = await import("../src/scene-asset-suite.js");
    const { SceneAssetLibrary, SCENE_LIBRARY_LIMITS } = await import("../src/web-scene-asset-library.js");
    const { createSceneStore } = await import("../src/web-scenes.js");
    const office = new OfficeSkinStore(dir), library = new SceneAssetLibrary(dir);
    const scenes = createSceneStore(dir);
    const person = "fixture-owner";
    const scene = scenes.put(person, { name: "Example", html: "<p>Example</p>", manifest: {} });
    if (!scene.ok) throw new Error(scene.error);
    const configured = scenes.setSettings(person, scene.value.id, { features: { assetCatalog: true } });
    if (!configured.ok) throw new Error(configured.error);
    expect(SKIN_LIMITS.packs).toBe(count);
    expect(SCENE_LIBRARY_LIMITS.packs).toBe(count);
    const members = [];
    const legacyId = "fixture_pack_namespace";
    const atlas = "ui/atlas.png";
    for (let i = 0; i <= count; i++) {
      const character = `character${i}`;
      const id = i === 0 ? `${legacyId}-common` : `${legacyId}-char-${character}`;
      // Pack identifiers are at most 40 characters.
      const file = i === 0 ? atlas : `chars/${character}/normal.png`;
      const versionTag = `meta/build-${i.toString(16).padStart(16, "0")}.png`;
      const strip = (src: string) => ({ src, frames: 1, w: 1, h: 1, row: 0, col: 0, fps: 0 });
      const bundle = { manifest: { format: 1, id, characters: { default: { idle: strip(file), stand: strip(versionTag) } } },
        files: { [file]: pixel, [versionTag]: pixel } };
      const skin = office.add(bundle, "fixture");
      const kept = library.put(person, configured.value, bundle);
      if (i === count) {
        expect(skin).toMatchObject({ ok: false, error: "skins_quota" });
        expect(kept).toMatchObject({ ok: false, error: "scene_library_quota" });
      } else {
        if (!skin.ok || !kept.ok) throw new Error(JSON.stringify({ i, skin, kept }));
        expect(kept.sha).toBe(skin.pack.sha);
        members.push({ id, sha: kept.sha, versionTag, files: [file, versionTag] });
      }
    }
    const files = members.flatMap(member => member.files);
    for (const mode of ["split", "catalog"]) {
      const set = { legacyId, members, ...(mode === "catalog" ? { version: 2 } : {}) };
      const html = `<script id="content" type="application/json">${JSON.stringify({ artwork: {
        atlas, files, packId: members[0]!.id, versionTag: members[0]!.versionTag, packageSet: set,
      } })}</script>`;
      expect(sceneAssetSuite(html, mode === "catalog", mode === "split")?.byName.size).toBe(files.length);
    }
    const sets = new PackSetStore(new OfficeSkinStore(dir));
    const body = { id: "fixture", name: "Example", members: members.map(({ id, sha }) => ({ pack: id, sha })) };
    expect(sets.writeBodyLimit()).toBeGreaterThan(Buffer.byteLength(JSON.stringify(body)));
    if (count > 200) expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(16 * 1024);
    expect(sets.put(body).ok).toBe(true);
    expect(sets.sceneAssets(body.id)?.files.length).toBe(files.length);
    const last = members.at(-1)!;
    const reloaded = new SceneAssetLibrary(dir);
    expect(reloaded.list(person, scene.value.id)).toHaveLength(count);
    expect(reloaded.picture(person, scene.value.id, { ...last, label: "Example" }, last.files[0]!)).toBeInstanceOf(Buffer);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
