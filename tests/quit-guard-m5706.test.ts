/**
 * M-5706: stop and pause type a quit command only at the CLI's own idle input box, and press Enter only once the box
 * shows it. A prompt on screen gets no key at all: the process is stopped instead.
 *
 * Screens are the repository's own captures of the real CLIs. The daemon runs with a stand-in for tmux that keeps every
 * key, no CLI, no tmux, no fleet; process signals are recorded, never sent.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { CodexBackend } from "../src/backend/codex.js";
import { GrokBackend } from "../src/backend/grok.js";
import { KiroBackend } from "../src/backend/kiro.js";
import { MuseBackend } from "../src/backend/muse.js";
import { OpenCodeBackend } from "../src/backend/opencode.js";
import { OpenCode2Backend } from "../src/backend/opencode2.js";
import { BACKGROUND_WORK_ENDED_FILE } from "../src/background-work-ended.js";
import { Daemon } from "../src/daemon.js";
import { quitCommandTyped, quitScreen } from "../src/quit-guard.js";

const FIXTURES = "tests/fixtures";
const pane = (file: string) => readFileSync(join(FIXTURES, file), "utf8");
const dir = "/tmp/agend-m5706";
const KIRO = { version: "kiro-cli 2.34.0", supportsLegacyUi: true, supportsTui: true, supportsV3: true, agentEngines: ["v2", "v1", "v3"], supportsEffortFlag: true, source: "version" };
const kiro = (ui: "legacy" | "tui" | "v3") => Object.assign(new KiroBackend(dir, KIRO as never) as any, { activeUi: ui });
const muse = new MuseBackend(dir), claude = new ClaudeCodeBackend(dir), codex = new CodexBackend(dir), grok = new GrokBackend(dir), agy = new AntigravityBackend(dir), opencode = new OpenCodeBackend(dir), opencode2 = new OpenCode2Backend(dir);
const screen = (backend: any, text: string) => quitScreen(backend, backend.getRuntimeDialogs?.() ?? [], text);

const MUSE_IDLE = pane("muse-1.5.5/echo-idle.pane.txt");
const MUSE_APPROVALS = [...readdirSync(join(FIXTURES, "muse-1.5.5-m5670")).filter((f) => f.endsWith(".pane.txt")).map((f) => `muse-1.5.5-m5670/${f}`),
  "muse-1.5.5/approval-stage.pane.txt", "muse-1.5.5/approval-outside-sandbox.pane.txt"];
const MUSE_QUESTIONS = ["question", "question-multi", "question-narrow", "question-review"].map((n) => `muse-1.5.5/${n}.pane.txt`);

describe("what a screen shows", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const all = walk(FIXTURES).filter((f) => /\.pane\.txt$/.test(f)).map((f) => f.slice(FIXTURES.length + 1));
  it.each([...MUSE_APPROVALS, ...MUSE_QUESTIONS])("Muse 1.5.5 %s is a prompt", (file) => {
    expect(screen(muse, pane(file))).toBe("prompt");
  });
  it("the question keeps Muse's empty input box on screen: the box alone proves nothing", () => {
    expect(muse.readInputRow(pane("muse-1.5.5/question.pane.txt"))?.text).toBe("");
  });

  it.each([
    ["Claude Code", claude, "claude-2.1.334-mcp-permission-3opt-cut-esc.pane.txt"],
    ["Codex", codex, "codex-audit-0175/01750/approval-escaped.pane.txt"],
    ["Muse", muse, "muse-1.5.5/echo-idle.pane.txt"],
    ["Muse with a background task", muse, "muse-1.4.6/prod-background-work.pane.txt"],
    ["Grok", grok, "grok-1.0.112-audit/panes/limit-12.pane.txt"],
    ["Antigravity", agy, "agy-1.3.1-idle-after-reply.pane.txt"],
    ["OpenCode", opencode, "opencode-1.18.34-ready-after-tool.pane.txt"],
    ["OpenCode 2", opencode2, "opencode2-2.5.1-idle-context.pane.txt"],
    ["Kiro classic", kiro("legacy"), "kiro-2.34.0-takeover-2682/legacy-idle.pane.txt"],
    ["Kiro TUI", kiro("tui"), "kiro-2.34.0-takeover-2682/tui-idle-after-transcript.pane.txt"],
    ["Kiro V3", kiro("v3"), "kiro-2.34.0-takeover-2682/v3-idle-after-editor.pane.txt"],
  ])("%s at its input box is idle", (_name, backend, file) => {
    expect(screen(backend, pane(file))).toBe("idle");
  });

  it("an approval Claude Code keeps open above typed text is not idle, though no option has the cursor", () => {
    for (const name of ["perm-unsent-waiting", "perm-then-paste", "danger-then-paste"]) expect(screen(claude, pane(`claude-2.1.346-${name}.pane.txt`)), name).not.toBe("idle");
  });
  it("a question no reader of the CLI knows is a prompt too, though the empty input box stands below it", () => {
    const rows = MUSE_IDLE.split("\n"), box = rows.findIndex((row) => /^❯\s*$/.test(row)) - 1;
    const unknown = [...rows.slice(0, box), "  A question of a later version?", "", "  ❯ 1. Go on", "    2. Leave it", ...rows.slice(box)].join("\n");
    expect(muse.getRuntimeDialogs().some((dialog) => (dialog.isActive ? dialog.isActive(unknown) : dialog.pattern.test(unknown)))).toBe(false);
    expect(muse.readInputRow(unknown)?.text).toBe("");
    expect(screen(muse, unknown)).toBe("prompt");
  });
  it("so is a [y/n] question no reader knows", () => {
    const rows = MUSE_IDLE.trimEnd().split("\n");
    expect(screen(muse, [...rows.slice(0, -1), "  Overwrite the file? [y/N]"].join("\n"))).toBe("prompt");
  });
  it("an input box with a person's unsent text is not idle", () => {
    expect(screen(muse, MUSE_IDLE.replace(/^❯\s*$/m, "❯ half a thought"))).toBe("unknown");
    expect(screen(grok, pane("grok-1.0.89-audit/panes/70-never-enter.pane.txt"))).toBe("unknown");
    const tui = kiro("tui"), typed = all.filter((f) => f.startsWith("kiro") && tui.readSteerComposer(pane(f)) === "text");
    expect(typed.length).toBeGreaterThan(0);
    for (const f of typed) expect(screen(tui, pane(f)), f).not.toBe("idle");
  });
  it("a running turn, another program in the pane, a blank and an unreadable screen are not idle", () => {
    expect(screen(muse, pane("muse-1.4.6/echo-busy.pane.txt"))).toBe("busy");
    expect(screen(opencode, pane("opencode-1.19.6-working.pane.txt"))).toBe("busy");
    expect(screen(kiro("tui"), pane("kiro-2.34.0-takeover-2682/tui-bang-vi-insert.pane.txt"))).not.toBe("idle");
    for (const backend of [muse, claude, codex, grok, agy, opencode, opencode2, kiro("legacy"), kiro("tui")]) for (const text of ["", " \n\n", "user@host:~$ \n"]) expect(screen(backend, text)).toBe("unknown");
  });

  // Every capture whose name says a prompt is open, for every CLI; the names left out say that it had been answered,
  // dismissed or only quoted. A new capture joins by itself.
  const OPEN = /(approval|approve|permission|question|trust|confirm|picker|quit-menu|local-work|dangerous|elicit|sandbox-bypass)/;
  const OVER = /(after|done|dismiss|escap|declin|answer|deliver|typed|chosen|taken|bypass|quoted|quote|no-prompt|no-confirm|suppress|ready|idle|esc[-.]|timing|pretrusted|memory|notrust|rate-picker|20-approval)/;
  it.each([["claude", claude], ["codex", codex], ["muse", muse], ["grok", grok], ["agy", agy], ["opencode-", opencode], ["kiro", kiro("legacy")], ["kiro", kiro("tui")]] as const)("no open prompt of %s reads as idle", (family, backend) => {
    const files = all.filter((f) => f.startsWith(family) && OPEN.test(f.split("/").at(-1)!) && !OVER.test(f.split("/").at(-1)!));
    expect(files.length).toBeGreaterThan(family === "agy" ? 0 : 5);
    expect(files.filter((f) => screen(backend, pane(f)) === "idle")).toEqual([]);
  });
});

describe("the typed command before its Enter", () => {
  const shown = (backend: any, before: string, after: string, command: string) => quitCommandTyped(backend, backend.getRuntimeDialogs?.() ?? [], before, after, command);
  it("Claude Code 2.1.291 with its suggestion list open: typed", () => {
    const after = pane("claude-2.1.291-exit-command-suggestion.pane.txt");
    expect(shown(claude, after.replace(/\/exit/g, "     "), after, "/exit")).toBe("typed");
  });
  it("a prompt that swallowed the letters, and one that came up meanwhile, get no Enter", () => {
    expect(shown(muse, MUSE_IDLE, MUSE_IDLE, "/quit")).toBe("absent");
    for (const file of [...MUSE_APPROVALS, ...MUSE_QUESTIONS]) expect(shown(muse, MUSE_IDLE, pane(file), "/quit"), file).toBe("prompt");
  });
  it("after a draft, or quoted in the conversation, the command is not what Enter would send", () => {
    const box = (text: string) => MUSE_IDLE.replace(/^❯\s*$/m, `❯ ${text}`);
    expect(box("x")).not.toBe(MUSE_IDLE);
    expect(shown(muse, MUSE_IDLE, box("/quit"), "/quit")).toBe("typed");
    expect(shown(muse, MUSE_IDLE, box("please stop/quit"), "/quit")).toBe("absent");
    const quoted = `❯ /quit\n${MUSE_IDLE}`;
    expect(shown(muse, quoted, quoted, "/quit")).toBe("absent");
  });
  it("Kiro's classic prompt has its context share before the command", () => {
    const before = pane("kiro-2.34.0-takeover-2682/legacy-idle.pane.txt").trimEnd();
    expect(shown(kiro("legacy"), before, `${before} /quit`, "/quit")).toBe("typed");
  });
});

// ── The daemon ──────────────────────────────────────────────────────────────────────────────────────────────────
const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Rig { d: any; keys: string[]; signals: string[]; instanceDir: string }
/** `typed`: the screen once letters arrive (default: Muse's box holds them). `quits`: whether Enter ends the CLI. */
function rig(first: string | Error, o: { backend?: any; typed?: string; quits?: boolean; dead?: boolean } = {}): Rig {
  const instanceDir = mkdtempSync(join(tmpdir(), "agend-m5706-")); dirs.push(instanceDir);
  writeFileSync(join(instanceDir, "window-id"), "@1");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const d = new Daemon("m5706", { working_directory: instanceDir, backend: "muse", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
  } as never, instanceDir, false, o.backend ?? muse, undefined, { child: () => quiet } as never) as any;
  const keys: string[] = [], signals: string[] = [];
  let shows = first, alive = !o.dead;
  const key = (k: string) => { keys.push(k); return true; };
  d.tmux = {
    getWindowId: () => "@1", killWindow: async () => {}, getPaneStatus: async () => ({ alive }),
    capturePane: async () => { if (shows instanceof Error) throw shows; return shows; },
    sendKeys: async (text: string) => { shows = o.typed ?? MUSE_IDLE.replace(/^❯\s*$/m, `❯ ${text}`); return key(`text:${text}`); },
    sendSpecialKey: async (k: string) => { if (k === "Enter" && o.quits !== false) alive = false; return key(k); },
    sendKeySequence: async (k: string[]) => key(`sequence:${k.join(" ")}`), pasteText: async (t: string) => key(`paste:${t}`), pasteBuffer: async () => key("paste"),
  };
  d.checkpointSessionId = async () => {};
  d.killProcessTree = async (signal: string) => { signals.push(signal); alive = false; };
  return { d, keys, signals, instanceDir };
}
/** The two ways AgEnD ends a running CLI: stop (and restart, replace, delete, shutdown), and a pause somebody asked for (an automatic one waits: M-5708). */
const WAYS: Array<[string, (d: any) => Promise<void>]> = [["stop", (d) => d.stop()], ["pause", async (d) => { d.instanceState = "idle"; await d.pause("operator"); }]];

