/**
 * M-4323: muse takes a delivery into its own queue while a run is active (supportsQueuedInput), like Claude Code (#1169).
 *
 * Before, muse had no busy hand-off: every delivery waited for the end of the run, and a muse run is the whole task —
 * 8 to 31 minutes on the live fleet — so messages sat `queued` while the agent kept reporting from inside its run.
 *
 * Measured offline on muse 1.4.28 under AgEnD's launch flags (bwrap --unshare-all, a Responses-SSE mock whose runs are
 * several `sleep` tool steps; tests/fixtures/muse-1.4.28-queue/, rig/ and the mock logs there): a paste + Enter while a
 * run is active shows as `◆ Queued input · ↑ to edit · esc to send now` right above the empty box, and the mock's next
 * request in the SAME run carries it — 1–8 s after the Enter, once each, two queued within one step included, and a
 * bare Enter after it changes nothing. The hand-off is proven on the box (readInputRow): our message_id in the queue, or
 * a queue entry the box did not have before the paste (a long paste stays collapsed as `[Pasted Content N chars]`).
 *
 * Real Daemon and DeliveryOutbox, stub tmux serving the captures; nothing starts a CLI, a fleet or a tmux server.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Daemon } from "../src/daemon.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { MuseBackend, readMuseInputBox } from "../src/backend/muse.js";
import type { CliBackend } from "../src/backend/types.js";

const FIX = join(__dirname, "fixtures");
const pane = (name: string) => readFileSync(join(FIX, "muse-1.4.28-queue", `${name}.pane.txt`), "utf8");
const IDLE = pane("idle");
const BUSY_EMPTY = pane("busy-empty");
/** Our 5-line delivery pasted into the box of a busy muse, before its Enter. */
const BUSY_PASTED = pane("busy-pasted");
/** …and right after the Enter: in the queue, the box empty again. */
const BUSY_QUEUED = pane("busy-queued");
const COLLAPSED_PASTED = pane("busy-collapsed-pasted");
const COLLAPSED_QUEUED = pane("busy-collapsed-queued");
const ONE_QUEUED = pane("busy-one-queued");
const TWO_QUEUED = pane("busy-two-queued");

/** Every muse capture in the tree, so the reader is held to all of them. */
function museFixtures(): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(FIX, { recursive: true }) as string[]) {
    if (/(^|\/)muse[^/]*(\/|\.pane\.txt$)/.test(entry) && entry.endsWith(".pane.txt")) out.push(entry);
  }
  return out.sort();
}

