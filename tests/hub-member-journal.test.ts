import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createDecipheriv, createPublicKey, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { takeSnapshot } from "../src/update-snapshot.js";
import { restoreHome } from "../src/update-restore.js";
import { applyHubMigrations } from "../src/hub/db.js";
import { HubMemberJournal, HUB_MEMBER_JOURNAL_MIGRATION, migrateHubMemberJournal, questionContextDigest } from "../src/hub/member-journal.js";
import { migrateHubExecution } from "../src/hub/execution/store.js";
import { migrateHubRepresentative } from "../src/hub/representative.js";
import { HubMemberAdmissionAdapter } from "../src/hub/admission.js";
import { journalAnswerSchema } from "../src/hub/protocol.js";
import { signAsker, sha256, issuerKeyId, operationDigest, messageContentDigest } from "../src/hub/identity.js";
import type { HubAuthorizationRequest, HubExposure, HubMemberTransport, HubQuestion } from "../src/hub/types.js";
import type { HubMemberProfile } from "../src/hub/profile.js";
const dbs: Database.Database[] = []; afterEach(() => dbs.splice(0).forEach(db => db.close()));
function fixture() {
  const db = new Database(":memory:"); dbs.push(db); migrateHubMemberJournal(db); db.exec("CREATE TABLE restricted_outbox(id TEXT PRIMARY KEY, source TEXT UNIQUE, digest TEXT)");
  const keys = generateKeyPairSync("ed25519"), owner = { realm: "directory", objectId: randomUUID() }; let now = 1_800_000_000_000;
  let live = true, floor = 0, revision = 1, revocation = 1;
  const profile: HubMemberProfile = { v: 1, hub: { hubId: randomUUID(), memberOrigin: "https://hub.test", webOrigin: "https://web.test", spkiSha256: "a".repeat(64), issuerPublicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString() }, owner, fleetId: randomUUID(), credential: "a".repeat(64), certificatePem: "not used by journal", issuerKeyId: issuerKeyId(keys.publicKey) };
  const exposure: HubExposure = { id: randomUUID(), fleetId: profile.fleetId, owner, displayName: "Exposed", revision: 1, state: "published", dataViewId: "view", allowedTools: ["read"], policyDigest: sha256("policy") };
  const q: HubQuestion = { text: "PRIVATE-QUESTION", identity: signAsker({ v: 1, issuer: profile.hub.hubId, issuerKeyId: profile.issuerKeyId, messageId: randomUUID(), asker: { realm: "directory", objectId: randomUUID() }, owner, destinationFleetId: profile.fleetId, exposureId: exposure.id, roomId: randomUUID(), grantId: randomUUID(), grantRevision: 1, exposureRevision: 1, revocationVersion: 1, contentDigest: sha256("PRIVATE-QUESTION"), issuedAt: now, expiresAt: now + 120_000, nonce: randomBytes(32).toString("hex") }, keys.privateKey) };
  const insert = vi.fn((tx: Database.Database, question: HubQuestion, source: string) => { const id = randomUUID(); tx.prepare("INSERT INTO restricted_outbox VALUES(?,?,?)").run(id, source, question.identity.contentDigest); return id; });
  const lookup = (tx: Database.Database, question: HubQuestion, source: string) => { const row = tx.prepare("SELECT id,digest FROM restricted_outbox WHERE source=?").get(source) as { id: string; digest: string } | undefined; if (row && row.digest !== question.identity.contentDigest) throw Error(); return row?.id ?? null; };
  const options = { hubId: profile.hub.hubId, encryptionKey: randomBytes(32), floor: { read: () => floor, raise: (n: number) => { floor = n; } }, outbox: { insert, lookup }, now: () => now };
  const journal = new HubMemberJournal(db, options); journal.initialize();
  const lease = (request: HubAuthorizationRequest) => ({ decisionId: randomUUID(), messageId: request.messageId, operationId: request.operationId, phase: request.phase, operationDigest: operationDigest(request), exposureRevision: request.exposureRevision, revocationVersion: revocation, linkEpoch: 1, expiresAt: now + 5_000 });
  const authorize = vi.fn(async (r: HubAuthorizationRequest) => lease(r));
  const transport: HubMemberTransport = { start: async () => {}, send: async () => {}, authorize, close: async () => {} };
  const hold = vi.fn(), fenceLocal = vi.fn();
  const admission = new HubMemberAdmissionAdapter({ journal, transport, binding: () => ({ profile, linkEpoch: 1, revocationVersion: revocation, current: () => live }), exposure: () => ({ ...exposure, revision }), fenceLocal, hold, now: () => now });
  const begin = () => ({ messageId: q.identity.messageId, operationId: randomUUID(), exposureRevision: 1, phase: "begin" as const });
  const fence = { current: () => live, linkEpoch: 1, revocationVersion: 1 };
  return { advanceClock: (ms = 120_001) => { now += ms; }, db, options, journal, admission, q, keys, profile, exposure, insert, authorize, lease, begin, fence, hold, fenceLocal, stop: () => { live = false; }, changeExposure: () => { revision++; }, revoke: () => { revocation++; } };
}
describe("#3823 durable pairing ownership", () => {
  it("infers the legacy owner from authenticated questions, never the replacement profile", async () => {
    const f = fixture(); const receipt = await f.admission.admit(f.q), next = { ...f.profile, fleetId: randomUUID() };
    expect(f.journal.bindPairing(next, [])).toBe(false);
    const reopened = new HubMemberJournal(f.db, f.options);
    expect(reopened.bindPairing(f.profile, [])).toBe(true);
    expect(reopened.bindPairing({ ...f.profile, owner: { ...f.profile.owner, objectId: randomUUID() } }, [])).toBe(false);
    expect(reopened.bindPairing({ ...f.profile, issuerKeyId: "e".repeat(64) }, [])).toBe(false);
    expect(reopened.unackedReceipts().receipts).toEqual([receipt]);
    expect(() => reopened.prepare({ ...f.q, identity: { ...f.q.identity, messageId: randomUUID(), destinationFleetId: next.fleetId } })).toThrow("denied");
  });
  it("refuses mixed committed/staged legacy ownership before committing a binding", async () => {
    const f = fixture(); await f.admission.admit(f.q); const floor = f.options.floor.read();
    expect(() => f.journal.bindPairing(f.profile, [{ committed: { exposure: f.exposure }, staged: { exposure: { ...f.exposure, fleetId: randomUUID() } } }])).toThrow("uncertain");
    expect(f.db.prepare("SELECT binding FROM hub_member_meta").get()).toEqual({ binding: null }); expect(f.options.floor.read()).toBe(floor);
  });
  it.each(["hub_representative_questions", "hub_representative_consents", "hub_execution_queue", "hub_execution_contexts", "hub_execution_operations", "hub_execution_attention"])("does not adopt unattributed %s as an empty legacy set", table => {
    const f = fixture(); f.db.exec(`CREATE TABLE ${table}(value TEXT); INSERT INTO ${table} VALUES('orphan')`);
    expect(() => f.journal.bindPairing(f.profile, [])).toThrow("uncertain");
    expect(f.db.prepare("SELECT binding FROM hub_member_meta").get()).toEqual({ binding: null });
  });
  it("authenticates ciphertext before legacy ownership adoption", async () => {
    const f = fixture(); await f.admission.admit(f.q);
    const row = JSON.parse((f.db.prepare("SELECT value FROM hub_member_messages").get() as { value: string }).value); row.payload = "bad.cipher.text";
    f.db.prepare("UPDATE hub_member_messages SET value=?").run(JSON.stringify(row));
    expect(() => f.journal.bindPairing(f.profile, [])).toThrow("uncertain");
    expect(f.db.prepare("SELECT binding FROM hub_member_meta").get()).toEqual({ binding: null });
  });
  it("does not adopt orphan representative work merely because another question identifies an owner", async () => {
    const f = fixture(); await f.admission.admit(f.q);
    f.db.exec("CREATE TABLE hub_representative_questions(source TEXT,message_id TEXT,digest TEXT,exposure_id TEXT,revision INTEGER)");
    f.db.prepare("INSERT INTO hub_representative_questions VALUES(?,?,?,?,?)").run(`hub:${f.profile.hub.hubId}:${randomUUID()}`, randomUUID(), f.q.identity.contentDigest, f.exposure.id, 1);
    expect(() => f.journal.bindPairing(f.profile, [])).toThrow("uncertain");
    expect(f.db.prepare("SELECT binding FROM hub_member_meta").get()).toEqual({ binding: null });
  });
  it("a crash after the adoption floor advances rolls back the binding and remains held on restart", () => {
    const f = fixture(), raise = f.options.floor.raise;
    f.options.floor.raise = n => { raise(n); throw Error("simulated floor fsync failure"); };
    expect(() => f.journal.bindPairing(f.profile, [])).toThrow("simulated");
    expect(f.db.prepare("SELECT binding FROM hub_member_meta").get()).toEqual({ binding: null });
    f.options.floor.raise = raise;
    expect(() => new HubMemberJournal(f.db, f.options).bindPairing(f.profile, [])).toThrow("uncertain");
  });
  it("a receipt counter without any attributable history is not an empty legacy journal", () => {
    const f = fixture(); f.db.prepare("UPDATE hub_member_meta SET receipt_sequence=1").run();
    expect(() => f.journal.bindPairing(f.profile, [])).toThrow("uncertain");
  });
  it("R1: a matching legacy S4 source with the wrong context digest refuses adoption; exact digest adopts", async () => {
    const f = fixture(); await f.admission.admit(f.q); migrateHubExecution(f.db);
    f.db.prepare("INSERT INTO hub_execution_queue VALUES(?,?,?,?)").run(`hub:${f.profile.hub.hubId}:${f.q.identity.messageId}`, randomUUID(), "e".repeat(64), "f".repeat(64));
    expect(() => f.journal.bindPairing(f.profile, [])).toThrow("uncertain");
    expect(f.db.prepare("SELECT binding FROM hub_member_meta").get()).toEqual({ binding: null });
    f.db.prepare("UPDATE hub_execution_queue SET digest=?").run(questionContextDigest(f.q));
    expect(f.journal.bindPairing(f.profile, [])).toBe(true);
  });
  it("R1: a matching representative source with the wrong exposure revision refuses adoption; exact revision adopts", async () => {
    const f = fixture(); await f.admission.admit(f.q); migrateHubRepresentative(f.db);
    f.db.prepare("INSERT INTO hub_representative_questions(source,id,message_id,digest,exposure_id,revision,consent_id,agent,token,state,at) VALUES(?,?,?,?,?,?,?,?,?,'queued',?)")
      .run(`hub:${f.profile.hub.hubId}:${f.q.identity.messageId}`, randomUUID(), f.q.identity.messageId, questionContextDigest(f.q), f.exposure.id, 2, randomUUID(), "fixture", "token", Date.now());
    expect(() => f.journal.bindPairing(f.profile, [])).toThrow("uncertain");
    expect(f.db.prepare("SELECT binding FROM hub_member_meta").get()).toEqual({ binding: null });
    f.db.prepare("UPDATE hub_representative_questions SET revision=1").run();
    expect(f.journal.bindPairing(f.profile, [])).toBe(true);
  });
  it("#3878: a representative content digest is not a valid context binding", async () => {
    const f = fixture(); await f.admission.admit(f.q); migrateHubRepresentative(f.db);
    f.db.prepare("INSERT INTO hub_representative_questions(source,id,message_id,digest,exposure_id,revision,consent_id,agent,token,state,at) VALUES(?,?,?,?,?,?,?,?,?,'held',?)")
      .run(`hub:${f.profile.hub.hubId}:${f.q.identity.messageId}`, randomUUID(), f.q.identity.messageId, f.q.identity.contentDigest, f.exposure.id, 1, randomUUID(), "fixture", "token", Date.now());
    expect(() => f.journal.bindPairing(f.profile, [])).toThrow("uncertain");
    expect(f.db.prepare("SELECT binding FROM hub_member_meta").get()).toEqual({ binding: null });
    f.db.prepare("UPDATE hub_representative_questions SET digest=?").run(questionContextDigest(f.q));
    expect(f.journal.bindPairing(f.profile, [])).toBe(true);
  });
  it("R1: a bound retained read independently rejects foreign pairing metadata without prepare", async () => {
    const f = fixture(); await f.admission.admit(f.q); expect(f.journal.bindPairing(f.profile, [])).toBe(true);
    // Selectively restored/corrupt metadata, not a permitted writer: the AEAD payload still has its original identity.
    f.db.prepare("UPDATE hub_member_meta SET binding=?").run(JSON.stringify({ fleetId: randomUUID(), owner: f.profile.owner, issuerKeyId: f.profile.issuerKeyId }));
    expect(() => new HubMemberJournal(f.db, f.options).knownMessages()).toThrow("uncertain");
  });
});
describe("Hub restricted member journal", () => {
  it("admits one exact source into the restricted outbox, with encrypted payload and monotonic receipts", async () => {
    const f = fixture(), first = await f.admission.admit(f.q), duplicate = await f.admission.admit(f.q);
    expect(first).toEqual(duplicate); expect(first.stage).toBe("queued"); expect(f.insert).toHaveBeenCalledTimes(1); expect(f.authorize).toHaveBeenCalledTimes(1);
    const row = f.db.prepare("SELECT value FROM hub_member_messages").get() as { value: string }; expect(row.value).not.toContain("PRIVATE-QUESTION");
    const source = f.db.prepare("SELECT source FROM restricted_outbox").get() as { source: string }; expect(source.source).toBe(`hub:${f.profile.hub.hubId}:${f.q.identity.messageId}`);
    expect(await f.admission.reconcile({ afterReceiptSequence: 0, messages: [{ messageId: f.q.identity.messageId, contentDigest: f.q.identity.contentDigest }] })).toEqual([first]);
  });
  it("a changed destination or body cannot reuse a message ID", async () => {
    const f = fixture(); await f.admission.admit(f.q);
    const modified = { ...f.q, identity: signAsker({ ...f.q.identity, roomId: randomUUID() }, f.keys.privateKey) };
    await expect(f.admission.admit(modified)).rejects.toThrow(); expect(f.insert).toHaveBeenCalledTimes(1);
    await expect(f.admission.admit({ ...f.q, text: "different" })).rejects.toThrow();
  });
  it.each(["owner stop", "exposure change", "revocation"])("rechecks %s after online authorization before inserting", async which => {
    const f = fixture(); f.authorize.mockImplementation(async request => { const l = f.lease(request); if (which === "owner stop") f.stop(); else if (which === "exposure change") f.changeExposure(); else f.revoke(); return l; });
    await expect(f.admission.admit(f.q)).rejects.toThrow(); expect(f.insert).not.toHaveBeenCalled(); expect(f.hold).toHaveBeenCalled();
  });
  it("never sends a second input after a crash at the durable intent boundary", async () => {
    const f = fixture(); await f.admission.admit(f.q); const request = f.begin(); f.journal.markInputIntent(f.q.identity.messageId, request, f.lease(request), f.fence);
    const second = f.begin(); expect(() => f.journal.markInputIntent(f.q.identity.messageId, second, f.lease(second), f.fence)).toThrow();
    const reopened = new HubMemberJournal(f.db, f.options), recovered = reopened.recoverInterruptedInputs(); expect(recovered).toMatchObject([{ stage: "uncertain" }]);
    expect(() => reopened.markInputIntent(f.q.identity.messageId, second, f.lease(second), f.fence)).toThrow();
    expect((await f.admission.admit(f.q)).stage).toBe("uncertain"); expect(f.insert).toHaveBeenCalledTimes(1);
  });
  it("does not downgrade positively delivered or consumed evidence on restart", async () => {
    const f = fixture(); await f.admission.admit(f.q); const request = f.begin(); f.journal.markInputIntent(f.q.identity.messageId, request, f.lease(request), f.fence);
    const delivered = f.journal.recordEvidence(f.q.identity.messageId, "delivered"), consumed = f.journal.recordEvidence(f.q.identity.messageId, "consumed");
    expect(consumed.sequence).toBeGreaterThan(delivered.sequence); expect(new HubMemberJournal(f.db, f.options).recoverInterruptedInputs()).toEqual([]);
    expect((await f.admission.admit(f.q)).stage).toBe("consumed");
  });
  it("cancels untouched work, holds unknown input, and retains exact old receipts on revocation", async () => {
    const f = fixture(); await f.admission.admit(f.q);
    await f.admission.fence({ revocationVersion: 2, scope: { kind: "grant", grantId: f.q.identity.grantId }, reasonCode: "revoked" });
    expect(f.fenceLocal).toHaveBeenCalledWith(f.q.identity.messageId); expect((await f.admission.admit(f.q)).stage).toBe("cancelled");
    expect(() => f.journal.markInputIntent(f.q.identity.messageId, f.begin(), f.lease(f.begin()), f.fence)).toThrow();
  });
  it("refuses forged acknowledgments, swapped ciphertext and an inconsistent source row", async () => {
    const f = fixture(), receipt = await f.admission.admit(f.q);
    expect(() => f.journal.acknowledge({ ...receipt, sequence: receipt.sequence + 1 })).toThrow();
    const row = JSON.parse((f.db.prepare("SELECT value FROM hub_member_messages").get() as { value: string }).value); row.contextDigest = "b".repeat(64);
    f.db.prepare("UPDATE hub_member_messages SET value=?").run(JSON.stringify(row));
    await expect(f.admission.admit(f.q)).rejects.toThrow(); expect(f.insert).toHaveBeenCalledTimes(1);
    const g = fixture(), prepared = g.journal.prepare(g.q); g.db.prepare("INSERT INTO restricted_outbox VALUES(?,?,?)").run(randomUUID(), `hub:${g.profile.hub.hubId}:${g.q.identity.messageId}`, g.q.identity.contentDigest);
    const r = { messageId: g.q.identity.messageId, operationId: prepared.operationId, exposureRevision: 1, phase: "admit" as const };
    expect(() => g.journal.commitAdmission(g.q, r, g.lease(r), g.fence)).toThrow();
  });
});

