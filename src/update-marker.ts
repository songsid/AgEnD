/**
 * A cross-process marker saying "a planned fleet replacement is running".
 *
 * Why a file and not a boolean: the noise this suppresses spans three
 * processes. `agend update` runs `npm install -g`, which replaces the package
 * directory *while the old fleet daemon is still running* — that alone kills
 * MCP servers, and the old daemon dutifully reports each one. Then `agend
 * restart` SIGTERMs the daemon, and instances die during the stop. None of this
 * is an incident, but the process that knows an update is happening is not the
 * process sending the alerts.
 *
 * The marker always expires. An update that dies halfway (npm fails, the
 * machine reboots) must not leave the fleet permanently unable to report a real
 * crash — a stale marker is ignored, and the next fleet startup deletes it.
 */
import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { forgetGoBackResult } from "./update-goback-outcome.js";

/**
 * How long a marker is believed. Long enough for a slow npm install plus a
 * fleet restart on a loaded machine; short enough that a broken update costs
 * one quiet window, not silence until someone notices.
 */
export const UPDATE_MARKER_MAX_AGE_MS = 15 * 60_000;

const FILE = "update-in-progress.json";

export type UpdateProgressStage =
  | "preparing"
  | "downloading"
  | "installed"
  | "stopping"
  | "starting"
  | "complete"
  | "failed";

/** Missing on markers written before `/restart full`; those are updates. */
export type UpdateProgressOperation = "update" | "full-restart";

export interface UpdateProgressTarget {
  /** S-92: "web" — a web-only fleet's Settings restart (no chat message; its notices are the dashboard's). */
  surface?: "web";
  adapterId: string;
  chatId: string;
  threadId?: string;
  messageId: string;
  /**
   * S-315: "claimed" — a chat /update that took the machine's claim and wrote this marker for it (FleetManager
   * launchChatUpdate), so its updater gets a launch key like a web press. Absent on any other chat message's marker.
   * Recognition only, never proof: the launch key does that. Older readers ignore it.
   */
  launch?: "claimed";
}

export interface UpdateProgressState {
  operation?: UpdateProgressOperation;
  stage: UpdateProgressStage;
  target: UpdateProgressTarget;
  version?: string;
  error?: string;
  failedStage?: UpdateProgressStage;
  /** Non-fatal cleanup note (e.g. old system copy left behind, #1660). */
  warning?: string;
  /**
   * Verbatim copy-paste cleanup command. Unlike prose it is never whitespace-
   * normalized or sliced: a path with double spaces or a long absolute npm
   * path must survive byte-exact (#1660 review). Bounded by the platform
   * (it names one absolute path), not by a prose length cap.
   */
  cleanupCommand?: string;
  /** #1660: the retire outcome is still owed (set before restart) or recorded. */
  cleanup?: "pending" | "done";
  /** S-327: this record is a Go back's (`version` is the one it returns to), not an update's. */
  goBack?: true;
  /** M-5314: how many working agents a manual update interrupts, said on its progress until the new version starts. */
  interrupted?: number;
}

/** Which update receipt a cleanup outcome belongs to (owner fence, #1660). */
export interface UpdateReceipt {
  startedAt: number;
  messageId: string;
  operation: UpdateProgressOperation;
}

export function updateReceiptOf(marker: (UpdateMarker & { progress: UpdateProgressState }) | null): UpdateReceipt | null {
  if (!marker?.progress?.target?.messageId) return null;
  return { startedAt: marker.startedAt, messageId: marker.progress.target.messageId, operation: updateProgressOperation(marker.progress) };
}

function sameReceipt(a: UpdateReceipt | null, b: UpdateReceipt | null): boolean {
  return !!a && !!b && a.startedAt === b.startedAt && a.messageId === b.messageId && a.operation === b.operation;
}

/**
 * #1737 review: a marker's identity — when it was started and, for a chat-tracked one, its receipt — so a reader can
 * tell "still the marker I adopted" from a newer one written since (a `/restart full`, a new `/update`).
 */
export interface UpdateMarkerIdentity {
  startedAt: number;
  receipt: UpdateReceipt | null;
}

