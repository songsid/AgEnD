/**
 * S-334 (Fable): a restore never brings back a web sign-in withdrawn after the snapshot.
 *
 * Go back (and an update's own rollback) puts the home back as it was before the update, web sign-in files included: a
 * browser signed in after the update signs in again (the confirm says so). A plain restore would also bring back what
 * the person withdrew since — a session, a device or an authorization revoked on a lost laptop. So, after the restore
 * is verified, each of those files keeps only the snapshot's entries that are still in the file the restore set aside
 * (the one that was current), by each entry's own id:
 *   web-sessions.json        {version: 1, sessions: [{idHash, …}]}
 *   web-devices.json         {version: 1, devices: [{idHash, …}]}
 *   web-authorizations.json  {v: 1, authorizations: [{handle, …}]}
 * Entries are only removed from the snapshot's (old-shape) copy; nothing of the newer file is written into it.
 * web-authority.json keeps the snapshot's file with the higher revocation epoch of the two (its `v: 1` shape and epoch
 * meaning are those of #1939, which every version Go back can return to reads).
 *
 * web-chat-copy.json (M-5444) never keeps the snapshot's secret, and keeps everybody who had turned the copy off, before or since.
 *
 * Fail closed: when a file can't be read, has an unknown shape, or an entry has no id, none of the three lists is kept
 * — they are removed, and everyone signs in again. Never the plain snapshot copy. A missing current file means its
 * entries were all withdrawn (a failed save removes it on purpose). Idempotent: run again on its own output, it
 * changes nothing, so a crash and a replay are safe.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { CHAT_COPY_FILE, chatCopyAfterRestore } from "./web-chat-copy.js";

type Json = Record<string, unknown>;
interface ListFile { file: string; version: { key: string; value: number }; list: string; id: string }

export const WEB_SIGNIN_LISTS: readonly ListFile[] = [
  { file: "web-sessions.json", version: { key: "version", value: 1 }, list: "sessions", id: "idHash" },
  { file: "web-devices.json", version: { key: "version", value: 1 }, list: "devices", id: "idHash" },
  { file: "web-authorizations.json", version: { key: "v", value: 1 }, list: "authorizations", id: "handle" },
];
export const WEB_AUTHORITY_FILE = "web-authority.json";

class Unsure extends Error {}

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** The file's parsed body and its entries' ids; null when it is missing. Throws Unsure on anything unexpected. */
function readList(path: string, spec: ListFile): { body: Json; entries: Json[]; ids: Set<string> } | null {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Unsure(`${spec.file} can't be read`);
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new Unsure(`${spec.file} doesn't parse`); }
  if (!isObject(body) || body[spec.version.key] !== spec.version.value || !Array.isArray(body[spec.list])) throw new Unsure(`${spec.file} has an unknown shape`);
  const entries = body[spec.list] as unknown[];
  const ids = new Set<string>();
  for (const e of entries) {
    if (!isObject(e) || typeof e[spec.id] !== "string" || !(e[spec.id] as string)) throw new Unsure(`${spec.file} has an entry without its ${spec.id}`);
    ids.add(e[spec.id] as string);
  }
  return { body, entries: entries as Json[], ids };
}

function readAuthority(path: string): Json | null {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Unsure(`${WEB_AUTHORITY_FILE} can't be read`);
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new Unsure(`${WEB_AUTHORITY_FILE} doesn't parse`); }
  if (!isObject(body) || body.v !== 1 || !Number.isSafeInteger(body.epoch) || (body.epoch as number) < 0) throw new Unsure(`${WEB_AUTHORITY_FILE} has an unknown shape`);
  return body;
}

export type WebSigninResult = { kept: Record<string, { restored: number; kept: number }>; failedClosed?: string; epoch?: { from: number; to: number } };

/**
 * After a verified restore: `home` holds the snapshot's copies, `asideDir` the files that were current. Writes the
 * filtered files into `home`. Throws only when a file can't be written or removed (the restore's retry replays it).
 */
export function keepWithdrawnWebSignins(home: string, asideDir: string, write: (path: string, data: string) => void =
  (p, d) => atomicWriteFileSync(p, d, { mode: 0o600 })): WebSigninResult {
  const result: WebSigninResult = { kept: {} };
  try {
    const plans: Array<{ spec: ListFile; body: Json; keep: Json[]; restored: number }> = [];
    for (const spec of WEB_SIGNIN_LISTS) {
      const restored = readList(join(home, spec.file), spec);
      if (!restored) continue;                                        // nothing restored: nothing to bring back
      const current = readList(join(asideDir, spec.file), spec);      // missing: every entry was withdrawn
      const keep = restored.entries.filter(e => current?.ids.has(e[spec.id] as string) ?? false);
      plans.push({ spec, body: restored.body, keep, restored: restored.entries.length });
    }
    for (const p of plans) {
      if (p.keep.length !== p.restored) write(join(home, p.spec.file), JSON.stringify({ ...p.body, [p.spec.list]: p.keep }));
      result.kept[p.spec.file] = { restored: p.restored, kept: p.keep.length };
    }
  } catch (err) {
    if (!(err instanceof Unsure)) throw err;
    for (const spec of WEB_SIGNIN_LISTS) rmSync(join(home, spec.file), { force: true });
    result.kept = {};
    result.failedClosed = err.message;
  }
  // M-5444: the chat copies' secret is made anew; who turned them off stays so. Nothing to be unsure about: an unreadable list is an empty one.
  const text = (path: string): string | null => { try { return readFileSync(path, "utf8"); } catch { return null; } };
  const copyFile = join(home, CHAT_COPY_FILE), copies = chatCopyAfterRestore(text(copyFile), text(join(asideDir, CHAT_COPY_FILE)));
  if (copies === null) rmSync(copyFile, { force: true }); else if (copies !== text(copyFile)) write(copyFile, copies);
  // The revocation epoch only moves up: a revocation after the snapshot stays in force.
  try {
    const restored = readAuthority(join(home, WEB_AUTHORITY_FILE));
    const current = existsSync(join(asideDir, WEB_AUTHORITY_FILE)) ? readAuthority(join(asideDir, WEB_AUTHORITY_FILE)) : null;
    if (restored && current && (current.epoch as number) > (restored.epoch as number)) {
      write(join(home, WEB_AUTHORITY_FILE), JSON.stringify({ ...restored, epoch: current.epoch }) + "\n");
      result.epoch = { from: restored.epoch as number, to: current.epoch as number };
    } else if (!restored && current) {
      // S-366 (Fable #4997 note 1): the snapshot had none; the current one (the same v:1 shape) is carried, epoch and all.
      write(join(home, WEB_AUTHORITY_FILE), JSON.stringify(current) + "\n");
      result.epoch = { from: 0, to: current.epoch as number };
    }
  } catch (err) {
    if (!(err instanceof Unsure)) throw err;
    // Unknown which revocations happened: no session, device or authorization is kept (the authority file itself is
    // left as restored; with no sessions it grants nothing, and a receipt above its epoch reads it as unreadable).
    for (const spec of WEB_SIGNIN_LISTS) rmSync(join(home, spec.file), { force: true });
    result.kept = {};
    result.failedClosed = result.failedClosed ?? err.message;
  }
  return result;
}
