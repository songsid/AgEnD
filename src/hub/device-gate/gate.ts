/**
 * M-5838 (#6110): the device gate. The web listener asks it first, for every request and every WebSocket upgrade, so
 * nothing behind it needs a check of its own. At an external address with its switch on, a browser without a device pass
 * gets only these pages: account name, one-time code from the organization email, then the ordinary sign-in.
 * Design: docs/design/hub-device-gate.md.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { readBoundedWebBody } from "../../web-body.js";
import type { HubCore } from "../http/core.js";
import type { HubEmail } from "../email/service.js";
import { line } from "../email/notice.js";
import { hubAddressOf, requestNetwork, safeReturnPath, type HubAddressDecision, type HubAddressRules } from "./address.js";
import { DEVICE_CODE, DeviceCodes } from "./codes.js";
import { browserName, hubClearDeviceCookie, hubClearTicketCookie, hubDeviceCookie, hubDeviceCookieName, hubDevices, hubDeviceTicketCookieName, hubTicketCookie, readNamedCookie, type HubDevice } from "./devices.js";
import { EXTERNAL_CODE_CAP_DEFAULT, HubExternalUsage, type ExternalUsageReport } from "./external-usage.js";
import { askPage, codeMail, codePage, gateLang, newBrowserMail, refusedPage, type GateLang, type GateNote } from "./page.js";
import { personKeyString } from "../identity.js";
import { auditSourceOf } from "../audit/addresses.js";
import { type DenialReason } from "../audit/denials.js";
import type { PersonKey } from "../types.js";

const LOOKUPS = 2, WAITING = 50, FAILURES = 50, BODY_MAX = 8 * 1024;
const REFUSED = { names: "it names no address, or more than one", unlisted: "its address is in neither list under Settings, Hub, Hub address",
  cloudflare: "it came through Cloudflare but names an internal address; the tunnel must not change the Host header" };
export type DeviceCodeFailure = "no-address" | "limit" | "directory" | "email";
export interface DeviceGateFailure { readonly at: number; readonly login: string; readonly origin: string; readonly reason: DeviceCodeFailure }

/** Referrer-Policy is same-origin, not no-referrer: with no-referrer a browser posts these forms with `Origin: null`. */
const PAGE = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" };

export class HubDeviceGate {
  private readonly codes: DeviceCodes;
  private readonly rules: HubAddressRules;
  private readonly usage: HubExternalUsage;
  private readonly waiting: (() => Promise<void>)[] = [];
  private running = 0;
  private readonly failed: DeviceGateFailure[] = [];
  private unknown = 0;
  private readonly publicSeen = new Set<string>();
  private readonly refusals = new Map<string, { at: number; more: number }>();
  constructor(private readonly core: HubCore, private readonly email: HubEmail | undefined) {
    const c = core.deps.config;
    this.rules = { webOrigin: c.webOrigin, internal: c.webInternal ?? [], external: c.webAliases ?? [], gated: c.deviceGates ?? [] };
    this.codes = new DeviceCodes(() => core.now());
    this.usage = new HubExternalUsage(
      core.deps.externalUsageFile ?? null,
      this.rules.external,
      this.rules.gated,
      () => this.email?.externalCodeCap() ?? EXTERNAL_CODE_CAP_DEFAULT,
      () => core.now(),
      core.deps.externalAddressSpike,
    );
  }

  /** M-5856: bounded 24h external-address usage snapshot (for admin UI and get_fleet_status on the Hub host). */
  externalUsageReport(): ExternalUsageReport { return this.usage.snapshot(); }
  /** M-5856: record a completed directory sign-in at an external address (gated or ungated). */
  recordSignIn(origin: string | null | undefined, req: IncomingMessage): void {
    if (!origin || !this.rules.external.includes(origin)) return;
    const { coarse } = requestNetwork(req.socket?.remoteAddress, req.headers["cf-connecting-ip"]);
    this.usage.record(origin, "signIns", coarse);
  }
  /** M-5856: flush any pending external-usage telemetry cleanly on shutdown. */
  close(): void { this.usage.close(); }

