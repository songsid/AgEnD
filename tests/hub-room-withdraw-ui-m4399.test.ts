/**
 * M-4399 PR1 (UI): Withdraw my open Hub question — the thread's words for a withdrawn answer (group and 1:1), the store's
 * open-question pick and its withdraw, and the composer: Send turns into Withdraw while my question is open and the box is
 * empty; Esc withdraws, unless a dialog or menu that Esc would close is open.
 */
import { afterEach, expect, it } from "vitest";
import { page, h, settle } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

const mounted: ReturnType<typeof page>[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) p.restore(); });
async function load(lang = "en") {
  const p = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } }); mounted.push(p);
  const { setLang } = await import("/assets/app-i18n.js"); setLang(lang, { store: false });
  return { p, thread: await import("/ui/js/hub-room-thread.js"), composer: await import("/ui/js/hub-room-composer.js") };
}
const me = { kind: "person", id: "me", name: "Reader" }, other = { kind: "person", id: "bob", name: "Bob" };
const agent = { kind: "agent", id: "notes", name: "Notes", owner: { name: "Owner" } };
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((d) => setTimeout(d, 5)); expect(f()).toBe(true); };

it("words a withdrawn answer in a group room, and the question's progress and reason", async () => {
  const { thread } = await load();
  const q = { id: "q", roomId: "r", at: 1, author: me, text: "Keep me", mentions: ["notes"], ask: { total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn" } };
  const a = { id: "a", roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: "q", stage: "not-answered", reasonCode: "asker-withdrawn" };
  const view = thread.toThreadMessages([q, a], { meId: "me", ids: new Map() });
  expect(view.find((m: any) => m.roomMessage === "q")).toMatchObject({ text: "Keep me", delivery: "cancelled" });
  // M-4522 (Lumen #6): one withdrawal is the ⊘ and one line under the question — no agent-style card for the ended answer.
  expect(view.find((m: any) => m.progressOf === "q" && m.text === "You withdrew this question")).toBeTruthy();
  expect(view.filter((m: any) => m.text === "You withdrew this question").length).toBe(1);
  expect(view.find((m: any) => m.roomMessage === "a")).toBeUndefined();
  expect(thread.askState({ total: 3, answered: 1, working: 1, later: 0, withdrawn: 1 }).line).toBe("Answered 1 · Working 1 · Withdrawn 1");
  expect(thread.askState({ total: 2, answered: 0, working: 0, later: 0, withdrawn: 2 })).toMatchObject({ line: "Withdrawn 2" });
  expect(thread.askReason("withdrawn")).toBe("The person who asked withdrew this question");
  expect(thread.askReason("withdrawn", true)).toBe("Withdrawn");
});

it("keeps my withdrawn 1:1 question's words, with the withdrawn line where its answer would be (zh-TW)", async () => {
  const { thread } = await load("zh-TW");
  const q = { id: "q", roomId: "r", at: 1, author: me, text: "我的問題", mentions: [], stage: "not-answered", reasonCode: "asker-withdrawn", receiptStage: "cancelled" };
  const view = thread.toThreadMessages([q], { meId: "me", ids: new Map(), direct: true });
  expect(view[0]).toMatchObject({ role: "user", text: "我的問題" });
  expect(view.map((m: any) => m.text)).toContain("你已撤回這個問題");
});

function roomClient(messages: any[], kind = "group") {
  const calls: string[] = [];
  let answer: (r: any) => void = () => {};
  const client = {
    room: async () => ({ ok: true, room: { id: "r", kind, name: "Weekly" }, me: { id: "me", role: "member" }, members: [] }),
    roomMessages: async () => ({ ok: true, messages, more: false }),
    subscribeRooms: () => () => {},
    markRoomRead: async () => ({ ok: true }),
    withdrawRoomQuestion: (_r: string, id: string) => { calls.push(id); return new Promise((done) => { answer = done; }); },
  };
  return { client, calls, answer: (r: any) => answer(r) };
}

it("picks my newest open question (never someone else's, never an app's for me) and withdraws it", async () => {
  const { thread } = await load();
  const rows = () => [
    { id: "q1", roomId: "r", at: 1, sequence: 1, author: me, text: "First", mentions: ["notes"] },
    { id: "q2", roomId: "r", at: 2, sequence: 2, author: other, text: "Bob's", mentions: ["notes"] },
    { id: "q3", roomId: "r", at: 3, sequence: 3, author: { ...me, via: { id: "app", name: "App" } }, text: "Via an app", mentions: ["notes"] },
    { id: "a1", roomId: "r", at: 4, sequence: 4, author: agent, text: "", mentions: [], answerTo: "q1", stage: "working" },
    { id: "a2", roomId: "r", at: 5, sequence: 5, author: agent, text: "", mentions: [], answerTo: "q2", stage: "queued" },
    { id: "a3", roomId: "r", at: 6, sequence: 6, author: agent, text: "", mentions: [], answerTo: "q3", stage: "queued" },
  ];
  const c = roomClient(rows()), st = thread.createRoomStore("r", { client: c.client, meId: "me" });
  await until(() => st.loaded());
  expect(st.myOpenQuestion()).toBe("q1");
  const done = st.withdraw("q1");
  expect(c.calls).toEqual(["q1"]);
  c.answer({ ok: true, withdrawn: 1 }); expect(await done).toMatchObject({ ok: true });
  expect(st.myOpenQuestion()).toBeNull();
  // M-4522: the ended answer is not drawn; the question's own line says it at once (before the Hub's next read).
  expect(st.messages().find((m: any) => m.roomMessage === "a1")).toBeUndefined();
  expect(st.messages().find((m: any) => m.progressOf === "q1")).toMatchObject({ text: "You withdrew this question" });
  // A refusal changes nothing here.
  const c2 = roomClient(rows()), st2 = thread.createRoomStore("r", { client: c2.client, meId: "me" });
  await until(() => st2.loaded());
  const refused = st2.withdraw("q1"); c2.answer({ ok: false, status: 409, code: "not-open" }); await refused;
  expect(st2.myOpenQuestion()).toBe("q1");
  st.stop(); st2.stop();
});

it("a 1:1 withdraw keeps the question and drops its waiting answer row", async () => {
  const { thread } = await load();
  const rows = [
    { id: "q", roomId: "r", at: 1, author: me, text: "Running", mentions: [], stage: "working", receiptStage: "consumed" },
    { id: "q:answer", roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: "q", stage: "working", startedAt: 2 },
  ];
  const c = roomClient(rows, "direct"), st = thread.createRoomStore("r", { client: c.client, meId: "me" });
  await until(() => st.loaded());
  expect(st.myOpenQuestion()).toBe("q");
  const done = st.withdraw("q"); c.answer({ ok: true, withdrawn: 1 }); await done;
  expect(st.myOpenQuestion()).toBeNull();
  const texts = st.messages().map((m: any) => m.text);
  expect(texts).toContain("Running"); expect(texts).toContain("You withdrew this question");
  st.stop();
});

it("the composer: Send is Withdraw while my question is open and the box is empty; Esc withdraws", async () => {
  const { p, composer } = await load();
  const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
  let withdrawn = 0;
  const withdraw = { busy: false, onClick: () => { withdrawn++; } };
  await p.mount(h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail, withdraw })); await settle(5);
  const buttons = () => [...p.root.querySelectorAll(".composer-box button")] as any[];
  const withdrawBtn = () => buttons().find((b) => b.textContent.includes("Withdraw") || b.getAttribute("aria-label") === "Withdraw");
  expect(withdrawBtn()).toBeTruthy();
  expect(withdrawBtn().getAttribute("title")).toBe("Withdraw your latest question (Esc)");
  fire(withdrawBtn(), "click"); await settle(5);
  expect(withdrawn).toBe(1);
  const box = p.root.querySelector("#msgIn") as any;
  fire(box, "keydown", { key: "Escape" }); await settle(5);
  expect(withdrawn).toBe(2);
  // Typing: the box sends again (Withdraw is only for an empty box), and Esc follows the button: it never withdraws over
  // a draft (M-4431, PR3), and the draft stays.
  box.value = "A follow-up"; fire(box, "input"); await settle(5);
  expect(withdrawBtn()).toBeFalsy();
  fire(box, "keydown", { key: "Escape" }); await settle(5);
  expect(withdrawn).toBe(2); expect(box.value).toBe("A follow-up");
  box.value = ""; fire(box, "input"); await settle(5);
  expect(withdrawBtn()).toBeTruthy();
  // While a dialog is open, Esc is the dialog's.
  const dialog = p.document.createElement("dialog"); dialog.setAttribute("open", ""); p.document.body.appendChild(dialog);
  fire(box, "keydown", { key: "Escape" }); await settle(5);
  expect(withdrawn).toBe(2);
  dialog.remove();
  fire(box, "keydown", { key: "Escape" }); await settle(5);
  expect(withdrawn).toBe(3);
});

