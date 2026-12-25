import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AcpClient, AcpRpcError, AcpTransportError, type PermissionRequest } from "./client.js";
import { lowerAgentProcess, type AgentCpuPriority } from "../../agent-priority.js";
import { UnsupportedCliError } from "../../backend/types.js";
import { UpdateTranslator } from "./translate.js";
import { clearChildRecord, retireLeftover, writeChildRecord, type ProcessPorts } from "./child-record.js";
import { behaviourGate, buildChildEnv, checkVersion, cliText, unverifiedBehaviours, type AcpProfile, type BehaviourGate, type GatedBehaviour } from "./profiles.js";
import type {
  AdapterCapabilities, AdapterEvent, AdapterHealth, AdapterStartContext, CliAdapter, InstanceRunner,
  PermissionDecision, PromptAck, PromptRequest,
} from "../types.js";

/**
 * The CLI's version is older than the profile's floor (`AcpProfile.minVersion`). The instance stays stopped. An `UnsupportedCliError`, so an
 * unattended start is not retried: nothing changes until the CLI or the configuration does.
 */
export class AcpVersionRefusedError extends UnsupportedCliError {
  constructor(message: string) { super(message); this.name = "AcpVersionRefusedError"; }
}

/**
 * `skipPermissions: false` on a CLI release that is not verified to ask for permission over ACP (`asksPermission`): it would run every tool
 * unasked, so the instance is not started. A refusal like a version refusal: not retried until the configuration or the CLI changes.
 */
export class AcpPermissionsUnverifiedError extends AcpVersionRefusedError {
  constructor(message: string) { super(message); this.name = "AcpPermissionsUnverifiedError"; }
}

/** The CLI is not signed in (`auth_required`). The instance stays stopped until a person signs in. */
export class AcpAuthRequiredError extends Error {
  constructor(message: string) { super(message); this.name = "AcpAuthRequiredError"; }
}

/** One MCP server for `session/new`: stdio form, the only one every agent must accept. */
export interface AcpMcpServer {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: readonly { name: string; value: string }[];
}

export interface AcpAdapterOptions {
  readonly profile: AcpProfile;
  /** The CLI's binary (absolute path when it could be resolved). */
  readonly command: string;
  /** The instance's working directory; absolute. */
  readonly cwd: string;
  readonly instanceDir: string;
  readonly model?: string;
  readonly effort?: string;
  /** `skipPermissions` of the instance (unset = true): the CLI is started with its own auto-approve flag. */
  readonly skipPermissions?: boolean;
  /** `cpu_priority` of the instance (unset = low): the CPU priority of the CLI and all it starts (M-5439). */
  readonly cpuPriority?: AgentCpuPriority;
  /** Where a person can sign this CLI in on this host (a sentence ending the "not signed in" message); read when the failure happens. */
  readonly signInHint?: (label: string) => string;
  /** This instance's own MCP servers, passed in `session/new` / `session/load` (never shared with another instance). */
  readonly mcpServers: readonly AcpMcpServer[];
  /** Text put in front of the first prompt of a new session (fleet instructions). Not repeated after a resume. */
  readonly preamble?: string;
  /** Read at each start instead of `mcpServers` / `preamble` when given (a respawn sees current decisions). */
  readonly resolveLaunch?: () => { mcpServers: readonly AcpMcpServer[]; preamble?: string };
  /** Where the child's allow-listed environment is taken from (default: this process's). */
  readonly env?: NodeJS.ProcessEnv;
  /** Variables set on the child on top of the allow-listed ones. */
  readonly childEnv?: Readonly<Record<string, string>>;
  readonly logger: { info(o: object, m?: string): void; warn(o: object, m?: string): void; error(o: object, m?: string): void; debug?(o: object, m?: string): void };
  /** Builds the runner this adapter is bound to (the fleet's per-instance object). */
  readonly makeRunner: (adapter: AcpAdapter) => InstanceRunner;
  /** Receives every wire frame (debugging; the frames carry thinking text and file contents, so it is never on by default). */
  readonly trace?: (direction: "in" | "out", line: string) => void;
  /** Test seams. */
  readonly spawn?: ConstructorParameters<typeof AcpClient>[0]["spawn"];
  readonly processes?: ProcessPorts;
}

