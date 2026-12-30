/** Pure P1 interfaces from docs/design/hub.md; no initialization or runtime authority. */
export type HubId = string;       // random UUID, canonical lowercase
export type FleetId = string;     // same; names never substitute for IDs
export type ExposureId = string;
export type GrantId = string;
export type RoomId = string;
export type MessageId = string;
export type Epoch = number;       // nonnegative safe integer; never rolls back
export type Millis = number;      // integer UTC epoch milliseconds
export type Sha256 = string;      // 64 lowercase hex characters
import type { PersonKey } from "./directory/index.js";
export type { PersonKey, DirectoryPerson, SignInResult, Eligibility, HubDirectory, HubDirectoryConfig } from "./directory/index.js";
export type PersonId = string;    // personKeyString(key), not a login/name
export interface HubFrame<T extends string, P> {
  v: 1; type: T; requestId: string; linkEpoch: Epoch; payload: P;
}
export interface HubFleetInfo { version: string; runsAsService: boolean; recommendations?: true; updatesAllowed?: boolean; ownerManage?: true }
export interface HubHello {
  supportedVersions: readonly number[];
  capabilities: readonly string[]; // P1: identity-v1, receipts-v1, reconcile-v1
  memberBootId: string;
}
/** Display only, never a pairing, navigation default or transport anchor. */
export type HubExternalLinks = readonly { origin: string; emailVerification: boolean }[];
export interface HubWelcome {
  externalAddresses?: HubExternalLinks;
  selectedVersion: 1; hubId: HubId; fleetId: FleetId;
  linkEpoch: Epoch; revocationVersion: Epoch;
  capabilities?: readonly string[]; // only when the hello offered welcome-caps-v1
  /** web-origin-v1 (M-2901): the Hub's issuer-signed current web address (web-origin.ts); only when both ends listed it. */
  webOrigin?: { v: 1; webOrigin: string; revision: Epoch; signature: string };
}
/** attachments-v1: a file carried with a question (Hub → member) or an answer (member → Hub). */
export interface HubAttachmentRef { id: string; name: string; size: number; mime: string; sha256: Sha256 }
export interface HubAttachmentChunk { id: string; offset: number; total: number; sha256: Sha256; data: string }
export interface HubExposureSnapshot {
  revision: Epoch; exposures: readonly HubFleetExposure[];
}
/** quota-band-v1: member-derived, coarse and ephemeral. Exact usage never crosses the link. */
export interface HubQuota {
  band: "available" | "near_limit" | "exhausted" | "unknown";
  resetsAt?: Millis; // exhausted only; nearest reset rounded to five minutes
}
export interface HubExposureQuota { exposureId: ExposureId; quota: HubQuota }
export interface HubQuestion {
  text: string; identity: HubAskerEnvelope;
  attachments?: readonly HubAttachmentRef[]; // attachments-v1 links only
  askerName?: string; // asker-name-v1 links only (M-3594): the Hub directory's display name; not part of any digest
  source?: import("./question-source.js").HubQuestionSource; // question-source-v2 links only, and always there (M-5945): signed with the identity
  repliedTo?: import("./direct-reply-model.js").HubDirectReply; // direct-reply-v1 links only (M-5925): the message this one replies to; not part of any digest
}
export type HubReceiptStage =
  | "queued" | "delivered" | "consumed" | "answered"
  | "rejected" | "cancelled" | "failed" | "uncertain";
export interface HubReceipt {
  messageId: MessageId; contentDigest: Sha256; stage: HubReceiptStage;
  sequence: Epoch; at: Millis; memberDeliveryId?: string;
  reasonCode?: string; // closed, bounded public error codes; no raw exceptions
}
export interface HubAnswer {
  reaction?: true; // direct-react-v1: text holds one canonical reaction
  messageId: MessageId; answerId: string; text: string; contentDigest: Sha256;
  releaseLease: HubAuthorizationLease; // binds this exact answer, not another answer in the room
  attachments?: readonly HubAttachmentRef[]; // attachments-v1 links only; bound through contentDigest
  buttons?: HubAnswerButtons; // buttons-v1 links only; all choices/settings bound through contentDigest
}
/** Group room delivery has its own durable per-agent ID; it is not a direct grant-backed question. */
export interface HubRoomContextRow { author: string; text: string; at: Millis; repliedTo?: true; fileCount?: number }
export interface HubRoomAsk { askerIdentity?: import('./room-asker-identity-model.js').HubRoomAskerIdentity; messageId: MessageId; roomId: RoomId; roomName: string; exposureId: ExposureId;
  asker: { name: string }; text: string; context: readonly HubRoomContextRow[]; attachments?: HubAttachmentRef[];
  repliedFiles?: import("./room-replied-files-model.js").HubRoomRepliedFiles;
  contextState?: import("./room-context-model.js").HubRoomContextState;brief?:import("./room-brief-model.js").RoomBrief }
