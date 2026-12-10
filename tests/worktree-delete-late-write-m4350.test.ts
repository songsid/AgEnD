/**
 * M-4350 (#5082 review r3): without the person's choice to discard, an agent's worktree is removed only after a check of
 * a frozen copy: locked in git, a marker beside it, renamed to `<path>.agend-removing`, checked again whole, then
 * deleted. Whatever was written after the first look — beside AgEnD's files or into one of them — is seen there, and
 * the copy goes back: the worktree, its files, the agent's entry, team and Hub incarnation all stay. A check that fails
 * before anything moves moves nothing; a prune while the copy is away keeps git's record; a stop in the middle is put
 * back at startup. Real FleetManager and real git; agent starts are stubbed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";

// `before[n]` / `after[n]` run around the n-th look (0: FleetManager's first; then the lifecycle's own looks), as if a
// person or process wrote just then.
const looks = vi.hoisted(() => ({ n: 0, before: {} as Record<number, () => void>, after: {} as Record<number, () => void> }));
vi.mock("../src/worktree-changes.js", async (original) => {
  const real = await original<typeof import("../src/worktree-changes.js")>();
  return { ...real, worktreeChanges: async (config: any, dir: string) => {
    const n = looks.n++;
    looks.before[n]?.();
    const state = await real.worktreeChanges(config, dir);
    looks.after[n]?.();
    return state;
  } };
});
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { worktreeAside, worktreeAsideMarker } from "../src/instance-lifecycle.js";

const dirs: string[] = [];
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); looks.n = 0; looks.before = {}; looks.after = {}; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
const locked = (r: string, wt: string) => git(r, "worktree", "list", "--porcelain").split("\n\n").some(b => b.includes(`worktree ${wt}\n`) && b.includes("\nlocked"));
const listed = (r: string, wt: string) => git(r, "worktree", "list", "--porcelain").includes(`worktree ${wt}\n`);

async function setup() {
  const root = temp("agend-m4350-late-"), r = join(root, "proj"); mkdirSync(r);
  git(r, "init", "-q", "-b", "main"); writeFileSync(join(r, "README.md"), "hello\n"); writeFileSync(join(r, "AGENTS.md"), "# Rules\n");
  git(r, "add", "-A"); git(r, "commit", "-q", "-m", "init");
  const dataDir = temp("agend-m4350-late-fleet-"), configPath = join(dataDir, "fleet.yaml");
  writeFileSync(configPath, yaml.dump({ instances: { lead: { working_directory: temp("agend-m4350-lead-"), tool_set: "coordinator" } } }));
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
    looks.after[1] = () => writeFileSync(join(s.wt, "late.txt"), "written after the look\n");   // after the in-place look before the rename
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
    looks.after[1] = () => appendFileSync(join(s.wt, "AGENTS.md"), "My own rule.\n");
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
    looks.before[2] = () => { git(s.r, "worktree", "prune"); writeFileSync(join(worktreeAside(s.wt), "seen.txt"), "x"); };   // the frozen look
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

  it("a worktree someone else locked is not ours to remove: refused, still locked", async () => {
    const s = await setup();
    git(s.r, "worktree", "lock", "--reason", "mine", s.wt);
    expect((await s.call("delete_instance", { name: s.name }, "lead")).error).toContain("couldn't read whether its worktree");
    expect(locked(s.r, s.wt)).toBe(true);
    expect(s.saved()[s.name]).toBeDefined();
  });
});

describe("startup after a stop in the middle", () => {
  /** What removeWorktreeKeepingWork leaves if AgEnD stops between the rename and the delete. */
  function stoppedMidway(s: Awaited<ReturnType<typeof setup>>, agent = s.name) {
    writeFileSync(join(s.wt, "work.txt"), "the person's\n");
    git(s.r, "worktree", "lock", "--reason", "agend-removing", s.wt);
    writeFileSync(worktreeAsideMarker(s.wt), JSON.stringify({ agent, worktree: s.wt, source: s.r }) + "\n");
    renameSync(s.wt, worktreeAside(s.wt));
  }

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
