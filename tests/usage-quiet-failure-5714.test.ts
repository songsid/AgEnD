import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ProviderUsage, setUsageProvidersForTests } from "../src/usage/providers.js";
import {
  QUIET_FAILURE_MS, formatUsageSummary, getUsageSnapshot, refreshUsageAccount, setUsageFetcherForTests, setUsageLastGoodFileForTests,
  setUsageMonoClockForTests,
} from "../src/usage/usage-api.js";
import { usageStaleText } from "../src/usage/i18n.js";
import { renderUsageMarkdown } from "../src/usage/format-rich.js";

// #5714: a failed usage read changes nothing on screen until the account has failed for 15 minutes in a row.
let mono = 0;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "usage-quiet-5714-"));
  vi.stubEnv("AGEND_HOME", dir);
  vi.stubEnv("GEMINI_HOME", dir);
  setUsageFetcherForTests(null);
  mono = 1_000;
  setUsageMonoClockForTests(() => mono);
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  setUsageProvidersForTests(null);
  setUsageFetcherForTests(null);
  setUsageMonoClockForTests(null);
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const MIN = 60_000;
type Read = Omit<ProviderUsage, "id" | "name">;
const good = (used: number): Read => ({ status: "ok", plan: "Pro", metrics: [{ label: "Weekly", used, type: "percent", resetsAt: null }] });
const jitter: Read = { status: "error", error: "Could not reach Codex.", metrics: [] };
const expired: Read = { status: "error", error: "Invalid API key (401)", metrics: [] };

/** One account whose next read is `next`; `read()` passes the 5-minute snapshot and the monotonic clock by `after` ms. */
function account(id = "codex") {
  let next: Read = good(12);
  // A read takes a moment, so a good one is observed after its press.
  const fetch = vi.fn(async () => { vi.setSystemTime(Date.now() + 1); return next; });
  setUsageProvidersForTests([{ id, name: "Codex", fetch }]);
  return {
    fetch,
    set: (r: Read) => { next = r; },
    read: async (after: number) => {
      mono += after;
      vi.setSystemTime(Date.now() + Math.max(after, 301_000));
      return (await getUsageSnapshot()).providers[0]!;
    },
  };
}

describe("#5714: a failed read keeps the screen as it was for 15 minutes", () => {
  it("shows the last reading unchanged, with no error or stale mark, while failures are under 15 minutes", async () => {
    const a = account();
    await getUsageSnapshot();
    a.set(jitter);
    for (const after of [5 * MIN, 5 * MIN, 4 * MIN]) {
      const row = await a.read(after);
      // Still a stale row to every check (grants, notices, receipts); only the displays leave it unmarked (the panel:
      // tests/usage-dialog-quiet-5714.test.ts).
      expect(row).toMatchObject({ status: "ok", plan: "Pro", stale: true, quietFailure: true, metrics: [{ used: 12 }] });
      expect(row.error).toBeUndefined();
      expect(usageStaleText(row)).toBeNull();
      expect(renderUsageMarkdown({ fetchedAt: new Date().toISOString(), providers: [row] } as never)).not.toMatch(/cached|🟡/);
    }
    expect(a.fetch).toHaveBeenCalledTimes(4);
  });

  it("an expired-login failure is quiet too", async () => {
    const a = account();
    await getUsageSnapshot();
    a.set(expired);
    const row = await a.read(5 * MIN);
    expect([row.status, row.stale, row.quietFailure, row.metrics[0]?.used]).toEqual(["ok", true, true, 12]);
    expect(usageStaleText(row)).toBeNull();
  });

  it("marks the row as before once the account has failed for 15 minutes in a row", async () => {
    const a = account();
    await getUsageSnapshot();
    a.set(jitter);
    expect((await a.read(5 * MIN)).quietFailure).toBe(true);                 // the run starts here
    expect((await a.read(QUIET_FAILURE_MS - 1)).quietFailure).toBe(true);
    const row = await a.read(1);
    expect(row).toMatchObject({ status: "ok", stale: true, staleCause: "transient", metrics: [{ used: 12 }] });
    expect(row.quietFailure).toBeUndefined();
    expect(usageStaleText(row)).toMatch(/cached at/);
    a.set(expired);
    expect(await a.read(MIN)).toMatchObject({ stale: true, staleCause: "expired", hint: "Invalid API key (401)" });
  });

  it("a quiet row served again from the same snapshot is marked once its window has passed (no new read)", async () => {
    const a = account();
    await getUsageSnapshot();
    a.set(jitter);
    expect((await a.read(5 * MIN)).quietFailure).toBe(true);
    mono += QUIET_FAILURE_MS;                                   // no new read: the snapshot is still fresh
    const served = (await getUsageSnapshot()).providers[0]!;
    expect(a.fetch).toHaveBeenCalledTimes(2);
    expect(served).toMatchObject({ stale: true, staleCause: "transient", metrics: [{ used: 12 }] });
    expect(served.quietFailure).toBeUndefined();
    expect(usageStaleText(served)).toMatch(/cached at/);
  });

  it("the plain summary shows a quiet row's numbers without the failure's hint; marked, it says why", async () => {
    const a = account();
    await getUsageSnapshot();
    a.set(jitter);
    const quiet = await a.read(5 * MIN);
    const summary = formatUsageSummary({ fetchedAt: new Date().toISOString(), providers: [quiet] });
    expect(summary).toMatch(/12/);
    expect(summary).not.toMatch(/cached|rate limited|will retry|live query/);
    const marked = await a.read(QUIET_FAILURE_MS);
    expect(formatUsageSummary({ fetchedAt: new Date().toISOString(), providers: [marked] })).toMatch(/cached at/);
  });

  it("a good read restarts the clock", async () => {
    const a = account();
    await getUsageSnapshot();
    a.set(jitter);
    await a.read(5 * MIN);
    expect((await a.read(14 * MIN)).quietFailure).toBe(true);
    a.set(good(30));
    expect(await a.read(MIN)).toMatchObject({ status: "ok", metrics: [{ used: 30 }] });
    a.set(jitter);
    expect(await a.read(MIN)).toMatchObject({ quietFailure: true, metrics: [{ used: 30 }] });
    expect(await a.read(14 * MIN)).toMatchObject({ quietFailure: true, metrics: [{ used: 30 }] });
  });

  it("with no last reading, the failure shows at once as today", async () => {
    const a = account();
    a.set(jitter);
    const row = (await getUsageSnapshot()).providers[0]!;
    expect([row.status, row.error, row.metrics.length]).toEqual(["error", "Could not reach Codex.", 0]);
    expect(row.quietFailure).toBeUndefined();
  });

  it("a reading already 15 minutes old when the failures begin is marked as before", async () => {
    const a = account();
    await getUsageSnapshot();
    a.set(jitter);
    expect(await a.read(QUIET_FAILURE_MS)).toMatchObject({ stale: true, staleCause: "transient" });
  });

  it.each([["claude", "usage.error.token_rejected"], ["codex", "usage.error.codex_profile_token_rejected"]])(
    "a refused live token (%s: the login is gone) is never quiet", async (id, key) => {
      const a = account(id);
      await getUsageSnapshot();
      a.set({ status: "error", error: "The vendor refused this login.", errorI18n: { key } as never, metrics: [] });
      const row = await a.read(MIN);
      expect(row).toMatchObject({ stale: true, staleCause: "expired", hintI18n: { key } });
      expect(row.quietFailure).toBeUndefined();
    });

  it("a failed manual refresh keeps the numbers and says it failed; a good one does not", async () => {
    const a = account();
    await getUsageSnapshot();
    a.set(jitter);
    vi.setSystemTime(Date.now() + 60_000);
    const failed = await refreshUsageAccount("codex", () => ["codex"], () => true);
    expect(failed).toMatchObject({ failed: true, row: { quietFailure: true, metrics: [{ used: 12 }] } });
    expect(failed?.updated).toBeUndefined();
    a.set(good(20));
    vi.setSystemTime(Date.now() + 10 * MIN);
    const ok = await refreshUsageAccount("codex", () => ["codex"], () => true);
    expect(ok).toMatchObject({ updated: true, row: { metrics: [{ used: 20 }] } });
    expect(ok?.failed).toBeUndefined();
  });
});

