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
