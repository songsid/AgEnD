import { z } from "zod";
import { uuid } from "./validation.js";

/**
 * M-4399 PR2: the Hub tells the Fleet that holds a delivery that its asker withdrew the question, so the agent answering it
 * can stop. A notice only (no reply): the Fleet stops its agent's turn when, and only when, that turn is this exact question
 * (`roomId` and `messageId`: a group room's delivery id, as room.ask carried it; a 1:1 question's id). Older Fleets never
 * receive it; their late answer is discarded by the Hub as before.
 */
export const HUB_QUESTION_WITHDRAW_CAPABILITY = "question-withdraw-v1";
export const questionWithdrawSchema = z.strictObject({ roomId: uuid, messageId: uuid });
export type HubQuestionWithdraw = z.infer<typeof questionWithdrawSchema>;
