/** Dormant target-side turn protocol. The caller supplies an already paired
 * socket and a local policy. No listener, login, pairing or service startup. */
import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import { linuxAdapters, linuxMachineId } from "./linux-runtime-identity.js";
import { localLabel } from "./linux-runtime-inventory.js";
import { checkLinuxLocation, linuxInventory, type LinuxPolicy } from "./linux-runtime-readiness.js";
import { startLinuxExec, type LinuxExecInput } from "./linux-runtime-exec.js";
import type { LinuxReceipt, LinuxTurnId, LinuxTurns } from "./linux-runtime-turns.js";
import type { startLinuxTerminal, TerminalGrant } from "./linux-runtime-terminal.js";

// Only the injected host may look up an existing terminal. It supplies the
// current local authorization, never a grant constructed from a wire frame.
export type TerminalLookup = (agent: string, session: string, generation: number) =>
  { terminal: Pick<ReturnType<typeof startLinuxTerminal>, "read">; grant: TerminalGrant } | undefined;

type Frame = Record<string, unknown>;
const invalid = () => Error("invalid-turn-frame");
function exact(value: unknown, keys: string[]): value is Frame {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function id(value: Frame): LinuxTurnId {
  if (!linuxMachineId(value.requestId) || !linuxMachineId(value.agentId)) throw invalid();
  return { requestId: value.requestId, agentId: value.agentId };
}

function input(value: unknown): LinuxExecInput {
  const keys = ["agentId", "requestId", "selection", "prompt"];
  if (!exact(value, keys) && !exact(value, [...keys, "model"])) throw invalid();
  const { agentId, requestId } = id(value);
  const { selection, prompt, model } = value;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.includes("\0") || prompt.length > 24576 ||
      (model !== undefined && (typeof model !== "string" || !model.trim() || model.length > 256)) ||
      !selection) throw invalid();
  return { agentId, requestId, prompt, model, selection: checkedSelection(selection, agentId) };
}

function checkedSelection(selection: unknown, agentId: string): LinuxExecInput["selection"] {
  if (!exact(selection, ["agentId", "backend", "name", "permission", "workspace"]) ||
      selection.agentId !== agentId || !localLabel(selection.name)) throw invalid();
  const { workspace, permission } = selection;
  const backend = linuxAdapters.find(cli => cli === selection.backend);
  if (!backend || (permission !== "read-only" && permission !== "workspace-write")) throw invalid();
  const base = { backend, name: selection.name, permission, agentId } as const;
  if (exact(workspace, ["kind"]) && workspace.kind === "private")
    return { ...base, workspace: { kind: "private" } };
  if (!exact(workspace, ["kind", "root", "relative"]) || workspace.kind !== "project" ||
      !localLabel(workspace.root) || typeof workspace.relative !== "string" || workspace.relative.length > 1024 ||
      /[\\\x00-\x1f\x7f]/.test(workspace.relative) ||
      (workspace.relative && workspace.relative.split("/").some(part => !part || part === "." || part === ".."))) throw invalid();
  return { ...base, workspace: {
    kind: "project", root: workspace.root, relative: workspace.relative,
  } };
}

interface Connection {
  socket: WebSocket;
  generation: number;
  phase: "welcome" | "sync" | "probing" | "ready";
  pending: Map<string, string>;
  checking?: boolean;
  probes: AbortController;
}

const common = ["v", "type", "machineId", "generation"];

export class LinuxTurnWorker {
  private readonly policy: LinuxPolicy;
  private readonly bootId = randomUUID();
  private link?: Connection;
  private readonly running = new Set<Promise<LinuxReceipt>>();

  /** After detaching, leave the journal open until every cancelled runner
   * has recorded its outcome, including an unconfirmed stop. */
  async drain() {
    await Promise.allSettled(this.running);
  }

  constructor(private readonly turns: LinuxTurns, policy: LinuxPolicy,
    private readonly lookup?: TerminalLookup) {
    this.policy = structuredClone(policy);
  }

