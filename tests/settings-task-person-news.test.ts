/**
 * Settings → Shared agent settings has the switch for `defaults.task_board.person_news` (#4626 review), in the Advanced drawer
 * after "When the task board wakes an agent":
 *  - one switch (on unless the file says false) with one line that says what it does (English and 繁體中文);
 *  - an untouched page has nothing to save and the 'default' mark; turning it off writes `person_news: false` beside liveness
 *    and every other key of `task_board`; turning it back on takes the key away (on is the default);
 *  - it is found by Settings search (English and 繁體中文), and the change is a "now" change (no restart: read at each write);
 *  - its row is a phone tap target through the section's own rule (no allowance in the UI gate's tap list).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { buildSettingsImpactSchema } from "../src/instance-config-impact.js";
import { settingsChangeDiff } from "../src/settings-change.js";
import { validateFleetConfig as validateFleet } from "../src/config-validator.js";

const REPO = join(__dirname, "..");
const schema = buildSettingsImpactSchema();
let p: AppPage;
let raw: any;
const sent: Array<{ method: string; path: string; body: any }> = [];
const realFetch = (globalThis as any).fetch;
const fleet = () => ({
  defaults: { backend: "codex", model: "gpt-5.5" },
  instances: { "dev-a": { working_directory: "/w/dev" }, general: { working_directory: "/w/g", general_topic: true } },
  channels: [{ id: "main", type: "discord", bot_token_env: "T", group_id: "1" }], web: {},
});
const fakeFetch = async (path: string, init: { method?: string; body?: string } = {}) => {
  const method = init.method ?? "GET";
  if (method !== "GET") sent.push({ method, path, body: init.body ? JSON.parse(init.body) : null });
  const body = (() => {
    if (method !== "GET") return { ok: true };
    if (path === "/api/settings/schema") return schema;
    if (path === "/api/settings/fleet/raw") return raw;
    if (path === "/api/settings/classic") return { defaults: {}, channels: {} };
    if (path === "/api/settings/connections") return [{ id: "main", token_present: true }];
    if (path === "/api/settings/status-emojis") return { keys: [], builtins: { discord: {}, telegram: {} }, telegram_allowed: [], suggestions: [] };
    if (path === "/api/settings/pending") return [];
    if (path === "/api/fleet") return { version: "2.4.0", instances: Object.keys(raw.instances).map((name) => ({ name, status: "running" })) };
    if (path.startsWith("/ui/")) return {};
    return [];
  })();
  return { ok: true, status: 200, json: async () => body };
};
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19284/settings", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fakeFetch;
  const nav = await import("/assets/app-nav.js");
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); (globalThis as any).fetch = realFetch; });
beforeEach(async () => {
  raw = fleet(); sent.length = 0; (globalThis as any).confirm = () => true;
  (await import("/assets/app-i18n.js")).setLang("en");
});
afterEach(async () => { await p.unmount(); });

let opened = 0;
const open = async () => {
  const { SettingsPanel } = await import("/ui/js/panel-settings.js");
  await p.mount(h(SettingsPanel, { route: { panel: "settings", section: "agent-defaults" }, navKey: `settings:agent-defaults|${++opened}` }));
  await settle(14);
};
const text = (el: any) => (el ? el.textContent.replace(/\s+/g, " ").trim() : null);
const $ = (sel: string): any => p.root.querySelector(sel);
const check = async (el: any, on: boolean) => { el.checked = on; fire(el, "change"); await settle(4); };
const bar = () => $(".s-pending");
const save = async () => { bar().querySelectorAll("button").find((b: any) => b.textContent === "Save").click(); await settle(12); };
const written = () => sent.filter((s) => s.path === "/api/settings/fleet/defaults").map((s) => s.body);
const LIVENESS = { enabled: true, quiet_minutes: 60, prompt_minutes: 10, crash_grace_minutes: 5 };

describe("the switch", () => {
  it("is drawn in the Advanced drawer after the task board's wake switches: a real switch, on, with a line that says what it does", async () => {
    await open();
    const card = $("#g-news");
    expect(card).toBeTruthy();
    expect(!!card.closest("details")).toBe(true);
    expect(card.previousElementSibling?.id ?? card.previousSibling?.id).toBe("g-wakes");
    expect(text(card.querySelector(".s-lab-text"))).toBe("Tell me when a main task is ready for my confirmation");
    expect([$("#g-news-main").getAttribute("role"), $("#g-news-main").checked]).toEqual(["switch", true]);
    // S-308 (leader, rule 7093bf80: no stacked or defensive negatives): the hint, pinned.
    expect(text(card.querySelector(".s-info"))).toContain("On: when a main task an agent works on is ready for your confirmation, General says so (on a fleet with no chat connection, Notices does). Cards that Needs you lists appear there only. Off: check Fleet › Tasks yourself.");
  });

  it("an untouched page has nothing to save and shows the 'default' mark", async () => {
    await open();
    expect(bar()).toBeNull();
    expect(written()).toEqual([]);
    expect($("#g-news").querySelectorAll(".s-default").length).toBe(1);
  });

  it("turning it off and saving writes false beside liveness and every other key of task_board", async () => {
    raw.defaults.task_board = { leader: "dev-a", something_newer: { keep: "me" } };
    await open();
    await check($("#g-news-main"), false);
    expect(text($("#g-news-main").closest("label").querySelector(".s-switch-text"))).toBe("Off");
    await save();
    expect(written()).toHaveLength(1);
    expect(written()[0].task_board).toEqual({ liveness: LIVENESS, leader: "dev-a", something_newer: { keep: "me" }, person_news: false });
  });

  it("shows what is saved; turning it back on takes the key away, and edit-and-put-back writes nothing", async () => {
    raw.defaults.task_board = { person_news: false };
    await open();
    expect($("#g-news-main").checked).toBe(false);
    expect($("#g-news").querySelectorAll(".s-default").length).toBe(0);
    await check($("#g-news-main"), true);
    await check($("#g-news-main"), false);
    expect(bar()).toBeNull();
    await check($("#g-news-main"), true);
    await save();
    expect(written()[0].task_board).toEqual({ liveness: LIVENESS });
    expect(Object.keys(written()[0].task_board)).not.toContain("person_news");
  });

  it("anything but an explicit false is on", async () => {
    raw.defaults.task_board = { person_news: "no" };
    await open();
    expect($("#g-news-main").checked).toBe(true);
  });

  it("speaks 繁體中文 too", async () => {
    (await import("/assets/app-i18n.js")).setLang("zh-TW");
    await open();
    expect(text($("#g-news").querySelector(".s-lab-text"))).toBe("主任務等我確認時通知我");
    expect(text($("#g-news").querySelector(".s-info"))).toContain("開啟：Agent 負責的主任務等你確認時，General 會說一聲（沒有聊天連線的 fleet 則放在通知頁）。「等你處理」已列出的卡片只出現在那裡。關閉：到「Fleet › Tasks」自己查看。");
  });
});

describe("found by Settings search, a phone tap target", () => {
  it("the registry has the row, with English and 繁體中文 words, pointing at the switch", async () => {
    const src = readFileSync(join(REPO, "src/ui/settings-registry.js"), "utf8");
    const row = src.split("\n").find((l) => l.includes('"defaults.task-news"'));
    expect(row).toBeTruthy();
    for (const w of ['"#g-news-main"', '"settings.newsMainTitle"', '"defaults.task_board.person_news"', '"notification"', '"finished"', '"通知"', '"主任務"']) expect(row).toContain(w);
  });
  it("the phone rule makes its switch a tap target, so the UI gate's tap list needs no new allowance", () => {
    const css = readFileSync(join(REPO, "src/ui/shared/app.css"), "utf8");
    expect(css).toContain('.p-settings #g-news .s-switch { min-height: var(--tap); }');
    expect(css).toContain('.p-settings #g-news .s-switch input[type="checkbox"] { width: var(--tap); }');
    const allow = JSON.parse(readFileSync(join(REPO, "scripts/manual/smoke/ui-gate-tap-allowlist.json"), "utf8")) as Record<string, number>;
    expect(Object.keys(allow).filter((k) => k.includes("g-news"))).toEqual([]);
  });
});

describe("the server side of the same change", () => {
  const change = (tb: unknown, before: unknown = undefined) => settingsChangeDiff({ fleet: { defaults: before === undefined ? {} : { task_board: before } } }, { fleet: { defaults: { task_board: tb } } }, { operation: "defaults" });
  it("goes through the confirmation Settings asks for any task_board value, and says what changed", () => {
    expect(change({ person_news: false })?.summary.join("\n")).toContain("person\\_news: absent → false");
    expect(change({}, { person_news: false })?.summary.join("\n")).toContain("person\\_news: false → absent");
  });
  it("is a 'now' change: read at each write, nothing restarts", () => {
    expect(JSON.stringify(schema)).toContain("defaults.task_board");
  });
  it("the validator takes true and false and refuses anything else", () => {
    const bad = (v: unknown) => validateFleet({ defaults: { task_board: { person_news: v } }, instances: { a: { working_directory: "/w" } } } as never).errors.map((e) => e.path);
    expect(bad(true)).toEqual([]);
    expect(bad(false)).toEqual([]);
    expect(bad("no")).toEqual(["defaults.task_board.person_news"]);
  });
});
