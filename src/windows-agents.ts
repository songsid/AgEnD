import { isAgentBrowserSentence, type AgentBrowserSentence } from "./agent-browser-link.js";
import {validateNativeExecContextReference,nativeExecContextInputKey,nativeExecContextReferenceDigest,type NativeExecContextReference} from "./native-exec-context.js";
import {nativeExecInputRequestDigest,validateNativeExecInputClaim,validateNativeExecInputProof,type NativeExecInputClaim,type NativeExecInputProof} from "./native-exec-input.js";
import type { NativePaneRecovery } from "./native-pane-recovery.js";
/** Named Windows CLI conversations; independent of Linux/tmux instances. Local administrator only. */
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { atomicWriteFileSync } from "./atomic-write.js";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { maxAgentsPerMachine } from "./runtime-switches.js";
import { getAgendHome } from "./paths.js";
import { validWindowsAgentId, validWindowsDirectory, type NativeTaskInput } from "./windows-cli-worker.js";
import { validNativeSessionId } from "./windows-cli-providers.js";
import { validateRuntimePaneSnapshot, type RuntimePaneSnapshot } from "./runtime-pane-protocol.js";
import { windowsBridgeFor, type WindowsCliExecutor, type WindowsCliTask, type WindowsRunOptions } from "./windows-cli.js";
import { isNativeProviderId, nativeProvider, validateNativeModel, type NativeMcpConnection, type NativeProviderId } from "./windows-cli-providers.js";

export interface WindowsTurn { id: string; prompt: string; output: string; status: string; startedAt: number; finishedAt?: number; error?: string }
export interface WindowsAgent {
  id: string; name: string; cwd: string; description: string; instructions: string;
  cli: NativeProviderId; model?: string;
  sandbox: "read-only" | "workspace-write"; createdAt: number; threadId?: string;
  activeId?: string; turns: WindowsTurn[];
  /** Also occupies activeId so an older exec-only coordinator fails closed after rollback. */
  paneLaunchId?: string;
  paneRecovery?: NativePaneRecovery;
  paneRecoveryAt?: number;
  paused?: boolean;
  /** Once linked, removal from fleet.yaml must not import this provider state again. */
  fleet_instance?: string;
  machineId?: string;
}
/**
 * M-2297: the per-PC agent limit is reached. The message keeps its original first sentence (callers match on it) and
 * names the limit and what holds the slots; `limit` and `holders` carry the same for a localised view.
 */
