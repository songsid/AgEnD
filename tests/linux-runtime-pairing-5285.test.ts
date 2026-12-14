import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { Server as NetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { LinuxMachineStore } from "../src/linux-runtime-store.js";
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";
import { runtimeClaimFingerprint } from "../src/runtime-protocol.js";

let home: string;
const hubs: RuntimeCoordinator[] = [], servers: Server[] = [], sockets: WebSocket[] = [];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agend-linux-pair-"));
  vi.stubEnv("AGEND_HOME", home);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const hub of hubs.splice(0)) hub.close();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function make(enabled = true, now = Date.now) {
  const hub = new RuntimeCoordinator(home, enabled ? { linuxPairing: true, now } : {});
  hubs.push(hub);
  return hub;
}
async function listen(hub: RuntimeCoordinator) {
  const server = createServer((req, res) => {
    if (!hub.handlePublicRequest(req, res, new URL(req.url!, "http://localhost"))) res.writeHead(404).end();
  });
  servers.push(server);
  server.on("upgrade", (req, socket, head) => {
    if (!hub.handleUpgrade(req, socket, head)) socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No loopback address");
  return "http://127.0.0.1:" + address.port + "/runtime/v1/";
}
const pair = (code: string, environment = "native") => ({ code, platform: "linux", name: "Build", environment });
const claim = ({ machineId, claimSecret }: { machineId: string; claimSecret: string }) => ({ machineId, claimSecret, platform: "linux" });
const authorization = (credential: string) => "Bearer linux." + credential;
const post = (base: string, path: string, data: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: "POST", body: JSON.stringify(data), headers });
function open(base: string, auth: string) {
  const ws = new WebSocket(base.replace("http:", "ws:") + "connect", { headers: { Authorization: auth } });
  sockets.push(ws);
  return ws;
}
function hello(machineId: string, environment = "native") {
  return { v: 1, type: "hello", platform: "linux", environment, machineId, bootId: randomUUID(),
    runtimeInfo: { protocolVersions: [1], capabilities: ["linux", "exec"] } };
}
async function connect(base: string, auth: string, id: string, environment = "native") {
  const ws = open(base, auth);
  await once(ws, "open");
  const welcome = once(ws, "message");
  ws.send(JSON.stringify(hello(id, environment)));
  const [data] = await welcome;
  const message = JSON.parse(data.toString());
  expect(message).toMatchObject({ type: "welcome", v: 1, machineId: id });
  return { ws, generation: message.generation };
}
function register(hub: RuntimeCoordinator, environment = "native") {
  const linux = hub.linux!;
  const request = linux.pair(pair(linux.issue().code, environment));
  linux.approve(request.machineId, runtimeClaimFingerprint(request.claimSecret));
  const result = linux.claim(claim(request));
  if (result.status !== "approved") throw Error("No approval");
  return { id: request.machineId, auth: authorization(result.credential) };
}

describe("dormant Linux pairing on the existing Runtime transport", () => {
  it("keeps inventory on the active connection only and rejects private fields", async () => {
    const hub = make(true), base = await listen(hub);
    const { auth, id } = register(hub);
    const first = await connect(base, auth, id);
    const inventory = { accounts: [{ backend: "codex", name: "work", status: "ready", writable: false }], roots: [] };
    const frame = { v: 1, type: "inventory", inventory };
    first.ws.send(JSON.stringify(frame));
    await vi.waitFor(() => expect(hub.linux!.inventory(id)).toEqual(inventory));
    hub.linux!.inventory(id)!.accounts.pop();
    expect(hub.linux!.inventory(id)).toEqual(inventory);
    // The close event has not yet removed the session.
    const closing = vi.spyOn(WebSocket.prototype, "readyState", "get").mockReturnValueOnce(WebSocket.CLOSING);
    try { expect(hub.linux!.inventory(id)).toBeUndefined(); }
    finally { closing.mockRestore(); }
    expect(hub.linux!.inventory(id)).toEqual(inventory);
    const next = await connect(base, auth, id);
    expect(hub.linux!.inventory(id)).toBeUndefined();
    const closed = once(next.ws, "close");
    next.ws.send(JSON.stringify({ ...frame, inventory: { ...inventory, path: "/private" } }));
    expect((await closed)[0]).toBe(1008);
    expect(hub.linux!.inventory(id)).toBeUndefined();
  });

  it("opens no listener and rejects Linux pairing by default without consuming Windows codes", async () => {
    const spy = vi.spyOn(NetServer.prototype, "listen");
    const hub = make(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(hub.linux).toBeUndefined();
    const base = await listen(hub);
    const { code } = hub.createPairing();
    expect((await post(base, "pair", pair(code))).status).toBe(400);
    expect((await post(base, "pair", { code, name: "Build", platform: "win32" })).status).toBe(201);
    expect(existsSync(join(home, "runtime-linux-machines.json"))).toBe(false);
  });

  it("keeps an existing pairing inert when restarted without the opt-in", async () => {
    const hub = make(), { auth, id } = register(hub);
    hub.close();
    const file = join(home, "runtime-linux-machines.json");
    const before = readFileSync(file);
    const disabled = make(false), base = await listen(disabled);
    expect(disabled.listMachines()).toEqual([]);
    await expect(once(open(base, auth), "open")).rejects.toThrow("401");
    const input = { platform: "linux", machineId: id, credential: randomBytes(32).toString("hex") };
    expect((await post(base, "rotate", input, { authorization: auth })).status).toBe(401);
    expect(readFileSync(file)).toEqual(before);
  });

  it("retains the approved claim for retry if the initial store write fails", () => {
    const linux = make().linux!;
    const request = linux.pair(pair(linux.issue().code));
    linux.approve(request.machineId, runtimeClaimFingerprint(request.claimSecret));
    const write = vi.spyOn(LinuxMachineStore.prototype, "write").mockImplementationOnce(() => { throw Error("io"); });
    expect(() => linux.claim(claim(request))).toThrow("io");
    write.mockRestore();
    expect(linux.list()).toMatchObject([{ status: "pending", online: false }]);
    expect(linux.claim(claim(request)).status).toBe("approved");
    expect(() => linux.claim(claim(request))).toThrow();
  });

  it("binds approval to the fingerprint, consumes the claim once and keeps the public view clean", async () => {
    const hub = make(), base = await listen(hub), linux = hub.linux!;
    const windows = readFileSync(join(home, "runtime-machines.json"));
    const { code } = linux.issue();
    const input = pair(code);
    expect((await post(base, "pair", input, { Origin: "https://example.test" })).status).toBe(403);
    expect((await post(base, "pair", input, { Cookie: "fixture" })).status).toBe(403);
    expect((await post(base, "pair", { ...input, platform: "win32" })).status).toBe(400);
    expect((await post(base, "pair", { ...input, environment: "unknown" })).status).toBe(400);
    const response = await post(base, "pair", input);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const pending = await response.json();
    expect((await post(base, "pair", input)).status).toBe(400);
    const fingerprint = runtimeClaimFingerprint(pending.claimSecret);
    expect(linux.list()).toMatchObject([{ fingerprint, online: false }]);
    expect(() => linux.approve(pending.machineId, "wrong")).toThrow();
    expect((await post(base, "claim", claim(pending))).status).toBe(202);
    linux.approve(pending.machineId, fingerprint);
    expect(() => linux.approve(pending.machineId, fingerprint)).toThrow();
    expect((await post(base, "claim", { ...claim(pending), claimSecret: "0".repeat(64) })).status).toBe(400);
    const approved = await post(base, "claim", claim(pending));
    expect(approved.status).toBe(200);
    const { credential } = await approved.json();
    expect(credential).toMatch(/^[a-f0-9]{64}$/);
    expect((await post(base, "claim", claim(pending))).status).toBe(400);
    expect(hub.listMachines()).toEqual([]);
    expect(readFileSync(join(home, "runtime-machines.json"))).toEqual(windows);
    expect(JSON.stringify(linux.list())).not.toContain("credentialHash");
    const stored = readFileSync(join(home, "runtime-linux-machines.json"), "utf8");
    for (const value of [code, pending.claimSecret, credential]) expect(stored).not.toContain(value);
    await expect(once(open(base, "Bearer " + credential), "open")).rejects.toThrow("401");
    await connect(base, authorization(credential), pending.machineId);
    expect(linux.list()).toMatchObject([{ online: true }]);
  });

  it("expires unused codes and approved claims, and revokes pending requests", () => {
    let now = 1000;
    const linux = make(true, () => now).linux!;
    const { code, expiresAt } = linux.issue();
    const pending = linux.pair(pair(linux.issue().code));
    linux.approve(pending.machineId, runtimeClaimFingerprint(pending.claimSecret));
    now = expiresAt;
    expect(() => linux.pair(pair(code))).toThrow();
    expect(() => linux.claim(claim(pending))).toThrow();
    expect(linux.list()).toEqual([]);
    const other = linux.pair(pair(linux.issue().code));
    linux.revoke(other.machineId);
    expect(() => linux.approve(other.machineId, runtimeClaimFingerprint(other.claimSecret))).toThrow();
    expect(() => linux.claim(claim(other))).toThrow();
  });

  it("keeps two same-name peers separate and replaces a connection only for its own machine", async () => {
    const hub = make(), base = await listen(hub);
    const a = register(hub), b = register(hub, "wsl2");
    const first = await connect(base, a.auth, a.id);
    await connect(base, b.auth, b.id, "wsl2");
    const closed = once(first.ws, "close");
    const next = await connect(base, a.auth, a.id);
    await closed;
    expect(next.generation).toBeGreaterThan(first.generation);
    expect(hub.linux!.list().filter(row => row.online)).toHaveLength(2);
    const rejected = once(next.ws, "close");
    next.ws.send(JSON.stringify({ type: "run" }));
    expect((await rejected)[0]).toBe(1008);
    expect(hub.linux!.list().filter(r => r.online).map(r => r.id)).toEqual([b.id]);
  });

  it("rejects mismatched identity, environment, platform and capabilities before welcome", async () => {
    const hub = make(), base = await listen(hub), { auth, id } = register(hub);
    for (const patch of [{ machineId: randomUUID() }, { environment: "wsl2" }, { platform: "win32" },
      { runtimeInfo: undefined }, { runtimeInfo: { protocolVersions: [1], capabilities: ["exec"] } }]) {
      const ws = open(base, auth);
      await once(ws, "open");
      const message = vi.fn();
      ws.on("message", message);
      const closed = once(ws, "close");
      ws.send(JSON.stringify({ ...hello(id), ...patch }));
      expect((await closed)[0]).toBe(1008);
      expect(message).not.toHaveBeenCalled();
      expect(hub.linux!.list()[0].online).toBe(false);
    }
  });

  it("keeps the active session through a refused replacement and closes both sockets on revocation", async () => {
    const hub = make(), base = await listen(hub), { auth, id } = register(hub);
    const { ws, generation } = await connect(base, auth, id);
    const bad = open(base, auth);
    await once(bad, "open");
    const refused = once(bad, "close");
    bad.send(JSON.stringify(hello(id, "wsl2")));
    expect((await refused)[0]).toBe(1008);
    expect(hub.linux!.list()).toMatchObject([{ online: true, generation }]);
    const waiting = open(base, auth);
    await once(waiting, "open");
    const closed = Promise.all([once(ws, "close"), once(waiting, "close")]);
    hub.linux!.revoke(id);
    expect((await closed).map(([code]) => code)).toEqual([1008, 1008]);
    expect(hub.linux!.list()).toMatchObject([{ online: false, status: "revoked" }]);
  });

  it("bounds outstanding codes and invalidates unclaimed approvals on restart", () => {
    const hub = make();
    const codes = Array.from({ length: 16 }, () => hub.linux!.issue().code);
    expect(() => hub.linux!.issue()).toThrow();
    const request = hub.linux!.pair(pair(codes[0]));
    hub.linux!.approve(request.machineId, runtimeClaimFingerprint(request.claimSecret));
    hub.close();
    const next = make().linux!;
    expect(() => next.pair(pair(codes[1]))).toThrow();
    expect(() => next.claim(claim(request))).toThrow();
    expect(next.list()).toEqual([]);
  });

  it("rotates for the owner only, reconnects after restart and persists revocation", async () => {
    const hub = make(), base = await listen(hub), { auth, id } = register(hub);
    const { ws, generation } = await connect(base, auth, id);
    const next = randomBytes(32).toString("hex");
    const request = { platform: "linux", machineId: id, credential: next };
    expect((await post(base, "rotate", request)).status).toBe(401);
    expect((await post(base, "rotate", { ...request, machineId: randomUUID() }, { authorization: auth })).status).toBe(400);
    const closed = once(ws, "close");
    expect((await post(base, "rotate", request, { authorization: auth })).status).toBe(200);
    expect((await closed)[0]).toBe(1012);
    await expect(once(open(base, auth), "open")).rejects.toThrow("401");
    hub.close();
    const second = make(), address = await listen(second);
    const current = await connect(address, authorization(next), id);
    expect(current.generation).toBeGreaterThan(generation);
    const revoked = once(current.ws, "close");
    second.linux!.revoke(id);
    expect((await revoked)[0]).toBe(1008);
    await expect(once(open(address, authorization(next)), "open")).rejects.toThrow("401");
    second.close();
    const restarted = make();
    expect(restarted.linux!.list()).toMatchObject([{ id, status: "revoked", online: false }]);
    expect(restarted.linux!.accept(authorization(next))).toBeUndefined();
    expect(readFileSync(join(home, "runtime-linux-machines.json"), "utf8")).not.toContain("credentialHash");
  });

  it("keeps an old credential valid on a failed write and refuses a stale upgrade callback", () => {
    const hub = make(), { auth, id } = register(hub), linux = hub.linux!;
    const attach = linux.accept(auth)!;
    const write = vi.spyOn(LinuxMachineStore.prototype, "write").mockImplementationOnce(() => { throw Error("io"); });
    const rotate = () => linux.rotate(auth, { platform: "linux", machineId: id, credential: randomBytes(32).toString("hex") });
    expect(rotate).toThrow("io");
    expect(linux.accept(auth)).toBeDefined();
    write.mockRestore();
    rotate();
    const socket = { on: vi.fn(), close: vi.fn() };
    attach(socket as unknown as WebSocket);
    expect(socket.close).toHaveBeenCalledWith(1008);
    expect(linux.list()[0].online).toBe(false);
  });

  it("rejects oversized or ambiguous state and never reads Linux records on a disabled host", () => {
    const path = join(home, "runtime-linux-machines.json");
    writeFileSync(path, '{"version":1,"machines":[]}'.padEnd(256 * 1024 + 1));
    const disabled = make(false);
    expect(disabled.linux).toBeUndefined();
    disabled.close();
    expect(() => new LinuxMachineStore(home).read()).toThrow();
    rmSync(path);
    const store = new LinuxMachineStore(home);
    const row = { id: randomUUID(), status: "approved", generation: 1, name: "Build",
      platform: "linux", environment: "native", credentialHash: "a".repeat(64) } as const;
    expect(() => store.write([row, { ...row, id: randomUUID() }])).toThrow();
    expect(() => store.write([{ ...row, status: "revoked" }])).toThrow();
    expect(() => store.write([{ ...row, credentialHash: "bad" }])).toThrow();
  });
});
