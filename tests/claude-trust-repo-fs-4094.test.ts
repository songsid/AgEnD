/**
 * M-4094 (defence in depth after #4735): the Claude trust dialog's scope is also read from the filesystem. A launch
 * folder inside a git repository whose root is another folder holds the trust dialog for a person even when the pane
 * shows only the short label and no repository text (a build or width that leaves it out). A plain folder and the
 * repository root keep today's folder-scope answers. Panes: the real 2.1.333 plain-folder trust dialog (short label, no
 * repository text) and the 2.1.334 repository-scope captures from #4735.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeEnclosingRepositoryRoot, claudeTrustDialogState, claudeTrustRepositoryScope } from "../src/backend/claude-code.js";

const pane = (name: string, v: string) => readFileSync(new URL(`./fixtures/claude-${v}-${name}.pane.txt`, import.meta.url), "utf8");
/** The short-label trust dialog with no repository text (a real 2.1.333 plain-folder capture). */
const SHORT = pane("trust-dialog", "2.1.333");
const SHORT_ON_ACCEPT = SHORT.replace(/^ ❯ No, exit$/m, "   No, exit").replace(/^ {3}Yes, I trust this folder$/m, " ❯ Yes, I trust this folder");

let root: string, prevConfigDir: string | undefined;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agend-4094-")));
  // preTrust writes `.claude.json`: into this scratch folder, never the real home.
  prevConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(root, "config");
});
afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevConfigDir;
  rmSync(root, { recursive: true, force: true });
});

/** `<root>/repo` with a `.git` directory (or a worktree's `.git` file), and `<root>/repo/pkg/sub`. */
function repo(gitFile = false) {
  const top = join(root, "repo"), sub = join(top, "pkg", "sub");
  mkdirSync(sub, { recursive: true });
  if (gitFile) writeFileSync(join(top, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n"); else mkdirSync(join(top, ".git"));
  return { top, sub };
}
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean; parkedAdvice?: string };
/** What each table does with a pane for a backend launched in `dir`: its keys, "hold", or null. */
function launchedIn(dir: string) {
  const backend = new ClaudeCodeBackend(join(root, "inst"));
  backend.preTrust(dir);
  const tables = [backend.getStartupDialogs(), backend.getRuntimeDialogs()] as Dialog[][];
  return {
    backend,
    answer: (p: string) => tables.map(t => {
      const d = t.find(e => e.isActive ? e.isActive(p) : e.pattern.test(p));
      return d === undefined ? null : d.holdOnly ? `hold:${d.parkedAdvice ?? ""}` : d.keys;
    }),
  };
}

describe("M-4094: the trust dialog's repository scope from the filesystem", () => {
  it("the fixture is a short-label trust dialog with no repository text (what the pane alone reads as a plain folder)", () => {
    expect(claudeTrustDialogState(SHORT)).toMatchObject({ active: true, cursor: "decline", declineLabel: "No, exit" });
    expect(claudeTrustRepositoryScope(SHORT)).toBe(false);
    expect(claudeTrustDialogState(SHORT_ON_ACCEPT).cursor).toBe("accept");
  });

  it("launched in a subfolder of a repository: the short-label dialog is held in both tables, at either cursor, no key", () => {
    const { sub, top } = repo();
    expect(claudeEnclosingRepositoryRoot(sub)).toBe(top);
    const { answer } = launchedIn(sub);
    expect(answer(SHORT)).toEqual(["hold:claude-repo-trust", "hold:claude-repo-trust"]);
    expect(answer(SHORT_ON_ACCEPT)).toEqual(["hold:claude-repo-trust", "hold:claude-repo-trust"]);
    // The pane's own repository wording is held too, as before.
    expect(answer(pane("trust-repo-subfolder-40", "2.1.334"))).toEqual(["hold:claude-repo-trust", "hold:claude-repo-trust"]);
  });

  it("a worktree's .git file marks the repository too, and a symlinked launch folder is resolved first", () => {
    const { sub, top } = repo(true);
    expect(claudeEnclosingRepositoryRoot(sub)).toBe(top);
    expect(launchedIn(sub).answer(SHORT)).toEqual(["hold:claude-repo-trust", "hold:claude-repo-trust"]);
    const link = join(root, "link-to-sub");
    symlinkSync(sub, link);
    expect(claudeEnclosingRepositoryRoot(link)).toBe(top);
    expect(launchedIn(link).answer(SHORT)).toEqual(["hold:claude-repo-trust", "hold:claude-repo-trust"]);
  });

  it("a plain folder and the repository root keep today's answers: Down from No, exit; Enter on Yes", () => {
    const { top } = repo();
    const plain = join(root, "plain");
    mkdirSync(plain);
    for (const dir of [plain, top]) {
      expect(claudeEnclosingRepositoryRoot(dir), dir).toBeNull();
      const { answer } = launchedIn(dir);
      expect(answer(SHORT), dir).toEqual([["Down"], ["Down"]]);
      expect(answer(SHORT_ON_ACCEPT), dir).toEqual([["Enter"], ["Enter"]]);
      // The pane's repository wording still holds, whatever the folder (#4735).
      expect(answer(pane("trust-repo-subfolder", "2.1.334")), dir).toEqual(["hold:claude-repo-trust", "hold:claude-repo-trust"]);
    }
  });

  it("the scope follows the latest launch: a later launch in a plain folder answers again", () => {
    const { sub } = repo();
    const plain = join(root, "plain");
    mkdirSync(plain);
    const { backend, answer } = launchedIn(sub);
    expect(answer(SHORT)[0]).toBe("hold:claude-repo-trust");
    backend.preTrust(plain);
    expect(answer(SHORT)).toEqual([["Down"], ["Down"]]);
    backend.preTrust(sub);
    expect(answer(SHORT)[0]).toBe("hold:claude-repo-trust");
  });

  it("no launch folder known (a backend never launched, as a native pane's detectors): today's answers", () => {
    const backend = new ClaudeCodeBackend(join(root, "inst"));
    const d = backend.getStartupDialogs().find(e => (e.isActive ? e.isActive(SHORT) : e.pattern.test(SHORT)))!;
    expect(d.keys).toEqual(["Down"]);
  });
});

describe("M-4094: the tables read without an instance", () => {
  it("getStartupDialogs / getRuntimeDialogs called on no instance answer as today and never throw", () => {
    for (const read of [ClaudeCodeBackend.prototype.getStartupDialogs, ClaudeCodeBackend.prototype.getRuntimeDialogs]) {
      const table = read.call(null) as Array<{ pattern: RegExp; isActive?: (p: string) => boolean; keys?: string[] }>;
      const d = table.find(e => (e.isActive ? e.isActive(SHORT) : e.pattern.test(SHORT)))!;
      expect(d.keys).toEqual(["Down"]);
    }
  });
});
