/**
 * M-5838 (#6110): what Needs you says about the Hub's addresses, on the computer that runs the Hub. One item per external
 * address whose email verification was never chosen, and one per address without a gate that was opened from a public
 * network address while a gate is on. "Got it" on the second lasts 30 days; a visit after the Hub's next start then says it again.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { hubWebAddressesOf } from "./hub/web-addresses.js";
import type { ExternalSpike, ExternalSpikeKind, ExternalUsageReport } from "./hub/device-gate/external-usage.js";

export interface HubAddressInput { origin: string; kind: "verify" | "public"; since: number }
export interface HubExternalSpikeInput {
  origin: string;
  kind: ExternalSpikeKind;
  count1h: number;
  threshold: number;
  since: number;
  detail: string;
  capPerHour?: number;
  pausedUntil?: number | null;
}

const SPIKE_QUIET_MS = 60 * 60_000;

/** Format a human-readable spike alert line for Needs you (`detail`) and admin security notices. */
export function externalSpikeText(
  spike: Pick<ExternalSpike, "origin" | "kind" | "count1h" | "threshold" | "capPerHour">,
  translate: (key: string, ...args: (string | number)[]) => string,
): string {
  const host = spike.origin ? spike.origin.replace(/^https:\/\//, "") : "";
  if (spike.kind === "cap_hit") return translate("needs.hub_external_spike_cap_hit", spike.capPerHour ?? spike.threshold);
  if (spike.kind === "limits_full") {
    return host
      ? translate("needs.hub_external_spike_limits_full", host)
      : translate("needs.hub_external_spike_limits_full_hub");
  }
  return translate(`needs.hub_external_spike_${spike.kind}`, host, spike.count1h);
}

/**
 * M-5856: Needs-you dismissal state for external-address spikes on the Hub host computer.
 * Stored in its own `hub-external-spike-notices.json` (0600) so downgrading never collides with `hub-address-notices.json`.
 */
export class HubExternalSpikeAttention {
  private readonly file: string;
  private readonly quiet: Map<string, number>;
  constructor(dataDir: string, private readonly now: () => number = Date.now) {
    this.file = join(dataDir, "hub-external-spike-notices.json");
    let saved: unknown = null;
    try { if (existsSync(this.file)) saved = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* unreadable: show again */ }
    this.quiet = new Map(Object.entries(saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {})
      .filter((e): e is [string, number] => typeof e[1] === "number").slice(0, 64));
  }
  private key(origin: string, kind: string): string { return `${origin}\n${kind}`; }
  gotIt(origin: string, kind: string): void {
    const now = this.now();
    this.quiet.set(this.key(origin, kind), now);
    atomicWriteFileSync(this.file, `${JSON.stringify(Object.fromEntries([...this.quiet].filter(([, at]) => now - at < SPIKE_QUIET_MS)))}\n`, { mode: 0o600 });
  }
  items(report: ExternalUsageReport | null, translate: (key: string, ...args: (string | number)[]) => string): HubExternalSpikeInput[] {
    if (!report || !report.activeSpikes.length) return [];
    const now = this.now();
    return report.activeSpikes
      .filter(s => now - (this.quiet.get(this.key(s.origin, s.kind)) ?? -Infinity) >= SPIKE_QUIET_MS)
      .map(s => ({
        origin: s.origin,
        kind: s.kind,
        count1h: s.count1h,
        threshold: s.threshold,
        since: s.at,
        detail: externalSpikeText(s, translate),
        ...(s.capPerHour !== undefined ? { capPerHour: s.capPerHour } : {}),
        ...(s.pausedUntil !== undefined ? { pausedUntil: s.pausedUntil } : {}),
      }));
  }
}
const QUIET_MS = 30 * 24 * 60 * 60_000;
export class HubAddressAttention {
  private readonly file: string;
  private readonly firstSeen = new Map<string, number>();
  private readonly opened = new Map<string, number>();
  private readonly quiet: Map<string, number>;
  constructor(dataDir: string, private readonly now: () => number = Date.now) {
    this.file = join(dataDir, "hub-address-notices.json");
    let saved: unknown = null;
    try { if (existsSync(this.file)) saved = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* unreadable: say it again */ }
    this.quiet = new Map(Object.entries(saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {}).filter((e): e is [string, number] => typeof e[1] === "number").slice(0, 32));
  }
  /** An address without a gate was opened from outside. True when that is news. */
  openedFromOutside(origin: string): boolean {
    if (this.now() - (this.quiet.get(origin) ?? -Infinity) < QUIET_MS || this.opened.has(origin)) return false;
    this.opened.set(origin, this.now());
    return true;
  }
  gotIt(origin: string): void {
    if (!this.opened.delete(origin)) return;
    this.quiet.set(origin, this.now());
    atomicWriteFileSync(this.file, `${JSON.stringify(Object.fromEntries([...this.quiet].filter(([, at]) => this.now() - at < QUIET_MS)))}\n`, { mode: 0o600 });
  }
  items(rawHub: unknown): HubAddressInput[] {
    const hub = rawHub && typeof rawHub === "object" ? rawHub as Record<string, unknown> : {};
    if (hub.enabled !== true) return [];
    let addresses; try { addresses = hubWebAddressesOf(hub); } catch { return []; }
    const open = addresses.external.filter(x => x.verify === "unset").map(x => x.origin), gated = addresses.external.some(x => x.verify === "on");
    for (const origin of open) if (!this.firstSeen.has(origin)) this.firstSeen.set(origin, this.now());
    for (const origin of [...this.firstSeen.keys()]) if (!open.includes(origin)) this.firstSeen.delete(origin);
    const internal = new Set([hub.webOrigin, ...addresses.internal]);
    return [...open.map(origin => ({ origin, kind: "verify" as const, since: this.firstSeen.get(origin)! })),
      ...(gated ? [...this.opened].filter(([origin]) => internal.has(origin)).map(([origin, since]) => ({ origin, kind: "public" as const, since })) : [])];
  }
}