export function updateMarkerIdentity(dataDir: string): UpdateMarkerIdentity | null {
  const marker = readMarker(dataDir);
  if (!marker) return null;
  return { startedAt: marker.startedAt, receipt: marker.progress ? updateReceiptOf(marker as UpdateMarker & { progress: UpdateProgressState }) : null };
}

/** The same marker: started at the same time, with the same receipt (or none on both). */
export function sameUpdateMarker(a: UpdateMarkerIdentity | null, b: UpdateMarkerIdentity | null): boolean {
  if (!a || !b || a.startedAt !== b.startedAt) return false;
  return a.receipt === null ? b.receipt === null : sameReceipt(a.receipt, b.receipt);
}

/**
 * Mark the current update as owing its retire outcome, before the restart
 * that may let a new fleet consume this receipt. Returns the receipt the
 * later write must still match.
 */
export function markCleanupPending(dataDir: string): UpdateReceipt | null {
  const marker = readUpdateProgress(dataDir);
  const receipt = updateReceiptOf(marker);
  if (!receipt || !marker) return null;
  marker.pid = process.pid;
  marker.progress = { ...marker.progress, cleanup: "pending" };
  return writeMarker(dataDir, marker) ? receipt : null;
}

/**
 * Record a retire outcome against the receipt captured before the restart.
 * Refuses when the marker is gone (the new fleet already consumed it) or
 * belongs to another operation (e.g. a later full-restart adopted it) — the
 * warning was already printed to the updater's own output, so refusing here
 * loses nothing the operator saw.
 */
export function writeCleanupOutcome(
  dataDir: string,
  receipt: UpdateReceipt | null,
  outcome: { warning?: string; cleanupCommand?: string } | null,
): boolean {
  if (!receipt) return false;
  const marker = readUpdateProgress(dataDir);
  if (!marker || !sameReceipt(updateReceiptOf(marker), receipt)) return false;
  marker.pid = process.pid;
  marker.progress = {
    ...marker.progress,
    // Prose follows the same rule as setUpdateProgressStage; the command is
    // verbatim so quoted paths survive byte-exact.
    ...(outcome?.warning !== undefined ? { warning: outcome.warning.replace(/\s+/g, " ").trim().slice(0, 300) } : {}),
    ...(outcome?.cleanupCommand !== undefined ? { cleanupCommand: outcome.cleanupCommand } : {}),
    cleanup: "done",
  };
  return writeMarker(dataDir, marker);
}

export interface UpdateMarker {
  startedAt: number;
  pid: number;
  progress?: UpdateProgressState;
  /**
   * S-252: the update transaction's (Phase 2) marker — never handed on (its updater waits out the attempt, and the new
   * or restored fleet clears it), so with no receipt it is an update only while its writer runs. Absent on every other
   * marker: today's updater can exit 75 with a restart job still pending and leave its marker for the replacement fleet.
   */
  writerBound?: true;
  /**
   * S-312: the updater is waiting for an idle fleet before it opens anything (its pid, and the latest the wait can last).
   * Still an update for admission (no second launch, the launch's claim kept) while that updater runs and the wait lasts,
   * but not yet underway (isUpdateUnderway): crash alerts and a full restart aren't held back for a wait that can take hours.
   */
  waiting?: { pid: number; until: number };
  /** S-312: when the update went on after its wait — its 15-minute life counts from here, not from startedAt. */
  activeSince?: number;
}

function markerPath(dataDir: string): string {
  return join(dataDir, FILE);
}

function readMarker(dataDir: string): UpdateMarker | null {
  const read = readMarkerOnce(dataDir);
  return read.kind === "marker" ? read.marker : null;
}

