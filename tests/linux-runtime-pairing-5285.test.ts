import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { Server as NetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { LinuxToolChannel } from "../src/linux-runtime-tools.js";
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
async function connect(base: string, auth: string, id: string, environment = "native", tools = false) {
  const ws = open(base, auth);
  await once(ws, "open");
  const welcome = once(ws, "message");
  const frame = hello(id, environment);
  if (tools) frame.runtimeInfo.capabilities.push("linux-tools");
  ws.send(JSON.stringify(frame));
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

  it("refuses root at the nonroot Fleet boundary before welcome", async () => {
    const hub = new RuntimeCoordinator(home,{linuxPairing:true,linuxDispatch:true,linuxNonrootOnly:true});
    hubs.push(hub);
    const base = await listen(hub), {auth,id} = register(hub);
    const ws = open(base,auth);
    await once(ws,"open");
    const message = vi.fn();
    ws.on("message",message);
    const closed = once(ws,"close");
    ws.send(JSON.stringify({...hello(id),root:true}));
    expect((await closed)[0]).toBe(1008);
    expect(message).not.toHaveBeenCalled();
    expect(hub.linux!.list()[0].online).toBe(false);
  });

  it("shows the last root report on the paired target across restart and clears it on non-root reconnect", async () => {
    const hub = make(), base = await listen(hub), { auth, id } = register(hub);
    const ws = open(base, auth);
    await once(ws, "open");
    const welcome = once(ws, "message");
    ws.send(JSON.stringify({ ...hello(id), root: true }));
    await welcome;
    expect(hub.linux!.list()[0]).toMatchObject({ root: true, online: true });
    hub.close();
    const again = make();
    expect(again.linux!.list()[0]).toMatchObject({ root: true, online: false });
    await connect(await listen(again), auth, id);
    expect(again.linux!.list()[0]).not.toHaveProperty("root");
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

describe("Fleet-granted Linux tools on the paired socket", () => {
  async function setup(tools = true) {
    const hub = make(), base = await listen(hub), { auth, id } = register(hub);
    const { ws, generation } = await connect(base, auth, id, "native", tools);
    const scope = { machineId: id, generation, agentId: randomUUID(), requestId: randomUUID() };
    const call = { v: 1, type: "tool.call", ...scope, sequence: 1, body: {
      op: "native-mcp", method: "tools/call", callId: "a".repeat(64),
      params: { name: "task", arguments: { action: "mine" } },
    } };
    const controller = new AbortController();
    const dispatch = vi.fn(async (_body: unknown, _signal: AbortSignal): Promise<unknown> => ({ tasks: [] }));
    const grant = { signal: controller.signal, dispatch, tools: ["task", "get_web_theme"] };
    const linux = hub.linux!;
    return { linux, ws, scope, call, grant, controller, reconnect: () => connect(base, auth, id, "native", true) };
  }
  async function exchange(ws: WebSocket, frame: unknown) {
    const response = once(ws, "message");
    ws.send(JSON.stringify(frame));
    return JSON.parse((await response)[0].toString());
  }
  async function denied(ws: WebSocket, frame: unknown) {
    const end = once(ws, "close");
    ws.send(JSON.stringify(frame));
    expect((await end)[0]).toBe(1008);
  }

  it("requires opt-in on this peer and a separate live Fleet grant", async () => {
    const old = await setup(false);
    expect(() => old.linux.bindTools(old.scope, old.grant)).toThrow();
    await denied(old.ws, old.call);
    const { ws, scope, call, grant, linux } = await setup();
    expect(() => linux.bindTools({ ...scope, generation: scope.generation + 1 }, grant)).toThrow();
    expect(() => linux.bindTools({ ...scope, machineId: randomUUID() }, grant)).toThrow();
    expect(() => linux.bindTools(scope, { ...grant, signal: AbortSignal.abort() })).toThrow();
    await denied(ws, call);
    expect(grant.dispatch).not.toHaveBeenCalled();
  });

  it("relays list and call only to the bound policy and returns scoped results", async () => {
    const { linux, ws, scope, call, grant } = await setup();
    const close = linux.bindTools(scope, grant);
    expect(() => linux.bindTools(scope, grant)).toThrow();
    const body = { op: "native-mcp", method: "tools/list", params: {} };
    grant.dispatch.mockResolvedValueOnce({ tools: [{ name: "task" }, { name: "web_appearance" }, { name: "reply" }] });
    expect(await exchange(ws, { ...call, body })).toEqual({
      ...scope, v: 1, type: "tool.result", sequence: 1, ok: true, result: { tools: [{ name: "task" }, { name: "web_appearance" }] },
    });
    const next = { ...call, sequence: 2 };
    expect(await exchange(ws, next)).toEqual({
      ...scope, v: 1, type: "tool.result", sequence: 2, ok: true, result: { tasks: [] },
    });
    expect(grant.dispatch.mock.calls.map(([request]) => request)).toEqual([body, call.body]);
    close();
    expect(() => linux.bindTools(scope, grant)).toThrow();
    await denied(ws, { ...call, sequence: 3, body });
    expect(grant.dispatch).toHaveBeenCalledTimes(2);
  });

  it("refuses tools outside the original member grant before dispatch, including composite actions", async () => {
    const { linux, ws, scope, call, grant } = await setup();
    linux.bindTools(scope, grant);
    grant.tools.push("reply", "set_web_theme");
    for (const [index, name] of ["reply", "web_appearance", "web_appearance"].entries()) {
      const params = { name, arguments: { action: index === 2 ? "get_theme" : "set_theme" } };
      const body = { ...call.body, callId: String(index).repeat(64), params };
      const result = await exchange(ws, { ...call, sequence: index + 1, body });
      if (index < 2) {
        expect(result).toMatchObject({ ok: false, error: "tool-outside-turn-scope" });
        expect(grant.dispatch).not.toHaveBeenCalled();
      } else {
        expect(result.ok).toBe(true);
        expect(grant.dispatch).toHaveBeenCalledOnce();
      }
    }
  });

  it.each(["revoked", "disconnected", "channel closed"])("rejects a queued valid frame after %s", async action => {
    const { scope, grant, controller, call } = await setup();
    let current = true;
    const channel = new LinuxToolChannel(scope.machineId, scope.generation, () => current, vi.fn());
    channel.bind(scope, grant);
    if (action === "revoked") controller.abort();
    if (action === "disconnected") current = false;
    if (action === "channel closed") channel.close();
    expect(() => channel.receive(call)).toThrow("invalid-tool-scope");
    expect(grant.dispatch).not.toHaveBeenCalled();
  });

  it.each(["revoke", "disconnect"])("discards buffered frames from the original socket after %s", async action => {
    const hub = make(), linux = hub.linux!, { id, auth } = register(hub);
    const socket = Object.assign(new EventEmitter(), {
      readyState: 1, OPEN: 1, send: vi.fn(), close: vi.fn(), terminate: vi.fn(),
    });
    linux.accept(auth)!(socket as unknown as WebSocket);
    const frame = hello(id);
    frame.runtimeInfo.capabilities.push("linux-tools");
    const deliver = (message: unknown) => socket.emit("message", Buffer.from(JSON.stringify(message)), false);
    deliver(frame);
    const generation = JSON.parse(socket.send.mock.calls[0][0]).generation;
    const scope = { machineId: id, generation, agentId: randomUUID(), requestId: randomUUID() };
    const dispatch = vi.fn(async () => ({}));
    linux.bindTools(scope, { tools: ["task"], signal: new AbortController().signal, dispatch });
    const call = { ...scope, v: 1, type: "tool.call", sequence: 1, body: {
      op: "native-mcp", method: "tools/call", callId: "a".repeat(64), params: { name: "task", arguments: {} },
    } };
    deliver(call);
    expect(dispatch).toHaveBeenCalledOnce();
    if (action === "revoke") linux.revoke(id);
    else socket.emit("close");
    deliver(call);
    deliver({ ...call, sequence: 2, body: { ...call.body, callId: "b".repeat(64) } });
    await Promise.resolve();
    expect(dispatch).toHaveBeenCalledOnce();
    expect(socket.send).toHaveBeenCalledOnce(); // welcome only
  });

  it("bounds outstanding calls and the total per turn", async () => {
    const { scope, grant, call } = await setup();
    const channel = new LinuxToolChannel(scope.machineId, scope.generation, () => true, vi.fn());
    channel.bind(scope, grant);
    grant.dispatch.mockResolvedValue({ tools: [] });
    const list = (sequence: number) => channel.receive({ ...call, sequence,
      body: { op: "native-mcp", method: "tools/list", params: {} } });
    const pending = Array.from({ length: 16 }, (_, n) => list(n + 1));
    expect(() => list(17)).toThrow("invalid-tool-scope");
    await Promise.all(pending);
    for (let n = 17; n <= 256; n++) await list(n);
    expect(() => list(257)).toThrow("invalid-tool-scope");
    expect(grant.dispatch).toHaveBeenCalledTimes(256);
    channel.close();
  });

  it("never transfers a valid old call to a reconnected socket", async () => {
    const { linux, ws, scope, grant, call, reconnect } = await setup();
    linux.bindTools(scope, grant);
    await exchange(ws, call);
    const next = await reconnect();
    await denied(next.ws, call);
    expect(grant.dispatch).toHaveBeenCalledOnce();
  });

  it.each(["machineId", "agentId", "requestId", "generation", "sequence", "extra"])(
    "rejects mismatched %s before dispatch", async field => {
      const { linux, ws, scope, call, grant } = await setup();
      linux.bindTools(scope, grant);
      await denied(ws, { ...call, [field]: field === "generation" ? scope.generation + 1 : field === "sequence" ? 2 : randomUUID() });
      expect(grant.dispatch).not.toHaveBeenCalled();
    });

  it.each([{ method: "initialize" }, { op: "pane-mcp" }, { callId: "short" }, { endpoint: "fixture" },
    { params: { name: "task", arguments: [] } }, { params: { name: "task", arguments: {}, agent: "other" } },
    { method: "tools/list", params: {} }])("rejects malformed requests %j", async patch => {
    const { linux, ws, scope, call, grant } = await setup();
    linux.bindTools(scope, grant);
    await denied(ws, { ...call, body: { ...call.body, ...patch } });
    expect(grant.dispatch).not.toHaveBeenCalled();
  });

  it.each(["sequence", "callId"])("reserves %s before the handler settles", async key => {
    const { linux, ws, scope, call, grant } = await setup();
    linux.bindTools(scope, grant);
    grant.dispatch.mockImplementationOnce(async (_, signal) => once(signal, "abort"));
    ws.send(JSON.stringify(call));
    await denied(ws, key === "sequence" ? { ...call, body: { ...call.body, callId: "b".repeat(64) } }
      : { ...call, sequence: 2 });
    expect(grant.dispatch).toHaveBeenCalledTimes(1);
    expect(grant.dispatch.mock.calls[0][1].aborted).toBe(true);
  });

  it.each(["abort", "revoke", "disconnect", "replace", "complete"])(
    "drops a late result on %s", async action => {
      const { linux, ws, scope, call, grant, controller, reconnect } = await setup();
      const close = linux.bindTools(scope, grant);
      const received = vi.fn();
      ws.on("message", received);
      let finish!: (value: unknown) => void;
      grant.dispatch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      ws.send(JSON.stringify(call));
      await vi.waitFor(() => expect(grant.dispatch).toHaveBeenCalledOnce());
      const signal = grant.dispatch.mock.calls[0][1];
      if (action === "abort") controller.abort();
      if (action === "complete") close();
      if (action === "revoke") linux.revoke(scope.machineId);
      if (action === "disconnect") ws.terminate();
      if (action === "replace") {
        const next = await reconnect();
        next.ws.on("message", received);
        expect(() => linux.bindTools(scope, grant)).toThrow();
        await denied(next.ws, { ...call, generation: next.generation });
      }
      await vi.waitFor(() => expect(signal.aborted).toBe(true));
      finish({ text: "late" });
      if (ws.readyState === ws.OPEN) await denied(ws, call);
      expect(received).not.toHaveBeenCalled();
    });

  it("returns a bounded error for handler failure and oversized output", async () => {
    const { linux, ws, scope, call, grant } = await setup();
    linux.bindTools(scope, grant);
    grant.dispatch.mockRejectedValueOnce(Error("fixture-private")).mockResolvedValueOnce({ tools: [{ name: "task", description: "x".repeat(1024 * 1024) }] });
    for (const sequence of [1, 2]) {
      const body = { op: "native-mcp", method: "tools/list", params: {} };
      expect(await exchange(ws, { ...call, sequence, body })).toEqual({
        v: 1, type: "tool.result", ...scope, sequence, ok: false,
      });
    }
  });
});

describe.runIf(process.platform === "linux")("dormant Fleet Linux dispatch", () => {
  async function coordinator() {
    const hub = new RuntimeCoordinator(home, { linuxPairing: true, linuxDispatch: true });
    hubs.push(hub);
    return { hub, base: await listen(hub), dispatch: hub.linux!.dispatch! };
  }

  const inventory = { accounts: [{ backend: "codex", name: "fixture", status: "ready", writable: false }], roots: [] };
  function turn(agentId = randomUUID()) {
    return { agentId, requestId: randomUUID(), prompt: "private-fixture-prompt", selection: {
      agentId, backend: "codex" as const, name: "fixture", workspace: { kind: "private" as const },
    } };
  }
  async function peer(base: string, pairing: ReturnType<typeof register>, ready = true, check = false) {
    const { id, auth } = pairing;
    const ws = open(base, auth);
    const frames: Array<{ type: string; generation: number; pending?: unknown; input?: Record<string, unknown> }> = [];
    ws.on("message", data => frames.push(JSON.parse(data.toString())));
    await once(ws, "open");
    const frame = hello(id);
    frame.runtimeInfo.capabilities.push("linux-turns", "linux-tools");
    if (check) frame.runtimeInfo.capabilities.push("linux-check");
    ws.send(JSON.stringify(frame));
    await vi.waitFor(() => expect(frames[1]?.type).toBe("turn.sync"));
    const generation: number = frames[0].generation;
    const send = (type: string, body: object = {}) =>
      ws.send(JSON.stringify({ v: 1, machineId: id, generation, type, ...body }));
    const sync = async () => {
      send("turn.ready");
      ws.send(JSON.stringify({ v: 1, type: "inventory", inventory }));
      const pong = once(ws, "pong");
      ws.ping();
      await pong;
    };
    if (ready) await sync();
    return { generation, ws, frames, send, sync, starts: () => frames.filter(f => f.type === "turn.start") };
  }

  it("keeps reconnect checks fenced when inventory arrives before turn.ready", async () => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const first = await peer(base, target, true, true);
    expect(dispatch.canCheck(target.id, first.generation)).toBe(true);
    first.ws.terminate();
    await vi.waitFor(() => expect(hub.linux!.inventory(target.id)).toBeUndefined());

    const next = await peer(base, target, false, true);
    expect(next.generation).toBeGreaterThan(first.generation);
    next.ws.send(JSON.stringify({ v: 1, type: "inventory", inventory }));
    await vi.waitFor(() => expect(hub.linux!.inventory(target.id)).toEqual(inventory));
    expect(dispatch.canCheck(target.id, next.generation)).toBe(false);
    expect(await dispatch.check(target.id, next.generation, turn().selection)).toBe(false);
    next.send("turn.ready");
    await vi.waitFor(() => expect(dispatch.canCheck(target.id, next.generation)).toBe(true));
    expect(dispatch.canCheck(target.id, first.generation)).toBe(false);
    expect(next.frames.some(frame => frame.type === "turn.check")).toBe(false);
  });

  it("requires both opt-ins and a negotiated dispatch peer", async () => {
    const off = new RuntimeCoordinator(home, { linuxDispatch: true });
    hubs.push(off);
    expect(off.linux).toBeUndefined();
    expect(make().linux!.dispatch).toBeUndefined();
    expect(existsSync(join(home, "runtime-linux-dispatch"))).toBe(false);
    const { hub, base, dispatch } = await coordinator();
    const target = register(hub);
    const legacy = await connect(base, target.auth, target.id);
    const input = turn();
    expect(() => dispatch.start(target.id, legacy.generation, input, vi.fn())).toThrow();
    expect(dispatch.busy(input.agentId)).toBe(false);
  });

  it.each([false, true])("never dispatches twice across a coordinator restart (accepted=%s)", async accepted => {
    const first = await coordinator();
    const target = register(first.hub), p = await peer(first.base, target);
    const input = turn(), { agentId, requestId } = input;
    const id = { agentId, requestId };
    const pending = first.dispatch.start(target.id, p.generation, input, vi.fn());
    await vi.waitFor(() => expect(p.starts()).toHaveLength(1));
    if (accepted) {
      p.send("turn.accepted", id);
      await vi.waitFor(() => expect(first.dispatch.receipt(target.id, id)?.state).toBe("running"));
    }
    first.hub.close();
    expect(await pending).toEqual({ ...id, state: "unknown" });

    const next = await coordinator();
    const q = await peer(next.base, target, false);
    expect(q.frames[1].pending).toEqual([id]);
    expect(() => next.dispatch.start(target.id, q.generation, turn(), vi.fn())).toThrow();
    await q.sync(); // Missing receipt is not proof the process stopped.
    expect(next.dispatch.busy(agentId)).toBe(true);
    expect(() => next.dispatch.start(target.id, q.generation, input, vi.fn())).toThrow();
    expect(() => next.dispatch.start(target.id, q.generation, turn(agentId), vi.fn())).toThrow();
    q.send("turn.end", { ...id, state: accepted ? "completed" : "failed" });
    await vi.waitFor(() => expect(next.dispatch.busy(agentId)).toBe(false));
    expect(() => next.dispatch.start(target.id, q.generation, input, vi.fn())).toThrow();
    expect([...p.starts(), ...q.starts()]).toHaveLength(1);
    const journal = readFileSync(join(home, "runtime-linux-dispatch", "dispatch.sqlite"));
    expect(journal.includes(input.prompt)).toBe(false);
    expect(journal.includes(input.selection.name)).toBe(false);
  });

  it.each(["machine", "request", "agent", "generation", "identity"])(
    "records and refuses a foreign %s reply without applying it", async change => {
      const { hub, base, dispatch } = await coordinator();
      const a = register(hub), b = register(hub);
      const owner = await peer(base, a), other = await peer(base, b);
      const input = turn(), { agentId, requestId } = input, id = { agentId, requestId };
      const emit = vi.fn();
      const pending = dispatch.start(a.id, owner.generation, input, emit);
      expect(() => dispatch.start(b.id, other.generation, turn(agentId), vi.fn())).toThrow();
      owner.send("turn.accepted", id);
      await vi.waitFor(() => expect(dispatch.receipt(a.id, id)?.state).toBe("running"));
      const offender = change === "machine" || change === "identity" ? other : owner;
      const closed = once(offender.ws, "close");
      const patch = change === "request" ? { requestId: randomUUID() } : change === "agent" ? { agentId: randomUUID() }
        : change === "generation" ? { generation: owner.generation + 1 } : change === "identity" ? { machineId: a.id } : {};
      offender.send("turn.end", { ...id, state: "completed", ...patch });
      expect((await closed)[0]).toBe(1008);
      expect(dispatch.refusals(offender === owner ? a.id : b.id)).toEqual({ count: 1, last: expect.any(Number) });
      expect(emit).not.toHaveBeenCalled();
      expect(dispatch.busy(agentId)).toBe(true);
      expect(dispatch.receipt(b.id, id)).toBeUndefined();
      if (offender === other) {
        expect(dispatch.refusals(a.id)).toBeUndefined();
        owner.send("turn.end", { ...id, state: "failed" });
        expect((await pending).state).toBe("failed");
      } else expect((await pending).state).toBe("unknown");
    });

  it("keeps streaming and tools scoped to the accepted turn and drops late text on cancel", async () => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const p = await peer(base, target), input = turn(), { agentId, requestId } = input;
    const id = { agentId, requestId }, emit = vi.fn();
    const grant = { signal: new AbortController().signal, tools: ["task"], dispatch: vi.fn(async () => ({ tools: [] })) };
    const pending = dispatch.start(target.id, p.generation, input, emit, grant);
    p.send("turn.accepted", id);
    p.send("turn.text", { ...id, sequence: 1, text: "one" });
    p.send("tool.call", { ...id, sequence: 1, body: { op: "native-mcp", method: "tools/list", params: {} } });
    await vi.waitFor(() => expect(grant.dispatch).toHaveBeenCalledOnce());
    expect(emit).toHaveBeenCalledWith({ ...id, generation: p.generation, sequence: 1, text: "one" });
    dispatch.cancel(target.id, input);
    expect(dispatch.receipt(target.id, id)?.state).toBe("stopping");
    await vi.waitFor(() => expect(p.frames.at(-1)).toEqual({ ...id, machineId: target.id, generation: p.generation,
      type: "turn.cancel", v: 1 }));
    p.send("turn.text", { ...id, sequence: 2, text: "late" });
    p.send("turn.end", { ...id, state: "cancelled" });
    expect(await pending).toEqual({ ...id, state: "cancelled" });
    expect(emit).toHaveBeenCalledOnce();
    const closed = once(p.ws, "close");
    p.send("turn.end", { ...id, state: "completed" });
    await closed;
    expect(dispatch.receipt(target.id, id)?.state).toBe("cancelled");
  });

  it.each(["early", "foreign", "gap", "duplicate"])("rejects %s text and leaves the agent reserved", async kind => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const p = await peer(base, target), input = turn(), { agentId, requestId } = input;
    const emit = vi.fn(), id = { agentId, requestId };
    const pending = dispatch.start(target.id, p.generation, input, emit);
    const closed = once(p.ws, "close");
    if (kind !== "early") p.send("turn.accepted", id);
    if (kind === "duplicate") p.send("turn.text", { ...id, sequence: 1, text: "allowed" });
    p.send("turn.text", { requestId, agentId: kind === "foreign" ? randomUUID() : agentId,
      sequence: kind === "gap" ? 2 : 1, text: "refused" });
    expect((await closed)[0]).toBe(1008);
    expect((await pending).state).toBe("unknown");
    expect(emit.mock.calls.map(([chunk]) => chunk.text)).toEqual(kind === "duplicate" ? ["allowed"] : []);
    expect(dispatch.busy(agentId)).toBe(true);
    expect(dispatch.refusals(target.id)?.count).toBe(1);
  });

  it("keeps unconfirmed stops busy and permits only the owner to confirm the outcome", async () => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const p = await peer(base, target), input = turn(), { agentId, requestId } = input;
    const id = { agentId, requestId };
    const pending = dispatch.start(target.id, p.generation, input, vi.fn());
    p.send("turn.accepted", id);
    p.send("turn.unknown", id);
    expect((await pending).state).toBe("unknown");
    expect(dispatch.busy(agentId)).toBe(true);
    expect(() => dispatch.cancel(randomUUID(), id)).toThrow();
    p.send("turn.end", { ...id, state: "failed" });
    await vi.waitFor(() => expect(dispatch.busy(agentId)).toBe(false));
  });

  it("releases the tool grant on normal completion even while its Fleet signal remains live", async () => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const p = await peer(base, target), input = turn(), { agentId, requestId } = input;
    const id = { agentId, requestId };
    const grant = { signal: new AbortController().signal, tools: ["task"], dispatch: vi.fn(async () => ({ tools: [] })) };
    const pending = dispatch.start(target.id, p.generation, input, vi.fn(), grant);
    const body = { op: "native-mcp", method: "tools/list", params: {} };
    p.send("turn.accepted", id);
    p.send("tool.call", { ...id, sequence: 1, body });
    await vi.waitFor(() => expect(p.frames.at(-1)).toMatchObject({ type: "tool.result", ok: true }));
    p.send("turn.end", { ...id, state: "completed" });
    expect((await pending).state).toBe("completed");
    expect(grant.signal.aborted).toBe(false);
    const closed = once(p.ws, "close");
    p.send("tool.call", { ...id, sequence: 2, body });
    await vi.waitFor(() => expect(p.ws.readyState).toBe(WebSocket.CLOSED));
    expect((await closed)[0]).toBe(1008);
    expect(grant.dispatch).toHaveBeenCalledOnce();
  });

  it("refuses the 33rd unresolved turn per machine and frees a slot on completion", async () => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const p = await peer(base, target);
    const inputs = Array.from({ length: 32 }, () => turn());
    const start = (input: ReturnType<typeof turn>) => dispatch.start(target.id, p.generation, input, vi.fn());
    const pending = inputs.map(start);
    const extra = turn();
    expect(() => start(extra)).toThrow("invalid-linux-dispatch");
    expect(dispatch.busy(extra.agentId)).toBe(false);
    const other = register(hub), q = await peer(base, other);
    pending.push(dispatch.start(other.id, q.generation, turn(), vi.fn()));
    const { agentId, requestId } = inputs[0];
    p.send("turn.accepted", { agentId, requestId });
    p.send("turn.end", { agentId, requestId, state: "completed" });
    expect((await pending[0]).state).toBe("completed");
    await vi.waitFor(() => expect(p.starts()).toHaveLength(32));
    pending.push(start(extra));
    await vi.waitFor(() => expect(p.starts()).toHaveLength(33));
    hub.close();
    await Promise.all(pending);
  });

  it("refuses turn.end before acceptance on a live request and keeps the reservation", async () => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const p = await peer(base, target), input = turn(), { agentId, requestId } = input;
    const pending = dispatch.start(target.id, p.generation, input, vi.fn());
    await vi.waitFor(() => expect(p.starts()).toHaveLength(1));
    const closed = once(p.ws, "close");
    p.send("turn.end", { agentId, requestId, state: "completed" });
    expect((await pending).state).toBe("unknown");
    expect((await closed)[0]).toBe(1008);
    expect(dispatch.busy(agentId)).toBe(true);
    expect(dispatch.receipt(target.id, input)?.state).toBe("unknown");
    expect(dispatch.refusals(target.id)?.count).toBe(1);
  });

  it("reissues only the pending cancellation on a fresh generation", async () => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const p = await peer(base, target), input = turn();
    const pending = dispatch.start(target.id, p.generation, input, vi.fn());
    p.ws.terminate();
    expect((await pending).state).toBe("unknown");
    dispatch.cancel(target.id, input);
    const next = await peer(base, target);
    expect(next.frames.at(-1)).toMatchObject({ type: "turn.cancel", requestId: input.requestId });
    expect(next.starts()).toEqual([]);
    expect(dispatch.busy(input.agentId)).toBe(true);
    expect(() => dispatch.start(target.id, p.generation, turn(), vi.fn())).toThrow();
  });

  it("checks inventory and write consent before reservation and forwards no extra fields", async () => {
    const { hub, base, dispatch } = await coordinator(), target = register(hub);
    const p = await peer(base, target), input = turn();
    for (const patch of [{ name: "missing" }, { permission: "workspace-write" as const }, { agentId: randomUUID() }]) {
      expect(() => dispatch.start(target.id, p.generation, { ...input, selection: { ...input.selection, ...patch } }, vi.fn())).toThrow();
      expect(dispatch.busy(input.agentId)).toBe(false);
    }
    Object.assign(input, { endpoint: "private" });
    const pending = dispatch.start(target.id, p.generation, input, vi.fn());
    await vi.waitFor(() => expect(p.starts()).toHaveLength(1));
    expect(p.starts()[0].input?.endpoint).toBeUndefined();
    hub.linux!.revoke(target.id);
    expect((await pending).state).toBe("unknown");
    expect(dispatch.busy(input.agentId)).toBe(true);
  });
});
