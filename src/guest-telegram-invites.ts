/**
 * #5582 (M-4858 PR 2): One-time Telegram start-link invites for Settings → Guests → Add a person.
 *
 * Security invariants:
 * - Tokens are 128-bit random hex (`gi_<32 hex>` in the `https://t.me/<bot>?start=gi_<token>` link).
 * - Only `sha256(rawToken)` (`token_hash`) is persisted in SQLite — the raw token is returned once on creation,
 *   never stored, never listed, and never logged.
 * - Redemption is atomic (`UPDATE ... WHERE redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ?`)
 *   inside an `.immediate()` transaction so concurrent clicks can never double-redeem.
 * - Redemption binds the Telegram account only (no agents granted automatically); the admin chooses agents and
 *   saves through the existing confirmation-gated grant flow.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export const GUEST_TG_INVITE_TTL_MS = 24 * 60 * 60_000;
export const GUEST_TG_INVITE_REDEEMED_SHOW_MS = 7 * 24 * 60 * 60_000;
export const GUEST_TG_INVITE_KEEP_MS = 30 * 24 * 60 * 60_000;
export const GUEST_TG_INVITE_MAX_ACTIVE = 20;
export const GUEST_TG_INVITE_LIST_MAX = 20;
export const GUEST_TG_INVITE_LABEL_MAX = 80;
export const GUEST_TG_INVITE_TOKEN_RE = /^[0-9a-f]{32}$/;

export interface GuestTelegramInviteView {
  id: string;
  adapterId: string;
  label: string | null;
  createdAt: number;
  expiresAt: number;
  redeemedAt: number | null;
  redeemedUserId: string | null;
  redeemedUsername: string | null;
  redeemedDisplayName: string | null;
}

export type CreateGuestTelegramInviteResult =
  | { ok: true; invite: GuestTelegramInviteView; rawToken: string }
  | { ok: false; code: "limit_reached" };

export function hashGuestTelegramToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function sanitizeInviteLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, GUEST_TG_INVITE_LABEL_MAX);
  return cleaned || null;
}

export function initializeGuestTelegramInvites(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS guest_telegram_invites (
    id TEXT PRIMARY KEY,
    adapter_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    redeemed_at INTEGER,
    redeemed_user_id TEXT,
    redeemed_username TEXT,
    redeemed_display_name TEXT,
    revoked_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_guest_tg_invites_adapter ON guest_telegram_invites(adapter_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_guest_tg_invites_expires ON guest_telegram_invites(expires_at);
  CREATE INDEX IF NOT EXISTS idx_guest_tg_invites_redeemed ON guest_telegram_invites(adapter_id, redeemed_user_id);`);
}

interface RawRow {
  id: string;
  adapter_id: string;
  label: string | null;
  created_at: number;
  expires_at: number;
  redeemed_at: number | null;
  redeemed_user_id: string | null;
  redeemed_username: string | null;
  redeemed_display_name: string | null;
}

function toView(r: RawRow): GuestTelegramInviteView {
  return {
    id: r.id,
    adapterId: r.adapter_id,
    label: r.label,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    redeemedAt: r.redeemed_at,
    redeemedUserId: r.redeemed_user_id,
    redeemedUsername: r.redeemed_username,
    redeemedDisplayName: r.redeemed_display_name,
  };
}

export function createGuestTelegramInviteRow(
  db: Database.Database,
  input: { adapterId: string; label?: string | null; createdBy: string; now?: number; ttlMs?: number },
): CreateGuestTelegramInviteResult {
  const now = input.now ?? Date.now();
  const ttlMs = input.ttlMs ?? GUEST_TG_INVITE_TTL_MS;
  const label = sanitizeInviteLabel(input.label);
  return db.transaction((): CreateGuestTelegramInviteResult => {
    const active = (db.prepare(
      "SELECT COUNT(*) AS n FROM guest_telegram_invites WHERE redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ?",
    ).get(now) as { n: number }).n;
    if (active >= GUEST_TG_INVITE_MAX_ACTIVE) return { ok: false, code: "limit_reached" };
    const id = randomUUID();
    const rawToken = randomBytes(16).toString("hex");
    const tokenHash = hashGuestTelegramToken(rawToken);
    const expiresAt = now + ttlMs;
    db.prepare(
      `INSERT INTO guest_telegram_invites (id, adapter_id, token_hash, label, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, input.adapterId, tokenHash, label, input.createdBy, now, expiresAt);
    return {
      ok: true,
      rawToken,
      invite: {
        id,
        adapterId: input.adapterId,
        label,
        createdAt: now,
        expiresAt,
        redeemedAt: null,
        redeemedUserId: null,
        redeemedUsername: null,
        redeemedDisplayName: null,
      },
    };
  }).immediate();
}

export function redeemGuestTelegramInviteRow(
  db: Database.Database,
  input: { adapterId: string; rawToken: string; userId: string; username: string | null; displayName: string; now?: number },
): GuestTelegramInviteView | null {
  if (!input.adapterId || !input.userId || !GUEST_TG_INVITE_TOKEN_RE.test(input.rawToken)) return null;
  const now = input.now ?? Date.now();
  const tokenHash = hashGuestTelegramToken(input.rawToken);
  const cleanName = (input.displayName.replace(/[\u0000-\u001f\u007f]/g, " ").trim() || input.userId).slice(0, 100);
  const cleanUser = input.username ? input.username.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64) || null : null;
  return db.transaction((): GuestTelegramInviteView | null => {
    const updated = db.prepare(
      `UPDATE guest_telegram_invites
         SET redeemed_at = ?, redeemed_user_id = ?, redeemed_username = ?, redeemed_display_name = ?
       WHERE adapter_id = ? AND token_hash = ? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    ).run(now, input.userId, cleanUser, cleanName, input.adapterId, tokenHash, now);
    if (updated.changes !== 1) return null;
    const row = db.prepare(
      `SELECT id, adapter_id, label, created_at, expires_at, redeemed_at, redeemed_user_id, redeemed_username, redeemed_display_name
         FROM guest_telegram_invites WHERE adapter_id = ? AND token_hash = ?`,
    ).get(input.adapterId, tokenHash) as RawRow | undefined;
    return row ? toView(row) : null;
  }).immediate();
}

export function revokeGuestTelegramInviteRow(db: Database.Database, id: string, now = Date.now()): boolean {
  if (!id) return false;
  return db.prepare(
    "UPDATE guest_telegram_invites SET revoked_at = ? WHERE id = ? AND redeemed_at IS NULL AND revoked_at IS NULL",
  ).run(now, id).changes > 0;
}

export function listGuestTelegramInviteRows(
  db: Database.Database,
  now = Date.now(),
  limit = GUEST_TG_INVITE_LIST_MAX,
): GuestTelegramInviteView[] {
  const redeemedCutoff = now - GUEST_TG_INVITE_REDEEMED_SHOW_MS;
  const rows = db.prepare(
    `SELECT id, adapter_id, label, created_at, expires_at, redeemed_at, redeemed_user_id, redeemed_username, redeemed_display_name
       FROM guest_telegram_invites
      WHERE revoked_at IS NULL
        AND ((redeemed_at IS NULL AND expires_at > ?) OR (redeemed_at IS NOT NULL AND redeemed_at >= ?))
      ORDER BY created_at DESC LIMIT ?`,
  ).all(now, redeemedCutoff, Math.max(1, Math.min(limit, GUEST_TG_INVITE_LIST_MAX))) as RawRow[];
  return rows.map(toView);
}

export function isRedeemedTelegramGuest(db: Database.Database, adapterId: string, userId: string): boolean {
  return !!db.prepare(
    "SELECT 1 FROM guest_telegram_invites WHERE adapter_id = ? AND redeemed_user_id = ? AND redeemed_at IS NOT NULL LIMIT 1",
  ).get(adapterId, userId);
}

export function redeemedTelegramGuestInfo(
  db: Database.Database,
  adapterId: string,
  userId: string,
): { username: string | null; displayName: string } | null {
  const row = db.prepare(
    `SELECT redeemed_username, redeemed_display_name FROM guest_telegram_invites
      WHERE adapter_id = ? AND redeemed_user_id = ? AND redeemed_at IS NOT NULL
      ORDER BY redeemed_at DESC LIMIT 1`,
  ).get(adapterId, userId) as { redeemed_username: string | null; redeemed_display_name: string | null } | undefined;
  if (!row) return null;
  return { username: row.redeemed_username, displayName: row.redeemed_display_name || userId };
}

export function pruneGuestTelegramInvites(db: Database.Database, cutoffMs = Date.now() - GUEST_TG_INVITE_KEEP_MS): number {
  return db.prepare(
    `DELETE FROM guest_telegram_invites
      WHERE (revoked_at IS NOT NULL AND revoked_at < ?)
         OR (redeemed_at IS NOT NULL AND redeemed_at < ?)
         OR (redeemed_at IS NULL AND expires_at < ?)`,
  ).run(cutoffMs, cutoffMs, cutoffMs).changes;
}
