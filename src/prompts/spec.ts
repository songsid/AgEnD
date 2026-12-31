import type { DurablePromptPost, PromptClaim } from "./durable-spec.js";
import type { PromptDecision, PromptEnd } from "./settle.js";
import type { RemoteCard } from "../backend/types.js";
import type { AlertData, ChannelAdapter, Choice } from "../channel/types.js";
import type { PreparedContactChange } from "../contact-change-proposals.js";
import type { ContactPerson } from "../contact-auth-types.js";
import type { HumanOrigin } from "../human-delivery-receipts.js";
import type { RequestContactSnapshotV1 } from "../request-contact-types.js";
import type { SessionOomRetry } from "../session-oom-stop.js";
import type { LoginCodeOwner } from "../web-login.js";
import type { RemoteCardChatStep } from "../remote-card-prompt.js";

export interface NonceButtonEntry {
  selection?: {
    actions: ReadonlyMap<string, string>;
    authorize(userId: string, action: string): true | string;
    apply(action: string, entry: NonceButtonEntry, data: AdapterCallbackData): Promise<void>;
  };
  selectionPost?: Promise<PrivateSentMessage>;
  durableKind?: string;
  durableClaim?: PromptClaim;
  policyOffer?: {holdId?: string; fallback: boolean; exposureId: string; consentId: string; version: number};
  /** Resolves to the saved card's text (M-4353: with how many questions were waiting for the policy). */
  policySave?: (action: string, actor: ContactPerson, current: () => boolean, web: boolean) => Promise<string>;
  contactChange?: { plan: PreparedContactChange; current(): boolean };
  /** M-5659: a Needs you decision taken from the chat, exactly as this card shows it. */
  needsAction?: import("../needs-you-actions.js").NeedsActionCard;
  /** M-3680: the held contact request a General card decides (CONTACT_TICKET_PREFIX). */
  contactTicketId?: string;
  roomRuleRevision?: number;
  /** S-229: the same card's CAS snapshot as posted; a click decides exactly this image through RequestContactCards. */
  contactSnapshot?: RequestContactSnapshotV1;
  /** S-229: a General proposal's card (one suggested choice + Not now) and what keeps it valid. */
  contactProposalCurrent?: () => boolean;
  /** S-229: the choices this card offered; a click naming any other action on its nonce is refused. */
  contactActions?: readonly string[];
  /**
   * #1490 row 27: the lifecycle of `instanceName` the prompt was offered for (lifecyclePin), taken when it is posted.
   * A Restart acts only while it still holds: a stop, restart or same-name replacement since makes the button stale.
   */
  lifecycleCurrent?: () => boolean;
  pendingChangeId?: string;
  /** Agent-request cards may be decided by their verified dashboard audience. */
  settingsWebAnswer?: boolean;
  hubFleetUpdate?: import("../hub/member/updates.js").MemberUpdateNotice;
  sessionOomRetry?: SessionOomRetry;
  confirmationCurrent?: () => boolean;
  /** M-5996: asked because the conversation could not be resumed after repeated starts. */
  resumeHeld?: true;
  confirmationAdmin?: (userId: string) => boolean;
  confirmationStop?: (name: string, begin: () => Promise<unknown>) => Promise<void>;
  requesterUserId?: string;
  publicExposureId?: string;
  dashboardOwner?: LoginCodeOwner;
  /** #1610: this nonce is the close button's confirm step (確定關閉 / 取消), armed on the same message. */
  closeStep?: boolean;
  /** Callback prefix including the colon, e.g. "exit-restart:". */
  prefix: string;
  /** #1699 part 2: a login button's credential profile — its click signs that profile in, never the default login. */
  loginProfile?: string;
  loginResendClaim?: import("../login-window-lock.js").LoginWindowClaim;
  instanceName: string;
  adapterId: string;
  adapter: ChannelAdapter;
  chatId: string;
  threadId?: string;
  messageId?: string;
  /** Set when the prompt is a private interaction reply: the only way to edit it (see PrivateSentMessage). */
  retire?: (text: string) => Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  /** Text the buttons collapse to when the offer lapses (expiry or instance stop). */
  expiredText: string;
  /** The first line as posted, or the full body for a private sign-in message. */
  endContext?: string;
  /** A close-control expiry may leave a still-usable private sign-in body in place. */
  privateBody?: boolean;
  deadline?: number;
  decision?: PromptDecision;
  end?: PromptEnd;
  /** interactive-assist only: the General that will receive the assist request. */
  generalName?: string;
  /** interactive-assist only: detected prompt kind (login/permission/...). */
  promptKind?: string;
  /** clear-confirm only: channel used to re-check fleet/Classic admin rights. */
  authChannelId?: string;
  /** Tip prompts are shared, informational controls any authenticated click may consume. */
  allowAnyUser?: boolean;
  /** tip-dismiss only: stable catalog id written to scheduler.db. */
  tipId?: string;
  /** classic-approve only: the guild/group the prompt is about. Always a string —
   * a Discord snowflake loses precision if it ever becomes a YAML integer. */
  classicGroupId?: string;
  /**
   * classic-approve only: WHICH allow-list this request belongs to. Discord
   * guilds are gated by `allowed_guilds`, Telegram groups by `allowed_groups`,
   * and writing the wrong one changes a file without unblocking anything.
   */
  classicScope?: "guild" | "group" | "user";
  /** Original requester address; a General approval never routes through an agent. */
  classicReplyTo?: { adapterId: string; adapter: ChannelAdapter; chatId: string };
  /** classic-approve only: the user who asked, when the trigger had one. */
  classicUserId?: string;
  /** The entry's own key in pendingNonceButtons (set when posted). */
  nonce?: string;
  /**
   * Set when the prompt is also offered in the web dashboard (web track C4): what the page shows. The same
   * nonce, the same single claim and the same expiry as the platform's buttons — whoever clicks first wins.
   */
  web?: { text: string; actions: Array<{ id: string; label: string; hint?: string; role?: import("../backend/types.js").RemoteCardRole; input?: true; confirmation?: import("../backend/types.js").RemoteCardOption["confirmation"] }>; view?: import("../backend/types.js").RemoteCardView; expiresAt: number; links?: import("../topic-link.js").TextLink[] };
  /** When the prompt was offered (epoch ms): its age in "Needs you" (#1386). */
  createdAt?: number;
  /** interactive-assist only: the interaction wait it was raised for, so "Needs you" folds only the same wait (#1386 §3.2). */
  assistFor?: { owner: string | null; episode: number | null };
  /** When present, only these actions are available outside the dashboard. */
  chatActions?: ReadonlySet<string>;
  /** card-answer only (#2675): the card it offers, as it was read — what is asked and the rows the buttons name. */
  remoteCard?: { dashboardOnly?: true; approval?: true; identity: string; kind: RemoteCard["kind"]; options: Array<{ n: number; title: string }>; requiresAdmin?: boolean; ownerAdapterId?: string; humanOnly?: boolean; policyRecourse?: true;
    /** A dashboard-only sub-topic card still belongs to the parent's chat connection. */
    dashboardAudience?: (actor: import("../contact-auth-types.js").ContactPerson | null) => boolean;
    /** #3731: an ACP agent's permission request (`RemoteQuestionCard.acpPermission`): listed in Needs you as a permission, not a question. */
    acpPermission?: true };
  /** M-5654: the prompt's message in chat can show another step (a confirm step, a page) without answering it. */
  chat?: { view(step: RemoteCardChatStep): ChatPromptView; step: RemoteCardChatStep; shownAt: number;
    move(at: { step: RemoteCardChatStep; shownAt: number }, action: string, now: number): RemoteCardChatStep | "words" | "ignore" | null;
    /** An edit is on its way: presses wait for it. */
    moving?: boolean };
}

