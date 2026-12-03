import { Readable } from "node:stream";
import { handleRuntimeRequest, type RuntimeApiContext } from "../src/runtime-api.js";
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialProfileReport } from "../src/runtime-credential-profiles.js";
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";
import { RUNTIME_REINSTALL_CLOSE_REASON } from "../src/runtime-protocol.js";
import type { WindowsCliTask } from "../src/windows-cli.js";

const homes: string[] = [], hubs: RuntimeCoordinator[] = [], servers: Server[] = [], clients: WebSocket[] = [];
const taskInput = { requestId: "12345678-1234-4321-abcd-123456789012", cli: "codex", cwd: "C:\\test", prompt: "Read only", sandbox: "read-only" };
function home() { const value = mkdtempSync(join(tmpdir(), "agend-runtime-hub-")); homes.push(value); return value; }
function hub(options: ConstructorParameters<typeof RuntimeCoordinator>[1] = {}) { const value = new RuntimeCoordinator(home(), options); hubs.push(value); return value; }
function pair(h: RuntimeCoordinator, name = "Desk") { const p = h.createPairing(), pending = h.pair({ code: p.code, name, platform: "win32" }); h.approve(pending.machineId, h.machine(pending.machineId)?.pairingFingerprint); const claim = h.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret }); if (claim.status !== "approved") throw Error("Claim not approved"); return claim; }
async function listen(h: RuntimeCoordinator) {
  const server = createServer((req, res) => { if (!h.handlePublicRequest(req, res, new URL(req.url ?? "/", "http://localhost"))) { res.writeHead(404); res.end(); } });
  servers.push(server); server.on("upgrade", (req, socket, head) => { if (!h.handleUpgrade(req, socket, head)) socket.destroy(); });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw Error("No test port");
  return `http://127.0.0.1:${address.port}`;
}
async function connect(base: string, credential: string, bootId = "boot-1", runtimeInfo?: unknown) {
  const ws = new WebSocket(base.replace("http:", "ws:") + "/runtime/v1/connect", { headers: { Authorization: `Bearer ${credential}` } }); clients.push(ws);
  await once(ws, "open"); const welcome = once(ws, "message"); ws.send(JSON.stringify({ v: 1, type: "hello", bootId, ...(runtimeInfo === undefined ? {} : {runtimeInfo}), inventory: { home: "C:\\Users\\test", clis: [] } })); await welcome; return ws;
}
/** A hello the AgEnD refuses: resolves with the close code and reason, and with every frame it received before that (a welcome would be one). */
async function refused(base: string, credential: string, runtimeInfo: unknown, bootId = "boot-refused", messages: string[] = []) {
  const ws = new WebSocket(base.replace("http:", "ws:") + "/runtime/v1/connect", { headers: { Authorization: `Bearer ${credential}` } }); clients.push(ws);
  await once(ws, "open"); ws.on("message", data => messages.push(data.toString())); const closed = once(ws, "close");
  ws.send(JSON.stringify({ v: 1, type: "hello", bootId, runtimeInfo, inventory: { home: "C:\\Users\\test", clis: [] } }));
  const [code, reason] = await closed; return { code: code as number, reason: (reason as Buffer).toString() };
}
function responseTask(payload: unknown): WindowsCliTask { const task = (payload as { task: typeof taskInput }).task; return { id: task.requestId, cli: "codex", cwd: task.cwd, sandbox: "read-only", status: "running", output: "", startedAt: 1 }; }
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const ws of clients.splice(0)) ws.terminate();
  for (const h of hubs.splice(0)) h.close();
  for (const s of servers.splice(0)) await new Promise<void>(done => s.close(() => done()));
  for (const path of homes.splice(0)) { if (!resolve(path).startsWith(resolve(tmpdir()) + sep)) throw Error("Unsafe test cleanup"); rmSync(path, { recursive: true, force: true }); }
});

