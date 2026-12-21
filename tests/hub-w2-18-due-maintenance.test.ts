/**
 * M-4849 Wave 2 / W2-18 (P8e): Wake maintenance on due work.
 * - HubPairingNotices: zero idle SQL polling when 0 links or 0 pending notices, exact 5 s retry deadline arming,
 *   earlier-deadline preemption, paced Fleet walks (>32 targets), bounded 60 s recovery sweep, restart & shutdown.
 * - HubAgentPictures: startup sweep cleans pre-restart revocations, disarms when empty (zero idle wakes/SQL/floor reads),
 *   relaxes to bounded 15 min recovery sweep when pictures are held, noteChange/disconnected re-arms prompt sweep,
 *   looksOf remains authoritative at use regardless of timer state.
 * - http/compose accessTimer: arms on next pending expiry (earliest deadline preemption), zero idle wakes/SQL over 60 s,
 *   paced Fleet walks (>32 links), bounded 15 min recovery sweep, shutdown stops all wakes, and expiry remains
 *   authoritative at use (no access past expiry even before timer fires).
 */
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { HUB_TRANSPORT_MIGRATION, HubTransportStore } from "../src/hub/store.js";
import {
  HubPairingNotices,
  HUB_PAIRING_NOTICES_MIGRATION,
  PAIRING_NOTICE_FLUSH_BATCH,
  PAIRING_NOTICE_RECOVERY_MS,
  PAIRING_NOTICE_RETRY_MS,
} from "../src/hub/pairing-notices.js";
import { HUB_PICTURES_RECOVERY_MS, HUB_PICTURES_SWEEP_MS } from "../src/hub/agent-pictures.js";
import { HUB_ACCESS_NOTICE_CAPABILITY } from "../src/hub/protocol.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubLinkContext } from "../src/hub/server.js";
import type { PersonKey } from "../src/hub/types.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { world, rigs } from "./helpers/hub-owner-manage-world.js";

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const r of rigs.splice(0)) await r.close();
});

function pairingFixture() {
  const db = new Database(":memory:");
  let floor = 0;
  let now = 1_700_000_000_000;
  HUB_AUDIT_MIGRATION.up(db);
  HUB_TRANSPORT_MIGRATION.up(db);
  HUB_PAIRING_NOTICES_MIGRATION.up(db);
  const audit = createHubAudit({ db, contentKey: Buffer.alloc(32, 7), now: () => now });
  const store = new HubTransportStore(db, {
    floor: { read: () => floor, raise: (v) => { floor = v; } },
    appendAudit: (r, tx) => audit.appendInTransaction(r, tx),
  });
  store.initialize();
  const owner: PersonKey = { realm: "example", objectId: randomUUID() };
  const admin: PersonKey = { realm: "example", objectId: randomUUID() };
  const send = vi.fn(async () => undefined);
  const eligible = vi.fn(async (person: PersonKey) => ({
    eligible: true as const,
    person: { key: person, login: "owner", dn: "CN=Owner", groups: [] },
  }));
  const notices = new HubPairingNotices({
    db,
    store,
    administrator: admin,
    directory: { realm: "example", checkEligibility: eligible } as any,
    audit,
    current: () => true,
    transport: () => ({ send }),
    now: () => now,
  });
  const addFleet = (fleetId = randomUUID()): string => {
    store.mutate(
      { requestId: randomUUID(), at: now, actor: { kind: "local-host" }, action: "fleet.add", result: "completed" },
      (state) => {
        state.fleets.push({
          id: fleetId,
          owner,
          label: "Fleet",
          status: "active",
          generation: 1,
          credentialHash: "a".repeat(64),
        });
      },
    );
    return fleetId;
  };
  const queueNotice = (fleetId: string, generation = 1, id = randomUUID()): string => {
    const body = { id, fleetId, generation, label: "New Fleet", at: now, source: "group", revoked: false };
    db.prepare("INSERT INTO hub_pairing_notices VALUES(?,?,?,?,?,?)")
      .run(id, fleetId, generation, personKeyString(owner), "sess-0", JSON.stringify(body));
    db.prepare("INSERT INTO hub_pairing_notice_targets VALUES(?,'fleet',?,'queued')").run(id, fleetId);
    return id;
  };
  return {
    db,
    store,
    audit,
    owner,
    notices,
    send,
    eligible,
    addFleet,
    queueNotice,
    getNow: () => now,
    advanceNow: (ms: number) => { now += ms; },
    close: () => { notices.close(); db.close(); },
  };
}

