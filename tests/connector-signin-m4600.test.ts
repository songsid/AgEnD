/**
 * M-4600 (#5372): a claude.ai connector's first use blocked a Claude Code 2.1.348 turn for ~28 minutes and AgEnD showed
 * nothing. The real rows (the reporter's, redacted; tests/fixtures/claude-2.1.348-connector-signin.transcript.jsonl):
 * the agent called `mcp__claude_ai_Google_Drive__authenticate` and the Slides one at 04:42:28; each returned only after
 * the connector was connected on the same account elsewhere (the Claude app), at 05:10:26 / 05:11:31. The
 * `heldToConnectors` informational rows ("Signed in to claude.ai …") are written at that end, and `heldToConnectors` is on
 * every record of the session, so neither is a signal of the wait. The signal is the open authenticate call itself:
 * listed in Needs you once it has waited CONNECTOR_SIGNIN_GRACE_MS (an account already connected answers at once), tied to
 * its own tool_result by id. It clears on that result, a new turn, a new transcript or the agent stopping — never at the
 * pane's idle edge (the pane can look idle during this wait).
 * Isolation: temp dirs; no tmux, no CLI, no network, no account.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { claudeTranscriptRecord, type TranscriptRecordEvent } from "../src/transcript-records.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { NeedsYouHub } from "../src/needs-you-hub.js";
import { setLocale, t } from "../src/locale.js";
import type { Logger } from "../src/logger.js";

const logger = pino({ level: "silent" }) as Logger;
const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); setLocale("en"); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-m4600-")); dirs.push(d); return d; };
const ROWS = readFileSync(new URL("./fixtures/claude-2.1.348-connector-signin.transcript.jsonl", import.meta.url), "utf8")
  .trim().split("\n").map(l => JSON.parse(l));
const [CALL_DRIVE, CALL_SLIDES, NOTE_DRIVE, RESULT_DRIVE, NOTE_SLIDES, RESULT_SLIDES] = ROWS;
const T0 = Date.parse(CALL_DRIVE.timestamp), GRACE = Daemon.CONNECTOR_SIGNIN_GRACE_MS;

/** A daemon wired to a monitor the way Daemon's startup wires its own transcript monitor. */
function wired() {
  const dir = tmp();
  const daemon = new Daemon("worker", { working_directory: dir, log_level: "silent" } as any, dir, false, undefined, undefined, logger) as any;
  const monitor = new TranscriptMonitor(tmp(), logger) as any;
  monitor.on("connector_auth_call", (name: string, id: string, at: number | null) => daemon.noteConnectorAuthCall(name, id, at));
  monitor.on("tool_result", (id: string) => daemon.noteConnectorAuthResult(id));
  monitor.on("user_prompt", (p: unknown) => daemon.noteClaudePrompt(p));
  monitor.on("reset", () => daemon.clearConnectorSignin());
  monitor.on("workspace_reset", () => daemon.clearConnectorSignin());
  const changes: boolean[] = [];
  daemon.on("connector_signin", (e: { held: boolean }) => changes.push(e.held));
  return { daemon, monitor, record: (e: unknown) => monitor.processEntry(e), changes };
}

describe("M-4600: the transcript records (the reporter's real rows)", () => {
  const events = (entry: unknown) => { const out: TranscriptRecordEvent[] = []; claudeTranscriptRecord(entry, (...e) => out.push(e)); return out; };

  it("a claude.ai authenticate tool_use is its own event: name, call id, when Claude wrote it", () => {
    expect(events(CALL_DRIVE).filter(e => e[0] === "connector_auth_call"))
      .toEqual([["connector_auth_call", "mcp__claude_ai_Google_Drive__authenticate", "toolu_01FixtureDriveAuth0000001", T0]]);
    expect(events(CALL_SLIDES).filter(e => e[0] === "connector_auth_call"))
      .toEqual([["connector_auth_call", "mcp__claude_ai_Google_Slides__authenticate", "toolu_01FixtureSlidesAuth000001", Date.parse(CALL_SLIDES.timestamp)]]);
  });

  it("the heldToConnectors informational rows come at the end, as plain notes (no wait signal)", () => {
    expect(Date.parse(NOTE_DRIVE.timestamp) - T0).toBeGreaterThan(25 * 60_000);
    expect(events(NOTE_DRIVE)).toEqual([["system_informational", "Signed in to claude.ai Google Drive", Date.parse(NOTE_DRIVE.timestamp)]]);
  });

  it("another server's authenticate, or another tool, is not a claude.ai connector call", () => {
    const other = { ...CALL_DRIVE, message: { ...CALL_DRIVE.message, content: [
      { type: "tool_use", id: "t1", name: "mcp__github__authenticate", input: {} },
      { type: "tool_use", id: "t2", name: "mcp__claude_ai_Google_Drive__complete_authentication", input: {} }] } };
    expect(events(other).map(e => e[0])).not.toContain("connector_auth_call");
  });
});

