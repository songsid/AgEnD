import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeClient, describeRuntimeStop, pairRuntime, type RuntimeBridge } from "../src/runtime-client.js";
import { runtimeClaimFingerprint } from "../src/runtime-protocol.js";
import { RuntimeClientStore } from "../src/runtime-client-store.js";
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";
import { WindowsCliBridge, type WindowsCliProbe, type WindowsCliTask, type WindowsRunOptions } from "../src/windows-cli.js";
import { PERSONAL_AGENT_PROFILE, PERSONAL_AGENT_ANSWER_ONLY_PROFILE } from "../src/runtime-personal-protocol.js";

const directories: string[] = [], clients: RuntimeClient[] = [], hubs: RuntimeCoordinator[] = [], servers: Server[] = [];
function home(): string { const path = mkdtempSync(join(tmpdir(), "agend-runtime-client-")); directories.push(path); return path; }
const input = () => ({ requestId: randomUUID(), cli: "codex" as const, cwd: "C:\\workspace", prompt: "Private fixture request; never invoke a real CLI", sandbox: "read-only" as const });
class FakeBridge implements RuntimeBridge {
  readonly tasks = new Map<string, WindowsCliTask>();
  readonly options = new Map<string, WindowsRunOptions>();
  launches = 0;
  readonly probe = vi.fn(async (): Promise<WindowsCliProbe> => ({ home: "C:\\Users\\fixture", clis: [], probedAt: 1 }));
  readonly prepareWorkspace = vi.fn(async (agentId: string) => `C:\\Users\\fixture\\.agend\\workspaces\\${agentId}`);
  start(raw: unknown, _authorized?: () => boolean, options: WindowsRunOptions = {}): WindowsCliTask {
    const task = raw as ReturnType<typeof input> & {model?:string};
    this.launches++; this.options.set(task.requestId, options);
    const snapshot: WindowsCliTask = { id: task.requestId, cli: task.cli,...(task.model?{model:task.model}:{}), cwd: task.cwd, sandbox: task.sandbox, status: "running", startedAt: Date.now(), output: "" };
    this.tasks.set(snapshot.id, snapshot); return { ...snapshot };
  }
  get(id: string): WindowsCliTask | null { const task = this.tasks.get(id); return task ? { ...task } : null; }
  complete(id: string, output = "fixture result", answer?: string): void {
    const task = this.tasks.get(id)!; Object.assign(task, { status: "completed", finishedAt: Date.now(), outcomeConfirmed: true, output, ...(answer !== undefined ? { answer } : {}) });
    this.options.get(id)?.onSettled?.({ ...task });
  }
  cancel(id: string): WindowsCliTask {
    const task = this.tasks.get(id); if (!task) throw Error("missing fixture");
    Object.assign(task, { status: "cancelled", finishedAt: Date.now(), outcomeConfirmed: true }); this.options.get(id)?.onSettled?.({ ...task }); return { ...task };
  }
  close(): void { for (const task of this.tasks.values()) if (!task.finishedAt) this.cancel(task.id); }
  releaseUnknown(_id: string): void {}
}
async function fixture(options: ConstructorParameters<typeof RuntimeCoordinator>[1] = {},clientOptions:Partial<ConstructorParameters<typeof RuntimeClient>[0]>={}) {
  const hubHome = home(), state = { hub: new RuntimeCoordinator(hubHome, options) }; hubs.push(state.hub);
  const pairing = state.hub.createPairing(), pending = state.hub.pair({ code: pairing.code, name: "Fixture Windows", platform: "win32" });
  state.hub.approve(pending.machineId, state.hub.machine(pending.machineId)?.pairingFingerprint);
  const claim = state.hub.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret }); if (claim.status !== "approved") throw Error("Pairing fixture failed");
  const server = createServer((req, res) => { if (!state.hub.handlePublicRequest(req, res, new URL(req.url ?? "/", "http://localhost"))) { res.writeHead(404); res.end(); } });
  servers.push(server); server.on("upgrade", (req, socket, head) => { if (!state.hub.handleUpgrade(req, socket, head)) socket.destroy(); });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw Error("No fixture port");
  const base = `http://127.0.0.1:${address.port}`, store = new RuntimeClientStore(home()), bridge = new FakeBridge();
  store.saveCredentials({ server: base, machineId: claim.machineId, credential: claim.credential, name: "Fixture Windows" });
  const client = new RuntimeClient({ store, bridge, reconnectMs: 25, disconnectGraceMs: 500, pollMs: 10,...clientOptions }); clients.push(client); await client.start();
  await vi.waitFor(() => expect(client.online()).toBe(true));
  return { state, hubHome, server, base, store, bridge, client, machineId: claim.machineId, credential: claim.credential };
}
afterEach(async () => {
  for (const client of clients.splice(0)) await client.stop();
  for (const hub of hubs.splice(0)) hub.close();
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  for (const path of directories.splice(0)) { if (!resolve(path).startsWith(resolve(tmpdir()) + sep)) throw Error("Unexpected fixture path"); rmSync(path, { recursive: true, force: true }); }
});

