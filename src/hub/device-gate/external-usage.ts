/**
 * M-5856: bounded 24-hour external-address usage telemetry, spike detection, and Hub-wide hourly external code cap.
 *
 * Stored in a standalone private file (`hub/external-usage.json`, mode 0600) rather than `hub.sqlite` so downgrading
 * to an older AgEnD build never hits `hub-state-newer`. Keeps strictly rolling 24-hour 5-minute buckets and at most
 * 64 coarse network prefixes (/24 or /64, never full IPv4) per (origin, hour). Never stores typed account names,
 * emails, or passwords.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { atomicWriteFileSync } from "../../atomic-write.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const EXTERNAL_CODE_CAP_DEFAULT = 60;
export const EXTERNAL_CODE_CAP_MIN = 5;
export const EXTERNAL_CODE_CAP_MAX = 1_000;

export const EXTERNAL_USAGE_BUCKET_MS = 5 * MIN;
export const EXTERNAL_USAGE_1H_MS = HOUR;
export const EXTERNAL_USAGE_24H_MS = DAY;
export const EXTERNAL_USAGE_MAX_NETWORKS_PER_HOUR = 64;
export const EXTERNAL_USAGE_TOP_NETWORKS = 5;
export const EXTERNAL_SPIKE_COOLDOWN_MS = HOUR;

export const EXTERNAL_SPIKE_THRESHOLDS = Object.freeze({
  unknownNames: 20,
  rateLimited: 15,
  codesFailed: 20,
});

export type ExternalUsageEvent =
  | "codesSent"
  | "codesVerified"
  | "codesFailed"
  | "unknownNames"
  | "rateLimited"
  | "newBrowsers"
  | "signIns";

export interface ExternalUsageCounts {
  codesSent: number;
  codesVerified: number;
  codesFailed: number;
  unknownNames: number;
  rateLimited: number;
  newBrowsers: number;
  signIns: number;
}

export type ExternalSpikeKind =
  | "cap_hit"
  | "codes_sent"
  | "unknown_names"
  | "rate_limited"
  | "codes_failed"
  | "limits_full";

export interface ExternalSpike {
  readonly origin: string;
  readonly kind: ExternalSpikeKind;
  readonly count1h: number;
  readonly threshold: number;
  readonly at: number;
  readonly capPerHour?: number;
  readonly pausedUntil?: number | null;
}

export interface ExternalNetworkCount {
  readonly network: string;
  readonly count: number;
}

export interface ExternalAddressSnapshot {
  readonly origin: string;
  readonly gated: boolean;
  readonly last1h: ExternalUsageCounts;
  readonly last24h: ExternalUsageCounts;
  readonly topNetworks1h: readonly ExternalNetworkCount[];
  readonly topNetworks24h: readonly ExternalNetworkCount[];
  readonly activeSpikes: readonly { readonly kind: ExternalSpikeKind; readonly count1h: number; readonly threshold: number }[];
}

export interface ExternalUsageReport {
  readonly generatedAt: number;
  readonly capPerHour: number;
  readonly codesSent1h: number;
  readonly externalSendsPaused: boolean;
  readonly pausedUntil: number | null;
  readonly addresses: readonly ExternalAddressSnapshot[];
  readonly activeSpikes: readonly ExternalSpike[];
}

const EVENTS: readonly ExternalUsageEvent[] = [
  "codesSent", "codesVerified", "codesFailed", "unknownNames", "rateLimited", "newBrowsers", "signIns",
];

function emptyCounts(): ExternalUsageCounts {
  return { codesSent: 0, codesVerified: 0, codesFailed: 0, unknownNames: 0, rateLimited: 0, newBrowsers: 0, signIns: 0 };
}

/** Reject anything that looks like an unmasked IPv4 address (e.g. a hand-edited file). */
const COARSE_PART = /^(?:(?:\d{1,3}\.){3}0\/24|[0-9a-f:]+::\/64|other|unknown)$/;
export function isCoarseNetwork(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 96) return false;
  const parts = value.split(" / ");
  return parts.length >= 1 && parts.length <= 2 && parts.every(p => COARSE_PART.test(p));
}

export function clampExternalCodeCap(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return EXTERNAL_CODE_CAP_DEFAULT;
  return Math.max(EXTERNAL_CODE_CAP_MIN, Math.min(EXTERNAL_CODE_CAP_MAX, value));
}

