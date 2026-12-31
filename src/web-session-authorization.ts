import {
  AUTHORIZATION_CALLBACK_PREFIX,
  promptCallbackPattern,
} from "./prompts/registry.js";
/**
 * #1939 S2b (design §0, §0.1): "Authorize this browser". A signed-in session asks; AgEnD posts a Confirm card in the DM of
 * the account the session was signed in as; **Confirm** there authorizes that session, **Not me** signs it out. The card
 * is the one gate that stops a stolen cookie speaking as the person, so it is guarded against confirm fatigue:
 * - it says exactly what it authorizes (this browser, its device label, this computer or the network, when, until when);
 * - one pending card per session, at most 3 asks an hour per account; a refusal is explained in the app;
 * - a card expires after 5 minutes (marked in place), and Confirm is judged at the tap (the session read again by its
 *   handle and §3 run again — FleetManager.authorizeWebSession);
 * - after Confirm the card stays as the notice, with Not me (sign the session out) for as long as the authorization lasts,
 *   and says so (no buttons) when it ends;
 * - when no DM can be sent, the adapter's General gets one line with no details.
 * Durations use a monotonic clock; what the card shows is wall-clock time.
 * M-4333 (D4): a live card (pending, or confirmed with Not me) is kept on disk too, so after a restart Not me still signs
 * the session out and Confirm is still judged at the tap. A press on a card that is unknown or spent is told so, and its
 * buttons are removed with its text kept.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { atomicWriteFileSync } from "./atomic-write.js";
import type { WebAuthorityRefusal, WebChatApp, WebPeer } from "./authority/web-authority.js";

export const AUTHORIZATION_CARD_TTL_MS = 5 * 60_000;
export const AUTHORIZATION_ASKS_PER_HOUR = 3;
const HOUR_MS = 3_600_000;

export type AuthorizationAskRefusal = WebAuthorityRefusal | "pending" | "rate_limited" | "dm_unavailable";

/** `app` (M-5982): the chat app a card went out through. Its Confirm counts only while the connection is still of that app. */
export interface AuthorizationOwner { adapterId: string; userId: string; app?: WebChatApp }

/** M-4333: a live card as kept on disk. Wall-clock times only (a monotonic clock does not survive a restart). */
export interface PersistedAuthorizationCard {
  /** Private-code guest sign-in notice. Never a restorable guest challenge. */
  guestNotice?: true;
  nonce: string;
  handle: string;
  owner: AuthorizationOwner;
  label: string;
  peer: WebPeer;
  state: "pending" | "confirmed";
  where: { chatId: string; messageId: string };
  /** Pending: when it expires. */
  expiresAtWall?: number;
  /** Confirmed: when its authorization ends. */
  until?: number;
}

/** Where live cards are kept. `save` is told every live card each time one changes. */
export interface AuthorizationCardStore {
  load(): PersistedAuthorizationCard[];
  save(cards: PersistedAuthorizationCard[]): void;
}

/** Live card limit per tier. Guest traffic must leave administrator capacity available. */
export const AUTHORIZATION_CARDS_MAX = 256;
const PEERS: readonly string[] = ["loopback", "lan", "named_link", "quick_link"];
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const time = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
/** M-5997: a pending card's end. Saved with a fraction of a millisecond before that fix (it is counted from a monotonic clock). */
const pendingEnd = (v: unknown): v is number => typeof v === "number" && time(Math.floor(v));

function validCard(v: unknown): v is PersistedAuthorizationCard {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, any>;
  return typeof c.nonce === "string" && /^[0-9a-f]{32}$/.test(c.nonce) && typeof c.handle === "string" && /^[0-9a-f]{16}$/.test(c.handle)
    && !!c.owner && text(c.owner.adapterId, 200) && text(c.owner.userId, 200) && typeof c.label === "string" && c.label.length <= 400
    && (c.owner.app === undefined || c.owner.app === "discord" || c.owner.app === "telegram") && PEERS.includes(c.peer) && !!c.where && text(c.where.chatId, 200) && text(c.where.messageId, 200)
    && (c.state === "pending" ? pendingEnd(c.expiresAtWall) : c.state === "confirmed" && time(c.until));
}

