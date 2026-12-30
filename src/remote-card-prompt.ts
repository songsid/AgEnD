import { policyRecourseChoices } from "./codex-policy-recourse-copy.js";
/**
 * #2675: how a card a CLI shows in place of its composer is put to a person in the chat — the message, its buttons
 * (platform) and actions (dashboard), and the action a button id stands for. Pure: the fleet posts it and keys the
 * answer (remote-card-answer.ts through the daemon).
 */
import type { RemoteCard } from "./backend/types.js";
import type { RemoteCardAction, RemoteCardOutcome } from "./remote-card-answer.js";
import { t } from "./locale.js";

/** Answers per page in chat: Discord's 25 buttons less room for Skip / Back, "in words" and the page buttons. */
export const REMOTE_CARD_PAGE_OPTIONS = 20;
/** M-5654: a confirm press this soon after its step appeared is the tap before it, made twice. */
const CONFIRM_GUARD_MS = 800;
/** A button label's length at most (Discord's limit is 80; long ones are clipped with an ellipsis). */
const LABEL_MAX = 60;
/** A typed answer's length at most. */
export const REMOTE_CARD_TEXT_MAX = 4_000;

const clip = (text: string, max = LABEL_MAX) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export interface RemoteCardPrompt {
  /** The card's whole text, its options listed. The chat's is remoteCardChatView's, built from `parts`. */
  message: string;
  /** M-5888: the dashboard's, when its buttons say all that `message` lists: the question and who may answer. */
  webMessage?: string;
  /** The chat's text in parts: `rows` are the options' lines, in order; `hints` what the dashboard shows under their buttons. */
  parts: { head: string[]; rows: string[]; hints: Array<string | undefined>; foot: string[] };
  /** The card's answers: `action` is the id after `<prefix><nonce>:`. */
  choices: Array<{ action: string; label: string; webLabel?: string; hint?: string; role?: import("./backend/types.js").RemoteCardRole; confirmation?: import("./backend/types.js").RemoteCardOption["confirmation"] }>;
  /** M-3757: the dashboard's compact form of this card, when it has one. */
  view?: import("./backend/types.js").RemoteCardView;
  /** The dashboard's extra action: the typed answer, which the platform takes as a reply to the message instead. */
  webInput: { action: string; label: string } | null;
}

/** M-3757: a usage-credits choice's confirmation, naming the agent (`agent`: its shown name). */
function usageCreditsConfirmation(agent: string, u: { model: string; picker: boolean }) {
  return { title: t(u.picker ? "claude.usage_credits.confirm_title_picker" : "claude.usage_credits.confirm_title", agent, u.model),
    message: t("claude.usage_credits.confirm_message", agent), confirmLabel: t("claude.usage_credits.confirm_label") };
}

/** M-5660: a bigger plan costs money too, and it is the account's, not only this agent's. */
function upgradeConfirmation(agent: string) {
  return { title: t("claude.usage_credits.upgrade_title", agent), message: t("claude.usage_credits.upgrade_message", agent), confirmLabel: t("claude.usage_credits.upgrade_label") };
}

