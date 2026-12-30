/**
 * M-3951 UI-1: a 1:1 Hub chat draws the Fleet chat's delivery marks on my question (◷ waiting, ✓ handed over, ✓✓ the
 * agent has it, ! not delivered, ⊘ dropped). The Hub carries its receipt stage on the question (`receiptStage`); before
 * this, the 1:1 projection had no `ask`, so no mark showed at any stage.
 */
import { afterEach, expect, it } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import { page, h, settle } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const mounted: ReturnType<typeof page>[] = [];
let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { for (const p of mounted.splice(0)) p.restore(); await r?.close(); r = undefined; });

const person = { kind: "person", id: "me", name: "Reader" }, agent = { kind: "agent", id: "notes", name: "Notes" };
const question = (receiptStage?: string) => ({ id: "q", roomId: "r", at: 1, author: person, text: "Example question", mentions: [],
  stage: receiptStage === "answered" ? "answered" : "working", ...(receiptStage ? { receiptStage } : {}) });
const answerRow = (extra: Record<string, unknown>) => ({ id: "q:answer", roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: "q", ...extra });

async function thread() {
  const p = page(); mounted.push(p);
  const { setLang } = await import("/assets/app-i18n.js"); setLang("en", { store: false });
  return await import("/ui/js/hub-room-thread.js");
}

it("maps each Hub stage of my 1:1 question to the Fleet chat's mark", async () => {
  const { toThreadMessages, directDelivery } = await thread();
  const mark = (messages: any[]) => toThreadMessages(messages, { meId: "me", ids: new Map(), direct: true })[0].delivery;
  expect(mark([question("queued")])).toBe("queued");
  expect(mark([question("delivered")])).toBe("processing");
  expect(mark([question("delivered"), answerRow({ stage: "queued", ahead: 1 })])).toBe("processing");
  expect(mark([question("delivered"), answerRow({ stage: "working", startedAt: 2 })])).toBe("delivered");
  expect(mark([question("consumed")])).toBe("delivered");
  expect(mark([question("answered"), answerRow({ text: "Example answer", replyTo: "q" })])).toBe("delivered");
  expect(mark([question("failed")])).toBe("failed");
  expect(mark([question("rejected")])).toBe("failed");
  expect(mark([question("cancelled")])).toBe("cancelled");
  expect(mark([question("uncertain")])).toBe("cancelled");
  // An older Hub sends no stage: no mark, as before.
  expect(mark([question()])).toBeUndefined();
  expect(directDelivery({ id: "q" }, [])).toBeNull();
});

it("keeps both ticks when the final direct reply arrives before the question receipt", async () => {
  const { toThreadMessages, directDelivery } = await thread();
  const q = question("delivered");
  const draw = (row: object) => toThreadMessages([q, row], { meId: "me", ids: new Map(), direct: true })[0];
  expect(draw(answerRow({ stage: "working" })).delivery).toBe("delivered");
  const reply = { id: "q:answer", roomId: "r", at: 3, author: agent, text: "👍", mentions: [], replyTo: "q" };
  const reaction = { ...reply, directReaction: true };
  expect(draw(reaction)).toMatchObject({ delivery: "delivered", reactions: ["👍"] });
  expect(directDelivery(q, [q, reaction])).toBe("delivered");
  expect(draw(reply).delivery).toBe("delivered");
  expect(draw(reply)).not.toHaveProperty("reactions");
  for (const other of [{ ...reaction, replyTo: "other" }, { ...reaction, id: "other:answer" }]) {
    expect(draw(other).delivery).toBe("processing");
    expect(directDelivery(q, [q, other])).toBe("processing");
  }
});

it("marks only my own question, and only in a 1:1 room", async () => {
  const { toThreadMessages } = await thread();
  const other = { ...question("delivered"), author: { ...person, id: "someone-else" } };
  expect(toThreadMessages([other], { meId: "me", ids: new Map(), direct: true })[0]).not.toHaveProperty("delivery");
  // A group room keeps its own progress from `ask`: a stage alone draws nothing there.
  expect(toThreadMessages([question("delivered")], { meId: "me", ids: new Map(), direct: false })[0]).not.toHaveProperty("delivery");
});

