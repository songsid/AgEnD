import { z } from "zod";
import { t } from "../locale.js";
import type { DurablePromptKind } from "./durable-spec.js";

export const ADVANCED_TIP_PROMPT_KIND = "tip-unlock";
export const ADVANCED_TIP_OWNER = "advanced-tips";

export const advancedTipPrompt: DurablePromptKind = {
  ownerService: ADVANCED_TIP_OWNER,
  restart: "resume",
  press: "fleet-admin",
  view: "posted-message",
  actions: new Set(["unlock"]),
  displayFields: z.strictObject({}),
  title: () => t("tips.advanced.unlock_prompt"),
  outcomes: new Map([
    ["unlocked", { state: "done", fields: z.strictObject({}), line: () => t("tips.advanced.unlocked") }],
    ["already-unlocked", { state: "done", fields: z.strictObject({}), line: () => t("tips.advanced.already_unlocked") }],
    ["unlock-failed", { state: "failed", fields: z.strictObject({}), line: () => t("tips.unavailable") }],
  ]),
};
