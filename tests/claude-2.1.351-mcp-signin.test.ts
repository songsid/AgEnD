/**
 * Claude Code 2.1.351 audit (M-4720; the 2.1.348 → 2.1.351 CLI watch). Two screens:
 *
 * 1. 2.1.349 added a modal when an MCP server or a claude.ai connector asks for authentication during a tool call:
 *    `"<server>" needs you to sign in to use this tool. Sign in now?` (options `Sign in to "<server>"` and a decline, "The
 *    tool call fails with the permission error; other tools keep working"), and a step-up variant `… needs additional
 *    permissions for this tool (it asked for the scope "…"). Re-authenticate now?` (`Re-authenticate in browser`).
 *    LIVE CAPTURE WAS NOT POSSIBLE: in the isolated offline rig (scripts/manual/claude-version-audit/m4720-screens.sh, four
 *    runs: a local HTTP MCP server signed in through /mcp, then its tool call answered 401 with refresh refused) 2.1.351
 *    showed no modal; the call just failed ("needs you to sign in again (run /mcp to re-authenticate)") with a
 *    "⚠ 1 MCP server needs authentication · run /mcp" header — the modal sits behind a remote feature flag that stays off
 *    offline. So the modal fixtures here are SYNTHETIC (`*.SYNTHETIC.pane.txt`): the binary's exact strings in Claude's
 *    usual selection-dialog layout. The entry matches the question and an affirmative option row only, holds, never
 *    presses Enter (that signs in, opening a browser on the fleet's host), never declines on its own, and offers a person
 *    Skip (Esc) on Needs you, where the M-4600 connector sign-in line names the server.
 *    The offline rig's own screen is the live fixture claude-2.1.351-mcp-signin-offline-failed: a ready, idle pane.
 *
 * 2. 2.1.349 changed the sandbox's network prompt. Under AgEnD's production bypass flag the request goes to the sandbox
 *    proxy with no card (live: claude-2.1.351-sandbox-bypass-after, a ready idle pane). Without the bypass flag a Bash
 *    permission card comes first (live: claude-2.1.351-sandbox-default-bash-card, the same on 2.1.348): already held by the
 *    Bash permission entry, so the pane is not deliverable.
 * Isolation: no tmux, no CLI, no network, no account.
 */
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, CLAUDE_MCP_SIGNIN_PATTERN, claudeMcpSigninActive, claudeMcpSigninServer, claudeMcpSigninSkipCard } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { setLocale, t } from "../src/locale.js";
import type { Logger } from "../src/logger.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.351-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.351-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean; blocksDelivery?: boolean; inputBlocked?: boolean; parkedAdvice?: string; remoteCard?: (p: string) => unknown };
const acting = (p: string) => (backend.getRuntimeDialogs() as Dialog[]).filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p)));
const SIGNIN = "Claude MCP server sign-in — waiting for a person, never answered by AgEnD";
const logger = pino({ level: "silent" }) as Logger;
const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); setLocale("en"); });

describe("M-4720: the MCP sign-in modal (SYNTHETIC fixtures from the 2.1.351 binary's strings)", () => {
  for (const name of ["mcp-signin-modal.SYNTHETIC", "mcp-stepup-modal.SYNTHETIC", "mcp-signin-modal-narrow.SYNTHETIC"]) {
    it(`${name}: held by the M-4720 entry alone — no keys, never Enter, delivery blocked`, () => {
      const p = pane(name);
      expect(CLAUDE_MCP_SIGNIN_PATTERN.test(p)).toBe(true);
      expect(claudeMcpSigninActive(p)).toBe(true);
      const hits = acting(p);
      expect(hits.map(d => d.description)).toEqual([SIGNIN]);
      expect(hits.map(d => [d.keys, d.holdOnly, d.blocksDelivery, d.inputBlocked, d.parkedAdvice])).toEqual([[[], true, true, true, "claude-mcp-signin"]]);
      for (const table of [backend.getStartupDialogs() as Dialog[], backend.getRuntimeDialogs() as Dialog[]]) {
        expect(table.filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p))).flatMap(d => d.keys ?? [])).not.toContain("Enter");
      }
      expect(claudeMcpSigninServer(p)).toBe("authsrv");
    });
  }
  it("a person's card offers only Skip, which presses Esc (the decline): never Enter, never 'Sign in'", () => {
    for (const name of ["mcp-signin-modal.SYNTHETIC", "mcp-stepup-modal.SYNTHETIC"]) {
      const card = claudeMcpSigninSkipCard(pane(name))!;
      expect(card.options.map(o => [o.title, o.submitKey])).toEqual([["Skip (the tool call fails)", "Escape"]]);
      expect([card.humanOnly, card.noSkip]).toEqual([true, true]);
      expect(card.question).toMatch(/^"authsrv" needs (you to sign in to use this tool\. Sign in now|additional permissions for this tool .*Re-authenticate now)\?$/);
    }
    setLocale("zh-TW");
    expect(claudeMcpSigninSkipCard(pane("mcp-signin-modal.SYNTHETIC"))!.options.map(o => [o.title, o.submitKey])).toEqual([["略過（這次工具呼叫會失敗）", "Escape"]]);
    setLocale("en");
    expect(claudeMcpSigninSkipCard(pane("mcp-signin-modal-narrow.SYNTHETIC"))!.question).toBe("\"authsrv\" needs you to sign in to use this tool. Sign in now?");
  });
  it("the question quoted in the chat (no option row under it, a ready prompt after) is not the modal", () => {
    const p = pane("mcp-signin-quoted.SYNTHETIC");
    expect(CLAUDE_MCP_SIGNIN_PATTERN.test(p)).toBe(true);           // the pre-filter alone would match
    expect([claudeMcpSigninActive(p), claudeMcpSigninServer(p), claudeMcpSigninSkipCard(p)]).toEqual([false, null, null]);
    expect(acting(p).map(d => d.description)).not.toContain(SIGNIN);
  });
});

