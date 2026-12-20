import { afterEach, describe, expect, it } from "vitest";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { connect as http2Connect, createSecureServer as createHttp2SecureServer } from "node:http2";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
type S3bRig = Awaited<ReturnType<typeof s3bRig>>;
import { makeTestCerts } from "./support/hub-init-fixtures.js";
import {
  assetVersion,
  isCompressibleAssetType,
  negotiateAssetEncoding,
  resetAssetVersion,
} from "../src/web-asset-version.js";
import { HubDirectoryResponseOwner, type HubDirectoryResponse, type HubDirectoryResponseListener } from "../src/hub/directory-response-owner.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  resetAssetVersion();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function h2Request(
  client: ReturnType<typeof http2Connect>,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = client.request(headers);
    let status = 0;
    const resHeaders: Record<string, string | string[] | undefined> = {};
    const chunks: Buffer[] = [];
    req.on("response", h => {
      status = Number(h[":status"] ?? 0);
      for (const [k, v] of Object.entries(h)) {
        if (!k.startsWith(":")) resHeaders[k] = v as string | string[] | undefined;
      }
    });
    req.on("data", chunk => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve({ status, headers: resHeaders, body: Buffer.concat(chunks) }));
    req.on("error", reject);
    if (body !== undefined) req.end(body);
    else req.end();
  });
}

describe("M-4849 W1-5: Accept-Encoding negotiation & BREACH MIME allowlist", () => {
  it("negotiates br / gzip / identity per RFC 9110 and respects q=0 and header bounds", () => {
    expect(negotiateAssetEncoding(undefined)).toBe("identity");
    expect(negotiateAssetEncoding("")).toBe("identity");
    expect(negotiateAssetEncoding("gzip, deflate, br")).toBe("br");
    expect(negotiateAssetEncoding("gzip, deflate")).toBe("gzip");
    expect(negotiateAssetEncoding("x-gzip")).toBe("gzip");
    expect(negotiateAssetEncoding("br;q=0, gzip;q=1")).toBe("gzip");
    expect(negotiateAssetEncoding("br;q=0, *;q=1")).toBe("gzip");
    expect(negotiateAssetEncoding("br;q=0, gzip;q=0")).toBe("identity");
    expect(negotiateAssetEncoding("br;q=0.5, gzip;q=0.9")).toBe("gzip");
    expect(negotiateAssetEncoding("br;q=0.8, gzip;q=0.8")).toBe("br");
    expect(negotiateAssetEncoding("br;q=invalid")).toBe("identity");
    expect(negotiateAssetEncoding("br".repeat(300))).toBe("identity");
  });

  it("only allows static JS/CSS/SVG MIME types and strictly excludes HTML, JSON, SSE, and binary formats", () => {
    expect(isCompressibleAssetType("text/javascript; charset=utf-8")).toBe(true);
    expect(isCompressibleAssetType("application/javascript; charset=utf-8")).toBe(true);
    expect(isCompressibleAssetType("text/css; charset=utf-8")).toBe(true);
    expect(isCompressibleAssetType("image/svg+xml")).toBe(true);
    expect(isCompressibleAssetType("text/html; charset=utf-8")).toBe(false);
    expect(isCompressibleAssetType("application/json; charset=utf-8")).toBe(false);
    expect(isCompressibleAssetType("text/event-stream; charset=utf-8")).toBe(false);
    expect(isCompressibleAssetType("image/png")).toBe(false);
    expect(isCompressibleAssetType("font/woff2")).toBe(false);
  });
});

