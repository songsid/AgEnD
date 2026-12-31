/**
 * M-5992 (#6262): forward a message to another agent — the page's side, on the mini DOM:
 * - Forward in the message menu, right under Reply, only where the page offers it;
 * - the chooser: the agents in the sidebar's order, read once when it opens; search keeps that order; one agent; a note;
 *   one id per message and agent, so a second press never sends twice; what went wrong is said, and nothing is lost;
 * - the card: whose words, the words, what didn't go along, the way to the original; bad positions show the plain text.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { installDom, fire, MiniEvent, type MiniPage } from "./helpers/mini-dom.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

let dom: MiniPage | null = null;
const offs: Array<() => void> = [], mounted: AppPage[] = [];
const shut = async () => { for (const f of offs.splice(0)) f(); (dom as MiniPage | null)?.restore(); dom = null; for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); vi.unstubAllGlobals(); };
afterEach(shut);
async function i18n(lang: "en" | "zh-TW" = "en") { const { t, setLang } = await import("/assets/app-i18n.js") as any; await import("/ui/js/chat-strings.js"); setLang(lang, { store: false }); return t; }
const row = (over: Record<string, unknown> = {}) => ({ boot: "ab12", id: 1, instance: "a", role: "agent", sender: "a", text: "the plan", ts: "2026-12-31T09:00:00Z", ...over });
const agent = (name: string, over: Record<string, unknown> = {}) => ({ name, status: "running", backend: "claude-code", ...over });

describe("the chooser", () => {
  const FLEET = [agent("a", { display_name: "Atlas" }), agent("b", { tags: ["Work"] }), agent("c", { tags: ["Work"], display_name: "Docs helper", guests_read: true }), agent("d", { tags: ["Home"] }), agent("s1", { parent: "c", sub_topic: { title: "A side question", state: "open" } }), agent("s2", { parent: "c", sub_topic: { title: "Old", state: "archived" } }), agent("s3", { parent: "c", sub_topic: { title: "Ending", state: "closing" } })];
  async function open(opts: { lang?: "en" | "zh-TW"; row?: any; answer?: (body: any) => { status: number; body: unknown } } = {}) {
    const pg = page(); mounted.push(pg); await i18n(opts.lang);
    const store = await import("/assets/app-store.js") as any, nav = await import("/assets/instance-nav.js") as any, m = await import("/ui/js/chat-forward.js") as any, toasts = await import("/assets/ui-toast.js") as any;
    store.appStore.set((v: any) => ({ ...v, instances: FLEET, exec: {}, awaiting: {} }));
    nav.navStore.set({ order: { groups: new Map([["Home", 0], ["Work", 1]]), insts: new Map([["c", 0], ["b", 1]]) }, favorites: ["d"], sort: { mode: "custom", favs: "fixed" }, filter: { q: "zzz", status: ["crashed"], cli: [] }, collapsed: new Set(["Work"]) });
    offs.push(() => { m.forwardStore.set({ open: null }); nav.navStore.set({ order: { groups: new Map(), insts: new Map() }, favorites: [], filter: { q: "", status: [], cli: [] }, collapsed: new Set() }); store.appStore.set((v: any) => ({ ...v, instances: [] })); });
    const sent: any[] = []; vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: any) => { const body = JSON.parse(init.body); sent.push(body); const r = opts.answer?.(body) ?? { status: 200, body: { sent: true, messageId: "m" } }; return { ok: r.status < 300, status: r.status, json: async () => r.body }; }));
    await pg.mount(h("div", {}, h(m.ForwardHost, { name: "a" }), h(toasts.Toasts, {}))); m.openForward("a", opts.row ?? row()); await settle(3);
    const q = (s: string) => pg.root.querySelector(s), all = (s: string) => [...pg.root.querySelectorAll(s)];
    return { pg, m, nav, store, sent, q, names: () => all(".fwd-name").map((e: any) => e.textContent), groups: () => all(".fwd-group-head").map((e: any) => e.textContent), toasts: () => all(".toast").map((e: any) => e.textContent),
      pick: async (name: string) => { const r = all('input[type="radio"]').find((e: any) => (e.value ?? e.getAttribute("value")) === name) as any; r.checked = true; fire(r, "change"); await settle(2); },
      type: async (sel: string, v: string) => { const e = q(sel); e.value = v; fire(e, "input"); await settle(2); }, press: async () => { fire(q(".fwd-send"), "click"); await settle(4); } };
  }
  it("the agents stand as in the sidebar: favourites, then its groups in its order, a sub-topic under its parent; not this chat's agent, nor a closed sub-topic; folds and the filter are ignored", async () => {
    const d = await open(); expect(d.groups()).toEqual(["Favorites", "Work"]); expect(d.names()).toEqual(["d", "Docs helper", "A side question", "b"]);
    expect([...d.pg.root.querySelectorAll(".fwd-row")].map((e: any) => e.getAttribute("data-depth"))).toEqual(["0", "0", "1", "0"]);
  });
  it("read once: a new order, or an agent that comes, moves nothing while it is open", async () => {
    const d = await open(), before = d.names(); d.nav.navStore.set({ favorites: [], order: { groups: new Map(), insts: new Map() } }); d.store.appStore.set((v: any) => ({ ...v, instances: [...FLEET, agent("new")] })); await settle(3); expect(d.names()).toEqual(before);
  });
  it("search: by a name or the id behind it, in the same order; none says so", async () => {
    const d = await open(); await d.type(".fwd-find", "DOCS"); expect(d.names()).toEqual(["Docs helper"]); await d.type(".fwd-find", "c"); expect(d.names()).toEqual(["Docs helper"]); await d.type(".fwd-find", "nobody"); expect(d.q(".fwd-none").textContent).toBe("No agent matches");
  });
  it("sends the message's place and the note, never its words; then says so and closes", async () => {
    const d = await open(); expect(d.q(".fwd-send").disabled).toBe(true); expect(d.q(".fwd-to")).toBeNull(); await d.pick("c"); expect(d.q(".fwd-send").disabled).toBe(false); expect(d.q(".fwd-to").textContent).toBe("To: Docs helper"); expect(d.pg.root.querySelectorAll(".fwd-check")).toHaveLength(1); await d.type(".fwd-find", "nobody"); expect(d.q(".fwd-to").textContent).toBe("To: Docs helper"); await d.type(".fwd-find", ""); await d.type(".fwd-note textarea", "look"); await d.press();
    expect(d.sent).toEqual([{ instance: "c", message: "look", forward: { instance: "a", boot: "ab12", id: 1 }, clientId: expect.stringMatching(/^[0-9a-f]{32}$/) }]); expect(d.q(".fwd-dlg")).toBeNull(); expect(d.toasts()).toEqual(["Forwarded to Docs helper"]);
  });
  it.each(["en", "zh-TW"] as const)("why it didn't go is said in the page's language, never in the server's own words (%s)", async (lang) => {
    const { m } = await open({ lang }), zh = lang === "zh-TW", raw = "SERVER ENGLISH", say = (r: any, status = 400) => m.whyNot(r, status), lead = zh ? "無法轉傳：" : "Couldn't forward it: ";
    for (const [r, status, en, tw] of [
      [{ reason: "forward_file" }, 500, "the file could not be stored", "檔案無法儲存"], [{}, 404, "this agent is no longer here", "這個 Agent 已經不在了"], [{ code: "sub_topic_closing" }, 409, "this sub-topic is writing its conclusion", "這個子主題正在收尾"],
      [{ code: "sub_topic_archived" }, 409, "this sub-topic is archived; reopen it first", "這個子主題已封存，請先重新開啟"], [{ reason: "forward_admin_only" }, 403, "only an administrator can forward", "只有管理員可以轉傳"],
      [{ reason: "forward_local_admin" }, 403, "this agent only takes messages from an administrator on the local dashboard", "這個 Agent 只接受管理員從本機儀表板傳送的訊息"], [{ reason: "no_connection" }, 0, "it did not reach AgEnD — check the connection", "沒有送到 AgEnD，請檢查網路連線"],
      [{}, 400, "That did not work — try again.", "沒有成功，請再試一次。"], [{ reason: "constructor" }, 400, "That did not work — try again.", "沒有成功，請再試一次。"],
    ] as const) expect(say({ error: raw, ...r }, status), JSON.stringify(r)).toBe(lead + (zh ? tw : en));
    for (const reason of ["wake_capacity", "wake_credentials", "wake_timeout", "instance_stopped", "delivery_unavailable", "delivery_changed", "machine_limit"]) { const said = say({ error: raw, reason, limit: 5, holders: [{ name: "b" }, { name: "c", unknown: true }] }, 503); expect(said.startsWith(lead)).toBe(true); expect(said).not.toMatch(/SERVER|sendFailure|\{\d\}/); if (reason === "machine_limit") expect(said).toMatch(/5.*b, c/); if (zh) expect(said).toMatch(/[\u4e00-\u9fff]{4}/); }
    const { t: server, setLocale } = await import("../src/locale.js"), { t: page } = await import("/assets/app-i18n.js") as any; await import("/ui/js/general-location.js"); expect(page("generalLocation.offline")).toMatch(zh ? /電腦/ : /offline/);
    for (const hold of ["offline", "start_failed", "exit_unconfirmed"] as const) {   // the Fleet speaks the other language: the page still says its own, the same notice
      setLocale(zh ? "en" : "zh-TW"); const error = server(`general_location.${hold}`); setLocale(lang); const own = server(`general_location.${hold}`); setLocale("en"); expect(own).not.toBe(error); expect(say({ error, reason: `general_${hold}` }, 409)).toBe(lead + own);
    }
    expect(say({ error: raw, reason: "general_hold" }, 409)).toBe(lead + (zh ? "沒有成功，請再試一次。" : "That did not work — try again.")); expect(say(null, 502)).not.toContain("undefined"); expect(say({ reason: "forward_gone" }, 409)).toBe(zh ? "這則訊息已經不在了。" : "That message is no longer here."); expect(say({ reason: "forward_no_commands" })).toBe(zh ? "說明不能以 / 開頭。" : "A note can't start with /.");
  });
  it("a failure keeps the dialog and the note; the same message again has the same id, another agent or note a new one", async () => {
    let n = 0; const d = await open({ answer: () => (++n < 4 ? { status: 503, body: { error: "The instance went away" } } : { status: 200, body: { sent: true } }) }); await d.pick("c"); await d.type(".fwd-note textarea", "look"); await d.press();
    expect(d.q(".feedback.error").textContent).toBe("Couldn't forward it: That did not work — try again."); expect(d.q(".fwd-note textarea").value).toBe("look"); await d.press(); await d.pick("b"); await d.press(); await d.type(".fwd-note textarea", "look here"); await d.press();
    const ids = d.sent.map((s) => s.clientId); expect(ids[1]).toBe(ids[0]); expect(new Set(ids).size).toBe(3); expect(d.q(".fwd-dlg")).toBeNull();
  });
  it("the message is gone; a note that is a command; files that didn't go", async () => {
    const gone = await open({ answer: () => ({ status: 409, body: { error: "x", reason: "forward_gone" } }) }); await gone.pick("c"); await gone.press(); expect(gone.q(".feedback.error").textContent).toBe("That message is no longer here.");
    await gone.type(".fwd-note textarea", " /stop"); expect([gone.q(".fwd-send").disabled, gone.q(".feedback.error").textContent]).toEqual([true, "A note can't start with /."]);
    await shut(); const left = await open({ answer: () => ({ status: 200, body: { sent: true, files_left: ["a.png", "b.md"] } }) }); await left.pick("c"); await left.press(); expect(left.toasts()).toContain("Not sent along: a.png, b.md");
    await shut(); const text = await open({ answer: () => ({ status: 200, body: { sent: true, files_left: ["a.png"], text_only: true } }) }); await text.pick("c"); await text.press(); expect(text.toasts()).toContain("This agent can only take text. The files weren't sent.");
  });
  it("says that guests read there, only for an agent they may use", async () => {
    const d = await open(); expect(d.q(".fwd-guests")).toBeNull(); await d.pick("b"); expect(d.q(".fwd-guests")).toBeNull(); await d.pick("c"); expect(d.q(".fwd-guests").textContent).toBe("Guests of this agent can read it too.");
  });
  it("shows what goes: a forward's own words and first writer; in zh-TW", async () => {
    const d = await open({ lang: "zh-TW", row: row({ role: "user", sender: "Ops", text: "看\n\n轉傳自 Mia：\n原本的話", forward: { at: 3, words: 12, from: "Mia", ts: "2026-12-30T09:00:00Z" } }) }); expect(d.q(".fwd-what .fwd-head").textContent.startsWith("Mia · ")).toBe(true); expect(d.q(".fwd-words").textContent).toBe("原本的話");
    expect([d.q(".dlg-title").textContent, d.q(".fwd-send").textContent, d.q(".fwd-find").getAttribute("placeholder")]).toEqual(["轉傳訊息", "傳送", "尋找 Agent"]);
  });
  it("the search field is one of the app's; the words' blank lines are left out of the few shown", async () => {
    const d = await open({ row: row({ text: "one\n\n\ntwo\nthree\n" }) }); expect(d.q(".field > .fwd-find")).not.toBeNull(); expect(d.q(".fwd-words").textContent).toBe("one\ntwo\nthree");
  });
  it("offered on a stored message of a person or an agent only", async () => {
    const { m } = await open(); expect([m.mayForward(row()), m.mayForward(row({ role: "user" }))]).toEqual([true, true]);
    for (const bad of [row({ role: "status" }), row({ secretRequest: {} }), row({ secretAsk: true }), row({ contactTicket: {} }), row({ outgoing: {} }), row({ kept: true }), row({ boot: undefined })]) expect(m.mayForward(bad)).toBe(false);
  });
});

describe("in the chat", () => {
  async function thread(rows: any[], lang: "en" | "zh-TW" = "en") {
    dom = installDom({}); const t = await i18n(lang); await import("/ui/js/chat-forward.js"); const { createThread } = await import("/ui/js/chat-thread.js") as any, doc = dom.document as any, list = doc.createElement("div"), sc = doc.createElement("div"); sc.append(list); doc.body.append(sc);
    const th = createThread(list, sc, { t, tf: t, isUser: (x: any) => x.role === "user", serverNow: () => 0, onJump() {}, onEmpty() {} }); th.render(rows); offs.push(() => th.dispose()); return { doc, list, th, t };
  }
  const text = "look\n\nForwarded from Docs:\n**bold** <b>x</b>", forward = { at: 6, words: 27, from: "Docs", chat: "Docs", ts: "2026-12-30T09:00:00Z", ref: { instance: "c", boot: "cd34", id: 9 } };
  it("the note, then the card: whose, the words (escaped), the way to the original", async () => {
    const { list } = await thread([row({ role: "user", sender: "Ops", text, forward })]), card = list.querySelector(".fwd-card"); expect(card.querySelector(".fwd-head").textContent.startsWith("Forwarded · Docs · ")).toBe(true);
    expect(card.querySelector("strong").textContent).toBe("bold"); expect(card.textContent).toContain("<b>x</b>"); expect(card.querySelector(".fwd-open").getAttribute("href")).toBe("/ui/chat/c#m=cd34-9");
    expect(list.querySelector(".body").textContent.startsWith("look")).toBe(true); expect(list.textContent).not.toContain("Forwarded from Docs:");
  });
  it("its files are in the card, under the words; anybody else's message keeps them below it", async () => {
    const file = { id: "f".repeat(32), kind: "document", name: "guide.md", size: 5, mime: "text/plain" }, { list } = await thread([row({ id: 1, role: "user", text, forward, attachments: [file] }), row({ id: 2, role: "user", text: "mine", attachments: [file] })]);
    const card = list.querySelector(".fwd-card"); expect(card.querySelectorAll(".atts")).toHaveLength(1); expect(list.querySelectorAll(".atts")).toHaveLength(2); expect(card.children.map((e: any) => e.className.split(" ")[0])).toEqual(["fwd-head", "md", "atts", "text-card", "fwd-open"]);
  });
  it("no note, no address, files left", async () => {
    const { list } = await thread([row({ role: "user", text: text.slice(6), forward: { ...forward, at: 0, words: 21, ref: undefined, gone: ["a<b>.png"] } })], "zh-TW"); expect(list.querySelector(".fwd-open")).toBeNull(); expect(list.querySelector(".fwd-left").textContent).toBe("沒有一起傳送：a<b>.png"); expect(list.querySelector(".body > .md")).toBeNull();
  });
  it("positions that don't fit, or an agent's row: the plain text", async () => {
    const { list } = await thread([row({ id: 1, role: "user", text, forward: { at: 6, words: 999 } }), row({ id: 2, role: "agent", text, forward })]); expect(list.querySelector(".fwd-card")).toBeNull(); expect(list.textContent).toContain("Forwarded from Docs:");
  });
  it("Forward stands under Reply, where the page offers it", async () => {
    const { list, th, t, doc } = await thread([row(), row({ id: 2, role: "user", text: "mine" })]), { installMessageActions } = await import("/ui/js/chat-msg-actions.js") as any, forwardTo = vi.fn();
    offs.push(installMessageActions(list, { t, messageOf: th.messageOf, reply() {}, copyText: async () => true, notice() {}, forward: forwardTo, forwardLabel: t("chatForward.menu"), canForward: (x: any) => x.id === 1, pin() {}, canPin: () => true }));
    const items = (key: string) => { doc.dispatchEvent(new MiniEvent("keydown", { key: "Escape", bubbles: true })); list.querySelector(`[data-key="${key}"] .body`).dispatchEvent(new MiniEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 })); return [...doc.body.querySelectorAll(".msg-menu button")] as any[]; };
    expect(items("ab12-2").map((b) => b.dataset.item)).toEqual(["reply", "pin", "copyText"]); const first = items("ab12-1"); expect(first.map((b) => b.dataset.item)).toEqual(["reply", "forward", "pin", "copyText"]); fire(first[1], "click"); expect(forwardTo.mock.calls[0]![0].id).toBe(1);
  });
});
