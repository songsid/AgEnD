/**
 * #5946: a test question. The Hub itself asks a newly shared agent one short question, so its owner sees that sharing
 * works. It is asked with the owner's own access and is kept apart from every chat, on both sides.
 *
 * The mark is inside the signed identity, so nobody but the Hub can set or remove it, and no field an older version does
 * not know is stored: a test names itself as its room and as its access. A real question can't, for its room and its
 * access exist before the Hub makes up its id. Only a Fleet that announces the feature below is ever sent one.
 */
import { z } from "zod";
import type { HubAskerEnvelope } from "./types.js";

/** Travels on the connect header (HUB_HEADER_FEATURES), both ways. */
export const HUB_TEST_QUESTION_CAPABILITY = "test-question-v1";
/** One short sentence, no tools, nothing about any person. */
export const HUB_TEST_QUESTION_TEXT = "Hub test: please answer in one short sentence that you can receive Hub questions.";
/** At most one test a minute for one agent, whoever or whatever asks for it. */
export const HUB_TEST_INTERVAL_MS = 60_000;
/** An open test nobody answered for this long is shown as slow. A later answer still counts. */
export const HUB_TEST_SLOW_MS = 10 * 60_000;

/** Why a test ended on the Fleet, beyond the reasons any question has. Sent on its "failed" receipt. */
export const TEST_NO_POLICY = "test-no-policy";
export const TEST_DECLINED = "test-declined";
export const TEST_APPROVAL_EXPIRED = "test-approval-expired";
export const TEST_AGENT_STOPPED = "test-agent-stopped";
export const TEST_END_REASONS = [TEST_NO_POLICY, TEST_DECLINED, TEST_APPROVAL_EXPIRED, TEST_AGENT_STOPPED] as const;
export type HubTestEndReason = typeof TEST_END_REASONS[number];

export function isTestIdentity(e: Pick<HubAskerEnvelope, "messageId" | "roomId" | "grantId" | "asker" | "owner">): boolean {
  return e.roomId === e.messageId && e.grantId === e.messageId && e.asker.realm === e.owner.realm && e.asker.objectId === e.owner.objectId;
}

/** What both pages show. `at`: when it was answered or ended. */
export const HUB_TEST_REASONS = ["policy", "declined", "approval-expired", "stopped", "cannot-answer", "no-answer", "slow", "offline", "not-allowed", "failed"] as const;
export type HubTestReason = typeof HUB_TEST_REASONS[number];
const at = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const hubTestViewSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("none") }),
  /** The agent's Fleet can't take a test: it has to be updated first. */
  z.strictObject({ state: z.literal("update-fleet") }),
  z.strictObject({ state: z.literal("testing") }),
  z.strictObject({ state: z.literal("approval") }),
  z.strictObject({ state: z.literal("answered"), at }),
  /** runs: the test runs by itself once the agent has a sharing policy (only with reason "policy"). */
  z.strictObject({ state: z.literal("failed"), reason: z.enum(HUB_TEST_REASONS), at, runs: z.literal(true).optional() }),
]);
export type HubTestView = z.infer<typeof hubTestViewSchema>;