describe("runtime pairing durable identity", () => {
  it("requires approval, single-uses codes and claims, and stores only credential hashes", () => {
    const h = hub(), p = h.createPairing();
    const pending = h.pair({ code: p.code, name: "Desk", platform: "win32" });
    expect(h.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret })).toEqual({ status: "pending" });
    expect(() => h.pair({ code: p.code, name: "Second", platform: "win32" })).toThrow(/invalid|used/);
    expect(h.machine(pending.machineId)?.status).toBe("pending"); h.approve(pending.machineId, h.machine(pending.machineId)?.pairingFingerprint);
    const claimed = h.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret }); expect(claimed.status).toBe("approved");
    expect(() => h.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret })).toThrow();
    const raw = readFileSync(join(homes[0], "runtime-machines.json"), "utf8");
    expect(raw).not.toContain(p.code.replaceAll("-", "")); expect(raw).not.toContain(pending.claimSecret);
    if (claimed.status === "approved") expect(raw).not.toContain(claimed.credential);
    expect(JSON.stringify(h.listMachines())).not.toMatch(/Hash|Secret|credential/);
  });
  it("expires pairing and pending approval without granting credentials", () => {
    let now = 100; const h = hub({ now: () => now }), p = h.createPairing(); now += 10 * 60_000;
    expect(() => h.pair({ code: p.code, name: "Desk", platform: "win32" })).toThrow();
    const next = h.createPairing(), pending = h.pair({ code: next.code, name: "Desk", platform: "win32" }); now += 10 * 60_000;
    expect(() => h.approve(pending.machineId, h.machine(pending.machineId)?.pairingFingerprint)).toThrow(); expect(() => h.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret })).toThrow();
  });
  it("fails closed on malformed persisted identity rather than overwriting it", () => {
    const path = home(), file = join(path, "runtime-machines.json"), raw = JSON.stringify({ version: 1, machines: [{ machine: { id: "forged", name: "Wrong", platform: "win32", status: "online", generation: 0 } }], pairings: [], commands: [] });
    writeFileSync(file, raw); expect(() => new RuntimeCoordinator(path)).toThrow(/Malformed/); expect(readFileSync(file, "utf8")).toBe(raw);
  });
  it("retains version reports across restart, computes compatibility, and clears stale metadata for a legacy reconnect",async()=>{
    const first=hub(),identity=pair(first),base=await listen(first);
    const info={version:"2.3.5-alpha",buildId:"a".repeat(64),protocolVersions:[1],capabilities:["exec","mcp"],credential:"NEVER_STORE_EXTRA_METADATA"};
    await connect(base,identity.credential,"reported-boot",info);
    expect(first.machine(identity.machineId)).toMatchObject({status:"online",runtimeCompatibility:"compatible",runtimeInfo:{version:info.version,buildId:info.buildId,protocolVersions:[1],capabilities:["exec","mcp"]}});
    expect(JSON.stringify(first.listMachines())).not.toContain(info.credential);
    first.close();const next=new RuntimeCoordinator(homes[0]);hubs.push(next);expect(next.machine(identity.machineId)?.runtimeInfo?.buildId).toBe(info.buildId);
    const nextBase=await listen(next);await connect(nextBase,identity.credential,"legacy-boot");
    expect(next.machine(identity.machineId)).toMatchObject({status:"online",runtimeCompatibility:"legacy"});expect(next.machine(identity.machineId)?.runtimeInfo).toBeUndefined();
    clients[clients.length-1].terminate();await vi.waitFor(()=>expect(next.machine(identity.machineId)?.status).toBe("offline"));
    // An incompatible report is no longer just a label: it is refused (see the version-skew tests below).
    const refusal=await refused(nextBase,identity.credential,{...info,protocolVersions:[2]});
    expect(refusal.code).toBe(1008);expect(next.machine(identity.machineId)).toMatchObject({status:"offline",runtimeCompatibility:"incompatible"});
  });
  describe("version skew fails clearly",()=>{
    const info={version:"2.3.5-alpha",buildId:"a".repeat(64),protocolVersions:[1],capabilities:["exec","mcp","panes"]};
    it.each([["no protocol this AgEnD speaks",{...info,protocolVersions:[2]}],["only newer protocols",{...info,protocolVersions:[2,3]}],["no exec capability",{...info,capabilities:["mcp","panes"]}],["no capabilities at all",{...info,capabilities:[]}]])("refuses a Runtime with %s: no welcome, 1008, a reason that says to run the install command again, and it is never sent work",async(_why,report)=>{
      const h=hub(),identity=pair(h),base=await listen(h),messages:string[]=[];
      const refusal=await refused(base,identity.credential,report,"skew-boot",messages);
      expect(refusal.code).toBe(1008);expect(refusal.reason).toMatch(/re-run the install command/i);expect(Buffer.byteLength(refusal.reason)).toBeLessThanOrEqual(123);
      expect(refusal.reason).toBe(RUNTIME_REINSTALL_CLOSE_REASON);expect(messages).toEqual([]);   // never welcomed
      expect(h.machine(identity.machineId)).toMatchObject({status:"offline",runtimeCompatibility:"incompatible",runtimeInfo:{version:"2.3.5-alpha"}});
      await expect(h.call(identity.machineId,"probe",{force:true})).rejects.toThrow();
      // its report is kept for the dashboard, and the pairing is not touched: nothing was revoked or forgotten
      expect(h.listMachines().find(machine=>machine.id===identity.machineId)).toMatchObject({runtimeCompatibility:"incompatible"});
    });
    it("lets the same pairing connect once a compatible Runtime is installed, and keeps saying what was wrong until then",async()=>{
      const h=hub(),identity=pair(h),base=await listen(h);
      await refused(base,identity.credential,{...info,protocolVersions:[2]});expect(h.machine(identity.machineId)?.runtimeCompatibility).toBe("incompatible");
      await connect(base,identity.credential,"reinstalled",info);
      expect(h.machine(identity.machineId)).toMatchObject({status:"online",runtimeCompatibility:"compatible",runtimeInfo:{protocolVersions:[1]}});
      h.close();const restarted=new RuntimeCoordinator(homes[0]);hubs.push(restarted);expect(restarted.machine(identity.machineId)?.runtimeCompatibility).toBe("compatible");
    });
    it("keeps an incompatible report across a restart, still offline, so Settings can say which Runtime needs reinstalling",async()=>{
      const h=hub(),identity=pair(h),base=await listen(h);await refused(base,identity.credential,{...info,protocolVersions:[2]});
      h.close();const restarted=new RuntimeCoordinator(homes[0]);hubs.push(restarted);
      expect(restarted.machine(identity.machineId)).toMatchObject({status:"offline",runtimeCompatibility:"incompatible",runtimeInfo:{version:"2.3.5-alpha",protocolVersions:[2]}});
    });
    it("still lets an older Runtime that reports nothing (legacy) and a Runtime that reports more than is needed connect",async()=>{
      const h=hub(),identity=pair(h),base=await listen(h);
      await connect(base,identity.credential,"legacy-boot");expect(h.machine(identity.machineId)).toMatchObject({status:"online",runtimeCompatibility:"legacy"});
      clients[clients.length-1].terminate();await vi.waitFor(()=>expect(h.machine(identity.machineId)?.status).toBe("offline"));
      await connect(base,identity.credential,"newer-boot",{...info,protocolVersions:[1,2,3],capabilities:["exec","mcp","panes","future-thing"]});
      expect(h.machine(identity.machineId)).toMatchObject({status:"online",runtimeCompatibility:"compatible"});
    });
  });
  it("stores a Runtime's credential profile report as names and signed-in yes/no only, and refuses anything else",async()=>{
    const h=hub(),identity=pair(h),base=await listen(h);
    const open=async(report:unknown)=>{
      const ws=new WebSocket(base.replace("http:","ws:")+"/runtime/v1/connect",{headers:{Authorization:`Bearer ${identity.credential}`}});clients.push(ws);await once(ws,"open");
      const closed=once(ws,"close"),welcome=once(ws,"message");ws.send(JSON.stringify({v:1,type:"hello",bootId:"profiles-boot",inventory:{home:"C:\\Users\\test",clis:[],credentialProfiles:report}}));
      return {ws,closed,welcome};
    };
    const good=await open({profiles:[{name:"work",loggedIn:true},{name:"home",loggedIn:null}],default:"work"});await good.welcome;
    expect(h.machine(identity.machineId)?.inventory?.credentialProfiles).toEqual({profiles:[{name:"work",loggedIn:true},{name:"home",loggedIn:null}],default:"work"});
    good.ws.terminate();await vi.waitFor(()=>expect(h.machine(identity.machineId)?.status).toBe("offline"));
    for(const bad of [{profiles:[{name:"work",loggedIn:true,path:"C:\\Users\\u\\.claude"}]},{profiles:[{name:"C:\\x",loggedIn:true}]},{profiles:[{name:"work",loggedIn:true,email:"a@b.c"}]},{profiles:[],default:"ghost"},{profiles:"x"}]){
      const refused=await open(bad);const[code]=await refused.closed;expect(code,JSON.stringify(bad)).toBe(1008);
    }
    expect(JSON.stringify(h.listMachines())).not.toMatch(/\.claude|a@b\.c/);
  });
  it("rejects malformed version metadata before making the connection ready",async()=>{
    const h=hub(),identity=pair(h),base=await listen(h);
    const ws=new WebSocket(base.replace("http:","ws:")+"/runtime/v1/connect",{headers:{Authorization:`Bearer ${identity.credential}`}});clients.push(ws);await once(ws,"open");const closed=once(ws,"close");
    ws.send(JSON.stringify({v:1,type:"hello",bootId:"invalid",runtimeInfo:{version:"2.3.5\nInjected",protocolVersions:[1],capabilities:[]}}));expect((await closed)[0]).toBe(1008);
    expect(h.machine(identity.machineId)?.runtimeInfo).toBeUndefined();expect(h.machine(identity.machineId)?.status).toBe("offline");
    await connect(base,identity.credential,"legacy");expect(h.machine(identity.machineId)?.status).toBe("online");
  });
  it("rejects revoked credentials and browser WebSocket origins", async () => {
    const h = hub(), identity = pair(h), base = await listen(h);
    // ws emits the original ClientRequest first, IncomingMessage second.
    const ws = new WebSocket(base.replace("http:", "ws:") + "/runtime/v1/connect", { headers: { Authorization: `Bearer ${identity.credential}`, Origin: "http://localhost" } }); clients.push(ws); ws.on("error", () => {});
    const denied = await once(ws, "unexpected-response"); expect(denied[1].statusCode).toBe(401); ws.terminate();
    h.revoke(identity.machineId);
    const revoked = new WebSocket(base.replace("http:", "ws:") + "/runtime/v1/connect", { headers: { Authorization: `Bearer ${identity.credential}` } }); clients.push(revoked); revoked.on("error", () => {});
    expect((await once(revoked, "unexpected-response"))[1].statusCode).toBe(401); revoked.terminate();
  });
});

