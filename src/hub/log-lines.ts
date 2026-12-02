/**
 * M-4079: the Hub's diagnostic lines for daemon.log — why a request was refused, which Fleet/person a link event is, who
 * sent a bad request — with nothing an admin must not read: never message content, tokens, passwords or file contents.
 * People appear as a short hash of their key (stable across lines, so one person's refusals can be followed), Fleets by
 * id plus their own label, request targets cut to 80 characters with control characters removed.
 */
import { createHash } from "node:crypto";
import { personKeyString } from "./identity.js";
import type { PersonKey } from "./types.js";

export type HubLog = (level: "info" | "warn", message: string, meta?: Record<string, unknown>) => void;

/** A person as a 12-hex tag of their key: the same person always gets the same tag; the key cannot be read back. */
export function personTag(person: PersonKey | null | undefined): string | undefined {
  if (!person) return undefined;
  try { return createHash("sha256").update(personKeyString(person)).digest("hex").slice(0, 12); } catch { return undefined; }
}

const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|\d+|[A-Za-z0-9_-]{25,})$/i;
/** `/hub/v1/grants/<uuid>/x` → `/hub/v1/grants/:id/x`: the route, not the record it names. */
export function routePattern(path: string): string {
  return String(path).split("/").map((s) => (ID_SEGMENT.test(s) ? ":id" : s)).join("/").slice(0, 120);
}

/**
 * The first 80 characters of a request target's path, control characters replaced, for a line about a malformed request.
 * The query is dropped: Hub queries carry search terms (q= people and group names).
 */
export function targetPreview(target: string | undefined): string {
  const t = String(target ?? ""), q = t.indexOf("?");
  return (q < 0 ? t : t.slice(0, q)).slice(0, 80).replace(/[\u0000-\u001f\u007f]/g, "?");
}

/** A short, content-free cause: the error's class and code, never its message (which may quote what was sent). */
export function causeOf(e: unknown): string {
  if (!e || typeof e !== "object") return typeof e;
  const name = (e as { constructor?: { name?: unknown } }).constructor?.name;
  const code = (e as { code?: unknown }).code;
  return [typeof name === "string" ? name : "Error", typeof code === "string" ? code : null].filter(Boolean).join(":").slice(0, 80);
}

/**
 * Repeats of one line (same message and key) within `windowMs` are folded: the first is written, the rest are counted, and
 * the next one after the window carries `repeated: n`. Keys are capped (oldest dropped). Monotonic clock.
 */
export function createLogLimiter(log: HubLog, options: { windowMs?: number; maxKeys?: number; now?: () => number } = {}) {
  const windowMs = options.windowMs ?? 60_000, maxKeys = options.maxKeys ?? 512, now = options.now ?? (() => performance.now());
  const seen = new Map<string, { at: number; suppressed: number }>();
  return (level: "info" | "warn", message: string, meta: Record<string, unknown>, key: string): void => {
    const id = message + "\u0000" + key, t = now(), prior = seen.get(id);
    if (prior && t - prior.at < windowMs) { prior.suppressed++; return; }
    seen.delete(id);
    if (seen.size >= maxKeys) seen.delete(seen.keys().next().value!);
    seen.set(id, { at: t, suppressed: 0 });
    try { log(level, message, prior?.suppressed ? { ...meta, repeated: prior.suppressed } : meta); } catch { /* diagnostics never replace the work */ }
  };
}
