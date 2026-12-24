/**
 * #2299: the task board's looks, after the #2246 acceptance run (shots before and after are on the PR).
 *  1. A 0 % project's bar never looks full: only done work fills it (the percentage); what is blocked or waiting is
 *     named by the card's chips.
 *  2. The waiting row: the pill and the card's number and title in one line (.tb-wait-main), the reason under the title,
 *     the assignee and buttons together after them (.tb-wait-actions).
 *  3. Over the public link a card's details are text, not disabled controls that look usable.
 *  4. The toasts are a manual popover (the top layer: an open dialog's backdrop does not dim them), shown when there is one.
 *  5. The CSS: five columns fit beside the sidebar from 1280 px; a phone's gutter 16 px and header targets 44 px; the
 *     board's toasts above the tabs on a phone (not over its title and search), older confirmations giving way to two
 *     newer toasts (an error never hidden); the actions' buttons wide.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let p: AppPage;
let app: any, nav: any, fleet: any, toastMod: any;
let handler: (path: string) => unknown = () => ({});
const fetchFake = async (path: string) => { const body: any = await handler(path); return { ok: true, status: 200, json: async () => body }; };
const CSS = readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "app.css"), "utf8");

const PROJECT = { id: 1, name: "Leaderboard", description: "", archived: false, sort: 1, createdAt: "2026-10-20T00:00:00.000Z" };
const card = (over: Record<string, unknown>) => ({ id: "M-1", uuid: "u1", kind: "main", projectId: 1, parentId: null, title: "Serve the weekly leaderboard", status: "blocked",
  assignee: "alpha", dispatcher: { kind: "person", name: "Ann" }, waitsForPerson: true, confirmer: null, priority: "high", size: "M", needsReview: true, dependsOn: [], goal: "", scope: "", acceptance: [], context: "", state: "",
  blockedReason: "Which scores count: ranked games only?", result: "", sort: 1, createdBy: "Ann", version: 3, createdAt: "2026-10-20T00:00:00.000Z",
  updatedAt: "2026-10-20T00:00:00.000Z", startedAt: null, submittedAt: null, doneAt: null, progress: { total: 0, open: 0, claimed: 0, blocked: 0, review: 0, done: 0 },
  unmetDeps: [], commentCount: 0, newCommentCount: 0, lastComment: null, ...over });
const BLOCKED = card({});
const STATS = { 1: { mains: 1, waiting: 0, blocked: 1, percent: 0, units: { total: 1, open: 0, claimed: 0, blocked: 1, review: 0, done: 0 }, lastActivity: "2026-10-20T00:00:00.000Z" } };

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/fleet", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  app = await import("/assets/app-store.js");
  nav = await import("/assets/app-nav.js");
  fleet = await import("/ui/js/panel-fleet.js");
  toastMod = await import("/assets/ui-toast.js");
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => {
  await p.unmount();
  (globalThis as any).localStorage.removeItem("agend_tasks_project");
  for (const k of ["publicLink", "linkMedia", "tier"]) delete (globalThis as any).document.body.dataset[k];
  handler = (path) => path === "/ui/tasks/board" ? { rev: 1, projects: [PROJECT], cards: [BLOCKED], stats: STATS } : path.startsWith("/ui/tasks/cards/") ? { card: BLOCKED, parent: null, children: [], comments: [], logs: [], history: [] } : {};
  app.applyStatus({ uptime: 1, instances: [{ name: "alpha", status: "running", state: "idle", execution_state: "idle" }] });
});
const mount = async (key: string) => { await p.mount(h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|${key}|en` })); await settle(8); };

describe("#2299 the task board's looks", () => {
  it("1. a project at 0 % with its only card blocked: the bar is the empty track — the chips say blocked", async () => {
    await mount("bar");
    expect([...p.root.querySelectorAll(".tb-project .tb-bar rect")].map((r: any) => r.getAttribute("class"))).toEqual(["tb-bar-track"]);
    expect(p.root.querySelector(".tb-project .tb-pct").textContent).toBe("0%");
    expect(p.root.querySelector(".tb-project .tb-flag.st-blocked")).toBeTruthy();
  });
  it("1b. done fills the bar as far as the percentage", async () => {
    handler = (path) => path === "/ui/tasks/board" ? { rev: 1, projects: [PROJECT], cards: [BLOCKED],
      stats: { 1: { ...STATS[1], percent: 50, units: { total: 4, open: 0, claimed: 1, blocked: 0, review: 1, done: 2 } } } } : {};
    await mount("half");
    expect([...p.root.querySelectorAll(".tb-project .tb-bar rect")].map((r: any) => `${r.getAttribute("class")}:${r.getAttribute("width")}`)).toEqual(["tb-bar-track:100", "tb-seg st-done:50"]);
  });

  it("2. the waiting card at Home: badge, number, project, assignee, title, quote and inline reply", async () => {
    await mount("wait");
    const row = p.root.querySelector('[data-wait="M-1"]');
    expect(row).toBeTruthy();
    expect(row.querySelector(".cmd-ask-badge.is-q")).toBeTruthy();
    expect(row.querySelector(".tb-code").textContent).toBe("M-1");
    expect(row.querySelector(".cmd-ask-project").textContent).toBe("Leaderboard");
    expect(row.querySelector(".cmd-ask-from").textContent).toContain("alpha");
    expect(row.querySelector(".cmd-ask-title").textContent).toBe(BLOCKED.title);
    expect(row.querySelector(".cmd-ask-quote").textContent).toBe(BLOCKED.blockedReason);
    expect(row.querySelector(".cmd-ask-reply input")).toBeTruthy();
    expect(row.querySelector(".cmd-ask-reply .btn-primary")).toBeTruthy();
  });

  // M-3278 (decision 7933bf90): the public link's admin edits the card as here.
  it("3. over the public link an admin session edits the card's project, priority, size and review as here (M-3278)", async () => {
    (globalThis as any).document.body.dataset.publicLink = "1";
    (globalThis as any).document.body.dataset.linkMedia = "1";   // an admin session over the link
    await mount("public");
    fire(p.root.querySelector(".tb-project-open"), "click");
    await settle(8);
    fire(p.root.querySelector(".tb-tile-title"), "click");
    await settle(8);
    const meta = p.root.querySelector(".tp-side");   // the properties are three groups (the switch is in the last)
    expect(meta, "the card is open as a page").toBeTruthy();
    expect(meta.querySelectorAll("button.tp-chip").length, "the properties are chips that open menus").toBeGreaterThan(0);
    expect(meta.querySelectorAll("input[type=checkbox]").length).toBeGreaterThan(0);
  });

  it("4. the toasts are a manual popover, shown while there is one (into the top layer, above a dialog's backdrop)", async () => {
    await p.mount(h(toastMod.Toasts, {}));
    await settle(2);
    const box = p.root.querySelector(".toasts");
    expect(box.getAttribute("popover")).toBe("manual");
    let shown = 0, hidden = 0, open = false;
    box.showPopover = () => { shown++; open = true; }; box.hidePopover = () => { hidden++; open = false; }; box.matches = (s: string) => s === ":popover-open" ? open : false;
    toastMod.toast("one"); await settle(2);
    expect([shown, open]).toEqual([1, true]);
    toastMod.toast("two"); await settle(2);
    expect([shown, hidden, open], "shown again on a new toast: above a dialog opened meanwhile").toEqual([2, 1, true]);
  });

  it("5. the CSS: columns fit from 1280 px, a phone's gutter and targets, the board's toasts above the tabs, two at most", () => {
    // Columns are 272–360 px however many there are (the number is not fixed); more than fit scroll sideways.
    expect(CSS).toMatch(/\.tb-columns \{ display: grid; grid-auto-flow: column; grid-auto-columns: minmax\(272px, 360px\)/);
    expect(CSS).not.toMatch(/\.tb-columns \{[^}]*repeat\(5/);
    const phone = CSS.slice(CSS.indexOf("@media (max-width: 899px)"));
    expect(CSS).toMatch(/\n  \.col \{ padding: var\(--s-3\) var\(--s-4\) var\(--s-8\); \}/);
    expect(CSS).toMatch(/\.panel-head \.icon-btn \{ min-width: var\(--tap\); min-height: var\(--tap\); \}/);
    expect(CSS).toMatch(/\.shell:has\(\.tb-home, \.tb-board-page\) \.toasts > \.toast\.ok:nth-last-child\(n\+3\) \{ display: none; \}/);
    expect(CSS, "not every phone page: the board's own rule").not.toMatch(/\n  \.toasts > \.toast:nth-last-child/);
    expect(CSS).toMatch(/\.shell:has\(\.tb-home, \.tb-board-page\):not\(:has\(dialog\[open\]\)\) \.toasts \{ top: auto; bottom: calc\(56px/);
    expect(CSS).toMatch(/\.tb-wait-actions \.btn \{ min-width: 88px; padding: 0 var\(--s-4\); \}/);
    expect(CSS).toMatch(/:where\(\.toasts\) \{ inset: auto; margin: 0; padding: 0; border: 0; background: none;/);
    expect(phone.length).toBeGreaterThan(0);
  });
});
