/**
 * M-5340: Claude Code asks "How is Claude doing this session? (optional)" above an agent's input box after some turns.
 * The launch turns it off (CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY, documented). If one shows anyway AgEnD types the 0 that
 * dismisses it, never a rating. A rating can be followed by a question that asks to share the session transcript, where
 * Yes uploads it: AgEnD sends no key for that one.
 *
 * The fixtures are real screens replayed from agents' terminal logs, from the question's row to the end; the rows above
 * it, the session's name and the draft are placeholders.
 */
import { useIsolatedClaudeProfileHome } from "./helpers/claude-profile-home.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeSurveyActive } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", `claude-2.1.35x-survey${name}-m5340.pane.txt`), "utf8");
const survey = fixture(""), busy = fixture("-busy"), draft = fixture("-draft");
const TITLE = "● How is Claude doing this session? (optional)";
const OPTIONS = "  1: Bad    2: Fine   3: Good   0: Dismiss";
const answered = survey.replace(TITLE, "").replace(OPTIONS, "");
/** The follow-up's question is the documented one; its options row is assumed in both shapes Claude uses. */
const share = (options: string) => survey.replace(TITLE, "● Can Anthropic look at your session transcript to help us improve Claude Code?").replace(OPTIONS, options);
const shares = [share("  1: Yes    2: No   3: Don't ask again"), share("  ❯ 1. Yes\n    2. No\n    3. Don't ask again"), share("  1: Yes    0: Dismiss")];

const matches = (dialog: unknown, pane: string): boolean => (Daemon as any).dialogMatches(dialog, pane);
const dirs: string[] = [];
const daemons: any[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "agend-survey-m5340-")); dirs.push(dir); return dir; };
afterEach(() => {
  for (const d of daemons.splice(0)) d.freezeRuntimeMonitors();
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the launch turns the survey off", () => {
  useIsolatedClaudeProfileHome();

  it("in the ordinary command, once, before the binary", () => {
    const dir = temp(), backend = new ClaudeCodeBackend(dir);
    (backend as any).binaryPath = "/usr/bin/claude";
    const command = backend.buildCommand({ workingDirectory: dir, instanceDir: dir, instanceName: "w", mcpServers: {}, skipPermissions: true } as any);
    expect(command.match(/CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1 /g)).toHaveLength(1);
    expect(command.indexOf("CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1 ")).toBeLessThan(command.indexOf("/usr/bin/claude"));
  });

  it("in a managed credential's launch environment too", () => {
    const dir = temp(), backend = new ClaudeCodeBackend(dir);
    const binding = { home: dir, profile: "spare", id: "x", revision: 1, kind: "subscription" };
    const command = vi.fn((_args: string[], _env: Record<string, string>, _binary: string) => "launch");
    (backend as any).managedLaunch = { binding, sourceCurrent: () => true, command };
    backend.buildCommand({ workingDirectory: dir, instanceDir: dir, instanceName: "w", mcpServers: {}, skipPermissions: true, managedClaudeCredential: binding, backendOptions: { credential_profile: "spare" } } as any);
    expect(command.mock.calls[0]![1]).toMatchObject({ CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1" });
  });
});

describe("recognising the question", () => {
  it("matches the real screens with an empty box, idle or working", () => {
    expect(claudeSurveyActive(survey)).toBe(true);
    expect(claudeSurveyActive(busy)).toBe(true);
  });

  it("does not match with a draft in the box, a quoted question, another options row, or no box", () => {
    expect(claudeSurveyActive(draft), "the digit would go into the draft").toBe(false);
    expect(claudeSurveyActive(answered)).toBe(false);
    expect(claudeSurveyActive(answered.replace("● The three files", `${TITLE}\n${OPTIONS}\n\n● The three files`)), "in the transcript").toBe(false);
    expect(claudeSurveyActive(survey.replace("0: Dismiss", "0: Good"))).toBe(false);
    expect(claudeSurveyActive(`${TITLE}\n${OPTIONS}\n`)).toBe(false);
  });

  it("its only key is 0, typed, and it never holds a message back", () => {
    const live = new ClaudeCodeBackend(temp()).getRuntimeDialogs().filter(d => matches(d, survey));
    expect(live.map(d => [d.keys, d.literalKeys, d.blocksDelivery, d.holdOnly, d.inputBlocked])).toEqual([[["0"], true, undefined, undefined, undefined]]);
  });

  it("no dialog entry answers the question about sharing the transcript", () => {
    const backend = new ClaudeCodeBackend(temp());
    for (const pane of shares) for (const table of [backend.getRuntimeDialogs(), backend.getStartupDialogs()]) {
      expect(table.filter(d => d.keys.length > 0 && matches(d, pane)).map(d => d.description)).toEqual([]);
    }
  });
});

function monitored(first: string) {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-23T02:35:00Z"));
  const dir = temp(), logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("survey-m5340", {
    working_directory: dir, backend: "claude-code", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
  } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
  daemons.push(d);
  const io = { pane: answered, keys: [] as string[] };
  d.instanceState = "working";
  d.tmux = {
    capturePane: vi.fn(async () => io.pane), capturePaneWithHistory: vi.fn(async () => io.pane),
    isWindowAlive: vi.fn(async () => true), getWindowId: () => "@owned-stub",
    sendKeys: vi.fn(async (key: string) => { io.keys.push(key); if (key === "0") io.pane = answered; return true; }),
    pasteText: vi.fn(async (text: string) => { io.keys.push(`paste:${text}`); return true; }),
    sendSpecialKey: vi.fn(async (key: string) => { io.keys.push(key); return true; }),
  };
  d.startErrorMonitor();
  setTimeout(() => { io.pane = first; d.instanceStateLastOutputAt = Date.now(); }, 2_000);
  return { io, logger };
}

describe("the running daemon", () => {
  it("dismisses the question with one typed 0", async () => {
    const { io, logger } = monitored(survey);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(io.keys).toEqual(["0"]);
    expect(logger.info).toHaveBeenCalledWith(expect.anything(), "Auto-dismissing runtime dialog: Claude session rating question — dismiss");
  });

  it("sends nothing while a draft is in the box, and nothing at all to the transcript question", async () => {
    for (const pane of [draft, ...shares]) {
      const { io } = monitored(pane);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(io.keys, pane).toEqual([]);
      for (const d of daemons.splice(0)) d.freezeRuntimeMonitors();
      vi.useRealTimers();
    }
  });
});