/** The message and buttons for `card`, asked by `instance` (`agent`: the name people know it by, for words that name it). */
export function remoteCardPrompt(instance: string, card: RemoteCard, agent = instance, handedOff = false): RemoteCardPrompt {
  if (card.kind === "input") {
    return {
      ...cardText([t("card.input_intro", card.server, instance), ...card.rows.map(row => `  ${row}`)], [], [t("card.input_hint")]),
      choices: [
        ...(card.actions.includes("Decline") ? [{ action: "decline", label: t("card.decline") }] : []),
        { action: "cancel", label: t("card.cancel") },
      ],
      webInput: null,
    };
  }
  if (card.page === "suboptions") {
    const titles = card.options.map(option => option.title);
    return {
      ...cardText([t("card.sub_intro", instance), card.question], card.options.map(o => `${o.checked ? "☑" : "☐"} ${o.title}`), []),
      choices: [
        { action: "sub-all", label: clip(t("card.sub_all", titles.join(", "))) },
        ...(card.options.length > 1
          ? card.options.map(o => ({ action: `sub-${o.n}`, label: clip(t("card.sub_only", o.title)) })) : []),
        { action: "back", label: t("card.back") },
      ],
      webInput: null,
    };
  }
  if (card.policyRecourse && handedOff) return {
    ...cardText([t("codex.policy_recourse.handed"), t("codex.policy_recourse.agent", agent)], [], []),
    choices: [], webInput: null,
  };
  const policy = card.policyRecourse ? policyRecourseChoices(card.options.map(o => o.title)) : null;
  const range = policy && policy.count > 1 ? `1–${policy.count}` : "1";
  const listed = card.options.map(o => {
    const title = `${o.n}. ${o.title}${o.recommended ? ` ${t("card.recommended")}` : ""}`;
    return o.description ? `${title} — ${o.description}` : title;
  });
  // M-5888: the dashboard's buttons hold a whole title, and what the option means under it; the text needs no list then.
  const own = !card.policyRecourse && !card.usageCreditsPrompt && card.options.length > 0;
  const buttons = card.options.map(o => {
    const confirmation = o.usageCredits ? usageCreditsConfirmation(agent, o.usageCredits) : o.role === "upgrade" ? upgradeConfirmation(agent) : o.confirmation;
    const label = `${o.n}. ${o.title}${o.recommended ? " ★" : ""}`, whole = own && o.recommended ? `${o.n}. ${o.title}${t("card.recommended_web")}` : `${o.n}. ${o.title}`;
    const hint = [own ? o.description : null, o.hint].filter(Boolean).join(" ");
    return { action: `opt-${o.n}`, label: clip(label),
      ...(card.policyRecourse || (own && whole !== clip(label)) ? { webLabel: whole } : {}), ...(hint ? { hint } : {}), ...(o.role ? { role: o.role } : {}), ...(confirmation ? { confirmation } : {}) };
  });
  return {
    ...cardText(card.policyRecourse ? [t("needs.reason.codex_policy_recourse"), t("codex.policy_recourse.next"), t("codex.policy_recourse.agent", agent), ...(handedOff ? [t("codex.policy_recourse.handed")] : []), t("codex.policy_recourse.explain", range) + (policy?.feedback ? " " + t("codex.policy_recourse.feedback") : ""), t("codex.policy_recourse.suggestions")] : [t(card.acpPermission ? "card.permission_intro" : "card.question_intro", instance), card.question], listed,
      [card.acpPermission ? t("card.permission_hint") : card.humanOnly && card.options.length === 0 ? "" : card.noSkip ? t("card.selection_hint") : card.freeText ? t("card.question_hint_text") : t("card.question_hint")], card.options.map(o => o.hint),
      card.freeText && !card.acpPermission ? [t(card.noSkip ? "card.selection_hint" : "card.question_hint"), t("card.words_hint")] : undefined),
    ...(own ? { webMessage: [t(card.acpPermission ? "card.permission_intro_web" : "card.question_intro", agent), card.question,
      ...(card.acpPermission ? [t("card.permission_hint_web")] : card.noSkip ? [t("card.selection_hint")] : [])].join("\n") } : {}),
    // #2910 D4: a dialog whose Esc is not a skip offers only its own options.
    choices: [...(card.policyRecourse && !handedOff ? [{ action: "handoff", label: t("codex.policy_recourse.handoff") }] : []), ...buttons, ...(card.noSkip ? [] : [{ action: "skip", label: t("card.skip") }])],
    webInput: card.freeText ? { action: "text", label: t("card.answer_in_words") } : null,
    ...(card.usageCreditsPrompt ? { view: { kind: "usage-credits" as const, agent, ...card.usageCreditsPrompt, raw: [card.question, ...card.options.map(o => o.title)].join("\n") } } : {}),
  };
}

function cardText(head: string[], rows: string[], foot: string[], hints: Array<string | undefined> = [], chatFoot = foot): Pick<RemoteCardPrompt, "message" | "parts"> {
  return { message: [...head, ...rows, ...foot].join("\n"), parts: { head, rows, hints, foot: chatFoot } };
}

/** M-5654: what a card's message in chat shows: a page of its answers, or the confirm step of one of them. */
export type RemoteCardChatStep = { page: number } | { confirm: string };

const isOption = (action: string) => /^(?:opt|sub)-\d+$/.test(action);
/** The page an option's button is on. */
function pageOf(prompt: RemoteCardPrompt, action: string): number {
  return Math.floor(Math.max(0, prompt.choices.filter(c => isOption(c.action)).findIndex(c => c.action === action)) / REMOTE_CARD_PAGE_OPTIONS) + 1;
}
export const remoteCardPageCount = (prompt: RemoteCardPrompt) => Math.max(1, Math.ceil(prompt.choices.filter(c => isOption(c.action)).length / REMOTE_CARD_PAGE_OPTIONS));

/**
 * The card as its chat message shows it at `step`. The dashboard has the choices' hints and confirmations beside its
 * buttons, and a text box; a chat message has only its text and buttons, so there the hint is in the text, a choice
 * with a confirmation takes a second tap (the confirm step), and "in words" says to reply to the message.
 */
