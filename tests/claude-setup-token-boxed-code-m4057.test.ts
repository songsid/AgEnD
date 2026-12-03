/**
 * M-4057: `claude setup-token` (2.1.331–2.1.333) asks for the code in a boxed input whose label, drawn with cursor moves, reads
 * "Pastecodehereifprompted" once the escapes are stripped. AgEnD only knew `auth login`'s `Paste code here if prompted >`, so the
 * Get-a-token dialog stayed at "Waiting for you to finish signing in…" with no Authorization code field.
 * Fixture: tests/fixtures/claude-2.1.333-setup-token-code.pane.txt, the escape-stripped output of a real 2.1.333 `setup-token`
 * (240×48, scratch HOME, no network, no account), its sign-in link replaced with a synthetic one.
 */
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { structuredSignInPrompt } from "../src/structured-signin.js";
import { ClaudeSetupTokens, type SetupTokenOwner } from "../src/claude-setup-token.js";
import { createClaudeSetupTokenTransport } from "../src/claude-setup-token-transport.js";
import { LoginWindowLock } from "../src/login-window-lock.js";

const screen = readFileSync(new URL("./fixtures/claude-2.1.333-setup-token-code.pane.txt", import.meta.url), "utf8");
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it("the 2.1.333 setup-token screen is the code step, with its sign-in link", () => {
  const prompt = structuredSignInPrompt("claude-code", screen);
  expect(prompt.phase).toBe("code");
  expect(prompt.phase === "code" && prompt.url).toMatch(/^https:\/\/claude\.ai\/oauth\/authorize\?code=true&client_id=00000000-/);
});

it("2.1.334 (M-4089): the same boxed code step; offline its link is the short `authorize?<43-character id>` form, read as the link", () => {
  // tests/fixtures/claude-2.1.334-setup-token-code.pane.txt: the same offline capture (2.1.333 prints the short form too there),
  // its link id replaced with a synthetic one of the same shape.
  const v334 = readFileSync(new URL("./fixtures/claude-2.1.334-setup-token-code.pane.txt", import.meta.url), "utf8");
  expect(v334).toContain("WelcometoClaudeCodev2.1.334");
  expect(v334).toContain("Pastecodehereifprompted");
  expect(structuredSignInPrompt("claude-code", v334)).toEqual({ phase: "code", url: "https://claude.ai/oauth/authorize?SYNTHETICsetupTokenLinkSYNTHETICxxxxxxxxxxx" });
});

it("the boxed field is read only when it ends the screen, and with its label", () => {
  const box = (label: string) => `https://claude.ai/oauth/authorize?code=true\n${label}\n╭──────╮\n│ │\n╰──────╯\n`;
  expect(structuredSignInPrompt("claude-code", box("Paste code here if prompted")).phase).toBe("code");
  expect(structuredSignInPrompt("claude-code", box("Pastecodehereifprompted")).phase).toBe("code");
  expect(structuredSignInPrompt("claude-code", box("Type something")).phase).toBe("authorization");           // another boxed prompt
  expect(structuredSignInPrompt("claude-code", box("Paste code here if prompted") + "Signing in…\n").phase).toBe("authorization");
  expect(structuredSignInPrompt("codex", box("Paste code here if prompted")).phase).not.toBe("code");      // claude-code only
  // `auth login`'s one-line prompt still reads as before.
  expect(structuredSignInPrompt("claude-code", "https://claude.ai/oauth/authorize?code=true\nPaste code here if prompted >").phase).toBe("code");
});

it("Get a token for me reaches the Authorization code step on 2.1.333's screen, and the code is typed into it once", async () => {
  vi.useFakeTimers();
  let options: any; const sent: string[] = [];
  const native: any = { start: vi.fn(async (v: any) => { options = v; }), capture: vi.fn(async () => { throw Error("raw capture forbidden"); }),
    paneStatus: vi.fn(async () => ({ alive: true })), sendInput: vi.fn(async (_s: string, bytes: Buffer) => { sent.push(Buffer.from(bytes).toString("utf8")); }), kill: vi.fn(async () => {}) };
  const owner: SetupTokenOwner = { handle: "fixture-session", actor: { adapterId: "host", userId: "operator" }, current: () => true };
  const controller = new ClaudeSetupTokens({ lock: new LoginWindowLock(), metadata: () => ({ revision: 1 }) as any,
    transport: () => createClaudeSetupTokenTransport({ native, env: { PATH: "/usr/bin" } }), commit: vi.fn() as any });
  const started = await controller.operation(owner, { operation: "start", profile: null, revision: 1 });
  options.onOutput(Buffer.from(screen));
  await vi.advanceTimersByTimeAsync(1500);
  const view = await controller.operation(owner, { operation: "read", id: started.login.id });
  expect(view.login.phase).toBe("code"); expect((view.login as any).canAct).toBe(true);
  expect(view.login.url).toMatch(/^https:\/\/claude\.ai\/oauth\/authorize\?/);
  await controller.operation(owner, { operation: "input", id: view.login.id, revision: view.login.revision, action: { kind: "code", value: "SYNTHETIC-code#state" } });
  expect(sent.join("")).toBe("SYNTHETIC-code#state\r");
  await controller.close();
});
