/** Narrow cross-origin browser-open + cookie-free machine endpoints. Ordinary Hub session CSRF is unchanged. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { HubProtocolError, parseStrictJson, validated, hash, uuid } from "../validation.js";
import { CompanyJoinLimit, CompanyJoinOfferPending, type HubCompanyJoin } from "./service.js";
import { HUB_TIME_HEADER } from "../clock.js";
import { createLogLimiter } from "../log-lines.js";
import { auditSourceOf } from "../audit/addresses.js";
import { type HubDenied } from "../audit/denials.js";
const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" };
const status: Record<string, number> = { denied: 403, invalid: 400, stale: 409, conflict: 409, expired: 410, revoked: 403,
  "not-found": 404, backpressure: 429, incompatible: 400, unavailable: 503, uncertain: 503 };
export function companyFlowCookieName(hubId: string, requestId: string): string { return `__Host-agend_hub_join_${validated(uuid, hubId)}_${validated(uuid, requestId)}`; }
export function companyFlowCookie(req: IncomingMessage, hubId: string, requestId: string): string {
  const name = companyFlowCookieName(hubId, requestId), rows = String(req.headers.cookie ?? "").split(";").map(s => s.trim()).filter(s => s.startsWith(name + "="));
  if (rows.length !== 1) throw new HubProtocolError("denied");
  return validated(hash, rows[0]!.slice(name.length + 1));
}
export function sendCompanyJoinError(res: ServerResponse, error: unknown): { status: number; code: string } | null {
  if (res.writableEnded || res.headersSent) return null;
  const code = error instanceof CompanyJoinOfferPending ? "offer-pending" : error instanceof CompanyJoinLimit ? "limit-reached" : error instanceof HubProtocolError ? error.code : "unavailable";
  const answer = error instanceof CompanyJoinOfferPending ? 409 : error instanceof CompanyJoinLimit ? 429 : status[code] ?? 503;
  res.writeHead(answer, headers); res.end(JSON.stringify({ code }));
  return { status: answer, code };
}
/** M-4266: the Hub's log of a join request it refused — step, status, code, the error's class and the Fleet's operation id. */
export type CompanyJoinLog = (level: "info" | "warn", message: string, meta?: Record<string, unknown>) => void;
const joinLogLimiters = new WeakMap<CompanyJoinLog, ReturnType<typeof createLogLimiter>>();
/**
 * One line per refusal; the same step and code again within a minute is folded into the next line's `repeated`. #4982 r1 P2:
 * the fold key is fixed fields only — the operation id comes from an unauthenticated body, so new ids must not open new lines.
 */
