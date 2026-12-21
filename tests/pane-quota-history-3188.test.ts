import { readdirSync, appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { codexLocation, reserveCodexProcess } from "../src/codex-holders.js";
import { Daemon } from "../src/daemon.js";
import { CodexBackend } from "../src/backend/codex.js";
import { GrokBackend } from "../src/backend/grok.js";
import { TmuxManager } from "../src/tmux-manager.js";
import { snapshotCodexQuotaHistory } from "../src/backend/codex-quota-history.js";
import { quotaHistoryCount, quotaAfterInput } from "../src/pane-quota-history.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const OLD = fixture("codex-0166-resumed-quota.pane.txt");
const LAST = fixture("codex-0166-resumed-last-quota.pane.txt");
const HIT = fixture("codex-0160-usage-limit-curly-apostrophe.pane.txt");
const GROK = fixture("grok-1.0.70-audit/1.0.70-compact-120/60-compact-fail-b.pane.txt");
const WEEKLY = fixture("grok-weekly-limit-modal.pane.txt");
const MESSAGE = "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 8:59 AM.";
const ID = "01a1afde-52f1-7e82-887e-c75c389cde4b";
const dirs: string[] = [], daemons: any[] = [];
afterEach(() => {
  daemons.splice(0).forEach(d => d.freezeRuntimeMonitors());
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true }));
});
function setup(kind: "codex" | "grok", pane: string) {
  const root = mkdtempSync(join(tmpdir(), "agend-quota-history-")); dirs.push(root);
  const instance = join(root, "instance"), home = join(root, "codex");
  mkdirSync(instance); mkdirSync(join(home, "sessions"), { recursive: true });
  vi.stubEnv("CODEX_HOME", home);
  const backend = kind === "codex" ? new CodexBackend(instance) : new GrokBackend(instance);
  // #3810: quota-history owns pane evidence, not installed-CLI capability discovery. Never probe a host backend here.
  if (kind === "grok") vi.spyOn(backend as GrokBackend, "prepareLaunch").mockResolvedValue(undefined);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("quota-fixture", { working_directory: root, backend: kind, lightweight: true,
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
  } as any, instance, false, backend, undefined, { child: () => logger } as any) as any;
  daemons.push(d);
  const state = { pane };
  const tmux = { capturePane: vi.fn(async () => state.pane), isWindowAlive: vi.fn(async () => true),
    getWindowId: () => "@9", respawnWindow: vi.fn(async () => {}), createWindow: vi.fn(async () => "@9"),
    setRemainOnExit: vi.fn(async () => {}), pasteBuffer: vi.fn(async () => true),
    sendSpecialKey: vi.fn(async () => true), sendKeys: vi.fn(async () => true),
  };
  d.tmux = tmux;
  const errors: any[] = []; d.on("pty_error", (e: any) => errors.push(e));
  const quota = () => errors.filter(e => e.type === "quota");
  const scan = (text = state.pane) => d.evaluateErrorPatterns(text, backend.getErrorPatterns(), backend.getReadyPattern(), Date.now() + 600_000);
  const admit = () => d.dismissDialogsUntilReady(15, 0);
  // The error monitor as a full instance runs it: `lightweight` here only keeps the spawn inert. A lightweight instance
  // (a ClassicBot room) runs that monitor for its runtime dialogs alone (#4761), without the error scan these tests read.
  const monitor = () => { d.config.lightweight = false; d.startErrorMonitor(); };
  const record = (message = MESSAGE, extra: Record<string, unknown> = {}) => JSON.stringify({ timestamp: "2026-01-01T00:00:00Z", type: "event_msg", payload: {
    type: "task_complete", turn_id: "old-turn", error: { message, codex_error_info: "usage_limit_exceeded" }, ...extra } }) + "\n";
  const path = join(home, "sessions", `rollout-2026-01-01T00-00-00-${ID}.jsonl`);
  const saved = () => {
    writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { id: ID, cwd: root, source: "cli" } }) + "\n" + record());
    const db = new Database(join(home, "state_5.sqlite"));
    db.exec(fixture("codex-0157-state5-schema.sql"));
    db.prepare(`INSERT INTO threads (id,rollout_path,created_at,updated_at,source,model_provider,cwd,title,sandbox_policy,approval_mode,has_user_event,first_user_message,archived,recency_at_ms,updated_at_ms)
      VALUES (?, ?, 1, 1, 'cli', 'openai', ?, 'fixture', 'read-only', 'never', 1, 'fixture', 0, 1, 1)`).run(ID, path, root);
    db.close();
  };
  const spawn = async (reuse = false) => {
    vi.spyOn(TmuxManager, "ensureSession").mockResolvedValue(undefined);
    vi.spyOn(TmuxManager, "getServerPid").mockResolvedValue(12345);
    d.bindInstanceStateOutputListener = () => { throw new Error("inert launch boundary"); };
    await expect(d.trySpawnInsideGate(reuse)).rejects.toThrow("inert launch boundary");
  };
  return { d, backend, instance, state, tmux, quota, scan, admit, saved, spawn, record, path, logger, monitor };
}

