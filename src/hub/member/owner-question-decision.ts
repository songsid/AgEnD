import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { SHARING_POLICY_WAIT_MS, type HubSharingPolicyView } from "./sharing-policy.js";

export function ownerQuestionFinalText(outcome: "decline" | "expired"): string {
  return outcome === "expired" ? "The owner’s decision window expired." : "The owner declined this question.";
}

export type OwnerQuestionDecision = "allow" | "decline";
export interface OwnerQuestionKey {
  scope: "direct" | "room";
  messageId: string;
  exposureId: string;
  consentId: string;
  policyVersion: number;
}
export const OWNER_QUESTION_MIGRATION = {
  component: "owner-question-decisions",
  version: 1,
  up(db: Database.Database) {
    // The private question and asker stay in their existing journal.
    db.exec(`CREATE TABLE IF NOT EXISTS hub_owner_questions(
      scope TEXT NOT NULL CHECK(scope IN ('direct','room')), message_id TEXT NOT NULL, exposure_id TEXT NOT NULL, consent_id TEXT NOT NULL,
      policy_version INTEGER NOT NULL, decision_id TEXT NOT NULL UNIQUE,
      since INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK(outcome IN ('waiting','allow','decline','expired')),
      PRIMARY KEY(scope,message_id))`);
  },
};

export class OwnerQuestionDecisions {
  constructor(private readonly db: Database.Database, private readonly now: () => number) {}

  open(key: OwnerQuestionKey, since: number) {
    const added = this.db.prepare(`INSERT OR IGNORE INTO hub_owner_questions
      VALUES (?,?,?,?,?,?,?,?,'waiting')`).run(key.scope, key.messageId, key.exposureId, key.consentId,
      key.policyVersion, randomUUID(), since, since + SHARING_POLICY_WAIT_MS);
    const row = this.db.prepare(`SELECT decision_id AS id, since, expires_at AS expiresAt, outcome
      FROM hub_owner_questions WHERE scope=? AND message_id=? AND exposure_id=? AND consent_id=? AND policy_version=?`)
      .get(key.scope, key.messageId, key.exposureId, key.consentId, key.policyVersion) as
      { id: string; since: number; expiresAt: number; outcome: OwnerQuestionDecision | "waiting" | "expired" } | undefined;
    if (!row) return null;
    if (row.outcome === "waiting" && row.expiresAt <= this.now()) {
      this.db.prepare("UPDATE hub_owner_questions SET outcome='expired' WHERE decision_id=? AND outcome='waiting'").run(row.id);
      row.outcome = "expired";
    }
    return { ...row, opened: added.changes === 1 };
  }

  inspect(input: Parameters<OwnerQuestionGate["inspect"]>[0], view: HubSharingPolicyView | null,
    onWait: () => void): ReturnType<OwnerQuestionGate["inspect"]> {
    // A saved decision belongs to the policy the owner saw. A replacement cannot release the old question.
    const prior = this.previous(input.scope, input.messageId);
    if (prior && (view?.policy?.level !== 3 || prior.exposureId !== view.exposureId ||
        prior.consentId !== view.consentId || prior.policyVersion !== view.policy.version)) {
      return { outcome: "expired", policyVersion: prior.policyVersion };
    }
    if (view?.policy?.level !== 3) return null;
    if (view.consentId !== input.consentId || view.exposureId !== input.exposureId) throw Error("Hub sharing consent changed");
    const policyVersion = view.policy.version;
    if (input.deadline === null) return { outcome: "expired", policyVersion };
    const entry = this.open({ ...input, policyVersion }, input.deadline - SHARING_POLICY_WAIT_MS);
    if (!entry) throw Error("Hub owner decision unavailable");
    if (entry.opened && entry.outcome === "waiting") onWait();
    return { outcome: entry.outcome, policyVersion };
  }

  previous(scope: OwnerQuestionKey["scope"], messageId: string) {
    return this.db.prepare(`SELECT exposure_id AS exposureId, consent_id AS consentId, policy_version AS policyVersion
      FROM hub_owner_questions WHERE scope=? AND message_id=? LIMIT 1`).get(scope, messageId) as
      Pick<OwnerQuestionKey,"exposureId"|"consentId"|"policyVersion"> | undefined;
  }

  isWaiting(scope: OwnerQuestionKey["scope"], messageId: string, exposureId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM hub_owner_questions WHERE scope=? AND message_id=?
      AND exposure_id=? AND outcome='waiting' AND expires_at>?`).get(scope, messageId, exposureId, this.now());
  }

  pruneForgottenQuestions(): void {
    this.db.exec(`DELETE FROM hub_owner_questions AS decision
      WHERE (scope='direct' AND NOT EXISTS (SELECT 1 FROM hub_representative_questions AS question WHERE question.message_id=decision.message_id))
         OR (scope='room' AND NOT EXISTS (SELECT 1 FROM hub_room_asks AS question WHERE question.message_id=decision.message_id))`);
  }

  nextDeadline(): number | null {
    const row = this.db.prepare("SELECT MIN(expires_at) AS deadline FROM hub_owner_questions WHERE outcome='waiting'").get() as { deadline: number | null };
    return row.deadline;
  }

  expireDue(): Array<{ scope: "direct" | "room"; messageId: string }> {
    return this.db.prepare(`UPDATE hub_owner_questions SET outcome='expired'
      WHERE outcome='waiting' AND expires_at<=? RETURNING scope, message_id AS messageId`)
      .all(this.now()) as Array<{ scope: "direct" | "room"; messageId: string }>;
  }

  waiting(): Array<OwnerQuestionKey & { id: string; since: number }> {
    return this.db.prepare(`SELECT scope, message_id AS messageId, exposure_id AS exposureId, consent_id AS consentId,
      policy_version AS policyVersion, decision_id AS id, since FROM hub_owner_questions
      WHERE outcome='waiting' AND expires_at>? ORDER BY since, rowid LIMIT 50`).all(this.now()) as Array<OwnerQuestionKey & { id: string; since: number }>;
  }

  decide(id: string, key: OwnerQuestionKey, decision: OwnerQuestionDecision, assertAdmin: () => void): boolean {
    assertAdmin();
    return this.db.prepare(`UPDATE hub_owner_questions SET outcome=? WHERE decision_id=? AND scope=? AND message_id=?
      AND exposure_id=? AND consent_id=? AND policy_version=? AND expires_at>? AND outcome='waiting'`)
      .run(decision, id, key.scope, key.messageId, key.exposureId, key.consentId, key.policyVersion, this.now()).changes === 1;
  }
}

export interface OwnerQuestionItem {
  id: string;
  agent: string;
  asker: string;
  text: string;
  since: number;
  /** #5946: the Hub's own test question: no person asked it. */
  test?: true;
}
export interface OwnerQuestionInbox {
  list(): OwnerQuestionItem[];
  decide(id: string, decision: OwnerQuestionDecision, assertAdmin: () => void): boolean;
}

export interface OwnerQuestionGate {
  inspect(input: { scope: "direct" | "room"; agent: string; messageId: string; exposureId: string; consentId: string; deadline: number | null }):
    { outcome: "waiting" | "allow" | "decline" | "expired"; policyVersion: number } | null;
}
