/**
 * M-5893 (Lumen's audit M-5860): a group room has one status row above its box, one way to withdraw, and its note on @ only
 * for someone who hasn't written there. A 1:1 answer right under its question doesn't quote it, and Copy sits by the name.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { directMessages } from "../src/hub/rooms/direct-view.js";

const MIN = 60_000, now = Date.now();
let status: any, thread: any, i18n: any, pg: AppPage | undefined;
beforeAll(async () => {
  const p = page({ url: "http://127.0.0.1:19280/ui/hub" });
  status = await import("/ui/js/hub-room-status.js"); thread = await import("/ui/js/hub-room-thread.js"); i18n = await import("/assets/app-i18n.js"); p.restore();
});
afterEach(async () => { await pg?.unmount(); pg?.restore(); pg = undefined; i18n.setLang("en", { store: false }); thread.forgetHubRoomStores(); });

const agent = (id: string, more: Record<string, unknown> = {}) => ({ kind: "agent", id, name: id, presence: "idle", owner: { name: "Alex" }, ...more });
const quiet = (id: string, more: Record<string, unknown> = {}) => agent(id, { unanswered: { count: 3, since: Date.UTC(2026, 11, 26, 4) }, ...more });
const late = (id: string, more: Record<string, unknown> = {}) => ({ question: "q", ids: [id], at: now - 35 * MIN, text: `${id} hasn't answered for 35 min`, quote: "“What…”", full: "What is left?", working: null, ...more });

describe("what the row says", () => {
  const row = (over: Record<string, unknown>) => status.statusRow(over);
  it("a waiting question and the same agent's silence are one row, with how many and since when", () => {
    const r = row({ late: late("Notes"), silent: status.silentInfo([quiet("Notes")]) });
    expect(r).toMatchObject({ kind: "awaiting", question: "q", text: "Notes hasn't answered for 35 min", count: "3 questions unanswered", quote: "“What is left?”", mine: false });
    expect(r.since).toMatch(/^since .*26/); expect(r.more).toEqual([expect.stringMatching(/^Notes hasn't answered the last 3 questions here, since .+ Its owner, Alex, can check it\.$/), "“What is left?”"]);
  });
  it("another agent's silence isn't counted at the waiting question; a press still shows it", () => {
    const r = row({ late: late("Notes"), silent: status.silentInfo([agent("Notes"), quiet("Helper")]) });
    expect(r).toMatchObject({ question: "q" }); expect(r.count).toBeUndefined(); expect(r.more[0]).toContain("Helper hasn't answered the last 3 questions");
  });
  it("an agent the draft names that is known to be silent comes first: said before the question goes out", () => {
    const silent = status.silentInfo([agent("Notes"), quiet("Helper")], ["Helper"]);
    expect(row({ late: late("Notes"), silent })).toMatchObject({ text: "Helper hasn't answered the last 3 questions", status: true }); expect(row({ late: late("Notes"), silent }).question).toBeUndefined();
    expect(row({ line: { text: "Notes is working on it" }, silent })).toMatchObject({ text: "Helper hasn't answered the last 3 questions" });
    expect(row({ late: late("Helper"), silent })).toMatchObject({ question: "q" });   // the row is about it anyway
  });
  it("then who is at work, then why nobody is, then a silence alone, else nothing", () => {
    const silent = status.silentInfo([quiet("Notes")]);
    expect(row({ line: { text: "Notes is working on it" }, resting: "x", silent })).toMatchObject({ kind: "working", text: "Notes is working on it" });
    expect(row({ resting: "Notes is offline", silent })).toMatchObject({ kind: "awaiting", text: "Notes is offline" });
    expect(row({ silent })).toMatchObject({ text: "Notes hasn't answered the last 3 questions", status: true }); expect(row({})).toBeNull();
  });
  it("an agent that says it is working on the late question: that, with the time since it was asked", () => {
    expect(row({ late: late("Notes", { working: "Notes is working on it" }) })).toMatchObject({ kind: "working", text: "Notes is working on it", at: now - 35 * MIN, question: "q" });
  });
  it("the owner of the silent agent is told that they can check it; several silent agents are counted", () => {
    expect(status.silentInfo([quiet("Notes", { owner: { name: "Me", mine: true } })])).toMatchObject({ mine: true });
    expect(status.silentInfo([quiet("A"), quiet("B")])).toMatchObject({ text: "2 agents haven't answered recent questions", count: "", since: "", mine: false, ids: ["A", "B"] });
    expect(status.silentInfo([quiet("A"), quiet("B")], ["B"])).toMatchObject({ text: "B hasn't answered the last 3 questions", ids: ["B"] });
    expect(status.silentInfo([agent("A", { unanswered: { count: 1, since: 0 } })])).toBeNull(); expect(status.silentInfo(undefined)).toBeNull();
    expect(status.silentInfo([quiet("A", { unanswered: { count: 120, since: 0 } })]).count).toBe("99+ questions unanswered");
  });
  it("in zh-TW", () => {
    i18n.setLang("zh-TW", { store: false });
    expect(status.silentInfo([quiet("Notes")])).toMatchObject({ text: "Notes 最近 3 個問題都沒有回答", count: "3 個問題還沒有回答", since: expect.stringMatching(/^從 .*26.* 起$/) });
  });
  it("only a name the line begins with is cut apart, the longest one", () => {
    expect(status.splitName("Notes Two hasn't answered", ["Notes", "Notes Two"])).toEqual(["", "Notes Two", " hasn't answered"]);
    expect(status.splitName("Sent to Notes Two. No sign yet", ["Notes", "", "Notes Two"])).toEqual(["Sent to ", "Notes Two", ". No sign yet"]);
    expect(status.splitName("已送給 小明，還沒有開始", ["小明"])).toEqual(["已送給 ", "小明", "，還沒有開始"]);
    expect(status.splitName("Notes hasn't answered", ["an", "s", "not here"])).toEqual(["", "", "Notes hasn't answered"]);   // never a part of a word
  });
});

/** A room page as the Hub serves it: my question to Notes, asked `ago` minutes back, still open. */
async function room(rows: any[], members: any[] = [agent("notes", { name: "Notes" })], kind = "group", role = "member") {
  const calls: string[] = []; let store: any;
  const client = { room: async () => ({ ok: true, room: { id: "r", kind, name: "Weekly" }, me: { id: "me", role }, members, settings: {} }), roomMessages: async () => ({ ok: true, messages: rows, more: false }),
    subscribeRooms: () => () => {}, markRoomRead: async () => ({ ok: true }), withdrawRoomQuestion: async (_r: string, id: string) => { calls.push(id); return { ok: false, code: "closed" }; } };
  pg = page({ url: "http://127.0.0.1:19280/ui/hub" });
  await pg.mount(h(thread.HubRoomPage, { roomId: "r", listed: { id: "r", kind, name: "Weekly" }, client, meId: "me", Thread: (p: any) => { store = p.store; return null; } }));
  for (let i = 0; i < 100 && !store?.loaded(); i++) await new Promise(done => setTimeout(done, 5));
  await settle(8);
  return { calls, root: pg.root as any, find: (q: string) => pg!.root.querySelector(q) as any };
}
const me = { kind: "person", id: "me", name: "Reader" }, bob = { kind: "person", id: "bob", name: "Bob" }, notes = { kind: "agent", id: "notes", name: "Notes", owner: { name: "Owner" } };
const asked = (id: string, by: any, ago: number) => [{ id, roomId: "r", at: now - ago * MIN, author: by, text: `@Notes ${id}?`, mentions: ["notes"] },
  { id: `${id}-a`, roomId: "r", at: now - ago * MIN + 1, author: notes, text: "", mentions: [], answerTo: id, stage: "working" }];

