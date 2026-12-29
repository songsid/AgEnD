/**
 * M-5803: the Hub's own page (hub-app.js, #5595) loads none of the Fleet's sidebar, so words only that registered were shown as their keys: 「view.favorites」,
 * 「view.favEdit」, 「agentRow.add」. Tests that load the Fleet's shell can't see it. These load, and count, only what the Hub loads.
 */
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { servedAssets } from "../src/auth-api.js";
import { HUB_OFFICE_MODULES, HUB_UI_MODULES } from "../src/hub/http/compose.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";
import { closure, readModule, usesOf, type WordModule } from "./helpers/ui-words.js";

const UI = join(process.cwd(), "src", "ui"), ENTRY = ["/assets/hub-app.js", "/ui/js/panel-hub.js"];
const files = new Map<string, string>([
  ...servedAssets().filter(([name]) => name.endsWith(".js") && !/\.module\.js$/.test(name)).map(([name, file]) => [`/assets/${name}`, join(UI, file)] as const),
  ...[...HUB_UI_MODULES, ...HUB_OFFICE_MODULES].map((f) => [`/ui/js/${f}`, join(UI, f)] as const),
]);
/** Every module the Hub can load, now or on a later click. */
function hubModules(): Map<string, WordModule> {
  const all = new Map<string, WordModule>(), queue = [...ENTRY];
  for (const url of queue) {
    const file = files.get(url); if (!file || all.has(url)) continue;
    const m = readModule(url, file); all.set(url, m); queue.push(...m.statics, ...m.lazy);
  }
  return all;
}
/** Words a shared module holds for something the Hub never draws, and what that is. */
const NOT_ON_THE_HUB = new Map([
  ["update.unchanged", "UpdateNeedsItem"], ["update.afterInstall", "UpdateNeedsItem"], ["update.dismiss", "UpdateNeedsItem"], ["update.failed_other", "UpdateNeedsItem"], ["update.failed_", "UpdateNeedsItem"],     // the Fleet's Needs you
]);
/** A room's settings load the office's skins alone (hub-room-settings.js), for the styles' ids and seats: the notice board's tag is drawn only by the office. */
const NOT_DRAWN_FROM = new Map([["/ui/js/fleet-office-skin.js", "orgo.cozyNotice"]]);
/** For each way a module gets here (with the page, or by a later import()): what comes with it, and the page's own, must have the words it asks for. */
function missingWords(all: Map<string, WordModule>): string[] {
  const entry = closure(all, ENTRY), out = new Set<string>(), uses = new Map([...all].map(([url, m]) => [url, usesOf(m, all)]));
  for (const root of [ENTRY[0]!, ...new Set([...all.values()].flatMap((m) => m.lazy))]) {
    const arrives = root === ENTRY[0] ? entry : closure(all, [root]), have = new Set<string>(), open = new Set<string>();
    for (const u of new Set([...entry, ...arrives])) { for (const k of all.get(u)!.registers) have.add(k); for (const ns of all.get(u)!.open) open.add(ns); }
    const fine = (k: string) => NOT_ON_THE_HUB.has(k) || NOT_DRAWN_FROM.get(root) === k || open.has(k.split(".")[0]!);
    for (const url of arrives) {
      for (const k of uses.get(url)!.keys) if (!have.has(k) && !fine(k)) out.add(`${k} in ${url}`);
      for (const q of uses.get(url)!.prefixes) if (!fine(q) && ![...have].some((k) => k.startsWith(q))) out.add(`${q}… in ${url}`);
    }
  }
  return [...out].sort();
}

describe("the Hub's words", () => {
  it("every word a Hub module asks for is there when the module is: from the Hub's entry, or from what is loaded with it", () => {
    const all = hubModules();
    expect(all.size).toBeGreaterThan(120); expect([...all.values()].reduce((n, m) => n + usesOf(m, all).keys.size, 0)).toBeGreaterThan(1_500);   // it did read them
    expect(missingWords(all)).toEqual([]);
  });
  it("finds a word whose module is not loaded any more", () => {
    const all = hubModules(), list = all.get("/ui/js/hub-room-list.js")!;
    for (const m of all.values()) m.statics = m.statics.filter((d) => d !== "/assets/list-row-strings.js");
    expect(missingWords(all)).toEqual(expect.arrayContaining(["agentRow.add in /ui/js/hub-room-list.js", "view.favEdit in /ui/js/hub-room-list.js"])); expect(list.registers.size).toBeGreaterThan(0);
  });
  it("what is left out as never drawn on the Hub is not imported there", () => {
    for (const m of hubModules().values()) if (m.url.startsWith("/ui/js/")) for (const i of m.imports.values()) expect([...NOT_ON_THE_HUB.values()], m.url).not.toContain(i.name);
  });
});

describe("the Hub's list, with only the Hub's modules loaded", () => {
  let p: AppPage | null = null;
  afterEach(async () => { await p?.unmount(); p?.restore(); p = null; });
  const rooms = ["a", "b", "c"].map((id) => ({ id, kind: "group", name: `Room ${id}`, people: 2, agents: 1, unread: 0, lastAt: 0, lastText: "", lastAuthor: "" }));
  it.each([
    ["en", ["Favorites", "Edit", "Done", "Add to favorites", "Remove from favorites", "Actions for Room a", "Move Room a up", "Move Room a down", "Clear the filter to reorder favorites"]],
    ["zh-TW", ["最愛", "編輯", "完成", "加入最愛", "移出最愛", "Room a 的操作", "把 Room a 上移", "把 Room a 下移", "清除篩選後才能調整最愛順序"]],
  ])("%s: the favourites header, its button and the row's menu say words, never keys", async (language, words) => {
    p = page({ url: "http://127.0.0.1:19280/ui/hub" });
    await import("/assets/hub-shell.js" as string); await import("/ui/js/panel-hub.js" as string);
    const { HubRoomRows } = await import("/ui/js/hub-room-list.js" as string), i18n = await import("/assets/app-i18n.js" as string); i18n.setLang(language, { store: false });
    const seen: string[] = [];
    const collect = () => { for (const el of [p!.root, ...p!.root.querySelectorAll("*")] as any[]) for (const v of [el.getAttribute?.("aria-label"), el.getAttribute?.("title"), el.children?.length && el.localName !== "button" ? null : el.textContent]) if (v) seen.push(String(v).trim()); };
    for (const [editing, q] of [[false, ""], [true, ""], [true, "Room"]] as const) {
      const star = { ids: ["a", "b"], editing, toggle() {}, move() {}, setEditing() {} };          // two: Edit is there to move them
      await p.mount(h(HubRoomRows, { rooms, q, href: (id: string) => `/ui/hub?room=${id}`, onGo() {}, onFold() {}, star }));
      collect();
      for (const b of [...p.root.querySelectorAll(".inst-row-menu > button")] as any[]) { b.click(); await new Promise((r) => setTimeout(r, 5)); collect(); }
      await p.unmount();
    }
    expect(seen.filter((s) => /\b(?:view|agentRow)\.\w+/.test(s))).toEqual([]);
    for (const w of words) expect(seen.some((s) => s.includes(w)), w).toBe(true);
    i18n.setLang("en", { store: false });
  });
});