describe("M-4849 W1-5: Pre-compressed static assets, BREACH exclusions, and HTTP/2", () => {
  async function startH2Hub() {
    resetAssetVersion();
    const certs = makeTestCerts();
    const certs2 = makeTestCerts();
    let rig!: S3bRig;
    const h2Sessions = new Set<import("node:http2").ServerHttp2Session>();
    const rawSockets = new Set<import("node:net").Socket>();
    const wss = new WebSocketServer({ noServer: true, clientTracking: false });
    const server = createHttp2SecureServer(
      { key: readFileSync(certs.key), cert: readFileSync(certs.cert), minVersion: "TLSv1.2", allowHTTP1: true },
      (req, res) => {
        if (!rig.http.handle(req as unknown as IncomingMessage, res as unknown as ServerResponse)) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end("not found");
        }
      },
    );
    server.on("session", s => { h2Sessions.add(s); s.once("close", () => h2Sessions.delete(s)); });
    server.on("connection", s => { rawSockets.add(s); s.once("close", () => rawSockets.delete(s)); });
    (server as unknown as { on(e: "upgrade", fn: (req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => void): void })
      .on("upgrade", (req, socket, head) => {
        wss.handleUpgrade(req, socket, head, ws => { ws.send("ws-ok"); ws.close(); });
      });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const origin = `https://127.0.0.1:${port}`;
    rig = await s3bRig({ webOrigin: origin });
    cleanups.push(async () => {
      for (const s of h2Sessions) s.destroy();
      for (const s of rawSockets) s.destroy();
      await new Promise<void>(r => server.close(() => r()));
      await rig.close();
      rmSync(certs.dir, { recursive: true, force: true });
      rmSync(certs2.dir, { recursive: true, force: true });
    });
    return { server, rig, certs, certs2, port, origin };
  }

  it("serves br/gzip/identity static assets with Vary, distinct ETags, 304, versioned CSS, and BREACH exclusions over HTTP/2 and HTTP/1.1", async () => {
    const { server, rig, certs, certs2, port, origin } = await startH2Hub();
    const ver = assetVersion();
    const ca = readFileSync(certs.caCert);
    const client = http2Connect(origin, { ca, servername: "hub.example.test" });
    cleanups.push(() => { client.destroy(); });

    // Confirm ALPN h2 negotiated.
    await new Promise<void>((res, rej) => { client.once("connect", () => res()); client.once("error", rej); });
    expect((client.socket as import("node:tls").TLSSocket).alpnProtocol).toBe("h2");

    // 1. BREACH exclusion: HTML shell with per-request CSP nonce MUST NEVER be compressed.
    const shell = await h2Request(client, { ":path": "/ui/hub", "accept-encoding": "br, gzip" });
    expect(shell.status).toBe(200);
    expect(shell.headers["content-encoding"]).toBeUndefined();
    expect(shell.headers["content-type"]).toContain("text/html");
    expect(shell.body.toString("utf8")).toContain(`v-${ver}`);

    // 2. BREACH exclusion: /hub/v1/session JSON MUST NEVER be compressed.
    const sess = await h2Request(client, { ":path": "/hub/v1/session", "accept-encoding": "br, gzip" });
    expect(sess.status).toBe(200);
    expect(sess.headers["content-encoding"]).toBeUndefined();
    expect(sess.headers["content-type"]).toContain("application/json");

    // 3. Static /assets/v-<V>/app.css: br vs gzip vs identity, and versioned CSS url() preserved inside compressed body.
    const cssId = await h2Request(client, { ":path": `/assets/v-${ver}/app.css` });
    const cssBr = await h2Request(client, { ":path": `/assets/v-${ver}/app.css`, "accept-encoding": "br, gzip" });
    const cssGz = await h2Request(client, { ":path": `/assets/v-${ver}/app.css`, "accept-encoding": "gzip" });
    expect(cssId.status).toBe(200);
    expect(cssId.headers["content-encoding"]).toBeUndefined();
    expect(cssId.headers["vary"]).toBe("Accept-Encoding");
    expect(cssBr.status).toBe(200);
    expect(cssBr.headers["content-encoding"]).toBe("br");
    expect(cssBr.headers["vary"]).toBe("Accept-Encoding");
    expect(cssBr.body.length).toBeLessThan(cssId.body.length / 3);
    const cssBrPlain = brotliDecompressSync(cssBr.body);
    expect(cssBrPlain.equals(cssId.body)).toBe(true);
    // Versioned CSS with url("/assets/...") must preserve rewritten versioned URLs inside its compressed body.
    const tokBr = await h2Request(client, { ":path": `/assets/v-${ver}/tokens.css`, "accept-encoding": "br, gzip" });
    expect(tokBr.status).toBe(200);
    expect(tokBr.headers["content-encoding"]).toBe("br");
    expect(brotliDecompressSync(tokBr.body).toString("utf8")).toContain(`/assets/v-${ver}/inter.woff2`);
    expect(cssGz.status).toBe(200);
    expect(cssGz.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(cssGz.body).equals(cssId.body)).toBe(true);
    expect(cssBr.headers.etag).not.toBe(cssId.headers.etag);
    expect(cssGz.headers.etag).not.toBe(cssId.headers.etag);
    expect(cssBr.headers.etag).not.toBe(cssGz.headers.etag);

    // 4. Static /ui/js/panel-hub.js (plain + versioned): br + distinct ETag + 304 + HEAD.
    const jsId = await h2Request(client, { ":path": "/ui/js/panel-hub.js" });
    const jsBr = await h2Request(client, { ":path": `/ui/js/v-${ver}/panel-hub.js`, "accept-encoding": "br, gzip" });
    expect(jsBr.status).toBe(200);
    expect(jsBr.headers["content-encoding"]).toBe("br");
    expect(jsBr.headers["vary"]).toBe("Accept-Encoding");
    expect(jsBr.headers["cache-control"]).toContain("immutable");
    expect(jsBr.body.length).toBeLessThan(jsId.body.length / 3);
    expect(brotliDecompressSync(jsBr.body).equals(jsId.body)).toBe(true);

    const jsPlainBr = await h2Request(client, { ":path": "/ui/js/panel-hub.js", "accept-encoding": "br" });
    const js304 = await h2Request(client, {
      ":path": "/ui/js/panel-hub.js",
      "accept-encoding": "br",
      "if-none-match": String(jsPlainBr.headers.etag),
    });
    expect(js304.status).toBe(304);
    expect(js304.headers["vary"]).toBe("Accept-Encoding");
    expect(js304.body.length).toBe(0);
    // Mismatched encoding ETag must NOT 304.
    const jsMismatch = await h2Request(client, {
      ":path": "/ui/js/panel-hub.js",
      "accept-encoding": "br",
      "if-none-match": String(jsId.headers.etag),
    });
    expect(jsMismatch.status).toBe(200);
    expect(jsMismatch.headers["content-encoding"]).toBe("br");

    const jsHead = await h2Request(client, { ":method": "HEAD", ":path": `/ui/js/v-${ver}/panel-hub.js`, "accept-encoding": "br" });
    expect(jsHead.status).toBe(200);
    expect(jsHead.headers["content-encoding"]).toBe("br");
    expect(Number(jsHead.headers["content-length"])).toBe(jsBr.body.length);
    expect(jsHead.body.length).toBe(0);

    // 5. SSE /hub/v1/rooms/events over HTTP/2: no Connection header crash, uncompressed text/event-stream.
    rig.addPerson("alice");
    const session = await rig.signIn("alice");
    const sseReq = client.request({
      ":path": "/hub/v1/rooms/events",
      cookie: session.cookie,
      "accept-encoding": "br, gzip",
    });
    const sseMeta = await new Promise<{ status: number; type: string; enc: unknown; conn: unknown }>((resolve, reject) => {
      sseReq.on("response", h => resolve({
        status: Number(h[":status"]),
        type: String(h["content-type"] ?? ""),
        enc: h["content-encoding"],
        conn: h["connection"],
      }));
      sseReq.on("error", reject);
    });
    expect(sseMeta.status).toBe(200);
    expect(sseMeta.type).toContain("text/event-stream");
    expect(sseMeta.enc).toBeUndefined();
    expect(sseMeta.conn).toBeUndefined();
    sseReq.close();

    // 6. HTTP/1.1 fallback on the same listener (with explicit ALPN http/1.1 negotiation).
    const h1 = await new Promise<{ status: number; httpVersion: string; alpn: string | false | null; enc: string | undefined }>((resolve, reject) => {
      const req = httpsRequest({
        host: "127.0.0.1", port, servername: "hub.example.test", ca, agent: false, ALPNProtocols: ["http/1.1"],
        path: `/assets/v-${ver}/app.js`, headers: { "Accept-Encoding": "gzip" },
      } as import("node:https").RequestOptions & { ALPNProtocols: string[] }, res => {
        res.resume();
        res.on("end", () => resolve({
          status: res.statusCode!,
          httpVersion: res.httpVersion,
          alpn: (res.socket as import("node:tls").TLSSocket).alpnProtocol,
          enc: res.headers["content-encoding"],
        }));
      });
      req.on("error", reject);
      req.end();
    });
    expect(h1.status).toBe(200);
    expect(h1.httpVersion).toBe("1.1");
    expect(h1.alpn).toBe("http/1.1");
    expect(h1.enc).toBe("gzip");

    // 7. WebSocket upgrade over HTTP/1.1 on the same Http2SecureServer listener.
    const ws = new WebSocket(`wss://127.0.0.1:${port}/hub/v1/agents/connect`, undefined, { ca, servername: "hub.example.test" } as import("ws").ClientOptions);
    const wsMsg = await new Promise<string>((resolve, reject) => {
      ws.once("message", m => resolve(m.toString()));
      ws.once("error", reject);
    });
    expect(wsMsg).toBe("ws-ok");
    await new Promise<void>(r => ws.once("close", () => r()));

    // 8. Live setSecureContext cert swap preserves ALPN h2 and http/1.1.
    server.setSecureContext({ key: readFileSync(certs2.key), cert: readFileSync(certs2.cert), minVersion: "TLSv1.2" });
    const ca2 = readFileSync(certs2.caCert);
    const client2 = http2Connect(origin, { ca: ca2, servername: "hub.example.test" });
    cleanups.push(() => { client2.destroy(); });
    await new Promise<void>((res, rej) => { client2.once("connect", () => res()); client2.once("error", rej); });
    expect((client2.socket as import("node:tls").TLSSocket).alpnProtocol).toBe("h2");
    const afterSwap = await h2Request(client2, { ":path": "/hub/v1/session" });
    expect(afterSwap.status).toBe(200);
  });
});

