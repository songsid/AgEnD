/**
 * M-5375 (#5824): replying to a message and @mentioning a Fleet agent passes that one message's files on too, on the actual Hub
 * HTTP/SQLite/audit with inert Fleet links, then on the Fleet's adapter. Every rule is checked when the question is sent and
 * again at each read: one message (never a chain), visible to both the asker and the agent, within one question's limits.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { roomAskBaseSchema } from "../src/hub/protocol.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { HubCore } from "../src/hub/http/core.js";
import type { HubAttachmentChunk, HubAttachmentRef, HubExposure, HubRoomAsk } from "../src/hub/types.js";
import { HubRoomAskAdapter, migrateRoomAsks, type RoomAsk, type RoomAskLink, type RoomAskOptions } from "../src/hub/member/room-ask.js";
import type { HubRoomRepliedFiles } from "../src/hub/room-replied-files-model.js";
import type { HubMemberFiles } from "../src/hub/member/attachments.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";

const OLD = ["welcome-caps-v1", "room-ask-v1", "room-post-v1", "attachments-v1", "room-answer-buttons-v1", "room-file-count-v1"];
const NEW = [...OLD, "room-replied-files-v1"];
let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
const databases: Database.Database[] = [];
const spies: { mockRestore(): void }[] = [];
afterEach(async () => { spies.splice(0).forEach(spy => spy.mockRestore()); await r?.close(); r = undefined; databases.splice(0).forEach(db => db.close()); });

async function world(caps = NEW, agentFirst = true) {
  r = await s3bRig({ realAudit: true, attachments: true });
  const alexKey = r.addPerson("alex", "Alex"), beaKey = r.addPerson("bea", "Bea");
  const alex = await r.signIn("alex"), bea = await r.signIn("bea"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, caps);
  const notes: HubExposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [notes] }, link) as never, link);
  const id = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alexKey), personKeyString(beaKey)] })).json.room.id as string;
  const addAgent = async () => expect((await r!.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: notes.id })).status).toBe(200);
  if (agentFirst) await addAgent();
  type Who = typeof alex;
  const upload = async (who: Who, name: string, body: string) => (await (await fetch(`${r!.base}/hub/v1/rooms/${id}/files`, { method: "POST", body,
    headers: { Origin: "https://hub.example.test", Cookie: who.cookie, "X-AgEnD-Hub-CSRF": who.csrf, "X-File-Name": name } })).json() as any).file as { id: string };
  const post = async (who: Who, text: string, more: { files?: string[]; mentions?: string[]; replyTo?: string } = {}) => {
    const out = await r!.call(who, "POST", `/hub/v1/rooms/${id}/messages`, { text, files: [], mentions: [], idempotencyKey: randomUUID(), ...more });
    expect(out.status).toBe(200); return out.json.id as string;
  };
  const asks = () => r!.sent.filter(s => s.frame.type === "room.ask").map(s => s.frame.payload as HubRoomAsk);
  const ask = async (replyTo?: string, files: string[] = []) => {
    const before = asks().length;
    await post(alex, "@Notes look at this", { files, mentions: [notes.id], ...(replyTo ? { replyTo } : {}) });
    await vi.waitFor(() => expect(asks().length).toBeGreaterThan(before));
    return asks().at(-1)!;
  };
  const get = (file: string, via = link) => r!.http.receive(r!.frame("attachment.get", { id: file, offset: 0 }, via) as never, via) as Promise<any>;
  const remove = async (who: Who, message: string) => expect((await r!.call(who, "DELETE", `/hub/v1/rooms/${id}/messages/${message}`)).status).toBe(200);
  return { r: r!, id, alexSubject: personKeyString(alexKey), alex, bea, link, notes, addAgent, upload, post, ask, asks, get, remove };
}
/** Every file a question passes on, wherever it is listed. */
const passedOn = (ask: HubRoomAsk) => [...(ask.attachments ?? []), ...((ask as { repliedFiles?: { files?: HubAttachmentRef[] } }).repliedFiles?.files ?? [])].map(f => f.name);