export class MachineSlotLimitError extends Error {
  constructor(readonly limit: number, readonly holders: Array<{ name: string; unknown: boolean }>) {
    super(`This Windows computer has reached its concurrent agent limit (${limit}): ${holders.map(h => h.unknown ? `${h.name} (outcome unknown — check and unlock it)` : h.name).join(", ")}`);
    this.name = "MachineSlotLimitError";
  }
}
export interface WindowsAgentPatch { name?: string; cwd?: string; description?: string; instructions?: string; sandbox?: WindowsAgent["sandbox"]; cli?: NativeProviderId; model?: string }
export interface WindowsAgentSendOptions extends Pick<WindowsRunOptions,"execInput"|"onInputWritten"> { onSettled?: (task: WindowsCliTask) => void; mcp?: NativeMcpConnection; browser?: import("./agent-browser-link.js").NativeBrowserRequest; /** S-467: which browser sentence `context` holds; saved with the request so that the same message sent again gets the same one. */ browserSentence?: AgentBrowserSentence; context?: string; credentialProfile?: string; requestContextInputKey?:string;requestContextReference?:Readonly<NativeExecContextReference> }
interface AgentData { version: 1; agents: WindowsAgent[]; requests: Record<string, { agentId: string; digest: string; browserSentence?: AgentBrowserSentence; execInput?:Readonly<NativeExecInputClaim>;execOptionsSha256?:string;requestContextInputKey?:string;requestContextReference?:Readonly<NativeExecContextReference>;requestContextReferenceSha256?:string;execCompletion?:{confirmed:true;proof:Readonly<NativeExecInputProof>;resultSha256:string} }> }
/** The preview and actual bridge invocation share one formatter; no second instruction/context composition. */
export function windowsAgentExecutionTask(agent:Pick<WindowsAgent,"cli"|"cwd"|"sandbox"|"model"|"instructions">,requestId:string,prompt:string):NativeTaskInput {
 return {requestId,cli:agent.cli,...(agent.model?{model:agent.model}:{}),cwd:agent.cwd,sandbox:agent.sandbox,
  prompt:agent.instructions?`Agent instructions:\n${agent.instructions}\n\nUser task:\n${prompt}`:prompt};
}
const execOptionsDigest=(options:WindowsAgentSendOptions)=>createHash("sha256").update(JSON.stringify([options.context??null,options.credentialProfile??null])).digest("hex");
const idPattern = /^[a-f0-9-]{36}$/i;
const shortText = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit && !value.includes("\0");
/** What a turn says while its agent is blocked: the outcome of its Windows run is not known. */
export const WINDOWS_OUTCOME_UNKNOWN = "Windows execution outcome is unknown. Check that its Windows processes stopped before unlocking this agent.";
export class WindowsAgents {
  /** Existing ownership journal only. No cached executor is adopted and no physical port can be invoked. */
  static requestContextOwnersOnDisk(home:string):Array<{agentId:string;instance?:string;requestId:string;kind:"pane"|"exec"}>{
    const unavailable=():never=>{throw Error("Read-only native ownership inspection cannot execute");};
    const view=new WindowsAgents(home,{probe:unavailable,prepareWorkspace:unavailable,start:unavailable,get:unavailable,list:unavailable,hasActiveTask:unavailable,cancel:unavailable,releaseUnknown:unavailable,close:unavailable});
    for(const agent of view.data.agents){
      if(!agent||!idPattern.test(agent.id)||[agent.activeId,agent.paneLaunchId].some(id=>id!==undefined&&(typeof id!=="string"||!idPattern.test(id)))||agent.paneLaunchId!==undefined&&agent.activeId!==agent.paneLaunchId)throw Error("Native ownership journal is invalid");
      if(agent.activeId&&!agent.paneLaunchId&&(!Object.hasOwn(view.data.requests,agent.activeId)||view.data.requests[agent.activeId]?.agentId!==agent.id||!agent.turns.some(turn=>turn.id===agent.activeId)))throw Error("Native ownership journal is incomplete");
    }
    return view.data.agents.filter(agent=>agent.activeId||agent.paneLaunchId).map(agent=>({agentId:agent.id,...(agent.fleet_instance?{instance:agent.fleet_instance}:{}),requestId:agent.activeId??agent.paneLaunchId!,kind:agent.paneLaunchId?"pane":"exec"}));
  }
  private drainSerial=0;
  get requestContextDrainRevision():string{return String(this.drainSerial);}
  requestContextPaneLaunches(){return this.data.agents.filter(agent=>agent.paneLaunchId).map(agent=>({agentId:agent.id,launchId:agent.paneLaunchId!,instance:agent.fleet_instance,machineId:agent.machineId??"local"}));}
  requestContextActiveExecutions(){return this.data.agents.filter(agent=>agent.activeId&&!agent.paneLaunchId).map(agent=>({agentId:agent.id,requestId:agent.activeId!}));}
  private data: AgentData = { version: 1, agents: [], requests: {} };
  private file: string;
  private listeners = new Set<() => void>();
  private launching = new Set<string>();
  constructor(home: string, private bridge: WindowsCliExecutor) {
    this.file = join(home, "windows-agents.json");
    if (existsSync(this.file)) {
      if (statSync(this.file).size > 20 * 1024 * 1024) throw new Error("Windows agent store is too large");
      const value = JSON.parse(readFileSync(this.file, "utf8"));
      if (value.version !== 1 || !Array.isArray(value.agents) || !value.requests || typeof value.requests !== "object") throw new Error("Invalid Windows agent store");
      this.data = value;
      for(const [id,request]of Object.entries(this.data.requests))if(request.execInput!==undefined){
        if(validateNativeExecInputClaim(request.execInput).requestId!==id||typeof request.execOptionsSha256!=="string"||!/^[a-f0-9]{64}$/.test(request.execOptionsSha256)||request.requestContextInputKey!==undefined&&!/^[a-f0-9]{64}$/.test(request.requestContextInputKey))throw Error("Invalid native exec input identity");
      }
      for(const request of Object.values(this.data.requests))if(request.requestContextReference!==undefined){
        const ref=validateNativeExecContextReference(request.requestContextReference);
        if(!request.execInput||nativeExecContextInputKey(ref)!==request.requestContextInputKey||nativeExecContextReferenceDigest(ref)!==request.requestContextReferenceSha256)throw Error("Native context reference differs");
      }
      // Version 1 profiles created before provider selection were all Codex conversations.
      for (const agent of this.data.agents) { agent.cli ??= "codex"; if (!isNativeProviderId(agent.cli)) throw new Error("Invalid Windows agent CLI"); }
      for(const [requestId,row]of Object.entries(this.data.requests))if(row.execCompletion)this.requestExecCompletion(row.agentId,requestId);
    }
  }
  private completionDigest(requestId:string,turn:WindowsTurn,proof:Readonly<NativeExecInputProof>):string {
    return createHash("sha256").update(JSON.stringify([requestId,turn.output,turn.status,turn.startedAt,turn.finishedAt??null,turn.error??null,proof])).digest("hex");
  }
  /** Called only inside the existing atomic request/turn journal write. No finishedAt-only upgrade. */
  private retainExecCompletion(requestId:string,turn:WindowsTurn,task:WindowsCliTask):void {
    const row=this.data.requests[requestId];if(!row?.execInput||task.outcomeConfirmed!==true||!task.execInputProof||!task.finishedAt||!["completed","failed","cancelled"].includes(task.status))return;
    if(task.id!==requestId)throw Error("Native completion belongs to another run");
    const proof=validateNativeExecInputProof(task.execInputProof,row.execInput),resultSha256=this.completionDigest(requestId,turn,proof);
    if(row.execCompletion&&row.execCompletion.resultSha256!==resultSha256)throw Error("Native completion changed after confirmation");
    row.execCompletion={confirmed:true,proof,resultSha256};
  }
  private change<T>(fn: () => T): T {
    const before = JSON.stringify(this.data);
    try {
      const result = fn();
      const body = JSON.stringify(this.data);
      if (Buffer.byteLength(body) > 20 * 1024 * 1024) throw new Error("Windows agent history limit reached");
      mkdirSync(dirname(this.file), { recursive: true });
      atomicWriteFileSync(this.file, body, { mode: 0o600 });
      this.drainSerial++;
      for (const listener of [...this.listeners]) { try { listener(); } catch { /* Observers cannot roll back committed data. */ } }
      return result;
    } catch (e) { this.data = JSON.parse(before); throw e; }
  }
  private find(id: string): WindowsAgent {
    const agent = this.data.agents.find(a => a.id === id);
    if (!agent) throw new Error("Windows agent not found");
    return agent;
  }
  useExecutor(executor: WindowsCliExecutor): void { this.bridge = executor; }
  /** Read only this conversation's immutable claim; a retry never mints or adopts another scope. */
  requestExecInput(id:string,requestId:string,expectedInputKey?:string):Readonly<NativeExecInputClaim>|null {
    this.find(id);const row=Object.hasOwn(this.data.requests,requestId)?this.data.requests[requestId]:null;
    if(!row||row.agentId!==id||!row.execInput)return null;
    if(expectedInputKey!==undefined&&row.requestContextInputKey!==expectedInputKey)throw Error("Native run belongs to another admitted input");
    return validateNativeExecInputClaim(row.execInput);
  }
  /**
   * S-467: the browser sentence a message got when it was first sent. `undefined`: no such message is saved. `null`:
   * it is saved and got none, which is also what a message saved before this existed means.
   */
  requestBrowserSentence(id:string,requestId:string):AgentBrowserSentence|null|undefined {
    this.find(id);const row=Object.hasOwn(this.data.requests,requestId)?this.data.requests[requestId]:null;
    if(!row||row.agentId!==id)return undefined;
    return isAgentBrowserSentence(row.browserSentence)?row.browserSentence:null;
  }
  requestExecContext(id:string,requestId:string):Readonly<NativeExecContextReference>|null {
    this.find(id);const row=Object.hasOwn(this.data.requests,requestId)?this.data.requests[requestId]:null;
    if(!row||row.agentId!==id||!row.requestContextReference)return null;
    const ref=validateNativeExecContextReference(row.requestContextReference);
    if(!row.execInput||nativeExecContextInputKey(ref)!==row.requestContextInputKey||nativeExecContextReferenceDigest(ref)!==row.requestContextReferenceSha256)throw Error("Native context reference differs");
    return ref;
  }
  /** Restore only a positively proven, confirmed journal result. Visible terminal history alone grants nothing. */
  requestExecCompletion(id:string,requestId:string):WindowsCliTask|null {
    const agent=this.find(id),row=this.data.requests[requestId],turn=agent.turns.find(value=>value.id===requestId),saved=row?.execCompletion;
    if(!row||row.agentId!==id||!saved||!turn)return null;
    if(!row.execInput||saved.confirmed!==true||Object.keys(saved).sort().join(",")!=="confirmed,proof,resultSha256"||!turn.finishedAt||!["completed","failed","cancelled"].includes(turn.status))throw Error("Native completion is invalid");
    const proof=validateNativeExecInputProof(saved.proof,row.execInput);
    if(this.completionDigest(requestId,turn,proof)!==saved.resultSha256)throw Error("Native completion differs");
    return {id:requestId,cli:agent.cli,cwd:agent.cwd,sandbox:agent.sandbox,status:turn.status as WindowsCliTask["status"],startedAt:turn.startedAt,finishedAt:turn.finishedAt,output:turn.output,...(turn.error?{error:turn.error}:{}),outcomeConfirmed:true,execInputProof:proof};
  }
  get(id: string): WindowsAgent & { blocked: boolean } {
    // A paired runtime can finish while the coordinator is restarting. Reconcile its durable result before
    // interpreting a saved active turn as an orphan; provider session IDs still belong to the same machine.
    const saved = this.find(id), recovered = saved.activeId ? this.bridge.get(saved.activeId) : null;
    if (saved.activeId && !saved.paneLaunchId && recovered?.finishedAt && recovered.outcomeConfirmed === true) {
      this.change(() => {
        const turn = saved.turns.find(row => row.id === saved.activeId);
        if (turn) {Object.assign(turn,{output:recovered.output,status:recovered.status,finishedAt:recovered.finishedAt,error:recovered.error});this.retainExecCompletion(saved.activeId!,turn,recovered);}
        if (recovered.threadId) saved.threadId = recovered.threadId;
        delete saved.activeId;
      });
    }
    const agent = structuredClone(this.find(id));
    const task = agent.activeId ? this.bridge.get(agent.activeId) : null;
    const blocked = !!agent.activeId && ((!task && !this.launching.has(agent.activeId)) || task?.outcomeConfirmed === false || !!task?.finishedAt);
    const turn = agent.turns.find(t => t.id === agent.activeId);
    if (turn && task) Object.assign(turn, { status: task.status, output: task.output, error: task.error });
    // The warning comes first: what the person must do before anything else. The turn's own saved failure stays
    // beside it (the start guard's reason, say; S-599), so that whoever reads the turn while the agent is blocked,
    // a history brought in after a restart included, still sees why the message was stopped.
    if (turn && blocked) { const saved = typeof turn.error === "string" && turn.error !== WINDOWS_OUTCOME_UNKNOWN && !turn.error.startsWith(`${WINDOWS_OUTCOME_UNKNOWN} `) ? turn.error : ""; turn.status = "interrupted"; turn.error = saved ? `${WINDOWS_OUTCOME_UNKNOWN} ${saved}` : WINDOWS_OUTCOME_UNKNOWN; }
    return { ...agent, blocked };
  }
  list(): Array<Omit<WindowsAgent, "turns" | "instructions"> & { blocked: boolean }> {
    return this.data.agents.map(a => { const { turns: _turns, instructions: _instructions, ...row } = this.get(a.id); return row; });
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  /** Synchronous profile reservation is shared by exec and pane starts. Unknown owners still occupy a slot. */
  private admitMachineSlot(agent: WindowsAgent): void {
    const machine = agent.machineId?.toLowerCase();
    const holders = this.data.agents.filter(other => other.id !== agent.id && other.machineId?.toLowerCase() === machine && !!other.activeId);
    const limit = maxAgentsPerMachine();
    if (holders.length >= limit) {
      // M-2297: say which agents hold the slots, by the name a person gave them (the instance name is windows-<uuid>).
      // "Unknown outcome" is the exec turn's lost-task state (`blocked`); a pane holder has no exec task, so that flag
      // says nothing about it and it is never marked from it (#3003 acceptance: every healthy pane showed as unknown).
      throw new MachineSlotLimitError(limit, holders.map(other => ({ name: other.name || other.fleet_instance || other.id,
        unknown: !other.paneLaunchId && this.get(other.id).blocked })));
    }
  }
  /** Metadata reservation before a pane can spawn. Exec and persistent adapters can never own one profile together. */
  reservePane(id: string, launchId: string): WindowsAgent {
    const agent = this.find(id);
    if (!validWindowsAgentId(launchId) || agent.paused || agent.activeId && agent.activeId !== launchId
      || agent.paneLaunchId && agent.paneLaunchId !== launchId || agent.activeId === launchId && agent.paneLaunchId !== launchId) throw Error("Windows profile has another active or unconfirmed owner");
    if (!agent.activeId) this.admitMachineSlot(agent);
    if (agent.paneLaunchId !== launchId || agent.activeId !== launchId) this.change(() => { agent.activeId = launchId; agent.paneLaunchId = launchId; });
    return structuredClone(agent);
  }
  setPaneRecovery(id: string, recovery: NativePaneRecovery | undefined): void {
    const agent = this.find(id);
    if (JSON.stringify(agent.paneRecovery) === JSON.stringify(recovery)) return;
    this.change(() => { if (recovery) {agent.paneRecovery = structuredClone(recovery);agent.paneRecoveryAt=Date.now();} else {delete agent.paneRecovery;delete agent.paneRecoveryAt;} });
  }
  pinPaneSession(id: string, launchId: string, sessionId: string): void {
    const agent = this.find(id);
    if (agent.activeId !== launchId || agent.paneLaunchId !== launchId || !validNativeSessionId(agent.cli, sessionId)
      || agent.threadId && agent.threadId !== sessionId) throw Error("Windows pane conversation differs from its reserved profile");
    if (agent.threadId !== sessionId) this.change(() => { agent.threadId = sessionId; });
  }
  /** Only a durable fresh-session intent plus an exact positive exit can replace a pane pin. No provider data is removed. */
  replacePaneSession(id: string, raw: RuntimePaneSnapshot, nextSessionId: string): void {
    const previous = validateRuntimePaneSnapshot(raw), agent = this.find(id);
    if (agent.cli !== "claude-code" || agent.activeId || agent.paneLaunchId || previous.state !== "exited"
      || previous.agentId !== id || previous.instance !== agent.fleet_instance || !previous.sessionId
      || !validNativeSessionId("claude-code", nextSessionId) || previous.sessionId === nextSessionId
      || agent.threadId !== previous.sessionId && agent.threadId !== nextSessionId) throw Error("Fresh pane conversation scope differs");
    if (agent.threadId !== nextSessionId) this.change(() => { agent.threadId = nextSessionId; delete agent.paneRecovery;delete agent.paneRecoveryAt; });
  }
  /** The durable Codex fresh intent is committed first; only its exact observed launch may replace the old pin. */
  pinFreshCodexSession(id: string, rawPrevious: RuntimePaneSnapshot, rawObserved: RuntimePaneSnapshot): void {
    const previous=validateRuntimePaneSnapshot(rawPrevious),observed=validateRuntimePaneSnapshot(rawObserved),agent=this.find(id);
    if(agent.cli!=="codex"||previous.state!=="exited"||previous.noLaunch
      ||previous.agentId!==id||previous.instance!==agent.fleet_instance||observed.agentId!==id||observed.instance!==previous.instance
      ||!["running","exited"].includes(observed.state)||observed.noLaunch||!observed.sessionId||!validNativeSessionId("codex",observed.sessionId)
      ||observed.launchId===previous.launchId||observed.sessionId===previous.sessionId
      ||agent.activeId!==observed.launchId||agent.paneLaunchId!==observed.launchId
      ||agent.threadId!==previous.sessionId&&agent.threadId!==observed.sessionId)throw Error("Fresh Codex conversation scope differs");
    if(agent.threadId!==observed.sessionId)this.change(()=>{agent.threadId=observed.sessionId;delete agent.paneRecovery;delete agent.paneRecoveryAt;});
  }
  /** A fresh Codex launch can exit before reporting any UUID. Release only that positive exit; retain the old pin. */
  releaseUnpinnedCodexPane(id: string, rawPrevious: RuntimePaneSnapshot, rawExit: RuntimePaneSnapshot): void {
    const previous=validateRuntimePaneSnapshot(rawPrevious),exit=validateRuntimePaneSnapshot(rawExit),agent=this.find(id);
    if(agent.cli!=="codex"||previous.state!=="exited"||previous.noLaunch||!previous.sessionId||agent.threadId!==previous.sessionId
      ||previous.agentId!==id||previous.instance!==agent.fleet_instance||exit.agentId!==id||exit.instance!==previous.instance
      ||exit.state!=="exited"||exit.noLaunch||exit.sessionId!==undefined||exit.launchId===previous.launchId
      ||agent.activeId!==exit.launchId||agent.paneLaunchId!==exit.launchId)throw Error("Unpinned Codex exit scope differs");
    this.change(()=>{delete agent.activeId;delete agent.paneLaunchId;});
  }
  /** Only an exact positive owned-exit snapshot releases the old exec-compatible reservation. */
  releasePane(id: string, raw: RuntimePaneSnapshot): void {
    const snapshot = validateRuntimePaneSnapshot(raw), agent = this.find(id);
    if (snapshot.agentId !== id || snapshot.state !== "exited" || agent.activeId !== snapshot.launchId || agent.paneLaunchId !== snapshot.launchId
      || agent.fleet_instance && agent.fleet_instance !== snapshot.instance || agent.threadId && snapshot.sessionId !== undefined && snapshot.sessionId !== agent.threadId) throw Error("Windows pane exit identity is unconfirmed");
    this.change(() => { delete agent.activeId; delete agent.paneLaunchId; });
  }
  bindInstance(id: string, name: string): void {
    if (!name || name.length > 128 || /[\\/\x00-\x1f\x7f]/.test(name) || name.includes("..")) throw new Error("Invalid Fleet instance name");
    const agent=this.find(id);
    if(agent.fleet_instance===name)return;
    this.change(()=>{agent.fleet_instance=name;});
  }
  /** A confirmed General binding is born already linked, so legacy import can never turn it into a worker. */
  ensureGeneralBinding(input: { id: string; instance: string; machineId: string; cli: "claude-code" | "codex";
    cwd: string; name: string; model: string; instructions: string; description: string }, authorized: () => boolean): WindowsAgent {
    if (!validWindowsAgentId(input.id) || !validWindowsAgentId(input.machineId) || !validWindowsDirectory(input.cwd)
      || !input.instance || input.instance.length > 128 || /[\\/\x00-\x1f\x7f]/.test(input.instance) || input.instance.includes("..")
      || !shortText(input.name, 64) || !input.name || !shortText(input.instructions, 8000) || !shortText(input.description, 512)
      || input.cli !== "claude-code" && input.cli !== "codex") throw Error("Invalid General Windows binding");
    const model = validateNativeModel(input.model);
    const found = this.data.agents.find(row => row.id === input.id);
    if (found) {
      if (found.fleet_instance !== input.instance || found.machineId !== input.machineId || found.cli !== input.cli || found.cwd !== input.cwd) throw Error("Retained General Windows profile differs");
      return this.update(found.id, { name: input.name, model: model ?? "", instructions: input.instructions, description: input.description }, authorized);
    }
    if (!authorized()) throw Error("General binding authority expired");
    if (this.data.agents.length >= 16) throw Error("This preview supports at most 16 Windows agents");
    const agent: WindowsAgent = { id: input.id, name: input.name, cwd: input.cwd, machineId: input.machineId, cli: input.cli,
      ...(model ? { model } : {}), sandbox: "workspace-write", instructions: input.instructions, description: input.description,
      createdAt: Date.now(), turns: [], fleet_instance: input.instance };
    return this.change(() => { if (!authorized()) throw Error("General binding authority expired"); this.data.agents.push(agent); return structuredClone(agent); });
  }
  /** Validate without changing the retained launch or profile (used before an explicit cold-settings stop). */
  previewUpdate(id: string, patch: WindowsAgentPatch): WindowsAgent {
    const current = this.find(id);
    if (!patch || typeof patch !== "object" || Array.isArray(patch) || Object.keys(patch).some(key => !["name","cwd","description","instructions","sandbox","cli","model"].includes(key))) throw new Error("Unknown Windows agent field");
    const next = structuredClone(current);
    if (Object.hasOwn(patch,"name")) {
      if (!shortText(patch.name,64) || !patch.name.trim() || /[\x00-\x1f\x7f]/.test(patch.name)) throw new Error("Enter a Windows agent name (1–64 characters)");
      next.name = patch.name.trim();
      if (this.data.agents.some(agent => agent.id !== id && agent.name.toLowerCase() === next.name.toLowerCase())) throw new Error("A Windows agent already uses that name");
    }
    if (Object.hasOwn(patch,"cwd")) { if (!validWindowsDirectory(patch.cwd)) throw new Error("Enter an absolute Windows working directory"); next.cwd = patch.cwd; }
    if (Object.hasOwn(patch,"cli")) { if (!isNativeProviderId(patch.cli)) throw new Error("Choose a supported Windows CLI"); next.cli = patch.cli; }
    if (current.threadId && (next.cli !== current.cli || next.cwd !== current.cwd)) throw new Error("Start a new conversation before changing this agent's CLI or working directory");
    if (Object.hasOwn(patch,"description")) { if (!shortText(patch.description,512)) throw new Error("Agent description is too long"); next.description = patch.description; }
    if (Object.hasOwn(patch,"instructions")) { if (!shortText(patch.instructions,8000)) throw new Error("Agent instructions are too long"); next.instructions = patch.instructions; }
    if (Object.hasOwn(patch,"model")) { const model = validateNativeModel(patch.model); if (model) next.model = model; else delete next.model; }
    if (Object.hasOwn(patch,"sandbox")) { if (patch.sandbox !== "read-only" && patch.sandbox !== "workspace-write") throw new Error("Choose a file access mode"); next.sandbox = patch.sandbox; }
    const provider = nativeProvider(next.cli);
    if (!provider.supports.execution || !provider.supports.resume) throw new Error(provider.reason || "This CLI cannot create Windows conversations yet");
    if (next.sandbox === "read-only" && !provider.readOnlySupport) throw new Error(`${provider.name} does not support read-only execution`);
    return next;
  }
  update(id: string, patch: WindowsAgentPatch, authorized: () => boolean = () => true): WindowsAgent {
    const current = this.find(id), next = this.previewUpdate(id,patch);
    // Only identity metadata is hot. A retained/unknown pane still fences every effective launch setting.
    const cold = (["cwd","cli","instructions","sandbox","model"] as const).some(key=>(next[key]??"")!==(current[key]??""));
    if (current.activeId && (!current.paneLaunchId || cold)) throw new Error("Wait for the Windows agent to finish before changing its settings");
    if (!authorized()) throw new Error("Authorization expired before changing the Windows agent");
    if (JSON.stringify(next) === JSON.stringify(current)) return structuredClone(current);
    this.change(() => { this.data.agents[this.data.agents.findIndex(agent => agent.id === id)] = next; });
    return structuredClone(next);
  }
  remove(id: string, authorized: () => boolean = () => true): WindowsAgent {
    const agent = this.find(id);
    if (agent.activeId) throw new Error("Cancel and finish the Windows agent before removing it");
    if (!authorized()) throw new Error("Authorization expired before removing the Windows agent");
    const snapshot = structuredClone(agent);
    this.change(() => { this.data.agents = this.data.agents.filter(row => row.id !== id); });
    // Workspaces, provider sessions and request tombstones survive removal.
    return snapshot;
  }
  restore(snapshot: WindowsAgent): void {
    if (this.data.agents.some(row => row.id === snapshot.id || row.name.toLowerCase() === snapshot.name.toLowerCase())) throw new Error("Cannot restore a Windows agent over an existing agent");
    this.change(() => { this.data.agents.push(structuredClone(snapshot)); });
  }
  setPaused(id: string, paused: boolean): WindowsAgent {
    const agent = this.find(id);
    if (typeof paused !== "boolean") throw new Error("Paused must be a boolean");
    if (agent.paused === paused || !agent.paused && !paused) return structuredClone(agent);
    this.change(() => { agent.paused = paused; });
    return structuredClone(agent);
  }
  cancel(id: string): WindowsCliTask | null {
    const agent = this.find(id);
    if (agent.paneLaunchId) throw new Error("Persistent panes are cancelled through the Fleet daemon, never the exec worker");
    return agent.activeId ? this.bridge.cancel(agent.activeId) : null;
  }
  async create(input: unknown, authorized: () => boolean = () => true, binding?:{instance:string}): Promise<WindowsAgent> {
    if(binding&&!/^[\p{L}\p{N}_-]{1,160}$/u.test(binding.instance))throw Error("Invalid Fleet instance binding");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Agent must be an object");
    const v = input as Record<string, unknown>;
    if (Object.keys(v).some(k => !["name", "cwd", "description", "instructions", "sandbox", "cli", "model", "machineId"].includes(k))) throw new Error("Unknown Windows agent field");
    if (v.machineId !== undefined && (typeof v.machineId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v.machineId))) throw new Error("Choose a paired runtime machine");
    const cli = v.cli ?? "codex";
    if (!isNativeProviderId(cli)) throw new Error("Choose a supported Windows CLI");
    const provider = nativeProvider(cli), model = validateNativeModel(v.model);
    if (!provider.supports.execution || !provider.supports.resume) throw new Error(provider.reason || "This CLI cannot create Windows conversations yet");
    if (v.sandbox === "read-only" && !provider.readOnlySupport) throw new Error(`${provider.name} does not support read-only execution; choose native CLI permissions`);
    if (!shortText(v.name, 64) || !v.name.trim() || /[\x00-\x1f\x7f]/.test(v.name)) throw new Error("Enter a Windows agent name (1–64 characters)");
    const suppliedCwd = v.cwd === undefined ? "" : typeof v.cwd === "string" ? v.cwd.trim() : null;
    if (suppliedCwd === null || suppliedCwd && !validWindowsDirectory(suppliedCwd)) throw new Error("Enter an absolute Windows working directory or leave it empty");
    if (v.sandbox !== "read-only" && v.sandbox !== "workspace-write") throw new Error("Choose a file access mode");
    if (!shortText(v.description ?? "", 512) || !shortText(v.instructions ?? "", 8000)) throw new Error("Agent description or instructions are too long");
    const available=()=>{
      const owners=new Set(this.data.agents.map(a=>a.fleet_instance?`instance:${a.fleet_instance}`:`profile:${a.id}`));
      if(owners.size>=16&&(!binding||!owners.has(`instance:${binding.instance}`)))throw Error("This preview supports at most 16 Windows agents");
      if(this.data.agents.some(a=>a.name.toLowerCase()===(v.name as string).trim().toLowerCase()&&(!binding||a.fleet_instance!==binding.instance)))throw Error("A Windows agent already uses that name");
    };available();
    if (!authorized()) throw new Error("Authorization expired before creating the Windows agent");
    const id = randomUUID(), name = v.name.trim();
    const machineId = v.machineId as string | undefined;
    // Managed workspaces are created by the selected machine; supplied paths are checked again before execution.
    const cwd = suppliedCwd || await (machineId ? this.bridge.prepareWorkspace(id, authorized, machineId) : this.bridge.prepareWorkspace(id, authorized));
    if (!validWindowsDirectory(cwd)) throw new Error("Could not create a valid Windows workspace");
    const agent: WindowsAgent = { id, name, cli, ...(model ? { model } : {}), ...(machineId ? {machineId} : {}), ...(binding?{fleet_instance:binding.instance,paused:true}:{}), cwd, sandbox: v.sandbox, description: String(v.description ?? ""), instructions: String(v.instructions ?? ""), createdAt: Date.now(), turns: [] };
    this.change(() => {
      if (!authorized()) throw new Error("Authorization expired while creating the Windows agent");
      // Another creation may have completed while native Windows prepared this workspace.
      available();
      this.data.agents.push(agent);
    });
    return structuredClone(agent);
  }
  send(id: string, value: unknown, authorized: () => boolean, options: WindowsAgentSendOptions = {}): WindowsCliTask | WindowsTurn {
    const agent = this.find(id);
    const v = value as Record<string, unknown>;
    if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).some(k => !["requestId", "prompt"].includes(k))
      || typeof v.requestId !== "string" || !idPattern.test(v.requestId) || !shortText(v.prompt, 8000) || !v.prompt.trim()) throw new Error("Invalid Windows agent message");
    const requestId = v.requestId, prompt = v.prompt;
    const digest = createHash("sha256").update(prompt).digest("hex");
    const execInput=options.execInput===undefined?undefined:validateNativeExecInputClaim(options.execInput);
    if(options.requestContextInputKey!==undefined&&(!execInput||!/^[a-f0-9]{64}$/.test(options.requestContextInputKey)))throw Error("Native admitted input key is invalid");
    const contextReference=options.requestContextReference===undefined?undefined:validateNativeExecContextReference(options.requestContextReference);
    if(contextReference&&(!execInput||nativeExecContextInputKey(contextReference)!==options.requestContextInputKey))throw Error("Native context reference differs");
    if(execInput&&!options.onInputWritten||!execInput&&options.onInputWritten)throw Error("Native exec input claim is unavailable");
    const old = Object.hasOwn(this.data.requests, requestId) ? this.data.requests[requestId] : null;
    if (old) {
      if(JSON.stringify(old.execInput??null)!==JSON.stringify(execInput??null)||execInput&&(old.execOptionsSha256!==execOptionsDigest(options)||old.requestContextInputKey!==options.requestContextInputKey||JSON.stringify(old.requestContextReference??null)!==JSON.stringify(contextReference??null)))throw Error("requestId belongs to a different native input claim");
      if (old.agentId !== id || old.digest !== digest) throw new Error("requestId belongs to a different message");
      const turn = this.get(id).turns.find(t => t.id === requestId);
      if (!turn) throw new Error("This message was already sent; its visible history has expired");
      return turn;
    }
    const executionTask=windowsAgentExecutionTask(agent,requestId,prompt);
    if(execInput&&(execInput.requestId!==requestId||execInput.requestSha256!==nativeExecInputRequestDigest(executionTask,{...options,resumeSessionId:agent.threadId})))throw Error("Native exec input composition changed");
    if (agent.paneLaunchId) throw new Error("This Windows profile is reserved by its persistent pane");
    if (agent.activeId) throw new Error(this.get(id).blocked ? "Check Windows processes and unlock this agent before continuing" : "This Windows agent is still working");
    if (agent.paused) throw new Error("This Windows agent is paused; resume it before sending work");
    if (Object.keys(this.data.requests).length >= 4096) throw new Error("Windows agent preview message limit reached");
    this.admitMachineSlot(agent);
    this.launching.add(requestId);
    try { this.change(() => {
      agent.activeId = requestId;
      agent.turns.push({ id: requestId, prompt, output: "", status: "starting", startedAt: Date.now() });
      if (agent.turns.length > 10) agent.turns.shift();
      this.data.requests[requestId] = { agentId: id, digest,...(isAgentBrowserSentence(options.browserSentence)?{browserSentence:options.browserSentence}:{}),...(execInput?{execInput,execOptionsSha256:execOptionsDigest(options),...(options.requestContextInputKey?{requestContextInputKey:options.requestContextInputKey}:{}),...(contextReference?{requestContextReference:contextReference,requestContextReferenceSha256:nativeExecContextReferenceDigest(contextReference)}:{})}:{}) };
    }); } catch(error) { this.launching.delete(requestId); throw error; }
    let inputWritten=false;
    try {
      return this.bridge.start(executionTask, authorized, {
        resumeSessionId: agent.threadId,
        ...(agent.machineId ? {machineId:agent.machineId} : {}),
        ...(options.mcp ? {mcp:options.mcp} : {}),...(options.browser && !agent.machineId ? {browser:options.browser} : {}),...(options.context ? {context:options.context} : {}),
        ...(options.credentialProfile ? {credentialProfile:options.credentialProfile} : {}),
        ...(execInput?{execInput,onInputWritten:(value:import("./native-exec-input.js").NativeExecInputProof)=>{
          const proof=validateNativeExecInputProof(value,execInput),current=this.find(id),request=this.data.requests[requestId];
          if(current.activeId!==requestId||request?.agentId!==id||request.digest!==digest||JSON.stringify(request.execInput)!==JSON.stringify(execInput))throw Error("Native exec input owner changed");
          if(inputWritten)return;inputWritten=true;options.onInputWritten!(proof);
        }}:{}),
        onSettled: task => { try { this.change(() => {
          const current = this.find(id), turn = current.turns.find(t => t.id === requestId)!;
          Object.assign(turn, { output: task.output, status: task.status, finishedAt: task.finishedAt, error: task.error });
          if (task.threadId) current.threadId = task.threadId;
          if (task.status === "completed" && !current.threadId) {
            turn.status = "failed";
            turn.error = "CLI returned no conversation id. The next message will start a new conversation.";
          }
          this.retainExecCompletion(requestId,turn,task);
          if (task.outcomeConfirmed) delete current.activeId;
        }); } catch (error) { options.onSettled?.({ ...task,status:"failed",error:`Could not save Windows conversation: ${error instanceof Error ? error.message : error}` }); throw error; }
          const saved = this.find(id).turns.find(turn => turn.id === requestId);
          options.onSettled?.(saved?.status === "failed" ? { ...task,status:"failed",error:saved.error } : { ...task });
        },
      });
    } catch (e) {
      this.change(() => { const current = this.find(id); delete current.activeId; current.turns = current.turns.filter(t => t.id !== requestId); delete this.data.requests[requestId]; });
      throw e;
    } finally { this.launching.delete(requestId); }
  }
  recover(id: string, confirmedStopped: unknown): WindowsAgent & { blocked: boolean } {
    const agent = this.find(id);
    if (agent.paneLaunchId) throw new Error("A persistent pane needs its exact owned exit receipt before unlocking");
    if (confirmedStopped !== true || !agent.activeId || !this.get(id).blocked) throw new Error("Confirm the disconnected Windows process has stopped before unlocking");
    this.bridge.releaseUnknown(agent.activeId);
    this.change(() => {
      const turn = agent.turns.find(t => t.id === agent.activeId);
      if (turn) { turn.status = "interrupted"; turn.finishedAt = Date.now(); }
      delete agent.activeId;
    });
    return this.get(id);
  }
}
const stores = new WeakMap<object, WindowsAgents>();
export function windowsAgentsFor(owner: object & { dataDir?: string }, executor?: WindowsCliExecutor): WindowsAgents {
  let store = stores.get(owner);
  if (!store) { store = new WindowsAgents(owner.dataDir ?? getAgendHome(), executor ?? windowsBridgeFor(owner)); stores.set(owner, store); }
  else if (executor) store.useExecutor(executor);
  return store;
}