interface PersistedFile {
  v: 1;
  buckets: Record<string, Record<string, ExternalUsageCounts>>;
  networks: Record<string, Record<string, Record<string, number>>>;
  sentAt: number[];
  limitsFullAt?: Record<string, number>;
}

const FLUSH_DEBOUNCE_MS = 5_000;

export class HubExternalUsage {
  private readonly origins: readonly string[];
  private readonly originSet: ReadonlySet<string>;
  private readonly gatedSet: ReadonlySet<string>;
  /** origin → bucketStartMs → counts */
  private readonly buckets = new Map<string, Map<number, ExternalUsageCounts>>();
  /** origin → hourStartMs → coarseNetwork → count */
  private readonly networks = new Map<string, Map<number, Map<string, number>>>();
  /** Exact timestamps of Hub-wide external code sends in the rolling 1h window (bounded to cap max + margin). */
  private sentAt: number[] = [];
  /** Last time DeviceCodes reported a full table, per origin (or "" for Hub-wide). */
  private readonly limitsFull = new Map<string, number>();
  /** Cooldown map for push notifications: `${origin}\n${kind}` → last notified ms. */
  private readonly spikeNotified = new Map<string, number>();
  /** In-flight external code sends reserved against the hourly cap so concurrent workers never overshoot. */
  private reservedSends = 0;
  private dirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private readonly filePath: string | null,
    origins: readonly string[],
    gated: readonly string[],
    private readonly getCap: () => number = () => EXTERNAL_CODE_CAP_DEFAULT,
    private readonly now: () => number = Date.now,
    private readonly onSpike?: (spike: ExternalSpike) => void,
  ) {
    this.origins = [...origins];
    this.originSet = new Set(origins);
    this.gatedSet = new Set(gated);
    this.load();
  }

  private bucketOf(ms: number): number { return Math.floor(ms / EXTERNAL_USAGE_BUCKET_MS) * EXTERNAL_USAGE_BUCKET_MS; }
  private hourOf(ms: number): number { return Math.floor(ms / HOUR) * HOUR; }

  private cap(): number {
    try { return clampExternalCodeCap(this.getCap()); } catch { return EXTERNAL_CODE_CAP_DEFAULT; }
  }

  private codesSentThreshold(cap: number): number {
    return Math.max(10, Math.floor(cap / 2));
  }

  private load(): void {
    if (!this.filePath || !existsSync(this.filePath)) return;
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(this.filePath, "utf8")); } catch { return; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const data = parsed as Partial<PersistedFile>;
    if (data.v !== 1) return;
    const now = this.now(), minBucket = this.bucketOf(now - EXTERNAL_USAGE_24H_MS), minHour = this.hourOf(now - EXTERNAL_USAGE_24H_MS);

    if (data.buckets && typeof data.buckets === "object") {
      for (const [origin, map] of Object.entries(data.buckets)) {
        if (!this.originSet.has(origin) || !map || typeof map !== "object") continue;
        const perOrigin = new Map<number, ExternalUsageCounts>();
        for (const [k, raw] of Object.entries(map)) {
          const b = Number(k);
          if (!Number.isFinite(b) || b < minBucket || b > now + EXTERNAL_USAGE_BUCKET_MS || !raw || typeof raw !== "object") continue;
          const c = emptyCounts();
          const obj = raw as unknown as Record<string, unknown>;
          for (const e of EVENTS) {
            const n = obj[e];
            if (typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 1_000_000) c[e] = n;
          }
          perOrigin.set(b, c);
        }
        if (perOrigin.size) this.buckets.set(origin, perOrigin);
      }
    }

    if (data.networks && typeof data.networks === "object") {
      for (const [origin, hours] of Object.entries(data.networks)) {
        if (!this.originSet.has(origin) || !hours || typeof hours !== "object") continue;
        const perOrigin = new Map<number, Map<string, number>>();
        for (const [hk, nets] of Object.entries(hours)) {
          const h = Number(hk);
          if (!Number.isFinite(h) || h < minHour || h > now + HOUR || !nets || typeof nets !== "object") continue;
          const perHour = new Map<string, number>();
          for (const [net, n] of Object.entries(nets as Record<string, unknown>)) {
            if (!isCoarseNetwork(net) || typeof n !== "number" || !Number.isInteger(n) || n <= 0 || n > 1_000_000) continue;
            if (perHour.size >= EXTERNAL_USAGE_MAX_NETWORKS_PER_HOUR && !perHour.has(net)) {
              perHour.set("other", (perHour.get("other") ?? 0) + n);
            } else {
              perHour.set(net, (perHour.get(net) ?? 0) + n);
            }
          }
          if (perHour.size) perOrigin.set(h, perHour);
        }
        if (perOrigin.size) this.networks.set(origin, perOrigin);
      }
    }

    if (Array.isArray(data.sentAt)) {
      this.sentAt = data.sentAt
        .filter((t): t is number => typeof t === "number" && Number.isFinite(t) && now - t < EXTERNAL_USAGE_1H_MS && t <= now + 60_000)
        .sort((a, b) => a - b)
        .slice(-EXTERNAL_CODE_CAP_MAX);
    }

    if (data.limitsFullAt && typeof data.limitsFullAt === "object") {
      for (const [origin, at] of Object.entries(data.limitsFullAt)) {
        if ((origin === "" || this.originSet.has(origin)) && typeof at === "number" && Number.isFinite(at) && now - at < EXTERNAL_USAGE_1H_MS) {
          this.limitsFull.set(origin, at);
        }
      }
    }
  }

  private prune(now: number): void {
    const minBucket = this.bucketOf(now - EXTERNAL_USAGE_24H_MS);
    const minHour = this.hourOf(now - EXTERNAL_USAGE_24H_MS);
    for (const [origin, map] of this.buckets) {
      for (const b of map.keys()) if (b < minBucket) map.delete(b);
      if (!map.size) this.buckets.delete(origin);
    }
    for (const [origin, hours] of this.networks) {
      for (const h of hours.keys()) if (h < minHour) hours.delete(h);
      if (!hours.size) this.networks.delete(origin);
    }
    const cutoff1h = now - EXTERNAL_USAGE_1H_MS;
    if (this.sentAt.length && this.sentAt[0]! <= cutoff1h) {
      this.sentAt = this.sentAt.filter(t => t > cutoff1h);
    }
    for (const [origin, at] of this.limitsFull) {
      if (now - at >= EXTERNAL_USAGE_1H_MS) this.limitsFull.delete(origin);
    }
    for (const [key, at] of this.spikeNotified) {
      if (now - at >= EXTERNAL_USAGE_24H_MS) this.spikeNotified.delete(key);
    }
  }

  private scheduleFlush(): void {
    if (!this.filePath || this.closed) return;
    this.dirty = true;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, FLUSH_DEBOUNCE_MS);
    this.flushTimer.unref();
  }

  flush(): void {
    if (!this.filePath || !this.dirty) return;
    this.dirty = false;
    const now = this.now();
    this.prune(now);
    const payload: PersistedFile = {
      v: 1,
      buckets: Object.fromEntries([...this.buckets].map(([o, m]) => [o, Object.fromEntries([...m].map(([b, c]) => [String(b), c]))])),
      networks: Object.fromEntries([...this.networks].map(([o, h]) => [o, Object.fromEntries([...h].map(([hr, nm]) => [String(hr), Object.fromEntries(nm)]))])),
      sentAt: this.sentAt,
      ...(this.limitsFull.size ? { limitsFullAt: Object.fromEntries(this.limitsFull) } : {}),
    };
    try {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
      atomicWriteFileSync(this.filePath, `${JSON.stringify(payload)}\n`, { mode: 0o600 });
    } catch { /* telemetry persistence never breaks traffic */ }
  }

  close(): void {
    this.closed = true;
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    this.flush();
  }

  /** Rolling 1-hour count of Hub-wide external verification-code emails sent. */
  codesSentLastHour(now = this.now()): number {
    const cutoff = now - EXTERNAL_USAGE_1H_MS;
    let count = 0;
    for (let i = this.sentAt.length - 1; i >= 0; i--) {
      if (this.sentAt[i]! > cutoff) count++;
      else break;
    }
    return count;
  }

  /** True when the Hub-wide hourly external code cap allows another external code email right now. */
  canSendExternalCode(now = this.now()): boolean {
    return this.codesSentLastHour(now) + this.reservedSends < this.cap();
  }

  /** Atomically reserve one slot against the Hub-wide hourly cap before an async SMTP send. */
  reserveExternalCode(now = this.now()): boolean {
    if (!this.canSendExternalCode(now)) return false;
    this.reservedSends++;
    return true;
  }

  /** Release a reserved slot once SMTP settles; call `record(origin, "codesSent", coarse)` if sent. */
  releaseExternalCode(): void {
    if (this.reservedSends > 0) this.reservedSends--;
  }

  /** Timestamp when the Hub-wide hourly cap pause lifts (null when not paused). */
  pausedUntil(now = this.now()): number | null {
    const cap = this.cap();
    const cutoff = now - EXTERNAL_USAGE_1H_MS;
    const live = this.sentAt.filter(t => t > cutoff);
    if (live.length < cap) return null;
    // Once the (live.length - cap + 1)-th oldest timestamp ages out of the 1h window, count drops below cap.
    const releaseIndex = live.length - cap;
    return live[releaseIndex]! + EXTERNAL_USAGE_1H_MS;
  }

  /** Record one external-address event (and optional coarse /24 or /64 network). Evaluates spike rules. */
  record(origin: string, event: ExternalUsageEvent, coarseNetwork?: string): void {
    if (!this.originSet.has(origin)) return;
    const now = this.now();
    this.prune(now);

    const b = this.bucketOf(now);
    let perOrigin = this.buckets.get(origin);
    if (!perOrigin) { perOrigin = new Map(); this.buckets.set(origin, perOrigin); }
    let counts = perOrigin.get(b);
    if (!counts) { counts = emptyCounts(); perOrigin.set(b, counts); }
    counts[event]++;

    if (coarseNetwork && isCoarseNetwork(coarseNetwork)) {
      const h = this.hourOf(now);
      let hours = this.networks.get(origin);
      if (!hours) { hours = new Map(); this.networks.set(origin, hours); }
      let perHour = hours.get(h);
      if (!perHour) { perHour = new Map(); hours.set(h, perHour); }
      const key = perHour.has(coarseNetwork) || perHour.size < EXTERNAL_USAGE_MAX_NETWORKS_PER_HOUR ? coarseNetwork : "other";
      perHour.set(key, (perHour.get(key) ?? 0) + 1);
    }

    if (event === "codesSent") {
      this.sentAt.push(now);
      if (this.sentAt.length > EXTERNAL_CODE_CAP_MAX) this.sentAt.splice(0, this.sentAt.length - EXTERNAL_CODE_CAP_MAX);
    }

    this.scheduleFlush();
    this.checkSpikes(origin, now);
  }

  /** Note that DeviceCodes hit table capacity (immediately raises a spike alert, debounced 1h). */
  noteLimitsFull(origin = ""): void {
    const target = this.originSet.has(origin) ? origin : "";
    const now = this.now();
    this.limitsFull.set(target, now);
    this.scheduleFlush();
    this.emitSpike({ origin: target, kind: "limits_full", count1h: 1, threshold: 1, at: now });
  }

  private sumWindow(origin: string, now: number, windowMs: number): ExternalUsageCounts {
    const out = emptyCounts();
    const perOrigin = this.buckets.get(origin);
    if (!perOrigin) return out;
    const minBucket = this.bucketOf(now - windowMs);
    for (const [b, c] of perOrigin) {
      if (b < minBucket) continue;
      for (const e of EVENTS) out[e] += c[e];
    }
    return out;
  }

  private topNetworks(origin: string, now: number, windowMs: number): ExternalNetworkCount[] {
    const hours = this.networks.get(origin);
    if (!hours) return [];
    const minHour = this.hourOf(now - windowMs);
    const totals = new Map<string, number>();
    for (const [h, perHour] of hours) {
      if (h < minHour) continue;
      for (const [net, count] of perHour) totals.set(net, (totals.get(net) ?? 0) + count);
    }
    return [...totals.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, EXTERNAL_USAGE_TOP_NETWORKS)
      .map(([network, count]) => ({ network, count }));
  }

  private spikesFor(origin: string, c1h: ExternalUsageCounts, cap: number, now: number): { kind: ExternalSpikeKind; count1h: number; threshold: number }[] {
    const out: { kind: ExternalSpikeKind; count1h: number; threshold: number }[] = [];
    const sentThr = this.codesSentThreshold(cap);
    if (c1h.codesSent >= sentThr) out.push({ kind: "codes_sent", count1h: c1h.codesSent, threshold: sentThr });
    if (c1h.unknownNames >= EXTERNAL_SPIKE_THRESHOLDS.unknownNames) out.push({ kind: "unknown_names", count1h: c1h.unknownNames, threshold: EXTERNAL_SPIKE_THRESHOLDS.unknownNames });
    if (c1h.rateLimited >= EXTERNAL_SPIKE_THRESHOLDS.rateLimited) out.push({ kind: "rate_limited", count1h: c1h.rateLimited, threshold: EXTERNAL_SPIKE_THRESHOLDS.rateLimited });
    if (c1h.codesFailed >= EXTERNAL_SPIKE_THRESHOLDS.codesFailed) out.push({ kind: "codes_failed", count1h: c1h.codesFailed, threshold: EXTERNAL_SPIKE_THRESHOLDS.codesFailed });
    const fullAt = this.limitsFull.get(origin);
    if (fullAt !== undefined && now - fullAt < EXTERNAL_USAGE_1H_MS) out.push({ kind: "limits_full", count1h: 1, threshold: 1 });
    return out;
  }

  private checkSpikes(origin: string, now: number): void {
    const cap = this.cap();
    const sent1h = this.codesSentLastHour(now);
    if (sent1h >= cap) {
      this.emitSpike({ origin: "", kind: "cap_hit", count1h: sent1h, threshold: cap, at: now, capPerHour: cap, pausedUntil: this.pausedUntil(now) });
    }
    const c1h = this.sumWindow(origin, now, EXTERNAL_USAGE_1H_MS);
    for (const s of this.spikesFor(origin, c1h, cap, now)) {
      this.emitSpike({ origin, kind: s.kind, count1h: s.count1h, threshold: s.threshold, at: now });
    }
  }

  private emitSpike(spike: ExternalSpike): void {
    if (!this.onSpike) return;
    const key = `${spike.origin}\n${spike.kind}`;
    const last = this.spikeNotified.get(key) ?? -Infinity;
    if (spike.at - last < EXTERNAL_SPIKE_COOLDOWN_MS) return;
    this.spikeNotified.set(key, spike.at);
    try { this.onSpike(spike); } catch { /* a spike notice never breaks the request */ }
  }

  snapshot(now = this.now()): ExternalUsageReport {
    this.prune(now);
    const cap = this.cap();
    const sent1h = this.codesSentLastHour(now);
    const until = this.pausedUntil(now);
    const activeSpikes: ExternalSpike[] = [];
    if (until !== null) {
      activeSpikes.push({ origin: "", kind: "cap_hit", count1h: sent1h, threshold: cap, at: now, capPerHour: cap, pausedUntil: until });
    }
    const hubFullAt = this.limitsFull.get("");
    if (hubFullAt !== undefined && now - hubFullAt < EXTERNAL_USAGE_1H_MS) {
      activeSpikes.push({ origin: "", kind: "limits_full", count1h: 1, threshold: 1, at: hubFullAt });
    }
    const addresses: ExternalAddressSnapshot[] = this.origins.map(origin => {
      const last1h = this.sumWindow(origin, now, EXTERNAL_USAGE_1H_MS);
      const last24h = this.sumWindow(origin, now, EXTERNAL_USAGE_24H_MS);
      const spikes = this.spikesFor(origin, last1h, cap, now);
      for (const s of spikes) activeSpikes.push({ origin, kind: s.kind, count1h: s.count1h, threshold: s.threshold, at: now });
      return {
        origin,
        gated: this.gatedSet.has(origin),
        last1h,
        last24h,
        topNetworks1h: this.topNetworks(origin, now, EXTERNAL_USAGE_1H_MS),
        topNetworks24h: this.topNetworks(origin, now, EXTERNAL_USAGE_24H_MS),
        activeSpikes: spikes,
      };
    });
    return {
      generatedAt: now,
      capPerHour: cap,
      codesSent1h: sent1h,
      externalSendsPaused: until !== null,
      pausedUntil: until,
      addresses,
      activeSpikes,
    };
  }
}
