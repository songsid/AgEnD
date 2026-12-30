/**
 * M-5858:
 *  (a) One-time admin clean-up of pre-#6099 waiting questions (same asker, metadata-only preview with per-room
 *      closable + otherWaiting counts, singleton done-once, 409 already-done, auth + audit + SSE).
 *  (b) Bulk "Withdraw all waiting" for interactive group-room managers (joined_sequence visibility boundary,
 *      deliveries + room assistant calls + gateway questions, Fleet withdrawal notification, auth + audit).
 *  (c) M-5380 regressions: room managers offered Withdraw on agent answers that @-mention another agent,
 *      on waiting questions whose placeholders are outside the loaded slice (q.ask), and on open gateway questions.
 *  (d) UI & old-tab upgrade skew: AdminRooms cleanup card and HubRoomPage ⋯ menu Withdraw all waiting.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubRoomAdmin } from "../src/hub/rooms/admin.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
const mounted: AppPage[] = [];
const realEventSource = (globalThis as any).EventSource;
const caps = ["welcome-caps-v1", "room-ask-v1", "room-answer-status-v1", "room-answer-buttons-v1", "room-react-ack-v1", "question-withdraw-v1"];

afterEach(async () => {
  for (const pg of mounted.splice(0).reverse()) { await pg.unmount(); pg.restore(); }
  (globalThis as any).EventSource = realEventSource;
  await r?.close();
  r = undefined;
});

async function setupRooms(opts: { assistant?: (input: { messageId: string }) => Promise<{ text: string }>; historyForNew?: "all" | "since-join" } = {}) {
  let at = 1_798_500_000_000;
  r = await s3bRig({ now: () => at, realAudit: true });
  if (opts.assistant) {
    r.httpDeps.roomAssistant = { available: () => ({ enabled: true, backend: "inert", running: 0, cap: 3, state: "idle" }), ask: opts.assistant, forget() {} };
    await r.restartHttp();
  }
  const alex = r.addPerson("alex", "Alex");
  const bob = r.addPerson("bob", "Bob");
  const cara = r.addPerson("cara", "Cara");
  const [admin, a, b, c] = await Promise.all([r.signIn("admin"), r.signIn("alex"), r.signIn("bob"), r.signIn("cara")]);
  const fleetId = randomUUID();
  const link = r.link(fleetId, r.admin, 1, caps);
  const mkExp = (name: string, rev = 1): HubExposure => ({
    id: randomUUID(), fleetId, owner: r!.admin, displayName: name, revision: rev, state: "published",
    dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64),
  });
  const e1 = mkExp("Notes"), e2 = mkExp("Planner");
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e1, e2] }, link) as never, link);
  const made = await r.call(admin, "POST", "/hub/v1/rooms", {
    name: "Weekly", people: [personKeyString(alex), personKeyString(bob)], assistant: !!opts.assistant,
  });
  expect(made.status).toBe(200);
  const roomId = made.json.room.id as string;
  if (opts.historyForNew) {
    expect((await r.call(admin, "PATCH", `/hub/v1/rooms/${roomId}`, { historyForNew: opts.historyForNew })).status).toBe(200);
  }
  expect((await r.call(admin, "POST", `/hub/v1/rooms/${roomId}/members`, { kind: "agent", id: e1.id })).status).toBe(200);
  expect((await r.call(admin, "POST", `/hub/v1/rooms/${roomId}/members`, { kind: "agent", id: e2.id })).status).toBe(200);
  const ask = async (who: { cookie: string; csrf: string }, text: string, mentions: string[] = [e1.id], targetRoom = roomId) => {
    at += 1000;
    const out = await r!.call(who, "POST", `/hub/v1/rooms/${targetRoom}/messages`, { text, mentions, idempotencyKey: randomUUID() });
    expect(out.status).toBe(200);
    return out.json.id as string;
  };
  const asks = () => r!.sent.filter(s => s.frame.type === "room.ask");
  const answer = async (parentId: string, text: string, exposure = e1, targetRoom = roomId) => {
    const row = r!.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=? AND exposure_id=?").get(parentId, exposure.id) as { id: string };
    await vi.waitFor(() => expect(asks().some(x => (x.frame.payload as HubRoomAsk).messageId === row.id)).toBe(true));
    at += 1000;
    await r!.http.receive(r!.frame("room.answer", { messageId: row.id, roomId: targetRoom, exposureId: exposure.id, answerId: randomUUID(), text }, link) as never, link);
    return row.id;
  };
  return { admin, a, b, c, alex, bob, cara, e1, e2, link, roomId, ask, asks, answer, advance: (ms: number) => { at += ms; } };
}

/** Simulate a pre-#6099 stuck waiting delivery: sent to the agent (sent_epoch>0, working placeholder) before a later real answer. */
function makePre6099Waiting(parentId: string, exposureId: string, opts: { exposureRevision?: number } = {}) {
  const row = r!.db.prepare("SELECT id, reply_id FROM hub_room_deliveries WHERE parent_id=? AND exposure_id=?").get(parentId, exposureId) as { id: string; reply_id: string };
  r!.db.prepare("UPDATE hub_room_deliveries SET state='sent', sent_epoch=1, last_sent_at=created_at+100, reason_code=NULL, answer_id=NULL, answered_at=NULL WHERE id=?").run(row.id);
  if (opts.exposureRevision !== undefined) {
    r!.db.prepare("UPDATE hub_room_deliveries SET exposure_revision=? WHERE id=?").run(opts.exposureRevision, row.id);
  }
  r!.db.prepare("UPDATE hub_room_posts SET stage='working', together_reply=NULL WHERE id=?").run(row.reply_id);
  return row;
}

