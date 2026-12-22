/**
 * M-5148: a page shown again after its connection went quiet (a phone froze it in the background) reads what it missed at
 * once, instead of after its 30 s silence limit or its next poll. The real createStream with a fake EventSource, fetch,
 * document and clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const status = { instances: [] };
function world() {
  const sources: any[] = [], fetched: Array<{ t: number; url: string }> = [], waiting: Array<(v: unknown) => void> = [];
  let hang = false, down = false, body: any = { status, messages: [], cursor: "bb-1", deliveries: [], prompts: [], needs: [] };
  class ES {
    listeners: Record<string, Function> = {}; onerror: Function | null = null; closed = false;
    constructor(readonly url: string) { sources.push(this); }
    addEventListener(n: string, f: Function) { this.listeners[n] = f; }
    close() { this.closed = true; }
    frame(n: string, data: unknown, lastEventId?: string) { this.listeners[n]?.({ data: JSON.stringify(data), lastEventId }); }
  }
  const on: Function[] = [];
  const document = { hidden: false, addEventListener: (_n: string, f: Function) => { on.push(f); }, removeEventListener() {} };
  const show = (hidden: boolean) => { document.hidden = hidden; for (const f of on) f(); };
  const ok = (b: unknown) => ({ ok: true, status: 200, json: async () => b });
  const env = {
    EventSource: ES, document, console, performance: { now: () => Date.now() }, random: () => 1,
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms), clearTimeout: (h: any) => clearTimeout(h),
    setInterval: (f: () => void, ms: number) => setInterval(f, ms), clearInterval: (h: any) => clearInterval(h),
    fetch: (url: string) => { fetched.push({ t: Date.now(), url }); if (down) return Promise.reject(new TypeError("Failed to fetch"));
      return hang ? new Promise(r => waiting.push(r)) : Promise.resolve(ok(body)); },
  };
  return { env, sources, fetched, show, open: () => sources.filter(s => !s.closed),
    hang(v: boolean) { hang = v; }, down(v: boolean) { down = v; }, body(b: object) { body = { ...body, ...b }; },
    release(b: object = {}) { for (const r of waiting.splice(0)) r(ok({ ...body, ...b })); } };
}
/** The page frozen for `ms`: the clock moves, no timer runs (what a phone does to a page in the background). */
const frozen = (ms: number) => vi.setSystemTime(Date.now() + ms);
const flush = () => vi.advanceTimersByTimeAsync(0);
let S: any;
beforeEach(async () => { vi.useFakeTimers(); S = await import("/assets/app-stream.js"); });
afterEach(() => { vi.useRealTimers(); });
async function live() {
  const w = world(), s = S.createStream({ mode: "full", env: w.env }), got: unknown[] = [];
  s.on("message", (m: any) => got.push(m.id)); s.start();
  w.sources[0].frame("status", status); w.sources[0].frame("message", { id: 1 }, "bb-1"); await flush();
  return { w, s, got };
}