describe("runtime execution delivery and reconciliation", () => {
  it("journals before wire, deduplicates runs and rejects changed payloads", async () => {
    const h = hub(), identity = pair(h), base = await listen(h), ws = await connect(base, identity.credential);
    let launches = 0;
    ws.on("message", raw => { const m = JSON.parse(raw.toString()); if (m.type !== "request") return; launches++;
      const store = JSON.parse(readFileSync(join(homes[0], "runtime-machines.json"), "utf8")); expect(store.commands.some((c: { id: string }) => c.id === m.id)).toBe(true);
      ws.send(JSON.stringify({ v: 1, type: "response", id: m.id, ok: true, result: responseTask(m.payload) }));
    });
    const first = await h.call(identity.machineId, "run", { task: taskInput }); expect((first as WindowsCliTask).status).toBe("running");
    expect(await h.call(identity.machineId, "run", { task: taskInput })).toEqual(first); expect(launches).toBe(1);
    await expect(h.call(identity.machineId, "run", { task: { ...taskInput, prompt: "Changed" } })).rejects.toThrow(/different/);
    expect(h.hasActiveTask(identity.machineId)).toBe(true);
  });
  it("accepts monotonically sequenced snapshots and fences cross-machine task events", async () => {
    const h = hub(), one = pair(h), two = pair(h, "Laptop"), base = await listen(h), ws = await connect(base, one.credential), attacker = await connect(base, two.credential);
    ws.on("message", raw => { const m = JSON.parse(raw.toString()); if (m.type === "request") ws.send(JSON.stringify({ v: 1, type: "response", id: m.id, ok: true, result: responseTask(m.payload) })); });
    await h.call(one.machineId, "run", { task: taskInput });
    const finished = { ...responseTask({ task: taskInput }), status: "completed", output: "Done", finishedAt: 10, outcomeConfirmed: true };
    ws.send(JSON.stringify({ v: 1, type: "task", seq: 2, task: finished })); await vi.waitFor(() => expect(h.task(taskInput.requestId)?.output).toBe("Done"));
    ws.send(JSON.stringify({ v: 1, type: "task", seq: 1, task: responseTask({ task: taskInput }) })); await new Promise(done => setTimeout(done, 20)); expect(h.task(taskInput.requestId)?.status).toBe("completed");
    const closed = once(attacker, "close"); attacker.send(JSON.stringify({ v: 1, type: "task", seq: 3, task: { ...finished, output: "Forged" } })); expect((await closed)[0]).toBe(1008);
    expect(h.task(taskInput.requestId)?.output).toBe("Done"); expect(h.hasActiveTask(one.machineId)).toBe(false);
  });
  it("holds unacknowledged work after disconnect and never automatically redispatches on reconnect", async () => {
    const h = hub(), identity = pair(h), base = await listen(h), ws = await connect(base, identity.credential);
    ws.on("message", raw => { if (JSON.parse(raw.toString()).type === "request") ws.terminate(); });
    await expect(h.call(identity.machineId, "run", { task: taskInput })).rejects.toThrow(/disconnected/);
    expect(h.hasActiveTask(identity.machineId)).toBe(true);
    const next = await connect(base, identity.credential, "boot-2"); let commands = 0; next.on("message", raw => { if (JSON.parse(raw.toString()).type === "request") commands++; });
    await expect(h.call(identity.machineId, "run", { task: taskInput })).rejects.toThrow(/already recorded/); expect(commands).toBe(0);
    const completed = { ...responseTask({ task: taskInput }), status: "completed", finishedAt: 2, outcomeConfirmed: true };
    next.send(JSON.stringify({ v: 1, type: "task", seq: 1, task: completed })); await vi.waitFor(() => expect(h.hasActiveTask(identity.machineId)).toBe(false));
  });
  it("holds a timed out execution instead of retrying it or accepting another run", async () => {
    const h = hub({ requestTimeoutMs: 20 }), identity = pair(h), base = await listen(h), ws = await connect(base, identity.credential); let received = 0;
    ws.on("message", raw => { if (JSON.parse(raw.toString()).type === "request") received++; });
    await expect(h.call(identity.machineId, "run", { task: taskInput })).rejects.toThrow(/timed out/); expect(h.hasActiveTask(identity.machineId)).toBe(true);
    await expect(h.call(identity.machineId, "run", { task: { ...taskInput, requestId: "12345678-1234-4321-abcd-123456789013" } })).rejects.toThrow(/unconfirmed/); expect(received).toBe(1);
  });
  it("binds unknown-job recovery to its original machine and sends a no-execution tombstone request", async () => {
    const h = hub({ requestTimeoutMs: 20 }), one = pair(h), two = pair(h, "Laptop"), base = await listen(h), ws = await connect(base, one.credential); await connect(base, two.credential);
    let runs = 0;
    ws.on("message", raw => { const m = JSON.parse(raw.toString()); if (m.type !== "request") return;
      if (m.operation === "run") { runs++; return; }
      if (m.operation === "recover") {
        expect(m.payload.original).toEqual({ task: taskInput });
        const task = { ...responseTask(m.payload.original), status: "failed", finishedAt: 2, outcomeConfirmed: true, error: "Manually confirmed stopped; no execution replay" };
        ws.send(JSON.stringify({ v: 1, type: "task", seq: 1, task })); ws.send(JSON.stringify({ v: 1, type: "response", id: m.id, ok: true, result: task }));
      }
    });
    await expect(h.call(one.machineId, "run", { task: taskInput })).rejects.toThrow(/timed out/);
    await expect(h.call(two.machineId, "recover", { runId: taskInput.requestId, confirmedStopped: true })).rejects.toThrow(/belong/);
    await expect(h.call(one.machineId, "recover", { runId: taskInput.requestId, confirmedStopped: true, original: { task: { ...taskInput, prompt: "Injected" } } })).rejects.toThrow(/confirmation/);
    expect(await h.call(one.machineId, "recover", { runId: taskInput.requestId, confirmedStopped: true })).toMatchObject({ status: "failed", outcomeConfirmed: true }); expect(runs).toBe(1); expect(h.hasActiveTask(one.machineId)).toBe(false);
  });
  it("rejects binary frames before interpreting their JSON", async () => {
    const h = hub(), identity = pair(h), ws = await connect(await listen(h), identity.credential), closed = once(ws, "close");
    ws.send(Buffer.from(JSON.stringify({ v: 1, type: "inventory", inventory: { home: "C:\\test", clis: [] } }))); expect((await closed)[0]).toBe(1008);
  });
  it("rejects stale connection responses after a newer authenticated connection takes over", async () => {
    const h = hub(), identity = pair(h), base = await listen(h), first = await connect(base, identity.credential);
    let requestSeen!: () => void; const seen = new Promise<void>(done => requestSeen = done);
    first.on("message", raw => { if (JSON.parse(raw.toString()).type === "request") requestSeen(); });
    const call = h.call(identity.machineId, "run", { task: taskInput }); const rejected = expect(call).rejects.toThrow(/replaced/); await seen;
    await connect(base, identity.credential, "new-boot"); await rejected; expect(h.machine(identity.machineId)?.generation).toBe(2); expect(h.task(taskInput.requestId)).toBeNull();
  });
  it("forwards MCP only for a run scoped to that machine and revokes it on completion", async () => {
    const handleMcp = vi.fn().mockResolvedValue({ tools: [] }), h = hub({ handleMcp }), identity = pair(h), base = await listen(h), ws = await connect(base, identity.credential);
    ws.on("message", raw => { const m = JSON.parse(raw.toString()); if (m.type === "request") ws.send(JSON.stringify({ v: 1, type: "response", id: m.id, ok: true, result: responseTask(m.payload) })); });
    await h.call(identity.machineId, "run", { task: taskInput, mcp: { tools: ["task"] } });
    const result = once(ws, "message"); ws.send(JSON.stringify({ v: 1, type: "tool.call", id: "tool-1", runId: taskInput.requestId, body: { op: "native-mcp", method: "tools/list", params: {} } })); expect(JSON.parse((await result)[0].toString()).ok).toBe(true); expect(handleMcp).toHaveBeenCalledOnce();
    const outside = once(ws, "message"); ws.send(JSON.stringify({ v: 1, type: "tool.call", id: "tool-outside", runId: taskInput.requestId, body: { op: "native-mcp", method: "tools/call", callId: "outside", params: { name: "delegate_task", arguments: {} } } })); expect(JSON.parse((await outside)[0].toString()).ok).toBe(false); expect(handleMcp).toHaveBeenCalledOnce();
    ws.send(JSON.stringify({ v: 1, type: "task", seq: 1, task: { ...responseTask({ task: taskInput }), status: "completed", finishedAt: 2, outcomeConfirmed: true } })); await vi.waitFor(() => expect(h.task(taskInput.requestId)?.status).toBe("completed"));
    const denied = once(ws, "message"); ws.send(JSON.stringify({ v: 1, type: "tool.call", id: "tool-2", runId: taskInput.requestId, body: {} })); expect(JSON.parse((await denied)[0].toString()).ok).toBe(false); expect(handleMcp).toHaveBeenCalledOnce();
  });
});

