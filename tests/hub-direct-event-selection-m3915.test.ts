import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubRoomsService } from "../src/hub/rooms.js";
import { HubPolicyService } from "../src/hub/policy.js";
import { HubSessions } from "../src/hub/sessions.js";
import { buttonsDigest } from "../src/hub/buttons-model.js";
import { messageContentDigest, personKeyString } from "../src/hub/identity.js";
import type { HubAnswerButtons, HubAttachmentRef } from "../src/hub/types.js";
import { directMessages } from "../src/hub/rooms/direct-view.js";
let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
async function world(rich = false, askerIsOwner = false) {
  r = await s3bRig(rich ? { attachments: true, realAudit: true } : undefined); const owner = r.addPerson("owner", "Owner"); r.addPerson("alex", "Alex"); r.addPerson("other", "Other");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  if (rich) for (const feature of ["attachments-v1", "buttons-v1", "direct-posts-v1", "welcome-caps-v1", "room-ask-v1", "room-post-v1"]) (link.features as Set<string>).add(feature);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Synthetic", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("owner"), a = askerIsOwner ? o : await r.signIn("alex"), other = await r.signIn("other");
  const grant = await r.call(o, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login: askerIsOwner ? "owner" : "alex", days: 7 });
  expect(grant.status).toBe(200);
  const opened = await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.json.grant.id }); expect(opened.status).toBe(200);
  const roomId = opened.json.room.id, core = new HubCore(r.httpDeps, r.sql), sessions = new HubSessions(core), service = new HubRoomsService(core, new HubPolicyService(core));
  const context = (cookie: string) => sessions.context({ headers: { cookie } } as IncomingMessage);
  const ctx = context(a.cookie), session = sessions.session(ctx.token)!;
  const ask = async (text: string) => { const out = await r!.call(a, "POST", `/hub/v1/rooms/${roomId}/messages`, { text, idempotencyKey: randomUUID() }); expect(out.status).toBe(200); return out.json.id as string; };
  const answer = async (id: string, text: string, buttons?: HubAnswerButtons, attachments?: HubAttachmentRef[]) => {
    const answerId = randomUUID(), contentDigest = messageContentDigest("answer", text, { ...(buttons ? { buttonsDigest: buttonsDigest(buttons) } : {}), attachments });
    const auth = await r!.http.receive(r!.frame("authorize.request", { messageId: id, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest } }, link) as never, link) as any;
    expect(auth.payload.ok).toBe(true);
    await r!.http.receive(r!.frame("answer", { messageId: id, answerId, text, contentDigest, ...(buttons ? { buttons } : {}), ...(attachments ? { attachments } : {}), releaseLease: auth.payload.lease }, link) as never, link);
  };
  return { o, a, other, link, grant: grant.json.grant, roomId, service, ctx, key: session.sessionId, context, ask, answer };
}
it("selects one direct event row and preserves every existing entry/message projection", async () => {
  const w = await world(); const queued = await w.ask("queued"), answered = await w.ask("answered"); await w.answer(answered, "exact final");
  const failed = await w.ask("declined"), expired = await w.ask("expired question"); await w.answer(expired, "retained answer");
  r!.db.prepare("UPDATE hub_messages SET stage='failed',reason_code='owner-declined' WHERE id=?").run(failed);
  const ref = (r!.db.prepare("SELECT question_ref FROM hub_messages WHERE id=?").get(expired) as { question_ref: string }).question_ref; r!.contents.delete(ref);
  const page = await w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100 });
  const messages = directMessages(page.room, page.entries, "Session-specific name"); expect(messages.length).toBeGreaterThanOrEqual(7);
  let checked = 0;
  for (const expected of messages) {
    const exact = await w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100, messageId: expected.id });
    expect(exact.entries.map(e => e.messageId)).toEqual([expected.id.replace(/:answer$/, "")]);
    expect(exact.entries[0]).toEqual(page.entries.find(e => e.messageId === expected.id.replace(/:answer$/, "")));
    expect(directMessages(exact.room, exact.entries, "Session-specific name").find(m => m.id === expected.id)).toEqual(expected); checked++;
  }
  expect(checked).toBe(messages.length); expect(new Set([queued, answered, failed, expired]).size).toBe(4);
});
it("does not disclose another room or another asker through an exact ID", async () => {
  const w = await world(), id = await w.ask("private");
  const grant = await r!.call(w.o, "POST", "/hub/v1/grants", { exposureId: w.grant.exposureId, exposureRevision: 1, login: "other", days: 7 });
  const otherRoom = await r!.call(w.other, "POST", "/hub/v1/rooms", { exposureId: w.grant.exposureId, grantId: grant.json.grant.id });
  expect(otherRoom.status).toBe(200);
  const otherMessage = await r!.call(w.other, "POST", `/hub/v1/rooms/${otherRoom.json.room.id}/messages`, { text: "another room", idempotencyKey: randomUUID() });
  expect(otherMessage.status).toBe(200);
  const scoped = await w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100, messageId: otherMessage.json.id }); expect(scoped.entries).toEqual([]);
  const none = await w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100, messageId: randomUUID() }); expect(none.entries).toEqual([]);
  await expect(w.service.readPage(w.context(w.other.cookie), w.roomId, 0, "other-session", { before: null, limit: 100, messageId: id })).rejects.toMatchObject({ code: "not-found" });
});
it("selects a visible old message outside the newest page without broadening room access", async () => {
  const w = await world(), id = await w.ask("visible old question");
  const old = r!.db.prepare("SELECT * FROM hub_messages WHERE id=?").get(id) as Record<string, unknown>;
  const columns = Object.keys(old); expect(columns.every(c => /^[a-z_]+$/.test(c))).toBe(true);
  const insert = r!.db.prepare(`INSERT INTO hub_messages(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`);
  for (let i = 0; i < 105; i++) { const copy = { ...old, id: randomUUID(), idempotency_key: randomUUID(), sequence: i + 2 }; insert.run(...columns.map(c => copy[c as keyof typeof copy])); }
  const newest = await w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100 });
  expect(newest.entries).toHaveLength(100); expect(newest.entries.some(e => e.messageId === id)).toBe(false);
  const exact = await w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100, messageId: id });
  expect(exact.entries.map(e => e.messageId)).toEqual([id]); expect(directMessages(exact.room, exact.entries, "Alex")[0]).toMatchObject({ id, text: "visible old question" });
});
it("retains fresh grant refusal on exact selection", async () => {
  const w = await world(), id = await w.ask("private");
  expect((await r!.call(w.o, "DELETE", `/hub/v1/grants/${w.grant.id}?revision=1`)).status).toBe(200);
  await expect(w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100, messageId: id })).rejects.toBeDefined();
});

