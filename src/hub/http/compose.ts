import { RoomReplay } from "./room-replay.js";
import { sharedRoomFrame, type RoomDispatch } from "../rooms/room-frame.js";
import {AgentGateway} from "../gateway/server.js";
import { candidateReply } from "../people-resolve.js";
import { z } from "zod";
import { HubAudiencePolicy } from "../mcp/policy.js";
import { HubTestQuestions, HubTestRefusal } from "../test-questions.js";
import { HubUnansweredNotices } from "../rooms/unanswered-notice.js";
import { previewPageSchema } from "../preview-share-source.js";
import { createPreviewShareAccess } from "../preview-share-access.js";
import { clearExpiredPreviewShares, HubPreviewShares } from "../preview-shares.js";
import { HUB_PAIRING_NOTICE_REVIEW_CAPABILITY } from "../protocol.js";
import { AccessRequests, roomPerson } from "../access-requests.js";
import { HubDeviceGate } from "../device-gate/gate.js";
import { auditAddressOf, auditSourceOf } from "../audit/addresses.js";
import { createHubAuditSearch } from "../audit/search.js";
import { createHubAuditExport } from "../audit/export.js";
import { rolePersonLabel } from "../roles/audit-details.js";
import { hubDeviceCookieName, hubDevices, readNamedCookie, type HubDevice } from "../device-gate/devices.js";
import { HubEmail } from "../email/service.js";
import {HUB_ROOM_HISTORY_CAPABILITY} from "../room-history-model.js";
import { HUB_ROOM_REACT_ACK_CAPABILITY } from "../room-react-ack-model.js";
import { HubRoomAgentDiscovery } from "../room-agent-discovery.js";
import { roomDiscoverySupported } from "../room-agent-discovery-model.js";
import {HUB_ROOM_ANSWER_STATUS_CAPABILITY,HUB_ROOM_CANNOT_ANSWER_CAPABILITY} from "../room-answer-status-model.js";
import {HUB_ROOM_MEMBERS_CAPABILITY} from "../room-members-model.js";
import {HUB_ROOM_BRIEF_CAPABILITY} from "../room-brief-model.js";
import { HubAgentIntroTool } from "../agent-intro-tool.js";
import { HubPreviousAccess } from "../sharing-previous-access.js";
import { HubAgentIntros } from "../agent-intro.js";
import { PERSONAL_AGENT_RETIRED, PERSONAL_AGENT_RETIRED_MESSAGE } from "../../runtime-protocol.js";
import { HubAgentCatalogs } from "../agent-catalog.js";
import { HubAgentPictures } from "../agent-pictures.js";
import {hubAdminOverviewPermit} from "../roles/overview.js";
import { HUB_ROOM_CONTEXT_CAPABILITY } from "../room-context-model.js";
/**
 * AgEnD Hub P1, slice 3 (server side): S3's composition entry (docs/design/hub-composition.md §5 step 5, §6).
 *
 * `createHubHttp(deps)` → `{ handle, receive, close }` plus `HUB_HTTP_MIGRATIONS`. S5's server factory imports this file
 * lazily, only with `hub.enabled` on and the manifest sealed; nothing here runs on the ordinary off path.
 *
 * - `handle(req, res)` serves the Hub web listener (its own origin; never the fleet's):
 *   - `/hub/v1/*`, with methods enumerated per path;
 *   - the Hub workspace pages (`/`, `/web`, `/ui`, `/ui/hub*`), drawn Hub-only;
 *   - the Hub's lazy modules under `/ui/js/` and the app's public `/assets/`.
 *   Anything else returns false (the ordinary not-found is S5's). It reads exactly one cookie,
 *   `__Host-agend_hub_<hubId>`, and never a fleet cookie, bearer token or member credential.
 * - `receive(frame, link)` is S1's HubServer callback for an authenticated member link.
 * - `close()` forgets the links. S5 closes the DB.
 */
import { HubAdminDashboard } from "../admin-dashboard.js";
import { HubVersionRecommendations, HubRecommendationRefusal } from "../recommendations.js";
import { HubSessionLimitSettings, HubSessionLimitRefusal } from "../session-limits.js";
import { HubFleetUpdates, HubFleetUpdateRefusal } from "../fleet-updates.js";
import { HubFleetVersions } from "../fleet-versions.js";
import { HubGroupPolicyError } from "../group-policy/errors.js";
import { GROUP_POLICY_FEATURE, handleGroupHttp } from "../group-policy/admin-api.js";
import { handleHubDirectorySettingsHttp, HUB_DIRECTORY_SETTINGS_FEATURE, HUB_DIRECTORY_CA_FEATURE, HUB_DIRECTORY_EDITOR_FEATURE } from "../settings-directory-http.js";
import { handleHubSettingsHttp } from "../settings-api.js";
import { handleHubSelfUpdateHttp, HUB_SELF_UPDATE_FEATURE, recordHubUpdateOutcome } from "../self-update-api.js";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HUB_STREAM_LIMIT, StreamBudget, StreamTurns, retainedBytes } from "../stream-budget.js";
import type { RoomEvent } from "../rooms/types.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HubProtocolError, parseStrictJson, validated, uuid as uuidSchema, person as personSchema } from "../validation.js";
import { personKeyString } from "../identity.js";
import { causeOf, createLogLimiter, personTag, routePattern } from "../log-lines.js";
import { parsePersonPrefs, readPersonPrefs, writePersonPrefs } from "../person-prefs.js";
import { HubEnrolmentCodeLimit } from "../enrolment-code.js";
import type { HubMemberFrame, HubServerFrame, PersonKey } from "../types.js";
import type { HubLinkContext, HubOwnerOutcome } from "../server.js";
import type { HubOwnerRequest, HubOwnerResult } from "../owner-manage-model.js";
import type { HubDirectoryBrowserSessions } from "../settings-directory-runtime.js";
import type { Eligibility } from "../directory/types.js";
import type { PolicyGroupFacts } from "../directory/groups.js";
import { HubSessions, hubClearCookie, hubSetCookie, hubCookieName, HubDeviceRefusal } from "../sessions.js";
import { HubCatalogService, HubGrantNotLonger, exposureOf, grantOf, readDirectAccess, readExposure } from "../catalog.js";
import { HubGrantSearch } from "../grant-search.js";
import { HubPolicyService } from "../policy.js";
import { HubRoomsService, type HubRoomEntryView, type HubRoomListItem } from "../rooms.js";
import { HubRoomAdmin } from "../rooms/admin.js";
import { HubButtonRefusal } from "../answer-button-set.js";
import { HubGroupRooms, HubRoomRefusal, type RoomListener } from "../rooms/service.js";
import { HUB_ROOM_OFFICE_FEATURE, type RoomCharacter, type RoomOfficeLook } from "../rooms/office.js";
import { SHARE_MODULES } from "../../office-share-page.js";
import { HubDirectPosts, HUB_DIRECT_POST_CAPABILITY } from "../direct-posts.js";
import { directMessages, directRoomView, directUnread, directUnreadIn, markDirectRead } from "../rooms/direct-view.js";
import { DIRECT_PIN_ID } from "../direct-pins.js";
import { HubAttachmentRefused } from "../attachments/store.js";
import { HubQuotaService } from "../quota.js";
import { HubOwnerManage } from "../owner-manage.js";
import { projectGrantList } from "../grant-access.js";
import { countHubRequest } from "../../hub-stall-work.js";
import { HubCore, withHubCallback, withHubOperation, pairingOwnerByLogin, personFromRow, personFromString } from "./core.js";
import { createHubEligibilityRefresh } from "../eligibility-refresh.js";
import { HubSharingPaused, HubSharingService } from "../sharing.js";
import { HubOpenQuestionsLimit } from "../fairness.js";
import { HUB_HTTP_MIGRATIONS } from "./schema.js";
import type { HubHttpDeps, HubTxDatabase } from "./deps.js";
import { handleWebIconRequest } from "../../web-icons.js";
import { serveHubWorkspaceShell } from "../../web-api.js";
import { servePublicAsset } from "../../auth-api.js";
import { answerStaleAsset, assetHashMatches, assetsUnchanged, assetVersion, assetVersionMark, IMMUTABLE_PRIVATE, selectAssetRepresentation, takeAssetVersion, warmAssetVersion, type CompressedAsset } from "../../web-asset-version.js";
import { handleCompanyJoin, companyFlowCookie } from "../join/http.js";
import { CompanyJoinCodeRefusal, CompanyJoinLimit, CompanyJoinOfferPending } from "../join/service.js";
import { HubMemberAddressError } from "../settings-member-address-policy.js";
import { HubMcpDoor } from "../mcp/http.js";
import { explainPersonPermissions } from "../admin-person-permissions.js";

export { HUB_HTTP_MIGRATIONS };
/** S5's lazy entry (HubHttpEntry): this module itself — `createHubHttp` and `migrations`. */
export const migrations = HUB_HTTP_MIGRATIONS;
export type { HubHttpDeps, HubTxDatabase };

/** The Hub's lazy modules a Hub page may load (the fleet's /ui/js/ modules are never served here). */
/**
 * M-3533 R1: the Office drawing a room's office loads (hub-room-office.js's import(), never a static import): the share
 * page's modules but its own page — the same drawing a share link shows, read-only, no fleet read behind it.
 */
export const HUB_OFFICE_MODULES: readonly string[] = Object.freeze(SHARE_MODULES.filter(f => f !== "office-share-page.js"));
export const HUB_UI_MODULES = Object.freeze(["panel-hub.js", "hub-admin-manage.js", "hub-notifications-section.js", "hub-owner-pages.js", "hub-test-question.js", "hub-person.js", "hub-notify-keep.js", "hub-personal-agent-strings.js", "hub-client.js", "hub-strings.js", "hub-chat-store.js", "hub-chat-strings.js", "hub-quota.js", "hub-agent-intro.js", "hub-intro-notice.js", "hub-owner-strings.js", "hub-grant-strings.js", "hub-button-actions.js", "hub-preview.js", "hub-attachments.js",
  // #3298 S-89 (lazy; loaded only when the session says "group-policy-v1"): the welcome, Group permissions and their words.
  "hub-welcome.js", "hub-group-policy.js", "hub-group-strings.js", "hub-read-strings.js", "hub-quick-pairing.js", "hub-quick-strings.js", "hub-company-join.js", "hub-company-join-strings.js", "hub-this-hub.js", "hub-self-update.js", "hub-directory-notices.js", "hub-directory-notice-strings.js", "hub-directory-editor.js", "hub-directory-editor-strings.js",
  // Hub UX U2 (M-2932): the group-search picker (its own words inside), shared with B2's join-code scope.
  "hub-group-search.js", "hub-join-steps.js", "hub-grant-picker.js", "hub-subject-picker.js", "hub-policy-subjects.js",
  // B2: code management and the same-request Hub approval queue.
  "hub-enrolment-code.js", "hub-enrolment-code-strings.js", "hub-join-queue.js", "hub-join-approval.js", "hub-joincode-flow-strings.js", "hub-direct-regrant-strings.js", "hub-closed-chat-strings.js",
  // Hub rooms (hub-rooms-ux.md §§2,5): the rooms words (#3850) then the presence helper (pure, no DOM).
  "hub-room-strings.js", "hub-room-presence.js",
  // Hub rooms §12: unread counts and the Fleet desktop-notify rule (lazy; screens load it),
  // then the notifier that pings on @mention/answer/invitation.
  "hub-room-unread.js", "hub-room-notify.js",
  // Hub rooms, track U2 (dev-claude2; hub-rooms-split.md section 3): new room, room settings, members rail, invitations,
  // 管理 → 房間.
  "hub-room-new.js", "hub-room-purpose.js", "hub-room-new-strings.js", "hub-room-settings.js", "hub-room-owner-requests.js", "hub-room-owner-requests-strings.js", "hub-room-settings-strings.js", "hub-room-members.js", "hub-room-members-strings.js", "hub-invitations.js", "hub-invitations-strings.js", "hub-admin-rooms.js", "hub-admin-rooms-strings.js",
  // M-3092 (Hub rooms, track U): the conversation list, a room on the shared thread, its composer.
  "hub-room-list.js", "hub-room-thread.js", "hub-room-agent-strings.js", "hub-room-composer.js", "hub-popout.js", "hub-chat-split.js", "hub-assistant-admin.js", "hub-assistant-admin-strings.js", "hub-assistant-usage-strings.js",
  // M-3092 S-145: the list's favourites (the Fleet sidebar's #1664 rules; synced per person by the Hub).
  "hub-room-favorites.js",
  // M-3340: personal pins in a room (its list and 📌; the store keeps them in hub-room-thread.js).
  "hub-room-pins.js",
  // M-3533 R1: a room's office tab (the Office drawing itself is HUB_OFFICE_MODULES, loaded by its import()).
  "hub-room-office.js",
  // S-148: the working bar's words (#3857), shared by the room thread.
  "hub-room-working.js", "hub-room-current.js", "hub-room-waiting.js", "hub-room-silent.js", "hub-room-status.js", "hub-teams.js", "hub-teams-strings.js", "hub-roles.js", "hub-permissions-summary.js", "hub-ad-groups-note.js", "hub-roles-strings.js", "hub-role-view.js", "hub-role-forms.js", "hub-role-audit.js", "hub-audit-record.js", "hub-audit-words.js", "hub-audit-export.js", "hub-audit-notice.js", "hub-role-notices.js", "hub-room-search.js",
  // M-3137: Fleet versions (Connected fleets' columns and summary, the older-Fleet banner) with its own words.
  "hub-fleet-versions.js",
  // M-3162: Administration → Overview (the counts dashboard), its own words.
  "hub-admin-overview.js", "hub-preview-sharing.js", "hub-shared-links.js", "hub-ai-apps.js", "hub-ai-apps-strings.js", "hub-room-source.js", "hub-room-source-strings.js",
  // M-3592: Administration → Sign-in.
  "hub-session-limits.js", "hub-email.js", "hub-email-strings.js", "hub-email-unsubscribe.js",
  // M-3975: Administration → People search, and the people-search rule the pickers share.
  "hub-people-index.js", "hub-people-query.js", "hub-people-paste.js", "hub-people-choices.js",
  "hub-directory-check.js",   // M-4143: Administration → Check a person with the directory
  "hub-browsers.js",   // M-5838: registered browsers
  "hub-external-usage.js",   // M-5856: external-address monitoring panel
  "hub-person-permissions.js"]);   // S-300: … and what that person can do, from where (read only)
const BODY_LIMIT = 96 * 1024;
const UPLOADS_PER_SESSION = 2, UPLOADS_TOTAL = 8;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const API_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" } as const;
const BOOTSTRAP_HEADERS = { "Cache-Control": "private, no-store", Vary: "Cookie" } as const;
const BOOTSTRAP_MAX_BYTES = 1_048_576;
const BOOTSTRAP_LIMIT_MAX = 50;

export interface HubHttp {
  /** M-5838: the web listener asks this first, for every request and upgrade. */
  readonly deviceGate: HubDeviceGate;
  upgradeAgents?(req: IncomingMessage,socket:import("node:stream").Duplex,head:Buffer):Promise<void>;
  fenceAgents?():void;
  handle(req: IncomingMessage, res: ServerResponse): boolean;
  receive(frame: Exclude<HubMemberFrame, { type: "hello" }>, link: HubLinkContext): Promise<HubServerFrame | void>;
  close(): Promise<void>;
  /** Private retention root port; never a browser route or an authority source. */
  retainedContentRefs?(): readonly string[];
  /** M-4143: one tick of the background directory refresh (eligibility-refresh.ts); the server's timer calls it. */
  refreshEligibility?(): Promise<number>;
  /** M-4143: read one person's eligibility from the directory now (as the refresh would); true when eligible. Internal. */
  checkPerson?(person: PersonKey): Promise<boolean>;
  /** #5914: the shared preview links, for the preview address that opens them. */
  previewShares?: HubPreviewShares;
  /** M-4143: a definitive "not eligible" another Hub path got from the directory (marks the person; ends their sessions). Never throws. */
  recordIneligible?(person: PersonKey): void;
  /** M-4150: the person's kept directory answer (HubCore.keptEligibility), for checks outside this mount. */
  keptEligibility?(person: PersonKey): Promise<Eligibility>;
  /** M-4150 B: the person's kept AD group facts (HubCore.keptGroups), for checks outside this mount. */
  keptGroups?(person: PersonKey, nestedIds?: readonly string[]): Promise<PolicyGroupFacts>;
  memberClosed?(fleetId: string): void;
  memberConnected?(link: HubLinkContext): void;
  memberReady?(link: HubLinkContext): void;
  readonly agentIntroV1?: true;
  /** M-3533 R2b: this Hub takes shared agents' pictures (agent-pictures-v1); the room page draws them. */
  readonly agentPicturesV1?: true;
  /** M-3533 R2c: the agents' own characters ride the pictures report (agent-characters-v1). */
  readonly agentCharactersV1?: true;
  readonly roomAskerIdentityV1?: true;
  /** M-4183 S-317: a Fleet's owner-manage-v1 call, answered as its paired owner (HubOwnerManage). */
  owner(request: HubOwnerRequest, link: HubLinkContext): Promise<HubOwnerOutcome>;
  readonly ownerManageV1: true;
  /** #3298 S-89: what this Hub offers its pages ("group-policy-v1" only with deps.groupHttp). Presentation only. */
  readonly features: readonly string[];
  readonly directorySessions: HubDirectoryBrowserSessions;
}

class SignedOut extends Error {}
class HttpError extends Error { constructor(readonly status: number, readonly code: string) { super(code); } }
const STATUS: Record<string, number> = { invalid: 400, denied: 403, revoked: 403, "not-found": 404, conflict: 409, stale: 409, expired: 410,
  backpressure: 429, unavailable: 503, uncertain: 503, incompatible: 400 };

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, { ...API_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json" || req.headers["content-encoding"] !== undefined) throw new HttpError(415, "invalid");
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const part of req) {
    const b = Buffer.from(part as Buffer); bytes += b.length;
    if (bytes > BODY_LIMIT) { req.destroy(); throw new HttpError(413, "invalid"); }
    chunks.push(b);
  }
  const value = parseStrictJson(Buffer.concat(chunks), BODY_LIMIT);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HubProtocolError("invalid");
  return value as Record<string, unknown>;
}
/** The upload's name: X-File-Name, percent-encoded UTF-8, one path segment. */
function fileName(v: unknown): string {
  let name: string;
  try { name = typeof v === "string" && v.length <= 1024 ? decodeURIComponent(v) : ""; } catch { name = ""; }
  if (!name || Buffer.byteLength(name, "utf8") > 255 || /[\\/\u0000-\u001f\u007f]/.test(name) || name.startsWith(".") || name.trim() !== name) throw new HubProtocolError("invalid");
  return name;
}
/** A raw request body, never decoded, cut off past `limit` bytes. */
async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (req.headers["content-encoding"] !== undefined) throw new HttpError(415, "invalid");
  const declared = req.headers["content-length"];
  if (declared !== undefined && (!/^\d{1,10}$/.test(declared) || Number(declared) > limit)) { req.resume(); throw new HttpError(413, "too-large"); }
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const part of req) {
    const b = Buffer.from(part as Buffer); bytes += b.length;
    if (bytes > limit) { req.destroy(); throw new HttpError(413, "too-large"); }
    chunks.push(b);
  }
  if (bytes === 0) throw new HubProtocolError("invalid");
  return Buffer.concat(chunks);
}
async function readOneClick(req: IncomingMessage): Promise<void> {
  const contentType = String(req.headers["content-type"] ?? "");
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded" && type !== "multipart/form-data") throw new HttpError(415, "invalid");
  const bytes = await readRaw(req, 2048);
  let form: FormData;
  try { form = await new Response(Uint8Array.from(bytes), { headers: { "Content-Type": contentType } }).formData(); }
  catch { throw new HubProtocolError("invalid"); }
  const fields = [...form.entries()];
  if (fields.length !== 1 || fields[0]![0] !== "List-Unsubscribe" || fields[0]![1] !== "One-Click") throw new HubProtocolError("invalid");
}
const str = (v: unknown, max = 256): string => { if (typeof v !== "string" || !v || v.length > max) throw new HubProtocolError("invalid"); return v; };
const uuid = (v: unknown): string => { if (typeof v !== "string" || !UUID.test(v)) throw new HubProtocolError("invalid"); return v; };
const int = (v: unknown): number => { const n = typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : v; if (!Number.isSafeInteger(n) || (n as number) < 0) throw new HubProtocolError("invalid"); return n as number; };

/** Build S3's HTTP handler and member receiver over S5's deps. `sql` is S5's `hubTxDatabase`. */
/** M-3955: open event streams per sign-in session (see streamSlot). */
export const STREAMS_PER_SESSION = 4;

