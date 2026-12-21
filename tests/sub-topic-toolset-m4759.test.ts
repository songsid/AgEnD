/**
 * M-4759 (the user 12-18, the leader's ruling): a sub-topic a person starts (or accepts) is its parent's copy — the
 * parent's own tool_set, never above it — so the agent grant cap (#804/#814, toolSetGrantCap(full) = coordinator) no
 * longer refuses a sub-topic of a `full` agent. An agent's own create_instance keeps the cap. Any refusal the start dialog
 * still meets is coded and worded by the page (no instance id, no #804/#814 text).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, symlinkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as remotes from "../src/remote-credential-check.js";
import { FleetManager } from "../src/fleet-manager.js";
import { SUB_TOPIC_TOOL_SET_REFUSAL } from "../src/instance-lifecycle.js";
import { resolveToolSet } from "../src/tool-permissions.js";
import { installDom, type MiniPage } from "./helpers/mini-dom.js";

const dirs: string[] = [];
let dom: MiniPage | null = null;
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); dom?.restore(); dom = null; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A web-only Fleet whose parent "weaver" runs `full`: its own tool_set, or the defaults' (as the user's Weaver may). */
function fleet(how: "own" | "defaults") {
  const dataDir = mkdtempSync(join(tmpdir(), "agend-m4759-")); dirs.push(dataDir);
  vi.stubEnv("AGEND_HOME", dataDir);
  const parentDir = join(dataDir, "weaver"); mkdirSync(parentDir);
  const configPath = join(dataDir, "fleet.yaml");
  writeFileSync(configPath, (how === "defaults" ? "defaults:\n  tool_set: full\n" : "")
    + `instances:\n  weaver:\n    working_directory: ${parentDir}\n    model: opus\n${how === "own" ? "    tool_set: full\n" : ""}`);
  const fm = new FleetManager(dataDir) as any;
  fm.loadConfig(configPath);
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  vi.spyOn(fm, "saveFleetConfig").mockImplementation(() => {});
  vi.spyOn(fm, "deliverToInstance").mockResolvedValue({ ok: true });
  return { fm, dataDir };
}
const create = (fm: any, args: Record<string, unknown>, subTopic?: unknown) => new Promise<{ result: unknown; error?: string }>(resolve => {
  void fm.lifecycle.handleCreate(args, (result: unknown, error?: string) => resolve({ result, error }), undefined, undefined, "weaver", "weaver", undefined, undefined, undefined, subTopic);
});

