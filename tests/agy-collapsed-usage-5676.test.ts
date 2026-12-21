/**
 * #5676: In the sidebar usage widget, an Antigravity account's collapsed row shows its Gemini limit
 * (Gemini weekly, or Gemini session when that is the binding one), never Claude & others even at 100%.
 * Expanded cards / Usage dialog remain unchanged and list every window including Claude & others.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";

const H = 3_600_000;
const soon = (h: number) => new Date(Date.now() + h * H).toISOString();
const agyPool = (label: string, key: string) =>
  ({ label, labelI18n: key === "usage.metric.named" ? { key, args: [label] } : { key } });
const agyMetric = (
  label: string,
  key: string,
  poolLabel: string,
  poolKey: string,
  used: number,
  windowMs: number,
  resetH: number,
) => ({
  type: "percent",
  label,
  labelI18n: key.startsWith("usage.metric.named") ? { key, args: [poolLabel] } : { key },
  used,
  windowMs,
  resetsAt: soon(resetH),
  pool: agyPool(poolLabel, poolKey),
});

const agyAccount = (
  id: string | null,
  opts: { gSession?: number; gWeekly?: number; cSession?: number; cWeekly?: number; argonWeekly?: number },
) => {
  const metrics = [];
  if (opts.gSession !== undefined) {
    metrics.push(agyMetric("Gemini (session)", "usage.metric.named_session", "Gemini", "usage.metric.named", opts.gSession, 5 * H, 3));
  }
  if (opts.gWeekly !== undefined) {
    metrics.push(agyMetric("Gemini (weekly)", "usage.metric.named_weekly", "Gemini", "usage.metric.named", opts.gWeekly, 168 * H, 84));
  }
  if (opts.cSession !== undefined) {
    metrics.push(agyMetric("Claude & others (session)", "usage.metric.agy_claude_others_session", "Claude & others", "usage.metric.agy_claude_others", opts.cSession, 5 * H, 2));
  }
  if (opts.cWeekly !== undefined) {
    metrics.push(agyMetric("Claude & others (weekly)", "usage.metric.agy_claude_others_weekly", "Claude & others", "usage.metric.agy_claude_others", opts.cWeekly, 168 * H, 96));
  }
  if (opts.argonWeekly !== undefined) {
    metrics.push(agyMetric("Gemini 4 Argon (weekly)", "usage.metric.named_weekly", "Gemini 4 Argon", "usage.metric.named", opts.argonWeekly, 168 * H, 120));
  }
  return {
    id: id ? `antigravity:${id}` : "antigravity",
    name: id ? `Antigravity (${id})` : "Antigravity",
    ...(id ? { profile: id } : {}),
    backend: "antigravity",
    status: "ok",
    plan: "Google AI Pro",
    metrics,
  };
};

let usage: any, i18n: any, htm: any, pg: AppPage | null = null;
beforeAll(async () => {
  const p0 = page({ storage: { agend_tour_done: "1" } });
  usage = await import("/assets/usage-dialog.js");
  i18n = await import("/assets/app-i18n.js");
  htm = await import("/assets/app-html.js");
  p0.restore();
});
afterEach(async () => {
  if (pg) { await pg.unmount(); pg.restore(); pg = null; }
  usage?.setGroupMode("Antigravity", "expanded");
  usage?.usageViewStore.set({ compact: false });
  i18n?.setLang("en");
});

async function mount(providers: unknown[], lang: "en" | "zh-TW" = "en") {
  pg = page({ storage: { agend_tour_done: "1" } });
  i18n.setLang(lang);
  (globalThis as any).fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ fetchedAt: new Date().toISOString(), providers }),
  });
  await pg.mount(htm.html`<div><${usage.UsageCompactToggle} /><${usage.UsageBody} owner="agy-collapsed-5676" /></div>`);
  await settle(3);
}

const text = (el: any) => String(el?.textContent ?? "").replace(/\s+/g, " ").trim();
const group = (name: string) =>
  (pg!.root.querySelectorAll(".u-cgroup") as any[]).find((g: any) => g.getAttribute("data-group") === name);

describe("#5676: Antigravity collapsed usage row shows Gemini, not Claude & others", () => {
  it("shows Gemini (weekly) 72% in collapsed row and header even when Claude & others (weekly) is 100%, and lists both in expanded view", async () => {
    const main = agyAccount(null, { gSession: 18, gWeekly: 72, cSession: 65, cWeekly: 100, argonWeekly: 12 });
    const secondary = agyAccount("work", { gSession: 10, gWeekly: 45, cWeekly: 100 });
    usage.usageViewStore.set({ compact: true });
    usage.setGroupMode("Antigravity", "compact");
    await mount([main, secondary]);

    const agyGroup = group("Antigravity");
    const rows = agyGroup.querySelectorAll(".u-crow");
    expect(rows.length).toBe(2);
    expect(rows[0].className).toContain("is-one");
    expect(text(rows[0].querySelector(".u-cm-tag"))).toBe("7d");
    expect(text(rows[0].querySelector(".u-cm-pct"))).toBe("72%");
    expect(rows[0].querySelector(".u-cm-pct").getAttribute("class")).toContain("warn");
    expect(rows[0].querySelector(".u-cm").getAttribute("title")).toMatch(/^Gemini \(weekly\): 72%/);
    expect(text(rows[0])).not.toContain("Claude & others");

    // Collapsed group header also uses Gemini 72%, never Claude & others 100%.
    usage.setGroupMode("Antigravity", "collapsed");
    await settle(2);
    const top = group("Antigravity").querySelector(".u-cg-top");
    expect(text(top)).toMatch(/^72%/);
    expect(top.getAttribute("class")).not.toContain("crit");
    expect(top.getAttribute("title")).toBe("Highest: 72% (Antigravity · 7d)");

    // Clicking back to one-line and opening the row shows the full card with both Gemini and Claude & others.
    usage.setGroupMode("Antigravity", "compact");
    await settle(2);
    group("Antigravity").querySelectorAll(".u-crow")[0].click();
    await settle(2);
    const card = pg!.root.querySelector(".u-provider");
    expect(card).toBeTruthy();
    const labels = card.querySelectorAll(".u-label").map(text);
    expect(labels).toContain("Gemini (weekly)");
    expect(labels).toContain("Claude & others (weekly)");
    const pcts = card.querySelectorAll(".u-pct").map(text);
    expect(pcts).toContain("72%");
    expect(pcts).toContain("100%");
  });

  it("shows Gemini (session) when it is the binding Gemini window, prefers Gemini (weekly) on ties, and never surfaces Claude & others when Gemini is absent", () => {
    const sessionBinding = agyAccount("work", { gSession: 88, gWeekly: 35, cWeekly: 100 });
    expect(usage.bindingMetric(sessionBinding)?.label).toBe("Gemini (session)");
    expect(usage.bindingMetric(sessionBinding)?.used).toBe(88);

    const tied = agyAccount("tied", { gSession: 50, gWeekly: 50, cWeekly: 100 });
    expect(usage.bindingMetric(tied)?.label).toBe("Gemini (weekly)");

    const claudeOnly = agyAccount("only-3p", { cSession: 90, cWeekly: 100 });
    expect(usage.bindingMetric(claudeOnly)).toBeNull();
  });

  it("leaves non-Antigravity backends unchanged", () => {
    const claude = {
      id: "claude:work",
      name: "Claude (work)",
      profile: "work",
      backend: "claude-code",
      status: "ok",
      metrics: [
        { type: "percent", label: "Session", used: 93, windowMs: 5 * H, resetsAt: soon(2) },
        { type: "percent", label: "Weekly", used: 20, windowMs: 168 * H, resetsAt: soon(90) },
      ],
    };
    expect(usage.bindingMetric(claude)?.label).toBe("Session");
    expect(usage.bindingMetric(claude)?.used).toBe(93);
  });
});
