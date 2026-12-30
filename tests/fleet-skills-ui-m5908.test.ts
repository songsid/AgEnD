/** M-5908: Fleet → Skills in the app — for administrators, read-only, each skill's text asked for once its row is open, all of it drawn as plain text. */
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { shellRoute } from "../src/web-shell-routes.js";
import { isServedAsset } from "../src/auth-api.js";
import { parseRoute } from "/assets/app-route.js";
import { createLease } from "/assets/app-ctx.js";
import { setLang } from "/assets/app-i18n.js";
// @ts-expect-error product UI module
import { SkillsTab } from "../src/ui/fleet-skills.js";

const pages: AppPage[] = [], leases: Array<{ dispose(): void }> = [], savedFetch = globalThis.fetch;
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } for (const l of leases.splice(0)) l.dispose(); globalThis.fetch = savedFetch; setLang("en"); });
const version = (more = {}) => ({ hash: "h1", linked: false, agents: ["dev"], folders: [".claude/skills/x"], header: null, files: ["SKILL.md"], hiddenFiles: 0, cut: false, changed: null, signals: [], withheld: null, ...more });
const skill = (name: string, source: string, versions = [version()], more = {}) => ({ id: `id-${source}-${name}`, name, description: `About ${name}`, source, differs: false, versions, hiddenFor: [], ownFor: [], ...more });
const DATA = { skills: [skill("notes", "agent", [version({ signals: ["tools", "scripts"] }), version({ hash: "h2", agents: ["docs"] })], { hiddenFor: ["dev"] }), skill("plan", "builtin"), skill("tidy", "computer", [version({ changed: "2026-12-01T00:00:00Z", agents: ["dev", "docs"] })], { ownFor: ["docs"] })], unread: [] as unknown[], linkedFolders: [] as string[] };
type Answer = { status?: number; body: unknown };
async function open(list: Answer, text: (q: URLSearchParams) => Answer = () => ({ body: { text: "Body." } })) {
  const p = page(), calls: Array<[string, string]> = []; pages.push(p);
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", String(url)]);
    const a = String(url).startsWith("/ui/skills/text?") ? text(new URLSearchParams(String(url).split("?")[1])) : String(url) === "/ui/skills" ? list : { body: [] };
    return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.body };
  }) as never;
  const lease = createLease(); leases.push(lease as never);
  await p.mount(h(SkillsTab, { lease })); await settle(8);
  const row = (name: string) => p.root.querySelector(`.skill-item[data-skill="${name}"] .skill-row`)!;
  return { p, calls, text: () => String(p.root.textContent), names: () => [...p.root.querySelectorAll(".skill-item")].map((x: any) => x.getAttribute("data-skill")), press: async (name: string) => { fire(row(name), "click", { button: 0 }); await settle(8); } };
}

describe("the tab", () => {
  it("has one address on the client and the server, and a served stylesheet", () => {
    expect(parseRoute("/ui/fleet/skills")).toEqual({ panel: "fleet", tab: "skills" });
    expect(shellRoute("GET", "/ui/fleet/skills")).toMatchObject({ kind: "shell", route: { panel: "fleet", tab: "skills" } });
    expect(isServedAsset("fleet-skills.css")).toBe(true);
  });
  it.each([[false, 0], [true, 1]])("administrator %s: the tab and its request", async (admin, asked) => {
    const p = page({ url: "http://127.0.0.1:19280/ui/fleet/skills", storage: { agend_tour_done: "1" } }), calls: string[] = []; pages.push(p);
    (p.window as any).AgendAuth = { canWrite: async () => admin, sessionEnded: () => false, onSessionEnd() {} };
    globalThis.fetch = (async (url: string) => { calls.push(String(url)); return { ok: true, status: 200, json: async () => (String(url) === "/ui/skills" ? DATA : []) }; }) as never;
    const { startRouter } = await import("/assets/app-nav.js"), { appStore } = await import("/assets/app-store.js"), { Shell, canCreateStore } = await import("/assets/app-shell.js");
    // @ts-expect-error product UI module
    const { FleetPanel } = await import("../src/ui/panel-fleet.js");
    canCreateStore.set({ value: false }); appStore.set({ viewOnly: false }); startRouter(p.window);
    await p.mount(h(Shell, { panels: new Map([["fleet", { Component: FleetPanel }]]), onNewInstance() {} }));
    for (let i = 0; i < 20 && (calls.filter((c) => c === "/ui/skills").length < asked || !p.root.textContent.includes(admin ? "About plan" : "Administrator sign-in")); i++) await settle(8);
    expect(calls.filter((c) => c === "/ui/skills").length).toBe(asked);
    expect(!!p.root.querySelector('.p-fleet nav[data-trust="panel-navigation"] > a[href="/ui/fleet/skills"]')).toBe(admin);
    expect(p.root.textContent.includes("Administrator sign-in is required to view skills.")).toBe(!admin);
  });
});

