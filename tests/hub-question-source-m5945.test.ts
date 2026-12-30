/**
 * M-5945: how a one-to-one question entered the Hub, signed beside its identity (question-source-v2). Actual Hub HTTP and
 * SQLite, real member links, and the Fleet's own admission and journal; fixture names only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createPrivateKey, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hubRig } from "./helpers/hub-rig.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubMemberAdmissionAdapter } from "../src/hub/admission.js";
import { buttonsDigest } from "../src/hub/buttons-model.js";
import { createMemberReceive } from "../src/hub/compose/member.js";
import { issuerKeyId, messageContentDigest, operationDigest, sha256, signAsker, signQuestionSource, verifyAsker, verifyQuestionSource } from "../src/hub/identity.js";
import { HUB_MEMBER_JOURNAL_MIGRATION, HubMemberJournal, migrateHubMemberJournal } from "../src/hub/member-journal.js";
import type { HubMemberProfile } from "../src/hub/profile.js";
import { HUB_HEADER_FEATURES, HUB_OPTIONAL_CAPABILITIES, HUB_WELCOME_WIDE_CAPABILITY, encodeServerFrame, parseServerFrame, questionSchema } from "../src/hub/protocol.js";
import { HUB_QUESTION_SOURCE_CAPABILITY, questionEntry, sourceFor, storedSource, type HubQuestionSourceKind } from "../src/hub/question-source.js";
import { HubSessions } from "../src/hub/sessions.js";
import type { HubAnswerButtons, HubAskerEnvelope, HubAuthorizationRequest, HubQuestion } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let r: Rig | undefined;
const rigs: Awaited<ReturnType<typeof hubRig>>[] = [], dbs: Database.Database[] = [];
afterEach(async () => { vi.restoreAllMocks(); await r?.close(); r = undefined; for (const x of rigs.splice(0)) await x.close(); for (const d of dbs.splice(0)) d.close(); });

const CAP = HUB_QUESTION_SOURCE_CAPABILITY, base = ["buttons-v1", "welcome-caps-v1"];
async function world(features = [...base, CAP]) {
  r = await s3bRig();
  const owner = r.addPerson("olivia", "Olivia"); r.addPerson("alex", "Alex");
  const fleetId = randomUUID(), exposureId = randomUUID(); let epoch = 1, link = r.link(fleetId, owner, epoch, features);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Desk", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("olivia"), a = await r.signIn("alex"), g = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "alex", days: 7 });
  const room = (await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: g.json.grant.id })).json.room.id as string;
  const post = (body: Record<string, unknown>, headers: Record<string, string> = {}) => r!.call(a, "POST", `/hub/v1/rooms/${room}/messages`, { idempotencyKey: randomUUID(), mentions: [], ...body }, headers);
  const ask = async (text: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) => { const got = await post({ text, ...body }, headers); expect(got.status).toBe(200); return got.json.id as string; };
  /** The questions with this text as they went to the Fleet, through the wire's own encoding, each checked as the Fleet checks it. */
  const sent = async (text: string, times = 1) => {
    const all = () => r!.sent.map(s => s.frame).filter(f => f.type === "question" && (f.payload as HubQuestion).text.includes(text));
    await vi.waitFor(() => expect(all().length).toBeGreaterThanOrEqual(times));
    return all().map(f => (parseServerFrame(encodeServerFrame(f as never)) as { payload: HubQuestion }).payload);
  };
  const source = (q: HubQuestion) => {
    const now = q.identity.issuedAt;
    const e = verifyAsker(q.identity, q.text, { hubId: r!.hubId, issuerKeyId: r!.issuer.keyId, issuerPublicKey: r!.keys.publicKey, fleetId, owner, revocationVersion: q.identity.revocationVersion, now });
    return verifyQuestionSource(q.source, e, r!.keys.publicKey).source;
  };
  const buttons = async (messageId: string, poll?: NonNullable<HubAnswerButtons["poll"]>) => {
    const b: HubAnswerButtons = { id: randomUUID().replaceAll("-", ""), labels: ["Yes", "No"], values: ["yes", "no"], ...(poll ? { poll } : {}) };
    const answerId = randomUUID(), text = "Choose", contentDigest = messageContentDigest("answer", text, { buttonsDigest: buttonsDigest(b) });
    const ok = await r!.http.receive(r!.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest } }, link) as never, link) as any;
    await r!.http.receive(r!.frame("answer", { messageId, answerId, text, contentDigest, buttons: b, releaseLease: ok.payload.lease }, link) as never, link);
    return b;
  };
  const click = (b: HubAnswerButtons, input: Record<string, unknown>) => r!.call(a, "POST", `/hub/v1/rooms/${room}/buttons`, { setId: b.id, idempotencyKey: randomUUID(), ...input });
  const drop = () => { link.alive = false; };
  const reconnect = async (next = features) => { link = r!.link(fleetId, owner, ++epoch, next); await r!.http.receive(r!.frame("reconcile", { afterReceiptSequence: 0, messages: [] }, link) as never, link); };
  const entry = (id: string) => (r!.db.prepare("SELECT entry FROM hub_messages WHERE id=?").get(id) as { entry: string | null }).entry;
  return { a, room, post, ask, sent, source, buttons, click, drop, reconnect, entry };
}

