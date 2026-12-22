import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loopbackRequest, loopbackTarget } from "../../src/loopback-http.js";

const listen = (handler: (req: IncomingMessage) => { status: number; body: string }): Promise<{ server: Server; port: number; seen: IncomingMessage[] }> => new Promise(resolve => {
  const seen: IncomingMessage[] = [];
  const server = createServer((req, res) => {
    seen.push(req);
    const { status, body } = handler(req);
    res.writeHead(status, { "Content-Type": "application/json" }).end(body);
  });
  server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port, seen }));
});
const close = (server: Server): Promise<void> => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

test("only plain http://127.0.0.1 is ever a target", () => {
  assert.equal(loopbackTarget("http://127.0.0.1:29411/health").port, "29411");
  assert.equal(loopbackTarget("http://127.0.0.1/health").port, "");
  for (const bad of ["https://127.0.0.1:1/x", "http://localhost:1/x", "http://127.0.0.2:1/x", "http://[::1]:1/x", "http://example.org/x", "http://127.0.0.1.example.org:1/x",
    "http://user:pw@127.0.0.1:1/x", "http://127.0.0.1@example.org/x", "file:///etc/passwd", "not a url"]) {
    assert.throws(() => loopbackTarget(bad), bad);
  }
});

test("a request reaches the server with its headers, and the answer comes back as it is", async () => {
  const { server, port, seen } = await listen(req => (req.url === "/moved" ? { status: 302, body: "" } : { status: 201, body: JSON.stringify({ ok: true }) }));
  try {
    const answer = await loopbackRequest(`http://127.0.0.1:${port}/auth/issue-code?x=1`, { method: "POST", headers: { "X-Agend-Token": "t".repeat(48) }, timeoutMs: 3000 });
    assert.deepEqual(answer, { status: 201, text: '{"ok":true}' });
    assert.deepEqual([seen[0]!.method, seen[0]!.url, seen[0]!.headers["x-agend-token"], seen[0]!.headers.host], ["POST", "/auth/issue-code?x=1", "t".repeat(48), `127.0.0.1:${port}`]);
    // A redirect is an answer, not somewhere to follow with the same headers.
    assert.equal((await loopbackRequest(`http://127.0.0.1:${port}/moved`, { timeoutMs: 3000 })).status, 302);
    assert.equal(seen.length, 2);
  } finally {
    await close(server);
  }
});

test("a refused address sends nothing, and a failure is named by kind only", async () => {
  await assert.rejects(loopbackRequest("http://example.org/", { headers: { Cookie: "s=secret-value" }, timeoutMs: 1000 }), /not a loopback address/);
  const { server, port } = await listen(() => ({ status: 200, body: "" }));
  await close(server);
  await assert.rejects(loopbackRequest(`http://127.0.0.1:${port}/health`, { headers: { Cookie: "s=secret-value" }, timeoutMs: 1000 }), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.equal(err.name, "ConnectionError");
    assert.ok(!err.message.includes("secret-value") && !err.message.includes(String(port)));
    return true;
  });
});

test("input that cannot be sent at all is refused at once, sends nothing, and leaves no timer behind", async () => {
  const { server, port, seen } = await listen(() => ({ status: 200, body: "{}" }));
  // An error that nothing catches would end this process; it is noted here instead, so the test can say so.
  const uncaught: unknown[] = [];
  const note = (err: unknown): void => { uncaught.push(err); };
  process.on("uncaughtException", note);
  try {
    // A line break in a header value: what a web token file with a stray newline in the middle would give.
    const unsendable: Array<Record<string, string>> = [{ "X-Agend-Token": "abc\ndef" }, { Cookie: "agend_session_0123456789abcdef=a\r\nX-Injected: 1" }, { "Bad Name": "x" }];
    for (const headers of unsendable) {
      await assert.rejects(loopbackRequest(`http://127.0.0.1:${port}/auth/issue-code`, { method: "POST", headers, timeoutMs: 60 }), (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.name, "RequestError");
        assert.ok(!err.message.includes("abc") && !err.message.includes("Injected"));
        return true;
      });
    }
    // Well past the time limit: a timer left armed would fire now, on a request that never existed.
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.deepEqual(uncaught, []);
    assert.equal(seen.length, 0, "something was sent");
    // The helper still works afterwards.
    assert.equal((await loopbackRequest(`http://127.0.0.1:${port}/health`, { timeoutMs: 2000 })).status, 200);
  } finally {
    process.off("uncaughtException", note);
    await close(server);
  }
});

