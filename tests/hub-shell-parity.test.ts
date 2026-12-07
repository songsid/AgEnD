/**
 * cid-hub-shell-parity (the user: 「agend 排得很好看, agend hub 醜到不行」; the approved mockup): the Hub's sidebar is the
 * fleet dashboard's own (style guide rule 1), in a mini DOM:
 * - the brand is one line, "AgEnD Hub" — the Hub's name its tooltip, absent when the Hub has none (#3426);
 * - the dashboard's rows: Chats, Administration (the administrator only), Search (Ctrl K: the conversation
 *   filter), New conversation (the side-new row, never a bordered pill);
 * - the conversation list under its section label, its empty state one line (no paragraph); the main page's too;
 * - the foot: Settings (M-4221: the Settings page) and the session row ("Signed in"; its menu names the person);
 * - Notices is the Settings page's Notifications section (/ui/hub?view=settings&section=notifications; the old ?view=notices leads there).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { builtinRoles, ROLE_PERMISSIONS, MANAGEMENT_PERMISSIONS } from "../src/hub/roles/model.js";

let client: any, shell: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  router = await import("/assets/app-nav.js");
  shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js");
  hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); });

/** A Hub workspace page signed in as `who`, its client answering the session, the rooms and the notices. */
const calls: string[] = [];
const NOTICE = { id: "n1", label: "Olivia's laptop", at: Date.UTC(2026, 10, 8, 6, 0), fleetId: "f1", generation: 1, revoked: false };
async function hub(o: { admin?: boolean; management?: string[]; features?: string[]; rooms?: unknown[]; mine?: unknown[]; name?: string | null; path?: string; lang?: string; notices?: unknown[] } = {}) {
  const session = { signedIn: true, displayName: "Alex", login: "alex", admin: !!o.admin, ...(o.management ? { management: o.management } : {}), csrf: "c".repeat(64), features: o.features ?? [] };
  calls.length = 0;
  const c = client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
    const key = `${init.method || "GET"} ${path.split("?")[0]}`;
    calls.push(key);
    const json = key === "GET /hub/v1/session" ? session : key === "GET /hub/v1/rooms" ? { rooms: o.rooms ?? [] } : key === "GET /hub/v1/notices" ? { notices: o.notices ?? [] }
      : key === "GET /hub/v1/exposures" ? { mine: o.mine ?? [], askable: [] }
      : key === "GET /hub/v1/me/fleets" ? { fleets: [] }
      : key === "GET /hub/v1/me/agent-request-settings" ? { accepting: true }
      : key.endsWith("/room-discovery") ? { findable: false, available: true, revision: 0, exposureRevision: 1 }
      : key === "GET /hub/v1/admin/overview" ? { fleets: [], pairings: [], permissions: o.management ?? (o.admin ? ["fleets.manage", "join.manage"] : []) }
      : key === "GET /hub/v1/roles" ? { view: {
        policy: { realm: "corp", generation: "fixture", revision: 1, rolesActive: true, state: "enabled", everEnabled: true, roles: builtinRoles(), assignments: [], denies: [] },
        root: { realm: "corp", objectId: "00000000-0000-4000-8000-000000000001" }, actor: { realm: "corp", objectId: "00000000-0000-4000-8000-000000000001" },
        permissions: ROLE_PERMISSIONS, management: MANAGEMENT_PERMISSIONS, rootSelfUsed: false,
      } }
      : key === "GET /hub/v1/security-notices/directory" ? { items: [], nextBefore: null } : {};
    return { ok: true, status: 200, json: async () => json, headers: { get: () => null } };
  } });
  if (o.features?.includes("quick-pairing-v1")) c.quickPairingV1 = true;
  client.setHubClient(c);
  hubPanel.resetHubSession();
  if (o.lang) i18n.setLang(o.lang, { store: false });
  const pg = page({ url: `http://127.0.0.1:19280${o.path ?? "/ui/hub"}`, storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub");
  if (o.name !== null) pg.document.body.setAttribute("data-hub-name", o.name ?? "Team Hub");
  mounted.push(pg);
  router.startRouter(pg.window);
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector("#sidebar .hub-side-rooms .side-new"));
  await settle(10);
  return pg;
}
const rows = (pg: AppPage) => [...pg.root.querySelectorAll(".side-nav .side-row .grow")].map((x: any) => x.textContent);

