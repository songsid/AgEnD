import { SCENE_FONT_BYTES, sceneFontName } from "./ui/test-room-features.js";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { PACK_DIGEST, PACK_ID, SCENE_LIBRARY_PACKS, sceneAssetSuite, type SceneAssetMember } from "./scene-asset-suite.js";
import { checkSkinUpload, skinFileNameOk, SKIN_LIMITS } from "./web-office-skins.js";
import type { SceneMeta, SceneStore } from "./web-scenes.js";

// Reject oversized or mislabeled containers before storage. The browser validates
// the actual font tables through FontFace before registering the face.
function fontHeader(b: Buffer): boolean {
  return b.length > 48 && b.length <= SCENE_FONT_BYTES && b.readUInt32BE(0) === 0x774f4632 &&
    [0x00010000, 0x4f54544f].includes(b.readUInt32BE(4)) && b.readUInt32BE(8) === b.length &&
    b.readUInt16BE(12) > 0 && b.readUInt16BE(12) <= 128 && b.readUInt16BE(14) === 0 &&
    b.readUInt32BE(16) >= 12 + 16 * b.readUInt16BE(12) && b.readUInt32BE(16) <= 16 * 1024 * 1024 &&
    b.readUInt32BE(20) > 0 && b.readUInt32BE(20) <= b.length - 48;
}

const SCENE = /^[0-9a-f]{12}$/;
const OWNER = /^[0-9a-f]{32}$/;
const STAGING = /^\.stage-[A-Za-z0-9]{6}$/;
const MiB = 1024 * 1024;
export const SCENE_LIBRARY_LIMITS = { packs: SCENE_LIBRARY_PACKS, versions: 8192, bytes: 8 * 1024 ** 3, packBytes: 55 * MiB, packPixels: 96 * MiB };
export const SCENE_LIBRARY_WIRE_BYTES = Math.ceil(SCENE_LIBRARY_LIMITS.packBytes * 4 / 3) + SKIN_LIMITS.manifestBytes + 64 * 1024;
type Entry = { owner: string; scene: string; id: string; sha: string; bytes: number };
type StoredPack = { id: string; sha: string; name: string; files: Record<string, string> };
const ownerKey = (person: string) => createHash("sha256").update(`agend-scene-assets:${person}`).digest("hex").slice(0, 32);
const contentId = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex").slice(0, 32);
const indexBytes = SCENE_LIBRARY_LIMITS.versions * 256 + 1024;
const entryKey = (e: Entry) => `${e.owner}/${e.scene}/${e.id}/${e.sha}`;

function missingFile(error: unknown) { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }

/** Immutable skin packs scoped to a person's uploaded scene. The index is the publication boundary. */
export class SceneAssetLibrary {
  private readonly root: string;
  private readonly indexPath: string;
  private cache?: { fingerprint: string; entries: ReadonlyMap<string, Entry> };
  private uploading = false;
  private recovered = false;
  private indexExpected = false;

  constructor(dataDir: string) {
    this.root = join(dataDir, "web-scene-assets");
    this.indexPath = join(this.root, "index.json");
  }

  /** Bound upload buffering across requests for this host, before the request body is read. */
  acquireUpload(): (() => void) | null {
    if (this.uploading) return null;
    this.uploading = true;
    return () => { this.uploading = false; };
  }

