import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { CdpPipe } from "../../src/agent-browser/pipe.js";
import { CdpProxy, type ProxyOptions } from "../../src/agent-browser/proxy.js";

interface Rig { proxy: CdpProxy; toBrowser: PassThrough; fromBrowser: PassThrough; events: string[]; sentToBrowser: () => string[] }

async function rig(options: Partial<ProxyOptions> = {}): Promise<Rig> {
  const toBrowser = new PassThrough(), fromBrowser = new PassThrough();
  const events: string[] = [];
  const proxy = await CdpProxy.listen({ pipe: new CdpPipe(toBrowser, fromBrowser), onEvent: event => events.push(event), ...options });
  let written = "";
  toBrowser.on("data", (chunk: Buffer) => { written += chunk.toString("utf-8"); });
  return { proxy, toBrowser, fromBrowser, events, sentToBrowser: () => written.split("\0").filter(Boolean) };
}

/** A WebSocket attempt: "open" with the socket, or the HTTP status it was refused with. */
function dial(url: string, headers: Record<string, string>): Promise<{ status: "open"; socket: WebSocket } | { status: number }> {
  return new Promise(resolve => {
    const socket = new WebSocket(url, { headers, perMessageDeflate: false });
    socket.once("open", () => resolve({ status: "open", socket }));
    socket.once("unexpected-response", (_req, res) => { resolve({ status: res.statusCode ?? 0 }); socket.terminate(); });
    socket.once("error", () => resolve({ status: 0 }));
  });
}
const next = (socket: WebSocket): Promise<string> => new Promise(resolve => socket.once("message", data => resolve(data.toString())));
const wait = (ms = 30): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const auth = (proxy: CdpProxy): Record<string, string> => ({ Authorization: proxy.authorization.reveal() });

test("the holder of the secret gets in, and commands are relayed both ways; a local file is refused even with no guard", async () => {
  const { proxy, fromBrowser, events, sentToBrowser } = await rig();
  try {
    assert.match(proxy.endpoint, new RegExp(`^ws://127\\.0\\.0\\.1:${proxy.port}/[0-9a-f]{32}$`));
    assert.match(proxy.authorization.reveal(), /^Bearer [A-Za-z0-9_-]{43}$/);
    assert.equal(String(proxy.authorization), "[secret]");
    const result = await dial(proxy.endpoint, auth(proxy));
    assert.equal(result.status, "open");
    const { socket } = result as { socket: WebSocket };
    socket.send('{"id":1,"method":"Browser.getVersion"}');
    socket.send('{"id":2,"method":"Page.navigate","params":{"url":"http://127.0.0.1:19280/ui"},"sessionId":"S"}');
    const refused = next(socket);
    socket.send('{"id":3,"method":"Page.navigate","params":{"url":"file:///etc/passwd"},"sessionId":"S"}');
    assert.deepEqual(JSON.parse(await refused), { id: 3, sessionId: "S", error: { code: -32000, message: "Refused by AgEnD: file:// addresses are not opened in the agent browser" } });
    // What the browser must never read differently from how it was judged: the same key twice. The last one counts
    // here, and only what was read here is passed on.
    const twice = next(socket);
    socket.send('{"id":4,"method":"Page.navigate","params":{"url":"https://example.org/","url":"file:///etc/passwd"}}');
    assert.match(await twice, /Refused by AgEnD/);
    const renamed = next(socket);
    socket.send('{"id":5,"method":"Browser.getVersion","method":"Target.createTarget","params":{"url":"FILE:///etc/passwd"}}');
    assert.match(await renamed, /Refused by AgEnD/);
    socket.send('{"id":6,"method":"Page.navigate","params":{"url":"file:///etc/passwd","url":"https://example.org/"}}');
    socket.send("not json at all");
    socket.send('["Page.navigate",{"url":"file:///etc/passwd"}]');
    socket.send('{"id":7,"params":{"url":"file:///etc/passwd"}}');
    await wait();
    // No guard was asked for: a service on this computer is reachable. Each command is written out again from what
    // was read; what is not a command is not passed on at all.
    assert.deepEqual(sentToBrowser(), ['{"id":1,"method":"Browser.getVersion"}', '{"id":2,"method":"Page.navigate","params":{"url":"http://127.0.0.1:19280/ui"},"sessionId":"S"}',
      '{"id":6,"method":"Page.navigate","params":{"url":"https://example.org/"}}']);
    const answer = next(socket);
    fromBrowser.write('{"id":1,"result":{"product":"Chrome/159"}}\0');
    assert.equal(await answer, '{"id":1,"result":{"product":"Chrome/159"}}');
    assert.deepEqual(events, ["connected"]);
    socket.close();
    await wait();
    assert.deepEqual(events, ["connected", "disconnected"]);
    assert.equal(proxy.connected, false);
  } finally {
    await proxy.close();
  }
});

