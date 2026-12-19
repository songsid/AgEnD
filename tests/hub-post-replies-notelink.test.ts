/**
 * M-4849 W1-1 (P3a): RoomPostReplies.noteLink must short-circuit when the same link
 * (or an older linkEpoch) arrives on subsequent member WS frames, avoiding 2 BEGIN IMMEDIATE
 * transactions (including a DELETE write tx) and core.live() on every incoming WS frame.
 * Reconnecting with a new link object/epoch still wakes and drains queued replies.
 */
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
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
});
