/** #5369. Named-link transport for personal assistant reply notices only. */
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import { checkMuseDoorCall, museDoorAuthority, museDoorBearer } from "./muse-door.js";
import { MuseDoorTokens, type MuseDoorTokenRecord } from "./muse-door-tokens.js";
import { INBOX_PAGE, MuseDoorInbox, type InboxPosition } from "./muse-door-inbox.js";
import { readBoundedWebBody } from "./web-body.js";
import type { WebChatMessage } from "./web-chat-history.js";

export const ASSISTANT_PROTOCOL = "agend.events.v1";
const maxFrame = 8192;
const selection = z.strictObject({ agents: z.array(z.string().min(1).max(128)).min(1).max(64) });
const resume = z.strictObject({ type: z.literal("resume"), epoch: z.uuid(), after: z.number().int().nonnegative() });
const ack = z.strictObject({ type: z.literal("ack"), epoch: z.uuid(), through: z.number().int().nonnegative() });
interface Link { exposureId: string; isCurrent(): boolean }
interface Grant extends InboxPosition { token: string; agents: string[]; expires: number; link: Link }
interface Session {
  ws: WebSocket; grant: Grant; started: number; resumed: boolean;
  sent: number; acknowledged: number; dirty: boolean;
  window: number; received: number; emitted: number;
  lastPing: number; awaitingPong: boolean;
}
interface Host {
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
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly host: Host) {
    this.tokens = new MuseDoorTokens(host.home);
  }

  private prune() {
    const live = new Set(this.tokens.list().filter(t => !t.revokedAt && this.host.bindingOk(t)).map(t => t.id));
    this.inbox.prune(live, this.host.owned());
  }

  async ticket(req: IncomingMessage, res: ServerResponse, link: Link) {
    try {
      const bearer = museDoorBearer(req.headers.authorization);
      const current = () => !this.closed && link.isCurrent() &&
        checkMuseDoorCall(this.tokens, bearer, null, this.host.bindingOk);
      const owner = current();
      if (!owner) return respond(res, 401);
      let input;
      try { input = selection.parse(JSON.parse((await readBoundedWebBody(req, maxFrame)).toString("utf8"))); }
      catch { return respond(res, 400); }
      if (res.destroyed) return;
      const checked = current();
      if (!checked || checked.id !== owner.id) return respond(res, 401);
      const owned = this.host.owned();
      if (new Set(input.agents).size !== input.agents.length || input.agents.some(a => !owned.has(a))) return respond(res, 400);
      this.expireTickets();
      if (this.tickets.size >= 64 || [...this.tickets.values()].filter(t => t.token === owner.id).length >= 4)
        return respond(res, 429);
      this.prune();
      const position = this.inbox.select(owner.id, input.agents, owned);
      this.drop(g => g.token === owner.id && g.epoch !== position.epoch);
      const ticket = randomBytes(32).toString("hex");
      this.tokens.markUsed(owner.id);
      this.tickets.set(ticket, { ...position, token: owner.id, agents: input.agents, link, expires: Date.now() + 60_000 });
      this.arm();
      respond(res, 200, { ticket, ...position, expires_in: 60 });
    } catch { respond(res, 503); }
  }

  private valid(g: Grant) {
    if (this.closed || !g.link.isCurrent() || !museDoorAuthority(this.tokens, g.token, this.host.bindingOk)) return false;
    const owned = this.host.owned();
    return g.agents.every(a => owned.has(a));
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, exposureId: string) {
    const key = museDoorBearer(req.headers.authorization);
    const grant = key && this.tickets.get(key);
    if (!grant || !key) return socket.destroy();
    this.tickets.delete(key);
    if (grant.link.exposureId !== exposureId || grant.expires <= Date.now() || !this.valid(grant)
      || req.headers["sec-websocket-protocol"] !== ASSISTANT_PROTOCOL || this.sessions.size >= 8
      || [...this.sessions].filter(s => s.grant.token === grant.token).length >= 2) return socket.destroy();
    this.server.handleUpgrade(req, socket, head, ws => {
      const now = Date.now();
      const s: Session = { ws, grant, started: now, resumed: false, sent: 0, acknowledged: 0, dirty: true,
        window: now, received: 0, emitted: 0, lastPing: now, awaitingPong: false };
      this.sessions.add(s);
      ws.on("close", () => this.sessions.delete(s));
      ws.on("error", () => ws.terminate());
      ws.on("pong", data => { if (data.toString() === String(s.lastPing)) s.awaitingPong = false; });
      ws.on("message", (data, binary) => {
        try {
          if (binary || ++s.received > 32 || !this.valid(grant)) return ws.terminate();
          const frame = JSON.parse(data.toString());
          if (!s.resumed) {
            const cursor = resume.parse(frame);
            s.sent = s.acknowledged = cursor.after;
            this.drain(s, cursor.epoch);
          } else {
            const receipt = ack.parse(frame);
            if (receipt.epoch !== grant.epoch || receipt.through < s.acknowledged || receipt.through > s.sent)
              return ws.terminate();
            s.acknowledged = receipt.through;
            this.drain(s);
          }
        } catch { ws.terminate(); }
      });
      this.arm();
    });
  }

  private drain(s: Session, epoch = s.grant.epoch) {
    if (s.ws.readyState !== WebSocket.OPEN || !s.dirty || s.sent - s.acknowledged >= INBOX_PAGE || s.emitted >= 10) return;
    const page = this.inbox.replay(s.grant.token, { epoch, after: s.sent }, this.host.owned());
    if (page.type === "gap") {
      s.ws.send(JSON.stringify(page));
      s.ws.close(1000);
      return;
    }
    if (page.epoch !== s.grant.epoch) return s.ws.terminate();
    if (!s.resumed) {
      s.resumed = true;
      s.ws.send(JSON.stringify({ type: "ready", epoch, oldest: page.oldest, high: page.high }));
    }
    for (const event of page.events) {
      if (s.emitted >= 10 || s.sent - s.acknowledged >= INBOX_PAGE) break;
      if (s.ws.bufferedAmount > 256 * 1024) return s.ws.terminate();
      s.ws.send(JSON.stringify({ type: "event", epoch, ...event }));
      s.sent = event.seq;
      s.emitted++;
    }
    s.dirty = s.sent < page.high;
  }

  record(row: WebChatMessage) {
    if (!this.journal) this.prune();
    const changed = this.inbox.record("fleet", row, this.host.owned());
    for (const s of this.sessions) {
      if (!changed.includes(s.grant.token)) continue;
      s.dirty = true;
      if (s.resumed) this.flush(s);
    }
  }

  private flush(s: Session) {
    try {
      if (!this.valid(s.grant)) return s.ws.terminate();
      if (s.resumed) this.drain(s);
    } catch { s.ws.terminate(); }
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
        if (s.ws.readyState !== WebSocket.OPEN || (!s.resumed && now - s.started >= 5000)
          || (s.awaitingPong && now - s.lastPing >= 10_000)) { s.ws.terminate(); continue; }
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

  private drop(match: (g: Grant) => boolean) {
    for (const [key, grant] of this.tickets) if (match(grant)) this.tickets.delete(key);
    for (const s of this.sessions) if (match(s.grant)) s.ws.terminate();
  }

  revoke(token: string) {
    this.drop(g => g.token === token);
    this.inbox.forget(token);
  }

  removed(agent: string) {
    this.drop(g => g.agents.includes(agent));
    const owned = new Set(this.host.owned());
    owned.delete(agent);
    this.inbox.prune(new Set(this.tokens.list().filter(t => !t.revokedAt).map(t => t.id)), owned);
  }

  close() {
    this.closed = true;
    this.drop(() => true);
    clearInterval(this.timer);
    this.server.close();
    this.journal?.close();
  }
}
