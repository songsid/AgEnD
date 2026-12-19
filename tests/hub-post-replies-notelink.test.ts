/**
 * M-4849 W1-1 (P3a): RoomPostReplies.noteLink must short-circuit when the same link
 * (or an older linkEpoch) arrives on subsequent member WS frames, avoiding 2 BEGIN IMMEDIATE
 * transactions (including a DELETE write tx) and core.live() on every incoming WS frame.
 * Reconnecting with a new link object/epoch still wakes and drains queued replies.
 */
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { HUB_HTTP_MIGRATIONS } from "../src/hub/http/compose.js";
import { RoomPostReplies } from "../src/hub/rooms/post-replies.js";
import type { HubCore } from "../src/hub/http/core.js";
import type { HubLinkContext } from "../src/hub/server.js";

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const OWNER_KEY = `test/${OWNER_ID}`;

function makeLink(fleetId: string, linkEpoch: number): HubLinkContext {
  return {
    fleetId,
    linkEpoch,
    owner: { realm: "test", objectId: OWNER_ID },
    features: new Set(["welcome-caps-v1", "room-ask-v1", "room-post-v1"]),
    current: () => true,
  } as unknown as HubLinkContext;
}

function makeHarness() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE hub_room_post_returns (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      answer_id TEXT NOT NULL,
      exposure_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      fleet_id TEXT NOT NULL,
      payload_ref TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      acked INTEGER NOT NULL DEFAULT 0,
      sent_epoch INTEGER NOT NULL DEFAULT 0,
      last_sent_at INTEGER NOT NULL DEFAULT 0
    );
  `);
  let now = 1_700_000_000_000;
  const live = vi.fn(() => true);
  const atomic = vi.fn(<T>(work: (d: Database.Database) => T) => work(db));
  const core = {
    live,
    now: () => now,
    atomic,
    eligible: vi.fn(async () => true),
    groupExposure: vi.fn(async () => ({ assertCurrent: () => {} })),
    deps: {
      transport: () => null,
      content: { get: () => null, put: () => "ref" },
    },
  } as unknown as HubCore;
  return { db, core, live, atomic, replies: new RoomPostReplies(core) };
}

describe("M-4849 W1-1: RoomPostReplies.noteLink short-circuit", () => {
  it("runs wake() once on initial link registration, then 0 live()/atomic() calls on repeat frames", async () => {
    const { db, live, atomic, replies } = makeHarness();
    try {
      const link1 = makeLink("fleet-1", 1);
      replies.noteLink(link1);
      expect(live).toHaveBeenCalledTimes(1);
      expect(atomic).toHaveBeenCalledTimes(2); // cleanup DELETE + SELECT DISTINCT

      live.mockClear();
      atomic.mockClear();

      for (let i = 0; i < 50; i++) replies.noteLink(link1);
      expect(live).toHaveBeenCalledTimes(0);
      expect(atomic).toHaveBeenCalledTimes(0);
    } finally {
      await replies.close();
      db.close();
    }
  });

  it("ignores stale older linkEpoch without waking or overwriting the active link", async () => {
    const { db, live, atomic, replies } = makeHarness();
    try {
      const link2 = makeLink("fleet-1", 2);
      const stale1 = makeLink("fleet-1", 1);
      replies.noteLink(link2);
      live.mockClear();
      atomic.mockClear();

      replies.noteLink(stale1);
      expect(live).toHaveBeenCalledTimes(0);
      expect(atomic).toHaveBeenCalledTimes(0);

      // Same active link2 still short-circuits (was not overwritten by stale1).
      replies.noteLink(link2);
      expect(live).toHaveBeenCalledTimes(0);
      expect(atomic).toHaveBeenCalledTimes(0);
    } finally {
      await replies.close();
      db.close();
    }
  });

  it("wakes and attempts flush when a fleet reconnects with a new link object/epoch", async () => {
    const { db, live, atomic, replies } = makeHarness();
    try {
      const link1 = makeLink("fleet-1", 1);
      replies.noteLink(link1);
      // Insert a pending return row after link1 is already known.
      db.prepare(`INSERT INTO hub_room_post_returns(id,post_id,answer_id,exposure_id,owner,fleet_id,payload_ref,payload_digest,created_at,expires_at)
        VALUES('r1','p1','a1','e1',?,'fleet-1','ref1','dig1',1,9999999999999)`).run(OWNER_KEY);

      live.mockClear();
      atomic.mockClear();

      // Reconnect with linkEpoch 2 wakes and runs cleanup + SELECT DISTINCT.
      const link2 = makeLink("fleet-1", 2);
      replies.noteLink(link2);
      expect(live.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(atomic.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      await replies.close();
      db.close();
    }
  });

  it("runs a single cleanup wake on the next noteLink after acknowledge(), then returns to 0 txs", async () => {
    const { db, live, atomic, replies } = makeHarness();
    try {
      const link1 = makeLink("fleet-1", 1);
      replies.noteLink(link1);
      const id = "11111111-1111-4111-8111-111111111111";
      db.prepare(`INSERT INTO hub_room_post_returns(id,post_id,answer_id,exposure_id,owner,fleet_id,payload_ref,payload_digest,created_at,expires_at,sent_epoch)
        VALUES(?,'p1','a1','e1',?,'fleet-1','ref1','dig1',1,9999999999999,1)`).run(id, OWNER_KEY);

      replies.acknowledge({ id }, link1);
      expect(db.prepare("SELECT acked FROM hub_room_post_returns WHERE id=?").get(id)).toEqual({ acked: 1 });

      live.mockClear();
      atomic.mockClear();

      // First frame after ACK wakes once to delete acked=1 row.
      replies.noteLink(link1);
      expect(db.prepare("SELECT COUNT(*) n FROM hub_room_post_returns").get()).toEqual({ n: 0 });
      expect(atomic).toHaveBeenCalledTimes(2);

      // Subsequent frames on the same link are back to 0 live()/atomic() calls.
      live.mockClear();
      atomic.mockClear();
      for (let i = 0; i < 20; i++) replies.noteLink(link1);
      expect(live).toHaveBeenCalledTimes(0);
      expect(atomic).toHaveBeenCalledTimes(0);
    } finally {
      await replies.close();
      db.close();
    }
  });

  it("preserves per-fleet retry across mid-flight wakes from other fleets and retries immediately once flight finishes", async () => {
    const db = new Database(":memory:");
    for (const m of HUB_HTTP_MIGRATIONS) m.up(db);
    const fleetA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const fleetB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const fleetC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const expId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const roomId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const postId = "11111111-1111-4111-8111-111111111111";
    const ans1 = "22222222-2222-4222-8222-222222222221";
    const ans2 = "22222222-2222-4222-8222-222222222222";
    const ret1 = "33333333-3333-4333-8333-333333333331";
    const ret2 = "33333333-3333-4333-8333-333333333332";
    const recId = "44444444-4444-4444-8444-444444444444";
    const memId = "55555555-5555-4555-8555-555555555555";
    const now = 1_700_000_000_000;

    const digestZero = "0".repeat(64);
    db.prepare(`INSERT INTO hub_exposures(id,fleet_id,owner,display_name,revision,state,data_view_id,allowed_tools,policy_digest,updated_at)
      VALUES(?,?,?,'Agent A',1,'published','default','[]',?,?)`).run(expId, fleetA, OWNER_KEY, digestZero, now);
    db.prepare(`INSERT INTO hub_group_rooms(id,name,created_by,created_at,archived) VALUES(?,?,?, ?,0)`).run(roomId, "Room", OWNER_KEY, now);
    db.prepare(`INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence,read_sequence,owner_at_join)
      VALUES(?,?,'agent',?,'member',0,0,?)`).run(memId, roomId, expId, OWNER_KEY);
    db.prepare(`INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,digest,mentions,created_at)
      VALUES(?,?,1,'agent',?,?,?,'ref0',?,'[]',?)`).run(postId, roomId, expId, OWNER_KEY, "Agent A", digestZero, now);
    const ikId = "66666666-6666-4666-8666-666666666666";
    db.prepare(`INSERT INTO hub_room_agent_operations(exposure_id,idempotency_key,digest,selector,room_id,post_id,owner,fleet_id,at,member_id,receipt_id,person_name,via_name)
      VALUES(?,?,?,'sel',?,?,?,?,?,?,?,'Alice','Agent A')`).run(expId, ikId, digestZero, roomId, postId, OWNER_KEY, fleetA, now, memId, recId);

    const payloadOf = (id: string, answerId: string) => JSON.stringify({
      id, idempotencyKey: ikId, postId, roomId, exposureId: expId, receiptId: recId,
      message: { id: answerId, author: { name: "Agent B" }, text: "ok", at: now },
    });
    const body1 = payloadOf(ret1, ans1);
    const body2 = payloadOf(ret2, ans2);
    const contents = new Map<string, string>([["ref-1", body1], ["ref-2", body2]]);
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");

    db.prepare(`INSERT INTO hub_room_post_returns(id,post_id,answer_id,exposure_id,owner,fleet_id,payload_ref,payload_digest,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(ret1, postId, ans1, expId, OWNER_KEY, fleetA, "ref-1", sha(body1), now, now + 86_400_000);
    db.prepare(`INSERT INTO hub_room_post_returns(id,post_id,answer_id,exposure_id,owner,fleet_id,payload_ref,payload_digest,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(ret2, postId, ans2, expId, OWNER_KEY, fleetA, "ref-2", sha(body2), now + 1, now + 86_400_000);

    let failFirst = true;
    let releaseSecond!: () => void;
    let secondStarted!: () => void;
    const secondStartedPromise = new Promise<void>(r => { secondStarted = r; });
    const sent: string[] = [];
    const transportSend = vi.fn(async (_fleetId: string, frame: { requestId: string }) => {
      sent.push(frame.requestId);
      if (frame.requestId === ret1 && failFirst) {
        failFirst = false;
        throw new Error("unavailable");
      }
      if (frame.requestId === ret2) {
        secondStarted();
        await new Promise<void>(r => { releaseSecond = r; });
      }
    });

    const live = vi.fn(() => true);
    const atomic = vi.fn(<T>(work: (d: Database.Database) => T) => work(db));
    const core = {
      live,
      now: () => now,
      atomic,
      eligible: vi.fn(async () => true),
      groupExposure: vi.fn(async () => ({ assertCurrent: () => {} })),
      deps: {
        transport: () => ({ send: transportSend }),
        content: { get: (ref: string) => (contents.has(ref) ? { question: contents.get(ref)! } : undefined), put: () => "ref" },
      },
    } as unknown as HubCore;

    const replies = new RoomPostReplies(core);
    try {
      const linkB = makeLink(fleetB, 1);
      replies.noteLink(linkB); // register fleet-B first

      const linkA = makeLink(fleetA, 1);
      replies.noteLink(linkA); // starts flightA: ret1 fails -> retryFleets.add(fleetA), ret2 blocks mid-flight
      await secondStartedPromise;

      // Repeat frame from fleet-B must NOT wake while fleet-A is pending retry.
      live.mockClear();
      atomic.mockClear();
      replies.noteLink(linkB);
      expect(live).toHaveBeenCalledTimes(0);
      expect(atomic).toHaveBeenCalledTimes(0);

      // Brand-new fleet-C triggers wake() mid-flight; fleet-A's retry flag MUST survive because flightA is in this.flights.
      replies.noteLink(makeLink(fleetC, 1));

      // Complete ret2 so flightA exits this.flights.
      releaseSecond();
      await vi.waitFor(() => {
        const row2 = db.prepare("SELECT sent_epoch FROM hub_room_post_returns WHERE id=?").get(ret2) as { sent_epoch: number };
        expect(row2.sent_epoch).toBe(1);
      });
      // Let flightA's .finally() clear this.flights.
      await new Promise(r => setTimeout(r, 10));

      // Next frame on fleet-A must immediately wake and retry ret1 (without waiting 30s).
      replies.noteLink(linkA);
      await vi.waitFor(() => expect(sent).toEqual([ret1, ret2, ret1]));
      await new Promise(r => setTimeout(r, 10));

      // Once ret1 succeeds, steady-state repeat frames on fleet-A return to 0 txs.
      live.mockClear();
      atomic.mockClear();
      for (let i = 0; i < 10; i++) replies.noteLink(linkA);
      expect(live).toHaveBeenCalledTimes(0);
      expect(atomic).toHaveBeenCalledTimes(0);
    } finally {
      await replies.close();
      db.close();
    }
  });
});
