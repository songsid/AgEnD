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
    expect(answers).toEqual([{ type: "sub_topic_quiet", id: "p1", empty: false, settledAt: before.settledAt }]);
    const heldAt = Date.now();
    wake();
    await vi.waitFor(() => expect(pushed).toEqual(["sent before Close"]));
    const after = d.deliveryQueueState();
    expect(after.empty).toBe(true);
    expect(after.settledAt).toBeGreaterThanOrEqual(heldAt);
  });
});
