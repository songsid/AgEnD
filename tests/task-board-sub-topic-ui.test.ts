/**
 * Native task board <-> sub-topic frontend integration:
 *  - Pure helpers: eligible parent filtering (no Windows, no depth-1 sub-topics), parent-grouped assignee choices
 *    (open sub-topics indented under parent; archived filtered unless currently assigned)
 *  - Card Detail page & Quick Peek drawer: Start sub-topic form, bound status bar (parent › title, state, branch,
 *    chat link, Archive / Reopen), linked completion prompt (default archive toggle + shared-card warning)
 *  - Fleet Command view: nested parent -> child sub-topic swimlanes (↳, branch, expand/collapse, steer/stop/archive),
 *    archived sub-topic filtering in both "project" and "all" scopes (retained with Archived tag + Reopen only when
 *    unfinished cards remain)
 *  - Zone 1 & Home Waiting: `parent › sub-topic` badge + inline archived reopen toggle on blocked replies
 *  - Read-only public link and guest strict hiding + zero inline style attributes (CSP)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let p: AppPage;
let app: any, nav: any, fleet: any, cmd: any, subUi: any, cardUi: any, i18n: any;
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
  unmetDeps: [], commentCount: 0, attachmentCount: 0, newCommentCount: 0, lastComment: null, ...over,
});

const PROJECT = { id: 1, name: "Sub-topic Demo", description: "Native sub-topics", archived: false, leadInstance: "dev-a", sort: 1, createdAt: ago(20) };

const INSTANCES = [
  { name: "dev-a", status: "running", state: "idle", execution_state: "idle", discord_sub_topics: true },
  { name: "dev-b", status: "running", state: "idle", execution_state: "idle" },
  { name: "win-agent", status: "running", runtime: "windows", state: "idle", execution_state: "idle" },
  {
    name: "dev-a-sub1", status: "running", state: "working", execution_state: "working", parent: "dev-a",
    sub_topic: { title: "Refactor auth", state: "open", branch: "sub/dev-a/refactor-auth", folder: "worktree", started_at: "2026-12-24T01:00:00.000Z" },
  },
  {
    name: "dev-a-sub2", status: "paused", state: "idle", execution_state: "idle", parent: "dev-a",
    sub_topic: { title: "Empty archived thread", state: "archived", branch: "sub/dev-a/old", folder: "worktree", started_at: "2026-12-20T01:00:00.000Z" },
  },
  {
    name: "dev-a-sub3", status: "paused", state: "idle", execution_state: "idle", parent: "dev-a",
    sub_topic: { title: "Archived with open work", state: "archived", branch: "sub/dev-a/stuck", folder: "worktree", started_at: "2026-12-21T01:00:00.000Z" },
  },
];

const M1 = card({ id: "M-1", title: "Unbound main task", status: "open", assignee: "dev-a", sort: 1 });
const M2 = card({
  id: "M-2", title: "Bound active task", status: "review", assignee: "dev-a-sub1", waitsForPerson: true, result: "Auth refactor ready", sort: 2,
  subTopic: { name: "dev-a-sub1", parent: "dev-a", title: "Refactor auth", state: "open", branch: "sub/dev-a/refactor-auth", folder: "worktree" },
});
const M3 = card({
  id: "M-3", title: "Blocked on archived sub-topic", status: "blocked", assignee: "dev-a-sub3", waitsForPerson: true, blockedReason: "Confirm migration flag?", sort: 3,
  subTopic: { name: "dev-a-sub3", parent: "dev-a", title: "Archived with open work", state: "archived", branch: "sub/dev-a/stuck", folder: "worktree" },
});

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/fleet", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  app = await import("/assets/app-store.js");
  nav = await import("/assets/app-nav.js");
  i18n = await import("/assets/app-i18n.js");
  fleet = await import("/ui/js/panel-fleet.js");
  cmd = await import("/ui/js/fleet-task-command.js");
  subUi = await import("/ui/js/fleet-task-sub-topic.js");
  cardUi = await import("/ui/js/fleet-task-card.js");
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
  handler = (path) => {
    if (path.startsWith("/ui/tasks/board")) return { rev: 1, projects: [PROJECT], cards: [M1, M2, M3], boardOff: [] };
    if (path.startsWith("/ui/tasks/work")) {
      return {
        instances: [
          { name: "dev-a", doing: [], blocked: [], review: [], ready: [M1], waiting: [], mains: [], sentBack: [], newComments: [] },
          { name: "dev-a-sub1", doing: [], blocked: [], review: [M2], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
          { name: "dev-a-sub2", doing: [], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
          { name: "dev-a-sub3", doing: [], blocked: [M3], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
        ],
      };
    }
    if (path === "/ui/tasks/cards/M-1") return { card: M1, parent: null, children: [], comments: [], logs: [], history: [], watchers: [], inheritedWatchers: [], leader: { name: "dev-a", via: "project" }, followsProgress: true, attachments: [] };
    if (path === "/ui/tasks/cards/M-2") return { card: M2, parent: null, children: [], comments: [], logs: [], history: [], watchers: [], inheritedWatchers: [], leader: { name: "dev-a", via: "project" }, followsProgress: true, attachments: [] };
    if (path === "/ui/tasks/cards/M-1/sub-topic") return { ok: true, child: "dev-a-sub4", card: { ...M1, assignee: "dev-a-sub4", subTopic: { name: "dev-a-sub4", parent: "dev-a", title: "M-1 Unbound main task", state: "open", branch: "sub/dev-a/m-1" } }, notes: [] };
    if (path === "/ui/tasks/cards/M-2/move") return { card: { ...M2, status: "done" }, notes: [] };
    if (path === "/ui/tasks/cards/M-3/move") return { card: { ...M3, status: "claimed" }, notes: [] };
    if (path === "/ui/sub-topics/reopen") return { ok: true };
    if (path.startsWith("/ui/workspace")) return { repo: true };
    return {};
  };
  app.applyStatus({ uptime: 1, instances: INSTANCES });
});

const q = (sel: string) => p.root.querySelector(sel);
const qa = (sel: string) => [...p.root.querySelectorAll(sel)] as any[];
const text = (el: any): string => (el ? el.childNodes.map((n: any) => (n.nodeType === 3 ? n.textContent : text(n)) ?? "").map((s: string) => s.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ") : "");

async function mountProject(display: Record<string, unknown> = { view: "command" }) {
  await p.unmount();
  (globalThis as any).localStorage.setItem("agend_tasks_project", "1");
  (globalThis as any).localStorage.setItem("agend_tasks_display", JSON.stringify(display));
  await p.mount(h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|sub-${++mounts}|en` }));
  await settle(10);
}

describe("Task sub-topic pure helpers", () => {
  it("excludes Windows Agents and sub-topics from eligible parent list", () => {
    const parents = subUi.eligibleSubTopicParents(INSTANCES).map((i: any) => i.name);
    expect(parents).toEqual(["dev-a", "dev-b"]);
    expect(subUi.defaultSubTopicParent(M2, INSTANCES, "dev-b")).toBe("dev-a");
    expect(subUi.defaultSubTopicParent({ assignee: null }, INSTANCES, "dev-b")).toBe("dev-b");
  });

  it("groups open sub-topics under their parent Agent and filters archived sub-topics unless currently assigned", () => {
    const normal = subUi.groupedAssigneeChoices(INSTANCES, null, []);
    expect(normal.map((c: any) => [c.name, c.label])).toEqual([
      ["dev-a", "dev-a"],
      ["dev-a-sub1", "↳ Refactor auth"],
      ["dev-b", "dev-b"],
      ["win-agent", "win-agent"],
    ]);

    // When a card is already assigned to an archived sub-topic, preserve it clearly marked as archived.
    const withArchived = subUi.groupedAssigneeChoices(INSTANCES, "dev-a-sub3", []);
    const archivedItem = withArchived.find((c: any) => c.name === "dev-a-sub3");
    expect(archivedItem).toBeTruthy();
    expect(archivedItem.archived).toBe(true);
    expect(archivedItem.label).toContain("archived");
    // Unassigned archived sub-topic (dev-a-sub2) stays filtered out.
    expect(withArchived.some((c: any) => c.name === "dev-a-sub2")).toBe(false);

    // assigneeItems reuses the grouped order.
    const items = cardUi.assigneeItems(M3, INSTANCES.map((i) => i.name), [], () => {}, INSTANCES);
    expect(items.some((x: any) => x.key === "n:dev-a-sub1" && x.label === "↳ Refactor auth")).toBe(true);
    expect(items.some((x: any) => x.key === "n:dev-a-sub2")).toBe(false);
    expect(items.some((x: any) => x.key === "n:dev-a-sub3" && x.checked === true)).toBe(true);
  });

  it("agentLanesOf nests sub-topics under parent and filters empty archived sub-topics in both scopes", () => {
    const work = [
      { name: "dev-a", doing: [], blocked: [], review: [], ready: [M1], waiting: [], mains: [], sentBack: [], newComments: [] },
      { name: "dev-a-sub1", doing: [], blocked: [], review: [M2], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
      { name: "dev-a-sub2", doing: [], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
      { name: "dev-a-sub3", doing: [], blocked: [M3], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
    ];
    for (const scope of ["project", "all"]) {
      const lanes = cmd.agentLanesOf({ work, cards: [M1, M2, M3], instances: INSTANCES, exec: { "dev-a-sub1": "working" }, awaiting: {}, scope });
      // No top-level sub-topic lanes at all!
      expect(lanes.map((l: any) => l.name)).toEqual(["dev-a"]);
      const subNames = lanes[0].subLanes.map((s: any) => s.name);
      // dev-a-sub1 (open) and dev-a-sub3 (archived WITH unfinished M-3) are nested; empty archived dev-a-sub2 is filtered out!
      expect(subNames).toEqual(["dev-a-sub1", "dev-a-sub3"]);
    }
  });
});

describe("Fleet Command, Card Detail, Quick Peek, and Public Read-Only UI", () => {
  it("renders nested sub-topic swimlanes, Zone 1 parent › sub-topic badges, inline archived reopen, and linked confirm prompt", async () => {
    await mountProject({ view: "command" });

    // Zone 1 AskCard shows `dev-a › Refactor auth` + branch badge on M-2, and inline reopen checkbox on archived M-3.
    const m2Badge = q('[data-ask-card="M-2"] [data-ask-sub="dev-a-sub1"]');
    expect(m2Badge).toBeTruthy();
    expect(text(m2Badge)).toContain("dev-a › Refactor auth");
    expect(text(m2Badge)).toContain("sub/dev-a/refactor-auth");

    const m3Reopen = q('[data-ask-card="M-3"] .cmd-ask-reopen input');
    expect(m3Reopen).toBeTruthy();
    expect(m3Reopen.checked).toBe(true);

    // Inline reply on M-3 sends reopenSubTopic: true.
    const m3Input = q('[data-ask-card="M-3"] .cmd-ask-reply input');
    m3Input.value = "Yes, enable flag";
    fire(m3Input, "input");
    await settle(4);
    fire(q('[data-ask-card="M-3"] .cmd-ask-reply button'), "click");
    await settle(8);
    const m3Move = requests.find((r) => r.path === "/ui/tasks/cards/M-3/move");
    expect(m3Move?.body).toMatchObject({ to: "claimed", comment: "Yes, enable flag", reopenSubTopic: true });

    // Confirming M-2 (bound open sub-topic) opens linked archive confirmation dialog; unchecking sends closeSubTopic: false.
    fire(q('[data-ask-card="M-2"] .cmd-btn-ok'), "click");
    await settle(6);
    const moveDlg = q("dialog.tb-sub-move-dlg");
    expect(moveDlg).toBeTruthy();
    const closeChk = moveDlg.querySelector('input[type="checkbox"]');
    expect(closeChk.checked).toBe(true);
    closeChk.checked = false;
    fire(closeChk, "change");
    await settle(4);
    fire(moveDlg.querySelector(".btn-primary"), "click");
    await settle(8);
    const m2Move = requests.find((r) => r.path === "/ui/tasks/cards/M-2/move");
    expect(m2Move?.body).toMatchObject({ to: "done", closeSubTopic: false });

    // Nested sub-topic swimlanes under dev-a: open dev-a-sub1 and archived-with-work dev-a-sub3; dev-a-sub2 is absent.
    const parentLane = q('.cmd-lane[data-lane="dev-a"]');
    expect(parentLane).toBeTruthy();
    expect(parentLane.querySelector('[data-sublane-of="dev-a"][data-lane="dev-a-sub1"]')).toBeTruthy();
    expect(parentLane.querySelector('[data-sublane-of="dev-a"][data-lane="dev-a-sub3"] .cmd-sublane-reopen')).toBeTruthy();
    expect(q('[data-lane="dev-a-sub2"]')).toBeNull();

    // Collapse / expand toggle works.
    const toggle = parentLane.querySelector(".cmd-lane-subtoggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fire(toggle, "click");
    await settle(4);
    expect(parentLane.querySelector(".cmd-lane-subs")).toBeNull();
    fire(toggle, "click");
    await settle(4);
    expect(parentLane.querySelector(".cmd-lane-subs")).toBeTruthy();

    // Zero inline style attributes (CSP check).
    expect(qa("[style]")).toEqual([]);
  });

  it("opens Start sub-topic form from Card Detail page and submits POST /ui/tasks/cards/:id/sub-topic", async () => {
    (globalThis as any).history.replaceState(null, "", "/ui/fleet?card=M-1");
    await mountProject({ view: "board" });
    const startBtn = q(".tb-sub-start-btn");
    expect(startBtn).toBeTruthy();
    fire(startBtn, "click");
    await settle(6);

    const dlg = q("dialog.tb-sub-start-dlg");
    expect(dlg).toBeTruthy();
    // Parent select excludes win-agent and sub-topics!
    const parentOpts = [...dlg.querySelectorAll("select option")].map((o: any) => o.value);
    expect(parentOpts).toEqual(["dev-a", "dev-b"]);

    fire(dlg.querySelector(".btn-primary"), "click");
    await settle(8);
    const startReq = requests.find((r) => r.path === "/ui/tasks/cards/M-1/sub-topic");
    expect(startReq).toBeTruthy();
    expect(startReq?.body.parent).toBe("dev-a");
    expect(startReq?.body.title).toContain("M-1");
  });

  it("strictly hides Start, Archive, Reopen, and Steer controls over public read-only link and guest sessions", async () => {
    (globalThis as any).document.body.dataset.publicLink = "1";
    await mountProject({ view: "command" });

    expect(q(".tb-sub-start-btn")).toBeNull();
    expect(q(".cmd-sublane-archive")).toBeNull();
    expect(q(".cmd-sublane-reopen")).toBeNull();
    expect(q(".cmd-ask-reopen")).toBeNull();
    expect(q(".cmd-lane-ctrl")).toBeNull();

    // Open Quick Peek on M-2 -> bound bar is visible read-only, with ZERO write buttons.
    fire(q('[data-ask-card="M-2"] .cmd-ask-title'), "click");
    await settle(8);
    expect(q('[data-sub-topic-bar="dev-a-sub1"]')).toBeTruthy();
    expect(q(".tb-sub-archive")).toBeNull();
    expect(q(".tb-sub-reopen")).toBeNull();
    expect(q(".tb-sub-start-btn")).toBeNull();
  });

  it("uses parentFallback when doneCloseCheck parent is empty and preserves reopenSubTopic across 409 conflict retry", async () => {
    const M9 = card({
      id: "M-9", title: "Orphan parent sub-topic", status: "review", assignee: "orphan-sub", waitsForPerson: true, version: 2, sort: 9,
      subTopic: { name: "orphan-sub", parent: null, title: "Orphan topic", state: "open" },
    });
    const M10 = card({
      id: "M-10", title: "Conflict send-back card", status: "review", assignee: "dev-a-sub3", waitsForPerson: true, version: 2, sort: 10,
      subTopic: { name: "dev-a-sub3", parent: "dev-a", title: "Archived with open work", state: "archived", branch: "sub/dev-a/stuck", folder: "worktree" },
    });
    handler = (path) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: 10, projects: [PROJECT], cards: [M9, M10], boardOff: [] };
      if (path.startsWith("/ui/tasks/work")) return { instances: [{ name: "dev-a", doing: [], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] }] };
      if (path === "/ui/tasks/cards/M-10") return { card: { ...M10, version: 3 }, parent: null, children: [], comments: [], logs: [], history: [], watchers: [], inheritedWatchers: [], leader: null, followsProgress: false, attachments: [] };
      return {};
    };
    await mountProject({ view: "command" });

    // 1. Click Confirm on M-9 -> checkbox label uses fallback "its parent agent", not trailing "to ".
    fire(q('[data-ask-card="M-9"] .cmd-btn-ok'), "click");
    await settle(6);
    const doneDlg = q("dialog.tb-sub-move-dlg");
    expect(doneDlg).toBeTruthy();
    expect(text(doneDlg)).toContain("its parent agent");
    fire(doneDlg.querySelector("button.btn:not(.btn-primary)"), "click");
    await settle(6);

    // 2. Send back M-10 (archived sub-topic), uncheck reopenSubTopic -> server returns 409 on first move, retry preserves reopenSubTopic: false!
    let m10Moves = 0;
    const prevFetch = (globalThis as any).fetch;
    (globalThis as any).fetch = async (url: string, init?: any) => {
      const u = new URL(url, "http://127.0.0.1:19280");
      if (u.pathname === "/ui/tasks/cards/M-10/move") {
        m10Moves++;
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        requests.push({ method: init?.method || "POST", path: u.pathname, body });
        if (m10Moves === 1) {
          return { ok: false, status: 409, text: async () => JSON.stringify({ error: "conflict", code: "conflict" }), json: async () => ({ error: "conflict", code: "conflict" }) };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ card: { ...M10, version: 3, status: "claimed" }, notes: [] }), json: async () => ({ card: { ...M10, version: 3, status: "claimed" }, notes: [] }) };
      }
      return prevFetch(url, init);
    };
    try {
      fire(q('[data-ask-card="M-10"] .cmd-ask-actions button:not(.cmd-btn-ok)'), "click");
      await settle(6);
      const backDlg = q("dialog.tb-sub-move-dlg");
      expect(backDlg).toBeTruthy();
      const ta = backDlg.querySelector("textarea");
      ta.value = "Fix edge case";
      fire(ta, "input");
      const chk = backDlg.querySelector('input[type="checkbox"]');
      chk.checked = false;
      fire(chk, "change");
      await settle(4);
      fire(backDlg.querySelector(".btn-primary"), "click");
      await settle(10);

      // Conflict retry dialog opens; confirm sending again.
      const retryDlg = q("dialog");
      expect(retryDlg).toBeTruthy();
      fire(retryDlg.querySelector(".btn-primary"), "click");
      await settle(10);

      const m10Reqs = requests.filter((r) => r.path === "/ui/tasks/cards/M-10/move");
      expect(m10Reqs).toHaveLength(2);
      expect(m10Reqs[0]?.body).toMatchObject({ to: "claimed", reason: "Fix edge case", reopenSubTopic: false, version: 2 });
      expect(m10Reqs[1]?.body).toMatchObject({ to: "claimed", reason: "Fix edge case", reopenSubTopic: false, version: 3 });
    } finally {
      (globalThis as any).fetch = prevFetch;
    }
  });

  it("hides reopen checkbox when reassigned away from archived sub-topic, filters board-off parents, checks sub-topic keys, and sends explicit closeSubTopic in batch moves", async () => {
    // 1. Reassigned away from archived bound sub-topic: archivedAssignedSubTopic returns null and AskCard hides .cmd-ask-reopen.
    const M11 = card({
      id: "M-11", title: "Reassigned blocked card", status: "blocked", assignee: "dev-a", waitsForPerson: true, blockedReason: "Confirm deploy?", version: 2, sort: 11,
      subTopic: { name: "dev-a-sub3", parent: "dev-a", title: "Archived with open work", state: "archived", branch: "sub/dev-a/stuck", folder: "worktree" },
    });
    expect(subUi.archivedAssignedSubTopic(M3, INSTANCES)?.name).toBe("dev-a-sub3");
    expect(subUi.archivedAssignedSubTopic(M11, INSTANCES)).toBeNull();

    handler = (path) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: 11, projects: [PROJECT], cards: [M1, M11], boardOff: ["dev-b"] };
      if (path.startsWith("/ui/tasks/work")) return { instances: [{ name: "dev-a", doing: [], blocked: [M11], review: [], ready: [M1], waiting: [], mains: [], sentBack: [], newComments: [] }] };
      if (path === "/ui/tasks/cards/M-1") return { card: M1, parent: null, children: [], comments: [], logs: [], history: [], watchers: [], inheritedWatchers: [], leader: { name: "dev-a", via: "project" }, followsProgress: true, attachments: [] };
      if (path === "/ui/tasks/cards/M-11/move") return { card: { ...M11, status: "claimed" }, notes: [] };
      if (path.startsWith("/ui/workspace")) return { repo: true };
      return {};
    };
    await mountProject({ view: "command" });
    expect(q('[data-ask-card="M-11"] .cmd-ask-reopen')).toBeNull();
    const inp = q('[data-ask-card="M-11"] .cmd-ask-reply input');
    inp.value = "Proceed";
    fire(inp, "input");
    await settle(4);
    fire(q('[data-ask-card="M-11"] .cmd-ask-reply button'), "click");
    await settle(8);
    const m11Move = requests.find((r) => r.path === "/ui/tasks/cards/M-11/move");
    expect(m11Move?.body?.reopenSubTopic).toBeUndefined();

    // 2. Board-off parents are excluded from eligibleSubTopicParents and Start sub-topic dialog.
    expect(subUi.eligibleSubTopicParents(INSTANCES, ["dev-b"]).map((i: any) => i.name)).toEqual(["dev-a"]);
    (globalThis as any).history.replaceState(null, "", "/ui/fleet?card=M-1");
    await mountProject({ view: "board" });
    fire(q(".tb-sub-start-btn"), "click");
    await settle(6);
    const dlg = q("dialog.tb-sub-start-dlg");
    expect([...dlg.querySelectorAll("select option")].map((o: any) => o.value)).toEqual(["dev-a"]);

    // 3. resolveCardSubTopic treats state:"gone" or mismatched key as gone even when a live same-named instance exists.
    const staleCard = card({
      id: "M-12",
      subTopic: { name: "dev-a-sub1", parent: null, title: "dev-a-sub1", state: "gone", key: "k-old" },
    });
    expect(subUi.resolveCardSubTopic(staleCard, INSTANCES)).toMatchObject({ name: "dev-a-sub1", state: "gone", inst: null });
    const mismatchedKeyCard = card({
      id: "M-13",
      subTopic: { name: "dev-a-sub1", parent: "dev-a", title: "Old title", state: "open", key: "k-old" },
    });
    expect(subUi.resolveCardSubTopic(mismatchedKeyCard, INSTANCES)).toMatchObject({ name: "dev-a-sub1", state: "gone", inst: null });

    // 4. Batch Done / Cancel explicitly sends closeSubTopic: false (never relies on implicit server default).
    const batchMod = await import("/ui/js/fleet-task-batch.js") as any;
    const moves: Array<{ id: string; to: string; input: any }> = [];
    const fakeApi = {
      move: async (id: string, to: string, input: any) => { moves.push({ id, to, input }); return { notes: [] }; },
      update: async () => ({ notes: [] }),
    };
    await batchMod.runBatchAction({ cards: [M2], action: { kind: "status", to: "done" }, api: fakeApi });
    await batchMod.runBatchAction({ cards: [M2], action: { kind: "cancel", reason: "drop" }, api: fakeApi });
    expect(moves).toEqual([
      { id: "M-2", to: "done", input: { version: M2.version, closeSubTopic: false } },
      { id: "M-2", to: "cancelled", input: { version: M2.version, closeSubTopic: false, reason: "drop" } },
    ]);

    // 5. Reviewed EN & zh-TW copy edits and removed cancelPromptTitle key.
    i18n.setLang("en", { store: false });
    expect(i18n.t("tasksub.startBtnTip")).toBe("Start a sub-topic for this card and assign the card to it");
    expect(i18n.t("tasksub.folderGit", "sub/dev-a/x")).toBe("Works in its own git worktree on branch sub/dev-a/x, started from main.");
    expect(i18n.t("tasksub.cancelPromptTitle", "M-1")).toBe("tasksub.cancelPromptTitle");

    i18n.setLang("zh-TW", { store: false });
    expect(i18n.t("tasksub.startBtn")).toBe("開子主題");
    expect(i18n.t("tasksub.startBtnTip")).toBe("為這張卡片開一個子主題，並把卡片指派給它");
    expect(i18n.t("tasksub.parentLabel")).toBe("所屬 Agent");
    expect(i18n.t("tasksub.parentFallback")).toBe("所屬 Agent");
    expect(i18n.t("tasksub.folderGit", "sub/dev-a/x")).toBe("會在獨立的 git worktree 中工作，分支 sub/dev-a/x 從 main 切出。");
    expect(i18n.t("tasksub.openChat")).toBe("開啟聊天");
    expect(i18n.t("tasksub.reopenInline", "修登入")).toBe("重新開啟已封存的子主題「修登入」");
    expect(i18n.t("tasksub.noteCloseFailed", "dev-a-sub1", "busy")).toBe("卡片已儲存，但子主題 dev-a-sub1 無法封存：busy");
  });

  it("renders v3 layout across Home KPI strip, Zone 1 4-layer cards, Fleet Command showArchived toggle, Board/List branches, Card Detail left strip, and modal notices with zero .lbar", async () => {
    // 1. Tasks Home: KPI strip (4 metrics) + project monogram & non-overlapping avatar stack + Zone 1 flat sub-topic context row.
    await p.unmount();
    (globalThis as any).localStorage.removeItem("agend_tasks_project");
    await p.mount(h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|home-v3-${++mounts}|en` }));
    await settle(10);
    expect(qa(".tb-kpi-strip .tb-kpi-item")).toHaveLength(4);
    expect(q(".tb-project .tb-proj-mono")).toBeTruthy();
    expect(qa(".tb-project .tb-proj-av").length).toBeGreaterThanOrEqual(1);
    // Zone 1 M-3 has semantic SVG icon micro-badge, flush-left title, flat sub-topic row inside .cmd-ask-body, reopen checkbox ABOVE .cmd-ask-foot, and zero .lbar.
    const m3Card = q('[data-wait="M-3"]');
    expect(m3Card.querySelector(".cmd-ask-badge.is-q svg")).toBeTruthy();
    expect(m3Card.querySelector(".cmd-ask-body [data-ask-sub='dev-a-sub3']")).toBeTruthy();
    expect(m3Card.querySelector(".cmd-ask-body .cmd-ask-reopen")).toBeTruthy();
    expect(m3Card.querySelector(".cmd-ask-foot .cmd-ask-reply")).toBeTruthy();
    expect(q(".lbar")).toBeNull();

    // 2. Fleet Command: empty archived sub-topic dev-a-sub2 (no cards in this project) is absent in project scope,
    // and revealed in All-projects scope via Show archived toggle.
    await mountProject({ view: "command" });
    expect(q('[data-lane="dev-a-sub2"]')).toBeNull();
    expect(q(".cmd-show-archived")).toBeNull();
    const allScopeBtn = qa(".cmd-scope-seg .tb-seg-btn")[1];
    fire(allScopeBtn, "click");
    await settle(6);
    const showArchBtn = q(".cmd-show-archived");
    expect(showArchBtn).toBeTruthy();
    fire(showArchBtn, "click");
    await settle(6);
    expect(q('[data-lane="dev-a-sub2"]')).toBeTruthy();
    expect(q('[data-ask-card="M-2"] .cmd-ask-badge.is-c svg')).toBeTruthy();
    expect(q('[data-ask-card="M-2"] .cmd-ask-watch')).toBeTruthy();
    expect(q('[data-ask-card="M-2"] .cmd-ask-peek')).toBeTruthy();

    // Confirm done modal on M-2 displays sub-topic preview bar + safe-archive notice strip.
    fire(q('[data-ask-card="M-2"] .cmd-btn-ok'), "click");
    await settle(6);
    expect(q("dialog.tb-sub-move-dlg .tb-sub-bar .tb-sub-ico")).toBeTruthy();
    expect(q("dialog.tb-sub-move-dlg .tb-notice-strip.is-ok")).toBeTruthy();
    fire(q("dialog.tb-sub-move-dlg button.btn:not(.btn-primary)"), "click");
    await settle(6);

    // 3. Board & List views display linked sub-topic branch cleanly.
    await mountProject({ view: "board" });
    expect(text(q('[data-tile="M-2"] .tb-tile-sub'))).toContain("sub/dev-a/refactor-auth");
    await mountProject({ view: "list" });
    expect(q(".tb-list-head .tb-lh-sub")).toBeTruthy();
    expect(text(q('[data-row="M-2"] .tb-row-sub'))).toContain("sub/dev-a/refactor-auth");

    // 4. Card Detail: .tb-sub-bar sits in left editorial column (.tp-head) with .tb-sub-ico branch anchor; Start modal shows .tb-notice-strip.is-accent; zero .lbar.
    (globalThis as any).history.replaceState(null, "", "/ui/fleet?card=M-2");
    await mountProject({ view: "board" });
    expect(q(".tp-head .tb-sub-bar .tb-sub-ico")).toBeTruthy();
    expect(q(".tp-side .tb-sub-bar")).toBeNull();
    expect(q(".lbar")).toBeNull();

    (globalThis as any).history.replaceState(null, "", "/ui/fleet?card=M-1");
    await mountProject({ view: "board" });
    fire(q(".tp-head .tb-sub-start-btn"), "click");
    await settle(6);
    expect(q("dialog.tb-sub-start-dlg .tb-notice-strip.is-accent")).toBeTruthy();
    expect(qa("[style]")).toEqual([]);
  });

  it("prevents hidden-instance leaks in HomeKpiStrip and CommandView over public read-only links and excludes gone sub-topics", async () => {
    (globalThis as any).document.body.dataset.publicLink = "1";
    const pollInstances = [
      ...INSTANCES,
      { name: "dev-a-sub-gone", status: "paused", state: "idle", execution_state: "idle", parent: "dev-a", sub_topic: { title: "Removed topic", state: "gone", started_at: "2026-12-18T01:00:00.000Z" } },
      { name: "secret-agent", status: "running", state: "working", execution_state: "working" },
      { name: "secret-agent-sub-open", status: "running", state: "working", execution_state: "working", parent: "secret-agent", sub_topic: { title: "Secret active", state: "open", started_at: "2026-12-24T02:00:00.000Z" } },
      { name: "secret-agent-sub-arch", status: "paused", state: "idle", execution_state: "idle", parent: "secret-agent", sub_topic: { title: "Secret archived", state: "archived", started_at: "2026-12-19T01:00:00.000Z" } },
    ];
    handler = (path) => {
      if (path.startsWith("/ui/tasks/board")) {
        return { rev: 11, projects: [PROJECT], cards: [M1, M2, M3], leads: ["dev-a", "dev-a-sub1", "dev-a-sub2", "dev-a-sub3", "dev-a-sub-gone"], boardOff: [] };
      }
      if (path.startsWith("/ui/tasks/work")) {
        return {
          instances: [
            { name: "dev-a", doing: [], blocked: [], review: [], ready: [M1], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "dev-a-sub1", doing: [], blocked: [], review: [M2], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "dev-a-sub2", doing: [], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "dev-a-sub3", doing: [], blocked: [M3], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
          ],
        };
      }
      return {};
    };
    app.applyStatus({ uptime: 2, instances: pollInstances });

    // 1. Tasks Home KPI strip: must NOT leak secret-agent working count/name or hidden/gone sub-topic counts.
    await p.unmount();
    (globalThis as any).localStorage.removeItem("agend_tasks_project");
    await p.mount(h(fleet.FleetPanel, { route: { panel: "fleet", tab: "tasks" }, navKey: `fleet:tasks|pub-kpi-${++mounts}|en` }));
    await settle(10);
    const kpis = qa(".tb-kpi-strip .tb-kpi-item").map((el) => text(el));
    expect(kpis.join(" ")).not.toContain("secret-agent");
    // Active Agents KPI = 0 (secret-agent is hidden, dev-a is idle)
    expect(kpis[1]).toContain("0");
    // Live sub-topics KPI = 1 (dev-a-sub1 only; excludes secret-agent-sub-open and dev-a-sub-gone)
    expect(kpis[2]).toContain("1");
    expect(kpis[2]).toContain("2 archived"); // dev-a-sub2 + dev-a-sub3 only (excludes secret-agent-sub-arch & gone)

    // 2. Fleet Command in All-projects scope + toggling Show archived must NEVER promote secret-agent or secret-agent-sub-arch.
    await mountProject({ view: "command" });
    fire(qa(".cmd-scope-seg .tb-seg-btn")[1], "click");
    await settle(6);
    const showBtn = q(".cmd-show-archived");
    expect(showBtn).toBeTruthy();
    expect(text(showBtn)).toContain("(1)"); // only visible dev-a-sub2, NOT secret-agent-sub-arch
    fire(showBtn, "click");
    await settle(6);
    expect(q('[data-lane="dev-a-sub2"]')).toBeTruthy();
    expect(q('[data-lane="secret-agent"]')).toBeNull();
    expect(q('[data-lane="secret-agent-sub-open"]')).toBeNull();
    expect(q('[data-lane="secret-agent-sub-arch"]')).toBeNull();
  });

  it("aligns Show archived toggle with scope and activeFilter, and omits safeNote when a sub-topic is shared with other open cards", async () => {
    const M2_SHARED = card({ ...M2, subTopic: { ...(M2 as any).subTopic, otherOpenCards: 1 } });
    const M_DONE = card({
      id: "M-4", title: "Finished sub-topic work", status: "done", assignee: "dev-a-sub-done", doneAt: ago(1), sort: 4,
      subTopic: { name: "dev-a-sub-done", parent: "dev-a", title: "Done in project", state: "archived", branch: "sub/dev-a/done" },
    });
    const M_SHARED_OTHER = card({
      id: "M-5", title: "Second card sharing sub1", status: "claimed", assignee: "dev-a-sub1", sort: 5,
      subTopic: { name: "dev-a-sub1", parent: "dev-a", title: "Refactor auth", state: "open", branch: "sub/dev-a/refactor-auth", otherOpenCards: 1 },
    });
    const extInstances = [
      ...INSTANCES,
      { name: "dev-a-sub-done", status: "paused", state: "idle", execution_state: "idle", parent: "dev-a", sub_topic: { title: "Done in project", state: "archived", branch: "sub/dev-a/done", started_at: "2026-12-22T01:00:00.000Z" } },
      { name: "other-agent", status: "running", state: "idle", execution_state: "idle" },
      { name: "other-agent-sub-old", status: "paused", state: "idle", execution_state: "idle", parent: "other-agent", sub_topic: { title: "Unrelated fleet archive", state: "archived", branch: "sub/other/old", started_at: "2026-12-17T01:00:00.000Z" } },
    ];
    handler = (path) => {
      if (path.startsWith("/ui/tasks/board")) return { rev: 12, projects: [PROJECT], cards: [M1, M2_SHARED, M3, M_DONE, M_SHARED_OTHER], boardOff: [] };
      if (path.startsWith("/ui/tasks/work")) {
        return {
          instances: [
            { name: "dev-a", doing: [], blocked: [], review: [], ready: [M1], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "dev-a-sub1", doing: [M_SHARED_OTHER], blocked: [], review: [M2_SHARED], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "dev-a-sub2", doing: [], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "dev-a-sub3", doing: [], blocked: [M3], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "dev-a-sub-done", doing: [], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "other-agent", doing: [], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
            { name: "other-agent-sub-old", doing: [], blocked: [], review: [], ready: [], waiting: [], mains: [], sentBack: [], newComments: [] },
          ],
        };
      }
      return {};
    };
    app.applyStatus({ uptime: 3, instances: extInstances });

    // Project scope: only dev-a-sub-done (which has M-4 in this project) is toggleable; unrelated other-agent & other-agent-sub-old never mix in.
    await mountProject({ view: "command" });
    const projBtn = q(".cmd-show-archived");
    expect(projBtn).toBeTruthy();
    expect(text(projBtn)).toContain("(1)");
    fire(projBtn, "click");
    await settle(6);
    expect(q('[data-lane="dev-a-sub-done"]')).toBeTruthy();
    expect(q('[data-lane="other-agent"]')).toBeNull();
    expect(q('[data-lane="other-agent-sub-old"]')).toBeNull();

    // Active search filter hides the Show archived toggle (no dead toggle).
    const searchInput = q('.tb-find input[type="search"], .tb-find input');
    expect(searchInput).toBeTruthy();
    searchInput.value = "Bound";
    fire(searchInput, "input");
    await settle(6);
    expect(q(".cmd-show-archived")).toBeNull();
    searchInput.value = "";
    fire(searchInput, "input");
    await settle(6);

    // Confirm done modal on M-2 (now shared with M-5 on dev-a-sub1): shows shared warning and omits contradictory safeNote (.tb-notice-strip.is-ok).
    fire(q('[data-ask-card="M-2"] .cmd-btn-ok'), "click");
    await settle(6);
    const sharedDlg = q("dialog.tb-sub-move-dlg");
    expect(sharedDlg).toBeTruthy();
    expect(sharedDlg.querySelector(".tb-sub-move-note.is-warn")).toBeTruthy();
    expect(text(sharedDlg)).toContain("still has 1 other unfinished");
    expect(sharedDlg.querySelector(".tb-notice-strip.is-ok")).toBeNull();
    fire(sharedDlg.querySelector("button.btn:not(.btn-primary)"), "click");
    await settle(6);

    // Switching to All projects scope while showArchived is on reveals all 3 archived sub-topics; hiding shows count (3).
    fire(qa(".cmd-scope-seg .tb-seg-btn")[1], "click");
    await settle(6);
    expect(q('[data-lane="dev-a-sub-done"]')).toBeTruthy();
    expect(q('[data-lane="dev-a-sub2"]')).toBeTruthy();
    expect(q('[data-lane="other-agent-sub-old"]')).toBeTruthy();
    fire(q(".cmd-show-archived"), "click");
    await settle(6);
    expect(text(q(".cmd-show-archived"))).toContain("(3)");
    expect(q('[data-lane="other-agent-sub-old"]')).toBeNull();

    // Reviewed PR 5 EN & zh-TW wording (lowercase agent in EN, no semicolons in zh-TW, consistent sub-topic vocabulary).
    i18n.setLang("en", { store: false });
    expect(i18n.t("taskhome.kpiWaiting")).toBe("Waiting for you");
    expect(i18n.t("taskhome.kpiRunning")).toBe("Active agents");
    expect(i18n.t("taskhome.kpiSubtopics")).toBe("Open sub-topics");
    expect(i18n.t("tasksub.archiveSafeNote")).not.toContain(";");
    expect(i18n.t("taskview.colSub")).toBe("Sub-topic");

    i18n.setLang("zh-TW", { store: false });
    expect(i18n.t("taskhome.kpiWaiting")).toBe("等你處理");
    expect(i18n.t("taskhome.kpiSubtopics")).toBe("進行中的子主題");
    expect(i18n.t("tasksub.archiveSafeNote")).not.toContain("；");
    expect(i18n.t("tasksub.archiveSafeNote")).toContain("聊天");
    expect(i18n.t("taskview.colSub")).toBe("子主題");
    i18n.setLang("en", { store: false });
  });

  it("M-5633: CardSubTopicStartDialog rechecks folder type on reopen and parent change after repo flag flips", async () => {
    const repoState: Record<string, boolean> = { "dev-a": false, "dev-b": true };
    const baseHandler = handler;
    let holdDevA: ((v: { repo: boolean }) => void) | null = null;
    handler = (path, method, body) => {
      if (path.startsWith("/ui/workspace?")) {
        const u = new URL(path, "http://127.0.0.1:19280");
        const inst = u.searchParams.get("instance") || "";
        if (inst === "dev-a" && holdDevA === null && requests.filter((r) => r.path.startsWith("/ui/workspace?instance=dev-a")).length === 3) {
          return new Promise<{ repo: boolean }>((resolve) => { holdDevA = resolve; });
        }
        return { repo: repoState[inst] ?? false };
      }
      return baseHandler(path, method, body);
    };

    // 1. Open dialog for dev-a while repo === false -> shows plain-folder note.
    await p.mount(h(subUi.CardSubTopicStartDialog, { card: M1, instances: INSTANCES, leadInstance: "dev-a", onClose: () => {} }));
    await settle(6);
    expect(text(q(".sub-topic-folder .note"))).toContain("not a git repository");

    // 2. Close dialog, initialize git on dev-a (repo: true), reopen -> re-fetches and shows git worktree note.
    await p.unmount();
    repoState["dev-a"] = true;
    await p.mount(h(subUi.CardSubTopicStartDialog, { card: M1, instances: INSTANCES, leadInstance: "dev-a", onClose: () => {} }));
    await settle(6);
    expect(text(q(".sub-topic-folder .note"))).toContain("git worktree");
    expect(requests.filter((r) => r.path === "/ui/workspace?instance=dev-a&op=changes")).toHaveLength(2);

    // 3. Switch parent to dev-b (repo: true), flip dev-a back to false, switch back to dev-a (held slow),
    //    then switch to dev-b (repo: false) before dev-a resolves -> slow dev-a response cannot overwrite dev-b!
    const sel = q("dialog.tb-sub-start-dlg select");
    sel.value = "dev-b";
    fire(sel, "change");
    await settle(6);
    expect(text(q(".sub-topic-folder .note"))).toContain("git worktree");

    repoState["dev-a"] = false;
    sel.value = "dev-a";
    fire(sel, "change");
    await settle(4);
    expect(holdDevA).toBeTruthy();

    repoState["dev-b"] = false;
    sel.value = "dev-b";
    fire(sel, "change");
    await settle(6);
    expect(text(q(".sub-topic-folder .note"))).toContain("dev-b's folder is not a git repository");

    // Resolve the stale dev-a request with repo: true -> must be ignored because dev-b is selected.
    holdDevA!({ repo: true });
    await settle(6);
    expect(text(q(".sub-topic-folder .note"))).toContain("dev-b's folder is not a git repository");
  });
});
