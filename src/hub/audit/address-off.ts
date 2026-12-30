/**
 * M-5866: whoever turns full IP addresses off finds them off after AgEnD went back to an earlier version, too. The switch is
 * in a file that the update's snapshot puts back; this mark beside it is not in the snapshot, and stays as it is.
 */
import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "../../atomic-write.js";
import { ADDRESS_OFF_FILE } from "./address-files.js";
import type { HubAuditAddresses } from "./addresses.js";
import { hostAuditActor } from "./host-actor.js";

/** Turned off with this revision of the switch, when, and by whom (as the audit has it; null when not known any more). */
interface Mark { readonly revision: number; readonly at: number; readonly actor: string | null }
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
function actorOf(text: unknown): string | null {
  try { return typeof text === "string" && (JSON.parse(text) as { kind?: unknown } | null)?.kind === "local-host" ? text : null; } catch { return null; }
}
/** Null: there is none. One that can't be read still says that somebody turned it off. */
function read(path: string): Mark | "unreadable" | null {
  try { if (!lstatSync(path).isFile()) return "unreadable"; }
  catch (error) { return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") ? null : "unreadable"; }
  try {
    const mark = JSON.parse(readFileSync(path, "utf8")) as Mark;
    return whole(mark.revision) && whole(mark.at) ? { revision: mark.revision, at: mark.at, actor: actorOf(mark.actor) } : "unreadable";
  } catch { return "unreadable"; }
}

/**
 * Brings the switch and the mark together. `start`: before anything uses the switch; only then can it be one that was put
 * back. Throws when that one can't be turned off. False when it is off and the mark couldn't be written: try again.
 */
export function keepAddressesOff(home: string, addresses: HubAuditAddresses, start: boolean, now: () => number = Date.now): boolean {
  const path = join(home, ADDRESS_OFF_FILE), mark = read(path), view = addresses.view();
  if (view.on) {
    if (mark === null) return true;
    // Turned on again after the mark was made.
    if (!start || (mark !== "unreadable" && mark.revision < view.revision)) {
      try { unlinkSync(path); } catch { /* it is older than the switch, so it says nothing; the next round tries again */ }
      return true;
    }
    const off = mark === "unreadable" ? { revision: view.revision, at: now(), actor: null } : mark;
    addresses.stayOff(off.revision + 1, off.at, off.actor ?? JSON.stringify(hostAuditActor()));
  } else if (mark !== null && mark !== "unreadable" && mark.revision > view.revision) addresses.notBefore(mark.revision);
  const { revision, changedAt } = addresses.view();
  if (changedAt === null || (mark !== null && mark !== "unreadable" && mark.revision === revision)) return true;
  try { atomicWriteFileSync(path, JSON.stringify({ revision, at: changedAt, actor: addresses.unnoted()?.actor ?? null } satisfies Mark) + "\n", { mode: 0o600 }); return true; }
  catch { return false; }
}
