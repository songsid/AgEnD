/**
 * AgEnD connectors, S-339 (docs/design/agend-connector.md §2.4, §2.6, §4.1 "How a call runs" 3–5, "Secret handling
 * rules"): the Fleet process's side of a call to an administrator's MCP server.
 *
 * - One process (or web session) per server for the whole Fleet, started by the first call that needs it, never for
 *   listing. It must start and answer its handshake within 20 seconds, and is stopped after 10 minutes without a call.
 * - At each start the server's live tool list is compared with the recorded one (removal applied the same way). A
 *   different list stops it, and its tools answer "Not available" until an administrator records them again (C15).
 * - A call is allowed only for a tool of the recorded list of a server the agent uses now, and gets 60 seconds in all.
 * - Secrets are read at the last step: into that one server's child environment, or into the headers of a request to
 *   the origin they were saved for. A redirect to another origin fails the call; the credential never follows it.
 * - What goes back to the agent, and every error, has the server's secret values removed. Errors never carry text the
 *   server sent beyond that.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { connectorOrigin, type ConnectorServerConfig } from "./connector-registry.js";
import { ConnectorSecrets, removeSecretValues } from "./connector-secrets.js";
import { CONNECTOR_CALL_TOOL, connectorToolName, connectorToolsChanged, readConnectorTools, type RecordedConnectorTools } from "./connector-tools.js";

export { CONNECTOR_CALL_TOOL };
export const CONNECTOR_START_MS = 20_000;
export const CONNECTOR_CALL_MS = 60_000;
export const CONNECTOR_IDLE_MS = 10 * 60_000;
const MAX_TOOL_PAGES = 16;

/** A server, connected and past its handshake. */
export interface ConnectorSession {
  listTools(signal: AbortSignal): Promise<unknown[]>;
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
  /** Set by the gateway: the process exited or the connection closed. */
  onclose?: () => void;
}
export type ConnectorOpen = (id: string, def: ConnectorServerConfig, secrets: ConnectorSecrets, signal: AbortSignal) => Promise<ConnectorSession>;

export interface ConnectorCallResult { content: unknown[]; structuredContent?: unknown; isError?: boolean }

/** A refusal or failure the agent is told as it is (no server text in it). */
export class ConnectorCallError extends Error {
  constructor(message: string) { super(message); this.name = "ConnectorCallError"; }
}

const sanitized = (value: unknown, secrets: readonly string[]) => removeSecretValues(value, secrets).value;

/**
 * A redirect is followed only within the origin the credentials were saved for (§4.1 "Bound to its destination"); the
 * headers are added only to a request for that origin. Exported for the test of the rule itself.
 */
export function boundConnectorFetch(id: string, def: ConnectorServerConfig, secrets: ConnectorSecrets, base: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    for (const [name, value] of Object.entries(secrets.headersFor(id, def, url))) headers.set(name, value);
    const response = await base(url, { ...init, headers, redirect: "manual" });
    if (response.status >= 300 && response.status < 400 || response.type === "opaqueredirect") {
      const location = response.headers.get("location");
      let next: string | null = null;
      try { next = location ? connectorOrigin(new URL(location, url).href) : null; } catch { next = null; }
      if (next === null || next !== connectorOrigin(url)) {
        throw new ConnectorCallError(`MCP server ${id} sent the call to another address. It was not followed, and its key was not sent there.`);
      }
    }
    return response;
  };
}