it.each(["admit", "begin", "release-answer"] as const)("binds the %s lease to this exact journal message and exposure revision", async phase => {
  for (const changed of ["messageId", "exposureRevision"] as const) {
    const f = fixture(), prepared = f.journal.prepare(f.q);
    let request: HubAuthorizationRequest = { messageId: f.q.identity.messageId, operationId: prepared.operationId, exposureRevision: 1, phase: "admit" };
    if (phase !== "admit") {
      f.journal.commitAdmission(f.q, request, f.lease(request), f.fence); request = f.begin();
      if (phase === "release-answer") {
        f.journal.markInputIntent(f.q.identity.messageId, request, f.lease(request), f.fence);
        f.journal.recordEvidence(f.q.identity.messageId, "delivered"); f.journal.recordEvidence(f.q.identity.messageId, "consumed");
        request = { ...f.begin(), phase, answer: { answerId: randomUUID(), contentDigest: sha256("inert answer") } };
      }
    }
    request = { ...request, [changed]: changed === "messageId" ? randomUUID() : 2 };
    const proof = f.lease(request);
    expect(() => {
      if (phase === "admit") f.journal.commitAdmission(f.q, request, proof, f.fence);
      else if (phase === "begin") f.journal.markInputIntent(f.q.identity.messageId, request, proof, f.fence);
      else if (request.phase === "release-answer") f.journal.saveAnswer({ messageId: f.q.identity.messageId, answerId: request.answer.answerId, text: "inert answer", contentDigest: request.answer.contentDigest, releaseLease: proof }, request, f.fence);
    }).toThrow();
  }
});
it("never releases an answer with a pre-revocation proof and never increments a duplicate answer receipt", async () => {
  const f = fixture(); await f.admission.admit(f.q); const begin = f.begin();
  f.journal.markInputIntent(f.q.identity.messageId, begin, f.lease(begin), f.fence);
  f.journal.recordEvidence(f.q.identity.messageId, "delivered"); f.journal.recordEvidence(f.q.identity.messageId, "consumed");
  const request: HubAuthorizationRequest = { ...begin, operationId: randomUUID(), phase: "release-answer", answer: { answerId: randomUUID(), contentDigest: sha256("inert answer") } };
  const answer = { messageId: f.q.identity.messageId, answerId: request.answer.answerId, text: "inert answer", contentDigest: request.answer.contentDigest, releaseLease: f.lease(request) };
  const first = f.journal.saveAnswer(answer, request, f.fence);
  expect(f.journal.saveAnswer(answer, request, f.fence)).toEqual(first);
  await f.admission.fence({ revocationVersion: 2, scope: { kind: "grant", grantId: f.q.identity.grantId }, reasonCode: "revoked" });
  expect(() => f.journal.saveAnswer(answer, request, f.fence)).toThrow();
});

