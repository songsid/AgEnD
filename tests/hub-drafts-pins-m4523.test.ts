/**
 * M-4523 (Lumen's Hub walk, M-4431 items 5, 7, 12, 13), on the real room page over the rooms fixture:
 *  - item 5: a room's ready files stay with its draft when another room is opened, and go with its next send; a reload
 *    can't carry a file, so the draft it carries says so, and the box says 「附件沒有保留，請重新附加。」 until files are attached;
 *  - item 7: Delete on a failed bubble says 「已刪除」 with 「復原」, which puts the bubble back (its Retry with it);
 *  - item 12: the chat list marks a room holding my unsent words (or files) 「草稿」, its words after the mark;
 *  - item 13: the pin list names the Hub 助理 in the page's language; ⋯ reaches the list with no pin yet.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any, composer: any, reload: any, thread: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(!!fn()).toBe(true); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  composer = await import("/ui/js/hub-room-composer.js"); reload = await import("/assets/page-reload.js"); thread = await import("/ui/js/hub-room-thread.js");
  pg.restore();
});
const realES = g.EventSource, realFetch = g.fetch;
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; g.fetch = realFetch; });

const FILE_ID = "aaaaaaaa-0000-4000-8000-0000000000f1";
const PINS = ["rooms-v1", "attachments-v1", "room-pins-v1"];
const SESSION = `${FIXTURE_ME.login}\nfixture-csrf`;
const json = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body, text: async () => JSON.stringify(body) });
/** The Hub page at `roomId`; room-weekly takes files, and `failPosts` refuses that many of its posts (503) first. */
async function hubAt(roomId: string, { lang = "en", features, failPosts = 0, before, hold }: { lang?: string; features?: string[]; failPosts?: number; before?: (fx: any) => void; hold?: (path: string, init?: any) => Promise<unknown> | null } = {}) {
  const fx = createHubRoomsFixture(features ? { features } : {}), posts: any[] = [];
  before?.(fx);
  g.fetch = async (url: string, init?: any) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    const held = hold?.(path, init);
    if (held) return held;
    if (path === "/hub/v1/rooms/room-weekly/files" && init?.method === "POST") return json(200, { file: { id: FILE_ID, name: "agenda.txt", size: 26, mime: "text/plain", url: `/hub/v1/rooms/room-weekly/files/${FILE_ID}` } });
    if (path === "/hub/v1/rooms/room-weekly/messages" && init?.method === "POST") {
      posts.push(JSON.parse(init.body));
      if (failPosts > 0) { failPosts--; return json(503, { code: "unavailable" }); }
    }
    const res: any = await fx.fetch(url, init);
    if (path === "/hub/v1/rooms/room-weekly" && (!init?.method || init.method === "GET")) { const body = await res.json(); return json(res.status, { ...body, room: { ...body.room, features: ["attachments-v1"] } }); }
    return res;
  };
  g.EventSource = fx.EventSource;
  const pg = page({ url: `http://127.0.0.1:19280/ui/hub?room=${roomId}`, storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang(lang, { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector(".hub-room-page .hub-room-composer"));
  return { pg, fx, posts };
}
const box = (pg: AppPage) => pg.root.querySelector(".hub-room-page #msgIn, .hub-room-page textarea") as any;
const type = async (el: any, text: string) => { el.value = text; el.selectionStart = text.length; fire(el, "input"); await settle(5); };
const open = async (pg: AppPage, roomId: string) => {
  router.navigate(`/ui/hub?room=${roomId}`);
  await until(() => pg.root.querySelector(`.hub-room-page[data-room="${roomId}"]`) && box(pg));
  await settle(20);
};
const attach = async (pg: AppPage) => {
  const input = pg.root.querySelector('.hub-room-page input[type="file"]') as any;
  Object.defineProperty(input, "files", { value: [new File([new Uint8Array(26)], "agenda.txt", { type: "text/plain" })], configurable: true });
  fire(input, "change");
  await until(() => chips(pg).some((c: any) => c.getAttribute("data-state") === "ready"));
};
const chips = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-room-page .hub-pending-files .file-chip")] as any[];
const row = (pg: AppPage, roomId: string) => pg.root.querySelector(`.hub-side-rooms [data-room="${roomId}"], [data-room="${roomId}"].v-li`) as any;
const sendNow = (pg: AppPage) => fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");

describe("M-4523 item 5: a room's files stay with its draft", () => {
  it("attached in room A, room B opened and back: the ready file is still there, and goes with the next send", async () => {
    const { pg, posts } = await hubAt("room-weekly");
    await attach(pg);
    await type(box(pg), "See the agenda");
    await open(pg, "room-rd");
    expect(chips(pg), "another room: its own box").toHaveLength(0);
    await open(pg, "room-weekly");
    expect(box(pg).value).toBe("See the agenda");
    expect(chips(pg).map((c: any) => [c.querySelector(".nm").textContent, c.getAttribute("data-state")])).toEqual([["agenda.txt", "ready"]]);
    sendNow(pg);
    await until(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "See the agenda", files: [FILE_ID] });
  });

  it("a reload carries the draft and says its files were left behind (a files-only draft too); nothing for a draft without files", () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
    composer.forgetHubDrafts();
    composer.setHubDraftSession("ann\ncsrf-a");
    composer.keepHubDraft("room\nann\ncsrf-a\nr1", { text: "plan", bindings: [] });
    composer.noteHubDraftFiles("room\nann\ncsrf-a\nr1", 1);
    composer.noteHubDraftFiles("room\nann\ncsrf-a\nr2", 2);
    composer.keepHubDraft("room\nann\ncsrf-a\nr3", { text: "words only", bindings: [] });
    try {
      reload.keepForNextPage();
      const kept = JSON.parse(sessionStorage.getItem("agend.reload.v1")!).drafts.hub.v;
      expect(kept["room\nr1"]).toMatchObject({ text: "plan", filesLost: true });
      expect(kept["room\nr2"]).toMatchObject({ text: "", filesLost: true });
      expect(kept["room\nr3"].filesLost).toBeUndefined();
    } finally { reload.takeCarried(); composer.forgetHubDrafts(); composer.setHubDraftSession(null); pg.restore(); }
  });

  it.each([["en", "Attachments weren't kept. Attach them again."], ["zh-TW", "附件沒有保留，請重新附加。"]])("a draft a reload brought back without its files says so under the box (%s), until a file is attached again", async (lang, said) => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-rd", { lang });
    // As a reload's restore leaves it (the page signed in first): the room's draft, its files left behind.
    composer.keepHubDraft(`room\n${SESSION}\nroom-weekly`, { text: "back after the reload", bindings: [], filesLost: true });
    await open(pg, "room-weekly");
    await until(() => box(pg).value === "back after the reload");
    expect(pg.root.querySelector(".hub-room-page .hub-draft-files-lost")?.textContent).toBe(said);
    await attach(pg);
    await until(() => !pg.root.querySelector(".hub-room-page .hub-draft-files-lost"));
  });
});

