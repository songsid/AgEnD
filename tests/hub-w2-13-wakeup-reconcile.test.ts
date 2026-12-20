/**
 * M-4849 W2-13 (P7i): one wake-up reconciliation — honor native EventSource `room.resume`
 * (`{"complete":true}` / `{"complete":false}`), settle visibility/focus/reconnect into one
 * 250 ms window (`WAKE_SETTLE_MS`), fall back to ordinary catch-up on false / absent / old-server /
 * replaced EventSource, ignore late signals from older connections, never delay revocation,
 * reconcile parked rooms cleanly, and wire `pins.changed` through `ROOM_EVENTS`.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

let clientMod: any, shell: any, store: any, router: any, i18n: any, hubPanel: any, roomThread: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const realES = g.EventSource;
const realFetch = g.fetch;

/** Controllable EventSource that records every instance and lets tests trigger open, error, room.resume, and events. */
function makeControllableES() {
  const sources: ControllableES[] = [];
  class ControllableES {
    url: string;
    readyState = 0;
    private map = new Map<string, Set<(e: any) => void>>();
    constructor(url: string) {
      this.url = url;
      sources.push(this);
    }
    addEventListener(name: string, fn: (e: any) => void) {
      if (!this.map.has(name)) this.map.set(name, new Set());
      this.map.get(name)!.add(fn);
    }
    removeEventListener(name: string, fn: (e: any) => void) {
      this.map.get(name)?.delete(fn);
    }
    close() { this.readyState = 2; }
    emitOpen() {
      if (this.readyState === 2) return;
      this.readyState = 1;
      for (const fn of [...(this.map.get("open") || [])]) fn({});
    }
    emitEvent(name: string, data: unknown) {
      const ev = { data: typeof data === "string" ? data : JSON.stringify(data) };
      for (const fn of [...(this.map.get(name) || [])]) fn(ev);
    }
    emitDropTransient() {
      this.readyState = 0;
      for (const fn of [...(this.map.get("error") || [])]) fn({});
    }
    emitCloseError() {
      this.readyState = 2;
      for (const fn of [...(this.map.get("error") || [])]) fn({});
    }
  }
  return { EventSource: ControllableES, sources, latest: () => sources.at(-1)! };
}

beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js");
  router = await import("/assets/app-nav.js");
  shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js");
  clientMod = await import("/ui/js/hub-client.js");
  hubPanel = await import("/ui/js/panel-hub.js");
  roomThread = await import("/ui/js/hub-room-thread.js");
  pg.restore();
});

afterEach(async () => {
  vi.useRealTimers();
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  hubPanel.resetHubSession();
  clientMod.setHubClient(null);
  i18n.setLang("en", { store: false });
  g.EventSource = realES;
  g.fetch = realFetch;
});

async function setupRoomClient() {
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1" } });
  mounted.push(pg);
  const fx = createHubRoomsFixture();
  const es = makeControllableES();
  const calls: string[] = [];
  g.fetch = async (url: string, init?: any) => {
    const path = new URL(url, "http://localhost").pathname;
    calls.push(`${(init?.method || "GET").toUpperCase()} ${path}`);
    return fx.fetch(url, init);
  };
  g.EventSource = es.EventSource;
  const c = clientMod.createHubWebClient();
  expect((await c.session()).signedIn).toBe(true);
  return { pg, fx, es, client: c, calls };
}

