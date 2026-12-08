/** Fleet backchannel. Discovery uses browser HTTPS trust; secret-bearing requests use the existing pinned member agent. */
import { request, type Agent } from "node:https";
import type { IncomingMessage } from "node:http";
import { HUB_LIMITS } from "../protocol.js";
import * as tls from "node:tls";
import type { LookupFunction } from "node:net";
import type { KeyObject } from "node:crypto";
import { z } from "zod";
import { HubProtocolError, hash, epoch, parseStrictJson, validated } from "../validation.js";
import { hubOrigin, pinnedHubAgent, pinnedConnectionTrace, HubTlsIdentityError, verifyHubCertificate } from "../tls.js";
import { isIP } from "node:net";
import { hubTimeOf, HUB_CLOCK_LIMIT_MS } from "../clock.js";
import { performance } from "node:perf_hooks";
import { companyIdentityDigest, joinIdentitySchema, signJoinProof, validateJoinBinding, type JoinBinding, type JoinPurpose } from "./protocol.js";
import { companyDescriptorSchema, verifyCompanyDescriptor } from "./descriptor.js";
import { CompanyIdentityChanged } from "./trust.js";
import { pilotCertificateAgent, presentedPilotCertificate } from "./certificate.js";
const metadataSchema = z.strictObject({ v: z.literal(1), hub: joinIdentitySchema, identityDigest: hash,
  certificatePem: z.string().max(16 * 1024), features: z.array(z.string().max(64)).max(16) });
export type CompanyJoinMetadata = z.infer<typeof metadataSchema> & { name?: string; descriptor?: z.infer<typeof companyDescriptorSchema> };
/** M-2921 / S1.1: the display-only extras a Hub sends when asked (X-AgEnD-Join-Display: 1); an older Hub sends none. */
const displayMetadataSchema = metadataSchema.extend({ name: z.string().max(200).optional() });
/** M-2901 (#3429): asked with X-AgEnD-Join-Descriptor: the Hub's issuer-signed descriptor (an older Hub sends none). */
const descriptorField = { descriptor: companyDescriptorSchema.optional() };
/**
 * M-2921 (the Fleet's probe): why the Hub could not be read, for the person's message — keeping the code a caller saw
 * before ("unavailable", or "invalid" for a body that is not a Hub's), so start/retry behave as they did.
 */
