/**
 * #5714 in the panel: a row the server keeps quiet (a stale row with `quietFailure`) shows its numbers as before — no
 * stale mark, no read details, not even a passive 429's countdown. Refresh all that fails for it says so briefly. A row
 * past its quiet window is marked as before. /api/ai-usage is a scripted fake: no server, no vendor call.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

const iso = (ms: number) => new Date(ms).toISOString();
const read = (extra: Record<string, unknown> = {}) => ({
  source: "service", requestedAt: iso(Date.now() - 1000), completedAt: iso(Date.now() - 500), ...extra,
});
const good = (used: number) => ({
  id: "codex", name: "Codex", status: "ok", plan: "Pro", metrics: [{ type: "percent", label: "Weekly", used }],
  read: read({ result: "read", serviceAt: iso(Date.now() - 500), recordedAt: iso(Date.now() - 500) }),
});
const kept = (quiet: boolean, readExtra: Record<string, unknown> = {}) => ({
  ...good(42), stale: true, cachedAt: iso(Date.now() - 6 * 60_000), staleCause: "transient",
  hint: "cached 6m ago — live query is rate limited", ...(quiet ? { quietFailure: true } : {}),
  read: read({ result: "saved", reason: "rate", recordedAt: iso(Date.now() - 6 * 60_000), ...readExtra }),
});
const snap = (row: unknown) => ({ fetchedAt: iso(Date.now()), providers: [row] });

let usage: any, i18n: any, pg: AppPage | null = null;
let answers: unknown[] = [];
function script(...next: unknown[]) {
  answers = next;
  (globalThis as any).fetch = async () => {
    const body = answers.length > 1 ? answers.shift() : answers[0];
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
  };
}
beforeAll(async () => {
  const p0 = page({ storage: { agend_tour_done: "1" } });
  usage = await import("/assets/usage-dialog.js");
  i18n = await import("/assets/app-i18n.js");
  p0.restore();
});
afterEach(async () => { if (pg) { await pg.unmount(); pg.restore(); pg = null; } i18n?.setLang("en"); });

async function mount(owner: string) {
  pg = page({ storage: { agend_tour_done: "1" } });
  await pg.mount(h(usage.UsageBody, { owner }));
  await settle(3);
}
const text = () => pg!.root.textContent as string;
const pct = () => (pg!.root.querySelector(".u-pct") as any)?.textContent ?? null;
const refreshAll = async () => {
  const btn = [...pg!.root.querySelectorAll("button")].find((b: any) => b.textContent === i18n.t("view.usageRefresh")) as any;
  btn.click();
  await settle(3);
};

describe("#5714 the panel and a quiet failure", () => {
  it("a passive quiet row looks like the last reading: no stale mark, no read details, no 429 countdown", async () => {
    script(snap(kept(true, { retryAt: iso(Date.now() + 90_000) })));
    await mount("t5714-passive");
    expect(pct()).toBe("42%");
    expect(pg!.root.querySelector(".is-stale, .u-stale, .u-read-details")).toBeNull();
    expect(text()).not.toMatch(/cached|not updated|rate limited|Wait/i);
  });

  it("past the window (no quietFailure) the same row is marked as before", async () => {
    script(snap(kept(false)));
    await mount("t5714-marked");
    expect(pct()).toBe("42%");
    expect(pg!.root.querySelector(".u-stale")).not.toBeNull();
    expect(text()).toMatch(/not updated · cached at/);
  });

  it("Refresh all that fails for a quiet row keeps its numbers and says so briefly", async () => {
    script(snap(good(42)), snap(kept(true)));
    await mount("t5714-refresh-all");
    expect(text()).not.toContain("Couldn't refresh — showing the last numbers");
    await refreshAll();
    expect(pct()).toBe("42%");
    expect(pg!.root.querySelector(".u-stale")).toBeNull();
    expect(text()).toContain("Couldn't refresh — showing the last numbers");
  });
});
