/**
 * #1306: the preview listener — where an agent's HTML may run, away from the dashboard's authority.
 * Design: docs/design/1306-inline-html-preview.md (r3, approved).
 *
 * A second loopback listener (default health_port + 1) serves `GET /frame` for HTML previews. It accepts one payload
 * only from configured dashboard origins. Everything else is an empty 404. It reads no cookie, no header but Host, and logs
 * nothing about a request. The dashboard decides per /ui load whether a preview origin is reachable from the
 * browser's address (Host only — never X-Forwarded-Host), and the page re-checks that against location.origin.
 *
 * What this does NOT promise: that a preview cannot send data out (WebRTC and self-navigation are known ways
 * around the restrictions — design §4.3). It promises the account boundary only (G1): the preview cannot act as
 * the signed-in person.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { allowedHostNames, hostnameOf, LOOPBACK_HOST_NAMES, type HostGuardConfig } from "./web-host-guard.js";

/**
 * The most HTML a preview takes (UTF-8 bytes): the parent refuses more before sending (a download only), the shim refuses
 * it too. #2863: 50 MiB, the default upload limit; the page asks first ("Preview anyway?") above 8 MiB.
 */
export const PREVIEW_HTML_MAX_BYTES = 50 * 1024 * 1024;

export interface PreviewWebConfig {
  preview?: unknown;
  preview_port?: unknown;
  preview_origin?: unknown;
}

export interface PreviewSettings {
  /** `web.preview` (default true): false means no listener, and cards show Source / Download only. */
  enabled: boolean;
  /** The preview listener's port, on 127.0.0.1; null when there is no valid one (health_port 65535 and no preview_port). */
  port: number | null;
  /** `web.preview_origin`, normalised to scheme://host[:port], or null. */
  origin: string | null;
}

/** The settings a fleet runs with: `web.preview`, `web.preview_port` (default health_port + 1), `web.preview_origin`. */
export function previewSettings(web: PreviewWebConfig | null | undefined, healthPort: number): PreviewSettings {
  // An ephemeral web listener (port 0: tests, harnesses) gets an ephemeral preview listener; its real port is filled
  // in once it listens (createPreviewListener). Otherwise the fixed default, so an SSH user can forward it too.
  const port = typeof web?.preview_port === "number" && Number.isInteger(web.preview_port) ? web.preview_port
    : healthPort === 0 ? 0 : healthPort + 1 <= 65535 ? healthPort + 1 : null;
  const origin = typeof web?.preview_origin === "string" ? normalizeOrigin(web.preview_origin) : null;
  return { enabled: web?.preview !== false, port, origin };
}

