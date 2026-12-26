/**
 * Fleet › Tasks Command view:
 *  1. View switch ("Board" | "List" | "Command") persists on device and returns to Command from CardPage.
 *  2. Zone 1 ("Needs your reply or decision") surfaces only waitsForPerson cards (inline reply for blocked,
 *     Confirm / Send back for review) with 409 version-conflict recovery; internal agent-to-agent waits stay quiet in Zone 2.
 *  3. Zone 2 ("Live agent activity") combines /ui/tasks/work + /ui/tasks/board with project/all scope switching,
 *     inline Steer (POST /ui/send), and immediate Stop (chatOwner.cancelReply or POST /ui/cancel/:name).
 *  4. Zone 3 (Quick Peek drawer) shows live Agent steps, internal discussion with safe @mention/#M-n rendering,
 *     inline Steer/Comment/Stop, and jump to the full CardPage.
 *  5. Read-only public links and guest sessions strictly hide all write/control actions and never leak hidden agents/cards.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const CMD_JS = fileURLToPath(new URL("../src/ui/fleet-task-command.js", import.meta.url));
let p: AppPage;
let app: any, nav: any, fleet: any, view: any, cmd: any, i18n: any, toastMod: any;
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

const PROJECT = { id: 1, name: "Tasks Experience", description: "Command view", archived: false, sort: 1, createdAt: ago(20) };
const M1 = card({ id: "M-1", title: "Build Command view", status: "claimed", assignee: "dev-a", priority: "urgent", state: "Editing command view", commentCount: 2, sort: 1 });
const S1 = card({ id: "S-1", kind: "sub", parentId: "M-1", title: "Internal contrast check", status: "blocked", assignee: "reviewer", dispatcher: { kind: "instance", name: "dev-a" }, waitsForPerson: false, blockedReason: "Waiting on dev-a CSS", sort: 1 });
const M3 = card({ id: "M-3", title: "Unify status icons", status: "review", assignee: "reviewer", waitsForPerson: true, priority: "high", result: "All 14px SVG icons verified.", version: 3, sort: 2 });
const M4 = card({ id: "M-4", title: "Fix Safari reply box", status: "blocked", assignee: "dev-b", waitsForPerson: true, priority: "urgent", blockedReason: "Pin composer to bottom or end of timeline?", version: 5, sort: 3 });
const M_OTHER = card({ id: "M-9", projectId: 2, title: "Other project task", status: "claimed", assignee: "dev-a", priority: "normal", sort: 1 });
const UNASSIGNED = card({ id: "M-6", title: "Unassigned backlog item", status: "open", assignee: null, priority: "low", sort: 4 });

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/fleet", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  app = await import("/assets/app-store.js");
  nav = await import("/assets/app-nav.js");
  i18n = await import("/assets/app-i18n.js");
  toastMod = await import("/assets/ui-toast.js");
  fleet = await import("/ui/js/panel-fleet.js");
  view = await import("/ui/js/fleet-task-view.js");
  cmd = await import("/ui/js/fleet-task-command.js");
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });

let mounts = 0;
beforeEach(async () => {
  await p.unmount();
  requests.length = 0;
  i18n.setLang("en");
  const ls = (globalThis as any).localStorage;
  for (const k of ["agend_tasks_project", "agend_tasks_display", "agend_tasks_filters", "agend_tasks_query"]) ls.removeItem(k);
  for (const k of ["publicLink", "linkMedia", "tier", "chatActivity"]) delete (globalThis as any).document.body.dataset[k];
  (globalThis as any).history.replaceState(null, "", "/ui/fleet");
  app.appStore.set({ chatOwner: null });
  handler = (path) => {
    if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [PROJECT], cards: [M1, S1, M3, M4, UNASSIGNED], boardOff: [] };
    if (path.startsWith("/ui/tasks/work")) {
      return {
        instances: [
          { name: "dev-a", doing: [M1, M_OTHER], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
          { name: "dev-b", doing: [], blocked: [M4], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
          { name: "reviewer", doing: [], blocked: [S1], review: [M3], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
        ],
      };
    }
    if (path === "/ui/tasks/cards/M-1") {
      return {
        card: M1, parent: null, children: [S1], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true,
        comments: [
          { id: 1, author: "dev-a", authorKind: "instance", kind: "comment", text: "Ping @reviewer about #M-3 and @secret-bot #M-999", at: ago(1) },
          { id: 2, author: "reviewer", authorKind: "instance", kind: "comment", text: "@dev-a looks good", at: ago(1) },
        ],
        logs: [{ id: 1, author: "dev-a", authorKind: "instance", text: "Started implementation", at: ago(1) }],
        history: [],
      };
    }
    if (path === "/ui/tasks/cards/M-4") {
      return { card: { ...M4, version: 6 }, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true, comments: [], logs: [], history: [] };
    }
    if (path === "/ui/tasks/cards/M-4/move") return { card: { ...M4, status: "claimed" }, notes: [] };
    if (path === "/ui/tasks/cards/M-3/move") return { card: { ...M3, status: "done" }, notes: [] };
    if (path === "/ui/send") return { sent: true, messageId: "msg-1" };
    if (path.startsWith("/ui/cancel/")) return { cancelled: "dev-a" };
    return {};
  };
  app.applyStatus({
    uptime: 1,
    instances: [
      { name: "dev-a", status: "running", state: "working", execution_state: "working" },
      { name: "dev-b", status: "running", state: "idle", execution_state: "idle" },
      { name: "reviewer", status: "running", state: "idle", execution_state: "idle" },
    ],
  });
});

async function mount(display: Record<string, unknown> | null = { view: "command" }) {
  await p.unmount();
  (globalThis as any).localStorage.setItem("agend_tasks_project", "1");
  if (display) (globalThis as any).localStorage.setItem("agend_tasks_display", JSON.stringify(display));
  await p.mount(h("div", {}, h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|cmd-${++mounts}|en` }), h(toastMod.Toasts, {})));
  await settle(10);
}

const q = (sel: string) => p.root.querySelector(sel);
const qa = (sel: string) => [...p.root.querySelectorAll(sel)] as any[];
const text = (el: any): string => (el ? el.childNodes.map((n: any) => (n.nodeType === 3 ? n.textContent : text(n)) ?? "").map((s: string) => s.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ") : "");

describe("Fleet › Tasks Command view", () => {
  it("switches between Board, List, and Command, persists the choice, and labels Back from CardPage", async () => {
    expect(view.VIEWS).toEqual(["board", "list", "command"]);
    expect(view.cleanDisplay({ view: "command" }).view).toBe("command");
    await mount({ view: "board" });
    expect(q(".tb-columns")).toBeTruthy();
    expect(q(".cmd-view")).toBeNull();
    const cmdBtn = qa(".tb-view-toggle button").find((b) => text(b) === "Command");
    expect(cmdBtn).toBeTruthy();
    fire(cmdBtn, "click");
    await settle(10);
    expect(q(".cmd-view")).toBeTruthy();
    expect(q(".tb-columns")).toBeNull();
    expect(JSON.parse((globalThis as any).localStorage.getItem("agend_tasks_display")).view).toBe("command");
    // Open Quick Peek on M-1, then jump to full card page and verify Back label.
    fire(q('.cmd-tcard[data-card="M-1"] .cmd-tcard-title'), "click");
    await settle(8);
    expect(q("dialog.cmd-peek-dlg")).toBeTruthy();
    fire(q(".cmd-peek-open"), "click");
    await settle(10);
    expect(text(q(".tp-back"))).toBe("Back to command");
  });

  it("Zone 1 surfaces only waitsForPerson cards (excluding internal Agent waits) and submits inline reply & confirm", async () => {
    await mount();
    const askIds = qa("[data-ask-card]").map((el) => el.getAttribute("data-ask-card"));
    // M-4 (blocked, waitsForPerson) and M-3 (review, waitsForPerson) appear; S-1 (blocked, waitsForPerson: false) does NOT.
    expect(askIds).toEqual(["M-4", "M-3"]);
    // S-1 stays quietly inside reviewer's swimlane with its internal wait hint.
    const s1Card = q('[data-lane="reviewer"] [data-card="S-1"]');
    expect(s1Card).toBeTruthy();
    expect(text(s1Card.querySelector(".cmd-tinternal"))).toContain("Waiting on dev-a CSS");

    // Inline reply on M-4 sends POST /ui/tasks/cards/M-4/move with comment + version.
    const replyInput = q('[data-ask-card="M-4"] .cmd-ask-reply input');
    replyInput.value = "Pin it to the bottom like chat";
    fire(replyInput, "input");
    await settle(2);
    fire(q('[data-ask-card="M-4"] .cmd-ask-reply .btn-primary'), "click");
    await settle(10);
    const replyMove = requests.find((r) => r.method === "POST" && r.path === "/ui/tasks/cards/M-4/move");
    expect(replyMove?.body).toEqual({ to: "claimed", comment: "Pin it to the bottom like chat", version: 5 });

    // Confirm done on M-3 sends POST /ui/tasks/cards/M-3/move with to: "done" + version.
    fire(q('[data-ask-card="M-3"] .cmd-btn-ok'), "click");
    await settle(10);
    const confirmMove = requests.find((r) => r.method === "POST" && r.path === "/ui/tasks/cards/M-3/move");
    expect(confirmMove?.body).toEqual({ to: "done", version: 3 });
  });

  it("handles 409 version conflict on Zone 1 reply by preserving typed text and resending with fresh version", async () => {
    let attempts = 0;
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (method === "POST" && path === "/ui/tasks/cards/M-4/move") {
        attempts++;
        if (attempts === 1) return { __status: 409, code: "conflict", key: "conflict", args: ["M-4", "dev-b"] };
        return { card: { ...M4, status: "claimed", version: 7 }, notes: [] };
      }
      return baseHandler(path, method, body);
    };
    await mount();
    const replyInput = q('[data-ask-card="M-4"] .cmd-ask-reply input');
    replyInput.value = "Keep composer pinned";
    fire(replyInput, "input");
    await settle(2);
    fire(q('[data-ask-card="M-4"] .cmd-ask-reply .btn-primary'), "click");
    await settle(10);
    // AskHost conflict dialog opens with the user's text intact.
    const conflictTa = q("dialog textarea");
    expect(conflictTa, "conflict dialog should open with preserved text").toBeTruthy();
    expect(conflictTa.value).toBe("Keep composer pinned");
    fire(q("dialog .dlg-actions .btn-primary"), "click");
    await settle(10);
    const moves = requests.filter((r) => r.method === "POST" && r.path === "/ui/tasks/cards/M-4/move");
    expect(moves.map((m) => m.body)).toEqual([
      { to: "claimed", comment: "Keep composer pinned", version: 5 },
      { to: "claimed", comment: "Keep composer pinned", version: 6 },
    ]);
  });

  it("Zone 2 supports project/all scope switching, inline Steer (POST /ui/send), and Stop (chatOwner.cancelReply)", async () => {
    const cancelReply = vi.fn(async () => {});
    app.appStore.set({ chatOwner: { cancelReply } });
    await mount();
    // Working agent dev-a comes first; unassigned lane holds M-6; M-9 (other project) not in project scope.
    expect(qa("[data-lane]").map((el) => el.getAttribute("data-lane"))).toEqual(["dev-a", "dev-b", "reviewer", "unassigned"]);
    expect(q('[data-lane="dev-a"] [data-card="M-9"]')).toBeNull();

    // Switch scope to All projects -> M-9 from /ui/tasks/work appears in dev-a's lane.
    const allBtn = qa(".cmd-scope-seg button").find((b) => text(b) === "All projects");
    fire(allBtn, "click");
    await settle(6);
    expect(q('[data-lane="dev-a"] [data-card="M-9"]')).toBeTruthy();

    // Open inline Steer on dev-a and send instruction -> POST /ui/send.
    const steerToggle = qa('[data-lane="dev-a"] .cmd-lane-ctrl button').find((b) => text(b) === "Steer");
    fire(steerToggle, "click");
    await settle(4);
    const steerIn = q('[data-lane="dev-a"] .cmd-lane-steer input');
    steerIn.value = "Focus on phone touch targets first";
    fire(steerIn, "input");
    await settle(2);
    fire(q('[data-lane="dev-a"] .cmd-lane-steer .btn-primary'), "click");
    await settle(6);
    const sent = requests.find((r) => r.method === "POST" && r.path === "/ui/send");
    expect(sent?.body).toMatchObject({ instance: "dev-a", message: "Focus on phone touch targets first", steer: true });
    expect(typeof sent?.body.clientId).toBe("string");

    // Click Stop on working dev-a -> calls chatOwner.cancelReply("dev-a").
    const stopBtn = q('[data-lane="dev-a"] .cmd-lane-ctrl .btn-danger');
    expect(stopBtn).toBeTruthy();
    fire(stopBtn, "click");
    await settle(6);
    expect(cancelReply).toHaveBeenCalledWith("dev-a");

    // Fallback when chatOwner is absent calls POST /ui/cancel/:name directly (including URL encoding for special characters).
    app.appStore.set({ chatOwner: null });
    await cmd.stopAgent("dev-a", { chatOwner: null, fetchFn: fetchFake });
    expect(requests.some((r) => r.method === "POST" && r.path === "/ui/cancel/dev-a")).toBe(true);
    await cmd.stopAgent("dev/a b", { chatOwner: null, fetchFn: fetchFake });
    expect(requests.some((r) => r.method === "POST" && r.path === "/ui/cancel/dev%2Fa%20b")).toBe(true);
  });

  it("Zone 1 Send back prompts AskHost for reason and submits version-checked move", async () => {
    await mount();
    const sendBackBtn = qa('[data-ask-card="M-3"] .cmd-ask-actions button').find((b) => text(b) === "Send back");
    expect(sendBackBtn).toBeTruthy();
    fire(sendBackBtn, "click");
    await settle(6);
    const reasonTa = q("dialog textarea");
    expect(reasonTa, "AskHost reason dialog opens for Send back").toBeTruthy();
    reasonTa.value = "Please verify mobile spacing";
    fire(reasonTa, "input");
    await settle(2);
    fire(q("dialog .dlg-actions .btn-primary"), "click");
    await settle(10);
    const move = requests.find((r) => r.method === "POST" && r.path === "/ui/tasks/cards/M-3/move");
    expect(move?.body).toEqual({ to: "claimed", reason: "Please verify mobile spacing", version: 3 });
  });

  it("Zone 2 scope='all' applies search, filters, and done visibility; empty search hides empty lanes and shows Clear search", async () => {
    const oldDone = card({ id: "M-8", projectId: 2, title: "Old finished work", status: "done", assignee: "dev-a", doneAt: ago(30), sort: 2 });
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (path.startsWith("/ui/tasks/work")) {
        return {
          instances: [
            { name: "dev-a", doing: [M1, M_OTHER], blocked: [], review: [], ready: [], waiting: [], mains: [oldDone], sentBack: [], newComments: [] },
            { name: "dev-b", doing: [], blocked: [M4], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "reviewer", doing: [], blocked: [S1], review: [M3], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
          ],
        };
      }
      return baseHandler(path, method, body);
    };
    await mount();
    // Switch to All projects: M-9 shows, old done M-8 is hidden under default done="recent".
    fire(qa(".cmd-scope-seg button").find((b) => text(b) === "All projects"), "click");
    await settle(6);
    expect(q('[data-lane="dev-a"] [data-card="M-9"]')).toBeTruthy();
    expect(q('[data-lane="dev-a"] [data-card="M-8"]')).toBeNull();

    // Searching "Other" in All projects keeps only dev-a's lane with M-9 (empty lanes for dev-b / reviewer are hidden).
    const findInput = q(".tb-find input");
    findInput.value = "Other";
    fire(findInput, "input");
    await settle(6);
    expect(qa("[data-lane]").map((el) => el.getAttribute("data-lane"))).toEqual(["dev-a"]);
    expect(qa('[data-lane="dev-a"] [data-card]').map((el) => el.getAttribute("data-card"))).toEqual(["M-9"]);

    // Searching with zero matches shows Empty with Clear search (no leftover busy empty lane).
    findInput.value = "no-such-card-xyz";
    fire(findInput, "input");
    await settle(6);
    expect(qa("[data-lane]").length).toBe(0);
    const clearBtn = qa(".empty button").find((b) => text(b) === "Clear search");
    expect(clearBtn, "Clear search button appears on empty search").toBeTruthy();
    fire(clearBtn, "click");
    await settle(6);
    expect(q(".tb-find input").value).toBe("");
    expect(qa("[data-lane]").length).toBeGreaterThan(0);
  });

  it("Esc in inline steer bar closes it and restores focus to the lane's Steer button; done cards are excluded from active count and isAskCard governs Shown above", async () => {
    const doneCard = card({ id: "M-7", title: "Finished item", status: "done", assignee: "dev-b", doneAt: ago(1), sort: 9 });
    const weirdCard = card({ id: "M-10", title: "Open with waits flag", status: "open", assignee: "dev-b", waitsForPerson: true, sort: 10 });
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [PROJECT], cards: [M1, doneCard, weirdCard], boardOff: [] };
      return baseHandler(path, method, body);
    };
    await mount();
    // M-10 is open (not blocked/review), so isAskCard is false -> neither in Zone 1 nor marked "Shown above".
    expect(cmd.isAskCard(weirdCard)).toBe(false);
    expect(q('[data-ask-card="M-10"]')).toBeNull();
    expect(q('[data-card="M-10"] .cmd-tcard-above')).toBeNull();
    // dev-b has 1 active (M-10) + 1 done (M-7) -> laneFallbackStep counts only the 1 active card ("1 card"), not 2.
    expect(text(q('[data-lane="dev-b"] .cmd-lane-step'))).toBe("1 card");

    // Open Steer on dev-a, press Escape -> closes steer bar and returns focus to the Steer button.
    const steerBtn = qa('[data-lane="dev-a"] .cmd-lane-ctrl button').find((b) => text(b) === "Steer");
    fire(steerBtn, "click");
    await settle(4);
    const steerIn = q('[data-lane="dev-a"] .cmd-lane-steer input');
    expect(steerIn).toBeTruthy();
    fire(steerIn, "keydown", { key: "Escape", cancelable: true });
    await settle(4);
    expect(q('[data-lane="dev-a"] .cmd-lane-steer')).toBeNull();
    expect((globalThis as any).document.activeElement).toBe(steerBtn);
  });

  it("Quick Peek preserves draft and detail on background tick refresh, and avoids cross-card races when switching cards", async () => {
    let streamTasks: ((ev: any) => void) | null = null;
    app.appStore.set({
      streamOn: (ev: string, fn: any) => {
        if (ev === "tasks") streamTasks = fn;
        return () => { if (ev === "tasks") streamTasks = null; };
      },
    });
    const pendingM1: { comment?: (v: any) => void; refresh?: (v: any) => void } = {};
    let m1DetailCalls = 0;
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (method === "GET" && path === "/ui/tasks/cards/M-1") {
        m1DetailCalls++;
        if (m1DetailCalls === 2) return new Promise((r) => { pendingM1.refresh = r; });
        return baseHandler(path, method, body);
      }
      if (method === "GET" && path === "/ui/tasks/cards/M-3") {
        return {
          card: M3, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true,
          comments: [{ id: 9, author: "reviewer", authorKind: "instance", kind: "comment", text: "M-3 ready", at: ago(1) }],
          logs: [], history: [],
        };
      }
      if (method === "POST" && path === "/ui/tasks/cards/M-1") {
        return new Promise((r) => { pendingM1.comment = r; });
      }
      return baseHandler(path, method, body);
    };
    await mount();
    fire(q('.cmd-tcard[data-card="M-1"] .cmd-tcard-title'), "click");
    await settle(10);
    const footInput = q("dialog.cmd-peek-dlg .cmd-peek-foot input");
    footInput.value = "Keep my unsent draft";
    fire(footInput, "input");
    await settle(2);

    // Trigger a live SSE tasks tick while Quick Peek is open -> detail stays visible (no Skeleton) and draft is preserved!
    expect(streamTasks).toBeTruthy();
    streamTasks!({ rev: 2, ids: ["M-1"] });
    await new Promise((r) => setTimeout(r, 300));
    await settle(6);
    expect(q("dialog.cmd-peek-dlg .skel"), "tick refresh must not flash back to Skeleton").toBeNull();
    expect(q("dialog.cmd-peek-dlg .cmd-peek-foot input").value).toBe("Keep my unsent draft");

    // Start posting a comment on M-1 (leaves a pending promise), then immediately switch Quick Peek to #M-3.
    const commentBtn = qa("dialog.cmd-peek-dlg .cmd-peek-foot button").find((b) => text(b) === "Comment");
    fire(commentBtn, "click");
    await settle(2);
    const refM3 = q('dialog.cmd-peek-dlg a.task-ref[data-task-ref="M-3"]');
    expect(refM3).toBeTruthy();
    fire(refM3, "click");
    await settle(10);
    // New card M-3 is mounted with fresh empty draft and M-3 comment.
    expect(text(q("dialog.cmd-peek-dlg .cmd-peek-title"))).toBe("Unify status icons");
    const m3Input = q("dialog.cmd-peek-dlg .cmd-peek-foot input");
    m3Input.value = "Draft for M-3";
    fire(m3Input, "input");
    await settle(2);

    // Now resolve the stale M-1 refresh and M-1 comment write -> must NOT overwrite M-3's detail or draft!
    pendingM1.refresh?.({ card: M1, parent: null, children: [], comments: [{ id: 1, author: "dev-a", authorKind: "instance", kind: "comment", text: "Stale M-1", at: ago(1) }], logs: [], history: [] });
    pendingM1.comment?.({ card: M1, notes: [] });
    await settle(10);
    expect(text(q("dialog.cmd-peek-dlg .cmd-peek-title"))).toBe("Unify status icons");
    expect(text(q("dialog.cmd-peek-dlg .cmd-peek-list"))).toContain("M-3 ready");
    expect(text(q("dialog.cmd-peek-dlg .cmd-peek-list"))).not.toContain("Stale M-1");
    expect(q("dialog.cmd-peek-dlg .cmd-peek-foot input").value).toBe("Draft for M-3");
  });

  it("Quick Peek gates activitySnapshot by busy state so idle agents never show stale live ActivityBlock", async () => {
    (globalThis as any).document.body.dataset.chatActivity = "1";
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (path.startsWith("/ui/steps")) {
        return {
          enabled: true, instance: "dev-a", backend: "claude-code", supported: true, thinking: false, level: "standard",
          cwd: "/repo", home: "/home", after: 100, key: "1-2", before: null, ev: 0,
          steps: [{ id: "st-1", kind: "tool", cat: "edit", tool: "Edit", status: "running", summary: "task-board.css", turn: "t1", ts: Date.now() }],
        };
      }
      return baseHandler(path, method, body);
    };
    await mount();
    fire(q('.cmd-tcard[data-card="M-1"] .cmd-tcard-title'), "click");
    await settle(10);
    expect(q("dialog.cmd-peek-dlg .act-block"), "working agent with steps renders live ActivityBlock").toBeTruthy();

    // Agent becomes idle -> cached snapshot must NOT render stale live ActivityBlock.
    app.applyStatus({
      uptime: 2,
      instances: [
        { name: "dev-a", status: "running", state: "idle", execution_state: "idle" },
        { name: "dev-b", status: "running", state: "idle", execution_state: "idle" },
        { name: "reviewer", status: "running", state: "idle", execution_state: "idle" },
      ],
    });
    await settle(6);
    expect(q("dialog.cmd-peek-dlg .act-block"), "idle agent must not show stale live ActivityBlock").toBeNull();
    expect(text(q("dialog.cmd-peek-dlg .cmd-peek-live"))).toContain("Idle right now");
  });

  it("Quick Peek drawer renders safe internal discussion, Steer/Comment/Stop, and handles card refs", async () => {
    const cancelReply = vi.fn(async () => {});
    app.appStore.set({ chatOwner: { cancelReply } });
    await mount();
    fire(q('.cmd-tcard[data-card="M-1"] .cmd-tcard-title'), "click");
    await settle(10);
    const dlg = q("dialog.cmd-peek-dlg");
    expect(dlg).toBeTruthy();
    // Safe @mention and #M-3 resolution: visible @reviewer & #M-3 highlighted, unknown @secret-bot & #M-999 stay plain text.
    const mentions = [...dlg.querySelectorAll(".cmd-peek-msg .mention")].map((el: any) => el.textContent);
    expect(mentions).toEqual(["@reviewer", "@dev-a"]);
    expect(dlg.textContent).toContain("@secret-bot");
    const refs = [...dlg.querySelectorAll(".cmd-peek-msg a.task-ref")].map((el: any) => el.getAttribute("data-task-ref"));
    expect(refs).toEqual(["M-3"]);
    expect(dlg.textContent).toContain("#M-999");

    // Stop inside Quick Peek works for working dev-a.
    fire(dlg.querySelector(".cmd-peek-live .btn-danger"), "click");
    await settle(6);
    expect(cancelReply).toHaveBeenCalledWith("dev-a");

    // Post a card comment from Quick Peek footer.
    const footInput = dlg.querySelector(".cmd-peek-foot input");
    footInput.value = "Looks ready to ship";
    fire(footInput, "input");
    await settle(2);
    const commentBtn = [...dlg.querySelectorAll(".cmd-peek-foot button")].find((b: any) => text(b) === "Comment");
    fire(commentBtn, "click");
    await settle(10);
    const posted = requests.find((r) => r.method === "POST" && r.path === "/ui/tasks/cards/M-1");
    expect(posted?.body).toEqual({ comment: "Looks ready to ship" });
  });

  it("read-only public link strictly hides all write/control actions and never leaks hidden agents or cards", async () => {
    (globalThis as any).document.body.dataset.publicLink = "1";
    // Simulate gateway filtering: hidden agents are absent from instances and work.
    app.applyStatus({ uptime: 1, instances: [] });
    handler = (path) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [PROJECT], cards: [M1, M3, M4], boardOff: [] };
      if (path.startsWith("/ui/tasks/work")) return { instances: [{ name: "dev-a", doing: [M1], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] }] };
      if (path === "/ui/tasks/cards/M-1") {
        return {
          card: M1, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true,
          comments: [{ id: 1, author: "dev-a", authorKind: "instance", kind: "comment", text: "See @dev-a and #M-999 private", at: ago(1) }],
          logs: [], history: [],
        };
      }
      return {};
    };
    await mount();
    // Zone 1 ask cards render read-only: NO reply input, NO Confirm/Send back buttons.
    expect(q(".cmd-ask-reply")).toBeNull();
    expect(q(".cmd-ask-actions")).toBeNull();
    // Zone 2 lanes: NO Steer or Stop buttons.
    expect(q(".cmd-lane-ctrl")).toBeNull();
    expect(q(".cmd-lane-steer")).toBeNull();
    // Quick Peek drawer: NO footer input/buttons, NO live steps section for hidden agent, NO leaked @mention/#M-999.
    fire(q('.cmd-tcard[data-card="M-1"] .cmd-tcard-title'), "click");
    await settle(10);
    expect(q(".cmd-peek-foot")).toBeNull();
    expect(q(".cmd-peek-live")).toBeNull();
    expect(q(".cmd-peek-msg .mention")).toBeNull();
    expect(q('.cmd-peek-msg a.task-ref[data-task-ref="M-999"]')).toBeNull();
    expect(requests.some((r) => r.path.startsWith("/ui/steps"))).toBe(false);
  });

  it("guest session (data-tier=guest) strictly hides all write and control elements", async () => {
    (globalThis as any).document.body.dataset.tier = "guest";
    await mount();
    expect(q(".cmd-ask-reply")).toBeNull();
    expect(q(".cmd-ask-actions")).toBeNull();
    expect(q(".cmd-lane-ctrl")).toBeNull();
    expect(q(".cmd-lane-steer")).toBeNull();
    fire(q('.cmd-tcard[data-card="M-1"] .cmd-tcard-title'), "click");
    await settle(10);
    expect(q(".cmd-peek-foot")).toBeNull();
    expect(q(".cmd-peek-live .btn-danger")).toBeNull();
  });

  it("source hygiene: no inline style=, no odd 13px icons, and zh-TW preserves Fleet/Agent terms", () => {
    const src = readFileSync(CMD_JS, "utf8");
    expect(src).not.toMatch(/\bstyle=/);
    expect(src).not.toMatch(/size=\$\{13\}/);
    expect(src).not.toMatch(/艦隊|(?<!反向)代理/);
  });

  it("Tasks UI redesign enforces zero left bars, flush-left Zone 1 editorial axis, pinned aligned footers, and curved L-elbow sub-topic tree", () => {
    const css = readFileSync(fileURLToPath(new URL("../src/ui/shared/task-board.css", import.meta.url)), "utf8");
    const runJs = readFileSync(fileURLToPath(new URL("../src/ui/fleet-task-run.js", import.meta.url)), "utf8");
    // Zero .lbar left bars across Tasks UI
    expect(runJs).not.toMatch(/\blbar\b/);
    expect(css).not.toMatch(/\.tr-run\.tp-agent\s*\{[^}]*--lbar-color/);
    expect(css).not.toMatch(/\.cmd-sublane::before\s*\{[^}]*width:\s*3px/);
    // Zone 1 flush-left axis (zero box-in-box, zero stray 12px title indent) & whisper-quiet question tint only
    expect(css).toMatch(/\.cmd-ask-card\.is-question\s*\{[^}]*color-mix\(in srgb, var\(--danger\) 2\.5%, var\(--surface\)\)/);
    expect(css).toMatch(/\.cmd-ask-card\.is-confirm\s*\{[^}]*border-color:\s*var\(--border\);[^}]*background:\s*var\(--surface\);/);
    expect(css).toMatch(/\.cmd-ask-title\s*\{[^}]*padding:\s*0;/);
    expect(css).toMatch(/\.cmd-ask-quote\s*\{[^}]*padding:\s*0;[^}]*border:\s*0;[^}]*background:\s*none;/);
    expect(css).toMatch(/\.cmd-ask-body\s*\{[^}]*flex:\s*1 1 auto;/);
    expect(css).toMatch(/\.cmd-ask-foot\s*\{[^}]*border-top:\s*1px solid/);
    expect(css).toMatch(/\.cmd-ask-reply\s*\{[^}]*border:\s*1px solid var\(--border\);[^}]*background:\s*var\(--bg\);/);
    // Fleet Command curved L-elbow tree aligned under 22px parent avatar center (x = 27px) with zero floating tail on last child
    expect(css).toMatch(/\.cmd-lane-subs\s*\{[^}]*padding:\s*0 var\(--s-4\) var\(--s-3\) 46px;/);
    expect(css).toMatch(/\.cmd-sublane:not\(:last-child\)::before\s*\{[^}]*left:\s*-19px;[^}]*width:\s*1px;/);
    expect(css).toMatch(/\.cmd-sublane::after\s*\{[^}]*left:\s*-19px;[^}]*border-bottom-left-radius:\s*8px;/);
    // Mobile touch targets (>= 44px --tap for .cmd-show-archived), ui-gate pill radii, and zero stale .lbar rules
    expect(css).not.toMatch(/\.lbar\b/);
    expect(css).toMatch(/\.tb-seg-btn\s*\{[^}]*border-radius:\s*var\(--r-full\);/);
    expect(css).toMatch(/\.tb-view-toggle \.tb-seg-btn\s*\{[^}]*--drawn:\s*28px;/);
    const mobileBlock = css.slice(css.indexOf("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px)"));
    expect(mobileBlock).toMatch(/\.cmd-show-archived[^}]*min-height:\s*var\(--tap\);/);
  });

  it("Zone 1 fetches attachments on demand for cards with files, renders thumbnails (+N overflow & non-image chip), omits empty blocks, and preserves draft on tick refresh", async () => {
    const ID = {
      p1: "a".repeat(32), p2: "b".repeat(32), p3: "c".repeat(32), p4: "d".repeat(32), p5: "e".repeat(32),
      md: "1".repeat(32), zip: "2".repeat(32),
    };
    const mkFile = (id: string, name: string, kind: string, entryId: number | null = 1) => ({
      id, cardId: "M-4", entryId, name, mime: kind === "photo" ? "image/png" : "text/markdown", kind, size: 1024, author: "dev-b", authorKind: "instance", at: ago(1),
    });
    const m4Files = [
      mkFile(ID.p1, "shot-1.png", "photo"),
      mkFile(ID.p2, "shot-2.png", "photo"),
      mkFile(ID.p3, "shot-3.png", "photo"),
      mkFile(ID.p4, "shot-4.png", "photo"),
      mkFile(ID.p5, "shot-5.png", "photo"),
      mkFile(ID.md, "notes.md", "document"),
      mkFile(ID.zip, "bundle.zip", "document"),
      mkFile("not-valid-32-hex", "evil.png", "photo"),
    ];
    expect(cmd.splitAskFiles(m4Files)).toMatchObject({ total: 7 });
    expect(cmd.splitAskFiles(m4Files).images).toHaveLength(5);
    expect(cmd.splitAskFiles(m4Files).others).toHaveLength(2);

    let streamTasks: ((ev: any) => void) | null = null;
    app.appStore.set({
      streamOn: (ev: string, fn: any) => {
        if (ev === "tasks") streamTasks = fn;
        return () => { if (ev === "tasks") streamTasks = null; };
      },
    });
    let currentM4 = { ...M4, attachmentCount: 7 };
    const m3NoFiles = { ...M3, attachmentCount: 0 };
    let boardRev = 1;
    let m4Calls = 0;
    const pendingTick: { resolve?: (v: any) => void } = {};
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: boardRev, projects: [PROJECT], cards: [M1, S1, m3NoFiles, currentM4, UNASSIGNED], boardOff: [] };
      if (method === "GET" && path === "/ui/tasks/cards/M-4") {
        m4Calls++;
        if (m4Calls === 2) return new Promise((r) => { pendingTick.resolve = r; });
        return { card: currentM4, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true, comments: [], logs: [], history: [], attachments: m4Files };
      }
      return baseHandler(path, method, body);
    };
    await mount();

    // M-3 has no attachments -> no empty .cmd-ask-files block and no unnecessary detail fetch.
    expect(q('[data-ask-card="M-3"] .cmd-ask-files')).toBeNull();
    expect(requests.some((r) => r.method === "GET" && r.path === "/ui/tasks/cards/M-3")).toBe(false);
    expect(m4Calls).toBe(1);

    // M-4 has 5 valid photos + 2 docs + 1 invalid id -> 3 thumbs + "+2" overflow button + non-image file chip; invalid id ignored.
    const thumbs = qa('[data-ask-card="M-4"] .cmd-ask-thumb');
    expect(thumbs).toHaveLength(3);
    expect(thumbs[0].getAttribute("href")).toBe(`/ui/tasks/files/${ID.p1}`);
    expect(thumbs[0].getAttribute("target")).toBe("_blank");
    expect(thumbs[0].getAttribute("rel")).toContain("noopener");
    expect(thumbs[0].querySelector("img").getAttribute("src")).toBe(`/ui/tasks/files/${ID.p1}`);
    expect(thumbs[0].querySelector("img").getAttribute("alt")).toBe("shot-1.png");
    for (const thumb of thumbs) {
      const img = thumb.querySelector("img");
      expect(img.getAttribute("loading")).toBe("lazy");
      expect(img.getAttribute("decoding")).toBe("async");
    }
    const moreBtn = q('[data-ask-card="M-4"] .cmd-ask-thumb-more');
    expect(text(moreBtn)).toBe("+2");
    const otherBtn = q('[data-ask-card="M-4"] .cmd-ask-other');
    expect(text(otherBtn)).toContain("notes.md");
    expect(text(otherBtn)).toContain("+1");
    expect(q('[data-ask-card="M-4"]').textContent).not.toContain("evil.png");

    // Type draft in M-4 reply box; an unrelated board tick (M-4 unchanged) must NOT refetch /ui/tasks/cards/M-4.
    const replyInput = q('[data-ask-card="M-4"] .cmd-ask-reply input');
    replyInput.value = "Draft must survive tick";
    fire(replyInput, "input");
    await settle(2);
    expect(streamTasks).toBeTruthy();
    boardRev = 2;
    streamTasks!({ rev: 2, ids: ["M-1"] });
    await new Promise((r) => setTimeout(r, 300));
    await settle(6);
    expect(m4Calls, "unrelated board tick must not refetch unchanged Zone 1 card").toBe(1);
    expect(qa('[data-ask-card="M-4"] .cmd-ask-thumb')).toHaveLength(3);
    expect(q('[data-ask-card="M-4"] .cmd-ask-reply input').value).toBe("Draft must survive tick");

    // Real update to M-4 (bumped version) refetches once while keeping thumbnails visible (no flicker) and draft intact.
    boardRev = 3;
    currentM4 = { ...currentM4, version: 6 };
    streamTasks!({ rev: 3, ids: ["M-4"] });
    await new Promise((r) => setTimeout(r, 300));
    await settle(6);
    expect(m4Calls, "version bump on M-4 triggers on-demand refetch").toBe(2);
    expect(qa('[data-ask-card="M-4"] .cmd-ask-thumb')).toHaveLength(3);
    expect(q('[data-ask-card="M-4"] .cmd-ask-reply input').value).toBe("Draft must survive tick");
    pendingTick.resolve?.({ card: currentM4, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true, comments: [], logs: [], history: [], attachments: m4Files });
    await settle(6);
    expect(qa('[data-ask-card="M-4"] .cmd-ask-thumb')).toHaveLength(3);
    expect(q('[data-ask-card="M-4"] .cmd-ask-reply input').value).toBe("Draft must survive tick");

    // Clicking "+2" opens Quick Peek drawer on M-4.
    fire(moreBtn, "click");
    await settle(8);
    expect(q("dialog.cmd-peek-dlg")).toBeTruthy();
    expect(text(q("dialog.cmd-peek-dlg .cmd-peek-title"))).toBe("Fix Safari reply box");
    fire(q("dialog.cmd-peek-dlg .dlg-x"), "click");
    await settle(4);

    // Dropping attachmentCount to 0 prunes cached thumbnails cleanly (no stale thumbnails remain).
    boardRev = 4;
    currentM4 = { ...currentM4, attachmentCount: 0, version: 7 };
    streamTasks!({ rev: 4, ids: ["M-4"] });
    await new Promise((r) => setTimeout(r, 300));
    await settle(6);
    expect(q('[data-ask-card="M-4"] .cmd-ask-files')).toBeNull();
  });

  it("Quick Peek drawer renders comment FileList attachments and card-level FilesField (with HTML preview on admin session)", async () => {
    const ID = {
      cImg: "1".repeat(32),
      cMd: "2".repeat(32),
      cHtml: "3".repeat(32),
      cardImg: "4".repeat(32),
    };
    const mk = (id: string, name: string, kind: string, entryId: number | null) => ({
      id, cardId: "M-1", entryId, name, mime: kind === "photo" ? "image/png" : "text/plain", kind, size: 2048, author: "dev-a", authorKind: "instance", at: ago(1),
    });
    (globalThis as any).AgendPreview = { availability: () => ({ ok: true }), start: vi.fn(), stop: vi.fn(), bannerAcked: () => true, banner: () => "b", bannerAckLabel: () => "ok", bannerAckTitle: () => "t", ackBanner() {} };
    const baseHandler = handler;
    handler = (path, method, body) => {
      if (method === "GET" && path === "/ui/tasks/cards/M-1") {
        return {
          card: { ...M1, attachmentCount: 4 }, parent: null, children: [S1], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true,
          comments: [
            { id: 1, author: "dev-a", authorKind: "instance", kind: "comment", text: "Attached screenshot and design", at: ago(1) },
            { id: 2, author: "reviewer", authorKind: "instance", kind: "comment", text: "Interactive preview ready", at: ago(1) },
          ],
          logs: [], history: [],
          attachments: [
            mk(ID.cImg, "ui-shot.png", "photo", 1),
            mk(ID.cMd, "spec.md", "document", 1),
            mk(ID.cHtml, "demo.html", "document", 2),
            mk(ID.cardImg, "card-diagram.png", "photo", null),
            mk("bad-id", "blocked.png", "photo", 1),
          ],
        };
      }
      return baseHandler(path, method, body);
    };
    try {
      await mount();
      fire(q('.cmd-tcard[data-card="M-1"] .cmd-tcard-title'), "click");
      await settle(10);
      const dlg = q("dialog.cmd-peek-dlg");
      expect(dlg).toBeTruthy();

      // Card-level FilesField renders all 4 valid attachments (including unattributed card-diagram.png), excluding bad-id.
      const filesField = dlg.querySelector(".tp-files");
      expect(filesField).toBeTruthy();
      expect(text(filesField.querySelector("h3"))).toBe("Files 4");
      expect([...filesField.querySelectorAll(".tf-name")].map((el: any) => el.textContent)).toEqual(["ui-shot.png", "spec.md", "demo.html", "card-diagram.png"]);

      // Per-comment FileList renders only attachments matching each comment's entryId.
      const msgs = [...dlg.querySelectorAll(".cmd-peek-msg")];
      expect(msgs).toHaveLength(2);
      expect([...msgs[0].querySelectorAll(".cmd-peek-msg-files .tf-name")].map((el: any) => el.textContent)).toEqual(["ui-shot.png", "spec.md"]);
      const commentImg = msgs[0].querySelector(".cmd-peek-msg-files .tf-img img");
      expect(commentImg.getAttribute("src")).toBe(`/ui/tasks/files/${ID.cImg}`);
      expect([...msgs[1].querySelectorAll(".cmd-peek-msg-files .tf-name")].map((el: any) => el.textContent)).toEqual(["demo.html"]);
      expect(msgs[1].querySelector(".cmd-peek-msg-files .tf-html .btn-primary"), "admin session offers HTML Preview").toBeTruthy();
      expect(dlg.textContent).not.toContain("blocked.png");

      // Closing Quick Peek unmounts HtmlPreview cleanly via AgendPreview.stop.
      const stopSpy = (globalThis as any).AgendPreview.stop;
      fire(dlg.querySelector(".dlg-x"), "click");
      await settle(4);
      expect(stopSpy).toHaveBeenCalledWith(`taskfile:${ID.cHtml}`, "stopped", "");
    } finally {
      delete (globalThis as any).AgendPreview;
    }
  });

  it("public read-only link and guest mode show visible attachments safely without write controls or HTML preview", async () => {
    const ID = { img: "f".repeat(32), html: "9".repeat(32) };
    const visFiles = [
      { id: ID.img, cardId: "M-3", entryId: 10, name: "result.png", mime: "image/png", kind: "photo", size: 1500, author: "reviewer", authorKind: "instance", at: ago(1) },
      { id: ID.html, cardId: "M-3", entryId: 10, name: "mock.html", mime: "text/html", kind: "document", size: 2200, author: "reviewer", authorKind: "instance", at: ago(1) },
    ];
    (globalThis as any).AgendPreview = { availability: () => ({ ok: true }), start: vi.fn(), stop: vi.fn(), bannerAcked: () => true, banner: () => "b", bannerAckLabel: () => "ok", bannerAckTitle: () => "t", ackBanner() {} };
    const m3WithFiles = { ...M3, attachmentCount: 2 };
    const setupHandler = () => {
      handler = (path) => {
        if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [PROJECT], cards: [M1, m3WithFiles], boardOff: [] };
        if (path.startsWith("/ui/tasks/work")) return { instances: [{ name: "reviewer", doing: [], blocked: [], review: [m3WithFiles], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] }] };
        if (path === "/ui/tasks/cards/M-3") {
          return {
            card: m3WithFiles, parent: null, children: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: true,
            comments: [{ id: 10, author: "reviewer", authorKind: "instance", kind: "comment", text: "Uploaded preview", at: ago(1) }],
            logs: [], history: [], attachments: visFiles,
          };
        }
        return {};
      };
    };

    try {
      // 1. Public read-only link (non-admin): thumbnails + FilesField shown, write controls & HTML Preview strictly hidden.
      (globalThis as any).document.body.dataset.publicLink = "1";
      app.applyStatus({ uptime: 1, instances: [] });
      setupHandler();
      await mount();
      expect(q('[data-ask-card="M-3"] .cmd-ask-actions')).toBeNull();
      expect(qa('[data-ask-card="M-3"] .cmd-ask-thumb')).toHaveLength(1);
      expect(q('[data-ask-card="M-3"] .cmd-ask-thumb').getAttribute("href")).toBe(`/ui/tasks/files/${ID.img}`);
      fire(q('[data-ask-card="M-3"] .cmd-ask-watch'), "click");
      await settle(10);
      const pubDlg = q("dialog.cmd-peek-dlg");
      expect(pubDlg.querySelector(".cmd-peek-foot")).toBeNull();
      expect(pubDlg.querySelector(".tp-files")).toBeTruthy();
      expect(pubDlg.querySelector(".cmd-peek-msg-files .tf-img img").getAttribute("src")).toBe(`/ui/tasks/files/${ID.img}`);
      expect(pubDlg.querySelector(".tf-html"), "public non-admin link must never offer HTML preview").toBeNull();
      expect(pubDlg.querySelectorAll("a.tf-dl").length).toBeGreaterThanOrEqual(2);

      // 2. Guest session (data-tier=guest): attachments visible, write controls strictly hidden.
      delete (globalThis as any).document.body.dataset.publicLink;
      (globalThis as any).document.body.dataset.tier = "guest";
      app.applyStatus({ uptime: 1, instances: [{ name: "reviewer", status: "running", state: "working", execution_state: "working" }] });
      setupHandler();
      await mount();
      expect(q('[data-ask-card="M-3"] .cmd-ask-actions')).toBeNull();
      expect(qa('[data-ask-card="M-3"] .cmd-ask-thumb')).toHaveLength(1);
      fire(q('[data-ask-card="M-3"] .cmd-ask-watch'), "click");
      await settle(10);
      const guestDlg = q("dialog.cmd-peek-dlg");
      expect(guestDlg.querySelector(".cmd-peek-foot")).toBeNull();
      expect(guestDlg.querySelector(".cmd-peek-live .btn-danger")).toBeNull();
      expect(guestDlg.querySelector(".tp-files")).toBeTruthy();
    } finally {
      delete (globalThis as any).AgendPreview;
    }
  });

  it("waiting card thumbnails always set loading='lazy' and decoding='async' while keeping the 4-thumbnail cap", async () => {
    const mkImg = (ch: string, idx: number) => ({
      id: ch.repeat(32), cardId: "M-4", entryId: 1, name: `thumb-${idx}.png`,
      mime: "image/png", kind: "photo", size: 512, author: "dev-b", authorKind: "instance", at: ago(1),
    });
    const four = [mkImg("a", 1), mkImg("b", 2), mkImg("c", 3), mkImg("d", 4)];
    await p.mount(h(cmd.AskCard, {
      card: M4, files: four, writable: true, busy: false,
      onReply: async () => true, onConfirm: async () => true, onSendBack: async () => true, onPeek: () => {},
    }));
    await settle(4);
    const imgs4 = qa('[data-ask-card="M-4"] .cmd-ask-thumb img');
    expect(imgs4).toHaveLength(4);
    expect(q('[data-ask-card="M-4"] .cmd-ask-thumb-more')).toBeNull();
    for (const img of imgs4) {
      expect(img.getAttribute("loading")).toBe("lazy");
      expect(img.getAttribute("decoding")).toBe("async");
    }

    // 5 images stay capped at 3 thumbnails + "+2" overflow chip, with lazy + async on every <img>.
    const five = [...four, mkImg("e", 5)];
    await p.unmount();
    await p.mount(h(cmd.AskCard, {
      card: M4, files: five, writable: true, busy: false,
      onReply: async () => true, onConfirm: async () => true, onSendBack: async () => true, onPeek: () => {},
    }));
    await settle(4);
    const imgs5 = qa('[data-ask-card="M-4"] .cmd-ask-thumb img');
    expect(imgs5).toHaveLength(3);
    expect(text(q('[data-ask-card="M-4"] .cmd-ask-thumb-more'))).toBe("+2");
    for (const img of imgs5) {
      expect(img.getAttribute("loading")).toBe("lazy");
      expect(img.getAttribute("decoding")).toBe("async");
    }
  });

  it("AgentLane inline Steer sends steer: true and reports honest toast outcomes for every server steer state and error", async () => {
    let sendReply: () => unknown = () => ({ sent: true, messageId: "web-1", steer: "added" });
    const baseHandler = handler;
    handler = (path, method, body) => (method === "POST" && path === "/ui/send" ? sendReply() : baseHandler(path, method, body));
    await mount();

    const clearToasts = async () => {
      for (const el of qa(".toasts .toast")) fire(el, "click");
      await settle(2);
    };
    const sendInlineSteer = async (msg: string) => {
      if (!q('[data-lane="dev-a"] .cmd-lane-steer')) {
        const steerToggle = qa('[data-lane="dev-a"] .cmd-lane-ctrl button').find((b) => text(b) === "Steer");
        fire(steerToggle, "click");
        await settle(4);
      }
      const steerIn = q('[data-lane="dev-a"] .cmd-lane-steer input');
      steerIn.value = msg;
      fire(steerIn, "input");
      await settle(2);
      fire(q('[data-lane="dev-a"] .cmd-lane-steer .btn-primary'), "click");
      await settle(6);
    };

    const cases: Array<{ reply: Record<string, unknown>; cls: "ok" | "err"; expected: string; notExpected?: string }> = [
      { reply: { sent: true, messageId: "web-1", steer: "added" }, cls: "ok", expected: "dev-a: added to the running turn." },
      { reply: { sent: true, messageId: "web-2", steer: "sent" }, cls: "ok", expected: "dev-a: sent into the running turn." },
      { reply: { sent: true, messageId: "web-3", steer: "interrupted" }, cls: "err", expected: "dev-a: the running turn stopped; the message goes next." },
      { reply: { sent: true, messageId: "web-4", steer: "unsupported" }, cls: "err", expected: "dev-a: this agent doesn't take interjections, so the message is queued.", notExpected: "added to the running turn" },
      { reply: { sent: true, messageId: "web-5", steer: "held" }, cls: "err", expected: "dev-a: someone else's turn is running, so the message is queued." },
      { reply: { sent: true, messageId: "web-6", steer: "held_unverified" }, cls: "err", expected: "dev-a: interjecting isn't verified for this CLI release, so the message is queued." },
      { reply: { sent: true, messageId: "web-7", steer: "refused" }, cls: "err", expected: "dev-a: the interjection was refused. It goes as the next message." },
      { reply: { sent: true, messageId: "web-8" }, cls: "ok", expected: "dev-a: message sent.", notExpected: "added to the running turn" },
    ];

    for (const [idx, c] of cases.entries()) {
      await clearToasts();
      sendReply = () => c.reply;
      const beforeCount = requests.filter((r) => r.method === "POST" && r.path === "/ui/send").length;
      await sendInlineSteer(`inline steer ${idx}`);
      const sends = requests.filter((r) => r.method === "POST" && r.path === "/ui/send");
      expect(sends).toHaveLength(beforeCount + 1);
      expect(sends.at(-1)?.body).toMatchObject({ instance: "dev-a", message: `inline steer ${idx}`, steer: true });
      const toastEl = qa(".toasts .toast").at(-1);
      expect(toastEl, `toast for ${String(c.reply.steer ?? "plain")}`).toBeTruthy();
      expect(toastEl.className).toContain(`toast ${c.cls}`);
      expect(text(toastEl)).toBe(c.expected);
      if (c.notExpected) expect(text(toastEl)).not.toContain(c.notExpected);
      // Accepted sends (including queued) clear and close the inline steer bar to avoid duplicate sends.
      expect(q('[data-lane="dev-a"] .cmd-lane-steer')).toBeNull();
    }

    // Delivery failure: renders error toast, keeps steer bar open, and preserves the typed draft.
    await clearToasts();
    sendReply = () => ({ __status: 503, reason: "instance_stopped", error: "Instance stopped" });
    await sendInlineSteer("keep me on error");
    const errToast = qa(".toasts .toast").at(-1);
    expect(errToast.className).toContain("toast err");
    expect(text(errToast)).toContain("Could not send to dev-a:");
    expect(text(errToast)).toContain("stopped or removed");
    expect(q('[data-lane="dev-a"] .cmd-lane-steer input')?.value).toBe("keep me on error");
  });

  it("Quick Peek drawer Steer sends steer: true, reports honest outcomes, and preserves draft on error", async () => {
    let sendReply: () => unknown = () => ({ sent: true, messageId: "web-q1", steer: "added" });
    const baseHandler = handler;
    handler = (path, method, body) => (method === "POST" && path === "/ui/send" ? sendReply() : baseHandler(path, method, body));
    await mount();
    fire(q('.cmd-tcard[data-card="M-1"] .cmd-tcard-title'), "click");
    await settle(10);
    const dlg = q("dialog.cmd-peek-dlg");
    expect(dlg).toBeTruthy();

    const clearToasts = async () => {
      for (const el of qa(".toasts .toast")) fire(el, "click");
      await settle(2);
    };
    const sendPeekSteer = async (msg: string) => {
      const footInput = dlg.querySelector(".cmd-peek-foot input");
      footInput.value = msg;
      fire(footInput, "input");
      await settle(2);
      const steerBtn = [...dlg.querySelectorAll(".cmd-peek-foot button")].find((b: any) => text(b) === "Steer");
      fire(steerBtn, "click");
      await settle(6);
    };

    // 1. Added into running turn.
    await clearToasts();
    sendReply = () => ({ sent: true, messageId: "web-q1", steer: "added" });
    await sendPeekSteer("check header contrast");
    expect(requests.filter((r) => r.method === "POST" && r.path === "/ui/send").at(-1)?.body).toMatchObject({
      instance: "dev-a",
      message: "check header contrast",
      steer: true,
    });
    expect(qa(".toasts .toast").at(-1).className).toContain("toast ok");
    expect(text(qa(".toasts .toast").at(-1))).toBe("dev-a: added to the running turn.");
    expect(dlg.querySelector(".cmd-peek-foot input").value).toBe("");

    // 2. Not supported -> queued notice toast, draft cleared because server accepted & queued it.
    await clearToasts();
    sendReply = () => ({ sent: true, messageId: "web-q2", steer: "unsupported" });
    await sendPeekSteer("after this turn check mobile");
    expect(requests.filter((r) => r.method === "POST" && r.path === "/ui/send").at(-1)?.body).toMatchObject({
      instance: "dev-a",
      message: "after this turn check mobile",
      steer: true,
    });
    expect(qa(".toasts .toast").at(-1).className).toContain("toast err");
    expect(text(qa(".toasts .toast").at(-1))).toBe("dev-a: this agent doesn't take interjections, so the message is queued.");
    expect(dlg.querySelector(".cmd-peek-foot input").value).toBe("");

    // 3. Held (someone else's running turn) -> queued notice toast.
    await clearToasts();
    sendReply = () => ({ sent: true, messageId: "web-q3", steer: "held" });
    await sendPeekSteer("wait my turn");
    expect(qa(".toasts .toast").at(-1).className).toContain("toast err");
    expect(text(qa(".toasts .toast").at(-1))).toBe("dev-a: someone else's turn is running, so the message is queued.");
    expect(dlg.querySelector(".cmd-peek-foot input").value).toBe("");

    // 4. Failure ({ sent: false } or 500 error) -> error toast and draft stays in Quick Peek input.
    await clearToasts();
    sendReply = () => ({ __status: 500, error: "Gateway unavailable" });
    await sendPeekSteer("do not lose this text");
    expect(qa(".toasts .toast").at(-1).className).toContain("toast err");
    expect(text(qa(".toasts .toast").at(-1))).toBe("Could not send to dev-a: Gateway unavailable");
    expect(dlg.querySelector(".cmd-peek-foot input").value).toBe("do not lose this text");
  });

  it("steerAgent and steerFeedback localize all steer outcomes and errors in zh-TW and handle network/sent:false failures", async () => {
    i18n.setLang("zh-TW");
    const zhCases: Array<[string | null, boolean, string]> = [
      ["added", true, "dev-a：已加進進行中的這一輪。"],
      ["sent", true, "dev-a：已送進進行中的這一輪。"],
      ["interrupted", false, "dev-a：已中斷進行中的這一輪，訊息接著送出。"],
      ["unsupported", false, "dev-a：這個 Agent 不支援插話，訊息已排隊。"],
      ["held", false, "dev-a：無法插話，進行中的這一輪是別人的，訊息已排隊。"],
      ["held_unverified", false, "dev-a：無法插話，這個 CLI 版本尚未驗證插話，訊息已排隊。"],
      ["refused", false, "dev-a：插話被拒絕，改在下一輪送出。"],
      [null, true, "dev-a：已送出訊息。"],
    ];
    for (const [steer, ok, expected] of zhCases) {
      expect(cmd.steerFeedback("dev-a", { ok: true, steer })).toEqual({ ok, text: expected });
    }

    // Machine-limit localized failure formats {0} and {1} cleanly without raw placeholders.
    const limitFb = cmd.steerFeedback("dev-a", {
      ok: false,
      reason: "machine_limit",
      error: "limit",
      data: { limit: 2, holders: [{ name: "win-1" }, { name: "win-2", unknown: true }] },
    });
    expect(limitFb.ok).toBe(false);
    expect(limitFb.text).toContain("無法送出給 dev-a：");
    expect(limitFb.text).toContain("win-1, win-2（結果未知）");
    expect(limitFb.text).not.toContain("{0}");

    // HTTP 200 with { sent: false } without error falls back cleanly (never "HTTP 200").
    const rFalse = await cmd.steerAgent("dev-a", "hi", async () => ({ ok: true, status: 200, json: async () => ({ sent: false }) }));
    expect(rFalse.ok).toBe(false);
    expect(rFalse.error).toBe("");
    expect(cmd.steerFeedback("dev-a", rFalse).text).not.toContain("HTTP 200");

    // Thrown network error returns ok: false with error message.
    const rNet = await cmd.steerAgent("dev-a", "hi", async () => { throw new Error("network down"); });
    expect(rNet).toEqual({ ok: false, error: "network down" });
    expect(cmd.steerFeedback("dev-a", rNet)).toEqual({ ok: false, text: "無法送出給 dev-a：network down" });
  });

  it("M-5633: useAskFiles deletes inactive card keys and ignores late completions/rejections after remove and re-add", async () => {
    const trackedMaps = new Set<Map<unknown, unknown>>();
    const origMapSet = Map.prototype.set;
    const setSpy = vi.spyOn(Map.prototype, "set").mockImplementation(function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
      if (typeof k === "string" && k.startsWith("M-churn-")) trackedMaps.add(this);
      return origMapSet.call(this, k, v);
    });

    type Deferred = { resolve: (v: unknown) => void; reject: (e: unknown) => void };
    const inflight: Record<string, Deferred[]> = {};
    const baseHandler = handler;
    handler = (path, method, body) => {
      const m = /^\/ui\/tasks\/cards\/(M-churn-\d+)$/.exec(path);
      if (m) {
        return new Promise((resolve, reject) => {
          (inflight[m[1]] ??= []).push({ resolve, reject });
        });
      }
      return baseHandler(path, method, body);
    };

    let latestFiles: Record<string, any[]> = {};
    function Probe({ asks }: { asks: any[] }) {
      latestFiles = cmd.useAskFiles(asks);
      return h("div", { class: "ask-probe" }, JSON.stringify(Object.keys(latestFiles).sort()));
    }

    const askCard = (id: string, version = 1) => card({ id, status: "review", waitsForPerson: true, attachmentCount: 1, version, updatedAt: ago(1) });
    const f = (id: string, name: string) => ({ id, name, kind: "file" });

    try {
      // 1. Mount with M-churn-1 and M-churn-2 -> both fetches in flight.
      const c1 = askCard("M-churn-1", 1);
      const c2 = askCard("M-churn-2", 1);
      await p.mount(h(Probe, { asks: [c1, c2] }));
      await settle(4);
      expect(inflight["M-churn-1"]).toHaveLength(1);
      expect(inflight["M-churn-2"]).toHaveLength(1);
      expect(trackedMaps.size).toBeGreaterThanOrEqual(2); // askFilesKey + askFilesToken

      // 2. Remove both cards -> internal Maps must delete inactive keys (zero retention).
      await p.mount(h(Probe, { asks: [] }));
      await settle(4);
      for (const m of trackedMaps) {
        expect(m.size, "inactive keys must be deleted from internal Maps").toBe(0);
      }

      // 3. Re-add M-churn-1 and M-churn-2 -> second fetches start with fresh unique tokens.
      await p.mount(h(Probe, { asks: [c1, c2] }));
      await settle(4);
      expect(inflight["M-churn-1"]).toHaveLength(2);
      expect(inflight["M-churn-2"]).toHaveLength(2);

      // 4. Resolve NEW fetches first with fresh attachments.
      inflight["M-churn-1"][1].resolve({ attachments: [f("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "fresh-1.txt")] });
      inflight["M-churn-2"][1].resolve({ attachments: [f("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "fresh-2.txt")] });
      await settle(4);
      expect(latestFiles["M-churn-1"]?.map((x) => x.name)).toEqual(["fresh-1.txt"]);
      expect(latestFiles["M-churn-2"]?.map((x) => x.name)).toEqual(["fresh-2.txt"]);

      // 5. Late completion from pre-removal M-churn-1 must NOT overwrite fresh-1.txt;
      //    late rejection from pre-removal M-churn-2 must NOT clear askFilesKey or trigger a refetch on next render.
      inflight["M-churn-1"][0].resolve({ attachments: [f("cccccccccccccccccccccccccccccccc", "stale-1.txt")] });
      inflight["M-churn-2"][0].reject(new Error("stale network failure"));
      await settle(6);
      expect(latestFiles["M-churn-1"]?.map((x) => x.name)).toEqual(["fresh-1.txt"]);
      expect(latestFiles["M-churn-2"]?.map((x) => x.name)).toEqual(["fresh-2.txt"]);

      // Re-rendering with same c1/c2 must not re-fetch M-churn-2 (proving stale rejection did not delete its key).
      await p.mount(h(Probe, { asks: [c1, c2] }));
      await settle(4);
      expect(inflight["M-churn-2"]).toHaveLength(2);

      // 6. Churn several more cards and remove all -> Maps stay empty after cleanup.
      const batch = [askCard("M-churn-3"), askCard("M-churn-4"), askCard("M-churn-5")];
      await p.mount(h(Probe, { asks: batch }));
      await settle(4);
      await p.mount(h(Probe, { asks: [] }));
      await settle(4);
      for (const m of trackedMaps) {
        expect(m.size, "all churned inactive keys removed").toBe(0);
      }
      expect(latestFiles).toEqual({});
    } finally {
      setSpy.mockRestore();
    }
  });
});
