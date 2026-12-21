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
import { humanReceiptMarker } from "../src/inbound-presentation.js";
import { humanBodyHash, prepareDeliveryWire } from "../src/human-delivery-receipts.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { MuseBackend, museShowsPaste, museShowsWhole, readMuseInputBox } from "../src/backend/muse.js";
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

/**
 * #5068: screens built from the real busy capture (busy-empty), drawn as muse 1.4.28 draws them in the captures here:
 * the box holding exactly what was pasted (`❯ ` then two-space rows), and the queue right above the separator (header,
 * `├`/`│ ` entries, a last `└`/two-space entry, each entry's lines joined by spaces). The proof must attribute the box
 * and the queue entry to THIS paste, so a fixture holding another message's text no longer stands in for it.
 */
const SEPARATOR = BUSY_EMPTY.split("\n").find(row => row.startsWith("──"))!;
const WIDTH = SEPARATOR.trimEnd().length;
const wrapped = (lines: string[], lead: string, rest: string) => lines
  .flatMap(line => { const parts: string[] = []; for (let i = 0; i < Math.max(1, line.length); i += WIDTH - 2) parts.push(line.slice(i, i + WIDTH - 2)); return parts; })
  .map((part, i) => (i === 0 ? lead : rest) + part);
/** muse's collapsed label for a paste of exactly this many code points. */
const collapsed = (text: string) => `[Pasted Content ${[...text].length} chars]`;
function museScreen(queue: string[], box = "", header = "◆ Queued input · ↑ to edit · esc to send now"): string {
  const rows = BUSY_EMPTY.split("\n"), top = rows.indexOf(SEPARATOR), prompt = rows.findIndex(row => row.trimEnd() === "❯");
  const queued = queue.length ? [header, ...queue.flatMap((entry, k) => wrapped([entry.replace(/\n/g, " ")], k === queue.length - 1 ? "└ " : "├ ", k === queue.length - 1 ? "  " : "│ "))] : [];
  return [...rows.slice(0, top), ...queued, SEPARATOR, ...(box ? wrapped(box.split("\n"), "❯ ", "  ") : ["❯"]), ...rows.slice(prompt + 1)].join("\n");
}

