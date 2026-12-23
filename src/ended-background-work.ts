import type { EndedIdleWork } from "./background-work-ended.js";
import { launchRefusal, RECOVERY_PACE_MS, RECOVERY_STABLE_MS, type RecoveryCause, type RecoveryLive } from "./working-recovery.js";

/** The outbox key of this notice: one per stop, so the same stop is never told twice. */
export const ENDED_WORK_KEY = "background-ended:";
export type EndedWork = EndedIdleWork & { at: number };
export type EndedWorkVerdict = { outcome: "deferred" | "excluded"; reason: string } | { outcome: "ready" };

export function buildEndedWorkNotice(cause: RecoveryCause): string {
  return "[system:background-jobs] You were restarted while you were idle" + (cause === "update" ? " (AgEnD was being updated)" : "")
    + ", and background jobs you had started were still running. They ended with the restart. "
    + "First check what they had already done: their output, files, and anything they started elsewhere, which may still be running. "
    + "Then start again only what is still needed and still yours. If nothing is left to do, do nothing. AgEnD sends this once.";
}

/**
 * M-5443: an idle agent whose own background jobs a stop ended is told once. It was not working, so the working recovery
 * has nothing for it, and its CLI only notes the loss in the conversation: nothing wakes it.
 * `work` is the stop's own proof that jobs were running. A kill or a crash leaves none, and then nothing is said.
 */
export function decideEndedWork(work: EndedWork, live: RecoveryLive | null, bootId: string, enabled: boolean): EndedWorkVerdict {
  const excluded = (reason: string) => ({ outcome: "excluded" as const, reason }), deferred = (reason: string) => ({ outcome: "deferred" as const, reason });
  if (work.bootId === bootId) return deferred("still_stopping");
  if (!enabled) return excluded("opted_out");
  // The jobs may be a Hub question's or a guest's: the marker can't say whose, so one such request in that launch is enough.
  if (work.workOrigin !== "open") return excluded(work.workOrigin === "restricted" ? "restricted_request" : "origin_unknown");
  if (!live) return deferred("not_running");
  const launch = launchRefusal(work, live);
  if (launch) return launch;
  if (live.crashLoopFresh) return excluded("fresh_conversation");
  // Any input makes it read what its CLI noted, and the restart notice already said to continue.
  if (live.legacyCovered || live.nativeWork || live.inputSinceLaunch) return excluded("already_active");
  if (live.legacyPending) return deferred("legacy_pending");
  if ((live.settledForMs ?? 0) < RECOVERY_STABLE_MS) return deferred("awaiting_stability");
  if (live.paused || !live.idle) return deferred("not_idle");
  return { outcome: "ready" };
}

export interface EndedWorkDependencies {
  /** The agents with a running daemon, and that daemon's boot id. */
  daemons: () => Iterable<[name: string, bootId: string]>;
  read: (name: string) => EndedWork | null;
  settle: (name: string, at: number) => void;
  live: (name: string) => RecoveryLive | null;
  enabled: (name: string) => boolean;
  /** The fleet is up and calm: the working recovery's own condition. */
  stable: () => boolean;
  /** Nothing is on its way to this agent, and the working recovery has nothing open for it. */
  laneFree: (name: string) => boolean;
  now: () => number;
  /** Durable and idempotent by key. False: not taken, ask again later. */
  admit: (name: string, key: string, work: EndedWork) => boolean;
  log: (name: string, outcome: string, reason: string) => void;
}

export class EndedWorkNotices {
  /** What each daemon found when it was first seen: the file is read once per daemon, not every second. */
  private readonly found = new Map<string, { bootId: string; work: EndedWork | null }>();
  private lastAdmittedAt = Number.NEGATIVE_INFINITY;
  constructor(private readonly deps: EndedWorkDependencies) {}

  /** A person stopped this agent: what an earlier restart ended is no news to it any more. */
  drop(name: string): void {
    const entry = this.found.get(name);
    if (entry) entry.work = null;
  }

  tick(): void {
    const seen = new Set<string>();
    for (const [name, bootId] of this.deps.daemons()) {
      seen.add(name);
      let entry = this.found.get(name);
      if (entry?.bootId !== bootId) this.found.set(name, entry = { bootId, work: this.deps.read(name) });
      const work = entry.work;
      if (!work) continue;
      const verdict = decideEndedWork(work, this.deps.live(name), bootId, this.deps.enabled(name));
      if (verdict.outcome === "deferred") continue;
      if (verdict.outcome === "ready") {
        if (!this.deps.stable() || !this.deps.laneFree(name) || this.deps.now() - this.lastAdmittedAt < RECOVERY_PACE_MS) continue;
        // The notice is durable before the marker is settled: a fleet that dies in between finds the same key again.
        if (!this.deps.admit(name, `${ENDED_WORK_KEY}${name}:${work.at}`, work)) continue;
        this.lastAdmittedAt = this.deps.now();
      }
      entry.work = null;
      this.deps.settle(name, work.at);
      this.deps.log(name, verdict.outcome === "ready" ? "admitted" : "excluded", verdict.outcome === "ready" ? "told_once" : verdict.reason);
    }
    for (const name of this.found.keys()) if (!seen.has(name)) this.found.delete(name);
  }
}