describe("the Hub's sidebar is the dashboard's (cid-hub-shell-parity)", () => {
  it("sends legacy sharing bookmarks to the Fleet Settings pointer", async () => {
    const pg = await hub({ path: "/ui/hub/exposures?agent=example", features: ["room-agent-discovery-v1"] });
    await until(() => pg.root.querySelector("[data-hub-owner-pointer]"));
    await settle(10);
    expect(pg.root.querySelector("[data-hub-owner-pointer]")?.textContent).toContain("Settings → Hub");
    expect(pg.root.querySelector(".hub-room-discovery-setting")).toBeNull();
  });

  it("switches the loaded admin page when a query-only tab changes, and back again", async () => {
    const pg = await hub({ admin: true, path: "/ui/hub/admin", features: ["admin-dashboard-v1", "role-settings-v1"] });
    await import("/ui/js/hub-admin-overview.js");
    await until(() => pg.root.querySelector(".hub-ov"));
    expect(pg.root.querySelector(".hub-ov")).toBeTruthy();
    router.navigate("/ui/hub/admin?view=roles");
    await import("/ui/js/hub-roles.js");
    // S-299: Permissions' "Who can do what" reads the roles too, so wait for the roles page itself (its stylesheet link).
    await until(() => calls.includes("GET /hub/v1/roles") && pg.document.querySelector('[data-hub-roles-css="1"]'));
    expect(calls).toContain("GET /hub/v1/roles");
    expect(pg.root.querySelector(".hub-ov")).toBeNull();
    const styles = pg.document.querySelector('[data-hub-roles-css="1"]'); expect(styles).toBeTruthy();
    fire(styles!, "load"); await until(() => pg.root.querySelector(".hub-roles"));
    expect(pg.root.querySelector(".hub-roles")).toBeTruthy();
    router.navigate("/ui/hub/admin?view=overview");
    await until(() => pg.root.querySelector(".hub-ov"));
    expect(pg.root.querySelector(".hub-ov")).toBeTruthy();
    expect(pg.root.querySelector(".hub-roles")).toBeNull();
  });

  it("keeps the room-request preference on Invitations (M-4221: Settings → Invitations)", async () => {
    const pg = await hub({ path: "/ui/hub?view=settings&section=invitations", features: ["rooms-v1", "room-owner-requests-v1"] });
    // M-4222: the card is drawn at once with its box disabled; its read goes out from an effect, which Preact runs after the
    // next frame (rAF, or 35 ms). Wait for what the read brings — the box enabled with the Hub's answer — not for the card.
    const box = () => pg.root.querySelector(".hub-owner-request-setting input[type=checkbox]") as any;
    await until(() => box() && !box().disabled, 600);
    expect(calls).toContain("GET /hub/v1/me/agent-request-settings");
    expect([box().disabled, box().checked]).toEqual([false, false]);   // accepting: true → "Don't let room managers ask me" unticked
  });

  it("M-3190 (Argon): the brand, AgEnD Hub, with the Hub's name on a small line under it — and plain AgEnD Hub when the Hub has no name (#3426)", async () => {
    const named = await hub();
    const brand = named.root.querySelector(".side-head .brand")!;
    expect([brand.textContent, brand.className, named.root.querySelector(".side-head .side-brand-name")?.textContent]).toEqual(["AgEnD Hub", "brand", "Team Hub"]);
    await named.unmount(); mounted.splice(0); named.restore();
    const unnamed = await hub({ name: null });
    const plain = unnamed.root.querySelector(".side-head .brand")!;
    expect([plain.textContent, unnamed.root.querySelector(".side-head .side-brand-name")]).toEqual(["AgEnD Hub", null]);
  });
  it("the rows, as the dashboard draws them: Administration for the administrator only; New conversation a side-new row heading the conversation list (M-3190), never a pill", async () => {
    const person = await hub();
    expect(rows(person)).toEqual(["Chats", "My agents", "Search"]);
    const newChat = person.root.querySelector("#sidebar .hub-side-rooms .side-new")!;
    expect([person.root.querySelector("#sidebar .hub-new"), person.root.querySelector(".side-nav .side-new"), newChat.tagName, newChat.textContent.trim()]).toEqual([null, null, "BUTTON", "New chat"]);
    fire(newChat, "click"); await settle(20);
    expect([person.window.location.search, person.root.querySelector(".hub-launch-title")?.textContent]).toEqual(["?view=new", "Who do you want to talk to today?"]);
    await person.unmount(); mounted.splice(0); person.restore();
    const admin = await hub({ admin: true });
    expect(rows(admin)).toEqual(["Chats", "My agents", "Administration", "Search"]);
    expect(admin.root.querySelector(".side-nav a.side-row.active .grow")!.textContent).toBe("Chats");
  });
  it("M-4221: Notices are no sidebar row — they are Settings → Notifications; the old address leads there, keeping the rest of it", async () => {
    const pg = await hub({ features: ["quick-pairing-v1"] });
    expect(rows(pg)).toEqual(["Chats", "My agents", "Search"]);
    await pg.unmount(); mounted.splice(0); pg.restore();
    const old = await hub({ features: ["quick-pairing-v1"], path: "/ui/hub?view=notices&securityNotice=n1" });
    await until(() => old.window.location.search.includes("view=settings"));
    expect([old.window.location.search, old.root.querySelector(".p-hub-settings h1")?.textContent, old.root.querySelector(".p-hub-settings .s-page-head h2")?.textContent,
      old.root.querySelector(".p-hub-settings .s-nav .seg-item.active")?.textContent]).toEqual(["?view=settings&securityNotice=n1&section=notifications", "Settings", "Notifications", "Notifications"]);
  });
  it("Settings → Notifications with no notice says so in one line (the card is drawn only with a notice)", async () => {
    const pg = await hub({ features: ["quick-pairing-v1"], path: "/ui/hub?view=settings&section=notifications" });
    await until(() => pg.root.querySelector(".p-hub-settings .empty-title"));
    expect([pg.root.querySelector(".p-hub-settings .hub-notices-col .empty-title")?.textContent, pg.root.querySelector(".p-hub-settings .empty-hint"),
      pg.root.querySelector(".hub-security-notices")]).toEqual(["No security notices", null, null]);
  });
  it("Search and Ctrl K open the conversation filter (the Hub's own — no fleet search here); Escape closes it", async () => {
    const rooms = [{ id: "11111111-2222-4333-8444-555555555555", exposureId: "e1", grantId: "g1", state: "active", exposureName: "Sales numbers", ownerName: "Olivia", lastAt: 1, waiting: false, features: [] },
      { id: "21111111-2222-4333-8444-555555555555", exposureId: "e2", grantId: "g2", state: "active", exposureName: "Design guide", ownerName: "Olivia", lastAt: 2, waiting: false, features: [] }];
    // On 新對話: landing on 對話 would open the newest chat (M-3204) — this is about the list beside it.
    const pg = await hub({ rooms, path: "/ui/hub?view=new" });
    await until(() => pg.root.querySelectorAll("#sidebar .hub-side-rooms .v-inst").length === 2);
    expect([pg.root.querySelector("#sidebar .hub-side-filter"), pg.root.querySelector("#sidebar .hub-side-rooms .inst-head .count")!.textContent]).toEqual([null, "2"]);   // M-3092: the 「Agent」 group's count
    fire(pg.document as any, "keydown", { key: "k", ctrlKey: true });
    await settle(10);
    const input = pg.root.querySelector("#sidebar .hub-side-filter input") as any;
    expect(!!input).toBe(true);
    input.value = "design"; fire(input, "input"); await settle(5);
    expect([...pg.root.querySelectorAll("#sidebar .hub-side-rooms .v-inst .inst-name")].map((x: any) => x.textContent)).toEqual(["Design guide"]);
    fire(input, "keydown", { key: "Escape" }); await settle(5);
    expect([pg.root.querySelector("#sidebar .hub-side-filter"), pg.root.querySelectorAll("#sidebar .hub-side-rooms .v-inst").length]).toEqual([null, 2]);
    // Argon #9: the phone's home page draws the same roster (its filter in place, its own New chat row) — not the old list.
    expect([pg.root.querySelectorAll(".hub-home-list .hub-side-rooms .v-inst").length, !!pg.root.querySelector(".hub-home-list .hub-side-filter input"),
      !!pg.root.querySelector(".hub-home-list .side-new"), pg.root.querySelector(".hub-home-list .hub-nav")]).toEqual([2, true, true, null]);
  });
  it("no conversation yet: the chats' home is the launcher with its one compact card (M-3190); the sidebar's list doesn't repeat it (zh-TW)", async () => {
    const pg = await hub({ lang: "zh-TW" });
    await until(() => pg.root.querySelector(".hub-home-pick .hub-launch-empty"));
    // Nothing to list: the launcher takes the page (a phone too: .is-launch) — the sidebar's list doesn't say it again there (Argon #19).
    expect([pg.root.querySelector("#sidebar .side-empty"), pg.root.querySelector(".hub-home")!.className,
      pg.root.querySelector(".hub-home-pick .hub-launch-title")!.textContent, pg.root.querySelector(".hub-home-pick .hub-launch-empty strong")!.textContent])
      .toEqual([null, "hub-home is-launch", "今天想找哪位 Agent？", "還沒有人直接分享 Agent 給你"]);
    await pg.unmount(); mounted.splice(0); pg.restore();
    // On the sharing pointer the sidebar's list says it, in one line.
    const other = await hub({ lang: "zh-TW", path: "/ui/hub/exposures" });
    await until(() => other.root.querySelector("#sidebar .side-empty"));
    expect(other.root.querySelector("#sidebar .side-empty")!.textContent).toBe("還沒有聊天");
  });
  it("the foot: Settings (M-4221: the Settings page, no popup) and the session row — Signed in, its menu naming the person first", async () => {
    const pg = await hub({ admin: true });
    await until(() => pg.root.querySelector(".side-foot .hub-session-row button"));
    const settings = pg.root.querySelector(".side-foot a.hub-settings-row") as any;
    expect([settings.querySelector(".grow")!.textContent, settings.getAttribute("href"), pg.root.querySelector(".side-foot .hub-session-row button .grow")!.textContent])
      .toEqual(["Settings", "/ui/hub?view=settings", "Signed in"]);
    expect([pg.root.querySelector(".side-foot .hub-prefs"), pg.root.querySelectorAll(".side-foot select").length]).toEqual([null, 0]);   // no popup: theme and language are on the page
    (pg.root.querySelector(".side-foot .hub-session-row button") as any).click(); await settle(5);
    // The person (name and sign-in name), then Sign out — the nav's own rows aren't repeated here (Argon #10).
    expect([...pg.root.querySelectorAll(".side-foot [role=menuitem]")].map((b: any) => b.textContent.trim())).toEqual(["Alex (alex)", "Sign out"]);
  });
});