/**
 * M-4333: `web-authorization-cards.json` beside the fleet (0600, atomic). It holds what a card needs to be answered after
 * a restart — the session's opaque handle (never its cookie), the account it was sent to and where the card is. Losing
 * it only makes those cards answer "no longer active"; it can never authorize anything (Confirm is judged at the tap).
 */
export function fileAuthorizationCardStore(path: string, log: { warn(obj: object, msg?: string): void }): AuthorizationCardStore {
  return {
    load() {
      let raw: string;
      try { raw = readFileSync(path, "utf8"); } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn({ path }, "Web authorization cards unreadable; none are kept");
        return [];
      }
      try {
        const v = JSON.parse(raw) as { v?: unknown; cards?: unknown };
        if (v.v !== 1 || !Array.isArray(v.cards)) return [];
        return v.cards.slice(0, 2 * AUTHORIZATION_CARDS_MAX).filter(validCard).map(c => ({
          ...(c.state === "confirmed" && c.guestNotice === true ? { guestNotice: true as const } : {}),
          nonce: c.nonce, handle: c.handle, owner: { adapterId: c.owner.adapterId, userId: c.owner.userId, ...(c.owner.app ? { app: c.owner.app } : {}) },
          label: c.label, peer: c.peer, state: c.state, where: { chatId: c.where.chatId, messageId: c.where.messageId },
          ...(c.state === "pending" ? { expiresAtWall: Math.floor(c.expiresAtWall!) } : { until: c.until }) }));
      } catch { log.warn({ path }, "Web authorization cards unreadable; none are kept"); return []; }
    },
    save(cards) {
      // Preserve Not me across restarts without guest notices evicting administrator cards.
      const admins = cards.filter(c => !c.guestNotice).slice(-AUTHORIZATION_CARDS_MAX);
      const guests = cards.filter(c => c.guestNotice).slice(-AUTHORIZATION_CARDS_MAX);
      atomicWriteFileSync(path, JSON.stringify({ v: 1, cards: [...admins, ...guests] }) + "\n", { mode: 0o600 });
    },
  };
}

interface GuestChallenge {
  generation: number;
  epoch: number;
  exposure?: string;
  until: number;
}
interface Card {
  guestNotice?: true;
  guestChallenge?: GuestChallenge;
  nonce: string;
  handle: string;
  owner: AuthorizationOwner;
  label: string;
  peer: WebPeer;
  /** Monotonic deadline for a pending card. */
  expiresAt: number;
  state: "pending" | "confirmed" | "denied" | "expired" | "refused" | "revoked" | "ended";
  /** Where the card is (to edit it in place). */
  where: { chatId: string; messageId: string } | null;
  timer?: ReturnType<typeof setTimeout>;
  /** Wall-clock end of the authorization, once confirmed. */
  until?: number;
}

export interface AuthorizationCardText {
  ask(c: { guest?: boolean; label: string; peer: WebPeer; askedAt: number; until: number }): string;
  confirmed(c: { label: string; peer: WebPeer; until: number }): string;
  /** M-3277: a browser signed in with a code sent to this account privately — verified at once, Not me below. */
  /** M-3651 `guest`: a guest's browser — verified as that account, its messages never carrying its authority. */
  signedIn(c: { label: string; peer: WebPeer; until: number; guest?: boolean }): string;
  /** M-3277: that notice could not go by DM — one line with no details in General (where to end it: /web revoke). */
  signedInHint(): string;
  denied(c: { label: string }): string;
  expired(c: { label: string }): string;
  refused(c: { label: string; refusal: string }): string;
  revoked(c: { label: string }): string;
  /** Not me signed it out in memory only: the session store could not record it (a restart may bring it back). */
  notSaved(c: { label: string }): string;
  ended(c: { label: string }): string;
  generalHint(): string;
  confirmLabel(): string;
  notMeLabel(): string;
  notYours(): string;
  /** M-4333: a press on a card that is unknown here or already spent. */
  spent(): string;
}