export interface ChatPromptView { message: string; choices: Array<{ action: string; label: string }> }


export interface AdapterCallbackData {
  humanOrigin?: HumanOrigin;
  callbackData: string;
  chatId: string;
  threadId?: string;
  messageId: string;
  userId?: string;
  /** The clicker's platform name, when the adapter knows it (#1266: "who chose"). */
  username?: string;
  /**
   * Acknowledge the click, optionally with a notice only the clicker sees
   * (#1133): a Discord ephemeral follow-up, a Telegram callback answer. The
   * adapter honours the first call only.
   */
  ack?: (notice?: string) => void;
  respondPrivate?: (text: string, choices?: Choice[]) => Promise<PrivateSentMessage>;
  /**
   * Discord: the clicked message is ephemeral, so only the click's own interaction can edit it — a channel
   * fetch answers 10008 Unknown Message. Replaces the text and drops the buttons.
   */
  editClicked?: (text: string) => Promise<void>;
  /** Refresh the Discord edit token for a follow-on step of the same ephemeral menu. */
  editSelection?: (text: string, choices?: Choice[], format?: "select" | "buttons") => Promise<string>;
  /** #1610 (Discord, ephemeral): replace the clicked message's buttons through its interaction, keeping its text. */
  replaceClickedButtons?: (choices: Choice[]) => Promise<void>;
  /** The platform's snapshot of the clicked message, also available after a restart. */
  clickedText?: string;
  clickedButtonPresent?: boolean;
}

