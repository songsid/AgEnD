import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";

const ROOM_UUID = "11111111-2222-4333-8444-555555555555";
const OTHER_UUID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

let clientMod: any, shellMod: any, routerMod: any, i18nMod: any, hubPanelMod: any, threadMod: any, favMod: any, teamsMod: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 250) => {
  for (let i = 0; i < n && !fn(); i++) await settle(5);
};

beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "", headers: { get: () => null } });
  routerMod = await import("/assets/app-nav.js");
  shellMod = await import("/assets/app-shell.js");
  i18nMod = await import("/assets/app-i18n.js");
  clientMod = await import("/ui/js/hub-client.js");
  favMod = await import("/ui/js/hub-room-favorites.js");
  threadMod = await import("/ui/js/hub-room-thread.js");
  teamsMod = await import("/ui/js/hub-teams.js");
  hubPanelMod = await import("/ui/js/panel-hub.js");
  pg.restore();
});

afterEach(async () => {
  for (const p of mounted.splice(0)) {
    await p.unmount();
    p.restore();
  }
  clientMod.setHubClient(null);
  hubPanelMod.resetHubSession();
  favMod.configureHubFavorites({}, null);
  i18nMod.setLang("en", { store: false });
});

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    signedIn: true,
    displayName: "Alex",
    login: "alex",
    person: { realm: "corp", objectId: "p-alex" },
    admin: false,
    csrf: "a".repeat(64),
    features: ["rooms-v1", "room-pins-v1", "person-prefs-v1", "teams-v1", "email-notifications-v1"],
    ...overrides,
  };
}

function makeRoomRow(roomId = ROOM_UUID, overrides: Record<string, unknown> = {}) {
  return {
    id: roomId,
    kind: "group",
    name: "Engineering",
    memberId: "corp/p-alex",
    people: 2,
    agents: 0,
    online: 1,
    unread: 1,
    lastAt: Date.UTC(2026, 11, 20, 5, 0),
    lastText: "Hello from bootstrap",
    lastAuthor: "Alex",
    ...overrides,
  };
}

function makeRoomDetail(roomId = ROOM_UUID, overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    room: { id: roomId, kind: "group", name: "Engineering", archived: false },
    me: { id: "corp/p-alex", role: "member" },
    members: [{ id: "corp/p-alex", kind: "person", name: "Alex", role: "member" }],
    settings: { allMention: true, historyForNew: true },
    ...overrides,
  };
}

function makeMessage(roomId = ROOM_UUID, id = "m1", text = "Hello from bootstrap", sequence = 1) {
  return {
    id,
    roomId,
    at: Date.UTC(2026, 11, 20, 5, 0) + sequence * 1000,
    sequence,
    author: { kind: "person", id: "corp/p-alex", name: "Alex" },
    text,
    mentions: [],
  };
}

function makeBootstrapBody(overrides: Record<string, unknown> = {}) {
  const session = makeSession((overrides.session as Record<string, unknown>) || {});
  return {
    session,
    prefs: { ok: true, favorites: [ROOM_UUID], revision: 3, initialized: true },
    rooms: { ok: true, rooms: [makeRoomRow()], hasRemovedChat: false, me: { canCreateRooms: true }, invitations: 0 },
    teams: { ok: true, teams: [{ id: "t1", name: "Core", members: ["corp/p-alex"], canManage: true }] },
    teamSettings: { ok: true, settings: { canCreate: true, canConfigure: false, creators: [], revision: 1 } },
    selectedRoom: {
      roomId: ROOM_UUID,
      detail: makeRoomDetail(),
      messages: { ok: true, messages: [makeMessage()], more: false },
      pins: { ok: true, pins: [{ messageId: "m1", pinnedAt: Date.UTC(2026, 11, 20, 5, 1) }] },
    },
    ...overrides,
    ...(overrides.session ? { session } : {}),
  };
}

function jsonResp(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  };
}

async function mountHub({
  path = `/ui/hub?room=${ROOM_UUID}`,
  storage = { agend_tour_done: "1" },
  handler,
  lang = "en",
}: {
  path?: string;
  storage?: Record<string, string>;
  handler: (method: string, url: string, body: unknown) => Promise<{ status?: number; body?: unknown }> | { status?: number; body?: unknown };
  lang?: string;
}) {
  const calls: Array<{ method: string; url: string; path: string; body: unknown }> = [];
  const sseListeners = new Map<string, Set<(d: any) => void>>();
  const c = clientMod.createHubWebClient({
    fetchImpl: async (url: string, init: any = {}) => {
      const method = init.method || "GET";
      const parsedBody = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, path: url.split("?")[0], body: parsedBody });
      const res = await handler(method, url, parsedBody);
      return jsonResp(res.body ?? {}, res.status ?? 200);
    },
  });
  c.subscribeRooms = (handlers: Record<string, (d: any) => void>) => {
    const added: Array<[string, (d: any) => void]> = [];
    for (const [k, fn] of Object.entries(handlers)) {
      if (typeof fn !== "function") continue;
      if (!sseListeners.has(k)) sseListeners.set(k, new Set());
      sseListeners.get(k)!.add(fn);
      added.push([k, fn]);
    }
    return () => {
      for (const [k, fn] of added) sseListeners.get(k)?.delete(fn);
    };
  };
  const emitSse = (name: string, data?: unknown) => {
    for (const fn of [...(sseListeners.get(name) || [])]) fn(data);
  };
  clientMod.setHubClient(c);
  hubPanelMod.resetHubSession();
  favMod.configureHubFavorites({}, null);
  i18nMod.setLang(lang, { store: false });
  const pg = page({ url: `http://127.0.0.1:19280${path}`, storage });
  pg.document.body.setAttribute("data-hub", "hub");
  pg.document.body.setAttribute("data-hub-name", "Team Hub");
  mounted.push(pg);
  routerMod.startRouter(pg.window);
  await pg.mount(h(hubPanelMod.HubWorkspace, null,
    h(shellMod.Shell, { panels: new Map([["hub", { Component: hubPanelMod.HubPanel }]]), onNewInstance() {} })));
  return { pg, calls, client: c, emitSse };
}

