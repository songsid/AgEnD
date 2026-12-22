import assert from "node:assert/strict";
import { test } from "node:test";
import { RuntimeError } from "../../src/daemon-runtime.js";
import { closeDashboard, loadQuietly, openDashboard, type OpenDeps, type PageLike } from "../../src/dashboard.js";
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