test("every other caller is refused, the same way, and nothing reaches the browser", async () => {
  const { proxy, events, sentToBrowser } = await rig();
  try {
    const good = auth(proxy);
    const token = good.Authorization!;
    const wrongPath = proxy.endpoint.replace(/\/[0-9a-f]{32}$/, `/${"0".repeat(32)}`);
    const attempts: Array<[string, string, Record<string, string>]> = [
      ["no secret", proxy.endpoint, {}],
      ["a wrong secret of the same length", proxy.endpoint, { Authorization: `Bearer ${"A".repeat(43)}` }],
      ["the secret without its scheme", proxy.endpoint, { Authorization: token.slice("Bearer ".length) }],
      ["the secret with one character changed", proxy.endpoint, { Authorization: token.slice(0, -1) + (token.endsWith("A") ? "B" : "A") }],
      ["the secret as a query parameter", `${proxy.endpoint}?authorization=${encodeURIComponent(token)}`, {}],
      // A web page: its browser adds Origin, and it cannot set Authorization. Refused even WITH the right secret.
      ["a page's request (Origin), with the right secret", proxy.endpoint, { ...good, Origin: "https://evil.example" }],
      ["a page on this computer (Origin localhost)", proxy.endpoint, { ...good, Origin: `http://127.0.0.1:${proxy.port}` }],
      ["an Origin of null", proxy.endpoint, { ...good, Origin: "null" }],
      // DNS rebinding: the page's name points at 127.0.0.1, and the Host header gives it away.
      ["another Host name for the same port", proxy.endpoint, { ...good, Host: `evil.example:${proxy.port}` }],
      ["localhost as the Host", proxy.endpoint, { ...good, Host: `localhost:${proxy.port}` }],
      ["the right Host without its port", proxy.endpoint, { ...good, Host: "127.0.0.1" }],
      ["the wrong path", wrongPath, good],
      ["the root path", `ws://127.0.0.1:${proxy.port}/`, good],
      ["the browser's own endpoint path", `ws://127.0.0.1:${proxy.port}/devtools/browser/abc`, good],
    ];
    for (const [what, url, headers] of attempts) {
      const result = await dial(url, headers);
      assert.equal(result.status, 403, what);
    }
    assert.deepEqual(events, attempts.map(() => "refused"));
    assert.equal(proxy.connected, false);
    assert.deepEqual(sentToBrowser(), []);
  } finally {
    await proxy.close();
  }
});

test("plain HTTP gets an empty 404: no listing of pages, no version, no CORS answer", async () => {
  const { proxy } = await rig();
  try {
    for (const path of ["/", "/json", "/json/version", "/json/list", proxy.endpoint.slice(proxy.endpoint.lastIndexOf("/"))]) {
      const answer = await new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: proxy.port, path, method: "GET", headers: { Authorization: proxy.authorization.reveal(), Origin: "https://evil.example" } }, res => {
          let body = "";
          res.on("data", (chunk: Buffer) => { body += chunk.toString(); });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        });
        req.on("error", reject);
        req.end();
      });
      assert.equal(answer.status, 404, path);
      assert.equal(answer.body, "", path);
      assert.equal(Object.keys(answer.headers).some(name => name.startsWith("access-control-")), false, path);
    }
  } finally {
    await proxy.close();
  }
});

test("one caller at a time; when it leaves, the next holder of the secret may come in", async () => {
  const { proxy } = await rig();
  try {
    const first = await dial(proxy.endpoint, auth(proxy));
    assert.equal(first.status, "open");
    assert.equal((await dial(proxy.endpoint, auth(proxy))).status, 403);
    (first as { socket: WebSocket }).socket.close();
    await wait();
    const second = await dial(proxy.endpoint, auth(proxy));
    assert.equal(second.status, "open");
    (second as { socket: WebSocket }).socket.terminate();
  } finally {
    await proxy.close();
  }
});

test("each proxy has its own port, path and secret", async () => {
  const a = await rig(), b = await rig();
  try {
    assert.notEqual(a.proxy.endpoint, b.proxy.endpoint);
    assert.notEqual(a.proxy.authorization.reveal(), b.proxy.authorization.reveal());
    // One agent's secret does not open another agent's door.
    assert.equal((await dial(b.proxy.endpoint, auth(a.proxy))).status, 403);
    assert.equal((await dial(a.proxy.endpoint.replace(String(a.proxy.port), String(b.proxy.port)), auth(a.proxy))).status, 403);
  } finally {
    await a.proxy.close();
    await b.proxy.close();
  }
});