export interface TurnResult { readonly stopReason: string }

/** One selectable setting the agent advertises for its session (ACP `configOptions`): its id, kind, and accepted values. */
export interface AcpConfigOption {
  readonly id: string;
  /** ACP's category: `model`, `thought_level` (reasoning effort), `mode`, or an agent's own. */
  readonly category: string;
  readonly currentValue: string;
  readonly values: readonly string[];
}

export type SetConfigResult = { ok: true; value: string } | { ok: false; reason: "not_running" | "not_offered" | "invalid" | "failed"; message: string; accepted: readonly string[] };

/** The options of an ACP `configOptions` list: flat `{value}` entries or grouped `{options:[{value}]}`; anything else is skipped. */
export function parseConfigOptions(raw: unknown): AcpConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpConfigOption[] = [];
  for (const o of raw) {
    if (!o || typeof o !== "object") continue;
    const r = o as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.category !== "string" || !Array.isArray(r.options)) continue;
    const values: string[] = [];
    for (const v of r.options) {
      if (!v || typeof v !== "object") continue;
      const e = v as Record<string, unknown>;
      if (typeof e.value === "string") values.push(e.value);
      else if (Array.isArray(e.options)) for (const g of e.options) { const gv = g && typeof g === "object" ? (g as Record<string, unknown>).value : undefined; if (typeof gv === "string") values.push(gv); }
    }
    out.push({ id: r.id, category: r.category, currentValue: typeof r.currentValue === "string" ? r.currentValue : "", values });
  }
  return out;
}

type Listener = (event: AdapterEvent) => void;
const SESSION_FILE = "acp-session-id";
const INIT_TIMEOUT_MS = 30_000;
const SESSION_TIMEOUT_MS = 120_000;

/**
 * The `acp` adapter: one agent process, one session, for one instance. It speaks the protocol (initialize, version
 * gate, session/new or session/load, prompt turns, cancel, permission requests) and translates what the agent sends
 * into `AdapterEvent`s. Everything the fleet needs to know about an instance — busy and idle, crash and respawn,
 * permission policy, chat steps, delivery receipts — is the runner's job (`AcpRunner`), written once for every ACP CLI.
 */
export class AcpAdapter implements CliAdapter {
  readonly id = "acp" as const;
  readonly capabilities: AdapterCapabilities;
  readonly runner: InstanceRunner;

  private client: AcpClient | null = null;
  private readonly translator = new UpdateTranslator();
  private readonly listeners = new Set<Listener>();
  private readonly exitListeners = new Set<(info: { code: number | null; signal: NodeJS.Signals | null; expected: boolean }) => void>();
  private readonly cancelListeners = new Set<() => void>();
  private startAttempt = 0;
  private activeStart: Promise<void> | null = null;
  private session: string | null = null;
  private replaying = false;
  private turn: Promise<TurnResult> | null = null;
  private lastEvent: number | null = null;
  private stopping = false;
  private preambleSent = true;
  private preamble: string | undefined;
  private _newSession = true;
  private _agentVersion: string | null = null;
  private configOptions: AcpConfigOption[] = [];
  /** The session's context window when the CLI names it apart from its usage reports (`profile.contextWindowOf`). */
  private contextWindow: number | null = null;

  constructor(private readonly opts: AcpAdapterOptions) {
    this.capabilities = opts.profile.capabilities;
    this.session = this.readStoredSession();
    this.runner = opts.makeRunner(this);
  }

  get profile(): AcpProfile { return this.opts.profile; }
  /** Whether the current session was created by this start (false: an earlier conversation was loaded). */
  get isNewSession(): boolean { return this._newSession; }
  get agentVersion(): string | null { return this._agentVersion; }
  private _versionVerified = true;
  /** False when some gated behaviour is not verified for this release (`profiles.ts`, must-fix 4): it runs, those behaviours take their safe path. */
  get versionVerified(): boolean { return this._versionVerified; }
  /** How this release stands for one gated behaviour (`unverified` before the first start: no version is known yet). */
  gate(behaviour: GatedBehaviour): BehaviourGate { return behaviourGate(this.opts.profile, behaviour, this._agentVersion); }
  /** How this release stands for interjecting (`verified`, `unverified` → safe path queues without cancelling, or `absent`). */
  get interjectGate(): BehaviourGate { return this.gate("interject"); }
  /** The gated behaviours this release takes the safe path for (empty before the agent has started: nothing is known then). */
  unverifiedBehaviours(): GatedBehaviour[] { return this._agentVersion === null && !this.client ? [] : unverifiedBehaviours(this.opts.profile, this._agentVersion); }
  get pid(): number | undefined { return this.client?.pid; }
  get busy(): boolean { return this.turn !== null; }
  get pendingPermissionKeys(): string[] { return this.client?.pendingPermissionKeys ?? []; }
  /** The last stderr text of the agent process, for failure messages. */
  get stderr(): string { return this.client?.stderr ?? ""; }

