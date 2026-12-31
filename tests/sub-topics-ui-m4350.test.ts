/**
 * M-4350 PR 2 (docs/design/sub-topic-chats.md §4, §7 Web, §9): the web side of sub-topics, on the mini DOM:
 * - the status-line cards (started, closed with or without a conclusion and with uncommitted work, archived, reopened,
 *   a proposal pending / started / not started), every value escaped, drawn by the thread through opts.statusCard;
 * - the card's Start / Not now through opts.subTopicAction; the message menu's Branch into a sub-topic (offered only
 *   where the page says so; the Hub passes none);
 * - the header: New sub-topic with none open, the chip with some; a closed child's notice with Reopen;
 * - the start form's folder line (git: A7 with the branch the server will make; not git: A8; unknown: none);
 * - the sidebar: a child sits in its parent's group; Needs you's title; the Log's event types.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, installDom, MiniEvent, type MiniPage } from "./helpers/mini-dom.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { subTopicBranch } from "../src/sub-topic.js";
import { LOG_EVENT_TYPES } from "../src/log-service.js";

let dom: MiniPage | null = null;
const offs: Array<() => void> = [];
const mounted: AppPage[] = [];
const realFetch = globalThis.fetch;
afterEach(async () => {
  for (const f of offs.splice(0)) f();
  (dom as MiniPage | null)?.restore(); dom = null;
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  globalThis.fetch = realFetch;
});
async function i18n(lang: "en" | "zh-TW" = "en") {
  const { t, setLang } = await import("/assets/app-i18n.js") as any;
  await import("/ui/js/chat-strings.js");
  setLang(lang, { store: false });
  return t;
}
const ev = (type: string, init: Record<string, unknown> = {}) => new MiniEvent(type, { bubbles: true, cancelable: true, ...init });
const status = (subTopic: Record<string, unknown>, text = "", over: Record<string, unknown> = {}) =>
  ({ boot: "ab12", id: 7, instance: "atlas", role: "status", sender: "AgEnD", text, ts: "2026-12-11T09:00:00Z", subTopic, ...over });
function fetchStub(routes: Record<string, unknown>) {
  const calls: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : undefined });
    const key = Object.keys(routes).find((k) => String(url).startsWith(k));
    const v = key ? routes[key] : { status: 404, body: {} };
    const r = (v && typeof v === "object" && "status" in (v as object)) ? v as { status: number; body: unknown } : { status: 200, body: v };
    return { ok: r.status < 400, status: r.status, json: async () => r.body } as Response;
  }) as typeof fetch;
  return calls;
}

describe("the status-line cards", () => {
  it("say each kind in the page's language, link the child, and escape every value", async () => {
    dom = installDom({});
    await i18n("en");
    const sub = await import("/ui/js/sub-topics.js") as any;
    const started = sub.subTopicCardHtml(status({ kind: "started", title: "<b>Plan</b>", child: "atlas-sub1" }, "Sub-topic started: <b>Plan</b>"), "atlas");
    expect(started).toContain("Sub-topic started: &lt;b&gt;Plan&lt;/b&gt;");
    expect(started).toContain('href="/ui/chat/atlas-sub1"');
    expect(started).toContain(">Open<");
    const concluded = sub.subTopicCardHtml(status({ kind: "closed", title: "Plan", child: "atlas-sub1", concluded: true, path: "/w/atlas-sub1" },
      "Sub-topic archived: Plan\nWe chose B.\n<script>x</script>"), "atlas");
    expect(concluded).toContain("Sub-topic archived: Plan");
    expect(concluded).toContain("We chose B.\n&lt;script&gt;x&lt;/script&gt;");
    expect(concluded).toContain("Its worktree has uncommitted changes in /w/atlas-sub1. They stay there.");
    const none = sub.subTopicCardHtml(status({ kind: "closed", title: "Plan", concluded: false }, "Sub-topic archived: Plan\nIt was archived without…"), "atlas");
    expect(none).toContain("It was archived without a conclusion, because the conclusion turn didn&#39;t finish.");
    expect(none).not.toContain("uncommitted");
    expect(sub.subTopicCardHtml(status({ kind: "archived_idle", title: "Plan", child: "atlas-sub1" }), "atlas")).toContain("Sub-topic archived after 7 days idle: Plan");
    expect(sub.subTopicCardHtml(status({ kind: "reopened", title: "Plan", child: "atlas-sub1" }), "atlas")).toContain("Sub-topic reopened: Plan");
    // Not a sub-topic line, or not a status row: the thread draws it as usual.
    expect(sub.subTopicCardHtml(status({}), "atlas")).toBe("");
    expect(sub.subTopicCardHtml({ ...status({ kind: "started", title: "x" }), role: "agent" }, "atlas")).toBe("");
    expect(sub.subTopicCardHtml(status({ kind: "started", title: "x", child: "../evil" }), "atlas")).not.toContain("href");
    await i18n("zh-TW");
    expect(sub.subTopicCardHtml(status({ kind: "started", title: "計畫", child: "atlas-sub1" }), "atlas")).toContain("子主題已開始：計畫");
    expect(sub.subTopicCardHtml(status({ kind: "closed", title: "計畫", concluded: false }, "x"), "atlas")).toContain("封存時沒有結論，因為寫結論的那一輪沒有完成。");
  });

  it("a proposal: Start / Not now while pending; Started by / Not started once answered", async () => {
    dom = installDom({});
    await i18n("en");
    const sub = await import("/ui/js/sub-topics.js") as any;
    const row = status({ kind: "proposal", title: "Logs", proposal: "p1" });
    const pending = sub.subTopicCardHtml(row, "atlas");
    expect(pending).toContain("atlas proposes a sub-topic: Logs");
    expect(pending).toContain('data-arg="start:p1"');
    expect(pending).toContain('data-arg="decline:p1"');
    fetchStub({ "/ui/sub-topics?parent=atlas": { proposals: [{ id: "p1", title: "Logs", state: "started", child: "atlas-sub2", by: "Han" }] } });
    await sub.loadProposals("atlas", true);
    const started = sub.subTopicCardHtml(row, "atlas");
    expect(started).toContain("Started by Han.");
    expect(started).toContain('href="/ui/chat/atlas-sub2"');
    expect(started).not.toContain("data-act");
    fetchStub({ "/ui/sub-topics?parent=atlas": { proposals: [{ id: "p1", title: "Logs", state: "declined" }] } });
    await sub.loadProposals("atlas", true);
    expect(sub.subTopicCardHtml(row, "atlas")).toContain("Not started.");
  });

  it("a Discord answer refreshes an open card and beats a late pending response", async () => {
    dom = installDom({});
    await i18n("en");
    const sub = await import("/ui/js/sub-topics.js") as any;
    const row = status({ kind: "proposal", title: "Logs", proposal: "p2" });
    const listeners = new Map<string, (d: unknown) => void>();
    let release!: (r: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    globalThis.fetch = () => pending;
    const off = sub.followProposals((name: string, fn: (d: unknown) => void) => {
      listeners.set(name, fn);
      return () => listeners.delete(name);
    }, "demo", () => [row]);
    void sub.loadProposals("demo", true);
    const calls = fetchStub({ "/ui/sub-topics?parent=demo": { proposals: [{ id: "p2", state: "declined" }] } });
    listeners.get("status")!({ sub_topic_proposals_rev: 3 });
    await vi.waitFor(() => expect(sub.subTopicCardHtml(row, "demo")).toContain("Not started."));
    release({ ok: true, json: async () => ({ proposals: [{ id: "p2", state: "pending" }] }) } as Response);
    await pending;
    await Promise.resolve();
    listeners.get("status")!({ sub_topic_proposals_rev: 3 });
    expect(calls).toHaveLength(1);
    listeners.get("connection")!("live");
    expect(calls).toHaveLength(2);
    expect(sub.subTopicCardHtml(row, "demo")).not.toContain("data-act");
    off();
    expect(listeners.size).toBe(0);
  });

  it("the thread draws a card through opts.statusCard, and its buttons go to opts.subTopicAction (a Hub passes neither)", async () => {
    dom = installDom({});
    const t = await i18n("en");
    const { createThread } = await import("/ui/js/chat-thread.js") as any;
    const sub = await import("/ui/js/sub-topics.js") as any;
    const doc = dom.document as any;
    const list = doc.createElement("div"), scroller = doc.createElement("div"); scroller.append(list); doc.body.append(scroller);
    const action = vi.fn();
    const thread = createThread(list, scroller, { t, tf: t, isUser: () => false, serverNow: () => 0, onJump() {}, onEmpty() {},
      statusCard: (x: any) => sub.subTopicCardHtml(x, "atlas"), subTopicAction: action });
    offs.push(() => thread.dispose());
    thread.render([status({ kind: "proposal", title: "Logs", proposal: "p9" }), status({}, "a plain line", { id: 8 })]);
    const card = list.querySelector(".msg.sub-topic-line");
    expect(card?.getAttribute("data-sub-topic")).toBe("proposal");
    expect(list.querySelectorAll(".msg.status-line").length).toBe(2);
    thread.onClick({ target: card.querySelector('[data-arg="decline:p9"]') });
    expect(action.mock.calls[0]?.[0]).toBe("decline:p9");
  });
});

describe("the message menu's Branch into a sub-topic", () => {
  it("is offered only where canSubTopic says so, and opens the form from that message", async () => {
    dom = installDom({});
    const t = await i18n("en");
    await import("/ui/js/sub-topics.js");
    const { createThread } = await import("/ui/js/chat-thread.js") as any;
    const { installMessageActions } = await import("/ui/js/chat-msg-actions.js") as any;
    const doc = dom.document as any;
    const list = doc.createElement("div"), scroller = doc.createElement("div"); scroller.append(list); doc.body.append(scroller);
    const thread = createThread(list, scroller, { t, tf: t, isUser: () => false, serverNow: () => 0, onJump() {}, onEmpty() {} });
    offs.push(() => thread.dispose());
    thread.render([{ boot: "ab12", id: 1, instance: "atlas", role: "agent", sender: "atlas", text: "plan", ts: "2026-12-11T09:00:00Z" }]);
    const subTopic = vi.fn();
    offs.push(installMessageActions(list, { t, messageOf: thread.messageOf, reply() {}, copyText: async () => true, notice() {}, linkOf: () => "L",
      subTopic, canSubTopic: () => true, subTopicLabel: t("subTopic.branchHere") }));
    list.querySelector('[data-key="ab12-1"] .body').dispatchEvent(ev("contextmenu", { clientX: 5, clientY: 5 }));
    const item = doc.body.querySelector('.msg-menu [data-item="subTopic"]');
    expect(item?.textContent).toBe("Branch into a sub-topic");
    item.dispatchEvent(ev("click"));
    expect(subTopic.mock.calls[0]?.[0]?.id).toBe(1);
  });
  it("a page that passes none (the Hub): no item", async () => {
    dom = installDom({});
    const t = await i18n("en");
    const { createThread } = await import("/ui/js/chat-thread.js") as any;
    const { installMessageActions } = await import("/ui/js/chat-msg-actions.js") as any;
    const doc = dom.document as any;
    const list = doc.createElement("div"), scroller = doc.createElement("div"); scroller.append(list); doc.body.append(scroller);
    const thread = createThread(list, scroller, { t, tf: t, isUser: () => false, serverNow: () => 0, onJump() {}, onEmpty() {} });
    offs.push(() => thread.dispose());
    thread.render([{ boot: "ab12", id: 1, instance: "atlas", role: "agent", sender: "atlas", text: "plan", ts: "2026-12-11T09:00:00Z" }]);
    offs.push(installMessageActions(list, { t, messageOf: thread.messageOf, reply() {}, copyText: async () => true, notice() {}, linkOf: () => "L" }));
    list.querySelector('[data-key="ab12-1"] .body').dispatchEvent(ev("contextmenu", { clientX: 5, clientY: 5 }));
    expect(doc.body.querySelector('.msg-menu [data-item="subTopic"]')).toBeNull();
  });
});

describe("the header and the child's notice", () => {
  const parent = { name: "atlas", status: "running", backend: "claude-code" };
  const child = (state: string, n = 1) => ({ name: `atlas-sub${n}`, status: "running", parent: "atlas",
    sub_topic: { title: `T${n}`, state, folder: "worktree", started_by: "Han", started_at: `2026-12-1${n}T09:00:00Z`, branch: `sub/atlas/t${n}` } });
  async function load(instances: unknown[]) {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); mounted.push(pg);
    await i18n("en");
    const store = await import("/assets/app-store.js") as any;
    store.appStore.set({ instances });
    const sub = await import("/ui/js/sub-topics.js") as any;
    return { pg, sub };
  }
  it("offers conversion only while open, with the curated-folder warning and opt-in connectors", async () => {
    const topic = child("open");
    const { pg, sub } = await load([parent, topic]);
    const action = (row: any) => sub.subTopicMenuItems(row.name, row, [parent, row]).find((x: any) => x.key === "subTopicConvert");
    expect(action(child("archived"))).toBeUndefined();
    const calls = fetchStub({ "/ui/sub-topics/preview_conversion": {
      token: "example", title: "Review", profiles: ["minimal"], summary: "Draft", backend: "codex", connectors: ["examples"],
    } });
    expect(action(topic).icon).toBe("external");
    action(topic).onSelect();
    await pg.mount(h(sub.SubTopicStartHost, { name: topic.name }));
    await settle();
    expect(calls[0]?.body).toEqual({ child: topic.name, path: "" });
    expect(pg.root.textContent).toContain("The tool set doesn't limit which files the agent can read.");
    expect(pg.root.textContent).toContain("examples");
    expect(pg.root.textContent).not.toContain("Let it use an existing folder");
    expect(pg.root.textContent).toContain("New empty folder");
    expect(pg.root.textContent).toContain("Account for the new agent: CLI default account");
    expect(pg.root.querySelector(".sub-topic-conversion")).toBeTruthy();
    expect(pg.root.querySelector(".check")?.textContent).toContain("examples");
    expect(pg.root.textContent).not.toContain("Read-only");   // S-1553: not offered where it can't work
    sub.startStore.set({ open: null });
  });
  it("S-1553: Read-only shows only where it works, and never beside an existing folder", async () => {
    const topic = child("open"), { pg, sub } = await load([parent, topic]), nav = await import("/assets/app-nav.js") as any;
    nav.startRouter(pg.window);                                // Convert ends in the new agent's chat
    const calls = fetchStub({ "/ui/sub-topics/preview_conversion": { token: "example", title: "Review", profiles: ["minimal"], summary: "Draft",
      backend: "claude-code", connectors: ["examples"], canReadOnly: true, canReference: true }, "/ui/sub-topics/convert": { ok: true, name: "review" } });
    sub.subTopicMenuItems(topic.name, topic, [parent, topic]).find((x: any) => x.key === "subTopicConvert").onSelect();
    await pg.mount(h(sub.SubTopicStartHost, { name: topic.name })); await settle();
    const text = () => pg.root.textContent as string, folder = () => pg.root.querySelectorAll("select").find((s: any) => s.textContent.includes("Let it use an existing folder")) as any;
    expect(text()).toContain("It can't change files or run commands.");
    folder().value = "existing"; fire(folder(), "change"); await settle();
    expect(text()).not.toContain("Read-only");
    folder().value = "empty"; fire(folder(), "change"); await settle();
    const box = pg.root.querySelector('input[type="checkbox"]') as any; box.checked = true; fire(box, "change"); await settle();
    expect(folder()).toBeUndefined();                          // and the folder choice is gone while Read-only is on, as before
    fire(pg.root.querySelector(".btn-primary") as any, "click"); await settle();
    expect(calls.find((c: any) => c.body?.token)?.body).toMatchObject({ readOnly: true, path: "", connectors: [] });
    expect(pg.window.location.pathname).toBe("/ui/chat/review");
    sub.startStore.set({ open: null });
  });
  it("no open sub-topic: New sub-topic opens the form; some: the chip counts them; a child or a Windows agent: none", async () => {
    const { pg, sub } = await load([parent]);
    await pg.mount(h(sub.SubTopicChip, { name: "atlas", inst: parent }));
    const btn = pg.root.querySelector("button.sub-topic-new");
    expect(btn?.textContent).toBe("New sub-topic");
    btn.dispatchEvent(ev("click"));
    expect(sub.startStore.get().open).toEqual({ parent: "atlas", branchMessage: null });
    const store = await import("/assets/app-store.js") as any;
    store.appStore.set({ instances: [parent, child("open", 1), child("closing", 2), child("archived", 3)] });
    await settle();
    expect(pg.root.textContent).toContain("Sub-topics · 2");
    expect(sub.mayStartSubTopic(child("open"))).toBe(false);
    expect(sub.mayStartSubTopic({ ...parent, runtime: "windows" })).toBe(false);
    expect(sub.archivedMenuItems("atlas", parent, [parent, child("archived", 3)], () => {}).map((i: any) => i.label)).toEqual(["Archived sub-topics"]);
    expect(sub.archivedMenuItems("atlas", parent, [parent, child("open", 1)], () => {})).toEqual([]);
  });
  it("M-4429: the chip sits inline in the header's subtitle, and its list opens in the top layer (the header never clips it)", async () => {
    const { pg, sub } = await load([parent, child("open", 1)]);
    await pg.mount(h(sub.SubTopicChip, { name: "atlas", inst: parent }));
    const priorStyle = (globalThis as any).getComputedStyle;
    (globalThis as any).getComputedStyle = () => ({ getPropertyValue: (name: string) => (name === "--agent-menu-version" ? "1" : "") });
    try {
      const wrap = pg.root.querySelector(".menu.sub-topic-chip") as any;
      wrap.querySelector("button.sub-topic-hd").dispatchEvent(ev("click")); await settle();
      const list = wrap.querySelector(".menu-list");
      expect([list.className.includes("menu-anchored"), list.getAttribute("popover")]).toEqual([true, "manual"]);
      expect(list.textContent).toContain("T1");
    } finally { (globalThis as any).getComputedStyle = priorStyle; }
    const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.panel-sub \.sub-topic-chip \{ display: inline-block; vertical-align: middle; \}/);
    // Anchored, it is placed where Menu measured (fixed at --menu-x / --menu-y), as the agent menu is.
    expect(css).toMatch(/\.sub-topic-chip > \.menu-list\.menu-anchored \{ position: fixed; inset: auto; margin: 0; border: 0; left: var\(--menu-x, 8px\); top: var\(--menu-y, 8px\);/);
  });
  it("#5733: the idle reminder asks while open, then says Kept open or Archived; Keep open posts; the header notes it", async () => {
    const stretch = "2026-12-11T09:00:00.000Z";
    const reminded = { ...child("open"), sub_topic: { ...child("open").sub_topic, reminded_for: stretch } };
    const { pg, sub } = await load([parent, reminded]);
    const card = (at = stretch) => sub.subTopicCardHtml(status({ kind: "idle_reminder", title: "T1", child: "atlas-sub1", stretch: at }, "Sub-topic idle for 6 days: T1", { instance: "atlas-sub1" }), "atlas-sub1");
    // An older reminder (another stretch) is only its text: no buttons (Prism on #5735).
    expect(card("2026-12-01T09:00:00.000Z")).not.toContain("data-arg");
    expect(card()).toContain("T1 has been idle for 6 days and will be archived in about a day.");
    expect(card()).toContain(`data-arg="keep:atlas-sub1@${stretch}"`);
    expect(card()).toContain(`data-arg="archive:atlas-sub1@${stretch}"`);
    const calls = fetchStub({ "/ui/sub-topics/keep": { ok: true } });
    expect(await sub.setKeepOpen("atlas-sub1", true)).toBe(true);
    expect(calls[0]).toMatchObject({ url: "/ui/sub-topics/keep", body: { child: "atlas-sub1", keep: true } });
    const store = await import("/assets/app-store.js") as any;
    const kept = { ...child("open"), sub_topic: { ...child("open").sub_topic, keep_open: true } };
    store.appStore.set({ instances: [parent, kept] });
    expect(card()).toContain("Kept open.");
    expect(card()).not.toContain("data-arg");
    await pg.mount(h(sub.SubTopicChildLine, { name: "atlas-sub1", inst: kept }));
    expect(pg.root.querySelector(".sub-topic-kept")?.textContent).toBe("Kept open: it won't be archived for being idle.");
    // M-5472: the header's row may have no room for the note: the link's tooltip and name say it too.
    expect(["title", "aria-label"].map((k) => pg.root.querySelector(".sub-topic-of a")!.getAttribute(k))).toEqual(Array(2).fill(expect.stringMatching(/^Sub-topic of .+ · Kept open: it won't be archived for being idle\.$/)));
    // …and the button may be its icon there: its name and tooltip stay.
    const archive = pg.root.querySelector(".sub-topic-of button")!; expect([archive.textContent, archive.getAttribute("title"), archive.getAttribute("aria-label"), !!archive.querySelector("svg")]).toEqual(["Archive sub-topic", "Archive sub-topic", "Archive sub-topic", true]);
    store.appStore.set({ instances: [parent, child("archived")] });
    expect(card()).toContain("Archived.");
  });
  it("#5733: both reminder buttons act from the card with its stretch (through the confirmation); a stale answer leaves nothing to click", async () => {
    const stretch = "2026-12-11T09:00:00.000Z";
    const reminded = { ...child("open"), sub_topic: { ...child("open").sub_topic, reminded_for: stretch } };
    const { pg, sub } = await load([parent, reminded]);
    const calls = fetchStub({ "/ui/sub-topics/reminder": { ok: true } });
    const draw = () => {
      const box = pg.document.createElement("div");
      box.innerHTML = sub.subTopicCardHtml(status({ kind: "idle_reminder", title: "T1", child: "atlas-sub1", stretch }, "", { instance: "atlas-sub1" }), "atlas-sub1");
      pg.root.appendChild(box);
      return box;
    };
    const keepBox = draw();
    const keep = keepBox.querySelector(`button[data-arg="keep:atlas-sub1@${stretch}"]`)!;
    await sub.subTopicThreadAction(keep.getAttribute("data-arg"), keep, "atlas-sub1");
    await settle();
    expect(keepBox.textContent).toContain("Kept open.");
    expect(keepBox.querySelector("button")).toBeNull();
    const archiveBox = draw();
    const archive = archiveBox.querySelector(`button[data-arg="archive:atlas-sub1@${stretch}"]`)!;
    await sub.subTopicThreadAction(archive.getAttribute("data-arg"), archive, "atlas-sub1");
    await settle();
    expect(calls).toEqual([
      { url: "/ui/sub-topics/reminder", body: { child: "atlas-sub1", action: "keep", stretch } },
      { url: "/ui/sub-topics/reminder", body: { child: "atlas-sub1", action: "archive", stretch } },
    ]);
    // The server finds it stale (activity since): nothing on the card is left to click.
    fetchStub({ "/ui/sub-topics/reminder": { status: 409, body: { error: "x", code: "sub_topic_reminder_stale" } } });
    const staleBox = draw();
    const again = staleBox.querySelector(`button[data-arg="keep:atlas-sub1@${stretch}"]`)!;
    await sub.subTopicThreadAction(again.getAttribute("data-arg"), again, "atlas-sub1");
    await settle();
    expect(staleBox.querySelector("button")).toBeNull();
    expect(sub.refusalText({ code: "sub_topic_reminder_stale" })).toBe("This reminder no longer applies.");
  });
  it("#5733: a held Archive now confirmation answered after the child became active again: its stretch still goes, and the server's stale answer archives nothing", async () => {
    const stretch = "2026-12-11T09:00:00.000Z";
    const reminded = { ...child("open"), sub_topic: { ...child("open").sub_topic, reminded_for: stretch } };
    const { pg, sub } = await load([parent, reminded]);
    const box = pg.document.createElement("div");
    box.innerHTML = sub.subTopicCardHtml(status({ kind: "idle_reminder", title: "T1", child: "atlas-sub1", stretch }, "", { instance: "atlas-sub1" }), "atlas-sub1");
    pg.root.appendChild(box);
    const archive = box.querySelector(`button[data-arg="archive:atlas-sub1@${stretch}"]`)!;
    // The harness answers questions through globalThis.confirm: this test holds the question itself.
    const g = globalThis as { confirm?: unknown };
    const priorConfirm = g.confirm; g.confirm = undefined;
    try {
      const pending = sub.subTopicThreadAction(archive.getAttribute("data-arg"), archive, "atlas-sub1");
      await settle();
      const { confirmStore, answerConfirm } = await import("/assets/ui-confirm.js") as any;
      const q = confirmStore.get().queue[0];
      expect(q.title).toBe("Archive sub-topic");
      // Meanwhile the child got a real message: the server now finds the reminder stale.
      const calls = fetchStub({ "/ui/sub-topics/reminder": { status: 409, body: { error: "x", code: "sub_topic_reminder_stale" } },
        "/ui/sub-topics/close": { ok: true } });
      answerConfirm(q.id, true);
      await pending; await settle();
      expect(calls).toEqual([{ url: "/ui/sub-topics/reminder", body: { child: "atlas-sub1", action: "archive", stretch } }]);
    } finally { g.confirm = priorConfirm; }
  });
  it("an archived child: the notice and Reopen (posted); closing: Writing the conclusion…; open: none, composer shown", async () => {
    const { pg, sub } = await load([parent, child("archived")]);
    const calls = fetchStub({ "/ui/sub-topics/reopen": { ok: true } });
    await pg.mount(h(sub.SubTopicNotice, { name: "atlas-sub1", inst: child("archived") }));
    expect(pg.root.textContent).toContain("This sub-topic is archived. Reopen it to continue.");
    pg.root.querySelector("button").dispatchEvent(ev("click"));
    await settle();
    expect(calls).toEqual([{ url: "/ui/sub-topics/reopen", body: { child: "atlas-sub1" } }]);
    expect(sub.composerOpen(child("archived"))).toBe(false);
    expect(sub.composerOpen(child("closing"))).toBe(false);
    expect(sub.composerOpen(child("open"))).toBe(true);
    expect(sub.composerOpen(parent)).toBe(true);
    await pg.mount(h(sub.SubTopicNotice, { name: "atlas-sub1", inst: child("closing") }));
    expect(pg.root.textContent).toContain("Writing the conclusion…");
    await pg.mount(h(sub.SubTopicChildLine, { name: "atlas-sub1", inst: child("open") }));
    expect(pg.root.textContent).toContain("Sub-topic of atlas");
    expect(pg.root.textContent).toContain("Archive sub-topic");
  });
  it("the form's folder line: A7 with the branch the server makes (git), A8 (not git), none while unknown; a title is required", async () => {
    const { pg, sub } = await load([parent]);
    fetchStub({ "/ui/workspace?instance=atlas": { repo: true }, "/ui/workspace?instance=plain": { repo: false }, "/ui/workspace?instance=gen": { status: 404, body: {} } });
    // The server's branch for the same title (its child name stands in when the title has no letters or digits).
    for (const title of ["Fix the log rotation!", "", "計畫", "  A--b  "]) {
      const server = subTopicBranch("atlas", title, "x");
      expect(sub.branchPreview("atlas", title)).toBe(server === "sub/atlas/x" ? "sub/atlas/…" : server);
    }
    expect(sub.branchPreview("atlas", "Fix the log rotation!")).toBe("sub/atlas/fix-the-log-rotation");
    await pg.mount(h(sub.SubTopicStartDialog, { parent: "atlas", onClose() {} }));
    await settle(); await settle();
    expect(pg.root.textContent).toContain("It works in its own worktree, on a new branch sub/atlas/… from atlas's current commit.");
    await pg.mount(h(sub.SubTopicStartDialog, { parent: "plain", onClose() {} }));
    await settle(); await settle();
    expect(pg.root.textContent).toContain("plain's folder isn't a git repository");
    await pg.mount(h(sub.SubTopicStartDialog, { parent: "gen", onClose() {} }));
    await settle(); await settle();
    expect(pg.root.querySelector("[data-sub-topic-folder]")).toBeNull();
    pg.root.querySelector(".btn-primary").dispatchEvent(ev("click"));
    await settle();
    expect(pg.root.textContent).toContain("Give the sub-topic a title.");
  });
});

describe("the sidebar, Needs you and the Log", () => {
  it("a child sits in its parent's group, whatever its own tags", async () => {
    dom = installDom({});
    await i18n("en");
    const nav = await import("/assets/instance-nav.js") as any;
    const order = { groups: new Map(), insts: new Map() };
    const r = nav.computeOrder([{ name: "atlas", tags: ["ops"] }, { name: "atlas-sub1", tags: [], parent: "atlas", sub_topic: { title: "T", state: "open" } }, { name: "lone", tags: [] }], order);
    expect(r.instByGroup.get("ops")).toEqual(["atlas", "atlas-sub1"]);
    expect(r.instByGroup.get("Other")).toEqual(["lone"]);
  });
  it("Needs you's title names the sub-topic and where (zh-TW too)", async () => {
    dom = installDom({});
    const needs = await import("/assets/app-needs.js") as any;
    await i18n("en");
    const item = { reason: "sub_topic_uncommitted", subTopicPending: { child: "atlas-sub1", parent: "atlas", title: "Plan", path: "/w/x", branch: "sub/atlas/plan" } };
    expect(needs.reasonText(item)).toBe("Sub-topic Plan has uncommitted changes in /w/x");
    await i18n("zh-TW");
    expect(needs.reasonText(item)).toBe("子主題 Plan 在 /w/x 有尚未提交的變更");
  });
  it("the Log shows the five sub-topic events", () => {
    for (const type of ["sub_topic_started", "sub_topic_closed", "sub_topic_archived", "sub_topic_reopened", "sub_topic_deleted"]) expect(LOG_EVENT_TYPES.has(type)).toBe(true);
  });
  it("no zh-TW sub-topic string uses 「；」", async () => {
    dom = installDom({});
    const { setLang, t } = await import("/assets/app-i18n.js") as any;
    await import("/ui/js/sub-topics.js");
    await import("/assets/app-needs.js");
    setLang("zh-TW", { store: false });
    for (const k of ["branchHere", "newSub", "briefHint", "folderGit", "folderPlain", "proposes", "chip", "none", "noConclusion", "uncommitted", "closeAsk", "archived", "settingsNote", "needTitle"]) {
      expect(t(`subTopic.${k}`)).not.toContain("；");
      expect(t(`subTopic.${k}`)).not.toBe(`subTopic.${k}`);
    }
  });
});
