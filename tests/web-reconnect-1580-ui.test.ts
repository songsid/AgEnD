/**
 * #1580, the page's side: while the app's stream is reconnecting, the shell says so (with when the next try is) instead
 * of showing a silent stale page, and the View's polls (the pane every 0.8 s, the roster every 5 s) skip their turn —
 * no read storm through a relay while the fleet restarts. Real modules in the mini DOM.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, h, type AppPage } from "./helpers/app-harness.js";

const g = globalThis as any;
let p: AppPage;
let requests: string[] = [];
let appStore: any, view: any, shell: any;

async function flush(turns = 4) {
  for (let i = 0; i < turns; i++) await vi.advanceTimersByTimeAsync(1);
}
async function drain<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  const markDone = () => { done = true; };
  promise.then(markDone, markDone);
  for (let i = 0; i < 64 && !done; i++) await vi.advanceTimersByTimeAsync(1);
  return promise;
}

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/view/alpha", storage: { agend_tour_done: "1" } });
  g.fetch = async (u: string) => {
    requests.push(u);
    if (u === "/api/profiles") return { ok: true, status: 200, json: async () => [{ instance_name: "alpha", status: "running", backend: "codex", tags: [], has_avatar: false }] };
    if (u.startsWith("/api/pane/")) return { ok: true, status: 200, headers: { get: () => null }, text: async () => "" };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  g.getComputedStyle = () => ({ paddingLeft: "0", paddingRight: "0", paddingTop: "0", paddingBottom: "0", fontFamily: "monospace", fontSize: "1px", lineHeight: "1.2" });
  ({ appStore } = await import("/assets/app-store.js"));
  view = await import("/assets/panel-view.js");
  shell = await import("/assets/app-shell.js");
});
beforeEach(() => {
  requests = [];
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(Date.parse("2026-12-14T12:00:00Z"));
});
afterEach(async () => {
  await drain(p.unmount());
  await flush(2);
  vi.useRealTimers();
});
afterAll(async () => { await p.unmount(); p.restore(); appStore.set({ connection: "connecting", retryAt: undefined }); for (const k of ["fetch", "getComputedStyle"]) delete g[k]; });
const panes = () => requests.filter(u => u.startsWith("/api/pane/")).length;
const rosters = () => requests.filter(u => u === "/api/profiles").length;

describe("the View while the fleet is unreachable", () => {
  it("the pane and roster reads skip their turns while reconnecting, and resume once it is live again", async () => {
    appStore.set({ connection: "live" });
    await drain(p.mount(h(view.ViewPanel, { route: { panel: "view", instance: "alpha" }, navKey: "view:alpha|1|en" })));
    await vi.advanceTimersByTimeAsync(800); await flush();
    expect(panes(), "live: mount + first 0.8 s pane poll").toBeGreaterThanOrEqual(2);
    expect(rosters(), "live: initial roster read").toBeGreaterThanOrEqual(1);
    appStore.set({ connection: "reconnecting" });
    requests = [];
    // Advance past both the 0.8 s pane poll and the 5 s roster poll.
    await vi.advanceTimersByTimeAsync(5_000); await flush();
    expect(requests, "reconnecting: nothing").toEqual([]);
    appStore.set({ connection: "live" });
    await vi.advanceTimersByTimeAsync(5_000); await flush();
    expect(panes(), "live again: pane reads resume").toBeGreaterThanOrEqual(1);
    expect(rosters(), "live again: roster reads resume").toBeGreaterThanOrEqual(1);
  });
});

describe("the connection line", () => {
  it("reconnecting: it says the fleet may be restarting, and when the next try is", async () => {
    const line = () => p.root.querySelector(".conn .notice-detail")?.textContent?.trim() ?? null;
    appStore.set({ connection: "reconnecting", retryAt: performance.now() + 12_000, ready: true, instances: [] });
    await drain(p.mount(h(shell.Shell, { panels: new Map(), onNewInstance() {} })));
    await flush();
    expect(line()).toBe("Can't reach AgEnD — it may be restarting. Trying again in 12 s.");
    await vi.advanceTimersByTimeAsync(1_000); await flush();
    expect(line()).toBe("Can't reach AgEnD — it may be restarting. Trying again in 11 s.");
    appStore.set({ retryAt: performance.now() - 1 });
    await vi.advanceTimersByTimeAsync(1_000); await flush();
    expect(line()).toBe("Can't reach AgEnD — it may be restarting. Reconnecting…");
    appStore.set({ connection: "ended" });
    await flush();
    expect(line(), "ended: agend-auth.js's banner says it, not this line").toBeNull();
    appStore.set({ connection: "live" });
    await flush();
    expect(line()).toBeNull();
  });
});
