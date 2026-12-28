/**
 * M-4521 (Lumen's walk at d8f01b15, M-4431 items 1, 2, 3, 8–11): the sub-topic fixes on the web chat.
 * - 1: a cap refusal carries a code, its limit and the sub-topic idle longest; the page words it in its own language,
 *   names agents as the page does, and offers Open on the idle one (the start form and Reopen alike).
 * - 2: a sub-topic's title is its name (the sidebar's names, its tooltip, the close question, "Sub-topic of …").
 * - 3, 11: the chat ⋯ menu — a child's Back and Archive; a parent's open sub-topics and New sub-topic on a narrow screen.
 * - 8: one verb pair, 封存 / 重新開啟. 9: the title's error under the title, examples, the folder note folded.
 * - 10: the empty child chat's first line; no "Starting…" toast left behind.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { installDom, MiniEvent, type MiniPage } from "./helpers/mini-dom.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { capRefusalOf, SUB_TOPIC_OPEN_PER_AGENT, SUB_TOPIC_OPEN_PER_FLEET } from "../src/sub-topic.js";

let dom: MiniPage | null = null;
const mounted: AppPage[] = [];
const realFetch = globalThis.fetch;
afterEach(async () => {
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
const parent = { name: "fleet-lead", display_name: "Lead", status: "running", backend: "claude-code" };
const child = (state: string, n = 1, title = `評估 ${n}`) => ({ name: `fleet-lead-sub${n}`, status: "running", parent: "fleet-lead", display_name: "",
  sub_topic: { title, state, folder: "worktree", started_by: "Han", started_at: `2026-12-1${n}T09:00:00Z`, branch: `sub/fleet-lead/t${n}` } });
const capBody = { error: "fleet-lead already has 6 open sub-topics. Archive one first. The one idle longest is 評估 2.", code: "sub_topic_cap_agent", limit: 6,
  idle: { child: "fleet-lead-sub2", title: "評估 2", parent: "fleet-lead" } };
async function load(instances: unknown[], lang: "en" | "zh-TW" = "en", url = "http://127.0.0.1:19280/ui/chat/fleet-lead") {
  const pg = page({ url }); mounted.push(pg);
  const t = await i18n(lang);
  const store = await import("/assets/app-store.js") as any;
  store.appStore.set({ instances });
  // The router follows this page's address (navigate reads it).
  (await import("/assets/app-nav.js") as any).startRouter(pg.window);
  const sub = await import("/ui/js/sub-topics.js") as any;
  return { pg, sub, t };
}

describe("item 1: a cap refusal (server)", () => {
  it("carries its code, its limit and the sub-topic idle longest; the text stays for agents and an older page", () => {
    const rec = (parentName: string, title: string) => ({ parent: parentName, sub_topic: { title, state: "open", started_at: "2026-12-14T00:00:00Z" } });
    const full = { dev: {}, ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`dev-sub${n}`, rec("dev", `T${n}`)])) } as any;
    expect(capRefusalOf(full, "dev", (n) => (n === "dev-sub2" ? 0 : 9))).toEqual({ code: "sub_topic_cap_agent", limit: SUB_TOPIC_OPEN_PER_AGENT,
      idle: { child: "dev-sub2", title: "T2", parent: "dev" }, error: "dev already has 6 open sub-topics. Archive one first. The one idle longest is T2." });
    const fleet: Record<string, unknown> = {};
    for (let p = 0; p < 10; p++) for (let c = 1; c <= 3; c++) if (p * 3 + c <= SUB_TOPIC_OPEN_PER_FLEET) fleet[`a${p}-sub${c}`] = rec(`a${p}`, `A${p}.${c}`);
    const r = capRefusalOf(fleet as any, "b", (n) => (n === "a3-sub1" ? 0 : 9));
    expect([r?.code, r?.limit, r?.idle]).toEqual(["sub_topic_cap_fleet", SUB_TOPIC_OPEN_PER_FLEET, { child: "a3-sub1", title: "A3.1", parent: "a3" }]);
    expect(capRefusalOf({ dev: {} } as any, "dev", () => 0)).toBeNull();
  });
});

describe("item 1: a cap refusal (page)", () => {
  it("is worded by its code in zh-TW, names the parent as the page does, and offers Open on the idle one in the start form", async () => {
    const { pg, sub } = await load([parent, child("open", 1), child("open", 2), child("open", 3)], "zh-TW");
    const calls = fetchStub({ "/ui/workspace": { repo: true }, "/ui/sub-topics/start": { status: 409, body: capBody } });
    let closed = 0;
    await pg.mount(h(sub.SubTopicStartDialog, { parent: "fleet-lead", onClose: () => { closed++; } }));
    const input = pg.root.querySelector('input[type="text"]');
    input.value = "新的"; input.dispatchEvent(ev("input"));
    await settle();
    pg.root.querySelector(".btn-primary").dispatchEvent(ev("click"));
    await settle(); await settle();
    expect(calls.at(-1)).toEqual({ url: "/ui/sub-topics/start", body: { parent: "fleet-lead", title: "新的" } });
    const alert = pg.root.querySelector(".sub-topic-refusal");
    expect(alert.textContent).toContain("Lead 已經有 6 個進行中的子主題，請先封存一個。閒置最久的是「評估 2」。");
    expect(alert.textContent).not.toContain("already");
    const open = alert.querySelector("a");
    expect([open.textContent, open.getAttribute("href")]).toEqual(["開啟", "/ui/chat/fleet-lead-sub2"]);
    open.dispatchEvent(ev("click"));
    await settle();
    expect(closed).toBe(1);
    expect((mounted.at(-1) as any).window.location.pathname).toBe("/ui/chat/fleet-lead-sub2");
  });
  it("the Fleet's cap, a missing message and an uncoded refusal (its server text); EN too", async () => {
    const { sub } = await load([parent], "en");
    const fleet = { error: "x", code: "sub_topic_cap_fleet", limit: 30, idle: { child: "fleet-lead-sub1", title: "Plan", parent: "fleet-lead" } };
    expect(sub.refusalText(fleet)).toBe("This Fleet already has 30 open sub-topics. Archive one first. The one idle longest is Plan, a sub-topic of Lead.");
    expect(sub.refusalText({ error: "That message is no longer in the chat.", code: "sub_topic_message_gone" })).toBe("That message is no longer in the chat.");
    expect(sub.refusalText({ error: "fleet-lead changed while the sub-topic was starting." })).toBe("fleet-lead changed while the sub-topic was starting.");
    // A cap without its limit or idle child (an older server) keeps the server's words.
    expect(sub.refusalText({ error: "older words", code: "sub_topic_cap_agent" })).toBe("older words");
    await i18n("zh-TW");
    expect(sub.refusalText(fleet)).toBe("這個 Fleet 已經有 30 個進行中的子主題，請先封存一個。閒置最久的是 Lead 的「Plan」。");
    expect(sub.refusalText({ error: "x", code: "sub_topic_message_gone" })).toBe("那則訊息已經不在對話裡了。");
  });
  it("Reopen refused by a cap: the notice says so, with Open on the idle one", async () => {
    const { pg, sub } = await load([parent, child("archived", 4), child("open", 1), child("open", 2), child("open", 3)], "zh-TW", "http://127.0.0.1:19280/ui/chat/fleet-lead-sub4");
    fetchStub({ "/ui/sub-topics/reopen": { status: 409, body: capBody } });
    await pg.mount(h(sub.SubTopicNotice, { name: "fleet-lead-sub4", inst: child("archived", 4) }));
    pg.root.querySelector("button").dispatchEvent(ev("click"));
    await settle(); await settle();
    const alert = pg.root.querySelector(".sub-topic-refusal");
    expect(alert.textContent).toContain("閒置最久的是「評估 2」");
    alert.querySelector("a").dispatchEvent(ev("click"));
    await settle();
    expect((mounted.at(-1) as any).window.location.pathname).toBe("/ui/chat/fleet-lead-sub2");
  });
});

describe("item 1: a refusal belongs to one archive (Neon on #5294)", () => {
  it("reopened elsewhere and archived again: the old refusal is gone; a late answer after that is dropped", async () => {
    const archived = (at: string) => ({ ...child("archived", 4), sub_topic: { ...child("archived", 4).sub_topic, archived_at: at } });
    const { pg, sub } = await load([parent], "zh-TW", "http://127.0.0.1:19280/ui/chat/fleet-lead-sub4");
    fetchStub({ "/ui/sub-topics/reopen": { status: 409, body: capBody } });
    await pg.mount(h(sub.SubTopicNotice, { name: "fleet-lead-sub4", inst: archived("2026-12-14T01:00:00Z") }));
    pg.root.querySelector("button").dispatchEvent(ev("click"));
    await settle(); await settle();
    expect(pg.root.querySelector(".sub-topic-refusal")).not.toBeNull();
    // Another tab reopens it (the notice draws nothing, still mounted), then it is archived again.
    await pg.mount(h(sub.SubTopicNotice, { name: "fleet-lead-sub4", inst: child("open", 4) }));
    await pg.mount(h(sub.SubTopicNotice, { name: "fleet-lead-sub4", inst: archived("2026-12-14T02:00:00Z") }));
    await settle();
    expect(pg.root.querySelector(".sub-topic-refusal")).toBeNull();
    // A Reopen whose answer comes back after the archive changed: dropped.
    let answer: (v: any) => void = () => {};
    globalThis.fetch = (() => new Promise<any>((res) => { answer = res; })) as typeof fetch;
    pg.root.querySelector("button").dispatchEvent(ev("click"));
    await settle();
    await pg.mount(h(sub.SubTopicNotice, { name: "fleet-lead-sub4", inst: archived("2026-12-14T03:00:00Z") }));
    answer({ ok: false, status: 409, json: async () => capBody });
    await settle(); await settle();
    expect(pg.root.querySelector(".sub-topic-refusal")).toBeNull();
    expect(pg.root.querySelector("button").disabled).toBe(false);
  });
});

describe("item 2: the title is a sub-topic's name", () => {
  it("in the sidebar's names and tooltip (no id), and the parent keeps its own names", async () => {
    dom = installDom({});
    await i18n("en");
    const nav = await import("/assets/instance-nav.js") as any;
    const c = child("open", 1, "憑證自動更新評估");
    expect(nav.namesOf(c)).toEqual({ primary: "憑證自動更新評估", secondary: "" });
    expect(nav.namesOf(c, "instance")).toEqual({ primary: "憑證自動更新評估", secondary: "" });
    expect(nav.labelOf(c)).toBe("憑證自動更新評估");
    const tip = nav.instanceTooltip(c).split("\n");
    expect(tip[0]).toBe("憑證自動更新評估");
    expect(tip.join("\n")).not.toContain("fleet-lead-sub1");
    expect(nav.namesOf(parent)).toEqual({ primary: "Lead", secondary: "fleet-lead" });
    // A row that only names a parent, without its record, is no sub-topic.
    expect(nav.labelOf({ name: "x", parent: "fleet-lead" })).toBe("x");
  });
  it("in the header's Sub-topic of …, the close question and Archive (封存), never the id", async () => {
    const c = child("open", 1, "憑證自動更新評估");
    const { pg, sub } = await load([parent, c], "zh-TW", "http://127.0.0.1:19280/ui/chat/fleet-lead-sub1");
    await pg.mount(h(sub.SubTopicChildLine, { name: "fleet-lead-sub1", inst: c }));
    expect(pg.root.textContent).toContain("Lead 的子主題");
    const button = pg.root.querySelector("button");
    expect(button.textContent).toBe("封存子主題");
    const calls = fetchStub({ "/ui/sub-topics/close": { ok: true } });
    // The harness answers each question through globalThis.confirm: this test answers it itself, once seen.
    const g = globalThis as { confirm?: unknown };
    const priorConfirm = g.confirm; g.confirm = undefined;
    try {
      button.dispatchEvent(ev("click"));
      await settle();
      const { confirmStore, answerConfirm } = await import("/assets/ui-confirm.js") as any;
      const q = confirmStore.get().queue[0];
      expect([q.title, q.message, q.confirmLabel]).toEqual(["封存子主題",
        "要封存這個子主題嗎？憑證自動更新評估 會先為 Lead 寫一份結論。它的資料夾和分支都會保留，之後可以重新開啟。", "封存"]);
      // A second click while asked does nothing (one question).
      button.dispatchEvent(ev("click"));
      await settle();
      expect(confirmStore.get().queue.length).toBe(1);
      answerConfirm(q.id, true);
      await settle(); await settle();
    } finally { g.confirm = priorConfirm; }
    expect(calls).toEqual([{ url: "/ui/sub-topics/close", body: { child: "fleet-lead-sub1" } }]);
  });
});

describe("item 2: a sub-topic's own replies by its title (the rig at 008e91f1)", () => {
  it("the thread draws a row's author by the page's senderLabel, else as recorded; a Hub thread passes none", async () => {
    dom = installDom({});
    const t = await i18n("en");
    const { createThread } = await import("/ui/js/chat-thread.js") as any;
    const doc = dom.document as any;
    const draw = (opts: Record<string, unknown>) => {
      const list = doc.createElement("div"), scroller = doc.createElement("div"); scroller.append(list); doc.body.append(scroller);
      const thread = createThread(list, scroller, { t, tf: t, isUser: () => false, serverNow: () => 0, onJump() {}, onEmpty() {}, ...opts });
      thread.render([{ boot: "b", id: 1, instance: "fleet-lead-sub1", role: "agent", sender: "fleet-lead-sub1", text: "done", ts: "2026-12-15T00:00:00Z" },
        { boot: "b", id: 2, instance: "fleet-lead-sub1", role: "agent", sender: "other", text: "hi", ts: "2026-12-15T00:00:01Z" }]);
      const names = [...list.querySelectorAll(".msg .sender")].map((n: any) => n.textContent);
      thread.dispose(); scroller.remove();
      return names;
    };
    expect(draw({ senderLabel: (x: any) => (x.role === "agent" && x.sender === "fleet-lead-sub1" ? "Plan" : "") })).toEqual(["Plan", "other"]);
    expect(draw({})).toEqual(["fleet-lead-sub1", "other"]);
    expect(draw({ senderLabel: () => { throw new Error("x"); } })).toEqual(["fleet-lead-sub1", "other"]);
  });
  it("the chat passes a senderLabel that names only the sub-topic's own replies by its title", () => {
    const src = readFileSync(new URL("../src/ui/panel-chat.js", import.meta.url), "utf8");
    expect(src).toContain('senderLabel: (x) => { const title = subTitleOf((appStore.get().instances || []).find((i) => i && i.name === name)); return title && x && x.role === "agent" && x.sender === name ? title : ""; },');
  });
});

describe("items 3 and 11: the chat ⋯ menu", () => {
  it("an open child offers conversion, archive and keep open; an archived child only links back", async () => {
    const c = child("open", 1, "計畫");
    const { sub } = await load([parent, c], "zh-TW");
    const items = sub.subTopicMenuItems("fleet-lead-sub1", c, [parent, c], {});
    expect(items.map((i: any) => [i.key, i.label])).toEqual([
      ["subTopicUp", "回到 Lead"],
      ["subTopicConvert", "轉為獨立 Agent"],
      ["subTopicArchive", "封存子主題"],
      ["subTopicKeepOpen", "保持開啟"],
    ]);
    expect(items.every(sub.isSubTopicMenuItem)).toBe(true);
    expect(items.find((i: any) => i.key === "subTopicKeepOpen")).toMatchObject({ checkbox: true, checked: false });
    items[0].onSelect();
    expect((mounted.at(-1) as any).window.location.pathname).toBe("/ui/chat/fleet-lead");
    expect(sub.subTopicMenuItems("fleet-lead-sub1", child("archived"), [parent], {}).map((i: any) => i.key)).toEqual(["subTopicUp"]);
  });
  it("a parent on a narrow screen: its open sub-topics and New sub-topic, then Archived; on a wide one: Archived only", async () => {
    const open = child("open", 1, "計畫"), archived = child("archived", 2, "舊的");
    const all = [parent, open, archived];
    const { sub } = await load(all, "zh-TW");
    const narrow = sub.subTopicMenuItems("fleet-lead", parent, all, { narrow: true, onArchived() {} });
    expect(narrow.map((i: any) => i.label)).toEqual(["子主題：計畫", "新增子主題", "已封存的子主題"]);
    narrow[1].onSelect();
    expect(sub.startStore.get().open).toEqual({ parent: "fleet-lead", branchMessage: null });
    narrow[0].onSelect();
    expect((mounted.at(-1) as any).window.location.pathname).toBe("/ui/chat/fleet-lead-sub1");
    expect(sub.subTopicMenuItems("fleet-lead", parent, all, { narrow: false }).map((i: any) => i.key)).toEqual(["archivedSubTopics"]);
    expect(sub.subTopicMenuItems("w", { name: "w", runtime: "windows" }, [], { narrow: true })).toEqual([]);
  });
  it("a phone's sheet: the sub-topic items are rows of their own (not under Appearance), and a child's sheet is titled by its title", async () => {
    const c = child("open", 1, "計畫");
    const { pg, sub } = await load([parent, c], "zh-TW");
    const items = [{ key: "details" }, { key: "themeLock" }, ...sub.subTopicMenuItems("fleet-lead", parent, [parent, c], { narrow: true }), { key: "archivedSubTopics" }];
    expect(items.filter(sub.isSubTopicMenuItem).map((i: any) => i.key)).toEqual(["sub:fleet-lead-sub1", "subTopicNew", "archivedSubTopics"]);
    expect(sub.isSubTopicMenuItem({ key: "subTopicUp" }) && sub.isSubTopicMenuItem({ key: "subTopicArchive" })).toBe(true);
    expect(sub.isSubTopicMenuItem({ key: "themeLock" }) || sub.isSubTopicMenuItem(null)).toBe(false);
    const { AgentSheet } = await import("/assets/agent-sheet.js") as any;
    await pg.mount(h(AgentSheet, { name: "fleet-lead-sub1", inst: c, current: "chat", items: [], extra: sub.subTopicMenuItems("fleet-lead-sub1", c, [parent, c], {}), onClose() {} }));
    const text = pg.root.ownerDocument.body.textContent;
    expect(text).toContain("計畫：更多");
    expect(text).not.toContain("fleet-lead-sub1");
    expect(text).toContain("回到 Lead");
    expect(text).toContain("封存子主題");
  });
  it("a wide pop-out window hides the chip too: its ⋯ offers New sub-topic (no child open) and the open one (Prism on #5294)", async () => {
    const pg2 = page({ url: "http://127.0.0.1:19280/ui/chat/fleet-lead?presentation=popout" }); mounted.push(pg2);
    await i18n("zh-TW");
    (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });   // a wide window
    // @ts-expect-error — a JS module of the app, with no types
    const chat = await import("../src/ui/panel-chat.js");
    const sub = await import("/ui/js/sub-topics.js") as any;
    expect([chat.chipHidden(null), chat.chipHidden({ id: "p1" })]).toEqual([true, true]);
    const none = sub.subTopicMenuItems("fleet-lead", parent, [parent], { narrow: chat.chipHidden(null) });
    expect(none.map((i: any) => i.label)).toEqual(["新增子主題"]);
    const one = child("open", 1, "計畫");
    expect(sub.subTopicMenuItems("fleet-lead", parent, [parent, one], { narrow: chat.chipHidden(null) }).map((i: any) => i.label)).toEqual(["子主題：計畫", "新增子主題"]);
    pg2.window.history.replaceState(null, "", "/ui/chat/fleet-lead");
    expect(chat.chipHidden(null)).toBe(false);                                                                    // a plain wide chat: the chip shows
  });
  it("the sidebar's search finds a sub-topic by its title as well as its id (Prism on #5294)", async () => {
    dom = installDom({});
    await i18n("en");
    const nav = await import("/assets/instance-nav.js") as any;
    const row = { name: "dev-sub1", parent: "dev", sub_topic: { title: "Compare logs", state: "open" } };
    expect(["compare", "dev-sub1", "nothing"].map((q) => nav.instanceMatchesFilter(row, nav.normalizeFilter(q)))).toEqual([true, true, false]);
  });
  it("the theme items say 外觀 in zh-TW (主題 is also a chat's topic)", async () => {
    const t = await i18n("zh-TW");
    dom = installDom({});
    expect(["chat.themeLock", "chat.themeUnlock", "chat.themeReset"].map((k) => t(k))).toEqual(["鎖定外觀", "解除外觀鎖定", "重設外觀…"]);
    expect(t("chat.themeResetConfirm", "x")).not.toContain("；");
  });
});

describe("items 9 and 10: the start form and the child's first line", () => {
  it("an empty title: the error under the title, the field marked; examples; the folder note folded under Folder; no toast", async () => {
    // Another parent: the form remembers each parent's folder kind for the page's life.
    const plain = { name: "plain-lead", display_name: "Plain", status: "running", backend: "claude-code" };
    const { pg, sub } = await load([plain], "zh-TW");
    fetchStub({ "/ui/workspace": { repo: false } });
    await pg.mount(h(sub.SubTopicStartDialog, { parent: "plain-lead", onClose() {} }));
    await settle(); await settle();
    const input = pg.root.querySelector('input[type="text"]');
    expect(input.getAttribute("placeholder")).toBe("例如：比較兩種記錄格式");
    expect(pg.root.querySelector("textarea").getAttribute("placeholder")).toBe("例如：要決定什麼、哪些不要動");
    const folded = pg.root.querySelector("details.sub-topic-folder");
    expect(folded.querySelector("summary").textContent).toBe("資料夾");
    expect(folded.querySelector("[data-sub-topic-folder]").textContent).toContain("Plain 的資料夾");
    pg.root.querySelector(".btn-primary").dispatchEvent(ev("click"));
    await settle();
    const error = pg.root.querySelector("#sub-topic-title-error");
    expect(error.textContent).toBe("請替子主題取個標題。");
    expect(error.parentNode).toBe(input.parentNode);
    expect([input.getAttribute("aria-invalid"), input.getAttribute("aria-describedby")]).toEqual(["true", "sub-topic-title-error"]);
    input.value = "x"; input.dispatchEvent(ev("input"));
    await settle();
    expect(pg.root.querySelector("#sub-topic-title-error")).toBeNull();
  });
  it("a start that succeeds leaves no toast behind, and the new child's empty chat says where it starts from", async () => {
    const { pg, sub } = await load([parent], "zh-TW");
    fetchStub({ "/ui/workspace": { repo: true }, "/ui/sub-topics/start": { ok: true, child: "fleet-lead-sub1" } });
    let closed = 0;
    await pg.mount(h(sub.SubTopicStartDialog, { parent: "fleet-lead", onClose: () => { closed++; } }));
    const input = pg.root.querySelector('input[type="text"]');
    input.value = "計畫"; input.dispatchEvent(ev("input"));
    await settle();
    pg.root.querySelector(".btn-primary").dispatchEvent(ev("click"));
    await settle(); await settle();
    expect(closed).toBe(1);
    expect((mounted.at(-1) as any).window.location.pathname).toBe("/ui/chat/fleet-lead-sub1");
    expect(pg.root.ownerDocument.querySelector(".toasts .toast")).toBeNull();
    expect(sub.subTopicFirstLine(child("open"))).toBe("從 Lead 的對話開始，帶著最近的訊息和說明。");
    expect(sub.subTopicFirstLine(parent)).toBe("");
  });
  it("no new zh-TW string uses 「；」, and each one is registered", async () => {
    const t = await i18n("zh-TW");
    await import("/ui/js/sub-topics.js");
    for (const k of ["titleExample", "briefExample", "folder", "closed", "noConclusion", "close", "up", "closeAsk", "closeGo", "settingsNote", "firstLine",
      "capAgent", "capFleet", "messageGone", "menuItem"]) {
      expect(t(`subTopic.${k}`)).not.toContain("；");
      expect(t(`subTopic.${k}`)).not.toBe(`subTopic.${k}`);
    }
  });
});

describe("Discord sub-topic opt-out", () => {
  it.each([true, false])("checks sharing by default only when Web echo is on (%s)", async enabled => {
    const { pg, sub } = await load([{ ...parent, discord_sub_topics: enabled }], "en");
    const calls = fetchStub({ "/ui/workspace": { repo: true }, "/ui/sub-topics/start": { status: 409, body: capBody } });
    await pg.mount(h(sub.SubTopicStartDialog, { parent: parent.name, onClose() {} }));
    const box = pg.root.querySelector('input[type="checkbox"]');
    expect(!!box.checked).toBe(enabled);
    expect(!!box.disabled).toBe(!enabled);
    expect(pg.root.textContent).toContain(enabled ? "Anyone who can see" : "Web echo is off");
    if (enabled) {
      box.checked = false;
      box.dispatchEvent(ev("change"));
    }
    const input = pg.root.querySelector('input[type="text"]');
    input.value = "Plan";
    input.dispatchEvent(ev("input"));
    await settle();
    pg.root.querySelector(".btn-primary").dispatchEvent(ev("click"));
    await settle();
    expect(calls.at(-1)?.body).toMatchObject({ discord: false });
  });
});