it("reopens a saved reaction with the pre-reaction strict answer schema and keeps its exact lease", async () => {
  const f = fixture(), { messageId } = f.q.identity;
  await f.admission.admit(f.q);
  const begin = f.begin();
  f.journal.markInputIntent(messageId, begin, f.lease(begin), f.fence);
  f.journal.recordEvidence(messageId, "delivered");
  f.journal.recordEvidence(messageId, "consumed");
  const text = "👍", answerId = randomUUID(), contentDigest = messageContentDigest("answer", text, { reaction: true });
  const request: HubAuthorizationRequest = { ...begin, operationId: randomUUID(), phase: "release-answer", answer: { answerId, contentDigest } };
  const answer = { messageId, answerId, text, contentDigest, reaction: true as const, releaseLease: f.lease(request) };
  const receipt = f.journal.saveAnswer(answer, request, f.fence);
  expect(answer.reaction).toBe(true);
  // Pin the old reader's fields. Reopening must decrypt the real stored row through this strict schema.
  expect(Object.keys(journalAnswerSchema.shape).sort()).toEqual(["answerId", "attachments", "buttons", "contentDigest", "messageId", "releaseLease", "text"]);
  expect(journalAnswerSchema.safeParse(answer).success).toBe(false);
  // Read the v1 envelope independently so a newer reader cannot silently strip an incompatible field.
  const record = f.db.prepare("SELECT value FROM hub_member_messages WHERE message_id=?").get(messageId) as { value: string };
  const row = JSON.parse(record.value);
  const [iv, tag, bytes] = row.payload.split(".").map((part: string) => Buffer.from(part, "base64url"));
  const reader = createDecipheriv("aes-256-gcm", f.options.encryptionKey, iv);
  reader.setAAD(Buffer.from(JSON.stringify(["agend-hub-local-payload-v1", f.options.hubId, messageId, row.contentDigest, row.contextDigest])));
  reader.setAuthTag(tag);
  const stored = JSON.parse(Buffer.concat([reader.update(bytes), reader.final()]).toString("utf8"));
  expect(journalAnswerSchema.safeParse(stored.answer)).toEqual({
    success: true, data: { messageId, answerId, text, contentDigest, releaseLease: answer.releaseLease },
  });
  const reopened = new HubMemberJournal(f.db, f.options);
  expect(reopened.bindPairing(f.profile, [])).toBe(true);
  expect(reopened.recoverInterruptedInputs()).toEqual([]);
  expect(reopened.reconcile(0, [f.q.identity])).toEqual([receipt]);
  expect(reopened.saveAnswer(answer, request, f.fence)).toEqual(receipt);
  expect(() => reopened.saveAnswer({ ...answer, reaction: undefined }, request, f.fence)).toThrow();
});

