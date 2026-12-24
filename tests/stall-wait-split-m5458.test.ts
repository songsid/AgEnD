/**
 * M-5458: the stall WARN says what a pause waited for, and doesn't count work twice.
 *  - where the kernel tells it, the longest gap carries how long the thread stood in line for a free CPU, and "at least"
 *    how long it was blocked: the late part that neither the CPU nor that waiting explains;
 *  - where it doesn't (another system, a kernel that doesn't count), the line reads as before;
 *  - work measured inside other measured work says so, unless only some of its burst was.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cpuWaitClock, startEventLoopWatch, STALL_PROBE_MS, type CpuWaitClock } from "../src/event-loop-watch.js";
import { measureSyncWork, noteSyncWork, resetSyncWorkAttributionForTests, slowSyncWorkSince } from "../src/sync-work-attribution.js";

let now = 0, cpuMs = 0, waitMs: number | null = 0;
beforeEach(() => {
  now = 0; cpuMs = 0; waitMs = 0; resetSyncWorkAttributionForTests();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); resetSyncWorkAttributionForTests(); });

const close = vi.fn();
function watch(cpuWait: CpuWaitClock | undefined = { read: () => waitMs, close }, cpuSource: "main-thread" | "process" = "main-thread") {
  const warn = vi.fn();
  const w = startEventLoopWatch({ logger: { warn }, intervalMs: 3_600_000, cpuWait, cpuSource, cpuUsage: () => ({ user: cpuMs * 1_000, system: 0 }),
    histogram: { max: 2_000e6, mean: 20e6, percentile: () => 100e6, enable: () => true, disable: () => true, reset() {} },
    gcObserver: () => ({ observe() {}, disconnect() {}, takeRecords: () => [] }), loadAverage: () => [5, 4, 3], cores: 6 });
  return { w, warn, last: () => ({ gap: warn.mock.calls.at(-1)![0].longestProbeGap, text: warn.mock.calls.at(-1)![1] as string }) };
}
/** One gap between two probe ticks, `late` ms longer than usual, with this much CPU and this much waiting for one in it. */
function gap(late: number, cpu: number, wait: number) { now += STALL_PROBE_MS + late; cpuMs += cpu; if (waitMs !== null) waitMs += wait; vi.advanceTimersByTime(STALL_PROBE_MS); }

describe("what the longest gap waited for", () => {
  it.each([
    ["for a CPU", 2_000, 300, 1_500, 200], ["for the disk", 2_000, 100, 20, 1_880], ["for nothing: it worked", 2_000, 2_050, 0, 0],
  ])("%s", (_name, late, cpu, wait, blocked) => {
    const { w, last } = watch(); gap(late, cpu, wait); w.check(); w.stop();
    expect(last().gap).toMatchObject({ lateMs: late, cpuMs: cpu, cpuWaitMs: wait, blockedMs: blocked });
    expect(last().text).toContain(`the main thread got ${cpu}ms of CPU, waited ${wait}ms for a free CPU and was blocked (disk or another system call) for at least ${blocked}ms: `);
  });
  it("each gap has its own waiting, not all since the start", () => {
    const { w, last } = watch(); gap(1_000, 10, 900); gap(1_500, 10, 40); w.check(); w.stop(); expect(last().gap).toMatchObject({ lateMs: 1_500, cpuWaitMs: 40, blockedMs: 1_450 });
  });
  it("the kernel doesn't tell, or stops telling: the line reads as before", () => {
    const { w, last } = watch(); waitMs = null; gap(2_000, 100, 0); w.check(); w.stop();
    expect(last().gap).not.toHaveProperty("cpuWaitMs"); expect(last().gap).not.toHaveProperty("blockedMs"); expect(last().text).toContain("the main thread got 100ms of CPU: the thread was not running");
  });
  it("only the whole process's CPU is known: no split, though the main thread waited while a worker was busy (Prism, #5896)", () => {
    const read = vi.fn(() => waitMs), { w, last } = watch({ read, close }, "process"); gap(1_000, 1_000, 1_000); w.check(); w.stop();
    expect(last().gap).toMatchObject({ lateMs: 1_000, cpuMs: 1_000, cpuOf: "process", verdict: "unclear" }); expect(last().gap).not.toHaveProperty("cpuWaitMs"); expect(last().gap).not.toHaveProperty("blockedMs");
    expect(last().text).toContain("in which the whole process (all threads) got 1000ms of CPU: not enough to tell"); expect(last().text).not.toMatch(/waited|for at least/); expect(read).not.toHaveBeenCalled();
  });
  it("stopping closes the kernel's file", () => { close.mockClear(); watch().w.stop(); expect(close).toHaveBeenCalledOnce(); });
});

describe("the kernel's count", () => {
  it("is the second number, read anew each time; none for a missing file, all zeros, or other text; none after closing", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m5458-")), file = join(dir, "schedstat");
    try {
      writeFileSync(file, "406902345678 48301234567 91234\n"); const clock = cpuWaitClock(file); expect(clock.read()).toBeCloseTo(48_301.234567, 3);
      writeFileSync(file, "406902345679 48302234567 91235\n"); expect(clock.read()).toBeCloseTo(48_302.234567, 3);
      for (const odd of ["0 0 0\n", "", "x y z\n", "12\n"]) { writeFileSync(file, odd); expect(clock.read(), JSON.stringify(odd)).toBeNull(); }
      writeFileSync(file, "5 0 1\n"); expect(clock.read()).toBe(0); clock.close(); expect(clock.read()).toBeNull(); expect(() => clock.close()).not.toThrow(); expect(cpuWaitClock(join(dir, "none")).read()).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("work inside other work", () => {
  const found = () => slowSyncWorkSince(-1, now + 1).map((e) => [e.caller, e.durationMs, e.within]);
  it("says what it is part of, in the entry and in the line; the outer one keeps its whole time", () => {
    const { w, last } = watch(); measureSyncWork("web.sseStatus", () => measureSyncWork("fleet.uiStatus", () => { now += 215; })); expect(found()).toEqual([["fleet.uiStatus", 215, "web.sseStatus"], ["web.sseStatus", 215, undefined]]);
    gap(2_000, 0, 0); w.check(); w.stop(); expect(last().text).toContain("slow sync work: fleet.uiStatus=215ms (part of web.sseStatus), web.sseStatus=215ms;");
  });
  it("the nearest one around it, also for work noted by hand; nothing once that has ended, or thrown", () => {
    measureSyncWork("a", () => measureSyncWork("b", () => { const at = now; now += 60; noteSyncWork("c", at); })); expect(found()).toEqual([["c", 60, "b"], ["b", 60, "a"], ["a", 60, undefined]]);
    expect(() => measureSyncWork("throws", () => { throw new Error("x"); })).toThrow("x"); now += 100; measureSyncWork("alone", () => { now += 60; }); expect(found().at(-1)).toEqual(["alone", 60, undefined]);
  });
  it("a burst says so only when all of it was in the same one", () => {
    const small = () => measureSyncWork("read", () => { now += 30; });
    measureSyncWork("a", () => { small(); small(); }); expect(found()[0]).toEqual(["read", 60, "a"]); small(); expect(found()[0]).toEqual(["read", 90, undefined]);
  });
  it("what an async function does after its first wait isn't inside it", async () => {
    let go!: () => void; const wait = new Promise<void>((r) => { go = r; });
    const all = measureSyncWork("starts", async () => { await wait; measureSyncWork("later", () => { now += 70; }); }); go(); await all; expect(found()).toEqual([["later", 70, undefined]]);
  });
});
