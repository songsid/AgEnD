import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { applyHubMigrations } from "../src/hub/db.js";
import { HUB_PENDING_LIMITS } from "../src/hub/audit/pending.js";
import { HUB_EMAIL_ANSWER_MENTIONS_MIGRATION, HUB_EMAIL_MIGRATION } from "../src/hub/email/schema.js";
import { readEmailActivity, recordEmailActivity } from "../src/hub/email/activity.js";
import { HUB_HTTP_MIGRATIONS } from "../src/hub/http/schema.js";
import { HubEmail } from "../src/hub/email/service.js";
import { HubCore } from "../src/hub/http/core.js";
import { sendHubEmail } from "../src/hub/email/transport.js";
import { HubProtocolError } from "../src/hub/validation.js";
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
  const core = new HubCore(r.httpDeps, r.sql, () => true);
  worker = new HubEmail(core, r.httpDeps.emailKey);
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
  return { r, core, mail, settings, tick, configure, admin, aster, rose, room, path, post, asterKey, roseKey };
}

it("M-5863: a change of the e-mail settings is recorded: who, and which parts, never a value; without its record nothing changes", async () => {
  const f = await fixture(), rows = () => f.r.db.prepare("SELECT action, reason, channel, actor_kind, actor_id, target_id, target_person FROM hub_audit_pending ORDER BY sequence").all() as { reason: string }[];
  const put = (cfg: object) => f.r.call(f.admin, "PUT", "/hub/v1/admin/email", cfg), stored = () => f.r.db.prepare("SELECT enabled, config, credential FROM hub_email_settings").get();
  await f.configure();
  expect(rows().map(row => row.reason)).toEqual(["turned-on", "server", "sender"]);
  expect(rows()[0]).toEqual({ action: "settings.email-changed", reason: "turned-on", channel: "web", actor_kind: "person", actor_id: personKeyString(f.r.admin), target_id: null, target_person: null });
  await f.configure(); await f.r.call(f.admin, "GET", "/hub/v1/admin/email");
  expect(rows()).toHaveLength(3);                                      // saved again unchanged, or only read: no event
  await f.configure({ ...f.settings, security: "tls", user: "SECRET-user", password: "SECRET-password" });
  expect(rows().slice(3).map(row => row.reason)).toEqual(["server", "password"]);
  expect((await put({ ...f.settings, enabled: false, language: "zh-TW" })).status).toBe(200);
  expect(rows().slice(5).map(row => row.reason)).toEqual(["turned-off", "server", "password", "language"]);
  expect(JSON.stringify(rows())).not.toMatch(/SECRET|127\.0\.0\.1|hub@example/);
  const before = stored(), count = rows().length;
  expect((await f.r.call(f.aster, "PUT", "/hub/v1/admin/email", f.settings)).status).toBe(403);
  f.r.db.exec("CREATE TRIGGER no_event BEFORE INSERT ON hub_audit_pending BEGIN SELECT RAISE(ABORT, 'refused'); END");
  expect((await put(f.settings)).status).toBeGreaterThanOrEqual(500);
  expect(stored()).toEqual(before); expect(rows()).toHaveLength(count);
});

