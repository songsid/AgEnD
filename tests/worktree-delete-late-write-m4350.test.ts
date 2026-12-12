/**
 * M-4350 (#5082 review r3): without the person's choice to discard, an agent's worktree is removed only after a check of
 * a frozen copy: locked in git, a marker beside it, renamed to `<path>.agend-removing`, checked again whole, then
 * deleted. Whatever was written after the first look — beside AgEnD's files or into one of them — is seen there, and
 * the copy goes back: the worktree, its files, the agent's entry, team and Hub incarnation all stay. A check that fails
 * before anything moves moves nothing; a prune while the copy is away keeps git's record; a stop in the middle is put
 * back at startup. Real FleetManager and real git; agent starts are stubbed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";

// `before[n]` / `after[n]` run around the n-th look (0: FleetManager's first; then the lifecycle's own looks), as if a
// person or process wrote just then.
const looks = vi.hoisted(() => ({ n: 0, before: {} as Record<number, () => void>, override: {} as Record<number, { path: string; changes: number }>, after: {} as Record<number, () => void | Promise<void>> }));
vi.mock("../src/worktree-changes.js", async (original) => {
  const real = await original<typeof import("../src/worktree-changes.js")>();
  return { ...real, worktreeChanges: async (config: any, dir: string, paths?: string[], preview?: boolean) => {
    const n = looks.n++;
    looks.before[n]?.();
    const state = looks.override[n] ?? await real.worktreeChanges(config, dir, paths, preview);
    await looks.after[n]?.();
    return state;
  } };
});
const writtenMarkers = vi.hoisted(() => [] as string[]);
vi.mock("node:fs/promises", async original => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, writeFile: (...args: Parameters<typeof real.writeFile>) => {
    if (typeof args[0] === "string" && args[0].endsWith(".agend-removing.json")) writtenMarkers.push(args[0]);
    return real.writeFile(...args);
  } };
});
import { worktreeChanges } from "../src/worktree-changes.js";
import { authorizeExplicitInstanceRemoval } from "../src/instance-removal.js";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { worktreeAside, worktreeAsideMarker } from "../src/instance-lifecycle.js";
import { AgentProcessRunningError, UncommittedWorktreeError, WorktreeInUseError } from "../src/instance-removal.js";
import { kiroFleetTag, writeSharedKiroMcpEntries, writeTaggedKiroSteering } from "../src/backend/kiro-agent.js";
import { getAgendHome } from "../src/paths.js";
import { Scheduler } from "../src/scheduler/index.js";
import { uncommittedBody } from "../src/web-api.js";

const dirs: string[] = [];
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); writtenMarkers.length = 0; looks.n = 0; looks.override = {}; looks.before = {}; looks.after = {}; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
const locked = (r: string, wt: string) => git(r, "worktree", "list", "--porcelain").split("\n\n").some(b => b.includes(`worktree ${wt}\n`) && b.includes("\nlocked"));
const listed = (r: string, wt: string) => git(r, "worktree", "list", "--porcelain").includes(`worktree ${wt}\n`);

async function setup() {
  const root = temp("agend-m4350-late-"), r = join(root, "proj"); mkdirSync(r);
  git(r, "init", "-q", "-b", "main"); writeFileSync(join(r, "README.md"), "hello\n"); writeFileSync(join(r, "AGENTS.md"), "# Rules\n");
  git(r, "add", "-A"); git(r, "commit", "-q", "-m", "init");
  const dataDir = temp("agend-m4350-late-fleet-"), configPath = join(dataDir, "fleet.yaml");
  writeFileSync(configPath, yaml.dump({ instances: { lead: { working_directory: temp("agend-m4350-lead-"), tool_set: "coordinator", general_topic: true } } }));
  const fm = new FleetManager(dataDir);
  vi.spyOn(fm as any, "startCliEnvProbeWorker").mockReturnValue({ promise: Promise.resolve(null), stopped: Promise.resolve(), terminate() {} });
  fm.loadConfig(configPath);
  vi.spyOn(fm, "createForumTopic").mockResolvedValue("901" as never);
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  const call = async (tool: string, args: Record<string, unknown>, caller: string) => {
    let result: any, error: string | undefined;
    await outboundHandlers.get(tool)!(fm as never, args, (res, e) => { result = res; error = e; }, { instanceName: caller } as any);
    return { result, error };
  };
  const out = await call("create_instance", { directory: r, branch: "feat/late" }, "lead");
  const name = out.result.name as string;
  const saved = () => (yaml.load(readFileSync(configPath, "utf8")) as { instances: Record<string, any> }).instances;
  const wt = saved()[name].working_directory as string;
  (fm.fleetConfig as any).teams = { crew: { members: [name, "lead"] } };
  return { fm, call, saved, name, wt, r };
}

/** Nothing was deleted and nothing is left of the attempt: the worktree in place, known to git, unlocked, no copy aside. */
function untouched(s: Awaited<ReturnType<typeof setup>>) {
  expect(s.saved()[s.name]).toBeDefined();
  expect((s.fm.fleetConfig as any).teams.crew.members).toEqual([s.name, "lead"]);
  expect(existsSync(worktreeAside(s.wt))).toBe(false);
  expect(existsSync(worktreeAsideMarker(s.wt))).toBe(false);
  expect(listed(s.r, s.wt)).toBe(true);
  expect(locked(s.r, s.wt)).toBe(false);
  expect(git(s.wt, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feat/late");
}

describe("without consent: what was checked is what is deleted", () => {
  it("a file written after the last look in place is seen in the frozen copy: refused, and everything stays", async () => {
    const s = await setup();
    const forgetHub = vi.spyOn(s.fm as any, "forgetHubAgentIncarnation");
    looks.after[2] = () => writeFileSync(join(s.wt, "late.txt"), "written after the look\n");   // after the in-place look before the rename
    const out = await s.call("delete_instance", { name: s.name }, "lead");
    expect(out.error).toBe(`delete_instance refused: ${s.name}: its worktree ${s.wt} has 1 uncommitted change, so nothing was deleted. `
      + "Commit the work on its branch, or call again with discard_changes: true to discard it (its branch and commits stay).");
    expect(readFileSync(join(s.wt, "late.txt"), "utf8")).toBe("written after the look\n");
    expect(forgetHub).not.toHaveBeenCalled();
    untouched(s);
  });

  it("a late edit INTO a file that was AgEnD's (a block-only AGENTS.md) is seen too: its bytes stay", async () => {
    const s = await setup();
    writeFileSync(join(s.wt, "AGENTS.md"), `# Rules\n\n<!-- AGEND:${s.name}:BEGIN -->\nfleet\n<!-- AGEND:${s.name}:END -->\n`);
    looks.after[2] = () => appendFileSync(join(s.wt, "AGENTS.md"), "My own rule.\n");
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("has 1 uncommitted change");
    expect(readFileSync(join(s.wt, "AGENTS.md"), "utf8")).toContain("My own rule.\n");
    untouched(s);
  });

  it("the execution (or the instance) changing after the look moves nothing", async () => {
    const s = await setup();
    let asserts = 0;
    const execution = { assert: () => { if (++asserts > 1) throw new Error("held change superseded"); } } as any;
    await expect(s.fm.lifecycle.removeWorktreeKeepingWork(s.name, execution)).rejects.toThrow("held change superseded");
    expect(asserts).toBe(2);                                  // after the import, then after the status read: before any move
    untouched(s);
  });

  it("a prune elsewhere in the repo while the copy is aside keeps git's record (it is locked): the copy goes back working", async () => {
    const s = await setup();
    looks.before[3] = () => { git(s.r, "worktree", "prune"); writeFileSync(join(worktreeAside(s.wt), "seen.txt"), "x"); };   // the frozen look
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("has 1 uncommitted change");
    expect(git(s.wt, "status", "--porcelain").trim()).toBe("?? seen.txt");
    untouched(s);
  });

  it("with only AgEnD's own files there, the worktree is removed and pruned; the branch stays; nothing is left aside", async () => {
    const s = await setup();
    mkdirSync(join(s.wt, ".claude", "skills", "scheduling"), { recursive: true });
    writeFileSync(join(s.wt, ".claude", "skills", "scheduling", "SKILL.md"), readFileSync(join("src", "general-knowledge", "skills", "scheduling", "SKILL.md")));
    writeFileSync(join(s.wt, ".claude", "skills", ".agend-managed-skills.json"), JSON.stringify(["scheduling"], null, 2) + "\n");
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toBeUndefined();
    expect(s.saved()[s.name]).toBeUndefined();
    expect(existsSync(s.wt)).toBe(false);
    expect(existsSync(worktreeAside(s.wt))).toBe(false);
    expect(existsSync(worktreeAsideMarker(s.wt))).toBe(false);
    expect(listed(s.r, s.wt)).toBe(false);
    expect(git(s.r, "branch", "--list", "feat/late")).toContain("feat/late");
  });

  it("a worktree someone else locked is not ours to remove: refused, still locked (their reason), no marker left", async () => {
    const s = await setup();
    git(s.r, "worktree", "lock", "--reason", "mine", s.wt);
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("couldn't read whether its worktree");
    expect(git(s.r, "worktree", "list", "--porcelain")).toContain("locked mine");
    expect(existsSync(worktreeAsideMarker(s.wt))).toBe(false);
    expect(s.saved()[s.name]).toBeDefined();
  });

  const exitOf = (child: ReturnType<typeof spawn>) => new Promise<void>(r => {
    if (child.exitCode !== null || child.signalCode) r(); else child.once("exit", () => r());
  });

  async function ownProcess(s: Awaited<ReturnType<typeof setup>>) {
    const file = join(s.wt, "on-exit.txt");
    const child = spawn(process.execPath, ["-e", `
      process.on("SIGTERM", () => { require("fs").writeFileSync(${JSON.stringify(file)}, "bye"); process.exit(0); });
      console.log("ready");
      setInterval(() => {}, 1000);
    `], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    await new Promise<void>((resolve, reject) => {
      child.stdout.once("data", () => resolve());
      child.once("error", reject);
    });
    const group = vi.fn(async () => child.pid);
    s.fm.lifecycle.daemons.set(s.name, { processGroup: group } as never);
    return { child, file, group };
  }

  it.skipIf(process.platform === "win32")("delete_instance captures the real group and refuses if normal stop leaves it running", async () => {
    const s = await setup();
    const { child, file, group } = await ownProcess(s);
    vi.spyOn(s.fm.lifecycle, "stop").mockResolvedValue(undefined);
    try {
      const result = await s.call("delete_instance", { name: s.name }, "lead");
      expect(group).toHaveBeenCalledOnce();
      expect(result.error).toContain("one of its processes is still running");
      expect(() => process.kill(-child.pid!, 0)).not.toThrow();
      expect(existsSync(file)).toBe(false);
      untouched(s);
    } finally { child.kill("SIGKILL"); await exitOf(child); }
  }, 10_000);

  it.skipIf(process.platform === "win32")("checks the work a process wrote while normal stop ended the group", async () => {
    const s = await setup();
    const { child, file } = await ownProcess(s);
    vi.spyOn(s.fm.lifecycle, "stop").mockImplementation(async () => {
      child.kill("SIGTERM");
      await exitOf(child);
    });
    try {
      expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("has 1 uncommitted change");
      expect(readFileSync(file, "utf8")).toBe("bye");
      untouched(s);
    } finally { child.kill("SIGKILL"); await exitOf(child); }
  });

  it.each(["missing pointer", "malformed pointer", "existing aside", "existing marker"])("refuses %s before writing or locking", async problem => {
    const s = await setup();
    const aside = worktreeAside(s.wt), marker = worktreeAsideMarker(s.wt);
    const pointer = join(s.wt, ".git");
    if (problem === "missing pointer") rmSync(pointer);
    if (problem === "malformed pointer") writeFileSync(pointer, "gitdir: \n");
    if (problem === "existing aside") { mkdirSync(aside); writeFileSync(join(aside, "keep"), "prior copy"); }
    if (problem === "existing marker") writeFileSync(marker, "prior marker");
    // Bypass git status in this fixture to exercise the independent pre-check itself.
    looks.override[0] = { path: s.wt, changes: 0 };
    const removal = await s.fm.lifecycle.removeWorktreeKeepingWork(s.name).then(() => null, error => error);
    expect(removal).toBeInstanceOf(UncommittedWorktreeError);
    expect(writtenMarkers).toEqual([]);
    expect(existsSync(s.wt)).toBe(true);
    expect(locked(s.r, s.wt)).toBe(false);
    expect(existsSync(aside)).toBe(problem === "existing aside");
    expect(existsSync(marker)).toBe(problem === "existing marker");
    if (existsSync(aside)) expect(readFileSync(join(aside, "keep"), "utf8")).toBe("prior copy");
    if (existsSync(marker)) expect(readFileSync(marker, "utf8")).toBe("prior marker");
  });

  it("config save runs with the worktree aside and a failed save restores it", async () => {
    const s = await setup();
    const save = vi.spyOn(s.fm, "saveFleetConfig").mockImplementationOnce(() => {
      expect(existsSync(s.wt)).toBe(false);
      expect(readFileSync(join(worktreeAside(s.wt), "README.md"), "utf8")).toBe("hello\n");
      expect(existsSync(worktreeAsideMarker(s.wt))).toBe(true);
      expect(locked(s.r, s.wt)).toBe(true);
      throw new Error("scratch save failed");
    });
    await expect(s.call("delete_instance", { name: s.name }, "lead")).rejects.toThrow("scratch save failed");
    expect(save).toHaveBeenCalledOnce();
    expect(s.saved()[s.name]).toBeDefined();
    expect(s.fm.fleetConfig!.instances[s.name]).toBeDefined();
    expect(existsSync(worktreeAside(s.wt))).toBe(false);
    expect(existsSync(worktreeAsideMarker(s.wt))).toBe(false);
    expect(locked(s.r, s.wt)).toBe(false);
    expect(readFileSync(join(s.wt, "README.md"), "utf8")).toBe("hello\n");
  });

  it("preserves the bytes of Kiro steering edited during a no-discard stop", async () => {
    const s = await setup();
    s.fm.fleetConfig!.instances[s.name]!.backend = "kiro-cli";
    const instanceDir = s.fm.getInstanceDir(s.name);
    mkdirSync(instanceDir, { recursive: true });
    const spec = { workingDirectory: s.wt, instance: s.name, fleet: kiroFleetTag(getAgendHome()),
      instanceDir, serverNames: ["agend"] };
    expect(writeTaggedKiroSteering(spec, "generated rule\n")).toBe("written");
    const path = join(s.wt, ".kiro", "steering", `agend-${s.name}.md`);
    const stop = vi.spyOn(s.fm.lifecycle, "stop").mockImplementation(async () => {
      appendFileSync(path, "Person's late work.\n");
    });
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("has 1 uncommitted change");
    expect(stop).toHaveBeenCalledWith(s.name, undefined, undefined, expect.any(Function), true);
    expect(readFileSync(path, "utf8")).toContain("Person's late work.\n");
    untouched(s);
  });

  it.each(["args", "env", "legacy key"])("preserves a person's change to Kiro MCP %s", async field => {
    const s = await setup();
    s.fm.fleetConfig!.instances[s.name]!.backend = "kiro-cli";
    const instanceDir = s.fm.getInstanceDir(s.name);
    const spec = { workingDirectory: s.wt, instance: s.name, fleet: kiroFleetTag(getAgendHome()),
      instanceDir, serverNames: ["agend"] };
    const path = join(s.wt, ".kiro", "settings", "mcp.json");
    const key = `agend-${s.name}`;
    if (field === "legacy key") {
      mkdirSync(join(s.wt, ".kiro", "settings"), { recursive: true });
      writeFileSync(path, JSON.stringify({ mcpServers: { [key]: { command: join(instanceDir, "kiro-mcp-wrapper") } } }));
    } else {
      expect(writeSharedKiroMcpEntries(spec)).toBe("written");
    }
    let edited = "";
    const stop = vi.spyOn(s.fm.lifecycle, "stop").mockImplementation(async () => {
      const config = JSON.parse(readFileSync(path, "utf8"));
      if (field === "args") config.mcpServers[key].args = ["user's argument"];
      else if (field === "env") config.mcpServers[key].env = { USER_SETTING: "custom" };
      else {
        config.mcpServers.custom = config.mcpServers[key];
        delete config.mcpServers[key];
      }
      edited = JSON.stringify(config);
      writeFileSync(path, edited);
    });
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("has 1 uncommitted change");
    expect(stop).toHaveBeenCalledOnce();
    expect(readFileSync(path, "utf8")).toBe(edited);
    untouched(s);
  });

  it("deletes a topic-less agent's schedules by name without touching other topic-less schedules", async () => {
    const s = await setup();
    delete s.fm.fleetConfig!.instances[s.name]!.topic_id;
    s.fm.fleetConfig!.teams!.unrelated = { members: [] };
    const scheduler = new Scheduler(join(temp("agend-m4373-schedules-"), "scheduler.db"), () => {},
      { max_schedules: 100, default_timezone: "UTC", retry_count: 3, retry_interval_ms: 1000 }, name => name === s.name || name === "lead");
    (s.fm as unknown as { scheduler: Scheduler }).scheduler = scheduler;
    try {
      const schedule = { cron: "0 7 * * *", message: "check", source: "web", reply_chat_id: "", reply_thread_id: null };
      const deleted = scheduler.create({ ...schedule, target: s.name });
      const kept = scheduler.create({ ...schedule, target: "lead" });
      const { jobs } = scheduler as unknown as { jobs: ReadonlyMap<string, unknown> };
      const keptJob = jobs.get(kept.id);
      expect(keptJob).toBeDefined();
      expect(jobs.has(deleted.id)).toBe(true);
      expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toBeUndefined();
      expect(scheduler.db.get(deleted.id)).toBeNull();
      expect(scheduler.db.get(kept.id)).not.toBeNull();
      expect(jobs.has(deleted.id)).toBe(false);
      expect(jobs.get(kept.id)).toBe(keptJob);
      expect(s.fm.fleetConfig!.teams!.unrelated).toEqual({ members: [] });
    } finally { scheduler.shutdown(); }
  });

  it("#5082 r5: a shell inside that writes and quits right after the last look is found before that look: refused, the file never lost", async () => {
    const s = await setup();
    mkdirSync(join(s.wt, "src"));
    const shell = spawn("sh", ["-c", "read x; echo late > late.txt"], { cwd: join(s.wt, "src"), stdio: ["pipe", "ignore", "ignore"] });
    await new Promise(r => setTimeout(r, 200));
    // Look 2 is the frozen copy's: if it came first, this shell would write and be gone before anything looked for it.
    looks.after[3] = async () => { shell.stdin!.end("go\n"); await exitOf(shell); };
    try {
      expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("a shell or editor has its worktree");
      untouched(s);
    } finally { shell.kill("SIGKILL"); await exitOf(shell); }
  });

  it("#5082 r4: an initialized submodule — clean, or with an edit its config says to ignore — keeps the worktree", async () => {
    const s = await setup();
    const sub = join(temp("agend-m4350-sub-"), "sub"); mkdirSync(sub);
    git(sub, "init", "-q", "-b", "main"); writeFileSync(join(sub, "s.txt"), "s\n"); git(sub, "add", "-A"); git(sub, "commit", "-q", "-m", "s");
    git(s.wt, "-c", "protocol.file.allow=always", "submodule", "-q", "add", sub, "sub");
    git(s.wt, "commit", "-q", "-m", "sub");
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error, "clean but initialized").toContain("has 1 uncommitted change");
    execFileSync("git", ["config", "-f", join(s.wt, ".gitmodules"), "submodule.sub.ignore", "all"]);
    git(s.wt, "commit", "-q", "-am", "ignore all");
    writeFileSync(join(s.wt, "sub", "draft.txt"), "draft\n");
    expect(git(s.wt, "status", "--porcelain").trim(), "plain status hides it").toBe("");
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("has 1 uncommitted change");
    expect(readFileSync(join(s.wt, "sub", "draft.txt"), "utf8")).toBe("draft\n");
    untouched(s);
  });
});

describe("#5082 r4: a worktree open in a shell or editor stays", () => {
  const exited = (child: ReturnType<typeof spawn>) => new Promise<void>(r => { if (child.exitCode !== null || child.signalCode) r(); else child.once("exit", () => r()); });

  it("a process whose current folder is inside it (not the agent's): refused with the way forward, nothing moved; once it's gone, deleted", async () => {
    const s = await setup();
    mkdirSync(join(s.wt, "src"));
    const shell = spawn("sleep", ["30"], { cwd: join(s.wt, "src"), stdio: "ignore" });
    await new Promise(r => setTimeout(r, 200));
    const out = await s.call("delete_instance", { name: s.name }, "lead");
    expect(out.error).toBe(`delete_instance refused: ${s.name}: a shell or editor has its worktree ${s.wt} open, so nothing was deleted. Close it, then call again.`);
    untouched(s);
    shell.kill("SIGKILL"); await exited(shell);
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toBeUndefined();
    expect(existsSync(s.wt)).toBe(false);
  });

  it("a process holding a file in it open (its current folder elsewhere) counts too", async () => {
    const s = await setup();
    const holder = spawn(process.execPath, ["-e", `require("fs").openSync(${JSON.stringify(join(s.wt, "README.md"))}, "r"); setInterval(() => {}, 1000)`],
      { cwd: tmpdir(), stdio: "ignore" });
    await new Promise(r => setTimeout(r, 500));
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("a shell or editor has its worktree");
    untouched(s);
    holder.kill("SIGKILL"); await exited(holder);
  });

  it("the page gets its own code (worded there), with no count", () => {
    expect(uncommittedBody(new WorktreeInUseError("dev", "/w"))).toEqual({ error: "worktree_in_use", code: "worktree_in_use" });
    expect(uncommittedBody(new AgentProcessRunningError("dev"))).toEqual({ error: "agent_process_running", code: "agent_process_running" });
  });
});

describe("startup after a stop in the middle", () => {
  const gitdirOf = (wt: string) => readFileSync(join(wt, ".git"), "utf8").slice("gitdir: ".length).trim();
  /** What removeWorktreeKeepingWork leaves if AgEnD stops at a given point: marked, locked, renamed aside. */
  function stoppedMidway(s: Awaited<ReturnType<typeof setup>>, agent = s.name, at: "locked" | "aside" = "aside") {
    writeFileSync(join(s.wt, "work.txt"), "the person's\n");
    writeFileSync(worktreeAsideMarker(s.wt), JSON.stringify({ agent, worktree: s.wt, source: s.r, gitdir: gitdirOf(s.wt) }) + "\n");
    git(s.r, "worktree", "lock", "--reason", "agend-removing", s.wt);
    if (at === "aside") renameSync(s.wt, worktreeAside(s.wt));
  }

  it("#5082 r4: stopped after the lock, before the rename: startup takes AgEnD's own lock and the marker off; the next delete is asked again", async () => {
    const s = await setup(); stoppedMidway(s, s.name, "locked");
    await s.fm.lifecycle.restoreInterruptedWorktreeRemovals();
    untouched(s);
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error, "asked, not stuck on a stale lock").toContain("has 1 uncommitted change");
  });

  it("#5082 r4: a marker naming another git record than the folder's: its lock and marker are left (refused, never unlocked)", async () => {
    const s = await setup();
    writeFileSync(worktreeAsideMarker(s.wt), JSON.stringify({ agent: s.name, worktree: s.wt, source: s.r, gitdir: "/elsewhere/.git/worktrees/x" }) + "\n");
    git(s.r, "worktree", "lock", "--reason", "agend-removing", s.wt);
    await s.fm.lifecycle.restoreInterruptedWorktreeRemovals();
    expect(locked(s.r, s.wt)).toBe(true);
    expect(existsSync(worktreeAsideMarker(s.wt))).toBe(true);
  });

  it("#5082 r5: a copy aside pointing at another git record is not put back, even with its path free: folder, lock and marker stay", async () => {
    const s = await setup(); stoppedMidway(s);
    writeFileSync(join(worktreeAside(s.wt), ".git"), "gitdir: /elsewhere/.git/worktrees/x\n");
    await s.fm.lifecycle.restoreInterruptedWorktreeRemovals();
    expect(existsSync(s.wt)).toBe(false);
    expect(readFileSync(join(worktreeAside(s.wt), "work.txt"), "utf8")).toBe("the person's\n");
    expect(locked(s.r, s.wt)).toBe(true);
    expect(existsSync(worktreeAsideMarker(s.wt))).toBe(true);
  });

  it("#5082 r6: a copy aside with no git pointer, or one that isn't one, is not put back: folder, lock and marker stay", async () => {
    for (const pointer of [null, "not a pointer\n"]) {
      const s = await setup(); stoppedMidway(s);
      if (pointer === null) rmSync(join(worktreeAside(s.wt), ".git")); else writeFileSync(join(worktreeAside(s.wt), ".git"), pointer);
      await s.fm.lifecycle.restoreInterruptedWorktreeRemovals();
      expect(existsSync(s.wt), String(pointer)).toBe(false);
      expect(readFileSync(join(worktreeAside(s.wt), "work.txt"), "utf8")).toBe("the person's\n");
      expect(locked(s.r, s.wt)).toBe(true);
      expect(existsSync(worktreeAsideMarker(s.wt))).toBe(true);
    }
  });

  it("#5082 r4: a lock that isn't AgEnD's stays, whatever the marker says", async () => {
    const s = await setup();
    writeFileSync(worktreeAsideMarker(s.wt), JSON.stringify({ agent: s.name, worktree: s.wt, source: s.r, gitdir: gitdirOf(s.wt) }) + "\n");
    git(s.r, "worktree", "lock", "--reason", "mine", s.wt);
    await s.fm.lifecycle.restoreInterruptedWorktreeRemovals();
    expect(git(s.r, "worktree", "list", "--porcelain")).toContain("locked mine");
    expect(existsSync(worktreeAsideMarker(s.wt))).toBe(false);
  });

  it("the copy goes back, unlocked, its marker gone; nothing deleted", async () => {
    const s = await setup(); stoppedMidway(s);
    await s.fm.lifecycle.restoreInterruptedWorktreeRemovals();
    expect(readFileSync(join(s.wt, "work.txt"), "utf8")).toBe("the person's\n");
    expect(git(s.wt, "status", "--porcelain").trim()).toBe("?? work.txt");
    untouched(s);
  });

  it("a marker naming another agent, or a path in use again: left as it is (never deleted)", async () => {
    const s = await setup(); stoppedMidway(s, "someone-else");
    await s.fm.lifecycle.restoreInterruptedWorktreeRemovals();
    expect(readFileSync(join(worktreeAside(s.wt), "work.txt"), "utf8")).toBe("the person's\n");
    writeFileSync(worktreeAsideMarker(s.wt), JSON.stringify({ agent: s.name, worktree: s.wt, source: s.r }) + "\n");
    mkdirSync(s.wt); writeFileSync(join(s.wt, "new.txt"), "n");
    await s.fm.lifecycle.restoreInterruptedWorktreeRemovals();
    expect(readFileSync(join(worktreeAside(s.wt), "work.txt"), "utf8")).toBe("the person's\n");
    expect(readFileSync(join(s.wt, "new.txt"), "utf8")).toBe("n");
  });
});

describe("M-4459 dashboard discard", () => {
  it("refuses a stale preview before stopping the agent", async () => {
    const s = await setup(), file = join(s.wt, "note");
    writeFileSync(file, "old");
    const state = await worktreeChanges(s.saved()[s.name], s.fm.getInstanceDir(s.name), undefined, true);
    expect(state?.preview).toMatch(/^[a-f0-9]{64}$/);
    const auth = authorizeExplicitInstanceRemoval("dashboard-confirmed", { discardChanges: true, expectedWorktree: state!.preview });
    const stop = vi.spyOn(s.fm.lifecycle, "stop").mockResolvedValue(undefined);
    writeFileSync(file, "new");
    await expect(s.fm.removeInstance(s.name, auth)).rejects.toBeInstanceOf(UncommittedWorktreeError);
    expect(stop).not.toHaveBeenCalled();
    expect(readFileSync(file, "utf8")).toBe("new");
    untouched(s);
  });
  it("an oversized entry cannot be previewed or discarded", async () => {
    const s = await setup();
    writeFileSync(join(s.wt, "large"), Buffer.alloc(4 * 1024 * 1024 + 1));
    const state = await worktreeChanges(s.saved()[s.name], s.fm.getInstanceDir(s.name), undefined, true);
    expect(state).toEqual({ path: s.wt, changes: null });
    const auth = authorizeExplicitInstanceRemoval("dashboard-confirmed", { discardChanges: true, expectedWorktree: "0".repeat(64) });
    await expect(s.fm.removeInstance(s.name, auth)).rejects.toBeInstanceOf(UncommittedWorktreeError);
    untouched(s);
  });
  it.each(["edited", "replaced", "staged", "late", "unchanged", "missing"])("compares the reviewed work again (%s)", async (what) => {
    const s = await setup(), file = join(s.wt, "note");
    writeFileSync(file, "old");
    if (what === "staged") { git(s.wt, "add", "note"); writeFileSync(file, "unstaged"); }
    const state = await worktreeChanges(s.saved()[s.name], s.fm.getInstanceDir(s.name), undefined, true);
    expect(state?.changes).toBe(1);
    expect(state?.preview).toMatch(/^[a-f0-9]{64}$/);
    const auth = authorizeExplicitInstanceRemoval("dashboard-confirmed", { discardChanges: true, expectedWorktree: what === "missing" ? "" : state!.preview });
    if (what === "edited") writeFileSync(file, "new");
    if (what === "replaced") renameSync(file, join(s.wt, "other"));
    if (what === "staged") {
      const oid = git(s.wt, "rev-parse", "HEAD:README.md").trim();
      git(s.wt, "update-index", "--cacheinfo", "100644", oid, "note");
    }
    if (what === "late") looks.after[3] = () => writeFileSync(file, "new");
    if (what === "unchanged") {
      await s.fm.removeInstance(s.name, auth);
      expect(existsSync(s.wt)).toBe(false);
      expect(s.saved()[s.name]).toBeUndefined();
      return;
    }
    await expect(s.fm.removeInstance(s.name, auth)).rejects.toBeInstanceOf(UncommittedWorktreeError);
    untouched(s);
    if (what === "late") expect(readFileSync(file, "utf8")).toBe("new");
  });
});