export function createHubHttp(deps: HubHttpDeps, sql: HubTxDatabase): HubHttp {
  let closed = false;
  const teamFactory = deps.teams;
  // Keep the caller's other dependency reads live, without installing Team state on its shared object.
  const mountedDeps: HubHttpDeps = teamFactory ? Object.create(deps) : deps;
  const core = new HubCore(mountedDeps, sql, () => !closed);
  // An optional query accelerator only. Build once at mount, including on
  // existing Hubs, without raising the schema floor for older readers.
  core.atomic(db => db.exec(`CREATE INDEX IF NOT EXISTS hub_direct_pending ON hub_messages(exposure_id,created_at)
    WHERE answer_id IS NULL AND stage IN ('queued','delivered','consumed')`));
  const eligibilityRefresh = createHubEligibilityRefresh(core, deps.log);
  const teams = teamFactory?.(core);
  if (teams) Object.defineProperties(mountedDeps, {
    roomTeams: { value: teams }, roomTeamCandidates: { value: teams.candidates.bind(teams) },
  });
  const intros = new HubAgentIntros(core);
  const introTool = new HubAgentIntroTool(core);
  const sharing = new HubSharingService(core);
  const sessionLimits = new HubSessionLimitSettings(core);
  const email = deps.emailKey ? new HubEmail(core, deps.emailKey) : undefined;
  const deviceGate = new HubDeviceGate(core, email), gated = !!deps.config.deviceGates?.length;   // M-5838
  // M-4079: every refused /hub/v1 request gets one line (repeats folded per route, code and person), and who asked is
  // the person this request was signed in as (recorded when signedIn() succeeds; never a second session read here).
  const refusalLog = createLogLimiter((level, message, meta) => deps.log?.(level, message, meta));
  const askedBy = new WeakMap<IncomingMessage, PersonKey>();
  /** M-4079: a grant, revoke, stop or share outcome — ids, kinds, counts and who acted (a person tag); never names or content. */
  const outcome = (message: string, meta: Record<string, unknown>, req?: IncomingMessage) => {
    const by = personTag(req ? askedBy.get(req) : undefined);
    refusalLog("info", message, { ...meta, ...(by ? { by } : {}) }, JSON.stringify(meta));
  };
  const sessions = new HubSessions(core), catalog = new HubCatalogService(core, publishSharingSettlement), policy = new HubPolicyService(core, deps.log);
  const grantSearch = new HubGrantSearch(core);
  const auditSearch = deps.auditRecord?.recorder ? createHubAuditSearch({
    recorder: deps.auditRecord.recorder, now: () => core.now(), require: ctx => core.management(ctx, "audit.view"),
    administrator: ctx => core.management(ctx, "hub.admin"),
    name: person => core.readAtomic(db => rolePersonLabel(db, person)),
    note: (ctx, person, result, filters) => core.atomic((_db, tx) => deps.audit.append(tx, { id: randomUUID(), sequence: 0, at: core.now(), requestId: ctx.requestId, actor: { kind: "person", person }, action: "audit.search", result, policyVersion: 0, reasonCode: filters })),
  }) : null;
  const auditExport = deps.auditRecord?.recorder && deps.auditRecord.home ? createHubAuditExport({
    recorder: deps.auditRecord.recorder, home: deps.auditRecord.home, now: () => core.now(),
    administrator: ctx => core.management(ctx, "hub.admin"),
    stuck: code => deps.log?.("warn", "an audit export could not be deleted; trying again", { code }),
    // Both rights: to read the record, and to take it out. Without roles nobody has the second one.
    require: async ctx => { if (!deps.management) throw new HubProtocolError("denied"); return [await core.management(ctx, "audit.view"), await core.management(ctx, "audit.export")]; },
    note: (ctx, person, step, result, reason) => core.atomic((_db, tx) => deps.audit.append(tx, { id: randomUUID(), sequence: 0, at: core.now(), requestId: ctx.requestId, actor: { kind: "person", person }, action: { requested: "audit.export-requested", completed: "audit.export-completed", downloaded: "audit.export-downloaded", cancelled: "audit.export-cancelled" }[step], result, policyVersion: 0, ...(reason ? { reasonCode: reason } : {}) })),
  }) : null;
  // S-345: the intro comes from hub_agent_intros only (agent-intro-v1); the agent catalog is never reported.
  const ownerIntro=(e:{id:string;fleetId:string|null},batchDb?:Parameters<typeof intros.projection>[1],_state?:unknown)=>intros.projection(e.id,batchDb);

  const rooms = new HubRoomsService(core, policy);
  const tests: HubTestQuestions = new HubTestQuestions(core, policy, { link: id => rooms.linkOf(id), send: (id, frame) => deps.transport()?.send(id, frame), wake: link => flushSoon(link) });
  const replay = new RoomReplay(() => core.now());
  const groupRooms = new HubGroupRooms(core, deps.roomOffice === true, replay);
  const unansweredNotices = new HubUnansweredNotices(core, (fleetId, frame) => deps.transport()?.send(fleetId, frame));
  groupRooms.onAnswersChanged = () => unansweredNotices.changed();
  const previewShares = deps.previewShares;
  const previewPolicy: HubAudiencePolicy | undefined = previewShares && new HubAudiencePolicy(core, () => previewLinks?.tidy(true), "previewShares");
  const previewLinks: HubPreviewShares | undefined = previewShares && previewPolicy && new HubPreviewShares(core, previewShares.key, createPreviewShareAccess(core, previewPolicy, {
    direct: (ctx, room, answer) => rooms.previewShareOpen(ctx, room, answer),
    group: (ctx, room, answer) => groupRooms.previewShareOpen(ctx, room, answer),
  }));
  const directPosts=new HubDirectPosts(core,(roomId,asker,id)=>{
    if(id){groupRooms.publish({type:"message.added",roomId,data:{roomId,messageId:id},audiencePerson:asker});groupRooms.publish({type:"unread.changed",roomId,data:{roomId},audiencePerson:asker});}
    else groupRooms.publish({type:"room.changed",roomId,data:{roomId},audiencePerson:asker});
  });
  /**
   * M-3596: a 1:1 room's agent as its asker sees it. The room's own presence (offline, paused, held) wins; on a current link
   * the agent's reported state (agent.state: working, or paused with a reason) says whether it is busy right now.
   */
  const directPresence = (exposureId: string, batchDb?: Parameters<typeof rooms.presence>[1]): ReturnType<typeof rooms.presence> => {
    const own = rooms.presence(exposureId, batchDb);
    if (own !== "idle") return own;
    const reported = groupRooms.agents.presence(exposureId, batchDb).presence;
    return reported === "working" || reported === "paused" ? reported : own;
  };
  /** #5946: the result of an agent's last test question, for its owner. */
  const testOf = (id: string, db: Parameters<typeof tests.view>[0]) => { const row = readExposure(db, id), test = row && tests.view(db, row); return test ? { test } : {}; };
  // S-346 F5: every direct row of a rooms list in one transaction (presence, intro, quota) with the unread counts batched.
  const directRows = (view: Awaited<ReturnType<typeof rooms.listAuthorized>>) => view.rooms.length === 0 ? [] : core.atomic(db => {
    const unread = directUnreadIn(db, view.rooms.filter(room => room.state === "active").map(room => room.id));
    return projectGrantList(view.grantProof, proof => view.rooms.map(room => ({ ...directRoomView(room, directPresence(room.exposureId, db), room.state === "active" ? unread.get(room.id) ?? 0 : 0,
      intros.projection(room.exposureId, db), groupRooms.agents.reported(room.exposureId)), ...quota.roomProjection(room, proof, db) })));
  });
  const mcp = new HubMcpDoor(core,sessions,{groups:groupRooms,direct:rooms,catalog});
  const gateway=new AgentGateway(core,mcp.auth,groupRooms);
  const invitations = deps.roomInvitations?.(core, groupRooms.invitationHost());
  const access = new AccessRequests(core, catalog);
  // One Needs you item opens the whole owner inbox. No request text or URL crosses the member link.
  const ACCESS_WALK_BATCH = 32;
  const ACCESS_RECOVERY_SWEEP_MS = 15 * 60_000;
  const accessLinks = new Map<string, HubLinkContext>();
  const accessOwnerExpiry = new Map<string, number>();
  const sent = new WeakMap<HubLinkContext, string>();
  let accessTimer: ReturnType<typeof setTimeout> | null = null;
  let accessBatchTimer: ReturnType<typeof setTimeout> | null = null;
  let accessArmedAt: number | null = null;
  let accessWalkQueue: string[] = [];

  const clearAccessTimers = () => {
    if (accessTimer) { clearTimeout(accessTimer); accessTimer = null; }
    if (accessBatchTimer) { clearTimeout(accessBatchTimer); accessBatchTimer = null; }
    accessArmedAt = null;
    accessWalkQueue = [];
  };
  const pruneDisconnectedAccessOwners = () => {
    if (accessOwnerExpiry.size === 0) return;
    const connectedOwners = new Set<string>();
    for (const link of accessLinks.values()) connectedOwners.add(personKeyString(link.owner));
    for (const owner of accessOwnerExpiry.keys()) if (!connectedOwners.has(owner)) accessOwnerExpiry.delete(owner);
  };
  const armAccessTimer = () => {
    if (closed || !live() || accessLinks.size === 0) {
      if (accessTimer) { clearTimeout(accessTimer); accessTimer = null; }
      accessArmedAt = null;
      return;
    }
    pruneDisconnectedAccessOwners();
    const now = core.now();
    let earliest: number | null = null;
    for (const exp of accessOwnerExpiry.values()) if (earliest === null || exp < earliest) earliest = exp;
    const targetAt = earliest !== null
      ? Math.min(now + ACCESS_RECOVERY_SWEEP_MS, Math.max(now, earliest))
      : now + ACCESS_RECOVERY_SWEEP_MS;
    if (accessTimer && accessArmedAt !== null && accessArmedAt === targetAt) return;
    if (accessTimer) clearTimeout(accessTimer);
    accessArmedAt = targetAt;
    accessTimer = setTimeout(() => {
      accessTimer = null;
      accessArmedAt = null;
      if (closed || !live()) return;
      refreshAccess();
    }, Math.max(0, targetAt - now));
    accessTimer.unref?.();
  };
  const refreshAccessSlice = (fleetIds: string[]) => {
    if (closed || !live()) return;
    const active: Array<[string, HubLinkContext, string]> = [];
    const owners = new Set<string>();
    for (const fleetId of fleetIds) {
      const link = accessLinks.get(fleetId);
      if (!link) continue;
      if (!link.current()) { accessLinks.delete(fleetId); continue; }
      const owner = personKeyString(link.owner);
      active.push([fleetId, link, owner]);
      owners.add(owner);
    }
    if (!active.length) return;
    try {
      const firstByOwner = new Map<string, { id: string; since: number } | undefined>();
      core.atomic(db => {
        const now = core.now();
        const firstStmt = db.prepare("SELECT id,created AS since FROM hub_access_requests WHERE owner=? AND state='pending' AND expires>? ORDER BY created,id LIMIT 1");
        const nextExpStmt = db.prepare("SELECT MIN(expires) AS next FROM hub_access_requests WHERE owner=? AND state='pending' AND expires>?");
        for (const owner of owners) {
          const first = firstStmt.get(owner, now) as { id: string; since: number } | undefined;
          firstByOwner.set(owner, first);
          const next = (nextExpStmt.get(owner, now) as { next: number | null } | undefined)?.next ?? null;
          if (next !== null) accessOwnerExpiry.set(owner, next);
          else accessOwnerExpiry.delete(owner);
        }
      });
      const transport = deps.transport();
      if (!transport) return;
      for (const [fleetId, link, owner] of active) {
        if (!link.current()) { accessLinks.delete(fleetId); continue; }
        const first = firstByOwner.get(owner);
        const key = first?.id ?? "";
        if (sent.get(link) === key) continue;
        sent.set(link, key);
        void transport.send(fleetId, { v: 1, type: "access.pending", linkEpoch: link.linkEpoch, requestId: randomUUID(),
          payload: { first: first ?? null } }).catch(() => sent.delete(link));
      }
    } catch {
      for (const [, link] of active) sent.delete(link);
    }
  };
  const drainAccessWalk = () => {
    if (closed || !live()) { accessWalkQueue = []; return; }
    const slice = accessWalkQueue.splice(0, ACCESS_WALK_BATCH);
    if (slice.length) refreshAccessSlice(slice);
    if (accessWalkQueue.length > 0) {
      if (!accessBatchTimer) {
        accessBatchTimer = setTimeout(() => {
          accessBatchTimer = null;
          drainAccessWalk();
        }, 0);
        accessBatchTimer.unref?.();
      }
    } else {
      armAccessTimer();
    }
  };
  const refreshAccess = (scope?: { fleetId?: string; owner?: string; requestId?: string }) => {
    if (closed || !live()) return;
    if (accessLinks.size === 0) {
      accessOwnerExpiry.clear();
      armAccessTimer();
      return;
    }
    let targets: string[];
    if (scope?.fleetId) {
      targets = accessLinks.has(scope.fleetId) ? [scope.fleetId] : [];
    } else {
      let targetOwner = scope?.owner;
      if (!targetOwner && scope?.requestId) {
        try {
          targetOwner = (core.atomic(db => db.prepare("SELECT owner FROM hub_access_requests WHERE id=?").get(scope.requestId)) as { owner: string } | undefined)?.owner;
        } catch { targetOwner = undefined; }
      }
      targets = [];
      for (const [fleetId, link] of accessLinks) {
        if (targetOwner && personKeyString(link.owner) !== targetOwner) continue;
        targets.push(fleetId);
      }
    }
    if (!targets.length) { armAccessTimer(); return; }
    if (targets.length <= ACCESS_WALK_BATCH && accessWalkQueue.length === 0) {
      refreshAccessSlice(targets);
      armAccessTimer();
      return;
    }
    const existing = new Set(accessWalkQueue);
    for (const id of targets) if (!existing.has(id)) { existing.add(id); accessWalkQueue.push(id); }
    drainAccessWalk();
  };
  const roomAgentRequests = deps.roomAgentRequests?.(core, groupRooms.invitationHost());
  const roomDiscovery = core.atomic(roomDiscoverySupported) ? new HubRoomAgentDiscovery(core) : null;
  const roomAdmin = new HubRoomAdmin(core, event => groupRooms.publish(event), id => { groupRooms.assistant.forget(id); groupRooms.agents.sweep(id); }, (roomId, postIds) => groupRooms.emitUpdatedPosts(roomId, postIds));
  const quota = new HubQuotaService(core);
  const fleetVersions = new HubFleetVersions(core);
  const agentCatalogs = new HubAgentCatalogs(core);
  // M-3533 R2a: a room office draws each shared agent in its owner's colour and emoji, from the owner's catalog rows.
  // M-3533 R2b: and its pictures (the sidebar's disc, the identity card's portrait) as its Fleet last reported them.
  const agentPictures = new HubAgentPictures(core);
  groupRooms.looks = (fleetId, batchDb, state) => {
    const report = agentCatalogs.reportOf(fleetId, batchDb, state), pictures = agentPictures.looksOf(fleetId, batchDb, state);
    if (!report && !pictures.size) return null;
    const out = new Map<string, RoomOfficeLook>(report ? report.catalog.agents.filter((a) => a.exposure && a.avatar).map((a) => [a.exposure!.id, { color: a.avatar!.color, emoji: a.avatar!.emoji }]) : []);
    for (const [id, p] of pictures) if (p.disc || p.portrait || p.character) out.set(id, { ...(out.get(id) ?? { color: null, emoji: null }), ...(p.disc ? { disc: p.disc } : {}),
      ...(p.portrait ? { portrait: p.portrait } : {}), ...(p.character ? { character: p.character as RoomCharacter } : {}) });
    return out;
  };
  groupRooms.pictureFile = (sha256) => agentPictures.file(sha256);
  agentPictures.changed = (ids) => { if (live()) groupRooms.lookChanged(ids); };
  agentPictures.start();
  const previousAccess = new HubPreviousAccess(core, agentCatalogs);
  // M-4183 S-317: owner-manage-v1, a Fleet managing its own shared agents as its paired owner, through these services.
  const ownerManage = new HubOwnerManage({ core, catalog, grantSearch, sharing, previousAccess, quota, intros,
    activity: (ctx, id, record) => rooms.activity(ctx, id, record), rooms: groupRooms, ...(roomDiscovery ? { roomDiscovery } : {}),
    sharingChanged: id => groupRooms.agents.publicationChanged(undefined, id), tests });
  const recommendations = new HubVersionRecommendations(core, fleetVersions);
  const fleetUpdates = new HubFleetUpdates(core, fleetVersions, recommendations);
  const dashboard = new HubAdminDashboard(core, fleetVersions, recommendations);
  const uiDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "ui");
  warmAssetVersion();
  // S-346 F15 + M-4849 W1-4/W1-5: /ui/js modules from memory, keyed by file and mtime (an update replacing a file is read
  // again), with sha256 (versioned integrity), strong ETag, and lazily pre-compressed br/gzip representations.
  const uiModules = new Map<string, { mtimeMs: number; size: number; sha256: string; asset: CompressedAsset }>();
  const uiModule = (file: string) => {
    const path = join(uiDir, file), stat = statSync(path), known = uiModules.get(file);
    if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return known;
    const body = readFileSync(path), digest = createHash("sha256").update(body).digest();
    const entry = { mtimeMs: stat.mtimeMs, size: stat.size, sha256: digest.toString("hex"), asset: { raw: body, baseEtag: `"${digest.toString("base64url")}"` } };
    uiModules.set(file, entry); return entry;
  };
  const live = () => !closed && core.live();
  /** M-4225: the person/team search and pasted lists in Allow someone (needs the grant directory on the AD GUID profile). */
  const grantSubjectsOffered = () => !!deps.grantDirectory && deps.directory.groupPolicy === "ad-direct-guid"
    && typeof deps.directory.searchPolicyGroups === "function" && typeof deps.directory.searchGrantPeople === "function"
    && typeof deps.directory.resolvePolicyGroup === "function" && typeof deps.directory.readPolicyGroups === "function";
  /** Upload bodies being read now, per session and in all (each up to the file limit in memory). */
  const uploading = new Map<string, number>(); let uploadingTotal = 0;
  /** Each open event stream's end, with the sign-in session it belongs to. */
  const streams = new Map<() => void, string>();
  // M-3955 (Fable): at most STREAMS_PER_SESSION open event streams (rooms and notices alike) per sign-in session. A page
  // opens one per tab. A stream's message projection is not charged to the session's polling allowance, so this bounds
  // how far one session's events fan out, and keeps one person from taking the Hub-wide allowance. Past it a new stream is
  // refused (backpressure; the page retries), never by closing an older one (two tabs would take turns closing each other).
  const sessionStreams = new Map<string, number>();
  const streamSlot = (sessionId: string): (() => void) => {
    const open = sessionStreams.get(sessionId) ?? 0;
    if (open >= STREAMS_PER_SESSION) throw new HubProtocolError("backpressure");
    sessionStreams.set(sessionId, open + 1);
    let released = false;
    return () => {
      if (released) return; released = true;
      const left = (sessionStreams.get(sessionId) ?? 1) - 1;
      if (left > 0) sessionStreams.set(sessionId, left); else sessionStreams.delete(sessionId);
    };
  };

  const budget = new StreamBudget();
  const projections = new StreamTurns("projection"), heartbeats = new StreamTurns("heartbeat");
  const sizes = new WeakMap<RoomDispatch, number>();
  const eventSize = (event: RoomEvent, dispatch?: RoomDispatch) => {
    if (!dispatch || event !== dispatch.event) return retainedBytes(event);
    const size = sizes.get(dispatch) ?? retainedBytes(event);
    sizes.set(dispatch, size);
    return size;
  };
  /** M-5831: this Hub's build, for a page that asks (`build=1`) as its stream opens. Nothing while its files don't match it. */
  const buildEvent = (query: URLSearchParams): string => {
    if (query.get("build") !== "1") return "";
    try { return assetsUnchanged() ? `event: build\ndata: ${JSON.stringify({ v: assetVersion() })}\n\n` : ""; } catch { return ""; }
  };
  const beat = (signal: AbortSignal, work: () => void, close: () => void) => {
    let pending = false;
    const timer = setInterval(() => {
      if (pending) return;
      pending = true;
      void heartbeats.run(signal, async () => { withHubCallback("hub.sse.heartbeat", work); })
        .catch(close).finally(() => { pending = false; });
    }, 15_000);
    timer.unref();
    return timer;
  };

  /** One API request: method and path enumerated, mutations same-origin with the session's CSRF token. */
  async function api(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): Promise<void> {
    const method = req.method ?? "GET";
    if (!live()) throw new HubProtocolError("unavailable");
    const ctx = sessions.context(req);
    const mutation = method !== "GET" && method !== "HEAD";
    if (mutation && !sessions.sameOrigin(req)) throw new HttpError(403, "cross-site");
    /** A session for this request (the second check after the body re-runs it inside each service call). */
    const signedIn = () => { const s = sessions.session(ctx.token); if (!s) throw new SignedOut(); askedBy.set(req, s.person); return s; };
    const csrf = () => { const s = signedIn(); if (!sessions.csrfOk(req, s.token)) throw new HttpError(403, "csrf"); return s; };
    const body = async () => { const b = await readBody(req); if (!live()) throw new HubProtocolError("unavailable"); return b; };
    const guard = async <T>(work: () => Promise<T>): Promise<T> => {
      try { return await work(); } catch (e) { if (e instanceof HubProtocolError && e.code === "revoked" && !sessions.session(ctx.token)) throw new SignedOut(); throw e; }
    };
    // M-4395: a direct room's pins as its asker sees them now — all of them through one read of the room (readPinned:
    // both people and the grant re-checked once for the set), each left out when the room no longer shows it (removed,
    // past retention, or gone).
    const directPinsView = async (roomId: string, displayName: string) => {
      const pins = await guard(() => rooms.directPins(ctx, roomId));
      if (!pins.length) return [];
      const page = await guard(() => rooms.readPinned(ctx, roomId, pins.map((p) => p.messageId)));
      const shown = new Map(directMessages(page.room, page.entries, displayName).map((x) => [x.id, x]));
      return pins.flatMap((pin) => { const message = shown.get(pin.messageId); return message && !message.removed ? [{ messageId: pin.messageId, pinnedAt: pin.pinnedAt, message }] : []; });
    };
    const m = (re: RegExp) => re.exec(path);
    if (previewShares && previewPolicy && previewLinks && (path === "/hub/v1/preview-shares" || path.startsWith("/hub/v1/preview-shares/") ||
        path === "/hub/v1/admin/preview-shares" || path.startsWith("/hub/v1/admin/preview-shares/"))) {
      const admin = path.startsWith("/hub/v1/admin/");
      const suffix = path.split("/preview-shares")[1];
      const exactId = /^\/([0-9a-f]{8})$/.exec(suffix ?? "");
      if (query.size) throw new HubProtocolError("invalid");
      if (mutation) csrf(); else signedIn();
      if (admin && suffix === "/settings" && method === "GET") return send(res, 200, await guard(() => previewPolicy.settings(ctx)));
      if (admin && suffix === "/settings" && method === "PUT") {
        const input = await body();
        return send(res, 200, await guard(() => previewPolicy.save(ctx, input)));
      }
      if (admin && (suffix === "/search" || suffix === "/resolve") && method === "POST") {
        const input = await body();
        return send(res, 200, suffix === "/search" ? await guard(() => previewPolicy.search(ctx, input)) : await guard(() => previewPolicy.resolve(ctx, input)));
      }
      if ((method === "GET" && suffix === "") || (method === "DELETE" && exactId)) {
        const actor = admin ? await guard(() => ctx.requireAdmin()) : null;
        const person = admin ? null : await guard(() => ctx.requirePerson());
        const owner = person && personKeyString(person);   // null: an administrator, everyone's
        if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
        if (method === "GET") {
          let canShare = false;
          if (person && previewPolicy.read().enabled) {
            try { await previewPolicy.authorize(person, () => ctx.isCurrent?.() === true); canShare = true; }
            catch (error) { if (!(error instanceof HubProtocolError)) throw error; }
          }
          if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
          return send(res, 200, { shares: previewLinks.list(owner), canShare, maxMinutes: previewPolicy.read().maxMinutes, ...(admin ? { origin: previewShares.origin } : {}) });
        }
        const id = exactId![1]!;
        const directoryActor = person ?? (actor?.kind === "directory" ? actor.person : null);
        core.atomic((db, tx) => {
          if (!previewLinks.stop(db, id, owner)) throw new HubProtocolError("not-found");
          core.audit(tx, {
            requestId: ctx.requestId, actor: directoryActor ? { kind: "person", person: directoryActor } : { kind: "local-host" },
            action: "preview-share.stopped", result: "completed", reasonCode: id,
          });
        });
        return send(res, 200, { ok: true });
      }
      if (!admin && method === "POST" && suffix === "") {
        const input = validated(z.strictObject({
          kind: z.enum(["direct", "group"]), room: uuidSchema, answer: z.string().max(43),
          page: previewPageSchema, minutes: z.number().int(),
        }), await body());
        const session = signedIn();
        const who = await guard(() => ctx.requirePerson());
        const owner = personKeyString(who);
        const permit = await guard(() => previewPolicy.authorize(who, () => ctx.isCurrent?.() === true));
        const prepare = input.kind === "group"
          ? await guard(() => groupRooms.preparePreviewShare(ctx, input.room, input.answer, input.page))
          : await guard(() => rooms.preparePreviewShare(ctx, input.room, input.answer, input.page));
        const output = core.atomic((db, tx) => {
          if (ctx.isIdentityCurrent?.(who, session.sessionId) !== true) throw new HubProtocolError("revoked");
          if (input.minutes > (previewPolicy.read().maxMinutes ?? 0)) return { ok: false, error: "duration", code: "duration" } as const;
          const source = prepare(db);
          const result = previewLinks.create(db, { owner, sharer: session.displayName, kind: input.kind, room: input.room, ...source }, input.minutes);
          if (!result.ok) return { ...result, code: result.error };
          core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: who },
            action: "preview-share.created", result: "completed", reasonCode: result.share.id });
          return { ok: true, share: result.share, url: `${previewShares.origin}/p/${result.token}` } as const;
        }, permit);
        return send(res, output.ok ? 201 : 400, output);
      }
      throw new HttpError(405, "method");
    }
    if (email && path === "/hub/v1/email/unsubscribe") {
      if (method !== "POST") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      email.unsubscribe((await body()).token);
      return send(res, 200, { ok: true });
    }
    if (email && (path === "/hub/v1/admin/email" || path === "/hub/v1/admin/email/test")) {
      const test = path.endsWith("/test");
      if (test ? method !== "POST" : method !== "GET" && method !== "PUT") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      if (mutation) csrf(); else signedIn();
      const input = method === "PUT" ? await body() : undefined;
      const permit = await guard(() => core.management(ctx, "hub.admin"));
      if (test) {
        const person = signedIn().person;
        return send(res, 200, await email.test(personKeyString(person), permit));
      }
      return send(res, 200, { ...email.admin(permit, method === "PUT" ? { input, actor: permit.actor.kind === "directory" ? { kind: "person", person: permit.actor.person } : { kind: "local-host" } } : undefined), ...(gated ? { deviceGates: true } : {}) });
    }
    if (email && path === "/hub/v1/me/email") {
      if (method !== "GET" && method !== "PUT" && method !== "PATCH") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      if (mutation) csrf(); else signedIn();
      const input = mutation ? await body() : undefined;
      const person = await guard(() => ctx.requirePerson());
      const fence = { assertCurrent() { if (ctx.isCurrent?.() !== true) throw new SignedOut(); } };
      if (method === "PATCH") {
        email.language(personKeyString(person), fence, input?.lang);
        return send(res, 200, { ok: true });
      }
      return send(res, 200, email.preferences(personKeyString(person), fence, input));
    }
    // M-5856: external-address usage monitoring & Hub-wide hourly verification-code cap (admin only).
    if (path === "/hub/v1/admin/external-usage" || path === "/hub/v1/admin/external-usage/cap") {
      const setCap = path.endsWith("/cap");
      if (setCap ? method !== "PUT" : method !== "GET") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      if (setCap) csrf(); else signedIn();
      const input = setCap ? await body() : undefined;
      const permit = await guard(() => core.management(ctx, "hub.admin"));
      if (setCap) {
        if (!email) throw new HttpError(404, "not-found");
        if (!input || Object.keys(input).length !== 1 || !("capPerHour" in input)) throw new HubProtocolError("invalid");
        const person = signedIn().person;
        email.setExternalCodeCap(permit, input.capPerHour, (tx, cap) => {
          core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person }, action: "device.cap-updated", result: "completed", reasonCode: String(cap) });
        });
      } else {
        permit.assertCurrent();
      }
      return send(res, 200, { ...deviceGate.externalUsageReport(), canEditCap: !!email });
    }
    // M-5838: browsers registered at a gated external address: a person's own, and everyone's for an administrator.
    const browser = /^\/hub\/v1\/(me|admin)\/browsers(?:\/([^/]+))?$/.exec(path);
    if (browser) {
      const all = browser[1] === "admin", id = browser[2] === undefined ? null : uuid(browser[2]);
      if (method !== (id ? "DELETE" : all ? "POST" : "GET")) throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      if (mutation) csrf(); else signedIn();
      const q = all && !id ? (await body()).q : "";
      if (typeof q !== "string" || q.length > 64) throw new HubProtocolError("invalid");
      const permit = all ? await guard(() => core.management(ctx, "hub.admin")) : null, person = await guard(() => ctx.requirePerson()), mine = deviceGate.current(req)?.id;
      const row = (d: HubDevice) => ({ id: d.id, address: d.origin, browser: d.browser, registeredAt: d.createdAt, usedAt: d.usedAt, current: d.id === mine });
      const answer = core.atomic((db, tx) => {
        permit?.assertCurrent();
        if (ctx.isCurrent?.() !== true) throw new SignedOut();
        if (id) {
          const gone = hubDevices.end(db, id, all ? "administrator" : "person", core.now(), all ? undefined : person);
          if (!gone) throw new HttpError(404, "not-found");
          core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person }, action: "device.removed", result: "completed", reasonCode: gone.id });
          return { ok: true };
        }
        if (!all) return { browsers: hubDevices.ofPerson(db, person, core.now()).map(row) };
        const found = hubDevices.all(db, q, 100, core.now()), { recent, unknownNames, limitsFullAt } = deviceGate.failures;
        return { browsers: found.rows.map(d => ({ ...row(d), name: d.name, login: d.login })), more: found.more, unknownNames, limitsFullAt, failed: recent.map(f => ({ at: f.at, login: f.login, address: f.origin, reason: f.reason })) };
      });
      if (id) {
        // Its open pages hear it now rather than at their next heartbeat: the connection ends, and the next one is refused.
        const signedOut = new Set(core.atomic(db => hubDevices.sessionsOf(db, id)));
        for (const [close, session] of [...streams]) if (signedOut.has(session)) close();
      }
      return send(res, 200, answer);
    }
    if (/^\/hub\/v1\/me\/personal-agent(?:\/|$)/.test(path)) {
      return send(res, 410, { code: PERSONAL_AGENT_RETIRED, message: PERSONAL_AGENT_RETIRED_MESSAGE });
    }
    if (path === "/hub/v1/me/fleets") {
      if (method !== "GET") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      signedIn(); const owner = await guard(() => ctx.requirePerson());
      return core.atomic(db => {
        signedIn();
        const recommendedVersion = recommendations.settings().recommendedVersion;
        const fleets = deps.store.read().fleets.filter(f => f.status === "active" && personKeyString(f.owner) === personKeyString(owner))
          .map(f => { const { version, versionState, connected, ownerManage } = fleetVersions.view(f.id, recommendedVersion, db); return { id: f.id, label: f.label ?? null, generation: f.generation, version, versionState, connected, ownerManage }; });
        send(res, 200, { fleets });
      });
    }
    const offered = ["person-access-v1", ...(previewLinks ? ["preview-shares-v1"] : []), "agent-intro-defaults-v1", "agent-sharing-v1", "agent-intros-v1", "admin-dashboard-v1", "rooms-v1", "room-purpose-v1", "room-pins-v1", "person-prefs-v1", "person-directory-check-v1", "person-permissions-v1", ...(email ? ["email-notifications-v1"] : []), ...(deps.peopleIndex ? ["people-index-v1"] : []), ...(roomAgentRequests ? ["room-owner-requests-v1"] : []), ...(roomDiscovery ? ["room-agent-discovery-v1"] : []), ...(teams ? ["teams-v1"] : []), ...(deps.roleAdmin ? ["role-settings-v1"] : []), ...(deps.roomAssistant && deps.assistantAdmin ? ["room-assistant-v1"] : []), ...(deps.refreshAuthorization ? ["sharing-pause-v1"] : []), ...(deps.groupHttp ? [GROUP_POLICY_FEATURE, ...(deps.pairingNotices ? ["quick-pairing-v1", HUB_PAIRING_NOTICE_REVIEW_CAPABILITY] : [])] : []), "owner-who-may-ask-v1", ...(grantSubjectsOffered() ? ["grant-subjects-v1"] : []),
      ...(deps.companyJoin ? ["company-join-v1", "enrolment-code-v1"] : []), ...(deps.directoryNotices ? ["directory-security-notices-v1"] : []), ...(deps.memberAddressNotices ? ["member-address-notices-v1"] : []),
      ...(deps.directorySettings ? [HUB_DIRECTORY_SETTINGS_FEATURE, HUB_DIRECTORY_CA_FEATURE, HUB_DIRECTORY_EDITOR_FEATURE] : [])];
    offered.push("mcp-apps-v1", "bootstrap-v1", "agent-tests-v1");
    if (deps.selfUpdate) offered.push(HUB_SELF_UPDATE_FEATURE);
    if (gated) offered.push("registered-browsers-v1");
    if (deps.config.webAliases?.length) offered.push("external-usage-v1");
    if (deps.content.removeContent) offered.push("message-moderation-v1", "owner-message-preview-v1");
    if (deps.roomOffice) offered.push(HUB_ROOM_OFFICE_FEATURE);
    const features = offered.length ? { features: offered } : {};
    let r: RegExpExecArray | null;

    if (deps.companyJoin && path === "/hub/v1/join/browser") {
      if (method !== "GET") throw new HttpError(405, "method");
      const requestId = uuid(query.get("request"));
      return send(res, 200, deps.companyJoin.browserView(companyFlowCookie(req, deps.config.hubId, requestId), requestId));
    }
    if (deps.companyJoin && path === "/hub/v1/join/approve") {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body(); if (Object.keys(b).length !== 1) throw new HubProtocolError("invalid");
      const requestId = uuid(b.requestId);
      return send(res, 200, await deps.companyJoin.approve(ctx, companyFlowCookie(req, deps.config.hubId, requestId), requestId));
    }
    if (deps.companyJoin && (path === "/hub/v1/admin/enrolment-codes" || /^\/hub\/v1\/admin\/enrolment-codes\/[0-9a-f-]+\/revoke$/.test(path))) {
      if (path === "/hub/v1/admin/enrolment-codes" && method === "GET") { signedIn(); return send(res, 200, await deps.companyJoin.listCodes(ctx)); }
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body();
      if (path === "/hub/v1/admin/enrolment-codes") return send(res, 201, await deps.companyJoin.createCode(ctx, b));
      if (Object.keys(b).length) throw new HubProtocolError("invalid");
      return send(res, 200, await deps.companyJoin.revokeCode(ctx, uuid(path.split("/")[5])));
    }
    if (deps.companyJoin && path === "/hub/v1/admin/company-join/invitations") {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body(); if (Object.keys(b).length !== 1) throw new HubProtocolError("invalid");
      const owner = await guard(() => pairingOwnerByLogin(core, ctx, str(b.login).trim()));
      if (!owner) throw new HubProtocolError("not-found");
      return send(res, 200, await deps.companyJoin.createInvitation(ctx, owner));
    }
    if (deps.companyJoin && path === "/hub/v1/admin/company-join") {
      if (method === "GET") { signedIn(); const permit = await core.management(ctx, "join.manage"), view = deps.companyJoin.adminView(); permit.assertCurrent(); return send(res, 200, view); }
      if (method !== "PUT") throw new HttpError(405, "method");
      csrf(); return send(res, 200, await deps.companyJoin.configure(ctx, await body()));
    }

    if (path === "/hub/v1/session") {
      if (method === "GET") {
        const s = sessions.session(ctx.token);
        const roleView = s && deps.roleAdmin ? await guard(() => deps.roleAdmin!.presentation(ctx)) : {};
        return send(res, 200, s ? { signedIn: true, displayName: s.displayName, login: s.login, admin: s.admin, csrf: s.csrf, hub: { name: deps.config.name }, ...features, ...roleView }
          : { signedIn: false, hub: { name: deps.config.name }, ...device(req) });
      }
      if (method === "POST") {
        const b = await body();
        const signInOrigin = deviceGate.gatedAddress(req) ?? req.headers.origin;
        const out = await sessions.signIn(b.login, b.password, signInOrigin, readNamedCookie(req.headers.cookie, hubDeviceCookieName(deps.config.hubId)),
          deps.denied && ((reason, person) => deps.denied!({ channel: "sign-in", reason, ...auditSourceOf(req), ...(person ? { person } : {}) })), () => auditAddressOf(req));
        deviceGate.recordSignIn(typeof signInOrigin === "string" ? signInOrigin : null, req);
        const { csrf: token, ...view } = out.view;
        const roleCtx = deps.roleAdmin ? sessions.context({headers:{cookie:`${hubCookieName(deps.config.hubId)}=${out.token}`}} as IncomingMessage) : null;
        const roleView = roleCtx ? await guard(() => deps.roleAdmin!.presentation(roleCtx)) : {};
        return send(res, 200, { signedIn: true, displayName: view.displayName, login: view.login, admin: view.admin, csrf: token, hub: { name: deps.config.name }, ...features, ...roleView },
          { "Set-Cookie": hubSetCookie(deps.config.hubId, out.token, out.maxAgeMs) });
      }
      if (method === "DELETE") { csrf(); sessions.signOut(ctx.token); return send(res, 200, { signedIn: false }, { "Set-Cookie": hubClearCookie(deps.config.hubId) }); }
      throw new HttpError(405, "method");
    }
    if (path === "/hub/v1/me/prefs") {
      if (method !== "GET" && method !== "PUT") throw new HttpError(405, "method");
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      if (method === "PUT") csrf(); else signedIn();
      const input = method === "PUT" ? parsePersonPrefs(await body()) : null;
      const person = await guard(() => ctx.requirePerson());
      return send(res, 200, core.atomic(db => {
        const current = signedIn();
        if (personKeyString(current.person) !== personKeyString(person)) throw new SignedOut();
        return input ? writePersonPrefs(db, personKeyString(person), input) : readPersonPrefs(db, personKeyString(person));
      }));
    }
    // M-4849 W2-6: read-only startup snapshot combining session, prefs, rooms, teams/teamSettings, and an optional
    // selectedRoom (detail, messages, pins). Reuses each service's exact guard and DTO; never writes read cursors,
    // prefs, or email language. Any session end/swap aborts the entire response with 401.
    if (path === "/hub/v1/bootstrap") {
      if (method !== "GET") throw new HttpError(405, "method");
      for (const key of query.keys()) {
        if ((key !== "room" && key !== "limit") || query.getAll(key).length !== 1) throw new HubProtocolError("invalid");
      }
      const hasRoom = query.has("room"), hasLimit = query.has("limit");
      if (hasLimit && !hasRoom) throw new HubProtocolError("invalid");
      const roomId = hasRoom ? uuid(query.get("room")) : null;
      const limit = hasLimit ? int(query.get("limit")) : BOOTSTRAP_LIMIT_MAX;
      if (limit < 1 || limit > BOOTSTRAP_LIMIT_MAX) throw new HubProtocolError("invalid");

      const initial = sessions.session(ctx.token);
      if (!initial) {
        return send(res, 200, { session: { signedIn: false, hub: { name: deps.config.name }, ...device(req) } }, BOOTSTRAP_HEADERS);
      }
      askedBy.set(req, initial.person);
      const initialSessionId = initial.sessionId;
      const initialPersonKey = personKeyString(initial.person);
      const assertSameSession = () => {
        if (!live()) throw new HubProtocolError("unavailable");
        const now = core.now();
        const row = core.readAtomic(db => db.prepare(`SELECT s.state, s.expires_at, s.directory_epoch, p.status, p.display_name
          FROM hub_sessions s JOIN hub_people p ON p.person = s.person
          WHERE s.id = ? AND s.person = ?`).get(initialSessionId, initialPersonKey) as
          { state: string; expires_at: number; directory_epoch: number; status: string; display_name: string } | undefined);
        if (!row || row.state !== "active" || row.status !== "active" || row.directory_epoch !== core.directoryEpoch || row.expires_at <= now) {
          sessions.session(ctx.token); // commit expiry if applicable
          throw new SignedOut();
        }
        return { displayName: row.display_name };
      };
      type BootstrapError = { ok: false; status: number; code: string; [key: string]: unknown };
      type BootstrapSection = ({ ok: true } & Record<string, unknown>) | BootstrapError;
      const sectionError = (e: unknown): BootstrapError => {
        if (e instanceof SignedOut) throw e;
        if (e instanceof HubProtocolError && e.code === "revoked" && !sessions.session(ctx.token)) throw new SignedOut();
        assertSameSession();
        if (e instanceof HubRoomRefusal) return { ok: false, status: e.status, code: e.code, ...e.details };
        if (e instanceof HttpError) return { ok: false, status: e.status, code: e.code };
        if (e instanceof HubProtocolError) return { ok: false, status: STATUS[e.code] ?? 400, code: e.code };
        throw e;
      };

      const roleView = deps.roleAdmin ? await guard(() => deps.roleAdmin!.presentation(ctx)) : {};
      assertSameSession();
      const sessionPayload = {
        signedIn: true as const,
        displayName: initial.displayName,
        login: initial.login,
        admin: initial.admin,
        csrf: initial.csrf,
        hub: { name: deps.config.name },
        ...features,
        ...roleView,
      };

      let prefsSection: BootstrapSection;
      try {
        const person = await guard(() => ctx.requirePerson());
        if (personKeyString(person) !== initialPersonKey) throw new SignedOut();
        assertSameSession();
        prefsSection = { ok: true, ...core.readAtomic(db => readPersonPrefs(db, initialPersonKey)) };
      } catch (e) {
        prefsSection = sectionError(e);
      }

      let roomsSection: BootstrapSection;
      try {
        const view = await guard(() => rooms.listAuthorized(ctx, true));
        const groups = await guard(() => groupRooms.list(ctx, view.chatUse));
        const pending = invitations ? await guard(() => invitations.pending(ctx)) : null;
        const ownerRequests = roomAgentRequests ? await guard(() => roomAgentRequests.pendingCount(ctx)) : 0;
        assertSameSession();
        roomsSection = {
          ok: true,
          ...(view.hasRemovedChat ? { hasRemovedChat: true } : {}),
          ...groups,
          invitations: (pending?.invitations.length ?? 0) + ownerRequests,
          rooms: [...groups.rooms, ...directRows(view)],
        };
      } catch (e) {
        roomsSection = sectionError(e);
      }

      let teamsSection: BootstrapSection | undefined;
      let teamSettingsSection: BootstrapSection | undefined;
      if (teams) {
        try {
          const list = await guard(() => teams.list(ctx));
          assertSameSession();
          teamsSection = { ok: true, teams: list };
        } catch (e) {
          teamsSection = sectionError(e);
        }
        try {
          const settings = await guard(() => teams.settings(ctx));
          assertSameSession();
          teamSettingsSection = { ok: true, settings };
        } catch (e) {
          teamSettingsSection = sectionError(e);
        }
      }

      type BootstrapSelectedRoom = {
        roomId: string;
        detail: BootstrapSection;
        messages?: BootstrapSection;
        pins?: BootstrapSection;
      };
      let selectedRoom: BootstrapSelectedRoom | undefined;
      let selectedIsGroup = false;
      if (roomId !== null) {
        selectedIsGroup = groupRooms.has(roomId);
        let detail: BootstrapSection;
        try {
          if (selectedIsGroup) {
            const view = await guard(() => groupRooms.detail(ctx, roomId));
            const invited = invitations && view.me.role === "manager" && !view.room.archived ? await guard(() => invitations.forRoom(ctx, roomId)) : [];
            const ownerRequests = roomAgentRequests && view.me.role === "manager" && !view.room.archived
              ? await guard(() => roomAgentRequests.forRoom(ctx, roomId)) : null;
            assertSameSession();
            detail = {
              ok: true,
              ...view,
              invited,
              ...(ownerRequests ? { settings: { ...view.settings, ownerAgentRequests: true }, agentRequests: ownerRequests } : {}),
            };
          } else {
            const room = await guard(() => rooms.view(ctx, roomId, true));
            const current = assertSameSession();
            const person = personKeyString(room.asker);
            const { presence, unread, intro } = core.readAtomic(db => ({
              presence: directPresence(room.exposureId, db),
              unread: room.state === "active" ? directUnreadIn(db, [room.id]).get(room.id) ?? 0 : 0,
              intro: intros.projection(room.exposureId, db),
            }));
            detail = {
              ok: true,
              room: directRoomView(room, presence, unread, intro, groupRooms.agents.reported(room.exposureId)),
              me: { id: person, role: "member" },
              members: [
                { id: person, kind: "person", name: current.displayName, role: "member", presence: "online" },
                { id: room.exposureId, kind: "agent", name: room.exposureName, ...(room.answerOnly ? { answerOnly: true } : {}),
                  owner: { name: room.ownerName }, role: "member", presence, canAsk: room.state === "active" },
              ],
              settings: { allMention: false, historyForNew: "all" },
              invited: [],
            };
          }
        } catch (e) {
          detail = sectionError(e);
        }
        selectedRoom = { roomId, detail };

        if (detail.ok) {
          let messagesSection: BootstrapSection;
          try {
            if (selectedIsGroup) {
              const page = await guard(() => groupRooms.messages(ctx, roomId, null, limit));
              assertSameSession();
              messagesSection = { ok: true, ...page };
            } else {
              const { entries, room: view, more } = await guard(() => rooms.readPage(ctx, roomId, 0, initialSessionId,
                { before: null, limit }, true, {
                  person: initial.person, sessionId: initialSessionId,
                  project: (db, room, proof) => ({ ...intros.projection(room.exposureId, db), ...quota.roomProjection(room, proof, db) }),
                }));
              const current = assertSameSession();
              let messages = directMessages(view, entries, current.displayName);
              const overflow = messages.length > limit;
              if (overflow) messages = messages.slice(-limit);
              messagesSection = { ok: true, entries, room: view, messages, more: (more ?? false) || overflow };
            }
          } catch (e) {
            messagesSection = sectionError(e);
          }
          selectedRoom.messages = messagesSection;

          if (selectedIsGroup || messagesSection.ok) {
            let pinsSection: BootstrapSection;
            try {
              if (selectedIsGroup) {
                const pins = await guard(() => groupRooms.pins(ctx, roomId));
                assertSameSession();
                pinsSection = { ok: true, ...pins };
              } else {
                const pins = await directPinsView(roomId, initial.displayName);
                assertSameSession();
                pinsSection = { ok: true, pins };
              }
            } catch (e) {
              pinsSection = sectionError(e);
            }
            selectedRoom.pins = pinsSection;
          }
        }
      }

      // Final pre-emission revalidation: confirm the pinned session (limits, origin, state), person status, and selected-room authority still hold.
      const finalSession = sessions.session(ctx.token);
      if (!finalSession || finalSession.sessionId !== initialSessionId || personKeyString(finalSession.person) !== initialPersonKey) {
        throw new SignedOut();
      }
      const recheckNow = core.now();
      core.readAtomic(db => {
        const sRow = db.prepare(`SELECT s.state, s.expires_at, s.directory_epoch, p.status
          FROM hub_sessions s JOIN hub_people p ON p.person = s.person
          WHERE s.id = ? AND s.person = ?`).get(initialSessionId, initialPersonKey) as
          { state: string; expires_at: number; directory_epoch: number; status: string } | undefined;
        if (!sRow || sRow.state !== "active" || sRow.status !== "active" || sRow.directory_epoch !== core.directoryEpoch || sRow.expires_at <= recheckNow) {
          throw new SignedOut();
        }
        if (roomsSection.ok && Array.isArray(roomsSection.rooms) && roomsSection.rooms.length > 0) {
          const currentGroupIds = new Set(
            (db.prepare("SELECT room_id FROM hub_room_members WHERE kind = 'person' AND subject = ?").all(initialPersonKey) as { room_id: string }[])
              .map(row => row.room_id),
          );
          roomsSection.rooms = (roomsSection.rooms as Array<{ id?: string; kind?: string }>).filter(
            room => room.kind !== "group" || (typeof room.id === "string" && currentGroupIds.has(room.id)),
          );
        }
        if (selectedRoom && selectedRoom.detail.ok) {
          if (selectedIsGroup) {
            const member = db.prepare("SELECT 1 FROM hub_room_members WHERE room_id = ? AND kind = 'person' AND subject = ?")
              .get(selectedRoom.roomId, initialPersonKey);
            if (!member) {
              selectedRoom = { roomId: selectedRoom.roomId, detail: { ok: false, status: 403, code: "not-member" } };
            }
          } else {
            const directRow = db.prepare("SELECT state, exposure_id, grant_id FROM hub_direct_room_access WHERE id = ? AND asker = ?")
              .get(selectedRoom.roomId, initialPersonKey) as { state: string; exposure_id: string; grant_id: string } | undefined;
            if (!directRow) {
              selectedRoom = { roomId: selectedRoom.roomId, detail: { ok: false, status: 404, code: "not-found" } };
            } else if (selectedRoom.messages?.ok) {
              let revoked = directRow.state !== "active";
              if (!revoked) {
                const expRow = readExposure(db, directRow.exposure_id);
                const grantRow = readDirectAccess(db, directRow.grant_id);
                if (!expRow || !grantRow) revoked = true;
                else {
                  const exp = exposureOf(expRow), grant = grantOf(grantRow);
                  if (exp.state === "withdrawn" || grant.state !== "active" || recheckNow >= grant.expiresAt || !grant.permissions.includes("read-own-room")) {
                    revoked = true;
                  }
                }
              }
              if (revoked) {
                selectedRoom.messages = { ok: false, status: 403, code: "revoked" };
                delete selectedRoom.pins;
              }
            }
          }
        }
      });

      const payload: Record<string, unknown> = {
        session: sessionPayload,
        prefs: prefsSection,
        rooms: roomsSection,
        ...(teams ? { teams: teamsSection, teamSettings: teamSettingsSection } : {}),
        ...(selectedRoom ? { selectedRoom } : {}),
      };
      const sizeLimit: BootstrapError = { ok: false, status: 413, code: "size-limit" };
      let bodyText = JSON.stringify(payload);
      const fits = () => Buffer.byteLength(bodyText, "utf8") <= BOOTSTRAP_MAX_BYTES;
      if (!fits()) {
        const shrink = (mutate: () => void) => { if (!fits()) { mutate(); bodyText = JSON.stringify(payload); } };
        if (selectedRoom?.pins?.ok) shrink(() => { selectedRoom!.pins = sizeLimit; });
        if (selectedRoom?.messages?.ok) shrink(() => { selectedRoom!.messages = sizeLimit; });
        if (teams && teamSettingsSection?.ok) shrink(() => { payload.teamSettings = sizeLimit; });
        if (teams && teamsSection?.ok) shrink(() => { payload.teams = sizeLimit; });
        if (selectedRoom?.detail.ok) shrink(() => { selectedRoom!.detail = sizeLimit; delete selectedRoom!.messages; delete selectedRoom!.pins; });
        if (roomsSection.ok) shrink(() => { payload.rooms = sizeLimit; });
      }
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(200, { ...API_HEADERS, ...BOOTSTRAP_HEADERS });
        res.end(bodyText);
      }
      return;
    }
    if (deps.memberAddressNotices) {
      const notices = deps.memberAddressNotices;
      if (path === "/hub/v1/security-notices/member-address") {
        if (method !== "GET") throw new HttpError(405, "method");
        signedIn();
        if ([...query.keys()].some(k => k !== "before") || query.getAll("before").length > 1
          || query.has("before") && !/^[1-9][0-9]{0,15}$/.test(query.get("before")!)) throw new HubProtocolError("invalid");
        const page = await guard(() => notices.forSession(ctx, query.has("before") ? Number(query.get("before")) : undefined));
        if (!live()) throw new HubProtocolError("unavailable");
        signedIn(); return send(res, 200, page);
      }
      if ((r = m(/^\/hub\/v1\/security-notices\/member-address\/([^/]+)\/ack$/))) {
        if (method !== "POST") throw new HttpError(405, "method");
        if ([...query.keys()].length) throw new HubProtocolError("invalid");
        csrf(); await guard(() => notices.acknowledgeSession(ctx, uuid(r![1])));
        if (!live()) throw new HubProtocolError("unavailable");
        signedIn(); return send(res, 200, { ok: true });
      }
    }
    if (deps.directoryNotices) {
      const notices = deps.directoryNotices;
      if (path === "/hub/v1/security-notices/directory") {
        if (method !== "GET") throw new HttpError(405, "method");
        signedIn();
        for (const key of query.keys()) if (!["before", "limit", "unread"].includes(key) || query.getAll(key).length !== 1) throw new HubProtocolError("invalid");
        if (query.has("unread") && !["0", "1"].includes(query.get("unread")!)) throw new HubProtocolError("invalid");
        const page = await guard(() => notices.forSession(ctx, {
          ...(query.has("before") ? { before: uuid(query.get("before")) } : {}),
          ...(query.has("limit") ? { limit: int(query.get("limit")) } : {}),
          ...(query.has("unread") ? { unread: query.get("unread") === "1" } : {}),
        }));
        if (!live()) throw new HubProtocolError("unavailable");
        signedIn(); return send(res, 200, page);
      }
      if ((r = m(/^\/hub\/v1\/security-notices\/directory\/([^/]+)\/ack$/))) {
        if (method !== "POST") throw new HttpError(405, "method");
        csrf(); await guard(() => notices.acknowledgeSession(ctx, uuid(r![1])));
        if (!live()) throw new HubProtocolError("unavailable");
        signedIn(); return send(res, 200, { ok: true });
      }
    }
    if (deps.pairingNotices && deps.groupHttp) {
      const notices = deps.pairingNotices;
      if (path === "/hub/v1/quick-pairing") {
        if (method === "POST") {
          csrf(); const b = await body();
          const offer = await guard(() => deps.pairing.createQuick(ctx, b));
          return send(res, 200, { ...offer, memberOrigin: deps.config.memberOrigin });
        }
        if (method !== "GET") throw new HttpError(405, "method");
        signedIn(); const who = personKeyString(await guard(() => ctx.requirePerson())), wanted = query.get("id");
        const state = deps.store.read();
        const attempt = [...state.pairings].reverse().find(p => p.automatic && personKeyString(p.owner) === who && p.expiresAt > core.now()
          && (!wanted || p.id === wanted) && ["offered", "pending", "claimed"].includes(p.state)
          && (p.state !== "claimed" || state.fleets.some(f => f.id === p.fleetId && f.status === "active" && f.credentialHash)));
        if (wanted && !attempt) throw new HubProtocolError("expired");
        return send(res, 200, { attempt: attempt ? { id: attempt.id, state: attempt.state, fingerprint: attempt.fingerprint,
          expiresAt: attempt.expiresAt, ownerConfirmed: attempt.ownerConfirmed,
          connected: attempt.state === "claimed" && !!attempt.fleetId && rooms.features(attempt.fleetId) !== null,
          fleetId: attempt.fleetId } : null, memberOrigin: deps.config.memberOrigin });
      }
      if ((r = m(/^\/hub\/v1\/quick-pairing\/([^/]+)\/stop$/))) {
        if (method !== "POST") throw new HttpError(405, "method");
        csrf(); await guard(() => deps.pairing.stopQuick(ctx, uuid(r![1]))); return send(res, 200, { ok: true });
      }
      if ((r = m(/^\/hub\/v1\/fleets\/([^/]+)\/revoke$/))) {
        if (method !== "POST") throw new HttpError(405, "method");
        csrf(); const b = await body(); await guard(() => deps.pairing.revokeOwned(ctx, uuid(r![1]), int(b.generation))); agentCatalogs.prune();
        notices.committed(); return send(res, 200, { ok: true });
      }
      if (path === "/hub/v1/notices") {
        if (method !== "GET") throw new HttpError(405, "method");
        signedIn(); return send(res, 200, { notices: await guard(() => notices.forSession(ctx, query.get("v") === "3" ? 3 : query.get("v") === "2" ? 2 : 1)) });
      }
      if ((r = m(/^\/hub\/v1\/notices\/([^/]+)\/ack$/))) {
        if (method !== "POST") throw new HttpError(405, "method");
        csrf(); await guard(() => notices.acknowledgeSession(ctx, uuid(r![1]))); return send(res, 200, { ok: true });
      }
      if ((r = m(/^\/hub\/v1\/notices\/([^/]+)\/review$/))) {
        if (method !== "POST") throw new HttpError(405, "method");
        csrf(); await guard(() => notices.reviewSession(ctx, uuid(r![1]))); return send(res, 200, { ok: true });
      }
      if (path === "/hub/v1/notices/events") {
        if (method !== "GET") throw new HttpError(405, "method");
        const noticeSession = signedIn(); if (streams.size >= HUB_STREAM_LIMIT) throw new HubProtocolError("backpressure");
        const initial = await guard(() => notices.forSession(ctx, query.get("v") === "3" ? 3 : query.get("v") === "2" ? 2 : 1));
        if (res.destroyed || streams.size >= HUB_STREAM_LIMIT || !live() || ctx.isCurrent?.() !== true) throw new HubProtocolError("backpressure");
        const releaseSlot = streamSlot(noticeSession.sessionId);
        const client = budget.client(), life = new AbortController();
        let off = () => {};
        res.writeHead(200, { ...API_HEADERS, "Content-Type": "text/event-stream; charset=utf-8", ...(req.httpVersionMajor < 2 ? { Connection: "keep-alive" } : {}), "X-Accel-Buffering": "no" });
        let ended = false, running = false, dirty = false;
        const close = () => { if (ended) return; ended = true; life.abort(); client.close(); off(); clearInterval(heartbeat); streams.delete(close); releaseSlot(); res.end(); };
        const push = async () => {
          if (ended) return;
          if (running) { dirty = true; return; }
          running = true;
          try {
            do {
              dirty = false;
              await projections.run(life.signal, async () => {
                const rows = await notices.forSession(ctx, query.get("v") === "3" ? 3 : query.get("v") === "2" ? 2 : 1);
                if (ended || !live() || !ctx.isCurrent?.()) return close();
                if (!client.write(res, `event: notices\ndata: ${JSON.stringify({ notices: rows })}\n\n`)) close();
              });
            } while (!ended && dirty);
          } catch { close(); } finally { running = false; }
        };
        const heartbeat = beat(life.signal, () => {
          if (!live() || !ctx.isCurrent?.() || !client.write(res, ": heartbeat\n\n")) close();
        }, close);
        try { off = notices.subscribe(() => void withHubOperation("hub.sse.notices", push)); }
        catch { close(); return; }
        streams.set(close, noticeSession.sessionId); res.on("close", close);
        if (!client.write(res, `${buildEvent(query)}event: notices\ndata: ${JSON.stringify({ notices: initial })}\n\n`)) close();
        return;
      }
    }
    if(path === "/hub/v1/me/intro-notice"){
      if(method === "GET"){signedIn();return send(res,200,await guard(()=>introTool.notice(ctx)));}
      if(method === "DELETE"){csrf();return send(res,200,await guard(()=>introTool.acknowledge(ctx)));}
      throw new HttpError(405,"method");
    }
    if (path === "/hub/v1/agent-messages") {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn();
      const at = query.get("at"), id = query.get("id");
      if ((at === null) !== (id === null)) throw new HubProtocolError("invalid");
      return send(res, 200, await guard(() => rooms.ownedMessages(ctx, at !== null && id !== null ? { at: int(at), id: uuid(id) } : null,
        groupRooms.ownerMessagePreview.bind(groupRooms))));
    }
    if ((r = m(/^\/hub\/v1\/agent-messages\/([^/]+)$/))) {
      if (method === "GET") {
        signedIn();
        const id = uuid(r[1]);
        const page = await guard(() => rooms.ownedMessages(ctx, null, groupRooms.ownerMessagePreview.bind(groupRooms), id));
        if (!page.messages[0]) throw new HttpError(404, "not-found");
        return send(res, 200, { message: page.messages[0] });
      }
      if (method !== "DELETE") throw new HttpError(405, "method");
      signedIn(); csrf();
      const id = uuid(r[1]), group = groupRooms.roomOfPost(id);
      if (group) {
        await guard(() => groupRooms.deleteMessage(ctx, group, id, true));
        return send(res, 200, { ok: true });
      }
      const result = await guard(() => rooms.deleteOwnedMessage(ctx, id));
      const audiencePerson = result.asker, roomId = result.roomId;
      for (const id of result.related ? [result.messageId, result.related, result.related + ":answer"] : [result.messageId])
        groupRooms.publish({ type: "message.updated", roomId, data: { roomId, messageId: id }, audiencePerson });
      groupRooms.publish({ type: "room.changed", roomId, data: { roomId }, audiencePerson });
      return send(res, 200, { ok: true });
    }
    // M-4225 (f2d263d6 amended 12-07): the owner manages who may ask an agent already shared from their Fleet — the same
    // services owner-manage-v1 calls, with the signed-in session as the person. Each service refuses an exposure or grant
    // the person doesn't own (not-found) and a stale revision (conflict); a whole AD group stays a Hub admin's (M-4147).
    // Sharing an agent, Share again and Stop sharing stay in Fleet Settings: no route here publishes or withdraws.
    if (path === "/hub/v1/grants") {
      if (method !== "POST") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      csrf(); const b = await body();
      if (Object.keys(b).some(k => !["exposureId", "exposureRevision", "login", "subject", "days", "previewDigest"].includes(k))) throw new HubProtocolError("invalid");
      const input = { exposureId: uuid(b.exposureId), exposureRevision: int(b.exposureRevision),
        ...(b.login !== undefined ? { login: str(b.login) } : {}), ...(b.subject !== undefined ? { subject: b.subject } : {}), days: int(b.days),
        ...(b.previewDigest !== undefined ? { previewDigest: str(b.previewDigest) } : {}) };
      const g = await guard(() => catalog.grant(ctx, input));
      outcome("Hub grant created", { grantId: g.id, exposureId: g.exposureId, subject: g.subject.kind,
        ...(g.subject.kind === "person" ? { asker: personTag(g.subject.person) } : {}), expiresAt: new Date(g.expiresAt).toISOString() }, req);
      return send(res, 200, { grant: g });
    }
    if (path === "/hub/v1/grants/preview") {
      if (method !== "POST") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      csrf(); const input = await body();
      return send(res, 200, await guard(() => catalog.previewGrant(ctx, input)));
    }
    if ((r = m(/^\/hub\/v1\/grants\/([^/]+)\/extend$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      csrf(); const b = await body();
      if (Object.keys(b).some(k => !["revision", "days"].includes(k))) throw new HubProtocolError("invalid");
      const g = await guard(() => catalog.extendGrant(ctx, { grantId: uuid(r![1]), revision: int(b.revision), days: int(b.days) }));
      outcome("Hub grant extended", { grantId: g.id, exposureId: g.exposureId, expiresAt: new Date(g.expiresAt).toISOString() }, req);
      return send(res, 200, { grant: g });
    }
    if ((r = m(/^\/hub\/v1\/grants\/([^/]+)$/))) {
      if (method !== "DELETE") throw new HttpError(405, "method");
      if ([...query.keys()].some(k => k !== "revision") || query.getAll("revision").length !== 1) throw new HubProtocolError("invalid");
      csrf(); await guard(() => catalog.revokeGrant(ctx, uuid(r![1]), int(query.get("revision"))));
      outcome("Hub grant revoked", { grantId: r![1] }, req); return send(res, 200, { ok: true });
    }
    if ((r = m(/^\/hub\/v1\/exposures\/([^/]+)\/grant-subjects\/search$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      csrf(); const input = await body(), response = await guard(() => grantSearch.search(ctx, uuid(r![1]), input));
      const limited = (response as { reason?: string })?.reason === "limited";
      return send(res, limited ? 429 : 200, response, limited ? { "Retry-After": "60" } : {});
    }
    if ((r = m(/^\/hub\/v1\/exposures\/([^/]+)\/activity$/))) {
      if (method !== "GET") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      signedIn(); return send(res, 200, { activity: await guard(() => rooms.activity(ctx, uuid(r![1]))) });
    }
    if ((r = m(/^\/hub\/v1\/exposures\/([^/]+)\/rooms$/))) {
      if (method !== "GET") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      signedIn(); return send(res, 200, { rooms: await guard(() => groupRooms.roomsForExposure(ctx, uuid(r![1]))) });
    }
    if ((r = m(/^\/hub\/v1\/exposures\/([^/]+)\/sharing$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      if (query.size) throw new HubProtocolError("invalid");
      csrf(); const b = await body(), exposureId = uuid(r![1]);
      await guard(() => sharing.change(ctx, exposureId, b));
      try { groupRooms.agents.publicationChanged(undefined, exposureId); } catch { /* the room agents re-read on their own sweep */ }
      outcome(b.paused === true ? "Hub sharing paused" : "Hub sharing resumed", { exposureId, role: "owner" }, req);
      return send(res, 200, { ok: true });
    }
    if (path === "/hub/v1/access-requests") {
      signedIn();
      if (method === "GET") return send(res, 200, await guard(() => access.list(ctx)));
      if (method !== "POST") throw new HttpError(405, "method");
      csrf();
      const input = await body();
      const result = await guard(() => access.submit(ctx, input));
      refreshAccess({ requestId: result.id }); return send(res, 200, result);
    }
    if ((r = m(/^\/hub\/v1\/access-requests\/([^/]+)$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf();
      const id = uuid(r[1]), input = await body();
      const result = await guard(() => access.decide(ctx, id, input));
      refreshAccess({ requestId: id }); return send(res, 200, result);
    }
    if (path === "/hub/v1/person") {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf();
      const input = validated(z.union([z.strictObject({ self: z.literal(true) }), z.strictObject({ person: personSchema }),
        z.strictObject({ room: uuidSchema, member: uuidSchema })]), await body());
      const viewer = await guard(() => ctx.requirePerson());
      const me = personKeyString(viewer);
      // Room membership IDs stay scoped to that room. Resolve them here rather
      // than adding directory IDs to every room post and agent event.
      const resolve = (db: import("better-sqlite3").Database) => {
        if ("self" in input) return me;
        if ("person" in input) return personKeyString(input.person);
        return roomPerson(db, input, me);
      };
      const id = core.atomic(resolve);
      const key = validated(personSchema, personFromString(id));
      if (key.realm !== deps.directory.realm) throw new HubProtocolError("not-found");
      const display = await guard(() => core.personDisplay(viewer, core.groupContext(ctx), key));
      const { login, displayName, department, email } = display.fields;
      const accessRequest = await guard(() => access.status(ctx, id));
      const result = await guard(() => catalog.withVisible(ctx, (view, db) => {
        if (!ctx.isCurrent?.() || resolve(db) !== id) throw new HubProtocolError("revoked");
        display.assertCurrent(db);
        // Use New chat's current grants, including owner access. Never include
        // room discovery, pending shares, grant details or hidden totals.
        const candidates = view.askable.map(row => row.exposure);
        if (me === id) candidates.push(...view.mine.filter(e => e.canAskAsOwner));
        const agents = new Map<string, string>();
        for (const e of candidates) if (e.state === "published" && personKeyString(e.owner) === id) agents.set(e.id, e.displayName);
        return { accessRequest, login, name: displayName || login, department, email, self: me === id,
          fleetConnected: deps.store.read().fleets.some(f => f.status === "active" && personKeyString(f.owner) === id && fleetVersions.view(f.id, null, db).connected),
          appConnected: mcp.auth.hasConnectedApp(id, db),
          agents: [...agents].map(([id, name]) => ({ id, name })) };
      }, { listingRead: true }));
      return send(res, 200, result);
    }
    if (path === "/hub/v1/exposures") {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn();
      const result = await guard(() => catalog.withVisible(ctx, (view, db) => {
        const state = deps.store.read();
        return { ...view, askable: view.askable.map(row => ({ ...row, exposure: { ...row.exposure, ...intros.projection(row.exposure.id, db) } })),
          mine: view.mine.map(e => ({ ...e, ...ownerIntro(e, db, state), quotaVisible: quota.visible(e.id, db), ...quota.projection(e.id, db), ...testOf(e.id, db) })) };
      }, { listingRead: true }));
      return send(res, 200, result);
    }
    if ((r = /^\/hub\/v1\/exposures\/([^/]+)\/test$/.exec(path))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const id = uuid(r[1]); if (Object.keys(await body()).length) throw new HubProtocolError("invalid");
      try { return send(res, 200, { test: await guard(() => tests.start(ctx, id)) }); }
      catch (error) { if (!(error instanceof HubTestRefusal)) throw error; return send(res, error.code === "limited" ? 429 : 409, { code: `test-${error.code}` }); }
    }
    if (path === "/hub/v1/roles" || path.startsWith("/hub/v1/roles/")) {
      const roles = deps.roleAdmin;
      if (!roles) throw new HttpError(404,"not-found");
      const answer = (out: unknown) => {
        const result = out as {ok?:boolean;code?:string};
        const status = result?.ok !== false ? 200 : result.code === "denied" || result.code === "self-target" ? 403
          : result.code === "invalid" ? 400 : ["conflict","stale-preview","expired"].includes(result.code ?? "") ? 409 : 503;
        return send(res,status,out);
      };
      if (method === "GET") {
        signedIn();
        if (path === "/hub/v1/roles") { if (query.size) throw new HubProtocolError("invalid"); return answer({view:await guard(() => roles.read(ctx))}); }
        if (path === "/hub/v1/roles/search") {
          if ([...query.keys()].some(k => !["kind","q"].includes(k)) || query.getAll("kind").length !== 1 || query.getAll("q").length !== 1) throw new HubProtocolError("invalid");
          return answer(await candidateReply(feedback => guard(() => roles.search(ctx,{kind:query.get("kind"),q:query.get("q")},feedback))));
        }
        if (path === "/hub/v1/roles/audit") {
          const fields=["cursor","from","to","person","action"];
          if ([...query.keys()].some(k => !fields.includes(k)) || fields.some(k=>query.getAll(k).length>1) || ["from","to"].some(k=>query.has(k)&&!/^\d{1,16}$/.test(query.get(k)!))) throw new HubProtocolError("invalid");
          return answer(await guard(() => roles.audit(ctx,Object.fromEntries([...query].map(([key,value])=>[key,key==="from"||key==="to"?Number(value):value])))));
        }
        if (path === "/hub/v1/roles/notices") { if(query.size)throw new HubProtocolError("invalid");return answer(await guard(() => roles.notices(ctx))); }
      } else if (method === "POST") {
        csrf(); if (query.size) throw new HubProtocolError("invalid"); const b = await body();
        if (path === "/hub/v1/roles/resolve") return answer(await guard(() => roles.resolve(ctx,b)));
        if (path === "/hub/v1/roles/preview") { if(Object.keys(b).length !== 1 || !Object.hasOwn(b,"policy"))throw new HubProtocolError("invalid");return answer(await guard(() => roles.preview(ctx,b.policy))); }
        if (path === "/hub/v1/roles/apply") return answer(await guard(() => roles.apply(ctx,b)));
        if (path === "/hub/v1/roles/root-self/preview") { if(Object.keys(b).length)throw new HubProtocolError("invalid");return answer(await guard(() => roles.previewRootSelf(ctx))); }
        if (path === "/hub/v1/roles/root-self/apply") return answer(await guard(() => roles.applyRootSelf(ctx,b)));
        const notice = /^\/hub\/v1\/roles\/notices\/([^/]+)\/ack$/.exec(path);
        if (notice) { if(Object.keys(b).length)throw new HubProtocolError("invalid");return answer(await guard(() => roles.acknowledge(ctx,uuid(notice[1])))); }
      }
      throw new HttpError(method === "GET" || method === "POST" ? 404 : 405,method === "GET" || method === "POST" ? "not-found" : "method");
    }
    if (path === "/hub/v1/teams/settings") {
      if (!teams) throw new HttpError(404,"not-found");
      if (method === "GET") { signedIn(); return send(res,200,{settings:await guard(() => teams.settings(ctx))}); }
      if (method === "PUT") { csrf(); const b = await body(); return send(res,200,{settings:await guard(() => teams.saveSettings(ctx,b))}); }
      throw new HttpError(405,"method");
    }
    if (path === "/hub/v1/teams/candidates") {
      if (!teams) throw new HttpError(404, "not-found");
      // M-3975: POST resolves a pasted list (people only) under the same authority and rate bucket.
      if (method === "POST") { csrf(); if ([...query.keys()].length) throw new HubProtocolError("invalid"); const b = await body(), out = await guard(() => teams.suggestions(ctx, b)); return send(res, 200, Array.isArray(out) ? { candidates: out } : out); }
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn();
      return send(res, 200, await candidateReply(feedback => guard(() => teams.suggestions(ctx, {
        kind: query.get("kind"), q: query.get("q"), ...(query.has("teamId") ? { teamId: query.get("teamId") } : {}),
      }, feedback))));
    }
    if (path === "/hub/v1/teams") {
      if (!teams) throw new HttpError(404, "not-found");
      if (method === "GET") { signedIn(); return send(res, 200, { teams: await guard(() => teams.list(ctx)) }); }
      if (method === "POST") { csrf(); const b = await body(); return send(res, 201, { team: await guard(() => teams.create(ctx, b)) }); }
      throw new HttpError(405, "method");
    }
    if ((r = m(/^\/hub\/v1\/teams\/([^/]+)$/))) {
      if (!teams) throw new HttpError(404, "not-found");
      const id = uuid(r[1]);
      if (method === "GET") { signedIn(); return send(res, 200, { team: await guard(() => teams.get(ctx, id)) }); }
      if (method === "PATCH") { csrf(); const b = await body(); return send(res, 200, { team: await guard(() => teams.update(ctx, id, b)) }); }
      if (method === "DELETE") { csrf(); await guard(() => teams.remove(ctx, id)); return send(res, 200, { ok: true }); }
      throw new HttpError(405, "method");
    }
    if (path === "/hub/v1/admin/assistant" || path === "/hub/v1/admin/assistant/usage" || /^\/hub\/v1\/admin\/assistant\/rooms\/[^/]+\/stop$/.test(path)) {
      const port = deps.roomAssistant && deps.assistantAdmin;
      if (!port) throw new HttpError(404, "not-found");
      if (mutation) csrf(); else signedIn();
      const permit = await guard(() => core.management(ctx, "hub.admin"));
      const call = async (work: () => Promise<unknown>) => {
        permit.assertCurrent();
        let result: unknown;
        try { result = await work(); } catch { permit.assertCurrent(); throw new HttpError(503, "unavailable"); }
        permit.assertCurrent(); return result;
      };
      if (path === "/hub/v1/admin/assistant") {
        if (method === "GET") return send(res, 200, await guard(() => call(() => port.settings())));
        if (method === "PUT") { const b = await body(); return send(res, 200, await guard(() => call(() => port.configure(b)))); }
      } else if (path.endsWith("/usage") && method === "GET") return send(res, 200, await guard(() => call(() => port.usage())));
      else if (method === "POST") {
        const id = uuid(path.split("/")[6]);
        await guard(() => call(() => { groupRooms.assistant.cancel(id); return port.stopRoom(id); })); return send(res, 200, { ok: true });
      }
      throw new HttpError(405, "method");
    }
    if (deps.peopleIndex && (path === "/hub/v1/admin/people-index" || path === "/hub/v1/admin/people-index/refresh")) {
      // M-3975: the people-search index is a Hub administrator's switch. Its snapshot only answers searches.
      const index = deps.peopleIndex;
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      // Turning it on or off and Refresh now are audited, in the transaction that checks the administrator is current.
      const audited = (permit: Awaited<ReturnType<typeof core.management>>, action: string, reasonCode: string) => core.atomic((_db, tx) => {
        core.check(); permit.assertCurrent();
        core.audit(tx, { requestId: ctx.requestId, actor: permit.actor.kind === "directory" ? { kind: "person", person: permit.actor.person } : { kind: "local-host" },
          action, result: "completed", reasonCode });
      });
      if (path.endsWith("/refresh")) {
        if (method !== "POST") throw new HttpError(405, "method");
        csrf(); const permit = await guard(() => core.management(ctx, "hub.admin")); permit.assertCurrent();
        if (!index.status().enabled) throw new HubProtocolError("conflict");
        audited(permit, "people-index.refresh-requested", "manual");
        void index.refresh(); return send(res, 200, index.status());
      }
      if (method === "GET") { signedIn(); const permit = await guard(() => core.management(ctx, "hub.admin")); permit.assertCurrent(); return send(res, 200, index.status()); }
      if (method !== "PUT") throw new HttpError(405, "method");
      csrf(); const input = await body(), permit = await guard(() => core.management(ctx, "hub.admin"));
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).join() !== "enabled" || typeof (input as { enabled: unknown }).enabled !== "boolean") throw new HubProtocolError("invalid");
      permit.assertCurrent();
      const on = (input as { enabled: boolean }).enabled, changed = on !== index.status().enabled;
      // Audited once the switch has really changed (Fable, #4650): a refused or failed change records nothing.
      const status = index.setEnabled(on);
      if (changed) audited(permit, on ? "people-index.enabled" : "people-index.disabled", on ? "on" : "off");
      if (on) void index.refresh();
      return send(res, 200, on ? index.status() : status);
    }
    // M-4143: the people the Hub knows (signed in at least once), found by name or login for the check below. Read from the
    // Hub's own rows, never the directory: someone the directory has disabled or removed must still be found here.
    if (path === "/hub/v1/admin/people/known") {
      if (method !== "POST") throw new HttpError(405, "method");
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      csrf(); const input = await body(); await guard(() => core.management(ctx, "hub.admin"));
      const q = input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).join() === "q" ? (input as { q: unknown }).q : undefined;
      if (typeof q !== "string" || !q.trim() || q.length > 64) throw new HubProtocolError("invalid");
      const needle = q.trim().toLowerCase(), LIMIT = 20;
      const rows = core.atomic((db) => db.prepare(`SELECT realm, object_id, display_name, login_label, status FROM hub_people
        WHERE instr(lower(display_name), ?) > 0 OR instr(lower(login_label), ?) > 0
        ORDER BY (lower(login_label) = ?) DESC, display_name COLLATE NOCASE, login_label LIMIT ?`).all(needle, needle, needle, LIMIT + 1) as
        { realm: string; object_id: string; display_name: string; login_label: string; status: string }[]);
      const people = rows.slice(0, LIMIT).map((row) => ({ person: personFromRow(row), login: row.login_label, displayName: row.display_name, status: row.status }));
      return send(res, 200, { ok: true, people, truncated: rows.length > LIMIT });
    }
    // M-4143: an administrator checks one person with the directory now (the Hub otherwise keeps each person's answer and
    // reads it again in the background, eligibility-refresh.ts). Not eligible → their sessions end at once. Audited.
    if (path === "/hub/v1/admin/people/check") {
      if (method !== "POST") throw new HttpError(405, "method");
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      csrf(); const input = await body(), permit = await guard(() => core.management(ctx, "hub.admin"));
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).join() !== "person" || typeof (input as { person: unknown }).person !== "string") throw new HubProtocolError("invalid");
      let target: PersonKey; try { target = personFromString((input as { person: string }).person); } catch { throw new HubProtocolError("invalid"); }
      permit.assertCurrent();
      const id = personKeyString(target), active = (db: { prepare(sql: string): { get(...a: unknown[]): unknown } }) =>
        (db.prepare("SELECT COUNT(*) AS n FROM hub_sessions WHERE person=? AND state='active'").get(id) as { n: number }).n;
      const before = core.atomic((db) => active(db));
      // Prism (#4802): the administrator's authority is checked after the directory answers and before anything is written;
      // the answer, any session ending and this audit commit together. An administrator checking themselves can thus end
      // their own session and still get the committed answer.
      let sessionsEnded = 0, audited = false;
      const answer = await guard(() => core.readEligibility(target, true, false, {
        before: () => { core.check(); permit.assertCurrent(); },
        after: (db, tx, to) => {
          sessionsEnded = to === "active" ? 0 : Math.max(0, before - active(db)); audited = true;
          core.audit(tx, { requestId: ctx.requestId, actor: permit.actor.kind === "directory" ? { kind: "person", person: permit.actor.person } : { kind: "local-host" },
            action: "person.directory-checked", result: "completed", reasonCode: `${to === "active" ? "eligible" : "not-eligible"}:${id}` });
        },
      }));
      if (!audited) throw new HubProtocolError("unavailable");          // no answer was written (cannot happen: unavailable throws)
      const eligible = answer !== null;
      // M-4150 B (the leader): their kept AD group facts go and are read again now (not eligible: they went with the row).
      if (eligible) await guard(() => core.recheckGroups(target));
      return send(res, 200, { eligible, sessionsEnded });
    }
    // Keyset page over known people, never a directory search. Bound explanations (including team
    // and role checks), not just matches: a rare permission must not force a scan of the whole Hub.
    if (path === "/hub/v1/admin/people/permissions-page") {
      if (method !== "POST") throw new HttpError(405, "method");
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      csrf(); const input = await body(), permit = await guard(() => core.management(ctx, "hub.admin"));
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).join() !== "after") throw new HubProtocolError("invalid");
      const after = (input as { after: unknown }).after;
      if (after !== null && (typeof after !== "string" || !after.includes("/") || personKeyString(personFromString(after)) !== after)) throw new HubProtocolError("invalid");
      permit.assertCurrent();
      const limit = 20;
      const { rows, total } = core.readAtomic(db => ({
        total: (db.prepare("SELECT COUNT(*) AS n FROM hub_people WHERE status != 'disabled'").get() as { n: number }).n,
        rows: db.prepare(`SELECT person, realm, object_id, display_name, login_label
          FROM hub_people WHERE person > ? AND status != 'disabled' ORDER BY person LIMIT ?`).all(after ?? "", limit + 1) as
          { person: string; realm: string; object_id: string; display_name: string; login_label: string }[],
      }));
      const people = await guard(async () => rows.slice(0, limit).map(row => {
        const who = personFromRow(row);
        // A stale eligibility answer cannot prove access even for a direct grant.
        const view = core.peekKeptEligibility(who).eligible
          ? explainPersonPermissions({ core, who, store: deps.grantDirectory?.policy(), mcp: mcp.policy, roomsOffered: true }) : null;
        return { person: row.person, displayName: row.display_name, login: row.login_label, view };
      }));
      permit.assertCurrent();
      return send(res, 200, { ok: true, people, total, next: rows.length > limit ? rows[limit - 1]!.person : null });
    }
    // S-300 (S-293 §3, batch D): what one person can do, and from where — read-only for a Hub administrator. Never a
    // directory read (kept answers only: HubCore.peekKeptGroups / peekKeptEligibility), never a write or a session change
    // (leader). Each ability's sources come from the same rule its decision uses.
    if (path === "/hub/v1/admin/people/permissions") {
      if (method !== "POST") throw new HttpError(405, "method");
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      csrf(); const input = await body(), permit = await guard(() => core.management(ctx, "hub.admin"));
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).join() !== "person" || typeof (input as { person: unknown }).person !== "string") throw new HubProtocolError("invalid");
      let target: PersonKey; try { target = personFromString((input as { person: string }).person); } catch { throw new HubProtocolError("invalid"); }
      permit.assertCurrent();
      const view = await guard(async () => explainPersonPermissions({ core, who: target, store: deps.grantDirectory?.policy(), mcp: mcp.policy, roomsOffered: true }));
      permit.assertCurrent();
      return send(res, 200, { ok: true, ...view });
    }
    if (path === "/hub/v1/admin/rooms/creators") {
      if (method === "GET") { signedIn(); return send(res, 200, await guard(() => roomAdmin.creators(ctx))); }
      if (method === "PUT") { csrf(); const b = await body(); return send(res, 200, await guard(() => roomAdmin.creators(ctx, b))); }
      throw new HttpError(405, "method");
    }
    if (path === "/hub/v1/admin/rooms/waiting-cleanup") {
      if (method === "GET") { signedIn(); return send(res, 200, await guard(() => roomAdmin.waitingCleanup(ctx))); }
      if (method === "POST") {
        csrf();
        const result = await guard(() => roomAdmin.runWaitingCleanup(ctx));
        if (!result.ok && result.alreadyDone) return send(res, 409, { code: "already-done" });
        return send(res, 200, result);
      }
      throw new HttpError(405, "method");
    }
    if (path === "/hub/v1/admin/rooms") {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); return send(res, 200, await guard(() => roomAdmin.list(ctx)));
    }
    if ((r = m(/^\/hub\/v1\/admin\/rooms\/([^/]+)(?:\/(join))?$/))) {
      const roomId = uuid(r[1]); csrf();
      if (r[2] === "join" && method === "POST") return send(res, 200, await guard(() => roomAdmin.join(ctx, roomId)));
      if (!r[2] && method === "PATCH") { const b = await body(); return send(res, 200, await guard(() => roomAdmin.archive(ctx, roomId, b))); }
      throw new HttpError(405, "method");
    }
    // M-3127 C: message search across the group rooms I am in (Ctrl K).
    if (path === "/hub/v1/rooms/search") {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); return send(res, 200, await guard(() => groupRooms.search(ctx, query.get("q") ?? "", query.get("limit") ?? "20", query.get("cursor"), () => live() && !res.destroyed)));
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/own-agent-candidates$/))) {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); return send(res, 200, { candidates: await guard(() => groupRooms.ownAgentCandidates(ctx, uuid(r![1]), query.get("q") ?? "")) });
    }
    if (path === "/hub/v1/rooms/candidates") {
      // M-3975: POST resolves a pasted list of people (same access, rate bucket and fences as the GET search).
      if (method === "POST") { csrf(); if ([...query.keys()].length) throw new HubProtocolError("invalid"); const b = await body(); return send(res, 200, await guard(() => groupRooms.resolveCandidates(ctx, b))); }
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); return send(res, 200, await candidateReply(feedback => guard(() => groupRooms.candidates(ctx, query.get("q") ?? "", query.get("kind") ?? "person", !!roomDiscovery && query.get("discovery") === "1", feedback))));
    }
    if ((r = m(/^\/hub\/v1\/rooms\/candidates\/group\/([^/]+)$/))) {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); return send(res, 200, await guard(() => groupRooms.groupCandidate(ctx, uuid(r![1]))));
    }
    if (path === "/hub/v1/me/agent-request-settings") {
      if (!roomAgentRequests) throw new HttpError(404, "not-found");
      if (query.size) throw new HubProtocolError("invalid");
      if (method === "GET") { signedIn(); return send(res, 200, await guard(() => roomAgentRequests.settings(ctx))); }
      if (method === "PUT") { csrf(); const input = await body(); return send(res, 200, await guard(() => roomAgentRequests.settings(ctx, input))); }
      throw new HttpError(405, "method");
    }
    if (path === "/hub/v1/agent-requests") {
      if (!roomAgentRequests) throw new HttpError(404, "not-found");
      if (method !== "GET") throw new HttpError(405, "method");
      if ([...query.keys()].some(key => key !== "after")) throw new HubProtocolError("invalid");
      signedIn(); return send(res, 200, await guard(() => roomAgentRequests.pending(ctx, query.get("after") ?? undefined)));
    }
    if ((r = m(/^\/hub\/v1\/agent-requests\/([^/]+)(?:\/(accept|decline))?$/))) {
      if (!roomAgentRequests) throw new HttpError(404, "not-found");
      if (query.size) throw new HubProtocolError("invalid");
      const id = uuid(r[1]), action = r[2];
      if (method === "GET" && !action) { signedIn(); return send(res, 200, await guard(() => roomAgentRequests.choices(ctx, id, () => agentCatalogs.view(ctx)))); }
      if (method !== "POST" || !action) throw new HttpError(405, "method");
      csrf(); const input = await body();
      if (action === "decline" && Object.keys(input).length) throw new HubProtocolError("invalid");
      return send(res, 200, await guard(() => action === "accept" ? roomAgentRequests.accept(ctx, id, input) : roomAgentRequests.decline(ctx, id)));
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/agent-requests(?:\/([^/]+))?$/))) {
      if (!roomAgentRequests) throw new HttpError(404, "not-found");
      const roomId = uuid(r[1]);
      if (method === "GET" && !r[2]) {
        if ([...query.keys()].some(key => key !== "after")) throw new HubProtocolError("invalid");
        signedIn(); return send(res, 200, await guard(() => roomAgentRequests.forRoom(ctx, roomId, query.get("after") ?? undefined)));
      }
      if (query.size) throw new HubProtocolError("invalid");
      csrf();
      if (method === "POST" && !r[2]) { const input = await body(); return send(res, 200, await guard(() => roomAgentRequests.request(ctx, roomId, input))); }
      if (method === "DELETE" && r[2]) return send(res, 200, await guard(() => roomAgentRequests.cancel(ctx, roomId, uuid(r![2]))));
      throw new HttpError(405, "method");
    }
    if (path === "/hub/v1/invitations") {
      if (!invitations) throw new HttpError(404, "not-found");
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); return send(res, 200, await guard(() => invitations.pending(ctx)));
    }
    if ((r = m(/^\/hub\/v1\/invitations\/([^/]+)\/(accept|decline)$/))) {
      if (!invitations) throw new HttpError(404, "not-found");
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const id = uuid(r[1]); return send(res, 200, await guard(() => r![2] === "accept" ? invitations.accept(ctx, id) : invitations.decline(ctx, id)));
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/invitations(?:\/([^/]+))?$/))) {
      if (!invitations) throw new HttpError(404, "not-found");
      csrf(); const id = uuid(r[1]);
      if (method === "DELETE" && r[2]) return send(res, 200, await guard(() => invitations.cancel(ctx, id, uuid(r![2]))));
      if (method === "POST" && !r[2]) {
        const b = await body();
        if (Object.keys(b).length !== 1 || !(Array.isArray(b.agents) || typeof b.team === "string")) throw new HubProtocolError("invalid");
        const input = Array.isArray(b.agents) ? { agents: b.agents.map(value => uuid(value)) } : { team: uuid(b.team) };
        if (input.agents && input.agents.length > 64) throw new HubProtocolError("invalid");
        return send(res, 200, await guard(() => invitations.invite(ctx, id, input)));
      }
      throw new HttpError(405, "method");
    }
    if (path === "/hub/v1/rooms/events") {
      if (method !== "GET") throw new HttpError(405, "method");
      const authority = deps.roomStreamAuthority?.(), enrollment = authority?.beginProof();
      const streamSession = signedIn();
      if (streams.size >= HUB_STREAM_LIMIT) throw new HubProtocolError("backpressure");
      const streamPerson = personKeyString(await guard(() => ctx.requirePerson()));
      const requestedNotices = query.get("notices"), notices = deps.pairingNotices;
      const postUnread = query.get("postUnread") === "1";
      const noticeVersion = requestedNotices === "3" && deps.companyJoin ? 3 : requestedNotices === "2" || requestedNotices === "3" ? 2 : null;
      const initialNotices = notices && noticeVersion ? await guard(() => notices.forSession(ctx, noticeVersion)) : null;
      if (res.destroyed || streams.size >= HUB_STREAM_LIMIT || !ctx.isCurrent?.()) throw new HubProtocolError("backpressure");
      const membership = enrollment && groupRooms.streamMembership(ctx, streamPerson);
      const deadline = membership && sessions.streamDeadline(streamSession.sessionId);
      const bindings = enrollment && typeof deadline === "number" && !ctx.application
        ? rooms.streamBindings(streamPerson, deadline) : [];
      const last = req.headers["last-event-id"];
      const policyVersion = enrollment ? core.revocationVersion() : undefined;
      const releaseSlot = streamSlot(streamSession.sessionId);
      res.writeHead(200, { ...API_HEADERS, "Content-Type": "text/event-stream; charset=utf-8", ...(req.httpVersionMajor < 2 ? { Connection: "keep-alive" } : {}), "X-Accel-Buffering": "no" });
      let ended = false, queued = 0, tail = Promise.resolve(), noticesRunning = false, noticesDirty = false;
      let offNotices = () => {};
      const projectionLife = new AbortController(), client = budget.client();
      const direct = new Map<string, { binding: typeof bindings[number]; current(): boolean; release(): void }>();
      const close = () => { if (ended) return; ended = true; fast?.release();
        for (const proof of direct.values()) proof.release();
        direct.clear();
        projectionLife.abort(); client.close(); off(); offNotices(); clearInterval(heartbeat); streams.delete(close); releaseSlot(); res.end(); };
      const fast = enrollment && membership && typeof deadline === "number"
        ? authority?.enroll(enrollment, { person: streamPerson, session: streamSession.sessionId,
          rooms: new Set(membership.keys()), deadline }, close) : undefined;
      if (fast && authority && enrollment) {
        for (const binding of bindings) {
          const { room, ownerId, deadline } = binding;
          const proof = authority.enroll(enrollment, { person: streamPerson, session: streamSession.sessionId,
            rooms: new Set(), deadline, direct: { room: room.id, grant: room.grant_id, exposure: room.exposure_id, owner: ownerId } }, close);
          if (proof) direct.set(room.id, { binding, current: proof.current, release: proof.release });
        }
      }
      const window = fast && enrollment && membership && typeof deadline === "number" && !ctx.application
        ? replay.open({
          epoch: enrollment, deadline: Math.min(deadline, ...bindings.map(b => b.deadline)),
          identity: JSON.stringify([streamSession.sessionId, streamPerson, postUnread, policyVersion,
            bindings.map(b => [b.room.id, b.generation])]),
        }, typeof last === "string" ? last : undefined, event => {
          const target = event.audiencePerson ?? event.removedPerson ?? event.readPerson;
          return target ? target === streamPerson : membership.has(event.roomId);
        }) : undefined;
      let complete = !!window?.pending, replayBytes = 0;
      const scopeCurrent = () => window?.timely() && authority?.beginProof() === enrollment &&
        core.revocationVersion() === policyVersion && fast?.current();
      // M-3951 S-1: a viewer-addressed event carries only which room/message; its projection reads the current state when
      // it runs. One such event still waiting in this stream's queue therefore already covers a later identical one: the
      // later one is dropped, never projected twice (each projection re-checks the viewer's authority). It is forgotten
      // as its projection starts, so a change made during a projection is always read again.
      const waiting = new Set<string>();
      const enqueue = (replaying: boolean, ...args: Parameters<RoomListener>) => {
        const [event, unread, route, dispatch] = args;
        const sequence = replay.sequence;
        const writeProjection = (event: RoomEvent, data: Record<string, unknown> | null, useFast = false, check?: () => void, dispatch?: RoomDispatch) => {
          if (ended || !live() || !useFast && !ctx.isCurrent?.()) return close();
          if (!data || replaying && (!complete || !scopeCurrent())) {
            if (replaying) complete = false;
            return;
          }
          const frame = (name: typeof event.type, body: Record<string, unknown>) => `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`;
          const shared = dispatch && sharedRoomFrame(dispatch, event, data, postUnread);
          let payload: string;
          if (shared !== undefined) payload = shared;
          else if (event.includeUnread && (!data.message || !postUnread)) {
            const { unread, ...messageData } = data;
            const unreadFrame = frame("unread.changed", { roomId: event.roomId, unread });
            payload = data.message ? frame(event.type, messageData) + unreadFrame : unreadFrame;
          } else payload = frame(event.type, data);
          if (replaying && (replayBytes += Buffer.byteLength(payload)) > 128 * 1024) {
            complete = false;
            return;
          }
          check?.();
          if (fast && !fast.current() || !client.write(res, replaying || !window ? payload : payload + window.checkpoint(sequence))) close();
        };
        if (ended) return;
        const key = !replaying && event.audiencePerson ? `${event.type}\0${event.roomId}\0${typeof event.data.messageId === "string" ? event.data.messageId : ""}` : null;
        if (key !== null && waiting.has(key)) return;
        if (++queued > 64) return close();
        const release = client.reserve(eventSize(event, dispatch) + 256);
        if (!release) return close();
        if (key !== null) waiting.add(key);
        const projectEvent = () => withHubOperation("hub.sse.project", async () => {
          if (key !== null) waiting.delete(key);
          if (ended) return;
          if (replaying && (!complete || event.audiencePerson && !scopeCurrent())) { complete = false; return; }
          const finishTiming = core.sendTiming?.start("sse.project");
          try {
            let data: Record<string, unknown> | null;
            // Concurrent agent checks can briefly fill the person's physical read slots. Keep this event in the bounded
            // queue and re-read it after a short delay; persistent overload and all other failures still close the stream.
            for (let attempt = 0; ; attempt++) {
              try {
                if (!event.audiencePerson) {
                  const member = membership && membership.get(event.roomId);
                  if (replaying) {
                    if (!member || member.subject !== streamPerson || !scopeCurrent()) { complete = false; return; }
                    return writeProjection(event, groupRooms.replayEvent(member, event), true);
                  }
                  if (fast && member && route && !event.removedPerson) {
                    if (!fast.current()) return close();
                    const projected = groupRooms.streamEvent(member, event, unread, route);
                    if (projected !== undefined) return writeProjection(event, projected, true, undefined, dispatch);
                  }
                  await groupRooms.event(ctx, event, unread, data => writeProjection(event, data));
                  return;
                }
                if (event.type === "invitation.changed") {
                  data = personKeyString(await ctx.requirePerson()) === event.audiencePerson ? {} : null;
                } else if (event.type === "pins.changed") {
                  // M-3340: the person's own pins changed (another tab or device): which room only; the page reads them again.
                  data = personKeyString(await ctx.requirePerson()) === event.audiencePerson ? { roomId: event.roomId } : null;
                } else {
                  if (event.audiencePerson !== streamPerson) return close();
                  const roomId = event.roomId;
                  const project = (view: HubRoomListItem, entries: readonly HubRoomEntryView[]) => {
                    if (event.type === "unread.changed") return { roomId, unread: directUnread(core, view) };
                    if (event.type === "room.changed") return { roomId, room: directRoomView(view, directPresence(view.exposureId),
                      directUnread(core, view), intros.projection(view.exposureId), groupRooms.agents.reported(view.exposureId)) };
                    const message = directMessages(view, entries, streamSession.displayName).find(m => m.id === event.data.messageId);
                    return message ? { roomId, message } : null;
                  };
                  let messageId: string | undefined;
                  if (event.type !== "unread.changed" && event.type !== "room.changed") {
                    if (typeof event.data.messageId !== "string") throw new HubProtocolError("invalid");
                    messageId = event.data.messageId;
                  }
                  const enrolled = direct.get(roomId);
                  if (enrolled) {
                    await rooms.streamDirect(ctx, enrolled.binding, enrolled.current, messageId,
                      (view, entries, check) => writeProjection(event, project(view, entries), true, check));
                    return;
                  }
                  if (messageId === undefined) data = project(await rooms.view(ctx, roomId, true), []);
                  else {
                    // Outside the polling allowance. The exact-message read owns the full proof.
                    const page = await rooms.readStreamMessage(ctx, roomId, messageId);
                    data = project(page.room, page.entries);
                  }
                }
                break;
              } catch (error) {
                if (!(error instanceof HubProtocolError) || error.code !== "backpressure" || attempt >= 3) throw error;
                await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt));
                if (ended || !live() || !ctx.isCurrent?.()) return close();
              }
            }
            writeProjection(event, data);
          } finally { finishTiming?.(); }
        });
        // Person-addressed updates target only this viewer. Preserve the
        // direct promise chain, with the same byte and ordering fences.
        tail = tail.then(event.audiencePerson ? projectEvent : () => projections.run(projectionLife.signal, projectEvent))
          .catch(close).finally(() => { release(); queued--; });
      };
      // Snapshot, attach and queue without yielding. Live callbacks append
      // after the replay barrier, sharing the same pacing and 64-event limit.
      const off = groupRooms.subscribe(streamPerson, (...args) => enqueue(false, ...args));
      let flushed: (() => void) | undefined;
      if (last) {
        // Keep the queue ordered, but let the opening bytes reach the socket
        // before any reconnect work competes with other tabs opening.
        tail = new Promise<void>(resolve => { flushed = () => { setImmediate(resolve); }; });
        for (const event of window?.pending?.splice(0) ?? []) enqueue(true, event);
        tail = tail.then(() => {
          if (ended || !live() || !ctx.isCurrent?.() || fast && !fast.current()) return close();
          const proven = Boolean(complete && scopeCurrent());
          const marker = `event: room.resume\ndata: ${JSON.stringify({ complete: proven })}\n\n`;
          if (!client.write(res, marker + (window?.checkpoint(window.through) ?? ""))) close();
        }).catch(close);
      }
      const pushNotices = async () => {
        if (ended || !notices || !noticeVersion) return;
        if (noticesRunning) { noticesDirty = true; return; }
        noticesRunning = true;
        try {
          do {
            noticesDirty = false;
            await projections.run(projectionLife.signal, async () => {
              const rows = await notices.forSession(ctx, noticeVersion);
              if (ended || !live() || !ctx.isCurrent?.()) return close();
              const payload = `event: notices\ndata: ${JSON.stringify({ notices: rows })}\n\n`;
              if (fast && !fast.current() || !client.write(res, payload)) close();
            });
          } while (!ended && noticesDirty);
        } catch { close(); } finally { noticesRunning = false; }
      };
      const heartbeat = beat(projectionLife.signal, () => {
        if (!live() || !ctx.isCurrent?.() || fast && !fast.current()) return close();
        if (fast) {
          const nextDeadline = sessions.streamDeadline(streamSession.sessionId);
          if (nextDeadline === null) return close();
          fast.renew(nextDeadline);
          if (!fast.current()) return close();
        }
        if (!client.write(res, ": heartbeat\n\n")) close();
      }, close);
      try { if (notices && noticeVersion) offNotices = notices.subscribe(() => void withHubOperation("hub.sse.notices", pushNotices)); }
      catch { close(); return; }
      streams.set(close, streamSession.sessionId); res.on("close", close);
      if (initialNotices && (!client.write(res, `event: notices\ndata: ${JSON.stringify({ notices: initialNotices })}\n\n`))) return close();
      const connected = `${buildEvent(query)}: connected\n\n`;
      if (flushed) {
        if (!client.write(res, connected, flushed)) close();
      } else if (!client.write(res, connected + (window?.checkpoint(window.through) ?? ""))) close();
      return;
    }
    if (path === "/hub/v1/rooms") {
      if (method === "GET") { signedIn();
        const v2 = query.get("v") === "2";
        const view = await guard(() => rooms.listAuthorized(ctx, true));
        // Cached clients draw every row as a direct agent conversation. New roomList() opts into group rows.
        if (!v2) return send(res, 200, { ...(view.hasRemovedChat ? { hasRemovedChat: true } : {}), rooms: projectGrantList(view.grantProof, proof => view.rooms.map(room => ({ ...room, ...intros.projection(room.exposureId), ...quota.roomProjection(room, proof) }))) });
        const groups = await guard(() => groupRooms.list(ctx, view.chatUse));
        const pending = invitations ? await guard(() => invitations.pending(ctx)) : null;
        const ownerRequests = roomAgentRequests && query.get("ownerRequests") === "1" ? await guard(() => roomAgentRequests.pendingCount(ctx)) : 0;
        return send(res, 200, { ...(view.hasRemovedChat ? { hasRemovedChat: true } : {}), ...groups, invitations: (pending?.invitations.length ?? 0) + ownerRequests, rooms: [...groups.rooms, ...directRows(view)] }); }
      if (method === "POST") {
        csrf(); const b = await body();
        if (b.exposureId === undefined) return send(res, 200, await guard(() => groupRooms.create(ctx, b)));
        const room = await guard(() => rooms.open(ctx, uuid(b.exposureId), b.grantId === undefined ? undefined : uuid(b.grantId)));
        return send(res, 200, { room: { id: room.id, exposureId: room.exposureId, grantId: room.grantId, state: room.state, exposureName: room.exposure.displayName, features: rooms.features(room.exposure.fleetId), ...intros.projection(room.exposureId), ...quota.roomProjection(room, room.grantProof) } });
      }
      throw new HttpError(405, "method");
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)$/))) {
      signedIn(); const roomId = uuid(r[1]);
      if (groupRooms.has(roomId)) {
        if (method === "GET") {
          const view = await guard(() => groupRooms.detail(ctx, roomId));
          const invited = invitations && view.me.role === "manager" && !view.room.archived ? await guard(() => invitations.forRoom(ctx, roomId)) : [];
          const ownerRequests = roomAgentRequests && view.me.role === "manager" && !view.room.archived
            ? await guard(() => roomAgentRequests.forRoom(ctx, roomId)) : null;
          return send(res, 200, { ...view, invited, ...(ownerRequests ? {
            settings: { ...view.settings, ownerAgentRequests: true }, agentRequests: ownerRequests,
          } : {}) });
        }
        if (method === "PATCH") {
          csrf(); const b = await body();
          const hidden = b.assistantChatHidden;
          if (Object.keys(b).length === 1 && typeof hidden === "boolean") {
            await guard(() => groupRooms.setAssistantChatHidden(ctx, roomId, hidden));
            return send(res,200,{ok:true});
          }
          return send(res, 200, await guard(() => groupRooms.patch(ctx, roomId, b)));
        }
      } else if(method==="PATCH") {
        csrf();const b=await body();
        if (Object.keys(b).length === 1 && b.hideChatGrant !== undefined) {
          await guard(() => rooms.hideChat(ctx, roomId, uuid(b.hideChatGrant)));
          return send(res,200,{ok:true});
        }
        if(Object.keys(b).length!==1||typeof b.directMessagesMuted!=="boolean")throw new HubProtocolError("invalid");
        const room=await guard(()=>rooms.view(ctx,roomId));await ctx.current();directPosts.setMuted(roomId,personKeyString(room.asker),b.directMessagesMuted);return send(res,200,{ok:true});
      } else if (method === "GET") {
        const room = await guard(() => rooms.view(ctx, roomId, true)); const person = personKeyString(room.asker), name = signedIn().displayName;
        return send(res, 200, { room: directRoomView(room, directPresence(room.exposureId), directUnread(core, room), intros.projection(room.exposureId), groupRooms.agents.reported(room.exposureId)), me: { id: person, role: "member" },
          members: [{ id: person, kind: "person", name, role: "member", presence: "online" }, { id: room.exposureId, kind: "agent", name: room.exposureName,
            ...(room.answerOnly?{answerOnly:true}:{}), owner: { name: room.ownerName }, role: "member", presence: directPresence(room.exposureId), canAsk: room.state === "active" }],
          settings: { allMention: false, historyForNew: "all" }, invited: [] });
      }
      throw new HttpError(405, "method");
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/members(?:\/([^/]+))?$/))) {
      csrf(); const roomId = uuid(r[1]), memberId = r[2] ? uuid(r[2]) : null;
      if (method === "POST" && !memberId) { const b = await body(); return send(res, 200, await guard(() => groupRooms.add(ctx, roomId, b))); }
      if (method === "DELETE" && memberId) return send(res, 200, await guard(() => groupRooms.changeMember(ctx, roomId, memberId)));
      if (method === "PATCH" && memberId) { const b = await body(); if (Object.keys(b).length !== 1 || !["manager", "member"].includes(String(b.role))) throw new HubProtocolError("invalid");
        return send(res, 200, await guard(() => groupRooms.changeMember(ctx, roomId, memberId, b.role as "manager" | "member"))); }
      throw new HttpError(405, "method");
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/read$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body(), roomId = uuid(r[1]);
      // M-4116: `{}` reads the whole room (Mark as read from the list); `{ upTo }` reads through that message (an open room).
      if (groupRooms.has(roomId)) return send(res, 200, await guard(() => groupRooms.markRead(ctx, roomId, b.upTo)));
      const room = await guard(() => rooms.view(ctx, roomId)); markDirectRead(core, roomId, b.upTo === undefined ? null : str(b.upTo));
      groupRooms.publish({ type: "unread.changed", roomId, data: { roomId }, audiencePerson: personKeyString(room.asker) }); return send(res, 200, { ok: true });
    }
    // M-3533 R1: a group room's office, for its members (room-office-v1; 404 while the Hub does not offer it).
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/office\/state$/))) {
      if (method !== "GET") throw new HttpError(405, "method");
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      signedIn(); const roomId = uuid(r[1]);
      if (!groupRooms.has(roomId)) throw new HttpError(404, "not-found");
      return send(res, 200, await guard(() => groupRooms.officeState(ctx, roomId)));
    }
    // M-3340: personal pins in a group room — the signed-in person's own (GET), pin (PUT) or unpin (DELETE) one message.
    // M-4395: and in an agent's one-to-one chat (a direct room): the asker's own, behind the asker's own view of the room
    // (anyone else: not-found), each shown as the room shows it now (readStreamMessage, directMessages).
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/pins$/))) {
      if (method !== "GET") throw new HttpError(405, "method");
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      const s = signedIn(); const roomId = uuid(r[1]);
      if (groupRooms.has(roomId)) return send(res, 200, await guard(() => groupRooms.pins(ctx, roomId)));
      return send(res, 200, { pins: await directPinsView(roomId, s.displayName) });
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/pins\/([^/]+)$/))) {
      if (method !== "PUT" && method !== "DELETE") throw new HttpError(405, "method");
      csrf(); const s = signedIn(); const roomId = uuid(r[1]);
      if (groupRooms.has(roomId)) return send(res, 200, await guard(() => groupRooms.pin(ctx, roomId, r![2], method === "PUT")));
      // A browser sends an answer's id with its colon encoded (`<id>%3Aanswer`): one path segment, decoded once, then checked.
      let messageId: string;
      try { messageId = decodeURIComponent(r[2]); } catch { throw new HubProtocolError("invalid"); }
      if (!DIRECT_PIN_ID.test(messageId)) throw new HubProtocolError("invalid");
      if (method === "PUT") {
        // Only what the room shows the asker now: a question, its answer or a post — never a room line or a removed one.
        const page = await guard(() => rooms.readStreamMessage(ctx, roomId, messageId));
        const shown = directMessages(page.room, page.entries, s.displayName).find((x) => x.id === messageId);
        // An answer's id is shown before there is an answer (the "working…" row): only a real one can be pinned.
        if (!shown || shown.removed || (messageId.endsWith(":answer") && shown.replyTo === undefined)) throw new HubProtocolError("not-found");
        if (shown.author.kind === "system") throw new HubProtocolError("invalid");
      }
      await guard(() => rooms.setDirectPin(ctx, roomId, messageId, method === "PUT"));
      // The asker's other tabs and devices read their pins again; the event says only which room.
      groupRooms.publish({ type: "pins.changed", roomId, data: { roomId }, audiencePerson: personKeyString(s.person) });
      return send(res, 200, { pins: await directPinsView(roomId, s.displayName) });
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/messages\/([^/]+)$/))) {
      if (method !== "DELETE") throw new HttpError(405, "method");
      const viewer = signedIn();
      csrf();
      const roomId = uuid(r[1]), messageId = uuid(r[2]);
      if (groupRooms.has(roomId)) return send(res, 200, await guard(() => groupRooms.deleteMessage(ctx, roomId, messageId)));
      const result = await guard(() => rooms.deleteOwnQuestion(ctx, roomId, messageId));
      const audiencePerson = personKeyString(viewer.person);
      for (const id of result.related ? [messageId, result.related] : [messageId]) {
        groupRooms.publish({ type: "message.updated", roomId, data: { roomId, messageId: id }, audiencePerson });
        groupRooms.publish({ type: "message.updated", roomId, data: { roomId, messageId: id + ":answer" }, audiencePerson });
      }
      groupRooms.publish({ type: "room.changed", roomId, data: { roomId }, audiencePerson });
      return send(res, 200, result);
    }
    // M-5858: room managers withdraw only the confirmed waiting question ids visible to them in a group room.
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/withdraw-waiting$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      signedIn(); csrf();
      const roomId = uuid(r[1]);
      if (!groupRooms.has(roomId)) throw new HttpError(404, "not-found");
      const b = await body();
      return send(res, 200, await guard(() => groupRooms.withdrawAllWaiting(ctx, roomId, b)));
    }
    // M-4399: the asker withdraws their own open question (it stays; its open answers end). Group rooms and 1:1 chats.
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/messages\/([^/]+)\/withdraw$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      const viewer = signedIn();
      csrf();
      const roomId = uuid(r[1]), messageId = uuid(r[2]);
      if (groupRooms.has(roomId)) {
        const result = await guard(() => groupRooms.withdrawQuestion(ctx, roomId, messageId));
        return send(res, 200, { ok: true, withdrawn: result.withdrawn });
      }
      const result = await guard(() => rooms.withdrawOwnQuestion(ctx, roomId, messageId));
      if (!result.ok) return send(res, 409, { code: "not-open" });
      const audiencePerson = personKeyString(viewer.person);
      groupRooms.publish({ type: "message.updated", roomId, data: { roomId, messageId }, audiencePerson });
      groupRooms.publish({ type: "message.updated", roomId, data: { roomId, messageId: messageId + ":answer" }, audiencePerson });
      groupRooms.publish({ type: "room.changed", roomId, data: { roomId }, audiencePerson });
      return send(res, 200, { ok: true, withdrawn: 1 });
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/messages\/([^/]+)\/reactions$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const roomId = uuid(r[1]);
      if (!groupRooms.has(roomId)) throw new HttpError(404, "not-found");
      const b = await body(); return send(res, 200, await guard(() => groupRooms.react(ctx, roomId, r![2], b)));
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/buttons$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body(), roomId = uuid(r[1]);
      // M-3127: a group room's answer buttons and polls (the same body as a direct chat's).
      if (groupRooms.has(roomId)) return send(res, 200, await guard(() => groupRooms.click(ctx, roomId, b)));
      return send(res, 200, { receipt: await guard(() => rooms.buttons.click(ctx, roomId, b)) });
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/messages$/))) {
      const roomId = uuid(r[1]);
      if (method === "GET") {
        // Commit any session expiry before returning a sign-in failure.
        const { group, s } = core.atomic(() => ({ group: groupRooms.has(roomId), s: sessions.session(ctx.token) }));
        if (!s) throw new SignedOut();
        askedBy.set(req, s.person);
        if (group) return send(res, 200, await guard(() => groupRooms.messages(ctx, roomId, query.get("before"), int(query.get("limit") ?? "50"))));
        // #3226 B + G: the room comes with its entries, fresh each poll — its view (state, grant's end, what its link
        // negotiated) and its quota projection (G; absent when hidden or not shared).
        const { entries, room: view, more } = await guard(() => rooms.readPage(ctx, roomId, int(query.get("after") ?? "0"), s.sessionId,
          query.has("after") ? undefined : { before: query.get("before"), limit: int(query.get("limit") ?? "50") }, true, {
            person: s.person, sessionId: s.sessionId,
            project: (db, room, proof) => ({ ...intros.projection(room.exposureId, db), ...quota.roomProjection(room, proof, db) }),
          }));
        let messages = directMessages(view, entries, s.displayName);
        const cursor = query.get("before"), index = cursor ? messages.findIndex(m => m.id === cursor) : -1;
        if (index >= 0) messages = messages.slice(0, index);
        const limit = int(query.get("limit") ?? "50"), overflow = !query.has("after") && messages.length > limit;
        if (overflow) messages = messages.slice(-limit);
        return send(res, 200, { entries, room: view, messages, more: (more ?? false) || overflow });
      }
      if (groupRooms.has(roomId)) {
        if (method === "POST") { csrf(); const b = await body(); return send(res, 200, await guard(() => groupRooms.post(ctx, roomId, b))); }
        throw new HttpError(405, "method");
      }
      if (method === "POST") {
        csrf(); const b = await body();
        const files = b.files === undefined ? [] : Array.isArray(b.files) && b.files.length <= 10 ? b.files.map(uuid) : (() => { throw new HubProtocolError("invalid"); })();
        // M-5924: what a reply answers: a message, or an answer (`<id>:answer`), of this chat.
        const replyTo = b.replyTo === undefined ? undefined
          : typeof b.replyTo === "string" && b.replyTo.length <= 43 ? uuid(b.replyTo.replace(/:answer$/, "")) + (b.replyTo.endsWith(":answer") ? ":answer" : "")
          : (() => { throw new HubProtocolError("invalid"); })();
        if (b.mentions !== undefined && (!Array.isArray(b.mentions) || b.mentions.length > 64)) throw new HubProtocolError("invalid");
        if (b.mentions?.length) {
          // M-3604: the shared room composer names the room's own agent when the text @-mentions it ("@Desk …"). In a 1:1
          // that agent is the only one, so the mention changes nothing: the question goes as written. Anything else stays refused.
          const own = (await guard(() => rooms.view(ctx, roomId))).exposureId;
          if (!b.mentions.every((x: unknown) => x === own || x === "all")) throw new HubProtocolError("invalid");
        }
        const finishTiming = core.sendTiming?.start("submit");
        try {
        const receipt = await guard(() => rooms.ask(ctx, roomId, uuid(b.idempotencyKey), typeof b.text === "string" ? b.text : "", files, replyTo));
        const session = signedIn(), author = personKeyString(session.person);
        groupRooms.publish({ type: "message.added", roomId, data: { roomId, messageId: receipt.messageId }, audiencePerson: author });
        return send(res, 200, { id: receipt.messageId, roomId, at: receipt.at, author: { kind: "person", id: author, name: session.displayName },
          text: typeof b.text === "string" ? b.text : "", mentions: [], ...(replyTo ? { replyTo } : {}), idempotencyKey: b.idempotencyKey, receiptStage: receipt.stage, receipt });
        } finally { finishTiming?.(); }
      }
      throw new HttpError(405, "method");
    }
    // attachments-v1: the asker's upload (raw body, streamed under the file limit) and the room's files.
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/files$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      // Nothing of the body is read until the request is admitted: a closed connection, never a buffer, for a refusal.
      res.once("finish", () => { if (!req.readableEnded) req.destroy(); });
      const roomId = uuid(r[1]); const s = csrf();
      const store = deps.attachments; if (!store) throw new HubProtocolError("incompatible");
      const name = fileName(req.headers["x-file-name"]);
      const declared = req.headers["content-length"];
      if (declared === undefined || !/^\d{1,10}$/.test(declared)) throw new HttpError(411, "length-required");
      if (Number(declared) > store.limits.fileBytes) throw new HttpError(413, "too-large");
      // At most UPLOADS_PER_SESSION bodies per session and UPLOADS_TOTAL in all are read at once.
      if ((uploading.get(s.sessionId) ?? 0) >= UPLOADS_PER_SESSION || uploadingTotal >= UPLOADS_TOTAL) throw new HubProtocolError("backpressure");
      uploading.set(s.sessionId, (uploading.get(s.sessionId) ?? 0) + 1); uploadingTotal++;
      try {
        // M-3125: a group room's member uploads the same way (HubGroupRooms has the same three methods).
        const owner = groupRooms.has(roomId) ? groupRooms : rooms;
        await guard(() => owner.uploadAdmit(ctx, roomId, Number(declared)));
        const bytes = await readRaw(req, Number(declared)); if (!live()) throw new HubProtocolError("unavailable");
        if (bytes.length !== Number(declared)) throw new HubProtocolError("invalid");
        return send(res, 200, { file: await guard(() => owner.upload(ctx, roomId, name, bytes, undefined, () => live() && !res.destroyed)) });
      } finally {
        const n = (uploading.get(s.sessionId) ?? 1) - 1; if (n > 0) uploading.set(s.sessionId, n); else uploading.delete(s.sessionId); uploadingTotal--;
      }
    }
    // `/inline` (a plain path, as the shared thread's renderer takes it) is the same as `?inline=1`: images only.
    // M-3533 R2b: a room agent's disc or portrait, for the room's members. `?v=` is the hash the room showed: kept while it matches.
    // M-3533 R2c: and one pose of its own character (its strip's PNG), the same way.
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/agents\/([^/]+)\/(?:picture\/(disc|portrait)|character\/([A-Za-z]{1,16}))$/))) {
      if (method !== "GET") throw new HttpError(405, "method");
      const roomId = uuid(r[1]), exposureId = uuid(r[2]); signedIn();
      const file = await guard(() => r![3] ? groupRooms.picture(ctx, roomId, exposureId, r![3] as "disc" | "portrait") : groupRooms.characterStrip(ctx, roomId, exposureId, r![4]!));
      const etag = `"${file.sha256}"`;
      const headers = { "Content-Type": file.mime, "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": query.get("v") === file.sha256 ? "private, max-age=86400" : "private, no-cache",
        ETag: etag, "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin" };
      const match = req.headers["if-none-match"];
      if (typeof match === "string" && match.split(",").some(tag => tag.trim() === etag)) { res.writeHead(304, headers); res.end(); return; }
      res.writeHead(200, { ...headers, "Content-Length": String(file.bytes.length) });
      res.end(file.bytes); return;
    }
    if ((r = m(/^\/hub\/v1\/rooms\/([^/]+)\/files\/([^/]+)(\/inline)?$/))) {
      if (method !== "GET") throw new HttpError(405, "method");
      const roomId = uuid(r[1]), fileId = uuid(r[2]); signedIn();
      const file = await guard(() => (groupRooms.has(roomId) ? groupRooms : rooms).download(ctx, roomId, fileId, () => live() && !res.destroyed));
      // Never executed or sniffed: a download, in a sandbox; only a magic-checked image may show inline when asked.
      const inline = (query.get("inline") === "1" || r[3] === "/inline") && file.image;
      res.writeHead(200, { "Content-Type": file.mime, "Content-Length": String(file.bytes.length), "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}` });
      res.end(file.bytes); return;
    }
    if (path === "/hub/v1/audit") {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn();
      const exposureId = query.get("exposureId"), after = query.get("after");
      return send(res, 200, { records: await guard(() => deps.audit.read(ctx, { ...(exposureId ? { exposureId: uuid(exposureId) } : {}), ...(after ? { after: int(after) } : {}) })) });
    }
    if (path === "/hub/v1/audit/record" || path === "/hub/v1/audit/record/search") {
      // M-5866: the recorder's own record, for whoever may view the audit log. The filters come in the body, never in the address.
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      if (path.endsWith("/search")) {
        if (method !== "POST") throw new HttpError(405, "method");
        csrf(); const input = await body();
        // Whether the recorder is on is only for whoever may read the record.
        if (!auditSearch) { await guard(() => core.management(ctx, "audit.view")); throw new HubProtocolError("unavailable"); }
        return send(res, 200, await guard(() => auditSearch.search(ctx, input)));
      }
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); const permit = await guard(() => core.management(ctx, "audit.view")); permit.assertCurrent();
      const mayExport = !!auditExport && await auditExport.may(ctx); permit.assertCurrent();
      return send(res, 200, { on: !!deps.auditRecord, coverage: auditSearch?.coverage() ?? null, export: mayExport });
    }
    if ((r = m(/^\/hub\/v1\/audit\/record\/export(?:\/([0-9a-f-]{36})\/(cancel|file))?$/))) {
      // M-5866: the record as a file, for whoever may view and export it. No address gives it without the sign-in that asked.
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      const id = r[1] ? uuid(r[1]) : null, act = r[2];
      if (method !== (act === "cancel" ? "POST" : act === "file" ? "GET" : method === "POST" ? "POST" : "GET")) throw new HttpError(405, "method");
      const input = method === "POST" ? (csrf(), await body()) : (signedIn(), null);
      if (!auditExport) { if (!deps.management) throw new HubProtocolError("denied"); await guard(() => core.management(ctx, "audit.view")); await guard(() => core.management(ctx, "audit.export")); throw new HubProtocolError("unavailable"); }
      // Its checks go on after this request; they don't keep the sign-in from going idle.
      const later = sessions.context(req, false);
      if (!id) return send(res, 200, await guard(() => method === "POST" ? auditExport.start(later, input) : auditExport.status(later)));
      if (act === "cancel") return send(res, 200, await guard(() => auditExport.cancel(later, id)));
      const file = await guard(() => auditExport.file(later, id));
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Content-Length": String(file.bytes), "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Disposition": `attachment; filename="${file.name}"` });
      // Cut short, not finished with less: the length above tells the browser. The end of the file cuts it as well, also while the browser takes nothing.
      const cut = () => { res.destroy(); };
      file.over.addEventListener("abort", cut); res.once("close", () => file.over.removeEventListener("abort", cut));
      try {
        for await (const piece of file.pieces()) {
          if (!live()) cut();
          if (res.destroyed) break;
          if (!res.write(piece)) await new Promise<void>(next => { const on = () => { res.off("drain", on); res.off("close", on); next(); }; res.on("drain", on); res.on("close", on); });
        }
        if (!res.destroyed) res.end();
      } catch { cut(); }
      return;
    }
    if (path === "/hub/v1/audit/record/notices" || /^\/hub\/v1\/audit\/record\/notices\/[1-9][0-9]{0,8}\/seen$/.test(path)) {
      // M-5865: how long the record keeps events, told to every administrator until they put it away.
      if ([...query.keys()].length) throw new HubProtocolError("invalid");
      const notices = deps.auditRecord?.recorder?.notices, seen = path.endsWith("/seen");
      if (method !== (seen ? "POST" : "GET")) throw new HttpError(405, "method");
      if (seen) csrf(); else signedIn();
      const permit = await guard(() => core.management(ctx, "hub.admin")); permit.assertCurrent();
      if (permit.actor.kind !== "directory") throw new HubProtocolError("denied");
      const me = personKeyString(permit.actor.person);
      if (!seen) { const started = notices?.started(me); return send(res, 200, { notices: notices?.open(me) ?? [], ...(started ? { started } : {}) }); }
      notices?.seen(Number(path.split("/")[6]), me); return send(res, 200, { ok: true });
    }
    if (path === "/hub/v1/pairings") {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn();
      const me = personKeyString(await guard(() => ctx.requirePerson())), now = core.now();
      const own = deps.store.read().pairings.filter((p) => p.expiresAt > now && personKeyString(p.owner) === me);
      const mine = own.filter((p) => p.state === "pending")
        .map((p) => ({ id: p.id, fingerprint: p.fingerprint, expiresAt: p.expiresAt, ownerConfirmed: p.ownerConfirmed, adminApproved: p.adminApproved,
          kind: p.automatic ? "quick" : "manual", ...(p.automatic ? { label: p.automatic.label } : {}) }));
      // M-5221: codes nobody has used yet, in a list of their own: a page from before this one reads a fingerprint on every
      // row of `pairings`, and these have none. Never the code (only its hash is kept).
      const unused = own.filter((p) => p.state === "offered").map((p) => ({ id: p.id, expiresAt: p.expiresAt, ...(p.automatic ? { label: p.automatic.label } : {}) }));
      return send(res, 200, { pairings: mine, unused });
    }
    if ((r = m(/^\/hub\/v1\/pairings\/([^/]+)\/cancel$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); await guard(() => deps.pairing.cancelOwned(ctx, uuid(r![1]))); return send(res, 200, { ok: true });
    }
    if ((r = m(/^\/hub\/v1\/pairings\/([^/]+)\/confirm$/))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body(); const fp = str(b.fingerprint, 64);
      if (!HEX64.test(fp)) throw new HubProtocolError("invalid");
      await guard(() => deps.pairing.confirmOwner(ctx, uuid(r![1]), fp)); return send(res, 200, { ok: true });
    }
    // #3298 S-89: the group routes (404 until S-88's control is composed), ahead of the other admin routes.
    if (await handleGroupHttp(deps.groupHttp, { path, method, signedIn, csrf, body, send: (status, value, headers) => send(res, status, value, headers),
      // The synchronous fence is this server's lifetime and the session row; who is asking is only ever the session's own require*.
      ctx: { requestId: ctx.requestId, current: () => live() && ctx.isCurrent?.() === true, requireAdmin: () => ctx.requireAdmin(), requirePerson: () => ctx.requirePerson(),roleContext:ctx } })) return;
    // M-2682: Administration → This Hub (what it is; its rename through the host's writer for sealed settings).
    if (await handleHubDirectorySettingsHttp(deps.directorySettings, { req, res, path, method, query, signedIn, csrf, body,
      send: (status, value) => send(res, status, value), sessions,
      ...(deps.directoryResponse ? { capture: (proof: () => boolean) => deps.directoryResponse!.capture(req, res, proof) } : {}),
      ctx: { token: ctx.token, requestId: ctx.requestId, current: () => live() && ctx.isCurrent?.() === true, requireAdmin: () => ctx.requireAdmin(),...(deps.roleAdmin&&deps.management?{configuredRoot:deps.config.administrator,authorizeAdmin:()=>deps.management!.require(ctx,"hub.admin")}: {}) } })) return;
    if (await handleHubSettingsHttp(deps.hubSettings ? { ...deps.hubSettings, name: deps.config.name } : undefined, { path, method, signedIn, csrf, body,
      send: (status, value) => send(res, status, value),
      ctx: { requestId: ctx.requestId, current: () => live() && ctx.isCurrent?.() === true, requireAdmin: () => ctx.requireAdmin() },
      audit: (event) => core.atomic((_db, tx) => core.audit(tx, { requestId: event.requestId, actor: { kind: "person", person: event.actor.person }, action: event.action,
        result: event.result, ...(event.reasonCode ? { reasonCode: event.reasonCode } : {}) })) })) return;
    // M-3887: AgEnD on this Hub — the host's own update card; a press is the configured administrator's only.
    if (await handleHubSelfUpdateHttp(deps.selfUpdate, { path, method, signedIn, csrf, body,
      send: (status, value) => send(res, status, value),
      recommended: () => recommendations.settings().recommendedVersion ?? null,
      ctx: { requestId: ctx.requestId, current: () => live() && ctx.isCurrent?.() === true, requireAdmin: () => ctx.requireAdmin(),
        isConfiguredAdmin: person => personKeyString(person) === personKeyString(deps.config.administrator),
        requireReader: () => guard(async () => { const permit = await core.management(ctx, "hub.admin"); permit.assertCurrent(); return permit; }) },
      audit: (event) => core.atomic((_db, tx) => core.audit(tx, { requestId: event.requestId, actor: { kind: "person", person: event.actor.person }, action: event.action,
        result: event.result, ...(event.reasonCode ? { reasonCode: event.reasonCode } : {}) })) })) return;
    if (path === "/hub/v1/admin/dashboard") {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); const permit = await guard(() => core.management(ctx, "hub.admin"));
      return send(res, 200, dashboard.view(query, permit));
    }
    if (path.startsWith("/hub/v1/admin/")) return admin(req, res, path, ctx, method, signedIn, csrf, body, guard);
    throw new HttpError(404, "not-found");
  }

  async function admin(req: IncomingMessage, res: ServerResponse, path: string, ctx: ReturnType<HubSessions["context"]>, method: string,
    signedIn: () => unknown, csrf: () => unknown, body: () => Promise<Record<string, unknown>>, guard: <T>(w: () => Promise<T>) => Promise<T>): Promise<void> {
    let r: RegExpExecArray | null;
    // M-3592: how long a sign-in lasts (absolute and idle), the administrator's.
    if (path === "/hub/v1/admin/session-limits") {
      if ((req.url ?? "").includes("?")) throw new HubProtocolError("invalid");
      if (method !== "GET" && method !== "PUT") throw new HttpError(405, "method");
      try {
        if (method === "GET") { signedIn(); return send(res, 200, await guard(() => sessionLimits.settings(ctx))); }
        csrf(); const input = await body(); return send(res, 200, await guard(() => sessionLimits.save(ctx, input)));
      } catch (error) {
        if (!(error instanceof HubSessionLimitRefusal)) throw error;
        return send(res, error.status, { code: error.code });
      }
    }
    // #5946: whether an agent shared for the first time is asked one test question.
    if (path === "/hub/v1/admin/agent-tests") {
      if ((req.url ?? "").includes("?")) throw new HubProtocolError("invalid");
      if (method === "GET") { signedIn(); return send(res, 200, await guard(() => tests.settings(ctx))); }
      if (method !== "PUT") throw new HttpError(405, "method");
      csrf(); const input = await body(); return send(res, 200, await guard(() => tests.save(ctx, input)));
    }
    if (path === "/hub/v1/admin/recommended-version" || path === "/hub/v1/admin/recommended-version/preview") {
      try {
        if (path.endsWith("/preview")) {
          if (method !== "POST") throw new HttpError(405, "method");
          csrf(); return send(res, 200, await recommendations.preview(ctx, await body()));
        }
        if (method === "GET") { signedIn(); const permit = await core.management(ctx, "hub.admin"); permit.assertCurrent(); return send(res, 200, recommendations.settings()); }
        if (method !== "PUT") throw new HttpError(405, "method");
        csrf(); return send(res, 200, await recommendations.save(ctx, await body()));
      } catch (error) {
        if (!(error instanceof HubRecommendationRefusal)) throw error;
        return send(res, error.status, { code: error.code, ...(error.version ? { version: error.version } : {}) });
      }
    }
    if (path === "/hub/v1/admin/fleet-updates" || /^\/hub\/v1\/admin\/fleet-updates\/[^/]+\/cancel$/.test(path)) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf();
      try {
        const b = await body();
        if (path.endsWith("/cancel") && Object.keys(b).length) throw new HubProtocolError("invalid");
        return send(res, 200, path.endsWith("/cancel") ? await fleetUpdates.cancel(ctx, path.split("/")[5]!) : await fleetUpdates.request(ctx, b));
      } catch (error) { if (!(error instanceof HubFleetUpdateRefusal)) throw error; return send(res, error.status, { code: error.code }); }
    }
    if (path === "/hub/v1/admin/overview") {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn();
      const scoped=deps.roleAdmin&&deps.management?await guard(()=>hubAdminOverviewPermit(ctx,deps.management!)):null;
      if(!scoped)await guard(()=>ctx.requireAdmin());
      const canFleets=scoped?.fleets??true,canJoin=scoped?.joining??true;
      const now = core.now(), recommendation = canFleets?recommendations.settings():null;
      if(canFleets)fleetUpdates.reconcile();
      const overview = core.atomic(db => {
        scoped?.assertCurrent();
        const state = deps.store.read();
        const joinDisplays = canFleets ? deps.companyJoin?.fleetDisplays?.(state.fleets.map(f => f.id)) : undefined;
        const name = (key: { realm: string; objectId: string }) => {
          const id = personKeyString(key);
          const row = db.prepare("SELECT display_name, login_label FROM hub_people WHERE person=?").get(id) as { display_name: string; login_label: string } | undefined;
          return row ? { name: row.display_name, login: row.login_label, person: { realm: key.realm, objectId: key.objectId } } : null;
        };
        const result={
          permissions:[...(canFleets?["fleets.manage"]:[]),...(canJoin?["join.manage"]:[])],
          ...(recommendation?{recommendedVersion:recommendation.recommendedVersion,recommendationRevision:recommendation.revision}:{}),
          fleets: !canFleets?[]:state.fleets.map((f) => ({ id: f.id, status: f.status, generation: f.generation, owner: name(f.owner), label: f.label ?? null, ...fleetVersions.view(f.id, recommendation!.recommendedVersion, db), recommendationNotifiedAt: recommendations.notifiedAt(f.id, recommendation!, db), updatesAllowed: fleetUpdates.allowed(f.id, db, state), updateRequest: fleetUpdates.view(f.id, db),
            ...(joinDisplays?.get(f.id) ?? deps.companyJoin?.fleetDisplay(f.id) ?? { source: null, createdAt: null }) })),
          pairings: !canJoin?[]:state.pairings.filter((p) => p.expiresAt > now && (p.state === "offered" || p.state === "pending"))
            .map((p) => ({ id: p.id, state: p.state, expiresAt: p.expiresAt, fingerprint: p.fingerprint, ownerConfirmed: p.ownerConfirmed, adminApproved: p.adminApproved, owner: name(p.owner) })),
        };
        scoped?.assertCurrent();
        return result;
      }, { assertCurrent: () => { core.check(); if(ctx.isCurrent?.()!==true)throw new HubProtocolError("unavailable"); } });
      return send(res,200,overview);
    }
    if (path === "/hub/v1/admin/pairings") {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body(); const login = str(b.login).trim();
      const owner = await guard(() => pairingOwnerByLogin(core, ctx, login));
      if (!owner) throw new HubProtocolError("not-found");
      const offer = await guard(() => deps.pairing.create(ctx, owner));
      return send(res, 200, { ...offer, memberOrigin: deps.config.memberOrigin });
    }
    if ((r = /^\/hub\/v1\/admin\/pairings\/([^/]+)\/approve$/.exec(path))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body(); const fp = str(b.fingerprint, 64);
      if (!HEX64.test(fp)) throw new HubProtocolError("invalid");
      await guard(() => deps.pairing.approve(ctx, uuid(r![1]), fp)); return send(res, 200, { ok: true });
    }
    if ((r = /^\/hub\/v1\/admin\/fleets\/([^/]+)\/revoke$/.exec(path))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); await guard(() => deps.pairing.revoke(ctx, uuid(r![1]))); agentCatalogs.prune(); try { agentPictures.prune(); } catch { agentPictures.noteChange(); } deps.pairingNotices?.committed();
      outcome("Hub Fleet removed", { fleetId: r![1] }, req); return send(res, 200, { ok: true });
    }
    if ((r = /^\/hub\/v1\/admin\/fleets\/([^/]+)\/exposures$/.exec(path))) {
      if (method !== "GET") throw new HttpError(405, "method");
      signedIn(); return send(res, 200, { agents: await guard(() => catalog.fleetExposures(ctx, uuid(r![1]))) });
    }
    if ((r = /^\/hub\/v1\/admin\/exposures\/([^/]+)\/freeze$/.exec(path))) {
      if (method !== "POST") throw new HttpError(405, "method");
      csrf(); const b = await body(); await guard(() => catalog.freeze(ctx, uuid(r![1]), int(b.revision), true));
      outcome("Hub sharing stopped", { exposureId: r![1], role: "administrator" }, req); return send(res, 200, { ok: true });
    }
    void req;
    throw new HttpError(404, "not-found");
  }

  /** M-5838: at an address with the device gate, the sign-in page names the account this browser is registered for. */
  function device(req: IncomingMessage) {
    const mine = deviceGate.current(req);
    return mine ? { device: { login: mine.login } } : {};
  }
  function fail(res: ServerResponse, e: unknown, method: string, path: string, req?: IncomingMessage): void {
    answer(res, e, method, path);
    // M-4079: the refusal line, from the status just sent (one mapping: answer's). A HubProtocolError 503 already has its
    // own "Hub HTTP unavailable" line with its cause.
    try {
      const status = res.statusCode;
      if (deps.denied && req && !askedBy.get(req)) {
        // Nobody proved who they are. The sign-in itself notes its own refusals; a signed-out page asking again is none.
        const crossSite = e instanceof HttpError && e.code === "cross-site", reason = crossSite ? "cross-site" as const : status === 403 ? "denied" as const : status === 429 ? "limited" as const : null;
        if (reason && (crossSite || path !== "/hub/v1/session")) deps.denied({ channel: "web", reason, ...auditSourceOf(req) });
      }
      if (status < 400 || (status === 503 && e instanceof HubProtocolError)) return;
      const route = routePattern(path), person = personTag(req ? askedBy.get(req) : undefined), cause = causeOf(e);
      refusalLog(status >= 500 ? "warn" : "info", "Hub HTTP refused", { method, route, status, cause, ...(person ? { person } : {}) },
        [method, route, status, cause, person ?? ""].join(" "));
    } catch { /* diagnostics cannot replace the response */ }
  }
  function answer(res: ServerResponse, e: unknown, method: string, path: string): void {
    const extra: Record<string, string> = path === "/hub/v1/bootstrap" ? { ...BOOTSTRAP_HEADERS } : {};
    if (e instanceof HubButtonRefusal) return send(res, e.status, { code: e.code }, extra);
    if (e instanceof HubRoomRefusal) return send(res, e.status, { code: e.code, ...e.details }, extra);
    if (e instanceof HubEnrolmentCodeLimit) return send(res, 429, { code: "backpressure", reason: e.reason }, extra);
    if (e instanceof CompanyJoinCodeRefusal) return send(res, 403, { code: "denied", reason: e.reason }, extra);
    if (e instanceof CompanyJoinOfferPending) return send(res, 409, { code: "offer-pending" }, extra);
    if (e instanceof CompanyJoinLimit) return send(res, 429, { code: "limit-reached" }, extra);
    if (e instanceof HubDeviceRefusal) return send(res, e.status, { code: e.code }, extra);
    if (e instanceof SignedOut) return send(res, 401, { code: "signed-out" }, extra);
    // M-4300: a refused page address is told which address this Hub accepts (the page knows it already: no new fact).
    if (e instanceof HttpError) return send(res, e.status, { code: e.code, ...(e.code === "cross-site" ? { webOrigin: deps.config.webOrigin } : {}) }, extra);
    if (e instanceof HubSharingPaused) return send(res, 409, { code: "sharing-paused" }, extra);
    // M-4225: Extend never shortens; a length that ends no later than the grant does now is this answer, as on owner-manage-v1.
    if (e instanceof HubGrantNotLonger) return send(res, 409, { code: "not-longer" }, extra);
    if (e instanceof HubOpenQuestionsLimit) return send(res, 429, { code: "open-questions", limit: e.limit }, extra);
    if (e instanceof HubMemberAddressError) return send(res, STATUS[e.code] ?? 503, { code: e.code }, extra);
    if (e instanceof HubAttachmentRefused) return send(res, 415, { code: e.refusal }, extra);
    if (e instanceof HubProtocolError) {
      const status = STATUS[e.code] ?? 400;
      if (status === 503) {
        try { deps.log?.("warn", "Hub HTTP unavailable", { method, path, code: e.code,
          cause: e.cause instanceof HubGroupPolicyError ? e.cause.message : e.code }); } catch { /* diagnostics cannot replace the response */ }
      }
      return send(res, status, { code: e.code }, status === 429 ? { ...extra, "Retry-After": "10" } : extra);
    }
    send(res, 500, { code: "unavailable" }, extra);
  }

  function handle(req: IncomingMessage, res: ServerResponse): boolean {
    takeAssetVersion(req);
    let url: URL;
    try { url = new URL(req.url ?? "/", "http://hub.invalid"); } catch { return false; }
    const path = url.pathname, method = req.method ?? "GET";
    if(mcp.handle(req,res,url))return true;
    if (deps.companyJoin && live() && handleCompanyJoin(req, res, deps.companyJoin, "browser", deps.log, deps.denied)) return true;
    if (path.startsWith("/hub/v1/")) {
      countHubRequest(path, method, url.searchParams.get("v") === "2");
      // Fixed labels only. Raw paths can contain names, ids or arbitrary input.
      const caller = path === "/hub/v1/bootstrap" ? "hub.http.bootstrap"
        : /^\/hub\/v1\/rooms\/[^/]+\/messages(?:\/[^/]+)?$/.test(path)
        ? method === "GET" ? "hub.http.messages.read" : "hub.http.messages.write"
        : path === "/hub/v1/exposures" ? "hub.http.exposures"
        : path === "/hub/v1/rooms" ? "hub.http.rooms"
        : path.startsWith("/hub/v1/rooms/") ? "hub.http.room"
        : path.startsWith("/hub/v1/admin/") ? "hub.http.admin" : "hub.http.other";
      void withHubOperation(caller, () => api(req, res, path, url.searchParams)).catch((e) => fail(res, e, method, path, req));
      return true;
    }
    if (email && path === "/hub/email/unsubscribe" && method === "POST") {
      // An RFC 8058 client sends the opaque URL and the standard form field without a Hub session.
      void (async () => {
        if (!live()) throw new HubProtocolError("unavailable");
        if (url.searchParams.size !== 1 || !url.searchParams.has("list")) throw new HubProtocolError("invalid");
        await readOneClick(req);
        email.unsubscribe(url.searchParams.get("list"));
        send(res, 200, { ok: true });
      })().catch(e => fail(res, e, method, path, req));
      return true;
    }
    if (method !== "GET" && method !== "HEAD") return false;
    if (!live()) { send(res, 503, { code: "unavailable" }); return true; }
    if (email && path === "/hub/email/unsubscribe") {
      res.writeHead(200, { ...API_HEADERS, "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'" });
      res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hub email</title><main><h1 id="heading">Hub email</h1><p id="status" role="status"></p><button id="stop-email" type="button" hidden>Stop these emails</button> <a id="open-hub" href="/ui/hub">Open Hub</a></main><script type="module" src="/ui/js/hub-email-unsubscribe.js"></script></html>');
      return true;
    }
    if (handleWebIconRequest(req, res, path, "hub")) return true;   // M-3882: the Hub's own icon set and manifest
    if (path === "/") { res.writeHead(302, { Location: "/ui/hub", "Cache-Control": "no-store" }); res.end(); return true; }
    if (path === "/ui/hub" && url.search === "?view=ai-apps") {
      res.writeHead(302, { Location: "/ui/hub/exposures?section=ai-apps", "Cache-Control": "no-store" });
      res.end();
      return true;
    }
    if (path === "/web" || path === "/ui" || path === "/ui/hub" || path === "/ui/hub/exposures" || path === "/ui/hub/personal-agent" || path === "/ui/hub/admin") {
      const authority = req.headers[":authority"];
      const preview = deps.previewForHost?.(typeof authority === "string" ? authority : req.headers.host) ?? deps.preview;
      serveHubWorkspaceShell(res, { name: deps.config.name, preview, loginWithEmail: deps.config.loginWithEmail === true, deviceGate: gated, modules: [...HUB_UI_MODULES, ...HUB_OFFICE_MODULES] });
      return true;
    }
    if (path.startsWith("/ui/js/")) {
      const file = path.slice("/ui/js/".length);
      if (!HUB_UI_MODULES.includes(file) && !HUB_OFFICE_MODULES.includes(file)) return false;
      const mark = assetVersionMark(req);
      if (mark && !mark.current) { answerStaleAsset(res, path); return true; }
      try {
        const js = uiModule(file);
        if (mark && !assetHashMatches(file, js.sha256)) { answerStaleAsset(res, path); return true; }
        const rep = selectAssetRepresentation(js.asset, req.headers["accept-encoding"]);
        const headers = { "Content-Type": "application/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff",
          "Cache-Control": mark ? IMMUTABLE_PRIVATE : "no-cache", ETag: rep.etag, Vary: "Accept-Encoding" };
        const match = req.headers["if-none-match"];
        if (typeof match === "string" && match.split(",").some(tag => tag.trim() === rep.etag)) { res.writeHead(304, headers); res.end(); }
        else {
          res.writeHead(200, { ...headers, ...(rep.encoding !== "identity" ? { "Content-Encoding": rep.encoding } : {}), "Content-Length": String(rep.body.length) });
          res.end(method === "HEAD" ? undefined : rep.body);
        }
      } catch { send(res, 404, { code: "not-found" }); }
      return true;
    }
    if (path.startsWith("/assets/")) return servePublicAsset(res, path.slice("/assets/".length), req);
    return false;
  }

  /** M-3533 R2b: a pictures exchange refused for the link's state answers so; a malformed or unnegotiated frame stays an error. */
  function pictureCall<T>(fn: () => T): T | { ok: false; code: "stale" | "revoked" | "unavailable" } {
    try { return fn(); }
    catch (error) {
      if (!(error instanceof HubProtocolError) || error.code === "incompatible" || error.code === "invalid") throw error;
      return { ok: false, code: error.code === "stale" || error.code === "revoked" ? error.code : "unavailable" };
    }
  }
  function roomPostCode(error: HubProtocolError): "invalid" | "denied" | "revoked" | "not-found" | "unavailable" | "stale" | "backpressure" {
    switch (error.code) { case "invalid": case "denied": case "revoked": case "not-found": case "stale": case "backpressure": return error.code; default: return "unavailable"; }
  }
  async function receive(frame: Exclude<HubMemberFrame, { type: "hello" }>, link: HubLinkContext): Promise<HubServerFrame | void> {
    if (!live() || !link.current()) throw new HubProtocolError("stale");
    fleetVersions.connected(link);
    rooms.noteLink(link);
    quota.noteLink(link);
    groupRooms.agents.noteLink(link);
    groupRooms.postReplies.noteLink(link);
    deps.pairingNotices?.noteLink(link);
    const reply = { v: 1 as const, requestId: frame.requestId, linkEpoch: link.linkEpoch };
    switch (frame.type) {
      case "agent.intro": return {...reply,type:"agent.intro-result",payload:introTool.receive(frame.payload,link,frame.requestId)};
      case "fleet.recommendation-ack": recommendations.acknowledge(frame.payload, link); return;
      case "agent.catalog": throw new HubProtocolError("incompatible");   // S-345: refused by the link (server.ts) before this
      case "agent.pictures": return { ...reply, type: "agent.pictures-result", payload: pictureCall(() => agentPictures.report(frame.payload, link)) };
      case "agent.picture": return { ...reply, type: "agent.picture-result", payload: pictureCall(() => agentPictures.chunk(frame.payload, link)) };
      case "fleet.info": fleetVersions.report(frame.payload, link); fleetUpdates.report(frame.payload, link); return;
      case "fleet.update-status": await fleetUpdates.status(frame.payload, link); return;
      case "room.list":
        try { return { ...reply, type: "room.list-result", payload: await (async()=>{const result=await groupRooms.agentRooms(frame.payload,link);if(!result.ok||!link.features.has(HUB_DIRECT_POST_CAPABILITY))return result;const all=[...result.rooms,...await directPosts.rooms(frame.payload.exposureId,link)];return {...result,rooms:all.slice(0,200),...(all.length>200?{truncated:true}:{})};})() }; }
        catch (error) { if (!(error instanceof HubProtocolError)) throw error; return { ...reply, type: "room.list-result", payload: { ok: false, exposureId: frame.payload.exposureId, code: roomPostCode(error) } }; }
      case "room.post-answer-ack": groupRooms.postReplies.acknowledge(frame.payload, link); return;
      case "room.history":
        try { return { ...reply,type:"room.history-result",payload:await groupRooms.agentHistory(frame.payload,link) }; }
        catch(error){if(!(error instanceof HubProtocolError))throw error;return {...reply,type:"room.history-result",payload:{ok:false,code:roomPostCode(error)}};}
      case "room.members":
        try { return { ...reply, type: "room.members-result", payload: await groupRooms.agentMembers(frame.payload, link) }; }
        catch (error) { if (!(error instanceof HubProtocolError)) throw error; return { ...reply, type: "room.members-result", payload: { ok: false, code: roomPostCode(error), } }; }
      case "people.search":
        try { return { ...reply, type: "people.search-result", payload: await groupRooms.agentPeople(frame.payload, link) }; }
        catch (error) { if (!(error instanceof HubProtocolError)) throw error; return { ...reply, type: "people.search-result", payload: { ok: false, code: roomPostCode(error), } }; }
      case "room.post":
        try { return { ...reply, type: "room.post-result", payload: await (frame.payload.direct?directPosts.post(frame.payload,link):groupRooms.agentPost(frame.payload, link)) }; }
        catch (error) { if (!(error instanceof HubProtocolError)) throw error; return { ...reply, type: "room.post-result", payload: { ok: false, code: roomPostCode(error),...(frame.payload.direct?{message:error.code==="stale"?"The sharing or sending connection changed; check hub_room_list before trying again.":"The person is no longer allowed to ask this agent, or their permission expired."}:{}) } }; }
      case "room.context-state": return { ...reply, type: "room.context-state-result", payload: groupRooms.agents.contextState(frame.payload,link) };
      case "room.context-input": return { ...reply, type: "room.context-input-result", payload: groupRooms.agents.contextInput(frame.payload,link) };
      case "room.answer":
        try { return { ...reply, type: "room.answer-ack", payload: await groupRooms.agents.answer(frame.payload, link) }; }
        catch (error) {
          // No ACK means the Fleet retains its frozen answer. A pause or transient read must not break its member link.
          if (error instanceof HubProtocolError && ["unavailable", "backpressure", "revoked", "not-found", "stale"].includes(error.code)) return;
          throw error;
        }
      case "sharing-policy.wait": {
        const body = frame.payload;
        if (body.scope === "room") groupRooms.agents.policyWait(body, link);
        else if (tests.owns(body.messageId)) tests.policyWait(body, link);
        else if (rooms.policyWait(body, link)) directChanged(body.messageId, false);
        return;
      }
      case "agent.state": {
        const finishTiming = core.sendTiming?.start("agent.state");
        try { groupRooms.agents.state(frame.payload, link); directAgentChanged(frame.payload.exposureId); return; }
        finally { finishTiming?.(); }
      }
      // M-3127 (agent reactions, on room-answer-buttons-v1): an agent's reaction to the room question it was asked; the result says why not.
      case "room.react":
        try { return { ...reply, type: "room.react-result", payload: await groupRooms.agentReact(frame.payload, link) }; }
        catch (error) { if (!(error instanceof HubProtocolError) || !["invalid", "denied", "not-found", "revoked"].includes(error.code)) throw error;
          return { ...reply, type: "room.react-result", payload: { messageId: frame.payload.messageId, ok: false, code: error.code as "invalid" | "denied" | "not-found" | "revoked" } }; }
      case "exposure.snapshot": await catalog.receiveSnapshot(frame.payload, link, frame.requestId); try { agentPictures.prune(); } catch { /* the periodic sweep */ }
        quota.prune(); groupRooms.agents.publicationChanged(link.fleetId); tests.shared(link); return;
      case "exposure.quota": quota.receive(frame.payload, link); return;
      case "pairing.notice-review-ack":
        if (!deps.pairingNotices) throw new HubProtocolError("incompatible");
        deps.pairingNotices.acknowledgeReviewFleet(link, frame.payload.id); return;
      case "pairing.notice-ack":
        if (!deps.pairingNotices) throw new HubProtocolError("incompatible");
        deps.pairingNotices.acknowledgeFleet(link, frame.payload.id); return;
      case "question.close": { const payload = rooms.closeQuestion(frame.payload, link); directChanged(payload.messageId, false); return { ...reply, type: "question.close-result", payload }; }
      case "receipt": {
        const finishTiming = core.sendTiming?.start("receipt");
        if (tests.owns(frame.payload.messageId)) return { ...reply, type: "receipt", payload: tests.receipt(frame.payload, link) };
        try { const payload = rooms.receipt(frame.payload, link); directChanged(payload.messageId, false); return { ...reply, type: "receipt", payload }; }
        finally { finishTiming?.(); }
      }
      case "answer": {
        const finishTiming = core.sendTiming?.start("answer");
        if (tests.owns(frame.payload.messageId)) return { ...reply, type: "receipt", payload: await tests.answer(frame.payload, link) };
        try { const payload = await rooms.answer(frame.payload, link); directChanged(payload.messageId, true); return { ...reply, type: "receipt", payload }; }
        finally { finishTiming?.(); }
      }
      case "authorize.request": {
        const finishTiming = core.sendTiming?.start(`authorize.${frame.payload.phase}`);
        try {
        const payload = await policy.authorize(frame.payload, link);
        // M-3596: a begin lease is the hand-off to the agent: the asker's question now reads "working on it".
        if (payload.ok && frame.payload.phase === "begin") directStarted(frame.payload.messageId);
        return { ...reply, type: "authorize.result", payload };
        } finally { finishTiming?.(); }
      }
      case "reconcile": {
        const page = rooms.reconcile(frame.payload, link);
        // The link becomes ready once S1 has sent this last page; questions follow it (retrying briefly until it is).
        if (!page.more) { tests.shared(link); flushSoon(link); }
        return { ...reply, type: "reconcile", payload: page };
      }
      case "attachment.get": return { ...reply, type: "attachment.chunk", payload: await (groupRooms.agents.ownsFile(frame.payload.id)
        ? groupRooms.agents.attachmentGet(frame.payload, link) : rooms.attachmentGet(frame.payload, link)) };
      case "attachment.put": return { ...reply, type: "attachment.ack", payload: await rooms.attachmentPut(frame.payload, link) };
      case "error": return;
    }
  }
  function publishSharingSettlement(settlement: import("../sharing-withdrawal.js").SharingSettlement): void {
    for (const id of settlement.direct) {
      const message = core.atomic(db => db.prepare("SELECT room_id,asker FROM hub_messages WHERE id=?").get(id) as { room_id: string; asker: string } | undefined);
      if (message) groupRooms.publish({ type: "room.changed", roomId: message.room_id, data: { roomId: message.room_id }, audiencePerson: message.asker });
    }
    groupRooms.agents.publicationSettled(settlement.group);
  }
  /** M-3596: the agent of these 1:1 rooms changed state (working, idle, paused): each asker's room view is read again. */
  function directAgentChanged(exposureId: string): void {
    const rows = core.atomic(db => db.prepare("SELECT id,asker FROM hub_rooms WHERE exposure_id=? AND state='active'").all(exposureId) as { id: string; asker: string }[]);
    for (const r of rows) groupRooms.publish({ type: "room.changed", roomId: r.id, data: { roomId: r.id }, audiencePerson: r.asker });
  }
  /** M-3596: the question was handed to its agent — its pending answer row reads "working" now (the asker only). */
  function directStarted(messageId: string): void {
    const row = core.atomic(db => db.prepare("SELECT room_id,asker FROM hub_messages WHERE id=?").get(messageId) as { room_id: string; asker: string } | undefined);
    if (row) groupRooms.publish({ type: "message.updated", roomId: row.room_id, data: { roomId: row.room_id, messageId: `${messageId}:answer` }, audiencePerson: row.asker });
  }
  function directChanged(messageId: string, answer: boolean): void {
    const row = core.atomic(db => db.prepare("SELECT room_id,asker FROM hub_messages WHERE id=?").get(messageId) as { room_id: string; asker: string } | undefined);
    if (!row) return;
    groupRooms.publish({ type: answer ? "message.added" : "message.updated", roomId: row.room_id, data: { roomId: row.room_id, messageId: answer ? `${messageId}:answer` : messageId }, audiencePerson: row.asker });
    groupRooms.publish({ type: "unread.changed", roomId: row.room_id, data: { roomId: row.room_id }, audiencePerson: row.asker });
  }
  function flushSoon(link: HubLinkContext, attempt = 0): void {
    const t = setTimeout(() => withHubCallback("hub.queue.wake", () => {
      if (!live() || !link.current()) return;
      void Promise.all([rooms.flush(link.fleetId), tests.flush(link.fleetId).catch(() => true)]).then((sent) => { if (sent.includes(false) && attempt < 5) flushSoon(link, attempt + 1); }, () => {});
      groupRooms.agents.wake();
      void deps.pairingNotices?.flushFleet(link).catch(() => {});
    }), attempt === 0 ? 0 : 100 * attempt);
    t.unref?.();
  }

  rooms.buttons.start(); groupRooms.agents.wake(); groupRooms.assistant.start();
  let sweepSessionsAt = 0;
  // M-3887 §6: the update this host came back from, once, into the Hub audit.
  recordHubUpdateOutcome(deps.selfUpdate, o => { if (closed) return; core.atomic((_db, tx) => core.audit(tx, { requestId: randomUUID(), actor: { kind: "local-host" },
    action: "hub.update.outcome", result: o.result === "updated" ? "completed" : "denied", reasonCode: `${o.result}:${o.version}`.slice(0, 96) })); });
  return {
    deviceGate,
    upgradeAgents:gateway.upgrade.bind(gateway),fenceAgents:()=>gateway.close(),
    retainedContentRefs: () => [...(roomAgentRequests?.retainedNoteRefs() ?? []), ...access.retained()],
    refreshEligibility: () => {
      if (closed) return Promise.resolve(0);
      if (!previewLinks) try { clearExpiredPreviewShares(core); } catch { /* next tick */ }
      // M-5863: sessions nobody came back to end, and are recorded, within the hour.
      if (core.now() >= sweepSessionsAt) { sweepSessionsAt = core.now() + 3_600_000; try { sessions.sweep(); } catch { /* next hour */ } }
      return withHubOperation("hub.eligibility", () => eligibilityRefresh.tick());
    },
    ...(previewLinks ? { previewShares: previewLinks } : {}),
    checkPerson: async (person) => (await core.readEligibility(person, false, "eligibility-refresh")) !== null,
    recordIneligible: (person) => { if (!closed) core.recordIneligible(person); },
    keptEligibility: (person) => { if (closed) return Promise.reject(new HubProtocolError("unavailable")); return core.keptEligibility(person); },
    keptGroups: (person, nestedIds) => { if (closed) return Promise.reject(new HubProtocolError("unavailable")); return core.keptGroups(person, nestedIds); },
    directorySessions: Object.freeze({
      recentAuthentication: (actor, permit) => sessions.recentAuthentication(actor, permit),
      prepareDirectoryRotation: (token, actor) => sessions.prepareDirectoryRotation(token, actor),
      completeDirectoryRotation: (rotation, operationId) => sessions.completeDirectoryRotation(rotation, operationId),
    } satisfies HubDirectoryBrowserSessions),
    owner: (request, link) => closed ? Promise.resolve({ result: { ok: false as const, code: "unavailable" as const, retryable: true } }) : withHubOperation("hub.owner", () => ownerManage.receive(request, link)), ownerManageV1: true as const,
    handle,
    // S1 has validated the frame discriminator against the closed member protocol.
    receive: (frame, link) => withHubOperation("hub.member." + frame.type, () => receive(frame, link)),
    ...(deps.issuer.signRoomAsker?{roomAskerIdentityV1:true as const}:{}),
    memberReady: link => withHubCallback("hub.link.ready", () => { if (link.features.has("person-access-v1")) { accessLinks.set(link.fleetId, link); refreshAccess({ fleetId: link.fleetId }); } unansweredNotices.ready(link); recommendations.ready(link); fleetUpdates.ready(link); }),
    memberConnected: link => withHubCallback("hub.link.connected", () => { fleetVersions.connected(link); agentCatalogs.connected(link); }),
    memberClosed: fleetId => withHubCallback("hub.link.closed", () => { accessLinks.delete(fleetId); armAccessTimer(); unansweredNotices.disconnected(fleetId); deps.pairingNotices?.dropLink(fleetId); agentPictures.disconnected(fleetId); if (live()) groupRooms.agents.disconnected(fleetId); }),
    agentIntroV1: true, agentPicturesV1: true,agentCharactersV1: true, features: Object.freeze(["person-access-v1", "agent-intro-defaults-v1", "agent-sharing-v1", "agent-intros-v1", "admin-dashboard-v1", "fleet-update-v1", "rooms-v1", "room-purpose-v1", "room-ask-v1", "room-post-v1", HUB_DIRECT_POST_CAPABILITY, HUB_ROOM_CONTEXT_CAPABILITY, HUB_ROOM_BRIEF_CAPABILITY, HUB_ROOM_MEMBERS_CAPABILITY, HUB_ROOM_HISTORY_CAPABILITY, HUB_ROOM_ANSWER_STATUS_CAPABILITY, HUB_ROOM_CANNOT_ANSWER_CAPABILITY, HUB_ROOM_REACT_ACK_CAPABILITY, "person-prefs-v1", ...(email ? ["email-notifications-v1"] : []), ...(roomAgentRequests ? ["room-owner-requests-v1"] : []), ...(roomDiscovery ? ["room-agent-discovery-v1"] : []), ...(teams ? ["teams-v1"] : []), ...(deps.roleAdmin ? ["role-settings-v1"] : []), ...(deps.roomAssistant && deps.assistantAdmin ? ["room-assistant-v1"] : []), ...(deps.refreshAuthorization ? ["sharing-pause-v1"] : []), ...(deps.groupHttp ? [GROUP_POLICY_FEATURE, ...(deps.pairingNotices ? ["quick-pairing-v1", HUB_PAIRING_NOTICE_REVIEW_CAPABILITY] : [])] : []),
      ...(deps.directoryNotices ? ["directory-security-notices-v1"] : []), ...(deps.memberAddressNotices ? ["member-address-notices-v1"] : []), ...(deps.directorySettings ? [HUB_DIRECTORY_SETTINGS_FEATURE, HUB_DIRECTORY_CA_FEATURE, HUB_DIRECTORY_EDITOR_FEATURE] : [])]),
    async close() { closed = true; auditExport?.close(); deviceGate.close(); previewLinks?.close(); replay.gap(); gateway.close(); unansweredNotices.close(); clearAccessTimers(); accessLinks.clear(); accessOwnerExpiry.clear(); await email?.close(); agentCatalogs.close(); agentPictures.close(); fleetUpdates.close(); recommendations.close(); fleetVersions.close(); grantSearch.close(); for (const end of [...streams.keys()]) end(); await mcp.close(); await groupRooms.close(); await rooms.buttons.close(); rooms.forget(); quota.close(); },
  };
}
