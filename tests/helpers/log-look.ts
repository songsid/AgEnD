/** M-5589: a LogService watch timer starts its look and doesn't wait for it. A test does, however slow the disk is. */
import type { LogService } from "../../src/log-service.js";

type Looks = { look(name: string): Promise<void> };

/** `await look(timer)` fires that timer and comes back when the look it started is over. A timer that starts none fails the test. */
export function lookOf(svc: LogService): (timer: () => void) => Promise<void> {
  const own = svc as unknown as Looks, real = own.look.bind(svc);
  let started: Promise<void>[] = [];
  own.look = name => { const look = real(name); started.push(look); return look; };
  return async timer => {
    started = [];
    timer();
    if (!started.length) throw new Error("the watch timer started no look");
    await Promise.all(started);
  };
}
