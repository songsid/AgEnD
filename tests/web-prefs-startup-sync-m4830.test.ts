/**
 * M-4830: a sidebar filter (text or facets) set while the fleet is still starting (503 fleet_starting)
 * or during the browser's first prefs sync (migratePrefs) must survive instead of being wiped to null
 * ~400 ms later when flush() runs. Also pins server/UI STATUS_FACETS parity ("starting").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDom, type MiniPage } from "./helpers/mini-dom.js";
import { parseWebPrefsPatch } from "../src/web-prefs.js";

const prefsAttr = (values: Record<string, unknown>, rev = 0) => JSON.stringify({ rev, values });
const ticks = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const held = () => { let release!: (r: unknown) => void; const p = new Promise((r) => { release = r; }); return { p, release }; };

describe("M-4830: sidebar filter survives startup 503 fleet_starting and first-visit prefs sync", () => {
  let pg: MiniPage;
  let requests: Array<{ method: string; url: string; body: any }>;
  let hostValues: Record<string, unknown>;
  let hostRev: number;
  let fleetStarting: boolean;
  let retryAfterHeader: string;
  let intercept: ((method: string, body: any) => Promise<any> | undefined) | null;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    requests = [];
    hostValues = {};
    hostRev = 0;
    fleetStarting = false;
    retryAfterHeader = "2";
    intercept = null;
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    pg?.restore();
    globalThis.fetch = realFetch;
  });

  async function boot(opts: { storage?: Record<string, string>; host?: Record<string, unknown>; rev?: number; starting?: boolean } = {}) {
    pg = installDom({ storage: opts.storage ?? {} });
    hostValues = { ...(opts.host ?? {}) };
    hostRev = opts.rev ?? 0;
    fleetStarting = !!opts.starting;
    pg.document.documentElement.setAttribute("data-prefs", prefsAttr(hostValues, hostRev));
    globalThis.fetch = (async (url: string, init: any = {}) => {
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(init.body) : null;
      requests.push({ method, url, body });
      const own = intercept?.(method, body);
      if (own) return own;
      if (method === "POST") {
        if (fleetStarting) {
          return {
            ok: false,
            status: 503,
            headers: { get: (h: string) => (h.toLowerCase() === "retry-after" ? retryAfterHeader : null) },
            json: async () => ({ code: "fleet_starting", error: "AgEnD is still starting — try again in a moment" }),
          };
        }
        const changed: string[] = [];
        for (const [k, v] of Object.entries(body.set)) {
          if (body.onlyIfUnset && Object.hasOwn(hostValues, k)) continue;
          if (v === null) delete hostValues[k]; else hostValues[k] = v;
          changed.push(k);
        }
        if (changed.length) hostRev++;
        return { ok: true, status: 200, json: async () => ({ values: { ...hostValues }, rev: hostRev, changed }) };
      }
      return { ok: true, status: 200, json: async () => ({ values: { ...hostValues }, rev: hostRev }) };
    }) as never;
    const prefs = await import("/assets/app-prefs.js");
    const store = await import("/assets/app-store.js");
    const nav = await import("/assets/instance-nav.js");
    return { prefs, store, nav };
  }

  const ls = (k: string) => pg.storage.get(k) ?? null;
  const posts = () => requests.filter((r) => r.method === "POST").map((r) => r.body);

  it("503 fleet_starting on POST /ui/prefs does not clear a sidebar filter at 400 ms, and retries when startup finishes", async () => {
    const { prefs, store, nav } = await boot({ starting: true });
    prefs.bootPrefs();
    store.applyStatus({ instances: [], startup: { phase: "starting", ready: 1, total: 12, failed: 0 }, prefs_rev: 0 });
    await ticks();
    // Fresh browser had no local keys, so GET /ui/prefs succeeded and marked agend_prefs_synced even while starting.
    expect(ls("agend_prefs_synced")).toBe("1");

    // User ticks the `working` status facet and types a query while the fleet is still starting.
    nav.setNavFilter({ status: ["working"] });
    expect(nav.navStore.get().filter).toEqual({ q: "", status: ["working"], cli: [] });
    expect(ls("agend_instance_filter")).toBe('{"q":"","status":["working"],"cli":[]}');

    // 400 ms debounce fires POST /ui/prefs -> 503 fleet_starting.
    vi.advanceTimersByTime(400);
    await ticks();
    expect(posts()).toEqual([{ set: { "nav.filter": { q: "", status: ["working"], cli: [] } } }]);
    // Filter MUST survive (on the old code, flush() ran refresh()+align() and wiped localStorage to null).
    expect(ls("agend_instance_filter")).toBe('{"q":"","status":["working"],"cli":[]}');
    expect(nav.navStore.get().filter).toEqual({ q: "", status: ["working"], cli: [] });

    // An intervening refresh() while still starting also keeps the filter intact.
    expect(await prefs.refresh()).toBe(true);
    expect(ls("agend_instance_filter")).toBe('{"q":"","status":["working"],"cli":[]}');
    expect(nav.navStore.get().filter).toEqual({ q: "", status: ["working"], cli: [] });

    // Startup finishes on the server and status frame announces startup: null -> retries immediately.
    fleetStarting = false;
    store.applyStatus({ instances: [], startup: null, prefs_rev: 0 });
    await ticks();
    expect(posts()).toHaveLength(2);
    expect(hostValues["nav.filter"]).toEqual({ q: "", status: ["working"], cli: [] });
    expect(ls("agend_instance_filter")).toBe('{"q":"","status":["working"],"cli":[]}');
    expect(nav.navStore.get().filter).toEqual({ q: "", status: ["working"], cli: [] });
  });

  it("503 fleet_starting retries automatically via Retry-After even without a status frame", async () => {
    const { nav } = await boot({ storage: { agend_prefs_synced: "1" }, starting: true });
    retryAfterHeader = "1";
    nav.setNavFilter({ q: "alpha", cli: ["codex"] });

    vi.advanceTimersByTime(400);
    await ticks();
    expect(posts()).toHaveLength(1);
    expect(ls("agend_instance_filter")).toBe('{"q":"alpha","status":[],"cli":["codex"]}');

    fleetStarting = false;
    vi.advanceTimersByTime(999);
    await ticks();
    expect(posts()).toHaveLength(1);

    vi.advanceTimersByTime(1);
    await ticks();
    expect(posts()).toHaveLength(2);
    expect(hostValues["nav.filter"]).toEqual({ q: "alpha", status: [], cli: ["codex"] });
    expect(nav.navStore.get().filter).toEqual({ q: "alpha", status: [], cli: ["codex"] });
  });

  it("a newer filter edit made while a 503 fleet_starting POST is in flight is not overwritten by the older value", async () => {
    const { nav } = await boot({ storage: { agend_prefs_synced: "1" }, starting: true });
    const firstWrite = held();
    let postCount = 0;
    intercept = (method) => (method === "POST" && postCount++ === 0 ? firstWrite.p as Promise<any> : undefined);

    nav.setNavFilter({ status: ["working"] });
    vi.advanceTimersByTime(400);
    await ticks();

    // User adds a second facet before the first POST's 503 arrives.
    nav.setNavFilter({ status: ["working", "idle"] });
    firstWrite.release({
      ok: false,
      status: 503,
      headers: { get: () => "2" },
      json: async () => ({ code: "fleet_starting", error: "starting" }),
    });
    await ticks();

    expect(nav.navStore.get().filter).toEqual({ q: "", status: ["working", "idle"], cli: [] });
    fleetStarting = false;
    vi.advanceTimersByTime(400);
    await ticks();
    expect(hostValues["nav.filter"]).toEqual({ q: "", status: ["working", "idle"], cli: [] });
  });

  it("first-visit migratePrefs skips keys edited during migration and does not wipe them on its read-back", async () => {
    const { prefs, nav } = await boot({ storage: { agend_lang: "zh-TW" }, host: {} });
    const langPost = held();
    let seenLangPost = false;
    intercept = (method, body) => {
      if (method === "POST" && body?.set?.lang && !seenLangPost) {
        seenLangPost = true;
        return langPost.p as Promise<any>;
      }
      return undefined;
    };

    const migration = prefs.migratePrefs();
    await ticks();
    expect(seenLangPost).toBe(true);

    // User sets a filter while migratePrefs() is mid-loop awaiting the lang upload.
    nav.setNavFilter({ q: "beta", status: ["working"] });

    // Finish the lang upload and let migratePrefs() run its final refresh().
    hostValues.lang = "zh-TW"; hostRev = 1;
    langPost.release({ ok: true, status: 200, json: async () => ({ values: { ...hostValues }, rev: hostRev, changed: ["lang"] }) });
    expect(await migration).toBe(true);

    // migratePrefs() must NOT have uploaded nav.filter with onlyIfUnset: true, and refresh() must keep the user's filter.
    expect(posts()).toEqual([{ set: { lang: "zh-TW" }, onlyIfUnset: true }]);
    expect(ls("agend_prefs_synced")).toBe("1");
    expect(ls("agend_instance_filter")).toBe('{"q":"beta","status":["working"],"cli":[]}');
    expect(nav.navStore.get().filter).toEqual({ q: "beta", status: ["working"], cli: [] });

    // 400 ms debounce flushes nav.filter normally (without onlyIfUnset).
    vi.advanceTimersByTime(400);
    await ticks();
    expect(posts().at(-1)).toEqual({ set: { "nav.filter": { q: "beta", status: ["working"], cli: [] } } });
    expect(hostValues["nav.filter"]).toEqual({ q: "beta", status: ["working"], cli: [] });
  });

  it("migratePrefs deferred by 503 fleet_starting retries once startup finishes", async () => {
    const { prefs, store } = await boot({ storage: { agend_lang: "zh-TW" }, host: {}, starting: true });
    prefs.bootPrefs();
    store.applyStatus({ instances: [], startup: { phase: "starting", ready: 0, total: 2, failed: 0 }, prefs_rev: 0 });
    await ticks();
    expect(ls("agend_prefs_synced")).toBeNull();

    fleetStarting = false;
    store.applyStatus({ instances: [], startup: null, prefs_rev: 0 });
    await ticks();
    expect(ls("agend_prefs_synced")).toBe("1");
    expect(hostValues.lang).toBe("zh-TW");
  });

  it("savePrefsHeld still rejects on 503 fleet_starting while preserving an unrelated pending sidebar filter", async () => {
    const { prefs, nav } = await boot({ storage: { agend_prefs_synced: "1" }, host: { theme: "light" }, starting: true });
    const release = prefs.holdPrefs();
    prefs.savePref("theme", "dark");
    nav.setNavFilter({ status: ["working"] });

    await expect(prefs.savePrefsHeld()).rejects.toThrow("preferences not saved");
    await ticks();
    // Held Settings key reverted on failed explicit Save, while the sidebar filter stayed queued.
    expect(ls("agend_theme")).toBe("light");
    expect(ls("agend_instance_filter")).toBe('{"q":"","status":["working"],"cli":[]}');
    expect(nav.navStore.get().filter).toEqual({ q: "", status: ["working"], cli: [] });

    fleetStarting = false;
    vi.advanceTimersByTime(2000);
    await ticks();
    expect(hostValues["nav.filter"]).toEqual({ q: "", status: ["working"], cli: [] });
    release();
  });

  it("without startup frames (e.g. a guest page), status updates honor Retry-After instead of hammering POST /ui/prefs", async () => {
    const { prefs, store, nav } = await boot({ storage: { agend_prefs_synced: "1" }, starting: true });
    retryAfterHeader = "2";
    prefs.bootPrefs();
    nav.setNavFilter({ status: ["working"] });
    vi.advanceTimersByTime(400);
    await ticks();
    expect(posts()).toHaveLength(1);

    // Repeated status frames without a startup field must not trigger extra POSTs before Retry-After elapses.
    store.applyStatus({ instances: [{ name: "a", status: "running" }] });
    store.applyStatus({ instances: [{ name: "a", status: "running" }, { name: "b", status: "running" }] });
    await ticks();
    expect(posts()).toHaveLength(1);
    expect(ls("agend_instance_filter")).toBe('{"q":"","status":["working"],"cli":[]}');

    fleetStarting = false;
    vi.advanceTimersByTime(2000);
    await ticks();
    expect(posts()).toHaveLength(2);
    expect(hostValues["nav.filter"]).toEqual({ q: "", status: ["working"], cli: [] });
  });

  it("unmigrated local preferences survive an intervening refresh() while !inStep() (during 503 fleet_starting or mid-migration), and invalid 400 keys clear once in step", async () => {
    const oldFilter = { q: "prelogin", status: ["working"], cli: [] };
    const { prefs, store, nav } = await boot({
      storage: {
        agend_lang: "zh-TW",
        agend_instance_filter: JSON.stringify(oldFilter),
        agend_instance_collapsed: '["BadGroup"]',
      },
      host: {},
      starting: true,
    });
    prefs.bootPrefs();
    store.applyStatus({ instances: [], startup: { phase: "starting", ready: 0, total: 2, failed: 0 }, prefs_rev: 0 });
    await ticks();
    expect(ls("agend_prefs_synced")).toBeNull();

    // An intervening refresh() while !inStep() (e.g. from prefs_rev or a failed savePrefsHeld) must NOT wipe unmigrated local prefs.
    expect(await prefs.refresh()).toBe(true);
    expect(ls("agend_instance_filter")).toBe(JSON.stringify(oldFilter));
    expect(ls("agend_lang")).toBe("zh-TW");
    expect(nav.navStore.get().filter).toEqual(oldFilter);

    // Once startup finishes, reject nav.collapsed with 400 (invalid) while accepting lang and nav.filter.
    // Also trigger a refresh() right after lang commits (simulating prefs_rev + 1 mid-migration).
    fleetStarting = false;
    intercept = (method, body) => {
      if (method === "POST" && body?.set?.["nav.collapsed"]) {
        return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: "bad value" }) });
      }
      return undefined;
    };
    store.applyStatus({ instances: [], startup: null, prefs_rev: 0 });
    await ticks(60);

    expect(ls("agend_prefs_synced")).toBe("1");
    expect(hostValues.lang).toBe("zh-TW");
    expect(hostValues["nav.filter"]).toEqual(oldFilter);
    expect(nav.navStore.get().filter).toEqual(oldFilter);
    // The 400-rejected unmigrated key is cleared once the device is marked in step.
    expect(ls("agend_instance_collapsed")).toBeNull();
  });

  it("migratePrefs re-checks pending inside the writes queue so an edit while queued behind another flush is not overwritten by stale local data", async () => {
    const oldFilter = { q: "stale", status: [], cli: [] };
    const { prefs, nav } = await boot({
      storage: { agend_lang: "zh-TW", agend_instance_filter: JSON.stringify(oldFilter) },
      host: {},
    });
    const langPost = held();
    const themePost = held();
    intercept = (method, body) => {
      if (method === "POST" && body?.set?.lang) return langPost.p as Promise<any>;
      if (method === "POST" && body?.set?.theme) return themePost.p as Promise<any>;
      return undefined;
    };

    const migration = prefs.migratePrefs();
    await ticks();

    // Queue an unrelated theme flush onto `writes` behind langPost.
    prefs.savePref("theme", "dark");
    vi.advanceTimersByTime(400);
    await ticks();

    // Release langPost: themePost now starts on `writes`, and migratePrefs queues nav.filter behind themePost.
    hostValues.lang = "zh-TW"; hostRev = 1;
    langPost.release({ ok: true, status: 200, json: async () => ({ values: { ...hostValues }, rev: hostRev, changed: ["lang"] }) });
    await ticks();

    // Before themePost finishes, user edits nav.filter to a new value (inside the 400 ms debounce window).
    nav.setNavFilter({ q: "fresh", status: ["idle"] });

    // Now release themePost: the queued migratePrefs callback for nav.filter must see pending.has("nav.filter") and skip uploading oldFilter!
    hostValues.theme = "dark"; hostRev = 2;
    themePost.release({ ok: true, status: 200, json: async () => ({ values: { ...hostValues }, rev: hostRev, changed: ["theme"] }) });
    expect(await migration).toBe(true);

    // No POST with stale oldFilter should have been sent.
    expect(posts().some((p) => p?.set?.["nav.filter"]?.q === "stale")).toBe(false);
    expect(nav.navStore.get().filter).toEqual({ q: "fresh", status: ["idle"], cli: [] });

    // After 400 ms, flush() sends the user's fresh filter.
    intercept = null;
    vi.advanceTimersByTime(400);
    await ticks();
    expect(hostValues["nav.filter"]).toEqual({ q: "fresh", status: ["idle"], cli: [] });
  });

  it("server STATUS_FACETS accepts every sidebar status facet including 'starting'", async () => {
    const { nav } = await boot({ storage: { agend_prefs_synced: "1" }, host: {} });
    expect(nav.STATUS_FACETS).toContain("starting");
    const parsed = parseWebPrefsPatch({ "nav.filter": { q: "", status: [...nav.STATUS_FACETS], cli: [] } });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.patch.get("nav.filter")).toEqual({ q: "", status: [...nav.STATUS_FACETS], cli: [] });
    }
  });
});