describe("a personal Runtime's connection boundary", () => {
  it("offers only personal execution and reports its locally bound folder", async () => {
    const f = await fixture({}, { personalAgent: { folder: "C:\\workspace" } });
    expect(f.state.hub.machine(f.machineId)?.runtimeInfo?.capabilities).toEqual(["exec", PERSONAL_AGENT_PROFILE, PERSONAL_AGENT_ANSWER_ONLY_PROFILE]);
    await vi.waitFor(() => expect(f.state.hub.machine(f.machineId)?.inventory?.personalFolder).toBe("C:\\workspace"));
    const task = input();
    await f.state.hub.call(f.machineId, "run", { task, profile: PERSONAL_AGENT_PROFILE });
    expect(f.bridge.options.get(task.requestId)?.personal).toBe(true);
    f.bridge.complete(task.requestId, "", "Only the final answer.");
    await vi.waitFor(() => expect(f.state.hub.task(task.requestId)?.answer).toBe("Only the final answer."));
    expect(f.state.hub.task(task.requestId)?.output).toBe("");
    expect(new RuntimeClientStore(f.store.directory).get(task.requestId)?.task.answer).toBe("Only the final answer.");
  });
  it("keeps the local enforcement result through the actual coordinator inventory parser",async()=>{
    const f=await fixture({}, {personalAgent:{folder:"C:\\workspace"}});
    f.bridge.probe.mockResolvedValue({home:"C:\\User",probedAt:2,clis:[{id:"codex",path:"C:\\codex.exe",version:"0.167.0",authenticated:true,runnable:true,
      supports:{execution:true,resume:false,model:true,mcp:false},readOnlySupport:true,permissionNote:"",models:[],personalStatus:"sandbox-unavailable"}]});
    await f.state.hub.call(f.machineId,"probe",{force:true});
    await vi.waitFor(()=>expect(f.state.hub.machine(f.machineId)?.inventory?.clis[0].personalStatus).toBe("sandbox-unavailable"));
  });

  it("negotiates Answer only separately and passes no tools or account authority to its worker", async()=>{
    const f=await fixture({}, {personalAgent:{folder:"C:\\workspace"}}),task={...input(),model:"local-model"};
    f.bridge.probe.mockResolvedValue({home:"C:\\User",probedAt:2,clis:[{id:"codex",path:"C:\\codex.exe",version:"0.167.0",authenticated:true,runnable:true,
      supports:{execution:true,resume:false,model:true,mcp:false},readOnlySupport:true,permissionNote:"",models:[{id:"local-model"}],personalStatus:"sandbox-unavailable",answerOnlyStatus:"ready"}]});
    await f.state.hub.call(f.machineId,"probe",{force:true});
    expect(f.state.hub.machine(f.machineId)?.inventory?.clis[0].answerOnlyStatus).toBe("ready");
    await expect(f.state.hub.call(f.machineId,"run",{profile:PERSONAL_AGENT_ANSWER_ONLY_PROFILE,task:input()})).rejects.toThrow(/explicit model/);
    await expect(f.state.hub.call(f.machineId,"run",{profile:PERSONAL_AGENT_ANSWER_ONLY_PROFILE,task:{...task,cli:"claude-code"}})).rejects.toThrow(/Codex/);
    await f.state.hub.call(f.machineId,"run",{profile:PERSONAL_AGENT_ANSWER_ONLY_PROFILE,task});
    expect(f.bridge.options.get(task.requestId)).toMatchObject({personal:true,answerOnly:true});
    expect(f.bridge.options.get(task.requestId)?.mcp).toBeUndefined();
    f.bridge.complete(task.requestId,"","Text from the question only.");
    await vi.waitFor(()=>expect(f.state.hub.task(task.requestId)?.answer).toBe("Text from the question only."));
  });
  it("rejects normal tasks, different folders and extra authority before local acceptance", async () => {
    const f = await fixture({}, { personalAgent: { folder: "C:\\workspace" } });
    const task = input();
    await expect(f.client.operation("run", { task })).rejects.toThrow(/local folder binding/);
    await expect(f.client.operation("run", { task: { ...task, cwd: "C:\\Different" }, profile: PERSONAL_AGENT_PROFILE })).rejects.toThrow(/local folder binding/);
    for (const extra of [{ context: "extra instructions" }, { credentialProfile: "another-account" }, { resumeSessionId: randomUUID() }, { mcp: { tools: ["query_task"] } }]) {
      await expect(f.state.hub.call(f.machineId, "run", { task, profile: PERSONAL_AGENT_PROFILE, ...extra })).rejects.toThrow(/isolated read-only/);
    }
    expect(f.bridge.launches).toBe(0); expect(f.store.get(task.requestId)).toBeNull();
    await expect(f.client.operation("workspace", { agentId: randomUUID() })).rejects.toThrow(/locally selected folder/);
    expect(f.bridge.prepareWorkspace).not.toHaveBeenCalled();
  });
  it("reports a later ACL grant locally and refuses new personal work before it is journaled", async () => {
    const report = vi.fn();
    const f = await fixture({}, { personalAgent: { folder: "C:\\workspace" }, report });
    const detail = "Windows account \"FIXTURE\\SandboxGroup\" has access";
    vi.spyOn(f.store, "recheckPrivacy").mockImplementation(() => { throw Error(detail); });
    const task = input();
    await expect(f.state.hub.call(f.machineId, "run", { task, profile: PERSONAL_AGENT_PROFILE }))
      .rejects.toThrow("Check the Runtime log");
    expect(report).toHaveBeenCalledWith(detail);
    expect(f.store.get(task.requestId)).toBeNull();
    expect(f.bridge.launches).toBe(0);
  });
  it("stops automatic reconnect when a later grant made the personal profile unsafe", async () => {
    const report = vi.fn();
    const f = await fixture({}, { personalAgent: { folder: "C:\\workspace" }, report });
    const detail = "Windows account \"FIXTURE\\SandboxGroup\" has access";
    const recheck = vi.spyOn(f.store, "recheckPrivacy").mockImplementation(() => { throw Error(detail); });
    f.state.hub.close();
    f.state.hub = new RuntimeCoordinator(f.hubHome);
    hubs.push(f.state.hub);
    await vi.waitFor(() => expect(f.client.stopReason?.kind).toBe("refused"));
    expect(recheck).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(detail);
    expect(f.state.hub.machine(f.machineId)?.status).not.toBe("online");
  });
  it("does not let an ordinary Runtime opt in through a run frame", async () => {
    const f = await fixture(), task = input();
    await expect(f.state.hub.call(f.machineId, "run", { task, profile: PERSONAL_AGENT_PROFILE })).rejects.toThrow(/not negotiated/);
    await expect(f.client.operation("run", { task, profile: PERSONAL_AGENT_PROFILE })).rejects.toThrow(/no personal-agent binding/);
    expect(f.bridge.launches).toBe(0);
  });
  it("rejects account, pane and update controls without invoking their handlers", async () => {
    const f = await fixture({}, { personalAgent: { folder: "C:\\workspace" } });
    for (const type of ["account.request", "pane.request", "update.control", "tool.result"])
      await expect((f.client as unknown as { receive(s: string): Promise<void> }).receive(JSON.stringify({ v: 1, type, id: randomUUID() }))).rejects.toThrow(/unavailable on a personal Runtime/);
    expect(f.bridge.launches).toBe(0);
  });
});

