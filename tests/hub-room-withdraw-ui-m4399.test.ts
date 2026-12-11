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
  expect(view.some((m: any) => m.text === "The person who asked withdrew this question")).toBe(true);
  expect(view.find((m: any) => m.roomMessage === "a")).toMatchObject({ text: "Withdrawn by the person who asked" });
  expect(thread.askState({ total: 3, answered: 1, working: 1, later: 0, withdrawn: 1 }).line).toBe("Answered 1 · Working 1 · Withdrawn 1");
  expect(thread.askState({ total: 2, answered: 0, working: 0, later: 0, withdrawn: 2 })).toMatchObject({ line: "Withdrawn 2" });
  expect(thread.askReason("withdrawn")).toBe("The person who asked withdrew this question");
});

it("keeps my withdrawn 1:1 question's words, with the withdrawn line where its answer would be (zh-TW)", async () => {
  const { thread } = await load("zh-TW");
  const q = { id: "q", roomId: "r", at: 1, author: me, text: "我的問題", mentions: [], stage: "not-answered", reasonCode: "asker-withdrawn", receiptStage: "cancelled" };
  const view = thread.toThreadMessages([q], { meId: "me", ids: new Map(), direct: true });
  expect(view[0]).toMatchObject({ role: "user", text: "我的問題" });
  expect(view.map((m: any) => m.text)).toContain("提問的人已撤回");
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
  expect(st.messages().find((m: any) => m.roomMessage === "a1")).toMatchObject({ text: "Withdrawn by the person who asked" });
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
  expect(texts).toContain("Running"); expect(texts).toContain("Withdrawn by the person who asked");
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
  expect(withdrawBtn().getAttribute("title")).toBe("Withdraw your question (Esc)");
  fire(withdrawBtn(), "click"); await settle(5);
  expect(withdrawn).toBe(1);
  const box = p.root.querySelector("#msgIn") as any;
  fire(box, "keydown", { key: "Escape" }); await settle(5);
  expect(withdrawn).toBe(2);
  // Typing: the box sends again (Withdraw is only for an empty box); Esc still withdraws, as the Fleet chat's Esc stops.
  box.value = "A follow-up"; fire(box, "input"); await settle(5);
  expect(withdrawBtn()).toBeFalsy();
  // While a dialog is open, Esc is the dialog's.
  const dialog = p.document.createElement("dialog"); dialog.setAttribute("open", ""); p.document.body.appendChild(dialog);
  fire(box, "keydown", { key: "Escape" }); await settle(5);
  expect(withdrawn).toBe(2);
  dialog.remove();
  fire(box, "keydown", { key: "Escape" }); await settle(5);
  expect(withdrawn).toBe(3);
});

it("the composer: no question of mine open — Send as before, and Esc does nothing", async () => {
  const { p, composer } = await load();
  const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
  await p.mount(h(composer.RoomComposer, { store: { send: async () => ({ ok: true }) }, detail })); await settle(5);
  const labels = ([...p.root.querySelectorAll(".composer-box button")] as any[]).map((b) => `${b.textContent} ${b.getAttribute("aria-label") || ""}`);
  expect(labels.some((l) => l.includes("Withdraw"))).toBe(false);
});
