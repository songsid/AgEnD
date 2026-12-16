/**
 * M-4600 (#5372): a claude.ai connector's first sign-in blocked a Claude Code 2.1.348 turn for ~28 minutes and AgEnD
 * showed nothing. The agent called `mcp__claude_ai_Google_Drive__authenticate` (and Slides); each call waited until the
 * sign-in was done, and the transcript recorded `system` / `informational` rows marked `heldToConnectors: true` before the
 * tool results ("Signed in to claude.ai Google Drive"). Now: such a row, while an authenticate call is still open, is a
 * Needs-you item — "Waiting for a claude.ai connector sign-in (<connector>)" with the step (the link, if the row gives
 * one) — cleared by that call's tool_result, or at the turn's end.
 *
 * The fixture (claude-2.1.348-connector-signin.transcript.jsonl) follows the record shape the report describes and the
 * 2.1.348 binary's field names; the informational rows' wording is a stand-in until the reporter's real rows arrive.
 * Isolation: temp dirs; no tmux, no CLI, no network, no account.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/daemon.js";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { claudeTranscriptRecord, type TranscriptRecordEvent } from "../src/transcript-records.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { NeedsYouHub } from "../src/needs-you-hub.js";
import { setLocale, t } from "../src/locale.js";
import type { Logger } from "../src/logger.js";

const logger = pino({ level: "silent" }) as Logger;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); setLocale("en"); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-m4600-")); dirs.push(d); return d; };
const FIXTURE = readFileSync(new URL("./fixtures/claude-2.1.348-connector-signin.transcript.jsonl", import.meta.url), "utf8")
  .trim().split("\n").map(l => JSON.parse(l));
const [CALLS, HELD_DRIVE, HELD_SLIDES, RESULT_DRIVE, RESULT_SLIDES] = FIXTURE;

/** A daemon wired to a monitor the way Daemon's startup wires its own transcript monitor. */
function wired() {
  const dir = tmp();
  const daemon = new Daemon("worker", { working_directory: dir, log_level: "silent" } as any, dir, false, undefined, undefined, logger) as any;
  const monitor = new TranscriptMonitor(tmp(), logger) as any;
  monitor.on("connector_auth_call", (name: string, id: string) => daemon.noteConnectorAuthUse(name, id));
  monitor.on("tool_result", (id: string) => daemon.noteConnectorAuthResult(id));
  monitor.on("connector_signin_held", (held: unknown) => daemon.noteConnectorSigninHeld(held));
  monitor.on("user_prompt", (p: unknown) => daemon.noteClaudePrompt(p));
  monitor.on("reset", () => daemon.clearConnectorSignin());
  monitor.on("workspace_reset", () => daemon.clearConnectorSignin());
  const changes: boolean[] = [];
  daemon.on("connector_signin", (e: { held: boolean }) => changes.push(e.held));
  return { daemon, monitor, record: (e: unknown) => monitor.processEntry(e), changes };
}