describe("Codex pane lifetime at the spawn boundary", () => {
  it.each([false, true])("reserves before launch and records the pane PID (reuse=%s)", async reuse => {
    const { d, tmux, instance, spawn } = setup("codex", OLD);
    const root = dirname(instance), location = codexLocation(join(root, "codex"));
    const dir = join(root, "codex-holders");
    const receipts = () => readdirSync(dir).map(file => JSON.parse(readFileSync(join(dir, file), "utf8")));
    d.reserveCodexProcess = () => reserveCodexProcess(root, location);
    const launch = vi.fn(async () => {
      expect(receipts()).toMatchObject([{ location, keeper: false, pid: null }]);
      return "@9";
    });
    if (reuse) tmux.respawnWindow.mockImplementation(async () => { await launch(); });
    else tmux.createWindow.mockImplementation(launch);
    vi.spyOn(TmuxManager, "getPanePid").mockResolvedValue(424242);
    await spawn(reuse);
    expect(launch).toHaveBeenCalledOnce();
    expect(receipts()).toMatchObject([{ location, keeper: false, pid: 424242 }]);
  });
});

describe("quota history at the actual resume admission boundary", () => {
  it("keeps the requested thread identity when its indexed rollout is missing", async () => {
    const f = setup("codex", OLD);
    f.saved();
    rmSync(f.path);
    await f.spawn();
    expect((f.backend as CodexBackend).codexTranscriptLocation().resumed).toEqual({ id: ID, path: null });
  });

  it("reports the model passed to a resumed CLI and exposes the same verified rollout to its monitor", async () => {
    const f = setup("codex", OLD);
    f.d.config.model = "example-model";
    f.saved();
    await f.spawn();
    expect(f.tmux.createWindow.mock.calls.flat().join(" ")).toContain('model="example-model"');
    expect(f.d.launchedModel()).toBe("example-model");
    expect((f.backend as CodexBackend).codexTranscriptLocation().resumed).toMatchObject({ id: ID, path: f.path });
  });
  it.each([OLD, LAST])("real Codex resume history is silent, including the last-error-only layout", async pane => {
    const f = setup("codex", pane); f.saved(); await f.spawn(); await f.admit();
    vi.useFakeTimers(); f.monitor(); await vi.advanceTimersByTimeAsync(6_000);
    expect(f.quota()).toEqual([]);
    expect(f.logger.debug.mock.calls.some(c => c[0]?.evidence === "before-resume")).toBe(true);
  });
  it("a verified rollout auto-resume uses the same history proof when its DB row is absent", async () => {
    const f = setup("codex", OLD); f.saved();
    const db = new Database(join(process.env.CODEX_HOME!, "state_5.sqlite")); db.exec("DELETE FROM threads"); db.close();
    await f.spawn(); await f.admit(); f.scan(); expect(f.quota()).toEqual([]);
  });
  it.each(["old-and-new", "new-only"])("a different-text limit already visible at admission is new (%s)", async frame => {
    const current = "› current request\n■ " + MESSAGE.replace("8:59 AM", "9:59 AM")
      + "\n\n› Ask Codex to do anything\n  Context 100% left";
    const f = setup("codex", frame === "old-and-new" ? OLD + "\n" + current : current);
    f.saved(); await f.spawn(); await f.admit();
    vi.useFakeTimers(); f.monitor(); await vi.advanceTimersByTimeAsync(6_000);
    expect(f.quota()).toHaveLength(1);
    expect(f.quota()[0]).toMatchObject({ action: "pause" });
  });
  it("a genuine first monitor hit after resume admission still reports once", async () => {
    const f = setup("codex", OLD); f.saved(); await f.spawn(); await f.admit();
    f.state.pane += "\n› current turn\n" + HIT;
    vi.useFakeTimers(); f.monitor(); await vi.advanceTimersByTimeAsync(6_000);
    expect(f.quota()).toHaveLength(1);
  });
  it.each([HIT, HIT.replaceAll("’", "'")])("fresh first-monitor wrapped hits retain #1103 (both apostrophes)", async pane => {
    const f = setup("codex", pane); f.d.skipResume = true; await f.spawn(); await f.admit();
    vi.useFakeTimers(); f.monitor(); await vi.advanceTimersByTimeAsync(6_000);
    expect(f.quota()).toHaveLength(1);
  });
  it("a fresh retry on the same backend cannot retain a previous resume proof", async () => {
    const f = setup("codex", OLD); f.saved(); await f.spawn();
    f.d.skipResume = true; await f.spawn(); await f.admit(); f.scan();
    expect(f.quota()).toHaveLength(1);
  });
  it.each(["spawnGeneration", "launchFenceEpoch", "launchAttempt"])("a changed %s retires replay proof", async field => {
    const f = setup("codex", OLD); f.saved(); await f.spawn(); f.d[field]++;
    await f.admit(); f.scan(); expect(f.quota()).toHaveLength(1);
  });
  it("an appended record before admission invalidates the old launch snapshot", async () => {
    const f = setup("codex", OLD); f.saved(); await f.spawn();
    appendFileSync(f.path, f.record(MESSAGE, { turn_id: "new-turn" }));
    await f.admit(); f.scan(); expect(f.quota()).toHaveLength(1);
  });
  it.each(["id", "cwd", "source"])("a selected DB row cannot borrow a rollout with different %s metadata", async field => {
    const f = setup("codex", OLD); f.saved();
    const meta = { id: ID, cwd: dirname(f.instance), source: "cli" };
    if (field === "id") meta.id = "01a1afde-52f1-7e82-887e-c75c389cde4c";
    if (field === "cwd") meta.cwd += "/other-directory";
    if (field === "source") meta.source = "vscode";
    const other = join(process.env.CODEX_HOME!, "sessions", "other-rollout.jsonl");
    writeFileSync(other, JSON.stringify({ type: "session_meta", payload: meta }) + "\n" + f.record());
    const db = new Database(join(process.env.CODEX_HOME!, "state_5.sqlite"));
    db.prepare("UPDATE threads SET rollout_path = ? WHERE id = ?").run(other, ID); db.close();
    await f.spawn(); expect((f.backend as CodexBackend).quotaReplayHistory()).toBeNull();
    await f.admit(); f.scan(); expect(f.quota()).toHaveLength(1);
  });
  it("a different resumed session gets no other session's quota proof", async () => {
    const f = setup("codex", OLD); f.saved();
    writeFileSync(f.path, JSON.stringify({ type: "session_meta", payload: { id: "other-session", cwd: "/other", source: "cli" } }) + "\n" + f.record());
    await f.spawn(); await f.admit(); f.scan(); expect(f.quota()).toHaveLength(1);
  });
  it("empty and loading frames before restored history do not consume its proof", async () => {
    const f = setup("codex", ""); f.saved(); await f.spawn();
    const frames = ["", fixture("codex-0159-resume-loading.pane.txt"), OLD, OLD];
    // Charge one startup tick per capture so scheduler load cannot exhaust the budget between fixture frames.
    let clock = performance.now(); const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    f.tmux.capturePane.mockImplementation(async () => { clock++; return frames.shift() ?? OLD; });
    await f.admit(); now.mockRestore();
    expect(frames).toEqual([]); expect(f.tmux.capturePane).toHaveBeenCalledTimes(4);
    f.scan(OLD); expect(f.quota()).toEqual([]);
  });
  it.each(["dialog", "transient"])("exhausting startup on an unresolved %s never absorbs quota history", async kind => {
    const f = setup("codex", OLD + "\nfixture unresolved phase"); f.saved(); await f.spawn();
    if (kind === "dialog") {
      vi.spyOn(f.backend, "getStartupDialogs").mockReturnValue([
        { pattern: /fixture unresolved phase/, description: "fixture unresolved choice", keys: [], holdOnly: true },
      ]);
    } else {
      vi.spyOn(f.backend as CodexBackend, "getInputUnavailableTransients").mockReturnValue([
        { pattern: /fixture unresolved phase/, description: "fixture input transient", isActive: pane => pane.includes("fixture unresolved phase") },
      ]);
      f.d.inputTransientGuardGeneration = f.d.spawnGeneration;
      expect(f.d.inputTransientInPane(f.state.pane)?.description).toBe("fixture input transient");
    }
    await f.admit();
    const expected = kind === "dialog" ? "dialog still on screen" : "input was still unavailable";
    expect(f.logger.warn.mock.calls.some(call => String(call.at(-1)).includes(expected))).toBe(true);
    expect(f.tmux.sendKeys).not.toHaveBeenCalled(); expect(f.tmux.sendSpecialKey).not.toHaveBeenCalled();
    f.state.pane = "■ " + MESSAGE + "\n\n› Ask Codex to do anything\n  Context 100% left";
    f.scan(); expect(f.quota()).toEqual([expect.objectContaining({ action: "pause" })]);
  });
  it("history absent at admission never suppresses a later single hit", async () => {
    const f = setup("codex", "› Ask Codex to do anything\n  Context 100% left"); f.saved(); await f.spawn();
    await f.admit(); f.scan(HIT); expect(f.quota()).toHaveLength(1);
  });
  it("a handled row scrolling out then a later single hit re-arms", async () => {
    const f = setup("codex", OLD); f.saved(); await f.spawn(); await f.admit(); f.scan();
    f.scan("› Ask Codex to do anything\n  Context 100% left");
    f.scan(HIT); expect(f.quota()).toHaveLength(1);
  });
  it("Grok captures before the real respawn hook; stale text is quiet, a new error still reports", async () => {
    const f = setup("grok", GROK); writeFileSync(join(f.instance, "session-id"), ID);
    const order: string[] = [];
    f.tmux.capturePane.mockImplementation(async () => { order.push("capture"); return f.state.pane; });
    f.tmux.respawnWindow.mockImplementation(async () => { order.push("respawn"); f.state.pane = GROK; });
    await f.spawn(true); expect(order.slice(0, 2)).toEqual(["capture", "respawn"]);
    await f.admit(); f.scan(); expect(f.quota()).toEqual([]);
    f.scan(GROK + "\n┃ out of credits (new call)\n│ ❯ │"); expect(f.quota()).toHaveLength(1);
  });
  it.each([
    "compact-401-usage-120", "compact-401-credits-120", "compact-401-usage-80", "compact-401-credits-80",
    "1.0.88-compact-401-usage-80",
  ])("Grok preserves the multiline quota history before wake: %s", async name => {
    // Omit only the cosmetic header: the rig folder itself contains "401",
    // which the historical broad auth rule also matches, outside this frame.
    const pane = fixture(`grok-1.0.89-audit/panes/${name}.pane.txt`).split("\n").slice(1).join("\n");
    const f = setup("grok", pane); writeFileSync(join(f.instance, "session-id"), ID);
    await f.spawn(true); await f.admit(); f.scan();
    expect(f.quota()).toEqual([]);
    expect(f.logger.debug.mock.calls.some(c => c[0]?.evidence === "before-resume")).toBe(true);
    f.scan(pane + "\n│ ❯ a new call │\n" + pane);
    expect(f.quota()).toHaveLength(1);
  });
  it("Grok has no history exemption without a resumed, readable preserved pane", async () => {
    const f = setup("grok", GROK); await f.spawn(true); await f.admit(); f.scan();
    expect(f.quota()).toHaveLength(1);
  });
  it("a read failure on Grok's old pane stays unknown", async () => {
    const f = setup("grok", GROK); writeFileSync(join(f.instance, "session-id"), ID);
    f.tmux.capturePane.mockRejectedValueOnce(new Error("unreadable"));
    await f.spawn(true); await f.admit(); f.scan(); expect(f.quota()).toHaveLength(1);
  });
  it("Grok weekly live modal remains a live pause after historical quota was absorbed", async () => {
    const f = setup("grok", GROK); writeFileSync(join(f.instance, "session-id"), ID);
    await f.spawn(true); await f.admit(); f.scan(); f.state.pane = WEEKLY;
    f.tmux.sendKeys.mockImplementation(async () => { f.state.pane = "╭──────╮\n│ ❯    │\n╰──────╯\n  Shift+Tab:mode  │  Ctrl+x:shortcuts"; return true; });
    vi.useFakeTimers(); f.monitor(); await vi.advanceTimersByTimeAsync(16_000);
    expect(f.tmux.sendKeys).toHaveBeenCalledExactlyOnceWith("X");
    expect(f.quota()).toEqual([expect.objectContaining({ action: "pause", skipUsageVerify: true })]);
  });
});