describe("the backend", () => {
  const backend = new MuseBackend("/nonexistent-m4323");

  it("hands deliveries to muse's queue, proven on its box", () => {
    expect(backend.supportsQueuedInput()).toBe(true);
    expect((backend as CliBackend).getQueuedInputMarker).toBeUndefined();
  });

  it("reads the box and the queue above it on the live captures", () => {
    expect(backend.readInputRow(IDLE)).toEqual({ text: "", collapsedPastes: 0 });
    expect(backend.readInputRow(pane("idle-after-run"))).toEqual({ text: "", collapsedPastes: 0 });
    // A running tool's own `└ (ctrl+b to send to background)` row right above the box is not a queue.
    expect(BUSY_EMPTY).toMatch(/^└ \(ctrl\+b to send to background\)$/m);
    expect(backend.readInputRow(BUSY_EMPTY)).toEqual({ text: "", collapsedPastes: 0 });
    expect(backend.readInputRow(BUSY_PASTED)?.text).toBe([
      "[agend-delivery-id:QMsgOne-0000-4000-8000-000000000001]",
      "[from:AgEnD Leader (agend-leader-t1)] QMsgOne: please read this.",
      "line 0 of QMsgOne body text",
      "line 1 of QMsgOne body text",
      "(message_id: xmsg-QMsgOne | correlation_id: c-QMsgOne)",
    ].join("\n"));
    expect(backend.readInputRow(BUSY_QUEUED)).toEqual({ text: "", collapsedPastes: 0, queued: true, queuedEntries: 1 });
    expect(backend.readInputRow(COLLAPSED_PASTED)).toEqual({ text: "[Pasted Content 1369 chars]", collapsedPastes: 1 });
    expect(backend.readInputRow(COLLAPSED_QUEUED)).toEqual({ text: "", collapsedPastes: 0, queued: true, queuedEntries: 1 });
    expect(backend.readInputRow(pane("busy-collapsed-cjk-queued"))?.queuedEntries).toBe(1);
    expect(backend.readInputRow(TWO_QUEUED)?.queuedEntries).toBe(2);
    expect(backend.readInputRow(pane("busy-four-queued"))?.queuedEntries).toBe(4);
    // A draft under the queue: the header loses its key hints; clearing the draft leaves the queue as it was.
    expect(pane("busy-queued-with-draft")).toMatch(/^◆ Queued input$/m);
    expect(backend.readInputRow(pane("busy-queued-with-draft"))).toEqual({ text: "a short draft\nsecond line", collapsedPastes: 0, queued: true, queuedEntries: 1 });
    expect(backend.readInputRow(pane("busy-queued-draft-cleared"))).toEqual({ text: "", collapsedPastes: 0, queued: true, queuedEntries: 1 });
  });

  it("a queue only on the captures that have one, and a box exactly where inputDraft finds one, on every muse capture", () => {
    const files = museFixtures();
    expect(files.length).toBeGreaterThan(500);
    const queued = files.filter(f => backend.readInputRow(readFileSync(join(FIX, f), "utf8"))?.queued === true);
    expect(queued).toEqual([
      "muse-1.4.28-queue/busy-collapsed-cjk-queued.pane.txt", "muse-1.4.28-queue/busy-collapsed-queued.pane.txt",
      "muse-1.4.28-queue/busy-four-queued.pane.txt", "muse-1.4.28-queue/busy-one-queued.pane.txt",
      "muse-1.4.28-queue/busy-queued-after-taken.pane.txt", "muse-1.4.28-queue/busy-queued-bare-enter.pane.txt",
      "muse-1.4.28-queue/busy-queued-draft-cleared.pane.txt", "muse-1.4.28-queue/busy-queued-with-draft.pane.txt",
      "muse-1.4.28-queue/busy-queued.pane.txt", "muse-1.4.28-queue/busy-two-queued.pane.txt",
      // The 1.4.28 audit's plain Enter mid-turn (M-4287), on the echo provider: the same queue, before "esc to send now".
      "muse-1.4.28/control/echo-busy-enter.pane.txt", "muse-1.4.28/echo-busy-enter.pane.txt",
    ].sort());
    for (const f of files) {
      const text = readFileSync(join(FIX, f), "utf8");
      expect(backend.readInputRow(text) === null, relative(FIX, join(FIX, f))).toBe(backend.inputDraft(text) === null);
    }
  });

  it("only the exact block right above the box is a queue", () => {
    const lines = TWO_QUEUED.split("\n");
    const sep = lines.findIndex((row, i) => /^─{10,}$/.test(row) && lines[i + 1] === "❯");
    const at = (rows: string[]) => readMuseInputBox(rows.join("\n"))?.queuedEntries ?? 0;
    expect(at(lines)).toBe(2);
    // a transcript row between the block and the box
    expect(at([...lines.slice(0, sep), "◆ a reply row", ...lines.slice(sep)])).toBe(0);
    // the last entry not drawn with `└`, or a `├` entry after it
    expect(at(lines.map(row => row.replace(/^└ /, "├ ")))).toBe(0);
    // …even with its continuation drawn to match: a block that never closes with `└` is not muse's queue
    const last = lines.findIndex(row => row.startsWith("└ [agend-delivery-id"));
    expect(at(lines.map((row, i) => (i === last ? row.replace(/^└ /, "├ ") : i === last + 1 ? row.replace(/^ {2}/, "│ ") : row)))).toBe(0);
    const header = lines.findIndex(row => row.startsWith("◆ Queued input"));
    expect(at([...lines.slice(0, sep), "├ a third entry after the last", ...lines.slice(sep)])).toBe(0);
    expect(at([...lines.slice(0, sep), "└ a second last entry", ...lines.slice(sep)])).toBe(0);
    // a continuation row in the wrong column for its entry
    expect(at(lines.map((row, i) => (i === header + 2 ? row.replace(/^│ /, "  ") : row)))).toBe(0);
    // the header quoted, indented, in a reply
    expect(at(lines.map((row, i) => (i === header ? `  ${row}` : row)))).toBe(0);
    // no header on the screen (a queue too tall for it): nothing vouches for a queue
    expect(at(lines.filter((_, i) => i !== header))).toBe(0);
  });
});