/** One read of the marker's path: absent, there but not a marker (unreadable, truncated, a directory), or the marker. */
function readMarkerOnce(dataDir: string): { kind: "absent" } | { kind: "unreadable" } | { kind: "marker"; marker: UpdateMarker } {
  let text: string;
  try { text = readFileSync(markerPath(dataDir), "utf-8"); }
  catch (err) { return (err as NodeJS.ErrnoException)?.code === "ENOENT" ? { kind: "absent" } : { kind: "unreadable" }; }
  try {
    const parsed = JSON.parse(text) as Partial<UpdateMarker>;
    if (typeof parsed.startedAt !== "number" || !Number.isFinite(parsed.startedAt)) return { kind: "unreadable" };
    if (typeof parsed.pid !== "number" || !Number.isFinite(parsed.pid)) return { kind: "unreadable" };
    return { kind: "marker", marker: withOwnOutcome(dataDir, parsed as UpdateMarker) };
  } catch {
    return { kind: "unreadable" };
  }
}

/**
 * Prism #4896 r2: a receipt's own terminal outcome, kept beside the marker under a name only that receipt has
 * (its startedAt and writer pid). Written there, never into the shared path, a late failure can't land on a successor
 * published meanwhile; every reader sees it projected onto the marker only while that same receipt is the marker.
 */
function outcomePath(dataDir: string, startedAt: number, pid: number): string {
  return join(dataDir, `update-in-progress.${startedAt}-${pid}.outcome.json`);
}

function withOwnOutcome(dataDir: string, marker: UpdateMarker): UpdateMarker {
  if (!marker.progress) return marker;
  let text: string;
  try { text = readFileSync(outcomePath(dataDir, marker.startedAt, marker.pid), "utf-8"); } catch { return marker; }
  try {
    const o = JSON.parse(text) as { startedAt?: unknown; pid?: unknown; progress?: UpdateProgressState };
    if (o.startedAt !== marker.startedAt || o.pid !== marker.pid || !o.progress || typeof o.progress.stage !== "string") return marker;
    return { ...marker, progress: o.progress };
  } catch { return marker; }
}

