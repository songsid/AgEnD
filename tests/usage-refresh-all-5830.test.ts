/**
 * #5830 (M-5391): Refresh in the AI usage panel opened every account's read details at once, five lines each, and closed them all six
 * seconds later. It leaves every account as it was and says once, in the footer beside the button, what came of it; only an account that differs says so.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const NOW = Date.parse("2026-12-23T08:42:00Z"), iso = (ms: number) => new Date(ms).toISOString();
const read = { source: "service", result: "read", requestedAt: iso(NOW), serviceAt: iso(NOW), recordedAt: iso(NOW) };
const login = (n: number, more = {}, r = {}) => ({ id: `claude:login${n}`, name: `Claude (login${n})`, profile: `login${n}`, backend: "claude-code", status: "ok",
  metrics: [{ type: "percent", label: "Weekly", used: 10 * n, windowMs: 168 * 3_600_000 }], read: { ...read, ...r }, ...more });
const three = (more = {}, r = {}) => [1, 2, 3].map((n) => login(n, more, r));
const wait = (s: number) => ({ result: "waiting", reason: "cooldown", retryAt: iso(NOW + s * 1000) });

let usage: any, store: any, i18n: any, htm: any, pg: AppPage | null = null, clock: any = null;
beforeAll(async () => {
  const p0 = page({ storage: { agend_tour_done: "1" } });
  usage = await import("/assets/usage-dialog.js"); store = await import("/assets/app-store.js"); i18n = await import("/assets/app-i18n.js"); htm = await import("/assets/app-html.js");
  p0.restore();
});
afterEach(async () => { if (pg) { await pg.unmount(); pg.restore(); pg = null; } clock?.mockRestore(); clock = null; usage.usageViewStore.set({ compact: false }); i18n.setLang("en"); });
const answer = (providers: unknown[]) => { (globalThis as any).fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ fetchedAt: iso(NOW), providers }) }); };
async function mount(lang: string, compact: boolean, providers: unknown[]) {
  clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
  pg = page({ storage: { agend_tour_done: "1" } }); i18n.setLang(lang); usage.usageViewStore.set({ compact }); store.applyStatus({ instances: [] });
  answer(providers); await pg.mount(htm.html`<${usage.UsageBody} owner="" />`); await settle(20);
}
const all = (s: string) => [...pg!.root.querySelectorAll(s)] as any[];
const refreshAll = async (providers: unknown[]) => { answer(providers); fire(all(".u-foot button").at(-1), "click"); await settle(20); };
const shared = () => all(".u-refresh-all").map((e) => e.textContent.trim()).filter(Boolean);
/** What the accounts show, without the footer. */
const rows = () => { const t = pg!.root.textContent!; return t.slice(0, t.lastIndexOf(all(".u-foot")[0].textContent)); };

