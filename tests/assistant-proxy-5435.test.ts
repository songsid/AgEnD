import { execFile, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// CI exercises the source. The release check uses the same cases with the compiled entry.
const entry = process.env.AGEND_CHECK_BUILT_ASSISTANT === "1"
  ? ["dist/connect/assistant-daemon.js"] : ["--import", "tsx", "src/connect/assistant-daemon.ts"];
function run(home: string, address: string, env: NodeJS.ProcessEnv, stdin?: string) {
  const args = stdin ? [] : ["--token-command", join(home, "get token")];
  return new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, [...entry, address, join(home, "queue"), ...args], {
      env: { HOME: home, AGEND_HOME: home, PATH: process.env.PATH, ...env },
      timeout: 12000, killSignal: "SIGKILL",
    }, (err, stdout, stderr) => {
      if (err?.killed) reject(Error("daemon timeout"));
      else resolve(stdout + stderr);
    });
    child.stdin?.end(stdin);
  });
}

it.each(["command", "stdin-bypass", "invalid-helper-output"] as const)("checks both TLS legs and credential redaction (%s)", async mode => {
  const root = mkdtempSync(join(tmpdir(), "assistant-5435-"));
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
  const ws = new WebSocketServer({ server, path: "/mcp/fleet/events" });
  ws.on("connection", (socket, req) => {
    legs.push("ws:" + via.has(req.socket.remotePort!));
    socket.once("message", () => {
      if (req.headers.authorization === "Bearer " + ticket)
        socket.send(JSON.stringify({ type: "ready", epoch, high: 0, oldest: 0 }));
      socket.close(); // reconnect once, then the ticket route refuses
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
    if (mode === "invalid-helper-output") {
      // Exit zero with a header-safe diagnostic. Only token validation stops
      // this value from being sent as a bearer to the trusted TLS fixture.
      const diagnostic = "vault-error-" + token;
      writeFileSync(helper, "#!/bin/sh\necho " + diagnostic + "\n", { mode: 0o700 });
      const output = await run(root, address, { NODE_EXTRA_CA_CERTS: cert });
      expect(legs).toEqual([]);
      expect(output).not.toContain(token);
      expect(output).toContain('"error":"credential"');
      return;
    }
    writeFileSync(helper, '#!/bin/sh\necho called >> "$HOME/calls"\necho ' + token + ' >&2\necho ' + token + '\n', { mode: 0o700 });
    const url = "http://127.0.0.1:" + (proxy.address() as AddressInfo).port;
    const output = await run(root, address, { NODE_EXTRA_CA_CERTS: cert, HTTPS_PROXY: url,
      NO_PROXY: bypass ? "127.0.0.1" : "" }, bypass ? token : undefined);
    expect(output).not.toContain(token);
    expect(output).not.toContain(ticket);
    expect(output).toContain('"type":"ready"');
    expect(output).toContain('"error":"refused"');
    expect(legs).toEqual(["ticket:" + !bypass, "ws:" + !bypass, "ticket:" + !bypass]);
    if (!bypass) expect(readFileSync(join(root, "calls"), "utf8")).toBe("called\ncalled\n");
    else expect(via.size).toBe(0);
    writeFileSync(helper, "#!/bin/sh\necho " + token + "\necho " + token + " >&2\nexit 1\n");
    const failed = await run(root, address, {});
    expect(failed).not.toContain(token);
    expect(failed).toContain('"error":"credential"');
    expect(legs).toHaveLength(3);
  } finally {
    for (const client of ws.clients) client.terminate();
    ws.close();
    server.closeAllConnections();
    server.close();
    proxy.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
