/**
 * M-4350 (#5082 review r2): without the person's choice to discard, git removes an agent's worktree only without
 * --force, after AgEnD's own files are out. Something written after AgEnD's last look (here: the look is made to miss it)
 * makes git refuse, and that refusal keeps everything: the worktree and its file, the agent's entry, its teams and its
 * Hub incarnation. Real FleetManager and real git; agent starts are stubbed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";

const looks = vi.hoisted(() => ({ blind: 0 }));
vi.mock("../src/worktree-changes.js", async (original) => {
  const real = await original<typeof import("../src/worktree-changes.js")>();
  // While `blind` > 0, a look sees nothing at all (as if the file came right after it); then looks are real again.
  return { ...real, worktreeChanges: async (config: any, dir: string) => {
    if (looks.blind > 0) { looks.blind--; const s = await real.worktreeChanges(config, dir); return s && { path: s.path, changes: 0, owned: [] }; }
    return real.worktreeChanges(config, dir);
  } };
});
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";

const dirs: string[] = [];
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); looks.blind = 0; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });

async function setup() {
  const root = temp("agend-m4350-late-"), r = join(root, "proj"); mkdirSync(r);
  git(r, "init", "-q", "-b", "main"); writeFileSync(join(r, "README.md"), "hello\n"); git(r, "add", "-A"); git(r, "commit", "-q", "-m", "init");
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
  return { fm, call, saved, name, wt: saved()[name].working_directory as string, r };
}

describe("a late write that AgEnD's own look misses", () => {
  it("delete_instance: git refuses without --force; the worktree, the file, the entry, its team and Hub incarnation all stay", async () => {
    const { fm, call, saved, name, wt } = await setup();
    (fm.fleetConfig as any).teams = { crew: { members: [name, "lead"] } };
    const forgetHub = vi.spyOn(fm as any, "forgetHubAgentIncarnation");
    writeFileSync(join(wt, "late.txt"), "written after the last look\n");
    looks.blind = 2;                                   // FleetManager's first look and the one before git: both miss it
    const out = await call("delete_instance", { name }, "lead");
    expect(out.error).toBe(`delete_instance refused: ${name}: its worktree ${wt} has 1 uncommitted change, so nothing was deleted. `
      + "Commit the work on its branch, or call again with discard_changes: true to discard it (its branch and commits stay).");
    expect(readFileSync(join(wt, "late.txt"), "utf8")).toBe("written after the last look\n");
    expect(saved()[name]).toBeDefined();
    expect((fm.fleetConfig as any).teams.crew.members).toEqual([name, "lead"]);
    expect(forgetHub).not.toHaveBeenCalled();
  });

  it("with only AgEnD's own files there, the same path removes the worktree; the branch stays", async () => {
    const { call, saved, name, wt, r } = await setup();
    mkdirSync(join(wt, ".claude", "skills", "fleet-ops"), { recursive: true });
    writeFileSync(join(wt, ".claude", "skills", "fleet-ops", "SKILL.md"), "skill");
    writeFileSync(join(wt, ".claude", "skills", ".agend-managed-skills.json"), JSON.stringify(["fleet-ops"]));
    expect((await call("delete_instance", { name }, "lead")).error).toBeUndefined();
    expect(saved()[name]).toBeUndefined();
    expect(existsSync(wt)).toBe(false);
    expect(git(r, "branch", "--list", "feat/late").trim()).toContain("feat/late");
  });
});