export function remoteCardChatView(prompt: RemoteCardPrompt, step: RemoteCardChatStep): { message: string; choices: Array<{ action: string; label: string }> } {
  const { head, rows, hints, foot } = prompt.parts;
  if ("confirm" in step) {
    const confirmation = prompt.choices.find(c => c.action === step.confirm)!.confirmation!;
    return {
      message: [head[0]!, confirmation.title, confirmation.message, t("card.confirm_hint")].join("\n"),
      choices: [{ action: step.confirm.replace("opt-", "yes-"), label: clip(confirmation.confirmLabel) }, { action: "options", label: t("card.back") }],
    };
  }
  const pages = remoteCardPageCount(prompt), from = (step.page - 1) * REMOTE_CARD_PAGE_OPTIONS, to = from + REMOTE_CARD_PAGE_OPTIONS;
  const options = prompt.choices.filter(c => isOption(c.action));
  const first = prompt.choices.findIndex(c => isOption(c.action));
  const before = first < 0 ? [] : prompt.choices.slice(0, first), after = prompt.choices.filter((c, i) => i >= Math.max(first, 0) && !isOption(c.action));
  const pageButton = (page: number, label: (range: string) => string) =>
    ({ action: `page-${page}`, label: label(`${(page - 1) * REMOTE_CARD_PAGE_OPTIONS + 1}–${Math.min(page * REMOTE_CARD_PAGE_OPTIONS, options.length)}`) });
  const listed = rows.map((row, i) => (hints[i] ? `${row} — ${hints[i]}` : row));
  return {
    message: [...head, ...(pages > 1 ? [...listed.slice(from, to), t("card.page", String(from + 1), String(Math.min(to, options.length)), String(options.length))] : listed),
      ...foot].join("\n"),
    choices: [
      ...before, ...options.slice(from, to),
      ...(step.page > 1 ? [pageButton(step.page - 1, r => `◀ ${r}`)] : []), ...(step.page < pages ? [pageButton(step.page + 1, r => `${r} ▶`)] : []),
      ...(prompt.webInput ? [{ action: "words", label: prompt.webInput.label }] : []), ...after,
    ].map(({ action, label }) => ({ action, label })),
  };
}

/**
 * What a press in chat does before anything is answered: show another step, say how to answer in words, or nothing
 * (`ignore`). Null: it is an answer. A choice with a confirmation is one only from its own confirm step (`yes-<n>`),
 * once that step has been on the message for a moment.
 */
export function remoteCardChatMove(prompt: RemoteCardPrompt, at: { step: RemoteCardChatStep; shownAt: number }, action: string, now: number): RemoteCardChatStep | "words" | "ignore" | null {
  if (action === "words") return prompt.webInput ? "words" : "ignore";
  if (action === "options") return { page: "confirm" in at.step ? pageOf(prompt, at.step.confirm) : at.step.page };
  const page = /^page-(\d{1,2})$/.exec(action);
  if (page) return Number(page[1]) >= 1 && Number(page[1]) <= remoteCardPageCount(prompt) ? { page: Number(page[1]) } : "ignore";
  const yes = /^yes-(\d{1,2})$/.exec(action), option = yes ? `opt-${yes[1]}` : action;
  if (!prompt.choices.find(c => c.action === option)?.confirmation) return yes ? "ignore" : null;
  if (yes && "confirm" in at.step && at.step.confirm === option) return now - at.shownAt >= CONFIRM_GUARD_MS ? null : "ignore";
  return { confirm: option };
}

/** The action a button id stands for (null: not one of ours). `text` takes the typed answer. */
export function remoteCardAction(action: string, text?: string): RemoteCardAction | null {
  const option = /^opt-(\d{1,2})$/.exec(action);
  if (option) return { kind: "option", n: Number(option[1]) };
  const sub = /^sub-(\d{1,2}|all)$/.exec(action);
  if (sub) return { kind: "suboptions", only: sub[1] === "all" ? null : Number(sub[1]) };
  switch (action) {
    case "back": case "skip": case "decline": case "cancel": return { kind: action };
    case "text": return typeof text === "string" && text.trim() ? { kind: "text", text: text.slice(0, REMOTE_CARD_TEXT_MAX) } : null;
    default: return null;
  }
}

/** What the person chose, in words, for the outcome line (never the typed answer itself: it is in their own message). */
export function remoteCardChoiceLabel(card: { kind: RemoteCard["kind"]; options?: Array<{ n: number; title: string }> }, action: RemoteCardAction): string {
  switch (action.kind) {
    case "option": return clip(card.options?.find(o => o.n === action.n)?.title ?? `#${action.n}`);
    case "suboptions": return action.only === null ? t("card.sub_all_short") : clip(t("card.sub_only", card.options?.find(o => o.n === action.only)?.title ?? `#${action.only}`));
    case "text": return t("card.in_words");
    case "skip": return t("card.skip");
    case "back": return t("card.back");
    case "decline": return t("card.decline");
    case "cancel": return t("card.cancel");
  }
}

/** The line the card's message collapses to once a person's answer was keyed in (or was not). */
export function remoteCardOutcomeText(instance: string, who: string, choice: string, outcome: RemoteCardOutcome): string {
  switch (outcome.outcome) {
    case "answered": return t("card.answered", who, choice);
    case "suboptions": return t("card.opened_sub", who, choice);
    case "back": return t("card.went_back", who);
    case "stale": return t("card.stale", instance);
    case "refused": return t("card.refused", instance);
    case "stopped": return t("card.stopped", instance);
  }
}
