/**
 * M-4143 (the user, 12-04): the Hub keeps each person's directory answer and reads it again in the background, instead of
 * asking the company directory on every request. Sign-in checks the directory as ever; after that, ordinary requests and
 * streams read the person's row (HubCore.current), and this refresh re-reads every known person (eligible or disabled)
 * once per HUB_ELIGIBILITY_REFRESH_MS — a few at a time, oldest first, never all at once. A person the directory no longer
 * allows is marked so and their sessions end; one it allows again is eligible again (HubCore.readEligibility; a change
 * either way is audited). A directory that cannot answer changes nothing: the last
 * answer stands, nobody is signed out, that person is tried again later, and a warning says so (never who).
 * M-4150 B: the same tick then re-reads the kept AD group facts (hub_people_groups) of active people, oldest first, within
 * the same pace; facts unused for HUB_GROUPS_UNUSED_MS (7 days) are dropped instead of refreshed.
 */
import { DIRECTORY_TOTAL } from "./directory/admission.js";
import { HubProtocolError } from "./validation.js";
import { HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_STALE_MS, HUB_GROUPS_UNUSED_MS, personFromRow, type HubCore } from "./http/core.js";
import { HubGroupReadOverload } from "./group-policy/errors.js";
import { createLogLimiter } from "./log-lines.js";

export { HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_STALE_MS };
/** The refresh's pace: at most this many people per tick, one at a time. */
export const HUB_ELIGIBILITY_TICK_MS = 15_000;
export const HUB_ELIGIBILITY_PER_TICK = 4;
/** A person whose read could not be made (directory unreachable or busy) is not tried again before this. */
export const HUB_ELIGIBILITY_RETRY_MS = 15 * 60_000;

type Log = (level: "info" | "warn", message: string, meta?: Record<string, unknown>) => void;

/** Keep the idle poll, but drain a backlog in small turns. Start the delay after
 * settlement so a slow directory never accumulates queued ticks. */
export const HUB_ELIGIBILITY_BUSY_MS = 1_000;
export function scheduleEligibilityRefresh(tick: () => Promise<number>) {
  let closed = false;
  async function run() {
    let count = 0;
    try { count = await tick(); } catch { /* resume at idle pace */ }
    if (!closed) timer = setTimeout(run, count === HUB_ELIGIBILITY_PER_TICK ? HUB_ELIGIBILITY_BUSY_MS : HUB_ELIGIBILITY_TICK_MS).unref();
  }
  let timer = setTimeout(run, HUB_ELIGIBILITY_TICK_MS).unref();
  return () => { closed = true; clearTimeout(timer); };
}

type Candidate = { person: string; realm: string; object_id: string; nested?: string };
const key = (row: Candidate) => row.nested === undefined ? row.person : row.person + "\n" + row.nested;

export function createHubEligibilityRefresh(core: HubCore, log?: Log) {
  const warn = createLogLimiter((level, message, meta) => log?.(level, message, meta));
  const later = new Map<string, number>();       // person → not before (a read that could not be made)
  let running = false;
  return {
    /** One tick: re-read up to HUB_ELIGIBILITY_PER_TICK people whose answer is older than the refresh interval. */
    async tick(): Promise<number> {
      if (running) return 0;
      running = true;
      try {
        const now = core.now();
        for (const [k, at] of later) if (at <= now) later.delete(k);
        const cutoff = now - HUB_ELIGIBILITY_REFRESH_MS;
        const { due, overdue, overdueGroups } = core.atomic(db => {
          db.prepare("DELETE FROM hub_people_groups WHERE last_used_at<=?").run(now - HUB_GROUPS_UNUSED_MS);
          const stale = now - HUB_ELIGIBILITY_STALE_MS;
          const overdue = (db.prepare("SELECT COUNT(*) AS n FROM hub_people WHERE status='active' AND last_checked_at<=?").get(stale) as { n: number }).n;
          const overdueGroups = (db.prepare("SELECT COUNT(*) AS n FROM hub_people_groups WHERE observed_at<=?").get(stale) as { n: number }).n;
          // A busy person is skipped after SQL selection. Look past one admission
          // window so a skipped key need not turn a full backlog into an idle poll.
          // Bound the lookahead even when one busy person has many nested sets.
          const limit = HUB_ELIGIBILITY_PER_TICK + later.size + DIRECTORY_TOTAL;
          const ready = (row: Candidate) => !later.has(key(row)) && core.canRefresh(personFromRow(row));
          const people = (db.prepare(`SELECT person, realm, object_id FROM hub_people WHERE status IN ('active','disabled') AND last_checked_at<=?
            ORDER BY last_checked_at, person LIMIT ?`).all(cutoff, limit) as Candidate[]).filter(ready);
          const groups = (db.prepare(`SELECT g.person, g.nested, p.realm, p.object_id FROM hub_people_groups g
            JOIN hub_people p ON p.person=g.person WHERE p.status='active' AND g.observed_at<=?
            ORDER BY g.observed_at, g.person, g.nested LIMIT ?`).all(cutoff, limit) as Candidate[]).filter(ready);
          // Each queue gets half a full turn. Lend unused slots to the other queue.
          const take = Math.max(HUB_ELIGIBILITY_PER_TICK / 2, HUB_ELIGIBILITY_PER_TICK - groups.length);
          return { due: people.slice(0, take).concat(groups).slice(0, HUB_ELIGIBILITY_PER_TICK), overdue, overdueGroups };
        });
        if (overdue + overdueGroups > 0) warn("warn", "Hub eligibility refresh is behind", { overdue, ...(overdueGroups ? { overdueGroups } : {}) }, "behind");
        let read = 0;
        for (const row of due) {
          const who = personFromRow(row);
          if (!core.live()) break;
          // A previous await may have let a sign-in, forced check or disable retire this work.
          if (!core.canRefresh(who)) continue;
          const nested = row.nested;
          if (read && !core.atomic(db => nested === undefined
            ? db.prepare("SELECT 1 FROM hub_people WHERE person=? AND status IN ('active','disabled') AND last_checked_at<=?").get(row.person, cutoff)
            : db.prepare(`SELECT 1 FROM hub_people_groups g JOIN hub_people p ON p.person=g.person
                WHERE g.person=? AND g.nested=? AND p.status='active' AND g.observed_at<=? AND g.last_used_at>?`)
                .get(row.person, nested, cutoff, core.now() - HUB_GROUPS_UNUSED_MS))) continue;
          read++;
          try {
            if (nested === undefined) await core.readEligibility(who, true, "eligibility-refresh");
            else {
              const facts = await core.readGroups(who, nested ? nested.split(",") : [], false);
              if (facts.kind === "unknown") throw new HubProtocolError("unavailable");
            }
          } catch (error) {
            const code = error instanceof HubGroupReadOverload ? "backpressure" : error instanceof HubProtocolError ? error.code : "error";
            if (code === "revoked") break;
            later.set(key(row), core.now() + HUB_ELIGIBILITY_RETRY_MS);
            if (nested === undefined) warn("warn", "Hub eligibility refresh deferred", { cause: code }, code);
            else warn("warn", "Hub group refresh deferred", { cause: code }, `groups-${code}`);
            if (code === "backpressure") break;
          }
        }
        return read;
      } finally { running = false; }
    },
  };
}
export type HubEligibilityRefresh = ReturnType<typeof createHubEligibilityRefresh>;