export interface SessionAuthorizationDeps {
  /** Monotonic ms (performance.now). */
  now(): number;
  /** Wall-clock ms (Date.now): only what the card and the app show. */
  wallNow(): number;
  /** How long an authorization given now would last (max_session_hours). */
  maxSessionMs(): number;
  /** The account's DM, with buttons; null when no DM can be sent. */
  sendDirect(owner: AuthorizationOwner, text: string, choices: Array<{ id: string; label: string }>): Promise<{ chatId: string; messageId: string } | null>;
  /** M-5982: the chat app of the bot that sends to this account now (read just before the card is sent). */
  sendingApp?(owner: AuthorizationOwner): WebChatApp | undefined;
  /** One line with no details in the account's adapter's General (no DM could be sent). */
  sendGeneralHint(owner: AuthorizationOwner, text: string): Promise<void>;
  /** Edit the card in place: new text, these buttons (none: removed). */
  editCard(owner: AuthorizationOwner, where: { chatId: string; messageId: string }, text: string, choices: Array<{ id: string; label: string }>): Promise<void>;
  /** §3 at the tap, then record it (FleetManager.authorizeWebSession); the session read again by its handle. */
  /** M-4333: `owner` is the account the card was sent to; a session owned by another account is not authorized. */
  authorize(handle: string, peer: WebPeer, owner: AuthorizationOwner, guest?: GuestChallenge): { ok: true; until: number } | { ok: false; refusal: WebAuthorityRefusal | "session_gone" };
  /**
   * Not me: sign this session out and end its authorization. `durable`: the sign-out is recorded (WebSessionStore:
   * false only when the file could neither be rewritten nor removed — a restart may bring the session back);
   * `authorizationDurable`: the authorization's end is too (alone it cannot bring a session back).
   */
  signOut(handle: string): { durable: boolean; authorizationDurable: boolean; tokens?: string };
  event(type: string, payload: Record<string, unknown>): void;
  /** M-4333: live cards on disk (absent: memory only). */
  store?: AuthorizationCardStore;
  /** M-4333: take the buttons off a pressed message and keep its text (a card this process does not hold). */
  removeButtons?(adapterId: string, at: { chatId: string; messageId: string; threadId?: string }): Promise<void>;
  text: AuthorizationCardText;
  log: { warn(obj: object, msg?: string): void };
}

export class SessionAuthorizationRequests {
  private byNonce = new Map<string, Card>();
  /** One pending card per session. */
  private pendingByHandle = new Map<string, Card>();
  /** Monotonic times of each account's asks in the last hour. */
  private asks = new Map<string, number[]>();
  private restored = false;

  constructor(private readonly deps: SessionAuthorizationDeps) {}