describe("the row and the box", () => {
  it("one way to withdraw: in the row, while the box keeps Send; Esc takes back the same question", async () => {
    const r = await room([...asked("old", me, 50), ...asked("new", me, 40)]);
    expect(r.root.querySelectorAll(".hub-dock .work-bar")).toHaveLength(1);
    expect(r.find("#hubWithdrawBtn")).toBeTruthy(); expect(r.find("#sendBtn").classList.contains("is-stop")).toBe(false); expect(r.find("#sendBtn").getAttribute("aria-label")).not.toBe("Withdraw");
    fire(r.find("#msgIn"), "keydown", { key: "Escape" }); await settle(5);
    expect(r.calls).toEqual(["old"]);                                           // the row's question, not my newest
  });
  it("a manager's row is about someone else's question: no second Withdraw, Esc takes nothing back, and the row's own asks first", async () => {
    const r = await room([...asked("his", bob, 50), ...asked("mine", me, 40)], undefined, "group", "manager"), g = globalThis as any, before = g.confirm, questions: string[] = [];
    g.confirm = (text: string) => { questions.push(text); return false; };
    expect(r.find("#hubWithdrawBtn").getAttribute("title")).toContain("his?"); expect(r.find("#sendBtn").classList.contains("is-stop")).toBe(false);
    fire(r.find("#msgIn"), "keydown", { key: "Escape" }); await settle(5);
    expect([r.calls, questions]).toEqual([[], []]);
    try { fire(r.find("#hubWithdrawBtn"), "click"); await settle(8); } finally { g.confirm = before; }
    expect(questions).toHaveLength(1); expect(r.calls).toEqual([]);              // someone else's: asked first, and "no" leaves it
  });
  it("the same two questions the other way round: the row is about mine, and Esc takes back that one", async () => {
    const r = await room([...asked("mine", me, 50), ...asked("his", bob, 40)], undefined, "group", "manager");
    expect(r.find("#hubWithdrawBtn").getAttribute("title")).toContain("mine?"); expect(r.find("#sendBtn").classList.contains("is-stop")).toBe(false);
    fire(r.find("#msgIn"), "keydown", { key: "Escape" }); await settle(5); expect(r.calls).toEqual(["mine"]);
  });
  it("before half an hour the row offers nothing, and the box does as before", async () => {
    const r = await room(asked("new", me, 5));
    expect(r.find("#hubWithdrawBtn")).toBeNull(); expect(r.find("#sendBtn").classList.contains("is-stop")).toBe(true);
  });
  it("a press on the row shows all of it, and another one the short line again", async () => {
    const r = await room(asked("What is left", me, 40), [quiet("notes", { name: "Notes" })]), toggle = () => r.find(".hub-status-toggle");
    expect(toggle().getAttribute("aria-expanded")).toBe("false"); expect(r.find(".hub-status-more")).toBeNull(); expect(r.find(".hub-status-part").textContent).toBe("3 questions unanswered");
    fire(toggle(), "click"); await settle(5);
    expect(toggle().getAttribute("aria-expanded")).toBe("true"); expect(r.find(".hub-status-more").textContent).toContain("Its owner, Alex, can check it."); expect(r.find(".hub-status-more").textContent).toContain("What is left?");
    fire(toggle(), "click"); await settle(5); expect(r.find(".hub-status-more")).toBeNull();
  });
  it.each([["with others' messages", () => asked("q", bob, 5)], ["with my own", () => asked("q", me, 5)], ["empty", () => []]])("a room %s says nothing on who sees a message with no @ (M-5904: it was wrong), only which key sends", async (_, rows) => {
    const r = await room(rows() as any), row = r.find(".composer-row"); expect([...row.children].map((el: any) => el.className)).toEqual(["hint hub-enter-hint"]); expect(row.textContent).toMatch(/^(Enter .*|chat\.nativeComposerHint)$/);
    expect(pg!.root.textContent).not.toMatch(/only by people in the room|first question/); if (!rows().length) expect(r.find(".hub-room-empty")?.textContent ?? "").toBe("");
  });
});

