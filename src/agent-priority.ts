import { readdirSync } from "node:fs";
import { getPriority, setPriority } from "node:os";

/**
 * M-5434: agents' work runs at a lower CPU priority than AgEnD itself. On a computer whose cores are all taken, AgEnD's one
 * main thread otherwise waits in line behind the CLIs, their tests and builds: it stood still for seconds, and messages with
 * it. Measured with 57 agents on two crowded cores: 7.2 s of waiting a minute became 2.7 s; the agents were
 * ready no sooner and no later. With free cores it changes nothing: a low priority only matters when they compete.
 */
export type AgentCpuPriority = "low" | "normal";
export const AGENT_CPU_PRIORITIES: readonly AgentCpuPriority[] = ["low", "normal"];
/** The nice value of `low`: 0 is normal, 19 the lowest. +5 gave only half of the gain. */
export const AGENT_NICE = 10;

/**
 * Shell prefix of an agent's launch command: the pane's own shell lowers itself, and the CLI and everything it starts
 * inherit it. So tmux, which AgEnD talks to all the time, keeps its priority, and an agent takes a changed setting at its
 * next start. `$PPID` inside `sh -c` is the pane's shell whatever shell that is (fish has no `$$`). Where `renice` is missing
 * or refuses, the agent simply starts at the normal priority. A Windows agent is not launched by this command.
 */
export function agentPriorityLaunchPrefix(priority: AgentCpuPriority | undefined, platform: NodeJS.Platform = process.platform): string {
  if (priority === "normal" || platform === "win32") return "";
  return `sh -c 'renice -n ${AGENT_NICE} -p $PPID' >/dev/null 2>&1; `;
}

/** What `lowerAgentProcess` needs of the computer (tests stand in for it). */
export interface PriorityPorts {
  readonly platform: NodeJS.Platform;
  /** The process's threads: on Linux each has a priority of its own. */
  threads(pid: number): number[];
  get(id: number): number;
  set(id: number, nice: number): void;
}
const hostPriority: PriorityPorts = {
  platform: process.platform,
  threads: pid => process.platform === "linux" ? readdirSync(`/proc/${pid}/task`).map(Number) : [pid],
  get: getPriority, set: setPriority,
};

/**
 * M-5439: the same for an agent AgEnD starts itself, without a shell (`cli_adapter: acp`). Called right after the start; what
 * the agent starts later inherits it. On Linux a priority belongs to a thread and a new thread takes its creator's, so the
 * main thread goes first, then every thread that was there before it, until none is left. Never raises one. Where it isn't
 * allowed, or the process is gone, the agent runs as it is. A Windows agent is left alone, as with the launch command.
 */
export function lowerAgentProcess(pid: number | undefined, priority: AgentCpuPriority | undefined, ports: PriorityPorts = hostPriority): void {
  if (!pid || priority === "normal" || ports.platform === "win32") return;
  const lower = (id: number): boolean => { if (ports.get(id) >= AGENT_NICE) return false; ports.set(id, AGENT_NICE); return true; };
  try {
    lower(pid);
    for (let pass = 0; pass < 5; pass++) {
      let found = false;
      for (const id of ports.threads(pid)) { try { if (lower(id)) found = true; } catch { /* this thread has just ended */ } }
      if (!found) return;
    }
  } catch { /* not allowed, or already gone */ }
}

/**
 * AgEnD itself running lowered: a fleet without a service that an agent restarted or updated is a child of that agent's
 * shell, and an ordinary user cannot raise a priority again. It then waits like its agents do, so the log says so once.
 */
export function loweredFleetWarning(nice: () => number = getPriority): string | null {
  let own: number;
  try { own = nice(); } catch { return null; }
  if (own <= 0) return null;
  return `AgEnD itself runs at a lowered CPU priority (nice ${own}), so it has less or no priority over its agents on a busy computer. `
    + "It was probably started from an agent's shell. Restart AgEnD from your own terminal, or run it as a service, to undo this.";
}