/** The real thing: the server's command as its own child, or its web address. */
export const openConnectorSession: ConnectorOpen = async (id, def, secrets, signal) => {
  const client = new Client({ name: "agend-connector", version: "1" }, { capabilities: {} });
  const transport = def.type === "stdio"
    ? new StdioClientTransport({
      command: def.command,
      args: def.args ?? [],
      // The SDK's short default list (HOME, PATH, USER …), the plain settings, then this server's own secrets only.
      // Nothing of the Fleet's own environment beyond that list.
      env: { ...(def.env ?? {}), ...secrets.envFor(id, def) },
      stderr: "ignore",
    })
    : new StreamableHTTPClientTransport(new URL(def.url), {
      requestInit: { headers: { ...(def.headers ?? {}) } },
      fetch: boundConnectorFetch(id, def, secrets),
    });
  const session: ConnectorSession = {
    async listTools(listSignal) {
      const tools: unknown[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const result = await client.listTools(cursor ? { cursor } : undefined, { signal: listSignal, timeout: CONNECTOR_START_MS });
        tools.push(...result.tools);
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return tools;
    },
    callTool: (name, args, callSignal) => client.callTool({ name, arguments: args }, undefined, { signal: callSignal, timeout: CONNECTOR_CALL_MS }),
    close: () => client.close(),
  };
  client.onclose = () => session.onclose?.();
  try { await client.connect(transport, { signal, timeout: CONNECTOR_START_MS }); }
  catch (err) { await client.close().catch(() => {}); throw err; }
  return session;
};

interface ServerState {
  /** The definition and recorded hash this session was started and checked for. */
  key: string;
  session?: ConnectorSession;
  starting?: Promise<ConnectorSession>;
  idle?: ReturnType<typeof setTimeout>;
  inFlight: number;
}

export interface ConnectorGatewayDeps {
  dataDir: string;
  /** The Fleet's servers and the ids `instance` uses, as the loaded config says now. */
  selection(instance: string): { servers: Record<string, ConnectorServerConfig>; ids: string[] };
  secrets?: ConnectorSecrets;
  open?: ConnectorOpen;
  logger?: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
  idleMs?: number;
  callMs?: number;
  startMs?: number;
}

export class ConnectorGateway {
  private readonly states = new Map<string, ServerState>();
  /** Servers whose live tools differed from the recorded hash: refused until that recording is replaced (C15). */
  private readonly changed = new Map<string, string>();
  private readonly secrets: ConnectorSecrets;
  private readonly open: ConnectorOpen;
  private closed = false;

  constructor(private readonly deps: ConnectorGatewayDeps) {
    this.secrets = deps.secrets ?? new ConnectorSecrets(deps.dataDir);
    this.open = deps.open ?? openConnectorSession;
  }

  /** The server and its own tool name for a listed name, among the servers `instance` uses now. */
  resolve(instance: string, listed: string): { id: string; def: ConnectorServerConfig; tool: string; recorded: RecordedConnectorTools } {
    const { servers, ids } = this.deps.selection(instance);
    // A recorded match under any prefix wins: server `a` unrecorded never hides server `a_b`'s `a_b_tool`.
    let unrecorded: string | undefined;
    for (const id of ids) {
      if (!listed.startsWith(`${id}_`)) continue;
      const recorded = readConnectorTools(this.deps.dataDir, id);
      const tool = listed.slice(id.length + 1);
      if (recorded?.tools.some(t => t.name === tool)) return { id, def: servers[id]!, tool, recorded };
      if (!recorded) unrecorded ??= id;
    }
    if (unrecorded) throw new ConnectorCallError(`Not available: MCP server ${unrecorded} has no recorded tool list. An administrator tests it in Settings first.`);
    const other = Object.keys(servers).find(id => listed.startsWith(`${id}_`));
    if (other && !ids.includes(other)) throw new ConnectorCallError(`Not available: this agent does not use MCP server ${other}.`);
    throw new ConnectorCallError(`No such tool: ${listed.slice(0, 128)}.`);
  }

  /** One call from `instance` to the listed tool `listed`. Throws ConnectorCallError with the reason. */
  async call(instance: string, listed: string, args: Record<string, unknown>): Promise<ConnectorCallResult> {
    if (this.closed) throw new ConnectorCallError("Not available: the Fleet is stopping.");
    const { id, def, tool, recorded } = this.resolve(instance, listed);
    if (this.changed.get(id) === recorded.hash) throw this.changedError(id);
    const secrets = this.secrets.valuesFor(id);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), this.deps.callMs ?? CONNECTOR_CALL_MS);
    const state = this.stateFor(id, def, recorded);
    state.inFlight++;
    if (state.idle) { clearTimeout(state.idle); state.idle = undefined; }
    const started = Date.now();
    try {
      const session = await this.sessionFor(id, def, recorded, state, deadline.signal);
      const result = await session.callTool(tool, args, deadline.signal);
      return sanitized(result, secrets) as ConnectorCallResult;
    } catch (err) {
      if (err instanceof ConnectorCallError) throw new ConnectorCallError(String(sanitized(err.message, secrets)));
      if (deadline.signal.aborted) {
        throw new ConnectorCallError(`MCP server ${id} timed out after ${Math.round((this.deps.callMs ?? CONNECTOR_CALL_MS) / 1000)} seconds. It may have partly happened. Check before trying again.`);
      }
      this.deps.logger?.warn({ server: id, tool: connectorToolName(id, tool), ms: Date.now() - started }, "connector call failed");
      throw new ConnectorCallError(`MCP server ${id} could not complete the call. It may have partly happened. Check before trying again.`);
    } finally {
      clearTimeout(timer);
      state.inFlight--;
      this.armIdle(id, state);
    }
  }

  /** Stop every server (Fleet stop). */
  async close(): Promise<void> {
    this.closed = true;
    const states = [...this.states.entries()];
    this.states.clear();
    await Promise.all(states.map(([id, state]) => this.stop(id, state)));
  }

  /** S-340: whether this server is refused because its live tools differed from the recording that is still in place (C15). */
  toolsChanged(id: string): boolean {
    const hash = this.changed.get(id);
    return hash !== undefined && readConnectorTools(this.deps.dataDir, id)?.hash === hash;
  }

  /** Whether a server's process or session is running now (Settings, tests). */
  running(id: string): boolean { return !!this.states.get(id)?.session; }

  private changedError(id: string): ConnectorCallError {
    return new ConnectorCallError(`Not available: the tools of MCP server ${id} changed since they were recorded. An administrator reviews the change in Settings.`);
  }

  private stateFor(id: string, def: ConnectorServerConfig, recorded: RecordedConnectorTools): ServerState {
    const key = `${JSON.stringify(def)}\u0000${recorded.hash}`;
    const current = this.states.get(id);
    if (current && current.key === key) return current;
    // The definition or the recording changed since this process started: it is replaced at this call.
    if (current) { this.states.delete(id); void this.stop(id, current); }
    const state: ServerState = { key, inFlight: 0 };
    this.states.set(id, state);
    return state;
  }

  private async sessionFor(id: string, def: ConnectorServerConfig, recorded: RecordedConnectorTools, state: ServerState, signal: AbortSignal): Promise<ConnectorSession> {
    if (state.session) return state.session;
    state.starting ??= this.start(id, def, recorded, state).finally(() => { state.starting = undefined; });
    return await new Promise<ConnectorSession>((resolve, reject) => {
      const abort = () => reject(new Error("aborted"));
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      state.starting!.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }

  private async start(id: string, def: ConnectorServerConfig, recorded: RecordedConnectorTools, state: ServerState): Promise<ConnectorSession> {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), this.deps.startMs ?? CONNECTOR_START_MS);
    let session: ConnectorSession | undefined;
    try {
      session = await this.open(id, def, this.secrets, limit.signal);
      const live = await session.listTools(limit.signal);
      if (connectorToolsChanged(recorded, live, this.secrets.valuesFor(id))) {
        this.changed.set(id, recorded.hash);
        this.deps.logger?.warn({ server: id }, "connector tools changed since they were recorded; server stopped until reviewed");
        await session.close().catch(() => {});
        throw this.changedError(id);
      }
    } catch (err) {
      if (session && !(err instanceof ConnectorCallError)) await session.close().catch(() => {});
      if (this.states.get(id) === state) this.states.delete(id);
      if (err instanceof ConnectorCallError) throw err;
      throw new ConnectorCallError(limit.signal.aborted
        ? `Not available: MCP server ${id} did not start within ${Math.round((this.deps.startMs ?? CONNECTOR_START_MS) / 1000)} seconds.`
        : `Not available: MCP server ${id} could not start.`);
    } finally { clearTimeout(timer); }
    if (this.closed || this.states.get(id) !== state) { await session.close().catch(() => {}); throw new ConnectorCallError(`Not available: MCP server ${id} was stopped.`); }
    const started = session;
    started.onclose = () => { if (state.session === started) { state.session = undefined; if (this.states.get(id) === state && !state.inFlight) this.states.delete(id); } };
    state.session = started;
    this.deps.logger?.info({ server: id }, "connector server started");
    return started;
  }

  private armIdle(id: string, state: ServerState): void {
    if (state.inFlight > 0 || this.states.get(id) !== state) return;
    state.idle = setTimeout(() => {
      if (state.inFlight > 0 || this.states.get(id) !== state) return;
      this.states.delete(id);
      void this.stop(id, state);
    }, this.deps.idleMs ?? CONNECTOR_IDLE_MS);
    state.idle.unref?.();
  }

  private async stop(id: string, state: ServerState): Promise<void> {
    if (state.idle) clearTimeout(state.idle);
    const session = state.session ?? await state.starting?.catch(() => undefined);
    state.session = undefined;
    if (!session) return;
    session.onclose = undefined;
    await session.close().catch(() => {});
    this.deps.logger?.info({ server: id }, "connector server stopped");
  }
}
