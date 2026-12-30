/**
 * M-5866: whoever turns full IP addresses off finds them off after AgEnD went back to an earlier version, too. The switch is
 * in a database that the update's snapshot puts back; this file beside it is not in the snapshot, and stays as it is.
 *
 * It has to say "on" for the switch to be on after a start: without it, or when nobody can read it, the switch is off. So
 * turning it off never depends on being able to write a new one: when that fails, the file is deleted or emptied instead.
 */
import Database from "better-sqlite3";
import { lstatSync, readFileSync, truncateSync, unlinkSync } from "node:fs";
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
function read(home: string): Said | null {
  try {
    if (!lstatSync(fileOf(home)).isFile()) return null;
    const said = JSON.parse(readFileSync(fileOf(home), "utf8")) as Said;
    return typeof said.on === "boolean" && whole(said.revision) && whole(said.at) ? { on: said.on, revision: said.revision, at: said.at, actor: actorOf(said.actor) } : null;
  } catch { return null; }
}
/** Whether it says so now. Off also counts when the file is gone or empty. */
function say(home: string, said: Said): boolean {
  try { atomicWriteFileSync(fileOf(home), JSON.stringify(said) + "\n", { mode: 0o600 }); return true; }
  catch {
    if (said.on) return false;
    try { unlinkSync(fileOf(home)); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return true; }
    try { truncateSync(fileOf(home)); return true; } catch { return false; }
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
  const said = read(home), was = addresses.view();
  if (start && was.on && !said?.on) addresses.stayOff(Math.max(was.revision, said?.revision ?? 0) + 1, said?.at ?? now(), said?.actor ?? JSON.stringify(hostAuditActor()));
  else if (said && said.revision > was.revision) addresses.notBefore(said.revision);
  const { on, revision, changedAt } = addresses.view();
  if (said ? said.on === on && said.revision === revision : !on && changedAt === null) return true;
  return say(home, { on, revision, at: changedAt ?? now(), actor: addresses.unnoted()?.actor ?? null }) || on;
}
/**
 * Before a restore puts the switch's database back, under the Hub's lease: when it is off and the file still says on, the
 * file is put right now, or the restore must not go on. Null, or why not. A database that can't be read counts as off.
 */
export function settleAddressSwitch(home: string): string | null {
  const said = read(home);
  if (!said?.on) return null;
  let now: { epoch: string | null; revision: number; changed_at: number | null; unnoted: string | null } | undefined;
  try {
    const db = new Database(join(home, HUB_AUDIT_PEOPLE_FILE), { fileMustExist: true });
    try { now = db.prepare("SELECT epoch, revision, changed_at, unnoted FROM audit_addresses").get() as typeof now; } finally { db.close(); }
  } catch { /* off */ }
  if (now?.epoch) return null;
  const off = { on: false, revision: Math.max(said.revision, now?.revision ?? 0), at: now?.changed_at ?? said.at, actor: now?.unnoted ?? null };
  return say(home, off) ? null : `${ADDRESS_SWITCH_FILE} can't be updated to keep full IP addresses off. Remove that file by hand.`;
}
