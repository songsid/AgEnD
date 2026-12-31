import { createHash } from "node:crypto";
import { policyRecourseChoices } from "./codex-policy-recourse-copy.js";
import type { ModelSwitch } from "./claude-model-observation.js";
/**
 * #1386 "Needs you": one list of everything currently waiting on the person, derived — on demand, never stored —
 * from state the fleet already holds. Design: docs/design/1386-needs-you-inbox.md (§3 sources, §4 derivation).
 *
 * This module is pure: the fleet collects the inputs, this decides the items, which world owns each, what the
 * rendered list is (its signature), and the live chat message's text and links. Nothing here touches a socket,
 * a file or a clock of its own.
 */

import type { ConfigIssue } from "./config-history.js";

export type NeedsYouType = "prompt" | "awaiting_input" | "instance" | "delivery" | "task" | "backend" | "config" | "missed" | "hub" | "runtime" | "contact" | "host";

export interface NeedsYouItem {
  /** Stable per occurrence: a new episode, crash or delivery is a new id (§3). */
  id: string;
  type: NeedsYouType;
  /** The instance to open; a delivery's is its target. */
  instance: string;
  /** The world (adapter id) that owns the instance, or undefined: listed only in /ui (§5.0). */
  owner?: string;
  /** Which kind of wait, for the title (localized by the renderer, not here). */
  reason: NeedsYouReason;
  modelSwitch?: ModelSwitch;
  canTrimSafeguard?: true;
  safeguardTrimUndo?: { undoId: string; originalModel: string; since: number };
  policyHandoff?: { done: number; total: number; at?: number };
  policyOptionCount?: number;
  policyFeedback?: boolean;
  hostAlert?: import('./host-monitoring-alert-policy.js').HostAlertRecord;
  requestContextCutover?: import('./request-context-control-api.js').RequestContextControlView;
  quiet?: true;
  /** One line, may be "": a prompt's text, an interaction summary, "source → target · kind". */
  detail: string;
  /** Epoch ms when it started waiting. */
  since: number;
  /** prompt: the nonce the web answers through POST /ui/prompt, its buttons, and where the buttons are. */
  nonce?: string;
  actions?: Array<{ id: string; label: string; hint?: string; role?: import("./backend/types.js").RemoteCardRole; input?: true; confirmation?: import("./backend/types.js").RemoteCardOption["confirmation"] }>;
  /** M-3757: a card the dashboard shows compact; `raw` is the CLI's own words, folded behind a toggle. */
  view?: import("./backend/types.js").RemoteCardView;
  promptAt?: { adapterId: string; chatId: string; threadId?: string; messageId?: string };
  /** delivery: the outbox row; Acknowledge offered. */
  deliveryId?: string;
  /** M-4350 PR 2: sub_topic_uncommitted — the card's values (F1–F5); its buttons post /ui/sub-topics/pending. */
  subTopicPending?: { child: string; parent: string; title: string; path: string; branch?: string; files?: string[]; /** This card's decision id: its click names it. */ id: string;
    /** M-4558: no discard digest could be made (a nested repository, or a worktree that couldn't be read): Discard keeps
     *  it until the person has cleaned it up. */
    unchecked?: true };
  /** Digest only. The web gets the count and range, never a writable list of IDs. */
  deliveryIds?: readonly string[];
  deliveryCount?: number;
  newestSince?: number;
  /** missed (Telegram downtime): the persisted row; Acknowledge offered. */
  missedId?: string;
  /** auth_paused (#2233): the login the dashboard can sign in for it (its backend, and its credential profile). */
  signIn?: { backend: string; profile?: string };
  /**
   * task (#2246 step 3): the board card that waits — its number and the version the person sees; its title, its
   * question (blocked) and what it lacks (to confirm), for a page to say in its own language.
   */
  card?: { code: string; version: number; title?: string; question?: string; gap?: { unchecked: number; total: number } };
  /**
   * task (#2352): the instance whose own channel lists the card — the instance that handed it out, else its project's
   * lead. Its world owns the item; absent: the item sits in its assignee's world's General, as every other item.
   */
  lane?: string;
  /**
   * M-5657: about the fleet as a whole (its computer, its Hub connection, a sign-in, a card nobody is assigned) or an
   * agent without a chat of its own: no world owns it, and every world with fleet admins lists it. Set by the hub, never
   * sent to the web (which lists everything).
   */
  fleetWide?: true;
  configIssue?: ConfigIssue;
  contactTicket?: { id: string; source: string; target: string };
  contactSuggestion?: { instance: string };
  /** M-3381: the chat's one line for a world's restricted-mode suggestions — how many rooms it stands for. */
  contactSuggestionCount?: number;
  generalLocation?: true;
  /** Keep reason=dialog for tabs loaded before this compatibility hold existed. */
  kiroChoice?: true;
  /** Member-local display only; never an approval capability or a public-link projection. */
  hubProposal?: { action: string; arguments: string; argumentsDigest: string; consequences: string };
  /**
   * M-4097 P3: a shared agent's Hub questions wait for its first sharing policy. `choices` (P2's generic levels, bound to
   * `choiceId`) appear only when the owner should choose here — a ClassicBot room, an agent that cannot converse, or
   * P2's fallback; otherwise the item opens the agent's chat, where it asks. Never the question or the asker. Each choice's
   * `text` is exactly what a press saves; the page shows it before the press, as P2's chat card does.
   */
  hubAccessUrl?: string;
  /** M-5468: this shared agent can take no Hub question, and why (it runs over ACP, or in the Windows Runtime). */
  hubShareBlocked?: "acp" | "windows";
  /** M-5838: one of the Hub's addresses: never chosen whether it asks for a code, or opened from outside without one. */
  hubAddress?: { origin: string; kind: "verify" | "public" };
  /** M-5856: external-address spike or Hub-wide external email cap hit. Distinct from hubAddress so old tabs show item.detail cleanly. */
  /** S-1554: agents can read Hub room history by default; "Got it" puts it away for the whole Fleet. */
  hubRoomHistory?: true;
  hubExternalSpike?: { origin: string; kind: string; count1h: number; threshold: number; capPerHour?: number; pausedUntil?: number | null };
  /** S-699: how many Hub room questions in a row this agent left unanswered; the item's `since` is the first one's time. */
  hubUnanswered?: { count: number };
  hubPolicy?: { holdId: string; count: number; expiresAt: number; choiceId?: string; choices?: Array<{ level: 1 | 2 | 3; title: string; text: string }> };
  /** M-3632: held Hub work the owner may send back through the Hub's checks (Needs you → "Try again"). */
  hubRetry?: true;
  hubClose?: true;
  /** Display only. reason=dialog remains readable in an old panel; repair is in Settings. */
  runtimeUpdate?: true;
  /**
   * #3292: a sign-in "Keep sign-in alive" could not keep (or one about to end anyway). Shown as reason=backend_signin,
   * which every panel already renders with its Sign in button; the chat line adds the detail.
   */
  keepAlive?: true;
  /** M-4274: a CLI chosen at install that still waits for its first sign-in; the person may say they won't use it (it then leaves the saved checklist). */
  signInChecklist?: { backend: string };
  /** M-3749: the missing MCP servers and the profiles, for each surface to word in its own language (detail is the fallback). */
  mcpMissing?: { names: string[]; from: string; to: string };
  /** M-4600 (#5372): the claude.ai connectors an agent's turn waits on (to be connected on the account). */
  connectorSignin?: { connectors: string[] };
  /** M-4863 (#5607): internal per-instance account metadata, collapsed by quotaDigest() before rendering. */
  usageAccount?: UsageAccountInfo;
  /** M-4863 (#5607): account-grouped quota item (one line per account, expandable agents, "Got it" dismiss). */
  quotaGroup?: QuotaGroup;
}

