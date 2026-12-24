/**
 * M-5466 step 1 (S-677): when an agent in a group room can't answer, everyone in the room sees that, not only the asker's
 * clock. A real Hub's answers, read by two members (Alex asked; Sam may not withdraw), drawn by the real room page.
 * Why an agent is paused is for its owner only (user decision 12-24).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { page, h, type AppPage } from "./helpers/app-harness.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubExposure } from "../src/hub/types.js";

const MIN = 60_000, HOUR = 60 * MIN, caps = ["welcome-caps-v1", "room-ask-v1", "room-answer-status-v1", "sharing-policy-wait-v1", "room-cannot-answer-v1"];
let waiting: any, current: any, thread: any, members: any, i18n: any, r: Awaited<ReturnType<typeof s3bRig>> | undefined, pg: AppPage | undefined;
const realNow = Date.now;
beforeAll(async () => {
  const p = page({ url: "http://127.0.0.1:19280/ui/hub" });
  waiting = await import("/ui/js/hub-room-waiting.js"); current = await import("/ui/js/hub-room-current.js"); thread = await import("/ui/js/hub-room-thread.js"); members = await import("/ui/js/hub-room-members.js"); i18n = await import("/assets/app-i18n.js");
  p.restore();
});
afterEach(async () => { Date.now = realNow; await pg?.unmount(); pg?.restore(); pg = undefined; i18n.setLang("en", { store: false }); thread.forgetHubRoomStores(); await r?.close(); r = undefined; });

/** A room with Notes in it; Alex asks it once `before` has happened to it. `see`: what a member's page says, `later` ms after. */
async function world(before: "idle" | "offline" | "auth" | "send fails") {
  let at = realNow();
  r = await s3bRig({ now: () => at, realAudit: true });
  const hub = r, people = [personKeyString(hub.addPerson("alex", "Alex")), personKeyString(hub.addPerson("sam", "Sam"))];
  const admin = await hub.signIn("admin"), fleetId = randomUUID(), link = hub.link(fleetId, hub.admin, 1, caps);
  const notes: HubExposure = { id: randomUUID(), fleetId, owner: hub.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await hub.http.receive(hub.frame("exposure.snapshot", { revision: 1, exposures: [notes] }, link) as never, link);
  const room = `/hub/v1/rooms/${(await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people })).json.room.id}`;
  expect((await hub.call(admin, "POST", `${room}/members`, { kind: "agent", id: notes.id })).status).toBe(200);
  const state = (s: string, reason?: string) => hub.http.receive(hub.frame("agent.state", { exposureId: notes.id, state: s, ...(reason ? { reason } : {}) }, link) as never, link);
  const offline = () => { link.alive = false; };
  await state("idle");
  if (before === "send fails") hub.setSendFails(true); if (before === "offline") offline(); if (before === "auth") await state("paused", "auth");
  expect((await hub.call(await hub.signIn("alex"), "POST", `${room}/messages`, { text: "@Notes status?", mentions: [notes.id], idempotencyKey: randomUUID() })).status).toBe(200);
  await new Promise(done => setTimeout(done, 60));
  const see = async (login: string, later = 0) => {
    at += later; (hub.http as any).groupRooms?.agents?.wake?.();
    const s = await hub.signIn(login), detail = (await hub.call(s, "GET", room)).json, messages = (await hub.call(s, "GET", `${room}/messages`)).json.messages as any[];
    Date.now = () => at;
    try {
      pg = page({ url: "http://127.0.0.1:19280/ui/hub" }); thread.forgetHubRoomStores();
      const client = { room: async () => ({ ok: true, ...detail }), roomMessages: async () => ({ ok: true, messages, more: false }), subscribeRooms: () => () => {}, markRoomRead: async () => ({ ok: true }) };
      let store: any;
      await pg.mount(h(thread.HubRoomPage, { roomId: detail.room.id, listed: detail.room, client, meId: detail.me.id, Thread: (p: any) => { store = p.store; return null; } }));
      for (let i = 0; i < 100 && !(store?.loaded() && (pg.root.querySelector(".work-bar") || i > 20)); i++) await new Promise(done => setTimeout(done, 5));
      const bar = pg.root.querySelector(".work-bar") as any;
      const agent = detail.members.find((m: any) => m.kind === "agent");
      return { bar: bar ? String(bar.querySelector(".lbl").textContent) : null, withdraw: !!pg.root.querySelector("#hubWithdrawBtn"),
        rows: store.messages().map((m: any) => m.text) as string[], panel: members.memberStatus(agent).text as string };
    } finally { await pg?.unmount(); pg?.restore(); pg = undefined; Date.now = realNow; }
  };
  /** Notes' Fleet holds the question for its owner. */
  const hold = async () => { const ask = hub.sent.find(s => s.frame.type === "room.ask")!.frame;
    await hub.http.receive(hub.frame("sharing-policy.wait", { scope: "room", exposureId: notes.id, messageId: ask.requestId, waiting: true, reason: "owner-decision" }, link) as never, link); };
  /** Notes' Fleet says that Notes can take no Hub question. */
  const refuse = async () => { const ask = hub.sent.find(s => s.frame.type === "room.ask")!.frame as any;
    await hub.http.receive(hub.frame("room.answer", { messageId: ask.requestId, roomId: room.split("/").at(-1), exposureId: notes.id, answerId: randomUUID(), text: "", notAnswered: "cannot-answer" }, link) as never, link); };
  return { see, state, offline, hold, refuse };
}

describe("a question in a group room that has no answer yet", () => {
  it("asked while the agent is offline: everyone sees it, also after half an hour", async () => {
    const w = await world("offline"), line = "Notes is offline. It gets the question when it's back.";
    expect((await w.see("alex", MIN)).bar).toBe(line); expect((await w.see("sam")).bar).toBe(line);
    expect((await w.see("alex", 30 * MIN)).bar).toBe(line); expect((await w.see("sam")).bar).toBe(line);
    i18n.setLang("zh-TW", { store: false }); expect((await w.see("sam")).bar).toBe("Notes 離線中，上線後會收到問題。");
  });

  it("asked while the agent waits to sign in: members see only that it is paused, its owner also sees why", async () => {
    const w = await world("auth");
    for (const who of ["alex", "sam"]) expect(await w.see(who, MIN)).toMatchObject({ bar: "Notes is paused. It gets the question when it resumes.", panel: "Paused" });
    expect(await w.see("admin")).toMatchObject({ panel: "Paused · Waiting to sign in" });
  });

  it("taken, then no sign of life: says so instead of nothing; after half an hour everyone sees for how long, Withdraw only for who may", async () => {
    const w = await world("idle");
    expect((await w.see("sam", 10_000)).bar).toBe("Notes is working on it");
    expect((await w.see("sam", MIN)).bar).toBe("Sent to Notes. No sign yet that it has started.");
    expect(await w.see("alex", 34 * MIN)).toMatchObject({ bar: "Notes hasn't answered for 35 min", withdraw: true });
    expect(await w.see("sam")).toMatchObject({ bar: "Notes hasn't answered for 35 min", withdraw: false });
    await w.state("paused", "quota");
    for (const [who, withdraw] of [["alex", true], ["sam", false]] as const) expect(await w.see(who)).toMatchObject({ bar: "Notes hasn't answered for 35 min. It is paused.", withdraw });
    w.offline(); expect((await w.see("sam")).bar).toBe("Notes hasn't answered for 35 min. It is offline.");
    // A day later the question is over.
    for (const who of ["alex", "sam"]) { const seen = await w.see(who, 24 * HOUR); expect(seen.bar).toBeNull(); expect(seen.rows).toContain("Notes didn't answer. You can ask again."); expect(seen.rows).not.toContain("No answer"); }
  });
});

describe("a question that never reached the agent, or that its owner holds", () => {
  it("the Hub could not send it: nobody is told that it was sent", async () => {
    const w = await world("send fails");
    for (const who of ["alex", "sam"]) for (const later of [10_000, 2 * MIN, 35 * MIN]) expect((await w.see(who, later)).bar).toBeNull();
  });
  it("the owner decides first: also after half an hour, not said to be late or worked on, even when the agent works on something else", async () => {
    const w = await world("idle"); await w.hold();
    for (const state of ["idle", "working"]) { await w.state(state);
      for (const who of ["alex", "sam"]) { const seen = await w.see(who, state === "idle" && who === "alex" ? 35 * MIN : 0); expect(seen.bar).toBeNull(); expect(seen.rows).toContain("Sent to the owner for a decision."); } }
  });
});

describe("the words", () => {
  const now = 1_800_000_000_000, agent = (id: string, presence: string, more = {}) => ({ kind: "agent", id, name: id, presence, ...more });
  const row = (id: string, stage: string, more = {}) => ({ answerTo: "q", stage, at: now - 5 * MIN, author: { kind: "agent", id, name: id }, ...more });
  it.each([
    ["en", { one: "A is offline", many: "2 agents can't answer right now", manyQueued: "2 agents can't answer right now. They get the question when they're back.", busy: "Waiting: A is busy with other work", busyMany: "Waiting: 2 agents are busy with other work", sent: "Sent to 2 agents. No sign yet that they have started.", sentOne: "Sent to A. No sign yet that it has started.", late: "A hasn't answered for 2 h. It is offline.", latePaused: "A hasn't answered for 2 h. It is paused." }],
    ["zh-TW", { one: "A 離線中", many: "2 個 Agent 暫時無法回答", manyQueued: "2 個 Agent 暫時無法回答，恢復後會收到問題。", busy: "等待中：A 正在處理其他工作", busyMany: "等待中：2 個 Agent 正在處理其他工作", sent: "已送給 2 個 Agent，還沒有開始處理的跡象。", sentOne: "已送給 A，還沒有開始處理的跡象。", late: "A 已經 2 小時沒有回答，目前離線中。", latePaused: "A 已經 2 小時沒有回答，目前暫停中。" }],
  ])("several agents, and who is named first (%s)", (lang, s) => {
    i18n.setLang(lang, { store: false });
    const say = (rows: any[], list: any[]) => waiting.waitingLine(rows, list, now);
    expect(say([row("A", "working")], [agent("A", "offline")])).toBe(s.one);                 // it may already have the question
    expect(say([row("A", "working"), row("B", "queued")], [agent("A", "offline"), agent("B", "paused")])).toBe(s.many);
    expect(say([row("A", "queued"), row("B", "queued")], [agent("A", "offline"), agent("B", "paused")])).toBe(s.manyQueued);
    // One agent with two questions is one agent; one of them already handed over: no promise that it still gets it.
    expect(say([row("A", "queued"), row("A", "working")], [agent("A", "offline")])).toBe(s.one);
    expect(say([row("A", "working"), row("A", "queued")], [agent("A", "offline")])).toBe(s.one);
    expect(say([row("A", "queued"), row("B", "working")], [agent("A", "working"), agent("B", "idle")])).toBe(s.busy);
    expect(say([row("A", "queued"), row("B", "queued")], [agent("A", "working"), agent("B", "working")])).toBe(s.busyMany);
    expect(say([row("A", "working"), row("B", "working")], [agent("A", "idle"), agent("B", "idle")])).toBe(s.sent);
    // Still queued on the Hub (or back there after a failed send): not sent, so not counted.
    expect(say([row("A", "working"), row("B", "queued"), row("C", "queued")], [agent("A", "idle"), agent("B", "idle"), agent("C", "idle")])).toBe(s.sentOne);
    expect(say([row("B", "queued")], [agent("B", "idle")])).toBeNull();
    const text = lang === "en" ? "A hasn't answered for 2 h" : "A 已經 2 小時沒有回答";
    expect(waiting.lateText({ ids: ["A"], text }, [agent("A", "offline")])).toBe(s.late); expect(waiting.lateText({ ids: ["A"], text }, [agent("A", "paused")])).toBe(s.latePaused);
    expect(waiting.lateText({ ids: ["A"], text }, [agent("A", "idle")])).toBe(text); expect(waiting.lateText({ ids: ["A", "B"], text }, [agent("A", "offline"), agent("B", "offline")])).toBe(text);
  });
  it("says nothing right after the question, while the agent is at it, for an agent not in the list, or while an owner decides", () => {
    expect(waiting.waitingLine([row("A", "queued", { at: now - 5_000 })], [agent("A", "idle")], now)).toBeNull();
    expect(waiting.waitingLine([row("A", "working")], [agent("A", "working")], now)).toBeNull();   // at this very question: the working line says so
    expect(waiting.waitingLine([row("A", "queued")], [], now)).toBeNull(); expect(waiting.waitingLine([], [agent("A", "offline")], now)).toBeNull();
    expect(waiting.waitingLine([row("A", "queued", { reasonCode: "sharing-owner-decision" })], [agent("A", "idle")], now)).toBeNull();
  });
  it("a question to several agents, one held for its owner: only the others are late", () => {
    const old = { at: now - 35 * MIN }, held = (id: string, reasonCode: string) => row(id, "working", { ...old, reasonCode });
    const late = (rows: any[]) => current.unansweredQuestion(rows, ["q"], () => ({ at: now - 35 * MIN, text: "status?" }), [], now);
    expect(late([row("A", "working", old), row("B", "working", old)])).toMatchObject({ ids: ["A", "B"], text: "2 agents haven't answered for 35 min" });
    for (const reason of ["sharing-owner-decision", "sharing-policy-wait"]) {
      expect(late([held("A", reason), row("B", "working", old)])).toMatchObject({ ids: ["B"], text: "B hasn't answered for 35 min" });
      expect(late([held("A", reason)])).toBeNull();
    }
    expect(late([held("A", "sharing-policy-released")])).toMatchObject({ ids: ["A"] });   // its owner is done: the agent has it now
  });
  it("“You can ask again” only when that is true: not for an agent that left, nor for an end with a reason of its own", () => {
    const ended = (more = {}, ask: any = undefined) => waiting.endedText({ ...row("A", "not-answered"), ...more }, ask);
    expect(ended()).toBe("A didn't answer. You can ask again."); expect(ended({}, { total: 1, failed: 1 })).toBe("A didn't answer. You can ask again.");
    expect(ended({}, { total: 1, blocked: 1 })).toBeNull(); expect(ended({ reasonCode: "owner-declined" })).toBeNull(); expect(ended({ author: { kind: "assistant", name: "x" } })).toBeNull();
  });
  it.each([["en", "A can't take questions from the Hub. Its owner, Olga, can check it.", "A can't take questions from the Hub. Its owner can check it."],
    ["zh-TW", "A 無法接收 Hub 的問題，可以請擁有者 Olga 檢查。", "A 無法接收 Hub 的問題，可以請擁有者檢查。"]])("S-678: an agent that can take no Hub question: says so, and who can check it (%s)", (lang, named, unnamed) => {
    i18n.setLang(lang, { store: false });
    const ended = (author: any) => waiting.endedText({ ...row("A", "not-answered"), reasonCode: "cannot-answer", author }, { total: 1, blocked: 1, reason: "cannot-answer" });
    expect(ended({ kind: "agent", id: "A", name: "A", owner: { name: "Olga" } })).toBe(named); expect(ended({ kind: "agent", id: "A", name: "A" })).toBe(unnamed);
  });
  it("S-678: in the room, members are told who can check the agent, and its owner that they can", async () => {
    const w = await world("idle"); await w.refuse();
    for (const [lang, others, owner] of [["en", /^Notes can't take questions from the Hub\. Its owner, .+, can check it\.$/, "Notes can't take questions from the Hub. You can check it."],
      ["zh-TW", /^Notes 無法接收 Hub 的問題，可以請擁有者 .+ 檢查。$/, "Notes 無法接收 Hub 的問題，你可以檢查一下。"]] as const) {
      i18n.setLang(lang, { store: false });
      for (const who of ["alex", "sam"]) expect((await w.see(who)).rows.at(-1)).toMatch(others);
      const mine = await w.see("admin"); expect(mine.rows.at(-1)).toBe(owner); expect(mine.bar).toBeNull();
    }
  });
});