it("retains a question and escaped answer that each fit a real protocol frame, including after reopening", async () => {
  const f = fixture(), text = "q".repeat(64 * 1024), q = { text, identity: signAsker({ ...f.q.identity, contentDigest: sha256(text) }, f.keys.privateKey) };
  await f.admission.admit(q); const begin = f.begin(); f.journal.markInputIntent(q.identity.messageId, begin, f.lease(begin), f.fence);
  f.journal.recordEvidence(q.identity.messageId, "delivered"); f.journal.recordEvidence(q.identity.messageId, "consumed");
  const answerText = '"'.repeat(126 * 1024), request: HubAuthorizationRequest = { ...begin, operationId: randomUUID(), phase: "release-answer", answer: { answerId: randomUUID(), contentDigest: sha256(answerText) } };
  const answer = { messageId: q.identity.messageId, answerId: request.answer.answerId, text: answerText, contentDigest: request.answer.contentDigest, releaseLease: f.lease(request) };
  expect(Buffer.byteLength(JSON.stringify({ v: 1, type: "question", requestId: randomUUID(), linkEpoch: 1, payload: q }))).toBeLessThan(256 * 1024);
  expect(Buffer.byteLength(JSON.stringify({ v: 1, type: "answer", requestId: randomUUID(), linkEpoch: 1, payload: answer }))).toBeLessThan(256 * 1024);
  const receipt = f.journal.saveAnswer(answer, request, f.fence);
  const reopened = new HubMemberJournal(f.db, f.options);
  expect(reopened.reconcile(0, [{ messageId: q.identity.messageId, contentDigest: q.identity.contentDigest }])).toEqual([receipt]);
});

