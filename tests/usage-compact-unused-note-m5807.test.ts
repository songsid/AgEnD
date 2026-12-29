/**
 * M-5807: In the AI usage panel's compact view, a profile with no agents (`noAgents: true`) shows its row only,
 * greyed (`.is-unused`), with no explanation line (`.u-read-details`, `.u-account-result`, or `.u-crow-note`).
 * Profiles in use are unchanged in compact view, and the full view (plus an expanded compact card) keeps the note.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const NOW = Date.parse("2026-12-29T01:30:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const H = 3_600_000;
const CSS = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");

const pct = (label: string, used: number, windowMs: number) => ({
  type: "percent",
  label,
  used,
  windowMs,
  resetsAt: iso(NOW + 2 * H),
});

const savedRead = (extra: Record<string, unknown> = {}) => ({
  source: "service",
  result: "saved",
  reason: "cooldown",
  requestedAt: iso(NOW - 10_000),
  serviceAt: iso(NOW - 15 * 60_000),
  recordedAt: iso(NOW - 15 * 60_000),
  retryAt: iso(NOW + 25_000),
  ...extra,
});

const ACTIVE_SAVED = {
  id: "claude:primary",
  name: "Claude (primary)",
  profile: "primary",
  backend: "claude-code",
  plan: "Max",
  status: "ok",
  stale: true,
  staleCause: "transient",
  cachedAt: iso(NOW - 15 * 60_000),
  metrics: [pct("Session", 32, 5 * H), pct("Weekly", 48, 168 * H)],
  read: savedRead(),
};

const UNUSED_SAVED = {
  id: "claude:standby",
  name: "Claude (standby)",
  profile: "standby",
  backend: "claude-code",
  plan: "Pro",
  noAgents: true,
  status: "ok",
  stale: true,
  staleCause: "transient",
  cachedAt: iso(NOW - 15 * 60_000),
  metrics: [pct("Session", 12, 5 * H), pct("Weekly", 24, 168 * H)],
  read: savedRead(),
};

const UNUSED_FRESH = {
  id: "claude:backup",
  name: "Claude (backup)",
  profile: "backup",
  backend: "claude-code",
  plan: "Pro",
  noAgents: true,
  status: "ok",
  metrics: [pct("Session", 88, 5 * H)],
  read: { source: "service", result: "read", requestedAt: iso(NOW - 5_000), serviceAt: iso(NOW - 5_000), recordedAt: iso(NOW - 5_000) },
};

const UNUSED_EMPTY = {
  id: "claude:spare",
  name: "Claude (spare)",
  profile: "spare",
  backend: "claude-code",
  noAgents: true,
  status: "error",
  error: "Sign in again",
  metrics: [],
  read: { source: "service", result: "failed", reason: "expired", requestedAt: iso(NOW - 5_000), completedAt: iso(NOW - 5_000) },
};

let usage: any, i18n: any, htm: any, pg: AppPage | null = null, clock: any = null;

beforeAll(async () => {
  const p0 = page({ storage: { agend_tour_done: "1" } });
  p0.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));
  usage = await import("/assets/usage-dialog.js");
  i18n = await import("/assets/app-i18n.js");
  htm = await import("/assets/app-html.js");
  p0.restore();
});

afterEach(async () => {
  if (pg) {
    await pg.unmount();
    pg.restore();
    pg = null;
  }
  clock?.mockRestore();
  clock = null;
  usage?.setGroupMode("Claude", "expanded");
  usage?.usageViewStore.set({ compact: false });
  i18n?.setLang("en");
});

async function mount(lang: "en" | "zh-TW", compact: boolean, providers: unknown[], groupMode: "expanded" | "compact" = "expanded") {
  clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
  pg = page({ storage: { agend_tour_done: "1" } });
  i18n.setLang(lang);
  usage.usageViewStore.set({ compact });
  usage.setGroupMode("Claude", groupMode);
  (globalThis as any).fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ fetchedAt: iso(NOW), providers }),
  });
  await pg.mount(htm.html`<${usage.UsageBody} owner="" />`);
  await settle(20);
  return pg;
}

const rowOf = (p: AppPage, name: string) =>
  [...p.root.querySelectorAll(".u-crow")].find((r: any) => r.querySelector(".u-crow-name")?.textContent === name) as any;

const cardOf = (p: AppPage, name: string) =>
  [...p.root.querySelectorAll(".u-provider")].find(
    (s: any) => (s.querySelector(".u-profile-name") ?? s.querySelector(".u-head strong"))?.textContent === name,
  ) as any;

const nextElement = (el: any) => {
  const kids = el?.parentNode?.children ?? [];
  const idx = kids.indexOf(el);
  return idx >= 0 ? (kids[idx + 1] ?? null) : null;
};

describe("M-5807: compact mode hides notes on profiles with no agents", () => {
  for (const [lang, expectedSummary] of [
    ["en", "Service · Last known usage · Waiting between refreshes"],
    ["zh-TW", "服務 · 上次的用量 · 等待下次重新整理"],
  ] as const) {
    it(`compact view (${lang}): hides explanation note for unused profile while keeping it for in-use profile`, async () => {
      const p = await mount(lang, true, [ACTIVE_SAVED, UNUSED_SAVED]);
      const activeRow = rowOf(p, "primary");
      const unusedRow = rowOf(p, "standby");
      expect(activeRow).toBeTruthy();
      expect(unusedRow).toBeTruthy();

      expect(activeRow.classList.contains("is-unused")).toBe(false);
      expect(unusedRow.classList.contains("is-unused")).toBe(true);

      // Only the in-use profile renders ReadDetails below its compact row.
      const details = [...p.root.querySelectorAll(".u-read-details")] as any[];
      expect(details).toHaveLength(1);
      expect(details[0].textContent).toContain(expectedSummary);
      expect(nextElement(activeRow)).toBe(details[0]);
      expect(nextElement(unusedRow)).toBeNull();

      // The unused row keeps its ⓘ mark and metrics.
      expect(unusedRow.querySelector(".u-na-tip .info-tip-btn")).toBeTruthy();
      expect(unusedRow.textContent).toContain("12%");
      expect(unusedRow.textContent).toContain("24%");
    });

    it(`compact one-line group mode (${lang}): unused profile has no note and stays greyed`, async () => {
      const p = await mount(lang, true, [ACTIVE_SAVED, UNUSED_SAVED], "compact");
      const activeRow = rowOf(p, "primary");
      const unusedRow = rowOf(p, "standby");
      expect(unusedRow.classList.contains("is-one")).toBe(true);
      expect(unusedRow.classList.contains("is-unused")).toBe(true);
      expect([...p.root.querySelectorAll(".u-read-details")]).toHaveLength(1);
      expect(nextElement(activeRow)?.classList.contains("u-read-details")).toBe(true);
      expect(nextElement(unusedRow)).toBeNull();
    });

    it(`full view (${lang}): keeps explanation note for both in-use and unused profiles unchanged`, async () => {
      const p = await mount(lang, false, [ACTIVE_SAVED, UNUSED_SAVED]);
      const activeCard = cardOf(p, "primary");
      const unusedCard = cardOf(p, "standby");
      expect(activeCard).toBeTruthy();
      expect(unusedCard).toBeTruthy();
      expect(activeCard.querySelector(".u-read-details")?.textContent).toContain(expectedSummary);
      expect(unusedCard.querySelector(".u-read-details")?.textContent).toContain(expectedSummary);
    });
  }

  it("compact view: unused profile with no metrics or mismatch hides both inline row note and outcome note, and non-stale unused profile is still greyed", async () => {
    const unusedMismatch = { ...UNUSED_FRESH, id: "claude:mismatch", name: "Claude (mismatch)", profile: "mismatch", usageSigninMismatch: true };
    const p = await mount("en", true, [UNUSED_FRESH, UNUSED_EMPTY, unusedMismatch]);

    const freshRow = rowOf(p, "backup");
    const emptyRow = rowOf(p, "spare");
    const mismatchRow = rowOf(p, "mismatch");
    expect(freshRow.classList.contains("is-unused")).toBe(true);
    expect(freshRow.classList.contains("is-stale")).toBe(false);
    expect(emptyRow.classList.contains("is-unused")).toBe(true);
    expect(emptyRow.querySelector(".u-crow-note")).toBeNull();
    expect(mismatchRow.classList.contains("is-unused")).toBe(true);

    expect(p.root.querySelectorAll(".u-read-details")).toHaveLength(0);
    expect(p.root.querySelectorAll(".u-account-result")).toHaveLength(0);
    expect(p.root.querySelectorAll(".u-crow-note")).toHaveLength(0);
  });

  it("compact view: Refresh all still keeps an unused quiet-failure row note-free", async () => {
    const unusedQuiet = {
      ...UNUSED_SAVED,
      quietFailure: true,
      read: savedRead({ reason: "rate", retryAt: undefined }),
    };
    const p = await mount("en", true, [ACTIVE_SAVED, unusedQuiet]);
    expect(p.root.querySelectorAll(".u-read-details")).toHaveLength(1);
    expect(p.root.querySelectorAll(".u-account-result")).toHaveLength(0);
    const refreshBtn = [...p.root.querySelectorAll(".u-foot button")].at(-1) as any;
    fire(refreshBtn, "click");
    await settle(20);
    expect(p.root.querySelectorAll(".u-read-details")).toHaveLength(1);
    expect(p.root.querySelectorAll(".u-account-result")).toHaveLength(0);
  });

  it("compact view: expanding an unused row into its full card reveals its explanation note", async () => {
    const p = await mount("zh-TW", true, [ACTIVE_SAVED, UNUSED_SAVED]);
    expect(p.root.querySelectorAll(".u-read-details")).toHaveLength(1);
    fire(rowOf(p, "standby").querySelector(".u-crow-name"), "click");
    await settle(10);
    const expandedCard = cardOf(p, "standby");
    expect(expandedCard).toBeTruthy();
    expect(expandedCard.querySelector(".u-read-details")?.textContent).toContain("服務 · 上次的用量 · 等待下次重新整理");
  });

  it("stylesheet greys unused compact rows with the tertiary text token (no opacity dim)", () => {
    const nameRule = CSS.match(/\.u-crow\.is-unused\s+\.u-crow-name[^{]*\{[^}]+\}/)?.[0] ?? "";
    const fillRule = CSS.match(/\.u-crow\.is-unused\s+\.u-cm-fill[^{]*\{[^}]+\}/)?.[0] ?? "";
    expect(nameRule).toContain("var(--text-3)");
    expect(nameRule).not.toContain("opacity");
    expect(fillRule).toContain("var(--text-3)");
    expect(fillRule).not.toContain("opacity");
  });
});
