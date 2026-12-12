import { describe, expect, it } from "vitest";
// @ts-expect-error — a browser module with no TypeScript declarations.
import { accountUsageQuery, accountWindows } from "../src/ui/shared/usage-window.js";

const HOUR = 3_600_000;
const now = Date.UTC(2026, 11, 11, 14);
const next = new Date(now + 37 * 60_000).toISOString();
const metric = { type: "percent", windowMs: 5 * HOUR, resetsAt: next };
const provider = { backend: "codex", profile: "work", metrics: [metric] };

describe("current account windows", () => {
  it("uses the actual reset, preserves the edge, and binds the link to the same backend and profile", () => {
    const [short, long] = accountWindows({ ...provider, metrics: [metric, { ...metric, windowMs: 168 * HOUR }] }, now);
    expect(short?.hours).toEqual({ fromMs: Date.parse(next) - 5 * HOUR, toMs: now, backend: "codex", profile: "work" });
    expect(long?.hours?.fromMs).toBe(Date.parse(next) - 168 * HOUR);
    const query = new URLSearchParams(accountUsageQuery(short!.hours!));
    expect(Object.fromEntries(query)).toEqual({ range: "hours", group: "instance", fromMs: String(short!.hours!.fromMs),
      toMs: String(now), backend: "codex", profile: "work" });
  });

  it("does not infer a shared account from a model, pool, expired reset or unknown profile", () => {
    expect(accountWindows({ ...provider, metrics: [{ ...metric, scope: "model" }, { ...metric, pool: { label: "team" } }] }, now)).toEqual([]);
    for (const invalid of [{ ...metric, resetKind: "expiry" }, { ...metric, windowMs: HOUR }]) {
      expect(accountWindows({ ...provider, metrics: [invalid] }, now)).toEqual([]);
    }
    expect(accountWindows(provider, Date.parse(next))[0]?.hours).toBeNull();
    expect(accountWindows({ ...provider, profile: "unrecorded" }, now)).toEqual([]);
  });
});

describe("M-4423 provider windows", () => {
  it("keeps simultaneous pools distinct and uses a rolling session only without a reset", () => {
    const gemini = { ...metric, pool: { label: "Gemini" } };
    const [session, week, third] = accountWindows({ ...provider, backend: "antigravity", metrics: [
      gemini, { ...gemini, windowMs: 168 * HOUR },
      { ...metric, resetsAt: null, pool: { label: "Claude & others" } },
    ] }, now);
    expect(session.hours.pool).toBe("Gemini");
    expect(week.hours.fromMs).toBe(Date.parse(next) - 168 * HOUR);
    expect(third.label).toBe("pastShort");
    expect(third.hours.fromMs).toBe(now - 5 * HOUR);
    expect(new URLSearchParams(accountUsageQuery(third.hours)).get("pool")).toBe("Claude & others");
  });

  it.each(["codex", "antigravity"])("starts the new %s week at a voucher or official reset", backend => {
    const start = now - 123456;
    const weekly = { ...metric, windowMs: 168 * HOUR, resetsAt: new Date(start + 168 * HOUR).toISOString(),
      ...(backend === "antigravity" ? { pool: { label: "Gemini" } } : {}) };
    expect(accountWindows({ ...provider, backend, metrics: [weekly] }, now)[0].hours.fromMs).toBe(start);
  });

  it("uses reported weekly limits, never infers a reset from a utilization drop", () => {
    for (const backend of ["grok", "muse", "claude-code"]) {
      const weekly = { ...metric, windowMs: 168 * HOUR, used: 0 };
      const windows = accountWindows({ ...provider, backend, metrics: [weekly] }, now);
      expect(windows).toHaveLength(1);
      expect(windows[0].hours.fromMs).toBe(Date.parse(next) - 168 * HOUR);
      expect(windows[0].label).toBe("long");
    }
  });

  it("labels Muse without a frame honestly and keeps expired or ambiguous readings unavailable", () => {
    const muse = { ...provider, backend: "muse" };
    const [short, long] = accountWindows({ ...muse, metrics: [] }, now);
    expect([short.label, short.hours.fromMs, long.label, long.hours.fromMs]).toEqual(["pastShort", now - 5 * HOUR, "pastLong", now - 168 * HOUR]);
    for (const metrics of [[metric, metric], [{ ...metric, resetPassed: true }], [{ ...metric, resetsAt: "invalid" }]]) {
      expect(accountWindows({ ...muse, metrics }, now)[0].hours).toBeNull();
    }
  });
});