describe("what the Hub records and signs", () => {
  it("a question from the signed-in page is one from the page, whatever the page says about it", async () => {
    const w = await world();
    const id = await w.ask("Plain"); expect(w.entry(id)).toBe("web-session"); expect(w.source((await w.sent("Plain"))[0]!)).toBe("web-session");
    const claimed = await w.ask("Claimed", { source: "ai-app", entry: "ai-app", application: { id: "x", name: "x" }, door: "x" }, { "x-agend-source": "ai-app" });
    expect(w.entry(claimed)).toBe("web-session"); expect(w.source((await w.sent("Claimed"))[0]!)).toBe("web-session");
  });

  it("only the page's own sign-in check says so, and an AI app's grant always wins", async () => {
    await world();
    const context = new HubSessions({ deps: r!.httpDeps, now: () => Date.now() } as never).context({ headers: {} } as never);
    expect(questionEntry(context)).toBe("web-session");
    expect(questionEntry({ ...context, application: { id: "app", name: "App" } })).toBe("ai-app");
    expect(questionEntry({ application: { id: "app", name: "App" } })).toBe("ai-app");
    expect(questionEntry({})).toBeNull();
    for (const other of [null, undefined, "", "web", "unknown", "WEB-SESSION"]) expect(storedSource(other)).toBe("unknown");
  });

  it("a button is the asker's press on the page; a poll's result is the Hub's own and proves nothing", async () => {
    const w = await world(), first = await w.ask("First");
    expect((await w.click(await w.buttons(first), { index: 0 })).status).toBe(200);
    expect(w.source((await w.sent("[button] Yes"))[0]!)).toBe("web-session");
    const second = await w.ask("Second"), poll = await w.buttons(second, { seconds: 10, multi: false, reveal: "close", showVoters: true, question: "Pick" });
    expect((await w.click(poll, { options: [0] })).status).toBe(200);
    expect(w.source((await w.sent("[poll results]"))[0]!)).toBe("unknown");
  });

  it("a retry changes nothing, and a question sent again keeps it, signed anew with the new envelope", async () => {
    const w = await world(), key = randomUUID(), id = await w.ask("Again", { idempotencyKey: key });
    const again = await w.post({ text: "Again", idempotencyKey: key }); expect(again.json.id).toBe(id);
    const [one] = await w.sent("Again"); w.drop(); await w.reconnect();
    const two = (await w.sent("Again", 2)).at(-1)!;
    expect(two.identity.nonce).not.toBe(one!.identity.nonce); expect([w.source(one!), w.source(two)]).toEqual(["web-session", "web-session"]);
    expect(() => verifyQuestionSource(one!.source, two.identity, r!.keys.publicKey)).toThrow("denied");
  });

  it("a question from before this version stays unknown: having no AI app's record does not make it the page's", async () => {
    const w = await world(); w.drop(); const id = await w.ask("Old"); r!.db.prepare("UPDATE hub_messages SET entry=NULL WHERE id=?").run(id);
    await w.reconnect(); expect(w.source((await w.sent("Old"))[0]!)).toBe("unknown");
  });

  it("a Fleet that never agreed gets the question exactly as before", async () => {
    const w = await world(base); await w.ask("Before"); const [q] = await w.sent("Before");
    expect(q).not.toHaveProperty("source"); expect(questionSchema.omit({ source: true }).strict().safeParse(q).success).toBe(true);
  });

  it("a Hub that agreed but can't sign it sends nothing, never a question without it", () => {
    expect(() => sourceFor({ features: new Set([CAP]) }, {}, {} as never, "web-session")).toThrow("incompatible");
    expect(sourceFor({ features: new Set() }, {}, {} as never, "web-session")).toEqual({});
  });
});

