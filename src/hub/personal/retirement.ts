import type { Database } from "better-sqlite3";

export const PERSONAL_AGENT_RETIRED = "hubPointer.personalRetired";
export const PERSONAL_AGENT_RETIRED_MESSAGE = "Personal agents are replaced by My AI apps: connect your own Claude Code or Codex there.";

/** Retained rows still describe history. No Fleet exposure or grant is rewritten by retirement. */
export function freezeRetiredPersonalExposures(db: Database): void {
  db.prepare(`UPDATE hub_exposures
    SET state = 'frozen', frozen_through = MAX(frozen_through, revision)
    WHERE source_kind = 'personal' AND (state <> 'frozen' OR frozen_through < revision)`).run();
}
