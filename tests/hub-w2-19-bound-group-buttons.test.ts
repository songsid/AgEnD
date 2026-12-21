/**
 * M-4849 Wave 2 / W2-19 (P8f): Bound group button expiry in HubGroupRooms (`src/hub/rooms/service.ts`).
 * - Simultaneous expiry (>32 due sets): closes at most ROOM_BUTTONS_CLOSE_BATCH (32) per transaction,
 *   yields and rearms while due, and emits exactly one event / one room line / one audit per state change.
 * - Click race & authoritative deadline: clicking an overdue set refuses with 409 expired and closes only
 *   that target set once; clicking an active set never stalls on unrelated rooms' due bursts.
 * - Duplicate close: repeated timer/read/click invocations never emit duplicate events or room lines.
 * - Earlier deadline preemption: a shorter-deadline poll preempts a longer armed timer.
 * - Interruption (close()): mid-drain shutdown cancels pending yield timers with zero stray activity.
 * - Scoped messages(roomId) settlement: reading Room A never closes Room B's due burst synchronously.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubGroupRooms, ROOM_BUTTONS_BACKOFF_MS, ROOM_BUTTONS_CLOSE_BATCH } from "../src/hub/rooms/service.js";
import type { RoomEvent } from "../src/hub/rooms/types.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
let directRooms: HubGroupRooms | undefined;
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await directRooms?.close();
  directRooms = undefined;
  await r?.close();
  r = undefined;
});

const CAPS = ["welcome-caps-v1", "room-ask-v1", "room-answer-buttons-v1"];
const setId = () => randomBytes(16).toString("hex");

async function world(initialNow = 1_700_000_000_000) {
  let at = initialNow;
  r = await s3bRig({ now: () => at, realAudit: true });
  const alex = r.addPerson("alex", "Alex");
  const bob = r.addPerson("bob", "Bob");
  const [a, b, admin] = await Promise.all([r.signIn("alex"), r.signIn("bob"), r.signIn("admin")]);
  const fleetId = randomUUID();
  const link = r.link(fleetId, r.admin, 1, CAPS);
  const e: HubExposure = {
    id: randomUUID(),
    fleetId,
    owner: r.admin,
    displayName: "Notes",
    revision: 1,
    state: "published",
    dataViewId: "agent",
    allowedTools: [],
    policyDigest: "b".repeat(64),
  };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
  const mkRoom = async (name: string) => {
    const made = await r!.call(admin, "POST", "/hub/v1/rooms", { name, people: [personKeyString(alex), personKeyString(bob)] });
    const id = made.json.room.id as string;
    expect((await r!.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: e.id })).status).toBe(200);
    return id;
  };
  const roomA = await mkRoom("Room A");
  const roomB = await mkRoom("Room B");
  const core = new HubCore(r.httpDeps, r.sql);
  const asks = () => r!.sent.filter((s) => s.frame.type === "room.ask").map((s) => s.frame.payload as HubRoomAsk);
  const openInRoom = async (roomId: string, buttons: Record<string, unknown>, text = "Choose") => {
    const before = asks().length;
    const q = await r!.call(a, "POST", `/hub/v1/rooms/${roomId}/messages`, { text: "Question?", mentions: [e.id], idempotencyKey: randomUUID() });
    expect(q.status).toBe(200);
    await vi.waitFor(() => expect(asks().length).toBe(before + 1));
    const ask = asks().at(-1)!;
    const ack = await r!.http.receive(r!.frame("room.answer", { messageId: ask.messageId, roomId, exposureId: e.id, answerId: randomUUID(), text, buttons }, link) as never, link);
    expect(ack).toMatchObject({ type: "room.answer-ack" });
    return { questionId: q.json.id as string, setId: buttons.id as string };
  };
  /** Seed N open button/poll rows directly into a room (all expiring at `expiresAt`) using one real answer post per row. */
  const seedOpenBurst = (roomId: string, count: number, expiresAt: number, kind: "buttons" | "poll") => {
    const alexKey = personKeyString(alex);
    const alexMember = (r!.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND subject=?").get(roomId, alexKey) as { id: string }).id;
    const agentMember = (r!.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(roomId, e.id) as { id: string }).id;
    const createdIds: string[] = [];
    core.atomic((db, tx) => {
      let seq = (db.prepare("SELECT COALESCE(MAX(sequence), 0) AS s FROM hub_room_posts WHERE room_id=?").get(roomId) as { s: number }).s;
      for (let i = 0; i < count; i++) {
        const qId = randomUUID();
        const aId = randomUUID();
        const dId = randomUUID();
        const bId = setId();
        const qRef = core.deps.content.put(tx, { question: `Q ${i}` });
        const aRef = core.deps.content.put(tx, { answer: `A ${i}` });
        const bSpec = kind === "poll"
          ? { id: bId, labels: ["Yes", "No"], poll: { seconds: 60, multi: false, reveal: "live" as const, showVoters: false, question: `Poll ${i}` } }
          : { id: bId, labels: ["Yes", "No"] };
        const bRef = core.deps.content.put(tx, { buttons: bSpec });
        db.prepare("INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,digest,mentions,created_at,stage) VALUES(?,?,?,'person',?,?,?,?,'d','[]',?,'answered')")
          .run(qId, roomId, ++seq, alexMember, alexKey, "Alex", qRef, at);
        db.prepare("INSERT INTO hub_room_post_lineage VALUES(?,?,0,?,NULL)").run(qId, qId, seq);
        db.prepare("INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,digest,mentions,created_at,answer_to,delivery_id,stage) VALUES(?,?,?,'agent',?,?,?,?,'d','[]',?,?,?,'answered')")
          .run(aId, roomId, ++seq, e.id, e.id, "Notes", aRef, at, qId, dId);
        db.prepare("INSERT INTO hub_room_post_lineage VALUES(?,?,1,?,NULL)").run(aId, qId, seq - 1);
        db.prepare("INSERT INTO hub_room_deliveries(id,room_id,parent_id,reply_id,exposure_id,exposure_revision,fleet_id,owner,asker,asker_member,agent_member,payload_ref,payload_digest,state,created_at,expires_at) VALUES(?,?,?,?,?,1,?,?,?,?,?,?,'d','answered',?,?)")
          .run(dId, roomId, qId, aId, e.id, fleetId, personKeyString(r!.admin), alexKey, alexMember, agentMember, qRef, at, at + 60_000);
        db.prepare("INSERT INTO hub_room_buttons(id,post_id,room_id,delivery_id,asker_member,content_ref,created_at,expires_at,state) VALUES(?,?,?,?,?,?,?,?,'open')")
          .run(bId, aId, roomId, dId, alexMember, bRef, at, expiresAt);
        // Bind content_ref via audit row (realAudit content store reads only audit-bound refs).
        core.audit(tx, {
          requestId: dId,
          actor: { kind: "local-host" },
          action: kind === "poll" ? "room.poll-opened" : "room.buttons-opened",
          result: "completed",
          roomId,
          messageId: aId,
          contentRef: bRef,
        });
        createdIds.push(bId);
      }
    });
    return createdIds;
  };
  const openCount = (roomId?: string) => (roomId
    ? r!.db.prepare("SELECT COUNT(*) AS n FROM hub_room_buttons WHERE state='open' AND room_id=?").get(roomId)
    : r!.db.prepare("SELECT COUNT(*) AS n FROM hub_room_buttons WHERE state='open'").get()) as { n: number };
  /** Detach the HTTP server's own HubGroupRooms and create a sole direct HubGroupRooms for scheduler & event assertions. */
  const takeDirectRooms = async () => {
    await r!.http.close();
    const gr = new HubGroupRooms(core);
    directRooms = gr;
    const events: RoomEvent[] = [];
    const unsub = gr.subscribe(personKeyString(alex), (ev) => events.push(ev));
    return { gr, events, unsub };
  };
  return {
    a, b, admin, alex, e, roomA, roomB, link, core, asks, openInRoom, seedOpenBurst, openCount, takeDirectRooms,
    now: () => at,
    advance: (ms: number) => { at += ms; },
  };
}

