/** M-5468: Needs you says what to do about a shared agent that can take no Hub question, also in a tab that still has the older app-needs.js in memory. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

// The older file has every export but doesn't know this item: it answers with the item's own detail, which is empty.
vi.mock("/assets/app-needs.js", async (original) => { const real = await original<any>(); return { ...real, configDetail: (item: any) => item.hubShareBlocked ? item.detail : real.configDetail(item) }; });
let p: AppPage, app: any, i18n: any, panel: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({}) });
  app = await import("/assets/app-store.js" as string); i18n = await import("/assets/app-i18n.js" as string); panel = await import("/ui/js/panel-needs.js" as string);
  (await import("/assets/app-nav.js" as string)).startRouter(p.window);
});
afterAll(async () => { await p.unmount(); p.restore(); delete (globalThis as any).fetch; });
it.each([["en", "acp", "Change its execution mode to Terminal (tmux), or stop sharing it."], ["en", "windows", "Stop sharing it."], ["zh-TW", "acp", "請把執行模式改成「終端機（tmux）」，或停止分享。"], ["zh-TW", "windows", "請停止分享。"]])("%s, %s: the title and what to do", async (lang, why, step) => {
  expect((await import("/assets/app-needs.js" as string)).configDetail({ hubShareBlocked: why, detail: "" })).toBe("");
  await p.unmount(); i18n.setLang(lang);
  app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs: [{ id: "hub:share-blocked:notes", type: "hub", instance: "notes", reason: "hub_share_blocked", detail: "", hubShareBlocked: why, since: Date.now() }] });
  await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:|1|${lang}${why}` })); await settle(4);
  const text = p.root.textContent; expect(text).toContain(lang === "en" ? "Shared on the Hub, but can't take questions" : "已分享到 Hub，但收不到問題"); expect(text.split(step)).toHaveLength(2);
});
