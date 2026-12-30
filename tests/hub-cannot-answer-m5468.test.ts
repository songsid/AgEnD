/**
 * M-5468: an agent that can take no Hub question as it is set up (it runs over ACP, or in the Windows Runtime).
 * A real member Fleet and its encrypted link to an owned test Hub; the Hub's own rooms over HTTP; the real pages.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, createPrivateKey, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hubRig, publishAgentWithSharingPolicy } from "./helpers/hub-rig.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { page } from "./helpers/app-harness.js";
import { createHubMemberFactory, type HubShareLapsePort } from "../src/hub/compose/member.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { HUB_HEADER_FEATURES, HUB_OPTIONAL_CAPABILITIES, HUB_WELCOME_WIDE_CAPABILITY } from "../src/hub/protocol.js";
import { HUB_CANNOT_ANSWER_RECEIPT_CAPABILITY, HUB_NO_REPLY_RECEIPT_CAPABILITY } from "../src/hub/receipt-reason.js";
import { operationDigest, personKeyString, sha256, signAsker, signQuestionSource } from "../src/hub/identity.js";
import { FleetManager } from "../src/fleet-manager.js";
import { NeedsYouHub } from "../src/needs-you-hub.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { setLocale, t } from "../src/locale.js";
import type { HubMemberExposureApi } from "../src/hub/member/exposure-api.js";
import type { HubCannotAnswer } from "../src/hub/member/agent-mode.js";
import type { HubQuestion, HubReceipt } from "../src/hub/types.js";

const ends: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const end of ends.splice(0).reverse()) await end(); });

/** Olga's Fleet with the agent "notes", connected to a Hub that knows (or doesn't know) this end of a question. */
async function fleet(known = true) {
  const r = await hubRig({ serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES, HUB_NO_REPLY_RECEIPT_CAPABILITY], ...(known ? {} : { serverHeaderFeatures: HUB_HEADER_FEATURES.filter(f => f !== HUB_CANNOT_ANSWER_RECEIPT_CAPABILITY) }) });
  ends.push(() => r.close());
  const profile = await r.pair(), receipts: HubReceipt[] = [], links: string[] = [], inputs: unknown[] = [], set = { why: null as HubCannotAnswer | null };
  let api!: HubMemberExposureApi, port: HubShareLapsePort | null = null, attention: () => unknown[] = () => [], epoch = 0;
  r.setReceive(async (frame, link) => {
    epoch = link.linkEpoch; const common = { v: 1 as const, requestId: frame.requestId, linkEpoch: link.linkEpoch };
    if (frame.type === "reconcile") return { ...common, type: "reconcile", payload: { receipts: [], nextReceiptSequence: 0, more: false } };
    if (frame.type === "receipt") { receipts.push(frame.payload); return { ...common, type: "receipt", payload: frame.payload }; }
    if (frame.type === "authorize.request") return { ...common, type: "authorize.result", payload: { ok: true, lease: {decisionId: randomUUID(), messageId: frame.payload.messageId, operationId: frame.payload.operationId, phase: frame.payload.phase, operationDigest: operationDigest(frame.payload), exposureRevision: 1, revocationVersion: r.store.readVersion().revocationVersion, linkEpoch: link.linkEpoch, expiresAt: Date.now()+4000} } };
  });
  const service = await createHubMemberFactory({ home: r.memberHome, components: MEMBER_COMPONENTS, boundHub: () => r.identity.hubId, agents: () => [{ name: "notes", display: "Notes" }],
    representative: { agentToken: name => sha256(name), cannotAnswer: () => set.why, deliver: async input => { if (set.why || !await input.beforeInput()) return false; inputs.push(input); return true; }, attachReports: () => {} },
    attachExposures: value => { if (value) api = value; }, attachAttention: read => { attention = read ?? (() => []); }, attachShareLapse: value => { port = value; }, pokeAttention: () => {}, linkState: state => { links.push(state); }, notice: () => {}, report: () => {}, log: () => {} })({ enabled: true }, () => true);
  ends.push(() => service.close());
  await service.start(); await vi.waitFor(() => expect(links).toContain("online"));
  const issuerKey = createPrivateKey(readFileSync(join(r.root, "hub/keys/issuer-key.pem")));
  const share = async (policy: boolean) => { const input = { agent: "notes", dataViewId: "agent", tools: [], expectedRevision: 0 }, view = policy ? publishAgentWithSharingPolicy(api, "notes") : api.publish(input);
    await vi.waitFor(() => expect(r.received.some(f => f.type === "exposure.snapshot" && f.payload.exposures.some(e => e.id === view.exposureId))).toBe(true)); return view.exposureId!; };
  const ask = async (exposureId: string) => {
    const at = Date.now(), text = "What is next?", q: HubQuestion = { text, identity: signAsker({ v: 1, issuer: r.identity.hubId, issuerKeyId: r.identity.issuerKeyId, messageId: randomUUID(), asker: r.owner, owner: r.owner, destinationFleetId: profile.fleetId, exposureId,
      roomId: randomUUID(), grantId: randomUUID(), grantRevision: 1, exposureRevision: 1, revocationVersion: r.store.readVersion().revocationVersion, contentDigest: sha256(text), issuedAt: at, expiresAt: at + 120_000, nonce: randomBytes(32).toString("hex") }, issuerKey) };
    await r.server.send(profile.fleetId, { v: 1, type: "question", requestId: randomUUID(), linkEpoch: epoch, payload: { ...q, source: signQuestionSource(q.identity, "hub-web", issuerKey) } });
    return q.identity.messageId;
  };
  const told = (id: string) => receipts.filter(x => x.messageId === id).map(x => [x.stage, x.reasonCode]);
  return { set, share, ask, told, inputs, port: () => port!, attention: () => attention(), row: () => api.list()[0]!, api };
}
const REFUSED = ["failed", "cannot-answer"];