export interface HubRoomAnswer { notAnswered?:import("./room-answer-status-model.js").RoomNotAnswered;messageId: MessageId; roomId: RoomId; exposureId: ExposureId; answerId: string; text: string;
  /** M-3127: room-answer-buttons-v1 links only; bound into the answer digest like its text. */
  buttons?: HubAnswerButtons; attachments?: HubAttachmentRef[]; mentionFeedback?: true }
export interface HubRoomAnswerAck { messageId: MessageId; answerId: string; mentionRefusals?: import("./room-mention-feedback-model.js").HubRoomMentionFeedback }
/** M-3127 (agent reactions, on room-answer-buttons-v1): the agent's reaction to the room question it was asked ("" takes it back). */
export interface HubRoomReact { messageId: MessageId; roomId: RoomId; exposureId: ExposureId; emoji: string; acknowledge?: true }
export interface HubRoomReactResult { messageId: MessageId; ok: boolean; acknowledged?: true; code?: "invalid" | "denied" | "not-found" | "archived" | "revoked" }
/** Proactive group-room messages are scoped by the authenticated link and its own published exposure. */
export type HubRoomPostRefusalCode = "invalid" | "denied" | "revoked" | "not-found" | "archived" | "ambiguous-room" | "rate-limited" | "conflict" | "unavailable" | "stale" | "backpressure";
export interface HubRoomListRequest { exposureId: ExposureId }
export type HubRoomListResult = { ok: true; exposureId: ExposureId; rooms: readonly { id: RoomId; name: string; kind?:"direct" }[]; truncated?: boolean }
  | { ok: false; exposureId: ExposureId; code: HubRoomPostRefusalCode; retryAt?: Millis };
export interface HubRoomPost { direct?:true; attachments?:HubAttachmentRef[]; exposureId: ExposureId; room: string; text: string; idempotencyKey: string; onBehalfOf?: { receiptId: string }; mentionFeedback?: true }
export type HubRoomMembersRequest = { exposureId: ExposureId; room: string;v2?:true } & import("./room-members-model.js").RoomMemberOptions;
export type HubRoomMembersResult = import("zod").z.infer<typeof import("./room-members-model.js").boundedRoomMembersSchema> | { ok: true; roomId: RoomId; members: readonly { id: string; kind: "person" | "agent" | "assistant" | "external"; name: string; presence: string; owner?: { name: string }; presenceReason?: string; presenceNote?: string }[] }
  | { ok: false; code: HubRoomPostRefusalCode; retryAt?: Millis;message?:string; rooms?: readonly { id: RoomId; name: string }[] };
export interface HubPeopleSearch { exposureId: ExposureId; q: string }
export type HubPeopleSearchResult = { ok: true; people: readonly { id: string; name: string; login: string }[]; truncated: boolean }
  | { ok: false; code: HubRoomPostRefusalCode; retryAt?: Millis };
export interface HubRoomPostAnswer { id: string; idempotencyKey: string; postId: MessageId; roomId: RoomId; exposureId: ExposureId;
  message: { id: MessageId; author: { name: string }; text: string; at: Millis }; receiptId?: string }
export interface HubRoomPostAnswerAck { id: string }
export type HubRoomPostResult = { ok: true; roomId: RoomId; messageId: MessageId; at: Millis; message?:string; mentionRefusals?: import("./room-mention-feedback-model.js").HubRoomMentionFeedback }
  | { ok: false; code: HubRoomPostRefusalCode; message?:string; retryAt?: Millis; rooms?: readonly { id: RoomId; name: string }[] };

