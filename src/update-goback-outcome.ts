/**
 * S-329: what a web Go back came to, after the restart that ended it.
 *
 * A Go back that stops the fleet ends in a fleet that boots on the result (the older version once it went back, the
 * newer one after a rollback), and that boot clears the web receipt. So the updater itself — the newer version's code,
 * whatever version it returns to — records which journal attempt is this web Go back's, under the locks, right before
 * opening it (Prism #4897 P2-1: the exact attempt, never "the newest of that update"). The page's view reads that one
 * attempt's outcome from the journal; this record only says which attempt to look at. A Go back typed in a terminal
 * forgets the record instead (Fable #4897), as does any new update or Go back the fleet starts.
 *
 * Needs a person (manual-recovery) has no line: every fleet start is refused then (update-journal.ts fleetStartGate),
 * and the refusal names `agend update --resolve`.
 */
import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { attemptDir, defaultJournalIo, readAttemptRecord, type JournalIo } from "./update-journal.js";

export const GO_BACK_RESULT_FILE = "update-goback-result.json";
const ID = /^\d{8}T\d{6}Z-[a-f0-9]{8}$/;
const VERSION = /^[0-9A-Za-z.+-]{1,64}$/;
const MAX_BYTES = 4096;

/** The web receipt (its start), the update it returns from, the go-back attempt it opens, and the version it returns to. */
export interface GoBackResultRecord { startedAt: number; goBackOf: string; attemptId: string; version: string }

/**
 * - `went-back`: the attempt committed; `version` is the one it returned to, `installed` the one it left.
 * - `rolled-back`: it ended and AgEnD is back on the version it was on (rolled back, or abandoned before installing).
 * - `unknown`: the attempt's record is there but can't be read.
 */
export type GoBackOutcome = "went-back" | "rolled-back" | "unknown";
export interface GoBackResult { startedAt: number; outcome: GoBackOutcome; version: string; installed: string | null }

const path = (dataDir: string) => join(dataDir, GO_BACK_RESULT_FILE);
const valid = (r: Partial<GoBackResultRecord>): r is GoBackResultRecord => Number.isSafeInteger(r.startedAt) && (r.startedAt as number) > 0
  && typeof r.goBackOf === "string" && ID.test(r.goBackOf) && typeof r.attemptId === "string" && ID.test(r.attemptId)
  && typeof r.version === "string" && VERSION.test(r.version);

/** Written by the updater, best effort: a failed write only means no line (never a failed Go back). */
export function keepGoBackResult(dataDir: string, record: GoBackResultRecord): boolean {
  if (!valid(record)) return false;
  try { atomicWriteFileSync(path(dataDir), JSON.stringify(record), { mode: 0o600 }); return true; } catch { return false; }
}

/** A regular file of at most 4 KiB, of the record's shape (Fable #4897 hygiene); anything else is no record. */
export function readGoBackResultRecord(dataDir: string): GoBackResultRecord | null {
  try {
    const st = lstatSync(path(dataDir));
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const r = JSON.parse(readFileSync(path(dataDir), "utf8")) as Partial<GoBackResultRecord>;
    return valid(r) ? { startedAt: r.startedAt, goBackOf: r.goBackOf, attemptId: r.attemptId, version: r.version } : null;
  } catch { return null; }
}

/** A new update or Go back makes the last one's line stale. Never throws. */
export function forgetGoBackResult(dataDir: string): void {
  try { unlinkSync(path(dataDir)); } catch { /* absent is the goal */ }
}

/**
 * The outcome of exactly the recorded attempt (one read). Not opened yet, still open, or needing a person: null (no line).
 * Its directory there but its record unreadable, or not this Go back's: the fallback.
 */
export function goBackResultOf(home: string, record: GoBackResultRecord, io: JournalIo = defaultJournalIo): GoBackResult | null {
  const a = readAttemptRecord(home, record.attemptId, io);
  if (!a) {
    let there = false;
    try { there = lstatSync(attemptDir(home, record.attemptId)).isDirectory(); } catch { /* not opened (yet) */ }
    return there ? { startedAt: record.startedAt, outcome: "unknown", version: record.version, installed: null } : null;
  }
  if (a.kind !== "go-back" || a.goBackOf !== record.goBackOf) return { startedAt: record.startedAt, outcome: "unknown", version: record.version, installed: null };
  if (!a.outcome) return null;
  const outcome: GoBackOutcome | null = a.outcome.kind === "committed" ? "went-back"
    : a.outcome.kind === "rolled-back" || a.outcome.kind === "abandoned" ? "rolled-back" : null;
  // manual-recovery: the fleet doesn't start while it lasts; after `agend update --resolve` there is nothing left to say.
  if (!outcome) return null;
  return { startedAt: record.startedAt, outcome, version: a.to.version, installed: a.from.version };
}
