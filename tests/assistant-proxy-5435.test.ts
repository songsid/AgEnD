import { execFile, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as http } from "node:http";
import { createServer as https } from "node:https";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { expect, it } from "vitest";
import { assistantProxy } from "../src/connect/assistant-daemon.js";

const origin = new URL("https://fleet.example.org");
it("uses proxy priority, suffix boundaries and port-aware bypasses", () => {
  const env = { HTTPS_PROXY: "https://first", HTTP_PROXY: "http://fallback" };
  for (const NO_PROXY of ["*", ".example.org", "other, fleet.example.org:443"])
    expect(assistantProxy(origin, { ...env, NO_PROXY })).toBeUndefined();
  expect(assistantProxy(origin, { ...env, NO_PROXY: "ample.org,example.org:80" })?.hostname).toBe("first");
  expect(assistantProxy(origin, { HTTP_PROXY: env.HTTP_PROXY })?.hostname).toBe("fallback");
  expect(() => assistantProxy(origin, { HTTPS_PROXY: "bad proxy" })).toThrow(/^proxy$/);
});

// Parse protocol records separately from diagnostics. Keep the original bytes
// for redaction checks, including warnings and malformed lines.
function records(output: string): unknown[] {
  const events: unknown[] = [];
  for (const line of output.split(/\r?\n/)) {
    try { events.push(JSON.parse(line)); } catch { /* non-JSON diagnostic */ }
  }
  return events;
}

it("ignores warning lines without accepting quoted ready text as a record", () => {
  const warning = '(node:1) ExperimentalWarning: SQLite';
  const diagnostic = 'debug: {"type":"ready"}';
  expect(records([warning, diagnostic, '{"error":"refused"}'].join("\n"))).toEqual([{ error: "refused" }]);
  expect(records([warning, '{"type":"ready"}', diagnostic].join("\r\n"))).toEqual([{ type: "ready" }]);
});

// CI exercises the source. The release check uses the same cases with the compiled entry.
const entry = process.env.AGEND_CHECK_BUILT_ASSISTANT === "1"
  ? ["dist/connect/assistant-daemon.js"] : ["--import", "tsx", "src/connect/assistant-daemon.ts"];
function run(home: string, address: string, env: NodeJS.ProcessEnv, stdin?: string,
  args = stdin ? [] : ["--token-command", join(home, "get token")]) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, [...entry, address, join(home, "queue"), ...args], {
      env: { HOME: home, AGEND_HOME: home, PATH: process.env.PATH, ...env },
      timeout: 12000, killSignal: "SIGKILL",
    }, (err, stdout, stderr) => {
      if (err?.killed) reject(Error("daemon timeout"));
      else resolve(stdout + "\n" + stderr);
    });
    child.stdin?.end(stdin);
  });
}

const modes = ["command", "stdin-bypass", "invalid-helper-output", "ticket-command"] as const;
type Mode = typeof modes[number];

it.each(modes)("checks both TLS legs and credential redaction (%s)", async mode => {
  // Ubuntu 26.04 can reset a loopback CONNECT tunnel during the TLS handshake
  // (M-4816, M-4857). Use a fresh fixture only for a handshake reset. Each
  // attempt still checks raw output for leaks and the last must pass in full.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await checkTunnel(mode, true) !== "reset") return;
  }
  await checkTunnel(mode, false);
}, 45000);

