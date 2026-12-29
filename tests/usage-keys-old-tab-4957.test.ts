/**
 * #4957 review (P2): a dashboard tab opened before an upgrade keeps its Usage renderer and view dictionary. That renderer
 * shows a reference it has no text for as the raw key (tests/fixtures/usage-text-before-4957.js), so a newer server must
 * not send it one: a read without `?keys=N` (a page from before #4957) gets the newer references dropped and shows the
 * row's own text. Both payload shapes: the error row (no numbers kept) and the last known numbers with the error as the hint.
 * The current page reads with `?keys=<USAGE_KEYS>` and keeps them; its renderer also falls back on a key it lacks.
 * The second reader of the same snapshot, Settings → AI accounts & keys (/ui/accounts: a stale row's `usageStaleInfo`, drawn by
 * usage-pool.js staleParts through the same usageText), gets the same treatment (#4957 review 6234158513).
 */
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  getUsageSnapshot, handleUsageRequest, setUsageFetcherForTests, setUsageLastGoodFileForTests, usageKeysGeneration,
  usagePayloadForKeys, USAGE_KEYS_GENERATION, type UsageApiContext, type UsagePayload, QUIET_FAILURE_MS, setUsageMonoClockForTests } from "../src/usage/usage-api.js";
import { setUsageProvidersForTests, type ProviderUsage } from "../src/usage/providers.js";
import { USAGE_I18N_KEYS } from "../src/usage/i18n-keys.js";
import { accountUsage, accountsViewForKeys, type AccountsView } from "../src/accounts-view.js";
import { installDom } from "./helpers/mini-dom.js";
// @ts-expect-error — a plain-JS fixture
import { oldUsageText } from "./fixtures/usage-text-before-4957.js";

const NEW_KEYS = ["usage.error.codex_profile_token_rejected", "usage.error.codex_profile_token_expired"];
const iso = (ms: number) => new Date(ms).toISOString();
const good = (): ProviderUsage => ({
  id: "codex:work", name: "Codex (work)", profile: "work", status: "ok", plan: "Plus",
  metrics: [{ type: "percent", label: "Session", labelI18n: { key: "usage.metric.session" }, used: 40, resetsAt: iso(Date.now() + 3_600_000), windowMs: 5 * 3_600_000 }],
});
const rejected = (): ProviderUsage => ({
  id: "codex:work", name: "Codex (work)", profile: "work", status: "error", metrics: [],
  error: "Token rejected. Send a message to an agent that uses this account.", errorI18n: { key: "usage.error.codex_profile_token_rejected" },
});
const ctx: UsageApiContext = {
  fleetConfig: { defaults: {}, instances: {} } as unknown as UsageApiContext["fleetConfig"],
  logger: { debug() {}, info() {}, warn() {}, error() {} } as unknown as UsageApiContext["logger"],
};
async function get(path: string): Promise<UsagePayload> {
  let body = "";
  const done = new Promise<void>(resolve => {
    const res = { writeHead() { return res; }, end(b?: string) { body = b ?? ""; resolve(); } } as unknown as ServerResponse;
    handleUsageRequest({ method: "GET" } as IncomingMessage, res, new URL(path, "http://localhost:19280"), ctx);
  });
  await done;
  return JSON.parse(body);
}

/** The old tab's view dictionary: the current one without the keys it never had. */
async function oldPage(): Promise<(fallback: unknown, ref: unknown) => string> {
  const page = await import("/assets/app-i18n.js");
  await import("/assets/view-strings.js");
  page.setLang("en");
  const t = (key: string) => NEW_KEYS.some(k => key === `view.${k}`) ? key : page.t(key);
  return (fallback, ref) => oldUsageText(t, fallback, ref);
}
/** What the old Usage panel prints for a row: its error, or its hint beside the last known numbers. */
const shown = (text: (f: unknown, r: unknown) => string, p: ProviderUsage) =>
  p.status === "error" ? text(p.error || "Usage unavailable", p.errorI18n) : text(p.hint, p.hintI18n);

afterEach(async () => { vi.useRealTimers(); setUsageMonoClockForTests(null); setUsageFetcherForTests(null); await setUsageLastGoodFileForTests(null); });

