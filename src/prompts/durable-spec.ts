import { z } from "zod";

/** Persist identifiers, never provider credentials, session capabilities or display names. */
const identifier = z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:-]+$/);
const kind = z.string().min(1).max(64).regex(/^[a-z][a-z0-9-]*$/);
const time = z.number().int().nonnegative();
const oneLine = z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/);

export const promptPlaceSchema = z.strictObject({
  platform: z.enum(["telegram", "discord", "web"]),
  adapterId: identifier,
  chatId: identifier,
  threadId: identifier.optional(),
  messageId: identifier,
});

export const promptOwnerSchema = z.strictObject({
  service: kind,
  ref: identifier,
});

export const durablePromptSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  kind,
  state: z.enum(["open", "done", "refused", "failed", "partial", "uncertain", "expired", "ended-restart"]),
  deadline: time,
  place: promptPlaceSchema,
  press: kind,
  view: kind,
  title: oneLine,
  summary: oneLine.optional(),
  owner: promptOwnerSchema,
});

export const promptActorSchema = z.strictObject({
  platform: promptPlaceSchema.shape.platform,
  userId: identifier,
});

export const promptClaimSchema = z.strictObject({
  actor: promptActorSchema,
  action: kind,
  attempt: z.number().int().positive(),
  executionKey: z.string().regex(/^[a-f0-9]{32}:[1-9][0-9]*$/),
  time,
});

export const promptOutcomeStateSchema = z.enum(["open", "done", "refused", "failed", "partial", "uncertain"]);
const promptOutcomeBaseSchema = z.strictObject({
  state: promptOutcomeStateSchema,
  code: kind,
  fields: z.record(kind, z.union([oneLine, z.number().finite(), z.boolean()])),
  time,
});

export type DurablePrompt = z.infer<typeof durablePromptSchema>;
export type PromptClaim = z.infer<typeof promptClaimSchema>;
export type PromptActor = z.infer<typeof promptActorSchema>;
export type PromptOutcome = z.infer<typeof promptOutcomeBaseSchema>;
export type SafePromptFields = PromptOutcome["fields"];

export interface DurablePromptPost {
  kind: string;
  owner: DurablePrompt["owner"];
  display: SafePromptFields;
}

/** A prompt kind declares the only fields its titles and outcomes may read. */
export interface DurablePromptKind {
  ownerService: string;
  press: string;
  view: string;
  restart: "resume" | "close";
  actions: ReadonlySet<string>;
  displayFields: z.ZodType<SafePromptFields>;
  title(fields: SafePromptFields): string;
  summary?(fields: SafePromptFields): string;
  outcomes: ReadonlyMap<string, {
    state: PromptOutcome["state"];
    fields: z.ZodType<SafePromptFields>;
    line(fields: SafePromptFields): string;
  }>;
}

export function checkedPromptOutcome(spec: DurablePromptKind, outcome: PromptOutcome): PromptOutcome {
  const parsed = promptOutcomeBaseSchema.parse(outcome);
  if ((parsed.code === "ended-uncertain" || parsed.code === "uncertain-live")
      && parsed.state === "uncertain" && Object.keys(parsed.fields).length === 0) return parsed;
  const declaration = spec.outcomes.get(parsed.code);
  if (!declaration || parsed.state !== declaration.state) throw new Error("Undeclared prompt outcome");
  return { ...parsed, fields: declaration.fields.parse(parsed.fields) };
}
