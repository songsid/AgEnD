/**
 * #4567: each person's own Test Room scenes — one HTML file and its manifest each, kept in that person's own bucket
 * (`<dataDir>/web-scenes/<sha256 of the person key>/`), never listed or served to anyone else. With them: the
 * person's per-scene switches (scene actions and agent signals, each off until they turn it on), the pack set the scene draws from, and the
 * state the scene keeps between visits (manifest fields declared `persist: true`, such as a mood).
 *
 * The HTML is only ever run inside the preview listener's sandboxed `/scene` frame (web-preview.ts); the dashboard
 * origin hands it out as JSON data, never as a document. The manifest is checked at upload (parseSceneManifest) and the
 * checked form is kept, so call time checks against exactly what the person uploaded.
 *
 * Person removal (person-removal.ts) purges the whole bucket: scenes, saved state and set selections.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { enabledSceneFeatures, MAX_SCENE_SAVE_BYTES, MAX_SCENE_STATE_BYTES, parseSceneFeaturePatch, type SceneFeatures } from "./ui/test-room-features.js";
import { checkedState, manifestJson, manifestUsesExpandedEnums, parseSceneManifest, type SceneManifest } from "./scene-actions.js";

export const SCENE_LIMITS = {
  /** Scenes a person keeps. */
  scenes: 8,
  /** One scene's HTML (UTF-8 bytes). */
  htmlBytes: 8 * 1024 * 1024,
  /** All of a person's scenes together. */
  personBytes: 32 * 1024 * 1024,
  /** A manifest, serialized. */
  manifestBytes: 32 * 1024,
  /** A scene's name, in characters. */
  nameChars: 40,
} as const;

export interface SceneMeta {
  id: string; name: string; bytes: number; sha256: string; updatedAt: number;
  /** The person's switch for agent actions in this scene: off until they turn it on. */
  actions: boolean;
  /**
   * The person's switch for agent signals in this scene (test-room.ts signal*): when the agents in the room sent each
   * other a message (`traffic`) and when one was talked to or answered (`heard` / `answered`) — times only, never text.
   * Off until they turn it on.
   */
  signals: boolean;
  /** The pack set the scene's pictures come from (web-office-pack-sets.ts), or null. */
  packSet: string | null;
  /** Compatibility features separately enabled by the person for this scene. */
  features?: SceneFeatures;
  /** An owner-set byte limit enables the private JSON save. Omitted means the legacy state-only behavior. */
  saveBytes?: number;
  stateBytes?: number;
  manifest: SceneManifest;
}
export type SceneResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string; detail?: string };

const ID = /^[0-9a-f]{12}$/;
const SET_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** The hash the upload and the run agree on: lower-case hex SHA-256 of the HTML's UTF-8 bytes. */
export const sceneSha256 = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");
const oneLine = (v: unknown) => String(v ?? "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
const ensure = (dir: string) => { if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 }); };

/** The view of a scene the page and the tools read: what is kept, plus whether any state persists. */
export const sceneView = (m: SceneMeta) => ({ ...m, persists: Boolean(m.saveBytes) || m.manifest.state.some(f => f.persist === true) });
const saveLimit = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 2 && value <= MAX_SCENE_SAVE_BYTES;
const stateLimit = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 2048 && value <= MAX_SCENE_STATE_BYTES;
const saveObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

