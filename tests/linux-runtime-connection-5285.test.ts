import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { enrollLinuxAccount } from "../src/linux-runtime-readiness.js";
import { linuxServiceWorker } from "../src/linux-runtime-connection.js";
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";
import { runtimeClaimFingerprint } from "../src/runtime-protocol.js";
import { scratchChat } from "./fixtures/linux-runtime-5285/chat.js";
import { simulatedHost } from "./fixtures/linux-runtime-5285/host.js";

it.each([
  ["HTTP", "http://localhost"],
  ["userinfo", "https://u:p@localhost"],
  ["path", "https://localhost/a"],
  ["query", "https://localhost?x"],
  ["fragment", "https://localhost#test"],
  ["short credential", "https://localhost", "a".repeat(63)],
  ["non-hex credential", "https://localhost", "z".repeat(64)],
  ["invalid machine", "https://localhost", "a".repeat(64), "invalid"],
] as const)("refuses %s before opening the journal or dialing", async (_, origin, credential = "a".repeat(64), machineId: string = randomUUID()) => {
  const dial = vi.fn();
  const worker = linuxServiceWorker({
    read: () => ({ origin, credential, policy: { machineId, home: "", accounts: [], roots: [] } }),
    disconnect: vi.fn(),
  }, dial);
  // Check ready independently. A missing journal directory can also make run refuse.
  expect(() => worker.ready("")).toThrow("unavailable");
  await expect(worker.run("", "native")).rejects.toThrow("unavailable");
  expect(dial).not.toHaveBeenCalled();
});

const fixtures = resolve("tests/fixtures/linux-runtime-5285");
const profile = "a".repeat(32);