describe("M-4720: the live offline screens (isolated rig, run 4)", () => {
  it("the offline modal-less failure: no dialog acts, the header warning is no modal", () => {
    const p = pane("mcp-signin-offline-failed");
    expect(p).toContain("⚠ 1 MCP server needs authentication · run /mcp");
    expect(p).toContain("Called authsrv · 1 failed");
    expect([claudeMcpSigninActive(p), acting(p).length]).toEqual([false, 0]);
  });
  it("the sandbox under the bypass flag: no card, nothing held", () => {
    expect(acting(pane("sandbox-bypass-after")).length).toBe(0);
  });
  it("the sandbox without bypass: the Bash permission card first, held by the existing entry (not the sign-in one)", () => {
    const hits = acting(pane("sandbox-default-bash-card"));
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every(d => d.blocksDelivery === true && (d.keys ?? []).length === 0)).toBe(true);
    expect(hits.map(d => d.description)).not.toContain(SIGNIN);
  });
});

describe("M-4720: Needs you lists the held modal with the M-4600 connector sign-in line", () => {
  const daemon = () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4720-")); dirs.push(dir);
    return new Daemon("worker", { working_directory: dir, log_level: "silent", backend: "claude-code" } as any, dir, false, undefined, undefined, logger) as any;
  };
  const entry = () => (backend.getRuntimeDialogs() as Dialog[]).find(d => d.description === SIGNIN)!;

  it("reported after the parked delay: connectorSignin names the server; Needs you shows connector_signin", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const d = daemon(), p = pane("mcp-signin-modal.SYNTHETIC"), changes: boolean[] = [];
    d.on("connector_signin", (e: { held: boolean }) => changes.push(e.held));
    vi.setSystemTime(1_000_000);
    d.trackDialogParked(entry(), p);
    expect(d.connectorSignin()).toBeNull();                      // not reported yet
    vi.setSystemTime(1_000_000 + 61_000);
    d.trackDialogParked(entry(), p);
    expect(d.connectorSignin()).toEqual({ connectors: ["authsrv"], since: 1_000_000 });
    expect(changes).toEqual([true]);
    const items = deriveNeedsYou({ prompts: [], deliveries: [], ownerOf: () => "w", instances: [{ name: "worker", connectorSignin: d.connectorSignin() }] } as any);
    expect(items.filter((i: any) => i.reason === "connector_signin").map((i: any) => i.connectorSignin)).toEqual([{ connectors: ["authsrv"] }]);
    d.trackDialogParked(null, "");                                // the modal is gone from the pane
    expect([d.connectorSignin(), changes]).toEqual([null, [true, false]]);
  });

  it("the parked notice says what each choice does, in both languages (copy owned by the fleet)", () => {
    expect(t("inst.dialog_parked_claude_mcp_signin", "worker")).toMatch(/MCP server's sign-in question.*won't answer it.*tool call then fails/);
    setLocale("zh-TW");
    expect(t("inst.dialog_parked_claude_mcp_signin", "worker")).toMatch(/MCP 伺服器登入問題.*不會自動回答.*工具呼叫會失敗/);
    expect(t("inst.dialog_parked_claude_mcp_signin", "worker")).not.toContain("；");
  });
});