/** A message only its interaction can edit (a Discord ephemeral reply): `retire` replaces its text and drops its buttons. */
export type PrivateSentMessage = import("../channel/types.js").SentMessage & { retire?: (text: string) => Promise<void> };

export interface PostNonceButtonPromptOptions {
  selection?: NonceButtonEntry["selection"];
  /** Only kinds with a declared safe title and an owning service can opt in. */
  durable?: DurablePromptPost;
  prefix: string;
  alertType: AlertData["type"];
  instanceName: string;
  adapter: ChannelAdapter;
  adapterId: string;
  chatId: string;
  threadId?: string;
  message: string;
  /** M-5888: the dashboard's text, when it differs from `message`: its buttons say what the message lists. */
  webMessage?: string;
  choices: Array<{ action: string; label: string; webLabel?: string; hint?: string; role?: import("../backend/types.js").RemoteCardRole; confirmation?: import("../backend/types.js").RemoteCardOption["confirmation"] }>;
  /** M-3757: the dashboard's compact form of the card. */
  view?: import("../backend/types.js").RemoteCardView;
  expiredText: string;
  /** A private delivery whose body remains useful after its controls end. */
  keepBodyOnEnd?: true;
  deliver?: (choices: Choice[]) => Promise<PrivateSentMessage>;
  /** M-5654: what the chat message shows, when that differs from the dashboard's `message` and `choices`. */
  chat?: Pick<NonNullable<NonceButtonEntry["chat"]>, "view" | "move">;
  extra?: Pick<NonceButtonEntry, "contactChange" | "needsAction" | "policyOffer" | "policySave" | "contactTicketId" | "roomRuleRevision" | "contactSnapshot" | "contactProposalCurrent" | "contactActions" | "sessionOomRetry" | "resumeHeld" | "loginProfile" | "loginResendClaim" | "pendingChangeId" | "settingsWebAnswer" | "hubFleetUpdate" | "confirmationCurrent" | "confirmationAdmin" | "confirmationStop" | "requesterUserId" | "publicExposureId" | "dashboardOwner" | "generalName" | "promptKind" | "authChannelId" | "allowAnyUser" | "tipId" | "classicGroupId" | "classicUserId" | "classicScope" | "classicReplyTo" | "assistFor" | "remoteCard">;
  timeoutMs?: number;
  /** #2675: an action the dashboard offers beyond the platform's buttons (a typed answer, which the platform takes as a reply). */
  webInput?: { action: string; label: string } | null;
}
