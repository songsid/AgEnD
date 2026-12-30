/**
 * M-5955: what a wall clock that steps back does to role checks. Roles expire by the wall clock, so while it is behind the
 * latest time a check has used, every check is refused: an earlier time could bring an expired role back. Once the clock is
 * there again, a role that had expired by then is still expired, so checks go on by themselves; no restart is needed.
 * A decision or permit handed out before the step stays refused after it (`steps`): recovery is for new work only.
 */
export interface HubRoleClockFence {
  /** Whether a check may use this time. Not before the latest one used. */
  observe(at: number): boolean;
  /** How often the clock has stepped back, as the checks saw it. */
  readonly steps: number;
}
export type HubClockBehind = (at: number, until: number) => void;
export function createHubRoleClockFence(behind?: HubClockBehind): HubRoleClockFence {
  let latest = 0, held = false, steps = 0;
  return {
    get steps() { return steps; },
    observe(at) {
      if (Number.isSafeInteger(at) && at >= latest) { latest = at; held = false; return true; }
      if (!held) { held = true; steps++; }
      if (Number.isSafeInteger(at)) behind?.(at, latest);
      return false;
    },
  };
}
/** Tells the Hub's log once for each time that has to be reached again, however many requests are refused until then. */
export function hubClockBehindLog(log: (level: "warn", message: string, meta: Record<string, unknown>) => void): HubClockBehind {
  let told: number | null = null;
  return (at, until) => {
    if (told === until) return;
    told = until;
    const clock = new Date(at).toISOString(), again = new Date(until).toISOString();
    log("warn", `The Hub host's clock moved back: it says ${clock} but was already at ${again}. Sign-ins and role checks are refused until it reaches ${again} again, then they work by themselves. If the clock was wrong before and is right now, restarting the Hub usually ends the wait sooner.`, { clock, until: again });
  };
}
