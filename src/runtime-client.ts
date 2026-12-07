import {NATIVE_EXEC_INPUT_CAPABILITY,validateNativeExecInputClaim,nativeExecInputRequestDigest,type NativeExecInputClaim} from "./native-exec-input.js";
/** Standalone, outbound-only native runtime. Imports no Fleet, database, bot or Linux native dependency. */
import WebSocket from "ws";
import { readPaneSystemBootId, reusedRuntimeLockPid } from "./runtime-pane-boot.js";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { hostname } from "node:os";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { join, win32 } from "node:path";
import { readFileSync } from "node:fs";
import { WindowsCliBridge, nativeWindowsTransport, WINDOWS_CLI_INVENTORY_FILE, type WindowsCliProbe, type WindowsCliTask, type WindowsRunOptions } from "./windows-cli.js";
import { refreshNativeModels, deleteWindowsCredential, probeCredentialIsolation, probeDefaultLogin, probeCredentialProfileStatus, validateNativeTask, validWindowsDirectory, validWindowsAgentId, type CredentialProfileAnswer, type NativeTaskInput } from "./windows-cli-worker.js";
import { PERSONAL_AGENT_PROFILE, PERSONAL_AGENT_ANSWER_ONLY_PROFILE, isPersonalProfile, type PersonalProfile, assertPersonalTask } from "./runtime-personal-protocol.js";
import { validNativeSessionId, type NativeMcpConnection } from "./windows-cli-providers.js";
import { RUNTIME_CREDENTIAL_CAPABILITY, credentialLoginRequired, credentialProfileReport, isCredentialProfileCli, listCredentialProfileNames, rememberCredentialStatus, requireCredentialProfile, credentialCacheStamp,
  credentialProfileKey, assertCredentialProfileName, assertCredentialProfileCli, type CredentialProfileCli, type CredentialProfileReport } from "./runtime-credential-profiles.js";
import { RuntimeClientStore, runtimeJobDigest, validateRuntimeServer, type RuntimeCredentials, type RuntimeStoredJob } from "./runtime-client-store.js";
import { RUNTIME_ROTATE_PATH, RUNTIME_REINSTALL_CLOSE_PREFIX, PERSONAL_AGENT_RETIRED, PERSONAL_AGENT_RETIRED_MESSAGE, runtimeClaimFingerprint, RUNTIME_ENROLL_HELLO_PATH, RUNTIME_ENROLL_PATH, RUNTIME_ENROLL_TOKEN_PATTERN, RUNTIME_SERVER_FINGERPRINT_PATTERN, RUNTIME_ENROLL_REFUSALS,
  runtimeEnrollHelloMessage, verifyRuntimeServerProof, runtimeEnrollTokenId, newRuntimeEnrollEphemeral, runtimeEnrollChannel, sealRuntimeEnroll, openRuntimeEnroll, type RuntimeEnrollRefusal } from "./runtime-protocol.js";
import { readRuntimeInfo } from "./runtime-build-info.js";
import { ProcessNotConfirmedEnded, RemoteAccounts, type RemoteAccountsDeps, type RemoteInstaller } from "./runtime-remote-accounts.js";
import { isCreatedProfile } from "./runtime-profile-ownership.js";
import { killTree } from "./runtime-signin.js";
import { CLI_INSTALL_CAPABILITY, CLI_UPDATE_CAPABILITY, MODEL_REFRESH_CAPABILITY, REMOTE_SIGNIN_CAPABILITY } from "./runtime-remote-setup.js";
import { isRuntimeDefaultLoginCli, runtimeAccountsCapabilities, runtimeIds, runtimeSignInCapabilities } from "./cli-registry.js";
import { managedCliRoot, managedInstaller, nativeInstallSupported } from "./runtime-cli-install.js";
import { isRuntimeRemoteOperation } from "./runtime-protocol.js";
import { PANE_IN_PROCESS_DIRECTORY, paneLedgerFiles } from "./runtime-pane-store.js";
import { findCli, nativeCliEnvironment } from "./windows-cli-worker.js";
import { spawn as childSpawn } from "./child-process.js";
import { RuntimeUpdateActivity, type RuntimeUpdateFence } from "./runtime-update-activity.js";
import { parseRuntimeUpdateControl, RUNTIME_MANAGED_UPDATE_CAPABILITY, validRuntimeUpdateId, type RuntimeUpdateClientPhase, type RuntimeUpdateServerPhase } from "./runtime-update-protocol.js";
import { parseRuntimeUpdateStatus, RUNTIME_UPDATE_STATUS_CAPABILITY, type RuntimeUpdateStatus } from "./runtime-update-status.js";
import { REQUEST_CONTEXT_CALL_CAPABILITY, validateRequestContextCallStamp, type RequestContextCallStamp } from "./request-context-call-protocol.js";
import { validatePaneMcpBody, type PaneMcpBody } from "./runtime-pane-mcp-protocol.js";
import { RUNTIME_PANE_PROTOCOL, validateRuntimePaneRequest, validateRuntimePaneShutdown } from "./runtime-pane-protocol.js";
import type { PaneLinkOptions } from "./runtime-pane-link.js";
import type { RuntimePaneLink } from "./runtime-pane-link.js";
import type { RuntimePaneHost } from "./runtime-pane-host.js";
import type { RuntimePaneHostOptions } from "./runtime-pane-host.js";
export { RUNTIME_PANE_MODULES } from "./runtime-pane-assets.js";

/** The line the client reports each time AgEnD welcomes it; the background launcher waits for it to say "connected". */
export const RUNTIME_CONNECTED_REPORT = "Connected to AgEnD.";
export type RuntimeStopKind = "refused" | "revoked" | "replaced" | "rejected" | "incompatible" | "reinstall" | "retired";
export interface RuntimeStopReason { kind: RuntimeStopKind; /** The close reason AgEnD gave, when it gave one. */ detail?: string }
const REPAIR = "run .\\agend-runtime.cmd disconnect in this folder (add the same --profile if you used one), then double-click connect-agend.bat and enter a new pairing code, or paste a new one-time install command from AgEnD Settings -> Runtime -> Connect a computer (no pairing code needed).";
/** Plain-language cause and next step for a stop AgEnD caused. AgEnD answers an unknown and a revoked credential with the same bare 401, so "refused" covers both. */
export function describeRuntimeStop(reason: RuntimeStopReason): string {
  switch (reason.kind) {
    case "retired": return PERSONAL_AGENT_RETIRED_MESSAGE;
    case "refused": return `${reason.detail === "HTTP 403" ? "The connection was refused with HTTP 403. If AgEnD's address goes through a proxy, check the proxy's settings too. " : ""}AgEnD did not accept this computer's saved connection, so the Runtime stopped. Open AgEnD Settings -> Runtime: if this computer is missing or revoked, or AgEnD's data was reset, it must be paired again; ${REPAIR} If the pairing was made against a different AgEnD address than this folder's, use the download that matches it.`;
    case "reinstall": return "AgEnD refused this Runtime because its version is not compatible with this AgEnD (it was installed from a different AgEnD release). Your pairing is kept. Re-run the install command shown in AgEnD Settings -> Runtime -> Connect a computer (Windows PowerShell tab) on this computer; it installs the matching Runtime next to this one and never deletes the version that is running. Then start it again with agend-runtime run (add the same --profile if you used one). If you installed from the ZIP, download the ZIP from the same page and double-click connect-agend.bat.";
    case "revoked": return `This computer was revoked in AgEnD Settings -> Runtime, so the Runtime stopped. To connect it again, ${REPAIR}`;
    case "replaced": return "This computer connected to AgEnD again from somewhere else, so AgEnD closed this connection. A pairing allows one live connection. Close the other Runtime window (or the other computer that uses a copy of this profile), then double-click connect-agend.bat again. Each computer needs its own pairing code.";
    case "incompatible": return "This Runtime could not understand a message from AgEnD, so it stopped. This usually means the Runtime and AgEnD are different versions, or the address points at something that is not this AgEnD. Download the Windows Runtime again from AgEnD Settings -> Runtime, extract it, and double-click connect-agend.bat.";
    case "rejected": return `AgEnD rejected a message from this Runtime${reason.detail ? ` (${reason.detail})` : ""}. Usual causes: leftover data from pairing this profile with a different AgEnD server, or a Runtime/AgEnD version mismatch. If this profile was used with another AgEnD server, ${REPAIR} If pairing reports an unfinished job from another pairing, follow that message: check that no CLI it started is still running, delete jobs.json in the profile folder, then pair again. Otherwise download the Windows Runtime again from AgEnD Settings -> Runtime, extract it, and double-click connect-agend.bat.`;
  }
}

