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
import { existsSync, linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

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
}

function markerPath(dataDir: string): string {
  return join(dataDir, FILE);
}

function readMarker(dataDir: string): UpdateMarker | null {
  try {
    const parsed = JSON.parse(readFileSync(markerPath(dataDir), "utf-8")) as Partial<UpdateMarker>;
    if (typeof parsed.startedAt !== "number" || !Number.isFinite(parsed.startedAt)) return null;
    if (typeof parsed.pid !== "number" || !Number.isFinite(parsed.pid)) return null;
    return parsed as UpdateMarker;
  } catch {
    return null;
  }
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
export function beginUpdateProgress(dataDir: string, target: UpdateProgressTarget, now = Date.now()): boolean {
  return writeMarker(dataDir, {
    startedAt: now,
    pid: process.pid,
    progress: { operation: "update", stage: "preparing", target },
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
  details: { version?: string; error?: string; warning?: string; cleanupCommand?: string; cleanup?: "pending" | "done" } = {},
): boolean {
  const marker = readMarker(dataDir);
  if (!marker?.progress) return false;
  return writeMarker(dataDir, staged(marker as UpdateMarker & { progress: UpdateProgressState }, stage, details));
}

type StageDetails = { version?: string; error?: string; warning?: string; cleanupCommand?: string; cleanup?: "pending" | "done" };

/** A receipt's marker at `stage`, written by this process. */
function staged(marker: UpdateMarker & { progress: UpdateProgressState }, stage: UpdateProgressStage, details: StageDetails): UpdateMarker {
  const previousStage = marker.progress.stage;
  return {
    ...marker,
    pid: process.pid,
    progress: {
      ...marker.progress,
      stage,
      ...(details.version !== undefined ? { version: details.version } : {}),
      ...(details.error !== undefined ? { error: details.error.replace(/\s+/g, " ").trim().slice(0, 300) } : {}),
      ...(details.warning !== undefined ? { warning: details.warning.replace(/\s+/g, " ").trim().slice(0, 300) } : {}),
      ...(details.cleanupCommand !== undefined ? { cleanupCommand: details.cleanupCommand } : {}),
      ...(details.cleanup !== undefined ? { cleanup: details.cleanup } : {}),
      // M-2738 (rig): a second failure (the CLI's, then the launch watcher's) keeps the stage the update failed in.
      ...(stage === "failed" ? { failedStage: previousStage === "failed" ? marker.progress.failedStage ?? previousStage : previousStage } : {}),
    },
  };
}

/** Called by `agend update` before it touches anything. */
export function markUpdateInProgress(dataDir: string, now = Date.now(), pid = process.pid): void {
  const existing = readMarker(dataDir);
  writeMarker(dataDir, {
    startedAt: existing?.startedAt ?? now,
    pid,
    ...(existing?.progress ? { progress: existing.progress } : {}),
  });
}

/** Called when the update finishes or gives up, and by the new fleet on startup. */
export function clearUpdateMarker(dataDir: string): void {
  try { unlinkSync(markerPath(dataDir)); } catch { /* absent is the goal */ }
}

/** The marker an update wrote for itself: its identity (start and receipt) and its writer, read right after writing it. */
export interface OwnUpdateMarker { identity: UpdateMarkerIdentity; pid: number }

export function ownUpdateMarker(dataDir: string): OwnUpdateMarker | null {
  const marker = readMarker(dataDir), identity = updateMarkerIdentity(dataDir);
  return marker && identity && marker.pid === process.pid ? { identity, pid: marker.pid } : null;
}

/** Test seams: after the marker is claimed; the terminal write. */
export interface EndSeams { afterClaim?(): void; write?(path: string, data: string): void }

/**
 * S-252: an update that ends in this process ends ITS OWN marker, and only that one. A receipt's marker (chat or web)
 * gets its final stage; a marker with no receipt (a CLI `agend update`) has no stage to write, so it is removed —
 * otherwise, when no fleet restarts to clear it (an attempt abandoned before the fleet stopped), a later update's
 * readiness check (P8) takes it for one still running.
 * Prism #4869: the marker is claimed first (an atomic rename), so a successor that replaces it meanwhile is never
 * rewritten or deleted. Ours is the attempt's identity — its start and receipt (a fleet advancing the receipt writes its
 * own pid), and for a receipt-less marker also its writer (a successor's markUpdateInProgress keeps the start). Anything
 * else, or a terminal write that fails, is put back without clobbering a newer marker: a receipt is never lost.
 */
export function endUpdateProgress(dataDir: string, own: OwnUpdateMarker | null, stage: "failed" | "complete", details: StageDetails = {}, seams: EndSeams = {}): void {
  if (!own) return;
  const path = markerPath(dataDir), claim = `${path}.end-${process.pid}-${Date.now()}`;
  try { renameSync(path, claim); } catch { return; }   // gone: nothing of ours to end
  let putBack = true;
  try {
    seams.afterClaim?.();
    const marker = readMarkerAt(claim);
    const identity = marker ? identityOf(marker) : null;
    if (!marker || !sameUpdateMarker(identity, own.identity) || (!marker.progress && marker.pid !== own.pid)) return;
    if (!marker.progress) { putBack = false; return; }
    const next = `${claim}.next`;
    try {
      (seams.write ?? ((p, d) => atomicWriteFileSync(p, d, { mode: 0o600 })))(next, JSON.stringify(staged(marker as UpdateMarker & { progress: UpdateProgressState }, stage, details)));
      linkSync(next, path);                                // no clobber: a newer marker wins
      putBack = false;
    } catch { /* the receipt goes back as it was */ } finally { try { unlinkSync(next); } catch { /* absent */ } }
  } finally {
    if (putBack) { try { linkSync(claim, path); } catch { /* a newer marker is there: it supersedes this one */ } }
    try { unlinkSync(claim); } catch { /* absent */ }
  }
}

function readMarkerAt(path: string): UpdateMarker | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<UpdateMarker>;
    return typeof parsed.startedAt === "number" && Number.isFinite(parsed.startedAt) && typeof parsed.pid === "number" && Number.isFinite(parsed.pid) ? parsed as UpdateMarker : null;
  } catch { return null; }
}

function identityOf(marker: UpdateMarker): UpdateMarkerIdentity {
  return { startedAt: marker.startedAt, receipt: marker.progress ? updateReceiptOf(marker as UpdateMarker & { progress: UpdateProgressState }) : null };
}

/**
 * Is an update in flight? False for a marker older than the max age — an
 * abandoned marker must not silence real incidents forever.
 */
export function isUpdateInProgress(dataDir: string, now = Date.now()): boolean {
  if (!existsSync(markerPath(dataDir))) return false;
  const marker = readMarker(dataDir);
  if (!marker) return false;
  if (marker.progress?.stage === "failed" || marker.progress?.stage === "complete") return false;
  // A clock jump backwards would otherwise make a marker look infinitely fresh.
  const age = now - marker.startedAt;
  return age >= 0 && age < UPDATE_MARKER_MAX_AGE_MS;
}
