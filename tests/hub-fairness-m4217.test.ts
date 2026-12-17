/**
 * M-4217 (user 12-07, from the M-4216 check): one asker can't take a shared agent's whole queue or keep a room's agents busy.
 * - A person has at most 3 unanswered questions per shared agent; the 4th is refused with `open-questions` (nothing is
 *   queued). An answer, a cancel or an expiry frees a slot; a retry of an accepted question is never refused.
 * - A person's room messages that reach agents go at 10 a minute: the 11th is refused with
 *   `agents-paced` and when it may go. Messages without agents are never held; agents' own pace is unchanged.
 */
import { randomUUID, createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { PersonAgentPacer, OPEN_QUESTIONS_PER_AGENT, AGENT_MENTIONS_PER_MINUTE } from "../src/hub/fairness.js";
import type { HubExposure } from "../src/hub/types.js";
import { page } from "./helpers/app-harness.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
const mounted: ReturnType<typeof page>[] = [];
afterEach(async () => { await r?.close(); r = undefined; for (const p of mounted.splice(0)) p.restore(); });

describe("M-4217: at most 3 open questions per person per shared agent", () => {
  async function world() {
    r = await s3bRig({ realAudit: true });
    const owner = r.addPerson("owner", "Demo owner"); r.addPerson("reader", "Demo reader"); r.addPerson("other", "Other reader");
    const fleetId = randomUUID(), link = r.link(fleetId, owner);
    for (const f of ["welcome-caps-v1", "room-ask-v1"]) (link.features as Set<string>).add(f);
    const exposure = (displayName: string) => ({ id: randomUUID(), fleetId, owner, displayName, revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) });
    const a = exposure("Demo agent"), b = exposure("Second agent");
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [a, b] }, link) as never, link);
    const o = await r.signIn("owner");
    const open = async (login: string, exposureId: string) => {
      const who = await r!.signIn(login);
      const grant = await r!.fixtureGrant(o, { exposureId, exposureRevision: 1, login, days: 7 }); expect(grant.status).toBe(200);
      const opened = await r!.call(who, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.json.grant.id }); expect(opened.status).toBe(200);
      const room = opened.json.room.id as string;
      const ask = (text = "Question", idempotencyKey: string = randomUUID()) => r!.call(who, "POST", `/hub/v1/rooms/${room}/messages`, { text, idempotencyKey });
      return { who, room, ask };
    };
    const answer = async (messageId: string) => {
      const text = "The answer", answerId = randomUUID(), contentDigest = createHash("sha256").update(text).digest("hex");
      const release = await r!.http.receive(r!.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest } }, link) as never, link) as any;
      expect(release.payload.ok).toBe(true);
      await r!.http.receive(r!.frame("answer", { messageId, answerId, text, contentDigest, releaseLease: release.payload.lease }, link) as never, link);
    };
    const queued = (room: string) => (r!.db.prepare("SELECT COUNT(*) AS n FROM hub_messages WHERE room_id=?").get(room) as { n: number }).n;
    return { a, b, open, answer, queued };
  }

  it("the 4th is refused with open-questions and queues nothing; a retry of an accepted one still answers; an answer frees a slot", async () => {
    expect(OPEN_QUESTIONS_PER_AGENT).toBe(3);
    const w = await world(), me = await w.open("reader", w.a.id);
    const sent: { id: string; key: string }[] = [];
    for (let i = 0; i < 3; i++) { const key = randomUUID(), res = await me.ask(`Question ${i}`, key); expect(res.status).toBe(200); sent.push({ id: res.json.id, key }); }
    const fourth = await me.ask("Question 3");
    expect(fourth.status).toBe(429);
    expect(fourth.json).toEqual({ code: "open-questions", limit: 3 });
    expect(w.queued(me.room)).toBe(3);
    // A retry of an accepted question (same key and words) is its receipt, never a refusal.
    const retry = await me.ask("Question 0", sent[0]!.key);
    expect(retry.status).toBe(200); expect(retry.json.id).toBe(sent[0]!.id);
    await w.answer(sent[0]!.id);
    expect((await me.ask("Question 3")).status).toBe(200);
    expect((await me.ask("Question 4")).status).toBe(429);
  });

  it("an expired or cancelled question frees a slot", async () => {
    const w = await world(), me = await w.open("reader", w.a.id);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await me.ask(`Question ${i}`)).json.id);
    expect((await me.ask("Over")).status).toBe(429);
    r!.db.prepare("UPDATE hub_messages SET expires_at=1 WHERE id=?").run(ids[0]);
    expect((await me.ask("After expiry")).status).toBe(200);
    expect((await me.ask("Over again")).status).toBe(429);
    r!.db.prepare("UPDATE hub_messages SET stage='cancelled' WHERE id=?").run(ids[1]);
    expect((await me.ask("After cancel")).status).toBe(200);
  });

  it("Prism #4909: the count reads the person's rooms with the agent, then their messages, by index (no scan of all history)", async () => {
    const w = await world(), me = await w.open("reader", w.a.id);
    const original = r!.db.prepare.bind(r!.db), seen: string[] = [];
    const prepare = vi.spyOn(r!.db, "prepare").mockImplementation(((sql: string) => { seen.push(sql); return original(sql); }) as never);
    try { expect((await me.ask("Question")).status).toBe(200); } finally { prepare.mockRestore(); }
    const sql = seen.find(q => q.includes("JOIN hub_messages m ON m.room_id=r.id"));
    expect(sql).toBeDefined();
    const plan = (r!.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("p", "e", 0) as { detail: string }[]).map(x => x.detail);
    expect(plan.some(d => /^SEARCH r USING/.test(d))).toBe(true);
    expect(plan.some(d => /^SEARCH m USING/.test(d))).toBe(true);
    expect(plan.some(d => /^SCAN (m|hub_messages)\b/.test(d))).toBe(false);
  });

  it("counts per person and per agent: another person, or my question to another agent, still goes", async () => {
    const w = await world(), me = await w.open("reader", w.a.id);
    for (let i = 0; i < 3; i++) expect((await me.ask(`Question ${i}`)).status).toBe(200);
    expect((await me.ask("Over")).status).toBe(429);
    const other = await w.open("other", w.a.id);
    expect((await other.ask("Mine")).status).toBe(200);
    const second = await w.open("reader", w.b.id);
    expect((await second.ask("To the second agent")).status).toBe(200);
  });
});