  private where(req: IncomingMessage): HubAddressDecision {
    return hubAddressOf({ url: req.url, rawHeaders: req.rawHeaders, remoteAddress: req.socket?.remoteAddress }, this.rules);
  }
  private device(req: IncomingMessage, origin: string): HubDevice | null {
    return this.core.atomic(db => hubDevices.find(db, readNamedCookie(req.headers.cookie, hubDeviceCookieName(this.core.deps.config.hubId)), origin, this.core.deps.directory.realm, this.core.now()));
  }
  /** Whether a switch may be turned on: without email nobody could get a code. */
  emailReady(): boolean { return this.core.live() && this.email?.canSendCodes() === true; }
  /** What an administrator can see: codes that couldn't be sent, and how many names matched no account (never which). */
  get failures(): { readonly recent: readonly DeviceGateFailure[]; readonly unknownNames: number; readonly limitsFullAt: number | null } { return { recent: [...this.failed], unknownNames: this.unknown, limitsFullAt: this.codes.fullAt }; }
  /** The pass this browser holds at the gated address it is on, for the sign-in page's line. */
  current(req: IncomingMessage): HubDevice | null {
    const at = this.where(req);
    return at.kind === "gate" ? this.device(req, at.origin) : null;
  }

  /** The gated address this request came to, by the gate's own reading of its names; null anywhere else. A sign-in there is bound to
   *  this, never to the Origin header alone: anything but a browser writes that header itself (Fable). */
  gatedAddress(req: IncomingMessage): string | null { const at = this.where(req); return at.kind === "gate" ? at.origin : null; }
  /** At a gated address, a request that says it was made by a page of another address. Browsers never do this for the Hub's own pages. */
  private foreign(req: IncomingMessage, origin: string) { return req.headers.origin !== undefined && req.headers.origin !== origin; }

  /** A WebSocket upgrade: only an address without a gate, or a browser with a pass. */
  admits(req: IncomingMessage): boolean {
    const at = this.where(req);
    this.note(at);
    if (at.kind === "refused") this.denied(req, "address", at.reason);
    else if (at.kind === "gate" && this.foreign(req, at.origin)) this.denied(req, "address", "cross-site");
    return at.kind === "open" || at.kind === "gate" && !this.foreign(req, at.origin) && this.device(req, at.origin) !== null;
  }

  /** True: answered here. False: the request goes on to the Hub. */
  handle(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
    const at = this.where(req);
    this.note(at);
    if (at.kind === "open") return false;
    const lang = gateLang(req.headers["accept-language"]), visit = this.isVisit(req, url);
    if (at.kind === "refused") {
      this.logRefused(at.reason); this.denied(req, "address", at.reason);
      if (visit) this.page(res, 403, refusedPage(lang)); else this.json(res, 403, "address");
      return true;
    }
    if (this.foreign(req, at.origin)) { this.denied(req, "address", "cross-site"); this.json(res, 403, "cross-site"); return true; }
    const device = this.device(req, at.origin), post = req.method === "POST" && /^\/hub\/device(?:\/(?:code|again|forget))?$/.test(url.pathname);
    if (!post) {
      if (device) return false;
      if (!visit) { this.json(res, 401, "device-required"); return true; }
      const to = safeReturnPath(url.pathname + url.search), ticket = this.ticket(req);
      if (!this.email?.canSendCodes()) this.page(res, 401, askPage(lang, to, "no-email"));
      else this.page(res, 401, this.codes.waits(ticket, at.origin) ? codePage(lang, to) : askPage(lang, to));
      return true;
    }
    void this.post(req, res, url.pathname, at.origin, device, lang).catch(() => { if (!res.headersSent) this.json(res, 400, "invalid"); else res.destroy(); });
    return true;
  }

  /** One line a minute for each reason, with how many: anyone on the internet can cause these. */
  private logRefused(reason: keyof typeof REFUSED) {
    const now = this.core.now(), last = this.refusals.get(reason) ?? { at: -Infinity, more: 0 };
    if (now - last.at < 60_000) { last.more++; return; }
    this.refusals.set(reason, { at: now, more: 0 });
    this.core.deps.log?.("warn", `Hub web request refused: ${REFUSED[reason]}`, { reason, ...(last.more ? { alsoRefusedBefore: last.more } : {}) });
  }
  private note(at: HubAddressDecision) {
    if (at.kind !== "open" || !at.publicAt || this.publicSeen.has(at.publicAt)) return;
    this.publicSeen.add(at.publicAt);   // at most the listed addresses and the Hub's own, so it can't grow
    try { this.core.deps.internalAddressFromOutside?.(at.publicAt); } catch { /* a notice never changes the answer */ }
  }
  /** M-5864: for the audit's summaries. Never the typed name; an account only when the directory chose it. */
  private denied<C extends "address" | "device-code">(req: IncomingMessage, channel: C, reason: DenialReason<C>, person?: PersonKey) {
    try { this.core.deps.denied?.({ channel, reason, ...auditSourceOf(req), ...(person ? { person } : {}) }); } catch { /* noting it never changes the answer */ }
  }
  private isVisit(req: IncomingMessage, url: URL) {
    return (req.method === "GET" || req.method === "HEAD") && !/^\/(?:hub\/v1|assets|ui\/js|mcp)(?:\/|$)/.test(url.pathname) && String(req.headers.accept ?? "").includes("text/html");
  }
  private ticket(req: IncomingMessage) { return readNamedCookie(req.headers.cookie, hubDeviceTicketCookieName(this.core.deps.config.hubId)); }

