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
import { ClaudeCodeBackend, CLAUDE_MCP_SIGNIN_PATTERN, claudeMcpSignin, claudeMcpSigninActive, claudeMcpSigninServer, claudeMcpSigninSkipCard } from "../src/backend/claude-code.js";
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

describe("M-4720 (Prism #5438): one match decides — controls", () => {
  const modal = pane("mcp-signin-modal.SYNTHETIC"), stepup = pane("mcp-stepup-modal.SYNTHETIC");
  const none = (p: string) => expect([claudeMcpSigninActive(p), claudeMcpSigninServer(p), claudeMcpSigninSkipCard(p)]).toEqual([false, null, null]);
  it("the quoted fixture cut before its first horizontal rule (the answer still streaming) is not the modal", () => {
    const q = pane("mcp-signin-quoted.SYNTHETIC");
    none(q.slice(0, q.indexOf("─")));
  });
  it("an option label inside prose on its row, or prose rows quoting the question, is not the modal", () => {
    none(modal.replace(' ❯ 1. Sign in to "authsrv"', ' You could pick Sign in to "authsrv" here'));
    none(' ▐▛███▛█   Claude Code v2.1.351\n\n● The modal reads:\n"authsrv" needs you to sign in to use this tool. Sign in now?\nand then you pick an option.\n\n❯ \n');
  });
  it("an older question above the current modal never names the server: the current one does", () => {
    const p = modal.replace(" \"authsrv\" needs you to sign in", " \"old\" needs you to sign in to use this tool. Sign in now?\n\n \"authsrv\" needs you to sign in");
    expect(claudeMcpSignin(p)).toMatchObject({ variant: "signin", server: "authsrv" });
    expect(claudeMcpSigninSkipCard(p)!.question).toBe('"authsrv" needs you to sign in to use this tool. Sign in now?');
  });
  it("the option must pair with the question: a step-up prefix with a bare option, or the other server's or variant's option, is not it", () => {
    none(' ▐▛███▛█   Claude Code v2.1.351\n\n "authsrv" needs additional permissions for this tool\n\n ❯ 1. Re-authenticate in browser\n   2. No\n');
    none(modal.replace('Sign in to "authsrv"', 'Sign in to "other"'));
    none(modal.replace('Sign in to "authsrv"', "Re-authenticate in browser"));
    none(stepup.replace("Re-authenticate in browser", 'Sign in to "authsrv"'));
  });
  it("a ready prompt or a new question after the option row ends it", () => {
    none(`${modal}\n${"─".repeat(40)}\n❯ \n`);
  });
  it("wrapped option labels, both variants (an actual option row still required)", () => {
    const w1 = modal.replace(' ❯ 1. Sign in to "authsrv"', ' ❯ 1. Sign in to\n      "authsrv"');
    const w2 = stepup.replace(" ❯ 1. Re-authenticate in browser", " ❯ 1. Re-authenticate in\n      browser");
    const w3 = modal.replace(/authsrv/g, "a-very-long-mcp-server-name").replace(' ❯ 1. Sign in to "a-very-long-mcp-server-name"', ' ❯ 1. Sign in to "a-very-long-mcp-\n      server-name"');
    expect(claudeMcpSignin(w1)).toMatchObject({ variant: "signin", server: "authsrv" });
    expect(claudeMcpSignin(w2)).toMatchObject({ variant: "stepup", server: "authsrv" });
    expect(claudeMcpSignin(w3)).toMatchObject({ variant: "signin", server: "a-very-long-mcp-server-name" });
    for (const p of [w1, w2, w3]) expect(acting(p).map(d => d.description)).toEqual([SIGNIN]);
    none(modal.replace(' ❯ 1. Sign in to "authsrv"', ' ❯ 1. Sign in to'));                    // the label cut short, no continuation
    none(modal.replace(' ❯ 1. Sign in to "authsrv"', ' ❯ 1. Sign in to\n      "authsrv" or not'));
  });
  it("Prism #5438 r2: a transcript quote above the live M-4095 tool card — only the tool card acts", () => {
    const tool = readFileSync(new URL("./fixtures/claude-2.1.340-mcp-tool-prompt-160.pane.txt", import.meta.url), "utf8");
    const rule = tool.indexOf("─");
    const quote = '● The prompt reads:\n "authsrv" needs you to sign in to use this tool. Sign in now?\n Sign in to "authsrv"\n';
    const combined = tool.slice(0, rule) + quote + tool.slice(rule);
    none(combined);
    const hits = acting(combined).map(d => d.description);
    expect(hits).not.toContain(SIGNIN);
    expect(hits).toEqual(acting(tool).map(d => d.description));
    expect(hits.length).toBe(1);
    // A numbered quote is still followed by the tool card's live region (its rule, its question): not the modal either.
    none(tool.slice(0, rule) + quote.replace(' Sign in to "authsrv"', ' 1. Sign in to "authsrv"') + tool.slice(rule));
  });
  it("Prism #5438 r2: the quote followed by prose and a spinner is not the modal", () => {
    none(' ▐▛███▛█   Claude Code v2.1.351\n\n● The prompt reads:\n "authsrv" needs you to sign in to use this tool. Sign in now?\n Sign in to "authsrv"\n\n  It asks before the tool call.\n\n✻ Thinking…\n');
    none(' ▐▛███▛█   Claude Code v2.1.351\n\n● The prompt reads:\n "authsrv" needs you to sign in to use this tool. Sign in now?\n 1. Sign in to "authsrv"\n\n  It asks before the tool call.\n\n✻ Thinking…\n');
  });
  it("Prism #5438 r2: the quoted server alone on its row, `needs` on the next — both variants, pairing kept", () => {
    const w1 = modal.replace('"authsrv" needs', '"authsrv"\n needs');
    const w2 = stepup.replace('"authsrv" needs', '"authsrv"\n needs');
    expect(claudeMcpSignin(w1)).toMatchObject({ variant: "signin", server: "authsrv", question: '"authsrv" needs you to sign in to use this tool. Sign in now?' });
    expect(claudeMcpSignin(w2)).toMatchObject({ variant: "stepup", server: "authsrv" });
    for (const p of [w1, w2]) expect(acting(p).map(d => d.description)).toEqual([SIGNIN]);
    none(w1.replace('Sign in to "authsrv"', 'Sign in to "other"'));
    none(w2.replace("Re-authenticate in browser", 'Sign in to "authsrv"'));
  });
  it("identity carries variant, server and question (the dialog's requestIdentity)", () => {
    const entry = (backend.getRuntimeDialogs() as any[]).find(d => d.description === SIGNIN);
    expect(entry.requestIdentity(modal)).toBe('claude-mcp-signin\nsignin\nauthsrv\n"authsrv" needs you to sign in to use this tool. Sign in now?');
    expect(entry.requestIdentity(stepup)).toMatch(/^claude-mcp-signin\nstepup\nauthsrv\n/);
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

  it("one modal replaced by another without a blank scan: the old one goes at once, the new one waits its own delay", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const d = daemon(), p = pane("mcp-signin-modal.SYNTHETIC"), q = p.replace(/authsrv/g, "newserver"), changes: boolean[] = [];
    d.on("connector_signin", (e: { held: boolean }) => changes.push(e.held));
    vi.setSystemTime(1_000_000); d.trackDialogParked(entry(), p);
    vi.setSystemTime(1_061_000); d.trackDialogParked(entry(), p);
    expect(d.connectorSignin()).toEqual({ connectors: ["authsrv"], since: 1_000_000 });
    vi.setSystemTime(1_122_000); d.trackDialogParked(entry(), q);           // replaced: before the new one's delay
    expect(d.connectorSignin()).toBeNull();
    expect(changes).toEqual([true, false]);
    vi.setSystemTime(1_183_000); d.trackDialogParked(entry(), q);           // after it
    expect(d.connectorSignin()).toEqual({ connectors: ["newserver"], since: 1_122_000 });
    expect(changes).toEqual([true, false, true]);
  });
  it("a replacement inside the first modal's delay restarts the clock (no report for the first, none early for the second)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const d = daemon(), p = pane("mcp-signin-modal.SYNTHETIC"), q = p.replace(/authsrv/g, "newserver");
    vi.setSystemTime(2_000_000); d.trackDialogParked(entry(), p);
    vi.setSystemTime(2_030_000); d.trackDialogParked(entry(), q);
    vi.setSystemTime(2_065_000); d.trackDialogParked(entry(), q);
    expect(d.connectorSignin()).toBeNull();
    vi.setSystemTime(2_091_000); d.trackDialogParked(entry(), q);
    expect(d.connectorSignin()).toEqual({ connectors: ["newserver"], since: 2_030_000 });
  });

  it("the parked notice says what each choice does, in both languages (copy owned by the fleet)", () => {
    expect(t("inst.dialog_parked_claude_mcp_signin", "worker")).toMatch(/MCP server's sign-in question.*won't answer it.*tool call then fails/);
    setLocale("zh-TW");
    expect(t("inst.dialog_parked_claude_mcp_signin", "worker")).toMatch(/MCP 伺服器登入問題.*不會自動回答.*工具呼叫會失敗/);
    expect(t("inst.dialog_parked_claude_mcp_signin", "worker")).not.toContain("；");
  });
});