describe.each(WAYS)("%s", (_way, end) => {
  it.each([...MUSE_APPROVALS, ...MUSE_QUESTIONS])("sends no key and no paste while %s is on screen, and ends the process", async (file) => {
    const r = rig(pane(file));
    await end(r.d);
    expect(r.keys).toEqual([]);
    expect(r.signals).toEqual(["SIGTERM"]);
  });
  it.each([["a screen it can't read", "something nobody has seen before\n"], ["a blank one", ""], ["a capture that fails", new Error("tmux is gone")], ["a running turn", pane("muse-1.4.6/echo-busy.pane.txt")]])("the same for %s", async (_what, first) => {
    const r = rig(first);
    await end(r.d);
    expect(r.keys).toEqual([]);
    expect(r.signals).toEqual(["SIGTERM"]);
  });
  it("types the command at an idle input box and presses Enter once it is there; no signal is needed", async () => {
    const r = rig(MUSE_IDLE), locked: boolean[] = [];
    for (const f of ["sendKeys", "sendSpecialKey"]) { const real = r.d.tmux[f]; r.d.tmux[f] = async (...a: unknown[]) => { locked.push(r.d.paneWriteLock.isBusy); return real(...a); }; }
    await end(r.d);
    expect(locked).toEqual([true, true]);   // no other writer of AgEnD's gets in between the command and its Enter
    expect(r.keys).toEqual(["text:/quit", "Enter"]);
    expect(r.signals).toEqual([]);
  });
  it("a prompt that comes up while it types gets no Enter", async () => {
    const r = rig(MUSE_IDLE, { typed: pane("muse-1.5.5/approval-stage.pane.txt") });
    await end(r.d);
    expect(r.keys).toEqual(["text:/quit"]);
    expect(r.signals).toEqual(["SIGTERM"]);
  });
  it("letters that never show in the input box get no Enter", async () => {
    const r = rig(MUSE_IDLE, { typed: MUSE_IDLE });
    await end(r.d);
    expect(r.keys).toEqual(["text:/quit"]);
    expect(r.signals).toEqual(["SIGTERM"]);
  });
  it("saves the session id before the process ends, typed command or not, so the conversation resumes", async () => {
    for (const first of [MUSE_IDLE, pane("muse-1.5.5/approval-stage.pane.txt"), pane("muse-1.4.6/echo-busy.pane.txt")]) {
      const r = rig(first), order: string[] = [];
      r.d.checkpointSessionId = async () => { order.push("saved"); };
      const key = r.d.tmux.sendSpecialKey, kill = r.d.killProcessTree;
      r.d.tmux.sendSpecialKey = async (k: string) => { order.push(k); return key(k); };
      r.d.killProcessTree = async (signal: string) => { order.push(signal); return kill(signal); };
      await end(r.d);
      expect(order).toEqual(["saved", first === MUSE_IDLE ? "Enter" : "SIGTERM"]);
    }
  });
  it("Grok's key chord isn't sent into a prompt either", async () => {
    const permission = "grok-1.0.89-audit/panes/20-permission-120.pane.txt";
    const file = existsSync(join(FIXTURES, permission)) ? permission : readdirSync(join(FIXTURES, "grok-permission-m5231")).filter((f) => f.endsWith(".pane.txt") && !/after/.test(f)).map((f) => `grok-permission-m5231/${f}`)[0]!;
    const r = rig(pane(file), { backend: grok });
    await end(r.d);
    expect(r.keys).toEqual([]);
    expect(r.signals).toEqual(["SIGTERM"]);
  });
  it("a prompt after the first press of a key chord gets no second one", async () => {
    const r = rig(pane("grok-1.0.112-audit/panes/limit-12.pane.txt"), { backend: grok });
    const send = r.d.tmux.sendSpecialKey;
    r.d.tmux.sendSpecialKey = async (k: string) => { r.d.tmux.capturePane = async () => pane("grok-permission-m5231/1.0.46-card.pane.txt"); return send(k); };
    await end(r.d);
    expect(r.keys).toEqual(["C-q"]);
    expect(r.signals).toEqual(["SIGTERM"]);
  });
  it("waits for another write into the pane, and types nothing when that one doesn't end", async () => {
    const r = rig(MUSE_IDLE);
    let release!: () => void;
    const held = r.d.paneWriteLock.run(() => new Promise<void>((done) => { release = done; }));
    const ending = end(r.d);
    await new Promise((done) => setTimeout(done, 150));
    expect(r.keys).toEqual([]);
    release(); await held; await ending;
    expect(r.keys).toEqual(["text:/quit", "Enter"]);

    const stuck = rig(MUSE_IDLE);
    void stuck.d.paneWriteLock.run(() => new Promise<void>(() => {}));
    await end(stuck.d);
    expect(stuck.keys).toEqual([]);
    expect(stuck.signals).toEqual(["SIGTERM"]);
  });
  it("a CLI that is gone already gets neither a key nor a signal", async () => {
    const r = rig("", { dead: true });
    await end(r.d);
    expect(r.keys).toEqual([]);
    expect(r.signals).toEqual([]);
  });
});

