/**
 * M-4129: Administration's layout polish — same design, one set of pages.
 *   - Every admin tab's column (and the directory page) carries .hub-admin-col, the scope of the polish rules in hub-owner.css;
 *     Roles and Email sit in .s-section-layout like This Hub and Manage, so their cards take the Settings card treatment.
 *   - The tab row shows the current tab again once hub-owner.css has loaded: before it loads the row cannot scroll, and a
 *     phone opened on a far tab (Email) kept the current tab off the edge.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let panel: any, clients: any, words: any; const pages: AppPage[] = [];
const until = async (fn: () => unknown) => { for (let i = 0; i < 100 && !fn(); i++) await settle(5); expect(fn()).toBeTruthy(); };
beforeAll(async () => { const p = page(); panel = await import("/ui/js/panel-hub.js"); clients = await import("/ui/js/hub-client.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } panel.resetHubSession(); clients.setHubClient(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function admin(view: string) {
  const p = page({ url: `https://hub.example.test/ui/hub/admin?view=${view}`, storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en");
  const session = { ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: true, csrf: "c", features: ["admin-dashboard-v1"] };
  const c = { stub: false, web: true, onSignedOut: () => () => {}, session: vi.fn(async () => session), rooms: async () => ({ ok: true, rooms: [] }), catalog: async () => ({ ok: true, askable: [] }),
    adminOverview: vi.fn(async () => ({ ok: true, fleets: [], pairings: [] })), adminDashboard: vi.fn(async () => ({ ok: false, status: 503 })) };
  clients.setHubClient(c);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })));
  await p.mount(h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } })); await settle(30);
  return p;
}

describe("M-4129 Administration's columns", () => {
  it("Overview, Manage and This Hub draw their column as .hub-admin-col", async () => {
    for (const [view, inner] of [["overview", ".hub-admin-ov-col"], ["manage", ".hub-admin"], ["this-hub", ".s-section-layout"]]) {
      const p = await admin(view);
      await until(() => p.root.querySelector(`.col.hub-owner ${inner}, .col.hub-owner${inner}`));
      const col = p.root.querySelector(".col.hub-owner");
      expect([view, col?.classList.contains("hub-admin-col")]).toEqual([view, true]);
      await p.unmount(); p.restore(); pages.splice(pages.indexOf(p), 1); panel.resetHubSession();
    }
  });

  it("Teams, Roles, This Hub (with Email, S-297) and the directory page are scoped too; Roles and This Hub sit in .s-section-layout", () => {
    const src = readFileSync(join(process.cwd(), "src/ui/panel-hub.js"), "utf8");
    expect(src).toContain('if (current === "this-hub") return html`${bar}${directory && view === "directory" ? html`<${LazyDirectory} session=${s} />` : html`<div class="col hub-owner hub-admin-col"><div class="s-section-layout">');
    expect(src).toContain('return html`${bar}${top}<div class="col hub-owner hub-admin-col"><div class="s-section-layout"><${LazyRoomPart} load=${() => import("./hub-roles.js")}');
    expect(src).toContain('if (current === "teams") return html`${bar}<div class="col hub-owner hub-admin-col"><h2');
    expect(src).not.toMatch(/\$\{bar\}<div class="col hub-owner">/);
    const dir = readFileSync(join(process.cwd(), "src/ui/hub-directory-editor.js"), "utf8");
    expect(dir).toContain('return html`<div class="col hub-owner hub-admin-col"><a class="hub-crumb" href="/ui/hub/admin">');
  });
});

describe("M-4129 the tab row", () => {
  it("shows the current tab again when hub-owner.css finishes loading", async () => {
    const p = await admin("this-hub");
    await until(() => p.root.querySelector('.hub-admin-tab[aria-current="page"]'));
    const link = p.document.querySelector('link[data-hub-owner-css="1"]') as any;
    expect(link).toBeTruthy();
    const current = p.root.querySelector('.hub-admin-tab[aria-current="page"]') as any;
    const shown = vi.fn();
    current.scrollIntoView = shown;
    fire(link, "load");
    expect(shown).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });
});

describe("M-4129 round 2 markup (class and attribute only)", () => {
  it("All rooms: each count, manager, time and state cell carries its column's name for the phone's stacked rows", () => {
    const src = readFileSync(join(process.cwd(), "src/ui/hub-admin-rooms.js"), "utf8");
    for (const label of ['data-label=${ha("colPeople")}', 'data-label=${ha("colAgents")}', 'data-label=${hroom("roomManager")}', 'data-label=${ha("colLast")}', 'data-label=${ha("colState")}'])
      expect(src).toContain(label);
  });
  it("Personal Agent: the search box, 搜尋 and the paste list share one row", () => {
    const src = readFileSync(join(process.cwd(), "src/ui/hub-personal-agent.js"), "utf8");
    const row = src.indexOf('<div class="hub-step-form hub-personal-find">'), find = src.indexOf('${hp("find")}</button>'), paste = src.indexOf("<${PeoplePaste}"), end = src.indexOf(":null}</div>", paste);
    expect(row).toBeGreaterThan(0);
    expect(row < find && find < paste && paste < end).toBe(true);
  });
});

describe("M-4129 stylesheet", () => {
  const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-owner.css"), "utf8");
  it("the polish rules are there, scoped to Administration", () => {
    for (const rule of [
      ".hub-admin-tabs-wrap { padding-inline: 0; margin-bottom: var(--s-4); }",
      ".hub-admin-col .hub-ov { padding-top: 0; }",
      ":where(.hub-admin-col) .btn:not(.btn-block) { width: fit-content; max-width: 100%; }",
      ".hub-admin-col .hub-admin-rooms > section { padding: 20px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }",
      ".hub-admin-col .card h4 { margin: 0; }",
      ".hub-admin-col .hub-admin-rooms-table td[data-label]::before { content: attr(data-label); color: var(--text-2); margin-inline-end: var(--s-2); }",
      ".hub-admin-col .card label.check:has(> .s-ui-toggle:first-child) { flex-direction: row-reverse; justify-content: space-between; align-self: stretch; width: 100%; }",
      ".hub-admin-col .card .empty { padding: var(--s-3) 0; }",
      // hub-teams.css / hub-ai-apps.css load after this sheet: the desktop size needs their own two classes plus the scope.
      ".hub-admin-col :is(.hub-teams .hub-team-button, .hub-ai-apps .hub-app-button) { min-height: 36px; min-width: 0; }",
      ".hub-admin-col .card > form > .row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }",
    ]) expect(css).toContain(rule);
    // Desktop sizes use the app's one desk query (M-3254): it includes a pointer of none, which a headless browser reports.
    const desk = "@media (min-width: 900px) and (pointer: fine), (min-width: 900px) and (pointer: none), (min-width: 900px) and (min-height: 501px), (min-width: 1024px) {";
    expect(css.split(desk).length - 1).toBeGreaterThanOrEqual(4);
    expect(css).not.toContain("(not (pointer: coarse))");
    // A touch tablet matches the desk query too: the touch block comes after every desk block and gives back the fingertip size.
    const touch = css.lastIndexOf("@media (max-width: 899px), (pointer: coarse) {");
    expect(touch).toBeGreaterThan(css.lastIndexOf(desk));
    expect(css.slice(touch)).toContain(".hub-admin-col :is(.hub-teams .hub-team-button, .hub-ai-apps .hub-app-button) { min-height: var(--tap); min-width: var(--tap); }");
    expect(css.slice(touch)).toContain(".hub-admin-col .hub-personal-find > .btn { min-height: var(--tap); margin-bottom: 0; }");
    // One button size on these pages: a small button is drawn full size; a desktop gives it the full height too.
    expect(css).toContain(".hub-admin-col .btn-sm { padding: 0 var(--s-4); font-size: var(--fs-sm); }");
  });
  it("the tab row's gap is set after the tab row's own rules, so it wins over the phone padding", () => {
    expect(css.lastIndexOf(".hub-admin-tabs-wrap { padding-inline: 0;")).toBeGreaterThan(css.indexOf(".hub-admin-tabs-wrap { padding: var(--s-2) var(--s-4) 0; }"));
  });
});
