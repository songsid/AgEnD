/**
 * M-5900 (Step 1): Hub early bootstrap fetch in <head> (hub-early-reads.js).
 * Covers URL matching parity, one-shot consumption, zero browser caching of chat data,
 * refusal paths (401/403/404/429/503/network/timeout/malformed), sign-out and sign-in mid-load,
 * CSP nonce placement, and real HTTP lost-access behavior over s3bRig.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { personKeyString } from "../src/hub/identity.js";
import { withHubEarlyReads } from "../src/web-api.js";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const ROOM_UUID = "11111111-2222-4333-8444-555555555555";
const OTHER_UUID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const EARLY_CODE = readFileSync("src/ui/shared/hub-early-reads.js", "utf8");

let clientMod: any, shellMod: any, routerMod: any, i18nMod: any, hubPanelMod: any, favMod: any;
const mounted: AppPage[] = [];
const rigs: Array<Awaited<ReturnType<typeof s3bRig>>> = [];
const g = globalThis as any;

const until = async (fn: () => unknown, n = 250) => {
  for (let i = 0; i < n && !fn(); i++) await settle(5);
};

function jsonResp(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  const hdrs = new Map(Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: (k: string) => hdrs.get(String(k).toLowerCase()) ?? null },
  };
}

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    signedIn: true,
    displayName: "Alex",
    login: "alex",
    person: { realm: "corp", objectId: "p-alex" },
    admin: false,
    csrf: "a".repeat(64),
    features: ["rooms-v1", "room-pins-v1", "person-prefs-v1", "bootstrap-v1"],
    ...overrides,
  };
}

function makeBootstrapBody(overrides: Record<string, unknown> = {}) {
  const session = makeSession((overrides.session as Record<string, unknown>) || {});
  return {
    session,
    prefs: { ok: true, favorites: [], revision: 1, initialized: true },
    rooms: {
      ok: true,
      rooms: [{
        id: ROOM_UUID,
        kind: "group",
        name: "Engineering",
        memberId: "corp/p-alex",
        people: 2,
        agents: 0,
        online: 1,
        unread: 0,
        lastAt: Date.UTC(2026, 11, 29, 10, 0),
        lastText: "Latest message",
        lastAuthor: "Alex",
      }],
      hasRemovedChat: false,
      me: { canCreateRooms: true },
      invitations: 0,
    },
    ...overrides,
    ...(overrides.session ? { session } : {}),
  };
}

function runEarlyScript(
  url: string,
  fetchFn: (path: string, init: RequestInit) => Promise<any>,
  opts: { targetWindow?: any; setTimeoutFn?: typeof setTimeout; clearTimeoutFn?: typeof clearTimeout } = {},
) {
  const u = new URL(url, "https://hub.example.org");
  const listeners = new Map<string, Set<() => void>>();
  const win: any = opts.targetWindow ?? {
    addEventListener(name: string, fn: () => void) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(fn);
    },
    removeEventListener(name: string, fn: () => void) {
      listeners.get(name)?.delete(fn);
    },
  };
  const storageTouched: string[] = [];
  const forbiddenStorage = new Proxy({}, {
    get(_t, prop) { storageTouched.push(String(prop)); throw new Error("storage must not be accessed"); },
  });
  vm.runInNewContext(EARLY_CODE, {
    window: win,
    location: { pathname: u.pathname, search: u.search },
    URLSearchParams,
    AbortController,
    setTimeout: opts.setTimeoutFn ?? setTimeout,
    clearTimeout: opts.clearTimeoutFn ?? clearTimeout,
    fetch: fetchFn,
    localStorage: forbiddenStorage,
    sessionStorage: forbiddenStorage,
    indexedDB: forbiddenStorage,
  });
  return {
    win,
    storageTouched,
    emit(name: string) { for (const fn of [...(listeners.get(name) ?? [])]) fn(); },
  };
}

beforeAll(async () => {
  const realFetch = g.fetch;
  const pg = page({ url: "https://hub.example.org/ui/hub", storage: { agend_tour_done: "1" } });
  g.fetch = async () => jsonResp({});
  try {
    routerMod = await import("/assets/app-nav.js");
    shellMod = await import("/assets/hub-shell.js");
    i18nMod = await import("/assets/app-i18n.js");
    clientMod = await import("/ui/js/hub-client.js");
    favMod = await import("/ui/js/hub-room-favorites.js");
    hubPanelMod = await import("/ui/js/panel-hub.js");
  } finally {
    g.fetch = realFetch;
    pg.restore();
  }
});

afterEach(async () => {
  try { g.AgendHubFirstRead?.abort?.(); } catch { /* ignored */ }
  delete g.AgendHubFirstRead;
  for (const p of mounted.splice(0).reverse()) {
    await p.unmount();
    p.restore();
  }
  clientMod.setHubClient(null);
  hubPanelMod.resetHubSession();
  favMod.configureHubFavorites({}, null);
  i18nMod.setLang("en", { store: false });
  vi.restoreAllMocks();
  for (const r of rigs.splice(0).reverse()) await r.close();
});

