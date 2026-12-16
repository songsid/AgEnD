/**
 * M-3770 slice 2.5, wiring part 1 (design update-wiring-m3770.md §1, §10.1): which update path `agend update` takes.
 * Phase 2 — the update transaction — only where every condition holds; Phase 1 (today's updater) otherwise, unchanged.
 *
 * V_tx is declared, not inferred: a release that speaks the transaction says so in its package.json,
 * `"agend": { "updateTx": <n> }`. The running version reads its own; the target's comes from `npm view <name>@<exact
 * version>` (never a dist-tag), and is read again from the INSTALLED package.json before the trial (§10.1). Absent or
 * malformed is 0.
 *
 * S-261 (the flip, leader 12-12): releases declare `updateTx` 1 and the switch is on unless `AGEND_UPDATE_TX` is "0", the
 * way back to today's updater alone.
 */
import { tForLocale, type Locale } from "./locale.js";
import type { PreflightClass } from "./update-readiness.js";

/** The `agend.updateTx` of a package.json's parsed contents (0: absent or not a positive integer). */
export function updateTxOf(pkg: unknown): number {
  const v = (pkg as { agend?: { updateTx?: unknown } } | null)?.agend?.updateTx;
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : 0;
}

/** `npm view <name>@<exact version> agend.updateTx --json`, through an injected runner (0: absent, unreadable or not a version). */
export function targetUpdateTx(run: (command: string, args: string[]) => { status: number | null; stdout: string }, npm: string, name: string, version: string): number {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) return 0;                          // an exact version only, never a tag
  const r = run(npm, ["view", `${name}@${version}`, "agend.updateTx", "--json"]);
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  try { return updateTxOf({ agend: { updateTx: JSON.parse(r.stdout) } }); } catch { return 0; }
}

/** Classify S-230's durable request-context installation state for gate (b), failing closed to "unknown" on any read error. */
export function requestContextPhaseOf(read: () => { mode: "active" | "draining" | "off" } | null): "off" | "on" | "unknown" {
  try {
    const state = read();
    if (!state || state.mode === "off") return "off";
    if (state.mode === "active" || state.mode === "draining") return "on";
    return "unknown";
  } catch {
    return "unknown";
  }
}

export interface PhaseInputs {
  /** The switch: on unless `AGEND_UPDATE_TX` is "0" (S-261). */
  switchedOn: boolean;
  preflightClass: PreflightClass;
  runningTx: number;
  targetTx: number;
  /** The fleet's service kind: null is a detached fleet. */
  service: "systemd" | "launchd" | null;
  /** A systemd SYSTEM unit (not the user's), and whether this updater runs as root. */
  systemUnit?: boolean;
  root?: boolean;
  /** S-230's request-context mode; "unknown" (unreadable) refuses like On. */
  requestContext: "off" | "on" | "unknown";
  /** `readCurrent(home).state`, with the attempt when there is one. */
  journal: "none" | "closing" | "open" | "manual" | "unknown";
  attempt?: { id: string; stage: string };
}

/** Phase 1 or 2 — or refused: an attempt is open or unresolved, and neither updater may run under it (Fable #4551 F1). */
export type PhaseChoice = { phase: 1 | 2; why: string } | { refuse: true; why: string };

/**
 * An open, closing or unresolved attempt refuses every updater path (Fable #4551 F1): Phase 2, today's updater, and the
 * same-version repair that restarts the fleet onto the installed package (Prism #5177). Null: no attempt stands in the way.
 */
export function unresolvedAttemptRefusal(i: Pick<PhaseInputs, "journal" | "attempt">): string | null {
  const at = i.attempt ? `${i.attempt.id}, ${i.attempt.stage}` : "";
  if (i.journal === "open") return `an update is already in progress${at ? ` (${at})` : ""}`;
  if (i.journal === "closing") return "the previous update is still finishing; try again shortly";
  if (i.journal === "manual" || i.journal === "unknown") {
    return `${i.journal === "manual" ? `update attempt ${at || "?"} needs manual recovery` : "the update journal can't be read"}. Run \`agend update --resolve\`.`;
  }
  return null;
}

/** The lowest V_tx this updater drives (§1). */
export const MIN_UPDATE_TX = 1;

/**
 * §1: Phase 2 iff every condition holds; the first that fails says why Phase 1 runs. The journal comes FIRST, before the
 * switch: Phase 1 never reads the journal, so running it under an open or unresolved attempt would reinstall and restart
 * under that attempt's fence and recovery route — refused, even with the switch off again (Fable #4551 F1).
 */
export function selectUpdatePhase(i: PhaseInputs, locale: Locale = "en"): PhaseChoice {
  const unresolved = unresolvedAttemptRefusal(i);
  if (unresolved) return { refuse: true, why: unresolved };
  const one = (why: string): PhaseChoice => ({ phase: 1, why });
  if (!i.switchedOn) return one("the update transaction isn't switched on yet");
  if (i.preflightClass !== "self") return one(tForLocale(locale, "update.terminal.check", i.preflightClass));
  if (i.runningTx < MIN_UPDATE_TX) return one(tForLocale(locale, "update.terminal.running"));
  if (i.targetTx < MIN_UPDATE_TX) return one(tForLocale(locale, "update.terminal.target"));
  // S-252 rig (leader 12-05): a hand-started fleet has no service to recover through — an updater that dies mid-attempt
  // would leave a fleet that refuses to start and a `--recover` that refuses it (no way back). It keeps today's updater
  // until that path exists.
  if (i.service === null) return one(tForLocale(locale, "update.terminal.manual"));
  if (i.service === "launchd") return one(tForLocale(locale, "update.terminal.mac"));
  // Fable part 5 (c): selection, not the readiness check — the P-checks weren't written for this route.
  if (i.service === "systemd" && i.systemUnit && !i.root) return one(tForLocale(locale, "update.terminal.root"));
  if (i.requestContext !== "off") return one(i.requestContext === "on"
    ? tForLocale(locale, "update.terminal.on")
    : tForLocale(locale, "update.terminal.unknown"));
  return { phase: 2, why: "both versions speak the update transaction" };
}
