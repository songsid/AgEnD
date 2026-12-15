/**
 * M-4159 (#4808): the web chat composer's `@` menu.
 *   - Pure: what the menu offers for a query (agents first, then people; starting matches first; at most 8), where `@` opens
 *     it (not in an address, a path or code), what a pick puts in, and the people index (GET /ui/people, a TTL, a refusal = none).
 *   - The host: GET /ui/people is an admin's only — a guest, and a request with no admin admission, get 403 and nothing is
 *     read; the names are FleetManager's (web chat persons, then the people seen on inbound messages), each once, never an
 *     instance's own name, capped.
 *   - The page, on the real ChatPanel in the mini DOM: typing filters, the arrows move, Enter/Tab put the row in (never a
 *     send), Esc closes, a click picks, an IME composing never picks, combobox roles; a guest's menu is its agents only and
 *     the page never asks for people.
 */
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";
import { handleWebRequest } from "../src/web-api.js";
import { bindGuestRequest } from "../src/web-guest-access.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import { guestRouteDecision } from "../src/web-guest-access.js";
import { SeenUsers, WEB_PEOPLE_MAX } from "../src/web-mentions.js";
import { WebChatHistory } from "../src/web-chat-history.js";
import { FleetManager } from "../src/fleet-manager.js";
// @ts-expect-error — a JS module of the app, with no types
import { MENTION_DOT_CLASS, MENTION_ROWS_MAX, PEOPLE_TTL_MS, chatMentionAt, createPeopleIndex, insertChatMention, keepMentionInView, mentionDotClass, mentionListHasMore, mentionMenuHeight, MENTION_CUT, mentionRows, mentionSnapHeight } from "../src/ui/chat-mention-menu.js";
import { readFileSync } from "node:fs";

const INSTANCES = [
  { name: "general", display_name: "General", status: "running" },
  { name: "dev-claude", display_name: "Claude Dev", status: "running" },
  { name: "reviewer", display_name: "稜鏡 Prism", status: "stopped" },
];

