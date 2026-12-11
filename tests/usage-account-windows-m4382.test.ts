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
