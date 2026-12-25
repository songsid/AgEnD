import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSUMED_WATCH, ConsumedWatch } from "../src/delivery-consumed-watch.js";
import type { TranscriptLook } from "../src/transcript-delta-reader.js";

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(performance, "now").mockImplementation(() => Date.now());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function native() {
  const reader = { readPosition: 0, look: vi.fn(async (_mode?: "peek"): Promise<TranscriptLook> => "no-match"), close: vi.fn() };
  const consumed = vi.fn(), end = vi.fn(), notTaken = vi.fn(), idleForMs = vi.fn((): number | null => null);
  const watch = new ConsumedWatch({
    deliveryId: "early", attemptNo: 1, backend: "codex", current: () => true, reader, consumed, idleForMs, notTaken,
  }, end);
  watch.start();
  return { watch, reader, consumed, end, notTaken, idleForMs };
}

describe("early consumed checks", () => {
  it.each([1, 2, 3, 4])("finds a native user entry at second %i and stops", async second => {
    const f = native();
    await vi.advanceTimersByTimeAsync(second * 1000 - 1);
    expect(f.reader.look).toHaveBeenCalledTimes(second - 1);
    f.reader.look.mockResolvedValueOnce("user");
    await vi.advanceTimersByTimeAsync(1);
    expect(f.consumed).toHaveBeenCalledExactlyOnceWith("turn", "transcript-consumed:user-entry");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.reader.look).toHaveBeenCalledTimes(second);
    expect(f.reader.close).toHaveBeenCalledOnce();
  });

  it("backs off only after six regular misses at 5 through 30 seconds", async () => {
    const f = native();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.reader.look).toHaveBeenCalledTimes(9);
    expect(f.watch.currentInterval).toBe(5000);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.watch.currentInterval).toBe(10_000);
    await vi.advanceTimersByTimeAsync(9999);
    expect(f.reader.look).toHaveBeenCalledTimes(10);
    expect(f.consumed).not.toHaveBeenCalled();
    f.watch.stop();
  });

  it("keeps the first not-taken decision at five seconds even if idle at start", async () => {
    const f = native();
    f.idleForMs.mockReturnValue(CONSUMED_WATCH.notTakenIdleMs);
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.idleForMs).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.notTaken).toHaveBeenCalledOnce();
    expect(f.end).toHaveBeenCalledWith("not-taken");
  });

  it("leaves native growth to the regular check, then catches up normally", async () => {
    const f = native();
    f.reader.look.mockImplementation(async (mode?: "peek"): Promise<TranscriptLook> => {
      if (!mode && !f.reader.readPosition) f.reader.readPosition++;
      return "queued";
    });
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.reader.look).toHaveBeenCalledTimes(4);
    expect(f.watch.position).toBe(0);
    await vi.advanceTimersByTimeAsync(51);
    expect(f.watch.position).toBe(1);
    expect(f.reader.look).toHaveBeenCalledTimes(6);
    f.watch.stop();
  });

  it("ignores unavailable and thrown early reads and can still confirm at five seconds", async () => {
    const f = native();
    f.reader.look.mockResolvedValue("unavailable").mockRejectedValueOnce(Error("temporarily offline"));
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.reader.look).toHaveBeenCalledTimes(4);
    expect(f.end).not.toHaveBeenCalled();
    expect(f.reader.close).not.toHaveBeenCalled();
    expect(f.notTaken).not.toHaveBeenCalled();
    f.reader.look.mockResolvedValueOnce("user");
    await vi.advanceTimersByTimeAsync(1);
    expect(f.end).toHaveBeenCalledExactlyOnceWith("consumed");
    expect(f.consumed).toHaveBeenCalledOnce();
  });

  it("only the regular check can retire a watch for missing evidence", async () => {
    const f = native();
    f.reader.look.mockResolvedValue("unavailable");
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.end).toHaveBeenCalledExactlyOnceWith("unavailable");
    expect(f.reader.close).toHaveBeenCalledOnce();
  });

  it("does not overlap a slow read or replay missed slots, and cancels between checks", async () => {
    const f = native();
    let release!: (result: TranscriptLook) => void;
    f.reader.look.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await vi.advanceTimersByTimeAsync(2500);
    expect(f.reader.look).toHaveBeenCalledOnce();
    release("no-match");
    await vi.advanceTimersByTimeAsync(499);
    expect(f.reader.look).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.reader.look).toHaveBeenCalledTimes(2);
    f.watch.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.reader.look).toHaveBeenCalledTimes(2);
    expect(f.end).toHaveBeenCalledExactlyOnceWith("stopped");
  });

  it("follows bounded chunks through a split marker without ruling out a growing transcript", async () => {
    const consumed = vi.fn(), notTaken = vi.fn();
    const marker = "[agend-delivery-id:early]";
    const line = JSON.stringify({ type: "user", message: { role: "user", content: marker + " hi" } }) + "\n";
    let file = Buffer.from("{}\n");
    const readChunk = vi.fn(async (offset: number, limit: number) => ({
      size: file.length, chunk: file.subarray(offset, offset + limit),
    }));
    const watch = new ConsumedWatch({
      deliveryId: "early", attemptNo: 1, backend: "claude-code", current: () => true, path: "unused", offset: 0,
      marker, readChunk, consumed, idleForMs: () => CONSUMED_WATCH.notTakenIdleMs, notTaken,
    }, vi.fn());
    watch.start();
    await vi.advanceTimersByTimeAsync(1000);
    file = Buffer.from("{}\n" + line.slice(0, -1));
    await vi.advanceTimersByTimeAsync(1000);
    expect(consumed).not.toHaveBeenCalled();
    expect(watch.position).toBe(0);
    expect(watch.carriedBytes).toBe(0);
    file = Buffer.from("{}\n" + line);
    await vi.advanceTimersByTimeAsync(1000);
    expect(readChunk.mock.calls).toEqual([0, 0, 0].map(offset => [offset, CONSUMED_WATCH.chunkBytes]));
    expect(consumed).toHaveBeenCalledOnce();
    expect(notTaken).not.toHaveBeenCalled();
  });
});
