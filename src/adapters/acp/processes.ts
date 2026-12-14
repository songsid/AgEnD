import { readdirSync, readFileSync } from "node:fs";

/**
 * The process-table operations the ACP client needs to stop its child together with what the child started. The child runs in a process
 * group of its own (its pid is the group id), so its tool subprocesses (a running `sleep 20`, a build) are in that group and stop with it.
 */

/** The ports a test replaces (the process table, signals, the clock). */
export interface ProcessPorts {
  startTicks(pid: number): string | null;
  bootId(): string | null;
  alive(pid: number): boolean;
  groupAlive(pgid: number): boolean;
  killGroup(pgid: number, signal: NodeJS.Signals): void;
  /**
   * The process groups of `pid`'s descendants other than its own. A CLI may start a tool in a session of its own (grok 1.0.92 runs each
   * shell command under `setsid`), outside the agent's group: stopping the agent stops those groups too, found while the agent still lives.
   */
  descendantGroups(pid: number): number[];
  sleep(ms: number): Promise<void>;
}

export const hostProcesses: ProcessPorts = {
  startTicks(pid) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // The command name (field 2) is in parentheses and may hold spaces or parentheses: the fields after the last `)` are fixed.
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = rest[19];                                  // field 22 overall: starttime
      return ticks && /^\d+$/.test(ticks) ? ticks : null;
    } catch { return null; }
  },
  bootId() {
    try { return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null; } catch { return null; }
  },
  alive(pid) {
    try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; }
  },
  groupAlive(pgid) {
    if (process.platform === "win32") return false;
    try { process.kill(-pgid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; }
  },
  killGroup(pgid, signal) {
    if (process.platform === "win32") return;
    try { process.kill(-pgid, signal); } catch { /* already gone */ }
  },
  descendantGroups(pid) {
    if (process.platform !== "linux") return [];
    const parent = new Map<number, number>(), group = new Map<number, number>();
    let entries: string[];
    try { entries = readdirSync("/proc"); } catch { return []; }
    for (const name of entries) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = readFileSync(`/proc/${name}/stat`, "utf8");
        const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");      // state, ppid, pgrp, …
        parent.set(Number(name), Number(rest[1])); group.set(Number(name), Number(rest[2]));
      } catch { /* gone meanwhile */ }
    }
    const out = new Set<number>(), seen = new Set<number>([pid]), queue = [pid];
    while (queue.length) {
      const at = queue.shift()!;
      for (const [child, ppid] of parent) if (ppid === at && !seen.has(child)) { seen.add(child); queue.push(child); const g = group.get(child); if (g && g !== pid && g > 1) out.add(g); }
    }
    return [...out];
  },
  sleep: ms => new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); }),
};