describe("the list", () => {
  it("search, source and agent narrow it, the line says so, and Clear filters brings all back", async () => {
    const v = await open({ body: DATA }), input = (sel: string, value: string, type: string) => { const el = v.p.root.querySelector(sel)!; el.value = value; fire(el, type, { target: el }); return settle(6); };
    expect(v.names()).toEqual(["notes", "plan", "tidy"]); expect(v.text()).toContain("3 skills");
    await input('input[type="search"]', "ABOUT PL", "input"); expect(v.names()).toEqual(["plan"]); expect(v.text()).toContain("1 of 3 skills");
    await input('input[type="search"]', "nothing", "input"); expect(v.text()).toContain("No matching skills");
    fire([...v.p.root.querySelectorAll("button")].find((b: any) => b.textContent === "Clear filters")!, "click", { button: 0 }); await settle(6); expect(v.names().length).toBe(3);
    const [source, agent] = [...v.p.root.querySelectorAll("select")] as any[];
    source.value = "computer"; fire(source, "change", { target: source }); await settle(6); expect(v.names()).toEqual(["tidy"]);
    source.value = ""; fire(source, "change", { target: source }); agent.value = "docs"; fire(agent, "change", { target: agent }); await settle(6); expect(v.names()).toEqual(["notes", "tidy"]);
  });
  it("only reads: nothing but GET, and no text before a row is open", async () => {
    const v = await open({ body: DATA }); expect(v.calls).toEqual([["GET", "/ui/skills"]]);
    await v.press("notes");
    expect(v.calls.slice(1)).toEqual([["GET", "/ui/skills/text?skill=id-agent-notes&version=h1"], ["GET", "/ui/skills/text?skill=id-agent-notes&version=h2"]]);
  });
  it("names what could not be read, each with its reason", async () => {
    const v = await open({ body: { ...DATA, unread: [{ agent: "win", reason: "windows" }, { agent: "far", reason: "other" }, { agent: "gone", reason: "no_folder" }, { agent: "many", reason: "too_many" }], linkedFolders: [".agents/skills"] } });
    for (const x of ["win isn't included. It runs on a Windows computer", "far isn't included. It runs on another computer, and AgEnD can't read its skills from here yet.", "gone isn't included. AgEnD couldn't open its folder.", "many has more skills than are listed here.", "Skills in .agents/skills aren't listed."]) expect(v.text()).toContain(x);
  });
  it("an empty Fleet says so", async () => { expect((await open({ body: { skills: [], unread: [], linkedFolders: [] } })).text()).toContain("No skills found"); });
  it("a failed read is an error to retry, not an empty list", async () => {
    const v = await open({ status: 503, body: {} }); expect(v.p.root.querySelector(".skill-page")).toBeNull(); expect(v.text()).not.toContain("No skills found");
    fire(v.p.root.querySelector("button")!, "click", { button: 0 }); await settle(8); expect(v.calls.length).toBe(2);
  });
});

