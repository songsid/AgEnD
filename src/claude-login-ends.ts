/**
 * M-4297: an early warning before a Claude login's time limit, in the CLI's own words and timing.
 *
 * Claude Code 2.1.340 stops a Team or Enterprise login at its stored `refreshTokenExpiresAt` (M-4293: the server refuses
 * the refresh, and the CLI records "Login reached its time limit"). The CLI warns ahead of it: within 10 days it says the
 * sign-in "ends between" the date less 3 days and the date, then "can end at any time" until the date, and that renewing
 * it does not move those dates (a refresh keeps min(old, new); only a full sign-in replaces it). AgEnD says the same:
 * - within 10 days: the Accounts card's note (`window`);
 * - within 3 days: a Needs you item with Connect account (`ask`).
 *
 * Other plans may run past the stored date (M-2932: a Max login kept working 7 days after it), so nothing is said for
 * them. Nothing here ever says a login ended: that is only what Claude records (the blanked file, claudeStoreEnded, or
 * the CLI's own "time limit" record, M-4293). Once the date has passed with neither, this says nothing more.
 */
import { claudeStoreEnded } from "./backend/credential-profile.js";
import { ENDS_AT_DATE_PLANS, readClaudeMeta } from "./signin-keepalive.js";

const DAY = 24 * 60 * 60_000;
/** The Accounts card's note starts this long before the stored date (the CLI's start-up warning). */
export const LOGIN_ENDS_NOTE_MS = 10 * DAY;
/** The Needs you item starts this long before it (the CLI's "Your login expires in N days"). */
export const LOGIN_ENDS_ASK_MS = 3 * DAY;
/** The earliest the server may end it: this long before the stored date (the CLI's "between" start). */
export const LOGIN_ENDS_EARLIEST_MS = 3 * DAY;

/** When a login may end: from `from` (ms) until `to` (the stored date); `ask`: within LOGIN_ENDS_ASK_MS of `to`. */
export interface ClaudeLoginEnds { from: number; to: number; ask: boolean }

/** The login in this Claude config dir, if it is one to warn about now; null otherwise (or when the file can't be read). */
export function claudeLoginEnds(home: string, now: number = Date.now()): ClaudeLoginEnds | null {
  let meta: ReturnType<typeof readClaudeMeta>;
  try { meta = readClaudeMeta(home); } catch { return null; }
  if (meta.state !== "ok" || !meta.hasRefresh || meta.endsAt === undefined || meta.plan === undefined || !ENDS_AT_DATE_PLANS.has(meta.plan)) return null;
  const left = meta.endsAt - now;
  if (left <= 0 || left > LOGIN_ENDS_NOTE_MS) return null;
  if (claudeStoreEnded(home)) return null;
  return { from: meta.endsAt - LOGIN_ENDS_EARLIEST_MS, to: meta.endsAt, ask: left <= LOGIN_ENDS_ASK_MS };
}