it("M-5887: a double tap on Send asks once and never withdraws a question; Withdraw works soon after", async () => {
  const { p, composer } = await load();
  const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
  let withdrawn = 0; const sent: string[] = [];
  await p.mount(h(composer.RoomComposer, { store: { send: async (text: string) => { sent.push(text); return { ok: true }; } }, detail, withdraw: { busy: false, onClick: () => { withdrawn++; } } })); await settle(5);
  const box = p.root.querySelector("#msgIn") as any, button = () => p.root.querySelector("#sendBtn") as any;
  box.value = "A follow-up"; fire(box, "input"); await settle(5); expect(button().className, "Send").not.toContain("is-stop");
  fire(button(), "click"); await settle(5); expect([sent, button().getAttribute("aria-label")], "sent; the same button is Withdraw").toEqual([["A follow-up"], "Withdraw"]);
  fire(button(), "click"); await settle(5); expect([sent.length, withdrawn], "the second tap").toEqual([1, 0]);
  await new Promise((d) => setTimeout(d, 650)); fire(button(), "click"); await settle(5); expect(withdrawn, "a tap meant for Withdraw").toBe(1);
});

it("the composer: no question of mine open — Send as before, and Esc does nothing", async () => {
  const { p, composer } = await load();
  const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
  await p.mount(h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail })); await settle(5);
  const labels = ([...p.root.querySelectorAll(".composer-box button")] as any[]).map((b) => `${b.textContent} ${b.getAttribute("aria-label") || ""}`);
  expect(labels.some((l) => l.includes("Withdraw"))).toBe(false);
});

