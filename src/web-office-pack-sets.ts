/**
 * #4567: a pack set — one shared pack plus one pack per student — declared by the host, never by a scene. The scene
 * never names a member, a path or a URL: it asks for a file by its exact name, and the host answers from the active
 * set's members only. The set is checked when it is saved (every member exists at the version named, no file name is
 * used twice across members, each member is within its per-pack limits, at most SKIN_LIMITS.packs members). It is
 * checked again at each use: a member replaced in place (office_packs) or removed gives "unavailable" for that
 * member's files, and the scene keeps running with the rest. Limits stay per pack, so one large student cannot crowd
 * out the others.
 *
 * The packs and their versions live in the pack store (OfficeSkinStore); the sets are stored with them (PackSetStore).
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { SKIN_LIMITS, type SkinFile, type SkinRecord } from "./web-office-skins.js";

const ID = /^[A-Za-z0-9_-]{1,40}$/;

export interface PackSetMember { pack: string; sha: string }
export interface PackSet { id: string; name: string; members: PackSetMember[] }
export type PackSetRefusal = { ok: false; error: string; message: string };
export type PackFile = { ok: true; pack: string; file: SkinFile } | { ok: false; error: "unavailable"; message: string };

const refuse = (error: string, message: string): PackSetRefusal => ({ ok: false, error, message });

/** Checked at save: a refusal names the rule that broke, or ok. */
export function checkPackSet(set: PackSet, packs: ReadonlyMap<string, SkinRecord>): { ok: true } | PackSetRefusal {
  if (!ID.test(set.id)) return refuse("id", "The set id is 1–40 letters, digits, - or _.");
  if (!set.members.length || set.members.length > SKIN_LIMITS.packs) return refuse("members", `A set has 1 to ${SKIN_LIMITS.packs} member packs.`);
  const seenPacks = new Set<string>(), names = new Map<string, string>();
  for (const m of set.members) {
    if (seenPacks.has(m.pack)) return refuse("duplicate_pack", `Pack "${m.pack}" is in the set twice.`);
    seenPacks.add(m.pack);
    const rec = packs.get(m.pack);
    if (!rec) return refuse("missing", `Member "${m.pack}" is not in the pack store.`);
    if (rec.sha !== m.sha) return refuse("version", `Member "${m.pack}" is at version ${rec.sha}, not ${m.sha}.`);
    const files = Object.entries(rec.files);
    if (files.length > SKIN_LIMITS.files) return refuse("limits", `Member "${m.pack}" has more than ${SKIN_LIMITS.files} files.`);
    const bytes = files.reduce((sum, [, f]) => sum + f.bytes, 0);
    if (bytes > SKIN_LIMITS.packBytes) return refuse("limits", `Member "${m.pack}" is larger than ${SKIN_LIMITS.packBytes} bytes.`);
    for (const [name] of files) {
      const owner = names.get(name);
      if (owner !== undefined) return refuse("file_name", `File "${name}" is in both "${owner}" and "${m.pack}".`);
      names.set(name, m.pack);
    }
  }
  return { ok: true };
}

/**
 * A file of the set, by its exact name, read from the live store. Only the member that holds the name answers; a member
 * that is missing or at another version than the set names makes its files unavailable, nothing else.
 */
export function resolvePackFile(set: PackSet, packs: ReadonlyMap<string, SkinRecord>, name: string): PackFile {
  const unavailable = (message: string): PackFile => ({ ok: false, error: "unavailable", message });
  for (const m of set.members) {
    const rec = packs.get(m.pack);
    if (!rec || !Object.hasOwn(rec.files, name)) continue;
    if (rec.sha !== m.sha) return unavailable(`"${name}" is in "${m.pack}", which is no longer at the version the set names.`);
    return { ok: true, pack: m.pack, file: rec.files[name]! };
  }
  return unavailable(`No file "${name}" in this set.`);
}

/** At most this many sets are kept. */
export const PACK_SET_LIMITS = { sets: 32, name: 60 } as const;
const SHA = /^[A-Za-z0-9_-]{1,128}$/;
const NAME_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff<>]/;