describe("alpha.2 polish: a runner that connects with no CLI inventory is asked for its own report", () => {
  async function bare(base: string, credential: string, inventory?: unknown) {
    const ws = new WebSocket(base.replace("http:", "ws:") + "/runtime/v1/connect", { headers: { Authorization: `Bearer ${credential}` } }); clients.push(ws);
    const frames: any[] = []; ws.on("message", (b) => frames.push(JSON.parse(b.toString())));
    await once(ws, "open");
    ws.send(JSON.stringify({ v: 1, type: "hello", bootId: "boot-1", ...(inventory ? { inventory } : {}) }));
    await vi.waitFor(() => expect(frames.some(f => f.type === "welcome")).toBe(true));
    return { ws, frames };
  }
  it("just paired (no inventory in its hello): one probe request after the welcome; its answer is the machine's inventory", async () => {
    const h = hub(), base = await listen(h), claim = pair(h);
    const { ws, frames } = await bare(base, claim.credential);
    await vi.waitFor(() => expect(frames.filter(f => f.type === "request" && f.operation === "probe")).toHaveLength(1));
    const probe = frames.find(f => f.type === "request" && f.operation === "probe");
    expect(probe.payload).toEqual({ force: true });                                // detection, never the runner's cached answer
    expect(h.machine(claim.machineId)?.inventory).toBeUndefined();
    ws.send(JSON.stringify({ v: 1, type: "response", id: probe.id, ok: true, result: { home: "C:\\Users\\pc", clis: [] } }));
    await vi.waitFor(() => expect(h.machine(claim.machineId)?.inventory?.home).toBe("C:\\Users\\pc"));
  });
  it("a probe interrupted (the runner gone before it answered) settles as failed — compacted like any settled command, never left uncertain", async () => {
    const h = hub(), base = await listen(h), claim = pair(h), dir = homes.at(-1)!;
    const { ws, frames } = await bare(base, claim.credential);
    await vi.waitFor(() => expect(frames.some(f => f.type === "request" && f.operation === "probe")).toBe(true));
    ws.terminate();
    await vi.waitFor(() => {
      const cmds = JSON.parse(readFileSync(join(dir, "runtime-machines.json"), "utf8")).commands.filter((c: any) => c.operation === "probe");
      expect(cmds.map((c: any) => c.state)).toEqual(["failed"]);
    });
  });
  it("#3004 rig: a just-paired runner's hello carries a PLACEHOLDER ({clis: [], home: \"\", probedAt: null}) — no report either: probed", async () => {
    const h = hub(), base = await listen(h), claim = pair(h);
    const { frames } = await bare(base, claim.credential, { clis: [], home: "", probedAt: null });
    await vi.waitFor(() => expect(frames.filter(f => f.type === "request" && f.operation === "probe")).toHaveLength(1));
  });
  it("a report with CLIs but no probedAt (an older runner's) is a report: no probe", async () => {
    const h = hub(), base = await listen(h), claim = pair(h);
    const row = { id: "codex", version: "0.166.0", path: "C:\\codex.exe", runnable: true, authenticated: true, supports: { resume: true }, readOnlySupport: true, permissionNote: "", models: [] };
    const { frames } = await bare(base, claim.credential, { clis: [row], home: "C:\\Users\\pc", probedAt: null });
    await new Promise(r => setTimeout(r, 150));
    expect(frames.filter(f => f.type === "request")).toEqual([]);
  });
  it("a runner that brings a real report (probed): no probe (nothing runs that its report already says)", async () => {
    const h = hub(), base = await listen(h), claim = pair(h);
    const { frames } = await bare(base, claim.credential, { home: "C:\\Users\\test", clis: [], probedAt: 1_793_000_000_000 });
    await new Promise(r => setTimeout(r, 150));
    expect(frames.filter(f => f.type === "request")).toEqual([]);
    expect(h.machine(claim.machineId)?.inventory?.home).toBe("C:\\Users\\test");
  });
});

