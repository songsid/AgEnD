/**
 * M-5370: a Hub room must not keep saying what is no longer true. After hours it still read "Notes is working on it" for a
 * question nobody could answer any more, and "… can try again after 10:00" long after 10:00.
 * - the Fleet tells the Hub when the conversation a question went to is over, or the hand-off failed (hub/member/room-ask.ts);
 * - the page shows an agent at work only while its Fleet does not say otherwise (activeWorkers);
 * - a "posting too often" line drops its "try again after" at the minute it names, and still says the @ was not delivered.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { page, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { HubRoomAskAdapter, migrateRoomAsks, type RoomAskLink, type RoomAskOptions } from "../src/hub/member/room-ask.js";
import { personKeyString } from "../src/hub/identity.js";
import { HUB_ROOM_ANSWER_STATUS_CAPABILITY } from "../src/hub/room-answer-status-model.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";

const HOUR = 60 * 60_000, caps = ["welcome-caps-v1", "room-ask-v1", HUB_ROOM_ANSWER_STATUS_CAPABILITY];
let r: Awaited<ReturnType<typeof s3bRig>> | undefined, dbs: Database.Database[] = [];
afterEach(async () => { await r?.close(); r = undefined; for (const db of dbs.splice(0)) db.close(); vi.useRealTimers(); });

/** A Hub room and the member Fleet's own room-question adapter on it, on one clock. */
async function world(features = caps) {
  let at = Date.now(), generation: string | null = randomUUID(), deliver = async () => true, held = false, running = true, wakes = true;
  r = await s3bRig({ now: () => at, realAudit: true });
  const people = [personKeyString(r.addPerson("alex", "Alex"))];
  const admin = await r.signIn("admin"), fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, features);
  const e: HubExposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
  const room = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people })).json.room.id as string;
  expect((await r.call(admin, "POST", `/hub/v1/rooms/${room}/members`, { kind: "agent", id: e.id })).status).toBe(200);

  const db = new Database(":memory:"); dbs.push(db); migrateRoomAsks(db);
  const sent: any[] = [], inputs: any[] = [];
  let adapter!: HubRoomAskAdapter;
  const memberLink = { current: () => link.alive, features: new Set(features), sendAnswer: async (payload: any) => {
    sent.push(payload); await r!.http.receive(r!.frame("room.answer", payload, link) as never, link);
    adapter.acknowledge({ messageId: payload.messageId, answerId: payload.answerId }, memberLink);
  } } as unknown as RoomAskLink;
  const options: RoomAskOptions = { db, bindingKey: "m5370", encryptionKey: randomBytes(32), now: () => at, current: () => true, generation: () => generation, agentRunning: () => running, updateHeld: () => held,
    localExposure: id => id === e.id ? { agent: "Notes", consentId: "consent", revision: 1, token: "owned" } : null,
    deliver: async input => { if (!wakes || !await input.beforeInput()) return false; inputs.push(input); return deliver(); } };
  adapter = new HubRoomAskAdapter(options); adapter.connected(memberLink);
  const ask = async (confirm = true) => {
    const before = r!.sent.length;
    const alex = await r!.signIn("alex");   // hours pass in these tests: a session of its own each time
    const post = await r!.call(alex, "POST", `/hub/v1/rooms/${room}/messages`, { text: "Status?", mentions: [e.id], idempotencyKey: randomUUID() });
    expect(post.status).toBe(200);
    const frame = () => r!.sent.slice(before).find(s => s.frame.type === "room.ask");
    await vi.waitFor(() => expect(frame()).toBeTruthy());
    adapter.accept(frame()!.frame.payload as HubRoomAsk, memberLink); await adapter.settled();
    if (confirm) adapter.inputHandoff(inputs.at(-1).correlationId, "Notes", generation!);
    return post.json.id as string;
  };
  /** What the room shows of the question: its progress and its answer row. */
  const shown = async (id: string) => {
    const who = await r!.signIn("alex"), rows = (await r!.call(who, "GET", `/hub/v1/rooms/${room}/messages`)).json.messages;
    const answer = rows.find((m: any) => m.answerTo === id);
    return { ask: rows.find((m: any) => m.id === id).ask, stage: answer?.stage, reason: answer?.reasonCode, text: answer?.text };
  };
  return { adapter, ask, shown, sent, inputs, advance: (n: number) => { at += n; }, setGeneration: (g: string | null) => { generation = g; },
    failDelivery: (how: "refused" | "throws") => { deliver = async () => { if (how === "throws") throw Error("gone"); return false; }; }, setHeld: (on: boolean) => { held = on; }, setRunning: (on: boolean) => { running = on; }, setWakes: (on: boolean) => { wakes = on; } };
}