describe("outbound runtime with the real coordinator protocol", () => {
  it("authenticates, updates inventory, creates workspaces and returns structured results", async () => {
    const f = await fixture(), agentId = randomUUID();
    expect(f.state.hub.machine(f.machineId)?.status).toBe("online");
    expect(await f.state.hub.call(f.machineId, "probe", {})).toEqual({ home: "C:\\Users\\fixture", clis: [], probedAt: 1 });
    expect(await f.state.hub.call(f.machineId, "workspace", { agentId })).toEqual({ agentId, cwd: `C:\\Users\\fixture\\.agend\\workspaces\\${agentId}` });
    expect(f.bridge.prepareWorkspace).toHaveBeenCalledExactlyOnceWith(agentId);
  });
  it("durably accepts a job, streams snapshots and does not launch a duplicate execution", async () => {
    const f = await fixture(), task = input();
    expect(await f.state.hub.call(f.machineId, "run", { task })).toMatchObject({ id: task.requestId, status: "running" });
    expect(f.store.get(task.requestId)?.seq).toBeGreaterThanOrEqual(2); expect(f.bridge.launches).toBe(1);
    await f.state.hub.call(f.machineId, "run", { task }); expect(f.bridge.launches).toBe(1);
    f.bridge.complete(task.requestId);
    await vi.waitFor(() => expect(f.state.hub.task(task.requestId)?.output).toBe("fixture result"));
    expect(readFileSync(join(f.store.directory, "jobs.json"), "utf8")).not.toContain(task.prompt);
    expect(readFileSync(join(f.store.directory, "jobs.json"), "utf8")).not.toContain(f.credential);
  });
  it("reconnects to a restarted coordinator and replays the same execution snapshot without rerunning", async () => {
    const f = await fixture(), task = input(); await f.state.hub.call(f.machineId, "run", { task });
    f.state.hub.close(); f.state.hub = new RuntimeCoordinator(f.hubHome); hubs.push(f.state.hub);
    await vi.waitFor(() => expect(f.state.hub.machine(f.machineId)?.status).toBe("online"));
    f.bridge.complete(task.requestId, "after reconnect");
    await vi.waitFor(() => expect(f.state.hub.task(task.requestId)?.output).toBe("after reconnect"));
    expect(f.bridge.launches).toBe(1);
  });
  it("M-2239 P2-1 (#2945 review): a client that reconnects with the snapshot of a run since compacted stays connected and reruns nothing", async () => {
    let now = Date.now();
    const f = await fixture({ now: () => now }), task = input();
    await f.state.hub.call(f.machineId, "run", { task });
    f.bridge.complete(task.requestId);
    await vi.waitFor(() => expect(f.state.hub.task(task.requestId)?.status).toBe("completed"));
    now += 8 * 24 * 3_600_000;
    await f.state.hub.call(f.machineId, "probe", { force: true });          // compacts the settled run
    expect(f.state.hub.task(task.requestId)).toBeNull();
    // The runtime restarts with its retained store and republishes the completed job on welcome.
    await f.client.stop();
    const again = new RuntimeClient({ store: new RuntimeClientStore(f.store.directory), bridge: f.bridge, reconnectMs: 25, disconnectGraceMs: 500, pollMs: 10 });
    clients.push(again); await again.start();
    await vi.waitFor(() => expect(again.online()).toBe(true));
    await new Promise(done => setTimeout(done, 300));
    expect(again.online()).toBe(true);
    expect(f.state.hub.machine(f.machineId)?.status).toBe("online");
    expect(f.bridge.launches).toBe(1);
    // Still refused, by its tombstone, if asked to run again.
    await expect(f.state.hub.call(f.machineId, "run", { task })).rejects.toThrow(/compacted/);
  });
  it("cancels only the named active execution and confirms the terminal snapshot", async () => {
    const f = await fixture(), task = input(); await f.state.hub.call(f.machineId, "run", { task });
    expect(await f.state.hub.call(f.machineId, "cancel", { runId: task.requestId })).toMatchObject({ id: task.requestId, status: "cancelled", outcomeConfirmed: true });
    expect(f.store.blocked()).toBe(false);
  });
  it("stops an active execution when the paired machine is revoked instead of reconnecting forever", async () => {
    const f = await fixture(), task = input(); await f.state.hub.call(f.machineId, "run", { task });
    f.state.hub.revoke(f.machineId);
    await f.client.waitUntilStopped();
    expect(f.client.online()).toBe(false); expect(f.bridge.get(task.requestId)?.status).toBe("cancelled");
  });
  it("rejects unsafe remote metadata before invoking the bridge", async () => {
    const f = await fixture(), task = input();
    await expect(f.client.operation("run", { task, mcp: { tools: ["task"], credential: "injected" } })).rejects.toThrow(/MCP/);
    await expect(f.client.operation("run", { task: { ...task, command: "powershell" } })).rejects.toThrow(/Unknown task field/);
    await expect(f.client.operation("workspace", { agentId: "../escape" })).rejects.toThrow(/workspace/);
    expect(f.bridge.launches).toBe(0);
  });
  it("runs an isolated fake worker through the actual native bridge and parses the provider's completion", async () => {
    const f = await fixture(); await f.client.stop();
    const worker = join(home(), "isolated-runtime-worker.mjs");
    writeFileSync(worker, `import {createInterface} from 'node:readline';
const emit=value=>process.stdout.write(JSON.stringify(value)+'\\n');
const finish=value=>process.stdout.write(JSON.stringify(value)+'\\n',()=>process.exit(0));
createInterface({input:process.stdin}).once('line',line=>{
 const request=JSON.parse(line);
 if(request.op==='probe'){finish({type:'probe',home:'C:\\\\Users\\\\fixture',clis:[{id:'codex',path:'C:\\\\fixture\\\\codex.exe',version:'fixture',authenticated:true,runnable:true,readOnlySupport:true,supports:{execution:true,resume:true,model:true,mcp:true},permissionNote:'Isolated fixture',models:[]}]});return;}
 if(request.op==='run'){
  emit({type:'started'});
  const events=[{type:'thread.started',thread_id:'12345678-1234-4321-abcd-123456789012'},{type:'item.completed',item:{type:'agent_message',text:'fake provider completed'}},{type:'turn.completed'}];
  emit({type:'stdout',text:events.map(JSON.stringify).join('\\n')+'\\n'});finish({type:'finished',code:0});
 }
});`);
    const bridge = new WindowsCliBridge(async () => ({ executable: process.execPath, args: [worker] }));
    const client = new RuntimeClient({ store: f.store, bridge, pollMs: 10 }); clients.push(client); await client.start();
    await vi.waitFor(() => expect(client.online()).toBe(true));
    // Match the explicit administrator detection required before any real bridge task, without a real CLI.
    await f.state.hub.call(f.machineId, "probe", {force:true});
    const task = input(); await f.state.hub.call(f.machineId, "run", { task });
    await vi.waitFor(() => {
      const result = f.state.hub.task(task.requestId); if (result?.status === "failed") throw Error(result.error);
      expect(result).toMatchObject({ status: "completed", outcomeConfirmed: true, output: "fake provider completed\n", threadId: "12345678-1234-4321-abcd-123456789012" });
    }, { timeout: 10_000 }).catch(error => {
      throw Error(`${error instanceof Error ? error.message : error}\nBridge: ${JSON.stringify(bridge.get(task.requestId))}\nJournal: ${JSON.stringify(f.store.get(task.requestId))}\nOnline: ${client.online()}`);
    });
    expect(f.store.get(task.requestId)?.task.status).toBe("completed");
  }, 20_000);
  it("#2945 CI: a worker that exits well after its finished line leaves the run completed and the machine online", async () => {
    const f = await fixture(); await f.client.stop();
    const worker = join(home(), "slow-exit-runtime-worker.mjs");
    writeFileSync(worker, `import {createInterface} from 'node:readline';
const emit=value=>process.stdout.write(JSON.stringify(value)+'\\n');
createInterface({input:process.stdin}).once('line',line=>{
 const request=JSON.parse(line);
 if(request.op==='probe'){emit({type:'probe',home:'C:\\\\Users\\\\fixture',clis:[{id:'codex',path:'C:\\\\fixture\\\\codex.exe',version:'fixture',authenticated:true,runnable:true,readOnlySupport:true,supports:{execution:true,resume:true,model:true,mcp:true},permissionNote:'Isolated fixture',models:[]}]});setTimeout(()=>process.exit(0),20);return;}
 emit({type:'started'});
 const events=[{type:'thread.started',thread_id:'12345678-1234-4321-abcd-123456789012'},{type:'item.completed',item:{type:'agent_message',text:'slow exit'}},{type:'turn.completed'}];
 emit({type:'stdout',text:events.map(JSON.stringify).join('\\n')+'\\n'});emit({type:'finished',code:0});
 setTimeout(()=>process.exit(0),400);   // the client polls every 10 ms in between
});`);
    const bridge = new WindowsCliBridge(async () => ({ executable: process.execPath, args: [worker] }));
    const client = new RuntimeClient({ store: f.store, bridge, pollMs: 10 }); clients.push(client); await client.start();
    await vi.waitFor(() => expect(client.online()).toBe(true));
    await f.state.hub.call(f.machineId, "probe", { force: true });
    const task = input(); await f.state.hub.call(f.machineId, "run", { task });
    await vi.waitFor(() => expect(f.state.hub.task(task.requestId)).toMatchObject({ status: "completed", outcomeConfirmed: true, output: "slow exit\n" }), { timeout: 10_000 });
    expect(client.online()).toBe(true);
    expect(f.state.hub.machine(f.machineId)?.status).toBe("online");
  }, 20_000);
  it("relays scoped MCP over the machine channel without exposing machine credentials to the CLI", async () => {
    const handler = vi.fn(async () => ({ content: [{ type: "text", text: "isolated task list" }] }));
    const f = await fixture({ handleMcp: handler }), task = input(); await f.state.hub.call(f.machineId, "run", { task, mcp: { tools: ["task"] } });
    const connection = f.bridge.options.get(task.requestId)?.mcp; expect(connection).toBeDefined();
    expect(JSON.stringify(connection)).not.toContain(f.credential); expect(connection?.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/agent$/);
    const body = { op: "native-mcp", method: "tools/call", callId: "lookup-1", params: { name: "task", arguments: { action: "list" } } };
    const response = await fetch(connection!.endpoint, { method: "POST", headers: { "Content-Type": "application/json", "X-Agend-Native-Token": connection!.token }, body: JSON.stringify(body) });
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ content: [{ type: "text", text: "isolated task list" }] }); expect(handler).toHaveBeenCalledOnce();
    const denied = await fetch(connection!.endpoint, { method: "POST", headers: { Origin: "http://localhost", "X-Agend-Native-Token": connection!.token }, body: JSON.stringify(body) });
    expect(denied.status).toBe(403); expect(handler).toHaveBeenCalledOnce();
    f.bridge.complete(task.requestId);
    expect((await fetch(connection!.endpoint, { method: "POST", headers: { "X-Agend-Native-Token": connection!.token }, body: JSON.stringify(body) })).status).toBe(403);
  });
});