export interface UsageAccountInfo {
  /** Account key (`<provider>:<profile>`). */
  key: string;
  /** Human-readable account label (`<Backend> · <profile>` or `<Backend>`). */
  label: string;
  /** Cached reset epoch ms, or null when reset time is unknown. */
  resetsAt: number | null;
  /** True when quota returned and this agent failed to resume. */
  resumeFailed?: true;
}

export interface QuotaGroup {
  accountKey: string;
  accountLabel: string;
  /** Sorted unique paused agent names in this account group. */
  agents: string[];
  /** Known reset epoch ms (latest non-null across agents, or null if unknown). */
  resetsAt: number | null;
  /** True when resetsAt is known and nowMs >= resetsAt while agents are still paused. */
  resetPassed: boolean;
  /** Sorted unique agent names in this group that failed to resume. */
  resumeFailedAgents: string[];
  /** SHA-256 hash of [accountKey, agents, resumeFailedAgents] (no resetsAt — rolling vendor windows drift). */
  stateHash: string;
}

export type NeedsYouReason =
  | "request_context_cutover" | "read_only_unavailable"
  | "host_health" | "compatibility"
  | "contact_request" | "contact_restricted_suggestion"
  | "hang" | "exited" | "assist" | "question"                       // prompt
  | "permission" | "dangerous_command" | "login" | "dialog" | "grok_free_usage" | "terminal_input" | "codex_policy_recourse"   // awaiting_input
  | "general_windows_offline" | "general_location_hold"
  | "claude_safeguard" | "claude_safeguard_undo" | "model_unavailable" | "model_switch" | "auth_paused" | "stale_auth" | "claude_session_refused" | "crashed" | "usage_limit" | "native_pane_hold" | "backend_missing" | "mcp_missing" | "connector_signin" | "deliveries_held" | "unsent_text"  // instance
  | "delivery_uncertain" | "delivery_failed"                        // delivery
  | "missed_offline"                                                // missed while the fleet was down
  | "task_review" | "task_blocked" | "task_stalled" | "backend_signin" | "config_invalid" | "config_fallback"
  | "hub_proposal" | "hub_execution_hold" | "hub_unavailable" | "hub_member_unavailable" | "hub_share_lapsed" | "hub_share_blocked" | "hub_address" | "hub_external_spike" | "hub_room_history" | "hub_access" | "hub_unanswered" | "hub_policy_setup"
  | "tmux_hold"                                                     // M-2457: the bundled tmux's server/window held
  | "sub_topic_uncommitted";                                        // M-4350 PR 2: a sub-topic due for deletion holds uncommitted work

/** S-51: the Hub (or this fleet's Hub membership) is held: why, as the composition's reason code and localized text. */
export interface HubHoldInput {
  side: "server" | "member"; code: string; detail: string; since: number;
}
export interface RuntimeUpdateAttentionInput { key: string; detail: string; since: number }

/** M-2457 §6: a tmux server (instance null: the whole fleet) or an old window (that instance) held, with why. */
export interface TmuxHoldInput { instance: string | null; key: string; detail: string; since: number }

/**
 * M-3543: a shared agent whose Hub share lapsed — its backend or folder changed since it was shared (#3147). `key` is the
 * agent's incarnation: one item per change; it goes once the person shares the agent again.
 */
export interface HubShareLapseInput { agent: string; key: string; since: number }
/** M-5468: a shared agent that can take no Hub question, as it is set up (`why`). */
export interface HubShareBlockInput { agent: string; why: "acp" | "windows"; since: number }
/** M-4097 P3: one open hold for a first sharing policy (hub-sharing-policy-attention.ts). */
/** S-699: what the Hub says about a shared agent: this many room questions in a row without an answer (100: that or more), the first at `since`. */
export interface HubUnansweredInput { agent: string; count: number; since: number }
export interface HubPolicyHoldInput {
  agent: string; holdId: string; since: number; expiresAt: number; count: number;
  fallback?: { id: string; choices: Array<{ level: 1 | 2 | 3; title: string; text: string }> };
}
export interface HubExecutionAttentionInput {
  id: string; kind: "proposal" | "hold"; agent: string; messageId: string; exposureId: string; since: number;
  /** Bounded server-owned diagnostic for an authenticated room-proof clock hold. */
  detail?: string;
  proposal?: NonNullable<NeedsYouItem["hubProposal"]>;
  /** M-3632: a held question the owner may send back through the Hub's checks ("Try again"). */
  retry?: true;
  close?: true;
}

/** A fleet prompt offered on the dashboard (hang / exit-restart / interactive-assist), as the fleet holds it. */
export interface PromptInput {
  nonce: string;
  prefix: string;
  instance: string;
  text: string;
  policyRecourse?: true;
  /** #3731: an ACP agent's permission request (its chat card): the item is a permission, answered with its buttons by the request's step id. */
  acpPermission?: true;
  actions: Array<{ id: string; label: string; hint?: string; role?: import("./backend/types.js").RemoteCardRole; input?: true; confirmation?: import("./backend/types.js").RemoteCardOption["confirmation"] }>;
  /** M-3757: the card's compact form. */
  view?: import("./backend/types.js").RemoteCardView;
  createdAt: number;
  adapterId: string;
  chatId: string;
  threadId?: string;
  messageId?: string;
  /** interactive-assist only: the interaction wait it was raised for (§3.2). */
  assistFor?: { owner: string | null; episode: number | null };
}

