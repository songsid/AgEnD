/** S-1535: every Hub administrator is told once, at the top of Administration, that the audit log has a record of its own now. */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { scrollFrame } from "./helpers/scroll-frame.js";
import { fire } from "./helpers/mini-dom.js";
import { offences } from "./helpers/hub-vocabulary.js";

let panel: any, clients: any, words: any, roles: any, nav: any;
const pages: AppPage[] = [];
beforeAll(async () => {
  const p = page();
  panel = await import("/ui/js/panel-hub.js"); clients = await import("/ui/js/hub-client.js"); words = await import("/assets/app-i18n.js"); roles = await import("/ui/js/hub-roles.js"); nav = await import("/assets/app-nav.js"); await import("/ui/js/hub-audit-notice.js");
  p.restore();
});
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } panel.resetHubSession(); clients.setHubClient(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const until = async (fn: () => unknown) => { for (let i = 0; i < 100 && !fn(); i++) await settle(5); expect(fn()).toBeTruthy(); };
const no = async () => ({ ok: false, status: 503, code: "unavailable" });

async function admin(o: { lang?: string; admin?: boolean; roles?: boolean; started?: object; view?: object; seen?: () => Promise<object> } = {}) {
  const lang = o.lang ?? "en", p = page({ url: "https://hub.example.test/ui/hub/admin?view=people", storage: { agend_lang: lang } }); pages.push(p); words.setLang(lang);
  const session = { ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: o.admin !== false, csrf: "c", features: ["group-policy-v1", "role-settings-v1"], ...(o.admin === false ? { management: ["fleets.manage", "audit.view"] } : {}) };
  const c: any = { stub: false, web: true, onSignedOut: () => () => {}, session: async () => session, rooms: async () => ({ ok: true, rooms: [] }), catalog: async () => ({ ok: true, askable: [] }), roomsLive: () => false,
    adminOverview: async () => ({ ok: true, fleets: [], pairings: [], permissions: ["fleets.manage"] }), thisHubV1: true, thisHub: no, sessionLimits: no, groupPolicyV1: true, groupPolicy: no, roleSettingsV1: o.roles !== false, roles: vi.fn(o.view ? async () => ({ ok: true, view: o.view }) : no), roleAudit: async () => ({ ok: true, rows: [], nextCursor: null }),
    auditRecordNotices: vi.fn(async () => ({ ok: true, notices: [], ...(o.started ? { started: o.started } : {}) })), auditRecordNoticeSeen: vi.fn(o.seen ?? (async () => ({ ok: true }))) };
  clients.setHubClient(c); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ ok: false, code: "unavailable" }) })));
  const scrolled: string[] = [], proto = (p.window as any).HTMLElement?.prototype ?? Object.getPrototypeOf(p.document.createElement("section"));
  proto.scrollIntoView = function () { scrolled.push(this.className); };
  nav.startRouter((globalThis as any).window ?? globalThis);   // as the app shell does at boot
  await p.mount(h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } })); await settle(40);
  const box = () => p.root.querySelector(".hub-audit-started") as any, button = (label: string) => [...(box()?.querySelectorAll("button") ?? [])].find((b: any) => b.textContent.trim() === label) as any;
  return { p, c, scrolled, box, button, tab: () => (p.root.querySelector('.hub-admin-tab[aria-current="page"]') as any)?.textContent };
}

