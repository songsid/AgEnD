import { installOwnedFacts } from "../owned-facts.js";
import { HUB_ROOM_FILE_COUNT_CAPABILITY } from "../room-file-count-model.js";
import { HUB_ROOM_REPLIED_FILES_CAPABILITY } from "../room-replied-files-model.js";
import { HUB_ROOM_POST_FILES_CAPABILITY } from "../room-post-files-model.js";
import { HUB_QUESTION_WITHDRAW_CAPABILITY } from "../question-withdraw-model.js";
import { WebSocketServer } from "ws";
import { HubWebAliasError } from "../web-aliases.js";
import { hubWebAddressesOf, type HubWebAddresses } from "../web-addresses.js";
import { hubDevices } from "../device-gate/devices.js";
import { RUNTIME_CONNECT_PATH, RUNTIME_ENROLL_HELLO_PATH, RUNTIME_ENROLL_PATH, RUNTIME_ROTATE_PATH, PERSONAL_AGENT_RETIRED, PERSONAL_AGENT_RETIRED_MESSAGE } from "../../runtime-protocol.js";
import { freezeRetiredPersonalExposures } from "../personal/retirement.js";
import { HUB_SHARING_WAIT_CAPABILITY } from "../sharing-wait-model.js";
import { clearHubReadStatements } from "../read-statement.js";
import {HUB_ROOM_HISTORY_CAPABILITY} from "../room-history-model.js";
import { HUB_ROOM_REACT_ACK_CAPABILITY } from "../room-react-ack-model.js";
import { HUB_QUESTION_CLOSE_CAPABILITY } from "../question-close-model.js";
import { HUB_NO_REPLY_RECEIPT_CAPABILITY } from "../receipt-reason.js";
import {signRoomAsker} from "../room-asker-identity.js";
import {HUB_ROOM_ASKER_IDENTITY_CAPABILITY} from "../room-asker-identity-model.js";
import { HUB_DIRECT_POST_CAPABILITY } from "../direct-posts-model.js";
import {HUB_ROOM_ANSWER_STATUS_CAPABILITY,HUB_ROOM_CANNOT_ANSWER_CAPABILITY} from "../room-answer-status-model.js";
import {HUB_ROOM_MEMBERS_CAPABILITY} from "../room-members-model.js";
import {HUB_ROOM_BRIEF_CAPABILITY} from "../room-brief-model.js";
import {HUB_AGENT_INTRO_CAPABILITY} from "../agent-intro-model.js";
import { HUB_AGENT_CHARACTERS_CAPABILITY, HUB_AGENT_PICTURES_CAPABILITY } from "../agent-pictures-model.js";
import { clearStaleAgentCatalogs } from "../agent-catalog.js";
import {HUB_PERSONAL_AGENTS_MIGRATION} from "../personal/schema.js";
import { HUB_ROOM_MENTION_FEEDBACK_CAPABILITY } from "../room-mention-feedback-model.js";
import {hubRoleMigrationsForState} from "../roles/migrations.js";
import {createHubRoleCutover} from "../roles/cutover.js";
import {createHubRoleWriter} from "../roles/writer.js";
import {createHubRoleResourceEffects} from "../roles/resource-effects.js";
import {createHubRoleExpiryEffects} from "../roles/expiry-effects.js";
import {createHubRoleExpirySettlement} from "../roles/expiry.js";
import {scheduleHubRoleExpiry} from "../roles/expiry-schedule.js";
import {createHubRoleAdminControl} from "../roles/admin-control.js";
import {createHubRoleAllowedListControl} from "../roles/allowed-list-control.js";
import {parseRolePolicy} from "../roles/model.js";
import {readHubOperationalPolicy} from "../group-policy/store.js";
import { HUB_ROOM_CONTEXT_CAPABILITY } from "../room-context-model.js";
import { HUB_RECOMMENDATION_CAPABILITY } from "../recommendation-model.js";
import { HUB_FLEET_INFO_CAPABILITY } from "../fleet-info.js";
import { HUB_WEB_INIT_AUDIT_MIGRATION, importHubWebInitAudit } from "../init/web-audit-import.js";
/**
 * S5b server factory (S-51; docs/design/hub-composition.md §5 "Server"). Called by S1's HubMount only after the sealed
 * manifest verified. Builds, in order: the private DB and its migrations, the Hub-instance binding, floors and content
 * key (first creation only), audit + unit of work, S1's transport store and pairing, S2's directory, S3's HTTP entry,
 * S1's member listener and the Hub web listener. Either the whole service comes back or nothing stays open.
 */
import { createHmac, createPrivateKey, randomBytes, randomUUID } from "node:crypto";
import { createServer as createHttpsServer, type Server } from "node:https";
import { createSecureServer as createHttp2SecureServer, type Http2SecureServer, type ServerHttp2Session } from "node:http2";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type Database from "better-sqlite3";
import { createHubAudit, HUB_AUDIT_MIGRATION, type HubAuditStore, type HubContentStore } from "../audit/index.js";
import { HUB_AUDIT_PENDING_MIGRATION, purgeHubPendingEvents } from "../audit/pending.js";
import { onHubAuditGap } from "../audit/removals.js";
import { sweepAuditAddresses, type HubAuditAddressesControl } from "../audit/addresses.js";
import { startHubAuditRecorder } from "../audit/recorder/index.js";
import { sweepAuditExports } from "../audit/export.js";
import {
  applyHubMigrations,
  bindHubInstance,
  createHubUnitOfWork,
  HUB_INSTANCE_MIGRATION,
  HubStateError,
  inspectStateSet,
  openHubDatabase,
  reclaimFreePages,
  type HubHoldCode,
  type HubMigration,
} from "../db.js";
import { resolveDirectoryConfig, type HubDirectory, type HubDirectoryConfig } from "../directory/index.js";
import type { Eligibility } from "../directory/types.js";
import type { PolicyGroupFacts } from "../directory/groups.js";
import { groupPolicyMigration, createHubGroupPolicyStore, inspectHubGroupPolicyBinding, type HubGroupPolicyStore } from "../group-policy/store.js";
import { HUB_GROUP_RESOURCES_MIGRATION } from "../group-policy/resources.js";
import { createHubGroupAuthorization, type HubGroupAuthorization } from "../group-policy/authorization.js";
import { HUB_ENROLMENT_CODE_MIGRATION } from "../enrolment-code.js";
import { createHubRoomInvitations, HUB_ROOM_INVITATIONS_MIGRATION } from "../invitations.js";
import { createHubRoomAgentRequests, HUB_ROOM_AGENT_REQUESTS_MIGRATION } from "../room-agent-requests.js";
import { createHubTeams, HUB_TEAM_MANAGEMENT_MIGRATION, HUB_TEAMS_MIGRATION, HUB_TEAM_GRANTS_MIGRATION } from "../teams/index.js";
import { HubPairingNotices, HUB_PAIRING_NOTICES_MIGRATION } from "../pairing-notices.js";
import { createHubGroupAdminControl } from "../group-policy/admin-control.js";
import { createHubGroupAdminInventory } from "../group-policy/admin-inventory.js";
import { hubAllowedListUsesTeam } from "../group-policy/team-subjects.js";
import { createHubGroupWelcome } from "../group-policy/welcome.js";
import { signAsker, signQuestionSource, canonicalArguments, sha256, personKeyString } from "../identity.js";
import { causeOf, createLogLimiter, targetPreview } from "../log-lines.js";
import { scheduleEligibilityRefresh } from "../eligibility-refresh.js";
import { signHubWebOrigin } from "../web-origin.js";
import { signHubRelocation } from "../member-origin.js";
import { HUB_PAIRING_NOTICE_REVIEW_CAPABILITY, HUB_ACCESS_NOTICE_CAPABILITY, HUB_RESTART_NOTICE_CAPABILITY, HUB_ASKER_NAME_CAPABILITY, HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY, HUB_ROOM_POST_CAPABILITY, HUB_FLEET_UPDATE_CAPABILITY } from "../protocol.js";
import { BIND_SECRET_REL, bindSecretPath } from "../init/layout.js";
import type { HubMountedService } from "../mount.js";
import { HubPairingService } from "../pairing.js";
import { ensurePrivateDirectory, readPrivateFile } from "../private-files.js";
import { HubServer, type HubLinkContext, type HubOwnerOutcome } from "../server.js";
import { HUB_OWNER_MANAGE_CAPABILITY, type HubOwnerRequest, type HubOwnerResult } from "../owner-manage-model.js";
import { HUB_TRANSPORT_MIGRATION, HubTransportStore } from "../store.js";
import { readHubMemberTls, readHubIdentity } from "../tls.js";
import type { HubMemberFrame, HubMode, HubPerson, HubServerFrame, HubServerTransport, HubUnitOfWork, PersonKey } from "../types.js";
import { HubFileVersionFloor } from "../version-floor.js";
import { takeHubServingOwnerLease } from "../owner-lease.js";
import { hubMigrationsWithOwner, markHubOwnerProtocol, supportsNativeHubOwnership } from "../owner-protocol.js";
import { createRoomStreamAuthority, installRoomStreamTriggers, sqliteRoomStreamVersion, type RoomStreamAuthority } from "../http/stream-authority.js";
import { readCurrent as readUpdateAttempt } from "../../update-journal.js";
import { HUB_NAME_RULE, type HubSettingsWriter } from "../settings-commit.js";
import { browserCertificateMigration, createHubBrowserCertificateControl, type HubBrowserCertificateControl } from "../browser-certificate.js";
import { createHubRetentionControl, retentionMigration, type HubRetentionControl } from "../retention.js";
import { createHubPreviewHandler, hubPreviewSettings, hubPreviewView, hubPreviewSelector, type HubPreviewSettings, type HubPreviewView } from "../preview.js";
import { HUB_ATTACHMENTS_MIGRATION, HubAttachmentStore } from "../attachments/store.js";
import { HUB_COMPANY_JOIN_MIGRATION } from "../join/store.js";
import { signCompanyInvitation } from "../join/invitation.js";
import { signCompanyDescriptor } from "../join/descriptor.js";
import { HubCompanyJoin } from "../join/service.js";
import { createHubDirectorySettingsDecision, HUB_DIRECTORY_SETTINGS_MIGRATION } from "../settings-directory-decision.js";
import { HUB_DIRECTORY_RECOVERY_MIGRATION } from "../settings-directory-recovery-intent.js";
import { createHubWebAddressDecision, HUB_WEB_ADDRESS_MIGRATION, type HubWebAddressDecision } from "../settings-web-address-decision.js";
import { createHubMemberAddressNotices } from "../settings-member-address-notices.js";
import { createHubMemberAddressDecision, HUB_MEMBER_ADDRESS_MIGRATION, HUB_MEMBER_RELOCATION_MIGRATION, type HubMemberAddressDecision } from "../settings-member-address-decision.js";
import { createHubDirectoryNotices, HUB_DIRECTORY_HOST_NOTICE_SINK, type HubDirectoryNotices } from "../settings-directory-notices.js";
import { createHubDirectoryMountBarrier } from "../settings-directory-mount.js";
import type { HubMountedDirectory, HubDirectoryBrowserSessions } from "../settings-directory-runtime.js";
import { collectPolicyDirectoryGroups, createHubManagementPolicyReader, parseCanonicalPolicy } from "../roles/read.js";
import { createHubManagementAuthority } from "../roles/authority.js";
import { createHubRoleAuthorizationClock } from "../roles/clock.js";
import { createHubRoleClockFence, hubClockBehindLog } from "../roles/clock-step.js";
import type { HubDirectoryResponse, HubDirectoryResponseListener, HubDirectoryResponseOwner } from "../directory-response-owner.js";
import { createHubDirectoryAdmission } from "../directory/admission.js";
import { createHubPeopleIndex, withHubPeopleIndex, HUB_PEOPLE_INDEX_TICK_MS, type HubPeopleIndexScope } from "../directory/people-index.js";

