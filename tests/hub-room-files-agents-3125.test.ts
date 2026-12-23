/**
 * M-3125 PR2, the Hub side (room files: room-answer-buttons-v1 + attachments-v1), on the actual Hub HTTP/SQLite/audit with inert Fleet links:
 * - a person's @agent post with files sends a room.ask that names them, to a link that negotiated room files only;
 * - that fleet (and only a fleet holding the delivery) pulls the file's chunks;
 * - the agent's answer names files it staged; they bind to the answer post and members read them;
 * - an answer with files from an older link is refused; a member whose floor hides the question cannot read the answer's files
 *   (the listing's lineage rule: Ridge, M-3118).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";
import { HUB_ROOM_FILE_COUNT_CAPABILITY } from "../src/hub/room-file-count-model.js";
import { formatRoomAskPrompt, HubRoomAskAdapter, migrateRoomAsks, type RoomAskLink } from "../src/hub/member/room-ask.js";
import { HubRoomAskerStore } from "../src/hub/member/room-asker-store.js";
import { signRoomAsker } from "../src/hub/room-asker-identity.js";
import { HUB_ROOM_ASKER_IDENTITY_CAPABILITY } from "../src/hub/room-asker-identity-model.js";
import { roomAskBaseSchema, roomContextSchema } from "../src/hub/protocol.js";
import { roomHistoryMessageSchema } from "../src/hub/room-history-model.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
const BASE = ["welcome-caps-v1", "room-ask-v1", "room-post-v1", "attachments-v1"];
const COUNTS = [...BASE, "room-answer-buttons-v1", HUB_ROOM_FILE_COUNT_CAPABILITY];

async function world(caps = [...BASE, "room-answer-buttons-v1"]) {
  r = await s3bRig({ realAudit: true, attachments: true });
  if (caps.includes(HUB_ROOM_ASKER_IDENTITY_CAPABILITY)) {
    const { privateKey } = r.keys;
    r.httpDeps.issuer = { ...r.issuer, signRoomAsker: proof => signRoomAsker(proof, privateKey) };
    await r.restartHttp();
  }
  const alexKey = r.addPerson("alex", "Alex"), beaKey = r.addPerson("bea", "Bea");
  const alex = await r.signIn("alex"), bea = await r.signIn("bea"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, caps);
  const notes: HubExposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [notes] }, link) as never, link);
  const room = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alexKey)] }); const id = room.json.room.id as string;
  expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: notes.id })).status).toBe(200);
  const upload = async (name: string, body: string) => {
    const res = await fetch(`${r!.base}/hub/v1/rooms/${id}/files`, { method: "POST", body, headers: { Origin: "https://hub.example.test", Cookie: alex.cookie, "X-AgEnD-Hub-CSRF": alex.csrf, "X-File-Name": name } });
    return (await res.json() as any).file;
  };
  const asks = () => r!.sent.filter(s => s.frame.type === "room.ask").map(s => s.frame.payload as HubRoomAsk);
  const post = async (text: string, files: string[] = [], mentions: string[] = []) => {
    const out = await r!.call(alex, "POST", `/hub/v1/rooms/${id}/messages`, { text, files, mentions, idempotencyKey: randomUUID() });
    expect(out.status).toBe(200);
    return out.json.id as string;
  };
  const ask = async (files: string[] = []) => {
    const before = asks().length;
    await post("@Notes look", files, [notes.id]);
    await vi.waitFor(() => expect(asks().length).toBeGreaterThan(before));
    return asks().at(-1)!;
  };
  const stage = async (bytes: Buffer) => {
    const fid = randomUUID(), sha256 = createHash("sha256").update(bytes).digest("hex");
    await r!.http.receive(r!.frame("attachment.put", { id: fid, offset: 0, total: bytes.length, sha256, data: bytes.toString("base64") }, link) as never, link);
    return { id: fid, size: bytes.length, sha256 };
  };
  const answer = (a: HubRoomAsk, text: string, attachments?: unknown[], via = link) => r!.http.receive(r!.frame("room.answer", {
    messageId: a.messageId, roomId: id, exposureId: a.exposureId, answerId: randomUUID(), text, ...(attachments ? { attachments } : {}) }, via) as never, via);
  const page = async (who = alex) => (await r!.call(who, "GET", `/hub/v1/rooms/${id}/messages`)).json.messages as any[];
  return { r: r!, id, alex, alexKey, bea, beaKey, admin, link, fleetId, notes, upload, post, ask, asks, stage, answer, page };
}

it("an @agent post's files travel on its room.ask, and only the asked fleet pulls them", async () => {
  const w = await world(), f = await w.upload("plan.txt", "the plan");
  const sent = await w.ask([f.id]);
  expect(sent.attachments).toEqual([{ id: f.id, name: "plan.txt", size: 8, mime: "text/plain", sha256: createHash("sha256").update("the plan").digest("hex") }]);
  const chunk = await w.r.http.receive(w.r.frame("attachment.get", { id: f.id, offset: 0 }, w.link) as never, w.link) as any;
  expect(Buffer.from(chunk.payload.data, "base64").toString()).toBe("the plan");
  const other = w.r.link(randomUUID(), w.r.admin, 1, [...BASE, "room-answer-buttons-v1"]);
  await expect(w.r.http.receive(w.r.frame("attachment.get", { id: f.id, offset: 0 }, other) as never, other)).rejects.toThrow();
});

it("M-5438: a file stored under a name that reverses its text goes to the Fleet under the clean name", async () => {
  const w = await world(), f = await w.upload("plan.txt", "the plan");
  expect(w.r.db.prepare("UPDATE hub_attachments SET name=? WHERE id=?").run("plan\u202Eexe.txt", f.id).changes).toBe(1);
  expect((await w.ask([f.id])).attachments!.map(a => a.name)).toEqual(["planexe.txt"]);
  expect((await w.page()).flatMap(m => m.files ?? []).map((x: any) => x.name)).toEqual(["planexe.txt"]);
});

it("an older link (no room-answer-buttons-v1) gets the words only", async () => {
  const w = await world(BASE), f = await w.upload("plan.txt", "the plan");
  const sent = await w.ask([f.id]);
  expect(sent).not.toHaveProperty("attachments");
});

it.each([true, false])("only a count-aware Fleet gets counts for an earlier attachment-only post (%s)", async countAware => {
  const w = await world([...BASE, "room-answer-buttons-v1", "room-history-v1", ...(countAware ? [HUB_ROOM_FILE_COUNT_CAPABILITY] : [])]);
  const [a, b] = await Promise.all([w.upload("plan.txt", "the plan"), w.upload("notes.txt", "the notes")]);
  const earlier = await w.r.call(w.alex, "POST", `/hub/v1/rooms/${w.id}/messages`, {
    text: "", files: [a.id, b.id], mentions: [], idempotencyKey: randomUUID(),
  });
  expect(earlier.status).toBe(200);
  const current = await w.upload("current.txt", "for the agent");
  const sent = await w.ask([current.id]);
  const saved = w.r.db.prepare("SELECT payload_ref FROM hub_room_deliveries WHERE id=?").get(sent.messageId) as { payload_ref: string };
  const retained = JSON.parse(w.r.httpDeps.content.get(saved.payload_ref)!.question!);
  expect(roomAskBaseSchema.safeParse(retained).success).toBe(true);
  expect(retained.context[0]).not.toHaveProperty("fileCount");
  expect(sent.context).toEqual([{ author: "Alex", text: "", at: expect.any(Number), ...(countAware ? { fileCount: 2 } : {}) }]);
  expect(sent.attachments?.map(file => file.id)).toEqual([current.id]);
  expect(JSON.stringify(sent)).not.toContain(a.id);
  await expect(w.r.http.receive(w.r.frame("attachment.get", { id: a.id, offset: 0 }, w.link) as never, w.link))
    .rejects.toMatchObject({ code: "not-found" });

  const history = await w.r.http.receive(w.r.frame("room.history", { exposureId: w.notes.id, room: w.id }, w.link) as never, w.link);
  expect(history?.type).toBe("room.history-result");
  if (history?.type !== "room.history-result" || !history.payload.ok) throw Error("Missing room history");
  const earlierHistory = history.payload.messages.find(row => row.id === earlier.json.id);
  expect(earlierHistory).toMatchObject({ id: earlier.json.id, text: "" });
  if (countAware) {
    expect(earlierHistory?.fileCount).toBe(2);
    expect(roomContextSchema.safeParse(sent.context[0]).success).toBe(false);
    expect(formatRoomAskPrompt(sent, "hub-room-example")).toContain(
      "[2 files, not given to you. Ask the sender to attach them to a message that @mentions you.]");
  } else {
    expect(roomAskBaseSchema.safeParse(sent).success).toBe(true);
    expect(history.payload.messages.every(row => roomHistoryMessageSchema.omit({ fileCount: true }).safeParse(row).success)).toBe(true);
    expect(formatRoomAskPrompt(sent, "hub-room-example")).not.toContain("not given to you");
  }
  expect(JSON.stringify(history.payload)).not.toContain(a.id);
});

it("keeps the saved context without counts when earlier text expires before delivery", async () => {
  const w = await world(COUNTS);
  const file = await w.upload("earlier.txt", "earlier file");
  await w.post("", [file.id]);
  const earlier = await w.post("Earlier room context");
  w.r.setTransport(false);
  const queued = await w.post("@Notes second question", [], [w.notes.id]);
  const saved = w.r.db.prepare("SELECT id, payload_ref FROM hub_room_deliveries WHERE parent_id=? AND state='queued'")
    .get(queued) as { id: string; payload_ref: string };
  const retained = roomAskBaseSchema.parse(JSON.parse(w.r.httpDeps.content.get(saved.payload_ref)!.question!));
  expect(retained.context).toEqual([
    { author: "Alex", text: "", at: expect.any(Number) },
    { author: "Alex", text: "Earlier room context", at: expect.any(Number) },
  ]);
  // Expire just the earlier post's content while the newer delivery is queued.
  expect(w.r.db.prepare("DELETE FROM hub_audit_content WHERE ref=(SELECT content_ref FROM hub_room_posts WHERE id=?)")
    .run(earlier).changes).toBe(1);
  w.r.setTransport(true);
  w.link.alive = false;
  const next = w.r.link(w.fleetId, w.r.admin, 2, COUNTS);
  await w.r.http.receive(w.r.frame("reconcile", { afterReceiptSequence: 0, messages: [] }, next) as never, next);
  await vi.waitFor(() => expect(w.asks().find(ask => ask.messageId === saved.id)?.context).toEqual(retained.context));
});

it("does not count a pending attachment with the same earlier post ID", async () => {
  const w = await world(COUNTS);
  const bound = await w.upload("bound.txt", "included in the post");
  const pending = await w.upload("pending.txt", "still pending");
  const earlier = await w.post("", [bound.id]);
  // Give the pending row the same lookup keys to make the state filter observable in this fixture.
  expect(w.r.db.prepare("UPDATE hub_attachments SET message_id=? WHERE id=? AND state='pending'").run(earlier, pending.id).changes).toBe(1);
  const sent = await w.ask();
  expect(sent.context).toEqual([{ author: "Alex", text: "", at: expect.any(Number), fileCount: 1 }]);
});

it("verifies a Hub-signed count-aware ask before the member delivers its note", async () => {
  const w = await world([...COUNTS, HUB_ROOM_ASKER_IDENTITY_CAPABILITY]);
  const file = await w.upload("earlier.txt", "earlier file");
  await w.post("", [file.id]);
  const ask = await w.ask();
  expect(ask.context[0]?.fileCount).toBe(1);
  expect(ask.askerIdentity).toBeDefined();

  const home = mkdtempSync(join(tmpdir(), "agend-room-file-count-proof-"));
  const db = new Database(":memory:");
  const binding = { bindingKey: "file-count-proof", encryptionKey: randomBytes(32) };
  const inputs: { text: string; asker?: string }[] = [];
  let store: HubRoomAskerStore | undefined;
  let adapter: HubRoomAskAdapter | undefined;
  try {
    migrateRoomAsks(db);
    store = new HubRoomAskerStore({ home, binding: binding.bindingKey, encryptionKey: binding.encryptionKey,
      identity: { hubId: w.r.hubId, fleetId: w.fleetId, issuerKeyId: w.r.issuer.keyId, issuerPublicKey: w.r.keys.publicKey } });
    adapter = new HubRoomAskAdapter({ ...binding, db, askerStore: store, current: () => true,
      localExposure: id => id === w.notes.id ? { agent: "Notes", consentId: id, revision: w.notes.revision, token: "fixture" } : null,
      deliver: async input => {
        if (!await input.beforeInput()) return false;
        inputs.push({ text: input.text, asker: input.verifiedHubAsker?.id });
        return true;
      },
    });
    const member: RoomAskLink = { current: w.link.current, linkEpoch: w.link.linkEpoch, features: w.link.features, sendAnswer: async () => {} };
    adapter.connected(member);
    expect(adapter.accept(ask, member)).toBe("accepted");
    await adapter.settled();
    expect(inputs).toEqual([{ text: expect.stringContaining("[1 file, not given to you."), asker: personKeyString(w.alexKey) }]);
  } finally {
    adapter?.close();
    store?.close();
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
});

it("an answer's staged files bind to the answer post, which members see and read", async () => {
  const w = await world(), a = await w.ask();
  const staged = await w.stage(Buffer.from("x,y\n1,2\n"));
  await w.answer(a, "here is the table", [{ ...staged, name: "table.csv", mime: "text/csv" }]);
  const reply = (await w.page()).find(m => m.answerTo && m.text === "here is the table");
  expect(reply.files).toEqual([{ id: staged.id, name: "table.csv", size: staged.size, mime: "text/csv", url: `/hub/v1/rooms/${w.id}/files/${staged.id}` }]);
  expect((await w.r.call(w.alex, "GET", reply.files[0].url)).status).toBe(200);
});

it("an answer naming files from a link without room files (no room-answer-buttons-v1) is refused", async () => {
  const w = await world(BASE), a = await w.ask(), staged = await w.stage(Buffer.from("data"));
  await expect(w.answer(a, "files", [{ ...staged, name: "a.txt", mime: "text/plain" }])).rejects.toMatchObject({ code: "incompatible" });
});

it("a member whose floor hides the question cannot read the answer's files (lineage audience)", async () => {
  const w = await world(), a = await w.ask();
  expect((await w.r.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/members`, { kind: "person", id: personKeyString(w.beaKey) })).status).toBe(200);
  const staged = await w.stage(Buffer.from("late"));
  await w.answer(a, "answer", [{ ...staged, name: "late.txt", mime: "text/plain" }]);
  const url = `/hub/v1/rooms/${w.id}/files/${staged.id}`;
  expect((await w.r.call(w.alex, "GET", url)).status).toBe(200);
  expect((await w.r.call(w.bea, "GET", url)).status).toBe(404);
});
