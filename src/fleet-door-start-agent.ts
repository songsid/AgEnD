/**
 * M-4349 (#5072): the Fleet door's `start_agent` tool. One operation starts at most one new agent and queues at most one
 * first task, across retries and crashes (design docs/design/5072-door-start-agent.md §5). Authority is the door's
 * existing `send_message` authority: a live call carries its own check; the startup reconcile rebuilds it from the
 * row's token id.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { FleetDoorOperation, FleetDoorOperationStore, FleetDoorCreateSpec } from "./fleet-door-operations.js";

export const START_AGENT_CONTEXT_MAX_BYTES = 65_536;

const BACKENDS = ["claude-code", "codex", "opencode", "kiro-cli", "antigravity", "grok", "muse"] as const;

/** A topic title: no control characters or line breaks, no mentions, and more than spaces and punctuation. */
const agentName = z.string().min(1).max(40).refine(v => v.trim() === v && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v)
  && !/@|<[@#!&]/.test(v) && /[\p{L}\p{N}]/u.test(v), "name: use letters or numbers, without mentions or line breaks");

export const startAgentSchema = z.strictObject({
  operation_id: z.uuid().describe("Make one per confirmed handoff and reuse it on every retry of that handoff."),
  name: agentName.describe("The new agent's name, 1-40 characters. Its id is derived from it."),
  context: z.string().min(1).refine(v => Buffer.byteLength(v, "utf8") <= START_AGENT_CONTEXT_MAX_BYTES && v.trim().length > 0,
    "context: 1 to 65,536 bytes of text").describe("The content the person confirmed, exactly as they previewed it. It becomes the new agent's first task."),
  description: z.string().min(1).max(200).refine(v => !/[\u0000-\u001f\u007f]/.test(v)).optional()
    .describe("A short description of the agent. Default: where it came from."),
  backend: z.enum(BACKENDS).optional().describe("The agent's CLI. Default: this Fleet's default backend."),
});
export type StartAgentInput = z.infer<typeof startAgentSchema>;

export const START_AGENT_DESCRIPTION = "Start a new agent in this Fleet and give it the content the person confirmed as its first task. "
  + "Use it only after the person has seen exactly what will be sent and agreed. It starts a new agent; it does not continue this chat's session. "
  + "The new agent gets this Fleet's default tools (never more than worker): tell the person, and that they can change them in Settings. "
  + "Reuse the same operation_id when you retry.";

export type StartAgentTask = "queued" | "delivered" | "failed" | "uncertain";
export interface StartAgentResult {
  operation_id: string;
  state: "started" | "in_progress" | "refused" | "uncertain";
  agent?: string;
  task?: StartAgentTask;
  message: string;
}

/** Who the door call speaks for: the person's label and the door's attribution. */
export interface StartAgentCaller {
  tokenId: string;
  person: string;
  via: { user: string; userId: string; source: string };
}

export interface StartAgentDeps {
  store: FleetDoorOperationStore;
  /** The door's authority for a token, rebuilt from its id (the reconcile has no caller). */
  authority(tokenId: string): boolean;
  instances(): Record<string, { door_operation?: string }>;
  /** True when an id may not be handed out: General's name, or an instance's leftover folder. */
  reservedId(id: string): boolean;
  slug(name: string): string;
  workspaceFor(id: string): string;
  /** The tool_set Settings' New agent would give, never `full`. */
  defaultToolSet(): string;
  /**
   * Step 2: handleCreate with this exact id; it refuses, never renames, when the id is taken. It writes `marker` on the
   * instance and asks `current` again right before the config write.
   */
  create(agent: string, spec: FleetDoorCreateSpec, marker: string, current: () => boolean): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The first task's outbox admission for a reserved operation (target: the reserved id). */
  taskFor(agent: string, caller: StartAgentCaller, operationId: string, context: string): Record<string, unknown>;
  taskState(deliveryId: string): string | undefined;
  /** Kicks the outbox pump after a task is admitted. */
  pump(): void;
  audit(entry: { tokenId: string; operationId: string; state: string; agent: string; reason: string; person: string }): void;
}

const ACTIVE = new Set(["queued", "retry_wait", "delivering", "submission_started", "reconciliation_pending"]);
const REFUSALS: Record<string, string> = {
  name_taken: "That name is already used by an agent in this Fleet. Start a new handoff with another name.",
  authority_ended: "This connection is no longer allowed to start agents in this Fleet.",
};
export const STARTED_TASK_NOT_SENT = "The agent was started, but its first task wasn't sent because this connection is no longer allowed.";
export const HANDOFF_BUSY = "Another handoff is still starting. Try again when it finishes.";
export const HANDOFF_MISMATCH = "This operation_id belongs to a different handoff.";
export const HANDOFF_TOKEN_FULL = "This token has started as many agents as one token can. Create a new token in Settings › Access & security › Muse access.";
export const HANDOFF_UNCERTAIN = "The Fleet couldn't confirm this handoff. Check the Fleet's agent list before trying again with a new operation.";
export const HUB_ROOM_NEXT = "To add it to a Hub room, share the agent from Settings › Hub, then ask the room's manager to request it. You'll be asked to accept.";

/**
 * The tool_set of a door-started agent: what an ordinary web create gets (defaults.tool_set, else worker), except that a
 * broad default becomes worker. The default is the person's setting; the door is a token with no caller profile to cap
 * against. The threat: an App, possibly steered by its own prompt, creating a full-tool agent with no confirmation
 * (design §3, Fable and the leader).
 */
export function doorCreateToolSet(defaultsToolSet: unknown): string {
  return defaultsToolSet === "standard" || defaultsToolSet === "worker" || defaultsToolSet === "minimal" ? defaultsToolSet : "worker";
}

export function startAgentImage(input: StartAgentInput): string {
  return createHash("sha256").update(JSON.stringify([input.name, input.context, input.description ?? null, input.backend ?? null])).digest("hex");
}

export function startAgentFirstTask(person: string, context: string): string {
  return `[Handed over from an AI App by ${person}. You are a new agent: this is not a continuation of that App's session.]\n\n${context}`;
}

export class FleetDoorStartAgent {
  /** One handoff at a time per token, in this process. The row, not the lock, is the truth after a restart. */
  private readonly running = new Map<string, string>();

  constructor(private readonly deps: StartAgentDeps) {}

  /** A live door call. `current` is that call's own authority, checked before each step that changes something. */
  async start(caller: StartAgentCaller, raw: unknown, current: () => boolean): Promise<StartAgentResult> {
    const input = startAgentSchema.parse(raw);
    const image = startAgentImage(input);
    const busy = this.running.get(caller.tokenId);
    let row: FleetDoorOperation;
    try {
      // The stored image first: a mismatched retry is refused even while its operation is still starting (#5089 review).
      const found = this.deps.store.get(caller.tokenId, input.operation_id);
      if (found) {
        if (found.image !== image) throw new HandoffError(HANDOFF_MISMATCH);
        if (found.state !== "reserved") return this.report(found);
      }
      if (busy === input.operation_id) return { operation_id: input.operation_id, state: "in_progress", message: "This handoff is still starting. Check again shortly." };
      if (busy !== undefined) throw new HandoffError(HANDOFF_BUSY);
      if (found) row = found;   // a reserved row: advance settles it, checking authority itself
      else if (!current()) return this.refusedBeforeReserve(input.operation_id);
      else {
        const spec: FleetDoorCreateSpec = { name: input.name, description: input.description ?? `Started from an AI App by ${caller.person}.`,
          ...(input.backend ? { backend: input.backend } : {}), tool_set: this.deps.defaultToolSet() };
        const reserved = this.deps.store.reserve({ tokenId: caller.tokenId, operationId: input.operation_id, image, create: spec, person: caller.person,
          pickAgent: elsewhere => {
            const instances = this.deps.instances(), base = this.deps.slug(input.name);
            const taken = (id: string) => this.deps.reservedId(id) || Object.hasOwn(instances, id) || elsewhere(id);
            let agent = base;
            for (let n = 2; taken(agent); n++) agent = `${base}-${n}`;
            return { agent, workspace: this.deps.workspaceFor(agent), task: this.deps.taskFor(agent, caller, input.operation_id, input.context) };
          } });
        if ("full" in reserved) throw new HandoffError(HANDOFF_TOKEN_FULL);
        if ("existing" in reserved) {   // a concurrent first call won the reserve
          if (reserved.existing.image !== image) throw new HandoffError(HANDOFF_MISMATCH);
          return this.report(reserved.existing);
        }
        row = reserved.reserved;
      }
    } catch (err) {
      if (err instanceof HandoffError || err instanceof z.ZodError) throw err;
      return { operation_id: input.operation_id, state: "uncertain", message: HANDOFF_UNCERTAIN };
    }
    return this.locked(caller.tokenId, row.operationId, () => this.advance(row, current));
  }

  /** At startup: settle every reserved operation, each with authority rebuilt from its token id. */
  async reconcile(): Promise<void> {
    for (const row of this.deps.store.reserved()) {
      if (this.running.has(row.tokenId)) continue;
      try {
        await this.locked(row.tokenId, row.operationId, () => this.advance(row, () => this.deps.authority(row.tokenId), "reconcile"));
      } catch { /* the row stays reserved; the next retry or startup settles it */ }
    }
  }

  private async locked<T>(tokenId: string, operationId: string, run: () => Promise<T>): Promise<T> {
    this.running.set(tokenId, operationId);
    try { return await run(); } finally { if (this.running.get(tokenId) === operationId) this.running.delete(tokenId); }
  }

  /** From `reserved` to final (§5.3), for a first call, a retry and the reconcile alike. */
  private async advance(row: FleetDoorOperation, authority: () => boolean, via = "call"): Promise<StartAgentResult> {
    const { store } = this.deps;
    try {
      if (this.deps.instances()[row.agent]) return this.final(this.settleSuccess(row, authority), via);
      if (!authority()) return this.final(store.settleRefused(row.tokenId, row.operationId, "authority_ended"), via);
      const made = await this.deps.create(row.agent, row.create, operationMarker(row), authority);
      // A refused create is final (name_taken, authority_ended or the create's own reason).
      if (!made.ok) return this.final(store.settleRefused(row.tokenId, row.operationId, made.reason), via);
      return this.final(this.settleSuccess(row, authority), via);
    } catch {
      return { operation_id: row.operationId, state: "uncertain", message: HANDOFF_UNCERTAIN };
    }
  }

  /**
   * Step 3. The agent under the reserved id must be the one this operation made (its door_operation marker, written with
   * the config): a same-name replacement, however alike, is someone else's and gets no task. Authority is checked
   * synchronously, with no await before the transaction.
   */
  private settleSuccess(row: FleetDoorOperation, authority: () => boolean): FleetDoorOperation {
    if (this.deps.instances()[row.agent]?.door_operation !== operationMarker(row)) {
      return this.deps.store.settleRefused(row.tokenId, row.operationId, "name_taken");
    }
    const allowed = authority();
    const settled = this.deps.store.settleCreated(row.tokenId, row.operationId, allowed, allowed ? null : "authority_ended");
    if (settled.deliveryId) this.deps.pump();
    return settled;
  }

  private final(row: FleetDoorOperation, via: string): StartAgentResult {
    try { this.deps.audit({ tokenId: row.tokenId, operationId: row.operationId, state: via === "reconcile" ? `${row.state} (reconcile)` : row.state,
      agent: row.agent, reason: row.reason ?? "", person: row.person }); } catch { /* the audit never blocks the result */ }
    return this.report(row);
  }

  private refusedBeforeReserve(operationId: string): StartAgentResult {
    return { operation_id: operationId, state: "refused", message: REFUSALS.authority_ended! };
  }

  report(row: FleetDoorOperation): StartAgentResult {
    if (row.state === "refused") {
      return { operation_id: row.operationId, state: "refused",
        message: REFUSALS[row.reason ?? ""] ?? `The Fleet couldn't start the agent: ${row.reason ?? "unknown reason"}` };
    }
    if (row.state === "reserved") return { operation_id: row.operationId, state: "in_progress", agent: row.agent, message: "This handoff is still starting. Check again shortly." };
    let task: StartAgentTask = "failed";
    if (row.deliveryId) {
      const state = this.deps.taskState(row.deliveryId);
      task = state === undefined ? "uncertain" : ACTIVE.has(state) ? "queued" : state === "delivered" ? "delivered" : state === "uncertain" ? "uncertain" : "failed";
    }
    const message = !row.deliveryId ? STARTED_TASK_NOT_SENT : `Started ${row.create.name}. Its first task is ${task}. ${HUB_ROOM_NEXT}`;
    return { operation_id: row.operationId, state: "started", agent: row.agent, task, message };
  }
}

export class HandoffError extends Error {}

/** The door_operation marker an operation writes on the agent it makes. */
export function operationMarker(row: { tokenId: string; operationId: string }): string {
  return `${row.tokenId}:${row.operationId}`;
}