import { SERVER_SET, createKeyFile, readKeyFile } from "./storage.js";
export { SERVER_SET } from "./storage.js";

/** What S3b's createHubHttp receives (agreed in cid-hub-s3b-deps). */
export interface HubHttpDeps {
  internalAddressFromOutside?: import("../http/deps.js").HubHttpDeps["internalAddressFromOutside"];
  externalUsageFile?: string;
  denied?: import("../http/deps.js").HubHttpDeps["denied"];
  externalAddressSpike?: import("../http/deps.js").HubHttpDeps["externalAddressSpike"];
  roomStreamAuthority?: import("../http/deps.js").HubHttpDeps["roomStreamAuthority"];
  previewShares?: import("../http/deps.js").HubHttpDeps["previewShares"];
  emailKey?: Buffer;
  ownerConversationKey?: import("../http/deps.js").HubHttpDeps["ownerConversationKey"];
  contentRetentionDays?(): number;
  roleAdmin?:import("../roles/admin-types.js").RoleAdminControl;
  teams?: import("../http/deps.js").HubHttpDeps["teams"];
  personalAgents?: import("../http/deps.js").HubHttpDeps["personalAgents"];
  personalInstaller?: import("../http/deps.js").HubHttpDeps["personalInstaller"];
  log?: import("../http/deps.js").HubHttpDeps["log"];
  roomInvitations?: import("../http/deps.js").HubHttpDeps["roomInvitations"];
  roomAgentRequests?: import("../http/deps.js").HubHttpDeps["roomAgentRequests"];
  roomAssistant?: import("../assistant/types.js").RoomAssistant;
  /** M-3533 R1: offer rooms' offices (room-office-v1). */
  roomOffice?: boolean;
  assistantAdmin?: import("../assistant/admin-types.js").RoomAssistantAdmin;
  /** Host-lifetime control; acquired only after the request proves configured-admin authority. */
  directorySettings?: () => Promise<import("../settings-directory-control.js").HubDirectorySettingsControl>;
  uow: HubUnitOfWork;
  audit: HubAuditStore;
  content: HubContentStore;
  /** attachments-v1 files under the content key (absent: the Hub offers no upload). */
  attachments?: HubAttachmentStore;
  directory: HubDirectory;
  directoryReads?: import("../directory/admission.js").HubDirectoryReads;
  pairing: HubPairingService;
  companyJoin?: HubCompanyJoin;
  groups?: HubGroupAuthorization;
  management?: Pick<import("../roles/authority.js").HubManagementAuthority, "require">;
  roomCreation?: import("../http/deps.js").HubHttpDeps["roomCreation"];
  groupHttp?: import("../group-policy/admin-api.js").GroupHttpDeps;
  grantDirectory?: import("../http/deps.js").HubHttpDeps["grantDirectory"];
  pairingNotices?: HubPairingNotices;
  memberAddressNotices?: import("../settings-member-address-notices.js").HubMemberAddressNotices;
  directoryNotices?: Pick<HubDirectoryNotices, "forSession" | "acknowledgeSession">;
  /** M-3975: the people-search index (admin switch, status, refresh). */
  peopleIndex?: import("../directory/people-index.js").HubPeopleIndex;
  store: HubTransportStore;
  /** Reconnect links after the sharing writer commits its authorization version. */
  refreshAuthorization?(): void;
  current(): HubMode;
  now?: () => number;
  /** Private physical response ownership only; the directory route must independently prove the actor and operation. */
  directoryResponse?: { capture(req: IncomingMessage, res: ServerResponse, current: () => boolean): HubDirectoryResponse };
  preview?: Readonly<HubPreviewView>;
  previewForHost?: ReturnType<typeof hubPreviewSelector>;
  config: Readonly<{ hubId: string; name: string; memberOrigin: string; webOrigin: string; webAliases?: readonly string[]; webInternal?: readonly string[]; deviceGates?: readonly string[]; administrator: PersonKey; loginWithEmail?: boolean }>;
  /** M-2682: Hub Administration → This Hub — what it is (read-only) and, with the host's writer, its rename. */
  hubSettings?: Readonly<{ info: Readonly<{ hubId: string; memberSpkiSha256: string; issuerKeyId: string; version: string | null; coexistence?: string | null }>; writer?: HubSettingsWriter }>;
  selfUpdate?: import("../self-update-api.js").HubSelfUpdateHost;
  issuer: import("../http/deps.js").HubIssuer;
  /** null before the member listener runs and after fence/close: S3 answers "unavailable", never queues. */
  transport(): Pick<HubServerTransport, "send"> | null;
}

export interface HubHttp {
  /** M-5838: asked first, for every web request and upgrade. A Hub with a device gate on doesn't start without it. */
  readonly deviceGate?: Pick<import("../device-gate/gate.js").HubDeviceGate, "handle" | "admits" | "emailReady" | "externalUsageReport">;
  upgradeAgents?(req: IncomingMessage,socket:import("node:stream").Duplex,head:Buffer):Promise<void>;
  fenceAgents?():void;
  /** Serve a request under /hub/v1/*; false if the path is not S3's. */
  handle(req: IncomingMessage, res: ServerResponse): boolean;
  receive(frame: Exclude<HubMemberFrame, { type: "hello" }>, link: HubLinkContext): Promise<HubServerFrame | void>;
  close(): Promise<void>;
  retainedContentRefs?(): readonly string[];
  memberClosed?(fleetId: string): void;
  memberConnected?(link: HubLinkContext): void;
  memberReady?(link: HubLinkContext): void;
  readonly roomAskerIdentityV1?: true;
  /** M-4183 S-317: owner-manage-v1 (absent on an older entry: the Hub then never offers it). */
  owner?(request: HubOwnerRequest, link: HubLinkContext): Promise<HubOwnerOutcome>;
  readonly ownerManageV1?: true;
  /** #3298 S-89: what the Hub offers its pages ("group-policy-v1" with group permissions composed). Absent on an older entry. */
  readonly features?: readonly string[];
  /** Private adapter only; no token/ref lookup HTTP route or browser capability. */
  readonly directorySessions?: HubDirectoryBrowserSessions;
  /** M-4143: one tick of the background directory refresh. Absent on an older entry (it then reads the directory per request). */
  refreshEligibility?(): Promise<number>;
  /** M-4143: a definitive "not eligible" a management or group check got from the directory. Never throws. */
  recordIneligible?(person: PersonKey): void;
  keptEligibility?(person: PersonKey): Promise<Eligibility>;
  keptGroups?(person: PersonKey, nestedIds?: readonly string[]): Promise<PolicyGroupFacts>;
  /** #5914: the shared preview links, for the preview address that opens them. */
  readonly previewShares?: import("../preview-shares.js").HubPreviewShares;
}

export interface HubHttpEntry {
  /** This compiled entry owns the role settings routes and display projection. Older injected entries stay legacy. */
  readonly roleSettingsV1?:true;
  createHubHttp(deps: HubHttpDeps): HubHttp;
  migrations: readonly HubMigration[];
}

export interface HubServerComponents {
  /** S3b's entry (src/hub/http/compose.ts), imported lazily. Missing: hub-incomplete, before any I/O. */
  http?: () => Promise<HubHttpEntry>;
}

