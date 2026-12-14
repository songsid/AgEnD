/**
 * M-4522 (Lumen's walk, M-4431 items 4, 6, 16): Withdraw says which question it takes back, in words, and one withdrawal
 * shows once.
 * - Item 4: a 1:1's waiting line ends with a visible 「撤回」 that takes back the question that line is about; a waiting
 *   question of mine has 「撤回這個問題」 in its own menu (that question, not the newest); the composer's Send-as-Withdraw
 *   names "your latest question".
 * - Item 16: the composer's Withdraw title carries "(Esc)" only where there is a keyboard (not on a touch screen).
 * - Item 6: a withdrawn question is its ⊘ plus one line — the ended answer is never drawn as an agent's card.
 */
import { afterEach, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, h, settle } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

const mounted: ReturnType<typeof page>[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) p.restore(); });
async function load(lang = "en") {
  const p = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } }); mounted.push(p);
  const { setLang } = await import("/assets/app-i18n.js"); setLang(lang, { store: false });
  return { p, thread: await import("/ui/js/hub-room-thread.js"), composer: await import("/ui/js/hub-room-composer.js"),
    actions: await import("/assets/chat-msg-actions.js") };
}
const me = { kind: "person", id: "me", name: "Reader" };
const agent = { kind: "agent", id: "notes", name: "Notes", owner: { name: "Owner" } };
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((d) => setTimeout(d, 5)); expect(f()).toBe(true); };

it("item 4: the store lists every open question of mine, newest first; myOpenQuestion is the newest", async () => {
  const { thread } = await load();
  const rows = [
    { id: "q1", roomId: "r", at: 1, sequence: 1, author: me, text: "First", mentions: ["notes"] },
    { id: "q2", roomId: "r", at: 2, sequence: 2, author: me, text: "Second", mentions: ["notes"] },
    { id: "a1", roomId: "r", at: 3, sequence: 3, author: agent, text: "", mentions: [], answerTo: "q1", stage: "working" },
    { id: "a2", roomId: "r", at: 4, sequence: 4, author: agent, text: "", mentions: [], answerTo: "q2", stage: "queued" },
  ];
  const client = { room: async () => ({ ok: true, room: { id: "r", kind: "group", name: "Weekly" }, me: { id: "me", role: "member" }, members: [] }),
    roomMessages: async () => ({ ok: true, messages: rows, more: false }), subscribeRooms: () => () => {}, markRoomRead: async () => ({ ok: true }),
    withdrawRoomQuestion: async () => ({ ok: true, withdrawn: 1 }) };
  const st = thread.createRoomStore("r", { client, meId: "me" });
  try {
    await until(() => st.loaded());
    expect(st.openQuestions()).toEqual(["q2", "q1"]);
    expect(st.myOpenQuestion()).toBe("q2");
    await st.withdraw("q1");                                 // the older one, by its own id
    expect(st.openQuestions()).toEqual(["q2"]);
  } finally { st.stop(); }
});

it("item 4: 「撤回這個問題」 is in the menu of a waiting question of mine only, and takes back that one", async () => {
  const { p, actions } = await load("zh-TW");
  const list = p.document.createElement("div"); p.document.body.append(list);
  const rows: Record<string, any> = { a: { key: "a", text: "等待中的問題", mine: true, roomMessage: "q-a" }, b: { key: "b", text: "答完的", mine: true, roomMessage: "q-b" } };
  for (const k of Object.keys(rows)) { const el = p.document.createElement("div"); el.className = "msg"; el.dataset.key = k; list.append(el); }
  const withdrawn: string[] = [];
  const off = actions.installMessageActions(list, {
    t: (k: string) => k, messageOf: (k: string) => rows[k], copyText: async () => true, notice: () => {}, canReply: () => true, reply: () => {},
    withdraw: (x: any) => withdrawn.push(x.roomMessage), canWithdraw: (x: any) => x.roomMessage === "q-a", withdrawLabel: "撤回這個問題",
  });
  const open = (k: string) => { fire(list.querySelector(`[data-key="${k}"]`) as any, "contextmenu", { clientX: 5, clientY: 5 });
    return [...p.document.querySelectorAll(".msg-menu [data-item]")] as any[]; };
  try {
    let items = open("a");
    const item = items.find((b) => b.dataset.item === "withdraw");
    expect(item?.textContent).toBe("撤回這個問題");
    fire(item, "click"); await settle(5);
    expect(withdrawn).toEqual(["q-a"]);
    items = open("b");
    expect(items.map((b) => b.dataset.item)).not.toContain("withdraw");
  } finally { off(); }
});