describe("what the menu offers (pure)", () => {
  it("the dots are the sidebar's: its DOT table state for state (paused an empty ring, stopped a solid grey dot)", () => {
    const src = readFileSync(new URL("../src/ui/shared/instance-nav.js", import.meta.url), "utf8");
    const table = src.slice(src.indexOf("const DOT = {"), src.indexOf("};", src.indexOf("const DOT = {")));
    const sidebar = Object.fromEntries([...table.matchAll(/(\w+): \["([^"]+)"/g)].map((m) => [m[1], m[2]]));
    expect(Object.keys(sidebar).length).toBeGreaterThanOrEqual(9);
    expect({ ...MENTION_DOT_CLASS }).toEqual(sidebar);
    expect([mentionDotClass("paused"), mentionDotClass("stopped"), mentionDotClass("nope"), mentionDotClass("__proto__")]).toEqual(["off hollow", "off", "off", "off"]);
  });
  it("more rows below: only while the list can scroll further (a px of rounding is not more)", () => {
    const at = (scrollTop: number) => ({ scrollHeight: 400, clientHeight: 300, scrollTop });
    expect([at(0), at(50), at(99), at(100), at(100.5)].map(mentionListHasMore)).toEqual([true, true, false, false, false]);
    expect([mentionListHasMore(null), mentionListHasMore({}), mentionListHasMore({ scrollHeight: 300, clientHeight: 300, scrollTop: 0 })]).toEqual([false, false, false]);
  });
  it("more rows than fit: the list's height ends in a row's text (the last row it can reach, cut 30 of 44px down); all fit: no snap", () => {
    // Phone rows: a heading (24) then options 44 high, from the padding edge (4); a 1px border.
    const rows = Array.from({ length: 8 }, (_, i) => ({ top: 4 + 24 + i * 44 + (i >= 6 ? 30 : 0), height: 44 }));
    const full = 1 + 4 + 24 + 8 * 44 + 30 + 4 + 1;
    const h = mentionSnapHeight({ cap: 378, rows, inset: 1, full })!;
    const cut = rows.find((r) => 1 + r.top < h && h < 1 + r.top + r.height)!;
    expect(cut).toBeTruthy();
    expect(h - (1 + cut.top)).toBe(30);                                      // 30 of its 44px: the top of its text
    expect(h).toBeLessThanOrEqual(378);
    expect(rows.filter((r) => Math.round(1 + r.top + r.height * MENTION_CUT) <= 378).at(-1)).toBe(cut);   // the last row the room reaches
    expect([mentionSnapHeight({ cap: 500, rows, inset: 1, full }), mentionSnapHeight({ cap: full, rows, inset: 1, full }), mentionSnapHeight({ cap: 0, rows, full })]).toEqual([null, null, null]);
  });
  it("never above what is visible: a short view with a tall draft caps the list at the room over the composer (Prism #4810)", () => {
    // A 500px view: header to 48, the composer box (a 240px draft, its tools) from 200, the menu's bottom 8px above it.
    const rows = Array.from({ length: 8 }, (_, i) => ({ top: 4 + 24 + i * 44, height: 44 }));
    const full = 1 + 4 + 24 + 8 * 44 + 4 + 1;
    const menuBottom = 192, viewTop = 48;
    const h = mentionMenuHeight({ cssCap: 370, menuBottom, viewTop, rows, inset: 1, full })!;
    expect(menuBottom - h).toBeGreaterThanOrEqual(viewTop + 8);             // its top edge stays in view, under the header
    const cut = rows.find((r) => 1 + r.top < h && h < 1 + r.top + r.height)!;
    expect(h - (1 + cut.top)).toBe(30);                                      // and still ends in its text
    // The panned visible view (iOS, keyboard up) is the bound when it is lower than the header.
    expect(220 - mentionMenuHeight({ cssCap: 370, menuBottom: 220, viewTop: 90, rows, inset: 1, full })!).toBeGreaterThanOrEqual(98);
    // Too little room for that much of a row: the room itself, never more; room for everything: the stylesheet's (null).
    expect(mentionMenuHeight({ cssCap: 370, menuBottom: 80, viewTop: 48, rows, inset: 1, full })).toBe(24);
    expect(mentionMenuHeight({ cssCap: 370, menuBottom: 30, viewTop: 48, rows, inset: 1, full })).toBe(0);
    expect(mentionMenuHeight({ cssCap: full, menuBottom: 800, viewTop: 48, rows, inset: 1, full })).toBeNull();
    // Without a room (no layout), the stylesheet's cap alone.
    expect(mentionMenuHeight({ cssCap: 300, menuBottom: NaN, rows, inset: 1, full })).toBe(mentionSnapHeight({ cap: 300, rows, inset: 1, full }));
  });
  it("the row the arrows reach is scrolled into the list's view, clear of the fade; a group's first row brings its heading", () => {
    const list: any = { scrollTop: 0, clientHeight: 300 };
    const head = { offsetHeight: 24, classList: { contains: (c: string) => c === "men-head" } };
    const row = (offsetTop: number, next = true, previousElementSibling: any = null) => ({ offsetTop, offsetHeight: 44, nextElementSibling: next ? {} : null, previousElementSibling });
    keepMentionInView(list, row(200)); expect(list.scrollTop).toBe(0);           // already in view
    keepMentionInView(list, row(280)); expect(list.scrollTop).toBe(280 + 44 + 12 - 300);
    keepMentionInView(list, row(380, false)); expect(list.scrollTop).toBe(380 + 44 - 300);   // the last row: no fade below it
    keepMentionInView(list, row(100, true, head)); expect(list.scrollTop).toBe(76);
    keepMentionInView(list, row(10)); expect(list.scrollTop).toBe(10);
  });
  it("the ring stays empty in the menu: `.dot.off` comes after `.dot.hollow` in app.css, so the menu's own rule clears the fill", () => {
    const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
    const rule = css.match(/\.mention-menu \.dot\.hollow \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/background:\s*transparent/);
    expect(rule).toMatch(/border:\s*1\.5px solid var\(--text-3\)/);
    expect(css.indexOf(".mention-menu .dot.hollow")).toBeGreaterThan(css.indexOf(".dot.off {"));
  });
  it("agents first (roster order), then people; an empty query offers everything up to the cap", () => {
    const rows = mentionRows({ instances: INSTANCES, people: ["Alex", "Bea"], query: "" });
    expect(rows.map((r: any) => [r.kind, r.insert, r.label])).toEqual([
      ["agent", "general", "General"], ["agent", "dev-claude", "Claude Dev"], ["agent", "reviewer", "稜鏡 Prism"], ["person", "Alex", "Alex"], ["person", "Bea", "Bea"]]);
  });
  it("filters on the instance name and the display name, any case; a word start before a match inside", () => {
    expect(mentionRows({ instances: INSTANCES, people: ["Gene"], query: "gen" }).map((r: any) => r.insert)).toEqual(["general", "Gene"]);
    expect(mentionRows({ instances: INSTANCES, people: [], query: "prism" }).map((r: any) => r.insert)).toEqual(["reviewer"]);
    expect(mentionRows({ instances: INSTANCES, people: [], query: "CLAUDE" }).map((r: any) => r.insert)).toEqual(["dev-claude"]);
    // "ev" is inside "dev-claude" and "reviewer" (no word starts with it): both, after any starting match
    expect(mentionRows({ instances: INSTANCES, people: ["Eve"], query: "ev" }).map((r: any) => r.insert)).toEqual(["dev-claude", "reviewer", "Eve"]);
    expect(mentionRows({ instances: INSTANCES, people: ["Alex"], query: "zzz" })).toEqual([]);
  });
  it("at most 8 rows; a person named like an agent's instance, or twice, is offered once", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ name: `a${i}`, status: "running" }));
    expect(MENTION_ROWS_MAX).toBe(8);
    expect(mentionRows({ instances: many, people: ["p"], query: "" })).toHaveLength(8);
    expect(mentionRows({ instances: INSTANCES, people: ["General", "general", "alex", "Alex"], query: "" }).filter((r: any) => r.kind === "person").map((r: any) => r.insert)).toEqual(["alex"]);
  });
  it("@ opens at the start or after a space, never in an address, a path or code", () => {
    const at = (text: string) => chatMentionAt(text, text.length);
    expect(at("@")).toEqual({ start: 0, query: "" });
    expect(at("找 @gen")).toEqual({ start: 2, query: "gen" });
    expect(at("ask\n@dev")).toEqual({ start: 4, query: "dev" });
    for (const text of ["mail han@example", "a/@x", "```\n@gen", "word@gen"]) expect(at(text), text).toBeNull();
    // Inside inline code (the caret before its closing backtick): the board does not read it there either.
    expect(chatMentionAt("see `@gen` ok", 9)).toBeNull();
  });
  it("a pick puts in @<instance name> (or @<name>) and one space; an existing space is reused", () => {
    const [agent] = mentionRows({ instances: INSTANCES, people: [], query: "claude" });
    const text = "找 @cla 做";
    const r = insertChatMention(text, chatMentionAt(text, 6), 6, agent);
    expect(r).toEqual({ text: "找 @dev-claude 做", caret: 14 });
    const end = insertChatMention("@al", chatMentionAt("@al", 3), 3, { kind: "person", insert: "Alex" });
    expect(end).toEqual({ text: "@Alex ", caret: 6 });
  });
  it("the people index asks once, keeps the answer for its TTL (a monotonic clock), and a refusal is no people", async () => {
    let clock = 0;
    const fetchImpl = vi.fn(async (url: string) => (url === "/ui/people" ? { ok: true, json: async () => ({ people: ["Alex", 7, " ", "Bea"] }) } : null));
    const idx = createPeopleIndex(fetchImpl, () => clock);
    expect(await Promise.all([idx.load(), idx.load()])).toEqual([["Alex", "Bea"], ["Alex", "Bea"]]);
    clock = PEOPLE_TTL_MS - 1; await idx.load();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock = PEOPLE_TTL_MS + 1; await idx.load();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const refused = createPeopleIndex(async () => ({ ok: false, status: 403, json: async () => ({ people: ["leak"] }) }), () => 0);
    expect(await refused.load()).toEqual([]);
    const failed = createPeopleIndex(async () => { throw new Error("offline"); }, () => 0);
    expect(await failed.load()).toEqual([]);
  });
});

