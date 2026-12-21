import type { ServerResponse } from "node:http";
import { DIRECTORY_TOTAL } from "./directory/admission.js";

export const HUB_STREAM_LIMIT = 64;
const CLIENT_BYTES = 2 * 1024 * 1024;
const HUB_BYTES = 32 * 1024 * 1024;

// Count retained plain data without re-encoding the shared frame per tab.
// Include keys, UTF-8 strings and an allowance for references and containers.
export function retainedBytes(value: unknown): number {
  if (typeof value === "string") return 24 + Buffer.byteLength(value);
  if (!value || typeof value !== "object") return 16;
  let bytes = 64;
  for (const [key, child] of Object.entries(value)) {
    bytes += 16 + Buffer.byteLength(key) + retainedBytes(child);
    if (bytes > CLIENT_BYTES) break;
  }
  return bytes;
}

/** One ledger per HTTP mount. A reservation lasts through projection or
 * through the write callback. Closing a client releases all its charges once. */
export class StreamBudget {
  pending = 0;

  client() {
    let bytes = 0, closed = false;
    const reserve = (size: number) => {
      if (closed || bytes + size > CLIENT_BYTES || this.pending + size > HUB_BYTES) return;
      bytes += size;
      this.pending += size;
      let released = false;
      return () => {
        if (closed || released) return;
        released = true;
        bytes -= size;
        this.pending -= size;
      };
    };
    return {
      reserve,
      write(res: ServerResponse, frame: string, flushed?: () => void) {
        const release = reserve(Buffer.byteLength(frame));
        return !!release && res.write(frame, flushed ? () => { release(); flushed(); } : release);
      },
      close: () => {
        closed = true;
        this.pending -= bytes;
        bytes = 0;
      },
    };
  }
}

// In matched runs, checking the clock between starts helped at 64 ready
// projections but regressed at 60. Below 64 keep the original four-start
// batch. Count ready jobs, so idle tabs never change scheduling.
const TIMED_FANOUT = 64;
export class StreamTurns {
  private readonly waiting = new Set<(timed: boolean) => void>();
  private active = 0;
  private scheduled = false;
  private paced = false;

  constructor(private readonly lane: "projection" | "heartbeat") {}

  private remaining = 0;
  private until = 0;

  private schedule() {
    if (this.scheduled || this.active >= DIRECTORY_TOTAL / 2 || !this.waiting.size) return;
    this.scheduled = true;
    setImmediate(() => {
      if (this.lane === "projection" && !this.paced) {
        this.scheduled = false;
        for (let i = 0; i < 4 && this.active < DIRECTORY_TOTAL / 2; i++) {
          const start = this.waiting.values().next().value;
          if (!start) break;
          this.waiting.delete(start);
          this.active++;
          start(false);
        }
        this.schedule();
        return;
      }
      this.until = performance.now() + 8;
      this.remaining = this.lane === "projection" ? 4 : 1;
      this.advance();
    });
  }

  private advance() {
    const start = this.waiting.values().next().value;
    if (start && this.remaining && this.active < DIRECTORY_TOTAL / 2) {
      this.waiting.delete(start);
      this.remaining--;
      this.active++;
      start(true);
      return;
    }
    this.scheduled = false;
    if (!this.waiting.size) this.paced = false;
    this.schedule();
  }

  async run(signal: AbortSignal, work: () => Promise<void>): Promise<void> {
    if (signal.aborted) return;
    // Resume in the subscriber's own promise scope without creating an
    // AsyncResource per projection or a separate scheduling microtask.
    const timed = await new Promise<boolean | undefined>(resolve => {
      const start = (timed: boolean) => {
        signal.removeEventListener("abort", cancel);
        resolve(timed);
      };
      const cancel = () => {
        this.waiting.delete(start);
        if (!this.waiting.size) this.paced = false;
        resolve(undefined);
      };
      this.waiting.add(start);
      if (this.waiting.size >= TIMED_FANOUT) this.paced = true;
      signal.addEventListener("abort", cancel, { once: true });
      this.schedule();
    });
    if (timed === undefined) return;
    try {
      if (!timed) {
        if (!signal.aborted) await work();
        return;
      }
      let pending: Promise<void> | undefined;
      try {
        if (!signal.aborted) pending = work();
      } finally {
        // Include synchronous work in the slice, but never hold up other
        // subscribers while waiting for directory I/O.
        if (this.remaining && performance.now() >= this.until) this.remaining = 0;
        this.advance();
      }
      await pending;
    } finally {
      this.active--;
      this.schedule();
    }
  }
}