  private entries(): ReadonlyMap<string, Entry> | undefined {
    try {
      const stat = statSync(this.indexPath, { bigint: true });
      this.indexExpected = true;
      if (stat.size > indexBytes) throw new Error("Scene asset index is too large.");
      const fingerprint = `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
      if (this.cache?.fingerprint === fingerprint) return this.cache.entries;
      const value: unknown = JSON.parse(readFileSync(this.indexPath, "utf8"));
      if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 ||
          !("entries" in value) || !Array.isArray(value.entries) || value.entries.length > SCENE_LIBRARY_LIMITS.versions) {
        throw new Error("Invalid scene asset index.");
      }
      const entries = new Map<string, Entry>();
      for (const e of value.entries as Entry[]) {
        if (!e || typeof e.owner !== "string" || !OWNER.test(e.owner) || typeof e.scene !== "string" || !SCENE.test(e.scene) ||
            typeof e.id !== "string" || !PACK_ID.test(e.id) || typeof e.sha !== "string" || !PACK_DIGEST.test(e.sha) ||
            !Number.isSafeInteger(e.bytes) || e.bytes < 1 || entries.has(entryKey(e))) throw new Error("Invalid scene asset entry.");
        entries.set(entryKey(e), e);
      }
      this.cache = { fingerprint, entries };
      return entries;
    } catch (error) {
      if (missingFile(error)) return undefined;
      throw error;
    }
  }

  private lookup(person: string, scene: string, id: string, sha: string): Entry | undefined {
    if (!SCENE.test(scene) || !PACK_ID.test(id) || !PACK_DIGEST.test(sha)) return;
    return this.entries()?.get(entryKey({ owner: ownerKey(person), scene, id, sha, bytes: 0 }));
  }

  private path(e: Entry): string { return join(this.root, e.owner, e.scene, e.id, e.sha); }

  private recoverUnpublished(entries: ReadonlyMap<string, Entry> | undefined): void {
    if (this.recovered) return;
    this.recovered = true;
    // Run only once per coordinator and never turn a cleanup failure into an upload failure.
    const warn = (operation: string, error: unknown) =>
      console.warn(`[scene assets] Offline cleanup could not ${operation} (${(error as NodeJS.ErrnoException)?.code ?? "unknown error"}).`);
    const directoryNames = (path: string, pattern: RegExp): string[] => {
      try {
        return readdirSync(path, { withFileTypes: true })
          .filter(entry => entry.isDirectory() && pattern.test(entry.name))
          .map(entry => entry.name);
      } catch (error) {
        if (!missingFile(error)) {
          if (!entries) this.indexExpected = true;
          warn("read a library folder", error);
        }
        return [];
      }
    };
    const remove = (path: string) => {
      try { rmSync(path, { recursive: true, force: true }); }
      catch (error) { warn("remove an unpublished folder", error); }
    };
    try {
      const root = lstatSync(this.root, { throwIfNoEntry: false });
      if (!root) return;
      if (!root.isDirectory()) {
        if (!entries) this.indexExpected = true;
        return;
      }
    } catch (error) {
      if (!entries) this.indexExpected = true;
      warn("inspect the library root", error);
      return;
    }
    for (const owner of directoryNames(this.root, OWNER)) {
      const ownerDir = join(this.root, owner);
      for (const scene of directoryNames(ownerDir, SCENE)) {
        const sceneDir = join(ownerDir, scene);
        for (const id of directoryNames(sceneDir, PACK_ID)) {
          const packDir = join(sceneDir, id);
          for (const sha of directoryNames(packDir, PACK_DIGEST)) {
            if (!entries) this.indexExpected = true;
            else if (!entries.has(entryKey({ owner, scene, id, sha, bytes: 0 }))) {
              remove(join(packDir, sha));
            }
          }
          for (const stage of directoryNames(packDir, STAGING)) remove(join(packDir, stage));
        }
      }
    }
  }

  private kept(entry: Entry): StoredPack | null {
    const path = join(this.path(entry), "pack.json");
    try {
      if (statSync(path).size > SKIN_LIMITS.manifestBytes) return null;
      const value = JSON.parse(readFileSync(path, "utf8")) as StoredPack | null;
      if (!value || value.id !== entry.id || value.sha !== entry.sha || typeof value.name !== "string" ||
          !value.files || typeof value.files !== "object" || Array.isArray(value.files) ||
          Object.keys(value.files).length > SKIN_LIMITS.files ||
          !Object.entries(value.files).every(([name, id]) => (skinFileNameOk(name) || sceneFontName(name)) && typeof id === "string" && PACK_DIGEST.test(id))) return null;
      return value;
    } catch (error) { if (missingFile(error)) return null; throw error; }
  }

  matches(person: string, scene: string, member: SceneAssetMember): boolean {
    const entry = this.lookup(person, scene, member.id, member.sha);
    const pack = entry && this.kept(entry);
    return !!pack && Object.keys(pack.files).length === member.files.length &&
      member.files.every(name => Object.hasOwn(pack.files, name));
  }

  picture(person: string, scene: string, member: SceneAssetMember, name: string) {
    return skinFileNameOk(name) ? this.file(person, scene, member, name) : null;
  }

  font(person: string, scene: string, member: SceneAssetMember, name: string) {
    return sceneFontName(name) ? this.file(person, scene, member, name) : null;
  }

  private file(person: string, scene: string, member: SceneAssetMember, name: string): Buffer | null {
    const entry = this.lookup(person, scene, member.id, member.sha);
    const pack = entry && this.kept(entry);
    if (!entry || !pack || !member.files.includes(name) || !Object.hasOwn(pack.files, name) ||
        Object.keys(pack.files).length !== member.files.length || !member.files.every(file => Object.hasOwn(pack.files, file))) return null;
    const id = pack.files[name]!;
    try {
      const font = sceneFontName(name);
      const path = join(this.path(entry), id + (font ? ".woff2" : ".png"));
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > (font ? SCENE_FONT_BYTES : SKIN_LIMITS.fileBytes)) return null;
      const bytes = readFileSync(path);
      return contentId(bytes) === id && (!font || fontHeader(bytes)) ? bytes : null;
    } catch (error) { if (missingFile(error)) return null; throw error; }
  }

  list(person: string, scene: string) {
    const owner = ownerKey(person);
    return [...(this.entries()?.values() ?? [])].filter(e => e.owner === owner && e.scene === scene)
      .map(({ id, sha, bytes }) => ({ id, sha, bytes }));
  }

  /** The dashboard must pass the current owner's scene metadata after reading the upload. */
  put(person: string, scene: SceneMeta, body: unknown) {
    if (scene.features?.assetCatalog !== true || !SCENE.test(scene.id)) return { ok: false as const, status: 404, error: "scene_library_disabled" };
    // Only private scene packs can have a font. Keep Office uploads image-only.
    let font: { name: string; bytes: Buffer } | undefined;
    if (body && typeof body === "object" && "fontFile" in body) {
      const { fontFile, files, ...rest } = body as Record<string, unknown>;
      const invalid = { ok: false as const, status: 400, error: "skin_invalid" };
      if (!sceneFontName(fontFile) || !files || typeof files !== "object" || Array.isArray(files) ||
          Object.keys(files).length > SKIN_LIMITS.files) return invalid;
      const { [fontFile]: encoded, ...images } = files as Record<string, unknown>;
      if (typeof encoded !== "string" || encoded.length > Math.ceil(SCENE_FONT_BYTES / 3) * 4) return invalid;
      const bytes = Buffer.from(encoded, "base64");
      if (!fontHeader(bytes) || bytes.toString("base64") !== encoded) return invalid;
      font = { name: fontFile, bytes };
      body = { ...rest, files: images };
    }
    const checked = checkSkinUpload(body, person, Date.now(), SCENE_LIBRARY_LIMITS);
    if (!checked.ok) return checked;
    const { record, pictures } = checked;
    const files = Object.fromEntries(Object.entries(record.files).map(([name, file]) => [name, file.id]));
    if (font) {
      if (record.bytes + font.bytes.length > SCENE_LIBRARY_LIMITS.packBytes)
        return { ok: false as const, status: 413, error: "skin_too_large" };
      files[font.name] = contentId(font.bytes);
      record.sha = contentId(Buffer.from(JSON.stringify({ manifest: record.manifest, files })));
    }
    const manifest = JSON.stringify({ id: record.id, sha: record.sha, name: record.name, files });
    const entry = { owner: ownerKey(person), scene: scene.id, id: record.id, sha: record.sha,
      bytes: [...pictures.values()].reduce((sum, bytes) => sum + bytes.length, Buffer.byteLength(manifest) + (font?.bytes.length ?? 0)) };
    const key = entryKey(entry);
    const index = this.entries();
    this.recoverUnpublished(index);
    // A new empty index would make previously published versions look like orphans on the next start.
    if (!index && this.indexExpected) return {
      ok: false as const, status: 409, error: "scene_library_index_missing",
      detail: "Existing asset versions are still on disk. Restore the library index before uploading.",
    };
    const entries = index ?? new Map<string, Entry>();
    const existing = entries.get(key);
    if (existing) return { ok: true as const, id: entry.id, sha: entry.sha, bytes: existing.bytes };
    const kept = new Set(this.list(person, scene.id).map(p => p.id));
    if ((!kept.has(entry.id) && kept.size >= SCENE_LIBRARY_LIMITS.packs) || entries.size >= SCENE_LIBRARY_LIMITS.versions ||
        [...entries.values()].reduce((sum, row) => sum + row.bytes, entry.bytes) > SCENE_LIBRARY_LIMITS.bytes) {
      return { ok: false as const, status: 413, error: "scene_library_quota" };
    }

    const parent = join(this.root, entry.owner, entry.scene, entry.id);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const staging = mkdtempSync(join(parent, ".stage-"));
    const destination = this.path(entry);
    let created = false;
    try {
      // An interrupted writer might have left an unindexed directory. It is never served and can be replaced.
      rmSync(destination, { recursive: true, force: true });
      for (const [id, bytes] of pictures) writeFileSync(join(staging, id + ".png"), bytes, { mode: 0o600 });
      if (font) writeFileSync(join(staging, files[font.name] + ".woff2"), font.bytes, { mode: 0o600 });
      writeFileSync(join(staging, "pack.json"), manifest, { mode: 0o600 });
      renameSync(staging, destination);
      created = true;
      atomicWriteFileSync(this.indexPath, JSON.stringify({ version: 1, entries: [...entries.values(), entry] }), { mode: 0o600 });
      this.indexExpected = true;
      return { ok: true as const, id: entry.id, sha: entry.sha, bytes: entry.bytes };
    } catch (error) {
      if (created) rmSync(destination, { recursive: true, force: true });
      throw error;
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  remove(person: string, scene: string, id: string, sha: string): boolean {
    const entry = this.lookup(person, scene, id, sha);
    if (!entry) return false;
    const key = entryKey(entry);
    this.removeEntries(e => entryKey(e) === key);
    return true;
  }

  removeScene(person: string, scene: string): void {
    const owner = ownerKey(person);
    this.removeEntries(e => e.owner === owner && e.scene === scene);
  }

  private removeEntries(matches: (entry: Entry) => boolean): void {
    const entries = [...(this.entries()?.values() ?? [])];
    const removed = entries.filter(matches);
    if (!removed.length) return;
    atomicWriteFileSync(this.indexPath, JSON.stringify({ version: 1, entries: entries.filter(e => !matches(e)) }), { mode: 0o600 });
    for (const entry of removed) rmSync(this.path(entry), { recursive: true, force: true });
  }
}

/** Only read the HTML to discover routes for an opted-in scene; changed content gets a new cache key. */
export class SceneAssetSuites {
  private readonly cache = new Map<string, ReturnType<typeof sceneAssetSuite>>();

  get(store: SceneStore, person: string, meta: SceneMeta) {
    const catalog = meta.features?.assetCatalog === true;
    const multiPack = meta.features?.multiPack === true;
    if (!catalog && !multiPack) return undefined;
    const key = JSON.stringify([person, meta.id, meta.sha256, catalog, multiPack]);
    if (this.cache.has(key)) return this.cache.get(key);
    const doc = store.get(person, meta.id);
    if (!doc.ok) return null;
    const result = sceneAssetSuite(doc.value.html, catalog, multiPack);
    if (this.cache.size >= 16) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, result);
    return result;
  }
}
