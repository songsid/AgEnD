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

type Mod = any;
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
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; g.fetch = realFetch; delete g[Symbol.for("agend.codeWrap.on")]; });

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

describe("#5146 review: a send's outcome after the person left, the retry key, the session, and Wrap across Hub and Fleet", () => {
  /** The room page with POSTs to room-weekly held until `release(status)` (a status ≥ 400: refused; "lost": the Hub stores it, the answer is lost). */
  async function heldRoom() {
    const posts: any[] = [];
    let hold: ((how: number | "lost") => void) | null = null;
    const fx = createHubRoomsFixture();
    g.fetch = (url: string, init?: any) => {
      if (init?.method === "POST" && /\/hub\/v1\/rooms\/room-weekly\/messages$/.test(url)) {
        posts.push(JSON.parse(init.body));
        return new Promise((resolve, reject) => { hold = (how) => {
          if (how === "lost") { void fx.fetch(url, init).then(() => reject(new TypeError("Failed to fetch"))); return; }
          resolve({ ok: false, status: how, headers: new Headers(), json: async () => ({ error: "busy", code: "busy" }), text: async () => "" });
        }; });
      }
      return fx.fetch(url, init);
    };
    g.EventSource = fx.EventSource;
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1" } });
    pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
    i18n.setLang("en", { store: false });
    client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
    await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
    await until(() => pg.root.querySelector(".hub-room-page .hub-room-composer"));
    return { pg, fx, posts, release: (how: number | "lost") => { const r = hold!; hold = null; r(how); } };
  }
  const sendNow = (pg: AppPage) => fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");

  // Prism on #5159: the send lives in the room's outbox, not in the page — a refusal while away waits there as its bubble
  // (never written over a draft typed since); Retry from it is the same post.
  const outBubble = (pg: AppPage) => pg.root.querySelector(".hub-room-page .thread .msg.out") as any;
  it("room: refused after the person left — its bubble is waiting when the room is opened again; Retry is the same post; a draft typed meanwhile stays", async () => {
    const { pg, posts, release } = await heldRoom();
    await type(box(pg), "Refused while away");
    sendNow(pg);
    await until(() => posts.length === 1);
    await open(pg, "room-rd");                                          // left before the answer
    release(503); await settle(30);                                     // refused (busy) while away
    await open(pg, "room-weekly");
    await until(() => outBubble(pg)?.classList.contains("out-failed"));
    expect(outBubble(pg).textContent).toContain("Refused while away");
    expect(box(pg).value).toBe("");
    await type(box(pg), "Newer words");                                 // typed while the bubble waits
    fire(outBubble(pg).querySelector('[data-act="retryOut"]'), "click");
    await until(() => posts.length === 2);
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
    await open(pg, "room-rd");
    release(503); await settle(30);                                     // refused again, away again
    await open(pg, "room-weekly");
    await until(() => outBubble(pg)?.classList.contains("out-failed"));
    expect(box(pg).value).toBe("Newer words");                          // the draft is the person's: nothing written over it
  });

  it("room: an ambiguous send (stored, answer lost): the Hub's copy replaces the sending bubble — nothing comes back to retry, stored once (M-4396)", async () => {
    const { pg, fx, posts, release } = await heldRoom();
    await type(box(pg), "Stored but unanswered");
    sendNow(pg);
    await until(() => posts.length === 1);
    release("lost");
    const mine = () => [...pg.root.querySelectorAll(".hub-room-page .thread .msg")].filter((m: any) => m.textContent.includes("Stored but unanswered"));
    await until(() => mine().length === 1 && !pg.root.querySelector(".hub-room-page .thread .msg.out"));
    await open(pg, "room-rd"); await open(pg, "room-weekly");
    expect(box(pg).value).toBe("");
    expect(posts).toHaveLength(1);
    expect(fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.filter((m: any) => m.text === "Stored but unanswered")).toHaveLength(1);
  });

  it("one-to-one chat: refused after the person left — the question comes back; newer words win", async () => {
    const A = "aaaaaaaa-1111-4222-8333-444444444444", B = "bbbbbbbb-1111-4222-8333-555555555555";
    let hold: (() => void) | null = null, posted = 0;
    const rooms = [A, B].map((id, i) => ({ id, state: "active", exposureName: i ? "Design" : "Research", exposureState: "published", ownerName: "Olivia", features: [] }));
    const c = client.createHubWebClient({ fetchImpl: async (path: string, init?: any) => {
      if (init?.method === "POST" && path.includes(`/rooms/${A}/messages`)) { posted++; await new Promise<void>((r) => { hold = r; }); return { ok: false, status: 503, headers: new Headers(), json: async () => ({ code: "busy" }) }; }
      const room = rooms.find((r) => path.includes(r.id)) || rooms[0];
      const data = path === "/hub/v1/session" ? { signedIn: true, admin: false, csrf: "owned-fixture", displayName: "Asker", login: "asker", features: [] }
        : path === "/hub/v1/exposures" ? { mine: [], askable: [] } : path === "/hub/v1/rooms" ? { rooms } : path.includes("/messages") ? { entries: [], room } : { ok: true };
      return { ok: true, status: 200, headers: new Headers(), json: async () => data };
    } });
    client.setHubClient(c); hubPanel.resetHubSession(); i18n.setLang("en", { store: false });
    const mount = async (id: string) => {
      const p = page({ url: `https://hub.example.test/ui/hub?room=${id}`, storage: { agend_lang: "en", agend_tour_done: "1" } });
      mounted.push(p); p.document.body.setAttribute("data-hub", "hub");
      await p.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
      await until(() => p.root.querySelector(".hub-chat-main textarea"));
      return p;
    };
    const drop = async (p: AppPage) => { await p.unmount(); p.restore(); mounted.splice(mounted.indexOf(p), 1); };
    const ask = (p: AppPage) => p.root.querySelector(".hub-chat-main textarea") as any;
    const sendAsk = (p: AppPage) => fire(p.root.querySelector(`.hub-chat-main [aria-label="${i18n.t("hubChat.send")}"]`) as any, "click");
    let p = await mount(A);
    await type(ask(p), "Refused while away?");
    sendAsk(p); await until(() => posted === 1);
    await drop(p); p = await mount(B);                                  // left before the answer
    hold!(); await settle(30);
    await drop(p); p = await mount(A);
    expect(ask(p).value).toBe("Refused while away?");
    sendAsk(p); await until(() => posted === 2);
    await drop(p); p = await mount(A);
    await type(ask(p), "Newer question");
    hold!(); await settle(30);
    await drop(p); p = await mount(A);
    expect(ask(p).value).toBe("Newer question");
  });

  it("a real sign-out (the Hub answers 401) drops the drafts, and a send settled after it restores nothing", async () => {
    const A = "aaaaaaaa-1111-4222-8333-444444444444";
    let signedIn = true, hold: (() => void) | null = null;
    const rooms = [{ id: A, state: "active", exposureName: "Research", exposureState: "published", ownerName: "Olivia", features: [] }];
    const c = client.createHubWebClient({ fetchImpl: async (path: string, init?: any) => {
      if (init?.method === "POST" && path.includes("/messages")) { await new Promise<void>((r) => { hold = r; }); return { ok: false, status: 503, headers: new Headers(), json: async () => ({ code: "busy" }) }; }
      if (!signedIn && path !== "/hub/v1/session") return { ok: false, status: 401, headers: new Headers(), json: async () => ({ code: "signed-out" }) };
      const data = path === "/hub/v1/session" ? (signedIn ? { signedIn: true, admin: false, csrf: "owned-fixture", displayName: "Asker", login: "asker", features: [] } : { signedIn: false })
        : path === "/hub/v1/exposures" ? { mine: [], askable: [] } : path === "/hub/v1/rooms" ? { rooms } : path.includes("/messages") ? { entries: [], room: rooms[0] } : { ok: true };
      return { ok: true, status: 200, headers: new Headers(), json: async () => data };
    } });
    client.setHubClient(c); hubPanel.resetHubSession(); i18n.setLang("en", { store: false });
    const p = page({ url: `https://hub.example.test/ui/hub?room=${A}`, storage: { agend_lang: "en", agend_tour_done: "1" } });
    mounted.push(p); p.document.body.setAttribute("data-hub", "hub");
    await p.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
    await until(() => p.root.querySelector(".hub-chat-main textarea"));
    const ask = () => p.root.querySelector(".hub-chat-main textarea") as any;
    await type(ask(), "Kept draft");
    await type(ask(), "Typed, then sent");
    fire(p.root.querySelector(`.hub-chat-main [aria-label="${i18n.t("hubChat.send")}"]`) as any, "click");
    await until(() => hold !== null);
    signedIn = false;
    await c.rooms();                                                    // any read now answers 401: the session ends
    await settle(30);
    hold!(); await settle(30);                                          // the old session's send is refused after it ended
    expect(composer.hubDraft(`ask\nasker\nowned-fixture\n${A}`)).toBeNull();
  });

  it("Prism on #5159: back in the room before the refusal lands — the bubble shown there turns failed with its buttons; the box is left alone", async () => {
    const { pg, posts, release } = await heldRoom();
    await type(box(pg), "Back before the answer");
    sendNow(pg);
    await until(() => posts.length === 1);
    await open(pg, "room-rd"); await open(pg, "room-weekly");           // back, the answer still out: its bubble, still sending
    await until(() => outBubble(pg)?.classList.contains("out-sending"));
    expect(box(pg).value).toBe("");
    await type(box(pg), "edit");
    release(503);
    await until(() => outBubble(pg)?.classList.contains("out-failed"));
    expect(box(pg).value).toBe("edit");
    fire(outBubble(pg).querySelector('[data-act="retryOut"]'), "click"); // Retry: the same post's key
    await until(() => posts.length === 2);
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
    release(503); await settle(30);
  });

  it("#5146 review: one-to-one chat — back before the refusal lands: the view shown then gets the question", async () => {
    const A = "aaaaaaaa-1111-4222-8333-444444444444", B = "bbbbbbbb-1111-4222-8333-555555555555";
    let hold: (() => void) | null = null, posted = 0;
    const rooms = [A, B].map((id, i) => ({ id, state: "active", exposureName: i ? "Design" : "Research", exposureState: "published", ownerName: "Olivia", features: [] }));
    const c = client.createHubWebClient({ fetchImpl: async (path: string, init?: any) => {
      if (init?.method === "POST" && path.includes(`/rooms/${A}/messages`)) { posted++; await new Promise<void>((r) => { hold = r; }); return { ok: false, status: 503, headers: new Headers(), json: async () => ({ code: "busy" }) }; }
      const room = rooms.find((r) => path.includes(r.id)) || rooms[0];
      const data = path === "/hub/v1/session" ? { signedIn: true, admin: false, csrf: "owned-fixture", displayName: "Asker", login: "asker", features: [] }
        : path === "/hub/v1/exposures" ? { mine: [], askable: [] } : path === "/hub/v1/rooms" ? { rooms } : path.includes("/messages") ? { entries: [], room } : { ok: true };
      return { ok: true, status: 200, headers: new Headers(), json: async () => data };
    } });
    client.setHubClient(c); hubPanel.resetHubSession(); i18n.setLang("en", { store: false });
    const mount = async (id: string) => {
      const p = page({ url: `https://hub.example.test/ui/hub?room=${id}`, storage: { agend_lang: "en", agend_tour_done: "1" } });
      mounted.push(p); p.document.body.setAttribute("data-hub", "hub");
      await p.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "ask" } }));
      await until(() => p.root.querySelector(".hub-chat-main textarea"));
      return p;
    };
    const drop = async (p: AppPage) => { await p.unmount(); p.restore(); mounted.splice(mounted.indexOf(p), 1); };
    const ask = (p: AppPage) => p.root.querySelector(".hub-chat-main textarea") as any;
    let p = await mount(A);
    await type(ask(p), "Back before the answer?");
    fire(p.root.querySelector(`.hub-chat-main [aria-label="${i18n.t("hubChat.send")}"]`) as any, "click");
    await until(() => posted === 1);
    await drop(p); p = await mount(B); await drop(p); p = await mount(A);   // back, the answer still out
    expect(ask(p).value).toBe("");
    hold!();
    await until(() => ask(p).value === "Back before the answer?");
  });

  it("#5146 review + M-4396: a stored send with a file whose answer was lost: the Hub's copy stands, nothing comes back to send twice", async () => {
    const FILE_ID = "aaaaaaaa-0000-4000-8000-0000000000f1";
    const posts: any[] = [];
    let lose = true;
    const fx = createHubRoomsFixture();
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body, text: async () => JSON.stringify(body) });
    g.fetch = async (url: string, init?: any) => {
      const path = String(url).replace(/^https?:\/\/[^/]+/, "");
      if (path === "/hub/v1/rooms/room-weekly/files" && init?.method === "POST") return json(200, { file: { id: FILE_ID, name: "plan.png", size: 1024, mime: "image/png", url: `/hub/v1/rooms/room-weekly/files/${FILE_ID}` } });
      if (path === "/hub/v1/rooms/room-weekly/messages" && init?.method === "POST") {
        posts.push(JSON.parse(init.body));
        if (lose) { lose = false; await fx.fetch(url, init); throw new TypeError("Failed to fetch"); }   // stored; the answer lost
      }
      const res: any = await fx.fetch(url, init);
      if (path === "/hub/v1/rooms/room-weekly" && (!init?.method || init.method === "GET")) { const body = await res.json(); return json(res.status, { ...body, room: { ...body.room, features: ["attachments-v1"] } }); }
      return res;
    };
    g.EventSource = fx.EventSource;
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1" } });
    pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
    client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
    await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
    await until(() => pg.root.querySelector(".hub-room-page #msgIn"));
    const input = pg.root.querySelector('.hub-room-page input[type="file"]') as any;
    Object.defineProperty(input, "files", { value: [new File([new Uint8Array(1024)], "plan.png", { type: "image/png" })], configurable: true });
    fire(input, "change");
    await until(() => [...pg.root.querySelectorAll(".hub-room-page .hub-pending-files .file-chip")].some((c: any) => c.getAttribute("data-state") === "ready"));
    await type(box(pg), "See the plan");
    sendNow(pg);
    // M-4396: stored, its answer lost — the Hub's copy (with its file) replaces the sending bubble; nothing to retry.
    await until(() => posts.length === 1 && !pg.root.querySelector(".hub-room-page .thread .msg.out"));
    expect(posts[0]).toMatchObject({ text: "See the plan", files: [FILE_ID] });
    await open(pg, "room-rd"); await open(pg, "room-weekly");
    expect(box(pg).value).toBe("");
    expect(posts).toHaveLength(1);
  });

  it("#5146 review: Wrap turns over on each press even when this browser refuses to store it", async () => {
    const fleet = await import("/ui/js/panel-chat.js") as Mod;
    const { pg } = await hubAt("room-weekly", {}, (fx) => {
      const room = fx.rooms.find((r: any) => r.id === "room-weekly"); const last = room.messages[room.messages.length - 1];
      room.messages.push({ ...last, id: "msg-code-3", at: last.at + 1000, text: "```\nsample code\n```", mentions: [] });
    });
    await until(() => pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']"));
    const thread = () => pg.root.querySelector(".hub-room-page .thread") as any;
    const real = g.localStorage.setItem;
    g.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    try {
      const was = thread().classList.contains("wrap-code");
      fire(pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']") as any, "click");
      expect(thread().classList.contains("wrap-code")).toBe(!was);
      fire(pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']") as any, "click");
      expect(thread().classList.contains("wrap-code")).toBe(was);
      fleet.toggleWrap(); expect(thread().classList.contains("wrap-code")).toBe(!was);   // the Fleet's press, the same page state
      fleet.toggleWrap(); expect(thread().classList.contains("wrap-code")).toBe(was);
    } finally { g.localStorage.setItem = real; }
  });

  it("Wrap: Hub → Fleet and Fleet → Hub — each toggle reads the stored choice and the other side follows at once", async () => {
    const fleet = await import("/ui/js/panel-chat.js") as Mod;
    const { pg } = await hubAt("room-weekly", {}, (fx) => {
      const room = fx.rooms.find((r: any) => r.id === "room-weekly"); const last = room.messages[room.messages.length - 1];
      room.messages.push({ ...last, id: "msg-code-2", at: last.at + 1000, text: "```\nsample code\n```", mentions: [] });
    });
    await until(() => pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']"));
    const thread = () => pg.root.querySelector(".hub-room-page .thread") as any;
    const fleetSeen: boolean[] = []; const fleetPanel = (v: boolean) => fleetSeen.push(v);   // a mounted Fleet chat's own listener
    g[Symbol.for("agend.codeWrap")].add(fleetPanel);
    try {
      g[Symbol.for("agend.codeWrap.on")] = false;
      // Fleet → Hub: the Fleet chat's Wrap; the open Hub thread wraps at once.
      fleet.toggleWrap();
      expect([g.localStorage.getItem("agend_code_wrap"), thread().classList.contains("wrap-code"), fleetSeen]).toEqual(["1", true, [true]]);
      // Hub → Fleet: the Hub's Wrap reads the page's "on" (not a value it loaded before) and turns it off; the Fleet follows.
      fire(pg.root.querySelector(".hub-room-page .codeblock [data-act='toggleWrap']") as any, "click");
      expect([g.localStorage.getItem("agend_code_wrap"), thread().classList.contains("wrap-code"), fleetSeen]).toEqual(["0", false, [true, false]]);
      // And the Fleet's next Wrap reads the Hub's "off": on again.
      fleet.toggleWrap();
      expect([g.localStorage.getItem("agend_code_wrap"), thread().classList.contains("wrap-code")]).toEqual(["1", true]);
    } finally { g[Symbol.for("agend.codeWrap")].delete(fleetPanel); }
  });
});

describe("M-4461 inactive rooms and delayed sends", () => {
  it("clearing rooms releases their keys without evicting unsent drafts or a pending send", () => {
    composer.forgetHubDrafts();
    const epoch = composer.hubDraftEpoch(), key = "room\nann\nsession\npending";
    composer.keepHubDraft(key, { text: "pending" });
    composer.keepHubDraft(key, null);
    const pending = composer.hubDraftVersion(key);
    // Inspect only the maps that actually saw these room keys. No production test API.
    const maps = new Set<Map<string, unknown>>(), original = Map.prototype.set;
    try {
      Map.prototype.set = function(this: Map<string, unknown>, k: any, v: any) {
        if (typeof k === "string" && k.startsWith("room\nann\nsession\nchurn")) maps.add(this);
        return original.call(this, k, v);
      } as typeof original;
      for (let i = 0; i < 1000; i++) {
        const room = "room\nann\nsession\nchurn" + i;
        composer.keepHubDraft(room, { text: "message " + i });
        if (i % 10 !== 0) composer.keepHubDraft(room, null);
      }
    } finally { Map.prototype.set = original; }
    expect(maps.size).toBeGreaterThan(0);
    for (const map of maps) expect([...map.keys()].filter(k => k.includes("\nchurn"))).toHaveLength(100);
    expect(composer.restoreHubDraft(key, { text: "pending" }, pending, epoch)).toBe(true);
    composer.hubDraftsSessionChanged("ann\nsession", null);
    composer.hubDraftsSessionChanged(null, "ann\nnew");
    for (let i = 0; i < 1000; i += 10) expect(composer.hubDraft("room\nann\nnew\nchurn" + i)?.text).toBe("message " + i);
    composer.forgetHubDrafts();
  });
  it("a late failure cannot restore after type-clear, settlement, another send or sign-out", () => {
    composer.forgetHubDrafts();
    const key = "ask\nann\nsession\nroom", epoch = composer.hubDraftEpoch();
    const start = () => {
      composer.keepHubDraft(key, { text: "words" });
      composer.keepHubDraft(key, null);
      return composer.hubDraftVersion(key);
    };
    const restore = (token: unknown) => composer.restoreHubDraft(key, { text: "old" }, token, epoch);
    const old = start();
    composer.keepHubDraft(key, { text: "new" });
    composer.keepHubDraft(key, null);
    expect(restore(old)).toBe(false);
    const done = start();
    composer.finishHubDraftSend(key, done);
    expect(restore(done)).toBe(false);
    const first = start(), second = start();
    composer.finishHubDraftSend(key, first);
    expect(restore(first)).toBe(false);
    expect(restore(second)).toBe(true);
    const expired = start();
    composer.forgetHubDrafts();
    expect(restore(expired)).toBe(false);
  });
});
