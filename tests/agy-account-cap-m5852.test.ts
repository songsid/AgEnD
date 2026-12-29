/**
 * M-5852: Antigravity account cap display & RESOURCE_EXHAUSTED false-cap guard.
 *
 * 1. Transient/unanchored `RESOURCE_EXHAUSTED` lines in an Antigravity pane must
 *    still notify the instance (action: "notify"), but carry `accountCap: false`
 *    so they never trigger `reportProviderRateLimit` or stamp a false 1-hour
 *    account cap over healthy usage.
 * 2. A real account cap (`Individual|Organization|third-party quota reached`)
 *    shows as a live binding 100% "Account cap" / "帳號上限" window across
 *    get_usage, web usage panel (full & compact), Discord/Telegram rich chat,
 *    and Settings → Accounts — never under `stale (error)` beside old numbers.
 * 3. Showing the cap preserves verified same-login `plan` metadata without
 *    overwriting `lastGood` or recording a synthetic quota-history point.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { setLocale } from "../src/locale.js";
import { accountUsage } from "../src/accounts-view.js";
import { agentUsage } from "../src/usage/agent-output.js";
import { renderUsageHtml, renderUsageMarkdown } from "../src/usage/format-rich.js";
import { clearProviderRateLimitsForTests, getProviderRateLimit, reportProviderRateLimit } from "../src/usage/provider-alerts.js";
import { fetchAntigravityUsage, setUsageProvidersForTests, type ProviderUsage } from "../src/usage/providers.js";
import { getUsageSnapshot, setUsageFetcherForTests, setUsageLastGoodFileForTests } from "../src/usage/usage-api.js";
import { page, settle, type AppPage } from "./helpers/app-harness.js";

const CAP_LINE = "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 72h30m.";
const ORG_CAP_LINE = "Organization quota reached. Resets in 4h15m.";
const THIRD_PARTY_CAP_LINE = "third-party quota reached. Resets in 12h.";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "m5852-agy-cap-"));
  vi.stubEnv("AGEND_HOME", dir);
  vi.stubEnv("GEMINI_HOME", dir);
  clearProviderRateLimitsForTests();
  setUsageFetcherForTests(null);
  setLocale("en");
});

afterEach(async () => {
  clearProviderRateLimitsForTests();
  setUsageProvidersForTests(null);
  setUsageFetcherForTests(null);
  await setUsageLastGoodFileForTests(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setLocale("en");
  rmSync(dir, { recursive: true, force: true });
});

function attachLifecycle(profile: string | null) {
  const notified: Array<{ name: string; type: string; message: string }> = [];
  const ctx = {
    fleetConfig: { instances: { worker: { backend: "antigravity" } }, defaults: {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    eventLog: null,
    isPlannedRestart: () => false,
    notifyInstanceTopic(name: string, type: string, message: string) { notified.push({ name, type, message }); },
    webhookEmit() {},
    clearCancelButton() {},
    checkModelFailover() {},
    restartSingleInstance: async () => {},
    getInstanceDir: (n: string) => join(dir, n),
    credentialProfileOf: () => profile,
  } as unknown as LifecycleContext;
  const lc = new InstanceLifecycle(ctx);
  const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle() {} });
  lc.attachIncidentHandlers("worker", daemon as never);
  return { daemon, notified };
}

describe("M-5852: RESOURCE_EXHAUSTED does not forge an account cap", () => {
  it("marks the RESOURCE_EXHAUSTED backstop with accountCap: false while real quota-reached stays an account cap", () => {
    const patterns = new AntigravityBackend("/tmp").getErrorPatterns();
    const realCap = patterns.find(p => p.pattern.test(CAP_LINE));
    const backstop = patterns.find(p => p.pattern.test("Error: RESOURCE_EXHAUSTED"));
    expect(realCap?.type).toBe("quota");
    expect(realCap?.accountCap).not.toBe(false);
    expect(backstop?.type).toBe("quota");
    expect(backstop?.action).toBe("notify");
    expect(backstop?.accountCap).toBe(false);
  });

  it("notifies the instance on RESOURCE_EXHAUSTED without setting reportProviderRateLimit", () => {
    const { daemon, notified } = attachLifecycle("sample");
    const backstop = new AntigravityBackend("/tmp").getErrorPatterns().find(p => p.pattern.test("Error: RESOURCE_EXHAUSTED"))!;
    daemon.emit("pty_error", {
      name: "worker",
      type: backstop.type,
      action: backstop.action,
      accountCap: backstop.accountCap,
      message: backstop.message,
    });
    expect(notified).toHaveLength(1);
    expect(getProviderRateLimit("antigravity:sample")).toBeNull();
    expect(getProviderRateLimit("antigravity")).toBeNull();
  });

  it.each([CAP_LINE, ORG_CAP_LINE, THIRD_PARTY_CAP_LINE])("still records a real account cap for %s", (line) => {
    const { daemon } = attachLifecycle("sample");
    const realCap = new AntigravityBackend("/tmp").getErrorPatterns().find(p => p.pattern.test(line))!;
    daemon.emit("pty_error", {
      name: "worker",
      type: realCap.type,
      action: realCap.action,
      accountCap: realCap.accountCap,
      message: line,
    });
    expect(getProviderRateLimit("antigravity:sample")?.message).toBe(line);
  });
});

describe("M-5852: real Antigravity account cap renders as a live binding 100% window, not under stale", () => {
  function setupTokenAndFetch(plan = "Google AI Ultra") {
    const store = join(dir, "antigravity-cli");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "antigravity-oauth-token"), JSON.stringify({
      token: { access_token: "fixture-token", expiry_date: Date.now() + 3_600_000 },
    }));
    const api = vi.fn(async (url: string) => {
      if (String(url).includes("loadCodeAssist")) return Response.json({ currentTier: { name: plan } });
      if (String(url).includes("fetchAvailableModels")) return Response.json({ models: {} });
      return Response.json({
        groups: [{
          displayName: "Gemini Models",
          buckets: [
            { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.784, resetTime: new Date(Date.now() + 3 * 3_600_000).toISOString() },
            { bucketId: "gemini-7d", window: "7d", remainingFraction: 0.86, resetTime: new Date(Date.now() + 5 * 86_400_000).toISOString() },
          ],
        }],
      });
    });
    vi.stubGlobal("fetch", api);
    setUsageProvidersForTests([{ id: "antigravity", name: "Antigravity (sample)", profile: "sample", backend: "antigravity", fetch: fetchAntigravityUsage }]);
    return api;
  }

  it("shows Account cap 100% as the binding window in get_usage, preserves plan, and never emits stale (error)", async () => {
    const api = setupTokenAndFetch("Google AI Ultra");
    const before = await getUsageSnapshot();
    expect(before.providers[0]?.plan).toBe("Google AI Ultra");
    expect(before.providers[0]?.metrics.map(m => Math.round(m.used ?? 0))).toEqual([22, 14]);

    api.mockClear();
    reportProviderRateLimit("antigravity", CAP_LINE);
    const snapshot = await getUsageSnapshot(true);
    expect(api).not.toHaveBeenCalled();

    const row = snapshot.providers[0]!;
    expect(row.status).toBe("ok");
    expect(row.stale).toBeFalsy();
    expect(row.staleCause).toBeUndefined();
    expect(row.cachedAt).toBeUndefined();
    expect(row.plan).toBe("Google AI Ultra");
    expect(row.metrics).toEqual([expect.objectContaining({
      label: "Account cap",
      labelI18n: { key: "usage.metric.agy_account_cap" },
      pool: { label: "Account cap", labelI18n: { key: "usage.metric.agy_account_cap" } },
      type: "percent",
      used: 100,
      note: "binding",
      noteI18n: { key: "usage.note.binding" },
    })]);

    const projected = agentUsage(snapshot) as { providers: Array<{ windows: string[]; binding?: string[]; status?: string; plan?: string }> };
    const out = projected.providers[0]!;
    expect(out.plan).toBe("Google AI Ultra");
    expect(out.binding).toEqual(["Account cap"]);
    expect(out.windows).toHaveLength(1);
    expect(out.windows[0]).toMatch(/^Account cap 100% \(reset 3d\d*h?\)$/);
    expect(out.status).toBeUndefined();

    // Settings → Accounts projection: unwindowed 100% under the "Account cap" pool, never stale.
    const acct = accountUsage("antigravity", row as never)!;
    expect(acct.stale).toBeUndefined();
    expect(acct.staleInfo).toBeUndefined();
    expect(acct.groups).toEqual([{
      pool: { label: "Account cap", labelI18n: { key: "usage.metric.agy_account_cap" } },
      windows: [expect.objectContaining({ kind: "unwindowed", percent: 100 })],
    }]);
  });

  it.each(["en", "zh-TW"] as const)("renders a red 100% binding bar in rich Discord/Telegram output (%s)", async (lang) => {
    setLocale(lang);
    setupTokenAndFetch();
    reportProviderRateLimit("antigravity", CAP_LINE);
    const snapshot = await getUsageSnapshot();
    const md = renderUsageMarkdown(snapshot);
    const html = renderUsageHtml(snapshot);
    const expectedLabel = lang === "en" ? "100% Account cap (binding)" : "100% 帳號上限 (生效)";
    expect(md).toContain("🔴");
    expect(md).toContain(`\`██████████\` ${expectedLabel}`);
    expect(md).not.toContain("🟡");
    expect(html).toContain("🔴");
    expect(html).toContain(`<code>██████████</code> ${expectedLabel}`);
    expect(html).not.toContain("🟡");
  });

  it.each(["en", "zh-TW"] as const)("renders live binding Account cap in the web Usage panel (full & compact, %s)", async (lang) => {
    const pg: AppPage = page({ storage: { agend_tour_done: "1" } });
    try {
      const i18n = await import("/assets/app-i18n.js");
      await import("/assets/view-strings.js");
      const { html } = await import("/assets/app-html.js");
      const usage = await import("/assets/usage-dialog.js");
      i18n.setLang(lang);

      const provider: ProviderUsage = {
        id: "antigravity:sample",
        name: "Antigravity (sample)",
        profile: "sample",
        backend: "antigravity",
        status: "ok",
        plan: "Google AI Ultra",
        metrics: [{
          label: "Account cap",
          labelI18n: { key: "usage.metric.agy_account_cap" },
          pool: { label: "Account cap", labelI18n: { key: "usage.metric.agy_account_cap" } },
          type: "percent",
          used: 100,
          resetsAt: new Date(Date.now() + 72 * 3_600_000).toISOString(),
          note: "binding",
          noteI18n: { key: "usage.note.binding" },
        }],
      };

      expect(usage.bindingMetric(provider)).toBe(provider.metrics[0]);

      await pg.mount(html`<${usage.UsageMetric} m=${provider.metrics[0]} />`);
      await settle(10);
      const label = lang === "en" ? "Account cap" : "帳號上限";
      const binding = lang === "en" ? "binding" : "生效";
      expect(pg.root.textContent).toContain(label);
      expect(pg.root.textContent).toContain("100%");
      expect(pg.root.textContent).toContain(binding);
      expect(pg.root.querySelector(".u-fill.crit")).not.toBeNull();
      expect(pg.root.querySelector(".u-stale")).toBeNull();

      // Compact row also shows the 100% Account cap meter with no stale clock.
      await pg.mount(html`<${usage.CompactRow} p=${provider} one=${true} onExpand=${() => {}} />`);
      await settle(10);
      expect(pg.root.textContent).toContain(label);
      expect(pg.root.textContent).toContain("100%");
      expect(pg.root.querySelector(".u-crow-stale")).toBeNull();
      expect(pg.root.querySelector(".u-cm-fill.crit")).not.toBeNull();
    } finally {
      await pg.unmount();
      pg.restore();
    }
  });
});