export interface InstanceInput {
  name: string;
  /** presentation state: "awaiting_input" when the CLI waits at its terminal and that is not stale/suspected. */
  state?: string;
  interaction?: { kind?: string | null; owner?: string | null; episode?: number | null; since?: number | null } | null;
  interactionSummary?: string | null;
  /** Only code/title metadata from the board, never terminal text or generated rewrites. */
  policyTasks?: string[];
  policyHandoff?: { done: number; total: number; at?: number };
  /** The pause marker's reason, for a paused instance; and when it was paused. */
  pauseReason?: string | null;
  /** Process-local login hold, including General/busy agents before a pause completes. */
  safeguard?: { id: string; since: number; model: string } | null;
  claudeSessionRefused?: { since: number; detail: string } | null;
  staleAuth?: { since: number } | null;
  /** M-4293: Claude recorded that this agent's sign-in ended and no pause holds it (General): detail names the login. */
  signInLost?: { since: number; detail: string } | null;
  pausedAt?: number | null;
  /** "crashed" with the time the fleet first saw it so (§3.3). */
  crashedAt?: number | null;
  /** Paused for sign-in: the login the dashboard can sign in for it, or null (#2233). */
  signIn?: { backend: string; profile?: string } | null;
  /** #2822: on a usage-limit hold (no known reset time): the model, and since when. */
  modelSwitch?: ModelSwitch | null;
  /** M-5948: local Claude tmux instance with a bound session transcript eligible for safeguard turn trim. */
  canTrimSafeguard?: true;
  /** M-5948 (Lumen item 1): server-backed undoable safeguard trim still accepted by the server. */
  safeguardTrimUndo?: { undoId: string; originalModel: string; since: number } | null;
  modelUnavailable?: { model: string; since: number } | null;
  usageHold?: { model: string; since: number; account?: UsageAccountInfo } | null;
  generalLocation?: { key: string; detail: string; since: number; offline: boolean } | null;
  paneRecovery?: { key: string; detail: string; since: number } | null;
  nativeDeliveryHold?: { key: string; since: number } | null;
  kiroCompatibility?: { message: string; since: number } | null;
  /** M-3302 (#4146): held because its backend's CLI is not installed — the binary, and the command that installs it. */
  backendMissing?: { backend: string; binary: string; since: number; fix: string } | null;
  /** M-3749: MCP servers it had under its previous credential profile (`from`) and does not have now (`to`) — names only. */
  mcpMissing?: { names: string[]; from: string; to: string; since: number } | null;
  /** M-4600 (#5372): claude.ai connectors whose authenticate call waits (the turn is held until they are connected). */
  connectorSignin?: { connectors: string[]; since: number } | null;
  /** M-5386: since when this agent, idle by AgEnD's own reading, has had messages waiting to be delivered (over 10 minutes). M-5539: `unsentText`: behind text left in its input box. */
  deliveriesHeld?: { since: number; unsentText?: true } | null;
}

export interface DeliveryInput {
  deliveryId: string;
  state: "uncertain" | "failed";
  source: string;
  target: string;
  kind: string;
  finishedAt: number;
}

/** A task board card waiting for the person (#2246 step 3): to confirm, or blocked on a question. */
export interface TaskInput {
  uuid: string;
  code: string;
  title: string;
  /** #3647: `stalled` — a card the person handed out whose assignee has been quiet past the threshold. */
  status: "review" | "blocked" | "stalled";
  version: number;
  /** Its assignee: the instance the item sits under, whose chat world lists it. */
  assignee: string | null;
  /** The question, for a blocked card; its checklist count, for one to confirm with items unticked ("" otherwise) — in the fleet's words. */
  note: string;
  /** Its checklist, as numbers: present only for a card to confirm that has unticked items. */
  gap?: { unchecked: number; total: number };
  /**
   * #2352: the channel that lists it — the dispatcher instance, else the project's lead — already checked by the fleet
   * to be usable (an instance of a live world with a channel of its own); absent: its assignee's world's General.
   */
  lane?: string;
  /** Epoch ms since it has waited (its move to review or to blocked). */
  since: number;
}

export interface BackendSignInInput { backend: string; since: number; browser: boolean }

/** #3292: one sign-in keep-alive wants the person: which sign-in, why (`kind`), the line to show, and whether the dashboard can sign it in. */
export interface SignInKeepAliveInput { backend: string; profile: string | null; kind: string; detail: string; since: number; signIn: boolean }

/** A Telegram message queued while AgEnD was offline, too old to auto-inject. */
export interface MissedOfflineInput {
  id: string;
  instance: string;
  /** The world that should list it when `instance` is empty. */
  owner?: string;
  username: string;
  place: string;
  preview: string;
  since: number;
}

export interface NeedsYouInputs {
  prompts: PromptInput[];
  instances: InstanceInput[];
  deliveries: DeliveryInput[];
  tasks?: TaskInput[];
  backendSignIns?: BackendSignInInput[];
  signInKeepAlive?: SignInKeepAliveInput[];
  configIssues?: Array<ConfigIssue & { detail: string }>;
  hubExecution?: HubExecutionAttentionInput[];
  hubHolds?: HubHoldInput[];
  hubShareLapses?: HubShareLapseInput[];
  hubShareBlocks?: HubShareBlockInput[];
  hubAddresses?: import("./hub-address-attention.js").HubAddressInput[];
  hubExternalSpikes?: import("./hub-address-attention.js").HubExternalSpikeInput[];
  /** S-1554: Hub room history became readable by default; told once. */
  hubRoomHistory?: (import("./hub-room-history-notice.js").HubRoomHistoryNoticeInput & { detail: string }) | null;
  hubAccess?: { id: string; since: number; url: string };
  hubUnanswered?: HubUnansweredInput[];
  hubPolicyHolds?: HubPolicyHoldInput[];
  runtimeUpdates?: RuntimeUpdateAttentionInput[];
  tmuxHolds?: TmuxHoldInput[];
  /** M-4350 PR 2: sub-topics whose deletion waits on a person's Keep, Commit to the branch or Discard. */
  subTopicDeletes?: import("./sub-topic-controller.js").SubTopicPendingDelete[];
  missedOffline?: MissedOfflineInput[];
  /** The live world that owns an instance, or undefined (no channel, or its world is gone). */
  ownerOf: (instance: string) => string | undefined;
}

