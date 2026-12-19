/**
 * M-4740 (#5448): the first-run two-agent trial. A new install (only) gets one
 * offer: General may propose running the same small task on two agents, then
 * keeping one. The code gate is narrow on purpose — marker version plus a
 * once-per-fleet record. Everything situational (fleet still General-only, the
 * person said no before, explicit request) is the General skill's job: General
 * does not read files to decide.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, withWhatsNew } from "./agent-whats-new.js";
import { isGeneralInstance } from "./general-instance.js";
import type { FleetConfig } from "./types.js";

/** The one-time line passed to General on its first human message. */
export const FIRST_RUN_DUEL_LINE =
  "New install: you may offer the two-agent trial once (see the first-run-duel skill).";

/** The once-per-fleet record, in the AgEnD data dir. */
export const FIRST_RUN_DUEL_OFFERED_FILE = "first-run-duel-offered.json";

export interface FirstRunDuelOfferedRecord {
  offeredAt: string;
}

/** The setup marker's version, or null when it carries none (backfill, corrupt, missing). */
export function readSetupMarkerVersion(dataDir: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(dataDir, "setup-complete.json"), "utf-8")) as unknown;
  } catch {
    return null;
  }
  const version = (parsed as { version?: unknown } | null)?.version;
  return typeof version === "string" && version.length > 0 ? version : null;
}

/**
 * Whether a setup this new may be offered the trial. A missing version means
 * the marker predates the trial (the startup backfill writes none): no offer.
 * Otherwise the marker must be at least the running release — an upgrade never
 * re-arms an unoffered fleet.
 */
export function isFirstRunDuelEligible(markerVersion: string | null, runningVersion: string | null): boolean {
  if (!markerVersion || !runningVersion) return false;
  const order = compareVersions(markerVersion, runningVersion);
  return order !== null && order >= 0;
}

export function wasFirstRunDuelOffered(dataDir: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(dataDir, FIRST_RUN_DUEL_OFFERED_FILE), "utf-8")) as unknown;
    return typeof (parsed as FirstRunDuelOfferedRecord | null)?.offeredAt === "string";
  } catch {
    return false;
  }
}

/** Best effort: a lost record only risks repeating the offer once. */
export function recordFirstRunDuelOffered(dataDir: string, at = new Date().toISOString()): void {
  writeFirstRunDuelOfferedRecord(join(dataDir, FIRST_RUN_DUEL_OFFERED_FILE), at);
}

/** The record by exact path (the daemon only knows its offer path, not the data dir). */
export function writeFirstRunDuelOfferedRecord(filePath: string, at = new Date().toISOString()): void {
  try {
    writeFileSync(filePath,
      JSON.stringify({ offeredAt: at } satisfies FirstRunDuelOfferedRecord) + "\n", { mode: 0o600 });
  } catch {
    /* the next launch re-offers once */
  }
}

/**
 * Whether the pending offer rides this delivery: a human message only, never
 * a receipt-bearing one (a verified receipt is pasted byte for byte — its
 * proof is the wire's hash — so the line waits for the next delivery).
 */
export function firstRunDuelRides(meta: Record<string, string>): boolean {
  return !meta.from_instance && !meta.human_receipt_id && !meta.handoff_redelivery;
}

/**
 * The paste composition, shared so tests pin it: the what's-new notice first,
 * then the trial line, both after the leading marker lines, before the message.
 */
export function applyFirstRunDuel(formatted: string, whatsNewNotice: string | null, duelLine: string | null): string {
  const withDuel = duelLine ? withWhatsNew(formatted, duelLine) : formatted;
  return whatsNewNotice ? withWhatsNew(withDuel, whatsNewNotice) : withDuel;
}

export interface FirstRunDuelArmInput {
  instanceName: string;
  fleetConfig: FleetConfig | null | undefined;
  markerVersion: string | null;
  runningVersion: string | null;
  alreadyOffered: boolean;
}

/**
 * The arming decision, pure for tests. Armed only for the General, in a fleet
 * with no agents besides it, on an eligible marker, once per fleet.
 */
export function shouldArmFirstRunDuel(input: FirstRunDuelArmInput): boolean {
  if (input.alreadyOffered) return false;
  if (!isGeneralInstance(input.fleetConfig, input.instanceName)) return false;
  if (Object.keys(input.fleetConfig?.instances ?? {}).length !== 1) return false;
  return isFirstRunDuelEligible(input.markerVersion, input.runningVersion);
}