describe("M-4523 item 5, Neon on #5287", () => {
  it("the note goes once it has been seen and the room left (never a note that can't go)", async () => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-rd");
    composer.keepHubDraft(`room\n${SESSION}\nroom-weekly`, { text: "", bindings: [], filesLost: true });
    await open(pg, "room-weekly");
    await until(() => pg.root.querySelector(".hub-room-page .hub-draft-files-lost"));
    await open(pg, "room-rd"); await open(pg, "room-weekly");
    expect(pg.root.querySelector(".hub-room-page .hub-draft-files-lost")).toBeNull();
    expect(composer.hubDraft(`room\n${SESSION}\nroom-weekly`)?.filesLost).toBeFalsy();
  });

  it("the same login signing in again: a draft with files comes back saying its files were left behind (a files-only one too)", () => {
    composer.forgetHubDrafts();
    const a = "ann\ncsrf-1", b = "ann\ncsrf-2";
    composer.keepHubDraft(`room\n${a}\nr1`, { text: "see file", bindings: [] });
    composer.noteHubDraftFiles(`room\n${a}\nr1`, 1);
    composer.noteHubDraftFiles(`room\n${a}\nr2`, 1);
    composer.keepHubDraft(`room\n${a}\nr3`, { text: "words only", bindings: [] });
    composer.hubDraftsSessionChanged(a, b);
    expect(composer.hubDraft(`room\n${b}\nr1`)).toMatchObject({ text: "see file", filesLost: true });
    expect(composer.hubDraft(`room\n${b}\nr2`)).toMatchObject({ text: "", filesLost: true });
    expect(composer.hubDraft(`room\n${b}\nr3`)).toMatchObject({ text: "words only" });
    expect(composer.hubDraft(`room\n${b}\nr3`)?.filesLost).toBeUndefined();
    composer.forgetHubDrafts();
  });
});

