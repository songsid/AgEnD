/** Active GET deadlines include headers and body. Inert transports, fake time; no account or network. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page } from "./helpers/app-harness.js";
let clients: any;
const reply = (body: any = {}, status = 200) => ({ ok: status === 200, status, headers: new Headers(), json: async () => body });
const flush = async () => { await vi.advanceTimersByTimeAsync(0); };
beforeAll(async () => { const p = page(); clients = await import("/ui/js/hub-client.js"); p.restore(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
function fixture(timeout = 100) {
  const signals: AbortSignal[] = []; let calls = 0, release!: (v: any) => void;
  const fetchImpl = vi.fn(async (_path: string, init: any) => {
    if (++calls === 1) { signals.push(init.signal); return await new Promise(r => { release = r; }); }
    return reply({ version: calls });
  });
  return { client: clients.createHubWebClient({ fetchImpl, readTimeoutMs: timeout }), signals, fetchImpl, release: (v: any) => release(v) };
}
describe("whole-attempt read deadlines", () => {
  it("aborts a held fetch without blocking peer slots or retrying the timed-out GET", async () => {
    vi.useFakeTimers(); const f = fixture(), seen: any[] = [];
    f.client.adminOverview().then((r: any) => seen.push(r)); f.client.groupPolicy().then((r: any) => seen.push(r));
    await flush(); await vi.advanceTimersByTimeAsync(99);
    // Peer read completes immediately on a free slot while the held read waits for its deadline.
    expect(seen).toEqual([expect.objectContaining({ ok: true, version: 2 })]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual([expect.objectContaining({ ok: true, version: 2 }), expect.objectContaining({ ok: false, status: 0, code: "unreachable", timedOut: true })]);
    expect(f.signals[0]?.aborted).toBe(true); expect(f.fetchImpl).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
  });
  it("the deadline also covers a body that never completes after headers arrive", async () => {
    vi.useFakeTimers(); let finish!: (v: any) => void, signal!: AbortSignal, n = 0;
    const fetchImpl = vi.fn(async (_path: string, init: any) => ++n === 1
      ? (signal = init.signal, { ...reply(), json: () => new Promise(r => { finish = r; }) }) : reply({ next: true }));
    const c = clients.createHubWebClient({ fetchImpl, readTimeoutMs: 100 }), seen: any[] = [];
    c.adminOverview().then((r: any) => seen.push(r)); c.rooms().then((r: any) => seen.push(r)); await flush();
    await vi.advanceTimersByTimeAsync(100); expect(seen).toHaveLength(2);
    expect(seen.find(r => r.code === "unreachable")).toMatchObject({ code: "unreachable", timedOut: true });
    expect(signal.aborted).toBe(true);
    finish({ privateOldData: true }); await flush(); expect(seen).toHaveLength(2);
    expect(seen.find(r => r.ok)).toMatchObject({ ok: true, next: true });
  });
  it("a late timed-out 401 body cannot end the current session or drain its next queued read", async () => {
    vi.useFakeTimers(); let finish!: (v: any) => void, n = 0;
    const c = clients.createHubWebClient({ readTimeoutMs: 100, fetchImpl: vi.fn(async () => ++n === 1 ? { ...reply({}, 401), json: () => new Promise(r => { finish = r; }) } : reply({ next: true })) });
    const ended = vi.fn(), seen: any[] = []; c.onSignedOut(ended); c.adminOverview().then((r: any) => seen.push(r));
    await flush(); await vi.advanceTimersByTimeAsync(100); expect(seen).toHaveLength(1);
    finish({ code: "denied" }); await flush(); expect(ended).not.toHaveBeenCalled(); expect(await c.rooms()).toMatchObject({ ok: true, next: true });
  });
  it("a normal response just before the budget completes and cleans the timer", async () => {
    vi.useFakeTimers(); const f = fixture(); const read = f.client.adminOverview(); await flush(); await vi.advanceTimersByTimeAsync(99);
    f.release(reply({ healthy: true })); await flush(); expect(await read).toMatchObject({ ok: true, healthy: true });
    expect(f.signals[0]?.aborted).toBe(false); expect(vi.getTimerCount()).toBe(0);
    await f.client.signIn("admin", "fixture-only"); expect(f.signals[0]?.aborted).toBe(false);
  });
  it.each([undefined, Infinity])("the default/invalid override %s uses a finite120s UI budget", async budget => {
    vi.useFakeTimers(); const seen: any[] = [], fetchImpl = vi.fn(async () => await new Promise(() => {}));
    const c = clients.createHubWebClient({ fetchImpl, ...(budget === undefined ? {} : { readTimeoutMs: budget }) });
    c.adminOverview().then((r: any) => seen.push(r)); await flush(); await vi.advanceTimersByTimeAsync(119999); expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(1); expect(seen).toEqual([expect.objectContaining({ code: "unreachable", timedOut: true })]);
  });
  it("queue wait beyond four active slots is not charged against the 5th read's own attempt budget", async () => {
    vi.useFakeTimers(); const releases: Array<(v: any) => void> = [];
    const fetchImpl = vi.fn(async () => await new Promise(r => { releases.push(r); }));
    const c = clients.createHubWebClient({ fetchImpl, readTimeoutMs: 100 }), seen: any[] = [];
    const fifth = new AbortController();
    c.adminOverview().then((r: any) => seen.push({ k: 1, r }));
    c.groupPolicy().then((r: any) => seen.push({ k: 2, r }));
    c.enrolmentCodes().then((r: any) => seen.push({ k: 3, r }));
    c.thisHub().then((r: any) => seen.push({ k: 4, r }));
    c.directorySettings(fifth.signal).then((r: any) => seen.push({ k: 5, r }));
    await flush(); expect(fetchImpl).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(99);
    // Free slot #2 out of order right before deadline; the 5th read enters and gets its full 100 ms budget.
    releases[1]!(reply({ slot: 2 })); await flush();
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(99);
    expect(seen.find(x => x.k === 5)).toBeUndefined();
    releases[4]!(reply({ healthy: true })); await flush();
    expect(seen.find(x => x.k === 5)?.r).toMatchObject({ ok: true, healthy: true });
  });
});

describe("cancellation, four bounded GET slots, and pending-only sharing", () => {
  it("queued caller abort beyond four active slots settles promptly without sending that read or jumping past held predecessors", async () => {
    vi.useFakeTimers(); const releases: Array<(v: any) => void> = [];
    const fetchImpl = vi.fn(async (path: string) => releases.length < 4 ? await new Promise(r => { releases.push(r); }) : reply({ path }));
    const c = clients.createHubWebClient({ fetchImpl, readTimeoutMs: 100 }), caller = new AbortController(), seen: any[] = [];
    c.adminOverview(); c.groupPolicy(); c.enrolmentCodes(); c.thisHub();
    c.directorySettings(caller.signal).then((r: any) => seen.push(r));
    c.rooms();
    await flush(); expect(fetchImpl).toHaveBeenCalledTimes(4);
    caller.abort(); await flush();
    expect(seen).toHaveLength(1); expect(seen[0]).toMatchObject({ code: "unreachable" });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(fetchImpl.mock.calls[4]?.[0]).toBe("/hub/v1/rooms");
  });
  it("active caller abort cancels its real child signal and admits the 5th queued read immediately", async () => {
    vi.useFakeTimers(); const signals: AbortSignal[] = [], releases: Array<(v: any) => void> = [];
    const fetchImpl = vi.fn(async (path: string, init: any) => {
      signals.push(init.signal);
      if (releases.length < 4) return await new Promise(r => { releases.push(r); });
      return reply({ path });
    });
    const c = clients.createHubWebClient({ fetchImpl, readTimeoutMs: 100 }), caller = new AbortController(), seen: any[] = [];
    c.directorySettings(caller.signal).then((r: any) => seen.push(r));
    c.adminOverview(); c.groupPolicy(); c.enrolmentCodes();
    c.rooms().then((r: any) => seen.push(r));
    await flush(); expect(fetchImpl).toHaveBeenCalledTimes(4);
    caller.abort(); await flush();
    expect(seen).toHaveLength(2); expect(signals[0]?.aborted).toBe(true);
    expect(seen[1]).toMatchObject({ ok: true, path: "/hub/v1/rooms" });
    for (const r of releases.slice(1)) r(reply({}));
    await flush(); expect(vi.getTimerCount()).toBe(0);
  });
  it("out-of-order completions admit queued reads in FIFO order while keeping max in-flight at four", async () => {
    let active = 0, maxActive = 0;
    const order: string[] = [], resolvers = new Map<string, (v: any) => void>();
    const fetchImpl = vi.fn(async (path: string) => {
      active++; maxActive = Math.max(maxActive, active); order.push(path);
      return await new Promise(r => { resolvers.set(path, v => { resolvers.delete(path); active--; r(v); }); });
    });
    const c = clients.createHubWebClient({ fetchImpl });
    const flushMicros = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    const p1 = c.adminOverview(), p2 = c.groupPolicy(), p3 = c.enrolmentCodes(), p4 = c.thisHub(), p5 = c.rooms(), p6 = c.companyJoinSettings();
    await flushMicros();
    expect(maxActive).toBe(4); expect(active).toBe(4); expect(order).toHaveLength(4);
    // Finish 3rd active request first; 5th queued request enters immediately.
    resolvers.get("/hub/v1/admin/enrolment-codes")!(reply({ k: 3 }));
    await flushMicros();
    expect(order[4]).toBe("/hub/v1/rooms"); expect(maxActive).toBe(4);
    // Finish 1st active request; 6th queued request enters next.
    resolvers.get("/hub/v1/admin/overview")!(reply({ k: 1 }));
    await flushMicros();
    expect(order[5]).toBe("/hub/v1/admin/company-join"); expect(maxActive).toBe(4);
    for (const fn of [...resolvers.values()]) fn(reply({ ok: true }));
    await Promise.all([p1, p2, p3, p4, p5, p6]);
    expect(active).toBe(0); expect(maxActive).toBe(4);
  });
  it("overload 429 backoff retains the active slot so queued reads do not pile onto an overloaded server", async () => {
    vi.useFakeTimers();
    let overloaded = true;
    const fetchImpl = vi.fn(async (path: string) => overloaded ? reply({ code: "backpressure" }, 429) : reply({ path }));
    const c = clients.createHubWebClient({ fetchImpl, readTimeoutMs: 100 });
    const reads = [c.adminOverview(), c.groupPolicy(), c.enrolmentCodes(), c.thisHub(), c.rooms()];
    await flush();
    // 4 active reads received 429 and are backing off; 5th read stays queued (never sent during overload).
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(fetchImpl.mock.calls.map(x => x[0])).not.toContain("/hub/v1/rooms");
    overloaded = false;
    await vi.advanceTimersByTimeAsync(500);
    const settled = await Promise.all(reads);
    expect(settled.every(r => r.ok)).toBe(true);
    expect(fetchImpl.mock.calls.map(x => x[0])).toContain("/hub/v1/rooms");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("coalesced callers share one attempt/deadline; a later explicit read is fresh", async () => {
    vi.useFakeTimers(); const f = fixture(), first = f.client.adminOverview(), second = f.client.adminOverview(), seen: any[] = [];
    expect(first).toBe(second); first.then((r: any) => seen.push(r)); second.then((r: any) => seen.push(r));
    await flush(); await vi.advanceTimersByTimeAsync(100); expect(seen).toHaveLength(2); expect(seen.every(r => r.code === "unreachable")).toBe(true); expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    expect(await f.client.adminOverview()).toMatchObject({ version: 2 });
  });
  it("separate caller signals do not coalesce: cancelling one cannot cancel its peer", async () => {
    vi.useFakeTimers(); const f = fixture(), a = new AbortController(), b = new AbortController(), seen: any[] = [];
    f.client.directorySettings(a.signal).then((r: any) => seen.push(r)); f.client.directorySettings(b.signal).then((r: any) => seen.push(r)); await flush(); a.abort(); await flush();
    expect(seen).toHaveLength(2); expect(seen.find(r => r.ok)).toMatchObject({ ok: true }); expect(seen.find(r => !r.ok)).toMatchObject({ code: "unreachable" }); expect(b.signal.aborted).toBe(false); expect(f.fetchImpl).toHaveBeenCalledTimes(2);
  });
  it.each(["signIn", "signOut", "other401"])("%s retires active and queued reads across all four slots promptly and resets slots for successor session", async action => {
    vi.useFakeTimers(); const signals: AbortSignal[] = []; let retired = false;
    const fetchImpl = vi.fn(async (_path: string, init: any) => init.method === "GET"
      ? (retired ? reply({ fresh: true }) : (signals.push(init.signal), await new Promise(() => {})))
      : reply(action === "other401" ? { code: "denied" } : { csrf: "successor" }, action === "other401" ? 401 : 200));
    const c = clients.createHubWebClient({ fetchImpl, readTimeoutMs: 100 }), seen: any[] = [];
    c.adminOverview().then((r: any) => seen.push(r)); c.groupPolicy().then((r: any) => seen.push(r));
    c.enrolmentCodes().then((r: any) => seen.push(r)); c.thisHub().then((r: any) => seen.push(r));
    c.rooms().then((r: any) => seen.push(r)); // 5th queued behind 4 active
    await flush(); expect(signals).toHaveLength(4);
    retired = true;
    if (action === "signIn") await c.signIn("admin", "fixture-only"); else if (action === "signOut") await c.signOut(); else await c.createPairing("colleague");
    await flush(); expect(seen).toHaveLength(5); expect(seen.every(r => r.status === 401 && r.code === "unauthenticated")).toBe(true);
    expect(signals.every(s => s.aborted)).toBe(true); expect(vi.getTimerCount()).toBe(0);
    // Successor session gets clean slots immediately.
    expect(await c.rooms()).toMatchObject({ ok: true, fresh: true });
  });
  it("caller abort during429 backoff clears the wait and never sends another attempt", async () => {
    vi.useFakeTimers(); const caller = new AbortController(), seen: any[] = [];
    const fetchImpl = vi.fn(async (path: string) => path.includes("directory") ? reply({ code: "backpressure" }, 429) : reply({ next: true }));
    const c = clients.createHubWebClient({ fetchImpl, readTimeoutMs: 100 }); c.directorySettings(caller.signal).then((r: any) => seen.push(r)); c.rooms().then((r: any) => seen.push(r));
    await flush(); caller.abort(); await flush(); expect(seen).toHaveLength(2); expect(fetchImpl).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
  });
  it("a server refusal cannot impersonate the client-only timeout marker", async () => {
    vi.useFakeTimers();
    const c = clients.createHubWebClient({ readTimeoutMs: 100, fetchImpl: async () => reply({ code: "denied", timedOut: true }, 403) });
    const result = await c.adminOverview(); expect(result).toMatchObject({ ok: false, status: 403, code: "denied" });
    expect(result).not.toHaveProperty("timedOut"); expect(vi.getTimerCount()).toBe(0);
  });
  it("writes have no new timeout or replay", async () => {
    vi.useFakeTimers(); let release!: (v: any) => void;
    const fetchImpl = vi.fn((_path: string, init: any) => { expect(init.signal).toBeUndefined(); return new Promise(r => { release = r; }); });
    const c = clients.createHubWebClient({ fetchImpl, readTimeoutMs: 100 }), seen: any[] = []; c.createPairing("colleague").then((r: any) => seen.push(r));
    await vi.advanceTimersByTimeAsync(600000); expect(seen).toEqual([]); expect(fetchImpl).toHaveBeenCalledTimes(1); release(reply({ ok: true })); await flush(); expect(seen).toHaveLength(1);
  });
});
