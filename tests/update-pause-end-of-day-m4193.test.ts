/**
 * M-4193 (Fable, #4880 review): a "Don't update during" window's `to` is exclusive, and HH:MM can't say 24:00, so an
 * all-day 00:00–23:59 window used to leave 23:59 open. `23:59` as an end now means the end of the day. Every other end
 * keeps its meaning (exclusive), and windows that pass midnight still wrap.
 */
import { describe, expect, it } from "vitest";
import { inUpdatePause } from "../src/update-settings.js";

// 2026-12-05 is a Saturday (day 6); 2026-12-06 a Sunday (day 0). Local time, as the updater reads it.
const at = (day: 5 | 6, hh: number, mm: number, ss = 0) => new Date(2026, 11, day, hh, mm, ss);
const SAT = [6];

describe("inUpdatePause at the end of the day (M-4193)", () => {
  it("an all-day 00:00–23:59 window holds every minute, 23:59 included", () => {
    const pause = [{ days: SAT, from: "00:00", to: "23:59" }];
    for (const [h, m, s] of [[0, 0, 0], [12, 0, 0], [23, 58, 59], [23, 59, 0], [23, 59, 59]] as const) expect(inUpdatePause(pause, at(5, h, m, s))).toBe(true);
    expect(inUpdatePause(pause, at(6, 0, 0))).toBe(false);          // Sunday is not in the window
  });

  it("any window ending 23:59 runs to midnight", () => {
    const pause = [{ days: SAT, from: "18:00", to: "23:59" }];
    expect(inUpdatePause(pause, at(5, 17, 59))).toBe(false);
    expect(inUpdatePause(pause, at(5, 23, 59))).toBe(true);
  });

  it("other ends stay exclusive: 09:00–18:00 lets 18:00 through, and 00:00–23:58 lets 23:58 through", () => {
    expect(inUpdatePause([{ days: SAT, from: "09:00", to: "18:00" }], at(5, 17, 59))).toBe(true);
    expect(inUpdatePause([{ days: SAT, from: "09:00", to: "18:00" }], at(5, 18, 0))).toBe(false);
    expect(inUpdatePause([{ days: SAT, from: "00:00", to: "23:58" }], at(5, 23, 57))).toBe(true);
    expect(inUpdatePause([{ days: SAT, from: "00:00", to: "23:58" }], at(5, 23, 58))).toBe(false);
  });

  it("windows that pass midnight keep their meaning", () => {
    const pause = [{ days: SAT, from: "22:00", to: "06:00" }];
    expect(inUpdatePause(pause, at(5, 21, 59))).toBe(false);
    expect(inUpdatePause(pause, at(5, 22, 0))).toBe(true);
    expect(inUpdatePause(pause, at(5, 23, 59))).toBe(true);
    expect(inUpdatePause(pause, at(5, 5, 59))).toBe(true);           // the early part, on a listed day (as before)
    expect(inUpdatePause(pause, at(5, 6, 0))).toBe(false);
  });

  it("from === to is still empty, 23:59–23:59 included", () => {
    expect(inUpdatePause([{ days: SAT, from: "09:00", to: "09:00" }], at(5, 9, 0))).toBe(false);
    expect(inUpdatePause([{ days: SAT, from: "23:59", to: "23:59" }], at(5, 23, 59))).toBe(false);
  });
});