// Prism #5154: two tabs of the same 1:1, the stream (not the response) settling the other tab, and the pressing tab's
// response lost; the Hub assistant's 1:1 (a group room on the Hub) in both orders.
function streamClient(messages: () => any[], room: Record<string, unknown>) {
  let handlers: Record<string, (d: any) => void> = {};
  let answer: (r: any) => void = () => {};
  const client = {
    room: async () => ({ ok: true, room: { id: "r", name: "Notes", ...room }, me: { id: "me", role: "member" }, members: [] }),
    roomMessages: async () => ({ ok: true, messages: messages(), more: false }),
    subscribeRooms: (h: Record<string, (d: any) => void>) => { handlers = h; return () => {}; },
    markRoomRead: async () => ({ ok: true }),
    withdrawRoomQuestion: () => new Promise((done) => { answer = done; }),
  };
  return { client, answer: (r: any) => answer(r), emit: (type: string, data: any) => handlers[type]?.(data) };
}
const directRows = () => [
  { id: "q", roomId: "r", at: 1, author: me, text: "Running", mentions: [], stage: "working", receiptStage: "consumed" },
  { id: "q:answer", roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: "q", stage: "working", startedAt: 2 },
];
const withdrawnQuestion = { id: "q", roomId: "r", at: 1, author: me, text: "Running", mentions: [], stage: "not-answered", reasonCode: "asker-withdrawn", receiptStage: "cancelled" };
// The withdrawn line where the answer would be (the question's own reason row under it says only "Withdrawn").
const lines = (st: any) => st.messages().filter((m: any) => m.text === "You withdrew this question").length;