describe("a one-to-one question for an agent that can take none", () => {
  it.each([["with a sharing policy", true], ["with none yet", false]])("%s: it ends at once, and the Hub is told why", async (_name, policy) => {
    const f = await fleet(), id = await f.share(policy); f.set.why = "acp";
    const q = await f.ask(id); await vi.waitFor(() => expect(f.told(q)).toContainEqual(REFUSED));
    expect(f.inputs).toEqual([]); expect(f.attention(), "nothing to decide for the owner").toEqual([]);
    // It can take the next one once it is set up another way.
    if (!policy) return; f.set.why = null; const next = await f.ask(id); await vi.waitFor(() => expect(f.inputs).toHaveLength(1)); expect(f.told(next)).not.toContainEqual(REFUSED);
  });
  it("one that already waits for a policy ends when the agent switches, with no new question or reconnect", async () => {
    const f = await fleet(), q = await f.ask(await f.share(false)); await vi.waitFor(() => expect(f.told(q)).toContainEqual(["queued", undefined]));
    await new Promise(done => setTimeout(done, 100)); expect(f.told(q)).toHaveLength(1);
    f.set.why = "acp"; await vi.waitFor(() => expect(f.told(q)).toContainEqual(REFUSED), { timeout: 8_000 });
  }, 15_000);
  it("an older Hub gets the end without the reason it doesn't know", async () => {
    const f = await fleet(false), id = await f.share(true); f.set.why = "acp";
    const q = await f.ask(id); await vi.waitFor(() => expect(f.told(q)).toContainEqual(["failed", undefined]));
  });
  it.each([[true, 1], [false, 0]])("the Hub takes the reason only from a Fleet that agreed to it (%s)", async (agreed, taken) => {
    const r = await hubRig({ clientCapabilities: [...HUB_OPTIONAL_CAPABILITIES, HUB_WELCOME_WIDE_CAPABILITY], ...(agreed ? {} : { clientHeaderFeatures: HUB_HEADER_FEATURES.filter(f => f !== HUB_CANNOT_ANSWER_RECEIPT_CAPABILITY) }) }); ends.push(() => r.close()); await r.pair();
    r.setReceive(async (frame, link) => frame.type === "reconcile" ? { v: 1, requestId: frame.requestId, linkEpoch: link.linkEpoch, type: "reconcile", payload: { receipts: [], nextReceiptSequence: 0, more: false } }
      : frame.type === "receipt" ? { v: 1, requestId: frame.requestId, linkEpoch: link.linkEpoch, type: "receipt", payload: frame.payload } : undefined);
    const c = r.client(); await c.value.start(); await vi.waitFor(() => expect(c.state.link).toBeTruthy());
    const link = c.state.link!, tell = (reasonCode?: string) => link.exchange({ v: 1, type: "receipt", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: { messageId: randomUUID(), contentDigest: sha256("q"), stage: "failed", sequence: 1, at: Date.now(), ...(reasonCode ? { reasonCode } : {}) } } as never, "receipt").then(() => true, () => false);
    expect(await tell(), "a plain end is always taken").toBe(true); expect(await tell("cannot-answer")).toBe(agreed);
    expect(r.received.filter(f => f.type === "receipt" && f.payload.reasonCode === "cannot-answer")).toHaveLength(taken);
  });
});