describe("runtime interactive pairing protocol", () => {
  it("stores a credential only after explicit approval and never follows a redirect", async () => {
    const machineId = randomUUID(), requests: string[] = []; let claims = 0;
    const server = createServer((req, res) => {
      requests.push(req.url!); req.resume(); res.setHeader("Content-Type", "application/json");
      if (req.url?.endsWith("/pair")) { res.writeHead(201); res.end(JSON.stringify({ machineId, claimSecret: "c".repeat(64), status: "pending", expiresAt: Date.now() + 10_000 })); }
      else if (++claims === 1) { res.writeHead(202); res.end(JSON.stringify({ status: "pending" })); }
      else { res.writeHead(200); res.end(JSON.stringify({ machineId, status: "approved", credential: "d".repeat(64) })); }
    });
    servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw Error("No fixture port");
    const store = new RuntimeClientStore(home());
    const report=vi.fn();
    const paired = await pairRuntime({ report, server: `http://127.0.0.1:${address.port}`, code: "interactive-code", name: "Fixture", store, pollMs: 1 });
    expect(report).toHaveBeenCalledWith(expect.stringContaining(runtimeClaimFingerprint("c".repeat(64))));
    expect(JSON.stringify(report.mock.calls)).not.toContain("c".repeat(64));
    expect(paired.credential).toBe("d".repeat(64)); expect(store.credentials()?.machineId).toBe(machineId); expect(requests).toEqual(["/runtime/v1/pair", "/runtime/v1/claim", "/runtime/v1/claim"]);
    const redirect = createServer((req, res) => { req.resume(); res.writeHead(307, { Location: `http://127.0.0.1:${address.port}/runtime/v1/pair` }); res.end(); }); servers.push(redirect);
    redirect.listen(0, "127.0.0.1"); await once(redirect, "listening"); const other = redirect.address(); if (!other || typeof other === "string") throw Error("No fixture port");
    await expect(pairRuntime({ server: `http://127.0.0.1:${other.port}`, code: "interactive-code", name: "Fixture", store: new RuntimeClientStore(home()) })).rejects.toThrow();
    expect(requests).toHaveLength(3);
  });
});