export function createSceneStore(dataDir: string, now: () => number = () => Date.now()) {
  const root = join(dataDir, "web-scenes");
  const bucket = (person: string) => join(root, createHash("sha256").update(`agend-scene-v1:${person}`).digest("hex").slice(0, 32));
  const indexOf = (dir: string): SceneMeta[] => {
    try {
      const j = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as unknown;
      if (!Array.isArray(j)) return [];
      const out: SceneMeta[] = [];
      for (const m of j as Array<Record<string, unknown>>) {
        if (!m || typeof m.id !== "string" || !ID.test(m.id) || typeof m.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(m.sha256)) continue;
        // The kept manifest is checked again on every read: a file edited by hand never widens what an agent may do.
        const parsed = parseSceneManifest(m.manifest);
        if (!parsed.ok) continue;
        const features = enabledSceneFeatures(parseSceneFeaturePatch(m.features));
        out.push({ ...(Object.keys(features).length ? { features } : {}), ...
          (saveLimit(m.saveBytes) ? { saveBytes: m.saveBytes } : {}),
          ...(stateLimit(m.stateBytes) ? { stateBytes: m.stateBytes } : {}), id: m.id, name: String(m.name ?? "").slice(0, 200), bytes: Number(m.bytes) || 0, sha256: m.sha256, updatedAt: Number(m.updatedAt) || 0,
          actions: m.actions === true, signals: m.signals === true, packSet: typeof m.packSet === "string" && SET_ID.test(m.packSet) ? m.packSet : null, manifest: parsed.manifest });
      }
      return out;
    } catch { return []; }
  };
  // Kept in the shape it was uploaded in, so the read above checks it with the same parser.
  const writeIndex = (dir: string, list: SceneMeta[]) => { ensure(dir); atomicWriteFileSync(join(dir, "index.json"), JSON.stringify(list.map(m => ({ ...m, manifest: manifestJson(m.manifest) }))), { mode: 0o600 }); };

  return {
    list(person: string): SceneMeta[] { return indexOf(bucket(person)); },

    meta(person: string, id: string): SceneMeta | null { return ID.test(id) ? indexOf(bucket(person)).find(m => m.id === id) ?? null : null; },

    /** The scene with its HTML; refused when the HTML no longer hashes to what the upload recorded. */
    get(person: string, id: string): SceneResult<SceneMeta & { html: string }> {
      const meta = this.meta(person, id);
      if (!meta) return { ok: false, status: 404, error: "scene_unknown" };
      try {
        const html = readFileSync(join(bucket(person), `${id}.html`), "utf8");
        if (sceneSha256(html) !== meta.sha256) return { ok: false, status: 409, error: "scene_changed" };
        return { ok: true, value: { ...meta, html } };
      } catch { return { ok: false, status: 404, error: "scene_unknown" }; }
    },

    /** Upload or replace: the name, the HTML and the manifest, all checked here. A replaced scene keeps its switches off-or-on as they were. */
    put(person: string, body: unknown): SceneResult<SceneMeta> {
      const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as { id?: unknown; name?: unknown; html?: unknown; manifest?: unknown };
      if (typeof b.html !== "string" || !b.html.trim()) return { ok: false, status: 400, error: "scene_empty" };
      const bytes = Buffer.byteLength(b.html, "utf8");
      if (bytes > SCENE_LIMITS.htmlBytes) return { ok: false, status: 413, error: "scene_too_large" };
      const name = [...oneLine(b.name)].slice(0, SCENE_LIMITS.nameChars).join("");
      if (!name) return { ok: false, status: 400, error: "scene_name" };
      let manifestBytes = 0;
      try { manifestBytes = Buffer.byteLength(JSON.stringify(b.manifest ?? null), "utf8"); } catch { return { ok: false, status: 400, error: "scene_manifest", detail: "The manifest is not JSON." }; }
      if (manifestBytes > SCENE_LIMITS.manifestBytes) return { ok: false, status: 413, error: "scene_manifest", detail: `The manifest is over ${SCENE_LIMITS.manifestBytes} bytes.` };
      const parsed = parseSceneManifest(b.manifest);
      if (!parsed.ok) return { ok: false, status: 400, error: parsed.error, detail: parsed.detail };
      const dir = bucket(person), list = indexOf(dir);
      const replacing = typeof b.id === "string" && b.id.length > 0;
      const id = replacing ? b.id as string : randomBytes(6).toString("hex");
      if (!ID.test(id)) return { ok: false, status: 400, error: "scene_id" };
      const had = list.find(m => m.id === id);
      if (replacing && !had) return { ok: false, status: 404, error: "scene_unknown" };
      if (had?.features?.expandedEnums !== true && manifestUsesExpandedEnums(parsed.manifest)) {
        return { ok: false, status: 400, error: "scene_manifest", detail: "Enable expanded enums in this scene's settings before uploading this manifest." };
      }
      if (!had && list.length >= SCENE_LIMITS.scenes) return { ok: false, status: 409, error: "scene_too_many" };
      const others = list.filter(m => m.id !== id).reduce((n, m) => n + m.bytes, 0);
      if (others + bytes > SCENE_LIMITS.personBytes) return { ok: false, status: 413, error: "scene_quota" };
      ensure(dir);
      atomicWriteFileSync(join(dir, `${id}.html`), b.html, { mode: 0o600 });
      const meta: SceneMeta = { ...(had?.features ? { features: had.features } : {}),
        ...(had?.saveBytes ? { saveBytes: had.saveBytes } : {}), ...(had?.stateBytes ? { stateBytes: had.stateBytes } : {}), id, name, bytes, sha256: sceneSha256(b.html), updatedAt: now(), actions: had?.actions ?? false, signals: had?.signals ?? false, packSet: had?.packSet ?? null, manifest: parsed.manifest };
      writeIndex(dir, [...list.filter(m => m.id !== id), meta]);
      // A new manifest may declare other state: what was saved under the old one is checked against it, the rest goes.
      if (had) this.writeSaved(person, id, this.readSaved(person, id));
      return { ok: true, value: meta };
    },

    remove(person: string, id: string): SceneResult<true> {
      const dir = bucket(person), list = indexOf(dir);
      if (!ID.test(id) || !list.some(m => m.id === id)) return { ok: false, status: 404, error: "scene_unknown" };
      writeIndex(dir, list.filter(m => m.id !== id));
      for (const f of [`${id}.html`, `${id}.state.json`, `${id}.save.json`]) { try { rmSync(join(dir, f), { force: true }); } catch { /* gone */ } }
      return { ok: true, value: true };
    },

    /** The person's switches for one scene: scene actions and agent signals (booleans) and the pack set (an id, or null for none). */
    setSettings(person: string, id: string, patch: { actions?: unknown; signals?: unknown; packSet?: unknown; features?: unknown; saveBytes?: unknown; stateBytes?: unknown }): SceneResult<SceneMeta> {
      const dir = bucket(person), list = indexOf(dir), meta = list.find(m => m.id === id);
      if (!ID.test(id) || !meta) return { ok: false, status: 404, error: "scene_unknown" };
      if (patch.actions !== undefined && typeof patch.actions !== "boolean") return { ok: false, status: 400, error: "scene_actions" };
      if (patch.signals !== undefined && typeof patch.signals !== "boolean") return { ok: false, status: 400, error: "scene_signals" };
      if (patch.packSet !== undefined && patch.packSet !== null && (typeof patch.packSet !== "string" || !SET_ID.test(patch.packSet))) return { ok: false, status: 400, error: "scene_pack_set" };
      if (patch.saveBytes !== undefined && patch.saveBytes !== 0 && !saveLimit(patch.saveBytes)) {
        return { ok: false, status: 400, error: "scene_save_limit" };
      }
      if (patch.stateBytes !== undefined && patch.stateBytes !== 0 && !stateLimit(patch.stateBytes)) {
        return { ok: false, status: 400, error: "scene_state_limit" };
      }
      const featurePatch = patch.features === undefined ? {} : parseSceneFeaturePatch(patch.features);
      if (featurePatch === null) return { ok: false, status: 400, error: "scene_features" };
      const features = enabledSceneFeatures(meta.features, featurePatch);
      const next: SceneMeta = { ...meta, ...(patch.actions !== undefined ? { actions: patch.actions as boolean } : {}),
        ...(patch.signals !== undefined ? { signals: patch.signals as boolean } : {}), ...(patch.packSet !== undefined ? { packSet: patch.packSet as string | null } : {}) };
      if (saveLimit(patch.saveBytes)) next.saveBytes = patch.saveBytes;
      else if (patch.saveBytes === 0) delete next.saveBytes;
      if (stateLimit(patch.stateBytes)) next.stateBytes = patch.stateBytes;
      else if (patch.stateBytes === 0) delete next.stateBytes;
      if (Object.keys(features).length) next.features = features;
      else delete next.features;
      writeIndex(dir, list.map(m => (m.id === id ? next : m)));
      return { ok: true, value: next };
    },

    /** The state kept between visits: the manifest's `persist` fields only, each checked. Unreadable reads as none. */
    readSaved(person: string, id: string): Record<string, unknown> {
      const meta = this.meta(person, id);
      if (!meta) return {};
      let raw: unknown = null;
      try { raw = JSON.parse(readFileSync(join(bucket(person), `${id}.state.json`), "utf8")); } catch { return {}; }
      return persisted(meta, raw);
    },
    writeSaved(person: string, id: string, data: unknown): SceneResult<Record<string, unknown>> {
      const meta = this.meta(person, id);
      if (!meta) return { ok: false, status: 404, error: "scene_unknown" };
      const kept = persisted(meta, data);
      const file = join(bucket(person), `${id}.state.json`);
      if (!Object.keys(kept).length) { try { rmSync(file, { force: true }); } catch { /* gone */ } return { ok: true, value: kept }; }
      atomicWriteFileSync(file, JSON.stringify(kept), { mode: 0o600 });
      return { ok: true, value: kept };
    },
    /** The opaque save is separate from the state declared in the manifest. */
    readSave(person: string, id: string): Record<string, unknown> | null {
      if (!this.meta(person, id)?.saveBytes) return null;
      const path = join(bucket(person), `${id}.save.json`);
      try {
        if (statSync(path).size > MAX_SCENE_SAVE_BYTES) return null;
        const value: unknown = JSON.parse(readFileSync(path, "utf8"));
        return saveObject(value) ? value : null;
      } catch { return null; }
    },
    writeSave(person: string, id: string, data: unknown): SceneResult<true> {
      const meta = this.meta(person, id);
      if (!meta) return { ok: false, status: 404, error: "scene_unknown" };
      if (!meta.saveBytes) return { ok: false, status: 403, error: "scene_save_disabled" };
      if (!saveObject(data)) return { ok: false, status: 400, error: "scene_save_data" };
      let text: string;
      try { text = JSON.stringify(data); }
      catch { return { ok: false, status: 400, error: "scene_save_data" }; }
      if (typeof text !== "string") return { ok: false, status: 400, error: "scene_save_data" };
      if (Buffer.byteLength(text, "utf8") > meta.saveBytes) return { ok: false, status: 413, error: "scene_save_too_large" };
      atomicWriteFileSync(join(bucket(person), `${id}.save.json`), text, { mode: 0o600 });
      return { ok: true, value: true };
    },

    /** The visible reset: the saved state goes. */
    resetSaved(person: string, id: string): SceneResult<true> {
      if (!this.meta(person, id)) return { ok: false, status: 404, error: "scene_unknown" };
      for (const file of [`${id}.state.json`, `${id}.save.json`]) {
        try { rmSync(join(bucket(person), file), { force: true }); } catch { /* gone */ }
      }
      return { ok: true, value: true };
    },

    /** Person removal: the whole bucket — scenes, HTML, saved state, set selections. Other people's stay. */
    purge(person: string): boolean {
      const dir = bucket(person);
      if (!existsSync(dir)) return false;
      rmSync(dir, { recursive: true, force: true });
      return true;
    },

    /** For tests and the docs: how many people have a bucket (never who). */
    buckets(): number { try { return readdirSync(root).filter(d => statSync(join(root, d)).isDirectory()).length; } catch { return 0; } },
  };
}
export type SceneStore = ReturnType<typeof createSceneStore>;

/** The `persist: true` fields of a state, checked (text allowed: it is the person's own scene, read back by them). */
function persisted(meta: SceneMeta, raw: unknown): Record<string, unknown> {
  const keep = new Set(meta.manifest.state.filter(f => f.persist === true).map(f => f.key));
  if (!keep.size) return {};
  const all = checkedState(meta.manifest, raw, true, meta.stateBytes, meta.features);
  return Object.fromEntries(Object.entries(all).filter(([k]) => keep.has(k)));
}
