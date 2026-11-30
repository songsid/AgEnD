/**
 * M-3975 PR 2: the shared "Paste a list" box (hub-people-paste.js) — parsing, the review list (exact ticked, a partial
 * unticked, several to pick from, not found, already there), the count line, the one Add button, what stays after, People
 * search off, and the 50-entry cap; en and zh-TW.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let ui: any, words: any;
const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); ui = await import("/ui/js/hub-people-paste.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); });
const person = (id: string, name: string, detail = "") => ({ id, name, detail });
const resolved = { resolved: [
  { entry: "xming", match: "exact", candidates: [person("p1", "UX7-王小明", "xming")] },
  { entry: "wang", match: "possible", candidates: [person("p2", "Alex Wang", "awang")] },
  { entry: "Lee", match: "choose", candidates: [person("p3", "Dana Lee", "Unit 7"), person("p4", "Dana Lee", "Sales")] },
  { entry: "nobody", match: "none", candidates: [] },
  { entry: "morgan", match: "exact", candidates: [person("p5", "Morgan Example", "morgan")] },
] };
async function mount(lang = "en", over: any = {}) {
  const p = page({ url: "http://127.0.0.1/ui/hub/teams", storage: { agend_lang: lang } }); pages.push(p); words.setLang(lang, { store: false });
  const props = { resolve: vi.fn(async () => resolved), view: (c: any) => c, already: (c: any) => c.id === "p5" ? "Already in this team" : null, onAdd: vi.fn(async () => ({})), ...over };
  await p.mount(h(ui.PeoplePaste, props)); await settle(5);
  return { p, props };
}
const click = async (p: AppPage, sel: string) => { fire(p.root.querySelector(sel) as any, "click"); await settle(10); };
const type = async (p: AppPage, text: string) => { const t = p.root.querySelector("textarea.hub-paste-text") as any; t.value = text; fire(t, "input"); await settle(5); };

it("parses commas, semicolons, 、, tabs and new lines (full-width too), takes a mail client's address, never splits on spaces, folds duplicates, and caps at 50", () => {
  expect(ui.parsePeopleList("Alex Wang, xming；王小明、 dlee\tmorgan\n\"Dana Lee\" <dana.lee@example.test>; ALEX WANG ,，")).toEqual({
    entries: ["Alex Wang", "xming", "王小明", "dlee", "morgan", "dana.lee@example.test"], rest: [] });
  const many = ui.parsePeopleList(Array.from({ length: 57 }, (_, n) => `user${n}`).join("\n"));
  expect([many.entries.length, many.rest.length, many.rest[0]]).toEqual([50, 7, "user50"]);
});

it.each([["en", "1 ready · 2 need a choice · 1 not found · 1 already added", "Add 1 person"], ["zh-TW", "1 位可新增 · 2 位需要選擇 · 1 筆找不到 · 1 位已加入", "新增 1 人"]])(
  "%s: the review list ticks only the exact match, and nothing is added before the one button", async (lang, count, add) => {
    const { p, props } = await mount(lang);
    await click(p, "button.hub-paste-open");
    await type(p, "xming, wang, Lee, nobody, morgan");
    await click(p, "button.hub-paste-find");
    expect(props.resolve).toHaveBeenCalledWith(["xming", "wang", "Lee", "nobody", "morgan"]);
    const boxes = [...p.root.querySelectorAll(".hub-paste-row input[type=checkbox]")] as any[];
    expect(boxes.map(b => b.checked)).toEqual([true, false]);                       // exact ticked; one partial not
    expect([...p.root.querySelectorAll(".hub-paste-choose input[type=radio]")].map((r: any) => r.checked)).toEqual([false, false]);
    expect(p.root.querySelector(".hub-paste-possible")?.textContent).toContain("wang → Alex Wang");
    expect(p.root.querySelector(".hub-paste-already")?.textContent).toContain("Already in this team");
    expect(p.root.querySelector(".hub-paste-count")?.textContent).toBe(count);
    expect(p.root.querySelector("button.hub-paste-add")?.textContent).toBe(add);
    expect(props.onAdd).not.toHaveBeenCalled();
  });

it("picking the partial and one of several counts them; Add sends only the picked people; what wasn't added stays, and not-found goes back in the box", async () => {
  const { p, props } = await mount("en", { onAdd: vi.fn(async () => ({ notAdded: [{ id: "p3", reason: "Up to 200 members" }] })) });
  await click(p, "button.hub-paste-open"); await type(p, "xming, wang, Lee, nobody, morgan"); await click(p, "button.hub-paste-find");
  const possible = p.root.querySelector(".hub-paste-possible input[type=checkbox]") as any; possible.checked = true; fire(possible, "change"); await settle(5);
  const radio = p.root.querySelector(".hub-paste-choose input[type=radio]") as any; radio.checked = true; fire(radio, "change"); await settle(5);
  expect(p.root.querySelector(".hub-paste-count")?.textContent).toBe("3 ready · 1 not found · 1 already added");
  expect(p.root.querySelector("button.hub-paste-add")?.textContent).toBe("Add 3 people");
  await click(p, "button.hub-paste-add");
  expect(props.onAdd).toHaveBeenCalledWith([person("p1", "UX7-王小明", "xming"), person("p2", "Alex Wang", "awang"), person("p3", "Dana Lee", "Unit 7")]);
  expect(p.root.textContent).toContain("Added 2. 2 not added:");
  expect(p.root.querySelector(".hub-paste-choose")?.textContent).toContain("Up to 200 members");   // the one refused stays, with why
});

it("says People search is off", async () => {
  const off = await mount("en", { resolve: vi.fn(async () => ({ resolved: null, reason: "people-search-off" })) });
  await click(off.p, "button.hub-paste-open"); await type(off.p, "xming"); await click(off.p, "button.hub-paste-find");
  expect(off.p.root.textContent).toContain("Pasting a list needs People search. An administrator can turn it on in Administration → People search.");
});
it("takes the first 50 and leaves the rest in the box", async () => {
  const many = await mount("en", { resolve: vi.fn(async (entries: string[]) => ({ resolved: entries.map(entry => ({ entry, match: "none", candidates: [] })) })) });
  await click(many.p, "button.hub-paste-open"); await type(many.p, Array.from({ length: 53 }, (_, n) => `user${n}`).join("\n")); await click(many.p, "button.hub-paste-find");
  expect(many.props.resolve.mock.calls[0][0]).toHaveLength(50);
  expect(many.p.root.textContent).toContain("Took the first 50. 3 more were left in the box.");
});
