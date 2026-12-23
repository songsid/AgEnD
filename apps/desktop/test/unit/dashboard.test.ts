import assert from "node:assert/strict";
import { test } from "node:test";
import { RuntimeError, type DaemonProbe } from "../../src/daemon-runtime.js";
import { closeDashboard, dashboardUserAgent, loadQuietly, openDashboard, savedSessionStatus, type OpenDeps, type PageLike } from "../../src/dashboard.js";
import { Secret } from "../../src/secret.js";

const ORIGIN = "http://127.0.0.1:29411";
const CODE = "Zk3q-9XwP";

interface World {
  deps: OpenDeps;
  loads: string[];
  /** Every moment the view was made visible, with the address the page had then. */
  shownAt: string[];
  visible: boolean;
  codesIssued: number;
  page: { url: string };
  clock: { t: number };
}

/** `onLoad` plays the page: it may move the page on, or throw as Electron's loadURL does. */
function world(options: { session: number | null; onLoad?: (url: string, w: World) => void; issue?: () => Promise<Secret>; cancelAfterLoads?: number }): World {
  const w = { loads: [], shownAt: [], visible: true, codesIssued: 0, page: { url: "about:blank" }, clock: { t: 0 } } as unknown as World;
  const page: PageLike = {
    loadURL: async url => {
      w.loads.push(url);
      w.page.url = url;
      options.onLoad?.(url, w);
    },
    getURL: () => w.page.url,
  };
  w.deps = {
    page,
    runtime: { origin: ORIGIN, issueSigninCode: options.issue ?? (async () => { w.codesIssued += 1; return new Secret(CODE); }) },
    sessionStatus: async () => options.session,
    setVisible: visible => { w.visible = visible; if (visible) w.shownAt.push(w.page.url); },
    cancelled: () => options.cancelAfterLoads !== undefined && w.loads.length >= options.cancelAfterLoads,
    sleep: async ms => { w.clock.t += ms; },
    now: () => w.clock.t,
    signinTimeoutMs: 1000,
  };
  return w;
}

test("a dashboard that is still signed in opens directly, and no code is asked for", async () => {
  const w = world({ session: 200 });
  assert.deepEqual(await openDashboard(w.deps), { kind: "open", by: "session" });
  assert.deepEqual(w.loads, [`${ORIGIN}/ui`]);
  assert.equal(w.codesIssued, 0);
  assert.deepEqual(w.shownAt, [`${ORIGIN}/ui`]);
});

test("a signed-in dashboard is shown only once its address is seen to be a dashboard page: a load that was cut short proves nothing", async () => {
  const aborted = (): Error => Object.assign(new Error("ERR_ABORTED (-3) loading …"), { code: "ERR_ABORTED" });

  // The load is cut short and leaves the view empty.
  const empty = world({ session: 200, onLoad: (url, w) => { if (url.endsWith("/ui")) { w.page.url = "about:blank"; throw aborted(); } } });
  const emptyOutcome = await openDashboard(empty.deps);
  assert.equal(emptyOutcome.kind, "failed");
  assert.deepEqual(empty.shownAt, []);
  assert.equal(empty.visible, false);

  // The view is still on an address that carries a code (left there by an earlier attempt).
  const stale = world({ session: 200, onLoad: (url, w) => { if (url.endsWith("/ui")) { w.page.url = `${ORIGIN}/signin#code=${CODE}`; throw aborted(); } } });
  const staleOutcome = await openDashboard(stale.deps);
  assert.equal(staleOutcome.kind, "failed");
  assert.deepEqual(stale.shownAt, []);
  assert.equal(stale.loads.at(-1), "about:blank");
  assert.ok(!JSON.stringify(staleOutcome).includes(CODE));

  // The session ended between the check and the load: the sign-in page, without a code, may be shown as what it is.
  const expired = world({ session: 200, onLoad: (_url, w) => { w.page.url = `${ORIGIN}/signin`; } });
  assert.deepEqual(await openDashboard(expired.deps), { kind: "signin-page" });
  assert.deepEqual(expired.shownAt, [`${ORIGIN}/signin`]);

  // Cut short, but the page did get there a moment later: shown then, and not before.
  let looks = 0;
  const late = world({ session: 200, onLoad: (url, w) => { if (url.endsWith("/ui")) { w.page.url = "about:blank"; throw aborted(); } } });
  const get = late.deps.page.getURL;
  late.deps.page.getURL = () => { looks += 1; if (looks === 4) late.page.url = `${ORIGIN}/ui`; return get(); };
  assert.deepEqual(await openDashboard(late.deps), { kind: "open", by: "session" });
  assert.deepEqual(late.shownAt, [`${ORIGIN}/ui`]);
  assert.equal(late.codesIssued, 0);
});