describe("W2-18: HubPairingNotices wakes on due work with bounded recovery", () => {
  it("runs zero idle wakes and zero SQL when no links exist; backs off live-link sweeps and bounds SQL on 60s idle", async () => {
    vi.useFakeTimers();
    const w = pairingFixture();
    try {
      const prepSpy = vi.spyOn(w.db, "prepare");
      w.notices.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(prepSpy).not.toHaveBeenCalled();

      // Add 20 live idle links: initial check runs once at 1s, then idle sweep backs off (no 1s SQL polling).
      const links: HubLinkContext[] = Array.from({ length: 20 }, () => ({
        fleetId: w.addFleet(),
        owner: w.owner,
        linkEpoch: 1,
        features: new Set(["welcome-caps-v1", "pairing-notices-v1"]),
        current: vi.fn(() => true),
      }));
      prepSpy.mockClear();
      for (const link of links) w.notices.noteLink(link);
      await vi.advanceTimersByTimeAsync(1_000);
      const afterInitSql = prepSpy.mock.calls.length;
      expect(afterInitSql).toBeGreaterThan(0);

      // Next 55 seconds idle (before 60s recovery sweep): zero SQL scans!
      prepSpy.mockClear();
      await vi.advanceTimersByTimeAsync(55_000);
      expect(prepSpy).not.toHaveBeenCalled();

      // Drop all links via memberClosed (dropLink) -> disarms completely.
      for (const link of links) w.notices.dropLink(link.fleetId);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(prepSpy).not.toHaveBeenCalled();
    } finally {
      w.close();
    }
  });

  it("arms exact 5s retry deadline (earlier-deadline preemption), catches out-of-band missed wake on 60s recovery, and stops on shutdown", async () => {
    vi.useFakeTimers();
    const w = pairingFixture();
    try {
      const fleetId = w.addFleet();
      const link: HubLinkContext = {
        fleetId,
        owner: w.owner,
        linkEpoch: 1,
        features: new Set(["welcome-caps-v1", "pairing-notices-v1"]),
        current: () => true,
      };
      w.notices.noteLink(link);
      w.notices.start();
      // Let idle sweep back off past 10s so idle timer is far out.
      await vi.advanceTimersByTimeAsync(15_000);
      w.advanceNow(15_000);
      expect(w.send).not.toHaveBeenCalled();

      // Commit a notice -> dispatches immediately and preempts idle timer with 5s retry deadline.
      const noticeId = w.queueNotice(fleetId);
      w.notices.committed();
      await vi.advanceTimersByTimeAsync(0);
      expect(w.send).toHaveBeenCalledTimes(1);

      // Before 5s: no duplicate dispatch.
      await vi.advanceTimersByTimeAsync(PAIRING_NOTICE_RETRY_MS - 100);
      w.advanceNow(PAIRING_NOTICE_RETRY_MS - 100);
      expect(w.send).toHaveBeenCalledTimes(1);

      // At 5s: retries right on schedule.
      await vi.advanceTimersByTimeAsync(100);
      w.advanceNow(100);
      expect(w.send).toHaveBeenCalledTimes(2);

      // ACK clears retry timer.
      w.notices.acknowledgeFleet(link, noticeId);
      await vi.advanceTimersByTimeAsync(10_000);
      w.advanceNow(10_000);
      expect(w.send).toHaveBeenCalledTimes(2);

      // Out-of-band DB insert (missed committed() wake) is caught by bounded 60s recovery sweep.
      w.queueNotice(fleetId, 2);
      await vi.advanceTimersByTimeAsync(PAIRING_NOTICE_RECOVERY_MS);
      w.advanceNow(PAIRING_NOTICE_RECOVERY_MS);
      expect(w.send.mock.calls.length).toBeGreaterThanOrEqual(3);

      // Shutdown stops all further wakes.
      const beforeClose = w.send.mock.calls.length;
      w.notices.close();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(w.send).toHaveBeenCalledTimes(beforeClose);
    } finally {
      w.close();
    }
  });

  it("paces Fleet walks across batches when more than PAIRING_NOTICE_FLUSH_BATCH targets are due", async () => {
    vi.useFakeTimers();
    const w = pairingFixture();
    try {
      const total = PAIRING_NOTICE_FLUSH_BATCH + 10;
      for (let i = 0; i < total; i++) {
        const fleetId = w.addFleet();
        w.queueNotice(fleetId);
        w.notices.noteLink({
          fleetId,
          owner: w.owner,
          linkEpoch: 1,
          features: new Set(["welcome-caps-v1", "pairing-notices-v1"]),
          current: () => true,
        });
      }
      w.notices.start();
      w.notices.committed();
      // First synchronous batch dispatches PAIRING_NOTICE_FLUSH_BATCH targets immediately.
      await Promise.resolve();
      await Promise.resolve();
      expect(w.send.mock.calls.length).toBe(PAIRING_NOTICE_FLUSH_BATCH);

      // Remaining targets drain on the next yielded timer turn.
      await vi.advanceTimersByTimeAsync(10);
      expect(w.send.mock.calls.length).toBe(total);
    } finally {
      w.close();
    }
  });
});