  /**
   * M-4333: bring back the live cards a previous run left (FleetManager calls this once its adapters are up; any use
   * before that does it first). A pending card keeps the time it had left, never more than a new card's (M-6002: the
   * host's clock may have been set back meanwhile); one whose time ran out while AgEnD was down is marked expired, and a confirmed one whose authorization ended is marked ended.
   */
  restore(): void {
    if (this.restored) return;
    this.restored = true;
    let cards: PersistedAuthorizationCard[] = [];
    try { cards = this.deps.store?.load() ?? []; } catch (err) { this.deps.log.warn({ err: (err as Error)?.message }, "Web authorization cards could not be read"); }
    const wall = this.deps.wallNow();
    for (const p of cards) {
      if (this.byNonce.has(p.nonce)) continue;
      const c: Card = { ...(p.guestNotice ? { guestNotice: true } : {}), nonce: p.nonce, handle: p.handle, owner: { ...p.owner }, label: p.label, peer: p.peer, state: p.state, where: { ...p.where },
        expiresAt: this.deps.now() + Math.min(AUTHORIZATION_CARD_TTL_MS, Math.max(0, (p.expiresAtWall ?? wall) - wall)), ...(p.until !== undefined ? { until: p.until } : {}) };
      this.byNonce.set(c.nonce, c);
      if (c.state === "pending") {
        if (this.pendingByHandle.get(c.handle)?.state === "pending") { this.byNonce.delete(c.nonce); continue; }
        this.pendingByHandle.set(c.handle, c);
        const left = c.expiresAt - this.deps.now();
        if (left <= 0) { void this.expire(c); continue; }
        c.timer = setTimeout(() => { void this.expire(c); }, left);
        c.timer.unref?.();
      } else this.armEnd(c);
    }
    this.persist();
  }

  /** M-4333: every live card to disk (best effort: a card memory still holds keeps working until a restart). */
  private persist(): void {
    if (!this.deps.store) return;
    const cards: PersistedAuthorizationCard[] = [];
    for (const c of this.byNonce.values()) {
      // Guest challenges are bound to this boot. Never restore one as an admin challenge.
      if (c.guestChallenge || !c.where || (c.state !== "pending" && c.state !== "confirmed")) continue;
      cards.push({ ...(c.guestNotice ? { guestNotice: true } : {}), nonce: c.nonce, handle: c.handle, owner: { ...c.owner }, label: c.label, peer: c.peer, state: c.state, where: { ...c.where },
        ...(c.state === "pending" ? { expiresAtWall: Math.floor(this.deps.wallNow() + Math.max(0, c.expiresAt - this.deps.now())) } : { until: c.until }) });
    }
    try { this.deps.store.save(cards); } catch (err) { this.deps.log.warn({ err: (err as Error)?.message }, "Web authorization cards could not be saved"); }
  }

  /** A confirmed card ends with its authorization (now, when that is already past). */
  private armEnd(c: Card): void {
    const left = (c.until ?? 0) - this.deps.wallNow();
    if (left <= 0) { void this.end(c); return; }
    const end = setTimeout(() => { void this.end(c); }, Math.min(left, 2 ** 31 - 1));
    end.unref?.();
  }

  private choices(c: Card, confirm: boolean): Array<{ id: string; label: string }> {
    return [
      ...(confirm ? [{ id: `${AUTHORIZATION_CALLBACK_PREFIX}${c.nonce}:confirm`, label: this.deps.text.confirmLabel() }] : []),
      { id: `${AUTHORIZATION_CALLBACK_PREFIX}${c.nonce}:notme`, label: this.deps.text.notMeLabel() },
    ];
  }

  private recentAsks(key: string): number[] {
    const now = this.deps.now();
    const kept = (this.asks.get(key) ?? []).filter(t => now - t < HOUR_MS);
    if (kept.length) this.asks.set(key, kept); else this.asks.delete(key);
    return kept;
  }

  /**
   * This session's pending card. One past its deadline is expired now, whether or not its timer has run yet (a timer can
   * run late): the app never shows "waiting 0:00", and a new ask is not refused as "pending".
   */
  private livePending(handle: string): Card | null {
    this.restore();
    const c = this.pendingByHandle.get(handle);
    if (!c || c.state !== "pending") return null;
    if (this.deps.now() >= c.expiresAt) { void this.expire(c); return null; }
    return c;
  }

  /** What the app shows for this session: a pending card (until when), or nothing pending. */
  pending(handle: string): { expiresInMs: number } | null {
    const c = this.livePending(handle);
    return c ? { expiresInMs: Math.max(0, c.expiresAt - this.deps.now()) } : null;
  }