describe("Argon's review of the Hub shell (cid-hub-ux-fixes)", () => {
  const qp = ["quick-pairing-v1"];
  it("#1/#5 (M-4221: Settings → Notifications): the security notices show there only — under its header, never pinned above Chats, the sharing pointer or Administration", async () => {
    for (const path of ["/ui/hub", "/ui/hub/exposures", "/ui/hub/admin"]) {
      const pg = await hub({ admin: true, features: qp, notices: [NOTICE], path });
      await until(() => pg.root.querySelector(".p-hub .panel-body"));
      await settle(20);
      expect(pg.root.querySelector(".hub-security-notices"), path).toBe(null);
      await pg.unmount(); mounted.splice(0); pg.restore();
    }
    const pg = await hub({ admin: true, features: qp, notices: [NOTICE], path: "/ui/hub?view=settings&section=notifications" });
    await until(() => pg.root.querySelector(".p-hub-settings .hub-security-notices"));
    const card = pg.root.querySelector(".hub-security-notices")!;
    expect([!!card.closest(".panel-body"), pg.root.querySelector(".p-hub-settings > header.panel-head h1")!.textContent, !!pg.root.querySelector(".p-hub-settings .hub-page-lead")])
      .toEqual([true, "Settings", true]);
  });
  it("#4: revoking a fleet from its notice asks first; No revokes nothing, Yes revokes", async () => {
    const asked: string[] = [];
    const answer = { yes: false };
    const pg = await hub({ admin: true, features: qp, notices: [NOTICE], path: "/ui/hub?view=settings&section=notifications" });
    // The harness answers confirmDialog through the page's confirm (tests/helpers/app-harness.ts): stand in for the person.
    const was = g.confirm; g.confirm = (m: string) => { asked.push(m); return answer.yes; };
    try {
      await until(() => pg.root.querySelector(".hub-security-notices .btn-danger"));
      (pg.root.querySelector(".hub-security-notices .btn-danger") as any).click();
      await settle(20);
      expect([asked.length, asked[0]?.includes("Olivia's laptop"), calls.filter((k) => k.startsWith("POST") && k.includes("revoke"))]).toEqual([1, true, []]);
      answer.yes = true;
      (pg.root.querySelector(".hub-security-notices .btn-danger") as any).click();
      await settle(20);
      expect(calls.filter((k) => k.startsWith("POST") && k.includes("revoke"))).toEqual(["POST /hub/v1/admin/fleets/f1/revoke"]);
    } finally { g.confirm = was; }
  });
  it("#7/#17: each page is named once — the panel header and the tab say the same name; no second title under it", async () => {
    const cases: Array<[string, string]> = [["/ui/hub", "Chats"], ["/ui/hub/exposures", "My agents"], ["/ui/hub/admin", "Administration"], ["/ui/hub?view=settings&section=notifications", "Settings"]];
    for (const [path, name] of cases) {
      const pg = await hub({ admin: true, features: qp, path });
      await until(() => pg.root.querySelector(".p-hub header.panel-head h1"));
      await settle(20);
      const h1 = pg.root.querySelector(".p-hub header.panel-head h1")!.textContent;
      const again = [...pg.root.querySelectorAll(".p-hub .s-page-head h2")].map((x: any) => x.textContent).filter((t) => t === h1);
      expect([h1, again, pg.document.title], path).toEqual([name, [], `${name} · AgEnD`]);
      await pg.unmount(); mounted.splice(0); pg.restore();
    }
  });
});