describe("the backend", () => {
  const backend = new MuseBackend("/nonexistent-m4323");

  it("hands deliveries to muse's queue, proven on its box", () => {
    expect(backend.supportsQueuedInput()).toBe(true);
    expect((backend as CliBackend).getQueuedInputMarker).toBeUndefined();
  });

  it("reads the box and the queue above it on the live captures", () => {
    expect(backend.readInputRow(IDLE)).toEqual({ text: "", collapsedPastes: 0, queueKnown: true });
    expect(backend.readInputRow(pane("idle-after-run"))).toEqual({ text: "", collapsedPastes: 0, queueKnown: true });
    // A running tool's own `└ (ctrl+b to send to background)` row right above the box is not a queue.
    expect(BUSY_EMPTY).toMatch(/^└ \(ctrl\+b to send to background\)$/m);
    expect(backend.readInputRow(BUSY_EMPTY)).toEqual({ text: "", collapsedPastes: 0, queueKnown: true });
    expect(backend.readInputRow(BUSY_PASTED)?.text).toBe([
      "[agend-delivery-id:QMsgOne-0000-4000-8000-000000000001]",
      "[from:AgEnD Leader (agend-leader-t1)] QMsgOne: please read this.",
      "line 0 of QMsgOne body text",
      "line 1 of QMsgOne body text",
      "(message_id: xmsg-QMsgOne | correlation_id: c-QMsgOne)",
    ].join("\n"));
    expect(backend.readInputRow(BUSY_QUEUED)).toMatchObject({ text: "", collapsedPastes: 0, queueKnown: true, queued: true, queuedEntries: 1 });
    expect(backend.readInputRow(BUSY_QUEUED)?.lastQueuedEntry).toMatch(/^\[agend-delivery-id:QMsgOne-[^\]]+\] \[from:.*\(message_id: xmsg-QMsgOne \| correlation_id: c-QMsgOne\)$/);
    expect(backend.readInputRow(COLLAPSED_PASTED)).toEqual({ text: "[Pasted Content 1369 chars]", collapsedPastes: 1, queueKnown: true });
    expect(backend.readInputRow(COLLAPSED_QUEUED)).toEqual({ text: "", collapsedPastes: 0, queueKnown: true, queued: true, queuedEntries: 1, lastQueuedEntry: "[Pasted Content 1369 chars]" });
    expect(backend.readInputRow(pane("busy-collapsed-cjk-queued"))?.queuedEntries).toBe(1);
    expect(backend.readInputRow(TWO_QUEUED)?.queuedEntries).toBe(2);
    expect(backend.readInputRow(pane("busy-four-queued"))?.queuedEntries).toBe(4);
    // A draft under the queue: the header loses its key hints; clearing the draft leaves the queue as it was.
    expect(pane("busy-queued-with-draft")).toMatch(/^◆ Queued input$/m);
    expect(backend.readInputRow(pane("busy-queued-with-draft"))).toMatchObject({ text: "a short draft\nsecond line", collapsedPastes: 0, queueKnown: true, queued: true, queuedEntries: 1 });
    expect(backend.readInputRow(pane("busy-queued-draft-cleared"))).toMatchObject({ text: "", collapsedPastes: 0, queueKnown: true, queued: true, queuedEntries: 1 });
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
      // The 1.5.1 audit's rig run (M-4822): the same plain Enter mid-turn.
      "muse-1.5.1/live/echo-busy-enter.pane.txt",
    ].sort());
    for (const f of files) {
      const text = readFileSync(join(FIX, f), "utf8");
      expect(backend.readInputRow(text) === null, relative(FIX, join(FIX, f))).toBe(backend.inputDraft(text) === null);
    }
  });

  it("only the exact block right above the box is a queue", () => {
    const lines = TWO_QUEUED.split("\n");
    const sep = lines.findIndex((row, i) => /^─{10,}$/.test(row) && lines[i + 1] === "❯");
    // #5068: every malformed block reads as no entries AND as unknown: a count that proves nothing either way.
    const at = (rows: string[]) => { const box = readMuseInputBox(rows.join("\n")); return box?.queueKnown === false ? 0 : box?.queuedEntries ?? (box ? 0 : -1); };
    const unknown = (rows: string[]) => readMuseInputBox(rows.join("\n"))?.queueKnown === false;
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
    expect(unknown(lines.filter((_, i) => i !== header))).toBe(true);
    expect(unknown(lines.map(row => row.replace(/^└ /, "├ ")))).toBe(true);
    expect(unknown(lines.map((row, i) => (i === header + 2 ? row.replace(/^│ /, "  ") : row)))).toBe(true);
    expect(unknown([...lines.slice(0, sep), "└ a second last entry", ...lines.slice(sep)])).toBe(true);
    // a transcript row between a block and the box: the row right above the separator is no queue row — no queue
    expect(unknown([...lines.slice(0, sep), "◆ a reply row", ...lines.slice(sep)])).toBe(false);
  });

  it("#5068: a queue clipped at the top of the screen is unknown, never zero; the same queue revealed reads whole", () => {
    const lines = TWO_QUEUED.split("\n");
    const header = lines.findIndex(row => row.startsWith("◆ Queued input"));
    const clipped = lines.slice(header + 1).join("\n");          // the screen starts below the header
    expect(readMuseInputBox(clipped)).toMatchObject({ queueKnown: false, text: "" });
    expect(readMuseInputBox(clipped)?.queued).toBeUndefined();
    expect(readMuseInputBox(TWO_QUEUED)).toMatchObject({ queueKnown: true, queuedEntries: 2 });
    expect(readMuseInputBox(BUSY_EMPTY)).toMatchObject({ queueKnown: true });
    expect(readMuseInputBox(BUSY_EMPTY)?.queued).toBeUndefined();
  });

  it("#5068: the markers that open queue entries, and a paste shown as exactly itself", () => {
    expect(backend.readTakenMarkers(TWO_QUEUED)).toEqual(["[agend-delivery-id:QMsgEa-0000-4000-8000-000000000001]", "[agend-delivery-id:QMsgEb-0000-4000-8000-000000000001]"]);
    const lines = TWO_QUEUED.split("\n"), header = lines.findIndex(row => row.startsWith("◆ Queued input"));
    expect(backend.readTakenMarkers(lines.slice(header + 1).join("\n"))).toEqual([]);     // a queue that does not read
    expect(backend.readTakenMarkers(BUSY_PASTED)).toEqual([]);                              // in the box: not taken
    const text = "請先讀這段說明 😀 再回覆。\nsecond line";
    expect(museShowsPaste(text, `[Pasted Content ${[...text].length} chars]`)).toBe(false);   // a length is never this paste
    expect(museShowsWhole("short")).toBe(true);
    expect(museShowsWhole("x".repeat(920))).toBe(false);
    expect(museShowsWhole(Array(30).fill("a").join("\n"))).toBe(false);
    expect(museShowsPaste(text, "請先讀這段說明 😀 再回覆。 second line")).toBe(true);
    expect(museShowsPaste(text, "請先讀這段說明 😀 再回覆。")).toBe(false);
    expect(museShowsPaste(text, "")).toBe(false);
  });
});

interface Screen {
  onEnter?: () => void;
  pasted: boolean; enters: number; captures: number; waited: number;
  /** What was pasted last (the delivery's exact text). */
  text: string;
  pastedAfterWaits: number | null;
  /** The capture count when the last paste happened (captures after it see what the paste left). */
  pastedAt: number;
}

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } } as any;

