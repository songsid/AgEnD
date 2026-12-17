/** #5369. Named-link transport for personal assistant reply notices and opt-in #5422 message transport. */
import { attachments, FleetMailbox, Occupied, type Send } from "./connect/assistant-mailbox.js";
import { occupiedMessage } from "./connect/assistant-occupied.js";
import { decodeMessage, encodeMessage, MAX_MESSAGE_FRAME, MESSAGE_PROTOCOL, type AssistantMailbox, type AssistantRequest } from "./connect/assistant-messages.js";
import { assistantLog, type AssistantLog, type AssistantReason } from "./connect/diagnostics.js";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import type { OwnerAppService } from "./connect/protocol.js";
import type { DeliverVia } from "./connect/service.js";
import { answerMuseDoor, MAX_BODY, MUSE_DOOR_DEFAULT_AGENT, museDoorOrigin, checkMuseDoorCall, museDoorAuthority, museDoorBearer } from "./muse-door.js";
import { MuseDoorTokens, type MuseDoorTokenRecord } from "./muse-door-tokens.js";
import { INBOX_PAGE, MuseDoorInbox, type InboxPosition } from "./muse-door-inbox.js";
import { readBoundedWebBody } from "./web-body.js";
import type { WebChatMessage } from "./web-chat-history.js";

