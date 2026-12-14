/**
 * M-4399 PR2: when a Hub asker withdraws a question, the Hub tells the Fleet holding it (question.withdraw, behind
 * question-withdraw-v1), and that Fleet stops its agent's answer — only when the agent's current Hub turn is exactly that
 * question; anything else changes nothing. Older Fleets never get the frame (the Hub discards their late answer).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
import { freezeHubRequestSnapshot } from "../src/request-hub-context.js";
import { hubLinkCapabilities } from "../src/hub/compose/server.js";
import { HUB_QUESTION_WITHDRAW_CAPABILITY } from "../src/hub/question-withdraw-model.js";
import { FleetManager } from "../src/fleet-manager.js";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { withinNotice } from "../src/hub/question-withdraw-model.js";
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
  return { a, id, messages, ask, askOf, eNew, eOld, fleetNew, fleetOld, linkNew };
}

describe("the Hub tells the Fleet that holds a withdrawn group question", () => {
  it("only the Fleet it was already sent to, only on a link with question-withdraw-v1, with the room and the delivery id", async () => {
    const w = await group(), post = await w.ask([w.eNew.id, w.eOld.id]);
    await vi.waitFor(() => { expect(w.askOf(w.eNew.id)).toHaveLength(1); expect(w.askOf(w.eOld.id)).toHaveLength(1); });
    expect((await r!.call(w.a, "POST", `${w.messages}/${post}/withdraw`, {})).status).toBe(200);
    await vi.waitFor(() => expect(withdrawals()).toEqual([{ fleetId: w.fleetNew, payload: { roomId: w.id, messageId: w.askOf(w.eNew.id)[0] } }]));
  });
  it("nothing to a Fleet whose link is no longer current (Fable #5158)", async () => {
    const w = await group(), post = await w.ask([w.eNew.id]);
    await vi.waitFor(() => expect(w.askOf(w.eNew.id)).toHaveLength(1));
    w.linkNew.alive = false;                              // that link was replaced (or ended) since the question went out
    expect((await r!.call(w.a, "POST", `${w.messages}/${post}/withdraw`, {})).status).toBe(200);
    await new Promise(d => setTimeout(d, 20));
    expect(withdrawals()).toEqual([]);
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
  return { a, fleetId, roomId, messages, ask, link };
}

describe("the withdraw never waits on a notice (Prism #5158)", () => {
  const holdNotices = () => {
    const real = r!.httpDeps.transport;
    (r!.httpDeps as any).transport = () => { const t = real(); return t && { ...t, send: (fleetId: string, frame: any) => frame.type === "question.withdraw" ? new Promise(() => {}) : t.send(fleetId, frame) }; };
  };
  it("group: a Fleet that never accepts the notice does not hold the committed withdraw", async () => {
    const w = await group(), post = await w.ask([w.eNew.id]);
    await vi.waitFor(() => expect(w.askOf(w.eNew.id)).toHaveLength(1));
    holdNotices();
    const out = await Promise.race([r!.call(w.a, "POST", `${w.messages}/${post}/withdraw`, {}), new Promise<null>(d => setTimeout(() => d(null), 2_000))]);
    expect(out?.status).toBe(200);
  });
  it("1:1: the same", async () => {
    const w = await direct(true), id = await w.ask();
    await vi.waitFor(() => expect(r!.sent.some(s => s.frame.type === "question")).toBe(true));
    holdNotices();
    const out = await Promise.race([r!.call(w.a, "POST", `${w.messages}/${id}/withdraw`, {}), new Promise<null>(d => setTimeout(() => d(null), 2_000))]);
    expect(out?.status).toBe(200);
  });
  it("a notice the Fleet never accepts is given up after its bound", async () => {
    vi.useFakeTimers();
    try {
      let settled = false;
      void withinNotice(new Promise(() => {}), 5_000).then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(4_999); expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1); expect(settled).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});

describe("the Hub tells the Fleet that holds a withdrawn 1:1 question", () => {
  it("once it was sent there, with question-withdraw-v1: the room and the question id", async () => {
    const w = await direct(true), id = await w.ask();
    await vi.waitFor(() => expect(r!.sent.some(s => s.frame.type === "question")).toBe(true));
    expect((await r!.call(w.a, "POST", `${w.messages}/${id}/withdraw`, {})).status).toBe(200);
    await vi.waitFor(() => expect(withdrawals()).toEqual([{ fleetId: w.fleetId, payload: { roomId: w.roomId, messageId: id } }]));
  });
  it("nothing to a Fleet whose link is no longer current (Fable #5158)", async () => {
    const w = await direct(true), id = await w.ask();
    await vi.waitFor(() => expect(r!.sent.some(s => s.frame.type === "question")).toBe(true));
    w.link.alive = false;
    expect((await r!.call(w.a, "POST", `${w.messages}/${id}/withdraw`, {})).status).toBe(200);
    await new Promise(d => setTimeout(d, 20));
    expect(withdrawals()).toEqual([]);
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
  it("stops through the host for the source that has it; the outcome is the host's", async () => {
    const stop = vi.fn(async (_a: string, _c: string) => "stopped" as const);
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [source(null), source("m-1")], stop)).toBe("stopped");
    expect(stop).toHaveBeenCalledOnce(); expect(stop.mock.calls[0]!.slice(0, 2)).toEqual(["worker", "hub-1"]);
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [source("m-1")], async () => "not-current")).toBe("not-current");
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [source("m-1")], async () => { throw new Error("gone"); })).toBe("failed");
    // Prism #5158 round 2: the link's check goes with the stop, to be checked again at the key.
    let live = true; const seen = vi.fn(async (_a: string, _c: string, current?: () => boolean) => { live = false; return current?.() === false ? "not-current" as const : "stopped" as const; });
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [source("m-1")], seen, () => live)).toBe("not-current");
  });
  it("not found (another message, another room), no host, or a failing lookup: nothing is stopped", async () => {
    const stop = vi.fn(async () => "stopped" as const);
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-2" }, [source("m-1")], stop)).toBe("not-found");
    expect(await withdrawHubTurn({ roomId: "room-2", messageId: "m-1" }, [source("m-1")], stop)).toBe("not-found");
    expect(stop).not.toHaveBeenCalled();
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [source("m-1")], undefined)).toBe("unavailable");
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [{ withdrawnTurn: () => { throw new Error("db closed"); } }], stop)).toBe("failed");
    // Fable #5158: a frame on a link already replaced is ignored before any lookup.
    const lookup = vi.fn(() => turn);
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [{ withdrawnTurn: lookup }], stop, () => false)).toBe("stale-link");
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("M-4399 PR3: a withdrawn question that never reached the agent ends where it waits", () => {
  const turn = { agent: "worker", correlationId: "hub-1" };
  it("dropped from the agent's queue: that source ends its row; stopped or not-current: no row change", async () => {
    const dropped = vi.fn(), queued = vi.fn(() => true);
    const src = { withdrawnTurn: (m: string, r: string) => m === "m-1" && r === "room-1" ? turn : null, withdrawDropped: dropped, withdrawQueued: queued };
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [src], async () => "dropped")).toBe("dropped");
    expect(dropped.mock.calls).toEqual([["m-1", "room-1", "hub-1"]]);
    for (const outcome of ["stopped", "not-current", "unavailable"] as const) expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [src], async () => outcome)).toBe(outcome);
    expect(dropped).toHaveBeenCalledOnce(); expect(queued).not.toHaveBeenCalled();
  });
  it("still queued on this Fleet (no turn anywhere): the source that holds it ends it, with no stop; none: not found", async () => {
    const stop = vi.fn(async () => "stopped" as const);
    const none = { withdrawnTurn: () => null, withdrawQueued: vi.fn(() => false) }, holds = { withdrawnTurn: () => null, withdrawQueued: vi.fn(() => true) };
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [none, holds], stop)).toBe("withdrawn-queued");
    expect(holds.withdrawQueued.mock.calls).toEqual([["m-1", "room-1"]]);
    expect(stop).not.toHaveBeenCalled();
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [none], stop)).toBe("not-found");
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [{ withdrawnTurn: () => null }], stop)).toBe("not-found");
    // The link is checked again before the queue: a link replaced meanwhile ends nothing.
    let checks = 0; const flipping = () => ++checks < 2;
    const kept = { withdrawnTurn: () => null, withdrawQueued: vi.fn(() => true) };
    expect(await withdrawHubTurn({ roomId: "room-1", messageId: "m-1" }, [kept], stop, flipping)).toBe("stale-link");
    expect(kept.withdrawQueued).not.toHaveBeenCalled();
  });
});

describe("FleetManager asks the agent's daemon, and tells the owner only once the stop is confirmed", () => {
  type Answer = "stopped" | "dropped" | "not-current" | "no-key";
  const withFm = (run: (fm: FleetManager, asked: [string, string][], lines: [string, string][], answer: (a: Answer | Error) => void) => Promise<void>) => async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-withdraw-m4399-"));
    const fm = new FleetManager(dir), asked: [string, string][] = [], lines: [string, string][] = [];
    let next: Answer | Error = "stopped";
    try {
      (fm as any).fleetConfig = { instances: { worker: {}, other: {} } };
      for (const name of ["worker", "other"]) (fm as any).daemons.set(name, { stopWithdrawnHubTurn: async (cid: string) => { asked.push([name, cid]); if (next instanceof Error) throw next; return next; } });
      vi.spyOn(fm, "notifyInstanceTopic").mockImplementation((name: string, text: string) => { lines.push([name, text]); return true; });
      vi.spyOn(fm as any, "webOnlyPromptPlace").mockReturnValue(null);   // a Fleet with a topic; the web-only case sets its own
      await run(fm, asked, lines, a => { next = a; });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const stop = (fm: FleetManager, agent: string, cid: string) => (fm as any).stopWithdrawnHubTurn(agent, cid) as Promise<string>;
  it("the daemon confirms the stop: one line for the owner, and nothing like a person's Stop", withFm(async (fm, asked, lines) => {
    const cancel = vi.spyOn(fm, "cancelInstance");
    expect(await stop(fm, "worker", "hub-q1")).toBe("stopped");
    expect(asked).toEqual([["worker", "hub-q1"]]);
    expect(lines).toEqual([["worker", "The person who asked withdrew this Hub question, so the answer was stopped."]]);
    expect(cancel).not.toHaveBeenCalled();                               // no queued message dropped, nothing else settled
  }));
  // Leader 12-12 (rule-3 run 4): the line takes notifyInstanceTopic's route, like every other topic notice.
  it("a Fleet with a channel: the line goes to the agent's own topic", withFm(async (fm, _asked, lines) => {
    vi.mocked(fm.notifyInstanceTopic).mockRestore();
    (fm as any).fleetConfig.instances.worker = { topic_id: 42 };
    const sent: [string, string][] = [];
    vi.spyOn(fm as any, "sendToInstanceTopic").mockImplementation((name: unknown, text: unknown) => { sent.push([name as string, text as string]); return { sent: Promise.resolve(), failure: "x" }; });
    expect(await stop(fm, "worker", "hub-q1")).toBe("stopped");
    expect(sent).toEqual([["worker", "The person who asked withdrew this Hub question, so the answer was stopped."]]);
    expect(lines).toEqual([]);
  }));
  it("a web-only Fleet: the line is the agent's Notice, as every topic notice is there (#2910 D2)", withFm(async (fm) => {
    vi.mocked(fm.notifyInstanceTopic).mockRestore();
    vi.spyOn(fm as any, "webOnlyPromptPlace").mockReturnValue({ adapter: {}, adapterId: "web", chatId: "web" });
    const notices: unknown[][] = [];
    vi.spyOn(fm as any, "recordWebNotice").mockImplementation((...a: unknown[]) => { notices.push(a); return true; });
    const topic = vi.spyOn(fm as any, "sendToInstanceTopic");
    expect(await stop(fm, "worker", "hub-q1")).toBe("stopped");
    expect(notices).toEqual([["instance", "The person who asked withdrew this Hub question, so the answer was stopped.", "worker"]]);
    expect(topic).not.toHaveBeenCalled();
  }));
  it("the agent is replaced while its daemon stops the turn: no line in the replacement's chat (Prism #5158 round 2)", withFm(async (fm, _asked, lines) => {
    (fm as any).daemons.set("worker", { stopWithdrawnHubTurn: async () => { (fm as any).daemons.set("worker", { stopWithdrawnHubTurn: async () => "stopped" }); return "stopped"; } });
    expect(await stop(fm, "worker", "hub-q1")).toBe("stopped");
    expect(lines).toEqual([]);
  }));
  it("the Hub link's check is handed to the daemon", withFm(async (fm) => {
    let seen: (() => boolean) | undefined;
    (fm as any).daemons.set("worker", { stopWithdrawnHubTurn: async (_cid: string, current: () => boolean) => { seen = current; return "not-current"; } });
    await (fm as any).stopWithdrawnHubTurn("worker", "hub-q1", () => false);
    expect(seen?.()).toBe(false);
  }));
  it("not its turn, no key sent, or a failed interrupt: no line", withFm(async (fm, _asked, lines, answer) => {
    answer("not-current"); expect(await stop(fm, "worker", "hub-q1")).toBe("not-current");
    answer("dropped"); expect(await stop(fm, "worker", "hub-q1")).toBe("dropped");   // PR3: it never reached the agent: no line
    answer("no-key"); expect(await stop(fm, "worker", "hub-q1")).toBe("unavailable");
    answer(new Error("pane gone")); expect(await stop(fm, "worker", "hub-q1")).toBe("unavailable");
    expect(lines).toEqual([]);
  }));
  it("an agent with no daemon, a daemon without the guarded stop, or a native runtime agent: unavailable, not asked", withFm(async (fm, asked, lines) => {
    (fm as any).daemons.delete("worker");
    expect(await stop(fm, "worker", "hub-q1")).toBe("unavailable");
    (fm as any).daemons.set("worker", { sendEscape: async () => {} });
    expect(await stop(fm, "worker", "hub-q1")).toBe("unavailable");
    (fm as any).fleetConfig.instances.other = { runtime: "windows" };
    expect(await stop(fm, "other", "hub-q2")).toBe("unavailable");
    expect(asked).toEqual([]); expect(lines).toEqual([]);
  }));
});

describe("the daemon interrupts only its own live turn for that question, under its pane write lock", () => {
  const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } } as any;
  function daemon(keyResult: boolean | Error = true) {
    const root = mkdtempSync(join(tmpdir(), "hub-withdraw-d-")), dir = join(root, "instances", "rep");
    mkdirSync(dir, { recursive: true });
    const d: any = new Daemon("rep", { working_directory: root, backend: "claude-code", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } } as any,
      dir, false, new ClaudeCodeBackend(dir) as any, {} as any, logger);
    const keys: string[] = [];
    d.tmux = { getWindowId: () => "@1", sendSpecialKey: vi.fn(async (k: string) => { keys.push(k); if (keyResult instanceof Error) throw keyResult; return keyResult; }), capturePane: async () => "" };
    const turn = (cid: string | null) => { d.hubAnswerTurnState = cid ? { correlationId: cid, contactLimit: true, sawWorking: true, restored: false } : null; };
    return { d, keys, turn, done: () => rmSync(root, { recursive: true, force: true }) };
  }
  it("its live turn is that question: the key is sent, stopped", async () => {
    const x = daemon(); try { x.turn("hub-a"); expect(await x.d.stopWithdrawnHubTurn("hub-a")).toBe("stopped"); expect(x.keys).toEqual(["Escape"]); } finally { x.done(); }
  });
  it("stopped: that turn's reply guard stands down as after a Stop (no reminder to answer a withdrawn question), rule-3 runs 3–4", async () => {
    for (const target of [{ chatId: "c", correlationId: "hub-a" }, { chatId: "c", hubRoute: { correlationId: "hub-a" } as any }]) {
      const x = daemon(); try {
        x.turn("hub-a"); x.d.turnReplyGuard.arm(target);
        const confirm = vi.spyOn(x.d, "clearReplyGuardConfirm");
        expect(await x.d.stopWithdrawnHubTurn("hub-a")).toBe("stopped");
        expect(x.d.turnReplyGuard.snapshot().cancelledByUser).toBe(true);
        expect(confirm).toHaveBeenCalled();
        const stopped = x.d.turnReplyGuard.snapshot().generation;
        expect(x.d.turnReplyGuard.arm({ chatId: "web", correlationId: "w1" })).toBe(stopped + 1);   // the next delivery arms its own turn
        expect(x.d.turnReplyGuard.snapshot().target.correlationId).toBe("w1");
        expect(x.d.turnReplyGuard.snapshot().cancelledByUser).toBe(false);
      } finally { x.done(); }
    }
  });
  it("the submission is confirmed only after the stop (Prism a247eea1): that late arm stands down, no reminder; the next delivery arms its own", async () => {
    const x = daemon(); try {
      x.turn("hub-a");                                                   // written, submission proof still pending: no guard yet
      expect(x.d.turnReplyGuard.snapshot()).toBeNull();
      expect(await x.d.stopWithdrawnHubTurn("hub-a")).toBe("stopped");
      x.d.markTurnStarted({ chat_id: "room", user: "asker", correlation_id: "hub-a" }, "HOLD-G1 the withdrawn question");
      const late = x.d.turnReplyGuard.snapshot();
      expect(late.target.correlationId).toBe("hub-a");
      expect(late.cancelledByUser).toBe(true);
      expect(x.d.turnReplyGuard.beginRecovery(late.generation)).toBe(false);   // no "You have not replied" for it
      x.d.markTurnStarted({ chat_id: "web", user: "web-user", source: "web", correlation_id: "w1" }, "CALL#w1 the queued web message");
      const next = x.d.turnReplyGuard.snapshot();
      expect([next.target.correlationId, next.cancelledByUser, next.generation]).toEqual(["w1", false, late.generation + 1]);
      expect(x.d.withdrawnHubQuestion).toBeNull();                       // the hold ended with another delivery's turn
      x.d.markTurnStarted({ chat_id: "room", user: "asker", correlation_id: "hub-b" }, "a later question");
      x.d.markTurnStarted({ chat_id: "web", user: "web-user", source: "web", correlation_id: "w2" }, "another web message");
      expect(x.d.turnReplyGuard.snapshot().cancelledByUser).toBe(false);
    } finally { x.done(); }
  });
  it("the guard holds another turn, or no key went out: the guard is left as it is", async () => {
    const x = daemon(); try {
      x.turn("hub-a"); x.d.turnReplyGuard.arm({ chatId: "web", correlationId: "w0" });
      expect(await x.d.stopWithdrawnHubTurn("hub-a")).toBe("stopped");
      expect(x.d.turnReplyGuard.snapshot().cancelledByUser).toBe(false);
    } finally { x.done(); }
    const y = daemon(false); try {
      y.turn("hub-a"); y.d.turnReplyGuard.arm({ chatId: "c", correlationId: "hub-a" });
      expect(await y.d.stopWithdrawnHubTurn("hub-a")).toBe("no-key");
      expect(y.d.turnReplyGuard.snapshot().cancelledByUser).toBe(false);
    } finally { y.done(); }
  });
  // M-4399 PR3 (Prism #5172): the withdrawal is kept against the question, through every interval before its turn.
  const hubMeta = (cid: string, extra: Record<string, string> = {}) => ({ from_instance: "agend-hub", request_kind: "query", correlation_id: cid, message_id: `m-${cid}`, chat_id: "", user: "Hub", ...extra });
  const pasted = (d: any) => { const calls: (string | undefined)[] = []; vi.spyOn(d, "deliverMessage").mockImplementation(async (...a: any[]) => { calls.push(a[2]?.hubQuestion ?? `other:${String(a[0]).slice(0, 12)}`); return !a[2]?.withdrawnWith || !d.hubInputWithdrawn(a[2].withdrawnWith); }); return calls; };
  it("PR3: not its turn: dropped (no key), for that question only; once its turn began it is the stop's", async () => {
    const x = daemon(); try {
      x.turn("hub-a");
      expect(await x.d.stopWithdrawnHubTurn("hub-q", () => false)).toBe("not-current");   // the link that asked is gone
      expect(await x.d.stopWithdrawnHubTurn("hub-q")).toBe("dropped");
      expect(x.keys).toEqual([]);
      expect([x.d.hubInputWithdrawn("hub-q"), x.d.hubInputWithdrawn("hub-r"), x.d.hubInputWithdrawn(undefined)]).toEqual([true, false, false]);
      expect(await x.d.deliverMessage("the withdrawn question", undefined, { hubQuestion: "hub-q" })).toBe(false);
      x.turn("hub-q");                                                   // its write began (the turn is set first): the stop's from here
      expect(x.d.hubInputWithdrawn("hub-q")).toBe(false);
    } finally { x.done(); }
  });
  it("PR3: a hand-off held before it reaches the daemon (withdrawn first): never queued, never pasted; another question still is", async () => {
    const x = daemon(); try {
      x.turn("hub-a"); const calls = pasted(x.d), info = vi.spyOn(x.d.logger, "info");
      expect(await x.d.stopWithdrawnHubTurn("hub-q")).toBe("dropped");    // the member had written input; the IPC is late
      x.d.pushChannelMessage("withdrawn", hubMeta("hub-q")); x.d.pushChannelMessage("kept", hubMeta("hub-r"));
      await x.d.pasteLock;
      expect(calls).toEqual(["hub-r"]);
      expect(info.mock.calls.filter(c => c[1] === "Queued Hub question dropped: its asker withdrew it").map(c => c[0])).toEqual([{ correlationId: "hub-q", where: "arrival" }]);
    } finally { x.done(); }
  });
  it("PR3: a real fleet_inbound held on wake, withdrawn during the wait: never pasted; another question still is", async () => {
    const x = daemon(); try {
      x.turn("hub-a"); const calls = pasted(x.d);
      let woke!: () => void; const gate = new Promise<void>(r => { woke = r; });
      vi.spyOn(x.d, "wake").mockImplementation(() => gate);
      x.d.handleFleetMessage({ type: "fleet_inbound", targetSession: "rep", content: "withdrawn", meta: hubMeta("hub-q") }, () => {});
      x.d.handleFleetMessage({ type: "fleet_inbound", targetSession: "rep", content: "kept", meta: hubMeta("hub-r") }, () => {});
      expect(await x.d.stopWithdrawnHubTurn("hub-q")).toBe("dropped");
      woke(); await gate; await new Promise(r => setImmediate(r)); await x.d.pasteLock;
      expect(calls).toEqual(["hub-r"]);
    } finally { x.done(); }
  });
  const accepted = () => freezeHubRequestSnapshot({ version: 1, kind: "direct", messageId: randomUUID(), roomId: randomUUID(), exposureId: "12345678-1234-4234-8234-123456789012",
    actor: { kind: "person", platform: "hub", hubId: randomUUID(), id: "directory/person" }, destination: { agent: "rep", exposureId: "12345678-1234-4234-8234-123456789012", incarnation: "a".repeat(64) }, questionSha256: "b".repeat(64) });
  it("PR3 (Prism #5172): a registered reply route withdrawn while wake is held is released; with the table near its cap, the next registers and pastes", async () => {
    const x = daemon(); try {
      x.turn("hub-a"); const calls = pasted(x.d);
      const reg = (cid: string, body: string) => { const id = randomUUID(); x.d.registerHubReplyInput(id, accepted(), cid, body, body); return id; };
      for (let i = 0; i < 30; i++) reg(`hub-${randomUUID()}`, `filler ${i}`);   // 30 others hold the table (cap 32)
      const q = `hub-${randomUUID()}`, nextCid = `hub-${randomUUID()}`, id = reg(q, "withdrawn");
      let woke!: () => void; const gate = new Promise<void>(r => { woke = r; });
      vi.spyOn(x.d, "wake").mockImplementation(() => gate);
      x.d.handleFleetMessage({ type: "fleet_inbound", targetSession: "rep", content: "withdrawn", meta: hubMeta(q, { message_id: `hubmsg-${q.slice(4)}` }), hub_reply_input_id: id }, () => {});
      expect(await x.d.stopWithdrawnHubTurn(q)).toBe("dropped");
      woke(); await gate; await new Promise(r => setImmediate(r)); await x.d.pasteLock;
      expect(x.d.hubReplyInputs.holds(q)).toBe(false);            // released, not leaked
      const next = reg(nextCid, "next one"), other = reg(`hub-${randomUUID()}`, "the 32nd");   // both fit again
      x.d.handleFleetMessage({ type: "fleet_inbound", targetSession: "rep", content: "next one", meta: hubMeta(nextCid, { message_id: `hubmsg-${nextCid.slice(4)}` }), hub_reply_input_id: next }, () => {});
      await new Promise(r => setImmediate(r)); await x.d.pasteLock;
      expect(calls).toEqual([nextCid]);
      expect(other).toBeTruthy();
    } finally { x.done(); }
  });
  for (const end of ["wake rejects", "the IPC owner retires"] as const) it(`PR3 (Prism #5172): withdrawn while wake is held and ${end}: both its handles are released, another question's kept`, async () => {
    const x = daemon(); try {
      x.turn("hub-a");
      const reg = (cid: string, body: string) => { const id = randomUUID(); x.d.registerHubReplyInput(id, accepted(), cid, body, body); x.d.registerHubContactAdmission(cid, body, async () => () => true); return id; };
      for (let i = 0; i < 29; i++) reg(`hub-${randomUUID()}`, `filler ${i}`);
      const q = `hub-${randomUUID()}`, keep = `hub-${randomUUID()}`, id = reg(q, "withdrawn"), keepId = reg(keep, "kept");
      let fail!: (e: Error) => void, woke!: () => void, live = true;
      const gate = new Promise<void>((r, j) => { woke = r; fail = j; });
      vi.spyOn(x.d, "wake").mockImplementation(() => gate);
      x.d.handleFleetMessage({ type: "fleet_inbound", targetSession: "rep", content: "withdrawn", meta: hubMeta(q, { message_id: `hubmsg-${q.slice(4)}` }), hub_reply_input_id: id, hub_contact_input: true }, () => {}, () => live);
      expect(await x.d.stopWithdrawnHubTurn(q)).toBe("dropped");
      if (end === "wake rejects") fail(new Error("no wake")); else { live = false; woke(); }
      await gate.catch(() => {}); await new Promise(r => setImmediate(r));
      expect([x.d.hubReplyInputs.holds(q), x.d.hubContactAdmissions.has(q)]).toEqual([false, false]);   // both released
      expect([x.d.hubReplyInputs.holds(keep), x.d.hubContactAdmissions.has(keep)]).toEqual([true, true]);  // another question's kept
      expect(keepId).toBeTruthy();
      reg(`hub-${randomUUID()}`, "fits again");                          // the 32-entry tables have room again
    } finally { x.done(); }
  });
  it("PR3 (Prism #5172 P3): a withdrawal whose question is still in flight is never evicted by the cap, so it is never pasted", async () => {
    const x = daemon(); try {
      x.turn("hub-a"); const calls = pasted(x.d);
      let woke!: () => void; const gate = new Promise<void>(r => { woke = r; });
      vi.spyOn(x.d, "wake").mockImplementation(() => gate);
      x.d.handleFleetMessage({ type: "fleet_inbound", targetSession: "rep", content: "withdrawn", meta: hubMeta("hub-q") }, () => {});
      expect(await x.d.stopWithdrawnHubTurn("hub-q")).toBe("dropped");
      for (let i = 0; i < 600; i++) await x.d.stopWithdrawnHubTurn(`hub-flood-${i}`);   // far past the 512 cap
      expect(x.d.withdrawnHubInputs.size).toBeLessThanOrEqual(513);
      expect(x.d.hubInputWithdrawn("hub-q")).toBe(true);                 // still in flight: kept
      woke(); await gate; await new Promise(r => setImmediate(r)); await x.d.pasteLock;
      expect(calls).toEqual([]);
      for (let i = 0; i < 600; i++) await x.d.stopWithdrawnHubTurn(`hub-more-${i}`);    // settled now: it may go
      expect(x.d.hubInputWithdrawn("hub-q")).toBe(false);
    } finally { x.done(); }
  });
  it("PR3: withdrawn while queued: no pre-task command, and no failure report for a stale room generation", async () => {
    const x = daemon(); try {
      x.turn("hub-a"); const calls = pasted(x.d), sent: any[] = [];
      vi.spyOn(x.d, "broadcastFleetMessage").mockImplementation((m: any) => { sent.push(m); });
      x.d.config.pre_task_command = "/pre-task";
      let release!: () => void; x.d.pasteLock = new Promise<void>(r => { release = r; });   // the queue is busy
      x.d.pushChannelMessage("withdrawn", hubMeta("hub-q", { hub_room_context_generation: "stale-generation" }));
      x.d.pushChannelMessage("kept", hubMeta("hub-r"));
      expect(await x.d.stopWithdrawnHubTurn("hub-q")).toBe("dropped");
      release(); await x.d.pasteLock;
      expect(calls).toEqual(["other:/pre-task", "hub-r"]);               // the pre-task command ran only for the kept one
      expect(sent.filter(m => m.type === "cross_instance_delivery_failed")).toEqual([]);
    } finally { x.done(); }
  });
  it("PR3: withdrawn during its pre-task wait: that wait is cancelled and the question is never pasted", async () => {
    const x = daemon(); try {
      x.turn("hub-a"); const calls: string[] = [];
      x.d.config.pre_task_command = "/pre-task";
      let entered!: () => void; const inPreTask = new Promise<void>(r => { entered = r; });
      vi.spyOn(x.d, "deliverMessage").mockImplementation(async (...a: any[]) => {
        if (a[2]?.withdrawnWith) { entered(); while (!x.d.hubInputWithdrawn(a[2].withdrawnWith)) await new Promise(r => setTimeout(r, 1)); calls.push(`pre-task cancelled for ${a[2].withdrawnWith}`); return false; }
        calls.push(a[2]?.hubQuestion); return true;
      });
      x.d.pushChannelMessage("withdrawn", hubMeta("hub-q"));
      await inPreTask;
      expect(await x.d.stopWithdrawnHubTurn("hub-q")).toBe("dropped");
      await x.d.pasteLock;
      expect(calls).toEqual(["pre-task cancelled for hub-q"]);
    } finally { x.done(); }
  });
  it("another question's turn, or none: no key (PR3: the withdrawal is kept against that question, reported dropped)", async () => {
    const x = daemon(); try {
      x.turn("hub-b"); expect(await x.d.stopWithdrawnHubTurn("hub-a")).toBe("dropped");
      x.turn(null); expect(await x.d.stopWithdrawnHubTurn("hub-c")).toBe("dropped");
      expect(x.keys).toEqual([]);
      expect([x.d.hubInputWithdrawn("hub-a"), x.d.hubInputWithdrawn("hub-b")]).toEqual([true, false]);   // the running turn is untouched
    } finally { x.done(); }
  });
  it("a key refused or failed, or no pane: no-key (never reported stopped)", async () => {
    for (const r of [false, new Error("tmux gone")]) { const x = daemon(r); try { x.turn("hub-a"); expect(await x.d.stopWithdrawnHubTurn("hub-a")).toBe("no-key"); } finally { x.done(); } }
    const x = daemon(); try { x.turn("hub-a"); x.d.tmux = null; expect(await x.d.stopWithdrawnHubTurn("hub-a")).toBe("no-key"); } finally { x.done(); }
  });
  it("the Hub link that asked is retired while the stop waits for the pane: no key (Prism #5158 round 2)", async () => {
    const x = daemon(); try {
      x.turn("hub-a");
      let live = true, release!: () => void; const held = new Promise<void>(r => { release = r; });
      const write = x.d.paneWriteLock.run(async () => { await held; });           // some other pane write in progress
      const stopping = x.d.stopWithdrawnHubTurn("hub-a", () => live);
      live = false;                                                              // the link is replaced meanwhile
      release(); await write;
      expect(await stopping).toBe("not-current");
      expect(x.keys).toEqual([]);
    } finally { x.done(); }
  });
  it("the pane's ownership is fenced while the stop waits (same window and spawn): no key (Prism #5158 round 3)", async () => {
    for (const fence of ["launch", "stopping", "frozen"] as const) {
      const x = daemon(); try {
        x.turn("hub-a");
        let release!: () => void; const held = new Promise<void>(r => { release = r; });
        const write = x.d.paneWriteLock.run(async () => { await held; });
        const stopping = x.d.stopWithdrawnHubTurn("hub-a", () => true);
        if (fence === "launch") x.d.launchFenceEpoch++; else if (fence === "stopping") x.d.deliveryWritesStopping = true; else x.d.runtimeMonitorsFrozen = true;
        release(); await write;
        expect(await stopping).toBe("not-current");
        expect(x.keys).toEqual([]);
      } finally { x.done(); }
    }
  });
  it("a native pane: the turn, the link or the launch changes while its screen is read — no key", async () => {
    for (const change of ["turn", "link", "launch", "fence"] as const) {
      const x = daemon(); try {
        x.turn("hub-a"); x.d.nativePaneLifecycle = {};
        let live = true;
        x.d.tmux.capturePane = async () => { if (change === "turn") x.turn("hub-b"); else if (change === "link") live = false; else if (change === "launch") x.d.spawnGeneration++; else x.d.launchFenceEpoch++; return "screen"; };
        expect(await x.d.stopWithdrawnHubTurn("hub-a", () => live)).toBe("not-current");
        expect(x.keys).toEqual([]);
      } finally { x.done(); }
    }
    const ok = daemon(); try {                                                   // unchanged: the native key is sent
      ok.turn("hub-a"); ok.d.nativePaneLifecycle = {}; ok.d.tmux.capturePane = async () => "screen";
      expect(await ok.d.stopWithdrawnHubTurn("hub-a", () => true)).toBe("stopped");
      expect(ok.keys).toEqual(["Escape"]);
      // The guard goes on to the native port's own send boundary.
      expect((ok.d.tmux.sendSpecialKey as any).mock.calls[0][2]).toMatchObject({ kind: "dialog", cancelTurn: true, current: expect.any(Function) });
    } finally { ok.done(); }
  });
  it("a new delivery's write already holds the pane (its turn set, the old turn's end not yet told): the old withdraw sends nothing", async () => {
    const x = daemon(); try {
      x.turn("hub-old");
      let release!: () => void; const held = new Promise<void>(r => { release = r; });
      const write = x.d.paneWriteLock.run(async () => { x.turn("hub-new"); await held; });   // the next question's write
      const stopping = x.d.stopWithdrawnHubTurn("hub-old");
      await new Promise(r => setTimeout(r, 10));
      expect(x.keys).toEqual([]);                                        // waits for the write, never keys into it
      release(); await write;
      expect(await stopping).toBe("dropped");                            // PR3: no key; kept against the old question only
      expect([x.d.hubInputWithdrawn("hub-old"), x.d.hubInputWithdrawn("hub-new")]).toEqual([true, false]);
      expect(x.keys).toEqual([]);
    } finally { x.done(); }
  });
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
        if (frame.type === "question.withdraw") outcomes.push(await withdrawHubTurn(frame.payload, [adapter!], async (agent, cid) => { stops.push([agent, cid]); return "stopped"; }));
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