function makeDaemon(root: string, backend: MuseBackend | AntigravityBackend, screen: (s: Screen) => string, readiness: "busy" | "ready" = "busy") {
  const instanceDir = join(root, "instances", "worker");
  mkdirSync(instanceDir, { recursive: true });
  writeFileSync(join(instanceDir, "window-id"), "@worker");
  const s: Screen = { pasted: false, enters: 0, captures: 0, waited: 0, pastedAfterWaits: null, text: "", pastedAt: -1 };
  const control = {
    getObservationResetAt: () => 0, getLastOutputAt: () => undefined, isIdle: () => false, hasOutputSince: () => true,
    waitUntilIdle: vi.fn(async () => true),
  };
  const daemon: any = new Daemon("worker", {
    working_directory: root, log_level: "error", backend: backend.binaryName === "agy" ? "antigravity" : "muse",
    restart_policy: { max_retries: 10, backoff: "exponential", reset_after: 300 },
    context_guardian: { max_age_hours: 4, grace_period_ms: 600_000 },
  }, instanceDir, false, backend as any, control as any, logger);
  const tmux = {
    capturePane: vi.fn(async () => { s.captures++; return screen(s); }),
    capturePaneWithHistory: vi.fn(async () => screen(s)),
    pasteBuffer: vi.fn(async (text: string) => { s.pasted = true; s.text = text; s.pastedAt = s.captures; s.pastedAfterWaits ??= s.waited; return true; }),
    sendSpecialKey: vi.fn(async (key: string) => { if (key === "Enter" && ++s.enters === 1) s.onEnter?.(); return true; }),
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

async function deliverToMuse(screen: (s: Screen) => string, messageId = "xmsg-QMsgOne", readiness: "busy" | "ready" = "busy", content = "hello",
  opts: { turnAt?: number; frameBackend?: "agy" | "muse"; steer?: boolean; before?: (daemon: Daemon) => void } = {}) {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), "agend-m4323-")); roots.push(root);
  const outbox = new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-test");
  const { daemon, tmux, control, s } = makeDaemon(root, opts.frameBackend === "agy" ? new AntigravityBackend(root) : new MuseBackend(join(root, "instances", "worker")), screen, readiness);
  daemon.setDeliveryOutboxPort(outbox);
  const row = outbox.admit({
    operationId: "op", sourceKey: "s:op:w:fleet_inbound", sourceInstance: "source", sourceDaemonBootId: "sb",
    targetInstance: "worker", kind: "fleet_inbound", payload: { type: "fleet_inbound", content: "hello", meta: {} },
  }).delivery;
  const claimed = outbox.claimNext("manager-test", () => daemon.bootId, new Set())!;
  const failed = vi.fn(); daemon.on("message_failed", failed);
  opts.before?.(daemon);
  if (opts.turnAt !== undefined) s.onEnter = () => setTimeout(() => {
    daemon.noteTurnEdge("working");
    setTimeout(() => daemon.noteTurnEdge("idle"), 100);
  }, opts.turnAt);
  (opts.steer ? daemon.steerMessage.bind(daemon) : daemon.pushChannelMessage.bind(daemon))(content, {
    delivery_id: row.deliveryId, delivery_attempt: String(claimed.attemptNo), from_instance: "source", correlation_id: "c",
    user: "instance:source", user_id: "instance:source", message_id: messageId, chat_id: "chat", thread_id: "", ts: new Date().toISOString(),
  });
  for (let i = 0; i < 120 && !(tmux.pasteBuffer.mock.calls.length > 0 && outbox.get(row.deliveryId)?.state !== "delivering"); i++) {
    await vi.advanceTimersByTimeAsync(1_000);
  }
  await vi.advanceTimersByTimeAsync(opts.frameBackend ? 15_000 : 5_000);
  const attempt = (outbox as any).db.prepare("SELECT evidence, submission_mode FROM delivery_attempts WHERE delivery_id=?").get(row.deliveryId) as { evidence: string | null; submission_mode: string | null };
  return { daemon, outbox, id: row.deliveryId, state: outbox.get(row.deliveryId)?.state, evidence: attempt?.evidence ?? null, mode: attempt?.submission_mode ?? null, tmux, control, failed, s };
}