test("otherwise one code is asked for, the sign-in page gets it in the fragment, and the view shows only after it moved on", async () => {
  for (const session of [401, 403, null]) {
    // The page clears the fragment at once and reaches /ui three looks later, as the real one does after its exchange.
    let looks = 0;
    const w = world({ session, onLoad: (_url, world) => { world.page.url = `${ORIGIN}/signin`; } });
    const realGet = w.deps.page.getURL;
    w.deps.page.getURL = () => { looks += 1; if (looks === 3) w.page.url = `${ORIGIN}/ui`; return realGet(); };
    assert.deepEqual(await openDashboard(w.deps), { kind: "open", by: "code" });
    assert.equal(w.codesIssued, 1);
    assert.deepEqual(w.loads, [`${ORIGIN}/signin#code=${CODE}`]);
    assert.deepEqual(w.shownAt, [`${ORIGIN}/ui`]);
  }
});

test("the view is hidden from the first moment and never visible while its address carries the code", async () => {
  const w = world({ session: 401 });            // the page never clears the fragment and never moves on
  w.visible = true;
  const outcome = await openDashboard(w.deps);
  assert.equal(outcome.kind, "failed");
  assert.deepEqual(w.shownAt, []);
  assert.equal(w.visible, false);
  assert.equal(w.loads.at(-1), "about:blank");
  assert.ok(!JSON.stringify(outcome).includes(CODE));
});

test("a sign-in that does not complete leaves the sign-in page showing, without the code in its address", async () => {
  const w = world({ session: 401, onLoad: (_url, world) => { world.page.url = `${ORIGIN}/signin`; } });
  assert.deepEqual(await openDashboard(w.deps), { kind: "signin-page" });
  assert.deepEqual(w.shownAt, [`${ORIGIN}/signin`]);
  assert.ok(w.clock.t >= 1000);
});

test("a failed load is reported by Chromium's error name; Electron's message, which quotes the URL and the code, is never used", async () => {
  const electronError = (code: string): Error => Object.assign(new Error(`${code} (-102) loading '${ORIGIN}/signin#code=${CODE}'`), { code, errno: -102, url: `${ORIGIN}/signin#code=${CODE}` });
  const refused = world({ session: 401, onLoad: () => { throw electronError("ERR_CONNECTION_REFUSED"); } });
  const outcome = await openDashboard(refused.deps);
  assert.deepEqual(outcome, { kind: "failed", message: "The dashboard could not be loaded (ERR_CONNECTION_REFUSED)" });
  assert.deepEqual(refused.shownAt, []);

  const odd = world({ session: 401, onLoad: () => { throw Object.assign(new Error(`boom ${CODE}`), { code: `x ${CODE}` }); } });
  const oddOutcome = await openDashboard(odd.deps);
  assert.deepEqual(oddOutcome, { kind: "failed", message: "The dashboard could not be loaded (load failed)" });

  await assert.rejects(loadQuietly({ loadURL: async () => { throw electronError("ERR_FAILED"); }, getURL: () => "" }, "x"), (err: unknown) => {
    assert.ok(err instanceof RuntimeError);
    assert.ok(!err.message.includes(CODE) && !err.message.includes("signin"));
    return true;
  });
});

test("ERR_ABORTED is the sign-in page moving on before it finished loading, not a failure", async () => {
  const w = world({ session: 401, onLoad: (url, world) => {
    if (url.includes("/signin")) { world.page.url = `${ORIGIN}/ui`; throw Object.assign(new Error("ERR_ABORTED (-3) loading …"), { code: "ERR_ABORTED" }); }
  } });
  assert.deepEqual(await openDashboard(w.deps), { kind: "open", by: "code" });
});

test("a page that ends up off the dashboard's origin is never shown", async () => {
  const w = world({ session: 401, onLoad: (_url, world) => { world.page.url = "https://example.org/ui"; } });
  const outcome = await openDashboard(w.deps);
  assert.equal(outcome.kind, "failed");
  assert.deepEqual(w.shownAt, []);
});

test("a refused code request shows nothing and passes on the runtime's words only", async () => {
  const w = world({ session: 401, issue: async () => { throw new RuntimeError("The fleet refused the sign-in request (HTTP 401)"); } });
  assert.deepEqual(await openDashboard(w.deps), { kind: "failed", message: "The fleet refused the sign-in request (HTTP 401)" });
  const strange = world({ session: 401, issue: async () => { throw new Error(`token ${CODE}`); } });
  assert.deepEqual(await openDashboard(strange.deps), { kind: "failed", message: "The dashboard could not be opened" });
  assert.deepEqual([...w.loads, ...strange.loads], []);
});