describe("pre-input observation is committed only for this input's owner", () => {

  it("a new real Codex error after acknowledged input replaces the old row without increasing the viewport count", async () => {
    // Retained Codex0.165 Windows/mock captures: the old error scrolls out while an identical new error is painted.
    const before = fixture("codex-0165-same-count-before.pane.txt"), after = fixture("codex-0165-same-count-after.pane.txt");
    const f = setup("codex", before);
    const pattern = f.backend.getErrorPatterns!().find(ep => (Daemon as any).isCodexUsageLimitPause(ep))!.pattern;
    expect((Daemon as any).countOccurrences(pattern, before)).toBe(1);
    expect((Daemon as any).countOccurrences(pattern, after)).toBe(1);
    f.d.sendDeliveryEnter = vi.fn(async () => true); f.d.confirmSubmitted = vi.fn(async () => "submitted");
    vi.useFakeTimers(); const input = f.d.submitSystemPaste("Q-NEW-LIMIT-d702cfa6", "same-count");
    await vi.advanceTimersByTimeAsync(1000); await expect(input).resolves.toBe(true);
    expect(f.tmux.pasteBuffer).toHaveBeenCalledTimes(1); expect(f.d.sendDeliveryEnter).toHaveBeenCalledOnce();
    f.scan(); expect(f.quota()).toEqual([]);
    f.state.pane = after; f.monitor(); await vi.advanceTimersByTimeAsync(6000);
    expect(f.quota()).toEqual([expect.objectContaining({ action: "pause" })]);
  });


  it.each(["missing", "ambiguous", "already-visible", "before-marker"])("a %s marker cannot promote an old same-count quota", async kind => {
    const before = fixture("codex-0165-same-count-before.pane.txt"), after = fixture("codex-0165-same-count-after.pane.txt");
    const marker = "Q-NEW-LIMIT-d702cfa6", f = setup("codex", kind === "already-visible" ? marker + "\n" + before : before);
    const evidence = await f.d.capturePaneEvidence({ value: marker, unique: false }); f.d.commitPreInputQuotaHistory(evidence);
    const screen = kind === "missing" ? after.replace(marker, "other request")
      : kind === "ambiguous" ? marker + "\n" + after
      : kind === "before-marker" ? before.replace("› Ask Codex to do anything", "› " + marker + "\n\n› Ask Codex to do anything") : after;
    f.scan(screen); expect(f.quota()).toEqual([]);
  });
  it.each(["spawnGeneration", "launchFenceEpoch", "launchAttempt", "tmux", "window"])("a changed %s revokes a committed same-count input boundary", async field => {
    const f = setup("codex", fixture("codex-0165-same-count-before.pane.txt"));
    f.d.commitPreInputQuotaHistory(await f.d.capturePaneEvidence({ value: "Q-NEW-LIMIT-d702cfa6", unique: false }));
    if (field === "tmux") f.d.tmux = { ...f.tmux };
    else if (field === "window") f.tmux.getWindowId = () => "@replacement";
    else f.d[field]++;
    f.scan(fixture("codex-0165-same-count-after.pane.txt")); expect(f.quota()).toEqual([]);
  });
  it("a handled reserve incident cannot swallow a new quota after the acknowledged marker", async () => {
    const f = setup("codex", fixture("codex-0165-same-count-before.pane.txt"));
    f.d.commitPreInputQuotaHistory(await f.d.capturePaneEvidence({ value: "Q-NEW-LIMIT-d702cfa6", unique: false }));
    f.d.codexReserveAck = { generation: f.d.spawnGeneration, count: 1 };
    f.scan(fixture("codex-0165-same-count-after.pane.txt")); expect(f.quota()).toHaveLength(1);
    f.scan(fixture("codex-0165-same-count-after.pane.txt")); expect(f.quota()).toHaveLength(1);
  });
  it("stopping retires a committed same-count input boundary", async () => {
    const f = setup("codex", fixture("codex-0165-same-count-before.pane.txt"));
    f.d.commitPreInputQuotaHistory(await f.d.capturePaneEvidence({ value: "Q-NEW-LIMIT-d702cfa6", unique: false }));
    f.d.deliveryWritesStopping = true;
    f.scan(fixture("codex-0165-same-count-after.pane.txt")); expect(f.quota()).toEqual([]);
  });

  it("the same post-input quota stays consumed beyond the notification cooldown", async () => {
    const f = setup("codex", fixture("codex-0165-same-count-before.pane.txt"));
    f.d.commitPreInputQuotaHistory(await f.d.capturePaneEvidence({ value: "Q-NEW-LIMIT-d702cfa6", unique: false }));
    const after = fixture("codex-0165-same-count-after.pane.txt");
    f.scan(after); expect(f.quota()).toHaveLength(1);
    f.d.clearErrorRecoveryGate();
    f.d.evaluateErrorPatterns(after, f.backend.getErrorPatterns(), f.backend.getReadyPattern(), Date.now() + 900_000);
    expect(f.quota()).toHaveLength(1);
  });

  it("Grok also counts a new identical quota below its acknowledged input", async () => {
    const f = setup("grok", GROK);
    f.d.commitPreInputQuotaHistory(await f.d.capturePaneEvidence({ value: "next-request", unique: false }));
    const after = "│ ❯ next-request │\n┃ out of credits\n│ ❯ │";
    const ep = f.backend.getErrorPatterns!().find(ep => ep.type === "quota" && ep.pattern.test("┃ out of credits"))!;
    expect((Daemon as any).countOccurrences(ep.pattern, GROK)).toBe(1); expect((Daemon as any).countOccurrences(ep.pattern, after)).toBe(1);
    f.scan(after); f.scan(after); expect(f.quota()).toHaveLength(1);
  });
  it.each(["usage-120", "credits-120", "usage-80", "credits-80"])("Grok counts a new multiline compaction quota after input: %s", async kind => {
    const pane = fixture(`grok-1.0.89-audit/panes/compact-401-${kind}.pane.txt`);
    const f = setup("grok", pane);
    f.d.commitPreInputQuotaHistory(await f.d.capturePaneEvidence({ value: "next-request", unique: false }));
    const ep = f.backend.getErrorPatterns!().find(ep => ep.type === "quota" && ep.pattern.test(pane))!;
    const frame = ep.pattern.exec(pane)![0];
    const after = `│ ❯ next-request │\n${frame}\n│ ❯ │`;
    expect((Daemon as any).countOccurrences(ep.pattern, pane)).toBe(1);
    expect((Daemon as any).countOccurrences(ep.pattern, after)).toBe(1);
    f.scan(after); f.scan(after); expect(f.quota()).toHaveLength(1);
  });

  it.each(["ordinary", "system"])("the real %s paste path absorbs only the captured old rows", async path => {
    const f = setup("grok", GROK);
    f.d.paneInTmuxMode = vi.fn(async () => false);
    f.d.sendDeliveryEnter = vi.fn(async () => true);
    f.d.confirmSubmitted = vi.fn(async () => "submitted");
    vi.useFakeTimers();
    const input = path === "ordinary" ? f.d.writeMessageToPane("next-input", "@9", false)
      : f.d.submitSystemPaste("next-input", "quota-test");
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(input).resolves.toBe(true);
    expect(f.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    f.scan(); expect(f.quota()).toEqual([]);
    f.scan(GROK + "\n┃ out of credits (new request)"); expect(f.quota()).toHaveLength(1);
  });
  it("an unconfirmed Enter does not absorb the quota row", async () => {
    const f = setup("grok", GROK); f.d.sendDeliveryEnter = vi.fn(async () => false);
    vi.useFakeTimers(); const pending = f.d.submitSystemPaste("next", "quota-test");
    await vi.advanceTimersByTimeAsync(1_000); await expect(pending).resolves.toBe(false);
    f.scan(); expect(f.quota()).toHaveLength(1);
  });
  it("a failed paste does not absorb the quota row", async () => {
    const f = setup("grok", GROK); f.tmux.pasteBuffer.mockResolvedValue(false);
    await expect(f.d.submitSystemPaste("next", "quota-test")).resolves.toBe(false);
    f.scan(); expect(f.quota()).toHaveLength(1);
  });

  it.each(["codex", "grok"] as const)("%s retains old text but reports newly appended quota", async kind => {
    const f = setup(kind, kind === "codex" ? OLD : GROK);
    const evidence = await f.d.capturePaneEvidence({ value: "next-input", unique: true });
    f.d.commitPreInputQuotaHistory(evidence); f.scan(); expect(f.quota()).toEqual([]);
    f.scan(f.state.pane + (kind === "codex" ? "\n" + HIT : "\n┃ out of credits (current call)"));
    expect(f.quota()).toHaveLength(1);
  });
  it.each(["spawnGeneration", "launchFenceEpoch", "launchAttempt"])("a changed %s refuses old pre-input evidence", async field => {
    const f = setup("grok", GROK); const evidence = await f.d.capturePaneEvidence({ value: "next", unique: true });
    f.d[field]++; f.d.commitPreInputQuotaHistory(evidence); f.scan(); expect(f.quota()).toHaveLength(1);
  });
  it.each(["tmux", "window"])("a replaced %s refuses pre-input evidence", async field => {
    const f = setup("grok", GROK); const evidence = await f.d.capturePaneEvidence({ value: "next", unique: true });
    if (field === "tmux") f.d.tmux = { ...f.tmux };
    else f.tmux.getWindowId = () => "@replacement";
    f.d.commitPreInputQuotaHistory(evidence); f.scan(); expect(f.quota()).toHaveLength(1);
  });
  it("an owner change while capture is pending supplies no history", async () => {
    const f = setup("grok", GROK); let release!: (text: string) => void;
    f.tmux.capturePane.mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }));
    const pending = f.d.capturePaneEvidence({ value: "next", unique: true });
    f.d.spawnGeneration++; release(GROK);
    f.d.commitPreInputQuotaHistory(await pending); f.scan(); expect(f.quota()).toHaveLength(1);
  });
});

