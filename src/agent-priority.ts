/**
 * M-5434: agents' work runs at a lower CPU priority than AgEnD itself. On a computer whose cores are all taken, AgEnD's one
 * main thread otherwise waits in line behind the CLIs, their tests and builds: it stood still for seconds, and messages with
 * it. Measured with 57 agents on two crowded cores (#M-5393): 8.7 s of waiting a minute became 3.0 s, and all agents were
 * ready after 96 s instead of 131 s. With free cores it changes nothing: a low priority only matters when they compete.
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
