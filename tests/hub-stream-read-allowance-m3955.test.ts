/**
 * M-3955: back-to-back 1:1 sends must not close the asker's event stream. The stream's projection of a message event read
 * the room through the session's polling allowance (RoomReadPacer: a burst of 8, one more every 1.25 s, 2 at once), the
 * same one the page's own reads spend. One send's events used about five; a second quick send ran it out, the projection
 * retried three times and the Hub closed the stream, so later events were lost until a reconnect. A live stream's
 * projection is not a poll: it is now read outside that allowance (its own authority checks are unchanged). Polling
 * reads stay paced as before.
 */
import { watchHubWork } from "../src/hub-stall-work.js";
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { messageContentDigest } from "../src/hub/identity.js";
import { STREAMS_PER_SESSION } from "../src/hub/http/compose.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });

async function world() {
  r = await s3bRig(); const owner = r.addPerson("owner", "Owner"); r.addPerson("asker", "Asker");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  for (const feature of ["welcome-caps-v1", "room-ask-v1"]) (link.features as Set<string>).add(feature);
  const frame = (type: string, payload: object) => r!.http.receive(r!.frame(type, payload, link) as never, link) as Promise<any>;
  await frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Notes", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] });
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const granted = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "asker", days: 7 });
  const roomId = (await r.call(a, "POST", `/hub/v1/rooms`, { exposureId, grantId: granted.json.grant.id })).json.room.id as string;
  let sequence = 0;
  /** One question, walked as a Fleet walks it: delivered, begin, consumed, then its answer. */
  const send = async (n: number) => {
    const text = `Example question ${n}`, asked = await r!.call(a, "POST", `/hub/v1/rooms/${roomId}/messages`, { text, idempotencyKey: randomUUID() });
    expect(asked.status).toBe(200);
    const messageId = asked.json.id as string, digest = createHash("sha256").update(text).digest("hex");
    const authorize = (phase: string, extra: object = {}) => frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase, ...extra });
    await frame("receipt", { messageId, contentDigest: digest, stage: "delivered", sequence: ++sequence, at: Date.now() });
    await authorize("begin");
    await frame("receipt", { messageId, contentDigest: digest, stage: "consumed", sequence: ++sequence, at: Date.now() });
    const answerId = randomUUID(), answerText = `Example answer ${n}`, contentDigest = messageContentDigest("answer", answerText, {});
    const lease = await authorize("release-answer", { answer: { answerId, contentDigest } });
    await frame("answer", { messageId, answerId, text: answerText, contentDigest, releaseLease: lease.payload.lease });
    return messageId;
  };
  return { a, o, roomId, send };
}

async function stream(cookie: string) {
  const stop = new AbortController(), response = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: cookie }, signal: stop.signal });
  const reader = response.body!.getReader(), events: { type: string; data: any }[] = [];
  let buf = "", ended = false;
  void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) { ended = true; return; } buf += new TextDecoder().decode(value);
    let i; while ((i = buf.indexOf("\n\n")) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const type = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1]; if (type && data) events.push({ type, data: JSON.parse(data) }); } } } catch { /* stopped */ } })();
  return { events, ended: () => ended, stop: () => stop.abort() };
}
const until = async (f: () => boolean, n = 400) => { for (let i = 0; i < n && !f(); i++) await new Promise((d) => setTimeout(d, 5)); };

it("three back-to-back 1:1 sends keep the asker's stream open and deliver every question and answer", async () => {
  const w = await world(), s = await stream(w.a.cookie);
  try {
    await new Promise((d) => setTimeout(d, 50));
    const ids = [await w.send(1), await w.send(2), await w.send(3)];
    const answered = (id: string) => s.events.some((e) => e.type === "message.added" && e.data.message?.id === `${id}:answer`);
    await until(() => ids.every(answered));
    expect(s.ended(), "the stream stayed open").toBe(false);
    for (const id of ids) {
      expect(s.events.some((e) => e.type === "message.added" && e.data.message?.id === id), `question ${id}`).toBe(true);
      expect(answered(id), `answer ${id}`).toBe(true);
    }
    // The last question's final state arrived: answered.
    const last = s.events.filter((e) => e.data.message?.id === ids[2]).at(-1);
    expect(last?.data.message.stage).toBe("answered");
  } finally { s.stop(); }
});

