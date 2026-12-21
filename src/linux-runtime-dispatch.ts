/** Dormant Fleet dispatcher. One coordinator owns the pairing store and this
 * journal. Reserve an agent across all machines before sending anything. Never
 * infer a stop from a disconnect, a timeout or a missing target receipt. */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { linuxMachineId } from "./linux-runtime-identity.js";
import { localLabel, type LinuxInventory } from "./linux-runtime-inventory.js";
import type { LinuxExecInput, LinuxText } from "./linux-runtime-exec.js";
import type { LinuxToolChannel, LinuxToolGrant } from "./linux-runtime-tools.js";
import { openLinuxJournal, type LinuxReceipt, type LinuxTurnId } from "./linux-runtime-turns.js";
import { terminalPage, type TerminalCursor, type TerminalPage } from "./linux-runtime-transcript.js";

type End = "completed" | "failed" | "cancelled";
interface Active {
  id: LinuxTurnId;
  accepted: boolean;
  cancelling: boolean;
  next: number;
  bytes: number;
  emit(chunk: LinuxText): void;
  resolve(receipt: LinuxReceipt): void;
  grant?: LinuxToolGrant;
  release?: () => void;
}
interface Link {
  readiness?: boolean;
  terminal?: boolean;
  generation: number;
  current(): boolean;
  send(json: string): void;
  inventory(): LinuxInventory | undefined;
  tools?: LinuxToolChannel;
}
interface Session extends Link {
  ready: boolean;
  live: Map<string, Active>;
  tail?: { requestId: string; agentId: string; sessionId: string; after: number; finish(page?: TerminalPage): void };
  probe?: { requestId: string; finish(ok: boolean): void };
}
const invalid = () => Error("invalid-linux-dispatch");
const exact = (value: object, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

/** Rebuild the outbound payload. Never forward application objects or paths
 * from the Fleet. The target still checks its own account and filesystem. */
function payload(input: LinuxExecInput, inventory: LinuxInventory | undefined) {
  const { agentId, requestId, prompt, model, selection } = input;
  if (!linuxMachineId(requestId) || selection.agentId !== agentId ||
      typeof prompt !== "string" || !prompt.trim() || prompt.length > 24576 || prompt.includes("\0") ||
      (model !== undefined && (typeof model !== "string" || !model.trim() || model.length > 256))) throw invalid();
  return { agentId, requestId, prompt, model, selection: checkedSelection(selection, inventory) };
}

function checkedSelection(selection: LinuxExecInput["selection"], inventory: LinuxInventory | undefined) {
  const { agentId, backend, name, permission = "read-only", workspace } = selection;
  const account = inventory?.accounts.find(a => a.backend === backend && a.name === name);
  if (!linuxMachineId(agentId) || !account || account.status !== "ready" || !localLabel(name) ||
      !(permission === "read-only" || (permission === "workspace-write" && account.writable))) throw invalid();
  if (workspace.kind === "project") {
    const { root, relative } = workspace;
    const project = inventory?.roots.find(r => r.id === root);
    if (!exact(workspace, ["kind", "root", "relative"]) || !project || !localLabel(root) ||
        (permission === "workspace-write" && !project.writable) || typeof relative !== "string" ||
        relative.length > 1024 || /[\\\x00-\x1f\x7f]/.test(relative) ||
        (relative && relative.split("/").some(p => !p || p === "." || p === ".."))) throw invalid();
  } else if (workspace.kind !== "private" || !exact(workspace, ["kind"])) throw invalid();
  return { agentId, backend, name, permission, workspace };
}

export class LinuxDispatch {
  private readonly db;
  private closed = false;
  private readonly sessions = new Map<string, Session>();

  constructor(home: string) {
    const dir = join(home, "runtime-linux-dispatch");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = openLinuxJournal(dir);
    try {
      this.db.exec(`
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS dispatch(
          request TEXT PRIMARY KEY, agent TEXT NOT NULL, machine TEXT NOT NULL,
          cancelling INTEGER NOT NULL DEFAULT 0,
          outcome TEXT CHECK(outcome IN ('completed','failed','cancelled'))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS refusals(
          machine TEXT PRIMARY KEY, count INTEGER NOT NULL, last INTEGER NOT NULL
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS busy_agent ON dispatch(agent) WHERE outcome IS NULL;
      `);
    } catch { this.db.close(); throw invalid(); }
  }

  busy(agentId: string) {
    if (!linuxMachineId(agentId)) throw invalid();
    return !!this.db.prepare("SELECT 1 FROM dispatch WHERE agent=? AND outcome IS NULL").get(agentId);
  }

  receipt(machine: string, id: LinuxTurnId): LinuxReceipt | undefined {
    const row = this.db.prepare("SELECT outcome,cancelling FROM dispatch WHERE machine=? AND agent=? AND request=?")
      .get(machine, id.agentId, id.requestId);
    if (!row) return;
    const session = this.sessions.get(machine);
    const run = session?.live.get(id.requestId);
    return { agentId: id.agentId, requestId: id.requestId,
      state: (row.outcome as End | null) ?? (session?.current() && run?.accepted ? (row.cancelling ? "stopping" : "running") : "unknown") };
  }

  refusals(machine: string) {
    return this.db.prepare("SELECT count,last FROM refusals WHERE machine=?").get(machine);
  }

  attach(machine: string, link: Link) {
    if (this.closed || !linuxMachineId(machine) || !Number.isSafeInteger(link.generation) || link.generation < 1 ||
        !link.current() || this.sessions.has(machine)) throw invalid();
    const session: Session = { ...link, ready: false, live: new Map() };
    const pending = this.db.prepare("SELECT request AS requestId, agent AS agentId FROM dispatch WHERE machine=? AND outcome IS NULL")
      .all(machine);
    const detach = () => this.detach(machine, session);
    this.sessions.set(machine, session);
    try { this.send(session, machine, "turn.sync", { pending }); }
    catch { detach(); throw invalid(); }
    return { detach, receive: (frame: Record<string, unknown>) => {
      if (this.sessions.get(machine) !== session || !session.current()) throw invalid();
      try { this.receive(session, machine, frame); }
      catch {
        // Count against the authenticated peer only. No hostile IDs or reply text on disk.
        this.db.prepare(`INSERT INTO refusals VALUES (?,1,?)
          ON CONFLICT(machine) DO UPDATE SET count=count+1,last=excluded.last`).run(machine, Date.now());
        throw invalid();
      }
    } };
  }

  private detach(machine: string, session: Session) {
    if (this.sessions.get(machine) !== session) return;
    this.sessions.delete(machine);
    session.tail?.finish();
    session.probe?.finish(false);
    for (const run of session.live.values()) {
      run.release?.();
      run.resolve({ ...run.id, state: "unknown" });
    }
    session.live.clear();
  }

  private send(session: Session, machineId: string, type: string, body: object) {
    if (!session.current()) throw invalid();
    session.send(JSON.stringify({ v: 1, type, machineId, generation: session.generation, ...body }));
  }

  /** Pull one page over the existing authenticated link. A retry reads the
   * durable cursor again. This path cannot launch a process or send input. */
  async resumeTerminal(source: TerminalCursor) {
    const { machineId, generation, agentId, sessionId } = source;
    if (!linuxMachineId(machineId) || !linuxMachineId(agentId) || !linuxMachineId(sessionId) ||
        !Number.isSafeInteger(generation) || generation < 1 || !source.current()) throw invalid();
    const session = this.sessions.get(machineId);
    if (!session?.ready || !session.current()) return "offline";
    if (session.generation !== generation) return "stale";
    if (!session.terminal) return "unsupported";
    if (session.tail) return "pending";
    const after = source.cursor(), requestId = randomUUID();
    if (!Number.isSafeInteger(after) || after < 0) throw invalid();
    const page = await new Promise<TerminalPage | undefined>(resolve => {
      const timer = setTimeout(() => finish(), 15_000);
      const finish = (value?: TerminalPage) => {
        clearTimeout(timer);
        if (session.tail?.requestId === requestId) delete session.tail;
        resolve(value);
      };
      session.tail = { requestId, agentId, sessionId, after, finish };
      try { this.send(session, machineId, "turn.tail", { requestId, agentId, sessionId, after }); }
      catch { finish(); }
    });
    if (session !== this.sessions.get(machineId) || !session.current()) return "offline";
    if (!source.current() || source.machineId !== machineId || source.generation !== generation ||
        source.agentId !== agentId || source.sessionId !== sessionId || source.cursor() !== after) return "stale";
    if (!page) return "unknown";
    if ("sequence" in page && source.append(after, page) !== true) return "stale";
    return page.kind;
  }

  canCheck(machine: string, generation: number) {
    const session = this.sessions.get(machine);
    return !!session?.ready && session.readiness === true && session.generation === generation && session.current();
  }

  /** No prompt or turn is dispatched. A check is valid only on this live generation. */
  async check(machine: string, generation: number, selection: LinuxExecInput["selection"]) {
    const session = this.sessions.get(machine);
    if (!session || session.probe || !this.canCheck(machine, generation)) return false;
    const requestId = randomUUID();
    const target = checkedSelection(selection, session.inventory());
    return new Promise<boolean>(resolve => {
      const timer = setTimeout(() => finish(false), 15_000);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        if (session.probe?.requestId === requestId) delete session.probe;
        resolve(ok && this.canCheck(machine, generation));
      };
      session.probe = { requestId, finish };
      try { this.send(session, machine, "turn.check", { requestId, selection: target }); }
      catch { finish(false); }
    });
  }

  start(machine: string, generation: number, input: LinuxExecInput, emit: Active["emit"], grant?: LinuxToolGrant) {
    const session = this.sessions.get(machine);
    if (!session?.ready || !session.current() || generation !== session.generation ||
        (grant && (!session.tools || grant.signal.aborted))) throw invalid();
    const body = payload(structuredClone(input), session.inventory());
    const { agentId, requestId } = body;
    const reserve = this.db.prepare(`INSERT INTO dispatch(request,agent,machine)
      SELECT ?,?,? WHERE (SELECT count(*) FROM dispatch WHERE machine=? AND outcome IS NULL)<32
      ON CONFLICT DO NOTHING`);
    if (!reserve.run(requestId, agentId, machine, machine).changes) throw invalid();
    return new Promise<LinuxReceipt>(resolve => {
      const id = { agentId, requestId };
      session.live.set(requestId, { id, emit, resolve, accepted: false, cancelling: false, next: 1, bytes: 0,
        grant: grant && { ...grant, tools: [...grant.tools] } });
      try { this.send(session, machine, "turn.start", { input: body }); }
      catch {
        session.live.delete(requestId);
        resolve({ ...id, state: "unknown" });
      }
    });
  }

  cancel(machine: string, id: LinuxTurnId) {
    const { requestId, agentId } = id;
    if (!this.db.prepare("UPDATE dispatch SET cancelling=1 WHERE machine=? AND request=? AND agent=? AND outcome IS NULL")
      .run(machine, requestId, agentId).changes) throw invalid();
    const session = this.sessions.get(machine);
    const run = session?.live.get(requestId);
    if (run) { run.cancelling = true; run.grant = undefined; run.release?.(); }
    if (session?.ready) this.send(session, machine, "turn.cancel", { requestId, agentId });
  }

  private receive(session: Session, machine: string, frame: Record<string, unknown>) {
    const common = ["v", "type", "machineId", "generation"];
    if (frame.v !== 1 || frame.machineId !== machine || frame.generation !== session.generation) throw invalid();
    if (frame.type === "turn.tail.result" && session.ready && session.terminal) {
      const tail = session.tail;
      if (!exact(frame, [...common, "requestId", "agentId", "sessionId", "after", "page"])) throw invalid();
      if (!tail || frame.requestId !== tail.requestId) return; // Late or duplicate response.
      if (frame.agentId !== tail.agentId || frame.sessionId !== tail.sessionId || frame.after !== tail.after)
        throw invalid();
      tail.finish(terminalPage(frame.page, tail.after));
      return;
    }
    if (frame.type === "turn.checked" && session.readiness && session.ready &&
        exact(frame, [...common, "requestId", "ok"]) && linuxMachineId(frame.requestId) && typeof frame.ok === "boolean") {
      // A late answer after timeout cannot satisfy a later request.
      if (session.probe?.requestId === frame.requestId) session.probe.finish(frame.ok);
      return;
    }
    if (frame.type === "turn.ready") {
      if (session.ready || !exact(frame, common)) throw invalid();
      session.ready = true;
      for (const row of this.db.prepare("SELECT request AS requestId, agent AS agentId FROM dispatch WHERE machine=? AND outcome IS NULL AND cancelling=1").all(machine))
        this.send(session, machine, "turn.cancel", row);
      return;
    }
    const { requestId, agentId, type } = frame;
    const keys = [...common, "agentId", "requestId"];
    if (!linuxMachineId(requestId) || !linuxMachineId(agentId)) throw invalid();
    const run = session.live.get(requestId);
    if (type === "turn.unknown") {
      if (!run || run.id.agentId !== agentId || !exact(frame, keys)) throw invalid();
      session.live.delete(requestId);
      run.release?.();
      run.resolve({ requestId, agentId, state: "unknown" });
      return;
    }
    if (type === "turn.end") {
      const state = frame.state;
      if ((run && !run.accepted) || !exact(frame, [...keys, "state"]) || !(state === "completed" || state === "cancelled" || state === "failed"))
        throw invalid();
      const updated = this.db.prepare("UPDATE dispatch SET outcome=? WHERE machine=? AND request=? AND agent=? AND outcome IS NULL")
        .run(state, machine, requestId, agentId);
      if (!updated.changes) throw invalid();
      session.live.delete(requestId);
      run?.release?.();
      run?.resolve({ requestId, agentId, state });
      return;
    }
    if (!session.ready || !run || run.id.agentId !== agentId) throw invalid();
    if (type === "turn.accepted" && !run.accepted && exact(frame, keys)) {
      if (run.grant) run.release = session.tools!.bind({ machineId: machine, generation: session.generation, ...run.id }, run.grant);
      run.accepted = true;
      return;
    }
    const { text, sequence } = frame;
    if (type !== "turn.text" || !run.accepted || !exact(frame, [...keys, "sequence", "text"]) ||
        sequence !== run.next || typeof text !== "string" || !text ||
        (run.bytes += Buffer.byteLength(text)) > 8 * 1024 * 1024) throw invalid();
    run.next++;
    if (!run.cancelling) run.emit({ ...run.id, generation: session.generation, sequence, text });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const [machine, session] of this.sessions) this.detach(machine, session);
    this.db.close();
  }
}