describe("M-4600: the daemon lists an authenticate call still open after the grace", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0 + 100); });

  it("the report's sequence: both listed after the grace; each result ends its own; the last ends the item", () => {
    const { daemon, record, changes } = wired();
    record(CALL_DRIVE); record(CALL_SLIDES);
    expect(daemon.connectorSignin(), "within the grace: not yet").toBeNull();
    vi.advanceTimersByTime(GRACE);
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Drive", "Google Slides"], since: T0 });
    record(NOTE_DRIVE); record(RESULT_DRIVE);
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Slides"], since: Date.parse(CALL_SLIDES.timestamp) });
    record(NOTE_SLIDES); record(RESULT_SLIDES);
    expect(daemon.connectorSignin()).toBeNull();
    expect(changes).toEqual([true, true, true, false]);
  });

  it("…in the other order: Slides returns first, Drive still waits (each call by its own id)", () => {
    const { daemon, record } = wired();
    record(CALL_DRIVE); record(CALL_SLIDES); vi.advanceTimersByTime(GRACE);
    record(RESULT_SLIDES);
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Drive"], since: T0 });
  });

  it("an account already connected answers within the grace: never listed, nothing emitted (no flash)", () => {
    const { daemon, record, changes } = wired();
    record(CALL_DRIVE);
    vi.advanceTimersByTime(GRACE - 1000);
    record(RESULT_DRIVE);
    vi.advanceTimersByTime(GRACE);
    expect(daemon.connectorSignin()).toBeNull();
    expect(changes).toEqual([]);
  });

  it("the grace counts from when Claude wrote the call: a call read late (written > grace ago) is listed at once", () => {
    vi.setSystemTime(T0 + 5 * 60_000);
    const { daemon, record } = wired();
    record(CALL_DRIVE);
    vi.advanceTimersByTime(0);
    expect(daemon.connectorSignin()).toEqual({ connectors: ["Google Drive"], since: T0 });
  });

  it("a resumed transcript's history never seeds it (an old open call is not a live wait)", () => {
    const { daemon, monitor, record } = wired();
    monitor.historyBefore = Date.parse(CALL_SLIDES.timestamp);
    record(CALL_DRIVE); record(CALL_SLIDES);
    vi.advanceTimersByTime(GRACE * 2);
    expect(daemon.connectorSignin()).toBeNull();
    vi.setSystemTime(T0 + 60_000);
    record({ ...CALL_SLIDES, timestamp: new Date(T0 + 60_000).toISOString(),
      message: { ...CALL_SLIDES.message, content: [{ ...CALL_SLIDES.message.content[0], id: "fresh" }] } });
    vi.advanceTimersByTime(GRACE);
    expect(daemon.connectorSignin()?.connectors).toEqual(["Google Slides"]);
  });

  it("an idle-looking pane keeps it (leader: during this wait the pane can look idle; the person still needs the notice)", () => {
    const { daemon, record } = wired();
    record(CALL_DRIVE); vi.advanceTimersByTime(GRACE);
    daemon.instanceState = "busy";
    daemon.applyInstanceStateSnapshot({ state: "idle", observedAt: Date.now() }, "❯ \n");
    expect(daemon.connectorSignin()?.connectors).toEqual(["Google Drive"]);
  });

  it("a new turn clears it (the person sent something new: the old turn and its calls are over)", () => {
    const { daemon, record, changes } = wired();
    record(CALL_DRIVE); vi.advanceTimersByTime(GRACE);
    daemon.noteClaudePrompt({ at: Date.now(), fromNewInput: true });
    expect(daemon.connectorSignin()).toBeNull();
    expect(changes).toEqual([true, false]);
  });

  it("a call cleared within its grace never surfaces later (its timer is cancelled)", () => {
    const { daemon, record, changes } = wired();
    record(CALL_DRIVE);
    daemon.clearConnectorSignin();
    vi.advanceTimersByTime(GRACE * 2);
    expect(daemon.connectorSignin()).toBeNull();
    expect(changes).toEqual([]);
  });

  it("Claude moving to another transcript file (the polling path's workspace_reset) clears it (Prism on #5373)", async () => {
    const { daemon, monitor, record } = wired();
    const dir = tmp(), oldFile = join(dir, "old.jsonl"), newFile = join(dir, "new.jsonl");
    writeFileSync(oldFile, ""); writeFileSync(newFile, "");
    record(CALL_DRIVE); vi.advanceTimersByTime(GRACE);
    expect(daemon.connectorSignin()?.connectors).toEqual(["Google Drive"]);
    monitor.transcriptPath = oldFile;
    monitor.resolveTranscriptPath = async () => newFile;
    vi.useRealTimers();
    await monitor._doPoll();
    expect(daemon.connectorSignin()).toBeNull();
  });

  it("names: `mcp__claude_ai_<Name>__authenticate` → the connector's name; nothing else", () => {
    expect(Daemon.connectorOfAuthTool("mcp__claude_ai_Microsoft_365__authenticate")).toBe("Microsoft 365");
    expect(Daemon.connectorOfAuthTool("mcp__claude_ai_Google_Drive__complete_authentication")).toBeNull();
    expect(Daemon.connectorOfAuthTool("mcp__github__authenticate")).toBeNull();
  });

  it("the daemon wires these from its own transcript monitor; it clears on a new prompt, at stop and on a transcript reset or move — never at the idle edge", () => {
    const src = readFileSync(new URL("../src/daemon.ts", import.meta.url), "utf8");
    expect(src).toContain(`this.transcriptMonitor.on("connector_auth_call", (name: string, id: string, at: number | null) => this.noteConnectorAuthCall(name, id, at));`);
    expect(src).toContain(`this.noteConnectorAuthResult(name);`);
    expect(src).toContain(`this.transcriptMonitor.on("reset", () => this.clearConnectorSignin());`);
    expect(src).toContain(`this.transcriptMonitor.on("workspace_reset", () => this.clearConnectorSignin());`);
    const idleEdge = src.slice(src.indexOf(`if (snapshot.state === "idle" && previous !== "idle") {`));
    expect(idleEdge.slice(0, 1200), "never the idle edge").not.toContain("this.clearConnectorSignin();");
    expect(src.slice(src.indexOf("  async stop(options: { nativePane?:")).slice(0, 400)).toContain("this.clearConnectorSignin();");
    expect(src.slice(src.indexOf("  private noteClaudePrompt(")).slice(0, 300)).toContain("this.clearConnectorSignin();");
  });
});