const PROMPT_REASON: Record<string, NeedsYouReason> = {
  "hang:": "hang",
  "exit-restart:": "exited",
  "oom-retry:": "exited",
  "interactive-assist:": "assist",
  "card-answer:": "question",   // #2675: a card the CLI shows in place of its composer, posted with its answers
  "hub-policy:": "hub_policy_setup",
};

const INTERACTION_REASON: Record<string, NeedsYouReason> = {
  permission: "permission",
  dangerous_command: "dangerous_command",
  login: "login",
  dialog: "dialog",
  grok_free_usage: "grok_free_usage",
  kiro_choice: "dialog",
  safety_review: "dialog",
  policy_recourse: "codex_policy_recourse",
  suspected_terminal_input: "terminal_input",
};

const oneLine = (text: string, max = 160): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** S-1554: the id of the one item about Hub room history. */
export const HUB_ROOM_HISTORY_ITEM = "hub-room-history";

/** §3: every item, from the inputs only. Ordered by instance (the one with the oldest item first), then oldest first. */
export function deriveNeedsYou(inputs: NeedsYouInputs): NeedsYouItem[] {
  const items: NeedsYouItem[] = [];

  // §3.1 prompts.
  for (const p of inputs.prompts) {
    const reason = PROMPT_REASON[p.prefix];
    if (!reason) continue;
    items.push({
      id: `prompt:${p.nonce}`, type: "prompt", instance: p.instance, reason: p.policyRecourse ? "codex_policy_recourse" : p.acpPermission ? "permission" : reason,
      ...(p.view ? { view: p.view } : {}),
      ...(p.policyRecourse ? { policyHandoff: inputs.instances.find(i => i.name === p.instance)?.policyHandoff,
        policyOptionCount: policyRecourseChoices(p.actions.filter(a => /^opt-/.test(a.id)).map(a => a.label)).count,
        policyFeedback: policyRecourseChoices(p.actions.filter(a => /^opt-/.test(a.id)).map(a => a.label)).feedback } : {}),
      detail: p.policyRecourse ? (inputs.instances.find(i => i.name === p.instance)?.policyTasks ?? []).slice(0, 3).map(s => oneLine(s).slice(0, 160)).join(" · ") : oneLine(p.text), since: p.createdAt, nonce: p.nonce, actions: p.actions,
      promptAt: { adapterId: p.adapterId, chatId: p.chatId, ...(p.threadId !== undefined ? { threadId: p.threadId } : {}), ...(p.messageId ? { messageId: p.messageId } : {}) },
    });
  }

  for (const inst of inputs.instances) {
    if (inst.nativeDeliveryHold && !inputs.deliveries.some(d => d.target === inst.name && d.state === "uncertain")) items.push({id:`native-delivery:${inst.name}:${inst.nativeDeliveryHold.key}`,type:"instance",instance:inst.name,
      reason:"delivery_uncertain",detail:"",since:inst.nativeDeliveryHold.since});
    if (inst.generalLocation) items.push({ id: `general:${inst.name}:${inst.generalLocation.key}`, type: "instance", instance: inst.name,
      reason: inst.generalLocation.offline ? "general_windows_offline" : "general_location_hold", detail: inst.generalLocation.detail, since: inst.generalLocation.since, generalLocation: true });
    if (inst.paneRecovery && !inst.generalLocation) items.push({id:`pane:${inst.name}:${inst.paneRecovery.key}`,type:"instance",instance:inst.name,
      reason:"native_pane_hold",detail:oneLine(inst.paneRecovery.detail),since:inst.paneRecovery.since});
    // §3.2 awaiting_input — folded into an interactive-assist prompt only when it was raised for this same wait.
    if (inst.state === "awaiting_input" && inst.interaction) {
      const episode = inst.interaction.episode ?? null;
      const owner = inst.interaction.owner ?? null;
      // #2675: a posted card is the wait itself (it is on screen while its prompt is open).
      const folded = inputs.prompts.some(p => p.instance === inst.name && (p.prefix === "card-answer:"
        || (p.prefix === "interactive-assist:" && p.assistFor !== undefined && p.assistFor.episode === episode && p.assistFor.owner === owner)));
      if (!folded) {
        items.push({
          id: `awaiting:${inst.name}:${owner ?? "-"}:${episode ?? "-"}`, type: "awaiting_input", instance: inst.name,
          reason: INTERACTION_REASON[inst.interaction.kind ?? ""] ?? "dialog",
          ...(inst.interaction.kind === "policy_recourse" ? { policyHandoff: inst.policyHandoff } : {}),
          ...(inst.interaction.kind === "kiro_choice" ? { kiroChoice: true as const } : {}),
          detail: inst.interaction.kind === "policy_recourse" ? (inst.policyTasks ?? []).slice(0, 3).map(s => oneLine(s).slice(0, 160)).join(" · ") : inst.interaction.kind === "kiro_choice" ? inst.interactionSummary ?? "" : oneLine(inst.interactionSummary ?? ""), since: inst.interaction.since ?? 0,
        });
      }
    }
    if (inst.kiroCompatibility) {
      items.push({ id: `kiro-choice:${inst.name}:${inst.kiroCompatibility.since}`, type: "instance", instance: inst.name,
        reason: "dialog", kiroChoice: true, detail: inst.kiroCompatibility.message, since: inst.kiroCompatibility.since });
    }
    // §3.3 instance: paused for sign-in, or crashed.
    if (inst.claudeSessionRefused) {
      const { since } = inst.claudeSessionRefused;
      items.push({ id: `claude-session-refused:${inst.name}:${since}`, type: "instance", instance: inst.name,
        reason: "claude_session_refused", detail: inst.claudeSessionRefused.detail, since });
    }
    if (!inst.signInLost && (inst.staleAuth || inst.pauseReason === "stale_auth")) {
      items.push({ id: `stale-auth:${inst.name}:${inst.staleAuth?.since ?? inst.pausedAt ?? 0}`, type: "instance", instance: inst.name,
        reason: "stale_auth", detail: "", since: inst.staleAuth?.since ?? inst.pausedAt ?? 0 });
    }
    // M-4293: the sign-in ended where no pause landed (General cannot pause): the same Connect account, on the agent.
    if (inst.signInLost && inst.pauseReason !== "auth") {
      items.push({ id: `signin-lost:${inst.name}:${inst.signInLost.since}`, type: "instance", instance: inst.name, reason: "backend_signin",
        detail: oneLine(inst.signInLost.detail), since: inst.signInLost.since,
        ...(inst.signIn ? { signIn: { backend: inst.signIn.backend, ...(inst.signIn.profile ? { profile: inst.signIn.profile } : {}) } } : {}) });
    }
    if (inst.pauseReason === "auth") {
      items.push({ id: `auth:${inst.name}:${inst.pausedAt ?? 0}`, type: "instance", instance: inst.name, reason: "auth_paused", detail: "", since: inst.pausedAt ?? 0,
        ...(inst.signIn ? { signIn: { backend: inst.signIn.backend, ...(inst.signIn.profile ? { profile: inst.signIn.profile } : {}) } } : {}) });
    }
    if (inst.safeguard) {
      const { id, model, since } = inst.safeguard;
      items.push({ id: `safeguard:${inst.name}:${id}`, type: "instance", instance: inst.name,
        reason: "claude_safeguard", detail: model, since });
    } else if (inst.modelSwitch) {
      items.push({ id: `model:${inst.name}:${inst.modelSwitch.id}`, type: "instance", instance: inst.name, reason: "model_switch",
        modelSwitch: inst.modelSwitch, ...(inst.canTrimSafeguard ? { canTrimSafeguard: true as const } : {}), ...(inst.modelSwitch.baseline ? { quiet: true as const } : {}), detail: `${inst.modelSwitch.original} → ${inst.modelSwitch.served}`, since: inst.modelSwitch.since });
    } else if (inst.safeguardTrimUndo) {
      const u = inst.safeguardTrimUndo;
      items.push({ id: `trim-undo:${inst.name}:${u.undoId}`, type: "instance", instance: inst.name, reason: "claude_safeguard_undo",
        quiet: true as const, safeguardTrimUndo: u, detail: u.originalModel, since: u.since });
    }
    if (inst.modelUnavailable) {
      const { model, since } = inst.modelUnavailable;
      items.push({ id: `model-unavailable:${inst.name}:${since}`, type: "instance", instance: inst.name,
        reason: "model_unavailable", detail: model, since });
    }
    if (inst.usageHold) {
      items.push({ id: `usage:${inst.name}:${inst.usageHold.since}`, type: "instance", instance: inst.name, reason: "usage_limit",
        detail: inst.usageHold.model, since: inst.usageHold.since,
        ...(inst.usageHold.account ? { usageAccount: inst.usageHold.account } : {}) });
    }
    if (inst.connectorSignin?.connectors.length) {
      const c = inst.connectorSignin;
      items.push({ id: `connector-signin:${inst.name}:${c.since}`, type: "instance", instance: inst.name, reason: "connector_signin",
        detail: oneLine(c.connectors.join(", ")), since: c.since, connectorSignin: { connectors: [...c.connectors] } });
    }
    if (inst.deliveriesHeld) {
      const { since, unsentText } = inst.deliveriesHeld;   // its own item: what to do differs, so a change of cause is told anew
      items.push({ id: `${unsentText ? "unsent-text" : "deliveries-held"}:${inst.name}:${since}`, type: "instance", instance: inst.name,
        reason: unsentText ? "unsent_text" : "deliveries_held", detail: "", since });
    }
    if (inst.backendMissing) {
      const m = inst.backendMissing;
      items.push({ id: `backend-missing:${inst.name}:${m.since}`, type: "instance", instance: inst.name, reason: "backend_missing",
        detail: m.fix ? `${m.binary} — ${m.fix}` : m.binary, since: m.since });
    }
    if (inst.mcpMissing?.names.length) {
      const m = inst.mcpMissing;
      items.push({ id: `mcp-missing:${inst.name}:${m.since}`, type: "instance", instance: inst.name, reason: "mcp_missing",
        detail: oneLine(`${m.names.join(", ")} (${m.from} → ${m.to})`), since: m.since, mcpMissing: { names: [...m.names], from: m.from, to: m.to } });
    }
    if (inst.crashedAt != null && !inst.generalLocation && !inst.kiroCompatibility) {
      items.push({ id: `crashed:${inst.name}:${inst.crashedAt}`, type: "instance", instance: inst.name, reason: "crashed", detail: "", since: inst.crashedAt });
    }
  }

  // §3.4 deliveries (already filtered by the outbox: unacknowledged, last 24 h, newest 50).
  for (const d of inputs.deliveries) {
    items.push({
      id: `delivery:${d.deliveryId}`, type: "delivery", instance: d.target,
      reason: d.state === "uncertain" ? "delivery_uncertain" : "delivery_failed",
      detail: oneLine(`${d.source} → ${d.target} · ${d.kind}`), since: d.finishedAt, deliveryId: d.deliveryId,
    });
  }

  for (const m of inputs.missedOffline ?? []) {
    items.push({
      id: m.id, type: "missed", instance: m.instance, reason: "missed_offline",
      detail: oneLine([m.username, m.place, m.preview].filter(Boolean).join(" · ")),
      since: m.since, missedId: m.id,
      ...(m.owner ? { owner: m.owner } : {}),
    });
  }

  // Installer-selected backends are fleet-level web items, including when no agent uses them.
  for (const b of inputs.backendSignIns ?? []) items.push({
    id: `backend-signin:${b.backend}:${b.since}`, type: "backend", instance: "", reason: "backend_signin", detail: b.backend, since: b.since,
    signInChecklist: { backend: b.backend }, ...(b.browser ? { signIn: { backend: b.backend } } : {}),
  });

  // #3292: a kept sign-in that needs signing in again, did not renew, keeps failing, or is about to end anyway.
  for (const k of inputs.signInKeepAlive ?? []) items.push({
    id: `keepalive:${k.kind}:${k.backend}:${k.profile ?? ""}:${k.since}`, type: "backend", instance: "", reason: "backend_signin",
    detail: oneLine(k.detail, 320), since: k.since, keepAlive: true,
    ...(k.signIn ? { signIn: { backend: k.backend, ...(k.profile ? { profile: k.profile } : {}) } } : {}),
  });

  for (const issue of inputs.configIssues ?? []) items.push({
    id: `config:${issue.file}:${issue.since}`, type: "config", instance: "",
    reason: issue.mode === "fallback" ? "config_fallback" : "config_invalid", detail: issue.detail, since: issue.since,
    configIssue: { file: issue.file, line: issue.line, column: issue.column, reason: issue.reason, mode: issue.mode, time: issue.time, since: issue.since },
  });

  // S-51: a held Hub says so once per side, with why; it is display-only (repair is local: settings, init, restart).
  if (inputs.hubAccess) items.push({
    id: `hub-access:${inputs.hubAccess.id}`, type: "hub", instance: "", reason: "hub_access",
    detail: "", since: inputs.hubAccess.since, hubAccessUrl: inputs.hubAccess.url,
  });
  for (const hold of inputs.hubHolds ?? []) items.push({
    id: `hub-hold:${hold.side}:${hold.code}:${hold.since}`, type: "hub", instance: "",
    // M-4142: the member side is this Fleet's connection to a Hub (the Hub itself may be running); the server side is the Hub here.
    reason: hold.side === "member" ? "hub_member_unavailable" : "hub_unavailable", detail: hold.detail, since: hold.since,
  });
  for (const update of inputs.runtimeUpdates ?? []) items.push({
    id: `runtime-update:${update.key}`, type: "runtime", instance: "",
    reason: "dialog", detail: oneLine(update.detail, 320), since: update.since, runtimeUpdate: true,
  });

  // M-2457 §6: AgEnD held a tmux server or window it could not prove its own — nothing was killed; the detail says what to do.
  for (const hold of inputs.tmuxHolds ?? []) items.push({
    id: `tmux-hold:${hold.instance ?? "-"}:${hold.key}`, type: hold.instance ? "instance" : "config", instance: hold.instance ?? "",
    reason: "tmux_hold", detail: hold.detail, since: hold.since,
  });

  // M-4350 PR 2 (§8): a sub-topic due for deletion (retention, over the archived cap, or its parent deleted) holds
  // uncommitted work: nothing is removed until a person chooses (the page posts /ui/sub-topics/pending).
  for (const d of inputs.subTopicDeletes ?? []) items.push({
    id: `sub-topic:${d.child}`, type: "instance", instance: d.child, reason: "sub_topic_uncommitted", detail: d.path, since: d.since,
    subTopicPending: { ...(d.files ? { files: d.files } : {}), child: d.child, parent: d.parent, title: d.title, path: d.path, ...(d.branch ? { branch: d.branch } : {}), id: d.id,
      ...(d.preview ? {} : { unchecked: true as const }) },
  });

  // Hub proposals remain display-only in the member owner's local inbox.
  for (const attention of inputs.hubExecution ?? []) items.push({
    id: `hub:${attention.id}`, type: "hub", instance: attention.agent,
    reason: attention.kind === "proposal" ? "hub_proposal" : "hub_execution_hold", detail: oneLine(attention.detail??"",320), since: attention.since,
    ...(attention.proposal ? { hubProposal: attention.proposal } : {}),
    ...(attention.kind === "hold" && attention.close ? { hubClose: true as const } : {}),
    ...(attention.kind === "hold" && attention.retry ? { hubRetry: true as const } : {}),
  });

  // M-3543: a shared agent's Hub share lapsed with its backend/folder change; under that agent, until it is shared again.
  for (const lapse of inputs.hubShareLapses ?? []) items.push({
    id: `hub-share-lapsed:${lapse.agent}:${lapse.key}`, type: "hub", instance: lapse.agent, reason: "hub_share_lapsed", detail: "", since: lapse.since,
  });

  // S-699: a shared agent leaves Hub room questions unanswered; one item, updated in place, until it answers or reacts in a room.
  // M-5527: one that can take no question ends each of them. Its own item below says why and what to do; the count stays for when it can.
  const cannotAnswer = new Set((inputs.hubShareBlocks ?? []).map(b => b.agent));
  for (const quiet of inputs.hubUnanswered ?? []) if (!cannotAnswer.has(quiet.agent) && inputs.instances.some(i => i.name === quiet.agent)) items.push({
    id: `hub-unanswered:${quiet.agent}:${quiet.since}`, type: "hub", instance: quiet.agent, reason: "hub_unanswered", detail: "", since: quiet.since,
    hubUnanswered: { count: quiet.count },
  });

  // M-5468: a shared agent runs in a way that takes no Hub question; under that agent, until it can or is no longer shared.
  for (const block of inputs.hubShareBlocks ?? []) items.push({
    id: `hub-share-blocked:${block.agent}:${block.why}`, type: "hub", instance: block.agent, reason: "hub_share_blocked", detail: "", since: block.since, hubShareBlocked: block.why,
  });

  // M-5838: about the Hub this computer runs, for its administrators.
  for (const a of inputs.hubAddresses ?? []) items.push({
    id: `hub-address:${a.kind}:${a.origin}`, type: "hub", instance: "", reason: "hub_address", detail: "", since: a.since, hubAddress: { origin: a.origin, kind: a.kind },
  });

  // M-5856: external-address spikes and Hub-wide external code cap pause, admin-only on the Hub host.
  for (const s of inputs.hubExternalSpikes ?? []) items.push({
    id: `hub-external-spike:${s.kind}:${s.origin}`, type: "hub", instance: "", reason: "hub_external_spike", detail: s.detail, since: s.since,
    hubExternalSpike: { origin: s.origin, kind: s.kind, count1h: s.count1h, threshold: s.threshold, ...(s.capPerHour !== undefined ? { capPerHour: s.capPerHour } : {}), ...(s.pausedUntil !== undefined ? { pausedUntil: s.pausedUntil } : {}) },
  });

  // S-1554: a Fleet connected to a Hub is told once that its agents can read room history.
  if (inputs.hubRoomHistory) items.push({
    id: HUB_ROOM_HISTORY_ITEM, type: "hub", instance: "", reason: "hub_room_history", detail: inputs.hubRoomHistory.detail, since: inputs.hubRoomHistory.since, hubRoomHistory: true,
  });

  // M-4097 P3: a shared agent's first Hub questions wait for its sharing policy; under that agent, until a policy is saved
  // or the hold ends.
  for (const hold of inputs.hubPolicyHolds ?? []) items.push({
    id: `hub-policy:${hold.agent}:${hold.holdId}`, type: "hub", instance: hold.agent, reason: "hub_policy_setup", detail: "", since: hold.since,
    hubPolicy: { holdId: hold.holdId, count: hold.count, expiresAt: hold.expiresAt,
      ...(hold.fallback?.choices.length ? { choiceId: hold.fallback.id, choices: hold.fallback.choices.map(c => ({ level: c.level, title: c.title, text: c.text })) } : {}) },
  });

  // Task board cards waiting for the person (#2246 step 3), under their assignee.
  for (const c of inputs.tasks ?? []) {
    items.push({
      id: `task:${c.uuid}:${c.status}:${c.since}`, type: "task", instance: c.assignee ?? "",
      reason: c.status === "review" ? "task_review" : c.status === "stalled" ? "task_stalled" : "task_blocked",
      detail: oneLine(`${c.code} ${c.title}${c.note ? ` — ${c.note}` : ""}`), since: c.since,
      card: { code: c.code, version: c.version, title: c.title, ...(c.status === "blocked" && c.note ? { question: c.note } : {}), ...(c.gap ? { gap: c.gap } : {}) },
      ...(c.lane ? { lane: c.lane } : {}),
    });
  }

  for (const item of items) {
    // #2352: a laned card belongs to its lane's world (the admins where its buttons are); the rest to their instance's.
    const home = item.lane ?? item.instance;
    if (!home) continue;                                            // the fleet's own item (M-5657), or its explicit owner's
    const owner = inputs.ownerOf(home);
    if (owner !== undefined) item.owner = owner;
  }

  // Group by instance; instances ordered by their oldest item, items oldest first.
  const oldest = new Map<string, number>();
  for (const item of items) oldest.set(item.instance, Math.min(oldest.get(item.instance) ?? Infinity, item.since));
  return items.sort((a, b) =>
    (oldest.get(a.instance)! - oldest.get(b.instance)!) || a.instance.localeCompare(b.instance) || (a.since - b.since) || a.id.localeCompare(b.id));
}