/** A Fleet's own admission and journal over one database. */
function fleet() {
  const db = new Database(":memory:"); dbs.push(db); migrateHubMemberJournal(db);
  const keys = generateKeyPairSync("ed25519"), owner = { realm: "directory", objectId: randomUUID() }, now = 1_800_000_000_000; let floor = 0;
  const profile: HubMemberProfile = { v: 1, hub: { hubId: randomUUID(), memberOrigin: "https://hub.test", webOrigin: "https://web.test", spkiSha256: "a".repeat(64), issuerPublicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString() },
    owner, fleetId: randomUUID(), credential: "a".repeat(64), certificatePem: "unused", issuerKeyId: issuerKeyId(keys.publicKey) };
  const exposureId = randomUUID(), text = "What is next?";
  const envelope = (over: Partial<HubAskerEnvelope> = {}) => signAsker({ v: 1, issuer: profile.hub.hubId, issuerKeyId: profile.issuerKeyId, messageId: randomUUID(), asker: owner, owner, destinationFleetId: profile.fleetId, exposureId, roomId: randomUUID(),
    grantId: randomUUID(), grantRevision: 1, exposureRevision: 1, revocationVersion: 1, contentDigest: sha256(text), issuedAt: now, expiresAt: now + 60_000, nonce: randomBytes(32).toString("hex"), ...over }, keys.privateKey);
  const question = (source?: HubQuestionSourceKind, identity = envelope()): HubQuestion => ({ text, identity, ...(source ? { source: signQuestionSource(identity, source, keys.privateKey) } : {}) });
  const handed: HubQuestion[] = [];
  const outbox = { insert: (_db: Database.Database, q: HubQuestion) => { handed.push(q); return randomUUID(); }, lookup: () => null };
  const options = { hubId: profile.hub.hubId, encryptionKey: randomBytes(32), floor: { read: () => floor, raise: (n: number) => { floor = n; } }, outbox, now: () => now };
  const journal = new HubMemberJournal(db, options); journal.initialize();
  const authorize = async (q: HubAuthorizationRequest) => ({ decisionId: randomUUID(), messageId: q.messageId, operationId: q.operationId, phase: q.phase, operationDigest: operationDigest(q), exposureRevision: 1, revocationVersion: 1, linkEpoch: 1, expiresAt: now + 5_000 });
  const admission = new HubMemberAdmissionAdapter({ journal, transport: { start: async () => {}, send: async () => {}, authorize, close: async () => {} } as never, binding: () => ({ profile, linkEpoch: 1, revocationVersion: 1, current: () => true }),
    exposure: () => ({ id: exposureId, fleetId: profile.fleetId, owner, displayName: "Desk", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }), fenceLocal: () => {}, hold: () => {}, now: () => now });
  const issuer = { issuerKeyId: profile.issuerKeyId, issuerPublicKey: keys.publicKey }, of = (q: HubQuestion, j = journal) => j.questionSource(q.identity.messageId, issuer);
  const resigned = (q: HubQuestion) => { const { signature: _, ...rest } = q.identity; return signAsker({ ...rest, nonce: randomBytes(32).toString("hex") }, keys.privateKey); };
  return { db, keys, options, journal, admission, envelope, question, handed, issuer, of, resigned, reopen: () => new HubMemberJournal(db, options) };
}

