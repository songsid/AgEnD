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
        const due = core.atomic((db) => db.prepare(`SELECT person, realm, object_id FROM hub_people WHERE status IN ('active','disabled') AND last_checked_at<=?
          ORDER BY last_checked_at, person LIMIT ?`).all(now - HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_PER_TICK + later.size) as
          { person: string; realm: string; object_id: string }[]);
        // Fable R2: behind (more people than the pace covers, or a long outage)? Say so, never who. Their next use reads
        // them live (HubCore.current), so the warning is about load, not about safety.
        const overdue = core.atomic((db) => (db.prepare("SELECT COUNT(*) AS n FROM hub_people WHERE status='active' AND last_checked_at<=?").get(now - HUB_ELIGIBILITY_STALE_MS) as { n: number }).n);
        // M-4150 B (the leader): kept group facts unused for 7 days go; only the ones in use are refreshed.
        const overdueGroups = core.atomic((db) => {
          db.prepare("DELETE FROM hub_people_groups WHERE last_used_at<=?").run(now - HUB_GROUPS_UNUSED_MS);
          return (db.prepare("SELECT COUNT(*) AS n FROM hub_people_groups WHERE observed_at<=?").get(now - HUB_ELIGIBILITY_STALE_MS) as { n: number }).n;
        });
        if (overdue + overdueGroups > 0) warn("warn", "Hub eligibility refresh is behind", { overdue, ...(overdueGroups ? { overdueGroups } : {}) }, "behind");
        let read = 0;
        for (const row of due) {
          if (read >= HUB_ELIGIBILITY_PER_TICK) break;
          if (later.has(row.person)) continue;
          read++;
          try { await core.readEligibility(personFromRow(row), true, "eligibility-refresh"); }
          catch (error) {
            const code = error instanceof HubProtocolError ? error.code : "error";
            if (code === "revoked") break;                // the Hub is closing or was replaced: stop here
            later.set(row.person, now + HUB_ELIGIBILITY_RETRY_MS);
            warn("warn", "Hub eligibility refresh deferred", { cause: code }, code);
            if (code === "backpressure") break;           // the directory reads are full now: the next tick goes on
          }
        }
        // M-4150 B: then the kept AD group facts of active people, oldest first, in what is left of this tick's pace.
        if (read >= HUB_ELIGIBILITY_PER_TICK) return read;
        const groupsDue = core.atomic((db) => db.prepare(`SELECT g.person, g.nested, p.realm, p.object_id FROM hub_people_groups g
          JOIN hub_people p ON p.person=g.person WHERE p.status='active' AND g.observed_at<=?
          ORDER BY g.observed_at, g.person, g.nested LIMIT ?`).all(now - HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_PER_TICK + later.size) as
          { person: string; nested: string; realm: string; object_id: string }[]);
        for (const row of groupsDue) {
          if (read >= HUB_ELIGIBILITY_PER_TICK) break;
          const key = `${row.person}\n${row.nested}`;
          if (later.has(key)) continue;
          read++;
          try {
            const facts = await core.readGroups(personFromRow(row), row.nested ? row.nested.split(",") : [], false);
            if (facts.kind === "unknown") { later.set(key, now + HUB_ELIGIBILITY_RETRY_MS); warn("warn", "Hub group refresh deferred", { cause: "unavailable" }, "groups-unavailable"); }
          } catch (error) {
            const code = error instanceof HubGroupReadOverload ? "backpressure" : error instanceof HubProtocolError ? error.code : "error";
            if (code === "revoked") break;
            later.set(key, now + HUB_ELIGIBILITY_RETRY_MS);
            warn("warn", "Hub group refresh deferred", { cause: code }, `groups-${code}`);
            if (code === "backpressure") break;
          }
        }
        return read;
      } finally { running = false; }
    },
  };
}
export type HubEligibilityRefresh = ReturnType<typeof createHubEligibilityRefresh>;