function writeMarker(dataDir: string, marker: UpdateMarker): boolean {
  const path = markerPath(dataDir);
  try {
    atomicWriteFileSync(path, JSON.stringify(marker), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** Persist the channel message that `/update` will edit across process restart. False: it could not be written. */
export function beginUpdateProgress(dataDir: string, target: UpdateProgressTarget, now = Date.now(), goBack?: { version: string }): boolean {
  forgetGoBackResult(dataDir);   // S-329: a new update or Go back makes the last Go back's line stale
  return writeMarker(dataDir, {
    startedAt: now,
    pid: process.pid,
    // Prism #4896 P2-2: a Go back's receipt is whole in its one write (no second write that could land on a successor).
    progress: { operation: "update", stage: "preparing", target, ...(goBack ? { version: goBack.version, goBack: true as const } : {}) },
  });
}

/**
 * S-315 (Prism #5000 P3): a claimed chat /update's receipt, whole in its one write — "preparing" and the version with
 * it — so no follow-up write rereads the shared marker and lands on a successor. False: it could not be written.
 */
export function beginClaimedUpdateProgress(dataDir: string, target: UpdateProgressTarget, startedAt: number, version?: string): boolean {
  forgetGoBackResult(dataDir);   // S-329: a new update makes the last Go back's line stale
  return writeMarker(dataDir, {
    startedAt,
    pid: process.pid,
    progress: { operation: "update", stage: "preparing", target, ...(version ? { version } : {}) },
  });
}

/**
 * Persist `/restart full` before launching the reload helper. Unlike update,
 * failure is returned to the caller: an untracked process reload must not start.
 */
export function beginFullRestartProgress(
  dataDir: string,
  target: UpdateProgressTarget,
  now = Date.now(),
): boolean {
  return writeMarker(dataDir, {
    startedAt: now,
    pid: process.pid,
    progress: { operation: "full-restart", stage: "stopping", target },
  });
}

/** Backward-compatible: old markers had no operation and always meant update. */
export function updateProgressOperation(progress: UpdateProgressState): UpdateProgressOperation {
  return progress.operation === "full-restart" ? "full-restart" : "update";
}

/** Read the live progress contract shared by the old CLI and the new fleet. */
export function readUpdateProgress(dataDir: string): (UpdateMarker & { progress: UpdateProgressState }) | null {
  const marker = readMarker(dataDir);
  if (!marker?.progress?.target?.messageId || !marker.progress.target.adapterId) return null;
  return marker as UpdateMarker & { progress: UpdateProgressState };
}

/** Advance the cross-process progress state without losing its message target. */
export function setUpdateProgressStage(
  dataDir: string,
  stage: UpdateProgressStage,
  details: { version?: string; error?: string; warning?: string; cleanupCommand?: string; cleanup?: "pending" | "done"; goBack?: true; interrupted?: number } = {},
): boolean {
  const marker = readMarker(dataDir);
  if (!marker?.progress) return false;
  const previousStage = marker.progress.stage;
  marker.pid = process.pid;
  marker.progress = {
    ...marker.progress,
    stage,
    ...(details.version !== undefined ? { version: details.version } : {}),
    ...(details.error !== undefined ? { error: details.error.replace(/\s+/g, " ").trim().slice(0, 300) } : {}),
    ...(details.warning !== undefined ? { warning: details.warning.replace(/\s+/g, " ").trim().slice(0, 300) } : {}),
    ...(details.cleanupCommand !== undefined ? { cleanupCommand: details.cleanupCommand } : {}),
    ...(details.cleanup !== undefined ? { cleanup: details.cleanup } : {}),
    ...(details.goBack ? { goBack: true as const } : {}),
    ...(details.interrupted ? { interrupted: details.interrupted } : {}),
    // M-2738 (rig): a second failure (the CLI's, then the launch watcher's) keeps the stage the update failed in.
    ...(stage === "failed" ? { failedStage: previousStage === "failed" ? marker.progress.failedStage ?? previousStage : previousStage } : {}),
  };
  return writeMarker(dataDir, marker);
}

/**
 * Prism #5177: an outcome for exactly one record — the one started at `startedAt` and still written by one of `writers`
 * (a launch's receipt: the fleet that wrote it, or this updater once it took it over; this updater's own record: its own
 * pid). Another updater that took the record over keeps its startedAt but not its pid, so it never matches. Written under
 * that record's own name (the receipt-scoped outcome beside the marker, projected by every reader while that record is
 * the marker), never into the shared path: a successor's record stays exactly as it is. A completed record never changes.
 */
export function setRecordOutcome(dataDir: string, startedAt: number, writers: readonly number[], stage: "failed" | "complete",
  details: { error?: string; version?: string; warning?: string; cleanupCommand?: string }): boolean {
  const marker = readMarker(dataDir);
  if (!marker?.progress || marker.startedAt !== startedAt || !writers.includes(marker.pid) || marker.progress.stage === "complete") return false;
  const previous = marker.progress.stage;
  const text = (v: string) => v.replace(/\s+/g, " ").trim().slice(0, 300);
  const progress: UpdateProgressState = { ...marker.progress, stage,
    ...(details.version !== undefined ? { version: details.version } : {}),
    ...(details.error !== undefined ? { error: text(details.error) } : {}),
    ...(details.warning !== undefined ? { warning: text(details.warning) } : {}),
    ...(details.cleanupCommand !== undefined ? { cleanupCommand: details.cleanupCommand } : {}),
    ...(stage === "failed" ? { failedStage: previous === "failed" ? marker.progress.failedStage ?? previous : previous } : {}) };
  try {
    atomicWriteFileSync(outcomePath(dataDir, startedAt, marker.pid), JSON.stringify({ startedAt, pid: marker.pid, progress }), { mode: 0o600 });
    return true;
  } catch { return false; }
}

/** Prism #5177: this updater's own record, removed only while it is still that record (its startedAt and pid) and carries no progress. */
export function clearOwnUpdateMarker(dataDir: string, startedAt: number, pid = process.pid): void {
  const marker = readMarker(dataDir);
  if (marker && marker.startedAt === startedAt && marker.pid === pid && !marker.progress) clearUpdateMarker(dataDir);
}

/**
 * Prism #4896 P2-2: setUpdateProgressStage, only on the receipt started at `startedAt` by this process — a launch's late
 * failure never lands on a successor's record. False: not that receipt (left untouched), or it could not be written.
 */
export function setOwnUpdateProgressStage(dataDir: string, startedAt: number, stage: "failed", details: { error: string },
  /** S-315 (Prism #5000 r2): the launched updater's pid — the same receipt once that updater took it over (its pid written
   *  with the receipt's startedAt kept) is still this launch's; a completed one is never failed. */
  opts: { updaterPid?: number } = {}): boolean {
  const marker = readMarker(dataDir);
  const writer = marker?.pid === process.pid || (opts.updaterPid !== undefined && marker?.pid === opts.updaterPid);
  if (!marker?.progress || marker.startedAt !== startedAt || !writer || marker.progress.stage === "complete") return false;
  const previous = marker.progress.stage;
  const progress: UpdateProgressState = { ...marker.progress, stage, error: details.error.replace(/\s+/g, " ").trim().slice(0, 300),
    failedStage: previous === "failed" ? marker.progress.failedStage ?? previous : previous };
  // Written under the receipt's own name: the shared marker is never rewritten here (a successor's stays as it is).
  try {
    atomicWriteFileSync(outcomePath(dataDir, startedAt, marker.pid), JSON.stringify({ startedAt, pid: marker.pid, progress }), { mode: 0o600 });
    return true;
  } catch { return false; }
}

/** Called by `agend update` before it touches anything. */
export function markUpdateInProgress(dataDir: string, now = Date.now(), pid = process.pid, opts: { writerBound?: true } = {}): number {
  const existing = readMarker(dataDir);
  if (!existing) forgetGoBackResult(dataDir);   // S-329: a terminal `agend update` of its own also makes the last Go back's line stale
  const startedAt = existing?.startedAt ?? now;   // Prism #5177: returned, so the writer can scope its later outcomes to this record
  writeMarker(dataDir, {
    startedAt,
    pid,
    ...(existing?.progress ? { progress: existing.progress } : {}),
    ...(opts.writerBound ? { writerBound: true as const } : {}),
    ...(existing?.activeSince !== undefined ? { activeSince: existing.activeSince } : {}),
  });
  return startedAt;
}

/**
 * S-312: the updater starts waiting for an idle fleet. A launch's record (the fleet's, with its receipt) is marked waiting
 * as it is — its writer pid unchanged, so the launch still knows it. With none and `create`, a typed `agend update` gets
 * its own tagged record (exclusive create), so no other update starts meanwhile. False: nothing was marked.
 */
export function markUpdateWaiting(dataDir: string, o: { now: number; pid: number; untilMs: number; create: boolean }): boolean {
  const waiting = { pid: o.pid, until: o.now + o.untilMs };
  const existing = readMarker(dataDir);
  if (existing) return writeMarker(dataDir, { ...existing, waiting });
  if (!o.create) return false;
  try {
    writeFileSync(markerPath(dataDir), JSON.stringify({ startedAt: o.now, pid: o.pid, writerBound: true, waiting }), { flag: "wx", mode: 0o600 });
    forgetGoBackResult(dataDir);
    return true;
  } catch { return false; }
}

/**
 * S-312: the wait is over. Idle: the record is no longer waiting and its life counts from now. Timed out: a record this
 * updater created for its wait is removed; a launch's is left for the caller to mark failed. Only this updater's wait.
 */
/** S-312: this updater's wait mark is still on the record (a restart or another update replaces it). */
export function holdsUpdateWait(dataDir: string, pid: number): boolean {
  return readMarker(dataDir)?.waiting?.pid === pid;
}

export function endUpdateWait(dataDir: string, pid: number, outcome: "go-on" | "timeout", now = Date.now()): void {
  const marker = readMarker(dataDir);
  if (!marker?.waiting || marker.waiting.pid !== pid) return;
  if (outcome === "timeout" && !marker.progress && marker.pid === pid) { clearUpdateMarker(dataDir); return; }
  const { waiting: _done, ...rest } = marker;
  writeMarker(dataDir, outcome === "go-on" ? { ...rest, activeSince: now } : rest);
}

/**
 * S-327 (Prism #4876): the update transaction's own tagged record (S-252), created only where none exists — an exclusive
 * create, so a record a fleet publishes meanwhile is never replaced. "exists": one is there; "failed": it couldn't be written.
 */
export function createWriterBoundMarker(dataDir: string, now: number, pid: number): "created" | "exists" | "failed" {
  try {
    writeFileSync(markerPath(dataDir), JSON.stringify({ startedAt: now, pid, writerBound: true }), { flag: "wx", mode: 0o600 });
    forgetGoBackResult(dataDir);   // S-329: a terminal update or Go back of its own makes the last web Go back's line stale
    return "created";
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EEXIST" ? "exists" : "failed";
  }
}


/** Called when the update finishes or gives up, and by the new fleet on startup. */
export function clearUpdateMarker(dataDir: string): void {
  try { unlinkSync(markerPath(dataDir)); } catch { /* absent is the goal */ }
  // Prism #4896 r2: every receipt's own outcome goes with it (none can match a marker that is gone).
  try { for (const n of readdirSync(dataDir)) if (/^update-in-progress\.\d+-\d+\.outcome\.json$/.test(n)) try { unlinkSync(join(dataDir, n)); } catch { /* gone */ } } catch { /* unreadable home */ }
}

/** Only ESRCH proves a pid gone (EPERM: another user's live process; anything else proves nothing). */
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException)?.code !== "ESRCH"; }
}

