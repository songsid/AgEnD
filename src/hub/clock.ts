/**
 * How far this computer's clock is from the Hub's. The Hub stamps its own time on its join answers and on the member link's
 * upgrade (`X-AgEnD-Hub-Time`, epoch ms); an older Hub's join answers still carry the HTTP Date header (whole seconds).
 * The offset is the Hub's time minus this computer's when the answer arrived: positive when this computer is behind.
 */
import type { IncomingHttpHeaders } from "node:http";

export const HUB_TIME_HEADER = "x-agend-hub-time";
/** A difference this large is logged as a warning on any Hub contact. */
export const HUB_CLOCK_WARN_MS = 2_000;
/** A difference this large refuses a company join, with a clock message instead of an unknown result. */
export const HUB_CLOCK_LIMIT_MS = 5 * 60_000;

/** The Hub's time in an answer: its own header (exact), else the Date header (to the second), else undefined. */
export function hubTimeOf(headers: IncomingHttpHeaders): { at: number; exact: boolean } | undefined {
  const own = headers[HUB_TIME_HEADER];
  if (typeof own === "string" && /^[0-9]{1,15}$/.test(own)) return { at: Number(own), exact: true };
  const date = Date.parse(String(headers.date ?? ""));
  return Number.isFinite(date) && date > 0 ? { at: date, exact: false } : undefined;
}

/**
 * This Fleet's view of a Hub's clock: its own clock plus the offset measured on the last contact with that Hub (the member
 * link's upgrade). The Hub's leases, asker envelopes and room asker proofs are judged in it, so a Fleet clock up to
 * HUB_CLOCK_LIMIT_MS off either way still works — the windows themselves stay as strict as before, in the Hub's time. An
 * offset past the limit is not applied: this computer's own clock decides (and those windows refuse), as before.
 *
 * With a steady clock (performance.now), this computer's clock moving against it since the measurement — a time sync
 * stepping it, or a suspend (the steady clock stops while asleep) — is a discontinuity: past HUB_CLOCK_JUMP_MS the
 * measurement no longer says how far the Hub is, so this computer's own clock decides (as before any measurement) and the
 * owner is told once (`onJump`: the member link ends, and its next upgrade measures again). `check()` looks without a use.
 */
export const HUB_CLOCK_JUMP_MS = 1_000;
export class HubClock {
  private seen: number | undefined;
  private base = 0;
  private told = false;
  private jumped: (() => void) | undefined;
  constructor(private readonly local: () => number = Date.now, private readonly steady?: () => number) {}
  /** Records an offset (the Hub's time minus this computer's at the answer). */
  measured(offsetMs: number): void {
    if (!Number.isFinite(offsetMs)) return;
    this.seen = Math.round(offsetMs);
    this.base = this.steady ? this.local() - this.steady() : 0;
    this.told = false;
  }
  /** Told once per measurement when this computer's clock moved past HUB_CLOCK_JUMP_MS against the steady clock. */
  onJump(fn: () => void): void { this.jumped = fn; }
  /** How far this computer's clock moved against the steady clock since the measurement (ms); 0 without one. */
  private moved(): number { return this.steady && this.seen !== undefined ? this.local() - this.steady() - this.base : 0; }
  /** True when the measurement no longer holds (a jump since it); tells the owner the first time. */
  check(): boolean {
    if (Math.abs(this.moved()) <= HUB_CLOCK_JUMP_MS) return false;
    if (!this.told) { this.told = true; try { this.jumped?.(); } catch { /* the clock still answers */ } }
    return true;
  }
  /**
   * The offset now (ms), for display: the last measurement less how far this computer's clock moved since (exact for a
   * time sync's step); undefined before any.
   */
  get offsetMs(): number | undefined { return this.seen === undefined ? undefined : Math.round(this.seen - this.moved()); }
  /** Now, in the Hub's time: past a jump (until measured again), or an offset past the limit, this computer's own. */
  now(): number {
    if (this.check()) return this.local();
    const offset = this.offsetMs ?? 0;
    return this.local() + (Math.abs(offset) <= HUB_CLOCK_LIMIT_MS ? offset : 0);
  }
}