describe("#5714: an Antigravity reading survives agy refreshing its own token", () => {
  const id = "antigravity";
  const token = (refresh: string, access: string) => JSON.stringify({ token: { access_token: access, refresh_token: refresh, expiry_date: 1 } });

  function agy(refresh = "refresh-fixture-0123456789") {
    const store = join(dir, "antigravity-cli");
    mkdirSync(store, { recursive: true });
    const file = join(store, "antigravity-oauth-token");
    writeFileSync(file, token(refresh, "access-1"));
    let next: Read = good(40);
    setUsageProvidersForTests([{ id, name: "Antigravity", fetch: vi.fn(async () => next) }]);
    return { file, set: (r: Read) => { next = r; } };
  }
  const failedRead: Read = { status: "error", error: "Could not reach service", metrics: [] };
  const later = async (after: number) => {
    mono += after;
    vi.setSystemTime(Date.now() + 301_000);
    return (await getUsageSnapshot()).providers[0]!;
  };

  it("keeps the reading after a refresh that keeps the login, quiet and then marked", async () => {
    const a = agy();
    await getUsageSnapshot();
    writeFileSync(a.file, token("refresh-fixture-0123456789", "access-2-longer"));
    a.set(failedRead);
    expect(await later(MIN)).toMatchObject({ quietFailure: true, metrics: [{ used: 40 }] });
    expect(await later(QUIET_FAILURE_MS)).toMatchObject({ stale: true, metrics: [{ used: 40 }] });
  });

  it("drops it when the file now holds a different login", async () => {
    const a = agy();
    await getUsageSnapshot();
    writeFileSync(a.file, token("another-login-refresh-token", "access-2"));
    a.set(failedRead);
    const row = await later(MIN);
    expect([row.status, row.metrics.length, row.quietFailure]).toEqual(["error", 0, undefined]);
  });

  it("drops it after a rewrite with no readable login, as before", async () => {
    const a = agy();
    await getUsageSnapshot();
    writeFileSync(a.file, "not json");
    a.set(failedRead);
    expect((await later(MIN)).metrics).toEqual([]);
  });

  it("never persists the login key", async () => {
    agy();
    const file = join(dir, "usage-last-good.json");
    await setUsageLastGoodFileForTests(file);
    await getUsageSnapshot();
    await setUsageLastGoodFileForTests(null);
    const disk = readFileSync(file, "utf8");
    expect(JSON.parse(disk).rows[id].agyStore).toMatch(/^\d+(:\d+){4}$/);
    expect(disk).not.toMatch(/agyLogin|[0-9a-f]{64}|refresh-fixture/);
  });
});
