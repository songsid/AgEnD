import { dashboardPreview } from "./dashboard-preview.js";
import { setupLine } from "./setup-check.js";
import { isDefaultUsageTarget } from "./usage/default-usage-target.js";
import { webPromptCompletion, webPromptDelivery, type WebPrompt, type WebPromptCompletion, type WebPromptViewer } from "./prompts/web.js";
import { subTopicKeyMatches, subTopicKeyOf, subTopicOf, SUB_TOPIC_BRIEF_MAX, SUB_TOPIC_DEPTH_REFUSAL, SUB_TOPIC_TITLE_MAX } from "./sub-topic.js";
import type { NonceButtonEntry } from "./prompts/spec.js";
import type { PromptReason } from "./prompts/reasons.js";
import { mayPress } from "./prompts/audience.js";
import { SCENE_LIBRARY_WIRE_BYTES, type SceneAssetLibrary, type SceneAssetSuites } from "./web-scene-asset-library.js";
import type { SceneAssetMember } from "./scene-asset-suite.js";
import { handleRequestContactApi, type RequestContactApiHost } from "./request-contact-api.js";
import type { RoomCaller, TestRoom } from "./test-room.js";
import { SCENE_LIMITS, sceneView, type SceneMeta, type SceneStore } from "./web-scenes.js";
import type { PackSetStore } from "./web-office-pack-sets.js";
import { testRoomOriginLine } from "./app-message-origin.js";
import { projectRequestContextControl, projectRequestContextNeeds, requestContextControlSnapshot, type RequestContextControlHost } from "./request-context-control-api.js";
import { historyQuery } from './host-monitoring-history-policy.js';
import { instructionFileSizes } from "./instruction-file-sizes.js";
import { handleClaudeCredentials, type ClaudeCredentialApi } from "./web-claude-credentials.js";
import { answerMuseDoor, checkMuseDoorBinding, checkMuseDoorCall, museDoorBearer, museDoorVia, readMuseDoorMessage, MUSE_DOOR_DEFAULT_AGENT, MuseDoorBodyError } from "./muse-door.js";
import { MuseDoorTokens } from "./muse-door-tokens.js";
import { pipeline } from "node:stream/promises";
import { handleContactAuthorizationApi, type ContactApiHost } from "./contact-auth-api.js";
import { buildAgentExport, parseAgentExport } from "./agent-export.js";
import { STRUCTURED_PROFILE_BACKENDS } from "./structured-signin-transport.js";
import { hubModeOf, hubNameOf, type HubSwitches } from "./hub-mode.js";
import { validCredentialProfileName } from "./runtime-credential-profiles.js";
import { MACHINE_ACCOUNT_CLIS, accountsViewForKeys, type AccountsView } from "./accounts-view.js";
import { usageKeysGeneration } from "./usage/key-generation.js";
import { CANVAS_WORKER_EXPERIMENTAL_MESSAGE } from "./web-experimental.js";
import { MachineSlotLimitError } from "./windows-agents.js";
import { daemonTopicMode } from "./web-only-fleet.js";
import { webHumanOrigin, type HumanOrigin, type WebSessionIdentity } from "./human-delivery-receipts.js";
import { classifyWebPeer, confirmAfterBody, noAuthority, type HumanAuthority, type WebAuthorityResult, type WebPeer } from "./authority/web-authority.js";
import { guestChatRefusal, guestCommandText, guestRecentDeliveries, GUEST_PREF_MAX_BYTES, GUEST_SEARCHES, guestFrameData, guestHistory, guestMessages, guestOwnPrefs, guestPollBody, guestPrefs, guestRequestOf, guestSeesMessage, guestStatus, type GuestRequest } from "./web-guest-access.js";
import { withSpawnHoldReply } from "./spawn-hold-reply.js";
import { binaryProbe } from "./binary-probe.js";
import type { CachedImage } from "./web-images.js";
import type { SettingsExecution } from "./settings-transaction.js";
import type { PaneContextSource } from "./pane-context-cache.js";
import { settingsRequestExecution, settingsRequestLocalAdmin, settingsRequestRequester, settingsWrite, isSettingsReplay } from "./settings-request-capability.js";
import { readBoundedWebBody } from "./web-body.js";
import { hasEnhancedDialogue, MAX_SCENE_SAVE_BYTES } from "./ui/test-room-features.js";
import type { OwnerCssStore } from "./web-owner-css-store.js";
import { APP_ICON_MAX_BYTES, type AppIconStore } from "./web-app-icon.js";
import { DEFAULT_ICON_VERSION, withAppIconLinks } from "./web-icons.js";
import type { ModStore } from "./web-mod-store.js";
import { MOD_MAX_BYTES } from "./web-mod-bundle.js";
import { buildModBundle, type ModExportParts } from "./web-mod-export.js";
import { AGENT_WIDGET_SLOTS, checkWidgetData, checkWidgetSpec } from "./web-widget.js";
import { checkOwnerCss, ownerCssAssetRefs } from "./web-owner-css.js";
import { canonicalText } from "./web-theme.js";
import type { ThemeStore } from "./web-theme-store.js";
import type { OfficeStore, OfficeWriteLimiter } from "./web-office-store.js";
import { parsePinKey, type PinWrite, type WebPinStore } from "./web-pin-store.js";
import { SKIN_WIRE_BYTES, skinPictureType, type OfficeSkinStore } from "./web-office-skins.js";
import type { OfficeActs } from "./web-office-acts.js";
import type { OfficePackTools } from "./web-office-pack-tools.js";
import type { WebAppearance } from "./web-appearance.js";
import { gatewayRequestContext, idleAccountsInScope } from "./web-request-context.js";
import type { WebUpdateHost } from "./web-update.js";
import { crossInstanceVisibility } from "./cross-instance-notice.js";
import { UPDATE_TRIAL_RETRY_SECONDS } from "./update-quiescence.js";
import { permitWebContinuation } from "./web-continuation.js";
import { HOST_CLI_PATHS, isRuntimeCliInstallPath } from "./settings-effect.js";
import { hostUpdateAckError } from "./web-host-install.js";
import { LATEST_ACK_FIELD } from "./cli-audited.js";
/**
 * Web UI HTTP API handler.
 * All /ui/* routes are handled here, extracted from fleet-manager.ts.
 */
import { formatWebChannelEcho } from "./web-channel-echo.js";
import type { SendOpts } from "./channel/types.js";
import { t } from "./locale.js";
import { isSafeInstanceName } from "./web-shell-routes.js";
import { MAX_COMMAND_ARGS, type WebModelAction } from "./web-commands.js";
import { ROUTE_WORKER_CSP, ROUTE_WORKER_PATH, sendPanelHtml } from "./web-host-guard.js";
import { libavoidFile } from "./web-libavoid.js";
import { shellRoute } from "./web-shell-routes.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, createWriteStream, existsSync, readFileSync, closeSync, constants as fsConstants } from "node:fs";
import { open as openFile } from "node:fs/promises";
import { servedAssets } from "./auth-api.js";
import { statusFrameFor, statusRevision, streamTakesChanges } from "./web-status-changes.js";
import { chatOpenedLimiter, chatOpenedLine, ownTimeHeader, parseChatOpened } from "./chat-open-log.js";
import { assetIntact, assetsUnchanged, assetVersion, assetVersionMark, answerStaleAsset, buildModuleGraph, staticClosure, versionShell, IMMUTABLE_PRIVATE, type ModuleGraph } from "./web-asset-version.js";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { needsReads, needsReadPatch } from "./needs-read.js";
import { createHash, createHmac, randomUUID } from "node:crypto";
import type { LifecycleCreateArgs } from "./instance-lifecycle.js";
import { CreateInstanceArgs, CreateScheduleArgs, UpdateScheduleArgs, validateArgs } from "./outbound-schemas.js";
import { adaptersForBackend } from "./adapters/config.js";
import { createInstanceAdapterFields } from "./adapters/create-fields.js";
import { scheduleView } from "./web-schedules.js";
import { DEFAULT_SCHEDULER_CONFIG } from "./scheduler/index.js";
import type { Schedule, ScheduleRetry } from "./scheduler/types.js";
import { CARD_PRIORITIES, CARD_SIZES, CARD_STATUSES, MAX_RECIPIENTS, TaskBoardError, archiveAfterDays, cardCode, type Actor as BoardActor, type Card as BoardCard, type CardSubTopicInfo, type Entry as BoardEntry, type EntryWake, type Handoff, type HandoffWhy, type MutationResult, type Note as BoardNote, type TaskBoard, type WakeSkip } from "./scheduler/task-board.js";
import { TASK_REF_SEPARATOR, cardsForRefs, taskReadWay, taskRefBlock, taskRefCodes, taskRefView } from "./chat-task-refs.js";
import { readStatuslineModel, resolveInstanceContext } from "./topic-commands.js";
import { contextFacts, readAutocompactCached } from "./context-window.js";
import { z } from "zod";
import { ONBOARDING_BACKENDS } from "./backend-signin-pending.js";
import { STRUCTURED_SIGNIN_BACKENDS } from "./structured-signin.js";
import { isRuntimeDefaultLoginCli, type RuntimeDefaultLoginCli } from "./cli-registry.js";
import { evaluateWebRequest, isPassiveWebRead, isSecureRequest, isWebRequestAuthorized, readSessionCookies, WEB_TOKEN_INVALID_MESSAGE, type WebGateRequest } from "./web-auth.js";
import { chatCopyOff, chatCopyOffCookies, chatCopyOffRenewal, type ChatCopyKeys } from "./web-chat-copy.js";
import { dashboardOriginFor, type PreviewAvailability } from "./web-preview.js";
import { WEB_CHAT_CARDS_OVERFLOW, catchUpWindow, newWebMessageId, parseLastEventId, tickWindow, webChatReplyRef, webChatReplyText, type WebChatAttachment, type WebChatHistory, type WebChatMessage, type WebChatPost, type WebSteerState } from "./web-chat-history.js";
import { PAGE_SHARE_LIMITS, PageShareJobTracker, htmlFences, htmlTitle, pageShareBlockKey, type PageShareJob } from "./page-share.js";
import { forwardedInbound } from "./forwarded-message.js";
import { copyForwardFiles, forwardEchoText, forwardRowText, forwardSource, forwardedOf, inboxOf } from "./web-forward.js";
import { attachmentDelivery, createPartFile, displayName, fileTooLargeText, INLINE_MIME, isFileId, MEDIA_RANGE_MAX, publicAttachment, removeQuietly, UPLOAD_LIMITS, UPLOAD_MAX_MS, UPLOAD_STALL_MS, UploadSniffer, uploadLimits, wellFormed, type ServedFile, type UploadEntry, type WebFileLedger } from "./web-upload.js";
import { getAgendHome } from "./paths.js";
import { SkillInventory, type SkillAgent } from "./skill-inventory.js";
import { credentialProfileHome, resolveCredentialProfile } from "./backend/credential-profile.js";
import { workspaceChanges, workspaceFile, workspaceFileDiff, workspaceImage, workspaceList, workspaceRoot, WorkspaceError } from "./agent-workspace.js";
import { AgentSecretError, agentSecretDeletedLine, agentSecretSavedLine } from "./agent-secrets.js";
import { hubSecretCleanup } from "./hub-secret-cleanup.js";
import { hubReception, type SecretProofs } from "./hub-secret-policy.js";
import { agentSecretStore } from "./agent-secret-target.js";
import { readReplyPreview, ReplyPreviewError } from "./reply-preview-files.js";
import { REMOTE_PREVIEW_REFUSAL } from "./reply-preview-spec.js";
import { resolveFollowSteps, type FollowStep } from "./workspace-follow.js";
import { isGeneralInstance } from "./general-instance.js";
import { resolveToolSet } from "./tool-permissions.js";
import { sessionIdHash, tokenEpoch, type WebSessionStore, type SessionRecord, type WebDeviceRow } from "./web-session.js";
import { instanceTeams } from "./team-membership.js";
import { OPERATOR, resolveQuickReplies, QUICK_REPLIES, QUICK_REPLIES_LIMIT, QUICK_REPLIES_HINT_DISMISSED, isOwnerEffectKey, type WebPrefsStore } from "./web-prefs.js";
import { WEB_NAME_FALLBACK, type WebAccount, webPersonKey } from "./web-profile.js";
import { updateAnswerLabel } from "./update-card.js";
import { isUpdateFix, SERVICE_FIX_CONFIRM } from "./update-fix.js";
import { commitTeamCreate, commitTeamUpdate } from "./outbound-handlers.js";
import { parseMentionQuery, type MentionNames, type MentionQuery } from "./web-mentions.js";
import { AgentProcessRunningError, authorizeDashboardRemoval, UncommittedWorktreeError, WorktreeInUseError } from "./instance-removal.js";
import { worktreeChanges } from "./worktree-changes.js";
import type { ExplicitInstanceRemoval } from "./instance-removal.js";
import { measureSyncWork } from "./sync-work-attribution.js";
import { resolveTz } from "./tz-utils.js";
import { QUERY_MAX_CHARS, RESULT_MAX, SEARCH_SOURCES } from "./search/search-store.js";
import { xmsgShown } from "./search/search-docs.js";
import { WebSendDedupe, type WebSendClaim } from "./web-send-dedupe.js";
import { handleWindowsCliRequest, nativeCliAuthorization } from "./windows-cli-api.js";
import { resolveCreateAccount } from "./create-host-account.js";
import { createNativeInstance, handleNativeInstanceRequest } from "./native-instance-api.js";
import {handleAgentRuntimeChange} from "./agent-runtime-api.js";
import { pairedLinux } from "./fleet-linux-chat.js";
import { isWindowsInstance, isNativePaneInstance, isNativeExecInstance } from "./native-instance-registry.js";
import { handleNativeModelCatalog, refreshNativeModelCatalog } from "./native-model-catalog.js";
import { claudeDocumentedModels } from "./model-catalog-defaults.js";
import { shapeDocumentedClaudeModels, shapeWebModelCatalog } from "./web-model-groups.js";
import { handleRuntimeRequest } from "./runtime-api.js";
import type { RuntimeCoordinator } from "./runtime-coordinator.js";
import { dashboardAccessOf, dashboardFeaturesOff, taskBoardOffIn, taskBoardOffNames } from "./dashboard-permissions.js";
import { topicFields, type TopicDeleteOutcome } from "./instance-topic-delete.js";

// ── Strict public-facing schemas ────────────────────────────────────────────
// web-api endpoints must reject unknown fields so the dashboard cannot inject
// internal-only flags that would reach handleCreate/scheduler/config writers.

const MAX_TEXT = 16_384;

const TaskCreateSchema = z.object({
  title: z.string().min(1).max(512),
  description: z.string().max(MAX_TEXT).optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  assignee: z.string().max(128).optional(),
}).strict();

const TaskUpdateSchema = z.object({
  action: z.enum(["claim", "complete", "update"]).optional(),
  assignee: z.string().max(128).optional(),
  result: z.string().max(MAX_TEXT).optional(),
  // A status the task board knows: each carries its rules now (scheduler/task-board.ts).
  status: z.enum(CARD_STATUSES).optional(),
  title: z.string().max(512).optional(),
  description: z.string().max(MAX_TEXT).optional(),
  priority: z.string().max(64).optional(),
}).strict();

// The task board (scheduler/task-board.ts). Coarse bounds here; the board checks each field's own limit.
const BOARD_TEXT = 8_192;
const CardRef = z.string().min(1).max(64);
/** Who handed a card out: an instance, the person writing ({ kind: "person" }), or nobody. */
const DispatcherSchema = z.union([z.object({ kind: z.literal("instance"), name: z.string().min(1).max(128) }).strict(), z.object({ kind: z.literal("person") }).strict()]).nullable();
const CardCreateSchema = z.object({
  kind: z.enum(["main", "sub"]).optional(),
  project: z.union([z.number().int(), z.string().max(256)]).nullable().optional(),
  parent: CardRef.nullable().optional(),
  title: z.string().max(512),
  goal: z.string().max(BOARD_TEXT).optional(),
  scope: z.string().max(BOARD_TEXT).optional(),
  acceptance: z.array(z.string().max(1024)).max(50).optional(),
  context: z.string().max(BOARD_TEXT).optional(),
  size: z.enum(CARD_SIZES).nullable().optional(),
  priority: z.enum(CARD_PRIORITIES).optional(),
  dependsOn: z.array(CardRef).max(50).optional(),
  assignee: z.string().max(128).nullable().optional(),
  dispatcher: DispatcherSchema.optional(),
  needsReview: z.boolean().optional(),
}).strict();

const CardPatchSchema = z.object({
  version: z.number().int().optional(),
  title: z.string().max(512).optional(),
  goal: z.string().max(BOARD_TEXT).optional(),
  scope: z.string().max(BOARD_TEXT).optional(),
  context: z.string().max(BOARD_TEXT).optional(),
  state: z.string().max(BOARD_TEXT).optional(),
  result: z.string().max(BOARD_TEXT).optional(),
  blockedReason: z.string().max(BOARD_TEXT).optional(),
  size: z.enum(CARD_SIZES).nullable().optional(),
  priority: z.enum(CARD_PRIORITIES).optional(),
  assignee: z.string().max(128).nullable().optional(),
  dispatcher: DispatcherSchema.optional(),
  needsReview: z.boolean().optional(),
  dependsOn: z.array(CardRef).max(50).optional(),
  acceptance: z.array(z.string().max(1024)).max(50).optional(),
  addAcceptance: z.array(z.string().max(1024)).max(50).optional(),
  check: z.array(z.number().int()).max(50).optional(),
  uncheck: z.array(z.number().int()).max(50).optional(),
  projectId: z.number().int().nullable().optional(),
  log: z.string().max(BOARD_TEXT).optional(),
  comment: z.string().max(MAX_TEXT).optional(),
  // Comment threads (docs/design/task-board.md): the comment this one answers, and whom it is for (the recipient chip).
  replyTo: z.number().int().positive().optional(),
  to: z.array(z.string().min(1).max(256)).max(MAX_RECIPIENTS).optional(),
}).strict();

/**
 * A card's comments as the public link may read them (docs/design/task-board.md, "Comment threads"): a reply to a comment kept
 * out of sight reads as a comment of its own (nothing says what it answers), and an instance kept out of sight is not named as
 * the one who reacted, resolved or deleted.
 */
function threadsShown(comments: BoardEntry[], hiddenName: (name: string) => boolean): BoardEntry[] {
  const ids = new Set(comments.map((e) => e.id));
  return comments.map((e) => {
    const { parentId, reactions, resolved, deleted, ...rest } = e;
    const out: BoardEntry = { ...rest };
    if (parentId !== undefined && ids.has(parentId)) out.parentId = parentId;
    const kept = (reactions ?? []).map((r) => ({ ...r, by: r.by.filter((b) => !hiddenName(b.name)) })).filter((r) => r.by.length);
    if (kept.length) out.reactions = kept;
    if (resolved) out.resolved = hiddenName(resolved.by) ? { at: resolved.at, by: "" } : resolved;
    if (deleted) out.deleted = hiddenName(deleted.by) ? { at: deleted.at, by: "" } : deleted;
    return out;
  });
}

/** A change to one comment of a card (docs/design/task-board.md, "Comment threads"), by the verb in the address. */
const CommentEditSchema = z.object({ text: z.string().max(MAX_TEXT) }).strict();
const CommentReactSchema = z.object({ emoji: z.string().min(1).max(64), on: z.boolean().optional() }).strict();
const CommentResolveSchema = z.object({ resolved: z.boolean().optional() }).strict();
const CommentDeleteSchema = z.object({}).strict();
const CardReadSchema = z.object({}).strict();

const CardMoveSchema = z.object({
  to: z.enum(CARD_STATUSES),
  reason: z.string().max(BOARD_TEXT).optional(),
  result: z.string().max(BOARD_TEXT).optional(),
  comment: z.string().max(MAX_TEXT).optional(),
  version: z.number().int().optional(),
  closeSubTopic: z.boolean().optional(),
  reopenSubTopic: z.boolean().optional(),
}).strict();

const CardSubTopicStartSchema = z.object({
  parent: z.string().min(1).max(128),
  title: z.string().max(256).optional(),
  brief: z.string().max(SUB_TOPIC_BRIEF_MAX).optional(),
  discord: z.boolean().optional(),
}).strict();

const CardSubTopicActionSchema = z.object({}).strict();

/** Following a card (docs/design/task-board.md): instances to start and to stop watching it, in one write. */
const CardWatchersSchema = z.object({
  add: z.array(z.string().min(1).max(256)).max(10).optional(),
  remove: z.array(z.string().min(1).max(256)).max(10).optional(),
}).strict();

const CardReorderSchema = z.object({ after: CardRef.nullable().optional(), before: CardRef.nullable().optional() }).strict();

const ProjectCreateSchema = z.object({ name: z.string().max(256), description: z.string().max(BOARD_TEXT).optional(), leadInstance: z.string().max(256).nullable().optional() }).strict();

/** #2352: a project's lead must be one of the fleet's instances now (the board keeps any name, as for an assignee). */
function checkLeadIsInstance(ctx: WebApiContext, lead: string | null | undefined): void {
  const name = lead?.trim();
  if (name && !(ctx.fleetConfig?.instances && Object.hasOwn(ctx.fleetConfig.instances, name))) {
    throw new TaskBoardError("invalid", `"${name.slice(0, 64)}" is not one of the fleet's instances`, "lead_not_instance");
  }
}

const ProjectPatchSchema = z.object({
  name: z.string().max(256).optional(),
  description: z.string().max(BOARD_TEXT).optional(),
  archived: z.boolean().optional(),
  /** #2352: the instance whose channel lists the project's waiting cards (null or "": General). */
  leadInstance: z.string().max(256).nullable().optional(),
}).strict();

const TeamCreateSchema = z.object({
  name: z.string().min(1).max(128).regex(/^[A-Za-z0-9._-]+$/),
  members: z.array(z.string().min(1).max(256)).min(1).max(256),
  description: z.string().max(MAX_TEXT).optional(),
}).strict();

// #1689: an edit of a team — its members as they should be, and its description ("" clears it). No name: a team is
// not renamed.
const TeamEditSchema = z.object({
  members: z.array(z.string().min(1).max(256)).min(1).max(256),
  description: z.string().max(MAX_TEXT).optional(),
}).strict();

const ConfigUpdateSchema = z.object({
  channel: z.object({
    group_id: z.union([z.number(), z.string()]).optional(),
    access: z.record(z.string(), z.unknown()).optional(),
  }).strict().optional(),
  defaults: z.object({
    backend: z.enum(["claude-code", "codex", "opencode", "opencode2", "kiro-cli", "antigravity", "grok", "muse"]).optional(),
    model: z.string().max(128).optional(),
  }).strict().optional(),
  project_roots: z.array(z.string().min(1).max(1024)).max(64).optional(),
}).strict();

const SendMessageSchema = z.object({
  instance: z.string().min(1).max(128),
  message: z.string().max(MAX_TEXT),
  /** Ids from POST /ui/upload, for this instance, not yet sent. */
  attachments: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(UPLOAD_LIMITS.maxFiles, `at most ${UPLOAD_LIMITS.maxFiles} files per message`).optional(),
  /** #2272: the message of this chat this one replies to — its row only; the server reads what it quotes. */
  replyTo: z.object({ boot: z.string().regex(/^[0-9a-f]{1,32}$/), id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }).strict().optional(),
  /**
   * M-5992: a message of another chat to forward with this one; `message` is then the person's own note, or empty. The page names
   * the message only: its words, its writer, its time and its files are read here.
   */
  forward: z.object({ instance: z.string().min(1).max(128), boot: z.string().regex(/^[0-9a-f]{1,32}$/), id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }).strict().optional(),
  /** The sending page's own id for its pending bubble: echoed on the live event only (never recorded), so that page
   *  swaps its "sending" bubble for the real one even when the stream beats this answer. */
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  /** #3731: send as an interjection (Ctrl+Enter, `/steer`): into the running turn where the agent can take it; else as any message. */
  steer: z.boolean().optional(),
  /**
   * #4567/#4657: sent from the person's own Test Room scene (its session, test-room.ts): the agent is told where it came
   * from ([App origin: …]), and the turn may act in that scene. `interaction`: an in-game gesture the host page recorded
   * with a real user activation (header X-Agend-Scene-Gesture), sent as the host's own words instead of `message`.
   */
  scene: z.object({ session: z.string().regex(/^[0-9a-f]{32}$/), interaction: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
    /** The character of the agent's the person is talking to (the scene's talkCharacter switch; one its manifest declares). */
    character: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional() }).strict().optional(),
}).strict().refine(v => v.message.trim().length > 0 || (v.attachments?.length ?? 0) > 0 || !!v.scene?.interaction || !!v.forward, { message: "a message or at least one file", path: ["message"] });

/** An instance name that is safe as one path segment (no separator, no NUL, not a dot name). */
const safeInstanceSegment = (name: string): boolean => /^[^\\/\x00]+$/.test(name) && name !== "." && name !== "..";

/**
 * Push a single SSE frame to every client. If a client throws (closed socket
 * after a network drop, etc.), evict it from the set and continue — without
 * the eviction the dead entry leaks forever, and without the try/catch a
 * single dead client breaks delivery to every client iterated after it.
 */
/** #1920 phase 1b: the open streams that are a guest's, and whose — each event is projected for them (guestFrameData). */
const streamGuests = new WeakMap<ServerResponse, GuestRequest>();
const streamContactProjection = new WeakMap<ServerResponse, (event: string, data: unknown) => unknown>();
function webPromptViewer(req: IncomingMessage, url: URL, ctx: WebApiContext): WebPromptViewer | undefined {
  const auth = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  if (auth.kind !== "allow" || auth.via !== "session" || auth.session.tier !== "admin") return undefined;
  const signInApp = ctx.webSignInApp?.(auth.session.handle);
  return { actor: ctx.contactActor?.(req, url) ?? null, ...(signInApp ? { signInApp } : {}) };
}

function webPromptsFor(req: IncomingMessage, url: URL, ctx: WebApiContext): WebPrompt[] {
  const viewer = webPromptViewer(req, url, ctx);
  return viewer ? ctx.projectWebPrompts?.(viewer) ?? [] : [];
}

function webPromptNeeds(req: IncomingMessage, url: URL, ctx: WebApiContext, items: unknown[]): unknown[] {
  const prompts = webPromptsFor(req, url, ctx);
  const answerable = new Map(prompts.filter(p => p.kind === "answer").map(p => [p.nonce, p]));
  const visible = items.flatMap(item => {
    if (!item || typeof item !== "object") return [item];
    const row = item as { type?: string; nonce?: string };
    if (row.type !== "prompt") return [item];
    const prompt = row.nonce && answerable.get(row.nonce);
    if (!prompt) return [];
    answerable.delete(prompt.nonce);
    return [{ ...item, prompt }];
  });
  const additional = [...answerable.values(), ...prompts.filter(p => p.kind === "status")];
  return [...visible, ...additional.map(p => ({
    id: `prompt:${p.nonce}`, type: "prompt", reason: "web_prompt", instance: p.instance,
    nonce: p.nonce, detail: "", since: p.since, prompt: p,
  }))];
}

function contactNeedsFor(req: IncomingMessage, url: URL, ctx: WebApiContext, base: unknown[]): unknown[] {
  base = webPromptNeeds(req, url, ctx, projectRequestContextNeeds(req, url, ctx.requestContextControl, base));
  const auth=evaluateWebRequest(req as unknown as WebGateRequest,url,ctx.webToken??null,ctx.webSessions,{touch:false});
  const admin=auth.kind==='allow'&&auth.via==='session'&&auth.session.tier==='admin';
  const adminUnrestricted=admin&&!linkRestricted(req,url,ctx);
  base=admin?base:base.filter(item=>!item||typeof item!=='object'||(item as {type?:string}).type!=='host'&&(item as {reason?:string}).reason!=='hub_address'&&(item as {reason?:string}).reason!=='hub_external_spike'&&(item as {reason?:string}).reason!=='hub_room_history');
  if(!adminUnrestricted)base=base.filter(item=>!item||typeof item!=='object'||(item as {reason?:string}).reason!=='claude_safeguard_undo');
  // Project private Hub questions per authenticated viewer. They never enter the broadcast Needs-you payload.
  if (admin && ctx.ownerQuestionNeeds) {
    const owner = ctx.hubPolicyAdminActor?.(req, url);
    if (owner) base = [...base, ...ctx.ownerQuestionNeeds()];
  }
  const ordinary = base.filter(item => !item || typeof item !== "object" || (item as { type?: string }).type !== "contact");
  if(ctx.requestContactApi){
    // Active host replaces the count-only fallback with per-target scoped ids, including before verification.
    // The new service never supplies a decision permit through these passive item ids.
    let scoped:unknown[]=[];
    try{const viewer=ctx.requestContactApi.principal(req,url);if(viewer?.current())scoped=ctx.requestContactApi.needs?.(viewer)??[];}catch{/* The explicit card API reports unavailable; never leak the legacy global count. */}
    const observer=ctx.contactSuggestionActor?.(req,url);
    const suggestions=observer&&ctx.contactNeeds?ctx.contactNeeds(observer).filter(item=>item&&typeof item==="object"&&(item as {reason?:string}).reason==="contact_restricted_suggestion"):[];
    return [...ordinary,...scoped,...suggestions];
  }
  const actor = ctx.contactActor?.(req, url);
  if (actor && ctx.contactNeeds) return [...ordinary, ...ctx.contactNeeds(actor)];
  const observer = ctx.contactSuggestionActor?.(req, url);
  // A session identity may see benign room suggestions, never pending approval tickets.
  const suggestions = observer && ctx.contactNeeds ? ctx.contactNeeds(observer).filter(item => item && typeof item === "object"
    && (item as { reason?: string }).reason === "contact_restricted_suggestion") : [];
  // M-3710 (R21079937, 11-25: a pending request was in no list, even on this computer): an admin session with no verified
  // person behind it is told how many requests wait and to authorize this browser — the count only, never which.
  const waiting = admin ? ctx.contactPendingCount?.() : undefined;
  const verify = waiting && waiting.count > 0 ? [{ id: "contact-verify", type: "contact", reason: "contact_verify_needed", instance: "",
    since: waiting.since, detail: "", contactVerify: { count: waiting.count, ...(waiting.revision ? { revision: waiting.revision } : {}) } }] : [];
  return [...ordinary, ...verify, ...suggestions];
}

/**
 * The task board's rule over the public link: an instance kept out of sight (cross_instance_visibility: hidden) is not
 * shown, nor a card that names one as its assignee, creator or dispatcher. Off the link nothing is hidden. Read when
 * asked: the fleet's config as it is now.
 */
/**
 * M-3278 (decision 7933bf90): whether the public link's own data rules apply to this request — a request over the link that
 * is not an admin's (a read-only session; guests have their own projections). An admin session sees what it would see on
 * the dashboard reached directly.
 */
function linkRestricted(req: IncomingMessage, url: URL, ctx: WebApiContext): boolean {
  return !!gatewayRequestContext(req) && !adminAdmissionOf(req, url, ctx);
}
/**
 * M-3278: the usage report (and the Office level numbers) over the public link — an admin's unless
 * `web.usage_report_on_public_link: false`; any other session there only when the owner opted in (`true`), as before
 * (Fable on #4100, F2).
 */
function linkUsageOffered(req: IncomingMessage, url: URL, ctx: WebApiContext): boolean {
  const flag = ctx.fleetConfig?.web?.usage_report_on_public_link;
  return linkRestricted(req, url, ctx) ? flag === true : flag !== false;
}
function boardHiding(ctx: WebApiContext, gateway: boolean) {
  const fleet = ctx.fleetConfig as Parameters<typeof crossInstanceVisibility>[0];
  const hiddenName = (n: unknown) => {
    if (!gateway || typeof n !== "string" || !n) return false;
    const cfg = ctx.fleetConfig?.instances?.[n];
    if (!cfg) {
      // A deleted sub-topic `<parent>-sub<k>` whose parent is hidden stays hidden over the public link.
      const match = /^(.+)-sub[1-9]\d*$/.exec(n);
      const parentName = match?.[1];
      if (parentName && ctx.fleetConfig?.instances?.[parentName] && crossInstanceVisibility(fleet, parentName) === "hidden") return true;
      return false;
    }
    if (crossInstanceVisibility(fleet, n) === "hidden") return true;
    const parent = cfg.parent;
    if (typeof parent === "string" && parent && ctx.fleetConfig?.instances?.[parent] && crossInstanceVisibility(fleet, parent) === "hidden") return true;
    return false;
  };
  const hidden = (c: { assignee: string | null; createdBy: string; dispatcher: { name: string } | null }) => [c.assignee, c.createdBy, c.dispatcher?.name].some(hiddenName);
  /** M-3668 review: the names hiddenName() refuses, for a read that must leave them out before it pages (the Archive). */
  const hiddenNames = () => Object.keys(ctx.fleetConfig?.instances ?? {}).filter(hiddenName);
  return { hiddenName, hidden, hiddenNames };
}

/** Per-card serialization lock for starting a sub-topic so concurrent clicks cannot race across `await ctl.start()`. */
const cardSubTopicStartLocks = new WeakMap<TaskBoard, Map<string, Promise<void>>>();
async function withCardSubTopicLock<T>(board: TaskBoard, cardUuid: string, fn: () => Promise<T>): Promise<T> {
  let map = cardSubTopicStartLocks.get(board);
  if (!map) { map = new Map(); cardSubTopicStartLocks.set(board, map); }
  const prev = map.get(cardUuid) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  const chained = prev.then(() => mine);
  map.set(cardUuid, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (map.get(cardUuid) === chained) map.delete(cardUuid);
  }
}

/** Digest of visible sub-topic states/keys/branches/folders in fleetConfig so cached board & work payloads never serve stale sub-topic info. */
function subTopicDigest(ctx: WebApiContext, hiddenName: (n: unknown) => boolean): string {
  const instances = ctx.fleetConfig?.instances ?? {};
  const parts: string[] = [];
  for (const [name, cfg] of Object.entries(instances)) {
    const rec = subTopicOf(cfg);
    if (!rec || hiddenName(name)) continue;
    parts.push(`${name}=${subTopicKeyOf(rec) ?? ""}:${rec.state}:${cfg.parent ?? ""}:${rec.branch ?? ""}:${rec.folder}:${rec.title}`);
  }
  return parts.sort().join("|");
}

/** Build the default brief handed to a sub-topic started directly from a task board card. */
function buildCardSubTopicBrief(board: TaskBoard, card: BoardCard): string {
  const lines: string[] = [`#${card.code} ${card.title}`];
  if (card.parent) {
    const main = board.findCard(card.parent);
    if (main) lines.push(`Main task: #${main.code} ${main.title}`);
  } else if (card.projectId !== null) {
    try { lines.push(`Project: ${board.getProject(card.projectId).name}`); } catch { /* gone */ }
  }
  if (card.goal) lines.push("", `Goal: ${card.goal}`);
  if (card.scope) lines.push(`Scope: ${card.scope}`);
  if (card.acceptance.length) {
    lines.push("", card.kind === "main" ? "Definition of done:" : "Acceptance:");
    card.acceptance.forEach((a, i) => lines.push(`${i + 1}. [${a.done ? "x" : " "}] ${a.text}`));
  }
  if (card.context) lines.push("", `Context: ${card.context}`);
  if (card.state) lines.push("", `Current state: ${card.state}`);
  if (card.status === "blocked" && card.blockedReason) lines.push("", `Blocked on: ${card.blockedReason}`);
  return lines.join("\n").slice(0, SUB_TOPIC_BRIEF_MAX);
}

/** Refreshes a CardView's `subTopic` from live fleetConfig, checks key identity, and redacts hidden/unverifiable ones over a public link. */
function enrichCardSubTopic<T extends { subTopic?: CardSubTopicInfo; assignee?: string | null; status?: string }>(
  view: T,
  ctx: WebApiContext,
  gateway: boolean,
  hiddenName: (n: unknown) => boolean,
): T {
  const raw = view.subTopic;
  if (!raw) return view;
  const cfg = ctx.fleetConfig?.instances?.[raw.name];
  const rec = subTopicOf(cfg);
  const liveKey = subTopicKeyOf(rec);
  const keyOk = !!rec && subTopicKeyMatches(raw.key, liveKey);
  const parent = keyOk && typeof cfg?.parent === "string" && cfg.parent ? cfg.parent : null;
  const holdGoneAssignee = !keyOk && view.assignee === raw.name && view.status !== "done" && view.status !== "cancelled";
  if (gateway) {
    // Fail-closed over a public read-only link: strip `subTopic` if hidden OR if deleted/mismatched (visibility can no longer be verified).
    if (!keyOk || !parent || hiddenName(raw.name) || hiddenName(parent)) {
      const rest = { ...view, ...(holdGoneAssignee ? { assignee: null } : {}) };
      delete rest.subTopic;
      return rest;
    }
  }
  const subTopic: CardSubTopicInfo = keyOk && rec && parent
    ? {
      name: raw.name,
      parent,
      title: rec.title,
      state: rec.state,
      ...(liveKey ? { key: liveKey } : {}),
      ...(rec.branch ? { branch: rec.branch } : {}),
      folder: rec.folder,
      ...(raw.otherOpenCards ? { otherOpenCards: raw.otherOpenCards } : {}),
    }
    : {
      name: raw.name,
      parent: null,
      title: raw.name,
      state: "gone",
      ...(raw.key ? { key: raw.key } : {}),
    };
  return { ...view, ...(holdGoneAssignee ? { assignee: null } : {}), subTopic };
}

/**
 * Chat history as the public link may see it (#2341 review): a status line that names board cards (the daily summary)
 * is withheld while one of them is hidden there now — or no longer on the board — read when asked, so a card hidden
 * after the line was written is withheld too. Off the link, as is. The cards are read in one query per answer.
 */
function visibleMessages<T extends { cards?: string[] }>(ctx: WebApiContext, gateway: boolean, messages: T[]): T[] {
  if (!gateway) return messages;
  // #2341 review r2: a line that named too many cards to keep them all is withheld whole.
  messages = messages.filter((m) => !(m.cards ?? []).includes(WEB_CHAT_CARDS_OVERFLOW));
  const named = [...new Set(messages.flatMap((m) => m.cards ?? []))];
  if (!named.length) return messages;
  const board = ctx.scheduler?.db.board;
  const { hidden } = boardHiding(ctx, true);
  let found: Map<string, Parameters<typeof hidden>[0]>;
  try { found = new Map((board ? board.cardsByCode(named) : []).map((c) => [c.code, c])); } catch { found = new Map(); }
  const withheld = new Set(named.filter((code) => { const c = found.get(code); return !c || hidden(c); }));
  return messages.filter((m) => !(m.cards ?? []).some((code) => withheld.has(code)));
}

/**
 * Needs you as the public link may see it (#2306 review): a task item whose card the board hides there — or a card
 * the board no longer has — is left out, with its title and question; everything else as listed. Off the link, as is.
 * The link reads Needs you by /ui/poll only: its page has no stream (/ui/events answers it 404).
 */
function visibleNeeds(ctx: WebApiContext, gateway: boolean, items: unknown[]): unknown[] {
  if (!gateway) return items;
  const board = ctx.scheduler?.db.board;
  const { hidden } = boardHiding(ctx, true);
  return items.filter((i) => {
    const item = i as { type?: unknown; card?: { code?: unknown } };
    if (item.type === "config" || item.type === "hub") return false; // member-local diagnostics/proposals never cross a public link
    if (item.type === "runtime") return false;
    if (item.type !== "task") return true;
    const code = item.card?.code;
    if (!board || typeof code !== "string") return false;
    try { const card = board.findCard(code); return !!card && !hidden(card); } catch { return false; }
  });
}


/**
 * #1920 §5.2: one event for the guests' streams only, each as projected for it — a message that has just become what
 * its channel saw (an admin's page already has it, unchanged).
 */
export function broadcastToGuests(clients: Set<ServerResponse>, event: string, data: unknown, onError?: (err: unknown) => void): void {
  const guests = [...clients].filter((c) => streamGuests.has(c));
  if (!guests.length) return;
  const live = new Set(guests);
  broadcastSseEvent(live, event, data, onError);
  for (const c of guests) if (!live.has(c)) clients.delete(c);     // the ones it ended (their session went)
}

/** S-351: tell the open pages the fleet status changed (one coalesced frame where the fleet offers it). */
export function statusChanged(ctx: Pick<WebApiContext, "emitSseEvent" | "getUiStatus" | "markStatusDirty">): void {
  if (typeof ctx.markStatusDirty === "function") ctx.markStatusDirty(); else ctx.emitSseEvent("status", ctx.getUiStatus());
}
/** S-354 (S-344 F4): the status for a reader that needs only a recent one (/ui/poll, the shared tick, a new stream). */
export const recentUiStatus = (ctx: Pick<WebApiContext, "getUiStatus" | "sharedUiStatus">): unknown =>
  typeof ctx.sharedUiStatus === "function" ? ctx.sharedUiStatus() : ctx.getUiStatus();
export function broadcastSseEvent(
  clients: Set<ServerResponse>,
  event: string,
  data: unknown,
  onError?: (err: unknown) => void,
  id?: string,
): void {
  const payload = sseFrame(event, data, id);
  const dead: ServerResponse[] = [];
  for (const client of clients) {
    try {
      // An admin's stream gets these bytes; a guest's, the event as projected for its scope now, or nothing (no id: it
      // never replays chat, so a cursor of the admin's stream is not its to hold).
      const guest = streamGuests.get(client);
      if (guest) {
        // The exact session that opened it ended (revoked, expired, rotated away): nothing more, and the stream goes.
        if (!guest.current()) { dead.push(client); continue; }
        const shown = guestFrameData(event, data, guest.scope(), guest);
        if (shown !== undefined) client.write(sseFrame(event, shown));
        continue;
      }
      const project = streamContactProjection.get(client);
      const shown = project ? project(event, data) : webPromptDelivery(data) ? undefined : data;
      // M-5149: a stream that takes the status as changes gets what moved since its last frame.
      const status = event === "status" && shown === data ? statusFrameFor(client, data) : null;
      if (shown !== undefined) client.write(status ?? (shown === data ? payload : sseFrame(event, shown, id)));
    } catch (err) {
      dead.push(client);
      onError?.(err);
    }
  }
  for (const c of dead) {
    clients.delete(c);
    try { c.end(); } catch { /* socket already gone */ }
  }
}

/** One SSE frame; `id` (a chat message's) lets a reconnecting EventSource say what it last saw. */
export function sseFrame(event: string, data: unknown, id?: string): string {
  return `${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function parseOrReject<T>(
  schema: z.ZodType<T>,
  data: unknown,
  res: ServerResponse,
): T | null {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    const path = issue.path.join(".");
    json(res, 400, { error: `${path || "body"}: ${issue.message}` });
    return null;
  }
  return r.data;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** How often a stream is refreshed, and how often it re-checks that its session still stands. */
export const SSE_HEARTBEAT_MS = 10_000;

/** Minimal interface — only what web-api needs from FleetManager. */
/** #3190 Part 3c: a paired computer an account write is for, and who asked (`admin:<handle>`: the name that computer's audit log records for the person). */
export interface AccountMachine { id: string; actor: string }
/** What an account write answers: done, or a code (and, for a computer, its own refusal sentence). */
export type AccountWriteResult = { ok: true } | { ok: false; error: string; clash?: string; users?: unknown; message?: string };

export interface WebApiContext extends ClaudeCredentialApi {
  requestContextControl?: RequestContextControlHost;
  /** Uninstalled until L. New API reads/decisions do not replace legacy routes while OFF. */
  requestContactApi?:RequestContactApiHost;
  hostHistoryQuery?(range:unknown,series:unknown):Promise<import('./host-monitoring-history.js').HostHistoryResult>;
  hostHealthSnapshot?(agentOffset?:number): import("./host-monitoring.js").HostHealthSnapshot;
  hostAlertAction?(key:string,revision:number,actor:string,snoozeMs?:number):Promise<boolean>;
  clearContactOrigin?: ContactApiHost["clearContactOrigin"];
  contactPermissions?: ContactApiHost["contactPermissions"];
  writeContactPermissions?: ContactApiHost["writeContactPermissions"];
  contactAuthorization?: ContactApiHost["contactAuthorization"];
  contactAuthorizations?: ContactApiHost["contactAuthorizations"];
  decideContactAuthorization?: ContactApiHost["decideContactAuthorization"];
  contactActor?(req: IncomingMessage, url: URL): import("./contact-auth-types.js").ContactPerson | null;
  /** M-5982: the chat app recorded with this session's authorization. */
  webSignInApp?(handle: string): import("./authority/web-authority.js").WebChatApp | undefined;
  contactNeeds?(actor: import("./contact-auth-types.js").ContactPerson): unknown[];
  /** M-3710: the pending contact requests' count and the oldest one's time — nothing that names them. */
  contactPendingCount?(): { count: number; since: number; revision?: string };
  acknowledgeContactSuggestion?(instance: string, actor: import("./contact-auth-types.js").ContactPerson): void;
  acknowledgeContactSuggestionFromWeb?(instance: string, req: IncomingMessage, url: URL): void;
  contactSuggestionActor?(req: IncomingMessage, url: URL): import("./contact-auth-types.js").ContactPerson | null;
  recoverNativePane?(name:string,launchId:string,authorized:()=>boolean,consent?:"stopped"|"close"):Promise<void>;
  startFreshNativePane?(name:string,launchId:string,sessionId:string|null,authorized:()=>boolean):Promise<void>;
  nativeInstanceRuntime?(): import("./fleet-windows-runtime.js").FleetWindowsRuntime;
  linuxDashboard?: import("./linux-runtime-dashboard.js").LinuxDashboard;
  agentRuntimeChanges?(): import("./agent-runtime-change.js").AgentRuntimeChanges;
  createNativePaneInstance?(profile:Record<string,unknown>,channelId:string|undefined,authorized:()=>boolean,execution:import("./settings-transaction.js").SettingsExecution):Promise<unknown>;
  updateNativePaneConfig?(name:string,patch:Partial<import("./fleet-windows-runtime.js").NativeRuntimePatch>,authorized:()=>boolean,execution?:import("./settings-transaction.js").SettingsExecution):Promise<unknown>;
  runtimeCoordinator?(): RuntimeCoordinator;
  /** The static installer files (script and bundle) and the hash of the script the dashboard shows. */
  runtimeInstaller?(): import("./runtime-install.js").RuntimeInstallService;
  readonly webToken: string | null;
  /** #2072: what this host can run (the published snapshot); absent in a hand-built context. */
  backendAvailabilityRows?(): import("./backend-availability.js").BackendAvailability[];
  /** #2072: a backend's cached model catalog, for an instance's own account when one is named; never a probe. */
  modelCatalogFor?(backend: string, instance: string | null, selection?:{profile?:string}): Array<{ id: string; label: string; description?: string }>;
  /** The same cache, shaped for Web Settings (grouped; `[1m]` only where offered; antigravity's effort levels merged). */
  modelCatalogForWeb?(backend: string, instance: string | null, selection?:{profile?:string}): import("./web-model-groups.js").WebModelOption[];
  /** Async, account-safe fallback from existing CLI metadata; never launch a CLI or refresh a vendor catalog. */
  cliModelCatalogFor?(backend: string, instance: string | null): Promise<Array<{ id: string; label: string; description?: string }>>;
  /** Discover an empty (or refresh a stale) model list once, bounded, before GET /ui/models answers; never throws. */
  ensureModelCatalog?(backend: string, instance: string | null, selection?:{profile?:string}): Promise<void>;
  refreshModelCatalogFor?(backend: string, instance: string | null, selection?:{profile?:string}): Promise<{ models: Array<{ id: string; label: string; description?: string }>; refreshed: boolean }>;
  /** Absent in a hand-built context: cookies are then simply not a credential, the header token still is. */
  readonly webSessions?: WebSessionStore | null;
  /** #2233: dashboard-started backend sign-ins (FleetManager); absent in a hand-built context. */
  readonly webBackendLogins?: import("./web-backend-login.js").WebBackendLogins;
  /** AGEND-133: the Install button of Settings → Agents → AI sign-ins (FleetManager.webHostInstalls); absent in a hand-built context. */
  readonly webHostInstalls?: import("./web-host-install.js").WebHostInstalls;
  readonly browserBackendSignIns?: import("./browser-backend-signins.js").BrowserBackendSignIns;
  /** #3190 Part 3c: dashboard sign-ins on a paired computer (machine-signins.ts), reached through the same `/ui/browser-backend-signins` with `?machine=&profile=`. */
  readonly machineSignIns?: import("./machine-signins.js").MachineSignIns;
  /** #3212: dashboard sign-ins for a NAMED account on this host (profile-signins.ts), reached through the same `/ui/browser-backend-signins` with `?backend=&profile=`. */
  readonly profileSignIns?: import("./profile-signins.js").ProfileSignIns;
  /** #2233: Settings → Agents' sign-in list (FleetManager.backendSignInTargets). */
  backendSignInTargets?(): import("./web-backend-login.js").SignInTarget[];
  /** Starts, in the background, reading the account behind each Claude Code sign-in (masked). Never awaited: the list answers at once with what is known. */
  refreshSignInIdentities?(): void;
  readonly dataDir: string;
  /** AGEND-163: one agent's own saved settings (fleet.yaml's, without the fleet's defaults merged in). */
  rawInstanceConfig?(name: string): Record<string, unknown> | undefined;
  readonly sseClients: Set<ServerResponse>;
  readonly fleetConfig: {
    channel?: { group_id?: number | string; mode?: string };
    health_port?: number;
    web?: { dashboard_preview?: boolean; echo_to_channel?: boolean; usage_panel?: boolean; usage_report_on_public_link?: boolean; office_levels?: boolean; upload_max_file_mb?: number; upload_max_total_mb?: number; search?: { enabled?: boolean; public_link?: boolean } };
    defaults?: { backend?: string; effort?: string; task_board?: { archive_after_days?: number } };
    instances: Record<string, { topic_id?: number | string; working_directory: string; description?: string; display_name?: string; backend?: string; model?:string; backend_options?:Record<string,Record<string,unknown>>; runtime?: import("./types.js").InstanceConfig["runtime"]; machine_id?: string; native_agent_id?: string; native_sandbox?: "read-only" | "workspace-write"; parent?: string; sub_topic?: import("./sub-topic.js").SubTopicRecord }>;
    teams?: Record<string, { members: string[]; description?: string }>;
  } | null;
  readonly instanceIpcClients: Map<string, { send(msg: unknown): void }>;
  readonly adapter: { readonly id?: string; sendText(chatId: string, text: string, opts?: SendOpts): Promise<unknown> } | null;
  getAdapterForInstance?(name: string): { readonly id?: string; sendText(chatId: string, text: string, opts?: SendOpts): Promise<unknown> } | null;
  getGroupIdForInstance?(name: string): string;
  /** Reserve display ordering before IPC handoff, then settle delivery without waiting for the echo. */
  reserveWebChannelEcho?(name: string, sendEcho: () => Promise<unknown>, opts?: { copy?: boolean }): (accepted: boolean) => void;
  /** #1666: the cancel/progress bubble a platform inbound starts, posted in the instance's topic. */
  startWebChatProgress?(name: string): Promise<void>;
  readonly daemons: Map<string, unknown>;
  /** #3212: the Accounts view (accounts-view.ts), for the local admin session only. */
  accountsView?(): Promise<unknown>;
  accountTranscriptCopies?(action: import("./backend/claude-transcript-copies.js").CopyAction, current: () => boolean): Promise<unknown>;
  /** #3212 PR 2: + Add account / Remove (accounts-profiles.ts); `by` is the session's label, for the fleet log. */
  addAccountProfile?(backend: string, name: unknown, by: string, machine?: AccountMachine): AccountWriteResult | Promise<AccountWriteResult>;
  removeAccountProfile?(backend: string, name: unknown, confirm: unknown, by: string, machine?: AccountMachine, opts?: { cancelSignIn?: true }): Promise<AccountWriteResult & { keychainLeft?: true }>;
  /** #3212 PR 3: Sign out (accounts-signout.ts): `profile` null for the CLI's default sign-in. */
  signOutAccount?(backend: string, profile: unknown, confirm: unknown, by: string, machine?: AccountMachine): Promise<AccountWriteResult & { keychainLeft?: true; unverified?: true }>;
  /** #3292: Keep sign-in alive (signin-keepalive.ts): `profile` null for the CLI's default sign-in. */
  setAccountKeepAlive?(backend: unknown, profile: unknown, enabled: unknown, fallback: unknown, by: string): { ok: true } | { ok: false; error: string };
  /** M-4298: a usage-only Claude sign-in's Keep sign-in alive switch (false: no such sign-in is offered for the profile). */
  setUsageSigninKeepAlive?(profile: string, enabled: boolean, by: string): boolean;
  /** Manual renewal must recheck the same admin before the optional model call. */
  usageRefreshContext?(id: string): { profile: string; source: "token" | "statusline" | "unknown" } | null;
  refreshAccountUsage?(id: string, generation: number, current: () => boolean, explicitRenewal: boolean, includeIdle: boolean): Promise<{
    providers: import("./usage/providers.js").ProviderUsage[]; result: "renewed" | "pending" | "ended" | null;
    retryAfterSec?: number; inProgress?: true; updated?: true;
  } | null>;
  renewUsageSignin?(profile: string, current: () => boolean): Promise<"renewed" | "pending" | "ended" | null>;
  disconnectUsageSignin?(profile: string, by: string): Promise<boolean>;
  readonly eventLog: { logActivity(event: string, sender: string, summary: string, receiver?: string, detail?: string): void; listActivity(opts?: { since?: string; limit?: number }): unknown[] } | null;
  readonly logger: { info(obj: unknown, msg?: string): void; debug(obj: unknown, msg?: string): void; error(obj: unknown, msg?: string): void };
  getInstanceDir(name: string): string;
  checkInstructionFiles?(name: string): ReturnType<typeof instructionFileSizes> | undefined;
  getInstanceStatus(name: string): "running" | "paused" | "stopped" | "crashed";
  /** A ClassicBot room (registered in classicBot.yaml, not fleet.yaml) — shown on the dashboard like any instance. */
  isClassicInstance?(name: string): boolean;
  /** #1523 N2: a ClassicBot room's own summary for Details (classicBot.yaml, not fleet.yaml), or null. */
  classicRoomFor?(name: string): { name: string; channel_id: string; adapter_id: string | null; backend: string; display_name: string | null; description: string | null } | null;
  /**
   * Post an owner web-chat echo to `instance`'s opted-in ClassicBot channels
   * (#1320 part B). Resolves the entries and adapters itself; returns how
   * many channels were posted to. Never rejects the web send on failure.
   */
  sendClassicWebEcho?(instance: string, text: string, sender?: string, copies?: import("./web-reactions.js").WebEchoCopy[], reply?: { posts: readonly WebChatPost[]; text: string }): Promise<number>;
  /** #1920 §5.2: a web message's channel copy was sent — guests of that channel may see it now. */
  /** #2305: `copies`, the copies' own message ids, so a reaction to the web message is put on them too. */
  webMessageInChannel?(instance: string, messageId: string, copies?: readonly import("./web-reactions.js").WebEchoCopy[]): void;
  /** false: definitely not delivered (the instance's IPC is gone, or it was restarted meanwhile). */
  generalLocationDeliveryHold?(instanceName: string): string | null;
  /** #4145: `text` with this fleet's sign-in access token hidden (`live`: the live one was in it); null when there is none. */
  screenLoginToken?(text: string): { text: string; live: boolean } | null;
  /** #4145: take a pasted access token back and send a new one; the line for the chat, or null. */
  loginTokenPasted?(): Promise<string | null>;
  deliverToInstance(instanceName: string, payload: Record<string, unknown>, options?: { stillCurrent?: () => boolean; authorityCurrent?: () => boolean; linuxChatConfig?: object }): Promise<boolean | void>;
  deliverHumanToInstance?(instanceName: string, payload: Record<string, unknown>, origin: HumanOrigin, originalBody: string, options?: { stillCurrent?: () => boolean; authorityCurrent?: () => boolean; linuxChatConfig?: object }): Promise<boolean | void>;
  /**
   * #4336 (M-3516): the reactions waiting for the agent (an Office pat or feed with Tell on, a platform reaction) as the
   * `pending_reactions` meta a person's message carries — "[Recent reactions: …]" — and `consume`, called only once the
   * message was accepted (a failed delivery keeps them for the next one). As a platform message's (fleet-manager).
   */
  pendingReactionsMeta?(instanceName: string, content?: string): { meta: Record<string, string>; consume: () => void };
  getUiStatus(): unknown;
  /** M-5444: as AppShellContext: the chat copy's key. */
  chatCopy?: ChatCopyKeys | null;
  /** S-351: the status changed — one coalesced frame to every stream (FleetManager.markStatusDirty); absent: emit it now. */
  markStatusDirty?(): void;
  /** S-354: a status build at most ~2 s old (FleetManager.sharedUiStatus); absent: a fresh one. */
  sharedUiStatus?(): unknown;
  /** Current owned pane reader shared with status; absent means context is unavailable. */
  getPaneContextSource?(name: string): PaneContextSource | null;
  /** The context an ACP agent reports itself (no screen to read), or null. */
  reportedContext?(name: string): { context: number; tokenRatio: import("./context-percent.js").TokenContextRatio | null } | null;
  /** #1306: which preview origin this /ui load may frame (Host and the TLS signal only); absent: previews off. */
  previewForUi?(hostHeader: string | undefined, secure: boolean): PreviewAvailability & { boot: string | null };
  /** #1723: the same for a page of the public link (exposure `exposureId`, at `dashboardOrigin`); absent: none there. */
  publicPreviewForUi?(exposureId: string, dashboardOrigin: string): PublicPreviewForUi;
  emitSseEvent(event: string, data: unknown): void;
  /** M-4302 P2: an answer to an agent's ask for a secret, from the person asked (FleetManager.answerSecretRequest). */
  hubSecretProofs?(name: string): SecretProofs;
  agentSecretWritesHeld?(): boolean;
  answerSecretRequest?(id: string, actor: { adapterId: string; userId: string; ownerAdapter?: string; savedBy?: string }, value: unknown, level?: "secret" | "top_secret"): Promise<{ ok: true; name: string } | { refused: "gone" | "not_for_you" | "invalid_value" | "folder" | "write" | "updating" }>;
  /** The web chat's recent messages (history + SSE replay); absent in contexts that have no chat. */
  readonly webChatHistory?: WebChatHistory;
  /** #2293: the global search index (null or absent: off — web.search.enabled false — or not started). */
  readonly searchIndex?: Pick<import("./search/search-index.js").SearchIndex, "query" | "context" | "status"> | null;
  /** #2293: whose cross-instance messages search leaves out now (cross_instance_visibility "hidden"; see searchVisibility). */
  searchVisibility?(): import("./search/search-docs.js").XmsgVisibility;
  /** Uploads and the files the dashboard may fetch back (web track C2); absent: no file routes. */
  readonly webFiles?: WebFileLedger;
  /** #1630: a cached avatar (an own bot's, or the picture uploaded in View) — never a fetch; null when there is none. */
  webImage?(kind: "bot" | "avatar", key: string): CachedImage | null;
  /** #1630: one Discord server emoji of the fleet's bots, from the host cache (fetched once); null for any other id. */
  webEmoji?(id: string): Promise<CachedImage | null>;
  /** #1682: names for mention ids (only those asked; from memory, never a request); absent: no names. */
  webMentionNames?(query: MentionQuery): MentionNames;
  /** M-4159: the names of the people seen in this fleet's chats (GET /ui/people, an admin's only). */
  webPeopleSeen?(): string[];
  /** #1630: the custom emoji of the servers the fleet's Discord bots are in. */
  webEmojiList?(): Promise<Array<{ id: string; name: string; animated: boolean }>>;
  /** Absent means SSE_HEARTBEAT_MS; a test shortens it. */
  readonly sseHeartbeatMs?: number;
  /** #1665: the web preferences kept on the host (one bucket: the operator's); absent: /ui/prefs is not offered. */
  readonly webPrefs?: WebPrefsStore;
  /** #1629 r4 §3: each person's own CSS (human sessions only; never the public link, never an agent). */
  readonly ownerCss?: OwnerCssStore;
  /** #2308: the person's own app icon; changed by a signed-in admin only (never the public link, a guest or the token). */
  readonly appIcon?: AppIconStore;
  /** M-2738: updating AgEnD from the web (src/web-update.ts); absent: /ui/update is not offered. */
  readonly webUpdate?: WebUpdateHost;
  /** #1629: every instance's theme (web-themes.json), read by the page; a person's reset and lock. */
  readonly themeStore?: ThemeStore;
  /** Fleet → Org chart → Office: the offices people made (web-offices.json); absent: /ui/offices is not offered. */
  readonly officeStore?: OfficeStore;
  /** M-3271: pinned chat messages per agent (web-pins.json). */
  readonly pinStore?: WebPinStore;
  /** #2080: an instance dispatcher no longer in the fleet (its cards fall back to the person: Waiting for you). */
  readonly dispatcherGone?: (name: string) => boolean;
  /** How often a person may save the offices (absent: no limit, as in a test without it). */
  readonly officeWrites?: OfficeWriteLimiter;
  /** #2855: a guest's preference saves, per account (GUEST_PREF_WRITES). */
  readonly guestPrefWrites?: OfficeWriteLimiter;
  /** #2855: a guest's commands, per account (GUEST_COMMAND_RUNS). */
  readonly guestCommandRuns?: OfficeWriteLimiter;
  /** #2855: a trusted guest's searches, per account (GUEST_SEARCHES). */
  readonly guestSearches?: OfficeWriteLimiter;
  /** #2578: the agents' live acts in the Office view (office_set); absent: /ui/office-acts is not offered. */
  readonly officeActs?: Pick<OfficeActs, "live">;
  /** M-3293: an Office pat or feed for the instance's next real message (FleetManager.officeTell); whether it was stored. */
  officeTell?(instance: string, person: string, kind: "pat" | "feed"): boolean;
  /** M-5487: setup's last step, the first agent's answer (setup-check.ts). */
  setupCheck?(): import("./setup-check.js").SetupCheck;
  /** #6243: this request is a verified admin's over the fixed public link (FleetManager.verifiedLinkAdmin). */
  verifiedLinkAdmin?(req: IncomingMessage, scope?: "fixed" | "any"): boolean;
  /** M-4350 PR 2: the sub-topic lifecycle (sub-topic-controller.ts). */
  subTopics?(): import("./sub-topic-controller.js").SubTopicController;
  /** #2636: Office share links (office-share-service.ts): the open ones, making and ending one. */
  readonly officeShares?: {
    enabled(): boolean;
    list(): import("./office-share.js").OfficeShare[];
    create(opts: { office: string; minutes?: number; text?: boolean; owner: string }): Promise<import("./office-share-service.js").OfficeShareMade>;
    revoke(id: string): number;
    /** #2911: page share links on the same tunnel (page-share.ts); absent: /ui/page-share is not offered. */
    pagesEnabled?(): boolean;
    pagesCdn?(): boolean;
    listPages?(): import("./page-share.js").PageShare[];
    createPage?(opts: { html: string; instance: string; title: string; owner: string; from?: import("./page-share.js").PageShare["from"]; minutes?: number; stillAllowed?(): boolean }): Promise<import("./office-share-service.js").PageShareMade>;
    revokePage?(id: string): import("./page-share.js").PageShare[];
  };
  /** #2911: a page share was made — said in that instance's channel (who, which page, for how long; never its URL). */
  pageShareNotice?(who: string, share: import("./page-share.js").PageShare): void;
  /** #2636: a share was made or ended from the page — said in General (who, which office, until when). */
  officeShareNotice?(event: "created" | "revoked", who: string, share: import("./office-share.js").OfficeShare | null, count: number): void;
  /** #2692: the agents' skin-pack changes (approval mode, pending changes, log); absent: /ui/office-pack-changes is not offered. */
  readonly officePackTools?: Pick<OfficePackTools, "changes" | "setApproval" | "decide">;
  /** #2513: the Office view's uploaded skin packs (web-office-skins/); absent: /ui/office-skins is not offered. */
  readonly officeSkins?: OfficeSkinStore;
  /** #4567/#4657: the Test Room — each person's own scenes, their open sessions, and the pack sets they draw from. */
  readonly testRoom?: TestRoom;
  readonly scenes?: SceneStore;
  readonly packSets?: PackSetStore;
  readonly sceneAssetLibrary?: SceneAssetLibrary;
  readonly sceneAssetSuites?: SceneAssetSuites;
  /** The character the agent's open person turn is with in a Test Room scene (fleet-manager.ts): undefined, no turn open. */
  sceneTurnCharacter?(instance: string): string | null | undefined;
  /** #4657: whether an agent may be in a Test Room (exists, not hidden, its `scene` switch on). */
  testRoomAgentAllowed?(agent: string): boolean;
  /** How often a person may upload or delete a skin pack (absent: no limit). */
  readonly officeSkinWrites?: OfficeWriteLimiter;
  readonly webAppearance?: WebAppearance;
  /** #1629 r4-5: installed mods and a person's staged import. */
  readonly mods?: ModStore;
  /** M-5908: what the skills page reads. Default: this computer's own folders. */
  readonly skillInventory?: SkillInventory;
  /** #1629 r4-5: an instance's card text as shown (a person's fields over the agent's), for a mod's export. */
  modCardText?(name: string): { tagline?: string; bio?: string };
  /** A fleet.yaml instance (own key) or a ClassicBot room, now. */
  isKnownInstance?(name: string): boolean;
  startInstance(name: string, config: unknown, topicMode: boolean, kind?: "fleet-topic" | "classic", resumePaused?: boolean): Promise<void>;
  stopInstanceByPerson(name: string): Promise<{ backgroundWorkEnded: boolean }>;
  /** The fleet prompts open on the dashboard (web track C4); absent: none are offered. */
  projectWebPrompts?(viewer: WebPromptViewer): WebPrompt[];
  projectWebPrompt?(entry: NonceButtonEntry, viewer: WebPromptViewer, ending?: boolean): WebPrompt | undefined;
  /** #1386: everything waiting on the person, every world (the web is global). */
  needsYouItems?(): unknown[];
  /** #1389: the org chart's structure (fleet.yaml's teams, General, descriptions, thread links); absent: an empty chart. */
  orgChart?(): unknown;
  /** #1918: in-flight and recently finished cross-instance traffic, bounded (fleet-traffic.ts). */
  trafficSnapshot?(): { now: string; items: unknown[]; delegations?: unknown[] };
  /** #1218: an instance's Log steps, read on demand (null: no such instance; `{ enabled: false }`: the Log is off). */
  subagentRuns?(name: string): Promise<import("./subagent-service.js").SubagentAnswer>;
  logSteps?(name: string, q: import("./log-service.js").LogQuery): Promise<unknown>;
  /** #3731: the same read for a local fleet admin: includes ACP permission answer buttons (and thinking when `web.log_thinking`). */
  logStepsAsAdmin?(name: string, q: import("./log-service.js").LogQuery): Promise<unknown>;
  /** #3731: "Send now" and interjecting — taking a waiting message out of an ACP queue, checking how an interjection would go, handing one over. */
  sendQueuedNow?(instanceName: string, messageId: string, admin?: boolean): "added" | "interrupted" | "idle" | "held" | "held_unverified" | null;
  webSteerMode?(instanceName: string, meta?: Record<string, string>, admin?: boolean): "add" | "interrupt" | "native" | "idle" | "unsupported" | "held" | "held_unverified";
  sendWebSteer?(instanceName: string, payload: Record<string, unknown>, origin: HumanOrigin, originalBody: string, admin?: boolean): boolean;
  /** Whether the instance is bound to a restricted Classic room (non-admin steer is ignored and queued normally). */
  classicContactRestricted?(instanceName: string): boolean;
  /** #3731: a fleet admin's answer to an ACP instance's waiting permission request, named by its step id; an error text, or null when applied. */
  answerAcpPermission?(instance: string, stepId: string, decision: "allow" | "deny" | "cancel"): string | null;
  /** #1468: the prompt-cache expiry analysis for a window ("24h" | "7d" | "30d"); absent: not offered. */
  cacheReport?(window: string): Promise<unknown>;
  /** #2661: every instance's Office level (office-levels.ts), reused for a minute; null: web.office_levels is off. Absent: not offered. */
  officeLevels?(): Promise<Record<string, import("./office-levels.js").OfficeLevel> | null>;
  /** #2122: the usage report (Fleet → Usage); absent: not offered. */
  usageReport?(params: { range: import("./usage-report.js").UsageRange; group: import("./usage-report.js").UsageGroup }): Promise<unknown>;
  /** #1269: an instance's chat command from the web chat (web-commands.ts); absent: not offered. */
  webCommand?(input: { instance: string; command: string; args?: string; confirm?: string; action?: WebModelAction }, opts: { publicLink: boolean; gateway?: boolean; localAdmin?: boolean; person?: WebPerson; authority?: HumanAuthority; identity?: WebSessionIdentity; sessionHandle?: string; guest?: boolean }): Promise<{ status: number; body: unknown }>;
  /** #1939 S2b: "Authorize this browser" — the Confirm card in the account's DM; and what the app shows for this browser. */
  requestSessionAuthorization?(input: { session: SessionRecord | null; gateway: boolean; peer: WebPeer }): Promise<{ ok: true; expiresInMs: number } | { ok: false; refusal: string; retryAfterMs?: number }>;
  webSessionAuthorization?(input: { session: SessionRecord | null; gateway: boolean; peer: WebPeer }): { state: string; until?: number; expiresInMs?: number; reason?: string };
  /** Session-account recognition only, independent of verification and action authority. */
  webSessionIdentity?(session: SessionRecord): WebSessionIdentity | undefined;
  /** #1939 S1: authority for one request; absent means no web authority. */
  webAuthority?(input: { session: SessionRecord | null; gateway: boolean; peer: WebPeer; instance?: string }): WebAuthorityResult;
  /**
   * #1827: a web person — for the account a session is bound to (none: the operator) — as agents and chats see them.
   * Absent: everyone is "web-user", as before.
   */
  webPerson?(owner?: WebAccount): WebPerson;
  /** #1827: set (or, with null, clear) a person's own name; refused with a reason. */
  setWebPersonName?(owner: WebAccount | undefined, raw: unknown): { ok: true; person: WebPerson } | { ok: false; status: number; error: string };
  /** #1386: the web's Acknowledge of a delivery item; `principal` is "web:<session handle>" or "cli". */
  acknowledgeNeedsItem?(id: string, principal: string): { status: number; message: string };
  /** M-3632: Needs you → "Try again" on held Hub work. */
  ownerQuestionNeeds?(): unknown[];
  decideOwnerQuestion?(id: string, decision: "allow" | "decline", currentActor: () => import("./contact-auth-types.js").ContactPerson | null): boolean;
  closeHubHeld?(id: string, actor: import("./contact-auth-types.js").ContactPerson): Promise<{ status: number; code: string }>;
  /** M-4097 P3: save P2's rendered first-policy choice (`id` + level) for a verified administrator, re-read at the save. */
  saveHubPolicyChoice?(agent: string, id: string, level: 1 | 2 | 3, actor: () => import("./contact-auth-types.js").ContactPerson | null): Promise<{ status: number; code: string; text?: string }>;
  resolveClaudeSafeguard?(id: string, action: "models" | "switch" | "rewind", model: string,
    authorized: () => boolean): Promise<{ models?: { id: string; label?: string }[]; ok?: boolean; backup?: string } | null>;
  resolveClaudeSafeguardTrim?(
    id: string,
    action: "inspect-trim" | "trim" | "undo-trim",
    planId: string,
    actor: { person: string; epoch: string },
    authorized: () => boolean,
  ): Promise<{
    ok: boolean;
    code?: string;
    planId?: string;
    removeTurns?: number;
    laterTurns?: number;
    flaggedAt?: number;
    originalModel?: string;
    servedModel?: string;
    backupName?: string;
    undoId?: string;
    instance?: string;
  }>;
  retryHubHeld?(id: string): { status: number; code: string };
  /** alpha.2 (M-2300): agents' requests waiting for a web-only fleet's verified owner; null: not that owner. */
  webAgentProposals?(req: IncomingMessage): import("./settings-confirmation.js").SettingsPendingView[] | null;
  webDecideAgentProposal?(req: IncomingMessage, id: string, decision: "confirm" | "reject"): Promise<{ status: number; body: Record<string, unknown> }>;
  /** #3008: connections from outside — what Settings shows (the link's address only to this computer's admin here). */
  webOutsideStatus?(req: IncomingMessage): Record<string, unknown>;
  /** #3008: set up the authenticator (this computer's admin, here only): a new secret, shown once. Null: not them. */
  webOutsideBeginEnrollment?(req: IncomingMessage, code?: string): { secret: string; uri: string; expiresInMs: number } | { error: "code_required" | "wrong" | "paused" | "unavailable" | "not_here"; retryAfterMs?: number } | null;
  webOutsideConfirmEnrollment?(req: IncomingMessage, code: string): "ok" | "wrong" | "expired" | "unsaved" | "not_here" | "full";
  webOutsideRemove?(req: IncomingMessage, code?: string): "ok" | "unsaved" | "not_here" | { error: "code_required" | "wrong" | "paused" | "unavailable"; retryAfterMs?: number };
  webOutsideStrict?(req: IncomingMessage, on: boolean, code?: string): "ok" | "not_enrolled" | "not_here" | "unsaved" | { error: "code_required" | "wrong" | "paused" | "unavailable"; retryAfterMs?: number };
  webOutsideSwitch?(req: IncomingMessage, on: boolean): "ok" | "not_enrolled" | "not_here" | "not_allowed" | "unsaved";
  /** Refs #3061 (P2a): a web-only fleet's new-device approval — may this session approve (the verified owner), and the decision itself. */
  webDevicesStatus?(req: IncomingMessage): { webOnly: boolean; owner: boolean; authority?: boolean; devices?: WebDeviceRow[] };
  webDeviceLoginAct?(req: IncomingMessage, op: "lookup" | "approve" | "deny", code: string): { status: number; body: Record<string, unknown> };
  /** Refs #3061 (P2b): the owner ends another signed-in device (the settings list's button). */
  webDeviceSignOut?(req: IncomingMessage, handle: string): { status: number; body: Record<string, unknown> };
  /** S-120 (D2a): close the open public link now (Settings → 存取與安全 → 總覽). Only closes; the route checks who asks. */
  closePublicLinkFromWeb?(): Promise<{ status: number; body: Record<string, unknown> }>;
  /** The comment status (docs/design/task-board.md): how far the notices that carried comments got in the delivery outbox, by their keys. */
  taskWakeProgress?(keys: readonly string[]): Map<string, import("./delivery-outbox.js").NoticeProgress>;
  /** #2910 D2: a web-only fleet's Notices (web-notices.ts); null on a fleet whose General says them. */
  webNoticesFeed?(): { view(): { items: unknown[]; seen: number; unread: number }; markSeen(id: number): number; unread(): number } | null;
  /** Answer one of them, exactly as a click on its platform button would. */
  /** `text`: #2675 — the typed answer, for the one action the page shows a text box for. */
  hubPolicyAdminActor?(req: IncomingMessage, url: URL): import("./contact-auth-types.js").ContactPerson | null;
  webPromptNeedsPolicyActor?(instance: string, nonce: string): boolean;
  webPromptNeedsHuman?(instance: string, nonce: string): boolean;
  clickWebPrompt?(instance: string, nonce: string, action: string, text?: string, humanSession?: boolean, verifiedActor?: () => import("./contact-auth-types.js").ContactPerson | null, displayName?: string, readViewer?: () => WebPromptViewer | undefined): Promise<{ status: number; error?: string; reason?: PromptReason; completion?: WebPromptCompletion }>;
  /** #1266: a click on an agent reply's button. */
  clickWebReplyButton?(instance: string, id: string, index: number, voter?: { key: string; userId: string; name: string; guest?: true; authority?: HumanAuthority; identity?: WebSessionIdentity; sessionHandle?: string }): Promise<{ status: number; error?: string; options?: number[] }>;
  /** Interrupt the current reply and drop what was queued for it; false when the instance is not running. */
  cancelInstance?(name: string): boolean;
  restartSingleInstance(name: string, opts?: { explicit?: boolean }): Promise<void>;
  removeInstance(name: string, authorization: ExplicitInstanceRemoval, execution?: SettingsExecution): Promise<void>;
  /** delete_instance's removal: the agent, then its own topic (by default), with the platform's answer. */
  removeInstanceAndTopic?(name: string, authorization: ExplicitInstanceRemoval, opts: { deleteTopic: boolean; execution?: SettingsExecution }): Promise<TopicDeleteOutcome>;
  lastInboundUser: Map<string, string>;
  saveFleetConfig(): void;
  readonly lifecycle: { handleCreate(args: LifecycleCreateArgs, respond: (result: unknown, error?: string) => void, adapterId?: string, execution?: SettingsExecution, toolSetCaller?: string, originCaller?: string, deployedBy?: string, exact?: undefined, deploymentCreator?: undefined, subTopic?: undefined, firstGeneral?: boolean): Promise<void> };
  connectIpcToInstance(name: string): Promise<void>;
  /**
   * M-4320 (#5053): the Muse door's owner service with the calling token's
   * attribution baked in. Null when the owner control has not started.
   * The door route (POST /mcp/fleet) is its only caller.
   */
  /** M-4357: the token's own service (one per live token), so a retry reaches the send it repeats. */
  museDoorService?(tokenId: string, liveTokenIds: () => ReadonlySet<string>, via: { user: string; userId: string; source: string; authorityCurrent?: () => boolean }): Promise<import("./connect/protocol.js").OwnerAppService | null>;
  /** M-4320 (#5053): the bound owner is still an administrator of the token's own chat. */
  museDoorOwnerCurrent?(userId: string, adapterId: string): boolean;
  /** M-4349: the door's start_agent (FleetManager.museDoorStartAgent). */
  museDoorStartAgent?(tokenId: string, person: string, via: { user: string; userId: string; source: string }, args: unknown, current: () => boolean): Promise<unknown>;
  /** M-4320 (#5053): the fleet's actual General instance for the door's agent-less default. */
  museDoorDefaultAgent?(): string | null;
  /** Human-readable model string (aligned with /ctx). */
  modelDisplayForInstance?(name: string): string;
  modelObservationForInstance?(name: string): import("./claude-model-observation.js").ModelObservation | null;
  /** Full model resolution with source. */
  resolveInstanceModel?(name: string): { model: string; source: string; display: string };
  /** Configured effort for an instance (no live file from CLI). */
  resolveInstanceEffort?(name: string): { effort: string | null; source: "instance" | "fleet-default" | "unset" };
  /** Effort strategy for backend capability check. */
  effortStrategyFor?(name: string): "runtime" | "restart" | "unsupported";
  /** Settings → Runtime & model's effort choices: the levels `model` (null: the running one) takes, and the effort in force. */
  effortOptionsFor?(name: string, model?: string | null): { levels: string[]; effort: string | null; source: "instance" | "fleet-default" | "unset" };
  observedEffortFor?(name: string): string | null;
  readonly scheduler: {
    db: {
      listTasks(opts?: { assignee?: string; status?: string }): unknown[];
      createTask(params: { title: string; description?: string; priority?: string; assignee?: string; created_by: string }, by?: BoardActor): unknown;
      updateTask(id: string, params: Record<string, unknown>, by?: BoardActor): unknown;
      claimTask(id: string, assignee: string, by?: BoardActor): unknown;
      completeTask(id: string, result?: string, by?: BoardActor): unknown;
      /** The task board on the same table (scheduler/task-board.ts); absent in a hand-built context. */
      board?: TaskBoard;
    };
    list(target?: string): unknown[];
    create(params: unknown): unknown;
    /** #1724: the update MCP update_schedule makes (cron and at clear each other). */
    update?(id: string, params: Record<string, unknown>): unknown;
    /** #1426: a pending retry of a schedule's occurrence, for the row's "retrying". */
    getRetry?(id: string): unknown;
    delete(id: string): void;
  } | null;
}

/** Parse JSON body from request. */
async function parseBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return JSON.parse((await readBoundedWebBody(req, 512 * 1024)).toString("utf8"));
}

/** #2855: the guest accounts with a command in progress (one at a time each). */
const guestCommandsRunning = new Set<string>();

/** Send JSON response. */
function json(res: ServerResponse, status: number, data: unknown): void {
  jsonText(res, status, JSON.stringify(data));
}

/** A JSON answer already serialized (a body kept for reuse). */
function jsonText(res: ServerResponse, status: number, body: string): void {
  res.setHeader("Content-Type", "application/json");
  res.writeHead(status);
  res.end(body);
}

/**
 * #2296: the last dashboard board read, serialized, per board: its key (revision, done=all, minute) and body. One per
 * board (the newest revision replaces the previous), so it holds one board's JSON at most.
 */
const boardBodies = new WeakMap<object, { key: string; body: string }>();
/** #2316 review: the same for who works on what (GET /ui/tasks/work), per (revision, names asked for). */
const workBodies = new WeakMap<object, { key: string; body: string }>();

/**
 * The catalog Web Settings lists for a backend and instance (and credential profile): the fleet's shaped cache
 * (web-model-groups.ts), else — a hand-built context — the plain list, shaped the same way.
 */
function webCatalog(ctx: WebApiContext, backend: string, instance: string | null, profile: string | null, plain?: Array<{ id: string; label: string; description?: string }>): Array<{ id: string; label: string; description?: string }> {
  if (ctx.modelCatalogForWeb) return profile !== null ? ctx.modelCatalogForWeb(backend, instance, { profile }) : ctx.modelCatalogForWeb(backend, instance);
  const flat = plain ?? (profile !== null ? ctx.modelCatalogFor?.(backend, instance, { profile }) : ctx.modelCatalogFor?.(backend, instance)) ?? [];
  return shapeWebModelCatalog(backend, flat);
}

/** GET /ui/models' answer: the cached catalog of this instance/account, else the CLI's own cache, else (claude) the documented ids. */
function answerModelCatalog(res: ServerResponse, ctx: WebApiContext, backend: string, instance: string | null, profile: string | null, canAnswer: () => boolean): void {
  const models = webCatalog(ctx, backend, instance, profile);
  // claude with no account list — with or without a credential profile — is answered with the documentation's ids.
  const answerCatalog = (): void => {
    if (backend === "claude-code" && !models.length) json(res, 200, { backend, models: documentedClaudeCatalog(ctx), source: "official-catalog" });
    else json(res, 200, { backend, models });
  };
  // The existing catalog belongs to this instance/account and always wins.
  if (models.length || !ctx.cliModelCatalogFor || profile !== null) { answerCatalog(); return; }
  void (async () => {
    const cliModels = await ctx.cliModelCatalogFor?.(backend, instance) ?? [];
    if (!canAnswer()) return;
    const shaped = shapeWebModelCatalog(backend, cliModels);
    if (shaped.length) json(res, 200, { backend, models: shaped, source: "cli-cache" });
    else answerCatalog();
  })().catch(() => {
    if (canAnswer()) json(res, 503, { error: "CLI model cache unavailable" });
  });
}

/** claude's fallback when no account list is readable: the documentation's `claude-*` ids for the host's CLI version, unverified. */
function documentedClaudeCatalog(ctx: WebApiContext) {
  const version = ctx.backendAvailabilityRows?.().find(row => row.backend === "claude-code")?.version;
  return shapeDocumentedClaudeModels(claudeDocumentedModels(version));
}

/**
 * #1630 (#1635 review): an answer that waited on something (a list, a download) is sent only if the request is still
 * allowed — the session not revoked meanwhile, a public link's exposure still current. Otherwise 401, and nothing.
 */
function stillAuthorized(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext): boolean {
  if (!permitWebContinuation(req, res, ctx)) return false;
  if (isWebRequestAuthorized(req, url, ctx.webToken, ctx.webSessions, { touch: false })) return true;
  json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE });
  return false;
}

/**
 * #2308: the app icon. GET: its state, for the settings card (a signed-in person's session). PUT (one PNG, at most
 * 5 MiB) and DELETE (back to the bundled icon): a signed-in admin's session only — never the CLI's token, a read-only
 * session or a guest (M-3278: the public link's admin session may); checked again once the body has arrived.
 */
/** An app icon refusal as the page reads it: its code, the English detail and, when named, the detail's key (#2390). */
function appIconRefusal(r: { error: string; detail?: string; detail_key?: string; detail_args?: Array<string | number> }): Record<string, unknown> {
  return { error: r.error, ...(r.detail ? { detail: r.detail } : {}), ...(r.detail_key ? { detail_key: r.detail_key } : {}), ...(r.detail_args ? { detail_args: r.detail_args } : {}) };
}
function handleAppIcon(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, method: string): boolean {
  const store = ctx.appIcon;
  if (!store) { json(res, 404, { error: "app_icon_not_kept", detail: "The app icon is not kept on this fleet" }); return true; }
  const reading = method === "GET" || method === "HEAD";
  if (!reading && method !== "PUT" && method !== "DELETE") { res.setHeader("Allow", "GET, PUT, DELETE"); json(res, 405, { error: "method not allowed" }); return true; }
  const who = (): { person: string } | { status: number; error: string } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401, error: WEB_TOKEN_INVALID_MESSAGE };
    if (verdict.via !== "session" || !verdict.session || verdict.session.tier === "guest") return { status: 403, error: "app_icon_needs_a_signed_in_person" };
    if (!reading && verdict.session.tier !== "admin") return { status: 403, error: "app_icon_admin_only" };
    return { person: webPersonKey(verdict.session.owner) };
  };
  const first = who();
  if ("status" in first) { json(res, first.status, { error: first.error }); return true; }
  const state = () => { const s = store.current(); return s ? { custom: true, version: s.version, updatedAt: s.updatedAt } : { custom: false, version: DEFAULT_ICON_VERSION, updatedAt: null }; };
  if (reading) { json(res, 200, state()); return true; }
  if (method === "DELETE") {
    const reset = store.reset();
    if (!reset.ok) { json(res, reset.status, appIconRefusal(reset)); return true; }
    json(res, 200, state());
    return true;
  }
  // Still allowed, still answering, the store still open: asked after each await (the body; the conversion).
  const again = (): string | null => {
    if (!permitWebContinuation(req, res, ctx)) return null;
    if (res.destroyed) return null;
    const now = who();
    if ("status" in now) { json(res, now.status, { error: now.error }); return null; }
    return now.person;
  };
  (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, APP_ICON_MAX_BYTES); } catch { json(res, 413, { error: "app_icon_too_large", detail: "at most 5 MiB", detail_key: "max_size", detail_args: [5] }); return; }
    if (!again()) return;
    // #2308 review: decoding and making the sizes is seconds of CPU at worst — a worker thread's, not the fleet loop's.
    const prepared = await store.prepare(bytes);
    if (!prepared.ok) { json(res, prepared.status, appIconRefusal(prepared)); return; }
    const person = again();
    if (!person) return;
    const saved = store.commit(prepared.prepared, person);
    if (!saved.ok) { json(res, saved.status, appIconRefusal(saved)); return; }
    json(res, 200, state());
  })().catch((err) => {
    ctx.logger.error({ err: (err as Error).message }, "App icon request failed");
    try { json(res, 500, { error: "app_icon_failed", detail: "App icon request failed" }); } catch { /* already answered */ }
  });
  return true;
}

/**
 * M-2738 (#3332): updating AgEnD from the web.
 *   GET  /ui/update        { admin, current, offer?, card?, checked_at?, check_failed?, progress?, schedule?, now } — an admin session; a
 *                          read-only session gets { admin: false, current } (its stale-tab reload line)
 *   POST /ui/update/check  look now (one a minute) → the GET's answer
 *   POST /ui/update/start  { confirm: "update-agend" } + Idempotency-Key → 202 { started } (the progress is the GET's)
 *   POST /ui/update/answer { action } + Idempotency-Key → 200 { card } (the one update offer)
 *   POST /ui/update/fixes    { fix: "linger" } + Idempotency-Key → 200 { preflight } (M-3770 1.6: a pre-flight fix button);
 *                            { fix: "service", confirm: "restart-as-service" } → 202 { restarting } (S-246), or 422 { reason }
 *   GET  /ui/update/log    { text, error } — the updater's own words, for the failure's "full log"
 *   GET  /ui/update/go-back?attempt=<id>  { attemptId, from, committedAt, changed } — S-327: what Go back sets aside, for
 *                          its confirmation (only the entry offered now; 409 { error } otherwise)
 *   POST /ui/update/go-back { confirm: "go-back-agend", attemptId, setAside } + Idempotency-Key → 202 { started } (S-327;
 *                          the progress is the GET's; 409 go_back_changed when more would be set aside than was shown). The GET /ui/update answer carries `goBack` (WebGoBackView) for an admin.
 * Signed-in sessions only (never the CLI's token or a guest; M-3278: the public link's sessions too, as locally); an
 * admin's for all but the version. Asked again once a body is in.
 */
/** S-327: Go back's confirmation literal, and an update attempt's id (update-journal newAttemptId). */
const GO_BACK_CONFIRM = "go-back-agend";
const GO_BACK_ATTEMPT = /^\d{8}T\d{6}Z-[a-f0-9]{8}$/;

function handleWebUpdate(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const host = ctx.webUpdate;
  if (!host) { json(res, 404, { error: "not found" }); return true; }
  const routes: Record<string, string> = { "/ui/update": "GET", "/ui/update/check": "POST", "/ui/update/start": "POST", "/ui/update/answer": "POST", "/ui/update/fixes": "POST", "/ui/update/log": "GET", "/ui/update/go-back": "GET,POST" };
  if (!Object.hasOwn(routes, path)) { json(res, 404, { error: "not found" }); return true; }
  if (!routes[path]!.split(",").includes(method)) { res.setHeader("Allow", routes[path]!.replace(",", ", ")); json(res, 405, { error: "method not allowed" }); return true; }
  res.setHeader("Cache-Control", "no-store");
  const who = (): { admin: boolean; person: string; label: string } | { status: number; error: string } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401, error: WEB_TOKEN_INVALID_MESSAGE };
    if (verdict.via !== "session" || !verdict.session || verdict.session.tier === "guest") return { status: 403, error: "update_needs_a_signed_in_person" };
    const owner = verdict.session.owner;
    return { admin: verdict.session.tier === "admin", person: owner ? webPersonKey(owner) : "admin-session", label: owner ? (ctx.webPerson?.(owner)?.name ?? "") : "" };
  };
  const view = (admin: boolean) => {
    const st = host.updateState();
    // S-329: everyone's reload line says "went back", not "updated", after a Go back; only admins see how one failed.
    const gb = host.goBackResult?.() ?? null;
    if (!admin) return { admin: false, current: st.current, ...(gb?.outcome === "went-back" ? { goBackResult: { outcome: gb.outcome, version: gb.version, startedAt: gb.startedAt } } : {}) };
    const progress = host.updateProgress();
    return { admin: true, current: st.current, offer: st.offer, hubRecommendation: st.hubRecommendation ?? null, checked_at: st.checkedAt, check_failed: st.checkFailed, preflight: st.preflight ?? null, progress, card: host.card?.() ?? null,
      schedule: host.schedulePlan?.() ?? null, goBack: host.goBackOffer?.() ?? null, goBackResult: gb, now: Date.now() };
  };
  const first = who();
  if ("status" in first) { json(res, first.status, { error: first.error }); return true; }
  if (path === "/ui/update") { json(res, 200, view(first.admin)); return true; }
  if (!first.admin) { json(res, 403, { error: "update_needs_an_admin_session" }); return true; }
  if (path === "/ui/update/log") { const l = host.updateLog(); json(res, 200, { text: l.text, error: l.error }); return true; }
  // S-327: what Go back sets aside — read when its confirmation opens (an admin's, as everything but the version).
  if (path === "/ui/update/go-back" && method === "GET") {
    if (!host.goBackChanges) { json(res, 404, { error: "unavailable" }); return true; }
    const attempt = url.searchParams.get("attempt") ?? "";
    if (!GO_BACK_ATTEMPT.test(attempt)) { json(res, 400, { error: "attempt must be an update's id" }); return true; }
    const c = host.goBackChanges(attempt);
    json(res, c.ok ? 200 : c.status, c.ok ? { attemptId: c.attemptId, from: c.from, committedAt: c.committedAt, changed: c.changed } : { error: c.error });
    return true;
  }
  (async () => {
    let body: Record<string, unknown> = {};
    try { body = await parseBody(req); } catch { if (path === "/ui/update/start" || path === "/ui/update/answer" || path === "/ui/update/fixes" || path === "/ui/update/go-back") { json(res, 400, { error: "Invalid JSON" }); return; } }
    if (!permitWebContinuation(req, res, ctx) || res.destroyed) return;
    const now = who();
    if ("status" in now) { json(res, now.status, { error: now.error }); return; }
    if (!now.admin) { json(res, 403, { error: "update_needs_an_admin_session" }); return; }
    // Prism #3505 P2-3: the session that asked, still current and still an admin's, right up to an immediate launch.
    const stillAllowed = (): boolean => { const v = who(); return !("status" in v) && v.admin && v.person === now.person; };
    if (path === "/ui/update/check") {
      const checkStartedAt = Date.now();
      const r = await host.checkUpdateNow(body?.loginPath === true ? stillAllowed : undefined);
      if (!r.ok) { json(res, r.status, { error: r.error }); return; }
      json(res, 200, { ...view(true), checkStartedAt });
      return;
    }
    if (path === "/ui/update/answer") {
      if (!host.answerUpdate) { json(res, 404, { error: "unavailable" }); return; }
      const header = req.headers["idempotency-key"];
      const key = typeof header === "string" ? header : "";
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) { json(res, 400, { error: "Idempotency-Key required (8-128 chars of [A-Za-z0-9_.:-])" }); return; }
      const answered = await host.answerUpdate(key, updateAnswerLabel(now.label), body, stillAllowed);
      json(res, answered.status, answered.ok ? { card: answered.card } : answered.body);
      return;
    }
    if (path === "/ui/update/fixes") {
      if (!host.fixUpdate) { json(res, 404, { error: "unavailable" }); return; }
      const header = req.headers["idempotency-key"];
      const key = typeof header === "string" ? header : "";
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) { json(res, 400, { error: "Idempotency-Key required (8-128 chars of [A-Za-z0-9_.:-])" }); return; }
      if (!isUpdateFix(body.fix)) { json(res, 400, { error: "fix must be one of: linger, service" }); return; }
      // S-246: every Agent stops briefly — only once the page has asked.
      if (body.fix === "service" && body.confirm !== SERVICE_FIX_CONFIRM) { json(res, 400, { error: `confirm must be "${SERVICE_FIX_CONFIRM}"` }); return; }
      const fixed = await host.fixUpdate(key, now.person, body.fix, stillAllowed);
      json(res, fixed.status, fixed.body);
      return;
    }
    if (path === "/ui/update/go-back") {
      if (!host.startGoBack) { json(res, 404, { error: "unavailable" }); return; }
      const header = req.headers["idempotency-key"];
      const key = typeof header === "string" ? header : "";
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) { json(res, 400, { error: "Idempotency-Key required (8-128 chars of [A-Za-z0-9_.:-])" }); return; }
      // A literal, never a boolean (as Update's): a replayed `true` never means "go back".
      if (body.confirm !== GO_BACK_CONFIRM) { json(res, 400, { error: `confirm must be the literal "${GO_BACK_CONFIRM}"` }); return; }
      if (typeof body.attemptId !== "string" || !GO_BACK_ATTEMPT.test(body.attemptId)) { json(res, 400, { error: "attemptId must be an update's id" }); return; }
      // Prism #4896 P2-1: the set-aside items the confirmation showed — the start refuses anything beyond them.
      const setAside = body.setAside;
      // Fable #4896 P3 (Prism r3: in UTF-8 bytes): bounded well under one environment string's limit (MAX_ARG_STRLEN, 128 KiB) — it reaches the updater there.
      if (!Array.isArray(setAside) || setAside.length > 1000 || Buffer.byteLength(JSON.stringify(setAside), "utf8") > 65_536 || !setAside.every((x: unknown) => typeof x === "string" && x.length > 0 && x.length <= 255 && !x.includes("/"))) {
        json(res, 400, { error: "setAside must list the items the confirmation showed" }); return;
      }
      const r = await host.startGoBack(key, now.person, stillAllowed, body.attemptId, setAside as string[]);
      if (!r.ok) { json(res, r.status, { error: r.error }); return; }
      ctx.logger.info({ person: now.person }, "web: go back started");
      json(res, 202, { started: true });
      return;
    }
    const header = req.headers["idempotency-key"];
    const key = typeof header === "string" ? header : "";
    if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) { json(res, 400, { error: "Idempotency-Key required (8-128 chars of [A-Za-z0-9_.:-])" }); return; }
    // A literal, not a boolean: a stray `true` in a replayed body never means "update AgEnD".
    if (body.confirm !== "update-agend") { json(res, 400, { error: 'confirm must be the literal "update-agend"' }); return; }
    // M-3140: `recommended` — the Hub's advice this page showed ({ version, revision }); the server re-reads its own.
    const rec = body.recommended as { version?: unknown; revision?: unknown } | undefined;
    if (rec !== undefined && (typeof rec !== "object" || rec === null || typeof rec.version !== "string" || rec.version.length > 128
      || typeof rec.revision !== "number" || !Number.isSafeInteger(rec.revision) || rec.revision < 1)) { json(res, 400, { error: "recommended must be { version, revision }" }); return; }
    const requestId = body.hubRequestId;
    if (requestId !== undefined && (rec !== undefined || typeof requestId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(requestId))) {
      json(res, 400, { error: "hubRequestId must name one request, without recommended" }); return;
    }
    if (requestId !== undefined && !host.startHubRequestedUpdate) { json(res, 404, { error: "unavailable" }); return; }
    const r = requestId !== undefined ? await host.startHubRequestedUpdate!(key, now.person, stillAllowed, requestId as string)
      : await host.startWebUpdate(key, now.person, stillAllowed, rec ? { version: rec.version as string, revision: rec.revision as number } : undefined);
    if (!r.ok) { json(res, r.status, { error: r.error }); return; }
    ctx.logger.info({ person: now.person }, "web: update started");
    json(res, 202, { started: true });
  })().catch((err) => {
    ctx.logger.error({ err: (err as Error).message }, "Web update request failed");
    try { json(res, 500, { error: "update_request_failed" }); } catch { /* already answered */ }
  });
  return true;
}

/**
 * #2636: Office share links — GET /ui/office-share (the open ones, and whether this fleet offers them), POST { office,
 * minutes?, text?, theme? } (a new one; #2715 theme "auto" | "light" | "dark"; answers its URL once its tunnel is up, or why not), DELETE /ui/office-share/<id|all>.
 * An admin session only — on the dashboard reached directly, or (the user, #2636 follow-up) a fleet admin signed in over
 * the /web public link: the same check either way. Never the CLI token, a read-only session or a guest. The share's own
 * tunnel and gateway stay apart from /web's. The person is asked again once the body is in.
 */
function handleOfficeShare(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const service = ctx.officeShares;
  if (!service) { json(res, 404, { error: "Office share links are not kept on this fleet" }); return true; }
  const one = /^\/ui\/office-share\/([0-9a-f]{8}|all)$/.exec(path);
  const known = (method === "GET" && path === "/ui/office-share") || (method === "POST" && path === "/ui/office-share") || (method === "DELETE" && !!one);
  if (!known) { json(res, 404, { error: "not found" }); return true; }
  const who = (): { person: string; name: string } | { status: number } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401 };
    if (verdict.via !== "session" || verdict.session?.tier !== "admin") return { status: 403 };
    const owner = verdict.session.owner;
    return { person: owner ? webPersonKey(owner) : "admin-session", name: owner ? ctx.webPerson?.(owner)?.name ?? owner.userId : "admin" };
  };
  const refuse = (status: number) => json(res, status, { error: status === 401 ? WEB_TOKEN_INVALID_MESSAGE : "office_share_needs_an_admin_session" });
  const first = who();
  if ("status" in first) { refuse(first.status); return true; }
  res.setHeader("Cache-Control", "no-store");
  if (method === "GET") {
    // Each with its office's name as it is now (Settings' card has no office list of its own).
    const names = new Map((ctx.officeStore?.list().offices ?? []).map(o => [o.id, o.name]));
    json(res, 200, { enabled: service.enabled(), shares: service.list().map(s => ({ ...s, ...(names.has(s.office) ? { office_name: names.get(s.office) } : {}) })) });
    return true;
  }
  if (method === "DELETE") {
    const id = one![1]!;
    const before = id === "all" ? null : service.list().find(s => s.id === id) ?? null;
    const n = service.revoke(id);
    if (n) ctx.officeShareNotice?.("revoked", first.name, before, n);
    json(res, n ? 200 : 404, n ? { revoked: n } : { error: "not_found" });
    return true;
  }
  (async () => {
    let body: Record<string, unknown>;
    try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who();
    if ("status" in now) { refuse(now.status); return; }
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.office !== "string"
      || (body.minutes !== undefined && typeof body.minutes !== "number") || (body.text !== undefined && typeof body.text !== "boolean")
      || (body.theme !== undefined && typeof body.theme !== "string")) {
      json(res, 400, { error: "office (string), minutes? (number), text? (boolean), theme? (auto, light or dark)" });
      return;
    }
    const made = await service.create({ office: body.office, owner: now.person, ...(typeof body.minutes === "number" ? { minutes: body.minutes } : {}),
      ...(typeof body.text === "boolean" ? { text: body.text } : {}), ...(typeof body.theme === "string" ? { theme: body.theme } : {}) });
    if (!made.ok) {
      const status = made.error === "disabled" ? 404 : made.error === "tunnel" ? 503 : made.error === "too_many" ? 409 : 400;
      json(res, status, { error: made.error, ...(made.reason ? { reason: made.reason } : {}) });
      return;
    }
    ctx.officeShareNotice?.("created", now.name, made.share, 1);
    json(res, 200, { share: made.share, url: made.url });
  })().catch(err => {
    ctx.logger.error({ err: (err as Error).message }, "Office share failed");
    try { json(res, 500, { error: "Office share failed" }); } catch { /* already answered */ }
  });
  return true;
}

/** M-5822: per-service tracker of in-flight and unclaimed-ready page-share creations (memory only). */
const pageShareJobsByService = new WeakMap<object, PageShareJobTracker>();
function pageShareJobsFor(service: object): PageShareJobTracker {
  let tracker = pageShareJobsByService.get(service);
  if (!tracker) { tracker = new PageShareJobTracker(); pageShareJobsByService.set(service, tracker); }
  return tracker;
}
/** How long an async POST /ui/page-share waits for an already-warm tunnel before returning 202 { pending, jobId }. */
const PAGE_SHARE_ASYNC_QUICK_MS = 50;

function answerPageShareJob(
  res: ServerResponse,
  job: PageShareJob,
  jobs: PageShareJobTracker,
  service: NonNullable<WebApiContext["officeShares"]>,
  stillAllowed: () => boolean,
  clientGone = false,
): void {
  // Never consume the one-time URL if the client connection already went away: the same session can still pick it up.
  if (clientGone || res.closed || res.destroyed || res.writableEnded || !res.socket || res.socket.destroyed || !res.socket.writable) return;
  if (job.status === "pending") {
    json(res, 202, { pending: true, jobId: job.id });
    return;
  }
  if (job.status === "failed") {
    jobs.delete(job.id);
    json(res, job.httpStatus ?? 500, job.errorBody ?? { error: "Page share failed" });
    return;
  }
  if (!service.pagesEnabled?.()) {
    jobs.delete(job.id);
    json(res, 404, { error: "disabled" });
    return;
  }
  if (!stillAllowed()) {
    jobs.delete(job.id);
    json(res, 403, { error: "not_allowed" });
    return;
  }
  const live = service.listPages?.().find(s => s.id === job.share?.id) ?? null;
  if (!live) {
    jobs.delete(job.id);
    json(res, 404, { error: "not_found" });
    return;
  }
  if (!job.claimed && job.url) {
    const shareUrl = job.url;
    job.url = undefined;
    job.claimed = true;
    json(res, 200, { share: live, url: shareUrl });
    return;
  }
  json(res, 200, { share: live, alreadyShared: true });
}

/**
 * #2911 item 8: page share links — GET /ui/page-share (the open ones, and whether this fleet offers them), POST
 * { instance, boot, id, fence | att, minutes? } (a new one: the server reads the HTML itself — the n-th complete ```html
 * fence of that agent message, or its .html attachment — and answers the URL once the tunnel is up; with header
 * X-Agend-Async: 1, answers 202 { pending: true, jobId } if startup takes more than a moment), GET /ui/page-share/job
 * (or /ui/page-share/job/<id>) to poll/pick up this session's pending or unclaimed share without creating a second one,
 * DELETE /ui/page-share/<id|all>. The same admin check as the Office share's (handleOfficeShare): an admin session,
 * directly or over the /web public link; never the CLI token, a read-only session or a guest. Asked again once the body is in.
 */
function handlePageShare(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const service = ctx.officeShares;
  if (!service?.createPage || !service.listPages || !service.revokePage || !service.pagesEnabled) { json(res, 404, { error: "Page share links are not kept on this fleet" }); return true; }
  const one = /^\/ui\/page-share\/([0-9a-f]{8}|all)$/.exec(path);
  const jobById = /^\/ui\/page-share\/job\/([0-9a-f]{32})$/.exec(path);
  const jobByBlock = method === "GET" && path === "/ui/page-share/job";
  const known = (method === "GET" && (path === "/ui/page-share" || jobByBlock || !!jobById))
    || (method === "POST" && path === "/ui/page-share")
    || (method === "DELETE" && !!one);
  if (!known) { json(res, 404, { error: "not found" }); return true; }
  const who = (): { person: string; name: string; sessionId: string } | { status: number } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401 };
    if (verdict.via !== "session" || verdict.session?.tier !== "admin") return { status: 403 };
    const owner = verdict.session.owner;
    return {
      person: owner ? webPersonKey(owner) : "admin-session",
      name: owner ? ctx.webPerson?.(owner)?.name ?? owner.userId : "admin",
      sessionId: verdict.session.idHash,
    };
  };
  const refuse = (status: number) => json(res, status, { error: status === 401 ? WEB_TOKEN_INVALID_MESSAGE : "page_share_needs_an_admin_session" });
  const first = who();
  if ("status" in first) { refuse(first.status); return true; }
  res.setHeader("Cache-Control", "no-store");
  const jobs = pageShareJobsFor(service);
  const stillSameSession = (caller: { person: string; sessionId: string }) => (): boolean => {
    const currentCaller = who();
    return !("status" in currentCaller) && currentCaller.person === caller.person && currentCaller.sessionId === caller.sessionId;
  };
  if (method === "GET" && jobById) {
    const job = jobs.findById(jobById[1]!, first.sessionId, first.person);
    if (!job) { json(res, 404, { error: "not_found" }); return true; }
    answerPageShareJob(res, job, jobs, service, stillSameSession(first));
    return true;
  }
  if (jobByBlock) {
    const instance = url.searchParams.get("instance") ?? "";
    const boot = url.searchParams.get("boot") ?? "";
    const idRaw = url.searchParams.get("id") ?? "";
    const fenceRaw = url.searchParams.get("fence");
    const attRaw = url.searchParams.get("att");
    const idNum = /^\d+$/.test(idRaw) ? Number(idRaw) : NaN;
    const fenceNum = fenceRaw !== null && /^\d+$/.test(fenceRaw) ? Number(fenceRaw) : NaN;
    if (!instance || !/^[0-9a-f]{1,32}$/.test(boot) || !Number.isSafeInteger(idNum) || idNum < 1
      || (fenceRaw === null) === (attRaw === null)
      || (fenceRaw !== null && (!Number.isInteger(fenceNum) || fenceNum < 0 || fenceNum > 999))
      || (attRaw !== null && !isFileId(attRaw))) {
      json(res, 400, { error: "instance, boot, id, and fence (number) or att (file id)" });
      return true;
    }
    const from = { boot, id: idNum, ...(fenceRaw !== null ? { fence: fenceNum } : { att: attRaw! }) };
    const blockKey = pageShareBlockKey(instance, from);
    const job = jobs.findForBlock(first.sessionId, first.person, blockKey);
    if (job) { answerPageShareJob(res, job, jobs, service, stillSameSession(first)); return true; }
    const live = service.listPages().find(s => pageShareBlockKey(s.instance, s.from) === blockKey);
    if (live) { json(res, 200, { share: live, alreadyShared: true }); return true; }
    json(res, 404, { error: "not_found" });
    return true;
  }
  // `cdn`: whether a share made now may load the preview's CDN libraries (the confirm dialog says so).
  if (method === "GET") { json(res, 200, { enabled: service.pagesEnabled(), cdn: service.pagesCdn?.() === true, shares: service.listPages() }); return true; }
  if (method === "DELETE") {
    // Its end is said in the instance's channel by the service's change listener (as an expiry is).
    const target = one![1]!;
    const n = service.revokePage(target).length;
    jobs.forgetShare(target);
    json(res, n ? 200 : 404, n ? { revoked: n } : { error: "not_found" });
    return true;
  }
  (async () => {
    let clientGone = false;
    res.once("close", () => { if (!res.writableFinished) clientGone = true; });
    let body: Record<string, unknown>;
    try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who();
    if ("status" in now) { refuse(now.status); return; }
    const fence = body?.fence, att = body?.att;
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.instance !== "string" || !body.instance
      || typeof body.boot !== "string" || !/^[0-9a-f]{1,32}$/.test(body.boot) || !Number.isSafeInteger(body.id) || (body.id as number) < 1
      || (fence === undefined) === (att === undefined)
      || (fence !== undefined && (!Number.isInteger(fence) || (fence as number) < 0 || (fence as number) > 999))
      || (att !== undefined && (typeof att !== "string" || !isFileId(att)))
      || (body.minutes !== undefined && typeof body.minutes !== "number")) {
      json(res, 400, { error: "instance, boot, id, and fence (number) or att (file id); minutes? (number)" });
      return;
    }
    if (!service.pagesEnabled!()) { json(res, 404, { error: "disabled" }); return; }
    const msg = ctx.webChatHistory?.find(body.instance, body.boot, body.id as number) ?? null;
    if (!msg || msg.instance !== body.instance) { json(res, 404, { error: "message_gone" }); return; }
    if (msg.role !== "agent") { json(res, 400, { error: "not_an_agent_page" }); return; }
    let html: string, name = "";
    if (fence !== undefined) {
      const f = htmlFences(msg.text)[fence as number];
      if (!f || !f.terminated) { json(res, 404, { error: "page_gone" }); return; }
      html = f.code;
    } else {
      const a = (msg.attachments ?? []).find((x): x is WebChatAttachment => !("gone" in x) && x.id === att);
      if (!a || a.kind === "photo" || !/\.html?$/i.test(a.name.trim())) { json(res, 404, { error: "page_gone" }); return; }
      const served = ctx.webFiles?.servedFile?.(a.id) ?? null;
      if (!served) { json(res, 404, { error: "page_gone" }); return; }
      if (served.size > PAGE_SHARE_LIMITS.maxBytes) { json(res, 413, { error: "too_large" }); return; }
      const read = ctx.webFiles?.read?.(a.id) ?? null;
      if (!read) { json(res, 404, { error: "page_gone" }); return; }
      html = read.bytes.toString("utf8");
      name = a.name;
    }
    const from = { boot: body.boot, id: body.id as number, ...(fence !== undefined ? { fence: fence as number } : { att: att as string }) };
    const blockKey = pageShareBlockKey(body.instance, from);
    const wantAsync = String(req.headers["x-agend-async"] ?? "") === "1";
    // The caller is asked again once the tunnel is up (#2917 review P2): the same admin, the session still live.
    const stillAllowed = stillSameSession(now);
    // M-5822: never start a duplicate share if this session already has one pending/unclaimed, or the block is already live.
    let job = jobs.findForBlock(now.sessionId, now.person, blockKey);
    if (job && job.status === "ready" && !service.listPages!().some(s => s.id === job!.share?.id)) {
      jobs.delete(job.id);
      job = null;
    }
    if (!job) {
      const live = service.listPages!().find(s => pageShareBlockKey(s.instance, s.from) === blockKey);
      if (live) { json(res, 200, { share: live, alreadyShared: true }); return; }
      const instanceName = body.instance;
      const minutes = typeof body.minutes === "number" ? body.minutes : undefined;
      job = jobs.start({ sessionId: now.sessionId, owner: now.person, blockKey }, async () => {
        try {
          const made = await service.createPage!({
            html, instance: instanceName, title: htmlTitle(html) || name, owner: now.person, from, stillAllowed,
            ...(minutes !== undefined ? { minutes } : {}),
          });
          if (!made.ok) {
            const status = made.error === "disabled" ? 404 : made.error === "tunnel" ? 503 : made.error === "too_many" ? 409 : made.error === "too_large" ? 413 : made.error === "not_allowed" ? 403 : 400;
            return { ok: false, httpStatus: status, errorBody: { error: made.error, ...(made.reason ? { reason: made.reason } : {}) } };
          }
          ctx.pageShareNotice?.(now.name, made.share);
          return { ok: true, share: made.share, url: made.url };
        } catch (err) {
          ctx.logger.error({ err: (err as Error).message }, "Page share failed");
          return { ok: false, httpStatus: 500, errorBody: { error: "Page share failed" } };
        }
      });
    }
    if (wantAsync) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        job.promise,
        new Promise<void>(resolve => { timer = setTimeout(resolve, PAGE_SHARE_ASYNC_QUICK_MS); timer.unref?.(); }),
      ]);
      if (timer) clearTimeout(timer);
      answerPageShareJob(res, job, jobs, service, stillAllowed, clientGone);
      return;
    }
    await job.promise;
    answerPageShareJob(res, job, jobs, service, stillAllowed, clientGone);
  })().catch(err => {
    ctx.logger.error({ err: (err as Error).message }, "Page share failed");
    try { json(res, 500, { error: "Page share failed" }); } catch { /* already answered */ }
  });
  return true;
}

/**
 * #2716/#3679: an Office-wide setting kept in web-offices.json beside the offices (PUT { <key>: value }): who may save
 * the offices may set it — an admin session (over the public link too, M-3278), never the CLI token; asked again once the body is in;
 * counted with the offices' saves (OfficeWriteLimiter); every page hears `offices` and reads again.
 */
function officeSettingPut(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, o: {
  key: string; invalid: string; shape: string; failed: string;
  apply(store: OfficeStore, value: unknown): { ok: true; rev: number; answer: Record<string, unknown> } | { ok: false; status: number; error: string; detail?: string };
}): boolean {
  const store = ctx.officeStore;
  if (!store) { json(res, 404, { error: "Offices are not kept on this fleet" }); return true; }
  const who = (): { person: string } | { status: number } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401 };
    return verdict.via === "session" && verdict.session?.tier === "admin" ? { person: verdict.session.owner ? webPersonKey(verdict.session.owner) : "admin-session" } : { status: 403 };
  };
  const refuse = (status: number) => json(res, status, { error: status === 401 ? WEB_TOKEN_INVALID_MESSAGE : "offices_need_an_admin_session" });
  const first = who();
  if ("status" in first) { refuse(first.status); return true; }
  (async () => {
    let body: Record<string, unknown>;
    try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who();
    if ("status" in now) { refuse(now.status); return; }
    if (!body || typeof body !== "object" || Array.isArray(body) || !(o.key in body) || Object.keys(body).some(k => k !== o.key)) {
      json(res, 400, { error: o.invalid, detail: o.shape });
      return;
    }
    const limiter = ctx.officeWrites, allowed = limiter ? limiter.check(now.person) : { ok: true as const };
    if (!allowed.ok) { res.setHeader("Retry-After", String(allowed.retry_after_s)); json(res, 429, { error: "offices_rate_limited", retry_after_s: allowed.retry_after_s }); return; }
    const r = o.apply(store, body[o.key]);
    if (!r.ok) { json(res, r.status, { error: r.error, ...(r.detail ? { detail: r.detail } : {}) }); return; }
    limiter?.record(now.person);
    ctx.emitSseEvent("offices", { rev: r.rev });
    json(res, 200, { rev: r.rev, ...r.answer });
  })().catch(err => {
    ctx.logger.error({ err: (err as Error).message }, o.failed);
    try { json(res, 500, { error: o.failed }); } catch { /* already answered */ }
  });
  return true;
}

/**
 * #4567: who a Test Room request is from — a signed-in admin web session, as the person its account is (webPersonKey)
 * and the session's admitted handle. Never a guest, never the CLI's header token, never anything the body says.
 */
function testRoomCaller(req: IncomingMessage, url: URL, ctx: WebApiContext): RoomCaller | { status: number; error: string } {
  const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  if (verdict.kind !== "allow") return { status: 401, error: WEB_TOKEN_INVALID_MESSAGE };
  if (verdict.via !== "session" || !verdict.session || verdict.session.tier !== "admin" || gatewayRequestContext(req)) return { status: 403, error: "test_room_person_only" };
  return { person: webPersonKey(verdict.session.owner), handle: verdict.session.handle };
}

/**
 * #4567: pack sets, kept with the skin packs (web-office-pack-sets.ts) and written through the same upload flow: read by
 * any signed-in admin session, written by one, at the skin packs' write rate. Checked at save against the packs as they
 * are; every use checks again.
 *   GET /ui/office-pack-sets → { sets: [{ id, name, members: [{pack, sha}], ok, problem? }] }
 *   POST /ui/office-pack-sets { id, name, members } → { set } | 400 { error, message }
 *   DELETE /ui/office-pack-sets/<id> → { ok }
 *   GET /ui/office-pack-sets/<id>/repin → { changed: [{ pack, name, from, to }], deleted: [pack] }
 *   POST /ui/office-pack-sets/<id>/repin { confirm: [{pack, sha}] } → { set, changed, deleted }
 *     | 409 { error: "confirm" | "nothing_to_repin", message, changed, deleted } | 400 { error, message } (checkPackSet)
 * "Use the current versions": a member whose pack was replaced is re-pinned only when the person confirmed exactly the
 * versions they were shown; a deleted member cannot be re-pinned and stays.
 */
function handlePackSets(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const sets = ctx.packSets;
  res.setHeader("Cache-Control", "private, no-store");
  if (!sets) { json(res, 404, { error: "pack_sets_not_kept" }); return true; }
  const caller = testRoomCaller(req, url, ctx);
  if ("status" in caller) { json(res, caller.status, { error: caller.error }); return true; }
  const one = /^\/ui\/office-pack-sets\/([A-Za-z0-9_-]{1,40})$/.exec(path);
  const repin = /^\/ui\/office-pack-sets\/([A-Za-z0-9_-]{1,40})\/repin$/.exec(path);
  if ((method === "GET" || method === "HEAD") && path === "/ui/office-pack-sets") { json(res, 200, { sets: sets.list() }); return true; }
  if ((method === "GET" || method === "HEAD") && repin) {
    const plan = sets.repinPlan(repin[1]!);
    if (!plan) json(res, 404, { error: "pack_set_unknown" }); else json(res, 200, plan);
    return true;
  }
  const limited = (): boolean => {
    const allowed = ctx.officeSkinWrites ? ctx.officeSkinWrites.check(caller.person) : { ok: true as const };
    if (allowed.ok) return false;
    res.setHeader("Retry-After", String(allowed.retry_after_s));
    json(res, 429, { error: "skins_rate_limited", retry_after_s: allowed.retry_after_s });
    return true;
  };
  if (method === "DELETE" && one) {
    if (limited()) return true;
    if (!sets.remove(one[1]!)) { json(res, 404, { error: "pack_set_unknown" }); return true; }
    ctx.officeSkinWrites?.record(caller.person);
    json(res, 200, { ok: true });
    return true;
  }
  if (method !== "POST" || (path !== "/ui/office-pack-sets" && !repin)) { json(res, 404, { error: "not found" }); return true; }
  (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, sets.writeBodyLimit()); } catch { json(res, 413, { error: "pack_set_too_large" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = testRoomCaller(req, url, ctx);
    if ("status" in now) { json(res, now.status, { error: now.error }); return; }
    let body: unknown;
    try { body = JSON.parse(bytes.toString("utf8")); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
    if (limited()) return;
    if (repin) {
      const confirm = body && typeof body === "object" && !Array.isArray(body) ? (body as { confirm?: unknown }).confirm : undefined;
      const r = sets.repin(repin[1]!, confirm);
      if (!r) { json(res, 404, { error: "pack_set_unknown" }); return; }
      if (!r.ok) {
        const conflict = r.error === "confirm" || r.error === "nothing_to_repin";
        json(res, conflict ? 409 : 400, { error: r.error, message: r.message, changed: r.changed ?? [], deleted: r.deleted ?? [] });
        return;
      }
      ctx.officeSkinWrites?.record(now.person);
      json(res, 200, { set: r.set, changed: r.changed, deleted: r.deleted });
      return;
    }
    const r = sets.put(body);
    if (!r.ok) { json(res, 400, { error: r.error, message: r.message }); return; }
    ctx.officeSkinWrites?.record(now.person);
    json(res, 200, { set: r.set });
  })().catch(err => {
    ctx.logger.error({ err: (err as Error).message }, "Saving a pack set failed");
    try { json(res, 500, { error: "Saving a pack set failed" }); } catch { /* already answered */ }
  });
  return true;
}

/**
 * #4567/#4657: the Test Room. Every route reads and writes the caller's own bucket and sessions only (test-room.ts
 * `mine`): nobody can list, open or poll another person's scene. The HTML goes out as JSON data; the page runs it only
 * in the preview listener's sandboxed /scene frame.
 *   GET /ui/scenes → { scenes, limits, packSets, agents, preview }
 *   GET /ui/scenes/<id> → scene & { html }; POST /ui/scenes { id?, name, html, manifest }; DELETE /ui/scenes/<id>
 *   PUT /ui/scenes/<id>/settings { actions?, signals?, packSet?, features? }; POST /ui/scenes/<id>/reset; GET /ui/scenes/<id>/asset?name=
 *   POST /ui/scene-sessions { scene, boot, members? } → { session, scene, saved } (members: the agents in the room, each
 *     one the person may bring in — the only agents the scene's signals, when on, are about)
 *   GET /ui/scene-sessions/<sid>/events?after=n → { events, next, roster? } | 410
 *   POST /ui/scene-sessions/<sid>/state { data } | /save { data } | /activity { agent, end } | /close
 */
function sceneOfficeMember(ctx: WebApiContext, member: SceneAssetMember) {
  const pack = ctx.officeSkins?.get(member.id);
  return pack && pack.sha === member.sha && Object.keys(pack.files).length === member.files.length &&
    member.files.every(name => Object.hasOwn(pack.files, name)) ? pack : null;
}

function sceneAssetSummary(ctx: WebApiContext, store: SceneStore, person: string, meta: SceneMeta) {
  const suite = ctx.sceneAssetSuites?.get(store, person, meta);
  if (suite === null) return null;
  if (!suite) return meta.packSet ? ctx.packSets?.sceneAssets(meta.packSet) ?? null : null;
  if (suite.catalog) {
    const shared = ctx.sceneAssetLibrary?.matches(person, meta.id, suite.shared);
    return { id: suite.shared.id, files: shared ? [...suite.byName.keys()] : [], missing: shared ? [] : [suite.shared.label] };
  }
  const members = new Set(suite.byName.values());
  const present = new Set([...members].filter(member => sceneOfficeMember(ctx, member)));
  return { id: suite.shared.id, files: present.has(suite.shared)
    ? [...suite.byName].flatMap(([name, member]) => present.has(member) ? [name] : []) : [],
    missing: [...members].filter(member => !present.has(member)).map(member => member.label) };
}

/** Private catalog imports use the existing signed-in person's scene ownership and CSRF gate. */
function handleSceneLibrary(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext,
  store: SceneStore, caller: RoomCaller, scene: string, version: RegExpExecArray | null, method: string): boolean {
  const library = ctx.sceneAssetLibrary;
  if (!library || store.meta(caller.person, scene)?.features?.assetCatalog !== true) {
    json(res, 404, { error: "scene_library_disabled" });
    return true;
  }
  try {
    if (method === "GET" && !version) {
      json(res, 200, { packs: library.list(caller.person, scene) }); return true;
    }
    if (method === "DELETE" && version) {
      const ok = library.remove(caller.person, scene, version[2]!, version[3]!);
      json(res, ok ? 200 : 404, ok ? { ok } : { error: "scene_asset_unknown" }); return true;
    }
  } catch {
    json(res, 503, { error: "scene_library_unavailable" }); return true;
  }
  if (method !== "POST" || version) { json(res, 404, { error: "not found" }); return true; }
  const release = library.acquireUpload();
  if (!release) { json(res, 429, { error: "scene_library_busy" }); return true; }
  void (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, SCENE_LIBRARY_WIRE_BYTES); }
    catch { json(res, 413, { error: "skin_too_large" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = testRoomCaller(req, url, ctx);
    if ("status" in now) { json(res, now.status, { error: now.error }); return; }
    const meta = store.meta(now.person, scene);
    if (now.person !== caller.person || now.handle !== caller.handle || !meta || meta.features?.assetCatalog !== true) {
      json(res, 404, { error: "scene_library_disabled" }); return;
    }
    let body: unknown;
    try { body = JSON.parse(bytes.toString("utf8")); }
    catch { json(res, 400, { error: "Invalid JSON" }); return; }
    const result = library.put(now.person, meta, body);
    if (!result.ok) json(res, result.status, { error: result.error, ...("detail" in result && result.detail ? { detail: result.detail } : {}) });
    else json(res, 200, result);
  })().catch(() => { if (!res.writableEnded) json(res, 503, { error: "scene_library_unavailable" }); }).finally(release);
  return true;
}

function handleTestRoom(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const room = ctx.testRoom, store = ctx.scenes;
  res.setHeader("Cache-Control", "private, no-store");
  if (!room || !store) { json(res, 404, { error: "test_room_not_kept" }); return true; }
  const first = testRoomCaller(req, url, ctx);
  if ("status" in first) { json(res, first.status, { error: first.error }); return true; }
  const SID = "([0-9a-f]{32})", SCENE = "([0-9a-f]{12})";
  const m = (re: string) => new RegExp(`^${re}$`).exec(path);
  const reading = method === "GET" || method === "HEAD";
  const library = m(`/ui/scenes/${SCENE}/asset-library`);
  const libraryVersion = m(`/ui/scenes/${SCENE}/asset-library/([A-Za-z0-9_-]{1,40})/([0-9a-f]{32})`);
  if (library || libraryVersion) return handleSceneLibrary(req, res, url, ctx, store, first, (library ?? libraryVersion)![1]!, libraryVersion, method);
  const agents = () => Object.keys(ctx.fleetConfig?.instances ?? {}).filter(n => ctx.testRoomAgentAllowed?.(n) === true)
    .map(name => { const d = ctx.fleetConfig?.instances[name]?.display_name; return { name, ...(typeof d === "string" && d ? { display_name: d } : {}) }; });
  if (reading) {
    if (path === "/ui/scenes") {
      json(res, 200, { scenes: store.list(first.person).map(sceneView), limits: SCENE_LIMITS, packSets: (ctx.packSets?.list() ?? []).map(s => ({ id: s.id, name: s.name, ok: s.ok })), agents: agents() });
      return true;
    }
    const one = m(`/ui/scenes/${SCENE}`);
    if (one) { const r = store.get(first.person, one[1]!); if (!r.ok) json(res, r.status, { error: r.error }); else json(res, 200, { ...sceneView(r.value), html: r.value.html }); return true; }
    const asset = m(`/ui/scenes/${SCENE}/asset`);
    if (asset) {
      const meta = store.meta(first.person, asset[1]!), name = url.searchParams.get("name") ?? "";
      if (!meta) { json(res, 404, { error: "scene_unknown" }); return true; }
      const optedIn = meta.features?.assetCatalog === true || meta.features?.multiPack === true;
      if (optedIn && url.searchParams.get("v") !== meta.sha256) {
        json(res, 409, { error: "scene_changed" }); return true;
      }
      if (!optedIn && (!meta.packSet || !ctx.packSets)) {
        json(res, 404, { error: "unavailable", message: "This scene draws from no pack set." }); return true;
      }
      if (!name || name.length > 200) { json(res, 404, { error: "unavailable", message: "Ask for a file by its exact name." }); return true; }
      const font = url.searchParams.get("kind") === "font";
      let bytes: Buffer | null = null;
      try {
        const suite = optedIn ? ctx.sceneAssetSuites?.get(store, first.person, meta) : undefined;
        if (suite) {
          const member = suite.byName.get(name);
          if (member && suite.catalog) bytes = ctx.sceneAssetLibrary?.[font ? "font" : "picture"](first.person, meta.id, member, name) ?? null;
          else if (member) {
            const pack = sceneOfficeMember(ctx, member);
            if (pack) bytes = font ? ctx.officeSkins?.font(member.id, name) ?? null : ctx.officeSkins?.picture(member.id, pack.files[name]!) ?? null;
          }
          if (!bytes) { json(res, 404, { error: "unavailable", ...(member ? { missing: member.label } : {}) }); return true; }
        } else if (suite !== null && meta.packSet && ctx.packSets) {
          const file = ctx.packSets.file(meta.packSet, name, font ? "font" : "picture");
          if (!file.ok) { json(res, 404, { error: file.error, message: file.message }); return true; }
          bytes = file.bytes;
        }
      } catch {
        json(res, 503, { error: "unavailable" }); return true;
      }
      if (!bytes) { json(res, 404, { error: "unavailable" }); return true; }
      res.setHeader("Content-Type", font ? "font/woff2" : skinPictureType(bytes));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.writeHead(200);
      res.end(method === "HEAD" ? undefined : bytes);
      return true;
    }
    const events = m(`/ui/scene-sessions/${SID}/events`);
    if (events) {
      const after = Math.max(0, Number(url.searchParams.get("after")) || 0);
      void room.poll(first, events[1]!, after).then(r => {
        if (res.writableEnded) return;
        if (!r) json(res, 410, { error: "session_ended" }); else json(res, 200, r);
      }).catch(() => { try { json(res, 500, { error: "poll failed" }); } catch { /* gone */ } });
      return true;
    }
    json(res, 404, { error: "not found" }); return true;
  }
  const one = m(`/ui/scenes/${SCENE}`);
  if (method === "DELETE" && one) {
    room.settingsChanged(first.person, one[1]!, false);   // its open copies lose their leases and activities first
    const r = store.remove(first.person, one[1]!);
    if (!r.ok) json(res, r.status, { error: r.error });
    else {
      try { ctx.sceneAssetLibrary?.removeScene(first.person, one[1]!); }
      catch { ctx.logger.error({}, "Could not remove the scene's private asset library."); }
      json(res, 200, { ok: true });
    }
    return true;
  }
  const settings = method === "PUT" ? m(`/ui/scenes/${SCENE}/settings`) : null;
  const reset = method === "POST" ? m(`/ui/scenes/${SCENE}/reset`) : null;
  const sessionWrite = method === "POST" ? m(`/ui/scene-sessions/${SID}/(state|activity|close|save|reply|event|dialogue)`) : null;
  const upload = method === "POST" && path === "/ui/scenes";
  const open = method === "POST" && path === "/ui/scene-sessions";
  if (!settings && !reset && !sessionWrite && !upload && !open) { json(res, 404, { error: "not found" }); return true; }
  (async () => {
    let bytes: Buffer;
    const saveWrite = sessionWrite?.[2] === "save";
    const bodyLimit = upload ? SCENE_LIMITS.htmlBytes * 2 + SCENE_LIMITS.manifestBytes + 64 * 1024 :
      saveWrite ? MAX_SCENE_SAVE_BYTES + 1024 :
      sessionWrite?.[2] === "state" || sessionWrite?.[2] === "reply" ? room.stateRequestLimit(first, sessionWrite[1]) : 32 * 1024;
    try { bytes = await readBoundedWebBody(req, bodyLimit); }
    catch { json(res, 413, { error: upload ? "scene_too_large" : saveWrite ? "scene_save_too_large" : "body_too_large" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = testRoomCaller(req, url, ctx);
    if ("status" in now) { json(res, now.status, { error: now.error }); return; }
    let body: Record<string, unknown> = {};
    if (bytes.length) {
      try { const parsed = JSON.parse(bytes.toString("utf8")) as unknown; body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}; }
      catch { json(res, 400, { error: "Invalid JSON" }); return; }
    }
    if (upload) {
      const r = store.put(now.person, body);
      if (!r.ok) { json(res, r.status, { error: r.error, ...(r.detail ? { detail: r.detail } : {}) }); return; }
      if (typeof body.id === "string") room.settingsChanged(now.person, r.value.id, false);   // a replaced scene: its open copies end
      json(res, 200, sceneView(r.value)); return;
    }
    if (settings) {
      if (body.packSet !== undefined && body.packSet !== null && !ctx.packSets?.get(String(body.packSet))) { json(res, 400, { error: "pack_set_unknown" }); return; }
      const r = store.setSettings(now.person, settings[1]!, { actions: body.actions, signals: body.signals, packSet: body.packSet, features: body.features, saveBytes: body.saveBytes, stateBytes: body.stateBytes });
      if (!r.ok) { json(res, r.status, { error: r.error }); return; }
      room.settingsChanged(now.person, r.value.id, r.value.actions);
      json(res, 200, sceneView(r.value)); return;
    }
    if (reset) { if (room.resetSaved(now, reset[1]!)) json(res, 200, { ok: true }); else json(res, 404, { error: "scene_unknown" }); return; }
    if (open) {
      const r = room.open(now, body.scene, body.boot, body.members);
      if (!r.ok) json(res, r.status, { error: r.error });
      else {
        const features = r.scene.features;
        let extra = {};
        if (features?.startupContext === true || features?.multiPack === true || features?.assetCatalog === true) {
          try { extra = { pack: sceneAssetSummary(ctx, store, now.person, r.scene) }; }
          catch { extra = { pack: null }; }
        }
        json(res, 200, { session: r.session, scene: r.scene, saved: r.saved, ...extra,
          ...(r.roster ? { roster: r.roster } : {}),
          ...(r.save !== undefined ? { save: r.save } : {}),
          ...(r.scene.features?.startupContext === true || r.scene.features?.memberUpdates === true ||
            r.scene.features?.talkOpenId === true || r.scene.features?.actionMessage === true || hasEnhancedDialogue(r.scene.features)
            ? { members: r.members } : {}) });
      }
      return;
    }
    const [, sid, what] = sessionWrite!;
    if (what === "close") { room.closeMine(now, sid); json(res, 200, { ok: true }); return; }
    if (what === "state") { const r = room.reportState(now, sid, body.data); if (!r) json(res, 410, { error: "session_ended" }); else json(res, 200, r); return; }
    if (what === "save") {
      const r = room.writeSave(now, sid, body.data);
      if (!r.ok) json(res, r.status, { error: r.error }); else json(res, 200, { ok: true });
      return;
    }
    if (what === "reply") {
      const ok = room.receiveActionReply(now, sid, body.request, body.reply);
      json(res, ok ? 200 : 409, { ok });
      return;
    }
    if (what === "dialogue") {
      const ok = room.canOpenDialogue(now, sid, body.agent, body.mode, body.character);
      json(res, ok ? 200 : 403, { ok });
      return;
    }
    if (what === "event") {
      const ok = room.sceneEvent(now, sid, body.id, body.event, body.period, body.value);
      json(res, ok ? 200 : 409, { ok });
      return;
    }
    const r = room.endActivity(now, sid, body.agent, body.end);
    if (!r) json(res, 400, { error: "activity" }); else json(res, 200, r);
  })().catch(err => {
    ctx.logger.error({ err: (err as Error).message }, "A Test Room request failed");
    try { json(res, 500, { error: "A Test Room request failed" }); } catch { /* already answered */ }
  });
  return true;
}

/**
 * #2513: the Office view's skin packs (web-office-skins.ts). The reads are the offices' (GET /ui/offices): whoever may
 * open the org chart, the public link too (its manifest lists them; a guest's routes do not): the list, a pack's
 * manifest (?v=<sha>: immutable, else no-store) and its pictures (by the sha of their bytes: immutable, image/png,
 * nosniff, sandboxed). The writes are PUT /ui/offices's: an admin session only — never the CLI token, never the public
 * link (absent from its manifest, and refused here too) — asked again once the body is in; rate limited per person.
 * Every page hears `office_skins` on the stream and reads the list again.
 */
function handleOfficeSkins(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const store = ctx.officeSkins;
  if (!store) { json(res, 404, { error: "Skin packs are not kept on this fleet" }); return true; }
  const one = /^\/ui\/office-skins\/([A-Za-z0-9_-]{1,40})$/.exec(path);
  const picture = /^\/ui\/office-skins\/([A-Za-z0-9_-]{1,40})\/img\/([0-9a-f]{32})\.png$/.exec(path);
  if (method === "GET" || method === "HEAD") {
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (path === "/ui/office-skins") { res.setHeader("Cache-Control", "private, no-store"); json(res, 200, store.list()); return true; }
    if (one) {
      const pack = store.get(one[1]!);
      if (!pack) { res.setHeader("Cache-Control", "private, no-store"); json(res, 404, { error: "skin_unknown" }); return true; }
      const v = url.searchParams.get("v");
      res.setHeader("Cache-Control", v === pack.sha ? "private, max-age=31536000, immutable" : "private, no-store");
      json(res, 200, pack);
      return true;
    }
    if (picture) {
      const bytes = store.picture(picture[1]!, picture[2]!);
      if (!bytes) { res.setHeader("Cache-Control", "private, no-store"); json(res, 404, { error: "No such image" }); return true; }
      res.setHeader("Content-Type", skinPictureType(bytes));
      // Keyed by the sha of its bytes: a picture at this URL never changes.
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.writeHead(200);
      res.end(method === "HEAD" ? undefined : bytes);
      return true;
    }
    json(res, 404, { error: "not found" });
    return true;
  }
  const upload = method === "POST" && path === "/ui/office-skins", removal = method === "DELETE" && !!one;
  if (!upload && !removal) { json(res, 404, { error: "not found" }); return true; }
  const who = (): { person: string } | { status: number } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401 };
    return verdict.via === "session" && verdict.session?.tier === "admin" ? { person: verdict.session.owner ? webPersonKey(verdict.session.owner) : "admin-session" } : { status: 403 };
  };
  const refuse = (status: number) => json(res, status, { error: status === 401 ? WEB_TOKEN_INVALID_MESSAGE : "skins_need_an_admin_session" });
  const first = who();
  if ("status" in first) { refuse(first.status); return true; }
  const limited = (person: string): boolean => {
    const allowed = ctx.officeSkinWrites ? ctx.officeSkinWrites.check(person) : { ok: true as const };
    if (allowed.ok) return false;
    res.setHeader("Retry-After", String(allowed.retry_after_s));
    json(res, 429, { error: "skins_rate_limited", retry_after_s: allowed.retry_after_s });
    return true;
  };
  const answer = (r: { ok: true; rev: string } | { ok: false; status: number; error: string; detail?: string }, body: () => unknown, person: string) => {
    if (!r.ok) { json(res, r.status, { error: r.error, ...(r.detail ? { detail: r.detail } : {}) }); return; }
    ctx.officeSkinWrites?.record(person);
    ctx.emitSseEvent("office_skins", { rev: r.rev });
    json(res, 200, body());
  };
  if (removal) {
    if (limited(first.person)) return true;
    const r = store.remove(one![1]!);
    answer(r, () => ({ rev: r.ok ? r.rev : "" }), first.person);
    return true;
  }
  (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, SKIN_WIRE_BYTES); } catch { json(res, 413, { error: "skin_too_large", detail: `at most ${Math.floor(SKIN_WIRE_BYTES / 1024 / 1024)} MiB a request` }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who();
    if ("status" in now) { refuse(now.status); return; }
    let body: unknown;
    try { body = JSON.parse(bytes.toString("utf8")); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
    if (limited(now.person)) return;
    const r = store.add(body, now.person);
    answer(r, () => (r.ok ? { rev: r.rev, pack: r.pack } : null), now.person);
  })().catch(err => {
    ctx.logger.error({ err: (err as Error).message }, "Uploading a skin pack failed");
    try { json(res, 500, { error: "Uploading a skin pack failed" }); } catch { /* already answered */ }
  });
  return true;
}

/**
 * #2692: the agents' skin-pack changes, for the Office page (Edit offices → Skin packs) — an admin session only, over
 * the public link too (M-3278), never the CLI token or a guest (as uploading a pack by hand). GET { approval, agents, pending, log };
 * POST { approval: "apply" | "approve" } sets the fleet's approval mode; POST /<id> { decision: "approve" | "reject" }
 * decides a pending change (judged again on a yes). Every change is `office_pack_changes` on the stream.
 */
function handleOfficePackChanges(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const tools = ctx.officePackTools;
  if (!tools) { json(res, 404, { error: "Pack changes are not kept on this fleet" }); return true; }
  const one = /^\/ui\/office-pack-changes\/([0-9a-f]{32})$/.exec(path);
  if (!(method === "GET" && path === "/ui/office-pack-changes") && !(method === "POST" && (path === "/ui/office-pack-changes" || one))) { json(res, 404, { error: "not found" }); return true; }
  const who = (): { person: string } | { status: number } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401 };
    return verdict.via === "session" && verdict.session?.tier === "admin" ? { person: verdict.session.owner ? webPersonKey(verdict.session.owner) : "admin-session" } : { status: 403 };
  };
  const refuse = (status: number) => json(res, status, { error: status === 401 ? WEB_TOKEN_INVALID_MESSAGE : "pack_changes_need_an_admin_session" });
  const first = who();
  if ("status" in first) { refuse(first.status); return true; }
  if (method === "GET") { res.setHeader("Cache-Control", "private, no-store"); json(res, 200, tools.changes()); return true; }
  (async () => {
    let body: Record<string, unknown>;
    try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who();
    if ("status" in now) { refuse(now.status); return; }
    if (!body || typeof body !== "object" || Array.isArray(body)) { json(res, 400, { error: "an object" }); return; }
    if (!one) {
      if (Object.keys(body).some(k => k !== "approval")) { json(res, 400, { error: "pack_changes_invalid", detail: "{ approval }" }); return; }
      const r = tools.setApproval(body.approval, now.person);
      if (!r.ok) { json(res, 400, { error: "pack_changes_invalid", detail: r.error }); return; }
      json(res, 200, tools.changes());
      return;
    }
    if (Object.keys(body).some(k => k !== "decision") || (body.decision !== "approve" && body.decision !== "reject")) { json(res, 400, { error: "pack_changes_invalid", detail: '{ decision: "approve" | "reject" }' }); return; }
    const r = tools.decide(one[1]!, body.decision, now.person);
    json(res, r.ok ? 200 : r.status, r.ok ? { text: r.text, ...(r.applied ? { applied: r.applied } : {}) } : { error: r.error, detail: r.text });
  })().catch(err => {
    ctx.logger.error({ err: (err as Error).message }, "A pack change failed");
    try { json(res, 500, { error: "A pack change failed" }); } catch { /* already answered */ }
  });
  return true;
}

/**
 * #1629 r4 §3: the owner-CSS routes (see their call site). `who()`, asked first and again after any body: the person a
 * signed-in human session is, or the status to answer.
 */
function handleOwnerCss(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const store = ctx.ownerCss;
  if (!store) { json(res, 404, { error: "Owner CSS is not kept on this fleet" }); return true; }
  const reading = method === "GET" || method === "HEAD";
  const who = (): { person: string } | { status: number; error: string } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401, error: WEB_TOKEN_INVALID_MESSAGE };
    if (verdict.via !== "session" || !verdict.session) return { status: 403, error: "owner_css_needs_a_signed_in_person" };
    if (!reading && verdict.session.tier !== "admin") return { status: 403, error: "owner_css_read_only" };
    return { person: webPersonKey(verdict.session.owner) };
  };
  const first = who();
  if ("status" in first) { json(res, first.status, { error: first.error }); return true; }
  const again = (): string | null => {
    if (!permitWebContinuation(req, res, ctx)) return null;
    const now = who();
    if ("status" in now) { json(res, now.status, { error: now.error }); return null; }
    if (now.person !== first.person) { json(res, 409, { error: "owner_css_person_changed" }); return null; }
    return now.person;
  };
  const announce = () => statusChanged(ctx);   // their other devices see the new prefs rev
  const fail = (err: unknown) => {
    ctx.logger.error({ err: (err as Error).message }, "Owner CSS request failed");
    try { json(res, 500, { error: "Owner CSS request failed" }); } catch { /* already answered */ }
  };

  if (path === "/ui/owner-css.css" && method === "GET") {
    const v = url.searchParams.get("v");
    const sha = v ?? store.state(first.person).active;
    const text = sha ? store.served(first.person, sha) : null;
    if (text === null) { json(res, 404, { error: "no owner CSS" }); return true; }
    res.writeHead(200, {
      "Content-Type": "text/css; charset=utf-8", "X-Content-Type-Options": "nosniff",
      // Keyed by its sha (?v): a version's text never changes. Without ?v it is whatever is in force now.
      "Cache-Control": v ? "private, max-age=31536000, immutable" : "private, no-store",
    });
    res.end(text);
    return true;
  }
  const assetPath = /^\/ui\/owner-css\/asset\/([0-9a-f]{32})$/.exec(path);
  if (assetPath && method === "GET") {
    const asset = store.asset(first.person, assetPath[1]!);
    if (!asset) { json(res, 404, { error: "no such asset" }); return true; }
    res.writeHead(200, {
      "Content-Type": asset.mime, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    res.end(asset.bytes);
    return true;
  }
  if (path === "/ui/owner-css/state" && method === "GET") { json(res, 200, store.state(first.person)); return true; }
  if (assetPath && method === "DELETE") {
    const removed = store.removeAsset(first.person, assetPath[1]!);
    json(res, removed.ok ? 200 : removed.status, removed.ok ? { ok: true } : { error: removed.error });
    return true;
  }
  if (method !== "POST" || !["/ui/owner-css", "/ui/owner-css/shown", "/ui/owner-css/keep", "/ui/owner-css/revert", "/ui/owner-css/restore", "/ui/owner-css/asset"].includes(path)) {
    json(res, 404, { error: "not found" });
    return true;
  }
  (async () => {
    if (path === "/ui/owner-css/asset") {
      let bytes: Buffer;
      try { bytes = await readBoundedWebBody(req, 1024 * 1024); } catch { json(res, 413, { error: "asset_quota", detail: "at most 1 MiB" }); return; }
      const person = again();
      if (!person) return;
      const added = store.addAsset(person, bytes);
      if (!added.ok) { json(res, added.status, { error: added.error, ...(added.detail ? { detail: added.detail } : {}) }); return; }
      json(res, 200, { id: added.id, kind: added.kind, bytes: added.bytes });
      return;
    }
    let body: Record<string, unknown>;
    try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
    const person = again();
    if (!person) return;
    if (!body || typeof body !== "object" || Array.isArray(body)) { json(res, 400, { error: "an object" }); return; }
    if (path === "/ui/owner-css") {
      const saved = store.save(person, body.text);
      if (!saved.ok) { json(res, saved.status, { error: saved.error, ...(saved.detail ? { detail: saved.detail } : {}) }); return; }
      announce();
      json(res, 200, { sha: saved.sha, previous: saved.previous, trial: saved.trial });
    } else if (path === "/ui/owner-css/shown") {
      // #2198: this page shows the trial (its stylesheet loaded): an agent's waiting trial starts its keep window now.
      const shown = store.shown(person, body.trial);
      if (!shown.ok) { json(res, shown.status, { error: shown.error }); return; }
      if (shown.started) announce();                                     // the person's other devices take the new deadline
      json(res, 200, { remaining_ms: shown.remaining_ms });
    } else if (path === "/ui/owner-css/keep") {
      const kept = store.keep(person, body.trial);
      if (!kept.ok) { json(res, kept.status, { error: kept.error }); return; }
      announce();                                                         // the person's other devices drop their bar
      json(res, 200, { active: kept.active });
    } else if (path === "/ui/owner-css/revert") {
      // Exactly this trial, while it still is one: a trial kept (or ended) on another device meanwhile stays (409).
      const reverted = store.revertTrial(person, body.trial);
      if (!reverted.ok) { json(res, reverted.status, { error: reverted.error }); return; }
      announce();
      json(res, 200, { active: reverted.active });
    } else {
      const restored = store.restore(person, body.sha);
      if (!restored.ok) { json(res, restored.status, { error: restored.error }); return; }
      announce();
      json(res, 200, { active: restored.active });
    }
  })().catch(fail);
  return true;
}

/** #2599: the same closed browser controls as setup, for a current local human admin. */
function handleBrowserBackendSignIns(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext): boolean {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const reading = req.method === "GET";
  const who = () => {
    const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    return v.kind === "allow" && v.via === "session" && v.session.tier === "admin" ? v.session : null;   // M-3278: the public link's admin too
  };
  const owner = who();
  if (!owner) { json(res, 403, { error: "sign_in_needs_a_local_admin" }); return true; }
  if (!["GET", "POST"].includes(req.method ?? "")) { json(res, 404, { error: "not_found" }); return true; }
  // #3190 Part 3c: `?machine=<id>&profile=<name>` addresses the same sign-in controls for a credential profile on a paired computer (machine-signins.ts). #3212:
  // `?backend=<cli>&profile=<name>` addresses them for a named account on THIS host (profile-signins.ts). Nothing else is accepted in the query, and both are checked
  // in full before anything else happens.
  const keys = [...url.searchParams.keys()];
  let target: { machine: string; profile?: string; backend?: RuntimeDefaultLoginCli } | null = null;   // backend + profile (AGEND-124): a named Antigravity account on a computer
  let account: { backend: string; profile: string; usage?: true } | null = null;
  if (keys.length) {
    const machine = url.searchParams.get("machine"), backend = url.searchParams.get("backend"), profile = url.searchParams.get("profile");
    const shape = keys.length === 2 && new Set(keys).size === 2 && profile && validCredentialProfileName(profile);
    const computer = !!machine && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(machine);
    if (shape && computer && !backend) target = { machine: machine!, profile };
    // `?machine=<id>&backend=<cli>` is that computer's OWN login of a CLI the registry says has none (`runtime.signIn.profile === "none"`: Antigravity): no profile in the address, and nothing but these two keys.
    else if (keys.length === 2 && new Set(keys).size === 2 && computer && isRuntimeDefaultLoginCli(backend) && !profile) target = { machine: machine!, backend };
    // AGEND-124: `?machine=<id>&backend=<cli>&profile=<name>` is a NAMED account of a CLI other than Claude Code on that computer (the registry's `runtime.namedAccounts`: Antigravity): exactly these three keys.
    else if (keys.length === 3 && new Set(keys).size === 3 && computer && profile && validCredentialProfileName(profile) && isRuntimeDefaultLoginCli(backend) && MACHINE_ACCOUNT_CLIS.has(backend)) target = { machine: machine!, backend, profile };
    else if (shape && backend !== null && STRUCTURED_PROFILE_BACKENDS.has(backend) && !machine) account = { backend, profile };
    // M-4464: `?backend=claude-code&profile=<name>&usage=1` is that account's usage-only sign-in (its own folder; the account's own login is not touched): exactly these three keys.
    else if (keys.length === 3 && new Set(keys).size === 3 && backend === "claude-code" && profile && (validCredentialProfileName(profile) || isDefaultUsageTarget(profile)) && url.searchParams.get("usage") === "1" && !machine) account = { backend, profile, usage: true };   // a CLI whose named account is signed in with these controls (registry: `host.structuredSignIn.named`)
    else { json(res, 404, { error: "not_found" }); return true; }
  }
  // Only the one that is asked for is looked up: the host's creates its checklist state, a computer's or a named account's does not need it.
  const service = target || account ? undefined : ctx.browserBackendSignIns, machines = target ? ctx.machineSignIns : undefined, accounts = account ? ctx.profileSignIns : undefined;
  if (target ? !machines : account ? !accounts : !service) { json(res, 404, { error: "sign_in_unavailable" }); return true; }
  void (async () => {
    let result;
    if (target && machines) {
      if (reading) result = machines.snapshot(owner, target);
      else {
        let bytes: Buffer; try { bytes = await readBoundedWebBody(req, 8192); } catch { json(res, 413, { error: "sign_in_body_bound" }); return; }
        if (!permitWebContinuation(req, res, ctx)) return;
        if (who() !== owner) { json(res, 409, { error: "signin_session_expired" }); return; }
        let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { json(res, 400, { error: "sign_in_json" }); return; }
        // Only what a computer's sign-in can do: start (Claude Code or Antigravity, subscription: the Runtime builds the command; the address says which one), answer a prompt, cancel, read again.
        const parsed = z.discriminatedUnion("operation", [
          z.strictObject({ operation: z.literal("start"), backend: z.literal(target.backend ?? "claude-code"), relogin: z.boolean().optional() }),
          z.strictObject({ operation: z.literal("input"), id: z.string().regex(/^[0-9a-f]{32}$/), revision: z.number().int().nonnegative(), action: z.discriminatedUnion("kind", [
            z.strictObject({ kind: z.literal("method"), choice: z.string().max(32) }),
            z.strictObject({ kind: z.enum(["code", "start_url", "region"]), value: z.string().max(4096) }),
          ]) }),
          z.strictObject({ operation: z.literal("cancel") }), z.strictObject({ operation: z.literal("refresh") }),
        ]).safeParse(body);
        if (!parsed.success) { json(res, 400, { error: "invalid_signin_action" }); return; }
        const action = parsed.data;
        if (action.operation === "start") result = await machines.begin(owner, target, action.relogin === true);
        else if (action.operation === "input") result = await machines.input(owner, target, action.id, action.revision, action.action);
        else if (action.operation === "cancel") result = await machines.cancel(owner, target);
        else result = machines.snapshot(owner, target);
      }
    } else if (account && accounts) {
      if (reading) result = await accounts.refresh(owner, account);
      else {
        let bytes: Buffer; try { bytes = await readBoundedWebBody(req, 8192); } catch { json(res, 413, { error: "sign_in_body_bound" }); return; }
        if (!permitWebContinuation(req, res, ctx)) return;
        if (who() !== owner) { json(res, 409, { error: "signin_session_expired" }); return; }
        let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { json(res, 400, { error: "sign_in_json" }); return; }
        // The same controls as the default account's, for the one account in the address: start (its backend must be the address's), answer a prompt, cancel, read again.
        // No checklist here: no select, no skip.
        const parsed = z.discriminatedUnion("operation", [
          z.strictObject({ operation: z.literal("start"), backend: z.literal(account.backend), relogin: z.boolean().optional() }),
          z.strictObject({ operation: z.literal("input"), id: z.string().regex(/^[0-9a-f]{32}$/), revision: z.number().int().nonnegative(), action: z.discriminatedUnion("kind", [
            z.strictObject({ kind: z.literal("method"), choice: z.string().max(32) }),
            z.strictObject({ kind: z.enum(["code", "start_url", "region"]), value: z.string().max(4096) }),
          ]) }),
          z.strictObject({ operation: z.literal("cancel"), id: z.string().regex(/^[0-9a-f]{32}$/).optional() }), z.strictObject({ operation: z.literal("refresh") }),
        ]).safeParse(body);
        if (!parsed.success) { json(res, 400, { error: "invalid_signin_action" }); return; }
        const action = parsed.data;
        if (action.operation === "start") result = await accounts.begin(owner, account, action.relogin === true);
        else if (action.operation === "input") result = await accounts.input(owner, account, action.id, action.revision, action.action);
        else if (action.operation === "cancel") result = await accounts.cancel(owner, account, action.id);
        else result = await accounts.refresh(owner, account, true);
      }
    } else if (!service) { json(res, 404, { error: "sign_in_unavailable" }); return; }
    else if (reading) result = await service.refresh(owner);
    else {
      let bytes: Buffer; try { bytes = await readBoundedWebBody(req, 8192); } catch { json(res, 413, { error: "sign_in_body_bound" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (who() !== owner) { json(res, 409, { error: "signin_session_expired" }); return; }
      let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { json(res, 400, { error: "sign_in_json" }); return; }
      const parsed = z.discriminatedUnion("operation", [
        z.strictObject({ operation: z.literal("select"), backends: z.array(z.enum(ONBOARDING_BACKENDS as unknown as [typeof ONBOARDING_BACKENDS[number], ...typeof ONBOARDING_BACKENDS])).max(ONBOARDING_BACKENDS.length) }),
        // Any CLI whose registry spec says `host.structuredSignIn` (the first-run page's own service still refuses the ones it only names the console command for).
        z.strictObject({ operation: z.literal("start"), backend: z.enum(STRUCTURED_SIGNIN_BACKENDS as unknown as [typeof STRUCTURED_SIGNIN_BACKENDS[number], ...typeof STRUCTURED_SIGNIN_BACKENDS]), relogin: z.boolean().optional() }),
        z.strictObject({ operation: z.literal("input"), id: z.string().regex(/^[0-9a-f]{32}$/), revision: z.number().int().nonnegative(), action: z.discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("method"), choice: z.string().max(32) }),
          z.strictObject({ kind: z.enum(["code", "start_url", "region"]), value: z.string().max(4096) }),
        ]) }),
        z.strictObject({ operation: z.literal("skip"), backend: z.enum(ONBOARDING_BACKENDS as unknown as [typeof ONBOARDING_BACKENDS[number], ...typeof ONBOARDING_BACKENDS]) }),
        // M-4274: Settings → Accounts' dialog adds to the CLIs selected now (a stale tab's whole list would undo another tab's dismiss).
        z.strictObject({ operation: z.literal("add"), backends: z.array(z.enum(ONBOARDING_BACKENDS as unknown as [typeof ONBOARDING_BACKENDS[number], ...typeof ONBOARDING_BACKENDS])).min(1).max(ONBOARDING_BACKENDS.length) }),
        // M-4274: Needs you's "won't use": the CLI leaves the saved checklist (skip only hides it on this page).
        z.strictObject({ operation: z.literal("dismiss"), backend: z.enum(ONBOARDING_BACKENDS as unknown as [typeof ONBOARDING_BACKENDS[number], ...typeof ONBOARDING_BACKENDS]) }),
        z.strictObject({ operation: z.literal("cancel"), id: z.string().regex(/^[0-9a-f]{32}$/).optional(), backend: z.enum(ONBOARDING_BACKENDS as unknown as [typeof ONBOARDING_BACKENDS[number], ...typeof ONBOARDING_BACKENDS]).optional() }), z.strictObject({ operation: z.literal("refresh") }),
      ]).safeParse(body);
      if (!parsed.success) { json(res, 400, { error: "invalid_signin_action" }); return; }
      const action = parsed.data;
      // M-4274: only a page loaded before `add` existed sends `select`: its whole list, again on every poll while its dialog is open, so it cannot tell
      // a deliberate choice from a CLI dismissed since. It changes nothing: one naming a CLI not selected is refused (that page shows its own error
      // line; it signs a new CLI in after a reload). It keeps re-posting each second while that dialog is open, so the refusal reads memory only:
      // no file, no scan.
      if (action.operation === "select") {
        if (action.backends.some(backend => !service.snapshot(owner).selected.includes(backend))) throw new Error("invalid_signin_checklist");
        result = await service.refresh(owner);
      }
      else if (action.operation === "start") result = await service.begin(owner, action.backend, action.relogin === true);
      else if (action.operation === "input") result = await service.input(owner, action.id, action.revision, action.action);
      else if (action.operation === "skip") result = await service.skip(owner, action.backend);
      else if (action.operation === "add") result = await service.add(owner, action.backends);
      else if (action.operation === "dismiss") result = await service.dismiss(owner, action.backend);
      else if (action.operation === "cancel") result = await service.cancel(owner, action.id, action.backend);
      else result = await service.refresh(owner, true);
    }
    if (!permitWebContinuation(req, res, ctx)) return;
    if (who() !== owner) { json(res, 409, { error: "signin_session_expired" }); return; }
    json(res, 200, result);
  })().catch(error => {
    const code = error instanceof Error ? error.message : "";
    const safe = /^(?:signin_(?:session_expired|console_only|cleanup_failed|busy|profile_unknown|action_(?:stale|invalid|ended|busy))|invalid_signin_(?:action|checklist|target)|machine_(?:unknown|offline|unsupported|accounts_off|unreachable|profile_not_owned|busy)|invalid_machine_target)$/.test(code) ? code : "signin_failed";
    if (!res.destroyed && !res.writableEnded) json(res, safe === "signin_cleanup_failed" || safe === "signin_failed" ? 503 : 409, { error: safe });
  });
  return true;
}

/**
 * #2233: signing a backend in from the dashboard (web-backend-login.ts). A signed-in admin session on the local surface
 * only (M-3278: the public link's too) — never the CLI's header token (an agent's), a guest or a read session (refused before the body
 * is read, and again after it). Every answer is no-store: the starter's view carries the terminal's access code.
 */
function handleBackendLogin(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const reading = method === "GET";
  const who = (): { handle: string; label: string } | { error: string; status: number } => {
    const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (v.kind !== "allow") return { error: WEB_TOKEN_INVALID_MESSAGE, status: 401 };
    if (v.via !== "session" || v.session.tier !== "admin") return { error: "sign_in_needs_a_local_admin", status: 403 };   // M-3278: any listener
    return { handle: v.session.handle, label: v.session.label };
  };
  const first = who(); if ("error" in first) { json(res, first.status, { error: first.error }); return true; }
  const logins = ctx.webBackendLogins;
  if (!logins) { json(res, 404, { error: "sign_in_unavailable" }); return true; }
  const action = /^\/ui\/backend-login\/(check|start|cancel)$/.exec(path)?.[1];
  if (reading && path === "/ui/backend-login" && [...url.searchParams.keys()].length === 0) {
    // The sign-in view (its access code included) is answered at once and never waits for an account to be read: that happens in the background
    // and the page is told to read again when something new is known.
    try { ctx.refreshSignInIdentities?.(); } catch { /* the list is served with what is known */ }
    try { json(res, 200, { login: logins.view(first.handle), targets: ctx.backendSignInTargets?.() ?? [] }); }
    catch { json(res, 503, { error: "sign_in_unavailable" }); }
    return true;
  }
  if (method !== "POST" || !action) { json(res, 404, { error: "not_found" }); return true; }
  (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, 4 * 1024); } catch { json(res, 413, { error: "sign_in_body_bound" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who(); if ("error" in now) { json(res, now.status, { error: now.error }); return; }
    if (now.handle !== first.handle) { json(res, 409, { error: "sign_in_session_changed" }); return; }
    let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { json(res, 400, { error: "sign_in_json" }); return; }
    if (action === "check") {
      // M-4298: `usage` (with a profile) signs in that profile's usage-only Claude login.
      const parsed = z.strictObject({ backend: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/i), profile: z.string().min(1).max(64).optional(), usage: z.literal(true).optional() })
        .refine(b => !b.usage || b.profile !== undefined).safeParse(body);
      if (!parsed.success) { json(res, 400, { error: "sign_in_args" }); return; }
      json(res, 200, await logins.check(now, parsed.data.backend, parsed.data.profile, parsed.data.usage));
    } else if (action === "start") {
      const parsed = z.strictObject({ confirm: z.string().regex(/^[0-9a-f]{32}$/), tunnel: z.boolean().optional() }).safeParse(body);
      if (!parsed.success) { json(res, 400, { error: "sign_in_args" }); return; }
      const result = await logins.begin(now, parsed.data.confirm, parsed.data.tunnel === true);
      json(res, "error" in result ? 409 : 200, result);
    } else {
      // `{}`: the explicit "Cancel sign-in" — whatever sign-in is running, as ever. `{ run, ifUnopened }`: the dialog's own Close (#3321 review), for
      // that one run and only while its terminal is unopened and it is this session's own; anything else is left alone and `cancelled` is false.
      // `{ backend }` (AGEND-203): the "Cancel the running sign-in" a refused start offers — only the sign-in or install on that backend.
      const parsed = z.union([z.strictObject({}), z.strictObject({ backend: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/i) }), z.strictObject({ run: z.string().regex(/^[0-9a-f]{32}$/), ifUnopened: z.literal(true) })]).safeParse(body);
      if (!parsed.success) { json(res, 400, { error: "sign_in_args" }); return; }
      if ("run" in parsed.data) json(res, 200, await logins.closeRun(now, parsed.data.run));
      else json(res, 200, { message: await logins.cancel("backend" in parsed.data ? parsed.data.backend.toLowerCase() : undefined) });
    }
  })().catch(() => { try { json(res, 500, { error: "sign_in_request_failed" }); } catch { /* response ended */ } });
  return true;
}

/**
 * AGEND-133 (upstream #3521): installing a CLI on the AgEnD host from the dashboard (web-host-install.ts). The gate is the sign-in routes' own — a signed-in admin
 * session (M-3278: the public link's too); never the CLI's header token (an agent's), a guest or a read session (refused before the body is read, and again
 * after it). `GET` reads the current install; `POST` `{ backend }` starts one — the browser names a CLI, the server looks up the registry's command, nothing it sends
 * is ever run; `POST …/cancel` `{}` stops the running one. Every answer is no-store.
 */
const HOST_INSTALL_STATUS: Readonly<Record<string, number>> = { not_allowed: 403, unsupported: 400, already: 409, not_installed: 409, up_to_date: 409, version_unreadable: 409, cli_self_updating: 409,
  not_npm: 409, still_npm: 409, no_npm_copy: 409, npm_busy: 409, codex_standalone_unverified: 409, codex_agents_running: 409, busy: 409, shutting_down: 503, failed: 500 };
function handleHostInstall(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const reading = method === "GET";
  const who = (): { handle: string; label: string } | { error: string; status: number } => {
    if (isSettingsReplay(req)) {
      const requester = settingsRequestRequester(req);
      if (!requester || !settingsRequestLocalAdmin(req)) return { error: "install_needs_a_local_admin", status: 403 };
      return requester;
    }
    const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (v.kind !== "allow") return { error: WEB_TOKEN_INVALID_MESSAGE, status: 401 };
    if (v.via !== "session" || v.session.tier !== "admin") return { error: "install_needs_a_local_admin", status: 403 };   // M-3278: any listener
    return { handle: v.session.handle, label: v.session.label };
  };
  const first = who(); if ("error" in first) { json(res, first.status, { error: first.error }); return true; }
  const installs = ctx.webHostInstalls;
  if (!installs) { json(res, 404, { error: "install_unavailable" }); return true; }
  if (reading && path === "/ui/host-install" && [...url.searchParams.keys()].length === 0) {
    try { json(res, 200, { install: installs.view() }); } catch { json(res, 503, { error: "install_unavailable" }); }
    return true;
  }
  // Cancel only takes something away (any local admin may stop it, as `/login cancel`): it is not a held change. Install and Update (AGEND-136) are, and run only as the gate's confirmed replay.
  if (method !== "POST" || (path !== "/ui/host-install/cancel" && !HOST_CLI_PATHS.has(path))) { json(res, 404, { error: "not_found" }); return true; }
  (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, 1024); } catch { json(res, 413, { error: "install_body_bound" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who(); if ("error" in now) { json(res, now.status, { error: now.error }); return; }
    if (now.handle !== first.handle) { json(res, 409, { error: "install_session_changed" }); return; }
    let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { json(res, 400, { error: "install_json" }); return; }
    if (path === "/ui/host-install/cancel") {
      if (!z.strictObject({}).safeParse(body).success) { json(res, 400, { error: "install_args" }); return; }
      json(res, 200, { cancelled: await installs.cancel() });
      return;
    }
    // AGEND-154 (Prism P2-1 on #3552): an update may carry `acceptLatestUnaudited: true` (only the page that knows the named exception sends it); the request and the registry must agree (below).
    const parsed = z.strictObject({ backend: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), ...(path === "/ui/host-update" ? { [LATEST_ACK_FIELD]: z.literal(true).optional() } : {}) }).safeParse(body);
    if (!parsed.success) { json(res, 400, { error: "install_args" }); return; }

    if (!isSettingsReplay(req) || !settingsRequestExecution(req)) { json(res, 403, { error: "install_confirmation_required" }); return; }
    if (path === "/ui/host-update") {
      const ackError = hostUpdateAckError(parsed.data.backend, (parsed.data as Record<string, unknown>)[LATEST_ACK_FIELD]);
      if (ackError) { json(res, 409, { error: ackError }); return; }
    }
    // AGEND-136: `POST /ui/host-update { backend }` is the same request for an update: the server picks the command and the audited release; the page sends only the CLI's id.
    // M-3307: `/ui/host-native-switch` and `/ui/host-npm-remove` are the switch to Claude's native install and the npm copy's removal (web-host-install.ts modes).
    const mode = path === "/ui/host-update" ? "update" : path === "/ui/host-native-switch" ? "native" : path === "/ui/host-npm-remove" ? "remove-npm" : "install";
    const result = await installs.begin(now, parsed.data.backend, settingsRequestExecution(req), mode);
    if ("error" in result) json(res, HOST_INSTALL_STATUS[result.error] ?? 409, { error: result.error, ...(result.message ? { message: result.message } : {}) });
    else json(res, 200, result);
  })().catch(() => { try { json(res, 500, { error: "install_request_failed" }); } catch { /* response ended */ } });
  return true;
}

/**
 * #3212 PR 2: Settings → Accounts — `POST /ui/accounts/<backend>` `{ name }` adds a named account (a credential profile's
 * folder); `DELETE /ui/accounts/<backend>/<name>` `{ confirm: <name> }` removes one (accounts-profiles.ts: every refusal
 * deletes nothing). PR 3: `POST /ui/accounts/<backend>/signout` `{ profile: <name> | null, confirm: true }` signs an
 * account out with the CLI's own logout (accounts-signout.ts). The fleet's local admin session only, as the sign-in routes: never the CLI's header token, a guest,
 * or a read session (M-3278: the public link's admin session may) — refused before the body is read, and again after it.
 */
const ACCOUNT_STATUS: Readonly<Record<string, number>> = {
  credential_connected: 409,
  backend: 400, name: 400, confirm: 400, exists: 409, case_clash: 409, unsafe_root: 409, in_use: 409, users_unknown: 409, signing_in: 409, missing: 404,
  unsafe: 409, default_home: 409, failed: 500, unsupported: 400, still_signed_in: 409,
  // #3190 Part 3c: a paired computer (the Runtime there decides; these are what the server can say before it asks, or what the computer answered).
  machine_unknown: 404, machine_offline: 409, machine_unsupported: 409, machine_accounts_off: 409, machine_unreachable: 502, machine_profile_not_owned: 409,
  machine_refused: 409, machine_default_login: 409,
};
function handleAccountWrite(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const who = (): { handle: string; label: string } | { error: string; status: number } => {
    const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (v.kind !== "allow") return { error: WEB_TOKEN_INVALID_MESSAGE, status: 401 };
    if (v.via !== "session" || v.session.tier !== "admin") return { error: "accounts_need_a_local_admin", status: 403 };   // M-3278: any listener
    return { handle: v.session.handle, label: v.session.label };
  };
  const first = who(); if ("error" in first) { json(res, first.status, { error: first.error }); return true; }
  const add = method === "POST" ? /^\/ui\/accounts\/([a-z][a-z0-9-]{0,31})$/.exec(path) : null;
  const remove = method === "DELETE" ? /^\/ui\/accounts\/([a-z][a-z0-9-]{0,31})\/([^/]{1,200})$/.exec(path) : null;
  const signout = method === "POST" ? /^\/ui\/accounts\/([a-z][a-z0-9-]{0,31})\/signout$/.exec(path) : null;
  if (!add && !remove && !signout) { json(res, 404, { error: "not_found" }); return true; }
  const handler = add ? ctx.addAccountProfile : remove ? ctx.removeAccountProfile : ctx.signOutAccount;
  if (typeof handler !== "function") { json(res, 404, { error: "not_found" }); return true; }
  let target = "";
  if (remove) { try { target = decodeURIComponent(remove[2]!); } catch { json(res, 400, { error: "name" }); return true; } }
  (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, 1024); } catch { json(res, 413, { error: "accounts_body_bound" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who(); if ("error" in now) { json(res, now.status, { error: now.error }); return; }
    if (now.handle !== first.handle) { json(res, 409, { error: "accounts_session_changed" }); return; }
    let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { json(res, 400, { error: "accounts_json" }); return; }
    // #3190 Part 3c: `machine` (a paired computer's id) turns the same route into that computer's account; the person's audit name is the session's opaque handle.
    const machineId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/).optional();
    const onMachine = (id: string | undefined): AccountMachine | undefined | "refused" => {
      if (id === undefined) return undefined;
      return /^[a-f0-9]{16}$/.test(now.handle) ? { id, actor: `admin:${now.handle}` } : "refused";
    };
    const fail = (r: { error: string; clash?: string; users?: unknown; message?: string }) =>
      json(res, ACCOUNT_STATUS[r.error] ?? 409, { error: r.error, ...(r.clash ? { clash: r.clash } : {}), ...(r.users ? { users: r.users } : {}), ...(r.message ? { message: r.message } : {}) });
    if (add) {
      const parsed = z.strictObject({ name: z.string().max(200), machine: machineId }).safeParse(body);
      if (!parsed.success) { json(res, 400, { error: "accounts_args" }); return; }
      const machine = onMachine(parsed.data.machine);
      if (machine === "refused") { json(res, 403, { error: "accounts_need_a_local_admin" }); return; }
      const r = await (machine ? ctx.addAccountProfile!(add[1]!, parsed.data.name, now.label, machine) : ctx.addAccountProfile!(add[1]!, parsed.data.name, now.label));
      if (r.ok) json(res, 200, { added: parsed.data.name, ...(machine ? { machine: machine.id } : {}) });
      else fail(r);
    } else if (remove) {
      // `cancelSignIn` (#3321 review): "Cancel sign-in and remove" — end the running sign-in of THIS account (and no other), then remove it, in one request.
      // A paired computer's sign-in is cancelled from that computer's side, so it is refused there.
      const parsed = z.strictObject({ confirm: z.string().max(200), machine: machineId, cancelSignIn: z.literal(true).optional() }).refine(a => !(a.machine && a.cancelSignIn)).safeParse(body);
      if (!parsed.success) { json(res, 400, { error: "accounts_args" }); return; }
      const machine = onMachine(parsed.data.machine);
      if (machine === "refused") { json(res, 403, { error: "accounts_need_a_local_admin" }); return; }
      const r = await (machine ? ctx.removeAccountProfile!(remove[1]!, target, parsed.data.confirm, now.label, machine)
        : parsed.data.cancelSignIn ? ctx.removeAccountProfile!(remove[1]!, target, parsed.data.confirm, now.label, undefined, { cancelSignIn: true })
        : ctx.removeAccountProfile!(remove[1]!, target, parsed.data.confirm, now.label));
      if (r.ok) json(res, 200, { removed: target, ...(r.keychainLeft ? { keychainLeft: true } : {}) });
      else fail(r);
    } else {
      const parsed = z.strictObject({ profile: z.string().max(200).nullable(), confirm: z.literal(true), machine: machineId }).safeParse(body);
      if (!parsed.success) { json(res, 400, { error: "accounts_args" }); return; }
      const machine = onMachine(parsed.data.machine);
      if (machine === "refused") { json(res, 403, { error: "accounts_need_a_local_admin" }); return; }
      const r = await (machine ? ctx.signOutAccount!(signout![1]!, parsed.data.profile, parsed.data.confirm, now.label, machine) : ctx.signOutAccount!(signout![1]!, parsed.data.profile, parsed.data.confirm, now.label));
      if (r.ok) json(res, 200, { signedOut: parsed.data.profile, ...(r.keychainLeft ? { keychainLeft: true } : {}), ...(r.unverified ? { unverified: true } : {}) });
      else fail(r);
    }
  })().catch(() => { try { json(res, 500, { error: "accounts_request_failed" }); } catch { /* response ended */ } });
  return true;
}

/**
 * #3292: Settings → Accounts → Keep sign-in alive — `POST /ui/accounts/keep-alive` `{ backend, profile: <name> | null,
 * enabled, fallback? }`. The same gate as the other account writes: the fleet's local admin session only, refused before
 * the body is read and again after it; never the gateway, a guest, a read session or the CLI's header token.
 */
const KEEPALIVE_STATUS: Readonly<Record<string, number>> = { backend: 400, profile: 400, fallback: 400, write: 500 };
function handleAccountKeepAlive(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, method: string): boolean {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (method !== "POST") { json(res, 405, { error: "method_not_allowed" }); return true; }
  const who = (): { handle: string; label: string } | { error: string; status: number } => {
    const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (v.kind !== "allow") return { error: WEB_TOKEN_INVALID_MESSAGE, status: 401 };
    if (v.via !== "session" || v.session.tier !== "admin") return { error: "accounts_need_a_local_admin", status: 403 };   // M-3278: any listener
    return { handle: v.session.handle, label: v.session.label };
  };
  const first = who(); if ("error" in first) { json(res, first.status, { error: first.error }); return true; }
  if (typeof ctx.setAccountKeepAlive !== "function") { json(res, 404, { error: "not_found" }); return true; }
  (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, 1024); } catch { json(res, 413, { error: "accounts_body_bound" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who(); if ("error" in now) { json(res, now.status, { error: now.error }); return; }
    if (now.handle !== first.handle) { json(res, 409, { error: "accounts_session_changed" }); return; }
    let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { json(res, 400, { error: "accounts_json" }); return; }
    const parsed = z.strictObject({ backend: z.string().max(32), profile: z.string().max(200).nullable(), enabled: z.boolean(), fallback: z.boolean().optional() }).safeParse(body);
    if (!parsed.success) { json(res, 400, { error: "accounts_args" }); return; }
    const r = ctx.setAccountKeepAlive!(parsed.data.backend, parsed.data.profile, parsed.data.enabled, parsed.data.fallback, now.label);
    if (r.ok) json(res, 200, { backend: parsed.data.backend, profile: parsed.data.profile, enabled: parsed.data.enabled });
    else json(res, KEEPALIVE_STATUS[r.error] ?? 409, { error: r.error });
  })().catch(() => { try { json(res, 500, { error: "accounts_request_failed" }); } catch { /* response ended */ } });
  return true;
}

/**
 * M-4298: Settings → Accounts, a setup-token profile's usage-only sign-in — `{ profile, keepAlive }` sets its Keep sign-in
 * alive switch, `{ profile, disconnect: true }` signs it out and removes it. The gate is Keep sign-in alive's own: a
 * signed-in admin session, asked again once the body is in. Connect is the sign-in window's (`/ui/backend-login/check`
 * with `usage: true`).
 */
function handleAccountUsageSignin(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, method: string): boolean {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (method !== "POST") { json(res, 405, { error: "method_not_allowed" }); return true; }
  const who = (): { handle: string; label: string } | { error: string; status: number } => {
    const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (v.kind !== "allow") return { error: WEB_TOKEN_INVALID_MESSAGE, status: 401 };
    if (v.via !== "session" || v.session.tier !== "admin") return { error: "accounts_need_a_local_admin", status: 403 };   // M-3278: any listener
    return { handle: v.session.handle, label: v.session.label };
  };
  const first = who(); if ("error" in first) { json(res, first.status, { error: first.error }); return true; }
  if (typeof ctx.setUsageSigninKeepAlive !== "function" || typeof ctx.disconnectUsageSignin !== "function") { json(res, 404, { error: "not_found" }); return true; }
  (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, 1024); } catch { json(res, 413, { error: "accounts_body_bound" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    const now = who(); if ("error" in now) { json(res, now.status, { error: now.error }); return; }
    if (now.handle !== first.handle) { json(res, 409, { error: "accounts_session_changed" }); return; }
    let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { json(res, 400, { error: "accounts_json" }); return; }
    const current = () => {
      const session = who();
      return !res.destroyed && !("error" in session) && session.handle === first.handle;
    };
    if (url.pathname === "/ui/accounts/transcript-copies") {
      const input = z.union([z.strictObject({ action: z.literal("list") }),
        z.strictObject({ action: z.enum(["clean", "restore"]), id: z.string().uuid() })]).safeParse(body);
      if (!input.success) { json(res, 400, { error: "accounts_args" }); return; }
      const inventory = await ctx.accountTranscriptCopies?.(input.data, current);
      if (!current()) { json(res, 409, { error: "accounts_session_changed" }); return; }
      json(res, inventory ? 200 : 409, inventory ?? { error: "unavailable" });
      return;
    }
    if (url.pathname === "/ui/accounts/usage-refresh") {
      // A cached panel sent renewIfDue on an ordinary refresh. It cannot authorize a model request.
      const target = z.strictObject({
        id: z.string().min(1).max(192),
        renewIfDue: z.literal(true).optional(),
        action: z.literal("renew-usage-signin").optional(),
      }).refine(input => !(input.action && input.renewIfDue)).safeParse(body);
      if (!target.success) { json(res, 400, { error: "accounts_args" }); return; }
      // Capture the pre-press source. A peer disconnect can precede the provider result.
      const reading = ctx.usageRefreshContext?.(target.data.id);
      res.once("close", () => {
        if (res.writableFinished && res.statusCode < 400) return;
        const profile = reading && validCredentialProfileName(reading.profile) ? reading.profile : null;
        const failure = res.writableFinished ? { status: res.statusCode } : { transport: "client_disconnected" };
        ctx.logger.info({ profile, source: reading?.source ?? "unknown", ...failure }, "Account usage refresh failed");
      });
      const result = await ctx.refreshAccountUsage?.(target.data.id, usageKeysGeneration(url), current,
        target.data.action === "renew-usage-signin", idleAccountsInScope(req));   // M-4753: local or the fixed link
      if (!current()) { json(res, 409, { error: "accounts_session_changed" }); return; }
      json(res, result ? 200 : 409, result ?? { error: "usage_unavailable" });
      return;
    }
    const profile = z.string().min(1).max(64);
    const parsed = z.union([z.strictObject({ profile, keepAlive: z.boolean() }), z.strictObject({ profile, disconnect: z.literal(true) }), z.strictObject({ profile, renew: z.literal(true) })]).safeParse(body);
    if (!parsed.success) { json(res, 400, { error: "accounts_args" }); return; }
    if ("renew" in parsed.data) {
      const result = await ctx.renewUsageSignin?.(parsed.data.profile, current);
      if (!current()) { json(res, 409, { error: "accounts_session_changed" }); return; }
      json(res, result ? 200 : 409, result ? { ok: true, result } : { error: "usage_signin_unavailable" });
      return;
    }
    const ok = "disconnect" in parsed.data
      ? await ctx.disconnectUsageSignin!(parsed.data.profile, now.label)
      : ctx.setUsageSigninKeepAlive!(parsed.data.profile, parsed.data.keepAlive, now.label);
    json(res, ok ? 200 : 404, ok ? { ok: true } : { error: "usage_signin_not_found" });
  })().catch(() => { try { json(res, 500, { error: "accounts_request_failed" }); } catch { /* response ended */ } });
  return true;
}

/**
 * #1629 r4 §4 (r4-5): mods — a person's import (stage, then commit), uninstall and export. Every route is a signed-in
 * session's, writes an admin's: never the CLI's header token (the way an agent could reach it); M-3278: the public link's
 * sessions too, as locally. `who()` is asked first and again once a body is in.
 */
const hostSkills = new SkillInventory();
/** The fleet's agents as the skill reader needs them: where each works, with which AI tool, under which account. */
function skillAgents(ctx: WebApiContext): SkillAgent[] {
  return Object.entries(ctx.fleetConfig?.instances ?? {}).map(([name, cfg]) => {
    const backend = String(cfg.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code");
    let profile: string | null = null;
    try { profile = resolveCredentialProfile(cfg.backend_options?.[backend]); } catch { /* a name the launch refuses too: the shared account's */ }
    return { name, backend, folder: String(cfg.working_directory ?? "").replace(/^~(?=$|\/)/, process.env.HOME ?? "~"), remote: cfg.runtime === "windows" ? "windows" : cfg.machine_id || cfg.runtime === "linux" ? "other" : null,
      ...(profile ? { configHome: credentialProfileHome(getAgendHome(), backend, profile) } : {}) };
  });
}
function handleMods(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, path: string, method: string): boolean {
  const mods = ctx.mods;
  if (!mods) { json(res, 404, { error: "Mods are not kept on this fleet" }); return true; }
  const reading = method === "GET";
  const who = (): { person: string } | { status: number; error: string } => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (verdict.kind !== "allow") return { status: 401, error: WEB_TOKEN_INVALID_MESSAGE };
    if (verdict.via !== "session" || !verdict.session) return { status: 403, error: "mods_need_a_signed_in_session" };
    if (!reading && verdict.session.tier !== "admin") return { status: 403, error: "mods_need_an_admin_session" };
    return { person: webPersonKey(verdict.session.owner) };
  };
  const first = who();
  if ("status" in first) { json(res, first.status, { error: first.error }); return true; }
  const again = (): string | null => {
    if (!permitWebContinuation(req, res, ctx)) return null;
    const now = who();
    if ("status" in now) { json(res, now.status, { error: now.error }); return null; }
    if (now.person !== first.person) { json(res, 409, { error: "mods_person_changed" }); return null; }
    return now.person;
  };
  const answer = (r: { ok: boolean; status?: number; error?: string; detail?: string; problems?: unknown }, body: unknown) => {
    if (r.ok) json(res, 200, body);
    else json(res, r.status ?? 500, { error: r.error, ...(r.detail ? { detail: r.detail } : {}), ...(r.problems ? { problems: r.problems } : {}) });
  };
  const fail = (err: unknown) => {
    ctx.logger.error({ err: (err as Error).message }, "Mod request failed");
    try { json(res, 500, { error: "Mod request failed" }); } catch { /* already answered */ }
  };

  if (path === "/ui/mods" && method === "GET") { json(res, 200, { ...mods.list(), staged: mods.staged(first.person), proposals: mods.proposals() }); return true; }
  // A staged mod's picture (this session's person's stage only): the plan shows the actual pictures before install.
  const stagedPic = /^\/ui\/mods\/staged\/([0-9a-f]{32})$/.exec(path);
  if (stagedPic && method === "GET") {
    const pic = mods.stagedPicture(first.person, stagedPic[1]!);
    if (!pic) { json(res, 404, { error: "No such image" }); return true; }
    res.writeHead(200, { "Content-Type": pic.mime, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox" });
    res.end(Buffer.from(pic.bytes));
    return true;
  }
  const fileMatch = /^\/ui\/mods\/file\/([0-9a-f]{32})$/.exec(path);
  if (fileMatch && method === "GET") {
    const text = mods.bundleText(fileMatch[1]!);
    const rec = mods.list().mods.find(m => m.id === fileMatch[1]);
    if (text === null || !rec) { json(res, 404, { error: "no_such_mod" }); return true; }
    // The file is the installed bundle, effects and all. #2799: a file that carries Canvas Worker effects (or can't be
    // read to tell) is not handed out; one without is any admin's.
    const fx = mods.bundleEffects(fileMatch[1]!);
    if (fx === "unknown" || (fx?.length ?? 0) > 0) {
      json(res, 403, { error: "canvas_worker_experimental", message: CANVAS_WORKER_EXPERIMENTAL_MESSAGE }); return true;
    }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="${rec.name}-${rec.version}.agendmod.json"` });
    res.end(text);
    return true;
  }
  if (method !== "POST" || !["/ui/mods/stage", "/ui/mods/abort", "/ui/mods/commit", "/ui/mods/uninstall", "/ui/mods/export", "/ui/mods/proposal/stage", "/ui/mods/proposal/dismiss"].includes(path)) {
    json(res, 404, { error: "not found" });
    return true;
  }
  (async () => {
    if (path === "/ui/mods/stage") {
      // Too large by its own declared length: answered before a byte is read (the body is drained, not cut off).
      if (Number(req.headers["content-length"]) > MOD_MAX_BYTES) { req.resume(); json(res, 413, { error: "mod_too_large", detail: `at most ${MOD_MAX_BYTES / 1024 / 1024} MiB` }); return; }
      let raw: Buffer;
      try { raw = await readBoundedWebBody(req, MOD_MAX_BYTES); } catch { json(res, 413, { error: "mod_too_large", detail: `at most ${MOD_MAX_BYTES / 1024 / 1024} MiB` }); return; }
      const person = again();
      if (!person) return;
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(raw); } catch { json(res, 400, { error: "mod_invalid", problems: [{ path: "", problem: "not UTF-8" }] }); return; }
      const r = mods.stage(person, text);
      answer(r, r.ok ? { stage: r.stage, plan: r.plan, plan_hash: r.plan_hash } : null);
      return;
    }
    let body: Record<string, unknown>;
    try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
    const person = again();
    if (!person) return;
    if (!body || typeof body !== "object" || Array.isArray(body)) { json(res, 400, { error: "an object" }); return; }
    if (path === "/ui/mods/abort") { const r = mods.abort(person, body.stage); answer(r, { ok: true }); return; }
    // r4-5b: an agent's proposal, opened into the usual review (staged as this person's), or dismissed.
    if (path === "/ui/mods/proposal/stage") { const r = mods.stageProposal(person, body.instance); answer(r, r.ok ? { stage: r.stage, plan: r.plan, plan_hash: r.plan_hash } : null); return; }
    if (path === "/ui/mods/proposal/dismiss") { const r = mods.dismiss(body.instance); answer(r, { ok: true }); return; }
    if (path === "/ui/mods/commit") {
      const r = mods.commit(person, body);
      if (r.ok) statusChanged(ctx);   // themes_rev and prefs_rev moved: every page re-reads
      answer(r, r.ok ? { id: r.id, applied: r.applied, ...(r.css ? { css: r.css } : {}) } : null);
      return;
    }
    if (path === "/ui/mods/uninstall") { const r = mods.uninstall(body.id); answer(r, r.ok ? { ok: true, released: r.released } : null); return; }
    // Export: what is in force now, as a bundle file.
    const r = exportMod(ctx, person, body);
    if (!r.ok) { json(res, r.status, { error: r.error, ...(r.detail ? { detail: r.detail } : {}) }); return; }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="${r.filename}"`, "X-AgEnD-Effects-Omitted": String(r.omitted) });
    res.end(r.text);
  })().catch(fail);
  return true;
}

/** A person's export: an instance's look (theme, identity, its widgets), their sidebar widget and their own CSS. */
export function exportMod(ctx: WebApiContext, person: string, body: Record<string, unknown>): { ok: true; text: string; filename: string; omitted: number } | { ok: false; status: number; error: string; detail?: string } {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const inc = isObj(body.include) ? body.include : null;
  if (!inc) return { ok: false, status: 400, error: "include" };
  const meta = { name: body.name, version: body.version, title: body.title };
  if (typeof meta.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(meta.name)) return { ok: false, status: 400, error: "name", detail: "a-z, 0-9 and - (1..64)" };
  if (typeof meta.version !== "string" || !/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(meta.version)) return { ok: false, status: 400, error: "version", detail: "MAJOR.MINOR.PATCH" };
  // The importer's own rule (#1897 review): what is exported always imports.
  const title = canonicalText(meta.title, 1, 60);
  if (title === null) return { ok: false, status: 400, error: "title", detail: "1..60 characters on one line" };
  const parts: ModExportParts = {};
  let omitted = 0;
  const wantsInstance = inc.theme === true || inc.identity === true || inc.ambient === true || (isObj(inc.widgets) && AGENT_WIDGET_SLOTS.some(s => (inc.widgets as Record<string, unknown>)[s] === true));
  let name: string | null = null;
  if (wantsInstance) {
    if (typeof body.instance !== "string" || !ctx.isKnownInstance?.(body.instance) || !ctx.themeStore) return { ok: false, status: 400, error: "instance" };
    name = body.instance;
  }
  if (name && ctx.themeStore) {
    const store = ctx.themeStore;
    const rec = store.get(name);
    if (inc.theme === true) {
      // #2799: Canvas Worker effects were removed; an older placement travels nowhere (it is counted as left out).
      omitted += rec.placements.effects.length;
      parts.theme = { theme: rec.theme, picture: id => { const a = rec.assets.find(x => x.id === id); const b = store.asset(name!, id); return a && b ? { bytes: b.bytes, kind: a.kind } : null; }, effects: [] };
    }
    if (inc.identity === true) parts.identity = ctx.modCardText?.(name) ?? {};
    for (const slot of AGENT_WIDGET_SLOTS) {
      const w = rec.placements.widgets[slot];
      if (isObj(inc.widgets) && inc.widgets[slot] === true && w) (parts.widgets ??= {})[slot] = { spec: w.spec, data: w.data };
    }
    // #2117: its ambients, whoever set them (a person exports what is on the chat).
    if (inc.ambient === true) {
      const specs = Object.fromEntries(Object.entries(rec.placements.ambient).flatMap(([k, a]) => a ? [[k, a.spec]] : []));
      parts.ambient = { specs, picture: id => { const a = rec.assets.find(x => x.id === id); const b = store.asset(name!, id); return a && b ? { bytes: b.bytes, kind: a.kind } : null; } };
    }
  }
  if (isObj(inc.widgets) && inc.widgets.sidebar === true && ctx.webPrefs) {
    const v = ctx.webPrefs.read(OPERATOR).values["widget.sidebar"] as { spec?: unknown; data?: unknown } | undefined;
    const spec = v ? checkWidgetSpec(v.spec, "sidebar") : null;
    const data = spec?.ok ? checkWidgetData(v!.data, spec.value) : null;
    if (spec?.ok && data?.ok) (parts.widgets ??= {}).sidebar = { spec: spec.value, data: { ...data.value } };
  }
  if (inc.ownerCss === true && ctx.ownerCss) {
    const state = ctx.ownerCss.state(person);
    const checked = state.text ? checkOwnerCss(state.text, new Set(state.assets.map(a => a.id))) : null;
    if (state.text && checked?.ok) {
      // Only the assets this text names travel (read from its tokens: url("\\61sset:<id>") names one too).
      const named = ownerCssAssetRefs(checked.tokens);
      const assets = state.assets.filter(a => named.has(a.id)).flatMap(a => { const b = ctx.ownerCss!.asset(person, a.id); return b ? [{ id: a.id, bytes: b.bytes, kind: a.kind }] : []; });
      parts.ownerCss = { text: state.text, assets };
    }
  }
  const built = buildModBundle({ name: meta.name, version: meta.version, title }, parts);
  return built.ok ? { ...built, omitted } : { ok: false, status: built.error === "nothing_to_export" ? 400 : 409, error: built.error };
}

/** #1827: a web person as the web chat shows them to agents and chats. */
export interface WebPerson {
  /** Their key in the web preferences (web-profile.ts webPersonKey): never shown. */
  readonly key: string;
  /** Signed in as an account (a sign-in code DMed to it), or the operator. */
  readonly bound: boolean;
  /** What agents see as the id: the bound account's user id on its platform (still `via web`), or "web-user". */
  readonly userId: string;
  /** Their poll ballot's key: the account's `<connection>:<user id>` (as on the platform), or the operator's. */
  readonly voterKey: string;
  /** The name in use: the one they chose, else their account's name at sign-in, else "web-user". */
  readonly name: string;
  /** Whether the name in use is one they chose. */
  readonly set: boolean;
  /** Their account's name at sign-in, made safe (bound only). */
  readonly platformName?: string;
}
/**
 * #1827: whose a request is, asked NOW (after its body arrived: a session revoked, expired or rotated away meanwhile is
 * no one — `null`, never the operator). An authorized session is the account it was signed in as, or (an `agend web`
 * session, the CLI's header token) none: the operator. For recognition only; nothing here authorizes anything.
 */
function webAccountOf(req: IncomingMessage, url: URL, ctx: WebApiContext): { owner?: WebAccount } | null {
  const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  if (verdict.kind !== "allow") return null;
  return verdict.via === "session" && verdict.session?.owner ? { owner: verdict.session.owner } : {};
}
function webPersonOf(req: IncomingMessage, url: URL, ctx: WebApiContext): WebPerson | null {
  // No people kept here: everyone is "web-user", as before, and there is no identity to protect.
  if (!ctx.webPerson) return { key: OPERATOR, bound: false, userId: WEB_NAME_FALLBACK, voterKey: "web:operator", name: WEB_NAME_FALLBACK, set: false };
  const who = webAccountOf(req, url, ctx);
  return who ? ctx.webPerson(who.owner) : null;
}
/** Current session recognition only; no header token, body, display name or voter key supplies an account. */
function webIdentityOf(req: IncomingMessage, url: URL, ctx: WebApiContext): WebSessionIdentity | undefined {
  const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  return v.kind === "allow" && v.via === "session" ? ctx.webSessionIdentity?.(v.session) : undefined;
}
/** Exact admitted browser route, independent of whether its account can be recognised. Never from body/headers. */
function webSessionHandleOf(req: IncomingMessage, url: URL, ctx: WebApiContext): string | undefined {
  const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  return v.kind === "allow" && v.via === "session" ? v.session.handle : undefined;
}
/**
 * #1939 S1: whether this request carries `web-session` authority, asked as it stands now — on arrival without an instance,
 * after the body with the one it names (then confirmAfterBody joins the two). Never touches the session.
 */
function webAuthorityOf(req: IncomingMessage, url: URL, ctx: WebApiContext, instance?: string): WebAuthorityResult {
  if (!ctx.webAuthority) return { authority: noAuthority(0), refusal: "not_session" };
  const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  return ctx.webAuthority({ session: v.kind === "allow" && v.via === "session" ? v.session : null, gateway: !!gatewayRequestContext(req),
    peer: webPeerOf(req), ...(instance !== undefined ? { instance } : {}) });
}
/**
 * #1939 §3.4 / #2453 §0.2 / §0.3: where this request came from — over the public gateway, the link itself by the
 * gateway's own provenance (never a header): the admin's named tunnel on its exact hostname, else the temporary
 * quick-tunnel link. Off the gateway, what the TCP peer and Host say.
 */
export function webPeerOf(req: IncomingMessage): WebPeer {
  const gateway = gatewayRequestContext(req);
  return gateway ? (gateway.named === true ? "named_link" : "quick_link") : classifyWebPeer(req);
}
/** #2855: the guest accounts with a search running, and how many guest searches run in all (GUEST_SEARCHES). */
const guestSearchesRunning = new Set<string>();
let guestSearchesInFlight = 0;
/**
 * #2855: a trusted guest's search — chat messages of its in-scope agents that it can see now (guestSeesMessage, on the
 * history's own row: one no longer kept is not shown, nothing else is), at most GUEST_SEARCHES.maxResults. Per account
 * GUEST_SEARCHES a minute and one at a time; at most GUEST_SEARCHES.global guest searches running in all, so the
 * index's queue always has room for the admins'. Its context: the same rows only.
 */
function guestSearch(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, guest: GuestRequest, path: string): void {
  const refusal = (): [number, string] | null => {
    if (!guest.current()) return [401, WEB_TOKEN_INVALID_MESSAGE];
    if (!guest.trusted?.()) return [403, "guest_not_trusted"];
    if (gatewayRequestContext(req) && ctx.fleetConfig?.web?.search?.public_link === false) return [404, "search_not_over_public_link"];
    if (ctx.fleetConfig?.web?.search?.enabled === false || !ctx.searchIndex || ctx.searchIndex.status() === "unavailable") return [404, "search_unavailable"];
    return null;
  };
  const first = refusal();
  if (first) { json(res, first[0], { error: first[1] }); return; }
  const account = `${guest.owner.adapterId}:${guest.owner.userId}`;
  const limit = ctx.guestSearches?.check(account);
  if (limit && !limit.ok) { res.setHeader("Retry-After", String(limit.retry_after_s)); json(res, 429, { error: "guest_search_rate_limited", retry_after_s: limit.retry_after_s }); return; }
  if (guestSearchesRunning.has(account)) { json(res, 429, { error: "guest_search_running" }); return; }
  if (guestSearchesInFlight >= GUEST_SEARCHES.global) { res.setHeader("Retry-After", "2"); json(res, 503, { error: "search_busy" }); return; }
  const index = ctx.searchIndex!, history = ctx.webChatHistory;
  // What this guest may see of one indexed chat row: its history row, now, by the guest rule; else nothing.
  const visible = (hit: { source: string; instance: string; ref: Record<string, unknown> }) => {
    if (hit.source !== "chat" || !guest.scope().has(hit.instance) || !history) return false;
    const row = history.find(hit.instance, String(hit.ref.boot ?? ""), Number(hit.ref.id));
    return !!row && guestSeesMessage(row, guest, guest.scope());
  };
  const finish = (status: number, body: unknown) => { const now = refusal(); if (now) json(res, now[0], { error: now[1] }); else json(res, status, body); };
  const failed = (reason: string) => finish(reason === "timeout" || reason === "busy" ? 503 : 404, { error: `search_${reason}` });
  let run: Promise<unknown>;
  if (path === "/ui/search/context") {
    const key = url.searchParams.get("key") ?? "";
    if (!key || key.length > 300) { json(res, 400, { error: "key required" }); return; }
    run = index.context(key).then(r => {
      if (!r.ok) return failed(r.reason);
      const value = r.value;
      if (!value?.doc || !visible(value.doc)) return finish(404, { error: "not_found" });
      finish(200, { doc: value.doc, before: value.before.filter(visible), after: value.after.filter(visible), building: r.building });
    }, () => failed("unavailable"));
  } else {
    // Never a team (whose members, and whether it exists, are the admin's) or "only mine" (an admin's own messages).
    const own = new URL(url.href);
    own.searchParams.delete("team"); own.searchParams.delete("mine");
    const parsed = parseSearchQuery(own, ctx);
    if ("error" in parsed) { json(res, 400, { error: parsed.error }); return; }
    const scope = guest.scope();
    const asked = parsed.filters.instances?.filter(n => scope.has(n)) ?? [...scope];
    if (!asked.length) { json(res, 200, { hits: [], limited: false }); return; }
    // Chat only, its scope only; more asked of the index than shown, since rows it can't see are left out after.
    run = index.query({ q: parsed.filters.q, instances: asked, sources: ["chat"], limit: SEARCH_LIMIT_DEFAULT,
      ...(parsed.filters.since !== undefined ? { since: parsed.filters.since } : {}), ...(parsed.filters.until !== undefined ? { until: parsed.filters.until } : {}) }).then(r => {
      if (!r.ok) return failed(r.reason);
      const hits = r.value.hits.filter(visible);
      finish(200, { hits: hits.slice(0, GUEST_SEARCHES.maxResults).map(h => ({ ...h, live: true })), limited: r.value.limited || hits.length > GUEST_SEARCHES.maxResults, building: r.building });
    }, () => failed("unavailable"));
  }
  ctx.guestSearches?.record(account);
  guestSearchesRunning.add(account); guestSearchesInFlight++;
  void run.catch(() => { if (!res.headersSent) json(res, 500, { error: "search_failed" }); })
    .finally(() => { guestSearchesRunning.delete(account); guestSearchesInFlight--; });
}


/**
 * #2122: what let this request in, asked now — its session (by handle, under the token it was signed in with) or the
 * header token; null when nothing does any more (the gate also refuses a public link that is no longer the current
 * one). Equal before and after an await: the same admission still holds. Never touches the session.
 */
/** #2293: an admin's admission — the header token or an admin session — else null (a guest's or a read-only session's). */
function adminAdmissionOf(req: IncomingMessage, url: URL, ctx: WebApiContext): string | null {
  const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  if (v.kind !== "allow" || (v.via === "session" && v.session.tier !== "admin")) return null;
  return admissionOf(req, url, ctx);
}
const SEARCH_LIMIT_DEFAULT = 50;
/**
 * #2293: GET /ui/search's parameters: q (1–QUERY_MAX_CHARS), instance (repeated), team (its members join `instance`),
 * source (repeated: chat, xmsg, task), since / until (epoch ms), mine=1, limit (1–RESULT_MAX).
 */
function parseSearchQuery(url: URL, ctx: WebApiContext): { filters: import("./search/search-store.js").SearchFilters; mine: boolean } | { error: string } {
  const p = url.searchParams;
  const q = (p.get("q") ?? "").trim();
  if (!q || q.length > QUERY_MAX_CHARS) return { error: `q required (1-${QUERY_MAX_CHARS} chars)` };
  const instances = new Set(p.getAll("instance").filter(n => n.length > 0 && n.length <= 128));
  const team = p.get("team");
  if (team) {
    const def = ctx.fleetConfig?.teams && Object.hasOwn(ctx.fleetConfig.teams, team) ? ctx.fleetConfig.teams[team] : undefined;
    if (!def) return { error: "unknown team" };
    for (const member of def.members ?? []) instances.add(member);
    if (!instances.size) return { error: "team has no members" };
  }
  const sources = p.getAll("source");
  if (sources.some(s => !(SEARCH_SOURCES as readonly string[]).includes(s))) return { error: `source must be one of: ${SEARCH_SOURCES.join(", ")}` };
  const time = (name: string): number | undefined | null => {
    const raw = p.get(name);
    if (raw === null || raw === "") return undefined;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  const since = time("since"), until = time("until");
  if (since === null || until === null) return { error: "since/until must be epoch milliseconds" };
  const limitRaw = p.get("limit");
  const limit = limitRaw === null ? SEARCH_LIMIT_DEFAULT : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > RESULT_MAX) return { error: `limit must be 1-${RESULT_MAX}` };
  return {
    filters: { q, limit, ...(instances.size ? { instances: [...instances] } : {}), ...(sources.length ? { sources: sources as import("./search/search-store.js").SearchSource[] } : {}),
      ...(since !== undefined ? { since } : {}), ...(until !== undefined ? { until } : {}) },
    mine: p.get("mine") === "1",
  };
}

function admissionOf(req: IncomingMessage, url: URL, ctx: WebApiContext): string | null {
  const gateway = gatewayRequestContext(req);
  const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  if (v.kind !== "allow") return null;
  const via = v.via === "session" ? `session:${v.session.handle}:${v.session.tokenEpoch}` : "token";
  return gateway ? `${via}@${gateway.exposureId}` : via;
}
/** #1827: the person, or the request is answered 401 here (it is no longer authorized) and null is returned. */
function webPersonOr401(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext): WebPerson | null {
  const p = webPersonOf(req, url, ctx);
  if (!p) json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE });
  return p;
}
/**
 * Who a dashboard request acts as on the task board. The person only through a signed-in local session: the header
 * token is the CLI's or a script's (any agent on this machine can read the token file), and the temporary public link
 * carries no verified authority (docs/web-dashboard.md) — either is a script, held to the rules an instance is held to,
 * so neither confirms work waiting for the person.
 */
function boardActor(req: IncomingMessage, url: URL, ctx: WebApiContext, p: WebPerson): BoardActor {
  const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  return v.kind === "allow" && v.via === "session" ? { kind: "person", name: p.name, key: p.key } : { kind: "script", name: "web-token" };
}

/**
 * A board refusal as the dashboard reads it: the board's sentence, its code and the status that fits, and — when the
 * person can meet it — the key and values the page says it with in its own language.
 */
/**
 * GET /ui/tasks/files/<id> — a file an agent put on a card, sent as a DOWNLOAD. It is read with the card: any
 * session that may read the card may fetch it, and over the public link a card kept out of sight (or its main task), or a
 * file one of those instances wrote, is "no such file" — the same answer an unknown id gets. Never sent as a page: an image
 * as an image, text as plain text, everything else (HTML and SVG included) as an opaque download, under a sandboxing CSP and
 * `nosniff`; what the dashboard shows of an HTML file it fetches and runs in the preview frame, never from here.
 */
async function serveCardFile(
  res: ServerResponse,
  board: TaskBoard,
  id: string,
  rules: { hidden: (c: NonNullable<ReturnType<TaskBoard["findCard"]>>) => boolean; hiddenName: (n: string) => boolean },
): Promise<void> {
  const miss = () => { if (!res.headersSent) json(res, 404, { error: "No such file" }); };
  try {
    const found = board.attachment(id);
    const store = board.files();
    if (!found || !store || rules.hidden(found.card) || rules.hiddenName(found.file.author)) return miss();
    const on = store.pathOf(found.card.uuid, id);
    if (!on || on.size !== found.file.size) return miss();
    // O_NOFOLLOW is undefined on Windows (the flag is then 0): there the isFile and size checks below stand alone (docs/design/task-board.md).
    const fh = await openFile(on.path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    let bytes: Buffer;
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size !== found.file.size) return miss();
      bytes = await fh.readFile();
    } finally { await fh.close().catch(() => {}); }
    const { file } = found;
    const inline = INLINE_MIME.has(file.mime);
    res.setHeader("Content-Type", inline ? file.mime : file.mime.startsWith("text/") ? "text/plain; charset=utf-8" : "application/octet-stream");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(wellFormed(file.name))}`);
    res.setHeader("Content-Length", bytes.length);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.writeHead(200);
    res.end(bytes);
  } catch { miss(); }
}

/** A notice that has not been handed to delivery this long after its comment is lost (the fleet stopped while it was gathering it). */
const WAKE_LOST_MS = 2 * 60_000;

/**
 * How far a comment's news got for one instance, as the card page shows it (docs/design/task-board.md, "Comment status"): what the
 * board kept with the comment (`wakes`) and what the delivery outbox says of the notice that carried it. `sending`: gathered, not yet
 * handed over (10 s); `queued`: handed over, the instance has not taken it (offline, paused, busy); `delivered`: put to the
 * instance; `read`: its transcript shows it took it up; `failed` / `uncertain` / `withdrawn`: the delivery failed, could not be
 * confirmed, or was dropped because the card changed again; `skipped`: not sent, `skip` says why. Whether the instance is working
 * on it or has answered is the page's to say (it has the instance's state and the comments). No text, no key, no delivery id.
 */
export interface WakeView {
  to: string;
  why: EntryWake["why"];
  state: "sending" | "queued" | "delivered" | "read" | "failed" | "uncertain" | "withdrawn" | "skipped" | "unknown";
  skip?: WakeSkip;
  /** M-3908: why a `failed` notice failed (the outbox's category, never its recorded text). */
  failure?: import("./delivery-outbox.js").NoticeFailure;
  /** When the comment was routed. */
  at: string;
  /** When the instance took it up (read). */
  readAt?: string;
}
/** The person's unread, by card number (the board's `unreadFor`), without a card the viewer may not see. */
function unreadBody(board: TaskBoard, person: { name: string; key?: string }, gone: ((name: string) => boolean) | undefined, hidden: (c: NonNullable<ReturnType<TaskBoard["findCard"]>>) => boolean): { total: number; cards: Record<string, { n: number; reasons: string[]; entries: number[]; at: string; by: string }> } {
  const cards: Record<string, { n: number; reasons: string[]; entries: number[]; at: string; by: string }> = {};
  for (const u of board.unreadFor(person, gone).cards) {
    const card = board.findCard(u.id);
    if (!card || hidden(card)) continue;
    cards[u.id] = { n: u.n, reasons: u.reasons, entries: u.entries, at: u.at, by: u.by };
  }
  return { total: Object.keys(cards).length, cards };
}

/** A card's comments with the status of those written for instances (`wakeViews`); a comment nobody was meant to hear is as it was. */
function withWakeViews<E extends { id: number; deleted?: unknown }>(comments: E[], stored: ReadonlyMap<number, EntryWake[]>, ctx: WebApiContext, hiddenName: (n: string) => boolean): Array<E & { wakes?: WakeView[] }> {
  if (!stored.size) return comments;
  // Each notice once (a gathered window of comments shares one), and none whose comment shows a skip (wakeViews reads no key for it).
  const keys = [...new Set([...stored.values()].flat().flatMap((w) => (w.key && !w.skip ? [w.key] : [])))];
  const progress = keys.length ? ctx.taskWakeProgress?.(keys) ?? new Map() : new Map();
  const now = Date.now();
  return comments.map((e) => {
    const list = stored.get(e.id);
    if (!list || e.deleted) return e;
    const views = wakeViews(list.filter((w) => !hiddenName(w.to)), progress, now);
    return views.length ? { ...e, wakes: views } : e;
  });
}

/** How far one notice got, from what the board kept (`key` / `skip`, when it was routed) and what the delivery outbox says of it. */
function noticeState(w: { at: string; key?: string; skip?: WakeSkip }, progress: ReadonlyMap<string, import("./delivery-outbox.js").NoticeProgress>, now: number): Pick<WakeView, "state" | "skip" | "readAt" | "failure"> {
  if (w.skip) return { state: "skipped", skip: w.skip };
  if (!w.key) return now - Date.parse(w.at) > WAKE_LOST_MS ? { state: "skipped", skip: "lost" } : { state: "sending" };
  const p = progress.get(w.key);
  if (!p) return { state: "unknown" };
  switch (p.state) {
    case "delivered": return p.consumedAt ? { state: "read", readAt: p.consumedAt } : { state: "delivered" };
    case "failed": return { state: "failed", ...(p.failure ? { failure: p.failure } : {}) };
    case "uncertain": return { state: "uncertain" };
    case "cancelled": return { state: "withdrawn" };
    default: return { state: "queued" };
  }
}

export function wakeViews(wakes: ReadonlyArray<EntryWake>, progress: ReadonlyMap<string, import("./delivery-outbox.js").NoticeProgress>, now: number): WakeView[] {
  return wakes.map((w): WakeView => ({ to: w.to, why: w.why, at: w.at, ...noticeState(w, progress, now) }));
}

/**
 * A card handed to the instance that works it next, as the card page shows it (docs/design/task-board.md, "Handoffs"): the card, the
 * instance, why (`ready`: everything it waited for is done; `assigned`), the card whose finishing readied it, when — and how far the notice
 * got, in `wakeViews`' words (`state`, `skip`, `readAt`). No key, no delivery id, no text of the notice.
 */
export interface HandoffView extends Pick<WakeView, "state" | "skip" | "readAt" | "at" | "to"> {
  /** The handoff's own number (the page's key for it), not a card's. */
  id: number;
  card: string;
  why: HandoffWhy;
  after: string | null;
}

export function handoffViews(list: ReadonlyArray<Handoff>, progress: ReadonlyMap<string, import("./delivery-outbox.js").NoticeProgress>, now: number): HandoffView[] {
  return list.map((h): HandoffView => {
    // (M-3908's `failure` is the comment status's: a hand-over says only that it failed.)
    const { failure: _failure, ...state } = noticeState(h, progress, now);
    return { id: h.id, card: h.card, to: h.to, why: h.why, after: h.after, at: h.at, ...state };
  });
}

/**
 * A card's handoffs (its own and, for a main task, those of its sub tasks) with how far each notice got — for a session that can write, never of an
 * instance kept out of sight; the card whose finishing readied one (`after`) is numbered only if the viewer may see it (`hiddenCode`: a card kept out of
 * sight reads as none, and the page says "S-2 can start" instead of "S-1 done").
 */
export function withHandoffViews(board: TaskBoard, ref: string, children: ReadonlyArray<{ uuid: string }>, ctx: WebApiContext, hiddenName: (n: string) => boolean, hiddenCode: (code: string) => boolean = () => false): HandoffView[] {
  // The card read already has its sub tasks (with their uuids): only the card itself is looked up.
  const own = board.findCard(ref);
  const uuids = [...(own ? [own.uuid] : []), ...children.map((c) => c.uuid)];
  const list = board.handoffsOf(uuids).filter((h) => !hiddenName(h.to)).map((h) => (h.after && hiddenCode(h.after) ? { ...h, after: null } : h));
  if (!list.length) return [];
  // Each notice once (one notice can carry several hand-overs), and none whose hand-over shows a skip (handoffViews reads no key for it), as withWakeViews.
  const keys = [...new Set(list.flatMap((h) => (h.key && !h.skip ? [h.key] : [])))];
  const progress = keys.length ? ctx.taskWakeProgress?.(keys) ?? new Map() : new Map();
  return handoffViews(list, progress, Date.now());
}

function boardError(res: ServerResponse, err: unknown): void {
  if (res.headersSent) return;
  if (err instanceof TaskBoardError) {
    const status = err.code === "not_found" ? 404 : err.code === "forbidden" ? 403 : err.code === "conflict" ? 409 : 400;
    json(res, status, { error: err.message, code: err.code, ...(err.key ? { key: err.key, args: err.args } : {}) });
    return;
  }
  json(res, 400, { error: (err as Error).message });
}

/**
 * One board write from the dashboard: the body read and checked, the request still allowed, the person asked for
 * again now the body is in (#1827), then the write as that person. The board's own routes take a signed-in session
 * only (instances use their task tool, scripts the old /ui/tasks routes).
 */
function boardWrite<T>(
  req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, board: TaskBoard, schema: z.ZodType<T>,
  write: (body: T, person: BoardActor) => unknown | Promise<unknown>,
): void {
  void (async () => {
    try {
      const body = await parseBody(req);
      if (!permitWebContinuation(req, res, ctx)) return;
      const parsed = parseOrReject(schema, body, res);
      if (!parsed) return;
      const person = webPersonOr401(req, res, url, ctx);
      if (!person) return;
      const actor = boardActor(req, url, ctx, person);
      if (actor.kind !== "person") { json(res, 403, { error: "The task board takes changes from a signed-in dashboard", code: "forbidden", key: "signed_in_only" }); return; }
      const out = await write(parsed, actor);
      if (!res.writableEnded) json(res, 200, out);
    } catch (err) {
      if (!res.writableEnded) boardError(res, err);
    }
  })();
}

/** #1827: what the page's profile card reads — the name they chose (or null), the one in use, and how agents know them. */
function profileBody(p: WebPerson): Record<string, unknown> {
  return { name: p.set ? p.name : null, shown: p.name, id: p.userId, bound: p.bound, ...(p.platformName !== undefined ? { platform_name: p.platformName } : {}) };
}

/** #1823: an SSE frame with the server's clock (no id: it is not a message, and a reconnect gets a fresh one). */
function sseClock(): string { return `event: clock\ndata: ${JSON.stringify({ now: Date.now() })}\n\n`; }

/**
 * Handle a Web UI request. Returns true if handled, false to pass through.
 */
/**
 * #1956: the status the SSE heartbeat sends, built once per tick for every open stream instead of once per stream.
 * Every open dashboard tab sent its own heartbeat every 10 s, each rebuilding and serializing the whole fleet's status
 * on the fleet's loop (#1235): T tabs cost T builds. Now one timer per server ticks for all of them:
 *   - each stream's own check runs first (its session, a guest's exact session); one that fails is closed, as before;
 *   - if any stream is left, the status is built once (measured as web.sseStatus);
 *   - the admin frame is serialized once; a guest's frame is projected per scope (guestStatus) from that same build,
 *     never from another stream's frame.
 * A stream's first frame (on connecting) is still its own build.
 */
interface StatusTickStream {
  /** Whether it may still be sent to: false when it was just closed. */
  alive(): boolean;
  /** A guest's scope, read at the tick; null for an admin's stream (the whole status). */
  scope: (() => ReadonlySet<string>) | null;
  /** M-5149: this stream's own frame for the status (changes since its last one); null: the frame every other gets. */
  own(status: unknown): string | null;
  write(frame: string): void;
}
const statusTicks = new WeakMap<WebApiContext, { streams: Set<StatusTickStream>; timer: ReturnType<typeof setInterval> | null }>();
function subscribeStatusTick(ctx: WebApiContext, stream: StatusTickStream): () => void {
  let tick = statusTicks.get(ctx);
  if (!tick) statusTicks.set(ctx, tick = { streams: new Set(), timer: null });
  const t = tick;
  t.streams.add(stream);
  t.timer ??= setInterval(() => statusTick(ctx, t), ctx.sseHeartbeatMs ?? SSE_HEARTBEAT_MS);
  return () => {
    t.streams.delete(stream);
    if (!t.streams.size && t.timer) { clearInterval(t.timer); t.timer = null; }
  };
}
function statusTick(ctx: WebApiContext, t: { streams: Set<StatusTickStream> }): void {
  const live = [...t.streams].filter((s) => s.alive());
  if (!live.length) return;
  let status: unknown, admin: string | null = null;
  const guests = new Map<string, string>();
  try { status = measureSyncWork("web.sseStatus", () => recentUiStatus(ctx)); }
  catch { return; }                                           // nothing to send this tick; the next one tries again
  const frameFor = (s: StatusTickStream): string => {
    if (!s.scope) return admin ??= `event: status\ndata: ${JSON.stringify(status)}\n\n`;
    const scope = s.scope(), key = [...scope].sort().join("\u0000");
    let frame = guests.get(key);
    if (frame === undefined) guests.set(key, frame = `event: status\ndata: ${JSON.stringify(guestStatus(status, scope))}\n\n`);
    return frame;
  };
  for (const s of live) {
    let frame: string;
    try { frame = (s.scope ? null : s.own(status)) ?? frameFor(s); } catch { continue; }
    s.write(frame);
  }
}

export function handleWebRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: WebApiContext,
): boolean {
  const path = url.pathname;
  const method = req.method ?? "GET";
  // M-4320 (#5053): the Fleet's Muse door — MCP over HTTPS for one bound
  // owner token. Local dashboard and the fixed (named) public link only; a
  // quick tunnel is answered 404 as if the route did not exist.
  if (method === "POST" && path === "/mcp/fleet") {
    res.setHeader("Cache-Control", "no-store");
    const gw = gatewayRequestContext(req);
    if (gw && !gw.named) { json(res, 404, { error: "not_found" }); return true; }
    if (!ctx.museDoorService || !ctx.museDoorOwnerCurrent) { json(res, 503, { error: "muse_door_unavailable" }); return true; }
    void (async () => {
      const tokens = new MuseDoorTokens(ctx.dataDir);
      const bearer = museDoorBearer(req.headers.authorization);
      const link = gw ? { named: gw.named === true, isCurrent: gw.isCurrent } : null;
      const bindingOk = (record: { personId: string }) => checkMuseDoorBinding(record as never, {
        isOwnerAdmin: (userId, adapterId) => ctx.museDoorOwnerCurrent!(userId, adapterId),
        isSessionLive: (handle) => !!ctx.webSessions?.findByHandle(handle),
      });
      const refused = () => {
        if (res.destroyed) return;
        res.setHeader("WWW-Authenticate", `Bearer realm="fleet-muse-door"`);
        json(res, 401, { error: "invalid_token", message: "Create a new token in Settings › Access & security › Personal assistant." });
      };
      if (!checkMuseDoorCall(tokens, bearer, link, bindingOk)) { refused(); return; }
      let message: unknown;
      try { message = await readMuseDoorMessage(req); }
      catch (err) {
        if (!res.destroyed) json(res, err instanceof MuseDoorBodyError ? err.status : 400,
          { error: err instanceof Error ? err.message : "muse_door_bad_request" });
        return;
      }
      const record = checkMuseDoorCall(tokens, bearer, link, bindingOk);
      if (!record || !bearer) { refused(); return; }
      // M-4357: this request's authority, re-read live: after the wait for the service, before and after the call,
      // and inside a send's handoff. The live token ids are read when the service cache changes, not before the wait.
      const authorized = () => checkMuseDoorCall(tokens, bearer, link, bindingOk)?.id === record.id;
      const liveIds = () => new Set(tokens.list().filter(t => t.revokedAt === null).map(t => t.id));
      const via = museDoorVia(record, tokens, bearer, bindingOk);
      const service = await ctx.museDoorService!(record.id, liveIds, via);
      if (res.destroyed) return;
      if (!authorized()) { refused(); return; }
      if (!service) { json(res, 503, { error: "muse_door_unavailable" }); return; }
      // M-4378: any door request that gets this far (tools/list included) shows in Settings as the token's last use —
      // after the last authority check and a usable service, so a request refused after its waits records nothing.
      // Throttled in markUsed; a failed write never stops the request.
      try { tokens.markUsed(record.id); } catch { /* the token file could not be written: the request goes on */ }
      const startAgent = ctx.museDoorStartAgent
        ? (args: unknown, current: () => boolean) => ctx.museDoorStartAgent!(record.id, record.personLabel, { user: via.user, userId: via.userId, source: via.source }, args, current)
        : undefined;
      const connection = new AbortController();
      res.once("close", () => connection.abort());
      const answer = await answerMuseDoor(service, { record, current: authorized, startAgent, signal: connection.signal }, message, ctx.museDoorDefaultAgent?.() ?? MUSE_DOOR_DEFAULT_AGENT);
      if (res.destroyed) return;
      if (!answer) { res.writeHead(202); res.end(); return; }
      json(res, 200, answer);
    })().catch(() => { if (!res.headersSent && !res.destroyed) json(res, 500, { error: "muse_door_failed" }); });
    return true;
  }
  if (path === "/ui/host-history") {
    res.setHeader("Cache-Control", "private, no-store");
    const auth=()=>evaluateWebRequest(req as unknown as WebGateRequest,url,ctx.webToken??null,ctx.webSessions,{touch:false});
    const who=auth();
    if(who.kind!=="allow"||who.via!=="session"||who.session.tier!=="admin"){json(res,403,{error:"admin_session_required"});return true;}
    const range=url.searchParams.get('range'),series=url.searchParams.getAll('series');
    try{
      if(method!=="GET"||url.search.length>4096||url.searchParams.getAll('range').length!==1||[...url.searchParams.keys()].some(k=>k!=='range'&&k!=='series'))throw Error();
      historyQuery(range,series,Date.now());
    }catch{json(res,400,{error:"invalid_history_query"});return true;}
    if(!ctx.hostHistoryQuery){json(res,503,{error:"history_unavailable"});return true;}
    void Promise.resolve().then(()=>ctx.hostHistoryQuery!(range,series)).then(answer=>{
      if(res.destroyed)return;
      const current=auth();
      if(current.kind!=="allow"||current.via!=="session"||current.session.tier!=="admin"||current.session.idHash!==who.session.idHash){json(res,403,{error:"admin_session_required"});return;}
      json(res,200,answer);
    },()=>{if(!res.destroyed)json(res,503,{error:"history_unavailable"});});
    return true;
  }
  if(path==='/ui/host-alert-action'){
    res.setHeader('Cache-Control','private, no-store');
    const auth=()=>evaluateWebRequest(req as unknown as WebGateRequest,url,ctx.webToken??null,ctx.webSessions,{touch:false});
    const who=auth();if(who.kind!=='allow'||who.via!=='session'||who.session.tier!=='admin'){json(res,403,{error:'admin_session_required'});return true;}
    if(method!=='POST'||url.search){json(res,400,{error:'invalid_host_alert_action'});return true;}
    void readBoundedWebBody(req,2048).then(async bytes=>{
      const current=()=>{const value=auth();return value.kind==='allow'&&value.via==='session'&&value.session.tier==='admin'&&value.session.idHash===who.session.idHash;};
      if(!current())return json(res,403,{error:'admin_session_required'});
      let input:any;try{input=JSON.parse(bytes.toString('utf8'));}catch{return json(res,400,{error:'invalid_host_alert_action'});}
      if(!input||Array.isArray(input)||Object.keys(input).some(k=>!['key','revision','snoozeMs'].includes(k))||typeof input.key!=='string'||!/^[a-zA-Z0-9:_-]{1,128}$/.test(input.key)||!Number.isSafeInteger(input.revision)||input.revision<1||(input.snoozeMs!==undefined&&(!Number.isSafeInteger(input.snoozeMs)||input.snoozeMs<60000||input.snoozeMs>86400000)))return json(res,400,{error:'invalid_host_alert_action'});
      const ok=await ctx.hostAlertAction?.(input.key,input.revision,'web:'+who.session.idHash,input.snoozeMs);
      if(!current())return json(res,403,{error:'admin_session_required'});
      json(res,ok?200:409,{ok:!!ok,...(!ok?{error:'host_alert_stale'}:{})});
    }).catch(()=>{if(!res.headersSent)json(res,503,{error:'host_alert_unavailable'});});return true;
  }
  if (["/preview", "/preview/bundle", "/preview/status"].includes(path)) {
    void dashboardPreview(req, res, url, ctx, () => recentUiStatus(ctx));
    return true;
  }
  if (path === "/ui/host-health") {
    res.setHeader("Cache-Control", "private, no-store");
    const who = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, {touch:false});
    if (who.kind !== "allow" || who.via !== "session" || who.session.tier !== "admin") { json(res,403,{error:"admin_session_required"}); return true; }
    if (method !== "GET" || [...url.searchParams.keys()].some(k=>k!=="agentOffset") || url.searchParams.getAll("agentOffset").length>1 || !/^(?:0|50|100)$/.test(url.searchParams.get("agentOffset")??"0")) { json(res,400,{error:"invalid_host_health_request"}); return true; }
    if (!ctx.hostHealthSnapshot) { json(res,503,{error:"host_monitoring_unavailable"}); return true; }
    json(res,200,ctx.hostHealthSnapshot(Number(url.searchParams.get("agentOffset")??0))); return true;
  }
  // M-5908: Fleet → Skills, read-only. An administrator's session only, as the Files panel: never a guest or a header token
  // (an agent can hold one). No path is taken: a skill's text is found by what the list itself named.
  if (path === "/ui/skills" || path === "/ui/skills/text") {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const admin = () => {
      const who = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      return who.kind === "allow" && who.via === "session" && who.session.tier === "admin" ? who.session.handle : null;
    };
    const mine = admin(), wanted = path === "/ui/skills" ? [] : ["skill", "version"], given = [...url.searchParams.keys()];
    if (!mine) { json(res, 403, { error: "admin_session_required" }); return true; }
    if (method !== "GET" || given.length !== wanted.length || wanted.some((k) => !url.searchParams.get(k) || url.searchParams.get(k)!.length > 300)) { json(res, 400, { error: "invalid" }); return true; }
    const inventory = ctx.skillInventory ?? hostSkills, agents = skillAgents(ctx);
    void (async () => {
      const text = wanted.length ? await inventory.text(agents, url.searchParams.get("skill")!, url.searchParams.get("version")!) : null;
      const body = text ?? await inventory.list(agents);
      // The session may have ended while the folders were read.
      if (admin() !== mine) { json(res, 403, { error: "admin_session_required" }); return; }
      json(res, !text || text.ok ? 200 : text.reason === "not_found" ? 404 : text.reason === "changed" ? 409 : 403, text && !text.ok ? { error: text.reason } : text ? { text: (text as { text: string }).text } : body);
    })().catch(() => { if (!res.headersSent) json(res, 503, { error: "skills_unavailable" }); });
    return true;
  }
  // Auth check for all /ui routes. Defence in depth behind the fleet-manager
  // gate: the same session cookie or header token, and an unset token closes
  // the panel instead of comparing null against a missing credential.
  if (path.startsWith("/ui")) {
    const approved = isSettingsReplay(req) && method === "POST"
      && (path === "/ui/config" || path === "/ui/instances" || /^\/ui\/instances\/[^/]+\/delete$/.test(path) || HOST_CLI_PATHS.has(path) || isRuntimeCliInstallPath(path))
      ? settingsRequestExecution(req) : undefined;
    if (approved) {
      try { approved.assert(); } catch { json(res, 409, { error: "settings_execution_stale" }); return true; }
    } else if (!isWebRequestAuthorized(req, url, ctx.webToken, ctx.webSessions, { touch: !isPassiveWebRead(method, path) })) {
      json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE });
      return true;
    }
  } else {
    return false;
  }

  // ── Static files ───────────────────────────────────────

  // Native local tools retain their administrator boundary on the shared chat/read/action routes.
  const nativePath=/^\/ui\/(?:chat|instance|cancel|stop|start|restart)\/([^/]+)$/.exec(path);
  let nativeTarget=url.searchParams.get("instance") ?? "";
  if(nativePath){try{nativeTarget=decodeURIComponent(nativePath[1]);}catch{nativeTarget="";}}
  if(isWindowsInstance(ctx.fleetConfig?.instances?.[nativeTarget]) && !nativeCliAuthorization(req,url,ctx)){
    json(res,403,{error:"Windows runtime requires an administrator on the local dashboard"});return true;
  }

  if (handleAgentRuntimeChange(req, res, url, ctx)) return true;
  if (handleRequestContactApi(req,res,url,ctx.requestContactApi)) return true;

  if (ctx.contactPermissions && ctx.writeContactPermissions && ctx.contactAuthorization && ctx.contactAuthorizations && ctx.decideContactAuthorization && ctx.contactActor
    && handleContactAuthorizationApi(req, res, url, ctx as ContactApiHost)) return true;
  if (handleNativeInstanceRequest(req, res, url, ctx)) return true;
  if (handleWindowsCliRequest(req, res, url, ctx)) return true;
  if (handleRuntimeRequest(req, res, url, ctx)) return true;

  // #1408: the app shell, for exactly the paths the classifier names (src/web-shell-routes.ts). One page for every
  // route; the client router mounts the panel. A malformed instance name is a 400, an unknown one is the shell (the
  // panel says "not found"), so the response never tells which names exist.
  const shell = shellRoute(method, path);
  if (shell?.kind === "malformed") { json(res, 400, { error: "invalid instance name" }); return true; }
  // AgEnD Hub P1: the Hub's pages live on a Hub's own listener (slice 1), never on this fleet's: the ordinary not-found.
  if (shell?.kind === "shell" && shell.route.panel === "hub") { json(res, 404, { error: "not found" }); return true; }
  if (shell?.kind === "shell") { serveAppShell(req, res, ctx, "full"); return true; }

  // Serve JS modules
  if (method === "GET" && path.startsWith("/ui/js/")) {
    const fileName = path.slice("/ui/js/".length);
    if (!/^[a-z0-9_-]+\.js$/.test(fileName)) {
      json(res, 400, { error: "Invalid file name" });
      return true;
    }
    // M-3314: /ui/js/v-<V>/… (rewritten to this path before the gate): this process's <V> is kept for good, privately; an
    // older tab's gets the stale-tab answer — once the gate above let the session through, as the plain path.
    const mark = assetVersionMark(req);
    if (mark && !mark.current) {
      if (!existsSync(join(__dirname, "ui", fileName))) { json(res, 404, { error: "File not found" }); return true; }
      answerStaleAsset(res, path); return true;
    }
    try {
      const js = readFileSync(join(__dirname, "ui", fileName), "utf-8");
      // A file rewritten under this running process is not what <V> named (an update or a rollback before its restart).
      if (mark && !assetIntact(fileName, js)) { answerStaleAsset(res, path); return true; }
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      if (mark) res.setHeader("Cache-Control", IMMUTABLE_PRIVATE);
      // #2182: the route worker's own, narrower-reaching policy (ROUTE_WORKER_CSP); every other file keeps the page's.
      if (path === ROUTE_WORKER_PATH) res.setHeader("Content-Security-Policy", ROUTE_WORKER_CSP);
      res.writeHead(200);
      res.end(js);
    } catch {
      json(res, 404, { error: "File not found" });
    }
    return true;
  }

  // #2182: libavoid (libavoid-js, LGPL-2.1-or-later) — the npm package's own two files, unmodified, at a versioned path.
  const vendor = method === "GET" ? libavoidFile(path) : null;
  if (vendor) {
    try {
      const body = readFileSync(vendor.file);
      res.writeHead(200, { "Content-Type": vendor.type, "Cache-Control": "private, max-age=31536000, immutable" });
      res.end(body);
    } catch {
      json(res, 404, { error: "File not found" });
    }
    return true;
  }

  // ── Backend detection ─────────────────────────────────

  // #2072: the model a Settings field offers — the cached catalog of that backend (that instance's account's). Read only.
  if (method === "POST" && path === "/ui/models/refresh") {
    const admission = adminAdmissionOf(req, url, ctx);
    if (!admission) { json(res, 403, { error: "admin_required" }); return true; }
    void (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (adminAdmissionOf(req, url, ctx) !== admission) { json(res, 403, { error: "admin_required" }); return; }
      if (!body || Array.isArray(body) || typeof body !== "object" || Object.keys(body).some(k => !["backend","instance","runtime","machineId","profile"].includes(k))) { json(res, 400, { error: "invalid model target" }); return; }
      const backend = body.backend, instance = body.instance ?? null;
      if (typeof backend !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(backend) || (instance !== null && (typeof instance !== "string" || !isSafeInstanceName(instance)))) { json(res, 400, { error: "invalid model target" }); return; }
      const runtime=body.runtime, machineId=body.machineId, profile=body.profile;
      if(runtime!==undefined && runtime!=="windows" && runtime!=="wsl" || machineId!==undefined && (typeof machineId!=="string" || !/^[a-f0-9-]{36}$/i.test(machineId)) || profile!==undefined && (typeof profile!=="string" || profile!=="" && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profile))) {json(res,400,{error:"invalid model target"});return;}
      const target={backend,instance,...(runtime?{runtime:runtime as "windows"|"wsl"}:{}),...(machineId?{machineId:machineId as string}:{}),...(profile!==undefined?{profile:profile as string}:{})};
      let result, fleetAnswered=false;
      try {
        result=await refreshNativeModelCatalog(req,url,ctx,target);
        // Recheck after runtime selection, before any portable probe is admitted.
        if (!permitWebContinuation(req, res, ctx)) return;
        if (adminAdmissionOf(req, url, ctx) !== admission) { json(res, 403, { error: "admin_required" }); return; }
        if(!result){
          if(machineId || !ctx.refreshModelCatalogFor){json(res,503,{error:"model_refresh_unavailable"});return;}
          result=await (profile!==undefined ? ctx.refreshModelCatalogFor(backend,instance,{profile:profile as string}) : ctx.refreshModelCatalogFor(backend,instance));
          fleetAnswered=true;
        }
      } catch {if(!permitWebContinuation(req,res,ctx))return;json(res,503,{error:"model_refresh_unavailable"});return;}
      if (!permitWebContinuation(req, res, ctx)) return;
      if (adminAdmissionOf(req, url, ctx) !== admission) { json(res, 403, { error: "admin_required" }); return; }
      // The refreshed list is shaped as the passive read is (a refresh answered by a computer's own runtime is its own).
      // When the fleet answered, `webCatalog` re-reads the cache the refresh has just written, through the same shaping
      // as GET /ui/models, rather than shaping `result.models`: that list is the flat one (it has lost which tier each
      // model came from, and claude's aliases / [1m] variants are in it), so only the cache read can be grouped right.
      const models = fleetAnswered && Array.isArray(result.models) ? webCatalog(ctx, backend, instance as string | null, typeof profile === "string" ? profile : null, result.models) : result.models;
      // claude with no account list (the refresh could not read it, or the account has none) is answered as GET /ui/models
      // answers it: the documentation's ids, marked unverified — never an empty list that shows nothing to pick.
      if (fleetAnswered && backend === "claude-code" && Array.isArray(models) && models.length === 0) {
        json(res, 200, { backend, ...result, models: documentedClaudeCatalog(ctx), source: "official-catalog" });
        return;
      }
      json(res, 200, { backend, ...result, models });
    })().catch(() => { if (!res.headersSent) json(res, 500, { error: "model_refresh_failed" }); });
    return true;
  }

  // AGEND-163: an agent's portable settings as a file, and the way back. Both only compute (nothing is written: loading a
  // file fills the Settings form, and the person still saves it there), and both are for the admin, as Settings is.
  if (method === "POST" && (path === "/ui/agent-export/build" || path === "/ui/agent-export/parse")) {
    const admission = adminAdmissionOf(req, url, ctx);
    if (!admission) { json(res, 403, { error: "admin_required" }); return true; }
    void (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (adminAdmissionOf(req, url, ctx) !== admission) { json(res, 403, { error: "admin_required" }); return; }
      if (!body || Array.isArray(body) || typeof body !== "object") { json(res, 400, { error: "invalid_request" }); return; }
      if (path === "/ui/agent-export/parse") {
        json(res, 200, parseAgentExport(body.text));
        return;
      }
      const name = body.instance, include = body.include;
      if (typeof name !== "string" || !isSafeInstanceName(name) || !Array.isArray(include) || include.some(g => typeof g !== "string")) { json(res, 400, { error: "invalid_request" }); return; }
      // The agent's own saved settings: `ctx.fleetConfig.instances[name]` has the fleet's defaults merged into it, and an export
      // must hold only what this agent itself sets.
      const inst = Object.hasOwn(ctx.fleetConfig?.instances ?? {}, name) ? ctx.rawInstanceConfig?.(name) : undefined;
      if (!inst) { json(res, 404, { error: "unknown_instance" }); return; }
      json(res, 200, buildAgentExport(name, inst, include as string[]));
    })().catch(() => { if (!res.headersSent) json(res, 500, { error: "agent_export_failed" }); });
    return true;
  }

  if (method === "GET" && path === "/ui/models") {
    const backend = url.searchParams.get("backend") ?? "";
    const instance = url.searchParams.get("instance");
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(backend) || (instance !== null && (instance.length < 1 || instance.length > 256))) { json(res, 400, { error: "backend (and optional instance) required" }); return true; }
    const runtime = url.searchParams.get("runtime"), refresh = url.searchParams.get("refresh");
    const machineId = url.searchParams.get("machineId");
    if (machineId !== null && (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(machineId) || runtime === "wsl")) { json(res,400,{error:"Invalid model runtime machine"});return true; }
    if ((runtime !== null && runtime !== "wsl" && runtime !== "windows") || (refresh !== null && refresh !== "1")) { json(res, 400, { error: "Invalid model catalog options" }); return true; }
    const profile=url.searchParams.get("profile");
    if(profile!==null && profile!=="" && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profile)){json(res,400,{error:"Invalid model account"});return true;}
    if (handleNativeModelCatalog(req, res, url, ctx)) return true;
    const canAnswer = (): boolean => !res.headersSent && !res.destroyed && !res.writableEnded && stillAuthorized(req, res, url, ctx);
    const answer = (): void => answerModelCatalog(res, ctx, backend, instance, profile, canAnswer);
    // An empty (or stale) list is discovered once, bounded, before the answer — the page shows its loading state
    // meanwhile — rather than answered as "no models" until someone presses Refresh. A cached fresh list is answered at once.
    if (!ctx.ensureModelCatalog) { answer(); return true; }
    void (async () => {
      await ctx.ensureModelCatalog?.(backend, instance, profile !== null ? { profile } : undefined);
      if (canAnswer()) answer();
    })().catch(() => { if (canAnswer()) json(res, 503, { error: "model catalog unavailable" }); });
    return true;
  }

  // The effort levels Settings → Runtime & model's dropdown offers for an agent and a (not yet saved) model — the chat chip's list.
  if (method === "GET" && path === "/ui/effort-options") {
    const instance = url.searchParams.get("instance") ?? "", model = url.searchParams.get("model");
    if (!instance || !isSafeInstanceName(instance) || (model !== null && (model.length > 256 || /[\x00-\x1f\x7f]/.test(model)))) { json(res, 400, { error: "instance (and optional model) required" }); return true; }
    if (!Object.hasOwn(ctx.fleetConfig?.instances ?? {}, instance) || !ctx.effortOptionsFor) { json(res, 404, { error: "Not available" }); return true; }
    const { levels, effort, source } = ctx.effortOptionsFor(instance, model || null);
    // `model`: the one saved for the agent (empty: it follows the default), so the page can tell a model it has not saved yet.
    const saved = (ctx.fleetConfig!.instances[instance] as { model?: unknown }).model;
    const savedModel = typeof saved === "string" ? saved : "";
    // M-4466: with none set, the level the running CLI reports (for "Default (high)"); not for a model not saved yet.
    const observed = !effort && (!model || model.trim() === savedModel.trim()) ? ctx.observedEffortFor?.(instance) ?? null : null;
    json(res, 200, { instance, levels, effort, source, model: savedModel, ...(observed ? { observed } : {}) });
    return true;
  }

  if (method === "GET" && path === "/ui/backends") {
    // #2072 (#2098 review P3-3): the backend an agent created with "fleet default" runs, so its model list can be shown.
    const defaultBackend = ctx.fleetConfig?.defaults?.backend ?? "claude-code";
    const BACKENDS: Array<{ name: string; binary: string; deprecated?: boolean }> = [
      { name: "claude-code", binary: "claude" },
      { name: "codex", binary: "codex" },
      { name: "opencode", binary: "opencode" },
      { name: "opencode2", binary: "opencode2" },
      { name: "kiro-cli", binary: "kiro-cli" },
      { name: "antigravity", binary: "agy" },
      { name: "grok", binary: "grok" },
      { name: "muse", binary: "muse" },
    ];
    // #2072: the published availability snapshot — installed, signed in, new enough — when the fleet has one.
    if (ctx.backendAvailabilityRows) {
      const binaryOf = new Map(BACKENDS.map(b => [b.name, b]));
      const backends = ctx.backendAvailabilityRows().filter(r => binaryOf.has(r.backend)).map(r => ({
        name: r.backend, binary: binaryOf.get(r.backend)!.binary, installed: r.state !== "not_installed" && r.path !== null, path: r.path ?? "",
        deprecated: binaryOf.get(r.backend)!.deprecated ?? false, state: r.state, minVersion: r.minVersion, adapters: adaptersForBackend(r.backend), ...(r.state === "unknown" ? { unknown: true } : {}),
      }));
      json(res, 200, { backends, defaultBackend });
      return true;
    }
    // #1490: seven sequential 2 s `execFileSync("which")` calls used to block the event loop here. The shared probe
    // runs `which` as bounded async children and reuses an answer for BINARY_PROBE_TTL_MS. `unknown`: no answer in
    // time (shown as not installed, as the old timeout was).
    void Promise.all(BACKENDS.map(async (b) => {
      const found = await binaryProbe.probe(b.binary);
      const path = found.known ? found.path : null;
      return { name: b.name, binary: b.binary, installed: path !== null, path: path ?? "", deprecated: b.deprecated ?? false, adapters: adaptersForBackend(b.name),
        ...(found.known ? {} : { unknown: true }) };
    })).then(
      (backends) => { if (!res.headersSent) json(res, 200, { backends, defaultBackend }); },
      () => { if (!res.headersSent) json(res, 500, { error: "backend probe failed" }); },
    );
    return true;
  }

  // ── SSE ────────────────────────────────────────────────

  // The same data as the stream, over plain requests, for a path that cannot carry SSE (Cloudflare Quick
  // Tunnels do not; a buffering proxy looks like a mute server). `after` is the same `<boot>-<id>` cursor
  // as the stream's Last-Event-ID, so polling and the stream can take turns without a message twice or
  // a gap — and a cursor from before a fleet restart gets the new process's backlog. No cursor yet (the page
  // has not seen a single stream message): everything still retained, like a restart's backlog, so a message
  // that arrived while the stream was silent is not skipped by the cursor this answer hands out (#1251
  // review). The page keeps one entry per boot+id, so what it already loaded from /ui/history is not doubled.
  if (method === "GET" && path === "/ui/poll") {
    // #1920: a guest's poll is projected for its scope (web-guest-access.ts) — the same rule as its stream.
    const guest = guestRequestOf(req);
    const history = ctx.webChatHistory;
    const after = url.searchParams.get("after");
    const fresh = after === null || after === "";              // a cursor that is not ours in shape still gets nothing
    // S-354 (S-344 F5): the ticks that moved since the page's tick cursor; none yet, or another process's → all of them.
    const ticksSince = history ? history.ticksSince(url.searchParams.get("ticks")) : null;
    if (guest) {
      // #2085 review: with what became the channel's after its cursor (an older row, its copy sent since), once each —
      // replayFor counts a row where it was seen (seenSeq), as for every reader (#1774).
      json(res, 200, guestPollBody(recentUiStatus(ctx), guest.scope(), Date.now(), guest, after, () => {
        if (!history) return [];
        return fresh ? history.after(0) : history.replayFor(parseLastEventId(after));
      }, url.searchParams.get("ticks")));
      return true;
    }
    // The ticks too, so polling never has to re-read a chat's history — that read would count as the person's
    // activity; this poll does not (isPassiveWebRead). #1266: a reply's buttons that ended after the page saw the reply
    // (the message itself is not sent again). #2305: the instance's reactions, likewise (a reaction is no new message).
    // S-354: only those that moved since `ticks`, within the catch-up budget.
    const ticks = tickWindow({
      deliveries: history ? history.deliveries(ticksSince) : [],
      reply_buttons: history ? history.buttonStates(ticksSince) : [],
      reactions: history ? history.reactionStates(ticksSince) : [],
    });
    json(res, 200, {
      status: recentUiStatus(ctx),
      // #2341 review: over the public link, without a summary line that names a card hidden there.
      // M-2260: the newest within the catch-up budget; `truncated` when older ones were left out (the page re-reads its
      // chats' newest history, as a reload would) — never megabytes that a slow link cannot bring in time.
      ...(() => {
        const w = catchUpWindow(history ? visibleMessages(ctx, linkRestricted(req, url, ctx), fresh ? history.after(0) : history.replayFor(parseLastEventId(after))) : []);
        return w.truncated || ticks.truncated ? { messages: w.messages, truncated: true } : { messages: w.messages };
      })(),
      ...ticks.ticks,
      tickCursor: history ? history.tickCursor() : null,
      // And the fleet prompts open on the dashboard (C4): prompt events are stream-only too.
      prompts: webPromptsFor(req, url, ctx),
      // #1386: "Needs you" rides the passive channels only — no endpoint of its own to poll. Over the public link,
      // without the task board's hidden cards (#2306 review).
      needs: visibleNeeds(ctx, linkRestricted(req, url, ctx), contactNeedsFor(req, url, ctx, ctx.needsYouItems?.() ?? [])),
      requestContextCutover: requestContextControlSnapshot(req, url, ctx.requestContextControl),
      // #1577: the newest message this answer accounts for — after a restart, the last restored one until this process
      // records its own (`<boot>-0` would be after(0): the whole restored history again on every poll).
      cursor: history ? history.pollCursor() : null,
      // #1823 (#1830 review): the server's clock now, for the page's poll countdown (a poll's deadline is the server's).
      now: Date.now(),
    });
    return true;
  }

  if (method === "GET" && path === "/ui/events") {
    const overLink = !!gatewayRequestContext(req);
    if (overLink && !namedLinkStream(req, ctx)) { json(res, 404, { error: "Use polling on the public link" }); return true; }
    let open: Set<ServerResponse> | undefined;
    if (overLink) {
      open = linkStreams.get(ctx) ?? new Set();
      linkStreams.set(ctx, open);
      if (open.size >= LINK_STREAMS_MAX) { json(res, 503, { error: "Too many live streams over the public link; this page polls" }); return true; }
      open.add(res);
      // Freed when the response closes, however it ends — even if the setup below throws (Fable on #4116).
      const slots = open;
      res.on("close", () => { slots.delete(res); });
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",   // it carries chat messages: never kept, by a browser or a proxy (M-5190)
      Connection: "keep-alive",
    });
    // #1823 (#1830 review): with the status, the server's clock — now and with every heartbeat — that the page counts a
    // poll down by (one write: the frames a connect sends are unchanged in number).
    // #1920: a guest's stream: its projected status now and with each heartbeat, its replay and ticks as it may see them
    // (§5.2), then only what guestFrameData lets through — no prompts or Needs you.
    const guest = guestRequestOf(req);
    if (guest) { streamGuests.set(res, guest); guest.streamOpened?.(); }
    const seenPrompts = new Set<string>();
    // A snapshot drops claimed cards. A viewer who saw the claim can still receive the authorized result.
    const awaitingPromptResults = new Set<string>();
    const promptsSnapshot = () => {
      const list = webPromptsFor(req, url, ctx);
      seenPrompts.clear();
      for (const p of list) seenPrompts.add(p.nonce);
      return sseFrame("prompts", list);
    };
    let lastPromptsFrame = "";
    if (!guest) streamContactProjection.set(res, (event, value) => {
      if (event === "prompt" || event === "prompt_resolved") {
        const delivery = webPromptDelivery(value);
        const viewer = webPromptViewer(req, url, ctx);
        if (!delivery || !viewer) return undefined;
        const { entry, progress } = delivery;
        const prompt = ctx.projectWebPrompt?.(entry, viewer, event === "prompt_resolved");
        if (!prompt) return undefined;
        if (event === "prompt") {
          seenPrompts.add(prompt.nonce);
          // A push can change what this tab holds between snapshots. The next
          // heartbeat must refresh even if that prompt's access was revoked.
          lastPromptsFrame = "";
          return prompt;
        }
        const { instance, nonce } = prompt;
        const wasOpen = seenPrompts.delete(nonce);
        if (progress === "pending") {
          if (!wasOpen) return undefined;
          awaitingPromptResults.add(nonce);
          if (awaitingPromptResults.size > 1024) awaitingPromptResults.delete(awaitingPromptResults.values().next().value!);
          return { webPrompt: true, instance, nonce };
        }
        const wasClaimed = awaitingPromptResults.delete(nonce);
        if (!wasOpen && !wasClaimed) return undefined;
        return { webPrompt: true, instance, nonce, ...(prompt.kind === "answer" ? webPromptCompletion(entry) : {}) };
      }
      if (event === "request-context-control") return projectRequestContextControl(req, url, ctx.requestContextControl, value) ?? null;
      if (event === "needs") return { items: contactNeedsFor(req, url, ctx,
        (value && typeof value === "object" && Array.isArray((value as { items?: unknown }).items)) ? (value as { items: unknown[] }).items : []) };
      if (event === "contact-auth") {
        const actor = ctx.contactActor?.(req, url);
        if (!actor || !value || typeof value !== "object") return undefined;
        const change = value as { instance?: string; ticketId?: string };
        try {
          if (change.ticketId) ctx.contactAuthorization?.(change.ticketId, actor);
          else if (change.instance) ctx.contactPermissions?.(change.instance, actor);
          else return undefined;
          return value;
        } catch { return undefined; }
      }
      return value;
    });
    // M-5149: `status=changes` — an admin's page that puts the status together itself; `rev`: the one it already has.
    if (!guest && url.searchParams.get("status") === "changes") streamTakesChanges(res, url.searchParams.get("rev"));
    const statusFrame = () => { const status = recentUiStatus(ctx); return (guest ? null : statusFrameFor(res, status)) ?? `event: status\ndata: ${JSON.stringify(guest ? guestStatus(status, guest.scope()) : status)}\n\n`; };
    res.write(`${statusFrame()}${sseClock()}`);
    // An EventSource that reconnects says what it last saw: send what it missed, before anything new.
    // M-4381: within a poll's catch-up budget (CATCH_UP_MAX), the newest; when older ones were left out, `gap` follows
    // them — the page reads its chats' newest history again, as after a truncated poll (M-2260), never a silent hole.
    // M-5149: a page that read its chat before this stream says where that read ended (`after`, as a poll's; `ticks`: its
    // tick cursor), so what was said in between comes now, on the stream itself.
    const read = guest ? null : url.searchParams.get("after");
    const lastSeen = parseLastEventId(req.headers["last-event-id"] ?? read ?? undefined);
    // #5157 review: one `gap` for the connect, after the replay and the deliveries, whichever of them was cut (each gap
    // makes every shown chat read its history again).
    let cut = false;
    if (lastSeen !== null && ctx.webChatHistory) {
      const history = ctx.webChatHistory;
      if (guest) {
        // Its own projection, with no cursor: an admin's ids are not a guest's to hold (it reloads its history instead).
        const w = catchUpWindow(guestMessages(history.replayFor(lastSeen), guest, guest.scope()));
        for (const m of w.messages) res.write(sseFrame("message", m));
        cut ||= w.truncated;
      } else {
        const w = catchUpWindow(history.replayFor(lastSeen));
        for (const m of w.messages) res.write(sseFrame("message", m, history.cursorOf(m)));
        cut ||= w.truncated;
      }
    }
    // Ticks change messages already sent and carry no cursor: every (re)connect gets where each one is now, so a
    // report that fell into a gap is not lost until a reload (#1253 review). No id: it is not a message.
    // M-4381: the most recently moved within the budget, an admin's or a guest's own. When older ones were cut, `gap`
    // follows (#5157 review), as /ui/poll does for its ticks: the chats read their newest history again, which carries
    // where each message is now — a cut tick is never a silent stale state.
    if (ctx.webChatHistory) {
      const ticks = guest ? guestRecentDeliveries(ctx.webChatHistory, guest, guest.scope()) : ctx.webChatHistory.recentDeliveries();
      res.write(`event: deliveries\ndata: ${JSON.stringify(ticks.deliveries)}\n\n`);
      cut ||= ticks.truncated;
      if (read && !req.headers["last-event-id"] && url.searchParams.has("ticks")) {
        const since = ctx.webChatHistory.ticksSince(url.searchParams.get("ticks"));
        const moved = tickWindow({ reply_buttons: ctx.webChatHistory.buttonStates(since), reactions: ctx.webChatHistory.reactionStates(since) });
        for (const u of moved.ticks.reply_buttons) res.write(sseFrame("reply_buttons", u));
        for (const u of moved.ticks.reactions) res.write(sseFrame("reactions", u));
        cut ||= moved.truncated;
      }
    }
    if (cut) res.write(sseFrame("gap", {}));
    // The same for the fleet prompts (C4): one posted, answered or expired during a gap is caught up here.
    if (!guest && ctx.projectWebPrompts) { lastPromptsFrame = promptsSnapshot(); res.write(lastPromptsFrame); }
    // #1386: and "Needs you" as it is now; changes follow as `needs` events.
    if (!guest && ctx.needsYouItems) res.write(`event: needs\ndata: ${JSON.stringify({ items: contactNeedsFor(req, url, ctx, ctx.needsYouItems()) })}\n\n`);
    if (!guest && ctx.requestContextControl) res.write(`event: request-context-control\ndata: ${JSON.stringify(requestContextControlSnapshot(req, url, ctx.requestContextControl) ?? null)}\n\n`);
    ctx.sseClients.add(res);
    // #1956: the heartbeat's status comes from the one build every open stream shares each tick (statusTick), with
    // this stream's own projection; this stream's checks stay its own.
    const unsubscribe = subscribeStatusTick(ctx, {
      // A stream authorized once must not outlive the authorization. Re-checked
      // without counting as activity, or an open tab would keep an idle session
      // alive forever; a revoked, expired or rotated-away session ends here.
      // #2049 review: a guest's stream also needs the exact session that opened it — another cookie on the same request
      // still authenticating does not keep a revoked device's stream (with its scope) alive.
      alive: () => {
        // M-3278: over the fixed link this check also ends the stream once that link is no longer the current one
        // (web-auth refuses a request whose gateway is not current).
        if (isWebRequestAuthorized(req, url, ctx.webToken, ctx.webSessions, { touch: false }) && (!guest || guest.current())) return true;
        // Close the connection too, not just the response: an ended response leaves the socket idle in
        // keep-alive, still held open by whoever's session just ended.
        const socket = req.socket;
        try { res.end(() => socket?.destroy()); } catch { /* already closed */ }
        cleanup();
        return false;
      },
      scope: guest ? () => guest.scope() : null,
      own: (status) => statusFrameFor(res, status),
      write: (frame) => {
        try {
          const currentPrompts = !guest && ctx.projectWebPrompts ? promptsSnapshot() : lastPromptsFrame;
          const changed = currentPrompts !== lastPromptsFrame;
          lastPromptsFrame = currentPrompts;
          res.write(frame + sseClock() + (changed ? currentPrompts : ""));
          if (changed && ctx.needsYouItems) res.write(sseFrame("needs", { items: contactNeedsFor(req, url, ctx, ctx.needsYouItems()) }));
        } catch { cleanup(); }
      },
    });
    let cleanedUp = false;
    const cleanup = (): void => {
      if (cleanedUp) return;
      cleanedUp = true;
      open?.delete(res);
      ctx.sseClients.delete(res);
      unsubscribe();
    };
    // The *response's* `close` is the one that means the stream is over: it fires when the connection
    // goes away or the response is finished. The request's `close` means "the request has been read"
    // — on newer Node that can be as soon as it is consumed, which would drop a live stream from
    // sseClients and stop its session re-check while the response is still open. `error` covers
    // network resets that never deliver a clean FIN. Without these, dead clients accumulate in
    // sseClients and the heartbeat interval keeps firing forever.
    res.on("close", cleanup);
    req.on("error", cleanup);
    res.on("error", cleanup);
    return true;
  }

  // ── Chat history ───────────────────────────────────────

  if (method === "GET" && path === "/ui/history") {
    const instance = url.searchParams.get("instance") ?? "";
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw === null ? 200 : Number(limitRaw);
    if (instance.length === 0 || instance.length > 128 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
      json(res, 400, { error: "instance (1-128 chars) and limit (1-500) required" });
      return true;
    }
    // #1920 §5.2: a guest gets what the channel showed of it, and its own messages (the gate checked the scope).
    const guest = guestRequestOf(req);
    const messages = !ctx.webChatHistory ? [] : guest ? guestHistory(ctx.webChatHistory, instance, limit, guest, guest.scope())
      : visibleMessages(ctx, linkRestricted(req, url, ctx), ctx.webChatHistory.list(instance, limit));
    // #2848: the chat has messages, none of them a guest's to see (all between agents, or kept before they were marked):
    // said, so its empty chat is explained rather than blank. Only that there are some — never how many, or what.
    const allHidden = !!guest && messages.length === 0 && (ctx.webChatHistory?.list(instance, 1).length ?? 0) > 0;
    // M-5149: `status=1` — a page's first read (early-reads.js): with the chat, the status it is drawn with and where both
    // end (a poll's cursors), all of this one instant; its stream then starts from there. Never a guest's: those cursors
    // are not its to hold.
    const status = !guest && url.searchParams.get("status") === "1" ? recentUiStatus(ctx) : null;
    const first = status ? { status, statusRev: statusRevision(status), cursor: ctx.webChatHistory?.pollCursor() ?? null, tickCursor: ctx.webChatHistory?.tickCursor() ?? null } : {};
    // M-5829 (#6100): 7-day typed human message count (capped at 10), for non-guest admins only (never guests).
    const recentUserMessages = !guest && !linkRestricted(req, url, ctx) && ctx.webChatHistory ? ctx.webChatHistory.recentUserMessageCount(instance) : undefined;
    json(res, 200, { messages, resendOwner: webPersonOf(req, url, ctx)?.voterKey ?? null, boot: ctx.webChatHistory?.boot ?? null, lastId: ctx.webChatHistory?.lastId ?? 0, ...first, ...(recentUserMessages !== undefined ? { recentUserMessages } : {}), ...(allHidden ? { allHidden: true } : {}) });
    return true;
  }

  // ── M-3272: scrolling back past the 500-message window (the archive, web-chat-archive.ts) ──
  // GET /ui/history/older?instance=&before=<boot>-<id>&limit=1..100 → { messages, more }: older than `before`, oldest first.
  // GET /ui/history/newer?instance=&after=<boot>-<id>&limit=1..100 → { messages, more }: newer than `after`.
  // GET /ui/history/around?instance=&key=<boot>-<id>&limit=1..100 → { messages, olderMore, newerMore }: a jump's page.
  // An admin's, as /ui/subagents (decision 7933bf90: over the public link too, filtered as /ui/history is — linkRestricted);
  // a guest or a read-only session: 403. A key in neither the window nor the archive: 200 { messages: [], found: false } —
  // an ordinary answer, not an error (#4103: a pin or search jump to a message no longer kept falls back to its copy; a 404
  // was a console error on every such jump).
  const archiveRead = /^\/ui\/history\/(older|newer|around)$/.exec(path);
  if (method === "GET" && archiveRead) {
    if (!adminAdmissionOf(req, url, ctx) || guestRequestOf(req)) { json(res, 403, { error: "admin_only" }); return true; }
    const p = url.searchParams, instance = p.get("instance") ?? "", limit = Number(p.get("limit") ?? 100);
    const key = p.get(archiveRead[1] === "older" ? "before" : archiveRead[1] === "newer" ? "after" : "key") ?? "";
    if (!instance || instance.length > 128 || !safeInstanceSegment(instance) || !/^[0-9a-f]{1,32}-\d{1,15}$/.test(key) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      json(res, 400, { error: "instance, a message key and limit (1-100) required" }); return true;
    }
    const history = ctx.webChatHistory;
    const page = !history ? null : archiveRead[1] === "older" ? history.older(instance, key, limit) : archiveRead[1] === "newer" ? history.newer(instance, key, limit) : history.around(instance, key, limit);
    if (!page) { json(res, 200, { messages: [], more: false, olderMore: false, newerMore: false, found: false }); return true; }
    // M-3278 parity (#4100): what /ui/history shows over the link — an admin sees what it sees directly (linkRestricted).
    json(res, 200, { ...page, messages: visibleMessages(ctx, linkRestricted(req, url, ctx), page.messages) });
    return true;
  }

  // ── #3212 PR 1: Settings → Agents → Accounts (read-only) ─────────────────────────────────
  // Each CLI's default sign-in and credential profiles, who uses them and their weekly usage. Names, states, the masked
  // identity and the host login command (which, as in the sign-in list, names the profile's folder) — no credential or
  // full e-mail: only for the fleet's local admin session — never the public link, a guest, a token or the gateway (the
  // same rule as the sign-in list it extends).
  if (method === "GET" && path === "/ui/accounts") {
    res.setHeader("Cache-Control", "private, no-store");
    // M-3278 (decision 7933bf90): an admin session on any listener, the public link too (temporary or fixed).
    const localAdmin = () => {
      const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      return v.kind === "allow" && v.via === "session" && v.session.tier === "admin" ? v.session : null;
    };
    const who = localAdmin();
    if (!who) { json(res, 403, { error: "accounts_need_a_local_admin" }); return true; }
    if (typeof ctx.accountsView !== "function") { json(res, 404, { error: "not_found" }); return true; }
    void ctx.accountsView().then(view => {
      if (localAdmin()?.handle !== who.handle) { json(res, 403, { error: "accounts_need_a_local_admin" }); return; }
      json(res, 200, accountsViewForKeys(view as AccountsView, usageKeysGeneration(url)));   // #4957: an open tab from before an upgrade
    }, err => { ctx.logger.error({ err: (err as Error).message }, "Accounts view failed"); json(res, 500, { error: "could not read the accounts" }); });
    return true;
  }

  // M-3283: one reply-linked file, for an admin session on any listener. No folder listing or gateway refusal.
  if (method === "GET" && path === "/ui/reply-preview") {
    res.setHeader("Cache-Control", "private, no-store"); res.setHeader("X-Content-Type-Options", "nosniff");
    const admin = () => { const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false }); return v.kind === "allow" && v.via === "session" && v.session.tier === "admin" ? v.session : null; };
    const who = admin(); if (!who) { json(res, 403, { error: "preview_needs_admin" }); return true; }
    const p = url.searchParams, instance = p.get("instance") ?? "", op = p.get("op") ?? "meta";
    const cfg = ctx.fleetConfig?.instances && Object.hasOwn(ctx.fleetConfig.instances, instance) ? ctx.fleetConfig.instances[instance] : undefined;
    if (!cfg) { json(res, 404, { error: "not_found" }); return true; }
    if (cfg.runtime === "windows" || cfg.machine_id) { json(res, 403, { error: "preview_remote_unavailable", message: REMOTE_PREVIEW_REFUSAL }); return true; }
    const offered = () => !isGeneralInstance(ctx.fleetConfig as never, instance) && resolveToolSet(cfg as never, instance) !== "coordinator" && cfg.runtime !== "windows" && !cfg.machine_id;
    if (!offered()) { json(res, 404, { error: "workspace_not_offered" }); return true; }
    if (op !== "meta" && op !== "raw") { json(res, 400, { error: "invalid" }); return true; }
    const wd = String(cfg.working_directory ?? "").replace(/^~(?=$|\/)/, process.env.HOME ?? "~");
    const current = () => admin()?.handle === who.handle && ctx.fleetConfig?.instances[instance] === cfg && String(cfg.working_directory ?? "").replace(/^~(?=$|\/)/, process.env.HOME ?? "~") === wd && offered();
    void (async () => {
      let closeRead: (() => Promise<void>) | undefined;
      try {
        const r = await readReplyPreview(wd, getAgendHome(), p.get("path"), op === "raw", current, req.headers.range);
        if (r.kind === "raw") closeRead = r.close;
        if (!current()) throw new ReplyPreviewError("preview_changed");
        if (r.kind === "meta") { json(res, 200, r.body); return; }
        if (r.mime === "application/pdf") res.setHeader("X-Frame-Options", "SAMEORIGIN");
        res.setHeader("Content-Security-Policy", r.mime === "application/pdf" ? "default-src 'none'; frame-ancestors 'self'" : "default-src 'none'; sandbox");
        res.setHeader("Content-Type", r.mime); res.setHeader("Content-Length", String(r.length)); res.setHeader("Accept-Ranges", "bytes");
        if (r.partial) res.setHeader("Content-Range", `bytes ${r.start}-${r.end}/${r.size}`);
        res.writeHead(r.partial ? 206 : 200);
        await pipeline(r.chunks, res, { end: false }); res.end();
      } catch (error) {
        if (res.headersSent || res.destroyed) { res.destroy(); return; }
        const e = error instanceof ReplyPreviewError ? error : new ReplyPreviewError("unavailable");
        if (e.code === "range_not_satisfiable") res.setHeader("Content-Range", `bytes */${e.size}`);
        json(res, e.code === "not_found" || e.code === "not_a_directory" ? 404 : e.code === "range_not_satisfiable" ? 416 : e.code === "too_large" ? 413 : e.code === "unavailable" ? 503 : 403, { error: e.code });
      } finally { if (closeRead) await closeRead().catch(() => {}); }
    })();
    return true;
  }

  // ── #3153 P1: an agent's Files / Changes (read-only) ─────────────────────────────────
  // The fleet's admin session only (M-3278: the public link's too): never a guest or a token. One
  // agent's own working directory (agent-workspace.ts confines and filters every path); not General or a coordinator
  // (they work in the fleet's own directory), not an agent on another machine.
  if (method === "GET" && path === "/ui/workspace") {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // M-3278 (decision 7933bf90): an admin session on any listener, the public link too (temporary or fixed).
    const localAdmin = () => {
      const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      return v.kind === "allow" && v.via === "session" && v.session.tier === "admin" ? v.session : null;
    };
    const who = localAdmin();
    if (!who) { json(res, 403, { error: "workspace_needs_a_local_admin" }); return true; }
    const p = url.searchParams, instance = p.get("instance") ?? "", op = p.get("op") ?? "";
    const cfg = ctx.fleetConfig?.instances && Object.hasOwn(ctx.fleetConfig.instances, instance) ? ctx.fleetConfig.instances[instance] : undefined;
    if (!cfg) { json(res, 404, { error: "not_found" }); return true; }
    const offered = !isGeneralInstance(ctx.fleetConfig as never, instance) && resolveToolSet(cfg as never, instance) !== "coordinator"
      && cfg.runtime !== "windows" && !(cfg as { machine_id?: unknown }).machine_id;
    if (!offered) { json(res, 404, { error: "workspace_not_offered" }); return true; }
    if (!["changes", "list", "file", "image", "diff", "follow"].includes(op)) { json(res, 400, { error: "op: changes | list | file | image | diff | follow" }); return true; }
    const workDir = String(cfg.working_directory ?? "").replace(/^~(?=$|\/)/, process.env.HOME ?? "~");
    const backend = String(cfg.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code");
    const daemon = ctx.daemons.get(instance);
    void (async () => {
      try {
        const ws = await workspaceRoot(workDir, getAgendHome());
        // The session must still be the same one when the answer goes out (it may have ended while git ran).
        const answer = async () => {
          if (op === "changes") {
            const task = () => {
              const board = ctx.scheduler?.db.board;
              if (!board || taskBoardOffIn(ctx.fleetConfig, instance)) return null;
              const { hidden } = boardHiding(ctx, linkRestricted(req, url, ctx));
              const card = board.inProgress(instance).find(c => !hidden(c));
              return card ? { code: card.code, sha: board.reviewBase(card.uuid, instance, ws.root) } : null;
            };
            const start = task();
            const body = await workspaceChanges(ws, p.get("base") ?? "head", start);
            if (JSON.stringify(start) !== JSON.stringify(task())) throw new WorkspaceError("invalid");
            return { kind: "json" as const, body };
          }
          // M-3765: `ignored=1` lists what git ignores too (each marked); soul.md at the top is listed either way.
          if (op === "list") return { kind: "json" as const, body: await workspaceList(ws, p.get("path") ?? "", { showIgnored: p.get("ignored") === "1" }) };
          if (op === "file") return { kind: "json" as const, body: await workspaceFile(ws, p.get("path")) };
          if (op === "diff") return { kind: "json" as const, body: await workspaceFileDiff(ws, p.get("path")) };
          if (op === "follow") {
            // #3160: this turn's file steps, from the CLI's own record, confined to this folder (outside paths dropped,
            // secret-looking ones marked hidden). Polled by an open panel with Follow on; nothing is pushed.
            const supported = backend === "claude-code" || backend === "codex";
            const d = daemon as { workspaceFollow?: (after: number, turn?: number, scope?: string) => { scope: string; turn: number; steps: FollowStep[]; last: number } } | undefined;
            const after = Number(p.get("after") ?? 0), turnQ = p.get("turn");
            const snap = supported && d && typeof d.workspaceFollow === "function"
              ? d.workspaceFollow(Number.isSafeInteger(after) && after >= 0 ? after : 0, turnQ !== null && /^\d{1,9}$/.test(turnQ) ? Number(turnQ) : undefined, p.get("scope") ?? undefined)
              : { scope: "", turn: 0, steps: [], last: 0 };
            return { kind: "json" as const, body: { supported, running: !!d, scope: snap.scope, turn: snap.turn, last: snap.last, steps: await resolveFollowSteps(ws, snap.steps) } };
          }
          return { kind: "image" as const, body: await workspaceImage(ws, p.get("path")) };
        };
        const out = await answer();
        if (localAdmin()?.handle !== who.handle) { json(res, 403, { error: "workspace_needs_a_local_admin" }); return; }
        const current = ctx.fleetConfig?.instances[instance];
        if (current !== cfg || String(current.working_directory ?? "").replace(/^~(?=$|\/)/, process.env.HOME ?? "~") !== workDir
          || String(current.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code") !== backend
          || current.runtime === "windows" || current.machine_id || isGeneralInstance(ctx.fleetConfig as never, instance)
          || resolveToolSet(current as never, instance) === "coordinator" || (op === "follow" && ctx.daemons.get(instance) !== daemon)) {
          json(res, 403, { error: "workspace_changed" }); return;
        }
        if (op === "follow" && out.kind === "json") {
          const frame = out.body as { supported?: boolean; running?: boolean; scope?: string };
          const live = daemon as { workspaceFollow?: (after: number) => { scope?: string } } | undefined;
          if (frame.supported && frame.running && frame.scope && live?.workspaceFollow?.(0).scope !== frame.scope) {
            json(res, 403, { error: "workspace_changed" }); return;
          }
        }
        if (out.kind === "image") {
          res.writeHead(200, { "Content-Type": out.body.mime, "Content-Length": String(out.body.bytes.length), "Content-Security-Policy": "default-src 'none'; sandbox" });
          res.end(out.body.bytes);
          return;
        }
        json(res, 200, out.body);
      } catch (err) {
        if (err instanceof WorkspaceError) { json(res, err.code === "not_found" || err.code === "not_a_directory" ? 404 : 403, { error: err.code }); return; }
        ctx.logger.error({ err: (err as Error).message, instance }, "Workspace read failed");
        json(res, 500, { error: "could not read the folder" });
      }
    })();
    return true;
  }

  // ── #1218: the Log tab ─────────────────────────────────
  // An instance's steps, read on demand from its own transcript (log-service.ts). Read-only, and offered on the public
  // link on purpose (the user's decision): the same masking applies to every viewer. Passive (web-auth.ts).


  // Deliberately absent from guest, View and Hub projections. M-3278 (decision 7933bf90): an admin session reads it over
  // the public link too (temporary or fixed).
  if (method === "GET" && path === "/ui/subagents") {
    const admission = adminAdmissionOf(req, url, ctx), name = url.searchParams.get("instance") ?? "";
    if (!admission || guestRequestOf(req)) { json(res, 403, { error: "admin_only" }); return true; }
    if (!name || name.length > 128 || !safeInstanceSegment(name)) { json(res, 400, { error: "invalid instance" }); return true; }
    if (!ctx.subagentRuns) { json(res, 404, { error: "not available" }); return true; }
    void ctx.subagentRuns(name).then(answer => {
      if (res.destroyed) return;
      if (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req)) { json(res, 403, { error: "admin_only" }); return; }
      if (answer.status === "busy") { res.setHeader("Retry-After", "2"); json(res, 429, { error: "busy" }); return; }
      json(res, 200, answer);
    }).catch(() => { if (!res.destroyed) json(res, 503, { error: "unavailable" }); });
    return true;
  }

  if (method === "GET" && path === "/ui/steps") {
    const p = url.searchParams;
    const instance = p.get("instance") ?? "";
    const num = (k: string): number | undefined | null => {
      const v = p.get(k);
      if (v === null) return undefined;
      const n = Number(v);
      return /^\d{1,15}$/.test(v) && Number.isSafeInteger(n) ? n : null;
    };
    const after = num("after"), before = num("before"), ev = num("ev"), limit = num("limit");
    const key = p.get("key");
    if (!instance || instance.length > 128 || after === null || before === null || ev === null || limit === null
      || (limit !== undefined && (limit < 1 || limit > 200)) || (key !== null && !/^\d{1,20}-\d{1,20}$/.test(key))) {
      json(res, 400, { error: "instance (1-128 chars); after, before, ev: offsets; limit 1-200; key: <dev>-<ino>" });
      return true;
    }
    if (!ctx.logSteps) { json(res, 404, { error: "not available" }); return true; }
    // AGEND-181: thinking only for an admin session, decided here — never a guest or a View projection, whatever the query
    // says (M-3278: the public link's admin session too). The service makes none otherwise (its parser is not asked).
    // AGEND-197: the chat's activity block (chat=1) is for the same viewer and no other: a refusal here, not a hidden block.
    const admission = adminAdmissionOf(req, url, ctx);
    const admin = !!admission && !guestRequestOf(req);
    const chat = p.get("chat") === "1";
    if (chat && !admin) { json(res, 403, { error: "admin_only" }); return true; }
    const thinking = p.get("thinking") === "1" && admin;
    // The answer buttons of an ACP permission request are a local fleet admin's alone (never a guest or the public link): decided from this call, never from the query.
    const localAdmin = admin && !gatewayRequestContext(req);
    const read = localAdmin && ctx.logStepsAsAdmin ? ctx.logStepsAsAdmin.bind(ctx) : ctx.logSteps.bind(ctx);
    read(instance, {
      ...(chat ? { chat: true } : {}),
      ...(thinking ? { thinking: true } : {}),
      ...(after !== undefined ? { after } : {}), ...(before !== undefined ? { before } : {}), ...(ev !== undefined ? { ev } : {}),
      ...(limit !== undefined ? { limit } : {}), ...(key !== null ? { key } : {}),
      skip: p.get("skip") === "1", watch: p.get("watch") === "1",
    }).then(answer => {
      if (res.destroyed) return;
      // Prism #3709 R1: the transcript read is asynchronous — an admin session revoked, or the web token rotated, while it
      // ran must not receive the private steps (the chat's block, thinking) it was admitted for. Asked again here, as
      // /ui/subagents does; the Log tab's own read (no chat, no thinking) is not private and is left as it was.
      if ((chat || thinking) && (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req))) {
        json(res, 403, { error: "admin_only" }); return;
      }
      if (answer === null) json(res, 404, { error: `Instance not found: ${instance}` });
      else json(res, 200, answer);
    }).catch(err => {
      ctx.logger.error({ err: (err as Error).message, instance }, "Log steps read failed");
      json(res, 500, { error: "could not read the steps" });
    });
    return true;
  }

  // ── #3731: answer an ACP instance's permission request, by the step id AgEnD gave it ──
  // A fleet admin's only: never a guest, never over the public link (a Hub gateway request). The runner accepts only a step that still waits and
  // was asked by the agent process running now (review must-fix 2); the agent's own JSON-RPC request id is never accepted here.

  if (method === "POST" && path === "/ui/permission") {
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        if (adminAdmissionOf(req, url, ctx) === null || gatewayRequestContext(req) || guestRequestOf(req)) { json(res, 403, { error: "admin_only" }); return; }
        const instance = typeof body.instance === "string" ? body.instance : "";
        const stepId = typeof body.step_id === "string" ? body.step_id : "";
        const decision = body.decision;
        if (!instance || instance.length > 128 || !stepId || stepId.length > 64 || (decision !== "allow" && decision !== "deny" && decision !== "cancel")) {
          json(res, 400, { error: "instance, step_id and decision (allow | deny | cancel) are required" });
          return;
        }
        if (!ctx.answerAcpPermission) { json(res, 404, { error: "not available" }); return; }
        const problem = ctx.answerAcpPermission(instance, stepId, decision);
        if (problem) { json(res, 409, { error: problem }); return; }
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 400, { error: (err as Error).message });
      }
    })();
    return true;
  }

  // ── Send message ───────────────────────────────────────

  if (method === "POST" && path === "/ui/resend") {
    void handleResendMessage(req, res, ctx).catch(() => { if (!res.destroyed && !res.headersSent) json(res, 503, { error: "Resend unavailable" }); });
    return true;
  }

  if (method === "POST" && path === "/ui/send") {
    handleSendMessage(req, res, ctx);
    return true;
  }

  // #3731: "Send now" on a message that waits for the running turn — interject it instead of leaving it in the queue.
  // Never over the public link (Hub gateway request, matching /ui/permission), never for guests, and author-or-admin only (must-fix 3, including sub-topic chats).
  // When the runner is absent or stopped, answers not_queued without buffering anything for later replay (§4).
  if (method === "POST" && path === "/ui/send-now") {
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const instance = body && typeof body.instance === "string" ? body.instance : "", messageId = body && typeof body.messageId === "string" ? body.messageId : "";
      if (!instance || instance.length > 128 || !safeInstanceSegment(instance) || !/^web-[A-Za-z0-9_-]{4,80}$/.test(messageId)) { json(res, 400, { error: "instance and messageId (a web message's) are required" }); return; }
      const guest = guestRequestOf(req);
      if (guest) { json(res, 403, { error: "guest_no_commands" }); return; }
      if (gatewayRequestContext(req)) { json(res, 403, { error: "not_over_public_link" }); return; }
      const person = webPersonOf(req, url, ctx);
      if (!person) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
      const instCfg = ctx.fleetConfig && Object.hasOwn(ctx.fleetConfig.instances, instance) ? ctx.fleetConfig.instances[instance] : undefined;
      if (isWindowsInstance(instCfg) || pairedLinux(instCfg) || !ctx.sendQueuedNow) { json(res, 404, { error: "not available for this agent" }); return; }
      const closed = subTopicClosedRefusal(ctx, instance);
      if (closed) { json(res, 409, { error: closed.error, code: closed.code }); return; }
      const row = ctx.webChatHistory?.findByMessageId(instance, messageId);
      // Only a message of this chat that still waits: one that went meanwhile (the turn ended, it was delivered) is not sent again.
      if (!row || row.role !== "user" || row.delivery !== "queued") { json(res, 200, { sent: false, reason: "not_queued" }); return; }
      // #3731 review must-fix 3: Send now is the message's author's, or a fleet admin's — never another member's (applies to sub-topic child chats too).
      // In a restricted Classic room, non-admin Send now is refused just like non-admin /steer so it cannot bypass room restrictions.
      const admin = adminAdmissionOf(req, url, ctx) !== null;
      if (!admin && ctx.classicContactRestricted?.(instance) === true) { json(res, 403, { error: "restricted_room" }); return; }
      const author = row.from ? row.from === person.voterKey : !person.bound && row.sender === person.name;
      if (!author && !admin) { json(res, 403, { error: "not_your_message" }); return; }
      const steer = ctx.sendQueuedNow(instance, messageId, admin);
      if (steer === null) { json(res, 200, { sent: false, reason: "not_queued" }); return; }
      if (steer === "held" || steer === "held_unverified") { json(res, 200, { sent: false, reason: steer, steer }); return; }
      json(res, 200, { sent: true, ...(steer === "idle" ? {} : { steer }) });
    })().catch((err) => { ctx.logger.error({ err }, "send-now failed"); if (!res.headersSent) json(res, 500, { error: "send-now failed" }); });
    return true;
  }

  // M-4302 P2 (§4.2): the web chat's answer to an agent's ask — the person asked, web-verified; the id in the body.
  if (method === "POST" && path === "/ui/secret-request") {
    handleSecretRequestAnswer(req, res, url, ctx);
    return true;
  }
  // M-4302 (docs/design/agent-secrets.md §2–§3): a secret for an agent — its own route, never /ui/send or its retry queue.
  if ((method === "GET" && path === "/ui/secrets") || (method === "POST" && (path === "/ui/secrets" || path === "/ui/secrets/delete" || path === "/ui/secrets/level" || path === "/ui/secrets/hub-delete" || path === "/ui/secrets/hub-mode"))) {
    handleAgentSecrets(req, res, url, ctx, path === "/ui/secrets/hub-delete" ? "hub-delete" : path === "/ui/secrets/hub-mode" ? "hub-mode" : path === "/ui/secrets/level" ? "level" : path === "/ui/secrets/delete" ? "delete" : method === "GET" ? "list" : "save");
    return true;
  }

  // M-3293 (#4119): "Tell" — an Office pat or feed, for the agent's next real message (never a turn, never a wake). The
  // Office is an admin's (decision 7933bf90: over the public link too), as the archive's reads: a guest (no Office) or a
  // read-only session is refused; a registered instance; a person (a session revoked meanwhile: 401).
  if (method === "POST" && path === "/ui/office-tell") {
    const admission = adminAdmissionOf(req, url, ctx);
    if (!admission || guestRequestOf(req)) { req.resume(); json(res, 403, { error: "admin_only" }); return true; }
    (async () => {
      let raw: Record<string, unknown>;
      try { raw = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      // Fable #4130: still that admin once the body is in (a session demoted meanwhile queues nothing), as the other admin POSTs.
      if (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req)) { json(res, 403, { error: "admin_only" }); return; }
      const b = raw as { instance?: unknown; kind?: unknown } | null;
      const instance = typeof b?.instance === "string" ? b.instance : "", kind = b?.kind;
      if (!instance || instance.length > 128 || !safeInstanceSegment(instance) || (kind !== "pat" && kind !== "feed")) { json(res, 400, { error: "instance and kind (pat or feed) required" }); return; }
      if (!registeredChatInstance(ctx, instance) && !ctx.instanceIpcClients.has(instance)) { json(res, 404, { error: `Instance not found: ${instance}` }); return; }
      const person = webPersonOf(req, new URL(req.url ?? "/", "http://localhost"), ctx);
      if (!person) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
      json(res, 200, { queued: ctx.officeTell?.(instance, person.name, kind) ?? false });
    })();
    return true;
  }

  // M-5487 / M-5771: setup's guide & last step. GET says how far it is; POST asks the first agent for its answer (or joins the ask under
  // way). For an admin — `agend quickstart` with the host token, or the dashboard; #6243: over the fixed public link too, never the temporary.
  // POST …/later puts the dashboard's card away for good on this computer (Settings keeps the way back).
  // POST …/dismiss hides the post-answer "What General can do" starter panel for good. `lang` words the line for the page that asks.
  if ((path === "/ui/setup-check" && (method === "GET" || method === "POST")) || ((path === "/ui/setup-check/later" || path === "/ui/setup-check/dismiss") && method === "POST")) {
    req.resume();
    if (!adminAdmissionOf(req, url, ctx) || guestRequestOf(req) || gatewayRequestContext(req) && gatewayRequestContext(req)?.named !== true) { json(res, 403, { error: "admin_only" }); return true; }
    const check = ctx.setupCheck?.();
    if (!check) { json(res, 404, { error: "setup check is not available" }); return true; }
    if (path.endsWith("/later")) { check.later(); statusChanged(ctx); }   // every open page, and one reloaded right away, knows it at once
    if (path.endsWith("/dismiss")) { check.dismiss?.(); statusChanged(ctx); }
    const view = path === "/ui/setup-check" && method === "POST" ? check.start(url.searchParams.get("agent") ?? undefined) : check.view();
    const tool = check.toolView?.() ?? null;
    const agent = "agent" in view ? view.agent : null;
    json(res, 200, {
      ...view,
      line: setupLine(url.searchParams.get("lang") === "zh-TW" ? "zh-TW" : "en", view),
      later: check.putAway,
      dismissed: check.dismissed === true,
      ...(tool ? { tool } : {}),
      isGeneral: check.agentIsGeneral?.(agent) ?? (agent === "general"),
    });
    return true;
  }

  // ── M-4350 PR 2: sub-topics (docs/design/sub-topic-chats.md §4, §9) ──
  // A signed-in admin's (a guest's or a read-only session's: 403), as the Office's tell; the session asked again once the
  // body is in. GET lists a parent's sub-topic proposals and the children whose deletion waits on a person.
  if (path === "/ui/sub-topics" && method === "GET") {
    if (!adminAdmissionOf(req, url, ctx) || guestRequestOf(req)) { json(res, 403, { error: "admin_only" }); return true; }
    const parent = url.searchParams.get("parent") ?? "";
    const ctl = ctx.subTopics?.();
    if (!ctl) { json(res, 404, { error: "sub-topics are not available" }); return true; }
    json(res, 200, {
      proposals: parent ? ctl.proposalsOf(parent).map(p => ({ id: p.id, title: p.title, state: p.state, ...(p.child ? { child: p.child } : {}), ...(p.by ? { by: p.by } : {}) })) : [],
      pending: ctl.pendingDeletions(),
    });
    return true;
  }
  const subTopicAction = /^\/ui\/sub-topics\/(start|close|reopen|proposal|pending|keep|reminder|preview_conversion|convert)$/.exec(path);
  if (method === "POST" && subTopicAction) {
    const admission = adminAdmissionOf(req, url, ctx);
    if (!admission || guestRequestOf(req)) { req.resume(); json(res, 403, { error: "admin_only" }); return true; }
    (async () => {
      let raw: Record<string, unknown>;
      try { raw = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req)) { json(res, 403, { error: "admin_only" }); return; }
      const person = webPersonOf(req, new URL(req.url ?? "/", "http://localhost"), ctx);
      if (!person) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
      const ctl = ctx.subTopics?.();
      if (!ctl) { json(res, 404, { error: "sub-topics are not available" }); return; }
      const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      // The admission this request came in on, asked again at a start's commit (after its git and create waits).
      const stillAdmitted = (): boolean => adminAdmissionOf(req, url, ctx) === admission && !guestRequestOf(req);
      const name = (k: string): string => { const v = b[k]; return typeof v === "string" && v.length <= 128 && safeInstanceSegment(v) ? v : ""; };
      const done = (r: { error: string } | object): void => {
        if ("error" in r && typeof r.error === "string") {
          // A coded refusal (a cap, a missing title or message) carries its code and the idle child, so the page words it and links it.
          const coded = r as { error: string; code?: unknown; limit?: unknown; idle?: unknown };
          json(res, 409, { error: coded.error, ...(typeof coded.code === "string" ? { code: coded.code } : {}),
            ...(typeof coded.limit === "number" ? { limit: coded.limit } : {}), ...(coded.idle && typeof coded.idle === "object" ? { idle: coded.idle } : {}) });
          return;
        }
        statusChanged(ctx);
        json(res, 200, { ok: true, ...r });
      };
      try {
        switch (subTopicAction[1]) {
          case "preview_conversion":
          case "convert": {
            const child = name("child");
            if (!child || !registeredChatInstance(ctx, child)) { json(res, 404, { error: "Instance not found" }); return; }
            done(subTopicAction[1] === "convert" ? await ctl.convert(child, b, stillAdmitted) : ctl.previewConversion(child, b.path));
            return;
          }
          case "start": {
            const parent = name("parent");
            if (!parent || !registeredChatInstance(ctx, parent)) { json(res, 404, { error: "Instance not found" }); return; }
            const branchMessage = typeof b.branch_message === "string" && /^[\w-]{1,80}$/.test(b.branch_message) ? b.branch_message : undefined;
            done(await ctl.start({ parent, ...(b.discord === false ? { discord: false } : {}), title: b.title, brief: b.brief, startedBy: person.name, ...(branchMessage ? { branchMessage } : {}), stillAdmitted }));
            return;
          }
          case "close": { const child = name("child"); if (!child) { json(res, 400, { error: "child required" }); return; } done(ctl.close(child)); return; }
          case "reopen": { const child = name("child"); if (!child) { json(res, 400, { error: "child required" }); return; } done(await ctl.reopen(child)); return; }
          // #5733: Keep open on or off (an open child, Fleet admins only, as for archive).
          case "keep": { const child = name("child"); if (!child || typeof b.keep !== "boolean") { json(res, 400, { error: "child and keep (true or false) required" }); return; } done(ctl.setKeepOpen(child, b.keep)); return; }
          // #5733 (Prism on #5735): the idle reminder card's own buttons, with the stretch the card was for.
          case "reminder": {
            const child = name("child"), action = b.action, stretch = typeof b.stretch === "string" && b.stretch.length <= 40 ? b.stretch : "";
            if (!child || !stretch || (action !== "keep" && action !== "archive")) { json(res, 400, { error: "child, stretch and action (keep or archive) required" }); return; }
            done(ctl.answerIdleReminder(child, stretch, action));
            return;
          }
          case "proposal": {
            const parent = name("parent"), id = typeof b.id === "string" ? b.id : "", action = b.action;
            if (!parent || !id || (action !== "start" && action !== "decline")) { json(res, 400, { error: "parent, id and action (start or decline) required" }); return; }
            done(await ctl.answer(id, parent, action, person.name, stillAdmitted, b.discord === false ? false : undefined));
            return;
          }
          case "pending": {
            const child = name("child"), action = b.action, id = typeof b.id === "string" && /^[\w-]{1,32}$/.test(b.id) ? b.id : "";
            if (!child || !id || (action !== "keep" && action !== "commit" && action !== "discard")) { json(res, 400, { error: "child, id and action (keep, commit or discard) required" }); return; }
            done(await ctl.resolvePendingDelete(child, action, id, stillAdmitted));
            return;
          }
        }
      } catch (err) {
        ctx.logger.error({ err, action: subTopicAction[1] }, "Sub-topic action failed");
        json(res, 500, { error: (err as Error).message });
      }
    })();
    return true;
  }

  // ── Files (C2): upload one file for an instance; fetch a file by the id the fleet issued for it ──

  if (method === "POST" && path === "/ui/upload") {
    handleUpload(req, res, url, ctx);
    return true;
  }

  const fileMatch = path.match(/^\/ui\/file\/([^/]+)$/);
  if (method === "GET" && fileMatch) {
    const id = fileMatch[1]!;
    // #1920: a guest gets a file only when its stored instance is in scope — "no such file" otherwise, like an unknown id
    // (an id from another instance's chat is useless). M-3281: never an archived message's kept file (the archive is an
    // admin's: a guest cannot scroll back to it).
    const guest = guestRequestOf(req);
    if (guest) {
      const served = isFileId(id) ? ctx.webFiles?.servedFile?.(id) ?? null : null;
      if (!served || served.kept || !guest.scope().has(served.instance)) { json(res, 404, { error: "No such file" }); return true; }
    }
    // #1589: audio and video, played in the page — one byte range at a time (206), by id only, never a whole video in
    // memory. Every other type is answered exactly as before.
    const media = isFileId(id) ? ctx.webFiles?.mediaOf?.(id) ?? null : null;
    if (media) { serveMediaRange(req, res, ctx.webFiles!, id, media); return true; }
    // #1937: a file over MEDIA_RANGE_MAX streams from the descriptor its checks were made on — never whole in memory.
    const big = isFileId(id) && (ctx.webFiles?.servedFile?.(id)?.size ?? 0) > MEDIA_RANGE_MAX ? ctx.webFiles?.open?.(id) ?? null : null;
    const got = big ? null : isFileId(id) ? ctx.webFiles?.read(id) : null;
    const file = big?.file ?? got?.file;
    if (!file) { json(res, 404, { error: "No such file" }); return true; }
    const inline = INLINE_MIME.has(file.mime);
    // Only the four image types are shown in the page; anything else is a download, never rendered.
    res.setHeader("Content-Type", inline ? file.mime : (file.mime.startsWith("text/") ? "text/plain; charset=utf-8" : "application/octet-stream"));
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(wellFormed(file.name))}`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    if (big) { streamWhole(res, big); return true; }
    res.writeHead(200);
    res.end(got!.bytes);
    return true;
  }

  // ── #1629: agents' themes — read by every page (the public link included: it views them), changed by a person ──
  // GET /ui/themes: { rev, themes, locked, widgets, ambient (#2117) } when the status frame's themes_rev moves (passive, web-auth.ts).
  // GET /ui/img/theme/<instance>/<id>: a theme's picture (same headers as #1630's images; the id is the content hash).
  // POST /ui/themes/<instance>/reset | lock | widget (r4-4: { slot } — take an agent's widget out) | ambient (#2117: { spec } sets one,
  // { which? } alone clears that kind or both): a person's, from an admin session — never the CLI token, never the public
  // link (absent from its manifest, and refused here too).
  if (method === "GET" && path === "/ui/themes") {
    const store = ctx.themeStore;
    if (!store) { json(res, 404, { error: "Themes are not kept on this fleet" }); return true; }
    json(res, 200, { rev: store.rev(), themes: store.themes(), locked: store.lockedNames(), widgets: store.widgets(), ambient: store.ambients() });
    return true;
  }
  const themeImage = path.match(/^\/ui\/img\/theme\/([^/]+)\/([0-9a-f]{32})$/);
  if (method === "GET" && themeImage) {
    let name: string;
    try { name = decodeURIComponent(themeImage[1]!); } catch { json(res, 404, { error: "No such image" }); return true; }
    const image = ctx.themeStore?.asset(name, themeImage[2]!) ?? null;
    if (!image) { json(res, 404, { error: "No such image" }); return true; }
    res.setHeader("Content-Type", image.mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.writeHead(200);
    res.end(image.bytes);
    return true;
  }
  const themeWrite = path.match(/^\/ui\/themes\/([^/]+)\/(reset|lock|widget|ambient)$/);
  if (method === "POST" && themeWrite) {
    const service = ctx.webAppearance;
    if (!service) { json(res, 404, { error: "Themes are not kept on this fleet" }); return true; }
    let name: string;
    try { name = decodeURIComponent(themeWrite[1]!); } catch { json(res, 400, { error: "instance" }); return true; }
    const who = (): number => {
      const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      if (verdict.kind !== "allow") return 401;
      return verdict.via === "session" && verdict.session?.tier === "admin" ? 200 : 403;
    };
    const first = who();
    if (first !== 200) { json(res, first, { error: first === 401 ? WEB_TOKEN_INVALID_MESSAGE : "theme_needs_an_admin_session" }); return true; }
    (async () => {
      let body: Record<string, unknown> = {};
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const now = who();
      if (now !== 200) { json(res, now, { error: now === 401 ? WEB_TOKEN_INVALID_MESSAGE : "theme_needs_an_admin_session" }); return; }
      if (!ctx.isKnownInstance?.(name)) { json(res, 404, { error: "unknown instance" }); return; }
      const r = themeWrite[2] === "reset" ? service.humanReset(name)
        : themeWrite[2] === "widget" ? service.humanRemoveWidget(name, body.slot)
        : themeWrite[2] === "ambient" ? service.humanSetAmbient(name, body.spec ?? null, body.which)
        : typeof body.locked === "boolean" ? service.humanLock(name, body.locked) : { error: "locked: true or false", status: 400 };
      if (typeof r.error === "string") { json(res, typeof r.status === "number" ? r.status : 503, { error: r.error }); return; }
      json(res, 200, r);
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Theme reset/lock failed");
      try { json(res, 500, { error: "Theme change failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // ── M-3271: pinned chat messages (web-pins.json, web-pin-store.ts) ──
  // GET /ui/pins?instance=<name>: { rev, pins } (newest first). POST /ui/pins/<instance> { pin: "<boot>-<id>" } or
  // { unpin: "<boot>-<id>" }: { rev, pins }; the copy is taken from the host's chat history, never the page's words.
  // Admins only, as preference writes (prefsViewer: an admin session, or the CLI token): a guest gets none. M-3278
  // (decision 7933bf90): the public link's admin session reads and writes them too. A change: an SSE `pins`
  // frame { instance, rev } (never a guest's: guestFrameData denies it) — every open admin page reads again.
  if ((path === "/ui/pins" && method === "GET") || (method === "POST" && /^\/ui\/pins\/[^/]+$/.test(path))) {
    const store = ctx.pinStore;
    if (!store) { json(res, 404, { error: "Pins are not kept on this fleet" }); return true; }
    if (guestRequestOf(req)) { json(res, 403, { error: "pins_admin_only" }); return true; }
    const refuse = (viewer: PrefsViewer | null) => json(res, viewer ? 403 : 401, { error: viewer ? "pins_admin_only" : WEB_TOKEN_INVALID_MESSAGE });
    const first = prefsViewer(req, url, ctx);
    if (!first?.canWrite) { refuse(first); return true; }
    if (method === "GET") {
      const name = url.searchParams.get("instance") ?? "";
      if (!name || !ctx.isKnownInstance?.(name)) { json(res, 404, { error: "unknown instance" }); return true; }
      res.setHeader("Cache-Control", "private, no-store");
      json(res, 200, { rev: store.rev(), pins: store.list(name), readable: store.readable() });
      return true;
    }
    let name: string;
    try { name = decodeURIComponent(path.slice("/ui/pins/".length)); } catch { json(res, 400, { error: "instance" }); return true; }
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const now = prefsViewer(req, url, ctx);
      if (!now?.canWrite) { refuse(now); return; }
      if (now.person !== first.person || now.epoch !== first.epoch || now.via !== first.via) { json(res, 409, { error: "pins_person_changed" }); return; }
      if (!ctx.isKnownInstance?.(name)) { json(res, 404, { error: "unknown instance" }); return; }
      const asked = body && typeof body === "object" && !Array.isArray(body) ? body : {};
      const pinKey = parsePinKey(asked.pin), unpinKey = parsePinKey(asked.unpin);
      if (!pinKey === !unpinKey) { json(res, 400, { error: "pin or unpin: one message key" }); return; }
      let r: PinWrite;
      if (pinKey) {
        const row = ctx.webChatHistory?.find(name, pinKey.boot, pinKey.id);
        if (!row) { json(res, 404, { error: "pin_message_gone" }); return; }
        r = store.pin(name, row);
      } else r = store.unpin(name, asked.unpin as string);
      if (!r.ok) { json(res, r.status, { error: r.error }); return; }
      if (r.changed) ctx.emitSseEvent("pins", { instance: name, rev: r.rev });
      json(res, 200, { rev: r.rev, pins: r.pins });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Pinning a message failed");
      try { json(res, 500, { error: "Pinning failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // ── Fleet → Org chart → Office: the offices people made (web-offices.json, web-office-store.ts) ──
  // GET /ui/offices: { rev, offices, readable } for whoever may open the org chart (the public link too: it reads the
  // chart; a guest's routes do not include it). PUT /ui/offices { offices, rev? }: a person's change, as a theme's reset
  // or lock is — an admin session only (over the public link too since M-3278, decision 7933bf90; a read-only session
  // there is refused below), never the CLI token; asked again once the body is in. Every page hears `offices` on the
  // stream and reads again.
  if (method === "GET" && path === "/ui/offices") {
    const store = ctx.officeStore;
    if (!store) { json(res, 404, { error: "Offices are not kept on this fleet" }); return true; }
    json(res, 200, store.list());
    return true;
  }
  if (method === "PUT" && path === "/ui/offices") {
    const store = ctx.officeStore;
    if (!store) { json(res, 404, { error: "Offices are not kept on this fleet" }); return true; }
    // The person (an admin session's account), or the status that refuses the request.
    const who = (): { person: string } | { status: number } => {
      const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      if (verdict.kind !== "allow") return { status: 401 };
      return verdict.via === "session" && verdict.session?.tier === "admin" ? { person: verdict.session.owner ? webPersonKey(verdict.session.owner) : "admin-session" } : { status: 403 };
    };
    const refuse = (status: number) => json(res, status, { error: status === 401 ? WEB_TOKEN_INVALID_MESSAGE : "offices_need_an_admin_session" });
    const first = who();
    if ("status" in first) { refuse(first.status); return true; }
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const now = who();
      if ("status" in now) { refuse(now.status); return; }
      if (!body || typeof body !== "object" || Array.isArray(body)) { json(res, 400, { error: "offices required" }); return; }
      const extra = Object.keys(body).find(k => k !== "offices" && k !== "rev");
      if (extra !== undefined) { json(res, 400, { error: "offices_invalid", detail: `unknown key "${extra}"` }); return; }
      // Office review: the rev the page read is required — a save without one would overwrite another person's unseen.
      if (body.rev === undefined) { json(res, 428, { error: "offices_rev_required", detail: "send the rev you read (GET /ui/offices)" }); return; }
      if (!Number.isSafeInteger(body.rev)) { json(res, 400, { error: "offices_invalid", detail: "rev: an integer" }); return; }
      const limiter = ctx.officeWrites, allowed = limiter ? limiter.check(now.person) : { ok: true as const };
      if (!allowed.ok) { res.setHeader("Retry-After", String(allowed.retry_after_s)); json(res, 429, { error: "offices_rate_limited", retry_after_s: allowed.retry_after_s }); return; }
      const r = store.replace(body.offices, body.rev as number);
      if (!r.ok) { json(res, r.status, { error: r.error, ...(r.detail ? { detail: r.detail } : {}) }); return; }
      limiter?.record(now.person);
      ctx.emitSseEvent("offices", { rev: r.rev });
      json(res, 200, { rev: r.rev, offices: r.offices });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Saving offices failed");
      try { json(res, 500, { error: "Saving offices failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // #2716: PUT /ui/office-style { skin }: the whole-fleet office's style for every viewer, device and share link (a skin
  // id, or null for the default; read back as GET /ui/offices's autoSkin). Who may save the offices may set it, as they
  // would: an admin session (over the public link too, M-3278), never the CLI token; asked again once the body is in; counted with the
  // offices' saves. Every page hears `offices` and reads again.
  if (method === "PUT" && path === "/ui/office-style") {
    return officeSettingPut(req, res, url, ctx, { key: "skin", invalid: "office_style_invalid", shape: "{ skin: a skin id, or null }", failed: "Saving the office style failed",
      apply: (store, v) => { const r = store.setAutoSkin(v); return r.ok ? { ok: true, rev: r.rev, answer: { autoSkin: r.autoSkin } } : r; } });
  }
  // #3679: PUT /ui/office-level-titles { levels }: the fleet's own Office level titles for every office (`{ titles?,
  // fixed? }`, a pack's rules; null: none — read back as GET /ui/offices's levels). A pack's own `levels` still win for
  // the offices drawn in it (on the page). Who may set the style may set these, the same way.
  if (method === "PUT" && path === "/ui/office-level-titles") {
    return officeSettingPut(req, res, url, ctx, { key: "levels", invalid: "office_levels_invalid", shape: "{ levels: { titles?, fixed? }, or null }", failed: "Saving the level titles failed",
      apply: (store, v) => { const r = store.setLevels(v); return r.ok ? { ok: true, rev: r.rev, answer: { levels: r.levels } } : r; } });
  }

  // #2578: GET /ui/office-acts { acts }: the agents' live acts (office_set), read as the offices are (the public link
  // too, which has no stream); every change also comes as `office_acts` on the stream. Nothing here writes one.
  if (method === "GET" && path === "/ui/office-acts") {
    const acts = ctx.officeActs;
    if (!acts) { json(res, 404, { error: "Office acts are not kept on this fleet" }); return true; }
    json(res, 200, { acts: acts.live(), now: Date.now() });              // now: the host's clock, for the page's offset
    return true;
  }

  // #2661: GET /ui/office-levels { enabled, unit, detail, levels }: each instance's Office level, read as the offices
  // are (a guest's routes do not include it). The level for whoever may open the Office; the numbers behind it (work
  // tokens, today, first seen) only where the usage report would be served (`detail`): not with web.usage_panel off,
  // not over the public link unless web.usage_report_on_public_link. Off (web.office_levels false): no levels at all.
  if (method === "GET" && path === "/ui/office-levels") {
    if (!ctx.officeLevels) { json(res, 404, { error: "Office levels are not kept on this fleet" }); return true; }
    const admitted = admissionOf(req, url, ctx);
    if (!admitted) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return true; }
    const detail = (): boolean => ctx.fleetConfig?.web?.usage_panel !== false
      && (!gatewayRequestContext(req) || linkUsageOffered(req, url, ctx));
    void import("./office-levels.js").then(async ({ LEVEL, levelsFor }) => {
      const levels = await ctx.officeLevels!();
      // Asked again before it is sent (it was awaited): a session signed out or a switch turned off meanwhile.
      if (admissionOf(req, url, ctx) !== admitted) return json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE });
      if (!levels || ctx.fleetConfig?.web?.office_levels === false) return json(res, 200, { enabled: false, unit: LEVEL.UNIT, detail: false, levels: {} });
      const d = detail();
      json(res, 200, { enabled: true, unit: LEVEL.UNIT, detail: d, levels: levelsFor(levels, d) });
    }).catch((err) => { ctx.logger.error({ err }, "office levels failed"); try { json(res, 500, { error: "Office levels failed" }); } catch { /* already answered */ } });
    return true;
  }

  if (path === "/ui/office-skins" || path.startsWith("/ui/office-skins/")) return handleOfficeSkins(req, res, url, ctx, path, method);
  if (path === "/ui/office-pack-sets" || path.startsWith("/ui/office-pack-sets/")) return handlePackSets(req, res, url, ctx, path, method);
  if (path === "/ui/scenes" || path.startsWith("/ui/scenes/") || path === "/ui/scene-sessions" || path.startsWith("/ui/scene-sessions/")) return handleTestRoom(req, res, url, ctx, path, method);
  if (path === "/ui/office-pack-changes" || path.startsWith("/ui/office-pack-changes/")) return handleOfficePackChanges(req, res, url, ctx, path, method);
  if (path === "/ui/office-share" || path.startsWith("/ui/office-share/")) return handleOfficeShare(req, res, url, ctx, path, method);
  if (path === "/ui/page-share" || path.startsWith("/ui/page-share/")) return handlePageShare(req, res, url, ctx, path, method);

  // ── #1630: avatars and Discord server emoji, same-origin (the page never loads a platform's CDN; img-src stays 'self') ──

  const imageMatch = path.match(/^\/ui\/img\/(bot|avatar|emoji)\/([^/]+)$/);
  if (method === "GET" && imageMatch) {
    const kind = imageMatch[1] as "bot" | "avatar" | "emoji";
    let key: string;
    try { key = decodeURIComponent(imageMatch[2]!); } catch { json(res, 404, { error: "No such image" }); return true; }
    const send = (image: CachedImage | null): void => {
      if (res.headersSent || res.destroyed) return;
      if (!stillAuthorized(req, res, url, ctx)) return;
      if (!image) { json(res, 404, { error: "No such image" }); return; }
      res.setHeader("Content-Type", image.mime);
      res.setHeader("X-Content-Type-Options", "nosniff");
      // A changed avatar is a new URL (?v=); an emoji id is one picture for good.
      res.setHeader("Cache-Control", "private, max-age=86400");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.writeHead(200);
      res.end(image.bytes);
    };
    if (kind === "emoji") { (ctx.webEmoji ? ctx.webEmoji(key) : Promise.resolve(null)).then(send, () => send(null)); return true; }
    send(ctx.webImage?.(kind, key) ?? null);
    return true;
  }
  if (method === "GET" && path === "/ui/emojis") {
    const answer = (emojis: Array<{ id: string; name: string; animated: boolean }>) => { if (!res.headersSent && !res.destroyed && stillAuthorized(req, res, url, ctx)) json(res, 200, { emojis }); };
    (ctx.webEmojiList ? ctx.webEmojiList() : Promise.resolve([])).then(answer, () => answer([]));
    return true;
  }

  // #1682: the names of the mention ids a page found in what it rendered (at most MAX_MENTION_IDS, digits only) — only
  // those, so no page (the public link included) ever gets a directory; from memory, never a request.
  if (method === "GET" && path === "/ui/mentions") {
    const parsed = parseMentionQuery(url.searchParams);
    if (!parsed.ok) { json(res, 400, { error: parsed.error }); return true; }
    let names: MentionNames = { u: {}, r: {}, c: {} };
    try { names = ctx.webMentionNames?.(parsed.query) ?? names; } catch (err) { ctx.logger.debug({ err: (err as Error).message }, "mention names unavailable"); }
    json(res, 200, names);
    return true;
  }

  // M-4159: the people seen in this fleet's chats, for the composer's @ menu — names only, from memory. An admin's only
  // (the header token or an admin session, over the public link too: decision 7933bf90); a guest, a read-only session
  // or a link visitor without one is refused here, whatever the route tables say, so no page that is not an admin's
  // gets the list (a guest's menu has its granted agents only).
  if (method === "GET" && path === "/ui/people") {
    if (!adminAdmissionOf(req, url, ctx) || guestRequestOf(req)) { json(res, 403, { error: "admin_only" }); return true; }
    let people: string[] = [];
    try { people = ctx.webPeopleSeen?.() ?? []; } catch (err) { ctx.logger.debug({ err: (err as Error).message }, "people seen unavailable"); }
    json(res, 200, { people });
    return true;
  }

  // ── Fleet prompts (C4): the hang / exit / interactive-prompt buttons, answerable here too ──

  if (method === "GET" && path === "/ui/prompts") {
    json(res, 200, { prompts: webPromptsFor(req, url, ctx) });
    return true;
  }

  // The nonce is the capability, so it travels in the body: never in a URL a log or a history could keep.
  if (method === "POST" && path === "/ui/prompt") {
    if (!ctx.clickWebPrompt) { json(res, 404, { error: "No prompts here" }); return true; }
    const click = ctx.clickWebPrompt.bind(ctx);
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (!body || typeof body !== "object") { json(res, 400, { error: "instance, nonce and action required" }); return; }
      const { instance, nonce, action, text } = body;
      if (typeof instance !== "string" || typeof nonce !== "string" || typeof action !== "string" || (text !== undefined && typeof text !== "string")) {
        json(res, 400, { error: "instance, nonce and action required" });
        return;
      }
      if (!webPromptsFor(req, url, ctx).some(p => p.kind === "answer" && p.instance === instance && p.nonce === nonce)) {
        json(res, 409, { reason: "unknown", gone: true }); return;
      }
      const needsHuman = ctx.webPromptNeedsHuman?.(instance, nonce) === true;
      const policyActor = ctx.webPromptNeedsPolicyActor?.(instance, nonce) ? () => ctx.hubPolicyAdminActor?.(req, url) ?? null : undefined;
      const name = webPersonOf(req, url, ctx)?.name;
      const r = await click(instance, nonce, action, text, needsHuman, policyActor, name === WEB_NAME_FALLBACK ? undefined : name,
        () => webPromptViewer(req, url, ctx));
      // 409: answered elsewhere first, expired, or never open — the page drops the buttons on `gone`.
      const bodyOut = r.status === 200 ? { answered: true }
        : { reason: r.reason ?? "unknown", ...(r.status === 409 ? { gone: true } : {}) };
      json(res, r.status, { ...bodyOut, ...(r.completion ? { completion: r.completion } : {}) });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Web prompt answer failed");
      try { json(res, 500, { reason: "failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // #1827: the person's own name — the one agents and chats see for their web messages. Their own profile, so the public
  // link may read and set it too (profile edits are allowed there); a read-only session may as well: it is about them.
  if (path === "/ui/profile" && method === "GET") {
    if (!ctx.webPerson) { json(res, 404, { error: "Profiles are not kept on this fleet" }); return true; }
    const p = webPersonOr401(req, res, url, ctx);
    if (p) json(res, 200, profileBody(p));
    return true;
  }
  if (path === "/ui/profile" && method === "POST") {
    if (!ctx.setWebPersonName) { json(res, 404, { error: "Profiles are not kept on this fleet" }); return true; }
    const set = ctx.setWebPersonName.bind(ctx);
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "name")) { json(res, 400, { error: "name required (text, or null to clear)" }); return; }
      // Whose: asked once the body is in. A session revoked, expired or rotated away meanwhile writes nothing — it is
      // not the operator (#1833 review).
      const who = webAccountOf(req, url, ctx);
      if (!who) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
      const r = set(who.owner, body.name);
      if (!r.ok) { json(res, r.status, { error: r.error }); return; }
      // The person's other devices read it at their next status (the prefs rev moved).
      statusChanged(ctx);
      json(res, 200, profileBody(r.person));
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Saving the web name failed");
      try { json(res, 500, { error: "Saving the name failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // #1266: a click on an agent reply's button. The set id travels in the body; the public link may click too (a click
  // is a message, and the public link may send messages).
  if (method === "POST" && path === "/ui/reply-button") {
    if (!ctx.clickWebReplyButton) { json(res, 404, { error: "No buttons here" }); return true; }
    const click = ctx.clickWebReplyButton.bind(ctx);
    const arrival = webAuthorityOf(req, url, ctx);                         // #1939 §3: on arrival, and again after the body
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const { instance, id, index } = (body ?? {}) as Record<string, unknown>;
      if (typeof instance !== "string" || typeof id !== "string" || typeof index !== "number") {
        json(res, 400, { error: "instance, id and index required" });
        return;
      }
      // #1920 step 2b: a guest clicks only on a reply it may see (§5.2), of an in-scope instance, while guests may chat.
      const guest = guestRequestOf(req);
      const refused = guestChatRefusal(guest, instance);
      if (refused) { json(res, refused.status, { error: refused.error }); return; }
      const visible = mayPress({ rule: "web-viewer", visible: () => {
        if (!guest) return true;
        const row = guest.history?.()?.findByButtons(instance, id);
        return !!row && guestSeesMessage(row, guest, guest.scope());
      } }, undefined);
      if (!visible) { json(res, 404, { error: "not found" }); return; }
      // #1823/#1827: the click is this page's person's — on a poll their vote (one per person, on every device of
      // theirs), on one-click buttons their choice — under their web id and name. A request that no longer passes the
      // gate (a session revoked meanwhile) clicks nothing as anyone.
      const person = webPersonOr401(req, res, url, ctx);
      if (!person) return;
      // #1920 review: a guest's choice reaches the agent marked as a guest's, as its typed messages do.
      const { authority } = confirmAfterBody(arrival, webAuthorityOf(req, url, ctx, instance));
      if (guest && (!guest.current() || (arrival.authority.kind === "web-guest-authorized" && authority.kind !== "web-guest-authorized"))) {
        json(res, 403, { error: "guest_forbidden" }); return;
      }
      const identity = webIdentityOf(req, url, ctx);
      const r = await click(instance, id, index, { key: person.voterKey, userId: person.userId, name: person.name, ...(guest ? { guest: true as const } : {}), authority, ...(identity ? { identity } : {}), sessionHandle: webSessionHandleOf(req, url, ctx) });
      json(res, r.status, r.status === 200 ? { answered: true, ...(r.options ? { options: r.options } : {}) } : { error: r.error ?? "Refused", ...(r.status === 409 ? { gone: true } : {}) });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Web reply-button click failed");
      try { json(res, 500, { error: "Click failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // #1723: the public link page's preview, asked while it says "Preview is starting…" — its state and, once up, its
  // origin and boot. Public link only: a local page's preview is decided by its own load.
  if (path === "/ui/preview-status" && method === "GET") {
    const gateway = gatewayRequestContext(req);
    if (!gateway || !ctx.publicPreviewForUi) { json(res, 404, { error: "not offered here" }); return true; }
    const p = ctx.publicPreviewForUi(gateway.exposureId, gateway.expectedOrigin);
    json(res, 200, { code: p.code, previewOrigin: p.previewOrigin, boot: p.previewOrigin ? p.boot : null, detail: p.detail ?? null });
    return true;
  }

  // Host preferences preserve their scope; only five declared owner slots use the current human session bucket.
  if (path === "/ui/prefs" && method === "GET") {
    if (!ctx.webPrefs) { json(res, 404, { error: "Preferences are not kept on this fleet" }); return true; }
    const viewer = prefsViewer(req, url, ctx); if (!viewer) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return true; }
    res.setHeader("Cache-Control", "private, no-store");
    json(res, 200, prefsView(ctx.webPrefs, viewer, ctx.fleetConfig?.teams)); return true;
  }
  if (path === "/ui/prefs" && method === "POST") {
    const prefs = ctx.webPrefs;
    if (!prefs) { json(res, 404, { error: "Preferences are not kept on this fleet" }); return true; }
    // #2855: a guest saves its own preferences (GUEST_OWN_PREF_KEYS) into its own account's bucket — on any listener,
    // the public link too, since nothing of the host's is written. At most GUEST_PREF_WRITES a minute per account.
    const guest = guestRequestOf(req);
    if (guest) { saveGuestPrefs(req, res, ctx, prefs, guest); return true; }
    const refuse = (viewer: PrefsViewer | null) => json(res, viewer ? 403 : 401, { error: viewer ? "prefs_read_only" : WEB_TOKEN_INVALID_MESSAGE });
    const first = prefsViewer(req, url, ctx);
    if (!first?.canWrite) { refuse(first); return true; }
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (!body || typeof body !== "object" || Array.isArray(body)) { json(res, 400, { error: "set required" }); return; }
      const parsed = prefs.parsePatch(body.set);
      if (!parsed.ok) { json(res, 400, { error: parsed.error }); return; }
      const now = prefsViewer(req, url, ctx);
      if (!now?.canWrite) { refuse(now); return; }
      if (now.person !== first.person || now.epoch !== first.epoch || now.via !== first.via) { json(res, 409, { error: "prefs_person_changed" }); return; }
      // #5444 / M-4755 / M-5829: a temporary (unnamed) link may use quick replies but never change them, their limit,
      // or their one-time suggestion hint dismissal, alone or inside a mixed patch.
      if (parsed.patch.has(QUICK_REPLIES) || parsed.patch.has(QUICK_REPLIES_LIMIT) || parsed.patch.has(QUICK_REPLIES_HINT_DISMISSED)) {
        const link = gatewayRequestContext(req);
        if (link && !link.named) { refuse(now); return; }
      }
      if (parsed.patch.has(QUICK_REPLIES)) {
        const entries = Object.entries(parsed.patch.get(QUICK_REPLIES) ?? {});
        if (parsed.patch.size !== 1 || entries.length !== 1) { json(res, 400, { error: "invalid_scope" }); return; }
        const [key, replies] = entries[0]!;
        const result = prefs.updateReplies(key, replies);
        if (!result.ok) { json(res, result.status, { error: result.error }); return; }
        if (result.changed.length) statusChanged(ctx);
        json(res, 200, { ...prefs.readForViewer(now.person), ...prefsScope(now), changed: result.changed });
        return;
      }
      if (parsed.patch.has(QUICK_REPLIES_HINT_DISMISSED)) {
        const raw = parsed.patch.get(QUICK_REPLIES_HINT_DISMISSED);
        if (parsed.patch.size !== 1 || !Array.isArray(raw) || raw.length !== 1 || typeof raw[0] !== "string") {
          json(res, 400, { error: "invalid_scope" });
          return;
        }
        const result = prefs.dismissQuickReplyHint(raw[0]);
        if (!result.ok) { json(res, result.status, { error: result.error }); return; }
        if (result.changed.length) statusChanged(ctx);
        json(res, 200, { ...prefs.readForViewer(now.person), ...prefsScope(now), changed: result.changed });
        return;
      }
      const personal = [...parsed.patch.keys()].some(isOwnerEffectKey);
      // #2799: a person's own effect selections were Canvas Worker effects' (removed): refused, as before.
      if (personal) { json(res, 403, { error: "canvas_worker_experimental", message: CANVAS_WORKER_EXPERIMENTAL_MESSAGE }); return; }
      const written = prefs.writeForViewer(now.person, parsed.patch, { onlyIfUnset: body.onlyIfUnset === true, validateEffect: () => "effects_unavailable" });
      if (!written.ok) { json(res, written.status, { error: written.error }); return; }
      if (written.changed.length) statusChanged(ctx);
      json(res, 200, { ...written.view, ...prefsScope(now), changed: written.changed });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Saving web preferences failed");
      try { json(res, 500, { error: "Saving preferences failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // #1629 r4 §3: owner CSS — one person's own stylesheet, for their own screens. Every route is a signed-in human's
  // session: never the CLI's header token (no person, and the way an agent could reach it); M-3278: the public link's
  // sessions too, as locally. The stylesheet and its assets are that session's
  // person's only: no name or identity in any URL.
  // M-3278 (Fable on #4107, N1): owner CSS, AgEnD's update and mods over the public link are an admin session's only —
  // a guest or read-only session there is answered as the gateway answered it before (not found).
  const linkPrivileged = path === "/ui/owner-css.css" || path === "/ui/owner-css" || path.startsWith("/ui/owner-css/")
    || path === "/ui/update" || path.startsWith("/ui/update/") || path === "/ui/mods" || path.startsWith("/ui/mods/");
  if (linkPrivileged && linkRestricted(req, url, ctx)) { json(res, 404, { error: "not_found" }); return true; }
  if (path === "/ui/owner-css.css" || path === "/ui/owner-css" || path.startsWith("/ui/owner-css/")) {
    return handleOwnerCss(req, res, url, ctx, path, method);
  }

  // #2308: the app icon (handleAppIcon: its state for a signed-in person; changing it, an admin's session only).
  if (path === "/ui/app-icon") return handleAppIcon(req, res, url, ctx, method);
  if (path === "/ui/update" || path.startsWith("/ui/update/")) return handleWebUpdate(req, res, url, ctx, path, method);

  // #1629 r4-5: mods — a person's import, uninstall and export (handleMods: sessions only; M-3278: the public link's too).
  if (path === "/ui/mods" || path.startsWith("/ui/mods/")) return handleMods(req, res, url, ctx, path, method);

  // #2233: backend sign-in — absent from the public manifest and the guest table, and refused here too.
  if (path === "/ui/browser-backend-signins") return handleBrowserBackendSignIns(req, res, url, ctx);
  if (path === "/ui/backend-login" || path.startsWith("/ui/backend-login/")) return handleBackendLogin(req, res, url, ctx, path, method);
  if (path === "/ui/host-install" || path === "/ui/host-install/cancel" || HOST_CLI_PATHS.has(path)) return handleHostInstall(req, res, url, ctx, path, method);
  // #3292: before the accounts prefix — its Add pattern (`POST /ui/accounts/<backend>`) would read "keep-alive" as a backend.
  if (path === "/ui/accounts/keep-alive") return handleAccountKeepAlive(req, res, url, ctx, method);
  if (path === "/ui/accounts/claude-usage" || path === "/ui/accounts/usage-refresh" || path === "/ui/accounts/transcript-copies") return handleAccountUsageSignin(req, res, url, ctx, method);
  if (handleClaudeCredentials(req, res, url, ctx)) return true;
  if (path.startsWith("/ui/accounts/")) return handleAccountWrite(req, res, url, ctx, path, method);

  // #1386: Acknowledge a "Needs you" delivery item — a session write (CSRF, checked by the gate) or the CLI's header
  // token. Who did it is recorded by principal: the session's public handle, never the session id or a credential.
  // #2910 D2: a web-only fleet's Notices — what General would have said. Admins only (never a guest: not in
  // GUEST_ROUTES). GET /ui/notices/list lists them; POST /ui/notices/seen {id} marks everything up to it read (a session write).
  if (path === "/ui/notices/list" && method === "GET") {
    const feed = ctx.webNoticesFeed?.() ?? null;
    res.setHeader("Cache-Control", "no-store");
    json(res, 200, feed ? { enabled: true, ...feed.view() } : { enabled: false, items: [], seen: 0, unread: 0 });
    return true;
  }
  if (path === "/ui/notices/seen" && method === "POST") {
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const id = body && typeof body === "object" ? body.id : undefined;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) { json(res, 400, { error: "id required" }); return; }
      const feed = ctx.webNoticesFeed?.() ?? null;
      if (!feed) { json(res, 404, { error: "No notices here" }); return; }
      const seen = feed.markSeen(id);
      json(res, 200, { seen, unread: feed.unread() });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Notices mark-read failed");
      try { json(res, 500, { error: "Mark read failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // ── #3008: connections from outside (a web-only fleet) ──
  // GET /ui/outside: the state (any admin; over the outside link too). What changes it is an admin's (the fleet asks the live
  // session each time, and which of these a link may use):
  // POST /ui/outside/enroll (a new secret, shown once; AGEND-122: {code} — the current one — while the owner's stricter
  // option is on and this is not the AgEnD computer), POST /ui/outside/enroll/confirm {code}, POST /ui/outside/remove
  // ({code} likewise), POST /ui/outside/strict {on, code?} (your own "ask for my code" switch) and POST /ui/outside/switch {on} — the
  // switch stays this computer's admin's, on a web-only fleet. Each acts on the caller's own authenticator only (per admin).
  // Never a guest (not in GUEST_ROUTES).
  if (method === "GET" && path === "/ui/outside") {
    res.setHeader("Cache-Control", "no-store");
    json(res, 200, ctx.webOutsideStatus?.(req) ?? { webOnly: false, here: false, manage: false, codeNeeded: false, strict: false, enrolled: false, enrolledAt: null, outside: false, pausedForMs: 0, link: null });
    return true;
  }
  if (method === "POST" && (path === "/ui/outside/enroll" || path === "/ui/outside/enroll/confirm" || path === "/ui/outside/remove" || path === "/ui/outside/switch" || path === "/ui/outside/strict")) {
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      res.setHeader("Cache-Control", "no-store");
      // AGEND-122: replacing or removing the authenticator asks for the current code while the owner's stricter option is on
      // and this is not the AgEnD computer's own browser (the fleet decides); the answer to a missing or wrong one is its own.
      const stepCode = body && typeof body === "object" && typeof body.code === "string" && body.code.length <= 32 ? body.code : undefined;
      const refusal = (r: { error: string; retryAfterMs?: number }): void => {
        if (r.error === "paused") { res.setHeader("Retry-After", String(Math.ceil((r.retryAfterMs ?? 60_000) / 1000))); json(res, 429, { error: "paused", retryAfterMs: r.retryAfterMs ?? null }); return; }
        json(res, r.error === "wrong" ? 401 : r.error === "unavailable" ? 503 : r.error === "code_required" ? 400 : 403, { error: r.error === "not_here" ? "outside_not_here" : r.error });
      };
      if (path === "/ui/outside/enroll") {
        const r = ctx.webOutsideBeginEnrollment?.(req, stepCode) ?? null;
        if (!r) { json(res, 403, { error: "outside_not_here" }); return; }
        if ("error" in r) { refusal(r); return; }
        json(res, 200, r);
        return;
      }
      if (path === "/ui/outside/enroll/confirm") {
        const code = body && typeof body === "object" ? body.code : undefined;
        if (typeof code !== "string" || code.length > 32) { json(res, 400, { error: "code required" }); return; }
        const r = ctx.webOutsideConfirmEnrollment?.(req, code) ?? "not_here";
        json(res, r === "ok" ? 200 : r === "not_here" ? 403 : r === "unsaved" ? 503 : r === "full" ? 409 : 400, r === "ok" ? { ok: true } : { error: r === "not_here" ? "outside_not_here" : r });
        return;
      }
      if (path === "/ui/outside/remove") {
        const r = ctx.webOutsideRemove?.(req, stepCode) ?? "not_here";
        if (typeof r === "object") { refusal(r); return; }
        json(res, r === "ok" ? 200 : r === "unsaved" ? 503 : 403, r === "ok" ? { ok: true } : { error: r === "unsaved" ? "unsaved" : "outside_not_here" });
        return;
      }
      const on = body && typeof body === "object" ? body.on : undefined;
      if (typeof on !== "boolean") { json(res, 400, { error: "on must be true or false" }); return; }
      if (path === "/ui/outside/strict") {
        // AGEND-122 (per admin): the caller's OWN "ask for my code" switch — on needs their app and asks nothing, off asks their current code.
        const sr = ctx.webOutsideStrict?.(req, on, stepCode) ?? "not_here";
        if (typeof sr === "object") { refusal(sr); return; }
        json(res, sr === "ok" ? 200 : sr === "not_here" ? 403 : sr === "unsaved" ? 503 : 409, sr === "ok" ? { ok: true } : { error: sr === "not_here" ? "outside_not_here" : sr });
        return;
      }
      const r = ctx.webOutsideSwitch?.(req, on) ?? "not_here";
      json(res, r === "ok" ? 200 : r === "not_here" ? 403 : r === "unsaved" ? 503 : 409, r === "ok" ? { ok: true } : { error: r === "not_here" ? "outside_not_here" : r });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Outside connections change failed");
      try { json(res, 500, { error: "outside_failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // ── Refs #3061 (P2a): signing a new device in with its 8-character code (a web-only fleet) ──
  // GET /ui/devices: whether this is such a fleet and whether THIS session may approve (it is the verified owner — this
  // computer's admin here, or signed in from outside with the authenticator's code). POST /ui/devices/lookup {code}: the
  // request that code names, for the confirm screen; POST /ui/devices/approve {code} and /ui/devices/deny {code}. Every
  // one asks the live session again in the fleet (webDeviceLoginAct) and answers 403 `owner_required` to anyone else —
  // a guest, a LAN or device-approved session, the CLI's header token. Over the public link only for the owner who
  // signed in from outside. A decision hands the new device nothing: its session is made by its own next poll.
  if (method === "GET" && path === "/ui/devices") {
    res.setHeader("Cache-Control", "no-store");
    json(res, 200, ctx.webDevicesStatus?.(req) ?? { webOnly: false, owner: false, devices: [] });
    return true;
  }
  // Refs #3061 (P2b): POST /ui/devices/signout {handle} — the verified owner ends another signed-in device. The same
  // authority as approving one, asked of the live session in the fleet after the body is in (webDeviceSignOut answers
  // 403 `owner_required` to anyone else before it looks the handle up). Over the public link only for the owner signed in
  // from outside, like approving.
  if (method === "POST" && path === "/ui/devices/signout") {
    const act = ctx.webDeviceSignOut?.bind(ctx);
    if (!act) { json(res, 404, { error: "not_found" }); return true; }
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const handle = body && typeof body === "object" ? body.handle : undefined;
      if (typeof handle !== "string" || !/^[0-9a-f]{16}$/.test(handle)) { json(res, 400, { error: "handle required" }); return; }
      res.setHeader("Cache-Control", "no-store");
      const r = act(req, handle);
      json(res, r.status, r.body);
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Device sign-out failed");
      try { json(res, 500, { error: "devices_failed" }); } catch { /* already answered */ }
    });
    return true;
  }
  // M-5444: GET /ui/chat-copy → { offered, on }: may this sign-in keep recent chats in its browser, and does it. POST { on } changes it, for this account in
  // this browser (a cookie: web-chat-copy.ts); turned on, the answer carries the key.
  if ((method === "GET" || method === "POST") && path === "/ui/chat-copy") {
    (async () => {
      res.setHeader("Cache-Control", "private, no-store");
      if (method === "GET") { const a = chatCopyAdmission(req, ctx); json(res, 200, a ? { offered: true, on: !a.off } : { offered: false, on: false }); return; }
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (!body || typeof body.on !== "boolean") { json(res, 400, { error: "on must be true or false" }); return; }
      const a = chatCopyAdmission(req, ctx);
      if (!a) { json(res, 403, { error: "chat_copy_not_offered" }); return; }
      const key = body.on ? ctx.chatCopy!.keyFor(a.sessionId, tokenEpoch(ctx.webToken!)) : {};
      const cookies = chatCopyOffCookies(a.cookie, { publicLink: a.link, secure: isSecureRequest(req), host: req.headers.host }, a.session.owner, !body.on);
      if (!key || !cookies) { json(res, 500, { error: "chat_copy_not_saved" }); return; }
      addCookies(res, cookies);
      json(res, 200, { offered: true, on: body.on, ...key });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Chat copy choice failed");
      try { json(res, 500, { error: "chat_copy_failed" }); } catch { /* already answered */ }
    });
    return true;
  }
  // M-5444: POST /ui/chat-opened — how long a chat took to show its first message (chat-open-log.ts): one log line. An admin session's page only, on
  // every listener; which kind of link it was is read from the connection. 204 whether it was written or over the limit: the page does nothing with it.
  if (method === "POST" && path === "/ui/chat-opened") {
    (async () => {
      let body: unknown;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      if (verdict.kind !== "allow" || verdict.via !== "session" || verdict.session.tier !== "admin") { json(res, 403, { error: "admin_session_only" }); return; }
      const opened = parseChatOpened(body);
      if (!opened) { json(res, 400, { error: "bad_report" }); return; }
      const link = gatewayRequestContext(req);
      if (chatOpenedAllowed()) ctx.logger.info(chatOpenedLine(opened, !link ? "local" : link.named ? "fixed" : "temporary"));
      res.writeHead(204, { "Cache-Control": "no-store" }); res.end();
    })().catch(() => { try { json(res, 500, { error: "not_logged" }); } catch { /* already answered */ } });
    return true;
  }
  // S-120 (D2a): POST /ui/public-link/close — 「立即關閉公開連結」 in Settings → 存取與安全 → 總覽. An admin session,
  // over the public link too (M-3278), never
  // a guest, a read-only session or the CLI's header token. It only closes — nothing here opens a link — the way the chat
  // menu's 確定關閉 does (its remembered owner forgotten, so auto_open never reopens a deliberate close). A web-only fleet's
  // outside link is the owner's switch on this computer (#3008): 409 outside_link, left open.
  if (method === "POST" && path === "/ui/public-link/close") {
    const act = ctx.closePublicLinkFromWeb?.bind(ctx);
    if (!act) { json(res, 404, { error: "not_found" }); return true; }
    (async () => {
      try { await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      if (verdict.kind !== "allow") { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
      if (verdict.via !== "session" || verdict.session?.tier !== "admin") { json(res, 403, { error: "public_link_close_needs_an_admin_session" }); return; }
      res.setHeader("Cache-Control", "no-store");
      // M-3278: closed over the link itself, the close ends the very connection this answer would travel on — so the
      // answer goes first (202), then the link closes; a refusal (an outside-owned link, say) is logged.
      if (gatewayRequestContext(req)) {
        json(res, 202, { ok: true, closing: true });
        setImmediate(() => { void act().then(r => { if (r.status >= 300) ctx.logger.info({ status: r.status, body: r.body }, "Public link close over the link refused"); },
          err => ctx.logger.error({ err: (err as Error).message }, "Public link close failed")); });
        return;
      }
      const r = await act();
      json(res, r.status, r.body);
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Public link close failed");
      try { json(res, 500, { error: "public_link_close_failed" }); } catch { /* already answered */ }
    });
    return true;
  }
  if (method === "POST" && (path === "/ui/devices/lookup" || path === "/ui/devices/approve" || path === "/ui/devices/deny")) {
    const act = ctx.webDeviceLoginAct?.bind(ctx);
    if (!act) { json(res, 404, { error: "not_found" }); return true; }
    const op = path === "/ui/devices/lookup" ? "lookup" : path === "/ui/devices/approve" ? "approve" : "deny";
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const code = body && typeof body === "object" ? body.code : undefined;
      if (typeof code !== "string" || code.length > 32) { json(res, 400, { error: "code required" }); return; }
      res.setHeader("Cache-Control", "no-store");
      const r = act(req, op, code);
      if (typeof r.body.retryAfterMs === "number") res.setHeader("Retry-After", String(Math.ceil(r.body.retryAfterMs / 1000)));
      json(res, r.status, r.body);
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "New device approval failed");
      try { json(res, 500, { error: "devices_failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // ── alpha.2 (M-2300): an agent's Windows request, decided by a web-only fleet's owner in Needs you ──
  // The list is the owner's only: anyone else (a guest, a LAN or public-link session, a chat fleet's admin) reads an
  // empty one, so nothing actionable ever reaches them. The stream's `agent_proposals` event carries nothing.
  if (method === "GET" && path === "/ui/agent-proposals") {
    const list = ctx.webAgentProposals?.(req) ?? null;
    json(res, 200, { owner: list !== null, proposals: list ?? [] });
    return true;
  }
  const proposalMatch = method === "POST" ? /^\/ui\/agent-proposals\/([0-9a-f]{32})$/.exec(path) : null;
  if (proposalMatch) {
    if (!ctx.webDecideAgentProposal) { json(res, 404, { error: "not_found" }); return true; }
    const decide = ctx.webDecideAgentProposal.bind(ctx), id = proposalMatch[1]!;
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const decision = body && typeof body === "object" ? body.decision : undefined;
      if (decision !== "confirm" && decision !== "reject") { json(res, 400, { error: "decision must be confirm or reject" }); return; }
      const r = await decide(req, id, decision);
      if (!res.headersSent && !res.destroyed) json(res, r.status, r.body);
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Agent request decision failed");
      try { json(res, 500, { error: "decide_failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  if (method === "POST" && path === "/ui/needs/hub-owner-question") {
    (async () => {
      const readActor = () => adminAdmissionOf(req, url, ctx) ? ctx.hubPolicyAdminActor?.(req, url) ?? null : null;
      const initial = readActor();
      if (!initial) { json(res, 403, { error: "verification-required" }); return; }
      const actor = () => {
        const latest = readActor();
        return latest?.platform === initial.platform && latest.adapterId === initial.adapterId &&
          latest.userId === initial.userId ? latest : null;
      };
      const body = await parseBody(req);
      if (!permitWebContinuation(req, res, ctx)) return;
      if (!actor()) { json(res, 403, { error: "verification-required" }); return; }
      if (typeof body.id !== "string" || body.id.length > 128 || !["allow", "decline"].includes(String(body.decision))) {
        json(res, 400, { error: "invalid" }); return;
      }
      const ok = ctx.decideOwnerQuestion?.(body.id, body.decision as "allow" | "decline", actor);
      json(res, ok ? 200 : 409, { ok: !!ok });
    })().catch(() => { if (!res.headersSent) json(res, 400, { error: "invalid" }); });
    return true;
  }
  if (method === "POST" && path === "/ui/needs/hub-close") {
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "invalid" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const actor = ctx.contactActor?.(req, url);
      if (!actor) { json(res, 403, { error: "verification-required", code: "verification-required" }); return; }
      if (typeof body.id !== "string" || body.id.length > 200) { json(res, 400, { error: "invalid" }); return; }
      if (!ctx.closeHubHeld) { json(res, 503, { error: "unavailable", code: "unavailable" }); return; }
      const out = await ctx.closeHubHeld(body.id, actor);
      json(res, out.status, { code: out.code, ...(out.status === 200 ? { ok: true } : { error: out.code }) });
    })().catch(() => { if (!res.headersSent) json(res, 503, { error: "unavailable", code: "unavailable" }); });
    return true;
  }
  // M-4097 P3: Needs you → a first Hub sharing policy chosen here. Only a verified administrator (contactActor, re-read
  // inside the save); only P2's rendered choice by its id and level — the page never sends policy text.
  if (method === "POST" && path === "/ui/needs/hub-policy") {
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "invalid", code: "invalid" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (!ctx.contactActor?.(req, url)) { json(res, 403, { error: "verification-required", code: "verification-required" }); return; }
      const { agent, id, level } = body ?? {};
      if (typeof agent !== "string" || agent.length > 200 || typeof id !== "string" || id.length > 200 || (level !== 1 && level !== 2 && level !== 3)) {
        json(res, 400, { error: "invalid", code: "invalid" }); return;
      }
      if (!ctx.saveHubPolicyChoice) { json(res, 503, { error: "unavailable", code: "unavailable" }); return; }
      const out = await ctx.saveHubPolicyChoice(agent, id, level, () => ctx.contactActor?.(req, url) ?? null);
      json(res, out.status, { code: out.code, ...(out.status === 200 ? { ok: true, ...(out.text ? { text: out.text } : {}) } : { error: out.code }) });
    })().catch(() => { if (!res.headersSent) json(res, 503, { error: "unavailable", code: "unavailable" }); });
    return true;
  }
  if (method === "POST" && path === "/ui/needs/claude-safeguard") {
    res.setHeader("Cache-Control", "private, no-store");
    const first = prefsViewer(req, url, ctx);
    const authorized = () => {
      const v = prefsViewer(req, url, ctx);
      return !!first?.epoch && v?.epoch === first.epoch && v.via === "session" && !!v.person &&
        v.person === first.person && !v.guest && v.canWrite && !linkRestricted(req, url, ctx);
    };
    if (!authorized()) { json(res, 403, {}); return true; }
    (async () => {
      let body;
      try { body = await parseBody(req); } catch { json(res, 400, {}); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const { id, action, model, confirmed, planId } = body ?? {};
      const isTrimAction = action === "inspect-trim" || action === "trim" || action === "undo-trim";
      if (isTrimAction) {
        const validId = typeof id === "string" && id.length <= 250 && (
          (action === "undo-trim" && id.startsWith("trim-undo:")) ||
          ((action === "inspect-trim" || action === "trim") && id.startsWith("model:"))
        );
        const validArgs =
          (action === "inspect-trim") ||
          (action === "trim" && confirmed === true && typeof planId === "string" && planId.length > 0 && planId.length <= 128) ||
          (action === "undo-trim" && confirmed === true);
        if (!validId || !validArgs) { json(res, 400, {}); return; }
        if (!authorized()) { json(res, 403, {}); return; }
        const actor = { person: first!.person!, epoch: first!.epoch! };
        const result = await ctx.resolveClaudeSafeguardTrim?.(id, action, typeof planId === "string" ? planId : "", actor, authorized);
        if (!authorized()) { json(res, 403, {}); return; }
        if (!result) { json(res, 409, { ok: false, code: "failed" }); return; }
        json(res, result.ok ? 200 : 409, result);
        return;
      }
      if (typeof id !== "string" || id.length > 250 || !id.startsWith("safeguard:") ||
          (action !== "models" && action !== "switch" && action !== "rewind") || (action === "rewind" && confirmed !== true) ||
          (action === "switch" && (typeof model !== "string" || !model || model.length > 200))) {
        json(res, 400, {}); return;
      }
      if (!authorized()) { json(res, 403, {}); return; }
      const result = await ctx.resolveClaudeSafeguard?.(id, action, action === "switch" && typeof model === "string" ? model : "", authorized);
      if (!authorized()) { json(res, 403, {}); return; }
      json(res, result ? 200 : 409, result ?? {});
    })().catch(() => { if (!res.headersSent) json(res, 500, {}); });
    return true;
  }
  // M-3632: Needs you → "Try again" on held Hub work: back through the Hub's checks, never a blind delivery.
  if (method === "POST" && path === "/ui/needs/hub-retry") {
    if (!ctx.retryHubHeld) { json(res, 404, { error: "not-found", code: "not-found" }); return true; }
    // M-3680: over the public link, an admin session's (decision 7933bf90); a read-only session or a guest there: no.
    if (linkRestricted(req, url, ctx)) { json(res, 403, { error: "forbidden", code: "forbidden" }); return true; }
    const retry = ctx.retryHubHeld.bind(ctx);
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const id = body && typeof body === "object" ? body.id : undefined;
      if (typeof id !== "string" || id.length > 200) { json(res, 400, { error: "id required" }); return; }
      const out = retry(id);
      json(res, out.status, out.status === 200 ? { ok: true, code: out.code } : { error: out.code, code: out.code });
    })().catch(() => { if (!res.headersSent) json(res, 500, { error: "failed" }); });
    return true;
  }
  if ((method === "GET" || method === "POST") && path === "/ui/needs/read") {
    res.setHeader("Cache-Control", "private, no-store");
    const first = prefsViewer(req, url, ctx);
    if (!first?.epoch || !first.person || first.guest || first.via !== "session") { json(res, 403, {}); return true; }
    const epoch = first.epoch;
    const viewer = first.person === OPERATOR ? "session:" + epoch : "person:" + first.person;
    (async () => {
      let patch;
      if (method === "POST") {
        try { patch = needsReadPatch(await parseBody(req)); } catch { /* malformed */ }
        if (!permitWebContinuation(req, res, ctx)) return;
        if (!patch) { json(res, 400, {}); return; }
        const current = prefsViewer(req, url, ctx);
        if (patch.epoch !== epoch || current?.epoch !== epoch || current.person !== first.person || current.guest || !current.canWrite) {
          json(res, 403, {}); return;
        }
      }
      try { json(res, 200, { epoch, writable: first.canWrite, reads: needsReads(ctx.dataDir, viewer, patch) }); }
      catch { json(res, 500, {}); }
    })();
    return true;
  }
  if (method === "POST" && path === "/ui/needs/ack") {
    if (!ctx.acknowledgeNeedsItem) { json(res, 404, { error: "Nothing to acknowledge here" }); return true; }
    const acknowledge = ctx.acknowledgeNeedsItem.bind(ctx);
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const id = body && typeof body === "object" ? body.id : undefined;
      if (typeof id !== "string") { json(res, 400, { error: "id required" }); return; }
      if (id.startsWith("contact-suggest:")) {
        try {
          if (ctx.acknowledgeContactSuggestionFromWeb) ctx.acknowledgeContactSuggestionFromWeb(id.slice("contact-suggest:".length), req, url);
          else {
            const actor = ctx.contactActor?.(req, url);
            if (!actor || !ctx.acknowledgeContactSuggestion) throw Error("verification-required");
            ctx.acknowledgeContactSuggestion(id.slice("contact-suggest:".length), actor);
          }
          json(res, 200, { acknowledged: true });
        } catch (err) {
          const code = err instanceof Error ? err.message : "";
          if (code === "forbidden" || code === "verification-required") json(res, 403, { error: code, code });
          else {
            const raw = err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
            const cause = typeof raw === "string" && /^[A-Z][A-Z0-9_]{1,48}$/.test(raw) ? raw : "unknown";
            ctx.logger.error({ code: cause }, "Contact suggestion dismissal could not be saved");
            json(res, 503, { error: "unavailable", code: "unavailable" });
          }
        }
        return;
      }
      const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      if (verdict.kind !== "allow") { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
      if ((id.startsWith("hub-address:") || id.startsWith("hub-external-spike:") || id === "hub-room-history") && !(verdict.via === "session" && verdict.session?.tier === "admin")) { json(res, 403, { error: "forbidden", code: "forbidden" }); return; }
      const principal = verdict.via === "session" && verdict.session ? `web:${verdict.session.handle}` : "cli";
      const r = acknowledge(id, principal);
      json(res, r.status, r.status === 200 ? { acknowledged: true, message: r.message } : { error: r.message });
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Needs you acknowledge failed");
      try { json(res, 500, { error: "Acknowledge failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // #1269: an instance's chat command (/ctx, /compact, /clear, /model, …) — a session write (CSRF, checked by the
  // gate), run through the platforms' own handlers and command table. The public link is told it is one (/save is
  // refused there).
  // ── #1939 S2b: this browser's authorization — what the app shows (GET), and "Authorize this browser" (POST: posts the
  // Confirm card in the account's DM). Judged on this request (§3), never touching the session.
  if (path === "/ui/authorization" && (method === "GET" || method === "POST")) {
    const judge = () => {
      const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      return { session: v.kind === "allow" && v.via === "session" ? v.session : null, gateway: !!gatewayRequestContext(req), peer: webPeerOf(req) };
    };
    res.setHeader("Cache-Control", "no-store");
    if (method === "GET") {
      if (!ctx.webSessionAuthorization) { json(res, 404, { error: "not available" }); return true; }
      const fixedLink = fixedLinkMark(req, ctx);   // #6243: what the page's own mark said at load, now
      json(res, 200, { ...ctx.webSessionAuthorization(judge()), ...(fixedLink ? { fixedLink } : {}) });
      return true;
    }
    if (!ctx.requestSessionAuthorization) { json(res, 404, { error: "not available" }); return true; }
    const ask = ctx.requestSessionAuthorization.bind(ctx);
    (async () => {
      try { await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const r = await ask(judge());                                              // asked again now the body is in
      // A refusal is an answer the page shows (pending, three this hour, why not), not a failed request: 200 with
      // ok: false — a 4xx would be logged as an error in the browser's console every time.
      json(res, 200, r);
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Web authorization request failed");
      try { json(res, 500, { error: "Request failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  if (method === "POST" && path === "/ui/command") {
    if (!ctx.webCommand) { json(res, 404, { error: "Not available" }); return true; }
    const run = ctx.webCommand.bind(ctx);
    // #2855: a guest — an in-scope agent, while guests may chat, the table's "anyone" commands only (runWebCommand), at
    // most GUEST_COMMAND_RUNS a minute per account and one at a time.
    const guest = guestRequestOf(req), account = guest ? `${guest.owner.adapterId}:${guest.owner.userId}` : "";
    if (guest) {
      const limit = ctx.guestCommandRuns?.check(account);
      if (limit && !limit.ok) { res.setHeader("Retry-After", String(limit.retry_after_s)); json(res, 429, { error: "guest_commands_rate_limited", retry_after_s: limit.retry_after_s }); return true; }
      if (guestCommandsRunning.has(account)) { json(res, 429, { error: "guest_command_running" }); return true; }
    }
    const arrival = webAuthorityOf(req, url, ctx);                         // #1939 §3: on arrival, and again after the body
    (async () => {
      let body: Record<string, unknown>;
      try { body = await parseBody(req); } catch { json(res, 400, { error: "Invalid JSON" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length <= max ? v : undefined);
      const instance = str(body?.instance, 128), command = str(body?.command, 32);
      if (!instance || !isSafeInstanceName(instance) || !command) { json(res, 400, { error: "instance and command required" }); return; }
      if(isNativeExecInstance(ctx.fleetConfig?.instances[instance])){json(res,400,{error:"This runtime does not support CLI control commands; use Agent settings or Cancel"});return;}
      if(isNativePaneInstance(ctx.fleetConfig?.instances[instance])){
        if(!nativeCliAuthorization(req,url,ctx)){json(res,403,{error:"Windows runtime requires an administrator on the local dashboard"});return;}
        if(command!=="model"){json(res,400,{error:"This persistent Windows runtime supports the model command; use its shared controls for other actions"});return;}
      }
      if (body.args !== undefined && str(body.args, MAX_COMMAND_ARGS) === undefined) { json(res, 400, { error: "args too long" }); return; }
      if (body.action !== undefined && !["refresh", "more", "refreshAll"].includes(body.action as string)) { json(res, 400, { error: "invalid model action" }); return; }
      if (body.confirm !== undefined && !(typeof body.confirm === "string" && /^[0-9a-f]{32}$/.test(body.confirm))) { json(res, 400, { error: "invalid confirmation" }); return; }
      const person = webPersonOr401(req, res, url, ctx);                    // #1827: asked again, now the body is in
      if (!person) return;
      if (guest) {
        if (!guest.current()) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
        const refused = guestChatRefusal(guest, instance);
        if (refused) { json(res, refused.status, { error: refused.error }); return; }
        if (guestCommandsRunning.has(account)) { json(res, 429, { error: "guest_command_running" }); return; }
        // The budget again, now (#2857 review): commands that ran while this body was on its way have counted.
        const budget = ctx.guestCommandRuns?.check(account);
        if (budget && !budget.ok) { res.setHeader("Retry-After", String(budget.retry_after_s)); json(res, 429, { error: "guest_commands_rate_limited", retry_after_s: budget.retry_after_s }); return; }
        guestCommandsRunning.add(account);
        ctx.guestCommandRuns?.record(account);
      }
      if(isNativePaneInstance(ctx.fleetConfig?.instances[instance]) && body.action){
        if(command!=="model" || body.action!=="refresh" || body.args){json(res,400,{error:"invalid model action"});return;}
        const target=ctx.fleetConfig!.instances[instance];
        try {
          const refreshed=await refreshNativeModelCatalog(req,url,ctx,{backend:target.backend!,instance});
          if(!stillAuthorized(req,res,url,ctx))return;
          if(!refreshed || ctx.fleetConfig?.instances[instance]!==target || !nativeCliAuthorization(req,url,ctx)){json(res,409,{error:"model target changed"});return;}
          json(res,200,{choices:{current:target.model??null,options:refreshed.models.map(m=>({id:m.id,label:m.label})),actions:["refresh"]}});
        }catch{if(stillAuthorized(req,res,url,ctx))json(res,503,{error:t("model.refresh_failed")});}return;
      }
      try {
        const { authority } = confirmAfterBody(arrival, webAuthorityOf(req, url, ctx, instance));
        const identity = webIdentityOf(req, url, ctx);
        const gw = !!gatewayRequestContext(req);
        const localAdmin = !gw && !guest && adminAdmissionOf(req, url, ctx) !== null;
        const r = await run({ instance, command, args: str(body.args, MAX_COMMAND_ARGS), confirm: body.confirm as string | undefined, ...(body.action ? { action: body.action as WebModelAction } : {}) },
          // M-3278 (decision 7933bf90): `publicLink` is a request over the link by anyone but an admin session — the link's
          // admin runs /save and gets /model and /backend's Sign in, as on the local dashboard.
          { publicLink: gw && !adminAdmissionOf(req, url, ctx), gateway: gw, localAdmin, person, authority, ...(identity ? { identity } : {}), sessionHandle: webSessionHandleOf(req, url, ctx), ...(guest ? { guest: true } : {}) });
        if (!stillAuthorized(req, res, url, ctx)) return;
        json(res, r.status, r.body);
      } finally { if (guest) guestCommandsRunning.delete(account); }
    })().catch(err => {
      ctx.logger.error({ err: (err as Error).message }, "Web command failed");
      try { json(res, 500, { error: "Command failed" }); } catch { /* already answered */ }
    });
    return true;
  }

  // ── Instance operations ────────────────────────────────

  // Stop the agent's current reply — what Telegram's cancel button and /cancel do: Esc into the CLI, and the
  // messages still waiting for it are dropped. Not /ui/stop, which stops the instance's process.
  const cancelMatch = path.match(/^\/ui\/cancel\/([^/]+)$/);
  if (method === "POST" && cancelMatch) {
    let name: string;
    try { name = decodeURIComponent(cancelMatch[1]!); } catch { json(res, 400, { error: "Bad instance name" }); return true; }
    // Own keys only: "constructor" is in every object and names no instance.
    const known = registeredChatInstance(ctx, name) || ctx.daemons.has(name);
    if (!ctx.cancelInstance || !known) {
      json(res, 404, { error: `Instance not found: ${name}` });
      return true;
    }
    // #1920 step 2b: a guest's Cancel is the platform button's (anyone allowed there), while guests may chat.
    const cancelRefused = guestChatRefusal(guestRequestOf(req), name);
    if (cancelRefused) { json(res, cancelRefused.status, { error: cancelRefused.error }); return true; }
    if (!ctx.cancelInstance(name)) { json(res, 409, { error: `${name} is not running` }); return true; }
    ctx.eventLog?.logActivity("cancel", webPersonOf(req, url, ctx)?.name ?? WEB_NAME_FALLBACK, "stop the current reply", name);
    json(res, 200, { cancelled: name });
    return true;
  }

  const stopMatch = path.match(/^\/ui\/stop\/(.+)$/);
  if (method === "POST" && stopMatch) {
    const name = decodeURIComponent(stopMatch[1]);
    if (!ctx.fleetConfig?.instances[name]) {
      json(res, 404, { error: `Instance not found: ${name}` });
      return true;
    }
    (async () => {
      try {
        await ctx.stopInstanceByPerson(name);
        statusChanged(ctx);
        json(res, 200, { stopped: name });
      } catch (err) {
        json(res, 500, { error: (err as Error).message });
      }
    })();
    return true;
  }

  const startMatch = path.match(/^\/ui\/start\/(.+)$/);
  if (method === "POST" && startMatch) {
    const name = decodeURIComponent(startMatch[1]);
    const config = ctx.fleetConfig?.instances[name];
    if (!config) {
      json(res, 404, { error: `Instance not found: ${name}` });
      return true;
    }
    const topicMode = daemonTopicMode(ctx.fleetConfig);
    (async () => {
      let held = false;
      try {
        await withSpawnHoldReply(async message => { held = true; json(res, 202, { held: true, message, instance: name }); },
          () => ctx.startInstance(name, config, topicMode ?? false, "fleet-topic", true));
        statusChanged(ctx);
        if (!held) json(res, 200, { started: name });
      } catch (err) {
        if (!held) json(res, 500, { error: (err as Error).message });
        else ctx.logger.error({ err, name }, "Held instance action failed");
      }
    })();
    return true;
  }

  // M-4350 (sub-topic chats §3): what a delete would discard, asked by the delete dialogs before they ask the person.
  const changesMatch = path.match(/^\/ui\/instances\/(.+)\/worktree-changes$/);
  if (method === "GET" && changesMatch) {
    const admission = adminAdmissionOf(req, url, ctx);
    if (!admission || guestRequestOf(req)) { json(res, 403, { error: "admin_required" }); return true; }
    const name = decodeURIComponent(changesMatch[1]);
    const config = ctx.fleetConfig && Object.hasOwn(ctx.fleetConfig.instances, name) ? ctx.fleetConfig.instances[name] : undefined;
    if (!config) { json(res, 404, { error: `Instance not found: ${name}` }); return true; }
    const finish = (result: { worktree: boolean; changes: number | null; preview?: string }) => {
      if (adminAdmissionOf(req, url, ctx) !== admission) { json(res, 403, { error: "admin_required" }); return; }
      json(res, 200, result);
    };
    void worktreeChanges(config, ctx.getInstanceDir(name), undefined, true).then(
      (w) => finish(w ? { worktree: true, changes: w.changes, preview: w.preview } : { worktree: false, changes: 0 }),
      () => finish({ worktree: true, changes: null }));
    return true;
  }

  const deleteMatch = path.match(/^\/ui\/instances\/(.+)\/delete$/);
  if (method === "POST" && deleteMatch) {
    // A confirmed Settings replay has its own execution permit, rechecked by permitWebContinuation.
    const execution = isSettingsReplay(req) ? settingsRequestExecution(req) : undefined;
    const admission = execution ? null : adminAdmissionOf(req, url, ctx);
    if ((!execution && !admission) || guestRequestOf(req)) { json(res, 403, { error: "admin_required" }); return true; }
    const name = decodeURIComponent(deleteMatch[1]);
    if (!ctx.fleetConfig?.instances[name] && ctx.classicRoomFor?.(name)) {
      json(res, 409, { error: t("web.delete_classic_room", name) });   // M-5847: ended by /stop in the room, never from here
      return true;
    }
    if (!ctx.fleetConfig?.instances[name]) {
      json(res, 404, { error: `Instance not found: ${name}` });
      return true;
    }
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        if (!execution && adminAdmissionOf(req, url, ctx) !== admission) { json(res, 403, { error: "admin_required" }); return; }
        if (body.confirm !== `delete ${name}`) {
          json(res, 400, { error: `Confirmation required: { "confirm": "delete ${name}" }` });
          return;
        }
        // M-4350: the dialog showed the worktree's uncommitted changes and the person chose to delete anyway.
        const authorization = authorizeDashboardRemoval(body.discard_changes === true, body.worktree_preview);
        // The same removal as delete_instance: the agent, then its own topic (the user's default), said truthfully.
        let topic: TopicDeleteOutcome | null = null;
        if (ctx.removeInstanceAndTopic) {
          topic = await ctx.removeInstanceAndTopic(name, authorization, { deleteTopic: true, ...(execution ? { execution } : {}) });
        } else if (execution) await ctx.removeInstance(name, authorization, execution);
        else await ctx.removeInstance(name, authorization);
        statusChanged(ctx);
        json(res, 200, { deleted: name, ...topicFields(name, topic) });
      } catch (err) {
        if (err instanceof UncommittedWorktreeError || err instanceof WorktreeInUseError || err instanceof AgentProcessRunningError) json(res, 409, uncommittedBody(err));
        else json(res, 500, { error: (err as Error).message });
      }
    })();
    return true;
  }

  // ── Instance detail ────────────────────────────────────

  const detailMatch = path.match(/^\/ui\/instance\/(.+)$/);
  if (method === "GET" && detailMatch) {
    const name = decodeURIComponent(detailMatch[1]);
    // An own key only: an inherited name ("constructor") is no instance. #1523 N2: a ClassicBot room is one too — its
    // own summary (classicBot.yaml), never read as a fleet.yaml agent.
    const instances = ctx.fleetConfig?.instances ?? {};
    const fleetConfig = Object.prototype.hasOwnProperty.call(instances, name) ? instances[name] : undefined;
    const room = fleetConfig ? null : ctx.classicRoomFor?.(name) ?? null;
    if (!fleetConfig && !room) {
      json(res, 404, { error: `Instance not found: ${name}` });
      return true;
    }
    const config = fleetConfig ?? { working_directory: "", backend: room!.backend, display_name: room!.display_name ?? undefined, description: room!.description ?? undefined };
    const statusFile = join(ctx.getInstanceDir(name), "statusline.json");
    let statusline: Record<string, unknown> = {};
    try { statusline = JSON.parse(readFileSync(statusFile, "utf-8")); } catch { /* */ }

    const activity = ctx.eventLog?.listActivity({ since: new Date(Date.now() - 3600_000).toISOString(), limit: 50 }) ?? [];
    const instanceActivity = (activity as { sender?: string; receiver?: string }[]).filter(
      a => a.sender === name || a.receiver === name,
    );

    // Backend: instance → fleet default → claude-code
    const backend = config.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code";
    // Context: aligned with /ctx — resolveInstanceContext, not statusline
    const { context } = resolveInstanceContext(ctx.dataDir, name, backend, { source: ctx.getPaneContextSource?.(name), reported: ctx.reportedContext?.(name) });
    const context_pct = context; // null when unavailable, not 0
    // M-4428: the window, the tokens in use and Claude's last automatic compaction (the status row's rule).
    const contextWindow = context_pct == null ? {} : contextFacts(backend, { statusline,
      autocompact: backend === "claude-code" ? readAutocompactCached(ctx.getInstanceDir(name)) : null });
    // Model: Claude Code has live statusline, others use the effective resolver (aligned with /ctx).
    const statuslineModel = backend === "claude-code" ? readStatuslineModel(ctx.dataDir, name) : null;
    const resolved = ctx.resolveInstanceModel?.(name);
    const model = statuslineModel ?? resolved?.display ?? ctx.modelDisplayForInstance?.(name);
    const model_source = statuslineModel ? "live" : (resolved?.source ?? "unresolved");
    // Effort: aligned with /ctx's effortLineFor — unsupported and antigravity don't show effort.
    const effortStrategy = ctx.effortStrategyFor?.(name) ?? "unsupported";
    const isAgy = backend === "antigravity" || backend === "agy";
    const effortResolved = ctx.resolveInstanceEffort?.(name);
    const effort = (effortStrategy === "unsupported" || isAgy) ? null : (effortResolved?.effort ?? null);
    const effort_source = (effortStrategy === "unsupported" || isAgy) ? null : (effortResolved?.source ?? "unset");
    // M-4466: none set, the level the CLI reports in use (Details shows it as that level (default)).
    const effort_observed = effort_source === "unset" ? ctx.observedEffortFor?.(name) ?? null : null;   // a ClassicBot room's too (Prism on #5211)

    // The instance's other fleet.yaml fields this read shows (the context's type names only the ones it always needed).
    const more = config as { tags?: unknown; channel_id?: unknown; general_topic?: unknown };
    // Where it is bound, as the fleet resolves it (getInstanceAdapterId): no channel_id means the first connection —
    // "web only" only when the fleet has none (#1561 review).
    const fc = ctx.fleetConfig as { channels?: Array<{ id?: string; type?: string }>; channel?: { id?: string; type?: string } } | undefined;
    const connections = fc?.channels ?? (fc?.channel ? [fc.channel] : []);
    const first = connections[0] ? (connections[0].id ?? connections[0].type ?? null) : null;
    const explicit = typeof more.channel_id === "string" ? more.channel_id : null;
    json(res, 200, {
      name,
      status: ctx.getInstanceStatus(name),
      description: config.description,
      display_name: config.display_name,
      working_directory: room ? null : config.working_directory,
      // #1523 N2 (Q1 = B): the read-only config summary on Details — tags and where it is bound. Nothing secret.
      kind: room ? "classic" : "agent",
      tags: room ? ["classic"] : Array.isArray(more.tags) ? more.tags.filter((x: unknown): x is string => typeof x === "string") : [],
      binding: room ? null : {
        channel_id: explicit ?? first,
        implicit: explicit === null && first !== null,      // bound to the first connection by default
        topic_id: config.topic_id != null ? String(config.topic_id) : null,
        general_topic: more.general_topic === true,
      },
      ...(room ? { room: { name: room.name, channel_id: room.channel_id, adapter_id: room.adapter_id } } : {}),
      backend,
      context_pct,
      ...contextWindow,
      model,
      model_source,
      ...(backend === "claude-code" ? { model_observation: ctx.modelObservationForInstance?.(name) ?? null } : {}),
      effort,
      effort_source,
      ...(effort_observed ? { effort_observed } : {}),
      statusline,
      recent_activity: instanceActivity.slice(0, 20),
      // M-3522: the files the agent's CLI loads every session and their sizes and limits, for the Details card.
      ...(!fleetConfig || pairedLinux(fleetConfig) || isWindowsInstance(fleetConfig) ? {} : {
        instruction_files: ctx.checkInstructionFiles ? ctx.checkInstructionFiles(name)
          : instructionFileSizes(config, backend, { instanceDir: ctx.getInstanceDir(name) }),
      }),
    });
    return true;
  }

  // ── Restart (with auth — unifies /restart/:name) ─────

  const restartMatch = path.match(/^\/ui\/restart\/(.+)$/);
  if (method === "POST" && restartMatch) {
    const name = decodeURIComponent(restartMatch[1]);
    (async () => {
      let held = false;
      try {
        await withSpawnHoldReply(async message => { held = true; json(res, 202, { held: true, message, instance: name }); },
          () => ctx.restartSingleInstance(name, { explicit: true }));
        statusChanged(ctx);
        if (!held) json(res, 200, { restarted: name });
      } catch (err) {
        const status = (err as Error).message.includes("not found") ? 404 : 500;
        if (!held) json(res, status, { error: (err as Error).message });
        else ctx.logger.error({ err, name }, "Held instance action failed");
      }
    })();
    return true;
  }

  // ── Create instance ────────────────────────────────────

  if (method === "POST" && path === "/ui/instances") {
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        if (body?.runtime === "windows") { await createNativeInstance(req,res,url,ctx,body); return; }
        const firstGeneral = body?.first_general === true && Object.keys(ctx.fleetConfig?.instances ?? {}).length === 0;
        const v = validateArgs(CreateInstanceArgs, body, "create_instance");
        if (!v.ok) { json(res, 400, { error: v.error }); return; }
        // The account the form picked for this host's CLI: checked here, before anything is created, and written as the
        // agent's own backend_options.<cli>.credential_profile so its first start already runs under it.
        const account = resolveCreateAccount(ctx.dataDir, v.data as Record<string, unknown>, ctx.fleetConfig?.defaults?.backend);
        if (!account.ok) { const { ok: _ok, status, ...rest } = account; json(res, status, rest); return; }
        delete (v.data as Record<string, unknown>).credentialProfile;
        delete (v.data as Record<string, unknown>).first_general;
        if (account.backendOptions) v.data.backend_options = account.backendOptions;
        // How the new agent runs (#3731): `cli_adapter`, judged against the backend it will use.
        const adapterFields = createInstanceAdapterFields(v.data, ctx.fleetConfig?.defaults?.backend);
        if (!adapterFields.ok) { json(res, 400, { error: adapterFields.error }); return; }
        const createArgs = adapterFields.args;
        let result: unknown = null;
        let error: string | undefined;
        const respond = (r: unknown, e?: string): void => { result = r; error = e; };
        const execution = settingsRequestExecution(req);
        if (firstGeneral) await ctx.lifecycle.handleCreate(createArgs, respond, undefined, execution, undefined, undefined, undefined, undefined, undefined, undefined, true);
        else if (execution) await ctx.lifecycle.handleCreate(createArgs, respond, undefined, execution);
        else await ctx.lifecycle.handleCreate(createArgs, respond);
        if (error) {
          json(res, 400, { error });
        } else {
          statusChanged(ctx);
          json(res, 200, result);
        }
      } catch (err) {
        json(res, 500, { error: (err as Error).message });
      }
    })();
    return true;
  }

  // ── Task board ─────────────────────────────────────────

  if (method === "GET" && path === "/ui/tasks") {
    if (!ctx.scheduler) {
      json(res, 200, { tasks: [] });
      return true;
    }
    const tasks = ctx.scheduler.db.listTasks();
    json(res, 200, { tasks });
    return true;
  }


  // M-3278: the old task list's writes are an admin session's too (a read-only session reads), on any listener.
  if (method === "POST" && (path === "/ui/tasks" || /^\/ui\/tasks\/[^/]+$/.test(path)) && !path.startsWith("/ui/tasks/cards") && !path.startsWith("/ui/tasks/projects")
    && !adminAdmissionOf(req, url, ctx)) { json(res, 403, { error: "task_board_needs_an_admin_session", code: "forbidden", key: "needs_admin" }); return true; }
  if (method === "POST" && path === "/ui/tasks") {
    if (!ctx.scheduler) {
      json(res, 500, { error: "Scheduler not initialized" });
      return true;
    }
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        const parsed = parseOrReject(TaskCreateSchema, body, res);
        if (!parsed) return;
        const person = webPersonOr401(req, res, url, ctx);                // #1827: asked again, now the body is in
        if (!person) return;
        const task = ctx.scheduler!.db.createTask({
          title: parsed.title,
          description: parsed.description,
          priority: parsed.priority,
          assignee: parsed.assignee,
          created_by: person.name,                                           // #1827
        }, boardActor(req, url, ctx, person));
        json(res, 200, task);
      } catch (err) {
        json(res, 400, { error: (err as Error).message });
      }
    })();
    return true;
  }

  // ── Task board (scheduler/task-board.ts) ──────────────
  // Reads are the session's; every write is the signed-in person's, through the same rules an instance's tools use.

  if (path === "/ui/tasks/board" || path === "/ui/tasks/search" || path === "/ui/tasks/refs" || path === "/ui/tasks/work" || path === "/ui/tasks/archive" || path === "/ui/tasks/unread" || path.startsWith("/ui/tasks/cards") || path.startsWith("/ui/tasks/projects") || path.startsWith("/ui/tasks/files/")) {
    const board = ctx.scheduler?.db.board;
    // M-3668: how many days after it finished a main task leaves the board (defaults.task_board.archive_after_days).
    const archiveDays = archiveAfterDays(ctx.fleetConfig?.defaults?.task_board?.archive_after_days);
    if (!board) {
      // The page asks for the person's unread on every admin page (task-unread.js), so a fleet with no task board answers it as it does a
      // session that has none — nothing — and not with an error the browser logs as one.
      if (method === "GET" && path === "/ui/tasks/unread") { res.setHeader("Cache-Control", "no-store"); json(res, 200, { enabled: false, total: 0, cards: {} }); return true; }
      json(res, 503, { error: "The task board is not available", code: "unavailable", key: "unavailable" });
      return true;
    }
    // M-3278 (decision 7933bf90): an admin session changes the board over the public link too, as itself (boardActor), and
    // sees it whole; a read-only session over the link keeps the link's hiding.
    const gateway = linkRestricted(req, url, ctx);
    // A write is an admin session's (or the CLI's header token): a read-only session reads the board, on any listener.
    if (method !== "GET" && !adminAdmissionOf(req, url, ctx)) { json(res, 403, { error: "task_board_needs_an_admin_session", code: "forbidden", key: "needs_admin" }); return true; }
    // …nor shows the cards of instances kept out of sight (cross_instance_visibility: hidden).
    const { hiddenName, hidden, hiddenNames } = boardHiding(ctx, !!gateway);
    // #2303 review: what a visible card shows of the cards around it follows the same rule — its children, its main
    // task (a search hit's too) — and so do the words and the history a hidden instance left on it.
    // …and a hidden instance's words on a visible card are not counted, named or found there (#2304 review).
    const scope = {
      leaveOutAuthors: gateway ? Object.keys(ctx.fleetConfig?.instances ?? {}).filter(hiddenName) : [],
      ...(gateway ? { hiddenCard: hidden } : {}),
    };
    const hiddenRef = (ref: string | null) => { const c = ref ? board.findCard(ref) : undefined; return !!c && hidden(c); };
    const mentionsHidden = (v: unknown): boolean => (typeof v === "string" ? hiddenName(v) : !!v && typeof v === "object" && Object.values(v).some(mentionsHidden));
    // A main task kept out of sight is not numbered by its sub tasks either — a card's `parentId`, and the `parent`
    // of its "created" event, read as none over the link (the card number alone says a main task is there).
    // Nor is a card kept out of sight numbered anywhere else a card number is read: a card's `dependsOn` and
    // `unmetDeps` (a number kept out of the list), the `dependsOn` of an "updated" event's `changes` (kept out of both its
    // lists; a change that is then the same on both sides is not shown, nor an event with no change left), and the
    // `cascade` / `restored` of a sub task's "moved" event (the main task it was taken down with). Each number is looked up
    // once per request, whatever the number of cards that name it.
    const hiddenCodes = new Map<string, boolean>();
    const hiddenCode = (code: string): boolean => { let h = hiddenCodes.get(code); if (h === undefined) { h = hiddenRef(code); hiddenCodes.set(code, h); } return h; };
    // …`hiddenUnmet` (over the link only) says how many of the unfinished dependencies were left out, so a card that waits for
    // a card kept out of sight still reads as waiting (a clock, not "ready"): how many, never which.
    const unnumbered = <T extends { parentId: string | null; dependsOn: string[]; unmetDeps: string[]; subTopic?: CardSubTopicInfo }>(v: T): T & { hiddenUnmet?: number } => {
      const enriched = enrichCardSubTopic(v, ctx, !!gateway, hiddenName);
      if (!gateway) return enriched;
      const parentId = enriched.parentId && hiddenCode(enriched.parentId) ? null : enriched.parentId;
      const dependsOn = enriched.dependsOn.filter((c) => !hiddenCode(c));
      const unmetDeps = enriched.unmetDeps.filter((c) => !hiddenCode(c));
      return { ...enriched, parentId, dependsOn, unmetDeps, hiddenUnmet: enriched.unmetDeps.length - unmetDeps.length };
    };
    const numbered = (v: unknown): unknown => (Array.isArray(v) ? v.filter((c) => typeof c !== "string" || !hiddenCode(c)) : v);
    const CARD_CODE_RE = /\b[MSR]-\d+\b/g;
    const SHARED_LOG_RE = /^(kept sub-topic .+ open )\(shared with ([^)]+)\)$/;
    const hiddenSubTokens = new Set<string>();
    if (gateway) {
      for (const [name, cfg] of Object.entries(ctx.fleetConfig?.instances ?? {})) {
        const rec = subTopicOf(cfg);
        if (!rec || !hiddenName(name)) continue;
        hiddenSubTokens.add(name);
        if (typeof cfg?.parent === "string" && cfg.parent) hiddenSubTokens.add(cfg.parent);
        if (rec.branch) hiddenSubTokens.add(rec.branch);
      }
    }
    const leaksHiddenSub = (text: string, extraTokens?: readonly string[]): boolean => {
      if (extraTokens?.some((tok) => tok && text.includes(tok))) return true;
      for (const tok of hiddenSubTokens) if (tok && text.includes(tok)) return true;
      return false;
    };
    const mentionsHiddenCode = (text: string): boolean => {
      for (const m of text.matchAll(CARD_CODE_RE)) if (hiddenCode(m[0])) return true;
      return false;
    };
    /** Filters hidden card codes out of a shared-sub-topic log line; returns null if the line still leaks hidden info. */
    const sanitizePublicLogText = (text: string, extraTokens?: readonly string[]): string | null => {
      if (leaksHiddenSub(text, extraTokens)) return null;
      const shared = SHARED_LOG_RE.exec(text);
      if (shared) {
        const rawCodes = shared[2]!.split(",").map((s) => s.trim()).filter(Boolean);
        const visible = rawCodes.filter((c) => !hiddenCode(c));
        if (visible.length !== rawCodes.length) {
          return visible.length > 0
            ? `${shared[1]}(shared with ${visible.join(", ")})`
            : `${shared[1]}(shared with other open work)`;
        }
      }
      if (mentionsHiddenCode(text)) return null;
      return text;
    };
    /** Over a public link, a sub-topic name is verified visible only when it is live in fleetConfig and neither it nor its parent is hidden. */
    const publicSubTopicVisible = (name: unknown): boolean => {
      if (!gateway) return true;
      if (typeof name !== "string" || !name) return false;
      const cfg = ctx.fleetConfig?.instances?.[name];
      const rec = subTopicOf(cfg);
      const parent = typeof cfg?.parent === "string" && cfg.parent ? cfg.parent : null;
      return !!rec && !!parent && !hiddenName(name) && !hiddenName(parent);
    };
    /** An event as the link may read it; null when nothing of it is left to show. */
    const unnumberedEvent = <E extends { type: string; data: Record<string, unknown> }>(e: E, extraSubTokens?: readonly string[]): E | null => {
      const data = e.data;
      if (!data || typeof data !== "object") return e;
      if (e.type === "created") return typeof data.parent === "string" && hiddenCode(data.parent) ? { ...e, data: { ...data, parent: null } } : e;
      if (e.type === "moved") {
        const gone = (["cascade", "restored"] as const).filter((k) => typeof data[k] === "string" && hiddenCode(data[k] as string));
        if (!gone.length) return e;
        const rest = { ...data };
        for (const k of gone) delete rest[k];
        return { ...e, data: rest };
      }
      if (e.type === "logged") {
        if (typeof data.subTopic === "string" && data.subTopic && !publicSubTopicVisible(data.subTopic)) return null;
        const rawText = typeof data.text === "string" ? data.text : "";
        if (rawText && leaksHiddenSub(rawText, extraSubTokens)) return null;
        if (Array.isArray(data.otherCards)) {
          const allCodes = data.otherCards.filter((c): c is string => typeof c === "string");
          const visible = allCodes.filter((c) => !hiddenCode(c));
          if (visible.length !== allCodes.length) {
            const cleanedText = rawText ? sanitizePublicLogText(rawText, extraSubTokens) : rawText;
            if (rawText && cleanedText === null) return null;
            return { ...e, data: { ...data, otherCards: visible, ...(rawText ? { text: cleanedText } : {}) } };
          }
        }
        if (rawText) {
          const cleanedText = sanitizePublicLogText(rawText, extraSubTokens);
          if (cleanedText === null) return null;
          if (cleanedText !== rawText) return { ...e, data: { ...data, text: cleanedText } };
        }
        return e;
      }
      if (e.type === "updated" && data.changes && typeof data.changes === "object") {
        const rawChanges = { ...(data.changes as Record<string, unknown>) };
        let nextData: Record<string, unknown> = data;
        let changed = false;
        const subChange = rawChanges.subTopic && typeof rawChanges.subTopic === "object" ? rawChanges.subTopic as { from?: unknown; to?: unknown } : null;
        if (subChange) {
          const fromHidden = typeof subChange.from === "string" && !!subChange.from && !publicSubTopicVisible(subChange.from);
          const toHidden = typeof subChange.to === "string" && !!subChange.to && !publicSubTopicVisible(subChange.to);
          if (fromHidden || toHidden) {
            delete rawChanges.subTopic;
            const { subTopicParent: _p, subTopicBranch: _b, ...restData } = nextData;
            nextData = restData;
            changed = true;
          }
        }
        const dep = rawChanges.dependsOn && typeof rawChanges.dependsOn === "object" ? rawChanges.dependsOn as { from?: unknown; to?: unknown } : null;
        if (dep) {
          const from = numbered(dep.from), to = numbered(dep.to);
          if (JSON.stringify(from) !== JSON.stringify(dep.from) || JSON.stringify(to) !== JSON.stringify(dep.to)) {
            if (JSON.stringify(from) === JSON.stringify(to)) delete rawChanges.dependsOn;
            else rawChanges.dependsOn = { ...dep, from, to };
            changed = true;
          }
        }
        if (!changed) return e;
        return Object.keys(rawChanges).length ? { ...e, data: { ...nextData, changes: rawChanges } } : null;
      }
      return e;
    };
    const shown = (d: ReturnType<typeof board.detail>): typeof d => {
      const cardView = unnumbered(d.card);
      const childrenViews = (gateway ? d.children.filter((c) => !hidden(c)) : d.children).map(unnumbered);
      if (!gateway) return { ...d, card: cardView, children: childrenViews };
      const rawSub = d.card.subTopic;
      const extraSubTokens: string[] = [];
      const addRedactedSub = (name: unknown, parent?: unknown, branch?: unknown) => {
        if (typeof name !== "string" || !name || publicSubTopicVisible(name)) return;
        extraSubTokens.push(name);
        if (typeof parent === "string" && parent) extraSubTokens.push(parent);
        if (typeof branch === "string" && branch) extraSubTokens.push(branch);
      };
      if (rawSub && !cardView.subTopic) {
        addRedactedSub(rawSub.name, rawSub.parent, rawSub.branch);
      }
      for (const e of d.history) {
        const dt = e.data;
        if (!dt || typeof dt !== "object") continue;
        if (typeof dt.subTopic === "string") addRedactedSub(dt.subTopic, dt.subTopicParent, dt.subTopicBranch);
        const sc = dt.changes && typeof dt.changes === "object" ? (dt.changes as Record<string, unknown>).subTopic as { from?: unknown; to?: unknown } | undefined : undefined;
        if (sc) {
          addRedactedSub(sc.from);
          addRedactedSub(sc.to, dt.subTopicParent, dt.subTopicBranch);
        }
      }
      return {
        ...d,
        card: cardView,
        parent: d.card.parentId && hiddenRef(d.card.parentId) ? null : d.parent,
        children: childrenViews,
        watchers: d.watchers.filter((n) => !hiddenName(n)),
        // A main task kept out of sight is not named here either: its watchers go with it (the `parent` above reads as none).
        inheritedWatchers: d.card.parentId && hiddenRef(d.card.parentId) ? [] : d.inheritedWatchers.filter((n) => !hiddenName(n)),
        leader: d.leader && hiddenName(d.leader.name) ? null : d.leader,       // as a project's hidden lead: read as none
        comments: threadsShown(d.comments.filter((e) => !hiddenName(e.author)), hiddenName),
        logs: d.logs.flatMap((e) => {
          if (hiddenName(e.author)) return [];
          const text = sanitizePublicLogText(e.text, extraSubTokens);
          return text === null ? [] : [{ ...e, text }];
        }),
        history: d.history.filter((e) => !hiddenName(e.actor) && !mentionsHidden(e.data)).flatMap((e) => unnumberedEvent(e, extraSubTokens) ?? []),
        // A sub task kept out of sight has no moves here, nor does one a hidden instance made.
        subEvents: d.subEvents.filter((e) => !hiddenCode(e.card) && !hiddenName(e.actor) && !mentionsHidden(e.data)),
      };
    };
    const card = /^\/ui\/tasks\/cards\/([^/]+)(?:\/(move|reorder|watchers))?$/.exec(path);
    const cardSubTopic = /^\/ui\/tasks\/cards\/([^/]+)\/sub-topic(?:\/(close|reopen))?$/.exec(path);
    const comment = /^\/ui\/tasks\/cards\/([^/]+)\/comments\/(\d{1,12})\/(edit|react|resolve|delete)$/.exec(path);
    const opened = /^\/ui\/tasks\/cards\/([^/]+)\/read$/.exec(path);
    const project = /^\/ui\/tasks\/projects\/(\d+)$/.exec(path);
    try {
      const ref = card ? decodeURIComponent(card[1]!) : "";
      if (method === "GET" && path === "/ui/tasks/board") {
        // A page that has this revision already is told so, not sent the board again. #4428 review: and only when time
        // has not moved a card across one of the board's lines (archived, this week, the recent window) since it read:
        // `epoch` says where they stood (a page that sends none, an older one, always gets the board).
        const rev = board.revision();
        // #4428 review: over the public link the hidden instances' cards move neither the epoch nor any project number.
        const leaveOut = hiddenNames();
        const stDigest = subTopicDigest(ctx, hiddenName);
        const epoch = stDigest ? `${board.boardEpoch(archiveDays, undefined, leaveOut)}:${createHash("sha256").update(stDigest).digest("hex").slice(0, 12)}` : board.boardEpoch(archiveDays, undefined, leaveOut);
        if (url.searchParams.get("rev") === String(rev) && url.searchParams.get("epoch") === epoch) { json(res, 200, { rev, epoch, unchanged: true }); return true; }
        const allDone = url.searchParams.get("done") === "all";
        // #2296: every open Tasks tab reads the board again after each change; on the dashboard they all get the same
        // board for a revision, so it is built once per (revision, done=all, minute) — the minute for the 14-day
        // window. The public link's reads are filtered per request (hidden instances) and are built each time.
        // #2757 review: and by the dispatchers gone (a deleted one makes its cards the person's, the revision unchanged).
        // The instances with the task board switched off: no card is handed to them (the pickers mark them), and a
        // fleet.yaml edit changes them with the revision unchanged.
        const boardOff = taskBoardOffNames(ctx.fleetConfig).filter((n) => !hiddenName(n));
        const key = gateway ? null : `${rev}:${allDone ? 1 : 0}:${epoch}:${Math.floor(Date.now() / 60_000)}:${board.goneDispatchers(ctx.dispatcherGone)}:${boardOff.join("\u0000")}:${stDigest}`;
        const kept = key ? boardBodies.get(board) : undefined;
        if (kept && kept.key === key) { jsonText(res, 200, kept.body); return true; }
        const cards = board.boardCards(undefined, allDone, archiveDays).filter((c) => !hidden(c));
        // #2352: over the public link a hidden lead is not named (the project reads as having none).
        const projects = board.listProjects(true).map((p) => (p.leadInstance && hiddenName(p.leadInstance) ? { ...p, leadInstance: null } : p));
        // #2355 review: the names a project's lead may be — the fleet's instances (a Classic-only room is not one); over the
        // public link, not a hidden one.
        const leads = Object.keys(ctx.fleetConfig?.instances ?? {}).filter((n) => !hiddenName(n)).sort();
        const body = JSON.stringify({ rev, cards: board.views(cards, scope, ctx.dispatcherGone).map(unnumbered), projects, leads, boardOff, stats: board.projectStats(ctx.dispatcherGone, archiveDays, leaveOut), archiveAfterDays: archiveDays, epoch });
        if (key) boardBodies.set(board, { key, body });
        jsonText(res, 200, body);
        return true;
      }
      // What is new for this person (docs/design/task-board.md, "Unread"): the cards someone answered, named them on or handed them to
      // confirm or answer. Theirs alone — an admin session's name; a read-only reader has no one, so no unread, no mark. Never cached
      // (it moves with every comment) and never carries a hidden instance's card.
      if (method === "GET" && path === "/ui/tasks/unread") {
        res.setHeader("Cache-Control", "no-store");
        const reader = adminAdmissionOf(req, url, ctx) ? webPersonOf(req, url, ctx) : null;
        const who = reader ? boardActor(req, url, ctx, reader) : null;
        if (!who || who.kind !== "person") { json(res, 200, { enabled: false, total: 0, cards: {} }); return true; }
        json(res, 200, { enabled: true, ...unreadBody(board, who, ctx.dispatcherGone, hidden) });
        return true;
      }
      if (method === "POST" && opened) {
        // They opened the card: all of it so far is read. A card kept out of sight is "no such card", as everywhere.
        const cardRef = decodeURIComponent(opened[1]!);
        if (hidden(board.getCard(cardRef))) { json(res, 404, { error: "no such card", code: "not_found" }); return true; }
        boardWrite(req, res, url, ctx, board, CardReadSchema, (_body, person) => { board.markRead(person, cardRef); return { ok: true, ...unreadBody(board, person, ctx.dispatcherGone, hidden) }; });
        return true;
      }
      if (method === "GET" && path === "/ui/tasks/work") {
        // #2246 step 3: each instance's work on the board — what its `task mine` reads (myWork) — for the board's
        // Instance list and an instance's Details page (`?instance=`): the fleet's instances and anyone else a live
        // card is assigned to. Over the public link, not those kept out of sight, nor a card that names one. Every
        // name's work is one workOf() read and the cards one views() read, whatever the number of instances (#2316
        // review); on the dashboard the answer is built once per board revision and the names asked for, and shared
        // by every open drawer (the public link's is filtered per request, as the board's).
        const only = url.searchParams.get("instance");
        const names = (only ? [only] : [...new Set([...Object.keys(ctx.fleetConfig?.instances ?? {}), ...board.liveAssignees()])]).filter((n) => !hiddenName(n));
        const stDigest = subTopicDigest(ctx, hiddenName);
        const key = gateway ? null : `${board.revision()}:${only === null ? "*" : `=${only}`}:${names.join("\u0000")}:${board.goneDispatchers(ctx.dispatcherGone)}:${stDigest}`;
        const kept = key ? workBodies.get(board) : undefined;
        if (kept && kept.key === key) { jsonText(res, 200, kept.body); return true; }
        const byName = board.workOf(names);
        const works = names.map((name) => ({ name, w: byName.get(name)! }));
        const all = new Map<string, Parameters<typeof board.views>[0][number]>();
        for (const { w } of works) for (const c of [...w.doing, ...w.blocked, ...w.review, ...w.ready, ...w.waiting.map((x) => x.card), ...w.mains.map((x) => x.card)]) if (!hidden(c)) all.set(c.uuid, c);
        const viewOf = new Map(board.views([...all.values()], scope, ctx.dispatcherGone).map((v) => [v.uuid, unnumbered(v)]));
        const drawn = (cards: Array<{ uuid: string }>) => cards.flatMap((c) => (viewOf.has(c.uuid) ? [viewOf.get(c.uuid)!] : []));
        const codes = (cards: Array<{ card: { uuid: string; code: string } }>) => cards.filter((x) => all.has(x.card.uuid)).map((x) => x.card.code);
        const body = JSON.stringify({ instances: works.map(({ name, w }) => ({
          name,
          doing: drawn(w.doing), blocked: drawn(w.blocked), review: drawn(w.review), ready: drawn(w.ready),
          waiting: drawn(w.waiting.map((x) => x.card)), mains: drawn(w.mains.map((x) => x.card)),
          sentBack: codes(w.sentBack), newComments: codes(w.newComments),
        })) });
        if (key) workBodies.set(board, { key, body });
        jsonText(res, 200, body);
        return true;
      }
      if (method === "GET" && path === "/ui/tasks/search") {
        const names = new Map(board.listProjects(true).map((p) => [p.id, p.name]));
        const hits = board.search(url.searchParams.get("q") ?? "", Number(url.searchParams.get("limit")) || 20, scope).filter((h) => !hidden(h.card));
        const views = board.views(hits.map((h) => h.card), scope, ctx.dispatcherGone).map(unnumbered);
        const results = hits.map(({ card: c, match }, i) => ({
          card: views[i],
          match,
          // M-3668: a card the board has archived says so (its number and this search still open it).
          ...(board.isArchived(c, archiveDays) ? { archived: true } : {}),
          project: c.projectId === null ? null : names.get(c.projectId) ?? null,
          parentTitle: c.parent && !hiddenRef(c.parent) ? board.findCard(c.parent)?.title ?? null : null,
        }));
        json(res, 200, { results });
        return true;
      }
      if (method === "GET" && path === "/ui/tasks/refs") {
        // A card as a chat shows it — number, title, status, who has it — and the cards offered while `#` is typed.
        // `?codes=M-3,S-4` answers those that are cards (the others are left out, not an error); `?q=` (what follows the `#`,
        // empty for the latest changes) offers cards. Over the public link, not a card that names a hidden instance.
        const wanted = url.searchParams.get("codes");
        if (wanted !== null) {
          const codes = [...new Set(wanted.split(",").map((c) => cardCode(c.trim().replace(/^#/, ""))).filter((c): c is string => !!c))].slice(0, 50);
          json(res, 200, { refs: cardsForRefs(board, codes, hidden).map(taskRefView) });
          return true;
        }
        const limit = Number(url.searchParams.get("limit")) || 8;
        json(res, 200, { refs: board.suggest((url.searchParams.get("q") ?? "").slice(0, 100), limit, (c) => !hidden(c)).map(taskRefView) });
        return true;
      }
      // a file on a card, as a download — the gate of reading the card (below), plus the file's own author.
      const cardFile = method === "GET" ? /^\/ui\/tasks\/files\/([0-9a-f]{32})$/.exec(path) : null;
      if (cardFile) {
        void serveCardFile(res, board, cardFile[1]!, {
          hidden: (c) => !!gateway && (hidden(c) || (!!c.parent && hiddenRef(c.parent))),
          hiddenName: (n) => !!gateway && hiddenName(n),
        });
        return true;
      }
      if (method === "GET" && card && !card[2]) {
        const found = board.getCard(ref);
        if (hidden(found)) { json(res, 404, { error: "no such card", code: "not_found" }); return true; }
        // `viewer`: who this request writes as — an admin session's person — so the page knows which comments are theirs to edit
        // (and that it may react, resolve and delete); none for a read-only session, the CLI's token or a guest.
        const viewerPerson = adminAdmissionOf(req, url, ctx) ? webPersonOf(req, url, ctx) : null;
        const viewer = viewerPerson ? boardActor(req, url, ctx, viewerPerson) : null;
        const read = shown(board.detail(ref, scope, ctx.dispatcherGone));
        // The comment status: only to a session that can write (it is the writer's feedback), and never of an instance kept out of sight.
        const withStatus = viewer ? withWakeViews(read.comments, board.entryWakes(ref), ctx, hiddenName) : read.comments;
        // Each comment says whether it is the viewer's (two people who are both "web-user" are told apart by their key, not their name).
        const mine = viewer && viewer.kind === "person" ? board.commentsWrittenBy(ref, viewer) : null;
        // And which reactions are theirs: by the same key, so two people with one name do not press each other's chip.
        const reacted = viewer && viewer.kind === "person" ? board.reactedBy(ref, viewer) : null;
        const shownComments = mine ? withStatus.map((e) => ({ ...e, mine: mine.has(e.id), ...(e.reactions ? { reactions: e.reactions.map((r) => ({ ...r, mine: !!reacted?.has(`${e.id}|${r.emoji}`) })) } : {}) })) : withStatus;
        // The handoffs, like the comment status, only to a session that can write (the delivery's state is the writer's feedback).
        const handoffs = viewer ? withHandoffViews(board, ref, read.children, ctx, hiddenName, hiddenCode) : [];
        json(res, 200, { ...read, comments: shownComments, ...(mine ? { viewer: { name: viewer!.name, kind: viewer!.kind } } : {}), ...(handoffs.length ? { handoffs } : {}),
          ...(board.isArchived(found, archiveDays) ? { archived: true, archiveAfterDays: archiveDays } : {}) });
        return true;
      }
      if (method === "GET" && path === "/ui/tasks/archive") {
        // M-3668: a project's archived main tasks (`project`: an id, or "none"), newest first, a page at a time (`before`),
        // filtered by who had them (`assignee`). Over the public link, not a card that names an instance kept out of sight.
        const p = url.searchParams.get("project") ?? "none";
        const project = p === "none" ? null : /^\d{1,9}$/.test(p) ? Number(p) : NaN;
        if (Number.isNaN(project)) { json(res, 400, { error: "invalid project", code: "invalid" }); return true; }
        const who = url.searchParams.get("assignee");
        // #4428 review: the hidden ones are left out inside the read, before its page, cursor, total and assignees.
        const list = board.archiveList(project, archiveDays, { before: url.searchParams.get("before"), limit: Number(url.searchParams.get("limit")) || 50,
          assignee: who && !hiddenName(who) ? who : null, leaveOut: hiddenNames() });
        json(res, 200, { cards: board.views(list.cards, scope, ctx.dispatcherGone).map(unnumbered), next: list.next, total: list.total,
          assignees: list.assignees, archiveAfterDays: archiveDays });
        return true;
      }
      if (method === "POST" && path === "/ui/tasks/cards") {
        boardWrite(req, res, url, ctx, board, CardCreateSchema, (spec, person) => {
          const { cards, said } = board.createCards(person, { cards: [spec] });
          return { card: board.view(cards[0]!, {}, ctx.dispatcherGone), notes: said };
        });
        return true;
      }
      if (method === "POST" && comment) {
        // One comment of a card: edit, react, resolve, delete. A card kept out of sight is "no such card"; over the link only an
        // admin session gets here (above), and it sees the board whole.
        const cardRef = decodeURIComponent(comment[1]!), entryId = Number(comment[2]);
        const found = board.getCard(cardRef);
        if (hidden(found)) { json(res, 404, { error: "no such card", code: "not_found" }); return true; }
        const answer = (done: MutationResult & { entry: BoardEntry }) => ({ card: board.view(done.card, {}, ctx.dispatcherGone), comment: done.entry, notes: done.said });
        switch (comment[3]) {
          case "edit": boardWrite(req, res, url, ctx, board, CommentEditSchema, ({ text }, person) => answer(board.editComment(person, cardRef, entryId, text))); break;
          case "react": boardWrite(req, res, url, ctx, board, CommentReactSchema, ({ emoji, on }, person) => answer(board.react(person, cardRef, entryId, emoji, on !== false))); break;
          case "resolve": boardWrite(req, res, url, ctx, board, CommentResolveSchema, ({ resolved }, person) => answer(board.resolveThread(person, cardRef, entryId, resolved !== false))); break;
          default: boardWrite(req, res, url, ctx, board, CommentDeleteSchema, (_body, person) => answer(board.deleteComment(person, cardRef, entryId)));
        }
        return true;
      }
      if (method === "POST" && cardSubTopic) {
        const cardRef = decodeURIComponent(cardSubTopic[1]!);
        const action = cardSubTopic[2]; // undefined (start) | "close" | "reopen"
        const admission = adminAdmissionOf(req, url, ctx);
        if (!admission || guestRequestOf(req)) { req.resume(); json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" }); return true; }
        const sendSubTopicRefusal = (r: { error: string; code?: unknown; limit?: unknown; idle?: unknown }) => {
          json(res, 409, {
            error: r.error,
            ...(typeof r.code === "string" ? { code: r.code } : {}),
            ...(typeof r.limit === "number" ? { limit: r.limit } : {}),
            ...(r.idle && typeof r.idle === "object" ? { idle: r.idle } : {}),
          });
        };
        if (!action) {
          boardWrite(req, res, url, ctx, board, CardSubTopicStartSchema, async (spec, person) => {
            if (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req)) {
              json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" });
              return;
            }
            const ctl = ctx.subTopics?.();
            if (!ctl) { json(res, 404, { error: "sub-topics are not available", code: "sub_topic_unavailable" }); return; }
            const initial = board.getCard(cardRef);
            if (hidden(initial)) { json(res, 404, { error: "no such card", code: "not_found" }); return; }
            const cardUuid = initial.uuid;
            const hasActiveBound = (c: BoardCard): boolean => {
              if (!c.subTopic) return false;
              const rec = subTopicOf(ctx.fleetConfig?.instances?.[c.subTopic]);
              return !!rec && subTopicKeyMatches(c.subTopicKey, subTopicKeyOf(rec)) && (rec.state === "open" || rec.state === "closing");
            };
            const isBoardDisabledForNewChild = (targetName: string): boolean => (
              dashboardFeaturesOff(dashboardAccessOf(ctx.fleetConfig?.defaults)).includes("task_board")
              || taskBoardOffIn(ctx.fleetConfig, targetName)
              || board.isBoardOff(targetName)
            );
            return await withCardSubTopicLock(board, cardUuid, async () => {
              const stillAdmitted = (): boolean => adminAdmissionOf(req, url, ctx) === admission && !guestRequestOf(req);
              if (!stillAdmitted()) {
                json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" });
                return;
              }
              const found = board.findCard(cardUuid);
              if (!found || hidden(found)) { json(res, 404, { error: "no such card", code: "not_found" }); return; }
              if (found.status === "cancelled") {
                json(res, 409, { error: "Cannot start a sub-topic on a cancelled card.", code: "sub_topic_card_cancelled", key: "sub_topic_card_cancelled" });
                return;
              }
              if (hasActiveBound(found)) {
                json(res, 409, { error: `${found.code} already has an active sub-topic (${found.subTopic}).`, code: "sub_topic_already_bound", key: "sub_topic_already_bound", child: found.subTopic });
                return;
              }
              const parent = spec.parent.trim();
              const parentCfg = safeInstanceSegment(parent) ? ctx.fleetConfig?.instances?.[parent] : undefined;
              if (!parent || !parentCfg) {
                json(res, 404, { error: "Instance not found", code: "sub_topic_parent_not_found", key: "sub_topic_parent_not_found" });
                return;
              }
              if (subTopicOf(parentCfg) || parentCfg.parent) {
                json(res, 409, { error: SUB_TOPIC_DEPTH_REFUSAL, code: "sub_topic_depth", key: "sub_topic_depth" });
                return;
              }
              if (parentCfg.runtime === "windows") {
                json(res, 409, { error: "sub-topics are not available for Windows agents", code: "sub_topic_windows", key: "sub_topic_windows" });
                return;
              }
              // Pre-check task_board permission before spawning the sub-topic so an off default/parent never leaves an orphan running child.
              if (isBoardDisabledForNewChild(parent)) {
                json(res, 403, {
                  error: `${parent} has the task board switched off (dashboard.task_board: false): a sub-topic cannot be assigned cards while task_board is off.`,
                  code: "forbidden",
                  key: "assignee_board_off",
                  args: [parent],
                });
                return;
              }
              const title = (spec.title?.trim() || `${found.code} ${found.title}`).slice(0, SUB_TOPIC_TITLE_MAX);
              const brief = spec.brief?.trim() || buildCardSubTopicBrief(board, found);
              const started = await ctl.start({
                parent,
                title,
                brief,
                startedBy: person.name,
                startFrom: "main",
                ...(spec.discord === false ? { discord: false } : {}),
                stillAdmitted,
              });
              if ("error" in started) { sendSubTopicRefusal(started); return; }
              const childName = started.child;
              const teardownChild = (reason: string) => {
                try {
                  const closed = ctl.close(childName);
                  if ("error" in closed) ctx.logger?.error({ child: childName, reason, err: closed.error }, "Could not tear down orphaned card sub-topic");
                  else statusChanged(ctx);
                } catch (err) {
                  ctx.logger?.error({ child: childName, reason, err }, "Could not tear down orphaned card sub-topic");
                }
              };
              // Re-check admission, card state, active binding, and board permissions after `await ctl.start()`.
              if (!stillAdmitted()) {
                teardownChild("admission_revoked");
                json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" });
                return;
              }
              const latest = board.findCard(cardUuid);
              if (!latest || hidden(latest)) {
                teardownChild("card_missing");
                json(res, 404, { error: "no such card", code: "not_found" });
                return;
              }
              if (latest.status === "cancelled") {
                teardownChild("card_cancelled");
                json(res, 409, { error: "Cannot start a sub-topic on a cancelled card.", code: "sub_topic_card_cancelled", key: "sub_topic_card_cancelled" });
                return;
              }
              if (hasActiveBound(latest)) {
                teardownChild("already_bound");
                json(res, 409, { error: `${latest.code} already has an active sub-topic (${latest.subTopic}).`, code: "sub_topic_already_bound", key: "sub_topic_already_bound", child: latest.subTopic });
                return;
              }
              if (latest.status !== "done" && isBoardDisabledForNewChild(childName)) {
                teardownChild("board_off");
                json(res, 403, {
                  error: `${childName} has the task board switched off (dashboard.task_board: false).`,
                  code: "forbidden",
                  key: "assignee_board_off",
                  args: [childName],
                });
                return;
              }
              const childRec = subTopicOf(ctx.fleetConfig?.instances?.[childName]);
              const childKey = subTopicKeyOf(childRec);
              let bound: BoardCard;
              let said: BoardNote[];
              try {
                const resBind = board.bindSubTopic(person, latest.uuid, childName, {
                  assign: latest.status !== "done",
                  parent,
                  title: childRec?.title ?? title,
                  branch: childRec?.branch,
                  key: childKey,
                });
                bound = resBind.card;
                said = resBind.said;
              } catch (err) {
                teardownChild("bind_failed");
                throw err;
              }
              statusChanged(ctx);
              const cardView = enrichCardSubTopic(board.view(bound, {}, ctx.dispatcherGone), ctx, false, hiddenName);
              return { ok: true, child: childName, card: cardView, subTopic: cardView.subTopic ?? null, notes: said };
            });
          });
          return true;
        }
        if (action === "close") {
          boardWrite(req, res, url, ctx, board, CardSubTopicActionSchema, (_body, person) => {
            if (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req)) {
              json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" });
              return;
            }
            const ctl = ctx.subTopics?.();
            if (!ctl) { json(res, 404, { error: "sub-topics are not available", code: "sub_topic_unavailable" }); return; }
            const found = board.getCard(cardRef);
            if (hidden(found)) { json(res, 404, { error: "no such card", code: "not_found" }); return; }
            if (!found.subTopic) { json(res, 409, { error: `${found.code} has no bound sub-topic.`, code: "sub_topic_not_bound" }); return; }
            const subCfg = ctx.fleetConfig?.instances?.[found.subTopic];
            const subRec = subTopicOf(subCfg);
            if (!subRec || !subTopicKeyMatches(found.subTopicKey, subTopicKeyOf(subRec))) {
              json(res, 409, { error: `The bound sub-topic (${found.subTopic}) no longer exists.`, code: "sub_topic_gone" });
              return;
            }
            const r = ctl.close(found.subTopic);
            if ("error" in r) { sendSubTopicRefusal(r); return; }
            board.recordSubTopicLifecycle(person, found.uuid, `archiving sub-topic ${found.subTopic} and reporting conclusion to ${subCfg?.parent ?? "parent"}`, found.subTopic);
            statusChanged(ctx);
            const cardView = enrichCardSubTopic(board.view(board.getCard(found.uuid), {}, ctx.dispatcherGone), ctx, false, hiddenName);
            return { ok: true, child: found.subTopic, card: cardView, subTopic: cardView.subTopic ?? null };
          });
          return true;
        }
        // action === "reopen"
        boardWrite(req, res, url, ctx, board, CardSubTopicActionSchema, async (_body, person) => {
          if (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req)) {
            json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" });
            return;
          }
          const ctl = ctx.subTopics?.();
          if (!ctl) { json(res, 404, { error: "sub-topics are not available", code: "sub_topic_unavailable" }); return; }
          const found = board.getCard(cardRef);
          if (hidden(found)) { json(res, 404, { error: "no such card", code: "not_found" }); return; }
          if (!found.subTopic) { json(res, 409, { error: `${found.code} has no bound sub-topic.`, code: "sub_topic_not_bound" }); return; }
          const subRec = subTopicOf(ctx.fleetConfig?.instances?.[found.subTopic]);
          if (!subRec || !subTopicKeyMatches(found.subTopicKey, subTopicKeyOf(subRec))) {
            json(res, 409, { error: `The bound sub-topic (${found.subTopic}) no longer exists.`, code: "sub_topic_gone" });
            return;
          }
          const r = await ctl.reopen(found.subTopic);
          if ("error" in r) { sendSubTopicRefusal(r); return; }
          if (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req)) {
            json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" });
            return;
          }
          board.recordSubTopicLifecycle(person, found.uuid, `reopened sub-topic ${found.subTopic}`, found.subTopic);
          statusChanged(ctx);
          const cardView = enrichCardSubTopic(board.view(board.getCard(found.uuid), {}, ctx.dispatcherGone), ctx, false, hiddenName);
          return { ok: true, child: found.subTopic, card: cardView, subTopic: cardView.subTopic ?? null };
        });
        return true;
      }
      if (method === "POST" && card) {
        if (card[2] === "move") {
          boardWrite(req, res, url, ctx, board, CardMoveSchema, async ({ to, closeSubTopic, reopenSubTopic, ...move }, person) => {
            let subTopicAction: { child: string; outcome: "closing" | "kept_shared" | "already_closed" | "reopened" | "archived_not_woken" | "unavailable" | "error"; otherCards?: string[]; error?: string } | undefined;
            const extraNotes: BoardNote[] = [];
            let moveInput = move;
            // Returning or unblocking a card whose bound sub-topic is archived and still assigned:
            // validate move preconditions first so an invalid move (missing reason, illegal transition, version conflict)
            // never reopens the archived sub-topic prematurely.
            if (to === "claimed" || to === "open") {
              const pre = board.canMoveCard(person, ref, to, move);
              if (hidden(pre)) { json(res, 404, { error: "no such card", code: "not_found" }); return; }
              if (pre.subTopic && pre.assignee === pre.subTopic) {
                const subRec = subTopicOf(ctx.fleetConfig?.instances?.[pre.subTopic]);
                if (subRec && subTopicKeyMatches(pre.subTopicKey, subTopicKeyOf(subRec)) && subRec.state === "archived") {
                  if (reopenSubTopic === true) {
                    const admission = adminAdmissionOf(req, url, ctx);
                    if (!admission || guestRequestOf(req)) {
                      json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" });
                      return;
                    }
                    const ctl = ctx.subTopics?.();
                    if (ctl) {
                      const preUuid = pre.uuid;
                      const preSubTopic = pre.subTopic;
                      const preSubTopicKey = pre.subTopicKey;
                      const preVersion = pre.version;
                      const reopened = await ctl.reopen(preSubTopic);
                      if ("error" in reopened) {
                        const coded = reopened as { error: string; code?: unknown; limit?: unknown; idle?: unknown };
                        json(res, 409, {
                          error: coded.error,
                          ...(typeof coded.code === "string" ? { code: coded.code } : {}),
                          ...(typeof coded.limit === "number" ? { limit: coded.limit } : {}),
                          ...(coded.idle && typeof coded.idle === "object" ? { idle: coded.idle } : {}),
                        });
                        return;
                      }
                      // Re-check session, admission, card state/version, and sub-topic binding after `await ctl.reopen()`.
                      if (!permitWebContinuation(req, res, ctx)) return;
                      const personNow = webPersonOr401(req, res, url, ctx);
                      if (!personNow) return;
                      if (adminAdmissionOf(req, url, ctx) !== admission || guestRequestOf(req)) {
                        json(res, 403, { error: "admin_only", code: "forbidden", key: "needs_admin" });
                        return;
                      }
                      const guardedMove = move.version !== undefined ? move : { ...move, version: preVersion };
                      const post = board.canMoveCard(person, ref, to, guardedMove);
                      if (hidden(post)) { json(res, 404, { error: "no such card", code: "not_found" }); return; }
                      const liveRec = subTopicOf(ctx.fleetConfig?.instances?.[preSubTopic]);
                      if (
                        post.uuid !== preUuid
                        || post.subTopic !== preSubTopic
                        || post.subTopicKey !== preSubTopicKey
                        || post.assignee !== preSubTopic
                        || !liveRec
                        || !subTopicKeyMatches(preSubTopicKey, subTopicKeyOf(liveRec))
                      ) {
                        json(res, 409, { error: "Card or bound sub-topic changed while reopening.", code: "conflict", key: "conflict" });
                        return;
                      }
                      moveInput = guardedMove;
                      board.recordSubTopicLifecycle(person, preUuid, `reopened sub-topic ${preSubTopic} on card return`, preSubTopic);
                      statusChanged(ctx);
                      subTopicAction = { child: preSubTopic, outcome: "reopened" };
                      extraNotes.push({ key: "sub_topic_reopened", args: [preSubTopic], text: `Reopened sub-topic ${preSubTopic}.` });
                    } else {
                      subTopicAction = { child: pre.subTopic, outcome: "unavailable" };
                    }
                  } else {
                    subTopicAction = { child: pre.subTopic, outcome: "archived_not_woken" };
                    extraNotes.push({ key: "sub_topic_archived_notice", args: [pre.subTopic], text: `Bound sub-topic ${pre.subTopic} is archived and was not woken; reopen it to continue.` });
                  }
                }
              }
            }
            const { card: moved, said } = board.moveCard(person, ref, to, moveInput);
            // Completing or cancelling a card with a bound sub-topic: archive only when explicitly requested (`closeSubTopic === true`),
            // guarded by key match, multi-card sharing protection, and never rolling back the card on close failure.
            if ((moved.status === "done" || moved.status === "cancelled") && closeSubTopic === true && moved.subTopic) {
              const child = moved.subTopic;
              const subCfg = ctx.fleetConfig?.instances?.[child];
              const subRec = subTopicOf(subCfg);
              if (!subRec || !subTopicKeyMatches(moved.subTopicKey, subTopicKeyOf(subRec))) {
                subTopicAction = { child, outcome: "unavailable" };
              } else {
                const others = board.otherLiveCardsForSubTopic(child, moved.uuid, moved.subTopicKey ?? subTopicKeyOf(subRec));
                if (others.length > 0) {
                  const codes = others.map((c) => c.code);
                  subTopicAction = { child, outcome: "kept_shared", otherCards: codes };
                  extraNotes.push({ key: "sub_topic_kept_shared", args: [child, codes.join(", ")], text: `Kept sub-topic ${child} open because it still has unfinished card(s): ${codes.join(", ")}.` });
                  board.recordSubTopicLifecycle(person, moved.uuid, `kept sub-topic ${child} open (shared with ${codes.join(", ")})`, child, { otherCards: codes });
                } else if (subRec.state !== "open") {
                  subTopicAction = { child, outcome: "already_closed" };
                } else {
                  const ctl = ctx.subTopics?.();
                  if (!ctl) {
                    subTopicAction = { child, outcome: "unavailable" };
                  } else {
                    try {
                      const closed = ctl.close(child);
                      if ("error" in closed) {
                        subTopicAction = { child, outcome: "error", error: closed.error };
                        extraNotes.push({ key: "sub_topic_close_failed", args: [child, closed.error], text: `Card saved, but sub-topic ${child} could not be archived: ${closed.error}` });
                      } else {
                        board.recordSubTopicLifecycle(person, moved.uuid, `archiving sub-topic ${child} and reporting conclusion to ${subCfg?.parent ?? "parent"}`, child);
                        statusChanged(ctx);
                        subTopicAction = { child, outcome: "closing" };
                        extraNotes.push({ key: "sub_topic_closing", args: [child, subCfg?.parent ?? ""], text: `Archiving sub-topic ${child} and writing conclusion back to ${subCfg?.parent ?? "parent"}.` });
                      }
                    } catch (err) {
                      const msg = err instanceof Error ? err.message : String(err);
                      subTopicAction = { child, outcome: "error", error: msg };
                      extraNotes.push({ key: "sub_topic_close_failed", args: [child, msg], text: `Card saved, but sub-topic ${child} could not be archived: ${msg}` });
                    }
                  }
                }
              }
            }
            const cardView = enrichCardSubTopic(board.view(moved, {}, ctx.dispatcherGone), ctx, false, hiddenName);
            return { card: cardView, notes: [...said, ...extraNotes], ...(subTopicAction ? { subTopicAction } : {}) };
          });
        } else if (card[2] === "watchers") {
          boardWrite(req, res, url, ctx, board, CardWatchersSchema, (change, person) => {
            const { card: watched, watchers, said } = board.setWatchers(person, ref, change);
            return { card: enrichCardSubTopic(board.view(watched, {}, ctx.dispatcherGone), ctx, false, hiddenName), watchers: watchers.filter((n) => !hiddenName(n)), notes: said };
          });
        } else if (card[2] === "reorder") {
          boardWrite(req, res, url, ctx, board, CardReorderSchema, ({ after, before }, person) => ({ card: enrichCardSubTopic(board.view(board.reorder(person, ref, after ?? null, before ?? null), {}, ctx.dispatcherGone), ctx, false, hiddenName) }));
        } else {
          boardWrite(req, res, url, ctx, board, CardPatchSchema, (patch, person) => {
            const { card: updated, said } = board.updateCard(person, ref, patch);
            return { card: enrichCardSubTopic(board.view(updated, {}, ctx.dispatcherGone), ctx, false, hiddenName), notes: said };
          });
        }
        return true;
      }
      if (method === "POST" && path === "/ui/tasks/projects") {
        boardWrite(req, res, url, ctx, board, ProjectCreateSchema, (input, person) => { checkLeadIsInstance(ctx, input.leadInstance); return { project: board.createProject(person, input) }; });
        return true;
      }
      if (method === "POST" && project) {
        boardWrite(req, res, url, ctx, board, ProjectPatchSchema, (patch, person) => { checkLeadIsInstance(ctx, patch.leadInstance); return { project: board.updateProject(person, Number(project[1]), patch) }; });
        return true;
      }
    } catch (err) {
      // A malformed %-escape in the card's address is the caller's mistake, not the server's.
      if (err instanceof URIError) { json(res, 400, { error: "bad card reference", code: "invalid" }); return true; }
      boardError(res, err);
      return true;
    }
    json(res, 404, { error: "Not found" });
    return true;
  }

  const taskMatch = path.match(/^\/ui\/tasks\/(.+)$/);
  if (method === "POST" && taskMatch) {
    if (!ctx.scheduler) {
      json(res, 500, { error: "Scheduler not initialized" });
      return true;
    }
    (async () => {
      try {
        const id = decodeURIComponent(taskMatch[1]);
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        const parsed = parseOrReject(TaskUpdateSchema, body, res);
        if (!parsed) return;
        let result: unknown;
        // #1827: the person, who is also the default assignee of a claim; the task board's review gate needs to know
        // a person (not an instance) made the move.
        const person = webPersonOr401(req, res, url, ctx);
        if (!person) return;
        const by = boardActor(req, url, ctx, person);
        if (parsed.action === "claim") {
          result = ctx.scheduler!.db.claimTask(id, parsed.assignee || person.name, by);
        } else if (parsed.action === "complete") {
          result = ctx.scheduler!.db.completeTask(id, parsed.result, by);
        } else {
          // Strip action before passing remaining fields to updateTask
          const { action: _a, ...rest } = parsed;
          result = ctx.scheduler!.db.updateTask(id, rest, by);
        }
        json(res, 200, result);
      } catch (err) {
        json(res, 400, { error: (err as Error).message });
      }
    })();
    return true;
  }

  // ── Schedules ───────────────────────────────────────────

  if (method === "GET" && path === "/ui/schedules") {
    if (!ctx.scheduler) { json(res, 200, { schedules: [] }); return true; }
    // #1724: each row with its next run and one-shot time in the fleet's zone — worked out here, not on the page.
    const scheduler = ctx.scheduler;
    const now = Date.now();
    json(res, 200, {
      schedules: (scheduler.list() as Schedule[]).map((s) => scheduleView(s, (scheduler.getRetry?.(s.id) as ScheduleRetry | null) ?? null, now)),
      // The zone a new schedule (and a "Once" date and time typed without one) is read in.
      default_timezone: (ctx.fleetConfig as { defaults?: { scheduler?: { default_timezone?: string } } } | null | undefined)?.defaults?.scheduler?.default_timezone
        ?? DEFAULT_SCHEDULER_CONFIG.default_timezone,
    });
    return true;
  }

  // #1724: who may write a schedule, asked again once the body is in (a session revoked meanwhile, a non-admin tier).
  const scheduleWriterGone = (): boolean => {
    const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    return verdict.kind !== "allow" || (verdict.via === "session" && verdict.session?.tier !== "admin");
  };

  if (method === "POST" && path === "/ui/schedules") {
    // #1724: an admin session's (M-3278, decision 7933bf90: over the public link too).
    if (!ctx.scheduler) { json(res, 500, { error: "Scheduler not initialized" }); return true; }
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        if (scheduleWriterGone()) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
        // #1724: the create_schedule tool's own schema — cron or at (exactly one) — plus a target, which the web names.
        const parsed = parseOrReject(CreateScheduleArgs, body, res);
        if (!parsed) return;
        if (typeof parsed.target !== "string" || !parsed.target) { json(res, 400, { error: "target: an instance is required" }); return; }
        const schedule = ctx.scheduler!.create({
          cron: parsed.cron, at: parsed.at, message: parsed.message, target: parsed.target, label: parsed.label, timezone: parsed.timezone,
          ...(parsed.silent !== undefined ? { silent: parsed.silent } : {}),
          source: "web", reply_chat_id: "", reply_thread_id: null,
        });
        json(res, 200, schedule);
      } catch (err) { json(res, 400, { error: (err as Error).message }); }
    })();
    return true;
  }

  const schedDelMatch = path.match(/^\/ui\/schedules\/(.+)$/);
  // #1724: Edit — the update_schedule tool's validation (UpdateScheduleArgs) and its call (scheduler.update): cron and at
  // clear each other there; silent is not touched.
  if (method === "PATCH" && schedDelMatch) {
    if (!ctx.scheduler || typeof ctx.scheduler.update !== "function") { json(res, 500, { error: "Scheduler not initialized" }); return true; }
    const id = decodeURIComponent(schedDelMatch[1]);
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        if (scheduleWriterGone()) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.hasOwn(body, "id")) { json(res, 400, { error: "expected the fields to change (the id is the path's)" }); return; }
        const parsed = parseOrReject(UpdateScheduleArgs, { ...(body as Record<string, unknown>), id }, res);
        if (!parsed) return;
        const { id: _id, ...changes } = parsed;
        json(res, 200, ctx.scheduler!.update!(id, changes));
      } catch (err) { json(res, 400, { error: (err as Error).message }); }
    })();
    return true;
  }
  if (method === "DELETE" && schedDelMatch) {
    // Fable on #4100 (F1): a deletion is an admin's (or the CLI token's) as a create or an edit is — never a read-only session's,
    // on any listener (the link's blanket refusal used to hide that this one never asked).
    if (scheduleWriterGone()) { json(res, 403, { error: "schedule_needs_an_admin_session" }); return true; }
    if (!ctx.scheduler) { json(res, 500, { error: "Scheduler not initialized" }); return true; }
    try {
      ctx.scheduler.delete(decodeURIComponent(schedDelMatch[1]));
      json(res, 200, { deleted: true });
    } catch (err) { json(res, 400, { error: (err as Error).message }); }
    return true;
  }

  // #2293: global search — an admin's only: the header token or an admin session. Never a guest (not in GUEST_ROUTES).
  // #2478 (the user's request): over the public link too, unless web.search.public_link is false. Asked on arrival and
  // again before the answer is sent.
  if (method === "GET" && (path === "/ui/search" || path === "/ui/search/context")) {
    // #2855: a trusted guest searches only what it can see (guestSearch).
    const searchGuest = guestRequestOf(req);
    if (searchGuest) { guestSearch(req, res, url, ctx, searchGuest, path); return true; }
    const refusal = (): [number, string] | null => {
      if (gatewayRequestContext(req) && ctx.fleetConfig?.web?.search?.public_link === false) return [404, "search_not_over_public_link"];
      if (ctx.fleetConfig?.web?.search?.enabled === false || !ctx.searchIndex || ctx.searchIndex.status() === "unavailable") return [404, "search_unavailable"];
      return null;
    };
    const first = refusal();
    if (first) { json(res, first[0], { error: first[1] }); return true; }
    const admitted = adminAdmissionOf(req, url, ctx);
    if (!admitted) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return true; }
    const index = ctx.searchIndex!;
    // cross_instance_visibility "hidden" (fleet-traffic's rule): a message to or from such a name is not found.
    const visibility = () => ctx.searchVisibility?.() ?? { hidden: [] };
    const shown = (doc: { source: string; instance: string; peer: string | null }) => xmsgShown(doc, visibility());
    const finish = (status: number, body: unknown) => {
      const now = refusal();
      if (now) return json(res, now[0], { error: now[1] });
      if (adminAdmissionOf(req, url, ctx) !== admitted) return json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE });
      json(res, status, body);
    };
    const failed = (reason: string) => finish(reason === "timeout" || reason === "busy" ? 503 : 404, { error: `search_${reason}` });
    if (path === "/ui/search/context") {
      const key = url.searchParams.get("key") ?? "";
      if (!key || key.length > 300) { json(res, 400, { error: "key required" }); return true; }
      void index.context(key).then(r => {
        if (!r.ok) return failed(r.reason);
        const doc = r.value?.doc;
        // A message to or from an instance that is hidden now is not shown, as in the search itself.
        if (!doc || !shown(doc)) return finish(404, { error: "not_found" });
        finish(200, { ...r.value, building: r.building });
      }, () => failed("unavailable"));
      return true;
    }
    const parsed = parseSearchQuery(url, ctx);
    if ("error" in parsed) { json(res, 400, { error: parsed.error }); return true; }
    if (parsed.mine) {
      const person = webPersonOf(req, url, ctx);
      if (!person) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return true; }
      parsed.filters.mine = [person.voterKey];
    }
    const v = visibility();
    if ("hidden" in v) parsed.filters.hidden = v.hidden; else parsed.filters.xmsgAmong = v.among;
    void index.query(parsed.filters).then(r => {
      if (!r.ok) return failed(r.reason);
      // A chat row still in the history opens in place (#m=); one that has left it opens as the index's copy.
      const history = ctx.webChatHistory;
      // The visibility as it is now (#2295 review): a name hidden while the query ran is left out too.
      const now = visibility();
      const hits = r.value.hits.filter(h => xmsgShown(h, now)).map(h => h.source !== "chat" ? h
        : { ...h, live: !!history?.find(h.instance, String(h.ref.boot ?? ""), Number(h.ref.id)) });
      finish(200, { hits, limited: r.value.limited, building: r.building });
    }, () => failed("unavailable"));
    return true;
  }

  // #2122: the usage report. Signed-in sessions by default (guests never: not in GUEST_ROUTES); hidden with the rest of
  // usage by web.usage_panel: false; over the public link only when web.usage_report_on_public_link is true. Answered
  // from the ledgers and rollups as they are; a catch-up runs behind. The page's CSV is built from this same answer.
  if (method === "GET" && path === "/ui/usage-report") {
    // Who may have it, asked on arrival and again before it is sent (the report is awaited: a switch turned off, a
    // session signed out or a public link ended meanwhile gets nothing). The same boundary both times, no new gate.
    const refusal = (): [number, string] | null => {
      if (!ctx.usageReport || ctx.fleetConfig?.web?.usage_panel === false) return [404, "Not available"];
      // M-3278 (decision 7933bf90): offered to an admin over the public link unless `web.usage_report_on_public_link: false`.
      if (gatewayRequestContext(req) && !linkUsageOffered(req, url, ctx)) return [403, "usage_report_not_over_public_link"];
      return null;
    };
    // Over the public link, where to turn it on: Settings → Web dashboard on the dashboard reached directly (this computer's own
    // address — the public link's Settings only reads). Never the public origin's own Settings, which cannot change it.
    const answer = ([status, error]: [number, string]) => json(res, status, {
      error, ...(status === 403 ? { settings: `http://localhost:${ctx.fleetConfig?.health_port ?? 19280}/settings/web-dashboard` } : {}) });
    const first = refusal();
    if (first) { answer(first); return true; }
    const admitted = admissionOf(req, url, ctx);
    if (!admitted) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return true; }
    void import("./usage-report.js").then(({ usageRange, usageGroup, usageHourRange }) => {
      const kind = url.searchParams.get("range");
      const range = kind === "hours" ? usageHourRange(url.searchParams)
        : usageRange(kind, url.searchParams.get("from") ?? undefined, url.searchParams.get("to") ?? undefined);
      return range ? ctx.usageReport!({ range, group: usageGroup(url.searchParams.get("group")) }) : null;
    }).then(
      (report) => {
        const now = refusal();
        if (now) return answer(now);
        if (admissionOf(req, url, ctx) !== admitted) return json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE });
        if (report === null) return json(res, 400, { error: "Invalid hourly usage range" });
        json(res, 200, report);
      },
      (err) => { ctx.logger.error({ err }, "usage report failed"); json(res, 500, { error: "Usage report failed" }); },
    );
    return true;
  }

  // #1468: the prompt-cache expiry analysis. Opening it is a person's navigation, like any Fleet tab (it counts as
  // use); the page never re-reads it on a timer. Answered from the ledgers as they are; a catch-up runs behind.
  if (method === "GET" && path === "/ui/cache") {
    if (!ctx.cacheReport) { json(res, 404, { error: "Not available" }); return true; }
    ctx.cacheReport(url.searchParams.get("window") ?? "7d").then(
      (report) => json(res, 200, report),
      (err) => { ctx.logger.error({ err }, "cache analysis failed"); json(res, 500, { error: "Cache analysis failed" }); },
    );
    return true;
  }

  // ── Teams ──────────────────────────────────────────────

  // #1389: the org chart. Opening it is a person's navigation (it counts as use, like a Fleet tab); nothing re-reads
  // it on a timer — the live state comes over the stream the page already has.
  if (method === "GET" && path === "/ui/org") {
    json(res, 200, ctx.orgChart?.() ?? { general: [], teams: [], instances: {} });
    return true;
  }
  // #1918: the org canvas's traffic on opening, and the public link's (which has no stream) on its poll cadence. The
  // fleet works it out at most once every two seconds and caps it, whoever asks how often.
  if (method === "GET" && path === "/ui/traffic") {
    json(res, 200, ctx.trafficSnapshot?.() ?? { now: new Date().toISOString(), items: [], delegations: [] });
    return true;
  }

  if (method === "GET" && path === "/ui/teams") {
    const teams = ctx.fleetConfig?.teams ?? {};
    json(res, 200, { teams });
    return true;
  }

  if (method === "POST" && path === "/ui/teams") {
    // #1689: an admin session's (M-3278, decision 7933bf90: over the public link too), like editing and deleting a team.
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        // #1692: who may write, asked again once the body is in (as the edit does).
        const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
        if (verdict.kind !== "allow" || (verdict.via === "session" && verdict.session?.tier !== "admin")) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
        const parsed = parseOrReject(TeamCreateSchema, body, res);
        if (!parsed) return;
        // #1692: the create_team path — members checked, an existing team never overwritten, a failed save undone.
        const r = commitTeamCreate(ctx.fleetConfig as Parameters<typeof commitTeamCreate>[0], parsed, () => ctx.saveFleetConfig());
        if (!r.ok) { json(res, r.status, { error: r.error }); return; }
        json(res, 200, r.result);
      } catch (err) { json(res, 400, { error: (err as Error).message }); }
    })();
    return true;
  }

  // #1689: edit a team — the same update as the update_team tool (applyTeamUpdate), from the members the page sends:
  // what to add and remove is worked out against the team as it is now. An admin session's, over the public link too (M-3278).
  const teamEditMatch = path.match(/^\/ui\/teams\/(.+)$/);
  if ((method === "PATCH" || method === "PUT") && teamEditMatch) {
    const name = decodeURIComponent(teamEditMatch[1]);
    // Who may write, asked again once the body is in (#1693 review): a session revoked or a token rotated meanwhile
    // writes nothing.
    const writerNow = (): boolean => {
      const verdict = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      return verdict.kind === "allow" && !(verdict.via === "session" && verdict.session?.tier !== "admin");
    };
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        if (!writerNow()) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
        const parsed = parseOrReject(TeamEditSchema, body, res);
        if (!parsed) return;
        const teams = ctx.fleetConfig?.teams;
        const current = teams && Object.hasOwn(teams, name) ? teams[name].members : null;
        if (!current) { json(res, 404, { error: `Team not found: ${name}` }); return; }
        const want = [...new Set(parsed.members)];
        // The update and its save as one: a failed save leaves the team as it was (500).
        const r = commitTeamUpdate(ctx.fleetConfig as Parameters<typeof commitTeamUpdate>[0], {
          name, add: want.filter(m => !current.includes(m)), remove: current.filter(m => !want.includes(m)), description: parsed.description,
        }, () => ctx.saveFleetConfig());
        if (!r.ok) { json(res, r.status, { error: r.error }); return; }
        json(res, 200, { updated: r.result });
      } catch (err) { json(res, 400, { error: (err as Error).message }); }
    })();
    return true;
  }

  const teamDelMatch = path.match(/^\/ui\/teams\/(.+)$/);
  if (method === "DELETE" && teamDelMatch) {
    // Fable on #4100 (F1): an admin's (or the CLI token's) on any listener, as creating and editing a team.
    const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (v.kind !== "allow" || (v.via === "session" && v.session?.tier !== "admin")) { json(res, 403, { error: "teams_need_an_admin_session" }); return true; }
    const name = decodeURIComponent(teamDelMatch[1]);
    // Own keys (#1689): a team is one fleet.yaml defines — "__proto__" or "constructor" is not found.
    if (!ctx.fleetConfig?.teams || !Object.hasOwn(ctx.fleetConfig.teams, name)) { json(res, 404, { error: `Team not found: ${name}` }); return true; }
    delete (ctx.fleetConfig.teams as Record<string, unknown>)[name];
    ctx.saveFleetConfig();
    ctx.webPrefs?.forgetReplies("team:" + name);
    json(res, 200, { deleted: name });
    return true;
  }

  // ── Fleet config (read-only, sanitized) ────────────────

  if (method === "GET" && path === "/ui/config") {
    const config = ctx.fleetConfig;
    if (!config) { json(res, 200, {}); return true; }
    const ch = config.channel as Record<string, unknown> | undefined;
    const defaults = (config as Record<string, unknown>).defaults as Record<string, unknown> | undefined;
    json(res, 200, {
      channel: ch ? {
        type: ch.type, mode: config.channel!.mode,
        bot_token_env: ch.bot_token_env,
        group_id: config.channel!.group_id,
        access: ch.access,
      } : undefined,
      defaults: defaults ? { backend: defaults.backend, model: defaults.model } : undefined,
      project_roots: (config as Record<string, unknown>).project_roots,
      health_port: (config as Record<string, unknown>).health_port,
    });
    return true;
  }

  if (method === "POST" && path === "/ui/config") {
    (async () => {
      try {
        const body = await parseBody(req);
        if (!permitWebContinuation(req, res, ctx)) return;
        const parsed = parseOrReject(ConfigUpdateSchema, body, res);
        if (!parsed) return;
        const config = ctx.fleetConfig;
        if (!config) { json(res, 500, { error: "No fleet config" }); return; }
        const ch = config.channel as Record<string, unknown> | undefined;
        settingsWrite(req, () => {
        // Update channel settings
        if (parsed.channel && ch) {
          if (parsed.channel.group_id != null) (config.channel as Record<string, unknown>).group_id = parsed.channel.group_id;
          if (parsed.channel.access) (config.channel as Record<string, unknown>).access = parsed.channel.access;
        }
        // Update defaults
        if (parsed.defaults) {
          const d = (config as Record<string, unknown>).defaults as Record<string, unknown>;
          if (parsed.defaults.backend) d.backend = parsed.defaults.backend;
          if (parsed.defaults.model) d.model = parsed.defaults.model;
        }
        // Update project_roots
        if (parsed.project_roots) {
          (config as Record<string, unknown>).project_roots = parsed.project_roots;
        }
        ctx.saveFleetConfig();
        });
        const needsRestart = parsed.channel?.group_id != null;
        json(res, 200, { saved: true, needs_restart: needsRestart });
      } catch (err) { json(res, 400, { error: (err as Error).message }); }
    })();
    return true;
  }

  // Not handled
  json(res, 404, { error: "not found" });
  return true;
}

/**
 * #2272: the line a web reply's channel copy opens with — the quoted sender and first words when that message reached
 * the channel (its members saw it); a web-only one is only named, never copied out to the channel.
 */
export function webReplyEchoLine(quoted: WebChatMessage): string {
  if (!quoted.channel) return t("web.echo_reply_web_only");
  const ref = webChatReplyRef(quoted), fwd = quoted.forward;
  // M-5992: of a message with a forward, the note and that something was forwarded: another room never saw the words.
  const words = (fwd ? forwardEchoText(quoted.text.slice(0, fwd.at), fwd.from).replace(/\s+/g, " ") : ref.text).slice(0, 120) || (ref.media === "photo" ? "[photo]" : ref.media ? "[file]" : "");
  return t("web.echo_reply", quoted.sender.slice(0, 80), words);
}

/** Keep the echo in a single platform message, including its attachment names. */
function webEchoPreview(message: string, names: string[]): string {
  const text = wellFormed(message.slice(0, 500));
  const files = names.length ? `[📎 ${names.map(name => displayName(name, "attachment")).join(", ")}]` : "";
  const preview = [text, files].filter(Boolean).join(" ");
  const truncated = message.length > 500 || preview.length > 1400;
  return wellFormed(preview.slice(0, 1400)) + (truncated ? ` … (${t("web.echo_full_text")})` : "");
}

/** Registration and liveness are different: a paused CLI may have neither daemon nor IPC. */
function registeredChatInstance(ctx: WebApiContext, name: string): boolean {
  return (!!ctx.fleetConfig && Object.hasOwn(ctx.fleetConfig.instances, name)) || ctx.isClassicInstance?.(name) === true;
}
function uploadRecipient(ctx: WebApiContext, name: string): boolean {
  return registeredChatInstance(ctx, name)
    && (ctx.instanceIpcClients.has(name) || ctx.getInstanceStatus?.(name) === "paused");
}
/** Closed, path-free explanations; arbitrary launch errors stay in the host log. */
function webDeliveryFailure(err: unknown): { reason: string; error: string; limit?: number; holders?: Array<{ name: string; unknown: boolean }> } {
  const message = err instanceof Error ? err.message : "";
  // M-2297: the per-PC agent limit — say so, with the agents holding its slots (names only: no path, no id).
  if (err instanceof MachineSlotLimitError) return { reason: "machine_limit", error: message, limit: err.limit, holders: err.holders.map(h => ({ name: h.name, unknown: h.unknown })) };
  if (/No warm slot is free/.test(message)) return { reason: "wake_capacity", error: "No slot is free to wake this instance. Retry when another instance is idle." };
  if (/login|log in|sign in|\bauth(?:entication|orization)?\b|credential|api.?key/i.test(message)) return { reason: "wake_credentials", error: "The instance could not sign in. Connect its AI account in Settings → AI accounts & keys → Accounts, or send /login in chat, then retry." };
  if (/timed? out|timeout/i.test(message)) return { reason: "wake_timeout", error: "The instance did not become ready in time. Retry, or check its status in Fleet." };
  if (/Cannot wake stopped|no longer configured/.test(message)) return { reason: "instance_stopped", error: "This instance was stopped or removed. Start it from the agent's chat menu → Start instance, then retry." };
  return { reason: "delivery_unavailable", error: "The instance could not receive this message. Check its status in Fleet, then retry." };
}

/** M-5992: why General takes no message now, by name: a page says it in its own language, which may not be the Fleet's. */
const GENERAL_HOLDS = ["offline", "start_failed", "exit_unconfirmed"] as const;

/** Handle POST /ui/send — extracted for readability. */
/** Each web server's own memory of the sends it accepted by clientId (web-send-dedupe.ts). */
const webSendDedupes = new WeakMap<object, WebSendDedupe>();
function webSendDedupeOf(ctx: WebApiContext): WebSendDedupe {
  let d = webSendDedupes.get(ctx);
  if (!d) webSendDedupes.set(ctx, d = new WebSendDedupe());
  return d;
}

/** Resend only retained server content, with one new attempt on the same bubble. */
/** M-4350 PR 2: an archived or closing sub-topic takes no person's message (send and resend alike). */
function subTopicClosedRefusal(ctx: WebApiContext, instance: string): { error: string; code: string } | null {
  const subTopic = subTopicOf(ctx.fleetConfig?.instances[instance]);
  if (!subTopic || subTopic.state === "open") return null;
  return { error: subTopic.state === "closing" ? "This sub-topic is writing its conclusion." : "This sub-topic is archived. Reopen it to continue.",
    code: `sub_topic_${subTopic.state}` };
}

async function handleResendMessage(req: IncomingMessage, res: ServerResponse, ctx: WebApiContext): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost"), arrival = webAuthorityOf(req, url, ctx);
  let raw: unknown;
  try { raw = JSON.parse((await readBoundedWebBody(req, 8192)).toString("utf8")); }
  catch { json(res, 400, { error: "Invalid resend request" }); return; }
  if (!permitWebContinuation(req, res, ctx)) return;
  const parsed = z.object({ instance: z.string().min(1).max(128), boot: z.string().regex(/^[0-9a-f]{1,32}$/),
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), attempt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict().safeParse(raw);
  if (!parsed.success) { json(res, 400, { error: "Invalid resend request" }); return; }
  const { instance, boot, id, attempt } = parsed.data, history = ctx.webChatHistory;
  const person = webPersonOf(req, url, ctx), guest = guestRequestOf(req), refused = guestChatRefusal(guest, instance);
  if (!person) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
  if (refused) { json(res, refused.status, { error: refused.error }); return; }
  const native = isWindowsInstance(ctx.fleetConfig?.instances[instance]);
  if (native && !nativeCliAuthorization(req, url, ctx)) { json(res, 403, { error: "Windows runtime requires an administrator on the local dashboard" }); return; }
  // M-4350 (Prism #5126 r1, 7): a resend to an archived or closing sub-topic is refused as a send is (the Fleet's
  // delivery gate refuses it too, at the input boundary).
  const subTopicClosed = subTopicClosedRefusal(ctx, instance);
  if (subTopicClosed) { json(res, 409, subTopicClosed); return; }
  const row = history?.find(instance, boot, id);
  if (!row || row.role !== "user" || row.retry?.owner !== person.voterKey || (guest && !guestSeesMessage(row, guest, guest.scope()))) {
    json(res, 404, { error: "Message is not available to resend" }); return;
  }
  if (native && row.attachments?.length) { json(res, 400, { error: "Attachments are not supported by this runtime yet" }); return; }
  if (guest && guestCommandText(row.text)) { json(res, 403, { error: "guest_no_commands" }); return; }
  if (gatewayRequestContext(req) && row.text.startsWith("/raw ") && !adminAdmissionOf(req, url, ctx)) { json(res, 403, { error: t("web.raw_public_refused") }); return; }
  const registered = registeredChatInstance(ctx, instance);
  if (!registered && !ctx.instanceIpcClients.has(instance)) { json(res, 404, { error: "Instance not found" }); return; }
  const admission = admissionOf(req, url, ctx);
  const authorityCurrent = () => admission !== null && admissionOf(req, url, ctx) === admission
    && webPersonOf(req, url, ctx)?.voterKey === person.voterKey
    && (!guest || (guest.current() && !guestChatRefusal(guest, instance)))
    && (native ? isWindowsInstance(ctx.fleetConfig?.instances[instance]) && nativeCliAuthorization(req, url, ctx)
      : registered ? registeredChatInstance(ctx, instance) : ctx.instanceIpcClients.has(instance));
  const stillCurrent = () => !res.destroyed && authorityCurrent();
  const update = () => ctx.emitSseEvent("delivery", { instance, boot: row.boot, id: row.id, messageId: row.messageId, delivery: row.delivery, retry: row.retry });
  if (row.retry.attempt === attempt + 1 && row.delivery !== "failed") { json(res, 200, { sent: true, repeated: true, message: row }); return; }
  if (row.delivery !== "failed" || row.retry.attempt !== attempt) { json(res, 409, { error: "This delivery changed; refresh and try again" }); return; }
  const quoted = row.replyTo ? history!.find(instance, row.replyTo.boot, row.replyTo.id) : undefined;
  if (row.replyTo && (!quoted || (guest && !guestSeesMessage(quoted, guest, guest.scope())))) { json(res, 409, { error: t("web.reply_gone"), reason: "reply_gone" }); return; }
  const files: Array<Pick<UploadEntry, "kind" | "path" | "name">> = [];
  const limits = uploadLimits(ctx.fleetConfig?.web, { publicLink: gatewayRequestContext(req) !== undefined });
  let totalBytes = 0;
  if ((row.attachments?.length ?? 0) > limits.maxFiles) { json(res, 409, { error: "The attachments exceed the current file limit", reason: "attachment_gone" }); return; }
  for (const attachment of row.attachments ?? []) {
    const opened = "id" in attachment ? ctx.webFiles?.open(attachment.id) : null;
    if (!opened) { json(res, 409, { error: "An attached file is no longer available", reason: "attachment_gone" }); return; }
    try {
      if (opened.file.instance !== instance) { json(res, 409, { error: "An attached file is no longer available", reason: "attachment_gone" }); return; }
      totalBytes += opened.file.size;
      if (opened.file.size > limits.maxFileBytes || totalBytes > limits.maxTotalBytes) { json(res, 409, { error: "The attachments exceed the current file limit", reason: "attachment_gone" }); return; }
      files.push({ kind: opened.file.kind, name: opened.file.name, path: opened.file.realPath });
    } finally { closeSync(opened.fd); }
  }
  if (!stillCurrent()) { json(res, 403, { error: "The session or instance changed" }); return; }
  const { authority } = confirmAfterBody(arrival, webAuthorityOf(req, url, ctx, instance));
  const nativeRequestId = isNativeExecInstance(ctx.fleetConfig?.instances[instance]) ? randomUUID() : undefined;
  const nativeJournalIds = nativeRequestId ? new Set((ctx.nativeInstanceRuntime?.().get(instance)?.turns ?? []).map(turn => `native:${turn.id}:user`)) : undefined;
  const messageId = nativeRequestId ? `native:${nativeRequestId}:user` : newWebMessageId(), claimed = history!.beginResend(instance, boot, id, attempt, person.voterKey, messageId, nativeJournalIds);
  if (claimed.kind === "refused") { json(res, 409, { error: "This delivery changed; refresh and try again" }); return; }
  if (claimed.kind === "already") { json(res, 200, { sent: true, repeated: true, message: claimed.message }); return; }
  update();
  // M-5992: a forward is put together again as it was: the note, and the words with whose they are.
  const was = row.forward, note = was ? row.text.slice(0, was.at).trimEnd() : row.text;
  const inbound = was ? forwardedInbound(note, [forwardedOf({ words: row.text.slice(was.words), from: was.from ?? "", chat: was.chat ?? "", ts: was.ts ?? "" })], person.name) : null;
  const delivery = attachmentDelivery(inbound?.text ?? row.text, files);
  const adapter = ctx.getAdapterForInstance ? ctx.getAdapterForInstance(instance) : ctx.adapter;
  const reactions = ctx.pendingReactionsMeta?.(instance, delivery.text) ?? { meta: {}, consume: () => {} };   // #4336 (M-4350: and notes)
  const payload = { type: "fleet_inbound", content: delivery.text, ...(nativeRequestId ? { requestId: nativeRequestId } : {}), targetSession: instance, meta: {
    chat_id: ctx.getGroupIdForInstance?.(instance) ?? String(ctx.fleetConfig?.channel?.group_id ?? ""),
    thread_id: String(ctx.fleetConfig?.instances[instance]?.topic_id ?? ""), message_id: messageId,
    user: person.name, user_id: person.userId, source: "web", ts: new Date().toISOString(), adapter_id: adapter?.id,
    ...(guest ? { web_guest: "1" } : {}), ...reactions.meta, ...delivery.meta, ...(quoted ? { reply_to_text: webChatReplyText(quoted) } : {}),
  } };
  let handedOff = false;
  try {
    const origin = webHumanOrigin(false, authority, webIdentityOf(req, url, ctx), !!guest, webSessionHandleOf(req, url, ctx));
    if (inbound) origin.forward = inbound.kind;
    const delivered = ctx.deliverHumanToInstance ? await ctx.deliverHumanToInstance(instance, payload, origin, inbound?.receiptBody ?? row.text, { stillCurrent, ...(native ? { authorityCurrent } : {}) })
      : await ctx.deliverToInstance(instance, payload, { stillCurrent, ...(native ? { authorityCurrent } : {}) });
    if (delivered === false) throw new Error("delivery changed");
    handedOff = true;
    reactions.consume();                                  // #4336: they rode this message; only now, once accepted
    if (!res.destroyed) json(res, 200, { sent: true, message: row });
  } catch (error) {
    if (handedOff) return; // a lost HTTP answer does not make the accepted pane handoff fail
    history!.setDelivery(instance, messageId, "failed"); update();
    ctx.logger.error({ instance, err: error }, "Web resend handoff failed");
    json(res, 503, { ...webDeliveryFailure(error), message: row });
  }
}

/** M-4302 §2: a secret's body — a name and up to 4000 characters, with room for JSON escapes; nothing bigger is read. */
const SECRET_BODY_MAX = 16 * 1024;
/** M-4302 §2: a page's repeat of a save (its answer lost) is that save, for ten minutes — never a second "exists". */
const SECRET_REPEAT_MS = 10 * 60_000;
const secretSavesByServer = new WeakMap<WebApiContext, Map<string, { at: number; answer: Promise<[number, Record<string, unknown>]> }>>();
/**
 * M-4302 (docs/design/agent-secrets.md §2–§3): list, save or delete an agent's secrets. Who: a web-verified admin
 * session (on this computer, the LAN, or a link the policy lets verify) — never a guest, an unverified session, the CLI's
 * header token or a non-admin. The value is read once from a body of at most 16 KiB and goes only to the saver: never
 * into an answer, a log, the chat's history, the channel, the search index or the receipt. The agent gets one line
 * (its name and path), delivered as the person, the line being all any of those keep.
 */
function handleAgentSecrets(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext, op: "list" | "save" | "delete" | "level" | "hub-mode" | "hub-delete"): void {
  const arrival = webAuthorityOf(req, url, ctx);
  const priorPerson = op === "list" || op === "hub-delete" || op === "hub-mode" ? webPersonOf(req, url, ctx)?.key : undefined;
  const answer = (status: number, body: Record<string, unknown>) => { if (!res.headersSent && !res.destroyed) json(res, status, body); };
  void (async () => {
    let body: Record<string, unknown> = {};
    if (op !== "list") {
      // Any failure here is answered with a fixed word: the body (the value) is never logged, echoed or kept.
      let raw: unknown;
      try { raw = JSON.parse((await readBoundedWebBody(req, SECRET_BODY_MAX)).toString("utf8")); }
      catch { answer(400, { error: "invalid_body" }); return; }
      if (!permitWebContinuation(req, res, ctx)) return;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) { answer(400, { error: "invalid_body" }); return; }
      body = raw as Record<string, unknown>;
    }
    const instance = op === "list" ? url.searchParams.get("instance") ?? "" : body.instance;
    if (typeof instance !== "string" || !instance) { answer(400, { error: "instance required" }); return; }
    if (guestRequestOf(req)) { answer(403, { error: "secret_not_allowed" }); return; }
    const cfg = ctx.fleetConfig?.instances && Object.hasOwn(ctx.fleetConfig.instances, instance) ? ctx.fleetConfig.instances[instance] : undefined;
    if (!cfg) { answer(404, { error: "not_found" }); return; }
    // §5: a Windows agent's folder has no owner-only mode, and a remote machine's folder is not here.
    if (cfg.runtime === "windows" || (cfg as { machine_id?: unknown }).machine_id) { answer(404, { error: "secret_not_supported" }); return; }
    const { authority } = op === "list" ? webAuthorityOf(req, url, ctx, instance) : confirmAfterBody(arrival, webAuthorityOf(req, url, ctx, instance));
    if (authority.kind !== "web-verified") { answer(403, { error: "secret_not_verified" }); return; }
    const person = webPersonOf(req, url, ctx);
    if (!person) { answer(401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
    let store: ReturnType<typeof agentSecretStore>;
    try { store = agentSecretStore(ctx.dataDir, ctx.fleetConfig!.instances, instance); }
    catch { answer(404, { error: "secret_no_folder" }); return; }
    const held = ctx.agentSecretWritesHeld?.() === true;
    if (held && op !== "list") {
      res.setHeader("Retry-After", String(UPDATE_TRIAL_RETRY_SECONDS));
      answer(503, { error: "secret_updating" });
      return;
    }
    const refused = (err: unknown) => {
      const code = err instanceof AgentSecretError ? err.code : "write";
      return [code === "exists" ? 409 : code === "refused" ? 403 : code === "not_found" ? 404 : code === "invalid_name" || code === "invalid_value" ? 400 : 500, { error: `secret_${code}` }] as [number, Record<string, unknown>];
    };
    const proofs = () => ctx.hubSecretProofs?.(instance) ?? { directProof: false, roomProof: false };
    const reception = hubReception(store, proofs);
    const stillOwner = () => ctx.fleetConfig?.instances[instance] === cfg && !ctx.agentSecretWritesHeld?.() &&
      confirmAfterBody(arrival, webAuthorityOf(req, url, ctx, instance)).authority.kind === "web-verified" &&
      webPersonOf(req, url, ctx)?.key === person.key;
    const cleanup = () => hubSecretCleanup(ctx.dataDir, ctx.fleetConfig!.instances, instance, stillOwner);
    if (op === "hub-delete" || op === "hub-mode") {
      if (!priorPerson || priorPerson !== person.key) return answer(403, { error: "secret_not_verified" });
      try {
        if (op === "hub-delete") {
          const { segment, name, revision } = body;
          if (typeof segment !== "string" || typeof name !== "string" || typeof revision !== "string") return answer(400, { error: "invalid_body" });
          cleanup().remove(segment, name, revision);
          return answer(200, { ok: true });
        }
        const policy = reception.update(body.policy, stillOwner);
        answer(200, { policy });
      } catch (err) { answer(...refused(err)); }
      return;
    }
    if (op === "list") {
      let hubReceptionView;
      try {
        const policy = reception.current();
        const proof = proofs();
        if (policy && (proof.directProof || policy.mode !== "off")) hubReceptionView = { policy, ...proof };
      } catch { /* A malformed owner policy closes reception without hiding local secrets. */ }
      let hubSecrets: ReturnType<ReturnType<typeof cleanup>["list"]> = [];
      try {
        if (!held && priorPerson === person.key) hubSecrets = cleanup().list();
      } catch { /* A damaged sender partition must not block local secrets. */ }
      try { answer(200, { ...(hubSecrets.length ? { hubSecrets } : {}), ...(hubReceptionView ? { hubReception: hubReceptionView } : {}), secrets: store.list(!held, true).map(row => {
        if (row.state === "broken") return row;
        const { savedBy, ...info } = row;
        return { ...info, canLower: savedBy === person.key };
      }) }); } catch (err) { answer(...refused(err)); }
      return;
    }
    const tell = async (line: string): Promise<boolean> => {
      // The same delivery and the same receipt as a web chat message, holding only the line.
      const syncAdapter = ctx.getAdapterForInstance ? ctx.getAdapterForInstance(instance) : ctx.adapter;
      const groupId = ctx.getGroupIdForInstance?.(instance) ?? String(ctx.fleetConfig?.channel?.group_id ?? "");
      const topicId = cfg.topic_id;
      const ts = new Date().toISOString(), messageId = newWebMessageId();
      const payload = { type: "fleet_inbound", content: line, targetSession: instance,
        meta: { chat_id: groupId ? String(groupId) : "", message_id: messageId, user: person.name, user_id: person.userId, ts,
          thread_id: topicId != null ? String(topicId) : "", source: "web", adapter_id: syncAdapter?.id } };
      let delivered: boolean | void = false;
      try {
        delivered = ctx.deliverHumanToInstance
          ? await ctx.deliverHumanToInstance(instance, payload, webHumanOrigin(false, authority, webIdentityOf(req, url, ctx), false, webSessionHandleOf(req, url, ctx)), line, { stillCurrent: () => true })
          : await ctx.deliverToInstance(instance, payload, { stillCurrent: () => true });
      } catch { delivered = false; }
      ctx.eventLog?.logActivity("message", person.name, line.slice(0, 200), instance);
      ctx.emitSseEvent("message", { instance, sender: person.name, role: "user", text: line, ts, messageId, ...(person.bound ? { from: person.voterKey } : {}) });
      return delivered !== false;
    };
    if (op === "level") {
      let updated;
      try { updated = store.changeLevel(body.name, body.revision, person.key, body.level, body.confirm === true); }
      catch (err) { answer(...refused(err)); return; }
      const told = await tell(agentSecretSavedLine(person.name, updated.name, updated.level));
      answer(200, { updated: true, told }); return;
    }
    if (op === "delete") {
      try { store.delete(body.name); } catch (err) { answer(...refused(err)); return; }
      const told = await tell(agentSecretDeletedLine(person.name, body.name as string));
      answer(200, { deleted: true, told }); return;
    }
    const clientId = typeof body.clientId === "string" && body.clientId.length <= 100 ? body.clientId : "";
    let secretSaves = secretSavesByServer.get(ctx);
    if (!secretSaves) secretSavesByServer.set(ctx, secretSaves = new Map());
    const now = Date.now();
    for (const [k, v] of secretSaves) if (now - v.at > SECRET_REPEAT_MS) secretSaves.delete(k);
    const key = clientId ? `${person.key}\0${instance}\0${clientId}` : "";
    const seen = key ? secretSaves.get(key) : undefined;
    if (seen) { const [status, out] = await seen.answer; answer(status, out); return; }
    const value = body.value; body.value = undefined;
    const save = (async (): Promise<[number, Record<string, unknown>]> => {
      let saved: ReturnType<typeof store.put>;
      const level = body.level;
      if (level !== undefined && level !== "secret" && level !== "top_secret") return refused(new AgentSecretError("invalid_value"));
      try { saved = store.put(body.name, value, { replace: body.replace === true, expectedRevision: typeof body.revision === "string" ? body.revision : undefined, savedBy: person.key, level }); } catch (err) { return refused(err); }
      const told = await tell(agentSecretSavedLine(person.name, saved.name, saved.level));
      return [200, { saved: true, name: saved.name, level: saved.level, told }];
    })();
    if (key) secretSaves.set(key, { at: now, answer: save });
    const [status, out] = await save;
    if (key && status !== 200) secretSaves.delete(key);
    answer(status, out);
  })().catch(() => answer(500, { error: "secret_write" }));
}

/**
 * M-4302 P2 (docs/design/agent-secrets.md §4.2): `{ id, value }` — the answer to an agent's ask, from the web person it
 * names (the session's own account, web-verified). Read once from a body of at most 16 KiB; the value goes to the fleet's
 * saver only: never into an answer, a log or an event. The agent is told by the fleet (a notice with the path).
 */
function handleSecretRequestAnswer(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext): void {
  const arrival = webAuthorityOf(req, url, ctx);
  const answer = (status: number, body: Record<string, unknown>) => { if (!res.headersSent && !res.destroyed) json(res, status, body); };
  void (async () => {
    let raw: unknown;
    try { raw = JSON.parse((await readBoundedWebBody(req, SECRET_BODY_MAX)).toString("utf8")); }
    catch { answer(400, { error: "invalid_body" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { answer(400, { error: "invalid_body" }); return; }
    const body = raw as Record<string, unknown>;
    if (!ctx.answerSecretRequest) { answer(404, { error: "secret_request_gone" }); return; }
    if (guestRequestOf(req)) { answer(403, { error: "secret_not_allowed" }); return; }
    const { authority } = confirmAfterBody(arrival, webAuthorityOf(req, url, ctx));
    if (authority.kind !== "web-verified") { answer(403, { error: "secret_not_verified" }); return; }
    const person = webPersonOf(req, url, ctx);
    if (!person) { answer(401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
    if (body.level !== undefined && body.level !== "secret" && body.level !== "top_secret") {
      answer(400, { error: "secret_request_invalid_value" }); return;
    }
    const out = await ctx.answerSecretRequest(String(body.id ?? ""), {
      adapterId: "web", userId: person.userId, savedBy: person.key, ownerAdapter: webAccountOf(req, url, ctx)?.owner?.adapterId,
    }, body.value, body.level);
    body.value = undefined;
    if ("ok" in out) { answer(200, { saved: true, name: out.name }); return; }
    if (out.refused === "updating") {
      res.setHeader("Retry-After", String(UPDATE_TRIAL_RETRY_SECONDS));
      answer(503, { error: "secret_request_updating" });
      return;
    }
    answer(out.refused === "gone" ? 410 : out.refused === "not_for_you" ? 403 : out.refused === "invalid_value" ? 400 : 500, { error: `secret_request_${out.refused}` });
  })().catch(() => answer(500, { error: "secret_request_write" }));
}

function handleSendMessage(req: IncomingMessage, res: ServerResponse, ctx: WebApiContext): void {
  const arrival = webAuthorityOf(req, new URL(req.url ?? "/", "http://localhost"), ctx);   // #1939 §3: again after the body
  let body = "";
  let size = 0;
  req.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_TEXT * 2) {
      // Stop accumulating early on obviously oversized bodies.
      req.destroy();
      return;
    }
    body += chunk.toString();
  });
  req.on("end", async () => {
      if (!permitWebContinuation(req, res, ctx)) return;
    // A claimed clientId is settled however this ends: with the messageId once accepted, else forgotten.
    let claim: Extract<WebSendClaim, { kind: "new" }> | undefined;
    let acceptedId: string | null = null;
    let tellPasted: (() => void) | undefined;   // #4145: the pasted-token line, after this message's own (whatever the send's end)
    let tellBoardOff: (() => void) | undefined;   // Cards named for an instance with the task board off, said once the message went
    try {
      const raw = JSON.parse(body);
      const parsed = SendMessageSchema.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        json(res, 400, { error: `${issue.path.join(".") || "body"}: ${issue.message}` });
        return;
      }
      const { instance, message: given, attachments = [], replyTo, clientId, scene: fromScene, steer: steerAsked, forward: toForward } = parsed.data;
      // M-5992: forwarding is an administrator's, for now, and a message of its own kind: no reply, no files of its own, no scene.
      if (toForward) {
        if (guestRequestOf(req) || !adminAdmissionOf(req, new URL(req.url ?? "/", "http://localhost"), ctx)) { json(res, 403, { error: "forward_admin_only", reason: "forward_admin_only" }); return; }
        if (attachments.length || replyTo || fromScene || toForward.instance === instance) { json(res, 400, { error: "invalid_request" }); return; }
        if (/^\s*\//.test(given)) { json(res, 400, { error: "forward_no_commands", reason: "forward_no_commands" }); return; }   // a note never runs a command
      }
      // #4567/#4657: from the person's own Test Room scene — their own current scene session, an agent that may be in a
      // Test Room, within their input limit; never a command. An interaction is the host's own words, and only with the
      // host page's gesture header (it sends one only after a real user activation in the visible, focused page).
      let room: { caller: RoomCaller; sid: string; gesture?: string; origin: string; character?: string } | null = null;
      let sent = given;
      if (fromScene) {
        const caller = testRoomCaller(req, new URL(req.url ?? "/", "http://localhost"), ctx);
        if ("status" in caller) { json(res, caller.status, { error: caller.error }); return; }
        if (!ctx.testRoom) { json(res, 404, { error: "test_room_not_kept" }); return; }
        if (replyTo || (attachments.length && fromScene.interaction !== undefined)) { json(res, 400, { error: "scene_text_only" }); return; }
        if (fromScene.interaction !== undefined && req.headers["x-agend-scene-gesture"] !== "1") { json(res, 403, { error: "gesture" }); return; }
        if (fromScene.interaction === undefined && /^\s*\//.test(given)) { json(res, 400, { error: "scene_no_commands" }); return; }
        // Checked before the input is counted: a character the scene does not declare, or with its switch off, sends nothing.
        const meta = ctx.testRoom.sceneOf(caller, fromScene.session);
        const character = meta && fromScene.character !== undefined ? ctx.testRoom.character(meta, fromScene.character) : null;
        if (fromScene.character !== undefined && !character) { json(res, meta ? 400 : 410, { error: meta ? "character" : "session_ended" }); return; }
        // talkCharacter: while the agent's turn on a person's message is open, a message to another of its characters (or
        // to none) waits — its replies are filed by that turn's character (fleet-manager.ts), never by a later message's.
        if (attachments.length || meta?.features?.talkCharacter === true) {
          const busy = ctx.sceneTurnCharacter?.(instance);
          if (busy !== undefined && (attachments.length || busy !== (character?.id ?? null))) { json(res, 409, { error: "character_busy" }); return; }
        }
        const admitted = ctx.testRoom.admitInput(caller, fromScene.session, instance);
        if (!admitted.ok) { json(res, admitted.status, { error: admitted.error }); return; }
        const who = character ? { character: character.id } : {};
        if (fromScene.interaction !== undefined) {
          const gesture = ctx.testRoom.interaction(admitted.scene, fromScene.interaction);
          if (!gesture) { json(res, 400, { error: "interaction" }); return; }
          sent = `(In the Test Room, the person did "${gesture.label}" to you.)`;
          // What the agent is told; the dialogue never shows it. In its place the page draws the host's own line, a narration
          // in the person's language ("（你對米娜做了「摸頭」）"), from the session's "line" event (test-room.ts), and a copy from
          // the history after a reload is matched by this exact sentence (AGENT_GESTURE in ui/fleet-test-room.js): keep them in step.
          room = { caller, sid: fromScene.session, gesture: gesture.label, origin: testRoomOriginLine(admitted.scene.name, gesture.label, character?.label), ...who };
        } else room = { caller, sid: fromScene.session, origin: testRoomOriginLine(admitted.scene.name, undefined, character?.label), ...who };
      }
      // #4145: this fleet's sign-in access token pasted here is hidden before it goes anywhere (the agent, the chat's
      // history, the topic's copy, the activity log), and taken back at once — a new one goes privately.
      const pasted = ctx.screenLoginToken?.(sent) ?? null;
      const typed = pasted?.text ?? sent;
      const pastedNotice = pasted?.live ? (ctx.loginTokenPasted?.() ?? Promise.resolve(null)).catch(() => null) : null;
      if (pastedNotice) tellPasted = () => void pastedNotice.then(notice => {
        if (notice) ctx.emitSseEvent("message", { instance, role: "status", sender: "AgEnD", text: notice, ts: new Date().toISOString(), messageId: newWebMessageId() });
      });
      const assigned = ctx.fleetConfig?.instances[instance];
      const linux = pairedLinux(assigned);
      const native = isWindowsInstance(assigned);
      if (linux) {
        if (gatewayRequestContext(req) || !nativeCliAuthorization(req, new URL(req.url ?? "/", "http://localhost"), ctx) || guestRequestOf(req)) {
          json(res, 403, { error: "admin_required", ...(toForward ? { reason: "forward_local_admin" } : {}) }); return;
        }
        if (attachments.length || room || replyTo || /^\s*\//.test(typed)) {
          json(res, 400, { error: "invalid_request" }); return;
        }
      }
      if (native && !nativeCliAuthorization(req,new URL(req.url ?? "/","http://localhost"),ctx)) {
        json(res,403,{error:"Windows runtime requires an administrator on the local dashboard",...(toForward?{reason:"forward_local_admin"}:{})});return;
      }
      if (native && attachments.length) {json(res,400,{error:"Attachments are not supported by this runtime yet"});return;}
      // #1920 step 2b: a guest writes only to an in-scope instance, while guests may chat, and never a command.
      const guest = guestRequestOf(req);
      const refused = guestChatRefusal(guest, instance);
      if (refused) { json(res, refused.status, { error: refused.error }); return; }
      if (guest && guestCommandText(typed)) { json(res, 403, { error: "guest_no_commands" }); return; }
      // #2272: a reply names a message this chat still keeps — and, for a guest, one it may see. What it quotes is read
      // from that row here, never taken from the page.
      let quoted: WebChatMessage | undefined;
      if (replyTo) {
        quoted = ctx.webChatHistory?.find(instance, replyTo.boot, replyTo.id);
        if (!quoted || (guest && !guestSeesMessage(quoted, guest, guest.scope()))) {
          json(res, 409, { error: t("web.reply_gone"), reason: "reply_gone" });
          return;
        }
      }
      // M-5992: read from this Fleet's own record, never from the page.
      const agentName = (name: string): string => { const d = ctx.fleetConfig?.instances[name]?.display_name ?? ctx.classicRoomFor?.(name)?.display_name; return typeof d === "string" && d.trim() ? d : name; };
      const source = toForward && ctx.webChatHistory ? forwardSource(ctx.webChatHistory, toForward, agentName) : null;
      if (toForward && !source) { json(res, 409, { error: t("web.forward_gone"), reason: "forward_gone" }); return; }
      const registered = registeredChatInstance(ctx, instance);
      if (!registered && !ctx.instanceIpcClients.has(instance)) {
        json(res, 404, { error: `Instance not found: ${instance}` });
        return;
      }
      // M-4350 PR 2: an archived sub-topic is reopened first (D6), and one writing its conclusion is left to finish it.
      const subTopicClosed = subTopicClosedRefusal(ctx, instance);
      if (subTopicClosed) {
        json(res, 409, subTopicClosed);
        return;
      }
      // #1827: who is writing — the name agents and chats see, and the id they tell people apart by. Asked now that the
      // body is in: a session revoked meanwhile sends nothing (not as the operator).
      const person = webPersonOf(req, new URL(req.url ?? "/", "http://localhost"), ctx);
      if (!person) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
      // #2438 follow-up: the page's Retry of a send that already went (its answer and the live copy lost) is that send:
      // answered with its messageId, delivered once. One still going is waited for; one that failed is sent anew.
      if (clientId) {
        const key = WebSendDedupe.key(person.key, instance, clientId);
        for (;;) {
          const seen = webSendDedupeOf(ctx).claim(key);
          if (seen.kind === "going") { await seen.settled; if (res.destroyed) return; continue; }
          if (seen.kind === "accepted") { json(res, 200, { sent: true, messageId: seen.messageId, repeated: true }); return; }
          claim = seen;
          break;
        }
      }
      const locationHold = ctx.generalLocationDeliveryHold?.(instance);
      if (locationHold) {
        if (source) { json(res, 409, { error: locationHold, reason: `general_${GENERAL_HOLDS.find(k => t(`general_location.${k}`) === locationHold) ?? "hold"}` }); return; }   // nothing is kept of a forward that didn't go
        const messageId = newWebMessageId(), ts = new Date().toISOString();
        // Settle this client ID as answered. A Retry after reconnect must never queue its old input.
        acceptedId = messageId;
        ctx.emitSseEvent("message", { instance, sender: person.name, role: "user", text: typed, ts, messageId, ...(person.bound ? { from: person.voterKey } : {}), ...(clientId ? { clientId } : {}) });
        ctx.emitSseEvent("message", { instance, role: "status", sender: "AgEnD", text: locationHold, ts, messageId: newWebMessageId() });
        json(res, 200, { sent: true, messageId, serviceResponse: true }); return;
      }
      let files: UploadEntry[] = [];
      // Not delivered: the person's own uploads wait for their next try; a forward's copies go (each try makes its own).
      const giveBack = () => { if (source) ctx.webFiles?.discardUnsent(files); else ctx.webFiles?.release(files); };
      if (attachments.length > 0) {
        const taken = ctx.webFiles?.takeForMessage(instance, attachments);
        if (!taken || !taken.ok) { json(res, 400, { error: taken && !taken.ok ? taken.error : "files are not available here" }); return; }
        files = taken.entries;
        // Only the dashboard dialogue may attach images. Use the upload sniffer's verdict, never the extension.
        if (room && files.some(file => file.kind !== "photo")) {
          ctx.webFiles?.release(files);
          json(res, 400, { error: "scene_images_only" }); return;
        }
      }
      // M-5992: the forwarded message's files, as copies of the other agent's own. One that takes only text gets the words.
      let forwardGone: string[] = [];
      const textOnly = !!source && (native || !!linux) && !!source.row.attachments?.length;
      if (source?.row.attachments?.length && !textOnly && ctx.webFiles) {
        const limits = uploadLimits(ctx.fleetConfig?.web, { publicLink: gatewayRequestContext(req) !== undefined });
        const copied = await copyForwardFiles(ctx.webFiles, source.row, instance, inboxOf(getAgendHome(), instance), limits)
          .catch((err: Error) => { ctx.logger.error({ err: err.message, instance }, "A forwarded file could not be stored"); return null; });
        if (!copied) { json(res, 500, { error: "the file could not be stored", reason: "forward_file" }); return; }
        if (res.destroyed) { ctx.webFiles.discardUnsent(copied.entries); return; }
        const taken = copied.entries.length ? ctx.webFiles.takeForMessage(instance, copied.entries.map(e => e.id)) : { ok: true as const, entries: [] };
        if (!taken.ok) { ctx.webFiles.discardUnsent(copied.entries); json(res, 400, { error: taken.error, reason: "forward_file" }); return; }
        files = taken.entries; forwardGone = copied.gone;
      } else if (textOnly) forwardGone = source!.row.attachments!.map(a => a.name);
      const inbound = source ? forwardedInbound(typed, [forwardedOf(source)], person.name) : null;
      // The same tags and meta a Telegram photo/document produces, so the agent needs nothing new.
      const delivery = attachmentDelivery(inbound?.text ?? typed, files);
      // The task cards the person's words name (`#M-3`, typed or chosen from the list), read from the board now, go to
      // the agent as a short block under them, so it need not guess. Nothing is added for a number that is no card (never was,
      // or deleted since), for a guest (a guest has no board), for an instance whose task board is switched off (it is told
      // nothing of the board: only the person's words go), for a line that starts with "/" (a command for the CLI, or /raw's
      // exact paste), or for a card that names an instance hidden on the public link. The chat's copy, the channel's echo and
      // the receipt's "what was typed" stay the person's words.
      const taskBoard = linux || guest || taskBoardOffIn(ctx.fleetConfig, instance) || /^\s*\//.test(typed) ? undefined : ctx.scheduler?.db.board;
      const { hidden: hiddenCard } = boardHiding(ctx, linkRestricted(req, new URL(req.url ?? "/", "http://localhost"), ctx));
      const refCards = taskBoard ? cardsForRefs(taskBoard, taskRefCodes(typed), hiddenCard) : [];
      const refBlock = taskBoard && refCards.length ? taskRefBlock(taskBoard, refCards, { read: taskReadWay(ctx.fleetConfig?.instances[instance], instance), hidden: hiddenCard }) : "";
      // Cards named for an instance whose task board is off are not handed over (it has no task tool): the person is
      // told which instance it is and where to turn it on, as a line in the chat after the message — not left to wonder why it did nothing.
      if (!guest && !/^\s*\//.test(typed) && taskBoardOffIn(ctx.fleetConfig, instance) && ctx.scheduler?.db.board) {
        const named = cardsForRefs(ctx.scheduler.db.board, taskRefCodes(typed), hiddenCard).map((c) => c.code);
        if (named.length) tellBoardOff = () => ctx.emitSseEvent("message", { instance, role: "status", sender: "AgEnD", text: t("web.task_board_off_refs", instance, named.join(", ")), ts: new Date().toISOString(), messageId: newWebMessageId() });
      }
      const deliveredText = (room ? `${room.origin}\n` : "") + delivery.text + refBlock;
      // #1269: `/raw ` is pasted into the CLI with no [user:] envelope (the daemon's own check, on this exact text).
      // M-3278 (decision 7933bf90): the public link's admin session may do that too, as a local one may; anyone else
      // over the link (a guest) still may not.
      if (gatewayRequestContext(req) && delivery.text.startsWith("/raw ") && !adminAdmissionOf(req, new URL(req.url ?? "/", "http://localhost"), ctx)) {
        giveBack();
        json(res, 403, { error: t("web.raw_public_refused") });
        return;
      }
      // Recheck the same admission all the way through a wake, before the facade's actual IPC handoff.
      const requestUrl = new URL(req.url ?? "/", "http://localhost");
      const admission = admissionOf(req, requestUrl, ctx);
      // The sender's authority, without the request's own lifetime: the same admission, the same guest still allowed, the
      // instance still registered (a Windows one still Windows). A Windows turn is journaled before /ui/send answers and its
      // process starts after, so the bridge rechecks this one (a revoke in between still stops it); never res, which a
      // finished response marks destroyed (S-30: every web-chat turn to a Windows agent was refused).
      const authorityCurrent = () => admission !== null && admissionOf(req, requestUrl, ctx) === admission
        && (!guest || (guest.current() && !guestChatRefusal(guest, instance)))
        && (linux ? !gatewayRequestContext(req) && ctx.fleetConfig?.instances[instance] === assigned && pairedLinux(assigned) && nativeCliAuthorization(req, requestUrl, ctx)
          : native ? isWindowsInstance(ctx.fleetConfig?.instances[instance]) && nativeCliAuthorization(req, requestUrl, ctx)
          : registered ? registeredChatInstance(ctx, instance) : ctx.instanceIpcClients.has(instance));
      const stillCurrent = () => !res.destroyed && authorityCurrent();
      // What the chat keeps: with a forward, whose words follow the note, and the words (web-forward.ts).
      const kept = source ? forwardRowText(typed, forwardedOf(source)) : null, message = kept?.text ?? typed;
      const forward = source && kept ? { at: kept.at, words: kept.words, from: source.from, chat: source.chat, ts: source.ts, ref: source.ref, ...(forwardGone.length ? { gone: forwardGone, ...(textOnly ? { textOnly: true } : {}) } : {}) } : undefined;
      // #1939 S1: what the receipt records about who authorized it (observe only: agents still read web as recognition).
      const { authority } = confirmAfterBody(arrival, webAuthorityOf(req, new URL(req.url ?? "/", "http://localhost"), ctx, instance));
      const ts = new Date().toISOString();
      // The id the agent is given, and the one its delivery reports come back under: the page's ticks.
      const nativeRequestId = linux || isNativeExecInstance(ctx.fleetConfig?.instances[instance]) ? (()=>{
        if(!clientId)return randomUUID();
        const hash=createHash("sha256").update(`${linux ? "agend-linux-web" : "agend-native-web"}\0${WebSendDedupe.key(person.key,instance,clientId)}`).digest("hex");
        return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
      })() : undefined;
      const messageId = linux ? `linux:${nativeRequestId}:user` : nativeRequestId ? `native:${nativeRequestId}:user` : newWebMessageId();
      if(!linux && nativeRequestId && ctx.nativeInstanceRuntime){
        const previous=ctx.nativeInstanceRuntime().get(instance)?.turns.find(turn=>turn.id===nativeRequestId);
        if(previous){
          if(previous.prompt!==delivery.text&&!previous.prompt.startsWith(delivery.text+TASK_REF_SEPARATOR)){json(res,409,{error:"clientId belongs to a different message"});return;}   // the card block under it is read afresh on a retry
          acceptedId=messageId;json(res,200,{sent:true,messageId,repeated:true});return;
        }
      }
      // Use real Telegram context so daemon's lastChatId/lastThreadId are set,
      // enabling reply tool even when first message comes from Web UI.
      // Pure Web UI mode (no channel config) leaves these empty; the agent's reply then comes back to the
      // web chat alone (FleetManager's web-only reply sink).
      // A legacy child may have acquired an ordinary topic_id at restart. Never mirror to it.
      const child = subTopicOf(ctx.fleetConfig?.instances[instance]);
      const syncAdapter = child ? null : ctx.getAdapterForInstance ? ctx.getAdapterForInstance(instance) : ctx.adapter;
      const groupId = child ? "" : ctx.getGroupIdForInstance?.(instance) ?? String(ctx.fleetConfig?.channel?.group_id ?? "");
      const topicId = child ? undefined : ctx.fleetConfig?.instances[instance]?.topic_id;
      const canEcho = ctx.fleetConfig?.web?.echo_to_channel !== false
        && !ctx.isClassicInstance?.(instance) && syncAdapter && groupId && topicId != null;
      // Add no runtime credentials or local attachment paths to the display copy. A reply opens with the line it
      // answers (#2272) — quoted only if that message reached the channel; a web-only one is named, never copied out.
      const quoteLine = quoted ? webReplyEchoLine(quoted) : "";
      const plainPreview = source ? webEchoPreview(forwardEchoText(typed, source.from), []) : webEchoPreview(message, files.map(f => f.name));   // M-5992: never the forwarded words or files
      const preview = (quoteLine ? `${quoteLine}\n` : "") + plainPreview;
      // #2281: where the quoted message is on a platform. An echo to the same place is a native reply to it there, and
      // then needs no quoted line; anywhere else (or a message with no known post) keeps the line, as before.
      const quotedPosts = quoted ? ctx.webChatHistory?.postsOf(quoted) ?? [] : [];
      const echoText = (p: string) => formatWebChannelEcho(person.name, p, t("web.echo_full_text"), { guest: !!guest });
      // ClassicBot echo (#1320 part B): same ordering lane, each room's setting (#2054: on unless it says false, or
      // the fleet-wide switch is off for a room that is unset) resolved at send time inside sendClassicWebEcho.
      const canClassicEcho = ctx.isClassicInstance?.(instance) === true && !!ctx.sendClassicWebEcho;
      const settleClassicEcho = canClassicEcho ? ctx.reserveWebChannelEcho?.(instance, async () => {
        const copies: import("./web-reactions.js").WebEchoCopy[] = [];
        const posted = await ctx.sendClassicWebEcho!(instance, echoText(preview), person.name, copies, quotedPosts.length ? { posts: quotedPosts, text: echoText(plainPreview) } : undefined);
        if (posted > 0) ctx.webMessageInChannel?.(instance, messageId, copies); // #1920 §5.2: the room saw it (#2305: its copies)
      }) : undefined;
      const settleEcho = canEcho ? ctx.reserveWebChannelEcho?.(instance, async () => {
        // A replacement adapter or edited binding is not the route we reserved.
        if ((ctx.getAdapterForInstance ? ctx.getAdapterForInstance(instance) : ctx.adapter) !== syncAdapter
          || (ctx.getGroupIdForInstance?.(instance) ?? String(ctx.fleetConfig?.channel?.group_id ?? "")) !== groupId
          || ctx.fleetConfig?.instances[instance]?.topic_id !== topicId) return;
        const native = quotedPosts.find(p => p.adapterId === syncAdapter.id && p.chatId === String(groupId) && (p.threadId ?? "") === String(topicId));
        const sent = await syncAdapter.sendText(String(groupId), echoText(native ? plainPreview : preview),
          { threadId: String(topicId), format: "text", allowedMentions: { parse: [] }, ...(native ? { replyTo: native.messageId } : {}) });
        const copyId = sent && typeof sent === "object" && typeof (sent as { messageId?: unknown }).messageId === "string" ? (sent as { messageId: string }).messageId : "";
        // #1920 §5.2: the topic saw it. #2305: and where it is, for a reaction to the web message (#2281: and a reply).
        const reacting = syncAdapter as unknown as import("./web-reactions.js").WebEchoCopy["adapter"];
        ctx.webMessageInChannel?.(instance, messageId, copyId
          ? [{ adapter: reacting, adapterId: syncAdapter.id, chatId: String(groupId), threadId: String(topicId), messageId: copyId }] : []);
        return sent;
      }) : undefined;
      // #3731: an interjection goes into the running turn where the agent can take one; an agent that cannot gets it queued (and the
      // bubble says so); an idle one just receives it. Never for a Windows runtime or Test Room scene.
      // Guests, Hub gateway (public link) requests, and non-admins in a restricted Classic room never interject: `steer` is ignored and
      // the message queues normally (#3731 review §4). Cancelling is allowed only for the running turn's author or a fleet admin (must-fix 3).
      const steerAdmin = !guest && !gatewayRequestContext(req) && adminAdmissionOf(req, requestUrl, ctx) !== null;
      const steerRestricted = !steerAdmin && ctx.classicContactRestricted?.(instance) === true;
      const steerMode = steerAsked && !fromScene && !source && !native && !linux && !guest && !gatewayRequestContext(req) && !steerRestricted
        ? ctx.webSteerMode?.(instance, { user_id: person.userId, source: "web" }, steerAdmin) ?? "idle" : "idle";
      const asSteer = steerMode === "add" || steerMode === "interrupt" || steerMode === "native";
      const steerMark: WebSteerState | undefined = steerMode === "add" ? "added" : steerMode === "interrupt" ? "interrupted" : steerMode === "native" ? "sent"
        : steerMode === "unsupported" ? "unsupported" : steerMode === "held" || steerMode === "held_unverified" ? steerMode : undefined;
      let delivered: boolean | void;
      // #4336 (M-3516): the reactions waiting for the agent ride this message, as a platform message's do (one line,
      // "[Recent reactions: …]"); they are consumed below only once it was accepted. The room's or topic's echo of it is
      // a bot copy the agent is never handed, so they are delivered exactly once.
      const reactions = ctx.pendingReactionsMeta?.(instance, deliveredText) ?? { meta: {}, consume: () => {} };
      try {
        const options = linux ? { stillCurrent, authorityCurrent, linuxChatConfig: assigned }
          : { stillCurrent, ...(native ? { authorityCurrent } : {}) };
        const origin = webHumanOrigin(false, authority, webIdentityOf(req, requestUrl, ctx), !!guest, webSessionHandleOf(req, requestUrl, ctx));
        if (inbound) origin.forward = inbound.kind;   // on the object itself: its admission fact is kept by identity
        const said = inbound?.receiptBody ?? typed;   // the receipt holds what the person typed, never the forwarded words
        const deliver = (name: string, payload: Record<string, unknown>) => asSteer && ctx.sendWebSteer
          ? ctx.sendWebSteer(name, payload, origin, said, steerAdmin)
          : ctx.deliverHumanToInstance
          ? ctx.deliverHumanToInstance(name, payload, origin, said, options)
          : ctx.deliverToInstance(name, payload, options);
        delivered = await deliver(instance, {
          type: "fleet_inbound",
          content: deliveredText,
          ...(nativeRequestId ? {requestId:nativeRequestId} : {}),
          targetSession: instance,
          meta: {
            chat_id: groupId ? String(groupId) : "",
            message_id: messageId,
            user: person.name, user_id: person.userId,
            ts,
            thread_id: topicId != null ? String(topicId) : "",
            source: "web",
            ...(room ? { test_room: "1" } : {}),
            ...(guest ? { web_guest: "1" } : {}),          // #1920: "[user:…@web:g#…]" (authority none)
            adapter_id: syncAdapter?.id,
            ...reactions.meta,
            ...delivery.meta,
            // #2272: `(reply_to: "…")`, as a Discord or Telegram reply gives the agent.
            ...(quoted ? { reply_to_text: webChatReplyText(quoted) } : {}),
          },
        });
      } catch (err) {
        settleEcho?.(false);
        // A throw must release the Classic ordering lane too: otherwise the
        // next accepted echo queues behind a reservation that never settles
        // and is dropped by expiry (#1330 R2).
        settleClassicEcho?.(false);
        giveBack();
        ctx.logger.error({ err, instance }, "Web message delivery failed");
        json(res, 503, webDeliveryFailure(err));
        return;
      }
      if (delivered === false) {
        settleEcho?.(false);
        settleClassicEcho?.(false);
        giveBack();
        ctx.logger.error({ instance }, "Web message not delivered (the instance went away or restarted)");
        json(res, 503, { reason: "delivery_changed", error: "The session or instance changed before this message was sent. Sign in again if needed, then retry." });
        return;
      }
      // The agent has it: from here on a repeat of this clientId is this send, whatever fails after (the echo, the
      // stream's copy) — a Retry then gets this messageId, never a second delivery.
      acceptedId = messageId;
      // #4657: the single-turn lease waits under this message id for the turn it starts (test-room.ts).
      if (room) { ctx.testRoom?.delivered(room.caller, room.sid, instance, messageId); if (room.gesture) ctx.testRoom?.line(room.caller, room.sid, instance, room.gesture, messageId, room.character); }
      reactions.consume();
      settleEcho?.(true);
      settleClassicEcho?.(true);
      // #1666: the same cancel/progress bubble a platform inbound starts, in the topic the echo went to — a second turn
      // on the echo's lane, so the topic reads "echo, then bubble" and a cancel in between drops it (the lane's epoch).
      // Not a copy (#1668): a slow bubble never drops the next message's echo, and a slow echo never drops the bubble.
      if (settleEcho && ctx.startWebChatProgress) {
        const startProgress = ctx.startWebChatProgress.bind(ctx);
        ctx.reserveWebChannelEcho?.(instance, () => startProgress(instance), { copy: false })(true);
      }
      ctx.webFiles?.commit(files);
      ctx.lastInboundUser.set(instance, person.name);
      ctx.eventLog?.logActivity("message", person.name, (message || `[${files.length} file(s)]`).slice(0, 200), instance);
      // #1920: the account that wrote it (a guest sees its own); channel-visible once its copy was sent (above).
      ctx.emitSseEvent("message", { instance, sender: person.name, role: "user", retryOwner: person.voterKey, text: message, ts, attachments: files.map(publicAttachment), messageId, ...(person.bound ? { from: person.voterKey } : {}),
        ...(quoted ? { replyTo: webChatReplyRef(quoted) } : {}), ...(forward ? { forward } : {}), ...(clientId ? { clientId } : {}), ...(steerMark ? { steer: steerMark } : {}), ...(room?.character ? { character: room.character } : {}) });
      json(res, 200, { sent: true, messageId, ...(forwardGone.length ? { files_left: forwardGone, ...(textOnly ? { text_only: true } : {}) } : {}), ...(steerMark ? { steer: steerMark } : {}), ...(room?.gesture ? { gesture: room.gesture } : {}) });
    } catch {
      // A failure after the agent has it is no failed send: the page is told it went (a Retry would only find it).
      if (res.headersSent) { /* answered already: the failure was in or after the answer */ }
      else if (acceptedId) json(res, 200, { sent: true, messageId: acceptedId });
      else json(res, 400, { error: "Invalid JSON" });
    } finally {
      claim?.settle(acceptedId);
      tellPasted?.();
      if (acceptedId) tellBoardOff?.();
    }
  });
}

/**
 * One file for one instance's chat. The body is the file itself (Content-Type is ignored: the type is
 * read from the bytes), `X-Agend-Filename` its name for the label only. Stored in the instance's
 * workspace inbox under a name chosen here; answered with the id the message will name.
 *
 * #1937: streamed to a part file in that inbox (web-pending-….part) as it arrives — never held whole in memory — and
 * counted by the bytes that came, whatever Content-Length said. The limits are the ones in force for this request
 * (uploadLimits(): the config, and the public link's own cap). An upload that goes UPLOAD_STALL_MS without a byte, or
 * runs past UPLOAD_MAX_MS, is dropped; any upload that does not end in a stored file takes its part file with it.
 */
function handleUpload(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext): void {
  const instance = url.searchParams.get("instance") ?? "";
  if (!ctx.webFiles) { json(res, 404, { error: "uploads are not available" }); return; }
  // #1920 step 2b: a guest's upload is for an in-scope instance's message, while guests may chat.
  const guestRefused = guestChatRefusal(guestRequestOf(req), instance);
  if (guestRefused) { req.resume(); json(res, guestRefused.status, { error: guestRefused.error }); return; }
  if (!instance || instance.length > 128 || !safeInstanceSegment(instance) || !uploadRecipient(ctx, instance)) {
    json(res, 404, { error: `Instance not found: ${instance}` });
    return;
  }
  const limits = uploadLimits(ctx.fleetConfig?.web, { publicLink: gatewayRequestContext(req) !== undefined });
  const tooLarge = () => json(res, 413, { error: fileTooLargeText(limits), max_bytes: limits.maxFileBytes, ...(limits.publicLinkCapped ? { public_link: true } : {}) });
  const declared = Number(req.headers["content-length"] ?? NaN);
  if (Number.isFinite(declared) && declared > limits.maxFileBytes) {
    tooLarge();
    req.resume();
    return;
  }
  let part: string, fd: number, discard: () => void;
  try { ({ path: part, fd, discard } = createPartFile(join(getAgendHome(), "workspaces", instance, "inbox"))); } catch (err) {
    ctx.logger.error({ err: (err as Error).message, instance }, "Web upload could not be stored");
    json(res, 500, { error: "the file could not be stored" });
    req.resume();
    return;
  }
  const out = createWriteStream(part, { fd, autoClose: true });
  const sniffer = new UploadSniffer();
  let size = 0;
  let over = false;              // ended without a stored file: no further write, and the part file goes
  let stall: ReturnType<typeof setTimeout> | undefined;
  const clocks = () => { clearTimeout(stall); clearTimeout(deadline); };
  /** Stop here: answer (when the client is still there), remove the part file, and stop a body still arriving. */
  const drop = (answer?: () => void) => {
    if (over) return;
    over = true;
    clocks();
    answer?.();
    out.destroy();
    discard();
    if (!req.complete) req.destroy();
  };
  const armStall = () => { clearTimeout(stall); stall = setTimeout(() => drop(() => json(res, 408, { error: "the upload stalled — attach the file again" })), UPLOAD_STALL_MS); stall.unref?.(); };
  const deadline = setTimeout(() => drop(() => json(res, 408, { error: "the upload took too long — attach the file again" })), UPLOAD_MAX_MS);
  deadline.unref?.();
  armStall();
  out.on("error", (err) => { ctx.logger.error({ err: err.message, instance }, "Web upload could not be stored"); drop(() => json(res, 500, { error: "the file could not be stored" })); });
  out.on("drain", () => { if (!over) req.resume?.(); });
  req.on("data", (c: Buffer) => {
    if (over) return;
    size += c.length;
    if (size > limits.maxFileBytes) { drop(tooLarge); return; }
    armStall();
    sniffer.push(c);
    if (!out.write(c)) req.pause?.();
  });
  req.on("error", () => drop());                              // the client went away
  req.on("close", () => { if (!over && req.complete === false) drop(); });
  // Recheck registration and delivery readiness after both waits. A paused recipient may have no IPC;
  // staging a file never wakes it. A stopped or deleted recipient must not regain an upload id.
  const deliverable = () => uploadRecipient(ctx, instance);
  const gone = () => drop(() => json(res, 404, { error: `Instance not found: ${instance}` }));
  // #2366: a guest's scope (and whether guests may chat) is asked again at each commit point — narrowed, revoked or made
  // read-only while the body was arriving, the upload is refused and its part file removed, as it would have been at
  // the start. Read now: the scope is never stored (guestRequestOf's scope() is the fleet's guestScope as it is now).
  const guestNow = () => guestChatRefusal(guestRequestOf(req), instance);
  const refuseGuest = (r: { status: number; error: string }) => drop(() => json(res, r.status, { error: r.error }));
  req.on("end", () => {
    if (over) return;
    clocks();
    if (!permitWebContinuation(req, res, ctx)) { drop(); return; }
    const name = displayName(typeof req.headers["x-agend-filename"] === "string" ? req.headers["x-agend-filename"] : "", "file");
    const type = sniffer.result(name);
    if (!type) { drop(() => json(res, 415, { error: "the file is empty" })); return; }
    const refusedAtEnd = guestNow();
    if (refusedAtEnd) { refuseGuest(refusedAtEnd); return; }
    if (!deliverable()) { gone(); return; }
    out.end(() => {
      if (over) return;
      // The write's finish is another wait (Prism #1941 P2-1): the session or the public link may have ended in it.
      if (!permitWebContinuation(req, res, ctx)) { drop(); return; }
      const refusedAtFinish = guestNow();                     // #2366: and the guest's scope may have changed in it
      if (refusedAtFinish) { refuseGuest(refusedAtFinish); return; }
      if (!deliverable()) { gone(); return; }
      over = true;
      try {
        const entry = ctx.webFiles!.storeUploadedFile({ instance, partPath: part, name, type });
        json(res, 200, publicAttachment(entry));
      } catch (err) {
        discard();
        ctx.logger.error({ err: (err as Error).message, instance }, "Web upload could not be stored");
        json(res, 500, { error: "the file could not be stored" });
      }
    });
  });
}

// ── #1408: what the server tells the app shell on its <body> ──
// One function for every entry, so arriving at /ui/fleet or /view and then opening a chat is the same as arriving at
// /ui. The mode decides what the page may do (§3):
// - "full", signed in: a local session gets the live stream (with polling while it is down); the public link polls from
//   the start (its manifest has no /ui/events). #1306: the origin the server believes it is at, the preview origin
//   chosen for this load (empty: previews off, with the reason) and the preview listener's boot id; the public link
//   has no previews.
// - "view-only": an anonymous reader of /view under `web.view_access: open`. No stream, no previews, no session-only
//   panel: the page shows View and a way to sign in, nothing else.
/**
 * #1723: a public-link page's preview: where it may frame from (`frameSrc` — the quick-tunnel wildcard while its own
 * preview tunnel is starting or up, the exact origin for a configured web.preview_origin, null for none) and, once
 * the preview tunnel failed, why (`detail`, a fixed reason the page words).
 */
export type PublicPreviewForUi = PreviewAvailability & { boot: string | null; frameSrc: string | null; detail?: string };

export interface AppShellContext {
  /** M-5444: the chat copy's key; absent: no page may keep one. */
  chatCopy?: ChatCopyKeys | null;
  previewForUi?(hostHeader: string | undefined, secure: boolean): (PreviewAvailability & { boot: string | null }) | null;
  publicPreviewForUi?(exposureId: string, dashboardOrigin: string): PublicPreviewForUi;
  /** #1523 N3: `web.usage_panel` — the header's ◔ is offered unless it is false (the page needs no probe read for it). */
  readonly fleetConfig?: { teams?: ReplyTeams; web?: { chat_copy?: boolean; usage_panel?: boolean; log_tab?: boolean; log_thinking?: boolean; upload_max_file_mb?: number; upload_max_total_mb?: number; search?: { public_link?: boolean }; guests?: { chat?: boolean } } } | null;
  /** #1665: the host's theme and language go into the page itself, so a device paints them before any script reads. */
  readonly webPrefs?: WebPrefsStore;
  /** #1629 r4 §3: which owner CSS this load's person has in force (data-owner-css), for a signed-in human session only. */
  readonly ownerCss?: OwnerCssStore;
  readonly webToken?: string | null;
  readonly webSessions?: WebApiContext["webSessions"];
  /** #6243: this request is a verified admin's over the fixed public link (FleetManager.verifiedLinkAdmin). */
  verifiedLinkAdmin?(req: IncomingMessage, scope?: "fixed" | "any"): boolean;
  /** #1920 phase 3: a guest's page says who it is signed in as (its web name and platform), for its "Guest" chip. */
  guestBadge?(owner: WebAccount): { name: string; platform: string };
  /** M-4320 (#5053): the signing person's display name, for owner-bound token records (not the device label). */
  webPerson?(owner?: WebAccount): { name: string };
  /** #2855: whether this guest's access is Trusted (its page offers View and search). */
  guestTrusted?(owner: WebAccount): boolean;
  /**
   * The configuration as written (fleet.yaml, re-read on every save): the Hub switches live only there — the parsed
   * FleetConfig carries no `hub`/`hub_member` — and the Hub runtime already follows it (FleetManager.applyHubSwitches).
   */
  getRawFleetConfig?(): unknown;
  /** #3298 S-89: this fleet's own Hub offers group permissions (marks the page `data-hub-groups`). */
  hubGroupPermissions?(): boolean;
  /** Display capability only. Setup routes independently reauthorize the exact local host session. */
  hubSetupSession?(req: IncomingMessage): unknown;
  /** Display capability only, local D3 host; the notice routes independently authorize every read/ACK. */
  hubDirectoryNotices?(): Promise<unknown>;
  /** Display only: AD editing routes reauthorize local D3 on every request. */
  hubDirectorySettings?(): Promise<unknown>;
  hubWebAddress?(): Promise<unknown>;
  hubMemberAddress?(): Promise<unknown>;
}
export type AppShellMode = "full" | "view-only";

function shellPreview(req: IncomingMessage, ctx: AppShellContext, mode: AppShellMode): ((PreviewAvailability & { boot: string | null }) & { frameSrc?: string | null; detail?: string }) | null {
  if (mode !== "full") return null;
  // #1723: a page of the public link asks its own exposure's preview — never the local listener's Host-based choice.
  const gateway = gatewayRequestContext(req);
  if (gateway) return ctx.publicPreviewForUi?.(gateway.exposureId, gateway.expectedOrigin) ?? null;
  return ctx.previewForUi?.(typeof req.headers.host === "string" ? req.headers.host : undefined, isSecureRequest(req)) ?? null;
}
/**
 * #1589: an audio/video file, by id (the ledger re-checks the file on every read). One `Range: bytes=a-b`, `a-` or `-n`
 * → 206 with at most MEDIA_RANGE_MAX bytes and its Content-Range (a player asks again for the rest); past the end → 416.
 * No Range, several, or one not in that form → 200 with the whole file, as every file is served (the Download link).
 * Inline, nosniff, no caching, and the route's own sandbox policy, as for every file.
 */
/** #1937: a whole file (headers already set) streamed from the descriptor its checks were made on: 200, its length. */
function streamWhole(res: ServerResponse, opened: { file: ServedFile; fd: number }): void {
  res.setHeader("Content-Length", String(opened.file.size));
  res.writeHead(200);
  const stream = createReadStream("", { fd: opened.fd, start: 0, end: Math.max(0, opened.file.size - 1), autoClose: true });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

function serveMediaRange(req: IncomingMessage, res: ServerResponse, files: WebFileLedger, id: string, file: ServedFile): void {
  const total = file.size;
  const header = typeof req.headers.range === "string" ? req.headers.range.trim() : "";
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  let start = 0, end = total - 1;
  const ranged = !!m && (m[1] !== "" || m[2] !== "");
  if (ranged) {
    if (m[1] === "") { const n = Number(m[2]); start = Math.max(0, total - n); }
    else { start = Number(m[1]); if (m[2] !== "") end = Number(m[2]); }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= total) {
      res.setHeader("Content-Range", `bytes */${total}`);
      json(res, 416, { error: "Range not satisfiable" });
      return;
    }
  }
  end = ranged ? Math.min(end, total - 1, start + MEDIA_RANGE_MAX - 1) : total - 1;
  const mediaHeaders = () => {
    res.setHeader("Content-Type", file.mime);
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(wellFormed(file.name))}`);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  };
  // #1937 (Prism #1941 P3-2): the whole of a file over MEDIA_RANGE_MAX (no Range asked) streams, as /ui/file's do.
  if (!ranged && total > MEDIA_RANGE_MAX) {
    const opened = files.open(id);
    if (!opened) { json(res, 404, { error: "No such file" }); return; }
    mediaHeaders();
    streamWhole(res, opened);
    return;
  }
  const got = files.readSlice(id, start, end);
  if (!got || (!ranged && got.bytes.length !== total)) { json(res, 404, { error: "No such file" }); return; }
  mediaHeaders();
  if (ranged) res.setHeader("Content-Range", `bytes ${got.start}-${got.end}/${total}`);
  res.setHeader("Content-Length", String(got.bytes.length));
  res.writeHead(ranged ? 206 : 200);
  res.end(got.bytes);
}

/**
 * #1665: `<html>` carrying the host's preferences (data-prefs: `{"rev":n,"values":{…}}`, attribute-escaped). theme.js (a
 * blocking script in <head>) and the app's dictionary take the theme and language from it over the browser's cache,
 * and app-prefs.js copies every value into that cache before any panel reads it — so no device paints a stale theme
 * or replays a tour already seen, a new device included. Only for the signed-in app (the public link reads what is in
 * force too); the anonymous View reader and the sign-in page keep the browser's own.
 */
type PrefsViewer = { person: string | null; epoch: string | null; scope: "none" | "person" | "operator"; canWrite: boolean; via: string; guest?: boolean; owner?: WebAccount;
  /** #2855: a guest's scope, read at each answer (its favourites only name instances in it). */
  guestRequest?: GuestRequest };
/** #2855: a guest's own preferences — its own keys, its own bucket, favourites only in its scope. */
function saveGuestPrefs(req: IncomingMessage, res: ServerResponse, ctx: WebApiContext, prefs: WebPrefsStore, guest: GuestRequest): void {
  const person = webPersonKey(guest.owner), account = `${guest.owner.adapterId}:${guest.owner.userId}`;
  const limit = ctx.guestPrefWrites?.check(account);
  if (limit && !limit.ok) { res.setHeader("Retry-After", String(limit.retry_after_s)); json(res, 429, { error: "guest_prefs_rate_limited", retry_after_s: limit.retry_after_s }); return; }
  // Too large by its own declared length: answered before a byte is read (the body is drained, not cut off).
  if (Number(req.headers["content-length"]) > GUEST_PREF_MAX_BYTES) { req.resume(); json(res, 413, { error: "guest_prefs_too_large", detail: "at most 16 KB" }); return; }
  (async () => {
    let body: Record<string, unknown>;
    try { body = JSON.parse((await readBoundedWebBody(req, GUEST_PREF_MAX_BYTES)).toString("utf8")); } catch { json(res, 400, { error: "Invalid JSON, or over 16 KB" }); return; }
    if (!permitWebContinuation(req, res, ctx)) return;
    if (!guest.current()) { json(res, 401, { error: WEB_TOKEN_INVALID_MESSAGE }); return; }
    if (!body || typeof body !== "object" || Array.isArray(body) || !body.set || typeof body.set !== "object" || Array.isArray(body.set)) { json(res, 400, { error: "set required" }); return; }
    const set = body.set as Record<string, unknown>, scope = guest.scope();
    const favourites = set["nav.favorites"];
    if (Array.isArray(favourites)) {
      const outside = favourites.find((n) => typeof n !== "string" || !scope.has(n));
      if (outside !== undefined) { json(res, 400, { error: `not_in_scope: ${String(outside).slice(0, 64)}` }); return; }
    }
    const written = prefs.writeForGuest(person, new Map(Object.entries(set)), { onlyIfUnset: body.onlyIfUnset === true });
    if (!written.ok) { json(res, written.status, { error: written.error }); return; }
    ctx.guestPrefWrites?.record(account);
    json(res, 200, { ...guestPrefsView(prefs, person, guest, ctx.fleetConfig?.teams), ownerScope: "person", ownerEpoch: null, changed: written.changed });
  })().catch(err => {
    ctx.logger.error({ err: (err as Error).message }, "Saving a guest's web preferences failed");
    try { json(res, 500, { error: "Saving preferences failed" }); } catch { /* already answered */ }
  });
}
function prefsViewer(req: IncomingMessage, url: URL, ctx: Partial<Pick<WebApiContext, "webToken" | "webSessions">>): PrefsViewer | null {
  const v = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  if (v.kind !== "allow") return null;
  // #1920: a guest is a guest on every listener. The public link's page and reads too — before, a guest signed in through
  // it (#2094) read the host's preferences unfiltered: the sidebar's order and favourites, naming instances out of its
  // scope. Its account (phase 3) names it on its page.
  const guest = v.via === "session" && v.session?.tier === "guest" ? { guest: true, ...(v.session.owner ? { owner: v.session.owner } : {}) } : {};
  // #2855: a guest reads its own preferences (its account's bucket) on every listener, the public link too.
  if (v.via === "session" && v.session?.tier === "guest" && v.session.owner) {
    const g = guestRequestOf(req);
    return { person: webPersonKey(v.session.owner), epoch: v.session.handle, scope: "person", canWrite: false, via: "session", ...guest,
      guestRequest: g };
  }
  // M-3278 (decision 7933bf90): the public link's admin session gets its own person scope, as on the local dashboard.
  // A read-only session over the link keeps no person scope, as before (Fable on #4107, N1: the decision is an admin's).
  if (v.via === "session" && v.session && (v.session.tier === "admin" || !gatewayRequestContext(req))) {
    const person = webPersonKey(v.session.owner);
    return { person, epoch: v.session.handle, scope: person === OPERATOR ? "operator" : "person", canWrite: v.session.tier === "admin", via: "session", ...guest };
  }
  return { person: null, epoch: null, scope: "none", canWrite: v.via !== "session" || v.session?.tier === "admin", via: v.via, ...guest };
}
const prefsScope = (v: PrefsViewer | null) => ({ ownerScope: v?.scope ?? "none", ownerEpoch: v?.epoch ?? null });
// Use the same projection for the initial HTML, reads and guest preference saves.
// Resolve team fallbacks here so neither team names nor shadowed lists leave the host.
type ReplyTeams = Parameters<typeof instanceTeams>[0];
function guestPrefsView(prefs: WebPrefsStore, person: string, guest: GuestRequest | undefined, teams: ReplyTeams) {
  const view = prefs.readForViewer(person);
  const scope = guest?.current() ? guest.scope() : new Set<string>();
  const filtered = guestOwnPrefs(view, prefs.readGuestOwn(person), scope);
  if (guest?.chat?.() && view.values[QUICK_REPLIES]) {
    const lists: Record<string, string[]> = {};
    for (const name of scope) {
      const replies = resolveQuickReplies(view.values, name, instanceTeams(teams, name));
      if (replies.length) lists["agent:" + name] = replies;
    }
    if (Object.keys(lists).length) filtered.values[QUICK_REPLIES] = lists;
  }
  return filtered;
}
const prefsView = (prefs: WebPrefsStore, v: PrefsViewer | null, teams: ReplyTeams) => {
  const view = v?.guest && v.person ? guestPrefsView(prefs, v.person, v.guestRequest, teams) : prefs.readForViewer(v?.person ?? null);
  return { ...(v?.guest && !v.person ? guestPrefs(view) : view), ...prefsScope(v) };
};
/** M-3278: an admin session's page over the public link (not a guest, not a read-only session). */
/**
 * M-3278 (decision 7933bf90, part 5): the live stream over the public link — only the admin's own fixed (named) link and
 * only an admin session: a quick tunnel buffers a stream (its page polls), and guests and read-only sessions keep polling
 * as before. The header token never works over the link.
 */
function namedLinkStream(req: IncomingMessage, ctx: Partial<Pick<WebApiContext, "webToken" | "webSessions">>): boolean {
  const link = gatewayRequestContext(req);
  if (!link?.named) return false;   // a link that is no longer current is refused by evaluateWebRequest below
  const v = evaluateWebRequest(req as unknown as WebGateRequest, new URL(req.url ?? "/", "http://localhost"), ctx.webToken ?? null, ctx.webSessions, { touch: false });
  return v.kind === "allow" && v.via === "session" && v.session.tier === "admin";
}
const chatOpenedAllowed = chatOpenedLimiter();
/** At most this many live streams over the public link at once (the gateway keeps 32 connections in all): a tab past it polls. */
export const LINK_STREAMS_MAX = 8;
const linkStreams = new WeakMap<object, Set<ServerResponse>>();
function linkAdminPage(req: IncomingMessage, ctx: AppShellContext, viewer: PrefsViewer | null): boolean {
  if (!gatewayRequestContext(req) || viewer?.guest) return false;
  const v = evaluateWebRequest(req as unknown as WebGateRequest, new URL(req.url ?? "/", "http://localhost"), ctx.webToken ?? null, ctx.webSessions, { touch: false });
  return v.kind === "allow" && v.via === "session" && v.session.tier === "admin";
}
/**
 * #6243: an admin session over the fixed public link, and whether this browser is a verified admin's now (null: neither). Only
 * what the page shows: every item behind it asks the same check (FleetManager.verifiedLinkAdmin) again itself.
 */
function fixedLinkMark(req: IncomingMessage, ctx: Pick<AppShellContext, "webToken" | "webSessions" | "verifiedLinkAdmin">): "verified" | "admin" | null {
  if (gatewayRequestContext(req)?.named !== true) return null;
  const v = evaluateWebRequest(req as unknown as WebGateRequest, new URL(req.url ?? "/", "http://localhost"), ctx.webToken ?? null, ctx.webSessions, { touch: false });
  if (v.kind !== "allow" || v.via !== "session" || v.session.tier !== "admin") return null;
  return ctx.verifiedLinkAdmin?.(req) === true ? "verified" : "admin";
}
function shellHtmlTag(ctx: AppShellContext, mode: AppShellMode, viewer: PrefsViewer | null): string {
  if (mode !== "full" || !ctx.webPrefs) return '<html lang="en">';
  const view = prefsView(ctx.webPrefs, viewer, ctx.fleetConfig?.teams);
  const lang = view.values.lang === "zh-TW" ? "zh-Hant" : "en";
  const attr = (v: string) => v.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  return `<html lang="${lang}" data-prefs="${attr(JSON.stringify(view))}">`;
}

/**
 * #1629 r4 §3: the owner CSS this load links (its sha), or null. Only the full app of a signed-in human session — never
 * the anonymous View reader, the CLI's header token or the sign-in and setup pages (other panels); M-3278: the public link's too.
 */
function shellOwnerCss(ctx: AppShellContext, mode: AppShellMode, viewer: PrefsViewer | null): string | null {
  return mode === "full" && !viewer?.guest && viewer?.person !== null && viewer?.person !== undefined && ctx.ownerCss ? ctx.ownerCss.active(viewer.person) : null;
}

/**
 * AgEnD Hub P1 (docs/design/hub.md, docs/design/hub-ui-client.md): the page's Hub mark — presentation only, never
 * authority, set by the listener that serves the page (never a client's choice): `member` on this fleet's listener when
 * `hub_member.enabled` (over the public link, an admin session's only: M-3278). `hub` is only the Hub listener's own workspace page
 * (serveHubWorkspaceShell). Nothing otherwise: no Hub UI is drawn and no Hub module loads.
 */
export function hubBodyAttrs(req: IncomingMessage, ctx: AppShellContext): string {   // exported for M-4292's tests
  // alpha.6 user report: the mark read the parsed FleetConfig, which never has `hub_member` — a saved switch (or one in the
  // file at start) never marked the page, so Connect to a Hub never loaded. It reads what the runtime reads: the raw file.
  let config: HubSwitches = null;
  try { config = (ctx.getRawFleetConfig?.() ?? null) as HubSwitches; } catch { config = null; }
  // hub.md §1: member handlers are local-owner-only and unavailable through the public gateway — no member mark there.
  // M-3278 (decision 7933bf90): except for the link's admin session, which the member handlers now answer as locally.
  const linkAdmin = (): boolean => {
    const v = evaluateWebRequest(req as unknown as WebGateRequest, new URL(req.url ?? "/", "http://localhost"), ctx.webToken ?? null, ctx.webSessions, { touch: false });
    return v.kind === "allow" && v.via === "session" && v.session.tier === "admin";
  };
  const member = hubModeOf(config).member && (!gatewayRequestContext(req) || linkAdmin()) ? ' data-hub="member"' : "";
  // #3298 S-89 (leader, #3372 N2): Settings → Hub's Group permissions row only when this fleet's own Hub has them composed —
  // learned in this process, never by reading a Hub session across origins. #6243: over the fixed public link too, for its admin.
  let groups = false;
  try { groups = ctx.hubGroupPermissions?.() === true; } catch { groups = false; }
  // M-4292: `setup` is the AgEnD computer's own host session, or (over the fixed link only) its verified admin —
  // FleetManager.hubLinkHostSession; never the temporary link, an unverified session or a guest.
  // Over a gateway, only an owner the link gate made (`overLink`) marks the cards.
  let setup = false;
  try {
    const owner = ctx.hubSetupSession?.(req) as { overLink?: unknown } | null | undefined;
    setup = !!owner && (!gatewayRequestContext(req) || !!owner.overLink);
  } catch { /* unavailable authority never offers setup */ }
  return member + (groups && (!gatewayRequestContext(req) || gatewayRequestContext(req)?.named === true && linkAdmin()) ? ' data-hub-groups="1"' : "")
    + (setup ? ' data-hub-setup="1"' : "")
    + (setup && typeof ctx.hubDirectorySettings === "function"
      && !!(config as { hub?: { hubId?: unknown } } | null)?.hub?.hubId ? ' data-hub-directory-settings="1"' : "")
    + (setup && typeof ctx.hubDirectoryNotices === "function"
      && !!(config as { hub?: { hubId?: unknown } } | null)?.hub?.hubId ? ' data-hub-directory-notices="1"' : "")
    // M-2901 (#3428): Settings → Hub's "Hub address" card, for the same host owner on a fleet whose Hub is set up.
    + (setup && typeof ctx.hubWebAddress === "function"
      && !!(config as { hub?: { hubId?: unknown } } | null)?.hub?.hubId ? ' data-hub-web-address="1"' : "")
    // #3429: Settings → Hub's "Fleet connection address" card, for the same host owner on a fleet whose Hub is set up.
    + (setup && typeof ctx.hubMemberAddress === "function"
      && !!(config as { hub?: { hubId?: unknown } } | null)?.hub?.hubId ? ' data-hub-member-address="1"' : "");
}
function guestBodyAttrs(ctx: AppShellContext, owner: WebAccount, attr: (v: string | null | undefined) => string): string {
  const badge = ctx.guestBadge?.(owner);
  const trusted = ctx.guestTrusted?.(owner) ? ' data-guest-level="trusted"' : "";
  const readOnly = ctx.fleetConfig?.web?.guests?.chat === false ? ' data-guest-chat="0"' : "";
  return ` data-tier="guest"${trusted}${readOnly}${badge ? ` data-guest-name="${attr(badge.name)}" data-guest-platform="${attr(badge.platform)}"` : ""}`;
}
function shellBodyTag(req: IncomingMessage, ctx: AppShellContext, mode: AppShellMode, viewer: PrefsViewer | null): string {
  const p = shellPreview(req, ctx, mode);
  const ownerCss = shellOwnerCss(ctx, mode, viewer);
  let ownerCssState: "off" | "on" | "unknown" = mode === "full" && viewer?.guest ? "off" : "unknown";   // M-3278: the public link's admin as locally
  if (mode === "full" && !viewer?.guest && viewer?.person != null && ctx.ownerCss) {
    ownerCssState = ctx.ownerCss.effectState(viewer.person);
    if (ownerCssState === "off" && ownerCss !== null || ownerCssState === "on" && ownerCss === null) ownerCssState = "unknown";
  }
  const attr = (v: string | null | undefined) => String(v ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const admission = evaluateWebRequest(req as unknown as WebGateRequest, new URL(req.url ?? "/", "http://localhost"), ctx.webToken ?? null, ctx.webSessions, { touch: false });
  // M-3278 (decision 7933bf90): an admin session has these on every listener — the public link too, temporary or fixed.
  const childMark = mode === "full" && !viewer?.guest && admission.kind === "allow"
    && (admission.via !== "session" || admission.session.tier === "admin");
  // #3637: display-only capability and a non-authorizing namespace. No account/session/token value reaches storage.
  const workspaceMark = mode === "full" && !viewer?.guest && admission.kind === "allow";
  const workspaceScope = workspaceMark && viewer?.person && ctx.webToken
    ? createHmac("sha256", ctx.webToken).update(`agend-chat-layout-v1\0${viewer.person}`).digest("hex") : null;

  return `<body data-mode="${mode}"${childMark ? ' data-subagents="1"' : ""}${workspaceMark ? ' data-chat-workspace="1"' : ""}${workspaceScope ? ` data-chat-layout-scope="${workspaceScope}"` : ""}${mode === "full" && gatewayRequestContext(req) && !namedLinkStream(req, ctx) ? ' data-web-transport="poll"' : ""} data-dashboard-origin="${attr(p?.dashboardOrigin)}" data-preview-origin="${attr(p?.previewOrigin)}"`
    + ` data-preview-boot="${attr(p?.previewOrigin ? p.boot : "")}" data-preview-reason="${attr(p ? p.reason : "Previews are not available on this fleet.")}"`
    // #1554: no availability asked (the public link, or not the full app) still says why, in the page's language.
    + ` data-preview-reason-code="${attr(p ? p.code ?? "" : gatewayRequestContext(req) ? "publicLink" : "notOffered")}"`
    // #1723: why the public link's preview tunnel failed (a fixed reason the page words), when it did.
    + `${p?.detail ? ` data-preview-detail="${attr(p.detail)}"` : ""}`
    // #1523 N3: whether the fleet serves /api/ai-usage (web.usage_panel), for every page's ◔ — never to a guest (#1920).
    + ` data-usage-panel="${ctx.fleetConfig?.web?.usage_panel === false ? "0" : "1"}"`   // #2855: guests' too
    // #1218: whether the Log tab is on (web.log_tab; off by default): the tab says so and offers to turn it on.
    + ` data-log-tab="${ctx.fleetConfig?.web?.log_tab === true ? "1" : "0"}"`
    // AGEND-181: whether thinking may be asked for (web.log_thinking; OFF by default, AGEND-197). The server answers
    // `thinking: true` only to an admin session on the local dashboard (GET /ui/steps), whatever this says.
    + ` data-log-thinking="${ctx.fleetConfig?.web?.log_thinking === true ? "1" : "0"}"`
    // AGEND-197: whether this page may ask for the chat's activity block at all — an admin session (M-3278: on any listener,
    // the public link too); a guest and a read-only session are never offered it, and the server refuses them anyway.
    // Each agent's own tool_progress decides whether there is anything to show (the answer's `level`).
    + ` data-chat-activity="${childMark ? "1" : "0"}"`
    // #1937: the upload limits in force for this page (the config's; the public link's own cap on it) — what the chat
    // checks before sending a file, and the numbers its words say. The server checks again on every upload.
    + ` data-upload-limits="${attr(JSON.stringify(uploadLimits(ctx.fleetConfig?.web, { publicLink: gatewayRequestContext(req) !== undefined })))}"`
    // #1770: the fleet's zone (chat-logs' and fleet.log's), in which the chat reads its message times and days.
    + ` data-fleet-tz="${attr(resolveTz())}"`
    // #1629 r4 §3: the person's owner CSS in force (a sha), linked by the page unless this device or this load says not.
    + ` data-owner-css-state="${ownerCssState}"${ownerCss ? ` data-owner-css="${attr(ownerCss)}"` : ""}`
    // #1589: the public link shows attachments as downloads only (no inline text or media) — M-3278: except to an admin
    // session (data-link-media="1"), which plays them in the page as on the dashboard reached directly.
    + `${gatewayRequestContext(req) ? ' data-public-link="1"' : ""}${gatewayRequestContext(req) && linkAdminPage(req, ctx, viewer) ? ' data-link-media="1"' : ""}`
    + `${viewer?.guest ? "" : (mark => mark ? ` data-fixed-link="${mark}"` : "")(fixedLinkMark(req, ctx))}`
    // #2478: search is offered over the public link unless web.search.public_link is false (the page then shows no entry).
    + `${gatewayRequestContext(req) && ctx.fleetConfig?.web?.search?.public_link === false ? ' data-search-link="0"' : ""}`
    // AgEnD Hub P1 (docs/design/hub-ui-client.md): the Hub's marks — only when a switch is on, never on a guest's page.
    + `${mode === "full" && !viewer?.guest ? hubBodyAttrs(req, ctx) : ""}`
    // #1920 phase 3: a guest's page — the shell shows only what a guest may use, and who it is signed in as.
    + `${mode === "full" && viewer?.guest && viewer.owner ? guestBodyAttrs(ctx, viewer.owner, attr) : ""}>`;
}
/**
 * M-5149: a chat page's first read (ui/shared/early-reads.js), in the page itself: as a file it waited behind the couple of
 * hundred modules the page preloads. Its comments stay here. sendPanelHtml gives it the page's nonce, as every script.
 */
let earlyReads: string | null = null;
export function withEarlyReads(page: string): string {
  try { earlyReads ??= readFileSync(join(__dirname, "ui", "shared", "early-reads.js"), "utf-8").replace(/^\s*\/\/.*\n/gm, "").trim(); }
  catch { return page; }                                       // the page then reads as it does without it
  return page.replace("<title>", () => `<script>${earlyReads}</script>\n<title>`);
}

/**
 * M-5491: a chat page's first frame, drawn before anything but the page itself has arrived. The style sheets and agend-auth.js go behind the frame (the
 * browser waits for them there, with the frame on screen, and before any module runs), theme.js and the frame's own script and styles into the page. On an
 * iPhone's home-screen app the screen is black until the first paint. The frame has the chat's shape and, from its last visit, its colours. A file that
 * can't be read, or a page that isn't as expected: the page as it was.
 */
// The canvas: WebKit shows a page only once it has some text or a picture on it, or all its style sheets (LocalFrameView's "visually non-empty"), and
// coloured boxes are neither. An empty canvas counts as a picture. It is out of sight.
const FRAME = '<div class="fp" role="status" aria-busy="true" aria-label="Loading…"><div class="fp-head" aria-hidden="true"></div><div class="fp-fill"></div>'
  + '<div class="fp-foot" aria-hidden="true"><div class="fp-box"></div></div><canvas class="fp-seen" aria-hidden="true"></canvas></div>';
/** The chat's own sheets, which its modules link (each with its mark, so that they find it done): the chat is drawn before a sheet asked for that late is there. */
const CHAT_SHEETS = [["chat-work-bar.css", ' data-chat-work-bar-css="1"'], ["chat-motion.css", ' data-chat-motion-css="1"'], ["model-picker.css", ""]] as const;
let firstPaint: { theme: string; script: string; css: string; places: string } | null = null;
/** The frame's own colours, dark and light, as tokens.css has them: that file isn't there yet when the frame is drawn. Throws where it doesn't have them. */
function frameColours(tokens: string): string {
  const vars = (start: string) => {
    const at = tokens.indexOf(start); if (at < 0) throw new Error("tokens.css");
    const block = tokens.slice(at, tokens.indexOf("\n}", at));
    const of = (name: string) => { const m = new RegExp(`${name}: (#[0-9a-f]{6});`).exec(block); if (!m) throw new Error(name); return m[1]; };
    return `--fp-head: ${of("--bg")}; --fp-main: ${of("--bg")}; --fp-box: ${of("--surface")}; --fp-text: ${of("--text")};`;
  };
  const light = vars('\n:root[data-theme="light"] {');
  return `:root { ${vars("\n:root {")} }\n@media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) { ${light} } }\n:root[data-theme="light"] { ${light} }\n`;
}
export function withFirstPaint(page: string): string {
  try {
    const file = (name: string) => readFileSync(join(__dirname, "ui", "shared", name), "utf-8");
    const bare = (js: string) => js.replace(/^\s*\/\/.*\n/gm, "").trim();
    firstPaint ??= { theme: bare(file("theme.js")), script: bare(file("first-paint.js")), places: bare(file("first-paint-sheets.js")), css: frameColours(file("tokens.css")) + file("first-paint.css").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n\s*/g, "\n").trim() };
  } catch { return page; }
  const { theme, script, css, places } = firstPaint;
  const themeTag = /<script src="[^"]*\/theme\.js"><\/script>/, boot = /<!--app-boot-->[\s\S]*?<!--\/app-boot--><\/div>/;
  const sheets = page.match(/<link rel="stylesheet" href="[^"]+">\n?/g) ?? [], auth = /<script src="[^"]*\/agend-auth\.js"><\/script>\n?/.exec(page)?.[0];
  if (!themeTag.test(page) || !boot.test(page) || !sheets.length || !auth || /<\/(?:script|style)/i.test(theme + script + css + places)) return page;
  const app = sheets.find(s => s.includes("/app.css\"")); if (!app) return page;
  const all = [...sheets, ...CHAT_SHEETS.map(([name, mark]) => app.replace("/app.css\"", `/${name}"${mark}`))];
  // Asked for at once all the same, ahead of the modules.
  const preload = all.map(s => s.trim().replace('rel="stylesheet"', 'rel="preload" as="style"').replace(/ data-[^>]*/, "")).join("\n");
  let out = page; for (const s of [...sheets, auth]) out = out.replace(s, "");
  return out.replace(themeTag, () => `<script>${theme}</script>\n<style>${css}</style>\n<script>${script}</script>`)
    .replace("<title>", () => `${preload}\n<title>`)
    .replace(boot, () => `${FRAME}</div>\n${all.join("")}<script>${places}</script>\n${auth}`);
}

/**
 * AgEnD Hub P1, slice 3: the app shell as a Hub's own workspace (served only by the Hub's listener, at its own origin).
 * It boots Hub-only (app.js: no fleet stream, chat, Needs you, preferences or themes). Nothing of the request is read
 * — no cookie (the fleet's or the Hub's), no session, no Host: who is signed in is the page's own /hub/v1/session.
 */
export const HUB_SHELL_DROPS = '<script src="/assets/agend-auth.js"></script>';
export const HUB_SHELL_ENTRY_FROM = '<script type="module" src="/assets/app.js"></script>';
export const HUB_SHELL_ENTRY_TO = '<script type="module" src="/assets/hub-app.js"></script>';
/** M-5855: the sheets the Hub's pages used to link only once they were drawn, so on a first visit the sign-in card stood unstyled in the corner until they
 *  came. In the head nothing is drawn before them. Each has the mark its module looks for (linkHubSigninCss and the like), so none is linked twice, and they
 *  are in the order those modules link them. The font is asked for here too: a late one is swapped in and moves the lines. */
const HUB_SHELL_SHEETS = ["hub-signin", "hub", "hub-owner", "hub-chat"].map(name => `\n<link rel="stylesheet" href="/assets/${name}.css" data-${name}-css="1">`).join("")
  + '\n<link rel="preload" href="/assets/inter.woff2" as="font" type="font/woff2" crossorigin>';
/** After the page's own last sheet: its tag alone, whatever line ending the file has. */
export function withHubSheets(page: string): string {
  const last = '<link rel="stylesheet" href="/assets/loading.css">';
  return page.replace(last, () => last + HUB_SHELL_SHEETS);
}
let hubEarlyReads: string | null = null;
/**
 * M-5900: the Hub page's first read (ui/shared/hub-early-reads.js), inlined before <title> so GET /hub/v1/bootstrap
 * runs in parallel with stylesheets and modules. sendPanelHtml gives it the response's CSP nonce.
 */
export function withHubEarlyReads(page: string): string {
  try { hubEarlyReads ??= readFileSync(join(__dirname, "ui", "shared", "hub-early-reads.js"), "utf-8").replace(/^\s*\/\/.*\n/gm, "").trim(); }
  catch { return page; }
  if (!hubEarlyReads || /<\/script/i.test(hubEarlyReads)) return page;
  return page.replace("<title>", () => `<script>${hubEarlyReads}</script>\n<title>`);
}
export function serveHubWorkspaceShell(res: ServerResponse, hub: { name: string; preview?: Readonly<import("./hub/preview.js").HubPreviewView>; deviceGate?: boolean; loginWithEmail?: boolean; modules?: readonly string[] }): void {
  try {
    // Without the fleet's fetch wrapper (agend-auth.js): it reads the fleet's /auth/session for a CSRF value and answers
    // a 401 with the fleet's "session ended" banner. The Hub's pages carry the Hub's own CSRF (hub-client.js).
    // M-4849 W2-9: swap app.js for the dedicated Hub-only entry hub-app.js so Fleet-only modules stay off the Hub path.
    const html = withHubSheets(readFileSync(join(__dirname, "ui", "app.html"), "utf-8")
      .replace(HUB_SHELL_DROPS, "")
      .replace(HUB_SHELL_ENTRY_FROM, HUB_SHELL_ENTRY_TO));
    const attr = (v: string) => v.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
    const name = hubNameOf(hub.name);
    // The Hub has not checked this browser's session yet. Its pre-module frame
    // matches SessionLoading, rather than the Fleet's workspace-shaped skeleton.
    const neutral = `<main id="main" class="session-loading-page" role="status" aria-busy="true" aria-label="Loading…"><div class="skeleton sk-inline" aria-hidden="true"><div class="sk-line"></div></div></main>`;
    const page = html.replace(/<!--app-boot-->[\s\S]*?<!--\/app-boot-->/, neutral);
    const preview = hub.preview;
    const previewAttrs = preview ? ` data-dashboard-origin="${attr(preview.dashboardOrigin)}"`
      + (preview.previewOrigin && preview.bootId ? ` data-preview-origin="${attr(preview.previewOrigin)}" data-preview-boot="${attr(preview.bootId)}"`
        : ` data-preview-reason-code="${attr(preview.reasonCode ?? "notOffered")}" data-preview-reason="${attr(preview.reason ?? "")}"`) : "";
    const body = `<body data-mode="full" data-web-transport="none" data-usage-panel="0" data-log-tab="0" data-hub="hub"${name ? ` data-hub-name="${attr(name)}"` : ""}${hub.loginWithEmail ? ` data-hub-login="email-or-account"` : ""}${hub.deviceGate ? ` data-hub-gate="1"` : ""}${previewAttrs}>`;
    const rawShell = withAppIconLinks(page, "hub").replace("<body>", body);
    const graph = appModuleGraph();
    const allowedUi = hub.modules ? new Set(hub.modules.map(f => `/ui/js/${f}`)) : null;
    const hubGraph = new Map([...graph].filter(([k]) => k !== "/assets/agend-auth.js" && (!allowedUi || !k.startsWith("/ui/js/") || allowedUi.has(k))));
    const preload = staticClosure(hubGraph, ["/assets/hub-app.js", "/ui/js/panel-hub.js"]);
    const shell = assetsUnchanged() ? versionShell(rawShell, assetVersion(), preload, hubGraph) : rawShell;
    sendPanelHtml(res, withHubEarlyReads(shell), 200, { "Cache-Control": "no-store" }, { mediaSrc: "'none'", ...(preview?.previewOrigin ? { frameSrc: `${preview.previewOrigin}/frame` } : {}) });
  } catch {
    json(res, 500, { error: "app.html not found" });
  }
}
/** The app shell page for one entry, under the panels' CSP; it may frame exactly <preview origin>/frame, and only
 *  when this load chose one. */
/**
 * The app shell page. `opts.hubWorkspace`: the page is a Hub's own workspace (slice 1's Hub listener only — the fleet's
 * listener never passes it), so it is drawn as the Hub shell.
 */
let moduleGraphMemo: ModuleGraph | null = null;
/** M-3314: the served modules' static imports, read once per process (its files do not change under it). */
export function appModuleGraph(): ModuleGraph { return moduleGraphMemo ??= buildModuleGraph(join(__dirname, "ui"), servedAssets()); }

/** M-3314: the module each panel's route loads (app.js's own dynamic imports). */
export const PANEL_MODULES: Readonly<Record<string, string>> = {
  chat: "/ui/js/panel-chat.js", fleet: "/ui/js/panel-fleet.js", settings: "/ui/js/panel-settings.js", needs: "/ui/js/panel-needs.js",
  details: "/ui/js/panel-details.js", log: "/ui/js/panel-log.js", notices: "/ui/js/panel-notices.js", "windows-agent": "/ui/js/panel-windows-agent.js",
  view: "/assets/panel-view.js",
};

/**
 * M-3314: what this load of the shell imports, statically or as app.js boots it, so it can be asked for in one wave:
 * app.js; for a signed-in page the chat (always booted) and the panel of the route; for an admin's page also what
 * app.js loads for every admin (backend sign-in, agent proposals) and, with the chat workspace, its modules. Nothing a
 * page of that kind would not load anyway — a guest's or a reader's page preloads only what it imports itself.
 */
export function shellPreload(mode: AppShellMode, guest: boolean, path: string, workspace: boolean): string[] {
  const graph = appModuleGraph();
  const entries = ["/assets/app.js"];
  const route = shellRoute("GET", path);
  const panel = route?.kind === "shell" ? route.route.panel : null;
  if (panel === "view") entries.push(PANEL_MODULES.view);
  if (mode === "full") {
    entries.push(PANEL_MODULES.chat);
    if (!guest) {
      if (panel && panel !== "chat" && panel !== "view" && PANEL_MODULES[panel]) entries.push(PANEL_MODULES[panel]);
      entries.push("/ui/js/backend-signin.js", "/ui/js/agent-proposals.js", "/ui/js/task-unread.js");
      if (workspace) entries.push("/ui/js/chat-workspace.js", PANEL_MODULES.details, PANEL_MODULES.log, PANEL_MODULES.view);
    }
  }
  return staticClosure(graph, entries);
}

/**
 * M-5444: whether this request's sign-in may keep a chat copy in its browser, and whose choice that is. Only a complete admin session: on this
 * computer (or a private network), or over the fixed public link it was made on. Never a guest, a read-only session, the CLI's token, a reader of
 * /view or a temporary link; nobody while `web.chat_copy` is false.
 */
function chatCopyAdmission(req: IncomingMessage, ctx: ChatCopyContext): { sessionId: string; session: SessionRecord; cookie: string | undefined; link: boolean; off: boolean } | null {
  const token = ctx.webToken;
  if (!token || !ctx.chatCopy) return null;
  if (ctx.fleetConfig?.web?.chat_copy === false) { ctx.chatCopy.renew(); return null; }
  const v = evaluateWebRequest(req as unknown as WebGateRequest, new URL(req.url ?? "/", "http://localhost"), token, ctx.webSessions, { touch: false });
  if (v.kind !== "allow" || v.via !== "session" || v.session.tier !== "admin") return null;
  const link = gatewayRequestContext(req);
  if (link ? !(link.named && v.session.surface === "gateway" && v.session.linkKey) : v.session.surface !== "local") return null;
  const sessionId = readSessionCookies(req as unknown as WebGateRequest, token).find((c) => sessionIdHash(c) === v.session.idHash);
  if (!sessionId) return null;
  const cookie = typeof req.headers.cookie === "string" ? req.headers.cookie : undefined;
  return { sessionId, session: v.session, cookie, link: !!link, off: chatCopyOff(cookie, !!link, v.session.owner, req.headers.host) };
}
type ChatCopyContext = Pick<AppShellContext, "webToken" | "webSessions" | "fleetConfig" | "chatCopy">;
/** Beside a cookie this answer already carries: the gate may have just given the browser its session cookie under the current name (fleet-manager.ts). */
function addCookies(res: ServerResponse, cookies: readonly string[]): void {
  const had = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", [...(had === undefined ? [] : Array.isArray(had) ? had : [String(had)]), ...cookies]);
}
/** The page's mark: the key, or that the person turned the copy off, or nothing (the page then deletes a copy it finds). */
function chatCopyMark(req: IncomingMessage, res: ServerResponse, ctx: ChatCopyContext): string {
  try {
    const a = chatCopyAdmission(req, ctx);
    if (!a) return "";
    if (a.off) {
      const renewed = chatCopyOffRenewal(a.cookie, { publicLink: a.link, secure: isSecureRequest(req), host: req.headers.host }, a.session.owner);
      if (renewed.length) addCookies(res, renewed);            // the choice lasts for as long as the person comes back
      return ' data-chat-copy="off"';
    }
    const k = ctx.chatCopy!.keyFor(a.sessionId, tokenEpoch(ctx.webToken!));
    if (!k) return "";
    return ` data-chat-copy="on" data-chat-copy-key="${k.key}" data-chat-copy-mark="${k.mark}"`;
  } catch { return ""; }                                        // no copy; the page is as it was
}

export function serveAppShell(req: IncomingMessage, res: ServerResponse, ctx: AppShellContext, mode: AppShellMode, opts: { hubWorkspace?: { name: string } } = {}): void {
  // A Hub workspace is drawn from nothing of this fleet's: no fleet cookie, session, preference or preview is read.
  if (opts.hubWorkspace) { serveHubWorkspaceShell(res, opts.hubWorkspace); return; }
  try {
    const html = readFileSync(join(__dirname, "ui", "app.html"), "utf-8");
    const viewer = mode === "full" ? prefsViewer(req, new URL(req.url ?? "/", "http://localhost"), ctx) : null;
    const p = shellPreview(req, ctx, mode);
    // #1589: media plays only from this listener's own file route (path-scoped, like frame-src), at the address this page
    // was loaded from (a Host the host guard accepted); never where no chat is shown. M-3278 (decision 7933bf90): on the
    // public link too for an admin session — its own origin (the link's address); a guest or read-only session there keeps
    // downloads only.
    const link = gatewayRequestContext(req);
    const own = mode !== "full" ? null : !link
      ? dashboardOriginFor(typeof req.headers.host === "string" ? req.headers.host : undefined, isSecureRequest(req))
      : linkAdminPage(req, ctx, viewer) ? link.expectedOrigin : null;
    const mediaSrc = own ? `${own}/ui/file/` : "'none'";
    // A public-link page frames what its exposure's preview names (the quick-tunnel wildcard: its host is not known when
    // the page may load); every other page frames exactly the origin this load chose (#1723).
    // #4567: a local page frames the Test Room's /scene too (the public link does not run scenes in v1).
    const previewFrames = p && "frameSrc" in p ? p.frameSrc : p?.previewOrigin ? `${p.previewOrigin}/frame ${p.previewOrigin}/scene` : null;
    // M-3283: frame only the narrow file endpoint, never all of this origin. Recheck the actual session tier locally too.
    const fileViewer = own ? evaluateWebRequest(req as unknown as WebGateRequest, new URL(req.url ?? "/", "http://localhost"), ctx.webToken ?? null, ctx.webSessions, { touch: false }) : null;
    const fileFrame = own && fileViewer?.kind === "allow" && fileViewer.via === "session" && fileViewer.session.tier === "admin" ? `${own}/ui/reply-preview` : null;
    const frameSrc = [previewFrames, fileFrame].filter(Boolean).join(" ");
    const bodyTag = shellBodyTag(req, ctx, mode, viewer);
    // M-5444: the chat copy's key, for this sign-in's page only. A page with a key is never stored by the browser, whatever its route says.
    const copy = mode === "full" ? chatCopyMark(req, res, ctx) : "";
    if (copy) res.setHeader("Cache-Control", "private, no-store");
    const guest = mode === "full" && !!viewer?.guest;
    // M-5149: on a chat's page, its first read goes out before the styles and the modules.
    const route = shellRoute("GET", new URL(req.url ?? "/", "http://localhost").pathname);
    const chatPage = mode === "full" && !guest && route?.kind === "shell" && route.route.panel === "chat";
    const page = withAppIconLinks(html).replace('<html lang="en">', shellHtmlTag(ctx, mode, viewer)).replace("<body>", bodyTag.replace(/>$/, () => `${copy}>`));
    // M-3314: the shell's files under this version, and the modules this load will import preloaded at once.
    const preload = shellPreload(mode, guest, new URL(req.url ?? "/", "http://localhost").pathname, bodyTag.includes('data-chat-workspace="1"'));
    // Only while the files are still the ones <V> names: between an update's install and its restart the shell is the
    // plain one (no-store files, as before this change), never one that names <V> over files it does not describe.
    const shell = assetsUnchanged() ? versionShell(page, assetVersion(), preload, mode === "full" && !guest ? appModuleGraph() : undefined) : page;
    sendPanelHtml(res, chatPage ? withEarlyReads(withFirstPaint(shell)) : shell, 200, chatPage ? ownTimeHeader(req) : {},
      { ...(frameSrc ? { frameSrc } : {}), mediaSrc });
  } catch {
    json(res, 500, { error: "app.html not found" });
  }
}

/**
 * M-4350: a delete refused to keep the worktree's work — uncommitted changes, or the worktree open in a shell or editor:
 * a code the page words itself (Settings' apply list, the chat's dialog).
 */
export function uncommittedBody(err: UncommittedWorktreeError | WorktreeInUseError | AgentProcessRunningError):
  { error: "uncommitted_changes"; code: "uncommitted_changes"; changes: number | null }
  | { error: "worktree_in_use"; code: "worktree_in_use" } | { error: "agent_process_running"; code: "agent_process_running" } {
  if (err instanceof UncommittedWorktreeError) return { error: err.code, code: err.code, changes: err.changes };
  return err instanceof WorktreeInUseError ? { error: err.code, code: err.code } : { error: err.code, code: err.code };
}