/** Collapse only after routing. Keep the oldest row in place and preserve the
 * individual IDs in the source list for notification, refresh and replay checks. */
export function deliveryDigest(items: readonly NeedsYouItem[]): NeedsYouItem[] {
  const eligible = (item: NeedsYouItem) => item.type === "delivery" && item.reason === "delivery_uncertain" && !!item.deliveryId;
  const groups = new Map<string, NeedsYouItem[]>();
  for (const item of items) {
    if (!eligible(item)) continue;
    const group = groups.get(item.instance);
    if (group) group.push(item);
    else groups.set(item.instance, [item]);
  }
  const rows: NeedsYouItem[] = [];
  for (const item of items) {
    const group = eligible(item) && groups.get(item.instance);
    if (!group || group.length < 2) rows.push(item);
    else if (item === group[0]) {
      const { deliveryId: _single, ...row } = item;
      rows.push({ ...row, detail: "", deliveryIds: group.map(i => i.deliveryId!), deliveryCount: group.length,
        newestSince: group[group.length - 1].since });
    }
  }
  return rows;
}

/**
 * M-4863 (#5607): state hash for an account's quota-paused group.
 * Intentionally excludes resetsAt (rolling vendor windows drift on every poll);
 * resetsAt still drives trigger 2 (reset passed while paused) and the line text.
 */
