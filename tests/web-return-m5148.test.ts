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

describe("nothing said around the reconnect is missed (Prism on #5750)", () => {
  /** A server that answers a read by its cursor, with what it held when the read reached it. `hold`: the answer waits. */
  async function talk() {
    const w = world(), said: number[] = [1], held: Array<(fail?: boolean) => void> = [], urls = () => w.fetched.map(f => f.url.replace("/ui/poll?after=", ""));
    let mode: "answer" | "hold" | "refuse" = "answer";
    w.env.fetch = ((url: string) => {
      w.fetched.push({ t: Date.now(), url });
      if (mode === "refuse") return Promise.reject(new TypeError("Failed to fetch"));
      const after = Number(/after=bb-(\d+)/.exec(url)?.[1] ?? 0), last = said.at(-1)!;
      const answer = { status, messages: said.filter(id => id > after).map(id => ({ id })), cursor: `bb-${last}`, deliveries: [], prompts: [], needs: [] };
      const r = { ok: true, status: 200, json: async () => answer };
      return mode === "hold" ? new Promise((ok, no) => held.push(fail => (fail ? no(new TypeError("Failed to fetch")) : ok(r)))) : Promise.resolve(r);
    }) as never;
    const s = S.createStream({ mode: "full", env: w.env }), got: number[] = [], hydration: string[] = [];
    s.on("message", (m: any) => got.push(m.id)); s.on("hydration", (x: string) => hydration.push(x)); s.start();
    w.sources[0].frame("status", status); w.sources[0].frame("message", { id: 1 }, "bb-1"); await flush();
    /** Back after a freeze, message 2 said meanwhile, the immediate read out (its answer made: up to 2) and waiting. */
    const back = async () => { w.show(true); frozen(60_000); said.push(2); mode = "hold"; w.show(false); await vi.advanceTimersByTimeAsync(S.RETURN.settleMs); };
    return { w, s, got, hydration, said, urls, back, mode(m: typeof mode) { mode = m; }, answer: async (fail = false) => { for (const f of held.splice(0)) f(fail); await flush(); await flush(); },
      live: (id: number) => { said.push(id); w.sources.at(-1).frame("message", { id }, `bb-${id}`); } };
  }
  const once = (ids: number[]) => ids.filter((id, i) => ids.indexOf(id) === i);

  it("P1: a live message that arrives while the first read is out does not move the cursor past what was said before the stream listened", async () => {
    const t = await talk(); await t.back();
    t.said.push(3);                                                      // after the read's answer, before the stream listens
    t.w.sources[1].frame("status", status); t.live(4); t.mode("answer"); await t.answer();
    expect(t.urls()).toEqual(["bb-1", "bb-2"]);
    expect(once(t.got)).toEqual([1, 2, 3, 4]);                           // and in the order they were said
    expect(t.hydration.at(-1)).toBe("ok");
    t.live(5); await flush(); expect(t.s.cursor()).toBe("bb-5");         // paid: live messages move the cursor again
  });
  it("P2: the read after the stream listens is part of the catch-up: refused once, it is retried, and only then is it done", async () => {
    const t = await talk(); await t.back(); t.said.push(3);
    t.w.sources[1].frame("status", status); t.mode("refuse"); await t.answer();
    expect([once(t.got), t.hydration.at(-1)]).toEqual([[1, 2], "retrying"]);
    t.live(4); await flush(); expect(t.got).toContain(4);                // between tries a live message is not held back
    t.mode("answer"); await vi.advanceTimersByTimeAsync(1_000);
    expect(t.urls()).toEqual(["bb-1", "bb-2", "bb-2"]);
    expect([[...new Set(t.got)].sort(), t.hydration.at(-1)]).toEqual([[1, 2, 3, 4], "ok"]);
  });
  it("P1+P2: a live message held while the owed read is out, which then fails, does not move the cursor for the retry", async () => {
    const t = await talk(); await t.back(); t.said.push(3);
    t.w.sources[1].frame("status", status); await t.answer();            // the first read's answer; the owed one goes out and waits
    expect(t.urls()).toEqual(["bb-1", "bb-2"]);
    t.live(4); await t.answer(true); expect(t.got).toContain(4);         // it fails: what was held is shown
    t.mode("answer"); await vi.advanceTimersByTimeAsync(1_000);
    expect(t.urls().at(-1)).toBe("bb-2"); expect([...new Set(t.got)].sort()).toEqual([1, 2, 3, 4]);
  });
  it("P2: when its retries are spent it says so, and Retry later still starts from the last read, not from what came live since", async () => {
    const t = await talk(); await t.back(); t.said.push(3);
    t.w.sources[1].frame("status", status); t.mode("refuse"); await t.answer();
    await vi.advanceTimersByTimeAsync(8_000); expect(t.hydration.at(-1)).toBe("failed");
    t.live(4); t.w.sources[1].frame("prompts", []); await flush();
    expect(t.hydration.at(-1)).toBe("failed");                           // the open prompts are current; the messages are not
    t.mode("answer"); await t.s.catchUp();
    expect(t.urls().at(-1)).toBe("bb-2"); expect([[...new Set(t.got)].sort(), t.hydration.at(-1)]).toEqual([[1, 2, 3, 4], "ok"]);
  });
  it("gone and back again before it is paid: the next stream's own read covers it", async () => {
    const t = await talk(); await t.back(); t.said.push(3);
    t.w.sources[1].frame("status", status); t.live(4);
    t.w.show(true); frozen(60_000); t.mode("answer"); t.w.show(false); await vi.advanceTimersByTimeAsync(S.RETURN.settleMs);
    t.w.sources[2].frame("status", status); await flush(); await flush();
    expect(t.urls()[1]).toBe("bb-1"); expect(once(t.got)).toEqual([1, 2, 3, 4]);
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
  it("M-5953: in the background it asks every 30 s, not every 5; shown again it asks at once, once, and every 5 s from then on", async () => {
    const w = world(), s = S.createStream({ mode: "full", transport: "poll", env: w.env }); s.start(); await flush();
    const t0 = Date.now(), from = w.fetched.length; w.show(true); await vi.advanceTimersByTimeAsync(83_000);
    expect(w.fetched.slice(from).map((f) => f.t - t0)).toEqual([30_000, 60_000]);
    const back = Date.now(), n = w.fetched.length; w.show(false); await vi.advanceTimersByTimeAsync(4_000);
    expect(w.fetched.slice(n).map((f) => f.t - back)).toEqual([S.RETURN.settleMs]);
    await vi.advanceTimersByTimeAsync(6_200); expect(w.fetched).toHaveLength(n + 3);
  });
  it("M-5953: away so briefly that no turn was left out: nothing more is asked", async () => {
    const w = world(), s = S.createStream({ mode: "full", transport: "poll", env: w.env }); s.start(); await flush();
    const n = w.fetched.length; w.show(true); await vi.advanceTimersByTimeAsync(3_000); w.show(false);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs + 100); expect(w.fetched).toHaveLength(n);
  });
});

describe("M-5953: the stream blocked while the fleet answers (a proxy that holds it back)", () => {
  /** `ms` on the clock, second by second; every stream opened meanwhile fails before it speaks. */
  async function blocked(w: ReturnType<typeof world>, ms: number) {
    for (let t = 0; t < ms; t += 1000) { for (const es of w.open()) es.onerror?.(); await vi.advanceTimersByTimeAsync(1000); }
  }
  async function polling() {
    const w = world(), s = S.createStream({ mode: "full", env: w.env }); s.start(); await blocked(w, 12_000);
    return { w, s, asked: (from: number, since: number) => w.fetched.slice(from).map((f) => f.t - since) };
  }
  it("seen: it asks every 5 s, as before", async () => {
    const { w } = await polling(), n = w.fetched.length;
    await blocked(w, 30_000); expect(w.fetched.length - n).toBe(6);
  });
  it("hidden: every 30 s, and the stream isn't tried; shown again: the stream is tried and the state asked for at once", async () => {
    const { w, asked } = await polling(); w.show(true);
    const n = w.fetched.length, last = w.fetched.at(-1)!.t, tried = w.sources.length;
    await blocked(w, 80_000);
    expect(asked(n, last)).toEqual([30_000, 60_000]); expect(w.sources.length).toBe(tried);
    const back = Date.now(), m = w.fetched.length; w.show(false);
    expect(w.sources.length, "the stream is tried in the same turn").toBe(tried + 1); expect(w.fetched).toHaveLength(m);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs); expect(asked(m, back)).toEqual([S.RETURN.settleMs]);
  });
  it("the stream back before the page asked: polling is over, and later returns read and check the stream as ever (Prism's review)", async () => {
    const { w } = await polling(); w.show(true); await blocked(w, 40_000);           // turns left out
    w.show(false); const es = w.open().at(-1); es.frame("status", status); await flush();   // it speaks in the turn it is opened
    await vi.advanceTimersByTimeAsync(1000); es.frame("clock", { now: Date.now() });
    w.show(true); await vi.advanceTimersByTimeAsync(5_000); const n = w.fetched.length, back = Date.now(); w.show(false);
    await vi.advanceTimersByTimeAsync(S.RETURN.settleMs);
    expect(w.fetched.slice(n).map((f) => f.t - back), "the return read").toEqual([S.RETURN.settleMs]);
    await vi.advanceTimersByTimeAsync(S.RETURN.streamMs);                              // and nothing heard since: the stream is let go
    expect(es.closed, "the heartbeat check").toBe(true);
  });
  it("the stream up: a hidden page asks nothing, and hears of a new item at once", async () => {
    const { w, s } = await live(), needs: unknown[] = []; s.on("needs", (d: any) => needs.push(d.items)); w.show(true);
    for (let t = 0; t < 60_000; t += 10_000) { w.sources[0].frame("clock", { now: Date.now() }); await vi.advanceTimersByTimeAsync(10_000); }
    w.sources[0].frame("needs", { items: [{ id: "a" }] }); await flush();
    expect(w.fetched).toHaveLength(0); expect(needs).toEqual([[{ id: "a" }]]); expect(w.open()).toHaveLength(1);
  });
});
