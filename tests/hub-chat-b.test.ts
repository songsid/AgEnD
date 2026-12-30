/**
 * #3226 B: the Hub as a chat app.
 * - hubEntryToMessages: one room entry → the fleet thread's messages: the question (the asker's, with its stage as a
 *   delivery mark), then the answer (under the exposure's name) or, unanswered for good, a status line saying why; the
 *   question/answer stay plain strings (an older tab prints them), the files/buttons/quote of D/E/F sit beside them.
 * - createHubChatStore: one read at once, then paced (never faster than POLL_MS; backpressure waits longer); a question
 *   shows at once and the read that brings its entry replaces it; the room comes fresh with each read and what it carries
 *   is kept (G's quota); a revoked/not-found read closes the room and stops reading; nothing is read while hidden.
 * - the server (the real Hub listener over the s3b rig): the rooms list says who each agent answers for, the grant's end,
 *   whether a question waits and when the room last moved (most recent first); the messages answer carries the room;
 *   another person never gets someone else's room (not-found).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
let S: any;
// @ts-expect-error — a JS module of the app, with no types (as app-harness.ts does for preact)
beforeAll(async () => { S = await import("../src/ui/hub-chat-store.js"); });

describe("hubEntryToMessages", () => {
  const room = { id: "r", exposureName: "Sales numbers", ownerName: "Olivia", features: [] };
  const reason = (code: string, stage: string) => `${stage}:${code ?? ""}`;
  it("keeps a reaction on the question, while a plain emoji still has its own row", () => {
    const entry = { messageId: "m", sequence: 1, receipt: { stage: "answered", at: 1 }, question: "Thanks", answer: "👍" };
    expect(S.hubEntryToMessages({ ...entry, reaction: true }, room)).toMatchObject([{ reactions: ["👍"], instance: room.exposureName }]);
    expect(S.hubEntryToMessages(entry, room)).toHaveLength(2);
  });
  it("a question and its answer: the asker's own (with its stage), then the agent's under the exposure's name", () => {
    const m = S.hubEntryToMessages({ messageId: "m", sequence: 3, askedAt: Date.UTC(2026, 10, 6, 9), receipt: { stage: "answered", at: Date.UTC(2026, 10, 6, 10) }, question: "Q?", answer: "A." }, room, { me: "Alex", reason });
    expect(m).toEqual([
      { boot: "hub", id: 6, role: "user", clientId: "m", sender: "Alex", ts: "2026-11-06T09:00:00.000Z", text: "Q?", delivery: "delivered" },
      { boot: "hub", id: 7, role: "agent", sender: "Sales numbers", ts: "2026-11-06T10:00:00.000Z", text: "A.", roomMessage: "m:answer", shareablePreview: true },
    ]);
  });
  it("the stages as delivery marks; a question not answered for good says why in a status line", () => {
    const stage = (s: string) => S.hubEntryToMessages({ messageId: "m", sequence: 1, receipt: { stage: s, at: 1, reasonCode: "revoked" }, question: "Q" }, room, { reason });
    expect(["queued", "delivered", "consumed"].map((s) => [stage(s)[0].delivery, stage(s).length])).toEqual([["queued", 1], ["processing", 1], ["processing", 1]]);
    for (const s of ["rejected", "cancelled", "failed", "uncertain"]) {
      const [q, st] = stage(s);
      expect([q.delivery, st.role, st.text], s).toEqual([s === "uncertain" ? "cancelled" : "failed", "status", `${s}:revoked`]);
    }
  });
  it("the strings stay strings; D/E/F's files, buttons and quote are taken from beside them", () => {
    // D: a Hub file (uuid id, room URL) becomes the shared thread's attachment (32-hex id; an image a photo, shown inline).
    const fid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", files = [{ id: fid, name: "a.png", size: 1, mime: "image/png", url: `/hub/v1/rooms/r/files/${fid}` }];
    const drawn = [{ id: fid.replace(/-/g, ""), name: "a.png", size: 1, mime: "image/png", url: `/hub/v1/rooms/r/files/${fid}/inline`, kind: "photo" }];
    const buttons = { id: "b".repeat(32), labels: ["Yes", "No"], state: "open" };
    const [q, a] = S.hubEntryToMessages({ messageId: "m", sequence: 1, receipt: { stage: "answered", at: 1 }, question: "Q", answer: "A",
      questionFiles: files, answerFiles: files, buttons, quote: { kind: "page", fileId: "f", label: "p.html" } }, room, {});
    expect([q.attachments, q.quote, a.attachments, a.buttons]).toEqual([drawn, { kind: "page", fileId: "f", label: "p.html" }, drawn, buttons]);
    expect(S.hubEntryToMessages({ messageId: "m", sequence: 1, receipt: { stage: "queued", at: 1 }, question: "Q" }, room, {})[0]).not.toHaveProperty("attachments");
  });
  it("does not attribute automatic poll results to the asker, but retains the agent reply and terminal status", () => {
    const entry = { messageId: "result", sequence: 2, pollResult: true, receipt: { stage: "queued", at: 1 } };
    expect(S.hubEntryToMessages(entry, room, { me: "Alex", reason })).toEqual([]);
    expect(S.hubEntryToMessages({ ...entry, answer: "Thanks for voting.", receipt: { stage: "answered", at: 1 } }, room))
      .toMatchObject([{ role: "agent", text: "Thanks for voting." }]);
    expect(S.hubEntryToMessages({ ...entry, receipt: { stage: "failed", at: 1, reasonCode: "expired" } }, room, { reason }))
      .toMatchObject([{ role: "status", text: "failed:expired" }]);
    expect(S.hubEntryToMessages({ ...entry, pollResult: undefined, question: "[poll results] typed by me" }, room))
      .toMatchObject([{ role: "user", text: "[poll results] typed by me" }]);
  });
  it("nothing for an entry without a sequence", () => {
    expect([S.hubEntryToMessages(null, room), S.hubEntryToMessages({ messageId: "m" }, room)]).toEqual([[], []]);
  });
});

describe("createHubChatStore", () => {
  function fakeTimers() {
    let next = 1; const due = new Map<number, { at: number; fn: () => void }>(); let now = 0;
    return { setTimeout: (fn: () => void, ms: number) => { const id = next++; due.set(id, { at: now + ms, fn }); return id; }, clearTimeout: (id: number) => { due.delete(id); },
      pending: () => [...due.values()].map((d) => d.at - now), run: () => { const all = [...due.entries()].sort((a, b) => a[1].at - b[1].at); if (!all.length) return; const [id, d] = all[0]!; due.delete(id); now = d.at; d.fn(); } };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  function client(reads: Array<Record<string, unknown>>) {
    const calls: unknown[][] = [];
    return { calls, read: async (...a: unknown[]) => { calls.push(["read", ...a]); return reads.shift() ?? { ok: true, entries: [] }; },
      ask: async (...a: unknown[]) => { calls.push(["ask", ...a]); return { ok: true, receipt: { messageId: "m9", stage: "queued", at: 5 } }; } };
  }
  const room = { id: "11111111-2222-4333-8444-555555555555", exposureName: "Sales numbers", features: [] };
  it("M-4397 skips every initial history page and announces a polled answer just once", async () => {
    const t = fakeTimers();
    const past = Array.from({ length: S.PAGE }, (_, i) => ({ sequence: i + 1, messageId: "m" + i, answer: "old", receipt: { stage: "answered" } }));
    const q = { messageId: "pending", sequence: S.PAGE + 2, question: "Q" };
    const a = { ...q, answer: "A", receipt: { stage: "answered" } };
    const c = client([past, [{ ...a, messageId: "older", sequence: S.PAGE + 1 }, q], [q], [a], [a]].map(entries => ({ ok: true, entries })));
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null });
    const notices: unknown[] = [];
    const arrivals: unknown[] = [];
    s.subscribe((batch: unknown[] = [], rows: unknown[] = []) => { notices.push(...batch); arrivals.push(...rows); });
    await flush();
    for (let n = 0; n < 2; n++) { t.run(); await flush(); }
    expect(notices).toEqual([]);
    for (let n = 0; n < 2; n++) { t.run(); await flush(); }
    expect(notices).toEqual([{ sender: room.exposureName, reply: true }]);
    expect(arrivals).toEqual([{ boot: "hub", id: q.sequence * 2 + 1 }]);
    s.stop();
  });
  it("animates a local send once and skips answers recovered after a failed poll", async () => {
    const t = fakeTimers(), q = { sequence: 1, messageId: "m9", question: "hello", answer: "backlog" };
    const c = client([{ ok: true, entries: [] }, { ok: false, code: "unreachable" }, { ok: true, entries: [q] }]);
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null });
    const rows: unknown[] = [];
    s.subscribe((_: unknown, arrivals: unknown[] = []) => rows.push(...arrivals));
    await flush();
    await s.send("hello");
    await s.send("hello");
    t.run(); await flush(); t.run(); await flush();
    expect(s.messages().at(-1).text).toBe("backlog");
    expect(rows).toEqual([{ boot: "hub", id: 2 }]);
    s.stop();
  });
  it("qualifies a definite refusal until a fresh room check, without closing on unknown", async () => {
    const t = fakeTimers(), c = client([{ ok: true, entries: [], room }]);
    c.ask = async () => ({ ok: false, code: "denied" }) as any;
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    expect((await s.send("Q")).code).toBe("denied");
    expect(s.accessDenied()).toBe(true); expect(s.closed()).toBe(false);
    c.read = async () => ({ ok: false, code: "backpressure" }) as any;
    t.run(); await flush(); expect(s.accessDenied()).toBe(true);
    c.read = async () => ({ ok: true, entries: [] }) as any;
    t.run(); await flush(); expect(s.accessDenied()).toBe(true); // old Hub's unqualified answer isn't current access proof
    c.read = async () => ({ ok: true, entries: [], room }) as any;
    s.refresh(); t.run(); await flush(); expect(s.accessDenied()).toBe(false);
    s.stop();
  });
  it("a read admitted before a refusal cannot restore its optimistic access label", async () => {
    const t = fakeTimers(); let done!: (v: unknown) => void;
    const c = client([]); c.read = () => new Promise(resolve => { done = resolve; }) as any;
    c.ask = async () => ({ ok: false, code: "denied" }) as any;
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null });
    await s.send("Q"); done({ ok: true, entries: [], room }); await flush();
    expect(s.accessDenied()).toBe(true); s.stop();
  });
  it("S-353 (S-344 F8): a refresh asked for while a read is on its way follows that read, not a whole POLL_MS later", async () => {
    const t = fakeTimers(); let done!: (v: unknown) => void; let reads = 0;
    const c = client([]); c.read = () => { reads++; return new Promise(resolve => { done = resolve; }) as any; };
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    expect(reads).toBe(1);
    s.refresh(); t.run(); await flush();                     // asked while the first read is on its way: not a second request
    expect(reads).toBe(1);
    done({ ok: true, entries: [], room }); await flush();
    expect(t.pending()).toEqual([0]);                          // it follows at once
    t.run(); await flush(); expect(reads).toBe(2);
    done({ ok: true, entries: [], room }); await flush();
    expect(t.pending()).toEqual([S.POLL_MS]);                  // and then the usual pace again
    s.stop();
  });
  it("one read at once, the next only after POLL_MS; backpressure waits as long as the server says (at least POLL_MS)", async () => {
    const t = fakeTimers(), c = client([{ ok: true, entries: [] }, { ok: false, code: "backpressure", retryAfter: 30 }]);
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    expect([c.calls.length, t.pending()]).toEqual([1, [S.POLL_MS]]);
    t.run(); await flush();
    expect([c.calls.length, t.pending()]).toEqual([2, [30_000]]);
    s.stop();
  });
  it("a question shows at once (queued); the read that brings its entry replaces it; a room without quota withdraws it, other fields kept", async () => {
    const t = fakeTimers();
    const c = client([{ ok: true, entries: [], room: { quota: { band: "near_limit" } } },
      { ok: true, entries: [{ messageId: "m9", sequence: 1, receipt: { stage: "delivered", at: 6 }, question: "Q?" }], room: { exposureState: "published" } }]);
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    expect(s.room().quota).toEqual({ band: "near_limit" });
    expect((await s.send("  Q?  ")).ok).toBe(true);
    expect(c.calls[1]![3]).toBe("Q?");
    expect(s.messages().map((m: any) => [m.text, m.delivery])).toEqual([["Q?", "queued"]]);
    t.run(); await flush();
    expect(s.messages().map((m: any) => [m.text, m.delivery])).toEqual([["Q?", "processing"]]);
    // G's quota is the server's to give: a room without it withdraws it (the owner hid it); the other fields stay.
    expect([s.room().quota, s.room().exposureState, s.room().exposureName]).toEqual([undefined, "published", "Sales numbers"]);
    s.stop();
  });
  it("a refreshed result clears an older tab's cached prompt without losing the agent answer", async () => {
    const t = fakeTimers();
    const entry = { messageId: "result", sequence: 1, receipt: { stage: "queued", at: 1 }, question: "[poll results] old internal prompt" };
    const c = client([{ ok: true, entries: [entry] },
      { ok: true, entries: [{ ...entry, pollResult: true, question: "", answer: "Result received.", receipt: { stage: "answered", at: 2 } }] }]);
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    expect(s.messages()).toMatchObject([{ role: "user", text: entry.question }]);
    t.run(); await flush();
    expect(s.entries()[0].question).toBe("");
    expect(s.messages()).toMatchObject([{ role: "agent", text: "Result received." }]);
    expect(s.messages()).toHaveLength(1);
    s.stop();
  });
  it("an answer with no room object at all (an older Hub) keeps what is known, quota included", async () => {
    const t = fakeTimers();
    const c = client([{ ok: true, entries: [], room: { quota: { band: "exhausted" } } }, { ok: true, entries: [] }]);
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    t.run(); await flush();
    expect(s.room().quota).toEqual({ band: "exhausted" });
    s.stop();
  });
  it("revoked or not-found closes the room and stops reading; hidden pages do not read", async () => {
    const t = fakeTimers(), c = client([{ ok: false, code: "revoked" }]);
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    expect([s.closed(), t.pending()]).toEqual([true, []]);
    expect((await s.send("x")).code).toBe("invalid");
    s.stop();
    const t2 = fakeTimers(), c2 = client([]);
    const doc = { hidden: true, addEventListener: () => {}, removeEventListener: () => {} };
    const h = S.createHubChatStore(room, { client: c2, timers: t2, doc }); await flush();
    expect([c2.calls.length, t2.pending()]).toEqual([0, [S.POLL_MS]]);
    h.stop();
  });
  it("M-4460 a full page reads on from its last entry: a settled or uncertain entry never pins the read (#3246 review)", async () => {
    const page = (from: number, n: number, stage = "answered") => Array.from({ length: n }, (_, i) => ({ messageId: `m${from + i}`, sequence: from + i, receipt: { stage: from + i === 1 ? stage : "answered", at: 1 }, question: "q", answer: "a" }));
    for (const [first, expected] of [["cancelled", [0, 100, 150]], ["uncertain", [0, 100, 51]], ["queued", [0, 100, 51]]] as const) {   // queued: the tail leaves one slot for an unseen row (150 - PAGE + 1)
      const t = fakeTimers(), afters: number[] = [];
      const answers = [{ ok: true, entries: page(1, 100, first) }, { ok: true, entries: page(101, 50) }, { ok: true, entries: [] }];
      const c = { read: async (_id: string, after: number) => { afters.push(after); return answers.shift() ?? { ok: true, entries: [] }; } };
      const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
      t.run(); await flush(); t.run(); await flush();
      expect([first, afters], "the reads' `after`").toEqual([first, expected]);
      expect(Math.max(...s.entries().map((e: any) => e.sequence))).toBe(150);
      s.stop();
    }
  });
  it("an open entry older than a page never holds back the tail: the tail page is read each time, the far one every FAR_EVERY-th read", async () => {
    const t = fakeTimers(), afters: number[] = [];
    const entry = (n: number, stage: string) => ({ messageId: `m${n}`, sequence: n, receipt: { stage, at: 1 }, question: "q", ...(stage === "answered" ? { answer: "a" } : {}) });
    const all = Array.from({ length: 250 }, (_, i) => entry(i + 1, i === 0 || i === 248 ? "queued" : "answered"));
    let settled249 = false;
    const c = { read: async (_id: string, after: number) => {
      afters.push(after);
      const rows = all.filter((e) => e.sequence > after).slice(0, 100).map((e) => (e.sequence === 249 && settled249 ? entry(249, "answered") : e));
      return { ok: true, entries: rows };
    } };
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    for (let i = 0; i < 3; i++) { t.run(); await flush(); }                      // 0, 100, 200: all 250 loaded
    settled249 = true;
    t.run(); await flush();
    expect([afters, s.entries().find((e: any) => e.sequence === 249).receipt.stage]).toEqual([afters, "answered"]);   // the tail page, not the far anchor
    for (let i = 0; i < 6; i++) { t.run(); await flush(); }
    expect(afters.slice(0, 3)).toEqual([0, 100, 200]);
    expect(afters.slice(3).filter((a) => a === 0).length, "the far open entry still read now and then").toBeGreaterThanOrEqual(1);
    expect(afters.slice(3).filter((a) => a === 151).length).toBeGreaterThanOrEqual(4);
    s.stop();
  });
  it("two old unsettled entries in different pages are each read again in turn (#3261 review)", async () => {
    const t = fakeTimers(), afters: number[] = [];
    const entry = (n: number, stage: string) => ({ messageId: `m${n}`, sequence: n, receipt: { stage, at: 1 }, question: "q", ...(stage === "answered" ? { answer: "a" } : {}) });
    const all = Array.from({ length: 250 }, (_, i) => entry(i + 1, i === 0 || i === 119 ? "queued" : "answered"));
    let settled120 = false;
    const c = { read: async (_id: string, after: number) => {
      afters.push(after);
      return { ok: true, entries: all.filter((e) => e.sequence > after).slice(0, 100).map((e) => (e.sequence === 120 && settled120 ? entry(120, "answered") : e)) };
    } };
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null }); await flush();
    for (let i = 0; i < 3; i++) { t.run(); await flush(); }
    settled120 = true;
    for (let i = 0; i < 2 * 6 + 2; i++) { t.run(); await flush(); }
    expect(s.entries().find((e: any) => e.sequence === 120).receipt.stage).toBe("answered");
    expect(afters).toContain(119);                                                    // #120's own turn came
    expect(s.entries().find((e: any) => e.sequence === 1).receipt.stage).toBe("queued");   // #1 still open, still visited
    s.stop();
  });
  it("one read at a time: a refresh while a read is out starts no second one", async () => {
    let release!: (v: unknown) => void, reads = 0;
    const c = { read: () => { reads++; return new Promise((r) => { release = r; }); } };
    const t = { setTimeout: (fn: () => void) => { queueMicrotask(fn); return 1; }, clearTimeout: () => {} };
    const s = S.createHubChatStore(room, { client: c, timers: t, doc: null });
    s.refresh(); s.refresh(); await flush();
    expect(reads).toBe(1);
    release({ ok: true, entries: [] }); await flush();
    s.stop();
  });
  it("an unknown button set cannot be clicked", async () => {
    const s = S.createHubChatStore(room, { client: client([]), timers: fakeTimers(), doc: null });
    expect([await s.clickButton("x", 0), s.busy("x"), s.mine("x")]).toEqual([{ ok: false, code: "invalid" }, false, []]);
    s.stop();
  });
});

describe("the Hub's rooms for the chat (the real listener)", () => {
  let rig: any, alex: any, ben: any, olivia: any, link: any, R1 = "", exposureId = "";
  beforeAll(async () => {
    rig = await s3bRig({ attachments: true });                         // D: a Hub that stores files offers attachments-v1
    olivia = rig.addPerson("olivia", "Olivia Chen"); rig.addPerson("alex", "Alex Lin"); rig.addPerson("ben", "Ben");
    const fleetId = randomUUID(); link = rig.link(fleetId, olivia); exposureId = randomUUID();
    await rig.http.receive(rig.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner: olivia, displayName: "Sales numbers", revision: 1,
      state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link), link);
    for (const l of ["olivia", "alex", "ben"]) await rig.signIn(l);
    const o = await rig.signIn("olivia");
    const g = (await rig.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "alex", days: 7 })).json.grant;
    alex = await rig.signIn("alex"); ben = await rig.signIn("ben");
    R1 = (await rig.call(alex, "POST", "/hub/v1/rooms", { exposureId, grantId: g.id })).json.room.id;
  });
  afterAll(async () => { await rig?.close(); });
  it("each person lists only their own rooms", async () => {
    expect((await rig.call(ben, "GET", "/hub/v1/rooms")).json.rooms).toEqual([]);
    expect((await rig.call(alex, "GET", "/hub/v1/rooms")).json.rooms.map((r: any) => r.id)).toEqual([R1]);
  });
  it("the list: who it answers for, the grant's end, a waiting question, when it last moved", async () => {
    const before = (await rig.call(alex, "GET", "/hub/v1/rooms")).json.rooms;
    expect(before.map((r: any) => [r.id, r.exposureName, r.ownerName, r.waiting, r.exposureState, typeof r.grantExpiresAt, r.features])).toEqual([[R1, "Sales numbers", "Olivia Chen", false, "published", "number", []]]);
    const asked = await rig.call(alex, "POST", `/hub/v1/rooms/${R1}/messages`, { idempotencyKey: randomUUID(), text: "Q3?" });
    expect(asked.status).toBe(200);
    const after = (await rig.call(alex, "GET", "/hub/v1/rooms")).json.rooms[0];
    expect([after.waiting, after.lastAt >= before[0].lastAt]).toEqual([true, true]);
  });
  it("features: what the room's current fleet link negotiated (none without a current link)", async () => {
    link.features = new Set(["buttons-v1", "attachments-v1"]);
    expect((await rig.call(alex, "GET", "/hub/v1/rooms")).json.rooms[0].features).toEqual(["attachments-v1", "buttons-v1"]);
    link.alive = false;
    expect((await rig.call(alex, "GET", "/hub/v1/rooms")).json.rooms[0].features).toEqual([]);
    link.alive = true;
  });
  it("the messages answer carries the room; its entries say when each was asked; another person's read is not-found", async () => {
    const r = await rig.call(alex, "GET", `/hub/v1/rooms/${R1}/messages?after=0`);
    expect([r.status, r.json.room.id, r.json.room.ownerName, typeof r.json.entries[0].askedAt, r.json.entries[0].question]).toEqual([200, R1, "Olivia Chen", "number", "Q3?"]);
    const other = await rig.call(ben, "GET", `/hub/v1/rooms/${R1}/messages?after=0`);
    expect([other.status, other.json.code]).toEqual([404, "not-found"]);
    expect(JSON.stringify(other.json)).not.toContain("Sales numbers");
  });
  it("answered: no longer waiting", async () => {
    const q = rig.sent.map((x: any) => x.frame).find((f: any) => f.type === "question");
    const messageId = q.payload.identity.messageId, answerId = randomUUID(), text = "42.";
    const lease = await rig.http.receive(rig.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest: sha(text) } }, link), link);
    await rig.http.receive(rig.frame("answer", { messageId, answerId, text, contentDigest: sha(text), releaseLease: lease.payload.lease }, link), link);
    expect((await rig.call(alex, "GET", "/hub/v1/rooms")).json.rooms[0].waiting).toBe(false);
  });
  it("a revoked grant closes the room: still listed (as closed, with its name), its history no longer readable", async () => {
    const o = await rig.signIn("olivia");
    const g = (await rig.call(o, "GET", "/hub/v1/exposures")).json.mine[0].grants[0];
    expect((await rig.fixtureRevokeGrant(o, g.id, g.revision)).status).toBe(200);
    const listed = (await rig.call(alex, "GET", "/hub/v1/rooms")).json.rooms;
    expect(listed.map((r: any) => [r.id, r.state, r.exposureName, r.ownerName, r.grantExpiresAt, r.waiting, r.features])).toEqual([[R1, "closed", "Sales numbers", "Olivia Chen", 0, false, []]]);
    const fresh = await rig.signIn("alex");          // a session of its own: the room's reads are paced per session
    expect((await rig.call(fresh, "GET", `/hub/v1/rooms/${R1}/messages?after=0`)).status).toBe(403);
  });
  it("removes only the asker's closed chat from both lists and shows it again on a fresh grant", async () => {
    rig.addPerson("returning-reader", "Returning Reader");
    const reader = await rig.signIn("returning-reader"), owner = await rig.signIn("olivia");
    const grant = async () => (await rig.fixtureGrant(owner, {
      exposureId, exposureRevision: 1, days: 7, login: "returning-reader",
    })).json.grant;
    const first = await grant();
    const room = (await rig.call(reader, "POST", "/hub/v1/rooms", { exposureId, grantId: first.id })).json.room.id;
    const hide = (who: typeof reader, grantId: string) => rig.call(who, "PATCH", `/hub/v1/rooms/${room}`, { hideChatGrant: grantId });
    expect((await hide(reader, first.id)).status).toBe(200);
    expect((await rig.call(reader, "GET", "/hub/v1/rooms")).json.rooms).toEqual([]);
    const asked = await rig.call(reader, "POST", `/hub/v1/rooms/${room}/messages`, { text: "Keep this question", idempotencyKey: randomUUID() });
    expect(asked.status).toBe(200);
    expect((await rig.call(reader, "GET", "/hub/v1/rooms")).json.rooms).toMatchObject([{ id: room }]);
    await hide(reader, first.id);
    const messageId = asked.json.receipt.messageId, answerId = randomUUID(), text = "Here is the reply.";
    const lease = await rig.http.receive(rig.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest: sha(text) } }, link), link);
    await rig.http.receive(rig.frame("answer", { messageId, answerId, text, contentDigest: sha(text), releaseLease: lease.payload.lease }, link), link);
    expect((await rig.call(reader, "GET", "/hub/v1/rooms")).json.rooms).toMatchObject([{ id: room }]);
    await hide(reader, first.id);
    expect((await rig.call(reader, "POST", "/hub/v1/rooms", { exposureId, grantId: first.id })).json.room.id).toBe(room);
    expect((await rig.call(reader, "GET", "/hub/v1/rooms")).json.rooms).toMatchObject([{ id: room }]);
    const revoke = (id: string) => rig.fixtureRevokeGrant(owner, id, 1);
    expect((await revoke(first.id)).status).toBe(200);
    expect((await hide(owner, first.id)).status).toBe(404);
    expect((await hide(reader, first.id)).status).toBe(200);
    expect((await hide(reader, first.id)).status).toBe(200);
    for (const path of ["/hub/v1/rooms", "/hub/v1/rooms?v=2"]) {
      expect((await rig.call(reader, "GET", path)).json).toMatchObject({ rooms: [], hasRemovedChat: true });
    }
    expect(rig.db.prepare("SELECT room_id FROM hub_messages WHERE id=?").get(asked.json.id)).toEqual({ room_id: room });
    const next = await grant();
    expect((await rig.call(reader, "GET", "/hub/v1/rooms")).json.rooms).toMatchObject([{ id: room, state: "active" }]);
    expect((await revoke(next.id)).status).toBe(200);
    expect((await hide(reader, first.id)).status).toBe(409);
    expect((await rig.call(reader, "GET", "/hub/v1/rooms")).json.rooms).toMatchObject([{ id: room, state: "closed" }]);
  });
  it("reopens the same direct chat on a fresh person grant and keeps old question authority retired", async () => {
    rig.addPerson("returning", "Returning member");
    await rig.signIn("returning");
    const owner = await rig.signIn("olivia");
    const allow = async (login: string) => (await rig.fixtureGrant(owner, {
      exposureId, exposureRevision: 1, days: 7, login,
    })).json.grant;
    const original = await allow("returning");
    const originalReader = await rig.signIn("returning");
    const chat = (await rig.call(originalReader, "POST", "/hub/v1/rooms", { exposureId, grantId: original.id })).json.room.id;
    const key = randomUUID();
    expect((await rig.call(originalReader, "POST", `/hub/v1/rooms/${chat}/messages`, { idempotencyKey: key, text: "Unanswered question" })).status).toBe(200);
    expect((await rig.fixtureRevokeGrant(owner, original.id, 1)).status).toBe(200);
    const oldGrant = original.id;
    const oldQuestion = rig.db.prepare("SELECT id, idempotency_key FROM hub_messages WHERE room_id=? AND idempotency_key=?").get(chat, key);
    await allow("ben");
    expect(rig.db.prepare("SELECT state FROM hub_rooms WHERE id=?").get(chat).state).toBe("closed");
    const fresh = await allow("returning");
    const reader = await rig.signIn("returning");
    const rooms = (await rig.call(reader, "GET", "/hub/v1/rooms")).json.rooms;
    expect(rooms[0].waiting).toBe(false);
    const history = (await rig.call(reader, "GET", `/hub/v1/rooms/${chat}/messages?after=0`)).json;
    expect(history.entries.find((e:any)=>e.messageId===oldQuestion.id).receipt).toMatchObject({stage:"cancelled",reasonCode:"access-ended"});
    expect(history.messages.at(-1).system.kind).toBe("direct-reopened");
    expect(rooms.map((r: any) => [r.id, r.state])).toEqual([[chat, "active"]]);
    expect((await rig.call(reader, "POST", "/hub/v1/rooms", { exposureId, grantId: fresh.id })).json.room.id).toBe(chat);
    expect(rig.db.prepare("SELECT COUNT(*) n FROM hub_direct_reopens WHERE room_id=?").get(chat)).toEqual({n:1});
    expect((await rig.call(reader, "POST", "/hub/v1/rooms", { exposureId, grantId: oldGrant })).status).not.toBe(200);
    expect((await rig.call(reader, "POST", `/hub/v1/rooms/${chat}/messages`, { idempotencyKey: oldQuestion.idempotency_key, text: "Unanswered question" })).status).toBe(409);
    expect((await rig.call(reader, "POST", `/hub/v1/rooms/${chat}/messages`, { idempotencyKey: randomUUID(), text: "Again?" })).status).toBe(200);
    expect(rig.db.prepare("SELECT grant_id FROM hub_messages WHERE id=?").get(oldQuestion.id).grant_id).toBe(oldGrant);
    // A historical withdrawal stays on its message. Revoking only the new grant is a different closure.
    rig.db.prepare("UPDATE hub_messages SET reason_code='owner-stopped-sharing' WHERE id=?").run(oldQuestion.id);
    await rig.fixtureRevokeGrant(owner, fresh.id, 1);
    const closed = (await rig.call(reader, "GET", "/hub/v1/rooms")).json.rooms.find((r: any) => r.id === chat);
    expect(closed.state).toBe("closed");
    expect(closed.closureReason).toBeUndefined();
    await allow("returning");
    expect(rig.db.prepare("SELECT COUNT(*) n FROM hub_direct_reopens WHERE room_id=?").get(chat)).toEqual({n:2});
    expect(rig.db.prepare("SELECT reason_code FROM hub_messages WHERE id=?").get(oldQuestion.id).reason_code).toBe("owner-stopped-sharing");
  });
  it("folds a pre-upgrade closed chat behind the open chat for the same asker and exposure without changing stored history", async () => {
    const owner = await rig.signIn("olivia"), reader = await rig.signIn("alex");
    const current = (await rig.fixtureGrant(owner, {exposureId,exposureRevision:1,login:"alex",days:7})).json.grant;
    const open = (await rig.call(reader,"POST","/hub/v1/rooms",{exposureId,grantId:current.id})).json.room.id;
    // Seed the persisted shape from pre-upgrade releases: 100 later closed rooms on this
    // exposure and a separate older closed chat that must still make the first page.
    const otherExposure = randomUUID(), oldRoom = randomUUID();
    const clone = (table:string, id:string, original:string, overrides:Record<string,unknown>) => {
      const row = {...rig.db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(original),...overrides,id};
      rig.db.prepare(`INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES(${Object.keys(row).map(k=>"@"+k).join(",")})`).run(row);
    };
    clone("hub_exposures",otherExposure,exposureId,{});
    for(let i=0;i<=100;i++){
      const exposure=i===100?otherExposure:exposureId, grant=randomUUID();
      clone("hub_grants",grant,current.id,{exposure_id:exposure,state:"revoked"});
      clone("hub_rooms",i===100?oldRoom:randomUUID(),open,{state:"closed",grant_id:grant,exposure_id:exposure,created_at:200-i});
    }
    for (const path of ["/hub/v1/rooms", "/hub/v1/rooms?v=2"]) {
      expect((await rig.call(reader, "GET", path)).json.rooms.map((r: any) => r.id)).toEqual([open,oldRoom]);
    }
    expect(rig.db.prepare("SELECT COUNT(*) n FROM hub_rooms WHERE exposure_id=? AND state='closed'").get(exposureId).n).toBeGreaterThanOrEqual(100);
  });
});
it("M-3639: raw standalone entry maps to one agent message without an invented user question",()=>{
 const messages=S.hubEntryToMessages({ownPost:true,messageId:"direct-post",sequence:2,answer:"An update",receipt:{stage:"answered",at:1}}, {id:"room",exposureName:"Demo agent"},{me:"Demo reader"});
 expect(messages).toEqual([{boot:"hub",id:5,role:"agent",sender:"Demo agent",ts:"1970-01-01T00:00:00.001Z",text:"An update"}]);
});

it("M3938 delivered is text and no-reply is a neutral line, without a spinner or error tick",()=>{
 const room={exposureName:"Notes"},progress=(name:string)=>`${name} will see this when it finishes its current work`;
 const delivered=S.hubEntryToMessages({messageId:"question",sequence:1,question:"Q",receipt:{stage:"delivered",at:1}},room,{progress});
 expect(delivered[0]).not.toHaveProperty("delivery");expect(delivered[1]).toMatchObject({role:"status",bare:true,text:progress("Notes")});
 const ended=S.hubEntryToMessages({messageId:"question",sequence:1,question:"Q",receipt:{stage:"failed",at:1,reasonCode:"finished-without-answer"}},room,{reason:(_code:string,_stage:string,name:string)=>`${name} finished without replying to this. You can ask again.`});
 expect(ended[0]).not.toHaveProperty("delivery");expect(ended[1]).toMatchObject({role:"status",bare:true,text:"Notes finished without replying to this. You can ask again."});expect(ended[1]).not.toHaveProperty("action");
});
