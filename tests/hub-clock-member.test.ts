/**
 * A connected Fleet whose clock is off from the Hub's. The Hub stamps its time on the member link's upgrade (and its pairing
 * answers); the Fleet judges the Hub's leases, asker envelopes and room asker proofs — and a pairing's 10 minutes — in the
 * Hub's time. A minute off either way, questions and room asks are delivered and answered, and pairing begins. Before,
 * a Fleet clock about 1 s behind refused every lease (questions held "stale"), and 5 s behind refused room asker proofs.
 * Past 5 minutes the offset is not applied (this computer's clock decides, as before), and the link warns how far off.
 */
import { createPrivateKey, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { hubRig, publishAgentWithSharingPolicy } from "./helpers/hub-rig.js";
import { createHubMemberFactory } from "../src/hub/compose/member.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY } from "../src/hub/protocol.js";
import { HUB_ROOM_ASKER_IDENTITY_CAPABILITY } from "../src/hub/room-asker-identity-model.js";
import { signRoomAsker, roomAskIdentityDigest } from "../src/hub/room-asker-identity.js";
import { operationDigest, sha256, signAsker } from "../src/hub/identity.js";
import { beginHubPairing } from "../src/hub/pairing-client.js";
import { HubClock } from "../src/hub/clock.js";
import type { HubMemberExposureApi } from "../src/hub/member/exposure-api.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";
import type { HubMountedService } from "../src/hub/mount.js";
import type { HubReceipt, HubQuestion, HubRoomAsk } from "../src/hub/types.js";

const MIN = 60_000;
const rigs: Awaited<ReturnType<typeof hubRig>>[] = [], services: HubMountedService[] = [];
afterEach(async () => { for (const s of services.splice(0)) { s.fence(); await s.close(); } for (const r of rigs.splice(0)) await r.close(); vi.restoreAllMocks(); });

/** A real Hub link (TLS/WSS) and a composed member whose clock is `skew` ms off the Hub's (the Hub: this process's clock). */
async function harness(skew: number, clock?: { local: () => number; steady: () => number }) {
  const r = await hubRig({ serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY, "fleet-update-v1", HUB_ROOM_ASKER_IDENTITY_CAPABILITY] }); rigs.push(r);
  const profile = await r.pair();
  let api: HubMemberExposureApi | null = null, reports: any, delivered: ((agent: string, cid: string) => void) | null = null, epoch = 0;
  const inputs: HubRepresentativeDelivery[] = [], receipts: HubReceipt[] = [], links: string[] = [], logs: Array<{ level: string; label: string; meta?: Record<string, unknown> }> = [];
  const questions = new Map<string, HubQuestion>(), leases: string[] = [];
  r.setReceive(async (frame, link) => {
    epoch = link.linkEpoch;
    const common = { v: 1 as const, requestId: frame.requestId, linkEpoch: link.linkEpoch };
    if (frame.type === "reconcile") return { ...common, type: "reconcile", payload: { receipts: [], nextReceiptSequence: 0, more: false } };
    if (frame.type === "exposure.snapshot") return;
    if (frame.type === "receipt") { receipts.push(frame.payload); return { ...common, type: "receipt", payload: frame.payload }; }
    // The Hub's lease: its own now + 4 s, exactly as the Hub's policy issues it.
    if (frame.type === "authorize.request") { leases.push(frame.payload.phase); return { ...common, type: "authorize.result", payload: { ok: true, lease: { decisionId: randomUUID(), messageId: frame.payload.messageId,
      operationId: frame.payload.operationId, phase: frame.payload.phase, operationDigest: operationDigest(frame.payload), exposureRevision: frame.payload.exposureRevision,
      revocationVersion: r.store.readVersion().revocationVersion, linkEpoch: link.linkEpoch, expiresAt: Date.now() + 4_000 } } }; }
    if (frame.type === "answer") return { ...common, type: "receipt", payload: { messageId: frame.payload.messageId, contentDigest: questions.get(frame.payload.messageId)!.identity.contentDigest, stage: "answered", sequence: 1, at: Date.now() } };
  });
  const create = createHubMemberFactory({ home: r.memberHome, components: MEMBER_COMPONENTS, boundHub: () => r.identity.hubId, ...(clock ? { now: clock.local, steady: clock.steady } : { now: () => Date.now() + skew }),
    agents: () => [{ name: "general", display: "General" }],
    representative: { agentToken: name => sha256(name), readState: () => ({ process: "running", execution: "idle" }),
      deliver: async input => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; },
      attachReports: fn => { reports = fn; }, attachQuestionDelivered: fn => { delivered = fn; } },
    attachRoomAskers: () => {}, fleetInfo: { version: "2.3.5", runsAsService: true }, versionRegistry: async () => "found" as const,
    updates: { idle: () => false, canInstall: async () => false, launch: async () => false, notify: () => true }, attachExposures: value => { api = value; }, attachAttention: () => {}, pokeAttention: () => {},
    linkState: state => { links.push(state); }, notice: () => {}, report: () => {},
    log: (level, label, meta) => { logs.push({ level, label, ...(meta ? { meta } : {}) }); } });
  const service = await create({ enabled: true }, () => true); services.push(service); await service.start();
  await vi.waitFor(() => expect(links).toContain("online"));
  const view = publishAgentWithSharingPolicy(api!, "general");
  await vi.waitFor(() => expect(r.received.some(f => f.type === "exposure.snapshot" && f.payload.exposures.some(e => e.id === view.exposureId))).toBe(true));
  const issuer = createPrivateKey(readFileSync(join(r.root, "hub/keys/issuer-key.pem")));
  /** A direct question, signed by the Hub at its own now. */
  const question = async (text: string) => {
    const now = Date.now(), q: HubQuestion = { text, identity: signAsker({ v: 1, issuer: r.identity.hubId, issuerKeyId: r.identity.issuerKeyId, messageId: randomUUID(), asker: r.owner, owner: r.owner,
      destinationFleetId: profile.fleetId, exposureId: view.exposureId!, roomId: randomUUID(), grantId: randomUUID(), grantRevision: 1, exposureRevision: 1,
      revocationVersion: r.store.readVersion().revocationVersion, contentDigest: sha256(text), issuedAt: now, expiresAt: now + 120_000, nonce: randomBytes(32).toString("hex") }, issuer) };
    questions.set(q.identity.messageId, q);
    await r.server.send(profile.fleetId, { v: 1, type: "question", requestId: randomUUID(), linkEpoch: epoch, payload: q });
    return q;
  };
  /** A room ask with the Hub's asker proof, issued at its own now. */
  const roomAsk = async () => {
    const ask: HubRoomAsk = { messageId: randomUUID(), roomId: randomUUID(), roomName: "Weekly", exposureId: view.exposureId!, asker: { name: "Alex" }, text: "What changed?", context: [] };
    const now = Date.now(), proof = signRoomAsker({ v: 1, issuer: profile.hub.hubId, issuerKeyId: profile.issuerKeyId, destinationFleetId: profile.fleetId, messageId: ask.messageId,
      roomId: ask.roomId, exposureId: ask.exposureId, exposureRevision: view.revision, linkEpoch: epoch, subject: { kind: "agent", id: `exposure/${randomUUID()}`, displayName: "Source agent" },
      contentDigest: roomAskIdentityDigest(ask), issuedAt: now, expiresAt: now + 120_000, retainedUntil: now + 3_600_000, nonce: "a".repeat(64) }, issuer);
    await r.server.send(profile.fleetId, { v: 1, type: "room.ask", requestId: randomUUID(), linkEpoch: epoch, payload: { ...ask, askerIdentity: proof } });
    return { ask, proof };
  };
  return { r, profile, inputs, receipts, logs, leases, question, roomAsk, reports: () => reports, delivered: () => delivered! };
}
const clockLine = (h: Awaited<ReturnType<typeof harness>>) => h.logs.find(l => l.label === "Hub clock differs from this computer's");

