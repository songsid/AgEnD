import { AsyncLocalStorage } from "node:async_hooks";
import type { CLI_SPECS, HostCliWith } from "../cli-registry.js";

// Closed labels only. In particular never pass a provider id (can contain a
// profile), request, URL, response body or thrown error to the logger.
// Muse reads local reply records and makes no vendor request.
type Service = Exclude<(typeof CLI_SPECS)[HostCliWith<"usage">]["host"]["usage"]["providerId"], "muse">;
type Cause = "cold" | "scheduled" | "config" | "muse" | "manual" | "row" | "sign-in" | "deferred" | "direct";
type Attempt = { service: Service; cause: Cause; count: number; durationMs: number; status: number };
const causes = new AsyncLocalStorage<Cause>();
const counts = new Map<Service, number>();
let log: ((event: Attempt) => void) | null = null;

export function setUsageAttemptLogger(logger: typeof log): void {
  log = logger;
  counts.clear();
}

export function withUsageCause<T>(cause: Cause, work: () => T): T {
  return causes.run(cause, work);
}

/** One event per fetch attempt, including retries and parallel side reads.
 * Duration ends at headers or rejection. Status zero means no response. */
export async function usageFetch(service: Service, ...args: Parameters<typeof fetch>): Promise<Response> {
  const start = performance.now();
  let status = 0;
  try {
    const response = await fetch(...args);
    status = response.status;
    return response;
  } finally {
    const count = (counts.get(service) ?? 0) + 1;
    counts.set(service, count);
    try {
      log?.({ service, cause: causes.getStore() ?? "direct", count, status, durationMs: Math.round(performance.now() - start) });
    } catch { /* logging must never change a usage result */ }
  }
}
