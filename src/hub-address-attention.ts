/**
 * M-5838 (#6110): what Needs you says about the Hub's addresses, on the computer that runs the Hub. One item per external
 * address whose email verification was never chosen, and one per address without a gate that was opened from a public
 * network address while a gate is on. "Got it" on the second lasts 30 days; a visit after the Hub's next start then says it again.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { hubWebAddressesOf } from "./hub/web-addresses.js";

export interface HubAddressInput { origin: string; kind: "verify" | "public"; since: number }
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