export function quotaStateHash(accountKey: string, agents: readonly string[], resumeFailedAgents: readonly string[]): string {
  return createHash("sha256")
    .update(JSON.stringify([accountKey, [...agents].sort(), [...resumeFailedAgents].sort()]))
    .digest("hex");
}

/**
 * M-4863 (#5607): collapse quota-paused items carrying `usageAccount` into one line per account,
 * mirroring `deliveryDigest`. Items without `usageAccount` (legacy/direct unit inputs) pass through unchanged.
 * Dismissed groups are omitted so counts, signatures, web, live chat, and DMs all agree.
 */
export function quotaDigest(
  items: readonly NeedsYouItem[],
  nowMs: number,
  isDismissed?: (group: QuotaGroup, nowMs: number) => boolean,
): NeedsYouItem[] {
  const eligible = (item: NeedsYouItem) => item.reason === "usage_limit" && !!item.usageAccount;
  const groups = new Map<string, NeedsYouItem[]>();
  for (const item of items) {
    if (!eligible(item)) continue;
    const key = item.usageAccount!.key;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const rows: NeedsYouItem[] = [];
  for (const item of items) {
    const group = eligible(item) ? groups.get(item.usageAccount!.key) : undefined;
    if (!group) { rows.push(item); continue; }
    if (item !== group[0]) continue;
    const first = group[0]!.usageAccount!;
    const agents = [...new Set(group.map(i => i.instance).filter(Boolean))].sort();
    const resumeFailedAgents = [...new Set(group.filter(i => i.usageAccount?.resumeFailed).map(i => i.instance).filter(Boolean))].sort();
    let resetsAt: number | null = null;
    for (const member of group) {
      const r = member.usageAccount?.resetsAt;
      if (typeof r === "number" && Number.isFinite(r)) resetsAt = resetsAt === null ? r : Math.max(resetsAt, r);
    }
    const resetPassed = resetsAt !== null && nowMs >= resetsAt;
    const stateHash = quotaStateHash(first.key, agents, resumeFailedAgents);
    const quotaGroup: QuotaGroup = {
      accountKey: first.key,
      accountLabel: first.label,
      agents,
      resetsAt,
      resetPassed,
      resumeFailedAgents,
      stateHash,
    };
    if (isDismissed?.(quotaGroup, nowMs)) continue;
    const sharedOwner = group[0]!.owner !== undefined && group.every(i => i.owner === group[0]!.owner) ? group[0]!.owner : undefined;
    rows.push({
      id: `quota-ack:${first.key}:${stateHash}`,
      type: "backend",
      instance: "",
      ...(sharedOwner !== undefined ? { owner: sharedOwner } : {}),
      reason: "usage_limit",
      detail: first.label,
      since: Math.min(...group.map(i => i.since)),
      quotaGroup,
    });
  }
  return rows;
}

/** 24-hour local reset clock for chat digest lines (HH:MM today, MM-DD HH:MM on another day). */
export function formatQuotaResetTime(resetsAt: number, nowMs: number): string {
  const d = new Date(resetsAt), n = new Date(nowMs);
  const pad = (v: number) => String(v).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

/** M-5657: this world's item, or one of the fleet as a whole where the world may show those (`fleetWide`). */
const shownIn = (item: NeedsYouItem, world: string, fleetWide: boolean): boolean =>
  item.owner === undefined ? fleetWide && item.fleetWide === true : item.owner === world;

/**
 * §5.0: the items a world's chat surfaces show — those whose instance it owns, and with `fleetWide` (a world that has
 * fleet admins, M-5657) the fleet's own items. An item with neither is the web's only.
 */
export function itemsForWorld(items: readonly NeedsYouItem[], world: string, fleetWide = false): NeedsYouItem[] {
  return items.filter(item => shownIn(item, world, fleetWide));
}

/**
 * #2352: one live message's items — a world's General (`lane` null: everything of the world without a lane) or one
 * lane's channel (that lane's cards only).
 */
export function itemsForLane(items: readonly NeedsYouItem[], world: string, lane: string | null, fleetWide = false): NeedsYouItem[] {
  return items.filter(item => shownIn(item, world, fleetWide) && (item.lane ?? null) === lane);
}

/** #2352: the lanes a world's items name now. */
export function lanesOf(items: readonly NeedsYouItem[], world: string): string[] {
  return [...new Set(items.filter(item => item.owner === world && item.lane).map(item => item.lane!))].sort();
}

/** The age bucket shown next to an item: changes of it re-render, nothing finer does. */
export function ageLabel(sinceMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - sinceMs) / 60_000));
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function digestAge(item: NeedsYouItem, nowMs: number): string {
  const oldest = ageLabel(item.since, nowMs);
  return item.newestSince === undefined ? oldest : `${oldest} → ${ageLabel(item.newestSince, nowMs)}`;
}

