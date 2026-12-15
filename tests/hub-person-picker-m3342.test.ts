import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { RoomDirectoryCandidates, roomPersonLabels } from "../src/hub/rooms/directory.js";

const person = { realm: "sample", objectId: "11111111-2222-4333-8444-555555555555" };
const people = [
  { kind: "person", id: "first", name: "Alex Sample", detail: "alex.one · Project support" },
  { kind: "person", id: "second", name: "Alex Sample", detail: "alex.two · Project support" },
  { kind: "person", id: "account", name: "Casey Sample", detail: "casey.sample" },
  { kind: "person", id: "empty", name: "Morgan Sample" },
  { kind: "person", id: "long", name: "Taylor Sample", detail: "A very long synthetic department for project coordination across several regions" },
];
const pages: AppPage[] = [];
let picker: any, words: any;
beforeAll(async () => { const pg = page(); picker = await import("/ui/js/hub-room-new.js"); words = await import("/assets/app-i18n.js"); pg.restore(); });
afterEach(async () => { for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); } words.setLang("en", { store: false }); });

it.each(["en", "zh-TW"])("distinguishes people in result rows and keeps picked chips name-only (%s)", async lang => {
  const pg = page(); pages.push(pg); words.setLang(lang, { store: false });
  const change = vi.fn(), client = { roomCandidates: vi.fn(async (_q: string, kind: string) => ({ ok: true,
    candidates: [...people, { kind: "team", id: "team", name: "Sample team", people: 2 }].filter(row => row.kind === kind) })) };
  const props = { client, id: "people", kinds: ["person", "team"], picked: [], onChange: change, label: "People" };
  await pg.mount(h(picker.RoomPicker, props));
  const input = pg.root.querySelector("#people"); input.value = "Sa"; fire(input, "input");
  await new Promise(resolve => setTimeout(resolve, 250)); await settle(10);
  const rows = [...pg.root.querySelectorAll(".hub-room-result")];
  expect(rows.map((row: any) => row.querySelector(".hub-room-person-detail")?.textContent ?? "")).toEqual([
    "alex.one · Project support", "alex.two · Project support", "casey.sample", "", people[4]!.detail, "",
  ]);
  expect(rows[0].querySelector(".hub-room-person-name").getAttribute("title")).toBe("Alex Sample");
  expect(rows[4].querySelector(".hub-room-person-detail").getAttribute("title")).toBe(people[4]!.detail);
  expect(rows[0].getAttribute("aria-label")).toContain("alex.one");
  expect(rows[5].querySelector(".hub-room-person-label")).toBeNull();
  fire(rows[1], "click"); await settle(); expect(change).toHaveBeenCalledWith([people[1]]);
  await pg.mount(h(picker.RoomPicker, { ...props, picked: [people[1]] })); await settle();
  expect(pg.root.querySelector(".hub-room-tags").textContent).toBe("Alex Sample×");
  expect(client.roomCandidates).toHaveBeenCalledWith("Sa", "person");
});

it("sends accounts only when needed and omits an absent second line", () => {
  expect(roomPersonLabels([
    { id: "one", name: "Alex Sample", department: "Support", account: "alex.one" },
    { id: "two", name: "Alex Sample", department: "Support", account: "alex.two" },
    { id: "three", name: "Alex Sample", department: "Planning", account: "alex.three" },
    { id: "four", name: "Casey Sample", department: " ", account: "casey.sample" },
    { id: "five", name: "Morgan Sample" },
  ])).toEqual([
    { kind: "person", id: "one", name: "Alex Sample", detail: "alex.one · Support" },
    { kind: "person", id: "two", name: "Alex Sample", detail: "alex.two · Support" },
    { kind: "person", id: "three", name: "Alex Sample", detail: "Planning" },
    { kind: "person", id: "four", name: "Casey Sample", detail: "casey.sample" },
    { kind: "person", id: "five", name: "Morgan Sample" },
  ]);
});

