/**
 * M-5731 PR 2 (the user, 12-27): arrange the agent list by hand — an agent to any place in any group, by drag or Alt + ↑ ↓,
 * groups of one's own, Undo, and back to automatic. One group per agent; shared by all admins (nav.order, nav.groups).
 * Where things land is nav-arrange-m5731.test.ts; here: the list, what is saved, and what a screen reader hears.
 */
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const realFetch = globalThis.fetch;
let pg: AppPage | null = null, rev = 1;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
afterEach(async () => {
  const nav = await import("/assets/instance-nav.js");
  nav.setNavFilter({ q: "" }); nav.resetArrangement(); nav.navStore.set({ collapsed: new Set() });
  await wait(450); await settle(2);                            // the preferences outlive a test: let the last save go out
  (await import("/assets/app-i18n.js")).setLang("en", { store: false });
  await pg?.unmount(); pg?.restore(); pg = null; globalThis.fetch = realFetch;
});
const agent = (name: string, tag: string | null, o: Record<string, unknown> = {}) => ({ name, backend: "codex", status: "running", ...(tag ? { tags: [tag] } : {}), ...o });
const AGENTS = [agent("a", "ops"), agent("b", "ops"), agent("c", "ops"), agent("d", "web"), agent("e", "web")];

async function list(items: any[] = AGENTS, values: Record<string, unknown> = {}, lang = "en") {
  rev += 1000;
  const host: Record<string, any> = { ...values };
  pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  pg.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev, values: host }));
  (globalThis as any).confirm = undefined;                     // these tests answer the questions themselves (app-harness.ts)
  globalThis.fetch = (async (_url: string, init: any = {}) => {
    if (init.method === "POST") { for (const [k, v] of Object.entries(JSON.parse(init.body).set)) { if (v === null) delete host[k]; else host[k] = v; } rev++; }
    return { ok: true, status: 200, json: async () => ({ values: { ...host }, rev }) };
  }) as any;
  const prefs = await import("/assets/app-prefs.js"), nav = await import("/assets/instance-nav.js"), { Toasts } = await import("/assets/ui-toast.js"), confirm = await import("/assets/ui-confirm.js");
  await prefs.refresh(); nav.loadNavPrefs();
  (await import("/assets/app-i18n.js")).setLang(lang, { store: false });
  (await import("/assets/app-store.js")).applyStatus({ instances: items });
  const mount = async (rows: any[]) => { await pg!.mount(h("div", {}, h(nav.InstanceNav, { route: { panel: "chat", instance: "d" }, items: rows, loaded: true }), h(Toasts, {}))); await settle(4); };
  await mount(items);
  const root = pg.root as any;
  const groups = () => Object.fromEntries([...root.querySelectorAll("#instanceList .v-group")].map((g: any) => [g.querySelector(".v-group-head .grow")?.textContent, [...g.querySelectorAll("[data-agent-row]")].map((r: any) => r.getAttribute("data-agent-row"))]));
  const row = (n: string) => root.querySelector(`[data-agent-row="${n}"] a.inst`);
  const head = (label: string) => [...root.querySelectorAll(".v-group-head")].find((x: any) => x.querySelector(".grow").textContent === label) as any;
  const drag = (el: any, type: string, o = {}) => fire(el, el._listeners.has(type) ? type : type === "drop" ? "Drop" : `Drag${type.slice(4, 5).toUpperCase()}${type.slice(5)}`, { dataTransfer: { effectAllowed: "", setData() {} }, ...o });
  /** Drop `what` on the upper (before) or lower half of `on`. */
  const move = async (what: any, on: any, before = false) => { drag(what, "dragstart"); drag(on, "dragover", { clientY: before ? -1 : 1 }); drag(on, "drop"); drag(what, "dragend"); await settle(3); };
  // A message stays for seconds, so for longer than its test: only those that came since this one began.
  const older = new Set<any>(root.querySelectorAll(".toast")), since = () => ([...root.querySelectorAll(".toast")] as any[]).filter((x) => !older.has(x));
  const toasts = () => since().map((x) => x.textContent);
  const undo = async () => { fire(since().at(-1).querySelector("button"), "click"); await settle(3); };
  const button = (text: string) => [...root.querySelectorAll("button, [role=menuitem]")].find((x: any) => x.textContent.trim() === text) as any;
  const saved = async () => { await wait(450); await settle(2); return host; };
  return { nav, prefs, confirm, host, root, mount, groups, row, head, drag, move, toasts, undo, button, saved };
}

