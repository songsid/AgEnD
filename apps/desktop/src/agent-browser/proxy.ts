/**
 * The door to one agent's browser: a WebSocket endpoint on 127.0.0.1 that lets in exactly one kind of caller, the
 * holder of this session's secret, and relays the Chrome DevTools Protocol between it and the browser's pipe.
 *
 * The browser itself listens on nothing (pipe.ts). This endpoint is what Playwright MCP connects to, with
 * `cdpEndpoint` and `cdpHeaders` from a config file only its owner can read.
 *
 * Who is refused, and how:
 *   - a web page: every browser sends an `Origin` header with a WebSocket request, and a page cannot set
 *     `Authorization` on one. Any request with an `Origin` is refused, whatever else it carries;
 *   - a page that reaches this port under another name (DNS rebinding): the `Host` must be exactly
 *     `127.0.0.1:<port>`;
 *   - another user of this computer: they can connect to the port, and cannot know the secret;
 *   - anything that is not the one WebSocket path: plain HTTP gets an empty 404, and there is no `/json` listing.
 * Every refusal looks the same and says nothing about which check failed.
 *
 * What it does not do: an agent that holds the secret has the whole protocol (README, "What an agent can do").
 * Agents run as the same person, so one agent can read another's config file: the secret keeps out pages and other
 * users, not another agent that tries.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { Secret } from "../secret.js";
import { judgeCommand, shapeOf, type FilterOptions } from "./cdp-filter.js";
import { CdpPipe, MAX_MESSAGE_BYTES } from "./pipe.js";

export interface ProxyOptions {
  pipe: CdpPipe;
  /**
   * Commands that name a local file are always refused. When this is set, the whole experiment in cdp-filter.ts
   * applies as well: private addresses are refused too.
   */
  filter?: FilterOptions;
  /** Only for the container test's control: every command is passed on, a `file://` one included. Nothing in the app sets it. */
  unfilteredForTest?: boolean;
  /**
   * Told of every command the door refuses: its name and the door's own sentence, never its parameters. An agent's
   * tool that hangs because the door refused something must be explainable from a log.
   */
  onRefused?: (method: string, reason: string) => void;
  /** Called when a client was let in or left, and when a request was refused. Never given a secret. */
  onEvent?: (event: "connected" | "disconnected" | "refused") => void;
  /**
   * Called once when the pipe to the browser is lost, after the door has begun to close. A door without its browser
   * is the end of the whole session, not only of the door: the session listens here.
   */
  onPipeLost?: () => void;
}