  onEvent(listener: Listener): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  onExit(listener: (info: { code: number | null; signal: NodeJS.Signals | null; expected: boolean }) => void): () => void {
    this.exitListeners.add(listener); return () => this.exitListeners.delete(listener);
  }
  onCancel(listener: () => void): () => void { this.cancelListeners.add(listener); return () => this.cancelListeners.delete(listener); }

  async start(ctx: AdapterStartContext = {}): Promise<void> {
    if (this.client || this.activeStart) throw new Error("the ACP adapter is already started");
    const attempt = ++this.startAttempt;
    this.stopping = false;
    const assertActive = () => {
      if (this.stopping || this.startAttempt !== attempt) throw new Error("the ACP start was aborted");
      ctx.admission?.();
    };
    const run = (async () => {
      assertActive();
      const { profile } = this.opts;
      // #3731 review, must-fix 5: what the previous agent process of this instance left (a daemon that was killed could not stop it) is stopped
      // before a new one opens or resumes the session; a process that is alive and cannot be verified refuses the start.
      const leftover = await retireLeftover(this.opts.instanceDir, this.opts.processes);
      if (leftover !== "none") this.opts.logger.warn({ leftover, instanceDir: this.opts.instanceDir }, leftover === "stopped" ? "acp: stopped this instance's previous agent process (and its tool processes) left by a daemon that did not stop it" : "acp: the recorded previous agent process is gone; its pid now belongs to another process, left alone");
      assertActive();
      const client = new AcpClient({
        command: this.opts.command,
        args: [...profile.args({ model: this.opts.model, effort: this.opts.effort, skipPermissions: this.opts.skipPermissions })],
        env: buildChildEnv(profile, this.opts.env ?? process.env, { ...this.opts.childEnv }),
        cwd: this.opts.cwd,
        spawn: this.opts.spawn,
        onSpawned: pid => lowerAgentProcess(pid, this.opts.cpuPriority),
        onNotification: (method, params) => this.onNotification(method, params),
        onPermissionRequest: request => this.onPermission(request),
        trace: this.opts.trace,
        onWarning: (message, detail) => this.opts.logger.warn({ ...detail }, `acp: ${message}`),
        ...(this.opts.processes ? { processes: this.opts.processes } : {}),
      });
      this.client = client;
      let recorded: number | undefined;
      let started = false;
      client.on("exit", ({ code, signal }: { code: number | null; signal: NodeJS.Signals | null }) => {
        if (recorded !== undefined) clearChildRecord(this.opts.instanceDir, recorded);
        if (this.client !== client) return;
        const expected = this.stopping;
        this.client = null;
        this.turn = null;
        // A child that dies before start() finishes fails start() itself; do not also emit an unexpected
        // running-process exit (which would double-count the failure and schedule a racing respawn timer).
        if (!started) return;
        for (const l of this.exitListeners) l({ code, signal, expected });
      });
      try {
        await client.start();
        if (client.pid) {
          try { writeChildRecord(this.opts.instanceDir, client.pid, this.opts.command, this.opts.processes); recorded = client.pid; }
          catch (err) { this.opts.logger.warn({ error: (err as Error).message }, "acp: could not record the agent process (a daemon crash could leave it running)"); }
        }
        assertActive();
        const init = await client.request<Record<string, unknown>>("initialize", { protocolVersion: 1, clientCapabilities: {} }, { timeoutMs: INIT_TIMEOUT_MS });
        assertActive();
        const verdict = checkVersion(profile, init);
        if (!verdict.ok) throw new AcpVersionRefusedError(verdict.message);
        this._agentVersion = verdict.version;
        this._versionVerified = verdict.verified;
        if (verdict.warning) this.opts.logger.warn({ version: verdict.version, unverified: unverifiedBehaviours(profile, verdict.version), minVersion: profile.minVersion }, verdict.warning);
        // Asking a person needs a CLI that asks: on a release not verified to (agy 1.5.24 and later ask for nothing), `skipPermissions: false` cannot
        // hold, so the instance is not started rather than run every tool unasked (must-fix 4's safe path for this behaviour).
        if (this.opts.skipPermissions === false && behaviourGate(profile, "asksPermission", verdict.version) !== "verified") {
          const range = profile.verified.asksPermission;
          const asks = range ? (range.from === range.through ? range.from : `${range.from}–${range.through}`) : "no release";
          throw new AcpPermissionsUnverifiedError(`${profile.label} ${verdict.version === null ? "(no version reported)" : cliText(verdict.version, 40)} is not verified to ask for permission over ACP (verified: ${asks}), so skipPermissions: false cannot hold: the instance is not started. Remove skipPermissions: false (tools then run without asking, as in a terminal), or set cli_adapter to tmux for this instance.`);
        }
        await this.openSession(client, init, assertActive);
        assertActive();
        started = true;
      } catch (err) {
        const wasStopping = this.stopping;
        this.stopping = true; // the failed start's exit is not a crash
        if (this.client === client) this.client = null;
        await client.close(1500).catch(() => undefined);
        this.stopping = wasStopping;
        if (err instanceof AcpRpcError && err.authRequired) {
          this.emit({ kind: "auth_required" });
          throw new AcpAuthRequiredError(`${profile.label} is not signed in (${cliText(err.message, 200)}). ${this.opts.signInHint?.(profile.label) ?? `Sign in to ${profile.label}, then restart the instance.`}`);
        }
        // A failure's text can carry the CLI's own words (an error it answered, the end of its stderr): one line, masked, bounded before it
        // becomes a launch warning, a notice or a log line. The refusals above build theirs from labels already.
        if (err instanceof Error && !(err instanceof AcpVersionRefusedError)) err.message = cliText(err.message, 400);
        throw err;
      }
    })();
    this.activeStart = run;
    try { await run; } finally { if (this.activeStart === run) this.activeStart = null; }
  }