describe("back after a freeze, on the live stream", () => {
  it("lets the dead connection go, asks for what it missed after a short settle, and opens a new one", async () => {
    const { w, got } = await live();
    w.show(true); frozen(10 * 60_000); w.body({ messages: [{ id: 2 }], cursor: "bb-2" });
    const back = Date.now(); w.show(false);
    expect(w.sources[0].closed).toBe(true);
    expect(w.fetched).toHaveLength(0);                                  // not in the turn that woke the page
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs);
    expect(w.fetched).toEqual([{ t: back + S.RETURN.settleMs, url: "/ui/poll?after=bb-1" }]);
    expect(got).toEqual([1, 2]);                                        // before the new stream has said anything
    expect(w.open()).toHaveLength(1);
  });
  it("frames of the dead connection still queued as the page wakes are not drawn", async () => {
    const { w, s } = await live(); const seen: unknown[] = []; s.on("status", (d: unknown) => seen.push(d));
    w.show(true); frozen(60_000); w.show(false);
    w.sources[0].frame("status", { instances: ["old"] }); await flush();
    expect(seen).toEqual([]);
  });
  it("a message said while the first read was out, before the new stream listened, still comes", async () => {
    const { w, got } = await live();
    w.show(true); frozen(60_000); w.hang(true); w.show(false);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs);               // the read is out, its answer made without message 3
    w.hang(false); w.body({ messages: [{ id: 3 }], cursor: "bb-3" });
    w.sources[1].frame("status", status);                               // the stream listens from here
    w.release({ messages: [{ id: 2 }], cursor: "bb-2" }); await flush(); await flush();
    expect(got).toEqual([1, 2, 3]);
    expect(w.fetched.map(f => f.url)).toEqual(["/ui/poll?after=bb-1", "/ui/poll?after=bb-2"]);
  });
  it("a first read that hangs is asked once more, then left to the stream", async () => {
    const { w } = await live();
    w.show(true); frozen(60_000); w.hang(true); w.show(false);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs + S.RETURN.readMs);
    expect(w.fetched).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(S.RETURN.readMs + 1000);
    expect(w.fetched).toHaveLength(2);
  });
  it("the server still away: no failed state, no poll loop; the reconnect backoff goes on", async () => {
    const { w, s } = await live(); const hydration: unknown[] = []; s.on("hydration", (x: unknown) => hydration.push(x));
    w.show(true); frozen(60_000); w.down(true); w.show(false);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs);
    w.sources[1].onerror?.(); await vi.advanceTimersByTimeAsync(500);
    expect(hydration).toEqual([]);
    expect(s.connection()).toBe("reconnecting");
    const reads = w.fetched.length; await vi.advanceTimersByTimeAsync(300);
    expect(w.fetched).toHaveLength(reads);
  });
  it("away too briefly to know: it asks at once, keeps the stream, and lets go once the next heartbeat is overdue", async () => {
    const { w, got } = await live();
    await vi.advanceTimersByTimeAsync(1_000); w.show(true); frozen(8_000); w.body({ messages: [{ id: 2 }], cursor: "bb-2" }); w.show(false);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs);
    expect([got, w.open().length, w.sources.length]).toEqual([[1, 2], 1, 1]);
    await vi.advanceTimersByTimeAsync(5_800); expect(w.sources).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(400);                             // 15 s since the last heartbeat (an answered poll is no heartbeat)
    expect([w.sources.length, w.sources[0].closed, w.open().length]).toEqual([2, true, 1]);
  });
  it("away briefly on a connection that lives: one read, and its stream is kept", async () => {
    const { w } = await live(); w.show(true); await vi.advanceTimersByTimeAsync(8_000); w.show(false);
    await vi.advanceTimersByTimeAsync(2_000);
    for (let i = 0; i < 4; i++) { w.sources[0].frame("status", status); await vi.advanceTimersByTimeAsync(10_000); }
    expect([w.sources.length, w.fetched.length]).toEqual([1, 1]);
  });
  it("a glance away asks nothing", async () => {
    const { w } = await live(); w.show(true); await vi.advanceTimersByTimeAsync(1_500); w.show(false); await vi.advanceTimersByTimeAsync(5_000);
    expect([w.sources.length, w.fetched.length]).toEqual([1, 0]);
  });
  it("a tab that kept hearing its heartbeats in the background keeps its stream when shown, however long it was away", async () => {
    const { w } = await live(); w.show(true);
    for (let i = 0; i < 30; i++) { await vi.advanceTimersByTimeAsync(10_000); w.sources[0].frame("status", status); }
    await vi.advanceTimersByTimeAsync(9_000); w.show(false); await vi.advanceTimersByTimeAsync(1_000); w.sources[0].frame("status", status);
    await vi.advanceTimersByTimeAsync(9_000);
    expect([w.sources.length, w.fetched.length]).toEqual([1, 1]);
  });
  it("gone again before the settle ends (pagehide): nothing is asked; back from the back-forward cache it reads at once", async () => {
    const { w, s } = await live();
    w.show(true); frozen(60_000); w.show(false); s.suspend();
    await vi.advanceTimersByTimeAsync(5_000);
    expect([w.open().length, w.fetched.length]).toEqual([0, 0]);
    s.resume(); await flush();
    expect([w.open().length, w.fetched.length]).toEqual([1, 1]);
  });
  it("an ended session and a closed page stay so", async () => {
    const { w, s } = await live(); s.close();
    w.show(true); frozen(60_000); w.show(false); await vi.advanceTimersByTimeAsync(1_000);
    expect([w.sources.length, w.fetched.length]).toEqual([1, 0]);
  });
});

describe("back after a freeze, on a temporary link (polling)", () => {
  it("polls at once, not at the next tick, and keeps one loop", async () => {
    const w = world(), s = S.createStream({ mode: "full", transport: "poll", env: w.env }); s.start(); await flush();
    expect(w.fetched).toHaveLength(1);
    w.show(true); frozen(60_000); const back = Date.now(); w.show(false);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs);
    expect(w.fetched.at(-1)!.t).toBe(back + S.RETURN.settleMs);
    const n = w.fetched.length; await vi.advanceTimersByTimeAsync(10_000);
    expect(w.fetched).toHaveLength(n + 2);
    expect(w.sources).toHaveLength(0);
  });
  it("a tab that kept polling in the background does not poll again", async () => {
    const w = world(), s = S.createStream({ mode: "full", transport: "poll", env: w.env }); s.start(); await flush();
    w.show(true); await vi.advanceTimersByTimeAsync(23_000); const n = w.fetched.length; w.show(false);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs + 100);
    expect(w.fetched).toHaveLength(n);
  });
});
