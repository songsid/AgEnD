/**
 * M-4349 (#5072, design docs/design/5072-door-start-agent.md §5): the durable record of a Fleet door `start_agent`
 * operation. It lives in delivery-outbox.db so that the settle (the operation's final state and its first task's
 * admission to `deliveries`) commits in one transaction. No `deliveries` row exists before the agent does: the task's
 * payload waits in this row while it is `reserved` and is cleared at the settle.
 */
import type Database from "better-sqlite3";

export type FleetDoorOperationState = "reserved" | "created" | "refused";

export interface FleetDoorCreateSpec {
  /** The display name the App gave. */
  name: string;
  description: string;
  backend?: string;
  tool_set: string;
}

export interface FleetDoorOperation {
  tokenId: string;
  operationId: string;
  image: string;
  state: FleetDoorOperationState;
  /** The new agent's id, fixed at the reserve. */
  agent: string;
  workspace: string;
  create: FleetDoorCreateSpec;
  /** The first task's outbox admission payload, while reserved. */
  task: Record<string, unknown> | null;
  deliveryId: string | null;
  reason: string | null;
  person: string;
  createdAt: string;
  updatedAt: string;
}

interface Row {
  token_id: string; operation_id: string; image: string; state: FleetDoorOperationState; agent: string; workspace: string;
  create_json: string; task_json: string | null; delivery_id: string | null; reason: string | null; person: string;
  created_at: string; updated_at: string;
}

const mapRow = (r: Row): FleetDoorOperation => ({
  tokenId: r.token_id, operationId: r.operation_id, image: r.image, state: r.state, agent: r.agent, workspace: r.workspace,
  create: JSON.parse(r.create_json) as FleetDoorCreateSpec, task: r.task_json === null ? null : JSON.parse(r.task_json) as Record<string, unknown>,
  deliveryId: r.delivery_id, reason: r.reason, person: r.person, createdAt: r.created_at, updatedAt: r.updated_at,
});


export interface FleetDoorReserveInput {
  tokenId: string;
  operationId: string;
  image: string;
  create: FleetDoorCreateSpec;
  person: string;
  /**
   * Picks the agent id inside the reserve's transaction (`reservedElsewhere`: another reserved row holds that id) and
   * builds the first task's admission for it, so the row is written with its task in the same transaction.
   */
  pickAgent(reservedElsewhere: (id: string) => boolean): { agent: string; workspace: string; task: Record<string, unknown> };
}

/** A token's lifetime handoffs: each one is a person-confirmed new agent, so this is far past real use. */
export const FLEET_DOOR_OPERATIONS_PER_TOKEN = 1000;