export function logCompanyJoinRefusal(log: CompanyJoinLog | undefined, meta: { step: string; status: number; code: string; error?: string; operationId?: string }): void {
  if (!log) return;
  try {
    let limited = joinLogLimiters.get(log);
    if (!limited) { limited = createLogLimiter((level, message, fields) => log(level, message, fields)); joinLogLimiters.set(log, limited); }
    limited("warn", "Hub company join request refused", meta, `${meta.step}:${meta.status}:${meta.code}`);
  } catch { /* diagnostics only */ }
}
async function bytes(req: IncomingMessage, contentType: string, maximum = 24 * 1024): Promise<string> {
  if (String(req.headers["content-type"] ?? "").split(";")[0]!.toLowerCase() !== contentType || req.headers["content-encoding"] !== undefined)
    throw new HubProtocolError("invalid");
  const declared = req.headers["content-length"];
  if (typeof declared !== "string" || !/^\d{1,6}$/.test(declared) || Number(declared) > maximum || req.headers["transfer-encoding"] !== undefined)
    throw new HubProtocolError("invalid");
  const chunks: Buffer[] = []; let total = 0;
  for await (const part of req) {
    total += part.length; if (total > maximum) { req.destroy(); throw new HubProtocolError("invalid"); }
    chunks.push(Buffer.from(part));
  }
  if (total !== Number(declared)) throw new HubProtocolError("invalid");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)); } catch { throw new HubProtocolError("invalid"); }
}
/** Returns false for protected browser/admin routes; they stay inside createHubHttp's ordinary Origin/CSRF gate. */
export function handleCompanyJoin(req: IncomingMessage, res: ServerResponse, service: HubCompanyJoin, surface: "browser" | "machine" = "browser", log?: CompanyJoinLog, denied?: HubDenied): boolean {
  const path = req.url ?? "", machine = /^\/hub\/v1\/join\/(challenge|push|status|redeem|ack|cancel|tombstone)$/.exec(path);
  // M-4266: the Fleet's operation id, once the body names one (a uuid; never anything else from the body).
  let operationId: string | undefined;
  const refused = (error: unknown) => {
    const answer = sendCompanyJoinError(res, error);
    if (!answer) return;
    // A pending request the Hub keeps (an offer or a limit it waits on) is not a refusal of the request itself.
    if (answer.code === "offer-pending") return;
    if (answer.status < 500) try {
      denied?.({ channel: "join", reason: answer.status === 403 ? "denied" : answer.status === 429 ? "limited" : answer.code === "invalid" ? "invalid" : "other", ...auditSourceOf(req) });
    } catch { /* noting it never changes the answer */ }
    logCompanyJoinRefusal(log, { step: machine?.[1] ?? (path === "/hub/join/open" ? "open" : path === "/hub/v1/join/metadata" ? "metadata" : "other"),
      status: answer.status, code: answer.code, ...(error instanceof HubProtocolError || error instanceof CompanyJoinLimit ? {} : { error: error instanceof Error ? error.constructor.name : typeof error }),
      ...(operationId ? { operationId } : {}) });
  };
  if (surface === "browser" && path === "/join-info") {
    if (req.method !== "GET") { refused(new HubProtocolError("invalid")); return true; }
    // Browsers preserve the public descriptor/invitation fragment across this fixed same-origin redirect.
    res.writeHead(303, { ...headers, Location: "/ui/hub?joinInfo=1" }); res.end(); return true;
  }
  if (surface === "machine" ? !machine : path !== "/hub/join/open" && path !== "/hub/v1/join/metadata") return false;
  // The Hub's own time (epoch ms, the clock its join windows use) on every answer, so a Fleet judges them in the Hub's time.
  const send = (body: unknown) => { if (!res.writableEnded) { res.writeHead(200, { ...headers, [HUB_TIME_HEADER]: String(service.time()) }); res.end(JSON.stringify(body)); } };
  void (async () => {
    if (path === "/hub/v1/join/metadata") {
      if (req.method !== "GET") throw new HubProtocolError("invalid");
      const value = service.metadata();
      const { name: _name, ...legacy } = value;
      const shown = req.headers["x-agend-join-display"] === "1" ? value : legacy;
      // M-2901 (#3429): the signed descriptor only to a Fleet that asks (an older one's strict metadata schema never meets it).
      if (req.headers["x-agend-join-descriptor"] === "1") return send({ ...shown, descriptor: service.descriptor() });
      return send(shown);
    }
    if (req.method !== "POST") throw new HubProtocolError("invalid");
    if (path === "/hub/join/open") {
      let origins = 0;
      for (let i = 0; i < req.rawHeaders.length; i += 2) if (req.rawHeaders[i]!.toLowerCase() === "origin") origins++;
      if (origins !== 1 || typeof req.headers.origin !== "string" || !req.headers.origin || req.headers.origin === "null") throw new HubProtocolError("denied");
      const form = new URLSearchParams(await bytes(req, "application/x-www-form-urlencoded", 2048));
      const pairs = [...form];
      if (pairs.length !== 2 || form.getAll("requestId").length !== 1 || form.getAll("state").length !== 1) throw new HubProtocolError("invalid");
      const requestId = validated(uuid, form.get("requestId"));
      const cookie = service.browserOpen(requestId, validated(hash, form.get("state")), req.headers.origin);
      const id = service.metadata().hub.hubId;
      res.writeHead(303, { ...headers, Location: `/ui/hub?join=${requestId}`, "Set-Cookie": `${companyFlowCookieName(id, requestId)}=${cookie}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600` });
      res.end(); return;
    }
    // Do not turn a cookie-bearing browser request into a backchannel key holder.
    if (req.headers.cookie !== undefined || req.headers.origin !== undefined || req.headers.authorization !== undefined)
      throw new HubProtocolError("denied");
    const body = parseStrictJson(await bytes(req, "application/json"), 24 * 1024);
    try { const id = (body as { binding?: { operationId?: unknown } } | null)?.binding?.operationId; if (uuid.safeParse(id).success) operationId = id as string; } catch { /* diagnostics only */ }
    if (machine![1] === "challenge") {
      const b = validated(z.strictObject({ binding: z.unknown(), purpose: z.unknown() }), body);
      return send(service.challenge(b.binding, b.purpose));
    }
    const b = validated(z.strictObject({ binding: z.unknown(), proof: z.unknown(), payload: z.unknown() }), body);
    switch (machine![1]) {
      case "push": return send(service.push(b.binding, b.payload, b.proof));
      case "status": return send(service.status(b.binding, b.proof, b.payload));
      case "tombstone": return send(service.status(b.binding, b.proof, b.payload, "tombstone"));
      case "cancel": return send(service.cancel(b.binding, b.proof, b.payload));
      case "redeem": {
        const value = await service.redeem(b.binding, b.proof, b.payload);
        if (req.headers["x-agend-join-display"] === "1") return send(value);
        const { ownerLabel: _owner, hubName: _name, ...legacy } = value; return send(legacy);
      }
      case "ack": return send(await service.acknowledge(b.binding, b.proof, b.payload));
    }
  })().catch(refused);
  return true;
}