describe("hub-early-reads.js unit behavior (M-5900)", () => {
  it("matches panel-hub bootstrapRoomParam() URL rules and never touches browser storage", () => {
    const cases: Array<[string, string]> = [
      ["/ui/hub", "/hub/v1/bootstrap"],
      ["/ui/hub/", "/hub/v1/bootstrap"],
      [`/ui/hub?room=${ROOM_UUID}`, `/hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`],
      [`/ui/hub/?room=${ROOM_UUID}`, `/hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`],
      [`/ui/hub?room=${ROOM_UUID}&view=office`, `/hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`],
      [`/ui/hub?room=${ROOM_UUID}&m=msg-1`, `/hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`],
      [`/ui/hub?room=${ROOM_UUID}&presentation=popout`, `/hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`],
      [`/ui/hub?room=${ROOM_UUID}&view=settings`, "/hub/v1/bootstrap"],
      [`/ui/hub?room=${ROOM_UUID}&view=teams`, "/hub/v1/bootstrap"],
      [`/ui/hub?room=${ROOM_UUID}&join=${OTHER_UUID}`, "/hub/v1/bootstrap"],
      [`/ui/hub?room=${ROOM_UUID}&joinInfo=1`, "/hub/v1/bootstrap"],
      ["/ui/hub?room=not-a-uuid", "/hub/v1/bootstrap"],
      [`/ui/hub?room=${OTHER_UUID.toUpperCase()}`, "/hub/v1/bootstrap"],
      ["/ui/hub/exposures", "/hub/v1/bootstrap"],
      ["/ui/hub/admin", "/hub/v1/bootstrap"],
      ["/web", "/hub/v1/bootstrap"],
      ["/ui", "/hub/v1/bootstrap"],
    ];
    for (const [url, expected] of cases) {
      const seen: Array<{ path: string; init: RequestInit }> = [];
      const { win, storageTouched } = runEarlyScript(url, async (path, init) => {
        seen.push({ path, init });
        return jsonResp(makeBootstrapBody());
      });
      expect(seen.map(s => s.path), url).toEqual([expected]);
      expect(seen[0]!.init, url).toMatchObject({
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      expect(seen[0]!.init.signal, url).toBeDefined();
      expect(win.AgendHubFirstRead?.path, url).toBe(expected);
      expect(storageTouched, url).toEqual([]);
      win.AgendHubFirstRead.abort();
    }
  });

  it("consumes at most once, deletes window.AgendHubFirstRead, and aborts on mismatch, pagehide, or abandonment", async () => {
    // 1. One-shot consumption on exact match.
    let signal1!: AbortSignal;
    const r1 = runEarlyScript("/ui/hub", async (_p, init) => {
      signal1 = init.signal!;
      return jsonResp(makeBootstrapBody());
    });
    const handle1 = r1.win.AgendHubFirstRead;
    const taken = handle1.take("/hub/v1/bootstrap");
    expect(taken).not.toBeNull();
    expect(r1.win.AgendHubFirstRead).toBeUndefined();
    expect(handle1.take("/hub/v1/bootstrap")).toBeNull();
    expect(signal1.aborted).toBe(false);
    const settled = await taken.done;
    expect(settled.ok).toBe(true);
    expect(settled.json.session.login).toBe("alex");

    // 2. Path mismatch aborts and returns null.
    let signal2!: AbortSignal;
    const r2 = runEarlyScript("/ui/hub", async (_p, init) => {
      signal2 = init.signal!;
      return new Promise(() => {});
    });
    const handle2 = r2.win.AgendHubFirstRead;
    expect(handle2.take(`/hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`)).toBeNull();
    expect(signal2.aborted).toBe(true);
    expect(r2.win.AgendHubFirstRead).toBeUndefined();

    // 3. pagehide aborts an unconsumed early read.
    let signal3!: AbortSignal;
    const r3 = runEarlyScript("/ui/hub", async (_p, init) => {
      signal3 = init.signal!;
      return new Promise(() => {});
    });
    const handle3 = r3.win.AgendHubFirstRead;
    r3.emit("pagehide");
    expect(signal3.aborted).toBe(true);
    expect(r3.win.AgendHubFirstRead).toBeUndefined();
    expect(handle3.take("/hub/v1/bootstrap")).toBeNull();

    // 4. Abandonment timer aborts if never consumed.
    let signal4!: AbortSignal;
    let abandonCb: (() => void) | null = null;
    const r4 = runEarlyScript("/ui/hub", async (_p, init) => {
      signal4 = init.signal!;
      return new Promise(() => {});
    }, {
      setTimeoutFn: ((fn: () => void) => { abandonCb = fn; return 1 as any; }) as any,
      clearTimeoutFn: (() => {}) as any,
    });
    expect(abandonCb).not.toBeNull();
    abandonCb!();
    expect(signal4.aborted).toBe(true);
    expect(r4.win.AgendHubFirstRead).toBeUndefined();
  });

  it("inlines before <title> with no comment lines and one bare <script> for sendPanelHtml's CSP nonce", () => {
    const out = withHubEarlyReads('<head>\n<title>AgEnD</title>\n<script type="importmap">{}</script></head>');
    expect(out.indexOf("AgendHubFirstRead")).toBeLessThan(out.indexOf("<title>"));
    expect(out.match(/<script>/g)).toHaveLength(1);
    expect(out).not.toMatch(/^\s*\/\//m);
  });
});

describe("hub-client + HubWorkspace early bootstrap integration (M-5900)", () => {
  function mountWithEarly(path: string, earlyFetch: (url: string, init: RequestInit) => Promise<any>, clientFetch: (url: string, init: any) => Promise<any>) {
    const earlyCalls: string[] = [], clientCalls: string[] = [];
    const { win } = runEarlyScript(path, (url, init) => {
      earlyCalls.push(url);
      return earlyFetch(url, init);
    });
    g.AgendHubFirstRead = win.AgendHubFirstRead;
    const c = clientMod.createHubWebClient({
      fetchImpl: async (url: string, init: any = {}) => {
        clientCalls.push(`${init.method || "GET"} ${url}`);
        return clientFetch(url, init);
      },
    });
    c.subscribeRooms = () => () => {};
    return { c, earlyCalls, clientCalls };
  }

  it("consumes the <head> early bootstrap once with zero duplicate GET and paints recent chats on first hydrate", async () => {
    const { c, earlyCalls, clientCalls } = mountWithEarly(
      `/ui/hub?room=${ROOM_UUID}`,
      async () => jsonResp(makeBootstrapBody()),
      async (url, init) => {
        if (init?.method === "POST" && url === `/hub/v1/rooms/${ROOM_UUID}/read`) return jsonResp({ ok: true });
        return jsonResp({});
      },
    );
    clientMod.setHubClient(c);
    const pg = page({ url: `https://hub.example.org/ui/hub?room=${ROOM_UUID}`, storage: { agend_tour_done: "1" } });
    pg.document.body.setAttribute("data-hub", "hub");
    pg.document.body.setAttribute("data-hub-name", "Team Hub");
    mounted.push(pg);
    routerMod.startRouter(pg.window);
    await pg.mount(h(hubPanelMod.HubWorkspace, null,
      h(shellMod.HubShell, { panels: new Map([["hub", { Component: hubPanelMod.HubPanel }]]), hubModule: hubPanelMod })));
    await until(() => pg.root.querySelector(`[data-room="${ROOM_UUID}"]`)?.textContent?.includes("Engineering"));
    await settle(15);

    expect(earlyCalls).toEqual([`/hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`]);
    expect(clientCalls.filter(x => x.startsWith("GET /hub/v1/bootstrap"))).toEqual([]);
    expect(g.AgendHubFirstRead).toBeUndefined();
    expect(pg.root.querySelector(`[data-room="${ROOM_UUID}"]`)?.textContent).toContain("Engineering");
  });

  it("handles refusal paths identically to direct bootstrap (401 device-required, 403, 503, 404 fallback, 429 retry, network error, malformed JSON, timeout)", async () => {
    // 1. 401 device-required triggers onSignedOut("device-required")
    {
      const endedCodes: Array<string | undefined> = [];
      const { c, clientCalls } = mountWithEarly(
        "/ui/hub",
        async () => jsonResp({ code: "device-required" }, 401),
        async () => jsonResp({}),
      );
      c.onSignedOut((code: string | undefined) => endedCodes.push(code));
      const res = await c.bootstrap();
      expect(res.ok).toBe(false);
      expect(res.status).toBe(401);
      expect(endedCodes).toEqual(["device-required"]);
      expect(clientCalls).toEqual([]);
    }

    // 2. 403 denied & 503 unavailable
    for (const [status, code] of [[403, "denied"], [503, "unavailable"]] as const) {
      const { c, clientCalls } = mountWithEarly(
        "/ui/hub",
        async () => jsonResp({ code }, status),
        async () => jsonResp({}),
      );
      expect(await c.bootstrap()).toMatchObject({ ok: false, status, code });
      expect(clientCalls).toEqual([]);
    }

    // 3. 429 backpressure retries via normal fetchImpl without reusing the early read
    {
      const { c, earlyCalls, clientCalls } = mountWithEarly(
        "/ui/hub",
        async () => jsonResp({ code: "backpressure" }, 429, { "Retry-After": "0" }),
        async () => jsonResp(makeBootstrapBody()),
      );
      const res = await c.bootstrap();
      expect(res.ok).toBe(true);
      expect(res.session.login).toBe("alex");
      expect(earlyCalls).toEqual(["/hub/v1/bootstrap"]);
      expect(clientCalls).toEqual(["GET /hub/v1/bootstrap"]);
    }

    // 4. 404 unsupported falls back to GET /hub/v1/session in HubWorkspace
    {
      const { c, earlyCalls, clientCalls } = mountWithEarly(
        "/ui/hub",
        async () => jsonResp({ code: "not-found" }, 404),
        async (url) => {
          if (url === "/hub/v1/session") return jsonResp({ signedIn: false, hub: { name: "Team Hub" } });
          return jsonResp({});
        },
      );
      clientMod.setHubClient(c);
      const pg = page({ url: "https://hub.example.org/ui/hub", storage: { agend_tour_done: "1" } });
      pg.document.body.setAttribute("data-hub", "hub");
      mounted.push(pg);
      routerMod.startRouter(pg.window);
      await pg.mount(h(hubPanelMod.HubWorkspace, null,
        h(shellMod.HubShell, { panels: new Map([["hub", { Component: hubPanelMod.HubPanel }]]), hubModule: hubPanelMod })));
      await until(() => pg.root.querySelector("#hubLogin"));
      expect(earlyCalls).toEqual(["/hub/v1/bootstrap"]);
      expect(clientCalls).toEqual(["GET /hub/v1/session"]);
    }

    // 5. Network failure resolves cleanly to unreachable (zero unhandled rejection)
    {
      const { c, clientCalls } = mountWithEarly(
        "/ui/hub",
        async () => { throw new Error("offline"); },
        async () => jsonResp({}),
      );
      expect(await c.bootstrap()).toEqual({ ok: false, status: 0, code: "unreachable" });
      expect(clientCalls).toEqual([]);
    }

    // 6. Malformed non-JSON 200 yields unsupported 404
    {
      const { c } = mountWithEarly(
        "/ui/hub",
        async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new SyntaxError("bad json"); } }),
        async () => jsonResp({}),
      );
      expect(await c.bootstrap()).toEqual({ ok: false, status: 404, code: "unsupported" });
    }

    // 7. Read timeout aborts the early fetch and returns timedOut: true
    {
      let earlySignal!: AbortSignal;
      const { win } = runEarlyScript("/ui/hub", (_url, init) => {
        earlySignal = init.signal!;
        return new Promise(() => {});
      });
      g.AgendHubFirstRead = win.AgendHubFirstRead;
      const c = clientMod.createHubWebClient({ readTimeoutMs: 25, fetchImpl: async () => jsonResp({}) });
      const res = await c.bootstrap();
      expect(res).toEqual({ ok: false, status: 0, code: "unreachable", timedOut: true });
      expect(earlySignal.aborted).toBe(true);
    }
  });

  it("aborts and fences early bootstrap on sign-out or sign-in mid-load and on path mismatch", async () => {
    // 1. signOut BEFORE bootstrap() discards early read; subsequent bootstrap fetches fresh.
    {
      let earlySignal!: AbortSignal;
      const { c, clientCalls } = mountWithEarly(
        "/ui/hub",
        (_url, init) => { earlySignal = init.signal!; return new Promise(() => {}); },
        async (url, init) => {
          if (init?.method === "DELETE" && url === "/hub/v1/session") return jsonResp({ ok: true });
          return jsonResp({ session: { signedIn: false, hub: { name: "Team Hub" } } });
        },
      );
      await c.signOut();
      expect(earlySignal.aborted).toBe(true);
      expect(g.AgendHubFirstRead).toBeUndefined();
      const res = await c.bootstrap();
      expect(res.ok).toBe(true);
      expect(res.session.signedIn).toBe(false);
      expect(clientCalls).toEqual(["DELETE /hub/v1/session", "GET /hub/v1/bootstrap"]);
    }

    // 2. signOut WHILE bootstrap() is awaiting pending early.done aborts it and ignores late settlement.
    {
      let earlySignal!: AbortSignal;
      let releaseEarly!: (v: unknown) => void;
      const pendingEarly = new Promise(resolve => { releaseEarly = resolve; });
      const endedEvents: Array<string | undefined> = [];
      const { c } = mountWithEarly(
        "/ui/hub",
        (_url, init) => { earlySignal = init.signal!; return pendingEarly; },
        async (url, init) => {
          if (init?.method === "DELETE" && url === "/hub/v1/session") return jsonResp({ ok: true });
          return jsonResp({});
        },
      );
      c.onSignedOut((code: string | undefined) => endedEvents.push(code));
      const bootPromise = c.bootstrap();
      await settle(2);
      await c.signOut();
      expect(earlySignal.aborted).toBe(true);
      const bootRes = await bootPromise;
      expect(bootRes).toEqual({ ok: false, status: 401, code: "unauthenticated" });
      // Even if the underlying socket settles late with the old user's rooms, it must not re-hydrate state or fire ended.
      releaseEarly(jsonResp(makeBootstrapBody()));
      await settle(5);
      expect(endedEvents).toEqual([]);
      expect(c.roomsLive?.() ?? false).toBe(false);
    }

    // 3. signIn WHILE bootstrap() is awaiting pending early.done aborts and fences the old early read.
    {
      let earlySignal!: AbortSignal;
      let releaseEarly!: (v: unknown) => void;
      const pendingEarly = new Promise(resolve => { releaseEarly = resolve; });
      const { c } = mountWithEarly(
        "/ui/hub",
        (_url, init) => { earlySignal = init.signal!; return pendingEarly; },
        async (url, init) => {
          if (init?.method === "POST" && url === "/hub/v1/session") return jsonResp(makeSession({ login: "bea", displayName: "Bea", csrf: "b".repeat(64) }));
          return jsonResp({});
        },
      );
      const bootPromise = c.bootstrap();
      await settle(2);
      const signed = await c.signIn("bea", "secret");
      expect(signed.ok).toBe(true);
      expect(earlySignal.aborted).toBe(true);
      expect(await bootPromise).toEqual({ ok: false, status: 401, code: "unauthenticated" });
      releaseEarly(jsonResp(makeBootstrapBody({ session: { login: "alex", csrf: "a".repeat(64) } })));
      await settle(5);
      expect(c.previewShareScope?.()).toBe("b".repeat(64));
    }

    // 4. Path mismatch aborts early read and fetches requested path via fetchImpl.
    {
      let earlySignal!: AbortSignal;
      const { c, clientCalls } = mountWithEarly(
        "/ui/hub",
        (_url, init) => { earlySignal = init.signal!; return new Promise(() => {}); },
        async () => jsonResp(makeBootstrapBody()),
      );
      const res = await c.bootstrap({ room: ROOM_UUID, limit: 50 });
      expect(earlySignal.aborted).toBe(true);
      expect(res.ok).toBe(true);
      expect(clientCalls).toEqual([`GET /hub/v1/bootstrap?room=${ROOM_UUID}&limit=50`]);
    }
  });
});

