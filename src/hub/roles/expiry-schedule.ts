import type { createHubRoleExpirySettlement, RoleExpiryResult } from "./expiry.js";

const RECHECK_MS = 30_000;
const RECOVERY_MS = 5 * 60_000;
const RETRY_MS = 1_000;
const HOLD_LOG_INTERVAL_MS = 60_000;

/** Owns one timer and one settlement. Authorization remains in the settlement/role readers. */
export function scheduleHubRoleExpiry(options: {
  expiry: Pick<ReturnType<typeof createHubRoleExpirySettlement>, "nextExpiry" | "settle" | "close"> & { scheduleUnchanged?(): boolean };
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
  // Local role commits call replan immediately. The safety wake catches a changed
  // policy from another writer and wall-clock jumps without parsing an idle policy.
  const arm = (deadline: number | null, recovery: number, previous: number) => {
    const wait = Math.min(RECHECK_MS, recovery - performance.now(), deadline === null ? Infinity : deadline - previous);
    timer = setTimeout(() => {
      timer = null;
      if (closed || flight || !options.current()) return;
      try {
        const now = options.now();
        if (now >= previous && (deadline === null || now < deadline) && performance.now() < recovery
          && options.expiry.scheduleUnchanged?.()) {
          arm(deadline, recovery, now);
          return;
        }
      } catch { /* Full settlement owns error handling and retry. */ }
      run();
    }, Math.max(0, wait));
    timer.unref();
  };
  const plan = (result?: RoleExpiryResult) => {
    clear();
    if (closed || flight || !options.current()) return;
    if (result?.ok === false) {
      noteHold(result.code);
    } else if (result?.ok || lastHoldLog === null) {
      try {
        const at = options.expiry.nextExpiry();
        arm(at, performance.now() + RECOVERY_MS, options.now());
        if (lastHoldLog !== null) {
          lastHoldLog = null;
          options.recovered();
        }
        return;
      } catch { noteHold("unavailable"); }
    }
    timer = setTimeout(run, RETRY_MS);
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