describe("M-4600: Needs you lists it", () => {
  const base = { prompts: [], deliveries: [], ownerOf: () => "w" } as const;
  const held = { connectors: ["Google Drive", "Google Slides"], since: 1000 };

  it("one item per agent, naming the connectors; none when nothing waits", () => {
    expect(deriveNeedsYou({ ...base, instances: [{ name: "worker", connectorSignin: held }] } as any)).toEqual([expect.objectContaining({
      id: "connector-signin:worker:1000", type: "instance", instance: "worker", reason: "connector_signin",
      detail: "Google Drive, Google Slides", since: 1000, connectorSignin: { connectors: ["Google Drive", "Google Slides"] } })]);
    expect(deriveNeedsYou({ ...base, instances: [{ name: "worker", connectorSignin: null }] } as any)).toEqual([]);
  });

  it.each([
    ["en", "Waiting for a claude.ai connector sign-in (Google Drive, Google Slides): connect it in claude.ai's connector settings or the Claude app, signed in to the same account"],
    ["zh-TW", "等待 claude.ai 連接器登入（Google Drive、Google Slides）：請用同一個帳號，在 claude.ai 的連接器設定或 Claude App 中連接它"],
  ])("the chat line (%s)", (lang, line) => {
    setLocale(lang as "en" | "zh-TW");
    const item = deriveNeedsYou({ ...base, instances: [{ name: "worker", connectorSignin: held }] } as any)[0]!;
    expect((NeedsYouHub.prototype as any).lineTitle.call({ ctx: { t } }, item)).toBe(line);
  });
});