  private async openSession(client: AcpClient, init: Record<string, unknown>, assertActive: () => void): Promise<void> {
    const caps = (init.agentCapabilities ?? {}) as Record<string, unknown>;
    const launch = this.opts.resolveLaunch?.() ?? { mcpServers: this.opts.mcpServers, preamble: this.opts.preamble };
    this.preamble = launch.preamble;
    const mcpServers = launch.mcpServers.map(s => ({ name: s.name, command: s.command, args: [...s.args], env: s.env.map(e => ({ ...e })) }));
    const params = { cwd: this.opts.cwd, mcpServers };
    if (this.session && (caps.loadSession === true || caps.load_session === true)) {
      this.replaying = true;
      try {
        const loaded = await client.request<Record<string, unknown> | null>("session/load", { sessionId: this.session, ...params }, { timeoutMs: SESSION_TIMEOUT_MS });
        assertActive();
        this.configOptions = parseConfigOptions(loaded?.configOptions);
        this.readContextWindow(loaded?.models);
        this._newSession = false;
        this.preambleSent = true;
        this.opts.logger.info({ sessionId: this.session }, "acp: resumed the stored session");
        return;
      } catch (err) {
        if (this.stopping || err instanceof AcpTransportError || (err instanceof AcpRpcError && err.authRequired)) throw err;
        assertActive();
        // The stored session is gone (or the CLI refuses it): say so and start a new conversation.
        this.opts.logger.warn({ sessionId: this.session, error: (err as Error).message }, "acp: the stored session could not be loaded; starting a new one");
        this.session = null;
      } finally {
        this.replaying = false;
      }
    }
    const created = await client.request<Record<string, unknown>>("session/new", params, { timeoutMs: SESSION_TIMEOUT_MS });
    assertActive();
    if (typeof created?.sessionId !== "string" || !created.sessionId) throw new Error("session/new did not return a session id");
    this.session = created.sessionId;
    this.configOptions = parseConfigOptions(created.configOptions);
    this.readContextWindow(created.models);
    this._newSession = true;
    this.preambleSent = !this.preamble;
    this.storeSession(this.session);
  }

