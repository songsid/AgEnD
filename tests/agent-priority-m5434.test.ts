/**
 * M-5434: agents' work runs at nice +10, so AgEnD's own process gets the CPU first on a crowded computer. The step is part
 * of each launch command: the pane's shell lowers itself, and the CLI and all it starts inherit it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { getPriority } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_NICE, agentPriorityLaunchPrefix } from "../src/agent-priority.js";
import { coredumpFilterLaunchPrefix } from "../src/coredump-filter.js";
import { validateFleetConfig } from "../src/config-validator.js";
import { SUB_TOPIC_INHERITED_KEYS } from "../src/sub-topic.js";

const base = getPriority(), posix = process.platform !== "win32";
const lowered = process.platform === "darwin" ? Math.min(19, base + AGENT_NICE) : Math.max(base, AGENT_NICE);   // BSD's renice -n adds, Linux's sets
const NODE = `'${process.execPath}'`, PRINT = `require("node:os").getPriority()`;
const run = (shell: string, command: string, env: NodeJS.ProcessEnv = process.env) => spawnSync(shell, ["-c", command], { encoding: "utf8", env, timeout: 20_000 });

describe.skipIf(!posix)("the launch step, run by real shells", () => {
  const shells = ["/bin/sh", "/bin/dash", "/bin/bash", "/bin/zsh", "/usr/bin/zsh", "/usr/bin/fish", "/opt/homebrew/bin/fish"].filter(existsSync);
  it.each(shells)("%s: the CLI and what it starts run at the lower priority, with its variables and arguments intact", shell => {
    const script = `const cp=require("node:child_process");console.log(${PRINT},process.env.A_VAR,process.argv[1],cp.execFileSync(process.execPath,["-p",'${PRINT.replace(/"/g, "\\\"")}'],{encoding:"utf8"}).trim())`;
    const quoted = `'${script.replace(/'/g, "'\\''")}'`;
    const r = run(shell, `${coredumpFilterLaunchPrefix()}${agentPriorityLaunchPrefix("low")}A_VAR='it works' ${NODE} -e ${quoted} 'an arg'`);
    expect(r.stderr).toBe("");
    expect(r.stdout.trim()).toBe(`${lowered} it works an arg ${lowered}`);
  });
  it("AgEnD's own process keeps its priority", () => { run("/bin/sh", `${agentPriorityLaunchPrefix("low")}true`); expect(getPriority()).toBe(base); });
  it("switched off: nothing in front of the command", () => {
    expect(agentPriorityLaunchPrefix("normal")).toBe("");
    expect(run("/bin/sh", `${agentPriorityLaunchPrefix("normal")}${NODE} -p '${PRINT}'`).stdout.trim()).toBe(String(base));
  });
  it("where renice is missing or refuses, the agent still starts, quietly and at the normal priority", () => {
    const r = run("/bin/sh", `${agentPriorityLaunchPrefix("low").replace("renice", "/nonexistent/renice")}${NODE} -p '${PRINT}'`);
    expect([r.status, r.stderr, r.stdout.trim()]).toEqual([0, "", String(base)]);
  });
});

describe("the setting", () => {
  it("is low by default and never applies to a Windows command line", () => {
    expect(agentPriorityLaunchPrefix(undefined, "linux")).toBe(agentPriorityLaunchPrefix("low", "linux"));
    expect(agentPriorityLaunchPrefix(undefined, "darwin")).toContain(`renice -n ${AGENT_NICE} `);
    expect(agentPriorityLaunchPrefix("low", "win32")).toBe("");
  });
  it("reaches every launch command from the agent's own configuration", () => {
    const daemon = readFileSync(join(import.meta.dirname, "..", "src", "daemon.ts"), "utf8");
    expect(daemon.match(/this\.backend!\.buildCommand\(/g), "one place builds the command").toHaveLength(1);
    expect(daemon).toContain("agentPriorityLaunchPrefix(this.config.cpu_priority) + `${envPrefix} ` + this.backend!.buildCommand(launchConfig)");
  });
  it("a sub-topic agent takes its parent's setting", () => { expect(SUB_TOPIC_INHERITED_KEYS).toContain("cpu_priority"); });
  it.each([["low", true], ["normal", true], ["high", false], [10, false], [false, false]] as const)("cpu_priority: %s is accepted: %s", (value, ok) => {
    const errors = (config: object) => JSON.stringify(validateFleetConfig(config)).includes("cpu_priority");
    const agent = { working_directory: "/tmp/w" };
    expect(errors({ defaults: { cpu_priority: value }, instances: { a: agent } })).toBe(!ok);
    expect(errors({ instances: { a: { ...agent, cpu_priority: value } } })).toBe(!ok);
  });
});