export const ASSISTANT_PROTOCOL = "agend.events.v1";
const maxFrame = 8192;
const selection = z.union([
  z.strictObject({ mode: z.literal("messages") }),
  z.strictObject({ agents: z.array(z.string().min(1).max(128)).min(1).max(64) }),
]);
const resume = z.strictObject({ type: z.literal("resume"), epoch: z.uuid(), after: z.number().int().nonnegative() });
const ack = z.strictObject({ type: z.literal("ack"), epoch: z.uuid(), through: z.number().int().nonnegative() });
interface Link { exposureId: string; isCurrent(): boolean }
interface Grant extends InboxPosition { mailbox?: AssistantMailbox; token: string; agents: string[]; expires: number; link: Link }
const toolRequest = z.strictObject({
  jsonrpc: z.literal("2.0"), id: z.uuid(), method: z.enum(["tools/list", "tools/call"]), params: z.unknown().optional(),
});
interface Session {
  tool?: AbortController;
  receiving?: boolean;
  connection: number; reason?: AssistantReason;
  // At most INBOX_PAGE entries. A cumulative ack can cover several agents.
  pending: Map<number, string>;
  ws: WebSocket; grant: Grant; started: number; resumed: boolean;
  sent: number; acknowledged: number; dirty: boolean;
  window: number; received: number; emitted: number;
  lastPing: number; awaitingPong: boolean;
}
// The setup host reaches this module through public-link validation. Keep
// the dependency on the running Fleet behind these injected operations.
interface ToolHost {
  museDoorDefaultAgent(): string | null;
  museDoorService(tokenId: string, liveTokenIds: () => ReadonlySet<string>, via: DeliverVia): Promise<OwnerAppService | null>;
  museDoorStartAgent(tokenId: string, person: string, via: Omit<DeliverVia, "authorityCurrent">,
    args: unknown, current: () => boolean): Promise<unknown>;
}
interface Host {
  tools?: ToolHost;
  enableMailbox?: boolean;
  dispatch?: (owner: MuseDoorTokenRecord, request: AssistantRequest, current: () => boolean) => ReturnType<AssistantMailbox["receive"]>;
  uploadLimits?: () => import("./web-upload.js").UploadLimits;
  mailbox?: AssistantMailbox;
  assistantLogger?: AssistantLog;
  home: string;
  owned(): ReadonlySet<string>;
  bindingOk(record: MuseDoorTokenRecord): boolean;
}
function respond(res: ServerResponse, status: number, body: object = {}) {
  if (res.destroyed) return;
  res.writeHead(status, { "Cache-Control": "no-store", "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export class MuseDoorStream {
  private readonly tokens: MuseDoorTokens;
  private journal?: MuseDoorInbox;
  private get inbox() {
    if (this.closed) throw new Error("inbox-unavailable");
    return this.journal ??= new MuseDoorInbox(this.host.home);
  }
  private readonly tickets = new Map<string, Grant>();
  private readonly sessions = new Set<Session>();
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: maxFrame, perMessageDeflate: false });
  // Keep the original 8 KiB wire limit even for fragmented legacy frames.
  private readonly messages = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_FRAME, perMessageDeflate: false });
  private timer?: NodeJS.Timeout;
  private closed = false;
  private nextConnection = 0;

  private readonly fleetMailbox?: FleetMailbox;
  private get mailbox() { return this.fleetMailbox ?? this.host.mailbox; }
  enqueue(message: Omit<Send, "files">, root: string | null, paths: string[], restricted: boolean) {
    if (!this.fleetMailbox || this.closed || (paths.length && !root)) return { status: "unavailable" };
    const files = paths.length ? attachments(root!, paths, restricted, this.host.uploadLimits?.()) : [];
    const receipt = this.fleetMailbox.enqueue({ ...message, files });
    if (!receipt.duplicate) {
      assistantLog(this.host.assistantLogger, "queued", { agent: message.sender, seq: receipt.seq,
        bytes: files.reduce((n, f) => n + f.data.length, 0) });
      this.messagesChanged();
    }
    return { status: "queued", ...receipt };
  }

  constructor(private readonly host: Host) {
    this.tokens = new MuseDoorTokens(host.home);
    if (host.enableMailbox) this.fleetMailbox = new FleetMailbox(host.home,
      id => !!museDoorAuthority(this.tokens, id, host.bindingOk), Date.now,
      id => !this.tokens.list().some(record => record.id === id && !record.revokedAt));
    if (this.fleetMailbox) this.fleetMailbox.dispatch = async (id, request, current) => {
      const owner = museDoorAuthority(this.tokens, id, host.bindingOk);
      if (!owner || !host.dispatch || !current()) return "refused";
      const outcome = await host.dispatch(owner, request, current).catch(() => "uncertain" as const);
      assistantLog(host.assistantLogger, "request", { outcome, bytes: request.files.reduce((n, f) => n + f.data.length, 0) });
      return outcome;
    };
  }

  private prune() {
    const live = new Set(this.tokens.list().filter(t => !t.revokedAt && this.host.bindingOk(t)).map(t => t.id));
    this.inbox.prune(live, this.host.owned());
  }

  async ticket(req: IncomingMessage, res: ServerResponse, link: Link) {
    const refuse = (status: number, reason: AssistantReason) => {
      assistantLog(this.host.assistantLogger, "ticket", { outcome: "refused", reason });
      respond(res, status);
    };
    try {
      const bearer = museDoorBearer(req.headers.authorization);
      const current = () => !this.closed && link.isCurrent() &&
        checkMuseDoorCall(this.tokens, bearer, null, this.host.bindingOk);
      const owner = current();
      if (!owner) return refuse(401, "auth");
      let input;
      try { input = selection.parse(JSON.parse((await readBoundedWebBody(req, maxFrame)).toString("utf8"))); }
      catch { return refuse(400, "body"); }
      if (res.destroyed) return refuse(400, "closed");
      const checked = current();
      if (!checked || checked.id !== owner.id) return refuse(401, "changed");
      const owned = this.host.owned();
      const mailbox = "mode" in input ? this.mailbox : undefined;
      if ("mode" in input && !mailbox) return refuse(400, "unavailable");
      const agents = "agents" in input ? input.agents : [];
      if (new Set(agents).size !== agents.length || agents.some(a => !owned.has(a))) return refuse(400, "selection");
      this.expireTickets();
      if (this.tickets.size >= 64 || [...this.tickets.values()].filter(t => t.token === owner.id).length >= 4)
        return refuse(429, "limit");
      if (!mailbox) this.prune();
      const { epoch, after } = mailbox ? mailbox.position(owner.id) : this.inbox.select(owner.id, agents, owned);
      this.drop(g => !!g.mailbox === !!mailbox && g.token === owner.id && g.epoch !== epoch, "subscription");
      const ticket = randomBytes(32).toString("hex");
      this.tokens.markUsed(owner.id);
      this.tickets.set(ticket, { epoch, after, token: owner.id, agents, mailbox, link, expires: Date.now() + 60_000 });
      this.arm();
      assistantLog(this.host.assistantLogger, "ticket", { outcome: "granted", reason: "authorized", epoch });
      respond(res, 200, { ticket, epoch, after, expires_in: 60 });
    } catch (err) {
      if (err instanceof Occupied) {
        assistantLog(this.host.assistantLogger, "ticket", { outcome: "refused", reason: "limit" });
        return respond(res, 409, { error: "occupied", message: occupiedMessage() });
      }
      refuse(503, "unavailable");
    }
  }

  private valid(g: Grant) {
    if (this.closed || !g.link.isCurrent() || !museDoorAuthority(this.tokens, g.token, this.host.bindingOk)) return false;
    if (g.mailbox) return this.mailbox === g.mailbox;
    const owned = this.host.owned();
    return g.agents.every(a => owned.has(a));
  }

  /** Same dispatcher, per-token retries and approval rules as POST /mcp/fleet.
   * The caller never supplies an identity. Recheck after every async boundary. */
  private async callTool(s: Session, frame: z.infer<typeof toolRequest>, signal: AbortSignal) {
    const { tools, bindingOk } = this.host;
    const id = s.grant.token, tokens = this.tokens;
    const current = () => !signal.aborted && !s.reason && s.ws.readyState === WebSocket.OPEN && this.valid(s.grant);
    const record = museDoorAuthority(tokens, id, bindingOk);
    if (!tools || !record || !current()) return this.stop(s, "invalidated");
    const via = museDoorOrigin(record, () => !!museDoorAuthority(tokens, id, bindingOk));
    const live = () => new Set(tokens.list().filter(t => t.revokedAt === null).map(t => t.id));
    const service = await tools.museDoorService(id, live, via);
    if (!current()) return this.stop(s, "invalidated");
    if (!service) return this.stop(s, "unavailable");
    try { tokens.markUsed(id); } catch { /* Last use is advisory. */ }
    const answer = await answerMuseDoor(service, { record, current, signal,
      startAgent: (args, valid) => tools.museDoorStartAgent(id, record.personLabel,
        { user: via.user, userId: via.userId, source: via.source }, args, valid),
    }, frame, tools.museDoorDefaultAgent() ?? MUSE_DOOR_DEFAULT_AGENT);
    if (!current() || !answer) return this.stop(s, "invalidated");
    const json = JSON.stringify(answer);
    if (Buffer.byteLength(json) > MAX_MESSAGE_FRAME || s.ws.bufferedAmount > 256 * 1024) return this.stop(s, "backpressure");
    s.ws.send(json);
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, exposureId: string) {
    const refuse = (reason: AssistantReason) => {
      assistantLog(this.host.assistantLogger, "connect", { outcome: "refused", reason });
      return socket.destroy();
    };
    const key = museDoorBearer(req.headers.authorization);
    const grant = key && this.tickets.get(key);
    if (!grant || !key) return refuse("ticket");
    this.tickets.delete(key);
    if (grant.link.exposureId !== exposureId) return refuse("gateway");
    if (grant.expires <= Date.now()) return refuse("expired");
    if (!this.valid(grant)) return refuse("invalidated");
    if (req.headers["sec-websocket-protocol"] !== (grant.mailbox ? MESSAGE_PROTOCOL : ASSISTANT_PROTOCOL)) return refuse("protocol");
    if (this.sessions.size >= 8
      || [...this.sessions].filter(s => s.grant.token === grant.token).length >= 2) return refuse("limit");
    const server = grant.mailbox ? this.messages : this.server;
    server.handleUpgrade(req, socket, head, ws => {
      const now = Date.now();
      const s: Session = { ws, grant, connection: ++this.nextConnection, pending: new Map(), started: now, resumed: false, sent: 0, acknowledged: 0, dirty: true,
        window: now, received: 0, emitted: 0, lastPing: now, awaitingPong: false };
      this.sessions.add(s);
      const { connection } = s;
      assistantLog(this.host.assistantLogger, "connect", { connection, epoch: grant.epoch, outcome: "granted", reason: "authorized" });
      ws.on("close", () => {
        s.tool?.abort();
        this.sessions.delete(s);
        assistantLog(this.host.assistantLogger, "disconnect", { connection, epoch: grant.epoch, reason: s.reason ?? "peer" });
      });
      ws.on("error", () => this.stop(s, "socket"));
      ws.on("pong", data => { if (data.toString() === String(s.lastPing)) s.awaitingPong = false; });
      ws.on("message", (data, binary) => {
        try {
          if (s.reason || ws.readyState !== WebSocket.OPEN) return;
          if (++s.received > 32) return this.stop(s, "limit");
          if (!this.valid(grant)) return this.stop(s, "invalidated");
          if (!Buffer.isBuffer(data)) return this.stop(s, "protocol");
          if (binary) {
            if (!grant.mailbox || !s.resumed || s.receiving) return this.stop(s, "protocol");
            const request = decodeMessage(data, "request");
            s.receiving = true;
            const current = () => !s.reason && ws.readyState === WebSocket.OPEN && this.valid(grant);
            void grant.mailbox.receive(grant.token, request, current).then(outcome => {
              s.receiving = false;
              if (!current()) return this.stop(s, "invalidated");
              ws.send(JSON.stringify({ type: "result", id: request.id, outcome }));
            }).catch(() => this.stop(s, "unavailable"));
            return;
          }
          const canCall = grant.mailbox && s.resumed && this.host.tools;
          if (data.length > (canCall ? MAX_BODY : maxFrame)) return this.stop(s, "limit");
          const frame = JSON.parse(data.toString());
          if (canCall && frame?.jsonrpc !== undefined) {
            if (s.receiving) return this.stop(s, "protocol");
            const request = toolRequest.parse(frame);
            s.receiving = true;
            s.tool = new AbortController();
            void this.callTool(s, request, s.tool.signal).catch(() => this.stop(s, "unavailable"))
              .finally(() => { s.receiving = false; s.tool = undefined; });
            return;
          }
          if (data.length > maxFrame) return this.stop(s, "limit");
          if (!s.resumed) {
            const cursor = resume.parse(frame);
            assistantLog(this.host.assistantLogger, "replay", { connection, epoch: cursor.epoch, after: cursor.after });
            s.sent = s.acknowledged = cursor.after;
            this.drain(s, cursor.epoch);
          } else {
            const receipt = ack.parse(frame);
            if (receipt.epoch !== grant.epoch || receipt.through < s.acknowledged || receipt.through > s.sent)
              return this.stop(s, "invalid_ack");
            if (grant.mailbox && receipt.through > s.acknowledged)
              grant.mailbox.acknowledge(grant.token, { epoch: receipt.epoch, after: receipt.through });
            for (const [seq, agent] of s.pending) {
              if (seq > receipt.through) break;
              s.pending.delete(seq);
              assistantLog(this.host.assistantLogger, "acked", { connection, epoch: grant.epoch, agent, seq });
            }
            s.acknowledged = receipt.through;
            this.drain(s);
          }
        } catch { this.stop(s, "protocol"); }
      });
      this.arm();
    });
  }

  private stop(s: Session, reason: AssistantReason) {
    s.reason ??= reason;
    s.tool?.abort();
    s.ws.terminate();
  }

  private drain(s: Session, epoch = s.grant.epoch) {
    if (s.ws.readyState !== WebSocket.OPEN || !s.dirty || s.sent - s.acknowledged >= INBOX_PAGE || s.emitted >= 10) return;
    const { mailbox, token } = s.grant;
    if (mailbox && s.pending.size) return;
    const cursor = { epoch, after: s.sent };
    const page = mailbox ? mailbox.next(token, cursor, s.grant.epoch) : this.inbox.replay(token, cursor, this.host.owned());
    if (page.type === "gap" || page.epoch !== epoch) {
      s.reason = "gap";
      assistantLog(this.host.assistantLogger, "gap", { connection: s.connection, epoch: page.epoch,
        after: s.sent, oldest: page.oldest, high: page.high });
      s.ws.send(JSON.stringify({ type: "gap", epoch: page.epoch, oldest: page.oldest, high: page.high }));
      s.ws.close(1000);
      return;
    }
    if (page.epoch !== s.grant.epoch) return this.stop(s, "subscription");
    if (!s.resumed) {
      s.resumed = true;
      s.ws.send(JSON.stringify({ type: "ready", epoch, oldest: page.oldest, high: page.high }));
    }
    if (!("events" in page)) {
      const item = page.delivery;
      if (item) {
        if (item.epoch !== epoch || item.seq !== s.sent + 1 || item.seq > page.high) return this.stop(s, "protocol");
        if (s.ws.bufferedAmount > 256 * 1024) return this.stop(s, "backpressure");
        s.ws.send(encodeMessage(item));
        s.pending.set(item.seq, item.sender);
        s.sent = item.seq;
        s.emitted++;
        assistantLog(this.host.assistantLogger, "sent", { connection: s.connection, epoch, agent: item.sender, seq: item.seq });
      }
      s.dirty = s.sent < page.high;
      return;
    }
    for (const event of page.events) {
      if (s.emitted >= 10 || s.sent - s.acknowledged >= INBOX_PAGE) break;
      if (s.ws.bufferedAmount > 256 * 1024) return this.stop(s, "backpressure");
      s.ws.send(JSON.stringify({ type: "event", epoch, ...event }));
      s.pending.set(event.seq, event.agent);
      assistantLog(this.host.assistantLogger, "sent", { connection: s.connection, epoch, agent: event.agent, seq: event.seq });
      s.sent = event.seq;
      s.emitted++;
    }
    s.dirty = s.sent < page.high;
  }

  /** Called after committing an explicitly addressed message, never for a chat reply. */
  messagesChanged() {
    for (const s of this.sessions) {
      if (!s.grant.mailbox) continue;
      s.dirty = true;
      if (s.resumed) this.flush(s);
    }
  }

  record(row: WebChatMessage) {
    if (!this.journal) this.prune();
    const changed = this.inbox.record("fleet", row, this.host.owned(), (epoch, seq) =>
      assistantLog(this.host.assistantLogger, "queued", { epoch, seq, agent: row.instance }));
    for (const s of this.sessions) {
      if (s.grant.mailbox || !changed.includes(s.grant.token)) continue;
      s.dirty = true;
      if (s.resumed) this.flush(s);
    }
  }

  private flush(s: Session) {
    try {
      if (!this.valid(s.grant)) return this.stop(s, "invalidated");
      if (s.resumed) this.drain(s);
    } catch { this.stop(s, "unavailable"); }
  }

  private expireTickets() {
    for (const [key, grant] of this.tickets) if (grant.expires <= Date.now()) this.tickets.delete(key);
  }

  private arm() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.expireTickets();
      const now = Date.now();
      for (const s of this.sessions) {
        if (s.ws.readyState !== WebSocket.OPEN) { this.stop(s, "peer"); continue; }
        if (!s.resumed && now - s.started >= 5000) { this.stop(s, "resume_timeout"); continue; }
        if (s.awaitingPong && now - s.lastPing >= 10_000) { this.stop(s, "pong_timeout"); continue; }
        if (now - s.lastPing >= 20_000) {
          s.lastPing = now;
          s.awaitingPong = true;
          s.ws.ping(String(now));
        }
        if (now - s.window >= 1000) { s.window = now; s.emitted = s.received = 0; }
        this.flush(s);
      }
      if (!this.sessions.size && !this.tickets.size) { clearInterval(this.timer); this.timer = undefined; }
    }, 1000);
    this.timer.unref();
  }

  private drop(match: (g: Grant) => boolean, reason: AssistantReason) {
    for (const [key, grant] of this.tickets) if (match(grant)) this.tickets.delete(key);
    for (const s of this.sessions) if (match(s.grant)) this.stop(s, reason);
  }

  revoke(token: string) {
    this.drop(g => g.token === token, "revoked");
    this.fleetMailbox?.forget(token);
    this.inbox.forget(token);
  }

  removed(agent: string) {
    this.drop(g => g.agents.includes(agent), "removed");
    const owned = new Set(this.host.owned());
    owned.delete(agent);
    this.inbox.prune(new Set(this.tokens.list().filter(t => !t.revokedAt).map(t => t.id)), owned);
  }

  close() {
    this.closed = true;
    this.drop(() => true, "shutdown");
    clearInterval(this.timer);
    this.server.close();
    this.messages.close();
    this.fleetMailbox?.close();
    this.journal?.close();
  }
}
