/** Retain a pinned Hub's security notice before ACK. No notice grants local or Hub authority. */
import type Database from "better-sqlite3";
import type { HubMigration } from "../db.js";
import type { HubAuditStore } from "../audit/index.js";
import type { HubPairingNotice, HubPairingNoticeStatus } from "../types.js";
import type { HubMemberLink } from "../client.js";
import { HUB_PAIRING_NOTICE_REVIEW_CAPABILITY, pairingNoticeV3Schema } from "../protocol.js";
import { HubProtocolError, parseStrictJson, uuid, validated } from "../validation.js";
import { randomUUID } from "node:crypto";

export const HUB_PAIRING_INBOX_MIGRATION: HubMigration = Object.freeze({ component: "s90-pairing-inbox", version: 3, up(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS hub_pairing_notice_inbox(id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS hub_pairing_notice_reviewed(id TEXT PRIMARY KEY REFERENCES hub_pairing_notice_inbox(id));`);
} });
export function createHubPairingNoticeInbox(options: {
  db: Database.Database; audit: Pick<HubAuditStore, "appendInTransaction">; current(): boolean; now(): number;
  /** Presentation notification after local retention; failure is retried and never acknowledged as shown. */
  changed?(): void;
}) {
  const check = () => { if (!options.current()) throw new HubProtocolError("unavailable"); };
  // Delete the review and its parent together, using the join time, not the review time.
  const prune = () => {
    const expired = options.db.prepare(`SELECT i.id FROM hub_pairing_notice_reviewed r
      JOIN hub_pairing_notice_inbox i ON i.id=r.id WHERE json_extract(i.body,'$.at') < ?`)
      .all(options.now() - 30 * 24 * 60 * 60 * 1000) as { id: string }[];
    if (!expired.length) return;
    const reviews = options.db.prepare("DELETE FROM hub_pairing_notice_reviewed WHERE id=?");
    const notices = options.db.prepare("DELETE FROM hub_pairing_notice_inbox WHERE id=?");
    for (const { id } of expired) {
      reviews.run(id);
      notices.run(id);
    }
  };
  const markReviewed = (id: string, current: () => boolean, policyVersion: number, allowMissing: boolean) => {
    validated(uuid, id);
    const assertCurrent = () => { check(); if (!current()) throw new HubProtocolError("stale"); };
    const changed = options.db.transaction(() => {
      assertCurrent();
      const row = options.db.prepare("SELECT body FROM hub_pairing_notice_inbox WHERE id=?").get(id) as { body: string } | undefined;
      if (!row) {
        if (allowMissing) return false;
        throw new HubProtocolError("not-found");
      }
      const notice = validated(pairingNoticeV3Schema, parseStrictJson(row.body));
      if (notice.id !== id) throw new HubProtocolError("uncertain");
      const inserted = options.db.prepare("INSERT OR IGNORE INTO hub_pairing_notice_reviewed VALUES(?)").run(id).changes;
      if (inserted) {
        const audit: unknown = options.audit.appendInTransaction({ id: randomUUID(), sequence: 0, at: options.now(), requestId: id,
          actor: { kind: "local-host" }, action: "pairing.notice-reviewed", result: "completed", fleetId: notice.fleetId,
          policyVersion }, options.db);
        if (audit && typeof (audit as { then?: unknown }).then === "function") {
          void Promise.resolve(audit).catch(() => undefined); throw new HubProtocolError("unavailable");
        }
      }
      prune();
      assertCurrent();
      return inserted !== 0;
    }).immediate();
    if (changed) options.changed?.();
  };
  return {
    list(): HubPairingNoticeStatus[] {
      check();
      options.db.transaction(prune).immediate();
      // Keep even the oldest unread item reachable when history exceeds the view limit.
      return (options.db.prepare(`SELECT * FROM (SELECT i.body,i.rowid seq,r.id reviewed FROM hub_pairing_notice_inbox i
        LEFT JOIN hub_pairing_notice_reviewed r ON r.id=i.id ORDER BY r.id IS NOT NULL, seq DESC LIMIT 1024) ORDER BY seq DESC`).all() as { body: string; reviewed: string | null }[])
        .map(row => ({ ...validated(pairingNoticeV3Schema, parseStrictJson(row.body)), ...(row.reviewed ? { reviewed: true as const } : {}) }));
    },
    markReviewed: (id: string, current: () => boolean) => markReviewed(id, current, 0, false),
    async receiveReview(id: string, link: HubMemberLink): Promise<void> {
      if (!link.features.has(HUB_PAIRING_NOTICE_REVIEW_CAPABILITY) || !link.features.has("welcome-caps-v1") ||
        !link.features.has("pairing-notices-v1")) throw new HubProtocolError("incompatible");
      // A restored inbox may predate the Hub's delivery record. An absent notice is already
      // absent from the pending list, so retire the review retry without recording a local review.
      markReviewed(id, () => link.current(), link.revocationVersion, true);
      check(); if (!link.current()) return;
      await link.send({ v: 1, type: "pairing.notice-review-ack", requestId: id, linkEpoch: link.linkEpoch, payload: { id } });
    },
    async receive(input: HubPairingNotice, link: HubMemberLink): Promise<void> {
      const notice = validated(pairingNoticeV3Schema, input); check();
      if (!link.current() || !link.features.has("welcome-caps-v1") || !link.features.has("pairing-notices-v1")) throw new HubProtocolError("incompatible");
      if (notice.source === "code" && !link.features.has("pairing-notices-v3")) throw new HubProtocolError("incompatible");
      if (notice.source === "manual" && !link.features.has("pairing-notices-v2")) throw new HubProtocolError("incompatible");
      options.db.transaction(() => {
        check(); if (!link.current()) throw new HubProtocolError("stale");
        const prior = options.db.prepare("SELECT body FROM hub_pairing_notice_inbox WHERE id=?").get(notice.id) as { body: string } | undefined;
        if (prior) {
          const retained = validated(pairingNoticeV3Schema, parseStrictJson(prior.body));
          // A lost ACK can be replayed after the named fleet was revoked. Only that monotonic projection may change.
          if (JSON.stringify({ ...retained, revoked: notice.revoked }) !== JSON.stringify(notice)
            || (retained.revoked && !notice.revoked)) throw new HubProtocolError("conflict");
          if (retained.revoked === notice.revoked) return;
        }
        if (!prior) {
          prune();
          const unread = options.db.prepare(`SELECT count(*) n FROM hub_pairing_notice_inbox i
            LEFT JOIN hub_pairing_notice_reviewed r ON r.id=i.id WHERE r.id IS NULL`).get() as { n: number };
          if (unread.n >= 1024) throw new HubProtocolError("backpressure");
        }
        const audit: unknown = options.audit.appendInTransaction({ id: randomUUID(), sequence: 0, at: options.now(), requestId: notice.id,
          actor: { kind: "local-host" }, action: prior ? "pairing.notice-updated" : "pairing.notice-retained", result: "completed", fleetId: notice.fleetId,
          policyVersion: link.revocationVersion }, options.db);
        if (audit && typeof (audit as { then?: unknown }).then === "function") {
          void Promise.resolve(audit).catch(() => undefined); throw new HubProtocolError("unavailable");
        }
        options.db.prepare("INSERT INTO hub_pairing_notice_inbox VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body").run(notice.id, JSON.stringify(notice));
        check(); if (!link.current()) throw new HubProtocolError("stale");
      }).immediate();
      options.changed?.();
      check(); if (!link.current()) return;
      await link.send({ v: 1, type: "pairing.notice-ack", requestId: notice.id, linkEpoch: link.linkEpoch, payload: { id: notice.id } });
    },
  };
}

export type HubPairingNoticeController = Pick<ReturnType<typeof createHubPairingNoticeInbox>, "list" | "markReviewed">;
