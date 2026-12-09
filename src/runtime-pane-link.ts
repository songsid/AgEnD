/** Private authenticated link to a persistent host. Closing the runtime client never closes its CLI panes. */
import WebSocket from "ws";
import { validateRequestContextCallStamp, type RequestContextCallStamp } from "./request-context-call-protocol.js";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { spawn } from "./child-process.js";
import { readPaneSystemBootId } from "./runtime-pane-boot.js";
import { nativeCliEnvironment } from "./windows-cli-worker.js";
import { runtimeJobDigest } from "./runtime-client-store.js";
import { RuntimePaneStore } from "./runtime-pane-store.js";
import { protectPaneDirectory, protectRuntimeProfileDirectorySync, readPaneHostDescriptor, verifyLocalPaneAncestors, type PaneHostDescriptor } from "./runtime-pane-private.js";
import { validateRuntimePaneRequest, validateRuntimePaneSnapshot, validateRuntimePaneShutdown, type RuntimePaneSnapshot } from "./runtime-pane-protocol.js";
import type {} from "./runtime-pane-service.js";
import { validatePaneMcpBody, type PaneMcpBody } from "./runtime-pane-mcp-protocol.js";
import { readLocalPaneLayout, updateLocalPaneStartup } from "./runtime-pane-local-layout.js";
import { PANE_HOST_DIRECTORY } from "./runtime-pane-store.js";
export interface PaneLinkOptions {
  requestContextProtocol?: 1;
  localStartupDiagnostics?: true;
  privateLocalGeneration?: string;
  directory: string;
  server: string;
  machineId: string;
  /** This Runtime's credential profile root, handed to a NEW pane host so it can map a profile name to a folder under it. */
  credentialRoot?: string;
  online(): boolean;
  maxAgents(): number;
  epoch?(): string;
  output?(snapshot: RuntimePaneSnapshot): void;
  /** Transport loss only; retained CLI/process ownership is unchanged. */
  disconnected?(): void;
  mcp?(body: PaneMcpBody, current: () => boolean, stamp?: RequestContextCallStamp): Promise<unknown>;
}
interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
export class RuntimePaneLink {
  private mcpPending = 0;
  private pending = new Map<string, Pending>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  private cleanupOnly=false;
  private idleShutdown = false;
  private requestContextNegotiated = false;
  requestContextSupported(): boolean { return this.requestContextNegotiated; }
  private readonly clientEpoch = randomUUID();
  private constructor(private socket: WebSocket, readonly hostBootId: string, private options: Pick<PaneLinkOptions, "online" | "maxAgents" | "output" | "epoch" | "mcp" | "disconnected" | "requestContextProtocol">) {}
  static async open(options: PaneLinkOptions): Promise<RuntimePaneLink> {
    if (process.platform !== "win32") throw Error("Persistent pane host requires Windows Node");
    const directory = join(options.directory, PANE_HOST_DIRECTORY);
    if (options.privateLocalGeneration) protectRuntimeProfileDirectorySync(directory);
    else await protectPaneDirectory(directory);
    const scope = runtimeJobDigest({ server: options.server, machineId: options.machineId });
    let descriptor = readPaneHostDescriptor(directory, scope);
    const systemBootId = await readPaneSystemBootId();
    let live = false;
    if (descriptor && !(descriptor.systemBootId && systemBootId && descriptor.systemBootId !== systemBootId)) {
      live = true;
      try { process.kill(descriptor.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") live = false; }
    }
    if (!live) {
      if (options.localStartupDiagnostics) await verifyLocalPaneAncestors(directory);
      const proof = options.privateLocalGeneration
        ? { scope: options.machineId, generation: options.privateLocalGeneration, operation: randomUUID().replaceAll("-", "") }
        : undefined;
      if (proof) {
        const selected = await updateLocalPaneStartup("ReserveStart", proof);
        if (selected.state !== options.directory) throw Error("Local pane startup directory changed");
      }
      let child: ReturnType<typeof spawn> | undefined;
      let failed = false;
      try {
        child = spawn(process.execPath, [fileURLToPath(new URL("./runtime-pane-service.js", import.meta.url)), directory, scope,
          ...(options.credentialRoot ? [options.credentialRoot] : []),
          ...(options.requestContextProtocol === 1 ? ["--request-context-call-v1"] : []),
          ...(proof ? [`--local-start=${proof.scope}:${proof.generation}:${proof.operation}`] : []),
        ], {
          detached: true, windowsHide: true, stdio: "ignore", shell: false, env: nativeCliEnvironment(),
        });
        child.on("error", () => { failed = true; });
        child.unref();
        const deadline = performance.now() + 120_000;
        const prior = descriptor?.hostBootId;
        for (;;) {
          if (failed || child.exitCode !== null || child.signalCode !== null) throw Error("Pane host startup was not confirmed");
          descriptor = readPaneHostDescriptor(directory, scope);
          if (descriptor && descriptor.hostBootId !== prior && descriptor.pid === child.pid) {
            if (!proof) break;
            const selected = await readLocalPaneLayout(proof.scope).catch(() => null);
            if (selected?.layout === "private" && selected.generation === proof.generation && selected.state === options.directory) break;
          }
          if (performance.now() > deadline) throw Error("Pane host startup deadline; its state is retained for inspection");
          await new Promise(done => setTimeout(done, 50));
        }
      } catch (error) {
        if (proof && (!child || child.exitCode !== null || child.signalCode !== null || failed && !child.pid)) {
          await updateLocalPaneStartup("ReleaseStart", proof, child?.pid).catch(() => {});
        }
        throw error;
      }
    }
    if (!descriptor) throw Error("Pane host descriptor is unavailable");
    // A live descriptor which cannot authenticate is held, never replaced by another host.
    return this.attach(descriptor, options);
  }
  /** Attach-only discovery under the foreground profile lock. Never starts or recovers a host to manufacture idle. */
  static async drainExistingForUpdate(options: PaneLinkOptions, current: () => boolean, existing?: RuntimePaneLink): Promise<void> {
    const directory = join(options.directory, "pane-host"), scope = runtimeJobDigest({ server: options.server, machineId: options.machineId });
    const stat = (path: string) => {
      try { return lstatSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
    };
    const checkDirectory = (path: string): boolean => {
      const entry = stat(path); if (!entry) return false;
      if (!entry.isDirectory() || entry.isSymbolicLink() || process.getuid && entry.uid !== process.getuid()) throw Error("Pane host directory is unconfirmed");
      return true;
    };
    if (!current()) throw Error("Runtime update fence expired");
    if (!checkDirectory(directory)) {
      if (existing?.connected()) throw Error("Connected pane host discovery is unconfirmed");
      return;
    }
    const descriptor = readPaneHostDescriptor(directory, scope);
    if (!descriptor) {
      if (existing?.connected()) throw Error("Connected pane host discovery is unconfirmed");
      // Descriptor absence alone also occurs during host startup and shutdown.
      if (stat(join(directory, "runtime.lock"))) throw Error("Pane host shutdown is unconfirmed");
      if (checkDirectory(join(directory, "state")) && new RuntimePaneStore(join(directory, "state")).list().some(row => row.snapshot.state !== "exited")) throw Error("Pane reservations remain unconfirmed");
      if (!current()) throw Error("Runtime update fence expired");
      return;
    }
    // Attaching replaces the host's current client. Reuse our live link so a busy refusal
    // preserves its output and MCP transport; discovery is only for a detached Runtime.
    if (existing?.connected() && existing.hostBootId !== descriptor.hostBootId) throw Error("Connected pane host boot changed");
    const retained = existing?.connected() ? existing : undefined;
    const link = retained ?? await this.attach(descriptor, options);
    try {
      if (!current()) throw Error("Runtime update fence expired");
      await link.drainForUpdate();
      const deadline = performance.now() + 10_000;
      for (;;) {
        if (!current()) throw Error("Runtime update fence expired");
        let gone = false;
        try { process.kill(descriptor.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") gone = true; }
        if (gone && !stat(join(directory, "host.json")) && !stat(join(directory, "runtime.lock"))) return;
        if (performance.now() >= deadline) throw Error("Pane host physical shutdown is unconfirmed");
        await new Promise(done => setTimeout(done, 25));
      }
    } finally { if (!retained) await link.stop(); }
  }
  /** Authenticated discovery seam; fixtures bind only private loopback services. */
  static attach(descriptor: PaneHostDescriptor, options: Pick<PaneLinkOptions, "online" | "maxAgents" | "output" | "epoch" | "mcp" | "disconnected" | "requestContextProtocol">): Promise<RuntimePaneLink> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${descriptor.port}/pane/v1`, { headers: { Authorization: `Bearer ${descriptor.token}` },
        handshakeTimeout: 10_000, maxPayload: 256 * 1024, followRedirects: false, perMessageDeflate: false });
      const link = new RuntimePaneLink(socket, descriptor.hostBootId, options);
      let ready = false;
      const deadline = setTimeout(() => { socket.terminate(); reject(Error("Pane host authentication deadline")); }, 10_000);
      socket.on("error", () => {});
      socket.on("close", () => { clearTimeout(deadline); link.closePending(); if (!ready) reject(Error("Pane host attachment is unconfirmed")); });
      socket.on("message", (bytes, binary) => {
        try {
          if (binary) throw Error("Binary pane frame");
          const value = JSON.parse(bytes.toString());
          if (!ready) {
            if (value?.type !== "hello" || value.hostBootId !== descriptor.hostBootId) throw Error("Pane host boot changed");
            link.idleShutdown = value.idleShutdown === 1;
            if (value.requestContextProtocol !== undefined && value.requestContextProtocol !== 1) throw Error("Invalid originating-call protocol");
            link.requestContextNegotiated = options.requestContextProtocol === 1 && value.requestContextProtocol === 1;
            ready = true; clearTimeout(deadline); link.lease(); link.timer = setInterval(() => link.lease(), 5000); link.timer.unref(); resolve(link); return;
          }
          if (value?.type === "mcp.request") {
            if (Object.keys(value).some(key => !["type", "id", "epoch", "body", "requestContext"].includes(key)) || !/^[a-f0-9-]{36}$/i.test(value.id) || value.epoch !== link.epoch()) throw Error("Invalid pane MCP frame");
            if (value.requestContext !== undefined && !link.requestContextNegotiated) throw Error("Originating-call protocol not negotiated");
            const stamp = value.requestContext !== undefined ? validateRequestContextCallStamp(value.requestContext) : undefined;
            if (link.requestContextNegotiated && !stamp) throw Error("Originating-call stamp missing");
            const body = validatePaneMcpBody(value.body), epoch = value.epoch;
            const current = (): boolean => !link.closed && !link.cleanupOnly && socket.readyState === WebSocket.OPEN && options.online() && link.epoch() === epoch;
            if (link.mcpPending >= 32) throw Error("Pane MCP transport backlog");
            link.mcpPending++;
            void (async () => {
              try {
                if (!current() || !options.mcp) throw Error("Pane MCP lease unavailable");
                const result = stamp ? await options.mcp(body, current, stamp) : await options.mcp(body, current);
                if (current()) link.mcpReply(value.id, epoch, true, result);
              } catch { if (current()) link.mcpReply(value.id, epoch, false); }
              finally { link.mcpPending--; }
            })();
            return;
          }
          if (value?.type === "output") { options.output?.(validateRuntimePaneSnapshot(value.snapshot)); return; }
          if (value?.type !== "response" || typeof value.id !== "string" || typeof value.ok !== "boolean") throw Error("Invalid pane reply");
          const pending = link.pending.get(value.id); if (!pending) return;
          link.pending.delete(value.id); clearTimeout(pending.timer);
          const refusal = typeof value.refusal === "string" && value.refusal.length <= 500 && !/[\x00-\x1f\x7f]/.test(value.refusal) ? value.refusal : undefined;
          if (value.ok) pending.resolve(value.result); else pending.reject(Error(refusal ?? "Pane host refused operation; inspect its owned snapshot"));
        } catch { socket.close(1008, "Invalid pane host frame"); }
      });
    });
  }
  private mcpReply(id: string, epoch: string, ok: boolean, result?: unknown): void {
    const frame = JSON.stringify({ type: "mcp.result", id, epoch, ok, ...(ok ? { result } : {}) });
    if (Buffer.byteLength(frame) > 256 * 1024 || this.socket.bufferedAmount > 256 * 1024) { this.socket.terminate(); return; }
    this.socket.send(frame);
  }
  connectionChanged(): void { this.lease(); }
  private epoch(): string { return this.options.epoch?.() ?? this.clientEpoch; }
  private lease(): void {
    if (this.socket.readyState !== WebSocket.OPEN || this.closed) return;
    const maxAgents = this.options.maxAgents();
    if (!Number.isInteger(maxAgents) || maxAgents < 1 || maxAgents > 16) { this.socket.close(1008, "Invalid machine limit"); return; }
    this.socket.send(JSON.stringify({ type: "lease", epoch: this.epoch(), online: this.cleanupOnly || this.options.online(), maxAgents, ...(this.requestContextNegotiated ? { requestContextProtocol: 1 } : {}) }));
  }
  request(raw: unknown, current: () => boolean = () => true): Promise<unknown> {
    const request = validateRuntimePaneRequest(raw);
    if (request.action === "input" && request.requestContext && !this.requestContextNegotiated) return Promise.reject(Error("Originating-call protocol not negotiated"));
    if(this.cleanupOnly&&!["list","snapshot","close","shutdown"].includes(request.action))return Promise.reject(Error("Pane link only permits owned retirement"));
    if (!current() || this.closed || this.socket.readyState !== WebSocket.OPEN || !(this.cleanupOnly || this.options.online())) return Promise.reject(Error("Pane client is disconnected"));
    if (this.pending.size >= 64 || this.socket.bufferedAmount > 256 * 1024) return Promise.reject(Error("Pane client backpressure limit"));
    this.lease();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Error("Pane result unconfirmed; no input is replayed")); }, 125_000); timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ type: "request", id, epoch: this.epoch(), request }), error => {
        if (!error) return;
        const pending = this.pending.get(id); if (pending) { clearTimeout(timer); this.pending.delete(id); reject(Error("Pane result unconfirmed")); }
      });
    });
  }
  connected(): boolean { return !this.closed && this.socket.readyState === WebSocket.OPEN; }
  /** Never closes a live pane: the host must also atomically prove its queues, MCP and reservations empty. */
  async drainForUpdate(): Promise<void> {
    if (!this.idleShutdown || this.pending.size || this.mcpPending || this.socket.bufferedAmount) throw Error("Pane host update-idle proof is unavailable");
    const inventory = await this.request({ action: "list" }) as { hostBootId?: unknown; panes?: unknown };
    if (inventory?.hostBootId !== this.hostBootId || !Array.isArray(inventory.panes) || inventory.panes.length > 4096
      || inventory.panes.map(validateRuntimePaneSnapshot).some(pane => pane.state !== "exited")
      || this.pending.size || this.mcpPending) throw Error("Pane host is busy or unconfirmed");
    validateRuntimePaneShutdown(await this.request({ action: "shutdown", hostBootId: this.hostBootId }), this.hostBootId);
  }
  private closePending(): void {
    if (this.closed) return;
    this.closed = true; clearInterval(this.timer);
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(Error("Pane connection closed; terminal ownership is retained")); }
    this.pending.clear();
    try { this.options.disconnected?.(); } catch { /* cleanup observers cannot change retained ownership */ }
  }
  /** An authenticated explicit machine revocation retires only this enrollment's owned panes. A disconnect never does. */
  async retireOwned():Promise<void>{
    this.cleanupOnly=true;
    const deadline=performance.now()+125_000;
    const request=(value:unknown):Promise<unknown>=>{
      const remaining=deadline-performance.now();if(remaining<=0)return Promise.reject(Error("Owned pane retirement deadline"));
      return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("Owned pane retirement deadline")),remaining);timer.unref();this.request(value).then(result=>{clearTimeout(timer);resolve(result);},error=>{clearTimeout(timer);reject(error);});});
    };
    const inventory=await request({action:"list"}) as {hostBootId?:unknown;panes?:unknown};
    if(inventory?.hostBootId!==this.hostBootId||!Array.isArray(inventory.panes)||inventory.panes.length>4096)throw Error("Owned pane inventory is unconfirmed");
    const panes=inventory.panes.map(validateRuntimePaneSnapshot);
    if(new Set(panes.map(pane=>pane.paneId)).size!==panes.length)throw Error("Owned pane inventory contains duplicate identities");
    // Retire positively observed running Jobs before encountering old unknown reservations.
    panes.sort((a,b)=>Number(b.state==="running")-Number(a.state==="running"));
    for(const pane of panes){if(pane.state==="exited")continue;if(pane.hostBootId!==this.hostBootId)throw Error("Owned pane host changed");
      const current=validateRuntimePaneSnapshot(await request({action:"snapshot",paneId:pane.paneId,launchId:pane.launchId}));
      if(current.hostBootId!==this.hostBootId||current.paneId!==pane.paneId||current.launchId!==pane.launchId||current.agentId!==pane.agentId||current.instance!==pane.instance)throw Error("Owned pane retirement identity changed");
      if(current.state==="exited")continue;
      const exited=validateRuntimePaneSnapshot(await request({action:"close",paneId:current.paneId,launchId:current.launchId,sequence:current.commandSequence+1,operationId:randomUUID()}));
      if(exited.hostBootId!==this.hostBootId||exited.paneId!==pane.paneId||exited.launchId!==pane.launchId||exited.agentId!==pane.agentId||exited.instance!==pane.instance||exited.state!=="exited")throw Error("Owned pane retirement exit is unconfirmed");
    }
    // Only explicit disable/revoke calls retireOwned. A transport/coordinator restart merely detaches via stop().
    validateRuntimePaneShutdown(await request({action:"shutdown",hostBootId:this.hostBootId}),this.hostBootId);
  }
  async stop(): Promise<void> { this.closePending(); this.socket.terminate(); }
}