interface Screen {
  pasted: boolean; enters: number; captures: number; waited: number;
  pastedAfterWaits: number | null;
}

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } } as any;

function makeDaemon(root: string, backend: MuseBackend, screen: (s: Screen) => string, readiness: "busy" | "ready" = "busy") {
  const instanceDir = join(root, "instances", "worker");
  mkdirSync(instanceDir, { recursive: true });
  writeFileSync(join(instanceDir, "window-id"), "@worker");
  const s: Screen = { pasted: false, enters: 0, captures: 0, waited: 0, pastedAfterWaits: null };
  const control = {
    getObservationResetAt: () => 0, getLastOutputAt: () => undefined, isIdle: () => false, hasOutputSince: () => true,
    waitUntilIdle: vi.fn(async () => true),
  };
  const daemon: any = new Daemon("worker", {
    working_directory: root, log_level: "error", backend: "muse",
    restart_policy: { max_retries: 10, backoff: "exponential", reset_after: 300 },
    context_guardian: { max_age_hours: 4, grace_period_ms: 600_000 },
  }, instanceDir, false, backend as any, control as any, logger);
  const tmux = {
    capturePane: vi.fn(async () => { s.captures++; return screen(s); }),
    capturePaneWithHistory: vi.fn(async () => screen(s)),
    pasteBuffer: vi.fn(async () => { s.pasted = true; s.pastedAfterWaits ??= s.waited; return true; }),
    sendSpecialKey: vi.fn(async (key: string) => { if (key === "Enter") s.enters++; return true; }),
    getLastPasteError: vi.fn(), isLastPasteFailureRecoverable: vi.fn(() => true), getLastSendSpecialKeyError: vi.fn(),
    getWindowId: () => "@worker",
  };
  daemon.tmux = tmux;
  vi.spyOn(daemon, "wake").mockResolvedValue(undefined);
  vi.spyOn(daemon, "waitForInputTransientToClear").mockResolvedValue(true);
  vi.spyOn(daemon, "paneReadinessForDelivery").mockResolvedValue(readiness);
  vi.spyOn(daemon, "waitForPaneReadyForDelivery").mockImplementation(async () => { s.waited++; return true; });
  vi.spyOn(daemon, "probeBlockingDialog").mockResolvedValue({ state: "clear" });
  return { daemon, tmux, control, s };
}

async function deliverToMuse(screen: (s: Screen) => string, messageId = "xmsg-QMsgOne", readiness: "busy" | "ready" = "busy") {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), "agend-m4323-")); roots.push(root);
  const outbox = new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-test");
  const { daemon, tmux, control, s } = makeDaemon(root, new MuseBackend(join(root, "instances", "worker")), screen, readiness);
  daemon.setDeliveryOutboxPort(outbox);
  const row = outbox.admit({
    operationId: "op", sourceKey: "s:op:w:fleet_inbound", sourceInstance: "source", sourceDaemonBootId: "sb",
    targetInstance: "worker", kind: "fleet_inbound", payload: { type: "fleet_inbound", content: "hello", meta: {} },
  }).delivery;
  const claimed = outbox.claimNext("manager-test", () => daemon.bootId, new Set())!;
  const failed = vi.fn(); daemon.on("message_failed", failed);
  daemon.pushChannelMessage("hello", {
    delivery_id: row.deliveryId, delivery_attempt: String(claimed.attemptNo), from_instance: "source", correlation_id: "c",
    user: "instance:source", user_id: "instance:source", message_id: messageId, chat_id: "chat", thread_id: "", ts: new Date().toISOString(),
  });
  for (let i = 0; i < 120 && !(tmux.pasteBuffer.mock.calls.length > 0 && outbox.get(row.deliveryId)?.state !== "delivering"); i++) {
    await vi.advanceTimersByTimeAsync(1_000);
  }
  await vi.advanceTimersByTimeAsync(5_000);
  const attempt = (outbox as any).db.prepare("SELECT evidence, submission_mode FROM delivery_attempts WHERE delivery_id=?").get(row.deliveryId) as { evidence: string | null; submission_mode: string | null };
  return { state: outbox.get(row.deliveryId)?.state, evidence: attempt?.evidence ?? null, mode: attempt?.submission_mode ?? null, tmux, control, failed, s };
}