  private async post(req: IncomingMessage, res: ServerResponse, path: string, origin: string, device: HubDevice | null, lang: GateLang): Promise<void> {
    const site = req.headers["sec-fetch-site"], hubId = this.core.deps.config.hubId;
    if (req.headers.origin !== origin || site !== undefined && site !== "same-origin") { this.denied(req, "address", "cross-site"); return this.json(res, 403, "cross-site"); }
    if (path === "/hub/device/forget") {
      req.resume();
      if (device) this.end(device);
      return this.go(res, "/", [hubClearDeviceCookie(hubId)]);
    }
    if (String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase() !== "application/x-www-form-urlencoded") return this.json(res, 400, "invalid");
    const form = new URLSearchParams((await readBoundedWebBody(req, BODY_MAX)).toString("utf8")), to = safeReturnPath(form.get("to"));
    if (!this.core.live()) return this.json(res, 503, "unavailable");
    if (device) return this.go(res, to);   // registered in another tab meanwhile
    if (path === "/hub/device/again") return this.go(res, to, [hubClearTicketCookie(hubId)]);
    if (!this.email?.canSendCodes()) return this.page(res, 401, askPage(lang, to, "no-email"));
    if (path === "/hub/device/code") return this.finish(req, res, form.get("code"), origin, to, lang);

    const login = (form.get("login") ?? "").trim();
    if (!login || login.length > 256) return this.page(res, 401, askPage(lang, to));
    // Decided from what was typed and where it came from. The directory is asked only after the answer has gone out.
    const { limitKey, coarse } = requestNetwork(req.socket?.remoteAddress, req.headers["cf-connecting-ip"]);
    if (!this.usage.canSendExternalCode()) {
      this.denied(req, "device-code", "limited");
      this.usage.record(origin, "rateLimited", coarse);
      return this.page(res, 429, askPage(lang, to, "later"));
    }
    const prevFull = this.codes.fullAt;
    if (this.waiting.length >= WAITING) this.codes.noteFull();
    const asked = this.waiting.length >= WAITING ? { ok: false as const } : this.codes.request({ origin, login, network: limitKey, previous: this.ticket(req) });
    if (this.codes.fullAt !== null && this.codes.fullAt !== prevFull) this.usage.noteLimitsFull(origin);
    if (!asked.ok) {
      this.denied(req, "device-code", "limited");
      this.usage.record(origin, "rateLimited", coarse);
      return this.page(res, 429, askPage(lang, to, "later"));
    }
    this.go(res, to, [hubTicketCookie(hubId, asked.ticket, DEVICE_CODE.lifeMs)]);
    this.waiting.push(() => this.deliver(req, login, origin, asked.ticket, asked.code, lang, coarse));
    setImmediate(() => this.pump());
  }

