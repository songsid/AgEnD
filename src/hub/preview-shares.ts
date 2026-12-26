/**
 * #5914: preview share links, kept in the Hub database. A restart or an upgrade ends none of them, and each keeps its expiry.
 *
 * - The database is the only record of a link. A link holds its own encrypted copy of the page (one answer's HTML, as it was
 *   when shared), the SHA-256 of its address, and who shared what. The address itself is shown once and never stored.
 * - Whether a link opens is asked on every open, about the person who shared it (preview-share-access.ts).
 * - Deleting the answer or its question, turning the sharer's account off, or their leaving the room erases the copy in the
 *   same transaction, by trigger. A change that may cost the sharer their access marks the link, and tidy() asks again.
 * - The Hub's retention time removes old answers, not these copies (the user, 12-26): a link keeps its copy until it ends.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { PAGE_SHARE_LIMITS, oneLine } from "../page-share.js";
import { OfficeShareLimiter } from "../office-share.js";
import type { HubCore } from "./http/core.js";
import type { PreviewShareAccess, PreviewShareSource } from "./preview-share-access.js";
import { HUB_PREVIEW_SHARE_MINUTES } from "./mcp/policy.js";

type DB = Database.Database;
/** The admin page says these numbers too (hub-preview-sharing.js COUNTS). */
export const HUB_PREVIEW_SHARE_LIMITS = Object.freeze({ perPerson: 20, perHub: 200, pageBytes: PAGE_SHARE_LIMITS.maxBytes, totalBytes: 512 * 1024 * 1024 });
const TICKET_TTL_MS = 30_000;
const TICKETS_PER_SHARE = 12;
const TIDY_MS = 30_000;
/** After "later" a link isn't asked about again for this long (the page says Retry-After 60): a reader who keeps trying makes
 *  the Hub neither ask its directory nor write a refusal to its audit each time. */
const LATER_MS = 60_000;
/** Every link's sharer is asked about this often, whatever happened (a team or a company group can change without a trigger). */
const CHECK_ALL_MS = 60 * 60_000;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const hash = (token: string): string => createHash("sha256").update(token).digest("hex");

type Row = {
  id: string; token_hash: string; owner: string; kind: "direct" | "group"; room: string; question: string; answer: string; exposure: string;
  created_at: number; expires_at: number; bytes: number; info_nonce: Buffer; info: Buffer;
};
type Info = { title: string; place: string; sharer: string };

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
/** "ended": nothing is there (any more). "later": the Hub can't tell now, and the link stays. "busy": too many requests. */
type NotOpen = { state: "ended" | "later" | "busy" };
export type HubPreviewSource = { owner: string; sharer: string; kind: "direct" | "group"; place: string; title: string; html: string;
  room: string; question: string; answer: string; exposure: string; /** When the sharer's own access ends, if it does. */ until: number };

/** Also run where no preview address is set (any more): nothing opens a link there, but its copy still goes when its time comes. */
export function clearExpiredPreviewShares(core: Pick<HubCore, "atomic" | "readAtomic" | "now">): void {
  const now = core.now();
  if (core.readAtomic(db => db.prepare("SELECT 1 FROM hub_preview_shares WHERE expires_at<=? LIMIT 1").get(now)))
    core.atomic(db => { db.prepare("DELETE FROM hub_preview_shares WHERE expires_at<=?").run(now); });
}

export class HubPreviewShares {
  private readonly tickets = new Map<string, { id: string; until: number }>();
  private readonly reader: OfficeShareLimiter;
  private readonly perShare: OfficeShareLimiter;
  private readonly asked = new Set<string>();
  private readonly later = new Map<string, number>();
  private readonly timer: ReturnType<typeof setInterval>;
  private tidying: Promise<void> = Promise.resolve();
  private checkAllAt: number;

  constructor(private readonly core: Pick<HubCore, "atomic" | "readAtomic" | "now">, private readonly key: Buffer,
    readonly access: (source: PreviewShareSource) => Promise<PreviewShareAccess>) {
    const now = () => performance.now();
    this.reader = new OfficeShareLimiter(now, { requests: 240, bytes: 64 * 1024 * 1024 });
    this.perShare = new OfficeShareLimiter(now, { requests: PAGE_SHARE_LIMITS.requestsPerMinute, bytes: PAGE_SHARE_LIMITS.bytesPerMinute });
    this.checkAllAt = core.now() + CHECK_ALL_MS;
    this.timer = setInterval(() => { void this.tidy().catch(() => {}); }, TIDY_MS);
    this.timer.unref?.();
  }
  close(): void { clearInterval(this.timer); this.tickets.clear(); }