  /**
   * The session asks (it qualifies under §3 — the caller checked, on this request). Refused while a card for it is
   * pending, after 3 asks this hour by the account, or when no DM can be sent (General then gets a line, no details).
   */
  async ask(input: { handle: string; owner: AuthorizationOwner; label: string; peer: WebPeer; sessionEnd: number; guestChallenge?: GuestChallenge }): Promise<{ ok: true; expiresInMs: number } | { ok: false; refusal: AuthorizationAskRefusal; retryAfterMs?: number }> {
    const existing = this.livePending(input.handle);
    if (existing) return { ok: false, refusal: "pending", retryAfterMs: Math.max(0, existing.expiresAt - this.deps.now()) };
    const key = `${input.owner.adapterId}:${input.owner.userId}`;
    const recent = this.recentAsks(key);
    if (recent.length >= AUTHORIZATION_ASKS_PER_HOUR) return { ok: false, refusal: "rate_limited", retryAfterMs: Math.max(0, recent[0]! + HOUR_MS - this.deps.now()) };
    let used = 0;
    for (const card of this.byNonce.values()) {
      const guest = card.guestChallenge !== undefined || card.guestNotice === true;
      if (guest === (input.guestChallenge !== undefined)) used++;
    }
    if (used >= AUTHORIZATION_CARDS_MAX) return { ok: false, refusal: "rate_limited", retryAfterMs: AUTHORIZATION_CARD_TTL_MS };
    recent.push(this.deps.now());
    this.asks.set(key, recent);
    const app = this.deps.sendingApp?.(input.owner);
    const c: Card = { nonce: randomBytes(16).toString("hex"), handle: input.handle, owner: { ...input.owner, ...(app ? { app } : {}) }, label: input.label, peer: input.peer,
      guestChallenge: input.guestChallenge,
      expiresAt: this.deps.now() + AUTHORIZATION_CARD_TTL_MS, state: "pending", where: null };
    this.byNonce.set(c.nonce, c);
    this.pendingByHandle.set(c.handle, c);
    const wall = this.deps.wallNow();
    let where: { chatId: string; messageId: string } | null = null;
    try {
      // Until when it would last: the authorization's end, or the session's own when that comes first (as Confirm says).
      const until = c.guestChallenge?.until ?? Math.min(wall + this.deps.maxSessionMs(), input.sessionEnd);
      where = await this.deps.sendDirect(c.owner, this.deps.text.ask({ ...(c.guestChallenge ? { guest: true } : {}), label: c.label, peer: c.peer, askedAt: wall, until }), this.choices(c, true));
    } catch (err) { this.deps.log.warn({ err: (err as Error)?.message }, "Web authorization card could not be sent"); }
    if (!where) {
      this.forget(c);
      this.byNonce.delete(c.nonce);
      if (!c.guestChallenge) try { await this.deps.sendGeneralHint(c.owner, this.deps.text.generalHint()); } catch { /* best effort: the app says why */ }
      this.deps.event("session_authorization_failed", { session: c.handle, actor: key, peer: c.peer, reason: "dm_unavailable" });
      return { ok: false, refusal: "dm_unavailable" };
    }
    c.where = where;
    c.timer = setTimeout(() => { void this.expire(c); }, AUTHORIZATION_CARD_TTL_MS);
    c.timer.unref?.();
    this.persist();
    this.deps.event("session_authorization_issued", { challenge: c.nonce, session: c.handle, actor: key, peer: c.peer });
    return { ok: true, expiresInMs: AUTHORIZATION_CARD_TTL_MS };
  }