test("closing the proxy drops the caller and frees the port; the browser going away closes the proxy", async () => {
  const closed = await rig();
  const inside = await dial(closed.proxy.endpoint, auth(closed.proxy));
  const dropped = new Promise<void>(resolve => (inside as { socket: WebSocket }).socket.once("close", () => resolve()));
  await closed.proxy.close();
  await dropped;
  assert.equal((await dial(closed.proxy.endpoint, auth(closed.proxy))).status, 0);     // nothing listens there any more

  const gone = await rig();
  const caller = await dial(gone.proxy.endpoint, auth(gone.proxy));
  const left = new Promise<void>(resolve => (caller as { socket: WebSocket }).socket.once("close", () => resolve()));
  gone.fromBrowser.destroy();       // the browser exited: its pipe ends
  await left;
  await wait();
  assert.equal((await dial(gone.proxy.endpoint, auth(gone.proxy))).status, 0);
});

test("with the filter on, a refused command is answered with an error and never reaches the browser", async () => {
  const { proxy, sentToBrowser } = await rig({ filter: { allowHostPorts: ["127.0.0.1:41000"] } });
  try {
    const { socket } = await dial(proxy.endpoint, auth(proxy)) as { socket: WebSocket };
    const refusal = next(socket);
    socket.send('{"id":7,"method":"Page.navigate","params":{"url":"file:///etc/passwd"},"sessionId":"S1"}');
    const answer = JSON.parse(await refusal) as { id: number; sessionId: string; error: { code: number; message: string } };
    assert.deepEqual([answer.id, answer.sessionId, answer.error.code], [7, "S1", -32000]);
    assert.match(answer.error.message, /^Refused by AgEnD: file:/);
    const second = next(socket);
    socket.send('{"id":8,"method":"Target.createTarget","params":{"url":"http://127.0.0.1:19280/ui"}}');
    assert.deepEqual(Object.keys(JSON.parse(await second) as object).sort(), ["error", "id"]);
    socket.send('{"id":9,"method":"Page.navigate","params":{"url":"http://127.0.0.1:41000/page"}}');
    socket.send('{"id":10,"method":"Runtime.evaluate","params":{"expression":"1"}}');
    await wait();
    assert.deepEqual(sentToBrowser(), ['{"id":9,"method":"Page.navigate","params":{"url":"http://127.0.0.1:41000/page"}}', '{"id":10,"method":"Runtime.evaluate","params":{"expression":"1"}}',]);
    socket.terminate();
  } finally {
    await proxy.close();
  }
});

test("only the container test's control passes a local-file command on, by an option nothing in the app sets", async () => {
  const { proxy, sentToBrowser } = await rig({ unfilteredForTest: true });
  try {
    const { socket } = await dial(proxy.endpoint, auth(proxy)) as { socket: WebSocket };
    socket.send('{"id":1,"method":"Page.navigate","params":{"url":"file:///etc/passwd"}}');
    await wait();
    assert.deepEqual(sentToBrowser(), ['{"id":1,"method":"Page.navigate","params":{"url":"file:///etc/passwd"}}']);
    socket.terminate();
  } finally {
    await proxy.close();
  }
});

test("nothing in the app asks for the door that passes everything on", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
  const users = files(src).filter(file => readFileSync(file, "utf-8").includes("unfilteredForTest")).map(file => file.slice(src.length + 1).replaceAll("\\", "/")).sort();
  // The option is declared and passed along in these two files, and set nowhere: the helper's start message has no
  // field for it, so the shell cannot ask for it even by mistake.
  assert.deepEqual(users, ["agent-browser/proxy.js", "agent-browser/session.js"]);
});

test("the door tells of each command it refuses by name and its own sentence, and knows the deepest command it passed on", async () => {
  const refused: Array<[string, string]> = [];
  const { proxy, sentToBrowser } = await rig({ onRefused: (method, reason) => refused.push([method, reason]) });
  try {
    const { socket } = await dial(proxy.endpoint, auth(proxy)) as { socket: WebSocket };
    socket.send('{"id":1,"method":"Browser.getVersion"}');
    socket.send('{"id":2,"method":"Runtime.callFunctionOn","params":{"arguments":[{"value":{"o":[{"k":"a","v":{"o":[{"k":"b","v":1}]}}]}}]}}');
    const answer = next(socket);
    socket.send('{"id":3,"method":"Network.loadNetworkResource","params":{"url":"file:///etc/passwd","secret":"never-logged"}}');
    await answer;
    await wait();
    assert.deepEqual(refused, [["Network.loadNetworkResource", "file:// addresses are not opened in the agent browser"]]);
    assert.ok(!JSON.stringify(refused).includes("never-logged") && !JSON.stringify(refused).includes("passwd"));
    assert.equal(sentToBrowser().length, 2);
    assert.deepEqual(proxy.deepest, { depth: 9, method: "Runtime.callFunctionOn" });
    // Counted by hand: 3 objects and 3 lists on the way down, 4 more objects, and the values "a", "b" and 1... twelve.
    assert.deepEqual(proxy.largest, { values: 12, method: "Runtime.callFunctionOn" });
    socket.terminate();
  } finally {
    await proxy.close();
  }
});