describe("an ordinary delivery to a BUSY muse pane", () => {
  it("is handed to muse's queue at once — no wait for the run to end, one paste — proven by our message_id in the queue", async () => {
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : s.enters === 0 ? museScreen([], s.text) : museScreen([s.text])));
    expect(r.state).toBe("delivered");
    expect(r.mode).toBe("native_queue_handoff");
    expect(r.evidence).toBe("positive submission proof");
    expect(r.control.waitUntilIdle).not.toHaveBeenCalled();
    expect(r.s.waited).toBe(0);
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(r.failed).not.toHaveBeenCalled();
  });

  it("#5068: a paste muse would collapse (its label is only a length) is never handed into the busy queue: it waits for idle", async () => {
    const long = Array.from({ length: 40 }, (_, k) => `line ${k} of a long message that muse shows collapsed`).join("\n");
    expect([...long].length).toBeGreaterThan(919);
    const r = await deliverToMuse(s => (s.waited === 0 ? BUSY_EMPTY : !s.pasted ? IDLE : IDLE), "xmsg-QMsgLong", "busy", long);
    expect(r.s.waited).toBeGreaterThan(0);                      // waited for the run to end
    expect(r.s.pastedAfterWaits ?? Infinity).toBeGreaterThanOrEqual(1);   // never pasted into the busy pane
    expect(r.mode).not.toBe("native_queue_handoff");
  });

  it("a paste the TUI swallowed (box empty, no queue, nothing of ours): caught before the Enter, never pasted twice", async () => {
    expect(BUSY_EMPTY).not.toContain("xmsg-m4323-swallowed");
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : BUSY_EMPTY), "xmsg-m4323-swallowed");
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(r.s.enters).toBe(0);                             // #5068: the box never showed this paste: no Enter
    expect(r.state).not.toBe("delivered");
    expect(r.evidence).toBe("handoff-paste:box-not-this-paste");
  });

  it("our text still in the box after the Enters: never pasted twice", async () => {
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : s.enters < 3 ? museScreen([], s.text) : museScreen([s.text])));
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(r.state).toBe("delivered");
  });

  it("the box cannot be read (the bottom of the screen is not muse's layout): nothing is written until readiness is waited for", async () => {
    const noBox = BUSY_EMPTY.replace(/^ {2}mock-model · .*$/m, "  1 Allow");
    expect(readMuseInputBox(noBox)).toBeNull();
    const r = await deliverToMuse(s => (s.waited > 0 ? (!s.pasted ? BUSY_EMPTY : s.enters === 0 ? museScreen([], s.text) : museScreen([s.text])) : noBox));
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
    // The queue's last entry (not the run's `└ (ctrl+b …)` output row above it), with its continuation row.
    const last = lines.findIndex(row => row.startsWith("└ [agend-delivery-id"));
    return [...lines.slice(0, last), "└ [Pasted Content 1369 chars]", ...lines.slice(last + 2)].join("\n");
  })();

  /** As the write path leaves it once the box showed this paste before the Enter: a whole-text match. */
  const MSG = "[from:source] the message this delivery pasted\nits second line";
  const ours = (entry: string) => museShowsPaste(MSG, entry);
  /** Only the queue count path can prove these: a body signature that is not on screen. */
  const countOnly = { value: "zz-not-on-any-screen", unique: false, queueEntryIsOurs: ours };
  async function verdict(before: string, after: string, signature: any = countOnly) {
    const root = mkdtempSync(join(tmpdir(), "agend-m4323-sig-")); roots.push(root);
    const { daemon } = makeDaemon(root, new MuseBackend(join(root, "instances", "worker")), () => after);
    return daemon.confirmSubmitted(signature, daemon.paneEvidence(before, signature));
  }

  it("a queue that formed after the paste, or one more entry in a queue that was there — that entry being this paste: submitted", async () => {
    expect(readMuseInputBox(TWO_SECOND_COLLAPSED)).toMatchObject({ queuedEntries: 2, lastQueuedEntry: "[Pasted Content 1369 chars]" });
    expect(await verdict(BUSY_EMPTY, museScreen([MSG]))).toBe("submitted");
    expect(await verdict(museScreen(["[from:someone] an older message"]), museScreen(["[from:someone] an older message", MSG]))).toBe("submitted");
  });

  it("#5068: a collapsed entry is a length, never this paste — not even a same-size one with both counts known", async () => {
    const pasted = "x".repeat(1369);
    const sameSize = { ...countOnly, queueEntryIsOurs: (entry: string) => museShowsPaste(pasted, entry) };
    expect(readMuseInputBox(COLLAPSED_QUEUED)).toMatchObject({ queueKnown: true, queuedEntries: 1, lastQueuedEntry: "[Pasted Content 1369 chars]" });
    expect(readMuseInputBox(BUSY_EMPTY)).toMatchObject({ queueKnown: true });
    expect(await verdict(BUSY_EMPTY, COLLAPSED_QUEUED, sameSize)).toBe("unproven");          // 0 → 1, label of this size
    expect(await verdict(ONE_QUEUED, TWO_SECOND_COLLAPSED, sameSize)).toBe("unproven");      // 1 → 2, label of this size
  });

  it("a queue that was already there, unchanged, vouches for nothing new", async () => {
    expect(await verdict(ONE_QUEUED, ONE_QUEUED)).toBe("unproven");
    expect(await verdict(TWO_QUEUED, TWO_QUEUED)).toBe("unproven");
  });

  it("#5068: a count alone never proves it — no attribution, a clipped queue revealed whole, or another sender's entry", async () => {
    // no box proof before the Enter (no queueEntryIsOurs): a new entry is not shown to be ours
    expect(await verdict(BUSY_EMPTY, museScreen([MSG]), { value: "zz-not-on-any-screen", unique: false })).toBe("unproven");
    // a queue clipped at the top before the paste (unknown), revealed whole after a swallowed paste: two "new" entries
    const lines = TWO_SECOND_COLLAPSED.split("\n"), header = lines.findIndex(row => row.startsWith("◆ Queued input"));
    const clipped = lines.slice(header + 1).join("\n");
    expect(readMuseInputBox(clipped)?.queueKnown).toBe(false);
    expect(await verdict(clipped, TWO_SECOND_COLLAPSED)).toBe("unproven");
    // …and the old code's reading of it: an unknown count taken as zero, so 0 → 2 looked like ours
    expect(readMuseInputBox(clipped)?.queuedEntries ?? 0).toBe(0);
    // …and the sharpest form: one older same-size collapsed entry, clipped, then revealed — exactly "+1", and its label
    // reads as this paste's; only the unknown count before keeps it from proving a paste that was swallowed
    const one = COLLAPSED_QUEUED.split("\n"), oneHeader = one.findIndex(row => row.startsWith("◆ Queued input"));
    const oneClipped = one.slice(oneHeader + 1).join("\n");
    expect(readMuseInputBox(oneClipped)?.queueKnown).toBe(false);
    expect(await verdict(oneClipped, COLLAPSED_QUEUED)).toBe("unproven");
    const mine = museScreen([MSG]).split("\n"), mineHeader = mine.findIndex(row => row.startsWith("◆ Queued input"));
    expect(await verdict(mine.slice(mineHeader + 1).join("\n"), museScreen([MSG]))).toBe("unproven");   // even our own text
    // another sender's entry joining the queue
    expect(await verdict(ONE_QUEUED, museScreen(["[from:someone] an older message", "[from:someone else] not this paste"]))).toBe("unproven");
    // two entries more than before, even if the last is ours: not exactly this one paste
    expect(await verdict(BUSY_EMPTY, museScreen(["[from:someone] an older message", MSG]))).toBe("unproven");
  });

  it("our collapsed paste still in the box: stranded, whatever the queue shows", async () => {
    expect(await verdict(BUSY_EMPTY, COLLAPSED_PASTED)).toBe("stranded");
  });
});