it.each([-MIN, MIN])("%i ms off: the link measures the Hub's clock, and a question is admitted, delivered and answered under the Hub's leases", async skew => {
  const h = await harness(skew);
  expect(clockLine(h)).toMatchObject({ level: "warn", meta: { applied: true } });
  expect(Math.abs(Number(clockLine(h)!.meta!.clockOffsetMs) + skew)).toBeLessThan(1_000);
  const q = await h.question("asked while the clocks differ by a minute");
  await vi.waitFor(() => expect(h.inputs.some(i => i.acceptedHubRequest?.messageId === q.identity.messageId)).toBe(true), { timeout: 5_000 });
  const input = h.inputs.find(i => i.acceptedHubRequest?.messageId === q.identity.messageId)!;
  h.delivered()(input.agent, input.correlationId);
  await vi.waitFor(() => expect(h.receipts.some(v => v.messageId === q.identity.messageId && v.stage === "delivered")).toBe(true));
  expect(await h.reports()({ caller: input.agent, correlationId: input.correlationId, text: "answered across the skew" })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(h.receipts.some(v => v.messageId === q.identity.messageId && v.stage === "answered")).toBe(true));
  expect(h.leases).toEqual(expect.arrayContaining(["admit", "begin", "release-answer"]));
  expect(h.logs.map(l => l.label)).not.toContain("Hub lease clock bound refused");
}, 20_000);