async function checkTunnel(mode: Mode, canRetry: boolean) {
  const root = mkdtempSync(join(tmpdir(), "assistant-5435-"));
  mkdirSync(join(root, "queue"), { mode: 0o700 });
  const key = join(root, "key"), cert = join(root, "cert");
  const token = randomBytes(32).toString("hex"), ticket = randomBytes(32).toString("hex"), epoch = randomUUID();
  const bypass = mode === "stdin-bypass";
  const via = new Set<number>(), legs: string[] = [];
  const proxy = http();
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", key,
    "-out", cert, "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  const server = https({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    legs.push("ticket:" + via.has(req.socket.remotePort!));
    if (req.headers.authorization !== "Bearer " + token || req.url !== "/mcp/fleet/events/ticket" || legs.length > 1) {
      res.writeHead(401).end();
      return;
    }
    res.end(JSON.stringify({ ticket, epoch, after: 0 }));
  });
  let reset = false, reconnectReset = false;
  server.on("tlsClientError", (error: NodeJS.ErrnoException) => {
    if (error.code !== "ECONNRESET") return;
    reset = true;
    // The helper can lose its second ticket POST before it reaches HTTP.
    // Only the third tunnel after the two verified proxied legs qualifies.
    reconnectReset = via.size === 3 && legs.length === 2 &&
      legs[0] === "ticket:true" && legs[1] === "ws:true";
  });
  const ws = new WebSocketServer({ server, path: "/mcp/fleet/events" });
  ws.on("connection", (socket, req) => {
    legs.push("ws:" + via.has(req.socket.remotePort!));
    socket.once("message", () => {
      if (req.headers.authorization !== "Bearer " + ticket) return socket.close();
      socket.send(JSON.stringify({ type: "ready", epoch, high: 0, oldest: 0 }));
      // A close immediately after send can race the proxied frame. A pong
      // proves the client processed the preceding frame before we disconnect.
      socket.once("pong", () => socket.close()); // reconnect once, then the ticket route refuses
      socket.ping();
    });
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    proxy.on("connect", (req, socket, head) => {
      if (req.url !== "127.0.0.1:" + port || req.headers.authorization) return socket.destroy();
      const upstream = connect(port, "127.0.0.1", () => {
        via.add(upstream.localPort!);
        socket.write("HTTP/1.1 200 OK\r\n\r\n");
        upstream.write(head);
        socket.pipe(upstream).pipe(socket);
      });
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
      socket.on("close", () => upstream.destroy());
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const address = "https://127.0.0.1:" + port;
    const helper = join(root, "get token");
    if (mode === "ticket-command") {
      // Only this local executable has the synthetic bearer. It injects it
      // into its own HTTPS POST and returns just the body on success.
      const proxyModule = createRequire(import.meta.url).resolve("https-proxy-agent");
      writeFileSync(helper, `#!/usr/bin/env node
const { HttpsProxyAgent } = require(${JSON.stringify(proxyModule)});
if (process.argv.length !== 2) process.exit(2);
console.error("private-helper-diagnostic");
const req = require("node:https").request("${address}/mcp/fleet/events/ticket", {
  method: "POST", agent: new HttpsProxyAgent(process.env.HTTPS_PROXY),
  headers: { authorization: "Bearer ${token}", "content-type": "application/json" }
}, res => {
  if (res.statusCode !== 200) process.exit(1);
  res.pipe(process.stdout);
});
req.end(JSON.stringify({ mode: "messages" }));
`, { mode: 0o700 });
      const output = await run(root, address, { NODE_EXTRA_CA_CERTS: cert,
        HTTPS_PROXY: "http://127.0.0.1:" + (proxy.address() as AddressInfo).port }, undefined, ["--ticket-command", helper]);
      expect(output).not.toContain(token);
      expect(output).not.toContain(ticket);
      expect(output).not.toContain("private-helper-diagnostic");
      if (canRetry && reset && (legs.length === 0 || legs.length === 2) && legs.every(leg => leg === "ticket:true")) {
        expect(records(output)).toEqual([{ error: "credential" }]);
        return "reset";
      }
      expect(records(output)).toContainEqual({ type: "ready", epoch, high: 0, oldest: 0 });
      expect(records(output)).toContainEqual({ error: "credential" });
      if (canRetry && reconnectReset && via.size === 3 && legs.length === 2) return "reset";
      expect(legs).toEqual(["ticket:true", "ws:true", "ticket:true"]);
      return;
    }
    if (mode === "invalid-helper-output") {
      // Exit zero with a header-safe diagnostic. Only token validation stops
      // this value from being sent as a bearer to the trusted TLS fixture.
      const diagnostic = "vault-error-" + token;
      writeFileSync(helper, "#!/bin/sh\necho " + diagnostic + "\n", { mode: 0o700 });
      const output = await run(root, address, { NODE_EXTRA_CA_CERTS: cert });
      expect(legs).toEqual([]);
      expect(output).not.toContain(token);
      expect(records(output)).toContainEqual({ error: "credential" });
      return;
    }
    writeFileSync(helper, '#!/bin/sh\necho called >> "$HOME/calls"\necho ' + token + ' >&2\necho ' + token + '\n', { mode: 0o700 });
    const url = "http://127.0.0.1:" + (proxy.address() as AddressInfo).port;
    const output = await run(root, address, { NODE_EXTRA_CA_CERTS: cert, HTTPS_PROXY: url,
      NO_PROXY: bypass ? "127.0.0.1" : "" }, bypass ? token : undefined);
    expect(output).not.toContain(token);
    expect(output).not.toContain(ticket);
    if (canRetry && reset && !bypass && legs.length === 2 && legs.every(leg => leg === "ticket:true")) {
      expect(records(output)).toEqual([{ error: "refused" }]);
      expect(readFileSync(join(root, "calls"), "utf8")).toBe("called\ncalled\n");
      return "reset";
    }
    expect(records(output)).toContainEqual({ type: "ready", epoch, high: 0, oldest: 0 });
    expect(records(output)).toContainEqual({ error: "refused" });
    expect(legs).toEqual(["ticket:" + !bypass, "ws:" + !bypass, "ticket:" + !bypass]);
    if (!bypass) expect(readFileSync(join(root, "calls"), "utf8")).toBe("called\ncalled\n");
    else expect(via.size).toBe(0);
    writeFileSync(helper, "#!/bin/sh\necho " + token + "\necho " + token + " >&2\nexit 1\n");
    const failed = await run(root, address, {});
    expect(failed).not.toContain(token);
    expect(records(failed)).toContainEqual({ error: "credential" });
    expect(legs).toHaveLength(3);
  } finally {
    for (const client of ws.clients) client.terminate();
    ws.close();
    server.closeAllConnections();
    server.close();
    proxy.close();
    rmSync(root, { recursive: true, force: true });
  }
}

it("rejects mixed or missing credential sources before invoking a helper", async () => {
  const home = mkdtempSync(join(tmpdir(), "assistant-methods-"));
  try {
    mkdirSync(join(home, "queue"), { mode: 0o700 });
    const helper = join(home, "helper");
    writeFileSync(helper, '#!/bin/sh\necho called > "$HOME/called"\n', { mode: 0o700 });
    const token = randomBytes(32).toString("hex");
    const a = ["--token-command", helper], b = ["--ticket-command", helper];
    for (const args of [[], [...a, ...b], [...b, ...b], [...a, ...a], a, b]) {
      const output = await run(home, origin.origin, {}, args.length === 2 ? token : "", args);
      expect(records(output)).toContainEqual({ error: "arguments" });
      expect(output).not.toContain(token);
    }
    expect(existsSync(join(home, "called"))).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 30000);

it("rejects malformed, invalid or failed ticket output without logging it", async () => {
  const home = mkdtempSync(join(tmpdir(), "assistant-body-"));
  try {
    mkdirSync(join(home, "queue"), { mode: 0o700 });
    const helper = join(home, "helper");
    const secret = randomBytes(32).toString("hex");
    const valid = { ticket: secret, epoch: randomUUID(), after: 0 };
    for (const [body, status] of [[secret, 0], [JSON.stringify({ ...valid, after: -1 }), 0],
      [JSON.stringify({ ...valid, epoch: secret }), 0], [JSON.stringify({ ...valid, ticket: "bad-" + secret }), 0],
      [JSON.stringify(valid), 1]] as const) {
      writeFileSync(helper, "#!/bin/sh\necho '" + body + "'\necho " + secret + " >&2\nexit " + status + "\n", { mode: 0o700 });
      const output = await run(home, "https://127.0.0.1:1", {}, undefined, ["--ticket-command", helper]);
      expect(output).not.toContain(secret);
      expect(records(output)).toContainEqual({ error: status ? "credential" : "ticket" });
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 30000);

it("names the private queue fix before helper execution and never edits permissions", async () => {
  const home = mkdtempSync(join(tmpdir(), "assistant with spaces-"));
  try {
    const queue = join(home, "queue"), db = join(queue, "received.sqlite");
    const check = async () => {
      const output = await run(home, origin.origin, {}, undefined, ["--ticket-command", join(home, "absent")]);
      expect(output).toContain("chmod 700 '" + queue + "'");
      expect(output).toContain("600");
    };
    await check();
    expect(existsSync(queue)).toBe(false);
    mkdirSync(queue, { mode: 0o700 });
    chmodSync(queue, 0o750);
    await check();
    expect(existsSync(db)).toBe(false);
    chmodSync(queue, 0o700);
    writeFileSync(db, "", { mode: 0o600 });
    chmodSync(db, 0o604);
    await check();
    expect(readFileSync(db).length).toBe(0);
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 30000);