describe("#5068: a busy hand-off never takes a person's draft, and two hand-offs into one queue are each proven", () => {
  const DRAFT = "a short draft\nsecond line";

  it.each([1, 2, 3, 4, 5, 6])("a draft that appears from capture %i on is never pasted onto and never Entered", async first => {
    let pastedOn: number | null = null;
    const r = await deliverToMuse(s => {
      const screen = s.captures < first ? BUSY_EMPTY : museScreen([], DRAFT);
      return screen;
    });
    pastedOn = r.tmux.pasteBuffer.mock.calls.length ? r.s.captures : null;
    // Pasted only while every capture before it showed an empty box: the draft came after the write.
    if (r.tmux.pasteBuffer.mock.calls.length) expect(r.tmux.capturePane.mock.invocationCallOrder.filter((order: number) => order < r.tmux.pasteBuffer.mock.invocationCallOrder[0]!).length).toBeLessThan(first);
    void pastedOn;
    expect(r.s.enters).toBe(0);                        // no Enter ever carries the draft (the box was not this paste)
    expect(r.state).not.toBe("delivered");
  });

  it("a draft already in the box: the hand-off is never chosen (the write path never starts); the idle path's draft guard has it", async () => {
    vi.useFakeTimers();
    const root = mkdtempSync(join(tmpdir(), "agend-5068-d0-")); roots.push(root);
    const { daemon, tmux, s } = makeDaemon(root, new MuseBackend(join(root, "instances", "worker")), () => museScreen([], DRAFT));
    const evidence = vi.spyOn(daemon, "capturePaneEvidence");
    expect(await daemon.hasPositiveDeliveryInput(true)).toBe(false);                 // not a box to hand off into
    expect(await daemon.hasPositiveDeliveryInput(false)).toBe(true);                 // (the idle path decides on its own)
    const outbox = new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-test");
    daemon.setDeliveryOutboxPort(outbox);
    const row = outbox.admit({ operationId: "op", sourceKey: "s:op:w:fleet_inbound", sourceInstance: "source", sourceDaemonBootId: "sb",
      targetInstance: "worker", kind: "fleet_inbound", payload: { type: "fleet_inbound", content: "hello", meta: {} } }).delivery;
    const claimed = outbox.claimNext("manager-test", () => daemon.bootId, new Set())!;
    daemon.pushChannelMessage("hello", { delivery_id: row.deliveryId, delivery_attempt: String(claimed.attemptNo), from_instance: "source", correlation_id: "c",
      user: "instance:source", user_id: "instance:source", message_id: "xmsg-draft-first", chat_id: "chat", thread_id: "", ts: new Date().toISOString() });
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(1_000);
    expect(s.waited).toBeGreaterThan(0);                                           // it waited for idle instead
    expect(evidence).not.toHaveBeenCalled();
    expect(tmux.pasteBuffer).not.toHaveBeenCalled();
    expect(s.enters).toBe(0);
  });

  it("#5068: the box shows this paste on the proof read, then a person's draft by the Enter's final capture: zero Enters", async () => {
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : s.captures <= s.pastedAt + 1 ? museScreen([], s.text) : museScreen([], DRAFT)));
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(r.s.enters).toBe(0);
    expect(r.state).not.toBe("delivered");
  });

  it("#5068: a long /steer muse would collapse is not pasted into the busy box either: it waits for idle", async () => {
    const long = Array.from({ length: 40 }, (_, k) => `line ${k} of a long steer that muse shows collapsed`).join("\n");
    const r = await deliverToMuse(s => (s.waited === 0 ? BUSY_EMPTY : IDLE), "xmsg-QSteerLong", "busy", long, { steer: true });
    expect(r.s.waited).toBeGreaterThan(0);
    expect(r.s.pastedAfterWaits ?? Infinity).toBeGreaterThanOrEqual(1);   // never pasted into the busy pane
    expect(r.mode).not.toBe("native_queue_handoff");
  });

  it("#5068: the write goes stale during the Enter's transient wait, its paste still in the box: zero Enters", async () => {
    const r = await deliverToMuse(s => (!s.pasted ? BUSY_EMPTY : museScreen([], s.text)), "xmsg-QStale", "busy", "hello", {
      before: daemon => {
        const d = daemon as any;
        // the wait before the Enter (after the paste): a respawn lands during it; the box still shows the paste
        vi.spyOn(d, "waitForInputTransientToClear").mockImplementation(async () => {
          if (d.tmux.pasteBuffer.mock.calls.length > 0) d.spawnGeneration++;
          return true;
        });
      },
    });
    expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(r.s.enters).toBe(0);
    expect(r.state).not.toBe("delivered");
  });

  it("#5068: a person's message whose fallback fits but whose prepared receipt wire muse would collapse: no paste while busy, delivered at idle", async () => {
    vi.useFakeTimers();
    const root = mkdtempSync(join(tmpdir(), "agend-5068-hr-")); roots.push(root);
    const { daemon, tmux, s } = makeDaemon(root, new MuseBackend(join(root, "instances", "worker")),
      st => (st.waited === 0 ? BUSY_EMPTY : !st.pasted ? IDLE : st.enters === 0 ? museScreen([], st.text) : IDLE));
    const owner = daemon.captureHumanReceiptOwner();
    expect(owner).not.toBeNull();
    const receiptId = "0123abcd-0123-4abc-8def-0123456789ab";
    // the reply hint / compatibility notice the real preparation adds: here, enough to cross the whole-paste size
    const wire = `[agend-human-id:hmsg-${receiptId}]\n` + Array.from({ length: 40 }, (_, k) => `hint line ${k}`).join("\n") + "\nhello";
    expect(museShowsWhole(wire)).toBe(false);
    const prepare = vi.fn(() => ({ wire, meta: { human_owner_key: "owner", human_daemon_owner: owner!,
      human_wire_sha256: humanBodyHash(prepareDeliveryWire(wire)), human_wire_dialect: "legacy" } }));
    const token = daemon.registerHumanReceiptPreparation(receiptId, prepare);
    daemon.pushChannelMessage("hello", { human_receipt_id: receiptId, verification_id: `hmsg-${receiptId}`, human_prepare_token: token,
      user: "person", user_id: "42", message_id: "m-1", chat_id: "chat", thread_id: "", ts: new Date().toISOString() });
    for (let i = 0; i < 60 && s.enters === 0; i++) await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(museShowsWhole((daemon as any).formatInboundMessage("hello", { user: "person", user_id: "42", chat_id: "chat" }))).toBe(true); // the fallback fits
    expect(s.waited).toBeGreaterThan(0);                                    // waited for idle
    expect(s.pastedAfterWaits ?? -1).toBeGreaterThanOrEqual(1);             // zero pastes while busy
    expect(tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(tmux.pasteBuffer.mock.calls[0][0]).toBe(prepareDeliveryWire(wire)); // the prepared wire, once, at idle
    expect(s.enters).toBeGreaterThanOrEqual(1);
  });

  it("a draft that appears exactly at the last capture before the write: no paste, no Enter", async () => {
    // The capture the write path takes right before pasting is the one after every readiness check: find it by
    // serving the draft only to the capture taken under the paste lock's baseline (capturePaneEvidence).
    vi.useFakeTimers();
    const root = mkdtempSync(join(tmpdir(), "agend-5068-")); roots.push(root);
    let atBaseline = false;
    const { daemon, tmux, s } = makeDaemon(root, new MuseBackend(join(root, "instances", "worker")), () => (atBaseline ? museScreen([], DRAFT) : BUSY_EMPTY));
    const evidence = daemon.capturePaneEvidence.bind(daemon);
    vi.spyOn(daemon, "capturePaneEvidence").mockImplementation(async (...args: unknown[]) => { atBaseline = true; try { return await evidence(...args); } finally { atBaseline = false; } });
    const outbox = new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-test");
    daemon.setDeliveryOutboxPort(outbox);
    const row = outbox.admit({ operationId: "op", sourceKey: "s:op:w:fleet_inbound", sourceInstance: "source", sourceDaemonBootId: "sb",
      targetInstance: "worker", kind: "fleet_inbound", payload: { type: "fleet_inbound", content: "hello", meta: {} } }).delivery;
    const claimed = outbox.claimNext("manager-test", () => daemon.bootId, new Set())!;
    daemon.pushChannelMessage("hello", { delivery_id: row.deliveryId, delivery_attempt: String(claimed.attemptNo), from_instance: "source", correlation_id: "c",
      user: "instance:source", user_id: "instance:source", message_id: "xmsg-draft-late", chat_id: "chat", thread_id: "", ts: new Date().toISOString() });
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(1_000);
    expect(daemon.capturePaneEvidence).toHaveBeenCalled();
    // Every time the baseline saw the draft, nothing was pasted on it.
    expect(tmux.pasteBuffer).not.toHaveBeenCalled();
    expect(s.enters).toBe(0);
  });

  it("two hand-offs into the same queue: both proven, one entry each", async () => {
    vi.useFakeTimers();
    const root = mkdtempSync(join(tmpdir(), "agend-5068-two-")); roots.push(root);
    const queue: string[] = [];
    let box = "";
    const { daemon, tmux } = makeDaemon(root, new MuseBackend(join(root, "instances", "worker")), () => museScreen(queue, box));
    tmux.pasteBuffer.mockImplementation(async (text: string) => { box = text; return true; });
    tmux.sendSpecialKey.mockImplementation(async (key: string) => { if (key === "Enter" && box) { queue.push(box); box = ""; } return true; });
    const outbox = new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-test");
    daemon.setDeliveryOutboxPort(outbox);
    const ids: string[] = [];
    for (const n of [1, 2]) {
      const row = outbox.admit({ operationId: `op${n}`, sourceKey: `s:op${n}:w:fleet_inbound`, sourceInstance: "source", sourceDaemonBootId: "sb",
        targetInstance: "worker", kind: "fleet_inbound", payload: { type: "fleet_inbound", content: `hello ${n}`, meta: {} } }).delivery;
      ids.push(row.deliveryId);
      const claimed = outbox.claimNext("manager-test", () => daemon.bootId, new Set())!;
      daemon.pushChannelMessage(`hello ${n}`.repeat(n), { delivery_id: row.deliveryId, delivery_attempt: String(claimed.attemptNo), from_instance: "source", correlation_id: "c",
        user: "instance:source", user_id: "instance:source", message_id: `xmsg-two-${n}`, chat_id: "chat", thread_id: "", ts: new Date().toISOString() });
      for (let i = 0; i < 60 && outbox.get(row.deliveryId)?.state === "delivering"; i++) await vi.advanceTimersByTimeAsync(1_000);
    }
    await vi.advanceTimersByTimeAsync(5_000);
    const attempts = ids.map(id => (outbox as any).db.prepare("SELECT evidence, submission_mode FROM delivery_attempts WHERE delivery_id=?").get(id));
    expect(ids.map(id => outbox.get(id)?.state)).toEqual(["delivered", "delivered"]);
    expect(attempts.map((a: any) => a.submission_mode)).toEqual(["native_queue_handoff", "native_queue_handoff"]);
    expect(attempts.map((a: any) => a.evidence)).toEqual(["positive submission proof", "positive submission proof"]);
    expect(queue).toHaveLength(2);
    expect(tmux.pasteBuffer).toHaveBeenCalledTimes(2);
  });
});