describe("M-4600: the transcript records", () => {
  const events = (entry: unknown) => { const out: TranscriptRecordEvent[] = []; claudeTranscriptRecord(entry, (...e) => out.push(e)); return out; };

  it("a heldToConnectors informational row is a connector sign-in held for the person (and still the plain note)", () => {
    expect(events(HELD_DRIVE)).toEqual([
      ["connector_signin_held", { text: HELD_DRIVE.content, link: null, at: Date.parse(HELD_DRIVE.timestamp) }],
      ["system_informational", HELD_DRIVE.content, Date.parse(HELD_DRIVE.timestamp)],
    ]);
  });

  it("the row's link, if its text carries one, is the step to take (trailing punctuation left out)", () => {
    const row = { ...HELD_DRIVE, content: "Sign in to Google Drive: https://claude.ai/settings/connectors?x=1." };
    expect(events(row)[0]).toEqual(["connector_signin_held", expect.objectContaining({ link: "https://claude.ai/settings/connectors?x=1" })]);
  });

  it("…and a row with no text is still held (no link)", () => {
    const { content: _c, ...noText } = HELD_DRIVE;
    expect(events(noText)).toEqual([["connector_signin_held", { text: "", link: null, at: Date.parse(HELD_DRIVE.timestamp) }]]);
  });

  it("an ordinary informational row is not a sign-in", () => {
    expect(events({ type: "system", subtype: "informational", content: "Usage limit reached · continuing automatically at 6:53pm" })
      .map(e => e[0])).toEqual(["system_informational"]);
  });

  it("a tool_use carries its id; a claude.ai authenticate call is also its own event (with that id)", () => {
    expect(events(CALLS).filter(e => e[0] === "tool_use")).toEqual([
      ["tool_use", "mcp__claude_ai_Google_Drive__authenticate", {}, "toolu_drive01"],
      ["tool_use", "mcp__claude_ai_Google_Slides__authenticate", {}, "toolu_slides01"],
    ]);
    expect(events(CALLS).filter(e => e[0] === "connector_auth_call")).toEqual([
      ["connector_auth_call", "mcp__claude_ai_Google_Drive__authenticate", "toolu_drive01"],
      ["connector_auth_call", "mcp__claude_ai_Google_Slides__authenticate", "toolu_slides01"],
    ]);
    const other = { ...CALLS, message: { ...CALLS.message, content: [{ type: "tool_use", id: "t1", name: "mcp__github__authenticate", input: {} }] } };
    expect(events(other).map(e => e[0])).not.toContain("connector_auth_call");
  });
});