/** A set as a request names it: id, name, members [{pack, sha}] — nothing else. */
export function parsePackSet(raw: unknown): PackSet | PackSetRefusal {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return refuse("body", "A set is {id, name, members: [{pack, sha}]}.");
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).some(k => !["id", "name", "members"].includes(k))) return refuse("body", "A set has id, name and members only.");
  if (typeof r.id !== "string" || !ID.test(r.id)) return refuse("id", "The set id is 1–40 letters, digits, - or _.");
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!name || [...name].length > PACK_SET_LIMITS.name || NAME_UNSAFE.test(name)) return refuse("name", `The set name is plain text, 1–${PACK_SET_LIMITS.name} characters.`);
  if (!Array.isArray(r.members)) return refuse("members", "members is a list of {pack, sha}.");
  const members: PackSetMember[] = [];
  for (const m of r.members) {
    if (!m || typeof m !== "object" || Array.isArray(m) || Object.keys(m).some(k => k !== "pack" && k !== "sha")) return refuse("members", "Each member is {pack, sha}.");
    const { pack, sha } = m as Record<string, unknown>;
    if (typeof pack !== "string" || !ID.test(pack) || typeof sha !== "string" || !SHA.test(sha)) return refuse("members", "Each member names a pack id and its version (sha).");
    members.push({ pack, sha });
  }
  return { id: r.id, name, members };
}

/** The packs a set is checked against, as the pack store keeps them. */
export interface PackSetSkins { readonly dir: string; records(): { packs: SkinRecord[]; readable: boolean }; picture(id: string, file: string): Buffer | null }

/**
 * The sets, kept with the packs (`<web-office-skins>/pack-sets.json`, a name the pack store never reads as a pack) and
 * written through the pack upload flow (GET/POST /ui/office-pack-sets, DELETE /ui/office-pack-sets/<id>), never fleet config. Saving checks the set
 * against the store as it is now; every use checks it again (resolvePackFile), so a member replaced or deleted since
 * gives "unavailable" for its own files only.
 */
export class PackSetStore {
  private readonly path: string;
  constructor(private readonly skins: PackSetSkins) { this.path = join(skins.dir, "pack-sets.json"); }

  private packs(): Map<string, SkinRecord> { return new Map(this.skins.records().packs.map(r => [r.id, r])); }
  private read(): PackSet[] {
    try {
      const j = JSON.parse(readFileSync(this.path, "utf8")) as unknown;
      if (!Array.isArray(j)) return [];
      return j.map(parsePackSet).filter((s): s is PackSet => !("ok" in s)).slice(0, PACK_SET_LIMITS.sets);
    } catch { return []; }
  }
  private write(sets: PackSet[]): void {
    if (!existsSync(this.skins.dir)) mkdirSync(this.skins.dir, { recursive: true, mode: 0o700 });
    atomicWriteFileSync(this.path, JSON.stringify(sets), { mode: 0o600 });
  }

  /** Every set, with whether it still passes its save-time check against the packs as they are now. */
  list(): Array<PackSet & { ok: boolean; problem?: string }> {
    const packs = this.packs();
    return this.read().map(s => { const c = checkPackSet(s, packs); return c.ok ? { ...s, ok: true } : { ...s, ok: false, problem: c.message }; });
  }
  get(id: string): PackSet | null { return this.read().find(s => s.id === id) ?? null; }

  /** Save (add or replace): checked against the pack store now; nothing is kept on a refusal. */
  put(raw: unknown): { ok: true; set: PackSet } | PackSetRefusal {
    const set = parsePackSet(raw);
    if ("ok" in set) return set;
    const checked = checkPackSet(set, this.packs());
    if (!checked.ok) return checked;
    const sets = this.read(), others = sets.filter(s => s.id !== set.id);
    if (others.length >= PACK_SET_LIMITS.sets) return refuse("sets", `At most ${PACK_SET_LIMITS.sets} sets.`);
    this.write([...others, set]);
    return { ok: true, set };
  }
  remove(id: string): boolean {
    const sets = this.read(), next = sets.filter(s => s.id !== id);
    if (next.length === sets.length) return false;
    this.write(next);
    return true;
  }

  /** `asset.get`: a file of the set by its exact name, from the live store, checked again now. */
  file(setId: string, name: string): { ok: true; pack: string; bytes: Buffer } | { ok: false; error: "unavailable"; message: string } {
    const set = this.get(setId);
    if (!set) return { ok: false, error: "unavailable", message: `No pack set "${setId}".` };
    const found = resolvePackFile(set, this.packs(), name);
    if (!found.ok) return found;
    const bytes = this.skins.picture(found.pack, found.file.id);
    return bytes ? { ok: true, pack: found.pack, bytes } : { ok: false, error: "unavailable", message: `"${name}" could not be read.` };
  }
}
