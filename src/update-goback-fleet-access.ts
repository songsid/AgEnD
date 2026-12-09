/**
 * S-368 (Fable, after S-366): Go back never restores a fleet admin, an allowed user or a looser access mode withdrawn
 * from fleet.yaml after the update.
 *
 * fleet.yaml comes back as it was before the update, and with it each channel's `access` — its `allowed_users` are the
 * fleet admins (fleetAdminGate) and the people it lets in. Removing someone since must stay a removal. For each channel
 * the snapshot's fleet.yaml has (`channel:`, or each `channels:` entry by its `id`, else its `type`):
 *   allowed_users  the snapshot's still in the current file's list for that channel (by id as text); none when the
 *                  channel is gone from the current file.
 *   mode           both set → the stricter (open < pairing < locked); only one set → kept only if locked (an absent
 *                  mode is the built-in default, never "the loosest"); neither → absent. (S-366's keptMode.)
 * Only those two keys of the restored file are changed, through the YAML document (its comments and the rest of it as
 * they were); nothing newer is written into it.
 *
 * fleet.yaml can't fail closed by removal (the fleet doesn't start without it), so Go back is refused before anything is
 * moved when the two files can't be compared (either can't be read or parsed, a list isn't a list of ids, a mode is
 * unknown, two channels share a key): `accessPlanRefusal`. After the restore the same comparison is applied
 * (`keepWithdrawnFleetAccess`); a failure there fails the Go back's install, which rolls back.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, isScalar, isSeq, parseDocument, type Document, type YAMLMap } from "yaml";
import { atomicWriteFileSync } from "./atomic-write.js";

const FLEET_YAML = "fleet.yaml";
const MODES = ["open", "pairing", "locked"] as const;
type Mode = typeof MODES[number];
class Unsure extends Error {}

type Access = { node: YAMLMap; users: string[] | null; mode?: Mode };

function readDoc(path: string, label: string): Document {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch { throw new Unsure(`${label} can't be read`); }
  // Fable #5002: an unquoted 18–19-digit snowflake is past a double's precision, so ids are compared and written as
  // bigints; as doubles, neighbours would compare equal and the rewrite would round every one of them.
  const doc = parseDocument(text, { intAsBigInt: true });
  if (doc.errors.length) throw new Unsure(`${label} doesn't parse`);
  return doc;
}

/** Each channel's access map, by its key ("channel", or a `channels:` entry's id / type). */
function accessOf(doc: Document, label: string): Map<string, Access> {
  const out = new Map<string, Access>();
  const root = doc.contents;
  if (root === null || root === undefined) return out;
  if (!isMap(root)) throw new Unsure(`${label} has an unknown shape`);
  const channels = root.get("channels", true), single = root.get("channel", true);
  const entries: Array<[string, unknown]> = [];
  if (channels !== undefined && channels !== null) {
    if (!isSeq(channels)) throw new Unsure(`${label}'s channels isn't a list`);
    for (const ch of channels.items) {
      if (!isMap(ch)) throw new Unsure(`${label}'s channels has an entry that isn't a map`);
      const id = ch.get("id") ?? ch.get("type");
      if (typeof id !== "string" && typeof id !== "number") throw new Unsure(`${label}'s channels has an entry with no id or type`);
      entries.push([`channels:${String(id)}`, ch]);
    }
  } else if (single !== undefined && single !== null) {
    if (!isMap(single)) throw new Unsure(`${label}'s channel isn't a map`);
    entries.push(["channel", single]);
  }
  const seen = new Set<string>();
  for (const [key, ch] of entries) {
    if (seen.has(key)) throw new Unsure(`${label} has two channels named ${key}`);
    seen.add(key);
    const access = (ch as YAMLMap).get("access", true);
    if (access === undefined || access === null) continue;
    if (!isMap(access)) throw new Unsure(`${label}'s ${key} access isn't a map`);
    const list = access.get("allowed_users", true);
    let users: string[] | null = null;
    if (list !== undefined && list !== null) {
      if (!isSeq(list) || list.items.some(i => !isScalar(i) || !["string", "number", "bigint"].includes(typeof i.value))) {
        throw new Unsure(`${label}'s ${key} allowed_users isn't a list of ids`);
      }
      users = list.items.map(i => String((i as { value: string | number | bigint }).value));
    }
    const mode = access.get("mode");
    if (mode !== undefined && mode !== null && !MODES.includes(mode as Mode)) throw new Unsure(`${label}'s ${key} access mode is unknown`);
    out.set(key, { node: access, users, ...(mode !== undefined && mode !== null ? { mode: mode as Mode } : {}) });
  }
  return out;
}

