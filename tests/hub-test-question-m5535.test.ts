/**
 * #5946: one test question to a newly shared agent, on the Hub's side. Asked by the Hub with the owner's own access, once,
 * when an agent is first shared; again whenever its owner asks, at most once a minute. It is no chat's question.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HUB_OWNER_MANAGE_CAPABILITY, ownerResultSchema } from "../src/hub/owner-manage-model.js";
import { HUB_HEADER_FEATURES, parseServerFrame } from "../src/hub/protocol.js";
import { personKeyString, verifyAsker } from "../src/hub/identity.js";
import { applyHubMigrations } from "../src/hub/db.js";
import { HUB_HTTP_MIGRATIONS } from "../src/hub/http/schema.js";
import { HUB_TEST_QUESTION_CAPABILITY, HUB_TEST_QUESTION_TEXT, HUB_TEST_SLOW_MS, isTestIdentity } from "../src/hub/test-question-model.js";
import type { HubQuestion } from "../src/hub/types.js";
import Database from "better-sqlite3";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const KNOWS = ["welcome-caps-v1", "fleet-update-v1", HUB_OWNER_MANAGE_CAPABILITY, HUB_TEST_QUESTION_CAPABILITY];

async function world(o: { features?: readonly string[]; before?: (rig: NonNullable<typeof r>) => void } = {}) {
  let now = 1_800_000_000_000;
  const rig = r = await s3bRig({ now: () => now, realAudit: true });
  const owner = rig.addPerson("owner", "Demo owner"); rig.addPerson("reader", "Demo reader");
  const fleetId = randomUUID();
  rig.store.mutate({ requestId: randomUUID(), at: now, actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active" });
  });
  let link = rig.link(fleetId, owner, 1, o.features ?? KNOWS), revision = 0, sequence = 0;
  const exposure = (id = randomUUID(), extra: Record<string, unknown> = {}) => ({ id, fleetId, owner, displayName: "Demo agent", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64), ...extra });
  const receive = (type: string, payload: unknown) => rig.http.receive(rig.frame(type, payload, link) as never, link) as Promise<any>;
  const publish = (...exposures: ReturnType<typeof exposure>[]) => receive("exposure.snapshot", { revision: ++revision, exposures });
  const reconcile = () => receive("reconcile", { afterReceiptSequence: 0, messages: [] });
  const reconnect = async (features: readonly string[] = o.features ?? KNOWS) => { (link as { alive: boolean }).alive = false; link = rig.link(fleetId, owner, link.linkEpoch + 1, features); await reconcile(); await settle(); };
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  const questions = () => rig.sent.filter(s => s.frame.type === "question").map(s => s.frame.payload as HubQuestion);
  const agent = exposure(), o1 = await rig.signIn("owner");
  const receipt = (q: HubQuestion, stage: string, reasonCode?: string) => receive("receipt", { messageId: q.identity.messageId, contentDigest: q.identity.contentDigest, stage, sequence: ++sequence, at: now, ...(reasonCode ? { reasonCode } : {}) });
  const authorize = (q: HubQuestion, body: Record<string, unknown>) => receive("authorize.request", { messageId: q.identity.messageId, operationId: randomUUID(), exposureRevision: 1, ...body });
  const answer = async (q: HubQuestion, text = "Yes, I can receive Hub questions.") => {
    const answerId = randomUUID(), contentDigest = digest(text);
    const release = await authorize(q, { phase: "release-answer", answer: { answerId, contentDigest } });
    expect(release.payload).toMatchObject({ ok: true });
    return receive("answer", { messageId: q.identity.messageId, answerId, text, contentDigest, releaseLease: release.payload.lease });
  };
  const shown = async () => { const out = await rig.call(o1, "GET", "/hub/v1/exposures"); expect(out.status).toBe(200); return out.json.mine[0]?.test; };
  const onFleet = async () => { const out = (await rig.http.owner!({ op: "view", input: {} } as never, link)).result as any; expect(ownerResultSchema.safeParse(out).success).toBe(true); return out.value.exposures[0]?.test; };
  const press = (id = agent.id, b = o1) => rig.call(b, "POST", `/hub/v1/exposures/${id}/test`, {});
  return { rig, owner, o1, agent, exposure, publish, receive, reconcile, reconnect, settle, questions, receipt, authorize, answer, shown, onFleet, press, get link() { return link; }, now: () => now, advance: (ms: number) => { now += ms; } };
}
type World = Awaited<ReturnType<typeof world>>;
const shared = async (o: Parameters<typeof world>[0] = {}) => { const w = await world(o); await w.publish(w.agent); await w.settle(); return w; };
/** The Fleet says that this agent has a sharing policy now. */
const saved = (w: World, exposureId = w.agent.id) => w.rig.http.owner!({ op: "test", input: { exposureId, after: "policy" }, operationId: randomUUID() } as never, w.link);
const both = async (w: World, view: unknown) => { expect(await w.shown()).toEqual(view); expect(await w.onFleet()).toEqual(view); };