describe("the Fleet tells the Hub that no answer is coming", () => {
  it("a long-running room: the agent starts again hours later, and the room stops saying it is working", async () => {
    const w = await world(), id = await w.ask();
    w.advance(5 * HOUR); await w.adapter.flush();
    // The same conversation may still answer: nothing is reported, the question stays open.
    expect(await w.shown(id)).toMatchObject({ stage: "working", ask: { working: 1 } }); expect(w.sent).toEqual([]);
    // Not running for a moment (its Fleet is starting): waited for.
    w.setGeneration(null); await w.adapter.flush(); w.advance(9 * 60_000); await w.adapter.flush(); expect(w.sent).toEqual([]);
    // Started afresh: the conversation that had the question is gone.
    w.setGeneration(randomUUID()); await w.adapter.flush();
    expect(await w.shown(id)).toMatchObject({ stage: "not-answered", reason: "finished-without-answer", ask: { working: 0, failed: 1 } });
    // Once only.
    await w.adapter.flush(); expect(w.sent).toHaveLength(1);
    // A new question to the new conversation is an ordinary one.
    const next = await w.ask(); await w.adapter.flush();
    expect(await w.shown(next)).toMatchObject({ stage: "working" }); expect(w.sent).toHaveLength(1);
  });

  it("an agent that is no longer running is reported after ten minutes; the same conversation taken up again may still answer", async () => {
    const w = await world(), generation = randomUUID(); w.setGeneration(generation); const id = await w.ask();
    w.setGeneration(null); await w.adapter.flush(); w.advance(9 * 60_000); await w.adapter.flush(); expect(w.sent).toEqual([]);
    // Back for a while: the ten minutes start again.
    w.setGeneration(generation); await w.adapter.flush(); w.setGeneration(null); await w.adapter.flush();
    w.advance(9 * 60_000); await w.adapter.flush(); expect(w.sent).toEqual([]);
    w.advance(60_000); await w.adapter.flush(); expect(await w.shown(id)).toMatchObject({ stage: "not-answered", reason: "finished-without-answer" });
    w.setGeneration(generation);
    expect(await w.adapter.report({ caller: "Notes", correlationId: w.inputs[0].correlationId, text: "Here it is" })).toMatchObject({ ok: true });
    expect(await w.shown(id)).toMatchObject({ stage: "answered", text: "Here it is" });
  });

  it("an agent asleep (reported idle) that cannot be woken: the question is not taken in silence", async () => {
    const w = await world(); w.setGeneration(null); w.setRunning(false); w.setWakes(false);
    const id = await w.ask(false); expect(w.inputs).toEqual([]);
    expect(await w.shown(id)).toMatchObject({ stage: "working" });       // what the room says so far
    await w.adapter.flush(); w.advance(9 * 60_000); await w.adapter.flush(); expect(w.sent).toEqual([]);
    w.advance(60_000); await w.adapter.flush();
    expect(await w.shown(id)).toMatchObject({ stage: "not-answered", reason: "finished-without-answer" });
    // It wakes later: the question already reported is not handed over after all; a new one is.
    w.setGeneration(randomUUID()); w.setRunning(true); w.setWakes(true); await w.adapter.flush(); expect(w.inputs).toEqual([]);
    await w.ask(); expect(w.inputs).toHaveLength(1);
  });

  it("an agent that is running but busy keeps its question, however long the hand-off waits", async () => {
    const w = await world(); w.setWakes(false); const id = await w.ask(false);
    for (let i = 0; i < 5; i++) { w.advance(HOUR); await w.adapter.flush(); }
    expect(w.sent).toEqual([]); expect(await w.shown(id)).toMatchObject({ stage: "working" });
    // …and is told at once when the conversation it was meant for is over.
    w.setGeneration(randomUUID()); await w.adapter.flush(); expect(await w.shown(id)).toMatchObject({ stage: "not-answered" });
  });

  it("put to sleep with the question unanswered: reported after ten minutes, though its conversation is kept", async () => {
    const w = await world(), id = await w.ask(); w.setRunning(false);
    await w.adapter.flush(); w.advance(10 * 60_000); await w.adapter.flush();
    expect(await w.shown(id)).toMatchObject({ stage: "not-answered" });
    w.setRunning(true); expect(await w.adapter.report({ caller: "Notes", correlationId: w.inputs[0].correlationId, text: "Back" })).toMatchObject({ ok: true });
    expect(await w.shown(id)).toMatchObject({ stage: "answered", text: "Back" });
  });

  it("an answered question is never reported, and one older than the Hub keeps open is left alone", async () => {
    const w = await world(); await w.ask();
    expect(await w.adapter.report({ caller: "Notes", correlationId: w.inputs[0].correlationId, text: "Ready" })).toMatchObject({ ok: true });
    await w.ask(); w.advance(24 * HOUR);
    w.setGeneration(randomUUID()); await w.adapter.flush();
    expect(w.sent.map(s => s.notAnswered)).toEqual([undefined]);
  });

  it.each(["refused", "throws"] as const)("a hand-off that failed (%s) is reported; a late answer still replaces it", async how => {
    const w = await world(); w.failDelivery(how);
    const id = await w.ask(false); expect(await w.shown(id)).toMatchObject({ stage: "working" });
    await w.adapter.flush();
    expect(await w.shown(id)).toMatchObject({ stage: "not-answered", reason: "finished-without-answer" });
    expect(await w.adapter.report({ caller: "Notes", correlationId: w.inputs[0].correlationId, text: "It did arrive" })).toMatchObject({ ok: true });
    expect(await w.shown(id)).toMatchObject({ stage: "answered", text: "It did arrive" });
  });

  it("a delivery that failed after it was accepted is reported too", async () => {
    const w = await world(), id = await w.ask(false);
    w.adapter.deliveryFailed(w.inputs[0].correlationId, "Other"); await w.adapter.flush(); expect(w.sent).toEqual([]);
    w.adapter.deliveryFailed(w.inputs[0].correlationId, "Notes"); await w.adapter.flush();
    expect(await w.shown(id)).toMatchObject({ stage: "not-answered" });
  });

  it("waits while an update holds the Fleet, and sends nothing to a Hub that does not know the report", async () => {
    const w = await world(); await w.ask(); w.setGeneration(randomUUID());
    w.setHeld(true); await w.adapter.flush(); expect(w.sent).toEqual([]);
    w.setHeld(false); await w.adapter.flush(); expect(w.sent).toHaveLength(1);
    await r!.close(); r = undefined;
    const old = await world(caps.slice(0, 2)); await old.ask(); old.setGeneration(randomUUID()); await old.adapter.flush();
    expect(old.sent).toEqual([]);
  });
});