/** Equal in constant time, whatever the lengths: both sides are hashed first. */
function sameSecret(given: string, expected: string): boolean {
  const digest = (text: string): Buffer => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

const REFUSAL = "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";

export class CdpProxy {
  readonly port: number;
  /** `ws://127.0.0.1:<port>/<path>`: what Playwright MCP is given as `cdpEndpoint`. The path is random too. */
  readonly endpoint: string;
  /** The value of the `Authorization` header a caller must send. New for every proxy, so for every On. */
  readonly authorization: Secret;
  readonly #server: Server;
  readonly #sockets: WebSocketServer;
  readonly #pipe: CdpPipe;
  readonly #options: ProxyOptions;
  readonly #path: string;
  #client: WebSocket | null = null;
  #closed = false;

  private constructor(server: Server, options: ProxyOptions) {
    this.#server = server;
    this.#options = options;
    this.#pipe = options.pipe;
    this.port = (server.address() as AddressInfo).port;
    this.#path = `/${randomBytes(16).toString("hex")}`;
    this.endpoint = `ws://127.0.0.1:${this.port}${this.#path}`;
    this.authorization = new Secret(`Bearer ${randomBytes(32).toString("base64url")}`);
    this.#sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });

    server.on("request", (_req, res) => {
      res.writeHead(404, { "Content-Length": "0", Connection: "close" }).end();
    });
    server.on("upgrade", (req, socket, head) => this.#upgrade(req, socket, head));
    this.#pipe.onMessage = message => {
      if (this.#client !== null && this.#client.readyState === this.#client.OPEN) this.#client.send(message);
    };
    this.#pipe.onClose = () => {
      void this.close();
      try { options.onPipeLost?.(); } catch { /* the door is closed whatever the listener does */ }
    };
  }

  /** Listens on 127.0.0.1 only, on a port the system picks. */
  static listen(options: ProxyOptions): Promise<CdpProxy> {
    return new Promise((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve(new CdpProxy(server, options));
      });
    });
  }

  #upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const header = (name: string): string | undefined => {
      const value = req.headers[name];
      return typeof value === "string" ? value : undefined;
    };
    const allowed = !this.#closed
      && req.method === "GET"
      && req.url === this.#path
      && header("host") === `127.0.0.1:${this.port}`
      && req.headers.origin === undefined
      // Checked whether or not the lines above held, so a refusal takes the same time either way.
      && sameSecret(header("authorization") ?? "", this.authorization.reveal())
      // One client at a time: the browser has one pipe, and two callers would read each other's answers.
      && this.#client === null;
    if (!sameSecret(header("authorization") ?? "", this.authorization.reveal()) || !allowed) {
      this.#options.onEvent?.("refused");
      socket.end(REFUSAL);
      return;
    }
    this.#sockets.handleUpgrade(req, socket, head, client => this.#serve(client));
  }

  #deepest = { depth: 0, method: "" };
  /** The most deeply nested command passed on so far: its name and how deep. For the door's log. */
  get deepest(): { depth: number; method: string } {
    return this.#deepest;
  }

  #largest = { values: 0, method: "" };
  /** The command with the most values passed on so far: its name and the count. For the door's records. */
  get largest(): { values: number; method: string } {
    return this.#largest;
  }

  #serve(client: WebSocket): void {
    this.#client = client;
    this.#options.onEvent?.("connected");
    client.on("message", (data, isBinary) => {
      if (isBinary) return;                       // the protocol is text
      const judged = this.#judge(data.toString());
      if (judged === null) return;                // not a command: nothing is passed on
      if (judged.refusal !== undefined) client.send(judged.refusal);
      else this.#pipe.send(judged.forward);
    });
    const gone = (): void => {
      if (this.#client !== client) return;
      this.#client = null;
      this.#options.onEvent?.("disconnected");
    };
    client.once("close", gone);
    client.once("error", () => client.terminate());
  }

  /**
   * What happens to one message from the client: an error answer for a command the filter refuses, or the text to
   * pass on. What is passed on is written out again from what was read and judged here, never the client's own
   * bytes: the browser must not be able to read a message differently from how it was judged. Anything that is not
   * a command object is dropped.
   */
  #judge(text: string): { refusal: string; forward?: undefined } | { forward: string; refusal?: undefined } | null {
    let message: { id?: unknown; method?: unknown; params?: unknown; sessionId?: unknown };
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
      message = parsed;
    } catch {
      return null;
    }
    if (typeof message.method !== "string") return null;
    if (this.#options.unfilteredForTest !== true) {
      const verdict = judgeCommand(message.method, message.params, this.#options.filter);
      if (!verdict.allowed) {
        this.#options.onRefused?.(message.method, verdict.reason ?? "not allowed");
        return { refusal: JSON.stringify({
          id: message.id,
          error: { code: -32000, message: `Refused by AgEnD: ${verdict.reason ?? "not allowed"}` },
          ...(typeof message.sessionId === "string" ? { sessionId: message.sessionId } : {}),
        }) };
      }
    }
    const shape = shapeOf(message.params);
    if (shape.depth > this.#deepest.depth) this.#deepest = { depth: shape.depth, method: message.method };
    if (shape.values > this.#largest.values) this.#largest = { values: shape.values, method: message.method };
    const forward = JSON.stringify(message);
    return forward.includes("\0") ? null : { forward };
  }

  get connected(): boolean {
    return this.#client !== null;
  }

  /** Closes the door: the listener, and the caller that is inside. The pipe is the browser session's to close. */
  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    this.#client?.terminate();
    this.#client = null;
    this.#sockets.close();
    return new Promise(resolve => {
      this.#server.closeAllConnections();
      this.#server.close(() => resolve());
    });
  }
}