  async stop(): Promise<void> {
    this.startAttempt++;
    this.stopping = true;
    const client = this.client;
    if (client) {
      client.cancelAllPermissions();
      if (this.session && this.turn) client.notify("session/cancel", { sessionId: this.session });
      await client.close();
      if (this.client === client) this.client = null;
      this.turn = null;
    }
    if (this.activeStart) await this.activeStart.catch(() => undefined);
    const late = this.client;
    if (late) {
      await late.close().catch(() => undefined);
      if (this.client === late) this.client = null;
      this.turn = null;
    }
  }

  health(): AdapterHealth {
    return { process: this.client?.isRunning ? "running" : this.stopping ? "stopped" : "crashed", lastEventAt: this.lastEvent };
  }

  /** Run one turn. Rejects when the agent process is gone before the answer; resolves with the stop reason otherwise. */
  prompt(content: string): Promise<TurnResult> {
    const client = this.client;
    if (!client?.isRunning || !this.session) return Promise.reject(new AcpTransportError("the agent is not running"));
    if (this.turn) return Promise.reject(new Error("a turn is already running"));
    const text = !this.preambleSent && this.preamble ? `${this.preamble}\n\n${content}` : content;
    this.preambleSent = true;
    const sessionId = this.session;
    this.translator.reset();
    this.extraPrompts.length = 0;
    this.interjectionTexts.length = 0;
    // The turn is over when its prompt and every prompt added to it (`interject`, for a CLI that folds a second prompt in) have answered: the last answer is the turn's.
    const turn = this.request(client, sessionId, text)
      .then(async first => { let last = first; while (this.extraPrompts.length) { const prev = last; last = await this.extraPrompts.shift()!.catch(() => prev); } return last; })
      .catch(err => {
        if (err instanceof AcpRpcError && err.authRequired) this.emit({ kind: "auth_required" });
        throw err;
      })
      .finally(() => { this.extraPrompts.length = 0; if (this.turn === turn) this.turn = null; });
    this.turn = turn;
    return turn;
  }

  /** The prompts added to the running turn that have not answered yet (see `interject`). */
  private readonly extraPrompts: Promise<TurnResult>[] = [];
  /** Texts grok announced as interjected (`_x.ai/session/interjection`, sent the moment it takes one): tells a late `queued` from a refusal when the answer timed out. */
  private readonly interjectionTexts: string[] = [];

  private request(client: AcpClient, sessionId: string, text: string): Promise<TurnResult> {
    return client.request<Record<string, unknown>>("session/prompt", { sessionId, prompt: [{ type: "text", text }] })
      .then(result => ({ stopReason: typeof result?.stopReason === "string" ? result.stopReason : "end_turn" }));
  }

  sendPrompt(request: PromptRequest): PromptAck {
    void this.prompt(request.content).then(r => this.emit({ kind: "turn_end", stopReason: r.stopReason }), () => undefined);
    return { accepted: true };
  }

  /** This CLI can add a message to the turn that is running (its own extension) and a turn is running now. */
  get canInterject(): boolean {
    const profile = this.opts.profile;
    return !!profile.interject && this.interjectGate === "verified" && !!this.client?.isRunning && !!this.session && this.turn !== null;
  }