export type HubAgentStateReason = "quota" | "auth" | "approval" | "update" | "operator" | "idle" | "capacity" | "error" | "stopped" | "crashed" | "stuck" | "unknown";
export interface HubAgentState { exposureId: ExposureId; state: "idle" | "working" | "paused"; reason?: HubAgentStateReason; note?: string }
export interface HubAnswerButtons {
  id: string; labels: readonly string[]; values?: readonly string[];
  poll?: import("../reply-polls.js").PollConfig;
}
export type HubPollBallot = import("../reply-polls.js").PollBallot & { setId: string; roomId: RoomId; messageId: MessageId };
export interface HubReconcile {
  afterReceiptSequence: Epoch;
  messages: readonly { messageId: MessageId; contentDigest: Sha256 }[];
}
export interface HubAuthorizationScope {
  messageId: MessageId; operationId: string; exposureRevision: Epoch;
}
export type HubAuthorizationRequest = HubAuthorizationScope & (
  | { phase: "admit" | "begin" }
  | { phase: "tool"; tool: { name: string; argumentsDigest: Sha256 } }
  | { phase: "release-answer"; answer: { answerId: string; contentDigest: Sha256 } }
);
export interface HubAuthorizationLease {
  decisionId: string; messageId: MessageId; operationId: string;
  phase: HubAuthorizationRequest["phase"]; operationDigest: Sha256;
  revocationVersion: Epoch; exposureRevision: Epoch; linkEpoch: Epoch;
  expiresAt: Millis; // at most five seconds; one exact operation, not a session grant
}
export interface HubReconcileReply {
  receipts: readonly HubReceipt[]; nextReceiptSequence: Epoch; more: boolean;
}
export type HubAuthorizationResult =
  | { ok: true; lease: HubAuthorizationLease }
  | { ok: false; reasonCode: string };
export interface HubProtocolError { code: string; retryable: boolean }
export type HubRevocationScope =
  | { kind: "person"; personId: PersonId }
  | { kind: "fleet"; fleetId: FleetId }
  | { kind: "exposure"; exposureId: ExposureId }
  | { kind: "grant"; grantId: GrantId };
export interface HubRevocation {
  revocationVersion: Epoch;
  scope: HubRevocationScope;
  reasonCode: string;
}

export type HubMemberFrame =
  | HubFrame<"secret.ready", { generation: string; now: number }>
  | HubFrame<"secret.result", import("./secret-transfer.js").SecretResult>
  | HubFrame<"sharing-policy.wait", import("./sharing-wait-model.js").HubSharingWait>
  | HubFrame<"question.close", import("./question-close-model.js").HubQuestionClose>
  | HubFrame<"agent.intro", import("./agent-intro-model.js").HubAgentIntro>
  | HubFrame<"agent.pictures", import("./agent-pictures-model.js").HubAgentPictures>
  | HubFrame<"agent.picture", import("./agent-pictures-model.js").HubAgentPictureChunk>
  | HubFrame<"agent.catalog", import("./agent-catalog-model.js").HubAgentCatalog>
  | HubFrame<"room.context-state", import("./room-context-model.js").HubRoomContextRequest>
  | HubFrame<"room.context-input", import("./room-context-model.js").HubRoomContextInput>
  | HubFrame<"room.list", HubRoomListRequest>
  | HubFrame<"room.post", HubRoomPost>
  | HubFrame<"room.history", import("./room-history-model.js").HubRoomHistory>
  | HubFrame<"room.members", HubRoomMembersRequest>
  | HubFrame<"people.search", HubPeopleSearch>
  | HubFrame<"room.post-answer-ack", HubRoomPostAnswerAck>
  | HubFrame<"room.answer", HubRoomAnswer>
  | HubFrame<"agent.state", HubAgentState>
  | HubFrame<"room.react", HubRoomReact>
  | HubFrame<"hello", HubHello>
  | HubFrame<"fleet.update-status", import("./fleet-update-model.js").FleetUpdateStatus>
  | HubFrame<"fleet.info", HubFleetInfo>
  | HubFrame<"fleet.recommendation-ack", import("./recommendation-model.js").HubRecommendationAck>
  | HubFrame<"member.leave", Record<string, never>>
  | HubFrame<"exposure.snapshot", HubExposureSnapshot>
  | HubFrame<"receipt", HubReceipt>
  | HubFrame<"answer", HubAnswer>
  | HubFrame<"reconcile", HubReconcile>
  | HubFrame<"authorize.request", HubAuthorizationRequest>
  | HubFrame<"error", HubProtocolError>
  | HubFrame<"attachment.get", { id: string; offset: number }>
  | HubFrame<"attachment.put", HubAttachmentChunk>
  | HubFrame<"exposure.quota", HubExposureQuota>
  | HubFrame<"pairing.notice-ack", { id: string }>
  | HubFrame<"pairing.notice-review-ack", { id: string }>
  | HubFrame<"relocate.ack", { revision: Epoch; digest: Sha256 }>
  | HubFrame<"owner.request", import("./owner-manage-model.js").HubOwnerRequest>;
