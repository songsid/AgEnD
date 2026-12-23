/**
 * M-5107 (#5739): settleWhile waits by time, not by a turn count, and a condition still pending at its deadline throws
 * (Prism r1: resolving silently let a page that never drew pass on what was already on screen).
 */
import { describe, expect, it } from "vitest";
import { settleWhile } from "./helpers/mini-dom.js";

describe("M-5107: settleWhile", () => {
  it("returns as soon as the condition clears, well before the deadline", async () => {
    let n = 0;
    const t0 = performance.now();
    await settleWhile(() => ++n < 3, 1, 2000);
    expect(n).toBe(3);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
  it("returns at once, without settling, when nothing is pending", async () => {
    let calls = 0;
    await settleWhile(() => { calls++; return false; });
    expect(calls).toBe(1);
  });
  it("throws when the condition is still pending at the deadline, after about that long", async () => {
    const t0 = performance.now();
    await expect(settleWhile(() => true, 1, 60)).rejects.toThrow(/settleWhile: still pending after 60 ms/);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(55);
  });
});
