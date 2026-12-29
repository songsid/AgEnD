/**
 * M-3092 PR 2 (Hub rooms, track U): a room on the Fleet chat's own thread (src/ui/hub-room-thread.js, hub-room-composer.js),
 * docs/design/hub-rooms-ux.md §3–§4, against tests/support/hub-rooms-fixture.ts:
 * - who wrote each message (a person, 「name · owner 的 Agent」, 「房間助理 · Hub 提供」; mine on the right with no name);
 * - an answer quotes what asked for it; under the @all, its progress line, live from the stream;
 * - the composer: the @ menu in the spec's order, the @all bar, the fixed hint; a refusal worded; a soft warning drawn;
 * - an archived room says so instead of a box.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, MiniElement } from "./helpers/mini-dom.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any, thread: any, composer: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  thread = await import("/ui/js/hub-room-thread.js"); composer = await import("/ui/js/hub-room-composer.js");
  pg.restore();
});
const realES = g.EventSource;
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; });

async function roomPage(roomId: string, lang = "en", personalAnswerOnly?: boolean, opts: { closedHistory?: number; matchNarrow?: boolean; matchMedia?: (q: string) => any; before?: () => void; features?: string[] } = {}) {
  const fx = createHubRoomsFixture(opts.features ? { features: opts.features } : {}), realFetch = g.fetch;
  if(personalAnswerOnly!==undefined){
    fx.rooms.find(r=>r.id===roomId)!.messages=[];
    const original=fx.fetch;
    fx.fetch=async(...args:Parameters<typeof original>)=>{
      const response=await original(...args),body:any=await response.json();
      const mark=(r:any)=>{if(r?.id===roomId)r.agent={...r.agent,agentKind:"personal",answerOnly:personalAnswerOnly,owner:{name:"Alex"}};};
      if(body.room)mark(body.room);if(Array.isArray(body.rooms))body.rooms.forEach(mark);
      return {...response,json:async()=>body};
    };
  }
  g.fetch = async (url: string, init?: any) => {
    const response = await fx.fetch(url, init);
    if (opts.closedHistory) {
      const path = new URL(url, "http://localhost").pathname;
      if (path === `/hub/v1/rooms/${roomId}/messages`) return { ...response, ok: false, status: opts.closedHistory, json: async () => ({ code: opts.closedHistory === 403 ? "revoked" : "failed" }) };
      if (path === `/hub/v1/rooms/${roomId}`) {
        const body = await response.json();
        return { ...response, json: async () => ({ ...body, room: { ...body.room, kind: "direct", state: "closed", archived: true } }) };
      }
    }
    return response;
  }; g.EventSource = fx.EventSource;
  const pg = page({ url: `http://127.0.0.1:19280/ui/hub?room=${roomId}`, storage: { agend_tour_done: "1" }, ...(opts.matchNarrow ? { matchNarrow: true } : {}) });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  // A test's own matchMedia (one whose answer changes: a window resized) or other globals, set before the page draws —
  // pg.restore() puts matchMedia and isSecureContext back.
  if (opts.matchMedia) Object.defineProperty(g, "matchMedia", { value: opts.matchMedia, configurable: true, writable: true });
  opts.before?.();
  i18n.setLang(lang, { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => personalAnswerOnly!==undefined ? pg.root.querySelector(".hub-room-empty .empty-hint") : roomId === "room-assistant" ? pg.root.querySelector(".hub-room-page") : pg.root.querySelectorAll(".hub-room-page .thread .msg").length > 5);
  return { pg, fx, restore: () => { g.fetch = realFetch; } };
}
const msgs = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-room-page .thread .msg")] as any[];

it.each([["en", "This conversation is closed."], ["zh-TW", "這段聊天已關閉。"]])("an archived direct chat settles a revoked history read (%s)", async (lang, copy) => {
  const { pg, restore } = await roomPage("room-helper", lang, undefined, { closedHistory: 403 });
  try {
    expect(pg.root.textContent).toContain(copy);
    expect(pg.root.querySelector(".hub-room-page .error-state")).toBeNull();
    expect(msgs(pg)).toHaveLength(0);
  } finally { restore(); }
});

it("an archived direct chat still offers retry for a service failure", async () => {
  const { pg, restore } = await roomPage("room-helper", "en", undefined, { closedHistory: 503 });
  try { expect(pg.root.querySelector(".hub-room-page .error-state button")).toBeTruthy(); }
  finally { restore(); }
});

describe("M-4397 live announcements", () => {
  it.each([["en", "New message from Alex"], ["zh-TW", "Alex 傳來新訊息"]])("names only new incoming posts in %s", async (lang, line) => {
    const roomId = "room-weekly";
    const { pg, fx, restore } = await roomPage(roomId, lang);
    try {
      const status = pg.root.querySelector(".hub-announcements")!;
      expect(status.getAttribute("aria-live")).toBe("polite");
      expect(status.textContent).toBe("");
      const post = { id: "fresh", roomId, at: Date.now(), author: { kind: "person", id: "alex", name: "Alex" }, text: "Hello", mentions: [] };
      fx.emit("message.added", { roomId, message: { ...post, id: "mine", author: { ...FIXTURE_ME, kind: "person" } } });
      fx.emit("message.added", { roomId: "elsewhere", message: post });
      expect(status.textContent).toBe("");
      fx.emit("message.added", { roomId, message: post });
      fx.emit("message.added", { roomId, message: post });
      fx.emit("message.updated", { roomId, message: { ...post, text: "Edited" } });
      expect(status.textContent).toBe(line);
      fx.emit("message.added", { roomId, message: { ...post, id: "another" } });
      expect(status.textContent).toBe(line + line);
    } finally { restore(); }
  });
  it("announces the first actual reply once, even when it replaces a waiting row", async () => {
    const roomId = "room-report";
    const { pg, fx, restore } = await roomPage(roomId, "zh-TW");
    try {
      const status = pg.root.querySelector(".hub-announcements")!;
      const row = { id: "waiting:answer", roomId, at: Date.now(), author: { kind: "agent", id: "exp-x", name: "Atlas" }, text: "", mentions: [], answerTo: "waiting" };
      fx.emit("message.added", { roomId, message: { ...row, stage: "working" } });
      expect(status.textContent).toBe("");
      const answer = { ...row, stage: "answered", text: "Result" };
      fx.emit("message.updated", { roomId, message: answer });
      fx.emit("message.updated", { roomId, message: answer });
      expect(status.textContent).toBe("Atlas 已回覆");
    } finally { restore(); }
  });
});

describe("the thread's mapping (pure)", () => {
  it.each([
    ["en", "Reopened", "Not answered: access ended before a reply"],
    ["zh-TW", "已重新開放", "沒有回答：提問權限在回答前結束"],
  ])("renders regrant events in both chat views with the previous dictionaries (%s)", (lang, reopened, ended) => {
    i18n.setLang(lang, { store: false });
    expect(i18n.t("hubRoom.directReopened")).toBe("hubRoom.directReopened");
    expect(i18n.t("hubChat.directAccessEnded")).toBe("hubChat.directAccessEnded");
    const rows = thread.toThreadMessages([
      { id: "q", at: 1, text: "Question", author: {kind: "person"}, stage: "not-answered", reasonCode: "access-ended" },
      { id: "r", at: 2, author: {kind: "system"}, system: {kind: "direct-reopened", name: ""} },
    ], { ids: new Map(), direct: true });
    expect(rows.map((row: any) => row.text)).toEqual(["Question", ended, reopened]);
    expect(hubPanel.reasonText("access-ended")).toBe(ended);
    expect(hubPanel.reasonText("direct-reopened")).toBe(reopened);
  });

  it("uses You only for the known viewer, including in direct quotes", () => {
    i18n.setLang("en", { store: false });
    const messages = [
      { id: "1", at: 1, text: "First", author: { kind: "person", id: "p", name: "Alex" } },
      { id: "2", at: 2, text: "Second", author: { kind: "person", id: "q", name: "Alex" }, replyTo: "1" },
      { id: "3", at: 3, text: "Third", author: { kind: "person", id: "p", name: "Alex", via: { name: "Bot" } } },
      { id: "4", at: 4, text: "Fourth", author: { kind: "agent", id: "p", name: "Bot" }, replyTo: "3" },
    ];
    const rows = thread.toThreadMessages(messages, { meId: "p", ids: new Map(), direct: true });
    expect(rows[0]).toMatchObject({ mine: true, sender: "You" });
    expect(rows[1]).toMatchObject({ mine: false, person: true, sender: "Alex", replyTo: { sender: "You" } });
    expect(rows[2].sender).toContain("Bot");
    expect(rows[3]).toMatchObject({ mine: false, sender: "Bot", replyTo: { sender: rows[2].sender } });
    const [unknown] = thread.toThreadMessages([{ ...messages[0], author: { kind: "person" } }], { ids: new Map() });
    expect(unknown.mine).toBe(false);
  });

  it("authors, mine, quotes, progress lines; an answer still to come is not a row; a soft warning drawn", async () => {
    const fx = createHubRoomsFixture();
    const page1 = await (await fx.fetch("/hub/v1/rooms/room-weekly/messages?limit=100")).json();
    i18n.setLang("zh-TW", { store: false });
    const out = thread.toThreadMessages(page1.messages, { meId: FIXTURE_ME.id, ids: new Map() });
    const all = out.find((x: any) => x.text.startsWith("@所有 Agent"));
    expect(all).toMatchObject({ role: "user", mine: true, sender: "你" });
    expect(out[out.indexOf(all) + 1]).toMatchObject({ role: "status", text: "已回答 6 · 處理中 1 · 稍後回覆 5" });
    const answer = out.find((x: any) => x.sender.startsWith("spec-writer"));
    expect(answer).toMatchObject({ role: "agent", sender: "spec-writer · 陳主任的 Agent", replyTo: { boot: "room", id: all.id, sender: "你", text: all.text.slice(0, 120) } });
    expect(out.filter((x: any) => x.role === "agent" && !x.text)).toEqual([]);                           // queued/working answers: no empty bubble
    // Past three answers, one 「展開其餘 N 則」 line (an action the page answers); progress lines carry no time of their own.
    const more = out.filter((x: any) => x.action);
    expect(more.map((x: any) => x.action.label)).toEqual(["展開其餘 3 則"]);
    expect(out.find((x: any) => x.progressOf)!.ts).toBeUndefined();
    const all2 = thread.toThreadMessages(page1.messages, { meId: FIXTURE_ME.id, ids: new Map(), expanded: new Set([all.roomMessage]) });
    expect(all2.filter((x: any) => x.action)).toEqual([]);
    expect(all2.filter((x: any) => x.replyTo?.id === all.id)).toHaveLength(6);                            // every answer quotes its question
    // An answer that names its question only by answerTo still quotes it (the Fleet's reply reference).
    const q = { id: "q1", roomId: "r", at: 1, author: { kind: "person", id: "p2", name: "陳主任" }, text: "@Notes 好嗎", mentions: ["n"] };
    const a = { id: "a1", roomId: "r", at: 2, author: { kind: "agent", id: "n", name: "Notes", owner: { name: "林小華" } }, text: "好", mentions: [], answerTo: "q1", stage: "answered" };
    const w = { id: "a2", roomId: "r", at: 3, author: { kind: "agent", id: "n2", name: "Planner" }, text: "", mentions: [], answerTo: "q1", stage: "working" };
    const small = thread.toThreadMessages([q, a, w], { meId: FIXTURE_ME.id, ids: new Map() });
    expect(small.map((x: any) => x.sender)).toEqual(["陳主任", "Notes · 林小華的 Agent"]);
    // A Latin owner name keeps a space before 的 (Lumen); a CJK one doesn't.
    expect(thread.authorLine({ kind: "agent", name: "Notes", owner: { name: "Alex" } })).toBe("Notes · Alex 的 Agent");
    // Up to five answers all show; from six, three and one link right under the third.
    const ask = { id: "qq", roomId: "r", at: 1, author: { kind: "person", id: "p2", name: "陳主任" }, text: "@所有 Agent ?", mentions: ["all"] };
    const ans = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `x${i}`, roomId: "r", at: 2 + i, author: { kind: "agent", id: `e${i}`, name: `bot${i}` }, text: `ok ${i}`, mentions: [], answerTo: "qq", stage: "answered" }));
    const five = thread.toThreadMessages([ask, ...ans(5)], { meId: FIXTURE_ME.id, ids: new Map() });
    expect([five.filter((x: any) => x.role === "agent").length, five.some((x: any) => x.action)]).toEqual([5, false]);
    const six = thread.toThreadMessages([ask, ...ans(6)], { meId: FIXTURE_ME.id, ids: new Map() });
    const third = six.findIndex((x: any) => x.text === "ok 2");
    expect([six.filter((x: any) => x.role === "agent").length, six[third + 1].action.label]).toEqual([3, "展開其餘 3 則"]);
    // A final "not answered" with no text still shows, in words (Ridge: only queued and working wait unseen).
    const gone = { ...w, id: "a3", stage: "not-answered" };
    const withGone = thread.toThreadMessages([q, a, gone], { meId: FIXTURE_ME.id, ids: new Map() });
    expect(withGone.map((x: any) => x.text)).toEqual(["@Notes 好嗎", "好", `${w.author.name} 沒有回答，可以再問一次。`]);
    expect(small[1].replyTo).toMatchObject({ boot: "room", id: small[0].id, text: "@Notes 好嗎" });
    expect(out.find((x: any) => x.sender === "房間助理 · Hub 提供")).toBeTruthy();
    expect(out[0]).toMatchObject({ role: "status", text: "王經理 建立了這個房間。" });
    expect(new Set(out.filter((x: any) => x.role !== "status").map((x: any) => x.id)).size).toBe(out.filter((x: any) => x.role !== "status").length);
    expect(thread.authorLine({ kind: "assistant", name: "Hub assistant" }, false, true)).toBe("Hub 助理");          // its own 1:1
    expect(thread.authorLine({ kind: "assistant", name: "Hub assistant" })).toBe("房間助理 · Hub 提供");             // in a room
    // A room's own lines in the viewer's words from `system` (Ridge); older rows keep their text; no tools on them (Lumen).
    expect(thread.systemText({ text: "Wang created this room.", system: { kind: "room-created", name: "王經理" } })).toBe("王經理 建立了這個房間。");
    expect(thread.systemText({ text: "kept as is", system: { kind: "something-new", name: "x" } })).toBe("kept as is");
    expect(thread.systemText({ text: "older row" })).toBe("older row");
    expect(out.filter((x: any) => x.role === "status").every((x: any) => x.bare === true)).toBe(true);
    expect(thread.askState({ total: 1, answered: 0, working: 1, later: 0 })).toEqual({ delivery: "processing" });
    expect(thread.askState({ total: 12, answered: 12, working: 0, later: 0 })).toEqual({ delivery: "delivered" });   // all answered: the tick, no line
    expect(thread.askState({ total: 3, answered: 1, working: 1, later: 0 }).line).toBe("已回答 1 · 處理中 1");           // a 0 is left out
    i18n.setLang("en", { store: false });
    expect(thread.askState({ total: 3, answered: 1, working: 0, later: 2 }).line).toBe("Answered 1 · Reply later 2");
    expect(thread.askState({ total: 1, answered: 0, working: 0, later: 0, failed: 1, reason: "expired" })).toEqual({ delivery: "failed", reason: "expired" });
    expect(thread.askState({ total: 1, answered: 0, working: 0, later: 0, blocked: 1 })).toEqual({ delivery: "cancelled" });
    expect(thread.askState({ total: 2, answered: 0, working: 0, later: 0, failed: 1, blocked: 1 }).line).toBe("Failed 1 · Blocked 1");
    expect(thread.askReason("expired")).toBe("The question expired before an answer");
    i18n.setLang("zh-TW", { store: false });
    expect(thread.askState({ total: 3, answered: 1, working: 0, later: 0, failed: 1, blocked: 1 }).line).toBe("已回答 1 · 未回答 1 · 無法回答 1");
    expect(thread.askReason("expired")).toBe("問題在回答前就過期了");
    // A not-answered child, without ask.failed from the server, is the failed tick on my ask.
    const missQ = { id: "mq", roomId: "r", at: 1, author: { kind: "person", id: FIXTURE_ME.id, name: "王經理" }, text: "@Notes ?", mentions: ["n"], ask: { total: 1, answered: 0, working: 0, later: 0 } };
    const missA = { id: "ma", roomId: "r", at: 2, author: { kind: "agent", id: "n", name: "Notes" }, text: "", mentions: [], answerTo: "mq", stage: "not-answered" };
    const missed = thread.toThreadMessages([missQ, missA], { meId: FIXTURE_ME.id, ids: new Map() });
    expect(missed.find((x: any) => x.mine).delivery).toBe("failed");
    // A quote of a message not in this page still has a jump key (findQuoted pages until it is held).
    const ids = new Map();
    const onlyReply = thread.toThreadMessages([{ id: "r1", roomId: "r", at: 2, author: { kind: "person", id: "p2", name: "陳主任" }, text: "later", mentions: [], replyTo: "old1" }], { meId: FIXTURE_ME.id, ids });
    expect(onlyReply[0].replyTo).toMatchObject({ boot: "room", id: ids.get("old1"), sender: "", text: "" });
    const withOrig = thread.toThreadMessages([
      { id: "old1", roomId: "r", at: 1, author: { kind: "person", id: "p2", name: "陳主任" }, text: "ancient", mentions: [] },
      { id: "r1", roomId: "r", at: 2, author: { kind: "person", id: "p2", name: "陳主任" }, text: "later", mentions: [], replyTo: "old1" },
    ], { meId: FIXTURE_ME.id, ids });
    expect(withOrig.find((x: any) => x.text === "later").replyTo).toMatchObject({ id: ids.get("old1"), text: "ancient", sender: "陳主任" });
  });
  it("presence.changed keeps a member's note and reason only while the event carries them (Ridge)", async () => {
    const fx = createHubRoomsFixture();
    const prev = g.fetch; g.fetch = (url: string, init?: any) => fx.fetch(url, init); g.EventSource = fx.EventSource;
    try {
      const c = client.createHubWebClient(); await c.session();
      const st = thread.createRoomStore("room-weekly", { client: c });
      await until(() => st.loaded());
      const who = () => st.detail().members.find((m: any) => m.id === "exp-02");
      fx.emit("presence.changed", { roomId: "room-weekly", memberId: "exp-02", presence: "paused", presenceReason: "quota" });
      expect([who().presence, who().presenceReason, who().presenceNote]).toEqual(["paused", "quota", undefined]);   // reason alone
      fx.emit("presence.changed", { roomId: "room-weekly", memberId: "exp-02", presence: "idle" });
      expect([who().presence, "presenceReason" in who()]).toEqual(["idle", false]);                                  // omitted: cleared
      st.stop();
    } finally { g.fetch = prev; }
  });
  it("the @ menu: @All agents (if allowed), the assistant, agents by name or owner, then people; mentions read from the text", async () => {
    const fx = createHubRoomsFixture();
    const weekly = await (await fx.fetch("/hub/v1/rooms/room-weekly")).json(), rd = await (await fx.fetch("/hub/v1/rooms/room-rd")).json();
    const opts = composer.mentionOptions(weekly, "");
    expect(opts.slice(0, 2).map((o: any) => o.kind)).toEqual(["all", "assistant"]);
    expect(opts.filter((o: any) => o.kind === "agent")).toHaveLength(12);
    expect(opts.filter((o: any) => o.kind === "person").map((o: any) => o.label)).toEqual(["@陳主任", "@吳小安"]);
    expect(composer.mentionOptions(weekly, "林小華").map((o: any) => o.label)).toEqual(["@project-helper", "@test-runner", "@design-review", "@old-helper"]);
    expect(composer.mentionOptions(rd, "").some((o: any) => o.kind === "all")).toBe(false);              // members may not @all here
    expect(composer.mentionsIn("@All agents and @project-helper, @房間助理?", weekly)).toEqual(["all", "exp-01"]);
    expect(composer.mentionAt("hi @proj", 8)).toEqual({ start: 3, query: "proj" });
    expect(composer.mentionAt("mail@proj", 9)).toBeNull();
    i18n.setLang("zh-TW", { store: false });
    expect(composer.allBar(weekly)).toBe("12 個 Agent 中 7 個在線上，5 個上線後回答");
    expect(composer.refusalText({ ok: false, code: "all-mention-off" })).toBe("這個房間只有房間管理員可以 @所有 Agent。");
  });
  it("a stopped agent reads grey in the @ menu, not yellow", async () => {
    const detail: any = {
      members: [
        { kind: "agent", id: "e9", name: "stuck-bot", owner: { name: "Ann" }, presence: "paused", presenceReason: "stopped" },
        { kind: "agent", id: "e10", name: "ok-bot", owner: { name: "Ann" }, presence: "idle" },
      ],
      settings: {},
    };
    const dots = Object.fromEntries(composer.mentionOptions(detail, "").filter((o: any) => o.kind === "agent").map((o: any) => [o.label, o.dot]));
    expect(dots).toEqual({ "@stuck-bot": "off", "@ok-bot": "ok" });
  });
});

describe("a send answered with the bare message, before any stream (Ridge's server)", () => {
  it("is drawn at once; the same message from the stream later is not drawn twice", async () => {
    const fx = createHubRoomsFixture();
    const real = client.createHubWebClient({ fetchImpl: (u: string, i?: any) => fx.fetch(u, i) as any }); await real.session();
    const bare = Object.create(real);
    bare.subscribeRooms = () => () => {};                                                                // no stream yet
    bare.sendRoomMessage = async (id: string, body: any) => { const r = await real.sendRoomMessage(id, body); return r.ok ? { ok: true, ...r.message } : r; };
    const st = thread.createRoomStore("room-weekly", { client: bare });
    await until(() => st.loaded());
    const before = st.raw().length;
    const r = await st.send("bare answer please", { mentions: [] });
    expect(r.ok && typeof r.id).toBe("string");
    expect(st.raw().length).toBe(before + 1);
    expect(st.messages().some((x: any) => x.text === "bare answer please")).toBe(true);
    st.stop();
  });
});

describe("M-4735 consecutive Hub posts", () => {
  const person = (id: string) => ({ kind: "person", id, name: "Alex" });
  const start = Date.parse("2026-12-17T09:13:00Z");
  const post = (id: string, author = person("a"), minutes = 0) =>
    ({ id, author, at: start + minutes * 60000, text: id, mentions: [] });
  const rows = (...messages: unknown[]) => thread.toThreadMessages(messages, { meId: "me", ids: new Map() });

  it("groups by identity across minutes, preserving each message, time and copy action", async () => {
    const pg = page(); mounted.push(pg);
    await import("/assets/chat-render.js");
    const { createThread } = await import("/assets/chat-thread.js");
    const scroller = pg.document.createElement("div"), list = pg.document.createElement("div");
    scroller.append(list); pg.document.body.append(scroller);
    const view = createThread(list, scroller, { t: (k: string) => k, tf: (k: string) => k,
      isUser: (x: any) => x.mine, onJump() {}, onEmpty() {}, toggleWrap() {}, setPreviewOptIn() {} });
    const a = post("first"), b = post("second", person("a"), 3), c = post("third", person("b"), 4);
    view.render(rows(a, b, c, post("mine", person("me")), post("also mine", person("me"))));
    const messages = [...list.querySelectorAll(".msg")];
    expect(messages.map(m => m.classList.contains("hub-continuation"))).toEqual([false, true, false, false, true]);
    expect(messages[1].querySelector(".sender")?.textContent).toBe("Alex");
    expect(messages[1].querySelector(".time")?.getAttribute("data-ts")).toBe(new Date(b.at).toISOString());
    expect(messages[1].querySelector('[data-act="copyMsg"]')).toBeTruthy();
    // Only the preceding author changes. The next post loses grouping without remounting.
    view.render(rows(post("first", person("b")), b));
    expect(list.querySelectorAll(".msg")[1]).toBe(messages[1]);
    expect(list.querySelector(".hub-continuation")).toBeNull();
    view.render(rows(a, { ...b, removed: "author" }, post("third")));
    expect(list.querySelector(".hub-continuation")).toBeNull();
    view.dispose();
  });

  it("breaks at events, day changes, unknown IDs and agent or app provenance", () => {
    const a = post("a"), b = post("b");
    for (const middle of [{ ...post("m"), author: { kind: "system" }, system: { kind: "direct-reopened" } },
      { ...post("m"), author: { ...person("a"), via: { kind: "app", name: "App" } } },
      post("m", { ...person("a"), kind: "agent" })]) {
      expect(rows(a, middle, b).some((m: any) => m.hubContinuation)).toBe(false);
    }
    for (const author of [person(""), { ...person("a"), kind: "agent" }])
      expect(rows(post("a", author), post("b", author))[1].hubContinuation).toBeUndefined();
    expect(rows(a, post("b", person("a"), 1440))[1].hubContinuation).toBeUndefined();
  });

  it("keeps the first visible sender, compacts only continuations, and scopes list padding to list items", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-rooms-u2.css"), "utf8");
    expect(css).toContain(".hub-room-page .msg + .hub-continuation > .meta > .sender");
    expect(css).toMatch(/\.msg \+ \.hub-continuation\s*\{[^}]*margin-block-start: calc\(-1 \* var\(--s-4\)\)/);
    expect(css).toMatch(/\.msg-person:has\(\+ \.hub-continuation\)\s*\{[^}]*display: grid/);
    expect(css).toContain("grid-template-columns: minmax(0, max-content) 1fr;");
    expect(css).toContain("> .msg-tools { place-self: center start; }");
    expect(css).toContain("li.hub-settings-row, .hub-agent-rooms li");
    expect(css).not.toMatch(/(^|[},])\s*\.hub-settings-row\s*[,\{]/m);
  });
});

describe("older pages and a quote jump (M-3126)", () => {
  const room = { id: "g1", kind: "group", name: "Long", people: 2, agents: 0 };
  const history = Array.from({ length: 80 }, (_, i) => ({
    id: `m${i}`, roomId: "g1", at: i + 1, sequence: i + 1,
    author: { kind: "person", id: i === 79 ? "me" : "p2", name: i === 79 ? "Me" : "Sam" },
    text: i === 79 ? "quote" : `old ${i}`, mentions: [] as string[],
    ...(i === 79 ? { replyTo: "m0" } : {}),
  }));
  function pagingClient() {
    const calls: Array<{ before?: string; limit?: number }> = [];
    const client = {
      room: async () => ({ ok: true, room, me: { id: "me", role: "member" }, members: [], settings: {} }),
      roomMessages: async (_id: string, { before, limit = 50 }: { before?: string; limit?: number } = {}) => {
        calls.push({ before, limit });
        const end = before ? history.findIndex((m) => m.id === before) : history.length;
        const at = end < 0 ? history.length : end;
        const page = history.slice(Math.max(0, at - limit), at);
        return { ok: true, messages: page, more: page.length > 0 && history[0] !== page[0] };
      },
      subscribeRooms: () => () => {},
      markRoomRead: async () => ({ ok: true }),
    };
    return { client, calls };
  }
  it("older() prepends the previous page; findQuoted pages until the quoted id is loaded", async () => {
    const { client, calls } = pagingClient();
    const st = thread.createRoomStore("g1", { client, meId: "me" });
    await until(() => st.loaded());
    const notices: unknown[] = [];
    st.subscribe((incoming: unknown[] = []) => notices.push(...incoming));
    expect(st.raw().map((m: any) => m.id)).toEqual(history.slice(30).map((m) => m.id));
    expect(st.more()).toBe(true);
    const quote = st.messages().find((x: any) => x.text === "quote");
    expect(quote.replyTo).toMatchObject({ boot: "room", text: "" });
    expect(await st.findQuoted(`room-${quote.replyTo.id}`)).toBe(true);
    expect(st.raw().some((m: any) => m.id === "m0")).toBe(true);
    expect(st.more()).toBe(false);
    expect(calls.some((c) => c.before)).toBe(true);
    expect(notices).toEqual([]);
    expect(st.messages().find((x: any) => x.text === "quote").replyTo.text).toBe("old 0");
    st.stop();
  });
  it("older() is a no-op when there is no further page", async () => {
    const { client, calls } = pagingClient();
    const st = thread.createRoomStore("g1", { client, meId: "me" });
    await until(() => st.loaded());
    await st.older();
    await st.older();
    expect(st.raw()[0].id).toBe("m0");
    expect(calls.filter((c) => c.before).length).toBe(1);
    st.stop();
  });
  it("a short first page with more loads one older page on open", async () => {
    const fx = createHubRoomsFixture(), weekly = fx.rooms.find((r: any) => r.id === "room-weekly")!;
    weekly.messages = [
      ...Array.from({ length: 60 }, (_, i) => ({
        id: `hist-${String(i).padStart(3, "0")}`, roomId: "room-weekly", at: i, sequence: i,
        author: { kind: "person" as const, id: "p2", name: "Sam" }, text: `hist ${i}`, mentions: [] as string[],
      })),
      ...weekly.messages,
    ];
    const befores: string[] = [], realFetch = g.fetch;
    g.fetch = (url: string, init?: any) => {
      if (/\/messages\b/.test(String(url)) && /[?&]before=/.test(String(url))) befores.push(String(url));
      return fx.fetch(url, init);
    };
    g.EventSource = fx.EventSource;
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1" } });
    pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
    i18n.setLang("en", { store: false });
    client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
    try {
      await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
      await until(() => befores.length >= 1);
      expect(befores).toHaveLength(1);
    } finally { g.fetch = realFetch; }
  });
});

describe("a room's committed order (Ridge's `sequence`)", () => {
  const room = { id: "g1", kind: "group", name: "Order", people: 2, agents: 2 };
  const msg = (id: string, sequence: number | undefined, extra: any = {}) => ({ id, roomId: "g1", at: 1, author: { kind: "person", id: "p1", name: "Sam" }, text: id, mentions: [], ...(sequence === undefined ? {} : { sequence }), ...extra });
  function fake(history: any[]) {
    const h: Record<string, (d: any) => void> = {};
    const client = { room: async () => ({ ok: true, room, me: { id: "me", role: "member" }, members: [], settings: {} }),
      roomMessages: async () => ({ ok: true, messages: history, more: false }), subscribeRooms: (handlers: any) => { Object.assign(h, handlers); return () => {}; },
      markRoomRead: async () => ({ ok: true }) };
    return { client, h };
  }
  function listen(st: any) {
    const notices: unknown[] = [];
    st.subscribe((batch: unknown[] = []) => notices.push(...batch));
    return notices;
  }
  it.each([
    { stage: "not-answered", reasonCode: "finished-without-answer" },
    { stage: "answered", acknowledgedByReaction: true },
  ])("M-4397 announces the first real answer after $stage only once", async (marker) => {
    const base = { author: { kind: "agent", id: "a", name: "Atlas" }, answerTo: "q" };
    const { client, h } = fake([msg("q", 1)]);
    const st = thread.createRoomStore("g1", { client });
    const notices = listen(st);
    await until(() => st.loaded());
    h["message.added"]({ roomId: "g1", message: msg("a", 2, { ...base, text: "", ...marker }) });
    expect(notices).toEqual([]);
    for (const text of ["Late", "Late", "Edited"])
      h["message.updated"]({ roomId: "g1", message: msg("a", 2, { ...base, text, stage: "answered" }) });
    expect(notices).toEqual([{ sender: "Atlas", reply: false }]);
    expect(st.messages().find((x: any) => x.roomMessage === "a")?.text).toBe("Edited");
    st.stop();
  });
  it("folds a direct reaction into the question live, once, and on reload", async () => {
    const { directMessages } = await import("../src/hub/rooms/direct-view.js");
    const direct = { id: "g1", exposureName: "Atlas", exposureId: "a", asker: { realm: "local", objectId: "21637209-2b2b-41bb-b58d-e9e58078c333" } };
    const project = (e: any) => directMessages(direct as any, [{ messageId: "q", question: "Q", ...e }], "Me");
    const { client, h } = fake(project({ receipt: { stage: "delivered", at: 1 }, startedAt: 1 }));
    client.room = async () => ({ ok: true, room: { ...room, kind: "direct" }, me: { id: "me", role: "member" }, members: [], settings: {} });
    const st = thread.createRoomStore("g1", { client });
    const notices = listen(st);
    await until(() => st.loaded());
    expect(st.workers()).toHaveLength(1);
    const rows = project({ receipt: { stage: "answered", at: 2 }, answer: "👍", reaction: true });
    for (let n = 0; n < 2; n++) h["message.added"]({ roomId: "g1", message: rows[1] });
    expect(notices).toEqual([{ sender: "Atlas", reply: true }]);
    expect(st.workers()).toEqual([]);
    const reload = thread.toThreadMessages(rows, { direct: true, meId: "me", ids: new Map(), roomId: "g1" });
    for (const view of [st.messages(), reload]) {
      expect(view.find((m: any) => m.roomMessage === "q")).toMatchObject({ reactions: ["👍"], instance: "Atlas" });
      expect(view.some((m: any) => m.roomMessage === "q:answer")).toBe(false);
    }
    st.stop();
  });
  it("M-4397 replaces the direct working row with a file-only reply and announces it once", async () => {
    const { directMessages } = await import("../src/hub/rooms/direct-view.js");
    const direct = { id: "g1", exposureName: "Atlas", exposureId: "a", asker: { realm: "local", objectId: "21637209-2b2b-41bb-b58d-e9e58078c333" } };
    const project = (e: any) => directMessages(direct as any, [{ messageId: "q", question: "Q", ...e }], "Me");
    const { client, h } = fake(project({ receipt: { stage: "delivered", at: 1 }, startedAt: 1 }));
    client.room = async () => ({ ok: true, room: { ...room, kind: "direct" }, me: { id: "me", role: "member" }, members: [], settings: {} });
    const st = thread.createRoomStore("g1", { client });
    const notices = listen(st);
    await until(() => st.loaded());
    expect(st.workers()).toHaveLength(1);
    const file = { id: "12345678-1234-1234-1234-123456789abc", url: "/hub/v1/rooms/g1/files/test", name: "report.pdf" };
    const [, message] = project({ receipt: { stage: "answered", at: 2 }, answer: "", answerFiles: [file] });
    expect(message?.replyTo).toBe("q");
    expect(message?.stage).toBeUndefined();
    for (let n = 0; n < 2; n++) h["message.added"]({ roomId: "g1", message });
    expect(notices).toEqual([{ sender: "Atlas", reply: true }]);
    expect(st.workers()).toEqual([]);
    expect(st.messages().find((x: any) => x.roomMessage === "q:answer")?.attachments[0].name).toBe(file.name);
    st.stop();
  });
  it("M-4397 announces the sixth answer before folding, never on replay or expand", async () => {
    const { client, h } = fake([msg("q", 1)]);
    const st = thread.createRoomStore("g1", { client });
    const notices = listen(st);
    await until(() => st.loaded());
    for (const n of [1, 2, 3, 4, 5, 6, 6]) {
      const id = "a" + n;
      h["message.added"]({ roomId: "g1", message: msg(id, n + 1, { author: { kind: "agent", id, name: id }, answerTo: "q", stage: "answered" }) });
    }
    expect(st.messages().some((x: any) => x.roomMessage === "a6")).toBe(false);
    expect(notices).toEqual([1, 2, 3, 4, 5, 6].map(n => ({ sender: "a" + n, reply: false })));
    st.expand("q");
    expect(st.messages().some((x: any) => x.roomMessage === "a6")).toBe(true);
    expect(notices).toHaveLength(6);
    st.stop();
  });
  it("M-5127: the working line counts agents, not open questions (one agent on two questions is one)", async () => {
    const { workingLine } = await import("/ui/js/hub-room-working.js") as any;
    const ph = (id: string, seq: number, q: string, ex: string, name: string) =>
      msg(id, seq, { author: { kind: "agent", id: ex, name }, text: "", answerTo: q, stage: "working" });
    const { client, h } = fake([msg("q1", 1), msg("q2", 2)]);
    const st = thread.createRoomStore("g1", { client });
    await until(() => st.loaded());
    h["message.added"]({ roomId: "g1", message: ph("a1", 3, "q1", "e-atlas", "Atlas") });
    h["message.added"]({ roomId: "g1", message: ph("a2", 4, "q2", "e-atlas", "Atlas") });   // the same agent, a second question
    h["message.added"]({ roomId: "g1", message: ph("a3", 5, "q2", "e-bolt", "Bolt") });
    expect(st.workers().map((w: any) => w.name)).toEqual(["Atlas", "Bolt"]);
    expect(workingLine({ members: st.workers().map((w: any) => ({ ...w, presence: "working" })) })?.count).toBe(2);
    // Two different agents that happen to share a display name are still two.
    h["message.added"]({ roomId: "g1", message: ph("a4", 6, "q1", "e-atlas-2", "Atlas") });
    expect(st.workers()).toHaveLength(3);
    st.stop();
  });
  it("M-5127 (Prism r2): HTTP success first, the parent's update delayed — a manager's withdraw reads neutral; my relayed one stays mine", async () => {
    const working = (id: string, seq: number, q: string) => msg(id, seq, { author: { kind: "agent", id: "e-atlas", name: "Atlas" }, text: "", answerTo: q, stage: "working" });
    const history = [msg("sam", 1), working("w1", 2, "sam"),
      msg("relayed", 3, { author: { kind: "person", id: "me", name: "Me", via: { id: "e-x", name: "Helper", kind: "agent" } } }), working("w2", 4, "relayed")];
    const { client } = fake(history);
    client.room = async () => ({ ok: true, room, me: { id: "me", role: "manager" }, members: [], settings: {} });
    (client as any).withdrawRoomQuestion = async () => ({ ok: true, withdrawn: 1 });   // the stream's own update never comes here
    const st = thread.createRoomStore("g1", { client });
    await until(() => st.loaded());
    const lineOf = (q: string) => st.messages().find((x: any) => x.progressOf === q)?.text;
    expect((await st.withdraw("sam")).ok).toBe(true);
    expect(lineOf("sam")).toBe("This question was withdrawn.");
    expect((await st.withdraw("relayed")).ok).toBe(true);
    // The asker's attribution, as before this change (a relayed question's line names the person who asked), never neutral.
    expect(lineOf("relayed")).toBe("Withdrawn by the person who asked");
    st.stop();
  });
  it("M-5127 (Prism P2): an open thread drops the agent from its working line when its question is deleted", async () => {
    const reply = msg("a1", 2, { author: { kind: "agent", id: "e-atlas", name: "Atlas" }, text: "", answerTo: "q1", stage: "working" });
    const { client, h } = fake([msg("q1", 1), reply]);
    const st = thread.createRoomStore("g1", { client });
    await until(() => st.loaded());
    expect(st.workers().map((w: any) => w.name)).toEqual(["Atlas"]);
    // What the Hub emits for a delete now: the deleted question, then the answer it ended.
    h["message.updated"]({ roomId: "g1", message: msg("q1", 1, { removed: true, text: "" }) });
    h["message.updated"]({ roomId: "g1", message: { ...reply, stage: "not-answered" } });
    expect(st.workers()).toEqual([]);
    st.stop();
  });
  it("M-5127: Withdraw is offered on a question relayed for me or asked by my agent; a manager sees it on every open one", async () => {
    const working = (id: string, seq: number, q: string) => msg(id, seq, { author: { kind: "agent", id: "e-atlas", name: "Atlas" }, text: "", answerTo: q, stage: "working" });
    const history = [
      msg("relayed", 1, { author: { kind: "person", id: "me", name: "Me", via: { id: "e-x", name: "Helper", kind: "agent" } } }),
      msg("mine-agent", 2, { author: { kind: "agent", id: "e-mine", name: "Mine" }, canDeleteAsOwner: true }),
      msg("their-agent", 3, { author: { kind: "agent", id: "e-theirs", name: "Theirs" } }),
      msg("sam", 4),                                                                   // another member's question
      working("w1", 5, "relayed"), working("w2", 6, "mine-agent"), working("w3", 7, "their-agent"), working("w4", 8, "sam"),
    ];
    const member = fake(history);
    let st = thread.createRoomStore("g1", { client: member.client });
    await until(() => st.loaded());
    expect([...st.othersWithdrawable()].sort()).toEqual(["mine-agent", "relayed"]);
    expect(st.openQuestions()).toEqual([]);                                          // none typed by me: myOpenQuestion stays mine only
    st.stop();
    const manager = fake(history);
    manager.client.room = async () => ({ ok: true, room, me: { id: "me", role: "manager" }, members: [], settings: {} });
    st = thread.createRoomStore("g1", { client: manager.client });
    await until(() => st.loaded());
    expect([...st.othersWithdrawable()].sort()).toEqual(["mine-agent", "relayed", "sam", "their-agent"]);
    st.stop();
  });
  it("placeholders that arrive out of order, a person between answers, answers in place: drawn by sequence", async () => {
    const q = msg("q", 1, { mentions: ["all"], ask: { total: 3, answered: 0, working: 3, later: 0 } });
    const ph = (id: string, seq: number, name: string) => msg(id, seq, { author: { kind: "agent", id: `e-${id}`, name }, text: "", answerTo: "q", stage: "working" });
    const { client, h } = fake([q]);
    const st = thread.createRoomStore("g1", { client });
    await until(() => st.loaded());
    h["message.added"]({ roomId: "g1", message: ph("a3", 4, "C") });                       // events out of order
    h["message.added"]({ roomId: "g1", message: ph("a1", 2, "A") });
    h["message.added"]({ roomId: "g1", message: msg("human", 5, { text: "between" }) });
    h["message.added"]({ roomId: "g1", message: ph("a2", 3, "B") });
    for (const [id, seq, name] of [["a2", 3, "B"], ["a3", 4, "C"], ["a1", 2, "A"]] as const)   // answered in place, in another order
      h["message.updated"]({ roomId: "g1", message: { ...ph(id, seq, name), text: `${name} done`, stage: "answered" } });
    expect(st.raw().map((m: any) => m.id)).toEqual(["q", "a1", "a2", "a3", "human"]);
    expect(st.messages().filter((x: any) => x.role !== "status" && !x.action).map((x: any) => x.text)).toEqual(["q", "A done", "B done", "C done", "between"]);
    st.stop();
  });
  it("who is working on an answer: the answers still being worked on, as members (an agent, the room assistant by its kind)", async () => {
    const q = msg("q", 1, { mentions: ["all", "assistant"] });
    const { client, h } = fake([q]);
    const st = thread.createRoomStore("g1", { client });
    await until(() => st.loaded());
    h["message.added"]({ roomId: "g1", message: msg("a1", 2, { author: { kind: "agent", id: "e-a", name: "budget-check" }, text: "", answerTo: "q", stage: "working" }) });
    h["message.added"]({ roomId: "g1", message: msg("a2", 3, { author: { kind: "assistant", id: "asst", name: "房間助理" }, text: "", answerTo: "q", stage: "working" }) });
    h["message.added"]({ roomId: "g1", message: msg("a3", 4, { author: { kind: "agent", id: "e-b", name: "later-bot" }, text: "", answerTo: "q", stage: "queued" }) });
    expect(st.workers()).toEqual([{ kind: "agent", name: "budget-check", id: "e-a", at: expect.any(Number) }, { kind: "assistant", name: "房間助理", id: "asst", at: expect.any(Number) }]);
    expect(st.working()).toEqual(["budget-check", "房間助理"]);
    h["message.updated"]({ roomId: "g1", message: msg("a1", 2, { author: { kind: "agent", id: "e-a", name: "budget-check" }, text: "done", answerTo: "q", stage: "answered" }) });
    expect(st.workers()).toEqual([{ kind: "assistant", name: "房間助理", id: "asst", at: expect.any(Number) }]);
    st.stop();
  });
  it("M-3596: a 1:1 chat's status line — waiting and why, then working (from its answer row), gone with the answer", async () => {
    const { pg, fx, restore } = await roomPage("room-report");
    try {
      const room = fx.rooms.find((r: any) => r.id === "room-report")!, q = room.messages.find((m: any) => m.author.kind === "person")!;
      expect(pg.root.querySelector(".hub-room-page")!.getAttribute("data-room-kind")).toBe("direct");
      const name = pg.root.querySelector(".hub-room-page .hub-chat-head strong")!.textContent;
      const bar = () => pg.root.querySelector(".hub-room-page .work-bar") as any;
      const row = { id: `${q.id}:answer`, roomId: "room-report", at: q.at + 1, author: { kind: "agent", id: "exp-x", name }, text: "", mentions: [], answerTo: q.id };
      fx.emit("message.added", { roomId: "room-report", message: { ...row, stage: "queued", ahead: 1 } });
      await until(() => bar()?.classList.contains("awaiting"));
      // The fixture's agent is offline: that is the reason given (it outranks a question ahead).
      expect(bar().querySelector(".lbl").textContent).toBe(`Waiting: ${name} is offline; it gets your question when it's back`);
      fx.emit("message.updated", { roomId: "room-report", message: { ...row, stage: "working", startedAt: Date.now() - 65_000 } });
      // Handed, but the agent is offline: that wins over the timer (Prism #4400 P2).
      await until(() => bar()?.querySelector(".lbl")?.textContent?.startsWith("Offline:"));
      expect(bar().querySelector(".lbl").textContent).toBe(`Offline: ${name} continues with your question when it's back`);
      // Back and at it (the room's own update): working, its time since the hand-off.
      fx.emit("room.changed", { roomId: "room-report", room: { agent: { exposureId: "exp-x", owner: { name: "" }, presence: "working", reported: true } } });
      await until(() => bar()?.classList.contains("working"));
      expect(bar().querySelector(".lbl").textContent).toBe(`${name} is working on it`);
      expect(bar().querySelector(".elapsed").textContent).not.toBe("");
      fx.emit("message.updated", { roomId: "room-report", message: { ...row, replyTo: q.id, answerTo: undefined, text: "It's in the shared folder." } });
      await until(() => !bar());
      expect(bar()).toBeNull();
    } finally { restore(); }
  });

  it("without a sequence (a direct chat, an older Hub) the arrival order stays", async () => {
    const { client, h } = fake([msg("a", undefined), msg("b", undefined)]);
    const st = thread.createRoomStore("g1", { client });
    await until(() => st.loaded());
    h["message.added"]({ roomId: "g1", message: msg("c", undefined) });
    expect(st.raw().map((m: any) => m.id)).toEqual(["a", "b", "c"]);
    st.stop();
  });
});

describe("the shared renderer's mention labels (Hub-only opt-in)", () => {
  it("accents exact labels with a space, CJK or a hyphen as it accents @Notes; without labels nothing changes", async () => {
    const R = (globalThis as any).AgendChatRender || (await import("/assets/chat-render.js"), (globalThis as any).AgendChatRender);
    const html = R.renderMarkdown("@所有 Agent 和 @project-helper，@Notes", { mentionLabels: ["@所有 Agent", "@project-helper"] });
    expect(html).toContain('<span class="mention tg">@所有 Agent</span>');
    expect(html).toContain('<span class="mention tg">@project-helper</span>');
    expect(html).toContain('<span class="mention tg">@Notes</span>');
    const plain = R.renderMarkdown("@所有 Agent 和 @project-helper", {});
    expect(plain).not.toContain("@所有 Agent</span>");
  });
  it("a label inside an address or another word is not a mention (bounded on both sides, S-148); at a sentence's end it is", async () => {
    const R = (globalThis as any).AgendChatRender || (await import("/assets/chat-render.js"), (globalThis as any).AgendChatRender);
    const labels = { mentionLabels: ["@project-helper"] };
    for (const text of ["寄到 x@project-helper.com", "see a.@project-helper", "a-@project-helper", "@@project-helper", "@project-helpers", "@project-helper-2"])
      expect(R.renderMarkdown(text, labels), text).not.toContain('<span class="mention tg">@project-helper</span>');
    for (const text of ["@project-helper 看一下", "請 @project-helper。", "(@project-helper)", "@project-helper."])
      expect(R.renderMarkdown(text, labels), text).toContain('<span class="mention tg">@project-helper</span>');
  });
});

describe("the working bar's words come from workingLine (#3857, S-148)", () => {
  it("one agent by its name, several by their count, the room assistant by its own name; none: no bar", async () => {
    const W = await import("/ui/js/hub-room-working.js");
    const line = (ws: Array<{ kind: string; name: string }>) => W.workingLine({ members: ws.map((w) => ({ ...w, presence: "working" })) })?.text ?? null;
    expect(line([])).toBeNull();
    expect(line([{ kind: "agent", name: "budget-check" }])).toMatch(/budget-check/);
    expect(line([{ kind: "agent", name: "a" }, { kind: "agent", name: "b" }])).toMatch(/2/);
    expect(line([{ kind: "assistant", name: "Hub assistant" }])).not.toMatch(/Hub assistant/);
  });
});

describe("a room on the page", () => {
  it("the header, the shared thread with authors and progress; send an @all: its bar, then the message and its line arrive", async () => {
    const W = await import("/ui/js/hub-room-working.js");
    const { pg, fx, restore } = await roomPage("room-weekly");
    try {
      expect(pg.root.querySelector(".hub-room-page")!.getAttribute("data-room-kind")).toBe("group");
      expect(pg.root.querySelector(".hub-room-page .hub-chat-head strong")!.textContent).toBe("每週主管會議");
      // Another person's @ of an agent is accented once the room's members are known (the labels are read live).
      const chen = msgs(pg).find((m) => (m.textContent || "").includes("剛剛那一點再說清楚")) as any;
      expect(chen.querySelector(".mention")?.textContent).toBe("@project-helper");
      // A room's own line (created …): no message tools, Copy included (Lumen).
      expect([...pg.root.querySelectorAll(".hub-room-page .thread .status-line")].every((el: any) => !el.querySelector(".msg-tools"))).toBe(true);
      expect(msgs(pg).filter((m) => m.classList.contains("user") && m.querySelector(".sender").textContent === "You")).not.toHaveLength(0);
      expect(pg.root.querySelector(".hub-room-page .hub-room-hint")!.textContent).toContain("seen only by people in the room");
      // The working bar: who is on an answer now (project-helper's answer row arrives, still being worked on), worded by
      // workingLine() (S-148); none before it.
      expect(pg.root.querySelector(".hub-room-page .work-bar.working")).toBeNull();
      const asked = fx.rooms.find((r: any) => r.id === "room-weekly")!.messages.find((m: any) => m.mentions?.includes("all"))!;
      fx.emit("message.added", { roomId: "room-weekly", message: { id: "ans-ph", roomId: "room-weekly", at: Date.now(), author: { kind: "agent", id: "exp-01", name: "project-helper" },
        text: "", mentions: [], replyTo: asked.id, answerTo: asked.id, stage: "working" } });
      await until(() => pg.root.querySelector(".hub-room-page .work-bar.working"));
      expect(pg.root.querySelector(".hub-room-page .work-bar.working .lbl")?.textContent).toBe(W.workingLine({ members: [{ kind: "agent", name: "project-helper", presence: "working" }] }).text);
      const box = pg.root.querySelector(".hub-room-page #msgIn, .hub-room-page textarea") as any;
      box.value = "@"; box.selectionStart = 1; fire(box, "input"); await settle(5);
      expect([...pg.root.querySelectorAll(".hub-room-page .cmd-palette .cmd-name")].slice(0, 2).map((x: any) => x.textContent.trim())).toEqual(["@All agents", "@Room assistant"]);
      fire(box, "keydown", { key: "Enter" }); await settle(5);
      expect(box.value).toBe("@All agents ");
      expect(pg.root.querySelector(".hub-room-page .hub-room-allbar")!.textContent).toBe("12 agents, 7 online, 5 will answer after they come online");
      box.value = "@All agents please report"; fire(box, "input"); await settle(5);
      fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
      await until(() => msgs(pg).some((m) => m.textContent.includes("please report")));
      expect(msgs(pg).some((m) => m.textContent.includes("please report"))).toBe(true);
    } finally { restore(); }
  });
  // Lumen (spec §3, S-150): the header's menu holds Room settings (managers) and Leave room (everyone).
  const headerMenu = async (pg: AppPage) => {
    await until(() => pg.root.querySelector(".hub-room-page .hub-room-menu > button"));
    const trigger = pg.root.querySelector(".hub-room-page .hub-room-menu > button") as any;
    fire(trigger, "pointerdown"); fire(trigger, "click"); await settle(5);
    return [...pg.root.querySelectorAll(".hub-room-page .hub-room-menu [role=menuitem]")].map((b: any) => b.textContent.trim());
  };
  it("a room manager's header menu: Room settings, Leave room, and Withdraw all waiting last (when waiting); the members toggle is the team icon", async () => {
    const mgr = await roomPage("room-weekly");
    try {
      expect(await headerMenu(mgr.pg)).toEqual(["Room settings", "Leave room", "Open in a new window", "Withdraw all waiting"]);   // M-5858 (rule 15): destructive bulk withdraw last, with divider above it
      expect(mgr.pg.root.querySelector(".hub-room-page .hub-room-menu > button")!.getAttribute("aria-label")).toBe("Menu");
      expect(mgr.pg.root.querySelector(".hub-room-page .hub-chat-head")!.textContent).not.toContain("\u{1F465}");
    } finally { mgr.restore(); }
  });
  it("a room member's header menu has Leave room only (no Room settings)", async () => {
    const member = await roomPage("room-rd");
    try {
      expect(await headerMenu(member.pg)).toEqual(["Leave room", "Open in a new window"]);
    } finally { member.restore(); }
  });
  it("「Show the other N」 opens a question's remaining answers in place (the thread's own click)", async () => {
    const { pg, restore } = await roomPage("room-weekly");
    try {
      const answers = () => msgs(pg).filter((m) => m.querySelector('.sender [data-room-source="agend"]') && /進度/.test(m.textContent)).length;
      expect(answers()).toBe(3);
      const btn = pg.root.querySelector(".hub-room-page .thread .st-action") as any;
      expect(btn.textContent).toBe("Show 3 more");
      fire(btn, "click"); await until(() => answers() === 6);
      // The fold link is gone; what stays under the last answer is 「請房間助理整理」 (spec §10, S-150).
      expect([answers(), [...pg.root.querySelectorAll(".hub-room-page .thread .st-action")].map((b: any) => b.textContent)]).toEqual([6, ["Ask the room assistant to summarise"]]);
    } finally { restore(); }
  });
  it("members may not @all here: the refusal is worded, no resend offered", async () => {
    const { pg, restore } = await roomPage("room-rd");
    try {
      const st = await thread.createRoomStore("room-rd", { client: client.hubClient() });
      await until(() => st.loaded());
      const r = await st.send("@All agents", { mentions: ["all"] });
      expect(composer.refusalText(r)).toBe("Only a room manager can @All agents in this room.");
      st.stop();
    } finally { restore(); }
  });
  it.each(["en", "zh-TW"])("M-3311 (2): a passage selected in a room message shows the Fleet chat's Quote (%s); its click puts it in the room's box", async (lang) => {
    const { pg, restore } = await roomPage("room-weekly", lang);
    try {
      const md = [...pg.root.querySelectorAll(".hub-room-page .thread .msg .md")].find((e: any) => (e.textContent || "").trim()) as any;
      const walk = (n: any): any => (n.nodeType === 3 && n.data.trim() ? n : [...(n.childNodes || [])].map(walk).find(Boolean) || null);
      const words = walk(md), passage = words.data.trim().slice(0, 6);
      const doc = pg.document as any;
      doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1, toString: () => passage,
        getRangeAt: () => ({ startContainer: words, endContainer: words, getClientRects: () => [{ left: 100, right: 300, top: 200, bottom: 220, width: 200, height: 20 }] }),
        removeAllRanges() {} });
      fire(doc, "selectionchange"); await new Promise((r) => setTimeout(r, 200)); await settle(5);
      const pill = doc.querySelector(".quote-pop button") as any;
      expect(pill?.textContent).toBe(lang === "en" ? "Quote" : "引用");
      // M-4399: my @all question in this room still has answers waiting, so the empty box's button is Withdraw, not Send.
      expect((pg.root.querySelector(".hub-room-page #sendBtn") as any).className, "an empty box: Withdraw, not Send").toContain("is-stop");
      pill.click(); await settle(10);
      expect((pg.root.querySelector(".hub-room-page #msgIn") as any).value).toBe(`> ${passage}\n`);
      // Fable on #4155: through the box's own typing path — the composer's state took the quote, so Send is on.
      expect((pg.root.querySelector(".hub-room-page #sendBtn") as any).disabled).toBe(false);
      expect((pg.root.querySelector(".hub-room-page #sendBtn") as any).className).not.toContain("is-stop");
    } finally { restore(); }
  });
  it("M-3311 (2): no Quote in a room that is closed (archived)", async () => {
    const closed = await roomPage("room-archived");
    try {
      const pg = closed.pg;
      await until(() => [...pg.root.querySelectorAll(".hub-room-page .thread .msg .md")].some((e: any) => (e.textContent || "").trim()));
      const md = [...pg.root.querySelectorAll(".hub-room-page .thread .msg .md")].find((e: any) => (e.textContent || "").trim()) as any;
      const walk = (n: any): any => (n.nodeType === 3 && n.data.trim() ? n : [...(n.childNodes || [])].map(walk).find(Boolean) || null);
      const words = walk(md), doc = pg.document as any;
      doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1, toString: () => words.data.trim().slice(0, 4),
        getRangeAt: () => ({ startContainer: words, endContainer: words, getClientRects: () => [{ left: 100, right: 300, top: 200, bottom: 220, width: 200, height: 20 }] }), removeAllRanges() {} });
      fire(doc, "selectionchange"); await new Promise((r) => setTimeout(r, 200)); await settle(5);
      expect(doc.querySelector(".quote-pop")).toBeNull();
    } finally { closed.restore(); }
  });
  it("M-3308: Ctrl+V of a screenshot, an unnamed clipboard picture, a copied file or a long text attaches it, as the Fleet chat does", async () => {
    const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    const got: File[][] = [];
    await pg.mount(h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail, attach: { title: "Attach files", onFiles: async (l: File[]) => { got.push([...l]); } } })); await settle(5);
    const box = pg.root.querySelector("#msgIn") as any;
    const paste = (files: File[], text = "") => fire(box, "paste", { clipboardData: { files, getData: () => text } });
    const shot = new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" });
    expect([paste([shot]).defaultPrevented, got.at(-1)!.map((f) => f.name)]).toEqual([true, ["image.png"]]);
    // A screen capture's picture with no name: the Hub refuses an upload without one — it is named by its type.
    paste([new File([new Uint8Array([1])], "", { type: "image/png" })]);
    expect(got.at(-1)!.map((f) => [/^screenshot-\d{14}\.png$/.test(f.name), f.type])).toEqual([[true, "image/png"]]);
    paste([new File(["x"], "notes.txt", { type: "text/plain" })]);
    expect(got.at(-1)!.map((f) => f.name)).toEqual(["notes.txt"]);
    // Past 4,000 characters a text paste goes as a text file (the Fleet chat's rule); a short one stays text in the box.
    const long = paste([], "y".repeat(4001));
    expect([long.defaultPrevented, /^pasted-\d{14}\.txt$/.test(got.at(-1)![0]!.name), await got.at(-1)![0]!.text()]).toEqual([true, true, "y".repeat(4001)]);
    const n = got.length, short = paste([], "y".repeat(4000));
    expect([short.defaultPrevented, got.length]).toEqual([false, n]);
    // A file with text beside it (a copy from an office app): the file is attached and the text still goes in.
    expect(paste([shot], "caption").defaultPrevented).toBe(false);
  });
  it("M-3308: a room that takes no files leaves a paste to the box (nothing attached, nothing stopped)", async () => {
    const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    await pg.mount(h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail })); await settle(5);
    const box = pg.root.querySelector("#msgIn") as any;
    expect(fire(box, "paste", { clipboardData: { files: [new File(["x"], "image.png", { type: "image/png" })], getData: () => "" } }).defaultPrevented).toBe(false);
    expect(composer.pastedFile(new File(["x"], "named.png", { type: "image/png" })).name).toBe("named.png");
  });
  it("the members panel's 「在這裡 @ 它」 puts the mention into the box, after what is there", async () => {
    const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    const insert: { current: any } = { current: null };
    await pg.mount(h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail, insertRef: insert })); await settle(5);
    const box = pg.root.querySelector("#msgIn") as any;
    box.value = "Thanks"; fire(box, "input"); await settle(5);
    insert.current("@project-helper"); await settle(5);
    expect(box.value).toBe("Thanks @project-helper ");
    insert.current("@test-runner"); await settle(5);
    expect(box.value).toBe("Thanks @project-helper @test-runner ");
  });
  it.each([false,true])("personal questions use their owner's independent-run empty state (Answer only=%s)",async answerOnly=>{
    const {pg,restore}=await roomPage("room-helper","en",answerOnly);
    try{
      const hint=pg.root.querySelector(".hub-room-empty .empty-hint")?.textContent??"";
      expect(hint).toContain("It runs on Alex's computer");expect(hint).toContain("Each question is answered on its own");
      expect(hint).not.toContain("project-helper");expect(hint).not.toContain("shares its one conversation");
    }finally{restore();}
  });
  it("the Hub assistant's 1:1, first opened: what it is, in its own words (spec §10)", async () => {
    const { pg, restore } = await roomPage("room-assistant", "zh-TW");
    try {
      await until(() => pg.root.querySelector(".hub-room-page .hub-assistant-empty"));
      expect(pg.root.querySelector(".hub-room-page .hub-assistant-empty")!.textContent).toContain("這是 Hub 提供的 AI 助理。它讀不到你的電腦，也讀不到其他房間。");
      expect(pg.root.querySelector(".hub-room-page .hub-assistant-empty")!.textContent).toContain("Hub 助理");   // the shared Empty: its title
      expect(pg.root.querySelector(".hub-room-page .hub-room-hint")).toBeNull();                       // a 1:1: no @ needed
      // Named by its flag in the viewer's words, never by its stored English name (Ridge on #3864).
      expect(pg.root.querySelector(".hub-room-page .hub-chat-head strong")!.textContent).toBe("Hub 助理");
      expect(pg.root.querySelector(".hub-room-page .composer-ph")!.textContent).toBe("問 Hub 助理");          // not the room prompt (Lumen)
      expect(pg.root.querySelector(".hub-room-page")!.textContent).not.toContain("Hub assistant");
    } finally { restore(); }
  });
  it("M-3117: under the thread, the Fleet chat's dock — the box in its column, the hint on the line under it; the box has the focus", async () => {
    const { pg, restore } = await roomPage("room-weekly");
    try {
      const col = pg.root.querySelector(".hub-room-page .hub-chat-main > .dock.hub-dock > .dock-col") as any;
      expect(col, "the dock's column").toBeTruthy();
      expect([...col.children].map((n: any) => n.className.split(" ")[0])).toEqual(["work-bar", "composer-box", "composer-row"]);
      // Four of the agents its @all asked are paused or away (M-5466).
      expect(col.querySelector(".work-bar .lbl")!.textContent).toBe("4 agents can't answer right now. They get the question when they're back.");
      expect(col.querySelector(".composer-row .hint.hub-room-hint")!.textContent).toBe("Messages with no @agent are seen only by people in the room; agents will not answer.");
      expect(col.querySelector(".composer-box .hub-room-hint")).toBeNull();
      expect(pg.document.activeElement).toBe(col.querySelector("textarea"));
    } finally { restore(); }
  });
  it("M-3117: the composer's Attach and waiting files (M-3125's slot) — ＋ left of the box, the files first in it; neither: no Attach", async () => {
    const detail = { room: { id: "room-x", kind: "group", name: "X" }, me: { id: FIXTURE_ME.id, role: "member" }, members: [], settings: {} };
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    await pg.mount(h("div", {}, h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail }),
      h("div", { class: "with" }, h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail, attach: { title: "Attach files", onFiles() {} },
        pending: h("div", { class: "pending-files" }, "a.png") }))));
    await settle(3);
    const [plain, withFiles] = [...pg.root.querySelectorAll(".composer-box")] as any[];
    expect([plain.querySelector("#attachBtn"), plain.querySelector(".pending-files")]).toEqual([null, null]);
    expect(withFiles.firstElementChild.className).toBe("pending-files");
    const row = withFiles.querySelector(".composer") as any;
    expect([row.firstElementChild.id, withFiles.querySelector("#attachBtn").getAttribute("aria-label")]).toEqual(["attachBtn", "Attach files"]);
  });
  it("M-3117: the stylesheet — no Hub copy of the thread's rule; a phone's hairline box and full-size Send; the room hint stays on a phone", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-chat.css"), "utf8");
    expect(css).not.toMatch(/\.hub-scroller \.thread\s*\{/);
    expect(css).toContain(".hub-dock .composer-box { border: 1px solid var(--border); }");
    expect(css).toContain(".hub-dock .composer .btn-send { width: var(--tap); min-width: var(--tap); min-height: var(--tap); }");
    expect(css).toContain(".hub-room-page .composer-row .hub-room-hint { display: inline; white-space: normal; }");
  });
  it("S-152: a message's menu, as the Fleet chat's — right-click (a phone's long press): Reply, Add reaction (M-3127), Copy text, Copy link (M-3311); Reply opens the reply bar", async () => {
    const { pg, restore } = await roomPage("room-weekly");
    try {
      const msg = msgs(pg).filter((m) => !m.classList.contains("status-line")).at(-1);
      fire(msg.querySelector(".body"), "contextmenu"); await settle(3);
      const menu = pg.document.querySelector(".msg-menu") as any;
      // M-3127: a room message also takes a reaction — the menu's React opens the quick picker under it (a phone's way).
      // M-5858 / M-5380: room-weekly's last message is an open waiting question (ask.working=1), so the manager also sees Withdraw this question.
      expect([...menu.querySelectorAll("button")].map((b: any) => b.textContent)).toEqual(["Reply", "Withdraw this question", "Add reaction", "Copy text", "Copy link"]);
      // M-3311 (3): Copy link copies the message's address (the room, and the message a search hit opens: `&m=`).
      const copied: string[] = [], nav = (globalThis as any).navigator, was = Object.getOwnPropertyDescriptor(nav, "clipboard");
      Object.defineProperty(nav, "clipboard", { value: { writeText: async (v: string) => { copied.push(v); } }, configurable: true });
      try {
        fire(menu.querySelector('[data-item="copyLink"]'), "click"); await settle(6);
        expect(copied.at(-1) ?? "").toMatch(/\/ui\/hub\?room=room-weekly&m=[A-Za-z0-9-]+$/);
      } finally { if (was) Object.defineProperty(nav, "clipboard", was); else delete nav.clipboard; }
      fire(msg.querySelector(".body"), "contextmenu"); await settle(3);
      fire(pg.document.querySelector('.msg-menu [data-item="react"]') as any, "click"); await settle(4);
      expect(pg.document.querySelector(".msg-menu")).toBeNull();
      expect(msg.querySelector(".react-pick .react-opt")).toBeTruthy();
      fire(msg.querySelector(".body"), "contextmenu"); await settle(3);
      fire(pg.document.querySelector('.msg-menu [data-item="reply"]') as any, "click"); await settle(4);
      expect(pg.document.querySelector(".msg-menu")).toBeNull();
      expect(pg.root.querySelector(".hub-room-page .reply-bar")).toBeTruthy();
    } finally { restore(); }
  });
  it.each(["en", "zh-TW"])("M-3311 (3): the room menu's Full width (%s, a desk) widens the conversation and is kept on this device", async (lang) => {
    const { pg, restore } = await roomPage("room-weekly", lang);
    try {
      const page = pg.root.querySelector(".hub-room-page") as any;
      expect(page.getAttribute("data-width")).toBeNull();
      fire(pg.root.querySelector(".hub-room-menu button") as any, "click"); await settle(4);
      const items = () => [...pg.document.querySelectorAll(".menu-list [role^=menuitem]")] as any[];
      const full = items().find((b) => (b.textContent || "").includes(lang === "en" ? "Full width" : "全寬"));
      expect(full?.getAttribute("role")).toBe("menuitemcheckbox");
      expect(full?.getAttribute("aria-checked")).toBe("false");
      fire(full, "click"); await settle(6);
      expect([page.getAttribute("data-width"), (globalThis as any).localStorage.getItem("agend_hub_chat_wide")]).toEqual(["full", "on"]);
      // A checkbox item keeps the menu open (the Fleet's): toggled again from it.
      fire(items().find((b) => (b.textContent || "").includes(lang === "en" ? "Full width" : "全寬")), "click"); await settle(6);
      expect([page.getAttribute("data-width"), (globalThis as any).localStorage.getItem("agend_hub_chat_wide")]).toEqual([null, null]);
    } finally { restore(); }
  });
  it.each([["en", "Enter to send · Shift+Enter for a new line"], ["zh-TW", "Enter 送出 · Shift+Enter 換行"]])("M-3311 (3): under the box, the Fleet chat's Enter hint (%s), then the room's @agent hint", async (lang, hint) => {
    const { pg, restore } = await roomPage("room-weekly", lang);
    try {
      const hints = [...pg.root.querySelectorAll(".hub-room-page .composer-row .hint")].map((h: any) => h.textContent);
      expect(hints).toEqual([hint, (await import("/ui/js/hub-room-strings.js") as any).hroom("composerHint")]);
    } finally { restore(); }
  });
  it.each(["en", "zh-TW"])("M-3311 (4): a phone's room header is one row — text size and Notify move into ⋯ (%s); no Full width there", async (lang) => {
    const { pg, restore } = await roomPage("room-weekly", lang, undefined, { matchNarrow: true });
    try {
      fire(pg.root.querySelector(".hub-room-menu button") as any, "click"); await settle(4);
      const items = () => [...pg.document.querySelectorAll(".menu-list [role^=menuitem]")].map((b: any) => (b.textContent || "").trim()).filter(Boolean);
      const sizeLabel = (k: string) => i18n.t("app.textSize", i18n.t(`app.textSize_${k}`));
      const header = await import("/assets/header-tools.js") as any, before = header.textSizeStore.get().size;
      expect(items()).toContain(sizeLabel(before));
      expect(items().some((x: string) => x.includes(lang === "en" ? "Full width" : "全寬")), "Full width is a desk's").toBe(false);
      const item = [...pg.document.querySelectorAll(".menu-list [role^=menuitem]")].find((b: any) => (b.textContent || "").trim() === sizeLabel(before)) as any;
      fire(item, "click"); await settle(4);
      expect(header.textSizeStore.get().size).not.toBe(before);
      header.setTextSize(before);
    } finally { restore(); }
  });
  it("M-3311 (#4162 review): a phone's ⋯ has Notify where the browser can notify; its click turns it on", async () => {
    const needs = await import("/assets/app-needs.js") as any, strings = await import("/ui/js/hub-room-strings.js") as any;
    const { pg, restore } = await roomPage("room-weekly", "en", undefined, { matchNarrow: true, before: () => {
      g.Notification = Object.assign(function Notification() {}, { permission: "granted", requestPermission: async () => "granted" });
      Object.defineProperty(g, "isSecureContext", { value: true, configurable: true, writable: true });
    } });
    try {
      expect(needs.notifySupport()).toBe("ok");
      fire(pg.root.querySelector(".hub-room-menu button") as any, "click"); await settle(4);
      const item = () => [...pg.document.querySelectorAll(".menu-list [role^=menuitem]")].find((b: any) => (b.textContent || "").trim() === strings.hroom("notifyTitle")) as any;
      expect(item()?.getAttribute("role")).toBe("menuitemcheckbox");
      expect(item()?.getAttribute("aria-checked")).toBe("false");
      fire(item(), "click"); await settle(6);
      expect(needs.notifyStore.get().state).toBe("on");
      expect(item()?.getAttribute("aria-checked")).toBe("true");
    } finally { await needs.setNotify(false); delete g.Notification; restore(); }
  });
  it("M-3311 (#4162 review): a desk window narrowed to a phone's width with ⋯ open — it gains text size and drops Full width at once (and back)", async () => {
    let narrow = false; const heard = new Set<() => void>();
    const mq = (q: string) => ({ get matches() { return narrow && /max-width/.test(q); }, addEventListener: (_t: string, f: () => void) => { heard.add(f); }, removeEventListener: (_t: string, f: () => void) => { heard.delete(f); } });
    const { pg, restore } = await roomPage("room-weekly", "en", undefined, { matchMedia: mq });
    try {
      const items = () => [...pg.document.querySelectorAll(".menu-list [role^=menuitem]")].map((b: any) => (b.textContent || "").trim());
      const toggle = async () => { fire(pg.root.querySelector(".hub-room-menu button") as any, "click"); await settle(4); };
      const resize = async (on: boolean) => { narrow = on; for (const f of [...heard]) f(); await settle(4); };
      const seen = () => [items().some((x) => /Text size/.test(x)), items().includes("Full width")];
      // Opening ⋯ draws the page again (it read the width then); a resize while it is open is the case that needs the listener.
      await toggle(); expect(seen()).toEqual([false, true]);
      await resize(true); expect(seen()).toEqual([true, false]);
      await resize(false); expect(seen()).toEqual([false, true]);
    } finally { restore(); }
  });
  it("M-3311 (#4159 review): a room row's Copy link — only a message with an address (its room message id); none otherwise", () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly" }), linkOf = thread.roomLinkOf("room-weekly");
    try {
      expect(linkOf({ id: 7, role: "user", roomMessage: "m-1" })).toBe("http://127.0.0.1:19280/ui/hub?room=room-weekly&m=m-1");
      expect([linkOf({ id: 8, role: "user", text: "sending…" }), linkOf({ id: 9, role: "status", text: "" }), linkOf(null)]).toEqual([null, null, null]);
    } finally { pg.restore(); }
  });
  it("M-3311 (4): a desk keeps its header's text size and Notify buttons; its ⋯ has no text size item", async () => {
    const { pg, restore } = await roomPage("room-weekly");
    try {
      expect(pg.root.querySelector(".hub-room-page .hub-head-tools .hd-text")).toBeTruthy();
      fire(pg.root.querySelector(".hub-room-menu button") as any, "click"); await settle(4);
      expect([...pg.document.querySelectorAll(".menu-list [role^=menuitem]")].some((b: any) => /Text size/.test(b.textContent || ""))).toBe(false);
    } finally { restore(); }
  });
  // M-3340 (the user: personal pins): the Fleet chat's pin UX in a room — mine only, kept by a Hub with room-pins-v1.
  const PINS = ["rooms-v1", "attachments-v1", "room-pins-v1"];
  const menuOf = async (pg: AppPage, msg: any) => { fire(msg.querySelector(".body"), "contextmenu"); await settle(3); return [...pg.document.querySelectorAll(".msg-menu button")] as any[]; };
  it.each([["en", "Pin", "Pinned messages", "Only you see your pins."], ["zh-TW", "釘選", "釘選的訊息", "只有你看得到你的釘選。"]])("M-3340: Pin in a message's menu (%s); the header's 📌 and ⋯ list it; the list says only I see it, shows the message, × unpins", async (lang, pinWord, title, only) => {
    const { pg, fx, restore } = await roomPage("room-weekly", lang, undefined, { features: PINS });
    try {
      const msg = msgs(pg).filter((m) => !m.classList.contains("status-line")).at(-1);
      expect(pg.root.querySelector(".hub-room-pins-btn"), "nothing pinned: no 📌").toBeNull();
      const items = await menuOf(pg, msg);
      const pinItem = items.find((b) => b.textContent === pinWord);
      expect(pinItem, items.map((b) => b.textContent).join("|")).toBeTruthy();
      fire(pinItem, "click"); await settle(8);
      expect(fx.pinCalls.map((c: any) => c[0])).toEqual(["PUT"]);
      const btn = pg.root.querySelector(".hub-room-pins-btn") as any;
      expect(btn?.textContent).toBe("1");
      fire(pg.root.querySelector(".hub-room-menu button") as any, "click"); await settle(4);
      expect([...pg.document.querySelectorAll(".menu-list [role^=menuitem]")].map((b: any) => (b.textContent || "").trim())).toContain(`${title} · 1`);
      fire(pg.root.querySelector(".hub-room-menu button") as any, "click"); await settle(3);
      fire(btn, "click"); await settle(4);
      const dlg = pg.document.querySelector(".hub-room-pins-dlg") as any;
      expect(dlg.querySelector(".hub-room-pins-only").textContent).toBe(only);
      expect(dlg.querySelectorAll(".chat-pin")).toHaveLength(1);
      expect((await menuOf(pg, msg)).some((b) => b.textContent === (lang === "en" ? "Unpin" : "取消釘選")), "pinned: the menu says Unpin").toBe(true);
      fire(pg.document.querySelector('.msg-menu [data-item="unpin"]') ?? pg.document.body, "keydown", { key: "Escape" }); await settle(2);
      fire(dlg.querySelector(".chat-pin-x"), "click"); await settle(8);
      expect(fx.pinCalls.map((c: any) => c[0])).toEqual(["PUT", "DELETE"]);
      expect(pg.root.querySelector(".hub-room-pins-btn")).toBeNull();
    } finally { restore(); }
  });
  it("M-3340: a pin's row shows its message in the room (the thread reveals it) and closes the list", async () => {
    const { pg, restore } = await roomPage("room-weekly", "en", undefined, { features: PINS });
    try {
      const msg = msgs(pg).filter((m) => !m.classList.contains("status-line")).at(-1);
      fire((await menuOf(pg, msg)).find((b) => b.textContent === "Pin"), "click"); await settle(8);
      fire(pg.root.querySelector(".hub-room-pins-btn") as any, "click"); await settle(4);
      fire(pg.document.querySelector(".hub-room-pins-dlg .chat-pin-go") as any, "click"); await settle(4);
      await new Promise((r) => setTimeout(r, 80)); await settle(4);
      expect(pg.document.querySelector(".hub-room-pins-dlg")).toBeNull();
      expect(msg.classList.contains("flash"), "revealed: flashed (the thread's reveal)").toBe(true);
    } finally { restore(); }
  });
  it("M-4395: the Hub assistant's one-to-one — Pin in a message's menu, the 📌 counts it, Unpin from the list; mine only (PUT/DELETE on its room)", async () => {
    const { pg, fx, restore } = await roomPage("room-assistant", "en", undefined, { features: PINS });
    try {
      const box = pg.root.querySelector(".hub-room-page textarea") as any;
      box.value = "Where are this week's notes?"; fire(box, "input"); await settle(4);
      fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
      await until(() => msgs(pg).some((m) => !m.classList.contains("status-line") && (m.textContent || "").includes("this week's notes") && m.getAttribute("data-key")));
      const msg = msgs(pg).filter((m) => !m.classList.contains("status-line") && (m.textContent || "").includes("this week's notes")).at(-1);
      expect(pg.root.querySelector(".hub-room-pins-btn"), "nothing pinned: no 📌").toBeNull();
      fire((await menuOf(pg, msg)).find((b) => b.textContent === "Pin"), "click"); await settle(8);
      expect(fx.pinCalls.map((c: any) => [c[0], c[1]])).toEqual([["PUT", "room-assistant"]]);
      expect((pg.root.querySelector(".hub-room-pins-btn") as any)?.textContent).toBe("1");
      fire(pg.root.querySelector(".hub-room-pins-btn") as any, "click"); await settle(4);
      const dlg = pg.document.querySelector(".hub-room-pins-dlg") as any;
      expect(dlg.querySelectorAll(".chat-pin")).toHaveLength(1);
      fire(dlg.querySelector(".chat-pin-x"), "click"); await settle(8);
      expect(fx.pinCalls.map((c: any) => c[0])).toEqual(["PUT", "DELETE"]);
      expect(pg.root.querySelector(".hub-room-pins-btn")).toBeNull();
    } finally { restore(); }
  });
  it("M-4395: an agent's one-to-one (an ask chat) — Pin in a message's menu, the 📌 counts it, Unpin from the list; on its own room", async () => {
    const { pg, fx, restore } = await roomPage("room-helper", "en", undefined, { features: PINS });
    try {
      const msg = msgs(pg).filter((m) => !m.classList.contains("status-line")).at(-1);
      expect(pg.root.querySelector(".hub-room-pins-btn"), "nothing pinned: no 📌").toBeNull();
      fire((await menuOf(pg, msg)).find((b) => b.textContent === "Pin"), "click"); await settle(8);
      expect(fx.pinCalls.map((c: any) => [c[0], c[1]])).toEqual([["PUT", "room-helper"]]);
      expect((pg.root.querySelector(".hub-room-pins-btn") as any)?.textContent).toBe("1");
      fire(pg.root.querySelector(".hub-room-pins-btn") as any, "click"); await settle(4);
      const dlg = pg.document.querySelector(".hub-room-pins-dlg") as any;
      expect(dlg.querySelectorAll(".chat-pin")).toHaveLength(1);
      fire(dlg.querySelector(".chat-pin-x"), "click"); await settle(8);
      expect(fx.pinCalls.map((c: any) => c[0])).toEqual(["PUT", "DELETE"]);
      expect(pg.root.querySelector(".hub-room-pins-btn")).toBeNull();
    } finally { restore(); }
  });
  it("M-3340: a Hub without room-pins-v1 (an older one): no Pin, no 📌, and its pins are never asked for", async () => {
    const asked: string[] = [];
    const { pg, restore } = await roomPage("room-weekly", "en", undefined, { before: () => { const f = g.fetch; g.fetch = (u: string, i?: any) => { asked.push(String(u)); return f(u, i); }; } });
    try {
      const msg = msgs(pg).filter((m) => !m.classList.contains("status-line")).at(-1);
      expect((await menuOf(pg, msg)).map((b) => b.textContent)).toEqual(["Reply", "Withdraw this question", "Add reaction", "Copy text", "Copy link"]);
      expect([pg.root.querySelector(".hub-room-pins-btn"), asked.some((u) => u.includes("/pins"))]).toEqual([null, false]);
    } finally { restore(); }
  });
  it("an archived room: the dock says so (a banner, as a closed chat's), nothing to send", async () => {
    const { pg, restore } = await roomPage("room-archived");
    try {
      await until(() => pg.root.querySelector(".hub-room-page .hub-dock .hub-banner"));
      expect(pg.root.querySelector(".hub-room-page .hub-dock .hub-banner")!.textContent).toBe("This room is archived; you can't send messages.");
      expect(pg.root.querySelector(".hub-room-page .composer-box")).toBeNull();
      expect(pg.root.querySelector(".hub-room-page textarea")).toBeNull();
    } finally { restore(); }
  });
});

it.each(["en","zh-TW"])("H6 missing-answer notice has locale-specific punctuation (%s)",lang=>{
  i18n.setLang(lang,{store:false});
  const input={id:"missing",roomId:"room",at:1,sequence:1,author:{kind:"agent",id:"notes",name:"Notes"},text:"",mentions:[],stage:"not-answered",reasonCode:"finished-without-answer"};
  const rows=thread.toThreadMessages([input],{meId:"reader",ids:new Map()});
  expect(rows[0].text).toBe(lang==="en"?"Notes finished without replying to this. You can ask again.":"Notes 處理完了，但沒有回覆這則。可以再問一次。");
});

it.each(["en","zh-TW"])("M-3639: muted direct chat keeps old posts and shows a named persistent notice (%s)",async lang=>{
 const {pg,fx,restore}=await roomPage("room-helper",lang);
 try{const before=msgs(pg).length,room=fx.rooms.find(r=>r.id==="room-helper")!;
  fx.emit("room.changed",{roomId:room.id,room:{directMessagesMuted:true}});
  await until(()=>pg.root.querySelector('.hub-dock .note[role="status"]'));
  const line=pg.root.querySelector('.hub-dock .note[role="status"]')!;
  expect(line.textContent).toContain(room.name);expect(line.textContent).toContain(lang==="en"?"your questions still get answers":"主動發來的訊息；你問的問題仍會回答");expect(msgs(pg).length).toBe(before);
  fx.emit("room.changed",{roomId:room.id,room:{directMessagesMuted:false}});await until(()=>!pg.root.querySelector('.hub-dock .note[role="status"]'));expect(pg.root.querySelector('.hub-dock .note[role="status"]')).toBeNull();
 }finally{restore();}
});
it("M3938 current direct threads show delivered text and neutral no-reply without error ticks",()=>{
 i18n.setLang("en",{store:false});const person={kind:"person",id:"me",name:"Reader"},agent={kind:"agent",id:"notes",name:"Notes"};
 const q={id:"q",roomId:"r",at:1,author:person,text:"Example question",mentions:["notes"],ask:{total:1,answered:0,working:1,later:0}};
 const waiting={id:"a",roomId:"r",at:2,author:agent,text:"",mentions:[],answerTo:"q",stage:"working"};
 const delivered=thread.toThreadMessages([q,waiting],{meId:"me",ids:new Map(),direct:true});expect(delivered[0]).not.toHaveProperty("delivery");expect(delivered.find((m:any)=>m.role==="status")?.text).toBe("Notes will see this when it finishes its current work");
 const ended=thread.toThreadMessages([{...q,ask:{total:1,answered:0,working:0,later:0,failed:1,reason:"finished-without-answer"}},{...waiting,stage:"not-answered",reasonCode:"finished-without-answer"}],{meId:"me",ids:new Map(),direct:true});
 expect(ended[0]).not.toHaveProperty("delivery");expect(ended.filter((m:any)=>m.role==="status")).toMatchObject([{bare:true,text:"Notes finished without replying to this. You can ask again."}]);expect(ended.find((m:any)=>m.action)).toBeUndefined();
});

it("M3977 direct answers draw buttons and use the negotiated direct click route",async()=>{
  const b={id:"a".repeat(32),labels:["Keep","Revise","Stop"],state:"open",asker:{id:"me",name:"Alex"}};
  const message={id:"q:answer",roomId:"direct",at:Date.now(),author:{kind:"agent",id:"agent",name:"Notes",owner:{name:"Owner"}},text:"Pick the next step",buttons:b};
  expect(thread.toThreadMessages([message],{meId:"me",ids:new Map(),direct:true})[0].buttons).toMatchObject({id:b.id,labels:b.labels,state:"open"});
  for(const enabled of [true,false]){
    const calls:any[]=[];
    const client={room:async()=>({ok:true,room:{id:"direct",kind:"direct",name:"Notes",features:enabled?["buttons-v1"]:[]},me:{id:"me"},members:[],settings:{}}),roomMessages:async()=>({ok:true,messages:[message],more:false}),chooseButtons:async(...args:any[])=>{calls.push(args);return {ok:true};},markRoomRead:async()=>({ok:true})};
    const st=thread.createRoomStore("direct",{client});await until(()=>st.loaded());
    try{const result=await st.clickButton(b.id,1);expect(result.ok).toBe(enabled);expect(calls).toHaveLength(enabled?1:0);if(enabled)expect(calls[0]).toEqual(["direct",expect.objectContaining({setId:b.id,index:1,idempotencyKey:expect.any(String)})]);else expect(result.code).toBe("unsupported");}finally{st.stop();}
  }
});

// M-4052 (Sentinel's M-4048 #6): once the owner pauses (or freezes) the share, the asker's 1:1 chat keeps its history but
// says so where the composer was, and its empty view no longer invites a first question; resuming brings the prompt back.
it.each(["en","zh-TW"])("M-4052: a paused share keeps the history and explains the pause at the composer (%s)",async lang=>{
 const {pg,fx,restore}=await roomPage("room-helper",lang);
 try{const before=msgs(pg).length,room=fx.rooms.find(r=>r.id==="room-helper")!;
  const box=()=>pg.root.querySelector(".hub-room-page #msgIn, .hub-room-page textarea");
  const note=()=>pg.root.querySelector(".hub-room-page .hub-share-paused");
  expect(box()).toBeTruthy();expect(note()).toBeNull();
  fx.emit("room.changed",{roomId:room.id,room:{exposureState:"paused"}});await until(()=>note());
  expect(note()!.getAttribute("role")).toBe("status");expect(note()!.textContent).toBe(i18n.t("hubSharing.pausedChat",room.name));
  expect(box()).toBeNull();expect(msgs(pg).length).toBe(before);
  fx.emit("room.changed",{roomId:room.id,room:{exposureState:"frozen"}});await until(()=>note()?.textContent!==i18n.t("hubSharing.pausedChat",room.name));
  expect(note()!.textContent).toBe(i18n.t("hubChat.frozen",room.name));
  fx.emit("room.changed",{roomId:room.id,room:{exposureState:"published"}});await until(()=>!note());
  expect(box()).toBeTruthy();expect(msgs(pg).length).toBe(before);
 }finally{restore();}
});

it("M-4052: an empty 1:1 chat whose share is paused says it is paused instead of inviting a first question",async()=>{
 const {pg,fx,restore}=await roomPage("room-helper","en",false);   // personalAnswerOnly given: the room's messages are cleared
 try{const room=fx.rooms.find(r=>r.id==="room-helper")!;
  const title=()=>pg.root.querySelector(".hub-room-page .empty .empty-title")?.textContent;
  await until(()=>title());const invite=title();
  fx.emit("room.changed",{roomId:room.id,room:{exposureState:"paused"}});await until(()=>title()===i18n.t("hubSharing.paused"));
  expect(pg.root.querySelector(".hub-room-page .empty .empty-hint")).toBeNull();   // said once, at the composer
  expect(pg.root.querySelector(".hub-room-page .hub-share-paused")!.textContent).toBe(i18n.t("hubSharing.pausedChat",room.name));
  fx.emit("room.changed",{roomId:room.id,room:{exposureState:"published"}});await until(()=>title()===invite);
 }finally{restore();}
});

it.each([
  ["en", "Alice sent a secret to Guide"],
  ["zh-TW", "Alice 傳送了一筆機密給 Guide"],
])("uses the viewer's language for a secret notice (%s)", (lang, expected) => {
  i18n.setLang(lang, { store: false });
  expect(thread.systemText({ text: "fallback", system: { kind: "secret-sent", name: "Alice", agent: "Guide" } })).toBe(expected);
});

describe("Hub message motion (#5242)", () => {
  it.each(["room-weekly", "room-report"])("animates each send and incoming message once in %s", async roomId => {
    const calls: any[] = [];
    let reduce = false;
    const { pg, fx, restore } = await roomPage(roomId, "en", undefined, {
      before() {
        const query = g.matchMedia;
        g.matchMedia = (q: string) => q === "(prefers-reduced-motion: reduce)" ? { matches: reduce } : query(q);
        (MiniElement.prototype as any).animate = function(frames: unknown, timing: unknown) {
          const a = { frames, timing, effect: { target: this }, cancel() {} };
          calls.push(a);
          return a;
        };
      },
    });
    try {
      expect(calls).toHaveLength(0);
      const box = pg.root.querySelector(".hub-room-page textarea") as any;
      box.value = "Local send"; fire(box, "input"); await settle(4);
      fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click");
      await settle(12);
      expect(calls).toHaveLength(1);
      expect(calls[0].frames).toEqual([{ transform: "translateY(4px)", opacity: 0 }, { transform: "translateY(0)", opacity: 1 }]);
      expect(calls[0].timing.duration).toBe(200);   // #5500: --t-med (its fallback here: the test DOM has no tokens.css)
      const acknowledged = msgs(pg).find(m => !m.classList.contains("out") && m.textContent.includes("Local send"));
      expect(acknowledged?.querySelector(".body") === calls[0].effect.target).toBe(true);
      const post = { id: "motion", roomId, at: Date.now(), text: "Hello", mentions: [], author: { kind: "person", id: "alex", name: "Alex" } };
      fx.emit("message.added", { roomId, message: post });
      fx.emit("message.added", { roomId, message: post });
      fx.emit("message.updated", { roomId, message: { ...post, text: "Edited" } });
      expect(calls).toHaveLength(2);
      expect(calls[1].frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
      const reply = { ...post, id: "motion:answer", answerTo: "motion", author: { kind: "agent", id: "exp-x", name: "Atlas" } };
      fx.emit("message.added", { roomId, message: { ...reply, stage: "working", text: "" } });
      expect(calls).toHaveLength(2);
      fx.emit("message.updated", { roomId, message: reply });
      fx.emit("message.updated", { roomId, message: reply });
      expect(calls).toHaveLength(3);
      reduce = true;
      const quiet = { ...post, id: "quiet" };
      fx.emit("message.added", { roomId, message: quiet });
      box.value = "No animation"; fire(box, "input"); await settle(4);
      fire(pg.root.querySelector(".hub-room-page #sendBtn") as any, "click"); await settle(10);
      reduce = false;
      fx.emit("message.added", { roomId, message: quiet });
      expect(calls).toHaveLength(3);
    } finally { delete (MiniElement.prototype as any).animate; restore(); }
  });
});

it.each([["en", "Membership updates (2)"], ["zh-TW", "成員異動（2）"]])("groups only consecutive routine joins and preserves names and times (%s)", (lang, label) => {
  i18n.setLang(lang, { store: false });
  const messages = ["member-joined", "member-joined", "admin-joined", "member-joined", "purpose-changed", "member-joined"]
    .map((kind, i) => ({ id: String(i), at: Date.now() + i * 60000, author: { kind: "system" },
      system: { kind, name: "<guest" + i + ">", purpose: "Design" } }));
  const rows = thread.toThreadMessages(messages, { ids: new Map() });
  expect(rows).toHaveLength(5);
  const card = thread.membershipCard(rows[0]);
  expect(card).toContain("<summary>" + label + "</summary>");
  expect(card).toMatch(/&lt;guest0&gt;.*&lt;guest1&gt;/);
  expect(card.match(/<time /g)).toHaveLength(2);
  expect(rows[1].text).toContain("<guest2>");
  expect(rows[3].text).toContain("Design");
  for (const row of rows.slice(1)) expect(thread.membershipCard(row)).toBe("");
  expect(thread.toThreadMessages(messages, { ids: new Map(), direct: true })).toHaveLength(6);
});

it.each([["en", "Answered together"], ["zh-TW", "已一起回答"]])("#6097 links an earlier question to its shared answer in %s", (lang, label) => {
  i18n.setLang(lang, { store: false });
  const rows = thread.toThreadMessages([
    { id: "q", at: 1, author: { kind: "person", id: "p" }, text: "When?", ask: { total: 1, answered: 1 } },
    { id: "placeholder", at: 2, answerTo: "q", author: { kind: "agent", name: "Notes" }, text: "", stage: "answered", answeredTogether: "target" },
  ], { meId: "p", ids: new Map() });
  expect(rows).toHaveLength(2);
  expect(rows[1]).toMatchObject({ role: "status", progressOf: "q", action: { label, arg: "together:target" } });
});