  /**
   * Add `text` to the running turn without cancelling it (`profile.interject`): with the CLI's own method (grok: `"taken"` only when it says
   * it took it, or `"announced"` if its answer timed out after `_x.ai/session/interjection`), or as a second `session/prompt` that the CLI folds
   * into the turn (agy: `"folded"` unless it refuses within 400 ms). An error, a refusal or no running turn is false and the caller falls back
   * to cancel and a new prompt (only when the sender may cancel). Never called without a running turn. The turn then ends when its prompt and
   * the added one have both answered (`prompt`). `onLateRefusal`: after this returned `"folded"` for `prompt`, the CLI refused the second prompt
   * after the initial 400 ms window; the handler is attached before pushing onto `extraPrompts` so it always runs before `prompt()` can resolve.
   */
  async interject(text: string, onLateRefusal?: (error: Error) => void): Promise<false | "taken" | "announced" | "folded"> {
    const spec = this.opts.profile.interject, client = this.client, sessionId = this.session;
    if (!spec || this.interjectGate !== "verified" || !client?.isRunning || !sessionId || this.turn === null) return false;
    try {
      if (spec.via === "method") {
        try { return spec.accepted(await client.request(spec.method, spec.params(sessionId, text), { timeoutMs: 5000 })) ? "taken" : false; }
        catch (err) {
          // No answer in time: grok announces an interjection the moment it takes one, so an announcement of this very text means it was taken (and must not be sent again).
          const announced = this.interjectionTexts.indexOf(text);
          if (announced >= 0) {
            this.interjectionTexts.splice(announced, 1);
            this.opts.logger.warn({ error: (err as Error).message }, "acp: the interjection was announced although its answer did not come in time; counted as taken");
            return "announced";
          }
          throw err;
        }
      }
      let late = false;
      const added = this.request(client, sessionId, text);
      // Attach late-refusal handling BEFORE pushing onto extraPrompts: if the first prompt resolves first and `added` rejects after 400 ms,
      // `onLateRefusal` must run before `prompt()`'s `.catch(() => prev)` can resolve the turn as `end_turn` and settle this message as delivered.
      const tracked = added.catch(err => {
        if (late) {
          this.opts.logger.warn({ error: (err as Error).message }, "acp: the CLI refused the added prompt after taking it");
          onLateRefusal?.(err as Error);
        }
        throw err;
      });
      tracked.catch(() => undefined);
      // Registered before anything is awaited: the CLI answers the first prompt the moment it takes the second, and the turn must not end then.
      this.extraPrompts.push(tracked);
      const refused = await Promise.race([added.then(() => false, () => true), new Promise<boolean>(r => { const t = setTimeout(() => r(false), 400); t.unref?.(); })]);
      if (refused) throw new Error("the CLI refused a second prompt while one runs");
      late = true;
      return "folded";
    } catch (err) { this.opts.logger.warn({ error: (err as Error).message }, "acp: the CLI did not take the interjection"); return false; }
  }

  /** ACP defines no mid-turn input: not offered (capabilities.steer is false). */
  steer = undefined;

  /** Interrupt the running turn. Waiting permission requests are answered "cancelled" first, as the protocol asks. */
  async cancel(): Promise<void> {
    const client = this.client;
    if (!client?.isRunning || !this.session) return;
    client.cancelAllPermissions();
    for (const l of this.cancelListeners) l();
    if (this.turn) client.notify("session/cancel", { sessionId: this.session });
  }

  answerPermission(requestId: string, decision: PermissionDecision): boolean {
    return this.client?.answerPermission(requestId, "cancelled" in decision ? { cancelled: true } : { optionId: decision.optionId }) ?? false;
  }

  events(): AsyncIterable<AdapterEvent> {
    const queue: AdapterEvent[] = [];
    let wake: (() => void) | null = null;
    const off = this.onEvent(e => { queue.push(e); wake?.(); });
    const self = this;
    return {
      [Symbol.asyncIterator]: () => ({
        async next(): Promise<IteratorResult<AdapterEvent>> {
          while (!queue.length) {
            if (!self.client && self.stopping) { off(); return { done: true, value: undefined }; }
            await new Promise<void>(r => { wake = r; setTimeout(r, 250).unref?.(); });
          }
          return { done: false, value: queue.shift()! };
        },
        async return(): Promise<IteratorResult<AdapterEvent>> { off(); return { done: true, value: undefined }; },
      }),
    };
  }

  sessionId(): string | null { return this.session; }

  /** The agent's own setting of a category (`model`, `thought_level`) for the live session, or null when it offers none. */
  configOption(category: string): AcpConfigOption | null { return this.configOptions.find(o => o.category === category) ?? null; }