it("keeps files, buttons, generated poll results and standalone agent posts identical to the shared page", async () => {
  const w = await world(true);
  const upload = await fetch(`${r!.base}/hub/v1/rooms/${w.roomId}/files`, { method: "POST", body: "question file", headers: { Origin: "https://hub.example.test", Cookie: w.a.cookie, "X-AgEnD-Hub-CSRF": w.a.csrf, "X-File-Name": "question.txt" } });
  expect(upload.status).toBe(200); const uploaded = await upload.json() as any;
  const asked = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.roomId}/messages`, { text: "with files", files: [uploaded.file.id], idempotencyKey: randomUUID() }); expect(asked.status).toBe(200);
  const bytes = Buffer.from("answer file"), id = randomUUID(), sha256 = createHash("sha256").update(bytes).digest("hex"), file = { id, name: "answer.txt", size: bytes.length, mime: "text/plain", sha256 };
  await r!.http.receive(r!.frame("attachment.put", { id, offset: 0, total: bytes.length, sha256, data: bytes.toString("base64") }, w.link) as never, w.link);
  await w.answer(asked.json.id, "file answer", undefined, [file]);
  const pollQuestion = await w.ask("poll question"), buttons: HubAnswerButtons = { id: randomUUID().replaceAll("-", ""), labels: ["Yes", "No"], values: ["yes", "no"], poll: { seconds: 10, multi: false, reveal: "close", showVoters: true, question: "Pick" } };
  await w.answer(pollQuestion, "Choose", buttons);
  const voted = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.roomId}/buttons`, { setId: buttons.id, idempotencyKey: randomUUID(), options: [1] }); expect(voted.status).toBe(200);
  const posted = await r!.http.receive(r!.frame("room.post", { exposureId: w.grant.exposureId, room: w.roomId, text: "standalone", direct: true, idempotencyKey: randomUUID() }, w.link) as never, w.link) as any; expect(posted.payload.ok).toBe(true);
  const page = await w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100 });
  expect(page.entries.some(e => e.questionFiles?.length && e.answerFiles?.length)).toBe(true);
  expect(page.entries.some(e => e.buttons)).toBe(true); expect(page.entries.some(e => e.pollResult)).toBe(true); expect(page.entries.some(e => e.ownPost)).toBe(true);
  for (const expected of page.entries) {
    const exact = await w.service.readPage(w.ctx, w.roomId, 0, w.key, { before: null, limit: 100, messageId: expected.messageId });
    expect(exact.entries).toEqual([expected]);
    expect(directMessages(exact.room, exact.entries, "Alex")).toEqual(directMessages(page.room, [expected], "Alex"));
  }
});