it("#5824: Alex replies to Bea's message with a file and @mentions the agent: the agent gets the file", async () => {
  const w = await world(), f = await w.upload(w.bea, "report.html", "<h1>Report</h1>");
  const report = await w.post(w.bea, "the report", { files: [f.id] }), sent = await w.ask(report);
  expect(sent.context.find(row => row.repliedTo)?.text).toBe("the report");
  expect(passedOn(sent)).toEqual(["report.html"]);
  expect(Buffer.from((await w.get(f.id)).payload.data, "base64").toString()).toBe("<h1>Report</h1>");
  // The audit names the message the file is on, and the question it was passed on for.
  expect(w.r.db.prepare("SELECT message_id, request_id FROM hub_audit WHERE action='file.transfer'").all()).toEqual([{ message_id: report, request_id: sent.messageId }]);
});

describe("which files are passed on", () => {
  it("M-5438: a file already in the room under a name that reverses its text is passed on under the clean name", async () => {
    const w = await world(), f = await w.upload(w.bea, "report.html", "<h1>Report</h1>"), report = await w.post(w.bea, "the report", { files: [f.id] });
    expect(w.r.db.prepare("UPDATE hub_attachments SET name=? WHERE id=? AND state='bound'").run("report\u202Etxt.html", f.id).changes).toBe(1);
    expect(passedOn(await w.ask(report))).toEqual(["reporttxt.html"]);
  });
  it("only the replied-to message's: not the one it replies to, and not another message's", async () => {
    const w = await world();
    const [a, b, c] = [await w.upload(w.bea, "a.txt", "a"), await w.upload(w.bea, "b.txt", "b"), await w.upload(w.bea, "c.txt", "c")];
    const first = await w.post(w.bea, "first", { files: [a.id] }), second = await w.post(w.bea, "second", { files: [b.id], replyTo: first });
    await w.post(w.bea, "beside", { files: [c.id] });
    const sent = await w.ask(second);
    expect(sent.repliedFiles).toEqual({ files: [expect.objectContaining({ id: b.id, name: "b.txt" })] });
    await expect(w.get(a.id)).rejects.toMatchObject({ code: "not-found" });
    await expect(w.get(c.id)).rejects.toMatchObject({ code: "not-found" });
  });

  it("the question's own files stay apart and go first; what no longer fits is named, and can't be read", async () => {
    const w = await world(), own: string[] = [], theirs: string[] = [];
    for (let i = 0; i < 9; i++) own.push((await w.upload(w.alex, `own-${i}.txt`, `own ${i}`)).id);
    for (let i = 0; i < 2; i++) theirs.push((await w.upload(w.bea, `theirs-${i}.txt`, `theirs ${i}`)).id);
    const sent = await w.ask(await w.post(w.bea, "two files", { files: theirs }), own);
    expect(sent.attachments?.map(f => f.id)).toEqual(own);
    expect(sent.repliedFiles).toEqual({ files: [expect.objectContaining({ id: theirs[0] })], omitted: ["theirs-1.txt"] });
    await expect(w.get(theirs[1]!)).rejects.toMatchObject({ code: "not-found" });
  });

  it("a button press doesn't send the agent its own answer's files back; a typed reply to that answer does", async () => {
    const w = await world(), asked = await w.ask(), body = Buffer.from("the chart"), sha256 = createHash("sha256").update(body).digest("hex"), file = randomUUID(), setId = randomBytes(16).toString("hex");
    await w.r.http.receive(w.r.frame("attachment.put", { id: file, offset: 0, total: body.length, sha256, data: body.toString("base64") }, w.link) as never, w.link);
    await w.r.http.receive(w.r.frame("room.answer", { messageId: asked.messageId, roomId: w.id, exposureId: w.notes.id, answerId: randomUUID(), text: "Pick one", buttons: { id: setId, labels: ["Yes", "No"] },
      attachments: [{ id: file, name: "chart.txt", size: body.length, mime: "text/plain", sha256 }] }, w.link) as never, w.link);
    const before = w.asks().length;
    expect((await w.r.call(w.alex, "POST", `/hub/v1/rooms/${w.id}/buttons`, { idempotencyKey: randomUUID(), setId, index: 0 })).status).toBe(200);
    await vi.waitFor(() => expect(w.asks().length).toBeGreaterThan(before));
    expect(w.asks().at(-1)).not.toHaveProperty("repliedFiles"); await expect(w.get(file)).rejects.toMatchObject({ code: "not-found" });
    const { post_id } = w.r.db.prepare("SELECT post_id FROM hub_room_buttons WHERE id=?").get(setId) as { post_id: string };
    expect(passedOn(await w.ask(post_id))).toEqual(["chart.txt"]); expect((await w.get(file)).payload.id).toBe(file);
  });

  it("nothing is added when the question replies to nothing, or to a message without files", async () => {
    const w = await world(), f = await w.upload(w.bea, "a.txt", "a"); await w.post(w.bea, "earlier", { files: [f.id] });
    expect(await w.ask()).not.toHaveProperty("repliedFiles");
    expect(await w.ask(await w.post(w.bea, "words only"))).not.toHaveProperty("repliedFiles");
    await expect(w.get(f.id)).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("who may see them", () => {
  it("a message from before the agent joined: no text, no file, and the agent is told it can't see it", async () => {
    const w = await world(NEW, false), f = await w.upload(w.bea, "old.txt", "old"), before = await w.post(w.bea, "before the agent", { files: [f.id] });
    await w.addAgent();
    const sent = await w.ask(before);
    expect(sent.repliedFiles).toEqual({ unavailable: true });
    expect(JSON.stringify(sent)).not.toContain("old.txt"); expect(JSON.stringify(sent)).not.toContain("before the agent");
    await expect(w.get(f.id)).rejects.toMatchObject({ code: "not-found" });
  });

  it("deleted after the question was sent: the next read is refused", async () => {
    const w = await world(), f = await w.upload(w.bea, "plan.txt", "plan"), target = await w.post(w.bea, "plan", { files: [f.id] });
    expect(passedOn(await w.ask(target))).toEqual(["plan.txt"]);
    await w.get(f.id); await w.remove(w.bea, target);
    await expect(w.get(f.id)).rejects.toMatchObject({ code: "not-found" });
  });

  it("another Fleet, and this Fleet once the asker has left the room, can't read it", async () => {
    const w = await world(), f = await w.upload(w.bea, "plan.txt", "plan"); await w.ask(await w.post(w.bea, "plan", { files: [f.id] }));
    const other = w.r.link(randomUUID(), w.r.admin, 1, NEW);
    await expect(w.get(f.id, other)).rejects.toMatchObject({ code: "not-found" });
    w.r.db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").run(w.id, w.alexSubject);
    await expect(w.get(f.id)).rejects.toMatchObject({ code: "not-found" });
  });

  // The read names a file, not a question. Two people reply to the same message, and one's permission check is still open.
  async function twoReplies() {
    const w = await world(), f = await w.upload(w.bea, "plan.txt", "plan"), target = await w.post(w.bea, "plan", { files: [f.id] });
    const a = await w.ask(target), real = HubCore.prototype.groupExposure;
    let entered!: () => void, release!: () => void; const waiting = new Promise<void>(yes => { entered = yes; }), open = new Promise<void>(yes => { release = yes; });
    const denied = new Set<string>(), held = new Set([a.messageId as string]);
    spies.push(vi.spyOn(HubCore.prototype, "groupExposure").mockImplementation(async function (this: HubCore, ...args) {
      const id = args[2].requestId as string; if (held.delete(id)) { entered(); await open; }
      if (denied.has(id)) throw new HubProtocolError("denied"); return real.apply(this, args); }));
    const read = w.get(f.id).then(got => Buffer.from(got.payload.data, "base64").toString(), error => error.code as string); await waiting;
    const second = async () => { const before = w.asks().length; await w.post(w.bea, "@Notes and this?", { mentions: [w.notes.id], replyTo: target });
      await vi.waitFor(() => expect(w.asks().length).toBeGreaterThan(before)); return w.asks().at(-1)!; };
    const withdraw = (id: string) => w.r.db.prepare("UPDATE hub_room_deliveries SET state='retired' WHERE id=?").run(id);
    return { ...w, f, a, target, read, release, second, withdraw, denied };
  }
  it("a second reply that arrives during the first one's permission check doesn't cost it the file", async () => {
    const w = await twoReplies(), b = await w.second(); expect(b.repliedFiles?.files?.map(x => x.id)).toEqual([w.f.id]);
    w.release(); expect(await w.read).toBe("plan");
  });
  it("a question withdrawn during its permission check gets nothing", async () => {
    const w = await twoReplies(); w.withdraw(w.a.messageId); w.release(); expect(await w.read).toBe("not-found");
  });
  it("a refused or withdrawn question doesn't cost another its file; with every one refused, nothing is read", async () => {
    const w = await twoReplies(), b = await w.second(); w.release(); await w.read;
    w.denied.add(b.messageId); expect((await w.get(w.f.id)).payload.id).toBe(w.f.id);
    w.denied.add(w.a.messageId); await expect(w.get(w.f.id)).rejects.toMatchObject({ code: "denied" });
    w.denied.clear(); w.withdraw(b.messageId); expect((await w.get(w.f.id)).payload.id).toBe(w.f.id);
    w.withdraw(w.a.messageId); await expect(w.get(w.f.id)).rejects.toMatchObject({ code: "not-found" });
  });

  it("refused questions cost one permission check per asker, however many they asked", async () => {
    const w = await twoReplies(); w.release(); await w.read; await w.second(); await w.second(); await w.ask(w.target);
    for (const a of w.asks()) w.denied.add(a.messageId);
    const checks = vi.mocked(HubCore.prototype.groupExposure); checks.mockClear();
    await expect(w.get(w.f.id)).rejects.toMatchObject({ code: "denied" }); expect(checks).toHaveBeenCalledTimes(2);
  });

  it("an older Fleet gets today's question, with the count and no file", async () => {
    const w = await world(OLD), f = await w.upload(w.bea, "plan.txt", "plan");
    const sent = await w.ask(await w.post(w.bea, "plan", { files: [f.id] }));
    expect(sent).not.toHaveProperty("repliedFiles"); expect(sent.context.find(row => row.repliedTo)?.fileCount).toBe(1);
    await expect(w.get(f.id)).rejects.toMatchObject({ code: "not-found" });
  });

  it("the saved question never names them: what a later re-send says is worked out again", async () => {
    const w = await world(), f = await w.upload(w.bea, "plan.txt", "plan"), sent = await w.ask(await w.post(w.bea, "plan", { files: [f.id] }));
    const { payload_ref } = w.r.db.prepare("SELECT payload_ref FROM hub_room_deliveries WHERE id=?").get(sent.messageId) as { payload_ref: string };
    const saved = JSON.parse(w.r.httpDeps.content.get(payload_ref)!.question!);
    expect(roomAskBaseSchema.safeParse(saved).success).toBe(true); expect(JSON.stringify(saved)).not.toContain("plan.txt");
  });
});

describe("what the Fleet's agent reads", () => {
  const ref = (name: string): HubAttachmentRef => ({ id: randomUUID(), name, size: 4, mime: "text/plain", sha256: createHash("sha256").update("data").digest("hex") as never });
  type Ask = RoomAsk & { repliedFiles?: HubRoomRepliedFiles };
  function member(ask: Partial<Ask>, opts: { caps?: string[]; locale?: "en" | "zh-TW"; gone?: string } = {}) {
    const db = new Database(":memory:"); databases.push(db); migrateRoomAsks(db);
    const full: Ask = { messageId: randomUUID(), roomId: randomUUID(), exposureId: randomUUID(), roomName: "Weekly", asker: { name: "Alex" }, text: "look",
      context: [{ author: "Bea", text: "the plan", at: 1, repliedTo: true, fileCount: 1 }], ...ask };
    const inputs: HubRepresentativeDelivery[] = [];
    const files = { receive: vi.fn(async (_a: string, _m: string, refs: readonly HubAttachmentRef[], fetch: (id: string, o: number) => Promise<HubAttachmentChunk>, first = 0) => {
      for (const f of refs) await fetch(f.id, 0); return refs.map((f, i) => `[File ${first + i + 1}: ${f.name}]`); }) };
    const link: RoomAskLink = { current: () => true, features: new Set(opts.caps ?? NEW), sendAnswer: vi.fn(async () => {}),
      fetchFile: vi.fn(async (id: string, offset: number) => { if (id === opts.gone) throw new Error("gone"); return { id, offset, total: 4, sha256: "a".repeat(64), data: "ZGF0YQ==" } as HubAttachmentChunk; }) };
    const options: RoomAskOptions = { db, bindingKey: "test-binding", encryptionKey: randomBytes(32), current: () => true, locale: opts.locale ?? "en",
      localExposure: id => id === full.exposureId ? { agent: "notes", consentId: full.roomId, revision: 1, token: "life-1" } : null, files: files as unknown as HubMemberFiles,
      deliver: vi.fn(async input => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; }) };
    const adapter = new HubRoomAskAdapter(options); adapter.connected(link);
    return { ask: full, adapter, link, text: async () => { adapter.accept(full, link); await adapter.settled(); return inputs[0]!.text; } };
  }

  it("two lists, numbered on, and no \"not given to you\" note for the replied-to message", async () => {
    const text = await member({ attachments: [ref("own.txt")], repliedFiles: { files: [ref("plan.txt")], omitted: ["big.pdf"] } }).text();
    expect(text).toContain("Files attached to the question (saved in your inbox):\n[File 1: own.txt]");
    expect(text).toContain("Files on the message being replied to (saved in your inbox):\n[File 2: plan.txt]");
    expect(text).toContain("over the limit for one question, so not given to you:\nbig.pdf");
    expect(text).not.toContain("not given to you. Ask");
  });

  it("a file deleted before it was fetched costs only itself", async () => {
    const gone = ref("gone.txt"), text = await member({ repliedFiles: { files: [gone, ref("kept.txt")] } }, { gone: gone.id }).text();
    expect(text).toContain("(gone.txt: could not be fetched)\n[File 2: kept.txt]");
  });

  it("one question's limits cover both lists together: over them, the Fleet refuses it before fetching anything", async () => {
    const MB = 1024 * 1024, some = (n: number, size = 4) => Array.from({ length: n }, (_, i) => ({ ...ref(`f${i}.txt`), size }));
    const admit = (attachments: HubAttachmentRef[], files: HubAttachmentRef[]) => { const m = member({ attachments, repliedFiles: { files } }); return { m, accept: () => m.adapter.accept(m.ask, m.link) }; };
    for (const [own, replied] of [[some(6), some(5)], [some(2, 17 * MB), some(1, 17 * MB)]] as const) {
      const { m, accept } = admit(own, replied); expect(accept).toThrow(expect.objectContaining({ code: "invalid" })); await m.adapter.settled(); expect(m.link.fetchFile).not.toHaveBeenCalled();
    }
    const twice = some(1); expect(admit(twice, twice).accept).toThrow(expect.objectContaining({ code: "invalid" }));
    for (const [own, replied] of [[some(6), some(4)], [some(2, 20 * MB), some(1, 10 * MB)]] as const) expect(admit(own, replied).accept()).toBe("accepted");
  });

  it("an unavailable message is said, in both languages", async () => {
    expect(await member({ context: [], repliedFiles: { unavailable: true } }).text()).toContain("You can't see the message being replied to");
    expect(await member({ context: [], repliedFiles: { unavailable: true } }, { locale: "zh-TW" }).text()).toContain("你看不到被回覆的那則訊息");
  });

  it("the same question re-sent with other replied-to files is a duplicate, not a conflict; an unnegotiated list is refused", async () => {
    const f = member({ repliedFiles: { files: [ref("plan.txt")] } }); await f.text();
    expect(f.adapter.accept({ ...f.ask, repliedFiles: { unavailable: true } }, f.link)).toBe("duplicate");
    const old = member({ context: [], repliedFiles: { files: [ref("plan.txt")] } }, { caps: OLD });
    expect(() => old.adapter.accept(old.ask, old.link)).toThrow();
  });
});