export interface HubServerFactoryOptions {
  roomAssistant?: () => import("../assistant/admin-types.js").ManagedRoomAssistant;
  directorySettings?: () => Promise<import("../settings-directory-control.js").HubDirectorySettingsControl>;
  home: string;
  components: HubServerComponents;
  createDirectory: (config: HubDirectoryConfig, secrets: { bindPassword: string }) => HubDirectory;
  /** The specific reason, reported before the factory throws (HubMount itself only knows service-unavailable). */
  report(code: HubHoldCode, detail: string): void;
  log(level: "info" | "warn", message: string, meta?: Record<string, unknown>): void;
  now?: () => number;
  /** Retention job interval; daily by default. */
  retentionEveryMs?: number;
  /** M-5135: the first retention run after the Hub starts serving; 5 minutes by default (a restart no longer skips it). */
  retentionFirstMs?: number;
  /** Host Settings only; the disposer removes this exact generation's control. */
  retentionReady?(control: HubRetentionControl): () => void;
  /** M-5866: the switch for full addresses, only of a Hub with a recorder. Host Settings only, like retention. */
  auditAddressesReady?(control: HubAuditAddressesControl): () => void;
  /** #3298 S-89: this Hub offers group permissions (its HTTP has "group-policy-v1"); the returned function withdraws it. */
  groupPermissionsReady?(): () => void;
  browserCertificateReady?(control: HubBrowserCertificateControl): () => void;
  /** M-2682: the host's one writer for sealed settings (settings-commit.ts); absent: Hub Administration can't rename. */
  settingsWriter?: HubSettingsWriter;
  /** M-3887: the host process's own update card, answered from Hub Administration. Absent: the routes are 404. */
  selfUpdate?: import("../self-update-api.js").HubSelfUpdateHost;
  /** Private owning-generation publication; its disposer withdraws this exact instance. */
  directoryReady?(directory: HubMountedDirectory): () => void;
  /** Physical participant remains owned until this exact database generation is closed. */
  webAddressReady?(decision: HubWebAddressDecision): () => void;
  memberAddressReady?(decision: HubMemberAddressDecision): () => void;
  /** M-5838: the running Hub's device gate, for the host's Settings; the disposer withdraws it. */
  deviceGateReady?(gate: { emailReady(): boolean; externalUsageReport?(): import("../device-gate/external-usage.js").ExternalUsageReport }): () => void;
  /** M-5838: an address without a gate was reached from a public network address. */
  internalAddressFromOutside?(origin: string): void;
  /** M-5856: an external address crossed a 1h spike threshold or the Hub-wide external email cap hit. */
  externalAddressSpike?(spike: import("../device-gate/external-usage.js").ExternalSpike): void;
  /** Runtime-owned across server generations; absent on older/custom factories. */
  directoryResponses?: HubDirectoryResponseOwner;
  /** M-5864: hand the audit's events to a recorder with a database of its own. Off unless asked for, until M-5867 has measured it. */
  auditRecorder?: boolean;
  /** This AgEnD's version, shown on Hub Administration → This Hub. */
  version?: string | null;
}