it("the Hub sends the stage on the 1:1 question: in the send's answer, the room's messages and after a receipt", async () => {
  r = await s3bRig(); const owner = r.addPerson("owner", "Owner"); r.addPerson("asker", "Asker");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Synthetic", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const granted = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "asker", days: 7 });
  const roomId = (await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: granted.json.grant.id })).json.room.id;
  const text = "Example question", asked = await r.call(a, "POST", `/hub/v1/rooms/${roomId}/messages`, { text, idempotencyKey: randomUUID() });
  expect(asked.status).toBe(200);
  expect(asked.json.receiptStage).toBe("queued");
  const stageOf = async () => (await r!.call(a, "GET", `/hub/v1/rooms/${roomId}/messages`)).json.messages.find((m: any) => m.id === asked.json.id).receiptStage;
  expect(await stageOf()).toBe("queued");
  const receipt = (stage: string, extra: Record<string, unknown> = {}) => r!.http.receive(r!.frame("receipt", { messageId: asked.json.id,
    contentDigest: createHash("sha256").update(text).digest("hex"), stage, sequence: 1, at: Date.now(), ...extra }, link) as never, link);
  await receipt("delivered");
  expect(await stageOf()).toBe("delivered");
});

/** A 1:1 room's client whose send answers only when the test says so; `emit` plays the room's stream. */
function heldClient() {
  let answer!: (r: any) => void;
  const sent: any[] = [];
  let handlers: Record<string, (d: any) => void> = {};
  const client = {
    room: async () => ({ ok: true, room: { id: "r", kind: "direct", name: "Notes" }, me: { id: "me", role: "member" }, members: [] }),
    roomMessages: async () => ({ ok: true, messages: [], more: false }),
    sendRoomMessage: (_id: string, body: any) => { sent.push(body); return new Promise((done) => { answer = done; }); },
    subscribeRooms: (h: Record<string, (d: any) => void>) => { handlers = h; return () => {}; },
    markRoomRead: async () => ({ ok: true }),
  };
  return { client, sent, answer: (r: any) => answer(r), emit: (type: string, data: any) => handlers[type]?.(data) };
}
const serverCopy = (key: string, extra: Record<string, unknown> = {}) => ({ id: "server-id", roomId: "r", at: 5,
  author: { kind: "person", id: "me", name: "Reader" }, text: "Example question", mentions: [], idempotencyKey: key, ...extra });
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((d) => setTimeout(d, 5)); expect(f()).toBe(true); };

it("UI-2: my message is drawn with ◷ before the Hub answers, then the Hub's copy replaces it", async () => {
  const { createRoomStore } = await thread();
  const h = heldClient(), st = createRoomStore("r", { client: h.client, meId: "me" });
  await until(() => st.loaded());
  const pending = st.send("Example question");
  const mine = () => st.messages().filter((m: any) => m.role === "user");
  expect(mine()).toMatchObject([{ text: "Example question", delivery: "queued" }]);
  h.answer({ ok: true, id: "server-id", roomId: "r", at: 5, author: { kind: "person", id: "me", name: "Reader" }, text: "Example question",
    mentions: [], idempotencyKey: h.sent[0].idempotencyKey, receiptStage: "queued" });
  await pending;
  expect(mine()).toMatchObject([{ text: "Example question", delivery: "queued", roomMessage: "server-id" }]);
  expect(st.raw().map((m: any) => m.id)).toEqual(["server-id"]);
  st.stop();
});

