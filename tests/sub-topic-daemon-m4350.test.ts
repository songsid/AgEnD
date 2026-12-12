/**
 * M-4350 PR 2 (Prism #5126 r4): the daemon counts a Fleet input from the moment its IPC message arrives — before the
 * wake it waits on, until the paste queue holds it — and says when the last input finished. A sub-topic's conclusion
 * prompt goes in only on an idle observed after that moment, so an earlier input's reply can never be the conclusion.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => logger } as any;

function daemon() {
  const root = mkdtempSync(join(tmpdir(), "agend-m4350-d-")); roots.push(root);
  const instanceDir = join(root, "instances", "worker");
  mkdirSync(instanceDir, { recursive: true });
  writeFileSync(join(instanceDir, "window-id"), "@worker");
  const control = { getObservationResetAt: () => 0, getLastOutputAt: () => undefined, isIdle: () => true, hasOutputSince: () => false, waitUntilIdle: async () => true };
  return new Daemon("worker", {
    working_directory: root, log_level: "error", backend: "claude-code",
    restart_policy: { max_retries: 10, backoff: "exponential", reset_after: 300 },
    context_guardian: { max_age_hours: 4, grace_period_ms: 600_000 },
  } as any, instanceDir, false, new ClaudeCodeBackend(instanceDir) as any, control as any, logger) as any;
}

describe("M-4350: the daemon's input count for the conclusion fence", () => {
  it("an input waiting on its wake is on its way (not empty); once it is handed to the pane queue and that drains, the settle time moves", async () => {
    const d = daemon();
    let wake!: () => void;
    vi.spyOn(d, "wake").mockImplementation(() => new Promise<void>(res => { wake = res; }));
    const pushed: string[] = [];
    vi.spyOn(d, "pushChannelMessage").mockImplementation((content: unknown) => { pushed.push(String(content)); });
    const before = d.deliveryQueueState();
    expect(before.empty).toBe(true);
    d.handleFleetMessage({ type: "fleet_inbound", content: "sent before Close", meta: {} }, () => {});
    // Received, held on the wake: counted, though nothing is in the paste queue yet — and a probe behind it says so.
    expect(d.deliveryQueueState().empty).toBe(false);
    const answers: any[] = [];
    d.handleFleetMessage({ type: "sub_topic_quiet_probe", id: "p1" }, (m: unknown) => { answers.push(m); });
    expect(answers).toEqual([{ type: "sub_topic_quiet", id: "p1", empty: false, settledAt: before.settledAt, inputsThrough: 0 }]);
    const heldAt = Date.now();
    wake();
    await vi.waitFor(() => expect(pushed).toEqual(["sent before Close"]));
    const after = d.deliveryQueueState();
    expect(after.empty).toBe(true);
    expect(after.settledAt).toBeGreaterThanOrEqual(heldAt);
  });

  it("M-4418: the Fleet's input numbers — the answer says through which every one arrived, across streams; a gap holds it back", () => {
    const d = daemon();
    vi.spyOn(d, "wake").mockImplementation(() => new Promise<void>(() => {}));
    const probe = (id: string) => { const a: any[] = []; d.handleFleetMessage({ type: "sub_topic_quiet_probe", id }, (m: unknown) => { a.push(m); }); return a[0].inputsThrough; };
    expect(probe("q0")).toBe(0);
    d.handleFleetMessage({ type: "fleet_inbound", content: "one", meta: {}, inputSeq: 1 }, () => {});
    d.handleFleetMessage({ type: "fleet_inbound", content: "three", meta: {}, inputSeq: 3 }, () => {});   // two still on an old stream
    expect(probe("q1")).toBe(1);
    d.handleFleetMessage({ type: "fleet_inbound", content: "two", meta: {}, inputSeq: 2 }, () => {});     // it arrives late
    expect(probe("q2")).toBe(3);
    d.handleFleetMessage({ type: "fleet_inbound", content: "unnumbered", meta: {} }, () => {});          // not the Fleet's numbers
    d.handleFleetMessage({ type: "fleet_inbound", content: "again", meta: {}, inputSeq: 2 }, () => {});
    expect(probe("q3")).toBe(3);
    // Every turn-producing route counts (Prism on #5166): a silent schedule's raw paste, numbered 4, arrives.
    vi.spyOn(d, "handleRawPasteIpcMessage").mockImplementation(() => {});
    d.handleFleetMessage({ type: "raw_paste", content: "scheduled", inputSeq: 4 }, () => {});
    expect(probe("q4")).toBe(4);
  });

  it("M-4418 (Prism on #5166): a numbered raw paste, a schedule's trigger and a steer waiting on their wake or lock are on their way — not quiet, until they settle", async () => {
    const d = daemon();
    let wakeDone: (() => void) | null = null;
    vi.spyOn(d, "wake").mockImplementation(() => new Promise<void>(res => { wakeDone = res; }));
    const releaseWake = async () => { await vi.waitFor(() => expect(wakeDone).not.toBeNull()); const w = wakeDone!; wakeDone = null; w(); };
    vi.spyOn(d, "pushChannelMessage").mockImplementation(() => {});
    d.tmux = d.tmux ?? ({} as any);
    const state = () => { const a: any[] = []; d.handleFleetMessage({ type: "sub_topic_quiet_probe", id: `q${Math.random()}` }, (m: unknown) => { a.push(m); }); return a[0]; };
    expect(state().empty).toBe(true);
    // A raw paste: received (numbered), then waiting in the paste lock it joined (its wake and write stand in here as one
    // wait the test releases: the pane itself is not part of this test).
    let pasted!: () => void;
    vi.spyOn(d, "queueRawPaste").mockImplementation(() => { d.pasteLock = d.pasteLock.then(() => new Promise<void>(res => { pasted = res; })); });
    d.handleFleetMessage({ type: "raw_paste", content: "scheduled", inputSeq: 1 }, () => {});
    let s1 = state();
    expect([s1.empty, s1.inputsThrough]).toEqual([false, 1]);
    const before = s1.settledAt;
    await vi.waitFor(() => expect(typeof pasted).toBe("function"));
    expect(state().empty).toBe(false);
    pasted();
    await vi.waitFor(() => expect(state().empty).toBe(true));
    expect(state().settledAt).toBeGreaterThanOrEqual(before);
    // A schedule's trigger waiting on its wake.
    d.handleFleetMessage({ type: "fleet_schedule_trigger", payload: { message: "daily" }, meta: {}, inputSeq: 2 }, () => {});
    s1 = state();
    expect([s1.empty, s1.inputsThrough]).toEqual([false, 2]);
    await releaseWake();
    await vi.waitFor(() => expect(state().empty).toBe(true));
    // A steer (and a btw: the same lock) queued behind the steer lock; its own write stands in as a wait the test releases.
    let steered!: () => void;
    vi.spyOn(d, "steerMessage").mockImplementation(() => { d.steerLock = d.steerLock.then(() => new Promise<void>(res => { steered = res; })); });
    d.handleFleetMessage({ type: "steer", content: "go left", meta: {}, inputSeq: 3 }, () => {});
    s1 = state();
    expect([s1.empty, s1.inputsThrough]).toEqual([false, 3]);
    await vi.waitFor(() => expect(typeof steered).toBe("function"));
    expect(state().empty).toBe(false);
    steered();
    await vi.waitFor(() => expect(state().empty).toBe(true));
  });
});