describe("the host: GET /ui/people", () => {
  function get(path: string, ctx: Record<string, unknown>, opts: { token?: boolean; guest?: boolean } = {}) {
    const headers: Record<string, string> = { host: "127.0.0.1:19280" };
    if (opts.token !== false) headers["x-agend-token"] = "t".repeat(48);
    const req = Object.assign(new EventEmitter(), { method: "GET", url: path, headers });
    if (opts.guest) bindGuestRequest(req, { adapterId: "dc", userId: "1", scope: new Set(["general"]) } as never);
    let status = 0, body = "";
    const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {}, writeHead: (c: number) => { status = c; }, end: (t = "") => { body = String(t); } });
    handleWebRequest(req as never, res as never, new URL(path, "http://127.0.0.1:19280"), { webToken: "t".repeat(48), logger: { debug() {}, info() {}, error() {} }, ...ctx } as never);
    return { status, json: () => JSON.parse(body) };
  }
  it("an admin gets the names", () => {
    const webPeopleSeen = vi.fn(() => ["Alex", "Bea"]);
    const ok = get("/ui/people", { webPeopleSeen });
    expect([ok.status, ok.json()]).toEqual([200, { people: ["Alex", "Bea"] }]);
  });
  it("a guest gets 403, a request with no credential 401 (the gate), and nothing is read", () => {
    const webPeopleSeen = vi.fn(() => ["Alex"]);
    const guest = get("/ui/people", { webPeopleSeen }, { guest: true });
    const none = get("/ui/people", { webPeopleSeen }, { token: false });
    expect([guest.status, guest.json(), none.status, webPeopleSeen.mock.calls.length]).toEqual([403, { error: "admin_only" }, 401, 0]);
    // The guest gate refuses it before any handler too (it is not one of the routes a guest may use).
    expect(guestRouteDecision("GET", new URL("http://x/ui/people"), new Set(["general"]))).toEqual({ kind: "deny", status: 403, error: "guest_forbidden" });
  });
  it("is on the public link's list (an admin over the link has it; the handler refuses anyone else)", () => {
    expect([isPublicWebRoute("GET", "/ui/people"), isPublicWebRoute("POST", "/ui/people")]).toEqual([true, false]);
  });
  it("FleetManager: web chat persons, then the people seen on inbound messages; each once; never an instance's name; capped", () => {
    const history = new WebChatHistory();
    history.record({ instance: "general", sender: "Alex", text: "hi", ts: "2026-12-04T10:00:00.000Z", role: "user" });
    history.record({ instance: "general", sender: "general", text: "hello", ts: "2026-12-04T10:00:01.000Z", role: "agent" });
    history.record({ instance: "reviewer", sender: "Bea", text: "yo", ts: "2026-12-04T10:00:02.000Z", role: "user" });
    history.record({ instance: "general", sender: "alex", text: "again", ts: "2026-12-04T09:00:00.000Z", role: "user" });
    const seenUsers = new SeenUsers();
    seenUsers.record("400000000000000001", "Cy");
    seenUsers.record("400000000000000002", "general");   // a person who shares an instance's name is not offered
    seenUsers.record("400000000000000003", "Bea");
    const fm = Object.assign(Object.create(FleetManager.prototype), { webChatHistory: history, seenUsers, fleetConfig: { instances: { general: {}, reviewer: {} } } });
    expect(fm.webPeopleSeen()).toEqual(["Bea", "Alex", "Cy"]);
    const big = new SeenUsers();
    for (let i = 0; i < WEB_PEOPLE_MAX + 50; i++) big.record(`4000000000000${String(i).padStart(5, "0")}`, `P${i}`);
    const capped = Object.assign(Object.create(FleetManager.prototype), { webChatHistory: new WebChatHistory(), seenUsers: big, fleetConfig: { instances: {} } });
    expect(capped.webPeopleSeen()).toHaveLength(WEB_PEOPLE_MAX);
    expect(capped.webPeopleSeen()[0]).toBe(`P${WEB_PEOPLE_MAX + 49}`);
  });
});

