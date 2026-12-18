/**
 * Claude Code 2.1.352 audit (M-4781; the CLI watch's MAJOR, hard=7; the host already runs it). The precheck flagged:
 * - two resume "variants": "no main-conversation context to" (2.1.352: a new internal error on a subagent-wake path,
 *   "the session is ending, or there is no main-conversation context to resume from") and "Continuing this conversation"
 *   (the account-switch text, in 2.1.351 too). resumeMissingPattern's and COLD_RESUME_TITLE's literals are unchanged;
 * - a standalone "Trust this folder?" (2.1.352; beside a pre-started process's claim and "To trust this folder, first make
 *   the window taller");
 * - a consent row "Yes, and always allow access to <x> from this project's .mcp.json" (2.1.351: "… from this project").
 * Real panes from the isolated audit rig (scripts/manual/claude-version-audit m4781-screens.sh, OLD=351 NEW=352: loopback
 * only, a private tmux socket, scratch homes, a mock API), the same scenario on both versions: the trust dialog in a plain
 * folder, a repository root, a repository subfolder (160 and 60 columns) and a 12-row window; a Read outside the folder;
 * a project .mcp.json server's approval and its tool's permission card; `--resume` of an id with no session.
 * Every 2.1.352 screen matches its 2.1.351 one (only the launch folder and a spinner frame differ), so AgEnD does the same
 * on both: these pin that, and what it does. The changed consent row and "Trust this folder?" appeared on none of these
 * paths (nor in the live fleet's panes since the host moved to 2.1.352).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeMcpToolPrompt } from "../src/backend/claude-code.js";

const pane = (v: "351" | "352", name: string) => readFileSync(new URL(`./fixtures/claude-2.1.${v}-m4781-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.352-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean };
const tables = () => [backend.getStartupDialogs(), backend.getRuntimeDialogs()] as Dialog[][];
/** What each table does on a pane: the first entry that acts (the watchers' order) — its keys, "hold", or null. */
const answer = (p: string) => tables().map(t => { const d = t.find(e => (e.isActive ? e.isActive(p) : e.pattern.test(p))); return d ? { what: d.description, act: d.holdOnly ? "hold" : d.keys } : null; });

const SCENES = ["trust-plain", "trust-repo-root", "trust-repo-subfolder", "trust-repo-subfolder-60", "trust-plain-12rows",
  "read-outside-card", "mcp-json-approval", "mcp-json-tool-card", "resume-missing-id"];

describe("M-4781: Claude Code 2.1.352 — AgEnD does on every audited screen what it does on 2.1.351", () => {
  for (const s of SCENES) {
    it(`${s}: the same answer from the startup and runtime tables on both versions`, () => {
      expect(answer(pane("352", s))).toEqual(answer(pane("351", s)));
    });
  }
});

describe("M-4781: what that is on 2.1.352", () => {
  it("the trust dialog keeps its 2.1.351 title and rows (no \"Trust this folder?\"), in every case incl. 12 rows", () => {
    for (const s of ["trust-plain", "trust-repo-root", "trust-repo-subfolder", "trust-repo-subfolder-60", "trust-plain-12rows"]) {
      const p = pane("352", s);
      expect(p, s).toContain("Accessing workspace:");
      expect(p, s).not.toContain("Trust this folder?");
      expect(answer(p)[0], s).not.toBeNull();                         // the startup table acts on it
    }
  });
  it("a plain folder is answered (keys sent); a repository subfolder is held for a person (#4735)", () => {
    const plain = answer(pane("352", "trust-plain"))[0]!, sub = answer(pane("352", "trust-repo-subfolder"))[0]!;
    expect(Array.isArray(plain.act) && plain.act.length > 0, JSON.stringify(plain)).toBe(true);
    expect(sub.act).toBe("hold");
  });
  it("the project MCP tool's card is the M-4095 card (its row 2 unchanged: \"don't ask again for … commands in …\")", () => {
    const p = pane("352", "mcp-json-tool-card");
    expect(p).toMatch(/2\. Yes, and don't ask again for authsrv — Fetch Report commands in /);
    expect(p).not.toContain(".mcp.json");                               // the changed consent row is not on this path
    expect(claudeMcpToolPrompt(p)).not.toBeNull();
  });
  it("resuming a missing id says what resumeMissingPattern already matches", () => {
    const p = pane("352", "resume-missing-id");
    expect(p).toContain("No conversation found with session ID");
    expect(backend.resumeMissingPattern().test(p)).toBe(true);
  });
});
