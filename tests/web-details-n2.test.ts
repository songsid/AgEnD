/**
 * #1523 N2 (docs/design/web-unified-instance-nav.md §3.2, §3.3; decisions Q1 = B, Q4 = A): one instance's Details at
 * /ui/fleet/agent/<name> and the Chat | View | Details switch that keeps the instance. #2183 (the user's call): the
 * sidebar's "Fleet" row that went to the open instance's Details, and the phone's Fleet-as-Details tab, are gone — Details
 * is the switch's. The real Shell, router, store and panels in the mini
 * DOM; fetch is a fake that records what is called.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
let calls: string[] = [];
let detail: Record<string, unknown> = {};
let failWrites = false;       // a settings write the server refuses
let webDevExtra: Record<string, unknown> = {};
let webDevDetail: Record<string, unknown> = {};   // M-4428: fields web-dev's Details read adds   // keys web-dev has in fleet.yaml besides its directory and description
const live = (name: string, o: Record<string, unknown> = {}) => ({ name, status: "running", backend: "claude-code", model: "opus", context_pct: 10, tags: [], execution_state: "idle", ...o });
const INSTANCES = [live("web-dev", { tags: ["Platform"] }), live("api-server", { status: "stopped" }), live("qa-bot", { status: "paused" }), live("classic-ops-1", { tags: ["classic"] }), live("loner", { card_v: "v1" })];
/** #1629 r4 §1: loner's identity card, as GET /api/card/loner answers it (a person's tagline over the agent's bio). */
const PIC = "a".repeat(32);
const CARD = { portrait: { id: PIC, by: "agent", src: `/api/card/loner/portrait?v=${PIC}` }, banner: { id: PIC, by: "human", src: `/api/card/other/banner?v=${PIC}` },
  tagline: { text: "<b>Reviews</b> your PRs", by: "human" }, bio: { text: "Line one\nhttps://example.com", by: "agent" }, limits: {} };
const ROOM = { name: "classic-ops-1", status: "running", kind: "classic", description: "the ops room", display_name: "Ops", working_directory: null, backend: "codex", tags: ["classic"],
  binding: null, room: { name: "ops", channel_id: "555", adapter_id: "discord" }, model: "gpt", model_source: "live", effort: null, context_pct: 5, statusline: {}, recent_activity: [] };
/** Answers for /ui/instance/<name> held by a test: each read takes the next one (a promise it can settle later). */
const held = new Map<string, Array<Promise<{ status: number; body: unknown }>>>();
const DETAIL = (name: string) => ({
  name, status: "running", description: "Builds the site", display_name: "Web developer", working_directory: "/w/web", backend: "claude-code",
  tags: ["Platform", "web"], binding: { channel_id: "discord-2", topic_id: "1234", general_topic: false },
  model: "opus", model_source: "live", effort: null, context_pct: 42, statusline: {}, recent_activity: [{ timestamp: "2026-10-10 01:02:03", event: "message", summary: "hello" }],
});

async function fakeFetch(url: string, init: { method?: string } = {}) {
  const m = init.method || "GET";
  calls.push(`${m} ${url}`);
  const SETTINGS: Record<string, unknown> = {
    "/api/settings/schema": { impacts: {}, order: ["now", "instance", "fleet"] },
    "/api/settings/fleet/raw": { defaults: {}, channels: [], instances: { "web-dev": { working_directory: "/w/web", description: "Builds the site", ...webDevExtra } } },
    "/api/settings/classic": { defaults: {}, channels: { "555:discord": { instanceName: "classic-ops-1", name: "ops", adapterId: "discord", channelId: "555", backend: "codex" } } }, "/api/settings/connections": [],
    "/api/settings/status-emojis": { keys: [], builtins: { discord: {}, telegram: {} }, telegram_allowed: [], suggestions: [] }, "/api/fleet": { version: "2.2.0", instances: [{ name: "web-dev", status: "running" }] },
    "/api/profiles": [{ instance_name: "web-dev", status: "running", backend: "claude-code", tags: [] }], "/api/settings/pending": [],
    // #2246 step 3: web-dev's work on the task board (its `task mine`).
    "/ui/tasks/work?instance=web-dev": { instances: [{ name: "web-dev", doing: [{ id: "S-3", title: "Build the API", assignee: "web-dev", unmetDeps: [] }], blocked: [], review: [],
      ready: [], waiting: [{ id: "S-4", title: "The page", assignee: "web-dev", unmetDeps: ["S-3"] }], mains: [], sentBack: [], newComments: [] }] },
    "/api/card/loner": CARD,
  };
  if (m === "GET" && Object.prototype.hasOwnProperty.call(SETTINGS, url)) return { ok: true, status: 200, json: async () => structuredClone(SETTINGS[url]), text: async () => "" };
  if (url.startsWith("/ui/instance/") && held.get(decodeURIComponent(url.slice("/ui/instance/".length)))?.length) {
    const a = await held.get(decodeURIComponent(url.slice("/ui/instance/".length)))!.shift()!;
    return { ok: a.status < 300, status: a.status, json: async () => a.body, text: async () => JSON.stringify(a.body) };
  }
  if (failWrites && m === "PATCH") return { ok: false, status: 500, json: async () => ({ error: "boom" }), text: async () => "{\"error\":\"boom\"}" };
  const body: unknown = url.startsWith("/ui/instance/") ? detail[decodeURIComponent(url.slice("/ui/instance/".length))] ?? { error: "Instance not found" }
    : m === "POST" ? { ok: true } : {};
  const status = url.startsWith("/ui/instance/") && !detail[decodeURIComponent(url.slice("/ui/instance/".length))] ? 404 : 200;
  return { ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

let details: any, chat: any, req: any;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/preview.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fakeFetch;
  // @ts-expect-error — a JS module of the app, with no types
  chat = await import("../src/ui/panel-chat.js");
  // @ts-expect-error — a JS module of the app, with no types
  details = await import("../src/ui/panel-details.js");
  // @ts-expect-error — a JS module of the app, with no types
  req = await import("../src/ui/settings-request.js");
  chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: () => new Promise(() => {}) } });
  base.restore();
});
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  (await import("/assets/app-store.js")).appStore.set({ viewOnly: false });
  req.takeAgentRequest();
  held.clear();
  failWrites = false;
  webDevExtra = {};
  webDevDetail = {};
  (globalThis as any).confirm = undefined;
  calls = [];
});