describe("M-4849 W1-5: HubDirectoryResponseOwner over HTTP/2", () => {
  function deferred<T = void>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
  }

  it("captures an HTTP/2 Save even with an open sibling SSE stream, rebinds the same port, flushes Set-Cookie, and drains cleanly", async () => {
    const certs = makeTestCerts();
    const owner = new HubDirectoryResponseOwner();
    const entered = deferred<HubDirectoryResponse>();
    const sseStarted = deferred();
    const sseClosed = deferred();
    let listener!: HubDirectoryResponseListener;

    const server = createHttp2SecureServer(
      { key: readFileSync(certs.key), cert: readFileSync(certs.cert), minVersion: "TLSv1.2", allowHTTP1: true },
      (req, res) => {
        const im = req as unknown as IncomingMessage, sr = res as unknown as ServerResponse;
        if (!listener.enter(im, sr)) return;
        if (im.url === "/sse") {
          sr.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
          sr.write(": open\n\n");
          sr.once("close", () => sseClosed.resolve());
          sseStarted.resolve();
          return;
        }
        im.resume();
        im.once("end", () => {
          entered.resolve(listener.capture(im, sr, () => true));
        });
      },
    );
    listener = owner.listener(server);
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const ca = readFileSync(certs.caCert);
    const client = http2Connect(`https://127.0.0.1:${port}`, { ca, servername: "hub.example.test" });
    client.on("error", () => {});
    cleanups.push(async () => {
      client.destroy();
      try { await owner.close(); } finally { await listener.close(); rmSync(certs.dir, { recursive: true, force: true }); }
    });

    // Open a sibling SSE stream on the SAME H2 session before clicking Save.
    const goawaySeen = deferred<number>();
    client.once("goaway", (_code, lastStreamID) => goawaySeen.resolve(lastStreamID));
    const sse = client.request({ ":path": "/sse" });
    sse.on("error", () => {});
    sse.resume();
    await sseStarted.promise;

    // Submit Save POST on the same H2 session.
    const savePromise = h2Request(client, { ":method": "POST", ":path": "/held", "content-type": "application/json" }, "{}");
    const lease = await entered.promise;
    await sseClosed.promise; // sibling SSE stream was cancelled cleanly during capture
    expect(await goawaySeen.promise).toBeGreaterThan(0);

    let oldServerClosed = false;
    server.once("close", () => { oldServerClosed = true; });
    expect(owner.pending).toBe(1);
    await listener.close();
    expect(server.listening).toBe(false);
    expect(oldServerClosed).toBe(false);
    expect(lease.current()).toBe(true);

    // Rebind exact same port with a new listener while the old Save response is still owned.
    const successor = createHttpsServer({ key: readFileSync(certs.key), cert: readFileSync(certs.cert) }, (_req, res) => res.end("new"));
    await new Promise<void>((res, rej) => { successor.once("error", rej); successor.listen(port, "127.0.0.1", res); });
    cleanups.push(() => new Promise<void>((res, rej) => successor.close(e => e ? rej(e) : res())));

    const cookie = "__Host-fictional=opaque; Path=/; Secure; HttpOnly; SameSite=Strict";
    const sending = lease.reply(() => ({ status: 200, json: '{"ok":true}', cookie }), () => true);
    const saveReply = await savePromise;
    await sending;

    expect(saveReply.status).toBe(200);
    expect(saveReply.body.toString("utf8")).toBe('{"ok":true}');
    expect(saveReply.headers["set-cookie"]).toEqual([cookie]);
    expect(oldServerClosed).toBe(true);
    expect(owner.pending).toBe(0);
  });

  it("sends GOAWAY on HTTP/2 capture and aborts the Save lease if a companion stream still enters afterward, leaking zero Set-Cookie bytes", async () => {
    const certs = makeTestCerts();
    const owner = new HubDirectoryResponseOwner();
    const entered = deferred<HubDirectoryResponse>();
    const companionReady = deferred<() => void>();
    let listener!: HubDirectoryResponseListener;

    const server = createHttp2SecureServer(
      { key: readFileSync(certs.key), cert: readFileSync(certs.cert), minVersion: "TLSv1.2", allowHTTP1: true },
      (req, res) => {
        const im = req as unknown as IncomingMessage, sr = res as unknown as ServerResponse;
        if (im.url === "/companion") {
          // Simulate a companion stream arriving in flight right as capture() completes (before peer acts on GOAWAY).
          companionReady.resolve(() => { listener.enter(im, sr); });
          return;
        }
        if (!listener.enter(im, sr)) return;
        im.resume();
        im.once("end", () => { entered.resolve(listener.capture(im, sr, () => true)); });
      },
    );
    listener = owner.listener(server);
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const ca = readFileSync(certs.caCert);
    const client = http2Connect(`https://127.0.0.1:${port}`, { ca, servername: "hub.example.test" });
    client.on("error", () => {});
    cleanups.push(async () => {
      client.destroy();
      try { await owner.close(); } finally { await listener.close(); rmSync(certs.dir, { recursive: true, force: true }); }
    });

    const savePromise = h2Request(client, { ":method": "POST", ":path": "/held", "content-type": "application/json" }, "{}").catch(() => null);
    const companion = client.request({ ":path": "/companion" });
    companion.on("error", () => {});
    companion.end();

    const [lease, enterCompanion] = await Promise.all([entered.promise, companionReady.promise]);
    expect(lease.current()).toBe(true);

    enterCompanion();
    expect(lease.current()).toBe(false);
    await expect(lease.reply(() => ({ status: 200, json: '{"ok":true}', cookie: "__Host-x=1" }), () => true)).rejects.toThrow();
    const saved = await savePromise;
    expect(saved === null || (saved.status === 0 && saved.headers["set-cookie"] === undefined && saved.body.length === 0)).toBe(true);
    await owner.close();
    expect(owner.pending).toBe(0);
  });
});