describe("manual recovery when a submitted command never reached the runtime", () => {
  it("persists a confirmed terminal tombstone without execution, so a delayed original run cannot launch", async () => {
    const store = new RuntimeClientStore(home()), bridge = new FakeBridge(), client = new RuntimeClient({ store, bridge }), task = input();
    const original = { task, context: "trusted context", mcp: { tools: ["task"] } };
    await expect(client.operation("recover", { runId: task.requestId, confirmedStopped: false, original })).rejects.toThrow(/Confirm/);
    expect(store.get(task.requestId)).toBeNull();
    expect(await client.operation("recover", { runId: task.requestId, confirmedStopped: true, original })).toMatchObject({ id: task.requestId, status: "failed", outcomeConfirmed: true });
    expect(store.get(task.requestId)?.seq).toBe(1);
    expect(await client.operation("run", original)).toMatchObject({ status: "failed", outcomeConfirmed: true });
    expect(bridge.launches).toBe(0); expect(store.blocked()).toBe(false);
    expect(await client.operation("recover", { runId: task.requestId, confirmedStopped: true, original })).toMatchObject({ status: "failed", outcomeConfirmed: true });
  });
  it("rejects mismatched or injected original arguments, preserving execution identity", async () => {
    const store = new RuntimeClientStore(home()), bridge = new FakeBridge(), client = new RuntimeClient({ store, bridge }), task = input();
    await expect(client.operation("recover", { runId: randomUUID(), confirmedStopped: true, original: { task } })).rejects.toThrow(/identity/);
    await expect(client.operation("recover", { runId: task.requestId, confirmedStopped: true, original: { task: { ...task, command: "powershell" } } })).rejects.toThrow(/Unknown task field/);
    await client.operation("recover", { runId: task.requestId, confirmedStopped: true, original: { task } });
    await expect(client.operation("recover", { runId: task.requestId, confirmedStopped: true, original: { task: { ...task, prompt: "changed" } } })).rejects.toThrow(/arguments/);
    expect(bridge.launches).toBe(0);
  });
});