export interface RuntimeBridge {
  /** `authorized` (the requester's live check) is asked again before the Windows worker starts: authority revoked meanwhile starts nothing. */
  probe(options?: { force?: boolean }, authorized?: () => boolean): Promise<WindowsCliProbe>;
  prepareWorkspace(agentId: string): Promise<string>;
  start(value: unknown, authorized?: () => boolean, options?: WindowsRunOptions): WindowsCliTask;
  get(id: string): WindowsCliTask | null;
  cancel(id: string): WindowsCliTask;
  close(): void;
  releaseUnknown(id: string): void;
  /** Required positive physical proof for managed update. An old/injected bridge without it stays unavailable. */
  idleForUpdate?(): boolean;
  /** AGEND-113: a sign-in check of a CLI's own login was just answered (yes or no): the cached inventory row says it from now on (windows-cli.ts `noteAuthenticated`). Absent: nothing is kept. */
  noteAuthenticated?(id: string, authenticated: boolean): void;
}
interface Command { v: 1; type: "request"; id: string; operation: string; payload: Record<string, unknown> }
interface PendingTool { accept(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
export interface RuntimeClientOptions {
  /** Local installer-owned binding. Never accepted from a server frame. */
  personalAgent?: { folder: string };
  store: RuntimeClientStore;
  bridge?: RuntimeBridge;
  report?: (message: string) => void;
  reconnectMs?: number;
  disconnectGraceMs?: number;
  pollMs?: number;
  /** Bounded diagnostics only; old servers must positively negotiate before any report is sent. */
  updateStatus?: RuntimeUpdateStatus;
  /** Tests may use an isolated fake worker. Production always uses the Windows bridge. */
  socketFactory?: (url: string, credential: string) => WebSocket;
  /** Offline transport acceptance supplies its own process factory, never a public configuration field. */
  openPaneLink?: (options: PaneLinkOptions) => Promise<RuntimePaneLink>;
  requestContextProtocol?: 1;
  createPaneHost?: (options: RuntimePaneHostOptions) => RuntimePaneHost;
  /**
   * This Runtime's credential profile root (<runtime home>\credential-profiles). Absent: the Runtime does not offer profiles, says so in its
   * capabilities, and refuses any run or terminal that names one.
   */
  credentialProfilesRoot?: string;
  /** Test seam; production asks the CLI itself (`claude auth status` under that profile's folder). */
  credentialLogin?: (cli: CredentialProfileCli, directory: string) => Promise<boolean | null>;
  /** Test seam: how the isolation probe's status command is run (AGEND-124); production runs the CLI. */
  credentialIsolationRun?: Parameters<typeof probeCredentialProfileStatus>[3];
  /** Test seam for the same check with the account in it (masked e-mail, plan). Wins over `credentialLogin`. */
  credentialStatus?: (cli: CredentialProfileCli, directory: string, authorized?: () => boolean) => Promise<CredentialProfileAnswer>;
  /** How often to look for a sign-in made by `agend-runtime login` in another window (default 5 s). */
  credentialWatchMs?: number;
  /**
   * #3190 Part 3a. Production leaves this out (native Windows only). A test, or the install work (3b), supplies pieces of the remote account
   * operations: the CLI lookup, the logout run, the CLI installer (its presence is what makes this Runtime report `cli-install`), the sign-in
   * process factory, and the folder-link inspector. Supplying anything here lets a non-Windows test Runtime offer `remote-signin`.
   */
  /** The Runtime's installation root, where the shared install lock is taken for a CLI install. Default: the managed install root this code runs from, else the CLI folder. */
  installRoot?: string;
  remoteAccounts?: Partial<Pick<RemoteAccountsDeps, "find" | "defaultStatus" | "runLogout" | "isolated" | "deleteCredential" | "installer" | "signIn" | "ownership" | "environment" | "now" | "switchWatchMs" | "models">> & { systemBootId?: () => Promise<string | undefined> };
  /** Internal supervisor seam, never a server-supplied configuration option. */
  managedUpdate?: { trialId?: string; authenticated?(value: { bootId: string; generation: number; updateProtocol?: 1; runtimeInfo: ReturnType<typeof readRuntimeInfo> }): void };
  /** Isolated tests can supply a private pane service. Production uses attach-only discovery and physical exit proof. */
  drainPaneHostForUpdate?(current: () => boolean): Promise<void>;
}
const MAX_FRAME = 256 * 1024;
const MAX_TOOL = 64 * 1024;
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function message(error: unknown): string { return error instanceof Error ? error.message.slice(0, 1000) : "Runtime operation failed"; }
interface CheckedRun { execInput?:Readonly<NativeExecInputClaim>; task: NativeTaskInput; profile?: PersonalProfile; resumeSessionId?: string; context?: string; mcp?: { tools: string[] }; credentialProfile?: string }
function checkedRun(value: unknown): CheckedRun {
  if (!object(value) || Object.keys(value).some(key => !["task", "profile", "resumeSessionId", "context", "mcp", "credentialProfile", "execInput"].includes(key))) throw new Error("Invalid runtime run payload");
  const task = validateNativeTask(value.task);
  if (value.profile !== undefined) { if (!isPersonalProfile(value.profile)) throw Error("Unsupported personal profile"); assertPersonalTask(task, value); }
  // A name and nothing else: a path, a drive letter or a control byte is not a profile name and is refused here, not "cleaned".
  if (value.credentialProfile !== undefined) { assertCredentialProfileName(value.credentialProfile); assertCredentialProfileCli(task.cli); }
  if (value.resumeSessionId !== undefined && !validNativeSessionId(task.cli, value.resumeSessionId)) throw new Error("Invalid native conversation ID");
  if (value.context !== undefined && (typeof value.context !== "string" || value.context.length > 2000 || value.context.includes("\0"))) throw new Error("Invalid native context");
  if (value.mcp !== undefined && (!object(value.mcp) || Object.keys(value.mcp).some(key => key !== "tools")
    || !Array.isArray(value.mcp.tools) || !value.mcp.tools.length || value.mcp.tools.length > 64
    || value.mcp.tools.some(tool => typeof tool !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(tool)))) throw new Error("Invalid scoped MCP request");
  const execInput=value.execInput===undefined?undefined:validateNativeExecInputClaim(value.execInput);
  if(execInput&&(value.profile!==undefined||execInput.requestId!==task.requestId||execInput.requestSha256!==nativeExecInputRequestDigest(task,value)))throw Error("Native exec input composition changed");
  return { ...(execInput?{execInput}:{}),task, resumeSessionId: value.resumeSessionId as string | undefined, context: value.context as string | undefined,
    mcp: value.mcp as { tools: string[] } | undefined, ...(value.credentialProfile !== undefined ? { credentialProfile: value.credentialProfile as string } : {}), ...(value.profile ? { profile: value.profile as PersonalProfile } : {}) };
}
function jsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((accept, reject) => {
    let text = "", bytes = 0;
    req.setTimeout(10_000, () => { reject(new Error("MCP request timed out")); req.destroy(); });
    req.setEncoding("utf8");
    req.on("data", (part: string) => { bytes += Buffer.byteLength(part); if (bytes > MAX_TOOL) { reject(new Error("MCP request is too large")); req.destroy(); } else text += part; });
    req.on("error", reject);
    req.on("end", () => { try { accept(JSON.parse(text)); } catch { reject(new Error("Invalid MCP JSON")); } });
  });
}
/**
 * `claude auth logout` for a profile. Output is not read, kept or logged: only whether the command ended well. A program that never started (no pid) has
 * ended; for one that exists, ONLY its `close` is evidence that it ended (an `error` event can also mean it could not be killed). On the 30 s limit the
 * whole process tree is killed and `close` is waited for up to five more seconds; if it still has not come the result is a ProcessNotConfirmedEnded, whose
 * `ended` settles when the process really ends, so that whoever owns the profile keeps it busy until then.
 */
export function runLogoutProcess(executable: { command: string; args: string[] }, args: string[], env: NodeJS.ProcessEnv, limitMs = 30_000, waitMs = 5_000,
  spawnChild: typeof childSpawn = childSpawn, kill: (child: ChildProcess) => void = killTree): Promise<number | null> {
  return new Promise((done, fail) => {
    const child = spawnChild(executable.command, [...executable.args, ...args], { env, shell: false, stdio: "ignore", windowsHide: true });
    let ended = false, timer: ReturnType<typeof setTimeout> | undefined;
    const closed = new Promise<void>(accept => { child.on("close", () => accept()); });
    closed.then(() => { ended = true; });
    child.on("error", () => { if (child.pid === undefined) { clearTimeout(timer); ended = true; done(null); } });
    child.on("close", code => { clearTimeout(timer); done(code); });
    timer = setTimeout(() => {
      kill(child);
      const gave = setTimeout(() => { if (!ended) fail(new ProcessNotConfirmedEnded(closed)); }, waitMs); gave.unref?.();
    }, limitMs);
    timer.unref?.();
  });
}
export class RuntimeClient {
  readonly bootId = randomUUID();
  private readonly runtimeInfo: ReturnType<typeof readRuntimeInfo>;
  private readonly bridge: RuntimeBridge;
  private socket: WebSocket | null = null;
  private welcomed = false;
  private stopped = true;
  private closed = false;
  private unlock: (() => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private credentialWatch: ReturnType<typeof setInterval> | null = null;
  private credentialStamp = "";
  private credentials: RuntimeCredentials | null = null;
  private startupRotation: Promise<RuntimeCredentials> | null = null;
  private paneHost: RuntimePaneHost | RuntimePaneLink | null = null;
  private paneOpening: Promise<RuntimePaneHost | RuntimePaneLink> | null = null;
  private machinePaneLimit = 4;
  private paneEpoch = randomUUID();
  private readonly active = new Set<string>();
  /** Run id -> the credential profile it runs under, so removing or signing out a profile waits for its runs. */
  private readonly activeProfiles = new Map<string, string>();
  /** Terminals being opened right now, by profile (lower-case): they are not in the pane ledger until the host has answered. */
  private readonly openingPanes = new Map<string, number>();
  /**
   * AGEND-250 (#3771 review P2-4): the computer's OWN login of a CLI (Antigravity's default) is one credential shared by every launch that names no account. A run counts as using it from the synchronous step that
   * accepts it (before any await: an `openMcp` wait is not "active" yet) until it finishes; a terminal from the request that opens it until the host has answered. `Disconnect` reads these and holds
   * `RemoteAccounts.defaultReserved` against new ones; the pair is the shared fence for that credential (the same shape `activeProfiles`/`openingPanes` give a named profile).
   */
  private readonly defaultRuns = new Map<string, string>();
  private readonly openingDefaultPanes = new Map<string, number>();
  private remoteAccounts: RemoteAccounts | null = null;
  /** Ends a CLI install that is still running when this Runtime stops (the install's child process is the exact one it started). */
  private readonly installAbort = new AbortController();
  /** The Runtime's own installer (native Windows only): its closed table, its pinned versions and one install at a time. */
  private readonly managed: RemoteInstaller | null;
  private readonly snapshots = new Map<string, string>();
  private readonly pendingPaneTools = new Map<string, PendingTool>();
  private readonly pendingTools = new Map<string, PendingTool>();
  private readonly mcpTokens = new Map<string, { runId: string; tools: string[] }>();
  private mcpServer: Server | null = null;
  private mcpOpening: Promise<number> | null = null;
  private mcpPort = 0;
  private inventory: WindowsCliProbe | null = null;
  private readonly stoppedListeners = new Set<() => void>();
  private activity = new RuntimeUpdateActivity();
  private stopPromise: Promise<void> | undefined;
  /** A stop that could not finish (an account process was not confirmed gone): everything is still held, and stop() may be called again. */
  private stopIncomplete = false;
  /** A stop asked for the durable panes to be retired (a revocation does): that stays true across a stop that failed and is called again, a plain one included (Ctrl+C), until a stop has completed. */
  private retirePanesRequested = false;
  private generation = 0;
  private updateProtocol = false;
  private updateStatusProtocol = false;
  private requestContextProtocol = false;
  private updateStatus: RuntimeUpdateStatus | undefined;
  private preparingUpdate = false;
  private trialFence: RuntimeUpdateFence | undefined;
  private activatedTrialId: string | undefined;
  private updateWait: { id: string; phases: RuntimeUpdateServerPhase[]; accept(phase: RuntimeUpdateServerPhase): void; reject(error: Error): void; timer: NodeJS.Timeout } | undefined;
  /** Set only when AgEnD ended the connection and the person must act; a local stop (Ctrl+C) leaves it undefined. */
  stopReason: RuntimeStopReason | undefined;
  /** The socket this Runtime itself closed with 1008 because it could not read AgEnD's frame; that is not AgEnD refusing us. */
  private selfClosed: WebSocket | null = null;
  constructor(private readonly options: RuntimeClientOptions) {
    if (options.personalAgent && (!validWindowsDirectory(options.personalAgent.folder) || options.managedUpdate || options.remoteAccounts || options.credentialProfilesRoot)) throw Error("Invalid personal Runtime binding");
    if (options.personalAgent && process.platform !== "win32" && !options.bridge) throw Error("Personal Runtime requires Windows");
    this.managed = !options.personalAgent && nativeInstallSupported() ? managedInstaller({ root: managedCliRoot(options.store.directory), ...(options.installRoot ? { installRoot: options.installRoot } : {}) }, () => this.installAbort.signal) : null;
    this.updateStatus = options.updateStatus === undefined ? undefined : parseRuntimeUpdateStatus(options.updateStatus);
    const info = readRuntimeInfo({ panes: process.platform === "win32" || !!options.createPaneHost || !!options.openPaneLink, install: !!options.remoteAccounts?.installer || nativeInstallSupported() });
    // Offered only when this client has a profile root to resolve names under; otherwise AgEnD must not ask for a profile.
    if (options.managedUpdate?.trialId !== undefined && !validRuntimeUpdateId(options.managedUpdate.trialId)) throw Error("Invalid Runtime update trial");
    this.runtimeInfo = { ...info, capabilities: [...info.capabilities.filter(name => options.credentialProfilesRoot || name !== RUNTIME_CREDENTIAL_CAPABILITY), ...(options.managedUpdate ? [RUNTIME_MANAGED_UPDATE_CAPABILITY] : []), ...(this.updateStatus ? [RUNTIME_UPDATE_STATUS_CAPABILITY] : [])] };
    // Remote account operations need the profile folder, and a way to run the Windows CLI (native Windows, or a test's own). `cli-install` also needs an installer.
    const remote = !!options.credentialProfilesRoot && (process.platform === "win32" || !!options.remoteAccounts);
    this.runtimeInfo = { ...this.runtimeInfo, capabilities: this.runtimeInfo.capabilities.filter(name => (name === REMOTE_SIGNIN_CAPABILITY || name === MODEL_REFRESH_CAPABILITY || runtimeSignInCapabilities().includes(name) || runtimeAccountsCapabilities().includes(name)) ? remote : (name === CLI_INSTALL_CAPABILITY || name === CLI_UPDATE_CAPABILITY) ? remote && !!(options.remoteAccounts?.installer || nativeInstallSupported()) : true) };
    if (options.requestContextProtocol === 1 && !options.personalAgent) this.runtimeInfo = { ...this.runtimeInfo, capabilities: [...this.runtimeInfo.capabilities, REQUEST_CONTEXT_CALL_CAPABILITY, NATIVE_EXEC_INPUT_CAPABILITY] };
    if (options.personalAgent) this.runtimeInfo = { ...info, capabilities: ["exec", PERSONAL_AGENT_PROFILE, PERSONAL_AGENT_ANSWER_ONLY_PROFILE] };
    this.bridge = options.bridge ?? new WindowsCliBridge(nativeWindowsTransport, join(options.store.directory, WINDOWS_CLI_INVENTORY_FILE), undefined, !!options.personalAgent, options.personalAgent?.folder);
  }
  private report(text: string): void { this.options.report?.(text); }
  online(): boolean { return !this.trialFence && this.welcomed && this.socket?.readyState === WebSocket.OPEN; }
  setUpdateStatus(value: RuntimeUpdateStatus): void { this.updateStatus = parseRuntimeUpdateStatus(value); this.publishUpdateStatus(); }
  private publishUpdateStatus(): void {
    if (this.updateStatus && this.updateStatusProtocol && this.online() && this.runtimeInfo.capabilities.includes(RUNTIME_UPDATE_STATUS_CAPABILITY))
      this.send({ v: 1, type: "update.status", bootId: this.bootId, generation: this.generation, status: this.updateStatus });
  }
  waitUntilStopped(): Promise<void> { return this.stopPromise ?? (this.stopped && this.closed ? Promise.resolve() : new Promise(done => this.stoppedListeners.add(done))); }
  async start(): Promise<void> {
    if (!this.stopped) return;
    if (this.stopPromise) { await this.stopPromise; this.stopPromise = undefined; this.activity = new RuntimeUpdateActivity(); }
    // A previous stop that was not completed still owns a pairing lock and possibly a sign-in or logout process that was not confirmed ended: nothing starts
    // over it, and its account module is never replaced while it holds anything.
    if (this.stopIncomplete || this.unlock !== null || (this.remoteAccounts && !this.remoteAccounts.idle())) throw new Error("The previous stop was not completed (an account process was not confirmed ended). Call stop() again, or inspect processes, before starting");
    this.retirePanesRequested = false;                                    // fully closed: whatever an earlier stop asked for is over
    let credentials = this.options.store.credentials(); if (!credentials) throw new Error("Pair this runtime before connecting");
    validateRuntimeServer(credentials.server);
    this.stopped = false; this.closed = false; this.stopReason = undefined; this.activatedTrialId = undefined;
    this.remoteAccounts = null;                                         // a stopped one is closed to new work for good
    try {
      const systemBootId = process.platform === "win32" ? await readPaneSystemBootId() : undefined;
      if (this.stopped) throw Error("Runtime start was cancelled");
      const reused = process.platform === "win32" ? await reusedRuntimeLockPid(this.options.store.lockHolder()) : undefined;
      if (this.stopped) throw Error("Runtime start was cancelled");
      this.unlock = this.options.store.lock(this.bootId, systemBootId, reused);
      if (credentials.pendingCredential) {
        const rotating = this.startupRotation = rotateRuntimeCredentials({ store: this.options.store });
        try { credentials = await rotating; } finally { if (this.startupRotation === rotating) this.startupRotation = null; }
      }
      if (this.stopped) throw Error("Runtime start was cancelled");
      this.options.store.adoptMachine(credentials.machineId);
      this.options.store.recoverInterrupted(); this.credentials = credentials;
      if (this.options.managedUpdate?.trialId) {
        this.trialFence = this.activity.tryFence(this.options.managedUpdate.trialId, () => !this.stopped, () => true);
        if (!this.trialFence) throw Error("Runtime trial admission is unavailable");
      }
      // Connect immediately, then publish the last administrator detection from the private profile.
      // A cached read starts no CLI. Only an explicit probe command with force:true performs detection.
      this.connect();
      // A foreground runtime must remain alive while an idle connection is down. Promises and unref'ed retry
      // timers do not keep Node running after the last socket closes; stop() owns and clears this liveness ref.
      this.pollTimer = setInterval(() => this.poll(), this.options.pollMs ?? 250);
      if (!this.trialFence) this.beginDiscovery();
    } catch (error) { this.stopped = true; this.unlock?.(); this.unlock = null; throw error; }
  }
  private personalProfileIsPrivate(): boolean {
    if (!this.options.personalAgent) return true;
    try {
      this.options.store.recheckPrivacy();
      return true;
    } catch (error) {
      this.report(error instanceof Error ? error.message : "Runtime profile privacy could not be confirmed.");
      return false;
    }
  }
  private connect(): void {
    if (this.stopped || !this.credentials) return;
    // A previous connection's positive check cannot vouch for this server generation.
    if (this.updateStatus?.state === "current") this.updateStatus = { state: "unknown" };
    const url = validateRuntimeServer(this.credentials.server); url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/runtime/v1/connect";
    const socket = this.socket = this.options.socketFactory?.(url.href, this.credentials.credential)
      ?? new WebSocket(url.href, { headers: { Authorization: `Bearer ${this.credentials.credential}` }, followRedirects: false,
        maxPayload: MAX_FRAME, handshakeTimeout: 15_000, perMessageDeflate: false });
    this.welcomed = false; this.requestContextProtocol = false; this.updateProtocol = false; this.updateStatusProtocol = false; this.paneEpoch = randomUUID();
    socket.on("open", () => {
      if (this.stopped || this.socket !== socket) { socket.close(); return; }
      this.send({ v: 1, type: "hello", bootId: this.bootId, name: this.credentials!.name, platform: process.platform, runtimeInfo: this.runtimeInfo,
        ...(this.trialFence ? { updateTrialId: this.trialFence.id } : {}),
        ...(!this.options.personalAgent && (process.platform === "win32" || this.options.createPaneHost || this.options.openPaneLink) ? { paneProtocol: RUNTIME_PANE_PROTOCOL } : {}),
        ...(this.inventory ? { inventory: this.inventory } : {}) });
    });
    socket.on("message", (bytes, binary) => {
      const size = Array.isArray(bytes) ? bytes.reduce((sum, part) => sum + part.byteLength, 0) : bytes.byteLength;
      if (binary || size > MAX_FRAME || this.socket !== socket) { this.selfClosed = socket; socket.close(1008, "Invalid runtime frame"); return; }
      void this.receive(bytes.toString()).catch(() => { this.selfClosed = socket; socket.close(1008, "Invalid runtime protocol"); });
    });
    socket.on("error", () => { /* close is the single reconnection path; never log credential-bearing errors */ });
    socket.on("unexpected-response", (_req, response) => {
      response.resume();
      if (response.statusCode === 401 || response.statusCode === 403) {
        this.report("Runtime credential was refused. Re-pair after the machine is authorized.");
        this.stopReason = { kind: "refused", ...(response.statusCode === 403 ? { detail: "HTTP 403" } : {}) };
        void this.stop().catch(error => this.report(error instanceof Error ? error.message : "Runtime stop was not completed"));
      } else socket.terminate();
    });
    socket.on("close", (code,reason) => {
      if (this.socket !== socket) return;
      this.socket = null; this.welcomed = false; this.paneEpoch = randomUUID();
      // Whatever the old connection started over account requests is over with it: a sign-in it opened is ended, and what it still has in flight may not start more.
      this.remoteAccounts?.connectionChanged();
      if (this.updateWait) { const pending = this.updateWait; this.updateWait = undefined; clearTimeout(pending.timer); pending.reject(Error("Runtime update connection changed")); }
      if (this.paneHost && "connectionChanged" in this.paneHost) this.paneHost.connectionChanged();
      this.rejectTools();
      if (this.stopped) return;
      if (code === 1008) {
        const why = reason.toString().replace(/[^ -~]/g, "?").slice(0, 120);
        this.report(this.selfClosed === socket ? "This Runtime could not read a message from AgEnD and closed the connection." : `AgEnD closed the connection (code 1008${why ? `: ${why}` : ""}).`);
        if (this.selfClosed !== socket && why === PERSONAL_AGENT_RETIRED_MESSAGE) this.stopReason = { kind: "retired" };
        else this.stopReason = this.selfClosed === socket ? { kind: "incompatible" } : { kind: why === "Machine revoked" ? "revoked" : why === "Connection replaced" ? "replaced" : why.startsWith(RUNTIME_REINSTALL_CLOSE_PREFIX) ? "reinstall" : "rejected", ...(why ? { detail: why } : {}) };
        void this.stop({retirePanes:why==="Machine revoked"}).catch(error => this.report(error instanceof Error ? error.message : "Runtime stop was not completed")); return;
      }
      this.report("Disconnected. Existing execution is not replayed; reconnecting…");
      if (!this.graceTimer) this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        for (const id of this.active) { try { this.bridge.cancel(id); } catch { /* state reconciles in poll */ } }
        this.report("The coordinator remained disconnected; cancellation was requested for the active execution.");
      }, this.options.disconnectGraceMs ?? 45_000);
      this.graceTimer.unref?.();
      const base = Math.min(30_000, 2000 * 2 ** Math.min(this.reconnectAttempt++, 4));
      const delay = this.options.reconnectMs ?? Math.min(30_000, Math.round(base * (0.75 + Math.random() * 0.5)));
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.personalProfileIsPrivate()) {
          this.stopReason = { kind: "refused" };
          void this.stop().catch(error => this.report(error instanceof Error ? error.message : "Runtime stop was not completed"));
          return;
        }
        this.connect();
      }, delay);
      this.reconnectTimer.unref?.();
    });
  }
  private send(value: unknown): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const frame = JSON.stringify(value);
    if (Buffer.byteLength(frame) > MAX_FRAME) throw new Error("Runtime frame limit exceeded");
    if (this.socket.bufferedAmount > 2 * MAX_FRAME) { this.socket.close(1013, "Runtime backpressure"); return; }
    this.socket.send(frame);
  }
  private async receive(text: string): Promise<void> {
    const value: unknown = JSON.parse(text);
    if (!object(value) || value.v !== 1 || typeof value.type !== "string") throw new Error("Unsupported runtime protocol");
    if (value.type === "welcome") {
      if (value.machineId !== this.credentials?.machineId || !Number.isSafeInteger(value.generation)) throw new Error("Runtime machine identity mismatch");
      if (value.requestContextProtocol !== undefined && (value.requestContextProtocol !== 1 || this.options.requestContextProtocol !== 1 || this.options.personalAgent)) throw Error("Originating-call protocol not negotiated");
      this.requestContextProtocol = value.requestContextProtocol === 1;
      this.welcomed = true;
      this.generation = value.generation as number; this.updateProtocol = !this.options.personalAgent && value.updateProtocol === 1;
      this.updateStatusProtocol = !this.options.personalAgent && value.updateStatusProtocol === 1;
      this.reconnectAttempt = 0;
      if (this.graceTimer) { clearTimeout(this.graceTimer); this.graceTimer = null; }
      this.report(RUNTIME_CONNECTED_REPORT);
      if (!this.trialFence) for (const job of this.options.store.list()) this.publish(job);
      this.publishUpdateStatus();
      this.options.managedUpdate?.authenticated?.({ bootId: this.bootId, generation: this.generation, ...(this.updateProtocol ? { updateProtocol: 1 } : {}), runtimeInfo: this.runtimeInfo });
      return;
    }
    if (this.options.personalAgent && ["update.control", "account.request", "pane.request", "pane.tool.result", "tool.result"].includes(value.type)) throw Error("Operation is unavailable on a personal Runtime");
    if (value.type === "update.control") {
      const control = parseRuntimeUpdateControl(value, "server"), pending = this.updateWait;
      if (!pending || control.bootId !== this.bootId || control.generation !== this.generation || control.id !== pending.id || !pending.phases.includes(control.phase)) return;
      if (control.phase === "activated") {
        if (this.trialFence?.id !== control.id || !this.trialFence.current() || !this.locallyIdle()) throw Error("Runtime trial is no longer idle");
        this.activatedTrialId = control.id;
        this.trialFence.release(); this.trialFence = undefined;
        // Release synchronously: the server's next ordered frame may already contain ordinary work.
        for (const job of this.options.store.list()) this.publish(job);
        this.beginDiscovery();
      }
      this.updateWait = undefined; clearTimeout(pending.timer); pending.accept(control.phase); return;
    }
    if (value.type === "revoked") { this.report("This machine was revoked by AgEnD."); this.stopReason = { kind: "revoked" }; await this.stop({retirePanes:true}).catch(error => this.report(error instanceof Error ? error.message : "Runtime stop was not completed")); return; }
    if (!this.welcomed) throw new Error("Runtime handshake is incomplete");
    if (value.type === "ping") { this.send({ v: 1, type: "pong" }); return; }
    if (value.type === "tool.result") {
      if (typeof value.id !== "string") throw new Error("Invalid tool reply");
      const pending = this.pendingTools.get(value.id); if (!pending) return;
      clearTimeout(pending.timer); this.pendingTools.delete(value.id);
      if (value.ok === true) pending.accept(value.result); else pending.reject(new Error("AgEnD MCP request was refused"));
      return;
    }
    if (value.type === "pane.tool.result") {
      if (Object.keys(value).some(key => !["v", "type", "id", "ok", "result"].includes(key)) || !validWindowsAgentId(value.id) || typeof value.ok !== "boolean") throw Error("Invalid pane MCP reply");
      const pending = this.pendingPaneTools.get(value.id); if (!pending) return;
      this.pendingPaneTools.delete(value.id); clearTimeout(pending.timer);
      if (value.ok) pending.accept(value.result); else pending.reject(Error("Pane MCP request was refused"));
      return;
    }
    if (value.type === "pane.request") {
      if (Object.keys(value).some(key => !["v", "type", "id", "maxAgents", "request"].includes(key))
        || typeof value.id !== "string" || !validWindowsAgentId(value.id) || !Number.isInteger(value.maxAgents)
        || (value.maxAgents as number) < 1 || (value.maxAgents as number) > 16) throw Error("Invalid pane transport envelope");
      const request = validateRuntimePaneRequest(value.request);
        if ((request.action === "input" && request.requestContext || request.action === "key" && request.cancelTurn) && !this.requestContextProtocol) throw Error("Originating-call protocol not negotiated");
      this.machinePaneLimit = value.maxAgents as number;
      const epoch = this.paneEpoch;
      let leave: (() => void) | undefined, opening: string | undefined, openingDefault: string | undefined;
      try {
        leave = this.activity.enter();
        // A terminal that would run under a profile that AgEnD is signing out, removing or signing in right now is not started; and from here until the host
        // has answered it counts as using its profile, because the pane ledger does not show it yet.
        if (request.action === "open") {
          const profile = request.launch.credentialProfile ?? this.credentialProfileFor(request.launch.cli, undefined);
          if (profile === undefined && isRuntimeDefaultLoginCli(request.launch.cli)) {
            if (this.remoteAccounts?.defaultReserved(request.launch.cli)) throw new Error(`${request.launch.cli}'s own sign-in on this computer is being changed from AgEnD; try again in a moment`);
            openingDefault = request.launch.cli; this.openingDefaultPanes.set(openingDefault, (this.openingDefaultPanes.get(openingDefault) ?? 0) + 1);
          }
          if (profile !== undefined) {
            if (this.remoteAccounts?.profileReserved(request.launch.cli, profile)) throw new Error(`Credential profile "${profile}" is being changed from AgEnD; try again in a moment`);
            opening = credentialProfileKey(request.launch.cli, profile); this.openingPanes.set(opening, (this.openingPanes.get(opening) ?? 0) + 1);
          }
        }
        const host = await this.panes();
        // A terminal for an agent with no profile of its own starts under this pairing's default profile, when there is one. The default is passed
        // beside the launch, not inside it: the host decides with it only for a pane that is new, so a pane that is already running reattaches
        // whatever the default has become since.
        const fallback = request.action === "open" && request.launch.credentialProfile === undefined ? this.credentialProfileFor(request.launch.cli, undefined) : undefined;
        const forHost = request.action === "open" && fallback !== undefined ? { ...request, defaultCredentialProfile: fallback } : request;
        const result = await host.request(forHost, () => epoch === this.paneEpoch && this.online());
        if(request.action==="shutdown"){
          validateRuntimePaneShutdown(result,request.hostBootId);
          // Explicit coordinator disable, not a disconnect: the next enabled request discovers a new host boot.
          // Retire this cache before sending the reply, including when that reply is lost under backpressure.
          if(this.paneHost===host){this.paneHost=null;this.paneOpening=null;}await host.stop();
        }
        this.send({ v: 1, type: "pane.response", id: value.id, ok: true, result });
      } catch (error) { this.send({ v: 1, type: "pane.response", id: value.id, ok: false, error: message(error) }); }
      finally {
        if (opening !== undefined) { const left = (this.openingPanes.get(opening) ?? 1) - 1; if (left > 0) this.openingPanes.set(opening, left); else this.openingPanes.delete(opening); }
        if (openingDefault !== undefined) { const left = (this.openingDefaultPanes.get(openingDefault) ?? 1) - 1; if (left > 0) this.openingDefaultPanes.set(openingDefault, left); else this.openingDefaultPanes.delete(openingDefault); }
        leave?.();
      }
      return;
    }
    if (value.type === "account.request") {
      // Not journaled by AgEnD and not stored here: a sign-in's URL and code travel in these frames and nowhere else.
      if (Object.keys(value).some(key => !["v", "type", "id", "operation", "payload"].includes(key)) || typeof value.id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.id)
        || !isRuntimeRemoteOperation(value.operation)) throw new Error("Invalid account request");
      // The answer belongs to the connection that asked: it is sent only while that very connection (socket and AgEnD's generation for it) is still the live
      // one, never to a later connection, and the request is refused outright while a managed update is holding new work.
      const socket = this.socket, generation = this.generation, id = value.id;
      const sameConnection = (): boolean => !this.stopped && !!socket && this.socket === socket && this.generation === generation && this.welcomed && socket.readyState === WebSocket.OPEN;
      const current = (): boolean => sameConnection() && this.online();
      const reply = (frame: Record<string, unknown>): void => { if (sameConnection()) this.send(frame); };
      let leave: (() => void) | undefined;
      try {
        if (this.trialFence) throw new Error("Runtime update is holding new work");
        leave = this.activity.enter();
        reply({ v: 1, type: "account.response", id, ok: true, result: await this.remote().handle(value.operation, value.payload, current) });
      } catch (error) { reply({ v: 1, type: "account.response", id, ok: false, error: message(error) }); }
      finally { leave?.(); }
      return;
    }
    if (value.type !== "request" || typeof value.id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.id)
      || typeof value.operation !== "string" || !object(value.payload)) throw new Error("Invalid runtime request");
    const command = value as unknown as Command;
    try { this.send({ v: 1, type: "response", id: command.id, ok: true, result: await this.operation(command.operation, command.payload) }); }
    catch (error) { this.send({ v: 1, type: "response", id: command.id, ok: false, error: message(error) }); }
  }
  private publish(job: RuntimeStoredJob): void { if (this.online()) this.send({ v: 1, type: "task", seq: job.seq, task: job.task }); }
  private panes(): Promise<RuntimePaneHost | RuntimePaneLink> {
    // A detached host link is not a live cache. Rediscover on the next independent request; never replay this RPC.
    if (this.paneHost && "connected" in this.paneHost && !this.paneHost.connected()) { this.paneHost = null; this.paneOpening = null; }
    if (!this.paneOpening) {
      const output: RuntimePaneHostOptions["output"] = snapshot => { if (this.online()) this.send({ v: 1, type: "pane.output", snapshot }); };
      if (this.options.createPaneHost) this.paneOpening = import("./runtime-pane-store.js").then(({ RuntimePaneStore }) => {
        const store = new RuntimePaneStore(join(this.options.store.directory, PANE_IN_PROCESS_DIRECTORY)); store.recoverInterrupted();
        return this.paneHost = this.options.createPaneHost!({ store, bootId: this.bootId, online: () => !this.stopped && this.online(), maxAgents: () => this.machinePaneLimit, output });
      });
      else this.paneOpening = import("./runtime-pane-link.js").then(({ RuntimePaneLink }) => (this.options.openPaneLink ?? RuntimePaneLink.open.bind(RuntimePaneLink))({
        directory: this.options.store.directory, server: this.credentials!.server, machineId: this.credentials!.machineId,
        ...(this.options.credentialProfilesRoot ? { credentialRoot: this.options.credentialProfilesRoot } : {}),
        online: () => !this.stopped && this.online(), maxAgents: () => this.machinePaneLimit, epoch: () => this.paneEpoch, output, ...(this.requestContextProtocol ? { requestContextProtocol: 1 as const } : {}), mcp: (body, current, stamp) => this.paneMcp(body, current, stamp),
      })).then(host => this.paneHost = host);
      const opening = this.paneOpening;
      void opening.catch(() => { if (this.paneOpening === opening) this.paneOpening = null; });
    }
    return this.paneOpening;
  }
  private paneMcp(raw: PaneMcpBody, current: () => boolean, stamp?: RequestContextCallStamp): Promise<unknown> { return this.activity.run(() => this.forwardPaneMcp(raw, current, stamp)); }
  private forwardPaneMcp(raw: PaneMcpBody, current: () => boolean, rawStamp?: RequestContextCallStamp): Promise<unknown> {
    if (rawStamp && !this.requestContextProtocol || this.requestContextProtocol && !rawStamp) return Promise.reject(Error("Originating-call protocol not negotiated or stamp missing"));
    const stamp = rawStamp ? validateRequestContextCallStamp(rawStamp) : undefined;
    const body = validatePaneMcpBody(raw), epoch = this.paneEpoch;
    if (!current() || !this.online() || this.pendingPaneTools.size >= 32) return Promise.reject(Error("Pane MCP transport is unavailable"));
    const id = randomUUID();
    return new Promise((accept, reject) => {
      const timer = setTimeout(() => { this.pendingPaneTools.delete(id); reject(Error("Pane MCP response is unconfirmed")); }, 85_000); timer.unref();
      this.pendingPaneTools.set(id, { timer, reject, accept: value => current() && this.online() && this.paneEpoch === epoch ? accept(value) : reject(Error("Pane MCP lease expired")) });
      try { this.send({ v: 1, type: "pane.tool.request", id, body, ...(stamp ? { requestContext: stamp } : {}) }); }
      catch { this.pendingPaneTools.delete(id); clearTimeout(timer); reject(Error("Pane MCP response is unconfirmed")); }
    });
  }
  private update(task: WindowsCliTask): void {
    if (this.closed) return;
    const serialized = JSON.stringify(task);
    // S-352 F4: the last committed image per live task only. A finished task leaves the map once committed; a later
    // repeat (a cancel of a finished run) compares against the store's own copy instead. The output is a sliding
    // window mutated in place, so no cheaper key (length, reference) proves the task unchanged.
    const previous = this.snapshots.get(task.id) ?? (this.active.has(task.id) ? undefined : this.committedImage(task.id));
    if (previous === serialized) return;
    try {
      const job = this.options.store.update(task); this.publish(job);
      if (task.finishedAt) { this.snapshots.delete(task.id); this.active.delete(task.id); this.activeProfiles.delete(task.id); this.defaultRuns.delete(task.id); this.closeMcp(task.id); }
      else this.snapshots.set(task.id, serialized);
    } catch {
      // A process whose state could not be committed must not continue accepting commands.
      this.report("Runtime execution state could not be saved. Stop and inspect the private runtime profile.");
      try { this.bridge.cancel(task.id); } catch { /* leave durable accepted state blocked */ }
      this.socket?.close(1011, "Runtime storage failed");
    }
  }
  private committedImage(id: string): string | undefined {
    try { const task = this.options.store.get(id)?.task; return task ? JSON.stringify(task) : undefined; } catch { return undefined; }
  }
  /** S-352 F4: tasks with a retained comparison image (tests). */
  snapshotCountForTests(): number { return this.snapshots.size; }
  private poll(): void { for (const id of this.active) { const task = this.bridge.get(id); if (task) this.update(task); } }
  /** Which profile a run uses: the one the agent named, else this pairing's default (Claude Code only), else none (the Runtime's own environment). */
  private credentialProfileFor(cli: string, named: string | undefined): string | undefined {
    if (named !== undefined) return named;
    return cli === "claude-code" && this.options.credentialProfilesRoot ? this.options.store.credentialDefault() : undefined;
  }
  private stamp(): string { return credentialCacheStamp(this.options.credentialProfilesRoot!, join(this.options.store.directory, "credential-default.json")); }
  /**
   * Re-report on its own after `agend-runtime login` / `profile default` (run in another window) changed the sign-in cache: the account shown
   * in AgEnD follows a profile that was signed in to another account, without an administrator pressing "Detect again". Reads the cache only.
   */
  private watchCredentialCache(): void {
    if (!this.options.credentialProfilesRoot) return;
    this.credentialStamp = this.stamp();
    this.credentialWatch = setInterval(() => {
      if (!this.activity.accepting) return;
      const now = this.stamp(); if (now === this.credentialStamp) return;
      this.credentialStamp = now; void this.refreshInventory(false).catch(() => {});
    }, this.options.credentialWatchMs ?? 5000);
    this.credentialWatch.unref?.();
  }
  private statusOf(cli: CredentialProfileCli, directory: string, authorized?: () => boolean): Promise<CredentialProfileAnswer> {
    if (this.options.credentialStatus) return authorized ? this.options.credentialStatus(cli, directory, authorized) : this.options.credentialStatus(cli, directory);
    if (this.options.credentialLogin) return this.options.credentialLogin(cli, directory).then(loggedIn => ({ loggedIn }));
    // The lookup of the CLI is the Runtime's own (a test or the install work may supply one); production leaves it to `findCli`.
    const find = this.options.remoteAccounts?.find;
    return probeCredentialProfileStatus(cli, directory, find ? id => find(id as CredentialProfileCli) : undefined, undefined, authorized);
  }
  private remember(root: string, cli: CredentialProfileCli, name: string, answer: CredentialProfileAnswer): void {
    rememberCredentialStatus(root, cli, name, answer); this.credentialStamp = this.stamp();   // our own write is not "another window"
  }
  /** The folder of a profile that exists AND is signed in on this computer; anything else refuses, never the default account. */
  private async credentialHome(cli: string, name: string): Promise<string> {
    const root = this.options.credentialProfilesRoot;
    if (!root) throw new Error("This Runtime has no credential profile folder, so it cannot select an account. Update or restart the Runtime.");
    const kind = assertCredentialProfileCli(cli);   // throws, naming the CLIs that have accounts here
    const directory = requireCredentialProfile(root, kind, name);
    const answer = await this.statusOf(kind, directory);
    this.remember(root, kind, name, answer);
    if (answer.loggedIn !== true) throw credentialLoginRequired(kind, name, answer.loggedIn);
    return directory;
  }
  /** Names and signed-in yes/no only. `force` (an explicit "Detect again") asks each profile's CLI; otherwise the last known answer is reported. */
  private async credentialReport(force: boolean, authorized?: () => boolean): Promise<CredentialProfileReport | undefined> {
    const root = this.options.credentialProfilesRoot; if (!root) return undefined;
    // `authorized` (an install's live consent and connection check) is asked before each profile's status is started and again before its answer is written to the cache.
    const still = (): void => { if (authorized && !authorized()) throw new Error("Authorization expired during CLI discovery"); };
    // Every CLI that has accounts on this computer (Claude Code, Antigravity), each profile asked of its own CLI under its own launch.
    if (force) for (const cli of runtimeIds("namedAccounts") as CredentialProfileCli[]) for (const name of listCredentialProfileNames(root, cli)) {
      still();
      try { const answer = await this.statusOf(cli, requireCredentialProfile(root, cli, name), authorized); still(); this.remember(root, cli, name, answer); }
      catch { still(); this.remember(root, cli, name, { loggedIn: null }); }
    }
    let name: string | undefined; try { name = this.options.store.credentialDefault(); } catch { /* reported as no default; a run refuses with the real error */ }
    return credentialProfileReport(root, name, (cli, profile) => isCreatedProfile(root, cli, profile));
  }
  private computerBoot: Promise<string | undefined> | undefined;
  private computerBootValue: string | undefined;
  /** The computer's boot identity, read once (it cannot change while this Runtime runs). Unknown is never evidence either way. */
  private systemBoot(): Promise<string | undefined> { return this.computerBoot ??= (this.options.remoteAccounts?.systemBootId ?? readPaneSystemBootId)().catch(() => undefined).then(value => this.computerBootValue = value); }
  /**
   * Whether a task or terminal is running under this profile (case-insensitively: on Windows `Work` and `work` are one folder). Terminals come from the
   * pane ledgers (`paneLedgerFiles`: the pane host's own state folder in production, the in-process folder in tests; a missing ledger is "none") and from
   * the terminals this Runtime is opening right now. A row recorded under another boot of the computer is a terminal that cannot still be running (the pane
   * store treats it the same way). A ledger that cannot be read, or a default profile that cannot be read while a terminal needs it, is `unknown`: the
   * caller refuses with a message that says the state could not be confirmed. A Claude Code terminal that names no profile runs under this pairing's
   * default, which the ledger does not hold.
   */
  private async profileInUse(name: string, cli: CredentialProfileCli): Promise<"task" | "pane" | "unknown" | undefined> { await this.systemBoot(); return this.profileInUseNow(name, cli); }
  /** The same answer with no await, from the boot identity read earlier (before it is read, a row with a boot id is counted as running: the safe side). */
  private profileInUseNow(name: string, cli: CredentialProfileCli): "task" | "pane" | "unknown" | undefined {
    const same = (other: unknown): boolean => typeof other === "string" && other.toLowerCase() === name.toLowerCase();
    const key = credentialProfileKey(cli, name);
    for (const used of this.activeProfiles.values()) if (used === key) return "task";
    if (this.openingPanes.has(key)) return "pane";
    let fallback: string | undefined, fallbackReadable = true; try { fallback = this.options.store.credentialDefault(); } catch { fallbackReadable = false; }
    const boot = this.computerBootValue; let unknown = false;
    for (const file of paneLedgerFiles(this.options.store.directory)) {
      try {
        const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
        for (const row of object(raw) && object(raw.panes) ? Object.values(raw.panes) : []) {
          const launch = object(row) && object(row.launch) ? row.launch : undefined, snapshot = object(row) && object(row.snapshot) ? row.snapshot : undefined;
          if (!launch || snapshot?.state === "exited") continue;
          if (typeof (row as { systemBootId?: unknown }).systemBootId === "string" && boot && boot !== (row as { systemBootId: string }).systemBootId) continue;
          if (same(launch.credentialProfile)) {
            if (launch.cli === cli) return "pane";
            if (!isCredentialProfileCli(launch.cli)) unknown = true;
          }
          if (cli === "claude-code" && launch.credentialProfile === undefined && launch.cli === cli) { if (!fallbackReadable) unknown = true; else if (same(fallback)) return "pane"; }
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") unknown = true; }
    }
    return unknown ? "unknown" : undefined;
  }
  /**
   * AGEND-124: whether a terminal of this CLI is open on this computer, from the pane ledgers (the same files `profileInUseNow` reads), whatever account it names: the computer's OWN login is every such terminal's
   * when it names none. A ledger that cannot be read is `unknown` (true here: the safe side for a sign-out); a row recorded under another boot of the computer cannot still be running. False: none.
   */
  private cliTerminalRunning(cli: string): boolean {
    const boot = this.computerBootValue;
    for (const file of paneLedgerFiles(this.options.store.directory)) {
      try {
        const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
        for (const row of object(raw) && object(raw.panes) ? Object.values(raw.panes) : []) {
          const launch = object(row) && object(row.launch) ? row.launch : undefined, snapshot = object(row) && object(row.snapshot) ? row.snapshot : undefined;
          if (!launch || snapshot?.state === "exited" || launch.cli !== cli) continue;
          if (typeof (row as { systemBootId?: unknown }).systemBootId === "string" && boot && boot !== (row as { systemBootId: string }).systemBootId) continue;
          return true;
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true; }
    }
    return false;
  }
  /** #3190 Part 3a: the remote account operations (switches, sign-in, sign-out, remove, install), built on first use. */
  private remote(): RemoteAccounts {
    const root = this.options.credentialProfilesRoot, extra = this.options.remoteAccounts;
    if (!root) throw new Error("This Runtime has no credential profile folder, so it cannot manage accounts. Update or restart the Runtime.");
    if (process.platform !== "win32" && !extra) throw new Error("Managing accounts from AgEnD needs native Windows Node, under the Windows user whose Claude Code this Runtime uses.");
    return this.remoteAccounts ??= new RemoteAccounts({
      pairingDirectory: this.options.store.directory, credentialRoot: root,
      models: extra?.models ?? ((cli, directory, authorized) => refreshNativeModels({cli,directory,authorized,environment:extra?.environment?.() ?? nativeCliEnvironment()})),
      status: (cli, directory) => this.statusOf(cli, directory),
      find: extra?.find ?? ((cli) => findCli(cli)),
      // The computer's own login of a CLI that has no profile (the registry's `authStatus` command, by its exit code): the lookup of the CLI is the same one a test or the install work may supply.
      defaultStatus: extra?.defaultStatus ?? (cli => probeDefaultLogin(cli, extra?.find ? id => extra.find!(id as typeof cli) : undefined)),
      noteLogin: (cli, loggedIn) => this.bridge.noteAuthenticated?.(cli, loggedIn),
      environment: extra?.environment ?? (() => nativeCliEnvironment()),
      runLogout: extra?.runLogout ?? ((executable, args, env) => runLogoutProcess(executable, args, env)),
      // AGEND-124: the proof that an Antigravity account's sign-in stays in its own folder (an empty scratch folder must answer "signed out"), and the Credential Manager entry of the computer's own login.
      isolated: extra?.isolated ?? ((cli, scratch) => probeCredentialIsolation(cli, scratch, extra?.find ? id => extra.find!(id as CredentialProfileCli) : undefined, this.options.credentialIsolationRun)),
      deleteCredential: extra?.deleteCredential ?? (name => deleteWindowsCredential(name, extra?.environment?.() ?? undefined)),
      // `store.blocked()` is the durable half: a run whose worker was lost with its end unconfirmed (`finishedAt` set, `outcomeConfirmed:false`, `uncertain:true`) leaves `active`/`defaultRuns` as soon as it is "finished", yet its native process may still hold the credential. It stays counted until a confirmed recovery, and it survives a Runtime restart because it is read from the journal.
      taskRunning: async () => { await this.systemBoot(); return this.active.size > 0 || this.defaultRuns.size > 0 || this.openingDefaultPanes.size > 0 || this.options.store.blocked() || this.cliTerminalRunning("antigravity"); },
      inUse: (name, cli) => this.profileInUse(name, cli), inUseNow: (name, cli) => this.profileInUseNow(name, cli), report: text => this.report(text),
      // Throws when `credential-default.json` cannot be read: an unreadable default is not "no default" (the remove then answers `unconfirmed`).
      defaultProfile: () => this.options.store.credentialDefault(),
      enter: () => this.activity.enter(),
      // With `authorized` (an account operation still waiting for its answer, which already holds a share of the Runtime's activity) the new inventory is sent over the same
      // connection BEFORE the answer, so the dashboard that reads it on the answer sees the change; a revoked consent sends nothing. Without it (an install) it is only started.
      changed: authorized => {
        this.credentialStamp = this.stamp();
        if (authorized) return authorized() ? this.readInventory(false, authorized).then(() => {}, () => {}) : undefined;
        void this.refreshInventory(false).catch(() => {});
      },
      // A CLI was just installed: the cached list is stale, so detect for real and send it (this request already holds a share of the Runtime's activity).
      installed: async authorized => { await this.readInventory(true, authorized); },
      // Native Windows installs from the Runtime's own closed table (3b); a test supplies its own installer.
      ...(extra?.installer ? { installer: extra.installer } : this.managed ? { installer: this.managed } : {}),
      ...(extra?.switchWatchMs ? { switchWatchMs: extra.switchWatchMs } : {}), ...(extra?.signIn ? { signIn: extra.signIn } : {}), ...(extra?.ownership ? { ownership: extra.ownership } : {}),
      ...(extra?.now ? { now: extra.now } : {}),
    });
  }
  private beginDiscovery(): void {
    void this.refreshInventory().catch(() => this.report("CLI discovery failed; refresh it from AgEnD after checking the local installation."));
    this.watchCredentialCache();
  }
  private refreshInventory(force = false): Promise<WindowsCliProbe> { return this.activity.run(() => this.readInventory(force)); }
  private async readInventory(force: boolean, authorized?: () => boolean): Promise<WindowsCliProbe> {
    const still = (when: string): void => { if (authorized && !authorized()) throw new Error(`Authorization expired ${when} CLI discovery`); };
    still("before");
    const probed = await (authorized ? this.bridge.probe({ force }, authorized) : this.bridge.probe({ force })); still("during");
    const credentialProfiles = await this.credentialReport(force, authorized); still("during");
    const inventory = { ...probed, ...(credentialProfiles ? { credentialProfiles } : {}), ...(this.options.personalAgent ? { personalFolder: this.options.personalAgent.folder } : {}) };
    this.inventory = inventory;
    if (this.online()) this.send({ v: 1, type: "inventory", inventory });
    return inventory;
  }
  /** Testable command surface. Mutation identity is committed before calling the native bridge. */
  operation(operation: string, payload: Record<string, unknown>): Promise<unknown> { return this.activity.run(() => this.ownedOperation(operation, payload)); }
  private async ownedOperation(operation: string, payload: Record<string, unknown>): Promise<unknown> {
    if (operation === "probe") {
      if (Object.keys(payload).some(key => key !== "force") || (payload.force !== undefined && typeof payload.force !== "boolean")) throw new Error("Invalid discovery request");
      return this.refreshInventory(payload.force === true);
    }
    if (operation === "workspace") {
      if (this.options.personalAgent) throw Error("Personal Runtime uses its locally selected folder");
      if (Object.keys(payload).some(key => key !== "agentId") || !validWindowsAgentId(payload.agentId)) throw new Error("Invalid workspace request");
      return { agentId: payload.agentId, cwd: await this.bridge.prepareWorkspace(payload.agentId) };
    }
    if (operation === "reconcile") {
      if (Object.keys(payload).length) throw new Error("Invalid reconciliation request");
      return { jobs: this.options.store.list().map(row => ({ seq: row.seq, task: row.task })) };
    }
    if (operation === "cancel" || operation === "recover") {
      if (typeof payload.runId !== "string" || Object.keys(payload).some(key => !["runId", ...(operation === "recover" ? ["confirmedStopped", "original"] : [])].includes(key))) throw new Error("Invalid execution operation");
      const stored = this.options.store.get(payload.runId);
      if (operation === "recover") {
        if (this.active.has(payload.runId)) throw new Error("The native execution is still connected; wait for cancellation");
        if (payload.confirmedStopped !== true) throw new Error("Confirm the execution stopped before recovery");
        const original = payload.original === undefined ? null : checkedRun(payload.original);
        if (original && original.task.requestId !== payload.runId) throw new Error("Recovery execution identity does not match the original run");
        const digest = original ? runtimeJobDigest(original) : null;
        if (stored && digest && stored.digest !== digest) throw new Error("Recovery arguments do not match the accepted execution");
        if (!stored) {
          if (!original || !digest) throw new Error("Unknown execution recovery needs its trusted original run");
          if (this.active.size) throw new Error("Wait for the active native execution before recovery");
          const task = original.task;
          // The coordinator may have durably submitted a run that never reached this client. Explicit manual
          // confirmation creates a terminal tombstone, never an execution, so a delayed retry cannot launch it.
          const accepted = this.options.store.accept({ id: task.requestId, cli: task.cli, cwd: task.cwd, sandbox: task.sandbox,
            ...(task.model ? { model: task.model } : {}), status: "failed", startedAt: Date.now(), finishedAt: Date.now(),
            outcomeConfirmed: true, output: "", error: "The unconfirmed execution was manually confirmed stopped before local acceptance; it will not be replayed." }, digest);
          this.publish(accepted.job); return accepted.job.task;
        }
        if (stored.task.finishedAt && stored.task.outcomeConfirmed === true) return stored.task;
        this.bridge.releaseUnknown(payload.runId);
        const job = this.options.store.recover(payload.runId, true); this.publish(job); return job.task;
      }
      if (!stored) throw new Error("Runtime execution not found");
      if (!this.active.has(payload.runId)) return stored.task;
      const task = this.bridge.cancel(payload.runId); this.update(task); return task;
    }
    if (operation !== "run") throw new Error("Unknown runtime operation");
    const run = checkedRun(payload), task = run.task;
    if(run.execInput&&!this.requestContextProtocol)throw Error("Native exec input protocol not negotiated");
    if (this.options.personalAgent) {
      if (!isPersonalProfile(run.profile) || win32.normalize(task.cwd).toLowerCase() !== win32.normalize(this.options.personalAgent.folder).toLowerCase()) throw Error("Personal task does not match the local folder binding");
      if (!this.personalProfileIsPrivate()) throw Error("The Windows Runtime profile could not be verified. Check the Runtime log on that computer.");
    } else if (run.profile) throw Error("This Runtime has no personal-agent binding");
    const digest = runtimeJobDigest(run);
    const accepted = this.options.store.accept({ id: task.requestId, cli: task.cli, cwd: task.cwd, sandbox: task.sandbox,
      ...(task.model ? { model: task.model } : {}), status: "starting", startedAt: Date.now(), output: "" }, digest);
    if (accepted.duplicate) return accepted.job.task;
    this.publish(accepted.job);
    try {
      // Fail closed, and as a confirmed failed turn: an unknown, unsigned or unusable profile never falls back to another account.
      const profile = this.credentialProfileFor(task.cli, run.credentialProfile);
      // Registered (or refused) in one synchronous step with the look at AgEnD's own change of that profile, so a sign-out or removal that has reserved the
      // profile is never raced by a task, and one that has not yet reserved it finds this task in `activeProfiles`.
      if (profile && this.remoteAccounts?.profileReserved(task.cli, profile)) throw new Error(`Credential profile "${profile}" is being changed from AgEnD; try again in a moment`);
      if (profile) this.activeProfiles.set(task.requestId, credentialProfileKey(task.cli, profile));
      // The same fence for the computer's own login: refused while a Disconnect holds it, and counted from this very step (not from `active`, which an `openMcp` wait comes before).
      else if (isRuntimeDefaultLoginCli(task.cli)) {
        if (this.remoteAccounts?.defaultReserved(task.cli)) throw new Error(`${task.cli}'s own sign-in on this computer is being changed from AgEnD; try again in a moment`);
        this.defaultRuns.set(task.requestId, task.cli);
      }
      const credentialHome = profile ? await this.credentialHome(task.cli, profile) : undefined;
      const mcp = payload.mcp ? await this.openMcp(task.requestId, (payload.mcp as { tools: string[] }).tools) : undefined;
      if (this.stopped || !this.online()) throw new Error("Runtime disconnected before native execution started");
      this.active.add(task.requestId);
      const initial = this.bridge.start(task, () => !this.stopped && this.online(), {
        ...(run.profile ? { personal: true as const, ...(run.profile === PERSONAL_AGENT_ANSWER_ONLY_PROFILE ? { answerOnly: true as const } : {}) } : {}),
        ...(payload.resumeSessionId ? { resumeSessionId: payload.resumeSessionId as string } : {}),
        ...(payload.context ? { context: payload.context as string } : {}), ...(mcp ? { mcp } : {}), ...(credentialHome ? { credentialHome } : {}),
        ...(run.execInput?{execInput:run.execInput,onInputWritten:(proof:import("./native-exec-input.js").NativeExecInputProof)=>{
          const current=this.bridge.get(task.requestId);
          if(!current||current.id!==task.requestId)throw Error("Native exec input owner changed");
          this.update({...current,execInputProof:proof});
        }}:{}),
        onSettled: settled => this.update(settled),
      });
      this.update(initial); return this.options.store.get(task.requestId)!.task;
    } catch (error) {
      this.active.delete(task.requestId); this.activeProfiles.delete(task.requestId); this.defaultRuns.delete(task.requestId); this.closeMcp(task.requestId);
      const failed = { ...accepted.job.task, status: "failed" as const, error: message(error), finishedAt: Date.now(), outcomeConfirmed: true };
      this.update(failed); return failed;
    }
  }
  private locallyIdle(): boolean {
    return this.activity.pending === 0 && this.active.size === 0 && !this.options.store.blocked()
      && this.bridge.idleForUpdate?.() === true && this.pendingTools.size === 0 && this.pendingPaneTools.size === 0
      && !(this.paneOpening && !this.paneHost) && (this.socket?.bufferedAmount ?? 1) === 0 && (this.remoteAccounts?.idle() ?? true);
  }
  private updateRpc(phase: RuntimeUpdateClientPhase, id: string, phases: RuntimeUpdateServerPhase[]): Promise<RuntimeUpdateServerPhase> {
    if (!this.welcomed || !this.updateProtocol || this.socket?.readyState !== WebSocket.OPEN || this.updateWait) return Promise.reject(Error("Runtime update negotiation is unavailable"));
    return new Promise((accept, reject) => {
      const pending = { id, phases, accept, reject, timer: setTimeout(() => {
        if (this.updateWait === pending) this.updateWait = undefined;
        reject(Error("Runtime update acknowledgement is unconfirmed"));
      }, 10_000) };
      pending.timer.unref(); this.updateWait = pending;
      try { this.send({ v: 1, type: "update.control", id, bootId: this.bootId, generation: this.generation, phase }); }
      catch (error) { this.updateWait = undefined; clearTimeout(pending.timer); reject(error); }
    });
  }
  /** Called only by the local supervisor. A timeout or disconnect never authorizes process replacement. */
  async prepareUpdate(id: string): Promise<boolean> {
    if (!validRuntimeUpdateId(id) || !this.options.managedUpdate || this.trialFence || this.preparingUpdate || !this.online() || !this.updateProtocol) return false;
    const socket = this.socket!, generation = this.generation;
    const current = () => !this.stopped && this.socket === socket && socket.readyState === WebSocket.OPEN && this.generation === generation;
    const fence = this.activity.tryFence(id, current, () => this.locallyIdle());
    if (!fence) return false;
    this.preparingUpdate = true; let committed = false;
    try {
      if (await this.updateRpc("prepare", id, ["prepared", "busy", "cancelled"]) !== "prepared") return false;
      if (this.options.drainPaneHostForUpdate) await this.options.drainPaneHostForUpdate(() => fence.current());
      else {
        const { RuntimePaneLink } = await import("./runtime-pane-link.js");
        const existing = this.paneHost instanceof RuntimePaneLink && this.paneHost.connected() ? this.paneHost : undefined;
        if (!existing && (this.options.createPaneHost || this.options.openPaneLink)) throw Error("Injected pane host requires its own positive idle proof");
        await RuntimePaneLink.drainExistingForUpdate({ directory: this.options.store.directory, server: this.credentials!.server, machineId: this.credentials!.machineId,
          online: () => current(), maxAgents: () => this.machinePaneLimit, epoch: () => this.paneEpoch, mcp: (body, owned) => this.paneMcp(body, owned) }, () => fence.current(), existing);
      }
      if (!fence.current() || !this.locallyIdle()) return false;
      if (await this.updateRpc("ready", id, ["commit", "busy", "cancelled"]) !== "commit") return false;
      fence.commit(); committed = true;
      await this.stop(); return true;
    } catch (error) { if (committed) throw error; return false; }
    finally {
      this.preparingUpdate = false;
      if (!committed) {
        try { if (!current() || await this.updateRpc("cancel", id, ["cancelled", "commit"]) !== "cancelled") socket.terminate(); }
        catch { socket.terminate(); }
        fence.release();
      }
    }
  }
  /** The parent persists activation intent before this call; an unconfirmed answer is never rollback permission. */
  async activateTrial(id: string): Promise<boolean> {
    // A received exact acknowledgement is a durable fact for this process lifetime, not a second admission.
    if (this.activatedTrialId === id && this.options.managedUpdate?.trialId === id) return true;
    if (this.trialFence?.id !== id || !this.locallyIdle()) return false;
    return await this.updateRpc("activate", id, ["activated", "busy", "cancelled"]) === "activated";
  }
  private async openMcp(runId: string, tools: string[]): Promise<NativeMcpConnection> {
    if (!this.mcpOpening) this.mcpOpening = new Promise<number>((accept, reject) => {
      const server = this.mcpServer = createServer((req, res) => {
        const reply = (status: number, value: unknown): void => { if (!res.writableEnded && !res.destroyed) { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(value)); } };
        const header = req.headers["x-agend-native-token"];
        const entry = typeof header === "string" && /^[a-f0-9]{64}$/.test(header) ? this.mcpTokens.get(header) : undefined;
        if (req.method !== "POST" || req.url !== "/agent" || req.headers.origin !== undefined || req.headers.cookie !== undefined
          || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") || !entry
          || !this.active.has(entry.runId) || !this.online()) { req.resume(); reply(403, { error: "Runtime MCP capability is unavailable" }); return; }
        let leave: () => void;
        try { leave = this.activity.enter(); } catch { req.resume(); reply(503, { error: "Runtime update is pending" }); return; }
        const finished = new Promise<void>(done => {
          const settle = () => { res.off("finish", settle); res.off("close", settle); done(); };
          res.once("finish", settle); res.once("close", settle);
          if (res.destroyed || res.writableFinished) settle();
        });
        void jsonBody(req).then(async body => {
          if (!object(body) || body.op !== "native-mcp" || !["tools/list", "tools/call"].includes(String(body.method))
            || !object(body.params) || Object.keys(body).some(key => !["op", "method", "params", "callId"].includes(key))) throw new Error("Invalid runtime MCP request");
          if (body.method === "tools/call" && (!entry.tools.includes(String(body.params.name)) || !object(body.params.arguments)
            || typeof body.callId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(body.callId))) throw new Error("Runtime MCP tool is unavailable");
          const result = await this.toolCall(entry.runId, body);
          if (!this.active.has(entry.runId) || !this.online()) { reply(401, { error: "Runtime MCP capability expired" }); return; }
          if (Buffer.byteLength(JSON.stringify(result) ?? "") > MAX_TOOL) throw new Error("Runtime MCP result is too large");
          reply(200, result);
        }).catch(() => reply(403, { error: "Runtime MCP request was refused or its execution expired" })).finally(async () => { await finished; leave(); });
      });
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") { reject(new Error("Runtime MCP could not bind")); return; } this.mcpPort = address.port; accept(address.port); });
    });
    await this.mcpOpening;
    const token = randomBytes(32).toString("hex"); this.mcpTokens.set(token, { runId, tools: [...tools] });
    return { endpoint: `http://127.0.0.1:${this.mcpPort}/agent`, token, tools: [...tools] };
  }
  private closeMcp(runId: string): void { for (const [token, entry] of this.mcpTokens) if (entry.runId === runId) this.mcpTokens.delete(token); }
  private toolCall(runId: string, body: unknown): Promise<unknown> {
    if (!this.online()) return Promise.reject(new Error("Runtime is disconnected"));
    if (this.pendingTools.size >= 64) return Promise.reject(new Error("Runtime MCP call capacity reached"));
    const id = randomUUID();
    return new Promise((accept, reject) => {
      const timer = setTimeout(() => { this.pendingTools.delete(id); reject(new Error("AgEnD MCP request timed out")); }, 90_000); timer.unref?.();
      this.pendingTools.set(id, { accept, reject, timer });
      this.send({ v: 1, type: "tool.call", id, runId, body });
    });
  }
  private rejectTools(): void {
    for (const pending of this.pendingPaneTools.values()) { clearTimeout(pending.timer); pending.reject(Error("Pane MCP disconnected; no call was replayed")); }
    this.pendingPaneTools.clear();
    for (const pending of this.pendingTools.values()) { clearTimeout(pending.timer); pending.reject(new Error("Runtime disconnected")); } this.pendingTools.clear(); }
  stop(options:{retirePanes?:boolean}={}): Promise<void> {
    // The request is remembered before anything else: a stop already running (it may be a plain one) picks it up when it reaches the panes, and a stop that fails
    // before the panes (an account process not confirmed ended) keeps it for the plain stop() that tries again.
    if (options.retirePanes) this.retirePanesRequested = true;
    if (this.stopPromise) return this.stopPromise;
    if (this.stopped && !this.stopIncomplete) return Promise.resolve();
    this.stopped = true; this.welcomed = false; this.stopIncomplete = false;
    this.installAbort.abort();
    this.activity.close();
    // Own cleanup before callbacks (bridge.close, pane cleanup) can re-enter stop(). A stop that fails leaves the lock and the account module held and can be
    // called again.
    const stopping: Promise<void> = Promise.resolve().then(() => this.stopOwned(options)).catch(error => { if (this.stopPromise === stopping) this.stopPromise = undefined; this.stopIncomplete = true; throw error; });
    return this.stopPromise = stopping;
  }
  private async stopOwned(options:{retirePanes?:boolean}): Promise<void> {
    if (this.updateWait) { const pending = this.updateWait; this.updateWait = undefined; clearTimeout(pending.timer); pending.reject(Error("Runtime update stopped")); }
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.credentialWatch) clearInterval(this.credentialWatch);
    this.reconnectTimer = null; this.graceTimer = null; this.pollTimer = null; this.credentialWatch = null;
    this.rejectTools(); this.mcpTokens.clear(); this.bridge.close();
    const socket = this.socket; this.socket = null;
    if (socket) { socket.close(); if (socket.readyState !== WebSocket.CLOSED) socket.terminate(); }
    // A cancelled start may still finish its durable credential write. Do not release the profile to another writer.
    await this.startupRotation?.catch(() => {});
    // A sign-in that is open ends with the connection (its child is killed), and the folded counts of the audit log are written. A login or logout process that
    // is not confirmed gone fails the stop HERE, before the pairing's lock is let go, so no other client can start over a process that may still be writing.
    if (this.remoteAccounts) { await this.remoteAccounts.stop(); if (!this.remoteAccounts.idle()) throw new Error("Account process shutdown was not confirmed; inspect processes before stopping or restarting"); }
    await this.paneOpening?.then(async host=>{
      try{if((options.retirePanes||this.retirePanesRequested)&&"retireOwned" in host)await host.retireOwned();}
      finally{await host.stop();}
    }).catch(() => this.report("Pane cleanup is unconfirmed; its durable reservations remain held."));
    // Keep the profile lock until cancellation is confirmed or the journal is explicitly marked uncertain.
    const deadline = Date.now() + 5000;
    while (this.active.size && Date.now() < deadline) {
      this.poll();
      if (!this.active.size) break;
      await new Promise<void>(done => setTimeout(done, 50));
    }
    for (const id of this.active) {
      const old = this.options.store.get(id);
      if (old) this.update({ ...old.task, status: "failed", finishedAt: Date.now(), outcomeConfirmed: false,
        error: "Runtime stopped before native process shutdown was confirmed. Inspect processes before recovery." });
    }
    if (this.mcpServer) { const server = this.mcpServer; this.mcpServer = null; server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
    this.unlock?.(); this.unlock = null;
    this.closed = true; this.retirePanesRequested = false;
    for (const done of this.stoppedListeners) done(); this.stoppedListeners.clear();
  }
}

async function post(server: URL, path: string, body: unknown, signal?: AbortSignal, credential?: string): Promise<{ status: number; data: Record<string, unknown> }> {
  const response = await fetch(new URL(path, server), { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", ...(credential ? { Authorization: `Bearer ${credential}` } : {}) },
    body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
  let text = "", bytes = 0;
  if (response.body) for await (const part of response.body) { bytes += part.byteLength; if (bytes > MAX_TOOL) throw new Error("Runtime pairing response is too large"); text += new TextDecoder().decode(part); }
  let data: unknown; try { data = JSON.parse(text); } catch { throw new Error("Invalid runtime pairing response"); }
  if (!object(data)) throw new Error("Invalid runtime pairing response");
  return { status: response.status, data };
}
/** Caller holds the profile lock. Persist the candidate before wire; either credential can recover a lost response. */
export async function rotateRuntimeCredentials(input: { store: RuntimeClientStore; signal?: AbortSignal }): Promise<RuntimeCredentials> {
  let saved = input.store.credentials(); if (!saved) throw Error("Pair this runtime before rotating its credential");
  if (!saved.pendingCredential) {
    saved = { ...saved, pendingCredential: randomBytes(32).toString("hex") };
    input.store.saveCredentials(saved);
  }
  const server = validateRuntimeServer(saved.server), candidate = saved.pendingCredential!;
  for (const credential of [saved.credential, candidate]) {
    const response = await post(server, RUNTIME_ROTATE_PATH, { machineId: saved.machineId, credential: candidate }, input.signal, credential);
    if (response.status === 200 && response.data.status === "rotated" && response.data.machineId === saved.machineId) {
      const { pendingCredential: _, ...current } = saved;
      const completed = { ...current, credential: candidate }; input.store.saveCredentials(completed); return completed;
    }
    if (response.status !== 401 && response.status !== 429) break;
  }
  throw Error("Runtime credential rotation was not confirmed. The saved candidate is retained; retry rotate before connecting.");
}
export async function pairRuntime(input: { server: string; code: string; name: string; store: RuntimeClientStore; signal?: AbortSignal; report?: (text: string) => void; pollMs?: number }): Promise<RuntimeCredentials> {
  const server = validateRuntimeServer(input.server);
  if (!input.code.trim() || input.code.length > 256 || /[\x00-\x1f]/.test(input.code) || !input.name.trim() || input.name.length > 100) throw new Error("Enter a valid pairing code and machine name");
  input.store.assertCanPair();
  const paired = await post(server, "/runtime/v1/pair", { code: input.code.trim(), name: input.name.trim(), platform: process.platform, hostname: hostname() }, input.signal);
  if (paired.status !== 201 || paired.data.status !== "pending" || typeof paired.data.machineId !== "string" || typeof paired.data.claimSecret !== "string") throw new Error(`Runtime pairing was refused (HTTP ${paired.status})`);
  const deadline = Math.min(Date.now() + 10 * 60_000, typeof paired.data.expiresAt === "number" ? paired.data.expiresAt : Infinity);
  const fingerprint = runtimeClaimFingerprint(paired.data.claimSecret);
  input.report?.(`Pairing fingerprint: ${fingerprint}. Compare it with AgEnD Settings → Runtime before approving this machine; waiting for approval…`);
  while (!input.signal?.aborted && Date.now() < deadline) {
    const claimed = await post(server, "/runtime/v1/claim", { machineId: paired.data.machineId, claimSecret: paired.data.claimSecret }, input.signal);
    if (claimed.status === 200 && claimed.data.status === "approved" && claimed.data.machineId === paired.data.machineId
      && typeof claimed.data.credential === "string" && /^[A-Za-z0-9._-]{16,256}$/.test(claimed.data.credential)) {
      const credentials = { server: server.origin, machineId: paired.data.machineId, credential: claimed.data.credential, name: input.name.trim() };
      // Save first: the one-time credential cannot be issued again. A ledger that changed since the check above is reported after it is safe.
      input.store.saveCredentials(credentials);
      try { input.store.adoptMachine(credentials.machineId, true); }
      catch (error) { throw new Error(`The computer was paired and its credential is saved. ${error instanceof Error ? error.message : "Its job ledger could not be updated."}`); } input.report?.("Runtime paired. Its machine credential was saved in the private local profile."); return credentials;
    }
    if (claimed.status !== 202 || claimed.data.status !== "pending") throw new Error(`Runtime approval was refused or expired (HTTP ${claimed.status})`);
    await new Promise<void>((accept, reject) => {
      const timer = setTimeout(() => { input.signal?.removeEventListener("abort", abort); accept(); }, input.pollMs ?? 1500);
      const abort = (): void => { clearTimeout(timer); reject(new Error("Runtime pairing cancelled")); };
      input.signal?.addEventListener("abort", abort, { once: true });
    });
  }
  throw new Error(input.signal?.aborted ? "Runtime pairing was cancelled" : "Runtime pairing expired before the computer was approved. Open AgEnD Settings -> Runtime, then double-click connect-agend.bat again and enter a new pairing code.");
}

/** Where a person is sent in every enrollment failure: the one place that makes a new token. */
const ENROLL_NEXT = "Open AgEnD Settings -> Runtime -> Connect a computer, generate a new install command there and run it again.";
const ENROLL_REFUSALS: Record<RuntimeEnrollRefusal, string> = {
  invalid: `This install command's one-time token is not valid for this AgEnD (it may be incomplete, mistyped, or from another AgEnD). ${ENROLL_NEXT}`,
  expired: `This install command's one-time token has expired (it lasts 15 minutes). ${ENROLL_NEXT}`,
  used: `This install command's one-time token was already used; each token works once. If this computer is already connected, run agend-runtime run (or double-click connect-agend.bat). Otherwise ${ENROLL_NEXT.replace(/^Open/, "open")}`,
  revoked: `This install command's one-time token was revoked in AgEnD. ${ENROLL_NEXT}`,
  mismatch: `This install command's token was issued by a different AgEnD than the one at this address. Nothing was sent anywhere else. ${ENROLL_NEXT}`,
  limit: "This AgEnD has reached its limit of connected computers. Revoke a computer you no longer use in AgEnD Settings -> Runtime, then run the install command again.",
};
/** One plain sentence plus the next step for each reason AgEnD refuses an install-command token, and for a token or fingerprint that is malformed here. */
export function describeEnrollRefusal(reason: unknown): string { return ENROLL_REFUSALS[(RUNTIME_ENROLL_REFUSALS as readonly unknown[]).includes(reason) ? reason as RuntimeEnrollRefusal : "invalid"]; }
/**
 * joins this computer to AgEnD with the one-time token from the install command. No pairing code and no approval step: the token is the
 * authorisation, and it could only come from an administrator's signed-in AgEnD page.
 * Order matters, and nothing secret goes out in the clear. (1) The server proves it is the AgEnD the command pinned: an Ed25519 signature, by the key whose
 * fingerprint is in the command, over a fresh nonce AND a fresh X25519 key it made for this request. (2) Only then is the token sent, sealed (AES-256-GCM under a
 * key from X25519 with that fresh key) so that only the server that holds the fresh private key can read it: a relay that forwards step 1 to the real server gets a
 * valid proof and still cannot read the token. (3) The answer carrying the new credential is sealed under the other direction's key, so the relay cannot read it or
 * forge one; it is opened and checked before anything is saved. The token is used once and is not kept anywhere here.
 */
export async function enrollRuntime(input: { server: string; token: string; fingerprint: string; name: string; store: RuntimeClientStore; signal?: AbortSignal; report?: (text: string) => void }): Promise<RuntimeCredentials> {
  const server = validateRuntimeServer(input.server);
  if (!RUNTIME_ENROLL_TOKEN_PATTERN.test(input.token)) throw new Error(describeEnrollRefusal("invalid"));
  if (!RUNTIME_SERVER_FINGERPRINT_PATTERN.test(input.fingerprint)) throw new Error("The server fingerprint in this install command is not valid (it is 64 hexadecimal characters). " + ENROLL_NEXT);
  if (!input.name.trim() || input.name.length > 100) throw new Error("Enter a valid machine name");
  input.store.assertCanPair();
  const nonce = randomBytes(24).toString("hex"), tid = runtimeEnrollTokenId(input.token);   // tid: the token's non-secret id, only so AgEnD can rate-limit this token's own traffic apart from everyone else's
  // Something that is not an AgEnD answering (an HTML page, an old AgEnD without this route) is the same failure as a wrong fingerprint: the token stays unsent.
  const hello = await post(server, RUNTIME_ENROLL_HELLO_PATH, { nonce, tid }, input.signal).catch((error: unknown) => {
    if (error instanceof Error && /^Invalid runtime pairing response$|is too large$/.test(error.message)) return { status: 0, data: {} as Record<string, unknown> };
    throw error;
  });
  if (hello.status === 410 && hello.data.code === PERSONAL_AGENT_RETIRED) throw new Error(PERSONAL_AGENT_RETIRED_MESSAGE);
  if (hello.status === 429) throw new Error("AgEnD is receiving too many requests from this address. Wait a minute, then run the same command again; the one-time token was NOT sent.");
  const ephemeral = hello.data.ephemeral;
  let helloMessage: Buffer | null = null; try { helloMessage = typeof ephemeral === "string" ? runtimeEnrollHelloMessage(nonce, ephemeral) : null; } catch { helloMessage = null; }
  if (hello.status !== 200 || typeof ephemeral !== "string" || !helloMessage || !verifyRuntimeServerProof(input.fingerprint, hello.data.publicKey, hello.data.signature, helloMessage)) {
    throw new Error(`The AgEnD at ${server.origin} did not prove it is the AgEnD this install command was made for (its server fingerprint differs from the one in the command). The one-time token was NOT sent. Check the address; if it is right, ${ENROLL_NEXT.replace(/^Open/, "open")}`);
  }
  input.report?.(`AgEnD server verified (fingerprint ${input.fingerprint.slice(0, 16)}…).`);
  const mine = newRuntimeEnrollEphemeral(), channel = runtimeEnrollChannel(mine.privateKey, ephemeral, nonce, tid, ephemeral, mine.publicKey);
  const request = sealRuntimeEnroll(channel.requestKey, channel.context, "request", Buffer.from(JSON.stringify({ token: input.token, fingerprint: input.fingerprint, name: input.name.trim(), platform: process.platform, hostname: hostname() }), "utf8"));
  const granted = await post(server, RUNTIME_ENROLL_PATH, { nonce, tid, clientKey: mine.publicKey, ...request }, input.signal);
  if (granted.status !== 201) {
    if (granted.status === 410 && granted.data.code === PERSONAL_AGENT_RETIRED) throw new Error(PERSONAL_AGENT_RETIRED_MESSAGE);
    if ([400, 403, 409].includes(granted.status) && typeof granted.data.reason === "string") throw new Error(describeEnrollRefusal(granted.data.reason));
    throw new Error(granted.status === 429 ? "AgEnD is receiving too many requests from this address; wait a minute, then run the same command again." : `Joining AgEnD was refused (HTTP ${granted.status}). ${ENROLL_NEXT}`);
  }
  const opened = openRuntimeEnroll(channel.replyKey, channel.context, "reply", granted.data.box);
  let grant: Record<string, unknown> = {}; try { grant = opened ? JSON.parse(opened.toString("utf8")) as Record<string, unknown> : {}; } catch { grant = {}; }
  const { machineId, credential } = grant;
  if (!opened || grant.status !== "enrolled" || typeof machineId !== "string" || !/^[a-f0-9-]{36}$/i.test(machineId) || typeof credential !== "string" || !/^[A-Za-z0-9._-]{16,256}$/.test(credential)) {
    throw new Error(`AgEnD's answer could not be verified, so nothing was saved on this computer. The token may have been used up: ${ENROLL_NEXT.replace(/^Open/, "open")} If a computer with this name shows up connected-but-never-online in Settings, revoke it there.`);
  }
  const credentials = { server: server.origin, machineId, credential, name: input.name.trim() };
  // Save first: the credential is only ever sent once. A ledger that changed since the check above is reported after it is safe.
  input.store.saveCredentials(credentials);
  try { input.store.adoptMachine(credentials.machineId, true); }
  catch (error) { throw new Error(`The computer joined AgEnD and its credential is saved. ${error instanceof Error ? error.message : "Its job ledger could not be updated."}`); }
  input.report?.("This computer joined AgEnD with the one-time token. Its machine credential was saved in the private local profile.");
  return credentials;
}

import type {} from "./runtime-pane-stdio.js";
