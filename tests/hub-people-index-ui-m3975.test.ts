/**
 * M-3975: Administration → People search (hub-people-index.js): the switch, the status line (off, refreshing, ready,
 * failed with the list kept), Refresh now, and nothing drawn when the Hub can't say (en and zh-TW); and the pickers'
 * shared search rule (hub-people-query.js).
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let ui: any, words: any, query: any;
const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); ui = await import("/ui/js/hub-people-index.js"); query = await import("/ui/js/hub-people-query.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); });
const status = (over: any = {}) => ({ enabled: false, state: "off", count: 0, missingGroups: 0, cap: 20000, ...over });
async function mount(language = "en", client: any = {}) {
  const p = page({ url: "http://127.0.0.1/ui/hub/admin", storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  const c = { peopleIndex: vi.fn(async () => status()), savePeopleIndex: vi.fn(async (b: any) => status(b.enabled ? { enabled: true, state: "ready", count: 3, refreshedAt: Date.UTC(2026, 10, 30, 1) } : {})),
    refreshPeopleIndex: vi.fn(async () => status({ enabled: true, state: "ready", count: 4, refreshedAt: Date.UTC(2026, 10, 30, 2) })), ...client };
  await p.mount(h(ui.HubPeopleIndexCard, { client: c })); await settle(10);
  return { p, c };
}
const text = (p: AppPage) => p.root.querySelector(".hub-people-index")?.textContent ?? "";

it.each([["en", "People search", "Off: searches ask the directory directly"], ["zh-TW", "人員搜尋", "已關閉：搜尋會直接查詢目錄"]])(
  "%s: off by default, with what turning it on does; turning it on shows the count; no Refresh while off", async (language, title, off) => {
    const { p, c } = await mount(language);
    expect(p.root.querySelector("h3")?.textContent).toBe(title);
    expect(text(p)).toContain(off);
    expect(p.root.querySelector("button.hub-people-index-refresh")).toBeNull();
    const toggle = p.root.querySelector("input.hub-people-index-toggle") as any;
    toggle.checked = true; fire(toggle, "change"); await settle(10);
    expect(c.savePeopleIndex).toHaveBeenCalledWith({ enabled: true });
    expect(text(p)).toMatch(language === "en" ? /Last refreshed .* · 3 people/ : /上次更新：.* · 3 人/);
    expect(p.root.querySelector("button.hub-people-index-refresh")).not.toBeNull();
  });
it("Refresh now asks the Hub and shows the new count", async () => {
  const { p, c } = await mount("en", { peopleIndex: vi.fn(async () => status({ enabled: true, state: "ready", count: 2, refreshedAt: 1 })) });
  fire(p.root.querySelector("button.hub-people-index-refresh") as any, "click"); await settle(10);
  expect(c.refreshPeopleIndex).toHaveBeenCalledTimes(1); expect(text(p)).toContain("· 4 people");
});
it("a failed refresh keeps the old list and says why", async () => {
  const failed = await mount("en", { peopleIndex: vi.fn(async () => status({ enabled: true, state: "ready", count: 2, refreshedAt: 1, failure: "too-many", missingGroups: 1 })) });
  expect(text(failed.p)).toContain("The last refresh failed: more than 20,000 people can join. Allow smaller groups. Searches still use the list from");
  expect(text(failed.p)).toContain("1 of the allowed groups are no longer in the directory.");
});
it("draws nothing when the Hub can't say (an older Hub, or not an administrator)", async () => {
  const { p } = await mount("en", { peopleIndex: vi.fn(async () => ({ ok: false, status: 403 })) });
  expect(p.root.querySelector(".hub-people-index")).toBeNull();
});
it("the pickers' search rule: one Chinese character, or two letters", () => {
  expect(query.searchablePeopleQuery("王")).toBe(true); expect(query.searchablePeopleQuery(" 王 ")).toBe(true);
  expect(query.searchablePeopleQuery("w")).toBe(false); expect(query.searchablePeopleQuery("wa")).toBe(true);
  expect(query.searchablePeopleQuery("x".repeat(65))).toBe(false);
});
it.each(["en", "zh-TW"])("the shared people search sends a one-character Chinese surname, but not one Latin letter (%s)", async lang => {
  const p = page(); pages.push(p); words.setLang(lang, { store: false });
  const picker = await import("/ui/js/hub-subject-picker.js");
  const search = vi.fn(async () => ({ ok: true, people: [], truncated: false }));
  await p.mount(h(picker.PeopleSearch, { search, onPick: () => {}, id: "people" }));
  const input = p.root.querySelector("#people") as any;
  input.value = "w"; fire(input, "input"); await new Promise(r => setTimeout(r, 400)); await settle(10);
  expect(search).not.toHaveBeenCalled();
  expect(p.root.textContent).toContain(lang === "en" ? "2 letters or more, or 1 Chinese character" : "至少 2 個英文字母，或 1 個中文字");
  input.value = "王"; fire(input, "input"); await new Promise(r => setTimeout(r, 400)); await settle(10);
  expect(search).toHaveBeenCalledWith("person", "王");
});