function paneLinkFixture(){return{hostBootId:randomUUID(),request:vi.fn(async()=>({hostBootId:randomUUID(),panes:[]})),connectionChanged:vi.fn(),retireOwned:vi.fn(async()=>{}),stop:vi.fn(async()=>{})};}
it('an authenticated Machine revoked close retires the opened enrollment panes before detaching',async()=>{
 const link=paneLinkFixture(),f=await fixture({},{openPaneLink:async()=>link as never});await f.state.hub.callPane(f.machineId,{action:'list'});f.state.hub.revoke(f.machineId);await vi.waitFor(()=>expect(link.stop).toHaveBeenCalledOnce());expect(link.retireOwned).toHaveBeenCalledOnce();expect(link.retireOwned.mock.invocationCallOrder[0]).toBeLessThan(link.stop.mock.invocationCallOrder[0]);expect(f.client.online()).toBe(false);
});
it.each(['normal stop','connection replaced'])('%s detaches its opened pane transport without retiring resident Jobs',async reason=>{
 const link=paneLinkFixture(),f=await fixture({},{openPaneLink:async()=>link as never});await f.state.hub.callPane(f.machineId,{action:'list'});
 if(reason==='normal stop')await f.client.stop();else{const hub:any=f.state.hub;hub.connections.get(f.machineId).ws.close(1008,'Connection replaced');await vi.waitFor(()=>expect(link.stop).toHaveBeenCalledOnce());}
 expect(link.retireOwned).not.toHaveBeenCalled();expect(link.stop).toHaveBeenCalledOnce();
});
it('unconfirmed revocation retirement still detaches without any restart or retry',async()=>{
 const link=paneLinkFixture(),report=vi.fn(),f=await fixture({},{openPaneLink:async()=>link as never,report});link.retireOwned.mockRejectedValue(Error('unknown exit'));await f.state.hub.callPane(f.machineId,{action:'list'});f.state.hub.revoke(f.machineId);await vi.waitFor(()=>expect(link.stop).toHaveBeenCalledOnce());expect(link.retireOwned).toHaveBeenCalledOnce();expect(report).toHaveBeenCalledWith('Pane cleanup is unconfirmed; its durable reservations remain held.');expect(f.bridge.launches).toBe(0);expect(f.client.online()).toBe(false);
});