describe("bounded, immutable Codex rollout evidence", () => {
  it("only real structured timestamped quota completions qualify; file change revokes the snapshot", () => {
    const f = setup("codex", OLD); f.saved(); const history = snapshotCodexQuotaHistory(f.path);
    expect(history?.messages).toEqual([MESSAGE]); expect(history?.current()).toBe(true);
    appendFileSync(f.path, f.record()); expect(history?.current()).toBe(false);
  });
  it.each([
    { type: "assistant", message: MESSAGE },
    { type: "event_msg", payload: { type: "task_complete", turn_id: "turn", error: { message: MESSAGE } } },
    { timestamp: "2999-01-01T00:00:00Z", type: "event_msg", payload: { type: "task_complete", turn_id: "turn", error: { message: MESSAGE, codex_error_info: "usage_limit_exceeded" } } },
  ])("ambiguous/quoted/future records do not qualify", record => {
    const f = setup("codex", OLD); writeFileSync(f.path, JSON.stringify(record) + "\n");
    expect(snapshotCodexQuotaHistory(f.path)).toBeNull();
  });
  it("partial records and missing files provide no proof", () => {
    const f = setup("codex", OLD); f.saved(); appendFileSync(f.path, '{"type":');
    expect(snapshotCodexQuotaHistory(f.path)).toBeNull(); rmSync(f.path);
    expect(snapshotCodexQuotaHistory(f.path)).toBeNull();
  });
  it("full messages must match; a different quota row is not old, and wrapping does not change identity", () => {
    const pattern = /you['’]ve hit your usage limit/i;
    expect(quotaHistoryCount(OLD, pattern, [MESSAGE])).toBe(1);
    expect(quotaHistoryCount(HIT, pattern, [MESSAGE])).toBe(0);
    expect(quotaHistoryCount(OLD, pattern, [MESSAGE, MESSAGE])).toBe(1);
  });
});


describe("quota input marker placement", () => {
  it("follows wrapped Unicode markers while retaining raw error text", () => {
    expect(quotaAfterInput("› 前文 abc\n  def\n■ quota text", "abcdef")).toBe("\n■ quota text");
    expect(quotaAfterInput("› 前文 🐈\n marker\n■ quota text", "🐈marker")).toBe("\n■ quota text");
  });
  it.each(["", "missing", "twice"])("a %s marker has no unambiguous position", kind => {
    expect(quotaAfterInput("twice twice", kind)).toBeNull();
  });
});
