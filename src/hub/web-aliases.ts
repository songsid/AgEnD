/**
 * M-4300: other browser addresses a Hub accepts besides its own (`hub.webAliases`) — for example a Cloudflare or
 * reverse-proxy hostname that reaches the same Hub. They are accepted for the Hub's pages and sign-in (the same-origin
 * check of every mutation); everything the Hub names — links, the MCP issuer, the Fleets' statement — stays on the Hub
 * address (`hub.webOrigin`). Design: docs/design/hub-web-aliases.md.
 */
import type Database from "better-sqlite3";
import { originProblems } from "./init/initializer.js";
import type { HubMigration } from "./db.js";

export const HUB_WEB_ALIASES_MAX = 4;   // the Hub address plus four: five in all (leader 12/10)

export type HubWebAliasProblem = "not-a-list" | "too-many" | "invalid" | "trailing-dot" | "duplicate" | "hub-address" | "member-address" | "preview-address"
  | "preview-host" | "other-list" | "no-email" | "stopped" | "choice";   // M-5838

export class HubWebAliasError extends Error {
  constructor(readonly problem: HubWebAliasProblem, readonly alias?: string) { super(`hub.webAliases: ${problem}${alias ? ` (${alias})` : ""}`); }
}

/** The HTML-preview origin a Hub at `webOrigin` serves (its host on `hub.web.preview_port`), or null when previews are off. */
export function hubPreviewOriginOf(webOrigin: unknown, web: unknown): string | null {
  const port = web && typeof web === "object" && !Array.isArray(web) ? (web as Record<string, unknown>).preview_port : undefined;
  if (typeof webOrigin !== "string" || typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  try { const u = new URL(webOrigin); u.port = String(port); return u.origin; } catch { return null; }
}

/**
 * The aliases as the Hub keeps them: each a bare HTTPS origin written as `URL.origin`, none the Hub address, the
 * member address or the preview origin, no repeats, at most HUB_WEB_ALIASES_MAX. Absent is an empty list. Throws
 * HubWebAliasError.
 */
export function parseHubWebAliases(input: unknown, webOrigin: string, memberOrigin: string, previewOrigin: string | null = null): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new HubWebAliasError("not-a-list");
  if (input.length > HUB_WEB_ALIASES_MAX) throw new HubWebAliasError("too-many");
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string" || originProblems("alias", raw).length) throw new HubWebAliasError("invalid", typeof raw === "string" ? raw.slice(0, 200) : undefined);
    const url = new URL(raw);
    if (url.hostname.endsWith(".")) throw new HubWebAliasError("trailing-dot", raw);
    const origin = url.origin;
    if (origin === webOrigin) throw new HubWebAliasError("hub-address", origin);
    if (origin === memberOrigin) throw new HubWebAliasError("member-address", origin);
    if (origin === previewOrigin) throw new HubWebAliasError("preview-address", origin);
    if (out.includes(origin)) throw new HubWebAliasError("duplicate", origin);
    out.push(origin);
  }
  return out;
}

/**
 * M-4300 (Fable): a session signed in at one of the other addresses remembers it, so removing that address ends the
 * session (reads never carry an Origin to check). A session signed in at the Hub address has no row. A rotated
 * administrator session keeps its predecessor's address.
 */
export const HUB_SESSION_ORIGIN_MIGRATION: HubMigration = Object.freeze({ component: "m4300-session-origin", version: 1, up(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS hub_session_origins(session_id TEXT PRIMARY KEY REFERENCES hub_sessions(id) ON DELETE CASCADE,
    origin TEXT NOT NULL CHECK(length(origin) BETWEEN 9 AND 300))`);
} });

/** Whether a browser's Origin is one this Hub accepts: its own address or one of its aliases (exact match). */
export function hubAcceptsOrigin(origin: unknown, config: { readonly webOrigin: string; readonly webAliases?: readonly string[]; readonly webInternal?: readonly string[] }): boolean {
  return typeof origin === "string" && (origin === config.webOrigin || (config.webAliases?.includes(origin) ?? false) || (config.webInternal?.includes(origin) ?? false));
}
