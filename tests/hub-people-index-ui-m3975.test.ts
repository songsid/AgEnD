/**
 * M-3975: Administration → People and Fleets → People search (hub-people-index.js): the switch, the status line (off, refreshing, ready,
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
  expect(text(failed.p)).toContain("The last refresh failed: the search list would hold more than 20,000 people. Allow smaller groups. Searches still use the list from");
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
  expect(p.root.textContent!.replace(/\u00a0/g, " ")).toContain(lang === "en" ? "2 letters or more, or 1 Chinese character" : "至少 2 個英文字母，或 1 個中文字");
  input.value = "王"; fire(input, "input"); await new Promise(r => setTimeout(r, 400)); await settle(10);
  expect(search).toHaveBeenCalledWith("person", "王");
});
it("a read held from before a change can't put the old state back (Prism, #4650: held GET, saved Off, released GET)", async () => {
  let release: (v: any) => void = () => {};
  const held = new Promise(r => { release = r; });
  // The first read says "refreshing", so the card polls; the poll's GET is held while the administrator turns it off.
  const peopleIndex = vi.fn().mockImplementationOnce(async () => status({ enabled: true, state: "refreshing", count: 2, refreshedAt: 1 })).mockImplementation(() => held);
  const { p, c } = await mount("en", { peopleIndex, savePeopleIndex: vi.fn(async () => status()) });
  await new Promise(r => setTimeout(r, 3200)); await settle(5);
  expect(peopleIndex).toHaveBeenCalledTimes(2);                                         // the poll's GET, still held
  const toggle = p.root.querySelector("input.hub-people-index-toggle") as any;
  toggle.checked = false; fire(toggle, "change"); await settle(10);
  expect(c.savePeopleIndex).toHaveBeenCalledWith({ enabled: false });
  release(status({ enabled: true, state: "ready", count: 2, refreshedAt: 1 })); await settle(10);
  expect((p.root.querySelector("input.hub-people-index-toggle") as any).checked).toBe(false);
  expect(text(p)).toContain("Off: searches ask the directory directly");
}, 10_000);
it("a held old GET can't cancel a newer operation's poll (Prism, #4650: held GET, Off, On, release)", async () => {
  let release: (v: any) => void = () => {};
  const held = new Promise(r => { release = r; });
  const peopleIndex = vi.fn().mockImplementationOnce(async () => status({ enabled: true, state: "refreshing", count: 0 }))
    .mockImplementationOnce(() => held)
    .mockImplementation(async () => status({ enabled: true, state: "ready", count: 6, refreshedAt: 1 }));
  const save = vi.fn().mockImplementationOnce(async () => status()).mockImplementationOnce(async () => status({ enabled: true, state: "refreshing", count: 0 }));
  const { p } = await mount("en", { peopleIndex, savePeopleIndex: save });
  await new Promise(r => setTimeout(r, 3200)); await settle(5);                         // the poll's GET is held
  const toggle = () => p.root.querySelector("input.hub-people-index-toggle") as any;
  toggle().checked = false; fire(toggle(), "change"); await settle(10);
  toggle().checked = true; fire(toggle(), "change"); await settle(10);                   // On answers "refreshing": a new poll
  release(status({ enabled: true, state: "refreshing", count: 0 })); await settle(10);    // the old GET answers late
  await new Promise(r => setTimeout(r, 3200)); await settle(10);
  expect(peopleIndex).toHaveBeenCalledTimes(3);                                          // the new poll still ran
  expect(text(p)).toContain("· 6 people");
}, 15_000);
it("a failed change reads the Hub again and resumes polling while it is still refreshing (Prism, #4650)", async () => {
  const peopleIndex = vi.fn().mockImplementationOnce(async () => status({ enabled: true, state: "refreshing", count: 0 }))
    .mockImplementationOnce(async () => status({ enabled: true, state: "refreshing", count: 0 }))
    .mockImplementation(async () => status({ enabled: true, state: "ready", count: 6, refreshedAt: 1 }));
  const { p } = await mount("en", { peopleIndex, savePeopleIndex: vi.fn(async () => ({ ok: false, status: 503 })) });
  const toggle = p.root.querySelector("input.hub-people-index-toggle") as any;
  toggle.checked = false; fire(toggle, "change"); await settle(10);
  expect(text(p)).toContain("Couldn't save. Try again.");
  expect(peopleIndex).toHaveBeenCalledTimes(2);                                          // read again at once
  expect(text(p)).toContain("Refreshing…");
  await new Promise(r => setTimeout(r, 3200)); await settle(10);
  expect(peopleIndex).toHaveBeenCalledTimes(3); expect(text(p)).toContain("· 6 people");  // polling resumed
}, 15_000);
it("a polling GET that fails keeps polling while refreshing, and the card recovers by itself (Prism, #4650)", async () => {
  const peopleIndex = vi.fn().mockImplementationOnce(async () => status({ enabled: true, state: "refreshing", count: 0 }))
    .mockImplementationOnce(async () => ({ ok: false, status: 503 }))
    .mockImplementation(async () => status({ enabled: true, state: "ready", count: 6, refreshedAt: 1 }));
  const { p } = await mount("en", { peopleIndex });
  await new Promise(r => setTimeout(r, 3200)); await settle(10);
  expect(peopleIndex).toHaveBeenCalledTimes(2); expect(text(p)).toContain("Refreshing…");   // the failed poll kept the state
  await new Promise(r => setTimeout(r, 3200)); await settle(10);
  expect(peopleIndex).toHaveBeenCalledTimes(3); expect(text(p)).toContain("· 6 people");     // and polled again
  expect((p.root.querySelector("button.hub-people-index-refresh") as any).disabled).toBe(false);
}, 15_000);
it("zh-TW uses the page's clock words, not the browser's locale", async () => {
  const seen: unknown[] = [], original = Date.prototype.toLocaleString;
  vi.spyOn(Date.prototype, "toLocaleString").mockImplementation(function (this: Date, locale?: any, opts?: any) { seen.push(locale); return original.call(this, locale ?? "de-DE", opts); });
  const { p } = await mount("zh-TW", { peopleIndex: vi.fn(async () => status({ enabled: true, state: "ready", count: 12000, refreshedAt: Date.UTC(2026, 10, 30, 14, 5) })) });
  expect(seen).toContain("zh-TW"); expect(seen).not.toContain(undefined);
  expect(text(p)).toContain("12,000 人");
});
it("the personal-agent people search finds with a one-character Chinese surname (Prism, #4650)", async () => {
  const p = page(); pages.push(p); words.setLang("zh-TW", { store: false });
  const personal = await import("/ui/js/hub-personal-agent.js");
  const client = { personalAgentSettings: async () => ({ ok: true, enabled: false, people: [], teams: [] }), teams: async () => ({ ok: true, teams: [] }),
    teamSuggestions: vi.fn(async () => ({ ok: true, candidates: [] })), savePersonalAgentSettings: vi.fn() };
  await p.mount(h(personal.HubPersonalAgentAdmin, { client, scope: "admin" })); await settle(20);
  const input = p.root.querySelector('input[type="search"]') as any; input.value = "王"; fire(input, "input"); await settle(10);
  const find = [...p.root.querySelectorAll("button")].find((b: any) => b.textContent === "搜尋") as any;
  expect(find?.disabled).toBe(false);
  fire(find, "click"); await settle(20);
  expect(client.teamSuggestions).toHaveBeenCalledWith("person", "王");
  input.value = "w"; fire(input, "input"); await settle(10);
  expect(([...p.root.querySelectorAll("button")].find((b: any) => b.textContent === "搜尋") as any)?.disabled).toBe(true);
});