describe("dragging", () => {
  it("an agent to any place in another group; only that agent is recorded as placed; Undo leaves the list automatic again", async () => {
    const p = await list();
    expect(p.groups()).toEqual({ ops: ["a", "b", "c"], web: ["d", "e"] });
    await p.move(p.row("b"), p.row("e"), true);
    expect(p.groups()).toEqual({ ops: ["a", "c"], web: ["d", "b", "e"] });
    expect((await p.saved())["nav.groups"]).toEqual({ own: [], placed: [{ name: "b", group: "web" }] });
    expect(p.host["nav.order"].filter((r: any) => r.group_name === "web").map((r: any) => r.item_name)).toEqual(["d", "b", "e"]);
    expect(p.toasts().at(-1)).toContain("b moved to web");
    await p.undo();
    expect(p.groups()).toEqual({ ops: ["a", "b", "c"], web: ["d", "e"] });
    const after = await p.saved();
    expect([after["nav.order"], after["nav.groups"]]).toEqual([undefined, undefined]);
  });
  it("on a heading: the start of an open group, the end of a folded one; dropped where it stands, nothing", async () => {
    const p = await list();
    await p.move(p.row("c"), p.head("web")); expect(p.groups().web).toEqual(["c", "d", "e"]);
    fire(p.head("web"), "click"); await settle(3);
    await p.move(p.row("a"), p.head("web")); fire(p.head("web"), "click"); await settle(3);
    expect(p.groups()).toEqual({ ops: ["b"], web: ["c", "d", "e", "a"] });
    const n = p.toasts().length; await p.move(p.row("c"), p.row("d"), true); expect(p.toasts().length).toBe(n);
  });
  it("a folded group opens after a short hover", async () => {
    const p = await list();
    fire(p.head("web"), "click"); await settle(3); expect(p.groups().web).toEqual([]);
    p.drag(p.row("a"), "dragstart"); p.drag(p.head("web"), "dragover", { clientY: 1 });
    await wait(300); await settle(2); expect(p.groups().web, "not at once").toEqual([]);
    await wait(400); await settle(3); expect(p.groups().web).toEqual(["d", "e"]);
    p.drag(p.row("a"), "dragend");
  });
  it("groups among the groups, with Undo", async () => {
    const p = await list();
    await p.move(p.head("web"), p.head("ops"), true);
    expect(Object.keys(p.groups())).toEqual(["web", "ops"]);
    await p.undo(); expect(Object.keys(p.groups())).toEqual(["ops", "web"]);
  });
  it("a place chosen by hand wins over the reporting line; the first move starts from what is seen", async () => {
    const team = [agent("dev", "ops", { reports_to: "lead" }), agent("lead", "ops"), agent("qa", "ops", { reports_to: "lead" }), agent("x", "ops")];
    const p = await list(team), depth = (n: string) => p.row(n).parentNode.getAttribute("data-reporting-depth");
    expect(p.groups()).toEqual({ ops: ["lead", "dev", "qa", "x"] });
    await p.move(p.row("qa"), p.row("x"));
    expect([p.groups(), depth("dev"), depth("qa")]).toEqual([{ ops: ["lead", "dev", "x", "qa"] }, "1", null]);
    await p.move(p.row("lead"), p.row("qa"));
    expect([p.groups(), depth("dev")], "a manager moves alone").toEqual([{ ops: ["dev", "x", "qa", "lead"] }, null]);
  });
  it("an agent not placed by hand goes on following its tag; a new one is there at the end of its group", async () => {
    const p = await list();
    await p.move(p.row("b"), p.row("a"), true);
    await p.mount([agent("a", "ops"), agent("b", "web"), agent("c", "ops"), agent("d", "web"), agent("e", "web"), agent("new", "ops")]);
    expect(p.groups()).toEqual({ ops: ["a", "c", "new"], web: ["b", "d", "e"] });
  });
});

