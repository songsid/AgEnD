/** Target-side turn receipts. No worker is started by importing this module.
 * The owner supplies a private pairing directory and the authenticated machine
 * identity. No prompts, output, paths or account details go in the journal. */
import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { linuxMachineId } from "./linux-runtime-identity.js";

export interface LinuxTurnId { requestId: string; agentId: string }
type End = "completed" | "cancelled" | "failed";
type State = End | "running" | "stopping" | "unknown";
export interface LinuxReceipt extends LinuxTurnId { state: State }
interface Active {
  agentId: string;
  controller: AbortController;
  persistent: boolean;
}
const invalid = () => Error("invalid-turn");
const unavailable = () => Error("turn-store-unavailable");

function checked(input: LinuxTurnId): LinuxTurnId {
  if (!linuxMachineId(input.requestId) || !linuxMachineId(input.agentId)) throw invalid();
  return { requestId: input.requestId, agentId: input.agentId };
}

/** The Fleet journal and target receipts use separate files and schemas. */
export function openLinuxJournal(dir: string, id?: string) {
  if ((id !== undefined && !linuxMachineId(id)) || process.platform !== "linux") throw invalid();
  const parent = lstatSync(dir);
  if (!parent.isDirectory() || realpathSync.native(dir) !== dir || parent.uid !== process.getuid?.()
    || (parent.mode & 0o077)) throw unavailable();
  const file = join(dir, id === undefined ? "dispatch.sqlite" : "turns-" + id + ".sqlite");
  try { closeSync(openSync(file, "wx", 0o600)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw unavailable(); }
  const st = lstatSync(file);
  if (!st.isFile() || st.nlink !== 1 || st.uid !== parent.uid || (st.mode & 0o077)) throw unavailable();
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
  if (!sqlite) throw unavailable();
  return new sqlite.DatabaseSync(file);
}

export function openLinuxTurnJournal(dir: string, id: string) {
  if (!linuxMachineId(id)) throw invalid();
  const db = openLinuxJournal(dir, id);
  try {
    db.exec(`
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS connection (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), generation INTEGER NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO connection VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS receipt (
        request TEXT PRIMARY KEY, agent TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('unknown','completed','cancelled','failed'))
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_live_turn ON receipt(agent) WHERE state='unknown';
    `);
    return db;
  } catch { db.close(); throw unavailable(); }
}

/** A runner resolves only after the child is known to have stopped. A thrown
 * error is deliberately ambiguous and requires explicit recovery. */
export type LinuxRunner = (signal: AbortSignal) => Promise<End>;

export class LinuxTurns {
  private readonly db: DatabaseSync;
  private readonly active = new Map<string, Active>();
  private generation = 0;
  private reconciled = false;

  constructor(private readonly dir: string, private readonly machineId: string) {
    try { this.db = openLinuxTurnJournal(dir, machineId); }
    catch { throw unavailable(); }
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = operation();
      this.db.exec("COMMIT");
      return value;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Called on each authenticated welcome. A fresh worker cannot claim to
   * know whether an old process exited, even if the previous socket closed. */
  connect(machineId: string, generation: number) {
    if (machineId !== this.machineId || !Number.isSafeInteger(generation) || generation < 1) throw invalid();
    const result = this.db.prepare("UPDATE connection SET generation=? WHERE generation<?").run(generation, generation);
    if (result.changes !== 1) throw invalid();
    if (this.generation) this.disconnect(this.generation);
    this.generation = generation;
    this.reconciled = false;
  }

  private current(generation: number) {
    if (!generation || generation !== this.generation ||
      this.db.prepare("SELECT generation FROM connection").get()?.generation !== generation) throw invalid();
  }

  /** Recheck after asynchronous preflight and before forwarding output. */
  connected(machineId: string, generation: number): boolean {
    if (machineId !== this.machineId || !this.reconciled) return false;
    try { this.current(generation); return true; }
    catch { return false; }
  }

  /** Loss of the connection requests cancellation, never a confirmed stop. */
  disconnect(generation: number) {
    if (generation !== this.generation) return;
    this.generation = 0;
    this.reconciled = false;
    // A terminal loses its writer on disconnect, not its child.
    for (const run of this.active.values()) if (!run.persistent) run.controller.abort();
  }

  private receipt(id: LinuxTurnId): LinuxReceipt | undefined {
    const row = this.db.prepare("SELECT agent,state FROM receipt WHERE request=?").get(id.requestId);
    if (!row) return;
    if (row.agent !== id.agentId) throw invalid();
    const run = this.active.get(id.requestId);
    const state = run ? (run.controller.signal.aborted ? "stopping" : "running") : row.state as State;
    return { ...id, state };
  }

  /** Include the Fleet's unresolved IDs even if a completion was committed
   * before the connection dropped. Absence is never an instruction to run. */
  reconcile(generation: number, requested: LinuxTurnId[]) {
    this.current(generation);
    if (!Array.isArray(requested) || requested.length > 128) throw invalid();
    const rows = this.db.prepare("SELECT request,agent FROM receipt WHERE state='unknown'").all();
    const ids = rows.map(row => checked({ requestId: row.request as string, agentId: row.agent as string }));
    const receipts = new Map<string, LinuxReceipt>();
    for (const id of [...ids, ...requested.map(checked)]) {
      const value = this.receipt(id);
      if (value) receipts.set(id.requestId, value);
    }
    this.reconciled = true;
    return [...receipts.values()];
  }

  /** Commit the replay fence before invoking the adapter, even if its first
   * action throws. No automatic eviction of old IDs. */
  start(generation: number, input: LinuxTurnId, runner: LinuxRunner): Promise<LinuxReceipt> {
    return this.admit(generation, input, runner, false);
  }

  startTerminal(generation: number, input: LinuxTurnId, runner: LinuxRunner) {
    this.db.exec(`CREATE TABLE IF NOT EXISTS terminal_input (
      id TEXT PRIMARY KEY, session TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('unknown','written'))
    ) STRICT`);
    return this.admit(generation, input, runner, true);
  }

  /** Also used by the injected switch host. A crash or disconnect is not an exit. */
  busy(agentId: string) {
    if (!linuxMachineId(agentId)) throw invalid();
    return !!this.db.prepare("SELECT 1 FROM receipt WHERE agent=? AND state='unknown'").get(agentId);
  }

  private admit(generation: number, input: LinuxTurnId, runner: LinuxRunner, persistent: boolean) {
    const id = checked(input);
    this.transaction(() => {
      this.current(generation);
      // The handoff holds the same SQLite writer lock. If its supervisor
      // dies mid-trial, the durable marker still fences new admissions.
      try {
        if (!lstatSync(this.dir + ".lock").isDirectory()) throw unavailable();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (!this.reconciled || this.receipt(id)) throw invalid();
      const unresolved = this.db.prepare("SELECT request,agent FROM receipt WHERE state='unknown'").all();
      if (unresolved.length >= 128 || unresolved.some(row =>
        row.agent === id.agentId || !this.active.has(row.request as string))) throw invalid();
      this.db.prepare("INSERT INTO receipt VALUES (?,?,'unknown')").run(id.requestId, id.agentId);
    });
    const controller = new AbortController();
    this.active.set(id.requestId, { agentId: id.agentId, controller, persistent });
    return this.run(id, controller, runner);
  }

  /** Reserve durably before touching the PTY. A crash in either direction
   * leaves an unknown result, never permission to write the bytes again. */
  terminalWrite(generation: number, session: LinuxTurnId, inputId: string, write: () => void) {
    const { requestId, agentId } = checked(session);
    if (!linuxMachineId(inputId)) throw invalid();
    const check = () => {
      this.current(generation);
      const active = this.active.get(requestId);
      if (!this.reconciled || !active?.persistent || active.controller.signal.aborted ||
          active.agentId !== agentId || this.receiptState(requestId, agentId) !== "unknown") throw invalid();
    };
    this.transaction(() => {
      check();
      if (this.db.prepare("SELECT 1 FROM terminal_input WHERE id=?").get(inputId)) throw invalid();
      this.db.prepare("INSERT INTO terminal_input VALUES (?,?,'unknown')").run(inputId, requestId);
    });
    try {
      // Serialize the synchronous write with generation changes and recovery.
      this.transaction(() => {
        check();
        write();
        this.db.prepare("UPDATE terminal_input SET state='written' WHERE id=?").run(inputId);
      });
      return "written" as const;
    } catch { return "unknown" as const; }
  }

  private receiptState(request: string, agent: string) {
    return this.db.prepare("SELECT state FROM receipt WHERE request=? AND agent=?").get(request, agent)?.state;
  }

  terminalUnknown(generation: number, session: LinuxTurnId): string[] {
    this.current(generation);
    const id = checked(session);
    if (!this.reconciled || !this.receiptState(id.requestId, id.agentId)) throw invalid();
    return this.db.prepare("SELECT id FROM terminal_input WHERE session=? AND state='unknown'")
      .all(id.requestId).map(row => row.id as string);
  }

  private async run(id: LinuxTurnId, controller: AbortController, runner: LinuxRunner): Promise<LinuxReceipt> {
    try {
      const state = await runner(controller.signal);
      if (state !== "completed" && state !== "failed" && state !== "cancelled") throw invalid();
      const result = this.db.prepare("UPDATE receipt SET state=? WHERE request=? AND agent=? AND state='unknown'")
        .run(state, id.requestId, id.agentId);
      if (result.changes !== 1) {
        // Another worker may already have recorded owner-confirmed recovery.
        // The late adapter must neither replace nor contradict that result.
        const saved = this.db.prepare("SELECT state FROM receipt WHERE request=? AND agent=?")
          .get(id.requestId, id.agentId);
        if (saved?.state !== "failed") throw invalid();
        return { ...id, state: "failed" };
      }
      return { ...id, state };
    } catch { return { ...id, state: "unknown" }; }
    finally { this.active.delete(id.requestId); }
  }

  cancel(generation: number, input: LinuxTurnId) {
    this.current(generation);
    const id = checked(input);
    const run = this.active.get(id.requestId);
    if (!run || run.agentId !== id.agentId) throw invalid();
    run.controller.abort();
  }

  /** Only after independent stop confirmation by the owner. Also tombstone a
   * lost submission that may never have reached this worker. */
  recover(generation: number, input: LinuxTurnId, confirmedStopped: boolean) {
    const id = checked(input);
    this.transaction(() => {
      this.current(generation);
      if (!this.reconciled || confirmedStopped !== true || this.active.has(id.requestId)) throw invalid();
      const previous = this.receipt(id);
      if (previous && previous.state !== "unknown") throw invalid();
      this.db.prepare("INSERT INTO receipt VALUES (?,?,'failed') ON CONFLICT(request) DO UPDATE SET state='failed'")
        .run(id.requestId, id.agentId);
    });
  }

  close() {
    if (this.active.size) throw invalid();
    this.generation = 0;
    this.db.close();
  }
}