let stream: any, panel: any, appStore: any, harness: any, current: AppPage | null = null, guest = false;
const reads: string[] = [];
const sends: any[] = [];
async function open() {
  vi.resetModules();
  harness = await import("./helpers/app-harness.js");
  current = harness.page({ storage: { agend_tour_done: "1" } });
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/preview.js");
  // @ts-expect-error — a JS module of the app, with no types
  panel = await import("../src/ui/panel-chat.js");
  ({ appStore } = await import("/assets/app-store.js"));
  const fetchFake = async (url: string, init: any = {}) => {
    reads.push(url);
    if (url === "/ui/people") return { ok: true, status: 200, json: async () => ({ people: ["Alex", "Bea"] }) };
    if (url.startsWith("/ui/tasks/refs")) return { ok: true, status: 200, json: async () => ({ refs: [] }) };
    if (url === "/ui/send") { sends.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ sent: true, messageId: `m${sends.length}` }) }; }
    return new Promise(() => {});
  };
  const { createStream } = await import("/assets/app-stream.js");
  stream = createStream({ transport: "poll", env: { setTimeout, clearTimeout, clearInterval, fetch: async () => ({ ok: true, json: async () => ({ now: Date.now(), messages: [] }) }) } });
  if (guest) document.body.dataset.tier = "guest";
  panel.boot({ stream, boot: null, deps: { fetch: fetchFake } });
  appStore.set({ streamOn: stream.on });
  appStore.set({ ready: true, instances: INSTANCES.map((i) => ({ ...i, state: "idle", backend: "claude-code" })) });
  panel.store.state.msgs.general = [];
  await current!.mount(harness.h(panel.ChatPanel, { route: { instance: "general" }, navKey: "general1" }));
  await settle(); await settle();
  const root = current!.root as any;
  const box = () => root.querySelector("#msgIn");
  const type = async (text: string, caret?: number) => {
    box().value = text;
    box().selectionStart = caret ?? text.length;
    fire(box(), "input"); await settle(); await settle(); await settle();
  };
  const key = async (k: string, init: Record<string, unknown> = {}) => { const e = fire(box(), "keydown", { key: k, ...init }); await settle(); return e; };
  const menu = () => root.querySelector(".mention-menu");
  const options = () => [...root.querySelectorAll(".mention-menu li[role=option]")] as any[];
  const labels = () => options().map((o) => o.textContent.replace(/\s+/g, " ").trim());
  return { root, box, type, key, menu, options, labels };
}
afterEach(async () => { await current?.unmount(); stream?.close(); guest = false; current?.restore(); current = null; reads.length = 0; sends.length = 0; });

