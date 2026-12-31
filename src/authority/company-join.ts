/** Cookie-only local Fleet authority. Header tokens, AD identity and copied operation handles cannot mint this. */
import type { IncomingMessage } from "node:http";
import type { WebSessionStore } from "../web-session.js";
import { tokenEpoch } from "../web-session.js";
import { authorizeSession, isSecureRequest } from "../web-auth.js";
import { hostSessionHere } from "./web-authority.js";
import { gatewayRequestContext } from "../web-request-context.js";
import { isHostAllowed, allowedHostNames, type HostGuardConfig } from "../web-host-guard.js";
import type { JoinLocalSession } from "../hub/join/local-journal.js";
/** Canonical browser origin shared with the lazy Hub protocol, without importing a Hub runtime on an off Fleet. */
export function canonicalCompanyFleetOrigin(input: string): string {
  const u = new URL(input), loopback = ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname);
  if (u.origin !== input || u.username || u.password || u.pathname !== "/" || u.search || u.hash || u.hostname.endsWith(".")
    || !(u.protocol === "https:" || u.protocol === "http:" && loopback)) throw Error("Invalid Fleet browser origin");
  return u.origin;
}
export function companyJoinSession(req: IncomingMessage, input: { token: string | null; sessions: WebSessionStore | null;
  config: HostGuardConfig | null; epoch: number; current(record: object): boolean;
  /** #6243: this request is a verified admin's over the fixed public link (FleetManager.verifiedLinkAdmin), asked each time. */
  verifiedLink?(): boolean }): (JoinLocalSession & { fleetOrigin: string }) | null {
  const link = gatewayRequestContext(req);
  if (!input.token || !input.sessions) return null;
  if (link ? req.headers["x-agend-token"] !== undefined || req.headers.authorization !== undefined || input.verifiedLink?.() !== true
    : !isHostAllowed(req.headers.host, allowedHostNames(input.config))) return null;
  const auth = authorizeSession(req, input.token, input.sessions, { touch: false });
  if (auth.kind !== "ok" || auth.session.tier !== "admin" || auth.session.surface !== (link ? "gateway" : "local")) return null;
  const record = auth.session;
  let fleetOrigin: string;
  try {
    // This Host already passed the configured listener allowlist and same-origin cookie/CSRF gate. Never use a forwarded Host or return_to.
    // #6243: over the fixed public link the sign-in comes back to the address the link itself was opened with, never to a request's Host.
    fleetOrigin = canonicalCompanyFleetOrigin(link ? link.expectedOrigin : `${isSecureRequest(req) ? "https" : "http"}://${req.headers.host}`);
    if (link && !fleetOrigin.startsWith("https://")) return null;
    if (req.method === "POST" && req.headers.origin !== fleetOrigin) return null;
  } catch { return null; }
  // Over the link, a link that closed or a browser that is no longer verified ends the attempt too.
  const current = () => input.sessions!.isCurrent(record, tokenEpoch(input.token!)) && input.current(record)
    && (!link || link.isCurrent() && input.verifiedLink?.() === true);
  if (!current()) return null;
  return Object.freeze({ ownerKey: record, sessionId: record.idHash, authorityEpoch: input.epoch,
    hostHere: hostSessionHere(record, req), fleetOrigin, ...(link ? { overLink: true as const } : {}), current });
}
