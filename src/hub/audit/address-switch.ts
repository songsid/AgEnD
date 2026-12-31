/**
 * M-5866: whoever turns full IP addresses off finds them off, also when an older copy of the switch's database is put back, from
 * a copy of the disk for example. This file beside it says what the last choice was. An update's snapshot has neither (S-1539).
 *
 * It has to say "on" for the switch to be on after a start: without it, or when nobody can read it, the switch is off. So
 * turning it off never depends on being able to write a new one: when that fails, the file is deleted or emptied instead.
 */
import Database from "better-sqlite3";
import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "../../atomic-write.js";
import { ADDRESS_SWITCH_FILE } from "./address-files.js";
import type { HubAuditAddresses } from "./addresses.js";
import { hostAuditActor } from "./host-actor.js";
import { HUB_AUDIT_PEOPLE_FILE } from "./recorder/people.js";

/** With which revision of the switch it was turned on or off, when, and by whom (as the audit has it; null when not known any more). */
interface Said { readonly on: boolean; readonly revision: number; readonly at: number; readonly actor: string | null }
const MOST = 2 ** 48;
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) < MOST;
/** Only what the audit takes. */
function actorOf(text: unknown): string | null {
  try {
    const actor = typeof text === "string" ? JSON.parse(text) as { kind?: unknown; who?: unknown } | null : null;
    return actor?.kind === "local-host" ? JSON.stringify(hostAuditActor(typeof actor.who === "string" ? { who: actor.who } : null)) : null;
  } catch { return null; }
}
const fileOf = (home: string): string => join(home, ADDRESS_SWITCH_FILE);
const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
/** The file itself: never what a link points to, and no waiting for a pipe. */
const SAME = constants.O_NOFOLLOW | constants.O_NONBLOCK;
/** Null: it surely doesn't say anything that counts. "unsure": it couldn't be read, so it may still say on. */
function look(home: string): Said | "unsure" | null {
  let fd: number;
  try { fd = openSync(fileOf(home), constants.O_RDONLY | SAME); }
  catch (error) { return ["ENOENT", "ENOTDIR", "ELOOP"].includes(codeOf(error) ?? "") ? null : "unsure"; }
  let text: string;
  try {
    if (!fstatSync(fd).isFile()) return null;
    text = readFileSync(fd, "utf8");
  } catch { return "unsure"; } finally { closeSync(fd); }
  try {
    const said = JSON.parse(text) as Said;
    return typeof said.on === "boolean" && whole(said.revision) && whole(said.at) ? { on: said.on, revision: said.revision, at: said.at, actor: actorOf(said.actor) } : null;
  } catch { return null; }
}
const read = (home: string): Said | null => { const said = look(home); return said === "unsure" ? null : said; };
/** Only a file that nobody else has under another name. */
function empty(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_WRONLY | SAME);
    const is = fstatSync(fd);
    if (!is.isFile() || is.nlink !== 1) return false;
    ftruncateSync(fd); fsyncSync(fd); return true;
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}
/** Whether it says so now. Off also counts when the file is gone or empty. */
function say(home: string, said: Said): boolean {
  try { atomicWriteFileSync(fileOf(home), JSON.stringify(said) + "\n", { mode: 0o600 }); return true; }
  catch {
    if (said.on) return false;
    try { unlinkSync(fileOf(home)); return true; } catch (error) { return codeOf(error) === "ENOENT" || empty(fileOf(home)); }
  }
}

/** Before the switch itself is turned: whether the file says it, and how to take that back when the switch wasn't turned. */
export function sayAddressSwitch(home: string, on: boolean, revision: number, at: number, actor: string): { readonly said: boolean; undo(): void } {
  const before = read(home);
  return { said: say(home, { on, revision, at, actor }), undo: () => { say(home, before ?? { on: !on, revision: revision - 1, at, actor: null }); } };
}
/**
 * Brings the switch and the file together. `start`: before anything uses the switch; only then can it be one that was put
 * back. Throws when that one can't be turned off. False when it is off and the file still says on: try again.
 */
export function keepAddressSwitch(home: string, addresses: HubAuditAddresses, start: boolean, now: () => number = Date.now): boolean {
  const seen = look(home), said = seen === "unsure" ? null : seen, was = addresses.view();
  if (start && was.on && !said?.on) addresses.stayOff(Math.max(was.revision, said?.revision ?? 0) + 1, said?.at ?? now(), said?.actor ?? JSON.stringify(hostAuditActor()));
  else if (said && said.revision > was.revision) addresses.notBefore(said.revision);
  const { on, revision, changedAt } = addresses.view();
  if (said ? said.on === on && said.revision === revision : seen === null && !on && changedAt === null) return true;
  return say(home, { on, revision, at: changedAt ?? now(), actor: addresses.unnoted()?.actor ?? null }) || on;
}
/**
 * Before a restore puts the switch's database back, under the Hub's lease: when it is off and the file says on, or can't
 * be read, the file is put right now, or the restore must not go on. Null, or why not. A database that can't be read counts as off.
 */
export function settleAddressSwitch(home: string): string | null {
  const said = look(home);
  if (said !== "unsure" && !said?.on) return null;
  let now: { epoch: string | null; revision: number; changed_at: number | null; unnoted: string | null } | undefined;
  try {
    const db = new Database(join(home, HUB_AUDIT_PEOPLE_FILE), { fileMustExist: true });
    try { now = db.prepare("SELECT epoch, revision, changed_at, unnoted FROM audit_addresses").get() as typeof now; } finally { db.close(); }
  } catch { /* off */ }
  if (now?.epoch) return null;
  const last = said === "unsure" ? null : said;
  const off = { on: false, revision: Math.max(last?.revision ?? 0, now?.revision ?? 0), at: now?.changed_at ?? last?.at ?? Date.now(), actor: now?.unnoted ?? null };
  return say(home, off) ? null : `${ADDRESS_SWITCH_FILE} can't be updated to keep full IP addresses off. Remove that file by hand.`;
}
