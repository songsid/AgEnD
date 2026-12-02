import { expect, it } from "vitest";
import { reproduce } from "../scripts/manual/fsync-m3924/reproduce.mjs";

it("an injected blocking fsync stalls only the IO worker, not the main-thread heartbeat", async () => {
  const result = await reproduce(300);
  expect(result.before.maximumGapMs).toBeGreaterThanOrEqual(550);
  expect(result.before.stalls).toBeGreaterThanOrEqual(1);
  expect(result.after.ticks).toBeGreaterThan(20);
  expect(result.after.maximumGapMs).toBeLessThan(150);
  expect(result.after.stalls).toBe(0);
}, 10_000);