describe("M-4523 item 12: the chat list marks a room's draft", () => {
  it.each([["en", "Draft"], ["zh-TW", "草稿"]])("%s: a room left with words shows the mark and its words; the open room and an empty one show none", async (lang, mark) => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-weekly", { lang });
    await until(() => row(pg, "room-weekly"));
    await type(box(pg), "half a\nthought");
    expect(row(pg, "room-weekly").querySelector(".hub-room-draft"), "the open room: its own box shows it").toBeNull();
    await open(pg, "room-rd");
    await until(() => row(pg, "room-weekly").querySelector(".hub-room-draft"));
    expect(row(pg, "room-weekly").querySelector(".hub-room-draft").textContent).toBe(mark);
    expect(row(pg, "room-weekly").querySelector(".inst-alt").textContent).toBe("half a thought");
    expect(row(pg, "room-rd").querySelector(".hub-room-draft")).toBeNull();
    // Emptied: the mark goes.
    await open(pg, "room-weekly"); await type(box(pg), ""); await open(pg, "room-rd");
    await until(() => !row(pg, "room-weekly").querySelector(".hub-room-draft"));
  });

  it("a draft arriving for a room not open (a reload's restore) marks its row at once, with no navigation", async () => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-rd");
    await until(() => row(pg, "room-weekly"));
    expect(row(pg, "room-weekly").querySelector(".hub-room-draft")).toBeNull();
    composer.keepHubDraft(`room\n${SESSION}\nroom-weekly`, { text: "restored words", bindings: [] });
    await until(() => row(pg, "room-weekly").querySelector(".hub-room-draft"));
    expect(row(pg, "room-weekly").querySelector(".inst-alt").textContent).toBe("restored words");
  });

  it("Neon on #5287: only spaces, or a bare 'files left behind', is no draft — no mark", async () => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-rd");
    await until(() => row(pg, "room-weekly"));
    composer.keepHubDraft(`room\n${SESSION}\nroom-weekly`, { text: "  \n ", bindings: [] });
    composer.keepHubDraft(`room\n${SESSION}\nroom-helper`, { text: "", bindings: [], filesLost: true });
    await settle(10);
    expect(row(pg, "room-weekly").querySelector(".hub-room-draft")).toBeNull();
    expect(row(pg, "room-helper").querySelector(".hub-room-draft")).toBeNull();
  });

  it("Neon on #5287: a row already marked (a file) shows words put back from outside its box (a refused send) at once", async () => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-weekly");
    await attach(pg);
    await open(pg, "room-rd");
    await until(() => row(pg, "room-weekly").querySelector(".hub-room-draft"));
    composer.putBackHubDraft(`room\n${SESSION}\nroom-weekly`, { text: "urgent note", bindings: [] });
    await until(() => row(pg, "room-weekly").querySelector(".inst-alt").textContent === "urgent note");
  });

  it("a room left with a file and no words shows the mark before its own line", async () => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-weekly");
    await attach(pg);
    const line = row(pg, "room-weekly").querySelector(".inst-alt").textContent;
    await open(pg, "room-rd");
    await until(() => row(pg, "room-weekly").querySelector(".hub-room-draft"));
    expect(row(pg, "room-weekly").querySelector(".inst-alt").textContent).toBe(line);
  });
});