  /**
   * M-3277 (decision 7933bf90): a session that signed in with a code delivered privately to its account was authorized
   * at sign-in (the caller: FleetManager.authorizeSignedInSession, §3 judged there). No Confirm is asked — that code went
   * to the very DM a Confirm card would — but the account is told at once, with Not me (the card a Confirm leaves,
   * already confirmed): it signs that browser out, and the notice says when the authorization ends. No DM: one line with
   * no details in General, as for a card (the browser stays signed in and verified; /web revoke ends it).
   */
  async noteAuthorized(input: { handle: string; owner: AuthorizationOwner; label: string; peer: WebPeer; until: number; guest?: boolean }): Promise<{ sent: boolean }> {
    const key = `${input.owner.adapterId}:${input.owner.userId}`;
    const c: Card = { nonce: randomBytes(16).toString("hex"), handle: input.handle, owner: { ...input.owner }, label: input.label, peer: input.peer,
      ...(input.guest ? { guestNotice: true } : {}), expiresAt: this.deps.now(), state: "confirmed", where: null, until: input.until };
    let where: { chatId: string; messageId: string } | null = null;
    try { where = await this.deps.sendDirect(c.owner, this.deps.text.signedIn({ label: c.label, peer: c.peer, until: input.until, ...(input.guest ? { guest: true } : {}) }), this.choices(c, false)); }
    catch (err) { this.deps.log.warn({ err: (err as Error)?.message }, "Web sign-in notice could not be sent"); }
    this.deps.event("session_authorization_verified", { challenge: c.nonce, session: c.handle, actor: key, peer: c.peer, via: "private_code" });
    if (!where) {
      try { await this.deps.sendGeneralHint(c.owner, this.deps.text.signedInHint()); } catch { /* best effort: /web revoke still ends it */ }
      return { sent: false };
    }
    c.where = where;
    this.restore();
    this.byNonce.set(c.nonce, c);
    this.armEnd(c);
    this.persist();
    return { sent: true };
  }

  private forget(c: Card): void {
    if (c.timer) clearTimeout(c.timer);
    if (this.pendingByHandle.get(c.handle) === c) this.pendingByHandle.delete(c.handle);
  }

  private async edit(c: Card, text: string, confirm: boolean | null): Promise<void> {
    if (!c.where) return;
    try { await this.deps.editCard(c.owner, c.where, text, confirm === null ? [] : this.choices(c, confirm)); }
    catch (err) { this.deps.log.warn({ err: (err as Error)?.message }, "Web authorization card could not be updated"); }
  }

  private async expire(c: Card): Promise<void> {
    if (c.state !== "pending") return;
    c.state = "expired";
    this.forget(c);
    this.byNonce.delete(c.nonce);
    this.persist();
    this.deps.event("session_authorization_expired", { challenge: c.nonce, session: c.handle, actor: `${c.owner.adapterId}:${c.owner.userId}`, peer: c.peer });
    await this.edit(c, this.deps.text.expired({ label: c.label }), null);
  }

  /** A confirmed card at its authorization's end: forgotten, and edited to say so (no Not me left to press). */
  private async end(c: Card): Promise<void> {
    if (c.state !== "confirmed" || this.byNonce.get(c.nonce) !== c) return;
    c.state = "ended";
    this.byNonce.delete(c.nonce);
    this.persist();
    await this.edit(c, this.deps.text.ended({ label: c.label }), null);
  }

