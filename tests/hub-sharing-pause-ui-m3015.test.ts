import { afterEach, beforeAll, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
let clients: any, panel: any, words: any, chats: any;
const mounted: AppPage[] = [], roomId = "bbbbbbbb-1111-4222-8333-444444444444";
beforeAll(async () => {
  const p = page(); clients = await import("/ui/js/hub-client.js"); panel = await import("/ui/js/panel-hub.js");
  words = await import("/assets/app-i18n.js"); chats = await import("/ui/js/hub-chat-store.js"); p.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } clients.setHubClient(null); panel.resetHubSession(); words.setLang("en", { store: false }); });
const until = async (f: () => unknown) => { for (let n = 0; n < 100 && !f(); n++) await settle(5); expect(f()).toBeTruthy(); };
async function mountPausedChat(lang: string) {
  const room = { id: roomId, state: "active", exposureName: "Research", exposureState: "paused", ownerName: "Olivia", features: [] };
  const c = clients.createHubWebClient({ fetchImpl: async (path: string) => {
    const data = path === "/hub/v1/session" ? { signedIn: true, admin: false, csrf: "owned-fixture", displayName: "Asker", login: "asker", features: ["sharing-pause-v1"] }
      : path === "/hub/v1/exposures" ? { mine: [], askable: [] }
      : path === "/hub/v1/rooms" ? { rooms: [room] } : path.includes("/messages") ? { entries: [], room }
      : { ok: true };
    return { ok: true, status: 200, headers: new Headers(), json: async () => data };
  } });
  clients.setHubClient(c);
  panel.resetHubSession();
  words.setLang(lang, { store: false });
  const p = page({ url: `https://hub.example.test/ui/hub?room=${roomId}`, storage: { agend_lang: lang, agend_tour_done: "1" } });
  mounted.push(p);
  p.document.body.setAttribute("data-hub", "hub");
  await p.mount(h(panel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
  await until(() => p.root.querySelector(".hub-chat-main"));
  return p;
}
it.each(["en", "zh-TW"])("a paused asker sees paused rather than denied, with no enabled Send (%s)", async lang => {
  const p = await mountPausedChat(lang);
  expect(p.root.textContent).toContain(lang === "en" ? "The owner paused sharing Research" : "擁有者已暫停分享 Research");
  expect(p.root.textContent).not.toContain(lang === "en" ? "permission ended" : "權限已結束");
  const send = p.root.querySelector(`[aria-label="${words.t("hubChat.send")}"]`);
  expect(send?.hasAttribute("disabled")).toBe(true);
});
it("a stale-tab question refused by pause does not close the conversation or discard its draft", async () => {
  const timers = { setTimeout() { return 1; }, clearTimeout() {} };
  const c = { read: async () => ({ ok: true, entries: [] }), ask: async () => ({ ok: false, code: "sharing-paused" }) };
  const s = chats.createHubChatStore({ id: roomId, exposureState: "published", features: [] }, { client: c, timers, doc: null });
  try { expect((await s.send("kept by composer")).code).toBe("sharing-paused"); expect(s.closed()).toBe(false); expect(s.accessDenied()).toBe(false); expect(s.room().exposureState).toBe("paused"); }
  finally { s.stop(); }
});
it("keeps a learned pause through an older published history response, then accepts a fresh resumed read", async () => {
  let finish!: (response: any) => void, scheduled: (() => void) | undefined, delay: number | undefined;
  const timers = { setTimeout(fn: () => void, ms: number) { scheduled = fn; delay = ms; return 1; }, clearTimeout() { scheduled = undefined; } };
  const c = { read: () => new Promise(r => { finish = r; }), ask: async () => ({ ok: false, code: "sharing-paused" }) };
  const s = chats.createHubChatStore({ id: roomId, exposureState: "published", features: [] }, { client: c, timers, doc: null });
  try {
    await s.send("kept by composer"); expect(s.room().exposureState).toBe("paused");
    // The immediate refresh fires while history is still in flight; it must not lose the retry.
    scheduled!();
    finish({ ok: true, entries: [], room: { exposureState: "published" } }); await settle(5);
    expect(s.room().exposureState).toBe("paused"); expect(s.closed()).toBe(false);
    expect(delay).toBe(0); scheduled!();
    finish({ ok: true, entries: [], room: { exposureState: "published" } }); await settle(5);
    expect(s.room().exposureState).toBe("published"); expect(delay).toBe(chats.POLL_MS);
  } finally { s.stop(); }
});