describe("M-4217: a person's messages to room agents go at 10 a minute", () => {
  async function world() {
    let t = Date.now();
    r = await s3bRig({ realAudit: true, now: () => t });
    const person = r.addPerson("alex", "Alex"), alex = await r.signIn("alex"), admin = await r.signIn("admin");
    const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, ["welcome-caps-v1", "room-ask-v1", "room-post-v1"]);
    const a: HubExposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [a] }, link) as never, link);
    const room = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Agents", people: [personKeyString(person)] });
    const id = room.json.room.id as string;
    expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: a.id })).status).toBe(200);
    const post = (body: Record<string, unknown>, who = alex) => r!.call(who, "POST", `/hub/v1/rooms/${id}/messages`, { idempotencyKey: randomUUID(), ...body });
    const asks = () => new Set(r!.sent.filter(s => s.frame.type === "room.ask").map(s => (s.frame.payload as { messageId: string }).messageId)).size;
    const agentPost = (text: string) => r!.http.receive(r!.frame("room.post", { exposureId: a.id, room: id, text, idempotencyKey: randomUUID() }, link) as never, link) as any;
    return { a, id, alex, admin, post, asks, agentPost, advance: (ms: number) => { t += ms; }, now: () => t };
  }

  it("the 11th @agent message in a minute is refused with agents-paced and when; plain messages still go; a minute later it goes", async () => {
    expect(AGENT_MENTIONS_PER_MINUTE).toBe(10);
    const w = await world();
    const keys: string[] = [];
    for (let i = 0; i < 10; i++) { const key = randomUUID(); keys.push(key); expect((await w.post({ text: `@Notes ${i}`, mentions: [w.a.id], idempotencyKey: key })).status).toBe(200); }
    await vi.waitFor(() => expect(w.asks()).toBe(10));
    const eleventh = await w.post({ text: "@Notes 10", mentions: [w.a.id] });
    expect(eleventh.status).toBe(429);
    expect(eleventh.json.code).toBe("agents-paced");
    expect(eleventh.json.retryAt).toBeGreaterThan(w.now());
    expect(eleventh.json.retryAt).toBeLessThanOrEqual(w.now() + 60_000);
    // @all reaches the room's agents too; a message to people only is never held; a retry of an accepted one is its receipt.
    expect((await w.post({ text: "@all hello", mentions: ["all"] })).status).toBe(429);
    expect((await w.post({ text: "Just people", mentions: [] })).status).toBe(200);
    expect((await w.post({ text: "@Notes 0", mentions: [w.a.id], idempotencyKey: keys[0] })).status).toBe(200);
    // Another person has their own pace.
    expect((await w.post({ text: "@Notes from the admin", mentions: [w.a.id] }, w.admin)).status).toBe(200);
    w.advance(60_001);
    expect((await w.post({ text: "@Notes later", mentions: [w.a.id] })).status).toBe(200);
  });

  it("Prism #4909: a post whose commit fails spends no pace slot", async () => {
    const w = await world();
    const uow = r!.httpDeps.uow as { atomic: <T>(work: (tx: unknown) => T) => T };
    const real = uow.atomic.bind(uow); let failPost = true;
    const spy = vi.spyOn(uow, "atomic").mockImplementation(<T>(work: (tx: unknown) => T): T => real((tx: unknown) => {
      const count = () => (r!.db.prepare("SELECT COUNT(*) AS n FROM hub_room_posts WHERE author_kind='person'").get() as { n: number }).n;
      const before = count(), out = work(tx);
      if (failPost && count() > before) { failPost = false; throw new Error("commit failed"); }
      return out;
    }));
    try {
      expect((await w.post({ text: "@Notes lost", mentions: [w.a.id] })).status).toBe(500);
      for (let i = 0; i < 10; i++) expect((await w.post({ text: `@Notes ${i}`, mentions: [w.a.id] })).status).toBe(200);
      expect((await w.post({ text: "@Notes over", mentions: [w.a.id] })).status).toBe(429);
    } finally { spy.mockRestore(); }
  });

  it("agents' own posts keep their own pace (5 per agent a minute), not the person's", async () => {
    const w = await world();
    for (let i = 0; i < 10; i++) expect((await w.post({ text: `@Notes ${i}`, mentions: [w.a.id] })).status).toBe(200);
    expect((await w.post({ text: "@Notes over", mentions: [w.a.id] })).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await w.agentPost(`Agent post ${i}`)).payload).toMatchObject({ ok: true });
    expect((await w.agentPost("Agent post over")).payload).toMatchObject({ ok: false, code: "rate-limited" });
  });
});

