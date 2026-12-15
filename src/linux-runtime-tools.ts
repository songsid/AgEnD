/** Fleet side of a dormant Linux tool channel. Only the Fleet dispatcher may
 * grant a turn. The grant wraps its existing MCP authority, which must enforce
 * the live menu, argument policy and input boundary again at tool admission. */
import { COMPOSITE_ACTIONS, facingToolNames } from "./composite-tools.js";
import { linuxMachineId } from "./linux-runtime.js";
import type { LinuxTurnId } from "./linux-runtime-turns.js";
import type { NativeMcpRequest } from "./windows-native-mcp.js";

export interface LinuxToolScope extends LinuxTurnId {
  machineId: string;
  generation: number;
}
export interface LinuxToolGrant {
  /** Aborted by Fleet on cancellation, completion or loss of authority. */
  signal: AbortSignal;
  /** Fleet-approved member names for this turn, before composite folding. */
  tools: readonly string[];
  dispatch(request: NativeMcpRequest, signal: AbortSignal): Promise<unknown>;
}

const refused = () => Error("invalid-tool-scope");
type Fields = Record<string, unknown>;
const object = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
function exact(v: unknown, keys: string[]): v is Fields {
  return object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
}

function request(body: unknown): NativeMcpRequest {
  if (!object(body) || body.op !== "native-mcp") throw refused();
  if (body.method === "tools/list" && exact(body, ["op", "method", "params"]) && exact(body.params, []))
    return { op: "native-mcp", method: "tools/list", params: {} };
  if (!exact(body, ["op", "method", "params", "callId"]) || body.method !== "tools/call" ||
      typeof body.callId !== "string" || !/^[a-f0-9]{64}$/.test(body.callId) ||
      !exact(body.params, ["name", "arguments"]) || !object(body.params.arguments) ||
      typeof body.params.name !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(body.params.name)) throw refused();
  return { op: "native-mcp", method: "tools/call", params: body.params, callId: body.callId };
}

function allowed(members: Set<string>, params: Fields) {
  const name = params.name as string;
  if (!Object.hasOwn(COMPOSITE_ACTIONS, name)) return members.has(name);
  const actions = COMPOSITE_ACTIONS[name];
  const action = (params.arguments as Fields).action;
  return typeof action === "string" && Object.hasOwn(actions, action) && members.has(actions[action]);
}

interface Binding {
  members: Set<string>;
  agentId: string;
  dispatch: LinuxToolGrant["dispatch"];
  abort: AbortController;
  close(): void;
  calls: Set<string>;
  next: number;
}

/** One instance per authenticated socket. No turn is transferred on reconnect. */
export class LinuxToolChannel {
  private readonly live = new Map<string, Binding>();
  // Do not reopen a completed request on the same connection. Reconciliation
  // and durable request deduplication across generations belong to dispatch.
  private readonly bound = new Set<string>();
  private pending = 0;
  private closed = false;

  constructor(private readonly machineId: string, private readonly generation: number,
    private readonly current: () => boolean, private readonly send: (json: string) => void) {}

  bind(scope: LinuxToolScope, grant: LinuxToolGrant) {
    const { machineId, generation, requestId, agentId } = scope;
    const { signal, dispatch } = grant;
    if (this.closed || !this.current() || signal.aborted || machineId !== this.machineId ||
        generation !== this.generation || !linuxMachineId(requestId) || !linuxMachineId(agentId) ||
        this.bound.has(requestId) || this.bound.size >= 4096 || this.live.size >= 64) throw refused();
    const close = () => {
      if (this.live.get(requestId) !== binding) return;
      this.live.delete(requestId);
      signal.removeEventListener("abort", close);
      binding.abort.abort();
    };
    const binding: Binding = { agentId, dispatch, close, members: new Set(grant.tools),
      abort: new AbortController(), calls: new Set(), next: 1 };
    this.bound.add(requestId);
    this.live.set(requestId, binding);
    signal.addEventListener("abort", close, { once: true });
    return close;
  }

  /** Called synchronously on freshly decoded, size-limited socket frames. A
   * protocol violation closes that socket. Reserve IDs before asynchronous work. */
  receive(frame: unknown) {
    if (this.closed || !this.current() || this.pending >= 16 ||
        !exact(frame, ["v", "type", "machineId", "generation", "agentId", "requestId", "sequence", "body"]) ||
        frame.v !== 1 || frame.type !== "tool.call" || frame.machineId !== this.machineId ||
        frame.generation !== this.generation || !linuxMachineId(frame.requestId)) throw refused();
    const { requestId, sequence } = frame;
    const binding = this.live.get(requestId);
    if (!binding || binding.agentId !== frame.agentId || sequence !== binding.next || binding.next > 256)
      throw refused();
    const body = request(frame.body);
    if (body.callId) {
      if (binding.calls.has(body.callId)) throw refused();
      binding.calls.add(body.callId);
    }
    binding.next++;
    this.pending++;
    const reply = { v: 1, type: "tool.result", machineId: this.machineId, generation: this.generation,
      agentId: binding.agentId, requestId, sequence };
    return this.run(binding, body, reply);
  }

  private async run(binding: Binding, body: NativeMcpRequest, reply: Fields) {
    const { signal } = binding.abort;
    let json: string;
    try {
      if (body.method === "tools/call" && !allowed(binding.members, body.params)) {
        json = JSON.stringify({ ...reply, ok: false, error: "tool-outside-turn-scope" });
      } else {
        let result = await binding.dispatch(body, signal);
        if (body.method === "tools/list") {
          if (!object(result) || !Array.isArray(result.tools)) throw refused();
          const names = new Set(facingToolNames([...binding.members]));
          result = { tools: result.tools.filter(t => object(t) && typeof t.name === "string" && names.has(t.name)) };
        }
        if (result === undefined) throw refused();
        json = JSON.stringify({ ...reply, ok: true, result });
      }
      if (Buffer.byteLength(json) > 1024 * 1024) throw refused();
    } catch {
      // No exception strings, local endpoints or stack traces on the wire.
      json = JSON.stringify({ ...reply, ok: false });
    } finally { this.pending--; }
    if (!signal.aborted && !this.closed && this.current()) this.send(json);
  }

  close() {
    this.closed = true;
    for (const binding of this.live.values()) binding.close();
  }
}