describe("M-4849 W2-8 client bootstrap consumption", () => {
  it("hydrates /ui/hub?room=<uuid> from a single GET /hub/v1/bootstrap with zero redundant startup GETs and preserves explicit POST /read", async () => {
    const { pg, calls } = await mountHub({
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status: 200, body: makeBootstrapBody() };
        if (method === "POST" && url === `/hub/v1/rooms/${ROOM_UUID}/read`) return { status: 200, body: { ok: true } };
        if (method === "PATCH" && url === "/hub/v1/me/email") return { status: 200, body: { ok: true } };
        return { status: 200, body: {} };
      },
    });
    await until(() => pg.root.textContent?.includes("Hello from bootstrap") && calls.some(c => c.method === "POST" && c.path === `/hub/v1/rooms/${ROOM_UUID}/read`));
    await settle(15);

    const gets = calls.filter(c => c.method === "GET");
    expect(gets.map(c => c.url)).toEqual([`/hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`]);
    expect(calls.some(c => c.method === "POST" && c.path === `/hub/v1/rooms/${ROOM_UUID}/read`)).toBe(true);
    expect(favMod.favoritesStore.get().ids).toEqual([ROOM_UUID]);
    expect(pg.root.textContent).toContain("Hello from bootstrap");
  });

  it("skips unchanged email language PATCH on reload, sends once on first boot, always sends on explicit setLang, retries after failure, and scopes per login", async () => {
    // 1. First boot as alex with failing PATCH -> does not persist synced marker
    let patchFail = true;
    const storage: Record<string, string> = { agend_tour_done: "1" };
    const first = await mountHub({
      storage,
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status: 200, body: makeBootstrapBody() };
        if (method === "PATCH" && url === "/hub/v1/me/email") return patchFail ? { status: 500, body: { code: "failed" } } : { status: 200, body: { ok: true } };
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => first.calls.some(c => c.method === "PATCH" && c.path === "/hub/v1/me/email"));
    await settle(10);
    expect(g.localStorage.getItem("agend_hub_email_lang.alex")).toBeNull();
    await first.pg.unmount(); mounted.splice(0); first.pg.restore();

    // 2. Reload with PATCH succeeding -> sends once and persists marker
    patchFail = false;
    const second = await mountHub({
      storage,
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status: 200, body: makeBootstrapBody() };
        if (method === "PATCH" && url === "/hub/v1/me/email") return { status: 200, body: { ok: true } };
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => g.localStorage.getItem("agend_hub_email_lang.alex") === "en");
    expect(second.calls.filter(c => c.method === "PATCH" && c.path === "/hub/v1/me/email")).toHaveLength(1);
    const saved = { agend_tour_done: "1", "agend_hub_email_lang.alex": g.localStorage.getItem("agend_hub_email_lang.alex")! };
    await second.pg.unmount(); mounted.splice(0); second.pg.restore();

    // 3. Reload as alex with same lang -> 0 PATCH calls; explicit setLang -> always sends PATCH
    const third = await mountHub({
      storage: saved,
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status: 200, body: makeBootstrapBody() };
        if (method === "PATCH" && url === "/hub/v1/me/email") return { status: 200, body: { ok: true } };
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => third.pg.root.textContent?.includes("Hello from bootstrap"));
    await settle(15);
    expect(third.calls.filter(c => c.method === "PATCH" && c.path === "/hub/v1/me/email")).toHaveLength(0);
    i18nMod.setLang("zh-TW", { store: false });
    await until(() => g.localStorage.getItem("agend_hub_email_lang.alex") === "zh-TW");
    expect(third.calls.filter(c => c.method === "PATCH" && c.path === "/hub/v1/me/email").map(c => c.body)).toEqual([{ lang: "zh-TW" }]);
    const savedTw = { agend_tour_done: "1", "agend_hub_email_lang.alex": g.localStorage.getItem("agend_hub_email_lang.alex")! };
    expect(savedTw["agend_hub_email_lang.alex"]).toBe("zh-TW");
    await third.pg.unmount(); mounted.splice(0); third.pg.restore();

    // 4. Different login (blake) on same browser -> still syncs PATCH despite alex's stored marker
    const fourth = await mountHub({
      storage: savedTw,
      lang: "zh-TW",
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          return { status: 200, body: makeBootstrapBody({ session: { login: "blake", displayName: "Blake", csrf: "b".repeat(64) } }) };
        }
        if (method === "PATCH" && url === "/hub/v1/me/email") return { status: 200, body: { ok: true } };
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => fourth.calls.some(c => c.method === "PATCH" && c.path === "/hub/v1/me/email"));
    expect(fourth.calls.filter(c => c.method === "PATCH" && c.path === "/hub/v1/me/email").map(c => c.body)).toEqual([{ lang: "zh-TW" }]);
  });

  it.each([
    { label: "404", status: 404, body: { code: "not-found" } },
    { label: "405", status: 405, body: { code: "method-not-allowed" } },
    { label: "501", status: 501, body: { code: "not-implemented" } },
    { label: "legacy empty 200 {}", status: 200, body: {} },
  ])("falls back to GET /hub/v1/session when /hub/v1/bootstrap returns $label", async ({ status, body }) => {
    const { pg, calls } = await mountHub({
      path: "/ui/hub",
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status, body };
        if (method === "GET" && url === "/hub/v1/session") return { status: 200, body: makeSession({ features: [] }) };
        if (method === "GET" && url.startsWith("/hub/v1/rooms")) return { status: 200, body: { rooms: [] } };
        return { status: 200, body: {} };
      },
    });
    await until(() => pg.root.querySelector("#sidebar .hub-side-rooms .side-new"));
    expect(calls.some(c => c.method === "GET" && c.path === "/hub/v1/bootstrap")).toBe(true);
    expect(calls.some(c => c.method === "GET" && c.path === "/hub/v1/session")).toBe(true);
  });

  it.each([
    { label: "401", status: 401, body: { code: "unauthenticated" } },
    { label: "403", status: 403, body: { code: "denied" } },
    { label: "429", status: 429, body: { code: "rate-limited" } },
    { label: "500", status: 500, body: { code: "failed" } },
  ])("never falls back to GET /hub/v1/session when /hub/v1/bootstrap fails with $label", async ({ status, body }) => {
    const { pg, calls } = await mountHub({
      path: "/ui/hub",
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status, body };
        return { status: 200, body: {} };
      },
    });
    await until(() => pg.root.querySelector(".p-hub-signin"));
    await settle(10);
    expect(calls.filter(c => c.method === "GET" && c.path === "/hub/v1/bootstrap")).toHaveLength(1);
    expect(calls.some(c => c.path === "/hub/v1/session")).toBe(false);
  });

  it("discards an in-flight bootstrap response if sign-out or another session arrives mid-flight", async () => {
    let releaseBootstrap!: (v: { status: number; body: unknown }) => void;
    const bootstrapHeld = new Promise<{ status: number; body: unknown }>((resolve) => { releaseBootstrap = resolve; });
    let bootstrapStarted!: () => void;
    const started = new Promise<void>((resolve) => { bootstrapStarted = resolve; });

    const { pg, client } = await mountHub({
      handler: async (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          bootstrapStarted();
          return bootstrapHeld;
        }
        if (method === "DELETE" && url === "/hub/v1/session") return { status: 200, body: { ok: true } };
        return { status: 200, body: { ok: true } };
      },
    });
    await started;
    // Sign out mid-flight (bumps client generation + panel sessionGen)
    await client.signOut();
    hubPanelMod.setHubSessionForTests(null);
    releaseBootstrap({
      status: 200,
      body: makeBootstrapBody({ session: { login: "alice", displayName: "Alice", admin: true, csrf: "z".repeat(64) } }),
    });
    await settle(25);
    expect(client.hubAdmin()).toBe(false);
    expect(client.roomsLive()).toBe(false);
    expect(client.teamsLive()).toBe(false);
    expect(pg.root.querySelector(".p-hub-signin")).toBeTruthy();
    expect(pg.root.textContent).not.toContain("Hello from bootstrap");
  });

  it("omits non-UUID ?room= and non-chat views from /hub/v1/bootstrap query string", async () => {
    const first = await mountHub({
      path: "/ui/hub?room=room-weekly",
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status: 200, body: makeBootstrapBody({ selectedRoom: undefined }) };
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => first.calls.some(c => c.path === "/hub/v1/bootstrap"));
    expect(first.calls.find(c => c.path === "/hub/v1/bootstrap")?.url).toBe("/hub/v1/bootstrap");
    await first.pg.unmount(); mounted.splice(0); first.pg.restore();

    const second = await mountHub({
      path: `/ui/hub?view=settings&room=${ROOM_UUID}`,
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status: 200, body: makeBootstrapBody({ selectedRoom: undefined }) };
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => second.calls.some(c => c.path === "/hub/v1/bootstrap"));
    expect(second.calls.find(c => c.path === "/hub/v1/bootstrap")?.url).toBe("/hub/v1/bootstrap");
  });

  it("falls back per-section when pins or messages are shed (413/429), and reconciles live SSE messages during message fallback", async () => {
    let releaseMsgs!: (v: { status: number; body: unknown }) => void;
    const msgsHeld = new Promise<{ status: number; body: unknown }>((resolve) => { releaseMsgs = resolve; });
    let msgsStarted!: () => void;
    const started = new Promise<void>((resolve) => { msgsStarted = resolve; });

    const { pg, calls, emitSse } = await mountHub({
      handler: async (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          return {
            status: 200,
            body: makeBootstrapBody({
              selectedRoom: {
                roomId: ROOM_UUID,
                detail: makeRoomDetail(),
                messages: { ok: false, status: 413, code: "size-limit" },
                pins: { ok: false, status: 429, code: "backpressure" },
              },
            }),
          };
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/messages?limit=50`) {
          msgsStarted();
          return msgsHeld;
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/pins`) {
          return { status: 200, body: { ok: true, pins: [{ messageId: "m1", pinnedAt: 1 }] } };
        }
        return { status: 200, body: { ok: true } };
      },
    });
    await started;
    // Live SSE message arrives while fallback roomMessages GET is in flight
    emitSse("message.added", { roomId: ROOM_UUID, message: makeMessage(ROOM_UUID, "m2", "Live during fallback", 2) });
    releaseMsgs({ status: 200, body: { ok: true, messages: [makeMessage(ROOM_UUID, "m1", "From fallback page", 1)], more: false } });

    await until(() => pg.root.textContent?.includes("From fallback page") && pg.root.textContent?.includes("Live during fallback"));
    await settle(15);

    const gets = calls.filter(c => c.method === "GET").map(c => c.url);
    expect(gets).toContain(`/hub/v1/rooms/${ROOM_UUID}/messages?limit=50`);
    expect(gets).toContain(`/hub/v1/rooms/${ROOM_UUID}/pins`);
    // Room detail was hydrated from bootstrap -> zero GET /hub/v1/rooms/<uuid>
    expect(gets).not.toContain(`/hub/v1/rooms/${ROOM_UUID}`);
  });

  it("handles closed direct room 403 revoked messages and non-member 403 detail without extra GETs", async () => {
    const closedDirect = await mountHub({
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          return {
            status: 200,
            body: makeBootstrapBody({
              rooms: { ok: true, rooms: [makeRoomRow(ROOM_UUID, { kind: "direct", archived: true })], me: {} },
              selectedRoom: {
                roomId: ROOM_UUID,
                detail: makeRoomDetail(ROOM_UUID, { room: { id: ROOM_UUID, kind: "direct", name: "Old chat", state: "closed", archived: true } }),
                messages: { ok: false, status: 403, code: "revoked" },
                pins: { ok: false, status: 403, code: "revoked" },
              },
            }),
          };
        }
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => closedDirect.calls.some(c => c.path === "/hub/v1/bootstrap"));
    await settle(20);
    expect(closedDirect.calls.filter(c => c.method === "GET").map(c => c.path)).toEqual(["/hub/v1/bootstrap"]);
    await closedDirect.pg.unmount(); mounted.splice(0); closedDirect.pg.restore();

    // Direct createRoomStore with non-member 403 detail makes zero extra GETs
    const roomSpy = vi.fn();
    const msgsSpy = vi.fn();
    const pinsSpy = vi.fn();
    const store = threadMod.createRoomStore(ROOM_UUID, {
      client: { room: roomSpy, roomMessages: msgsSpy, roomPins: pinsSpy },
      pinsOn: true,
      initialSeed: {
        roomId: ROOM_UUID,
        detail: { ok: false, status: 403, code: "not-member" },
      },
    });
    await settle(10);
    expect(store.readError()).toBe("not-member");
    expect(roomSpy).not.toHaveBeenCalled();
    expect(msgsSpy).not.toHaveBeenCalled();
    expect(pinsSpy).not.toHaveBeenCalled();
    store.stop();
  });

  it("handles prefs.initialized: false migration without GET /hub/v1/me/prefs, and falls back when rooms/teams/teamSettings are shed", async () => {
    const { pg, calls } = await mountHub({
      path: "/ui/hub?view=teams",
      storage: { agend_tour_done: "1", "agend_hub_favorites.alex": JSON.stringify([OTHER_UUID]) },
      handler: (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          return {
            status: 200,
            body: makeBootstrapBody({
              prefs: { ok: true, favorites: [], revision: 0, initialized: false },
              rooms: { ok: false, status: 413, code: "size-limit" },
              teams: { ok: true, teams: [{ id: "t1", name: "Platform", members: ["corp/p-alex"], canManage: true }] },
              teamSettings: { ok: false, status: 429, code: "backpressure" },
              selectedRoom: undefined,
            }),
          };
        }
        if (method === "PUT" && url === "/hub/v1/me/prefs") {
          return { status: 200, body: { ok: true, favorites: [OTHER_UUID], revision: 1, initialized: true } };
        }
        if (method === "GET" && url.startsWith("/hub/v1/rooms")) {
          return { status: 200, body: { rooms: [makeRoomRow()], me: {} } };
        }
        if (method === "GET" && url === "/hub/v1/teams/settings") {
          return { status: 200, body: { ok: true, settings: { canCreate: true, canConfigure: false, creators: [], revision: 1 } } };
        }
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => calls.some(c => c.method === "PUT" && c.path === "/hub/v1/me/prefs")
      && calls.some(c => c.method === "GET" && c.path === "/hub/v1/rooms")
      && calls.some(c => c.method === "GET" && c.path === "/hub/v1/teams/settings"));
    await settle(15);

    const gets = calls.filter(c => c.method === "GET").map(c => c.path);
    expect(gets).not.toContain("/hub/v1/me/prefs");
    expect(gets).not.toContain("/hub/v1/teams");
    expect(gets).toContain("/hub/v1/rooms");
    expect(gets).toContain("/hub/v1/teams/settings");
    const put = calls.find(c => c.method === "PUT" && c.path === "/hub/v1/me/prefs");
    expect(put?.body).toEqual({ favorites: [OTHER_UUID], onlyIfUnset: true });
    expect(favMod.favoritesStore.get().ids).toEqual([OTHER_UUID]);
    expect(pg.root).toBeTruthy();
  });

  it("HubMyTeamsEntry never fetches teamSettings even when teams falls back", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    const teamsSpy = vi.fn(async () => ({ ok: true, teams: [{ id: "t1", name: "Alpha", members: [] }] }));
    const settingsSpy = vi.fn(async () => ({ ok: true, settings: { canCreate: true } }));
    await pg.mount(h(teamsMod.HubMyTeamsEntry, {
      client: { teams: teamsSpy, teamSettings: settingsSpy },
      person: { realm: "corp", objectId: "p-alex" },
      active: false,
      takeInitialSeed: () => ({ teams: { ok: false, status: 429, code: "backpressure" } }),
    }));
    await until(() => teamsSpy.mock.calls.length > 0);
    await settle(10);
    expect(teamsSpy).toHaveBeenCalledTimes(1);
    expect(settingsSpy).not.toHaveBeenCalled();
  });

  it("invalidates selectedRoom seed if a live SSE event for that room arrives before HubRoomPage mounts", async () => {
    let releaseRooms!: (v: { status: number; body: unknown }) => void;
    const roomsHeld = new Promise<{ status: number; body: unknown }>((resolve) => { releaseRooms = resolve; });
    let roomsStarted!: () => void;
    const started = new Promise<void>((resolve) => { roomsStarted = resolve; });

    const { pg, calls, emitSse } = await mountHub({
      handler: async (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          // Rooms is shed so HubRoomPage waits for fallback GET /hub/v1/rooms while SSE is already subscribed!
          return { status: 200, body: makeBootstrapBody({ rooms: { ok: false, status: 413, code: "size-limit" } }) };
        }
        if (method === "GET" && url === "/hub/v1/session") return jsonResp(makeSession());
        if (method === "GET" && url.startsWith("/hub/v1/rooms?v=2")) {
          roomsStarted();
          return roomsHeld;
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}`) return { status: 200, body: makeRoomDetail() };
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/messages?limit=50`) {
          return { status: 200, body: { ok: true, messages: [makeMessage(ROOM_UUID, "m99", "Fresh after SSE invalidation", 99)], more: false } };
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/pins`) return { status: 200, body: { ok: true, pins: [] } };
        return { status: 200, body: { ok: true } };
      },
    });
    await started;
    // Live SSE event arrives for ROOM_UUID before HubRoomPage mounts
    emitSse("message.added", { roomId: ROOM_UUID, message: makeMessage(ROOM_UUID, "m99", "Fresh after SSE invalidation", 99) });
    releaseRooms({ status: 200, body: { ok: true, rooms: [makeRoomRow()], me: {} } });

    await until(() => pg.root.textContent?.includes("Fresh after SSE invalidation"));
    const gets = calls.filter(c => c.method === "GET").map(c => c.url);
    expect(gets).toContain(`/hub/v1/rooms/${ROOM_UUID}`);
    expect(gets).toContain(`/hub/v1/rooms/${ROOM_UUID}/messages?limit=50`);
  });

  it("normalizes legacy rooms in client.bootstrap() and clears all session flags on upload() 401", async () => {
    const c = clientMod.createHubWebClient({
      fetchImpl: async (url: string) => {
        if (url === "/hub/v1/bootstrap") {
          return jsonResp({
            session: makeSession({ admin: true, features: ["teams-v1", "preview-shares-v1", "room-owner-requests-v1", "room-agent-discovery-v1"] }),
            rooms: { ok: true, rooms: [{ id: "leg-1", exposureName: "Legacy Agent", ownerName: "Owner", unread: 0, lastAt: 1000 }] },
          });
        }
        if (url.endsWith("/files")) return jsonResp({ code: "unauthenticated" }, 401);
        return jsonResp({});
      },
    });
    const out = await c.bootstrap();
    expect(out.ok).toBe(true);
    expect(out.rooms.rooms[0]).toMatchObject({ id: "leg-1", kind: "direct", name: "Legacy Agent" });
    expect(c.hubAdmin()).toBe(true);
    expect(c.teamsLive()).toBe(true);
    expect(c.previewSharesOffered()).toBe(true);
    expect(c.ownerRequestsLive()).toBe(true);
    expect(c.roomDiscoveryLive()).toBe(true);

    const up = await c.upload("leg-1", new Blob(["hi"]));
    expect(up.ok).toBe(false);
    expect(up.status).toBe(401);
    expect(c.hubAdmin()).toBe(false);
    expect(c.teamsLive()).toBe(false);
    expect(c.previewSharesOffered()).toBe(false);
    expect(c.ownerRequestsLive()).toBe(false);
    expect(c.roomDiscoveryLive()).toBe(false);
  });

  it("client.bootstrap() retires without applying Alice's flags/CSRF if generation changes right as call() settles", async () => {
    // Exercise the exact microtask window between call("GET", "/hub/v1/bootstrap") settling and bootstrap() resuming:
    // if another sign-out/sign-in bumps generation right after call() resolves, bootstrap()'s `mine !== generation`
    // guard must return retired() and never overwrite flags or CSRF with Alice's stale payload.
    for (const ticks of [0, 1, 2, 3, 4]) {
      let resolveJson!: (v: unknown) => void;
      const jsonPromise = new Promise((resolve) => { resolveJson = resolve; });
      const c = clientMod.createHubWebClient({
        fetchImpl: async (url: string, init: any = {}) => {
          const method = init.method || "GET";
          if (method === "GET" && url === "/hub/v1/bootstrap") {
            return { ok: true, status: 200, json: () => jsonPromise, headers: { get: () => null } };
          }
          if (method === "POST" && url === "/hub/v1/session") {
            return jsonResp(makeSession({ login: "bob", displayName: "Bob", admin: false, csrf: "b".repeat(64), features: [] }));
          }
          return jsonResp({ ok: true });
        },
      });
      const bootP = c.bootstrap();
      // Schedule Bob's signIn at `ticks` microtasks after Alice's json() settles.
      let chain = jsonPromise.then(() => {});
      for (let i = 0; i < ticks; i++) chain = chain.then(() => {});
      const signInP = chain.then(() => c.signIn("bob", "pw"));
      resolveJson({
        session: makeSession({
          login: "alice", displayName: "Alice", admin: true, csrf: "a".repeat(64),
          features: ["rooms-v1", "teams-v1", "preview-shares-v1", "room-owner-requests-v1", "room-agent-discovery-v1"],
        }),
      });
      const [bootOut, signInOut] = await Promise.all([bootP, signInP]);
      expect(signInOut.ok).toBe(true);
      // If Bob signed in before bootstrap() applied state, bootOut must be retired; either way, Bob's non-admin
      // flags and CSRF must NEVER be overwritten by Alice's admin flags or CSRF.
      if (ticks <= 3) expect(bootOut).toEqual({ ok: false, status: 401, code: "unauthenticated" });
      expect(c.hubAdmin()).toBe(false);
      expect(c.roomsLive()).toBe(false);
      expect(c.teamsLive()).toBe(false);
      expect(c.previewSharesOffered()).toBe(false);
      expect(c.previewShareScope()).toBe("b".repeat(64));
    }
  });

  it("fences in-flight readSession() via sessionGen when another account signs in without aborting the client fetch", async () => {
    // 1. Bootstrap path: Alice's bootstrap is in flight, Bob becomes the active session via setSession (no client.signOut).
    let releaseAlice!: (v: { status: number; body: unknown }) => void;
    const aliceHeld = new Promise<{ status: number; body: unknown }>((resolve) => { releaseAlice = resolve; });
    let aliceStarted!: () => void;
    const started = new Promise<void>((resolve) => { aliceStarted = resolve; });

    const bobSession = makeSession({ login: "bob", displayName: "Bob", person: { realm: "corp", objectId: "p-bob" }, csrf: "b".repeat(64), admin: false });
    const first = await mountHub({
      handler: async (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          aliceStarted();
          return aliceHeld;
        }
        if (method === "GET" && url === "/hub/v1/session") return jsonResp(makeSession());
        if (method === "GET" && url.startsWith("/hub/v1/rooms?v=2")) {
          return { status: 200, body: { ok: true, rooms: [makeRoomRow(ROOM_UUID, { name: "Bob Room", lastText: "Bob latest" })], me: {} } };
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}`) {
          return { status: 200, body: makeRoomDetail(ROOM_UUID, { room: { id: ROOM_UUID, kind: "group", name: "Bob Room", archived: false }, me: { id: "corp/p-bob", role: "member" } }) };
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/messages?limit=50`) {
          return { status: 200, body: { ok: true, messages: [makeMessage(ROOM_UUID, "mb1", "Bob live message", 1)], more: false } };
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/pins`) return { status: 200, body: { ok: true, pins: [] } };
        if (method === "GET" && url === "/hub/v1/me/prefs") return { status: 200, body: { ok: true, favorites: [], revision: 1, initialized: true } };
        if (method === "GET" && url === "/hub/v1/teams") return { status: 200, body: { ok: true, teams: [] } };
        return { status: 200, body: { ok: true } };
      },
    });
    await started;
    // Switch to Bob mid-flight without calling client.signOut() so the client fetch resolves ok=true
    first.client.roomsLive = () => true;
    first.client.roomList = async () => ({ ok: true, rooms: [makeRoomRow(ROOM_UUID, { name: "Bob Room", lastText: "Bob latest" })], me: {} });
    hubPanelMod.setHubSessionForTests(bobSession);
    await until(() => first.pg.root.textContent?.includes("Bob live message"));
    // Now Alice's late bootstrap resolves with ok=true and Alice's secret room
    releaseAlice({
      status: 200,
      body: makeBootstrapBody({
        session: { login: "alice", displayName: "Alice", admin: true, csrf: "a".repeat(64) },
        prefs: { ok: true, favorites: [OTHER_UUID], revision: 9, initialized: true },
        rooms: { ok: true, rooms: [makeRoomRow(ROOM_UUID, { name: "Alice Room", lastText: "Alice secret" })], me: {} },
        selectedRoom: {
          roomId: ROOM_UUID,
          detail: makeRoomDetail(ROOM_UUID, { room: { id: ROOM_UUID, kind: "group", name: "Alice Room", archived: false } }),
          messages: { ok: true, messages: [makeMessage(ROOM_UUID, "ma1", "Alice secret message", 1)], more: false },
          pins: { ok: true, pins: [] },
        },
      }),
    });
    await settle(25);
    expect(first.pg.root.textContent).toContain("Bob live message");
    expect(first.pg.root.textContent).not.toContain("Alice secret message");
    expect(favMod.favoritesStore.get().ids).toEqual([]);
    await first.pg.unmount(); mounted.splice(0); first.pg.restore();

    // 2. Fallback /hub/v1/session path: bootstrap returns 404, session() is in flight, Bob signs in before session() resolves.
    let releaseSession!: (v: { status: number; body: unknown }) => void;
    const sessionHeld = new Promise<{ status: number; body: unknown }>((resolve) => { releaseSession = resolve; });
    let sessionStarted!: () => void;
    const sStarted = new Promise<void>((resolve) => { sessionStarted = resolve; });

    const second = await mountHub({
      path: "/ui/hub",
      handler: async (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) return { status: 404, body: { code: "not-found" } };
        if (method === "GET" && url === "/hub/v1/session") { sessionStarted(); return sessionHeld; }
        if (method === "GET" && url.startsWith("/hub/v1/rooms")) return { status: 200, body: { ok: true, rooms: [], me: {} } };
        if (method === "GET" && url === "/hub/v1/me/prefs") return { status: 200, body: { ok: true, favorites: [], revision: 1, initialized: true } };
        if (method === "GET" && url === "/hub/v1/teams") return { status: 200, body: { ok: true, teams: [] } };
        return { status: 200, body: { ok: true } };
      },
    });
    await sStarted;
    hubPanelMod.setHubSessionForTests(bobSession);
    await until(() => second.pg.root.textContent?.includes("Bob"));
    releaseSession({ status: 200, body: makeSession({ login: "alice", displayName: "Alice", admin: true, csrf: "a".repeat(64) }) });
    await settle(25);
    expect(second.pg.root.textContent).toContain("Bob");
    expect(second.pg.root.textContent).not.toContain("Alice");
  });

  it("clears and rejects any captured bootstrapSeed when the session changes to another account before consumption", async () => {
    let releaseAliceRooms!: (v: { status: number; body: unknown }) => void;
    const aliceRoomsHeld = new Promise<{ status: number; body: unknown }>((resolve) => { releaseAliceRooms = resolve; });
    let roomsAttempt = 0;

    const { pg, calls } = await mountHub({
      handler: async (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          // Rooms shed (413) so selectedRoom stays captured in bootstrapSeed before HubRoomPage mounts
          return {
            status: 200,
            body: makeBootstrapBody({
              session: { login: "alice", displayName: "Alice", csrf: "a".repeat(64) },
              rooms: { ok: false, status: 413, code: "size-limit" },
              teams: { ok: true, teams: [{ id: "ta", name: "Alice Team", members: [] }] },
              selectedRoom: {
                roomId: ROOM_UUID,
                detail: makeRoomDetail(ROOM_UUID, { room: { id: ROOM_UUID, kind: "group", name: "Alice Room", archived: false } }),
                messages: { ok: true, messages: [makeMessage(ROOM_UUID, "ma1", "Alice captured secret", 1)], more: false },
                pins: { ok: true, pins: [] },
              },
            }),
          };
        }
        if (method === "GET" && url === "/hub/v1/session") return jsonResp(makeSession());
        if (method === "GET" && url.startsWith("/hub/v1/rooms?v=2")) {
          roomsAttempt++;
          if (roomsAttempt === 1) return aliceRoomsHeld;
          return { status: 200, body: { ok: true, rooms: [makeRoomRow(ROOM_UUID, { name: "Bob Room" })], me: {} } };
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}`) {
          return { status: 200, body: makeRoomDetail(ROOM_UUID, { room: { id: ROOM_UUID, kind: "group", name: "Bob Room", archived: false }, me: { id: "corp/p-bob", role: "member" } }) };
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/messages?limit=50`) {
          return { status: 200, body: { ok: true, messages: [makeMessage(ROOM_UUID, "mb1", "Bob fresh fetch", 1)], more: false } };
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/pins`) return { status: 200, body: { ok: true, pins: [] } };
        if (method === "GET" && url === "/hub/v1/me/prefs") return { status: 200, body: { ok: true, favorites: [], revision: 1, initialized: true } };
        if (method === "GET" && url === "/hub/v1/teams") return { status: 200, body: { ok: true, teams: [{ id: "tb", name: "Bob Team", members: [] }] } };
        return { status: 200, body: { ok: true } };
      },
    });
    await until(() => roomsAttempt === 1);
    // Switch session to Bob while Alice's captured selectedRoom seed has not been consumed yet
    hubPanelMod.setHubSessionForTests(makeSession({ login: "bob", displayName: "Bob", person: { realm: "corp", objectId: "p-bob" }, csrf: "b".repeat(64) }));
    releaseAliceRooms({ status: 200, body: { ok: true, rooms: [makeRoomRow(ROOM_UUID, { name: "Alice Room" })], me: {} } });

    await until(() => pg.root.textContent?.includes("Bob fresh fetch"));
    await settle(15);
    const gets = calls.filter(c => c.method === "GET").map(c => c.url);
    expect(gets).toContain(`/hub/v1/rooms/${ROOM_UUID}`);
    expect(gets).toContain(`/hub/v1/rooms/${ROOM_UUID}/messages?limit=50`);
    expect(gets).toContain(`/hub/v1/rooms/${ROOM_UUID}/pins`);
    expect(pg.root.textContent).toContain("Bob fresh fetch");
    expect(pg.root.textContent).not.toContain("Alice captured secret");
  });

  it("rejects a captured bootstrapSeed if hubClient() is swapped before HubRoomPage or HubMyTeamsEntry consumes it", async () => {
    let releaseRooms!: (v: { status: number; body: unknown }) => void;
    const roomsHeld = new Promise<{ status: number; body: unknown }>((resolve) => { releaseRooms = resolve; });
    let roomsStarted!: () => void;
    const started = new Promise<void>((resolve) => { roomsStarted = resolve; });

    const { pg } = await mountHub({
      handler: async (method, url) => {
        if (method === "GET" && url.startsWith("/hub/v1/bootstrap")) {
          // Rooms shed (413) so selectedRoom stays captured in bootstrapSeed bound to clientA
          return {
            status: 200,
            body: makeBootstrapBody({
              rooms: { ok: false, status: 413, code: "size-limit" },
              selectedRoom: {
                roomId: ROOM_UUID,
                detail: makeRoomDetail(ROOM_UUID, { room: { id: ROOM_UUID, kind: "group", name: "ClientA Room", archived: false } }),
                messages: { ok: true, messages: [makeMessage(ROOM_UUID, "ma1", "ClientA secret", 1)], more: false },
                pins: { ok: true, pins: [] },
              },
            }),
          };
        }
        if (method === "GET" && url === "/hub/v1/session") return jsonResp(makeSession());
        if (method === "GET" && url.startsWith("/hub/v1/rooms?v=2")) {
          roomsStarted();
          return roomsHeld;
        }
        return { status: 200, body: { ok: true } };
      },
    });
    await started;

    // Swap hubClient() to clientB WITHOUT calling setSession/resetHubSession, so bootstrapSeed is still non-null
    // and only the seed's `b.client !== client` guard prevents clientB from consuming clientA's captured seed.
    const clientBCalls: string[] = [];
    const clientB = clientMod.createHubWebClient({
      fetchImpl: async (url: string, init: any = {}) => {
        const method = init.method || "GET";
        clientBCalls.push(`${method} ${url}`);
        if (method === "GET" && url === "/hub/v1/session") return jsonResp(makeSession());
        if (method === "GET" && url.startsWith("/hub/v1/rooms?v=2")) {
          return jsonResp({ ok: true, rooms: [makeRoomRow(ROOM_UUID, { name: "ClientB Room" })], me: {} });
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}`) {
          return jsonResp(makeRoomDetail(ROOM_UUID, { room: { id: ROOM_UUID, kind: "group", name: "ClientB Room", archived: false } }));
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/messages?limit=50`) {
          return jsonResp({ ok: true, messages: [makeMessage(ROOM_UUID, "mb1", "ClientB fresh message", 1)], more: false });
        }
        if (method === "GET" && url === `/hub/v1/rooms/${ROOM_UUID}/pins`) return jsonResp({ ok: true, pins: [] });
        if (method === "GET" && url === "/hub/v1/teams") return jsonResp({ ok: true, teams: [] });
        return jsonResp({ ok: true });
      },
    });
    clientB.subscribeRooms = () => () => {};
    await clientB.session();
    clientBCalls.length = 0;
    clientMod.setHubClient(clientB);
    releaseRooms({ status: 200, body: { ok: true, rooms: [makeRoomRow(ROOM_UUID, { name: "ClientA Room" })], me: {} } });
    await settle(10);
    // Trigger rooms load on clientB so HubRoomPage mounts against clientB while clientA's seed is still in bootstrapSeed
    await hubPanelMod.refreshRooms();

    await until(() => pg.root.textContent?.includes("ClientB fresh message"));
    expect(clientBCalls).toContain(`GET /hub/v1/rooms/${ROOM_UUID}`);
    expect(clientBCalls).toContain(`GET /hub/v1/rooms/${ROOM_UUID}/messages?limit=50`);
    expect(pg.root.textContent).toContain("ClientB fresh message");
    expect(pg.root.textContent).not.toContain("ClientA secret");
  });
});