it("the page's own reads stay paced: a burst past the allowance is refused, as before", async () => {
  const w = await world();
  const reads = [];
  for (let i = 0; i < 12; i++) reads.push(r!.call(w.a, "GET", `/hub/v1/rooms/${w.roomId}/messages?after=0`));
  const statuses = (await Promise.all(reads)).map((x) => x.status);
  expect(statuses.filter((x) => x === 200).length).toBeLessThan(12);
  expect(statuses.some((x) => x === 429 || x === 503)).toBe(true);
});

/** Open an event stream (rooms or notices) for a cookie: its status, and a way to close it. */
async function open(cookie: string, path = "/hub/v1/rooms/events") {
  const stop = new AbortController(), response = await fetch(`${r!.base}${path}`, { headers: { Cookie: cookie }, signal: stop.signal });
  if (response.status === 200) { const reader = response.body!.getReader(); await reader.read(); }
  else await response.text();
  return { status: response.status, close: () => stop.abort() };
}

it(`Fable #4633: at most ${STREAMS_PER_SESSION} event streams per session; the next is refused, another person's still opens, and a closed one frees its place`, async () => {
  expect(STREAMS_PER_SESSION).toBe(4);
  const w = await world(), held: Awaited<ReturnType<typeof open>>[] = [];
  try {
    // (The notices stream shares the same count in compose.ts; this rig does not serve that route.)
    for (let i = 0; i < STREAMS_PER_SESSION; i++) held.push(await open(w.a.cookie));
    expect(held.map((x) => x.status)).toEqual(Array(STREAMS_PER_SESSION).fill(200));
    const refused = await open(w.a.cookie); held.push(refused);
    expect(refused.status).toBe(429);
    const other = await open(w.o.cookie); held.push(other);
    expect(other.status, "another person's stream").toBe(200);
    held[0]!.close();
    let again = 0;
    for (let i = 0; i < 100 && again !== 200; i++) { await new Promise((d) => setTimeout(d, 10)); const x = await open(w.a.cookie); held.push(x); again = x.status; }
    expect(again, "a closed stream frees its place").toBe(200);
  } finally { for (const x of held) x.close(); }
});

it(`three back-to-back sends with ${STREAMS_PER_SESSION} streams open: every stream stays open and gets every answer`, async () => {
  const w = await world(), streams = [] as Awaited<ReturnType<typeof stream>>[];
  try {
    for (let i = 0; i < STREAMS_PER_SESSION; i++) streams.push(await stream(w.a.cookie));
    await new Promise((d) => setTimeout(d, 50));
    const ids = [await w.send(1), await w.send(2), await w.send(3)];
    const answered = (s: Awaited<ReturnType<typeof stream>>, id: string) => s.events.some((e) => e.type === "message.added" && e.data.message?.id === `${id}:answer`);
    await until(() => streams.every((s) => ids.every((id) => answered(s, id))));
    for (const s of streams) { expect(s.ended()).toBe(false); for (const id of ids) expect(answered(s, id)).toBe(true); }
  } finally { for (const s of streams) s.stop(); }
});

it("attributes the live heartbeat, stream projection and direct queue separately from the opening GET", async () => {
  const w = await world();
  const timers = vi.spyOn(globalThis, "setInterval");
  const work = watchHubWork();
  let s: Awaited<ReturnType<typeof stream>> | undefined;
  try {
    s = await stream(w.a.cookie);
    const heartbeat = timers.mock.calls.find(([, ms]) => ms === 15_000)?.[0];
    if (typeof heartbeat !== "function") throw Error("missing room heartbeat");
    heartbeat();
    const id = await w.send(1);
    await until(() => s!.events.some(e => e.data.message?.id === id + ":answer"));
    work.probe(true);
    const snapshot = work.finishWindow(true);
    expect(snapshot.hubRequests["GET rooms/events"]).toBe(1);
    expect(snapshot.hubWorkInLongestProbeGap?.map(item => item.caller)).toEqual(
      expect.arrayContaining(["hub.sse.heartbeat", "hub.sse.project", "hub.queue.direct"]));
  } finally { timers.mockRestore(); work.stop(); s?.stop(); }
});