// Real coordinator and private loopback sockets, with inert peers instead of provider CLIs.
describe("selected-computer diagnostic task API", () => {
  const token="d".repeat(48);
  const callApi=(h:RuntimeCoordinator,path:string,method="GET",body:unknown={},context?:RuntimeApiContext)=>{
    vi.stubEnv("AGEND_REMOTE_RUNTIME","1");
    const req=Readable.from([JSON.stringify(body)]) as unknown as IncomingMessage;
    req.method=method;req.headers={host:"localhost","x-agend-token":token};
    Object.defineProperty(req,"socket",{value:{remoteAddress:"127.0.0.1"}});
    const result={status:0,body:""};
    const res={writeHead(code:number){result.status=code;},end(value:unknown){result.body=String(value);}} as unknown as ServerResponse;
    handleRuntimeRequest(req,res,new URL(path,"http://localhost"),context || {webToken:token,runtimeCoordinator:()=>h});return result;
  };
  it("routes execution, history and cancellation only to the selected approved computer",async()=>{
    const h=hub(),one=pair(h),two=pair(h,"Laptop"),base=await listen(h),ws=await connect(base,one.credential),other=await connect(base,two.credential);
    const received:any[]=[],foreign:any[]=[];
    other.on("message",raw=>foreign.push(JSON.parse(raw.toString())));
    ws.on("message",raw=>{const m=JSON.parse(raw.toString());if(m.type!=="request")return;received.push(m);
      ws.send(JSON.stringify({v:1,type:"response",id:m.id,ok:true,result:m.operation==="run"?responseTask(m.payload):{...responseTask({task:taskInput}),status:"cancelled",finishedAt:2,outcomeConfirmed:true}}));});
    const root=`/ui/runtimes/machines/${one.machineId}/tasks`,foreignRoot=`/ui/runtimes/machines/${two.machineId}/tasks`;
    const result=callApi(h,root,"POST",taskInput);await vi.waitFor(()=>expect(result.status).toBe(202));
    expect(received.map(m=>m.operation)).toEqual(["run"]);expect(received[0].payload.task).toEqual(taskInput);
    expect(JSON.parse(callApi(h,root).body).tasks).toHaveLength(1);expect(JSON.parse(callApi(h,foreignRoot).body).tasks).toEqual([]);
    const wrong=callApi(h,`${foreignRoot}/${taskInput.requestId}/cancel`,"POST");await vi.waitFor(()=>expect(wrong.status).toBe(400));
    expect(foreign).toEqual([]);
    const cancel=callApi(h,`${root}/${taskInput.requestId}/cancel`,"POST");await vi.waitFor(()=>expect(cancel.status).toBe(202));expect(received.map(m=>m.operation)).toEqual(["run","cancel"]);
    expect(JSON.stringify(callApi(h,root))).not.toContain(taskInput.prompt);
  });
  it("preserves a lost acknowledgement as an owned uncertain task and rejects changed replay",async()=>{
    const h=hub({requestTimeoutMs:20}),identity=pair(h),base=await listen(h),ws=await connect(base,identity.credential),root=`/ui/runtimes/machines/${identity.machineId}/tasks`;
    let count=0;ws.on("message",raw=>{if(JSON.parse(raw.toString()).type==="request")count++;});
    const sent=callApi(h,root,"POST",taskInput);await vi.waitFor(()=>expect(sent.status).toBe(202));
    expect(JSON.parse(sent.body).task).toMatchObject({id:taskInput.requestId,status:"failed",outcomeConfirmed:false});
    expect(JSON.parse(callApi(h,root).body).tasks[0]).toMatchObject({id:taskInput.requestId,outcomeConfirmed:false});
    const changed=callApi(h,root,"POST",{...taskInput,prompt:"Different"});await vi.waitFor(()=>expect(changed.status).toBe(400));expect(count).toBe(1);
  });
  it("rechecks authorization before dispatch and after a held remote reply",async()=>{
    const h=hub(),identity=pair(h),base=await listen(h),ws=await connect(base,identity.credential),root=`/ui/runtimes/machines/${identity.machineId}/tasks`;
    const ctx={webToken:token as string|null,runtimeCoordinator:()=>h};let count=0;
    let release=()=>{};
    ws.on("message",raw=>{const m=JSON.parse(raw.toString());if(m.type!=="request")return;count++;release=()=>ws.send(JSON.stringify({v:1,type:"response",id:m.id,ok:true,result:responseTask(m.payload)}));});
    const denied=callApi(h,root,"POST",taskInput,ctx);ctx.webToken=null;await vi.waitFor(()=>expect(denied.status).toBe(403));expect(count).toBe(0);
    ctx.webToken=token;const held=callApi(h,root,"POST",taskInput,ctx);await vi.waitFor(()=>expect(count).toBe(1));ctx.webToken=null;release();await vi.waitFor(()=>expect(held.status).toBe(403));expect(held.body).not.toContain(taskInput.cwd);
  });
});

