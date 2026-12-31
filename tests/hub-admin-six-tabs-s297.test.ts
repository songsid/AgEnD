/**
 * S-297 (S-293 §3, §6; batch B): Administration's six tabs — Overview, People and Fleets, Teams, Permissions, Features,
 * This Hub. Each card sits on the tab that owns it; the older addresses still land on that tab; a Fleet manager sees only
 * what is theirs; the page title is "Administration" on every tab. No stored setting changes: these are the same cards.
 * Which card a tab mounts is read from the client calls its card makes when it loads (the cards themselves are tested
 * where they live).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { changelogEntry } from "./helpers/changelog-entry.js";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let panel: any, clients: any, words: any;
const pages: AppPage[] = [];
const until = async (fn: () => unknown) => { for (let i = 0; i < 100 && !fn(); i++) await settle(5); expect(fn()).toBeTruthy(); };
beforeAll(async () => {
  const p = page();
  panel = await import("/ui/js/panel-hub.js"); clients = await import("/ui/js/hub-client.js"); words = await import("/assets/app-i18n.js");
  p.restore();
});
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } panel.resetHubSession(); clients.setHubClient(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const ALL = ["admin-dashboard-v1", "teams-v1", "group-policy-v1", "role-settings-v1", "mcp-apps-v1", "email-notifications-v1", "room-assistant-v1", "directory-editor-v1", "company-join-v1"];
const no = async () => ({ ok: false, status: 503, code: "unavailable" });
async function admin(o: { view?: string; lang?: string; admin?: boolean; management?: string[]; features?: string[]; roles?: boolean; rooms?: boolean; more?: object } = {}) {
  const lang = o.lang ?? "en", features = o.features ?? ALL;
  const p = page({ url: `https://hub.example.test/ui/hub/admin${o.view ? `?view=${o.view}` : ""}`, storage: { agend_lang: lang } }); pages.push(p); words.setLang(lang);
  const session = { ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: o.admin !== false, csrf: "c", features, ...(o.management ? { management: o.management } : {}) };
  const spy = (name: string) => vi.fn(no).mockName(name);
  const c: any = { stub: false, web: true, onSignedOut: () => () => {}, session: vi.fn(async () => session), rooms: async () => ({ ok: true, rooms: [] }), catalog: async () => ({ ok: true, askable: [] }),
    adminOverview: vi.fn(async () => ({ ok: true, fleets: [], pairings: [], permissions: o.management ?? ["fleets.manage", "join.manage"] })), adminDashboard: spy("adminDashboard"),
    teamsLive: () => true, teams: vi.fn(async () => ({ ok: true, teams: [] })), teamSettings: spy("teamSettings"),
    roomsLive: () => o.rooms !== false, roomCreators: spy("roomCreators"), adminRooms: spy("adminRooms"),
    assistantAdminV1: true, assistantSettings: spy("assistantSettings"), assistantUsage: spy("assistantUsage"),
    personalAgentSettings: spy("personalAgentSettings"), aiAppsScope: () => "c", aiAppsSettings: spy("aiAppsSettings"),
    sessionLimits: spy("sessionLimits"), thisHubV1: true, thisHub: spy("thisHub"), emailAdmin: vi.fn(async () => ({ ok: true, enabled: false, host: "", port: 587, security: "starttls", user: "", sender: "" })), emailPreferences: spy("emailPreferences"), emailLanguage: vi.fn(async () => ({ ok: true })),
    groupPolicyV1: true, groupPolicy: spy("groupPolicy"), roleSettingsV1: o.roles === true, roles: spy("roles"), directoryEditorV1: true, ...o.more };
  clients.setHubClient(c);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ ok: false, code: "unavailable" }) })));
  const scrolled: string[] = [];
  const proto = (p.window as any).HTMLElement?.prototype ?? Object.getPrototypeOf(p.document.createElement("section"));
  proto.scrollIntoView = function () { scrolled.push(this.id || this.className || this.tagName); };
  await p.mount(h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } })); await settle(40);
  return { p, c, scrolled, tabs: () => [...p.root.querySelectorAll(".hub-admin-tab")].map((a: any) => [a.textContent, a.getAttribute("aria-current") === "page"]) };
}
const called = (c: any, names: string[]) => names.filter((n) => c[n].mock.calls.length > 0);
const CARDS = ["roomCreators", "assistantSettings", "personalAgentSettings", "aiAppsSettings", "sessionLimits", "thisHub", "emailAdmin", "groupPolicy", "roles"];

describe("S-297 the six tabs", () => {
  it.each([["en", ["Overview", "People and Fleets", "Teams", "Permissions", "Features", "This Hub"]], ["zh-TW", ["總覽", "成員與 Fleet", "團隊", "權限", "功能", "這個 Hub"]]])("an administrator sees all six, in order (%s)", async (lang, names) => {
    const a = await admin({ lang });
    expect(a.tabs().map(([n]) => n)).toEqual(names);
    expect(a.tabs().filter(([, on]) => on)).toEqual([[names[0], true]]);
    expect(a.p.root.textContent).not.toContain(lang === "en" ? "Manage" : "管理項目");
  });
  it("a Fleet manager (fleets.manage only): People and Fleets alone, none of the administrator's cards", async () => {
    const a = await admin({ admin: false, management: ["fleets.manage"] });
    expect(a.tabs()).toEqual([["People and Fleets", true]]);
    await until(() => a.p.root.querySelector("#hub-admin-fleets"));
    expect(a.p.root.querySelector("[data-who-signs-in]")).toBeNull();
    expect(called(a.c, CARDS)).toEqual([]);
  });
  it("Features is drawn only when the Hub offers one of its features", async () => {
    const a = await admin({ features: ["admin-dashboard-v1", "teams-v1", "group-policy-v1"], rooms: false });
    expect(a.tabs().map(([n]) => n)).not.toContain("Features");
  });
});

describe("S-297 each card on the tab that owns it", () => {
  it("People and Fleets: who can sign in first, then Let members connect Fleets and Connected Fleets; nothing that moved", async () => {
    const a = await admin({ view: "people" });
    await until(() => a.p.root.querySelector("#hub-admin-fleets"));
    const layout = a.p.root.querySelector(".hub-admin .s-section-layout");
    expect(layout.firstElementChild.getAttribute("data-who-signs-in")).toBe("1");
    expect(layout.firstElementChild.textContent).toContain("Everyone in the directory connection’s range can sign in with their organization account.");
    expect(layout.firstElementChild.querySelector('a[href="/ui/hub/admin?view=directory"]').textContent).toBe("Edit AD connection");
    await settle(40);
    // groupPolicy is the join card's own step 2 (hub-join-steps), not the Permissions page.
    expect(called(a.c, CARDS.filter((n) => n !== "groupPolicy"))).toEqual([]);  // rooms, assistant, personal, apps, sign-in length, This Hub, email, roles
    expect(a.p.root.querySelector('[data-entry="group-permissions"], .hub-groups-entry')).toBeNull();
    expect(a.p.root.querySelectorAll(".hub-admin-tab.active").length).toBe(1);
  });
  it("who can sign in offers Edit AD connection only where the directory editor is offered", async () => {
    const a = await admin({ view: "people", features: ALL.filter((f) => f !== "directory-editor-v1") });
    await until(() => a.p.root.querySelector("[data-who-signs-in]"));
    expect(a.p.root.querySelector('[data-who-signs-in] a')).toBeNull();
  });
  it.each([[true], [false]])("#5946: Features has the test question's switch where the Hub offers it (%s)", async (offered) => {
    const agentTests = vi.fn(async () => ({ ok: true, automatic: true, revision: 0 }));
    const a = await admin({ view: "features", features: offered ? [...ALL, "agent-tests-v1"] : ALL, more: { agentTests } }), card = () => a.p.root.querySelector("#hub-admin-agent-tests");
    if (offered) await until(card); else { await until(() => called(a.c, ["aiAppsSettings"]).length === 1); await settle(40); expect(card()).toBeNull(); expect(agentTests).not.toHaveBeenCalled(); }
  });
  it("Features: rooms, room assistant and AI apps, under its own lead; no Fleet list", async () => {
    const a = await admin({ view: "features" });
    await until(() => called(a.c, ["roomCreators", "assistantSettings", "aiAppsSettings"]).length === 3);
    expect(a.c.personalAgentSettings).not.toHaveBeenCalled();
    expect(a.p.root.querySelector(".hub-page-lead").textContent).toBe("Each feature’s switch, and who can use it. You cannot read anyone’s chats here.");
    expect(called(a.c, ["sessionLimits", "thisHub", "emailAdmin", "groupPolicy"])).toEqual([]);
    expect(a.p.root.querySelector("#hub-admin-fleets")).toBeNull();
    expect(a.c.adminOverview).not.toHaveBeenCalled();
  });
  it.each(["features", "ai-apps"])("#5877: ?view=%s opens Features; ?view=ai-apps brings the AI apps card into view", async (view) => {
    const a = await admin({ view });
    expect(a.tabs().find(([, on]) => on)).toEqual(["Features", true]);
    await until(() => a.p.root.querySelector("#hub-admin-ai-apps"));
    if (view === "ai-apps") { await until(() => a.scrolled.includes("hub-admin-ai-apps")); expect(a.scrolled).toContain("hub-admin-ai-apps"); }
    else { await settle(80); expect(a.scrolled).not.toContain("hub-admin-ai-apps"); }
  });
  it("#5877: the card is brought back while the cards above it load and push it away, until the person does something", async () => {
    const a = await admin({ view: "ai-apps" }), times = () => a.scrolled.filter((id) => id === "hub-admin-ai-apps").length;
    await until(() => times() === 1); await new Promise((r) => setTimeout(r, 120));
    expect(times(), "it stays put: once").toBe(1);
    const el = a.p.root.querySelector("#hub-admin-ai-apps") as any; let top = 300;
    el.getBoundingClientRect = () => ({ top }); el.scrollIntoView = () => { a.scrolled.push("hub-admin-ai-apps"); top = 0; };
    await until(() => times() === 2); expect(times(), "pushed down: once more").toBe(2);
    // S-1535: the page was too short to bring it to the top; more came in below it.
    top = 200; el.scrollIntoView = () => { a.scrolled.push("hub-admin-ai-apps"); top = 200; }; await until(() => times() === 3);
    Object.defineProperty(el.parentElement, "scrollHeight", { configurable: true, value: 9_000 });
    await until(() => times() === 4); await new Promise((r) => setTimeout(r, 150)); expect(times(), "the page grew: once more").toBe(4);
    fire(a.p.document as any, "wheel"); top = 500; await new Promise((r) => setTimeout(r, 200));
    expect(times(), "the person scrolled: left alone").toBe(4);
  });
  it.each(["this-hub", "email"])("This Hub (?view=%s): the Hub, how long a sign-in lasts and email; ?view=email brings Email into view", async (view) => {
    const a = await admin({ view });
    await until(() => called(a.c, ["thisHub", "sessionLimits", "emailAdmin"]).length === 3);
    expect(a.tabs().find(([, on]) => on)).toEqual(["This Hub", true]);
    expect(called(a.c, ["roomCreators", "personalAgentSettings", "aiAppsSettings"])).toEqual([]);
    if (view === "email") await until(() => a.scrolled.includes("hub-admin-email"));
    else expect(a.scrolled).not.toContain("hub-admin-email");
  });
});

describe("S-297 older addresses land on the tab that holds their card", () => {
  it.each([["manage", "People and Fleets"], ["people", "People and Fleets"], ["groups", "Permissions"], ["allowed-list", "Permissions"], ["roles", "Permissions"],
    ["permissions", "Permissions"], ["features", "Features"], ["this-hub", "This Hub"], ["directory", "This Hub"], ["email", "This Hub"], ["teams", "Teams"], ["overview", "Overview"], ["nonsense", "Overview"]])("?view=%s → %s", async (view, tab) => {
    const a = await admin({ view });
    expect(a.tabs().find(([, on]) => on)).toEqual([tab, true]);
  });
  it.each([true, false])("the old Personal agents link opens the retirement notice (Features offered: %s)", async (featuresOffered) => {
    const a = await admin({ view: "manage&section=personal-agents", ...(featuresOffered ? {} : { features: ["admin-dashboard-v1", "company-join-v1"], rooms: false }) });
    await until(() => a.p.root.querySelector(".hub-personal-retired"));
    expect(a.tabs()).toEqual([]);
    expect(a.p.root.querySelector(".hub-personal-retired a")?.getAttribute("href")).toBe("/ui/hub/exposures?section=ai-apps");
    expect(a.c.personalAgentSettings).not.toHaveBeenCalled();
  });
  it.each([["permissions", false], ["allowed-list", true]])("under the Permissions tab (?view=%s, roles %s) the page is headed Allowed list and draws no back link", async (view, roles) => {
    const a = await admin({ view: view as string, roles: roles as boolean });
    await until(() => a.p.root.querySelector(".hub-groups h1, .hub-groups h2"));
    expect(a.p.root.querySelector(".hub-groups :is(h1, h2)").textContent).toBe("Allowed list");
    expect(a.p.root.querySelector(".hub-groups .hub-crumb")).toBeNull();
    expect(a.p.root.textContent).not.toContain("Group permissions");
  });
  it("roles off: Permissions is the allowed list; roles on: the roles page, with its allowed list at ?view=allowed-list", async () => {
    // S-299: a Hub administrator's "Who can do what" reads both, so the page drawn is what tells the modes apart.
    const off = await admin({ view: "permissions" });
    await until(() => off.p.root.querySelector(".hub-groups"));
    expect(off.p.root.querySelector("[data-perm-subtabs]")).toBeNull();
    await off.p.unmount(); off.p.restore(); pages.splice(pages.indexOf(off.p), 1); panel.resetHubSession();
    const on = await admin({ view: "roles", roles: true });
    await until(() => on.p.root.querySelector("[data-perm-subtabs] [aria-current=page]"));
    expect(on.p.root.querySelector("[data-perm-subtabs] [aria-current=page]").textContent).toBe("Roles and assignments");
    expect(on.p.root.querySelector(".hub-groups")).toBeNull();
    await on.p.unmount(); on.p.restore(); pages.splice(pages.indexOf(on.p), 1); panel.resetHubSession();
    const list = await admin({ view: "allowed-list", roles: true });
    await until(() => list.p.root.querySelector(".hub-groups") && list.p.root.querySelector("[data-perm-subtabs] [aria-current=page]"));
    expect(list.p.root.querySelector("[data-perm-subtabs] [aria-current=page]").textContent).toBe("Allowed list");
  });
  it.each(["people", "teams", "permissions", "features", "this-hub", "allowed-list"])("the page title is Administration on ?view=%s", async (view) => {
    const a = await admin({ view });
    await settle(60);
    expect(a.p.document.title).toBe("Administration · AgEnD");
  });
});

describe("S-297 leader copy fixes (pins)", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  it.each([
    ["src/ui/hub-admin-rooms-strings.js", "Manage role grants under Permissions.", "Manage role grants in Roles."],
    ["src/ui/hub-admin-rooms-strings.js", "角色權限請到「權限」分頁管理。", "角色權限請至「角色」管理。"],
    ["src/ui/hub-people-index.js", "名單只保存姓名、帳號、Email、部門和目錄 ID", "索引只保存"],
    ["src/ui/hub-owner-strings.js", "Manage who may connect a Fleet, and the Fleets that are connected.", "Manage who may connect and see connected Fleets."],
  ])("%s says %s", (path, now, before) => {
    const text = read(path);
    expect(text).toContain(now);
    expect(text).not.toContain(before);
  });
  it("keeps the six-tab wording in the 2.4.2 release notes", () => {
    const entry = changelogEntry("2.4.2", "「管理」分成六個分頁", "docs/CHANGELOG.zh-TW.md");
    expect(entry).toContain("登入多久有效");
    expect(entry).not.toContain("登入可以維持多久");
  });
});