describe("M-4600: the daemon holds the sign-in while the authenticate call waits", () => {
  it("the report's sequence: both held after their rows; each cleared by its own result", () => {
    const { daemon, record, changes } = wired();
    record(CALLS);
    expect(daemon.connectorSignin(), "no row yet: an authenticate call alone is not a held sign-in").toBeNull();
    record(HELD_DRIVE);
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Drive"], since: Date.parse(HELD_DRIVE.timestamp), link: null });
    record(HELD_SLIDES);
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Drive", "Google Slides"], since: Date.parse(HELD_DRIVE.timestamp), link: null });
    record(RESULT_DRIVE);
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Slides"], since: Date.parse(HELD_SLIDES.timestamp), link: null });
    record(RESULT_SLIDES);
    expect(daemon.connectorSignin()).toBeNull();
    expect(changes).toEqual([true, true, true, false]);
  });

  it("the link a row gives is offered", () => {
    const { daemon, record } = wired();
    record(CALLS);
    record({ ...HELD_DRIVE, content: "Open https://claude.ai/settings/connectors to sign in to Google Drive" });
    expect(daemon.connectorSignin()?.link).toBe("https://claude.ai/settings/connectors");
  });

  it("a held row with no open authenticate call shows nothing", () => {
    const { daemon, record, changes } = wired();
    record(HELD_DRIVE);
    expect(daemon.connectorSignin()).toBeNull();
    expect(changes).toEqual([]);
  });

  it("only claude.ai connectors' authenticate calls: another tool (or another server's authenticate) is never held", () => {
    const { daemon, record } = wired();
    record({ ...CALLS, message: { ...CALLS.message, content: [
      { type: "tool_use", id: "t1", name: "mcp__github__authenticate", input: {} },
      { type: "tool_use", id: "t2", name: "Bash", input: { command: "ls" } }] } });
    record(HELD_DRIVE);
    expect(daemon.connectorSignin()).toBeNull();
    expect(Daemon.connectorOfAuthTool("mcp__claude_ai_Microsoft_365__authenticate")).toBe("Microsoft 365");
    expect(Daemon.connectorOfAuthTool("mcp__claude_ai_Google_Drive__complete_authentication")).toBeNull();
  });

  it("a resumed transcript's history never seeds a live sign-in (Prism on #5373: old open calls, then a live Slides call)", () => {
    const { daemon, monitor, record } = wired();
    monitor.historyBefore = Date.parse(HELD_SLIDES.timestamp);
    record(CALLS); record(HELD_DRIVE);                       // history: an old call and its old held row
    expect(daemon.connectorSignin()).toBeNull();
    record({ type: "assistant", timestamp: "2026-12-15T13:20:00.000Z", message: { role: "assistant", model: "claude-opus-5-5",
      content: [{ type: "tool_use", id: "fresh", name: "mcp__claude_ai_Google_Slides__authenticate", input: {} }] } });
    record({ ...HELD_SLIDES, timestamp: "2026-12-15T13:20:01.000Z" });
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Slides"], since: Date.parse("2026-12-15T13:20:01.000Z"), link: null });
  });

  it("a new turn clears it (the person sent something new: the old turn and its calls are over)", () => {
    const { daemon, record, changes } = wired();
    record(CALLS); record(HELD_DRIVE);
    expect(daemon.connectorSignin()?.connectors).toEqual(["Google Drive"]);
    daemon.noteClaudePrompt({ at: Date.now(), fromNewInput: true });
    expect(daemon.connectorSignin()).toBeNull();
    expect(changes).toEqual([true, false]);
    record(HELD_SLIDES);
    expect(daemon.connectorSignin(), "the old turn's open calls went with it").toBeNull();
  });

  it("Claude moving to another transcript file (the polling path's workspace_reset) clears it (Prism on #5373)", async () => {
    const { daemon, monitor, record } = wired();
    const dir = tmp();
    const { writeFileSync } = await import("node:fs");
    const oldFile = join(dir, "old.jsonl"), newFile = join(dir, "new.jsonl");
    writeFileSync(oldFile, ""); writeFileSync(newFile, "");
    record(CALLS); record(HELD_DRIVE);
    expect(daemon.connectorSignin()?.connectors).toEqual(["Google Drive"]);
    monitor.transcriptPath = oldFile;
    monitor.resolveTranscriptPath = async () => newFile;
    await monitor._doPoll();
    expect(daemon.connectorSignin()).toBeNull();
  });

  it("a row naming one open connector is that call's: Slides held, Drive returns — Slides still waits, named Slides (Prism on #5373)", () => {
    const { daemon, record } = wired();
    record(CALLS); record(HELD_SLIDES); record(RESULT_DRIVE);
    expect(daemon.connectorSignin()?.connectors).toEqual(["Google Slides"]);
    record(RESULT_SLIDES);
    expect(daemon.connectorSignin()).toBeNull();
  });

  it("…in either order (Drive held, Slides returns)", () => {
    const { daemon, record } = wired();
    record(CALLS); record(HELD_DRIVE); record(RESULT_SLIDES);
    expect(daemon.connectorSignin()?.connectors).toEqual(["Google Drive"]);
  });

  it("a row naming no single open connector holds them as a group: listed until every one has returned, no link guessed", () => {
    const { daemon, record } = wired();
    record(CALLS);
    record({ ...HELD_DRIVE, content: "Finish signing in to your connectors: https://claude.ai/settings/connectors" });
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Drive", "Google Slides"], since: Date.parse(HELD_DRIVE.timestamp), link: null });
    record(RESULT_DRIVE);
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Slides"], since: Date.parse(HELD_DRIVE.timestamp), link: "https://claude.ai/settings/connectors" });
    record(RESULT_SLIDES);
    expect(daemon.connectorSignin()).toBeNull();
  });

  it("a single call with an unnamed row: that one connector, with the row's link", () => {
    const { daemon, record } = wired();
    record({ ...CALLS, message: { ...CALLS.message, content: [CALLS.message.content[0]] } });
    record({ ...HELD_DRIVE, content: "Sign in: https://claude.ai/settings/connectors" });
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Drive"], since: Date.parse(HELD_DRIVE.timestamp), link: "https://claude.ai/settings/connectors" });
  });

  it("an idle-looking pane keeps it (leader: during this wait the pane can look idle; the person still needs the notice)", () => {
    const { daemon, record } = wired();
    record(CALLS); record(HELD_DRIVE);
    daemon.instanceState = "busy";
    daemon.applyInstanceStateSnapshot({ state: "idle", observedAt: Date.now() }, "❯ \n");
    expect(daemon.connectorSignin()?.connectors).toEqual(["Google Drive"]);
  });

  it("the agent stopping clears it, and so does a new transcript", () => {
    const a = wired();
    a.record(CALLS); a.record(HELD_DRIVE);
    a.daemon.clearConnectorSignin();
    expect(a.daemon.connectorSignin()).toBeNull();
    a.record(HELD_SLIDES);
    expect(a.daemon.connectorSignin(), "the old turn's open calls went with it").toBeNull();
    expect(a.changes).toEqual([true, false]);
  });

  it("the daemon wires these from its own transcript monitor; it clears on a new prompt, at stop and on a transcript reset — never at the idle edge", () => {
    const src = readFileSync(new URL("../src/daemon.ts", import.meta.url), "utf8");
    expect(src).toContain(`this.transcriptMonitor.on("connector_signin_held", (held: ClaudeConnectorSigninHeld) => this.noteConnectorSigninHeld(held));`);
    expect(src).toContain(`this.transcriptMonitor.on("connector_auth_call", (name: string, id: string) => this.noteConnectorAuthUse(name, id));`);
    expect(src).toContain(`this.transcriptMonitor.on("workspace_reset", () => this.clearConnectorSignin());`);
    expect(src).toContain(`this.noteConnectorAuthResult(name);`);
    expect(src).toContain(`this.transcriptMonitor.on("reset", () => this.clearConnectorSignin());`);
    const idleEdge = src.slice(src.indexOf(`if (snapshot.state === "idle" && previous !== "idle") {`));
    expect(idleEdge.slice(0, 1200), "never the idle edge").not.toContain("this.clearConnectorSignin();");
    const stop = src.slice(src.indexOf("  async stop(options: { nativePane?:"));
    expect(stop.slice(0, 400)).toContain("this.clearConnectorSignin();");
    const prompt = src.slice(src.indexOf("  private noteClaudePrompt("));
    expect(prompt.slice(0, 300)).toContain("this.clearConnectorSignin();");
  });
});