describe("M-2731 optional model refresh capability",()=>{
  it("does not send a new operation to an older peer; an upgraded peer receives only a closed models request",async()=>{
    const h=hub(),identity=pair(h),base=await listen(h),ws=await connect(base,identity.credential,"old",{protocolVersions:[1],capabilities:["exec","remote-signin"]});
    const frames:any[]=[];ws.on("message",v=>{const frame=JSON.parse(v.toString());frames.push(frame);if(frame.type==="account.request")ws.send(JSON.stringify({v:1,type:"account.response",id:frame.id,ok:true,result:{models:[{id:"old-peer-must-not-be-asked"}]}}));});
    await expect(h.callAccount(identity.machineId,"models.refresh",{cli:"claude-code",profile:"work",actor:"admin:fixture"})).rejects.toThrow(/does not offer/);
    expect(frames.filter(f=>f.type==="account.request")).toHaveLength(0);
    ws.terminate();await vi.waitFor(()=>expect(h.machine(identity.machineId)?.status).toBe("offline"));
    const current=await connect(base,identity.credential,"new",{protocolVersions:[1],capabilities:["exec","remote-signin","model-catalog-refresh"]});
    current.on("message",raw=>{const frame=JSON.parse(raw.toString());if(frame.type==="account.request"){frames.push(frame);current.send(JSON.stringify({v:1,type:"account.response",id:frame.id,ok:true,result:{models:[{id:"new"}],source:"account-api",cli:"claude-code",profile:"work"}}));}});
    expect(await h.callAccount(identity.machineId,"models.refresh",{cli:"claude-code",profile:"work",actor:"admin:fixture"})).toMatchObject({models:[{id:"new"}]});
    expect(frames.filter(f=>f.type==="account.request")).toHaveLength(1);
    const disk=readFileSync(join(homes.at(-1)!,"runtime-machines.json"),"utf8");expect(disk).not.toContain('"operation":"models.refresh"');expect(disk).not.toContain('"profile":"work"');
  });
});