  /** A tap on a card's button. Only the account it was sent to may tap it; anyone else is told it is not theirs. */
  async handleCallback(data: { callbackData: string; userId?: string; chatId?: string; messageId?: string; threadId?: string; ack?: (notice?: string) => void }, adapterId: string): Promise<boolean> {
    if (!data.callbackData.startsWith(AUTHORIZATION_CALLBACK_PREFIX)) return false;
    this.restore();
    const m = promptCallbackPattern(AUTHORIZATION_CALLBACK_PREFIX, /([0-9a-f]{32}):(confirm|notme)$/).exec(data.callbackData);
    const c = m ? this.byNonce.get(m[1]!) : undefined;
    if (!m || !c) { await this.spent(data, adapterId); return true; }
    if (c.owner.adapterId !== adapterId || c.owner.userId !== String(data.userId ?? "")) { data.ack?.(this.deps.text.notYours()); return true; }
    const key = `${c.owner.adapterId}:${c.owner.userId}`;
    if (c.guestChallenge && (!c.where || data.chatId !== c.where.chatId || data.messageId !== c.where.messageId)) {
      data.ack?.(this.deps.text.notYours());
      return true;
    }
    if (m[2] === "notme") {
      // Before or after Confirm: sign that session out (its authorization ends with it).
      const was = c.state;
      c.state = was === "confirmed" ? "revoked" : "denied";
      this.forget(c);
      this.byNonce.delete(c.nonce);
      this.persist();
      const out = this.deps.signOut(c.handle);
      this.deps.event("session_authorization_failed", { challenge: c.nonce, session: c.handle, actor: key, peer: c.peer, reason: was === "confirmed" ? "not_me_after_confirm" : "not_me",
        ...(out.durable ? {} : { durable: false }), ...(out.authorizationDurable ? {} : { authorization_durable: false }) });
      if (!out.durable || !out.authorizationDurable) this.deps.log.warn({ session: c.handle, durable: out.durable, authorizationDurable: out.authorizationDurable }, "Not me: the sign-out could not be saved");
      data.ack?.();
      // Said to the person only when it matters: the session itself was signed out in memory only (as POST /auth/logout
      // answers then). An authorization whose end was not saved cannot outlive a session that is gone for good.
      const text = (!out.durable ? this.deps.text.notSaved({ label: c.label })
        : was === "confirmed" ? this.deps.text.revoked({ label: c.label }) : this.deps.text.denied({ label: c.label })) + (out.tokens ?? "");
      await this.edit(c, text, null);
      return true;
    }
    // Confirm: only a pending card, before it expires, judged now.
    if (c.state !== "pending" || this.deps.now() >= c.expiresAt) {
      data.ack?.(this.deps.text.spent());
      if (c.state === "pending") await this.expire(c);
      return true;
    }
    this.forget(c);
    const r = c.guestChallenge ? this.deps.authorize(c.handle, c.peer, c.owner, c.guestChallenge)
      : this.deps.authorize(c.handle, c.peer, c.owner);
    data.ack?.();
    if (!r.ok) {
      c.state = "refused";
      this.byNonce.delete(c.nonce);
      this.persist();
      this.deps.event("session_authorization_failed", { challenge: c.nonce, session: c.handle, actor: key, peer: c.peer, reason: r.refusal });
      await this.edit(c, this.deps.text.refused({ label: c.label, refusal: r.refusal }), null);
      return true;
    }
    c.state = "confirmed";
    c.until = r.until;
    this.persist();
    this.deps.event("session_authorization_verified", { challenge: c.nonce, session: c.handle, actor: key, peer: c.peer });
    // The card stays as the notice, with Not me, for as long as the authorization lasts; then it says it ended.
    await this.edit(c, this.deps.text.confirmed({ label: c.label, peer: c.peer, until: r.until }), false);
    this.armEnd(c);
    return true;
  }

  /**
   * M-4333: a press on a card this process does not hold (spent, or from before card storage). Told so, and its buttons
   * are removed with the text kept: there is no card to say what it was, and its text still says what it asked.
   */
  private async spent(data: { chatId?: string; messageId?: string; threadId?: string; ack?: (notice?: string) => void }, adapterId: string): Promise<void> {
    data.ack?.(this.deps.text.spent());
    if (!data.chatId || !data.messageId || !this.deps.removeButtons) return;
    try { await this.deps.removeButtons(adapterId, { chatId: data.chatId, messageId: data.messageId, ...(data.threadId ? { threadId: data.threadId } : {}) }); }
    catch (err) { this.deps.log.warn({ err: (err as Error)?.message }, "Could not remove a spent authorization card's buttons"); }
  }
}

export { AUTHORIZATION_CALLBACK_PREFIX } from "./prompts/registry.js";