describe("what the Fleet checks", () => {
  it("the statement fits one envelope: no other source, field, question, sending or key", () => {
    const f = fleet(), q = f.question("ai-app"), key = f.keys.publicKey, e = q.identity;
    expect(verifyQuestionSource(q.source, e, key).source).toBe("ai-app");
    for (const source of ["web-session", "unknown"]) expect(() => verifyQuestionSource({ ...q.source, source }, e, key), source).toThrow("denied");
    const other: Record<string, unknown> = { asker: { ...e.asker, objectId: randomUUID() }, owner: { ...e.owner, realm: "other" }, grantRevision: 2, exposureRevision: 2, revocationVersion: 2, contentDigest: "c".repeat(64), issuedAt: e.issuedAt + 1, expiresAt: e.expiresAt + 1, nonce: "d".repeat(64), issuerKeyId: "e".repeat(64), signature: f.envelope().signature };
    for (const id of ["issuer", "messageId", "destinationFleetId", "exposureId", "roomId", "grantId"]) other[id] = randomUUID();
    expect(Object.keys(other).sort()).toEqual(Object.keys(e).filter(k => k !== "v").sort());   // a new field needs its line here
    for (const [field, value] of Object.entries(other)) expect(() => verifyQuestionSource(q.source, { ...e, [field]: value } as never, key), field).toThrow("denied");
    expect(() => verifyQuestionSource(q.source, e, generateKeyPairSync("ed25519").publicKey)).toThrow("denied");
    expect(() => verifyQuestionSource({ v: 2, source: "ai-app", signature: e.signature }, e, key)).toThrow("denied");   // v1's own signature is no statement
    for (const bad of [undefined, null, { ...q.source, v: 1 }, { ...q.source, source: "web" }, { ...q.source, extra: 1 }, { v: 2, source: "ai-app" }]) expect(() => verifyQuestionSource(bad, e, key)).toThrow();
  });

  it.each(["web-session", "ai-app", "unknown"] as const)("a signed %s is kept with the question, also after a restart", async source => {
    const f = fleet(), q = f.question(source); expect((await f.admission.admit(q)).stage).toBe("queued");
    expect([f.of(q), f.of(q, f.reopen())]).toEqual([source, source]); expect(f.handed).toHaveLength(1);
  });

  it("a changed statement is refused like a forged question, on the refusal path too, and nothing is kept", async () => {
    const f = fleet(), q = f.question("ai-app"), forged = { ...q, source: { ...q.source!, source: "web-session" as const } };
    await expect(f.admission.admit(forged)).rejects.toThrow("denied"); expect(() => f.admission.rejectAdmission(forged, "rejected")).toThrow("denied");
    expect(f.handed).toEqual([]); expect(f.db.prepare("SELECT (SELECT COUNT(*) FROM hub_member_messages)+(SELECT COUNT(*) FROM hub_member_question_sources) AS n").get()).toEqual({ n: 0 });
  });

  it("a question that first came without a statement is never raised by a later one", async () => {
    const f = fleet(), q = f.question(); await f.admission.admit(q); expect(f.of(q)).toBe("unknown");
    const receipt = await f.admission.admit(f.question("web-session", f.resigned(q))); expect(receipt.stage).toBe("queued");
    expect(f.of(q)).toBe("unknown"); expect(f.handed).toHaveLength(1);
  });

  it("sent again it keeps its first source; another one is a conflict, and an older link's copy changes nothing", async () => {
    const f = fleet(), q = f.question("ai-app"); await f.admission.admit(q);
    expect((await f.admission.admit(f.question("ai-app", f.resigned(q)))).stage).toBe("queued");
    await expect(f.admission.admit(f.question("web-session", f.resigned(q)))).rejects.toThrow("conflict");
    expect((await f.admission.admit(f.question(undefined, f.resigned(q)))).stage).toBe("queued"); expect(f.of(q)).toBe("ai-app"); expect(f.handed).toHaveLength(1);
  });

  it("a kept statement that was edited, moved to another question or damaged is unknown, and the question still stands", async () => {
    const f = fleet(), app = f.question("ai-app"), web = f.question("web-session"); await f.admission.admit(app); await f.admission.admit(web);
    const put = (value: string) => f.db.prepare("UPDATE hub_member_question_sources SET statement=? WHERE message_id=?").run(value, app.identity.messageId);
    for (const value of [JSON.stringify({ ...app.source, source: "web-session" }), JSON.stringify(web.source), "{", "null"]) { put(value); expect(f.of(app), value).toBe("unknown"); expect(f.journal.queuedQuestion(app.identity.messageId).text).toBe(app.text); }
    put(JSON.stringify(app.source)); expect(f.of(app)).toBe("ai-app");
    expect(f.journal.questionSource(app.identity.messageId, { ...f.issuer, issuerPublicKey: generateKeyPairSync("ed25519").publicKey })).toBe("unknown"); expect(f.journal.questionSource(randomUUID(), f.issuer)).toBe("unknown");
  });

  it("an older version can still read everything it knows: the row has no new field and the schema version is the same", async () => {
    const f = fleet(), q = f.question("web-session"); await f.admission.admit(q);
    const kept = f.journal.queuedQuestion(q.identity.messageId); expect(kept).toEqual({ text: q.text, identity: q.identity });
    expect(HUB_MEMBER_JOURNAL_MIGRATION.version).toBe(3);
  });

  it("who asked, what they may do and what the agent is handed are the same with and without it", async () => {
    const f = fleet(), identity = f.envelope(), g = fleet(), seen: unknown[] = [];
    for (const [x, q] of [[f, { ...f.question("web-session", identity) }], [g, g.question()]] as const) {
      const receipt = await x.admission.admit(q); seen.push([receipt.stage, receipt.sequence, Object.keys(x.journal.queuedQuestion(q.identity.messageId)), x.journal.isTest(q.identity.messageId)]);
      expect(x.handed[0]!.identity).toEqual(q.identity);
    }
    expect(seen[0]).toEqual(seen[1]);
  });

  it("statements go with their question", async () => {
    const f = fleet(), q = f.question("web-session"); await f.admission.admit(q);
    f.db.prepare("INSERT INTO hub_member_question_sources VALUES(?,?)").run(randomUUID(), "{}");
    (f.journal as unknown as { nextSweep: number }).nextSweep = 0; await f.admission.admit(f.question("ai-app"));
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM hub_member_question_sources").get()).toEqual({ n: 2 });
  });

  it("the link hands it to admission untouched, and keeps the unsigned extras out", async () => {
    const f = fleet(), q = f.question("web-session"), admitted: HubQuestion[] = [];
    const receive = createMemberReceive({ admission: { admit: async (x: HubQuestion) => { admitted.push(x); return { messageId: q.identity.messageId, contentDigest: "c".repeat(64), stage: "queued", sequence: 1, at: 1 } as never; }, fence: () => {} } as never, journal: { acknowledge: () => {} } as never, live: () => true, log: () => {} });
    await receive({ v: 1, type: "question", requestId: randomUUID(), linkEpoch: 1, payload: { ...q, askerName: "Alex", repliedTo: { gone: true } } } as never, { current: () => true, linkEpoch: 1, send: async () => {} } as never);
    expect(admitted).toEqual([q]);
  });
});