/**
 * Is an update in flight? False for a marker older than the max age — an
 * abandoned marker must not silence real incidents forever.
 */
export function isUpdateInProgress(dataDir: string, now = Date.now(), alive: (pid: number) => boolean = pidAlive): boolean {
  if (!existsSync(markerPath(dataDir))) return false;
  const marker = readMarker(dataDir);
  return marker ? markerInProgress(marker, now, alive) : false;
}

/**
 * S-312: an update in progress and past its idle wait — what crash alerts (isPlannedRestart) and a full restart defer to.
 * A waiting updater holds nothing and stops nothing yet.
 */
export function isUpdateUnderway(dataDir: string, now = Date.now(), alive: (pid: number) => boolean = pidAlive): boolean {
  if (!existsSync(markerPath(dataDir))) return false;
  const marker = readMarker(dataDir);
  return marker ? !marker.waiting && markerInProgress(marker, now, alive) : false;
}

/**
 * S-327 (Prism #4876 r4, r5): the marker's state from ONE read — "active" (an update in progress), "inactive" (settled,
 * expired, or a writer proven gone), "unverifiable" (there, but not readable as a marker), or "absent". A caller that
 * acts on "inactive" acts on exactly what it classified; isUpdateInProgress keeps its Boolean (unreadable reads false).
 */