describe("directory notices in the current Hub shell", () => {
  it("a recipient with no group/admin role gets the Notices (Settings → Notifications) and history, without adding a stream", async () => {
    const pg = await hub({ features: ["directory-security-notices-v1"], path: "/ui/hub?view=settings&section=notifications" });
    expect(rows(pg)).not.toContain("Administration");
    await until(() => pg.root.querySelector(".p-hub-settings .hub-directory-notices"));
    expect(pg.root.querySelector(".p-hub-settings .hub-directory-notices")).toBeTruthy();
    expect(calls.filter(path => path === "GET /hub/v1/security-notices/directory")).toHaveLength(1);
    expect(calls.some(path => path.includes("/notices/events") || path === "GET /hub/v1/notices")).toBe(false);
  });
  it("welcome startup does not read directory history", async () => {
    await hub({ features: ["directory-security-notices-v1"] });
    expect(calls.some(path => path.includes("security-notices/directory"))).toBe(false);
  });
});

it("offers role notices only on the existing Notices destination, without a false pairing-empty message",async()=>{
 const pg=await hub({admin:true,features:["role-settings-v1","quick-pairing-v1"],path:"/ui/hub?view=settings&section=notifications"});await settle(15);
 expect(pg.root.querySelector('.p-hub-settings [data-hub-settings="notifications"].active')).toBeTruthy();expect(calls).toContain("GET /hub/v1/roles/notices");expect(pg.root.textContent).toContain("Administrator notices");expect(pg.root.textContent).not.toContain("No security notices");
});