describe("real HTTP Hub shell & lost-access reload over s3bRig (M-5900)", () => {
  it("serves nonced hub-early-reads.js before <title> and importmap, and respects room removal and sign-out on reload", async () => {
    const r = await s3bRig();
    rigs.push(r);

    // 1. Shell HTML carries nonced hub-early-reads.js before <title> and importmap, with fresh nonces per load.
    const [shell1, shell2] = await Promise.all([r.call(null, "GET", "/ui/hub"), r.call(null, "GET", "/ui/hub")]);
    expect([shell1.status, shell2.status]).toEqual([200, 200]);
    expect(shell1.headers.get("cache-control")).toBe("no-store");
    const n1 = /'nonce-([^']+)'/.exec(shell1.headers.get("content-security-policy") ?? "")?.[1];
    const n2 = /'nonce-([^']+)'/.exec(shell2.headers.get("content-security-policy") ?? "")?.[1];
    expect(n1).toBeTruthy();
    expect(n2).toBeTruthy();
    expect(n1).not.toBe(n2);
    expect(shell1.text).toContain(`<script nonce="${n1}">(function () {`);
    expect(shell1.text).toContain("AgendHubFirstRead");
    expect(shell1.text.indexOf("AgendHubFirstRead")).toBeLessThan(shell1.text.indexOf("<title>"));
    expect(shell1.text.indexOf("AgendHubFirstRead")).toBeLessThan(shell1.text.indexOf('type="importmap"'));

    // 2. Signed-in reload: early script runs against real HTTP and hub-client consumes it in 1 GET.
    const alexKey = r.addPerson("alex", "Alex");
    const admin = await r.signIn("admin");
    const alex = await r.signIn("alex");
    const roomA = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Alpha", agents: [] })).json.room.id as string;
    const roomB = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Beta", agents: [] })).json.room.id as string;
    expect((await r.call(admin, "POST", `/hub/v1/rooms/${roomA}/members`, { kind: "person", id: personKeyString(alexKey) })).status).toBe(200);
    expect((await r.call(admin, "POST", `/hub/v1/rooms/${roomB}/members`, { kind: "person", id: personKeyString(alexKey) })).status).toBe(200);

    const runReload = async (cookie: typeof alex | null, url = "/ui/hub") => {
      const httpHits: string[] = [];
      const { win, storageTouched } = runEarlyScript(url, async (path) => {
        httpHits.push(path);
        const res = await r.call(cookie, "GET", path);
        return jsonResp(res.json, res.status, {
          "cache-control": res.headers.get("cache-control") ?? "",
          vary: res.headers.get("vary") ?? "",
        });
      });
      g.AgendHubFirstRead = win.AgendHubFirstRead;
      const clientHits: string[] = [];
      const client = clientMod.createHubWebClient({
        fetchImpl: async (path: string) => {
          clientHits.push(path);
          const res = await r.call(cookie, "GET", path);
          return jsonResp(res.json, res.status);
        },
      });
      const boot = await client.bootstrap();
      return { boot, httpHits, clientHits, storageTouched };
    };

    const first = await runReload(alex);
    expect(first.httpHits).toEqual(["/hub/v1/bootstrap"]);
    expect(first.clientHits).toEqual([]);
    expect(first.storageTouched).toEqual([]);
    expect(first.boot.ok).toBe(true);
    expect(first.boot.rooms.rooms.map((x: any) => x.name)).toEqual(expect.arrayContaining(["Alpha", "Beta"]));

    // 3. Remove Alex from Beta -> reload immediately omits Beta (no cached stale room).
    const alexDetailB = (await r.call(alex, "GET", `/hub/v1/rooms/${roomB}`)).json;
    expect((await r.call(admin, "DELETE", `/hub/v1/rooms/${roomB}/members/${alexDetailB.me.id}`)).status).toBe(200);

    const afterRemove = await runReload(alex);
    expect(afterRemove.httpHits).toEqual(["/hub/v1/bootstrap"]);
    expect(afterRemove.clientHits).toEqual([]);
    expect(afterRemove.boot.rooms.rooms.map((x: any) => x.name)).toContain("Alpha");
    expect(afterRemove.boot.rooms.rooms.map((x: any) => x.name)).not.toContain("Beta");

    // 4. Sign out Alex -> reload returns signedIn: false and zero rooms.
    expect((await r.call(alex, "DELETE", "/hub/v1/session")).status).toBe(200);
    const afterSignOut = await runReload(alex);
    expect(afterSignOut.httpHits).toEqual(["/hub/v1/bootstrap"]);
    expect(afterSignOut.clientHits).toEqual([]);
    expect(afterSignOut.boot.ok).toBe(true);
    expect(afterSignOut.boot.session.signedIn).toBe(false);
    expect(afterSignOut.boot.rooms).toBeUndefined();
  });
});