it("1:1: my other tab settles from the stream alone; the pressing tab settles even if its response never comes", async () => {
  const { thread } = await load();
  const pressing = streamClient(directRows, { kind: "direct" }), other = streamClient(directRows, { kind: "direct" });
  const a = thread.createRoomStore("r", { client: pressing.client, meId: "me" }), b = thread.createRoomStore("r", { client: other.client, meId: "me" });
  await until(() => a.loaded() && b.loaded());
  expect(a.myOpenQuestion()).toBe("q"); expect(b.myOpenQuestion()).toBe("q");
  void a.withdraw("q");                                     // its response is held (lost)
  // The Hub's events: the question (ended), and its `:answer` that projects nothing (never delivered as a message).
  for (const c of [pressing, other]) c.emit("message.updated", { roomId: "r", message: { ...withdrawnQuestion } });
  for (const st of [a, b]) {
    expect(st.myOpenQuestion()).toBeNull();
    expect(st.working()).toEqual([]);
    expect(lines(st)).toBe(1);
    expect(st.messages().find((m: any) => m.roomMessage === "q")).toMatchObject({ text: "Running", delivery: "cancelled" });
  }
  // The held response arrives late: nothing changes, no second line.
  pressing.answer({ ok: true, withdrawn: 1 }); await new Promise((d) => setTimeout(d, 10));
  expect(lines(a)).toBe(1); expect(a.myOpenQuestion()).toBeNull();
  a.stop(); b.stop();
});

it("1:1: the response alone settles the mark (cancelled) before any stream event", async () => {
  const { thread } = await load();
  const c = streamClient(directRows, { kind: "direct" }), st = thread.createRoomStore("r", { client: c.client, meId: "me" });
  await until(() => st.loaded());
  const done = st.withdraw("q"); c.answer({ ok: true, withdrawn: 1 }); await done;
  expect(st.messages().find((m: any) => m.roomMessage === "q")).toMatchObject({ delivery: "cancelled" });
  expect(lines(st)).toBe(1); expect(st.working()).toEqual([]);
  st.stop();
});