it.each(["owner", "fleet", "expiry"] as const)("keeps the signed %s binding after authorization even if live profile references change", async which => {
  const f = fixture(); f.authorize.mockImplementation(async request => {
    if (which === "owner") { f.profile.owner = { realm: "directory", objectId: randomUUID() }; f.exposure.owner = f.profile.owner; }
    else if (which === "fleet") { f.profile.fleetId = randomUUID(); f.exposure.fleetId = f.profile.fleetId; }
    else f.advanceClock();
    return f.lease(request);
  });
  await expect(f.admission.admit(f.q)).rejects.toThrow(); expect(f.insert).not.toHaveBeenCalled(); expect(f.hold).toHaveBeenCalled();
});

describe("member journal capacity and retention", () => {
  const month = 30 * 86_400_000;
  function bound() {
    const f = fixture();
    f.journal.bindPairing(f.profile, []);
    const next = () => ({ ...f.q, identity: { ...f.q.identity, messageId: randomUUID() } });
    const finish = (q = next()) => {
      const { operationId } = f.journal.prepare(q);
      const receipt = f.journal.rejectAdmission(q, "rejected", () => true);
      return { q, operationId, receipt };
    };
    const exists = (q: HubQuestion) => !!f.db.prepare("SELECT 1 FROM hub_member_messages WHERE message_id=?").get(q.identity.messageId);
    return { ...f, next, finish, exists };
  }

  it("reopens 4096 finished questions, admits another and still deduplicates the first", async () => {
    const f = bound(), first = f.finish();
    f.journal.acknowledge(first.receipt);
    for (let n = 2; n <= 4096; ++n) f.journal.acknowledge(f.finish().receipt);
    const reopened = new HubMemberJournal(f.db, f.options);
    expect(reopened.recoverInterruptedInputs()).toEqual([]);
    expect(reopened.prepare(f.q).receipt).toBeNull();
    expect((await f.admission.admit(f.q)).stage).toBe("queued");
    f.advanceClock(month - 1);
    expect(reopened.prepare(first.q)).toEqual({ operationId: first.operationId, receipt: first.receipt });
    expect(f.insert).toHaveBeenCalledTimes(1);
    expect(() => reopened.prepare({ ...first.q, identity: { ...first.q.identity, roomId: randomUUID() } })).toThrow("conflict");
    // Acknowledged queued items and unacknowledged failures still consume slots.
    f.db.exec(`UPDATE hub_member_messages SET value=json_set(value,'$.stage','queued') WHERE json_extract(value,'$.sequence') BETWEEN 2 AND 4095`);
    const last = f.finish();
    expect(() => reopened.prepare(f.next())).toThrow("backpressure");
    expect(reopened.prepare(first.q).receipt).toEqual(first.receipt);
    f.journal.acknowledge(last.receipt);
    expect(reopened.prepare(f.next()).receipt).toBeNull();
  }, 30_000);

  it("prunes only after 30 days, never crosses an outstanding ACK and resumes at the durable cursor", () => {
    const f = bound(), first = f.finish(), waiting = f.finish(), later = f.finish(), pending = f.next();
    f.journal.prepare(pending);
    f.journal.acknowledge(first.receipt);
    f.journal.acknowledge(later.receipt);
    f.advanceClock(month - 1);
    f.journal.recoverInterruptedInputs();
    expect(f.exists(first.q)).toBe(true);
    f.advanceClock(1);
    f.journal.prepare(f.next());
    expect(f.exists(first.q)).toBe(false);
    expect(f.exists(waiting.q)).toBe(true);
    expect(f.exists(later.q)).toBe(true);
    const reopened = new HubMemberJournal(f.db, f.options);
    expect(reopened.replayCursor()).toBe(first.receipt.sequence);
    expect(reopened.unackedReceipts().receipts).toEqual([waiting.receipt]);
    reopened.acknowledge(waiting.receipt);
    reopened.recoverInterruptedInputs();
    expect(reopened.replayCursor()).toBe(later.receipt.sequence);
    expect(f.exists(later.q)).toBe(false);
    expect(f.exists(pending)).toBe(true);
  });

  it("keeps referenced evidence and acknowledged uncertain work on recovery", async () => {
    const f = bound();
    const refs = Array.from({ length: 4 }, () => f.finish());
    for (const r of refs) f.journal.acknowledge(r.receipt);
    const free = f.finish();
    f.journal.acknowledge(free.receipt);
    await f.admission.admit(f.q);
    const request = f.begin();
    f.journal.markInputIntent(f.q.identity.messageId, request, f.lease(request), f.fence);
    const uncertain = f.journal.recordEvidence(f.q.identity.messageId, "uncertain");
    f.journal.acknowledge(uncertain);
    f.db.exec(`CREATE TABLE hub_representative_questions(source TEXT,message_id TEXT);
      CREATE TABLE hub_execution_queue(source TEXT);
      CREATE TABLE hub_member_direct_rooms(message_id TEXT);
      CREATE TABLE hub_owner_questions(message_id TEXT,scope TEXT)`);
    f.db.prepare("INSERT INTO hub_representative_questions VALUES(NULL,?)").run(refs[0]!.receipt.messageId);
    f.db.prepare("INSERT INTO hub_execution_queue VALUES(?)").run(`hub:${f.options.hubId}:${refs[1]!.receipt.messageId}`);
    f.db.prepare("INSERT INTO hub_member_direct_rooms VALUES(?)").run(refs[2]!.receipt.messageId);
    f.db.prepare("INSERT INTO hub_owner_questions VALUES(?,'direct')").run(refs[3]!.receipt.messageId);
    f.advanceClock(month + 1);
    f.journal.recoverInterruptedInputs();
    expect(f.exists(free.q)).toBe(false);
    for (const r of refs) expect(f.exists(r.q)).toBe(true);
    expect(f.journal.prepare(f.q).receipt).toEqual(uncertain);
  });
});

