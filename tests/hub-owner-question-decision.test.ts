import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { OWNER_QUESTION_MIGRATION, OwnerQuestionDecisions } from "../src/hub/member/owner-question-decision.js";
import { SHARING_POLICY_WAIT_MS } from "../src/hub/member/sharing-policy.js";

describe("an owner's decision for a Hub question", () => {
  it("binds one decision to the original policy version, consent and question", () => {
    const db = new Database(":memory:");
    try {
      OWNER_QUESTION_MIGRATION.up(db);
      const decisions = new OwnerQuestionDecisions(db, () => 1000);
      const key = { scope: "direct" as const, messageId: "q", exposureId: "share", consentId: "consent", policyVersion: 2 };
      const wait = decisions.open(key, 1000)!;
      expect(wait).toMatchObject({ opened: true, outcome: "waiting" });
      expect(decisions.open(key, 2000)).toMatchObject({ id: wait.id, opened: false, since: 1000 });
      const room = decisions.open({ ...key, scope: "room" }, 1000)!;
      expect(room.id).not.toBe(wait.id);
      expect(decisions.decide(wait.id, { ...key, scope: "room" }, "allow", () => {})).toBe(false);
      expect(() => decisions.decide(wait.id, key, "allow", () => { throw Error("revoked"); })).toThrow("revoked");
      for (const change of [{ messageId: "q2" }, { consentId: "replacement" }, { exposureId: "other" }, { policyVersion: 3 }]) {
        expect(decisions.decide(wait.id, { ...key, ...change }, "allow", () => {})).toBe(false);
      }
      expect(decisions.decide(wait.id, key, "decline", () => {})).toBe(true);
      expect(decisions.decide(wait.id, key, "allow", () => {})).toBe(false);
      expect(new OwnerQuestionDecisions(db, () => 3000).open(key, 3000)?.outcome).toBe("decline");
    } finally { db.close(); }
  });
  it("expires an allowed question when its policy changes and refuses a mismatched new question", () => {
    const db = new Database(":memory:");
    try {
      OWNER_QUESTION_MIGRATION.up(db);
      const decisions = new OwnerQuestionDecisions(db, () => 1000);
      const input = { agent: "worker", scope: "direct" as const, messageId: "q", exposureId: "share",
        consentId: "consent", deadline: 1000 + SHARING_POLICY_WAIT_MS };
      const policy = { level: 3 as const, version: 3, text: "Ask first", savedAt: 1000,
        savedBy: { platform: "web" as const, id: "admin" } };
      const view = { exposureId: input.exposureId, consentId: input.consentId, legacy: false, policy };
      const inspect = (next = input) => decisions.inspect(next, view, () => {});
      for (const mismatch of [{ exposureId: "other" }, { consentId: "other" }]) {
        expect(() => inspect({ ...input, ...mismatch })).toThrow("Hub sharing consent changed");
      }
      expect(inspect()?.outcome).toBe("waiting");
      const [item] = decisions.waiting();
      expect(decisions.decide(item.id, item, "allow", () => {})).toBe(true);
      expect(inspect()?.outcome).toBe("allow");
      for (const replacement of [{ ...policy, version: 4 }, { ...policy, level: 2 as const }]) {
        expect(decisions.inspect(input, { ...view, policy: replacement }, () => {})).toEqual({ outcome: "expired", policyVersion: 3 });
      }
    } finally { db.close(); }
  });

  it("lists the oldest 50 waiting questions and advances after a decision", () => {
    const db = new Database(":memory:");
    try {
      OWNER_QUESTION_MIGRATION.up(db);
      const decisions = new OwnerQuestionDecisions(db, () => 1000);
      for (let i = 50; i >= 0; i--) {
        decisions.open({ scope: "direct", messageId: String(i), consentId: "consent", exposureId: "share", policyVersion: 1 }, i);
      }
      const page = decisions.waiting();
      expect(page.map(item => item.since)).toEqual(Array.from({length: 50}, (_, i) => i));
      expect(decisions.decide(page[0].id, page[0], "decline", () => {})).toBe(true);
      expect(decisions.waiting().at(-1)?.since).toBe(50);
    } finally { db.close(); }
  });

  it("expires at the original deadline, including after a restart", () => {
    const db = new Database(":memory:");
    try {
      OWNER_QUESTION_MIGRATION.up(db);
      const key = { scope: "direct" as const, messageId: "q", exposureId: "share", consentId: "consent", policyVersion: 1 };
      const id = new OwnerQuestionDecisions(db, () => 0).open(key, 0)!.id;
      const resumed = new OwnerQuestionDecisions(db, () => SHARING_POLICY_WAIT_MS);
      expect(resumed.decide(id, key, "allow", () => {})).toBe(false);
      expect(resumed.open(key, SHARING_POLICY_WAIT_MS)?.outcome).toBe("expired");
    } finally { db.close(); }
  });
});
