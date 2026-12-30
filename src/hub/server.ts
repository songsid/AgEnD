import { HUB_SECRET_CAPABILITY } from "./protocol.js";
import type { SecretLink, SecretTransfers } from "./secret-transfer.js";
import type { SecretSnapshot } from "./secret-authority.js";
import { HUB_ROOM_FILE_COUNT_CAPABILITY } from "./room-file-count-model.js";
import { HUB_ROOM_REPLIED_FILES_CAPABILITY } from "./room-replied-files-model.js";
import { HUB_ROOM_POST_FILES_CAPABILITY } from "./room-post-files-model.js";
import { HUB_QUESTION_WITHDRAW_CAPABILITY } from "./question-withdraw-model.js";
import { HUB_SHARING_WAIT_CAPABILITY } from "./sharing-wait-model.js";
import {HUB_ROOM_HISTORY_CAPABILITY} from "./room-history-model.js";
import { HUB_ROOM_REACT_ACK_CAPABILITY } from "./room-react-ack-model.js";
import { HUB_QUESTION_CLOSE_CAPABILITY } from "./question-close-model.js";
import { HUB_NO_REPLY_RECEIPT_CAPABILITY, receiptReasonFeature } from "./receipt-reason.js";
import {HUB_ROOM_ASKER_IDENTITY_CAPABILITY} from "./room-asker-identity-model.js";
import { HUB_DIRECT_POST_CAPABILITY } from "./direct-posts-model.js";
import {HUB_ROOM_ANSWER_STATUS_CAPABILITY,HUB_ROOM_CANNOT_ANSWER_CAPABILITY} from "./room-answer-status-model.js";
import {HUB_ROOM_MEMBERS_CAPABILITY} from "./room-members-model.js";
import {HUB_ROOM_BRIEF_CAPABILITY} from "./room-brief-model.js";
import {HUB_AGENT_INTRO_CAPABILITY} from "./agent-intro-model.js";
import { HUB_AGENT_CHARACTERS_CAPABILITY, HUB_AGENT_PICTURES_CAPABILITY } from "./agent-pictures-model.js";
import { HUB_AGENT_CATALOG_CAPABILITY, HUB_AGENT_CATALOG_LAPSE_CAPABILITY } from "./agent-catalog-model.js";
import { HUB_ROOM_MENTION_FEEDBACK_CAPABILITY } from "./room-mention-feedback-model.js";
import { HUB_ROOM_CONTEXT_CAPABILITY } from "./room-context-model.js";
import { HUB_OWNER_MANAGE_CAPABILITY, type HubOwnerRequest, type HubOwnerResult } from "./owner-manage-model.js";
/** Dedicated TLS machine listener. No Hub browser routes or ordinary fleet authority lives here. */
import { HUB_PAIRING_NOTICE_REVIEW_CAPABILITY, HUB_ACCESS_NOTICE_CAPABILITY, HUB_RESTART_NOTICE_CAPABILITY, HUB_ROOM_UNANSWERED_CAPABILITY, HUB_ASKER_NAME_CAPABILITY, HUB_FLEET_UPDATE_CAPABILITY, HUB_WELCOME_MAX, HUB_WELCOME_WIDE_CAPABILITY, HUB_WELCOME_WIDE_MAX } from "./protocol.js";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { AddressInfo, Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import type { HubMemberFrame, HubServerFrame, PersonKey } from "./types.js";
import { HUB_CAPABILITIES, HUB_LIMITS, HUB_OPTIONAL_CAPABILITIES, HUB_PATHS, HUB_REVOCATION_FLOOR_HEADER, HUB_FEATURES_HEADER, HUB_HEADER_FEATURES, assertHubHeaderFeatures, parseHubFeaturesHeader, parseMemberFrame, encodeServerFrame } from "./protocol.js";
import { HubSocket, type HubLinkCloseCode } from "./socket.js";
import { HUB_RECOMMENDATION_CAPABILITY } from "./recommendation-model.js";
import { HUB_DISPLAY_NAME_PATH, hubDisplayNameSchema } from "./display-name.js";
import { HUB_FLEET_INFO_CAPABILITY, warnFleetDiagnostics } from "./fleet-info.js";
import { HubProtocolError, parseStrictJson, validated } from "./validation.js";
import { HUB_TIME_HEADER } from "./clock.js";
import { HubPairingService } from "./pairing.js";
import { readHubMemberTls } from "./tls.js";
import { personKeyString } from "./identity.js";
import { handleCompanyJoin, logCompanyJoinRefusal } from "./join/http.js";
import { auditSourceOf } from "./audit/addresses.js";
import { type DenialReason, type HubDenied } from "./audit/denials.js";
import type { HubCompanyJoin } from "./join/service.js";
import { HubPublicationRefusal } from "./catalog.js";
import { HUB_WEB_ORIGIN_CAPABILITY, type HubWebOriginStatement } from "./web-origin.js";
import { HUB_MEMBER_RELOCATION_CAPABILITY } from "./member-origin.js";
import { HUB_ROOM_ASK_CAPABILITY, HUB_ROOM_BUTTONS_CAPABILITY, HUB_ROOM_POST_CAPABILITY, HUB_ROOM_REACT_CAPABILITY } from "./protocol.js";
import type { HubRelocation } from "./types.js";
/** #3429 B: a matched relocation ack — what the decision rechecks (the link object is the server's own Connection). */
export interface HubRelocationAck { fleetId: string; linkEpoch: number; digest: string; revision: number; readonly link: object }
/** Optional operations negotiated at hello, plus the Hub-only fleet-info receiver offer. */
export interface HubLinkContext { fleetId: string; owner: PersonKey; linkEpoch: number; current(): boolean; readonly features: ReadonlySet<string>;
  /** The transport authorization version this link was admitted at (absent on a context not made by HubServer). */
  readonly authorizationVersion?: number;
  /** current(), at a given authorization version instead of the admitted one: only for a transition this link's own call commits. */
  currentAt?(revocationVersion: number): boolean }
/** fleet-update-v1 is the existing explicit signal that this peer accepts a 32-name welcome. */
export function hubWelcomeCapabilities(configured:readonly string[],member:readonly string[]):string[]{
  // The review marker is bilateral. Keep it out of a legacy member's bounded welcome.
  const noticeReview = member.includes(HUB_PAIRING_NOTICE_REVIEW_CAPABILITY)
    && member.includes("pairing-notices-v1") && member.includes("welcome-caps-v1");
  const roomFileCount = member.includes(HUB_ROOM_FILE_COUNT_CAPABILITY) && member.includes(HUB_ROOM_ASK_CAPABILITY) && member.includes("welcome-caps-v1");
  const repliedFiles = member.includes(HUB_ROOM_REPLIED_FILES_CAPABILITY) && member.includes(HUB_ROOM_ASK_CAPABILITY) && member.includes("welcome-caps-v1");
  const postFiles = member.includes(HUB_ROOM_POST_FILES_CAPABILITY) && member.includes("room-post-v1") && member.includes("welcome-caps-v1");
  // S-678: only to a member that reads the wide welcome, so it takes no slot from an older one, which would not know it.
  const cannotAnswer = member.includes(HUB_WELCOME_WIDE_CAPABILITY) && member.includes(HUB_ROOM_ASK_CAPABILITY);
  const offered = configured.filter(c => c !== HUB_ROOM_CANNOT_ANSWER_CAPABILITY || cannotAnswer).filter(c => c !== HUB_ROOM_POST_FILES_CAPABILITY || postFiles).filter(c => c !== HUB_ROOM_REPLIED_FILES_CAPABILITY || repliedFiles).filter(c => c !== "exposure-request-v1").filter(c => c !== HUB_ROOM_FILE_COUNT_CAPABILITY || roomFileCount).filter(c=>(c!==HUB_PAIRING_NOTICE_REVIEW_CAPABILITY||noticeReview)&&(c!==HUB_ACCESS_NOTICE_CAPABILITY||member.includes(c))&&(c!==HUB_RESTART_NOTICE_CAPABILITY||member.includes(c))&&(c!==HUB_QUESTION_WITHDRAW_CAPABILITY||member.includes(c))&&(c!==HUB_SHARING_WAIT_CAPABILITY||member.includes(c))&&(c!==HUB_NO_REPLY_RECEIPT_CAPABILITY||member.includes(c))&&(c!==HUB_ROOM_ASKER_IDENTITY_CAPABILITY||(member.includes(c)&&member.includes(HUB_ROOM_ASK_CAPABILITY)&&member.includes("welcome-caps-v1")))&&(![HUB_ROOM_ASKER_IDENTITY_CAPABILITY,HUB_FLEET_UPDATE_CAPABILITY,HUB_ROOM_MENTION_FEEDBACK_CAPABILITY,HUB_AGENT_CATALOG_CAPABILITY,HUB_AGENT_CATALOG_LAPSE_CAPABILITY,HUB_AGENT_INTRO_CAPABILITY,HUB_AGENT_PICTURES_CAPABILITY,HUB_AGENT_CHARACTERS_CAPABILITY,HUB_ROOM_BRIEF_CAPABILITY,HUB_ROOM_HISTORY_CAPABILITY,HUB_ROOM_MEMBERS_CAPABILITY,HUB_ROOM_ANSWER_STATUS_CAPABILITY,HUB_ROOM_REACT_ACK_CAPABILITY,HUB_ASKER_NAME_CAPABILITY,HUB_DIRECT_POST_CAPABILITY,HUB_QUESTION_CLOSE_CAPABILITY,HUB_OWNER_MANAGE_CAPABILITY].includes(c)||member.includes(HUB_FLEET_UPDATE_CAPABILITY)));
  // M-3940: a member up to 2.4.0-beta.31 refuses a welcome over 32 names and falls back to its legacy offer for the rest of
  // its run (no question close, Fleet updates, asker names or direct posts). Keep its welcome at 32.
  // M-3942: the trim never drops a protected name; the rest keep the list's order, its tail (the newest features) goes first.
  const max = member.includes(HUB_WELCOME_WIDE_CAPABILITY) ? HUB_WELCOME_WIDE_MAX : HUB_WELCOME_MAX;
  if (offered.length <= max) return offered;
  let room = max - offered.filter(c => HUB_WELCOME_PROTECTED.includes(c)).length;
  return offered.filter(c => HUB_WELCOME_PROTECTED.includes(c) || room-- > 0);
}
/** M-3942: names the welcome trim never drops: attribution (asker identity, asker name) and owner control (question close,
 *  Fleet update, direct posts). Losing one silently weakens attribution or takes a control away. Asker identity counts only
 *  with room asks and the welcome list (the filter above and client.ts drop it without them), so those are kept too.
 *  The no-reply receipt marker (M-3949) is the welcome's proof that the member reads 64 names, and gates a receipt reason. */
export const HUB_WELCOME_PROTECTED: readonly string[] = Object.freeze([HUB_ROOM_ASKER_IDENTITY_CAPABILITY, HUB_ROOM_ASK_CAPABILITY, "welcome-caps-v1",
  HUB_QUESTION_CLOSE_CAPABILITY, HUB_FLEET_UPDATE_CAPABILITY, HUB_ASKER_NAME_CAPABILITY, HUB_DIRECT_POST_CAPABILITY, HUB_NO_REPLY_RECEIPT_CAPABILITY]);
/** M-3942: a Hub list members cannot read fails at mount, not as a link held "invalid" on every connect. */
export function assertHubLinkCapabilities(list: readonly string[]): void {
  if (list.length > HUB_WELCOME_WIDE_MAX) throw new Error(`Hub link capabilities: ${list.length} names, members read at most ${HUB_WELCOME_WIDE_MAX}`);
  if (HUB_WELCOME_PROTECTED.length > HUB_WELCOME_MAX) throw new Error(`Hub link capabilities: the protected set has more than ${HUB_WELCOME_MAX} names`);
}
interface Connection { link: HubSocket<HubMemberFrame, HubServerFrame>; context: HubLinkContext; ready: boolean; hello: boolean; timer: NodeJS.Timeout;
  /** M-5430: the names on this member's connect header. */
  headerFeatures: readonly string[];
  introOffered?: boolean;
  briefOffered?:boolean;
  picturesOffered?: boolean;
  charactersOffered?: boolean;
  /** M-4183: owner-manage-v1 offered to this member; its first owner.request is the opt-in. */
  ownerOffered?: boolean;
  /** owner.request calls still running (they run beside the link's ordered frames, at most OWNER_IN_FLIGHT). */
  secretLink?: SecretLink;
  ownerInFlight?: number;
  /** The credential binding the link authenticated with (#3429 B: what a relocation ack's proof is rechecked against). */
  binding: { generation: number; revocationVersion: number } }
export interface HubServerOptions {
  secrets?: {
    transfers: SecretTransfers;
    connected(link: SecretLink, sync: (snapshot: SecretSnapshot) => Promise<void>): void;
    closed(link: SecretLink): void;
  };
  /** Optional cosmetic metadata from validated Hub settings; older mounts serve no endpoint. */
  displayName?: string;
  /** M-5864: counts a refused attempt by a stranger; absent when no recorder runs. */
  denied?: HubDenied;
  connected?(link: HubLinkContext): void;
  ready?(link: HubLinkContext): void;
  log?(level: "info" | "warn", message: string, meta?: Record<string, unknown>): void;
  home: string; hubId: string; memberOrigin: string; listen: { host: string; port: number }; pairing: HubPairingService;
  /** The Hub's clock (its leases, envelopes and pairings use it), stamped as X-AgEnD-Hub-Time on answers and the link's upgrade. */
  now?(): number;
  current(): boolean;
  /** S3/S5 authorize and atomically audit before returning a reply. Throwing never falls through to fleet tools. */
  receive(frame: Exclude<HubMemberFrame, { type: "hello" }>, context: HubLinkContext): Promise<HubServerFrame | void>;
  hold(fleetId: string | null, code: HubLinkCloseCode): void;
  /** The optional features this Hub offers (tests use a smaller list to stand in for an older Hub). */
  capabilities?: readonly string[];
  /** The features this Hub takes from the connect header (default HUB_HEADER_FEATURES; tests name their own). */
  headerFeatures?: readonly string[];
  /** Key-proved enrollment lives only on this pinned machine listener. */
  companyJoin?: HubCompanyJoin;
  /** web-origin-v1 (M-2901): this Hub's current web address, signed for the one Fleet this link authenticated. */
  webOrigin?(fleetId: string): HubWebOriginStatement;
  readonly externalAddresses?: import("./types.js").HubExternalLinks;
  /**
   * M-4183 owner-manage-v1: one owner call. `after` runs once the result was sent (or 1 s at most): an authorization
   * refresh that reconnects every Fleet must not swallow the reply that reports it.
   */
  /**
   * M-4183 owner-manage-v1. `acknowledgeAt`: the authorization version this call's own transition committed (Pause/Resume
   * advance it, which makes the link stale); its result alone is still sent on this connection at exactly that version.
   */
  owner?(request: HubOwnerRequest, context: HubLinkContext): Promise<HubOwnerOutcome>;
}
/** Owner calls one link may have running at once; another is answered `limited` (retryable). */
export interface HubOwnerOutcome { result: HubOwnerResult; after?: () => void; acknowledgeAt?: number }
export const OWNER_IN_FLIGHT = 4;
export class HubServer {
  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  private connections = new Map<string, Connection>();
  /** #3429 B: relocations sent and not yet acked, by request id (each bound to one link object, epoch, digest, revision). */
  private relocations = new Map<string, { fleetId: string; connection: Connection; linkEpoch: number; digest: string; revision: number;
    settle(proof: HubRelocationAck | null): void }>();
  private sockets = new Set<Socket>();
  private stopped = false;
  private accepting = 0;
  private handshakes = 0;
  constructor(private readonly options: HubServerOptions) { if (options.capabilities) assertHubLinkCapabilities(options.capabilities);
    assertHubHeaderFeatures(options.headerFeatures ?? HUB_HEADER_FEATURES, options.capabilities ?? HUB_OPTIONAL_CAPABILITIES); }
  private current(): boolean { return !this.stopped && this.options.current(); }
  private hubTime(): number { return Math.trunc(this.options.now?.() ?? Date.now()); }
  address(): AddressInfo | null { const x = this.server?.address(); return x && typeof x !== "string" ? x : null; }
  async start(): Promise<void> {
    if (!this.current() || this.server) throw new HubProtocolError("unavailable");
    const material = readHubMemberTls(this.options), identity = material.identity;
    if (identity.hubId !== this.options.hubId) throw new HubProtocolError("invalid");
    const server = createServer({ key: material.keyPem, cert: material.certificatePem, minVersion: "TLSv1.2", maxHeaderSize: 8 * 1024 },
      (req, res) => { void this.http(req, res).catch(() => this.response(res, 503, { code: "unavailable" })); });
    this.server = server; this.wss = new WebSocketServer({ noServer: true, maxPayload: HUB_LIMITS.frame, perMessageDeflate: false });
    // The Hub's time on the link's upgrade: a Fleet judges this Hub's leases and envelopes in it (src/hub/clock.ts).
    this.wss.on("headers", headers => { try { headers.push(`X-AgEnD-Hub-Time: ${this.hubTime()}`); } catch { /* the Fleet's own clock */ } });
    server.requestTimeout = server.headersTimeout = 5_000; server.keepAliveTimeout = 5_000; server.maxHeadersCount = 16;
    server.on("connection", socket => { this.sockets.add(socket); socket.once("close", () => this.sockets.delete(socket)); if (this.sockets.size > 256) socket.destroy(); });
    server.on("upgrade", (req, socket, head) => { void this.upgrade(req, socket, head).catch(() => socket.destroy()); });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject); server.listen(this.options.listen.port, this.options.listen.host, () => { server.removeListener("error", reject); resolve(); });
    });
    if (!this.current()) { await this.close(); throw new HubProtocolError("stale"); }
  }
  private machine(req: IncomingMessage): boolean {
    return this.current() && (req.socket as Socket & { encrypted?: boolean }).encrypted === true
      && req.headers.origin === undefined && req.headers.cookie === undefined && req.headers["sec-websocket-protocol"] === undefined;
  }
  private denied<C extends "join" | "pairing" | "member-link">(req: IncomingMessage, channel: C, reason: DenialReason<C>): void {
    try { this.options.denied?.({ channel, reason, ...auditSourceOf(req) }); } catch { /* noting it never changes the answer */ }
  }
  private response(res: ServerResponse, code: number, body: unknown): void {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", [HUB_TIME_HEADER]: String(this.hubTime()) }); res.end(JSON.stringify(body));
  }
  private async body(req: IncomingMessage): Promise<unknown> {
    if (req.headers["content-type"] !== "application/json" || req.headers["content-encoding"] !== undefined) throw new HubProtocolError();
    const chunks: Buffer[] = []; let bytes = 0;
    for await (const part of req) { const b = Buffer.from(part); bytes += b.length; if (bytes > 2048) { req.destroy(); throw new HubProtocolError(); } chunks.push(b); }
    return parseStrictJson(Buffer.concat(chunks), 2048);
  }
  private async http(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // A still-bound old generation is temporarily unavailable, not a missing endpoint. Never read a body or mint work.
    if (!this.current()) { this.response(res, 503, { code: "unavailable" }); return; }
    if (this.machine(req) && req.method === "GET" && req.url === HUB_DISPLAY_NAME_PATH && this.options.displayName !== undefined) {
      this.response(res, 200, validated(hubDisplayNameSchema, { name: this.options.displayName })); return;
    }
    if (this.options.companyJoin && this.machine(req) && req.headers.authorization === undefined
      && req.method === "POST" && /^\/hub\/v1\/join\/(challenge|push|status|redeem|ack|cancel|tombstone)$/.test(req.url ?? "")) {
      if (++this.accepting > HUB_LIMITS.pending) {
        this.accepting--; this.denied(req, "join", "limited"); this.response(res, 429, { code: "backpressure" });
        logCompanyJoinRefusal(this.options.log, { step: /\/join\/([a-z]+)$/.exec(req.url ?? "")?.[1] ?? "other", status: 429, code: "backpressure" });
        return;
      }
      res.once("close", () => { this.accepting--; });
      handleCompanyJoin(req, res, this.options.companyJoin, "machine", this.options.log, this.options.denied); return;
    }
    if (!this.machine(req) || req.headers.authorization !== undefined || req.method !== "POST" || ![HUB_PATHS.pair, HUB_PATHS.claim].includes(req.url as typeof HUB_PATHS.pair)) { this.response(res, 404, { code: "not-found" }); return; }
    if (++this.accepting > HUB_LIMITS.pending) { this.accepting--; this.denied(req, "pairing", "busy"); this.response(res, 429, { code: "backpressure" }); return; }
    try {
      const body = await this.body(req); if (!this.current()) throw new HubProtocolError("unavailable");
      const result = req.url === HUB_PATHS.pair ? this.options.pairing.pair(body) : await this.options.pairing.claim(body);
      if (!this.current()) throw new HubProtocolError("unavailable"); this.response(res, 200, result);
    } catch (error) {
      const denied = error instanceof HubProtocolError && error.code === "denied";
      if (denied || !(error instanceof HubProtocolError) || error.code === "invalid") this.denied(req, "pairing", denied ? "denied" : "malformed");
      this.response(res, denied ? 403 : 400, { code: error instanceof HubProtocolError ? error.code : "invalid" });
    }
    finally { this.accepting--; }
  }
  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (!this.machine(req) || req.method !== "GET" || req.url !== HUB_PATHS.connect || !/^Bearer [a-f0-9]{64}$/.test(req.headers.authorization ?? "")) { this.denied(req, "member-link", "malformed"); socket.destroy(); return; }
    if (++this.handshakes > HUB_LIMITS.pending) { this.handshakes--; this.denied(req, "member-link", "busy"); socket.destroy(); return; }
    try {
      const floorHeader = req.headers[HUB_REVOCATION_FLOOR_HEADER];
      const floor = typeof floorHeader === "string" && /^[0-9]{1,15}$/.test(floorHeader) ? Number(floorHeader) : undefined;
      const binding = await this.options.pairing.connect(req.headers.authorization!.slice(7), floor);
      if (binding.caughtUp) {
        try { this.options.log?.("warn", "A Fleet had seen a newer authorization version than this Hub (restored from a backup?): caught up", { fleetId: binding.fleetId, ...binding.caughtUp }); } catch { /* diagnostics only */ }
        this.refreshAuthorization();
      }
      if (!this.current() || socket.destroyed || !this.options.pairing.bindingCurrent(binding.fleetId, binding.generation, binding.revocationVersion)) { socket.destroy(); return; }
      // The pairing service fences any old connection before committing the new epoch.
      this.fenceFleet(binding.fleetId);
      this.wss!.handleUpgrade(req, socket, head, ws => {
        if (!this.current() || !this.options.pairing.bindingCurrent(binding.fleetId, binding.generation, binding.revocationVersion)) { ws.terminate(); return; }
        let connection!: Connection;
        const context: HubLinkContext = { fleetId: binding.fleetId, owner: binding.owner, linkEpoch: binding.linkEpoch, features: new Set<string>(),
          current: () => this.current() && this.connections.get(binding.fleetId) === connection && this.options.pairing.bindingCurrent(binding.fleetId, binding.generation, binding.revocationVersion),
          authorizationVersion: binding.revocationVersion,
          currentAt: version => this.current() && this.connections.get(binding.fleetId) === connection && this.options.pairing.bindingCurrent(binding.fleetId, binding.generation, version) };
        const link = new HubSocket(ws, { current: context.current, parse: parseMemberFrame, encode: encodeServerFrame,
          receive: frame => this.receive(frame, connection, binding.revocationVersion), closed: code => {
            if (connection?.secretLink && this.options.secrets) {
              this.options.secrets.transfers.invalidate(connection.secretLink);
              this.options.secrets.closed(connection.secretLink);
            }
            for (const w of [...this.relocations.values()]) if (w.connection === connection) w.settle(null);   // #3429 B: its ack can no longer come
            clearTimeout(connection?.timer); if (this.connections.get(binding.fleetId) === connection) this.connections.delete(binding.fleetId);
            this.options.hold(binding.fleetId, code);
          }, failed: cause => { try { this.options.log?.("warn", "Hub member link frame refused", { fleetId: binding.fleetId, ...cause }); } catch { /* diagnostics only */ } } });
        connection = { link, context, ready: false, hello: false, headerFeatures: parseHubFeaturesHeader(req.headers[HUB_FEATURES_HEADER]), timer: setTimeout(() => link.end(), 5_000),
          binding: { generation: binding.generation, revocationVersion: binding.revocationVersion } }; connection.timer.unref();
        this.connections.set(binding.fleetId, connection);
      });
    } catch (error) {
      if (error instanceof HubProtocolError && error.code === "denied") this.denied(req, "member-link", "denied");
      // A pinned machine client can distinguish a refused saved credential from an outage. No private reason crosses.
      if (this.current() && !socket.destroyed && error instanceof HubProtocolError && error.code === "denied") {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n");
      } else socket.destroy();
    } finally { this.handshakes--; }
  }
  private async receive(frame: HubMemberFrame, connection: Connection, revocationVersion: number): Promise<void> {
    const { link, context } = connection; if (!context.current()) throw new HubProtocolError("stale");
    if (!connection.hello) {
      if (frame.type !== "hello" || frame.linkEpoch !== 0 || !frame.payload.supportedVersions.includes(1) || HUB_CAPABILITIES.some(c => !frame.payload.capabilities.includes(c))) throw new HubProtocolError("incompatible");
      connection.hello = true; clearTimeout(connection.timer);
      const offered = hubWelcomeCapabilities(this.options.capabilities ?? HUB_OPTIONAL_CAPABILITIES,frame.payload.capabilities), features = context.features as Set<string>;
      if (this.options.secrets && offered.includes("welcome-caps-v1") && frame.payload.capabilities.includes(HUB_SECRET_CAPABILITY)
          && offered.length < (frame.payload.capabilities.includes(HUB_WELCOME_WIDE_CAPABILITY) ? HUB_WELCOME_WIDE_MAX : HUB_WELCOME_MAX)) offered.push(HUB_SECRET_CAPABILITY);
      if(frame.payload.capabilities.includes("external-agent-v1") && offered.includes("welcome-caps-v1")
          && offered.length < (frame.payload.capabilities.includes(HUB_WELCOME_WIDE_CAPABILITY) ? HUB_WELCOME_WIDE_MAX : HUB_WELCOME_MAX))
        offered.push("external-agent-v1");
      for (const c of offered) if (frame.payload.capabilities.includes(c)) features.add(c);
      // M-5430: features past the full hello, only to a member that sent them and reads the wide welcome.
      if (offered.includes("welcome-caps-v1") && frame.payload.capabilities.includes("welcome-caps-v1") && frame.payload.capabilities.includes(HUB_WELCOME_WIDE_CAPABILITY))
        for (const c of this.options.headerFeatures ?? HUB_HEADER_FEATURES)
          if (connection.headerFeatures.includes(c) && offered.length < HUB_WELCOME_WIDE_MAX) { offered.push(c); features.add(c); }
      // This is a Hub-only receiver offer; it does not take a slot in a member hello.
      if(features.has(HUB_ROOM_ASK_CAPABILITY)&&offered.includes(HUB_ROOM_ANSWER_STATUS_CAPABILITY))features.add(HUB_ROOM_ANSWER_STATUS_CAPABILITY);
      if(features.has(HUB_ROOM_ANSWER_STATUS_CAPABILITY)&&offered.includes(HUB_ROOM_CANNOT_ANSWER_CAPABILITY))features.add(HUB_ROOM_CANNOT_ANSWER_CAPABILITY);
      if(features.has(HUB_ROOM_ASK_CAPABILITY)&&features.has(HUB_ROOM_REACT_CAPABILITY)&&offered.includes(HUB_ROOM_REACT_ACK_CAPABILITY))features.add(HUB_ROOM_REACT_ACK_CAPABILITY);
      if(features.has(HUB_ROOM_POST_CAPABILITY)&&offered.includes(HUB_ROOM_HISTORY_CAPABILITY))features.add(HUB_ROOM_HISTORY_CAPABILITY);
      if(features.has(HUB_ROOM_POST_CAPABILITY)&&offered.includes(HUB_ROOM_MEMBERS_CAPABILITY))features.add(HUB_ROOM_MEMBERS_CAPABILITY);
      connection.briefOffered=features.has("welcome-caps-v1")&&offered.includes(HUB_ROOM_BRIEF_CAPABILITY);
      connection.introOffered = features.has("welcome-caps-v1") && offered.includes(HUB_AGENT_INTRO_CAPABILITY);
      connection.picturesOffered = features.has("welcome-caps-v1") && offered.includes(HUB_AGENT_PICTURES_CAPABILITY);
      connection.charactersOffered = connection.picturesOffered && offered.includes(HUB_AGENT_CHARACTERS_CAPABILITY);
      connection.ownerOffered = features.has("welcome-caps-v1") && offered.includes(HUB_OWNER_MANAGE_CAPABILITY) && !!this.options.owner;
      if (features.has("welcome-caps-v1") && offered.includes(HUB_FLEET_INFO_CAPABILITY)) features.add(HUB_FLEET_INFO_CAPABILITY);
      if (features.has("welcome-caps-v1") && features.has(HUB_ROOM_ASK_CAPABILITY) && offered.includes(HUB_ROOM_CONTEXT_CAPABILITY)) features.add(HUB_ROOM_CONTEXT_CAPABILITY);
      if(features.has(HUB_ROOM_ASK_CAPABILITY)&&features.has("welcome-caps-v1")&&offered.includes(HUB_ROOM_MENTION_FEEDBACK_CAPABILITY))features.add(HUB_ROOM_MENTION_FEEDBACK_CAPABILITY);
      try { this.options.connected?.(context); } catch { warnFleetDiagnostics(this.options.log, context.fleetId, "connect"); }
      await link.send({ v: 1, type: "welcome", requestId: frame.requestId, linkEpoch: context.linkEpoch,
        payload: { selectedVersion: 1, hubId: this.options.hubId, fleetId: context.fleetId, linkEpoch: context.linkEpoch, revocationVersion,
          // Only to a member that asked: an older member's strict welcome schema refuses the field.
          ...(features.has("welcome-caps-v1") ? { capabilities: [...offered] } : {}),
          ...(features.has("external-addresses-v1") && this.options.externalAddresses ? { externalAddresses: this.options.externalAddresses } : {}),
          ...(features.has("welcome-caps-v1") && features.has(HUB_WEB_ORIGIN_CAPABILITY) && this.options.webOrigin ? { webOrigin: this.options.webOrigin(context.fleetId) } : {}) } }); return;
    }
    if (frame.type === "hello" || frame.linkEpoch !== context.linkEpoch) throw new HubProtocolError("stale");
    if (frame.type === "sharing-policy.wait" && !context.features.has(HUB_SHARING_WAIT_CAPABILITY)) throw new HubProtocolError("incompatible");
    if(frame.type==="receipt"){const needs=receiptReasonFeature(frame.payload.reasonCode);if(needs!==null&&!context.features.has(needs))throw new HubProtocolError("incompatible");}
    if(frame.type === "agent.intro"){
      if(!connection.introOffered)throw new HubProtocolError("incompatible");
      (context.features as Set<string>).add(HUB_AGENT_INTRO_CAPABILITY);
    }
    // M-3533 R2b: a pictures report is the member's opt-in, as a catalog is; a chunk only after one.
    if (frame.type === "agent.pictures") {
      if (!connection.picturesOffered) throw new HubProtocolError("incompatible");
      (context.features as Set<string>).add(HUB_AGENT_PICTURES_CAPABILITY);
      // M-3533 R2c: a member that took the offer may send its agents' characters in the report.
      if (connection.charactersOffered) (context.features as Set<string>).add(HUB_AGENT_CHARACTERS_CAPABILITY);
    }
    if (frame.type === "agent.picture" && !context.features.has(HUB_AGENT_PICTURES_CAPABILITY)) throw new HubProtocolError("incompatible");
    // S-345: agent-catalog-v1 is never offered, so a catalog report is always refused.
    if (frame.type === "agent.catalog") throw new HubProtocolError("incompatible");
    if(frame.type==="room.answer"&&frame.payload.notAnswered&&!context.features.has(frame.payload.notAnswered==="cannot-answer"?HUB_ROOM_CANNOT_ANSWER_CAPABILITY:HUB_ROOM_ANSWER_STATUS_CAPABILITY))throw new HubProtocolError("incompatible");
    if(frame.type==="room.history"&&!context.features.has(HUB_ROOM_HISTORY_CAPABILITY))throw new HubProtocolError("incompatible");
    if(frame.type==="room.members"&&frame.payload.v2&&!context.features.has(HUB_ROOM_MEMBERS_CAPABILITY))throw new HubProtocolError("incompatible");
    if(frame.type==="room.context-state"&&frame.payload.brief){
      if(!connection.briefOffered||!context.features.has(HUB_ROOM_CONTEXT_CAPABILITY))throw new HubProtocolError("incompatible");
      (context.features as Set<string>).add(HUB_ROOM_BRIEF_CAPABILITY);
    }
    if ((frame.type === "room.context-state" || frame.type === "room.context-input") && !context.features.has(HUB_ROOM_CONTEXT_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "question.close" && !context.features.has(HUB_QUESTION_CLOSE_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (!connection.ready && !["fleet.info", "exposure.snapshot", "reconcile", "error"].includes(frame.type)) throw new HubProtocolError("unavailable");
    if (frame.type === "secret.ready" || frame.type === "secret.result") {
      const secrets = this.options.secrets;
      if (!secrets || !context.features.has(HUB_SECRET_CAPABILITY)) throw new HubProtocolError("incompatible");
      if (frame.type === "secret.result") {
        if (!connection.secretLink) throw new HubProtocolError("stale");
        secrets.transfers.acknowledge(connection.secretLink, frame.requestId, frame.payload);
        return;
      }
      if (connection.secretLink) throw new HubProtocolError("stale");
      // Anchor issued times to this Fleet's clock. The ready frame's transit
      // time consumes part of the TTL rather than extending the replay window.
      const sender: SecretLink = {
        clockOffsetMs: frame.payload.now - Date.now(),
        generation: frame.payload.generation, fleet: context.fleetId, current: () => link.current(),
        send: (requestId, payload) => link.send({ v: 1, type: "secret.request", linkEpoch: context.linkEpoch, requestId, payload }),
      };
      connection.secretLink = sender;
      secrets.connected(sender, payload => link.send({ v: 1, type: "secret.sync", linkEpoch: context.linkEpoch, requestId: randomUUID(), payload }));
      return;
    }
    if (frame.type === "owner.request") {
      // M-4183: the member's first owner call is its opt-in. Calls run beside the link's ordered frames (a group grant can
      // wait on the directory), so they never hold up answers or receipts; each answers on its own request id.
      if (!connection.ownerOffered || !this.options.owner) throw new HubProtocolError("incompatible");
      (context.features as Set<string>).add(HUB_OWNER_MANAGE_CAPABILITY);
      const reply = (payload: HubOwnerResult): HubServerFrame => ({ v: 1, type: "owner.result", requestId: frame.requestId, linkEpoch: context.linkEpoch, payload });
      if ((connection.ownerInFlight ?? 0) >= OWNER_IN_FLIGHT) { await link.send(reply({ ok: false, code: "limited", retryable: true })); return; }
      connection.ownerInFlight = (connection.ownerInFlight ?? 0) + 1;
      const owner = this.options.owner, request = frame.payload;
      void (async () => {
        let out: HubOwnerOutcome;
        try { out = await owner(request, context); }
        catch (error) {
          try { this.options.log?.("warn", "Hub owner call failed", { fleetId: context.fleetId, op: request.op, error: error instanceof Error ? error.constructor.name : typeof error }); } catch { /* diagnostics only */ }
          out = { result: { ok: false, code: "unavailable", retryable: true } };
        } finally { connection.ownerInFlight = Math.max(0, (connection.ownerInFlight ?? 1) - 1); }
        try {
          // Every other frame on this link stays fenced by the admitted version; only this exact acknowledgment may use the
          // version its own transition committed (admitted + 1), and only on this very connection.
          const ack = out.acknowledgeAt, base = context.authorizationVersion, at = context.currentAt;
          const own = ack !== undefined && base !== undefined && at && ack === base + 1 ? () => at(ack) : undefined;
          if (own ? own() : context.current()) {
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([link.send(reply(out.result), own).catch(() => {}), new Promise<void>(resolve => { timer = setTimeout(resolve, 1_000); timer.unref?.(); })]);
            clearTimeout(timer);
          }
        } finally { try { out.after?.(); } catch { /* the refresh owns its own failure */ } }
      })();
      return;
    }
    if (frame.type === "fleet.info" || frame.type === "fleet.recommendation-ack") {
      // A diagnostic refusal or failed write never changes the link's authority or availability.
      try {
        if (!context.features.has(HUB_FLEET_INFO_CAPABILITY)) throw new HubProtocolError("incompatible");
        if (frame.type === "fleet.info" && frame.payload.ownerManage && !connection.ownerOffered) throw new HubProtocolError("incompatible");
        if (frame.type === "fleet.info" && frame.payload.updatesAllowed !== undefined && !context.features.has(HUB_FLEET_UPDATE_CAPABILITY)) throw new HubProtocolError("incompatible");
        if (frame.type === "fleet.info" && frame.payload.recommendations && this.options.capabilities?.includes(HUB_RECOMMENDATION_CAPABILITY)) (context.features as Set<string>).add(HUB_RECOMMENDATION_CAPABILITY);
        if (frame.type === "fleet.recommendation-ack" && !context.features.has(HUB_RECOMMENDATION_CAPABILITY)) throw new HubProtocolError("incompatible");
        await this.options.receive(frame, context);
      } catch { warnFleetDiagnostics(this.options.log, context.fleetId, "report"); }
      return;
    }
    if (frame.type === "fleet.update-status") {
      if (!context.features.has(HUB_FLEET_UPDATE_CAPABILITY)) return;
      try { await this.options.receive(frame, context); }
      catch { warnFleetDiagnostics(this.options.log, context.fleetId, "report"); }
      return;
    }
    if (frame.type === "member.leave") {
      if (!context.features.has("member-leave-v1") || !context.features.has("welcome-caps-v1")) throw new HubProtocolError("incompatible");
      this.options.pairing.leave(context, frame.requestId); return;
    }
    if (frame.type === "exposure.quota" && (!context.features.has("quota-band-v1") || !context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if ((frame.type === "room.answer" || frame.type === "agent.state") && (!context.features.has(HUB_ROOM_ASK_CAPABILITY) || !context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if (frame.type === "room.answer" && frame.payload.buttons && !context.features.has(HUB_ROOM_BUTTONS_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "room.react" && frame.payload.acknowledge && !context.features.has(HUB_ROOM_REACT_ACK_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "room.react" && (!context.features.has(HUB_ROOM_REACT_CAPABILITY) || !context.features.has(HUB_ROOM_ASK_CAPABILITY) || !context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if (frame.type === "room.post" && (frame.payload.direct ? !context.features.has(HUB_DIRECT_POST_CAPABILITY) : frame.payload.attachments && !context.features.has(HUB_ROOM_POST_FILES_CAPABILITY))) throw new HubProtocolError("incompatible");
    if ((frame.type === "room.history" || frame.type === "room.list" || frame.type === "room.post" || frame.type === "room.members" || frame.type === "people.search" || frame.type === "room.post-answer-ack") && (!context.features.has(HUB_ROOM_POST_CAPABILITY) || !context.features.has(HUB_ROOM_ASK_CAPABILITY) || !context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if (frame.type === "relocate.ack") {
      if (!context.features.has(HUB_MEMBER_RELOCATION_CAPABILITY) || !context.features.has("welcome-caps-v1")) throw new HubProtocolError("incompatible");
      // Only the exact relocation sent on this very link and epoch; late, foreign or mismatched acks are ignored.
      const waiting = this.relocations.get(frame.requestId);
      if (waiting && waiting.connection === connection && waiting.fleetId === context.fleetId && waiting.linkEpoch === context.linkEpoch
        && waiting.digest === frame.payload.digest && waiting.revision === frame.payload.revision && context.current())
        waiting.settle({ fleetId: context.fleetId, linkEpoch: context.linkEpoch, digest: frame.payload.digest, revision: frame.payload.revision, link: connection });
      return;
    }
    if (frame.type === "pairing.notice-review-ack" && !context.features.has(HUB_PAIRING_NOTICE_REVIEW_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "pairing.notice-ack" && (!context.features.has("pairing-notices-v1") || !context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if (frame.type === "exposure.snapshot" && frame.payload.exposures.some(e => e.fleetId !== context.fleetId || personKeyString(e.owner) !== personKeyString(context.owner))) throw new HubProtocolError("denied");
    let result: HubServerFrame | void;
    try { result = await this.options.receive(frame, context); }
    catch (error) {
      // Only a valid snapshot's classified policy refusal is application feedback.
      // Foreign/malformed/stale consent, credential refusal and failed writes still close the link.
      if (frame.type !== "exposure.snapshot" || !(error instanceof HubPublicationRefusal)) throw error;
      result = { v: 1, type: "error", requestId: frame.requestId, linkEpoch: context.linkEpoch,
        payload: { code: error.code, retryable: error.code === "unavailable" } };
    }
    if (!context.current()) return;
    if (result) {
      if (result.requestId !== frame.requestId || result.linkEpoch !== context.linkEpoch) throw new HubProtocolError("invalid");
      await link.send(result);
      if (frame.type === "reconcile" && result.type === "reconcile" && !result.payload.more) {
        connection.ready = true;
        try { this.options.ready?.(context); } catch { warnFleetDiagnostics(this.options.log, context.fleetId, "report"); }
      }
    }
  }
  async send(fleetId: string, frame: HubServerFrame): Promise<void> {
    if (frame.type === "secret.sync" || frame.type === "secret.request") throw new HubProtocolError("incompatible");
    const connection = this.connections.get(fleetId);
    if (!connection?.ready || !connection.context.current() || frame.linkEpoch !== connection.context.linkEpoch
      || frame.type === "welcome" || frame.type === "question" && (frame.payload.identity.destinationFleetId !== fleetId || frame.payload.identity.issuer !== this.options.hubId)) throw new HubProtocolError("unavailable");
    if (frame.type === "question.close-result" && !connection.context.features.has(HUB_QUESTION_CLOSE_CAPABILITY)) throw new HubProtocolError("incompatible");
    if ((frame.type === "fleet.update" || frame.type === "fleet.update-cancel" || frame.type === "fleet.update-status-ack") && !connection.context.features.has(HUB_FLEET_UPDATE_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "fleet.recommendation" && !connection.context.features.has(HUB_RECOMMENDATION_CAPABILITY)) throw new HubProtocolError("incompatible");
    if(frame.type === "agent.intro-result" && !connection.context.features.has(HUB_AGENT_INTRO_CAPABILITY))throw new HubProtocolError("incompatible");
    if (frame.type === "owner.result") throw new HubProtocolError("incompatible");   // only ever the reply to the member's own call
    if ((frame.type === "agent.pictures-result" || frame.type === "agent.picture-result") && !connection.context.features.has(HUB_AGENT_PICTURES_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "agent.catalog-refresh" && !connection.context.features.has(HUB_AGENT_CATALOG_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "pairing.notice" && (!connection.context.features.has("pairing-notices-v1") || !connection.context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if (frame.type === "pairing.notice-v2" && (!connection.context.features.has("pairing-notices-v2") || !connection.context.features.has("pairing-notices-v1") || !connection.context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if (frame.type === "pairing.notice-reviewed" && !connection.context.features.has(HUB_PAIRING_NOTICE_REVIEW_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "access.pending" && !connection.context.features.has(HUB_ACCESS_NOTICE_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "room.unanswered" && !connection.context.features.has(HUB_ROOM_UNANSWERED_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "hub.restarting" && !connection.context.features.has(HUB_RESTART_NOTICE_CAPABILITY)) throw new HubProtocolError("incompatible");
    if (frame.type === "question.withdraw" && !connection.context.features.has(HUB_QUESTION_WITHDRAW_CAPABILITY)) throw new HubProtocolError("incompatible");   // M-4399
    if (frame.type === "pairing.notice-v3" && (!connection.context.features.has("pairing-notices-v3") || !connection.context.features.has("pairing-notices-v1") || !connection.context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if ((frame.type === "room.ask" || frame.type === "room.answer-ack") && (!connection.context.features.has(HUB_ROOM_ASK_CAPABILITY) || !connection.context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    if(!connection.context.features.has(HUB_DIRECT_POST_CAPABILITY)&&((frame.type==="room.list-result"&&frame.payload.ok&&frame.payload.rooms.some(r=>r.kind))||(frame.type==="room.post-result"&&frame.payload.message)))throw new HubProtocolError("incompatible");
    if(frame.type==="room.history-result"&&!connection.context.features.has(HUB_ROOM_HISTORY_CAPABILITY))throw new HubProtocolError("incompatible");
    if ((frame.type === "room.history-result" || frame.type === "room.list-result" || frame.type === "room.post-result" || frame.type === "room.members-result" || frame.type === "people.search-result" || frame.type === "room.post-answer") && (!connection.context.features.has(HUB_ROOM_POST_CAPABILITY) || !connection.context.features.has(HUB_ROOM_ASK_CAPABILITY) || !connection.context.features.has("welcome-caps-v1"))) throw new HubProtocolError("incompatible");
    await connection.link.send(frame);
  }
  /**
   * M-3887 S3: tell every ready, current link that offered hub-restart-notice-v1 that this Hub is about to restart for an
   * update. Best effort and bounded: each send is awaited up to `waitMs` in total, so the update is never held by a slow
   * member. Answers how many links were sent the notice.
   */
  async announceRestart(payload: { version: string; expectedBy: number }, waitMs = 1_000): Promise<number> {
    const sends: Promise<boolean>[] = [];
    for (const connection of [...this.connections.values()]) {
      if (!connection.ready || !connection.context.current() || !connection.context.features.has(HUB_RESTART_NOTICE_CAPABILITY)) continue;
      sends.push(connection.link.send({ v: 1, type: "hub.restarting", requestId: randomUUID(), linkEpoch: connection.context.linkEpoch,
        payload: { version: payload.version, expectedBy: payload.expectedBy } }).then(() => true, () => false));
    }
    if (!sends.length) return 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean[]>(resolve => { timer = setTimeout(() => resolve([]), waitMs); timer.unref?.(); });
    const done = await Promise.race([Promise.all(sends), timeout]);
    clearTimeout(timer);
    return done.filter(Boolean).length;
  }
  /**
   * #3429 B: send one relocation (already signed for this Fleet) on its current ready link and wait — until `deadline`,
   * a shared one for the whole attempt — for the ack of exactly it on that same link and epoch. Null: no such link, the
   * feature not on, the link gone, or no ack in time. The proof names the link object, so the decision can recheck it.
   */
  relocate(fleetId: string, statement: HubRelocation, digest: string, deadline: number): Promise<HubRelocationAck | null> {
    const connection = this.connections.get(fleetId);
    if (!connection?.ready || !connection.context.current() || !connection.context.features.has(HUB_MEMBER_RELOCATION_CAPABILITY)
      || !connection.context.features.has("welcome-caps-v1")) return Promise.resolve(null);
    const requestId = randomUUID(), linkEpoch = connection.context.linkEpoch;
    return new Promise<HubRelocationAck | null>((resolve) => {
      let done = false;
      const timer = setTimeout(() => settle(null), Math.max(0, deadline - Date.now())); timer.unref?.();
      const settle = (proof: HubRelocationAck | null) => { if (done) return; done = true; clearTimeout(timer); this.relocations.delete(requestId); resolve(proof); };
      this.relocations.set(requestId, { fleetId, connection, linkEpoch, digest, revision: statement.revision, settle });
      connection.link.send({ v: 1, type: "relocate", requestId, linkEpoch, payload: statement }).catch(() => settle(null));
    });
  }
  /**
   * #3429 B: is this ack's link still the Fleet's current, ready one (the decision's recheck)? `advanced`: how many
   * authorization versions the caller's own uncommitted decision has already published (the member-address decision
   * advances it by exactly one, and rechecks after its audit with 1) — any other change still fails. With an advance,
   * the Hub's liveness is not consulted (it already reflects that same decision's head move); the server must not be
   * stopped, and the link and its exact transport row must be the ones the ack was proven on.
   */
  relocationLinkCurrent(proof: HubRelocationAck, advanced = 0): boolean {
    const connection = this.connections.get(proof.fleetId);
    // The socket itself must still be open: a CLOSING/ended link can keep its map entry until its close event runs.
    if (!connection || connection !== proof.link || !connection.ready || !connection.link.open() || connection.context.linkEpoch !== proof.linkEpoch || this.stopped) return false;
    return advanced === 0 ? this.current() && connection.context.current()
      : this.options.pairing.bindingRow(proof.fleetId, connection.binding.generation, connection.binding.revocationVersion + advanced);
  }
  /** The enabled optional features of a fleet's ready link, or null while it has none. */
  features(fleetId: string): ReadonlySet<string> | null {
    const connection = this.connections.get(fleetId);
    return connection?.ready && connection.context.current() ? connection.context.features : null;
  }
  /** After a committed authorization-version change: reconnect, without retiring the member or stopping the listener. */
  refreshAuthorization(): void {
    const captured = [...this.connections.values()];
    for (const connection of captured) connection.link.end("unavailable");
  }
  fenceFleet(fleetId: string, reason: "replaced" | "revoked" = "replaced"): void { this.connections.get(fleetId)?.link.retire(reason); }
  fence(): void { this.stopped = true; for (const connection of [...this.connections.values()]) connection.link.end(); for (const socket of this.sockets) socket.destroy(); }
  async close(): Promise<void> {
    this.fence(); const server = this.server, wss = this.wss; this.server = null; this.wss = null;
    wss?.close(); if (server) await new Promise<void>((resolve, reject) => server.close(error => error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
  }
}