describe("#3005 rig recheck: a fresh pairing gets a real CLI inventory with no Refresh", () => {
  it("the runner's real client on a never-probed store: the coordinator's probe forces detection, and the machine's inventory is the report", async () => {
    // As the real bridge: without `force` the cached answer — on a fresh profile the placeholder; with it, detection.
    const report = { home: "C:\\Users\\fixture", probedAt: 1_793_000_000_000, clis: [{ id: "codex", path: "C:\\fixture\\codex.exe", version: "fixture",
      authenticated: true, runnable: true, readOnlySupport: true, supports: { execution: true, resume: true, model: true, mcp: true }, permissionNote: "fixture", models: [] }] };
    const placeholder = { clis: [], home: "", probedAt: null };
    const realLike = async (options?: { force?: boolean }) => (options?.force ? report : placeholder) as unknown as WindowsCliProbe;
    class UnprobedBridge extends FakeBridge { override readonly probe = vi.fn(realLike); }
    const f = await fixture({}, { bridge: new UnprobedBridge() });
    await vi.waitFor(() => expect(f.state.hub.machine(f.machineId)?.inventory?.probedAt).toBe(report.probedAt));
    expect(f.state.hub.machine(f.machineId)?.inventory?.clis.map(c => c.id)).toEqual(["codex"]);
    const bridge = (f.client as any).options.bridge as UnprobedBridge;
    expect(bridge.probe.mock.calls.some(c => (c[0] as { force?: boolean } | undefined)?.force === true)).toBe(true);
  });
});