it("UI-2: a refused send takes its drawn message away", async () => {
  const { createRoomStore } = await thread();
  const h = heldClient(), st = createRoomStore("r", { client: h.client, meId: "me" });
  await until(() => st.loaded());
  const pending = st.send("Example question");
  expect(st.raw()).toHaveLength(1);
  h.answer({ ok: false, code: "denied" });
  expect(await pending).toMatchObject({ ok: false });
  expect(st.raw()).toEqual([]);
  expect(st.messages().filter((m: any) => m.role === "user")).toEqual([]);
  st.stop();
});

it("UI-2: a send with files keeps today's path (drawn when the Hub has them)", async () => {
  const { createRoomStore } = await thread();
  const h = heldClient(), st = createRoomStore("r", { client: h.client, meId: "me" });
  await until(() => st.loaded());
  const pending = st.send("With a file", { files: ["file-1"] });
  expect(st.raw()).toEqual([]);
  h.answer({ ok: false, code: "denied" }); await pending;
  st.stop();
});

it("UI-2: the composer empties at once and gets the words back when the Hub refuses them", async () => {
  const fx = createHubRoomsFixture(), detail = { ok: true, ...(await (await fx.fetch("/hub/v1/rooms/room-weekly")).json()) };
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const { setLang } = await import("/assets/app-i18n.js"); setLang("en", { store: false });
  const composer = await import("/ui/js/hub-room-composer.js");
  let answer!: (r: any) => void;
  const store = { send: () => new Promise((done) => { answer = done; }) };
  await pg.mount(h(composer.RoomComposer, { store, detail })); await settle(5);
  const box = pg.root.querySelector("#msgIn") as any;
  box.value = "Example question"; fire(box, "input"); await settle(5);
  fire(box, "keydown", { key: "Enter" }); await settle(5);
  expect(box.value).toBe("");
  answer({ ok: false, code: "unreachable" }); await settle(10);
  expect(box.value).toBe("Example question");
  // Sent: stays empty.
  fire(box, "keydown", { key: "Enter" }); await settle(5);
  expect(box.value).toBe("");
  answer({ ok: true }); await settle(10);
  expect(box.value).toBe("");
});

it("Prism #4630 (1): the stream's ✓ that came before the send's answer is kept; the send's ◷ never takes it back", async () => {
  const { createRoomStore } = await thread();
  const h = heldClient(), st = createRoomStore("r", { client: h.client, meId: "me" });
  await until(() => st.loaded());
  const pending = st.send("Example question");
  const key = h.sent[0].idempotencyKey, mark = () => st.messages().filter((m: any) => m.role === "user").map((m: any) => m.delivery);
  h.emit("message.added", { roomId: "r", message: serverCopy(key, { receiptStage: "queued" }) });
  h.emit("message.updated", { roomId: "r", message: serverCopy(key, { receiptStage: "delivered" }) });
  expect(mark()).toEqual(["processing"]);
  h.answer({ ok: true, ...serverCopy(key, { receiptStage: "queued" }) }); await pending;
  expect(mark()).toEqual(["processing"]);
  expect(st.raw().map((m: any) => m.id)).toEqual(["server-id"]);
  st.stop();
});

it.each(["stream first", "send's answer first"])("Prism #4630 (1): an older Hub (no stage) never keeps the drawn ◷ (%s)", async (order) => {
  const { createRoomStore } = await thread();
  const h = heldClient(), st = createRoomStore("r", { client: h.client, meId: "me" });
  await until(() => st.loaded());
  const pending = st.send("Example question");
  const key = h.sent[0].idempotencyKey;
  if (order === "stream first") h.emit("message.added", { roomId: "r", message: serverCopy(key) });
  h.answer({ ok: true, ...serverCopy(key) }); await pending;
  if (order !== "stream first") h.emit("message.added", { roomId: "r", message: serverCopy(key) });
  const mine = st.messages().filter((m: any) => m.role === "user");
  expect(mine).toHaveLength(1);
  expect(mine[0]).not.toHaveProperty("delivery");
  expect(mine[0]).not.toHaveProperty("pending");
  st.stop();
});