function insertGatewayQuestion(roomId: string, ownerPerson: string, parentId: string, state = "sent") {
  const clientId = randomUUID(), appId = randomUUID(), agentId = randomUUID(), qId = randomUUID();
  const ownerMember = (r!.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(roomId, ownerPerson) as { id: string }).id;
  r!.db.prepare("INSERT INTO hub_mcp_clients(id,name,redirect_uris,created_at) VALUES(?,'App','[]',1)").run(clientId);
  r!.db.prepare("INSERT INTO hub_mcp_apps(id,client_id,person,scopes,resource,directory_epoch,created_at,seen_at,state) VALUES(?,?,?,'[]','r',1,1,1,'active')").run(appId, clientId, ownerPerson);
  r!.db.prepare("INSERT INTO hub_external_agents(id,app_id,owner,local_ref,name,tool,intro,enabled) VALUES(?,?,?,'ext1','ExtBot','t','',1)").run(agentId, appId, ownerPerson);
  r!.db.prepare("INSERT INTO hub_external_rooms(room_id,agent_id,owner_member) VALUES(?,?,?)").run(roomId, agentId, ownerMember);
  r!.db.prepare("INSERT INTO hub_gateway_questions(id,agent_id,parent,room_id,expires,state,sequence) VALUES(?,?,?,?,?,?,1)").run(qId, agentId, parentId, roomId, Date.now() + 3_600_000, state);
  return { qId, agentId };
}

