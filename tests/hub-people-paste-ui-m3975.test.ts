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

it.each([["en", "1 ready · 2 to choose · 1 not found · Already in this team: 1", "Add 1 person"], ["zh-TW", "可新增 1 人 · 待選擇 2 筆 · 找不到 1 筆 · Already in this team：1 人", "新增 1 人"]])(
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
  expect(p.root.querySelector(".hub-paste-count")?.textContent).toBe("3 ready · 1 not found · Already in this team: 1");
  expect(p.root.querySelector("button.hub-paste-add")?.textContent).toBe("Add 3 people");
  await click(p, "button.hub-paste-add");
  expect(props.onAdd).toHaveBeenCalledWith([person("p1", "UX7-王小明", "xming"), person("p2", "Alex Wang", "awang"), person("p3", "Dana Lee", "Unit 7")]);
  // One line says what happened; everything not added is back in the box (Lumen, #4652).
  expect(p.root.querySelector(".hub-paste-done")?.textContent).toBe("Not added: Lee, nobody (back in the box). Up to 200 members Added 2.");
  expect((p.root.querySelector("textarea.hub-paste-text") as any).value).toBe("Lee\nnobody");
});

it("says People search is off", async () => {
  const off = await mount("en", { resolve: vi.fn(async () => ({ resolved: null, reason: "people-search-off" })) });
  await click(off.p, "button.hub-paste-open"); await type(off.p, "xming"); await click(off.p, "button.hub-paste-find");
  expect(off.p.root.querySelector(".hub-paste-off")?.textContent).toBe("Pasting a list needs People search. An administrator can turn it on in Administration → People and Fleets → People search.");
  expect(off.p.root.querySelector("textarea.hub-paste-text")).toBeNull();                       // no dead-end box
  expect((off.p.root.querySelector("button.hub-paste-open") as any).disabled).toBe(true);
});
it("takes the first 50 and leaves the rest in the box", async () => {
  const many = await mount("en", { resolve: vi.fn(async (entries: string[]) => ({ resolved: entries.map(entry => ({ entry, match: "none", candidates: [] })) })) });
  await click(many.p, "button.hub-paste-open"); await type(many.p, Array.from({ length: 53 }, (_, n) => `user${n}`).join("\n")); await click(many.p, "button.hub-paste-find");
  expect(many.props.resolve.mock.calls[0][0]).toHaveLength(50);
  expect(many.p.root.textContent).toContain("Took the first 50. 3 more were left in the box.");
});

it("a person already ticked in another row isn't offered again in a pick-one group (Lumen, #4652)", async () => {
  const { p } = await mount("en", { resolve: vi.fn(async () => ({ resolved: [
    { entry: "dlee2@example.test", match: "exact", candidates: [person("p4", "Dana Lee", "Sales")] },
    { entry: "Dana Lee", match: "choose", candidates: [person("p3", "Dana Lee", "Unit 7"), person("p4", "Dana Lee", "Sales")] }] })) });
  await click(p, "button.hub-paste-open"); await type(p, "dlee2@example.test, Dana Lee"); await click(p, "button.hub-paste-find");
  const radios = [...p.root.querySelectorAll(".hub-paste-pick input[type=radio]")] as any[];
  expect(radios.map(r => r.disabled)).toEqual([false, true]);
  expect(p.root.querySelector(".hub-paste-pick")?.textContent).toContain("Already in this list");
  expect(p.root.querySelector(".hub-paste-count")?.textContent).toBe("1 ready · 1 to choose");   // still a choice, not an auto-tick
});
it("in a team the button reads 加入 N 人, the box has no second Cancel, and the done line says to save (zh-TW)", async () => {
  const { p } = await mount("zh-TW", { addWord: "join", closable: false, afterAdd: "按「儲存」後才會生效。", already: () => null });
  await click(p, "button.hub-paste-open");
  expect([...p.root.querySelectorAll(".hub-paste-actions button")].map((b: any) => b.textContent)).toEqual(["查詢這些人"]);
  await type(p, "xming"); await click(p, "button.hub-paste-find");
  expect(p.root.querySelector("button.hub-paste-add")?.textContent).toBe("加入 2 人");
  await click(p, "button.hub-paste-add");
  expect(p.root.querySelector(".hub-paste-done")?.textContent).toBe("沒有加入：wang、Lee、nobody（已放回輸入框）。已加入 2 人。按「儲存」後才會生效。");
});

