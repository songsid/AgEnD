import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { HubEmail } from "../src/hub/email/service.js";
import { HubCore } from "../src/hub/http/core.js";
import { messageContentDigest, personKeyString } from "../src/hub/identity.js";
import { fakeSmtp } from "./support/hub-email-smtp.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const minute = 60_000;
let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
let worker: HubEmail | undefined;
let smtp: Awaited<ReturnType<typeof fakeSmtp>> | undefined;
afterEach(async () => {
  await worker?.close();
  await rig?.close();
  await smtp?.close();
  worker = rig = smtp = undefined;
  vi.useRealTimers();
});

async function fixture() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let now = Date.now();
  const r = rig = await s3bRig({ realAudit: true, now: () => now });
  const mail = smtp = await fakeSmtp();
  r.httpDeps.emailKey = randomBytes(32);
  const original = r.directory.checkEligibility.bind(r.directory);
  r.directory.checkEligibility = async key => {
    const result = await original(key);
    if (!result.eligible || result.person.login === "unlisted") return result;
    return { eligible: true, person: { ...result.person, email: `${result.person.login}@example.test` } };
  };
  const asterKey = r.addPerson("aster", "Aster");
  const roseKey = r.addPerson("rose", "Rose");
  const unlistedKey = r.addPerson("unlisted", "Unlisted");
  await r.restartHttp();
  worker = new HubEmail(new HubCore(r.httpDeps, r.sql, () => true), r.httpDeps.emailKey);
  const admin = await r.signIn("admin"), aster = await r.signIn("aster"), rose = await r.signIn("rose");
  await r.signIn("unlisted");
  const settings = { enabled: true, host: "127.0.0.1", port: mail.port, security: "starttls", sender: "hub@example.test", user: "" };
  const made = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Sample Room", people: [asterKey, roseKey, unlistedKey].map(personKeyString) });
  expect(made.status).toBe(200);
  const room = made.json.room.id, path = `/hub/v1/rooms/${room}`;
  const post = async (text: string) => {
    const sent = await r.call(admin, "POST", path + "/messages", { text, mentions: [], idempotencyKey: randomUUID() });
    expect(sent.status).toBe(200);
    return sent.json.message?.id ?? sent.json.id;
  };
  const tick = async (elapsed = 0) => { now += elapsed; await worker!.tick(); };
  const configure = async (cfg: typeof settings & { password?: string } = settings) => {
    const result = await r.call(admin, "PUT", "/hub/v1/admin/email", cfg);
    expect(result.status, result.text).toBe(200);
    return result.json;
  };
  return { r, mail, settings, tick, configure, admin, aster, rose, room, path, post, asterKey };
}