describe("M-4523 item 7: Delete on a failed bubble can be undone", () => {
  it.each([["en", "Deleted", "Undo"], ["zh-TW", "已刪除", "復原"]])("%s: the toast says it with its Undo; Undo puts the bubble back with its Retry, which posts it once", async (lang, deleted, undo) => {
    composer.forgetHubDrafts();
    const { pg, posts } = await hubAt("room-weekly", { lang, failPosts: 1 });
    await type(box(pg), "This one fails");
    sendNow(pg);
    const bubble = () => pg.root.querySelector(".hub-room-page .thread .msg.out") as any;
    await until(() => bubble()?.classList.contains("out-failed"));
    fire(bubble().querySelector('[data-act="deleteOut"]'), "click");
    await until(() => !bubble());
    const toast = [...pg.document.querySelectorAll(".toasts .toast")].find((x: any) => x.querySelector(".toast-action")) as any;
    expect(toast?.firstChild?.textContent).toBe(deleted);
    expect(toast.querySelector(".toast-action").textContent).toBe(undo);
    fire(toast.querySelector(".toast-action"), "click");
    await until(() => bubble()?.classList.contains("out-failed"));
    expect(pg.document.querySelector(".toasts .toast-action"), "the toast goes with its Undo").toBeNull();
    expect(bubble().textContent).toContain("This one fails");
    fire(bubble().querySelector('[data-act="retryOut"]'), "click");
    await until(() => posts.length === 2 && !bubble());
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);   // the same post: stored once
  });
});

describe("M-4523 item 13: pins", () => {
  const msgs = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-room-page .thread .msg")] as any[];
  const menuOf = async (pg: AppPage, msg: any) => { fire(msg.querySelector(".body"), "contextmenu"); await settle(3); return [...pg.document.querySelectorAll(".msg-menu button")] as any[]; };
  const menuItems = async (pg: AppPage) => { fire(pg.root.querySelector(".hub-room-menu button") as any, "click"); await settle(4); return [...pg.document.querySelectorAll(".menu-list [role^=menuitem]")] as any[]; };

  it.each([["en", "Pinned messages", "Only you see your pins."], ["zh-TW", "釘選的訊息", "只有你看得到你的釘選。"]])("%s: with no pin yet, ⋯ still opens the list (and says only I see mine)", async (lang, title, only) => {
    const { pg } = await hubAt("room-weekly", { lang, features: PINS });
    await until(() => msgs(pg).length > 3);
    expect(pg.root.querySelector(".hub-room-pins-btn"), "no pin: no 📌 in the head").toBeNull();
    const item = (await menuItems(pg)).find((b) => (b.textContent || "").trim() === title);
    expect(item).toBeTruthy();
    fire(item, "click"); await settle(4);
    const dlg = pg.document.querySelector(".hub-room-pins-dlg") as any;
    expect(dlg.querySelector(".hub-room-pins-only").textContent).toBe(only);
    expect(dlg.querySelectorAll(".chat-pin")).toHaveLength(0);
  });

  it.each([["en", "Hub assistant"], ["zh-TW", "Hub 助理"]])("%s: the Hub assistant's answer pinned — the list names it as the chat does, never the Hub's stored English name", async (lang, name) => {
    const { pg } = await hubAt("room-assistant", { lang, features: PINS, before: (fx) => {
      const room = fx.rooms.find((r: any) => r.id === "room-assistant");
      room.messages.push({ id: "msg-assistant-1", roomId: "room-assistant", at: 60_000, author: { kind: "assistant", id: "assistant", name: "Hub assistant" }, text: "本週重點：發佈與測試。", mentions: [] });
    } });
    await until(() => msgs(pg).some((m) => (m.textContent || "").includes("本週重點")));
    const msg = msgs(pg).find((m) => (m.textContent || "").includes("本週重點"));
    fire((await menuOf(pg, msg)).find((b) => b.textContent === (lang === "en" ? "Pin" : "釘選")), "click");
    await until(() => pg.root.querySelector(".hub-room-pins-btn"));
    fire(pg.root.querySelector(".hub-room-pins-btn") as any, "click"); await settle(4);
    expect(pg.document.querySelector(".hub-room-pins-dlg .chat-pin-meta strong")?.textContent).toBe(name);
  });
});