describe("M-4600: Needs you lists it", () => {
  const base = { prompts: [], deliveries: [], ownerOf: () => "w" } as const;
  const held = { connectors: ["Google Drive", "Google Slides"], since: 1000, link: null };

  it("one item per agent, naming the connectors; none when nothing is held", () => {
    const items = deriveNeedsYou({ ...base, instances: [{ name: "worker", connectorSignin: held }] } as any);
    expect(items).toEqual([expect.objectContaining({ id: "connector-signin:worker:1000", type: "instance", instance: "worker",
      reason: "connector_signin", detail: "Google Drive, Google Slides", since: 1000,
      connectorSignin: { connectors: ["Google Drive", "Google Slides"], link: null } })]);
    expect(deriveNeedsYou({ ...base, instances: [{ name: "worker", connectorSignin: null }] } as any)).toEqual([]);
  });

  it.each([
    ["en", null, "Waiting for a claude.ai connector sign-in (Google Drive, Google Slides): sign in from claude.ai's connector settings, or the sign-in card claude.ai shows"],
    ["zh-TW", null, "等待 claude.ai 連接器登入（Google Drive、Google Slides）：請在 claude.ai 的連接器設定，或 claude.ai 顯示的登入卡片中登入"],
    ["en", "https://claude.ai/settings/connectors", "Waiting for a claude.ai connector sign-in (Google Drive, Google Slides): https://claude.ai/settings/connectors"],
  ])("the chat line (%s, link %s)", (lang, link, line) => {
    setLocale(lang as "en" | "zh-TW");
    const item = deriveNeedsYou({ ...base, instances: [{ name: "worker", connectorSignin: { ...held, link } }] } as any)[0]!;
    expect((NeedsYouHub.prototype as any).lineTitle.call({ ctx: { t } }, item)).toBe(line);
  });
});