/**
 * §4.2: what a surface shows, as a string — ids in order, each item's displayed text and age bucket, and its action
 * coordinates (the prompt message it links to, its owning world). Two lists with the same signature render the same.
 * New-item notification is keyed on ids, separately; a re-render never notifies.
 */
export function renderSignature(items: readonly NeedsYouItem[], nowMs: number): string {
  return JSON.stringify(items.map(i => [
    i.id, i.reason, i.detail, ageLabel(i.since, nowMs), i.owner ?? null,
    i.promptAt ? [i.promptAt.adapterId, i.promptAt.chatId, i.promptAt.threadId ?? null, i.promptAt.messageId ?? null] : null,
    // A card's buttons carry the version it was shown at: a newer card renders (and mints) again.
    i.card ? i.card.version : null,
    i.lane ?? null,
    i.hubProposal ?? null,
    i.hubRetry ?? false, i.hubClose ?? false,
    // M-5659: the decision a chat card is for: other choices, or another review of the worktree, render (and mint) again.
    i.hubPolicy?.choiceId ?? null, i.subTopicPending?.id ?? null,
    i.runtimeUpdate ?? false,
    i.hostAlert ?? null,
    i.quotaGroup ? [
      i.quotaGroup.accountKey,
      i.quotaGroup.accountLabel,
      i.quotaGroup.agents,
      i.quotaGroup.resetsAt !== null ? Math.floor(i.quotaGroup.resetsAt / 60_000) : null,
      i.quotaGroup.resetPassed,
      i.quotaGroup.resumeFailedAgents,
      i.quotaGroup.stateHash,
    ] : null,
    i.hubUnanswered?.count ?? null,   // S-699: one more unanswered question is another line, the same item
  ]));
}

