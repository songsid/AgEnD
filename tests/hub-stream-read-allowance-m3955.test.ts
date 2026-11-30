/**
 * M-3955: back-to-back 1:1 sends must not close the asker's event stream. The stream's projection of a message event read
 * the room through the session's polling allowance (RoomReadPacer: a burst of 8, one more every 1.25 s, 2 at once), the
 * same one the page's own reads spend. One send's events used about five; a second quick send ran it out, the projection
 * retried three times and the Hub closed the stream, so later events were lost until a reconnect. A live stream's
 * projection is not a poll: it is now read outside that allowance (its own authority checks are unchanged). Polling
 * reads stay paced as before.
 */
import { afterEach, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { messageContentDigest } from "../src/hub/identity.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });

async function world() {
  r = await s3bRig(); const owner = r.addPerson("owner", "Owner"); r.addPerson("asker", "Asker");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  for (const feature of ["welcome-caps-v1", "room-ask-v1"]) (link.features as Set<string>).add(feature);
  const frame = (type: string, payload: object) => r!.http.receive(r!.frame(type, payload, link) as never, link) as Promise<any>;
  await frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Notes", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] });
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const granted = await r.call(o, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login: "asker", days: 7 });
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
  return { a, roomId, send };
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