  /** Inside the caller's transaction, which has just read the page as its sharer. */
  create(db: DB, source: HubPreviewSource, minutes: number) {
    if (!HUB_PREVIEW_SHARE_MINUTES.some(choice => choice === minutes)) return { ok: false, error: "duration" } as const;
    if (!source.html.trim()) return { ok: false, error: "empty" } as const;
    const page = Buffer.from(source.html, "utf8"), now = this.core.now(), expiresAt = Math.min(now + minutes * 60_000, source.until);
    if (page.length > HUB_PREVIEW_SHARE_LIMITS.pageBytes) return { ok: false, error: "too_large" } as const;
    if (expiresAt <= now) return { ok: false, error: "duration" } as const;
    db.prepare("DELETE FROM hub_preview_shares WHERE expires_at<=?").run(now);
    const used = db.prepare("SELECT COUNT(*) AS links, COALESCE(SUM(bytes),0) AS bytes, COUNT(*) FILTER (WHERE owner=?) AS mine FROM hub_preview_shares")
      .get(source.owner) as { links: number; bytes: number; mine: number };
    if (used.mine >= HUB_PREVIEW_SHARE_LIMITS.perPerson) return { ok: false, error: "too_many" } as const;
    if (used.links >= HUB_PREVIEW_SHARE_LIMITS.perHub || used.bytes + page.length > HUB_PREVIEW_SHARE_LIMITS.totalBytes) return { ok: false, error: "full" } as const;
    const token = randomBytes(32).toString("base64url"), taken = db.prepare("SELECT 1 FROM hub_preview_shares WHERE id=?");
    let id = randomBytes(4).toString("hex");
    while (taken.get(id)) id = randomBytes(4).toString("hex");
    const row = { id, token_hash: hash(token), owner: source.owner, kind: source.kind, room: source.room, question: source.question,
      answer: source.answer, exposure: source.exposure, created_at: now, expires_at: expiresAt, bytes: page.length };
    const info: Info = { title: oneLine(source.title), place: oneLine(source.place), sharer: oneLine(source.sharer) };
    const sealed = this.seal(row, "info", Buffer.from(JSON.stringify(info))), body = this.seal(row, "page", page);
    db.prepare(`INSERT INTO hub_preview_shares(id,token_hash,owner,kind,room,question,answer,exposure,created_at,expires_at,bytes,info_nonce,info)
      VALUES(@id,@token_hash,@owner,@kind,@room,@question,@answer,@exposure,@created_at,@expires_at,@bytes,@info_nonce,@info)`)
      .run({ ...row, info_nonce: sealed.nonce, info: sealed.body });
    db.prepare("INSERT INTO hub_preview_share_pages(share,nonce,body) VALUES(?,?,?)").run(id, body.nonce, body.body);
    return { ok: true, token, share: this.view({ ...row, info_nonce: sealed.nonce, info: sealed.body }) } as const;
  }

  /** One person's live links, or everyone's (`null`), soonest to end first. */
  list(owner: string | null): HubPreviewShareView[] {
    return (this.core.readAtomic(db => db.prepare("SELECT * FROM hub_preview_shares WHERE expires_at>@now AND (@owner IS NULL OR owner=@owner) ORDER BY expires_at, id")
      .all({ now: this.core.now(), owner })) as Row[]).map(row => this.view(row));
  }
  /** Ends one link, in the caller's transaction: this person's, or anyone's (`null`). False: there is no such live link. */
  stop(db: DB, id: string, owner: string | null): boolean {
    return db.prepare("DELETE FROM hub_preview_shares WHERE id=@id AND expires_at>@now AND (@owner IS NULL OR owner=@owner)")
      .run({ id, now: this.core.now(), owner }).changes > 0;
  }

  admit(): boolean { return this.reader.admit("preview-shares"); }
  sent(id: string, bytes: number): void { this.reader.sent("preview-shares", bytes); this.perShare.sent(id, bytes); }

  /** The address was opened: the page's name, and a ticket for the one frame that shows it. */
  async open(token: string): Promise<NotOpen | { state: "open"; id: string; title: string; ticket: string }> {
    const row = await this.allowed("token_hash", hash(token));
    if ("state" in row) return row;
    const now = performance.now();
    for (const [key, ticket] of this.tickets) if (ticket.until <= now) this.tickets.delete(key);
    if ([...this.tickets.values()].filter(ticket => ticket.id === row.id).length >= TICKETS_PER_SHARE) return { state: "busy" };
    const ticket = randomBytes(32).toString("base64url");
    this.tickets.set(hash(ticket), { id: row.id, until: now + TICKET_TTL_MS });
    return { state: "open", id: row.id, title: this.info(row).title, ticket };
  }
  /** The frame, once per ticket. The sharer is asked about again: a link stopped in between shows nothing. */
  async frame(ticket: string): Promise<NotOpen | { state: "open"; id: string; html: string }> {
    const key = hash(ticket), found = tokenPattern.test(ticket) ? this.tickets.get(key) : undefined;
    this.tickets.delete(key);
    if (!found || found.until <= performance.now()) return { state: "ended" };
    const row = await this.allowed("id", found.id);
    if ("state" in row) return row;
    const page = this.core.readAtomic(db => db.prepare("SELECT nonce, body FROM hub_preview_share_pages WHERE share=?").get(row.id)) as { nonce: Buffer; body: Buffer } | undefined;
    return page ? { state: "open", id: row.id, html: this.unseal(row, "page", page.nonce, page.body).toString("utf8") } : { state: "ended" };
  }