it.each([["en", "The audit log now keeps more", "Got it", "never holds what anyone wrote"], ["zh-TW", "稽核紀錄現在會保留更多內容", "知道了", "不包含任何人寫的內容"]])("says what is kept, who sees it and how to turn it off, until it is put away (%s)", async (lang, title, gotIt, never) => {
  const a = await admin({ lang, started: { id: 7 } }); await until(a.box);
  const text = a.box().textContent; for (const part of [title, never, "90", "AGEND_HUB_AUDIT_RECORDER=0", "~/.agend/.env", lang === "en" ? "View audit log" : "查看稽核紀錄"]) expect(text).toContain(part);
  expect(text).not.toContain("`"); expect([...a.box().querySelectorAll("code")].map((e: any) => e.textContent).sort()).toEqual(["AGEND_HUB_AUDIT_RECORDER=0", "~/.agend/.env"]);
  expect(offences(text)).toEqual([]);
  fire(a.button(gotIt), "click"); await until(() => !a.box()); expect(a.c.auditRecordNoticeSeen.mock.calls).toEqual([[7]]);
});
it("stays on every tab, and isn't asked for again on the next one", async () => {
  const a = await admin({ started: { id: 7 } }); await until(a.box);
  const other = [...a.p.root.querySelectorAll(".hub-admin-tab")].find((e: any) => e.textContent === "This Hub"); fire(other as any, "click"); await until(() => a.tab() === "This Hub");
  expect(a.box()).toBeTruthy(); expect(a.c.auditRecordNotices).toHaveBeenCalledTimes(1);
});
it("stays when it couldn't be put away", async () => {
  const a = await admin({ started: { id: 7 }, seen: async () => ({ ok: false, code: "unavailable" }) }); await until(a.box);
  fire(a.button("Got it"), "click"); await settle(20); expect(a.box()).toBeTruthy(); expect(a.button("Got it").disabled).toBeFalsy();
});
it("says nothing without a notice", async () => {
  const none = await admin(); await until(() => none.c.auditRecordNotices.mock.calls.length); await settle(20); expect(none.box()).toBeFalsy();
});
it("somebody who isn't a Hub administrator never asks", async () => {
  const manager = await admin({ admin: false, started: { id: 7 } }); await settle(40); expect(manager.box()).toBeFalsy(); expect(manager.c.auditRecordNotices).not.toHaveBeenCalled();
});
it.each([["short", 900], ["long", 4_000]])("opens the audit log and brings it to the top, each time it is pressed, and the top bar stays (a %s list)", async (_, content) => {
  const me = { realm: "corp", objectId: "a" }, view = { policy: null, permissions: [], root: me, actor: me, management: ["hub.admin", "audit.view"], personLabels: [], rootSelfUsed: true };
  const a = await admin({ started: { id: 7 }, view }); await until(a.box); fire(a.button("Open audit log"), "click");
  await until(() => a.tab() === "Permissions" && a.c.roles.mock.calls.length); expect(a.p.window.location.search).toBe("?view=audit"); expect(a.box()).toBeTruthy();
  await until(() => a.p.document.querySelector('[data-hub-roles-css="1"]')); fire(a.p.document.querySelector('[data-hub-roles-css="1"]')!, "load");
  await until(() => a.p.root.querySelector(".hub-role-top")); const page = scrollFrame(a.p, ".hub-role-top", { place: 700, content }), there = Math.min(700 - 16, content - 792);
  await until(() => page.body.scrollTop === there);
  fire(a.p.document as any, "wheel"); page.body.scrollTop = 0; fire(a.button("Open audit log"), "click"); await until(() => page.body.scrollTop === there);
  expect(a.scrolled, "only the page's body moves").not.toContain("hub-role-top");
});
it("has no button for the audit log on a Hub without that page", async () => {
  const without = await admin({ roles: false, started: { id: 7 } }); await until(without.box); expect(without.button("Open audit log")).toBeFalsy(); expect(without.button("Got it")).toBeTruthy();
});
it("the roles page starts on the audit log when asked, and goes back to it when asked again", async () => {
  const p = page({ url: "https://hub.example.test/ui/hub/admin?view=audit", storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en");
  const me = { realm: "corp", objectId: "a" }, view = { policy: { roles: [], assignments: [], denies: [], rolesActive: true, state: "enabled", realm: "corp", generation: "g", revision: 1 }, permissions: [], root: me, actor: me, management: ["hub.admin", "roles.assign", "audit.view"], personLabels: [], rootSelfUsed: true };
  const client = { roles: async () => ({ ok: true, view }), roleAudit: async () => ({ ok: true, rows: [], nextCursor: null }) };
  const on = () => (p.root.querySelector('[role=tab][aria-selected="true"]') as any)?.textContent;
  await p.mount(h(roles.HubRoles, { client, start: "audit:1" })); await settle(15); fire(p.document.querySelector('[data-hub-roles-css="1"]')!, "load"); await until(on); expect(on()).toBe("Audit log");
  fire([...p.root.querySelectorAll("[role=tab]")].find((e: any) => e.textContent === "People") as any, "click"); await until(() => on() === "People");
  await p.mount(h(roles.HubRoles, { client, start: "audit:2" })); await until(() => on() === "Audit log");
});
