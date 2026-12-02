/**
 * M-4093, Prism R1 on #4740: the low-usage reminders through the real daemon scan and the real lifecycle handler.
 * - codex prints its weekly and 5h warnings together: each is recorded exactly once, across repeated scans;
 * - a reminder is not an error: no recovery gate, no failed Hub answer, the Cancel button and the turn go on;
 * - a hard limit on the same pane still is an error (control).
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexBackend } from "../src/backend/codex.js";
import { Daemon } from "../src/daemon.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const fixture = (v: string, name: string) => readFileSync(new URL(`./fixtures/codex-audit-0173/${v}/${name}.pane.txt`, import.meta.url), "utf8");

function monitor() {
  const dir = mkdtempSync(join(tmpdir(), "agend-m4093-")); dirs.push(dir);
  const backend = new CodexBackend(join(dir, "instance"));
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("coder", {
    working_directory: dir, backend: "codex", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
  } as any, dir, false, backend, undefined, { child: () => logger } as any) as any;
  const events: any[] = [];
  d.on("pty_error", (e: any) => events.push(e));
  let now = 10 * 60_000;
  const scan = (pane: string, advanceMs = 5_000) => { now += advanceMs; d.evaluateErrorPatterns(pane, backend.getErrorPatterns(), backend.getReadyPattern(), now, backend.getBusyPattern()); };
  const hubTurn = () => { d.hubAnswerTurnState = { correlationId: "hub-q-1", contactLimit: true, sawWorking: false, restored: false, startedAt: now - 1_000 }; return d.hubAnswerTurnState; };
  return { d, events, scan, hubTurn, now: () => now };
}

describe("M-4093: low-usage reminders through Daemon.evaluateErrorPatterns", () => {
  it.each(["01720", "01730"])("codex %s: the weekly and the 5h warning are each recorded once, across repeated scans", v => {
    const m = monitor(), pane = fixture(v, "near-suppressed");
    for (let i = 0; i < 4; i++) m.scan(pane);
    expect(m.events.map(e => [e.type, e.action, e.quotaAdvisory, e.notice])).toEqual([
      ["quota", "notify", true, "⚠️ Codex weekly limit: under 5% left"],
      ["quota", "notify", true, "⚠️ Codex 5-hour limit: under 5% left"],
    ]);
    m.scan(pane, 10 * 60_000);   // past every cooldown: still history, not new
    expect(m.events).toHaveLength(2);
  });

  it("a reminder arms no recovery gate and fails no Hub answer; the turn goes on", () => {
    const m = monitor(), turn = m.hubTurn();
    m.scan(fixture("01730", "near-suppressed"));
    expect(m.events).toHaveLength(2);
    expect(turn.failed).toBeUndefined();
    expect(turn.sawWorking).toBe(false);
    expect(m.d.errorWaitingForRecovery).toBe(false);
  });

  it("control: the usage-limit stop on the same kind of pane still fails the Hub answer and arms the gate", () => {
    const m = monitor(), turn = m.hubTurn();
    m.scan(fixture("01730", "usage"));
    expect(m.events.map(e => [e.type, e.action, !!e.quotaAdvisory])).toEqual([["quota", "pause", false]]);
    expect(turn.failed).toBe(true);
    expect(m.d.errorWaitingForRecovery).toBe(true);
  });
});

describe("M-4093: the lifecycle takes a reminder as a record, not as an interruption", () => {
  function rig(native = false) {
    const ctx = {
      fleetConfig: { instances: { coder: { backend: "codex" } }, defaults: {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: { insert: vi.fn() }, isPlannedRestart: () => false,
      notifyInstanceTopic: vi.fn(), offerBackendLogin: vi.fn(async () => {}), webhookEmit: vi.fn(), clearCancelButton: vi.fn(),
      checkModelFailover: vi.fn(), restartSingleInstance: vi.fn(async () => {}), getInstanceDir: (n: string) => `/nonexistent/${n}`,
    } as unknown as LifecycleContext & Record<string, any>;
    const lc = new InstanceLifecycle(ctx);
    const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn(), usesNativePane: () => native });
    lc.attachIncidentHandlers("coder", daemon as any); lc.daemons.set("coder", daemon as any);
    return { ctx, daemon };
  }
  const settle = () => new Promise(res => setTimeout(res, 20));

  it.each([false, true])("a reminder (native pane: %s) is logged and sent to webhooks; no topic post, the Cancel button stays, no action", async native => {
    const { ctx, daemon } = rig(native);
    daemon.emit("pty_error", { name: "coder", type: "quota", action: "notify", quotaAdvisory: true,
      message: "Codex 5h limit: less than 5% left", notice: "⚠️ Codex 5-hour limit: under 5% left" });
    await settle();
    expect(ctx.eventLog!.insert).toHaveBeenCalledWith("coder", "pty_error", { type: "quota", action: "notify" });
    expect(ctx.webhookEmit).toHaveBeenCalledWith("pty_error", "coder", expect.objectContaining({ type: "quota", action: "notify" }));
    expect(ctx.notifyInstanceTopic).not.toHaveBeenCalled();
    expect(ctx.clearCancelButton).not.toHaveBeenCalled();
    expect(daemon.requestPauseWhenIdle).not.toHaveBeenCalled();
  });

  it("control: a notify-class error that is not a reminder still posts and retires the Cancel button", async () => {
    const { ctx, daemon } = rig();
    daemon.emit("pty_error", { name: "coder", type: "rate_limit", action: "notify", message: "Rate limited" });
    await settle();
    expect(ctx.notifyInstanceTopic).toHaveBeenCalled();
    expect(ctx.clearCancelButton).toHaveBeenCalledWith("coder");
  });
  it("control: a hard stop on a native pane still posts and asks for the pause", async () => {
    const { ctx, daemon } = rig(true);
    daemon.emit("pty_error", { name: "coder", type: "quota", action: "pause", message: "Codex usage limit reached", notice: "⚠️ Codex usage limit used up — paused" });
    await settle();
    expect(ctx.notifyInstanceTopic).toHaveBeenCalledWith("coder", expect.stringContaining("Codex usage limit used up"));
    expect(daemon.requestPauseWhenIdle).toHaveBeenCalledWith({ reason: "quota" });
  });
});