describe("W2-13: one wake-up reconciliation and room.resume continuity", () => {
  it("ROOM_EVENTS includes pins.changed and delivers it through subscribeRooms", async () => {
    expect(clientMod.ROOM_EVENTS).toContain("pins.changed");
    const { es, client } = await setupRoomClient();
    const seen: any[] = [];
    const off = client.subscribeRooms({ "pins.changed": (d: any) => seen.push(d) });
    es.latest().emitOpen();
    es.latest().emitEvent("pins.changed", { roomId: "room-weekly" });
    expect(seen).toEqual([{ roomId: "room-weekly" }]);
    off();
  });

  it("proven continuity (room.resume {complete:true}) within 250 ms suppresses reconnect and wake catch-ups for active and parked rooms", async () => {
    vi.useFakeTimers();
    const { fx, es, client, calls } = await setupRoomClient();
    let listReconnected = 0;
    const offList = client.subscribeRooms({ reconnected: (info: any) => { if (info?.complete !== true) listReconnected++; } });
    const activeStore = roomThread.createRoomStore("room-weekly", { client, meId: FIXTURE_ME.id });
    const parkedStore = roomThread.createRoomStore("room-report", { client, meId: FIXTURE_ME.id });
    await vi.advanceTimersByTimeAsync(10);
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(10);
    expect(activeStore.loaded()).toBe(true);
    expect(parkedStore.loaded()).toBe(true);

    // Park room-report.
    parkedStore.park();
    calls.length = 0;

    // Simulate wake: visibility + focus wake scheduled at t=0, native reconnect opens at t=30 ms,
    // missed message replayed at t=40 ms, room.resume {complete:true} arrives at t=50 ms.
    let wakeCalls = 0;
    client.scheduleWake((info: any) => { if (info?.complete !== true) wakeCalls++; });
    await vi.advanceTimersByTimeAsync(30);
    es.latest().emitDropTransient();
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(10);
    es.latest().emitEvent("message.added", {
      roomId: "room-weekly",
      message: { id: "replayed-1", roomId: "room-weekly", sequence: 999, at: Date.now(), author: { kind: "person", id: "alex", name: "Alex" }, text: "Replayed live", mentions: [] },
    });
    await vi.advanceTimersByTimeAsync(10);
    es.latest().emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(500);

    // Zero catch-up GETs, zero list reconnect refreshes, zero wake catch-ups, replayed message is present!
    expect(listReconnected).toBe(0);
    expect(wakeCalls).toBe(0);
    expect(calls.filter((c) => c.includes("/messages"))).toHaveLength(0);
    expect(activeStore.raw().some((m: any) => m.id === "replayed-1")).toBe(true);

    // Resuming parked room-report makes ONLY 1 GET /rooms/room-report (revalidation), 0 GET /messages because it was NOT marked dirty!
    calls.length = 0;
    parkedStore.resume();
    await vi.advanceTimersByTimeAsync(50);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-report")).toHaveLength(1);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-report/messages")).toHaveLength(0);

    activeStore.stop();
    parkedStore.stop();
    offList();
    void fx;
  });

  it("room.resume {complete:false} immediately triggers exactly one catch-up and marks parked rooms dirty", async () => {
    vi.useFakeTimers();
    const { es, client, calls } = await setupRoomClient();
    const activeStore = roomThread.createRoomStore("room-weekly", { client, meId: FIXTURE_ME.id });
    const parkedStore = roomThread.createRoomStore("room-report", { client, meId: FIXTURE_ME.id });
    await vi.advanceTimersByTimeAsync(10);
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(10);
    parkedStore.park();
    calls.length = 0;

    // Duplicate visibility + focus wake + native reconnect in same window, followed by {complete:false} at t=20ms.
    let wakeReconnectedSeen = 0;
    client.scheduleWake((info: any) => { if (info?.reconnected) wakeReconnectedSeen++; });
    es.latest().emitDropTransient();
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(20);
    es.latest().emitEvent("room.resume", { complete: false });
    await vi.advanceTimersByTimeAsync(10); // Must flush immediately (< 250 ms)!

    // Active room caught up ONCE; parked room did NOT fetch while parked.
    expect(wakeReconnectedSeen).toBe(1);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-report/messages")).toHaveLength(0);

    // Resuming parked room-report now triggers catch-up because complete was false!
    calls.length = 0;
    parkedStore.resume();
    await vi.advanceTimersByTimeAsync(50);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-report")).toHaveLength(1);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-report/messages")).toHaveLength(1);

    activeStore.stop();
    parkedStore.stop();
  });

  it("old/unsupported server (absent room.resume) falls back to one catch-up after WAKE_SETTLE_MS (250 ms)", async () => {
    vi.useFakeTimers();
    const { es, client, calls } = await setupRoomClient();
    const activeStore = roomThread.createRoomStore("room-weekly", { client, meId: FIXTURE_ME.id });
    await vi.advanceTimersByTimeAsync(10);
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(10);
    calls.length = 0;

    es.latest().emitDropTransient();
    es.latest().emitOpen();

    // At 200 ms (< 250 ms): still settling, zero catch-up GETs yet.
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(0);

    // Past 250 ms: ordinary catch-up runs exactly once.
    await vi.advanceTimersByTimeAsync(60);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);

    // A late room.resume {complete:true} after the 250 ms window does nothing.
    es.latest().emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(50);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);

    activeStore.stop();
  });

  it("replaced EventSource after CLOSED always runs ordinary catch-up and ignores late signals from the old source", async () => {
    vi.useFakeTimers();
    const { es, client, calls } = await setupRoomClient();
    const activeStore = roomThread.createRoomStore("room-weekly", { client, meId: FIXTURE_ME.id });
    await vi.advanceTimersByTimeAsync(10);
    const source1 = es.latest();
    source1.emitOpen();
    await vi.advanceTimersByTimeAsync(10);
    calls.length = 0;

    // Fatal CLOSED error on source1 -> client schedules backoff retry (2000 ms) and opens replacement source2.
    source1.emitCloseError();
    await vi.advanceTimersByTimeAsync(2100);
    const source2 = es.latest();
    expect(source2).not.toBe(source1);

    // Late room.resume {complete:true} on old source1 MUST be ignored.
    source1.emitEvent("room.resume", { complete: true });

    // source2 opens (replaced EventSource, native === false): catch-up runs immediately even if server sends complete:true!
    source2.emitOpen();
    source2.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(20);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);

    activeStore.stop();
  });

  it("never delays revocation: room.changed {removed:true} during the 250 ms settle window immediately wipes and evicts", async () => {
    vi.useFakeTimers();
    const { es, client } = await setupRoomClient();
    const evicted = vi.fn();
    const activeStore = roomThread.createRoomStore("room-weekly", { client, meId: FIXTURE_ME.id, onEvict: evicted });
    await vi.advanceTimersByTimeAsync(10);
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(10);
    expect(activeStore.readyForDisplay()).toBe(true);
    expect(activeStore.raw().length).toBeGreaterThan(0);

    // Start 250 ms settle window on reconnect.
    es.latest().emitDropTransient();
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(10);

    // Revocation arrives at t=10ms (well before 250 ms settle expires).
    es.latest().emitEvent("room.changed", { roomId: "room-weekly", removed: true });

    // Synchronous immediate wipe & eviction — zero delay!
    expect(activeStore.removed()).toBe(true);
    expect(activeStore.readyForDisplay()).toBe(false);
    expect(activeStore.raw()).toHaveLength(0);
    expect(evicted).toHaveBeenCalledTimes(1);
    activeStore.stop();
  });

  it("full HubPanel wake: duplicate visibilitychange + focus + reconnect coalesce into 0 GETs on proven replay and 1 GET on fallback", async () => {
    const fx = createHubRoomsFixture();
    const es = makeControllableES();
    const calls: string[] = [];
    g.fetch = async (url: string, init?: any) => {
      const path = new URL(url, "http://localhost").pathname;
      calls.push(`${(init?.method || "GET").toUpperCase()} ${path}`);
      return fx.fetch(url, init);
    };
    g.EventSource = es.EventSource;
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1" } });
    pg.document.body.setAttribute("data-hub", "hub");
    pg.document.body.setAttribute("data-hub-name", "Team Hub");
    mounted.push(pg);
    i18n.setLang("en", { store: false });
    clientMod.setHubClient(clientMod.createHubWebClient());
    hubPanel.resetHubSession();
    router.startRouter(pg.window);
    store.applyStatus({ instances: [] });
    await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
    for (let i = 0; i < 100 && (!es.sources.length || pg.root.querySelectorAll(".hub-room-page .thread .msg").length === 0); i++) await settle(5);
    es.latest().emitOpen();
    await settle(20);
    expect(pg.root.querySelectorAll(".hub-room-page .thread .msg").length).toBeGreaterThan(0);

    vi.useFakeTimers();
    let hidden = false;
    Object.defineProperty(pg.document, "hidden", { configurable: true, get: () => hidden });

    // Sleep 1 hour, then wake with visibilitychange + focus + native reconnect + room.resume {complete:true}.
    hidden = true;
    fire(pg.document as any, "visibilitychange", { bubbles: false });
    await vi.advanceTimersByTimeAsync(3_600_000);
    calls.length = 0;

    hidden = false;
    fire(pg.document as any, "visibilitychange", { bubbles: false });
    fire(pg.window as any, "focus", { bubbles: false });
    await vi.advanceTimersByTimeAsync(40);
    es.latest().emitDropTransient();
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(20);
    es.latest().emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(400);

    // Zero room list GETs and zero room messages GETs!
    expect(calls.filter((c) => c === "GET /hub/v1/rooms")).toHaveLength(0);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(0);

    // Sleep again (> RETURN_MIN_MS), wake with visibilitychange + focus + native reconnect with NO room.resume (old server):
    // must coalesce into EXACTLY ONE list GET and EXACTLY ONE messages catch-up GET (no duplicate storm!).
    hidden = true;
    fire(pg.document as any, "visibilitychange", { bubbles: false });
    await vi.advanceTimersByTimeAsync(10_000);
    calls.length = 0;

    hidden = false;
    fire(pg.document as any, "visibilitychange", { bubbles: false });
    fire(pg.window as any, "focus", { bubbles: false });
    await vi.advanceTimersByTimeAsync(40);
    es.latest().emitDropTransient();
    es.latest().emitOpen();
    await vi.advanceTimersByTimeAsync(400);

    expect(calls.filter((c) => c === "GET /hub/v1/rooms")).toHaveLength(1);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);
    vi.useRealTimers();
  });

  it("wake arriving shortly (<250 ms) after proven room.resume honors continuity unless the stream dropped meanwhile", async () => {
    vi.useFakeTimers();
    const { es, client } = await setupRoomClient();
    const off = client.subscribeRooms({ reconnected: () => {} });
    es.latest().emitOpen();

    // Native reconnect proves continuity at t=0.
    es.latest().emitDropTransient();
    es.latest().emitOpen();
    es.latest().emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(40);

    // Visibility wake 40 ms later on same healthy stream sees complete: true.
    let seen1: any = null;
    client.scheduleWake((info: any) => { seen1 = info; });
    await vi.advanceTimersByTimeAsync(5);
    expect(seen1).toEqual({ complete: true, reconnected: false });

    // Stream drops transiently -> prior proof is invalidated immediately; next wake settles to complete: false.
    es.latest().emitDropTransient();
    let seen2: any = null;
    client.scheduleWake((info: any) => { seen2 = info; });
    await vi.advanceTimersByTimeAsync(300);
    expect(seen2).toEqual({ complete: false, reconnected: false });

    off();
  });

  it("ignores late room.resume from old source1 while source2 has a native pending reconnect, and ignores spurious room.resume when p.native is false", async () => {
    vi.useFakeTimers();
    const { es, client, calls } = await setupRoomClient();
    const activeStore = roomThread.createRoomStore("room-weekly", { client, meId: FIXTURE_ME.id });
    await vi.advanceTimersByTimeAsync(10);
    const source1 = es.latest();
    source1.emitOpen();
    await vi.advanceTimersByTimeAsync(10);

    // Fatal CLOSED on source1 -> backoff -> replacement source2 opens and completes initial catch-up.
    source1.emitCloseError();
    await vi.advanceTimersByTimeAsync(2100);
    const source2 = es.latest();
    expect(source2).not.toBe(source1);
    source2.emitOpen();
    await vi.advanceTimersByTimeAsync(50);
    calls.length = 0;

    // Now source2 natively reconnects (transient drop + open), creating an active native pending on source2.
    source2.emitDropTransient();
    source2.emitOpen();
    await vi.advanceTimersByTimeAsync(20);

    // Late room.resume {complete:true} on old source1 MUST be ignored even though a native pending exists on source2.
    source1.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(180); // t=200ms: still settling, not flushed early
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(0);

    // Past 250 ms: source2's settle timer expires and runs exactly ONE catch-up GET.
    await vi.advanceTimersByTimeAsync(70);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);

    // Spurious room.resume {complete:true} while only scheduleWake is pending (p.native === false) MUST be ignored.
    let wakeSeen: any = null;
    client.scheduleWake((info: any) => { wakeSeen = info; });
    await vi.advanceTimersByTimeAsync(20);
    source2.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(180); // t=200ms: must NOT have flushed as complete:true
    expect(wakeSeen).toBeNull();
    await vi.advanceTimersByTimeAsync(70);
    expect(wakeSeen).toEqual({ complete: false, reconnected: false });

    // Consecutive drops on the same source (drop, open, drop, open) reset the 250 ms settle window and fall back once.
    calls.length = 0;
    source2.emitDropTransient();
    source2.emitOpen();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(0);
    source2.emitDropTransient();
    source2.emitOpen();
    await vi.advanceTimersByTimeAsync(100); // Past first open's 250 ms, but only 100 ms into second open's window.
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(170);
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);

    activeStore.stop();
  });

  it("proof invalidated when stream drops and reopens (readyState back to 1) within 250 ms without a new resume, or on bare reopen / stream replacement", async () => {
    vi.useFakeTimers();
    const { es, client, calls } = await setupRoomClient();
    const activeStore = roomThread.createRoomStore("room-weekly", { client, meId: FIXTURE_ME.id });
    await vi.advanceTimersByTimeAsync(10);
    const source1 = es.latest();
    source1.emitOpen();
    await vi.advanceTimersByTimeAsync(10);

    // 1. Establish proof at t=0, then drop + reopen (readyState back to 1) at t=20ms with NO new room.resume.
    source1.emitDropTransient();
    source1.emitOpen();
    source1.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(20);
    calls.length = 0;

    source1.emitDropTransient();
    source1.emitOpen();
    expect(source1.readyState).toBe(1);
    let seenDropReopen: any = null;
    client.scheduleWake((info: any) => { seenDropReopen = info; });
    await vi.advanceTimersByTimeAsync(300);
    expect(seenDropReopen).toEqual({ complete: false, reconnected: true });
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);

    // 2. Establish proof, then bare reopen (open without prior error) within 250 ms with no resume -> complete: false.
    source1.emitDropTransient();
    source1.emitOpen();
    source1.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(20);

    source1.emitOpen();
    expect(source1.readyState).toBe(1);
    let seenBareReopen: any = null;
    client.scheduleWake((info: any) => { seenBareReopen = info; });
    await vi.advanceTimersByTimeAsync(300);
    expect(seenBareReopen).toEqual({ complete: false, reconnected: true });

    // 3. Establish proof, then close last listener (clearStreamSource) and resubscribe on new source2 within 250 ms -> complete: false.
    source1.emitDropTransient();
    source1.emitOpen();
    source1.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(20);
    activeStore.stop(); // closes source1 via clearStreamSource()

    const off2 = client.subscribeRooms({ reconnected: () => {} });
    const source2 = es.latest();
    expect(source2).not.toBe(source1);
    source2.emitOpen();
    expect(source2.readyState).toBe(1);
    let seenReplaced: any = null;
    client.scheduleWake((info: any) => { seenReplaced = info; });
    await vi.advanceTimersByTimeAsync(300);
    expect(seenReplaced).toEqual({ complete: false, reconnected: false });
    off2();
  });

  it("proof invalidated immediately on HTTP 401 from a normal client request while stream readyState is still 1", async () => {
    vi.useFakeTimers();
    const { es, client } = await setupRoomClient();
    const off = client.subscribeRooms({ reconnected: () => {} });
    const src = es.latest();
    src.emitOpen();
    src.emitDropTransient();
    src.emitOpen();
    src.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(20);

    const prevFetch = g.fetch;
    g.fetch = async () => ({ ok: false, status: 401, headers: { get: () => null }, json: async () => ({ code: "unauthenticated" }) });
    const res = await client.room("room-weekly");
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    g.fetch = prevFetch;

    // Stream readyState is still 1 and only 20 ms elapsed, yet 401 invalidated the proof.
    expect(src.readyState).toBe(1);
    let seen: any = null;
    client.scheduleWake((info: any) => { seen = info; });
    await vi.advanceTimersByTimeAsync(300);
    expect(seen).toEqual({ complete: false, reconnected: false });
    off();
  });

  it("proof invalidated immediately on HTTP 401 from upload() while stream readyState is still 1", async () => {
    vi.useFakeTimers();
    const { es, client } = await setupRoomClient();
    const off = client.subscribeRooms({ reconnected: () => {} });
    const src = es.latest();
    src.emitOpen();
    src.emitDropTransient();
    src.emitOpen();
    src.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(20);

    const prevFetch = g.fetch;
    g.fetch = async () => ({ ok: false, status: 401, headers: { get: () => null }, json: async () => ({ code: "unauthenticated" }) });
    const res = await client.upload("room-weekly", new Blob(["x"], { type: "text/plain" }));
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    g.fetch = prevFetch;

    expect(src.readyState).toBe(1);
    let seen: any = null;
    client.scheduleWake((info: any) => { seen = info; });
    await vi.advanceTimersByTimeAsync(300);
    expect(seen).toEqual({ complete: false, reconnected: false });
    off();
  });

  it("wake arriving more than 250 ms after proven room.resume on a healthy stream gets complete:false and runs one catch-up", async () => {
    vi.useFakeTimers();
    const { es, client, calls } = await setupRoomClient();
    const activeStore = roomThread.createRoomStore("room-weekly", { client, meId: FIXTURE_ME.id });
    await vi.advanceTimersByTimeAsync(10);
    const src = es.latest();
    src.emitOpen();
    await vi.advanceTimersByTimeAsync(10);

    // Establish proof at t=0.
    src.emitDropTransient();
    src.emitOpen();
    src.emitEvent("room.resume", { complete: true });
    await vi.advanceTimersByTimeAsync(10);
    calls.length = 0;

    // Advance past WAKE_SETTLE_MS (250 ms) on the same healthy stream (readyState === 1).
    await vi.advanceTimersByTimeAsync(260);
    expect(src.readyState).toBe(1);

    let seen: any = null;
    client.scheduleWake((info: any) => {
      seen = info;
      if (info?.complete !== true) void activeStore.catchUp();
    });
    await vi.advanceTimersByTimeAsync(300);

    expect(seen).toEqual({ complete: false, reconnected: false });
    expect(calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(1);
    activeStore.stop();
  });
});