/** scheme://host[:port] for an http(s) URL with nothing else in it; null otherwise. A default port is dropped. */
export function normalizeOrigin(value: string): string | null {
  let u: URL;
  try { u = new URL(value.trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return null;
  if (!u.hostname || u.hostname.includes("*")) return null;
  // The raw text must not carry a query/fragment marker either ("https://x/?" parses to an empty search).
  if (/[?#]/.test(value)) return null;
  return u.origin;
}

/**
 * Why a `web.preview_origin` cannot be used, or null when it can (design §3.1). It must be a bare http(s) origin
 * (no path, query, credentials or wildcard), and its host must not be one the dashboard answers to — that would be
 * a same-origin preview by another name.
 */
export function previewOriginProblem(value: unknown, config: HostGuardConfig | null | undefined): string | null {
  if (typeof value !== "string") return "must be an origin such as https://preview.example.net";
  const origin = normalizeOrigin(value);
  if (!origin) return "must be a bare http(s) origin — scheme, host and optional port; no path, query, fragment, credentials or wildcard";
  const host = hostnameOf(new URL(origin).host);
  if (!host || allowedHostNames(config).has(host)) return "must be a separate host name, not one the dashboard answers to (loopback names, hostname, web.allowed_hosts)";
  return null;
}

// ── Which preview origin a /ui load gets (design §3.2) ─────────────────────────────────────────────────────

export interface PreviewAvailability {
  /** The origin the server believes the browser is at (from Host and the TLS signal), or null. */
  dashboardOrigin: string | null;
  /** The preview origin for this load, or null: preview disabled for it. */
  previewOrigin: string | null;
  /** Why it is disabled, when it is. */
  reason: string | null;
  /** The same reason as a stable code the page translates (#1554); null when enabled. */
  code: PreviewOffCode | null;
  /** `listenFailed`: the port and the error ("19281: EADDRINUSE"), shown in the page's sentence. */
  detail?: string;
}

/**
 * #1554: why previews are off for a load, for the page's own words (chat.pvServer_<code>). The first seven come from
 * previewAvailability; `publicLink` and `notOffered` from the app shell, which asks it for neither the public link nor
 * a page that is not the full app; `listenFailed` (the preview port could not be opened — `detail` says which and why)
 * and `notListening` (not listening yet) from the fleet, whose listener is on. One list: the page's dictionary is
 * checked against it.
 */
export const PREVIEW_OFF_CODES = ["fleetOff", "unchecked", "noPort", "notListed", "needOrigin", "needHttps", "sameOrigin", "publicLink", "publicLinkStarting", "publicLinkPreviewFailed", "notOffered", "listenFailed", "notListening"] as const;
export type PreviewOffCode = typeof PREVIEW_OFF_CODES[number];

const DEFAULT_PORT: Record<string, string> = { "http:": "80", "https:": "443" };

/** scheme://host[:port] from a Host header the host guard already accepted; a default port is dropped. */
export function dashboardOriginFor(hostHeader: string | undefined, secure: boolean): string | null {
  if (typeof hostHeader !== "string" || hostnameOf(hostHeader) === null) return null;
  const scheme = secure ? "https:" : "http:";
  try { return new URL(`${scheme}//${hostHeader.trim().toLowerCase()}`).origin; } catch { return null; }
  // (URL drops a default port: http://x:80 → http://x, so it matches what the browser reports as location.origin.)
}

/**
 * For one /ui request: a loopback Host and no preview_origin → the same loopback name on the preview port;
 * preview_origin set → that; anything else (a tunnel, a proxy, `hostname`, `allowed_hosts`) → disabled.
 * Only Host is read; X-Forwarded-Host never is.
 */
export function previewAvailability(settings: PreviewSettings | null, hostHeader: string | undefined, secure: boolean, accepted?: readonly string[]): PreviewAvailability {
  const dashboardOrigin = dashboardOriginFor(hostHeader, secure);
  const off = (code: PreviewOffCode, reason: string): PreviewAvailability => ({ dashboardOrigin, previewOrigin: null, reason, code });
  if (!settings || !settings.enabled) return off("fleetOff", "Previews are turned off for this fleet (web.preview: false).");
  if (!dashboardOrigin) return off("unchecked", "This address cannot be checked.");
  if (settings.port === null && !settings.origin) return off("noPort", "Previews have no port: set web.preview_port (health_port is the highest port).");
  // The page must be at an origin the shim takes HTML from (and that may frame it) — exactly, or a frame would never
  // render. A name in web.allowed_hosts served on a non-default port must be listed with that port.
  if (accepted && !accepted.includes(dashboardOrigin)) return off("notListed", `Previews are not offered at ${dashboardOrigin}: list this address (with its port) in web.allowed_hosts, and set web.preview_origin.`);
  let preview: string;
  if (settings.origin) preview = settings.origin;
  else {
    const host = hostnameOf(hostHeader!)!;
    if (!LOOPBACK_HOST_NAMES.includes(host)) return off("needOrigin", "Previews need web.preview_origin when the dashboard is reached through a tunnel or proxy.");
    preview = `http://${host}:${settings.port}`;
  }
  // An https page cannot frame an http preview (mixed content).
  if (dashboardOrigin.startsWith("https:") && preview.startsWith("http:")) return off("needHttps", "Previews need an https web.preview_origin when the dashboard is reached over https.");
  if (preview === dashboardOrigin) return off("sameOrigin", "The preview origin cannot be the dashboard's own.");
  return { dashboardOrigin, previewOrigin: preview, reason: null, code: null };
}

/**
 * The exact dashboard origins a preview may be framed by, and accept HTML from (design §5.1): the loopback names on
 * the dashboard's port, plus — when a preview_origin is set — `https://<name>` for each name the dashboard answers to
 * besides loopback (`hostname`, `web.allowed_hosts`). Never 'self', never *.
 */
export function dashboardOrigins(settings: PreviewSettings, healthPort: number, config: HostGuardConfig | null | undefined): string[] {
  // As the browser writes location.origin: a default port is dropped (http://127.0.0.1:80 → http://127.0.0.1).
  const origin = (u: string): string | null => { try { return new URL(u).origin; } catch { return null; } };
  const out = LOOPBACK_HOST_NAMES.map(h => origin(`http://${h}:${healthPort}`)).filter((o): o is string => !!o);
  if (settings.origin) {
    // Each extra dashboard name as written — with its port when it has one (fleet.example.net:8443).
    const extra = [config?.hostname, ...(Array.isArray(config?.web?.allowed_hosts) ? config!.web!.allowed_hosts as unknown[] : [])];
    for (const entry of extra) {
      if (typeof entry !== "string") continue;
      const name = hostnameOf(entry);
      if (!name || LOOPBACK_HOST_NAMES.includes(name)) continue;
      const o = origin(`https://${entry.trim().toLowerCase()}`);
      if (o) out.push(o);
    }
  }
  return [...new Set(out)];
}

// ── The listener ────────────────────────────────────────────────────────────────────────────────────────────

const PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), display-capture=(), fullscreen=()";

/**
 * #2911 (7): the CDN libraries a preview may load when `web.preview_cdn` is on (design: #2911 issuecomment-6561430534,
 * amended 6561437401). Exact origins with a path prefix, never a wildcard; scripts, styles and fonts only — a library
 * still cannot fetch (connect-src stays 'none'). CSP checks the path on the first request only: a same-host redirect
 * could widen it (CSP3 §6.7.2.12), which the docs say.
 */
export const PREVIEW_CDN_SOURCES = ["https://cdnjs.cloudflare.com/ajax/libs/", "https://cdn.jsdelivr.net/npm/"] as const;

/** The /frame response's Content-Security-Policy (design §5.1): exact, no 'self', no *. `cdn`: #2911 (7). */
export function previewFrameCsp(ancestors: readonly string[], opts: { cdn?: boolean } = {}): string {
  const cdn = opts.cdn ? ` ${PREVIEW_CDN_SOURCES.join(" ")}` : "";
  return [
    "default-src 'none'", `script-src 'unsafe-inline'${cdn}`, `style-src 'unsafe-inline'${cdn}`,
    "img-src data: blob:", `font-src data:${cdn}`, "media-src data: blob:",
    "connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "child-src 'none'",
    "form-action 'none'", "base-uri 'none'", "manifest-src 'none'", "object-src 'none'",
    "webrtc 'block'",
    `frame-ancestors ${ancestors.join(" ")}`,
    "sandbox allow-scripts",
  ].join("; ");
}

/**
 * #2911 (7): the prologue's report of a script, stylesheet or font the CSP blocked (a CDN library while web.preview_cdn
 * is off): posted through the errors chip's `err` (same caps: 50 in all, 300 characters) as kind "blocked", with only the
 * URL's origin and path — never `sample`, which can hold the page's inline text, nor its query or fragment. Inline
 * violations (blockedURI "inline") and anything not http(s) are not reported. Runs inside the prologue's closure (err).
 */
export const BLOCKED_PROLOGUE = "addEventListener(\"securitypolicyviolation\",function(e){var d=String(e.effectiveDirective||e.violatedDirective||\"\");if(!/^(script-src|style-src|font-src)/.test(d))return;var u;try{u=new URL(String(e.blockedURI));}catch(x){return;}if(u.protocol!==\"https:\"&&u.protocol!==\"http:\")return;err(\"blocked\",u.origin+u.pathname,0,0);});";

/**
 * #2911: the prologue's pick mode (element annotate). Off until its parent turns it on ({v:1, type:"pick", ch, on}, from
 * window.parent only); then a hovered element is outlined, one click is taken from the page and posted — while it is on,
 * the press events too (pointer/mouse/touch down and up, dblclick, contextmenu, auxclick): each prevented and stopped
 * (stopImmediatePropagation, window capture — registered before the page's own code, so none of the page's handlers
 * runs; #2916 review; a touch is stopped but not prevented, or the tap would make no click to pick with) — posted as {v:1, type:"pick", ch, selector (≤ 300), text (≤ 200), x, y, w, h}, and the mode ends; Esc ends it with
 * {v:1, type:"pickend", ch}. Runs inside the prologue's closure (ch, p).
 */
export const PICK_PROLOGUE = "var pk=false,hov=null,old=\"\";function unhl(){if(hov){try{hov.style.outline=old;}catch(x){}hov=null;}}function mode(on){pk=on;if(!on)unhl();try{document.documentElement.style.cursor=on?\"crosshair\":\"\";}catch(x){}}function path(el){var out=[],n=el,i=0;while(n&&n.nodeType===1&&i<5){var s=String(n.tagName).toLowerCase();if(n.id)s+=\"#\"+n.id;else if(typeof n.className===\"string\"&&n.className.trim())s+=\".\"+n.className.trim().split(/\\s+/).slice(0,2).join(\".\");out.unshift(s);if(n.id)break;n=n.parentElement;i++;}return out.join(\" > \").slice(0,300);}addEventListener(\"mouseover\",function(e){if(!pk)return;var t=e.target;if(t===hov)return;unhl();if(t&&t.style){hov=t;old=t.style.outline;t.style.outline=\"2px solid #f59e0b\";}},true);function eat(e){if(String(e.type).indexOf(\"touch\")!==0)e.preventDefault();e.stopImmediatePropagation();}[\"pointerdown\",\"pointerup\",\"mousedown\",\"mouseup\",\"touchstart\",\"touchend\",\"dblclick\",\"contextmenu\",\"auxclick\"].forEach(function(k){addEventListener(k,function(e){if(pk)eat(e);},{capture:true,passive:false});});addEventListener(\"click\",function(e){if(!pk)return;eat(e);var t=e.target;mode(false);if(!t||t.nodeType!==1)return;var r=t.getBoundingClientRect();var tx=String(t.innerText||t.textContent||\"\").replace(/\\s+/g,\" \").trim().slice(0,200);function n(v){v=Math.round(v);return v>0&&v<1e6?v:0;}p.postMessage({v:1,type:\"pick\",ch:ch,selector:path(t),text:tx,x:n(r.left),y:n(r.top),w:n(r.width),h:n(r.height)},\"*\");},true);addEventListener(\"keydown\",function(e){if(pk&&e.key===\"Escape\"){eat(e);mode(false);p.postMessage({v:1,type:\"pickend\",ch:ch},\"*\");}},true);addEventListener(\"message\",function(e){if(e.source!==p)return;var d=e.data;if(!d||typeof d!==\"object\"||d.v!==1||d.type!==\"pick\"||d.ch!==ch||typeof d.on!==\"boolean\")return;mode(d.on);});";

/**
 * The shim (design §4): posts `ready` with the listener's boot id; takes ONE `render` — from its parent window, from
 * an exact listed dashboard origin (never "null"), with exactly {v, type, ch, html}, html ≤ PREVIEW_HTML_MAX_BYTES — removes the WebRTC
 * entry points from its realm (defence in depth only), and writes a heartbeat/height prologue and the HTML into its
 * own document. Every later message is ignored.
 */
export function buildShim(bootId: string, origins: readonly string[]): string {
  const script = `(function () {
  "use strict";
  var BOOT = ${JSON.stringify(bootId)}, ORIGINS = ${JSON.stringify([...origins])}, MAX = ${PREVIEW_HTML_MAX_BYTES};
  var done = false;
  function bytes(s) { try { return new TextEncoder().encode(s).length; } catch (e) { return s.length * 3; } }
  window.addEventListener("message", function (e) {
    if (done || e.source !== window.parent || ORIGINS.indexOf(e.origin) < 0) return;
    var d = e.data;
    if (!d || typeof d !== "object" || Object.getPrototypeOf(d) !== Object.prototype) return;
    if (Object.keys(d).sort().join(",") !== "ch,html,type,v" || d.v !== 1 || d.type !== "render") return;
    if (typeof d.ch !== "string" || !/^[0-9a-f]{16,64}$/.test(d.ch) || typeof d.html !== "string" || bytes(d.html) > MAX) return;
    done = true;
    ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCIceTransport", "RTCSctpTransport"].forEach(function (k) {
      try { delete window[k]; } catch (x) { /* not configurable */ }
      try { if (window[k]) Object.defineProperty(window, k, { value: undefined, configurable: false, writable: false }); } catch (x) { /* best effort */ }
    });
    var prologue = "<script>(function(){var ch=" + JSON.stringify(d.ch) + ",p=window.parent,last=-1;" +
      "function size(){var h=Math.ceil(Math.max(document.documentElement?document.documentElement.scrollHeight:0,document.body?document.body.scrollHeight:0));" +
      "if(h!==last){last=h;p.postMessage({v:1,type:\\"resize\\",ch:ch,height:h},\\"*\\");}}" +
      "setInterval(function(){p.postMessage({v:1,type:\\"heartbeat\\",ch:ch},\\"*\\");},2000);" +
      "p.postMessage({v:1,type:\\"heartbeat\\",ch:ch},\\"*\\");" +
      "try{new ResizeObserver(size).observe(document.documentElement);}catch(e){setInterval(size,500);}" +
      "addEventListener(\\"load\\",size);setTimeout(size,0);" +
      // #2911: the page's errors, for the panel's errors chip — at most 50, each one line cut at 300 characters. The
      // page can send this shape too: the parent treats it as untrusted text and only records it.
      "var n=0;function err(k,m,l,c){if(n>=50)return;n++;try{m=String(m==null?\\"\\":m);}catch(x){m=\\"(unprintable)\\";}" +
      "p.postMessage({v:1,type:\\"error\\",ch:ch,kind:k,message:m.slice(0,300),line:l>>>0,col:c>>>0},\\"*\\");}" +
      "addEventListener(\\"error\\",function(e){if(!e||(e.target&&e.target!==window))return;err(\\"error\\",e.message,e.lineno,e.colno);},true);" +
      "addEventListener(\\"unhandledrejection\\",function(e){var r=e&&e.reason;err(\\"rejection\\",r&&r.message?(r.name||\\"Error\\")+\\": \\"+r.message:r,0,0);});" +
      "try{var ce=console.error;console.error=function(){try{err(\\"console\\",Array.prototype.map.call(arguments,function(a){" +
      "try{return a&&a.message?(a.name||\\"Error\\")+\\": \\"+a.message:typeof a===\\"object\\"?JSON.stringify(a):String(a);}catch(x){return \\"?\\";}}).join(\\" \\"),0,0);}catch(x){}" +
      "return ce.apply(console,arguments);};}catch(x){}" +
      ${JSON.stringify(BLOCKED_PROLOGUE)} +
      ${JSON.stringify(PICK_PROLOGUE)} +
      "})();<\\/script>";
    document.open();
    document.write(prologue + d.html);
    document.close();
  });
  window.parent.postMessage({ v: 1, type: "ready", ch: null, boot: BOOT }, "*");
})();`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Preview</title></head><body><script>${script}</script></body></html>`;
}

/**
 * #4567: the Test Room scene shim, served at /scene. The same headers, CSP, origins and boot id as /frame (the person's
 * own scene is untrusted page code like any preview), but it takes ONE `scene` message {v, type, ch, html} from the
 * parent carrying exactly one transferred MessagePort. The page gets `window.AgendScene` ({ on(type, fn), send(type,
 * fields) }) over that port and nothing else: the dashboard (fleet-test-room.js) decides what crosses it — never message
 * text, never an API. The scene cannot draw over or read the host's dialogue layer, which lives outside this frame.
 */
export function buildSceneShim(bootId: string, origins: readonly string[]): string {
  const script = `(function () {
  "use strict";
  var BOOT = ${JSON.stringify(bootId)}, ORIGINS = ${JSON.stringify([...origins])}, MAX = ${PREVIEW_HTML_MAX_BYTES};
  var done = false;
  function bytes(s) { try { return new TextEncoder().encode(s).length; } catch (e) { return s.length * 3; } }
  window.addEventListener("message", function (e) {
    if (done || e.source !== window.parent || ORIGINS.indexOf(e.origin) < 0) return;
    var d = e.data;
    if (!d || typeof d !== "object" || Object.getPrototypeOf(d) !== Object.prototype) return;
    if (Object.keys(d).sort().join(",") !== "ch,html,type,v" || d.v !== 1 || d.type !== "scene") return;
    if (typeof d.ch !== "string" || !/^[0-9a-f]{16,64}$/.test(d.ch) || typeof d.html !== "string" || bytes(d.html) > MAX) return;
    if (!e.ports || e.ports.length !== 1) return;
    done = true;
    ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCIceTransport", "RTCSctpTransport"].forEach(function (k) {
      try { delete window[k]; } catch (x) { /* not configurable */ }
      try { if (window[k]) Object.defineProperty(window, k, { value: undefined, configurable: false, writable: false }); } catch (x) { /* best effort */ }
    });
    var port = e.ports[0];
    Object.defineProperty(window, "AgendScene", { configurable: false, writable: false, value: (function () {
      var subs = {}, n = 0;
      port.onmessage = function (ev) {
        var m = ev.data;
        if (!m || typeof m !== "object" || typeof m.type !== "string") return;
        (subs[m.type] || []).concat(subs["*"] || []).forEach(function (f) { try { f(m); } catch (x) { report(x && x.message ? x.message : String(x)); } });
      };
      function report(msg) { if (n >= 50) return; n++; try { port.postMessage({ v: 1, type: "error", message: String(msg).slice(0, 300) }); } catch (x) { /* gone */ } }
      addEventListener("error", function (ev) { if (ev && (!ev.target || ev.target === window)) report(ev.message); }, true);
      addEventListener("unhandledrejection", function (ev) { var r = ev && ev.reason; report(r && r.message ? r.message : r); });
      return Object.freeze({
        on: function (type, fn) { if (typeof fn === "function") (subs[type] = subs[type] || []).push(fn); },
        send: function (type, fields) {
          var m = { v: 1, type: String(type) };
          if (fields && typeof fields === "object") for (var k in fields) if (k !== "v" && k !== "type" && Object.prototype.hasOwnProperty.call(fields, k)) m[k] = fields[k];
          try { port.postMessage(m); } catch (x) { report("send: " + (x && x.message)); }
        },
      });
    })() });
    document.open();
    document.write(d.html);
    document.close();
  });
  window.parent.postMessage({ v: 1, type: "ready", ch: null, boot: BOOT }, "*");
})();`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Scene</title></head><body><script>${script}</script></body></html>`;
}

export interface PreviewListener {
  readonly server: Server;
  readonly bootId: string;
  readonly settings: PreviewSettings;
  /** The dashboard origins the shim accepts HTML from and may be framed by. */
  readonly origins: readonly string[];
  close(): void;
}

/**
 * The preview listener: exact GET /frame → a shim with the §5.1 headers; anything else → empty 404; a Host
 * it does not answer to → empty 403. No X-Frame-Options (it must be framable by the dashboard), no cookie or
 * header parsing beyond Host, nothing logged per request. Built once: the shim and its headers never change.
 */
/**
 * The /frame response for one set of dashboard origins (design §5.1): the shim and its exact headers. Shared by the
 * local preview listener and the public link's own preview gateway (#1723), so both serve the very same frame.
 */
export function previewFrameResponse(bootId: string, origins: readonly string[], opts: { cdn?: boolean } = {}): { body: Buffer; headers: Record<string, string> } {
  return shimResponse(buildShim(bootId, origins), origins, opts);
}

function shimResponse(html: string, origins: readonly string[], opts: { cdn?: boolean } = {}): { body: Buffer; headers: Record<string, string> } {
  const body = Buffer.from(html, "utf8");
  return {
    body,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": previewFrameCsp(origins, opts),
      "Permissions-Policy": PERMISSIONS_POLICY,
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Content-Length": String(body.length),
    },
  };
}