it("M-5863: with no room for its record, e-mail can still be turned off, and what is missing is counted; every other change is refused", async () => {
  const f = await fixture(), db = f.r.db, put = async (cfg: object) => (await f.r.call(f.admin, "PUT", "/hub/v1/admin/email", cfg)).status;
  const enabled = () => db.prepare("SELECT enabled FROM hub_email_settings").pluck().get(), waiting = () => db.prepare("SELECT COUNT(*) FROM hub_audit_pending").pluck().get();
  const missing = () => db.prepare("SELECT missing FROM hub_audit_gaps WHERE action='settings.email-changed'").pluck().get();
  await f.configure(); await f.post("@Aster a mail is waiting");
  expect(db.prepare("SELECT COUNT(*) FROM hub_email_queue").pluck().get()).toBeGreaterThan(0);
  db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO hub_audit_pending(id, at, action, reason, channel, actor_kind, target_kind)
    SELECT 'full-' || i, 1, 'settings.email-changed', 'server', 'web', 'system', 'settings' FROM n`).run(HUB_PENDING_LIMITS.setting - (waiting() as number));
  expect(await put({ ...f.settings, language: "zh-TW" })).toBe(503); expect(missing()).toBeUndefined();
  expect(await put({ ...f.settings, enabled: false })).toBe(200);
  expect([enabled(), missing(), waiting()]).toEqual([0, 1, HUB_PENDING_LIMITS.setting]);
  expect(db.prepare("SELECT COUNT(*) FROM hub_email_queue").pluck().get()).toBe(0);
  expect(await put({ ...f.settings, enabled: true })).toBe(503);                          // the way back has no record: refused
  expect(await put({ ...f.settings, enabled: false, language: "zh-TW" })).toBe(503);      // off already: this stops nothing
  expect([enabled(), missing()]).toEqual([0, 1]);
});

it("M-5863: turning e-mail off with other changes in the same form goes through too, also when the record itself fails", async () => {
  const f = await fixture(), db = f.r.db; await f.configure();
  db.exec("CREATE TRIGGER no_event BEFORE INSERT ON hub_audit_pending BEGIN SELECT RAISE(ABORT, 'refused'); END");
  expect((await f.r.call(f.admin, "PUT", "/hub/v1/admin/email", { ...f.settings, enabled: false, language: "zh-TW" })).status).toBe(200);
  expect(db.prepare("SELECT enabled FROM hub_email_settings").pluck().get()).toBe(0);
  expect(db.prepare("SELECT missing FROM hub_audit_gaps WHERE action='settings.email-changed'").pluck().get()).toBe(2);
});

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

it("M-5934: unsubscribing turns off exactly the kinds in the link, each with its own statement; another name in it changes nothing", async () => {
  const f = await fixture(), person = personKeyString(f.asterKey), all = { enabled: true, mention: true, direct: true, answer: true, lang: "en" };
  await f.configure();
  const link = (targets: unknown) => (worker as unknown as { token(person: string, targets: unknown): string }).token(person, targets);
  const row = () => f.r.db.prepare("SELECT enabled, mention, direct, answer, mention_rev, direct_rev, answer_rev FROM hub_email_prefs WHERE person=?").get(person) as Record<string, number>;
  const stop = async (targets: unknown) => (await f.r.call(null, "POST", "/hub/v1/email/unsubscribe", { token: link(targets) })).status;
  for (const kind of ["mention", "direct", "answer"]) {
    expect((await f.r.call(f.aster, "PUT", "/hub/v1/me/email", all)).status).toBe(200);
    const before = row();
    expect(await stop([[kind, before[`${kind}_rev`]]])).toBe(200);
    expect(row(), kind).toEqual({ ...before, [kind]: 0, [`${kind}_rev`]: before[`${kind}_rev`]! + 1 });
  }
  const before = row();
  for (const name of ["enabled", "lang", "constructor", "mention=0,enabled"]) expect(await stop([[name, 0]]), name).toBe(400);
  expect(row()).toEqual(before);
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

async function directFixture() {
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
  const grant = await f.r.fixtureGrant(ownerSession, { exposureId, exposureRevision: 1, login: "aster", days: 7 });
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
    return result.payload.messageId as string;
  };

  return { ...f, directPath: path, directRoom: roomId, grantId: grant.json.grant.id as string, answer, directPost: post };
}

it("uses one-to-one message and answer events, without including the question or answer text", async () => {
  const f = await directFixture();
  await f.answer();
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
  const prefs = { enabled: true, mention: true, direct: true, answer: true, lang: "en" };
  expect((await f.r.call(f.aster, "PUT", "/hub/v1/me/email", prefs)).status).toBe(200);
  const readAnswer = await f.answer();
  expect((await f.r.call(f.aster, "POST", f.directPath + "/read", { upTo: `${readAnswer}:answer` })).status).toBe(200);
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
  await f.answer();
  await f.directPost();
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
  const duplicate = new URL(endpoint);
  duplicate.searchParams.append("list", duplicate.searchParams.get("list")!);
  expect((await fetch(duplicate, { method: "POST", body: form })).status).toBe(400);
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

async function groupAnswerFixture(ownAgent = false) {
  const f = await fixture();
  await f.configure();
  const owner = ownAgent ? f.asterKey : f.r.admin;
  const fleetId = randomUUID(), exposureId = randomUUID(), link = f.r.link(fleetId, owner, 1,
    ["welcome-caps-v1", "room-ask-v1", "room-answer-buttons-v1", "room-react-ack-v1"]);
  await f.r.http.receive(f.r.frame("exposure.snapshot", {
    revision: 1,
    exposures: [{ id: exposureId, fleetId, owner, displayName: "Room Agent", revision: 1,
      state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }],
  }, link) as never, link);
  if (ownAgent) expect((await f.r.call(f.admin, "PATCH", f.path, { membersCanAddOwnAgents: true })).status).toBe(200);
  expect((await f.r.call(ownAgent ? f.aster : f.admin, "POST", f.path + "/members", { kind: "agent", id: exposureId })).status).toBe(200);
  const prefs = async (change: { enabled?: boolean; mention?: boolean; answer?: boolean }) => {
    expect((await f.r.call(f.aster, "PUT", "/hub/v1/me/email", {
      enabled: true, mention: true, direct: true, answer: false, lang: "en", ...change,
    })).status).toBe(200);
  };
  const ask = async () => {
    expect((await f.r.call(f.aster, "POST", f.path + "/messages", {
      text: "private group question", mentions: [exposureId], idempotencyKey: randomUUID(),
    })).status).toBe(200);
    const questions = () => f.r.sent.flatMap(({ frame }) => frame.type === "room.ask" ? [frame.payload] : []);
    await vi.waitFor(() => expect(questions()).toHaveLength(1));
    return questions()[0]!.messageId;
  };
  const answer = async (messageId: string, text: string, answerId = randomUUID()) => {
    const result = await f.r.http.receive(f.r.frame("room.answer", { messageId, exposureId, roomId: f.room, answerId, text }, link) as never, link);
    expect(result).toMatchObject({ type: "room.answer-ack", payload: { messageId, answerId } });
    const { reply_id } = f.r.db.prepare("SELECT reply_id FROM hub_room_deliveries WHERE id=?").get(messageId) as { reply_id: string };
    return reply_id;
  };
  return { ...f, exposureId, link, ask, answer, prefs };
}

it("starts a group answer's unread delay when the answer arrives", async () => {
  const f = await groupAnswerFixture();
  await f.prefs({ answer: true });
  const messageId = await f.ask();
  const acknowledged = await f.r.http.receive(f.r.frame("room.react", {
    messageId, exposureId: f.exposureId, roomId: f.room, emoji: "👍", acknowledge: true,
  }, f.link) as never, f.link);
  expect(acknowledged).toMatchObject({ payload: { ok: true, acknowledged: true } });
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
  await f.tick(16 * minute);
  expect(f.mail.received).toHaveLength(0);
  await f.answer(messageId, "private group answer");
  await f.tick(14 * minute);
  expect(f.mail.received).toHaveLength(0);
  await f.tick(minute);
  expect(f.mail.received[0]).toMatchObject({ to: "<aster@example.test>",
    text: expect.stringContaining("Answer to your question · Room Agent · Sample Room") });
  expect(f.mail.received[0]!.text).not.toContain("private group");
});

it.each([false, true])("emails the asker and another mentioned person from the asker's own agent (answer email on: %s)", async answer => {
  const f = await groupAnswerFixture(true);
  await f.prefs({ answer });
  const ask = await f.ask(), answerId = randomUUID(), text = "@Aster and @Rose private answer";
  const message = await f.answer(ask, text, answerId);
  await f.answer(ask, text, answerId);
  const unread = f.r.db.prepare("SELECT person,kind FROM hub_email_unread WHERE message_id=? ORDER BY person").all(message);
  expect(unread).toEqual(expect.arrayContaining([f.asterKey, f.roseKey].map(person => ({
    person: personKeyString(person), kind: "mention",
  }))));
  expect(unread).toHaveLength(2);
  await f.tick(14 * minute);
  expect(f.mail.received).toHaveLength(0);
  await f.tick(minute);
  expect(f.mail.received.map(mail => mail.to).sort()).toEqual(["<aster@example.test>", "<rose@example.test>"]);
  for (const mail of f.mail.received) {
    expect(mail.text).toContain("Mention · Room Agent · Sample Room");
    expect(mail.text).not.toMatch(/Answer to your question|private answer/);
  }
  expect(f.r.db.prepare("SELECT 1 FROM hub_email_queue WHERE message_id=?").get(message)).toBeUndefined();
  await f.tick(31 * minute);
  expect(f.mail.received).toHaveLength(2);
});

it("keeps the opted-in answer email when the asker turns off mentions before delivery", async () => {
  const f = await groupAnswerFixture();
  await f.prefs({ answer: true });
  await f.answer(await f.ask(), "@Aster private answer");
  await f.prefs({ answer: true, mention: false });
  await f.tick(15 * minute);
  expect(f.mail.received).toHaveLength(1);
  expect(f.mail.received[0]).toMatchObject({ to: "<aster@example.test>",
    text: expect.stringContaining("Answer to your question · Room Agent · Sample Room") });
  expect(f.mail.received[0]!.text).not.toContain("Mention ·");
});

it.each(["already read", "left room", "post before join", "audience before join", "archived", "mention off", "email off"])(
  "does not email an answered mention when %s",
  async boundary => {
    const f = await groupAnswerFixture();
    if (boundary === "mention off") await f.prefs({ mention: false });
    if (boundary === "email off") await f.prefs({ enabled: false });
    const message = await f.answer(await f.ask(), "@Aster private answer");
    const row = () => f.r.db.prepare("SELECT 1 FROM hub_email_unread WHERE message_id=?").get(message);
    if (boundary === "mention off" || boundary === "email off") {
      expect(f.r.db.prepare("SELECT 1 FROM hub_email_queue WHERE message_id=?").get(message)).toBeUndefined();
    } else {
      expect(row()).toBeTruthy();
      if (boundary === "already read") {
        expect((await f.r.call(f.aster, "POST", f.path + "/read", { upTo: message })).status).toBe(200);
      } else if (boundary === "archived") {
        expect((await f.r.call(f.admin, "PATCH", f.path, { archived: true })).status).toBe(200);
      } else if (boundary === "left room") {
        const member = f.r.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND subject=?").get(f.room, personKeyString(f.asterKey)) as { id: string };
        expect((await f.r.call(f.admin, "DELETE", f.path + "/members/" + member.id)).status).toBe(200);
      } else {
        const { sequence } = f.r.db.prepare("SELECT sequence FROM hub_room_posts WHERE id=?").get(message) as { sequence: number };
        const joined = sequence + (boundary === "post before join" ? 1 : 0);
        const audience = joined - (boundary === "audience before join" ? 1 : 0);
        f.r.db.prepare("UPDATE hub_room_members SET joined_sequence=? WHERE room_id=? AND subject=?").run(joined, f.room, personKeyString(f.asterKey));
        f.r.db.prepare("UPDATE hub_room_post_lineage SET audience_sequence=? WHERE post_id=?").run(audience, message);
      }
      expect(row()).toBeUndefined();
    }
    await f.tick(15 * minute);
    expect(f.mail.received).toHaveLength(0);
  },
);

it("upgrades the v1 email schema without resetting preferences, queue, relay settings or delivery state", () => {
  const db = new Database(":memory:");
  try {
    const previous = HUB_HTTP_MIGRATIONS.map(m => m.component === HUB_EMAIL_MIGRATION.component ? HUB_EMAIL_MIGRATION : m);
    const next = HUB_HTTP_MIGRATIONS.map(m => m.component === HUB_EMAIL_MIGRATION.component ? HUB_EMAIL_ANSWER_MENTIONS_MIGRATION : m);
    applyHubMigrations(db, previous);
    const key = "corp/" + randomUUID();
    db.prepare("INSERT INTO hub_people(person,realm,object_id,display_name,login_label,status,last_checked_at) VALUES(?,'corp',?,'Aster','aster','active',1)")
      .run(key, key.slice("corp/".length));
    db.prepare("INSERT INTO hub_email_prefs(person,mention,answer,lang) VALUES(?,0,1,'zh-TW')").run(key);
    db.prepare("INSERT INTO hub_email_queue VALUES(?,'answer','fixture-room','fixture-answer',14)").run(key);
    db.prepare("INSERT INTO hub_email_delivery(person,next_at,failures) VALUES(?,17,2)").run(key);
    db.prepare("UPDATE hub_email_settings SET enabled=1,config=?,credential='opaque-envelope',skipped=3").run('{"host":"smtp.example.test"}');
    db.prepare("INSERT INTO hub_group_rooms(id,name,created_by,created_at) VALUES('room','Sample Room',?,1)").run(key);
    db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES('member','room','person',?,'member',0)").run(key);
    const insertPost = db.prepare(`INSERT INTO hub_room_posts
      (id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,digest,mentions,created_at,stage)
      VALUES(?,'room',?,'agent','agent',?,'Sample Agent','fixture','digest','["member"]',1,?)`);
    const state = () => ["settings", "prefs", "queue", "delivery"].map(table => db.prepare(`SELECT * FROM hub_email_${table}`).all());
    db.prepare("UPDATE hub_email_prefs SET mention=1 WHERE person=?").run(key);
    insertPost.run("historical", 1, key, "answered");
    const before = state();
    const version = () => db.prepare("SELECT version FROM hub_schema WHERE component=?").get(HUB_EMAIL_MIGRATION.component);
    expect(version()).toEqual({ version: 1 });
    applyHubMigrations(db, next);
    applyHubMigrations(db, next);
    expect(version()).toEqual({ version: 2 });
    expect(state()).toEqual(before);
    insertPost.run("new-answer", 2, key, "answered");
    insertPost.run("unfinished", 3, key, "not-answered");
    expect(db.prepare("SELECT message_id FROM hub_email_unread WHERE person=? ORDER BY message_id").all(key))
      .toEqual([{ message_id: "new-answer" }]);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(() => applyHubMigrations(db, previous)).toThrow(/s3-email-notifications v2/);
  } finally {
    db.close();
  }
});

it("records each accepted digest by kind, tracks test sends and reports the latest failure immediately", async () => {
  const f = await directFixture();
  const activity = async () => (await f.r.call(f.admin, "GET", "/hub/v1/admin/email")).json.activity;
  expect(await activity()).toEqual({
    lastSentAt: null, sentLast7Days: { mention: 0, direct: 0, answer: 0, test: 0 }, lastFailure: null,
  });
  expect((await f.r.call(f.aster, "GET", "/hub/v1/admin/email")).status).toBe(403);
  expect((await f.r.call(f.aster, "PUT", "/hub/v1/me/email", {
    enabled: true, mention: true, direct: true, answer: true, lang: "en",
  })).status).toBe(200);
  await f.answer();
  await f.directPost();
  await f.post("@Aster a group mention in the same digest");
  await f.post("@Aster a second group mention in the same digest");
  await f.tick(15 * minute);
  const firstSent = f.core.now();
  expect(f.mail.received).toHaveLength(1);
  expect(await activity()).toEqual({
    lastSentAt: firstSent, sentLast7Days: { mention: 1, direct: 1, answer: 1, test: 0 }, lastFailure: null,
  });
  await f.tick(minute);
  expect((await f.r.call(f.admin, "POST", "/hub/v1/admin/email/test", {})).json).toEqual({ ok: true });
  const lastSentAt = f.core.now();
  f.mail.reject();
  await f.tick(minute);
  expect((await f.r.call(f.admin, "POST", "/hub/v1/admin/email/test", {})).json).toEqual({ ok: false, reason: "relay" });
  const testFailedAt = f.core.now();
  expect(await activity()).toEqual({
    lastSentAt, sentLast7Days: { mention: 1, direct: 1, answer: 1, test: 1 }, lastFailure: { reason: "relay", at: testFailedAt },
  });
  await f.post("@Aster a failed notification");
  await f.tick(30 * minute);
  const lastFailedAt = f.core.now();
  expect((await f.r.call(f.admin, "GET", "/hub/v1/admin/email")).json.failure).toBeUndefined();
  expect(await activity()).toEqual({
    lastSentAt, sentLast7Days: { mention: 1, direct: 1, answer: 1, test: 1 }, lastFailure: { reason: "relay", at: lastFailedAt },
  });
  expect(f.r.db.prepare("SELECT SUM(sent) AS sent,SUM(failed) AS failed FROM hub_email_daily WHERE kind='test'").get())
    .toEqual({ sent: 1, failed: 1 });
  expect(f.r.db.prepare("SELECT SUM(sent) AS sent,SUM(failed) AS failed FROM hub_email_daily WHERE kind='mention'").get())
    .toEqual({ sent: 1, failed: 1 });
  await f.configure();
  await f.r.restartHttp();
  expect(await activity()).toMatchObject({ lastSentAt, lastFailure: { reason: "relay", at: lastFailedAt } });
});

it("reads the latest seven UTC dates and prunes older daily activity even with SMTP disabled", async () => {
  const f = await fixture();
  const day = 86_400_000, midnight = Math.floor(f.core.now() / day) * day, currentDay = midnight / day;
  f.r.db.transaction(() => {
    recordEmailActivity(f.r.db, midnight - 30 * day, ["mention"]);
    recordEmailActivity(f.r.db, midnight - 29 * day, ["mention"]);
    recordEmailActivity(f.r.db, midnight - 6 * day - 1, ["direct"]);
    recordEmailActivity(f.r.db, midnight - 6 * day, ["direct"]);
    recordEmailActivity(f.r.db, midnight, ["test"]);
    recordEmailActivity(f.r.db, midnight + day, ["test"]);
  })();
  await f.tick();
  const result = (await f.r.call(f.admin, "GET", "/hub/v1/admin/email")).json;
  expect(result.enabled).toBe(false);
  expect(result.activity.sentLast7Days).toEqual({ mention: 0, direct: 1, answer: 0, test: 1 });
  expect(f.r.db.prepare("SELECT MIN(day) AS day FROM hub_email_daily").get()).toEqual({ day: currentDay - 29 });
  expect(result.activity.lastSentAt).toBe(midnight + day);
});

it.each([HUB_EMAIL_MIGRATION, HUB_EMAIL_ANSWER_MENTIONS_MIGRATION])(
  "preserves existing email data upgrading from schema v$version and persists aggregate-only activity after reopen",
  migration => {
    const scratch = mkdtempSync(join(tmpdir(), "hub-email-activity-"));
    const path = join(scratch, "hub.sqlite");
    let db = new Database(path);
    try {
      const previous = HUB_HTTP_MIGRATIONS.map(m => m.component === migration.component ? migration : m);
      applyHubMigrations(db, previous);
      db.prepare("UPDATE hub_email_settings SET enabled=1,skipped=5,failure='relay',failed_at=3").run();
      db.prepare("INSERT INTO hub_email_queue VALUES('example-person','answer','example-room','example-message',4)").run();
      applyHubMigrations(db, HUB_HTTP_MIGRATIONS);
      expect(readEmailActivity(db, 10)).toEqual({
        lastSentAt: null, sentLast7Days: { mention: 0, direct: 0, answer: 0, test: 0 }, lastFailure: { reason: "relay", at: 3 },
      });
      expect(db.prepare("SELECT enabled,skipped FROM hub_email_settings").get()).toEqual({ enabled: 1, skipped: 5 });
      expect(db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 1 });
      db.transaction(() => {
        recordEmailActivity(db, 5, ["mention", "mention", "answer"]);
        recordEmailActivity(db, 6, ["test"], "tls");
        recordEmailActivity(db, 5, ["direct"], "relay");
      })();
      db.close();
      db = new Database(path);
      applyHubMigrations(db, HUB_HTTP_MIGRATIONS);
      expect(readEmailActivity(db, 10)).toEqual({
        lastSentAt: 5, sentLast7Days: { mention: 1, direct: 0, answer: 1, test: 0 }, lastFailure: { reason: "tls", at: 6 },
      });
      const columns = (table: string) => (db.pragma(`table_info(${table})`) as { name: string }[]).map(column => column.name);
      expect(columns("hub_email_activity")).toEqual(["id", "last_sent_at", "last_failure", "last_failed_at"]);
      expect(columns("hub_email_daily")).toEqual(["day", "kind", "sent", "failed"]);
      expect(() => applyHubMigrations(db, previous)).toThrow(/s3-email-notifications v3/);
    } finally {
      db.close();
      rmSync(scratch, { recursive: true });
    }
  },
);

it.each(["closed room", "ineligible owner", "read permission removed", "proof retired before send"])(
  "does not mail a queued direct post after access changes: %s",
  async scenario => {
    const f = await directFixture();
    await f.answer();
    await f.directPost();
    const count = () => f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue WHERE room_id=?").get(f.directRoom);
    expect(count()).toEqual({ count: 1 });

    if (scenario === "closed room") {
      // Exercise the closed-room filter independently of grant revocation.
      f.r.db.prepare("UPDATE hub_rooms SET state='closed' WHERE id=?").run(f.directRoom);
      expect(f.r.db.prepare("SELECT 1 FROM hub_email_unread WHERE room_id=?").get(f.directRoom)).toBeUndefined();
    } else if (scenario === "ineligible owner") {
      f.r.setEligible("owner", false); await f.r.refreshPerson("owner");
    } else if (scenario === "read permission removed") {
      f.r.db.prepare("UPDATE hub_grants SET permissions=? WHERE id=?").run(JSON.stringify(["ask"]), f.grantId);
    } else {
      const prepare = f.core.exposureGrant.bind(f.core);
      const proof = vi.spyOn(f.core, "exposureGrant").mockImplementation(async (...args) => {
        const permit = await prepare(...args);
        return { ...permit, assertCurrent() { throw new HubProtocolError("revoked"); } };
      });
      await f.tick(15 * minute);
      expect(proof).toHaveBeenCalledTimes(1);
      expect(f.mail.received).toHaveLength(0);
      return;
    }

    await f.tick(15 * minute);
    expect(f.mail.received).toHaveLength(0);
    if (scenario === "ineligible owner") expect(count()).toEqual({ count: 0 });
  },
);

it("drops pending email if the directory returns another person's identity", async () => {
  const f = await fixture();
  await f.configure();
  await f.post("@Aster a queued mention");
  const original = f.r.directory.checkEligibility.bind(f.r.directory);
  f.r.directory.checkEligibility = async key => original(
    personKeyString(key) === personKeyString(f.asterKey) ? f.roseKey : key,
  );
  await f.tick(15 * minute);
  expect(f.mail.received).toHaveLength(0);
  expect(f.r.db.prepare("SELECT count(*) AS count FROM hub_email_queue").get()).toEqual({ count: 0 });
});

it.each(["archive", "post sequence", "audience sequence"])("keeps a queued group mention out of mail after a room visibility change: %s", async boundary => {
  const f = await fixture();
  await f.configure();
  const message = await f.post("@Aster a queued mention");
  expect(f.r.db.prepare("SELECT 1 FROM hub_email_unread WHERE message_id=?").get(message)).toBeTruthy();

  if (boundary === "archive") {
    expect((await f.r.call(f.admin, "PATCH", f.path, { archived: true })).status).toBe(200);
  } else {
    // Emulate a retained row across a roster change. Isolate each floor while leaving the unread cursor unchanged.
    const { sequence } = f.r.db.prepare("SELECT sequence FROM hub_room_posts WHERE id=?").get(message) as { sequence: number };
    const joined = sequence + (boundary === "post sequence" ? 1 : 0);
    const audience = joined + (boundary === "audience sequence" ? -1 : 0);
    f.r.db.prepare("UPDATE hub_room_members SET joined_sequence=? WHERE room_id=? AND kind='person' AND subject=?").run(joined, f.room, personKeyString(f.asterKey));
    f.r.db.prepare(`INSERT INTO hub_room_post_lineage(post_id,root_id,depth,audience_sequence) VALUES(?,?,0,?)
      ON CONFLICT(post_id) DO UPDATE SET audience_sequence=excluded.audience_sequence`).run(message, message, audience);
  }
  await f.tick(15 * minute);
  expect(f.mail.received).toHaveLength(0);
});

it.each(["group", "direct"])("clears pending %s mail at opt-out and excludes stale rows while opted out", async kind => {
  const f = await directFixture();
  if (kind === "direct") await f.answer();
  const message = kind === "group" ? await f.post("@Aster a queued mention") : await f.directPost();
  const pending = f.r.db.prepare("SELECT person,kind,room_id,message_id,at FROM hub_email_queue WHERE message_id=?");
  const row = pending.get(message) as { person: string; kind: string; room_id: string; message_id: string; at: number };
  expect(row).toBeTruthy();
  const prefs = (await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json;
  expect((await f.r.call(f.aster, "PUT", "/hub/v1/me/email", { ...prefs, enabled: false })).status).toBe(200);
  expect(pending.get(message)).toBeUndefined();

  f.r.db.prepare("INSERT INTO hub_email_queue(person,kind,room_id,message_id,at) VALUES(?,?,?,?,?)")
    .run(row.person, row.kind, row.room_id, row.message_id, row.at);
  await f.tick(15 * minute);
  expect(f.mail.received).toHaveLength(0);
});

it("discards pending emails when SMTP is disabled, even if it is turned back on before delivery", async () => {
  const f = await fixture();
  await f.configure();
  const message = await f.post("@Aster a queued mention");
  const pending = f.r.db.prepare("SELECT 1 FROM hub_email_queue WHERE message_id=?");
  expect(pending.get(message)).toBeTruthy();
  await f.configure({ ...f.settings, enabled: false });
  expect(pending.get(message)).toBeUndefined();
  await f.configure();
  await f.tick(15 * minute);
  expect(f.mail.received).toHaveLength(0);
});

it("requires TLS before authenticating when the relay advertises AUTH but no STARTTLS", async () => {
  const relay = smtp = await fakeSmtp({ advertiseAuth: true });
  await expect(sendHubEmail({
    host: "127.0.0.1", port: relay.port, security: "starttls", user: "fixture", sender: "hub@example.test",
  }, "synthetic-smtp-password", {
    to: "aster@example.test", subject: "Test", text: "Synthetic text",
  })).rejects.toMatchObject({ code: "ETLS" });
  expect(relay.commands).toEqual(["STARTTLS"]);
  expect(relay.received).toHaveLength(0);
});

it("keeps legacy email settings on follow and restricts language changes to admins", async () => {
  const f = await fixture(), path = "/hub/v1/admin/email";
  const read = async () => (await f.r.call(f.admin, "GET", path)).json.language;
  expect(await read()).toBe("follow");
  const { enabled, ...legacy } = f.settings;
  f.r.db.prepare("UPDATE hub_email_settings SET enabled=?, config=? WHERE id=1").run(+enabled, JSON.stringify(legacy));
  expect(await read()).toBe("follow");
  const forced = { ...f.settings, language: "zh-TW" };
  expect((await f.r.call(f.aster, "PUT", path, forced)).status).toBe(403);
  expect((await f.r.call(f.admin, "PUT", path, { ...forced, language: "zh" })).status).toBe(400);
  expect(await read()).toBe("follow");
  await f.configure(forced);
  await f.configure(); // an older admin form omits the new field
  await f.r.restartHttp();
  expect(await read()).toBe("zh-TW");
  expect((await f.r.call(f.admin, "POST", path + "/test", {})).json.ok).toBe(true);
  expect(f.mail.received[0]!.text).toContain("你的 Hub 可以寄送電子郵件。");
});

it.each(["zh-TW", "en"] as const)("applies %s to queued mail, then restores the person's latest language", async language => {
  const f = await fixture(), personal = language === "en" ? "zh-TW" : "en";
  await f.configure();
  await f.post("@Aster before the change");
  const setLanguage = (lang: string) => f.r.call(f.aster, "PATCH", "/hub/v1/me/email", { lang });
  expect((await setLanguage(language)).status).toBe(200);
  const forced = { ...f.settings, language };
  expect((await f.configure(forced)).language).toBe(language);
  expect((await setLanguage(personal)).status).toBe(200);
  await f.tick(15 * minute);
  const check = (index: number, lang: string) => {
    const message = f.mail.received[index]!;
    expect(message.subject).toBe(lang === "en" ? "[Team Hub] Hub Admin mentioned you in Sample Room" : "[Team Hub] Hub Admin 在「Sample Room」提及你");
    expect(message.html).toContain(`<html lang="${lang}">`);
    expect(message.html).toContain(`href="https://hub.example.test/ui/hub?room=${f.room}"`);
    expect(message.mime).toMatch(/Content-Type: multipart\/alternative/i);
    expect(message.mime).toContain('From: "Team Hub (AgEnD Hub)" <hub@example.test>');
    for (const phrase of lang === "en"
      ? ["You have unread activity", "Mention ·", "Open Hub:", "Turn off emails for (Mention)", "Please don't reply."]
      : ["你的 Hub 有未讀動態。", "提及你 ·", "開啟 Hub:", "關閉這類電子郵件通知 (提及你)", "這是自動通知，請勿回覆。"]) {
      expect(message.text).toContain(phrase);
    }
  };
  check(0, language);
  expect((await f.r.call(f.aster, "GET", "/hub/v1/me/email")).json.lang).toBe(personal);
  await f.post("@Aster another mention");
  const follow = { ...f.settings, language: "follow" };
  await f.configure(follow);
  await f.tick(30 * minute);
  check(1, personal);
});

it("keeps the display name on legacy saves, sends it with the original address and allows clearing it", async () => {
  const f = await fixture();
  const custom = { ...f.settings, senderName: "Studio Notices" };
  expect((await f.configure(custom)).defaultSenderName).toBe("Team Hub (AgEnD Hub)");
  expect((await f.configure()).senderName).toBe(custom.senderName);
  expect((await f.r.call(f.admin, "PUT", "/hub/v1/admin/email", { ...custom, senderName: "X\r\nBcc: x@example.test" })).status).toBe(400);
  await f.post("@Aster private content");
  await f.tick(15 * minute);
  const message = f.mail.received[0]!;
  expect(message.mime).toContain("From: Studio Notices <hub@example.test>");
  expect(message.html).not.toContain("private content");
  expect(message.html).toContain(message.text.match(/https:\/\/hub.example.test\/hub\/email\/unsubscribe#[^\s]+/)![0]);
  const cleared = { ...custom, senderName: " " };
  expect((await f.configure(cleared)).senderName).toBe("");
});

it("sends the need only to the owner, and the decision back to the requester", async () => {
  const f = await fixture();
  await f.configure();
  const path = "/hub/v1/access-requests";
  const ask = await f.r.call(f.aster,"POST",path,{owner:f.roseKey,days:1,need:"Review the plan"});
  expect(ask.status).toBe(200);
  await f.tick();
  expect(f.mail.received[0]).toMatchObject({to:"<rose@example.test>",text:expect.stringContaining("Review the plan")});
  expect(f.mail.received[0]!.text).toContain(ask.json.id);
  expect((await f.r.call(f.rose,"POST",path+"/"+ask.json.id,{action:"decline"})).status).toBe(200);
  await f.tick(); await f.tick();
  expect(f.mail.received).toHaveLength(2);
  expect(f.mail.received[1]).toMatchObject({to:"<aster@example.test>",text:expect.stringContaining("declined your request")});
  expect(f.mail.received[1]!.text).not.toContain("Review the plan");
});

it("names only grants still open at mail delivery and at notice read", async () => {
  const f = await fixture();
  await f.configure();
  const owner = f.roseKey, fleetId = randomUUID(), link = f.r.link(fleetId, owner);
  const exposures = ["Visible", "Withdrawn"].map(displayName => ({
    id: randomUUID(), fleetId, owner, displayName, revision: 1, state: "published", dataViewId: "v",
    allowedTools: [], policyDigest: "b".repeat(64),
  }));
  await f.r.http.receive(f.r.frame("exposure.snapshot", {revision: 1, exposures}, link) as never, link);
  const path = "/hub/v1/access-requests";
  const ask = await f.r.call(f.aster, "POST", path, { owner, days: 7, need: "Review my work" });
  expect(ask.status).toBe(200);
  const agents = exposures.map(({ id, revision }) => ({ id, revision }));
  expect((await f.r.call(f.rose, "POST", path + "/" + ask.json.id, { action: "allow", days: 1, agents })).status).toBe(200);
  f.r.db.prepare("UPDATE hub_grants SET state='revoked' WHERE exposure_id=?").run(exposures[1]!.id);
  await f.tick();
  expect(f.mail.received).toHaveLength(1);
  expect(f.mail.received[0]).toMatchObject({ to: "<aster@example.test>", text: expect.stringContaining("Visible") });
  expect(f.mail.received[0]!.text).not.toContain("Withdrawn");
  expect((await f.r.call(f.aster, "GET", path)).json.requests).toMatchObject([{ state: "allowed", agents: ["Visible"] }]);
});

it("keeps note URLs inert and strips controls and bidi overrides from the sender and note", async () => {
  const f = await fixture();
  await f.configure();
  const need = "Draft\u202e\nhttps://example.test/path www.sample.test mailto:a@example.test";
  const ask = await f.r.call(f.aster, "POST", "/hub/v1/access-requests", { owner: f.roseKey, days: 7, need });
  expect(ask.status).toBe(200);
  f.r.db.prepare("UPDATE hub_people SET display_name=? WHERE person=?").run("A\u2067ster\rName", personKeyString(f.asterKey));
  await f.tick();
  const msg = f.mail.received[0]!;
  expect(msg.text).toContain("A ster Name");
  expect(msg.text).toContain("Draft  https[:]//example[.]test/path");
  expect(msg.text).not.toMatch(/sample\.test|example\.test\/path|mailto:|\u2067|\u202e/);
  expect(msg.text).toContain("https://hub.example.test/ui/hub?view=notices&request=" + ask.json.id);
  expect(msg.html || "").not.toContain("example.test/path");
});

it("does not bypass directory admission when looking up a fresh delivery address", async () => {
  const f = await fixture();
  await f.configure();
  const check = vi.spyOn(f.r.directory, "checkEligibility");
  const fence = { current: () => true, requestId: "occupied" };
  let release!: () => void;
  const wait = new Promise<void>(resolve => release = resolve);
  const full = Array.from({ length: 4 }, () => f.core.readDirectory(f.asterKey, fence, () => wait));
  try {
    expect(await worker!.test(personKeyString(f.asterKey), { assertCurrent() {} })).toEqual({ ok: false, reason: "directory" });
    expect(check).not.toHaveBeenCalled();
    expect(f.mail.received).toHaveLength(0);
  } finally { release(); await Promise.all(full); }
});