test("the time limit is for the whole answer: one that keeps trickling in is cut off", async () => {
  // A server that sends a byte every 25 ms, for as long as it is allowed to.
  let writes = 0;
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    const timer = setInterval(() => { writes += 1; res.write(" "); }, 25);
    res.on("close", () => clearInterval(timer));
  });
  const port = await new Promise<number>(resolve => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
  try {
    const started = performance.now();
    await assert.rejects(loopbackRequest(`http://127.0.0.1:${port}/health`, { timeoutMs: 100 }), (err: unknown) => err instanceof Error && err.name === "TimeoutError");
    const took = performance.now() - started;
    assert.ok(took >= 90 && took < 1000, `took ${Math.round(took)} ms`);
    // The connection is dropped, not left to run on.
    const atCutOff = writes;
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.ok(writes - atCutOff <= 1, `the server kept writing: ${writes - atCutOff} more`);
    // An answer that arrives in time is not affected by the limit.
    const quick = await listen(() => ({ status: 200, body: "{}" }));
    try {
      assert.equal((await loopbackRequest(`http://127.0.0.1:${quick.port}/health`, { timeoutMs: 2000 })).status, 200);
    } finally {
      await close(quick.server);
    }
  } finally {
    await close(server);
  }
});

test("a proxy named by the environment never sees a credentialed request", async t => {
  // A stand-in proxy that counts whatever reaches it, as a plain request or as a CONNECT tunnel, and the fleet's stand-in.
  const proxy = await listen(() => ({ status: 502, body: "" }));
  let tunnels = 0;
  proxy.server.on("connect", (_req, socket) => { tunnels += 1; socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); });
  const reached = (): number => proxy.seen.length + tunnels;
  const fleet = await listen(() => ({ status: 200, body: JSON.stringify({ via: "direct" }) }));
  try {
    const module = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "loopback-http.js")).href;
    const url = `http://127.0.0.1:${fleet.port}/auth/session`;
    const env = { ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: `http://127.0.0.1:${proxy.port}`, http_proxy: `http://127.0.0.1:${proxy.port}`, NO_PROXY: "", no_proxy: "" };
    const child = (script: string): Promise<string> => new Promise((resolve, reject) =>
      execFile(process.execPath, ["--input-type=module", "-e", script], { env, timeout: 30_000 }, (error, out) => (error ? reject(error) : resolve(out.trim().split("\n").at(-1) ?? ""))));

    // Ours, in a process that has the proxy variables set: straight to the fleet, cookie and all.
    const ours = await child(`
      const { loopbackRequest } = await import(${JSON.stringify(module)});
      const answer = await loopbackRequest(${JSON.stringify(url)}, { headers: { Cookie: "agend_session_0123456789abcdef=the-cookie" }, timeoutMs: 5000 });
      console.log(JSON.parse(answer.text).via);`);
    assert.equal(ours, "direct");
    assert.equal(reached(), 0, "the proxy was contacted");
    assert.equal(fleet.seen.filter(req => req.headers.cookie === "agend_session_0123456789abcdef=the-cookie").length, 1);

    // The control: Node's own fetch in the same kind of process. If it does not go to the proxy either, this Node
    // ignores the variables and the lines above prove nothing.
    await child(`await fetch(${JSON.stringify(url)}, { signal: AbortSignal.timeout(5000) }).then(() => 0, () => 0); console.log("done");`);
    if (reached() === 0) t.skip("this Node does not send fetch through an environment proxy, so the comparison proves nothing here");
  } finally {
    await close(proxy.server);
    await close(fleet.server);
  }
});