describe("sharing it", () => {
  it.each(["acp", "windows"] as const)("%s: not offered, refused by the Fleet, and allowed again after a change", async why => {
    const f = await fleet(); f.set.why = why;
    expect(f.row()).toMatchObject({ state: "withdrawn", enforceable: false, reason: `cannot_answer_${why}` });
    expect(() => f.api.publish({ agent: "notes", dataViewId: "agent", tools: [], expectedRevision: 0 })).toThrow("not_enforceable");
    expect(f.row().state).toBe("withdrawn"); expect(f.port().blocked!()).toEqual([]);
    f.set.why = null; expect(f.row()).toMatchObject({ enforceable: true }); expect(f.row()).not.toHaveProperty("reason"); await f.share(true);
    // Shared, then switched: the owner is told, the share stays, and it can be stopped.
    f.set.why = why; expect(f.row()).toMatchObject({ state: "published", enforceable: false, reason: `cannot_answer_${why}` }); expect(f.port().blocked!()).toEqual([{ agent: "notes", why }]);
    f.set.why = null; expect(f.port().blocked!()).toEqual([]); expect(f.row()).toMatchObject({ state: "published", enforceable: true });
    f.set.why = why; await f.api.withdraw(f.row().exposureId!, f.row().revision); expect(f.port().blocked!()).toEqual([]);
  });
});

describe("the owner's Needs you", () => {
  it("one item while the agent is set up that way, in its own words", () => {
    const fm: any = { hubShareLapse: { blocked: () => blocked }, hubShareBlockSeen: new Map() }; let blocked = [{ agent: "notes", why: "acp" }];
    vi.useFakeTimers({ now: 1000 }); ends.push(() => { vi.useRealTimers(); setLocale("en"); });
    const read = () => FleetManager.prototype.hubShareBlocks.call(fm);
    expect(read()).toEqual([{ agent: "notes", why: "acp", since: 1000 }]); vi.setSystemTime(5000); expect(read()[0]!.since).toBe(1000);
    const [item] = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], ownerOf: () => undefined, hubShareBlocks: read() } as never);
    expect(item).toMatchObject({ type: "hub", instance: "notes", reason: "hub_share_blocked", hubShareBlocked: "acp", since: 1000 });
    const line = (why: string) => (NeedsYouHub.prototype as any).lineTitle.call({ ctx: { t } }, { ...item, hubShareBlocked: why });
    setLocale("en"); expect(line("acp")).toContain("Shared on the Hub, but can't take questions"); expect(line("acp")).toContain("Change its execution mode to Terminal (tmux), or stop sharing it."); expect(line("windows")).toContain("Stop sharing it.");
    setLocale("zh-TW"); expect(line("acp")).toContain("已分享到 Hub，但收不到問題"); expect(line("windows")).toContain("請停止分享。");
    blocked = []; expect(read()).toEqual([]); blocked = [{ agent: "notes", why: "acp" }]; expect(read()[0]!.since).toBe(5000);
  });
});

