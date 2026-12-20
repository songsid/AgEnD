/**
 * #2179 (the user's pick from the mockups: B5 + A2, A3 as an option): the sidebar says who has replied — no unread
 * markers to clear.
 * - The host: an instance's last reply to a person is its newest kept `agent` message (WebChatHistory.lastAgentReply);
 *   a person's message, a status line (a cross-instance line) never counts. The status frame carries it as last_reply;
 *   a guest's frame never does.
 * - The row (B5): the name and its % on the first line; the other name and the time at the end of the second — "just
 *   now", "2 min ago", "3 h ago", "yesterday", "4 d ago" (zh-TW too). A reply under 10 minutes old is highlighted, fading
 *   by itself (--reply-a); one under a minute pulses once (.just).
 * - Sort (nav.sort, a synced pref): "Custom" (the default) never moves a row when a reply comes; "Recent replies" keeps the
 *   favorites in their order (or sorts them too) and lists every other row by its last reply, without groups. The button
 *   says which, and the choice is kept (written as nav.sort, read back on a page load).
 * - A guest: no times, no sort, the list as it is.
 * Real store, prefs, router and Shell in a mini DOM.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebChatHistory } from "../src/web-chat-history.js";
import { guestStatus } from "../src/web-guest-access.js";
import { handleViewRequest } from "../src/view-api.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fire } from "./helpers/mini-dom.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

const NOW = Date.parse("2026-10-19T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60000).toISOString();

describe("the host: when an instance last replied to a person", () => {
  it("its newest agent message; a person's message or a status line never counts; none kept → null", () => {
    const h = new WebChatHistory();
    h.record({ instance: "a", sender: "a", role: "agent", text: "first", ts: ago(30) });
    h.record({ instance: "a", sender: "a", role: "agent", text: "second", ts: ago(5) });
    h.record({ instance: "a", sender: "person", text: "a person's", ts: ago(1) });
    h.record({ instance: "a", sender: "agend", role: "status", text: "b → a: a cross-instance line", ts: ago(0) });
    h.record({ instance: "b", sender: "person", text: "only a person's", ts: ago(2) });
    expect([h.lastAgentReply("a"), h.lastAgentReply("b"), h.lastAgentReply("nobody")]).toEqual([ago(5), null, null]);
  });
  it("the status frame carries it; a guest's frame keeps none of it", async () => {
    const src = (await import("node:fs")).readFileSync("src/fleet-manager.ts", "utf8");
    expect(src).toMatch(/last_reply: this\.webChatHistory\.lastAgentReply\(name\) \?\? undefined/);
    expect(guestStatus({ instances: [{ name: "a", status: "running", last_reply: ago(1) }] }, new Set(["a"])).instances).toEqual([{ name: "a", status: "running" }]);
  });
});

describe("the sidebar", () => {
  const mounted: AppPage[] = [];
  const realFetch = (globalThis as { fetch?: unknown }).fetch;
  let posts: any[] = [];
  let host: Record<string, unknown> = {}, rev = 1, era = 0;
  afterEach(async () => {
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    (globalThis as { fetch?: unknown }).fetch = realFetch;
    vi.useRealTimers();
    (await import("/assets/app-i18n.js")).setLang("en");
  });
  const I = (name: string, mins: number | null, o: Record<string, unknown> = {}) => ({ name, status: "running", backend: "claude-code", context_pct: 40, tags: ["ops"],
    ...(mins == null ? {} : { last_reply: ago(mins) }), ...o });
  async function sidebar(instances: Array<Record<string, unknown>>, opts: { favorites?: string[]; sort?: { mode: string; favs: string }; guest?: boolean; lang?: string; narrow?: boolean } = {}) {
    posts = []; rev = ++era * 1000;
    host = { ...(opts.favorites ? { "nav.favorites": opts.favorites } : {}), ...(opts.sort ? { "nav.sort": opts.sort } : {}) };
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    const pg = page({ url: "http://127.0.0.1:19280/ui", matchNarrow: !!opts.narrow, storage: { agend_tour_done: "1",
      ...(opts.favorites ? { agend_favorites: JSON.stringify(opts.favorites) } : {}), ...(opts.sort ? { agend_nav_sort: JSON.stringify(opts.sort) } : {}) } });
    mounted.push(pg);
    pg.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));
    if (opts.guest) pg.document.body.dataset.tier = "guest";
    (globalThis as { fetch?: unknown }).fetch = async (_url: string, init: any = {}) => {
      if (init.method === "POST") { const b = JSON.parse(init.body); posts.push(b); Object.assign(host, b.set); rev++; }
      return { ok: true, status: 200, json: async () => ({ values: { ...host }, rev }) };
    };
    const { startRouter } = await import("/assets/app-nav.js");
    const { applyStatus } = await import("/assets/app-store.js");
    const { Shell } = await import("/assets/app-shell.js");
    const nav = await import("/assets/instance-nav.js");
    nav.sidebarDensityStore.set({ value: "detailed", layout: "desk" });   // M-3252: these rows are the detailed ones (a desktop now defaults to compact)
    const prefs = await import("/assets/app-prefs.js");
    await prefs.refresh();
    (await import("/assets/app-i18n.js")).setLang(opts.lang ?? "en");
    nav.loadNavPrefs();
    startRouter(pg.window);
    applyStatus({ instances });
    await pg.mount(h(Shell, { panels: new Map(), onNewInstance() {} }));
    await settle(3);
    return { pg, applyStatus, nav };
  }
  const rowOf = (pg: AppPage, name: string) => ([...pg.root.querySelectorAll("#instanceList a.inst")] as any[]).find((a) => a.querySelector(".inst-name").textContent === name);
  const groups = (pg: AppPage) => [...pg.root.querySelectorAll("#instanceList .v-group")].map((g: any) =>
    [g.querySelector(".v-group-head .grow").textContent, [...g.querySelectorAll(".inst-name")].map((n: any) => n.textContent)]);
  describe("#5495 sub-topic families", () => {
    const topic = (name: string, mins: number | null, extra = {}) => I(name, mins, {
      parent: "atlas", sub_topic: { title: name + " project", state: "open" }, ...extra,
    });
    const rows = (pg: AppPage) => [...pg.root.querySelectorAll("[data-agent-row]")].map((el: any) => el.getAttribute("data-agent-row"));
    const toggle = (pg: AppPage) => pg.root.querySelector(".topic-toggle") as any;
    it.each([false, true])("repeats the CLI on both children and keeps one mark when folded (phone=%s)", async narrow => {
      const { pg, nav } = await sidebar([I("atlas", 10), topic("first", 1), topic("second", 2)], { narrow });
      const { appStore } = await import("/assets/app-store.js");
      const { CliProductMark } = await import("/ui/js/cli-picker.js");
      appStore.set({ cliProductMark: CliProductMark });
      nav.sidebarDensityStore.set({ value: narrow ? "detailed" : "compact", layout: narrow ? "phone" : "desk" });
      await settle();
      const marked = () => rows(pg).filter(name =>
        pg.root.querySelector(`[data-agent-row="${name}"] .cli-product-mark`)?.getAttribute("data-cli") === "claude-code");
      expect(marked()).toEqual(["atlas", "first", "second"]);
      fire(toggle(pg), "click"); await settle();
      expect(marked()).toEqual(["atlas"]);
      fire(toggle(pg), "click"); await settle();
      expect(marked()).toEqual(["atlas", "first", "second"]);
    });
    it("sorts parents independently and keeps a starred child under its parent, excluding archived stars", async () => {
      const { pg } = await sidebar([topic("old", 9), I("atlas", 30), topic("fresh", 1), I("other", 5),
        topic("busy", null, { last_agent_turn: ago(0) }), topic("gone", 0, { sub_topic: { state: "archived" } })],
        { favorites: ["old", "gone"], sort: { mode: "recent", favs: "recent" } });
      expect(rows(pg)).toEqual(["other", "atlas", "busy", "fresh", "old"]);
      expect(pg.root.querySelector('[data-agent-row="old"] .inst-favorite')).toBeTruthy();
      expect(pg.root.querySelector('[data-agent-row="old"]')?.getAttribute("data-reporting-depth")).toBe("1");
    });
    it.each([false, true])("remembers collapse, rolls up all states and opens matching children (phone=%s)", async narrow => {
      const { pg, nav } = await sidebar([I("atlas", 30), topic("first", 1, { state: "working" }),
        topic("second", 4, { state: "awaiting_input" })], { narrow });
      fire(toggle(pg), "click"); await settle();
      expect(rows(pg)).toEqual(["atlas"]);
      expect(toggle(pg).getAttribute("aria-label")).toContain("Sub-topics · 2");
      expect(JSON.parse(localStorage.getItem("agend_closed_topics")!)).toEqual(["atlas"]);
      for (const mark of ["needs", "unread", "working"]) expect(toggle(pg).querySelector("." + mark)).toBeTruthy();
      nav.setNavFilter({ q: "second project" }); await settle();
      expect(rows(pg)).toEqual(["atlas", "second"]);
      nav.setNavFilter({ q: "", status: ["working"] }); await settle();
      expect(rows(pg)).toEqual(["atlas", "first"]);
      nav.setNavFilter({ status: [] }); await settle();
      expect(rows(pg)).toEqual(["atlas"]);
    });
    it("ignores stale working and stuck states until the topic is running and started", async () => {
      const parent = I("atlas", 30);
      const { pg, applyStatus } = await sidebar([parent, topic("one", null, { execution_state: "working" })]);
      fire(toggle(pg), "click"); await settle();
      expect(toggle(pg).querySelector(".working")).toBeTruthy();
      for (const state of [{ status: "stopped" }, { status: "paused" }, { status: "crashed" }, { startup_phase: "queued" }, { startup_phase: "starting" }]) {
        applyStatus({ instances: [parent, topic("one", null, { ...state, execution_state: "working" }), topic("two", null, { ...state, execution_state: "stuck" })] });
        await settle();
        expect(toggle(pg).querySelector(".working")).toBeFalsy();
      }
      applyStatus({ instances: [parent, topic("one", null, { execution_state: "stuck" })] }); await settle();
      expect(toggle(pg).querySelector(".working")).toBeTruthy();
    });
    it("keeps a non-prompt Needs you item visible and skips child slots when moving starred parents", async () => {
      const { pg, nav } = await sidebar([I("atlas", 30), topic("one", null), I("other", 4)], { favorites: ["atlas", "one", "other"] });
      const { appStore } = await import("/assets/app-store.js");
      fire(toggle(pg), "click"); await settle();
      expect(toggle(pg).querySelector(".needs")).toBeFalsy();
      appStore.set({ needs: [{ type: "config", instance: "one" }] }); await settle();
      expect(toggle(pg).querySelector(".needs")).toBeTruthy();
      nav.moveFavorite("atlas", 1, new Set(["atlas", "one", "other"]), ["atlas", "other"]); await settle();
      expect(rows(pg)).toEqual(["other", "atlas"]);
      expect(nav.navStore.get().favorites).toEqual(["other", "one", "atlas"]);
      appStore.set({ needs: [] });
    });
    it("opens the selected child, pins its family only once and clears unread until the next reply", async () => {
      const { pg, nav, applyStatus } = await sidebar([I("atlas", 30), topic("one", 1), topic("two", null)], { favorites: ["atlas"] });
      const { navigate } = await import("/assets/app-nav.js");
      const { chatPath } = await import("/assets/app-route.js");
      fire(toggle(pg), "click"); await settle();
      navigate(chatPath("one")); await settle();
      expect(rows(pg)).toEqual(["atlas", "one", "two"]);
      expect(pg.root.querySelector('[data-agent-row="one"] a.active')).toBeTruthy();
      nav.setNavFilter({ q: "two" }); await settle();
      expect(rows(pg)).toEqual(["atlas", "one", "two"]);
      nav.setNavFilter({ q: "" }); navigate(chatPath("atlas")); await settle();
      expect(rows(pg)).toEqual(["atlas"]);
      expect(toggle(pg).querySelector(".unread")).toBeFalsy();
      applyStatus({ instances: [I("atlas", 30), topic("one", 0)] }); await settle();
      expect(toggle(pg).querySelector(".unread")).toBeTruthy();
    });
  });

  const sortBtn = (pg: AppPage) => pg.root.querySelector("#instanceList .nav-sort-btn") as any;

  it("M-4428: a compact row shows its context share after the time, in one left-aligned column; a share alone when there is no reply yet; none for a Windows agent", async () => {
    const { pg, nav } = await sidebar([I("two", 2), I("hours", 11 * 60, { context_pct: 99.4 }), I("never", null), I("win", 3, { runtime: "windows" })]);
    nav.sidebarDensityStore.set({ value: "compact", layout: "desk" }); await settle(3);
    const meta = (name: string) => [...(rowOf(pg, name).querySelector(".inst-line2 > .inst-meta")?.children || [])].map((c: any) => [c.className.replace(/ fresh$/, ""), c.textContent]);   // a recent reply is highlighted too
    expect(meta("two")).toEqual([["inst-when", "2 min ago"], ["inst-when inst-when-short", "2 min"], ["inst-ctx", "40%"]]);
    expect(meta("hours")).toEqual([["inst-when", "11 h ago"], ["inst-when inst-when-short", "11 h"], ["inst-ctx", "99%"]]);
    expect(meta("never")).toEqual([["inst-ctx", "40%"]]);                      // no reply yet: the share still shows
    expect(meta("win")).toEqual([["inst-when", "3 min ago"], ["inst-when inst-when-short", "3 min"]]);   // no share for a Windows agent
    // Prism on #5167: the link is named by its names (aria-label); its description is one time and the labelled share.
    const described = (name: string) => { const a = rowOf(pg, name), id = a.getAttribute("aria-describedby"); return id ? pg.root.querySelector(`[id="${id}"]`)?.textContent : null; };
    expect([described("two"), described("hours"), described("never"), described("win")]).toEqual(["2 min ago · Context: 40%", "11 h ago · Context: 99%", "Context: 40%", "3 min ago"]);
    // The short time keeps the full one's hover text (which kind of activity, and when).
    const times = rowOf(pg, "hours").querySelectorAll(".inst-meta > .inst-when");
    expect(times[1].getAttribute("title")).toBe(times[0].getAttribute("title"));
    expect(times[1].getAttribute("title")).toBeTruthy();
    // zh-TW: 「11 小時前 99%」, and 「11 小時」 for a narrow row.
    (await import("/assets/app-i18n.js")).setLang("zh-TW"); await settle(3);
    expect(meta("hours")).toEqual([["inst-when", "11 小時前"], ["inst-when inst-when-short", "11 小時"], ["inst-ctx", "99%"]]);
    expect(described("hours")).toBe("11 小時前 · 上下文：99%");
    // The desk's detailed rows keep their own text as the link's name: no description is added there.
    nav.sidebarDensityStore.set({ value: "detailed", layout: "desk" }); await settle(3);
    expect(rowOf(pg, "hours").getAttribute("aria-describedby")).toBeNull();
  });
  it("M-4428 (Prism on #5167): rows whose group and name would run together still get their own description ids", async () => {
    const { pg, nav } = await sidebar([I("c", 2, { tags: ["a-b"], context_pct: 10 }), I("b-c", 30, { tags: ["a"], context_pct: 90 })]);
    nav.sidebarDensityStore.set({ value: "compact", layout: "desk" }); await settle(3);
    const one = rowOf(pg, "c"), two = rowOf(pg, "b-c");
    const ids = [one.getAttribute("aria-describedby"), two.getAttribute("aria-describedby")];
    expect(ids[0]).toBeTruthy(); expect(ids[1]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    const text = (id: string) => pg.root.querySelector(`[id="${id}"]`)?.textContent;
    expect([text(ids[0]!), text(ids[1]!)]).toEqual(["2 min ago · Context: 10%", "30 min ago · Context: 90%"]);
    expect(pg.root.querySelectorAll(`[id="${ids[0]}"]`).length).toBe(1);
  });
  it("M-4428 (app.css): the column is left-aligned and wide enough for the longest; a narrow row shows the short time; the phone's detailed rows show the share after the time", async () => {
    const css = (await import("node:fs")).readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).toContain(".inst-meta { display: inline-flex; align-items: baseline; gap: 4px; flex: none; justify-content: flex-start; white-space: nowrap; }");
    expect(css).toContain(".inst-nav.compact .inst-meta { font-size: var(--fs-xs); min-width: var(--inst-meta-w, 8.6em); }");   // M-4452
    expect(css).toMatch(/@container nav-row \(max-width: 170px\) \{\s*\.inst-nav\.compact \.inst-meta > \.inst-when:not\(\.inst-when-short\) \{ display: none; \}\s*\.inst-nav\.compact \.inst-meta > \.inst-when-short \{ display: inline; \}/);
    expect(css).toContain(".inst-nav.compact .inst-line2 > .inst-meta { min-width: var(--inst-meta-w, 7em); }");
    expect(css).not.toContain(".inst-nav:not(.compact) .inst-meta");          // M-4456: the phone's detailed rows are the desk's
    expect(css).not.toContain("data-m4428-narrow");                            // the prototype's variant B is gone
  });
  it("M-4428 PR2: the % turns amber at 85 % of where it last compacted on its own — compact rows and the phone's detailed rows; never without a point", async () => {
    const W = { context_window: 1_000_000 };
    const { pg, nav } = await sidebar([
      I("near", 2, { ...W, context_pct: 35, context_used: 350_000, autocompact_seen: 400_000 }),   // 87.5 % of the point
      I("far", 2, { ...W, context_pct: 30, context_used: 300_000, autocompact_seen: 400_000 }),    // 75 %
      I("past", 2, { ...W, context_pct: 99, autocompact_seen: 400_000 }),                          // no use given: the share of the window
      I("nopoint", 2, { ...W, context_pct: 99, context_used: 990_000 }),                           // 99 %, but no point: never guessed
      I("grok", 2, { backend: "grok", context_pct: 90 }),
    ]);
    const ctx = (name: string) => rowOf(pg, name).querySelector(".inst-meta > .inst-ctx")?.className;
    nav.sidebarDensityStore.set({ value: "compact", layout: "desk" }); await settle(3);
    expect(["near", "far", "past", "nopoint", "grok"].map(ctx)).toEqual(["inst-ctx near", "inst-ctx", "inst-ctx near", "inst-ctx", "inst-ctx"]);
    // M-4456: a detailed row's % (the desk's and, now, the phone's) turns amber the same way; a Windows agent's word never does.
    nav.sidebarDensityStore.set({ value: "detailed", layout: "desk" }); await settle(3);
    const vmeta = (name: string) => rowOf(pg, name).querySelector(".inst-line > .v-meta")?.className;
    expect(["near", "far", "past", "nopoint", "grok"].map(vmeta)).toEqual(["v-meta near", "v-meta", "v-meta near", "v-meta", "v-meta"]);
    const css = (await import("node:fs")).readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).toContain(".inst-nav .inst-meta > .inst-ctx.near { color: var(--warn); }");
    expect(css).toContain(".v-meta.near { color: var(--warn); }");
  });
  it("honors Settings → Look → Turn off colours in both sidebar densities on desktop and phone", async () => {
    const { pg, nav } = await sidebar([I("alpha", 3, { color: { person: "preset:teal" } })]);
    const colors = await import("/assets/identity-color.js");
    for (const layout of ["desk", "phone"] as const) {
      for (const value of ["compact", "detailed"] as const) {
        nav.sidebarDensityStore.set({ value, layout });
        for (const off of [false, true, false]) {
          colors.setColorsOff(off);
          await settle(4);
          const row = rowOf(pg, "alpha");
          expect(row.classList.contains("id-name"), layout + " " + value).toBe(!off);
          for (const mode of ["light", "dark"]) {
            expect(Boolean(row.style["--id-name-" + mode])).toBe(!off);
          }
        }
      }
    }
    // Drain the preference debounce before the next mounted page.
    await new Promise(resolve => setTimeout(resolve, 450));
    expect(posts.at(-1).set["color.off"]).toBeNull();
  });

  it("keeps the end of a desktop compact ID, and fades only when more rows are below", async () => {
    const id = "example-team-leader-t123456";
    const { pg, nav } = await sidebar([I(id, 1), I("worker", 2, { display_name: "Long nickname" })]);
    nav.sidebarDensityStore.set({ value: "compact", layout: "desk" }); await settle(3);
    const name = rowOf(pg, id).querySelector(".inst-name");
    expect(name.title || name.getAttribute("title")).toBe(id);
    expect(name.querySelector(".inst-id-end").textContent).toBe("3456");
    expect(rowOf(pg, "Long nickname").querySelector(".inst-id-end")).toBeNull();
    const list = pg.root.querySelector("#instanceList") as any;
    const more = (top: number) => {
      list.scrollTop = top;
      list.dispatchEvent(new Event("scroll"));
      return list.hasAttribute("data-more-below");
    };
    Object.defineProperties(list, { clientHeight: { value: 310 }, scrollHeight: { value: 500 } });
    expect(more(0)).toBe(true);
    expect(more(189.5)).toBe(false);
    expect(more(192)).toBe(false);
    expect(more(100)).toBe(true);
    nav.sidebarDensityStore.set({ value: "compact", layout: "phone" }); await settle(3);
    expect(rowOf(pg, id).querySelector(".inst-id-end")).toBeNull();
    const css = (await import("node:fs")).readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).not.toMatch(/\.inst-nav[^{}]* \.inst-name *\{[^}]*\bcolor:/);
    expect(css).toContain(".inst-nav:not(.compact) .v-li { gap: var(--s-2); }");
    expect(css).toMatch(/#instanceList\[data-more-below\][^{]*\{[^}]*mask-image: linear-gradient/);
  });
  it("M-4456 (the user 12-13): the phone's detailed rows are the desk's — the % on the name's line, the other name and the time on the second; compact stays", async () => {
    const W = { context_window: 1_000_000 };
    const { pg, nav } = await sidebar([
      I("two", 30, { display_name: "Two", context_pct: 40 }),
      I("near", 360, { ...W, context_pct: 35, context_used: 350_000, autocompact_seen: 400_000 }),
      I("win", 3, { runtime: "windows", context_pct: 12 }),
    ], { narrow: true });
    const line = (name: string, sel: string) => [...(rowOf(pg, name).querySelector(sel)?.children ?? [])].map((c: any) => [c.className, c.textContent]);
    nav.sidebarDensityStore.set({ value: "detailed", layout: "phone" }); await settle(3);
    expect(pg.root.querySelector(".inst-nav.compact")).toBeNull();
    expect(line("Two", ".inst-line")).toEqual([["inst-name", "Two"], ["v-meta", "40%"]]);
    expect(line("Two", ".inst-line2")).toEqual([["inst-alt", "two"], ["inst-when", "30 min ago"]]);
    expect(line("near", ".inst-line")).toEqual([["inst-name", "near"], ["v-meta near", "35%"]]);
    expect(line("near", ".inst-line2")).toEqual([["inst-alt", ""], ["inst-when", "6 h ago"]]);
    expect(line("win", ".inst-line")).toEqual([["inst-name", "win"], ["v-meta", "Windows"]]);
    expect(pg.root.querySelectorAll(".inst-meta, .inst-ctx").length).toBe(0);
    expect(rowOf(pg, "Two").querySelector(".av .av-cli")).toBeTruthy();   // the CLI on the avatar, as the desk draws it
    (await import("/assets/app-i18n.js")).setLang("zh-TW"); await settle(3);
    expect(line("near", ".inst-line2")).toEqual([["inst-alt", ""], ["inst-when", "6 小時前"]]);
    // Compact on the phone keeps its time-and-% column.
    nav.sidebarDensityStore.set({ value: "compact", layout: "phone" }); await settle(3);
    expect(line("near", ".inst-meta").map(([c]) => c)).toEqual(["inst-when", "inst-when inst-when-short", "inst-ctx near"]);
    const css = (await import("node:fs")).readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).toContain(".sidebar.fleet-side .inst-row-menu, .sidebar.fleet-side .v-group-kind { display: none !important; }");
    expect(css).toContain(".sidebar.fleet-side:not(.drawer-narrow) .inst-nav:not(.compact) .v-inst :is(.inst-alt, .inst-when, .inst-machine, .v-meta) { font-size: var(--fs-sm);");
    expect(css).toContain(".sidebar.fleet-side:not(.drawer-narrow) .v-inst .av .av-cli { left: -3px; top: -3px; width: 18px; height: 18px;");
  });
  it("M-4428 PR2: the row's tooltip says the window and the tokens in use, then where it last compacted on its own or that its CLI decides; EN and zh-TW", async () => {
    const { nav } = await sidebar([]);
    const tip = (o: Record<string, unknown>) => nav.instanceTooltip(I("a", 2, o)).split("\n").filter((l: string) => /Context|上下文|compact|壓縮/i.test(l));
    expect(tip({ context_pct: 62, context_window: 1_000_000, context_used: 620_000, autocompact_seen: 400_000 }))
      .toEqual(["Context: 62%", "Context window 1M · about 620k used", "Last compacted automatically at about 400k"]);
    expect(tip({ context_pct: 12, context_window: 200_000, context_used: 24_000 })).toEqual(["Context: 12%", "Context window 200k · about 24k used", "Claude Code decides when to compact"]);
    expect(tip({ backend: "grok", context_pct: 2 })).toEqual(["Context: 2%"]);   // Grok has a window, but AgEnD does not read it (Prism on #5173)
    expect(tip({ backend: "codex", context_pct: 40, context_window_none: true })).toEqual(["Context: 40%", "This CLI doesn't report its context window"]);
    expect(tip({ backend: "codex", context_pct: 40 })).toEqual(["Context: 40%"]);   // a frame without the fleet's word on it (View's roster): nothing said
    expect(tip({ context_pct: null, context_window: 1_000_000 })).toEqual(["Context: Unavailable"]);   // just compacted: no share, nothing more
    expect(tip({ context_pct: 40 })).toEqual(["Context: 40%"]);   // Claude with no window in this frame (View's roster): nothing said about it
    expect(tip({ runtime: "windows", context_pct: 40, context_window: 1_000_000 })).toEqual(["Context: 40%"]);
    (await import("/assets/app-i18n.js")).setLang("zh-TW");
    expect(tip({ context_pct: 62, context_window: 1_000_000, context_used: 620_000, autocompact_seen: 400_000 }))
      .toEqual(["上下文：62%", "上下文視窗 1M · 已用約 620k", "上次在約 400k 時自動壓縮"]);
    expect(tip({ context_pct: 12, context_window: 200_000, context_used: 24_000 })).toEqual(["上下文：12%", "上下文視窗 200k · 已用約 24k", "自動壓縮點：由 Claude Code 決定"]);
    expect(tip({ backend: "codex", context_pct: 40, context_window_none: true })).toEqual(["上下文：40%", "上下文視窗：這個 CLI 沒有提供"]);
  });
  it("B5: the name and its % on the first line; the time at the end of the second; fresh ones highlighted and fading", async () => {
    const { pg } = await sidebar([I("fresh", 0.4), I("two", 2), I("old", 25), I("hours", 180), I("days", 4 * 1440), I("never", null)]);
    const line = (name: string, sel: string) => [...rowOf(pg, name).querySelector(sel).children].map((c: any) => [c.className.split(" ")[0], c.textContent]);
    expect(line("two", ".inst-line")).toEqual([["inst-name", "two"], ["v-meta", "40%"]]);
    expect(line("two", ".inst-line2")).toEqual([["inst-alt", ""], ["inst-when", "2 min ago"]]);
    expect(["fresh", "old", "hours", "days"].map((n) => rowOf(pg, n).querySelector(".inst-when").textContent)).toEqual(["just now", "25 min ago", "3 h ago", "4 d ago"]);
    expect(rowOf(pg, "never").querySelector(".inst-line2"), "no reply kept: one line").toBeNull();
    // The highlight: under 10 minutes, its strength falling with age; a reply under a minute pulses once.
    const state = (n: string) => { const a = rowOf(pg, n); return [a.classList.contains("replied"), a.classList.contains("just"), (a.style["--reply-a"] ?? ""), a.querySelector(".inst-when")?.classList.contains("fresh") ?? null]; };
    expect([state("fresh"), state("two"), state("old")]).toEqual([[true, true, "0.960", true], [true, false, "0.800", true], [false, false, "", false]]);
    expect(rowOf(pg, "two").parentNode.className).toContain("two-line");
  });
  it("the times and the highlight move on by themselves (a tick every 30 s): two minutes later, 4 min ago and fainter", async () => {
    const { pg } = await sidebar([I("two", 2)]);
    vi.advanceTimersByTime(120_000); await settle(3);
    expect([rowOf(pg, "two").querySelector(".inst-when").textContent, rowOf(pg, "two").style["--reply-a"]]).toEqual(["4 min ago", "0.600"]);
  });
  it("zh-TW", async () => {
    const { pg } = await sidebar([I("a", 0.2), I("b", 7), I("c", 120), I("d", 1500), I("e", 3000)], { lang: "zh-TW" });
    expect(["a", "b", "c", "d", "e"].map((n) => rowOf(pg, n).querySelector(".inst-when").textContent)).toEqual(["剛剛", "7 分鐘前", "2 小時前", "昨天", "2 天前"]);
    expect(sortBtn(pg).textContent).toBe("自訂");
  });
  it("Custom (the default): a new reply never moves a row", async () => {
    const list = [I("alpha", 50), I("beta", 40), I("gamma", 30)];
    const { pg, applyStatus } = await sidebar(list, { favorites: ["gamma", "alpha"] });
    const before = groups(pg);
    expect(before).toEqual([["Favorites", ["gamma", "alpha"]], ["ops", ["beta"]]]);
    applyStatus({ instances: [I("alpha", 0), I("beta", 0.5), I("gamma", 30)] }); await settle(3);
    expect(groups(pg), "the same order").toEqual(before);
    expect(sortBtn(pg).textContent).toBe("Custom");
  });
  it("Recent replies: favorites keep their order; the rest is one list, the last reply first (none last, in their order)", async () => {
    const { pg } = await sidebar([I("fav-old", 300), I("fav-new", 1), I("x", 20), I("y", 3), I("z", null), I("w", 600, { tags: ["other"] })],
      { favorites: ["fav-old", "fav-new"], sort: { mode: "recent", favs: "fixed" } });
    expect(groups(pg)).toEqual([["Favorites", ["fav-old", "fav-new"]], ["Recent replies first", ["y", "x", "w", "z"]]]);
    expect([sortBtn(pg).textContent, sortBtn(pg).classList.contains("on")]).toEqual(["Recent replies", true]);
    expect(pg.root.querySelector("#instanceList .v-recent [draggable]"), "nothing is dragged while sorted by reply").toBeNull();
  });
  it("…and with 'sorted by last reply too', the favorites as well", async () => {
    const { pg } = await sidebar([I("fav-old", 300), I("fav-new", 1), I("x", 20)], { favorites: ["fav-old", "fav-new"], sort: { mode: "recent", favs: "recent" } });
    expect(groups(pg)).toEqual([["Favorites", ["fav-new", "fav-old"]], ["Recent replies first", ["x"]]]);
  });
  it("the menu: choosing changes the list at once, and is written as nav.sort (kept: read back on the next page load)", async () => {
    const { pg, nav } = await sidebar([I("fav", 300), I("x", 20), I("y", 3)], { favorites: ["fav"] });
    fire(sortBtn(pg), "click"); await settle();
    expect(sortBtn(pg).getAttribute("aria-expanded")).toBe("true");
    const radio = (group: string, value: string) => ([...pg.root.querySelectorAll(`.nav-sort-menu input`)] as any[]).find((i) => i.getAttribute("name") === `nav-sort-${group}` && i.value === value);
    expect([radio("mode", "custom").checked, radio("favs", "fixed").checked]).toEqual([true, true]);
    fire(radio("mode", "recent"), "change"); await settle();
    expect(groups(pg)).toEqual([["Favorites", ["fav"]], ["Recent replies first", ["y", "x"]]]);
    await new Promise((r) => setTimeout(r, 450));
    expect(posts.at(-1)).toEqual({ set: { "nav.sort": { mode: "recent", favs: "fixed" } } });
    expect(pg.storage.get("agend_nav_sort")).toBe(JSON.stringify({ mode: "recent", favs: "fixed" }));
    nav.loadNavPrefs();
    expect(nav.navStore.get().sort).toEqual({ mode: "recent", favs: "fixed" });
  });
  it("another device switches the sort: this page's list follows (the host's change, read)", async () => {
    const { pg } = await sidebar([I("fav", 300), I("x", 20), I("y", 3)], { favorites: ["fav"] });
    expect(groups(pg)).toEqual([["Favorites", ["fav"]], ["ops", ["x", "y"]]]);
    host["nav.sort"] = { mode: "recent", favs: "fixed" }; rev++;
    await (await import("/assets/app-prefs.js")).refresh(); await settle(3);
    expect([groups(pg), sortBtn(pg).textContent]).toEqual([[["Favorites", ["fav"]], ["Recent replies first", ["y", "x"]]], "Recent replies"]);
  });
  it("Escape or a click elsewhere closes the menu", async () => {
    const { pg } = await sidebar([I("x", 20)]);
    fire(sortBtn(pg), "click"); await settle();
    fire(pg.document, "keydown", { key: "Escape" }); await settle();
    expect(pg.root.querySelector(".nav-sort-menu")).toBeNull();
    fire(sortBtn(pg), "click"); await settle();
    fire(pg.document.body, "pointerdown"); await settle();
    expect(pg.root.querySelector(".nav-sort-menu")).toBeNull();
  });
  it("CSS: the pulse stops under reduced motion (the rule as specific as the one it stops); the menu spans the header, inside the sidebar", async () => {
    const css = (await import("node:fs")).readFileSync("src/ui/shared/app.css", "utf8");
    const pulse = /\n(\.inst\.just[^{]*)\{ animation: inst-just/.exec(css)![1]!.trim();
    expect(css).toContain(`@media (prefers-reduced-motion: reduce) { ${pulse} { animation: none; }`);
    expect(css).toMatch(/\.inst-head \{ position: relative; \}/);
    expect(css).toMatch(/\.nav-sort \{ position: static;/);
    expect(css).toMatch(/\.nav-sort-menu \{ position: absolute; left: 0; right: 0;/);
  });
  it("#2855 a guest: a star is saved (nav.favorites); folding a group (nav.collapsed, not a guest's key) stays on this browser", async () => {
    const { pg } = await sidebar([I("a", 20), I("b", 1)], { guest: true });
    fire(pg.root.querySelector(".inst-row-menu > button"), "click"); await settle();
    fire(pg.root.querySelector('[role="menuitem"]'), "click"); await settle();
    fire(pg.root.querySelector(".v-group-head"), "click"); await settle();
    vi.useRealTimers(); await new Promise((r) => setTimeout(r, 450));
    expect(posts.map((p) => Object.keys(p.set))).toEqual([["nav.favorites"]]);
    expect(posts[0].set["nav.favorites"]).toHaveLength(1);
  });
  it("#2855 a guest: its own sort — reply times (its status carries only the replies its channel showed), the sort button, sorted by reply; never dragged", async () => {
    const { pg } = await sidebar([I("a", 20), I("b", 1)], { sort: { mode: "recent", favs: "fixed" }, guest: true });
    expect(groups(pg)).toEqual([["Recent replies first", ["b", "a"]]]);
    expect([!!pg.root.querySelector(".inst-when"), sortBtn(pg)?.textContent]).toEqual([true, "Recent replies"]);
    expect(pg.root.querySelector("#instanceList [draggable]"), "a guest never reorders").toBeNull();
  });
});

describe("#2181 review: the anonymous View reader — no reply times there, so always Custom", () => {
  const mounted: AppPage[] = [];
  const dirs: string[] = [];
  afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  /** A real /api/profiles answer: the status frame has the reply times (beta replied last), the projection carries none. */
  function profiles(): Array<Record<string, unknown>> {
    const dir = mkdtempSync(join(tmpdir(), "rt-2179-")); dirs.push(dir);
    let body = "";
    const res = { writeHead() { return res; }, setHeader() {}, end(b?: string) { body = b ?? ""; } } as any;
    handleViewRequest({ method: "GET", headers: {} } as any, res, new URL("http://localhost/api/profiles"), {
      webToken: null, dataDir: dir, logger: { debug() {}, info() {}, warn() {}, error() {} },
      fleetConfig: { defaults: { backend: "claude-code" }, instances: { alpha: { working_directory: dir, tags: ["G"] }, beta: { working_directory: dir, tags: ["G"] } } },
      getInstanceStatus: () => "running", resolveInstanceModel: () => ({ model: "" }),
      getUiStatus: () => ({ instances: [{ name: "alpha", status: "running", last_reply: ago(50) }, { name: "beta", status: "running", last_reply: ago(1) }] }),
    } as never);
    return JSON.parse(body);
  }
  it("a Recent replies choice kept in this browser: the anonymous list stays in its own order, says no mode, shows no times", async () => {
    const roster = profiles();
    expect(roster.map((r) => [r.instance_name, "last_reply" in r]), "the projection carries no reply time").toEqual([["alpha", false], ["beta", false]]);
    const pg = page({ url: "http://127.0.0.1:19280/view", storage: { agend_tour_done: "1", agend_nav_sort: JSON.stringify({ mode: "recent", favs: "fixed" }) } });
    mounted.push(pg);
    const nav = await import("/assets/instance-nav.js");
    nav.sidebarDensityStore.set({ value: "detailed", layout: "desk" });   // M-3252: these rows are the detailed ones (a desktop now defaults to compact)
    nav.loadNavPrefs();
    expect(nav.navStore.get().sort.mode, "the kept choice is read").toBe("recent");
    await pg.mount(h(nav.InstanceNav, { route: { panel: "view", instance: null }, items: roster, viewOnly: true }));
    await settle(3);
    const groups = [...pg.root.querySelectorAll(".v-group")].map((g: any) => [g.querySelector(".v-group-head .grow").textContent, [...g.querySelectorAll(".inst-name")].map((n: any) => n.textContent)]);
    expect(groups).toEqual([["G", ["alpha", "beta"]]]);
    expect([pg.root.querySelector(".nav-sort-btn"), pg.root.querySelector(".v-recent"), pg.root.querySelector(".inst-when")]).toEqual([null, null, null]);
  });
});