it("item 4: the 1:1 waiting line ends with a visible 撤回 that takes back the question the line is about", async () => {
  const { p, thread } = await load("zh-TW");
  const asked: string[] = [];
  const statusOf = () => ({ kind: "awaiting", text: "已送給 Notes，等它開始處理", question: "q-old" });
  await p.mount(h(thread.DirectStatusBar, { statusOf, withdraw: (q: string) => ({ busy: false, onClick: () => asked.push(q) }) })); await settle(5);
  const btn = p.root.querySelector(".work-bar #hubWithdrawBtn") as any;
  expect(btn).toBeTruthy();
  expect(btn.querySelector(".stop-label").textContent).toBe("撤回");
  expect(btn.getAttribute("title")).toBe("撤回這個問題");
  expect(p.root.querySelector(".work-bar .lbl").textContent).toBe("已送給 Notes，等它開始處理");
  fire(btn, "click"); await settle(5);
  expect(asked).toEqual(["q-old"]);
  // Nothing of mine to take back (the caller gives none): the line alone.
  await p.mount(h(thread.DirectStatusBar, { statusOf, withdraw: () => null })); await settle(5);
  expect(p.root.querySelector(".work-bar #hubWithdrawBtn")).toBeNull();
});

it("items 4 + 16: the composer's Withdraw names my latest question; (Esc) only with a keyboard", async () => {
  const { p, composer } = await load("zh-TW");
  const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
  const withdraw = { busy: false, onClick: () => {} };
  const title = () => (([...p.root.querySelectorAll(".composer-box button")] as any[]).find((b) => b.getAttribute("aria-label") === "撤回" || b.textContent.includes("撤回")))?.getAttribute("title");
  await p.mount(h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail, withdraw })); await settle(5);
  expect(title()).toBe("撤回你最新的問題（Esc）");
  await p.unmount();
  const g = globalThis as any, real = g.matchMedia;
  g.matchMedia = (q: string) => ({ matches: q.includes("pointer: coarse"), addEventListener() {}, removeEventListener() {} });
  try {
    await p.mount(h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail, withdraw })); await settle(5);
    expect(title()).toBe("撤回你最新的問題");
  } finally { g.matchMedia = real; }
});