it("M3977 real direct answer retains three stored buttons in the current view and clicks back exactly once", async () => {
  const w = await world(true), id = await w.ask("Choose a synthetic result");
  const buttons: HubAnswerButtons = { id: randomUUID().replaceAll("-", ""), labels: ["Keep", "Revise", "Stop"], values: ["Keep", "Revise", "Stop"] };
  await w.answer(id, "Pick the next step", buttons);
  expect(r!.db.prepare("SELECT count(*) n FROM hub_answer_buttons WHERE message_id=?").get(id)).toEqual({n:1});
  const page = await r!.call(w.a,"GET",`/hub/v1/rooms/${w.roomId}/messages`);
  expect(page.status).toBe(200);
  expect(page.json.entries.find((e:any)=>e.messageId===id).buttons).toMatchObject({id:buttons.id,labels:buttons.labels,state:"open"});
  expect(page.json.messages.find((m:any)=>m.id===`${id}:answer`).buttons).toMatchObject({id:buttons.id,labels:buttons.labels,state:"open"});
  expect(page.json.messages.find((m:any)=>m.id===`${id}:answer`).buttons.asker.id).toBe(personKeyString(await w.ctx.requirePerson()));
  const input={setId:buttons.id,index:1,idempotencyKey:randomUUID()};
  const clicked=await r!.call(w.a,"POST",`/hub/v1/rooms/${w.roomId}/buttons`,input);expect(clicked.status).toBe(200);
  const replay=await r!.call(w.a,"POST",`/hub/v1/rooms/${w.roomId}/buttons`,input);expect(replay.status).toBe(200);expect(replay.json.receipt.messageId).toBe(clicked.json.receipt.messageId);
  const row=r!.db.prepare("SELECT question_ref FROM hub_messages WHERE id=?").get(clicked.json.receipt.messageId) as {question_ref:string};
  expect(r!.httpDeps.content.get(row.question_ref)?.question).toBe("[button] Revise");
  const deliveryText=()=>r!.sent.filter(({frame})=>frame.type==="question"&&frame.payload.identity.messageId===clicked.json.receipt.messageId).map(({frame})=>frame.type==="question"?frame.payload.text:"");
  for(let i=0;i<100&&!deliveryText().length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  expect(deliveryText()).toEqual(["[button] Revise"]);
  const refreshed=await r!.call(w.a,"GET",`/hub/v1/rooms/${w.roomId}/messages`);
  expect(refreshed.json.messages.find((m:any)=>m.id===`${id}:answer`).buttons).toMatchObject({state:"chosen",chosen:1});
});

it("deleting an answered question erases the answer and its buttons", async () => {
  const w = await world(true);
  const id = await w.ask("Question to erase");
  const buttons: HubAnswerButtons = { id: randomUUID().replaceAll("-", ""), labels: ["Erase this choice"], values: ["choice"] };
  await w.answer(id, "Answer to erase", buttons);
  const rig = r!;
  const messages = `/hub/v1/rooms/${w.roomId}/messages`;
  const visible = await rig.call(w.a, "GET", messages);
  expect(visible.json.messages).toContainEqual(expect.objectContaining({ id: id + ":answer", text: "Answer to erase", buttons: expect.objectContaining({ id: buttons.id }) }));
  const clicked = await rig.call(w.a, "POST", `/hub/v1/rooms/${w.roomId}/buttons`, { setId: buttons.id, index: 0, idempotencyKey: randomUUID() });
  expect(clicked.status).toBe(200);
  const selection = clicked.json.receipt.messageId;
  const refs = rig.db.prepare("SELECT question_ref,answer_ref FROM hub_messages WHERE id=?").get(id) as { question_ref: string; answer_ref: string };
  const removed = await rig.call(w.a, "DELETE", `${messages}/${id}`);
  expect(removed.status).toBe(200);
  expect(removed.json).toMatchObject({ clearedAnswer: true, related: selection });
  const history = await rig.call(w.a, "GET", messages);
  expect(history.json.messages).toContainEqual(expect.objectContaining({ id, removed: "author", deletedQuestionAndAnswer: true, text: "" }));
  expect(history.json.messages).toContainEqual(expect.objectContaining({ id: selection, removed: "with-question", text: "" }));
  expect(JSON.stringify(history.json)).not.toMatch(/Question to erase|Answer to erase|Erase this choice/);
  for (const ref of Object.values(refs)) expect(rig.auditStore?.content.get(ref)).toBeUndefined();
  expect(rig.db.prepare("SELECT 1 FROM hub_answer_buttons WHERE id=?").get(buttons.id)).toBeUndefined();
});


it("keeps an answer that arrived after the asker deleted a running question", async () => {
  const w = await world(true);
  const id = await w.ask("Already started");
  const rig = r!;
  const permit = await rig.http.receive(rig.frame("authorize.request", {
    messageId: id, operationId: randomUUID(), exposureRevision: 1, phase: "begin",
  }, w.link) as never, w.link);
  expect(permit).toMatchObject({ payload: { ok: true } });
  const messages = `/hub/v1/rooms/${w.roomId}/messages`;
  const removed = await rig.call(w.a, "DELETE", `${messages}/${id}`);
  expect(removed.status).toBe(200);
  expect(removed.json.clearedAnswer).toBe(false);
  await w.answer(id, "Late but expected answer");
  const history = await rig.call(w.a, "GET", messages);
  expect(history.json.messages).toContainEqual(expect.objectContaining({ id: id + ":answer", text: "Late but expected answer", replyTo: id }));
  const deletedQuestion = history.json.messages.find((message: {id:string}) => message.id === id);
  expect(deletedQuestion).toMatchObject({ id, removed: "author", text: "" });
  expect(deletedQuestion).not.toHaveProperty("deletedQuestionAndAnswer");
  const repeated = await rig.call(w.a, "DELETE", `${messages}/${id}`);
  expect(repeated.json.clearedAnswer).toBe(true);
  const finalHistory = await rig.call(w.a, "GET", messages);
  expect(finalHistory.json.messages).toContainEqual(expect.objectContaining({ id, removed: "author", deletedQuestionAndAnswer: true }));
  expect(JSON.stringify(finalHistory.json)).not.toContain("Late but expected answer");
});


it("rolls back direct deletion if its session ends at commit", async () => {
  const w = await world(true);
  const id = await w.ask("Must survive");
  let checks = 0;
  await expect(w.service.deleteOwnQuestion({ ...w.ctx, isCurrent: () => ++checks < 2 }, w.roomId, id)).rejects.toMatchObject({ code: "revoked" });
  const page = await r!.call(w.a, "GET", `/hub/v1/rooms/${w.roomId}/messages`);
  expect(page.json.messages).toContainEqual(expect.objectContaining({ id, text: "Must survive" }));
  expect(r!.db.prepare("SELECT 1 FROM hub_audit WHERE action='question.deleted'").get()).toBeUndefined();
});

it("acknowledges a delayed member receipt without reviving a withdrawn question", async () => {
  const w = await world(true);
  const rig = r!;
  const id = await w.ask("Withdraw this");
  const messages = `/hub/v1/rooms/${w.roomId}/messages`;
  const { content_digest } = rig.db.prepare("SELECT content_digest FROM hub_messages WHERE id=?").get(id) as { content_digest: string };
  expect((await rig.call(w.a, "DELETE", `${messages}/${id}`)).status).toBe(200);
  const receipt = { messageId: id, contentDigest: content_digest, stage: "delivered", sequence: 1, at: Date.now() };
  await expect(rig.http.receive(rig.frame("receipt", receipt, w.link) as never, w.link))
    .resolves.toMatchObject({ type: "receipt", payload: receipt });
  expect(rig.db.prepare("SELECT stage,reason_code FROM hub_messages WHERE id=?").get(id))
    .toEqual({ stage: "cancelled", reason_code: "author-deleted" });
});

it("erases only the owner's direct answer, and keeps the ask and its file", async () => {
  const w = await world(true), rig = r!;
  const path = `/hub/v1/rooms/${w.roomId}`;
  const upload = await fetch(rig.base + path + "/files", { method: "POST", body: "question file", headers: {
    Origin: "https://hub.example.test", Cookie: w.a.cookie, "X-AgEnD-Hub-CSRF": w.a.csrf, "X-File-Name": "question.txt",
  } });
  expect(upload.status).toBe(200);
  const { file: questionFile } = await upload.json() as { file: { id: string } };
  const asked = await rig.call(w.a, "POST", path + "/messages", { text: "Question remains", files: [questionFile.id], idempotencyKey: randomUUID() });
  expect(asked.status).toBe(200);
  const id = asked.json.id, bytes = Buffer.from("erased answer file"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = { id: randomUUID(), name: "answer.txt", size: bytes.length, mime: "text/plain", sha256 };
  await rig.http.receive(rig.frame("attachment.put", { id: file.id, offset: 0, total: bytes.length, sha256, data: bytes.toString("base64") }, w.link) as never, w.link);
  const buttons: HubAnswerButtons = {
    id: randomUUID().replaceAll("-", ""), labels: ["Yes", "No"],
    poll: { seconds: 60, multi: true, reveal: "close", showVoters: true, question: "Pick" },
  };
  await w.answer(id, "Answer to erase", buttons, [file]);
  for (const options of [[0], [1]]) {
    expect((await rig.call(w.a, "POST", path + "/buttons", {
      setId: buttons.id, options, idempotencyKey: randomUUID(),
    })).status).toBe(200);
  }
  const refs = rig.db.prepare("SELECT question_ref, answer_ref FROM hub_messages WHERE id=?")
    .get(id) as { question_ref: string; answer_ref: string };
  const ballots = rig.db.prepare("SELECT content_ref FROM hub_audit WHERE message_id=? AND action='poll.voted' ORDER BY rowid")
    .all(id) as { content_ref: string }[];
  expect(ballots).toHaveLength(2);
  expect(ballots[0]!.content_ref).not.toBe(ballots[1]!.content_ref);
  const erasedRefs = [refs.answer_ref, ...ballots.map(row => row.content_ref)];
  const stored = rig.db.prepare("SELECT ref FROM hub_audit_content WHERE ref=?");
  for (const ref of [refs.question_ref, ...erasedRefs]) expect(stored.get(ref)).toEqual({ ref });
  const target = `/hub/v1/agent-messages/${id}`;
  const withoutCsrf = await fetch(rig.base + target, {
    method: "DELETE", headers: { Origin: "https://hub.example.test", Cookie: w.o.cookie },
  });
  expect(withoutCsrf.status).toBe(403);
  expect(await withoutCsrf.json()).toMatchObject({ code: "csrf" });
  expect((await rig.call(w.other, "GET", "/hub/v1/agent-messages")).json.messages).toEqual([]);
  expect((await rig.call(w.other, "DELETE", target)).status).toBe(404);
  expect((await rig.call(w.o, "GET", path + "/messages")).status).toBe(404);
  const list = (await rig.call(w.o, "GET", "/hub/v1/agent-messages")).json;
  expect(list.messages).toContainEqual(expect.objectContaining({
    id, kind: "answer", recipient: "Alex", conversationKey: expect.any(String), preview: { kind: "unavailable" },
  }));
  expect((await rig.call(w.o, "GET", target)).json.message).toMatchObject({ preview: { kind: "unavailable" } });
  expect(JSON.stringify(list)).not.toMatch(/Question remains|Answer to erase/);
  expect((await rig.call(w.o, "DELETE", target)).status).toBe(200);
  expect((await rig.call(w.o, "DELETE", target)).status).toBe(200);
  for (const ref of erasedRefs) expect(stored.get(ref)).toBeUndefined();
  expect(stored.get(refs.question_ref)).toEqual({ ref: refs.question_ref });
  const history = (await rig.call(w.a, "GET", path + "/messages")).json;
  expect(history.messages).toContainEqual(expect.objectContaining({ id, text: "Question remains", files: [expect.objectContaining({ id: questionFile.id })] }));
  expect(history.messages).toContainEqual(expect.objectContaining({ id: id + ":answer", text: "", removed: "owner" }));
  expect(JSON.stringify(history)).not.toContain("Answer to erase");
  expect(rig.db.prepare("SELECT id FROM hub_attachments ORDER BY id").all()).toEqual([{ id: questionFile.id }]);
  expect(rig.db.prepare("SELECT reason_code,content_ref FROM hub_audit WHERE action='answer.deleted'").all()).toEqual([{ reason_code: "owner", content_ref: null }]);
});

it("previews only readable direct text and refreshes the preview after the grant ends", async () => {
  const w = await world(true, true), rig = r!;
  const id = await w.ask("Question content is not the preview");
  const text = "日".repeat(170);
  await w.answer(id, ["---", ">", "```markdown", "> # " + text, "Other content"].join("\n"));
  const target = `/hub/v1/agent-messages/${id}`;
  const page = await rig.call(w.o, "GET", "/hub/v1/agent-messages");
  expect(page.json.messages).toContainEqual(expect.objectContaining({
    id, conversationKey: expect.any(String), preview: { kind: "text", text: text.slice(0, 160) },
  }));
  expect(JSON.stringify(page.json)).not.toMatch(/Question content|Other content|roomId|questionAt/);
  expect((await rig.call(w.o, "GET", target)).json.message.preview).toEqual({ kind: "text", text: text.slice(0, 160) });
  expect((await rig.call(w.other, "GET", target)).status).toBe(404);

  rig.db.prepare("UPDATE hub_grants SET expires_at=? WHERE id=?").run(Date.now() - 1, w.grant.id);
  const refreshed = await rig.call(w.o, "GET", target);
  expect(refreshed.json.message).toMatchObject({ preview: { kind: "unavailable" } });
  expect(refreshed.json.message).not.toHaveProperty("questionAt");
  expect(JSON.stringify(refreshed.json)).not.toContain(text.slice(0, 160));
  expect((await rig.call(w.o, "DELETE", target)).status).toBe(200);
});

it("returns the exact older owned message preview even when a newer answer is available", async () => {
  const w = await world(true, true), rig = r!;
  const older = await w.ask("Earlier question");
  await w.answer(older, "Earlier answer text");
  const newer = await w.ask("Later question");
  const newerText = "Later answer text";
  await w.answer(newer, newerText);

  const newerAt = rig.db.prepare("SELECT answered_at FROM hub_messages WHERE id=?").pluck().get(newer) as number;
  const olderAt = newerAt - 1000;
  rig.db.prepare("UPDATE hub_messages SET answered_at=? WHERE id=?").run(olderAt, older);
  const list = await rig.call(w.o, "GET", "/hub/v1/agent-messages");
  expect(list.json.messages.map((row: { id: string }) => row.id)).toEqual([newer, older]);

  const latest = await rig.call(w.o, "GET", `/hub/v1/agent-messages/${older}`);
  expect(latest.status).toBe(200);
  expect(latest.json.message).toMatchObject({
    id: older, at: olderAt, preview: { kind: "text", text: "Earlier answer text" },
  });
  expect(JSON.stringify(latest.json)).not.toContain(newerText);
});

it("does not disclose direct content when the read grant is revoked during preview preparation", async () => {
  const w = await world(true, true), rig = r!;
  const id = await w.ask("Question");
  await w.answer(id, "Protected after the await");
  const authorize = HubCore.prototype.exposureGrant;
  const spy = vi.spyOn(HubCore.prototype, "exposureGrant").mockImplementation(async function (this: HubCore, ...args) {
    const result = await authorize.apply(this, args);
    rig.db.prepare("UPDATE hub_grants SET state='revoked' WHERE id=?").run(w.grant.id);
    return result;
  });
  try {
    const latest = await rig.call(w.o, "GET", `/hub/v1/agent-messages/${id}`);
    expect(latest.json.message.preview).toEqual({ kind: "unavailable" });
    expect(latest.json.message).not.toHaveProperty("questionAt");
    expect(JSON.stringify(latest.json)).not.toContain("Protected after the await");
  } finally { spy.mockRestore(); }
});

it("distinguishes attachment-only from removed text for a direct reader", async () => {
  const w = await world(true, true), rig = r!;
  const id = await w.ask("Question text stays private");
  const bytes = Buffer.from("fixture answer file"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = { id: randomUUID(), name: "answer.txt", size: bytes.length, mime: "text/plain", sha256 };
  await rig.http.receive(rig.frame("attachment.put", { id: file.id, offset: 0, total: bytes.length, sha256, data: bytes.toString("base64") }, w.link) as never, w.link);
  await w.answer(id, "", undefined, [file]);
  const target = `/hub/v1/agent-messages/${id}`;
  const before = rig.db.prepare("SELECT created_at,answer_ref FROM hub_messages WHERE id=?").get(id) as { created_at: number; answer_ref: string };
  const attachment = await rig.call(w.o, "GET", target);
  expect(attachment.json.message).toMatchObject({ preview: { kind: "attachment" }, questionAt: before.created_at });
  expect(JSON.stringify(attachment.json)).not.toMatch(/answer.txt|Question text stays private/);
  rig.httpDeps.uow.atomic(tx => rig.auditStore!.content.removeContent(tx, [before.answer_ref]));
  const expired = await rig.call(w.o, "GET", target);
  expect(expired.json.message).toMatchObject({ preview: { kind: "removed" }, questionAt: before.created_at });
});

it("refuses an app and rolls back direct owner deletion if the session ends at commit", async () => {
  const w = await world(true), rig = r!;
  const id = await w.ask("Question remains");
  await w.answer(id, "Still stored");
  const owner = w.context(w.o.cookie);
  const app = { ...owner, application: { id: randomUUID(), name: "Fixture app" } };
  await expect(w.service.ownedMessages(app, null)).rejects.toMatchObject({ code: "denied" });
  await expect(w.service.deleteOwnedMessage(app, id)).rejects.toMatchObject({ code: "denied" });
  let checks = 0;
  await expect(w.service.deleteOwnedMessage({ ...owner, isCurrent: () => ++checks === 1 }, id))
    .rejects.toMatchObject({ code: "revoked" });
  const before = rig.db.prepare("SELECT answer_ref, answer_deleted_at FROM hub_messages WHERE id=?").get(id) as
    { answer_ref: string; answer_deleted_at: number | null };
  expect(before.answer_deleted_at).toBeNull();
  expect(rig.auditStore!.content.get(before.answer_ref)).toMatchObject({ answer: "Still stored" });
  expect(rig.db.prepare("SELECT 1 FROM hub_audit WHERE message_id=? AND action='answer.deleted'").get(id)).toBeUndefined();
  expect((await rig.call(w.o, "DELETE", `/hub/v1/agent-messages/${id}`)).status).toBe(200);
});

it("allows the owner at delivery and the current owner to delete their agent's direct posts", async () => {
  const w = await world(true), rig = r!;
  async function post(text: string) {
    const result = await rig.http.receive(rig.frame("room.post", { exposureId: w.grant.exposureId, room: w.roomId,
      text, direct: true, idempotencyKey: randomUUID() }, w.link) as never, w.link) as any;
    expect(result.payload.ok).toBe(true);
    return (rig.db.prepare("SELECT id FROM hub_direct_posts ORDER BY sequence DESC LIMIT 1").get() as { id: string }).id;
  }
  await w.ask("Open the conversation");
  const former = await post("First private text"), current = await post("Second private text");
  const grouped = (await rig.call(w.o, "GET", "/hub/v1/agent-messages")).json.messages;
  const [latest, earlier] = grouped.filter((row: { id: string }) => row.id === current || row.id === former);
  const older = await rig.call(w.o, "GET", `/hub/v1/agent-messages?at=${latest.at}&id=${latest.id}`);
  const first = older.json.messages.find((row: { id: string }) => row.id === earlier.id);
  const confirmation = await rig.call(w.o, "GET", `/hub/v1/agent-messages/${former}`);
  expect(first.conversationKey).toEqual(expect.any(String));
  expect(first.conversationKey).toBe(latest.conversationKey);
  expect(confirmation.json.message.conversationKey).toBe(first.conversationKey);
  expect(JSON.stringify(grouped)).not.toContain(w.roomId);
  const newOwner = rig.addPerson("new-owner", "New owner"), browser = await rig.signIn("new-owner");
  rig.db.prepare("UPDATE hub_exposures SET owner=? WHERE id=?").run(personKeyString(newOwner), w.grant.exposureId);
  for (const [viewer, id] of [[w.o, former], [browser, current]] as const) {
    const list = await rig.call(viewer, "GET", "/hub/v1/agent-messages");
    expect(list.json.messages).toContainEqual(expect.objectContaining({ id, kind: "post" }));
    if (viewer === browser) {
      expect(list.json.messages.find((row: { id: string }) => row.id === current).conversationKey).not.toBe(first.conversationKey);
    }
    expect((await rig.call(viewer, "DELETE", `/hub/v1/agent-messages/${id}`)).status).toBe(200);
  }
  expect(rig.db.prepare("SELECT count(*) n FROM hub_direct_posts WHERE deleted_at IS NOT NULL").get()).toEqual({ n: 2 });
});
