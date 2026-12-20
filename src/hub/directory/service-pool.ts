import { DIRECTORY_TOTAL } from "./admission.js";

/** Only the mounted directory's service sessions enter here. Acquisition never queues
 * behind another request. Physical admission remains held through release. */
interface Service {
  healthy(): boolean;
  close(physical: boolean): Promise<void>;
}

const MAX_IDLE = 4;
const IDLE_MS = 30_000;
const LIFETIME_MS = 120_000;

export class ServicePool<T extends Service> {
  private readonly idle = new Map<T, { timer: NodeJS.Timeout; until: number }>();
  private readonly born = new Map<T, number>();
  private readonly closing = new Set<Promise<void>>();
  private active = 0;
  private closed = false;

  private retire(service: T) {
    clearTimeout(this.idle.get(service)?.timer);
    this.idle.delete(service);
    this.born.delete(service);
    const done = service.close(true).finally(() => this.closing.delete(done));
    this.closing.add(done);
    return done;
  }

  async take(open: () => Promise<T>): Promise<T> {
    if (this.closed || this.active >= DIRECTORY_TOTAL) throw new Error("Directory unavailable");
    this.active++;
    try {
      for (const [service, { timer, until }] of this.idle) {
        clearTimeout(timer);
        this.idle.delete(service);
        if (performance.now() < until && service.healthy()) return service;
        void this.retire(service);
      }
      const service = await open();
      if (this.closed) {
        await this.retire(service);
        throw new Error("Directory closed");
      }
      this.born.set(service, performance.now());
      return service;
    } catch (error) {
      this.active--;
      throw error;
    }
  }

  async release(service: T, failed: boolean) {
    this.active--;
    const now = performance.now();
    const until = Math.min(now + IDLE_MS, this.born.get(service)! + LIFETIME_MS);
    if (failed || this.closed || this.idle.size >= MAX_IDLE || now >= until || !service.healthy()) {
      await this.retire(service);
      return;
    }
    const timer = setTimeout(() => { void this.retire(service); }, until - now).unref();
    this.idle.set(service, { timer, until });
  }

  async close() {
    this.closed = true;
    for (const service of this.idle.keys()) void this.retire(service);
    await Promise.all(this.closing);
  }
}