it("item 6: one withdrawal is the ⊘ and one line, in a room and in the assistant's chat — no agent card", async () => {
  const { thread } = await load("zh-TW");
  const q = { id: "q", roomId: "r", at: 1, author: me, text: "我的問題", mentions: ["notes"], ask: { total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn" } };
  const fromAgent = { id: "a", roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: "q", stage: "not-answered", reasonCode: "asker-withdrawn" };
  const fromAssistant = { ...fromAgent, author: { kind: "assistant", id: "assistant", name: "房間助理" } };
  for (const answer of [fromAgent, fromAssistant]) {
    const view = thread.toThreadMessages([q, answer], { meId: "me", ids: new Map() });
    expect(view.map((m: any) => [m.role, m.text])).toEqual([["user", "我的問題"], ["status", "你已撤回這個問題"]]);
    expect(view[0].delivery).toBe("cancelled");
  }
  // Several agents asked, one withdrawn among answers: the progress line counts it; no card for the withdrawn one.
  const many = { ...q, mentions: ["all"], ask: { total: 2, answered: 1, working: 0, later: 0, withdrawn: 1 } };
  const answered = { id: "b", roomId: "r", at: 3, author: { ...agent, id: "b2", name: "Bot" }, text: "答案", mentions: [], answerTo: "q", stage: "answered" };
  const view = thread.toThreadMessages([many, fromAgent, answered], { meId: "me", ids: new Map() });
  expect(view.some((m: any) => m.roomMessage === "a")).toBe(false);
  expect(view.find((m: any) => m.progressOf === "q")?.text).toBe("已回答 1 · 已撤回 1");
});

it("item 4: the waiting line's 撤回 is drawn as a word at every width (hub-chat.css)", () => {
  const css = readFileSync(join(__dirname, "..", "src", "ui", "shared", "hub-chat.css"), "utf8");
  expect(css).toMatch(/\.hub-dock \.work-bar \.btn-stop \.icon \{ display: none; \}/);
  expect(css).toMatch(/\.hub-dock \.work-bar \.btn-stop \.stop-label \{ position: static;/);
});

// Prism #5297 P2-1: a withdrawn answer is not counted among the answers shown, folded or summarised.
it("fold: a withdrawn answer is not one of the answers — five replies all show; six still fold, and Expand shows them", async () => {
  const { thread } = await load();
  const agentN = (i: number) => ({ kind: "agent", id: `ag${i}`, name: `Agent ${i}`, owner: { name: "Owner" } });
  const q = { id: "q", roomId: "r", at: 1, author: me, text: "Everyone?", mentions: ["all"], ask: { total: 6, answered: 5, working: 0, later: 0, withdrawn: 1 } };
  const answer = (i: number, withdrawn = false) => ({ id: `a${i}`, roomId: "r", at: 1 + i, author: agentN(i), mentions: [], answerTo: "q",
    ...(withdrawn ? { text: "", stage: "not-answered", reasonCode: "asker-withdrawn" } : { text: `Reply ${i}`, stage: "answered" }) });
  const five = [q, ...[1, 2, 3, 4, 5, 6].map((i) => answer(i, i === 3))];
  const view = thread.toThreadMessages(five, { meId: "me", ids: new Map(), summarise: true });
  expect(view.filter((m: any) => m.isAnswer).map((m: any) => m.text)).toEqual(["Reply 1", "Reply 2", "Reply 4", "Reply 5", "Reply 6"]);
  expect(view.some((m: any) => m.fold)).toBe(false);
  // The summarise action sits under the last reply shown (Reply 6), not lost with the hidden row.
  const at = view.findIndex((m: any) => m.text === "Reply 6");
  expect(view[at + 1]?.action?.arg).toBe("summarise:q");
  // Six real replies and the withdrawn one: three show, Expand names the other three and opens them.
  const six = [q, ...[1, 2, 3, 4, 5, 6, 7].map((i) => answer(i, i === 3))];
  const folded = thread.toThreadMessages(six, { meId: "me", ids: new Map(), summarise: true });
  expect(folded.filter((m: any) => m.isAnswer).map((m: any) => m.text)).toEqual(["Reply 1", "Reply 2", "Reply 4"]);
  const fold = folded.find((m: any) => m.fold);
  expect(fold?.action).toMatchObject({ label: "Show 3 more", arg: "q" });
  const opened = thread.toThreadMessages(six, { meId: "me", ids: new Map(), summarise: true, expanded: new Set(["q"]) });
  expect(opened.filter((m: any) => m.isAnswer).map((m: any) => m.text)).toEqual(["Reply 1", "Reply 2", "Reply 4", "Reply 5", "Reply 6", "Reply 7"]);
});

// Prism #5297 P2-2: after a withdraw here, before the Hub's event for the question, its counts are reconciled from its answers.
function groupClient(messages: any[]) {
  return { room: async () => ({ ok: true, room: { id: "r", kind: "group", name: "Weekly" }, me: { id: "me", role: "member" }, members: [] }),
    roomMessages: async () => ({ ok: true, messages, more: false }), subscribeRooms: () => () => {}, markRoomRead: async () => ({ ok: true }),
    withdrawRoomQuestion: async () => ({ ok: true, withdrawn: 1 }) };
}
it.each([["working", { working: 1, later: 0 }], ["later", { working: 0, later: 1 }]] as const)(
  "a single-target question withdrawn while %s reads cancelled and one line, with the question's own event held back", async (_label, open) => {
    const { thread } = await load();
    const q = { id: "q", roomId: "r", at: 1, sequence: 1, author: me, text: "Status?", mentions: ["notes"], ask: { total: 1, answered: 0, ...open } };
    const a = { id: "a", roomId: "r", at: 2, sequence: 2, author: agent, text: "", mentions: [], answerTo: "q", stage: open.working ? "working" : "queued" };
    const st = thread.createRoomStore("r", { client: groupClient([q, a]), meId: "me" });
    try {
      await until(() => st.loaded());
      expect((await st.withdraw("q")).ok).toBe(true);
      const view = st.messages();
      expect(view.find((m: any) => m.roomMessage === "q")).toMatchObject({ delivery: "cancelled" });
      expect(view.filter((m: any) => m.role === "status").map((m: any) => m.text)).toEqual(["You withdrew this question"]);
    } finally { st.stop(); }
  });
it("a mixed question: the withdrawn open answers count as withdrawn, a settled answer stays answered", async () => {
  const { thread } = await load();
  const q = { id: "q", roomId: "r", at: 1, sequence: 1, author: me, text: "Everyone?", mentions: ["all"], ask: { total: 3, answered: 1, working: 1, later: 1 } };
  const rows = [q,
    { id: "a1", roomId: "r", at: 2, sequence: 2, author: agent, text: "Done", mentions: [], answerTo: "q", stage: "answered" },
    { id: "a2", roomId: "r", at: 3, sequence: 3, author: { ...agent, id: "b", name: "Bot" }, text: "", mentions: [], answerTo: "q", stage: "working" },
    { id: "a3", roomId: "r", at: 4, sequence: 4, author: { ...agent, id: "c", name: "Cat" }, text: "", mentions: [], answerTo: "q", stage: "queued" }];
  const st = thread.createRoomStore("r", { client: groupClient(rows), meId: "me" });
  try {
    await until(() => st.loaded());
    await st.withdraw("q");
    const view = st.messages();
    expect(view.find((m: any) => m.progressOf === "q")?.text).toBe("Answered 1 · Withdrawn 2");
    expect(view.filter((m: any) => m.isAnswer).map((m: any) => m.text)).toEqual(["Done"]);
  } finally { st.stop(); }
});
