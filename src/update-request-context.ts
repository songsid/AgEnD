/**
 * S-261 gate (b) (design update-wiring-m3770.md §7): S-230's request-context mode, as the update transaction must see it.
 * A held human turn is replayed receiptless, and under request-context its reply would be refused, so the transaction never
 * holds a turn while request-context serves: selection keeps today's updater, and the fleet refuses to arm its barrier.
 *
 * The persisted installation state (`readRequestContextBootState`: the confined read-only open the fleet's boot uses) is
 * the source both sides read:
 *  - "active" or "draining" is On (a draining installation still serves its old roots);
 *  - "off", or no installation, is Off;
 *  - anything unreadable is "unknown", which every caller refuses like On.
 * The other direction is S-230's own: On refuses while an update attempt is open (#4519's interlock, under the home update
 * lock), so an On that commits after this read still meets the fleet's check when the barrier is armed.
 */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readRequestContextBootState } from "./request-context-boot.js";

/** The outbox database's owner uid (null: absent, or unreadable — the reader itself decides then). */
function outboxOwner(home: string): number | null {
  try { return lstatSync(join(home, "delivery-outbox.db")).uid; } catch { return null; }
}

export type UpdateRequestContextMode = "off" | "on" | "unknown";

export function updateRequestContextMode(home: string, read: (home: string) => { mode: string } | null = readRequestContextBootState,
  owner: (home: string) => number | null = outboxOwner, uid: number | null = process.getuid?.() ?? null): UpdateRequestContextMode {
  // Fable #5177: a read-only open of a WAL database with no sidecars creates -wal/-shm, which then stay. Another user's
  // database (`sudo -E agend update` on the user's home) is never opened, so none are left root-owned: "unknown", which
  // keeps today's updater (as a root updater of a user install does anyway).
  const own = owner(home);
  if (own !== null && uid !== null && own !== uid) return "unknown";
  let state: { mode: string } | null;
  try { state = read(home); } catch { return "unknown"; }
  if (state === null || state.mode === "off") return "off";
  return state.mode === "active" || state.mode === "draining" ? "on" : "unknown";
}