export function updateMarkerState(dataDir: string, now = Date.now(), alive: (pid: number) => boolean = pidAlive): "absent" | "active" | "inactive" | "unverifiable" {
  const read = readMarkerOnce(dataDir);
  if (read.kind === "absent") return "absent";
  if (read.kind === "unreadable") return "unverifiable";
  return markerInProgress(read.marker, now, alive) ? "active" : "inactive";
}

function markerInProgress(marker: UpdateMarker, now: number, alive: (pid: number) => boolean): boolean {
  if (marker.progress?.stage === "failed" || marker.progress?.stage === "complete") return false;
  // S-252: the update transaction's own marker with no receipt (a CLI `agend update` in Phase 2) is an update only while
  // its writer runs — that updater waits out the attempt and hands the marker to no one. One whose writer is gone (an
  // attempt abandoned before the fleet stopped, or a killed updater) is no update: for its 15 minutes P8 sent every update
  // to today's updater, and the fleet refused chat and Hub updates. A recycled pid reads alive: the marker still counts
  // (the safe side). Every other marker keeps today's rule (Prism #4869: today's updater can exit with the restart pending).
  // S-312: a waiting updater's record counts while that updater runs, up to the end of its wait.
  if (marker.waiting) return alive(marker.waiting.pid) && now >= marker.startedAt && now < marker.waiting.until;
  if (!marker.progress && marker.writerBound === true && !alive(marker.pid)) return false;
  // A clock jump backwards would otherwise make a marker look infinitely fresh.
  const age = now - (marker.activeSince ?? marker.startedAt);
  return age >= 0 && age < UPDATE_MARKER_MAX_AGE_MS;
}