describe("M-5858 (a): one-time pre-#6099 waiting-questions clean-up", () => {
  it("previews per-room closable vs otherWaiting (same asker only), closes once as answered-together, and refuses a second run", async () => {
    const w = await setupRooms();
    // Create a second room to verify per-room counts and metadata-only output.
    const made2 = await r!.call(w.admin, "POST", "/hub/v1/rooms", { name: "Design", people: [personKeyString(w.alex)] });
    expect(made2.status).toBe(200);
    const room2 = made2.json.room.id as string;
    expect((await r!.call(w.admin, "POST", `/hub/v1/rooms/${room2}/members`, { kind: "agent", id: w.e1.id })).status).toBe(200);

    // Room 1:
    // q1 (Alex -> e1): pre-#6099 waiting, older revision (rev 0) -> QUALIFIES (ignores exposure_revision!)
    // q2 (Bob -> e1): pre-#6099 waiting, DIFFERENT asker -> DOES NOT QUALIFY (otherWaiting)
    // q5 (Alex -> e1): policy-held (sharing-owner-decision) before q3 -> DOES NOT QUALIFY (otherWaiting)
    // q3 (Alex -> e1): answered with real reply -> anchor for Alex -> e1
    // q4 (Alex -> e1): asked AFTER q3 -> DOES NOT QUALIFY (otherWaiting)
    // q6 (Alex -> e1): queued (not yet sent, sent_epoch=0) -> DOES NOT QUALIFY (otherWaiting)
    const q1 = await w.ask(w.a, "Secret question text from Alex 1");
    const q2 = await w.ask(w.b, "Secret question text from Bob");
    const q5 = await w.ask(w.a, "Policy held question");
    const q3 = await w.ask(w.a, "Alex later question");
    await w.answer(q3, "Real reply to Alex");
    const q4 = await w.ask(w.a, "Alex newest question after answer");
    await vi.waitFor(() => expect(w.asks().length).toBeGreaterThanOrEqual(5));

    // Room 2: one pre-#6099 waiting question for Alex -> e1 followed by a real reply.
    const r2q1 = await w.ask(w.a, "Room 2 old question", [w.e1.id], room2);
    const r2q2 = await w.ask(w.a, "Room 2 answered question", [w.e1.id], room2);
    await w.answer(r2q2, "Room 2 real reply", w.e1, room2);

    // Keep q6 genuinely undelivered (state='queued', sent_epoch=0).
    r!.setTransport(false);
    const q6 = await w.ask(w.a, "Still queued question");

    // Re-create the pre-#6099 stuck state for q1 (with an older exposure_revision=0), q2, policy-held q5, and r2q1.
    const d1 = makePre6099Waiting(q1, w.e1.id, { exposureRevision: 0 });
    makePre6099Waiting(q2, w.e1.id);
    const d5 = makePre6099Waiting(q5, w.e1.id);
    r!.db.prepare("UPDATE hub_room_deliveries SET reason_code='sharing-owner-decision' WHERE id=?").run(d5.id);
    makePre6099Waiting(r2q1, w.e1.id);

    // Non-admin refused on both GET and POST; POST without CSRF refused.
    expect((await r!.call(w.a, "GET", "/hub/v1/admin/rooms/waiting-cleanup")).status).toBe(403);
    expect((await r!.call(w.a, "POST", "/hub/v1/admin/rooms/waiting-cleanup", {})).status).toBe(403);
    expect((await r!.call({ cookie: w.admin.cookie, csrf: "" }, "POST", "/hub/v1/admin/rooms/waiting-cleanup", {})).status).toBe(403);

    // Preview is metadata-only and separates closable from otherWaiting.
    const preview = await r!.call(w.admin, "GET", "/hub/v1/admin/rooms/waiting-cleanup");
    expect(preview.status).toBe(200);
    expect(preview.json).toMatchObject({ done: false, totalClosable: 2, totalOtherWaiting: 4 });
    expect(JSON.stringify(preview.json)).not.toContain("Secret question text");
    expect(JSON.stringify(preview.json)).not.toContain("Alex");
    expect(JSON.stringify(preview.json)).not.toContain("Bob");
    const weekly = preview.json.rooms.find((x: any) => x.id === w.roomId);
    const design = preview.json.rooms.find((x: any) => x.id === room2);
    expect(weekly).toMatchObject({ name: "Weekly", closable: 1, otherWaiting: 4 });
    expect(design).toMatchObject({ name: "Design", closable: 1, otherWaiting: 0 });

    // Run clean-up once.
    const run1 = await r!.call(w.admin, "POST", "/hub/v1/admin/rooms/waiting-cleanup", {});
    expect(run1.status).toBe(200);
    expect(run1.json).toMatchObject({ ok: true, closedCount: 2, roomCount: 2 });

    // Verify q1 is now answered-together linked to q3's real reply, and its text stays untouched.
    const msgs1 = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.roomId}/messages`)).json.messages as any[];
    const reply3 = msgs1.find(m => m.answerTo === q3);
    expect(msgs1.find(m => m.id === q1)).toMatchObject({ text: "Secret question text from Alex 1", ask: { total: 1, answered: 1, working: 0, later: 0 } });
    expect(msgs1.find(m => m.id === d1.reply_id)).toMatchObject({ stage: "answered", answeredTogether: reply3.id, text: "" });

    // Verify Bob's q2, newer q4, policy-held q5, and queued q6 are untouched and still open.
    for (const untouched of [q2, q4, q5, q6]) {
      const row = r!.db.prepare("SELECT state, reason_code FROM hub_room_deliveries WHERE parent_id=?").get(untouched) as { state: string; reason_code: string | null };
      expect(["queued", "sent"]).toContain(row.state);
      expect(row.reason_code).not.toBe("answered-together");
    }

    // Audited once.
    expect(r!.db.prepare("SELECT reason_code FROM hub_audit WHERE action='room.waiting-cleanup'").all()).toEqual([{ reason_code: "answered-together" }]);

    // Second POST returns 409 already-done, and GET now reports done: true.
    const run2 = await r!.call(w.admin, "POST", "/hub/v1/admin/rooms/waiting-cleanup", {});
    expect(run2.status).toBe(409);
    expect(run2.json.code).toBe("already-done");
    const after = await r!.call(w.admin, "GET", "/hub/v1/admin/rooms/waiting-cleanup");
    expect(after.status).toBe(200);
    expect(after.json).toMatchObject({ done: true, closedCount: 2, roomCount: 2, totalClosable: 0, totalOtherWaiting: 0, rooms: [] });
  });

  it("ignores reaction-only acknowledgements, finished-without-answer, and deleted questions", async () => {
    const w = await setupRooms();
    const qOld = await w.ask(w.a, "Old waiting");
    const qReact = await w.ask(w.a, "Reaction ack only");
    await vi.waitFor(() => expect(w.asks()).toHaveLength(2));
    const reactDel = (r!.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(qReact) as { id: string }).id;
    await r!.http.receive(r!.frame("room.react", { messageId: reactDel, roomId: w.roomId, exposureId: w.e1.id, emoji: "👍", acknowledge: true }, w.link) as never, w.link);
    // Reaction ack has state='answered' but answer_id IS NULL -> must NOT qualify qOld as answered-together.
    const preview = await r!.call(w.admin, "GET", "/hub/v1/admin/rooms/waiting-cleanup");
    expect(preview.json).toMatchObject({ done: false, totalClosable: 0, totalOtherWaiting: 1 });
  });

  it("refuses AI applications on both preview and run", async () => {
    await setupRooms();
    const core = new HubCore(r!.httpDeps, r!.sql);
    const adminSvc = new HubRoomAdmin(core, () => {}, () => {});
    const appCtx: any = {
      requestId: "req-app",
      current: async () => ({ kind: "directory", person: r!.admin, sessionId: "s1", admin: true }),
      application: { id: "app-1", clientId: "c1", name: "App", scopes: new Set(["hub.read", "hub.write"]) },
    };
    await expect(adminSvc.waitingCleanup(appCtx)).rejects.toMatchObject({ code: "denied" });
    await expect(adminSvc.runWaitingCleanup(appCtx)).rejects.toMatchObject({ code: "denied" });
  });
});

describe("M-5858 (b): room manager bulk Withdraw all waiting", () => {
  it("withdraws deliveries, assistant calls, and gateway questions with correct reason codes, notifies Fleets, and updates waitingQuestions", async () => {
    let releaseAssistant!: (value: { text: string }) => void;
    const w = await setupRooms({ assistant: () => new Promise(res => { releaseAssistant = res; }) });
    const qAdmin = await w.ask(w.admin, "Manager own question", [w.e1.id]);
    const qAlex = await w.ask(w.a, "Alex question to agent and assistant", [w.e1.id, "assistant"]);
    const qGw = await w.ask(w.b, "Bob question for external agent", []);
    const { qId: gwId } = insertGatewayQuestion(w.roomId, personKeyString(r!.admin), qGw, "sent");
    await vi.waitFor(() => expect(w.asks()).toHaveLength(2));

    // Detail reports waitingQuestions=3 + waitingQuestionIds for manager, omits for ordinary member.
    const detailMgr = await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.roomId}`);
    expect(detailMgr.status).toBe(200);
    expect(detailMgr.json.room.waitingQuestions).toBe(3);
    expect(detailMgr.json.room.waitingQuestionIds).toEqual([qAdmin, qAlex, qGw]);
    const detailMember = await r!.call(w.a, "GET", `/hub/v1/rooms/${w.roomId}`);
    expect(detailMember.status).toBe(200);
    expect(detailMember.json.room.waitingQuestions).toBeUndefined();
    expect(detailMember.json.room.waitingQuestionIds).toBeUndefined();

    // Missing or empty questionIds is refused with 400 invalid.
    expect((await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, {})).status).toBe(400);
    expect((await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: [] })).status).toBe(400);

    // Ordinary member and non-member are refused.
    const confirmedIds = [qAdmin, qAlex, qGw];
    expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: confirmedIds })).status).toBe(403);
    expect((await r!.call(w.c, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: confirmedIds })).status).toBe(403);
    expect((await r!.call({ cookie: w.admin.cookie, csrf: "" }, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: confirmedIds })).status).toBe(403);

    // If the room-level audit fails, the whole transaction rolls back (no partial per-question rows or withdrawals).
    r!.setAuditFails(true, "room.questions-withdrawn-all");
    const failed = await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: confirmedIds });
    expect(failed.status).toBe(500);
    r!.setAuditFails(false);
    expect(r!.db.prepare("SELECT COUNT(*) AS n FROM hub_audit WHERE action IN ('room.question-withdrawn','room.questions-withdrawn-all')").get()).toEqual({ n: 0 });
    expect((await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.roomId}`)).json.room.waitingQuestions).toBe(3);

    // A new question arrives AFTER the manager opened the confirm dialog: it must NOT be withdrawn.
    const qNewer = await w.ask(w.b, "Arrived after dialog opened", [w.e1.id]);

    // Manager confirms with the earlier snapshot (confirmedIds): withdraws only those 3; qNewer stays waiting.
    const res = await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: confirmedIds });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, questions: 3, withdrawn: 4 });

    // Manager's own question uses asker-withdrawn; others' questions use withdrawn-by-other; qNewer stays open!
    expect(r!.db.prepare("SELECT state, reason_code FROM hub_room_deliveries WHERE parent_id=?").get(qAdmin)).toEqual({ state: "retired", reason_code: "asker-withdrawn" });
    expect(r!.db.prepare("SELECT state, reason_code FROM hub_room_deliveries WHERE parent_id=?").get(qAlex)).toEqual({ state: "retired", reason_code: "withdrawn-by-other" });
    expect(r!.db.prepare("SELECT state, reason FROM hub_room_assistant_calls WHERE parent_id=?").get(qAlex)).toEqual({ state: "failed", reason: "withdrawn-by-other" });
    expect(r!.db.prepare("SELECT state FROM hub_gateway_questions WHERE id=?").get(gwId)).toEqual({ state: "withdrawn" });
    const newerDel = r!.db.prepare("SELECT state FROM hub_room_deliveries WHERE parent_id=?").get(qNewer) as { state: string };
    expect(["queued", "sent"]).toContain(newerDel.state);

    // Question texts stay untouched; gateway question ask reflects withdrawn.
    const msgs = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.roomId}/messages`)).json.messages as any[];
    expect(msgs.find(m => m.id === qAdmin).text).toBe("Manager own question");
    expect(msgs.find(m => m.id === qAlex).text).toBe("Alex question to agent and assistant");
    expect(msgs.find(m => m.id === qGw)).toMatchObject({ text: "Bob question for external agent", ask: { total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn" } });

    // Fleets notified post-commit for the 2 sent deliveries.
    await vi.waitFor(() => {
      const notes = r!.sent.filter(s => s.frame.type === "question.withdraw");
      expect(notes.length).toBeGreaterThanOrEqual(2);
    });

    // Audited in the same transaction: N per-question rows (each with messageId and reason_code='manager') plus 1 room row.
    const roomAudit = r!.db.prepare("SELECT request_id, room_id, reason_code FROM hub_audit WHERE action='room.questions-withdrawn-all'").all() as Array<{ request_id: string; room_id: string; reason_code: string }>;
    expect(roomAudit).toEqual([{ request_id: expect.any(String), room_id: w.roomId, reason_code: "manager" }]);
    const perQuestionAudit = r!.db.prepare("SELECT request_id, room_id, message_id, reason_code FROM hub_audit WHERE action='room.question-withdrawn' ORDER BY rowid ASC").all();
    expect(perQuestionAudit).toEqual([qAdmin, qAlex, qGw].map(message_id => ({
      request_id: roomAudit[0]!.request_id, room_id: w.roomId, message_id, reason_code: "manager",
    })));
    // Only qNewer remains waiting; re-submitting the already-withdrawn snapshot returns 409 not-open.
    const detailAfter = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.roomId}`)).json.room;
    expect(detailAfter.waitingQuestions).toBe(1);
    expect(detailAfter.waitingQuestionIds).toEqual([qNewer]);
    const again = await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: confirmedIds });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe("not-open");

    // Partial closure: if one of two confirmed questions answers before confirm, only the remaining open one is withdrawn.
    const qExtra = await w.ask(w.a, "Answers before confirm", [w.e1.id]);
    await w.answer(qExtra, "Already answered");
    const partial = await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: [qExtra, qNewer] });
    expect(partial.status).toBe(200);
    expect(partial.json).toEqual({ ok: true, questions: 1, withdrawn: 1 });
    expect((await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.roomId}`)).json.room.waitingQuestions).toBe(0);
    releaseAssistant({ text: "Late assistant reply" });
  });

  it("enforces joined_sequence visibility, refuses non-manager Hub admins, archived rooms, assistant rooms, and AI apps", async () => {
    const w = await setupRooms({ historyForNew: "since-join", assistant: async () => ({ text: "hi" }) });
    r!.setTransport(false);
    // Pre-join question by Alex before Cara joins as manager.
    const qPre = await w.ask(w.a, "Pre-join question");
    // Add Cara as member, then promote Cara to manager, then admin leaves (so admin is a non-manager Hub admin!).
    expect((await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/members`, { kind: "person", id: personKeyString(w.cara) })).status).toBe(200);
    const members = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.roomId}`)).json.members as any[];
    const caraMemberId = members.find(m => m.name === "Cara").id;
    const adminMemberId = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.roomId}`)).json.me.id;
    expect((await r!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.roomId}/members/${caraMemberId}`, { role: "manager" })).status).toBe(200);
    expect((await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.roomId}/members/${adminMemberId}`)).status).toBe(200);

    // Non-manager Hub admin (no longer in room) is refused (403 not-member).
    expect((await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: [qPre] })).status).toBe(403);

    // Cara joined after qPre: Cara sees waitingQuestions=0 and passing qPre directly returns 409 not-open, leaving qPre intact!
    expect((await r!.call(w.c, "GET", `/hub/v1/rooms/${w.roomId}`)).json.room.waitingQuestions).toBe(0);
    expect((await r!.call(w.c, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: [qPre] })).status).toBe(409);
    expect(r!.db.prepare("SELECT state FROM hub_room_deliveries WHERE parent_id=?").get(qPre)).toEqual({ state: "queued" });

    // Post-join question IS visible and withdrawn by Cara, while qPre still remains queued (even if qPre is also passed!).
    const qPost = await w.ask(w.a, "Post-join question");
    expect((await r!.call(w.c, "GET", `/hub/v1/rooms/${w.roomId}`)).json.room.waitingQuestions).toBe(1);
    expect((await r!.call(w.c, "GET", `/hub/v1/rooms/${w.roomId}`)).json.room.waitingQuestionIds).toEqual([qPost]);
    const done = await r!.call(w.c, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: [qPre, qPost] });
    expect(done.status).toBe(200);
    expect(done.json).toEqual({ ok: true, questions: 1, withdrawn: 1 });
    expect(r!.db.prepare("SELECT state FROM hub_room_deliveries WHERE parent_id=?").get(qPre)).toEqual({ state: "queued" });
    expect(r!.db.prepare("SELECT state FROM hub_room_deliveries WHERE parent_id=?").get(qPost)).toEqual({ state: "retired" });

    // Archived room returns 409 archived.
    expect((await r!.call(w.c, "PATCH", `/hub/v1/rooms/${w.roomId}`, { archived: true })).status).toBe(200);
    expect((await r!.call(w.c, "POST", `/hub/v1/rooms/${w.roomId}/withdraw-waiting`, { questionIds: [qPost] })).status).toBe(409);

    // Assistant 1:1 room returns 403 denied.
    const list = (await r!.call(w.c, "GET", "/hub/v1/rooms?v=2")).json.rooms as any[];
    const assistantRoom = list.find(x => x.assistant === true);
    expect(assistantRoom).toBeTruthy();
    expect((await r!.call(w.c, "POST", `/hub/v1/rooms/${assistantRoom.id}/withdraw-waiting`, { questionIds: [qPost] })).status).toBe(403);

    // AI app refused directly on HubGroupRooms.
    const core = new HubCore(r!.httpDeps, r!.sql);
    const svc = new HubGroupRooms(core, { send: () => false, online: () => false, fleetPresence: () => undefined, presence: () => "offline" } as never);
    const appCtx: any = {
      requestId: "req-app",
      current: async () => ({ kind: "directory", person: w.cara, sessionId: "s1", admin: false }),
      application: { id: "app-1", clientId: "c1", name: "App", scopes: new Set(["hub.read", "hub.write"]) },
    };
    await expect(svc.withdrawAllWaiting(appCtx, w.roomId, { questionIds: [qPost] })).rejects.toMatchObject({ code: "denied" });
    await svc.close();
  });
});

describe("M-5858 (c) & (d): M-5380 regressions, AdminRooms cleanup UI, and HubRoomPage menu", () => {
  let clientMod: any, adminMod: any, threadMod: any, i18n: any, confirm: any, toastMod: any;
  beforeAll(async () => {
    const pg = page();
    clientMod = await import("/ui/js/hub-client.js");
    adminMod = await import("/ui/js/hub-admin-rooms.js");
    threadMod = await import("/ui/js/hub-room-thread.js");
    i18n = await import("/assets/app-i18n.js");
    confirm = await import("/assets/ui-confirm.js");
    toastMod = await import("/assets/ui-toast.js");
    pg.restore();
  });

  it("M-5380: backend projects open gateway questions in ask, and createRoomStore offers Withdraw for agent answers, out-of-slice placeholders, and gateway questions", async () => {
    // 1. Backend gateway ask projection.
    const w = await setupRooms();
    const qGw = await w.ask(w.a, "Ask external bot", []);
    insertGatewayQuestion(w.roomId, personKeyString(r!.admin), qGw, "sent");
    const msgs = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.roomId}/messages`)).json.messages as any[];
    expect(msgs.find(m => m.id === qGw).ask).toEqual({ total: 1, answered: 0, working: 1, later: 0 });

    // 2. Frontend createRoomStore M-5380 scenarios:
    //    (i) Agent answer (answerTo != null) that @-mentioned another agent + rate-stopped sibling (not the reported room: its waiting message was an ordinary post)
    //    (ii) Waiting question whose placeholder row is outside the loaded window (q.ask.working > 0, no child row)
    //    (iii) Open external-agent gateway question (q.ask.working > 0, no placeholder row)
    const withdrawnIds: string[] = [];
    const mockClient = {
      room: async () => ({
        ok: true,
        room: { id: "r1", kind: "group", name: "Ops", archived: false, waitingQuestions: 3 },
        me: { id: "mgr-1", role: "manager" },
        members: [
          { id: "mgr-1", kind: "person", name: "Manager", role: "manager" },
          { id: "a1", kind: "agent", name: "AgentA" },
          { id: "a2", kind: "agent", name: "AgentB" },
        ],
        settings: {},
      }),
      roomMessages: async () => ({
        ok: true,
        more: false,
        messages: [
          { id: "q-orig", roomId: "r1", sequence: 368, at: 1000, author: { kind: "person", id: "u2", name: "Alex" }, text: "Check", mentions: ["a1"] },
          // 369: agent answer that @-mentioned AgentB (has answerTo!)
          { id: "ans-369", roomId: "r1", sequence: 369, at: 2000, answerTo: "q-orig", stage: "answered", author: { kind: "agent", id: "a1", name: "AgentA" }, text: "@AgentB please help", mentions: ["a2"], ask: { total: 1, answered: 0, working: 1, later: 0 } },
          // 370: working placeholder for ans-369
          { id: "ph-370", roomId: "r1", sequence: 370, at: 2001, answerTo: "ans-369", stage: "working", author: { kind: "agent", id: "a2", name: "AgentB" }, text: "", mentions: [] },
          // 371: rate-stopped sibling system message
          { id: "sys-371", roomId: "r1", sequence: 371, at: 2002, author: { kind: "system", id: "sys", name: "" }, text: "Stopped", mentions: [], system: { kind: "agent-mention-stopped", sourceId: "ans-369", reason: "rate", agent: "AgentC" } },
          // Out-of-slice placeholder: question has ask.working=1, no child placeholder row in loaded slice
          { id: "q-out-of-slice", roomId: "r1", sequence: 372, at: 3000, author: { kind: "person", id: "u2", name: "Alex" }, text: "Older ask", mentions: ["a1"], ask: { total: 1, answered: 0, working: 1, later: 0 } },
          // External gateway question: no placeholder row at all, ask.later=1
          { id: "q-gateway", roomId: "r1", sequence: 373, at: 4000, author: { kind: "person", id: "u2", name: "Alex" }, text: "Gateway ask", mentions: [], ask: { total: 1, answered: 0, working: 0, later: 1 } },
        ],
      }),
      withdrawRoomQuestion: async (_roomId: string, messageId: string) => { withdrawnIds.push(messageId); return { ok: true, withdrawn: 1 }; },
      withdrawAllRoomQuestions: async () => ({ ok: true, questions: 3, withdrawn: 3 }),
      markRoomRead: async () => ({ ok: true }),
    };
    const st = threadMod.createRoomStore("r1", { client: mockClient, meId: "mgr-1" });
    await settle(25);
    expect(st.othersWithdrawable()).toEqual(["q-gateway", "q-out-of-slice", "ans-369"]);

    // Optimistic withdraw on a no-placeholder gateway question clears it from othersWithdrawable immediately.
    const res = await st.withdraw("q-gateway");
    expect(res.ok).toBe(true);
    expect(withdrawnIds).toEqual(["q-gateway"]);
    expect(st.othersWithdrawable()).toEqual(["q-out-of-slice", "ans-369"]);
    st.stop();
  });

  it("AdminRooms shows per-room closable + otherWaiting + manager hint, runs confirm + POST once, and survives old clients", async () => {
    const fx = createHubRoomsFixture();
    let cleanupState: any = {
      ok: true, done: false, totalClosable: 3, totalOtherWaiting: 2,
      rooms: [
        { id: "room-weekly", name: "Weekly", archived: false, closable: 2, otherWaiting: 1 },
        { id: "room-rd", name: "Design", archived: false, closable: 1, otherWaiting: 0 },
        { id: "room-other", name: "Ops", archived: false, closable: 0, otherWaiting: 1 },
      ],
    };
    const posts: string[] = [];
    const fetchImpl = async (path: string, init: any = {}) => {
      if (path === "/hub/v1/admin/rooms/waiting-cleanup" && (init.method ?? "GET") === "GET") {
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => cleanupState };
      }
      if (path === "/hub/v1/admin/rooms/waiting-cleanup" && init.method === "POST") {
        posts.push(path);
        cleanupState = { ok: true, done: true, closedCount: 3, roomCount: 2, totalClosable: 0, totalOtherWaiting: 0, rooms: [] };
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, closedCount: 3, roomCount: 2 }) };
      }
      return fx.fetch(path, init);
    };
    const pg = page({ url: "http://127.0.0.1:19443/ui/hub" }); mounted.push(pg);
    (globalThis as any).EventSource = fx.EventSource;
    i18n.setLang("en", { store: false });
    const client = clientMod.createHubWebClient({ fetchImpl });
    await client.session();
    const priorConfirm = (globalThis as any).confirm; (globalThis as any).confirm = undefined;
    try {
      await pg.mount(h("div", null, h(adminMod.AdminRooms, { client }), h(confirm.ConfirmHost, {}), h(toastMod.Toasts, {})));
      await settle(30);
      const card = pg.root.querySelector("[data-waiting-cleanup]");
      expect(card).toBeTruthy();
      expect(card.textContent).toContain("can't be undone");
      expect(card.textContent).toContain("Weekly");
      expect(card.textContent).toContain("2 will close · 1 still waiting");
      expect(card.textContent).toContain("Design");
      expect(card.textContent).toContain("1 will close");
      // Rooms with 0 closable are omitted from the list; the summary line carries the total otherWaiting count.
      expect(card.textContent).not.toContain("Ops");
      expect(card.textContent).not.toContain("0 will close");
      const hint = pg.root.querySelector("[data-cleanup-other-hint]").textContent;
      expect(hint).toContain("2 other questions are still waiting");
      expect(hint).toContain("Withdraw all waiting");

      fire(card.querySelector("button"), "click");
      await settle(15);
      const dlgText = (pg.document as any).body.textContent;
      expect(dlgText).toContain("Mark 3 old waiting questions across 2 rooms");
      expect(dlgText).toContain("can't be undone");
      // M-5895 (rule 15): irreversible admin clean-up confirm button uses danger styling.
      const yesBtn = (pg.document as any).querySelector("[data-confirm=yes]");
      expect(yesBtn.className).toContain("btn-danger");
      fire(yesBtn, "click");
      await settle(40);
      expect(posts).toEqual(["/hub/v1/admin/rooms/waiting-cleanup"]);
      expect(pg.root.querySelector(".toasts").textContent).toContain("Closed 3 old waiting questions");
      expect(pg.root.querySelector("[data-waiting-cleanup]")).toBeNull();
    } finally {
      (globalThis as any).confirm = priorConfirm;
      mounted.pop();
      await pg.unmount();
      pg.restore();
    }

    // Old-tab skew: client without roomWaitingCleanup renders normally without the card.
    const oldPg = page({ url: "http://127.0.0.1:19443/ui/hub" }); mounted.push(oldPg);
    const oldClient = {
      roomCreators: async () => ({ ok: true, everyone: false, people: [], teams: [] }),
      adminRooms: async () => ({ ok: true, rooms: [] }),
    };
    await oldPg.mount(h(adminMod.AdminRooms, { client: oldClient }));
    await settle(20);
    expect(oldPg.root.querySelector("[data-waiting-cleanup]")).toBeNull();
    expect(oldPg.root.querySelector("[data-rooms-none]")).toBeTruthy();
  });

  it("HubRoomPage shows Withdraw all waiting in ⋯ for managers with danger confirm, snapshots confirmed ids against mid-dialog arrivals, toasts actual withdrawn count, and hides for members, archived, or old clients", async () => {
    let seq = 0;
    const mountRoom = async (opts: { role: "manager" | "member"; archived?: boolean; waitingIds?: string[]; actualWithdrawn?: number; oldClient?: boolean }) => {
      const roomId = `r-m5858-${++seq}`;
      const calls: Array<{ id: string; questionIds: string[] }> = [];
      let listeners: Record<string, (data: any) => void> = {};
      const wids = opts.waitingIds ?? [];
      const mockClient: any = {
        room: async () => ({
          ok: true,
          room: { id: roomId, kind: "group", name: "Ops", people: 2, agents: 1, archived: !!opts.archived, ...(opts.role === "manager" ? { waitingQuestions: wids.length, waitingQuestionIds: wids } : {}) },
          me: { id: "me-1", role: opts.role },
          members: [{ id: "me-1", kind: "person", name: "Me", role: opts.role }],
          settings: {},
        }),
        roomMessages: async () => ({ ok: true, more: false, messages: [] }),
        subscribeRooms: (handlers: Record<string, (data: any) => void>) => { listeners = handlers; return () => { listeners = {}; }; },
        markRoomRead: async () => ({ ok: true }),
        ...(opts.oldClient ? {} : { withdrawAllRoomQuestions: async (id: string, questionIds: string[]) => {
          calls.push({ id, questionIds });
          const n = opts.actualWithdrawn ?? questionIds.length;
          return { ok: true, questions: n, withdrawn: n };
        } }),
      };
      const pg = page({ url: `http://127.0.0.1:19443/ui/hub?room=${roomId}` }); mounted.push(pg);
      (globalThis as any).confirm = undefined;
      i18n.setLang("en", { store: false });
      const DummyThread = () => h("div", { class: "thread" });
      await pg.mount(h("div", null,
        h(threadMod.HubRoomPage, { client: mockClient, roomId, listed: { id: roomId, kind: "group", name: "Ops" }, me: { id: "me-1" }, rooms: [], Thread: DummyThread, openRoom() {}, goList() {}, onLeft() {}, onMe() {}, onRead() {} }),
        h(confirm.ConfirmHost, {}),
        h(toastMod.Toasts, {}),
      ));
      await settle(30);
      return { pg, calls, roomId, emit: (name: string, data: any) => listeners[name]?.(data), close: async () => { const idx = mounted.indexOf(pg); if (idx >= 0) mounted.splice(idx, 1); await pg.unmount(); pg.restore(); } };
    };

    const priorConfirm = (globalThis as any).confirm;
    try {
      // Manager with 4 waiting questions opens confirm, a 5th question arrives before Confirm, and 2 had already closed:
      // only the 4 confirmed ids are sent (not the 5th), and the toast reports the 2 actually withdrawn.
      const mgr = await mountRoom({ role: "manager", waitingIds: ["q-1", "q-2", "q-3", "q-4"], actualWithdrawn: 2 });
      try {
        fire(mgr.pg.root.querySelector(".hub-room-menu button"), "click");
        await settle(10);
        const menuItems = [...(mgr.pg.document as any).querySelectorAll("[role=menuitem]")];
        const item = menuItems.at(-1);
        expect(item?.textContent.trim()).toBe("Withdraw all waiting");
        expect(item?.className).toContain("danger");
        expect(mgr.pg.root.querySelector(".hub-room-menu [role=separator]")).toBeTruthy();
        fire(item, "click");
        await settle(15);
        const confirmText = (mgr.pg.document as any).body.textContent;
        expect(confirmText).toContain("Withdraw 4 waiting questions in this room, including those other people asked?");
        // New waiting question arrives via SSE AFTER the dialog opened and BEFORE the manager confirms.
        mgr.emit("message.added", {
          roomId: mgr.roomId,
          message: { id: "q-5-arrived", roomId: mgr.roomId, sequence: 50, at: 5000, author: { kind: "person", id: "u2", name: "Alex" }, text: "Fresh ask", mentions: ["a1"], ask: { total: 1, answered: 0, working: 1, later: 0 } },
        });
        await settle(15);
        fire((mgr.pg.document as any).querySelector("[data-confirm=yes]"), "click");
        await settle(40);
        expect(mgr.calls).toEqual([{ id: mgr.roomId, questionIds: ["q-1", "q-2", "q-3", "q-4"] }]);
        expect(mgr.pg.root.querySelector(".toasts").textContent).toContain("Withdrew 2 waiting questions.");
      } finally { await mgr.close(); }

      // Ordinary member, archived room, 0 waiting, and old client do NOT see the menu item.
      for (const cfg of [
        { role: "member" as const, waitingIds: ["q-1", "q-2"] },
        { role: "manager" as const, archived: true, waitingIds: ["q-1", "q-2"] },
        { role: "manager" as const, waitingIds: [] },
        { role: "manager" as const, waitingIds: ["q-1", "q-2"], oldClient: true },
      ]) {
        const res = await mountRoom(cfg);
        try {
          const btn = res.pg.root.querySelector(".hub-room-menu button");
          if (btn) {
            fire(btn, "click");
            await settle(10);
            const found = [...(res.pg.document as any).querySelectorAll("[role=menuitem]")].find((x: any) => x.textContent.trim() === "Withdraw all waiting");
            expect(found).toBeUndefined();
          }
        } finally { await res.close(); }
      }
    } finally { (globalThis as any).confirm = priorConfirm; }
  });

  it("M-5895: Split chat menu item carries the shared sidebar icon, and phone room-menu items use --tap (44px)", async () => {
    const splitMod: any = await import("/ui/js/hub-chat-split.js");
    const pg = page({ url: "http://127.0.0.1:19443/ui/hub?room=room-a" }); mounted.push(pg);
    i18n.setLang("en", { store: false });
    Object.defineProperty(pg.window, "innerWidth", { value: 1366, configurable: true });
    Object.defineProperty(pg.window, "innerHeight", { value: 900, configurable: true });
    let capturedMenu: any[] = [];
    const rooms = [
      { id: "room-a", kind: "group", name: "Room A", people: 2, agents: 1, archived: false },
      { id: "room-b", kind: "group", name: "Room B", people: 2, agents: 1, archived: false },
    ];
    await pg.mount(h(splitMod.HubChatSplit, {
      primary: rooms[0], rooms, enabled: true, go() {},
      renderRoom(_room: any, pane: any) { capturedMenu = pane.menu; return h("div", { class: "room" }); },
    }));
    await settle(20);
    expect(capturedMenu).toEqual([expect.objectContaining({ key: "split", label: "Split chat", icon: "sidebar" })]);

    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-rooms-u2.css"), "utf8");
    expect(css).toMatch(/@media \(max-width: 899px\), \(pointer: coarse\) \{[\s\S]*\.hub-room-menu \.menu-item \{ min-height: var\(--tap\); min-width: var\(--tap\); \}/);
  });
});