it("merges unread mentions, uses the signed-in language, and cancels mail after another device reads", async () => {
  const f = await fixture();
  expect((await f.r.call(f.admin, "GET", "/hub/v1/admin/email")).json.enabled).toBe(false);
  expect((await f.r.call(f.aster, "PUT", "/hub/v1/admin/email", f.settings)).status).toBe(403);
  expect((await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json).toEqual({ enabled: true, mention: true, direct: true, answer: false, lang: "en" });
  await f.post("@Aster No mail before enablement");
  await f.configure();
  expect((await f.r.call(f.aster, "PATCH", "/hub/v1/me/email", { lang: "zh-TW" })).status).toBe(200);
  await f.post("@Aster and @Unlisted first private line");
  await f.post("@Aster second private line");
  const roseMessage = await f.post("@Rose read this on a second device");
  const otherDevice = await f.r.signIn("rose");
  expect((await f.r.call(otherDevice, "POST", f.path + "/read", { upTo: roseMessage })).status).toBe(200);

  await f.tick(14 * minute);
  expect(f.mail.received).toHaveLength(0);
  await f.tick(minute);
  expect(f.mail.received).toHaveLength(1);
  expect(f.mail.received[0]).toMatchObject({ to: "<aster@example.test>", text: expect.stringContaining("提及你 · Hub Admin · Sample Room") });
  const first = f.mail.received[0]!.text;
  expect(first).not.toMatch(/No mail|private line|second device/);
  expect(first).toContain("https://hub.example.test/ui/hub");
  expect((await f.r.call(f.admin, "GET", "/hub/v1/admin/email")).json.skipped).toBe(1);
  const token = /#([\w.\-]+)/.exec(first)?.[1];
  expect(token).toBeTruthy();
  await f.post("@Aster third private line");
  await f.tick(15 * minute);
  expect(f.mail.received).toHaveLength(1);
  expect((await f.r.call(null, "POST", "/hub/v1/email/unsubscribe", { token: token + "X" })).status).toBe(400);
  expect((await f.r.call(null, "GET", "/hub/email/unsubscribe")).status).toBe(200);
  const nodes = Object.fromEntries(["#heading", "#status", "#stop-email", "#open-hub"].map(id => [id, {
    textContent: "", hidden: true, disabled: false, addEventListener: vi.fn(),
  }]));
  const fetch = vi.fn(async (_path, init: RequestInit) => {
    const result = await f.r.call(null, "POST", "/hub/v1/email/unsubscribe", JSON.parse(String(init.body)));
    return { ok: result.status === 200 };
  });
  runInNewContext(readFileSync(new URL("../src/ui/hub-email-unsubscribe.js", import.meta.url), "utf8"), {
    navigator: { language: "zh-TW" }, document: { documentElement: {}, querySelector: (id: string) => nodes[id] },
    location: { hash: `#${token}`, pathname: "/hub/email/unsubscribe" }, history: { replaceState: vi.fn() }, fetch,
  });
  const stop = nodes["#stop-email"]!;
  expect(stop.textContent).toBe("停止這類通知");
  expect(fetch).not.toHaveBeenCalled();
  expect((await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json.mention).toBe(true);
  const click = stop.addEventListener.mock.calls[0]![1];
  await click({ isTrusted: false });
  expect(fetch).not.toHaveBeenCalled();
  await click({ isTrusted: true });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json).toMatchObject({ mention: false, direct: true });
  await f.tick(15 * minute);
  expect(f.mail.received).toHaveLength(1);

  const optedOut = (await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json;
  expect((await f.r.call(f.aster, "PUT", "/hub/v1/me/email", { ...optedOut, mention: true })).status).toBe(200);
  expect((await f.r.call(null, "POST", "/hub/v1/email/unsubscribe", { token })).status).toBe(200);
  expect((await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json.mention).toBe(true);

  await f.post("@Rose a fresh unread mention");
  await f.tick(15 * minute);
  expect(f.mail.received[1]).toMatchObject({ to: "<rose@example.test>", text: expect.stringContaining("Mention · Hub Admin · Sample Room") });
});

it("sends an admin test to the directory address and reports repeated failures without retaining the relay response", async () => {
  const f = await fixture();
  await f.configure({ ...f.settings, enabled: false });
  expect((await f.r.call(f.aster, "POST", "/hub/v1/admin/email/test", {})).status).toBe(403);
  expect((await f.r.call(f.admin, "POST", "/hub/v1/admin/email/test", {})).json).toEqual({ ok: true });
  expect(f.mail.received[0]).toMatchObject({ to: "<admin@example.test>", text: expect.stringContaining("Your Hub can send email") });
  expect((await f.configure({ ...f.settings, user: "test", password: "synthetic-smtp-password" }))).not.toHaveProperty("password");
  const credential = f.r.db.prepare("SELECT credential FROM hub_email_settings").get();
  expect(JSON.stringify(credential)).not.toContain("synthetic-smtp-password");
  expect((await f.r.call(f.admin, "PUT", "/hub/v1/admin/email", { ...f.settings, host: "other.example.test", user: "test" })).status).toBe(400);
  await f.configure();
  f.mail.reject();
  await f.post("@Aster private content only in chat");
  await f.tick(15 * minute);
  await f.tick(30 * minute);
  expect((await f.r.call(f.admin, "GET", "/hub/v1/admin/email")).json.failure).toBeUndefined();
  await f.tick(30 * minute);
  const failure = (await f.r.call(f.admin, "GET", "/hub/v1/admin/email")).json.failure;
  expect(failure).toMatchObject({ reason: "relay", at: expect.any(Number) });
  expect(JSON.stringify(failure)).not.toContain("synthetic relay failure");
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
});

it("uses one-to-one message and answer events, without including the question or answer text", async () => {
  const f = await fixture();
  await f.configure();
  const owner = f.r.addPerson("owner", "Willow");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = f.r.link(fleetId, owner);
  for (const feature of ["direct-posts-v1", "room-post-v1", "room-ask-v1", "welcome-caps-v1"]) (link.features as Set<string>).add(feature);
  await f.r.http.receive(f.r.frame("exposure.snapshot", {
    revision: 1,
    exposures: [{ id: exposureId, fleetId, owner, displayName: "Sample Agent", revision: 1,
      state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }],
  }, link) as never, link);
  const ownerSession = await f.r.signIn("owner");
  const grant = await f.r.call(ownerSession, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login: "aster", days: 7 });
  expect(grant.status).toBe(200);
  const room = await f.r.call(f.aster, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.json.grant.id });
  expect(room.status).toBe(200);
  const roomId = room.json.room.id, path = `/hub/v1/rooms/${roomId}`;

  const answer = async () => {
    const asked = await f.r.call(f.aster, "POST", path + "/messages", { text: "private question", idempotencyKey: randomUUID() });
    expect(asked.status).toBe(200);
    const messageId = asked.json.id, answerId = randomUUID(), text = "private answer";
    const contentDigest = messageContentDigest("answer", text);
    const auth = await f.r.http.receive(f.r.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1,
      phase: "release-answer", answer: { answerId, contentDigest } }, link) as never, link) as any;
    expect(auth.payload.ok).toBe(true);
    await f.r.http.receive(f.r.frame("answer", { messageId, answerId, text, contentDigest, releaseLease: auth.payload.lease }, link) as never, link);
    return messageId;
  };
  const post = async () => {
    const result = await f.r.http.receive(f.r.frame("room.post", { exposureId, room: roomId, text: "private direct message",
      direct: true, idempotencyKey: randomUUID() }, link) as never, link) as any;
    expect(result.payload.ok).toBe(true);
  };

  await answer();
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
  const prefs = { enabled: true, mention: true, direct: true, answer: true, lang: "en" };
  expect((await f.r.call(f.aster, "PUT", "/hub/v1/me/email", prefs)).status).toBe(200);
  const readAnswer = await answer();
  expect((await f.r.call(f.aster, "POST", path + "/read", { upTo: `${readAnswer}:answer` })).status).toBe(200);
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
  await answer();
  await post();
  await f.tick(15 * minute);
  expect(f.mail.received).toHaveLength(1);
  expect(f.mail.received[0]).toMatchObject({ to: "<aster@example.test>" });
  expect(f.mail.received[0]!.text).toContain("Direct message · Sample Agent");
  expect(f.mail.received[0]!.text).toContain("Answer to your question · Sample Agent");
  expect(f.mail.received[0]!.text).not.toContain("private");

  const mime = f.mail.received[0]!.mime.replace(/\r\n[ \t]+/g, " ");
  expect(mime).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click\r?$/im);
  const unsubscribeUrl = new URL(/^List-Unsubscribe:\s*<([^>]+)>/im.exec(mime)![1]!);
  expect(unsubscribeUrl.protocol).toBe("https:");
  const endpoint = f.r.base + unsubscribeUrl.pathname + unsubscribeUrl.search;
  expect((await fetch(endpoint)).status).toBe(200);
  expect((await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json).toMatchObject({ mention: true, direct: true, answer: true });
  expect((await fetch(endpoint, { method: "POST", body: new URLSearchParams({ "List-Unsubscribe": "no" }) })).status).toBe(400);
  const form = new FormData();
  form.set("List-Unsubscribe", "One-Click");
  expect((await fetch(endpoint, { method: "POST", body: form })).status).toBe(200);
  expect((await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json).toMatchObject({ mention: true, direct: false, answer: false });
});

