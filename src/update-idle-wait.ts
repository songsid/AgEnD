/**
 * S-312 (design #4480 §3.3 step 2; update-transaction-m3770.md §2.3, #4493): `agend update` waits for an idle fleet
 * BEFORE it takes a lock or opens an attempt — nothing is held while it waits. It asks the running fleet `GET /update/idle`
 * (read-only: the barrier's idle predicate on a fresh snapshot, no fence, no state change) and, while the fleet is busy
 * or still starting, asks again after a pause that doubles from `firstPollMs` up to `maxPollMs`, for up to `maxMs` (the
 * host's `updates.maxIdleWait`). Idle → the update opens its attempt and arms the barrier once, as before (a `busy` there
 * still abandons; the race is now the gap between this answer and the arm).
 */
import { t } from "./locale.js";
import { barrierIdle, barrierRefusal, type BarrierRefusal, type BarrierSnapshot } from "./update-quiescence.js";

/** The fleet's answer. `refused` names why (pin, pause, shutdown, reconcile, another claim, starting, request-context). */
export type FleetIdleAnswer = { idle: "idle" } | { idle: "busy" } | { idle: "refused"; why: BarrierRefusal | "request-context" };

/** The fleet's side: what `barrier.arm` would find now, with no fence raised. Same predicate as `secondCheck`. */
export function fleetIdleAnswer(snap: BarrierSnapshot, requestContextOn: boolean): FleetIdleAnswer {
  if (requestContextOn) return { idle: "refused", why: "request-context" };
  const refusal = barrierRefusal(snap);
  if (refusal) return { idle: "refused", why: refusal };
  return barrierIdle(snap) ? { idle: "idle" } : { idle: "busy" };
}

/** The route's rule: the host's header token only — never a browser session, never the public link (as /update/preflight). */
export function updateIdleRequest(via: "session" | "header-token" | null, throughGateway: boolean): { ok: true } | { ok: false; status: 403; error: string } {
  if (via !== "header-token" || throughGateway) return { ok: false, status: 403, error: "the host's token is required" };
  return { ok: true };
}

/** `GET /update/idle` on the fleet's localhost port with the host's token. Anything but a well-formed 200 is no answer. */
export async function askFleetIdle(port: number, token: string, fetchImpl: typeof fetch = fetch, timeoutMs = 30_000): Promise<FleetIdleAnswer | null> {
  if (!token) return null;
  try {
    const resp = await fetchImpl(`http://127.0.0.1:${port}/update/idle`, { headers: { "X-Agend-Token": token }, signal: AbortSignal.timeout(timeoutMs) });
    if (resp.status !== 200) return null;
    const body = await resp.json() as Partial<{ idle: string; why: string }>;
    if (body?.idle === "idle" || body?.idle === "busy") return { idle: body.idle };
    if (body?.idle === "refused" && typeof body.why === "string") return { idle: "refused", why: body.why as BarrierRefusal | "request-context" };
    return null;
  } catch {
    return null;
  }
}

export const IDLE_WAIT_FIRST_POLL_MS = 1_000;
export const IDLE_WAIT_MAX_POLL_MS = 30_000;

export interface IdleWaitDeps {
  /** Asks the running fleet; null is no answer (no fleet, or one that can't say). */
  ask(): Promise<FleetIdleAnswer | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
  maxMs: number;
  firstPollMs?: number;
  maxPollMs?: number;
  /** Once, at the first busy answer: the update's record is marked waiting (update-marker markUpdateWaiting). */
  onWait?(): void;
  /** After each answer once waiting: false when a restart or another update replaced that waiting record — the wait stops. */
  stillMine?(): boolean;
}

/**
 * idle: go on. timeout: still busy when `maxMs` ran out — nothing was opened. superseded: a restart or another update
 * replaced the waiting record. `asIs`: no answer, or a refusal that isn't
 * passing (pin, pause, shutdown, ...) — the update goes on as before and the barrier gives its own reason.
 * Startup and reconciliation (including periodic topic checks) are transient. Wait for both before opening an attempt.
 */
export async function waitForIdleFleet(d: IdleWaitDeps): Promise<"idle" | "timeout" | "asIs" | "superseded"> {
  const start = d.now(), maxPoll = d.maxPollMs ?? IDLE_WAIT_MAX_POLL_MS;
  let pause = d.firstPollMs ?? IDLE_WAIT_FIRST_POLL_MS, waiting = false;
  for (;;) {
    const answer = await d.ask();
    if (waiting && d.stillMine && !d.stillMine()) return "superseded";
    if (!answer) return "asIs";
    if (answer.idle === "idle") return "idle";
    if (answer.idle === "refused" && answer.why !== "starting" && answer.why !== "reconcile") return "asIs";
    const left = d.maxMs - (d.now() - start);
    if (left <= 0) return "timeout";
    if (!waiting) { waiting = true; d.onWait?.(); d.log(`  … ${t("update.terminal.wait", waitWords(d.maxMs))}`); }
    await d.sleep(Math.min(pause, left));
    pause = Math.min(pause * 2, maxPoll);
  }
}

export function waitWords(ms: number): string {
  const h = ms / 3_600_000;
  if (h >= 1 && Number.isInteger(h)) return t(h === 1 ? "outside.duration_hour" : "outside.duration_hours", h);
  const m = Math.max(1, Math.round(ms / 60_000));
  return t(m === 1 ? "outside.duration_minute" : "outside.duration_minutes", m);
}