// M-4221 (user 12-07): one Settings page, drawn as the Fleet's (p-settings: the section list, each section's head and cards).
describe("the Hub's Settings page (M-4221)", () => {
  const S = "/ui/hub?view=settings";
  const items = (pg: AppPage) => [...pg.root.querySelectorAll(".p-hub-settings .s-nav .seg-item")].map((a: any) => [a.getAttribute("data-hub-settings"), a.textContent]);
  it("a member: Look and Notifications; theme, language and text size are on Look, and nothing of Administration", async () => {
    const pg = await hub({ path: S });
    await until(() => pg.root.querySelector(".p-hub-settings #pref-theme"));
    expect(items(pg)).toEqual([["look", "Look"], ["notifications", "Notifications"]]);
    const root = pg.root.querySelector(".p-hub-settings")!;
    expect([root.className, root.getAttribute("data-view"), pg.root.querySelector(".p-hub-settings .s-nav-head")!.textContent, pg.root.querySelector(".p-hub-settings .s-page-head h2")!.textContent,
      pg.root.querySelector(".p-hub-settings .s-section-layout")!.getAttribute("data-section"), pg.document.title])
      .toEqual(["panel p-hub p-settings p-hub-settings", "index", "You", "Look", "look", "Settings · AgEnD"]);
    expect([!!pg.root.querySelector(".p-hub-settings #pref-theme"), !!pg.root.querySelector(".p-hub-settings #pref-lang"), pg.root.querySelectorAll(".p-hub-settings #pref-names").length]).toEqual([true, true, 0]);
    const size = pg.root.querySelector("#hub-pref-text-size") as any;
    expect([...size.querySelectorAll("option")].map((o: any) => o.value)).toEqual(["s", "m", "l"]);
    size.value = "l"; fire(size, "change"); await settle(5);
    const tools = await import("/assets/header-tools.js");
    expect([tools.textSizeStore.get().size, (pg.root.querySelector("#hub-pref-text-size") as any).value]).toEqual(["l", "l"]);
    tools.setTextSize("m");
    // The sidebar keeps navigation only; Settings is its foot's row, shown as the page that is open.
    expect(rows(pg)).toEqual(["Chats", "My agents", "Search"]);
    expect(pg.root.querySelector(".side-foot a.hub-settings-row")!.getAttribute("aria-current")).toBe("page");
    expect(pg.root.querySelector(".p-hub-settings")!.textContent).not.toContain("Administration");
  });
  it("an administrator sees the same sections — Administration stays in the sidebar, never a Settings section", async () => {
    const pg = await hub({ admin: true, features: ["quick-pairing-v1"], path: S });
    await until(() => pg.root.querySelector(".p-hub-settings .s-nav .seg-item"));
    expect(items(pg)).toEqual([["look", "Look"], ["notifications", "Notifications"]]);
    expect(rows(pg)).toEqual(["Chats", "My agents", "Administration", "Search"]);
  });
  it("rooms and email add Invitations and Email; a section opens on its own (a phone shows it with ← back to the list); zh-TW", async () => {
    const pg = await hub({ lang: "zh-TW", features: ["rooms-v1", "email-notifications-v1"], path: S });
    await until(() => pg.root.querySelectorAll(".p-hub-settings .s-nav .seg-item").length === 4);
    expect(items(pg)).toEqual([["look", "外觀"], ["notifications", "通知"], ["invitations", "邀請"], ["email", "電子郵件"]]);
    expect(pg.root.querySelector(".p-hub-settings .s-nav-head")!.textContent).toBe("你自己");
    (pg.root.querySelector('.p-hub-settings [data-hub-settings="email"]') as any).click();
    await until(() => pg.root.querySelector('.p-hub-settings .s-section-layout[data-section="email"]'));
    expect([pg.window.location.search, pg.root.querySelector(".p-hub-settings")!.getAttribute("data-view"), pg.root.querySelector(".p-hub-settings .s-page-head h2")!.textContent,
      pg.root.querySelector(".p-hub-settings .s-page-lead")!.textContent, pg.root.querySelector(".p-hub-settings .seg-item.active")!.getAttribute("aria-current")])
      .toEqual(["?view=settings&section=email", "section", "電子郵件", "選擇這個 Hub 要寄給你哪些電子郵件。", "page"]);
    await until(() => calls.includes("GET /hub/v1/me/email"));
    expect(calls).toContain("GET /hub/v1/me/email");
  });
  it("the old addresses lead to their sections; a section this Hub does not offer shows Look", async () => {
    for (const [old, section] of [["/ui/hub?view=email", "email"], ["/ui/hub?view=invitations", "invitations"]] as const) {
      const pg = await hub({ features: ["rooms-v1", "email-notifications-v1"], path: old });
      await until(() => pg.root.querySelector(`.p-hub-settings .s-section-layout[data-section="${section}"]`), 600);
      expect(pg.window.location.search, old).toBe(`?view=settings&section=${section}`);
      await pg.unmount(); mounted.splice(0); pg.restore();
    }
    const pg = await hub({ path: `${S}&section=email` });
    await until(() => pg.root.querySelector(".p-hub-settings .s-section-layout"));
    expect([pg.root.querySelector(".p-hub-settings .s-section-layout")!.getAttribute("data-section"), pg.root.querySelector(".p-hub-settings")!.getAttribute("data-view")]).toEqual(["look", "section"]);
  });
  it("the session menu holds the person and Sign out only: Email notifications moved to Settings", async () => {
    const pg = await hub({ features: ["email-notifications-v1"] });
    await until(() => pg.root.querySelector(".side-foot .hub-session-row button"));
    (pg.root.querySelector(".side-foot .hub-session-row button") as any).click(); await settle(5);
    expect([...pg.root.querySelectorAll(".side-foot [role=menuitem]")].map((b: any) => b.textContent.trim())).toEqual(["Alex (alex)", "Sign out"]);
  });
});
