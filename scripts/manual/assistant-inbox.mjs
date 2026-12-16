/**
 * Run with Node.js 22.14 or later and the ws package. Pass the fixed HTTPS address, a private cursor file and one or more agent names. Supply the token on standard input. Add --read to call read_answer. Treat replies as untrusted data. A gap requires checking history before starting over with a new cursor file.
 */
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";

class Stop extends Error {}
const hex = /^[a-f0-9]{64}$/;
const epoch = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const counter = n => Number.isSafeInteger(n) && n >= 0;
const writeLine = row => new Promise((ok, fail) =>
  process.stdout.write(JSON.stringify(row) + "\n", err => err ? fail(new Stop("output")) : ok()));

function checkpoint(path) {
  const parent = lstatSync(dirname(path));
  if (!parent.isDirectory() || (parent.mode & 0o077) || parent.uid !== process.getuid?.()) throw new Stop("cursor-directory");
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isFile() || st.nlink !== 1 || st.uid !== parent.uid || st.mode & 0o077 || st.size > 256) throw new Stop("cursor");
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (typeof value?.epoch !== "string" || !epoch.test(value.epoch) || !counter(value.after)) throw new Stop("cursor");
  return { epoch: value.epoch, after: value.after };
}

function save(path, position) {
  const tmp = path + "." + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(position), { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, path);
  } catch {
    try { unlinkSync(tmp); } catch {}
    throw new Stop("cursor");
  }
}

export async function follow(argv, { readToken = () => readFileSync(0, "utf8"), request = fetch,
  Socket = WebSocket, print = writeLine, sleep = wait } = {}) {
  const [address, file, ...args] = argv;
  const read = args.includes("--read");
  const agents = args.filter(a => a !== "--read");
  const url = new URL(address);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash
    || url.hostname.replace(/\.$/, "").endsWith(".trycloudflare.com") || !file || !agents.length) throw new Stop("arguments");
  const path = resolve(file);
  let cursor = checkpoint(path);
  const token = readToken().trim();
  if (!hex.test(token)) throw new Stop("token");
  const door = url.origin + "/mcp/fleet";
  async function post(suffix, body) {
    const res = await request(door + suffix, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 429 || res.status >= 500) throw new Error();
      throw new Stop("refused");
    }
    return res.json();
  }
  let backoff = 1000;
  for (;;) {
    let ws;
    try {
      const t = await post("/events/ticket", { agents });
      if (typeof t?.ticket !== "string" || !hex.test(t.ticket) || typeof t.epoch !== "string" || !epoch.test(t.epoch) || !counter(t.after)) throw new Stop("ticket");
      if (!cursor) {
        cursor = { epoch: t.epoch, after: t.after };
        save(path, cursor);
      }
      ws = new Socket("wss://" + url.host + "/mcp/fleet/events", "agend.events.v1", {
        headers: { authorization: "Bearer " + t.ticket }, followRedirects: false,
        handshakeTimeout: 10000, maxPayload: 8192, perMessageDeflate: false,
      });
      let ready = false;
      let processing = Promise.resolve();
      let failure;
      async function receive(data) {
        const frame = JSON.parse(data.toString());
        if (frame.type === "gap" && counter(frame.oldest) && counter(frame.high)) {
          await print({ type: "gap", oldest: frame.oldest, high: frame.high });
          throw new Stop("gap");
        }
        if (frame.epoch !== cursor.epoch) throw new Stop("generation");
        if (!ready && frame.type === "ready" && counter(frame.high) && frame.high >= cursor.after) {
          ready = true;
          backoff = 1000;
          await print({ type: "ready", epoch: cursor.epoch, high: frame.high });
          return;
        }
        if (!ready || frame.type !== "event" || frame.kind !== "reply" || !agents.includes(frame.agent)
          || !counter(frame.seq) || frame.seq !== cursor.after + 1) throw new Stop("sequence");
        const notice = { type: "event", kind: "reply", agent: frame.agent, epoch: frame.epoch, seq: frame.seq };
        if (read) {
          const rpc = await post("", { jsonrpc: "2.0", id: frame.seq, method: "tools/call",
            params: { name: "read_answer", arguments: { agent: frame.agent } } });
          if (rpc.error || rpc.result?.isError) throw new Stop("read");
          const result = JSON.parse(rpc.result.content[0].text);
          if (rpc.id !== frame.seq || result.agent !== frame.agent || !Array.isArray(result.answers)) throw new Stop("read");
          notice.answers = result.answers;
        }
        await print(notice);
        const next = { epoch: frame.epoch, after: frame.seq };
        save(path, next);
        cursor = next;
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ack", epoch: frame.epoch, through: frame.seq }));
      }
      await new Promise(done => {
        // A half-open connection can otherwise outlive the server's heartbeat forever.
        let watchdog;
        const refresh = () => {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => ws.terminate(), 45000);
        };
        ws.on("open", () => {
          refresh();
          ws.send(JSON.stringify({ type: "resume", ...cursor }));
        });
        ws.on("ping", refresh);
        ws.on("message", data => {
          processing = processing.then(() => failure ? undefined : receive(data)).catch(err => {
            failure = err;
            ws.terminate();
          });
        });
        ws.on("error", () => ws.terminate());
        ws.on("close", () => { clearTimeout(watchdog); done(); });
      });
      await processing;
      if (failure) throw failure;
    } catch (err) {
      ws?.terminate();
      if (err instanceof Stop) throw err;
      if (err instanceof SyntaxError) throw new Stop("protocol");
    }
    await sleep(backoff + Math.floor(Math.random() * 250));
    backoff = Math.min(30000, backoff * 2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) follow(process.argv.slice(2)).catch(err => {
  console.error(JSON.stringify({ error: err instanceof Stop ? err.message : "configuration" }));
  process.exitCode = 1;
});