test("an open that was overtaken shows nothing", async () => {
  const signedIn = world({ session: 200, cancelAfterLoads: 1 });
  assert.deepEqual(await openDashboard(signedIn.deps), { kind: "cancelled" });
  assert.deepEqual(signedIn.shownAt, []);
  const withCode = world({ session: 401, cancelAfterLoads: 1, onLoad: (_url, world) => { world.page.url = `${ORIGIN}/ui`; } });
  assert.deepEqual(await openDashboard(withCode.deps), { kind: "cancelled" });
  assert.deepEqual(withCode.shownAt, []);
});

test("closing hides the view first and then empties it", async () => {
  const order: string[] = [];
  await closeDashboard({ loadURL: async url => { order.push(`load ${url}`); }, getURL: () => "" }, visible => order.push(`visible ${visible}`));
  assert.deepEqual(order, ["visible false", "load about:blank"]);
  await closeDashboard({ loadURL: async () => { throw new Error("gone"); }, getURL: () => "" }, () => { /* nothing */ });
});

// ── The saved session's cookie ──

const COOKIE = { name: "agend_session_0123456789abcdef", value: "the-session-cookie-value" };
const PROVEN: DaemonProbe = { answering: true, startupComplete: true, fleet: { kind: "verified", pid: 77, generation: "g", pidFile: true }, listenerIsFleet: true };

function jar(probe: DaemonProbe | Error, cookies: Array<{ name: string; value: string }> = [COOKIE], status = 200) {
  const sent: Array<{ url: string; headers: Record<string, string> }> = [];
  let looks = 0;
  const deps = {
    runtime: { origin: ORIGIN, probe: async (): Promise<DaemonProbe> => { looks += 1; if (probe instanceof Error) throw probe; return probe; } },
    cookies: async () => cookies,
    request: async (url: string, init: { headers?: Record<string, string> }) => { sent.push({ url, headers: { ...init.headers } }); return { status, text: "{}" }; },
  };
  return { deps, sent, looks: () => looks };
}

test("the saved session is asked about with its cookie, at the fleet's own address, after a look that proved the fleet", async () => {
  const signedIn = jar(PROVEN);
  assert.equal(await savedSessionStatus(signedIn.deps), 200);
  assert.deepEqual(signedIn.sent, [{ url: `${ORIGIN}/auth/session`, headers: { Cookie: `${COOKIE.name}=${COOKIE.value}` } }]);
  assert.equal(signedIn.looks(), 1);
  assert.equal(await savedSessionStatus(jar(PROVEN, [COOKIE], 401).deps), 401);
  // Other cookies of the same host are not a session and are not sent.
  const others = jar(PROVEN, [{ name: "theme", value: "dark" }, { name: "agend_session", value: "legacy" }, { name: "agend_session_XYZ", value: "odd" }]);
  assert.equal(await savedSessionStatus(others.deps), 401);
  assert.deepEqual(others.sent, []);
});

test("the cookie is never sent to an address that is not proven to be this fleet's own listener", async () => {
  const verified = { kind: "verified", pid: 77, generation: "g", pidFile: true } as const;
  const cases: Array<[string, DaemonProbe | Error]> = [
    // Both reviews' case: a stale pid file whose number is another living program, and something answering.
    ["a look-alike answers, nothing of the fleet is there", { answering: true, startupComplete: true, fleet: { kind: "absent" }, listenerIsFleet: null }],
    ["the fleet's process cannot be proven", { answering: true, startupComplete: true, fleet: { kind: "unknown", reason: "x" }, listenerIsFleet: null }],
    ["the fleet is proven, another program holds its address", { answering: true, startupComplete: true, fleet: verified, listenerIsFleet: false }],
    ["the fleet is proven, this system cannot tell who listens", { answering: true, startupComplete: true, fleet: verified, listenerIsFleet: null }],
    ["nothing answers", { answering: false, startupComplete: false, fleet: verified, listenerIsFleet: null }],
    ["the look itself fails", new Error("EIO")],
  ];
  for (const [what, probe] of cases) {
    const world = jar(probe);
    assert.equal(await savedSessionStatus(world.deps), null, what);
    assert.deepEqual(world.sent, [], `${what}: the cookie was sent`);
    assert.equal(world.looks(), 1, what);
  }
  // With no saved session there is nothing to protect, and nothing to look for.
  const none = jar(PROVEN, []);
  assert.equal(await savedSessionStatus(none.deps), 401);
  assert.equal(none.looks(), 0);
});

test("a saved-session check that cannot be made is \"not known\", and says nothing about the cookie", async () => {
  const world = jar(PROVEN);
  world.deps.request = async () => { throw Object.assign(new Error(`ConnectionError ${COOKIE.value}`), { name: "ConnectionError" }); };
  assert.equal(await savedSessionStatus(world.deps), null);
});

test("the dashboard's requests keep Chromium's name and add the desktop app's (S-483)", () => {
  assert.equal(dashboardUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/148.0.0.0"), "Mozilla/5.0 (Windows NT 10.0) Chrome/148.0.0.0 AgEnDDesktop/1");
});