interface ServerSettings {
  hubId: string;
  name: string;
  webOrigin: string;
  /** M-4300, M-5838: the Hub's other browser addresses. */
  webAddresses: HubWebAddresses;
  memberOrigin: string;
  memberListen: { host: string; port: number };
  webListen: { host: string; port: number };
  webTls: { certificateFile: string; keyFile: string };
  preview: HubPreviewSettings | null;
  directory: HubDirectoryConfig & { bindPasswordRef: string };
  administrator: PersonKey;
  retention: { contentDays: number; eventDays: number };
  /** M-2901: the sealed hub.webAddress.revision (#3428), 0 for a Hub whose web address never changed. */
  webAddressRevision: number;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const listen = (v: unknown, label: string) => {
  const o = obj(v);
  if (typeof o.host !== "string" || !o.host || !Number.isInteger(o.port) || (o.port as number) < 0 || (o.port as number) > 65535) {
    throw new HubStateError("hub-unsealed", `hub.${label} is not a listener address`);
  }
  return { host: o.host, port: o.port as number };
};

/** The mount's parse of the hub.* block (exported for its tests). */
export function settingsOf(cfg: Record<string, unknown>): ServerSettings {
  const tls = obj(cfg.webTls);
  const admin = obj(cfg.administrator);
  const retention = obj(cfg.retention);
  const directory = obj(cfg.directory);
  for (const k of ["hubId", "webOrigin", "memberOrigin"]) {
    if (typeof cfg[k] !== "string" || !cfg[k]) throw new HubStateError("hub-unsealed", `hub.${k} is missing`);
  }
  // M-2682: a cleared Hub name is the key absent (the plain brand); a present one is a non-blank string (settings-commit.ts).
  if (cfg.name !== undefined && (typeof cfg.name !== "string" || !HUB_NAME_RULE.test(cfg.name) || cfg.name !== cfg.name.trim())) throw new HubStateError("hub-unsealed", "hub.name is invalid");
  if (typeof tls.certificateFile !== "string" || typeof tls.keyFile !== "string") throw new HubStateError("hub-unsealed", "hub.webTls is missing");
  if (typeof admin.realm !== "string" || typeof admin.objectId !== "string") throw new HubStateError("hub-unsealed", "hub.administrator is missing");
  if (!Number.isSafeInteger(retention.contentDays) || !Number.isSafeInteger(retention.eventDays)) throw new HubStateError("hub-unsealed", "hub.retention is missing");
  if (typeof directory.bindPasswordRef !== "string") throw new HubStateError("hub-unsealed", "hub.directory.bindPasswordRef is missing");
  const webListen = listen(cfg.webListen, "webListen"), memberListen = listen(cfg.memberListen, "memberListen");
  const preview = hubPreviewSettings({ web: cfg.web, webOrigin: cfg.webOrigin as string, memberOrigin: cfg.memberOrigin as string, webListen, memberListen });
  let webAddresses: HubWebAddresses;
  try { webAddresses = hubWebAddressesOf(cfg); }
  catch (err) { throw new HubStateError("hub-unsealed", err instanceof HubWebAliasError ? err.message : "hub.webAliases is invalid"); }
  return {
    hubId: cfg.hubId as string,
    name: typeof cfg.name === "string" ? cfg.name : "",   // "" = no name: the plain brand
    webOrigin: cfg.webOrigin as string,
    webAddresses,
    memberOrigin: cfg.memberOrigin as string,
    memberListen,
    webListen,
    preview,
    webTls: { certificateFile: tls.certificateFile, keyFile: tls.keyFile },
    directory: directory as unknown as ServerSettings["directory"],
    administrator: { realm: admin.realm, objectId: admin.objectId },
    retention: { contentDays: retention.contentDays as number, eventDays: retention.eventDays as number },
    webAddressRevision: Number.isSafeInteger(obj(cfg.webAddress).revision) && (obj(cfg.webAddress).revision as number) > 0 ? obj(cfg.webAddress).revision as number : 0,
  };
}

/** One registry for normal mount and cold recovery; recovery only validates these versions and never runs them. */
export function hubServerDatabasePlan(cfg: Record<string, unknown>, httpMigrations: readonly HubMigration[]) {
  const settings = settingsOf(cfg), resolvedDirectory = resolveDirectoryConfig(settings.directory);
  const groupGeneration = sha256(canonicalArguments({ v: 1, realm: resolvedDirectory.realm, url: resolvedDirectory.url,
    profile: resolvedDirectory.profile, baseDn: resolvedDirectory.baseDn, bindDn: resolvedDirectory.bindDn,
    loginAttribute: resolvedDirectory.loginAttribute, userFilter: resolvedDirectory.userFilter,
    caSha256: resolvedDirectory.caPem === undefined ? null : sha256(resolvedDirectory.caPem) }));
  // An injected older HTTP entry has no owner-grant subjects or Team routes to migrate.
  const teamMigrations = httpMigrations.some(m => m.component === "s3-grant-subjects")
    ? [HUB_TEAMS_MIGRATION, HUB_TEAM_MANAGEMENT_MIGRATION, HUB_TEAM_GRANTS_MIGRATION] : [];
  const migrations = [HUB_INSTANCE_MIGRATION, HUB_AUDIT_MIGRATION, HUB_AUDIT_PENDING_MIGRATION, HUB_WEB_INIT_AUDIT_MIGRATION, HUB_TRANSPORT_MIGRATION, ...httpMigrations,
    ...teamMigrations,
    HUB_ROOM_INVITATIONS_MIGRATION,
    retentionMigration(settings.hubId, settings.retention), browserCertificateMigration(settings.hubId), HUB_ATTACHMENTS_MIGRATION,
    groupPolicyMigration(settings.hubId, resolvedDirectory.realm, groupGeneration), HUB_GROUP_RESOURCES_MIGRATION,
    HUB_PAIRING_NOTICES_MIGRATION, HUB_COMPANY_JOIN_MIGRATION, HUB_ENROLMENT_CODE_MIGRATION, HUB_DIRECTORY_SETTINGS_MIGRATION, HUB_DIRECTORY_RECOVERY_MIGRATION, HUB_WEB_ADDRESS_MIGRATION, HUB_MEMBER_ADDRESS_MIGRATION, HUB_MEMBER_RELOCATION_MIGRATION];
  return { settings, resolvedDirectory, groupGeneration, migrations };
}

/**
 * Ordered cleanup that never pretends: steps run in reverse creation order, each at most once successfully; the first
 * failure stops the run (no dependency is closed under a component whose own close is unconfirmed) and is reported as
 * an unconfirmed shutdown. Running it again retries from the failed step.
 */
class Teardown {
  private readonly steps: { name: string; run: () => unknown; done: boolean }[] = [];
  add(name: string, run: () => unknown): void {
    this.steps.push({ name, run, done: false });
  }
  get pending(): boolean {
    return this.steps.some((s) => !s.done);
  }
  async run(): Promise<void> {
    for (let i = this.steps.length - 1; i >= 0; i -= 1) {
      const step = this.steps[i]!;
      if (step.done) continue;
      try {
        await step.run();
        step.done = true;
      } catch (err) {
        throw new HubStateError("service-unavailable", `Hub cleanup of ${step.name} is unconfirmed: ${(err as Error).message}`);
      }
    }
  }
}

export function createHubServerFactory(options: HubServerFactoryOptions) {
  const now = options.now ?? Date.now;
  /** A previous attempt whose cleanup was not confirmed: nothing new is created until it is, and Off/Stop drain it. */
  let unconfirmed: Teardown | null = null;
  const createServer = async function createServer(cfg: Record<string, unknown>, current: () => boolean): Promise<HubMountedService> {
    if (unconfirmed) {
      try {
        await unconfirmed.run();
        unconfirmed = null;
      } catch (err) {
        options.report("service-unavailable", (err as Error).message);
        throw err;
      }
    }
    const teardown = new Teardown();
    const fail = async (err: unknown): Promise<never> => {
      try {
        await teardown.run();
      } catch (cleanupErr) {
        unconfirmed = teardown; // kept: retried before any replacement is created
        options.report("service-unavailable", (cleanupErr as Error).message);
        throw cleanupErr;
      }
      const code: HubHoldCode = err instanceof HubStateError ? err.code : "service-unavailable";
      options.report(code, (err as Error).message);
      throw err;
    };
    try {
      // 0. Every slice present, before any I/O: no partial server.
      if (!options.components.http) throw new HubStateError("hub-incomplete", "the Hub web service (S3) is not in this build");
      const httpEntry = await options.components.http();
      const { settings, resolvedDirectory, groupGeneration, migrations } = hubServerDatabasePlan(cfg, httpEntry.migrations);
      const previewBoot = randomBytes(16).toString("hex");

      // Register first: release only after listeners, background writers and the database close.
      const ownerLease = takeHubServingOwnerLease(options.home);
      if (ownerLease) teardown.add("the Hub ownership lease", ownerLease.release);

      // 1. The private state set: new (create all), complete (open), anything else refused.
      const state = inspectStateSet(options.home, SERVER_SET);
      const db: Database.Database = openHubDatabase(options.home, SERVER_SET.database, { create: state === "new", incrementalVacuum: true });
      teardown.add("the Hub database", () => { clearHubReadStatements(db); db.close(); });
      const floor = new HubFileVersionFloor(options.home, SERVER_SET.floors[0]!);
      if (state === "new") {
        floor.initialize();
        createKeyFile(options.home, SERVER_SET.keys[0]!);
      }
      applyHubMigrations(db, hubMigrationsWithOwner(db, hubRoleMigrationsForState(db, migrations), ownerLease));
      bindHubInstance(db, settings.hubId, state, now());

      // 2. Audit + unit of work + S1's transport store (its audit goes through the bridge, same transaction).
      const contentKey = readKeyFile(options.home, SERVER_SET.keys[0]!);
      const audit = createHubAudit({ db, contentKey, now });
      // attachments-v1 files, under the same content key as audit content.
      const attachments = new HubAttachmentStore({ contentKey, now });
      const uow = createHubUnitOfWork(db);
      onHubAuditGap(db, (action, requestId) => options.log("warn", "Hub audit record missing; the change itself went through", { action, requestId }));
      let eventDays = (): number => { throw new Error("not known yet"); };
      if (sweepAuditExports(options.home) > 0) options.log("warn", "an audit export from an earlier run could not be deleted; delete the files in hub/audit/export", {});
      const recorder = options.auditRecorder ? startHubAuditRecorder({ home: options.home, db, contentKey, now, updated: state !== "new", log: options.log, days: () => eventDays(),
        noteAddresses: (on, actor, at) => { db.transaction(() => audit.appendInTransaction({ id: randomUUID(), sequence: 0, at, requestId: randomUUID(), actor, action: on ? "audit.addresses-on" : "audit.addresses-off", result: "completed", policyVersion: 0 }, db)).immediate(); } }) : null;
      if (!recorder) sweepAuditAddresses(options.home, null);   // nothing would delete them when their time is up
      if (recorder) teardown.add("the audit recorder", () => recorder.close());
      const store = new HubTransportStore(db, { floor, appendAudit: (record, database) => audit.appendInTransaction(record, database) });
      if (state === "new") store.initialize();
      if (ownerLease && readUpdateAttempt(options.home).state === "none") store.enableOwnedReads(ownerLease);
      // Required bootstrap evidence is durable in the Hub chain before either listener opens.
      importHubWebInitAudit({ home: options.home, db, audit, hubId: settings.hubId, version: store.readVersion().revocationVersion });

      // Retain the existing actionable secret error before the full material barrier judges the pair.
      if (!bindSecretPath(options.home, settings.directory.bindPasswordRef)) throw new HubStateError("hub-directory-secret", "hub.directory.bindPasswordRef is not the private bind file");
      let bindPassword: string;
      try { bindPassword = readPrivateFile(options.home, BIND_SECRET_REL, 4096, { preserveBom: true }); }
      catch (err) { throw new HubStateError("hub-directory-secret", `the directory bind secret is missing or not private: ${(err as Error).message}`); }

      let memberServer: HubServer | null = null;
      let fenced = false;
      const owned = () => !fenced && current();
      let responseListener: HubDirectoryResponseListener | null = null;
      const directoryDecision = createHubDirectorySettingsDecision({ db, transport: store, hubId: settings.hubId });
      const directoryBarrier = createHubDirectoryMountBarrier({ home: options.home, hub: cfg, decision: directoryDecision, current: owned });
      teardown.add("directory material barrier", () => directoryBarrier.close());
      const addressDecision = createHubWebAddressDecision({ db, home: options.home, hubId: settings.hubId, initial: settings.webTls, audit });
      teardown.add("web address head decode", () => addressDecision.close());
      addressDecision.assertMounted(cfg);
      const addressHead = addressDecision.head();
      const memberAddressDecision = createHubMemberAddressDecision({ db, home: options.home, hubId: settings.hubId, transport: store, now });
      teardown.add("member address head decode", () => memberAddressDecision.close());
      memberAddressDecision.assertMounted(cfg);
      const memberAddressHead = memberAddressDecision.head();
      // A SQL decision closes old sign-in flights before any file hook, await or listener replacement.
      const live = () => {
        try { const head=addressDecision.head(), member=memberAddressDecision.head();return owned() && directoryBarrier.current()
          && head.revision === addressHead.revision && head.operationId===addressHead.operationId
          && member.revision === memberAddressHead.revision && member.operationId === memberAddressHead.operationId; }
        catch { return false; }
      };
      if (sha256(bindPassword) !== directoryBarrier.assertCurrent().bindSecretSha) throw new HubStateError("hub-directory-secret", "the directory bind secret changed while mounting");

      // 3. S2 directory with the service password from the one accepted private file.
      const { bindPasswordRef: _ref, ...directoryConfig } = settings.directory;
      const rawDirectory = options.createDirectory(directoryConfig as HubDirectoryConfig, { bindPassword });
      teardown.add("the directory client", () => (rawDirectory as { close?: () => Promise<void> }).close?.());
      // M-3975: people search answers from the Hub's own index of the people who can join, while an admin has it on.
      // Suggestions only: every add, grant and check below still reads the live directory by immutable id.
      let indexScope: () => HubPeopleIndexScope = () => ({ groups: [] });
      const readIndexPeople = rawDirectory.readIndexPeople;
      const peopleIndex = typeof readIndexPeople === "function" && typeof rawDirectory.searchGrantPeople === "function" ? createHubPeopleIndex({
        home: options.home, realm: resolvedDirectory.realm, generation: groupGeneration, current: live, now,
        scope: () => indexScope(),
        // Through the mount's physical admission: it counts toward the total, and teardown drains it before the client closes.
        read: (scope, cap) => directoryReads.withLoginRead("people-index", () => readIndexPeople.call(rawDirectory, scope, cap)),
        known: () => (db.prepare("SELECT object_id,login_label,display_name FROM hub_people WHERE status='active' AND realm=? ORDER BY person LIMIT 20000")
          .all(resolvedDirectory.realm) as { object_id: string; login_label: string; display_name: string }[])
          .map(r => ({ objectId: r.object_id, login: r.login_label, displayName: r.display_name })),
      }) : undefined;
      if (peopleIndex) {
        const tick = () => { try { peopleIndex.tick(); } catch { /* the next tick retries */ } };
        const first = setTimeout(tick, 60_000), timer = setInterval(tick, HUB_PEOPLE_INDEX_TICK_MS);
        first.unref(); timer.unref();
        teardown.add("the people index", () => { clearTimeout(first); clearInterval(timer); peopleIndex.close(); });
      }
      const directory = peopleIndex ? withHubPeopleIndex(rawDirectory, peopleIndex) : rawDirectory;
      // M-4143: a refused directory read is a 429 for some request (a just-sent image stayed broken): say so, once a minute
      // per kind, without who.
      const admissionLog = createLogLimiter(options.log);
      const directoryReads = createHubDirectoryAdmission(live, (scope) => admissionLog("warn", "Hub directory reads full", { scope }, scope));
      // M-4143: a management or group check's definitive "not eligible" is recorded as the person's answer (the HTTP core
      // owns the row; it is composed below). Never throws into the check, which refuses on its own either way.
      let recordOnHttp: ((person: PersonKey) => void) | undefined;
      const recordIneligible = (person: PersonKey) => { try { recordOnHttp?.(person); } catch { /* the check's refusal stands */ } };
      // M-4150: management, group-policy and owner checks read the person's kept directory answer (HubCore, M-4143 rules),
      // not the directory each time. Before the HTTP mount exists there is no kept answer to read: the directory answers,
      // through the same admission a live read takes (Fable R2, #4802: callers given keptEligibility take no slot themselves).
      let keptOnHttp: ((person: PersonKey) => Promise<Eligibility>) | undefined;
      const keptEligibility = (person: PersonKey): Promise<Eligibility> => keptOnHttp ? keptOnHttp(person)
        : directoryReads.withDirectoryRead(person, () => directory.checkEligibility(person));
      // M-4150 B: the same for AD group facts (HubCore.keptGroups). Before the mount: a live read, through the admission.
      let keptGroupsOnHttp: ((person: PersonKey, nestedIds?: readonly string[]) => Promise<PolicyGroupFacts>) | undefined;
      const keptGroups = (person: PersonKey, nestedIds: readonly string[] = []): Promise<PolicyGroupFacts> => keptGroupsOnHttp
        ? keptGroupsOnHttp(person, nestedIds)
        : directoryReads.withDirectoryRead(person, async () => !directory.readPolicyGroups ? { kind: "unknown" as const }
          : nestedIds.length ? directory.readPolicyGroups(person, nestedIds) : directory.readPolicyGroups(person));
      teardown.add("physical directory reads", () => directoryReads.drain());

      // 4. S1 identity, pairing and the member listener; S3's HTTP entry in between (it supplies receive).
      const identity = readHubIdentity({ home: options.home, memberOrigin: settings.memberOrigin });
      if (identity.hubId !== settings.hubId) throw new HubStateError("hub-state-mismatch", "the Hub keys belong to another Hub");
      const issuerKey = createPrivateKey(readPrivateFile(options.home, "hub/keys/issuer-key.pem"));
      // A never-enabled directory binding awaiting repair keeps its existing root repair path.
      const rolesMounted=httpEntry.roleSettingsV1===true&&inspectHubGroupPolicyBinding(db,settings.hubId,resolvedDirectory.realm,groupGeneration).kind==="ready";
      if(rolesMounted){
        const cutover=createHubRoleCutover({db,hubId:settings.hubId,realm:resolvedDirectory.realm,generation:groupGeneration,root:settings.administrator,transport:store,migrations:hubMigrationsWithOwner(db,migrations,ownerLease),current:live,refreshAuthorization:()=>memberServer?.refreshAuthorization(),now});
        teardown.add("role migration",()=>cutover.close());const result=cutover.migrate();
        if(!result.ok)throw new HubStateError("hub-state-mismatch",`role migration is held (${result.code})`);
      }
      if (ownerLease && readUpdateAttempt(options.home).state === "none") installOwnedFacts(db, ownerLease);
      const readManagementPolicy = createHubManagementPolicyReader({ db, hubId: settings.hubId, realm: resolvedDirectory.realm, generation: groupGeneration, current: live });
      // The directory participant alone exposes its exact before-image while checking its own SQL transition.
      const managementPolicy = () => {
        const basis = directoryDecision.proofBasis();
        return basis ? parseCanonicalPolicy(JSON.stringify(basis.policy)) : readManagementPolicy();
      };
      const managementVersion = () => directoryDecision.proofBasis()?.expected.authorizationVersion ?? store.readVersion().revocationVersion;
      const clockBehind = hubClockBehindLog((level, message, meta) => options.log(level, message, meta));
      const clockFence = createHubRoleClockFence(clockBehind);   // M-5955: one for the policy store and the management authority
      const roleClock = createHubRoleAuthorizationClock({ db, hubId: settings.hubId, realm: resolvedDirectory.realm,
        generation: groupGeneration, root: settings.administrator, transport: store, current: live, policy: managementPolicy, now, behind: clockBehind });
      teardown.add("role authorization clock", () => roleClock.close());
      const management = createHubManagementAuthority({ root: settings.administrator, directory, reads: directoryReads,
        policy: managementPolicy, onIneligible: recordIneligible, keptEligibility, keptGroups,
        current: live, version: managementVersion, assertAuthorizationTime: roleClock.assertAuthorizationTime, clock: clockFence, now });
      teardown.add("management authorization", () => management.close());
      let groupPolicy: HubGroupPolicyStore | undefined;
      const policy = () => groupPolicy ??= createHubGroupPolicyStore({ db, hubId: settings.hubId, realm: resolvedDirectory.realm,
        generation: groupGeneration, directory, audit, current: live, now, reads: directoryReads, onIneligible: recordIneligible, keptEligibility, keptGroups,
        roles: { root: settings.administrator, assertAuthorizationTime: roleClock.assertAuthorizationTime, clock: clockFence } });
      const directoryNotices = createHubDirectoryNotices({ db, transport: store, hubId: settings.hubId,
        hostSink: HUB_DIRECTORY_HOST_NOTICE_SINK, audit, current: live, now });
      teardown.add("directory security notices", () => directoryNotices.close());
      const mountedDirectory: HubMountedDirectory = Object.freeze({
        decision: directoryDecision,
        hostNotices: Object.freeze({ forHost: directoryNotices.forHost, acknowledgeHost: directoryNotices.acknowledgeHost }),
        current: live,
        source: () => db.transaction(() => {
          const stamp = directoryBarrier.capture();
          const previous = directoryDecision.proofBasis()?.policy ?? parseCanonicalPolicy(
            (db.prepare("SELECT body FROM hub_group_policy WHERE singleton=1").get() as { body: string }).body).policy;
          return { directory, config: structuredClone(directoryConfig), bindPassword, administrator: { ...settings.administrator },
            groups: collectPolicyDirectoryGroups(previous), ...stamp, current: live };
        })(),
        sessions() {
          if (!live() || !http.directorySessions) throw new HubStateError("service-unavailable", "The directory session adapter is unavailable");
          return http.directorySessions;
        },
        withDirectoryRead: <T>(person: PersonKey, work: () => Promise<T>) => directoryReads.withDirectoryRead(person, work),
      });
      if (migrations.some(m => m.component === HUB_PERSONAL_AGENTS_MIGRATION.component)) freezeRetiredPersonalExposures(db);
      const binding = () => inspectHubGroupPolicyBinding(db, settings.hubId, resolvedDirectory.realm, groupGeneration);
      // The people who can join: the policy's AD groups; while it names none and was never turned on, everyone the
      // directory's user filter admits; otherwise (people named one by one) only the people the Hub already lists.
      indexScope = () => {
        const current = managementPolicy().policy;
        const nested = new Set("rolesActive" in current
          ? current.assignments.flatMap(({ subject }) => subject.kind === "group" && subject.includeNested ? [subject.group.objectId] : [])
          : current.groups.filter(rule => rule.includeNested).map(rule => rule.group.objectId));
        const groups = collectPolicyDirectoryGroups(current).map(({ key }) => nested.has(key.objectId) ? { ...key, includeNested: true } : key);
        if (groups.length) return { groups };
        return "state" in current && current.state === "never-enabled" ? { all: true } : { groups: [] };
      };
      const groups = createHubGroupAuthorization({ db, administrator: settings.administrator, directory, onIneligible: recordIneligible, keptEligibility, roleAdministrators:rolesMounted,
        policy, binding, management,
        audit, current: live, now, version: () => store.readVersion().revocationVersion,
        advanceAuthorization: (database, resource) => {
          if (database !== db || !db.inTransaction) throw new HubStateError("service-unavailable", "the group authorization transaction is unavailable");
          store.mutate({ at: now(), requestId: randomBytes(16).toString("hex"), actor: { kind: "local-host" },
            action: "group-resource.authorization-changed", result: "completed",
            ...(resource.kind === "fleet" ? { fleetId: resource.id } : resource.kind === "exposure" ? { exposureId: resource.id } : {}) }, state => { state.revocationVersion++; });
        }, refreshAuthorization: () => memberServer?.refreshAuthorization() });
      teardown.add("group authorization", () => groups.close());
      // M-4227: records the group-permissions switch-off suspended before this fix are restored once, before members connect.
      try {
        const repaired = groups.repairSwitchedOff();
        if (repaired > 0) options.log("info", "Hub group permissions: restored records the switch-off had paused", { count: repaired });
      } catch (error) { options.log("warn", "Hub group permissions: switch-off repair skipped", { error: error instanceof Error ? error.message : String(error) }); }
      // S-345: no member reports an agent catalog any more; rows from an earlier build must not drive intros or looks.
      try {
        const cleared = clearStaleAgentCatalogs(db);
        if (cleared > 0) options.log("info", "Hub agent catalogs: cleared rows from an earlier version", { count: cleared });
      } catch (error) { options.log("warn", "Hub agent catalogs: clearing skipped", { error: error instanceof Error ? error.message : String(error) }); }
      const retention = createHubRetentionControl({ db, hubId: settings.hubId, audit, current: live, now });
      eventDays = () => retention.read().eventDays;
      const pairingNotices = new HubPairingNotices({ db, store, administrator: settings.administrator, directory, audit,
        current: live, now, transport: () => memberServer, directoryReads });
      pairingNotices.start();
      teardown.add("pairing security notices", () => pairingNotices.close());
      const companyIdentity = { hubId: identity.hubId, spkiSha256: identity.spkiSha256, issuerPublicKey: identity.issuerPublicKey,
        webOrigin: settings.webOrigin, memberOrigin: settings.memberOrigin };
      const companyJoin = new HubCompanyJoin({ home: options.home, db, store, audit, groups, notices: pairingNotices, name: settings.name,
        management,
        refreshAuthorization: () => memberServer?.refreshAuthorization(),
        identity: companyIdentity, connected: fleetId => memberServer?.features(fleetId) !== null && memberServer?.features(fleetId) !== undefined, signInvitation: claims => signCompanyInvitation(claims, issuerKey), descriptor: signCompanyDescriptor(companyIdentity, issuerKey),
        certificatePem: readHubMemberTls({home:options.home,memberOrigin:settings.memberOrigin}).certificatePem, administrator: settings.administrator,
        eventDays: settings.retention.eventDays, current: live, now });
      const pairing = new HubPairingService({
        store,
        management,
        identity: { hubId: identity.hubId, memberOrigin: settings.memberOrigin, webOrigin: settings.webOrigin, spkiSha256: identity.spkiSha256, issuerPublicKey: identity.issuerPublicKey },
        directory,
        directoryReads,
        enabled: live,
        now,
        fenceFleet: (fleetId, reason) => memberServer?.fenceFleet(fleetId, reason),
        refreshAuthorization: () => memberServer?.refreshAuthorization(),
        enrollment: { prepare: (resource, ctx) => groups.prepareEnrollment(resource, ctx),
          prepareManual: (resource, approvedBy, ctx) => groups.prepareManualEnrollment(resource, approvedBy, ctx),
          atomic: work => db.transaction(() => work(db)).immediate() },
        quick: { enqueue: pairingNotices.enqueue, committed: pairingNotices.committed, prepareCapacity: pairingNotices.prepareCapacity },
        automaticReservations: { count: owner => companyJoin.records.reservations(owner), retained: () => companyJoin.retained() },
      });
      const groupControl = createHubGroupAdminControl({ db, audit, directory, administrator: settings.administrator,
        directoryReads,
        transport: store, inventory: createHubGroupAdminInventory({ db, transport: store, realm: resolvedDirectory.realm }),
        authorization: groups, policy, binding, current: live, version: () => store.readVersion().revocationVersion, now,
        advanceAuthorization: database => {
          if (database !== db || !db.inTransaction) throw new HubStateError("service-unavailable", "the group policy transaction is unavailable");
          store.mutate({ at: now(), requestId: randomBytes(16).toString("hex"), actor: { kind: "local-host" },
            action: "group-policy.authorization-changed", result: "completed" }, state => {
            const next = policy().read();
            companyJoin.policyUpdated(next);
            // The same policy-change transaction cancels known off/denied automatic reservations, never manual ones.
            const denied = new Set(next.denies.filter(d => d.deny.includes("pair_fleet")).map(d => personKeyString(d.person)));
            state.pairings = state.pairings.filter(p => !p.automatic || !["offered", "pending"].includes(p.state)
              || (next.state === "enabled" && !denied.has(personKeyString(p.owner))));
            state.revocationVersion++;
          });
        }, refreshAuthorization: () => memberServer?.refreshAuthorization() });
      teardown.add("group policy confirmation", () => groupControl.close());
      let roleAdmin:ReturnType<typeof createHubRoleAdminControl>|undefined;
      let effectiveGroupControl:import("../group-policy/admin-dto.js").HubGroupAdminControl=groupControl;
      if(rolesMounted){
        let expirySchedule:ReturnType<typeof scheduleHubRoleExpiry>|undefined;
        const refreshRoleAuthorization=()=>{memberServer?.refreshAuthorization();expirySchedule?.replan();};
        const advanceAuthorization=(database:Database.Database)=>{
          if(database!==db||!db.inTransaction)throw new HubStateError("service-unavailable","the role policy transaction is unavailable");
          const next=readHubOperationalPolicy(policy());companyJoin.policyUpdated(next);
          store.mutate({at:now(),requestId:randomBytes(16).toString("hex"),actor:{kind:"local-host"},action:"role.authorization-changed",result:"completed"},state=>{
            const denied=new Set(next.denies.filter(d=>d.deny.includes("pair_fleet")).map(d=>personKeyString(d.person)));
            state.pairings=state.pairings.filter(p=>!p.automatic||!["offered","pending"].includes(p.state)||(next.state==="enabled"&&!denied.has(personKeyString(p.owner))));state.revocationVersion++;
          });
        };
        const shared={db,root:settings.administrator,transport:store,policy:policy(),audit,current:live,now};
        const writer=createHubRoleWriter({db,hubId:settings.hubId,realm:resolvedDirectory.realm,generation:groupGeneration,root:settings.administrator,audit,directory,reads:directoryReads,effects:createHubRoleResourceEffects({...shared,directory}),current:live,version:()=>store.readVersion().revocationVersion,advanceAuthorization,refreshAuthorization:refreshRoleAuthorization,now});
        teardown.add("role writer",()=>writer.close());
        roleAdmin=createHubRoleAdminControl({db,root:settings.administrator,directory,reads:directoryReads,management,writer,audit,policy:()=>parseRolePolicy(readHubOperationalPolicy(policy())),current:live,now,auditExport:!!recorder});
        const admin=roleAdmin;teardown.add("role administration",()=>admin.close());
        const shortcut=createHubRoleAllowedListControl({db,root:settings.administrator,directory,policy:policy(),legacy:groupControl,management,roleAdmin,writer,inventory:createHubGroupAdminInventory({db,transport:store,realm:resolvedDirectory.realm}),authorization:groups,current:live,now,version:()=>store.readVersion().revocationVersion});
        effectiveGroupControl=shortcut;teardown.add("role allowed-list shortcut",()=>shortcut.close());
        const expiry=createHubRoleExpirySettlement({db,hubId:settings.hubId,realm:resolvedDirectory.realm,generation:groupGeneration,root:settings.administrator,audit,directory,reads:directoryReads,effects:createHubRoleExpiryEffects({...shared,directory,reads:directoryReads}),current:live,version:()=>store.readVersion().revocationVersion,advanceAuthorization,refreshAuthorization:()=>memberServer?.refreshAuthorization(),now});
        expirySchedule=scheduleHubRoleExpiry({expiry,current:live,now,
          held:code=>options.log("warn","Hub role expiry is held",{code}),
          recovered:()=>options.log("info","Hub role expiry hold cleared")});
        teardown.add("role expiry",()=>expirySchedule!.close());
      }

      const groupWelcome = createHubGroupWelcome({ policy, readiness: () => {
        const state = binding();
        return state.kind === "ready" ? "ready" : state.legacy ? "never-enabled" : "unavailable";
      }, fleets: () => store.read().fleets, fleetState: async resource => groups.resourceState(resource) });
      let generation = 0;
      const mode: HubMode = { serverEnabled: live, memberEnabled: () => false, epoch: () => generation };
      const roomAssistant = options.roomAssistant?.();
      if (roomAssistant) teardown.add("the room assistant", () => roomAssistant.close());
      // Install at most once per mount, after migrations and after an in-flight package update has settled.
      // The durable protocol keeps pre-lease readers away from this authority database.
      let streamAuthority: RoomStreamAuthority | null | undefined;
      const roomStreamAuthority = () => {
        if (streamAuthority !== undefined) return streamAuthority ?? undefined;
        if (!ownerLease || !supportsNativeHubOwnership(ownerLease)) {
          streamAuthority = null;
          return;
        }
        if (db.inTransaction || readUpdateAttempt(options.home).state !== "none") return;
        streamAuthority = null;
        try {
          const candidate = createRoomStreamAuthority({
            dataVersion: sqliteRoomStreamVersion(db), now, held: ownerLease.held,
            retired: reason => { if (reason !== "mount") options.log("warn", "Hub room stream authority retired", { reason }); },
          });
          if (!installRoomStreamTriggers(db, candidate)) return;
          markHubOwnerProtocol(db, ownerLease);
          store.enableOwnedReads(ownerLease);
          installOwnedFacts(db, ownerLease);
          streamAuthority = candidate;
          teardown.add("room stream authority", candidate.close);
        } catch { options.log("warn", "Hub room stream authority could not be mounted"); }
        return streamAuthority ?? undefined;
      };
      const deviceGates = Object.freeze(settings.webAddresses.external.filter(x => x.verify === "on").map(x => x.origin));
      const http = httpEntry.createHubHttp({
        ...(options.internalAddressFromOutside ? { internalAddressFromOutside: options.internalAddressFromOutside } : {}),
        ...(options.externalAddressSpike ? { externalAddressSpike: options.externalAddressSpike } : {}),
        externalUsageFile: join(options.home, "hub", "external-usage.json"),
        ...(recorder ? { denied: recorder.denied, signedIn: recorder.signedIn } : {}),
        ...(options.auditRecorder ? { auditRecord: { recorder, home: options.home } } : {}),
        ...(settings.preview ? { previewShares: { origin: settings.preview.origin, key: createHmac("sha256", contentKey).update("agend.hub.preview-shares.v1").digest() } } : {}),
        emailKey: contentKey,
        ownerConversationKey: createHmac("sha256", contentKey).update("agend.hub.owner-conversation.v1").digest(),
        contentRetentionDays: () => retention.read().contentDays,
        roomStreamAuthority,
        // M-3533 R1: rooms' offices (the room page draws them; room-office-v1).
        roomOffice: true,
        ...(migrations.some(m => m.component === HUB_TEAMS_MIGRATION.component) ? { teams: core => createHubTeams(core, { allowedListUsesTeam: hubAllowedListUsesTeam }) } : {}),
        log: (level, message, meta) => options.log(level, message, meta),
        roomInvitations: createHubRoomInvitations,
        ...(migrations.some(m => m.component === HUB_ROOM_AGENT_REQUESTS_MIGRATION.component) ? { roomAgentRequests: createHubRoomAgentRequests } : {}),
        ...(roomAssistant ? { roomAssistant, assistantAdmin: roomAssistant } : {}),
        uow,
        audit,
        content: audit.content,
        attachments,
        directory,
        directoryReads,
        pairing,
        companyJoin,
        groups,
        management, roomCreation: management,
        groupHttp: { control: effectiveGroupControl, welcome: groupWelcome },
        ...(roleAdmin?{roleAdmin}:{}),
        grantDirectory: { policy, binding },
        pairingNotices,
        directoryNotices,
        ...(peopleIndex ? { peopleIndex } : {}),
        memberAddressNotices: createHubMemberAddressNotices(memberAddressDecision, live),
        ...(options.directorySettings ? { directorySettings: options.directorySettings } : {}),
        store,
        current: () => mode,
        now,
        refreshAuthorization: () => memberServer?.refreshAuthorization(),
        ...(options.directoryResponses ? { directoryResponse: Object.freeze({ capture(req: IncomingMessage, res: ServerResponse, proof: () => boolean) {
          if (!live() || !responseListener) throw new HubStateError("service-unavailable", "The directory response owner is unavailable");
          return responseListener.capture(req, res, () => proof() === true && live());
        } }) } : {}),
        preview: hubPreviewView(settings.webOrigin, settings.preview, previewBoot),
        previewForHost: hubPreviewSelector(hubPreviewView(settings.webOrigin, settings.preview, previewBoot), settings.webAddresses),
        config: Object.freeze({ hubId: settings.hubId, name: settings.name, memberOrigin: settings.memberOrigin, webOrigin: settings.webOrigin, webAliases: Object.freeze(settings.webAddresses.external.map(x => x.origin)), webInternal: Object.freeze([...settings.webAddresses.internal]), deviceGates, administrator: Object.freeze({ ...settings.administrator }),
          // AD sign-in accepts exact UPN/mail aliases as well as its configured account name.
          ...(resolvedDirectory.profile === "ad" ? { loginWithEmail: true } : {}) }),
        hubSettings: Object.freeze({ info: Object.freeze({ hubId: identity.hubId, memberSpkiSha256: identity.spkiSha256, issuerKeyId: identity.issuerKeyId, version: options.version ?? null,
          coexistence: typeof cfg.coexistence === "string" ? cfg.coexistence : null }),
          ...(options.settingsWriter ? { writer: options.settingsWriter } : {}) }),
        ...(options.selfUpdate ? { selfUpdate: options.selfUpdate } : {}),
        issuer: { keyId: identity.issuerKeyId, sign: (envelope) => signAsker(envelope, issuerKey),signRoomAsker:envelope=>signRoomAsker(envelope,issuerKey), signQuestionSource: (asked, source) => signQuestionSource(asked, source, issuerKey) },
        transport: () => (live() && memberServer ? (memberServer as unknown as Pick<HubServerTransport, "send">) : null),
      });
      // M-5838: a switch that is on is never quietly without its gate.
      if (deviceGates.length && !http.deviceGate) throw new Error("the Hub's device gate is missing");
      if (http.deviceGate) {
        hubDevices.settle(db, settings.webAddresses.external.map(x => x.origin), (now ?? Date.now)());
        const withdraw = options.deviceGateReady?.(http.deviceGate); if (withdraw) teardown.add("the host's view of the device gate", withdraw);
      }
      recordOnHttp = (person) => http.recordIneligible?.(person);
      keptOnHttp = http.keptEligibility ? (person) => http.keptEligibility!(person) : undefined;
      keptGroupsOnHttp = http.keptGroups ? (person, nestedIds) => http.keptGroups!(person, nestedIds) : undefined;
      // M-4143: the background directory refresh (each person's answer re-read every HUB_ELIGIBILITY_REFRESH_MS, a few per tick).
      if (http.refreshEligibility) teardown.add("the eligibility refresh", scheduleEligibilityRefresh(() => http.refreshEligibility!()));
      teardown.add("the Hub web service (S3)", () => http.close());
      const retainedContentRefs = http.retainedContentRefs;
      if (migrations.some(m => m.component === HUB_ROOM_AGENT_REQUESTS_MIGRATION.component) && typeof retainedContentRefs !== "function")
        throw new Error("Hub room requests require protected content retention");
      const retainedContent = retainedContentRefs ? { protectedContentRefs: () => {
        if (!live() || http.retainedContentRefs !== retainedContentRefs) throw new Error("Hub retention root provider was retired");
        return retainedContentRefs.call(http);
      } } : undefined;
      // M-4079: a link line names the Fleet (its own label) and its owner's login, and says how long it was online or offline;
      // repeats per Fleet and code are folded. Durations on the monotonic clock.
      const linkLog = createLogLimiter(options.log), linkSince = new Map<string, number>(), linkHeldAt = new Map<string, number>();
      const linkFacts = (fleetId: string): Record<string, unknown> => {
        let fleet: ReturnType<typeof store.read>["fleets"][number] | undefined, login: string | undefined;
        try { fleet = store.read().fleets.find((f) => f.id === fleetId); } catch { /* the id alone */ }
        try {
          if (fleet) login = (db.prepare("SELECT login_label FROM hub_people WHERE person=?").get(personKeyString(fleet.owner)) as { login_label?: string } | undefined)?.login_label;
        } catch { /* the label without the login */ }
        return { fleetId, ...(fleet?.label ? { fleet: fleet.label } : {}), ...(login ? { owner: login } : {}) };
      };
      memberServer = new HubServer({
        ...(recorder ? { denied: recorder.denied } : {}),
        home: options.home, now,
        displayName: settings.name,
        hubId: settings.hubId,
        memberOrigin: settings.memberOrigin,
        listen: settings.memberListen,
        pairing,
        companyJoin,
        capabilities: hubLinkCapabilities(http),
        current: live,
        receive: (frame, link) => http.receive(frame, link),
        ...(http.owner && http.ownerManageV1 ? { owner: http.owner.bind(http) } : {}),
        connected: link => {
          const at = performance.now(), held = linkHeldAt.get(link.fleetId);
          linkSince.set(link.fleetId, at); linkHeldAt.delete(link.fleetId);
          linkLog("info", held === undefined ? "Hub member link connected" : "Hub member link reconnected",
            { ...linkFacts(link.fleetId), ...(held === undefined ? {} : { offlineMs: Math.round(at - held) }) }, link.fleetId);
          return http.memberConnected?.(link);
        },
        ready: link => http.memberReady?.(link),
        log: options.log,
        hold: (fleetId, code) => {
          // A "replaced" close is the old link of a Fleet that just reconnected: its timing belongs to the new link.
          const at = performance.now(), since = fleetId && code !== "replaced" ? linkSince.get(fleetId) : undefined;
          if (fleetId && code !== "replaced") { linkSince.delete(fleetId); linkHeldAt.set(fleetId, at); }
          linkLog("warn", "Hub member link held", { ...(fleetId ? linkFacts(fleetId) : { fleetId }), code, ...(since === undefined ? {} : { onlineMs: Math.round(at - since) }) },
            `${fleetId ?? ""} ${code}`);
          if (fleetId) http.memberClosed?.(fleetId);
        },
        // M-2901: a connected Fleet learns where this Hub's pages are now (web-origin.ts), signed for its own link.
        // Explicit projection: no internal addresses, preview destinations or other settings.
        externalAddresses: hubExternalLinks(settings.webAddresses),
        webOrigin: (fleetId) => signHubWebOrigin({ hubId: settings.hubId, issuerKeyId: identity.issuerKeyId, fleetId, memberOrigin: settings.memberOrigin },
          settings.webOrigin, settings.webAddressRevision, issuerKey),
      });
      teardown.add("the member listener", () => memberServer?.close());
      // #3429 B: the mounted decision can relocate members online at a member-address change (settings-member-address-control).
      memberAddressDecision.relocator = {
        sign: (fleetId, r) => signHubRelocation({ hubId: settings.hubId, issuerKeyId: identity.issuerKeyId, fleetId },
          { ...r, spkiSha256: identity.spkiSha256 }, issuerKey),
        send: (fleetId, statement, digest, deadline) => memberServer ? memberServer.relocate(fleetId, statement, digest, deadline) : Promise.resolve(null),
        linkCurrent: (proof, advanced) => !!memberServer && memberServer.relocationLinkCurrent(proof, advanced),
      };
      teardown.add("the relocation sender", () => { memberAddressDecision.relocator = null; });

      // 5. The Hub web listener: every request goes to S3's handler (it serves /hub/v1/*, the Hub-only shell and its
      //    assets without fleet cookies); anything it declines is 404. The personal fleet listener is untouched.
      //    M-4849 W1-5: HTTP/2 with HTTP/1.1 fallback (`allowHTTP1: true`) for multiplexed asset/API delivery and WebSocket upgrade.
      let web: Http2SecureServer | null = null;
      let preview: Server | null = null;
      const browserCertificate = createHubBrowserCertificateControl({ db, home: options.home, hubId: settings.hubId, origin: settings.webOrigin,
        initial: settings.webTls, audit, current: live, now, activate: material => {
          if (!web || !live()) throw Error("unavailable");
          web.setSecureContext({ ...material, minVersion: "TLSv1.2" });
          preview?.setSecureContext({ ...material, minVersion: "TLSv1.2" });
        } });
      teardown.add("browser certificate preparation", () => browserCertificate.close());
      let retentionTimer: NodeJS.Timeout | null = null;
      // M-4079: a malformed or failed web request names who sent it (remote address) and the first 80 characters of its
      // target, never headers or body; repeats per address are folded.
      const webLog = createLogLimiter(options.log);
      const sender = (req: IncomingMessage) => ({ remote: String(req.socket?.remoteAddress ?? "unknown"), target: targetPreview(req.url) });
      const serveWeb = (req: IncomingMessage, res: ServerResponse) => {
        try { serveWebRequest(req, res); } catch (e) {
          // Last resort: one request's throw must not reach uncaughtException and end the Hub.
          const who = sender(req);
          webLog("warn", "Hub HTTP request failed", { ...who, cause: causeOf(e) }, `${who.remote} ${causeOf(e)}`);
          try {
            if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...(req.httpVersionMajor < 2 ? { Connection: "close" } : {}) }).end("Server error");
            else res.destroy();
          } catch { /* the socket is already gone */ }
        }
      };
      const serveWebRequest = (req: IncomingMessage, res: ServerResponse) => {
        if (responseListener && !responseListener.enter(req, res)) return;
        if (!live()) {
          res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end('{"code":"unavailable"}');
          return;
        }
        // M-4078: a target that `new URL` cannot parse ("//", "//a:b", "http://[x") is a 400, never a throw: this listener has no
        // catch, so one bad request line used to end the whole Hub (uncaughtException).
        let url: URL;
        try { url = new URL(req.url ?? "/", settings.webOrigin); }
        catch {
          const who = sender(req);
          webLog("info", "Hub HTTP malformed request", who, who.remote);
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...(req.httpVersionMajor < 2 ? { Connection: "close" } : {}) }).end("Bad request"); return;
        }
        // M-5838: before anything else is served, so no route behind it needs a check of its own.
        if (http.deviceGate?.handle(req, res, url)) return;
        if ([RUNTIME_ENROLL_HELLO_PATH, RUNTIME_ENROLL_PATH, RUNTIME_ROTATE_PATH, RUNTIME_CONNECT_PATH].includes(url.pathname)) {
          res.writeHead(410, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
            .end(JSON.stringify({ code: PERSONAL_AGENT_RETIRED, message: PERSONAL_AGENT_RETIRED_MESSAGE }));
          return;
        }
        if (http.handle(req, res)) return;
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }).end("Not found");
      };

      return {
        async start() {
          if (!live()) throw new HubStateError("service-unavailable", "the Hub was switched off while starting");
          try {
            directoryBarrier.assertCurrent();
            await memberServer!.start();
            directoryBarrier.assertCurrent();
            if (settings.preview) {
              const server = createHttpsServer({ ...browserCertificate.material(), minVersion: "TLSv1.2" },
                createHubPreviewHandler(settings.preview, settings.webOrigin, previewBoot, live, settings.webAddresses.internal, http.previewShares, settings.webAddresses.external));
              preview = server;
              teardown.add("the Hub preview listener", () => {
                server.closeAllConnections?.();
                return new Promise<void>((resolve, reject) => server.close(err => err && (err as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(err) : resolve()));
              });
              await new Promise<void>((resolve, reject) => {
                server.once("error", reject);
                server.listen(settings.preview!.port, settings.preview!.host, () => { server.removeListener("error", reject); resolve(); });
              });
            }
            const server = createHttp2SecureServer(
              { ...browserCertificate.material(), minVersion: "TLSv1.2", allowHTTP1: true },
              (req, res) => serveWeb(req as unknown as IncomingMessage, res as unknown as ServerResponse),
            );
            const h2Sessions = new Set<ServerHttp2Session>();
            const rawSockets = new Set<Socket>();
            server.on("session", session => { h2Sessions.add(session); session.once("close", () => h2Sessions.delete(session)); });
            server.on("connection", socket => { rawSockets.add(socket); socket.once("close", () => rawSockets.delete(socket)); });
            // It only says goodbye: a retired runtime's hello is far below this limit.
            const retiredRuntime = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: 4096, perMessageDeflate: false });
            (server as unknown as { on(event: "upgrade", fn: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): void }).on("upgrade", (req, socket, head) => {
              let path: string;
              try { path = new URL(req.url ?? "/", settings.webOrigin).pathname; }
              catch { socket.destroy(); return; }
              try { if (http.deviceGate?.admits(req) === false) { socket.destroy(); return; } } catch { socket.destroy(); return; }   // M-5838
              if (path === "/hub/v1/agents/connect" && http.upgradeAgents) {
                void http.upgradeAgents(req,socket,head).catch(()=>socket.destroy());return;
              }
              if (path !== RUNTIME_CONNECT_PATH) { socket.destroy(); return; }
              retiredRuntime.handleUpgrade(req, socket, head, ws => {
                ws.on("error", () => {});
                ws.close(1008, PERSONAL_AGENT_RETIRED_MESSAGE);
              });
            });
            const responses = options.directoryResponses?.listener(server);
            responseListener = responses ?? null;
            teardown.add("the Hub web listener", () => {
              if (web !== server) return;
              if (responses) return responses.close();
              for (const session of h2Sessions) session.destroy();
              for (const socket of rawSockets) socket.destroy();
              return new Promise<void>((resolve, reject) => server.close((err) => (err && (err as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(err) : resolve())));
            });
            web = server;
            await new Promise<void>((resolve, reject) => {
              server.once("error", reject);
              server.listen(settings.webListen.port, settings.webListen.host, () => {
                server.removeListener("error", reject);
                resolve();
              });
            });
            browserCertificate.activate();
            const detachCertificate = options.browserCertificateReady?.(browserCertificate);
            if (detachCertificate) teardown.add("the host browser certificate Settings", detachCertificate);
            let retentionRun: Promise<void> | null = null;
            const runRetention = (): void => {
              if (!live() || retentionRun) return;
              retentionRun = (async () => {
                try {
                  const res = await audit.purgeChunked(() => retention.read(), undefined, retainedContent, { current: live,
                    // Switched on but not running: nothing counts as recorded, so its rows wait the longer time.
                    ...(options.auditRecorder ? { recordedTo: () => recorder?.recordedTo("chain") ?? 0 } : {}) });
                  if (res.stopped || !live()) return;
                  purgeHubPendingEvents(db, retention.read().eventDays, now(), 500, options.auditRecorder ? recorder?.recordedTo("pending") ?? 0 : undefined);
                  // Files follow the content policy; expired uploads and unfinished transfers go too.
                  await attachments.purgeChunked(db, () => now() - retention.read().contentDays * 86_400_000, live);
                  // M-5135: what the purge freed goes back to the disk, a few pages at a time (a database created before
                  // M-5135 reuses its free pages instead).
                  if (live()) await reclaimFreePages(db, live);
                } catch (err) {
                  if (live()) options.log("warn", "Hub retention could not run", { err: (err as Error).message });
                } finally {
                  retentionRun = null;
                }
              })();
            };
            // M-5135: also shortly after start. A Hub restarted more often than daily (the pilot Hub: 58 starts in 31 days)
            // otherwise never reached its first daily run, and events and audit outlived their retention.
            const firstRetention = setTimeout(runRetention, options.retentionFirstMs ?? 300_000);
            firstRetention.unref();
            retentionTimer = setInterval(runRetention, options.retentionEveryMs ?? 86_400_000);
            retentionTimer.unref();
            const timer = retentionTimer;
            teardown.add("the retention timer", async () => {
              clearTimeout(firstRetention);
              clearInterval(timer);
              await retentionRun;
            });
            const detach = options.retentionReady?.(retention);
            if (detach) teardown.add("the host retention Settings", detach);
            const withdrawAddresses = recorder ? options.auditAddressesReady?.(recorder.addresses) : undefined;
            if (withdrawAddresses) teardown.add("the host's switch for full addresses", withdrawAddresses);
            if (http.features?.includes("group-policy-v1")) {
              const withdraw = options.groupPermissionsReady?.();
              if (withdraw) teardown.add("the host's group permissions mark", withdraw);
            }
            directoryBarrier.assertCurrent();
            const withdrawDirectory = options.directoryReady?.(mountedDirectory);
            if (withdrawDirectory) teardown.add("the mounted directory control", withdrawDirectory);
            const withdrawAddress = options.webAddressReady?.(addressDecision);
            if (withdrawAddress) teardown.add("the mounted web-address participant", withdrawAddress);
            const withdrawMemberAddress = options.memberAddressReady?.(memberAddressDecision);
            if (withdrawMemberAddress) teardown.add("the mounted member-address participant", withdrawMemberAddress);
          } catch (err) {
            options.report(err instanceof HubStateError ? err.code : "service-unavailable", (err as Error).message);
            throw err;
          }
        },
        // M-3887 S3: just before this host restarts for an update; only while this server is live.
        announceRestart: (payload: { version: string; expectedBy: number }) => live() && memberServer ? memberServer.announceRestart(payload) : Promise.resolve(0),
        fence() {
          if (roomAssistant) void roomAssistant.close().catch(() => {}); // fence asks now; teardown retains any failed drain
          fenced = true;
          http.fenceAgents?.();
          directoryReads.fence();
          generation += 1;
          memberServer?.fence();
        },
        async close() {
          if (roomAssistant) void roomAssistant.close().catch(() => {});
          fenced = true;
          http.fenceAgents?.();
          directoryReads.fence();
          // Rejects while any step is unconfirmed; S1 keeps ownership and retries this close before any replacement.
          await teardown.run();
        },
        /** Test and diagnostics seams (not part of HubMountedService). */
        webAddress: () => web?.address() ?? null,
        memberAddress: () => memberServer?.address() ?? null,
        previewAddress: () => preview?.address() ?? null,
        audit,
      } as HubMountedService & Record<string, unknown>;
    } catch (err) {
      return fail(err);
    }
  };
  /**
   * The factory owns what a failed creation could not clean up (HubMount never received a service for it). The runtime
   * calls drain() when the Hub is switched off and when it stops: it retries that cleanup and rejects while it still
   * fails, so the leftover stays owned and reported instead of being forgotten.
   */
  const drain = async (): Promise<void> => {
    if (!unconfirmed) return;
    await unconfirmed.run();
    unconfirmed = null;
  };
  return Object.assign(createServer, { drain });
}

