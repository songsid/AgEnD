import type { Database } from "better-sqlite3";

/** Retained rows still describe history. No Fleet exposure or grant is rewritten by retirement. */
export function freezeRetiredPersonalExposures(db: Database): void {
  db.prepare(`UPDATE hub_exposures
    SET state = 'frozen', frozen_through = MAX(frozen_through, revision)
    WHERE source_kind = 'personal' AND (state <> 'frozen' OR frozen_through < revision)`).run();
}