describe("an ordinary delivery to a BUSY muse pane", () => {
  it("is handed to muse's queue at once — no wait for the run to end, one paste — proven by our message_id in the queue", async () => {
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : s.enters === 0 ? BUSY_PASTED : BUSY_QUEUED));
    expect(r.state).toBe("delivered");
    expect(r.mode).toBe("native_queue_handoff");
    expect(r.evidence).toBe("positive submission proof");
    expect(r.control.waitUntilIdle).not.toHaveBeenCalled();
    expect(r.s.waited).toBe(0);
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(r.failed).not.toHaveBeenCalled();
  });

  it("a long paste muse shows collapsed (no message_id on screen): proven by the queue entry the box did not have", async () => {
    expect(COLLAPSED_QUEUED).not.toContain("xmsg-QMsgLong");
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : s.enters === 0 ? COLLAPSED_PASTED : COLLAPSED_QUEUED), "xmsg-QMsgLong");
    expect(r.state).toBe("delivered");
    expect(r.mode).toBe("native_queue_handoff");
    expect(r.evidence).toBe("positive submission proof");
    expect(r.control.waitUntilIdle).not.toHaveBeenCalled();
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
  });

  it("a paste the TUI swallowed (box empty, no queue, nothing of ours): uncertain, never pasted twice", async () => {
    expect(BUSY_EMPTY).not.toContain("xmsg-m4323-swallowed");
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : BUSY_EMPTY), "xmsg-m4323-swallowed");
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(r.state).toBe("uncertain");
    expect(r.evidence).toBe("native-queue-proof:unproven");
  });

  it("our text still in the box after the Enters: never pasted twice", async () => {
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : s.enters < 3 ? BUSY_PASTED : BUSY_QUEUED));
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(r.state).toBe("delivered");
  });

  it("the box cannot be read (the bottom of the screen is not muse's layout): nothing is written until readiness is waited for", async () => {
    const noBox = BUSY_EMPTY.replace(/^ {2}mock-model · .*$/m, "  1 Allow");
    expect(readMuseInputBox(noBox)).toBeNull();
    const r = await deliverToMuse(s => (s.waited > 0 ? (!s.pasted ? BUSY_EMPTY : s.enters === 0 ? BUSY_PASTED : BUSY_QUEUED) : noBox));
    expect(r.s.waited).toBeGreaterThan(0);
    expect(r.s.pastedAfterWaits ?? Infinity).toBeGreaterThanOrEqual(1);
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
  });
});

describe("a queue entry the box did not have proves a hand-off its text cannot", () => {
  const idSignature = { value: "message_id:xmsg-not-on-screen", unique: true };
  /** A second, collapsed entry joining a queue that already holds an older message. */
  const TWO_SECOND_COLLAPSED = (() => {
    const lines = TWO_QUEUED.split("\n");
    const last = lines.findIndex(row => row.startsWith("└ "));
    return [...lines.slice(0, last), "└ [Pasted Content 1369 chars]", ...lines.slice(last + 2)].join("\n");
  })();

  async function verdict(before: string, after: string, signature = idSignature) {
    const root = mkdtempSync(join(tmpdir(), "agend-m4323-sig-")); roots.push(root);
    const { daemon } = makeDaemon(root, new MuseBackend(join(root, "instances", "worker")), () => after);
    return daemon.confirmSubmitted(signature, daemon.paneEvidence(before, signature));
  }

  it("a queue that formed after the paste, or one more entry in a queue that was there: submitted", async () => {
    expect(readMuseInputBox(TWO_SECOND_COLLAPSED)?.queuedEntries).toBe(2);
    expect(await verdict(BUSY_EMPTY, COLLAPSED_QUEUED)).toBe("submitted");
    expect(await verdict(ONE_QUEUED, TWO_SECOND_COLLAPSED)).toBe("submitted");
  });

  it("a queue that was already there, unchanged, vouches for nothing new", async () => {
    expect(await verdict(ONE_QUEUED, ONE_QUEUED)).toBe("unproven");
    expect(await verdict(TWO_QUEUED, TWO_QUEUED)).toBe("unproven");
  });

  it("our collapsed paste still in the box: stranded, whatever the queue shows", async () => {
    expect(await verdict(BUSY_EMPTY, COLLAPSED_PASTED)).toBe("stranded");
  });
});