describe("the page: the composer's @ menu", () => {
  it("@ opens a listbox above the box: agents with their status dot, then the people seen; the box is its combobox", async () => {
    const p = await open();
    await p.type("找 @");
    expect(p.menu()?.getAttribute("role")).toBe("listbox");
    expect(p.options().map((o) => o.querySelector(".men-label").textContent)).toEqual(["General", "Claude Dev", "稜鏡 Prism", "Alex", "Bea"]);
    expect(p.options()[0].querySelector(".dot").className).toMatch(/^dot (ok|busy|warn|off|bad)$/);
    expect(p.options()[2].querySelector(".dot").className).toBe("dot off");
    expect([p.box().getAttribute("aria-expanded"), p.box().getAttribute("aria-controls"), p.box().getAttribute("aria-activedescendant")])
      .toEqual(["true", p.menu().id, p.options()[0].id]);
    expect(reads.filter((u) => u === "/ui/people")).toHaveLength(1);
  });
  it("typing filters; the arrows move; Enter puts in @<instance name> and a space — never a send", async () => {
    const p = await open();
    await p.type("找 @cl");
    expect(p.options().map((o) => [o.querySelector(".men-label").textContent, o.querySelector(".cmd-desc .mono").textContent])).toEqual([["Claude Dev", "@dev-claude"]]);
    await p.type("@");
    await p.key("ArrowDown"); await p.key("ArrowDown");
    expect(p.options().map((o) => o.getAttribute("aria-selected"))).toEqual(["false", "false", "true", "false", "false"]);
    const e = await p.key("Enter");
    expect([e.defaultPrevented, p.box().value, sends]).toEqual([true, "@reviewer ", []]);
  });
  it("Tab picks a person; Esc closes and the menu opens again when the draft changes; a click picks", async () => {
    const p = await open();
    await p.type("hi @ale");
    expect(p.options()).toHaveLength(1);
    await p.key("Tab");
    expect(p.box().value).toBe("hi @Alex ");
    await p.type("hi @b");
    await p.key("Escape");
    expect(p.menu()).toBeNull();
    await p.type("hi @be");
    expect(p.options()).toHaveLength(1);
    fire(p.options()[0], "mousedown");
    await settle(); await settle();
    expect(p.box().value).toBe("hi @Bea ");
  });
  it("an IME still composing never picks or moves: its Enter and arrows are its own", async () => {
    const p = await open();
    await p.type("@g");
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      const down = await p.key("ArrowDown", init);
      const enter = await p.key("Enter", init);
      expect([down.defaultPrevented, enter.defaultPrevented, p.box().value], JSON.stringify(init)).toEqual([false, false, "@g"]);
    }
  });
  it("a tap or click on an option while an IME composes changes nothing, and the composed text is kept (Prism #4810)", async () => {
    const p = await open();
    await p.type("找 @");
    expect(p.options().length).toBeGreaterThan(0);
    fire(p.box(), "compositionstart"); await settle();
    expect(p.menu()).not.toBeNull();                       // compositionstart does not render: the menu is still there to tap
    const opt = p.options()[1];
    expect(opt.isConnected).toBe(true);
    const down = fire(opt, "mousedown"); await settle();
    expect([down.defaultPrevented, p.box().value]).toEqual([true, "找 @"]);
    // Nothing was picked: the draft (state) did not change, so nothing rendered — the same menu is still open. A pick would
    // have replaced the draft under the IME (and closed the menu: no menu while composing).
    expect(p.menu()).not.toBeNull();
    expect(opt.isConnected).toBe(true);
    await p.type("找 @我");                               // what the IME put in, then it ends
    fire(p.box(), "compositionend"); await settle();
    expect(p.box().value).toBe("找 @我");
    // After it, a pick works again.
    await p.type("找 @");
    fire(p.options()[1], "mousedown"); await settle();
    expect(p.box().value).toBe("找 @dev-claude ");
  });
  it("no room above the box for a row: the menu steps aside and the box is a plain box; it comes back with the room (Prism #4810)", async () => {
    const p = await open();
    await p.type("找 @");
    const list = p.menu();
    // The layout the browser would give: options 44 high under a 24px heading, the list's bottom edge at `bottom`.
    let bottom = 4;
    const g = globalThis as any, hadCs = "getComputedStyle" in g, cs = g.getComputedStyle;
    let measured = 0;
    g.getComputedStyle = () => { measured++; return { borderTopWidth: "1px", borderBottomWidth: "1px" }; };
    try {
      p.options().forEach((o: any, i: number) => Object.defineProperties(o, { offsetTop: { configurable: true, value: 4 + 24 + i * 44 }, offsetHeight: { configurable: true, value: 44 } }));
      Object.defineProperties(list, { offsetHeight: { configurable: true, value: 300 }, scrollHeight: { configurable: true, value: 300 } });
      list.getBoundingClientRect = () => ({ top: bottom - 300, bottom, left: 0, right: 0, width: 0, height: 300 });
      // Judged a frame after the resize (this test window has no requestAnimationFrame: the 16ms fallback).
      const relayout = async () => { fire(window as any, "resize"); await new Promise((r) => setTimeout(r, 40)); await settle(); };
      await relayout();
      expect([list.classList.contains("men-roomless"), list.getAttribute("aria-hidden")]).toEqual([true, "true"]);
      expect([p.box().getAttribute("aria-expanded"), p.box().getAttribute("aria-controls"), p.box().getAttribute("aria-activedescendant")]).toEqual(["false", null, null]);
      const tab = await p.key("Tab"), down = await p.key("ArrowDown");
      expect([tab.defaultPrevented, down.defaultPrevented, p.box().value]).toEqual([false, false, "找 @"]);
      fire(p.options()[1], "mousedown"); await settle();
      expect(p.box().value).toBe("找 @");
      // The room comes back (the keyboard went down, the draft got shorter): the same menu, live again.
      bottom = 400;
      const before = measured;
      await relayout();
      expect(measured).toBeGreaterThan(before);
      expect([list.classList.contains("men-roomless"), list.getAttribute("aria-hidden"), p.box().getAttribute("aria-expanded"), p.box().getAttribute("aria-controls")])
        .toEqual([false, null, "true", list.id]);
      const pick = await p.key("Tab");
      expect([pick.defaultPrevented, p.box().value]).toEqual([true, "找 @general "]);
    } finally { if (hadCs) g.getComputedStyle = cs; else delete g.getComputedStyle; }
  });
  it("no menu in an address, in code, or on a command line", async () => {
    const p = await open();
    for (const [text, caret] of [["mail han@gen", 12], ["see `@gen` ok", 9], ["/model @gen", 11]] as const) { await p.type(text, caret); expect(p.menu(), text).toBeNull(); }
  });
  it("a quota pause shows the sidebar warning and its accessible label", async () => {
    const p = await open();
    appStore.set({ instances: INSTANCES.map(i => i.name === "reviewer"
      ? { ...i, backend: "opencode2", status: "paused", quota_paused: true }
      : i) });
    await p.type("找 @");
    const row = p.options()[2];
    expect(row.querySelector(".dot").className).toBe("dot warn");
    expect(row.querySelector(".sr-only").textContent).toContain("Paused · usage limit");
  });

  it("each group has a small heading (not an option); a person's row keeps the dot column; a paused agent is an empty ring", async () => {
    const p = await open();
    appStore.set({ instances: INSTANCES.map((i) => ({ ...i, state: "idle", backend: "claude-code", status: i.name === "reviewer" ? "paused" : i.status })) });
    await p.type("找 @");
    const heads = [...p.root.querySelectorAll(".mention-menu li.men-head")] as any[];
    expect(heads.map((h) => [h.textContent.trim(), h.getAttribute("role"), h.getAttribute("aria-hidden")])).toEqual([["Agents", "presentation", "true"], ["People", "presentation", "true"]]);
    const items = [...p.root.querySelectorAll(".mention-menu li")] as any[];
    expect(items.map((li) => (li.classList.contains("men-head") ? "#" : li.querySelector(".men-label").textContent))).toEqual(["#", "General", "Claude Dev", "稜鏡 Prism", "#", "Alex", "Bea"]);
    expect(p.options()[2].querySelector(".dot").className).toBe("dot off hollow");
    expect(p.options()[3].querySelector(".dot").className).toBe("dot men-nodot");
    await p.type("找 @be");
    expect([...p.root.querySelectorAll(".mention-menu li.men-head")].map((h: any) => h.textContent.trim())).toEqual(["People"]);
  });
  it("the bottom fades while more rows are below, and not at the end; a person's row shows the name alone, still named a person", async () => {
    const p = await open();
    await p.type("找 @");
    const list = p.menu();
    expect(list.className).toBe("cmd-palette mention-menu");
    let top = 0;
    Object.defineProperties(list, { scrollHeight: { configurable: true, get: () => 400 }, clientHeight: { configurable: true, get: () => 300 },
      scrollTop: { configurable: true, get: () => top, set: (v: number) => { top = v; } } });
    fire(list, "scroll"); await settle();
    expect(p.menu().className).toBe("cmd-palette mention-menu men-more");
    top = 100; fire(list, "scroll"); await settle();
    expect(p.menu().className).toBe("cmd-palette mention-menu");
    const person = p.options()[3];
    expect([person.className, person.querySelector(".cmd-desc"), person.querySelector(".sr-only").textContent]).toEqual(["men-person", null, " · Person"]);
    expect(person.textContent.replace(/\s+/g, " ").trim()).toBe("Alex · Person");
  });
  it("a guest's menu is its agents only: no people row, and the page never asks for them", async () => {
    guest = true;
    const p = await open();
    await p.type("@");
    expect(p.options().map((o) => o.querySelector(".men-label").textContent)).toEqual(["General", "Claude Dev", "稜鏡 Prism"]);
    expect(reads).not.toContain("/ui/people");
  });
});