describe("#5830: Refresh leaves the accounts as they were", () => {
  for (const [lang, compact, text] of [["en", true, "Try refreshing again in 26 seconds."], ["zh-TW", true, "請在 26 秒後再重新整理。"], ["en", false, "Try refreshing again in 26 seconds."]] as const)
    it(`${lang}, compact=${compact}: within the wait, nothing opens; the wait is said once`, async () => {
      await mount(lang, compact, three()); const before = rows();
      await refreshAll(three({}, wait(26)));
      expect(all(".u-read-details")).toHaveLength(0); expect(all(".u-account-result")).toHaveLength(0);
      expect(shared()).toEqual([text]); expect(rows()).toBe(before);
    });
  it("says once that usage was updated, that it is unchanged, or that another refresh is running", async () => {
    await mount("en", true, three());
    await refreshAll(three({ metrics: [{ type: "percent", label: "Weekly", used: 77, windowMs: 168 * 3_600_000 }] })); expect(shared()).toEqual(["Usage updated."]);
    await refreshAll(three({ metrics: [{ type: "percent", label: "Weekly", used: 77, windowMs: 168 * 3_600_000 }] })); expect(shared()).toEqual(["Checked just now. Usage is unchanged."]);
    await refreshAll(three({}, { result: "busy" })); expect(shared()).toEqual(["Another refresh is in progress."]);
    expect(all(".u-read-details, .u-account-result")).toHaveLength(0);
  });
  it("some read, some still waiting: both, with the longest wait", async () => {
    await mount("en", true, three());
    await refreshAll([login(1, { metrics: [{ type: "percent", label: "Weekly", used: 50, windowMs: 168 * 3_600_000 }] }), login(2, {}, wait(9)), login(3, {}, wait(26))]);
    expect(shared()).toEqual(["Usage updated. Try refreshing again in 26 seconds."]); expect(all(".u-read-details")).toHaveLength(0);
  });
  it("never says both that usage was updated and that there is nothing new; Chinese sentences have no space between them", async () => {
    const newer = login(1, { metrics: [{ type: "percent", label: "Weekly", used: 50, windowMs: 168 * 3_600_000 }] }), over = { result: "waiting", reason: "cooldown", retryAt: iso(NOW - 1000) };
    await mount("zh-TW", true, three());
    await refreshAll([newer, login(2, {}, over), login(3)]); expect(shared()).toEqual(["用量已更新。"]);
    await refreshAll([login(1), login(2, {}, wait(9)), login(3)]); expect(shared()).toEqual(["用量已更新。請在 9 秒後再重新整理。"]);
    await refreshAll(three({}, over)); expect(shared()).toEqual(["這次未取得新用量。"]);
  });
  it("only the account that differs says so, with its details closed", async () => {
    await mount("en", true, three());
    await refreshAll([login(1), login(2, { status: "error", metrics: [], error: "Sign in again." }, { result: "failed", reason: "expired" }), login(3)]);
    expect(all(".u-read-details")).toHaveLength(1); expect(all(".u-read-details")[0].open).toBe(false);
    expect(all(".u-read-details")[0].textContent).toContain("Sign in again.");
  });
  it("is said in the footer's own status text, in a region that is there before it speaks (screen readers)", async () => {
    await mount("en", true, three()); const region = all(".u-foot .note .u-refresh-all")[0];
    expect([region.getAttribute("role"), region.textContent]).toEqual(["status", ""]); const idle = all(".u-foot .note")[0].textContent;
    await refreshAll(three({}, wait(26)));
    expect(all(".u-foot .note .u-refresh-all")[0]).toBe(region); expect(all(".u-foot .note")[0].textContent).toBe("Try refreshing again in 26 seconds."); expect(idle).toBe("Updated just now");
  });
  it("keeps the footer in view when it grows, but never pulls back someone who scrolled away", async () => {
    await mount("en", true, three()); const foot = all(".u-foot")[0], moved = vi.fn(); let top = 90;
    foot.closest = () => ({ getBoundingClientRect: () => ({ bottom: 100 }) }); foot.getBoundingClientRect = () => ({ top }); foot.scrollIntoView = moved;
    await refreshAll(three({}, wait(26))); expect(moved.mock.calls).toEqual([[{ block: "nearest" }]]);
    top = 140; await refreshAll(three({}, wait(20))); expect(shared()).toEqual(["Try refreshing again in 20 seconds."]); expect(moved).toHaveBeenCalledTimes(1);
  });
  it("the shared line goes after six seconds", async () => {
    await mount("en", true, three()); const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      await refreshAll(three({}, wait(26))); expect(shared()).toHaveLength(1);
      for (const [fn, ms] of timers.mock.calls) if (ms === 6000) (fn as () => void)();
      await settle(20); expect(shared()).toHaveLength(0);
    } finally { timers.mockRestore(); }
  });
  it("one account's own refresh still opens that account's result, and only that one", async () => {
    await mount("en", true, three());
    (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ providers: [login(1, {}, wait(26))], retryAfterSec: 26 }) });
    fire(all(".u-account-refresh")[0], "click"); await settle(20);
    expect(all(".u-read-details")).toHaveLength(1); expect(all(".u-read-details")[0].open).toBe(true); expect(shared()).toEqual([]);
  });
});
