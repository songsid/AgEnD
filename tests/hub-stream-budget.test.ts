import { AsyncLocalStorage } from "node:async_hooks";
import { expect, it, vi } from "vitest";
import type { ServerResponse } from "node:http";
import { StreamBudget, StreamTurns, retainedBytes } from "../src/hub/stream-budget.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

it("bounds per-client and aggregate bytes and releases stalled writes exactly once", () => {
  const budget = new StreamBudget();
  const unit = 2 * 1024 * 1024;
  const clients = Array.from({ length: 17 }, () => budget.client());
  const held = clients.slice(0, 16).map(c => c.reserve(unit));
  expect(held.every(Boolean)).toBe(true);
  expect(clients[16]!.reserve(1)).toBeUndefined();
  clients[0]!.close();
  held[0]!();
  expect(clients[1]!.reserve(1)).toBeUndefined();
  expect(retainedBytes({ text: "提問" })).toBeGreaterThanOrEqual(6);
  let flush!: () => void;
  const blocked = { write(_s: string, cb: () => void) { flush = cb; return false; } } as ServerResponse;
  expect(clients[16]!.write(blocked, "提問")).toBe(false);
  expect(budget.pending).toBe(15 * unit + 6);
  for (const c of clients) c.close();
  flush();
  expect(budget.pending).toBe(0);
});

it("yields to I/O between subscribers and skips cancelled work without delaying peers", async () => {
  const turns = new StreamTurns("heartbeat"), order: number[] = [];
  const controller = new AbortController(), cancelled = new AbortController();
  const first = turns.run(controller.signal, async () => { order.push(1); });
  setImmediate(() => order.push(2));
  const abort = turns.run(cancelled.signal, async () => { order.push(-1); });
  const last = turns.run(controller.signal, async () => { order.push(3); });
  cancelled.abort();
  await Promise.all([first, abort, last]);
  expect(order).toEqual([1, 2, 3]);
});

it("shares session capacity across room and notice streams and closes both on a stale heartbeat", async () => {
  const rig = await s3bRig();
  const listeners = new Set<() => void>();
  const stop = new AbortController();
  const timers = vi.spyOn(globalThis, "setInterval");
  try {
    const admin = await rig.signIn("admin");
    rig.httpDeps.groupHttp = {} as NonNullable<typeof rig.httpDeps.groupHttp>;
    rig.httpDeps.pairingNotices = {
      forSession: async () => [],
      subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); },
    } as unknown as typeof rig.httpDeps.pairingNotices;
    await rig.restartHttp();
    const open = (path: string) => fetch(rig.base + "/hub/v1/" + path + "/events",
      { headers: { Cookie: admin.cookie }, signal: stop.signal });
    const streams = await Promise.all(["rooms", "notices", "rooms", "notices"].map(open));
    expect(streams.map(s => s.status)).toEqual([200, 200, 200, 200]);
    for (const path of ["rooms", "notices"]) {
      const denied = await open(path);
      expect(denied.status).toBe(429);
      await denied.text();
    }
    expect(listeners.size).toBe(2);
    const readers = streams.map(s => s.body!.getReader());
    await Promise.all(readers.map(r => r.read()));
    rig.disable();
    for (const [fn, ms] of timers.mock.calls) if (ms === 15_000 && typeof fn === "function") fn();
    expect((await Promise.all(readers.map(r => r.read()))).every(chunk => chunk.done)).toBe(true);
    expect(listeners.size).toBe(0);
  } finally {
    timers.mockRestore();
    stop.abort();
    await rig.close();
  }
});

it("batches up to four small projections, paces large bursts, then restores batching", async () => {
  const turns = new StreamTurns("projection");
  async function burst(count: number, expire = false) {
    let starts = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => expire && starts ? 9 : 0);
    try {
      const tasks = Array.from({ length: count }, () =>
        turns.run(new AbortController().signal, async () => { starts++; }));
      const first = await new Promise<number>(resolve => setImmediate(() => resolve(starts)));
      await Promise.all(tasks);
      expect(starts).toBe(count);
      return first;
    } finally { clock.mockRestore(); }
  }
  expect(await burst(60, true)).toBe(4);
  expect(await burst(63, true)).toBe(4);
  expect(await burst(64, true)).toBe(1);
  expect(await burst(64)).toBe(4);
  expect(await burst(4, true)).toBe(4);
});

it("keeps each subscriber's context and continues the batch after a failed projection", async () => {
  const scope = new AsyncLocalStorage<number>();
  const turns = new StreamTurns("projection");
  const seen: number[] = [];
  const results = await Promise.allSettled([1, 2, 3].map(id => scope.run(id, () =>
    turns.run(new AbortController().signal, async () => {
      seen.push(scope.getStore()!);
      if (id === 2) throw Error("closed");
    }))));
  expect(seen).toEqual([1, 2, 3]);
  expect(results.map(r => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
});
