/**
 * S-329: what a web Go back came to, after the restart that ended it.
 *
 * A Go back that stops the fleet ends in a fleet that boots on the result (the older version once it went back, the
 * newer one after a rollback). That boot clears the web receipt (fleet-manager.ts clearSettledUpdateMarker), so the page
 * would show nothing. Before clearing, the boot keeps a small record here naming the receipt and the committed update it
 * returned from; the page's view reads the outcome from the update journal (the go-back attempt's own `outcome`), never
 * from this record, which only says which attempt to look at.
 *
 * Needs a person (manual-recovery) has no line: every fleet start is refused then (update-journal.ts fleetStartGate),
 * and the refusal names `agend update --resolve`.
 */
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { defaultJournalIo, journalDir, readAttemptRecord, type JournalIo } from "./update-journal.js";

export const GO_BACK_RESULT_FILE = "update-goback-result.json";
const ID = /^\d{8}T\d{6}Z-[a-f0-9]{8}$/;

/** What the boot keeps: the receipt (its start) and the committed update the Go back returned from. */
export interface GoBackResultRecord { startedAt: number; goBackOf: string; version: string }

/**
 * - `went-back`: the go-back attempt committed; `version` is the one it returned to, `installed` the one it left.
 * - `rolled-back`: it ended and AgEnD is back on the version it was on (rolled back, or abandoned before installing).
 * - `unknown`: no go-back attempt of this receipt has an outcome (it never opened, or its record can't be read).
 */
export type GoBackOutcome = "went-back" | "rolled-back" | "unknown";
export interface GoBackResult { startedAt: number; outcome: GoBackOutcome; version: string; installed: string | null }

const path = (dataDir: string) => join(dataDir, GO_BACK_RESULT_FILE);

/** Kept by the boot, best effort: a failed write only means no line (never a failed boot). */
export function keepGoBackResult(dataDir: string, record: GoBackResultRecord): boolean {
  if (!Number.isSafeInteger(record.startedAt) || !ID.test(record.goBackOf) || typeof record.version !== "string" || !record.version) return false;
  try { atomicWriteFileSync(path(dataDir), JSON.stringify(record), { mode: 0o600 }); return true; } catch { return false; }
}

export function readGoBackResultRecord(dataDir: string): GoBackResultRecord | null {
  try {
    const r = JSON.parse(readFileSync(path(dataDir), "utf8")) as Partial<GoBackResultRecord>;
    if (!Number.isSafeInteger(r.startedAt) || typeof r.goBackOf !== "string" || !ID.test(r.goBackOf) || typeof r.version !== "string" || !r.version) return null;
    return { startedAt: r.startedAt!, goBackOf: r.goBackOf, version: r.version };
  } catch { return null; }
}

/** A new update or Go back makes the last one's line stale. */
export function forgetGoBackResult(dataDir: string): void {
  try { unlinkSync(path(dataDir)); } catch { /* absent is the goal */ }
}

/**
 * The outcome from the journal: the newest go-back attempt of `goBackOf` opened at or after the receipt started. One that
 * is still open has no outcome yet (null: show nothing).
 */
export function goBackResultOf(home: string, record: GoBackResultRecord, io: JournalIo = defaultJournalIo): GoBackResult | null {
  let ids: string[];
  try { ids = io.list(join(journalDir(home), "attempts")).filter(n => ID.test(n)); } catch { ids = []; }
  const mine = ids.map(id => readAttemptRecord(home, id, io))
    .filter(a => !!a && a.kind === "go-back" && a.goBackOf === record.goBackOf && Date.parse(a.createdAt) >= record.startedAt)
    .sort((a, b) => Date.parse(b!.createdAt) - Date.parse(a!.createdAt));
  const a = mine[0];
  if (!a) return { startedAt: record.startedAt, outcome: "unknown", version: record.version, installed: null };
  if (!a.outcome) return null;
  const outcome: GoBackOutcome | null = a.outcome.kind === "committed" ? "went-back"
    : a.outcome.kind === "rolled-back" || a.outcome.kind === "abandoned" ? "rolled-back" : null;
  // manual-recovery: the fleet doesn't start while it lasts; after `agend update --resolve` there is nothing left to say.
  if (!outcome) return null;
  return { startedAt: record.startedAt, outcome, version: a.to.version, installed: a.from.version };
}
