/**
 * M-4522 (Neon Review on #5297): the message menu is installed once, with the first render's options. 「撤回這個問題」 must
 * still (a) send one withdraw while another is out — a second press from the menu does nothing — and (b) be worded in the
 * page's language of the moment, not of the first render. Real page: the Hub panel on the rooms fixture
 * (tests/support/hub-rooms-fixture.ts), whose 「@所有 Agent」 question of mine still has open answers.
 */
import { afterEach, beforeAll, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
const realES = g.EventSource;
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; });

async function room(lang: string) {
  const fx = createHubRoomsFixture(), realFetch = g.fetch, withdraws: string[] = [];
  let release: () => void = () => {};
  g.fetch = async (url: string, init?: any) => {
    const m = /\/hub\/v1\/rooms\/room-weekly\/messages\/([^/]+)\/withdraw$/.exec(String(url));
    if (m && init?.method === "POST") {
      withdraws.push(m[1]!);
      await new Promise<void>((done) => { release = done; });
      return new Response(JSON.stringify({ ok: true, withdrawn: 1 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return fx.fetch(url, init);
  };
  g.EventSource = fx.EventSource;
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang(lang, { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelectorAll(".hub-room-page .thread .msg").length > 5);
  const question = () => ([...pg.root.querySelectorAll(".hub-room-page .thread .msg.user")] as any[]).find((x) => x.textContent.includes("@所有 Agent"));
  const menu = () => { fire(question().querySelector(".body") ?? question(), "contextmenu", { clientX: 10, clientY: 10 });
    return ([...pg.document.querySelectorAll(".msg-menu [data-item]")] as any[]); };
  return { pg, withdraws, release: () => release(), question, menu, restore: () => { g.fetch = realFetch; } };
}

it("one withdraw at a time from the menu; the item is worded in the language of the moment", async () => {
  const r = await room("en");
  try {
    let item = r.menu().find((b) => b.dataset.item === "withdraw");
    expect(item?.textContent).toBe("Withdraw this question");
    fire(r.pg.document, "keydown", { key: "Escape" });
    // The language changes after the menu was installed: the item follows it.
    i18n.setLang("zh-TW", { store: false }); await settle(10);
    item = r.menu().find((b) => b.dataset.item === "withdraw");
    expect(item?.textContent).toBe("撤回這個問題");
    fire(item, "click"); await settle(10);
    expect(r.withdraws).toHaveLength(1);
    // While that one is out, a second press from the menu sends nothing more.
    const again = r.menu().find((b) => b.dataset.item === "withdraw");
    if (again) { fire(again, "click"); await settle(10); }
    expect(r.withdraws).toHaveLength(1);
    r.release(); await settle(20);
    // Withdrawn: the question has no Withdraw item any more.
    expect(r.menu().map((b) => b.dataset.item)).not.toContain("withdraw");
  } finally { r.restore(); }
});