describe("M-4523, Carbon on #5287", () => {
  // Unsent work only (the page's own focus and dialogs aside).
  const idle = () => reload.pageIdle({ querySelector: () => null, activeElement: null });
  it("a box on screen (a split view's second pane too) shows no mark, and typing there never redraws the list; closed, it does", () => {
    composer.forgetHubDrafts(); composer.setHubDraftSession(SESSION);
    const key = `room\n${SESSION}\nroom-b`;
    let heard = 0; const off = composer.watchHubDraftMarks(() => { heard++; });
    try {
      const hide = composer.showingHubDraft(key);
      heard = 0;
      composer.keepHubDraft(key, { text: "H", bindings: [] });
      composer.keepHubDraft(key, { text: "Hello world", bindings: [] });
      expect(heard, "typing in a shown room: the list is never redrawn").toBe(0);
      expect(composer.hubRoomDraft("room-b")).toBeNull();
      hide();                                                            // the pane closes
      expect(heard).toBeGreaterThan(0);
      expect(composer.hubRoomDraft("room-b")).toEqual({ text: "Hello world", files: 0 });
    } finally { off(); composer.forgetHubDrafts(); composer.setHubDraftSession(null); }
  });

  it("an older Hub's one-to-one question (an ask draft) is marked too", () => {
    composer.forgetHubDrafts(); composer.setHubDraftSession(SESSION);
    try {
      composer.keepHubDraft(`ask\n${SESSION}\nchat-7`, { text: "still asking" });
      expect(composer.hubRoomDraft("chat-7")).toEqual({ text: "still asking", files: 0 });
    } finally { composer.forgetHubDrafts(); composer.setHubDraftSession(null); }
  });

  it("a room that closes to me drops its unsent files: no chip it can't remove, no reload held for them", async () => {
    composer.forgetHubDrafts();
    const { pg, fx } = await hubAt("room-weekly");
    await attach(pg);
    expect(idle(), "a file waiting holds a quiet reload").toBe(false);
    await open(pg, "room-rd");
    fx.rooms.find((r: any) => r.id === "room-weekly")!.archived = true;   // archived meanwhile
    router.navigate("/ui/hub?room=room-weekly");
    await until(() => pg.root.querySelector('.hub-room-page[data-room="room-weekly"] .hub-banner'));
    await until(() => idle());
    await until(() => !row(pg, "room-weekly")?.querySelector(".hub-room-draft"));
  });

  it("a chat removed from the list (or its files forgotten) holds nothing", async () => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-weekly");
    await attach(pg);
    await open(pg, "room-rd");
    await until(() => row(pg, "room-weekly").querySelector(".hub-room-draft"));
    thread.forgetHubRoomFiles(`room\n${SESSION}\nroom-weekly`);
    await until(() => !row(pg, "room-weekly").querySelector(".hub-room-draft"));
    expect(idle()).toBe(true);
  });

  it("the files note is kept when it was never drawn (a closed room's banner stands in the box's place)", async () => {
    composer.forgetHubDrafts();
    const { pg } = await hubAt("room-rd");
    composer.keepHubDraft(`room\n${SESSION}\nroom-archived`, { text: "", bindings: [], filesLost: true });
    await open(pg, "room-archived").catch(() => {});
    router.navigate("/ui/hub?room=room-archived");
    await until(() => pg.root.querySelector('.hub-room-page[data-room="room-archived"] .hub-banner'));
    await open(pg, "room-rd");
    expect(composer.hubDraft(`room\n${SESSION}\nroom-archived`)?.filesLost).toBe(true);
  });
});