  /** The live link, once its sharer may still show it. The rate limit comes first: a reader can't make the Hub ask without end. */
  private async allowed(column: "id" | "token_hash", value: string): Promise<NotOpen | Row> {
    const read = () => this.core.readAtomic(db => db.prepare(`SELECT * FROM hub_preview_shares WHERE ${column}=? AND expires_at>?`).get(value, this.core.now())) as Row | undefined;
    const row = read();
    if (!row) return { state: "ended" };
    this.asked.add(row.id);
    if (!this.perShare.admit(row.id)) return { state: "busy" };
    const access = await this.check(row);
    // Read again: it may have been stopped, or its time may have come, while the Hub asked.
    return access === "open" ? read() ?? { state: "ended" } : { state: access };
  }
  private async check(row: Row, again = false): Promise<PreviewShareAccess> {
    if (!again && (this.later.get(row.id) ?? 0) > performance.now()) return "later";
    const access = await this.access({ sharer: row.owner, kind: row.kind, room: row.room, answer: row.kind === "direct" ? row.answer + ":answer" : row.answer });
    if (access === "later") this.later.set(row.id, performance.now() + LATER_MS); else this.later.delete(row.id);
    if (access === "ended") this.core.atomic(db => { db.prepare("DELETE FROM hub_preview_shares WHERE id=?").run(row.id); });
    return access;
  }

  /** Clears links past their time and asks about the marked ones (`all`: about every one). Runs one at a time. */
  tidy(all = false): Promise<void> {
    const run = async () => {
      const now = this.core.now(), every = all || now >= this.checkAllAt;
      clearExpiredPreviewShares(this.core);
      if (every) this.checkAllAt = now + CHECK_ALL_MS;
      for (const row of this.core.readAtomic(db => db.prepare("SELECT * FROM hub_preview_shares WHERE recheck=1 OR ?").all(Number(every))) as (Row & { recheck: number })[]) {
        // Unmarked first, so a change while the Hub asks marks it again. No answer now: asked again next time.
        if (row.recheck) this.mark(row.id, 0);
        let access: PreviewShareAccess = "later";
        try { access = await this.check(row, every); } finally { if (access === "later" && row.recheck) this.mark(row.id, 1); }
      }
      if (!this.asked.size && !this.later.size) return;
      const live = new Set(this.core.readAtomic(db => db.prepare("SELECT id FROM hub_preview_shares").pluck().all()) as string[]);
      for (const id of this.asked) if (!live.has(id)) { this.asked.delete(id); this.perShare.forget(id); }
      for (const id of this.later.keys()) if (!live.has(id)) this.later.delete(id);
    };
    return this.tidying = this.tidying.catch(() => {}).then(run);
  }
  private mark(id: string, recheck: 0 | 1): void {
    this.core.atomic(db => { db.prepare("UPDATE hub_preview_shares SET recheck=? WHERE id=?").run(recheck, id); });
  }

  /** The administrator sees the title and the place too (#5914), never the address or the page. */
  private view(row: Row): HubPreviewShareView {
    return { id: row.id, createdAt: row.created_at, expiresAt: row.expires_at, kind: row.kind, ...this.info(row) };
  }
  private info(row: Row): Info {
    try { return JSON.parse(this.unseal(row, "info", row.info_nonce, row.info).toString("utf8")) as Info; }
    catch { return { title: "", place: "", sharer: "" }; }   // still listed, so it can be stopped
  }
  /** What a sealed copy belongs to: it can't be moved to another link, person, room or answer. */
  private aad(row: Omit<Row, "info_nonce" | "info">, part: "info" | "page"): Buffer {
    return Buffer.from(JSON.stringify([part, row.id, row.token_hash, row.owner, row.kind, row.room, row.question, row.answer, row.exposure, row.created_at]));
  }
  private seal(row: Omit<Row, "info_nonce" | "info">, part: "info" | "page", plain: Buffer): { nonce: Buffer; body: Buffer } {
    const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(this.aad(row, part));
    return { nonce, body: Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]) };
  }
  private unseal(row: Row, part: "info" | "page", nonce: Buffer, body: Buffer): Buffer {
    const decipher = createDecipheriv("aes-256-gcm", this.key, nonce);
    decipher.setAAD(this.aad(row, part)); decipher.setAuthTag(body.subarray(body.length - 16));
    return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]);
  }
}
