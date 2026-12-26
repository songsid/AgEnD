/**
 * Fleet › Tasks visual de-noising, spatial layout upgrade, and shared status/priority icons.
 *  1. Shared 14px geometric StatusIcon and PriorityIcon (no inline styles; accessible role="img" + aria-label when labelled).
 *  2. Desktop board defaults to 4 active columns + collapsible Done rail (`done-collapsed` / `done-open`), persisted on device;
 *     moving a card via Alt+ArrowRight into a collapsed Done column auto-expands Done.
 *  3. Card detail: `.tp .tc-head:focus { outline: none; }` suppresses the focus ring while keeping programmatic focus on `.tc-head`;
 *     comments highlight visible `@dev-a` mentions via `mentionLabels` (not unknown `@unknown-bot`), resolve visible `#M-n` chips,
 *     and never falsely convert inline code or URLs.
 *  4. Icon sizes across `src/ui/fleet-task*.js` stick to the even scale (`12 / 14 / 16px`, zero `13px`), shared icon styles live
 *     in `app.css`, disabled controls never use `opacity`, and line-height bleed is explicitly reset on badges/pills/meta.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const UI = fileURLToPath(new URL("../src/ui", import.meta.url));
let p: AppPage;
let app: any, nav: any, fleet: any, common: any;
let handler: (path: string, method: string, body: any) => unknown = () => ({});
const fetchFake = async (path: string, o: any = {}) => {
  const out: any = await handler(path, o.method ?? "GET", o.body ? JSON.parse(o.body) : null);
  const status = out && typeof out === "object" && "__status" in out ? out.__status : 200;
  return { ok: status < 400, status, json: async () => out };
};

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const card = (over: Record<string, unknown>) => ({
  id: "M-1", uuid: String(over.id ?? "M-1"), kind: "main", projectId: 1, parentId: null, title: "A card", status: "open",
  assignee: "dev-a", dispatcher: { kind: "person", name: "operator" }, waitsForPerson: false, confirmer: null, priority: "normal",
  size: "M", needsReview: true, dependsOn: [], goal: "Ship clean UI", scope: "", acceptance: [], context: "", state: "",
  blockedReason: "", result: "", sort: 1, createdBy: "operator", version: 2, createdAt: ago(5), updatedAt: ago(1),
  startedAt: null, submittedAt: null, doneAt: null, progress: { total: 0, open: 0, claimed: 0, blocked: 0, review: 0, done: 0 },
  unmetDeps: [], commentCount: 0, newCommentCount: 0, lastComment: null, ...over,
});
const PROJECT = { id: 1, name: "Tasks Revamp", description: "UI polish", archived: false, sort: 1, createdAt: ago(20) };
const M1 = card({ id: "M-1", title: "De-noise board and card layout", status: "claimed", priority: "urgent", sort: 1 });
const M2 = card({ id: "M-2", title: "Fix mobile touch targets", status: "blocked", priority: "high", blockedReason: "Waiting on spec", sort: 2 });
const M3 = card({ id: "M-3", title: "Archive stale cards", status: "done", priority: "low", doneAt: ago(1), sort: 3 });
const M4 = card({ id: "M-4", title: "Confirm final polish", status: "review", priority: "normal", needsReview: false, sort: 4 });

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/fleet", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  app = await import("/assets/app-store.js");
  nav = await import("/assets/app-nav.js");
  fleet = await import("/ui/js/panel-fleet.js");
  common = await import("/ui/js/fleet-task-common.js");
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });

let mounts = 0;
beforeEach(async () => {
  await p.unmount();
  const ls = (globalThis as any).localStorage;
  for (const k of ["agend_tasks_project", "agend_tasks_display", "agend_tasks_filters", "agend_tasks_query", "agend_tasks_done_open"]) ls.removeItem(k);
  for (const k of ["publicLink", "linkMedia", "tier"]) delete (globalThis as any).document.body.dataset[k];
  (globalThis as any).history.replaceState(null, "", "/ui/fleet");
  handler = (path) => {
    if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [PROJECT], cards: [M1, M2, M3, M4], boardOff: [] };
    if (path === "/ui/tasks/cards/M-1") {
      return {
        card: M1, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true,
        comments: [{
          id: 1, author: "operator", authorKind: "person", kind: "comment",
          text: "Ping @dev-a (not @unknown-bot) to check #M-2 and #M-999; keep `#M-2`, `@dev-a` and https://example.com/#M-2 untouched.",
          at: ago(1),
        }],
        logs: [], history: [],
      };
    }
    if (path === "/ui/tasks/cards/M-2") {
      return { card: M2, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true, comments: [], logs: [], history: [] };
    }
    if (path === "/ui/tasks/cards/M-4/move") return { card: { ...M4, status: "done" }, notes: [] };
    return {};
  };
  app.applyStatus({ uptime: 1, instances: ["dev-a", "reviewer"].map((name) => ({ name, status: "running", state: "idle", execution_state: "idle" })) });
});

async function mount(display: Record<string, unknown> | null = null) {
  await p.unmount();
  (globalThis as any).localStorage.setItem("agend_tasks_project", "1");
  if (display) (globalThis as any).localStorage.setItem("agend_tasks_display", JSON.stringify(display));
  await p.mount(h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|vp-${++mounts}|en` }));
  await settle(8);
}
const q = (sel: string) => p.root.querySelector(sel);
const qa = (sel: string) => [...p.root.querySelectorAll(sel)] as any[];

describe("Tasks visual polish: shared icons, collapsible Done rail, comment refs, and CSS hygiene", () => {
  it("StatusIcon and PriorityIcon render crisp 14px SVGs with zero inline styles and proper a11y labels", async () => {
    await p.mount(h("div", {},
      ...["open", "claimed", "blocked", "review", "done", "cancelled"].map((s) => h(common.StatusIcon, { status: s })),
      h(common.PriorityIcon, { priority: "urgent", title: "Urgent", label: "Urgent" }),
      h(common.PriorityIcon, { priority: "high" }),
      h(common.PriorityIcon, { priority: "normal" }),
      h(common.PriorityIcon, { priority: "low" }),
    ));
    await settle(2);
    const stIcons = qa("svg.tb-st-ico");
    expect(stIcons.map((el) => el.getAttribute("width"))).toEqual(["14", "14", "14", "14", "14", "14"]);
    expect(stIcons.every((el) => el.getAttribute("style") === null)).toBe(true);
    const prIcons = qa(".tb-prio-ico");
    expect(prIcons.map((el) => el.className)).toEqual(["tb-prio-ico p-urgent", "tb-prio-ico p-high", "tb-prio-ico p-normal", "tb-prio-ico p-low"]);
    expect(prIcons.every((el) => el.getAttribute("style") === null && el.querySelector("svg")?.getAttribute("width") === "14")).toBe(true);
    // Labelled PriorityIcon exposes role="img" + aria-label; decorative instances stay aria-hidden.
    expect(prIcons[0].getAttribute("role")).toBe("img");
    expect(prIcons[0].getAttribute("aria-label")).toBe("Urgent");
    expect(prIcons[0].getAttribute("aria-hidden")).toBeNull();
    expect(prIcons[1].getAttribute("role")).toBeNull();
    expect(prIcons[1].getAttribute("aria-hidden")).toBe("true");
  });

  it("desktop board starts with the Done rail collapsed, persists toggle, and auto-expands Done on Alt+ArrowRight from Review", async () => {
    await mount();
    expect(q(".tb-columns").className).toBe("tb-columns done-collapsed");
    expect(q(".tb-done-rail")).toBeTruthy();
    expect(q(".tb-done-rail .tb-done-rail-cnt").textContent).toBe("1");
    // Board tiles expose accessible 14px priority icon instead of fat colored pills.
    const tilePrio = q('[data-tile="M-1"] .tb-prio-ico.p-urgent');
    expect(tilePrio).toBeTruthy();
    expect(tilePrio.getAttribute("role")).toBe("img");
    expect(tilePrio.getAttribute("aria-label")).toBe("Urgent");
    expect(q('[data-tile="M-1"] .tb-tag.p-urgent')).toBeNull();
    // Click rail to expand Done column.
    fire(q(".tb-done-rail"), "click");
    await settle(4);
    expect(q(".tb-columns").className).toBe("tb-columns done-open");
    expect((globalThis as any).localStorage.getItem("agend_tasks_done_open")).toBe("1");
    // Click collapse button in Done column head to fold back.
    fire(q(".tb-done-collapse"), "click");
    await settle(4);
    expect(q(".tb-columns").className).toBe("tb-columns done-collapsed");
    expect((globalThis as any).localStorage.getItem("agend_tasks_done_open")).toBe("0");
    // Moving a card from Review into the collapsed Done column via Alt+ArrowRight auto-expands Done so focus is not lost.
    fire(q('[data-tile="M-4"] .tb-tile-title'), "keydown", { key: "ArrowRight", altKey: true, cancelable: true });
    await settle(6);
    expect(q(".tb-columns").className).toBe("tb-columns done-open");
  });

  it("list view renders unified 14px status and priority icons on every row", async () => {
    await mount({ view: "list" });
    expect(qa(".tb-row .tb-st-ico").length).toBe(4);
    expect(qa(".tb-row .tb-row-prio .tb-prio-ico").length).toBe(4);
    expect(q('[data-row="M-1"] .tb-row-prio .tb-prio-ico.p-urgent')).toBeTruthy();
  });

  it("comments highlight hyphenated @dev-a via mentionLabels (leaving @unknown-bot, inline code, and URLs untouched) and link visible #M-n chips", async () => {
    await mount();
    fire(q('[data-tile="M-1"] .tb-tile-title'), "click");
    await settle(10);
    const body = q(".tl-comment .tl-body");
    // Only visible fleet instance @dev-a becomes a .mention (hyphenated names bypass TG_MENTION_RE and prove mentionLabels is active).
    const mentions = [...body.querySelectorAll(".mention")].map((el: any) => el.textContent);
    expect(mentions).toEqual(["@dev-a"]);
    expect(body.textContent).toContain("@unknown-bot");
    // Inline code `#M-2` and `@dev-a` stay plain <code> nodes.
    const codes = [...body.querySelectorAll("code")].map((el: any) => el.textContent);
    expect(codes).toEqual(["#M-2", "@dev-a"]);
    // URL https://example.com/#M-2 stays a normal external link, never converted into a task-ref chip.
    const extLinks = [...body.querySelectorAll('a:not(.task-ref)')].map((el: any) => el.getAttribute("href"));
    expect(extLinks).toEqual(["https://example.com/#M-2"]);
    // Visible board card #M-2 becomes a clickable task-ref chip (exactly once); unknown #M-999 stays plain text.
    const refs = [...body.querySelectorAll("a.task-ref")];
    expect(refs.map((el: any) => el.getAttribute("data-task-ref"))).toEqual(["M-2"]);
    expect(body.textContent).toContain("#M-999");
    // Clicking the #M-2 chip opens M-2 in-app.
    fire(refs[0], "click");
    await settle(10);
    expect(q(".tp").getAttribute("data-card")).toBe("M-2");
  });

  it("read-only public link hides edit controls and never leaks hidden agents or cards", async () => {
    (globalThis as any).document.body.dataset.publicLink = "1";
    app.applyStatus({ uptime: 1, instances: [] });
    handler = (path) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [PROJECT], cards: [M1], boardOff: [] };
      if (path === "/ui/tasks/cards/M-1") {
        return {
          card: M1, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true,
          comments: [{ id: 1, author: "dev-a", authorKind: "instance", kind: "comment", text: "See @dev-a and #M-2 private card", at: ago(1) }],
          logs: [], history: [],
        };
      }
      return {};
    };
    await mount();
    fire(q('[data-tile="M-1"] .tb-tile-title'), "click");
    await settle(10);
    expect(q(".tc-md-edit")).toBeNull();
    expect(q(".tp-add")).toBeNull();
    expect(q(".tc-quick-add")).toBeNull();
    expect(q(".tc-composer")).toBeNull();
    expect(q('.tl-comment .mention'), "hidden agent @dev-a is not highlighted over public link").toBeNull();
    expect(q('.tl-comment a.task-ref[data-task-ref="M-2"]'), "hidden card #M-2 is not resolved over public link").toBeNull();
  });

  it("CSS & icon hygiene: no 13px icons in fleet-task*.js, shared icon styles in app.css, scoped focus rule, no disabled opacity or dead dot rule", () => {
    const taskFiles = readdirSync(UI).filter((f) => f.startsWith("fleet-task") && f.endsWith(".js"));
    expect(taskFiles.length).toBeGreaterThan(10);
    for (const f of taskFiles) {
      const src = readFileSync(join(UI, f), "utf8");
      expect(src, `${f} should not use odd 13px icons`).not.toMatch(/size=\$\{13\}/);
    }
    const appCss = readFileSync(join(UI, "shared", "app.css"), "utf8");
    const boardCss = readFileSync(join(UI, "shared", "task-board.css"), "utf8");
    // Shared status/priority icon CSS lives in app.css so any view importing fleet-task-common.js draws them.
    expect(appCss).toContain(".tb-st-ico .tb-st-ring");
    expect(appCss).toContain(".tb-prio-ico.p-urgent");
    // Focus outline suppression is scoped strictly to the card page (.tp .tc-head:focus), not global .tc-head.
    expect(appCss).toContain(".tp .tc-head:focus { outline: none; }");
    expect(appCss).not.toMatch(/(^|\n)\.tc-head:focus\b/);
    // No opacity on disabled controls; dead phone status-seg .tb-dot rule removed.
    expect(appCss).not.toMatch(/\.tb-select:disabled[^{]*\{[^}]*opacity:/);
    expect(boardCss).not.toMatch(/\.tb-scroll-btn\[aria-disabled="true"\][^{]*\{[^}]*opacity:/);
    expect(boardCss).not.toContain(".tb-status-seg .tb-seg-btn.is-empty:not(.active) .tb-dot");
    // Line-height reset on badges/pills/meta to prevent 24px bleed from .p-fleet .panel-body.
    expect(appCss).toMatch(/\.tb-pill, \.tb-tag, \.tb-flag \{[^}]*line-height: var\(--lh-xs\)/);
    expect(boardCss).toMatch(/\.tr-mark, \.tr-state \{[^}]*line-height: var\(--lh-xs\)/);
  });
});
