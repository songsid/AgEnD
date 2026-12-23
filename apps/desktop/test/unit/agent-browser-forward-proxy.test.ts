import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { test } from "node:test";
import { ForwardProxy, type ForwardProxyOptions } from "../../src/agent-browser/forward-proxy.js";

const listen = (body: string): Promise<{ server: Server; port: number; hits: () => number }> => new Promise(resolve => {
  let hits = 0;
  const server = createServer((_req, res) => { hits += 1; res.writeHead(200, { "Content-Type": "text/plain" }).end(body); });
  server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port, hits: () => hits }));
});
const close = (server: Server): Promise<void> => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

/** An `http://` request through the proxy, as a browser sends it: the whole address as the request target. */
const through = (proxy: ForwardProxy, url: string): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port: proxy.port, method: "GET", path: url, headers: { Host: new URL(url).host } }, res => {
    let body = "";
    res.on("data", (chunk: Buffer) => { body += chunk.toString(); });
    res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
  });
  req.on("error", reject);
  req.end();
});
/** A CONNECT through the proxy: the status line it answers with. */
const tunnel = (proxy: ForwardProxy, target: string): Promise<string> => new Promise(resolve => {
  const socket = connect({ host: "127.0.0.1", port: proxy.port }, () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
  let text = "";
  socket.on("data", (chunk: Buffer) => { text += chunk.toString(); if (text.includes("\r\n")) { resolve(text.split("\r\n")[0]!); socket.destroy(); } });
  socket.on("error", () => resolve("error"));
  socket.on("close", () => resolve(text.split("\r\n")[0] ?? ""));
});

async function withProxy(options: ForwardProxyOptions, run: (proxy: ForwardProxy, refused: string[]) => Promise<void>): Promise<void> {
  const refused: string[] = [];
  const proxy = await ForwardProxy.listen({ ...options, onRefused: why => refused.push(why) });
  try { await run(proxy, refused); } finally { await proxy.close(); }
}

test("this computer and the local network are refused, by address and by any name that leads there", async () => {
  const local = await listen("a local service");
  try {
    const resolve = async (host: string): Promise<string[]> => {
      if (host === "public.example") return ["93.184.216.34"];
      if (host === "rebind.example") return ["127.0.0.1"];                  // a public-looking name for this computer
      if (host === "mixed.example") return ["93.184.216.34", "10.0.0.5"];   // one address of two is private
      if (host === "meta.example") return ["169.254.169.254"];
      if (host === "localhost") return ["127.0.0.1"];
      throw new Error("ENOTFOUND");
    };
    await withProxy({ resolve }, async (proxy, refused) => {
      const targets = [`http://127.0.0.1:${local.port}/`, `http://localhost:${local.port}/`, `http://rebind.example:${local.port}/`, `http://mixed.example:${local.port}/`,
        `http://meta.example/latest/meta-data/`, `http://[::1]:${local.port}/`, `http://10.1.2.3/`, `http://192.168.1.1/`, `http://nowhere.example/`];
      for (const url of targets) {
        const answer = await through(proxy, url);
        assert.equal(answer.status, 403, url);
        assert.ok(!answer.body.includes("a local service"), url);
      }
      for (const target of [`127.0.0.1:${local.port}`, `rebind.example:${local.port}`, `[::1]:${local.port}`, "192.168.1.1:443", "localhost:443"]) {
        assert.match(await tunnel(proxy, target), /^HTTP\/1\.1 403/, target);
      }
      assert.equal(local.hits(), 0, "a refused request reached the local service");
      assert.equal(refused.length, targets.length + 5);
      assert.ok(refused.includes("loopback") && refused.includes("private") && refused.includes("link-local") && refused.includes("name not found"));
    });
  } finally {
    await close(local.server);
  }
});

test("the allowed test server is reached, and only on its own port", async () => {
  const site = await listen("the test page");
  const other = await listen("another local service");
  try {
    await withProxy({ allowHostPorts: [`127.0.0.1:${site.port}`] }, async proxy => {
      assert.deepEqual(await through(proxy, `http://127.0.0.1:${site.port}/page?x=1`), { status: 200, body: "the test page" });
      assert.equal((await through(proxy, `http://127.0.0.1:${other.port}/`)).status, 403);
      assert.match(await tunnel(proxy, `127.0.0.1:${site.port}`), /^HTTP\/1\.1 200/);
      assert.match(await tunnel(proxy, `127.0.0.1:${other.port}`), /^HTTP\/1\.1 403/);
      assert.equal(other.hits(), 0);
    });
  } finally {
    await close(site.server);
    await close(other.server);
  }
});

test("the connection goes to the address that was judged, not to wherever the name points next", async () => {
  const site = await listen("the test page");
  try {
    // The name is allowed for this port and resolves to the test server here. The proxy must use what IT resolved.
    let asked = 0;
    const resolve = async (): Promise<string[]> => { asked += 1; return ["127.0.0.1"]; };
    await withProxy({ resolve, allowHostPorts: [`site.test:${site.port}`] }, async proxy => {
      assert.deepEqual(await through(proxy, `http://site.test:${site.port}/`), { status: 200, body: "the test page" });
      assert.equal(asked, 1);
    });
  } finally {
    await close(site.server);
  }
});

test("what is not a proxy request is refused without a connection being made", async () => {
  await withProxy({}, async proxy => {
    assert.equal((await through(proxy, "http://example.org:0/")).status, 403);
    const raw = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: proxy.port, method: "GET", path: "/relative/path" }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on("error", reject);
      req.end();
    });
    assert.equal(raw, 400);
    assert.match(await tunnel(proxy, "no-port.example"), /^HTTP\/1\.1 400/);
    assert.match(await tunnel(proxy, "example.org:99999"), /^HTTP\/1\.1 403/);
  });
});
