import type { createHubRoleExpirySettlement, RoleExpiryResult } from "./expiry.js";

const RECHECK_MS = 30_000;
const RETRY_MS = 1_000;
const HOLD_LOG_INTERVAL_MS = 60_000;

/** Owns one timer and one settlement. Authorization remains in the settlement/role readers. */
export function scheduleHubRoleExpiry(options: {
  expiry: Pick<ReturnType<typeof createHubRoleExpirySettlement>, "nextExpiry" | "settle" | "close">;
  current(): boolean;
  now(): number;
  held(code: string): void;
  recovered(): void;
}) {
  let closed = false, timer: ReturnType<typeof setTimeout> | null = null;
  let flight: Promise<void> | null = null;
  let lastHoldLog: number | null = null;
  const noteHold = (code: string) => {
    const at = performance.now();
    if (lastHoldLog === null || at - lastHoldLog >= HOLD_LOG_INTERVAL_MS) {
      lastHoldLog = at;
      options.held(code);
    }
  };
  const clear = () => { if (timer) clearTimeout(timer); timer = null; };
  const plan = (result?: RoleExpiryResult) => {
    clear();
    if (closed || flight || !options.current()) return;
    let delay = RETRY_MS;
    if (result?.ok === false) {
      noteHold(result.code);
    } else {
      try {
        const at = options.expiry.nextExpiry();
        delay = at === null ? RECHECK_MS : Math.min(RECHECK_MS, Math.max(0, at - options.now()));
        // A successful deadline read alone does not clear a failed settlement.
        if (result?.ok && lastHoldLog !== null) {
          lastHoldLog = null;
          options.recovered();
        }
      } catch { noteHold("unavailable"); }
    }
    timer = setTimeout(run, delay);
    timer.unref();
  };
  const run = () => {
    clear();
    if (closed || flight || !options.current()) return;
    const finish = (result: RoleExpiryResult) => { flight = null; plan(result); };
    flight = Promise.resolve().then(() => options.expiry.settle()).then(finish, () => finish({ ok: false, code: "unavailable" }));
  };
  run(); // Startup also settles overdue terms; no directory read when none are due.
  return {
    replan() { plan(); },
    async close() { closed = true; clear(); options.expiry.close(); await flight; },
  };
}
