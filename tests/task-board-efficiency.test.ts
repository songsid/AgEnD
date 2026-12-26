/**
 * Fleet › Tasks efficiency features:
 *  1. Saved Views (built-in presets + custom named views stored in webPrefs, supporting board/list/command).
 *  2. Global keyboard shortcuts (C, /, V, J/K, Enter, [/], ?) with strict IME, editable-focus, modifier,
 *     open-dialog/menu, and read-only isolation.
 *  3. List multi-select batch operations (status, assignee, priority, move project, cancel) enforcing
 *     existing server rules (person_confirms_main, derived_move, sub_project, optimistic-lock version)
 *     with clear succeeded/failed reporting and strict read-only/guest hiding.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { WebPrefsStore, OPERATOR } from "../src/web-prefs.js";
import { Scheduler, DEFAULT_SCHEDULER_CONFIG } from "../src/scheduler/index.js";

let p: AppPage;
let app: any, nav: any, fleet: any, i18n: any, prefsMod: any;
let savedViewsMod: any, shortcutsMod: any, batchMod: any;
let hostPrefs: Record<string, unknown> = {};
let hostPrefsRev = 1;
const requests: Array<{ path: string; method: string; body: any }> = [];
let handler: (path: string, method: string, body: any) => unknown = () => ({});

const fetchFake = async (path: string, o: any = {}) => {
  const method = o.method ?? "GET";
  const body = o.body ? JSON.parse(o.body) : null;
  requests.push({ path, method, body });
  const out: any = await handler(path, method, body);
  const status = out && typeof out === "object" && "__status" in out ? out.__status : 200;
  return { ok: status < 400, status, json: async () => out };
};

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const card = (over: Record<string, unknown>) => ({
  id: "M-1", uuid: String(over.id ?? "M-1"), kind: "main", projectId: 1, parentId: null, title: "A card", status: "open",
  assignee: "dev-a", dispatcher: { kind: "person", name: "operator" }, waitsForPerson: false, confirmer: null, priority: "normal",
  size: "M", needsReview: true, dependsOn: [], goal: "Ship feature", scope: "", acceptance: [], context: "", state: "",
  blockedReason: "", result: "", sort: 1, createdBy: "operator", version: 2, createdAt: ago(5), updatedAt: ago(1),
  startedAt: null, submittedAt: null, doneAt: null, progress: { total: 0, open: 0, claimed: 0, blocked: 0, review: 0, done: 0 },
  unmetDeps: [], commentCount: 0, newCommentCount: 0, lastComment: null, ...over,
});

const P1 = { id: 1, name: "Alpha Project", description: "Primary project", archived: false, sort: 1, createdAt: ago(20) };
const P2 = { id: 2, name: "Beta Project", description: "Target project", archived: false, sort: 2, createdAt: ago(15) };
const P_ARCH = { id: 3, name: "Old Archive", description: "Archived", archived: true, sort: 3, createdAt: ago(40) };

const M1 = card({ id: "M-1", title: "Build saved views", status: "claimed", assignee: "dev-a", priority: "urgent", version: 3, sort: 1 });
const M2 = card({ id: "M-2", title: "Add keyboard shortcuts", status: "open", assignee: "dev-b", priority: "high", version: 4, sort: 2 });
const M3 = card({ id: "M-3", title: "Confirm batch actions", status: "review", assignee: "dev-a", waitsForPerson: true, priority: "normal", version: 5, sort: 3 });
const M4 = card({ id: "M-4", title: "Polish low priority docs", status: "open", assignee: null, priority: "low", version: 1, sort: 4 });
const CARDS = [M1, M2, M3, M4];

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/fleet", storage: { agend_tour_done: "1", agend_prefs_synced: "1" } });
  p.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));
  (globalThis as any).fetch = fetchFake;
  app = await import("/assets/app-store.js");
  nav = await import("/assets/app-nav.js");
  i18n = await import("/assets/app-i18n.js");
  prefsMod = await import("/assets/app-prefs.js");
  fleet = await import("/ui/js/panel-fleet.js");
  savedViewsMod = await import("/ui/js/fleet-task-saved-views.js");
  shortcutsMod = await import("/ui/js/fleet-task-shortcuts.js");
  batchMod = await import("/ui/js/fleet-task-batch.js");
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });

let mounts = 0;
beforeEach(async () => {
  await p.unmount();
  requests.length = 0;
  i18n.setLang("en");
  hostPrefs = {};
  const ls = (globalThis as any).localStorage;
  for (const k of ["agend_tasks_project", "agend_tasks_display", "agend_tasks_filters", "agend_tasks_query", "agend_tasks_saved_views"]) ls.removeItem(k);
  for (const k of ["publicLink", "linkMedia", "tier"]) delete (globalThis as any).document.body.dataset[k];
  (globalThis as any).history.replaceState(null, "", "/ui/fleet");
  app.appStore.set({ streamOn: null });
  handler = (path, method, body) => {
    if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [P1, P2, P_ARCH], cards: CARDS, boardOff: ["off-bot"] };
    if (path.startsWith("/ui/tasks/work")) return { instances: [] };
    const m = /^\/ui\/tasks\/cards\/([^/]+)(\/move)?$/.exec(path);
    if (m && method === "POST") {
      const found = CARDS.find((c) => c.id === decodeURIComponent(m[1]!)) ?? M1;
      return { card: { ...found, version: found.version + 1 }, notes: [] };
    }
    if (m) {
      const found = CARDS.find((c) => c.id === decodeURIComponent(m[1]!)) ?? M1;
      return { card: found, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true, comments: [], logs: [], history: [] };
    }
    if (path === "/ui/prefs" && method === "GET") return { values: { ...hostPrefs }, rev: hostPrefsRev };
    if (path === "/ui/prefs" && method === "POST") {
      for (const [k, v] of Object.entries(body?.set || {})) {
        if (v === null) delete hostPrefs[k];
        else hostPrefs[k] = v;
      }
      hostPrefsRev++;
      return { values: { ...hostPrefs }, rev: hostPrefsRev, changed: Object.keys(body?.set || {}) };
    }
    return {};
  };
  // Align app-prefs in-memory host cache to clean empty state for each test.
  hostPrefsRev++;
  await prefsMod.refresh();
  requests.length = 0;
  app.applyStatus({
    uptime: 1,
    instances: [
      { name: "dev-a", status: "running", state: "idle", execution_state: "idle" },
      { name: "dev-b", status: "running", state: "idle", execution_state: "idle" },
      { name: "off-bot", status: "running", state: "idle", execution_state: "idle" },
    ],
  });
});

async function mount(display: Record<string, unknown> = { view: "list", group: "status", order: "manual", dir: "asc", done: "recent", subs: false }, projectId = "1") {
  await p.unmount();
  (globalThis as any).localStorage.setItem("agend_tasks_project", projectId);
  (globalThis as any).localStorage.setItem("agend_tasks_display", JSON.stringify(display));
  await p.mount(h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|eff-${++mounts}|en` }));
  await settle(10);
}

const q = (sel: string) => p.root.querySelector(sel) ?? (globalThis as any).document.querySelector(sel);
const qa = (sel: string) => [...(globalThis as any).document.querySelectorAll(sel)] as any[];
const text = (el: any): string => (el ? el.childNodes.map((n: any) => (n.nodeType === 3 ? n.textContent : text(n)) ?? "").map((s: string) => s.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ") : "");

describe("Saved Views (presets, custom webPrefs CRUD, read-only)", () => {
  it("validates and persists tasks.savedViews in host WebPrefsStore without DB changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-saved-views-"));
    try {
      const store = new WebPrefsStore(dir);
      const entry = {
        id: "v-urgent-cmd",
        name: "Urgent Command",
        view: "command",
        group: "status",
        order: "priority",
        dir: "asc",
        done: "recent",
        subs: false,
        filters: "priority:urgent,high",
        query: "",
      };
      const w = store.writeForViewer(OPERATOR, new Map([["tasks.savedViews", [entry]]]));
      expect(w.ok).toBe(true);
      const reread = new WebPrefsStore(dir).read(OPERATOR);
      expect(reread.values["tasks.savedViews"]).toEqual([entry]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies built-in presets (All, Waiting for me, In progress, High priority) while preserving current view", async () => {
    await mount({ view: "list", group: "status", order: "manual", dir: "asc", done: "recent", subs: false });
    expect(qa(".tb-row").map((r) => r.getAttribute("data-row"))).toEqual(["M-2", "M-4", "M-1", "M-3"]);

    // Open Saved Views menu and pick "Waiting for me".
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    const waitsItem = qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "Waiting for me");
    expect(waitsItem).toBeTruthy();
    fire(waitsItem, "click");
    await settle(6);
    expect(qa(".tb-row").map((r) => r.getAttribute("data-row"))).toEqual(["M-3"]);
    expect(JSON.parse((globalThis as any).localStorage.getItem("agend_tasks_display")).view).toBe("list");

    // Pick "High priority" -> M-2 (open, high) and M-1 (claimed, urgent) under status grouping.
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "High priority"), "click");
    await settle(6);
    expect(qa(".tb-row").map((r) => r.getAttribute("data-row"))).toEqual(["M-2", "M-1"]);

    // Pick "In progress" -> M-1.
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "In progress"), "click");
    await settle(6);
    expect(qa(".tb-row").map((r) => r.getAttribute("data-row"))).toEqual(["M-1"]);

    // Pick "All" -> resets filters.
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "All"), "click");
    await settle(6);
    expect(qa(".tb-row").length).toBe(4);
  });

  it("saves, applies (restoring view + filters + order), and deletes custom saved views", async () => {
    await mount({ view: "command", group: "priority", order: "updated", dir: "desc", done: "all", subs: false });
    // Apply "High priority" preset first so we have filters to save along with Command view.
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "High priority"), "click");
    await settle(6);

    // Open "Save current view…" dialog.
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "Save current view…"), "click");
    await settle(6);
    const nameIn = q("dialog input[type='text']");
    expect(nameIn).toBeTruthy();
    nameIn.value = "Critical Radar";
    fire(nameIn, "input");
    await settle(2);
    fire(q("dialog .dlg-actions .btn-primary"), "click");
    await settle(6);

    const stored = JSON.parse((globalThis as any).localStorage.getItem("agend_tasks_saved_views"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ name: "Critical Radar", view: "command", filters: "priority:urgent,high" });

    // Switch to Board + All, then re-apply "Critical Radar" -> restores Command view & priority filter.
    fire(qa(".tb-view-toggle button").find((b) => text(b) === "Board"), "click");
    await settle(6);
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "All"), "click");
    await settle(6);
    expect(q(".tb-columns")).toBeTruthy();

    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "Critical Radar"), "click");
    await settle(8);
    expect(q(".cmd-view")).toBeTruthy();
    expect(JSON.parse((globalThis as any).localStorage.getItem("agend_tasks_display")).view).toBe("command");

    // Delete via Manage saved views dialog.
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "Manage saved views…"), "click");
    await settle(6);
    fire(q(".tb-sv-item .btn-danger"), "click");
    await settle(6);
    expect((globalThis as any).localStorage.getItem("agend_tasks_saved_views")).toBeNull();
  });

  it("hides custom view save/manage actions in read-only mode while keeping presets usable", async () => {
    (globalThis as any).document.body.dataset.publicLink = "1";
    await mount();
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    const labels = qa(".tb-saved-menu .menu-list button").map((b) => text(b));
    expect(labels).toContain("Waiting for me");
    expect(labels).not.toContain("Save current view…");
    expect(labels).not.toContain("Manage saved views…");
  });
});

describe("Global keyboard shortcuts and IME / input / dialog / read-only isolation", () => {
  it("pure resolver strictly blocks IME composition, inputs, contenteditable, modifiers, open dialogs, and read-only C", () => {
    const baseCtx = { writable: true, archived: false, onBoard: true, openId: null, selectedId: "M-1", doc: { activeElement: null, querySelector: () => null } };
    expect(shortcutsMod.resolveTaskShortcut({ key: "c" }, baseCtx)).toEqual({ action: "create" });
    expect(shortcutsMod.resolveTaskShortcut({ key: "/" }, baseCtx)).toEqual({ action: "search" });
    expect(shortcutsMod.resolveTaskShortcut({ key: "v" }, baseCtx)).toEqual({ action: "cycleView" });
    expect(shortcutsMod.resolveTaskShortcut({ key: "j" }, baseCtx)).toEqual({ action: "selectNext" });
    expect(shortcutsMod.resolveTaskShortcut({ key: "k" }, baseCtx)).toEqual({ action: "selectPrev" });
    expect(shortcutsMod.resolveTaskShortcut({ key: "Enter" }, baseCtx)).toEqual({ action: "openSelected", id: "M-1" });
    expect(shortcutsMod.resolveTaskShortcut({ key: "?", shiftKey: true }, baseCtx)).toEqual({ action: "help" });

    // IME composition guards (isComposing, keyCode 229, Process, Dead)
    expect(shortcutsMod.resolveTaskShortcut({ key: "c", isComposing: true }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "v", keyCode: 229 }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "Process" }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "Dead" }, baseCtx)).toBeNull();

    // Editable targets (input, textarea, select, contenteditable)
    expect(shortcutsMod.resolveTaskShortcut({ key: "c", target: { tagName: "INPUT" } }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "/", target: { tagName: "TEXTAREA" } }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "v", target: { tagName: "SELECT" } }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "j", target: { tagName: "DIV", isContentEditable: true } }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "c" }, { ...baseCtx, doc: { activeElement: { tagName: "INPUT" }, querySelector: () => null } })).toBeNull();

    // Modifiers
    expect(shortcutsMod.resolveTaskShortcut({ key: "c", ctrlKey: true }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "c", metaKey: true }, baseCtx)).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "v", altKey: true }, baseCtx)).toBeNull();

    // Blocking overlays (open dialog or menu)
    expect(shortcutsMod.resolveTaskShortcut({ key: "c" }, { ...baseCtx, doc: { activeElement: null, querySelector: () => ({}) } })).toBeNull();

    // Read-only or archived project blocks C, while read-only navigation (?, /, v) remains available
    expect(shortcutsMod.resolveTaskShortcut({ key: "c" }, { ...baseCtx, writable: false })).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "c" }, { ...baseCtx, archived: true })).toBeNull();
    expect(shortcutsMod.resolveTaskShortcut({ key: "v" }, { ...baseCtx, writable: false })).toEqual({ action: "cycleView" });
  });

  it("cycles Board -> List -> Command with V, navigates J/K + Enter, steps [/] on CardPage, and opens ? / C dialogs", async () => {
    await mount({ view: "board", group: "status", order: "manual", dir: "asc", done: "recent", subs: false });
    expect(q(".tb-columns")).toBeTruthy();

    // V cycles board -> list -> command -> board
    fire((globalThis as any).document, "keydown", { key: "v" });
    await settle(6);
    expect(q(".tb-list")).toBeTruthy();

    fire((globalThis as any).document, "keydown", { key: "v" });
    await settle(8);
    expect(q(".cmd-view")).toBeTruthy();

    fire((globalThis as any).document, "keydown", { key: "v" });
    await settle(6);
    expect(q(".tb-columns")).toBeTruthy();

    // Switch back to List, use J / K to select and Enter to open CardPage, then ] and [ to step cards.
    fire((globalThis as any).document, "keydown", { key: "v" });
    await settle(6);
    fire((globalThis as any).document, "keydown", { key: "j" });
    await settle(4);
    expect(q(".tb-row.is-kbd-selected")?.getAttribute("data-row")).toBe("M-2");
    fire((globalThis as any).document, "keydown", { key: "j" });
    await settle(4);
    expect(q(".tb-row.is-kbd-selected")?.getAttribute("data-row")).toBe("M-4");
    fire((globalThis as any).document, "keydown", { key: "k" });
    await settle(4);
    expect(q(".tb-row.is-kbd-selected")?.getAttribute("data-row")).toBe("M-2");

    // Enter opens selected card M-2
    fire((globalThis as any).document, "keydown", { key: "Enter" });
    await settle(8);
    expect(q(".tp")).toBeTruthy();
    expect(text(q(".tp-code"))).toBe("M-2");

    // ] steps next (M-4), [ steps back (M-2); IME composing is ignored.
    fire((globalThis as any).document, "keydown", { key: "]", isComposing: true });
    await settle(4);
    expect(text(q(".tp-code"))).toBe("M-2");

    fire((globalThis as any).document, "keydown", { key: "]" });
    await settle(8);
    expect(text(q(".tp-code"))).toBe("M-4");

    fire((globalThis as any).document, "keydown", { key: "[" });
    await settle(8);
    expect(text(q(".tp-code"))).toBe("M-2");

    // Back to list, test ? opens shortcuts dialog, and C does not fire while dialog is open.
    fire(q(".tp-back"), "click");
    await settle(6);
    fire((globalThis as any).document, "keydown", { key: "?", shiftKey: true });
    await settle(6);
    expect(q("dialog .tb-shortcuts")).toBeTruthy();
    fire((globalThis as any).document, "keydown", { key: "c" });
    await settle(4);
    expect(q("dialog .tb-qc")).toBeNull();
    fire(q("dialog .dlg-x"), "click");
    await settle(6);

    // Now C opens CreateMainDialog.
    fire((globalThis as any).document, "keydown", { key: "c" });
    await settle(6);
    expect(q("dialog .tb-qc")).toBeTruthy();
    fire(q("dialog .dlg-x"), "click");
    await settle(6);

    // / focuses the search box.
    const findInput = q("#tb-find-input");
    fire((globalThis as any).document, "keydown", { key: "/" });
    await settle(4);
    expect((globalThis as any).document.activeElement).toBe(findInput);
  });

  it("blocks C shortcut in public read-only and guest sessions", async () => {
    (globalThis as any).document.body.dataset.publicLink = "1";
    await mount();
    fire((globalThis as any).document, "keydown", { key: "c" });
    await settle(4);
    expect(q("dialog .tb-qc")).toBeNull();

    delete (globalThis as any).document.body.dataset.publicLink;
    (globalThis as any).document.body.dataset.tier = "guest";
    await mount();
    fire((globalThis as any).document, "keydown", { key: "c" });
    await settle(4);
    expect(q("dialog .tb-qc")).toBeNull();
  });
});

describe("List multi-select batch operations (status, assignee, priority, project, cancel, partial failure, read-only)", () => {
  it("selects individual cards and select-all, applies priority & project batch updates with optimistic-lock versions", async () => {
    await mount();
    const rowChecks = qa('.tb-row-check input[type="checkbox"]');
    expect(rowChecks).toHaveLength(4);
    expect(q(".tb-batch-bar")).toBeNull();

    // Select all via header checkbox
    const headCheck = q('.tb-lh-check input[type="checkbox"]');
    expect(headCheck).toBeTruthy();
    fire(headCheck, "change");
    await settle(4);
    expect(text(q(".tb-batch-count"))).toBe("4 selected");

    // Clear all via header checkbox again
    fire(headCheck, "change");
    await settle(4);
    expect(q(".tb-batch-bar")).toBeNull();

    // Select M-2 and M-4
    fire(q('[data-row="M-2"] .tb-row-check input'), "change");
    fire(q('[data-row="M-4"] .tb-row-check input'), "change");
    await settle(4);
    expect(text(q(".tb-batch-count"))).toBe("2 selected");

    // Batch priority -> Urgent
    const prioBtn = qa(".tb-batch-menu > button").find((b) => text(b) === "Priority");
    fire(prioBtn, "click");
    await settle(4);
    fire(qa(".tb-batch-menu .menu-list button").find((b) => text(b) === "Urgent"), "click");
    await settle(10);

    const updates = requests.filter((r) => r.method === "POST" && (r.path === "/ui/tasks/cards/M-2" || r.path === "/ui/tasks/cards/M-4"));
    expect(updates).toEqual([
      { method: "POST", path: "/ui/tasks/cards/M-2", body: { priority: "urgent", version: 4 } },
      { method: "POST", path: "/ui/tasks/cards/M-4", body: { priority: "urgent", version: 1 } },
    ]);
    expect(q(".tb-batch-bar")).toBeNull();

    // Select M-1 and move to Beta Project (projectId: 2)
    requests.length = 0;
    fire(q('[data-row="M-1"] .tb-row-check input'), "change");
    await settle(4);
    const projBtn = qa(".tb-batch-menu > button").find((b) => text(b) === "Project");
    fire(projBtn, "click");
    await settle(4);
    fire(qa(".tb-batch-menu .menu-list button").find((b) => text(b) === "Beta Project"), "click");
    await settle(10);
    expect(requests.find((r) => r.method === "POST" && r.path === "/ui/tasks/cards/M-1")?.body).toEqual({ projectId: 2, version: 3 });

    // Assignee menu disables board-off instances (off-bot)
    fire(q('[data-row="M-2"] .tb-row-check input'), "change");
    await settle(4);
    const asBtn = qa(".tb-batch-menu > button").find((b) => text(b) === "Assignee");
    fire(asBtn, "click");
    await settle(4);
    const offItem = qa(".tb-batch-menu .menu-list button").find((b) => text(b).includes("off-bot"));
    expect(offItem?.disabled).toBe(true);
  });

  it("handles partial batch failure (409 conflict / derived_move) cleanly, keeps failed cards selected, and reports counts", async () => {
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (method === "POST" && path === "/ui/tasks/cards/M-1/move") {
        return { __status: 409, code: "conflict", key: "conflict", args: ["M-1", "dev-a"] };
      }
      return baseHandler(path, method, body);
    };
    await mount();
    fire(q('[data-row="M-1"] .tb-row-check input'), "change");
    fire(q('[data-row="M-2"] .tb-row-check input'), "change");
    await settle(4);

    // Batch status -> Done (M-2 succeeds, M-1 fails with 409 conflict)
    const stBtn = qa(".tb-batch-menu > button").find((b) => text(b) === "Status");
    fire(stBtn, "click");
    await settle(4);
    fire(qa(".tb-batch-menu .menu-list button").find((b) => text(b) === "Done"), "click");
    await settle(10);

    // Report shows Updated 1, failed 1 and names M-1 with conflict message; only M-1 remains selected.
    expect(q(".tb-batch-report")).toBeTruthy();
    expect(text(q(".tb-batch-report-head"))).toContain("Updated 1, failed 1");
    expect(text(q(".tb-batch-errors"))).toContain("M-1");
    expect(text(q(".tb-batch-count"))).toBe("1 selected");
    expect(q('[data-row="M-1"] .tb-row-check input').checked).toBe(true);
    expect(q('[data-row="M-2"] .tb-row-check input').checked).toBe(false);
  });

  it("asks once for cancel confirmation before cancelling selected cards", async () => {
    await mount();
    fire(q('[data-row="M-2"] .tb-row-check input'), "change");
    fire(q('[data-row="M-4"] .tb-row-check input'), "change");
    await settle(4);

    fire(q(".tb-batch-actions .btn-danger"), "click");
    await settle(6);
    const ta = q("dialog textarea");
    expect(ta).toBeTruthy();
    ta.value = "Duplicate scope";
    fire(ta, "input");
    await settle(2);
    fire(q("dialog .dlg-actions .btn-danger"), "click");
    await settle(10);

    const cancels = requests.filter((r) => r.method === "POST" && r.path.endsWith("/move"));
    expect(cancels).toEqual([
      { method: "POST", path: "/ui/tasks/cards/M-2/move", body: { to: "cancelled", version: 4, closeSubTopic: false, reason: "Duplicate scope" } },
      { method: "POST", path: "/ui/tasks/cards/M-4/move", body: { to: "cancelled", version: 1, closeSubTopic: false, reason: "Duplicate scope" } },
    ]);
  });

  it("enforces real TaskBoard rules per card (person_confirms_main, derived_move, sub_project, version conflict)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-batch-rules-"));
    const sched = new Scheduler(join(dir, "sched.db"), () => {}, DEFAULT_SCHEDULER_CONFIG, () => true);
    try {
      const board = sched.db.board;
      board.setPersonConfirmsMain(() => true);
      const person = { kind: "person" as const, name: "operator" };
      const agent = { kind: "instance" as const, name: "dev-a" };
      const p1 = board.createProject(person, { name: "P1" });
      const p2 = board.createProject(person, { name: "P2" });
      const mainPlain = board.createCards(person, { cards: [{ kind: "main", project: p1.id, title: "Plain main", assignee: "dev-a" }] }).cards[0]!;
      const mainWithSub = board.createCards(person, { cards: [{ kind: "main", project: p1.id, title: "Parent main", assignee: "dev-a" }] }).cards[0]!;
      const sub = board.createCards(agent, { cards: [{ kind: "sub", parent: mainWithSub.code, title: "Child sub", assignee: "dev-a" }] }).cards[0]!;
      // Agent-opened main task with person_confirms_main enabled
      const agentMain = board.createCards(agent, { cards: [{ kind: "main", project: p1.id, title: "Agent main", assignee: "dev-a" }] }).cards[0]!;
      board.moveCard(agent, agentMain.code, "claimed");

      const realApi = {
        move: async (id: string, to: any, input: any) => board.moveCard(person, id, to, input),
        update: async (id: string, patch: any) => board.updateCard(person, id, patch),
      };

      // 1. Batch move to claimed: mainPlain succeeds, mainWithSub fails (derived_move), stale version fails (conflict)
      const resMove = await batchMod.runBatchAction({
        cards: [
          { id: mainPlain.code, kind: "main", status: mainPlain.status, version: mainPlain.version },
          { id: mainWithSub.code, kind: "main", status: mainWithSub.status, version: mainWithSub.version },
          { id: sub.code, kind: "sub", status: sub.status, version: 999 },
        ],
        action: { kind: "status", to: "claimed" },
        api: realApi,
      });
      expect(resMove.ok).toEqual([mainPlain.code]);
      expect(resMove.failed.map((f: any) => [f.id, f.key])).toEqual([
        [mainWithSub.code, "derived_move"],
        [sub.code, "conflict"],
      ]);

      // 2. Batch project move: main succeeds, sub fails with sub_project
      const freshMain = board.getCard(mainPlain.code);
      const resProj = await batchMod.runBatchAction({
        cards: [
          { id: freshMain.code, kind: "main", projectId: freshMain.projectId, version: freshMain.version },
          { id: sub.code, kind: "sub", projectId: sub.projectId, version: sub.version },
        ],
        action: { kind: "project", value: p2.id },
        api: realApi,
      });
      expect(resProj.ok).toEqual([freshMain.code]);
      expect(resProj.failed.map((f: any) => [f.id, f.key])).toEqual([[sub.code, "sub_project"]]);

      // 3. person_confirms_main rule remains enforced: an agent cannot bypass confirmation to done
      expect(() => board.moveCard(agent, agentMain.code, "done", { version: board.getCard(agentMain.code).version, result: "Verified" })).toThrow(/person's confirmation/i);
    } finally {
      sched.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("strictly hides all list checkboxes and batch toolbar in public read-only and guest modes", async () => {
    (globalThis as any).document.body.dataset.publicLink = "1";
    await mount();
    expect(qa(".tb-row-check")).toHaveLength(0);
    expect(q(".tb-lh-check")).toBeNull();
    expect(q(".tb-list-select-bar")).toBeNull();
    expect(q(".tb-batch-bar")).toBeNull();

    delete (globalThis as any).document.body.dataset.publicLink;
    (globalThis as any).document.body.dataset.tier = "guest";
    await mount();
    expect(qa(".tb-row-check")).toHaveLength(0);
    expect(q(".tb-lh-check")).toBeNull();
    expect(q(".tb-list-select-bar")).toBeNull();
    expect(q(".tb-batch-bar")).toBeNull();
  });

  it("renders zh-TW strings cleanly while keeping English product terms (Agent, Fleet)", async () => {
    i18n.setLang("zh-TW");
    await mount();
    expect(text(q(".tb-saved-menu > button"))).toBe("檢視");
    fire(q('[data-row="M-1"] .tb-row-check input'), "change");
    await settle(4);
    expect(text(q(".tb-batch-count"))).toBe("已選 1 張");
    fire(q(".tb-shortcuts-btn"), "click");
    await settle(6);
    const body = text(q("dialog .tb-shortcuts"));
    expect(body).toContain("Fleet 指揮");
    expect(body).not.toContain("艦隊");
    expect(body).not.toContain("代理");
  });

  it("updates Saved Views live when onPrefsChanged fires from another device", async () => {
    await mount();
    hostPrefs = {
      "tasks.savedViews": [
        { id: "v-remote-1", name: "Synced Radar", view: "command", group: "status", order: "priority", dir: "asc", done: "recent", subs: false, filters: "priority:urgent", query: "" },
      ],
    };
    hostPrefsRev++;
    expect(await prefsMod.refresh()).toBe(true);
    await settle(6);
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    const labels = qa(".tb-saved-menu .menu-list button").map((b) => text(b));
    expect(labels).toContain("Synced Radar");
  });

  it("clears stale kbdCardId when a card is filtered out or removed and does not open hidden cards on Enter", async () => {
    await mount();
    // Select first visible row (M-2) with J.
    fire((globalThis as any).document, "keydown", { key: "j" });
    await settle(4);
    expect(q(".tb-row.is-kbd-selected")?.getAttribute("data-row")).toBe("M-2");

    // Search for M-1's unique title -> M-2 is now filtered out.
    const findInput = q("#tb-find-input");
    findInput.value = "saved views";
    fire(findInput, "input");
    await settle(6);
    expect(qa(".tb-row").map((r) => r.getAttribute("data-row"))).toEqual(["M-1"]);
    expect(q(".tb-row.is-kbd-selected")).toBeNull();

    // Pressing Enter outside inputs must NOT open hidden card M-2.
    fire((globalThis as any).document, "keydown", { key: "Enter" });
    await settle(6);
    expect(q(".tp")).toBeNull();

    // Also verify removal via board stream refresh prunes stale kbdCardId.
    findInput.value = "";
    fire(findInput, "input");
    await settle(6);
    fire((globalThis as any).document, "keydown", { key: "j" });
    await settle(4);
    expect(q(".tb-row.is-kbd-selected")?.getAttribute("data-row")).toBe("M-2");

    let boardCards = [M1, M3, M4];
    let boardRev = 2;
    let streamListener: ((change: any) => void) | null = null;
    app.appStore.set({
      streamOn: (ev: string, fn: any) => {
        if (ev === "tasks") streamListener = fn;
        return () => {};
      },
    });
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: boardRev, projects: [P1, P2, P_ARCH], cards: boardCards, boardOff: ["off-bot"] };
      return baseHandler(path, method, body);
    };
    await mount();
    // Under status grouping, M-4 (open) is first visible row.
    fire((globalThis as any).document, "keydown", { key: "j" });
    await settle(4);
    expect(q(".tb-row.is-kbd-selected")?.getAttribute("data-row")).toBe("M-4");
    // Remove M-4 via board stream update -> kbdCardId clears and Enter does not open M-4.
    boardCards = [M1, M3];
    boardRev = 9;
    expect(streamListener).toBeTruthy();
    streamListener!({ rev: 9, ids: ["M-4"] });
    await new Promise((r) => setTimeout(r, 320));
    await settle(10);
    expect(q(".tb-row.is-kbd-selected")).toBeNull();
    fire((globalThis as any).document, "keydown", { key: "Enter" });
    await settle(6);
    expect(q(".tp")).toBeNull();
  });

  it("prunes and clears list selectedIds on filter, search, view switch, project switch, and board refresh removal", async () => {
    let liveCards = [M1, M2, M3, M4];
    let boardRev = 1;
    let streamListener: ((change: any) => void) | null = null;
    app.appStore.set({
      streamOn: (ev: string, fn: any) => {
        if (ev === "tasks") streamListener = fn;
        return () => {};
      },
    });
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: boardRev, projects: [P1, P2, P_ARCH], cards: liveCards, boardOff: ["off-bot"] };
      return baseHandler(path, method, body);
    };
    await mount();

    // 1. Select M-1 and M-2 -> search hides M-2 -> selection prunes to 1 (M-1).
    fire(q('[data-row="M-1"] .tb-row-check input'), "change");
    fire(q('[data-row="M-2"] .tb-row-check input'), "change");
    await settle(4);
    expect(text(q(".tb-batch-count"))).toBe("2 selected");

    const findInput = q("#tb-find-input");
    findInput.value = "saved views";
    fire(findInput, "input");
    await settle(6);
    expect(text(q(".tb-batch-count"))).toBe("1 selected");

    // 2. Clear search, apply "Waiting for me" filter (only M-3 visible) -> M-1 pruned, batch bar disappears.
    findInput.value = "";
    fire(findInput, "input");
    await settle(6);
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "Waiting for me"), "click");
    await settle(6);
    expect(q(".tb-batch-bar")).toBeNull();

    // Reset filter to All, select M-1 and M-3, then remove M-1 via board stream refresh -> only M-3 stays selected.
    fire(q(".tb-saved-menu > button"), "click");
    await settle(4);
    fire(qa(".tb-saved-menu .menu-list button").find((b) => text(b) === "All"), "click");
    await settle(6);
    fire(q('[data-row="M-1"] .tb-row-check input'), "change");
    fire(q('[data-row="M-3"] .tb-row-check input'), "change");
    await settle(4);
    expect(text(q(".tb-batch-count"))).toBe("2 selected");

    liveCards = [M2, M3, M4];
    boardRev = 3;
    streamListener!({ rev: 3, ids: ["M-1"] });
    await new Promise((r) => setTimeout(r, 320));
    await settle(10);
    expect(text(q(".tb-batch-count"))).toBe("1 selected");

    // 3. Switch view (List -> Board -> List) -> selection is cleared.
    fire(qa(".tb-view-toggle button").find((b) => text(b) === "Board"), "click");
    await settle(6);
    fire(qa(".tb-view-toggle button").find((b) => text(b) === "List"), "click");
    await settle(6);
    expect(q(".tb-batch-bar")).toBeNull();

    // 4. Select M-2, switch back to Projects Home and into Beta Project -> selection is cleared.
    fire(q('[data-row="M-2"] .tb-row-check input'), "change");
    await settle(4);
    expect(text(q(".tb-batch-count"))).toBe("1 selected");
    fire(q(".tb-head-back"), "click");
    await settle(6);
    const betaBtn = qa(".tb-project-open").find((b) => text(b).includes("Beta Project"));
    expect(betaBtn).toBeTruthy();
    fire(betaBtn, "click");
    await settle(6);
    expect(q(".tb-batch-bar")).toBeNull();
  });

  it("Home keyboard shortcuts (J/K + Enter, C, /, ?) work on upgraded Waiting Zone 1 cards and stay isolated while typing replies", async () => {
    const mAsk = card({ id: "M-5", projectId: 2, title: "Need product sign-off", status: "blocked", assignee: "dev-b", waitsForPerson: true, blockedReason: "Ship dark default?", priority: "urgent", version: 2, sort: 1 });
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [P1, P2, P_ARCH], cards: [M1, M2, M3, M4, mAsk], boardOff: ["off-bot"] };
      if (path === "/ui/tasks/cards/M-5" && method === "GET") {
        return { card: mAsk, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true, comments: [], logs: [], history: [] };
      }
      return baseHandler(path, method, body);
    };
    await p.unmount();
    (globalThis as any).localStorage.removeItem("agend_tasks_project");
    await p.mount(h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|home-kbd-${++mounts}|en` }));
    await settle(10);

    // Waiting cards on Home: M-5 (question) then M-3 (review).
    expect(qa("section.tb-waiting [data-wait]").map((el) => el.getAttribute("data-wait"))).toEqual(["M-5", "M-3"]);

    // J selects M-5, J again selects M-3, K moves back to M-5; focus lands on .cmd-ask-title.
    fire((globalThis as any).document, "keydown", { key: "j" });
    await settle(4);
    expect(q(".cmd-ask-card.is-kbd-selected")?.getAttribute("data-wait")).toBe("M-5");
    expect((globalThis as any).document.activeElement).toBe(q('[data-wait="M-5"] .cmd-ask-title'));

    fire((globalThis as any).document, "keydown", { key: "j" });
    await settle(4);
    expect(q(".cmd-ask-card.is-kbd-selected")?.getAttribute("data-wait")).toBe("M-3");

    fire((globalThis as any).document, "keydown", { key: "k" });
    await settle(4);
    expect(q(".cmd-ask-card.is-kbd-selected")?.getAttribute("data-wait")).toBe("M-5");

    // Typing inside M-5's inline reply input must NOT fire shortcuts (C, ?, /).
    const replyInput = q('[data-wait="M-5"] .cmd-ask-reply input');
    replyInput.focus();
    fire(replyInput, "keydown", { key: "c" });
    fire(replyInput, "keydown", { key: "?", shiftKey: true });
    await settle(4);
    expect(q("dialog")).toBeNull();
    (globalThis as any).document.body.focus?.();
    if ((globalThis as any).document.activeElement === replyInput) (globalThis as any).document.activeElement = (globalThis as any).document.body;

    // Enter on selected M-5 opens its CardPage.
    fire((globalThis as any).document, "keydown", { key: "Enter" });
    await settle(10);
    expect(q(".tp")?.getAttribute("data-card")).toBe("M-5");
    fire(q(".tp-back"), "click");
    await settle(8);
    expect(q(".tb-home")).toBeTruthy();

    // / focuses Home SearchBox input.
    fire((globalThis as any).document, "keydown", { key: "/" });
    await settle(4);
    expect((globalThis as any).document.activeElement).toBe(q(".tb-home .tb-search input"));
    (globalThis as any).document.activeElement = (globalThis as any).document.body;

    // C opens CreateMainDialog from Home; ? opens Shortcuts dialog.
    fire((globalThis as any).document, "keydown", { key: "c" });
    await settle(6);
    expect(q("dialog .tb-qc")).toBeTruthy();
    fire(q("dialog .dlg-x"), "click");
    await settle(6);

    fire((globalThis as any).document, "keydown", { key: "?", shiftKey: true });
    await settle(6);
    expect(q("dialog .tb-shortcuts")).toBeTruthy();
    fire(q("dialog .dlg-x"), "click");
    await settle(6);
  });
});