  /**
   * Change one of the agent's session settings through ACP's `session/set_config_option` (the protocol's own way: no
   * restart, no text typed into anything). The value must be one the agent lists; a value it does not take is answered
   * with what it does, never sent.
   */
  async setConfigOption(category: string, value: string): Promise<SetConfigResult> {
    const client = this.client;
    if (!client?.isRunning || !this.session) return { ok: false, reason: "not_running", message: "the agent is not running", accepted: [] };
    const option = this.configOption(category);
    if (!option) return { ok: false, reason: "not_offered", message: `${this.opts.profile.label} offers no ${category} setting over ACP`, accepted: [] };
    if (!option.values.includes(value)) return { ok: false, reason: "invalid", message: `${value} is not one of the values ${this.opts.profile.label} offers`, accepted: option.values };
    try {
      const result = await client.request<Record<string, unknown> | null>("session/set_config_option", { sessionId: this.session, configId: option.id, value }, { timeoutMs: 30_000 });
      // The answer is the full list again, with the new current values.
      const next = parseConfigOptions(result?.configOptions);
      if (next.length) this.configOptions = next;
      else this.configOptions = this.configOptions.map(o => o.id === option.id ? { ...o, currentValue: value } : o);
      return { ok: true, value };
    } catch (err) {
      if (err instanceof AcpTransportError) return { ok: false, reason: "not_running", message: err.message, accepted: [] };
      return { ok: false, reason: "failed", message: (err as Error).message, accepted: option.values };
    }
  }

  /** Forget the stored conversation: the next start opens a new session. */
  forgetSession(): void {
    this.session = null;
    try { writeFileSync(join(this.opts.instanceDir, SESSION_FILE), ""); } catch { /* best effort */ }
  }

  private emit(event: AdapterEvent): void {
    this.lastEvent = Date.now();
    for (const l of this.listeners) {
      try { l(event); } catch (err) { this.opts.logger.warn({ error: (err as Error).message }, "acp: an event listener threw"); }
    }
  }

  private onNotification(method: string, params: unknown): void {
    // Any frame is proof of life for the hang timer, even those that carry nothing we show.
    this.lastEvent = Date.now();
    if (method === "_x.ai/models/update") { this.readContextWindow(params); return; }
    if (method === "_x.ai/session/interjection" && this.opts.profile.id === "grok") {
      if (this.replaying) return;
      const p = params && typeof params === "object" ? params as Record<string, unknown> : null;
      if (!p || (typeof p.sessionId === "string" && this.session && p.sessionId !== this.session)) return;
      const text = p.text;
      if (typeof text === "string") { this.interjectionTexts.push(text); if (this.interjectionTexts.length > 20) this.interjectionTexts.shift(); }
      return;
    }
    if (method === "_x.ai/session_notification" && this.opts.profile.id === "grok") {
      if (this.replaying) return;
      const p = params && typeof params === "object" ? params as Record<string, unknown> : null;
      if (!p || (typeof p.sessionId === "string" && this.session && p.sessionId !== this.session)) return;
      for (const event of this.translator.translateGrokNotification(params)) this.emit(event.kind === "usage" && event.size === undefined && this.contextWindow ? { ...event, size: this.contextWindow } : event);
      return;
    }
    if (method !== "session/update") return;
    if (this.replaying) return; // session/load replays the old conversation: it is history, not live work
    const p = params && typeof params === "object" ? params as Record<string, unknown> : null;
    if (!p || (typeof p.sessionId === "string" && this.session && p.sessionId !== this.session)) return;
    for (const event of this.translator.translate(p.update)) this.emit(event);
  }

  private readContextWindow(models: unknown): void {
    const size = this.opts.profile.contextWindowOf?.(models);
    if (size) this.contextWindow = size;
  }

  private onPermission(request: PermissionRequest): void {
    this.emit({
      kind: "permission",
      requestId: request.key,
      tool: request.toolCall,
      options: request.options.map(o => ({ id: o.optionId, name: o.name, kind: o.kind })),
    });
  }

  private readStoredSession(): string | null {
    try {
      const file = join(this.opts.instanceDir, SESSION_FILE);
      if (!existsSync(file)) return null;
      const id = readFileSync(file, "utf8").trim();
      return /^[\w.:-]{1,200}$/.test(id) ? id : null;
    } catch { return null; }
  }

  private storeSession(id: string): void {
    try {
      const file = join(this.opts.instanceDir, SESSION_FILE);
      writeFileSync(`${file}.tmp`, id, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (err) { this.opts.logger.warn({ error: (err as Error).message }, "acp: could not store the session id"); }
  }
}