describe("the sign that a press shows more", () => {
  const row = async (r: any) => { pg = page({ url: "http://127.0.0.1:19280/ui/hub" }); await pg.mount(h(status.RoomStatusRow, { row: r })); return pg.root; };
  it("a chevron at the end of the text whenever more is there to see, and none when the row says it all", async () => {
    const root = await row({ kind: "awaiting", text: "Notes hasn't answered for 35 min", more: ["Its owner can check it."] }), toggle = root.querySelector(".hub-status-toggle") as any;
    expect(toggle.querySelector(".hub-status-chev").getAttribute("aria-hidden")).toBe("true"); expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fire(toggle, "click"); await settle(5); expect((root.querySelector(".hub-status-toggle") as any).getAttribute("aria-expanded")).toBe("true"); expect(root.querySelector(".hub-status-chev")).toBeTruthy();
    await pg!.unmount(); pg!.restore(); expect((await row({ kind: "awaiting", text: "short", open: "the whole", more: [] })).querySelector(".hub-status-chev")).toBeTruthy();
    await pg!.unmount(); pg!.restore(); expect((await row({ kind: "awaiting", text: "Sent to Notes.", more: [] })).querySelector(".hub-status-chev")).toBeNull();
    await pg!.unmount(); pg!.restore(); expect((await row({ kind: "working", text: "Notes is working on it", more: [] })).querySelector(".hub-status-chev")).toBeNull();
  });
  it("the sheet: it turns up when open; Withdraw has one place; the opened text breaks its lines as the old one did", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-chat.css"), "utf8");
    expect(css).toMatch(/\.hub-status\.open \.hub-status-chev \{ transform: rotate\(180deg\); \}/);
    expect(css).toMatch(/\.work-bar\.hub-status > \.btn-stop \{ margin-inline-start: auto; \}/);
    expect(css).toMatch(/\.hub-status\.open \.hub-status-toggle \{[^}]*line-break: strict; text-wrap: pretty; \}/);
    expect(css).toMatch(/\.hub-status-toggle:is\(:lang\(zh\), :lang\(ja\), :lang\(ko\)\) \{ word-break: auto-phrase; \}/);
  });
});