function keptMode(restored: Mode | undefined, current: Mode | undefined): Mode | undefined {
  if (restored !== undefined && current !== undefined) return MODES.indexOf(current) > MODES.indexOf(restored) ? current : restored;
  return (restored ?? current) === "locked" ? "locked" : undefined;
}

/** The restored document with the withdrawals applied, or null when nothing changes. Throws Unsure. */
function plan(restoredPath: string, currentPath: string): { doc: Document; changed: string[] } | null {
  const doc = readDoc(restoredPath, `the ${FLEET_YAML} from before the update`);
  const restored = accessOf(doc, `the ${FLEET_YAML} from before the update`);
  const current = accessOf(readDoc(currentPath, `the current ${FLEET_YAML}`), `the current ${FLEET_YAML}`);
  const changed: string[] = [];
  for (const [key, r] of restored) {
    const c = current.get(key);
    if (r.users) {
      const allowed = new Set(c?.users ?? []);
      const list = r.node.get("allowed_users", true) as unknown as import("yaml").YAMLSeq;
      const before = list.items.length;
      list.items = list.items.filter(i => allowed.has(String((i as { value: string | number | bigint }).value)));
      if (list.items.length !== before) changed.push(`${key}.allowed_users`);
    }
    const mode = keptMode(r.mode, c?.mode);
    if (mode !== r.mode) {
      if (mode === undefined) r.node.delete("mode"); else r.node.set("mode", mode);
      changed.push(`${key}.mode`);
    }
  }
  return changed.length ? { doc, changed } : null;
}

/**
 * Before anything is moved: null when the snapshot's fleet.yaml (under `snapshotTree`, the snapshot's own files) and the
 * current one can be compared (Go back may go on), else why not (Go back is refused; nothing changed). A snapshot
 * without fleet.yaml has nothing to bring back.
 */
export function accessPlanRefusal(snapshotTree: string, home: string): string | null {
  try {
    try { readFileSync(join(snapshotTree, FLEET_YAML)); } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return null; }
    plan(join(snapshotTree, FLEET_YAML), join(home, FLEET_YAML));
    return null;
  } catch (err) {
    if (err instanceof Unsure) return `who may use this fleet can't be compared with the version from before the update: ${err.message}`;
    throw err;
  }
}

export type FleetAccessResult = { ok: true; changed: string[] } | { ok: false; reason: string };

/** After the restore: `home` holds the snapshot's fleet.yaml, `asideDir` the one that was current. Idempotent. */
export function keepWithdrawnFleetAccess(home: string, asideDir: string,
  write: (path: string, data: string) => void = (p, d) => atomicWriteFileSync(p, d, { mode: 0o600 })): FleetAccessResult {
  try {
    try { readFileSync(join(home, FLEET_YAML)); } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, changed: [] }; }
    // Every current unit is set aside, so a missing one there was missing before: readDoc says it can't be read.
    const p = plan(join(home, FLEET_YAML), join(asideDir, FLEET_YAML));
    if (!p) return { ok: true, changed: [] };
    write(join(home, FLEET_YAML), p.doc.toString());
    return { ok: true, changed: p.changed };
  } catch (err) {
    if (err instanceof Unsure) return { ok: false, reason: err.message };
    return { ok: false, reason: `${FLEET_YAML} can't be written: ${(err as Error).message}` };
  }
}