describe("M-4759 a person's sub-topic of a full agent", () => {
  it.each(["own", "defaults"] as const)("opens with the parent's tool_set (full, the parent's %s), never refused by the agent cap", async (how) => {
    const { fm } = fleet(how);
    const r = await fm.subTopics().start({ parent: "weaver", title: "Plan", startedBy: "Ann", summary: "" });
    expect(r).toEqual({ child: "weaver-sub1" });
    const child = fm.fleetConfig.instances["weaver-sub1"];
    expect([resolveToolSet(child, "weaver-sub1"), resolveToolSet(fm.fleetConfig.instances.weaver, "weaver")]).toEqual(["full", "full"]);
  });

  it("the agent's own create_instance keeps the cap: full is still refused for it", async () => {
    const { fm } = fleet("own");
    const r = await create(fm, { topic_name: "helper", tool_set: "full" });
    expect(r.error).toMatch(/tool_set "full" is above weaver's cap\. The highest profile this agent can set is coordinator/);
    expect(fm.fleetConfig.instances.helper).toBeUndefined();
    // And a coordinator child, at the cap, still goes through for it.
    expect((await create(fm, { topic_name: "helper2", tool_set: "coordinator" })).error).toBeUndefined();
  });

  it("a sub-topic create names no tool_set, and takes the parent's only as the start read it", async () => {
    const { fm } = fleet("own");
    const sub = (inherited: Record<string, unknown>) => ({ parent: "weaver", name: "weaver-sub9", inherited,
      record: { title: "x", started_by: "Ann", started_at: new Date().toISOString(), state: "open", folder: "folder" }, admit: () => null, beforeStart: () => {} });
    const dir = join(process.env.AGEND_HOME!, "sub-topics", "weaver-sub9");
    mkdirSync(dir, { recursive: true });
    expect((await create(fm, { topic_name: "weaver-sub9", directory: dir, tool_set: "full" }, sub({ tool_set: "full" }))).error).toBe(SUB_TOPIC_TOOL_SET_REFUSAL);
    fm.fleetConfig.instances.weaver.tool_set = "worker";                          // the parent changed since the start read it
    expect((await create(fm, { topic_name: "weaver-sub9", directory: dir }, sub({ tool_set: "full" }))).error).toBe(SUB_TOPIC_TOOL_SET_REFUSAL);
    expect(fm.fleetConfig.instances["weaver-sub9"]).toBeUndefined();
  });

  it("any other start refusal reaches the page coded, worded without an id or an internal rule (EN and zh-TW)", async () => {
    const { fm } = fleet("own");
    const r = await fm.subTopics().start({ parent: "nobody", title: "Plan", startedBy: "Ann", summary: "" });
    expect(r).toMatchObject({ code: "sub_topic_not_created" });
    dom = installDom({});
    const i18n = await import("/assets/app-i18n.js") as any;
    const sub = await import("/ui/js/sub-topics.js") as any;
    i18n.setLang("en", { store: false });
    expect(sub.refusalText({ code: "sub_topic_workspace" })).toContain("Ask an administrator");
    expect(sub.refusalText(r)).toBe("The sub-topic couldn't be started. Try again in a moment.");
    i18n.setLang("zh-TW", { store: false });
    expect(sub.refusalText({ code: "sub_topic_workspace" })).toContain("請管理員檢查");
    expect(sub.refusalText(r)).toBe("無法開始子主題，請稍後再試。");
    for (const text of [sub.refusalText(r), sub.refusalText({ ...r, error: "tool_set \"full\" is above weaver's cap (privilege boundary, #804/#814)." })]) expect(text).not.toMatch(/weaver|#804|#814/);
    i18n.setLang("en", { store: false });
  });
});

describe("sub-topics in an AgEnD-created workspace", () => {
  function managed() {
    const { fm, dataDir } = fleet("own");
    const dir = join(dataDir, "workspaces", "weaver");
    const root = join(dataDir, "sub-topics");
    mkdirSync(dir, { recursive: true });
    fm.fleetConfig.instances.weaver.working_directory = dir;
    fm.fleetConfig.project_roots = [join(dataDir, "projects")];
    mkdirSync(fm.fleetConfig.project_roots[0]);
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    const commit = () => {
      writeFileSync(join(dir, "tracked"), "committed");
      git("add", "tracked");
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial");
      writeFileSync(join(dir, "tracked"), "dirty");
    };
    const start = () => fm.subTopics().start({ parent: "weaver", title: "Plan", startedBy: "Ann", summary: "" });
    return { fm, dir, root, commit, start, dataDir, git };
  }

  it("uses an empty child folder on unborn HEAD without making a commit", async () => {
    const { start, root, dir } = managed();
    expect(await start()).toEqual({ child: "weaver-sub1" });
    expect(existsSync(join(root, "weaver-sub1"))).toBe(true);
    expect(existsSync(join(root, "weaver-sub1", ".git"))).toBe(false);
    expect(execFileSync("git", ["-C", dir, "rev-list", "--all"], { encoding: "utf8" })).toBe("");
  });

  it("checks out only committed files in a fresh child, without granting create_instance the same exception", async () => {
    const { start, root, dir, commit, fm } = managed();
    commit();
    mkdirSync(join(root, "weaver-sub1"), { recursive: true });
    expect(await start()).toEqual({ child: "weaver-sub2" });
    const child = join(root, "weaver-sub2");
    expect(readFileSync(join(child, "tracked"), "utf8")).toBe("committed");
    expect(existsSync(join(child, ".git"))).toBe(true);
    expect((await create(fm, { topic_name: "helper", directory: dir, branch: "other", worktree_path: join(root, "weaver-sub3") })).error).toMatch(/project_roots/);
  });

  it.each(["other", "nested"])("keeps project_roots for a %s workspace even with the same commit", async kind => {
    const { start, root, dir, commit, fm } = managed();
    commit();
    const other = kind === "other" ? join(dir, "..", "other") : join(dir, "nested");
    execFileSync("git", ["clone", "-q", "--no-hardlinks", dir, other]);
    fm.fleetConfig.instances.weaver.working_directory = other;
    expect(await start()).toMatchObject({ error: expect.stringContaining("not under project_roots") });
    expect(existsSync(join(root, "weaver-sub1"))).toBe(false);
    expect(execFileSync("git", ["-C", other, "branch", "--list", "sub/*"], { encoding: "utf8" })).toBe("");
  });

  it.each(["config link", "GIT_DIR", "core.worktree"])("refuses Git redirection via %s", async kind => {
    const { start, root, dir, commit, dataDir, git } = managed();
    commit();
    if (kind === "config link") {
      const config = join(dir, ".git", "config");
      const moved = join(dataDir, "moved-config");
      renameSync(config, moved);
      symlinkSync(moved, config, "file");
    } else if (kind === "GIT_DIR") {
      // Even a matching override must fail independently of the Git realpath checks.
      vi.stubEnv("GIT_DIR", join(dir, ".git"));
    } else git("config", "core.worktree", join(dataDir, "projects"));
    expect(await start()).toMatchObject({ code: "sub_topic_workspace" });
    expect(existsSync(join(root, "weaver-sub1"))).toBe(false);
  });

  it.each(["outer repository", "missing branch", "broken ref"])("does not mistake a %s for a fresh workspace", async kind => {
    const { start, dir, root, git, commit, dataDir } = managed();
    if (kind === "outer repository") {
      renameSync(join(dir, ".git"), join(dataDir, ".git"));
    } else if (kind === "missing branch") {
      commit();
      git("symbolic-ref", "HEAD", "refs/heads/missing");
    } else {
      git("symbolic-ref", "HEAD", "refs/heads/broken");
      writeFileSync(join(dir, ".git", "refs", "heads", "broken"), "invalid\n");
    }
    expect(await start()).toMatchObject({ code: "sub_topic_workspace" });
    expect(existsSync(join(root, "weaver-sub1"))).toBe(false);
  });

  it("rechecks a destination occupied after admission, just before Git could reuse it", async () => {
    const { start, root, commit, git } = managed();
    commit();
    const child = join(root, "weaver-sub1");
    const check = remotes.secureGitHubRemotesForWorktree;
    vi.spyOn(remotes, "secureGitHubRemotesForWorktree").mockImplementationOnce(async (...args) => {
      const repaired = await check(...args);
      mkdirSync(child); // Git accepts an existing empty folder.
      return repaired;
    });
    expect(await start()).toMatchObject({ code: "sub_topic_workspace" });
    expect(existsSync(child)).toBe(true);
    expect(existsSync(join(child, ".git"))).toBe(false);
    expect(git("branch", "--list", "sub/*")).toBe("");
  });

  it("rechecks the parent's folder at commit even for an unborn branch", async () => {
    const { start, fm, dataDir } = managed();
    const original = fm.lifecycle.handleCreate.bind(fm.lifecycle);
    vi.spyOn(fm.lifecycle, "handleCreate").mockImplementationOnce((...args: any[]) => {
      fm.fleetConfig.instances.weaver.working_directory = join(dataDir, "projects");
      return original(...args);
    });
    expect(await start()).toMatchObject({ code: "sub_topic_workspace" });
    expect(fm.fleetConfig.instances["weaver-sub1"]).toBeUndefined();
    expect(fm.lifecycle.start).not.toHaveBeenCalled();
  });

  it("never checks out an existing branch when both the slug and fallback are taken", async () => {
    const { start, root, commit, git } = managed();
    commit();
    git("branch", "sub/weaver/plan");
    git("branch", "sub/weaver/plan-weaver-sub1");
    expect(await start()).toMatchObject({ code: "sub_topic_workspace" });
    expect(existsSync(join(root, "weaver-sub1"))).toBe(false);
  });

  it.each(["occupied", "foreign", "sibling"])("rejects a changed %s path at the lifecycle boundary", async kind => {
    const { start, root, dir, commit, fm, git } = managed();
    commit();
    const original = fm.lifecycle.handleCreate.bind(fm.lifecycle);
    vi.spyOn(fm.lifecycle, "handleCreate").mockImplementation((...args: any[]) => {
      if (kind === "occupied") mkdirSync(args[0].worktree_path);
      if (kind === "foreign") fm.fleetConfig.instances.weaver.working_directory = join(dir, "..", "someone-else");
      if (kind === "sibling") args[0].worktree_path = join(root, "weaver-sub2");
      return original(...args);
    });
    expect(await start()).toMatchObject({ code: "sub_topic_workspace" });
    expect(fm.fleetConfig.instances["weaver-sub1"]).toBeUndefined();
    expect(git("branch", "--list", "sub/*")).toBe("");
    expect(existsSync(join(root, "weaver-sub1", ".git"))).toBe(false);
    expect(existsSync(join(root, "weaver-sub2"))).toBe(false);
  });

  it.each(["workspaces", "parent", "destination", "gitfile", "gitlink", "commondir"])("refuses redirected %s", async kind => {
    const { start, root, dir, commit, dataDir } = managed();
    commit();
    const git = join(dir, ".git");
    if (kind === "commondir") writeFileSync(join(git, "commondir"), ".\n");
    else if (kind === "destination") symlinkSync(join(dataDir, "projects"), root, "junction");
    else {
      const path = kind === "parent" ? dir : kind === "workspaces" ? join(dataDir, "workspaces") : git;
      const moved = join(dataDir, "moved");
      renameSync(path, moved);
      if (kind === "gitfile") writeFileSync(path, "gitdir: " + moved + "\n");
      else symlinkSync(moved, path, "junction");
    }
    expect(await start()).toMatchObject({ code: "sub_topic_workspace" });
    expect(existsSync(join(root, "weaver-sub1"))).toBe(false);
  });
});