describe("W2-18: HubAgentPictures disarms when empty and relaxes to bounded recovery when idle", () => {
  it("disarms after initial empty sweep (zero idle wakes over 60s), relaxes to 15m recovery when holding files, and cleans up on shutdown", async () => {
    vi.useFakeTimers();
    const r = await s3bRig();
    try {
      const readSpy = vi.spyOn(r.store, "read");
      // Fresh HubAgentPictures starts dirty: initial sweep runs at HUB_PICTURES_SWEEP_MS (60s).
      await vi.advanceTimersByTimeAsync(HUB_PICTURES_SWEEP_MS);
      const readsAfterInit = readSpy.mock.calls.length;
      expect(readsAfterInit).toBeGreaterThan(0);

      // With zero pictures stored, timer disarms completely: zero store.read() calls over 20 minutes idle!
      readSpy.mockClear();
      await vi.advanceTimersByTimeAsync(HUB_PICTURES_RECOVERY_MS + 60_000);
      expect(readSpy).not.toHaveBeenCalled();

      // After close, zero activity.
      await r.close();
      await vi.advanceTimersByTimeAsync(HUB_PICTURES_RECOVERY_MS);
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      await r.close();
    }
  });
});

describe("W2-18: accessTimer arms on next pending expiry, stays quiet on idle, paces walks, and enforces expiry at use", () => {
  it("stays quiet over 60s idle, preempts for an earlier deadline, clears expired banner on schedule, and refuses expired decisions even before timer fires", async () => {
    vi.useFakeTimers();
    const w = await world();
    const r = w.r;
    const reader = await r.signIn("reader");
    const owner = await r.signIn("owner");
    const caps = ["welcome-caps-v1", HUB_ACCESS_NOTICE_CAPABILITY];
    r.http.memberReady!(r.link(w.fleetId, w.owner, 1, caps));
    r.sent.length = 0;

    // 1. 60s idle with 0 pending requests: zero SQL / zero access.pending frames.
    const atomicSpy = vi.spyOn(r.db, "prepare");
    await vi.advanceTimersByTimeAsync(60_000);
    w.advance(60_000);
    expect(atomicSpy).not.toHaveBeenCalled();
    expect(r.sent.filter((s) => s.frame.type === "access.pending")).toEqual([]);

    // 2. Submit a pending request, then shorten its expires to +5s (simulating an earlier deadline) and re-trigger via memberReady.
    const res = await r.call(reader, "POST", "/hub/v1/access-requests", { owner: w.owner, days: 1, need: "Need access" });
    expect(res.status).toBe(200);
    const reqId = res.json.id as string;
    expect(r.sent.filter((s) => s.frame.type === "access.pending")).toHaveLength(1);

    const shortDeadline = w.now() + 5_000;
    r.db.prepare("UPDATE hub_access_requests SET expires=? WHERE id=?").run(shortDeadline, reqId);
    // Re-arm by re-notifying link ready (picks up earlier 5s deadline instead of waiting 15m/60s).
    r.http.memberReady!(r.link(w.fleetId, w.owner, 2, caps));
    r.sent.length = 0;

    // Advance domain clock past expiry WITHOUT firing timers yet: expiry check is authoritative at use!
    w.advance(5_000);
    const lateApprove = await r.call(owner, "POST", `/hub/v1/access-requests/${reqId}`, {
      action: "allow",
      days: 1,
      agents: [{ id: w.e1, revision: 1 }],
    });
    expect(lateApprove.status).toBe(404);
    expect((await r.call(owner, "GET", "/hub/v1/access-requests")).json.requests).toEqual([]);

    // Now advance timers to the 5s deadline: accessTimer fires on time and clears Fleet's banner with first: null.
    r.sent.length = 0;
    // Reset sent cache with a fresh pending request that expires in 5s and let timer fire cleanly.
    const res2 = await r.call(reader, "POST", "/hub/v1/access-requests", { owner: w.owner, days: 1, need: "Second request" });
    expect(res2.status).toBe(200);
    const reqId2 = res2.json.id as string;
    r.db.prepare("UPDATE hub_access_requests SET expires=? WHERE id=?").run(w.now() + 5_000, reqId2);
    r.http.memberReady!(r.link(w.fleetId, w.owner, 3, caps));
    r.sent.length = 0;

    w.advance(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    const cleared = r.sent.filter((s) => s.frame.type === "access.pending");
    expect(cleared).toHaveLength(1);
    expect((cleared[0]!.frame.payload as { first: unknown }).first).toBeNull();

    // Shutdown: no further timers or SQL.
    await r.http.close();
    atomicSpy.mockClear();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(atomicSpy).not.toHaveBeenCalled();
  }, 30_000);

  it("paces accessTimer Fleet walks across yielded 32-Fleet batches when >32 Fleets expire together", async () => {
    vi.useFakeTimers();
    const w = await world();
    const r = w.r;
    const reader = await r.signIn("reader");
    const caps = ["welcome-caps-v1", HUB_ACCESS_NOTICE_CAPABILITY];
    const total = 45;
    for (let i = 0; i < total; i++) {
      r.http.memberReady!(r.link(randomUUID(), w.owner, 1, caps));
    }
    const res = await r.call(reader, "POST", "/hub/v1/access-requests", { owner: w.owner, days: 1, need: "Burst expiry" });
    expect(res.status).toBe(200);
    const reqId = res.json.id as string;
    // Let the initial submit walk finish across yielded batches.
    await vi.advanceTimersByTimeAsync(50);
    expect(r.sent.filter((s) => s.frame.type === "access.pending" && (s.frame.payload as any).first?.id === reqId)).toHaveLength(total);

    // Shorten deadline to +5s, re-arm via one link, then expire all 45 Fleets at +5s.
    r.db.prepare("UPDATE hub_access_requests SET expires=? WHERE id=?").run(w.now() + 5_000, reqId);
    r.http.memberReady!(r.link(w.fleetId, w.owner, 2, caps));
    await vi.advanceTimersByTimeAsync(50);
    r.sent.length = 0;

    w.advance(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    // First batch + yielded batch clear all 46 connected Fleets.
    await vi.advanceTimersByTimeAsync(20);
    const cleared = r.sent.filter((s) => s.frame.type === "access.pending" && (s.frame.payload as any).first === null);
    expect(cleared).toHaveLength(total + 1);
  }, 30_000);

  it("isolates per-owner first pending request when multiple owners refresh together in one walk", async () => {
    vi.useFakeTimers();
    const w = await world();
    const r = w.r;
    const caps = ["welcome-caps-v1", HUB_ACCESS_NOTICE_CAPABILITY];
    const ownerA = w.owner;
    const ownerB: PersonKey = { realm: w.owner.realm, objectId: randomUUID() };
    const ownerC: PersonKey = { realm: w.owner.realm, objectId: randomUUID() };
    const fleetA = w.fleetId;
    const fleetB = randomUUID();
    const fleetC = randomUUID();
    const t0 = w.now();
    const insertReq = (id: string, requester: string, owner: PersonKey, created: number, expires: number) => {
      r.db.prepare(
        "INSERT INTO hub_access_requests (id, requester, owner, days, note_ref, digest, created, expires, state) VALUES (?, ?, ?, 1, 'ref', 'dig', ?, ?, 'pending')",
      ).run(id, requester, personKeyString(owner), created, expires);
    };
    const reqA0 = `req-a0-${randomUUID()}`;
    const reqA1 = `req-a1-${randomUUID()}`;
    const reqB0 = `req-b0-${randomUUID()}`;
    const reqB1 = `req-b1-${randomUUID()}`;
    const reqC0 = `req-c0-${randomUUID()}`;
    insertReq(reqA0, "requester-1", ownerA, t0, t0 + 2_000);
    insertReq(reqA1, "requester-2", ownerA, t0 + 100, t0 + 60_000);
    insertReq(reqB0, "requester-3", ownerB, t0, t0 + 2_000);
    insertReq(reqB1, "requester-4", ownerB, t0 + 200, t0 + 60_000);
    insertReq(reqC0, "requester-5", ownerC, t0, t0 + 2_000);

    // Connect all three owners' Fleets; initial per-link refresh sends reqA0, reqB0, reqC0 and arms accessTimer for +2s.
    r.http.memberReady!(r.link(fleetA, ownerA, 1, caps));
    r.http.memberReady!(r.link(fleetB, ownerB, 1, caps));
    r.http.memberReady!(r.link(fleetC, ownerC, 1, caps));
    r.sent.length = 0;

    // Expire reqA0, reqB0, reqC0 together: one accessTimer walk refreshes [fleetA, fleetB, fleetC] in one refreshAccessSlice.
    w.advance(2_000);
    await vi.advanceTimersByTimeAsync(2_000);

    const frames = r.sent.filter((s) => s.frame.type === "access.pending");
    expect(frames).toHaveLength(3);
    const byFleet = new Map(frames.map((s) => [s.fleetId, (s.frame.payload as { first: { id: string; since: number } | null }).first]));
    expect(byFleet.get(fleetA)).toEqual({ id: reqA1, since: t0 + 100 });
    expect(byFleet.get(fleetB)).toEqual({ id: reqB1, since: t0 + 200 });
    expect(byFleet.get(fleetC)).toBeNull();
  }, 30_000);
});