const assistant = { kind: "assistant", id: "assistant", name: "Hub assistant" };
const assistantRows = () => [
  { id: "q", roomId: "r", at: 1, sequence: 1, author: me, text: "Summarize", mentions: ["assistant"], ask: { total: 1, answered: 0, working: 1, later: 0 } },
  { id: "a", roomId: "r", at: 2, sequence: 2, author: assistant, text: "", mentions: [], answerTo: "q", stage: "working" },
];
const terminalReply = { id: "a", roomId: "r", at: 2, sequence: 2, author: assistant, text: "", mentions: [], answerTo: "q", stage: "not-answered", reasonCode: "asker-withdrawn" };
const assistantParent = { id: "q", roomId: "r", at: 1, sequence: 1, author: me, text: "Summarize", mentions: ["assistant"], ask: { total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn" } };
for (const order of ["response first", "events first"] as const) {
  it(`the Hub assistant's 1:1 withdraws its reply row, as a group room (${order}): one withdrawn line`, async () => {
    const { thread } = await load();
    const c = streamClient(assistantRows, { kind: "direct", assistant: true }), st = thread.createRoomStore("r", { client: c.client, meId: "me" });
    await until(() => st.loaded());
    expect(st.myOpenQuestion()).toBe("q");
    const events = () => { c.emit("message.updated", { roomId: "r", message: { ...terminalReply } }); c.emit("message.updated", { roomId: "r", message: { ...assistantParent } }); };
    if (order === "events first") events();
    const done = st.withdraw("q"); c.answer({ ok: true, withdrawn: 1 }); await done;
    if (order === "response first") events();
    expect(lines(st)).toBe(1);
    expect(st.messages().find((m: any) => m.roomMessage === "q")?.text).toBe("Summarize");
    expect(st.raw().find((m: any) => m.id === "q").reasonCode).toBeUndefined();
    expect(st.myOpenQuestion()).toBeNull();
    st.stop();
  });
}

// Prism #5154 round 2: a history read started before the withdraw lands after the stream's event — with the waiting row
// already held, and with the page the first to bring it. Either way the tab ends settled: no Working, no Withdraw.
for (const loaded of [true, false]) {
  it(`1:1: a pre-withdraw history page landing after the event cannot bring the waiting row back (placeholder ${loaded ? "loaded" : "not loaded yet"})`, async () => {
    const { thread } = await load();
    let reads = 0, releasePage: (v: any) => void = () => {};
    const c = streamClient(() => [], { kind: "direct" });
    c.client.roomMessages = (async () => {
      if (++reads === 1) return { ok: true, messages: loaded ? directRows() : [], more: false };
      const stale = directRows();                       // read before the withdraw: the question still working
      return new Promise((done) => { releasePage = () => done({ ok: true, messages: stale, more: false }); });
    }) as any;
    const st = thread.createRoomStore("r", { client: c.client, meId: "me" });
    await until(() => st.loaded());
    if (loaded) expect(st.myOpenQuestion()).toBe("q");
    const page = st.refresh();                          // its history read is now out, holding the old rows
    await new Promise((d) => setTimeout(d, 5));
    c.emit("message.updated", { roomId: "r", message: { ...withdrawnQuestion } });
    releasePage(undefined); await page; await new Promise((d) => setTimeout(d, 5));
    expect(st.myOpenQuestion()).toBeNull();
    expect(st.working()).toEqual([]);
    expect(lines(st)).toBe(1);
    expect(st.messages().find((m: any) => m.roomMessage === "q")).toMatchObject({ text: "Running", delivery: "cancelled" });
    st.stop();
  });
}

// Rule-3 walk on #5154: my 1:1 question that came in live (another tab or device) and is still waiting has no waiting row
// until the next read — Withdraw is offered from the question itself; never for an answered or ended one.
it("1:1: my waiting question with no waiting row yet is still offered for withdraw", async () => {
  const { thread } = await load();
  const rows = () => [
    { id: "q0", roomId: "r", at: 1, author: me, text: "Answered", mentions: [], stage: "answered", receiptStage: "answered" },
    { id: "q0:answer", roomId: "r", at: 2, author: agent, text: "Done", mentions: [], replyTo: "q0" },
    { id: "q1", roomId: "r", at: 3, author: me, text: "Ended", mentions: [], stage: "not-answered", receiptStage: "cancelled" },
    { id: "q2", roomId: "r", at: 4, author: other, text: "Not mine", mentions: [], stage: "working", receiptStage: "queued" },
    { id: "q3", roomId: "r", at: 5, author: me, text: "Waiting", mentions: [], stage: "working", receiptStage: "queued" },
  ];
  const c = streamClient(rows, { kind: "direct" }), st = thread.createRoomStore("r", { client: c.client, meId: "me" });
  await until(() => st.loaded());
  expect(st.myOpenQuestion()).toBe("q3");
  const done = st.withdraw("q3"); c.answer({ ok: true, withdrawn: 1 }); await done;
  expect(st.myOpenQuestion()).toBeNull();
  expect(st.messages().map((m: any) => m.text)).toContain("You withdrew this question");
  st.stop();
  // Without that question: nothing of mine is open (the answered one, the ended one, someone else's).
  const c2 = streamClient(() => rows().slice(0, 4), { kind: "direct" }), st2 = thread.createRoomStore("r", { client: c2.client, meId: "me" });
  await until(() => st2.loaded());
  expect(st2.myOpenQuestion()).toBeNull();
  st2.stop();
});

// Prism #5154 round 3: the newest open question wins across both forms; a text-less answer that is not a waiting row
// (a file-only answer) does not make a question open.
it("1:1: a newer live question beats an older one with its waiting row; the request names the newer one", async () => {
  const { thread } = await load();
  const asked: string[] = [];
  const rows = () => [
    { id: "q1", roomId: "r", at: 1, author: me, text: "Older", mentions: [], stage: "working", receiptStage: "consumed" },
    { id: "q1:answer", roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: "q1", stage: "working", startedAt: 2 },
    { id: "q2", roomId: "r", at: 3, author: me, text: "Files only", mentions: [], stage: "working", receiptStage: "consumed" },
    { id: "q2:answer", roomId: "r", at: 4, author: agent, text: "", mentions: [], replyTo: "q2", files: [{ id: "f", name: "a.txt", size: 1, mime: "text/plain", url: "/x" }] },
  ];
  const c = streamClient(rows, { kind: "direct" });
  c.client.withdrawRoomQuestion = (async (_r: string, id: string) => { asked.push(id); return { ok: true, withdrawn: 1 }; }) as any;
  const st = thread.createRoomStore("r", { client: c.client, meId: "me" });
  await until(() => st.loaded());
  expect(st.myOpenQuestion()).toBe("q1");             // q2's file-only answer is not a waiting row
  c.emit("message.added", { roomId: "r", message: { id: "q3", roomId: "r", at: 5, author: me, text: "Newer, live", mentions: [], stage: "working", receiptStage: "queued" } });
  expect(st.myOpenQuestion()).toBe("q3");
  await st.withdraw(st.myOpenQuestion());
  expect(asked).toEqual(["q3"]);
  expect(st.myOpenQuestion()).toBe("q1");             // the older one is still open, and offered next
  st.stop();
});

it("PR3 (leader copy PASS): someone else's withdrawn question keeps \"the person who asked\"; only the asker reads \"You withdrew\"", async () => {
  const { thread } = await load();
  const q = { id: "q", roomId: "r", at: 1, author: other, text: "Bob's", mentions: ["notes"], ask: { total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn" } };
  const a = { id: "a", roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: "q", stage: "not-answered", reasonCode: "asker-withdrawn" };
  const view = thread.toThreadMessages([q, a], { meId: "me", ids: new Map() });
  // M-4522: the line is under the question (the ended answer is not drawn); someone else's says "the person who asked".
  expect(view.find((m: any) => m.roomMessage === "a")).toBeUndefined();
  expect(view.find((m: any) => m.progressOf === "q")).toMatchObject({ text: "Withdrawn by the person who asked" });
  expect(view.some((m: any) => m.text === "You withdrew this question")).toBe(false);
  const zh = await load("zh-TW");
  const mine = zh.thread.toThreadMessages([{ id: "q", roomId: "r", at: 1, author: me, text: "我的", mentions: ["notes"], ask: { total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn" } }, a], { meId: "me", ids: new Map() });
  expect(mine.map((m: any) => m.text)).toEqual(["我的", "你已撤回這個問題"]);
  const theirs = zh.thread.toThreadMessages([{ ...q, text: "Bob 的" }, a], { meId: "me", ids: new Map() });
  expect(theirs.map((m: any) => m.text)).toEqual(["Bob 的", "提問的人已撤回"]);
});

it("M-5127 (leader copy): withdrawn by someone other than its asker, the line is neutral for everyone, the asker too", async () => {
  const ask = { total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn", withdrawnBy: "other" };
  const a = { id: "a", roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: "q", stage: "not-answered", reasonCode: "asker-withdrawn" };
  for (const [lang, word] of [["en", "This question was withdrawn."], ["zh-TW", "這個問題已撤回。"]] as const) {
    const { thread } = await load(lang);
    for (const author of [me, other]) {
      const view = thread.toThreadMessages([{ id: "q", roomId: "r", at: 1, author, text: "Q", mentions: ["notes"], ask }, a], { meId: "me", ids: new Map() });
      expect(view.find((m: any) => m.progressOf === "q")?.text).toBe(word);
    }
  }
});

it("M-4460 offers withdrawal on an uncertain direct question and keeps its text", async () => {
  const { thread } = await load();
  const rows = [{ id: "q", roomId: "r", at: 1, author: me, text: "Keep this", mentions: [], stage: "not-answered", receiptStage: "uncertain" }];
  const c = roomClient(rows, "direct"), st = thread.createRoomStore("r", { client: c.client, meId: "me" });
  try {
    await until(() => st.loaded());
    expect(st.myOpenQuestion()).toBe("q");
    expect(st.messages().map((m: any) => m.text)).toEqual(["Keep this", "Outcome unknown: it may or may not have been answered."]);
    const done = st.withdraw("q"); c.answer({ ok: true, withdrawn: 1 }); await done;
    expect(st.myOpenQuestion()).toBeNull();
    expect(st.messages().map((m: any) => m.text)).toEqual(["Keep this", "You withdrew this question"]);
  } finally { st.stop(); }
});
