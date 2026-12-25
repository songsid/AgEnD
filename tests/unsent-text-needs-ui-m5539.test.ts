/** M-5539: Needs you says what to do about text left in an agent's input box, also in a tab that still has the older app-needs.js in memory. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

// The older file has every export but doesn't know this item: it answers with the item's own detail, which is empty.
vi.mock("/assets/app-needs.js", async (original) => { const real = await original<any>(); return { ...real, configDetail: (item: any) => item.reason === "unsent_text" ? item.detail : real.configDetail(item) }; });
let p: AppPage, app: any, i18n: any, panel: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({}) });
  app = await import("/assets/app-store.js" as string); i18n = await import("/assets/app-i18n.js" as string); panel = await import("/ui/js/panel-needs.js" as string);
  (await import("/assets/app-nav.js" as string)).startRouter(p.window);
});
afterAll(async () => { await p.unmount(); p.restore(); delete (globalThis as any).fetch; });
it.each([["en", "Unsent text is blocking this agent's messages", "A restart would lose it."], ["zh-TW", "輸入框裡沒送出的文字擋住了這個 Agent 的訊息", "重新啟動會讓這段文字消失。"]])("%s: the title once, and what to do once", async (lang, title, step) => {
  await p.unmount(); i18n.setLang(lang);
  app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs: [{ id: "unsent-text:dev:1", type: "instance", instance: "dev", reason: "unsent_text", detail: "", since: Date.now() }] });
  await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:|1|${lang}` })); await settle(4);
  const text = p.root.textContent; for (const words of [title, step]) expect(text.split(words), words).toHaveLength(2);
});