export type HubPairingNotice = {
  id: string; fleetId: string; generation: number; label: string; at: number;  revoked: boolean;
} & ({ source: "group" | "manual"; codeId?: never } | { source: "code"; codeId: string });
export type HubPairingNoticeStatus = HubPairingNotice & { reviewed?: true };
/** #3429 option B: an issuer-signed member-address relocation (member-origin.ts). */
export interface HubRelocation { v: 1; from: string; to: string; spkiSha256: Sha256; revision: Epoch; signature: string }
export type HubServerFrame =
  | HubFrame<"secret.request", import("./secret-transfer.js").SecretPacket>
  | HubFrame<"secret.sync", import("./secret-authority.js").SecretSnapshot>
  | HubFrame<"question.close-result", import("./question-close-model.js").HubQuestionCloseResult>
  | HubFrame<"agent.intro-result", import("./agent-intro-model.js").HubAgentIntroResult>
  | HubFrame<"agent.pictures-result", import("./agent-pictures-model.js").HubAgentPicturesResult>
  | HubFrame<"agent.picture-result", import("./agent-pictures-model.js").HubAgentPictureResult>
  | HubFrame<"agent.catalog-refresh", Record<string, never>>
  | HubFrame<"room.context-state-result", import("./room-context-model.js").HubRoomContextResult>
  | HubFrame<"room.context-input-result", import("./room-context-model.js").HubRoomContextInputResult>
  | HubFrame<"room.list-result", HubRoomListResult>
  | HubFrame<"room.post-result", HubRoomPostResult>
  | HubFrame<"room.history-result", import("./room-history-model.js").HubRoomHistoryResult>
  | HubFrame<"room.members-result", HubRoomMembersResult>
  | HubFrame<"people.search-result", HubPeopleSearchResult>
  | HubFrame<"room.post-answer", HubRoomPostAnswer>
  | HubFrame<"room.ask", HubRoomAsk>
  | HubFrame<"room.answer-ack", HubRoomAnswerAck>
  | HubFrame<"room.react-result", HubRoomReactResult>
  | HubFrame<"welcome", HubWelcome>
  | HubFrame<"fleet.update", import("./fleet-update-model.js").FleetUpdateRequest>
  | HubFrame<"fleet.update-cancel", { id: string; version: string }>
  | HubFrame<"fleet.update-status-ack", import("./fleet-update-model.js").FleetUpdateStatusAck>
  | HubFrame<"fleet.recommendation", import("./recommendation-model.js").HubRecommendation>
  | HubFrame<"question", HubQuestion>
  | HubFrame<"receipt", HubReceipt> // acknowledgment of durably retained member evidence
  | HubFrame<"reconcile", HubReconcileReply>
  | HubFrame<"authorize.result", HubAuthorizationResult>
  | HubFrame<"error", HubProtocolError>
  | HubFrame<"attachment.chunk", HubAttachmentChunk>
  | HubFrame<"attachment.ack", { id: string; offset: number }>
  | HubFrame<"pairing.notice", HubPairingNotice & { source: "group" }>
  | HubFrame<"pairing.notice-v2", Exclude<HubPairingNotice, { source: "code" }>>
  | HubFrame<"pairing.notice-v3", HubPairingNotice>
  | HubFrame<"pairing.notice-reviewed", { id: string }>
  | HubFrame<"access.pending", { first: { id: string; since: number } | null }>
  | HubFrame<"room.unanswered", { agents: { exposureId: string; count: number; since: number }[] }>
  | HubFrame<"hub.restarting", { version: string; expectedBy: number }>
  | HubFrame<"question.withdraw", import("./question-withdraw-model.js").HubQuestionWithdraw>
  | HubFrame<"relocate", HubRelocation>
  | HubFrame<"owner.result", import("./owner-manage-model.js").HubOwnerResult>;
export interface HubServerTransport {
  start(): Promise<void>;
  send(fleetId: FleetId, frame: HubServerFrame): Promise<void>;
  close(): Promise<void>;
}

export interface HubMemberTransport {
  start(): Promise<void>;
  send(frame: HubMemberFrame): Promise<void>;
  authorize(request: HubAuthorizationRequest): Promise<HubAuthorizationLease>;
  close(): Promise<void>;
}
/** Exact local pairing selected by a confirmed disconnect, never a caller-selected remote Fleet ID. */
export interface HubMemberLeaveBinding { hubId: string; binding: string }

