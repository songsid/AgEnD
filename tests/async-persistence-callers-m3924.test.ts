import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { OrderedAtomicFileWriter } from "../src/atomic-write-async.js";
import { TelegramAdapter } from "../src/channel/adapters/telegram.js";
import { ParkedNotices } from "../src/parked-notices.js";

const roots: string[] = [];
function target() { const dir = mkdtempSync(join(tmpdir(), "agend-persistence-")); roots.push(dir); return join(dir, "state.json"); }
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("Telegram fences receive and stops polling immediately, preserves a lower floor, and drains before completing", async () => {
  const file = target(), blocked = gate(), entered = gate(); let syncs = 0;
  const writer = new OrderedAtomicFileWriter(file, { sync: async handle => {
    if (++syncs === 1) { entered.release(); await blocked.promise; } await handle.sync();
  } });
  // Prototype-only IO seam: no bot, socket, fleet, CLI or native process is started.
  const adapter = Object.assign(Object.create(TelegramAdapter.prototype), {
    id: "fixture", stopped: false, pollingReady: true, pollingGeneration: 4, receiveStop: null,
    lastUpdateId: 900, floorBotId: 123, floorRecordedAt: 10, floorWriter: writer,
    lastUpdateIdFile: () => file, bot: { stop: vi.fn(async () => {}) },
  });
  const first = adapter.writeFloor(); await entered.promise;
  adapter.lastUpdateId = 12;
  const reset = adapter.writeFloor();
  const stop = adapter.stopReceiving();
  expect(adapter.stopped).toBe(true); expect(adapter.pollingGeneration).toBe(5);
  expect(adapter.bot.stop).toHaveBeenCalledOnce();
  let complete = false; void stop.then(() => { complete = true; });
  await new Promise(resolve => setImmediate(resolve)); expect(complete).toBe(false);
  expect(adapter.stopReceiving()).toBe(stop);
  blocked.release(); await Promise.all([first, reset, stop]);
  expect(adapter.bot.stop).toHaveBeenCalledOnce();
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ update_id: 12, bot_id: 123, recorded_at: 10 });
});

it("concurrent notice places serialize complete snapshots and dispose drains accepted work", async () => {
  const file = target(), blocked = gate(), entered = gate(); let syncs = 0, next = 0;
  const post = vi.fn(async () => ({ adapterId: "fixture", chatId: "chat", messageId: String(++next) }));
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const notices = new ParkedNotices({ file, logger: logger as any, post, adapterFor: () => undefined,
    resolvedText: () => "resolved", render: (_row, text) => text });
  (notices as any).writes = new OrderedAtomicFileWriter(file, { mode: 0o600, sync: async handle => {
    if (++syncs === 1) { entered.release(); await blocked.promise; } await handle.sync();
  } });
  const topic = notices.show("agent", "topic", "held"), general = notices.show("agent", "general", "held");
  await entered.promise; let disposed = false;
  const closing = notices.dispose().then(() => { disposed = true; });
  await notices.show("late", "topic", "late"); expect(post).toHaveBeenCalledTimes(2);
  await new Promise(resolve => setImmediate(resolve)); expect(disposed).toBe(false);
  blocked.release(); await Promise.all([topic, general, closing]);
  expect(JSON.parse(readFileSync(file, "utf8")).map((row: any) => row.place).sort()).toEqual(["general", "topic"]);
  expect(logger.debug).not.toHaveBeenCalled();
});

it("a notice persistence failure reaches its mutation and the same-text retry rewrites dirty state", async () => {
  const file = target(); let files = 0;
  const post = vi.fn(async () => ({ adapterId: "fixture", chatId: "chat", messageId: "1" }));
  const notices = new ParkedNotices({ file, logger: { debug() {}, info() {}, warn() {} } as any, post,
    adapterFor: () => undefined, resolvedText: () => "resolved", render: (_row, text) => text });
  (notices as any).writes = new OrderedAtomicFileWriter(file, { sync: async handle => {
    if ((await handle.stat()).isFile() && ++files === 1) throw Error("disk failed"); await handle.sync();
  } });
  await expect(notices.show("agent", "topic", "held")).rejects.toThrow("disk failed");
  await notices.show("agent", "topic", "held");
  expect(post).toHaveBeenCalledOnce(); expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);
  await notices.dispose();
});

it("a blocked Telegram flush times out visibly; reuse refuses until its real drain finishes", async () => {
  const file = target(), blocked = gate(), entered = gate();
  const writer = new OrderedAtomicFileWriter(file, { sync: async handle => {
    if ((await handle.stat()).isFile()) { entered.release(); await blocked.promise; } await handle.sync();
  } });
  const adapter = Object.assign(Object.create(TelegramAdapter.prototype), { id: "fixture", stopped: false,
    pollingGeneration: 0, lastUpdateId: 12, floorWriter: writer, lastUpdateIdFile: () => file,
    bot: { stop: vi.fn(async () => {}) } });
  vi.useFakeTimers(); const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const stopping = adapter.stopReceiving(); const rejected = expect(stopping).rejects.toThrow("shutdown is unconfirmed");
  await entered.promise; await vi.advanceTimersByTimeAsync(5_000); await rejected;
  await expect(adapter.start()).rejects.toThrow("previous stop is still draining");
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("persistence drain timed out"));
  blocked.release(); await adapter.receiveDrain;
  adapter.backlogUpdateIds = new Set<number>();
  adapter.queue = { start: vi.fn() };
  // Stop at the next inert startup boundary: passing the drain gate must not start any network or process.
  adapter._pruneInbox = () => { throw Error("reached fresh startup"); };
  await expect(adapter.start()).rejects.toThrow("reached fresh startup");
  expect(adapter.queue.start).toHaveBeenCalledOnce(); expect(adapter.floorWriter).toBeUndefined();
});

it("a successful platform edit retries a dirty ledger without posting a duplicate", async () => {
  const file = target(); let files = 0;
  const post = vi.fn(async () => ({ adapterId: "fixture", chatId: "chat", messageId: "1" }));
  const editMessage = vi.fn(async () => {});
  const notices = new ParkedNotices({ file, logger: { debug() {}, info() {}, warn() {} } as any, post,
    adapterFor: () => ({ editMessage } as any), resolvedText: () => "resolved", render: (_row, text) => text });
  (notices as any).writes = new OrderedAtomicFileWriter(file, { sync: async handle => {
    if ((await handle.stat()).isFile() && ++files === 1) throw Error("disk failed"); await handle.sync();
  } });
  await expect(notices.show("agent", "topic", "held")).rejects.toThrow("disk failed");
  await notices.show("agent", "topic", "held with new detail");
  expect(post).toHaveBeenCalledOnce(); expect(editMessage).toHaveBeenCalledOnce();
  expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1); await notices.dispose();
});