describe("the room page", () => {
  let working: any, current: any, i18n: any, thread: any, preact: AppPage | undefined;
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub" });
    working = await import("/ui/js/hub-room-working.js"); current = await import("/ui/js/hub-room-current.js"); i18n = await import("/assets/app-i18n.js"); thread = await import("/ui/js/hub-room-thread.js");
    pg.restore();
  });
  afterEach(async () => { await preact?.unmount(); preact?.restore(); preact = undefined; });

  it("shows an agent at work only while its Fleet does not say otherwise", () => {
    const now = 1_800_000_000_000, row = { kind: "agent", id: "a", name: "Notes", at: now - 5 * HOUR };
    const names = (presence: string | undefined, over = {}) => current.activeWorkers([{ ...row, ...over }], presence ? [{ id: "a", kind: "agent", presence }] : [], now).map((w: any) => w.name);
    expect(names("working")).toEqual(["Notes"]);
    for (const p of ["idle", "paused", "offline", "later"]) expect(names(p)).toEqual([]);
    expect(names("idle", { at: now - 5_000 })).toEqual(["Notes"]);     // just asked: its Fleet has not said yet
    expect(names(undefined)).toEqual(["Notes"]);                        // not among the members shown
    expect(current.activeWorkers([{ kind: "assistant", id: "assistant", name: "x", at: 0 }], [{ id: "assistant", kind: "assistant", presence: "idle" }], now)).toHaveLength(1);
  });

  it("an agent's answer that asks another agent: a room manager is offered Withdraw on it, and the Hub ends the question", async () => {
    r = await s3bRig({ realAudit: true });
    const people = [personKeyString(r.addPerson("alex", "Alex")), personKeyString(r.addPerson("sam", "Sam"))];
    const admin = await r.signIn("admin"), alex = await r.signIn("alex"), sam = await r.signIn("sam"), fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, caps);
    const agent = (displayName: string): HubExposure => ({ id: randomUUID(), fleetId, owner: r!.admin, displayName, revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
    const notes = agent("Notes"), planner = agent("Planner");
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [notes, planner] }, link) as never, link);
    const room = `/hub/v1/rooms/${(await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people })).json.room.id}`;
    for (const x of [notes, planner]) expect((await r.call(admin, "POST", `${room}/members`, { kind: "agent", id: x.id })).status).toBe(200);
    // Alex manages the room; none of the agents is theirs, and Sam asked the first question.
    const me = (await r.call(alex, "GET", room)).json.me.id;
    expect((await r.call(admin, "PATCH", `${room}/members/${me}`, { role: "manager" })).status).toBe(200);
    expect((await r.call(sam, "POST", `${room}/messages`, { text: "@Notes start", mentions: [notes.id], idempotencyKey: randomUUID() })).status).toBe(200);
    const asks = () => [...new Map(r!.sent.filter(x => x.frame.type === "room.ask").map(x => { const q = x.frame.payload as HubRoomAsk; return [q.messageId, q] as const; })).values()];
    await vi.waitFor(() => expect(asks()).toHaveLength(1));
    const first = asks()[0]!;
    await r.http.receive(r.frame("room.answer", { messageId: first.messageId, roomId: first.roomId, exposureId: first.exposureId, answerId: randomUUID(), text: "@Planner can you check?" }, link) as never, link);
    await vi.waitFor(() => expect(asks()).toHaveLength(2));

    // The page, on what the Hub really sends to each of them.
    const seenBy = async (who: typeof alex) => {
      const detail = (await r!.call(who, "GET", room)).json, messages = (await r!.call(who, "GET", `${room}/messages`)).json.messages as any[];
      const store = thread.createRoomStore(detail.room.id, { client: { room: async () => ({ ok: true, ...detail }), roomMessages: async () => ({ ok: true, messages, more: false }), subscribeRooms: () => () => {}, markRoomRead: async () => ({ ok: true }) } });
      await vi.waitFor(() => expect(store.loaded()).toBe(true));
      const offered = [...store.openQuestions(), ...store.othersWithdrawable()]; store.stop();
      return { offered, question: messages.find(m => m.text === "@Planner can you check?") };
    };
    const { offered, question } = await seenBy(alex);
    expect(question.answerTo).toBeTruthy(); expect(offered).toEqual([question.id]);
    expect((await seenBy(sam)).offered).toEqual([]);                                   // a member who is none of these: as before
    expect((await r.call(sam, "POST", `${room}/messages/${question.id}/withdraw`)).status).toBe(403);
    expect((await r.call(alex, "POST", `${room}/messages/${question.id}/withdraw`)).status).toBe(200);
    const row = ((await r.call(alex, "GET", `${room}/messages`)).json.messages as any[]).find(m => m.answerTo === question.id);
    expect(row).toMatchObject({ stage: "not-answered" });
    expect((await seenBy(alex)).offered).toEqual([]);
  });

  it("made a manager while the room is in the background: Withdraw is offered when it comes back", async () => {
    let role = "member";
    const agent = (id: string, name: string) => ({ kind: "agent", id, name });
    const history = [{ id: "q", roomId: "g1", at: 1, sequence: 1, author: agent("a", "Notes"), text: "@Planner?", mentions: ["b"] },
      { id: "w", roomId: "g1", at: 2, sequence: 2, author: agent("b", "Planner"), text: "", mentions: [], answerTo: "q", stage: "working" }];
    const st = thread.createRoomStore("g1", { client: { room: async () => ({ ok: true, room: { id: "g1", kind: "group", name: "Weekly" }, me: { id: "me", role }, members: [], settings: {} }),
      roomMessages: async () => ({ ok: true, messages: history, more: false }), subscribeRooms: () => () => {}, markRoomRead: async () => ({ ok: true }) } });
    await vi.waitFor(() => expect(st.loaded()).toBe(true)); expect(st.othersWithdrawable()).toEqual([]);
    st.park(); role = "manager"; st.resume();
    await vi.waitFor(() => expect(st.detail().me.role).toBe("manager")); expect(st.othersWithdrawable()).toEqual(["q"]);
    st.stop();
  });

  it.each([["en", "Notes is paused", "Notes is stopped", "Notes is offline", "2 agents aren't running"], ["zh-TW", "Notes 已暫停", "Notes 已停止", "Notes 離線中", "2 個 Agent 沒有在執行"]])(
    "says the agent's real state instead of working (%s)", (lang, paused, stopped, offline, many) => {
      i18n.setLang(lang, { store: false });
      try {
        const w = (id: string, name: string) => ({ kind: "agent", id, name, at: 0 }), m = (id: string, presence: string, presenceReason?: string) => ({ id, kind: "agent", presence, presenceReason });
        const of = (...members: any[]) => current.restingLine([w("a", "Notes"), w("b", "Planner")], members);
        expect([of(m("a", "paused", "quota")), of(m("a", "paused", "stopped")), of(m("a", "offline")), of(m("a", "later"))]).toEqual([paused, stopped, offline, offline]);
        expect(of(m("a", "offline"), m("b", "paused"))).toBe(many);
        expect(of(m("a", "idle"), m("b", "working"))).toBeNull();
      } finally { i18n.setLang("en", { store: false }); }
    });

  it("the working line goes when the agent turns idle, without a new message", async () => {
    let presence = "working", bump = () => {};
    const store = { workers: () => [{ kind: "agent", id: "a", name: "Notes", at: Date.now() - HOUR }], detail: () => ({ members: [{ id: "a", kind: "agent", presence }] }),
      subscribePresence: (fn: () => void) => { bump = fn; return () => {}; } };
    const lineOf = (now: number) => working.workingLine({ members: current.activeWorkers(store.workers(), store.detail().members, now).map((w: any) => ({ ...w, presence: "working" })) });
    preact = page({ url: "http://127.0.0.1:19280/ui/hub" });
    await preact.mount(h(thread.RoomWorkingBar, { store, lineOf }));
    expect(preact.root.textContent).toContain("Notes is working on it");
    presence = "idle"; bump(); await new Promise(done => setTimeout(done, 20));
    expect(preact.root.textContent).not.toContain("working on it");
  });

  it.each([["en", "Notes hasn't answered for 35 min", "2 agents haven't answered for 5 h"], ["zh-TW", "Notes 已經 35 分鐘 沒有回答", "2 個 Agent 已經 5 小時 沒有回答"]])(
    "half an hour without an answer: says for how long, to those who may withdraw the question (%s)", async (lang, one, many) => {
      const now = 1_800_000_000_000, MIN = 60_000, asked: Record<string, number> = { q1: now - 35 * MIN, q2: now - 5 * HOUR - 20 * MIN, q3: now - 29 * MIN };
      const row = (q: string, name: string) => ({ answerTo: q, stage: "working", author: { kind: "agent", id: name, name } });
      const rows = [row("q1", "Notes"), row("q2", "Notes"), row("q2", "Planner"), row("q3", "Notes")];
      const q = (id: string) => ({ at: asked[id], text: id === "q1" ? "@Notes  What is\nleft?" : "The supplementary drop rules for the boss event" });
      const say = (x: any) => x && { question: x.question, text: x.text };
      const of = (...may: string[]) => say(current.unansweredQuestion(rows, may, q, [], now));
      preact = page({ url: "http://127.0.0.1:19280/ui/hub" });
      const root = (globalThis as any).document?.documentElement, before = root?.lang;
      i18n.setLang(lang, { store: false }); if (root) root.lang = lang;
      try {
        expect(of("q1", "q3")).toEqual({ question: "q1", text: one });
        expect(of("q1", "q2", "q3")).toEqual({ question: "q2", text: many });      // the oldest first
        expect(of("q3")).toBeNull(); expect(of()).toBeNull();                       // not half an hour yet; not mine to withdraw
        const at = (list: any[], active: any[]) => say(current.unansweredQuestion(list, ["q1"], q, active, now));
        // Which question: how it begins, without the @ of the agent the line already names.
        const [open, shut] = lang === "en" ? ["“", "”"] : ["「", "」"];
        expect(current.unansweredQuestion(rows, ["q1"], q, [], now)).toMatchObject({ quote: `${open}What is left?${shut}`, full: "What is left?" });
        expect(current.unansweredQuestion(rows, ["q2"], q, [], now).quote).toBe(`${open}The supplementary drop r…${shut}`);
        expect(at([{ ...rows[0], stage: "queued" }], [])).toBeNull();               // held for an agent that is offline: it was told so
        expect(at(rows, [{ at: now - MIN }])).toBeNull();                           // someone is on a newer question: the bar says who
        expect(at(rows, [{ at: now - 35 * MIN }])).toEqual({ question: "q1", text: one });   // "working" on this one all along
      } finally { i18n.setLang("en", { store: false }); if (root) root.lang = before; }
    });

  it("the bar's Withdraw takes back the question the line is about, also while the agent says it is working", async () => {
    const pressed: string[] = [], store = { subscribePresence: () => () => {} };
    preact = page({ url: "http://127.0.0.1:19280/ui/hub" });
    await preact.mount(h(thread.RoomWorkingBar, { store, lineOf: () => ({ text: "Notes is working on it" }), unansweredOf: () => ({ question: "q2", text: "Notes hasn't answered for 5 h", quote: "“What is left?”", full: "What is left?" }),
      withdraw: (q: string) => ({ busy: false, onClick: () => { pressed.push(q); } }) }));
    expect(preact.root.textContent).toContain("Notes hasn't answered for 5 h"); expect(preact.root.querySelector(".work-bar .note").textContent).toBe("“What is left?”"); expect(preact.root.textContent).not.toContain("is working on it");
    fire(preact.root.querySelector("#hubWithdrawBtn") as never, "click");
    expect(pressed).toEqual(["q2"]);
    // Its Fleet says it is working: the bar keeps saying that, with the time since it was asked, and still offers Withdraw.
    await preact.unmount(); pressed.length = 0;
    await preact.mount(h(thread.RoomWorkingBar, { store, lineOf: () => null, unansweredOf: () => ({ question: "q2", at: Date.now() - 40 * 60_000, text: "Notes hasn't answered for 40 min", quote: "“What is left?”", working: "Notes is working on it" }),
      withdraw: (q: string) => ({ busy: false, onClick: () => { pressed.push(q); } }) }));
    expect(preact.root.textContent).toContain("Notes is working on it"); expect(preact.root.textContent).toMatch(/40:0\d/); expect(preact.root.textContent).not.toContain("hasn't answered");
    // In words on the line, not only in a tooltip a touch screen never shows; the time says what it counts from.
    expect(preact.root.querySelector(".work-bar .note").textContent).toBe("“What is left?”"); expect((preact.root.querySelector(".work-bar .elapsed") as any).getAttribute("title")).toBe("Time since the question was asked");
    const button = preact.root.querySelector("#hubWithdrawBtn") as any; expect(button.getAttribute("title")).toContain("What is left?");
    fire(button, "click"); expect(pressed).toEqual(["q2"]);
    const m = (id: string, presence: string) => ({ id, kind: "agent", name: id, presence });
    expect(current.reportedWorking(["a", "b"], [m("a", "idle"), m("b", "working"), m("c", "working")]).map((x: any) => x.name)).toEqual(["b"]);
  });

  it("a “posting too often” line stops naming a time once it has passed, and still says the @ was not delivered", async () => {
    vi.useFakeTimers({ now: 1_800_000_030_000, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const retryAt = Date.now() + 50_000, over = Math.ceil(retryAt / 60_000) * 60_000;
    const stop = (id: string, reason: string, more = {}) => ({ id, roomId: "g1", at: 1, sequence: id === "s1" ? 2 : 3, author: { kind: "system", id: "agent-mention-stopped", name: "Notes" }, text: "stored words", mentions: [],
      system: { kind: "agent-mention-stopped", reason, name: "Notes", sourceId: "p", ...more } });
    expect(current.rateStopEnds(stop("s1", "rate", { retryAt }).system)).toBe(over);
    expect(current.rateStopEnds(stop("s2", "depth").system)).toBeNull();
    const history = [{ id: "p", roomId: "g1", at: 1, sequence: 1, author: { kind: "agent", id: "a", name: "Notes" }, text: "Hello", mentions: [] }, stop("s1", "rate", { retryAt }), stop("s2", "depth")];
    const client = { room: async () => ({ ok: true, room: { id: "g1", kind: "group", name: "Weekly" }, me: { id: "me", role: "member" }, members: [], settings: {} }),
      roomMessages: async () => ({ ok: true, messages: history, more: false }), subscribeRooms: () => () => {}, markRoomRead: async () => ({ ok: true }) };
    const st = thread.createRoomStore("g1", { client }), texts = () => st.messages().map((m: any) => m.text);
    for (let i = 0; i < 20 && !st.loaded(); i++) await vi.advanceTimersByTimeAsync(1);
    expect(texts()).toHaveLength(3); expect(texts()[1]).toContain("posting too often");
    await vi.advanceTimersByTimeAsync(over - Date.now() - 1); expect(texts()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(2); expect(texts()).toHaveLength(3);
    expect(texts()[1]).toBe("Notes was posting too often, so this mention was not delivered."); expect(texts()[2]).toContain("several times in a row");
    st.stop();
    // Opened after that minute: the same.
    const later = thread.createRoomStore("g1", { client }); for (let i = 0; i < 20 && !later.loaded(); i++) await vi.advanceTimersByTimeAsync(1);
    expect(later.messages()[1].text).toBe("Notes was posting too often, so this mention was not delivered."); later.stop();
    i18n.setLang("zh-TW", { store: false });
    try { expect(current.rateStopOver(stop("s1", "rate", { retryAt }).system)).toBe("Notes 當時發言太頻繁，這個 @ 沒有送出。"); } finally { i18n.setLang("en", { store: false }); }
  });

  it("the waiting question's quote has a line of its own under the sentence, so neither it nor Withdraw squeezes the sentence (hub-chat.css)", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-chat.css"), "utf8");
    expect(css).toMatch(/\.hub-dock \.work-bar:has\(> \.note:not\(:empty\)\) \{ flex-wrap: wrap;/);
    expect(css).toMatch(/\.hub-dock \.work-bar > \.note:not\(:empty\) \{ order: 1; flex: 0 0 100%;/);
  });
});