export class CompanyJoinReachError extends HubProtocolError {
  override readonly name = "CompanyJoinReachError";
  /**
   * S-363 (M-4266): "redirect" — a redirect answered instead of the Hub (a network sign-in page, a proxy); on the member
   * port: "member-certificate" — a certificate that is not the pinned Hub's (TLS inspection), "hub-unavailable" — the Hub's
   * own 503, restarting or updating.
   */
  constructor(readonly kind: "unreachable" | "certificate" | "not-hub" | "redirect" | "member-unreachable" | "member-certificate" | "hub-unavailable",
    code: "unavailable" | "invalid" = "unavailable") { super(code); }
}
const CERT_ERRORS = new Set(["ERR_AGEND_PILOT_CERTIFICATE", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_UNTRUSTED", "CERT_REVOKED", "HOSTNAME_MISMATCH"]);
/**
 * This computer's clock is further from the Hub's than a join tolerates (HUB_CLOCK_LIMIT_MS). `offsetMs`: the Hub's time
 * minus this computer's, positive when this computer is behind. Held and refused as `clock-behind-<s>` / `clock-ahead-<s>`.
 */
export class CompanyJoinClockError extends HubProtocolError {
  override readonly name = "CompanyJoinClockError";
  constructor(readonly offsetMs: number) { super("stale"); }
  get reason(): string { return `clock-${this.offsetMs > 0 ? "behind" : "ahead"}-${Math.min(999_999_999, Math.round(Math.abs(this.offsetMs) / 1000))}`; }
}
/** A measured offset past the limit is refused; within it, the join judges the Hub's windows in the Hub's time. */
function checkClock(offsetMs: number | undefined): void {
  if (offsetMs !== undefined && Math.abs(offsetMs) > HUB_CLOCK_LIMIT_MS) throw new CompanyJoinClockError(offsetMs);
}
export class CompanyJoinRemoteError extends Error {
  override readonly name = "CompanyJoinRemoteError";
  constructor(readonly code: string) { super("Hub join refused"); }
}
/** Per-request OS and configured roots, with no process/global trust-store mutation. Node <22.15 retains its default roots. */
function browserRoots(): string[] | undefined {
  return typeof tls.getCACertificates === "function" ? [...tls.getCACertificates("default"), ...tls.getCACertificates("system")] : undefined;
}
/**
 * M-4266: one Hub request, for the Fleet's join log: which request, where (host, port, the address it reached), how far it
 * got and how long it took, and how it ended — the HTTP status and content type (and the Hub's own code), or why it failed
 * (the socket's error code, "timeout", "redirect", "not-json"…). Never a header value, body, key, token or proof.
 */
export interface CompanyJoinRequestTrace {
  operationId?: string; request: string; host: string; port: number; ip?: string; family?: string; phase: string; ms: number;
  result: "ok" | "refused" | "failed"; status?: number; contentType?: string; hubCode?: string; error?: string; clockOffsetMs?: number;
}
const challengeSchema = z.strictObject({ nonce: hash, expiresAt: epoch });
const traceWord = (value: unknown, pattern = /^[A-Za-z0-9_.:-]{1,64}$/) => typeof value === "string" && pattern.test(value) ? value : undefined;
export class CompanyJoinClient {
  constructor(private readonly options: { ca?: tls.SecureContextOptions["ca"]; lookup?: LookupFunction; now?(): number; trace?(entry: CompanyJoinRequestTrace): void } = {}) {}
  private async json(origin: string, path: string, body: unknown | undefined, current: () => boolean, agent?: Agent, extraHeaders: Record<string, string> = {},
    traced: { request: string; operationId?: string; check?(value: unknown): unknown; clock?(hub: { at: number; exact: boolean }, offsetMs: number): void } = { request: "other" }): Promise<unknown> {
    hubOrigin(origin); if (!current()) throw new HubProtocolError("stale");
    const bytes = body === undefined ? undefined : JSON.stringify(body);
    if (bytes !== undefined && Buffer.byteLength(bytes) > 24 * 1024) throw new HubProtocolError("invalid");
    const target = new URL(origin), began = performance.now();
    const trace: CompanyJoinRequestTrace = { ...(traced.operationId ? { operationId: traced.operationId } : {}), request: traced.request,
      host: target.hostname, port: Number(target.port || 443), phase: agent ? "connect" : isIP(target.hostname.replace(/^\[|\]$/g, "")) ? "connect" : "dns", ms: 0, result: "failed" };
    const report = (error: unknown, why?: string) => {
      try {
        if (!this.options.trace) return;
        const pinned = agent && trace.phase !== "response" && trace.phase !== "body" ? pinnedConnectionTrace(agent) : undefined;
        if (pinned) { trace.phase = pinned.phase; trace.ip ??= pinned.address; trace.family ??= pinned.family; }
        trace.ms = Math.round(performance.now() - began);
        if (error === undefined) trace.result = "ok";
        else if (error instanceof CompanyJoinRemoteError && trace.status !== undefined) { trace.result = "refused"; trace.hubCode = error.code; }
        else trace.error = why ?? (error instanceof HubTlsIdentityError || error instanceof CompanyIdentityChanged ? "pin-mismatch"
          : traceWord(pinned?.code) ?? traceWord((error as NodeJS.ErrnoException)?.code) ?? (error instanceof HubProtocolError ? error.code : "error"));
        this.options.trace({ ...trace });
      } catch { /* diagnostics only */ }
    };
    return new Promise((resolve, reject) => {
      let settled = false, req: ReturnType<typeof request> | undefined, response: IncomingMessage | undefined;
      let deadline: NodeJS.Timeout | undefined;
      const finish = (error?: unknown, value?: unknown, why?: string) => {
        if (settled) return; settled = true; clearTimeout(deadline);
        report(error, why);
        if (error !== undefined) reject(error); else resolve(value);
      };
      const fail = (error: unknown, why?: string) => {
        if (settled) return; finish(error, undefined, why); response?.destroy(); req?.destroy();
      };
      // Socket inactivity does not bound DNS, connect, or a response that keeps trickling bytes.
      deadline = setTimeout(() => fail(new CompanyJoinReachError("unreachable"), "timeout"), HUB_LIMITS.rpcTimeout);
      deadline.unref();
      try {
        req = request(origin + path, { method: bytes === undefined ? "GET" : "POST", agent: agent ?? false,
          ...(agent ? {} : { ca: this.options.ca ?? browserRoots() }), minVersion: "TLSv1.2", lookup: this.options.lookup,
          headers: { Accept: "application/json", ...extraHeaders, ...(bytes === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bytes) }) } }, res => {
          response = res;
          try {
            trace.phase = "body"; trace.status = res.statusCode;
            trace.contentType = traceWord(String(res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase(), /^[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,60}$/);
            trace.ip ??= traceWord(res.socket?.remoteAddress); trace.family ??= traceWord(res.socket?.remoteFamily);
          } catch { /* diagnostics only */ }
          // The Hub's time when it answered, against this computer's now (the join step log's clockOffsetMs).
          try {
            const hub = hubTimeOf(res.headers);
            if (hub) { const offsetMs = hub.at - (this.options.now?.() ?? Date.now()); trace.clockOffsetMs = offsetMs; traced.clock?.(hub, offsetMs); }
          } catch { /* none: this computer's own clock */ }
          const chunks: Buffer[] = []; let length = 0;
          if (!current()) return fail(new HubProtocolError("stale"), "stale");
          // Never follow redirects (including to a different origin), accept cookies, or treat HTML as a machine result.
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 || res.headers["set-cookie"] !== undefined
            || res.headers["content-encoding"] !== undefined || !/^application\/json(?:;|$)/i.test(String(res.headers["content-type"] ?? "")))
            return fail(new CompanyJoinReachError(status >= 300 && status < 400 ? "redirect" : "not-hub"), status >= 300 && status < 400 ? "redirect" : res.headers["set-cookie"] !== undefined ? "set-cookie"
              : res.headers["content-encoding"] !== undefined ? "encoded" : "not-json");
          res.on("data", part => {
            if (settled) return;
            if (!current()) return fail(new HubProtocolError("stale"), "stale");
            length += part.length; if (length > 48 * 1024) return fail(new HubProtocolError("unavailable"), "too-large"); chunks.push(Buffer.from(part));
          });
          res.on("error", () => fail(new HubProtocolError("unavailable"), "cut-off"));
          res.on("end", () => {
            if (settled) return;
            try {
              if (!current()) return fail(new HubProtocolError("stale"), "stale");
              let value: unknown;
              try { value = parseStrictJson(Buffer.concat(chunks), 48 * 1024); } catch (error) { return fail(error, "bad-json"); }
              if (res.statusCode !== 200) {
                const parsed = z.strictObject({ code: z.enum(["denied", "invalid", "stale", "conflict", "expired", "revoked", "not-found", "backpressure", "limit-reached", "incompatible", "unavailable", "uncertain"]) }).safeParse(value);
                if (!parsed.success) return fail(new CompanyJoinReachError("not-hub", "invalid"), "not-hub-json");
                throw new CompanyJoinRemoteError(parsed.data.code);
              }
              // #4982 r1 P3: an answer that is not the shape this request expects is said as such, not as "ok".
              if (traced.check) { try { traced.check(value); } catch (error) { return fail(error, "bad-shape"); } }
              finish(undefined, value);
            } catch (error) { fail(error); }
          });
        });
        req.setTimeout(HUB_LIMITS.rpcTimeout, () => fail(new CompanyJoinReachError("unreachable"), "timeout"));
        req.on("error", error => fail(error instanceof HubTlsIdentityError ? new CompanyIdentityChanged()
          : new CompanyJoinReachError(CERT_ERRORS.has(String((error as NodeJS.ErrnoException).code)) ? "certificate" : "unreachable"),
          error instanceof HubTlsIdentityError ? "pin-mismatch" : agent ? traceWord(pinnedConnectionTrace(agent)?.code) ?? traceWord((error as NodeJS.ErrnoException).code) : traceWord((error as NodeJS.ErrnoException).code)));
        // M-4266: how far a direct (discovery) connection got, for the log; a pinned one says through pinnedConnectionTrace.
        req.on("socket", socket => {
          try {
            if (agent) { trace.phase = "response"; return; }
            // agent: false: always a new connection, though a lookup that failed at once may already have closed it.
            socket.once("lookup", (_e: unknown, address: unknown, family: unknown) => { trace.phase = "connect"; trace.ip = traceWord(address); trace.family = traceWord(String(family ?? "")); });
            socket.once("connect", () => { trace.phase = "tls"; trace.ip ??= traceWord(socket.remoteAddress); trace.family ??= traceWord(socket.remoteFamily); });
            socket.once("secureConnect", () => { trace.phase = "response"; });
          } catch { /* diagnostics only */ }
        });
        if (!current()) { fail(new HubProtocolError("stale"), "stale"); return; }
        req.end(bytes);
      } catch (error) { fail(error); }
    });
  }

  /**
   * `display` (M-2921 / S1.1): ask for the display-only extras (`name`); a Hub that predates them answers without.
   * `clock`: told the measured offset (the Hub's time minus this computer's), when the answer carried the Hub's time.
   */
  async discover(origin: string, current: () => boolean, options: { display?: boolean; descriptor?: boolean; certificateFingerprint?: string; operationId?: string;
    clock?(offsetMs: number): void } = {}): Promise<CompanyJoinMetadata> {
    const canonical = hubOrigin(origin);
    if (canonical !== origin) throw new HubProtocolError("invalid");
    const agent = options.certificateFingerprint === undefined ? undefined
      : pilotCertificateAgent(origin, options.certificateFingerprint, current, this.options.lookup, this.options.now);
    const base = options.display ? displayMetadataSchema : metadataSchema, schema = options.descriptor ? base.extend(descriptorField) : base;
    let raw: unknown, offsetMs: number | undefined;
    try { raw = await this.json(origin, "/hub/v1/join/metadata", undefined, current, agent,
      { ...(options.display ? { "X-AgEnD-Join-Display": "1" } : {}), ...(options.descriptor ? { "X-AgEnD-Join-Descriptor": "1" } : {}) },
      { request: options.certificateFingerprint === undefined ? "metadata" : "metadata-pilot", ...(options.operationId ? { operationId: options.operationId } : {}),
        check: value => { if (!schema.safeParse(value).success) throw new CompanyJoinReachError("not-hub", "invalid"); },
        clock: (_hub, ms) => { offsetMs = ms; } }); }
    finally { agent?.destroy(); }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new CompanyJoinReachError("not-hub", "invalid");            // JSON, but not a Hub's metadata
    const value: CompanyJoinMetadata = parsed.data;
    if (value.hub.webOrigin !== origin || companyIdentityDigest(value.hub) !== value.identityDigest) throw new CompanyIdentityChanged();
    // M-2901 (#3429): a descriptor, when sent, must verify and sign exactly the identity this answer names; else it is absent.
    if (value.descriptor) {
      try { verifyCompanyDescriptor(value.descriptor); } catch { throw new CompanyIdentityChanged(); }
      if (value.descriptor.fingerprint !== value.identityDigest) throw new CompanyIdentityChanged();
    }
    // This Hub's own answer: its clock is the one its join windows and its member certificate's dates are judged by.
    if (offsetMs !== undefined) { try { options.clock?.(offsetMs); } catch { /* the caller's display only */ } }
    checkClock(offsetMs);
    verifyHubCertificate(value.certificatePem, value.hub.memberOrigin, value.hub.spkiSha256, (this.options.now?.() ?? Date.now()) + (offsetMs ?? 0));
    if (!current()) throw new HubProtocolError("stale");
    if (!value.features.includes("company-join-v1")) throw new CompanyJoinRemoteError("incompatible");
    return value;
  }
  inspectCertificate(origin: string, current: () => boolean) {
    return presentedPilotCertificate(origin, current, this.options.lookup, this.options.now);
  }
  /**
   * `display` (M-2921 / S1.3): ask the Hub for its display-only extras in this answer (redeem: ownerLabel, hubName).
   * `check` (#4982 r2): the caller's own shape check of the answer, run before the trace says ok; it throws what the caller's
   * own validation would, so the outcome is unchanged — the log says `bad-shape` instead of ok.
   */
  async command(binding: JoinBinding, purpose: JoinPurpose, payload: unknown, key: KeyObject, current: () => boolean, options: { display?: boolean; check?(value: unknown): unknown } = {}): Promise<unknown> {
    validateJoinBinding(binding); if (!current()) throw new HubProtocolError("stale");
    const agent = pinnedHubAgent(binding.hub, current);
    try {
      // S-362: the challenge is the first request to the member port, and it changes nothing at the Hub. Not getting a
      // usable challenge — refused, reset, no answer, something other than the Hub answering there (as a proxy's page),
      // an answer cut off or not a challenge — is said as such (#4977 r1 P3). The Hub's own refusal, a changed identity
      // and a lost freshness keep their own meaning; nothing after the challenge (the purpose request) is reclassified.
      let challenge: { nonce: string; expiresAt: number }, clock: { exact: boolean; offsetMs: number } | undefined;
      try {
        challenge = validated(challengeSchema, await this.json(binding.hub.memberOrigin,
          "/hub/v1/join/challenge", { binding, purpose }, current, agent, {}, { request: `${purpose}.challenge`, operationId: binding.operationId,
            check: value => validated(challengeSchema, value), clock: (hub, offsetMs) => { clock = { exact: hub.exact, offsetMs }; } }));
      } catch (error) {
        // S-363: the member port presenting another certificate right after the Hub's own metadata named its key is
        // something between this computer and the Hub (TLS inspection, another server), not a changed Hub; the Hub's own
        // 503 (restarting, updating) is said as such.
        if (error instanceof CompanyIdentityChanged) throw new CompanyJoinReachError("member-certificate");
        if (error instanceof CompanyJoinRemoteError && error.code === "unavailable") throw new CompanyJoinReachError("hub-unavailable");
        const unusable = error instanceof CompanyJoinReachError ? error.kind === "unreachable" || error.kind === "not-hub" || error.kind === "redirect"
          : error instanceof HubProtocolError && error.constructor === HubProtocolError && (error.code === "unavailable" || error.code === "invalid");
        throw unusable ? new CompanyJoinReachError("member-unreachable") : error;
      }
      // The challenge's 30 s window is judged in the Hub's time — this computer's now plus the offset measured on this very
      // answer — never this computer's own: a Fleet clock even a fraction of a second behind the Hub's refused every fresh
      // challenge ("stale", held as 「目前無法確認結果」), and one 30 s ahead did too. The window stays 30 s; the Date
      // header (an older Hub) is whole seconds, so up to 1 s more. A clock past HUB_CLOCK_LIMIT_MS is refused as such.
      // No Hub time in the answer at all: this computer's clock, as before.
      checkClock(clock?.offsetMs);
      const now = (this.options.now?.() ?? Date.now()) + (clock?.offsetMs ?? 0), slack = clock && !clock.exact ? 1_000 : 0;
      if (challenge.expiresAt <= now || challenge.expiresAt - now > 30_000 + slack || !current()) throw new HubProtocolError("stale");
      const proof = signJoinProof(binding, purpose, challenge.nonce, challenge.expiresAt, payload, key);
      return await this.json(binding.hub.memberOrigin, `/hub/v1/join/${purpose}`, { binding, payload, proof }, current, agent, options.display ? { "X-AgEnD-Join-Display": "1" } : {},
        { request: purpose, operationId: binding.operationId, ...(options.check ? { check: options.check } : {}) });
    } finally { agent.destroy(); }
  }
}