  attach(socket: WebSocket, environment: "native" | "wsl2") {
    if (this.link || socket.readyState !== socket.OPEN || !linuxMachineId(this.policy.machineId)) throw invalid();
    const link: Connection = { socket, generation: 0, phase: "welcome", pending: new Map(), probes: new AbortController() };
    this.link = link;
    socket.once("close", () => this.drop(link));
    socket.on("error", () => this.drop(link));
    socket.on("message", (data, binary) => {
      if (this.link !== link) return;
      try {
        if (binary || !Buffer.isBuffer(data) || data.length > 160 * 1024 || socket.readyState !== socket.OPEN)
          throw invalid();
        this.receive(link, JSON.parse(data.toString("utf8")));
      } catch { this.drop(link); }
    });
    try {
      socket.send(JSON.stringify({ v: 1, type: "hello", platform: "linux", environment,
        ...(process.getuid?.() === 0 ? { root: true } : {}),
        machineId: this.policy.machineId, bootId: this.bootId,
        runtimeInfo: { protocolVersions: [1], capabilities: ["linux", "exec", "linux-turns", "linux-check",
          ...(this.lookup ? ["linux-terminal"] : [])] } }));
    } catch { this.drop(link); throw invalid(); }
    return () => this.drop(link);
  }

  private drop(link: Connection) {
    if (this.link !== link) return;
    this.link = undefined;
    link.probes.abort();
    if (link.generation) this.turns.disconnect(link.generation);
    link.socket.terminate();
  }

  private send(link: Connection, type: string, body: object) {
    const { socket, generation } = link;
    if (this.link !== link || socket.readyState !== socket.OPEN || socket.bufferedAmount > 1024 * 1024 ||
        !this.turns.connected(this.policy.machineId, generation)) throw invalid();
    const frame = type === "inventory" ? { v: 1, type, ...body }
      : { v: 1, type, machineId: this.policy.machineId, generation, ...body };
    const json = JSON.stringify(frame);
    if (Buffer.byteLength(json) > 8192) throw invalid();
    socket.send(json);
  }