describe("the first share", () => {
  it("asks exactly one question, as the Hub, with the owner's own access, and shows the result on both pages", async () => {
    const w = await shared();
    expect(w.questions()).toHaveLength(1);
    const q = w.questions()[0]!;
    expect(q.text).toBe(HUB_TEST_QUESTION_TEXT);
    expect(q).not.toHaveProperty("askerName");
    expect(q.identity).toMatchObject({ asker: w.owner, owner: w.owner, exposureId: w.agent.id });
    expect(isTestIdentity(q.identity)).toBe(true);
    // The mark is signed: changing it, or making a real question look like a test, breaks the signature.
    const binding = { hubId: w.rig.hubId, issuerKeyId: w.rig.issuer.keyId, issuerPublicKey: w.rig.keys.publicKey, fleetId: w.link.fleetId, owner: w.owner, revocationVersion: q.identity.revocationVersion, now: w.now() };
    expect(verifyAsker(q.identity, q.text, binding)).toEqual(q.identity);
    expect(() => verifyAsker({ ...q.identity, roomId: randomUUID() }, q.text, binding)).toThrow();
    expect(() => verifyAsker({ ...q.identity, grantId: randomUUID() }, q.text, binding)).toThrow();
    expect(parseServerFrame(JSON.stringify(w.rig.sent.find(s => s.frame.type === "question")!.frame))).toBeTruthy();
    await both(w, { state: "testing" });

    await w.receipt(q, "queued");
    expect((await w.authorize(q, { phase: "admit" })).payload).toMatchObject({ ok: true });
    expect((await w.authorize(q, { phase: "begin" })).payload).toMatchObject({ ok: true });
    await w.receipt(q, "delivered");
    await both(w, { state: "testing" });
    w.advance(4_000);
    expect((await w.answer(q)).payload).toMatchObject({ messageId: q.identity.messageId, stage: "answered" });
    await both(w, { state: "answered", at: w.now() });
    // The Fleet's own last receipts change nothing any more.
    await w.receipt(q, "answered");
    await both(w, { state: "answered", at: w.now() });
  });

  it("is not repeated: another list, a new link, sharing again", async () => {
    const w = await shared();
    await w.answer(w.questions()[0]!);
    await w.publish(w.agent, w.exposure()); await w.settle();
    expect(w.questions()).toHaveLength(2);                       // the second agent's own first test
    await w.reconnect();
    await w.publish(w.exposure(w.agent.id, { state: "withdrawn" }) as never); await w.settle();
    await w.publish(w.exposure(w.agent.id, { revision: 2 })); await w.settle();
    expect(w.questions().filter(q => q.identity.exposureId === w.agent.id)).toHaveLength(1);
  });

  it("a second agent shared while the first one's question is still leaving: both arrive, once, on the same link", async () => {
    const w = await world(), second = w.exposure(), go = w.rig.holdSends();
    await w.publish(w.agent); await w.settle();
    await w.publish(w.agent, second); await w.settle();
    expect(w.questions()).toEqual([]);
    go(); await w.settle();
    expect(w.questions().map(q => q.identity.exposureId)).toEqual([w.agent.id, second.id]);
  });

  it("the Fleet comes back on a new link while a question is still leaving on the old one: it goes out on the new one", async () => {
    const w = await world(), go = w.rig.holdSends();
    await w.publish(w.agent); await w.settle(); await w.reconnect();
    go(); await w.settle();
    expect(w.rig.sent.filter(s => s.frame.type === "question").map(s => s.frame.linkEpoch)).toEqual([1, 2]);
  });

  it("isn't asked of agents that were shared before this version: they get the button only", async () => {
    const w = await world();
    w.rig.db.exec("DROP TABLE hub_test_questions; DROP TABLE hub_test_first; DROP TABLE hub_test_settings");
    const at = [w.agent.id, w.link.fleetId, personKeyString(w.owner), "Demo agent", 1, "published", "agent", "[]", "b".repeat(64), 1];
    w.rig.db.prepare("INSERT INTO hub_exposures(id,fleet_id,owner,display_name,revision,state,data_view_id,allowed_tools,policy_digest,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(...at);
    HUB_HTTP_MIGRATIONS.find(m => m.component === "s3-test-questions")!.up(w.rig.db);
    await w.publish(w.agent); await w.reconnect();
    expect(w.questions()).toEqual([]);
    await both(w, { state: "none" });
    expect((await w.press()).json).toEqual({ test: { state: "testing" } });
    await w.settle();
    expect(w.questions()).toHaveLength(1);
  });

  it("an older Fleet is never sent one; both pages say to update it, and it gets no surprise test later", async () => {
    const w = await shared({ features: KNOWS.filter(f => f !== HUB_TEST_QUESTION_CAPABILITY) });
    expect(w.questions()).toEqual([]);
    expect(await w.shown()).toEqual({ state: "update-fleet" });
    expect(await w.onFleet(), "an older Fleet's strict reader would refuse the whole list").toBeUndefined();
    expect((await w.press()).json).toEqual({ code: "incompatible" });
    await w.reconnect(KNOWS);
    expect(w.questions()).toEqual([]);
    await both(w, { state: "none" });
  });

  it("the feature travels on the connect header", () => { expect(HUB_HEADER_FEATURES).toContain(HUB_TEST_QUESTION_CAPABILITY); });

  it("the migration runs once on an existing Hub", () => {
    const db = new Database(":memory:");
    applyHubMigrations(db, HUB_HTTP_MIGRATIONS); applyHubMigrations(db, HUB_HTTP_MIGRATIONS);
    expect(db.prepare("SELECT COUNT(*) n FROM hub_test_questions").get()).toEqual({ n: 0 }); db.close();
  });
});

describe("why a test didn't work", () => {
  it.each([["test-declined", "declined"], ["test-approval-expired", "approval-expired"], ["test-agent-stopped", "stopped"], ["cannot-answer", "cannot-answer"], ["finished-without-answer", "no-answer"], [undefined, "failed"]] as const)(
    "%s shows as %s", async (code, reason) => {
      const w = await shared(), q = w.questions()[0]!;
      await w.receipt(q, "queued"); await w.receipt(q, "failed", code);
      await both(w, { state: "failed", reason, at: w.now() });
      expect(w.questions()).toHaveLength(1);
    });

  it("no sharing policy: ends at once, and the first test runs by itself once the policy is saved", async () => {
    const w = await shared(), q = w.questions()[0]!;
    await w.receipt(q, "queued"); await w.receipt(q, "failed", "test-no-policy");
    await both(w, { state: "failed", reason: "policy", at: w.now(), runs: true });
    const out = await w.rig.http.owner!({ op: "test", input: { exposureId: w.agent.id, after: "policy" }, operationId: randomUUID() } as never, w.link);
    expect(out.result).toEqual({ ok: true, op: "test", value: { test: { state: "testing" } } });
    await w.settle();
    expect(w.questions()).toHaveLength(2);
    await w.answer(w.questions()[1]!);
    await both(w, { state: "answered", at: w.now() });
    // Saving the policy again later asks nothing.
    await w.rig.http.owner!({ op: "test", input: { exposureId: w.agent.id, after: "policy" }, operationId: randomUUID() } as never, w.link); await w.settle();
    expect(w.questions()).toHaveLength(2);
  });

  it("waits for the policy alone: another agent shared, a new list or a new link asks nothing again and leaves its reason", async () => {
    const w = await shared(), q = w.questions()[0]!, second = w.exposure(), at = w.now();
    await w.receipt(q, "queued"); await w.receipt(q, "failed", "test-no-policy"); w.advance(5 * 60_000);
    const first = () => w.questions().filter(x => x.identity.exposureId === w.agent.id), shows = async () => (await w.rig.call(w.o1, "GET", "/hub/v1/exposures")).json.mine.find((e: { id: string }) => e.id === w.agent.id).test;
    await w.publish(w.agent); await w.settle();
    await w.publish(w.agent, second); await w.settle();
    await w.reconnect(); await w.publish(w.agent, second); await w.settle();
    expect(first()).toHaveLength(1);
    expect(await shows()).toEqual({ state: "failed", reason: "policy", at, runs: true });
    await saved(w); await saved(w, second.id); await w.settle();
    expect(first()).toHaveLength(2);
    await w.receipt(first()[1]!, "failed", "test-agent-stopped"); await saved(w); await w.publish(w.agent, second); await w.settle();
    expect(first(), "one save, one more test").toHaveLength(2);
  });

  it("the owner tests it themselves meanwhile: answered, a policy saved later asks nothing; ended for the policy again, it still runs once", async () => {
    const w = await shared(); await w.receipt(w.questions()[0]!, "failed", "test-no-policy"); w.advance(60_000);
    await w.press(); await w.settle(); await saved(w);                    // saved while their own test is still open
    await w.receipt(w.questions()[1]!, "failed", "test-no-policy"); await w.settle();
    expect(w.questions()).toHaveLength(3);
    const o = await shared(); await o.receipt(o.questions()[0]!, "failed", "test-no-policy"); o.advance(60_000);
    await o.press(); await o.settle(); await o.answer(o.questions()[1]!); await saved(o); await o.settle();
    expect(o.questions()).toHaveLength(2); await w.rig.close();
  });

  it("the Fleet is told which agents wait for a policy, whatever their last result shows", async () => {
    const w = await shared(), q = w.questions()[0]!;
    const waits = async () => ((await w.rig.http.owner!({ op: "view", input: {} } as never, w.link)).result as any).value.exposures[0].testAfterPolicy;
    expect(await waits(), "its result may be on its way").toBe(true);
    w.advance(11 * 60_000); expect(await w.shown()).toMatchObject({ reason: "slow" }); expect(await waits()).toBe(true);
    await w.receipt(q, "failed", "test-no-policy"); expect(await waits()).toBe(true);
    // Off the link, its owner presses the button: that one says "offline" and is never sent.
    (w.link as unknown as { alive: boolean }).alive = false;
    expect((await w.press()).json.test).toMatchObject({ state: "failed", reason: "offline" });
    await w.reconnect();
    expect(await w.shown()).toMatchObject({ reason: "offline" }); expect(await waits()).toBe(true); expect(w.questions()).toHaveLength(1);
    await saved(w); await saved(w); await w.settle();
    expect(w.questions(), "one more, and only the automatic one").toHaveLength(2);
    expect(w.rig.db.prepare("SELECT automatic, stage FROM hub_test_questions ORDER BY created_at, rowid").all()).toEqual([{ automatic: 1, stage: "failed" }, { automatic: 0, stage: "failed" }, { automatic: 1, stage: "queued" }]);
    await w.answer(w.questions()[1]!); expect(await waits()).toBeUndefined();
  });

  it("pressed while the Fleet is away and a test is still open: that test stays, and goes on when the Fleet is back", async () => {
    const w = await shared(), q = w.questions()[0]!; w.advance(2 * 60_000);
    (w.link as unknown as { alive: boolean }).alive = false;
    expect((await w.press()).json.test).toMatchObject({ state: "failed", reason: "offline" });
    await w.reconnect(); await both(w, { state: "testing" });
    expect(new Set(w.questions().map(x => x.identity.messageId))).toEqual(new Set([q.identity.messageId]));
    await w.receipt(q, "failed", "test-no-policy"); await saved(w); await w.settle();
    expect(new Set(w.questions().map(x => x.identity.messageId)).size).toBe(2);
  });

  it("a policy saved while sharing is paused: the test runs once sharing is resumed", async () => {
    const w = await shared(); await w.receipt(w.questions()[0]!, "failed", "test-no-policy");
    const pause = async (paused: 0 | 1) => { w.rig.db.prepare("UPDATE hub_exposures SET sharing_paused=?, sharing_epoch=sharing_epoch+1").run(paused); await w.reconnect(); };   // either one reconnects the Fleet
    await pause(1); await saved(w); await w.settle(); expect(w.questions()).toHaveLength(1);
    await pause(0); expect(w.questions()).toHaveLength(2);
    await w.reconnect(); expect(new Set(w.questions().map(x => x.identity.messageId)).size, "and only once").toBe(2);
  });

  it("a policy saved while the no-policy result is still on its way isn't missed", async () => {
    const w = await shared(), q = w.questions()[0]!;
    await w.rig.http.owner!({ op: "test", input: { exposureId: w.agent.id, after: "policy" }, operationId: randomUUID() } as never, w.link);
    expect(w.questions()).toHaveLength(1);
    await w.receipt(q, "queued"); await w.receipt(q, "failed", "test-no-policy"); await w.settle();
    expect(w.questions()).toHaveLength(2);
    await w.receipt(w.questions()[1]!, "failed", "test-no-policy"); await w.settle();
    expect(w.questions(), "once").toHaveLength(2);
  });

  it("a saved policy never starts a test the owner asked for themselves, nor one while automatic tests are off", async () => {
    const w = await shared(); await w.answer(w.questions()[0]!);
    w.advance(60_000); await w.press(); await w.settle();
    await w.receipt(w.questions()[1]!, "failed", "test-no-policy");
    await w.rig.http.owner!({ op: "test", input: { exposureId: w.agent.id, after: "policy" }, operationId: randomUUID() } as never, w.link); await w.settle();
    expect(w.questions()).toHaveLength(2);
  });

  it("waits for the owner's approval, and says so, however long it takes", async () => {
    const w = await shared(), q = w.questions()[0]!;
    await w.receipt(q, "queued");
    await w.receive("sharing-policy.wait", { scope: "direct", messageId: q.identity.messageId, exposureId: w.agent.id, waiting: true, reason: "owner-decision" });
    w.advance(HUB_TEST_SLOW_MS * 6);
    await both(w, { state: "approval" });
    expect((await w.press()).json).toEqual({ code: "test-running" });
    await w.receipt(q, "delivered"); await w.answer(q);
    await both(w, { state: "answered", at: w.now() });
  });

  it("slow: after ten minutes it says so; a late answer still counts, and the owner may test again instead", async () => {
    const w = await shared(), q = w.questions()[0]!, asked = w.now();
    await w.receipt(q, "queued");
    w.advance(HUB_TEST_SLOW_MS);
    await both(w, { state: "failed", reason: "slow", at: asked + HUB_TEST_SLOW_MS });
    await w.answer(q);
    await both(w, { state: "answered", at: w.now() });
    w.advance(60_000); await w.press(); await w.settle(); w.advance(HUB_TEST_SLOW_MS);
    expect((await w.press()).json).toEqual({ test: { state: "testing" } }); await w.settle();
    expect(w.questions()).toHaveLength(3);
    // The one it replaced can't be taken up or answered any more.
    expect((await w.authorize(w.questions()[1]!, { phase: "begin" })).payload).toMatchObject({ ok: false });
  });

  it("the Fleet is offline: says so at once, sends nothing later", async () => {
    const w = await shared(); await w.answer(w.questions()[0]!); w.advance(60_000);
    (w.link as unknown as { alive: boolean }).alive = false;
    const out = await w.press();
    expect(out.json).toEqual({ test: { state: "failed", reason: "offline", at: w.now() } });
    await w.reconnect();
    expect(w.questions()).toHaveLength(1);
    expect(await w.shown()).toMatchObject({ state: "failed", reason: "offline" });
  });

  it("the link drops in the middle: offline until it is back, then the same question goes on", async () => {
    const w = await shared(), q = w.questions()[0]!;
    (w.link as unknown as { alive: boolean }).alive = false;
    expect(await w.shown()).toMatchObject({ state: "failed", reason: "offline" });
    await w.reconnect();
    expect(w.questions().map(x => x.identity.messageId)).toEqual([q.identity.messageId, q.identity.messageId]);
    await both(w, { state: "testing" });
  });

  it("stops with the sharing: nothing is shown, and it can't be answered", async () => {
    const w = await shared(), q = w.questions()[0]!;
    await w.publish(w.exposure(w.agent.id, { revision: 2 }));
    expect((await w.authorize(q, { phase: "begin" })).payload).toMatchObject({ ok: false, reasonCode: "revoked" });
    await both(w, { state: "none" });
  });

  it("an owner who may not use the Hub any more: no question leaves", async () => {
    const w = await world(); w.rig.setEligible("owner", false); await w.rig.refreshPerson("owner").catch(() => {});
    await w.publish(w.agent).catch(() => {}); await w.settle();
    expect(w.questions()).toEqual([]);
  });
});

describe("Test this agent", () => {
  it("at most once a minute for an agent, from either page, one at a time", async () => {
    const w = await shared(), fleet = (operationId = randomUUID()) => w.rig.http.owner!({ op: "test", input: { exposureId: w.agent.id }, operationId } as never, w.link);
    expect((await w.press())).toMatchObject({ status: 409, json: { code: "test-running" } });
    expect((await fleet()).result).toMatchObject({ ok: false, code: "conflict" });
    await w.answer(w.questions()[0]!);
    w.advance(59_999);
    expect((await w.press())).toMatchObject({ status: 429, json: { code: "test-limited" } });
    expect((await fleet()).result).toMatchObject({ ok: false, code: "limited" });
    w.advance(1);
    const id = randomUUID();
    expect((await fleet(id)).result).toEqual({ ok: true, op: "test", value: { test: { state: "testing" } } });
    expect((await fleet(id)).result, "the same request again is its first answer").toMatchObject({ ok: true });
    await w.settle();
    expect(w.questions()).toHaveLength(2);
  });

  it("only its owner can: not a person who may ask it, not another Fleet", async () => {
    const w = await shared(); await w.answer(w.questions()[0]!); w.advance(60_000);
    const reader = await w.rig.signIn("reader");
    await w.rig.fixtureGrant(w.o1, { exposureId: w.agent.id, exposureRevision: 1, login: "reader", days: 7 } as never);
    expect((await w.press(w.agent.id, reader)).status).toBe(404);
    expect((await w.press(randomUUID())).status).toBe(404);
    expect((await w.rig.call(null, "POST", `/hub/v1/exposures/${w.agent.id}/test`, {})).status).toBe(401);
    expect((await w.rig.call({ ...w.o1, csrf: "x" }, "POST", `/hub/v1/exposures/${w.agent.id}/test`, {})).status).toBe(403);
    const other = w.rig.link(randomUUID(), w.owner, 1, KNOWS);
    expect((await w.rig.http.owner!({ op: "test", input: { exposureId: w.agent.id }, operationId: randomUUID() } as never, other)).result).toMatchObject({ ok: false });
    await w.settle();
    expect(w.questions()).toHaveLength(1);
  });
});

describe("kept apart from the chats", () => {
  it("is in no table a chat, a count or the administrator's numbers read; its words are kept nowhere", async () => {
    const w = await shared(); await w.answer(w.questions()[0]!, "A distinct answer text");
    for (const table of ["hub_messages", "hub_rooms", "hub_grants", "hub_group_rooms", "hub_room_posts"]) expect(w.rig.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get(), table).toEqual({ n: 0 });
    expect((await w.rig.call(w.o1, "GET", "/hub/v1/rooms")).json.rooms).toEqual([]);
    const admin = await w.rig.signIn("admin");
    expect(JSON.stringify((await w.rig.call(admin, "GET", "/hub/v1/admin/dashboard")).json)).not.toContain("A distinct answer text");
    for (const { name } of w.rig.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
      expect(JSON.stringify(w.rig.db.prepare(`SELECT * FROM "${name}"`).all()), name).not.toContain("A distinct answer text");
  });

  it("its id opens nothing: no chat, no question, no answer to read", async () => {
    const w = await shared(), id = w.questions()[0]!.identity.messageId;
    expect((await w.rig.call(w.o1, "POST", "/hub/v1/rooms", { exposureId: w.agent.id, grantId: id })).status).toBeGreaterThanOrEqual(400);
    expect((await w.rig.call(w.o1, "POST", `/hub/v1/rooms/${id}/messages`, { text: "x", idempotencyKey: randomUUID() })).status).toBeGreaterThanOrEqual(400);
    expect((await w.rig.call(w.o1, "GET", `/hub/v1/rooms/${id}/messages`)).status).toBeGreaterThanOrEqual(400);
  });

  it("another Fleet can't take it, confirm it or answer it", async () => {
    const w = await shared(), q = w.questions()[0]!, other = w.rig.link(randomUUID(), w.owner, 1, KNOWS);
    const via = (type: string, payload: unknown) => w.rig.http.receive(w.rig.frame(type, payload, other) as never, other) as Promise<any>;
    expect((await via("authorize.request", { messageId: q.identity.messageId, operationId: randomUUID(), exposureRevision: 1, phase: "begin" })).payload).toEqual({ ok: false, reasonCode: "not-found" });
    await expect(via("receipt", { messageId: q.identity.messageId, contentDigest: q.identity.contentDigest, stage: "answered", sequence: 1, at: w.now() })).rejects.toThrow();
  });

  it("the audit names the agent and the owner, never a chat or a permission", async () => {
    const w = await shared(); await w.authorize(w.questions()[0]!, { phase: "begin" }); await w.answer(w.questions()[0]!);
    const rows = w.rig.db.prepare("SELECT * FROM hub_audit WHERE message_id=?").all(w.questions()[0]!.identity.messageId) as Record<string, unknown>[];
    expect(rows.map(x => x.action)).toEqual(expect.arrayContaining(["agent-test.started", "authorize.begin", "agent-test.answered"]));
    for (const row of rows) { expect(row.room_id ?? null).toBeNull(); expect(row.grant_id ?? null).toBeNull(); }
  });
});

describe("the administrator's switch", () => {
  it("turns off only the automatic test; the owners' own tests stay", async () => {
    const w = await world(), admin = await w.rig.signIn("admin"), path = "/hub/v1/admin/agent-tests";
    expect((await w.rig.call(admin, "GET", "/hub/v1/session")).json.features, "the page shows the switch by this").toContain("agent-tests-v1");
    expect((await w.rig.call(admin, "GET", path)).json).toEqual({ automatic: true, revision: 0 });
    expect((await w.rig.call(w.o1, "GET", path)).status).toBe(403);
    expect((await w.rig.call(w.o1, "PUT", path, { automatic: false, ifRevision: 0 })).status).toBe(403);
    expect((await w.rig.call(admin, "PUT", path, { automatic: false, ifRevision: 0 })).json).toEqual({ automatic: false, revision: 1 });
    expect((await w.rig.call(admin, "PUT", path, { automatic: true, ifRevision: 0 })).status).toBe(409);
    await w.publish(w.agent); await w.settle();
    expect(w.questions()).toEqual([]);
    await both(w, { state: "none" });
    expect((await w.press()).status).toBe(200); await w.settle();
    expect(w.questions()).toHaveLength(1);
    // On again: agents shared meanwhile are not tested behind their owner's back; the next new one is.
    await w.rig.call(admin, "PUT", path, { automatic: true, ifRevision: 1 });
    await w.publish(w.agent, w.exposure()); await w.settle();
    expect(w.questions()).toHaveLength(2);
  });
});
