import type Database from "better-sqlite3";
import type { HubEmailFailure } from "./transport.js";

export const emailKinds = ["mention", "direct", "answer"] as const;
const activityKinds = [...emailKinds, "test"] as const;
type ActivityKind = typeof activityKinds[number];
const utcDay = (time: number) => Math.floor(time / 86_400_000);

export function pruneEmailActivity(db: Database.Database, now: number): void {
  db.prepare("DELETE FROM hub_email_daily WHERE day<?").run(utcDay(now) - 29);
}

export function recordEmailActivity(db: Database.Database, now: number, kinds: Iterable<ActivityKind>, failure?: HubEmailFailure): void {
  const daily = db.prepare(`INSERT INTO hub_email_daily(day,kind,sent,failed) VALUES(?,?,?,?)
    ON CONFLICT(day,kind) DO UPDATE SET sent=sent+excluded.sent,failed=failed+excluded.failed`);
  // One digest counts once for each included kind, regardless of how many events it carries.
  for (const kind of new Set(kinds)) daily.run(utcDay(now), kind, failure ? 0 : 1, failure ? 1 : 0);
  if (failure) {
    db.prepare("UPDATE hub_email_activity SET last_failure=?,last_failed_at=? WHERE id=1 AND (last_failed_at IS NULL OR last_failed_at<=?)")
      .run(failure, now, now);
  } else {
    db.prepare("UPDATE hub_email_activity SET last_sent_at=? WHERE id=1 AND (last_sent_at IS NULL OR last_sent_at<=?)").run(now, now);
  }
}

export function readEmailActivity(db: Database.Database, now: number) {
  const day = utcDay(now);
  const counts = db.prepare("SELECT kind,SUM(sent) AS sent FROM hub_email_daily WHERE day BETWEEN ? AND ? GROUP BY kind")
    .all(day - 6, day) as { kind: ActivityKind; sent: number }[];
  const { last_sent_at, last_failure, last_failed_at } = db.prepare("SELECT * FROM hub_email_activity WHERE id=1").get() as {
    last_sent_at: number | null; last_failure: HubEmailFailure | null; last_failed_at: number | null;
  };
  return {
    lastSentAt: last_sent_at,
    sentLast7Days: Object.fromEntries(activityKinds.map(kind => [kind, counts.find(row => row.kind === kind)?.sent ?? 0])),
    lastFailure: last_failure && last_failed_at !== null ? { reason: last_failure, at: last_failed_at } : null,
  };
}
