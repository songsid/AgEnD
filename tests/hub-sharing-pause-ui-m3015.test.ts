import { afterEach, beforeAll, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let clients: any, panel: any, words: any, chats: any;
const mounted: AppPage[] = [], id = "aaaaaaaa-1111-4222-8333-444444444444", roomId = "bbbbbbbb-1111-4222-8333-444444444444";
beforeAll(async () => {
  const p = page(); clients = await import("/ui/js/hub-client.js"); panel = await import("/ui/js/panel-hub.js");
  words = await import("/assets/app-i18n.js"); chats = await import("/ui/js/hub-chat-store.js"); p.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } clients.setHubClient(null); panel.resetHubSession(); words.setLang("en", { store: false }); });
const until = async (f: () => unknown) => { for (let n = 0; n < 100 && !f(); n++) await settle(5); expect(f()).toBeTruthy(); };
async function mount({ state = "published", mark = true, clientMark = true, lang = "en", asker = false, kind = "fleet", rooms = false, granted = true, nestedGroup = false } = {}) {
  let current = state, epoch = 4; const calls: any[] = [];
  const grant = { id: "grant-fixture", subjectName: "Alex Chen", subjectLogin: "alex", expiresAt: Date.now() + 86_400_000, revision: 1, subject: nestedGroup ? { kind: "group", includeNested: true } : { kind: "person" } };
  const room = () => ({ id: roomId, state: "active", exposureName: "Research", exposureState: current, ownerName: "Olivia", features: [], grantExpiresAt: grant.expiresAt });
  const c = clients.createHubWebClient({ fetchImpl: async (path: string, options: any) => {
    const body = options.body ? JSON.parse(options.body) : undefined; calls.push({ path, method: options.method, body });
    if (path.endsWith("/sharing")) { current = body.paused ? "paused" : "published"; epoch++; }
    const data = path === "/hub/v1/session" ? { signedIn: true, admin: false, csrf: "owned-fixture", displayName: "Owner", login: "owner", features: mark ? ["sharing-pause-v1"] : [] }
      : path === "/hub/v1/exposures" ? { mine: [{ id, displayName: "Research", revision: 3, sharingEpoch: epoch, state: current, grants: granted ? [grant] : [], ...(kind === "personal" ? { kind } : {}) }], askable: [] }
      : path === "/hub/v1/rooms" ? { rooms: [room()] } : path.includes("/messages") ? { entries: [], room: room() }
      : path.endsWith("/activity") ? { activity: [] } : { ok: true, pairings: [] };
    return { ok: true, status: 200, headers: new Headers(), json: async () => data };
  } }); c.sharingPauseV1 = clientMark;
  if (rooms) { c.roomsLive = () => true; c.agentRooms = async () => ({ ok: true, rooms: [{ id: roomId, name: "Ops", kind: "group", members: [] }] }); } clients.setHubClient(c); panel.resetHubSession(); words.setLang(lang, { store: false });
  const p = page({ url: `https://hub.example.test/ui/hub${asker ? `?room=${roomId}` : `/exposures?agent=${id}`}`, storage: { agend_lang: lang, agend_tour_done: "1" } }); mounted.push(p);
  p.document.body.setAttribute("data-hub", "hub");
  await p.mount(h(panel.HubPanel, { route: { panel: "hub", tab: asker ? "ask" : "exposures" } }));
  await until(() => p.root.querySelector(asker ? ".hub-chat-main" : ".hub-owner .card"));
  return { p, c, calls, grant };
}
const button = (p: AppPage, text: string) => [...p.root.querySelectorAll("button")].find(b => b.textContent === text) as any;
it.each(["en", "zh-TW"])("pause/resume is distinct from permanent Stop sharing and sends the exact shown epoch (%s)", async lang => {
  const { p, calls } = await mount({ lang });
  const pause = lang === "en" ? "Pause sharing" : "暫停分享", resume = lang === "en" ? "Resume sharing" : "繼續分享";
  expect(button(p, "Stop sharing…") || button(p, "停止分享…")).toBeTruthy();
  expect(p.root.textContent).toContain(lang === "en" ? "expiry dates keep running" : "到期時間照常計算");
  expect(p.root.textContent).toContain(lang === "en" ? "may still start within a few seconds" : "可能仍會在幾秒內開始處理");
  fire(button(p, pause), "click"); await until(() => button(p, resume));
  expect(p.root.textContent).toContain("Alex Chen"); expect(p.root.querySelector(".hub-danger")).not.toBeNull();
  fire(button(p, resume), "click"); await until(() => button(p, pause));
  expect(calls.filter(c => c.path.endsWith("/sharing")).map(c => c.body)).toEqual([
    { revision: 3, sharingEpoch: 4, paused: true }, { revision: 3, sharingEpoch: 5, paused: false },
  ]);
});
it.each([{ mark: false, clientMark: true }, { mark: true, clientMark: false }])("retained client/server controls never advertise a false resumable action (%j)", async options => {
  const { p } = await mount(options); expect(p.root.querySelector(".hub-sharing-control")).toBeNull();
  expect(p.root.querySelector(".hub-danger")).not.toBeNull();
});
it("permanently stopped agents have no Resume action", async () => {
  const { p } = await mount({ state: "frozen" }); expect(p.root.querySelector(".hub-sharing-control")).toBeNull();
  expect(p.root.textContent).toContain("Sharing stopped on the Hub");
});
it.each(["en", "zh-TW"])("a paused asker sees paused rather than denied, with no enabled Send (%s)", async lang => {
  const { p } = await mount({ state: "paused", asker: true, lang });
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
// M-4056: after Stop sharing, the kept list is who could ask before, not who may ask now; pause and sharing keep it current.
const heads = (p: AppPage) => [...p.root.querySelectorAll(".hub-owner .card h3")].map((e: any) => e.textContent);
it.each(["en", "zh-TW"])("a stopped share labels its kept list as past access, with no expiry or revoke (%s)", async lang => {
  const { p } = await mount({ state: "frozen", lang });
  const en = lang === "en";
  expect(heads(p)).toContain(en ? "Could ask before sharing stopped" : "停止分享前可以提問的人");
  expect(heads(p)).not.toContain(en ? "Who may ask" : "可以提問的人");
  const card = p.root.querySelector(".hub-past-access") as any;
  expect(card.textContent).toContain(en ? "none of these people can ask it now" : "現在都不能向它提問");
  expect(p.root.textContent).not.toMatch(/hubPastAccess\.|pastAccess/);                           // never a raw key
  expect(card.textContent).toContain("Alex Chen");
  expect(card.textContent).not.toMatch(en ? /until |days? left/ : /到 \d|還有/);
  expect(card.querySelector("[aria-haspopup], .menu-btn, button")).toBeNull();
});
it.each(["published", "paused"])("a %s share keeps Who may ask current, with its expiry and revoke", async state => {
  const { p } = await mount({ state });
  expect(heads(p)).toContain("Who may ask"); expect(p.root.querySelector(".hub-past-access")).toBeNull();
  const card = [...p.root.querySelectorAll(".hub-owner .card")].find((c: any) => c.querySelector("h3")?.textContent === "Who may ask") as any;
  expect(card.textContent).toContain("until "); expect(card.querySelector("[aria-haspopup]")).not.toBeNull();
});
it.each(["en", "zh-TW"])("past access keeps the nested AD group label without offering revoke (%s)", async lang => {
  const { p } = await mount({ state: "frozen", lang, nestedGroup: true });
  const card = p.root.querySelector(".hub-past-access")!;
  expect(card.querySelector(".tag")?.textContent).toBe(lang === "en" ? "AD group, including nested groups" : "AD 群組（包含子群組）");
  expect(card.querySelector("[aria-haspopup], .menu-btn, button")).toBeNull();
});
const drop = async () => { for (const p of mounted.splice(0).reverse()) { await p.unmount(); p.restore(); } };
// Prism on #4707: a stopped page claims no current access anywhere: not the head's "1 may ask", not the rooms' @ note.
it.each(["en", "zh-TW"])("a stopped agent in a room says no one can ask it now, in the head and the card (%s)", async lang => {
  const { p } = await mount({ state: "frozen", lang, rooms: true });
  const en = lang === "en";
  await until(() => p.root.querySelector(".hub-past-access"));
  for (let n = 0; n < 20; n++) await settle(5);                                               // the rooms read lands
  const text = p.root.textContent;
  expect(text).toContain(en ? "No one can ask it now" : "現在沒有人能向它提問");
  expect(text).not.toContain(en ? "1 may ask" : "1 人可以提問");
  expect(text).not.toContain(words.t("hubRoom.roomsCanAskIt"));
  await drop();
  const live = await mount({ state: "published", lang, rooms: true });                    // control: a shared one still says both
  for (let n = 0; n < 20; n++) await settle(5);
  expect(live.p.root.textContent).toContain(en ? "1 may ask" : "1 人可以提問");
  expect(live.p.root.textContent).toContain(words.t("hubRoom.roomsCanAskIt"));
});
it("a stopped personal agent's past-access note sends its owner to no Fleet", async () => {
  for (const lang of ["en", "zh-TW"]) {
    const { p } = await mount({ state: "frozen", lang, kind: "personal" });
    const card = p.root.querySelector(".hub-past-access") as any;
    expect(card.textContent).toContain(lang === "en" ? "share it again and allow them again" : "請重新分享並重新允許他們");
    expect(card.textContent).not.toMatch(/fleet/i);
    await drop();
  }
});
it("a stopped agent with no one kept, in a room, says no one can ask it now instead of who may ask one-to-one", async () => {
  const { p } = await mount({ state: "frozen", rooms: true, granted: false });
  for (let n = 0; n < 20; n++) await settle(5);
  const card = [...p.root.querySelectorAll(".hub-owner .card")].find((c: any) => c.querySelector("h3")?.textContent === "Who may ask") as any;
  expect(card.textContent).toContain("No one can ask it now");
  expect(p.root.textContent).not.toContain(words.t("hubRoom.agentNoOneToOne"));
  expect(p.root.textContent).not.toContain(words.t("hubRoom.roomsCanAskIt"));
});
// M-4069: the expiry on the owner's Who may ask list: a zh-TW page shows a zh-TW date (not the browser's English one),
// and the bracket group 「（還有 N 天）」 never wraps inside; en keeps its words.
it.each(["en", "zh-TW"])("the Who may ask expiry: a date in the page's language, its bracket group on one line (%s)", async lang => {
  const { p, grant } = await mount({ lang });
  const en = lang === "en";
  const note = [...p.root.querySelectorAll(".hub-row-text .note")].find((n: any) => n.querySelector(".hub-nowrap")) as any;
  expect(note).toBeTruthy();
  const group = note.querySelector(".hub-nowrap");
  expect(group.textContent).toBe(en ? "(1 day left)" : "（還有 1 天）");
  // en follows the browser's own date style (unchanged): whatever the host's default locale formats (Prism #4771).
  const browserDate = new Date(grant.expiresAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  if (en) expect(note.textContent).toBe(`alex · until ${browserDate} (1 day left)`);
  else expect(note.textContent).toMatch(/^alex · 到 \d{4}年\d{1,2}月\d{1,2}日（還有 1 天）$/);
  expect(note.textContent).not.toMatch(/\u0001/);
});
