/**
 * The network half of the "private addresses" experiment: a forward proxy every request of the agent's browser
 * goes through, which refuses destinations on this computer and on the local network.
 *
 * Why a proxy and not the protocol relay: a page's redirect, link, script, iframe or fetch names no address in any
 * protocol command, but each of them is a request, and with `--proxy-server` plus `--proxy-bypass-list=<-loopback>`
 * every request of the browser, loopback included, comes here first.
 *
 * It resolves the name itself, judges the ADDRESS, and connects to that very address. So a public-looking name that
 * resolves to 127.0.0.1, or that answers differently the second time (DNS rebinding), gets nowhere.
 *
 * It keeps nothing and logs nothing: not the address, not the headers. HTTPS passes through as an opaque tunnel.
 * It listens on 127.0.0.1 and has no secret of its own, because it gives nothing a local program does not have
 * already: it only ever connects to public addresses, which every program can reach directly.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type AddressInfo, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { privateAddressReason } from "./net-guard.js";

export interface ForwardProxyOptions {
  /** `host:port` pairs that stay reachable although they are private: the test server of the container run. */
  allowHostPorts?: readonly string[];
  /** Replaced in tests: name → addresses. */
  resolve?: (host: string) => Promise<string[]>;
  /** Told each refusal's kind, for the experiment's report. Never an address. */
  onRefused?: (why: string) => void;
}

const realResolve = async (host: string): Promise<string[]> => (await dnsLookup(host, { all: true, verbatim: true })).map(entry => entry.address);

export class ForwardProxy {
  readonly port: number;
  readonly #server: Server;
  readonly #options: ForwardProxyOptions;
  readonly #sockets = new Set<Duplex>();

  private constructor(server: Server, options: ForwardProxyOptions) {
    this.#server = server;
    this.#options = options;
    this.port = (server.address() as AddressInfo).port;
    server.on("connection", socket => {
      this.#sockets.add(socket);
      socket.once("close", () => this.#sockets.delete(socket));
    });
    server.on("request", (req, res) => { void this.#plain(req, res); });
    server.on("connect", (req, socket, head) => { void this.#tunnel(req, socket, head); });
  }

  static listen(options: ForwardProxyOptions = {}): Promise<ForwardProxy> {
    return new Promise((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve(new ForwardProxy(server, options));
      });
    });
  }

  /**
   * The one address a request to `host:port` may be sent to, or why not. Every address the name resolves to must be
   * public: a name with one public and one private address could be steered to the private one.
   */
  async #destination(host: string, port: number): Promise<{ address: string } | { refused: string }> {
    const name = host.replace(/^\[|\]$/g, "").toLowerCase();
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { refused: "not a port" };
    const allowed = (this.#options.allowHostPorts ?? []).includes(`${name}:${port}`);
    let addresses: string[];
    if (isIP(name) !== 0) addresses = [name];
    else {
      try {
        addresses = await (this.#options.resolve ?? realResolve)(name);
      } catch {
        return { refused: "name not found" };
      }
    }
    if (addresses.length === 0) return { refused: "name not found" };
    if (allowed) return { address: addresses[0]! };
    for (const address of addresses) {
      const why = privateAddressReason(address);
      if (why !== null) return { refused: why };
    }
    return { address: addresses[0]! };
  }

  #refuse(why: string): void {
    this.#options.onRefused?.(why);
  }

  /** `http://` requests: the browser sends the whole address as the request target. */
  async #plain(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: URL;
    try {
      target = new URL(req.url ?? "");
      if (target.protocol !== "http:") throw new Error("not http");
    } catch {
      res.writeHead(400, { "Content-Length": "0", Connection: "close" }).end();
      return;
    }
    const port = target.port === "" ? 80 : Number(target.port);
    const found = await this.#destination(target.hostname, port);
    if ("refused" in found) {
      this.#refuse(found.refused);
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" }).end("Refused by AgEnD: this address is not reachable from the agent browser.\n");
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = httpRequest({ host: found.address, port, method: req.method, path: `${target.pathname}${target.search}`, headers, agent: false }, answer => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.once("error", () => {
      if (!res.headersSent) res.writeHead(502, { "Content-Length": "0", Connection: "close" });
      res.end();
    });
    req.pipe(upstream);
  }

  /** `CONNECT host:port`: HTTPS and WebSockets. After the check, bytes are passed on unread. */
  async #tunnel(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const match = /^(\[[0-9a-fA-F:.]+\]|[^:]+):([0-9]{1,5})$/.exec(req.url ?? "");
    if (match === null) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const port = Number(match[2]);
    const found = await this.#destination(match[1]!, port);
    if ("refused" in found) {
      this.#refuse(found.refused);
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const upstream: Socket = connect({ host: found.address, port });
    upstream.once("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.once("error", () => socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"));
    socket.once("error", () => upstream.destroy());
    socket.once("close", () => upstream.destroy());
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      for (const socket of this.#sockets) socket.destroy();
      this.#server.close(() => resolve());
    });
  }
}
