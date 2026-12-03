/**
 * #4567: a pack set — one shared pack plus one pack per student — declared by the host, never by a scene. The scene
 * never names a member, a path or a URL: it asks for a file by its exact name, and the host answers from the active
 * set's members only. The set is checked when it is saved (every member exists at the version named, no file name is
 * used twice across members, each member is within its per-pack limits, at most SKIN_LIMITS.packs members). It is
 * checked again at each use: a member replaced in place (office_packs) or removed gives "unavailable" for that
 * member's files, and the scene keeps running with the rest. Limits stay per pack, so one large student cannot crowd
 * out the others.
 *
 * The packs and their versions live in the pack store (OfficeSkinStore); the set is stored with them by the caller. This
 * module is pure: it reads the records it is given.
 */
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