export class FleetDoorOperationStore {
  constructor(
    private readonly db: Database.Database,
    /** The outbox's own admission, run inside the settle's transaction (better-sqlite3 nests it as a savepoint). */
    private readonly admit: (payload: Record<string, unknown>) => { deliveryId: string },
    private readonly now: () => number = Date.now,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS fleet_door_operations (
      token_id TEXT NOT NULL, operation_id TEXT NOT NULL, image TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('reserved','created','refused')),
      agent TEXT NOT NULL, workspace TEXT NOT NULL, create_json TEXT NOT NULL, task_json TEXT,
      delivery_id TEXT, reason TEXT, person TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (token_id, operation_id));
      CREATE INDEX IF NOT EXISTS fleet_door_operations_state ON fleet_door_operations(state, agent);`);
  }

  get(tokenId: string, operationId: string): FleetDoorOperation | undefined {
    const row = this.db.prepare("SELECT * FROM fleet_door_operations WHERE token_id=? AND operation_id=?").get(tokenId, operationId) as Row | undefined;
    return row ? mapRow(row) : undefined;
  }

  /** Every operation still `reserved`, oldest first: the startup reconcile settles each. */
  reserved(): FleetDoorOperation[] {
    return (this.db.prepare("SELECT * FROM fleet_door_operations WHERE state='reserved' ORDER BY created_at").all() as Row[]).map(mapRow);
  }

  /**
   * Step 1: check and reserve, in one transaction. An existing row is returned as it is (the caller compares the image);
   * otherwise the agent id is chosen and the operation written as `reserved` with the task's payload.
   */
  reserve(input: FleetDoorReserveInput): { existing: FleetDoorOperation } | { reserved: FleetDoorOperation } | { full: true } {
    return this.db.transaction(() => {
      const existing = this.get(input.tokenId, input.operationId);
      if (existing) return { existing };
      // The replay fence never shrinks for a live token, so a token holds at most this many operations: past it, new
      // handoffs are refused rather than old rows pruned (#5089 review).
      const count = (this.db.prepare("SELECT COUNT(*) AS n FROM fleet_door_operations WHERE token_id=?").get(input.tokenId) as { n: number }).n;
      if (count >= FLEET_DOOR_OPERATIONS_PER_TOKEN) return { full: true as const };
      const held = this.db.prepare("SELECT 1 FROM fleet_door_operations WHERE state='reserved' AND agent=? LIMIT 1");
      const { agent, workspace, task } = input.pickAgent(id => held.get(id) !== undefined);
      const at = new Date(this.now()).toISOString();
      this.db.prepare(`INSERT INTO fleet_door_operations (token_id, operation_id, image, state, agent, workspace, create_json, task_json,
        delivery_id, reason, person, created_at, updated_at) VALUES (?,?,?,'reserved',?,?,?,?,NULL,NULL,?,?,?)`)
        .run(input.tokenId, input.operationId, input.image, agent, workspace, JSON.stringify(input.create), JSON.stringify(task),
          input.person, at, at);
      return { reserved: this.get(input.tokenId, input.operationId)! };
    })();
  }

  /**
   * Step 3, success: the operation becomes `created` and, when `queueTask`, its first task is admitted to the outbox in
   * the same transaction. The payload is cleared either way. Only a `reserved` row settles; a settled one is returned.
   */
  settleCreated(tokenId: string, operationId: string, queueTask: boolean, reason: string | null = null): FleetDoorOperation {
    return this.db.transaction(() => {
      const row = this.get(tokenId, operationId);
      if (!row) throw new Error("fleet door operation not found");
      if (row.state !== "reserved") return row;
      const deliveryId = queueTask && row.task ? this.admit(row.task).deliveryId : null;
      this.db.prepare("UPDATE fleet_door_operations SET state='created', task_json=NULL, delivery_id=?, reason=?, updated_at=? WHERE token_id=? AND operation_id=? AND state='reserved'")
        .run(deliveryId, deliveryId ? null : reason, new Date(this.now()).toISOString(), tokenId, operationId);
      return this.get(tokenId, operationId)!;
    })();
  }

  /** Step 3, refusal: final. Nothing was ever queued; the payload is cleared. */
  settleRefused(tokenId: string, operationId: string, reason: string): FleetDoorOperation {
    return this.db.transaction(() => {
      const row = this.get(tokenId, operationId);
      if (!row) throw new Error("fleet door operation not found");
      if (row.state !== "reserved") return row;
      this.db.prepare("UPDATE fleet_door_operations SET state='refused', task_json=NULL, reason=?, updated_at=? WHERE token_id=? AND operation_id=? AND state='reserved'")
        .run(reason, new Date(this.now()).toISOString(), tokenId, operationId);
      return this.get(tokenId, operationId)!;
    })();
  }

  /**
   * A final row is the replay fence for its operation_id: kept as long as its token can still call (#5089 review), so a
   * late retry always finds it and never starts a second agent. Only a token that no longer exists or is revoked loses
   * its rows; it can never call again. A row holds no context once settled, and each one stands for an agent started.
   */
  prune(liveTokenIds: ReadonlySet<string>): number {
    return this.db.transaction(() => {
      let removed = 0;
      const del = this.db.prepare("DELETE FROM fleet_door_operations WHERE token_id=? AND state<>'reserved'");
      const tokens = this.db.prepare("SELECT DISTINCT token_id FROM fleet_door_operations WHERE state<>'reserved'").all() as Array<{ token_id: string }>;
      for (const { token_id } of tokens) if (!liveTokenIds.has(token_id)) removed += del.run(token_id).changes;
      return removed;
    })();
  }
}
