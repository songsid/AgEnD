import { getLocale } from "../locale.js";
import { occupiedMessage } from "./assistant-occupied.js";
/** Muse-side receiver. JSON lines are wake signals only. The consumer calls
 * read() locally and removes a row only after handing it to its session. */
import { randomUUID } from "node:crypto";
import { execFile } from "../child-process.js";
import { Agent } from "node:https";
import { parseArgs } from "node:util";
import { HttpsProxyAgent } from "https-proxy-agent";
import { ProxyAgent, Agent as DirectAgent } from "undici";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import WebSocket from "ws";
import { z } from "zod";
import { encodeMessage, type AssistantRequest, decodeMessage, MAX_MESSAGE_FRAME, MESSAGE_PROTOCOL } from "./assistant-messages.js";
import { openStore, QueuePermissionsError, STORE_BYTES, transaction } from "./assistant-mailbox.js";

class Stop extends Error {}
const counter = z.number().int().nonnegative();
const ticket = z.object({ ticket: z.string().regex(/^[a-f0-9]{64}$/), epoch: z.uuid(), after: counter });
const control = z.object({ type: z.enum(["ready", "gap"]), epoch: z.uuid(), oldest: counter, high: counter });

export class AssistantQueue {
  private readonly db;
  constructor(dir: string, origin: string) {
    try {
      this.db = openStore(dir, "received.sqlite", true);
    } catch (err) {
      if (err instanceof QueuePermissionsError) {
        const folder = "'" + resolve(dir).replaceAll("'", "'\\''") + "'";
        throw new Stop(getLocale() === "zh-TW"
          ? `請建立私有的佇列資料夾，執行 chmod 700 ${folder}，並將 received.sqlite 的權限維持在 600。`
          : `Create a private queue folder and run chmod 700 ${folder}. Keep received.sqlite at 600.`);
      }
      throw err;
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cursor(origin TEXT PRIMARY KEY, epoch TEXT, n INTEGER);
      CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY, frame BLOB);
    `);
    const old = this.db.prepare("SELECT origin FROM cursor").get();
    if (old && old.origin !== origin) { this.close(); throw new Stop("origin"); }
    this.db.prepare("INSERT OR IGNORE INTO cursor VALUES(?,NULL,0)").run(origin);
  }
  close() { this.db.close(); }
  position() {
    const row = this.db.prepare("SELECT epoch,n FROM cursor").get()!;
    return row.epoch ? { epoch: String(row.epoch), after: Number(row.n) } : undefined;
  }
  pending() { return this.db.prepare("SELECT id FROM pending ORDER BY rowid").all().map(r => String(r.id)); }
  read(id: string) {
    const row = this.db.prepare("SELECT frame FROM pending WHERE id=?").get(id);
    return row && decodeMessage(Buffer.from(row.frame as Uint8Array), "delivery");
  }
  remove(id: string) { this.db.prepare("DELETE FROM pending WHERE id=?").run(id); }
  commit(frame: Buffer, epoch: string, after: number) {
    const item = decodeMessage(frame, "delivery");
    transaction(this.db, () => {
      const old = this.position();
      if ((old && (old.epoch !== epoch || old.after !== after)) ||
          item.epoch !== epoch || item.seq !== after + 1) throw new Stop("sequence");
      const used = this.db.prepare("SELECT sum(length(frame)) AS bytes,count(*) AS n FROM pending").get()!;
      if (Number(used.bytes) + frame.length > STORE_BYTES || Number(used.n) >= 1000) throw new Stop("full");
      this.db.prepare("INSERT INTO pending VALUES(?,?)").run(item.id, frame);
      this.db.prepare("UPDATE cursor SET epoch=?, n=?").run(epoch, item.seq);
    });
    return item.id;
  }
}

const result = z.strictObject({ type: z.literal("result"), id: z.uuid(), outcome: z.enum(["accepted", "refused", "uncertain"]) });
type Outcome = z.infer<typeof result>["outcome"];
export type SendRequest = (request: AssistantRequest) => Promise<Outcome>;
const toolReply = z.union([
  z.strictObject({ jsonrpc: z.literal("2.0"), id: z.uuid(), result: z.record(z.string(), z.unknown()) }),
  z.strictObject({ jsonrpc: z.literal("2.0"), id: z.uuid(), error: z.object({ code: z.number(), message: z.string() }) }),
]);
export type RequestTools = (method: "tools/list" | "tools/call", params?: Record<string, unknown>) => Promise<z.infer<typeof toolReply>>;
type Options = {
  /** Only valid on this connection. Never queue a send for automatic replay. */
  onReady?: (send: SendRequest, tools: RequestTools) => void;
  request?: typeof fetch;
  dial?: (url: string, options: WebSocket.ClientOptions) => WebSocket;
  notify: (event: Record<string, unknown>) => void;
  signal?: AbortSignal;
};
// Decide once for HTTPS and WSS. Never retry a failed proxy directly.
export function assistantProxy(url: URL, env: NodeJS.ProcessEnv): URL | undefined {
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
  if (!proxy) return;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  for (const item of (env.NO_PROXY ?? env.no_proxy ?? "").toLowerCase().split(/[,\s]+/)) {
    if (item === "*") return;
    const entry = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(item);
    if (!entry || (entry[2] && entry[2] !== (url.port || "443"))) continue;
    const suffix = entry[1].replace(/^\*?\./, "").replace(/\.$/, "");
    if (suffix && (host === suffix || host.endsWith("." + suffix))) return;
  }
  try {
    const parsed = new URL(proxy);
    if (["http:", "https:"].includes(parsed.protocol)) return parsed;
  } catch { /* Never echo a proxy URL containing credentials. */ }
  throw new Stop("proxy");
}

// Only the local operator selects an executable. No shell, inherited stdin,
// or child diagnostics in the daemon's output.
function fromHelper(command: string, kind: "token" | "ticket"): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const child = execFile(command, [], { timeout: 10000, killSignal: "SIGKILL", maxBuffer: 4096, encoding: "utf8" },
        (error, stdout) => {
          if (error || (kind === "token" && !/^[a-f0-9]{64}(?:\r?\n)?$/.test(stdout))) reject(new Stop("credential"));
          else resolve(stdout.trim());
        });
      child.stdin?.end();
    } catch { reject(new Stop("credential")); }
  });
}

type Credential = string | (() => Promise<string>) | { ticketBody: () => Promise<string> };

export async function listen(address: string, dir: string, token: Credential, options: Options) {
  const url = new URL(address);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      url.hostname.replace(/\.$/, "").endsWith(".trycloudflare.com") || (typeof token === "string" && !/^[a-f0-9]{64}$/.test(token))) throw new Stop("arguments");
  const proxy = assistantProxy(url, process.env);
  const agent = proxy ? new HttpsProxyAgent(proxy) : new Agent();
  const dispatcher = proxy ? new ProxyAgent(proxy.href) : new DirectAgent();
  const queue = new AssistantQueue(dir, url.origin);
  const { notify, signal } = options;
  try {
    for (const id of queue.pending()) notify({ type: "pending", id });
    let delay = 1000;
    while (!signal?.aborted) {
      try {
        let body: unknown;
        if (typeof token === "object") {
          // The helper owns the POST. Never fall back to sending its output as a token.
          const raw = await token.ticketBody();
          try { body = JSON.parse(raw); } catch { throw new Stop("ticket"); }
        } else {
          const secret = typeof token === "string" ? token : await token().catch(() => { throw new Stop("credential"); });
          if (!/^[a-f0-9]{64}$/.test(secret)) throw new Stop("credential");
          if (signal?.aborted) return;
          const response = await (options.request ?? fetch)(url.origin + "/mcp/fleet/events/ticket", {
            dispatcher,
            method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
            headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
            body: JSON.stringify({ mode: "messages" }),
          } as RequestInit);
          if (!response.ok) {
            await response.body?.cancel();
            if (response.status === 409) throw new Stop("occupied");
            if (response.status < 500 && response.status !== 429) throw new Stop("refused");
            throw Error();
          }
          body = await response.json();
        }
        const t = ticket.safeParse(body);
        if (!t.success) throw new Stop("ticket");
        if (signal?.aborted) return;
        const cursor = queue.position() ?? { epoch: t.data.epoch, after: t.data.after };
        const socketUrl = "wss://" + url.host + "/mcp/fleet/events";
        const config = { headers: { authorization: "Bearer " + t.data.ticket }, followRedirects: false,
          handshakeTimeout: 10000, maxPayload: MAX_MESSAGE_FRAME, perMessageDeflate: false };
        const ws = options.dial?.(socketUrl, config) ?? new WebSocket(socketUrl, MESSAGE_PROTOCOL, { ...config, agent });
        await new Promise<void>((resolve, reject) => {
          let ready = false;
          let pending: { kind: "send" | "tools"; id: string; finish(reply?: Outcome | z.infer<typeof toolReply>): void } | undefined;
          const available = () => !pending && !signal?.aborted && ws.readyState === WebSocket.OPEN;
          function transmit(kind: "send" | "tools", id: string, frame: Buffer | string) {
            return new Promise<Outcome | z.infer<typeof toolReply> | undefined>(resolveReply => {
              // Heartbeats can continue during a stall. A late response must
              // never settle another request, including after a reconnect.
              const deadline = setTimeout(() => ws.terminate(), 60_000);
              pending = { kind, id, finish: reply => {
                pending = undefined;
                clearTimeout(deadline);
                resolveReply(reply);
              } };
              try { ws.send(frame, err => { if (err) ws.terminate(); }); }
              catch { ws.terminate(); }
            });
          }
          const send: SendRequest = async request => {
            if (!available()) return "refused";
            let frame: Buffer;
            try { frame = encodeMessage(request); } catch { return "refused"; }
            const reply = await transmit("send", request.id, frame);
            return typeof reply === "string" ? reply : "uncertain";
          };
          const tools: RequestTools = async (method, params) => {
            const id = randomUUID();
            const frame = JSON.stringify({ jsonrpc: "2.0", method, id, params });
            if (Buffer.byteLength(frame) > 128 * 1024 || !available()) throw new Stop("refused");
            const reply = await transmit("tools", id, frame);
            if (!reply || typeof reply === "string") throw new Stop("uncertain");
            return reply;
          };
          let timer: NodeJS.Timeout;
          const abort = () => ws.terminate();
          const refresh = () => { clearTimeout(timer); timer = setTimeout(abort, 45000); };
          signal?.addEventListener("abort", abort);
          ws.on("open", () => { refresh(); ws.send(JSON.stringify({ type: "resume", ...cursor })); });
          ws.on("ping", refresh);
          ws.on("error", abort);
          ws.on("close", () => { pending?.finish(); clearTimeout(timer); signal?.removeEventListener("abort", abort); resolve(); });
          ws.on("message", (raw, binary) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            try {
              if (!Buffer.isBuffer(raw)) throw new Stop("frame");
              if (!binary) {
                if (raw.length > 8192 && pending?.kind !== "tools") throw new Stop("control");
                const data = JSON.parse(raw.toString());
                if (data?.jsonrpc !== undefined) {
                  const reply = toolReply.parse(data);
                  if (pending?.kind !== "tools" || pending.id !== reply.id) throw new Stop("result");
                  pending.finish(reply);
                  return;
                }
                if (raw.length > 8192) throw new Stop("control");
                if (data?.type === "result") {
                  const reply = result.parse(data);
                  if (pending?.kind !== "send" || pending.id !== reply.id) throw new Stop("result");
                  pending.finish(reply.outcome);
                  return;
                }
                const state = control.parse(data);
                if (state.type === "gap") { notify(state); throw new Stop("gap"); }
                if (ready || state.epoch !== cursor.epoch || state.high < cursor.after) throw new Stop("cursor");
                ready = true;
                delay = 1000;
                notify(state);
                options.onReady?.(send, tools);
                return;
              }
              if (!ready) throw new Stop("early");
              const id = queue.commit(raw, cursor.epoch, cursor.after);
              cursor.after++;
              notify({ type: "pending", id });
              if (ws.readyState === WebSocket.OPEN)
                ws.send(JSON.stringify({ type: "ack", epoch: cursor.epoch, through: cursor.after }));
            } catch (e) {
              reject(e instanceof Stop ? e : new Stop("store"));
              abort();
            }
          });
        });
      } catch (e) { if (e instanceof Stop) throw e; }
      if (signal?.aborted) break;
      await wait(delay, undefined, { signal }).catch(() => {});
      delay = Math.min(30000, delay * 2);
    }
  } finally { queue.close(); agent.destroy(); await dispatcher.destroy(); }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: {
      "token-command": { type: "string", multiple: true },
      "ticket-command": { type: "string", multiple: true },
    },
  });
  const tokens = values["token-command"] ?? [], tickets = values["ticket-command"] ?? [];
  const commands = [...tokens, ...tickets];
  if (positionals.length !== 2 || commands.length > 1 || commands[0] === "") throw new Stop("arguments");
  const [address, directory] = positionals;
  // An interactive terminal isn't a supplied token. For a pipe or file, reject
  // any data alongside a helper before starting a subprocess or opening the queue.
  let credential: Credential;
  if (!commands.length) {
    credential = readFileSync(0, "utf8").trim();
  } else {
    if (!process.stdin.isTTY) {
      for await (const chunk of process.stdin) if (chunk.length) throw new Stop("arguments");
    }
    credential = tickets.length
      ? { ticketBody: () => fromHelper(tickets[0], "ticket") }
      : () => fromHelper(tokens[0], "token");
  }
  await listen(address, directory, credential, {
    notify: event => process.stdout.write(JSON.stringify(event) + "\n"),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch(e => {
    process.stderr.write(JSON.stringify({ error: e instanceof Stop ? e.message === "occupied" ? occupiedMessage() : e.message : "unavailable" }) + "\n");
    process.exitCode = 1;
  });
}