it.each([-MIN, MIN])("%i ms off, then the clock is set right while the link stays up: the next question is still answered", async skew => {
  let step = skew;
  const h = await harness(0, { local: () => Date.now() + step, steady: () => performance.now() });
  expect(Math.abs(Number(clockLine(h)!.meta!.clockOffsetMs) + skew)).toBeLessThan(1_000);
  step = 0; // Sync time now: this computer's clock steps a minute; the link (and its measurement) stays.
  const q = await h.question("asked after the clock was set right");
  await vi.waitFor(() => expect(h.inputs.some(i => i.acceptedHubRequest?.messageId === q.identity.messageId)).toBe(true), { timeout: 5_000 });
  const input = h.inputs.find(i => i.acceptedHubRequest?.messageId === q.identity.messageId)!;
  h.delivered()(input.agent, input.correlationId);
  expect(await h.reports()({ caller: input.agent, correlationId: input.correlationId, text: "answered after the step" })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(h.receipts.some(v => v.messageId === q.identity.messageId && v.stage === "answered")).toBe(true));
  expect(h.logs.map(l => l.label)).not.toContain("Hub lease clock bound refused");
}, 20_000);

it.each([0, -MIN, MIN])("%i ms off: a room ask with the Hub's asker proof reaches the agent, its asker verified", async skew => {
  const h = await harness(skew);
  const { ask, proof } = await h.roomAsk();
  await vi.waitFor(() => expect(h.inputs).toHaveLength(1), { timeout: 5_000 });
  expect(h.inputs[0]!.verifiedHubAsker).toEqual({ hubId: h.profile.hub.hubId, ...proof.subject });
  expect(h.inputs[0]!.text).toContain(ask.text);
}, 20_000);

it("6 minutes behind: past the limit the offset is not applied — the link warns how far off, and the Hub's question is refused as before", async () => {
  const h = await harness(-6 * MIN);
  expect(clockLine(h)).toMatchObject({ level: "warn", meta: { applied: false } });
  expect(Math.abs(Number(clockLine(h)!.meta!.clockOffsetMs) - 6 * MIN)).toBeLessThan(1_000);
  const q = await h.question("asked with the clock 6 minutes off");
  // Its asker envelope was issued 6 minutes in this computer's future: refused (held) before any lease, as before.
  await vi.waitFor(() => expect(h.logs).toContainEqual({ level: "warn", label: "Hub question held", meta: { messageId: q.identity.messageId, reason: "denied" } }), { timeout: 5_000 });
  expect(h.inputs).toHaveLength(0); expect(h.leases).toEqual([]);
}, 20_000);

it.each([-MIN, MIN])("%i ms off: pairing begins — its 10 minutes judged in the Hub's time", async skew => {
  const r = await hubRig(); rigs.push(r);
  const offer = await r.pairing.create(r.ctx, r.owner);
  const pending = await beginHubPairing({ home: r.memberHome, memberOrigin: r.memberOrigin, code: offer.code, current: () => true, now: () => Date.now() + skew });
  expect(pending.hub.hubId).toBe(r.identity.hubId);
});

it("the Hub clock: an offset within 5 minutes is applied, one past it is recorded but not applied", () => {
  let local = 1_000_000;
  const clock = new HubClock(() => local);
  expect(clock.now()).toBe(1_000_000); expect(clock.offsetMs).toBeUndefined();
  clock.measured(60_000); expect(clock.now()).toBe(1_060_000); expect(clock.offsetMs).toBe(60_000);
  clock.measured(-299_999); local += 1; expect(clock.now()).toBe(1_000_001 - 299_999);
  clock.measured(300_001); expect(clock.now()).toBe(1_000_001); expect(clock.offsetMs).toBe(300_001);
  clock.measured(Number.NaN); expect(clock.offsetMs).toBe(300_001);
});

it("the Hub clock: a step of this computer's clock after the measurement moves the offset with it", () => {
  let local = 1_000_000, steady = 50;
  const clock = new HubClock(() => local, () => steady);
  clock.measured(60_000); expect(clock.now()).toBe(1_060_000);
  local += 1_000; steady += 1_000; expect(clock.now()).toBe(1_061_000); expect(clock.offsetMs).toBe(60_000);
  local += 60_000; expect(clock.offsetMs).toBe(0); expect(clock.now()).toBe(1_061_000);
  // Past the limit: recorded, not applied — until a clock set brings it back within.
  clock.measured(400_000); expect(clock.now()).toBe(local);
  local += 400_000; expect(clock.offsetMs).toBe(0); expect(clock.now()).toBe(local);
  local -= 700_000; expect(clock.offsetMs).toBe(700_000); expect(clock.now()).toBe(local);
});