export type HubServerFactory = ReturnType<typeof createHubServerFactory>;

export function hubExternalLinks(addresses: HubWebAddresses) {
  return addresses.external.map(({ origin, verify }) => ({ origin, emailVerification: verify === "on" }));
}

export type { HubPerson };

/** The member-link features this Hub offers (exported so M-3125's negotiation test uses the real list, Fable #3925). */
export function hubLinkCapabilities(http: { roomAskerIdentityV1?: true; memberConnected?: unknown; memberReady?: unknown; agentIntroV1?:true; agentPicturesV1?: true; agentCharactersV1?: true; ownerManageV1?: true; features?: readonly string[] }): string[] {
  return [HUB_NO_REPLY_RECEIPT_CAPABILITY, HUB_SHARING_WAIT_CAPABILITY, HUB_QUESTION_CLOSE_CAPABILITY, HUB_QUESTION_WITHDRAW_CAPABILITY, ...HUB_OPTIONAL_CAPABILITIES, ...(http.features?.includes(HUB_PAIRING_NOTICE_REVIEW_CAPABILITY) ? [HUB_PAIRING_NOTICE_REVIEW_CAPABILITY] : []), ...(http.agentIntroV1 ? [HUB_AGENT_INTRO_CAPABILITY] : []), ...(http.agentPicturesV1 ? [HUB_AGENT_PICTURES_CAPABILITY,...(http.agentCharactersV1?[HUB_AGENT_CHARACTERS_CAPABILITY]:[])] : []), ...(http.features?.includes("personal-agents-v1") ? [HUB_ROOM_MENTION_FEEDBACK_CAPABILITY] : []), ...(http.features?.includes(HUB_FLEET_UPDATE_CAPABILITY) ? [HUB_FLEET_UPDATE_CAPABILITY] : []), HUB_ASKER_NAME_CAPABILITY, ...(http.features?.includes(HUB_DIRECT_POST_CAPABILITY)?[HUB_DIRECT_POST_CAPABILITY]:[]), ...(http.memberConnected ? [HUB_FLEET_INFO_CAPABILITY] : []), ...(http.memberReady ? [HUB_RECOMMENDATION_CAPABILITY] : []), ...(http.features?.includes(HUB_ROOM_ASK_CAPABILITY) ? [HUB_ROOM_ASK_CAPABILITY,HUB_ROOM_FILE_COUNT_CAPABILITY,HUB_ROOM_REPLIED_FILES_CAPABILITY,...(http.roomAskerIdentityV1?[HUB_ROOM_ASKER_IDENTITY_CAPABILITY]:[]),...(http.features.includes(HUB_ROOM_ANSWER_STATUS_CAPABILITY)?[HUB_ROOM_ANSWER_STATUS_CAPABILITY]:[]),...(http.features.includes(HUB_ROOM_CANNOT_ANSWER_CAPABILITY)?[HUB_ROOM_CANNOT_ANSWER_CAPABILITY]:[]),...(http.features.includes(HUB_ROOM_REACT_ACK_CAPABILITY)?[HUB_ROOM_REACT_ACK_CAPABILITY]:[]), ...(http.features.includes(HUB_ROOM_CONTEXT_CAPABILITY) ? [HUB_ROOM_CONTEXT_CAPABILITY,...(http.features.includes(HUB_ROOM_BRIEF_CAPABILITY)?[HUB_ROOM_BRIEF_CAPABILITY]:[])] : []), ...(http.features.includes(HUB_ROOM_POST_CAPABILITY) ? [HUB_ROOM_POST_CAPABILITY,HUB_ROOM_POST_FILES_CAPABILITY,...(http.features.includes(HUB_ROOM_MEMBERS_CAPABILITY)?[HUB_ROOM_MEMBERS_CAPABILITY]:[]),...(http.features.includes(HUB_ROOM_HISTORY_CAPABILITY)?[HUB_ROOM_HISTORY_CAPABILITY]:[])] : [])] : []), ...(http.ownerManageV1 ? [HUB_OWNER_MANAGE_CAPABILITY] : []), HUB_RESTART_NOTICE_CAPABILITY, ...(http.features?.includes(HUB_ACCESS_NOTICE_CAPABILITY) ? [HUB_ACCESS_NOTICE_CAPABILITY] : [])];
}