it("requests bounded room-only presentation fields without weakening directory/session fences", async () => {
  const search = vi.fn(async () => ({ ok: true, truncated: false, people: [{ person, login: "alex.sample", displayName: "Alex Sample", department: "Project support" }] }));
  const directory = { realm: "sample", searchGrantPeople: search }, allowed = vi.fn();
  const core: any = { deps: { directory }, now: () => 1000, groupContext: () => ({}), readDirectory: async (_p: unknown, _c: unknown, read: () => unknown) => read() };
  const ctx: any = { current: async () => ({ kind: "directory", person, sessionId: "sample-session" }) };
  const candidates = new RoomDirectoryCandidates(core), me = `${person.realm}/${person.objectId}`;
  expect(await candidates.search(ctx, me, "Al", "person", allowed)).toEqual([{ kind: "person", id: me, name: "Alex Sample", detail: "Project support" }]);
  expect(search).toHaveBeenCalledWith("Al", { includeDepartment: true, exactAdmin: expect.any(Function) }); expect(allowed).toHaveBeenCalled();
  await expect(candidates.search(ctx, "sample/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "Al", "person", allowed)).rejects.toMatchObject({ code: "denied" });
  search.mockResolvedValueOnce({ ok: true, truncated: false, people: [{ person, login: "alex.sample", displayName: "Alex Sample", department: "x".repeat(257) }] });
  await expect(candidates.search(ctx, me, "Al", "person", allowed)).rejects.toBeDefined();
});

it("keeps duplicate accounts first when the shared department is long", () => {
  const department = "A long synthetic department ".repeat(6);
  const result = roomPersonLabels([
    { id: "one", name: "Taylor Sample", department, account: "sample-one" },
    { id: "two", name: "Taylor Sample", department, account: "sample-two" },
  ]);
  expect(result.map(row => row.detail)).toEqual([`sample-one · ${department.trim()}`, `sample-two · ${department.trim()}`]);
});

it("closes results after focus leaves the picker and fences a delayed search", async () => {
  const pg = page(); pages.push(pg);
  const change = vi.fn(), client = { roomCandidates: vi.fn(async () => ({ ok: true, candidates: [people[0]] })) };
  await pg.mount(h(picker.RoomPicker, { client, id: "people", kinds: ["person"], picked: [], onChange: change, label: "People" }));
  const input = pg.root.querySelector("#people"), field = pg.root.querySelector(".hub-room-picker");
  const search = async () => { input.value = "Sa"; fire(input, "input"); await new Promise(resolve => setTimeout(resolve, 250)); await settle(10); };
  await search(); const result = pg.root.querySelector(".hub-room-result");
  fire(field, "focusout", { relatedTarget: result }); await settle();
  expect(pg.root.querySelector(".hub-room-result")).not.toBeNull();
  fire(field, "focusout", { relatedTarget: null }); await settle();
  expect(pg.root.querySelector(".hub-room-result")).not.toBeNull();
  fire(result, "click"); await settle(); expect(change).toHaveBeenCalledWith([people[0]]);
  await search(); fire(field, "focusout", { relatedTarget: pg.document.body }); await settle();
  expect(pg.root.querySelector(".hub-room-results")).toBeNull();
  let deliver!: (value: any) => void;
  client.roomCandidates.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
  await search(); fire(field, "focusout", { relatedTarget: pg.document.body });
  deliver({ ok: true, candidates: [people[0]] }); await settle(10);
  expect(pg.root.querySelector(".hub-room-results")).toBeNull();
});
it("M-3975: a pasted list joins the room picker's tags like search picks; someone already picked is greyed with the place's word", async () => {
  const pg = page(); pages.push(pg); words.setLang("en", { store: false });
  const change = vi.fn(), client = { roomCandidates: vi.fn(async () => ({ ok: true, candidates: [] })), roomResolve: vi.fn(async (entries: string[]) => ({ resolved: [
    { entry: entries[0], match: "exact", candidates: [{ kind: "person", id: "first", name: "Alex Sample", detail: "alex.one" }] },
    { entry: entries[1], match: "exact", candidates: [{ kind: "person", id: "account", name: "Casey Sample", detail: "casey.sample" }] }] })) };
  await pg.mount(h(picker.RoomPicker, { client, id: "people", kinds: ["person", "team"], picked: [{ kind: "person", id: "account", name: "Casey Sample" }], onChange: change, label: "People", alreadyLabel: "Already in this room" }));
  (pg.root.querySelector(".hub-paste-open") as any).click(); await settle(5);
  const box = pg.root.querySelector("textarea.hub-paste-text") as any; box.value = "alex.one, casey.sample"; fire(box, "input"); await settle(5);
  (pg.root.querySelector(".hub-paste-find") as any).click(); await settle(10);
  expect(pg.root.querySelector(".hub-paste-already")?.textContent).toContain("Already in this room");
  (pg.root.querySelector(".hub-paste-add") as any).click(); await settle(10);
  expect(change).toHaveBeenCalledWith([{ kind: "person", id: "account", name: "Casey Sample" }, { kind: "person", id: "first", name: "Alex Sample", detail: "alex.one" }]);
});
it("M-3975: a single-person room picker (asking an owner) has no paste box", async () => {
  const pg = page(); pages.push(pg);
  await pg.mount(h(picker.RoomPicker, { client: { roomCandidates: vi.fn(), roomResolve: vi.fn() }, id: "owner", kinds: ["person"], picked: [], onChange: vi.fn(), label: "Owner", paste: false }));
  expect(pg.root.querySelector(".hub-paste-open")).toBeNull();
});