export interface HubAskerEnvelope {
  v: 1; issuer: HubId; issuerKeyId: string; messageId: MessageId;
  asker: PersonKey; owner: PersonKey;
  destinationFleetId: FleetId; exposureId: ExposureId; roomId: RoomId;
  grantId: GrantId; grantRevision: Epoch; exposureRevision: Epoch;
  revocationVersion: Epoch; contentDigest: Sha256;
  issuedAt: Millis; expiresAt: Millis; nonce: string;
  signature: string; // Ed25519 detached signature, unpadded base64url
}

export interface HubPerson {
  key: PersonKey; displayName: string; loginLabel: string;
  status: "active" | "disabled" | "unknown"; lastCheckedAt: Millis;
}
export interface HubFleet {
  id: FleetId; owner: PersonKey; displayName: string;
  generation: Epoch; status: "pending" | "online" | "offline" | "revoked" | "frozen";
  approvedAt?: Millis;
}
interface HubExposureCommon {
  id: ExposureId; owner: PersonKey; displayName: string;
  revision: Epoch; state: "published" | "withdrawn" | "frozen" | "paused";
  /** Hub browser projection only; member snapshots cannot set a Hub-owned pause or its epoch. */
  sharingEpoch?: Epoch;
}
export interface HubFleetExposure extends HubExposureCommon {
  kind?: "fleet";
  fleetId: FleetId;dataViewId:string;allowedTools:readonly string[];policyDigest:Sha256;
}
export interface HubPersonalExposure extends HubExposureCommon {
  kind:"personal";personalAgentId:string;
  /** Owner opted in; part of this immutable exposure revision. */
  answerOnly?:true;
  fleetId:null;dataViewId:null;allowedTools:readonly [];policyDigest:null;
}
export type HubExposure=HubFleetExposure|HubPersonalExposure;
export interface HubGrant {
  id: GrantId; revision: Epoch; owner: PersonKey; exposureId: ExposureId;
  exposureRevision: Epoch; approvedBy: PersonKey; approvedAt: Millis;
  subject: { kind: "person"; person: PersonKey } | { kind: "group"; group: PersonKey; includeNested?: boolean } | { kind: "team"; teamId: string };
  /** Presentation only; the immutable subject key, never this label, determines access. */
  subjectLabel?: string;
  permissions: readonly ("ask" | "read-own-room")[];
  startsAt: Millis; expiresAt: Millis; state: "active" | "revoked";
}
export interface HubRoom {
  id: RoomId; asker: PersonKey; exposureId: ExposureId; ownerAtCreation: PersonKey;
  grantId: GrantId; state: "active" | "held" | "closed";
}
export interface HubDeputy { // P2 schema sketch ONLY; no P1 writes/authorization
  id: string; person: PersonKey; roleId: string; scopeId: string;
  startsAt: Millis; expiresAt: Millis; appointedBy: PersonKey;
}
export interface HubAuditRecord {
  id: string; sequence: Epoch; at: Millis; requestId: string;
  // M-4301: a host change committed over the fixed link adds `via: "link"` and the link session's label (`who`).
  actor: { kind: "person"; person: PersonKey } | { kind: "local-host"; via?: "link"; who?: string } | { kind: "member"; fleetId: FleetId };
  action: string; result: "allowed" | "denied" | "held" | "completed";
  messageId?: MessageId; roomId?: RoomId; fleetId?: FleetId; exposureId?: ExposureId;
  ownerAtEvent?: PersonKey; grantId?: GrantId; grantRevision?: Epoch;
  policyVersion: Epoch; contentRef?: string; reasonCode?: string; codeId?: string;
}

export interface HubMode {
  serverEnabled(): boolean; memberEnabled(): boolean; epoch(): Epoch;
}
export type HubActor =
  | { kind: "directory"; person: PersonKey; sessionId: string }
  | { kind: "local-host"; sessionId: string; directoryBinding: PersonKey | null };
