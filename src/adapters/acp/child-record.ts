import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostProcesses, type ProcessPorts } from "./processes.js";

export { hostProcesses, type ProcessPorts };

/**
 * #3731 review, must-fix 5: the ACP child's lifetime across a daemon crash.
 *
 * The child runs in a process group of its own (its pid is the group id), so its tool subprocesses (a running `sleep 20`, a build) are in
 * the same group and are stopped with it. Its pid, start time (the kernel's, in clock ticks since boot) and the host's boot id are kept in
 * the instance directory while it runs. A daemon that was killed (`kill -9`, OOM) cannot stop it; the next start, before it opens or
 * resumes the session, finds the record and:
 *  - nothing of it is alive (or the host rebooted since): the record is dropped;
 *  - its leader is alive with the same start time: verifiably this instance's previous child — the whole group is stopped;
 *  - its leader is dead but processes of its group live on: the group is the leftover (a pid that is a live group's id is never given to a
 *    new process), and it is stopped;
 *  - its leader's pid is alive with another start time: the pid was reused by an unrelated process — not ours, left alone;
 *  - something is alive that cannot be verified (no start time can be read): the start is refused, never risked — two processes on one
 *    session is the failure this prevents.
 */
export const CHILD_RECORD_FILE = "acp-child.json";

export interface ChildRecord {
  readonly v: 1;
  readonly pid: number;
  /** The process's start time as the kernel gives it (/proc/<pid>/stat, field 22), or null where it cannot be read. */
  readonly startTicks: string | null;
  readonly bootId: string | null;
  readonly binary: string;
  readonly recordedAt: number;
}

export class AcpLeftoverError extends Error {
  constructor(message: string) { super(message); this.name = "AcpLeftoverError"; }
}

export function readChildRecord(dir: string): ChildRecord | null {
  try {
    const file = join(dir, CHILD_RECORD_FILE);
    if (!existsSync(file)) return null;
    const r = JSON.parse(readFileSync(file, "utf8")) as Partial<ChildRecord>;
    return r && r.v === 1 && Number.isSafeInteger(r.pid) && r.pid! > 1 && typeof r.binary === "string"
      ? { v: 1, pid: r.pid!, startTicks: typeof r.startTicks === "string" ? r.startTicks : null, bootId: typeof r.bootId === "string" ? r.bootId : null, binary: r.binary, recordedAt: Number(r.recordedAt) || 0 }
      : null;
  } catch { return null; }
}

export function writeChildRecord(dir: string, pid: number, binary: string, ports: ProcessPorts = hostProcesses): ChildRecord {
  const record: ChildRecord = { v: 1, pid, startTicks: ports.startTicks(pid), bootId: ports.bootId(), binary, recordedAt: Date.now() };
  const file = join(dir, CHILD_RECORD_FILE);
  writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  return record;
}

/** Drop the record, but only if it is still the one for `pid` (a newer child's record is never removed by an older one's exit). */
export function clearChildRecord(dir: string, pid?: number): void {
  const now = readChildRecord(dir);
  if (pid !== undefined && now && now.pid !== pid) return;
  try { rmSync(join(dir, CHILD_RECORD_FILE), { force: true }); } catch { /* best effort */ }
}

/** Stop process group `pgid`: SIGTERM, then SIGKILL after `graceMs`. True when nothing of it is left. */
export async function stopGroup(pgid: number, ports: ProcessPorts = hostProcesses, graceMs = 3000): Promise<boolean> {
  // The groups its descendants started (a tool under `setsid`) are found first: once the agent is gone they cannot be traced to it.
  const groups = [pgid, ...ports.descendantGroups(pgid)];
  const alive = () => groups.filter(g => ports.groupAlive(g));
  for (const g of groups) ports.killGroup(g, "SIGTERM");
  for (let waited = 0; waited < graceMs && alive().length; waited += 100) await ports.sleep(100);
  if (alive().length) {
    for (const g of alive()) ports.killGroup(g, "SIGKILL");
    for (let waited = 0; waited < 2000 && alive().length; waited += 100) await ports.sleep(100);
  }
  return !alive().length && !ports.alive(pgid);
}

/**
 * Before a start: deal with what the previous child of this instance left (see the module comment). Resolves with what was done; throws
 * `AcpLeftoverError` when the start must not go ahead.
 */
export async function retireLeftover(dir: string, ports: ProcessPorts = hostProcesses): Promise<"none" | "stopped" | "not-ours"> {
  const record = readChildRecord(dir);
  if (!record) return "none";
  const { pid } = record;
  const leader = ports.alive(pid), group = ports.groupAlive(pid);
  if (!leader && !group) { clearChildRecord(dir); return "none"; }
  const boot = ports.bootId();
  if (record.bootId && boot && record.bootId !== boot) { clearChildRecord(dir); return "not-ours"; }   // the host restarted: that pid is someone else's
  if (leader) {
    const ticks = ports.startTicks(pid);
    if (ticks === null || record.startTicks === null) {
      throw new AcpLeftoverError(`process ${pid} (this instance's previous agent process, recorded in ${CHILD_RECORD_FILE}) is still alive and cannot be verified: the instance is not started, so two agent processes never serve one session. Stop that process, then start the instance again.`);
    }
    if (ticks !== record.startTicks) { clearChildRecord(dir); return "not-ours"; }
  }
  if (!await stopGroup(pid, ports)) {
    throw new AcpLeftoverError(`this instance's previous agent process (group ${pid}) did not stop: the instance is not started, so two agent processes never serve one session.`);
  }
  clearChildRecord(dir);
  return "stopped";
}
