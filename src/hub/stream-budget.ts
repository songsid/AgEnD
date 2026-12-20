import type { ServerResponse } from "node:http";
import { DIRECTORY_TOTAL } from "./directory/admission.js";

export const HUB_STREAM_LIMIT = 256;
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
      write(res: ServerResponse, frame: string) {
        const release = reserve(Buffer.byteLength(frame));
        return !!release && res.write(frame, release);
      },
      close: () => {
        closed = true;
        this.pending -= bytes;
        bytes = 0;
      },
    };
  }
}

// At 60 and 65 subscribers, yielding after every projection cost more
// than the previous four-start batch. Use ready work, not open connections,
// to identify a large fan-out. Keep pacing until that burst has drained.
const SMALL_BURST = 65;
export class StreamTurns {
  private readonly waiting = new Set<() => void>();
  private active = 0;
  private scheduled = false;
  private paced = false;

  constructor(private readonly lane: "projection" | "heartbeat") {}

  private schedule() {
    if (this.scheduled || this.active >= DIRECTORY_TOTAL / 2 || !this.waiting.size) return;
    this.scheduled = true;
    setImmediate(() => {
      const until = performance.now() + 8;
      const advance = (remaining: number) => {
        const start = this.waiting.values().next().value;
        if (remaining && start && this.active < DIRECTORY_TOTAL / 2) {
          this.waiting.delete(start);
          this.active++;
          start();
          // The resolved subscriber runs before this continuation, so
          // synchronous projection time counts towards the slice.
          if (remaining > 1 && !this.paced && this.waiting.size) {
            queueMicrotask(() => advance(performance.now() < until ? remaining - 1 : 0));
            return;
          }
        }
        this.scheduled = false;
        if (!this.waiting.size) this.paced = false;
        this.schedule();
      };
      advance(this.lane === "projection" && !this.paced ? 4 : 1);
    });
  }

  async run(signal: AbortSignal, work: () => Promise<void>): Promise<void> {
    if (signal.aborted) return;
    const acquired = await new Promise<boolean>(resolve => {
      const start = () => {
        signal.removeEventListener("abort", cancel);
        resolve(true);
      };
      const cancel = () => {
        this.waiting.delete(start);
        if (!this.waiting.size) this.paced = false;
        resolve(false);
      };
      this.waiting.add(start);
      if (this.waiting.size > SMALL_BURST) this.paced = true;
      signal.addEventListener("abort", cancel, { once: true });
      this.schedule();
    });
    if (!acquired) return;
    try {
      if (!signal.aborted) await work();
    } finally {
      this.active--;
      this.schedule();
    }
  }
}