// ── Chat links (§5.1) ─────────────────────────────────────────────────────────────────────────────────────────
// #1990: built in topic-link.ts, the one place every "go to that topic" link comes from.

export { instanceLink, messageLink, type WorldPlace } from "./topic-link.js";

// ── The live message's text (§5.1) ────────────────────────────────────────────────────────────────────────────

export interface LiveLine {
  item: NeedsYouItem;
  title: string;
  link?: string;
  /** The instance's display name for the line (its raw name when absent): the chat shows what the person named it. */
  name?: string;
}

/** Discord takes 2,000 characters a message; the list stays inside that on every platform. */
export const LIVE_MAX_CHARS = 1_900;
/** Discord shows at most 25 buttons on one message. */
export const LIVE_MAX_BUTTONS = 25;

/** What the live message's buttons do. The first four act on the item itself; the rest are needs-you-actions.ts's. */
export type ChatVerb = "ack" | "confirm" | "back" | "answer" | "retry" | "close" | "policy" | "work";

/**
 * A held Hub question's short name in chat: one agent can have several, and chat never shows the question itself. The same
 * on its line, its buttons and its card, whatever else is held; made from the item's id, and tells nothing about it.
 */
export const hubHoldRef = (item: Pick<NeedsYouItem, "id">): string => createHash("sha256").update(item.id).digest("hex").slice(0, 6).toUpperCase();

/** The buttons an item gets on the live message, in order (M-5659); none when there is nothing to answer from the chat. */
export function chatVerbs(item: NeedsYouItem): ChatVerb[] {
  if (item.quotaGroup || item.type === "delivery" || item.type === "missed" || item.reason === "mcp_missing" || item.hubRoomHistory) return ["ack"];
  // A fleet-wide card's question is not shown in chat, so neither is Answer.
  if (item.type === "task") return !item.card || item.reason === "task_stalled" || (item.fleetWide && item.reason === "task_blocked") ? [] : item.reason === "task_review" ? ["confirm", "back"] : ["answer"];
  if (item.subTopicPending) return ["work"];
  if (item.hubPolicy) return item.hubPolicy.choiceId && item.hubPolicy.choices?.length ? ["policy"] : [];
  return [...(item.hubRetry ? ["retry" as const] : []), ...(item.hubClose ? ["close" as const] : [])];
}

/**
 * The live message for one world: header, then as many lines as fit the platform's text and buttons (then "… and N
 * more"). Every line shown has all its buttons (M-5659: no line lost them to a cap of its own). `t` localizes.
 */
export function renderLiveMessage(
  lines: readonly LiveLine[],
  nowMs: number,
  t: (key: string, ...args: Array<string | number>) => string,
  /** #2352: a lane's message says it lists what waits here (`needs.live_header_lane`). */
  header = "needs.live_header",
  maxChars = LIVE_MAX_CHARS,
): { text: string; ackable: NeedsYouItem[] } {
  if (lines.length === 0) return { text: t("needs.live_empty"), ackable: [] };
  const body: string[] = [], ackable: NeedsYouItem[] = [];
  let chars = t(header, lines.length).length, buttons = 0, shown = 0;
  for (const l of lines) {
    const who = l.name ?? l.item.instance;
    const head = `• ${l.item.instance ? `${who} — ` : ""}${l.title} (${digestAge(l.item, nowMs)})`;
    const line = l.link ? `${head} · ${l.link}` : head;
    const verbs = chatVerbs(l.item).length, left = lines.length - shown - 1;
    // The line that counts the rest must fit after this one, unless this is the last.
    if (buttons + verbs > LIVE_MAX_BUTTONS || chars + 1 + line.length + (left ? 1 + t("needs.live_more", left).length : 0) > maxChars) break;
    body.push(line); chars += 1 + line.length; buttons += verbs; shown++;
    if (verbs) ackable.push(l.item);
  }
  if (lines.length > shown) body.push(t("needs.live_more", lines.length - shown));
  return { text: [t(header, lines.length), ...body].join("\n"), ackable };
}
