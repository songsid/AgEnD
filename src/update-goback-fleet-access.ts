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
import { isMap, isScalar, isSeq, parseDocument, type Document, type YAMLMap, type YAMLSeq } from "yaml";
import { atomicWriteFileSync } from "./atomic-write.js";

const FLEET_YAML = "fleet.yaml";
const MODES = ["open", "pairing", "locked"] as const;
type Mode = typeof MODES[number];
class Unsure extends Error {}

/** True for an absent node or a YAML null scalar (e.g. an empty `web:` section or empty document). */
const isAbsent = (v: unknown): boolean => v === undefined || v === null || (isScalar(v) && v.value === null);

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
  if (isAbsent(root)) return out;
  if (!isMap(root)) throw new Unsure(`${label} has an unknown shape`);
  const channels = root.get("channels", true), single = root.get("channel", true);
  const entries: Array<[string, unknown]> = [];
  if (!isAbsent(channels)) {
    if (!isSeq(channels)) throw new Unsure(`${label}'s channels isn't a list`);
    for (const ch of channels.items) {
      if (!isMap(ch)) throw new Unsure(`${label}'s channels has an entry that isn't a map`);
      const id = ch.get("id") ?? ch.get("type");
      if (typeof id !== "string" && typeof id !== "number") throw new Unsure(`${label}'s channels has an entry with no id or type`);
      entries.push([`channels:${String(id)}`, ch]);
    }
  } else if (!isAbsent(single)) {
    if (!isMap(single)) throw new Unsure(`${label}'s channel isn't a map`);
    entries.push(["channel", single]);
  }
  const seen = new Set<string>();
  for (const [key, ch] of entries) {
    if (seen.has(key)) throw new Unsure(`${label} has two channels named ${key}`);
    seen.add(key);
    const access = (ch as YAMLMap).get("access", true);
    if (isAbsent(access)) continue;
    if (!isMap(access)) throw new Unsure(`${label}'s ${key} access isn't a map`);
    const list = access.get("allowed_users", true);
    let users: string[] | null = null;
    if (!isAbsent(list)) {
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

interface ParsedWebGrant { node: YAMLMap; instances: string[]; level?: "chat" | "trusted" }
interface ParsedWebAccess {
  guests?: {
    node: YAMLMap;
    enabled?: boolean;
    chat?: boolean;
    openInstances?: Map<string, { node: YAMLSeq; items: string[] }>;
    narrow?: Map<string, { node: YAMLSeq; items: string[] }>;
    narrowNode?: YAMLMap;
    grants?: Map<string, ParsedWebGrant>;
    grantsNode?: YAMLMap;
  };
  verifiedAuthority?: {
    node: YAMLMap;
    enabled?: boolean;
    named_link?: boolean;
    quick_link?: boolean;
    loopback_only?: boolean;
  };
  publicLink?: {
    node: YAMLMap;
    allow_public?: boolean;
  };
}

function readBoolField(map: YAMLMap, key: string, where: string): boolean | undefined {
  const v = map.get(key);
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new Unsure(`${where}.${key} isn't a boolean`);
  return v;
}

function readStringSeq(v: unknown, where: string): { node: YAMLSeq; items: string[] } {
  if (!isSeq(v) || v.items.some(i => !isScalar(i) || typeof i.value !== "string")) throw new Unsure(`${where} isn't a list of strings`);
  return { node: v, items: v.items.map(i => (i as { value: string }).value) };
}

function readStringSeqMap(v: unknown, where: string): { node: YAMLMap; entries: Map<string, { node: YAMLSeq; items: string[] }> } {
  if (!isMap(v)) throw new Unsure(`${where} isn't a map`);
  const entries = new Map<string, { node: YAMLSeq; items: string[] }>();
  for (const pair of v.items) {
    if (!isScalar(pair.key) || typeof pair.key.value !== "string") throw new Unsure(`${where} has a non-string key`);
    entries.set(pair.key.value, readStringSeq(pair.value, `${where}.${pair.key.value}`));
  }
  return { node: v, entries };
}

function webAccessOf(doc: Document, label: string): ParsedWebAccess {
  const out: ParsedWebAccess = {};
  const root = doc.contents;
  if (isAbsent(root)) return out;
  if (!isMap(root)) throw new Unsure(`${label} has an unknown shape`);
  const web = root.get("web", true);
  if (isAbsent(web)) return out;
  if (!isMap(web)) throw new Unsure(`${label}'s web isn't a map`);

  const guests = web.get("guests", true);
  if (!isAbsent(guests)) {
    if (!isMap(guests)) throw new Unsure(`${label}'s web.guests isn't a map`);
    const enabled = readBoolField(guests, "enabled", `${label}'s web.guests`);
    const chat = readBoolField(guests, "chat", `${label}'s web.guests`);
    let openInstances: Map<string, { node: YAMLSeq; items: string[] }> | undefined;
    const oi = guests.get("open_instances", true);
    if (!isAbsent(oi)) openInstances = readStringSeqMap(oi, `${label}'s web.guests.open_instances`).entries;
    let narrow: Map<string, { node: YAMLSeq; items: string[] }> | undefined;
    let narrowNode: YAMLMap | undefined;
    const nr = guests.get("narrow", true);
    if (!isAbsent(nr)) {
      const parsed = readStringSeqMap(nr, `${label}'s web.guests.narrow`);
      narrow = parsed.entries;
      narrowNode = parsed.node;
    }
    let grants: Map<string, ParsedWebGrant> | undefined;
    let grantsNode: YAMLMap | undefined;
    const gr = guests.get("grants", true);
    // #2348: the presence of `grants` (even empty `{}` or null) switches guest access to explicit default-deny.
    if (gr !== undefined) {
      if (isAbsent(gr)) {
        grants = new Map();
      } else {
        if (!isMap(gr)) throw new Unsure(`${label}'s web.guests.grants isn't a map`);
        grants = new Map();
        grantsNode = gr;
        for (const pair of gr.items) {
          if (!isScalar(pair.key) || typeof pair.key.value !== "string") throw new Unsure(`${label}'s web.guests.grants has a non-string key`);
          if (!isMap(pair.value)) throw new Unsure(`${label}'s web.guests.grants.${pair.key.value} isn't a map`);
          const inst = readStringSeq(pair.value.get("instances", true), `${label}'s web.guests.grants.${pair.key.value}.instances`);
          const level = pair.value.get("level");
          if (level !== undefined && level !== null && level !== "chat" && level !== "trusted") {
            throw new Unsure(`${label}'s web.guests.grants.${pair.key.value}.level is unknown`);
          }
          grants.set(pair.key.value, { node: pair.value, instances: inst.items, ...(level === "chat" || level === "trusted" ? { level } : {}) });
        }
      }
    }
    out.guests = {
      node: guests,
      ...(enabled !== undefined ? { enabled } : {}),
      ...(chat !== undefined ? { chat } : {}),
      ...(openInstances ? { openInstances } : {}),
      ...(narrow ? { narrow, narrowNode } : {}),
      ...(grants ? { grants, ...(grantsNode ? { grantsNode } : {}) } : {}),
    };
  }

  const va = web.get("verified_authority", true);
  if (!isAbsent(va)) {
    if (!isMap(va)) throw new Unsure(`${label}'s web.verified_authority isn't a map`);
    out.verifiedAuthority = {
      node: va,
      enabled: readBoolField(va, "enabled", `${label}'s web.verified_authority`),
      named_link: readBoolField(va, "named_link", `${label}'s web.verified_authority`),
      quick_link: readBoolField(va, "quick_link", `${label}'s web.verified_authority`),
      loopback_only: readBoolField(va, "loopback_only", `${label}'s web.verified_authority`),
    };
  }

  const pub = web.get("public_link", true);
  if (!isAbsent(pub)) {
    if (!isMap(pub)) throw new Unsure(`${label}'s web.public_link isn't a map`);
    out.publicLink = { node: pub, allow_public: readBoolField(pub, "allow_public", `${label}'s web.public_link`) };
  }
  return out;
}

function ensureMap(doc: Document, path: readonly string[]): YAMLMap {
  if (isAbsent(doc.contents)) doc.contents = doc.createNode({}) as unknown as YAMLMap;
  let cur = doc.contents as unknown as YAMLMap;
  for (const key of path) {
    let next: unknown = cur.get(key, true);
    if (isAbsent(next)) {
      next = doc.createNode({});
      cur.set(key, next);
    }
    cur = next as YAMLMap;
  }
  return cur;
}

function applyWebWithdrawals(doc: Document, restored: ParsedWebAccess, current: ParsedWebAccess, changed: string[]): void {
  const pushOnce = (k: string) => { if (!changed.includes(k)) changed.push(k); };
  // web.guests: default enabled=false, chat=true
  if (restored.guests?.enabled === true && current.guests?.enabled !== true) {
    restored.guests.node.set("enabled", false);
    pushOnce("web.guests.enabled");
  }
  if (current.guests?.chat === false && restored.guests?.chat !== false) {
    const g = restored.guests?.node ?? ensureMap(doc, ["web", "guests"]);
    g.set("chat", false);
    pushOnce("web.guests.chat");
  }
  if (restored.guests?.openInstances) {
    for (const [conn, rSeq] of restored.guests.openInstances) {
      const allowed = new Set(current.guests?.openInstances?.get(conn)?.items ?? []);
      const before = rSeq.node.items.length;
      rSeq.node.items = rSeq.node.items.filter(i => allowed.has((i as { value: string }).value));
      if (rSeq.node.items.length !== before) pushOnce(`web.guests.open_instances.${conn}`);
    }
  }
  // #2348: switching from derived guest scope (no `grants`) to explicit `grants` (default-deny) is a withdrawal.
  // Keep explicit default-deny on Go back rather than re-opening derived guest access.
  if (restored.guests?.enabled === true && restored.guests.grants === undefined && current.guests?.grants !== undefined) {
    restored.guests.node.set("grants", doc.createNode({}));
    pushOnce("web.guests.grants");
  } else if (restored.guests?.grants && restored.guests.grantsNode) {
    for (const [person, rGrant] of restored.guests.grants) {
      const cGrant = current.guests?.grants?.get(person);
      if (!cGrant) {
        restored.guests.grantsNode.delete(person);
        pushOnce("web.guests.grants");
        continue;
      }
      const allowed = new Set(cGrant.instances);
      const instSeq = rGrant.node.get("instances", true) as unknown as YAMLSeq;
      const before = instSeq.items.length;
      instSeq.items = instSeq.items.filter(i => allowed.has((i as { value: string }).value));
      if (instSeq.items.length !== before) pushOnce("web.guests.grants");
      if (rGrant.level === "trusted" && cGrant.level !== "trusted") {
        if (cGrant.level === "chat") rGrant.node.set("level", "chat");
        else rGrant.node.delete("level");
        pushOnce("web.guests.grants");
      }
    }
  }
  // Derived-scope per-account narrowings (`web.guests.narrow`): intersect shared keys and carry new current-only
  // narrowings so Go back never widens an account that was narrowed after the update.
  if (restored.guests?.enabled === true && restored.guests.grants === undefined && current.guests?.grants === undefined && current.guests?.narrow) {
    let narrowNode = restored.guests.narrowNode;
    for (const [account, cSeq] of current.guests.narrow) {
      const rSeq = restored.guests.narrow?.get(account);
      if (rSeq) {
        const allowed = new Set(cSeq.items);
        const before = rSeq.node.items.length;
        rSeq.node.items = rSeq.node.items.filter(i => allowed.has((i as { value: string }).value));
        if (rSeq.node.items.length !== before) pushOnce("web.guests.narrow");
      } else {
        if (!narrowNode) {
          narrowNode = doc.createNode({}) as unknown as YAMLMap;
          restored.guests.node.set("narrow", narrowNode);
        }
        narrowNode.set(account, doc.createNode([...cSeq.items]));
        pushOnce("web.guests.narrow");
      }
    }
  }

  // web.verified_authority: defaults enabled=true, named_link=true, quick_link=true, loopback_only=false
  for (const key of ["enabled", "named_link", "quick_link"] as const) {
    if (current.verifiedAuthority?.[key] === false && restored.verifiedAuthority?.[key] !== false) {
      const va = restored.verifiedAuthority?.node ?? ensureMap(doc, ["web", "verified_authority"]);
      va.set(key, false);
      pushOnce(`web.verified_authority.${key}`);
    }
  }
  if (current.verifiedAuthority?.loopback_only === true && restored.verifiedAuthority?.loopback_only !== true) {
    const va = restored.verifiedAuthority?.node ?? ensureMap(doc, ["web", "verified_authority"]);
    va.set("loopback_only", true);
    pushOnce("web.verified_authority.loopback_only");
  }

  // web.public_link.allow_public: default true
  if (current.publicLink?.allow_public === false && restored.publicLink?.allow_public !== false) {
    const pub = restored.publicLink?.node ?? ensureMap(doc, ["web", "public_link"]);
    pub.set("allow_public", false);
    pushOnce("web.public_link.allow_public");
  }
}

/** The restored document with the withdrawals applied, or null when nothing changes. Throws Unsure. */
function plan(restoredPath: string, currentPath: string): { doc: Document; changed: string[] } | null {
  const doc = readDoc(restoredPath, `the ${FLEET_YAML} from before the update`);
  const curDoc = readDoc(currentPath, `the current ${FLEET_YAML}`);
  const restored = accessOf(doc, `the ${FLEET_YAML} from before the update`);
  const current = accessOf(curDoc, `the current ${FLEET_YAML}`);
  const restoredWeb = webAccessOf(doc, `the ${FLEET_YAML} from before the update`);
  const currentWeb = webAccessOf(curDoc, `the current ${FLEET_YAML}`);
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
  applyWebWithdrawals(doc, restoredWeb, currentWeb, changed);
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
