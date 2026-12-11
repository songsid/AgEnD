import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { HubProtocolError } from "../validation.js";

export const SHARING_POLICY_WAIT_MS = 24 * 60 * 60_000;
const level = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const actor = z.strictObject({ platform: z.enum(["discord", "telegram", "web"]), id: z.string().trim().min(1).max(256) });
const policy = z.strictObject({
  level, text: z.string().refine(s => !!s.trim() && Buffer.byteLength(s) <= 2048),
  version: z.number().int().positive(), savedBy: actor, savedAt: z.number().int().nonnegative(),
});
export type HubSharingPolicy = z.infer<typeof policy>;
export interface HubSharingPolicyView {
  exposureId: string; consentId: string; legacy: boolean; policy: HubSharingPolicy | null;
}
export interface HubSharingPolicyInput {
  agent: string; exposureId: string; consentId: string; expectedVersion: number; level: HubSharingPolicy["level"]; text: string;
}
export interface HubSharingPolicyHold {
  agent: string; holdId: string; exposureId: string; consentId: string; count: number; since: number; expiresAt: number;
}

export function migrateSharingPolicies(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS hub_sharing_policies(
    exposure_id TEXT PRIMARY KEY, legacy INTEGER NOT NULL, notice INTEGER NOT NULL, policy TEXT);
    CREATE TABLE IF NOT EXISTS hub_sharing_waits(
    message_id TEXT PRIMARY KEY, hold_id TEXT NOT NULL, exposure_id TEXT NOT NULL, consent_id TEXT NOT NULL, since INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS hub_sharing_waits_deadline ON hub_sharing_waits(expires_at);
    CREATE INDEX IF NOT EXISTS hub_sharing_waits_share ON hub_sharing_waits(exposure_id,consent_id,expires_at);
    INSERT OR IGNORE INTO hub_sharing_policies(exposure_id,legacy,notice)
    SELECT id,1,1 FROM hub_exposures WHERE json_extract(committed,'$.providerId')='agent'
    AND json_extract(committed,'$.exposure.state') IN ('published','frozen');`);
}

export function readSharingPolicy(db: Database.Database, exposureId: string, consentId: string): HubSharingPolicyView {
  const row = db.prepare("SELECT legacy,policy FROM hub_sharing_policies WHERE exposure_id=?").get(exposureId) as
    { legacy: number; policy: string | null } | undefined;
  if (!row) throw new HubProtocolError("uncertain");
  return { exposureId, consentId, legacy: row.legacy === 1, policy: row.policy === null ? null : policy.parse(JSON.parse(row.policy)) };
}
/** M-4370: the share's question turn answers only with report_result (it has a sharing policy, as deliverHubQuestion
 * marks it). No local share counts as one; a missing row throws, which the caller also counts as one. */
export function sharingAnswerOnly(db: Database.Database, exposureId: string, consentId: string | undefined): boolean {
  return consentId === undefined || !!readSharingPolicy(db, exposureId, consentId).policy;
}
export function checkedSharingPolicy(input: HubSharingPolicyInput, savedBy: HubSharingPolicy["savedBy"], now: number): HubSharingPolicy {
  return policy.parse({ level: input.level, text: input.text, version: input.expectedVersion + 1, savedBy, savedAt: now });
}
export function recordPolicyWait(db: Database.Database, messageId: string, exposureId: string, consentId: string, now: number, admittedAt = now): boolean {
  const current = db.prepare("SELECT hold_id,since,expires_at FROM hub_sharing_waits WHERE exposure_id=? AND consent_id=? AND expires_at>? LIMIT 1")
    .get(exposureId, consentId, now) as { hold_id: string; since: number; expires_at: number } | undefined;
  return db.prepare("INSERT OR IGNORE INTO hub_sharing_waits VALUES(?,?,?,?,?,?)")
    .run(messageId, current?.hold_id ?? randomUUID(), exposureId, consentId, current?.since ?? admittedAt, admittedAt + SHARING_POLICY_WAIT_MS).changes > 0;
}
export function readPolicyHold(db: Database.Database, agent: string, exposureId: string, consentId: string, now: number): HubSharingPolicyHold | null {
  const row = db.prepare("SELECT hold_id holdId,COUNT(*) count,MIN(since) since,MIN(expires_at) expiresAt FROM hub_sharing_waits WHERE exposure_id=? AND consent_id=? AND expires_at>?")
    .get(exposureId, consentId, now) as { holdId: string; count: number; since: number; expiresAt: number };
  return row.count ? { agent, exposureId, consentId, ...row } : null;
}