// A separate acceptance build uses the installed CLI's main and service checks.
// The normal build has no binding and is exercised in the lifecycle suite.
async function install(home: string) {
  const source = join(home, "source.mjs"), preload = join(home, "host.mjs");
  await build({
    entryPoints: ["src/linux-runtime-cli.ts"], platform: "node", target: "node22",
    bundle: true, format: "esm", outfile: source, define: { AGEND_LINUX_VERSION: '"fixture"' },
    banner: { js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);' },
    plugins: [{ name: "fixture", setup(builder) {
      builder.onResolve({ filter: /linux-runtime-binding\.js$/ }, () => ({ path: join(fixtures, "connection.ts") }));
    } }],
  });
  writeFileSync(preload, simulatedHost);
  const env = { HOME: home, AGEND_HOME: join(home, "agend"), TEST_DISTRO: "debian" };
  const folder = join(home, ".agend-linux-runtime", profile);
  const entry = join(folder, "agend-runtime.mjs");
  const digest = createHash("sha256").update(readFileSync(source)).digest("hex");
  function call(command: string) {
    const args = command === "install" ? [source, command, profile, digest] : [entry, command, profile];
    const child = spawnSync(process.execPath, ["--import", preload, ...args], { cwd: home, env, timeout: 5000 });
    expect(child.status).toBe(0);
    return JSON.parse(child.stdout.toString());
  }
  expect(call("install")).toMatchObject({ installed: true, enabled: false });
  expect(readFileSync(entry).equals(readFileSync(source))).toBe(true);
  return { call, folder, doctor() {
    const check = spawnSync(process.execPath, ["--import", preload, entry, "doctor"], { cwd: home, env, timeout: 5000 });
    return JSON.parse(check.stdout.toString());
  }, run() {
    const child = spawn(process.execPath, ["--import", preload, entry, "run", profile], {
      cwd: home, env, timeout: 15_000, killSignal: "SIGKILL",
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => { stderr += data; });
    const exited = once(child, "close").then(([code]) => ({ code, stdout, stderr }));
    return { child, exited };
  } };
}

describe.skipIf(process.platform !== "linux" || !process.getuid?.() || process.arch !== "x64")("installed Linux connection", () => {
  it("stays off without pairing, reconnects, stops on revocation and disconnects locally", async () => {
    const home = mkdtempSync(join(tmpdir(), "linux-connection-"));
    const dir = join(home, "agend");
    mkdirSync(dir, { mode: 0o700 });
    vi.stubEnv("HOME", home);
    vi.stubEnv("AGEND_HOME", dir);
    const hub = new RuntimeCoordinator(dir, { linuxPairing: true, linuxDispatch: true });
    const linux = hub.linux!;
    const server = createServer();
    const links: import("node:stream").Duplex[] = [];
    let redirect = false;
    server.on("upgrade", (req, socket, head) => {
      links.push(socket);
      if (redirect) {
        socket.end("HTTP/1.1 302 Found\r\nLocation: /other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } else if (!hub.handleUpgrade(req, socket, head)) socket.destroy();
    });
    let chat: Awaited<ReturnType<typeof scratchChat>> | undefined;
    const active: ReturnType<Awaited<ReturnType<typeof install>>["run"]>[] = [];
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("missing-loopback");
      const { call, folder, run, doctor } = await install(home);
      const start = () => { const handle = run(); active.push(handle); return handle; };
      const unavailable = { code: 78, stdout: '{"ok":false,"error":"unavailable"}\n' };
      expect(await start().exited).toMatchObject(unavailable);
      expect(links).toHaveLength(0);

      const pair = linux.pair({ platform: "linux", name: "Fixture", environment: "wsl2", code: linux.issue().code });
      const machineId = pair.machineId;
      linux.approve(machineId, runtimeClaimFingerprint(pair.claimSecret));
      const result = linux.claim({ platform: "linux", machineId, claimSecret: pair.claimSecret });
      if (result.status !== "approved") throw Error("fixture-approval");
      // Keep this extensionless Node fixture on CommonJS even inside an ESM TMPDIR.
      writeFileSync(join(home, "package.json"), '{"type":"commonjs"}');
      const executable = join(home, "fixture-only");
      const recording = readFileSync(join(fixtures, "codex-0.177.4.jsonl"), "utf8");
      writeFileSync(executable, "#!" + process.execPath + "\n" +
        'if (process.argv.slice(2).join(" ") === "login status") console.error("Logged in");' +
        'else if (require("node:fs").existsSync(process.env.HOME + "/hold")) {' +
        'require("node:fs").writeFileSync(process.env.HOME + "/running", "yes"); setTimeout(() => {}, 30000); }' +
        'else { let text = ""; process.stdin.setEncoding("utf8").on("data", c => text += c).on("end", () => {' +
        'require("node:fs").writeFileSync(process.env.HOME + "/last-prompt", text); process.stdout.write(' +
        JSON.stringify(recording) + '); }); }', { mode: 0o700 });
      const launcher = join(home, "fixture-link");
      symlinkSync(executable, launcher);
      const account = enrollLinuxAccount({ backend: "codex", name: "test", executable: launcher, profile: folder }, folder);
      const releases = join(home, "claude/versions");
      mkdirSync(releases, { recursive: true, mode: 0o755 });
      const selected = join(home, "fixture-version-link");
      const original = join(releases, "2.1.9");
      writeFileSync(original, '#!/bin/sh\necho \'{"loggedIn":true}\'', { mode: 0o700 });
      symlinkSync(original, selected);
      const versioned = enrollLinuxAccount({ backend: "claude-code", name: "another", executable: selected, profile: folder }, folder);
      const file = join(folder, "fixture.json");
      writeFileSync(file, JSON.stringify({
        origin: "https://127.0.0.1:" + address.port, credential: result.credential,
        policy: { machineId, home, roots: [], accounts: [account, versioned] },
      }), { mode: 0o600 });
      const waitReady = () => vi.waitFor(() => {
        expect(linux.inventory(machineId)?.accounts.map(a => a.status)).toEqual(["ready", "ready"]);
        // The worker publishes inventory before it finishes turn.sync on this generation.
        expect(linux.dispatch!.canCheck(machineId, linux.list()[0].generation)).toBe(true);
      }, { timeout: 5000 });
      chat = await scratchChat(dir, linux, machineId);
      const updated = join(releases, "2.1.10");
      copyFileSync(original, updated);
      function pointTo(path: string) {
        rmSync(selected);
        symlinkSync(path, selected);
      }
      pointTo(updated);
      expect(doctor().issues).toBeUndefined();
      expect(JSON.parse(readFileSync(versioned.pin!.file, "utf8")).version).toBe("2.1.9");
      const first = start();
      await waitReady();
      expect((await chat.send("disabled")).status).toBe(503);
      chat.enable();
      expect((await chat.send("/raw test")).status).toBe(400);
      expect((await chat.send("wrong assignment", randomUUID(), "other")).status).toBe(503);
      const generation = linux.list()[0].generation;
      links[0].destroy();
      await vi.waitFor(() => expect(linux.inventory(machineId)).toBeUndefined());
      await waitReady();
      const next = linux.list()[0].generation;
      expect(next).toBeGreaterThan(generation);
      const agentId = randomUUID(), requestId = randomUUID();
      const selection = { agentId, backend:"codex", name:"test", workspace:{kind:"private"} } as const;
      expect(await linux.dispatch!.check(machineId,generation,selection)).toBe(false);
      expect(await linux.dispatch!.check(machineId,next,selection)).toBe(true);
      expect(existsSync(join(home,".agend-linux-workspaces",machineId,agentId))).toBe(false);
      const text: string[] = [];
      const receipt = await linux.dispatch!.start(machineId, next, {
        agentId, requestId, prompt: "fixture",
        selection: { agentId, backend: "codex", name: "test", workspace: { kind: "private" } },
      }, chunk => { text.push(chunk.text); });
      expect(receipt.state).toBe("completed");
      expect(text).toEqual(["OK"]);
      const clientId = randomUUID();
      const sent = await chat.send("From Fleet chat", clientId);
      expect(sent).toMatchObject({ status: 200, sent: true });
      expect(await chat.send("From Fleet chat", clientId)).toMatchObject({ status: 200, repeated: true, messageId: sent.messageId });
      await vi.waitFor(() => expect(chat!.history.list("paired", 10)).toHaveLength(2), { timeout: 4000 });
      expect(readFileSync(join(home, "last-prompt"), "utf8")).toBe("From Fleet chat");
      const [inbound] = chat.history.list("paired", 10);
      expect(await chat.read()).toMatchObject([
        { role: "user", text: "From Fleet chat", messageId: sent.messageId, delivery: "delivered" },
        { role: "agent", text: "OK", replyTo: { boot: inbound.boot, id: inbound.id } },
      ]);
      expect(await chat.read("other")).toEqual([]);
      expect(linux.dispatch!.receipt(machineId, { agentId: chat.agentId,
        requestId: sent.messageId!.split(":")[1] })?.state).toBe("completed");
      // A service stop must drain the adapter before closing the journal.
      writeFileSync(join(home, "hold"), "");
      const held = { agentId, requestId: randomUUID() };
      const pending = linux.dispatch!.start(machineId, next, {
        ...held, prompt: "hold", selection: { agentId, backend: "codex", name: "test", workspace: { kind: "private" } },
      }, () => {});
      await vi.waitFor(() => expect(existsSync(join(home, "running"))).toBe(true), { timeout: 4000 });
      first.child.kill("SIGTERM");
      expect((await pending).state).toBe("unknown");
      expect(await first.exited).toMatchObject({ code: 0, stdout: '{"ok":true}\n' });
      await vi.waitFor(() => expect(linux.inventory(machineId)).toBeUndefined());
      expect((await chat.send("offline")).status).toBe(503);
      const second = start();
      await waitReady();
      expect(linux.dispatch!.receipt(machineId, held)?.state).toBe("cancelled");
      linux.revoke(machineId);
      expect(await second.exited).toMatchObject(unavailable);
      expect((await chat.send("revoked")).status).toBe(503);
      expect(chat.fallback).not.toHaveBeenCalled();
      expect(links).toHaveLength(3);
      const denied = await start().exited;
      expect(denied).toMatchObject(unavailable);
      expect(denied.stderr.includes(result.credential)).toBe(false);
      expect(links).toHaveLength(4);
      redirect = true;
      expect(await start().exited).toMatchObject(unavailable);
      expect(links).toHaveLength(5);
      pointTo(original);
      expect(doctor().issues).toEqual([{ backend: "claude-code", reason: "rebind-required:downgrade" }]);
      pointTo(join(folder, "agend-runtime.mjs"));
      expect(doctor().issues).toEqual([{ backend: "claude-code", reason: "rebind-required:outside-root" }]);
      expect(call("disconnect")).toMatchObject({ paired: false });
      expect(existsSync(file)).toBe(false);
      expect(await start().exited).toMatchObject(unavailable);
      expect(links).toHaveLength(5);
    } finally {
      chat?.close();
      for (const { child, exited } of active) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await exited;
      }
      hub.close();
      for (const socket of links) socket.destroy();
      server.close();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});
