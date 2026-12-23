import type { ParkedNotices } from "./parked-notices.js";

/**
 * M-5355: the "N agents failed to start, retrying" notice says what is true now. It used to be a post nobody took back,
 * so General kept naming agents that had started a minute later. Each posted notice is remembered with the agents it
 * names: one that recovers (or that a person stops, starts or removes, so no automatic retry is coming) leaves it, the
 * notice is edited to name the rest, and it is deleted with the last one. Posting, editing, deleting and the ledger a
 * restart cleans up from are ParkedNotices' (#2897), with a ledger of its own.
 */
export const STARTUP_RETRY_NOTICE_LEDGER_FILE = "startup-retry-notices.json";

export interface StartupRetryNoticeFacts {
  delayMs: number;
  /** Agent → the backend that was unreachable when the notice was posted (only the agents that had one). */
  outageOf: ReadonlyMap<string, string>;
}

export interface StartupRetryNoticesDeps {
  store(): Pick<ParkedNotices, "show" | "resolve">;
  text(names: string[], facts: StartupRetryNoticeFacts): string;
  /** Agents recover one after another: wait this long and change the notice once. */
  coalesceMs: number;
  warn(err: unknown, message: string): void;
}

export class StartupRetryNotices {
  private readonly live = new Map<string, { names: string[]; facts: StartupRetryNoticeFacts; allStarted: boolean; timer?: NodeJS.Timeout }>();
  private posted = 0;

  constructor(private readonly deps: StartupRetryNoticesDeps) {}

  post(names: readonly string[], facts: StartupRetryNoticeFacts): void {
    if (!names.length) return;
    const key = `startup-retry-${++this.posted}`;
    this.live.set(key, { names: [...names], facts, allStarted: true });
    this.write(key);
  }

  /** No automatic retry is coming for `name` any more (`started`: because it runs now): every notice that names it changes shortly. */
  settle(name: string, started: boolean): void {
    for (const [key, notice] of this.live) {
      if (!notice.names.includes(name)) continue;
      notice.names = notice.names.filter(other => other !== name);
      if (!started) notice.allStarted = false;
      if (notice.timer) continue;
      notice.timer = setTimeout(() => { delete notice.timer; this.write(key); }, this.deps.coalesceMs);
      notice.timer.unref?.();
    }
  }

  /** Fleet shutdown: nothing changes any more. The next process takes the notices back from the ledger. */
  dispose(): void {
    for (const notice of this.live.values()) if (notice.timer) clearTimeout(notice.timer);
    this.live.clear();
  }

  private write(key: string): void {
    const notice = this.live.get(key);
    if (!notice) return;
    if (!notice.names.length) this.live.delete(key);
    const step = notice.names.length
      ? this.deps.store().show(key, "general", this.deps.text(notice.names, notice.facts))
      : this.deps.store().resolve(key, { recovered: notice.allStarted });   // "resolved" is said only when it is so
    void step.catch(err => this.deps.warn(err, "Startup-retry notice could not be updated"));
  }
}