describe("#4957: a tab from before the new usage keys still reads the row", () => {
  it("the generation map names only registered keys, and the page sends the server's generation", () => {
    for (const key of NEW_KEYS) expect(USAGE_I18N_KEYS).toContain(key);
    const dialog = readFileSync(join(process.cwd(), "src/ui/shared/usage-dialog.js"), "utf8");
    expect(dialog).toMatch(new RegExp(`export const USAGE_KEYS = ${USAGE_KEYS_GENERATION};`));
    expect(dialog).toContain("lease.fetch(`/api/ai-usage?keys=${USAGE_KEYS}${force ? \"&force=1\" : \"\"}`)");
    expect([usageKeysGeneration(new URL("http://x/api/ai-usage")), usageKeysGeneration(new URL("http://x/api/ai-usage?keys=1&force=1")),
      usageKeysGeneration(new URL("http://x/api/ai-usage?keys=x"))]).toEqual([0, 1, 0]);
  });

  it("gives older tabs the subscription error text without an unknown reference", () => {
    const row: ProviderUsage = { ...rejected(), id: "antigravity", error: "A subscription is required.",
      errorI18n: { key: "usage.error.agy_subscription_required" } };
    const payload = { providers: [row] };
    expect(usagePayloadForKeys(payload, 1).providers[0]!.errorI18n).toBeUndefined();
    expect(usagePayloadForKeys(payload, 1).providers[0]!.error).toBe(row.error);
    expect(usagePayloadForKeys(payload, 2).providers[0]!.errorI18n).toEqual(row.errorI18n);
  });

  it.each(["HTTP 403", "NETWORK_RESTRICTED", "ACCESS_EXPIRED"])("keeps a denial beside cached quota (%s)", async reason => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1, 6, 0) });
    // Keep one login across both reads and let the provider bind the reading to it.
    const home = mkdtempSync(join(tmpdir(), "agy-old-tab-"));
    onTestFinished(() => {
      setUsageProvidersForTests(null);
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    });
    vi.stubEnv("GEMINI_HOME", home);
    mkdirSync(join(home, "antigravity-cli"));
    writeFileSync(join(home, "antigravity-cli", "antigravity-oauth-token"), "fixture");
    let next: Omit<ProviderUsage, "id" | "name"> = { status: "ok", metrics: good().metrics };
    setUsageFetcherForTests(null);
    setUsageProvidersForTests([{ id: "antigravity", name: "Antigravity", fetch: async () => next }]);
    await getUsageSnapshot();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    next = { ...next, status: "error", metrics: [], error: `Google denied access (${reason}).`,
      errorI18n: { key: "usage.error.agy_access_denied", args: [reason] } };
    const kept = await getUsageSnapshot();
    expect(usagePayloadForKeys(kept, 2).providers[0]).toMatchObject({ staleCause: "error", hintI18n: next.errorI18n, metrics: [{ used: 40 }] });
    const old = usagePayloadForKeys(kept, 1).providers[0]!;
    expect(old.metrics[0]?.used).toBe(40);
    expect(old.hintI18n).toBeUndefined();
    expect(old.hint).toBe(next.error);
  });

  it("the error row: an old read gets the English text, never the raw key; the current read keeps the key", async () => {
    setUsageFetcherForTests(async () => ({ fetchedAt: iso(Date.now()), providers: [rejected()] }));
    const dom = installDom();
    try {
      const text = await oldPage();
      const old = (await get("/api/ai-usage")).providers[0]!;
      expect(old.errorI18n).toBeUndefined();
      expect(shown(text, old)).toBe(rejected().error);
      // The probe can fail: the same row as the server keeps it renders as the raw key in the old tab.
      expect(shown(text, rejected())).toBe("view.usage.error.codex_profile_token_rejected");
      const current = (await get("/api/ai-usage?keys=1")).providers[0]!;
      expect(current.errorI18n).toEqual({ key: "usage.error.codex_profile_token_rejected" });
      expect((await get("/api/ai-usage?keys=1&force=1")).providers[0]!.errorI18n?.key).toBe("usage.error.codex_profile_token_rejected");
    } finally { dom.restore(); }
  });

  it("the last known numbers with the error as the hint: the old read keeps the numbers and shows the hint's text", async () => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1, 6, 0) });
    const s = { next: good() };
    setUsageFetcherForTests(async () => ({ fetchedAt: iso(Date.now()), providers: [s.next] }));
    await getUsageSnapshot();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    s.next = rejected();
    const kept = await getUsageSnapshot();
    const row = kept.providers[0]!;
    expect([row.stale, row.staleCause, row.hintI18n?.key, row.metrics[0]!.used]).toEqual([true, "expired", "usage.error.codex_profile_token_rejected", 40]);
    vi.useRealTimers();
    const dom = installDom();
    try {
      const text = await oldPage();
      const old = usagePayloadForKeys(kept, 0).providers[0]!;
      expect([old.hintI18n, old.hint, old.metrics[0]!.used, old.stale]).toEqual([undefined, rejected().error, 40, true]);
      expect(shown(text, old)).toBe(rejected().error);
      expect(shown(text, row)).toBe("view.usage.error.codex_profile_token_rejected");
      expect(usagePayloadForKeys(kept, USAGE_KEYS_GENERATION)).toBe(kept);
      expect(kept.providers[0]!.hintI18n?.key, "the shared snapshot is not changed").toBe("usage.error.codex_profile_token_rejected");
    } finally { dom.restore(); }
  });

  it("rows with only known keys pass through unchanged, and the current renderer shows the text for a key it lacks", async () => {
    const payload = { fetchedAt: iso(0), providers: [{ ...good(), hint: "x", hintI18n: { key: "usage.hint.no_quota" as const } }] };
    expect(usagePayloadForKeys(payload, 0)).toBe(payload);
    const dom = installDom();
    try {
      await import("/assets/app-i18n.js").then(p => p.setLang("en"));
      const { usageText } = await import("/assets/usage-meter.js");
      expect(usageText("the row's own text", { key: "usage.error.from_a_newer_server" })).toBe("the row's own text");
      expect(usageText("fallback", { key: "usage.hint.no_quota" })).toBe("No quota information reported for this account.");
    } finally { dom.restore(); }
  });

  it("Settings → AI accounts & keys: a stale row's hint reference is dropped for an old page, kept for the current one", async () => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1, 6, 0) });
    // #5714: the marked row, as shown once the failure is past its quiet window.
    let mono = 0;
    setUsageMonoClockForTests(() => (mono += QUIET_FAILURE_MS));
    const s = { next: good() };
    setUsageFetcherForTests(async () => ({ fetchedAt: iso(Date.now()), providers: [s.next] }));
    await getUsageSnapshot();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    s.next = rejected();
    const provider = (await getUsageSnapshot()).providers[0]!;
    vi.useRealTimers();
    // What fleet-manager.ts accountsView does with the snapshot's row: the reference reaches usageStaleInfo.
    const usage = accountUsage("codex", provider as never)!;
    expect(usage.staleInfo?.hintI18n?.key).toBe("usage.error.codex_profile_token_rejected");
    const row = { scope: { kind: "host" }, backend: "codex", profile: "work", usageGroups: usage.groups, usageStale: true, usageStaleInfo: usage.staleInfo };
    const view = { clis: [{ backend: "codex", rows: [row] }] } as unknown as AccountsView;
    const oldView = accountsViewForKeys(view, 0);
    const info = oldView.clis[0]!.rows[0]!.usageStaleInfo!;
    expect([info.hintI18n, info.hint, info.cause]).toEqual([undefined, rejected().error, "expired"]);
    expect(view.clis[0]!.rows[0]!.usageStaleInfo!.hintI18n?.key, "the view itself is not changed").toBe("usage.error.codex_profile_token_rejected");
    expect(accountsViewForKeys(view, USAGE_KEYS_GENERATION)).toBe(view);
    const dom = installDom();
    try {
      const text = await oldPage();
      // usage-pool.js staleParts: usageText(info.hint || "", info.hintI18n) — as the retained renderer runs it.
      expect(text(info.hint || "", info.hintI18n)).toBe(rejected().error);
      expect(text(usage.staleInfo!.hint || "", usage.staleInfo!.hintI18n)).toBe("view.usage.error.codex_profile_token_rejected");
    } finally { dom.restore(); }
    // The route filters by the read's generation, and the Accounts page sends the server's.
    const api = readFileSync(join(process.cwd(), "src/web-api.ts"), "utf8");
    expect(api).toContain("json(res, 200, accountsViewForKeys(view as AccountsView, usageKeysGeneration(url)));");
    const page = readFileSync(join(process.cwd(), "src/ui/accounts-view.js"), "utf8");
    expect(page).toMatch(new RegExp(`^const USAGE_KEYS = ${USAGE_KEYS_GENERATION};$`, "m"));
    expect(page).toContain("fetch(`/ui/accounts?keys=${USAGE_KEYS}`");
    const unchanged = { clis: [{ backend: "codex", rows: [{ ...row, usageStaleInfo: { cause: "expired", cachedAt: iso(0), hintI18n: { key: "usage.error.codex_token_expired" } } }] }] } as unknown as AccountsView;
    expect(accountsViewForKeys(unchanged, 0)).toBe(unchanged);
  });

  it("M-5852 (generation 5): drops usage.metric.agy_account_cap for older tabs in both /api/ai-usage and /ui/accounts", async () => {
    expect(USAGE_I18N_KEYS).toContain("usage.metric.agy_account_cap");
    const capRow: ProviderUsage = {
      id: "antigravity:sample", name: "Antigravity (sample)", profile: "sample", status: "ok", plan: "Google AI Ultra",
      metrics: [{
        label: "Account cap",
        labelI18n: { key: "usage.metric.agy_account_cap" },
        pool: { label: "Account cap", labelI18n: { key: "usage.metric.agy_account_cap" } },
        type: "percent",
        used: 100,
        resetsAt: iso(Date.now() + 72 * 3_600_000),
        note: "binding",
        noteI18n: { key: "usage.note.binding" },
      }],
    };
    const payload = { fetchedAt: iso(Date.now()), providers: [capRow] };
    const oldPayload = usagePayloadForKeys(payload, 4);
    const oldMetric = oldPayload.providers[0]!.metrics[0]!;
    expect(oldMetric.label).toBe("Account cap");
    expect(oldMetric.labelI18n).toBeUndefined();
    expect(oldMetric.pool).toEqual({ label: "Account cap" });
    expect(oldMetric.noteI18n).toEqual({ key: "usage.note.binding" });
    expect(usagePayloadForKeys(payload, 5)).toBe(payload);
    expect(capRow.metrics[0]!.labelI18n).toEqual({ key: "usage.metric.agy_account_cap" });

    // Settings → Accounts: pool labelI18n is stripped for generation 4 and kept for generation 5.
    const usage = accountUsage("antigravity", capRow as never)!;
    expect(usage.stale).toBeUndefined();
    expect(usage.groups[0]?.pool).toEqual({ label: "Account cap", labelI18n: { key: "usage.metric.agy_account_cap" } });
    const view = { clis: [{ backend: "antigravity", rows: [{ scope: { kind: "host" }, backend: "antigravity", profile: "sample", usageGroups: usage.groups }] }] } as unknown as AccountsView;
    const oldView = accountsViewForKeys(view, 4);
    expect(oldView.clis[0]!.rows[0]!.usageGroups![0]!.pool).toEqual({ label: "Account cap" });
    expect(accountsViewForKeys(view, 5)).toBe(view);

    // An old tab (pre-4957 usageText lacking usage.metric.agy_account_cap) renders the English fallback, never the raw key.
    const dom = installDom();
    try {
      const page = await import("/assets/app-i18n.js");
      await import("/assets/view-strings.js");
      page.setLang("en");
      const oldT = (key: string) => key === "view.usage.metric.agy_account_cap" ? key : page.t(key);
      expect(oldUsageText(oldT, oldMetric.label, oldMetric.labelI18n)).toBe("Account cap");
      expect(oldUsageText(oldT, capRow.metrics[0]!.label, capRow.metrics[0]!.labelI18n)).toBe("view.usage.metric.agy_account_cap");
    } finally { dom.restore(); }
  });
});