it("persists the queue and rechecks the read cursor after an in-flight directory lookup", async () => {
  const f = await fixture();
  await f.configure();
  const message = await f.post("@Aster a pending mention");
  await worker!.close();
  worker = new HubEmail(new HubCore(f.r.httpDeps, f.r.sql, () => true), f.r.httpDeps.emailKey!);

  const original = f.r.directory.checkEligibility.bind(f.r.directory);
  let start!: () => void, complete!: () => void, held = false;
  const entered = new Promise<void>(resolve => { start = resolve; });
  const release = new Promise<void>(resolve => { complete = resolve; });
  f.r.directory.checkEligibility = async key => {
    if (!held && personKeyString(key) === personKeyString(f.asterKey)) {
      held = true;
      start();
      await release;
    }
    return original(key);
  };
  const delivery = f.tick(15 * minute);
  await entered;
  try {
    expect((await f.r.call(f.aster, "POST", f.path + "/read", { upTo: message })).status).toBe(200);
  } finally {
    complete();
    await delivery;
  }
  expect(f.mail.received).toHaveLength(0);
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
});

it("starts a group answer's unread delay when the answer arrives", async () => {
  const f = await fixture();
  await f.configure();
  const fleetId = randomUUID(), exposureId = randomUUID(), link = f.r.link(fleetId, f.r.admin, 1, ["welcome-caps-v1", "room-ask-v1", "room-answer-buttons-v1", "room-react-ack-v1"]);
  await f.r.http.receive(f.r.frame("exposure.snapshot", {
    revision: 1,
    exposures: [{ id: exposureId, fleetId, owner: f.r.admin, displayName: "Room Agent", revision: 1,
      state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }],
  }, link) as never, link);
  expect((await f.r.call(f.admin, "POST", f.path + "/members", { kind: "agent", id: exposureId })).status).toBe(200);
  expect((await f.r.call(f.aster, "PUT", "/hub/v1/me/email", { enabled: true, mention: true, direct: true, answer: true, lang: "en" })).status).toBe(200);
  expect((await f.r.call(f.aster, "POST", f.path + "/messages", {
    text: "private group question", mentions: [exposureId], idempotencyKey: randomUUID(),
  })).status).toBe(200);
  const questions = () => f.r.sent.flatMap(({ frame }) => frame.type === "room.ask" ? [frame.payload] : []);
  await vi.waitFor(() => expect(questions()).toHaveLength(1));
  const acknowledged = await f.r.http.receive(f.r.frame("room.react", {
    messageId: questions()[0]!.messageId, exposureId, roomId: f.room, emoji: "👍", acknowledge: true,
  }, link) as never, link);
  expect(acknowledged).toMatchObject({ payload: { ok: true, acknowledged: true } });
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
  await f.tick(16 * minute);
  expect(f.mail.received).toHaveLength(0);
  await f.r.http.receive(f.r.frame("room.answer", { messageId: questions()[0]!.messageId, exposureId, roomId: f.room,
    answerId: randomUUID(), text: "private group answer" }, link) as never, link);
  await f.tick(14 * minute);
  expect(f.mail.received).toHaveLength(0);
  await f.tick(minute);
  expect(f.mail.received[0]).toMatchObject({ to: "<aster@example.test>",
    text: expect.stringContaining("Answer to your question · Room Agent · Sample Room") });
  expect(f.mail.received[0]!.text).not.toContain("private group");
});
