import type { ProviderUsage } from "./providers.js";

/** Per-row clocks. A poll, a cache hit or a login renewal is never a new observation. */
export interface UsageRead {
  requestedAt: string;
  completedAt: string;
  serviceAt?: string;
  recordedAt?: string;
  retryAt?: string;
  source: "service" | "signin" | "statusline" | "reply" | "none";
  result: "read" | "record" | "unchanged" | "empty" | "failed" | "saved" | "waiting" | "busy";
  reason?: "cooldown" | "rate" | "expired" | "transient" | "error" | "unavailable";
}

export function measured(row: ProviderUsage, requestedAt: string, completedAt: string): ProviderUsage & { read: UsageRead } {
  const success = row.status === "ok" && !row.transient && !row.stale && (row.metrics.length > 0 || row.unlimited);
  const local = row.id === "muse" || row.observedAt !== undefined;
  const record = row.observedAt && Date.parse(row.observedAt) < Date.parse(requestedAt) ? "unchanged" : "record";
  const source = row.id === "muse" ? "reply" : local ? "statusline" : row.via === "usage-signin" ? "signin"
    : success || row.status === "error" ? "service" : "none";
  const read: UsageRead = { source, requestedAt, completedAt, result: "empty" };
  if (success) {
    read.result = local ? record : "read";
    if (!local) read.serviceAt = completedAt;
    read.recordedAt = row.observedAt ?? completedAt;
  } else {
    if (row.status === "error" || row.transient) read.result = "failed";
    read.reason = row.transient ? "transient" : row.status === "error" ? "error" : "unavailable";
  }
  return { ...row, read };
}

/** When a managed source is projected again, only its currently authorized observation can survive. */
export function projected(previous: ProviderUsage, visible: ProviderUsage): ProviderUsage {
  const read = previous.read;
  if (!read) return visible;
  const next = measured(visible, read.requestedAt, read.completedAt);
  if (visible.recordOnly) return next;
  if (read.source !== next.read.source || read.recordedAt !== next.read.recordedAt) return next;
  return { ...visible, read };
}

export function deferred(row: ProviderUsage, pressed: number, until?: number, rate = false): ProviderUsage {
  const completedAt = new Date().toISOString();
  const requestedAt = new Date(pressed).toISOString();
  // A pre-upgrade snapshot has no proof of a successful service check.
  const read = row.read ?? { source: "none" as const };
  return { ...row, read: {
    ...read, requestedAt, completedAt,
    result: until === undefined ? "busy" : "waiting",
    reason: until === undefined ? undefined : rate ? "rate" : "cooldown",
    retryAt: until === undefined ? undefined : new Date(until).toISOString(),
  } };
}
