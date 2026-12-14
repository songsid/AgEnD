import { afterEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SchedulerDb } from "../src/scheduler/db.js";
import { workspaceChanges, workspaceHead, workspaceRoot } from "../src/agent-workspace.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function scratch() {
  const root = mkdtempSync(join(tmpdir(), "agend-review-"));
  dirs.push(root);
  return root;
}

it("compares committed and working changes from the fork, task or HEAD inside a subfolder only", async () => {
  const dir = scratch(), sub = join(dir, "work");
  mkdirSync(sub);
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args]);
  const save = () => { git("add", "."); git("commit", "-qm", "edit"); };
  const write = (p: string, value: string) => writeFileSync(join(sub, p), value + "\n");
  git("init", "-q", "-b", "main");
  write("one", "start"); save();
  const fork = await workspaceHead(dir);
  git("checkout", "-qb", "feature");
  write("one", "task"); save();
  const start = { code: "M-1", sha: await workspaceHead(sub) };
  write("two", "committed"); write(".env", "hidden"); write("../outside", "not in scope"); save();
  git("checkout", "-q", "main"); write("upstream", "remote"); save();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("tag", "other");
  git("checkout", "-q", "feature");
  // A local branch can have the same short name as a tracking ref. Also, rev-parse
  // expands a missing fully qualified name to a tag under refs/tags/refs/...
  git("branch", "origin/main", "HEAD");
  git("tag", "refs/heads/only-a-tag", "HEAD");
  write("three", "staged"); git("add", "work/three"); write("three", "unstaged"); write("four", "new");
  const ws = await workspaceRoot(sub, join(dir, "home"));
  const last = await workspaceChanges(ws);
  expect(last.files.map(f => f.path).sort()).toEqual(["four", "three"]);
  const task = await workspaceChanges(ws, "task", start);
  expect(task.patch).toContain("+committed");
  expect(task.patch).not.toContain("+task");
  expect(task.files.find(f => f.path === "two")?.adds).toBe(1);
  for (const name of ["origin/main", "refs/heads/main", "refs/remotes/origin/main"]) {
    const branch = await workspaceChanges(ws, "ref:" + name);
    expect(branch.comparison?.sha).toBe(fork);
    expect(branch.files.map(f => f.path).sort()).toEqual([".env", "four", "one", "three", "two"]);
    for (const s of ["+task", "+committed", "+unstaged", "+new"]) expect(branch.patch).toContain(s);
    expect(branch.patch).not.toMatch(/hidden|outside|remote|upstream|work\//);
  }
  expect((await workspaceChanges(ws, "ref:refs/heads/origin/main")).comparison?.sha).toBe(await workspaceHead(dir));
  expect(git("rev-parse", "--verify", "refs/heads/only-a-tag").toString().trim()).toBe(await workspaceHead(dir));
  for (const base of ["ref:refs/heads/only-a-tag", "task", "other", "ref:--help", "ref:HEAD~1", "ref:main..feature", "ref:refs/tags/other", "ref:other", "ref:main:path", "ref:main^{tree}"]) {
    await expect(workspaceChanges(ws, base)).rejects.toMatchObject({ code: "invalid" });
  }
});

it("captures once at claim, keeps the start through a pause and fences late reads after reassignment", async () => {
  const dir = scratch();
  const db = new SchedulerDb(join(dir, "scheduler.db"));
  try {
    const b = db.board;
    const actor = { kind: "person" as const, name: "Ann" };
    const calls: string[] = [];
    let finish!: (r: { root: string; sha: string }) => void;
    b.setReviewHeadReader(async owner => {
      calls.push(owner);
      if (calls.length === 1) return new Promise(resolve => { finish = resolve; });
      return { root: dir, sha: String(calls.length).repeat(40) };
    });
    b.createProject(actor, { name: "Tools" });
    const c = b.createCards(actor, { project: "Tools", cards: [{ title: "Check", assignee: "dev-a" }] }).cards[0]!;
    expect(calls).toEqual([]);
    b.moveCard({ kind: "instance", name: "dev-a" }, c.code, "claimed");
    b.updateCard(actor, c.code, { assignee: "dev-b" });
    b.updateCard(actor, c.code, { assignee: "dev-a" });
    b.moveCard(actor, c.code, "blocked", { reason: "wait" });
    b.moveCard(actor, c.code, "claimed");
    finish({ root: dir, sha: "1".repeat(40) });
    await new Promise(resolve => setImmediate(resolve));
    expect(calls).toEqual(["dev-a", "dev-b", "dev-a"]);
    expect(b.reviewBase(c.uuid, "dev-a", dir)).toBe("3".repeat(40));
    expect(b.reviewBase(c.uuid, "dev-b", dir)).toBe("2".repeat(40));
    expect(b.reviewBase(c.uuid, "dev-a", "other")).toBeNull();
  } finally { db.close(); }
});
