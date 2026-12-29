/** Optional preview origin: the static shim and explicitly shared, sandboxed snapshots. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { previewFrameResponse } from "../web-preview.js";
import { HubStateError } from "./db.js";
import { PAGE_ENDED, PAGE_LATER, PAGE_SHARE_CSP, PAGE_SHARE_PERMISSIONS, PAGE_WRAPPER_CSP, pageWrapperForFrame } from "../page-share.js";
import { originOf } from "./device-gate/address.js";
import type { HubWebAddresses } from "./web-addresses.js";
import type { HubPreviewShares } from "./preview-shares.js";

export interface HubPreviewSettings { host: string; port: number; origin: string }
export interface HubPreviewView {
  dashboardOrigin: string; previewOrigin: string | null; bootId: string | null;
  reasonCode?: "notOffered" | "notOfferedHere"; reason?: string;
}
const record = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;

/** Local setting, outside the sealed initialization digest, but included in runtime reload admission. */
export function hubPreviewReloadKey(web: unknown): string {
  if (web === undefined) return "off";
  const value = record(web);
  if (!value) return JSON.stringify(["invalid", web]);
  return Object.prototype.hasOwnProperty.call(value, "preview_port") ? JSON.stringify(["port", value.preview_port]) : "off";
}

export function hubPreviewSettings(input: {
  web?: unknown; webOrigin: string; memberOrigin: string;
  webListen: { host: string; port: number }; memberListen: { host: string; port: number };
}): HubPreviewSettings | null {
  const bad = (detail: string): never => { throw new HubStateError("hub-unsealed", `hub.web.preview_port ${detail}`); };
  if (input.web === undefined) return null;
  const web = record(input.web);
  if (!web) return bad("requires hub.web to be an object");
  if (!Object.prototype.hasOwnProperty.call(web, "preview_port")) return null;
  const port = web.preview_port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return bad("must be an integer from 1 to 65535 (omit it to disable previews)");
  let origin: URL;
  try { origin = new URL(input.webOrigin); } catch { return bad("requires a bare HTTPS Hub web origin"); }
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/") return bad("requires a bare HTTPS Hub web origin");
  const dashboardOrigin = origin.origin;
  origin.port = String(port);
  if (origin.origin === dashboardOrigin || origin.origin === new URL(input.memberOrigin).origin
    || port === input.webListen.port || port === input.memberListen.port) return bad("must differ from the Hub web and member listeners and origins");
  return { host: input.webListen.host, port, origin: origin.origin };
}

export function hubPreviewView(webOrigin: string, settings: HubPreviewSettings | null, bootId: string): Readonly<HubPreviewView> {
  const dashboardOrigin = new URL(webOrigin).origin;
  const view: HubPreviewView = settings ? { dashboardOrigin, previewOrigin: settings.origin, bootId }
    : { dashboardOrigin, previewOrigin: null, bootId: null, reasonCode: "notOffered", reason: "HTML previews are not configured on this Hub." };
  return Object.freeze(view);
}

/** Only use Host to select already validated config. The browser also verifies location.origin. */
export function hubPreviewSelector(primary: Readonly<HubPreviewView>, addresses: HubWebAddresses) {
  const views = new Map<string, Readonly<HubPreviewView>>([[primary.dashboardOrigin, primary]]);
  for (const dashboardOrigin of addresses.internal) views.set(dashboardOrigin, { ...primary, dashboardOrigin });
  for (const { origin: dashboardOrigin, preview } of addresses.external) {
    views.set(dashboardOrigin, preview && primary.bootId
      ? { dashboardOrigin, previewOrigin: preview, bootId: primary.bootId }
      : { dashboardOrigin, previewOrigin: null, bootId: null, reasonCode: "notOfferedHere", reason: "Previews are not offered at this address." });
  }
  return (host: string | undefined) => views.get(originOf(host ?? "") ?? "") ?? hubPreviewView(primary.dashboardOrigin, null, "");
}

/** The configured preview Host serves only the shim and the two share paths. It never handles a session or cookie. */
export function createHubPreviewHandler(settings: HubPreviewSettings, webOrigin: string, bootId: string,
  current: () => boolean, webAliases: readonly string[] = [], shares?: HubPreviewShares, external: HubWebAddresses["external"] = []) {
  // M-4300: a preview opened from a page on one of the Hub's other addresses is framed there too.
  const response = previewFrameResponse(bootId, [new URL(webOrigin).origin, ...webAliases], { cdn: false });
  // Each tunnel serves just its own shim. Keep shared pages on the original listener name.
  const frames = new Map([[settings.origin, response]]);
  for (const pair of external) {
    if (pair.preview) frames.set(pair.preview, previewFrameResponse(bootId, [pair.origin], { cdn: false }));
  }
  const serve = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!current()) { res.writeHead(503, { "Cache-Control": "no-store" }).end(); return; }
    const origin = originOf(req.headers.host ?? "");
    const shim = frames.get(origin ?? "");
    if (req.method !== "GET" || !shim || (origin !== settings.origin && req.url !== "/frame")) {
      res.writeHead(404, { "Cache-Control": "no-store" }).end(); return;
    }
    if (req.url === "/frame") { res.writeHead(200, shim.headers).end(shim.body); return; }
    const raw = req.url ?? "";
    const wrapper = /^\/p\/([A-Za-z0-9_-]{43})$/.exec(raw);
    const frame = /^\/p\/f\/([A-Za-z0-9_-]{43})$/.exec(raw);
    if (!shares || (!wrapper && !frame)) { res.writeHead(404, { "Cache-Control": "no-store" }).end(); return; }
    const headers = {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff", "X-DNS-Prefetch-Control": "off", "Permissions-Policy": PAGE_SHARE_PERMISSIONS,
      "Cross-Origin-Resource-Policy": "same-origin",
    };
    if (!shares.admit()) { res.writeHead(429, { "Cache-Control": "no-store" }).end(); return; }
    const page = wrapper ? await shares.open(wrapper[1]!) : null;
    const opened = page ?? (req.headers["sec-fetch-dest"] === "iframe" ? await shares.frame(frame![1]!) : { state: "ended" as const });
    if (opened.state !== "open") {
      const status = { ended: 404, later: 503, busy: 429 }[opened.state];
      res.writeHead(status, { ...headers, "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", ...(status === 404 ? {} : { "Retry-After": "60" }) })
        .end(!wrapper ? undefined : opened.state === "ended" ? PAGE_ENDED : PAGE_LATER);
      return;
    }
    const body = "ticket" in opened ? pageWrapperForFrame(`/p/f/${opened.ticket}`, opened.title) : opened.html;
    shares.sent(opened.id, Buffer.byteLength(body, "utf8"));
    res.writeHead(200, { ...headers, "X-Frame-Options": page ? "DENY" : "SAMEORIGIN",
      "Content-Security-Policy": page ? PAGE_WRAPPER_CSP : PAGE_SHARE_CSP }).end(body);
  };
  return (req: IncomingMessage, res: ServerResponse): void => {
    // The Hub is stopping, or its database didn't answer: nothing is shown, and the link stays.
    void serve(req, res).catch(() => { if (!res.headersSent) res.writeHead(503, { "Cache-Control": "no-store" }); res.end(); });
  };
}