// Prism's #4652 controls.
it("a mail client's quoted display name with a comma stays one entry, its address", () => {
  expect(ui.parsePeopleList('"Lee, Dana" <dana@example.test>, Alex Wang; 「王, 小明」 <xm@example.test>\n"Chen, Alex"')).toEqual({
    entries: ["dana@example.test", "Alex Wang", "xm@example.test", "Chen Alex"], rest: [] });
});
it("after a partial Add the box holds the not-added and the overflow, editable, never the people already added", async () => {
  const resolve = vi.fn(async (entries: string[]) => ({ resolved: entries.map((entry, n) => n === 0 ? { entry, match: "exact", candidates: [person("p1", "UX7-王小明", "xming")] }
    : { entry, match: "none", candidates: [] }) }));
  const { p, props } = await mount("en", { resolve });
  await click(p, "button.hub-paste-open"); await type(p, ["xming", "nobody", ...Array.from({ length: 50 }, (_, n) => `extra${n}`)].join("\n"));
  await click(p, "button.hub-paste-find");
  expect(resolve.mock.calls[0][0]).toHaveLength(50);
  await click(p, "button.hub-paste-add");
  expect(props.onAdd).toHaveBeenCalledWith([person("p1", "UX7-王小明", "xming")]);
  const box = p.root.querySelector("textarea.hub-paste-text") as any;
  expect(box).not.toBeNull();                                                     // the box, not an empty review
  expect(box.value.split("\n")).not.toContain("xming");
  expect(box.value.split("\n").slice(0, 2)).toEqual(["nobody", "extra0"]);
  expect(box.value.split("\n")).toContain("extra49");                             // the overflow is still there
  expect(p.root.querySelector(".hub-paste-done")?.textContent).toContain("Added 1.");
});
it("room settings: a pasted list waits for each write, keeps the refused and the untried with a reason", async () => {
  const p = page({ url: "http://127.0.0.1/ui/hub/rooms", storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en", { store: false });
  const settings = await import("/ui/js/hub-room-settings.js");
  let releaseFirst: (v: any) => void = () => {};
  const addRoomMember = vi.fn().mockImplementationOnce(() => new Promise(r => { releaseFirst = r; }))
    .mockImplementationOnce(async () => ({ ok: false, status: 403, code: "denied" }));
  const client = { addRoomMember, roomCandidates: vi.fn(async () => ({ ok: true, candidates: [] })), roomList: vi.fn(async () => ({ ok: true, me: {} })), updateRoom: vi.fn(),
    roomResolve: vi.fn(async (entries: string[]) => ({ resolved: entries.map((entry, n) => ({ entry, match: "exact", candidates: [{ kind: "person", id: `p${n}`, name: `Person ${n}`, detail: entry }] })) })) };
  await p.mount(h(settings.RoomSettings, { client, roomId: "room", detail: { room: { name: "Room" }, settings: {}, me: { id: "me", role: "manager" }, members: [] }, assistant: false })); await settle(10);
  const picker = p.root.querySelector("#hubRoomAddPeople")!.closest(".hub-room-picker") as any;
  fire(picker.querySelector(".hub-paste-open"), "click"); await settle(5);
  const box = picker.querySelector("textarea.hub-paste-text"); box.value = "a\nb\nc"; fire(box, "input"); await settle(5);
  fire(picker.querySelector(".hub-paste-find"), "click"); await settle(10);
  fire(picker.querySelector(".hub-paste-add"), "click"); await settle(10);
  expect(addRoomMember).toHaveBeenCalledTimes(1);
  expect(picker.querySelector(".hub-paste-done")).toBeNull();                       // nothing reported while the first write is held
  releaseFirst({ ok: true }); await settle(20);
  expect(addRoomMember).toHaveBeenCalledTimes(2);                                   // b refused; c never tried
  expect(picker.querySelector(".hub-paste-done")?.textContent).toBe("Not added: b, c (back in the box). Couldn't be added. Added 1.");
  expect(picker.querySelector("textarea.hub-paste-text").value).toBe("b\nc");
});
it("roles: a pasted batch takes only the room left in the 50-person selection (49 + 2 adds 1; the other comes back)", async () => {
  const p = page({ url: "http://127.0.0.1/ui/hub/admin?view=roles", storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en", { store: false });
  const roles = await import("/ui/js/hub-role-forms.js");
  const k = (n: number) => ({ realm: "corp", objectId: `00000000-0000-4000-8000-00000000000${n}` });
  const client = { roleSearch: vi.fn(async () => ({ ok: true, candidates: [] })), roleResolve: vi.fn(async (entries: string[]) => ({ resolved: entries.map((entry, n) => ({ entry, match: "exact", candidates: [{ kind: "person", key: k(n), name: `Person ${n}`, login: entry }] })) })) };
  const onPick = vi.fn();
  await p.mount(h(roles.RoleSearch, { client, kind: "person", onPick, id: "roleSubject", multiple: true, room: 1 })); await settle(5);
  fire(p.root.querySelector(".hub-paste-open") as any, "click"); await settle(5);
  const box = p.root.querySelector("textarea.hub-paste-text") as any; box.value = "a\nb"; fire(box, "input"); await settle(5);
  fire(p.root.querySelector(".hub-paste-find") as any, "click"); await settle(10);
  fire(p.root.querySelector(".hub-paste-add") as any, "click"); await settle(10);
  expect(onPick).toHaveBeenCalledTimes(1);
  expect(p.root.querySelector(".hub-paste-done")?.textContent).toBe("Not added: b (back in the box). Over the limit of 50. Added 1.");
});

it.each([["en", "From the organization directory", "Account unavailable"], ["zh-TW", "來自組織目錄", "帳號無法使用"]])(
  "#5359 %s marks a directory result and offers no choice for a disabled account", async (lang, source, unavailable) => {
    const { p } = await mount(lang, { resolve: async () => ({ resolved: [
      { entry: "outside", match: "exact", candidates: [{ ...person("p1", "Outside"), fromDirectory: true }] },
      { entry: "disabled", match: "none", candidates: [], accountUnavailable: true },
    ] }) });
    await click(p, "button.hub-paste-open"); await type(p, "outside, disabled"); await click(p, "button.hub-paste-find");
    expect(p.root.textContent).toContain(source);
    expect(p.root.textContent).toContain(unavailable);
    expect(p.root.querySelectorAll(".hub-paste-row input")).toHaveLength(1);
  });