describe("M-4523, Prism on #5287", () => {
  const idle = () => reload.pageIdle({ querySelector: () => null, activeElement: null });
  const weekly = `room\n${SESSION}\nroom-weekly`;

  it("a room the Hub removes while I'm elsewhere releases its files and draft; another room's draft stays", async () => {
    composer.forgetHubDrafts();
    const { pg, fx } = await hubAt("room-weekly");
    await attach(pg);
    await type(box(pg), "for the weekly room");
    await open(pg, "room-rd");
    composer.keepHubDraft(`room\n${SESSION}\nroom-helper`, { text: "unrelated", bindings: [] });
    expect(composer.hubRoomDraft("room-weekly")).toMatchObject({ files: 1 });
    fx.emit("room.changed", { roomId: "room-weekly", removed: true });
    await until(() => composer.hubRoomDraft("room-weekly") === null);
    expect(composer.hubDraft(weekly)).toBeNull();
    // (its files' count is gone: the same setFiles releases their reload hold; the missed-event test checks the hold itself)
    expect(composer.hubDraft(`room\n${SESSION}\nroom-helper`)?.text).toBe("unrelated");
  });

  it("…and the same after a missed event, from the next list read; an ordinary switch keeps it", async () => {
    composer.forgetHubDrafts();
    const { pg, fx } = await hubAt("room-weekly");
    await attach(pg);
    await open(pg, "room-rd");
    await hubPanel.refreshRooms();                                       // a list read with the room still there: kept
    expect(composer.hubRoomDraft("room-weekly")).toMatchObject({ files: 1 });
    fx.rooms.splice(fx.rooms.findIndex((r: any) => r.id === "room-weekly"), 1);   // gone, its event missed
    await hubPanel.refreshRooms();
    await until(() => composer.hubRoomDraft("room-weekly") === null);
    expect(idle()).toBe(true);
  });

  it("a room the stream added while a list read was out keeps its draft when that older read lands without it", async () => {
    composer.forgetHubDrafts();
    let holding = false, release: ((r: unknown) => void) | null = null;
    const { pg, fx } = await hubAt("room-rd", { hold: (path, init) => holding && /^\/hub\/v1\/rooms(\?|$)/.test(path) && (!init?.method || init.method === "GET")
      ? new Promise((r) => { release = r; }) : null });
    await until(() => row(pg, "room-weekly"));
    const all = (fx.handle({ method: "GET", path: "/hub/v1/rooms" })!.body as any);
    holding = true;
    const reading = hubPanel.refreshRooms();                             // the read starts (its list will lack the room)
    await until(() => release !== null);
    holding = false;
    fx.emit("room.changed", { roomId: "room-weekly", room: all.rooms.find((r: any) => r.id === "room-weekly") });   // newer than the read
    await settle(5);
    composer.keepHubDraft(weekly, { text: "new draft", bindings: [] });
    release!(json(200, { ...all, rooms: all.rooms.filter((r: any) => r.id !== "room-weekly") }));
    await reading; await settle(10);
    expect(row(pg, "room-weekly"), "the list keeps the newer row").toBeTruthy();
    expect(composer.hubDraft(weekly)?.text).toBe("new draft");
  });

  it("Remove from list answered after the session was renewed (same login, new CSRF) leaves the new session's draft and its files note alone", async () => {
    composer.forgetHubDrafts();
    let release: ((r: unknown) => void) | null = null;
    const { pg, fx } = await hubAt("room-rd", { hold: (path, init) => path === "/hub/v1/rooms/room-assistant" && init?.method === "PATCH"
      ? new Promise((r) => { release = r; }) : null });
    await until(() => row(pg, "room-assistant"));
    fire(row(pg, "room-assistant"), "contextmenu"); await settle(5);
    const remove = [...pg.document.querySelectorAll(".hub-room-context [role^=menuitem]")].find((b: any) => (b.textContent || "").trim() === "Remove from list") as any;
    expect(remove).toBeTruthy();
    fire(remove, "click");
    await until(() => release !== null);
    const now = fx.handle({ method: "GET", path: "/hub/v1/session" })!.body as any;
    hubPanel.setHubSessionForTests({ ...now, ok: true, csrf: "fixture-csrf-2" });   // renewed
    const fresh = `room\n${FIXTURE_ME.login}\nfixture-csrf-2\nroom-assistant`;
    composer.keepHubDraft(fresh, { text: "typed after the renewal", bindings: [], filesLost: true });
    release!(json(200, { room: { id: "room-assistant" } }));
    await settle(30);
    expect(composer.hubDraft(fresh)).toMatchObject({ text: "typed after the renewal", filesLost: true });
  });

  it("a files-only note survives save after save, and a session renewal, until it is seen — and is never a draft mark", () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
    try {
      sessionStorage.removeItem("agend.reload.v1"); reload.takeCarried();   // nothing carried from another test
      composer.forgetHubDrafts(); composer.setHubDraftSession("ann\ncsrf-a");
      composer.keepHubDraft("room\nann\ncsrf-a\nr-note", { text: "", bindings: [], filesLost: true });   // as a reload's restore leaves it
      for (let i = 0; i < 2; i++) {
        reload.keepForNextPage();
        expect(JSON.parse(sessionStorage.getItem("agend.reload.v1")!).drafts.hub.v["room\nr-note"]).toMatchObject({ filesLost: true });
        reload.takeCarried();
      }
      expect(composer.hubRoomDraft("r-note"), "a bare note is no draft").toBeNull();
      composer.hubDraftsSessionChanged("ann\ncsrf-a", "ann\ncsrf-b");
      expect(composer.hubDraft("room\nann\ncsrf-b\nr-note")).toMatchObject({ filesLost: true });
    } finally { reload.takeCarried(); composer.forgetHubDrafts(); composer.setHubDraftSession(null); pg.restore(); }
  });
});