it("Go back restores the v2 member DB, pending question, floor and key together", () => {
  const root = mkdtempSync(join(tmpdir(), "member-go-back-"));
  const home = join(root, "home"), snapshot = join(root, "prior"), work = join(root, "go-back");
  const f = fixture(), prepared = f.journal.prepare(f.q);
  const folder = join(home, "hub-member", f.options.hubId, "bindings", "a".repeat(64));
  const path = join(folder, "member.sqlite"), key = join(folder, "keys", "journal.key"), floor = join(folder, "floors", "journal");
  const gone = { proveWritersGone: () => ({ ok: true as const }) };
  const v2 = { component: "s1-member-journal", version: 2, up: () => { throw Error("expected an existing v2 database"); } };
  try {
    mkdirSync(snapshot); mkdirSync(work);
    mkdirSync(join(folder, "keys"), { recursive: true });
    mkdirSync(join(folder, "floors"));
    writeFileSync(key, f.options.encryptionKey);
    writeFileSync(floor, String(f.options.floor.read()));
    f.db.exec(`DROP INDEX hub_member_open; DROP INDEX hub_member_finished;
      ALTER TABLE hub_member_meta DROP COLUMN pruned_through;
      CREATE TABLE hub_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL);
      INSERT INTO hub_schema VALUES('s1-member-journal',2)`);
    writeFileSync(path, f.db.serialize());
    expect(takeSnapshot(home, snapshot, gone).ok).toBe(true);
    const upgraded = new Database(path);
    try {
      applyHubMigrations(upgraded, [HUB_MEMBER_JOURNAL_MIGRATION]);
      expect(new HubMemberJournal(upgraded, f.options).replayCursor()).toBe(0);
      expect(() => applyHubMigrations(upgraded, [v2])).toThrow(/v3/);
      upgraded.exec("UPDATE hub_member_meta SET revision=99");
    } finally { upgraded.close(); }
    writeFileSync(floor, "99");
    writeFileSync(key, randomBytes(32));
    expect(restoreHome(home, work, gone, { snapshotFrom: snapshot })).toEqual({ ok: true });
    const restored = new Database(path, { fileMustExist: true });
    try {
      applyHubMigrations(restored, [v2]);
      expect(restored.prepare("SELECT 1 FROM pragma_table_info('hub_member_meta') WHERE name='pruned_through'").get()).toBeUndefined();
      const old = new HubMemberJournal(restored, { ...f.options, encryptionKey: readFileSync(key),
        floor: { read: () => Number(readFileSync(floor, "utf8")), raise: n => writeFileSync(floor, String(n)) } });
      expect(old.prepare(f.q)).toEqual(prepared);
    } finally { restored.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
