import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureInstanceDir } from "./private-dir.js";
import type { WorkOrigin } from "./working-state-journal.js";

/**
 * #1716: written by the daemon when its stop (or pause) flow meets the CLI's
 * "background work is still active" quit menu, cancels it with Escape, and
 * stops the process — the background work was ended, and that must not stay
 * silent. Readers scope by the operation that just stopped the instance
 * (`sinceAt`): a marker older than the current stop never reports, so markers
 * are never deleted and can never go stale — each stop overwrites the file.
 */
export const BACKGROUND_WORK_ENDED_FILE = "background-work-ended.json";

export interface BackgroundWorkEndedMarker {
  /** Same-machine wall clock, for scoping and forensics. */
  at: number;
  /** The stop-flow reason ("stop", "pause (idle)", ...). */
  reason: string;
}

/**
 * M-5443: whose work a stop ended, when the agent was idle: ids and enums only. It stays in the marker until the agent
 * was told, or no longer needs telling. Not there for an agent that was working: the working recovery has that one.
 */
export interface EndedIdleWork {
  /** The daemon that stopped the agent: never the one that may tell it. */
  bootId: string;
  configuration: string;
  sessionId: string | null;
  workOrigin: WorkOrigin | "unknown";
}

export function writeBackgroundWorkEndedMarker(instanceDir: string, reason: string, at = Date.now(), idle?: EndedIdleWork | null): void {
  ensureInstanceDir(instanceDir);
  const marker = { at, reason, ...(idle ? { idle } : {}) };
  writeFileSync(join(instanceDir, BACKGROUND_WORK_ENDED_FILE), JSON.stringify(marker), { encoding: "utf8", mode: 0o600 });
}

/** The marker from a stop that began at `sinceAt`; null when absent, unreadable, or older. */
export function readBackgroundWorkEndedMarker(instanceDir: string, sinceAt: number): BackgroundWorkEndedMarker | null {
  try {
    const raw = JSON.parse(readFileSync(join(instanceDir, BACKGROUND_WORK_ENDED_FILE), "utf8")) as {
      at?: unknown;
      reason?: unknown;
    };
    if (typeof raw.at !== "number" || !Number.isFinite(raw.at) || raw.at < sinceAt) return null;
    return { at: raw.at, reason: typeof raw.reason === "string" ? raw.reason : "stop" };
  } catch {
    return null;
  }
}

/** M-5443: the ended work an idle agent has not been told about; null when there is none, or the marker can't be read. */
export function readEndedIdleWork(instanceDir: string): (EndedIdleWork & { at: number }) | null {
  try {
    const raw = JSON.parse(readFileSync(join(instanceDir, BACKGROUND_WORK_ENDED_FILE), "utf8")) as { at?: unknown; idle?: Partial<EndedIdleWork> };
    const idle = raw.idle;
    if (typeof raw.at !== "number" || !Number.isFinite(raw.at) || !idle || typeof idle !== "object"
      || typeof idle.bootId !== "string" || typeof idle.configuration !== "string") return null;
    return { at: raw.at, bootId: idle.bootId, configuration: idle.configuration,
      sessionId: typeof idle.sessionId === "string" ? idle.sessionId : null,
      // Anything but a plain "open" is never told: a value AgEnD doesn't know counts as unknown.
      workOrigin: idle.workOrigin === "open" || idle.workOrigin === "restricted" ? idle.workOrigin : "unknown" };
  } catch {
    return null;
  }
}

/** M-5443: that work is dealt with. The rest of the marker stays for the readers above; a newer stop's marker is left alone. */
export function settleEndedIdleWork(instanceDir: string, at?: number): void {
  const pending = readEndedIdleWork(instanceDir);
  if (!pending || at !== undefined && pending.at !== at) return;
  const marker = readBackgroundWorkEndedMarker(instanceDir, pending.at);
  if (marker) writeBackgroundWorkEndedMarker(instanceDir, marker.reason, marker.at);
}