it("S-230 refuses a pending owned command, then observes socket and server retirement before replacement",async()=>{
 const h=hub(),identity=pair(h),base=await listen(h),ws=new WebSocket(base.replace("http:","ws:")+"/runtime/v1/connect",{headers:{Authorization:`Bearer ${identity.credential}`}});clients.push(ws);await once(ws,"open");let request:any;
 ws.on("message",raw=>{const frame=JSON.parse(raw.toString());if(frame.type==="request"){if(frame.operation==="workspace")request=frame;else ws.send(JSON.stringify({v:1,type:"response",id:frame.id,ok:false,error:"Fixture probe refused"}));}});
 const welcome=once(ws,"message");ws.send(JSON.stringify({v:1,type:"hello",bootId:"fixture-boot",inventory:{home:"C:\\Fixture",clis:[]}}));await welcome;
 const pending=h.call(identity.machineId,"workspace",{agentId:taskInput.requestId}),refused=expect(pending).rejects.toThrow("Fixture operation refused");
 await vi.waitFor(()=>expect(request?.operation).toBe("workspace"));await expect(h.retireForRequestContext()).rejects.toThrow("remain in flight");
 expect(ws.readyState).toBe(WebSocket.OPEN);ws.send(JSON.stringify({v:1,type:"response",id:request.id,ok:false,error:"Fixture operation refused"}));await refused;
 await vi.waitFor(()=>expect(h.requestContextPhysicallyIdle()).toBe(true));const closed=once(ws,"close");await h.retireForRequestContext();await closed;
 expect(ws.readyState).toBe(WebSocket.CLOSED);await expect(h.call(identity.machineId,"probe",{})).rejects.toThrow();
});

it("retains the Runtime inventory when a CLI already has 65 credential folders", async () => {
  const h = hub(), pairing = pair(h), ws = await connect(await listen(h), pairing.credential);
  const root = home();
  mkdirSync(join(root, "antigravity", "other"), { recursive: true });
  for (let i = 0; i < 65; i++) {
    const name = `p${i}`;
    mkdirSync(join(root, "claude-code", name), { recursive: true });
    if (i < 63) continue;
    const credentialProfiles = credentialProfileReport(root, name);
    ws.send(JSON.stringify({ v: 1, type: "inventory", inventory: { home: "C:\test", clis: [], credentialProfiles } }));
    await vi.waitFor(() => {
      const accepted = h.machine(pairing.machineId)?.inventory?.credentialProfiles;
      expect(accepted?.default).toBe(name);
      expect(accepted?.profiles).toHaveLength(64);
      expect(accepted?.byCli?.antigravity).toEqual([{ name: "other", loggedIn: null }]);
    });
  }
});