describe("agreed over a real member link", () => {
  const old = HUB_HEADER_FEATURES.filter(f => f !== CAP);
  const peers = async (hub: boolean, fleetHas: boolean) => {
    const x = await hubRig({ serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES], clientCapabilities: [...HUB_OPTIONAL_CAPABILITIES, HUB_WELCOME_WIDE_CAPABILITY], serverHeaderFeatures: hub ? HUB_HEADER_FEATURES : old, clientHeaderFeatures: fleetHas ? HUB_HEADER_FEATURES : old }); rigs.push(x);
    let seen: { linkEpoch: number; features: ReadonlySet<string> } | undefined;
    x.setReceive(async (frame, link) => { seen = link; return { v: 1, type: "reconcile", requestId: frame.requestId, linkEpoch: link.linkEpoch, payload: { receipts: [], nextReceiptSequence: 0, more: false } }; });
    const profile = await x.pair(), got: HubQuestion[] = [], c = x.client(async frame => { if (frame.type === "question") got.push(frame.payload); }); await c.value.start(); await vi.waitFor(() => expect(seen).toBeTruthy());
    const key = createPrivateKey(readFileSync(join(x.root, "hub/keys/issuer-key.pem"))), text = "Which one?", at = Date.now();
    const identity = signAsker({ v: 1, issuer: x.identity.hubId, issuerKeyId: x.identity.issuerKeyId, messageId: randomUUID(), asker: x.owner, owner: x.owner, destinationFleetId: profile.fleetId, exposureId: randomUUID(), roomId: randomUUID(), grantId: randomUUID(),
      grantRevision: 1, exposureRevision: 1, revocationVersion: 0, contentDigest: sha256(text), issuedAt: at, expiresAt: at + 120_000, nonce: randomBytes(32).toString("hex") }, key);
    const link = c.state.link!, send = (withSource: boolean) => x.server.send(profile.fleetId, { v: 1, type: "question", requestId: randomUUID(), linkEpoch: seen!.linkEpoch, payload: { text, identity, ...(withSource ? { source: signQuestionSource(identity, "web-session", key) } : {}) } }).catch(() => {});
    return { hub: seen!.features.has(CAP), member: link.features.has(CAP), link, send, got };
  };

  it.each([["new Hub, new Fleet", true, true], ["new Hub, old Fleet", true, false], ["old Hub, new Fleet", false, true], ["old Hub, old Fleet", false, false]] as const)("%s: a question gets through as that pair speaks", async (_name, hub, fleetHas) => {
    const p = await peers(hub, fleetHas), agreed = hub && fleetHas; expect([p.hub, p.member]).toEqual([agreed, agreed]);
    await p.send(agreed); await vi.waitFor(() => expect(p.got).toHaveLength(1)); expect(p.got[0]!.source?.source).toBe(agreed ? "web-session" : undefined); expect(p.link.current()).toBe(true);
  });

  it.each([["left out where it was agreed", true, false], ["sent where it was not", false, true]] as const)("%s: the link ends and the question goes nowhere", async (_name, agreed, withSource) => {
    const p = await peers(agreed, true); await p.send(withSource);
    await vi.waitFor(() => expect(p.link.current()).toBe(false)); expect(p.got).toEqual([]);
  });
});