describe("W2-19 (P8f): bounded group button expiry, click race, preemption, and shutdown", () => {
  it("drains a simultaneous burst (>32 sets) in yielded 32-item batches with exactly one event and audit per state change", async () => {
    const w = await world();
    const total = ROOM_BUTTONS_CLOSE_BATCH * 2 + 11; // 75 sets -> 32 + 32 + 11
    const pollCount = 40;
    const btnCount = total - pollCount;
    const deadline = w.now() + 10_000;
    w.seedOpenBurst(w.roomA, pollCount, deadline, "poll");
    w.seedOpenBurst(w.roomA, btnCount, deadline, "buttons");
    expect(w.openCount().n).toBe(total);

    vi.useFakeTimers();
    const { gr, events, unsub } = await w.takeDirectRooms();
    events.length = 0;

    // Advance domain clock and fire only the first deadline tick (NOT subsequent 1ms yields yet).
    w.advance(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    // Batch 1 closed at most ROOM_BUTTONS_CLOSE_BATCH (32) sets and yielded for the rest!
    expect(w.openCount().n).toBe(total - ROOM_BUTTONS_CLOSE_BATCH);

    // Next 1ms yield closes batch 2 (another 32 sets).
    await vi.advanceTimersByTimeAsync(1);
    expect(w.openCount().n).toBe(total - ROOM_BUTTONS_CLOSE_BATCH * 2);

    // Final 1ms yield drains the remaining 11 sets.
    await vi.advanceTimersByTimeAsync(1);
    expect(w.openCount().n).toBe(0);

    // Exactly one message.updated per button/poll set and one poll-closed message.added per poll.
    const updated = events.filter((ev) => ev.type === "message.updated");
    const addedPolls = events.filter((ev) => ev.type === "message.added" && (ev.data as any)?.message?.system?.kind === "poll-closed");
    expect(updated).toHaveLength(total);
    expect(new Set(updated.map((ev) => (ev.data as any).message.id)).size).toBe(total);
    expect(addedPolls).toHaveLength(pollCount);
    expect((r!.db.prepare("SELECT COUNT(*) AS n FROM hub_audit WHERE action='room.poll-closed'").get() as { n: number }).n).toBe(pollCount);

    // Duplicate close guard: another call changes nothing and emits zero events.
    events.length = 0;
    expect((gr as any).closeDueButtons()).toEqual({ closed: 0, next: null });
    expect(events).toHaveLength(0);
    unsub();
  }, 30_000);

  it("enforces deadline directly on HTTP click without stalling on unrelated due bursts, closes target once, and refuses duplicate clicks", async () => {
    const w = await world();
    // Seed 50 overdue button sets in Room B (not yet drained).
    w.seedOpenBurst(w.roomB, 50, w.now() + 30_000, "buttons");
    // Open an overdue poll in Room A (deadline +30s) and an active button set in Room A (deadline +1 day).
    const overduePoll = await w.openInRoom(w.roomA, { id: setId(), labels: ["A", "B"], poll: { seconds: 30, multi: false, reveal: "live", showVoters: false, question: "Late?" } });
    const liveButtons = await w.openInRoom(w.roomA, { id: setId(), labels: ["Go", "Stop"] });

    // Advance domain clock past +30s (without firing background timers).
    w.advance(31_000);

    // 1. Clicking the live button in Room A succeeds WITHOUT closing any of Room B's 50 due sets!
    const okClick = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.roomA}/buttons`, { setId: liveButtons.setId, index: 0, idempotencyKey: randomUUID() });
    expect(okClick.status).toBe(200);
    expect(w.openCount(w.roomB).n).toBe(50);

    // 2. Clicking the overdue poll in Room A enforces the deadline (409 expired), closes ONLY that poll synchronously,
    //    inserts one poll-closed line + audit, and rearms the background drain for Room B's remaining sets.
    const lateClick = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.roomA}/buttons`, { setId: overduePoll.setId, options: [0], idempotencyKey: randomUUID() });
    expect(lateClick.status).toBe(409);
    expect(lateClick.json.code).toBe("expired");
    expect(w.openCount(w.roomA).n).toBe(0);
    expect((r!.db.prepare("SELECT COUNT(*) AS n FROM hub_audit WHERE action='room.poll-closed' AND request_id=?").get(overduePoll.setId) as { n: number }).n).toBe(1);

    // 3. Second late click on the same overdue poll returns 409 expired with ZERO duplicate room lines or audits!
    const dupClick = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.roomA}/buttons`, { setId: overduePoll.setId, options: [1], idempotencyKey: randomUUID() });
    expect(dupClick.status).toBe(409);
    expect(dupClick.json.code).toBe("expired");
    expect((r!.db.prepare("SELECT COUNT(*) AS n FROM hub_audit WHERE action='room.poll-closed' AND request_id=?").get(overduePoll.setId) as { n: number }).n).toBe(1);
    const msgsA = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.roomA}/messages?limit=50`)).json.messages as any[];
    expect(msgsA.filter((m) => m.system?.kind === "poll-closed")).toHaveLength(1);
  }, 30_000);

  it("preempts an existing timer when an earlier-deadline poll opens", async () => {
    const w = await world();
    vi.useFakeTimers();
    const longId = w.seedOpenBurst(w.roomA, 1, w.now() + 120_000, "poll")[0]!;
    const { gr, unsub } = await w.takeDirectRooms();

    // Advance 1s, then add a much earlier poll expiring at +5s.
    w.advance(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    const shortId = w.seedOpenBurst(w.roomA, 1, w.now() + 5_000, "poll")[0]!;
    (gr as any).armButtons();

    // At +5s, the earlier poll closes while the 120s poll remains open!
    w.advance(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((r!.db.prepare("SELECT state FROM hub_room_buttons WHERE id=?").get(shortId) as { state: string }).state).toBe("closed");
    expect((r!.db.prepare("SELECT state FROM hub_room_buttons WHERE id=?").get(longId) as { state: string }).state).toBe("open");

    // At the remaining 114s, the long poll closes too.
    w.advance(114_000);
    await vi.advanceTimersByTimeAsync(114_000);
    expect((r!.db.prepare("SELECT state FROM hub_room_buttons WHERE id=?").get(longId) as { state: string }).state).toBe("closed");
    unsub();
  }, 30_000);

  it("stops cleanly on close() mid-drain, backs off on error without hot-spinning, and scopes messages(roomA) settlement", async () => {
    const w = await world();
    const deadline = w.now() + 5_000;
    w.seedOpenBurst(w.roomB, 50, deadline, "buttons");

    vi.useFakeTimers();
    const { gr, events, unsub } = await w.takeDirectRooms();

    // Advance past deadline without firing timers; settling Room A must NOT close Room B's 50 overdue buttons synchronously,
    // and only arms the background yield timer.
    w.advance(6_000);
    (gr as any).settleButtons(w.roomA);
    expect(w.openCount(w.roomB).n).toBe(50);

    // Next 1ms yield timer fires and closes the first bounded batch of 32 in Room B.
    await vi.advanceTimersByTimeAsync(1);
    expect(w.openCount(w.roomB).n).toBe(50 - ROOM_BUTTONS_CLOSE_BATCH);

    // Simulate transient error during backoff: a new armButtons() call must respect ROOM_BUTTONS_BACKOFF_MS and not hot-spin.
    (gr as any).buttonsBackoffUntil = w.now() + ROOM_BUTTONS_BACKOFF_MS;
    (gr as any).armButtons();
    await vi.advanceTimersByTimeAsync(100);
    expect(w.openCount(w.roomB).n).toBe(50 - ROOM_BUTTONS_CLOSE_BATCH);

    // Shutdown mid-drain cancels pending timer: advancing timers performs zero further closes or events.
    await gr.close();
    const remainingBefore = w.openCount(w.roomB).n;
    const eventsBefore = events.length;
    await vi.advanceTimersByTimeAsync(ROOM_BUTTONS_BACKOFF_MS + 10_000);
    expect(w.openCount(w.roomB).n).toBe(remainingBefore);
    expect(events.length).toBe(eventsBefore);
    unsub();
  }, 30_000);
});