export interface HubRequestContext {
  readonly requestId: string;
  /** Verified company-person app grant, constructed by the Hub OAuth door, never from request JSON. */
  readonly application?: { readonly id: string; readonly name: string };
  /** M-5945: set only by the door that checks a browser's own Hub sign-in (HubSessions.context); absent means not proven. */
  readonly door?: "web-session";
  /** Synchronous session/lifetime fence for a permit immediately before its effect; never directory authority. */
  isCurrent?(): boolean;
  /** Exact synchronous identity/session fence, not a directory or permission proof. */
  isIdentityCurrent?(person: PersonKey, sessionId: string): boolean;
  current(): Promise<HubActor>; // authenticates again, checks mode/session/body continuation
  requirePerson(): Promise<PersonKey>; // directory eligibility as the Hub keeps it (M-4143); host repair is not an asker
  requireAdmin(): Promise<HubActor>; // current local host or explicit Hub admin assignment
}
export interface HubCatalog {
  publish(ctx: HubRequestContext, exposure: HubExposure): Promise<HubExposure>;
  withdraw(ctx: HubRequestContext, id: ExposureId, revision: Epoch): Promise<void>;
  grant(ctx: HubRequestContext, grant: HubGrant): Promise<HubGrant>;
  revokeGrant(ctx: HubRequestContext, id: GrantId, revision: Epoch): Promise<void>;
  visible(ctx: HubRequestContext): Promise<readonly HubExposure[]>;
}
export interface HubPolicy {
  authorize(request: HubAuthorizationRequest): Promise<HubAuthorizationLease>;
  revoke(ctx: HubRequestContext, scope: HubRevocation["scope"]): Promise<HubRevocation>;
}
export interface HubRooms {
  open(ctx: HubRequestContext, exposureId: ExposureId, grantId: GrantId): Promise<HubRoom>;
  ask(ctx: HubRequestContext, roomId: RoomId, idempotencyKey: string, text: string): Promise<HubReceipt>;
  read(ctx: HubRequestContext, roomId: RoomId, after: Epoch): Promise<readonly HubRoomEntry[]>;
}
export interface HubRoomEntry {
  messageId: MessageId; sequence: Epoch; receipt: HubReceipt;
  askedAt?: Millis; // #3226 B: when the question was asked
  question?: string; answer?: string; // projected only for the currently permitted audience
}
export interface HubMemberAdmission {
  admit(question: HubQuestion): Promise<HubReceipt>;
  reconcile(input: HubReconcile): Promise<readonly HubReceipt[]>;
  fence(revocation: HubRevocation): Promise<void>;
}

export interface HubExecutionPolicy {
  dataViewId: string; policyDigest: Sha256; allowedTools: readonly string[];
  readOnly: true; // P1 cannot widen this from Hub or prompt input
}
export interface HubRestrictedContext {
  id: string; messageId: MessageId; exposureId: ExposureId;
  owner: PersonKey; exposureRevision: Epoch; policy: HubExecutionPolicy;
}
export interface HubRestrictedExecution {
  prepare(question: HubQuestion, policy: HubExecutionPolicy): Promise<HubRestrictedContext>;
  begin(context: HubRestrictedContext, lease: HubAuthorizationLease): Promise<void>;
  invokeTool(context: HubRestrictedContext, name: string, args: unknown, lease: HubAuthorizationLease): Promise<unknown>;
  finish(context: HubRestrictedContext): Promise<HubAnswer>;
  hold(context: HubRestrictedContext, reasonCode: string): Promise<void>;
  proposeLocalAction(context: HubRestrictedContext, proposal: HubLocalProposal): Promise<void>;
}
export interface HubLocalProposal {
  id: string; action: string; argumentsDigest: Sha256; consequences: string;
}

export interface HubTx { readonly id: string } // opaque, issued only by the store
export interface HubUnitOfWork {
  atomic<T>(work: (tx: HubTx) => T, mode?: "deferred"): T; // synchronous DB changes only; no network awaits
}
export interface HubAuditContent {
  recordId: string; question?: string; answer?: string; audience: readonly PersonKey[];
  buttons?: HubAnswerButtons;
  pollBallot?: HubPollBallot;
}
export interface HubAuditSink {
  append(tx: HubTx, record: HubAuditRecord): void;
  read(ctx: HubRequestContext, scope: { exposureId?: ExposureId; after?: Epoch }): Promise<readonly HubAuditRecord[]>;
  readContent(ctx: HubRequestContext, recordId: string): Promise<HubAuditContent>;
}
export interface HubNotifications {
  owner(event: { messageId: MessageId; exposureId: ExposureId; code: "asked" | "answered" | "held" | "revoked" }): Promise<void>;
}
export type { HubInitPlan, HubInitializer, HubInitInspection, HubInitSecrets, HubInitConfirmation, HubInitResult,
  HubListen, HubIdentityProvider, HubIdentitySummary, HubCoexistence } from "./init/types.js";