describe("M-4217: PersonAgentPacer", () => {
  it("admits 10 per person per rolling minute and says when the next may go", () => {
    let t = 1_000_000; const pace = new PersonAgentPacer(() => t);
    for (let i = 0; i < 10; i++) { expect(pace.admit("p")).toBeNull(); pace.record("p"); t += 1000; }
    expect(pace.admit("p")).toBe(1_000_000 + 60_000);
    expect(pace.admit("q")).toBeNull();
    t = 1_000_000 + 59_999;
    expect(pace.admit("p")).toBe(1_000_000 + 60_000);
    t += 1;
    expect(pace.admit("p")).toBeNull();
  });
  it("Prism #4909: people whose last message is out of the window are forgotten, at most once a window", () => {
    let t = 1_000_000; const pace = new PersonAgentPacer(() => t);
    for (const who of ["a", "b", "c"]) { pace.admit(who); pace.record(who); }
    expect(pace.size).toBe(3);
    t += 30_000; pace.admit("d"); pace.record("d");
    expect(pace.size).toBe(4);                                                               // nobody is out of the window yet
    t += 31_000; pace.admit("d");
    expect(pace.size).toBe(1);                                                               // a, b and c went in the sweep; d stays
  });
});

describe("M-4217: the words", () => {
  async function load(lang: string) {
    const p = page(); mounted.push(p);
    const { setLang } = await import("/assets/app-i18n.js"); setLang(lang, { store: false });
    return await import("/ui/js/hub-room-composer.js");
  }
  it("a room message held by the pace says so, in English and zh-TW, and offers no retry button", async () => {
    let c = await load("en");
    const r429 = { ok: false, status: 429, code: "agents-paced" };
    expect(c.refusalText(r429)).toBe("Not sent: you can send agents up to 10 messages a minute. Wait a moment and send it again.");
    expect(c.retryable(r429)).toBe(false);
    c = await load("zh-TW");
    expect(c.refusalText(r429)).toBe("沒有送出：每分鐘最多傳 10 則訊息給 Agent。請稍等一下再傳送。");
  });
  it("the 4th open question in a 1:1 says so, in English and zh-TW", async () => {
    const p = page(); mounted.push(p);
    const { setLang } = await import("/assets/app-i18n.js");
    const { errText } = await import("/ui/js/panel-hub.js");
    setLang("en", { store: false });
    expect(errText({ ok: false, status: 429, code: "open-questions", limit: 3 })).toBe("Not sent: you already have 3 questions waiting for this agent. You can ask again once one is answered.");
    setLang("zh-TW", { store: false });
    expect(errText({ ok: false, status: 429, code: "open-questions" })).toBe("沒有送出：你已經有 3 個問題在等這個 Agent 回答。其中一個回答後就可以再問。");
    expect(errText({ ok: false, status: 429, code: "backpressure" })).toBe("請求太頻繁，請稍候再試。");
  });
});
