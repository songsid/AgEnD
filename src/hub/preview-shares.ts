import { createHash, randomBytes } from "node:crypto";
import { PAGE_SHARE_LIMITS, PageShares, oneLine, type PageShare } from "../page-share.js";
import { OfficeShareLimiter } from "../office-share.js";
import type { HubPreviewSourceKeys } from "./preview-share-invalidation.js";
import { HUB_PREVIEW_SHARE_MINUTES } from "./mcp/policy.js";

const TICKET_TTL_MS = 30_000;
const TICKETS_PER_SHARE = 12;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const hash = (token: string): string => createHash("sha256").update(token).digest("hex");
type Snapshot = NonNullable<ReturnType<PageShares["find"]>>;
type Source = { ownerLabel: string; kind: "direct" | "group"; place: string; keys: HubPreviewSourceKeys; current(): boolean };
type Ticket = { id: string; until: number };

export type HubPreviewShareView = {
  id: string;
  sharer: string;
  createdAt: number;
  expiresAt: number;
  title: string;
  /** Where the page came from: the chat with that agent, or the room of that name. */
  kind: "direct" | "group";
  place: string;
};

/** One mounted Hub's snapshots and single-use frame tickets. The anonymous reader supplies no identity. */
export class HubPreviewShares {
  private readonly shares: PageShares;
  private readonly sources = new Map<string, Source>();
  private readonly tickets = new Map<string, Ticket>();
  private readonly reader: OfficeShareLimiter;
  private readonly perShare: OfficeShareLimiter;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.reader = new OfficeShareLimiter(now, { requests: 240, bytes: 64 * 1024 * 1024 });
    this.perShare = new OfficeShareLimiter(now, { requests: PAGE_SHARE_LIMITS.requestsPerMinute, bytes: PAGE_SHARE_LIMITS.bytesPerMinute });
    this.shares = new PageShares({ now, changed: (_shares, ended) => {
      for (const { id } of ended) {
        this.sources.delete(id);
        this.perShare.forget(id);
        for (const [key, ticket] of this.tickets) if (ticket.id === id) this.tickets.delete(key);
      }
    } });
  }

  create(input: { owner: string; ownerLabel: string; kind: "direct" | "group"; place: string; html: string; title: string; minutes: number; maxLifetimeMs: number; keys: HubPreviewSourceKeys; current(): boolean }) {
    this.sweep();
    if (!HUB_PREVIEW_SHARE_MINUTES.some(minutes => minutes === input.minutes)) return { ok: false, error: "duration" } as const;
    if (!input.current()) return { ok: false, error: "unavailable" } as const;
    const made = this.shares.create({ owner: input.owner, instance: input.keys.room, html: input.html, title: input.title, minutes: input.minutes, maxLifetimeMs: input.maxLifetimeMs });
    if (!made.ok) return made;
    this.sources.set(made.share.id, { ownerLabel: oneLine(input.ownerLabel), kind: input.kind, place: oneLine(input.place), keys: input.keys, current: input.current });
    return { ok: true, token: made.token, share: this.project(made.share) } as const;
  }

  list(owner: string | null, admin: boolean): HubPreviewShareView[] {
    this.sweep();
    return this.shares.list().filter(share => admin || share.owner === owner)
      .map(share => this.project(share));
  }

  revoke(id: string, owner: string | null, admin: boolean): boolean {
    return this.shares.endWhere(share => share.id === id && (admin || share.owner === owner)).length > 0;
  }

  invalidate(scope: Exclude<keyof HubPreviewSourceKeys, "posts"> | "post" | "all", key: string | null): void {
    if (scope === "all") { this.endAll(); return; }
    this.shares.endWhere(share => {
      const source = this.sources.get(share.id)?.keys;
      if (!source || key === null) return false;
      if (scope === "post") return source.posts.includes(key);
      if (scope === "content") return source.content.includes(key);
      return source[scope] === key;
    });
  }

  endAll(): void { this.shares.revoke("all"); }

  admit(): boolean { return this.reader.admit("preview-shares"); }
  admitShare(id: string): boolean { return this.perShare.admit(id); }
  sent(id: string, bytes: number): void { this.reader.sent("preview-shares", bytes); this.perShare.sent(id, bytes); }

  issueFrame(token: string): { share: PageShare; ticket: string } | null {
    const found = this.current(this.shares.find(token));
    if (!found) return null;
    const now = this.now();
    for (const [key, ticket] of this.tickets) if (ticket.until <= now) this.tickets.delete(key);
    if ([...this.tickets.values()].filter(ticket => ticket.id === found.share.id).length >= TICKETS_PER_SHARE) return null;
    const ticket = randomBytes(32).toString("base64url");
    this.tickets.set(hash(ticket), { id: found.share.id, until: now + TICKET_TTL_MS });
    return { share: found.share, ticket };
  }

  takeFrame(ticket: string): Snapshot | null {
    if (!tokenPattern.test(ticket)) return null;
    const key = hash(ticket), found = this.tickets.get(key);
    if (!found) return null;
    this.tickets.delete(key);
    return found.until > this.now() ? this.current(this.shares.findById(found.id)) : null;
  }

  sweep(): void { this.shares.endWhere(share => !this.isCurrent(share.id)); }

  private isCurrent(id: string): boolean {
    try { return this.sources.get(id)?.current() === true; } catch { return false; }
  }

  private current(found: Snapshot | null): Snapshot | null {
    if (!found || this.isCurrent(found.share.id)) return found;
    this.shares.revoke(found.share.id);
    return null;
  }

  /** The administrator sees the title and the place too (#5914), never the address or the page. */
  private project(share: PageShare): HubPreviewShareView {
    const source = this.sources.get(share.id);
    return {
      id: share.id, sharer: source?.ownerLabel ?? "", kind: source?.kind ?? "direct", place: source?.place ?? "",
      title: share.title, createdAt: share.createdAt, expiresAt: share.expiresAt,
    };
  }
}
