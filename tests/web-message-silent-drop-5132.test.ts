/**
 * M-5132 (user-reported, 12-22): a web message sent to an agent while it restarted was held by the fleet, handed to the new
 * daemon once its IPC came back, shown ◷ (the daemon's "queued") — and then never reached the CLI, never ended ✓, ✗ or ⊘,
 * and offered no Retry. A person's message that the daemon ends without writing it to the pane must say so: ❌ (the
 * web's ! with Retry), unless that person's own cancel dropped it (⊘, as before). Real Daemon, stub tmux serving Claude
 * captures (copy-mode-guard-m2267's harness); nothing starts a CLI or a fleet.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";

const pane = (name: string) => readFileSync(join(__dirname, "fixtures", `claude-2.1.293-${name}.pane.txt`), "utf8");
const BUSY_EMPTY = pane("busy-empty"), BUSY_PASTED = pane("long-busy-pasted"), BUSY_QUEUED = pane("long-busy-queued");

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } } as any;

/** A real Daemon on a stub pane: Claude's busy screen, our paste in it, then Claude's queue taking it. */
/** `onLook`: runs once, at the delivery's first look at the pane (its dialog probe, just before the write). */
function makeDaemon(onLook: (d: any) => void = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "agend-5132-")); roots.push(root);
  const instanceDir = join(root, "instances", "leader");
  mkdirSync(instanceDir, { recursive: true });
  writeFileSync(join(instanceDir, "window-id"), "@leader");
  const s = { pasted: 0, enters: 0 };
  const control = { getObservationResetAt: () => 0, getLastOutputAt: () => undefined, isIdle: () => false, hasOutputSince: () => true, waitUntilIdle: vi.fn(async () => true) };
  const backend = new ClaudeCodeBackend(instanceDir);
  const daemon: any = new Daemon("leader", {
    working_directory: root, log_level: "error", backend: "claude-code",
    restart_policy: { max_retries: 10, backoff: "exponential", reset_after: 300 },
    context_guardian: { max_age_hours: 4, grace_period_ms: 600_000 },
  }, instanceDir, false, backend as any, control as any, logger);
  const screen = () => (!s.pasted ? BUSY_EMPTY : s.enters === 0 ? BUSY_PASTED : BUSY_QUEUED);
  daemon.tmux = {
    capturePane: vi.fn(async () => screen()), capturePaneWithHistory: vi.fn(async () => screen()),
    pasteBuffer: vi.fn(async () => { s.pasted++; return true; }),
    sendSpecialKey: vi.fn(async (key: string) => { if (key === "Enter") s.enters++; return true; }),
    paneInMode: vi.fn(async () => false),
    getLastPasteError: vi.fn(), isLastPasteFailureRecoverable: vi.fn(() => true), getLastSendSpecialKeyError: vi.fn(),
    getWindowId: () => "@leader",
  };
  vi.spyOn(daemon, "wake").mockResolvedValue(undefined);
  vi.spyOn(daemon, "waitForInputTransientToClear").mockResolvedValue(true);
  vi.spyOn(daemon, "paneReadinessForDelivery").mockResolvedValue("busy");      // just restarted: not at rest yet → queued (◷)
  vi.spyOn(daemon, "waitForPaneReadyForDelivery").mockResolvedValue(true);
  let looked = false;
  vi.spyOn(daemon, "probeBlockingDialog").mockImplementation(async () => { if (!looked) { looked = true; onLook(daemon); } return { state: "clear" }; });
  vi.spyOn(daemon, "recoverWindow").mockResolvedValue("@leader");
  const events: string[] = [];
  for (const e of ["message_queued", "message_delivered", "message_confirmed", "message_failed"]) daemon.on(e, (d: { messageId: string }) => events.push(`${e}:${d.messageId}`));
  daemon.on("human_messages_cancelled", (d: { messages: Array<{ messageId: string }> }) => { for (const m of d.messages) events.push(`human_messages_cancelled:${m.messageId}`); });
  return { daemon, s, events };
}
/** A person's web message as the fleet hands it over (web-api handleSendMessage's meta). */
const web = (messageId: string, chatId = "chat-1") => ({
  chat_id: chatId, thread_id: chatId ? "topic-1" : "", message_id: messageId,
  user: "person", user_id: "person-1", source: "web", ts: new Date().toISOString(),
});
async function settle(ms = 30_000) { for (let t = 0; t < ms; t += 1_000) await vi.advanceTimersByTimeAsync(1_000); }
const TERMINAL = /^(message_confirmed|message_failed|human_messages_cancelled):/;

describe("M-5132: a person's message the daemon ends without writing it is never left at ◷", () => {
  it("control: an ordinary delivery is written and confirmed", async () => {
    vi.useFakeTimers();
    const { daemon, s, events } = makeDaemon();
    daemon.pushChannelMessage("hi", web("web-ok"));
    await settle();
    expect(s.pasted).toBe(1);
    expect(events).toContain("message_confirmed:web-ok");
  });
  it("the write fence closed just before the write (launch fence moved, no new spawn): reported failed, nothing written", async () => {
    vi.useFakeTimers();
    const { daemon, s, events } = makeDaemon(d => { d.launchFenceEpoch++; });
    daemon.pushChannelMessage("hi", web("web-fence"));
    await settle();
    expect(s.pasted).toBe(0);
    expect(events).toContain("message_queued:web-fence");
    expect(events.filter(e => TERMINAL.test(e))).toEqual(["message_failed:web-fence"]);
  });
  it("control: a stale sign-in found at the write was already reported failed (refuseBlockedDelivery)", async () => {
    vi.useFakeTimers();
    let stale = false;
    const { daemon, s, events } = makeDaemon(() => { stale = true; });
    const real = daemon.staleAuthIssue.bind(daemon);
    vi.spyOn(daemon, "staleAuthIssue").mockImplementation(() => stale || real());
    daemon.pushChannelMessage("hi", web("web-auth"));
    await settle();
    expect(s.pasted).toBe(0);
    expect(events.filter(e => TERMINAL.test(e))).toEqual(["message_failed:web-auth"]);
  });
  it("no pane at all when it arrives (tmux not running): reported failed", async () => {
    vi.useFakeTimers();
    const { daemon, events } = makeDaemon();
    daemon.tmux = null;
    daemon.pushChannelMessage("hi", web("web-notmux"));
    await settle();
    expect(events.filter(e => TERMINAL.test(e))).toEqual(["message_failed:web-notmux"]);
  });
  it("a web-only fleet's message (no platform chat) dropped by the person's Stop: told as cancelled, like a platform one", async () => {
    vi.useFakeTimers();
    const { daemon, s, events } = makeDaemon(d => { d.clearPendingDeliveries(); });
    daemon.pushChannelMessage("hi", web("web-stop", ""));
    await settle();
    expect(s.pasted).toBe(0);
    expect(events.filter(e => TERMINAL.test(e))).toEqual(["human_messages_cancelled:web-stop"]);
  });
  it("a cross-instance message is unchanged: no ❌ from these exits (its sender's own retry decides, #826)", async () => {
    vi.useFakeTimers();
    const { daemon, events } = makeDaemon(d => { d.launchFenceEpoch++; });
    daemon.pushChannelMessage("hi", { ...web("xmsg-peer"), source: "", from_instance: "peer", user: "instance:peer", user_id: "instance:peer" });
    await settle();
    expect(events.filter(e => TERMINAL.test(e))).toEqual([]);
  });
});