describe("where the row has too little room", () => {
  const names = async (row: any, members: string[]) => { pg = page({ url: "http://127.0.0.1:19280/ui/hub" }); await pg.mount(h(status.RoomStatusRow, { row: { kind: "awaiting", more: [], ...row }, names: members }));
    return (pg.root.querySelectorAll(".hub-status-name") as any[]).map((e: any) => [e.textContent, e.className]); };
  it("a long name gives way before what is said of it; a short one never does", async () => {
    expect(await names({ text: "Sent to Budget Review Assistant. No sign yet" }, ["Budget Review Assistant"])).toEqual([["Budget Review Assistant", "hub-status-name long"]]); await pg!.unmount(); pg!.restore();
    expect(await names({ text: "Notes hasn't answered for 35 min" }, ["Notes"])).toEqual([["Notes", "hub-status-name short"]]); await pg!.unmount(); pg!.restore();
    expect(await names({ text: "預算審查小幫手 已經 35 分鐘沒有回答" }, ["預算審查小幫手"])).toEqual([["預算審查小幫手", "hub-status-name long"]]);
  });
  it("the sheet: the two never shrink together, and on the narrowest phones the words get the dot's place", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-chat.css"), "utf8");
    expect(css).toMatch(/\.hub-status-name\.short, \.hub-dock \.hub-status-name\.long \+ \.hub-status-rest \{ flex: none; \}/);
    expect(css).toMatch(/@media \(max-width: 340px\) \{\s+\.hub-dock \.hub-status \{ gap: var\(--s-1\); font-size: var\(--fs-xs\); \}[^@]*\.hub-dock \.hub-status\.awaiting > \.pulse \{ display: none; \}/);
  });
});

describe("the messages", () => {
  const q = (id: string, at: number) => ({ id, roomId: "r", at, author: me, text: id, mentions: [], stage: "answered" }), a = (id: string, at: number) => ({ id: `${id}:answer`, roomId: "r", at, author: notes, text: `re ${id}`, mentions: [], answerTo: id, stage: "answered" });
  const quoted = (rows: any[], direct = true) => thread.toThreadMessages(rows, { meId: "me", ids: new Map(), direct }).filter((m: any) => m.role === "agent").map((m: any) => !!m.replyTo);
  it("a 1:1 answer right under its question doesn't quote it; with another message between them it does", () => {
    expect(quoted([q("one", 1), a("one", 2), q("two", 3), a("two", 4)])).toEqual([false, false]);
    expect(quoted([q("one", 1), q("two", 2), a("one", 3), a("two", 4)])).toEqual([true, true]);
    expect(quoted([a("one", 3)])).toEqual([true]);                              // its question isn't on this page
  });
  it("the same for a 1:1 chat as the Hub itself sends it, while the agent works and once it answered", () => {
    const room = { id: "r", kind: "direct", state: "active", exposureId: "Notes", exposureName: "Notes", ownerName: "Alex", asker: { realm: "corp", objectId: "00000000-0000-4000-8000-000000000001" }, ownerAccount: { realm: "corp", objectId: "00000000-0000-4000-8000-000000000002" } } as any;
    const entry = (id: string, at: number, more: Record<string, unknown>) => ({ messageId: id, askedAt: at, question: id, receipt: { at: at + 1, stage: "answered" }, ...more }) as any;
    const done = directMessages(room, [entry("one", 1, { answer: "Yes." }), entry("two", 3, { answer: "No." })], "Me");
    expect(done.filter(m => m.author.kind === "agent").map(m => m.replyTo)).toEqual(["one", "two"]);
    expect(quoted(done)).toEqual([false, false]);
    expect(quoted([done[0], done[2], done[1], done[3]])).toEqual([true, true]);
    const open = directMessages(room, [entry("one", 1, { receipt: { at: 2, stage: "consumed" }, startedAt: 2 })], "Me");
    expect(open.at(-1)).toMatchObject({ answerTo: "one", stage: "working" }); expect(quoted(open)).not.toContain(true);
  });
  it("in a group room every answer says what it answers", () => { expect(quoted([q("one", 1), { ...a("one", 2), id: "x" }], false)).toEqual([true]); });
  it("the 16px above the box are the Hub's only, for now; Copy by the name is both chats' (M-5899), lower here only on a phone", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-chat.css"), "utf8");
    expect(css).toMatch(/\.hub-room-page \.thread \{ padding-block-end: var\(--s-4\); \}/);
    expect(css.match(/\.msg-tools[^{]*\{[^}]*\}/g)).toEqual([".msg-tools { inset-block-start: 0; }"]);
    expect(css).toMatch(/@media \(max-width: 899px\), \(pointer: coarse\) \{ \.hub-room-page \.thread \.msg\.agent:not\(\.msg-person\) > \.msg-tools /);
    expect(css).toMatch(/\.hub-status-line \{[^}]*flex-wrap: wrap;[^}]*max-block-size: var\(--s-5\); overflow: hidden;/);
    expect(css).not.toContain("text-wrap: balance; }\n.hub-dock .work-bar .elapsed");
  });
});
