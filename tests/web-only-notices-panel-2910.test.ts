/**
 * #2910 D2 / #2925 review P3-1: the Notices panel marks what it shows as read — on open, as one arrives, and when its
 * tab is shown again after one arrived while hidden. The real panel in the mini DOM; the seen POST captured.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { MiniEvent } from "./helpers/mini-dom.js";

let p: AppPage, app: any, N: any;
const posted: number[] = [];
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/notices", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = async (url: string, o: any = {}) => {
    if (url === "/ui/notices/seen") { const id = JSON.parse(o.body).id; posted.push(id); return { ok: true, json: async () => ({ seen: id, unread: 0 }) }; }
    return { ok: false, json: async () => ({}) };
  };
  app = await import("/assets/app-store.js" as string);
  N = await import("/ui/js/panel-notices.js" as string);
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => { await p.unmount(); posted.length = 0; (p.document as any).visibilityState = "visible"; });
const n = (id: number) => ({ id, at: Date.now(), kind: "fleet", text: `n${id}` });
const visibility = (state: string) => { (p.document as any).visibilityState = state; p.document.dispatchEvent(new MiniEvent("visibilitychange") as any); };

describe("#2925 review P3-1: shown → read, when the tab comes back too", () => {
  it("open: marks the newest; a hidden arrival waits, and is marked when the tab is shown again; after leaving, nothing", async () => {
    app.appStore.set({ notices: app.mergeNoticeList(null, { enabled: true, items: [n(2), n(1)], seen: 0 }), instances: [] });
    await p.mount(h(N.NoticesPanel, { navKey: "notices:|1|en" }));
    expect(posted).toEqual([2]);
    visibility("hidden");
    app.appStore.set({ notices: app.addNotice(app.appStore.get().notices, n(3)) });
    await settle();
    expect(posted).toEqual([2]);                                    // hidden: not read yet
    // One listener for the visit, however many notices came (not one more per render).
    expect((p.document as any).listenerCount("visibilitychange")).toBe(1);
    visibility("visible"); visibility("visible"); await settle();     // twice before the first mark is answered
    expect(posted).toEqual([2, 3]);                                 // …one mark
    await p.unmount();
    app.appStore.set({ notices: app.addNotice(app.appStore.get().notices, n(4)) });
    visibility("hidden"); visibility("visible"); await settle();
    expect(posted).toEqual([2, 3]);                                 // the panel is gone: its listener too
  });
});

// After the read marks above: what the page has marked is kept for the whole file.
describe("S-1502: only a notice about something wrong has the red alert icon", () => {
  it("a sign-in or an asked-for restart (tone info) is neutral; an error, and a notice from an older AgEnD, stay red", async () => {
    app.appStore.set({ notices: app.mergeNoticeList(null, { enabled: true, items: [{ ...n(8), tone: "info" }, n(7)], seen: 0 }), instances: [] });
    await p.mount(h(N.NoticesPanel, { navKey: "notices:|1|en" }));
    const rows = [...p.root.querySelectorAll("article")] as any[];
    expect(rows.map(r => String(r.getAttribute("class")).split(" ").includes("bad"))).toEqual([false, true]);
    // The live one, as it arrives, too.
    app.appStore.set({ notices: app.addNotice(app.appStore.get().notices, { ...n(9), tone: "info" }) });
    await settle();
    expect(String((p.root.querySelector("article") as any).getAttribute("class")).split(" ").includes("bad")).toBe(false);
  });
});

describe("S-1519: the page says what it holds, with or without a General", () => {
  it.each([["en", "News from this Fleet and its agents"], ["zh-TW", "這個 Fleet 和其中 Agent 的消息"]])("%s: the subtitle over a list, and the empty page, name no General", async (lang, subtitle) => {
    const { setLang } = await import("/assets/app-i18n.js" as string);
    setLang(lang, { store: false });
    try {
      app.appStore.set({ notices: app.mergeNoticeList(null, { enabled: true, items: [n(20)], seen: 20 }), instances: [] });
      await p.mount(h(N.NoticesPanel, { navKey: `notices:|1|${lang}` }));
      expect(p.root.querySelector(".notice-sub")!.textContent).toBe(subtitle);
      await p.unmount();
      app.appStore.set({ notices: { ...app.appStore.get().notices, items: [] } });
      await p.mount(h(N.NoticesPanel, { navKey: `notices:|2|${lang}` }));
      expect(p.root.querySelector(".notice-sub")).toBeNull();
      expect(p.root.textContent).toContain("Discord");
      expect(p.root.textContent).not.toMatch(/General/);
    } finally { setLang("en", { store: false }); }
  });
});
