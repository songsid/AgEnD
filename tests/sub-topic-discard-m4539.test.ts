/**
 * M-4539 (Neon audit M-4538 #1, #2 at d8f01b15), through the real FleetManager, lifecycle and git:
 * - #1: a sub-topic's Needs you Discard removes the worktree the person reviewed on the card, checked against its digest.
 *   Work added after the card keeps everything (and the card is made again from what is there now); the card goes only
 *   once the removal is done.
 * - #2: a removal whose commit would refuse (the agent's secret store: writes held for an update trial) refuses before
 *   anything is stopped, cleaned up or discarded: the worktree, its schedules and the entry stay.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { authorizeExplicitInstanceRemoval } from "../src/instance-removal.js";
import type { SubTopicRecord } from "../src/sub-topic.js";

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });

/** A Fleet with a parent "dev" and its archived sub-topic "dev-sub1" in a real git worktree holding one new file. */
function world() {
  const home = mkdtempSync(join(tmpdir(), "agend-m4539-")); dirs.push(home);
  vi.stubEnv("AGEND_HOME", home);
  const repo = join(home, "repo"), wt = join(home, "repo-dev-sub1");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  git(repo, "worktree", "add", "-q", "-b", "sub/dev/plan", wt);
  writeFileSync(join(wt, "reviewed.txt"), "the work the person saw");
  const configPath = join(home, "fleet.yaml");
  writeFileSync(configPath, `instances:\n  dev:\n    working_directory: ${repo}\n`);
  const fm = new FleetManager(home) as any;
  fm.loadConfig(configPath);
  vi.spyOn(fm, "saveFleetConfig").mockImplementation(() => {});
  vi.spyOn(fm.lifecycle, "stop").mockResolvedValue(undefined);
  vi.spyOn(fm.lifecycle, "agentProcessGroup").mockResolvedValue(null);
  const record: SubTopicRecord = { title: "Plan", started_by: "Ann", started_at: "2026-10-01T00:00:00.000Z", state: "archived", folder: "worktree",
    branch: "sub/dev/plan", archived_at: "2026-10-02T00:00:00.000Z", archived_by: "idle" };
  fm.fleetConfig.instances["dev-sub1"] = { working_directory: wt, worktree_source: repo, parent: "dev", sub_topic: record };
  return { fm, home, repo, wt };
}

describe("M-4539 #1: Discard removes only what the person reviewed", () => {
  it("work added after the card keeps everything and makes the card again; Discard on the new card removes it", async () => {
    const w = world();
    const ctl = w.fm.subTopics();
    await ctl.sweep();                                           // retention: uncommitted work → the Needs you card
    const card = ctl.pendingDeletions()[0];
    expect(card).toMatchObject({ child: "dev-sub1", changes: 1, files: ["reviewed.txt"], preview: expect.stringMatching(/^[a-f0-9]{64}$/) });
    // Later, someone adds work in that worktree; the person then clicks Discard on the card they saw.
    writeFileSync(join(w.wt, "later.txt"), "added after the card");
    const refused = await ctl.resolvePendingDelete("dev-sub1", "discard", card.id);
    expect(refused).toMatchObject({ error: expect.stringMatching(/uncommitted/) });
    expect(readFileSync(join(w.wt, "later.txt"), "utf8")).toBe("added after the card");
    expect(existsSync(join(w.wt, "reviewed.txt"))).toBe(true);
    expect(w.fm.fleetConfig.instances["dev-sub1"]).toBeDefined();
    // The card is made again from what is there now: a new id, both files, another digest.
    const again = ctl.pendingDeletions()[0];
    expect(again).toMatchObject({ child: "dev-sub1", changes: 2, files: ["later.txt", "reviewed.txt"] });
    expect([again.id === card.id, again.preview === card.preview]).toEqual([false, false]);
    // Discard on the card that shows everything: removed, and the card goes.
    expect(await ctl.resolvePendingDelete("dev-sub1", "discard", again.id)).toEqual({ ok: true });
    expect(existsSync(w.wt)).toBe(false);
    expect(w.fm.fleetConfig.instances["dev-sub1"]).toBeUndefined();
    expect(ctl.pendingDeletions()).toEqual([]);
  });

  it.each([["committed by hand", "commit"], ["the worktree folder removed by hand", "rm"]])("work %s after the card: Discard finishes the deletion (no endless card)", async (_label, how) => {
    const w = world();
    const ctl = w.fm.subTopics();
    await ctl.sweep();
    const card = ctl.pendingDeletions()[0];
    expect(card.preview).toMatch(/^[a-f0-9]{64}$/);
    if (how === "commit") { git(w.wt, "add", "reviewed.txt"); git(w.wt, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "-m", "kept by hand"); }
    else rmSync(w.wt, { recursive: true, force: true });
    expect(await ctl.resolvePendingDelete("dev-sub1", "discard", card.id)).toEqual({ ok: true });
    expect(w.fm.fleetConfig.instances["dev-sub1"]).toBeUndefined();
    expect(ctl.pendingDeletions()).toEqual([]);
    if (how === "commit") expect(git(w.repo, "log", "--format=%s", "sub/dev/plan").trim().split("\n")[0]).toBe("kept by hand");   // the branch and its commit stay
  });

  it("a Discard that fails another way leaves the card as it was (no stranded click)", async () => {
    const w = world();
    const ctl = w.fm.subTopics();
    await ctl.sweep();
    const card = ctl.pendingDeletions()[0];
    vi.spyOn(w.fm, "agentSecretWritesHeld").mockReturnValue(true);
    new AgentSecretStore(w.home, "dev-sub1").put("API_KEY", "v", { savedBy: "test" });
    const r = await ctl.resolvePendingDelete("dev-sub1", "discard", card.id);
    expect(r).toMatchObject({ error: expect.any(String) });
    expect(ctl.pendingDeletions().map((p: any) => p.id)).toEqual([card.id]);
    expect(existsSync(join(w.wt, "reviewed.txt"))).toBe(true);
  });
});