describe("with the keyboard", () => {
  it("Alt + ↑ ↓: step by step into the next group, said aloud, the focus kept; one Undo for the run", async () => {
    const p = await list(), key = async (k: string, o = {}) => { fire(p.row("b"), "keydown", { key: k, altKey: true, ...o }); await settle(3); };
    await key("ArrowDown"); expect(p.groups().ops).toEqual(["a", "c", "b"]);
    await key("ArrowDown"); expect(p.groups()).toEqual({ ops: ["a", "c"], web: ["b", "d", "e"] });
    expect(p.root.querySelector("#instanceList > [aria-live]").textContent).toBe("b: web, 1 of 3");
    expect(pg!.document.activeElement).toBe(p.row("b"));
    expect(p.toasts().filter((t: string) => t.includes("moved"))).toEqual([]);
    await wait(1300); await settle(3);
    expect(p.toasts().filter((t: string) => t.includes("b moved to web")).length).toBe(1);
    await p.undo(); expect(p.groups()).toEqual({ ops: ["a", "b", "c"], web: ["d", "e"] });
  });
  it("Shift: straight to the next group; into a folded one, which opens; plain arrows do nothing", async () => {
    const p = await list();
    fire(p.head("web"), "click"); await settle(3);
    expect(fire(p.row("a"), "keydown", { key: "ArrowDown" }).defaultPrevented).toBe(false);
    fire(p.row("a"), "keydown", { key: "ArrowDown", altKey: true, shiftKey: true }); await settle(3);
    expect(p.groups()).toEqual({ ops: ["b", "c"], web: ["a", "d", "e"] });
    await wait(1300);
  });
  // Prism on #6055: a group whose agents are all in Favorites isn't drawn, but it is in the saved order.
  it("a step goes past a group that isn't drawn: rows and headings always move where it can be seen", async () => {
    const p = await list([agent("a", "ops"), agent("a2", "ops"), agent("s", "pad"), agent("d", "web")], { "nav.favorites": ["s"] });
    expect(p.groups()).toEqual({ Favorites: ["s"], ops: ["a", "a2"], web: ["d"] });
    fire(p.row("a2"), "keydown", { key: "ArrowDown", altKey: true }); await settle(3);
    expect(p.groups()).toEqual({ Favorites: ["s"], ops: ["a"], web: ["a2", "d"] });
    fire(p.head("ops"), "keydown", { key: "ArrowDown", altKey: true }); await settle(3);
    expect(Object.keys(p.groups())).toEqual(["Favorites", "web", "ops"]);
    await wait(1300);
  });
  it("the first move starts from the rows seen, also when a manager is in Favorites; Undo brings them back", async () => {
    const p = await list([agent("a", "ops"), agent("b", "ops"), agent("c", "ops", { reports_to: "a" })], { "nav.favorites": ["a"] });
    expect(p.groups()).toEqual({ Favorites: ["a"], ops: ["b", "c"] });
    fire(p.row("b"), "keydown", { key: "ArrowDown", altKey: true }); await settle(3);
    expect(p.groups()).toEqual({ Favorites: ["a"], ops: ["c", "b"] });
    await wait(1300); await settle(3); await p.undo();
    expect(p.groups()).toEqual({ Favorites: ["a"], ops: ["b", "c"] });
    const after = await p.saved(); expect([after["nav.order"], after["nav.groups"]]).toEqual([undefined, undefined]);
  });
  it("while a filter is on, or sorted by reply: says why, and moves nothing", async () => {
    const p = await list();
    p.nav.setNavFilter({ q: "a" }); await settle(3);
    fire(p.row("a"), "keydown", { key: "ArrowDown", altKey: true }); await settle(2);
    expect(p.toasts().at(-1)).toContain("Clear the filter to move agents");
    p.nav.setNavFilter({ q: "" }); p.nav.setNavSort({ mode: "recent" }); await settle(3);
    fire(p.row("a"), "keydown", { key: "ArrowDown", altKey: true }); await settle(2);
    expect(p.toasts().at(-1)).toContain("To move agents, choose Custom in the View menu");
    p.nav.setNavSort({ mode: "custom" });
    expect((await p.saved())["nav.groups"]).toBeUndefined();
  });
});

