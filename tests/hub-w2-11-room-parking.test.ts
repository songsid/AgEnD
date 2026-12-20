/**
 * M-4849 W2-11 (P7g): bounded session-scoped Hub room parking, warm DOM/store reuse,
 * 200-row live trimming with scroll-up pagination, revalidate-before-redisplay,
 * immediate disposal on eviction / access loss / logout / cross-login / CSRF rotation,
 * and no-store inline image cleanup on disposal.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any, roomThread: any, chatStoreMod: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const realES = g.EventSource;
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };

function deferred<T = any>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js");
  router = await import("/assets/app-nav.js");
  shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js");
  hubPanel = await import("/ui/js/panel-hub.js");
  roomThread = await import("/ui/js/hub-room-thread.js");
  chatStoreMod = await import("/ui/js/hub-chat-store.js");
  pg.restore();
});

afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  hubPanel.resetHubSession();
  client.setHubClient(null);
  i18n.setLang("en", { store: false });
  g.EventSource = realES;
});

function addFixtureRoom(fx: ReturnType<typeof createHubRoomsFixture>, id: string, name: string, count = 4) {
  const now = Date.now();
  const messages = Array.from({ length: count }, (_, i) => ({
    id: `${id}-m${i + 1}`,
    roomId: id,
    at: now - (count - i) * 1000,
    author: i % 2 === 0 ? { kind: "person" as const, id: "alex", name: "Alex" } : { kind: "person" as const, id: FIXTURE_ME.id, name: FIXTURE_ME.name },
    text: `${name} message ${i + 1}`,
    mentions: [] as string[],
  }));
  fx.rooms.push({
    id,
    kind: "group",
    name,
    archived: false,
    readUpTo: null,
    assistant: false,
    invited: [],
    members: [
      { kind: "person", id: FIXTURE_ME.id, name: FIXTURE_ME.name, role: "member", presence: "online" },
      { kind: "person", id: "alex", name: "Alex", role: "manager", presence: "online" },
    ],
    settings: { allMention: true, historyForNew: "all" },
    messages,
  });
}

async function mountHub(
  initialRoom: string,
  opts: {
    extraRooms?: number;
    msgsPerExtra?: number;
    matchNarrow?: boolean;
    intercept?: (url: string, init: any, orig: (u: string, i?: any) => Promise<any>) => Promise<any>;
  } = {},
) {
  const fx = createHubRoomsFixture();
  if (opts.extraRooms) {
    for (let i = 1; i <= opts.extraRooms; i++) {
      addFixtureRoom(fx, `room-extra-${i}`, `Extra Room ${i}`, opts.msgsPerExtra ?? 4);
    }
  }
  const realFetch = g.fetch;
  const calls: string[] = [];
  g.fetch = async (url: string, init?: any) => {
    const path = new URL(url, "http://localhost").pathname;
    calls.push(`${(init?.method || "GET").toUpperCase()} ${path}`);
    if (opts.intercept) return opts.intercept(url, init, fx.fetch);
    return fx.fetch(url, init);
  };
  g.EventSource = fx.EventSource;
  const pg = page({
    url: `http://127.0.0.1:19280/ui/hub?room=${initialRoom}`,
    storage: { agend_tour_done: "1" },
    ...(opts.matchNarrow ? { matchNarrow: true } : {}),
  });
  pg.document.body.setAttribute("data-hub", "hub");
  pg.document.body.setAttribute("data-hub-name", "Team Hub");
  mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient());
  hubPanel.resetHubSession();
  router.startRouter(pg.window);
  store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelectorAll(".hub-room-page .thread .msg").length > 0);
  const openRoom = async (roomId: string, waitForMsgs = true) => {
    router.navigate(`/ui/hub?room=${roomId}`);
    if (waitForMsgs) {
      await until(() => {
        const el = pg.root.querySelector(".hub-room-page");
        return el?.getAttribute("data-room") === roomId && pg.root.querySelectorAll(".hub-room-page .thread .msg").length > 0;
      });
    } else {
      await until(() => pg.root.querySelector(".hub-room-page")?.getAttribute("data-room") === roomId);
    }
  };
  return { pg, fx, calls, openRoom, restore: () => { g.fetch = realFetch; } };
}

describe("W2-11 Hub room parking & warm reuse", () => {
  it("A->B->A reuses parked DOM & store, revalidates with 1 room GET and 0 message GETs, and keeps draft & reply quote", async () => {
    const { pg, calls, openRoom, restore } = await mountHub("room-weekly");
    try {
      const listA = pg.root.querySelector(".hub-room-page .thread");
      expect(listA).toBeTruthy();

      // Type a draft and start a reply quote in Room A.
      const inputA = pg.root.querySelector(".hub-room-page textarea") as any;
      expect(inputA).toBeTruthy();
      inputA.value = "Draft kept in A";
      fire(inputA, "input");
      const replyBtn = pg.root.querySelector('.hub-room-page .thread .msg [data-act="reply"]') as any;
      expect(replyBtn).toBeTruthy();
      fire(replyBtn, "click");
      await until(() => pg.root.querySelector(".hub-room-page .reply-bar"));
      const quoteTextA = pg.root.querySelector(".hub-room-page .reply-bar")?.textContent || "";
      expect(quoteTextA.length).toBeGreaterThan(0);

      // Switch to Room B.
      await openRoom("room-report");
      expect(pg.root.querySelector(".hub-room-page")?.getAttribute("data-room")).toBe("room-report");
      const statsAfterB = hubPanel.hubParkingStats();
      expect(statsAfterB.parkedThreads).toBe(2);
      expect(statsAfterB.roomStores).toBe(2);

      // Switch back to Room A and count GETs.
      const beforeReturn = calls.length;
      await openRoom("room-weekly");
      const returnCalls = calls.slice(beforeReturn);

      // Exactly 1 lightweight room authority revalidation GET, 0 message page GETs.
      expect(returnCalls.filter((c) => c === "GET /hub/v1/rooms/room-weekly")).toHaveLength(1);
      expect(returnCalls.filter((c) => c === "GET /hub/v1/rooms/room-weekly/messages")).toHaveLength(0);

      // Exact same parked .thread DOM element reused!
      expect(pg.root.querySelector(".hub-room-page .thread")).toBe(listA);

      // Draft and active reply quote both survived.
      const inputA2 = pg.root.querySelector(".hub-room-page textarea") as any;
      expect(inputA2.value).toBe("Draft kept in A");
      expect(pg.root.querySelector(".hub-room-page .reply-bar")?.textContent).toBe(quoteTextA);
    } finally { restore(); }
  });

  it("revalidates before redisplay: holds parked DOM & reply quote hidden while pending, never flashes on 403 refusal", async () => {
    let gate: ReturnType<typeof deferred<any>> | null = null;
    const { pg, fx, openRoom, restore } = await mountHub("room-weekly", {
      intercept: async (url, init, orig) => {
        const path = new URL(url, "http://localhost").pathname;
        if (gate && path === "/hub/v1/rooms/room-weekly" && (!init?.method || init.method === "GET")) {
          const g0 = gate; gate = null;
          return g0.promise;
        }
        return orig(url, init);
      },
    });
    try {
      // Inject a unique private message + inline Hub image into Room A.
      fx.emit("message.added", {
        roomId: "room-weekly",
        message: {
          id: "secret-m1",
          roomId: "room-weekly",
          sequence: 999,
          at: Date.now(),
          author: { kind: "person", id: "alex", name: "Alex" },
          text: "SECRET-PARKED-PAYLOAD",
          mentions: [],
          files: [{ id: "img-1", name: "chart.png", size: 1024, mime: "image/png", url: "/hub/v1/rooms/room-weekly/files/img-1" }],
        },
      });
      await until(() => (pg.root.textContent || "").includes("SECRET-PARKED-PAYLOAD"));
      const listA = pg.root.querySelector(".hub-room-page .thread") as any;
      const imgBefore = listA.querySelector('img[src*="/hub/v1/rooms/room-weekly/files/img-1"]');
      expect(imgBefore).toBeTruthy();

      // Quote that secret message so we also verify the composer reply bar does not leak before revalidation.
      const secretNode = [...listA.querySelectorAll(".msg")].find((n: any) => (n.textContent || "").includes("SECRET-PARKED-PAYLOAD"));
      fire(secretNode.querySelector('[data-act="reply"]'), "click");
      await until(() => (pg.root.querySelector(".hub-room-page .reply-bar")?.textContent || "").includes("SECRET-PARKED-PAYLOAD"));

      // Park Room A by switching to Room B.
      await openRoom("room-report");

      // Hold Room A's revalidation GET before navigating back.
      const held = deferred<any>();
      gate = held;
      await openRoom("room-weekly", false);
      await settle(10);

      // While revalidation is in flight: NO parked thread DOM, NO secret text, NO leaked quote bar.
      expect(pg.root.querySelector(".hub-room-page .thread")).toBeNull();
      expect(pg.root.textContent || "").not.toContain("SECRET-PARKED-PAYLOAD");
      expect(pg.root.querySelector(".hub-room-page .reply-bar")).toBeNull();

      // Now server refuses access with 403 denied.
      held.resolve({ ok: false, status: 403, headers: { get: () => null }, json: async () => ({ code: "denied" }), text: async () => "" });
      await settle(20);

      // Still zero secret text, parked DOM wiped & image src stripped, store evicted from pool.
      expect(pg.root.querySelector(".hub-room-page .thread")).toBeNull();
      expect(pg.root.textContent || "").not.toContain("SECRET-PARKED-PAYLOAD");
      expect(listA.textContent).toBe("");
      expect(imgBefore.getAttribute("src")).toBeNull();
      expect(hubPanel.hubParkingStats().roomStores).toBe(1); // only room-report remains
    } finally { restore(); }
  });

  it("revoking a parked room via SSE room.changed { removed: true } immediately disposes its DOM, images, and store", async () => {
    const { pg, fx, openRoom, restore } = await mountHub("room-weekly");
    try {
      fx.emit("message.added", {
        roomId: "room-weekly",
        message: {
          id: "img-m1",
          roomId: "room-weekly",
          sequence: 500,
          at: Date.now(),
          author: { kind: "person", id: "alex", name: "Alex" },
          text: "REVOKED-WHILE-PARKED",
          mentions: [],
          files: [{ id: "img-2", name: "photo.png", size: 512, mime: "image/png", url: "/hub/v1/rooms/room-weekly/files/img-2" }],
        },
      });
      await until(() => (pg.root.textContent || "").includes("REVOKED-WHILE-PARKED"));
      const listA = pg.root.querySelector(".hub-room-page .thread") as any;
      const img = listA.querySelector('img[src*="/hub/v1/rooms/room-weekly/files/img-2"]');
      expect(img).toBeTruthy();

      await openRoom("room-report");
      expect(hubPanel.hubParkingStats().parkedThreads).toBe(2);
      expect(hubPanel.hubParkingStats().roomStores).toBe(2);

      // Revoke Room A while user is in Room B.
      fx.emit("room.changed", { roomId: "room-weekly", removed: true });
      await settle(10);

      expect(hubPanel.hubParkingStats().parkedThreads).toBe(1);
      expect(hubPanel.hubParkingStats().roomStores).toBe(1);
      expect(listA.textContent).toBe("");
      expect(img.getAttribute("src")).toBeNull();
    } finally { restore(); }
  });

  it("stale 200 OK from in-flight revalidation cannot resurrect a room removed via SSE while pending", async () => {
    let gate: ReturnType<typeof deferred<any>> | null = null;
    const { pg, fx, openRoom, restore } = await mountHub("room-weekly", {
      intercept: async (url, init, orig) => {
        const path = new URL(url, "http://localhost").pathname;
        if (gate && path === "/hub/v1/rooms/room-weekly" && (!init?.method || init.method === "GET")) {
          const g0 = gate; gate = null;
          const real = await orig(url, init);
          await g0.promise;
          return real;
        }
        return orig(url, init);
      },
    });
    try {
      await openRoom("room-report");
      const held = deferred<any>();
      gate = held;
      await openRoom("room-weekly", false);
      await settle(10);

      // SSE removes the room BEFORE the in-flight 200 OK returns.
      fx.emit("room.changed", { roomId: "room-weekly", removed: true });
      await settle(10);

      // Now release the stale 200 OK.
      held.resolve(true);
      await settle(20);

      expect(pg.root.querySelector(".hub-room-page .thread")).toBeNull();
      expect(pg.root.querySelectorAll(".hub-room-page .thread .msg")).toHaveLength(0);
    } finally { restore(); }
  });

  it("logout, cross-login, and CSRF rotation immediately dispose every parked store and DOM", async () => {
    const { pg, openRoom, restore } = await mountHub("room-weekly");
    try {
      const listA = pg.root.querySelector(".hub-room-page .thread") as any;
      await openRoom("room-report");
      expect(hubPanel.hubParkingStats().parkedThreads).toBe(2);
      expect(hubPanel.hubParkingStats().roomStores).toBe(2);

      // 1. CSRF rotation for same user wipes all parked state.
      hubPanel.setHubSessionForTests({ ok: true, signedIn: true, login: FIXTURE_ME.login, displayName: FIXTURE_ME.name, csrf: "csrf-rotated-2" });
      await settle(10);
      expect(listA.textContent).toBe("");
      // The mounted room re-mounts cleanly under the new CSRF; the old parked room-weekly is gone.
      expect(hubPanel.hubParkingStats().roomStores).toBeLessThanOrEqual(1);

      // Re-park two rooms under rotated CSRF, then cross-login as a different person.
      await openRoom("room-weekly");
      const listA2 = pg.root.querySelector(".hub-room-page .thread") as any;
      expect(listA2).not.toBe(listA);
      await openRoom("room-report");
      expect(hubPanel.hubParkingStats().parkedThreads).toBe(2);

      hubPanel.setHubSessionForTests({ ok: true, signedIn: true, login: "other-person", displayName: "Other", csrf: "csrf-other" });
      await settle(10);
      expect(listA2.textContent).toBe("");

      // 3. Logout wipes everything to zero.
      hubPanel.setHubSessionForTests(null);
      await settle(10);
      expect(hubPanel.hubParkingStats()).toEqual({
        parkedThreads: 0,
        mountedThreads: 0,
        directStores: 0,
        roomStores: 0,
        retainedNodes: 0,
      });
    } finally { restore(); }
  });

  it("bounds parked threads, stores, and retained DOM nodes across 100 desktop room switches", async () => {
    const { openRoom, restore } = await mountHub("room-weekly", { extraRooms: 16, msgsPerExtra: 12 });
    try {
      const ids = Array.from({ length: 16 }, (_, i) => `room-extra-${i + 1}`);
      for (let step = 0; step < 100; step++) {
        const id = ids[step % ids.length];
        await openRoom(id);
        const s = hubPanel.hubParkingStats();
        expect(s.parkedThreads).toBeLessThanOrEqual(hubPanel.HUB_THREAD_KEEP);
        expect(s.roomStores).toBeLessThanOrEqual(roomThread.HUB_ROOM_STORE_KEEP);
        expect(s.retainedNodes).toBeLessThanOrEqual(hubPanel.HUB_THREAD_KEEP_NODES);
      }
    } finally { restore(); }
  });

  it("caps parked threads and stores to 4 on narrow viewports", async () => {
    const narrow = await mountHub("room-weekly", { extraRooms: 8, msgsPerExtra: 4, matchNarrow: true });
    try {
      for (let i = 1; i <= 8; i++) {
        await narrow.openRoom(`room-extra-${i}`);
        const s = hubPanel.hubParkingStats();
        expect(s.parkedThreads).toBeLessThanOrEqual(hubPanel.HUB_THREAD_KEEP_NARROW);
        expect(s.roomStores).toBeLessThanOrEqual(roomThread.HUB_ROOM_STORE_KEEP_NARROW);
      }
    } finally { narrow.restore(); }
  });

  it("authoritative refreshRooms() omitting a parked room immediately evicts its parked store and DOM", async () => {
    const { pg, fx, openRoom, restore } = await mountHub("room-weekly");
    try {
      const listA = pg.root.querySelector(".hub-room-page .thread") as any;
      await openRoom("room-report");
      expect(hubPanel.hubParkingStats().parkedThreads).toBe(2);
      expect(hubPanel.hubParkingStats().roomStores).toBe(2);

      // Remove room-weekly from the server list without emitting SSE room.changed, then refreshRooms().
      const idx = fx.rooms.findIndex((r) => r.id === "room-weekly");
      if (idx >= 0) fx.rooms.splice(idx, 1);
      await hubPanel.refreshRooms();
      await settle(10);

      expect(hubPanel.hubParkingStats().parkedThreads).toBe(1);
      expect(hubPanel.hubParkingStats().roomStores).toBe(1);
      expect(listA.textContent).toBe("");
    } finally { restore(); }
  });

  it("trims live room rows to HUB_LIVE_HELD (200) at bottom / on park, while preserving scroll-up pagination", async () => {
    const allMsgs = Array.from({ length: 260 }, (_, i) => ({
      id: `m-${i + 1}`,
      roomId: "r-trim",
      sequence: i + 1,
      at: 1_700_000_000_000 + i * 1000,
      author: { kind: "person", id: "alex", name: "Alex" },
      text: `msg ${i + 1}`,
      mentions: [],
    }));
    const listeners: Record<string, (d: any) => void> = {};
    const fakeClient = {
      room: async () => ({
        ok: true,
        room: { id: "r-trim", kind: "group", name: "Trim Room", state: "active", archived: false },
        me: { id: "me", name: "Me", role: "member" },
        members: [{ kind: "person", id: "me", name: "Me", role: "member" }, { kind: "person", id: "alex", name: "Alex", role: "member" }],
        settings: {},
      }),
      roomMessages: async (_id: string, { before, limit = 50 }: { before?: string; limit?: number } = {}) => {
        if (!before) {
          const slice = allMsgs.slice(-limit);
          return { ok: true, messages: slice, more: allMsgs.length > slice.length };
        }
        const idx = allMsgs.findIndex((m) => m.id === before);
        const start = Math.max(0, idx - limit);
        return { ok: true, messages: idx > 0 ? allMsgs.slice(start, idx) : [], more: start > 0 };
      },
      subscribeRooms: (h: Record<string, (d: any) => void>) => { Object.assign(listeners, h); return () => {}; },
    };

    const s = roomThread.createRoomStore("r-trim", { client: fakeClient, meId: "me" });
    await until(() => s.loaded() && s.readyForDisplay());
    expect(s.raw()).toHaveLength(50);

    // Push 200 live messages while at bottom (readingUp = false): total would be 250 -> trimmed to 200 with more = true!
    for (let i = 1; i <= 200; i++) {
      listeners["message.added"]?.({
        roomId: "r-trim",
        message: {
          id: `live-${i}`,
          roomId: "r-trim",
          sequence: 260 + i,
          at: 1_700_001_000_000 + i * 1000,
          author: { kind: "person", id: "alex", name: "Alex" },
          text: `live ${i}`,
          mentions: [],
        },
      });
    }
    expect(s.raw()).toHaveLength(roomThread.HUB_LIVE_HELD);
    expect(s.raw()[0].id).toBe("live-1");
    expect(s.raw().at(-1).id).toBe("live-200");
    expect(s.more()).toBe(true);

    // Scroll up and fetch an older page: must NOT trim while reading up.
    allMsgs.push(...s.raw());
    const fetched = await s.older();
    expect(fetched).toBe(true);
    expect(s.raw().length).toBeGreaterThan(roomThread.HUB_LIVE_HELD);

    // Returning to bottom trims cleanly back to HUB_LIVE_HELD with more = true.
    s.setReadingUp(false);
    expect(s.raw()).toHaveLength(roomThread.HUB_LIVE_HELD);
    expect(s.more()).toBe(true);

    // Reading up again then parking also trims to HUB_LIVE_HELD.
    await s.older();
    expect(s.raw().length).toBeGreaterThan(roomThread.HUB_LIVE_HELD);
    s.park();
    expect(s.raw()).toHaveLength(roomThread.HUB_LIVE_HELD);
    expect(s.more()).toBe(true);
    s.stop();
  });

  it("createHubChatStore parks polling, trims settled rows to 200 (keeping open items), and revalidates before redisplay", async () => {
    vi.useFakeTimers();
    try {
      let readResult: any = {
        ok: true,
        room: { id: "d-1", exposureName: "Helper", features: [] },
        entries: Array.from({ length: 220 }, (_, i) => ({
          messageId: `e-${i + 1}`,
          sequence: i + 1,
          askedAt: 1_700_000_000_000 + i * 1000,
          question: `q ${i + 1}`,
          answer: i === 0 ? undefined : `a ${i + 1}`,
          receipt: { stage: i === 0 ? "queued" : "answered", at: 1_700_000_000_500 + i * 1000 },
        })),
      };
      let pendingRead: ReturnType<typeof deferred<any>> | null = null;
      let reads = 0;
      const fakeClient = {
        read: async () => {
          reads++;
          if (pendingRead) { const d = pendingRead; pendingRead = null; return d.promise; }
          return readResult;
        },
      };
      const evicted = vi.fn();
      const s = chatStoreMod.createHubChatStore({ id: "d-1", exposureName: "Helper" }, { client: fakeClient, timers: globalThis, doc: null, onEvict: evicted });
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(1);
      expect(s.readyForDisplay()).toBe(true);
      // 200 tail entries + 1 older unsettled entry (e-1) = 201!
      expect(s.entries()).toHaveLength(201);
      expect(s.entries()[0].messageId).toBe("e-1");

      // Parking pauses polling completely.
      s.park();
      expect(s.isParked()).toBe(true);
      await vi.advanceTimersByTimeAsync(chatStoreMod.POLL_MS * 3);
      expect(reads).toBe(1);

      // Resuming requires fresh revalidation before readyForDisplay() returns true.
      const heldRead = deferred<any>();
      pendingRead = heldRead;
      s.resume();
      expect(s.readyForDisplay()).toBe(false);
      expect(reads).toBe(2);

      // Revocation wipes entries immediately and invokes onEvict.
      heldRead.resolve({ ok: false, code: "revoked" });
      await vi.advanceTimersByTimeAsync(0);
      expect(s.readyForDisplay()).toBe(false);
      expect(s.closed()).toBe(true);
      expect(s.entries()).toHaveLength(0);
      expect(evicted).toHaveBeenCalledTimes(1);
      s.stop();
    } finally { vi.useRealTimers(); }
  });

  it("preserves pending outbox across A->B->A warm room switches and reconciles on completion", async () => {
    const sendGate = deferred<any>();
    let sentKey = "";
    const { pg, openRoom, restore } = await mountHub("room-weekly", {
      intercept: async (url, init, orig) => {
        const path = new URL(url, "http://localhost").pathname;
        if (init?.method === "POST" && path === "/hub/v1/rooms/room-weekly/messages") {
          const body = JSON.parse(String(init.body || "{}"));
          sentKey = body.idempotencyKey || "";
          return sendGate.promise;
        }
        return orig(url, init);
      },
    });
    try {
      const inputA = pg.root.querySelector(".hub-room-page textarea") as any;
      inputA.value = "Outbox survives switch";
      fire(inputA, "input");
      await settle(5);
      const sendBtn = pg.root.querySelector(".hub-room-page #sendBtn") as any;
      expect(sendBtn).toBeTruthy();
      fire(sendBtn, "click");
      await until(() => (pg.root.querySelector(".hub-room-page .thread .msg.out")?.textContent || "").includes("Outbox survives switch"));
      expect(pg.root.querySelector(".hub-room-page .thread .msg.out")?.textContent || "").toContain("Outbox survives switch");

      // Switch to Room B while POST is still in flight, then switch back to Room A.
      await openRoom("room-report");
      await openRoom("room-weekly");
      expect(pg.root.querySelector(".hub-room-page .thread .msg.out")?.textContent || "").toContain("Outbox survives switch");

      // Complete the send and verify reconciliation replaces the outgoing bubble.
      sendGate.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          message: {
            id: "ack-out-1",
            roomId: "room-weekly",
            sequence: 900,
            at: Date.now(),
            author: { kind: "person", id: FIXTURE_ME.id, name: FIXTURE_ME.name },
            text: "Outbox survives switch",
            mentions: [],
            idempotencyKey: sentKey,
          },
        }),
        text: async () => "",
      });
      await until(() => pg.root.querySelector(".hub-room-page .thread .msg.out") === null);
      expect(pg.root.textContent || "").toContain("Outbox survives switch");
    } finally { restore(); }
  });

  it("newly created room store is not readyForDisplay until its first authority check completes", async () => {
    const roomGate = deferred<any>();
    const msgsGate = deferred<any>();
    const fakeClient = {
      room: () => roomGate.promise,
      roomMessages: () => msgsGate.promise,
      subscribeRooms: () => () => {},
    };
    const s = roomThread.createRoomStore("r-new-auth", { client: fakeClient, meId: "me" });
    // Immediately on creation (before GET /rooms/:id answers): NOT readyForDisplay.
    expect(s.readyForDisplay()).toBe(false);

    // Even if messages resolve first while GET /rooms/:id is still pending: STILL NOT readyForDisplay.
    msgsGate.resolve({
      ok: true,
      messages: [{ id: "m1", roomId: "r-new-auth", sequence: 1, at: Date.now(), author: { kind: "person", id: "me", name: "Me" }, text: "hi", mentions: [] }],
      more: false,
    });
    await settle(5);
    expect(s.readyForDisplay()).toBe(false);

    // Once GET /rooms/:id resolves 200 OK: readyForDisplay becomes true.
    roomGate.resolve({
      ok: true,
      room: { id: "r-new-auth", kind: "group", name: "New Room", state: "active", archived: false },
      me: { id: "me", name: "Me", role: "member" },
      members: [{ kind: "person", id: "me", name: "Me", role: "member" }],
      settings: {},
    });
    await until(() => s.readyForDisplay());
    expect(s.readyForDisplay()).toBe(true);

    // If parked and resumed with a transient 500 error (not 200 OK): stays NOT readyForDisplay (coldFallback never applies after park).
    const retryGate = deferred<any>();
    fakeClient.room = () => retryGate.promise;
    s.park();
    expect(s.readyForDisplay()).toBe(false);
    s.resume();
    expect(s.readyForDisplay()).toBe(false);
    retryGate.resolve({ ok: false, status: 500, code: "failed" });
    await settle(5);
    expect(s.readyForDisplay()).toBe(false);

    // Even when Retry calls refresh() after parking (GET /rooms/:id -> 500 while GET /rooms/:id/messages -> 200 OK),
    // coldFallback must NOT activate because the room was previously parked (!everParked guard).
    fakeClient.room = async () => ({ ok: false, status: 500, code: "failed" });
    fakeClient.roomMessages = async () => ({
      ok: true,
      messages: [{ id: "m2", roomId: "r-new-auth", sequence: 2, at: Date.now(), author: { kind: "person", id: "me", name: "Me" }, text: "later", mentions: [] }],
      more: false,
    });
    await s.refresh();
    expect(s.readyForDisplay()).toBe(false);
    s.stop();
  });

  it("parked room revisited with GET /rooms/A 500 and refresh GET /rooms/A/messages 200 never attaches parked rows", async () => {
    let failRoomA = false;
    let msgGetsDuringFail = 0;
    const { pg, openRoom, restore } = await mountHub("room-weekly", {
      intercept: async (url, init, orig) => {
        const path = new URL(url, "http://localhost").pathname;
        if (failRoomA && path === "/hub/v1/rooms/room-weekly" && (!init?.method || init.method === "GET")) {
          return { ok: false, status: 500, headers: { get: () => null }, json: async () => ({ code: "failed" }), text: async () => "" };
        }
        if (failRoomA && path === "/hub/v1/rooms/room-weekly/messages" && (!init?.method || init.method === "GET")) {
          msgGetsDuringFail++;
          return orig(url, init);
        }
        return orig(url, init);
      },
    });
    try {
      // Open A, park A by opening B.
      expect(pg.root.querySelectorAll(".hub-room-page .thread .msg").length).toBeGreaterThan(0);
      await openRoom("room-report");

      // Return to A while GET /rooms/room-weekly returns 500 and GET /rooms/room-weekly/messages returns 200.
      failRoomA = true;
      await openRoom("room-weekly", false);
      await until(() => pg.root.querySelector(".hub-room-page .error-state button"));
      expect(pg.root.querySelector(".hub-room-page .thread")).toBeNull();

      // Click Retry (triggers store.refresh(): GET /rooms/room-weekly -> 500 + GET /rooms/room-weekly/messages -> 200 OK).
      const retryBtn = pg.root.querySelector(".hub-room-page .error-state button") as any;
      fire(retryBtn, "click");
      await until(() => msgGetsDuringFail >= 1);
      await settle(15);

      // Parked rows must STILL not attach!
      expect(msgGetsDuringFail).toBeGreaterThanOrEqual(1);
      expect(pg.root.querySelector(".hub-room-page .thread")).toBeNull();
    } finally { restore(); }
  });
});
