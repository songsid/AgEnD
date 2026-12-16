import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfficePackUploads } from "../src/web-office-pack-tools.js";
import { PACK_BATCH_WIRE_BYTES, sendPackBatchInParts } from "../src/web-office-pack-read.js";

// Control the gap between a worker posting its result and actually exiting.
// Exercise the real multipart receiver with a smaller budget. The decoder runs in #2695.
const workers: ControlledWorker[] = [];
class ControlledWorker extends EventEmitter {
  constructor() { super(); workers.push(this); }
  terminate = vi.fn(async () => { this.emit("exit", 1); return 1; });
}
vi.mock("node:worker_threads", async original => ({
  ...await original<typeof import("node:worker_threads")>(),
  get Worker() { return ControlledWorker; },
}));

vi.mock("../src/web-office-pack-read.js", async original => ({
  ...await original<typeof import("../src/web-office-pack-read.js")>(),
  PACK_BATCH_WIRE_BYTES: 1024 * 1024 + 1,
}));

function run(uploads: OfficePackUploads, id: string) {
  return sendPackBatchInParts(Buffer.alloc(PACK_BATCH_WIRE_BYTES, 32), {}, async args => {
    const part = uploads.accept(id, "office_pack_check", args);
    if (!part.done) return part.answer;
    const answer = await uploads.check(part.batch, id, 0);
    return Array.isArray(answer) ? { checked: true } : answer.refused;
  });
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
afterEach(() => { vi.useRealTimers(); workers.length = 0; });

describe("large Office check worker lifecycle", () => {
  it("charges both queued and running bytes until exit and starts only one worker at a time", async () => {
    const uploads = new OfficePackUploads();
    const extra = () => uploads.accept("third", "office_pack_check", {
      part: { bytes: 1, count: 1, index: 0, sha256: "a".repeat(64) }, data_b64: "YQ==",
    });
    const first = run(uploads, "first"), second = run(uploads, "second");
    await tick();
    expect(workers).toHaveLength(1);
    workers[0]!.emit("message", []);
    await tick();
    expect(workers).toHaveLength(1);
    expect(extra()).toMatchObject({ done: false, answer: { error: "pack_part", message: expect.stringContaining("too much arriving") } });
    workers[0]!.emit("exit", 0);
    expect(await first).toEqual({ checked: true });
    await tick();
    expect(workers).toHaveLength(2);
    expect(extra().done).toBe(true);
    workers[1]!.emit("message", []);
    workers[1]!.emit("exit", 0);
    expect(await second).toEqual({ checked: true });
  });

  it.each(["crash", "timeout"])("discards a posted result on %s", async reason => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = run(new OfficePackUploads(), "one");
    await tick();
    const worker = workers[0]!;
    worker.emit("message", []);
    vi.advanceTimersByTime(59_999);
    expect(worker.terminate).not.toHaveBeenCalled();
    if (reason === "timeout") {
      vi.advanceTimersByTime(1);
      expect(worker.terminate).toHaveBeenCalledOnce();
    } else worker.emit("exit", 2);
    expect(await result).toMatchObject({ error: "pack_check", message: expect.stringContaining("couldn't finish") });
    expect(vi.getTimerCount()).toBe(0);
  });
});
