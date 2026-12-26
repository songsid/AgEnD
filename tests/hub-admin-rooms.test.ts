/**
 * Hub rooms, Administration → Rooms (docs/design/hub-rooms-ux.md section 11) against the seam-1 fixture and its U2
 * block: who may start rooms (named tags; saved on change; empty = administrators only), every group room without its
 * content, and each row's menu (join as a room manager; archive after a confirmation).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

let clientModule: any, mod: any, i18n: any, confirm: any;
const mounted: AppPage[] = [];
const realEventSource = (globalThis as any).EventSource;
beforeAll(async () => {
  const pg = page();
  clientModule = await import("/ui/js/hub-client.js"); mod = await import("/ui/js/hub-admin-rooms.js"); i18n = await import("/assets/app-i18n.js"); confirm = await import("/assets/ui-confirm.js");
  pg.restore();
});
afterEach(async () => {
  for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); }
  (globalThis as any).EventSource = realEventSource; i18n.setLang("en", { store: false });
});
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
async function fixture(lang: "en" | "zh-TW" = "zh-TW", over: (path: string, init: any) => any = () => null) {
  const fx = createHubRoomsFixture(), calls: Array<{ path: string; method: string; body?: any }> = [];
  const fetchImpl = async (path: string, init: any = {}) => {
    calls.push({ path, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
    const forced = over(path, init);
    if (forced) return { ok: forced.status < 400, status: forced.status, headers: { get: () => null }, json: async () => forced.body ?? {} };
    return fx.fetch(path, init);
  };
  const pg = page({ url: "http://127.0.0.1:19443/ui/hub" }); mounted.push(pg);
  (globalThis as any).EventSource = fx.EventSource; i18n.setLang(lang, { store: false });
  const client = clientModule.createHubWebClient({ fetchImpl }); await client.session();
  await pg.mount(h("div", null, h(mod.AdminRooms, { client }), h(confirm.ConfirmHost, {}))); await settle(30);
  return { fx, client, calls, pg };
}
const writes = (calls: any[]) => calls.filter(c => c.method !== "GET").map(c => [c.method, c.path, c.body]);
const tags = (pg: AppPage) => [...pg.root.querySelectorAll("#hubRoomCreators")[0].parentElement.querySelectorAll(".hub-room-tags > li")].map((li: any) => li.textContent.replace("×", "").trim());
const rows = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-admin-rooms-table tbody tr")].map((tr: any) => [...tr.querySelectorAll("td")].slice(0, 6).map((td: any, i: number) => i === 4 ? (td.textContent ? "time" : "") : td.textContent));
async function menu(pg: AppPage, roomId: string, item: string) {
  fire(pg.root.querySelector(`[data-room="${roomId}"] button`), "click"); await settle(10);
  const it = [...(pg.document as any).querySelectorAll("[role=menuitem]")].find((x: any) => x.textContent.trim() === item);
  expect(it, item).toBeTruthy(); fire(it, "click"); await settle(30);
}

describe("Hub Administration → Rooms (section 11)", () => {
  it("who may start rooms: named tags, saved on change; empty lists no additional creators; roles remain independent; every room, no content", async () => {
    const { pg, calls } = await fixture();
    expect(tags(pg)).toEqual(["王經理"]);
    expect(pg.root.textContent).toContain("Hub 管理員與目前角色授予「開房間」權限的人，也可以開房間。");
    expect(pg.root.textContent).toContain("所有可以和 Agent 聊天的人，都能開始一對一聊天。");
    expect(pg.root.textContent).toContain("這裡看不到任何房間的內容。");
    expect(rows(pg)).toEqual([["每週主管會議", "3", "12", "王經理", "time", "使用中"], ["專案例會", "2", "4", "陳主任", "time", "使用中"], ["去年專案", "2", "1", "王經理", "time", "已封存"]]);
    const el = pg.root.querySelector("#hubRoomCreators"); el.value = "研發"; fire(el, "input"); await wait(260); await settle(10);
    fire([...pg.root.querySelectorAll(".hub-room-result")].find((b: any) => b.textContent.startsWith("研發")), "click"); await settle(30);
    expect(tags(pg)).toEqual(["王經理", "研發 · 2 人"]);
    fire(pg.root.querySelectorAll(".hub-room-tags button")[0], "click"); await settle(30);
    fire(pg.root.querySelectorAll(".hub-room-tags button")[0], "click"); await settle(30);
    expect(pg.root.textContent).toContain("名單上還沒有人。");
    expect(writes(calls)).toEqual([
      ["PUT", "/hub/v1/admin/rooms/creators", { people: ["person-wang"], teams: ["team-1"] }],
      ["PUT", "/hub/v1/admin/rooms/creators", { people: [], teams: ["team-1"] }],
      ["PUT", "/hub/v1/admin/rooms/creators", { people: [], teams: [] }],
    ]);
  });

  it("a row's menu: join as a room manager (it says what happens); archive asks first; an archived room offers no archive", async () => {
    const { pg, calls } = await fixture();
    const prior = (globalThis as any).confirm; (globalThis as any).confirm = undefined;
    try {
      await menu(pg, "room-rd", "加入自己成為房間管理員");
      expect(pg.root.querySelector("[role=status]").textContent).toBe("你現在是「專案例會」的房間管理員，房間裡會出現一則說明。");
      expect(rows(pg)[1][3]).toBe("王經理、陳主任");
      await menu(pg, "room-rd", "封存");
      expect((pg.document as any).body.textContent).toContain("要封存「專案例會」嗎？房間會變成唯讀，成員仍然看得到內容。");
      fire((pg.document as any).querySelector("[data-confirm=yes]"), "click"); await settle(40);
      expect(rows(pg)[1][5]).toBe("已封存");
      fire(pg.root.querySelector('[data-room="room-archived"] button'), "click"); await settle(10);
      expect([...(pg.document as any).querySelectorAll("[role=menuitem]")].map((x: any) => x.textContent.trim())).toEqual(["加入自己成為房間管理員"]);
      expect(writes(calls)).toEqual([["POST", "/hub/v1/admin/rooms/room-rd/join", {}], ["PATCH", "/hub/v1/admin/rooms/room-rd", { archived: true }]]);
    } finally { (globalThis as any).confirm = prior; }
  });

  it("M-3189: a row's ⋯ opens in the top layer (never inside the table's sideways scroll box), and its column stays in view", async () => {
    const { pg } = await fixture();
    const priorStyle = (globalThis as any).getComputedStyle;
    // The shared menu anchors itself in the top layer where app.css says it can (--agent-menu-version: 1).
    (globalThis as any).getComputedStyle = () => ({ getPropertyValue: (name: string) => (name === "--agent-menu-version" ? "1" : "") });
    try {
      const wrap = pg.root.querySelector('[data-room="room-rd"] .menu');
      expect(wrap.className).toContain("hub-admin-row-menu");
      fire(wrap.querySelector("button"), "click"); await settle(10);
      const list = wrap.querySelector(".menu-list");
      expect([list.className.includes("menu-anchored"), list.getAttribute("popover")]).toEqual([true, "manual"]);
    } finally { (globalThis as any).getComputedStyle = priorStyle; }
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-rooms-u2.css"), "utf8");
    expect(css).toMatch(/\.hub-admin-row-menu > \.menu-list\.menu-anchored \{ position: fixed; inset: auto;/);
    expect(css).toMatch(/\.hub-admin-rooms-table :is\(th, td\):last-child \{ position: sticky; right: 0; background: var\(--bg\); \}/);
  });
  it("a refused save puts the tags back and says so", async () => {
    let refuse = true;
    const { pg } = await fixture("en", (path, init) => refuse && path === "/hub/v1/admin/rooms/creators" && init.method === "PUT" ? { status: 500, body: {} } : null);
    fire(pg.root.querySelector(".hub-room-tags button"), "click"); await settle(30);
    expect(pg.root.querySelector("[role=alert]").textContent).toBe("That was not saved. Try again.");
    expect(tags(pg)).toEqual(["王經理"]);
    refuse = false;
  });

  it("a page that cannot be read offers a retry", async () => {
    let down = true;
    const second = await fixture("en", (path) => down && path === "/hub/v1/admin/rooms" ? { status: 500, body: {} } : null);
    expect(second.pg.root.querySelector("[role=alert]").textContent).toContain("Rooms could not be loaded.");
    down = false; fire([...second.pg.root.querySelectorAll("button")].find((b: any) => b.textContent === "Try again"), "click"); await settle(30);
    expect(rows(second.pg)).toHaveLength(3);
  });
});

it.each(["en", "zh-TW"] as const)("explains independent role/list grants with unambiguous %s wording", async lang => {
 const { pg } = await fixture(lang, path => path === "/hub/v1/admin/rooms/creators" ? { status: 200, body: { ok: true, people: [], teams: [] } } : null);
 const text = pg.root.querySelector(".hub-admin-creators")!.textContent;
 expect(text).toContain(lang === "en" ? "Who can create rooms" : "誰可以開房間");
 expect(text).toContain(lang === "en" ? "Hub administrators" : "Hub 管理員");
 expect(text).toContain(lang === "en" ? "Nobody is on this list yet." : "名單上還沒有人。");
 expect(text).toContain(lang === "en" ? "does not remove their role grant" : "不會移除他的角色授權");
 expect(text).toContain(lang === "en" ? "does not remove them from this list" : "不會將他從這份名單移除");
});

it.each(["en", "zh-TW"] as const)("edits the everyone switch independently of named creator grants (%s)", async lang => {
  let enabled = false;
  const { pg, calls } = await fixture(lang, (path, init) => {
    if (path !== "/hub/v1/admin/rooms/creators") return null;
    if (init.method === "PUT") enabled = JSON.parse(init.body).everyone;
    return { status: 200, body: { people: [], teams: [], everyone: enabled } };
  });
  const input = pg.root.querySelector(".hub-admin-creators input[type=checkbox]")!;
  expect(input.parentElement!.textContent).toContain(lang === "en" ? "Everyone who can chat with agents" : "所有可以和 Agent 聊天的人");
  // S-305 (Lumen, S-304 point 6): one line gives the chat rule its address.
  expect(pg.root.querySelector("[data-rooms-chat-note]")!.textContent).toBe(lang === "en" ? "Who can chat with agents is set under Permissions." : "誰可以和 Agent 聊天，在「權限」決定。");
  expect(input.checked).toBe(false);
  input.checked = true; fire(input, "change"); await settle(20);
  expect(writes(calls)).toEqual([["PUT", "/hub/v1/admin/rooms/creators", { everyone: true }]]);
  expect(input.checked).toBe(true);
});

// S-296 (S-292 #28): "No rooms yet." used to end there. It now says where a room is created and links to the chat page,
// whose sidebar has the New room button the line names.
it.each([["en", "No rooms yet. Create one from the chat page with “New room”"], ["zh-TW", "還沒有房間。到聊天頁按「新房間」開房間"]] as const)("S-296 (%s): no rooms yet points to the chat page's New room", async (lang, line) => {
  const { pg } = await fixture(lang, (path) => path === "/hub/v1/admin/rooms" ? { status: 200, body: { ok: true, rooms: [] } } : null);
  const none = pg.root.querySelector("[data-rooms-none]") as any;
  expect(none?.textContent.replace(/\s+/g, " ").trim()).toBe(line);
  const link = none.querySelector("a");
  expect(link.getAttribute("href")).toBe("/ui/hub");
  const nav = await import("/assets/app-nav.js"); nav.startRouter((globalThis as any).window ?? globalThis);
  fire(link, "click"); await settle(10);
  const w = (globalThis as any).window ?? globalThis;
  expect(w.location.pathname).toBe("/ui/hub");
});

it("refreshes the open access list after everyone is turned off, retaining direct grants only", async () => {
  let everyone = true;
  const { pg, calls } = await fixture("en", (path, init) => {
    if (path === "/hub/v1/admin/rooms/creators") {
      if (init.method === "PUT") everyone = JSON.parse(init.body).everyone;
      return { status: 200, body: { people: [], teams: [], everyone } };
    }
    if (path !== "/hub/v1/admin/people/permissions-page") return null;
    const people = ["Direct", "Chat", "Pending"].map((login, i) => ({ login, person: login,
      view: i === 2 ? null : { chat: { outcome: i ? "allow" : "deny" }, rooms: { everyone, sources: i ? [] : [{ kind: "person" }] } } }));
    return { status: 200, body: { ok: true, people, total: people.length, next: null } };
  });
  const details = pg.root.querySelector(".hub-access")!;
  expect(calls.some(c => c.path.endsWith("permissions-page"))).toBe(false);
  details.open = true; fire(details, "toggle"); await settle(30);
  const granted = () => pg.root.querySelector('[data-access="granted"]')!.textContent;
  expect(granted()).toContain("Chat");
  const input = pg.root.querySelector(".hub-admin-creators input[type=checkbox]")!;
  input.checked = false; fire(input, "change"); await settle(30);
  expect(granted()).toContain("Direct");
  expect(granted()).not.toContain("Chat");
  expect(granted()).not.toContain("Pending");
  expect(pg.root.querySelector('[data-access="unknown"]')!.textContent).toContain("Pending");
});

it("keeps room settings loadable with a cached permissions module without the access list", () => {
  const source = readFileSync(join(process.cwd(), "src/ui/hub-admin-rooms.js"), "utf8");
  expect(source).toContain('import * as hubPermissionsSummary from "./hub-permissions-summary.js"');
  expect(source).toContain('typeof hubPermissionsSummary.EffectiveAccess === "function"');
});