describe("why the Runtime stopped (connect-agend.bat must show it, not close silently)", () => {
  it("records 'revoked' when AgEnD revokes the connected machine", async () => {
    const f = await fixture(); f.state.hub.revoke(f.machineId); await f.client.waitUntilStopped();
    expect(f.client.stopReason).toMatchObject({ kind: "revoked" });
  });
  it("records 'replaced' when the same credential connects from a second Runtime, and the newer one keeps running", async () => {
    const f = await fixture();
    const second = new RuntimeClient({ store: new RuntimeClientStore(home()), bridge: new FakeBridge(), reconnectMs: 25, pollMs: 10 }); clients.push(second);
    (second as unknown as { options: { store: RuntimeClientStore } }).options.store.saveCredentials({ server: f.base, machineId: f.machineId, credential: f.credential, name: "Copy" });
    await second.start();
    await f.client.waitUntilStopped();
    expect(f.client.stopReason).toMatchObject({ kind: "replaced", detail: "Connection replaced" });
    await vi.waitFor(() => expect(second.online()).toBe(true));
    expect(second.stopReason).toBeUndefined();
  });
  it("records 'refused' when AgEnD no longer knows the saved credential (HTTP 401 at connect)", async () => {
    const f = await fixture(); await f.client.stop(); f.state.hub.revoke(f.machineId);
    const again = new RuntimeClient({ store: f.store, bridge: new FakeBridge(), reconnectMs: 25, pollMs: 10 }); clients.push(again);
    await again.start(); await again.waitUntilStopped();
    expect(again.stopReason).toEqual({ kind: "refused" });
  });
  it("records 'rejected' for any other 1008 close, and leaves a local stop without a reason", async () => {
    const f = await fixture(); (f.state.hub as any).connections.get(f.machineId).ws.close(1008, "Invalid runtime message");
    await f.client.waitUntilStopped(); expect(f.client.stopReason).toMatchObject({ kind: "rejected", detail: "Invalid runtime message" });
    const g = await fixture(); await g.client.stop(); expect(g.client.stopReason).toBeUndefined();
  });
  it("gives every reason a plain next step that names where to act", () => {
    for (const kind of ["refused", "revoked", "replaced", "rejected"] as const) {
      const text = describeRuntimeStop({ kind });
      expect(text).toMatch(/connect-agend.bat/); expect(text).toMatch(/Settings|Close the other/);
    }
  });
  it("keeps polling while the computer is still waiting for approval, then fails with a next step once the pairing expires", async () => {
    let claims = 0;
    const server = createServer((req, res) => {
      req.resume(); res.setHeader("Content-Type", "application/json");
      if (req.url?.endsWith("/pair")) { res.writeHead(201); res.end(JSON.stringify({ machineId: randomUUID(), claimSecret: "c".repeat(64), status: "pending", expiresAt: Date.now() + 400 })); }
      else { claims++; res.writeHead(202); res.end(JSON.stringify({ status: "pending" })); }
    });
    servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw Error("No fixture port");
    await expect(pairRuntime({ server: `http://127.0.0.1:${address.port}`, code: "interactive-code", name: "Fixture", store: new RuntimeClientStore(home()), pollMs: 20 })).rejects.toThrow(/expired before the computer was approved.*connect-agend.bat/);
    expect(claims).toBeGreaterThan(5);
  });
});

describe("a profile's retained jobs never reach a server that did not issue them", () => {
  it("closes with the cause in the reason when an ownerless ledger holds a job from another server, and says what to do", async () => {
    const f = await fixture(); await f.client.stop();
    const stale = home(), store = new RuntimeClientStore(stale);
    store.saveCredentials({ server: f.base, machineId: f.machineId, credential: f.credential, name: "Stale" });
    const job = { id: randomUUID(), cli: "codex" as const, cwd: "C:\w", sandbox: "read-only" as const, status: "completed" as const, startedAt: 1, finishedAt: 2, outcomeConfirmed: true, output: "" };
    store.accept({ ...job, status: "starting", finishedAt: undefined, outcomeConfirmed: undefined } as never, "a".repeat(64)); store.update(job);
    const report = vi.fn(), again = new RuntimeClient({ store, bridge: new FakeBridge(), reconnectMs: 25, pollMs: 10, report }); clients.push(again);
    await again.start(); await again.waitUntilStopped();
    expect(again.stopReason).toMatchObject({ kind: "rejected", detail: "Invalid runtime message: Runtime task does not belong to this machine" });
    expect(report).toHaveBeenCalledWith(expect.stringContaining("Runtime task does not belong to this machine"));
    expect(describeRuntimeStop(again.stopReason!)).toMatch(/different AgEnD server.*disconnect/);
  });
  it("stays connected when the ledger names another machine as its owner (the job is dropped, not replayed)", async () => {
    const f = await fixture(); await f.client.stop();
    const stale = home(), store = new RuntimeClientStore(stale);
    store.saveCredentials({ server: f.base, machineId: f.machineId, credential: f.credential, name: "Owned" });
    store.adoptMachine("11111111-2222-3333-4444-555555555555");
    store.accept({ id: randomUUID(), cli: "codex", cwd: "C:\w", sandbox: "read-only", status: "starting", startedAt: 1, output: "" }, "a".repeat(64));
    const job = store.list()[0]; store.update({ ...job.task, status: "completed", finishedAt: 2, outcomeConfirmed: true });
    const again = new RuntimeClient({ store, bridge: new FakeBridge(), reconnectMs: 25, pollMs: 10 }); clients.push(again);
    await again.start(); await vi.waitFor(() => expect(again.online()).toBe(true));
    await new Promise(done => setTimeout(done, 300));
    expect(again.online()).toBe(true); expect(again.stopReason).toBeUndefined(); expect(store.list()).toEqual([]);
  });
});
