/**
 * AgEnD Hub P1, slice 3 (server side): what S5's server factory hands `createHubHttp` (docs/design/hub-composition.md §5
 * step 5, agreed with S5 on cid-hub-s3b-deps). Types only — importing this file creates no state.
 */
import type Database from "better-sqlite3";
import type { HubAskerEnvelope, HubAuditSink, HubDirectory, HubMode, HubServerTransport, HubTx, HubUnitOfWork, PersonKey } from "../types.js";
import type { HubPairingService } from "../pairing.js";
import type { HubTransportStore } from "../store.js";
import type { HubAnswerButtons } from "../types.js";
import type { HubPollBallot } from "../types.js";

/** The `hub` section the sealed manifest covers — frozen, validated, never re-read from a request. */
export interface HubHttpConfig {
  /** AD sign-in supports exact email/UPN aliases; show the matching hint only on capable shells. */
  readonly loginWithEmail?: boolean;
  readonly hubId: string;
  readonly name: string;
  readonly memberOrigin: string;
  readonly webOrigin: string;
  /** M-4300: other browser addresses accepted for pages and sign-in (hub.webAliases); links keep using webOrigin. */
  readonly webAliases?: readonly string[];
  /** M-5838: those of webAliases where a browser needs a device pass before the sign-in page. */
  readonly deviceGates?: readonly string[];
  /** M-5838: office names and proxies the owner listed. Never a gate there. */
  readonly webInternal?: readonly string[];
  readonly administrator: PersonKey;
}
/** S1's `signAsker` over `hub/keys/issuer-key.pem`; S3 never opens a key file. */
export interface HubIssuer {
  readonly keyId: string;
  signRoomAsker?(envelope: Omit<import("../room-asker-identity-model.js").HubRoomAskerIdentity,"signature">):import("../room-asker-identity-model.js").HubRoomAskerIdentity;
  /** M-5945: S1's `signQuestionSource`, same key. */
  signQuestionSource?(identity: HubAskerEnvelope, source: import("../question-source.js").HubQuestionSourceKind): import("../question-source.js").HubQuestionSource;
  sign(envelope: Omit<HubAskerEnvelope, "signature">): HubAskerEnvelope;
}
/** Encrypted question/answer payloads (S5, under content.key). One payload per record; S5 chooses the ref. */
export interface HubContentStore {
  put(tx: HubTx, payload: { question?: string; replyTo?: string; answer?: string; buttons?: HubAnswerButtons; pollBallot?: HubPollBallot }): string;
  /** Stores with audit-bound ciphertext seal app content to its immutable message instead of exposing an audit pointer. */
  bindMessage?(tx: HubTx, ref: string, messageId: string): void;
  removeContent?(tx: HubTx, refs: readonly string[]): void;
  removeMessage?(tx: HubTx, messageId: string, refs: readonly string[]): void;
  redactRoomContext?(tx: HubTx, ref: string, question: string): void;
  /** S3's own room projection only, after its audience check. Undefined: retention removed it (shown as expired). */
  get(ref: string): { question?: string; replyTo?: string; answer?: string; buttons?: HubAnswerButtons; pollBallot?: HubPollBallot } | undefined;
}
export interface HubHttpDeps {
  /** M-5838: an address without a gate was reached from a public network address while a gate is on. Once per address and mount. */
  internalAddressFromOutside?(origin: string): void;
  /** M-5864: counts a refused attempt by a stranger; absent when no recorder runs. */
  denied?: import("../audit/denials.js").HubDenied;
  /** M-5866: from where somebody signed in, for the audit record while it keeps addresses. */
  signedIn?(request: string, from: import("../audit/addresses.js").AuditAddressLookup): void;
  /** M-5866: the audit recorder is switched on; null when it couldn't start. Absent when it is off. */
  auditRecord?: { readonly recorder: import("../audit/recorder/index.js").HubAuditRecorder | null; /** Where an export is made; without it there are none. */ readonly home?: string };
  /** M-5856: standalone private file (0600) for rolling 24h external-address usage counts; omitted in memory-only tests. */
  externalUsageFile?: string;
  /** M-5856: an external address crossed a 1-hour spike threshold or the Hub-wide hourly external code cap hit. */
  externalAddressSpike?(spike: import("../device-gate/external-usage.js").ExternalSpike): void;
  /** The preview address is configured: where a shared page opens, and the key its stored copy is sealed with. */
  previewShares?: { origin: string; key: Buffer };
  /** Production supplies this only from the mounted, exclusive SQLite owner. */
  roomStreamAuthority?(): import("./stream-authority.js").RoomStreamAuthority | undefined;
  /** Mount-owned key material for encrypting SMTP credentials and authenticating unsubscribe links. */
  emailKey?: Buffer;
  /** Separate HMAC key for viewer-scoped grouping in the owner message list. */
  ownerConversationKey?: Buffer;
  contentRetentionDays?(): number;
  roleAdmin?: import("../roles/admin-types.js").RoleAdminControl;
  /** Mount-local personal execution adapter; absent leaves personal sources unusable. */
  personal?: import("../personal/types.js").HubPersonalPort;
  /** The immutable personal-mode installer advertised by the mounted Hub. */
  personalInstaller?(): import("../../runtime-install.js").RuntimeInstallerInfo;
  /** One Hub-owned coordinator supplies the owner model and turn adapter. Never set by a browser request. */
  personalAgents?(core: import("./core.js").HubCore): {
    owner: import("../personal/owner-host.js").HubPersonalOwnerHost;
    turns: import("../personal/turns.js").HubPersonalTurns;
  };
  versionRegistry?: import("../published-version.js").PublishedVersionLookup;
  /** One mount-local Team service supplies routes, live permission reads and snapshot pickers. */
  teams?(core: import("./core.js").HubCore): import("../teams/types.js").HubTeams;
  /** Server-owned diagnostics; protocol responses never disclose internal causes. */
  log?(level: "info" | "warn", message: string, meta?: Record<string, unknown>): void;
  /** C supplies consent/expiry storage; R supplies current room effects on the same Core/DB. */
  roomInvitations?(core: import("./core.js").HubCore, host: import("../invitations.js").RoomInvitationHost): import("../invitations.js").HubRoomInvitations;
  /** M-3341 A1 foundation; production registration waits for the owner's A2 response UI. */
  roomAgentRequests?(core: import("./core.js").HubCore, host: import("../invitations.js").RoomInvitationHost): import("../room-agent-requests.js").HubRoomAgentRequests;
  roomTeams?: import("../teams/types.js").HubTeamReader;
  /** C-owned Team list projection; suggestions confer no creation/membership authority. */
  roomTeamCandidates?(db: Database.Database, prefix: string, viewer: import("../types.js").PersonId | null): readonly { id: string; name: string; people: number }[];
  /** M-3533 R1: offer the room office (room-office-v1); absent until the room page draws it (R1-page). */
  roomOffice?: boolean;
  /** Track A's optional host adapter; absent means the room assistant is disabled. */
  roomAssistant?: import("../rooms/types.js").RoomAssistantPort;
  /** Track A owns settings validation and physical worker drain. */
  assistantAdmin?: import("../assistant/admin-types.js").RoomAssistantAdmin;
  directorySettings?: () => Promise<import("../settings-directory-control.js").HubDirectorySettingsControl>;
  uow: HubUnitOfWork;
  audit: HubAuditSink;
  directory: HubDirectory;
  /** One physical admission owner shared with policy, management and mount reads. */
  directoryReads?: import("../directory/admission.js").HubDirectoryReads;
  pairing: HubPairingService;
  companyJoin?: import("../join/service.js").HubCompanyJoin;
  /** Server-owned group permits; absent only in legacy injected compositions. */
  groups?: import("../group-policy/authorization.js").HubGroupAuthorization;
  management?: Pick<import("../roles/authority.js").HubManagementAuthority, "require">;
  roomCreation?: Pick<import("../roles/authority.js").HubManagementAuthority, "requireRoomCreation">;
  /**
   * #3298 S-89: Administration → Group permissions and the signed-in welcome. Composed only with S-88's complete control; absent,
   * the routes answer 404 and the session carries no "group-policy-v1" mark (the pages show nothing of it).
   */
  groupHttp?: import("../group-policy/admin-api.js").GroupHttpDeps;
  /** Owner-grant suggestions and membership share the existing physical group-read admission. */
  grantDirectory?: {
    policy(): import("../group-policy/store.js").HubGroupPolicyStore;
    binding(): import("../group-policy/store.js").HubGroupPolicyBinding;
  };
  /** S-90: durable credential-transaction outbox, independent of a group's current operational allowance. */
  pairingNotices?: import("../pairing-notices.js").HubPairingNotices;
  /** Original security-notice recipients; independent of operational group or administrator permissions. */
  memberAddressNotices?: import("../settings-member-address-notices.js").HubMemberAddressNotices;
  directoryNotices?: Pick<import("../settings-directory-notices.js").HubDirectoryNotices, "forSession" | "acknowledgeSession">;
  /** M-3975: the people-search index. Admin-only status, switch and refresh; searches go through the directory. */
  peopleIndex?: import("../directory/people-index.js").HubPeopleIndex;
  store: HubTransportStore;
  /** Reconnect member links only after a committed authorization-version change. Absent: no resumable sharing. */
  refreshAuthorization?(): void;
  config: HubHttpConfig;
  /** M-2682: Administration → This Hub — what it is (read-only) and, with the host's writer, its rename. Absent: 404. */
  hubSettings?: Readonly<Omit<import("../settings-api.js").HubSettingsHttpDeps, "name">>;
  /** M-3887: the host process's own update card ("AgEnD on this Hub"). Absent: 404, and the feature isn't offered. */
  selfUpdate?: import("../self-update-api.js").HubSelfUpdateHost;
  previewForHost?: ReturnType<typeof import("../preview.js").hubPreviewSelector>;
  preview?: Readonly<import("../preview.js").HubPreviewView>;
  issuer: HubIssuer;
  /** Re-read on every use: null before HubServer exists and after fence/close — then work is unavailable, never queued. */
  transport(): Pick<HubServerTransport, "send"> | null;
  content: HubContentStore;
  /** attachments-v1 files (absent: this Hub stores none, and offers no upload). */
  attachments?: import("../attachments/store.js").HubAttachmentStore;
  /** The server's mode (S5): `serverEnabled()` false once fenced — every request and continuation refuses from then on. */
  current(): HubMode;
  now?: () => number;
  /** Monotonic milliseconds for in-memory sign-in windows, independent of session timestamps. */
  signInClock?: () => number;
  /** Private listener resource ownership; carries no session or directory authority. */
  directoryResponse?: import("../compose/server.js").HubHttpDeps["directoryResponse"];
}
/**
 * S5's `hubTxDatabase(tx)` (db.ts): the DB behind a tx, valid only while that tx's `atomic` callback runs. Passed in
 * until S5's db.ts lands, then imported by compose.ts.
 */
export type HubTxDatabase = (tx: HubTx) => Database.Database;
