/**
 * M-4398 (Hub chat H5, from M-4391 G8): a Hub room or one-to-one chat opens in its own window from its menu, with the
 * draft carried over (the exact-window handshake the Fleet chat's pop-out uses, #3637, on its own Hub channel); the
 * window shows only that conversation and stays live; when the Hub session ends it asks to sign in again and shows no
 * further messages.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

const g = globalThis as any;
let popout: any, composer: any, handshake: any;
let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  popout = await import("/ui/js/hub-popout.js"); composer = await import("/ui/js/hub-room-composer.js"); handshake = await import("/assets/popout-handshake.js");
  pg.restore();
});
const mounted: AppPage[] = [];
const realES = g.EventSource, realFetch = g.fetch;
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  client?.setHubClient(null); i18n?.setLang("en", { store: false }); g.EventSource = realES; g.fetch = realFetch;
  composer?.forgetHubDrafts(); vi.useRealTimers();
});

const ROOM = "room-weekly", nonce = "12a34567-1234-1234-1234-123456789abc", origin = "https://hub.example";
const parentKey = `room\nwang\ncsrf-parent\n${ROOM}`, childKey = `room\nwang\ncsrf-child\n${ROOM}`;
const msg = (type: string, rest = {}) => ({ channel: "agend-hub-popout-v1", type, name: ROOM, scope: "hub:wang", ...rest });
function windowDouble(href = `${origin}/ui/hub?room=${ROOM}`) {
  const listeners = new Map<string, Set<Function>>();
  const w: any = { location: { origin, href }, crypto: { randomUUID: () => nonce }, closed: false,
    addEventListener: (k: string, f: Function) => { if (!listeners.has(k)) listeners.set(k, new Set()); listeners.get(k)!.add(f); },
    removeEventListener: (k: string, f: Function) => listeners.get(k)?.delete(f),
    count: (type: string) => listeners.get(type)?.size || 0,
    fire: (type: string, e: any = {}) => [...(listeners.get(type) || [])].forEach(f => f(e)), postMessage: vi.fn() };
  w.open = vi.fn(); return w;
}
const DRAFT = { text: "Hello @Ann, about the plan", bindings: [{ id: "m-ann", name: "Ann", start: 6 }], reply: { id: "msg-1", text: "the plan" }, retry: "post-key-1" };

describe("the window's address and the handshake's protocol", () => {
  it("is the page's own room with presentation=popout; only that marks a room's own window", () => {
    expect(popout.hubPopoutPath("room-a1")).toBe("/ui/hub?room=room-a1&presentation=popout");
    expect(popout.isHubPopout({ href: `${origin}/ui/hub?room=room-a1&presentation=popout` })).toBe(true);
    expect(popout.isHubPopout({ href: `${origin}/ui/hub?room=room-a1` })).toBe(false);
    expect(popout.isHubPopout({ href: `${origin}/ui/hub?presentation=popout` })).toBe(false);
    expect(popout.isHubPopout({ href: `${origin}/ui/hub?room=..%2Fx&presentation=popout` })).toBe(false);
  });
  it("the shared handshake refuses a protocol it cannot use (nothing opened)", () => {
    const win = windowDouble();
    expect(handshake.createWindowHandoff({ win, scope: "s", protocol: { channel: "c" } }).open({ name: ROOM, payload: {}, current: () => true, complete: () => true })).toBe(false);
    expect(win.open).not.toHaveBeenCalled();
  });
});

describe("the room's menu item: its own window, the draft with it", () => {
  it("nothing typed: the window just opens (its opener let go); blocked: said, nothing else", () => {
    const win = windowDouble(), child = windowDouble(); win.open.mockReturnValue(child);
    expect(popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify: vi.fn() })).toBe(true);
    expect(win.open).toHaveBeenCalledWith(`/ui/hub?room=${ROOM}&presentation=popout`, "_blank", expect.any(String));
    expect(child.opener).toBeNull();
    const blocked = windowDouble(), notify = vi.fn();
    expect(popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win: blocked, notify })).toBe(false);
    expect(notify).toHaveBeenCalledWith("blocked");
  });
  it("a draft: offered once the window is ready — its words, mentions and reply, never the session's CSRF or its retry key — and gone here only on the window's ACK", () => {
    vi.useFakeTimers();
    composer.keepHubDraft(parentKey, DRAFT);
    const win = windowDouble(), child = windowDouble(); win.open.mockReturnValue(child);
    expect(popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify: vi.fn() })).toBe(true);
    win.fire("message", { source: child, origin, data: msg("ready") });
    expect(child.postMessage).toHaveBeenCalledWith(msg("draft", { nonce, payload: { text: DRAFT.text, bindings: DRAFT.bindings, reply: DRAFT.reply } }), origin);
    expect(JSON.stringify(child.postMessage.mock.calls)).not.toMatch(/csrf|post-key-1/);
    expect(composer.hubDraft(parentKey)?.text).toBe(DRAFT.text);                                         // not before the ACK
    win.fire("message", { source: child, origin, data: msg("received", { nonce }) });
    expect(composer.hubDraft(parentKey)).toBeNull();
  });
  it("typed on meanwhile, or refused by the window: the draft stays here, said so", () => {
    vi.useFakeTimers();
    composer.keepHubDraft(parentKey, DRAFT);
    const win = windowDouble(), child = windowDouble(); win.open.mockReturnValue(child);
    const notify = vi.fn();
    popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify });
    win.fire("message", { source: child, origin, data: msg("ready") });
    composer.keepHubDraft(parentKey, { ...DRAFT, text: `${DRAFT.text} and more` });
    win.fire("message", { source: child, origin, data: msg("received", { nonce }) });
    expect([composer.hubDraft(parentKey)?.text, notify.mock.calls.at(-1)?.[0]]).toEqual([`${DRAFT.text} and more`, "retained"]);
    composer.keepHubDraft(parentKey, DRAFT);
    const win2 = windowDouble(), child2 = windowDouble(); win2.open.mockReturnValue(child2);
    const notify2 = vi.fn();
    popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win: win2, notify: notify2 });
    win2.fire("message", { source: child2, origin, data: msg("ready") });
    win2.fire("message", { source: child2, origin, data: msg("refused", { nonce }) });
    expect([composer.hubDraft(parentKey)?.text, notify2.mock.calls.at(-1)?.[0]]).toEqual([DRAFT.text, "retained"]);
  });
  it("typed on before the window was ready: nothing offered to it, and the draft stays here", () => {
    vi.useFakeTimers();
    composer.keepHubDraft(parentKey, DRAFT);
    const win = windowDouble(), child = windowDouble(); win.open.mockReturnValue(child);
    const notify = vi.fn();
    popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify });
    composer.keepHubDraft(parentKey, { ...DRAFT, text: "Rewritten before the window was up" });
    win.fire("message", { source: child, origin, data: msg("ready") });
    expect([child.postMessage.mock.calls.length, composer.hubDraft(parentKey)?.text, notify.mock.calls.at(-1)?.[0]]).toEqual([0, "Rewritten before the window was up", "retained"]);
  });
  it("one window opening at a time (Prism on #5221): a second click while one is out is said, and a later one opens", () => {
    vi.useFakeTimers();
    composer.keepHubDraft(parentKey, DRAFT);
    const win = windowDouble(), child = windowDouble(); win.open.mockReturnValue(child);
    const notify = vi.fn();
    expect(popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify })).toBe(true);
    expect(popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify })).toBe(false);
    expect([win.open.mock.calls.length, notify.mock.calls.at(-1)?.[0]]).toEqual([1, "busy"]);
    win.fire("message", { source: child, origin, data: msg("ready") });
    win.fire("message", { source: child, origin, data: msg("received", { nonce }) });
    expect(child.postMessage).toHaveBeenCalledTimes(1);                                                   // offered once
    expect([composer.hubDraft(parentKey), win.count("message"), win.count("pagehide")]).toEqual([null, 0, 0]);   // disposed
    composer.keepHubDraft(parentKey, DRAFT);
    const child2 = windowDouble(); win.open.mockReturnValue(child2);
    expect(popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify })).toBe(true);
    win.fire("pagehide");                                                                                  // ended: frees the next test's opens
  });
  it.each(["blocked", "refused", "timeout", "pagehide"])("every way an open ends disposes its handshake and frees the next (%s)", (how) => {
    vi.useFakeTimers();
    composer.keepHubDraft(parentKey, DRAFT);
    const win = windowDouble(), child = windowDouble(); win.open.mockReturnValue(how === "blocked" ? null : child);
    popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify: vi.fn() });
    if (how === "refused") { win.fire("message", { source: child, origin, data: msg("ready") }); win.fire("message", { source: child, origin, data: msg("refused", { nonce }) }); }
    if (how === "timeout") vi.advanceTimersByTime(handshake.POPOUT_DEADLINE_MS + 200);
    if (how === "pagehide") win.fire("pagehide");
    expect([composer.hubDraft(parentKey)?.text, win.count("message"), win.count("pagehide")]).toEqual([DRAFT.text, 0, 0]);
    win.open.mockReturnValue(windowDouble());
    expect(popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify: vi.fn() })).toBe(true);
    win.fire("pagehide");
  });
  it("the opener's sign-in changed before the window's ACK (Prism on #5221): the draft stays", () => {
    vi.useFakeTimers();
    composer.keepHubDraft(parentKey, DRAFT);
    const win = windowDouble(), child = windowDouble(); win.open.mockReturnValue(child);
    let signed = true;
    popout.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", signedIn: () => signed, win, notify: vi.fn() });
    win.fire("message", { source: child, origin, data: msg("ready") });
    signed = false;
    win.fire("message", { source: child, origin, data: msg("received", { nonce }) });
    expect(composer.hubDraft(parentKey)?.text).toBe(DRAFT.text);
  });
  it("the box shown for the room empties with the move (its words and its reply)", () => {
    composer.keepHubDraft(parentKey, DRAFT);
    const seen: any[] = [];
    const off = composer.watchHubDraft(parentKey, (d: any) => seen.push(d));
    expect(composer.clearHubDraft(parentKey)).toBe(true);
    expect([composer.hubDraft(parentKey), seen]).toEqual([null, [{ text: "", bindings: [], reply: null, retry: null, cleared: true }]]);
    off();
  });
});

describe("the room's own window takes the draft", () => {
  function child(opts: { key?: () => string | null } = {}) {
    vi.useFakeTimers();
    const win = windowDouble(`${origin}/ui/hub?room=${ROOM}&presentation=popout`), parent = windowDouble(); win.opener = parent;
    const notify = vi.fn();
    const stop = popout.receiveHubRoomDraft({ roomId: ROOM, login: "wang", draftKey: opts.key ?? (() => childKey), win, notify });
    vi.advanceTimersByTime(60);
    const offer = (payload: unknown) => win.fire("message", { source: parent, origin, data: msg("draft", { nonce, payload }) });
    return { win, parent, notify, stop, offer };
  }
  it("once it knows who is signed in: ready, then the draft under its own key, acknowledged", () => {
    let key: string | null = null;
    const c = child({ key: () => key });
    expect(c.parent.postMessage).not.toHaveBeenCalled();                                                 // no session yet: not ready
    key = childKey; vi.advanceTimersByTime(60);
    expect(c.parent.postMessage).toHaveBeenCalledWith(msg("ready"), origin);
    c.offer({ text: DRAFT.text, bindings: DRAFT.bindings, reply: DRAFT.reply });
    expect(composer.hubDraft(childKey)).toMatchObject({ text: DRAFT.text, bindings: DRAFT.bindings, reply: DRAFT.reply });
    expect(c.parent.postMessage).toHaveBeenLastCalledWith(msg("received", { nonce }), origin);
    expect(c.win.opener).toBeNull();
  });
  it("something already typed here, or a draft that is not one: refused, nothing written", () => {
    composer.keepHubDraft(childKey, { text: "mine", bindings: [], reply: null, retry: null });
    const typed = child();
    typed.offer({ text: DRAFT.text, bindings: [], reply: null });
    expect([composer.hubDraft(childKey)?.text, typed.parent.postMessage.mock.calls.at(-1)?.[0]?.type]).toEqual(["mine", "refused"]);
    composer.forgetHubDrafts();
    for (const bad of [{ text: "", bindings: [], reply: null }, { text: "x", bindings: [{ id: "a", name: "A", start: 9 }], reply: null },
      { text: "x", bindings: "no", reply: null }, { text: "x", bindings: [], reply: "no" }, null]) {
      const c = child(); c.offer(bad);
      expect([composer.hubDraft(childKey), c.parent.postMessage.mock.calls.at(-1)?.[0]?.type], JSON.stringify(bad)).toEqual([null, "refused"]);
    }
  });
  it("a sign-in that changed between ready and the draft (Prism on #5221): nothing written under the new one, refused", () => {
    let key: string | null = childKey;
    const c = child({ key: () => key });
    expect(c.parent.postMessage).toHaveBeenCalledWith(msg("ready"), origin);                             // ready as wang
    const bobKey = `room\nbob\ncsrf-bob\n${ROOM}`, renewed = `room\nwang\ncsrf-renewed\n${ROOM}`;
    key = bobKey;
    c.offer({ text: DRAFT.text, bindings: [], reply: null });
    expect([composer.hubDraft(bobKey), composer.hubDraft(childKey), c.parent.postMessage.mock.calls.at(-1)?.[0]?.type]).toEqual([null, null, "refused"]);
    key = childKey;
    const again = child({ key: () => key });
    key = renewed;                                                                                         // the same person, a new session
    again.offer({ text: DRAFT.text, bindings: [], reply: null });
    expect([composer.hubDraft(renewed), again.parent.postMessage.mock.calls.at(-1)?.[0]?.type]).toEqual([null, "refused"]);
  });
  it("a reply picked here that is not the draft's (Prism on #5221): refused, both quotes kept; the same reply: taken", () => {
    composer.keepHubDraft(childKey, { text: "", bindings: [], reply: { id: "msg-here" }, retry: null });
    const c = child();
    c.offer({ text: DRAFT.text, bindings: [], reply: { id: "msg-there" } });
    expect([composer.hubDraft(childKey)?.reply, c.parent.postMessage.mock.calls.at(-1)?.[0]?.type]).toEqual([{ id: "msg-here" }, "refused"]);
    const none = child();
    none.offer({ text: DRAFT.text, bindings: [], reply: null });                                         // the words answered nothing
    expect(none.parent.postMessage.mock.calls.at(-1)?.[0]?.type).toBe("refused");
    const same = child();
    same.offer({ text: DRAFT.text, bindings: [], reply: { id: "msg-here" } });
    expect([composer.hubDraft(childKey)?.text, same.parent.postMessage.mock.calls.at(-1)?.[0]?.type]).toEqual([DRAFT.text, "received"]);
  });
  it("not a room's own window, or no one signed in: listens for nothing", () => {
    const win = windowDouble(`${origin}/ui/hub?room=${ROOM}`), parent = windowDouble(); win.opener = parent;
    popout.receiveHubRoomDraft({ roomId: ROOM, login: "wang", draftKey: () => childKey, win });
    const win2 = windowDouble(`${origin}/ui/hub?room=${ROOM}&presentation=popout`); win2.opener = parent;
    popout.receiveHubRoomDraft({ roomId: ROOM, login: "", draftKey: () => childKey, win: win2 });
    vi.useFakeTimers(); vi.advanceTimersByTime(200);
    expect(parent.postMessage).not.toHaveBeenCalled();
  });
});

describe("a tab holding an older cached composer (Prism on #5221, #4676)", () => {
  it("still links (a namespace import), and the window opens without moving the draft", async () => {
    const src = (await import("node:fs")).readFileSync("src/ui/hub-popout.js", "utf8");
    expect(src).toMatch(/import \* as composer from "\.\/hub-room-composer\.js";/);
    expect(src).not.toMatch(/import \{[^}]*\} from "\.\/hub-room-composer\.js"/);
    composer.keepHubDraft(parentKey, DRAFT);   // with this PR's composer this would be a handshake, not a plain window
    // The composer as released before this PR: no clearHubDraft (a browser's namespace says undefined for it).
    vi.doMock("/ui/js/hub-room-composer.js", () => ({ hubDraft: () => ({ text: "kept here", bindings: [], reply: null }), putBackHubDraft: () => true, clearHubDraft: undefined }));
    try {
      // @ts-expect-error — a JS module of the app (a second instance, linked against the older composer)
      const old: any = await import("../src/ui/hub-popout.js?older-composer");
      const win = windowDouble(), child = windowDouble(); win.open.mockReturnValue(child);
      expect(old.openHubRoomWindow({ roomId: ROOM, draftKey: parentKey, login: "wang", win, notify: vi.fn() })).toBe(true);
      expect([win.open.mock.calls.length, child.postMessage.mock.calls.length, child.opener]).toEqual([1, 0, null]);   // a plain window
    } finally { vi.doUnmock("/ui/js/hub-room-composer.js"); }
  });
});

describe("the window leaves desktop notices to its opener", () => {
  it("panel-hub.js starts the rooms notifier only outside a room's own window (one notice, not two)", async () => {
    const src = (await import("node:fs")).readFileSync("src/ui/panel-hub.js", "utf8");
    expect(src).toMatch(/if \(!s \|\| !s\.login \|\| isHubPopout\(\)\) return undefined;\n\s+const stop = startHubRoomNotifier\(/);
  });
});

describe("on the Hub page", () => {
  const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(!!fn()).toBe(true); };
  async function hubAt(query: string, setup?: (fx: any) => void) {
    const fx = createHubRoomsFixture();
    setup?.(fx);
    let ended = false;
    g.fetch = (url: string, init?: any) => (ended && !String(url).endsWith("/hub/v1/session")
      ? Promise.resolve({ ok: false, status: 401, headers: new Headers(), json: async () => ({ code: "signed-out" }), text: async () => "" })
      : ended ? Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => ({ signedIn: false }), text: async () => "" }) : fx.fetch(url, init));
    g.EventSource = fx.EventSource;
    const pg = page({ url: `http://127.0.0.1:19280/ui/hub?${query}`, storage: { agend_tour_done: "1" } });
    pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
    i18n.setLang("en", { store: false });
    shell.shellStore.set({ hubPopout: false });
    client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
    await pg.mount(h(hubPanel.HubWorkspace, null, h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} })));
    await until(() => pg.root.querySelector(".hub-room-page .hub-room-composer"));
    await settle(20);
    return { pg, fx, end: () => { ended = true; } };
  }
  const menuLabels = async (pg: AppPage) => {
    const trigger = pg.root.querySelector(".hub-room-menu button") as any;
    if (!trigger) return [];
    fire(trigger, "click"); await settle(10);
    return [...pg.root.querySelectorAll("[role=menuitem], [role=menuitemcheckbox]")].map((b: any) => b.textContent.trim());
  };
  describe("M-4400 split conversations", () => {
    const resize = async (pg: AppPage, width: number) => {
      (pg.window as any).innerWidth = width;
      fire(pg.window as any, "resize"); await settle(10);
    };
    const action = async (pg: AppPage, label: string, pane = "a") => {
      const root = pg.root.querySelector(`[data-hub-pane="${pane}"]`)!;
      fire(root.querySelector(".hub-room-menu button") as any, "click"); await settle(8);
      const item = [...root.querySelectorAll("[role=menuitem]")].find(el => el.textContent.trim() === label);
      expect(item, label).toBeTruthy(); fire(item as any, "click"); await settle(10);
    };
    const choose = async (pg: AppPage, stack = false) => {
      const picker = pg.root.querySelector(".hub-split-picker")!;
      if (stack) { fire(picker.querySelectorAll(".seg-item")[1] as any, "click"); await settle(5); }
      fire(picker.querySelector('[data-choice="room-helper"]') as any, "click");
      await until(() => pg.root.querySelector('[data-hub-pane="b"] textarea')); await settle(12);
    };
    const shortcut = (pg: AppPage, altKey = false, shiftKey = false) =>
      fire(pg.document as any, "keydown", { key: "\\", ctrlKey: true, altKey, shiftKey });
    async function desktop() {
      const { pg, fx } = await hubAt(`room=${ROOM}`);
      const root = pg.root.querySelector(".hub-chat-pair") as any;
      const bounds = (left: number, width: number) => () => ({ left, top: 0, width, height: 800 });
      root.getBoundingClientRect = bounds(0, 1000);
      Object.defineProperties(root, { clientWidth: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 800 } });
      await resize(pg, 1400);
      const panes = () => {
        for (const [id, x] of [["a", 0], ["b", 504]] as const)
          (root.querySelector(`[data-pane="${id}"]`) as any).getBoundingClientRect = bounds(x, 496);
      };
      const drag = (id: string) => {
        const link = pg.root.querySelector(`a[data-hub-dock="${id}"]`) as any;
        expect(!!link).toBe(true);
        const dataTransfer = { setData: vi.fn() };
        fire(link, "dragstart", { dataTransfer });
        return dataTransfer.setData;
      };
      const drop = async (clientX: number, clientY: number) => {
        fire(root, "dragover", { clientX, clientY });
        fire(root, "drop", { clientX, clientY }); await settle(15);
      };
      const resizeRoot = async (width: number, height: number) => {
        root.getBoundingClientRect = () => ({ left: 0, top: 0, width, height });
        Object.defineProperties(root, { clientWidth: { value: width }, clientHeight: { value: height } });
        await resize(pg, 1400);
      };
      return { pg, fx, root, panes, drag, drop, bounds: resizeRoot };
    }
    it.each([["left", 8, 400], ["right", 992, 400], ["top", 500, 8], ["bottom", 500, 792]] as const)(
      "M-4401 docks a sidebar conversation on the %s edge", async (edge, x, y) => {
        const { pg, root, drag, drop } = await desktop();
        await drop(x, y); expect(root.querySelectorAll(".hub-room-page")).toHaveLength(1);
        expect(drag("room-helper")).toHaveBeenCalledOnce();
        fire(root, "dragover", { clientX: x, clientY: y });
        expect(pg.document.querySelector(".ws-drop-target")?.getAttribute("data-zone")).toBe(edge);
        await drop(x, y);
        expect(root.querySelector('[data-pane="b"] .hub-room-page')?.getAttribute("data-room")).toBe("room-helper");
        expect(root.classList.contains("flipped")).toBe(["left", "top"].includes(edge));
        expect(root.classList.contains("stack")).toBe(["top", "bottom"].includes(edge));
      });
    it("M-4401 rejects stale drops after resize and keeps the other room when replacing a pane", async () => {
      const { pg, root, panes, drag, drop } = await desktop();
      drag("room-helper"); await resize(pg, 390); await drop(8, 400);
      expect(root.querySelectorAll(".hub-room-page")).toHaveLength(1);
      expect(drag("room-helper")).not.toHaveBeenCalled();
      await resize(pg, 1400); drag("room-helper"); await drop(999, 400); panes();
      const a = root.querySelector('[data-pane="a"] textarea');
      drag("room-report"); await drop(700, 400);
      expect(root.querySelector('[data-pane="a"] textarea') === a).toBe(true);
      expect(root.querySelector('[data-pane="b"] .hub-room-page')?.getAttribute("data-room")).toBe("room-report");
      await action(pg, "Replace this pane", "a");
      fire(pg.root.querySelector('[data-choice="room-rd"]') as any, "click"); await settle(18);
      expect(root.querySelector('[data-pane="a"] .hub-room-page')?.getAttribute("data-room")).toBe("room-rd");
      expect(root.querySelector('[data-pane="b"] .hub-room-page')?.getAttribute("data-room")).toBe("room-report");
    });
    it("M-4401 rechecks the room list before committing an owned drag", async () => {
      const { pg, fx, root, drag, drop } = await desktop();
      drag("room-helper");
      fx.emit("room.changed", { roomId: "room-helper", removed: true });
      await until(() => !pg.root.querySelector('a[data-hub-dock="room-helper"]'));
      await drop(990, 400);
      expect(root.querySelectorAll(".hub-room-page")).toHaveLength(1);
      expect(pg.document.querySelector(".ws-drop-overlay")).toBeNull();
    });
    it("M-4401 reads the divider on a fresh page and ignores an invalid preference", async () => {
      const { pg, root } = await desktop();
      localStorage.setItem("agend_hub_divider_v1:right", "0.6");
      localStorage.setItem("agend_hub_divider_v1:stack", "NaN");
      await action(pg, "Split chat"); await choose(pg);
      const divider = () => root.querySelector(".ws-sash").getAttribute("aria-valuenow");
      expect(divider()).toBe("595");
      await action(pg, "Top and bottom");
      expect(divider()).toBe("396");
    });
    it("M-4401 releases a removed source without dragend before the next drag", async () => {
      const { pg, fx, root, drag, drop } = await desktop();
      drag("room-helper");
      fire(root, "dragover", { clientX: 992, clientY: 400 });
      fx.emit("room.changed", { roomId: "room-helper", removed: true });
      await until(() => !pg.root.querySelector('a[data-hub-dock="room-helper"]'));
      expect(!!pg.document.querySelector(".ws-drop-overlay")).toBe(false);
      expect(drag("room-report")).toHaveBeenCalledOnce();
      await drop(992, 400);
      expect(root.querySelector('[data-pane="b"] .hub-room-page')?.getAttribute("data-room")).toBe("room-report");
    });
    it("M-4401 leaves a new unrelated drag or external file drop to its own handler", async () => {
      const { pg, root, drag, drop } = await desktop();
      drag("room-helper");
      fire(pg.document.body, "dragstart", { dataTransfer: { types: ["text/plain"] } });
      await drop(8, 400);
      expect(root.querySelectorAll(".hub-room-page")).toHaveLength(1);
      drag("room-helper");
      const file = fire(root, "drop", { clientX: 8, clientY: 400, dataTransfer: { types: ["Files"], files: [new File(["a"], "a.txt")] } });
      expect(file.defaultPrevented).toBe(false);
      await settle(8);
      expect(root.querySelectorAll(".hub-room-page")).toHaveLength(1);
    });
    it("M-4401 suppresses unavailable edges and replaces the center using the displayed layout", async () => {
      const { pg, root, drag, drop, panes, bounds } = await desktop();
      await action(pg, "Split chat"); await choose(pg, true);
      await bounds(1000, 400); panes();
      expect(root.classList.contains("right")).toBe(true);
      drag("room-report");
      fire(root, "dragover", { clientX: 700, clientY: 5 });
      expect(!!pg.document.querySelector(".ws-drop-target")).toBe(false);
      await drop(700, 5);
      expect(root.textContent).not.toContain("Pane arrangement updated");
      drag("room-report"); await drop(700, 220);
      expect(root.querySelector('[data-pane="b"] .hub-room-page')?.getAttribute("data-room")).toBe("room-report");
      expect(root.classList.contains("right")).toBe(true);
    });
    it.each([true, false])("M-4401 keeps focused chat exposed at float limits and defers background reads (shrink %s)", async shrink => {
      const { pg, fx, root, bounds } = await desktop();
      if (!shrink) await bounds(760, 400);
      await action(pg, "Split chat"); await choose(pg);
      await action(pg, "Free floating pane", "b");
      const keys = async (x: string, y: string) => {
        for (let i = 0; i < 16; i++) for (const key of [x, y]) fire(pg.document as any, "keydown", { key, shiftKey: true });
        fire(pg.document as any, "keydown", { key: "Enter" }); await settle(8);
      };
      await action(pg, "Move floating pane", "b"); await keys("ArrowLeft", "ArrowUp");
      await action(pg, "Resize floating pane", "b"); await keys("ArrowRight", "ArrowDown");
      if (shrink) await bounds(760, 400);
      expect(parseInt(root.style["--ws-float-width"])).toBeLessThan(760);
      const room = fx.rooms.find(r => r.id === ROOM)!;
      const message = { ...room.messages[0]!, id: "behind", at: Date.now(), text: "behind the float" };
      room.messages.push(message);
      fx.emit("message.added", { roomId: ROOM, message });
      await until(() => root.querySelector('[data-pane="a"] .thread').textContent.includes(message.text));
      await settle(8);
      expect(room.readUpTo).not.toBe(message.id);
      await action(pg, "Focus the other pane", "b");
      expect(root.querySelector(".ws-floating")?.getAttribute("data-pane")).toBe("a");
      expect(pg.document.activeElement === root.querySelector(".ws-floating textarea")).toBe(true);
      await until(() => room.readUpTo === message.id);
    });
    it("M-4401 persists the divider fraction, with pointer, keyboard and reset controls", async () => {
      const { pg, root } = await desktop();
      await action(pg, "Split chat"); await choose(pg);
      const sash = () => root.querySelector(".ws-sash");
      const value = () => Number(sash().getAttribute("aria-valuenow"));
      expect(value()).toBe(496);
      fire(sash(), "pointerdown", { button: 0, pointerId: 4, clientX: 496, clientY: 400 });
      fire(pg.window as any, "pointermove", { pointerId: 4, clientX: 546, clientY: 400 });
      fire(pg.window as any, "pointerup", { pointerId: 4 }); await settle(8);
      expect(value()).toBe(546);
      fire(sash(), "keydown", { key: "ArrowRight" }); await settle(8);
      expect(value()).toBe(562);
      expect(Number(localStorage.getItem("agend_hub_divider_v1:right"))).toBeCloseTo(562 / 992);
      await action(pg, "Close this pane", "b"); await action(pg, "Split chat"); await choose(pg);
      expect(value()).toBe(562);
      fire(sash(), "keydown", { key: "Enter" }); await settle(8);
      expect(value()).toBe(496);
      await action(pg, "Top and bottom");
      expect(sash().getAttribute("aria-orientation")).toBe("horizontal");
      fire(sash(), "keydown", { key: "ArrowDown" }); await settle(8);
      expect(value()).toBe(412);
    });
    it("M-4401 moves, cancels, resizes and redocks a floating pane without remounting its draft", async () => {
      const { pg, root } = await desktop();
      await action(pg, "Split chat"); await choose(pg);
      const b = root.querySelector('[data-pane="b"] textarea');
      b.value = "working"; fire(b, "input"); await settle(5);
      await action(pg, "Free floating pane", "b");
      expect(root.querySelector(".ws-floating")?.getAttribute("data-pane")).toBe("b");
      expect(root.querySelector(".ws-sash")).toBeNull();
      const key = async (key: string) => { fire(pg.document as any, "keydown", { key }); await settle(6); };
      await action(pg, "Move floating pane", "b");
      await key("ArrowLeft"); expect(root.style["--ws-float-x"]).toBe("408px");
      await key("Escape"); expect(root.style["--ws-float-x"]).toBe("424px");
      await action(pg, "Resize floating pane", "b"); await key("ArrowLeft"); await key("Enter");
      expect(root.style["--ws-float-width"]).toBe("544px");
      const header = root.querySelector(".ws-floating .hub-chat-head");
      fire(header, "pointerdown", { button: 0, pointerId: 9, clientX: 500, clientY: 300 });
      fire(pg.window as any, "pointermove", { pointerId: 9, clientX: 5, clientY: 300 });
      fire(pg.window as any, "pointerup", { pointerId: 9 }); await settle(8);
      expect(root.classList.contains("flipped")).toBe(true);
      expect(root.querySelector('[data-pane="b"] textarea') === b).toBe(true);
      expect(b.value).toBe("working");
    });

    it("looks up and shares the same message key within its own room only", async () => {
      const hp = await import("/ui/js/hub-preview.js"), actions = await import("/assets/preview-panel-actions.js");
      const bind = (id: string) => hp.bindRoomFeedback({
        panelKey: hp.roomPanelKey(id), findMsg: (key: string) => id + "/" + key,
        sharePage: (_: unknown, msg: string) => id + ":" + msg,
      });
      const a = bind(ROOM), b = bind("room-helper");
      const share = (id: string) => {
        const deps = actions.panelFeedback(), instance = hp.roomPanelKey(id);
        return deps.sharePage({ instance }, deps.findMsg(instance, "same"));
      };
      try {
        expect(share(ROOM)).toBe("room-weekly:room-weekly/same");
        expect(share("room-helper")).toBe("room-helper:room-helper/same");
        b();
        expect(share(ROOM)).toBe("room-weekly:room-weekly/same");
        expect(share("room-helper")).toBeUndefined();
      } finally { b(); a(); }
    });

    it("routes preview feedback to the page's own composer even after the other pane leaves", async () => {
      const { pg } = await hubAt(`room=${ROOM}`);
      await resize(pg, 1400); await action(pg, "Split chat"); await choose(pg);
      const actions = await import("/assets/preview-panel-actions.js");
      const box = (id: string) => pg.root.querySelector(`[data-hub-pane="${id}"] textarea`) as any;
      const reply = async (room: string, title: string) => {
        actions.replyAboutPage({ instance: "hub-room:" + room, msgKey: "missing", code: `<!doctype html><title>${title}</title>` });
        await settle(10);
      };
      await reply(ROOM, "First");
      expect(box("a").value).toContain("First"); expect(box("b").value).toBe("");
      expect(pg.document.activeElement === box("a")).toBe(true);
      await reply("room-helper", "Second");
      expect(box("b").value).toContain("Second"); expect(box("a").value).not.toContain("Second");
      expect(pg.document.activeElement === box("b")).toBe(true);
      await action(pg, "Close this pane", "b");
      await reply("room-helper", "Stale"); await reply(ROOM, "Third");
      expect(box("a").value).toContain("Third"); expect(box("a").value).not.toContain("Stale");
      expect(pg.document.activeElement === box("a")).toBe(true);
    });

    it.each(["a", "b"])("shows one lightbox for pane %s and keeps it when the other closes", async id => {
      const { pg } = await hubAt(`room=${ROOM}`);
      await resize(pg, 1400); await action(pg, "Split chat"); await choose(pg);
      const lb = await import("/assets/image-lightbox.js");
      const link = pg.document.createElement("a");
      link.setAttribute("href", "/hub/v1/rooms/11111111-2222-4333-8444-555555555555/files/aaaaaaaa-0000-4000-8000-0000000000a1/inline");
      pg.root.querySelector(`[data-hub-pane="${id}"] .hub-room-page`)!.appendChild(link);
      try {
        expect(lb.openLightbox([link], link)).toBe(true); await settle(10);
        expect(pg.root.querySelectorAll("dialog.lb")).toHaveLength(1);
        await action(pg, "Close this pane", id === "a" ? "b" : "a");
        expect(pg.root.querySelectorAll("dialog.lb")).toHaveLength(1);
      } finally { lb.closeLightbox(); }
    });

    const uploadCases = ["ready", "uploading", "logout", "refused while hidden", "refused after reopening", "refused paste"];
    it.each(uploadCases)("retains a file-only draft across passive collapse until sign-out (%s)", async mode => {
      const refuses = mode.startsWith("refused");
      let uploads = 0;
      const posts: string[][] = [];
      const fileId = "aaaaaaaa-0000-4000-8000-0000000000a1";
      const pasted = "long paste ".repeat(420);
      const reload = await import("/assets/page-reload.js");
      let finish!: () => void;
      const delayed = new Promise<void>(resolve => { finish = resolve; });
      const { pg } = await hubAt(`room=${ROOM}`, fx => {
        const original = fx.fetch, path = "/hub/v1/rooms/room-helper";
        fx.fetch = async (url: string, init?: any) => {
          if (String(url).endsWith(path + "/files") && init?.method === "POST") {
            if (mode !== "ready") await delayed;
            if (++uploads === 1 && refuses) return Response.json({ code: "too-large" }, { status: 413 });
            return Response.json({ file: { id: fileId, name: "plan.png", size: 1024, mime: "image/png", url: path + "/files/" + fileId } });
          }
          if (String(url).endsWith(path + "/messages") && init?.method === "POST") posts.push(JSON.parse(init.body).files);
          const res = await original(url, init);
          if (!String(url).endsWith(path)) return res;
          const body = await res.json();
          return Response.json({ ...body, room: { ...body.room, features: ["attachments-v1"] } });
        };
      });
      await resize(pg, 1400); await action(pg, "Split chat"); await choose(pg);
      const box = () => pg.root.querySelector('[data-hub-pane="b"] textarea') as any;
      if (mode === "refused paste") {
        fire(box(), "paste", { clipboardData: { files: [], getData: () => pasted } });
      } else {
        const input = pg.root.querySelector('[data-hub-pane="b"] input[type="file"]') as any;
        Object.defineProperty(input, "files", { value: [new File([new Uint8Array(1024)], "plan.png", { type: "image/png" })] });
        fire(input, "change");
      }
      const chip = () => pg.root.querySelector('[data-hub-pane="b"] .hub-pending-files .file-chip')?.getAttribute("data-state");
      await until(() => chip() === (mode === "ready" ? "ready" : "uploading"));
      await resize(pg, 390);
      expect(pg.root.querySelector(".hub-pending-files .file-chip")).toBeFalsy();
      expect(reload.pageIdle(null)).toBe(false);
      if (mode === "logout") hubPanel.resetHubSession();
      const alert = () => pg.root.querySelector('[data-hub-pane="b"] .note[role=alert]')?.textContent;
      if (mode !== "refused after reopening") { finish(); await settle(12); }
      if (mode !== "logout") {
        expect(reload.pageIdle(null)).toBe(false);
        await resize(pg, 1400); await action(pg, "Split chat"); await choose(pg);
        if (mode === "refused after reopening") {
          expect(chip()).toBe("uploading");
          finish(); await settle(12);
        }
        expect(chip()).toBe(refuses ? "failed" : "ready");
        if (refuses) {
          expect(alert()).toContain("wasn't attached");
          expect(reload.pageIdle(null)).toBe(false);
          if (mode === "refused after reopening") {
            expect(posts).toHaveLength(0);
            fire(pg.root.querySelector('[data-hub-pane="b"] .btn-send') as any, "click");
            await until(() => posts.length === 1);
            expect(uploads).toBe(2);
            expect(posts).toEqual([[fileId]]);
          }
          if (mode === "refused paste") {
            fire(pg.root.querySelector('[data-hub-pane="b"] .as-text') as any, "click"); await settle(10);
            expect(box().value).toBe(pasted);
            expect(alert()).toBeUndefined();
            box().value = ""; fire(box(), "input"); await settle(10);
          }
        }
        expect(pg.root.querySelector('[data-hub-pane="a"] .file-chip')).toBeFalsy();
        hubPanel.resetHubSession();
      }
      await settle(10);
      expect(chip()).toBeUndefined();
      expect(alert()).toBeUndefined();
      expect(reload.pageIdle(null)).toBe(true);
    });

    it("keeps separate live threads, read cursors and send destinations through menu swap and focus", async () => {
      const { pg, fx } = await hubAt(`room=${ROOM}`);
      await resize(pg, 1400);
      const box = (id: string) => pg.root.querySelector(`[data-hub-pane="${id}"] textarea`) as any;
      const a = box("a"); a.value = "draft for weekly"; fire(a, "input"); await settle(5);
      await action(pg, "Split chat"); await choose(pg, true);
      expect(pg.root.querySelector(".hub-chat-pair.stack")).toBeTruthy();
      const b = box("b"); b.value = "draft for helper"; fire(b, "input"); await settle(5);
      await action(pg, "Swap positions", "b");
      expect(pg.root.querySelector(".hub-chat-pair.flipped")).toBeTruthy();
      expect(box("a")).toBe(a); expect(box("b")).toBe(b);
      await action(pg, "Focus the other pane", "b");
      expect(pg.document.activeElement).toBe(a);
      expect([a.value, b.value]).toEqual(["draft for weekly", "draft for helper"]);
      const room = (id: string) => fx.rooms.find(r => r.id === id)!;
      for (const [pane, id, text] of [["a", ROOM, "draft for weekly"], ["b", "room-helper", "draft for helper"]] as const) {
        fire(pg.root.querySelector(`[data-hub-pane="${pane}"] .btn-send`) as any, "click");
        await until(() => room(id).messages.some(m => m.text === text));
        expect(room(id === ROOM ? "room-helper" : ROOM).messages.some(m => m.text === text)).toBe(false);
        const message = { ...room(id).messages[0]!, id: "live-" + pane, at: Date.now(), text: "arrived in " + id };
        room(id).messages.push(message);
        fx.emit("message.added", { roomId: id, message });
        await until(() => room(id).readUpTo === message.id);
        expect(pg.root.querySelector(`[data-hub-pane="${pane}"] .thread`)!.textContent).toContain(message.text);
        expect(pg.root.querySelector(`[data-hub-pane="${pane === "a" ? "b" : "a"}"] .thread`)!.textContent).not.toContain(message.text);
      }
      await action(pg, "Close this pane", "a");
      expect(location.search).toContain("room-helper");
      expect(pg.root.querySelectorAll(".hub-room-page")).toHaveLength(1);
    });
    it("opens, focuses and swaps by keyboard, drops the second pane at phone width and restores its draft", async () => {
      const { pg } = await hubAt(`room=${ROOM}`); await resize(pg, 1400);
      expect(shortcut(pg).defaultPrevented).toBe(true); await settle(8); await choose(pg);
      expect(pg.root.querySelector(".hub-chat-pair.right")).toBeTruthy();
      const b = pg.root.querySelector("#hubSecondMsg") as any;
      b.value = "unsent"; fire(b, "input"); await settle(6);
      shortcut(pg, true); await settle(6);
      expect(pg.document.activeElement).toBe(pg.root.querySelector("#msgIn"));
      shortcut(pg, true, true); await settle(6);
      expect(pg.root.querySelector(".hub-chat-pair.flipped")).toBeTruthy();
      await resize(pg, 390); expect(pg.root.querySelectorAll(".hub-room-page")).toHaveLength(1);
      expect(shortcut(pg).defaultPrevented).toBe(false);
      await resize(pg, 1400); await action(pg, "Split chat"); await choose(pg);
      expect((pg.root.querySelector("#hubSecondMsg") as any).value).toBe("unsent");
      await action(pg, "Close this pane", "b"); expect(pg.root.querySelectorAll(".hub-room-page")).toHaveLength(1);
    });
    it.each([["", 390], ["&presentation=popout", 1400], ["&view=office", 1400]] as const)("does not offer split at %s / %i", async (suffix, width) => {
      const { pg } = await hubAt(`room=${ROOM}${suffix}`); await resize(pg, width);
      expect(shortcut(pg).defaultPrevented).toBe(false);
      expect(await menuLabels(pg)).not.toContain("Split chat");
    });
  });
  it("a room in the page: its ⋯ offers its own window; the list is beside it", async () => {
    const { pg } = await hubAt(`room=${ROOM}`);
    expect(await menuLabels(pg)).toContain("Open in a new window");
    expect(pg.root.querySelector(".shell")!.className).not.toContain("chat-popout");
  });
  it("its own window: that conversation alone (no rooms list), no ⋯ item for another window, and the room stays live", async () => {
    const { pg, fx } = await hubAt(`room=${ROOM}&presentation=popout`);
    await until(() => pg.root.querySelector(".shell.chat-popout"));
    expect(pg.root.querySelector(".hub-side-rooms")).toBeNull();
    expect(await menuLabels(pg)).not.toContain("Open in a new window");
    // Live: a message posted in the room arrives in this window over its own stream.
    fx.emit("message.added", { roomId: ROOM, message: { id: "live-1", roomId: ROOM, at: Date.now(), author: { kind: "person", id: "alex", name: "Alex" }, text: "Arrived live in the window", mentions: [] } });
    await until(() => pg.root.querySelector(".hub-room-page")?.textContent?.includes("Arrived live in the window"));
  });
  it("inside the window, the Office and back stay in the window; leaving the window's address draws the page again (Prism on #5221)", async () => {
    const { pg } = await hubAt(`room=${ROOM}&presentation=popout`);
    await until(() => pg.root.querySelector(".shell.chat-popout"));
    router.navigate(`/ui/hub?room=${ROOM}&presentation=popout&view=office`);
    await settle(30);
    expect(pg.root.querySelector(".shell")!.className).toContain("chat-popout");
    router.navigate(`/ui/hub?room=${ROOM}`);
    await until(() => !pg.root.querySelector(".shell")!.className.includes("chat-popout"));
    const src = (await import("node:fs")).readFileSync("src/ui/panel-hub.js", "utf8");
    expect(src).toContain("officeHref=${(v) => viewPathFor(id, v)} onView=${(v) => navigate(viewPathFor(id, v))}");
    expect(src).toContain("openDirect=${(m) => openDirectChat(m, rs.rooms, pathFor)}");
  });
  it("openDirectChat opens the chat at the address it is given (a window's own, inside a window)", async () => {
    await hubAt(`room=${ROOM}&presentation=popout`);
    const to: string[] = [];
    const nav = router.navigate; (router as any).navigateSpy = to;
    expect(await hubPanel.openDirectChat({ id: "exp-x" }, [{ id: "room-dm", kind: "direct", agent: { exposureId: "exp-x" } }], (rid: string) => popout.hubPopoutPath(rid))).toBe(true);
    expect(location.search).toContain("room=room-dm");
    expect(location.search).toContain("presentation=popout");
    void nav;
  });
  it("the Hub session ends in that window: the sign-in page, and none of the room's messages", async () => {
    const { pg, end } = await hubAt(`room=${ROOM}&presentation=popout`);
    expect(pg.root.querySelectorAll(".hub-room-page .msg").length).toBeGreaterThan(0);
    end();
    await client.hubClient().rooms().catch(() => {});                                                    // any read now answers 401
    await until(() => pg.root.querySelector(".p-hub-signin"));
    expect([pg.root.querySelector(".hub-room-page"), pg.root.querySelectorAll(".msg").length]).toEqual([null, 0]);
  });
});