  private pump() {
    while (this.running < LOOKUPS && this.waiting.length) {
      const work = this.waiting.shift()!;
      this.running++;
      void work().catch(() => undefined).finally(() => { this.running--; this.pump(); });
    }
  }
  private fail(login: string, origin: string, reason: DeviceCodeFailure) {
    this.failed.unshift({ at: this.core.now(), login: login.slice(0, 256), origin, reason });
    this.failed.length = Math.min(this.failed.length, FAILURES);
  }
  private async deliver(req: IncomingMessage, typed: string, origin: string, ticket: string, code: string, lang: GateLang, coarse: string): Promise<void> {
    if (!this.core.live()) return;
    const directory = this.core.deps.directory, lookup = directory.lookupForSignInName ?? directory.lookupForGrant;
    let found;
    try { found = lookup ? await this.core.directoryLogin(typed, () => lookup.call(directory, typed)) : { ok: false as const, reason: "unavailable" as const }; }
    catch { found = { ok: false as const, reason: "unavailable" as const }; }
    if (!this.core.live()) return;
    if (!found.ok) {
      // A typed name that is nobody's account is counted, never kept: people type passwords into the wrong box.
      if (found.reason === "unavailable") { this.fail("", origin, "directory"); this.usage.record(origin, "codesFailed", coarse); }
      else { this.unknown++; this.denied(req, "device-code", "unknown-name"); this.usage.record(origin, "unknownNames", coarse); }
      return;
    }
    const { person } = found, to = person.email?.trim();
    if (person.key.realm !== directory.realm) return;
    if (!to) { this.denied(req, "device-code", "no-address", person.key); this.fail(person.login, origin, "no-address"); this.usage.record(origin, "codesFailed", coarse); return; }
    if (!this.usage.reserveExternalCode()) { this.denied(req, "device-code", "limited", person.key); this.fail(person.login, origin, "limit"); this.usage.record(origin, "rateLimited", coarse); return; }
    let sent = false;
    try {
      const mine = this.codes.belongsTo(ticket, person.key, person.login, to);
      if (!mine.ok) { this.denied(req, "device-code", "limited", person.key); this.fail(person.login, origin, "limit"); this.usage.record(origin, "rateLimited", coarse); return; }
      if (mine.last) this.fail(person.login, origin, "limit");
      sent = await this.email!.sendCode(to, codeMail(lang, { hub: line(this.core.deps.config.name), host: new URL(origin).host, code }));
    } finally {
      this.usage.releaseExternalCode();
    }
    if (sent) this.usage.record(origin, "codesSent", coarse);
    else { this.fail(person.login, origin, "email"); this.usage.record(origin, "codesFailed", coarse); }
  }

  private finish(req: IncomingMessage, res: ServerResponse, code: string | null, origin: string, to: string, lang: GateLang): void {
    const hubId = this.core.deps.config.hubId, result = this.codes.check(this.ticket(req), origin, code);
    const { coarse } = requestNetwork(req.socket?.remoteAddress, req.headers["cf-connecting-ip"]);
    if (result.state === "wrong") { this.denied(req, "device-code", "wrong"); this.usage.record(origin, "codesFailed", coarse); return this.page(res, 401, codePage(lang, to, "wrong")); }
    if (result.state === "ended") { this.denied(req, "device-code", "ended"); this.usage.record(origin, "codesFailed", coarse); return this.page(res, 401, askPage(lang, to, "ended"), [hubClearTicketCookie(hubId)]); }
    const now = this.core.now(), old = readNamedCookie(req.headers.cookie, hubDeviceCookieName(hubId));
    const browser = browserName(req.headers["user-agent"]);
    const pass = this.core.atomic((db, tx) => {
      const before = hubDevices.find(db, old, origin, result.person.realm, now);
      if (before) hubDevices.end(db, before.id, "replaced", now);
      const made = hubDevices.add(db, { person: result.person, login: result.login, origin, browser }, now);
      this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "person", person: result.person }, action: "device.registered", result: "completed", reasonCode: made.device.id });
      return made.pass;
    });
    this.usage.record(origin, "codesVerified", coarse);
    this.usage.record(origin, "newBrowsers", coarse);
    this.go(res, to, [hubDeviceCookie(hubId, pass), hubClearTicketCookie(hubId)]);
    if (result.email && this.email) {
      const mailLang = this.email.emailLanguageFor(personKeyString(result.person), lang);
      const time = new Intl.DateTimeFormat(mailLang === "zh-TW" ? "zh-TW" : "en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(now));
      const msg = newBrowserMail(mailLang, { hub: line(this.core.deps.config.name), host: new URL(origin).host, browser, time });
      void this.email.sendSecurityNotice(result.email, msg).catch(() => undefined);
    }
  }
  private end(device: HubDevice) {
    this.core.atomic((db, tx) => {
      if (hubDevices.end(db, device.id, "person", this.core.now(), device.person)) this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "person", person: device.person }, action: "device.removed", result: "completed", reasonCode: device.id });
    });
  }

  private page(res: ServerResponse, status: number, html: string, cookies: string[] = []) {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { ...PAGE, ...(cookies.length ? { "Set-Cookie": cookies } : {}) }); res.end(html);
  }
  private json(res: ServerResponse, status: number, code: string) {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(JSON.stringify({ code }));
  }
  private go(res: ServerResponse, to: string, cookies: string[] = []) {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(303, { Location: to, "Cache-Control": "no-store", "Referrer-Policy": "same-origin", ...(cookies.length ? { "Set-Cookie": cookies } : {}) }); res.end();
  }
}