describe("what the asker sees", () => {
  it.each([["someone else's agent", false], ["their own", true]])("%s: the Hub keeps the reason, and the page keeps the question and says who can check the agent", async (_name, own) => {
    const r = await s3bRig(); ends.push(() => r.close());
    const asker = r.addPerson("asker", "Asker"), fleetId = randomUUID(), exposureId = randomUUID();
    r.store.mutate({ requestId: randomUUID(), at: Date.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, s => { s.fleets.push({ id: fleetId, owner: r.admin, generation: 1, credentialHash: "a".repeat(64), status: "active" }); });
    const link = r.link(fleetId, r.admin, 1, ["welcome-caps-v1", HUB_CANNOT_ANSWER_RECEIPT_CAPABILITY]); r.http.memberConnected!(link);
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
    const admin = await r.signIn("admin"), a = own ? admin : await r.signIn("asker"), grant = own ? null : await r.fixtureGrant(admin, { exposureId, exposureRevision: 1, login: "asker", days: 7 });
    const opened = await r.call(a, "POST", "/hub/v1/rooms", { exposureId, ...(grant ? { grantId: grant.json.grant.id } : {}) }); expect(opened.status, opened.text).toBe(200); const roomId = opened.json.room.id, text = "What is next?";
    const asked = await r.call(a, "POST", `/hub/v1/rooms/${roomId}/messages`, { text, idempotencyKey: randomUUID() }); expect(asked.status, asked.text).toBe(200);
    await r.http.receive(r.frame("receipt", { messageId: asked.json.id, contentDigest: createHash("sha256").update(text).digest("hex"), stage: "failed", sequence: 1, at: Date.now(), reasonCode: "cannot-answer" }, link) as never, link);
    const detail = (await r.call(a, "GET", `/hub/v1/rooms/${roomId}`)).json, messages = (await r.call(a, "GET", `/hub/v1/rooms/${roomId}/messages`)).json.messages;
    expect(messages.find((m: any) => m.id === asked.json.id)).toMatchObject({ text, stage: "not-answered", reasonCode: "cannot-answer" });
    const p = page({ url: "http://127.0.0.1:19280/ui/hub" }); ends.push(() => p.restore());
    const i18n = await import("/assets/app-i18n.js" as string), { createRoomStore } = await import("/ui/js/hub-room-thread.js" as string); ends.push(() => { i18n.setLang("en", { store: false }); });
    expect(detail.room.agent.owner).toEqual({ name: "Hub Admin", ...(own ? { mine: true } : {}) });
    for (const [lang, said] of own ? [["en", "Notes can't take questions from the Hub. You can check it."], ["zh-TW", "Notes 無法接收 Hub 的問題，你可以檢查一下。"]]
      : [["en", "Notes can't take questions from the Hub. Its owner, Hub Admin, can check it."], ["zh-TW", "Notes 無法接收 Hub 的問題，可以請擁有者 Hub Admin 檢查。"]]) {
      i18n.setLang(lang, { store: false });
      const st = createRoomStore(roomId, { client: { room: async () => ({ ok: true, ...detail }), roomMessages: async () => ({ ok: true, messages, more: false }), subscribeRooms: () => () => {}, markRoomRead: async () => ({ ok: true }) }, meId: personKeyString(own ? r.admin : asker) });
      await vi.waitFor(() => expect(st.loaded()).toBe(true));
      expect(st.messages().map((m: any) => m.text)).toEqual([text, said]); st.stop();
    }
  });
});
