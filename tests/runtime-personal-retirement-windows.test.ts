import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { PERSONAL_AGENT_RETIRED, PERSONAL_AGENT_RETIRED_MESSAGE, RUNTIME_CONNECT_PATH, RUNTIME_ENROLL_HELLO_PATH } from "../src/runtime-protocol.js";

// Allow the shipped ACL check (30s), boot identity query (30s) and loopback handshake (15s) to finish on a cold runner.
const CLI_TIMEOUT_MS = 90_000;

function runCli(home: string, args: string[], stdin?: string) {
  const cli = resolve("dist/runtime-cli.js");
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, AGEND_RUNTIME_HOME: "" };
  const started = performance.now();
  return new Promise<{ status: number | null; signal: NodeJS.Signals | null; output: string; elapsedMs: number }>((done, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env, stdio: ["pipe", "pipe", "pipe"], timeout: CLI_TIMEOUT_MS, windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", line => { output += line; });
    child.stderr.setEncoding("utf8").on("data", line => { output += line; });
    child.stdin.on("error", reject);
    child.once("error", reject);
    child.once("close", (status, signal) => done({ status, signal, output, elapsedMs: Math.round(performance.now() - started) }));
    child.stdin.end(stdin);
  });
}

it.skipIf(process.platform !== "win32")("the shipped Windows Runtime stops at a retired Hub without opening a new pairing", async () => {
  // The shipped store locates the staged PowerShell profile guard beside its compiled module.
  const moduleUrl = pathToFileURL(resolve("dist/runtime-client-store.js")).href;
  const { RuntimeClientStore } = await import(/* @vite-ignore */ moduleUrl) as typeof import("../src/runtime-client-store.js");
  const home = mkdtempSync(join(tmpdir(), "agend-retired-runtime-"));
  const requests: string[] = [], sockets: string[] = [];
  const token = "agend_enroll_" + randomBytes(32).toString("base64url");
  let sentToken = false;
  const http = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    let body = "";
    req.on("data", chunk => { body += chunk.toString(); });
    req.on("end", () => {
      sentToken ||= body.includes(token);
      if (req.url !== RUNTIME_ENROLL_HELLO_PATH) { res.writeHead(404).end(); return; }
      res.writeHead(410, { "Content-Type": "application/json" })
        .end(JSON.stringify({ code: PERSONAL_AGENT_RETIRED, message: PERSONAL_AGENT_RETIRED_MESSAGE }));
    });
  });
  const ws = new WebSocketServer({ noServer: true });
  http.on("upgrade", (req, socket, head) => {
    if (req.url !== RUNTIME_CONNECT_PATH) { socket.destroy(); return; }
    sockets.push(req.url);
    ws.handleUpgrade(req, socket, head, conn => {
      conn.on("error", () => {});
      conn.close(1008, PERSONAL_AGENT_RETIRED_MESSAGE);
    });
  });
  try {
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const address = http.address();
    if (!address || typeof address === "string") throw Error("Missing loopback listener");
    const origin = `http://127.0.0.1:${address.port}`;
    const saved = new RuntimeClientStore(join(home, "saved"));
    const pairing = { server: origin, machineId: randomUUID(), credential: randomBytes(32).toString("hex"), name: "Sample Runtime" };
    saved.saveCredentials(pairing);
    const reconnect = await runCli(home, ["run", "--profile", saved.directory]);
    expect(reconnect, `Reconnect after ${reconnect.elapsedMs}ms, upgrades: ${sockets.length}\n${reconnect.output}`).toMatchObject({ status: 1, signal: null });
    expect(reconnect.output).toContain(PERSONAL_AGENT_RETIRED_MESSAGE);
    expect(reconnect.output).not.toContain("Connected to AgEnD.");
    expect(sockets).toEqual([RUNTIME_CONNECT_PATH]);
    expect(saved.credentials()).toEqual(pairing);
    expect(saved.lockHolder()).toBeUndefined();

    const fresh = join(home, "fresh");
    const enroll = await runCli(home, ["connect", "--profile", fresh, "--server", origin, "--foreground",
      "--name", "Sample Runtime", "--enroll-stdin", "--server-fingerprint", "a".repeat(64)], token + "\n");
    expect(enroll, `Enrollment after ${enroll.elapsedMs}ms, requests: ${requests.length}\n${enroll.output}`).toMatchObject({ status: 1, signal: null });
    expect(enroll.output).toContain(PERSONAL_AGENT_RETIRED_MESSAGE);
    expect(requests).toEqual([`POST ${RUNTIME_ENROLL_HELLO_PATH}`]);
    expect(sentToken).toBe(false);
    expect(new RuntimeClientStore(fresh).credentials()).toBeNull();
  } finally {
    for (const conn of ws.clients) conn.terminate();
    ws.close();
    http.closeAllConnections();
    await new Promise<void>(done => http.close(() => done()));
    rmSync(home, { recursive: true, force: true });
  }
}, 2 * CLI_TIMEOUT_MS + 90_000); // The test process also performs two real ACL checks on the profiles.