describe("what a quit command brought with it", () => {
  it("a pause that had to end the CLI by a signal runs its clean-up (Muse's session host); one that left by itself doesn't need it", async () => {
    for (const [first, runs] of [[pane("muse-1.5.5/question.pane.txt"), 1], [MUSE_IDLE, 0]] as const) {
      const afterStop = vi.fn(async () => {});
      const r = rig(first, { backend: Object.assign(Object.create(muse), { afterStop }) });
      r.d.instanceState = "idle";
      await r.d.pause("operator");
      expect(r.d.isPaused).toBe(true);
      expect(afterStop).toHaveBeenCalledTimes(runs);
    }
  });
  it("the exit menu it opened is still cancelled with Escape, and the ended background work recorded", async () => {
    const r = rig(MUSE_IDLE, { quits: false });
    const send = r.d.tmux.sendSpecialKey;
    r.d.tmux.sendSpecialKey = async (k: string) => { const ok = await send(k); if (k === "Enter") r.d.tmux.capturePane = async () => pane("muse-1.5.5/quit-local-work.pane.txt"); return ok; };
    await r.d.stop();
    expect(r.keys).toEqual(["text:/quit", "Enter", "Escape"]);
    expect(r.signals).toEqual(["SIGTERM"]);
    expect(existsSync(join(r.instanceDir, BACKGROUND_WORK_ENDED_FILE))).toBe(true);
  });
  it("without a typed command, background work the screen shows is recorded all the same", async () => {
    const busy = pane("muse-1.4.6/prod-background-work.pane.txt").replace("  (↓ to view terminals)\n", "  (↓ to view terminals)\n\n◇ Thinking (2s · esc to interrupt)\n");
    const r = rig(busy);
    await r.d.stop();
    expect(r.keys).toEqual([]);
    expect(existsSync(join(r.instanceDir, BACKGROUND_WORK_ENDED_FILE))).toBe(true);
  });
  it("a busy Kiro is still asked to stop its turn first, but no key goes into its open prompt", async () => {
    const busy = pane("kiro-steer-1405/2.27.1-tui-busy-steer.pane.txt"), prompt = pane("kiro-2.34.0-audit/mcp-120-30-question-2.34.0.pane.txt");
    for (const [first, keys] of [[busy, ["C-c"]], [prompt, []], ["an unknown frame\n", []]] as const) {
      const r = rig(first, { backend: kiro("tui") });
      r.d.paneReadinessForDelivery = async () => "busy";
      r.d.waitForPaneReadyForDelivery = async () => false;
      await r.d.stop();
      expect(r.keys).toEqual(keys);
      expect(r.signals).toEqual(["SIGTERM"]);
    }
  });
  it("Kiro's turn is ended first, then its idle input box gets the quit command", async () => {
    const r = rig(pane("kiro-steer-1405/2.27.1-tui-busy-steer.pane.txt"), { backend: kiro("legacy") });
    const idle = pane("kiro-2.34.0-takeover-2682/legacy-idle.pane.txt").trimEnd();
    r.d.paneReadinessForDelivery = async () => "busy";
    r.d.waitForPaneReadyForDelivery = async () => { r.d.tmux.capturePane = async () => (r.keys.includes("text:/quit") ? `${idle} /quit` : idle); return true; };
    await r.d.stop();
    expect(r.keys).toEqual(["C-c", "text:/quit", "Enter"]);
    expect(r.signals).toEqual([]);
  });
});