describe("groups of one's own", () => {
  const edit = async (p: any) => { fire(p.root.querySelector(".fav-edit"), "click"); await settle(3); };
  const type = async (p: any, text: string) => { const f = p.root.querySelector(".v-group-name input"); f.value = text; fire(f, "input"); await settle(2); fire(f, "keydown", { key: "Enter" }); await settle(3); };
  it("added in Edit, filled by a drag, renamed, and deleted after a question: its agents go back", async () => {
    const p = await list();
    expect(p.button("New group")).toBeUndefined();
    await edit(p); fire(p.button("New group"), "click"); await settle(3);
    await type(p, "WEB"); expect(p.root.querySelector(".v-group-name [role=alert]").textContent).toBe("There is already a group with this name");
    await type(p, "Night shift");
    expect([p.groups()["Night shift"], p.root.querySelector(".v-group-empty").textContent]).toEqual([[], "Drag an agent here"]);
    await p.move(p.row("b"), p.root.querySelector(".v-group-empty")); await p.move(p.row("e"), p.row("b"));
    expect(p.groups()).toEqual({ ops: ["a", "c"], web: ["d"], "Night shift": ["b", "e"] });
    const { own, placed } = (await p.saved())["nav.groups"];
    expect([own.map((o: any) => o.name), placed.map((x: any) => [x.name, x.group === `\u0001own:${own[0].id}`])]).toEqual([["Night shift"], [["b", true], ["e", true]]]);
    const menu = async (item: string) => { fire(p.root.querySelector(".v-group-menu > button"), "click"); await settle(3); fire(p.button(item), "click"); await settle(3); };
    await menu("Rename"); await type(p, "Nights"); expect(p.groups().Nights).toEqual(["b", "e"]);
    await menu("Delete group");
    const ask = p.confirm.confirmStore.get().queue.at(-1);
    expect(ask.message).toBe("Delete Nights? Its 2 agents go back to the groups they came from.");
    p.confirm.answerConfirm(ask.id, false); await settle(3); expect(p.groups().Nights).toEqual(["b", "e"]);
    await menu("Delete group"); p.confirm.answerConfirm(p.confirm.confirmStore.get().queue.at(-1).id, true); await settle(4);
    expect(p.groups()).toEqual({ ops: ["a", "c", "b"], web: ["d", "e"] });
    expect((await p.saved())["nav.groups"]).toEqual({ own: [], placed: [] });
  });
  it("in Edit an automatic group emptied by hand is there to put an agent back; one that only holds the General is not", async () => {
    const p = await list([agent("boss", null, { general: true }), agent("a", "ops"), agent("d", "web"), agent("e", "web")]);
    await edit(p); expect([Object.keys(p.groups()), p.root.querySelectorAll(".v-group-empty").length]).toEqual([["General", "ops", "web"], 0]);
    await p.move(p.row("a"), p.row("d")); expect(p.groups()).toEqual({ General: ["boss"], ops: [], web: ["d", "a", "e"] });
    await edit(p); expect(Object.keys(p.groups()), "outside Edit it is hidden").toEqual(["General", "web"]);
    await edit(p); await p.move(p.row("a"), p.root.querySelector(".v-group-empty")); expect(p.groups()).toEqual({ General: ["boss"], ops: ["a"], web: ["d", "e"] });
  });
  it("a phone, where nothing can be dragged, doesn't show an empty group (app.css, in the phone's own query)", async () => {
    const css = (await import("node:fs")).readFileSync("src/ui/shared/app.css", "utf8"), at = css.indexOf(".sidebar.fleet-side .v-group:has(> .v-group-empty) { display: none; }");
    expect(at).toBeGreaterThan(0);
    expect(css.slice(css.lastIndexOf("\n@media ", at)).split("\n")[1]).toBe("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px) {");
  });
  it("Escape leaves the name as it was", async () => {
    const p = await list(); await edit(p); fire(p.button("New group"), "click"); await settle(3);
    const f = p.root.querySelector(".v-group-name input"); f.value = "Nope"; fire(f, "input"); fire(f, "keydown", { key: "Escape" }); await settle(3);
    expect([p.root.querySelector(".v-group-name"), Object.keys(p.groups())]).toEqual([null, ["ops", "web"]]);
  });
  it("another admin's arrangement is followed; an agent placed in a group that is gone is back in its own", async () => {
    const own = [{ id: "k3", name: "Mine" }];
    const p = await list(AGENTS, { "nav.groups": { own, placed: [{ name: "a", group: "\u0001own:k3" }] } });
    expect(p.groups()).toEqual({ ops: ["b", "c"], web: ["d", "e"], Mine: ["a"] });
    p.host["nav.groups"] = { own: [], placed: [{ name: "a", group: "\u0001own:k3" }] }; rev++; await p.prefs.refresh(); await settle(3);
    expect(p.groups()).toEqual({ ops: ["a", "b", "c"], web: ["d", "e"] });
  });
});

describe("back to automatic", () => {
  it("asks first, says it is for everyone, keeps the favorites; offered only when something is arranged", async () => {
    const p = await list(AGENTS, { "nav.favorites": ["e"] });
    const open = async () => { fire(p.root.querySelector("#instanceList .nav-sort-btn"), "click"); await settle(3); };
    await open(); expect(p.button("Reset to automatic…")).toBeUndefined(); await open();
    await p.move(p.row("a"), p.row("d"));
    await open(); fire(p.button("Reset to automatic…"), "click"); await settle(3);
    const ask = p.confirm.confirmStore.get().queue.at(-1);
    expect([ask.message, ask.confirmLabel]).toEqual(["Reset the list for everyone? The custom order and custom groups are removed. Favorites stay.", "Reset"]);
    p.confirm.answerConfirm(ask.id, true); await settle(4);
    expect(p.groups()).toEqual({ Favorites: ["e"], ops: ["a", "b", "c"], web: ["d"] });
    const after = await p.saved();
    expect([after["nav.order"], after["nav.groups"], after["nav.favorites"]]).toEqual([undefined, undefined, ["e"]]);
  });
  it("zh-TW", async () => {
    const p = await list(AGENTS, {}, "zh-TW");
    await p.move(p.row("b"), p.row("d")); expect(p.toasts().at(-1)).toContain("已將 b 移到「web」");
    fire(p.root.querySelector("#instanceList .nav-sort-btn"), "click"); await settle(3);
    fire(p.button("恢復自動排列…"), "click"); await settle(3);
    const ask = p.confirm.confirmStore.get().queue.at(-1);
    expect(ask.message).toBe("要為所有人恢復自動排列嗎？自訂的順序和群組會移除，最愛會保留。"); p.confirm.answerConfirm(ask.id, false);
  });
});
