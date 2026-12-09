/** Long-lived local terminal host. Authenticated connection clients may come and go without respawning a CLI. */
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import WebSocket, { WebSocketServer } from "ws";
import { spawnNativePane } from "./runtime-pane-process.js";
import { RuntimePaneHost, type RuntimePaneHostOptions } from "./runtime-pane-host.js";
import { readPaneSystemBootId } from "./runtime-pane-boot.js";
import { PANE_HOST_DIRECTORY, PANE_HOST_STATE_DIRECTORY, RuntimePaneStore } from "./runtime-pane-store.js";
import { RuntimeClientStore, runtimeJobDigest } from "./runtime-client-store.js";
import { protectPaneDirectory, protectRuntimeProfileDirectorySync, savePaneHostDescriptor, removePaneHostDescriptor, type PaneHostDescriptor } from "./runtime-pane-private.js";
import { updateLocalPaneStartup, type LocalPaneStartup } from "./runtime-pane-local-layout.js";
import { validateRuntimePaneShutdown, type RuntimePaneSnapshot } from "./runtime-pane-protocol.js";
import { PaneMcpRelay } from "./runtime-pane-mcp-relay.js";
import { RuntimeUpdateActivity } from "./runtime-update-activity.js";
import { CredentialProfileRefusal, rememberCredentialStatus, requireCredentialProfile, type CredentialProfileCli } from "./runtime-credential-profiles.js";
import { probeCredentialProfileStatus, validWindowsDirectory, type CredentialProfileAnswer } from "./windows-cli-worker.js";
export interface PaneServiceOptions {
  requestContextProtocol?: 1;
  localStartup?: LocalPaneStartup;
  directory: string;
  scope: string;
  /** This Runtime's credential profile root (given by the Runtime that starts this host). Absent: the host refuses every launch that names a profile. */
  credentialRoot?: string;
  /** Test seam for the sign-in check; production asks the CLI itself. */
  probeLogin?(cli: CredentialProfileCli, home: string): Promise<boolean | null>;
  createHost?(options: RuntimePaneHostOptions): RuntimePaneHost;
}
const MAX_FRAME = 256 * 1024;
export async function startPaneService(options: PaneServiceOptions): Promise<{ descriptor: PaneHostDescriptor; close(): Promise<void> }> {
  if (!/^[a-f0-9]{64}$/.test(options.scope)) throw Error("Invalid pane enrollment scope");
  if (options.localStartup) {
    const proof = options.localStartup;
    const selected = await updateLocalPaneStartup("ValidateStart", proof);
    if (options.credentialRoot || options.scope !== runtimeJobDigest({ server: "http://127.0.0.1", machineId: proof.scope })
        || options.directory !== join(selected.state, PANE_HOST_DIRECTORY)) throw Error("Local pane startup identity changed");
    protectRuntimeProfileDirectorySync(options.directory);
  } else await protectPaneDirectory(options.directory);
  const bootId = randomUUID(), token = randomBytes(32).toString("hex");
  const systemBootId = await readPaneSystemBootId();
  if (options.localStartup && !systemBootId) throw Error("Local pane startup Windows boot is unconfirmed");
  const unlock = new RuntimeClientStore(options.directory).lock(bootId, systemBootId);
  let requestContextNegotiated = false;
  let current: WebSocket | null = null, generation = 0, onlineUntil = 0, limit = 4, closing = false, leaseEpoch = "";
  const store = new RuntimePaneStore(join(options.directory, PANE_HOST_STATE_DIRECTORY)); store.recoverInterrupted(systemBootId);
  const output = new Map<string, RuntimePaneSnapshot>();
  let relay!: PaneMcpRelay;
  const hostOptions: RuntimePaneHostOptions = { store, bootId, ...(systemBootId ? { systemBootId } : {}), online: () => !!current && current.readyState === WebSocket.OPEN && performance.now() < onlineUntil,
    ...(options.requestContextProtocol === 1 ? { requestContextNegotiated: () => requestContextNegotiated,
      installRequestContext: (owner: import("./runtime-pane-mcp-protocol.js").PaneMcpOwner, stamp: import("./request-context-call-protocol.js").RequestContextCallStamp) => relay.installRequestContext(owner, stamp) } : {}),
    ...(options.localStartup ? { spawn: (launch, owner) => {
      // An external workspace change can invalidate the staged tree after the
      // host mounted. Reverify before the Job loads its helper from that tree.
      protectRuntimeProfileDirectorySync(fileURLToPath(new URL("../", import.meta.url)));
      return spawnNativePane(launch, owner);
    } } : {}),
    maxAgents: () => limit, mcpConnection: (owner, tools) => relay.connection(owner, tools), output: snapshot => {
      if (options.requestContextProtocol === 1 && snapshot.state === "exited") relay.retire({ hostBootId: snapshot.hostBootId, paneId: snapshot.paneId, launchId: snapshot.launchId, agentId: snapshot.agentId, instance: snapshot.instance });
      output.set(snapshot.paneId, snapshot);
    },
    ...(options.credentialRoot ? {
      credentialHome: (cli: string, name: string) => requireCredentialProfile(options.credentialRoot!, cli, name),
      credentialLogin: async (cli: string, home: string, name: string) => {
        const answer: CredentialProfileAnswer = options.probeLogin ? { loggedIn: await options.probeLogin(cli as CredentialProfileCli, home) } : await probeCredentialProfileStatus(cli as CredentialProfileCli, home);
        rememberCredentialStatus(options.credentialRoot!, cli as CredentialProfileCli, name, answer);
        return answer.loggedIn;
      },
    } : {}) };
  const host = options.createHost?.(hostOptions) ?? new RuntimePaneHost(hostOptions);
  const activity = new RuntimeUpdateActivity();
  const mcpPending = new Map<string, { epoch: string; socket: WebSocket; accept(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  const cancelMcp = (): void => { for (const row of mcpPending.values()) { clearTimeout(row.timer); row.reject(Error("Pane MCP connection changed")); } mcpPending.clear(); };
  let mounted = !options.localStartup;
  let port = 0, descriptor: PaneHostDescriptor | undefined, closePromise: Promise<void> | undefined;
  relay = new PaneMcpRelay({ ...(options.requestContextProtocol === 1 ? { requestContextProtocol: 1 as const } : {}), secret: token, endpoint: () => `http://127.0.0.1:${port}/agent`,
    owned: owner => !closing && owner.hostBootId === bootId && host.owns(owner),
    forward: (body, owned, stamp) => {
      if (stamp && !requestContextNegotiated) return Promise.reject(Error("Originating-call protocol not negotiated"));
      const socket = current, capturedEpoch = leaseEpoch;
      if (!socket || !hostOptions.online() || !owned() || mcpPending.size >= 32) return Promise.reject(Error("Pane MCP coordinator is unavailable"));
      const id = randomUUID();
      return new Promise((accept, reject) => {
        const timer = setTimeout(() => { mcpPending.delete(id); reject(Error("Pane MCP result is unconfirmed")); }, 90_000); timer.unref();
        mcpPending.set(id, { epoch: capturedEpoch, socket, timer, accept: value => owned() ? accept(value) : reject(Error("Pane MCP owner changed")), reject });
        send(socket, { type: "mcp.request", id, epoch: capturedEpoch, body, ...(stamp ? { requestContext: stamp } : {}) });
      });
    } });
  const server = createServer((req, res) => {
    if (!activity.accepting) { req.resume(); res.writeHead(503); res.end(); return; }
    if (req.url === "/agent") void relay.handle(req, res); else { res.writeHead(404); res.end(); }
  });
  server.maxConnections = 64; server.headersTimeout = 10_000; server.requestTimeout = 10_000; server.keepAliveTimeout = 2000;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false });
  const send = (socket: WebSocket, value: unknown): void => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text) > MAX_FRAME || socket.bufferedAmount > MAX_FRAME) { socket.terminate(); return; }
    socket.send(text);
  };
  server.on("upgrade", (req, socket, head) => {
    const supplied = req.headers.authorization;
    if (!mounted || closing || req.method !== "GET" || req.url !== "/pane/v1" || req.headers.origin || req.headers.cookie
      || typeof supplied !== "string" || Buffer.byteLength(supplied) !== 71
      || !timingSafeEqual(Buffer.from(supplied), Buffer.from(`Bearer ${token}`))) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, peer => wss.emit("connection", peer));
  });
  wss.on("connection", (socket: WebSocket) => {
    cancelMcp();
    const epoch = ++generation; const previous = current; current = socket; onlineUntil = 0; leaseEpoch = ""; requestContextNegotiated = false;
    previous?.close(1008, "Pane client replaced");
    send(socket, { type: "hello", hostBootId: bootId, idleShutdown: 1, ...(options.requestContextProtocol === 1 ? { requestContextProtocol: 1 } : {}) });
    socket.on("error", () => {});
    socket.on("close", () => { if (current === socket) { current = null; onlineUntil = 0; generation++; cancelMcp(); } });
    let pending = 0;
    socket.on("message", (bytes, binary) => {
      if (current !== socket || generation !== epoch || binary || pending >= 64) { socket.close(1008, "Invalid pane connection"); return; }
      void (async () => {
        const value = JSON.parse(bytes.toString());
        if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid pane frame");
        if (value.type === "lease") {
          if (Object.keys(value).some(key => !["type", "epoch", "online", "maxAgents", "requestContextProtocol"].includes(key)) || typeof value.online !== "boolean" || !/^[a-f0-9-]{36}$/i.test(value.epoch)
            || !Number.isInteger(value.maxAgents) || value.maxAgents < 1 || value.maxAgents > 16) throw Error("Invalid pane lease");
          if (value.requestContextProtocol !== undefined && (value.requestContextProtocol !== 1 || options.requestContextProtocol !== 1)) throw Error("Originating-call protocol not negotiated");
          const scoped = value.requestContextProtocol === 1;
          if (leaseEpoch === value.epoch && requestContextNegotiated && !scoped) throw Error("Originating-call protocol cannot downgrade a connection");
          requestContextNegotiated = scoped;
          if (value.epoch !== leaseEpoch || !value.online) cancelMcp();
          leaseEpoch = value.epoch; onlineUntil = value.online ? performance.now() + 15_000 : 0; limit = value.maxAgents; return;
        }
        if (value.type === "mcp.result") {
          if (Object.keys(value).some(key => !["type", "id", "epoch", "ok", "result"].includes(key)) || !/^[a-f0-9-]{36}$/i.test(value.id) || typeof value.ok !== "boolean") throw Error("Invalid pane MCP reply");
          const row = mcpPending.get(value.id); if (!row) return;
          if (row.socket !== socket || row.epoch !== leaseEpoch || value.epoch !== leaseEpoch || !hostOptions.online()) return;
          mcpPending.delete(value.id); clearTimeout(row.timer);
          if (value.ok) row.accept(value.result); else row.reject(Error("Pane MCP coordinator refused the request"));
          return;
        }
        if (value.type !== "request" || Object.keys(value).some(key => !["type", "id", "epoch", "request"].includes(key)) || !/^[a-f0-9-]{36}$/i.test(value.id) || value.epoch !== leaseEpoch) throw Error("Invalid pane frame");
        pending++;
        let leave: (() => void) | undefined, release: (() => void) | undefined;
        try {
          if (value.request?.action === "shutdown") {
            const fence = activity.tryFence(value.id,
              () => !closing && current === socket && generation === epoch && value.epoch === leaseEpoch && hostOptions.online(),
              () => relay.pendingCount === 0 && mcpPending.size === 0);
            if (!fence) throw Error("Pane service still has in-flight work");
            release = () => fence.release();
          } else leave = activity.enter();
          const result = await host.request(value.request, () => current === socket && generation === epoch && value.epoch === leaseEpoch && hostOptions.online());
          if (value.request?.action === "shutdown") {
            validateRuntimePaneShutdown(result, bootId); closing = true;
            // Flush the positive no-live-work ACK before closing the link. A lost ACK still closes only an idle host.
            try {
              if (current === socket && socket.readyState === WebSocket.OPEN) await new Promise<void>(done => {
                const timer = setTimeout(done, 1000);
                socket.send(JSON.stringify({ type: "response", id: value.id, ok: true, result }), () => { clearTimeout(timer); done(); });
              });
            } finally { await closeService(); }
          } else if (current === socket) send(socket, { type: "response", id: value.id, ok: true, result });
        }
        catch (error) {
          // Only a credential-profile refusal carries its own text across: it names a profile and a command, never a path or a secret.
          const refusal = error instanceof CredentialProfileRefusal ? error.message.slice(0, 500) : undefined;
          if (current === socket) send(socket, { type: "response", id: value.id, ok: false, error: "Pane operation refused; refresh its owned state before retrying", ...(refusal ? { refusal } : {}) });
        }
        finally { leave?.(); release?.(); pending--; }
      })().catch(() => socket.close(1008, "Invalid pane frame"));
    });
  });
  const flush = setInterval(() => {
    if (current) for (const snapshot of output.values()) send(current, { type: "output", snapshot });
    output.clear();
  }, 100);
  const closeService = (): Promise<void> => closePromise ??= (async () => {
    closing = true; activity.close(); onlineUntil = 0; clearInterval(flush); cancelMcp();
    for (const socket of wss.clients) socket.terminate();
    await host.stop();
    const closed = new Promise<void>(done => server.close(() => done()));
    server.closeAllConnections(); await closed; wss.close();
    try { if (descriptor) removePaneHostDescriptor(options.directory, descriptor); } finally { unlock(); }
  })();
  try {
    await new Promise<void>((accept, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); accept(); }); });
    const address = server.address(); if (!address || typeof address === "string") throw Error("Pane host listen failed");
    port = address.port;
    descriptor = { version: 1, scope: options.scope, hostBootId: bootId, ...(systemBootId ? { systemBootId } : {}), pid: process.pid, port: address.port, token };
    savePaneHostDescriptor(options.directory, descriptor);
    if (options.localStartup) await updateLocalPaneStartup("MountStart", options.localStartup);
    mounted = true;
    return { descriptor, close: closeService };
  } catch (error) {
    if (descriptor) await closeService().catch(() => {});
    else { clearInterval(flush); server.close(); wss.close(); unlock(); }
    throw error;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(4);
  const scoped = args.filter(arg => arg === "--request-context-call-v1");
  const local = args.filter(arg => arg.startsWith("--local-start="));
  const roots = args.filter(arg => arg !== "--request-context-call-v1" && !arg.startsWith("--local-start="));
  const localProof = /^--local-start=([a-f0-9]{64}):([a-f0-9]{32}):([a-f0-9]{32})$/.exec(local[0] ?? "");
  const root = roots[0];
  if (process.platform !== "win32" || process.argv.length < 4 || args.length > 2 || roots.length > 1
      || scoped.length > 1 || local.length > 1 || local.length && (!localProof || root !== undefined)
      || root !== undefined && !validWindowsDirectory(root)) process.exitCode = 1;
  else void startPaneService({
    directory: process.argv[2], scope: process.argv[3],
    ...(scoped.length ? { requestContextProtocol: 1 as const } : {}),
    ...(root ? { credentialRoot: root } : {}),
    ...(localProof ? { localStartup: { scope: localProof[1], generation: localProof[2], operation: localProof[3] } } : {}),
  }).then(service => {
    const stop = (): void => { void service.close().catch(() => { process.exitCode = 1; }); };
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
  }).catch(() => { process.exitCode = 1; });
}