const PANELS = () => new Map([
  ["chat", { load: async () => chat.ChatPanel }], ["details", { load: async () => details.DetailsPanel }],
  ["view", { Component: () => h("div", { class: "stub-view" }, "view") }], ["fleet", { Component: () => h("div", { class: "stub-fleet" }, "fleet") }],
  ["settings", { Component: () => h("div", { class: "stub-settings" }, "settings") }], ["needs", { Component: () => h("div", { class: "stub-needs" }, "needs") }],
]);
async function app(path: string, opts: { matchNarrow?: boolean } = {}) {
  const pg = page({ url: `http://127.0.0.1:19280${path}`, storage: { agend_tour_done: "1" }, ...opts });
  mounted.push(pg);
  (globalThis as any).fetch = fakeFetch;
  detail = { "web-dev": { ...DETAIL("web-dev"), ...webDevDetail }, "api-server": { ...DETAIL("api-server"), status: "stopped", binding: { channel_id: "telegram", implicit: true, topic_id: null, general_topic: false } },
    "qa-bot": { ...DETAIL("qa-bot"), status: "paused" }, "classic-ops-1": ROOM, loner: { ...DETAIL("loner"), binding: { channel_id: null, implicit: false, topic_id: null, general_topic: false } } };
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  startRouter(pg.window);
  applyStatus({ instances: INSTANCES });
  await pg.mount(h(Shell, { panels: PANELS(), onNewInstance() {} }));
  await settle(6);
  return pg;
}
/** A page load of `path`: the page before it gone first (unmounted, its globals restored). */
async function reload(prev: AppPage, path: string) { await prev.unmount(); prev.restore(); mounted.splice(mounted.indexOf(prev), 1); return app(path); }
/** The settings module is loaded when a category first opens (a dynamic import: real time in this harness). */
const untilRead = async () => { for (let i = 0; i < 80 && !calls.includes("GET /api/settings/fleet/raw"); i++) await new Promise(r => setTimeout(r, 100)); };
const go = async (path: string) => { const { navigate } = await import("/assets/app-nav.js"); navigate(path); await settle(6); };
it("Claude's observed model line follows the live frame and recovery without reloading Details", async () => {
  const pg = await app("/ui/fleet/agent/web-dev");
  const { applyStatus } = await import("/assets/app-store.js");
  const observation = { configured: "claude-opus-5-5", launch: "claude-opus-5-5", session: "claude-opus-5-5", lastServed: "claude-opus-4-8",
    active: { id: "incident", original: "claude-opus-5-5", served: "claude-opus-4-8", cause: "safeguards", scope: "turn", since: 1 } };
  applyStatus({ instances: [live("web-dev", { model_observation: observation })] }); await settle(5);
  expect(pg.root.textContent).toContain("Model switched by safeguards: Opus 5.5 → Opus 4.8 · turn");
  expect(pg.root.textContent).toContain("Configured model"); expect(pg.root.textContent).toContain("Last served model");
  expect(pg.root.querySelectorAll(".p-details .kv .k").map((el: any) => el.textContent).filter((text: string) => /^(Model|Configured model|Session model|Last served model)$/.test(text)))
    .toEqual(["Session model", "Configured model", "Last served model"]);
  applyStatus({ instances: [live("web-dev", { model_observation: { ...observation, lastServed: "claude-opus-5-5", active: null } })] }); await settle(5);
  expect(pg.root.querySelector(".model-switch")).toBeNull();
  expect(calls.filter(c => c === "GET /ui/instance/web-dev")).toHaveLength(1);
});
const route = async () => (await import("/assets/app-nav.js")).navStore.get().route;
const sideLinks = (pg: AppPage) => pg.root.querySelectorAll(".side-nav a.side-row").map((a: any) => a.getAttribute("href"));
const tabs = (pg: AppPage) => pg.root.querySelectorAll("nav.tabs a.tab").map((a: any) => [a.getAttribute("href"), a.getAttribute("aria-current") ?? null]);
const sw = (pg: AppPage) => pg.root.querySelectorAll(".inst-switch a.seg-item").map((a: any) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current") ?? null]);
const menuItems = async (pg: AppPage) => {
  pg.root.querySelector(".p-details .menu > button").click(); await settle();
  return pg.root.querySelectorAll(".p-details .menu-list .menu-item").map((b: any) => b.textContent.trim());
};
const choose = async (pg: AppPage, label: string) => {
  if (!pg.root.querySelector(".p-details .menu-list")) { pg.root.querySelector(".p-details .menu > button").click(); await settle(); }
  pg.root.querySelectorAll(".p-details .menu-list .menu-item").find((b: any) => b.textContent.trim() === label).click(); await settle(4);
};

describe("#2183: an instance's Details is its header's tab — no sidebar row or phone tab of its own", () => {
  it("from Chat, View, Log or Details of an instance: the sidebar has only Fleet and Needs you; the phone's Chat tab is current and goes to its chat", async () => {
    const pg = await app("/ui/chat/web-dev");
    const out: unknown[] = [];
    for (const path of ["/ui/chat/web-dev", "/view/api-server", "/ui/log/qa-bot", "/ui/fleet/agent/qa-bot", "/settings"]) {
      await go(path);
      out.push([path, sideLinks(pg), tabs(pg)]);
    }
    const four = (chat: string, cur: string | null) => [[chat, cur === "chat" ? "page" : null], ["/ui/needs", null], ["/ui/fleet/org", null], ["/settings", cur === "settings" ? "page" : null]];
    expect(out).toEqual([
      ["/ui/chat/web-dev", ["/ui/fleet/org", "/ui/needs"], four("/ui/chat/web-dev", "chat")],
      ["/view/api-server", ["/ui/fleet/org", "/ui/needs"], four("/ui/chat/api-server", "chat")],
      ["/ui/log/qa-bot", ["/ui/fleet/org", "/ui/needs"], four("/ui/chat/qa-bot", "chat")],
      ["/ui/fleet/agent/qa-bot", ["/ui/fleet/org", "/ui/needs"], four("/ui/chat/qa-bot", "chat")],
      ["/settings", ["/ui/fleet/org", "/ui/needs"], four("/ui/chat/web-dev", "settings")],   // the last chat opened (agend_last_instance)
    ]);
  });
});

describe("the switch keeps the instance", () => {
  it("Chat and Details of web-dev: Chat | View | Details of web-dev, the current one marked; a reload of the URL keeps the view", async () => {
    const pg = await app("/ui/chat/web-dev");
    const want = (cur: string) => [["Chat", "/ui/chat/web-dev", cur === "chat" ? "page" : null], ["View", "/view/web-dev", cur === "view" ? "page" : null],
      ["Log", "/ui/log/web-dev", cur === "log" ? "page" : null], ["Settings", "/ui/fleet/agent/web-dev", cur === "details" ? "page" : null]];   // #1218: Log
    expect(sw(pg)).toEqual(want("chat"));
    const d = pg.root.querySelectorAll(".inst-switch a.seg-item").find((a: any) => a.textContent === "Settings");
    fire(d, "click", { button: 0 }); await settle(6);
    expect([await route(), sw(pg)]).toEqual([{ panel: "details", instance: "web-dev" }, want("details")]);
    const again = await reload(pg, "/ui/fleet/agent/web-dev");
    expect(sw(again)).toEqual(want("details"));
  });
  it("Chat's ⋯ → Details is the page now, not a dialog", async () => {
    const pg = await app("/ui/chat/web-dev");
    pg.root.querySelector(".p-chat .menu > button").click(); await settle();
    pg.root.querySelectorAll(".p-chat .menu-list .menu-item").find((b: any) => b.textContent.trim() === "Agent details").click(); await settle(6);
    expect([await route(), pg.root.querySelector("dialog") ? "dialog" : null]).toEqual([{ panel: "details", instance: "web-dev" }, null]);
  });
  it("Chat's ⋯ → Full width: off by default; checked, the chat takes the panel's width (data-width), kept on this device; no item on a phone", async () => {
    const pg = await app("/ui/chat/web-dev");
    const open = async () => { pg.root.querySelector(".p-chat .panel-head .menu:not(.chat-card-menu) > button").click(); await settle(); };
    const item = () => pg.root.querySelectorAll(".p-chat .menu-list [role=menuitemcheckbox]").find((b: any) => b.textContent.trim() === "Full width");
    const state = () => [pg.root.querySelector(".p-chat").getAttribute("data-width"), item()?.getAttribute("aria-checked") ?? null, pg.storage.get("agend_chat_full_width") ?? null];
    await open();
    expect(state()).toEqual([null, "false", null]);
    item().click(); await settle(2);
    expect(state()).toEqual(["full", "true", "on"]);
    // The root's class stays the template's: the theme's classes (applyTheme, by classList) are not wiped by the toggle.
    expect(pg.root.querySelector(".p-chat").getAttribute("class")).toBe("panel p-chat");
    item().click(); await settle(2);
    expect(state()).toEqual([null, "false", null]);
    await pg.unmount(); pg.restore(); mounted.splice(mounted.indexOf(pg), 1);
    const phone = await app("/ui/chat/web-dev", { matchNarrow: true });
    // M-3166: a phone's ⋯ is a sheet (Appearance opens the chat's look items in place) — and Full width is no item of it.
    phone.root.querySelector(".p-chat .panel-head .chat-sheet-more").click(); await settle();
    const look = phone.root.querySelectorAll(".chat-sheet .chat-sheet-row").find((b: any) => b.textContent.trim().startsWith("Appearance"));
    look?.click(); await settle();
    const texts = phone.root.querySelectorAll(".chat-sheet button").map((b: any) => b.textContent.trim());
    expect([texts.length > 0, texts.includes("Full width")]).toEqual([true, false]);
  });
  it("Full width's CSS: only on a desk, the thread and the composer lose the column cap; a person's bubble keeps its own", async () => {
    const css = (await import("node:fs")).readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
    expect(css).toContain('@media (min-width: 900px) and (pointer: fine), (min-width: 900px) and (pointer: none), (min-width: 900px) and (min-height: 501px), (min-width: 1024px) { .p-chat[data-width="full"] .thread, .p-chat[data-width="full"] .dock-col { max-width: none; } }');
    expect(css).toContain(".msg.user { align-self: flex-end; max-width: min(80%, 620px); }");
    expect(css.match(/data-width="full"\][^{]*\.msg/g)).toBeNull();
  });
});

describe("Details (Q1 = B)", () => {
  it("runtime, recent activity and a read-only config summary — nothing to edit on the page", async () => {
    const pg = await app("/ui/fleet/agent/web-dev");
    const rows = Object.fromEntries(pg.root.querySelectorAll(".p-details .d-config .kv").map((r: any) => [r.querySelector(".k").textContent, r.querySelector(".v").textContent]));
    expect(rows).toEqual({ "Display name": "Web developer", Description: "Builds the site", Directory: "/w/web", "Bound to": "discord-2, topic 1234", Tags: "Platformweb" });
    expect(pg.root.querySelector(".p-details .activity")?.textContent ?? "").toContain("hello");
    expect(pg.root.querySelectorAll(".p-details input, .p-details textarea, .p-details select").length, "read only").toBe(0);
    expect(calls.filter(c => c.startsWith("GET /ui/instance/")), "one read when it opens").toEqual(["GET /ui/instance/web-dev"]);
  });
  it("#2246 step 3: its work on the task board, read once; a card opens on the board", async () => {
    const pg = await app("/ui/fleet/agent/web-dev");
    await settle(4);
    const lines = pg.root.querySelectorAll(".p-details .d-board .tw-line");
    expect(lines.map((l: any) => [l.querySelector(".tw-kind").textContent, l.querySelector(".tb-code").textContent, l.querySelector(".tw-note")?.textContent ?? ""]))
      .toEqual([["In progress", "S-3", ""], ["Waiting on", "S-4", "waits for S-3"]]);
    expect(calls.filter(c => c.startsWith("GET /ui/tasks/work")), "one read").toEqual(["GET /ui/tasks/work?instance=web-dev"]);
    lines[0].click(); await settle(4);
    expect(location.pathname + location.search).toBe("/ui/fleet?card=S-3");
  });
  it("the actions are the state's, through the existing calls: running → restart / stop / pause; stopped → start; paused → wake", async () => {
    const pg = await app("/ui/fleet/agent/web-dev");
    // Carried over, none new (leader 2026-10-10): no Delete on Details — it stays in Chat's ⋯ and Settings.
    // #1629: then a person's Lock and Reset of the agent's web theme.
    const THEME = ["Colour…", "Lock theme", "Reset theme…"];   // #1958: its colour, before the theme's Lock and Reset
    expect(await menuItems(pg)).toEqual(["Restart agent", "Stop agent", "Pause", ...THEME]);
    // S-1552: Stop asks first, in the same words as Settings; "no" sends nothing.
    const asked: string[] = []; let answer = false;
    (globalThis as any).confirm = (msg: string) => { asked.push(msg); return answer; };
    await choose(pg, "Stop agent");
    expect(calls.filter(c => c.startsWith("POST"))).toEqual([]);
    expect(asked).toEqual(["Stop web-dev? This interrupts any work in progress."]);
    // It names the agent as this page's title does.
    const { applyStatus } = await import("/assets/app-store.js");
    applyStatus({ instances: INSTANCES.map((i: any) => i.name === "web-dev" ? { ...i, display_name: "Web Builder" } : i) }); await settle(4);
    answer = true;
    await choose(pg, "Stop agent");
    expect(asked.at(-1)).toBe("Stop Web Builder? This interrupts any work in progress.");
    await choose(pg, "Pause");
    expect(calls.filter(c => c.startsWith("POST"))).toEqual(["POST /ui/stop/web-dev", "POST /api/settings/instances/web-dev/pause"]);
    await go("/ui/fleet/agent/api-server");
    expect(await menuItems(pg)).toEqual(["Start agent", ...THEME]);
    await go("/ui/fleet/agent/qa-bot");
    expect(await menuItems(pg)).toEqual(["Wake", ...THEME]);
    await choose(pg, "Wake");
    expect(calls.filter(c => c.startsWith("POST")).at(-1)).toBe("POST /api/settings/instances/qa-bot/wake");
  });
  it("the agent's settings are on this page (Settings tab, ?cat=basic) — no Edit in Settings menu item or button, and nothing asks Settings for a dialog", async () => {
    const pg = await app("/ui/fleet/agent/web-dev");
    expect(calls.filter(c => c.includes("/api/settings/") && !c.includes("restart-pending"))).toEqual([]);   // the Overview alone reads no configuration (the shell's own restart check is not it)
    expect(pg.root.querySelector(".p-details .d-edit-settings")).toBeNull();
    expect(pg.root.querySelector(".p-details .d-config")?.textContent).not.toContain("Settings");              // no "Read only — change it in Settings" line either
    await go("/ui/fleet/agent/web-dev?cat=basic"); await untilRead(); await settle(10);
    expect([await route(), pg.window.location.search, req.takeAgentRequest()]).toEqual([{ panel: "details", instance: "web-dev" }, "?cat=basic", null]);
    expect(calls).toContain("GET /api/settings/fleet/raw");                         // read once, when a settings category first opens
    expect(pg.root.querySelector(".p-details #ap-panel-basic #ag-dn")).not.toBeNull();
    expect(pg.root.querySelector(".p-details #ap-panel-basic")?.hasAttribute("hidden")).toBe(false);
    expect(pg.root.querySelector(".p-details #ap-panel-runtime")?.hasAttribute("hidden")).toBe(true);
  });
  it("an unknown instance: not found, with no actions", async () => {
    const pg = await app("/ui/fleet/agent/nobody");
    expect([pg.root.querySelector(".p-details .empty-title")?.textContent ?? null, pg.root.querySelector(".p-details .menu") ? "menu" : null]).toEqual(["No instance called “nobody”", null]);
  });
});

describe("View: the switch for a signed-in person, none for the anonymous reader", () => {
  it("signed in: Chat | View | Details of the instance; view-only: no switch", async () => {
    const { ViewPanel } = await import("/assets/panel-view.js");
    const { viewStore } = await import("/assets/view-roster-store.js");
    const { appStore } = await import("/assets/app-store.js");
    for (const viewOnly of [false, true]) {
      const pg = page({ url: "http://127.0.0.1:19280/view/web-dev", storage: { agend_tour_done: "1" } });
      mounted.push(pg);
      (globalThis as any).fetch = fakeFetch;
      appStore.set({ viewOnly });
      viewStore.set({ loaded: true, error: null, roster: [{ instance_name: "web-dev", status: "running", backend: "claude-code", tags: [] }] });
      await pg.mount(h(ViewPanel, { route: { panel: "view", instance: "web-dev" }, navKey: `view:web-dev|${viewOnly}` }));
      await settle(3);
      expect([viewOnly, sw(pg)]).toEqual(viewOnly ? [true, []] : [false, [["Chat", "/ui/chat/web-dev", null], ["View", "/view/web-dev", "page"], ["Log", "/ui/log/web-dev", null], ["Settings", "/ui/fleet/agent/web-dev", null]]]);
      await pg.unmount(); pg.restore(); mounted.splice(mounted.indexOf(pg), 1);
    }
  });
});

describe("the Settings tab of an agent (Details & settings)", () => {
  const navItems = (pg: AppPage) => pg.root.querySelectorAll(".p-details > .s-nav .seg-item").map((a: any) => [a.textContent.replace("●", "").trim(), a.getAttribute("href"), a.getAttribute("aria-current") ?? null]);
  it("the categories are the shared Settings nav (Status / Settings groups, an icon before each item); no category is the phone's list", async () => {
    const pg = await app("/ui/fleet/agent/web-dev");
    expect(pg.root.querySelector(".p-details")?.getAttribute("data-view")).toBe("index");
    expect(pg.root.querySelectorAll(".p-details > .s-nav .s-nav-head").map((x: any) => x.textContent)).toEqual(["Status", "Settings"]);
    expect(navItems(pg)).toEqual([["Overview", "/ui/fleet/agent/web-dev?cat=overview", "page"], ["Basic info", "/ui/fleet/agent/web-dev?cat=basic", null],
      ["Runtime & model", "/ui/fleet/agent/web-dev?cat=runtime", null], ["Workspace", "/ui/fleet/agent/web-dev?cat=work", null],
      ["Channels", "/ui/fleet/agent/web-dev?cat=channel", null], ["Advanced", "/ui/fleet/agent/web-dev?cat=adv", null],
      ["Who can use", "/ui/fleet/agent/web-dev?cat=access", null],   // M-3734
      ["Permissions", "/ui/fleet/agent/web-dev?cat=permissions", null]]);   // M-3339
    expect(pg.root.querySelectorAll(".p-details > .s-nav .seg-item svg.icon").length).toBe(8);       // an icon in front of every item you can open
    expect(pg.root.querySelector(".p-details .s-back")?.getAttribute("href")).toBe("/ui/fleet/agent/web-dev");
    // The Overview keeps everything Details showed (read-only), and the ⋯ menu's actions.
    expect(pg.root.querySelector("#ap-panel-overview")?.hasAttribute("hidden")).toBe(false);
    expect(pg.root.querySelector(".p-details .d-config")).not.toBeNull();
    expect(pg.root.querySelectorAll(".p-details .d-actions button").map((b: any) => b.textContent.trim())).toEqual(["Restart agent", "Stop agent", "Pause"]);
  });
  it("an edit is staged at once (the Settings bar, a dot on its category), the draft stays when another category opens, and Discard puts it back", async () => {
    const pg = await app("/ui/fleet/agent/web-dev?cat=basic");
    await untilRead(); await settle(12);
    expect(pg.root.querySelector(".p-details")?.getAttribute("data-view")).toBe("section");
    expect(pg.root.querySelector(".p-details > .s-pending")).toBeNull();
    const desc = pg.root.querySelector("#ag-desc"); desc.value = "Builds the site, faster"; fire(desc, "input"); await settle(8);
    expect(pg.root.querySelector(".p-details > .s-pending")?.textContent).toContain("1 unsaved change");
    expect(pg.root.querySelectorAll(".p-details > .s-nav .count").length).toBe(1);
    expect(navItems(pg).filter((i: any) => i[0] === "Basic info")).toHaveLength(1);
    await go("/ui/fleet/agent/web-dev?cat=work"); await settle(8);
    expect(pg.root.querySelector("#ap-panel-work")?.hasAttribute("hidden")).toBe(false);
    expect(pg.root.querySelector("#ap-panel-basic")?.hasAttribute("hidden")).toBe(true);
    expect(pg.root.querySelector("#ag-desc").value).toBe("Builds the site, faster");              // kept, not drawn again from what is saved
    expect(pg.root.querySelector(".p-details > .s-pending")).not.toBeNull();
    // Discard: the forms start again from what is saved, nothing staged.
    pg.root.querySelectorAll(".p-details > .s-pending .btn").find((b: any) => b.textContent.trim() === "Discard").click(); await settle(8);
    await untilRead(); await settle(12);
    expect(pg.root.querySelector(".p-details > .s-pending")).toBeNull();
    expect(pg.root.querySelector("#ag-desc").value).toBe("Builds the site");
    expect(pg.root.querySelectorAll(".p-details > .s-nav .count").length).toBe(0);
  });
  it("putting an edit back leaves nothing staged; a value that is not valid is staged as invalid (Save waits)", async () => {
    const pg = await app("/ui/fleet/agent/web-dev?cat=adv");
    await untilRead(); await settle(12);
    const cards = pg.root.querySelector("#ag-cards"); cards.value = "0"; fire(cards, "input"); await settle(8);
    const bar = pg.root.querySelector(".p-details > .s-pending");
    expect(bar).not.toBeNull();
    expect(bar.querySelector(".btn-primary").disabled).toBe(true);
    cards.value = "1"; fire(cards, "input"); await settle(8);
    expect(pg.root.querySelector(".p-details > .s-pending")).toBeNull();
  });
  it("a Save that fails keeps the draft and the Settings bar, and it can be saved again (the page is not drawn again from what is saved)", async () => {
    const pg = await app("/ui/fleet/agent/web-dev?cat=basic");
    await untilRead(); await settle(12);
    const desc = pg.root.querySelector("#ag-desc"); desc.value = "Builds the site, twice"; fire(desc, "input"); await settle(8);
    failWrites = true;
    const save = () => pg.root.querySelector(".p-details > .s-pending .btn-primary").click();
    const patches = () => calls.filter(c => c === "PATCH /api/settings/fleet/instances/web-dev").length;
    save();
    for (let i = 0; i < 40 && !patches(); i++) await new Promise(r => setTimeout(r, 50));
    await settle(20); await untilRead(); await new Promise(r => setTimeout(r, 300)); await settle(20);
    expect(patches()).toBe(1);
    expect(pg.root.querySelector("#ag-desc").value).toBe("Builds the site, twice");             // the draft is still in the form
    expect(pg.root.querySelector(".p-details > .s-pending")?.textContent).toContain("1 unsaved change");   // and the change is staged again
    expect(pg.root.querySelectorAll(".p-details > .s-nav .count").length).toBe(1);
    save();                                                                                     // …so it can be saved again
    for (let i = 0; i < 40 && patches() < 2; i++) await new Promise(r => setTimeout(r, 50));
    expect(patches()).toBe(2);
  });
  it("turning the MCP proxy reply on asks first (it can post raw screen text); a no writes nothing, a yes writes", async () => {
    const pg = await app("/ui/fleet/agent/web-dev?cat=adv");
    await untilRead(); await settle(12);
    const box = pg.root.querySelector("#ag-mcp-proxy"); box.checked = true; fire(box, "change"); await settle(8);
    const asked: string[] = []; let answer = false;
    (globalThis as any).confirm = (msg: string) => { asked.push(msg); return answer; };
    const save = async () => { pg.root.querySelector(".p-details > .s-pending .btn-primary").click(); await settle(20); await new Promise(r => setTimeout(r, 200)); await settle(10); };
    const patches = () => calls.filter(c => c === "PATCH /api/settings/fleet/instances/web-dev").length;
    await save();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("MCP proxy reply");
    expect(patches()).toBe(0);
    expect(pg.root.querySelector(".p-details > .s-pending")).not.toBeNull();                      // still staged
    answer = true;
    await save();
    expect(asked).toHaveLength(2);
    for (let i = 0; i < 40 && !patches(); i++) await new Promise(r => setTimeout(r, 50));
    expect(patches()).toBe(1);
  });
  it("the page's root has its own class (p-agent-page), so the shared menu rules can later be scoped to it", async () => {
    const pg = await app("/ui/fleet/agent/web-dev");
    expect(pg.root.querySelector(".p-details")?.className).toContain("p-agent-page");
  });
  it("a ClassicBot room: Overview, Runtime & model, Channels & replies, Who can use (M-3734) and Permissions (M-3339) only", async () => {
    const pg = await app("/ui/fleet/agent/classic-ops-1?cat=channel");
    await untilRead(); await settle(12);
    expect(navItems(pg).map((i: any) => i[0])).toEqual(["Overview", "Runtime & model", "Channels & replies", "Who can use", "Permissions"]);
    expect(pg.root.querySelector("#ap-panel-channel #cl-tp")).not.toBeNull();
    expect(pg.root.querySelector("#ap-panel-runtime #cl-be")).not.toBeNull();
  });
  it("the sidebar's Settings action goes to Basic info, and the row itself still opens the chat", async () => {
    const pg = await app("/ui/chat/web-dev");
    const row = pg.root.querySelectorAll(".inst-nav .v-li").find((li: any) => li.querySelector(".inst-name")?.textContent === "web-dev");
    expect(row.querySelector("a.inst").getAttribute("href")).toBe("/ui/chat/web-dev");
    fire(row.querySelector(".inst-row-menu > button"), "click"); await settle();
    const settings = row.querySelectorAll('[role="menuitem"]').find((item: any) => item.textContent === "Settings");
    expect(settings.querySelector(".icon")).not.toBeNull(); fire(settings, "click"); await settle();
    expect(pg.window.location.pathname + pg.window.location.search).toBe("/ui/fleet/agent/web-dev?cat=basic");
  });
});

describe("Edit in Settings: that agent's dialog — only an agent Settings knows", () => {
  async function settings(want: string | null) {
    // @ts-expect-error — a JS module of the app, with no types
    const S = await import("../src/ui/panel-settings.js");
    const pg = page({ url: "http://127.0.0.1:19280/settings", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    (globalThis as any).fetch = fakeFetch;
    if (want !== null) req.requestAgentSettings(want);
    await pg.mount(h(S.SettingsPanel, { route: { panel: "settings", section: "agents" }, navKey: `settings:agents|${want}|en` }));
    await settle(8);
    return pg;
  }
  it("web-dev: its dialog opens once the data is in; asked once (a second visit opens nothing)", async () => {
    const pg = await settings("web-dev");
    expect(pg.root.querySelector("dialog")?.textContent ?? "").toContain("ID: web-dev");
    expect(req.takeAgentRequest(), "taken").toBeNull();
  });
  it("an agent this configuration does not have (or an inherited key): nothing opens", async () => {
    for (const name of ["nobody", "__proto__", "constructor"]) {
      const pg = await settings(name);
      expect([name, pg.root.querySelector("dialog") ? "dialog" : null]).toEqual([name, null]);
      await pg.unmount(); pg.restore(); mounted.splice(mounted.indexOf(pg), 1);
    }
  });
});

describe("the MCP proxy reply's confirmation on the Settings path (makeCtx: confirms agentPage.confirmMcpProxy)", () => {
  /** Settings → Agents, web-dev's dialog open (requested as "Edit in Settings" was): tick or untick the box, press Done, then Settings' own Save. */
  async function run(extra: Record<string, unknown>, on: boolean, answers: boolean[]) {
    webDevExtra = extra;
    // @ts-expect-error — a JS module of the app, with no types
    const S = await import("../src/ui/panel-settings.js");
    const pg = page({ url: "http://127.0.0.1:19280/settings", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    (globalThis as any).fetch = fakeFetch;
    req.requestAgentSettings("web-dev");
    await pg.mount(h(S.SettingsPanel, { route: { panel: "settings", section: "agents" }, navKey: `settings:agents|mcp|${on}` }));
    await settle(8);
    const box = pg.root.querySelector("dialog #ag-mcp-proxy");
    expect(box, "the dialog has the MCP proxy reply box").not.toBeNull();
    box.checked = on; fire(box, "change"); await settle(6);
    const done = pg.root.querySelectorAll("dialog .btn-primary").find((b: any) => b.textContent.trim() === "Done");
    done.click(); await settle(8);
    const asked: string[] = [];
    (globalThis as any).confirm = (msg: string) => { asked.push(msg); return answers.shift() ?? true; };
    const save = async () => { pg.root.querySelector(".s-pending .btn-primary").click(); await settle(20); await new Promise(r => setTimeout(r, 200)); await settle(10); };
    const patches = () => calls.filter(c => c === "PATCH /api/settings/fleet/instances/web-dev").length;
    return { pg, asked, save, patches };
  }
  it("turning it on asks first; declining applies nothing and keeps it staged; accepting applies it", async () => {
    const { pg, asked, save, patches } = await run({}, true, [false, true]);
    expect(pg.root.querySelector(".s-pending"), "staged by Done").not.toBeNull();
    await save();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("MCP proxy reply");
    expect(asked[0]).toContain("secrets");                                  // the named threat: raw screen text posted to a channel
    expect(patches(), "declined: nothing written").toBe(0);
    expect(pg.root.querySelector(".s-pending"), "declined: still staged").not.toBeNull();
    await save();
    expect(asked).toHaveLength(2);
    for (let i = 0; i < 40 && !patches(); i++) await new Promise(r => setTimeout(r, 50));
    expect(patches()).toBe(1);
  });
  it("turning it off does not ask", async () => {
    const { asked, save, patches } = await run({ mcp_proxy_reply: true }, false, []);
    await save();
    for (let i = 0; i < 40 && !patches(); i++) await new Promise(r => setTimeout(r, 50));
    expect(asked, "no question").toEqual([]);
    expect(patches()).toBe(1);
  });
});

describe("#1561 review", () => {
  const rowsOf = (pg: AppPage) => Object.fromEntries(pg.root.querySelectorAll(".p-details .d-config .kv").map((r: any) => [r.querySelector(".k").textContent, r.querySelector(".v").textContent]));
  it("a ClassicBot room: its own summary (no directory), Classic's actions only (pause), and its settings on this page (Runtime & model first)", async () => {
    const pg = await app("/ui/fleet/agent/classic-ops-1");
    expect(rowsOf(pg)).toEqual({ "Display name": "Ops", Description: "the ops room", "Bound to": "ClassicBot room #ops (discord)", Tags: "classic" });
    expect(await menuItems(pg)).toEqual(["Pause", "Colour…", "Lock theme", "Reset theme…"]);   // #1629: a Classic room's agent has a theme too; #1958 a colour
    expect(pg.root.querySelector(".p-details .d-edit-settings")).toBeNull();
    await go("/ui/fleet/agent/classic-ops-1?cat=runtime"); await untilRead(); await settle(10);
    // its settings are on this page too (a room has no basic info: it starts at Runtime & model).
    expect([await route(), pg.window.location.search, req.takeAgentRequest()]).toEqual([{ panel: "details", instance: "classic-ops-1" }, "?cat=runtime", null]);
    expect(pg.root.querySelector(".p-details #ap-panel-runtime #cl-be")).not.toBeNull();
  });
  it("bound by default to the first connection says so; web only only when the fleet has no connection", async () => {
    const pg = await app("/ui/fleet/agent/api-server");
    expect(rowsOf(pg)["Bound to"]).toBe("telegram (the first connection, by default), no topic yet");
    await go("/ui/fleet/agent/loner");
    expect(rowsOf(pg)["Bound to"]).toBe("not bound (web only)");
  });
  it("Retry: an older read still on its way never overwrites a newer answer (failed or not)", async () => {
    const gate = () => { let open!: (v: { status: number; body: unknown }) => void; const p = new Promise<{ status: number; body: unknown }>((r) => { open = r; }); return { p, open }; };
    const a = gate(), b = gate();
    held.set("web-dev", [Promise.resolve({ status: 500, body: { error: "x" } }), a.p, b.p]);
    const pg = await app("/ui/fleet/agent/web-dev");
    const retry = () => pg.root.querySelector(".p-details .error-state .btn");
    expect(retry()?.textContent ?? null, "the first read failed").toBe("Try again");
    retry().click(); await settle();                       // Retry A: held
    retry().click(); await settle();                       // Retry B: held
    b.open({ status: 200, body: { ...DETAIL("web-dev"), description: "newest" } }); await settle(4);
    expect(rowsOf(pg).Description).toBe("newest");
    a.open({ status: 500, body: { error: "late" } }); await settle(4);
    expect([rowsOf(pg).Description ?? null, pg.root.querySelector(".p-details .error-state") ? "failed" : null]).toEqual(["newest", null]);
  });
});

describe("#1561 review: Settings opens a ClassicBot room's own dialog", () => {
  it("a classic request opens ClassicDialog for that room; a fleet agent's name as classic opens nothing", async () => {
    // @ts-expect-error — a JS module of the app, with no types
    const S = await import("../src/ui/panel-settings.js");
    for (const [name, want] of [["classic-ops-1", "dialog"], ["web-dev", null]] as const) {
      const pg = page({ url: "http://127.0.0.1:19280/settings/classic", storage: { agend_tour_done: "1" } });
      mounted.push(pg);
      (globalThis as any).fetch = fakeFetch;
      req.requestAgentSettings(name, "classic");
      await pg.mount(h(S.SettingsPanel, { route: { panel: "settings", section: "classic" }, navKey: `settings:classic|${name}|en` }));
      await settle(8);
      const dlg = pg.root.querySelector("dialog");
      expect([name, dlg ? "dialog" : null, dlg ? /ops/.test(dlg.textContent) : null]).toEqual([name, want, want ? true : null]);
      await pg.unmount(); pg.restore(); mounted.splice(mounted.indexOf(pg), 1);
    }
  });
});

describe("#1629 r4 §1: the identity card", () => {
  it("Details: at the top, text as text (never markup or a link), only this card's own picture paths, sized by its own S / M / L", async () => {
    const pg = await app("/ui/fleet/agent/loner");
    const card = pg.root.querySelector(".p-details .id-card");
    expect(card?.getAttribute("class")).toBe("id-card card-m");
    expect([card.querySelector(".id-tagline").textContent, card.querySelector(".id-bio").textContent]).toEqual(["<b>Reviews</b> your PRs", "Line one\nhttps://example.com"]);
    expect([card.querySelectorAll("b").length, card.querySelectorAll("a").length]).toEqual([0, 0]);
    expect(card.querySelectorAll("img").map((i: any) => [i.getAttribute("class"), i.getAttribute("src")])).toEqual([["id-portrait", `/api/card/loner/portrait?v=${PIC}`]]);   // another card's banner path is dropped
    expect(card.querySelector(".id-tagline").getAttribute("title")).toBe("set by a person");
    const size = (label: string) => card.querySelectorAll(".card-size .seg-item").find((b: any) => b.textContent === label);
    size("L").click(); await settle(2);
    expect([pg.root.querySelector(".p-details .id-card").getAttribute("class"), JSON.parse(pg.storage.get("agend_card_sizes") ?? "null")]).toEqual(["id-card card-l", { loner: "l" }]);
    size("M").click(); await settle(2);   // the default: its entry goes
    expect([pg.root.querySelector(".p-details .id-card").getAttribute("class"), pg.storage.get("agend_card_sizes") ?? null]).toEqual(["id-card card-m", null]);
    expect(calls.filter(c => c === "GET /api/card/loner").length).toBeLessThanOrEqual(1);   // once per version (the store is module-wide)
  });
  it("an instance with no card_v shows none, and reads none", async () => {
    const pg = await app("/ui/fleet/agent/web-dev");
    expect([pg.root.querySelector(".p-details .id-card"), calls.filter(c => c.startsWith("GET /api/card/"))]).toEqual([null, []]);
  });
  it("Chat: hidden by default — the header's card menu (one button, pressed-looking while shown) shows and hides it; nothing on the card; this device's choice, at the chat's own compact size", async () => {
    const pg = await app("/ui/chat/loner");
    const btn = () => pg.root.querySelector(".p-chat .panel-head .chat-card-menu > button");
    const item = (k: number) => pg.root.querySelectorAll(".p-chat .chat-card-menu [role=menuitemcheckbox]")[k];
    const items = () => [...pg.root.querySelectorAll(".p-chat .chat-card-menu [role=menuitemcheckbox]")].map((b: any) => [b.textContent, b.getAttribute("aria-checked"), b.hasAttribute("disabled")]);
    expect([pg.root.querySelector(".p-chat .chat-card"), pg.root.querySelector(".chat-card-toggle"), btn().getAttribute("aria-label"), btn().getAttribute("aria-haspopup"), btn().getAttribute("class")])
      .toEqual([null, null, "Identity card", "menu", "icon-btn"]);
    btn().click(); await settle(2);
    // This card has no banner (another card's path is dropped): it cannot fold, so its second item is disabled.
    expect(items()).toEqual([["Show card", "false", false], ["Show picture and bio", "false", true]]);
    item(0).click(); await settle(2);
    expect([pg.root.querySelector(".p-chat .id-card").getAttribute("class"), pg.root.querySelector(".p-chat .card-size"), pg.storage.get("agend_chat_card"), btn().getAttribute("class"), items()[0], pg.root.querySelectorAll(".p-chat .id-card button").length])
      .toEqual(["id-card card-c bs-m", null, "open", "icon-btn active", ["Show card", "true", false], 0]);
    // #2038: its banner follows this card's size choice (made on Details or in View).
    const { setCardSize } = await import("/assets/identity-card.js");
    setCardSize("loner", "l"); await settle(2);
    expect(pg.root.querySelector(".p-chat .id-card").getAttribute("class")).toBe("id-card card-c bs-l");
    setCardSize("loner", "m"); await settle(2);
    item(0).click(); await settle(2);
    expect([pg.root.querySelector(".p-chat .id-card"), pg.storage.get("agend_chat_card") ?? null, btn().getAttribute("class")]).toEqual([null, null, "icon-btn"]);
  });
  it("#2217: in the chat, with a banner — the card menu's Show picture and bio folds the row away (the banner stays) and back, kept on this device; disabled while the card is hidden", async () => {
    const saved = CARD.banner.src;
    CARD.banner.src = `/api/card/loner/banner?v=${PIC}`;                      // this card's own banner this time
    try {
      const pg = await app("/ui/chat/loner");
      // A new card version: the card store is module-wide, and v1 was read (without a banner) by the tests above.
      const { applyStatus } = await import("/assets/app-store.js");
      applyStatus({ instances: INSTANCES.map((i: any) => i.name === "loner" ? { ...i, card_v: "v2-banner" } : i) }); await settle(6);
      const q = (sel: string) => pg.root.querySelector(`.p-chat ${sel}`);
      const item = (k: number) => pg.root.querySelectorAll(".p-chat .chat-card-menu [role=menuitemcheckbox]")[k];
      q(".panel-head .chat-card-menu > button").click(); await settle(2);
      expect([item(1).getAttribute("aria-checked"), item(1).hasAttribute("disabled")], "hidden card: picture and bio greyed").toEqual(["true", true]);
      item(0).click(); await settle(2);
      expect([item(1).getAttribute("aria-checked"), item(1).hasAttribute("disabled"), pg.root.querySelectorAll(".p-chat .id-card button").length]).toEqual(["true", false, 0]);
      item(1).click(); await settle(2);
      expect([q(".id-row"), q(".id-portrait"), q(".id-bio"), !!q(".id-banner"), q(".id-card").getAttribute("class"), pg.storage.get("agend_chat_card_row"), item(1).getAttribute("aria-checked"), pg.root.querySelectorAll(".p-chat .id-card button").length])
        .toEqual([null, null, null, true, "id-card card-c bs-m row-hidden", "hidden", "false", 0]);
      item(1).click(); await settle(2);
      expect([!!q(".id-row"), !!q(".id-bio"), q(".id-card").getAttribute("class"), pg.storage.get("agend_chat_card_row") ?? null, item(1).getAttribute("aria-checked")])
        .toEqual([true, true, "id-card card-c bs-m", null, "true"]);
      // Prism (#2227): the banner fails to load — the card shows its row, and the menu's second item greys out with it.
      q("img.id-banner").dispatchEvent(new (globalThis as any).Event("error")); await settle(2);
      expect([q("img.id-banner"), !!q(".id-row"), item(1).hasAttribute("disabled"), item(1).getAttribute("aria-checked")]).toEqual([null, true, true, "false"]);
    } finally { CARD.banner.src = saved; }
  });
  it("#2038: the banner's height follows the card's width (an aspect per size) between a floor and a ceiling — never half the size token", async () => {
    const css = (await import("node:fs")).readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
    const rule = (sel: string) => { const i = css.indexOf(`${sel} {`); expect(i, sel).toBeGreaterThanOrEqual(0); return css.slice(i, css.indexOf("}", i)); };
    // #2089: the floor and the ceiling yield to the box's width ÷ 2.25 on a narrow column (never narrower than 9 : 4).
    expect(rule(".id-banner")).toContain("aspect-ratio: var(--id-ar);\n  min-height: min(var(--id-bmin), calc(100cqw / 2.25)); max-height: min(var(--id-bmax), calc(100cqw / 2.25)); object-fit: cover;");
    expect(css).not.toContain("calc(var(--id-h) / 2)");
    // Every size, the chat header's and a phone's, sets a floor below its ceiling, and the chat's floor is at least 96 px.
    const px = (sel: string, v: string, from = 0) => { const i = css.indexOf(`${sel} {`, from); const m = new RegExp(`--${v}: (\\d+)px`).exec(css.slice(i, css.indexOf("}", i))); return m ? Number(m[1]) : null; };
    const phone = css.indexOf("@media (max-width: 479px) {\n  .id-card.card-s");
    expect(phone).toBeGreaterThan(0);
    for (const [sel, from] of [[".id-card", 0], [".id-card.card-s", 0], [".id-card.card-l", 0], [".id-card.card-c", 0], [".id-card.card-c.bs-s", 0], [".id-card.card-c.bs-l", 0],
      [".id-card.card-s", phone], [".id-card.card-m", phone], [".id-card.card-l", phone], [".id-card.card-c", phone], [".id-card.card-c.bs-s", phone], [".id-card.card-c.bs-l", phone]] as const) {
      const lo = px(sel, "id-bmin", from), hi = px(sel, "id-bmax", from);
      expect([lo !== null && hi !== null && lo < hi, sel, from > 0]).toEqual([true, sel, from > 0]);
      if (sel.startsWith(".id-card.card-c")) expect(lo!, sel).toBeGreaterThanOrEqual(80);
    }
  });
  it("a phone keeps the portrait on the text's row (the user's ask); the size control takes the line below; the chat header's card is cut to a few lines", async () => {
    const css = (await import("node:fs")).readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
    const start = css.indexOf("@media (max-width: 479px) {\n  .id-card.card-s"), phone = css.slice(start, css.indexOf("\n}", start));
    expect(start).toBeGreaterThan(0);
    // Nothing pushes the text under the portrait: the text keeps flex: 1 (base) and gets no full-width basis on a phone.
    expect(phone).not.toMatch(/\.id-text\s*\{/);
    expect(css).toContain(".id-text { flex: 1; min-width: 0; }");
    expect(phone).toContain(".card-size { flex-basis: 100%; justify-content: flex-end; }");
    // Smaller portraits on a phone, each below its desktop size.
    const h = (sel: string, from: number) => { const i = css.indexOf(`${sel} {`, from); return Number(/--id-h: (\d+)px/.exec(css.slice(i, css.indexOf("}", i)))![1]); };
    for (const sel of [".id-card.card-s", ".id-card.card-l", ".id-card.card-c"]) expect(h(sel, start), sel).toBeLessThan(h(sel, 0));
    expect(phone).toContain(".id-card.card-c .id-tagline { -webkit-line-clamp: 2; line-clamp: 2; }");
    expect(phone).toContain(".id-card.card-c .id-bio { -webkit-line-clamp: 3; line-clamp: 3; }");
  });
  it("#1888 review: the agent's working label shows only while working; its background's opacity goes through the CSSOM", async () => {
    const pg = await app("/ui/chat/loner");
    const { themesStore } = await import("/assets/app-themes.js");
    const { applyStatus } = await import("/assets/app-store.js");
    try {
      themesStore.set({ themes: { loner: { v: 1, workingLabel: "Brewing", background: { image: PIC, fit: "cover", opacity: 0.35 } } }, shown: true }); await settle(4);
      const as = async (state: string) => { applyStatus({ instances: INSTANCES.map(i => (i.name === "loner" ? { ...i, execution_state: state } : i)) }); await settle(4); return pg.root.querySelector(".p-chat .work-bar .lbl")?.textContent ?? null; };
      expect(await as("working")).toBe("Brewing");
      expect(await as("stuck")).not.toBe("Brewing");
      expect((pg.root.querySelector(".p-chat .th-bg") as any).style["--th-bg-opacity"]).toBe("0.35");
    } finally { themesStore.set({ themes: {} }); applyStatus({ instances: INSTANCES }); }
  });
});

it("M-4428 PR2: Details → Context says the window and the tokens in use, then where it last compacted on its own; the bar amber at 85 % of that point, else past 80 % of the window", async () => {
  webDevDetail = { context_pct: 35, context_window: 1_000_000, context_used: 350_000, autocompact_seen: 400_000 };
  let pg = await app("/ui/fleet/agent/web-dev");
  const note = () => pg.root.querySelector(".p-details [data-ctx-window]");
  const fill = () => ([...pg.root.querySelectorAll(".p-details .kv")] as any[]).find((r) => r.querySelector(".k")?.textContent === "Context")?.querySelector(".progress-fill")?.className;
  expect(note()?.innerHTML).toBe("Context window 1M · about 350k used<br>Last compacted automatically at about 400k");
  expect(fill()).toBe("progress-fill warn");                       // 87.5 % of the point, though only 35 % of the window
  webDevDetail = { context_pct: 30, context_window: 1_000_000, context_used: 300_000 };
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(note()?.innerHTML).toBe("Context window 1M · about 300k used<br>Claude Code decides when to compact");
  expect(fill()).toBe("progress-fill");
  // Prism on #5173: with a point, the point decides — 82 % of the window but 84.8 % of a 967k point is not amber yet …
  webDevDetail = { context_pct: 82, context_window: 1_000_000, context_used: 820_000, autocompact_seen: 967_000 };
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(fill()).toBe("progress-fill");
  webDevDetail = { context_pct: 83, context_window: 1_000_000, context_used: 822_000, autocompact_seen: 967_000 };   // 85.0 %
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(fill()).toBe("progress-fill warn");
  // … and with no point, past 80 % of the window (as before this PR), never below it.
  webDevDetail = { context_pct: 90, context_window: 1_000_000, context_used: 900_000 };
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(fill()).toBe("progress-fill warn");
  webDevDetail = { context_pct: 80, context_window: 1_000_000, context_used: 800_000 };
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(fill()).toBe("progress-fill");
  webDevDetail = { backend: "codex", context_pct: 30, context_window_none: true };
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(note()?.textContent).toBe("This CLI doesn't report its context window");
  webDevDetail = { context_pct: null, context_window: 1_000_000 };
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(note()).toBeNull();
});

it("M-4466: Details → Effort, none set: the level the CLI reports, marked as the default; a set effort as before; nothing reported, no row", async () => {
  const effort = (pg: AppPage) => ([...pg.root.querySelectorAll(".p-details .kv")] as any[]).find((r) => r.querySelector(".k")?.textContent === "Effort")?.querySelector(".v")?.textContent ?? null;
  webDevDetail = { effort: null, effort_source: "unset", effort_observed: "high" };
  let pg = await app("/ui/fleet/agent/web-dev");
  expect(effort(pg)).toBe("high (default)");
  webDevDetail = { effort: "low", effort_source: "instance", effort_observed: "high" };   // an older or mixed answer: the set one wins
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(effort(pg)).toBe("low (configured)");
  webDevDetail = { effort: null, effort_source: "unset" };
  pg = await reload(pg, "/ui/fleet/agent/web-dev");
  expect(effort(pg)).toBeNull();
});

it("shows a Kiro recommendation rather than a hard cutoff in Details", async () => {
  webDevDetail = { backend: "kiro-cli", instruction_files: { total: 40001, files: [
    { label: "AGENTS.md", bytes: 40001, kind: "file", budgets: [
      { unit: "chars", used: 40001, max: 40000, status: "over", effect: "guide" },
    ] },
  ] } };
  const pg = await app("/ui/fleet/agent/web-dev?cat=overview");
  const text = pg.root.querySelector("[data-instruction-files]").textContent;
  expect(text).toContain("Over the recommended size");
  expect(text).not.toContain("Over limit");
  const { tIn } = await import("/assets/app-i18n.js");
  expect(tIn("zh-TW", "agentPage.guideOver")).toBe("超過建議值");
});

it("shows the incomplete scan note until Details receives a complete report", async () => {
  const path = "/ui/fleet/agent/web-dev?cat=overview";
  const note = "Some files couldn't be read, so limits and the total may be incomplete.";
  const report = { files: [{ label: "AGENTS.md", bytes: 42, kind: "file" }], total: 42 };
  webDevDetail = { instruction_files: { ...report, incomplete: true } };
  let pg = await app(path);
  const card = () => pg.root.querySelector("[data-instruction-files]").textContent;
  expect(card()).toContain(note);
  expect(card()).toContain("AGENTS.md");
  webDevDetail = { instruction_files: { files: [], total: 0, incomplete: true } };
  pg = await reload(pg, path);
  expect(card()).toContain(note);
  webDevDetail = { instruction_files: report };
  pg = await reload(pg, path);
  expect(card()).toContain("AGENTS.md");
  expect(card()).not.toContain(note);
  const { tIn } = await import("/assets/app-i18n.js");
  expect(tIn("zh-TW", "agentPage.incomplete")).toBe("有些檔案無法讀取，所以上限和合計可能不完整。");
});
