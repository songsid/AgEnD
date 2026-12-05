/** A bounded, ownership-fenced WSS link. Socket acceptance is never durable delivery evidence. */
import { WebSocket, type RawData } from "ws";
import { HUB_LIMITS } from "./protocol.js";
import { HubProtocolError } from "./validation.js";
export type HubLinkCloseCode = "unavailable" | "invalid" | "backpressure" | "replaced" | "revoked";
/**
 * M-3941: why an inbound frame ended the link: the stage, the frame's type once parsed, the error's class and, for a
 * protocol error, its code. Never the frame's payload and never an error's message: a handler's error can quote the
 * request it was handling (Prism, #4649). The class is its constructor's name when that is a plain identifier.
 */
export interface HubLinkFailure { stage: "parse" | "receive"; frame?: string; error: string; code?: string }
export function hubLinkFailure(stage: HubLinkFailure["stage"], value: unknown, error: unknown): HubLinkFailure {
  const type = value && typeof value === "object" ? (value as { type?: unknown }).type : undefined;
  const ctor = error instanceof Error ? error.constructor?.name : undefined;
  const name = error instanceof Error ? (typeof ctor === "string" && /^[A-Za-z_$][\w$]{0,63}$/.test(ctor) ? ctor : "Error") : typeof error;
  return { stage, ...(typeof type === "string" && /^[a-z0-9.-]{1,64}$/.test(type) ? { frame: type } : {}), error: name,
    ...(error instanceof HubProtocolError ? { code: error.code } : {}) };
}
export class HubSocket<Incoming, Outgoing> {
  private tail = Promise.resolve();
  private queued = 0;
  private queuedBytes = 0;
  private alive = true;
  private ended = false;
  private pendingSends = new Set<(error?: HubProtocolError) => void>();
  private heartbeat: NodeJS.Timeout;
  constructor(readonly ws: WebSocket, private readonly options: {
    current(): boolean; parse(input: Buffer): Incoming; encode(value: Outgoing): string;
    receive(value: Incoming): Promise<void>; closed(code: HubLinkCloseCode): void;
    /** M-3941: told once, before the link ends, when an inbound frame fails to parse or to be handled. */
    failed?(cause: HubLinkFailure): void;
  }) {
    ws.on("pong", () => { this.alive = true; });
    ws.on("message", (data: RawData, binary) => {
      if (binary) { this.end("invalid"); return; }
      const buffer = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      if (++this.queued > HUB_LIMITS.pending || (this.queuedBytes += buffer.length) > HUB_LIMITS.sendQueue) { this.end("backpressure"); return; }
      let stage: HubLinkFailure["stage"] = "parse", value: Incoming | undefined;
      this.tail = this.tail.then(async () => {
        if (!this.current()) return;
        value = options.parse(buffer); stage = "receive";
        await options.receive(value);
      }).catch(error => {
        if (!this.ended) try { options.failed?.(hubLinkFailure(stage, value, error)); } catch { /* diagnostics only */ }
        this.end(error instanceof HubProtocolError && error.code === "backpressure" ? "backpressure" : "invalid");
      })
        .finally(() => { this.queued--; this.queuedBytes -= buffer.length; });
    });
    ws.on("close", (code, reason) => this.end(code === 1008 && ["replaced", "revoked"].includes(reason.toString()) ? reason.toString() as "replaced" | "revoked" : "unavailable")); ws.on("error", () => this.end("unavailable"));
    this.heartbeat = setInterval(() => {
      if (!this.current() || !this.alive) { this.end("unavailable"); return; }
      this.alive = false; ws.ping(undefined, undefined, (error?: Error) => { if (error) this.end("unavailable"); });
    }, HUB_LIMITS.heartbeat);
    this.heartbeat.unref();
  }
  current(): boolean { return !this.ended && this.ws.readyState === WebSocket.OPEN && this.options.current(); }
  /** Physically open: not ended here and the socket still OPEN (not CLOSING/CLOSED), whatever the owner's liveness says. */
  open(): boolean { return !this.ended && this.ws.readyState === WebSocket.OPEN; }
  /**
   * `current`: the authority this send needs, by default the link's own. M-4183 S-317: an owner-manage Pause or Resume
   * acknowledges its own transition with a narrower check (this connection at exactly the version it committed).
   */
  async send(value: Outgoing, current: () => boolean = () => this.current()): Promise<void> {
    if (!this.open() || !current()) throw new HubProtocolError("unavailable");
    const data = this.options.encode(value);
    if (this.pendingSends.size >= HUB_LIMITS.pending || Buffer.byteLength(data) > HUB_LIMITS.frame || this.ws.bufferedAmount + Buffer.byteLength(data) > HUB_LIMITS.sendQueue) throw new HubProtocolError("backpressure");
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: HubProtocolError) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.pendingSends.delete(finish);
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => {
        finish(new HubProtocolError("uncertain")); this.end("unavailable");
      }, HUB_LIMITS.rpcTimeout);
      timer.unref(); this.pendingSends.add(finish);
      try { this.ws.send(data, error => {
        if (settled) return;
        finish(error ? new HubProtocolError("uncertain") : undefined);
        if (error) this.end("unavailable");
      }); } catch { finish(new HubProtocolError("uncertain")); this.end("unavailable"); }
    });
    if (!this.open() || !current()) throw new HubProtocolError("uncertain");
  }
  retire(reason: "replaced" | "revoked"): void {
    if (this.ended) return; this.ended = true; clearInterval(this.heartbeat);
    for (const finish of this.pendingSends) finish(new HubProtocolError("uncertain"));
    this.ws.close(1008, reason);
    const timer = setTimeout(() => this.ws.terminate(), 2_000); timer.unref(); this.ws.once("close", () => clearTimeout(timer));
    this.options.closed(reason);
  }
  end(code: HubLinkCloseCode = "unavailable"): void {
    if (this.ended) return; this.ended = true; clearInterval(this.heartbeat);
    for (const finish of this.pendingSends) finish(new HubProtocolError("uncertain")); this.ws.terminate(); this.options.closed(code);
  }
}