export function createPreviewListener(opts: {
  settings: PreviewSettings; healthPort: number; config: HostGuardConfig | null | undefined; bootId?: string;
  /**
   * #1723: dashboard origins that may frame the preview for now — the open public link's, when a web.preview_origin is
   * configured (it is used instead of a preview tunnel). Asked per request; never cached past the answer.
   */
  extraOrigins?(): readonly string[];
  /**
   * M-3814: host names the listener answers to for now — the fixed link's preview address
   * (`web.public_link.preview_hostname`) while that link is open. Asked per request: closed, it is refused again.
   */
  extraHosts?(): readonly string[];
  /** #2911 (7): `web.preview_cdn`, read per /frame response — a change applies to the next preview started. */
  cdn?(): boolean;
}): PreviewListener {
  const bootId = opts.bootId ?? randomBytes(16).toString("hex");
  const origins = dashboardOrigins(opts.settings, opts.healthPort, opts.config);
  // Public-link origins may widen /frame; the CDN setting may change it. Built once per (origins, cdn).
  let built: { key: string; body: Buffer; headers: Record<string, string> } | null = null;
  const frameFor = (): { body: Buffer; headers: Record<string, string> } => {
    const extra = (opts.extraOrigins?.() ?? []).filter(o => !origins.includes(o));
    const all = [...origins, ...extra], cdn = opts.cdn?.() === true;
    const key = `${cdn ? "cdn" : "-"} ${all.join(" ")}`;
    if (built?.key !== key) built = { key, ...previewFrameResponse(bootId, all, { cdn }) };
    return built;
  };
  const hosts = new Set<string>(LOOPBACK_HOST_NAMES);
  if (opts.settings.origin) { const h = hostnameOf(new URL(opts.settings.origin).host); if (h) hosts.add(h); }
  const empty = (res: ServerResponse, status: number) => {
    res.writeHead(status, { "Content-Length": "0", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
    res.end();
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    // Host only. The cookie a same-host port receives (cookies are not port-isolated) is never read.
    const host = typeof req.headers.host === "string" ? hostnameOf(req.headers.host) : null;
    if (!host || !(hosts.has(host) || (opts.extraHosts?.() ?? []).includes(host))) return empty(res, 403);
    if (req.method !== "GET") return empty(res, 404);
    if (req.url === "/scene") {   // #4567: the Test Room scene frame (buildSceneShim), no CDN
      const extra = (opts.extraOrigins?.() ?? []).filter(o => !origins.includes(o)), all = [...origins, ...extra];
      const scene = shimResponse(buildSceneShim(bootId, all), all);
      res.writeHead(200, scene.headers);
      res.end(scene.body);
      return;
    }
    if (req.url !== "/frame") return empty(res, 404);
    const frame = frameFor();
    res.writeHead(200, frame.headers);
    res.end(frame.body);
  });
  const settings: PreviewSettings = { ...opts.settings };
  // A listener on port 0 learns its real port when it binds: that is the one a /ui load must be offered.
  server.on("listening", () => { const a = server.address(); if (a && typeof a === "object") settings.port = a.port; });
  return { server, bootId, settings, origins, close: () => { server.close(); } };
}