  private receive(link: Connection, frame: Frame) {
    if (frame.v !== 1 || frame.machineId !== this.policy.machineId) throw invalid();
    if (link.phase === "welcome") {
      if (frame.type !== "welcome" || !exact(frame, common) || typeof frame.generation !== "number") throw invalid();
      this.turns.connect(this.policy.machineId, frame.generation);
      link.generation = frame.generation;
      link.phase = "sync";
      return;
    }
    if (frame.generation !== link.generation) throw invalid();
    if (link.phase === "sync") {
      if (frame.type !== "turn.sync" || !exact(frame, [...common, "pending"]) ||
          !Array.isArray(frame.pending) || frame.pending.length > 32) throw invalid();
      const pending = frame.pending.map(entry => {
        if (!exact(entry, ["agentId", "requestId"])) throw invalid();
        const pair = id(entry);
        if (link.pending.has(pair.requestId)) throw invalid();
        link.pending.set(pair.requestId, pair.agentId);
        return pair;
      });
      link.phase = "probing";
      void this.sync(link, pending).catch(() => this.drop(link));
      return;
    }
    if (link.phase !== "ready" || !this.turns.connected(this.policy.machineId, link.generation)) throw invalid();
    if (frame.type === "turn.tail" && this.lookup) {
      const { requestId, agentId, sessionId, after } = frame;
      if (!exact(frame, [...common, "requestId", "agentId", "sessionId", "after"]) ||
          !linuxMachineId(requestId) || !linuxMachineId(agentId) || !linuxMachineId(sessionId) ||
          typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) throw invalid();
      const found = this.lookup(agentId, sessionId, link.generation);
      const body = { requestId, agentId, sessionId, after };
      if (!found) {
        this.send(link, "turn.tail.result", { ...body, page: { kind: this.turns.busy(agentId) ? "unknown" : "lost" } });
        return;
      }
      const { grant, terminal } = found;
      if (grant.machineId !== this.policy.machineId || grant.agentId !== agentId ||
          grant.sessionId !== sessionId || grant.generation !== link.generation) throw invalid();
      this.send(link, "turn.tail.result", { ...body, page: terminal.read(grant, after) });
      return;
    }
    if (frame.type === "turn.check" && exact(frame, [...common, "requestId", "selection"]) &&
        linuxMachineId(frame.requestId) && exact(frame.selection, ["agentId", "backend", "name", "permission", "workspace"]) &&
        linuxMachineId(frame.selection.agentId)) {
      const selection = checkedSelection(frame.selection, frame.selection.agentId);
      const requestId = frame.requestId;
      if (link.checking) return this.send(link, "turn.checked", { requestId, ok:false });
      link.checking = true;
      // The executable, environment, credentials and resolved filesystem path stay on the target.
      void checkLinuxLocation(this.policy, selection, link.probes.signal).then(() => true, () => false).then(ok => {
        link.checking = false;
        if (this.link === link) this.send(link, "turn.checked", { requestId, ok });
      }).catch(() => this.drop(link));
      return;
    }
    if (frame.type === "turn.cancel" && exact(frame, [...common, "agentId", "requestId"])) {
      const pair = id(frame);
      // A stop may cross a terminal response in flight. Never turn an absent
      // receipt into a stop confirmation, or cancel a different agent's run.
      const found = this.turns.reconcile(link.generation, [pair]).find(row => row.requestId === pair.requestId);
      if (found?.state === "running") this.turns.cancel(link.generation, pair);
      return;
    }
    if (frame.type !== "turn.start" || !exact(frame, [...common, "input"])) throw invalid();
    const request = input(frame.input);
    const { agentId, requestId } = request;
    if (link.pending.has(requestId) || link.pending.size >= 32) throw invalid();
    let sequence = 0;
    // startLinuxExec commits the receipt synchronously before returning.
    const result = startLinuxExec(this.turns, link.generation, this.policy, request, chunk => {
      // Keep even JSON-escaped control characters within the 8 KiB frame.
      let text = "";
      for (const char of chunk.text) {
        if (text.length >= 1024) {
          this.send(link, "turn.text", { agentId, requestId, sequence: ++sequence, text });
          text = "";
        }
        text += char;
      }
      if (text) this.send(link, "turn.text", { agentId, requestId, sequence: ++sequence, text });
    });
    link.pending.set(requestId, agentId);
    this.running.add(result);
    void result.then(receipt => this.finish(receipt, link)).catch(() => this.drop(link))
      .finally(() => this.running.delete(result));
    this.send(link, "turn.accepted", { agentId, requestId });
  }

  private async sync(link: Connection, pending: LinuxTurnId[]) {
    const inventory = await linuxInventory(this.policy, link.probes.signal);
    if (this.link !== link) return;
    // Read after the asynchronous probe so a prior process that settled
    // during reconnect cannot leave a stale reservation.
    const receipts = this.turns.reconcile(link.generation, pending);
    for (const receipt of receipts) this.finish(receipt);
    this.send(link, "inventory", { inventory });
    link.phase = "ready";
    this.send(link, "turn.ready", {});
  }

  private finish(receipt: LinuxReceipt, original?: Connection) {
    const link = this.link;
    const { requestId, agentId, state } = receipt;
    if (!link || (original && link.phase !== "ready") || link.pending.get(requestId) !== agentId) return;
    if (state === "running" || state === "stopping") return;
    try {
      if (state === "unknown") {
        if (original === link) this.send(link, "turn.unknown", { requestId, agentId });
        return;
      }
      this.send(link, "turn.end", { requestId, agentId, state });
      link.pending.delete(requestId);
    } catch { this.drop(link); }
  }
}
