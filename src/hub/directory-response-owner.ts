/** Private ownership of one authenticated Save response across listener replacement; never an authority proof. */
import type { Server } from "node:https";
import { constants as http2Constants, type Http2SecureServer, type Http2Session, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { HubProtocolError } from "./validation.js";

type Reply = { status: number; json: string; cookie?: string };
export interface HubDirectoryResponse {
  current(): boolean;
  /** Synchronous build/last proof/write, then positive physical drainage. No callback runs after the final check. */
  reply(build: () => Reply, current: () => boolean): Promise<void>;
  discard(): Promise<void>;
}
export interface HubDirectoryResponseListener {
  enter(req: IncomingMessage, res: ServerResponse): boolean;
  capture(req: IncomingMessage, res: ServerResponse, current: () => boolean): HubDirectoryResponse;
  close(): Promise<void>;
}
interface Held {
  socket: Socket; current(): boolean; abort(): void; drain(): Promise<void>;
  serverClosed: Promise<void> | null;
}
const yes = (proof: () => boolean) => { try { return proof() === true; } catch { return false; } };
function connection(socket: Socket): string | null {
  return socket.remoteAddress && socket.remotePort && socket.localAddress && socket.localPort
    ? JSON.stringify([socket.remoteAddress, socket.remotePort, socket.localAddress, socket.localPort]) : null;
}

export class HubDirectoryResponseOwner {
  private stopped = false;
  private readonly held = new Set<Held>();
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly cleanup: number;
  constructor(options: { now?: () => number; ttlMs?: number; cleanupMs?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.ttl = options.ttlMs ?? 30_000; this.cleanup = options.cleanupMs ?? 2_000;
    if (![this.ttl, this.cleanup].every(n => Number.isSafeInteger(n) && n > 0 && n <= 30_000)) throw new HubProtocolError("invalid");
  }
  private async bounded(work: Promise<unknown>): Promise<void> {
    let timer!: ReturnType<typeof setTimeout>;
    try { await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new HubProtocolError("unavailable")), this.cleanup); })]); }
    finally { clearTimeout(timer); }
  }
  /** Stop fences synchronously; close later confirms the sockets and any transferred closing server. */
  fence(): void { this.stopped = true; for (const held of this.held) held.abort(); }
  async close(): Promise<void> {
    this.fence();
    const results = await Promise.allSettled([...this.held].map(held => held.drain()));
    if (results.some(result => result.status === "rejected")) throw new HubProtocolError("unavailable");
  }
  get pending(): number { return this.held.size; }

  listener(server: Server | Http2SecureServer): HubDirectoryResponseListener {
    const raw = new Set<Socket>(), secure = new Map<Socket, Socket>(), active = new Map<Socket, Set<ServerResponse>>();
    const allSessions = new Set<Http2Session>(), sessions = new Map<Http2Session, Socket>();
    let selected: Held | null = null, closing: Promise<void> | null = null;
    const bindSession = (session: Http2Session) => {
      if (sessions.has(session) || session.destroyed) return;
      const key = session.socket ? connection(session.socket as unknown as Socket) : null;
      const candidates = key ? [...secure.keys()].filter(s => !s.destroyed && connection(s) === key) : [];
      if (candidates.length === 1) sessions.set(session, candidates[0]!);
    };
    server.on("connection", (socket: Socket) => { if (closing) { socket.destroy(); return; } raw.add(socket); socket.once("close", () => { raw.delete(socket); }); });
    server.on("secureConnection", (socket: Socket) => {
      if (closing && socket !== selected?.socket) { socket.destroy(); return; }
      const key = connection(socket), candidates = key ? [...raw].filter(raw => !raw.destroyed && connection(raw) === key) : [];
      // No private TLS internals or caller-selected connection: ambiguity cannot acquire a response lease.
      if (candidates.length === 1) secure.set(socket, candidates[0]!);
      for (const session of allSessions) bindSession(session);
      socket.once("close", () => { secure.delete(socket); active.delete(socket); });
    });
    server.on("session", (session: ServerHttp2Session) => {
      if (closing) { session.destroy(); return; }
      allSessions.add(session);
      bindSession(session);
      session.once("close", () => { allSessions.delete(session); sessions.delete(session); });
    });
    const realSocketOf = (req: IncomingMessage): { socket: Socket; h2Stream?: ServerHttp2Stream; h2Session?: Http2Session } | null => {
      const h2Stream = (req as unknown as { stream?: ServerHttp2Stream }).stream;
      if (h2Stream) {
        const h2Session = h2Stream.session;
        if (!h2Session) return null;
        if (!sessions.has(h2Session)) bindSession(h2Session);
        const sock = sessions.get(h2Session);
        return sock ? { socket: sock, h2Stream, h2Session } : null;
      }
      return { socket: req.socket };
    };
    const beginClose = () => closing ??= new Promise<void>((resolve, reject) => {
      server.close(error => error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve());
    });
    const closeOthers = (keep: Socket | undefined) => {
      for (const session of allSessions) {
        const secSock = sessions.get(session);
        if (!secSock || secure.get(secSock) !== keep) session.destroy();
      }
      for (const socket of raw) if (socket !== keep) socket.destroy();
      for (const socket of secure.keys()) if (secure.get(socket) !== keep) socket.destroy();
    };
    return {
      enter: (req, res) => {
        const info = realSocketOf(req);
        if (!info) { if (closing) req.socket?.destroy(); return false; }
        if (selected?.socket === info.socket) { selected.abort(); return false; } // No pipelined or multiplexed companion survives with Save.
        if (closing) { info.h2Session ? info.h2Session.destroy() : req.socket.destroy(); return false; }
        const requests = active.get(info.socket) ?? new Set<ServerResponse>(); active.set(info.socket, requests); requests.add(res);
        const done = () => { requests.delete(res); if (requests.size === 0) active.delete(info.socket); };
        res.once("finish", done); res.once("close", done); return true;
      },
      capture: (req, res, proof) => {
        if (!yes(proof) || this.stopped || closing) throw new HubProtocolError("unavailable");
        const at = this.now(), info = realSocketOf(req);
        if (this.held.size) throw new HubProtocolError("backpressure");
        const parent = info ? secure.get(info.socket) : undefined, requests = info ? active.get(info.socket) : undefined;
        const h2Stream = info?.h2Stream, h2Session = info?.h2Session;
        const h2Bad = h2Stream ? (res as unknown as { stream?: ServerHttp2Stream }).stream !== h2Stream
          || !h2Session || h2Session.destroyed || h2Session.closed || h2Stream.destroyed || h2Stream.closed : false;
        if (!info || !parent || h2Bad || req.socket !== res.socket || info.socket.destroyed || res.destroyed || res.headersSent || res.writableEnded
          || !req.complete || !req.readableEnded || !requests?.has(res) || (!h2Stream && requests.size !== 1) || !Number.isSafeInteger(at) || at < 0)
          throw new HubProtocolError("invalid");
        if (h2Stream && h2Session) {
          // Stop any further streams on this H2 session and cancel sibling streams (e.g. the tab's open SSE stream)
          // so only the captured Save response remains on this TLS connection across listener replacement.
          h2Session.goaway(0, h2Stream.id);
          for (const other of [...requests]) {
            if (other === res) continue;
            const otherStream = (other as unknown as { stream?: ServerHttp2Stream }).stream;
            try { otherStream && !otherStream.closed && !otherStream.destroyed ? otherStream.close(http2Constants.NGHTTP2_CANCEL) : other.destroy(); }
            catch { other.destroy(); }
            requests.delete(other);
          }
          if (requests.size !== 1) throw new HubProtocolError("invalid");
        }
        let phase: "held" | "replying" | "aborted" | "released" = "held", drain: Promise<void> | null = null;
        let ended!: () => void;
        const socketClosed = new Promise<void>(resolve => { ended = resolve; });
        const owned: Held = {
          socket: info.socket, serverClosed: null,
          current: () => { const now = this.now(); return !this.stopped && phase !== "aborted" && phase !== "released" && !info.socket.destroyed
            && !res.destroyed && !res.writableEnded && Number.isSafeInteger(now) && now >= at && now - at < this.ttl; },
          abort: () => { if (phase !== "released") { phase = "aborted"; res.destroy(); h2Session?.destroy(); info.socket.destroy(); } },
          drain: () => drain ??= (async () => {
            try {
              await this.bounded(Promise.all([socketClosed, ...(owned.serverClosed ? [owned.serverClosed] : [])]));
              phase = "released"; clearTimeout(expiry); this.held.delete(owned); if (selected === owned) selected = null;
            } catch (error) { owned.abort(); throw error; }
            finally { drain = null; }
          })(),
        };
        const expiry = setTimeout(() => { owned.abort(); void owned.drain().catch(() => {}); }, this.ttl); expiry.unref?.();
        info.socket.once("close", () => { ended(); void owned.drain().catch(() => {}); });
        res.once("close", () => { if (!res.writableFinished) owned.abort(); });
        this.held.add(owned); selected = owned;
        return Object.freeze({
          current: owned.current,
          reply: async (build: () => Reply, current: () => boolean) => {
            try {
              if (phase !== "held" || !yes(current) || !owned.current()) throw new HubProtocolError("revoked");
              phase = "replying";
              const result = build();
              if (result && typeof (result as unknown as { then?: unknown }).then === "function") {
                try { (result as unknown as PromiseLike<unknown>).then(undefined, () => undefined); } catch { /* refused below */ }
                throw new HubProtocolError("invalid");
              }
              const status = result?.status, json = result?.json, cookie = result?.cookie;
              if (!Number.isSafeInteger(status) || status < 200 || status > 599 || typeof json !== "string" || Buffer.byteLength(json) > 64 * 1024
                || (cookie !== undefined && (typeof cookie !== "string" || cookie.length > 2048 || /[\r\n]/.test(cookie)))) throw new HubProtocolError("invalid");
              if (!yes(current) || !owned.current()) throw new HubProtocolError("revoked");
              res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(h2Stream ? {} : { "Connection": "close" }),
                "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", ...(cookie ? { "Set-Cookie": cookie } : {}) });
              res.end(json);
              if (h2Session) h2Session.close(() => { if (!info.socket.destroyed) info.socket.destroy(); });
              await owned.drain();
            } catch (error) { owned.abort(); void owned.drain().catch(() => {}); throw error; }
          },
          discard: () => { owned.abort(); return owned.drain(); },
        });
      },
      close: async () => {
        const keep = selected?.current() ? selected : null, parent = keep ? secure.get(keep.socket) : undefined;
        const stopped = beginClose(); void stopped.catch(() => {});
        if (keep && parent && !server.listening) {
          keep.serverClosed = stopped; closeOthers(parent);
          return; // Ownership of the closing server has moved to held; its callback is still awaited by drain/Stop.
        }
        closeOthers(undefined); await this.bounded(stopped);
      },
    };
  }
}