describe("an open row", () => {
  it("draws a skill's own text as text, never as markup", async () => {
    const v = await open({ body: DATA }, () => ({ body: { text: "<img src=x onerror=alert(1)> **bold**" } })); await v.press("plan");
    expect(v.p.root.querySelector(".skill-text")!.textContent).toBe("<img src=x onerror=alert(1)> **bold**"); expect(v.p.root.querySelector(".skill-page img")).toBeNull();
  });
  it("says which skill of a shared name is used, and that AgEnD does not review the computer's", async () => {
    const v = await open({ body: DATA }); await v.press("notes"); expect(v.text()).toContain("dev uses another skill with the same name instead");
    await v.press("tidy"); expect(v.text()).toContain("docs uses its own skill with this name instead."); expect(v.text()).toContain("AgEnD does not review these skills.");
  });
  it("a text that differs from the built-in skill of that name says so; the page says what it never lists", async () => {
    const v = await open({ body: { ...DATA, skills: [skill("hub", "agent", [version()], { differs: true })] } }); expect(v.text()).toContain("Skills that come with an AI tool itself or with its plugins aren't listed.");
    await v.press("hub"); expect(v.text()).toContain("AgEnD has a built-in skill with this name, but this text is different.");
  });
  it("a withheld or linked text is explained and never asked for", async () => {
    const v = await open({ body: { ...DATA, skills: [skill("key", "agent", [version({ withheld: { reason: "secret", line: 7 }, hiddenFiles: 1 })]), skill("big", "agent", [version({ withheld: { reason: "too_large" }, cut: true, hiddenFiles: 2 })]), skill("link", "agent", [version({ files: [], linked: true })]), skill("mainlink", "agent", [version({ withheld: { reason: "link" } })]), skill("pipe", "agent", [version({ withheld: { reason: "unreadable" } })])] } });
    for (const x of ["Linked folder, not read", "Linked SKILL.md, not read", "SKILL.md not read"]) expect(v.text()).toContain(x);
    await v.press("mainlink"); expect(v.text()).toContain("so its text isn't shown, and some tags may be missing."); await v.press("pipe"); expect(v.text()).toContain("AgEnD couldn't read SKILL.md, so its text isn't shown, and some tags may be missing.");
    await v.press("key"); expect(v.text()).toContain("line 7 looks like it contains a password or key"); expect(v.text()).toContain("1 file isn't listed because of its name.");
    await v.press("big"); for (const x of ["larger than 1 MB", "more files than are listed here", "2 files aren't listed because of their names."]) expect(v.text()).toContain(x);
    await v.press("link"); expect(v.text()).toContain("This skill is a link to another folder. AgEnD doesn't follow links here, so its content isn't shown, and its tags are unknown."); expect(v.calls.length).toBe(1);
  });
  it("a linked copy beside a real one: the real text is asked for, the linked one only explained", async () => {
    const v = await open({ body: { ...DATA, skills: [skill("both", "agent", [version(), version({ hash: "h2", agents: ["docs"], files: [], linked: true })])] } });
    expect(v.text()).toContain("Linked folder, not read"); await v.press("both");
    expect(v.calls.slice(1)).toEqual([["GET", "/ui/skills/text?skill=id-agent-both&version=h1"]]);
    expect(v.text()).toContain("Body."); expect(v.text()).toContain("This skill is a link to another folder."); expect(v.text()).not.toContain("This skill has changed");
  });
  it("a text that changed since says to refresh; a long one shows its first lines and then all", async () => {
    const v = await open({ body: DATA }, (q) => (q.get("skill") === "id-builtin-plan" ? { body: { text: Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") } } : { status: 409, body: { error: "changed" } }));
    await v.press("tidy"); expect(v.text()).toContain("This skill has changed since the list was loaded.");
    await v.press("plan"); expect(v.text()).not.toContain("line 39"); fire(v.p.root.querySelector(".skill-all")!, "click", { button: 0 }); await settle(6); expect(v.text()).toContain("line 39");
  });
  it("zh-TW has every sentence", async () => {
    setLang("zh-TW"); const v = await open({ body: DATA }); await v.press("tidy");
    expect(v.text()).toContain("AgEnD 不會審查這些 Skill"); expect(v.text()).toContain("docs 用的是它自己的同名 Skill。"); expect(v.text()).not.toMatch(/skills\.\w/);
  });
  it("in Chinese too, a skill that was not read says what that means for its tags", async () => {
    setLang("zh-TW"); const v = await open({ body: { ...DATA, skills: [skill("a", "agent", [version({ files: [], linked: true })]), skill("b", "agent", [version({ withheld: { reason: "link" } })]), skill("c", "agent", [version({ withheld: { reason: "unreadable" } })])] } });
    for (const [name, words] of [["a", "所以沒有顯示內容，也無法判斷它的標籤。"], ["b", "所以沒有顯示內容，標籤也可能不完整。"], ["c", "AgEnD 無法讀取 SKILL.md，所以沒有顯示內容，標籤也可能不完整。"]] as const) { await v.press(name); expect(v.text()).toContain(words); }
  });
});
