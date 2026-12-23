/**
 * M-5362 (the user's decisions): AgEnD answers Yes to every folder-trust question Claude Code asks about an agent's folder:
 * the folder, its repository, a repository that holds the home folder, every listed worktree. Real screens of Claude Code
 * 2.1.355, captured offline at 120 and 60 columns with a scratch home (/home/u) and a dummy sign-in; `-down` is after one Down.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import type { RuntimeDialog, StartupDialog } from "../src/backend/types.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.355-m5362-${name}.pane.txt`, import.meta.url), "utf8");
const roots: string[] = [];
const previous = process.env.CLAUDE_CONFIG_DIR;
afterEach(() => {
  if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tables = (b: ClaudeCodeBackend) => [b.getStartupDialogs(), b.getRuntimeDialogs()] as Array<Array<StartupDialog | RuntimeDialog>>;
const act = (screen: string, b = new ClaudeCodeBackend("/tmp/agend-claude-m5362-fixture")) => tables(b).map(t => {
  const d = t.find(e => (e.isActive ? e.isActive(screen) : e.pattern.test(screen)));
  return d ? (d.holdOnly ? "hold" : d.keys) : null;
});
const TITLES = {
  "home-repo-subfolder": "Trust this repository and your home folder?",
  "home-is-repo": "Trust this folder?",
  "home-plain": "Trust this folder?",
  "linked-worktree": "Trust this repository?",
  "bare-worktree-inside": "Trust this repository?",
  "bare-dotgit-worktree-in-home": "Trust this repository and your home folder?",
  "separate-gitdir-worktree": "Trust every worktree listed in this folder, now or later?",
} as const;
const SCREENS = Object.entries(TITLES).flatMap(([name, title]) => (name === "home-plain" ? ["120"] : ["120", "60"]).map(width => [`${name}-${width}`, title] as const));

describe("M-5362: Claude Code's folder-trust questions are answered Yes", () => {
  it.each(SCREENS)("%s (%s): Down from No, then Enter on Yes, in both tables", (name, title) => {
    expect(pane(name)).toContain(title);
    expect(act(pane(name))).toEqual([["Down"], ["Down"]]);
    expect(pane(`${name}-down`)).toMatch(/^ ❯ Yes, /m);
    expect(act(pane(`${name}-down`))).toEqual([["Enter"], ["Enter"]]);
  });

  it("the folder the agent was launched in does not change the answer (a subfolder of a repository)", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "agend-m5362-"))); roots.push(root);
    process.env.CLAUDE_CONFIG_DIR = join(root, "config");
    mkdirSync(join(root, "repo", ".git"), { recursive: true }); mkdirSync(join(root, "repo", "sub"));
    const b = new ClaudeCodeBackend(join(root, "inst"));
    b.preTrust(join(root, "repo", "sub"));
    for (const [name] of SCREENS) expect(act(pane(name), b), name).toEqual([["Down"], ["Down"]]);
  });

  it("what is not a known live question gets no key: a lost cursor is held, and a quoted question is not answered", () => {
    const screen = pane("home-repo-subfolder-120");
    expect(act(screen.replace("❯ No, exit", "  No, exit"))).toEqual(["hold", "hold"]);
    for (const table of tables(new ClaudeCodeBackend("/tmp/agend-claude-m5362-fixture"))) {
      const keyed = table.filter(d => (d.keys?.length ?? 0) > 0 && (d.isActive ? d.isActive(`${screen.trimEnd()}\n\n❯ \n`) : d.pattern.test(`${screen.trimEnd()}\n\n❯ \n`)));
      expect(keyed.map(d => d.description)).toEqual([]);
    }
  });
});
