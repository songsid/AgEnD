/**
 * M-4394 (Hub chat H1, from M-4391 G1/G2), on the real room page over the rooms fixture:
 *  - a room's draft (its text, the message it replies to, the mentions bound in it) stays when another room is opened,
 *    comes back with the room, never shows in another room, and is gone after a successful send — the Fleet chat's
 *    drafts (chat-store.js), for the page's life;
 *  - Wrap on a code block wraps the thread's code, as the Fleet chat's does, and the choice (this browser's
 *    `agend_code_wrap`, the Fleet's own key) holds for the next thread and after a reload.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any, composer: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(!!fn()).toBe(true); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  composer = await import("/ui/js/hub-room-composer.js");
  pg.restore();
});
const realES = g.EventSource, realFetch = g.fetch;
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; g.fetch = realFetch; });

async function hubAt(roomId: string, storage: Record<string, string> = {}, setup?: (fx: any) => void) {
  const fx = createHubRoomsFixture();
  setup?.(fx);
  g.fetch = (url: string, init?: any) => fx.fetch(url, init);
  g.EventSource = fx.EventSource;
  const pg = page({ url: `http://127.0.0.1:19280/ui/hub?room=${roomId}`, storage: { agend_tour_done: "1", ...storage } });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector(".hub-room-page .hub-room-composer"));
  return { pg, fx };
}
const box = (pg: AppPage) => pg.root.querySelector(".hub-room-page #msgIn, .hub-room-page textarea") as any;
const type = async (el: any, text: string) => { el.value = text; el.selectionStart = text.length; fire(el, "input"); await settle(5); };
const open = async (pg: AppPage, roomId: string) => {
  router.navigate(`/ui/hub?room=${roomId}`);
  await until(() => pg.root.querySelector(`.hub-room-page`) && box(pg));
  await settle(20);
};

describe("M-4394 a room's draft stays with the room", () => {
  it("typed in room A with a reply, room B opened and back: the text and the reply are there; B never shows A's", async () => {
    const { pg } = await hubAt("room-weekly");
    await until(() => pg.root.querySelector(".hub-room-page .msg [data-act='reply']"));
    await type(box(pg), "Draft for the weekly room");
    fire(pg.root.querySelector(".hub-room-page .msg [data-act='reply']") as any, "click");
    await until(() => pg.root.querySelector(".hub-room-page .reply-bar"));
    const replying = pg.root.querySelector(".hub-room-page .reply-bar .reply-text")!.textContent;
    await open(pg, "room-rd");
    expect(box(pg).value).toBe("");                                      // another room: its own (empty) box
    expect(pg.root.querySelector(".hub-room-page .reply-bar")).toBeNull();
    await type(box(pg), "Something else for R&D");
    await open(pg, "room-weekly");
    expect(box(pg).value).toBe("Draft for the weekly room");
    await until(() => pg.root.querySelector(".hub-room-page .reply-bar"));
    expect(pg.root.querySelector(".hub-room-page .reply-bar .reply-text")!.textContent).toBe(replying);
    await open(pg, "room-rd");
    expect(box(pg).value).toBe("Something else for R&D");
  });

  it("a successful send empties the room's draft: the room opened again shows an empty box", async () => {
    const { pg, fx } = await hubAt("room-rd");
    await type(box(pg), "Sent once");
    fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
    await until(() => [...pg.root.querySelectorAll(".hub-room-page .msg")].some((m: any) => m.textContent.includes("Sent once")));
    // Sent: the Hub stored it (a refusal would put the words back in the box, and keep them as the draft).
    await until(() => fx.rooms.find((r: any) => r.id === "room-rd")!.messages.some((m: any) => m.text === "Sent once"));
    await until(() => box(pg).value === "" && !pg.root.querySelector(".hub-room-page p.err"));
    await open(pg, "room-weekly");
    await open(pg, "room-rd");
    expect(box(pg).value).toBe("");
  });

  it("the draft store: a key's own draft, nothing for another key, and an empty draft is none", () => {
    composer.keepHubDraft("room\nme\nA", { text: "hi", bindings: [{ name: "x", id: "1", start: 0 }], reply: null });
    expect(composer.hubDraft("room\nme\nA")?.text).toBe("hi");
    expect(composer.hubDraft("room\nme\nB")).toBeNull();
    expect(composer.hubDraft("room\nsomeone-else\nA")).toBeNull();      // another account on the same page
    composer.keepHubDraft("room\nme\nA", { text: "", bindings: [], reply: null });
    expect(composer.hubDraft("room\nme\nA")).toBeNull();
    expect(composer.hubDraft("")).toBeNull();
  });
});

describe("M-4394 Wrap on a Hub code block", () => {
  const withCode = (fx: any) => {
    const room = fx.rooms.find((r: any) => r.id === "room-weekly");
    const last = room.messages[room.messages.length - 1];
    room.messages.push({ ...last, id: "msg-code-1", at: last.at + 1000, text: "Run this:\n\n```\nnpm run build -- --a-very-long-flag-that-would-scroll-sideways\n```", mentions: [] });
  };
  it("wraps the thread's code and is remembered (this browser's agend_code_wrap); a reload starts wrapped", async () => {
    const { pg } = await hubAt("room-weekly", {}, withCode);
    await until(() => pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']"));
    const thread = () => pg.root.querySelector(".hub-room-page .thread") as any;
    expect(thread().classList.contains("wrap-code")).toBe(false);
    fire(pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']") as any, "click");
    await settle(5);
    expect(thread().classList.contains("wrap-code")).toBe(true);
    expect(g.localStorage.getItem("agend_code_wrap")).toBe("1");
    await open(pg, "room-rd");                                          // another thread follows the choice
    expect(thread().classList.contains("wrap-code")).toBe(true);
    await open(pg, "room-weekly");
    fire(pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']") as any, "click");
    await settle(5);
    expect(thread().classList.contains("wrap-code")).toBe(false);
    expect(g.localStorage.getItem("agend_code_wrap")).toBe("0");
  });
});

describe("M-4394 an ask chat's question stays with its chat", () => {
  const A = "aaaaaaaa-1111-4222-8333-444444444444", B = "bbbbbbbb-1111-4222-8333-555555555555";
  async function askChat(roomId: string, fresh = true) {
    const rooms = [A, B].map((id, i) => ({ id, state: "active", exposureName: i ? "Design" : "Research", exposureState: "published", ownerName: "Olivia", features: [] }));
    const c = client.createHubWebClient({ fetchImpl: async (path: string) => {
      const room = rooms.find((r) => path.includes(r.id)) || rooms[0];
      const data = path === "/hub/v1/session" ? { signedIn: true, admin: false, csrf: "owned-fixture", displayName: "Asker", login: "asker", features: [] }
        : path === "/hub/v1/exposures" ? { mine: [], askable: [] }
        : path === "/hub/v1/rooms" ? { rooms } : path.includes("/messages") ? { entries: [], room } : { ok: true };
      return { ok: true, status: 200, headers: new Headers(), json: async () => data };
    } });
    client.setHubClient(c); if (fresh) hubPanel.resetHubSession(); i18n.setLang("en", { store: false });
    const p = page({ url: `https://hub.example.test/ui/hub?room=${roomId}`, storage: { agend_lang: "en", agend_tour_done: "1" } });
    mounted.push(p); p.document.body.setAttribute("data-hub", "hub");
    await p.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
    await until(() => p.root.querySelector(".hub-chat-main textarea"));
    return p;
  }
  const askBox = (p: AppPage) => p.root.querySelector(".hub-chat-main textarea") as any;
  it("typed in one ask chat, another opened and back: the question is there; the other chat's box is its own", async () => {
    let p = await askChat(A);
    await type(askBox(p), "What changed in the Q3 numbers?");
    await p.unmount(); p.restore(); mounted.splice(mounted.indexOf(p), 1);
    p = await askChat(B, false);                                       // the same page and session: another chat opened
    expect(askBox(p).value).toBe("");
    await p.unmount(); p.restore(); mounted.splice(mounted.indexOf(p), 1);
    p = await askChat(A, false);
    expect(askBox(p).value).toBe("What changed in the Q3 numbers?");
  });
  it("a Hub session reset (signed out, another account) drops every draft", () => {
    composer.keepHubDraft("ask\nasker\nX", { text: "kept until the session ends" });
    hubPanel.resetHubSession();
    expect(composer.hubDraft("ask\nasker\nX")).toBeNull();
  });
});