describe("M-4558 (Fable on #5311): the removal-time digest check alone", () => {
  it("work added after both early checks (during the stop) keeps everything: the move re-checks the reviewed digest", async () => {
    const w = world();
    const ctl = w.fm.subTopics();
    await ctl.sweep();
    const card = ctl.pendingDeletions()[0];
    expect(card.preview).toMatch(/^[a-f0-9]{64}$/);
    // The stop runs after FleetManager's and the lifecycle's own checks, and before the move: only the move's check is left.
    vi.mocked(w.fm.lifecycle.stop).mockImplementation(async () => { writeFileSync(join(w.wt, "during-stop.txt"), "written while stopping"); });
    const r = await ctl.resolvePendingDelete("dev-sub1", "discard", card.id);
    expect(r).toMatchObject({ error: expect.stringMatching(/uncommitted/) });
    expect([existsSync(join(w.wt, "reviewed.txt")), existsSync(join(w.wt, "during-stop.txt"))]).toEqual([true, true]);
    expect(w.fm.fleetConfig.instances["dev-sub1"]).toBeDefined();
  });
});

describe("M-4539 #2: a removal the secret store would refuse refuses first", () => {
  it.each([["a discard (no worktree check)", { discardChanges: true }], ["a checked removal", {}]])("%s: nothing is stopped, cleaned up or discarded", async (_label, opts) => {
    const w = world();
    git(w.wt, "add", "reviewed.txt");
    git(w.wt, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "-m", "work");   // clean, for the checked one
    new AgentSecretStore(w.home, "dev-sub1").put("API_KEY", "v", { savedBy: "test" });
    vi.spyOn(w.fm, "agentSecretWritesHeld").mockReturnValue(true);
    const schedules = vi.fn(() => 0);
    w.fm.scheduler = { deleteByInstanceOrThread: schedules };
    await expect(w.fm.removeInstance("dev-sub1", authorizeExplicitInstanceRemoval("dashboard-confirmed", opts))).rejects.toThrow();
    expect(w.fm.lifecycle.stop).not.toHaveBeenCalled();
    expect(schedules).not.toHaveBeenCalled();
    expect(existsSync(join(w.wt, "reviewed.txt"))).toBe(true);
    expect(w.fm.fleetConfig.instances["dev-sub1"]).toBeDefined();
    expect(new AgentSecretStore(w.home, "dev-sub1").list().map((s: any) => s.name)).toEqual(["API_KEY"]);
    // The lifecycle's own removal (other callers) asks the same, before it stops anything.
    await expect(w.fm.lifecycle.remove("dev-sub1", authorizeExplicitInstanceRemoval("dashboard-confirmed", opts))).rejects.toThrow();
    expect(w.fm.lifecycle.stop).not.toHaveBeenCalled();
    expect(existsSync(join(w.wt, "reviewed.txt"))).toBe(true);
    // Writes released: the same removal goes through.
    vi.mocked(w.fm.agentSecretWritesHeld).mockReturnValue(false);
    await w.fm.removeInstance("dev-sub1", authorizeExplicitInstanceRemoval("dashboard-confirmed", opts));
    expect(w.fm.fleetConfig.instances["dev-sub1"]).toBeUndefined();
  });
});