describe("#5553 single idle submission with a new working frame but no visible message id", () => {
  const agyFrame = (name: string) => readFileSync(join(FIX, "agy-1.6.0-m4782", `captured-${name}.txt`), "utf8");
  for (const [name, idle, busy] of [
    ["agy", agyFrame("ready"), agyFrame("busy-plain")],
    ["muse", IDLE, BUSY_EMPTY],
  ] as const) {
    const submit = (before: string, after: string, turnAt?: number) => deliverToMuse(s => s.enters ? after : before,
      "xmsg-5553", "ready", "hello", { frameBackend: name, turnAt });
    it(name + " accepts the transition without another paste", async () => {
      const r = await submit(idle, busy);
      expect(r.mode).toBe("idle_submit");
      expect(r.state).toBe("delivered");
      expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1);
      expect(r.s.enters).toBe(name === "muse" ? 2 : 1); // Muse always sends its defensive Enter.
    });
    it(name + " never grants a working-edge proof to a retained human control", async () => {
      // The retained control has BOTH markers. Model its verified binding, so
      // takenMarker alone cannot accidentally exclude this case from the fallback.
      const verificationId = "hmsg-5553", marker = humanReceiptMarker(verificationId, "legacy");
      const owns = vi.fn(() => true);
      const r = await deliverToMuse(s => s.enters ? busy : idle, "xmsg-5553", "ready", "hello", {
        frameBackend: name, before: daemon => {
          const d = daemon as any, write = d.writeMessageToPane.bind(d);
          vi.spyOn(d.deliveryOutbox, "ownsHumanControlReceipt").mockImplementation(owns);
          vi.spyOn(d, "writeMessageToPane").mockImplementation((...args: any[]) => {
            args[0] = `[agend-delivery-id:${args[6].deliveryId}]\n${marker}\nhello`;
            args[5].humanReceipt = { verificationId, marker, receiptId: "human", ownerKey: "owner",
              expectedWireHash: humanBodyHash(args[0]), current: () => true };
            args[9] = verificationId;
            return write(...args);
          });
        },
      });
      expect(owns).toHaveBeenCalled();
      expect(r.s.text).toContain(marker);
      expect(r.s.enters).toBeGreaterThan(0);
      expect(r.state).toBe("uncertain");
      expect(r.daemon.turnSubmit).toBeUndefined();
    });
    it(name + " rejects an otherwise working frame covered by a runtime dialog", async () => {
      const active = vi.fn((pane: string) => pane === busy);
      const r = await deliverToMuse(s => s.enters ? busy : idle, "xmsg-5553", "ready", "hello", {
        frameBackend: name, before: daemon => {
          vi.spyOn((daemon as any).backend, "getRuntimeDialogs").mockReturnValue([
            { pattern: /dialog/, isActive: active, description: "dialog" },
          ]);
        },
      });
      expect(active).toHaveBeenCalledWith(busy);
      expect(r.state).toBe("uncertain");
    });
    it.each([10_000, 10_001])(name + " fences the first working edge at %i ms from Enter", async delay => {
      const r = await submit(idle, idle, delay);
      await vi.advanceTimersByTimeAsync(10_000);
      const alerts = r.outbox.needsAttention("2000-01-01T00:00:00Z").map(d => d.deliveryId);
      expect(alerts.includes(r.id)).toBe(delay > 10_000);
      expect(r.outbox.get(r.id)?.state).toBe("uncertain");
    });
    it.each(["another inbound", "interruption"])(name + " keeps the warning after %s inside the window", async cause => {
      const r = await deliverToMuse(() => idle, "xmsg-5553", "ready", "hello", {
        frameBackend: name, turnAt: 9_000,
        before: daemon => {
          const d = daemon as any;
          setTimeout(async () => {
            if (cause === "another inbound") {
              await d.sendDeliveryPaste("another inbound");
              await d.sendDeliveryEnter("initial-submit");
            } else {
              d.noteTurnEdge("working");
              d.noteTurnEdge("stuck");
            }
          }, 6_000);
        },
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(r.outbox.needsAttention("2000-01-01T00:00:00Z").map(d => d.deliveryId)).toContain(r.id);
    });
    it(name + " rejects a pre-existing spinner, an idle redraw, unreadable baseline and unrelated draft", async () => {
      const draft = name === "agy" ? busy.replace(/^>$/m, "> other") : BUSY_PASTED;
      expect(draft).not.toEqual(busy);
      for (const [before, after] of [[busy, busy], [idle, idle], [idle, draft]]) {
        expect((await submit(before, after)).state).toBe("uncertain");
      }
      if (name === "agy") {
        // M-4946: agy's write-lock composer guard refuses to write onto an unreadable pane at all (no paste, retry_wait).
        const refused = await submit("?", busy);
        expect(refused.state).toBe("retry_wait");
        expect(refused.tmux.pasteBuffer).not.toHaveBeenCalled();
        expect(refused.s.enters).toBe(0);
        // If the pane turns unreadable only after clearRestoredInputDraft (at pasteBaseline), #5553 still rejects it.
        const lateUnreadable = await deliverToMuse(
          s => (s.enters ? busy : s.captures === 1 ? idle : "?"),
          "xmsg-5553", "ready", "hello", { frameBackend: name },
        );
        expect(lateUnreadable.state).toBe("uncertain");
      } else {
        expect((await submit("?", busy)).state).toBe("uncertain");
      }
    });
  }
});
