/**
 * M-4399 PR2: when a Hub asker withdraws a question, the Hub tells the Fleet holding it (question.withdraw, behind
 * question-withdraw-v1), and that Fleet stops its agent's answer — only when the agent's current Hub turn is exactly that
 * question; anything else changes nothing. Older Fleets never get the frame (the Hub discards their late answer).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { hubRig } from "./helpers/hub-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { hubWelcomeCapabilities } from "../src/hub/server.js";
import { HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY, parseServerFrame } from "../src/hub/protocol.js";
import { HubRoomAskAdapter, migrateRoomAsks, type RoomAskLink } from "../src/hub/member/room-ask.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";
import type { HubMemberLink } from "../src/hub/client.js";
import { memberLinkCapabilities, withdrawHubTurn } from "../src/hub/compose/member.js";
import { hubLinkCapabilities } from "../src/hub/compose/server.js";
import { HUB_QUESTION_WITHDRAW_CAPABILITY } from "../src/hub/question-withdraw-model.js";
import { FleetManager } from "../src/fleet-manager.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
const rigs: Awaited<ReturnType<typeof hubRig>>[] = [];
afterEach(async () => { vi.restoreAllMocks(); await r?.close(); r = undefined; for (const x of rigs.splice(0)) await x.close(); });
const W = HUB_QUESTION_WITHDRAW_CAPABILITY;

describe("question-withdraw-v1 on the wire", () => {
  it("is bilateral, and offered by the Hub; a Fleet lists it only when it can stop a turn", () => {
    const configured = ["welcome-caps-v1", W];
    expect(hubWelcomeCapabilities(configured, ["welcome-caps-v1"])).toEqual(["welcome-caps-v1"]);
    expect(hubWelcomeCapabilities(configured, ["welcome-caps-v1", W])).toEqual(configured);
    expect(hubLinkCapabilities({} as never)).toContain(W);
    const f = { updates: true, askerIdentity: true, roomAsk: true, roomPost: true };
    expect(memberLinkCapabilities({ ...f, withdraw: true })).toContain(W);
    expect(memberLinkCapabilities(f)).not.toContain(W);
  });
  it("the frame is strict: a room id and a message id, nothing else", () => {
    const frame = (payload: unknown) => JSON.stringify({ v: 1, type: "question.withdraw", requestId: randomUUID(), linkEpoch: 1, payload });
    const ok = { roomId: randomUUID(), messageId: randomUUID() };
    expect(parseServerFrame(frame(ok))).toMatchObject({ type: "question.withdraw", payload: ok });
    for (const bad of [{ ...ok, extra: 1 }, { roomId: ok.roomId }, { ...ok, messageId: "not-a-uuid" }, { ...ok, roomId: 7 }]) expect(() => parseServerFrame(frame(bad))).toThrow();
  });
  it("a member that did not offer it is never sent it (the Hub's send gate)", async () => {
    const x = await hubRig({ serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES, W] }); rigs.push(x);
    const profile = await x.pair(), old = x.client(undefined, undefined, HUB_OPTIONAL_CAPABILITIES); await old.value.start();
    expect(old.state.link!.features.has(W)).toBe(false);
    await expect(x.server.send(profile.fleetId, { v: 1, type: "question.withdraw", requestId: randomUUID(), linkEpoch: old.state.link!.linkEpoch,
      payload: { roomId: randomUUID(), messageId: randomUUID() } })).rejects.toThrow("incompatible");
  });
  it("a member that offered it receives it", async () => {
    const caps = [...HUB_OPTIONAL_CAPABILITIES, W];
    const x = await hubRig({ serverCapabilities: caps }); rigs.push(x);
    const profile = await x.pair(), got: unknown[] = [];
    const c = x.client(async frame => { if (frame.type === "question.withdraw") got.push(frame.payload); }, undefined, caps); await c.value.start();
    expect(c.state.link!.features.has(W)).toBe(true);
    const payload = { roomId: randomUUID(), messageId: randomUUID() };
    await x.server.send(profile.fleetId, { v: 1, type: "question.withdraw", requestId: randomUUID(), linkEpoch: c.state.link!.linkEpoch, payload });
    await vi.waitFor(() => expect(got).toEqual([payload]));
  });
});

const caps = ["welcome-caps-v1", "room-ask-v1"];
const withdrawals = () => r!.sent.filter(s => s.frame.type === "question.withdraw").map(s => ({ fleetId: s.fleetId, payload: s.frame.payload }));
async function group() {
  r = await s3bRig({ realAudit: true });
  const alex = r.addPerson("alex", "Alex"), a = await r.signIn("alex"), admin = await r.signIn("admin");
  const fleetNew = randomUUID(), fleetOld = randomUUID();
  const linkNew = r.link(fleetNew, r.admin, 1, [...caps, W]), linkOld = r.link(fleetOld, r.admin, 1, caps);
  const exposure = (fleetId: string, name: string): HubExposure => ({ id: randomUUID(), fleetId, owner: r!.admin, displayName: name, revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const eNew = exposure(fleetNew, "New"), eOld = exposure(fleetOld, "Old");
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [eNew] }, linkNew) as never, linkNew);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [eOld] }, linkOld) as never, linkOld);
  const made = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex)] }); const id = made.json.room.id as string;
  for (const e of [eNew, eOld]) expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: e.id })).status).toBe(200);
  const messages = `/hub/v1/rooms/${id}/messages`;
  const ask = async (mentions: string[]) => (await r!.call(a, "POST", messages, { text: "Q", mentions, idempotencyKey: randomUUID() })).json.id as string;
  const askOf = (exposureId: string) => r!.sent.filter(s => s.frame.type === "room.ask" && (s.frame.payload as HubRoomAsk).exposureId === exposureId).map(s => (s.frame.payload as HubRoomAsk).messageId);
  return { a, id, messages, ask, askOf, eNew, eOld, fleetNew, fleetOld };
}

describe("the Hub tells the Fleet that holds a withdrawn group question", () => {
  it("only the Fleet it was already sent to, only on a link with question-withdraw-v1, with the room and the delivery id", async () => {
    const w = await group(), post = await w.ask([w.eNew.id, w.eOld.id]);
    await vi.waitFor(() => { expect(w.askOf(w.eNew.id)).toHaveLength(1); expect(w.askOf(w.eOld.id)).toHaveLength(1); });
    expect((await r!.call(w.a, "POST", `${w.messages}/${post}/withdraw`, {})).status).toBe(200);
    expect(withdrawals()).toEqual([{ fleetId: w.fleetNew, payload: { roomId: w.id, messageId: w.askOf(w.eNew.id)[0] } }]);
  });
  it("nothing for a delivery never sent (queued): no agent has it", async () => {
    const w = await group(); r!.setTransport(false);
    const post = await w.ask([w.eNew.id]);
    r!.setTransport(true);                                // the notice could go out now: only "never sent" holds it back
    expect(r!.db.prepare("SELECT state FROM hub_room_deliveries WHERE parent_id=?").get(post)).toEqual({ state: "queued" });
    expect((await r!.call(w.a, "POST", `${w.messages}/${post}/withdraw`, {})).status).toBe(200);
    expect(withdrawals()).toEqual([]);
  });
});

async function direct(withdrawCap: boolean) {
  r = await s3bRig({ realAudit: true }); const owner = r.addPerson("owner", "Owner"); r.addPerson("alex", "Alex");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner, 1, withdrawCap ? [W] : []);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Synthetic", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("owner"), a = await r.signIn("alex");
  const grant = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "alex", days: 7 });
  const roomId = (await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.json.grant.id })).json.room.id as string;
  const messages = `/hub/v1/rooms/${roomId}/messages`;
  const ask = async () => (await r!.call(a, "POST", messages, { text: "Q", idempotencyKey: randomUUID() })).json.id as string;
  return { a, fleetId, roomId, messages, ask };
}

describe("the Hub tells the Fleet that holds a withdrawn 1:1 question", () => {
  it("once it was sent there, with question-withdraw-v1: the room and the question id", async () => {
    const w = await direct(true), id = await w.ask();
    await vi.waitFor(() => expect(r!.sent.some(s => s.frame.type === "question")).toBe(true));
    expect((await r!.call(w.a, "POST", `${w.messages}/${id}/withdraw`, {})).status).toBe(200);
    expect(withdrawals()).toEqual([{ fleetId: w.fleetId, payload: { roomId: w.roomId, messageId: id } }]);
  });
  it("nothing to an older Fleet (no question-withdraw-v1)", async () => {
    const w = await direct(false), id = await w.ask();
    await vi.waitFor(() => expect(r!.sent.some(s => s.frame.type === "question")).toBe(true));
    expect((await r!.call(w.a, "POST", `${w.messages}/${id}/withdraw`, {})).status).toBe(200);
    expect(withdrawals()).toEqual([]);
  });
  it("nothing for a question never sent (still queued on the Hub)", async () => {
    const w = await direct(true); r!.setTransport(false);
    const id = await w.ask();
    r!.setTransport(true);                                // the notice could go out now: only "never sent" holds it back
    expect(r!.db.prepare("SELECT stage,sent_epoch FROM hub_messages WHERE id=?").get(id)).toEqual({ stage: "queued", sent_epoch: 0 });
    expect((await r!.call(w.a, "POST", `${w.messages}/${id}/withdraw`, {})).status).toBe(200);
    expect(withdrawals()).toEqual([]);
  });
});

describe("the member finds the turn and asks its host to stop it", () => {
  const turn = { agent: "worker", correlationId: "hub-1" };
  const source = (hit: string | null, roomOk = "room-1") => ({ withdrawnTurn: (m: string, room: string) => m === hit && room === roomOk ? turn : null });
  it("stops through the host for the source that has it; the outcome is the host's", () => {
    const stop = vi.fn((_a: string, _c: string) => "stopped" as const);
    expect(withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [source(null), source("m-1")], stop)).toBe("stopped");
    expect(stop).toHaveBeenCalledExactlyOnceWith("worker", "hub-1");
    expect(withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [source("m-1")], () => "not-current")).toBe("not-current");
  });
  it("not found (another message, another room), no host, or a failing lookup: nothing is stopped", () => {
    const stop = vi.fn(() => "stopped" as const);
    expect(withdrawHubTurn({ roomId: "room-1", messageId: "m-2" }, [source("m-1")], stop)).toBe("not-found");
    expect(withdrawHubTurn({ roomId: "room-2", messageId: "m-1" }, [source("m-1")], stop)).toBe("not-found");
    expect(stop).not.toHaveBeenCalled();
    expect(withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [source("m-1")], undefined)).toBe("unavailable");
    expect(withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [{ withdrawnTurn: () => { throw new Error("db closed"); } }], stop)).toBe("failed");
    // Fable #5158: a frame on a link already replaced is ignored before any lookup.
    const lookup = vi.fn(() => turn);
    expect(withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [{ withdrawnTurn: lookup }], stop, () => false)).toBe("stale-link");
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("FleetManager stops only the agent's current Hub turn, with one line for the owner", () => {
  const withFm = (run: (fm: FleetManager, escapes: string[], lines: [string, string][]) => void) => () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-withdraw-m4399-"));
    const fm = new FleetManager(dir), escapes: string[] = [], lines: [string, string][] = [];
    try {
      (fm as any).fleetConfig = { instances: { worker: {}, other: {} } };
      for (const name of ["worker", "other"]) (fm as any).daemons.set(name, { sendEscape: async () => { escapes.push(name); } });
      vi.spyOn(fm, "notifyInstanceTopic").mockImplementation((name: string, text: string) => { lines.push([name, text]); return true; });
      run(fm, escapes, lines);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const stop = (fm: FleetManager, agent: string, cid: string) => (fm as any).stopWithdrawnHubTurn(agent, cid);
  it("the current turn is exactly that question: interrupted, and the owner's chat says so once", withFm((fm, escapes, lines) => {
    (fm as any).hubTurnSignal("worker", { type: "hub_question_input", correlationId: "hub-q1", contactLimit: false });
    const cancel = vi.spyOn(fm, "cancelInstance");
    expect(stop(fm, "worker", "hub-q1")).toBe("stopped");
    expect(escapes).toEqual(["worker"]);
    expect(lines).toEqual([["worker", "The person who asked withdrew this Hub question, so the answer was stopped."]]);
    expect(cancel).not.toHaveBeenCalled();                               // no queued message dropped, nothing else settled
  }));
  it("another question's turn, no turn, or another agent: nothing is interrupted or posted", withFm((fm, escapes, lines) => {
    (fm as any).hubTurnSignal("worker", { type: "hub_question_input", correlationId: "hub-q2", contactLimit: false });
    expect(stop(fm, "worker", "hub-q1")).toBe("not-current");
    expect(stop(fm, "other", "hub-q2")).toBe("not-current");
    (fm as any).hubTurnSignal("worker", { type: "hub_question_turn_ended", correlationId: "hub-q2" });
    expect(stop(fm, "worker", "hub-q2")).toBe("not-current");
    expect(escapes).toEqual([]); expect(lines).toEqual([]);
  }));
  it("an agent with no daemon, or a native runtime agent: unavailable, nothing posted", withFm((fm, escapes, lines) => {
    (fm as any).hubTurnSignal("worker", { type: "hub_question_input", correlationId: "hub-q1", contactLimit: false });
    (fm as any).hubTurnSignal("other", { type: "hub_question_input", correlationId: "hub-q2", contactLimit: false });
    (fm as any).daemons.delete("worker");
    expect(stop(fm, "worker", "hub-q1")).toBe("unavailable");
    (fm as any).fleetConfig.instances.other = { runtime: "windows" };   // a native Windows agent: not interrupted from here
    expect(stop(fm, "other", "hub-q2")).toBe("unavailable");
    expect(escapes).toEqual([]); expect(lines).toEqual([]);
  }));
});

// End to end over pinned TLS/WSS: the real Hub, a real member link and the real room-ask adapter (as R3's integration).

describe("end to end: a withdrawn room question reaches the Fleet holding it, and only its turn is asked to stop", () => {
  it("the asker withdraws while the agent has it: the member finds that delivery's turn (this room only)", async () => {
    const capabilities = [...HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY, W], net = await hubRig({ serverCapabilities: capabilities });
    const web = await s3bRig({ administrator: net.owner }), db = new Database(":memory:");
    let adapter: HubRoomAskAdapter | undefined;
    try {
      web.httpDeps.transport = () => net.server; web.httpDeps.store = net.store; web.httpDeps.pairing = net.pairing; await web.restartHttp();
      net.setReceive(async (frame, link) => web.http.receive(frame, link));
      const profile = await net.pair(), admin = await web.signIn("admin"), exposure = randomUUID(), inputs: HubRepresentativeDelivery[] = [];
      migrateRoomAsks(db);
      adapter = new HubRoomAskAdapter({ db, bindingKey: `${profile.fleetId}:owned-test-issuer`, encryptionKey: randomBytes(32), current: () => true,
        localExposure: id => id === exposure ? { agent: "owned-agent", consentId: exposure, revision: 1, token: "owned-lifecycle" } : null,
        deliver: async input => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; } });
      const bridge = (link: HubMemberLink): RoomAskLink => ({ current: () => link.current(), features: link.features,
        sendAnswer: async answer => { await link.send({ v: 1, type: "room.answer", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: answer }); } });
      const stops: [string, string][] = [], outcomes: string[] = [];
      const member = net.client(async (frame, link) => {
        const source = bridge(link); adapter!.connected(source);
        if (frame.type === "room.ask") adapter!.accept(frame.payload, source);
        if (frame.type === "room.answer-ack") adapter!.acknowledge(frame.payload, source);
        if (frame.type === "question.withdraw") outcomes.push(withdrawHubTurn(frame.payload, [adapter!], (agent, cid) => { stops.push([agent, cid]); return "stopped"; }));
      }, undefined, capabilities);
      await member.value.start(); adapter.connected(bridge(member.state.link!));
      expect(member.state.link!.features.has(W)).toBe(true);
      await member.state.link!.send({ v: 1, type: "exposure.snapshot", requestId: randomUUID(), linkEpoch: member.state.link!.linkEpoch,
        payload: { revision: 1, exposures: [{ id: exposure, fleetId: profile.fleetId, owner: net.owner, displayName: "Owned agent", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "a".repeat(64) }] } });
      await vi.waitFor(() => expect(web.db.prepare("SELECT id FROM hub_exposures").get()).toEqual({ id: exposure }));
      const room = (await web.call(admin, "POST", "/hub/v1/rooms", { name: "Withdraw E2E", agents: [exposure] })).json.room.id as string;
      const ask = async (text: string) => (await web.call(admin, "POST", `/hub/v1/rooms/${room}/messages`, { text, mentions: ["all"], idempotencyKey: randomUUID() })).json.id as string;
      // An answered question is never a turn to stop.
      const first = await ask("Answered first");
      await vi.waitFor(() => expect(inputs).toHaveLength(1)); await adapter.settled();
      await adapter.report({ correlationId: inputs[0]!.correlationId!, caller: "owned-agent", text: "Done" });
      await vi.waitFor(() => expect(web.db.prepare("SELECT state FROM hub_room_deliveries WHERE parent_id=?").get(first)).toEqual({ state: "answered" }));
      const answered = (web.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(first) as { id: string }).id;
      expect(adapter.withdrawnTurn(answered, room)).toBeNull();
      const post = await ask("Owned input");
      await vi.waitFor(() => expect(inputs).toHaveLength(2)); await adapter.settled();
      const delivery = (web.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(post) as { id: string }).id;
      expect(adapter.withdrawnTurn(delivery, randomUUID())).toBeNull();              // another room: not this turn
      expect((await web.call(admin, "POST", `/hub/v1/rooms/${room}/messages/${post}/withdraw`, {})).status).toBe(200);
      await vi.waitFor(() => expect(outcomes).toEqual(["stopped"]));
      expect(stops).toEqual([["owned-agent", inputs[1]!.correlationId!]]);
    } finally { await adapter?.close(); await web.close(); await net.close(); db.close(); }
  });
});
