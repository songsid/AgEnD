import { tForLocale, type Locale } from "../locale.js";
import type { ContactPerson } from "../contact-auth-types.js";
import { SETTINGS_CONFIRM_CALLBACK_PREFIX, WEB_MIRRORED_PROMPT_PREFIXES } from "./registry.js";
import type { PromptDecision } from "./settle.js";
import type { NonceButtonEntry } from "./spec.js";

export interface WebPromptViewer {
  actor: ContactPerson | null;
  /** M-5982: the chat app this browser's account confirmed through; absent for an authorization from before AgEnD kept it. */
  signInApp?: "discord" | "telegram";
}

type WebPromptCard = NonNullable<NonceButtonEntry["web"]> & { kind: "answer"; instance: string; nonce: string; since: number };
type WebPromptStatus = {
  kind: "status";
  status: "settings";
  platform: "discord" | "telegram";
  instance: string;
  nonce: string;
  expiresAt: number;
  since: number;
};
export type WebPrompt = WebPromptCard | WebPromptStatus;
export type WebPromptResult = "answered" | "continued" | "refused" | "stale" | "stopped" | "partial";
export type WebPromptProgress = WebPromptResult | "pending";
export type WebPromptCompletion = { nonce: string; result: WebPromptResult; decision: PromptDecision; partialText?: Record<Locale, string> };

export function webPromptKind(prefix: string): "answer" | "settings" | undefined {
  if (prefix === SETTINGS_CONFIRM_CALLBACK_PREFIX) return "settings";
  if (WEB_MIRRORED_PROMPT_PREFIXES.has(prefix)) return "answer";
  return undefined;
}

// Transport metadata is held beside the frame. The card's authority, keys
// and private body never enter the serialized event.
const entries = new WeakMap<object, { entry: NonceButtonEntry; progress?: WebPromptProgress }>();

export function webPromptFrame<T extends object>(entry: NonceButtonEntry, frame: T, progress?: WebPromptProgress): T {
  entries.set(frame, { entry, progress });
  return frame;
}

export function webPromptDelivery(frame: unknown) {
  return frame && typeof frame === "object" ? entries.get(frame) : undefined;
}

const completed = new WeakMap<NonceButtonEntry, WebPromptCompletion>();

export function recordWebPromptCompletion(entry: NonceButtonEntry, result: WebPromptResult): void {
  if (!entry.nonce || !entry.decision) return;
  const key = "codex.policy_recourse.handoff_partial";
  completed.set(entry, { nonce: entry.nonce, result, decision: entry.decision,
    ...(result === "partial" ? { partialText: { en: tForLocale("en", key), "zh-TW": tForLocale("zh-TW", key) } } : {}) });
}

export function webPromptCompletion(entry: NonceButtonEntry): WebPromptCompletion | undefined {
  return completed.get(entry);
}
