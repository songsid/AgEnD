import {hostAlertDefaults,detectMonitoringPlatform} from './host-monitoring-defaults.js';
import {parseHostAlertSettings} from './host-monitoring-alert-settings.js';
import { previewRunning } from "./dashboard-preview.js";
import { HOST_MONITORING_PAGE_AVAILABLE, monitoringConfig, parseMonitoringSettings } from "./host-monitoring-config.js";
import { handleHubWebInitHttp } from "./hub/init/web-http.js";
import { connectInstallInfo } from "./connect/install.js";
import { handleHubWebAddressHttp } from "./hub/settings-web-address-http.js";
import { handleHubWebAliasesHttp } from "./hub/settings-web-aliases-http.js";
import { handleHubMemberAddressHttp } from "./hub/settings-member-address-http.js";
import { handleHubDirectoryHostNoticeHttp } from "./hub/settings-directory-host-notice-http.js";
import { handleHubDirectoryHostSettingsHttp } from "./hub/settings-directory-host-http.js";
import { officeInputPatch } from "./dashboard-permissions.js";
import { hubPreviewPatch, hubPreviewSettingsView, hubRunPatch, hubRunView } from "./hub-host-settings.js";
import { setNoticeMode } from "./notice-delivery.js";
import { DEFAULT_REPLY_TRIGGERS } from "./reply-triggers.js";
import { PUBLIC_TUNNEL_SECRET_ID, PUBLIC_TUNNEL_TOKEN_HINT } from "./public-tunnel-config.js";
import { withSpawnHoldReply } from "./spawn-hold-reply.js";
import { clearReportingParent } from "./reporting-lines.js";
import { FLEET_WRITTEN_INSTANCE_KEYS, normalizeSettingsDefaultsPatch, normalizeSettingsInstancePatch, removesInstanceOverride } from "./settings-instance-patch.js";
import { credentialHomeSpec, credentialProfileHome, instanceCredentialProfile, isSharedCredentialProfile, signedOutCredentialProfile } from "./backend/credential-profile.js";
import { isSettingsReplay, settingsRequestExecution, settingsRequestLocalAdmin, settingsRequestLocalAdminCurrent, settingsRequestJoinAuthority, settingsRequestRequester, settingsWrite } from "./settings-request-capability.js";
import { parseAuditAddresses } from "./hub-audit-addresses-policy.js";
import { noteSettingsWrite, settingsUndo, undoSettingsPaths, type SettingsExecution } from "./settings-transaction.js";
import { readBoundedWebBody } from "./web-body.js";
import { gatewayRequestContext } from "./web-request-context.js";
import { clockPlan, hostClockSupported, readAutoSync, readWindowsOffset, realClockDeps, syncClock } from "./host-clock.js";
import { LOCAL_PANE_ROOT_PATH, HOST_CLOCK_SYNC_PATH } from "./settings-effect.js";
import { applyAppearanceChanges, applyGuestsPatch, applyVerifiedAuthorityPatch, guestsConversionFailure, guestsPreconditionFailure, parseAppearanceSettingsBody, parseWebSettingsBody } from "./web-settings-patch.js";
import { mbText, servedCeilingBytes, uploadLimits } from "./web-upload.js";
import { APPEARANCE_BOUNDS, APPEARANCE_DEFAULTS, effectiveAppearanceLimits } from "./web-appearance-limits.js";
import { permitWebContinuation } from "./web-continuation.js";
import { connectorRouteLabel, isConnectorMutation } from "./connector-settings.js";
import { WEB_NAME_FALLBACK } from "./web-profile.js";
import { setupGuide } from "./connect/assistant-setup.js";
import { MuseDoorTokens } from "./muse-door-tokens.js";
import { noticeName, type LinkChatAdmin } from "./link-chat-admin.js";
import { t } from "./locale.js";
import { parseRuntimesSettingsBody, runtimeSettingsView } from "./runtime-switches.js";
import { hubPilotTrustSettings } from "./hub-pilot-trust-settings.js";
import { RUNNING_AGEND_VERSION } from "./web-update.js";
import { hubMembershipSettings, parseHubMembership } from "./hub-membership-settings.js";
import { parseHubAccountRecognition } from "./hub-account-recognition-settings.js";
import { hubRoomHistorySettings, parseHubRoomHistory } from "./hub-room-history-settings.js";
import { evaluateWebRequest } from "./web-auth.js";
import { redactInlineSecrets, restoreRedactedSecrets } from "./settings-redaction.js";
/**
 * Settings Web API (`/settings`) — CRUD over fleet.yaml + classicBot.yaml.
 *
 *   GET  /settings                              → static page
 *   GET  /api/settings/fleet                    → fleet config as JSON
 *   GET  /api/settings/classic                  → classicBot.yaml as JSON
 *   PUT  /api/settings/fleet/defaults           → merge fleet defaults
 *   PUT  /api/settings/fleet/channels           → replace channels[]
 *   POST /api/settings/fleet/instances/:name    → create instance
 *   PATCH/api/settings/fleet/instances/:name    → merge into instance
 *   DELETE /api/settings/fleet/instances/:name  → remove instance
 *   PUT  /api/settings/classic/defaults         → merge classic defaults
 *   PATCH/api/settings/classic/channels/:key    → update + restart a Classic channel
 *   POST /api/settings/reload                   → SIGHUP hot-reload
 *   POST /api/settings/instances/:name/pause    → manually pause a running instance
 *   POST /api/settings/instances/:name/wake     → manually wake a paused instance
 *   GET  /api/settings/status-emojis            → status-emoji keys, built-ins, pickable sets
 *   POST /api/settings/status-emojis/preview    → resolve a map exactly as the bots will
 *   GET  /api/settings/status-emojis/guild-emojis?channel=<id>[&refresh=1] → a Discord bot's servers' emojis
 *
 * Auth: all routes require the web.token — enforced by the global web-token gate
 * in fleet-manager BEFORE this handler runs (settings paths are not exempt), so
 * no per-route auth is repeated here.
 *
 * Writes are validated first (config-validator): any error → 400 and nothing is
 * written; warnings are non-blocking and returned alongside the result.
 */
import { serveAppShell, uncommittedBody, type AppShellContext } from "./web-api.js";
import { handleRequestContextControlApi, type RequestContextControlHost } from "./request-context-control-api.js";
import { AgentProcessRunningError, authorizeDashboardRemoval, UncommittedWorktreeError, WorktreeInUseError, type ExplicitInstanceRemoval } from "./instance-removal.js";
import { isSettingsPage } from "./web-shell-routes.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync, statSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { CompanyIdentityChanged } from "./hub/join/trust.js";
import { CompanyBrowserHostnameConflict } from "./hub/join/protocol.js";
import { HubProtocolError, validated, uuid } from "./hub/validation.js";
import { join } from "node:path";
import yaml from "js-yaml";
import { parseDocument } from "yaml";
import { isDeepStrictEqual } from "node:util";
import { classicProfile, normalizeBackendOptions } from "./classic-bindings.js";
import { modelNameCarried, type BackendPlan } from "./backend-command.js";
import { channelWithDefaults } from "./config.js";
import type { Logger } from "./logger.js";
import type { FleetConfig, RawFleetConfig } from "./types.js";
import { KNOWN_BACKENDS, validateFleetConfig, validateClassicBotConfig, type ValidationResult } from "./config-validator.js";
import { clearPausedMarker } from "./pause-marker.js";
import { buildSettingsImpactSchema, CLASSIC_HOT_CONFIG_KEYS } from "./instance-config-impact.js";
import { viewOf, type ApplyJob, type ApplyJobStore, type SelfRestartResult } from "./apply-job.js";
import { handleQuickstartRequest } from "./quickstart-api.js";
import {
  requestSessionBinding,
  type ConnectionMetadata,
  type ConnectionBinding,
  type BindingProbe,
  type SecretApplyJob,
  type SecretApplyResult,
  type ProviderSecretApplyJob,
} from "./connection-secrets.js";
import type { ProviderSecretStatus } from "./provider-secret-registry.js";
import { providerRegistryEnvKeys, isReservedProviderEnvKey } from "./provider-secret-registry.js";
import { applyUpdatesPatch, resolveUpdates, updatesFromRaw } from "./update-settings.js";
import { topicFields, type TopicDeleteOutcome } from "./instance-topic-delete.js";
import {
  STATUS_EMOJI_CONFIG_KEYS, STATUS_EMOJI_SUGGESTIONS, TELEGRAM_REACTION_EMOJIS,
  builtinStatusEmojis, customEmojiValue, emojiProxyUrl, previewStatusEmojis,
  type GuildEmoji, type GuildEmojiGroup,
} from "./status-emojis.js";




/**
 * #2103 review: who may change guest sign-in outside the settings transaction — an admin's session (by its handle) or
 * the header token, as the request is judged NOW; null otherwise. A caller asked again after an await must come back
 * the same: its session revoked, expired or rotated away (or the token rotated), or a chat-account owner removed from
 * its adapter's admin list, is no one.
 */
function guestSettingsCaller(
  req: IncomingMessage,
  url: URL,
  ctx: {
    webToken?: string | null;
    webSessions?: import("./web-session.js").WebSessionStore | null;
    isFleetAdmin?: (userId: string, adapterId?: string) => boolean;
  },
): string | null {
  const v = evaluateWebRequest(req as never, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
  if (v.kind !== "allow") return null;
  if (v.via === "header-token") return "header-token";
  if (v.session.tier !== "admin") return null;
  if (v.session.owner && (!ctx.isFleetAdmin || !ctx.isFleetAdmin(v.session.owner.userId, v.session.owner.adapterId))) return null;
  return `session:${v.session.handle}`;
}
/**
 * M-3278 (decision 7933bf90): a request over the public link by anyone but an admin (a read-only session; a guest never
 * reaches Settings). The link's admin session is answered as on the local dashboard; this keeps the link's old refusal
 * for everyone else where a route has no admin check of its own.
 */
/** S-362: a company-join refusal from the Hub (CompanyJoinRemoteError, matched by name so the lazily loaded join client stays
 * out of this module), as a bounded wire code; anything else is null. */
function remoteJoinCode(error: unknown): string | null {
  // A clock too far from the Hub's (CompanyJoinClockError): `clock-behind-<s>` / `clock-ahead-<s>`, for the clock message.
  if (error instanceof Error && error.name === "CompanyJoinClockError") {
    const reason = (error as { reason?: unknown }).reason;
    return typeof reason === "string" && /^clock-(?:behind|ahead)-[0-9]{1,9}$/.test(reason) ? reason : null;
  }
  // S-363: a Start that could not reach the Hub as itself (discovery: before anything was sent): `reach-<kind>`, the probe's words.
  if (error instanceof Error && error.name === "CompanyJoinReachError") {
    const kind = (error as { kind?: unknown }).kind;
    return typeof kind === "string" && ["unreachable", "certificate", "not-hub", "redirect"].includes(kind) ? `reach-${kind}` : null;
  }
  // S-363: this computer could not write the attempt (its journal, the Hub's pin) before anything went to the Hub.
  if (error instanceof Error && ["EACCES", "EPERM", "ENOSPC", "EROFS", "EDQUOT"].includes(String((error as NodeJS.ErrnoException).code))) return "local-write";
  if (!(error instanceof Error) || error.name !== "CompanyJoinRemoteError") return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[a-z-]{1,64}$/.test(code) ? code : null;
}
/**
 * M-4266: a refused company-join route, for the Fleet log (hub_company_join.route): the route, HTTP status and code only.
 * A page that keeps polling with the same refusal is logged once a minute, not on every read.
 */
const loggedJoinRoutes = new Map<string, number>();
/** #4982 r1 P2: the confirmation gate's refusals (stage "confirmation") go through the same fold. Fixed fields only. */
export function logJoinRoute(ctx: { logger: { warn(obj: object, msg: string): void } }, route: string, status: number, code: string, stage?: "confirmation"): void {
  try {
    const safeRoute = /^[a-z-]{1,32}$/.test(route) ? route : "?", safeCode = /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : "?";
    const key = `${stage ?? "route"}:${safeRoute}:${status}:${safeCode}`, now = performance.now(), last = loggedJoinRoutes.get(key);
    if (last !== undefined && now - last < 60_000) return;
    loggedJoinRoutes.delete(key); loggedJoinRoutes.set(key, now); if (loggedJoinRoutes.size > 64) loggedJoinRoutes.delete(loggedJoinRoutes.keys().next().value!);
    ctx.logger.warn({ event: "hub_company_join.route", route: safeRoute, ...(stage ? { stage } : {}), status, code: safeCode }, "Hub company join route refused");
  } catch { /* logging only */ }
}
/**
 * M-4267: Settings' "The AgEnD computer's clock" row. GET: auto sync, the offsets from the Hub and (with ?windows=1, on WSL)
 * from Windows, and whether Sync time now may run here. POST …/sync: a confirmed Settings change that runs the one
 * command host-clock.ts chose, then answers the offsets before and after and logs it to the event log. Only an
 * administrator on the dashboard; over the public link (#6243) a verified one on the fixed link, asked again before it runs.
 */
let hostClockSyncing = false;
function handleHostClock(req: IncomingMessage, res: ServerResponse, url: URL, ctx: SettingsApiContext): void {
  const method = req.method ?? "GET";
  const linkRefused = (): boolean => !!gatewayRequestContext(req) && ctx.verifiedLinkAdmin?.(req) !== true;
  if (linkRefused()) { json(res, 403, { error: "verified_admin_required" }); return; }
  const deps = ctx.hostClockDeps?.() ?? realClockDeps();
  if (!hostClockSupported(deps.platform)) { json(res, 404, { error: "unavailable" }); return; }
  const offsets = async (windows: boolean) => {
    const hub = ctx.hubClockOffsetMs?.(), win = windows ? await readWindowsOffset(deps) : undefined;
    return { ...(hub !== undefined ? { hubMs: hub } : {}), ...(win !== undefined ? { windowsMs: win } : {}) };
  };
  if (url.pathname === "/api/settings/host-clock") {
    if (method !== "GET") { json(res, 405, { error: "method_not_allowed" }); return; }
    if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return; }
    void (async () => {
      const plan = await clockPlan(deps);
      const [autoSync, offset] = await Promise.all([readAutoSync(deps), offsets(plan.platform === "wsl" && url.searchParams.get("windows") === "1")]);
      if (linkRefused()) { json(res, 403, { error: "verified_admin_required" }); return; }   // asked again, the commands have run
      json(res, 200, { platform: plan.platform, autoSync, method: plan.method, canSet: plan.canSet, command: plan.command, syncing: hostClockSyncing, ...offset });
    })().catch(() => json(res, 503, { error: "unavailable" }));
    return;
  }
  if (method !== "POST") { json(res, 405, { error: "method_not_allowed" }); return; }
  const execution = settingsRequestExecution(req);
  let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
  if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return; }
  readBody(req, 1024).then(async bytes => {
    execution.assert();
    if (!settingsRequestLocalAdminCurrent(req)) { json(res, 403, { error: "admin_confirmation_required" }); return; }
    const confirmed = (JSON.parse(bytes.toString("utf8") || "{}") as { method?: unknown }).method;
    if (hostClockSyncing) { json(res, 409, { ok: false, error: "busy" }); return; }
    hostClockSyncing = true;
    try {
      const plan = await clockPlan(deps);
      // #4991 r1: only the command that was confirmed; a plan that changed since (another time service now) is refused.
      if (plan.method !== confirmed) { json(res, 409, { ok: false, error: "changed", command: plan.command }); return; }
      if (!plan.canSet) { json(res, 409, { ok: false, error: "not_permitted", command: plan.command }); return; }
      const wsl = plan.platform === "wsl", before = await offsets(wsl);
      // Asked again after the readings above, right before the command: a link closed or an authorization ended while they ran stops it.
      execution.assert();
      if (!settingsRequestLocalAdminCurrent(req)) { json(res, 403, { error: "admin_confirmation_required" }); return; }
      const result = await syncClock(deps, plan);
      // The Hub's offset after: the one before less the step (the link measures it again once this computer's clock has
      // jumped — src/hub/clock.ts — and may be between links now). Windows is read again.
      const read = await offsets(wsl), hubAfter = before.hubMs !== undefined ? before.hubMs - result.stepMs : read.hubMs;
      const after = { ...(hubAfter !== undefined ? { hubMs: hubAfter } : {}), ...(read.windowsMs !== undefined ? { windowsMs: read.windowsMs } : {}) };
      try {
        ctx.eventLog?.insert("fleet", "host_clock_synced", { method: result.method, ok: result.ok, stepMs: result.stepMs,
          ...(before.hubMs !== undefined ? { hubBeforeMs: before.hubMs } : {}), ...(after.hubMs !== undefined ? { hubAfterMs: after.hubMs } : {}),
          ...(before.windowsMs !== undefined ? { windowsBeforeMs: before.windowsMs } : {}), ...(after.windowsMs !== undefined ? { windowsAfterMs: after.windowsMs } : {}) });
      } catch { /* the sync's answer stands */ }
      ctx.logger.info({ event: "host_clock.synced", method: result.method, ok: result.ok, stepMs: result.stepMs, before, after }, "Settings: this computer's clock synced");
      json(res, result.ok ? 200 : 409, { ok: result.ok, ...(result.ok ? {} : { error: "failed" }), method: result.method, stepMs: result.stepMs, before, after });
    } finally { hostClockSyncing = false; }
  }).catch(() => { if (!res.headersSent) json(res, 400, { ok: false, error: "unsaved" }); });
}

function linkNonAdmin(
  req: IncomingMessage,
  url: URL,
  ctx: {
    webToken?: string | null;
    webSessions?: import("./web-session.js").WebSessionStore | null;
    isFleetAdmin?: (userId: string, adapterId?: string) => boolean;
  },
): boolean {
  return !!gatewayRequestContext(req) && !guestSettingsCaller(req, url, ctx);
}

/** M-3281: the archived chat files, as Settings reads and lowers their size limit (web-chat-archive.ts). */
export interface ChatArchiveFilesControl {
  /** What is kept now, and what a limit of `capBytes` would remove (the oldest first); nothing is removed. */
  usage(capBytes?: number): { usedBytes: number; files: number; removeBytes: number; removeFiles: number; capBytes: number };
  /** Remove what the limit in force no longer allows, the oldest first; how many files went. */
  enforce(): number;
}
const GIB = 1024 ** 3;

export interface SettingsApiContext extends AppShellContext {
  assistantTokenRevoked?(id: string): void;
  requestContextControl?: RequestContextControlHost;
  chatArchiveFiles?(): ChatArchiveFilesControl | null;
  hubFleetUpdates?(): import("./hub/member/updates.js").HubMemberUpdates | null;
  hubAccountRecognition?(): import("./hub/member/recognition-consent.js").HubAccountRecognitionConsent | null;
  /** M-4267: the Hub's time minus this computer's (ms), measured on the member link while it is up. */
  hubClockOffsetMs?(): number | undefined;
  /** M-4267: this computer's clock, as Settings reads and syncs it (tests: a fake host). Default: the real one. */
  hostClockDeps?(): import("./host-clock.js").HostClockDeps;
  eventLog?: { insert(instance: string, type: string, payload?: Record<string, unknown>): void } | null;
  hubWebAddress?():Promise<import("./hub/settings-web-address-control.js").HubWebAddressControl>;
  /** M-4300: the Hub's other browser addresses (host owner only). */
  hubWebAliases?():Promise<import("./hub/settings-web-aliases-http.js").HubWebAliasesControl>;
  hubLocalNotice?(lines:readonly import("./hub-link-notice.js").HubLinkNoticeLine[]):void;
  hubMemberAddress?():Promise<import("./hub/settings-member-address-control.js").HubMemberAddressControl>;
  hubSetupSession?(req:IncomingMessage):import("./hub/init/types.js").HubInitHostOwner|null;
  /** The Hub connection card over the fixed link: read it, or remove a connection (FleetManager.hubLinkCardSession). */
  hubLinkCardSession?(req: IncomingMessage): import("./hub/init/types.js").HubInitHostOwner | null;
  hubSetup?():Promise<import("./hub/init/web.js").HubWebInitializer>;
  hubDirectoryNotices?(): Promise<import("./hub/settings-directory-host-notices.js").HubDirectoryHostNotices>;
  hubDirectorySettings?(): Promise<import("./hub/settings-directory-control.js").HubDirectorySettingsControl>;
  hubCompanySession?(req: IncomingMessage): import("./hub/join/local-journal.js").JoinLocalSession | null;
  hubCompanyJoin?(): Promise<import("./hub/join/local.js").CompanyJoinController>;
  invalidateHubCompanyJoin?(): void;
  /** The running Hub's host-owner retention policy; absent while off/unavailable. */
  hubBrowserCertificate?(): import("./hub/browser-certificate.js").HubBrowserCertificateControl | null;
  hubRetention?(): import("./hub/retention.js").HubRetentionControl | null;
  /** M-5866: storing full IP addresses in the Hub's audit record; null while this fleet's Hub has no recorder. */
  hubAuditAddresses?(): import("./hub/audit/addresses.js").HubAuditAddressesControl | null;
  /** M-2682: an unfinished sealed-settings commit (hub/settings-commit.ts) — Hub setting saves wait until it is recovered. */
  hubSettingsBusy?(): boolean;
  /** S3c (S-55): the member's exposures (null: no Hub member composed here — the routes answer 404 "unavailable"). */
  hubMemberExposures?(): import("./hub/member/exposure-api.js").HubMemberExposureApi | null;
  /** M-4183 S-322: managing this Fleet's shared agents on the Hub (owner-manage-v1); null: no Hub member composed here. */
  hubMemberOwner?(): import("./hub/member/owner-manage.js").HubMemberOwnerApi | null;
  /** S3c PR B: the member's pairing (null: no Hub member composed here — the routes answer 404 "unavailable"). */
  hubMemberPairing?(): ReturnType<typeof import("./hub/member/pairing-api.js").createHubMemberPairingApi> | null;
  hubMemberPairingView?(): Promise<import("./hub-pairing-summary.js").HubPairingView>;
  generalLocations?(): unknown;
  localPaneRootStatus?(): "private" | "restart-required" | null;
  selectLocalPaneRoot?(authorized: () => boolean, execution: SettingsExecution): Promise<{ state: "private" | "restart-required" }>;
  switchGeneralLocation?(input: unknown, authorized: () => boolean, execution: SettingsExecution): Promise<{ started: boolean; message: string }>;
  retryAdapterNow?(id: string): { queued: boolean; already_running?: boolean };
  /** #2906: the fixed address's Test connection (closed step codes only; never the token). */
  testNamedLink?(input: { hostname: unknown; port: unknown; protocol: unknown; token?: unknown; current?: () => boolean }): Promise<import("./tunnel/named-link-test.js").NamedTestResult | { busy: true }>;
  /** M-3814: the fixed preview address's check (closed step codes; starts nothing). */
  testPreviewRoute?(input?: { hostname?: unknown }): Promise<import("./tunnel/named-link-test.js").PreviewRouteResult | { busy: true }>;
  /** #1920 phase 3: Settings → Web sign-ins → Guests. */
  guestOverview?(): unknown;
  /** M-3734: each guest's derived agents now (Start from today's guests is checked against them). */
  guestDerivedScopes?(): Record<string, string[]>;
  /** #2667: the ClassicBot rooms' instance names — a guest grant may name one, so a save's validation knows them. */
  classicRoomNames?(): string[];
  revokeGuestWebSessions?(owner: { adapterId: string; userId: string }): { count: number; durable: boolean };
  /** #2855: a removed guest's own preferences go with it. */
  forgetGuestPrefs?(owner: { adapterId: string; userId: string }): void;
  /** #2348 delta §5: one audit entry per person whose granted agents changed with a save (event log, the Log tab). */
  noteGuestGrantChange?(change: { by: string | null; via: "direct" | "confirmed"; account: string; added: string[]; removed: string[]; endedSessions: number; level?: "chat" | "trusted" }): void;
  /** #2348: the people AgEnD has seen in chat (the Guests picker), never a fleet admin or a bot. */
  guestPeople?(): unknown;
  /** #5582: look up a Discord member strictly within a configured guild so an admin can add them before they ever write. */
  lookupDiscordGuest?(input: { adapterId: string; query: string }, by: string, current?: () => boolean): Promise<{ status: number; body: Record<string, unknown> }>;
  /** #5582: create or cancel a one-time Telegram guest start-link invite (only sha256(token) persisted). */
  createGuestTelegramInvite?(input: { adapterId: string; label?: string }, by: string, current?: () => boolean): { status: number; body: Record<string, unknown> };
  cancelGuestTelegramInvite?(id: string, by: string, current?: () => boolean): { status: number; body: Record<string, unknown> };
  /** #2348: why an account may not be granted (not seen in chat, a fleet admin, an unknown connection), or null. */
  guestGrantRefusal?(adapterId: string, userId: string): string | null;
  /** #2348: an admin's "Send sign-in code": DM only; the outcome as the Settings card shows it. */
  sendGuestCodeByAdmin?(owner: { adapterId: string; userId: string }, by: string, current?: () => boolean): Promise<{ status: number; body: Record<string, unknown> }>;
  /** #1939 S2a: Settings → Web → Web authority — what is in force, the actions to pick from, and the revocation. */
  webAuthorityOverview?(req?: IncomingMessage): unknown;
  revokeWebAuthority?(): { epoch: number; durable: boolean; kept?: boolean };
  /** AGEND-138: the verified owner asking to revoke (and what revoking then does for them), else null. */
  webAuthorityRevoker?(req: IncomingMessage): { handle: string; current(): boolean; revoke(): { epoch: number; durable: boolean; kept: boolean } } | null;
  readonly webToken?: string | null;
  readonly webSessions?: import("./web-session.js").WebSessionStore | null;
  /** S-400: live admin check (FleetManager.isFleetAdmin → adminGate === "ok") for chat-account admin sessions. */
  isFleetAdmin?(userId: string, adapterId?: string): boolean;
  fleetConfig: FleetConfig | null;
  configPath: string | null;
  dataDir: string;
  logger: Logger;
  getRawFleetConfig(): RawFleetConfig;
  saveFleetConfig(explicitPatches?: RawConfigPatch[]): void;
  compatibilityReenabled?(): void;
  hostMonitoringAvailable?(): boolean;
  hostMonitoringPlatform?():import('./host-monitoring.js').MonitoringPlatform;
  hostAlertSettings?():import('./host-monitoring-alert-settings.js').HostAlertSettings;
  saveHostAlertSettings?(input:unknown):import('./host-monitoring-alert-settings.js').HostAlertSettings;
  hostMonitoringSuggested?(): boolean;
  dismissHostMonitoringSuggestion?(): void;
  hostMonitoringSettings?(): import('./host-monitoring-config.js').HostMonitoringConfig;
  saveHostMonitoringSettings?(patch: Partial<import('./host-monitoring-config.js').HostMonitoringConfig>): import('./host-monitoring-config.js').HostMonitoringConfig;
  /** Refresh managed guidance and web clients after a committed experimental setting change. */
  lifecycle: {
    isPaused(name: string): boolean;
    pause(name: string): Promise<void>;
    wake(name: string, timeoutMs?: number): Promise<void>;
  };
  isClassicInstance?(name: string): boolean;
  /** Delete an agent the way delete_instance and the chat's Delete do (FleetManager.removeInstance): stopped, its schedules
   *  and team places dropped, its fleet.yaml entry removed. Absent in unit contexts that only exercise CRUD. */
  removeInstance?(name: string, authorization: ExplicitInstanceRemoval, execution?: SettingsExecution): Promise<void>;
  /** #3055: this instance config would bind a topic being deleted right now (by physical destination). */
  topicBindingInFlight?(inst: { channel_id?: unknown; topic_id?: unknown }): boolean;
  /** #3055: a topic deletion is running now (connections may not be re-pointed meanwhile). */
  topicDeletionPending?(): boolean;
  /** delete_instance's removal: the agent, then its own topic (by default), with the platform's answer. */
  removeInstanceAndTopic?(name: string, authorization: ExplicitInstanceRemoval, opts: { deleteTopic: boolean; execution?: SettingsExecution }): Promise<TopicDeleteOutcome>;
  /** Phase 2b: an operator wake that respects the warm hard cap (FleetManager.explicitWake). */
  explicitWake?(name: string, timeoutMs?: number, retryStoppedSession?: boolean): Promise<void>;
  restartClassicInstanceFromSettings?(instanceName: string, changedFields?: string[], execution?: SettingsExecution): Promise<void>;
  captureClassicSettingsRestoration?(instanceName: string, changedFields: string[], execution?: SettingsExecution): () => Promise<void>;
  /** M-2966: an owned room restart (a Settings save's) and its compensation, bound to one receipt (FleetManager). */
  beginClassicSettingsRestart?(instanceName: string, changedFields: string[], execution?: SettingsExecution): {
    restart(): Promise<void>; restore(): Promise<"restarted" | "not-running" | "superseded">; close(): void;
  };
  /** #3715: an owned room account switch — the forward restart and its compensation bound to one receipt (FleetManager). */
  beginClassicProfileSwitch?(instanceName: string, changedFields: string[]): {
    restart(): Promise<void>; restore(): Promise<"restarted" | "not-running" | "superseded">; close(): void;
  };
  /** Present on a real fleet; absent in unit contexts that only exercise CRUD. */
  applyJobs?: ApplyJobStore;
  captureSharedDefaultsConsent?(): string;
  startSettingsApply?(key: string, sharedDefaults?: "next-start" | "restart", restartTargets?: readonly string[], receipt?: string): { job: ApplyJob; reused: boolean } | { busy: ApplyJob | null };
  /** `jobId` null (S-92): the pending changes' own restart — the restart notice with no Settings job behind it. */
  requestSettingsSelfRestart?(jobId: string | null, key: string): Promise<SelfRestartResult>;
  /** Non-null when the running config and fleet.yaml disagree on a
   * startup-only key, in which case a restart cannot clear the fleet row. */
  fleetSignatureMismatchKeys?(): string[] | null;
  /** #2347: saved changes waiting for an AgEnD restart, and the apply job a restart can be asked for. */
  settingsRestartPending?(): { keys: string[]; job_id: string | null } | null;
  /** #2346: whether a connection added now starts at once (another one is running), or needs AgEnD restarted. */
  connectionsStartLive?(): boolean;
  /** #1005/#1021: a Discord connection's server emojis, from each server its
   * bot can draw on, fetched with its bot token and cached. */
  listGuildEmojis?(channelId: string, refresh?: boolean): Promise<
    { ok: true; fetched_at: number; emojis: GuildEmoji[]; guilds?: GuildEmojiGroup[] }
    | { ok: false; error: string }
  >;
  /** True when a running adapter is already long-polling this bot token. */
  isBotTokenInUse?(token: string): boolean;
  /** Secure Connections & Bots operations. The outer fleet HTTP server has
   * already authenticated the Settings web session before this handler runs. */
  listSecureConnections?(): ConnectionMetadata[];
  verifyConnectionSecret?(input: {
    connectionId: string;
    secret: string;
    sessionBinding: string;
    idempotencyKey: string;
  }): Promise<{ ok: true; verification_id: string; expires_at: number; identity?: { id: string | null; username: string | null } } | { ok: false; error: string }>;
  startConnectionSecretApply?(input: {
    connectionId: string;
    verificationId: string;
    sessionBinding: string;
    idempotencyKey: string;
    execution?: SettingsExecution;
  }): { job: SecretApplyJob; reused: boolean } | { busy: SecretApplyJob | null } | { error: string };
  getConnectionSecretApply?(jobId: string, sessionBinding: string): SecretApplyJob | null;
  /** Generic provider API-key verifier registry (#861). */
  /** S-340: Settings → AgEnD connectors (connector-settings.ts); absent before the Fleet is loaded. */
  connectors?(): import("./connector-settings.js").ConnectorSettings | null;
  /** M-4291: a public-link request may use AgEnD connectors (the fixed link, an admin with the settings role); asked at each check. */
  connectorsOverLink?(req: IncomingMessage): boolean;
  /** #6243: this request is a verified admin's over the fixed public link. */
  verifiedLinkAdmin?(req: IncomingMessage): boolean;
  /** #6243: that admin's browser signed in with its own chat account, and a way to tell the account (link-chat-admin.ts). */
  linkChatAdmin?(req: IncomingMessage): LinkChatAdmin | null;
  providerSecretsEnabled?(): boolean;
  listProviderSecrets?(): ProviderSecretStatus[];
  verifyProviderSecret?(input: {
    specId: string;
    secret: string;
    clear?: boolean;
    sessionBinding: string;
    idempotencyKey: string;
  }): Promise<{ ok: true; verification_id: string; expires_at: number; spec_id: string; activation: "next_use" | "reload_hook" } | { ok: false; status: string; error: string }>;
  startProviderSecretApply?(input: {
    specId: string;
    verificationId: string;
    sessionBinding: string;
    idempotencyKey: string;
    execution?: SettingsExecution;
  }): { job: ProviderSecretApplyJob; reused: boolean } | { busy: ProviderSecretApplyJob | null } | { error: string };
  getProviderSecretApply?(jobId: string, sessionBinding: string): ProviderSecretApplyJob | null;
  verifyConnectionBinding?(input: {
    connectionId: string;
    binding: { group_id?: unknown; general_channel_id?: unknown };
    sessionBinding: string;
    idempotencyKey: string;
  }): Promise<{ ok: true; verification_id: string; expires_at: number; binding: ConnectionBinding; probe: BindingProbe } | { ok: false; error: string }>;
  startConnectionBindingApply?(input: {
    connectionId: string;
    verificationId: string;
    sessionBinding: string;
    idempotencyKey: string;
    execution?: SettingsExecution;
  }): { job: SecretApplyJob; reused: boolean } | { busy: SecretApplyJob | null } | { error: string };
  getConnectionBindingApply?(jobId: string, sessionBinding: string): SecretApplyJob | null;
}

/** An explicit user-authored YAML mutation that must be persisted even when
 * its value equals the defaults-expanded runtime snapshot. */
export interface RawConfigPatch {
  path: Array<string | number>;
  value?: unknown;
  remove?: boolean;
}

function json(res: ServerResponse, code: number, body: unknown, noStore = false): void {
  res.writeHead(code, {
    "Content-Type": "application/json",
    ...(noStore ? { "Cache-Control": "no-store" } : {}),
  });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return readBoundedWebBody(req, maxBytes);
}

/**
 * Channel/group identifiers are opaque provider coordinates.  JSON numbers
 * are accepted only while they are still exactly representable, then
 * canonicalized to strings before validation/persistence.  An unsafe number
 * is rejected rather than silently rounding a Discord snowflake.
 */
function normalizeChannelIdValue(value: unknown, path: string):
  { ok: true; value: unknown } | { ok: false; error: string } {
  if (value === undefined || value === null || typeof value === "string") {
    return { ok: true, value };
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return { ok: true, value: String(value) };
  }
  return { ok: false, error: `${path} must be a string (or a safe integer)` };
}

export function isSettingsPath(path: string): boolean {
  return isSettingsPage(path) || path.startsWith("/api/settings/") || path.startsWith("/api/hub/member/");   // S3c: the member's Hub card
}

const classicPath = (ctx: SettingsApiContext) => join(ctx.dataDir, "classicBot.yaml");

class ClassicConfigParseError extends Error {}

function readClassic(ctx: SettingsApiContext): Record<string, unknown> {
  const p = classicPath(ctx);
  if (!existsSync(p)) return {};
  try {
    const parsed = yaml.load(readFileSync(p, "utf-8"));
    if (parsed == null) return {};
    if (typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("root must be a mapping");
    return parsed as Record<string, unknown>;
  } catch (err) {
    ctx.logger.warn({ err }, "settings: failed to parse classicBot.yaml");
    throw new ClassicConfigParseError(`classicBot.yaml is invalid: ${(err as Error).message}`);
  }
}

function writeClassicAtomic(ctx: SettingsApiContext, classic: Record<string, unknown>, text = yaml.dump(classic, { lineWidth: -1 })): void {
  const target = classicPath(ctx);
  const temp = `${target}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  const mode = existsSync(target) ? statSync(target).mode : 0o600;
  noteSettingsWrite(target, readClassic(ctx), classic);
  try {
    writeFileSync(temp, text, { encoding: "utf-8", mode });
    renameSync(temp, target);
  } catch (err) {
    try { unlinkSync(temp); } catch { /* temp may not have been created */ }
    throw err;
  }
}

/**
 * M-2909: write only the given leaves of classicBot.yaml (a room's fields), keeping every other byte — comments,
 * quoting, other rooms — as it is (the way fleet-yaml-patch.ts edits fleet.yaml). The edited document must load to
 * exactly `classic` (what was validated); if it can't be edited in place, the whole file is written as before.
 */
function writeClassicLeaves(ctx: SettingsApiContext, classic: Record<string, unknown>, paths: string[][]): void {
  const target = classicPath(ctx);
  const loadsTo = (s: string) => { try { return isDeepStrictEqual(yaml.load(s) ?? {}, classic); } catch { return false; } };
  let text: string | undefined;
  try {
    const original = existsSync(target) ? readFileSync(target, "utf-8") : "";
    const doc = parseDocument(original);
    if (!doc.errors.length) {
      const base = doc.toString();
      for (const path of paths) {
        let value: unknown = classic;
        for (const key of path) value = value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
        if (value === undefined) doc.deleteIn(path); else doc.setIn(path, value);
      }
      const edited = doc.toString();
      // The library re-renders some untouched bytes (the spaces before a trailing comment): take the changed lines from
      // its render and every unchanged line from the file as it was.
      const spliced = spliceChangedLines(original, base, edited);
      text = spliced !== null && loadsTo(spliced) ? spliced : loadsTo(edited) ? edited : undefined;
    }
  } catch { text = undefined; }
  if (text === undefined) ctx.logger.warn({ paths }, "settings: classicBot.yaml could not be edited in place; writing it whole");
  writeClassicAtomic(ctx, classic, text);
}

/**
 * `original`'s lines where `base` (its unedited render) and `edited` agree, `edited`'s where they differ — a line diff of
 * base → edited replayed onto original. Null when the render does not keep the original's lines one for one, or the
 * file is too large to diff here.
 */
function spliceChangedLines(original: string, base: string, edited: string): string | null {
  const o = original.split("\n"), b = base.split("\n"), e = edited.split("\n");
  if (o.length !== b.length || b.length * e.length > 4_000_000) return null;
  // Longest common subsequence of base and edited lines.
  const n = b.length, m = e.length, lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = b[i] === e[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: string[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && b[i] === e[j]) { out.push(o[i]!); i++; j++; }
    else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) { out.push(e[j]!); j++; }
    else i++;
  }
  return out.join("\n");
}

/**
 * #3715 (Prism on #3719): after a failed restart, put the room's account back and bring the room up on it — and say
 * what actually happened. The file goes back through the same leaf writer only where nothing changed it since (a newer
 * edit wins, and nothing is restarted for it); the room is restarted only by this operation's own receipt, never over
 * a runtime someone else has stopped or started meanwhile.
 */
async function rollBackClassicProfile(ctx: SettingsApiContext, key: string, instanceName: string, paths: string[][],
  undo: ReturnType<typeof settingsUndo>, op: { restore(): Promise<"restarted" | "not-running" | "superseded"> }, cause: string,
  choice = "account", fields = "backend_options", next = "new account"): Promise<string> {
  const failed = `The room's restart failed (${cause})`;
  try {
    const retained = undoSettingsPaths(classicPath(ctx), readClassic(ctx), undo);
    if (retained.conflicts) {
      ctx.logger.warn({ key, instanceName }, "update_instance_config: classicBot.yaml changed meanwhile; the newer account is kept");
      return `${failed}. Its ${choice} was not put back: classicBot.yaml was changed again meanwhile, and that newer change is kept. Check the room.`;
    }
    writeClassicLeaves(ctx, retained.value, paths);
  } catch (rollbackErr) {
    ctx.logger.error({ err: rollbackErr, key }, "update_instance_config: failed to roll back classicBot.yaml");
    return `${failed}, and classicBot.yaml could not be put back (${(rollbackErr as Error).message}). The room's ${fields} may still name the ${next}. Check the room.`;
  }
  let recovery: "restarted" | "not-running" | "superseded";
  try { recovery = await op.restore(); }
  catch (recoveryErr) {
    ctx.logger.error({ err: recoveryErr, instanceName }, "update_instance_config: failed to restore the classic room after rollback");
    return `${failed}. Its ${choice} was put back in classicBot.yaml, but starting the room on it failed too (${(recoveryErr as Error).message}). Check the room.`;
  }
  return recovery === "restarted" ? `${failed}, so its ${choice} was put back and the room was started on it again.`
    : recovery === "not-running" ? `${failed}. Its ${choice} was put back in classicBot.yaml; the room was not running.`
    : `${failed}. Its ${choice} was put back in classicBot.yaml. The room was not restarted: it was stopped or started by something else meanwhile.`;
}

/** A confirmed room /backend uses Settings' leaf writer, account gate, undo and owned restart. */
export async function switchClassicRoomBackend(
  ctx: SettingsApiContext, target: { instanceName: string; channelId: string; adapterId?: string },
  plan: BackendPlan, from: string, current: () => boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!current()) return { ok: false, error: "The room changed. Open /backend again." };
  if (!KNOWN_BACKENDS.includes(plan.backend) || plan.backend === "mock"
    || (plan.model !== null && !modelNameCarried(plan.backend, plan.model))
    || (plan.effort !== null && !/^(low|medium|high|xhigh|max)$/.test(plan.effort))) {
    return { ok: false, error: "Invalid backend, model or effort" };
  }
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  let classic: Record<string, unknown>;
  try { classic = readClassic(ctx); } catch (error) { return { ok: false, error: (error as Error).message }; }
  if (!record(classic.channels)) return { ok: false, error: "ClassicBot room not found" };
  const entries = Object.entries(classic.channels).filter(([key, room]) => {
    if (!record(room) || (room.instanceName !== undefined && room.instanceName !== target.instanceName)) return false;
    const separator = key.lastIndexOf("#");
    const channelId = room.channelId ?? (separator < 0 ? key : key.slice(0, separator));
    const adapterId = room.adapterId ?? (separator < 0 ? undefined : key.slice(separator + 1));
    return channelId === target.channelId && (adapterId === undefined || adapterId === target.adapterId);
  });
  if (entries.length !== 1) return { ok: false, error: "ClassicBot room not found or ambiguous" };
  const [key, value] = entries[0]!, room = value as Record<string, unknown>;
  const defaults = record(classic.defaults) ? classic.defaults : {};
  const backend = String(room.backend ?? defaults.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code");
  if (backend !== from) return { ok: false, error: "The room's backend changed. Open /backend again." };
  const previous = structuredClone(classic), merged: Record<string, unknown> = { ...room, backend: plan.backend };
  for (const field of ["model", "effort"] as const) {
    if (plan[field] === null) delete merged[field]; else merged[field] = plan[field];
  }
  // Keep every backend's saved options; equal profile names on different CLIs are different accounts.
  const binding = classicProfile(normalizeBackendOptions(merged.backend_options).options, ctx.fleetConfig?.defaults?.backend_options, plan.backend);
  if (binding.state === "invalid") return { ok: false, error: `Invalid credential_profile: ${binding.reason}` };
  if (binding.state === "profile") {
    const login = signedOutCredentialProfile(ctx.dataDir, plan.backend, binding.name);
    if (login) return { ok: false, error: `The ${plan.backend} account "${binding.name}" is not signed in.\n${login.loginCommand}` };
  }
  classic.channels[key] = merged;
  const before = new Set(validateClassicBotConfig(previous).errors.map(issueKey));
  const introduced = validateClassicBotConfig(classic).errors.filter(issue => !before.has(issueKey(issue)));
  if (introduced.length) return { ok: false, error: `Rejected: ${introduced.map(issue => `${issue.path}: ${issue.message}`).join("; ")}` };
  if (!ctx.beginClassicSettingsRestart) return { ok: false, error: "This fleet cannot restart a ClassicBot room here" };
  if (!current()) return { ok: false, error: "The room changed. Open /backend again." };
  const fields = ["backend", "model", "effort"], paths = fields.map(field => ["channels", key, field]);
  const op = ctx.beginClassicSettingsRestart(target.instanceName, fields);
  try { writeClassicLeaves(ctx, classic, paths); }
  catch (error) { op.close(); return { ok: false, error: "Failed to write classicBot.yaml" }; }
  const undo = settingsUndo(classicPath(ctx), previous, classic, paths);
  try { await op.restart(); }
  catch (error) {
    op.close();
    return { ok: false, error: await rollBackClassicProfile(ctx, key, target.instanceName, paths, undo, op, (error as Error).message,
      "backend choice", "backend/model/effort", "new settings") };
  }
  op.close();
  return { ok: true };
}

/** #3715: what switchClassicRoomProfile answers. `profile` is the room's effective profile after the write (null: the shared login). */
export type ClassicProfileSwitch =
  | { ok: true; channel: string; backend: string; profile: string | null; changed: boolean }
  | { ok: false; error: string; loginCommand?: string };

/**
 * #3715 (M-2961): `update_instance_config` on a ClassicBot room may change its AI account and nothing else —
 * `backend_options.<cli>.credential_profile` (a name, or null / "" for the fleet default). The same write as the room's
 * Settings save (#3691, M-2909): only that room's backend_options lines change, comments and other rooms stay as they
 * are; then the room restarts through restartClassicInstanceFromSettings (the #1753 handoff: Claude's conversation is
 * carried, Kiro starts fresh), and the file is put back if that restart fails. Refused, with nothing written: a room this
 * fleet doesn't have, any other key, a backend without accounts, a profile that doesn't exist on this host or isn't
 * signed in (the web's 409, with the login command).
 */
export async function switchClassicRoomProfile(ctx: SettingsApiContext, instanceName: string, patch: unknown): Promise<ClassicProfileSwitch> {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  if (!record(patch) || !Object.keys(patch).length) return { ok: false, error: "backend_options must map a backend to { credential_profile }" };
  for (const [backend, options] of Object.entries(patch)) {
    if (!KNOWN_BACKENDS.includes(backend) || !credentialHomeSpec(backend)) return { ok: false, error: `${backend} has no named accounts` };
    if (!record(options) || Object.keys(options).length !== 1 || !Object.hasOwn(options, "credential_profile")) {
      return { ok: false, error: `On a ClassicBot room only backend_options.${backend}.credential_profile can be changed` };
    }
    const value = options.credential_profile;
    if (value === null || value === "" || isSharedCredentialProfile(value)) continue;
    const { problems } = normalizeBackendOptions({ [backend]: { credential_profile: value } });
    if (typeof value !== "string" || problems.length) return { ok: false, error: `backend_options.${backend}.credential_profile: ${problems[0]?.message ?? "must be a profile name"}` };
    if (!existsSync(credentialProfileHome(ctx.dataDir, backend, value))) return { ok: false, error: `No ${backend} account named "${value}" on this host` };
    const login = signedOutCredentialProfile(ctx.dataDir, backend, value);
    if (login) return { ok: false, error: `The ${backend} account "${value}" is not signed in. Sign it in first`, loginCommand: login.loginCommand };
  }
  let classic: Record<string, unknown>;
  try { classic = readClassic(ctx); } catch (err) { return { ok: false, error: (err as Error).message }; }
  const channels = record(classic.channels) ? classic.channels : {};
  const key = Object.keys(channels).find(k => record(channels[k]) && (channels[k] as Record<string, unknown>).instanceName === instanceName);
  if (key === undefined) return { ok: false, error: `No ClassicBot room runs as '${instanceName}' in classicBot.yaml` };
  const room = channels[key] as Record<string, unknown>;
  const previous = structuredClone(classic);
  // Per backend, as for an agent: setting one CLI's account keeps the others; null / "" goes back to the default.
  const options: Record<string, Record<string, unknown>> = structuredClone(record(room.backend_options) ? room.backend_options as Record<string, Record<string, unknown>> : {});
  for (const [backend, o] of Object.entries(patch as Record<string, Record<string, unknown>>)) {
    const namespace = { ...(record(options[backend]) ? options[backend] : {}) };
    if (o.credential_profile === null || o.credential_profile === "") delete namespace.credential_profile;
    else namespace.credential_profile = o.credential_profile;
    if (Object.keys(namespace).length) options[backend] = namespace; else delete options[backend];
  }
  const merged = { ...room };
  if (Object.keys(options).length) merged.backend_options = options; else delete merged.backend_options;
  const cd = record(classic.defaults) ? classic.defaults : {};
  const backend = String(room.backend ?? cd.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code");
  const fleetOptions = ctx.fleetConfig?.defaults?.backend_options as Record<string, Record<string, unknown>> | undefined;
  const after = classicProfile(normalizeBackendOptions(merged.backend_options).options, fleetOptions, backend);
  // The room lands on the fleet default's account when its own is cleared: that one must be signed in too (web: 409).
  if (after.state === "profile") {
    const login = signedOutCredentialProfile(ctx.dataDir, backend, after.name);
    if (login) return { ok: false, error: `The ${backend} account "${after.name}" is not signed in. Sign it in first`, loginCommand: login.loginCommand };
  }
  const profile = after.state === "profile" ? after.name : null;
  if (isDeepStrictEqual(merged.backend_options, room.backend_options)) return { ok: true, channel: key, backend, profile, changed: false };
  channels[key] = merged;
  const invalidBefore = new Set(validateClassicBotConfig(previous).errors.map(issueKey));
  const introduced = validateClassicBotConfig(classic).errors.filter(e => !invalidBefore.has(issueKey(e)));
  if (introduced.length) return { ok: false, error: `Rejected: ${introduced.map(e => `${e.path}: ${e.message}`).join("; ")}` };
  if (!ctx.beginClassicProfileSwitch) return { ok: false, error: "This fleet cannot restart a ClassicBot room here" };
  const paths = [["channels", key, "backend_options"]];
  // Owned before the write: the runtime this operation may stop, restart and — if that fails — bring back.
  const op = ctx.beginClassicProfileSwitch(instanceName, ["backend_options"]);
  try { writeClassicLeaves(ctx, classic, paths); }
  catch (err) { op.close(); ctx.logger.warn({ err, key }, "update_instance_config: failed to write classicBot.yaml"); return { ok: false, error: "failed to write classicBot.yaml" }; }
  const undo = settingsUndo(classicPath(ctx), previous, classic, paths);
  try {
    await op.restart();
  } catch (err) {
    op.close();
    return { ok: false, error: await rollBackClassicProfile(ctx, key, instanceName, paths, undo, op, (err as Error).message) };
  }
  op.close();
  ctx.logger.info({ key, instanceName, backend, profile }, "update_instance_config: switched a ClassicBot room's account");
  return { ok: true, channel: key, backend, profile, changed: true };
}

const issueKey = (i: { path: string; message: string }) => i.path + "\u0000" + i.message;

/**
 * #1490 (Fable's 2.2 audit): the connection fields Settings writes. A PUT carries whole connections back, so a field
 * outside these (one added by hand to fleet.yaml) passes through unchanged — but it is never added or changed here:
 * an inline `bot_token`, or anything else, cannot reach fleet.yaml through this endpoint.
 */
const CHANNEL_FIELDS = new Set(["id", "type", "mode", "bot_token_env", "group_id", "access", "options", "telegram_api_root", "mirror_topic_id"]);
const CHANNEL_ACCESS_FIELDS = new Set(["mode", "allowed_users", "max_pending_codes", "code_expiry_minutes"]);
const CHANNEL_OPTION_FIELDS = new Set(["category_name", "general_channel_id", "topic_probe", "sticker_sets", "status_emojis"]);
function unownedChannelField(candidate: Record<string, unknown>, previous: Record<string, unknown> | undefined): string | null {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const check = (fields: ReadonlySet<string>, next: Record<string, unknown>, prev: unknown, at: string): string | null => {
    const before = record(prev) ? prev : {};
    for (const key of Object.keys(next)) {
      if (fields.has(key)) continue;
      if (Object.hasOwn(before, key) && JSON.stringify(before[key]) === JSON.stringify(next[key])) continue;
      return `${at}${key}`;
    }
    return null;
  };
  return check(CHANNEL_FIELDS, candidate, previous, "")
    ?? (record(candidate.access) ? check(CHANNEL_ACCESS_FIELDS, candidate.access, previous?.access, "access.") : null)
    ?? (record(candidate.options) ? check(CHANNEL_OPTION_FIELDS, candidate.options, previous?.options, "options.") : null);
}

/**
 * Reject a write only if it INTRODUCES new validation errors. Pre-existing
 * errors elsewhere in the config (common while a fleet is being assembled)
 * must not block an unrelated edit — otherwise one bad channel would lock the
 * user out of saving anything, which reads as "save didn't persist".
 * Returns true (and responds 400) when the edit adds errors.
 */
function rejectIfWorse(res: ServerResponse, before: ValidationResult, after: ValidationResult): boolean {
  const had = new Set(before.errors.map(issueKey));
  const introduced = after.errors.filter(e => !had.has(issueKey(e)));
  if (introduced.length) {
    json(res, 400, { ok: false, errors: introduced, warnings: after.warnings });
    return true;
  }
  return false;
}

/** Warnings to surface on a successful save: new warnings + any pre-existing errors (informational). */
function saveWarnings(before: ValidationResult, after: ValidationResult): Array<{ path: string; message: string }> {
  const had = new Set(before.errors.map(issueKey));
  const preExisting = after.errors.filter(e => had.has(issueKey(e))).map(e => ({ path: e.path, message: "pre-existing: " + e.message }));
  return [...after.warnings, ...preExisting];
}

export function handleSettingsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: SettingsApiContext,
): boolean {
  const path = url.pathname;
  if (!isSettingsPath(path)) return false;
  if (path === "/api/settings/request-context" && handleRequestContextControlApi(req, res, url, ctx.requestContextControl)) return true;
  // #2667: validated with the ClassicBot rooms there are now — a guest grant naming one is not an unknown name.
  const validateFleet = (config: unknown) => validateFleetConfig(config, { rooms: ctx.classicRoomNames?.() ?? [] });
  const method = req.method ?? "GET";

  // M-5947: whose Hub account agents recognize. This Fleet's own dashboard or, for a verified admin, the fixed public link
  // (#6243); on waits for the confirmation gate, off applies at once and needs no Hub.
  if (path === "/api/settings/hub/account-recognition") {
    const linkRefused = (): boolean => !!gatewayRequestContext(req) && ctx.verifiedLinkAdmin?.(req) !== true;
    if (linkRefused()) { json(res, 403, { error: "verified_admin_required" }, true); return true; }
    const consent = ctx.hubAccountRecognition?.() ?? null;
    if (method === "GET") {
      const v = evaluateWebRequest(req as never, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      if (v.kind !== "allow" || v.via !== "session" || v.session.tier !== "admin") { json(res, 403, { error: "admin_required" }, true); return true; }
      json(res, consent ? 200 : 404, consent ? { ok: true, ...consent.view() } : { error: "unavailable" }, true); return true;
    }
    if (method !== "PUT") { json(res, 405, { error: "method_not_allowed" }, true); return true; }
    const execution = settingsRequestExecution(req);
    let allowed = false; try { allowed = !!execution && settingsRequestLocalAdmin(req); } catch { /* stale */ }
    if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }, true); return true; }
    if (!consent) { json(res, 404, { error: "unavailable" }, true); return true; }
    readBody(req, 1024).then(bytes => {
      let input: ReturnType<typeof parseHubAccountRecognition>;
      try { input = parseHubAccountRecognition(JSON.parse(bytes.toString("utf8"))); }
      catch { json(res, 400, { ok: false, error: "invalid_hub_account_recognition" }, true); return; }
      try {
        execution.assert();
        const view = settingsWrite(req, () => {
          if (linkRefused() || !settingsRequestLocalAdmin(req) || ctx.hubAccountRecognition?.() !== consent) throw Error("unavailable");
          return consent.set(input.enabled, input.binding);
        });
        json(res, 200, { ok: true, ...view }, true);
      } catch { json(res, 409, { ok: false, error: "unavailable" }, true); }
    }).catch(() => json(res, 400, { ok: false, error: "invalid_hub_account_recognition" }, true));
    return true;
  }

  const updateConsent = path === "/api/settings/hub/update-consent";
  const updateRequest = path.match(/^\/api\/settings\/hub\/fleet-updates\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(\/cancel)?$/);
  if (updateConsent || updateRequest) {
    // M-3278 (decision 7933bf90): the public link's admin session too (the caller below is an admin session).
    const caller = () => {
      const v = evaluateWebRequest(req as never, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      return v.kind === "allow" && v.via === "session" && v.session.tier === "admin" ? v.session.handle : null;
    };
    const actor = caller(); if (!actor) { json(res, 403, { error: "admin_required" }); return true; }
    const controller = ctx.hubFleetUpdates?.(); if (!controller) { json(res, 404, { error: "unavailable" }); return true; }
    const read = () => updateConsent ? controller.consent() : controller.view(updateRequest![1]!);
    if (method === "GET" && !updateRequest?.[2]) {
      const value = read(); json(res, value ? 200 : 404, value ?? { error: "not_found" }); return true;
    }
    if (!(updateConsent && method === "PUT" || updateRequest?.[2] && method === "POST")) { json(res, 405, { error: "method_not_allowed" }); return true; }
    readBody(req, 4096).then(bytes => {
      if (caller() !== actor || ctx.hubFleetUpdates?.() !== controller) { json(res, 403, { error: "admin_required" }); return; }
      const body: unknown = JSON.parse(bytes.toString("utf8") || "{}");
      if (!body || typeof body !== "object" || Array.isArray(body)) { json(res, 400, { error: "invalid" }); return; }
      if (updateConsent) {
        if (Object.keys(body).length !== 1 || typeof (body as { on?: unknown }).on !== "boolean") { json(res, 400, { error: "invalid" }); return; }
        json(res, 200, controller.setConsent((body as { on: boolean }).on));
      } else {
        if (Object.keys(body).length) { json(res, 400, { error: "invalid" }); return; }
        const value = read();
        if (!value || !("version" in value)) { json(res, 404, { error: "not_found" }); return; }
        if (value.state === "updating") { json(res, 409, { error: "update_running" }); return; }
        controller.cancel({ id: updateRequest![1]!, version: value.version }); json(res, 200, read());
      }
    }).catch(() => json(res, 400, { error: "invalid" }));
    return true;
  }

  // ── M-4320 (#5053): the Muse door's owner tokens ──
  // An admin cookie session (not a web-verified one), re-checked after the body. Binding and revocation live in
  // muse-door-tokens.ts (verifier-only file); the secret is shown once, at create. #6243: over the fixed link too (the
  // temporary one: 404 at the gateway). Listing and revoking are any admin's there, as here. Making one is a verified
  // admin's signed in with their own chat account, which is told; the token ends with that account's admin right, with
  // "Not me" on that browser and with /web revoke.
  if (path === "/api/settings/muse-door" || path === "/api/settings/muse-door/revoke") {
    const link = gatewayRequestContext(req);
    const caller = () => {
      if (link && (!link.named || !link.isCurrent())) return null;
      const v = evaluateWebRequest(req as never, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
      return v.kind === "allow" && v.via === "session" && v.session.tier === "admin" ? v.session : null;
    };
    if (!caller()) { json(res, 403, { error: "admin_required" }, true); return true; }
    if (method === "GET" && path === "/api/settings/muse-door") {
      // Fetch the same public instructions as setup_guide only when needed, outside the 15 s token poll.
      const guide = url.searchParams.get("guide");
      if (guide === "en" || guide === "zh-TW") {
        json(res, 200, { guide: setupGuide[guide] }, true); return true;
      }
      const rows = new MuseDoorTokens(ctx.dataDir).list().map(t => ({ id: t.id, label: t.label,
        person: t.personLabel, created_at: t.createdAt, revoked_at: t.revokedAt, last_used_at: t.lastUsedAt ?? null }));
      const make = !link || ctx.linkChatAdmin?.(req) ? undefined : ctx.verifiedLinkAdmin?.(req) ? "chat_account" : "verified";
      json(res, 200, { tokens: rows, ...(make ? { make } : {}) }, true); return true;
    }
    if (method !== "POST") { json(res, 405, { error: "method_not_allowed" }, true); return true; }
    readBody(req, 4096).then(async bytes => {
      if (!caller()) { json(res, 403, { error: "admin_required" }, true); return; }
      let body: Record<string, unknown>;
      try { body = JSON.parse(bytes.toString("utf-8") || "{}"); }
      catch { json(res, 400, { error: "invalid JSON" }, true); return; }
      try {
        const store = new MuseDoorTokens(ctx.dataDir);
        if (path === "/api/settings/muse-door/revoke") {
          if (typeof body.id !== "string") { json(res, 400, { error: "token id required" }, true); return; }
          const revoked = store.revoke(body.id);
          if (revoked) ctx.assistantTokenRevoked?.(body.id);
          json(res, 200, { ok: true, revoked }, true); return;
        }
        if (typeof body.label !== "string" || !body.label) { json(res, 400, { error: "token label required" }, true); return; }
        const actor = caller()!, maker = link ? ctx.linkChatAdmin?.(req) ?? null : null;
        if (link && maker?.handle !== actor.handle) { json(res, 403, { error: ctx.verifiedLinkAdmin?.(req) ? "chat_account_required" : "verified_admin_required" }, true); return; }
        const owner = maker ? maker.actor : (actor as { owner?: { adapterId?: unknown; userId?: unknown } }).owner;
        const acct = owner && typeof owner.adapterId === "string" && typeof owner.userId === "string"
          ? { adapterId: owner.adapterId, userId: owner.userId } : undefined;
        // The person's name, not the device label: used for token ownership.
        // Never a raw id, and never the unset default: without a real name the
        // token speaks as the Owner ("web-user" cannot be chosen as a name).
        const named = ctx.webPerson?.(acct);
        const given = (typeof named?.name === "string" && named.name) || "";
        const personLabel = (given && given !== WEB_NAME_FALLBACK) ? given : "Owner";
        const personId = acct ? `person:${acct.adapterId}:${acct.userId}` : `session:${actor.handle}`;
        const { record, secret } = store.create(body.label, personId, personLabel, maker?.handle);
        if (maker) {
          // The account is told before the browser gets the secret; not told, or no longer that admin's browser: no token.
          const told = await maker.tell(t("web.assistant_token_made", noticeName(record.label), maker.browser, new Date().toISOString())).then(() => true, () => false);
          const still = ctx.linkChatAdmin?.(req)?.handle === maker.handle;
          if (!told || !still || !store.list().some(row => row.id === record.id && row.revokedAt === null)) {
            if (store.revoke(record.id)) ctx.assistantTokenRevoked?.(record.id);
            const [status, error] = !still ? [403, "verified_admin_required"] : !told ? [503, "notice_failed"] : [409, "revoked"];
            json(res, status as number, { error }, true); return;
          }
        }
        json(res, 200, { ok: true, id: record.id, label: record.label, secret }, true);
      } catch (err) { json(res, 400, { error: err instanceof Error ? err.message : "muse token failed" }, true); }
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── The page: the app shell, which mounts the Settings panel (#1408 step 3) ──
  if (isSettingsPage(path)) {
    if (method !== "GET" && method !== "HEAD") { json(res, 405, { error: "Method not allowed" }); return true; }
    serveAppShell(req, res, ctx, "full");
    return true;
  }

  // ── Reads ──
  if (method === "GET" && path === "/api/settings/connector") {
    json(res, 200, connectInstallInfo(ctx.dataDir), true);
    return true;
  }
  // What each field costs to change, derived from HOT_INSTANCE_CONFIG_KEYS.
  // The page used to carry its own copy of the hot set plus one hand-written
  // badge per field, which could disagree with what the fleet actually does.
  if (method === "GET" && path === "/api/settings/schema") {
    const monitorPlatform=ctx.hostMonitoringPlatform?.()??detectMonitoringPlatform();
    const answer = (running: boolean) => json(res, 200, {
      ...buildSettingsImpactSchema(),
      dashboard_preview_running: running,
      host_monitoring: ctx.hostMonitoringAvailable?.() === true,
      host_monitoring_page: HOST_MONITORING_PAGE_AVAILABLE,
      host_monitoring_agents: true,
      host_monitoring_suggestion: ctx.hostMonitoringSuggested?.() === true,
      host_clock: hostClockSupported(ctx.hostClockDeps?.().platform ?? process.platform),   // M-4267: Linux (WSL too) only
      ...(ctx.hostAlertSettings?{host_alert_defaults:hostAlertDefaults(monitorPlatform),host_monitoring_platform:monitorPlatform}:{}),
      reply_triggers_default: DEFAULT_REPLY_TRIGGERS,
      // Non-null means a restart cannot clear the fleet row, so the page shows
      // the mismatch instead of offering a button that can never succeed.
      fleet_signature_mismatch: ctx.fleetSignatureMismatchKeys?.() ?? null,
      // Whether the provider-secret routes exist on this fleet: the page reads them only then (no 404 on every load).
      provider_secrets: ctx.providerSecretsEnabled?.() === true,
      request_context_control: !!ctx.requestContextControl,
      // #2346: a new connection starts without a restart while another one runs (#1519 P6); the first one needs one.
      connections_start_live: ctx.connectionsStartLive?.() === true,
    });
    const preview = previewRunning(ctx.dataDir);
    if (preview) void preview.then(answer); else answer(false);
    return true;
  }
  // #2347: what the app-wide "Restart now" banner reads — small, so every page can ask after a Save settles.
  if (method === "GET" && path === "/api/settings/restart-pending") {
    const pending = ctx.settingsRestartPending?.() ?? null;
    json(res, 200, pending ? { pending: true, keys: pending.keys, job_id: pending.job_id } : { pending: false });
    return true;
  }
  if (method === "GET" && path === "/api/settings/fleet") {
    json(res, 200, redactInlineSecrets(ctx.fleetConfig ? {...ctx.fleetConfig,monitoring:ctx.hostMonitoringSettings?.()??ctx.fleetConfig.monitoring} : {}));
    return true;
  }
  if (method === "GET" && path === "/api/settings/fleet/raw") {
    json(res, 200, redactInlineSecrets(ctx.getRawFleetConfig()));
    return true;
  }
  if (method === "GET" && path === "/api/settings/classic") {
    try { json(res, 200, readClassic(ctx)); }
    catch (err) { json(res, 409, { error: (err as Error).message }); }
    return true;
  }

  // ── Status emojis (#1005) ──
  // The picker and preview resolve on the server with the same code the
  // reaction path runs, so what Settings shows is what a bot stamps.
  if (method === "GET" && path === "/api/settings/status-emojis") {
    json(res, 200, {
      keys: STATUS_EMOJI_CONFIG_KEYS,
      builtins: { discord: builtinStatusEmojis("discord"), telegram: builtinStatusEmojis("telegram") },
      telegram_allowed: [...TELEGRAM_REACTION_EMOJIS],
      suggestions: STATUS_EMOJI_SUGGESTIONS,
    });
    return true;
  }
  if (method === "POST" && path === "/api/settings/status-emojis/preview") {
    readBody(req, 64 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "expected an object" });
      // The platform is the connection's type when one is named; an explicit
      // platform covers a connection that is not saved yet.
      const channels = ctx.fleetConfig?.channels ?? (ctx.fleetConfig?.channel ? [ctx.fleetConfig.channel] : []);
      const named = typeof body.channel_id === "string" && body.channel_id
        ? channels.find(ch => (ch.id ?? ch.type) === body.channel_id) : channels[0];
      const platform = typeof body.platform === "string" ? body.platform : named?.type;
      json(res, 200, previewStatusEmojis({
        platform,
        platformConfig: "channel_config" in body ? body.channel_config : named?.options?.status_emojis,
        instanceConfig: body.instance_config,
        imageUrl: emojiProxyUrl,          // #1630: the page shows it from the dashboard's own route, never Discord's CDN
      }));
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }
  if (method === "GET" && path === "/api/settings/status-emojis/guild-emojis") {
    if (!ctx.listGuildEmojis) { json(res, 501, { error: "guild emoji listing unavailable" }); return true; }
    const channelId = url.searchParams.get("channel") ?? "";
    if (!channelId) { json(res, 400, { error: "channel required" }); return true; }
    ctx.listGuildEmojis(channelId, url.searchParams.get("refresh") === "1").then(result => {
      if (!result.ok) return json(res, 409, { error: result.error });
      const pickable = (e: GuildEmoji) => {
        const value = customEmojiValue(e);
        return { ...e, value, image_url: emojiProxyUrl(value) };     // #1630: from the dashboard's own route
      };
      json(res, 200, {
        fetched_at: result.fetched_at,
        emojis: result.emojis.map(pickable),
        guilds: (result.guilds ?? [{ id: "", name: "", primary: true, emojis: result.emojis }]).map(g => ({
          id: g.id, name: g.name, primary: g.primary,
          ...(g.emojis ? { emojis: g.emojis.map(pickable) } : { error: g.error ?? "unavailable" }),
        })),
      });
    }).catch(() => json(res, 502, { error: "guild emoji listing failed" }));
    return true;
  }

  // ── Secure Connections & Bots ──
  // These routes deliberately do not reuse the broad fleet/channel CRUD API:
  // a token is accepted only in a body, verified server-side, and never echoed
  // or written to a log/SSE frame. Adapter replacement is owned by FleetManager
  // so writing .env alone can never be reported as "applied".
  if (method === "GET" && path === "/api/settings/connections") {
    if (!ctx.listSecureConnections) { json(res, 501, { error: "connection secrets unavailable" }); return true; }
    json(res, 200, ctx.listSecureConnections().map(connection => ({
      ...connection,
      token_present: !!connection.token_present,
    })), true);
    return true;
  }

  const retryConnection = path.match(/^\/api\/settings\/connections\/([^/]+)\/retry$/);
  if (method === "POST" && retryConnection) {
    if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "An admin sign-in is required" }); return true; }
    if (!ctx.retryAdapterNow) { json(res, 503, { error: "The fleet is not running" }); return true; }
    try {
      const result = ctx.retryAdapterNow(decodeURIComponent(retryConnection[1]));
      json(res, result.queued ? 202 : 200, result);
    } catch {
      json(res, 409, { error: "This connection cannot be retried. Check that it is configured and the fleet is running." });
    }
    return true;
  }

  // #2906 (the user, 2026-11-01): Settings → Access → Test connection, on the fixed-address values as filled in. Admin
  // only and never over the public link, like the rest of Access; the typed token is read from the body once, used
  // only in the test connector's environment, and never echoed — the answer is closed step codes.
  if (method === "POST" && path === "/api/settings/public-link/test") {
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 403, { error: "An admin sign-in is required" }, true); return true; }
    if (!ctx.testNamedLink) { json(res, 501, { error: "test unavailable" }, true); return true; }
    // #2907 review: the same admin, still current, after the body's await — and again before anything is started.
    const current = (): boolean => guestSettingsCaller(req, url, ctx) === caller;
    readBody(req, 16 * 1024).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      if (!current()) return json(res, 401, { error: "no longer authorized" }, true);
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; }
      catch { return json(res, 400, { error: "invalid JSON" }, true); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "invalid body" }, true);
      const result = await ctx.testNamedLink!({ hostname: body.hostname, port: body.origin_port, protocol: body.protocol, token: body.token, current });
      if ("busy" in result) return json(res, 409, { error: "test_running" }, true);
      json(res, 200, { steps: result.steps, hostname: result.hostname, port: result.port, ...(result.cleanup ? { cleanup: result.cleanup } : {}) }, true);
    }).catch(() => { if (!res.headersSent) json(res, 400, { error: "bad request" }, true); });
    return true;
  }

  // M-3814: Settings → Access → the fixed preview address's Check, on the saved address (what the preview listener
  // answers to). An admin session only, like Test connection (over the public link too, M-3278). Starts nothing.
  if (method === "POST" && path === "/api/settings/public-link/preview-test") {
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 403, { error: "An admin sign-in is required" }, true); return true; }
    if (!ctx.testPreviewRoute) { json(res, 501, { error: "test unavailable" }, true); return true; }
    readBody(req, 1024).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" }, true);
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; }
      catch { return json(res, 400, { error: "invalid JSON" }, true); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "invalid body" }, true);
      // The address the page shows: Check answers "save first" when it is not the saved one (the page's copy may be stale).
      const result = await ctx.testPreviewRoute!(body.hostname !== undefined ? { hostname: body.hostname } : {});
      if ("busy" in result) return json(res, 409, { error: "test_running" }, true);
      json(res, 200, result, true);
    }).catch(() => { if (!res.headersSent) json(res, 400, { error: "bad request" }, true); });
    return true;
  }

  // ── S-340: AgEnD connectors ──
  // Reads, the typed-secret hold, Test and the import preview run at once (an administrator's). What changes fleet.yaml or
  // the recorded tools is a held change (settings-effect.ts), replayed here. M-4291: over the public link, only on the
  // fixed link and only for an admin with the settings role (connectorsOverLink), asked again after the body and the work.
  if (path === "/api/settings/connectors" || path.startsWith("/api/settings/connectors/")) {
    const route = connectorRouteLabel(method, path);
    const logRefused = (status: number, code: string, problems?: readonly string[], errName?: string) => {
      ctx.logger?.warn?.({ route, status, code, ...(problems?.length ? { problems } : {}), ...(errName ? { errName } : {}) }, "connector settings request refused");
    };
    const linkRefused = (): boolean => !!gatewayRequestContext(req) && ctx.connectorsOverLink?.(req) !== true;
    if (linkRefused()) { logRefused(403, "connectors_local_only"); json(res, 403, { error: "connectors_local_only" }, true); return true; }
    if (linkNonAdmin(req, url, ctx)) { logRefused(403, "admin_required"); json(res, 403, { error: "admin_required" }, true); return true; }
    const connectors = ctx.connectors?.() ?? null, fleet = ctx.fleetConfig;
    if (!connectors || !fleet) { logRefused(503, "connectors_unavailable"); json(res, 503, { error: "connectors_unavailable" }, true); return true; }
    const refused = (err: unknown) => {
      const e = err as { status?: number; code?: string; problems?: string[] };
      if (typeof e?.code !== "string" || typeof e.status !== "number") {
        logRefused(500, "connectors_failed", undefined, err instanceof Error ? err.name : typeof err);
        return json(res, 500, { ok: false, error: "connectors_failed" }, true);
      }
      logRefused(e.status, e.code, e.problems);
      json(res, e.status, { ok: false, error: e.code, ...(e.problems?.length ? { problems: e.problems } : {}) }, true);
    };
    // `recheck`: ask again after the work whether the caller may still see the answer (a read). A confirmed write's
    // execution ends with its write, and the answer is the write's own.
    const withBody = (max: number, run: (body: Record<string, unknown>) => unknown | Promise<unknown>, recheck = true) => {
      readBody(req, max).then(async buf => {
        if (!permitWebContinuation(req, res, ctx)) return;
        if (linkRefused()) { logRefused(403, "connectors_local_only"); return json(res, 403, { ok: false, error: "connectors_local_only" }, true); }
        let body: unknown;
        try { body = JSON.parse(buf.toString("utf-8") || "{}"); } catch { logRefused(400, "invalid_json"); return json(res, 400, { ok: false, error: "invalid JSON" }, true); }
        if (!body || typeof body !== "object" || Array.isArray(body)) { logRefused(400, "expected_object"); return json(res, 400, { ok: false, error: "expected an object" }, true); }
        let value: unknown;
        try { value = await run(body as Record<string, unknown>); } catch (err) { return refused(err); }
        if (recheck && !permitWebContinuation(req, res, ctx)) return;
        if (recheck && linkRefused()) { logRefused(403, "connectors_local_only"); return json(res, 403, { ok: false, error: "connectors_local_only" }, true); }
        json(res, 200, { ok: true, ...(value as object) }, true);
      }).catch(() => { logRefused(400, "bad_request"); json(res, 400, { ok: false, error: "bad request" }, true); });
      return true;
    };
    if (method === "GET" && path === "/api/settings/connectors") { json(res, 200, connectors.view(), true); return true; }
    if (method === "GET" && path === "/api/settings/connectors/import") { json(res, 200, { servers: connectors.importable() }, true); return true; }
    if (method === "POST" && path === "/api/settings/connectors/stage") return withBody(16 * 1024, body => connectors.stage(requestSessionBinding(req), body.value));
    if (method === "POST" && path === "/api/settings/connectors/import/preview") return withBody(4096, body => connectors.preview(requestSessionBinding(req), body.key));
    if (method === "POST" && path === "/api/settings/connectors/import/reveal") return withBody(4096, body => connectors.reveal(requestSessionBinding(req), body.import_id, body.position));
    const test = path.match(/^\/api\/settings\/connectors\/servers\/([^/]+)\/test$/);
    if (method === "POST" && test) return withBody(1024, () => connectors.test(decodeURIComponent(test[1]!)));
    if (isConnectorMutation(method, path)) {
      // Only as a confirmed Settings change (settings-effect.ts): a stdio server is a command run as the Fleet's account.
      if (!isSettingsReplay(req)) { json(res, 403, { error: "admin_confirmation_required" }, true); return true; }
      const review = path.match(/^\/api\/settings\/connectors\/servers\/([^/]+)\/review$/);
      if (review) return withBody(1024, body => connectors.review(decodeURIComponent(review[1]!), body, write => settingsWrite(req, write)), false);
      const write = (body: unknown) => {
        const plan = connectors.plan(method, path, body, requestSessionBinding(req));
        let warnings: string[] = [];
        settingsWrite(req, () => { warnings = connectors.apply(plan, fleet, patches => ctx.saveFleetConfig(patches)).warnings; });
        return { warnings, restart: true };
      };
      if (method === "DELETE") {
        try { json(res, 200, { ok: true, ...write({}) }, true); } catch (err) { refused(err); }
        return true;
      }
      return withBody(64 * 1024, write, false);
    }
    json(res, 404, { error: "not found" }, true);
    return true;
  }

  // Generic provider API-key registry.  Unlike the legacy connection token
  // routes, this endpoint accepts a code-owned spec id only; env key, origin,
  // auth header and verifier are resolved server-side.  The body is consumed
  // once and no secret-bearing value is ever placed in a URL, job, SSE frame,
  // or response.
  const tunnelSecretRoute = /^\/api\/settings\/public-tunnel-token(?:\/(?:verify|apply)(?:\/[A-Za-z0-9_-]+)?)?$/.test(path);
  const providerPath = tunnelSecretRoute ? path === "/api/settings/public-tunnel-token" ? "/api/settings/secrets"
    : path.replace("/api/settings/public-tunnel-token", `/api/settings/secrets/${PUBLIC_TUNNEL_SECRET_ID}`) : path;
  const providerSecretsEnabled = tunnelSecretRoute || ctx.providerSecretsEnabled?.() === true;
  if (method === "GET" && (providerPath === "/api/settings/provider-secrets" || providerPath === "/api/settings/secrets")) {
    if (!providerSecretsEnabled) { json(res, 404, { error: "not found" }, true); return true; }
    if (!ctx.listProviderSecrets) { json(res, 501, { error: "provider secret registry unavailable" }, true); return true; }
    json(res, 200, ctx.listProviderSecrets().filter(item => tunnelSecretRoute ? item.id === PUBLIC_TUNNEL_SECRET_ID : item.id !== PUBLIC_TUNNEL_SECRET_ID).map(item => ({
      id: item.id,
      display_name: item.display_name,
      kind: item.kind,
      token_present: item.token_present,
      verifier: item.verifier,
      activation: item.activation,
      stale_consumers: item.stale_consumers,
    })), true);
    return true;
  }

  const providerSecretVerifyMatch = providerPath.match(/^\/api\/settings\/(?:provider-secrets|secrets)\/([^/]+)\/verify$/);
  if (method === "POST" && providerSecretVerifyMatch) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "Secret operations are not permitted over a public link" }, true); return true; }   // M-3278: its admin may
    if (!providerSecretsEnabled) { json(res, 404, { error: "not found" }, true); return true; }
    if (!ctx.verifyProviderSecret) { json(res, 501, { error: "provider secret registry unavailable" }, true); return true; }
    const specId = decodeURIComponent(providerSecretVerifyMatch[1]!);
    readBody(req, 16 * 1024).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; }
      catch { return json(res, 400, { error: "invalid JSON" }, true); }
      const secret = typeof body.secret === "string" ? body.secret : "";
      const key = typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"] : typeof body.idempotency_key === "string" ? body.idempotency_key : "";
      if (!secret && specId !== PUBLIC_TUNNEL_SECRET_ID) return json(res, 400, { error: "secret required" }, true);
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) return json(res, 400, { error: "Idempotency-Key required" }, true);
      const result = await ctx.verifyProviderSecret!({ specId, secret, ...(tunnelSecretRoute ? { clear: body.clear === true } : {}), sessionBinding: requestSessionBinding(req), idempotencyKey: key });
      if (!result.ok) {
        const code = result.status === "unsupported_verifier" ? 422 : result.status === "provider_unavailable" ? 503 : 422;
        if (specId === PUBLIC_TUNNEL_SECRET_ID && result.status === "invalid") {
          return json(res, code, { ok: false, result: "invalid", error_code: "invalid_tunnel_token", error: PUBLIC_TUNNEL_TOKEN_HINT }, true);
        }
        return json(res, code, { ok: false, result: result.status, error: result.status === "unsupported_verifier" ? "unsupported verifier" : "provider secret verification failed" }, true);
      }
      json(res, 200, { ok: true, result: tunnelSecretRoute || specId === PUBLIC_TUNNEL_SECRET_ID ? "prepared" : "verified", verification_id: result.verification_id, expires_at: result.expires_at, spec_id: result.spec_id, activation: result.activation }, true);
    }).catch(() => json(res, 400, { error: "bad request" }, true));
    return true;
  }

  const providerSecretApplyMatch = providerPath.match(/^\/api\/settings\/(?:provider-secrets|secrets)\/([^/]+)\/apply$/);
  if (method === "POST" && providerSecretApplyMatch) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "Secret operations are not permitted over a public link" }, true); return true; }   // M-3278: its admin may
    if (!providerSecretsEnabled) { json(res, 404, { error: "not found" }, true); return true; }
    if (!ctx.startProviderSecretApply) { json(res, 501, { error: "provider secret registry unavailable" }, true); return true; }
    const specId = decodeURIComponent(providerSecretApplyMatch[1]!);
    readBody(req, 16 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; }
      catch { return json(res, 400, { error: "invalid JSON" }, true); }
      const verificationId = typeof body.verification_id === "string" ? body.verification_id : "";
      const key = typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"] : typeof body.idempotency_key === "string" ? body.idempotency_key : "";
      if (!verificationId) return json(res, 400, { error: "verification_id required" }, true);
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) return json(res, 400, { error: "Idempotency-Key required" }, true);
      const result = ctx.startProviderSecretApply!({ specId, verificationId, sessionBinding: requestSessionBinding(req), idempotencyKey: key, execution: settingsRequestExecution(req) });
      if ("error" in result) return json(res, 422, { ok: false, error: "provider secret apply rejected" }, true);
      if ("busy" in result) return json(res, 409, { ok: false, result: "applying", job_id: result.busy?.id ?? null }, true);
      json(res, result.reused ? 200 : 202, { ok: true, result: result.job.result, job_id: result.job.id, reused: result.reused, stale_consumers: result.job.stale_consumers ?? [] }, true);
    }).catch(() => json(res, 400, { error: "bad request" }, true));
    return true;
  }

  const providerSecretStatusMatch = providerPath.match(/^\/api\/settings\/(?:provider-secrets|secrets)\/[^/]+\/apply\/([A-Za-z0-9_-]+)$/);
  if (method === "GET" && providerSecretStatusMatch) {
    if (!providerSecretsEnabled) { json(res, 404, { error: "not found" }, true); return true; }
    if (!ctx.getProviderSecretApply) { json(res, 501, { error: "provider secret registry unavailable" }, true); return true; }
    const job = ctx.getProviderSecretApply(providerSecretStatusMatch[1]!, requestSessionBinding(req));
    if (!job) { json(res, 404, { error: "job not found" }, true); return true; }
    json(res, 200, job, true);
    return true;
  }

  const secretVerifyMatch = path.match(/^\/api\/settings\/connections\/([^/]+)\/secret\/verify$/);
  if (method === "POST" && secretVerifyMatch) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "Secret operations are not permitted over a public link" }, true); return true; }   // M-3278: its admin may
    const verifyConnectionSecret = ctx.verifyConnectionSecret;
    if (!verifyConnectionSecret) { json(res, 501, { error: "connection secret verification unavailable" }); return true; }
    const connectionId = decodeURIComponent(secretVerifyMatch[1]!);
    readBody(req, 16 * 1024).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; }
      catch { return json(res, 400, { error: "invalid JSON" }); }
      const secret = typeof body.secret === "string" ? body.secret : "";
      const key = typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"] : typeof body.idempotency_key === "string" ? body.idempotency_key : "";
      if (!secret) return json(res, 400, { error: "secret required" }, true);
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) return json(res, 400, { error: "Idempotency-Key required" }, true);
      const result = await verifyConnectionSecret({
        connectionId,
        secret,
        sessionBinding: requestSessionBinding(req),
        idempotencyKey: key,
      });
      // The provider may have echoed request material in an SDK error. Keep
      // the HTTP contract deliberately generic; FleetManager logs only a
      // redacted diagnostic and the browser has no need for the raw reason.
      if (!result.ok) return json(res, 422, { ok: false, error: "secret verification failed" }, true);
      json(res, 200, {
        ok: true,
        result: "verified" satisfies SecretApplyResult,
        verification_id: result.verification_id,
        expires_at: result.expires_at,
        identity: result.identity,
      }, true);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  const secretApplyMatch = path.match(/^\/api\/settings\/connections\/([^/]+)\/secret\/apply$/);
  if (method === "POST" && secretApplyMatch) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "Secret operations are not permitted over a public link" }, true); return true; }   // M-3278: its admin may
    if (!ctx.startConnectionSecretApply) { json(res, 501, { error: "connection secret apply unavailable" }); return true; }
    const connectionId = decodeURIComponent(secretApplyMatch[1]!);
    readBody(req, 16 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; }
      catch { return json(res, 400, { error: "invalid JSON" }); }
      const verificationId = typeof body.verification_id === "string" ? body.verification_id : "";
      const key = typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"] : typeof body.idempotency_key === "string" ? body.idempotency_key : "";
      if (!verificationId) return json(res, 400, { error: "verification_id required" }, true);
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) return json(res, 400, { error: "Idempotency-Key required" }, true);
      const result = ctx.startConnectionSecretApply!({
        connectionId,
        verificationId,
        sessionBinding: requestSessionBinding(req),
        idempotencyKey: key, execution: settingsRequestExecution(req),
      });
      if ("error" in result) return json(res, 422, { ok: false, error: "secret apply rejected" }, true);
      if ("busy" in result) return json(res, 409, {
        ok: false,
        result: "applying" satisfies SecretApplyResult,
        job_id: result.busy?.id ?? null,
      }, true);
      json(res, result.reused ? 200 : 202, {
        ok: true,
        result: result.job.result,
        job_id: result.job.id,
        reused: result.reused,
      }, true);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  const secretApplyStatusMatch = path.match(/^\/api\/settings\/connections\/[^/]+\/secret\/apply\/([A-Za-z0-9_-]+)$/);
  if (method === "GET" && secretApplyStatusMatch) {
    if (!ctx.getConnectionSecretApply) { json(res, 501, { error: "connection secret apply unavailable" }); return true; }
    const job = ctx.getConnectionSecretApply(secretApplyStatusMatch[1]!, requestSessionBinding(req));
    if (!job) { json(res, 404, { error: "job not found" }, true); return true; }
    // Job errors are already provider-redacted by FleetManager. Never add raw
    // request data here, and never expose a secret-bearing provider response.
    json(res, 200, job, true);
    return true;
  }

  const bindingVerifyMatch = path.match(/^\/api\/settings\/connections\/([^/]+)\/binding\/verify$/);
  if (method === "POST" && bindingVerifyMatch) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "Secret operations are not permitted over a public link" }, true); return true; }   // M-3278: its admin may
    if (!ctx.verifyConnectionBinding) { json(res, 501, { error: "connection binding verification unavailable" }); return true; }
    const connectionId = decodeURIComponent(bindingVerifyMatch[1]!);
    readBody(req, 16 * 1024).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; }
      catch { return json(res, 400, { error: "invalid JSON" }); }
      // Provider IDs must arrive as strings. Accepting a JSON number here can
      // round a Discord snowflake before the verifier ever sees it.
      if (typeof body.group_id !== "string"
        || (body.general_channel_id !== undefined
          && body.general_channel_id !== null
          && typeof body.general_channel_id !== "string")) {
        return json(res, 400, { error: "binding IDs must be strings" }, true);
      }
      const key = typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"] : typeof body.idempotency_key === "string" ? body.idempotency_key : "";
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) return json(res, 400, { error: "Idempotency-Key required" }, true);
      const result = await ctx.verifyConnectionBinding!({
        connectionId,
        binding: { group_id: body.group_id, general_channel_id: body.general_channel_id },
        sessionBinding: requestSessionBinding(req),
        idempotencyKey: key,
      });
      if (!result.ok) return json(res, 422, { ok: false, error: "binding verification failed" }, true);
      json(res, 200, {
        ok: true, result: "verified" satisfies SecretApplyResult,
        verification_id: result.verification_id, expires_at: result.expires_at,
        binding: result.binding, probe: result.probe,
      }, true);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  const bindingApplyMatch = path.match(/^\/api\/settings\/connections\/([^/]+)\/binding\/apply$/);
  if (method === "POST" && bindingApplyMatch) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "Secret operations are not permitted over a public link" }, true); return true; }   // M-3278: its admin may
    if (!ctx.startConnectionBindingApply) { json(res, 501, { error: "connection binding apply unavailable" }); return true; }
    const connectionId = decodeURIComponent(bindingApplyMatch[1]!);
    readBody(req, 16 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; }
      catch { return json(res, 400, { error: "invalid JSON" }); }
      const verificationId = typeof body.verification_id === "string" ? body.verification_id : "";
      const key = typeof req.headers["idempotency-key"] === "string"
        ? req.headers["idempotency-key"] : typeof body.idempotency_key === "string" ? body.idempotency_key : "";
      if (!verificationId) return json(res, 400, { error: "verification_id required" }, true);
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) return json(res, 400, { error: "Idempotency-Key required" }, true);
      const result = ctx.startConnectionBindingApply!({
        connectionId, verificationId, sessionBinding: requestSessionBinding(req), idempotencyKey: key, execution: settingsRequestExecution(req),
      });
      if ("error" in result) return json(res, 422, { ok: false, error: "binding apply rejected" }, true);
      if ("busy" in result) return json(res, 409, { ok: false, result: "applying" satisfies SecretApplyResult, job_id: result.busy?.id ?? null }, true);
      json(res, result.reused ? 200 : 202, { ok: true, result: result.job.result, job_id: result.job.id, reused: result.reused }, true);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  const bindingApplyStatusMatch = path.match(/^\/api\/settings\/connections\/[^/]+\/binding\/apply\/([A-Za-z0-9_-]+)$/);
  if (method === "GET" && bindingApplyStatusMatch) {
    if (!ctx.getConnectionBindingApply) { json(res, 501, { error: "connection binding apply unavailable" }); return true; }
    const job = ctx.getConnectionBindingApply(bindingApplyStatusMatch[1]!, requestSessionBinding(req));
    if (!job) { json(res, 404, { error: "job not found" }, true); return true; }
    json(res, 200, job, true);
    return true;
  }

  // Remaining fleet Settings routes use in-memory configuration when they mutate.
  const cfg = ctx.fleetConfig;

  // This pure Settings surface remains available while membership is off; it imports no Hub runtime.
  if (path === "/api/settings/hub/membership" || path === "/api/settings/hub/pilot-trust" || path === "/api/settings/hub/room-history") {
    const pilot = path.endsWith("/pilot-trust");
    const roomHistory = path.endsWith("/room-history");
    const invalid = roomHistory ? "invalid_hub_room_history" : "invalid_hub_membership";
    const settings = (raw: unknown) => pilot ? hubPilotTrustSettings(raw, RUNNING_AGEND_VERSION) : roomHistory ? hubRoomHistorySettings(raw) : hubMembershipSettings(raw);
    // M-3278 (decision 7933bf90): the public link's admin session too (each method asks for an admin below).
    if (method === "GET") {
      if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
      // v2 reads pairing for the direct owner or the fixed link's admin with the settings role. Signing in from it there is a
      // verified admin's (#6243): `companySignInOnHost` says this browser isn't one yet.
      if (!pilot && !roomHistory && url.searchParams.has("v")) {
        if (url.searchParams.get("v") !== "2" || [...url.searchParams.keys()].length !== 1) { json(res, 400, { ok: false, error: invalid }); return true; }
        const link = gatewayRequestContext(req);
        const owner = link ? (link.named === true ? ctx.hubLinkCardSession?.(req) : null) : ctx.hubCompanySession?.(req);
        if (!owner?.current()) { json(res, 403, { ok: false, error: "admin_required" }); return true; }
        const read = ctx.hubMemberPairingView?.bind(ctx), raw = ctx.getRawFleetConfig(), configPath = ctx.configPath;
        if (!read) { json(res, 404, { ok: false, error: "unavailable" }); return true; }
        void (async () => {
          const pairing = await read();
          if (!owner.current() || !guestSettingsCaller(req, url, ctx) || ctx.fleetConfig !== cfg || ctx.configPath !== configPath || hubMembershipSettings(ctx.getRawFleetConfig()).enabled !== hubMembershipSettings(raw).enabled) {
            json(res, 409, { ok: false, error: "unavailable" }); return;
          }
          json(res, 200, { ok: true, connectionCardV1: true, ...hubMembershipSettings(raw), pairing, ...(link && ctx.verifiedLinkAdmin?.(req) !== true ? { companySignInOnHost: true } : {}) });
        })().catch(() => json(res, 503, { ok: false, error: "unavailable" }));
        return true;
      }
      try { json(res, 200, { ok: true, ...settings(ctx.getRawFleetConfig()) }); }
      catch { json(res, 409, { ok: false, error: invalid }); }
      return true;
    }
    if (method !== "PUT") { json(res, 405, { error: "method_not_allowed" }); return true; }
    const execution = settingsRequestExecution(req), configPath = ctx.configPath;
    // Enabling is confirmed; disabling uses the same gate's immediate narrowing continuation.
    let allowed = false; try { allowed = !!execution && settingsRequestLocalAdmin(req); } catch { /* stale */ }
    if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
    if (!cfg || !configPath) { json(res, 503, { ok: false, error: "unavailable" }); return true; }
    readBody(req, 1024).then(bytes => {
      try {
        execution.assert();
        if (!settingsRequestLocalAdmin(req) || ctx.fleetConfig !== cfg || ctx.configPath !== configPath) throw Error("unavailable");
        let input: { enabled: boolean };
        try { input = (roomHistory ? parseHubRoomHistory : parseHubMembership)(JSON.parse(bytes.toString("utf8"))); }
        catch { json(res, 400, { ok: false, error: invalid }); return; }
        settingsWrite(req, () => {
          if (!settingsRequestLocalAdmin(req) || ctx.fleetConfig !== cfg || ctx.configPath !== configPath) throw Error("unavailable");
          settings(ctx.getRawFleetConfig());
          ctx.saveFleetConfig([{ path: ["hub_member", pilot ? "pilot_trust" : roomHistory ? "room_history" : "enabled"], value: input.enabled }]);
        });
        json(res, 200, { ok: true, ...settings(ctx.getRawFleetConfig()) });
      } catch { json(res, 503, { ok: false, error: "unavailable" }); }
    }).catch(() => json(res, 400, { ok: false, error: invalid }));
    return true;
  }

  // ── Manual pause / wake ──
  const actionMatch = path.match(/^\/api\/settings\/instances\/([^/]+)\/(pause|wake)$/);
  if (method === "POST" && actionMatch) {
    const name = decodeURIComponent(actionMatch[1]);
    if (!name || !/^[^\\/\x00]+$/.test(name)) { json(res, 400, { error: "invalid instance name" }); return true; }
    if (!cfg?.instances[name] && !ctx.isClassicInstance?.(name)) { json(res, 404, { error: "instance not found" }); return true; }
    const action = actionMatch[2];
    let held = false;
    const operation = withSpawnHoldReply(async message => { held = true; json(res, 202, { ok: true, held: true, message, name }); },
      () => action === "pause"
        ? ctx.lifecycle.pause(name)
        : ctx.explicitWake ? ctx.explicitWake(name, 30_000, true) : ctx.lifecycle.wake(name, 30_000));
    operation.then(() => { if (!held) json(res, 200, { ok: true, name, status: action === "pause" ? "paused" : "running" }); })
      .catch(err => { if (!held) json(res, 409, { error: (err as Error).message }); else ctx.logger.error({ err, name }, "Held wake failed"); });
    return true;
  }

  // ── #1920 phase 3: Settings → Web sign-ins → Guests. The list (GET) and an account's sign-out (POST — it only takes
  // away, so it is not a confirmed change). Never over the public link. The switches and lists are fleet/web's PUT.
  if (path === "/api/settings/guests" && method === "GET") {
    // Fable on #4100 (F3): an admin's (or the CLI token's) on any listener — the overview names guests and their reach.
    if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
    if (!ctx.guestOverview) { json(res, 404, { error: "not available" }); return true; }
    res.setHeader("Cache-Control", "no-store");
    json(res, 200, ctx.guestOverview());
    return true;
  }
  // #2348: the picker's people (GET) and an admin's "Send sign-in code" (POST: a DM to an applied grant's account, once
  // a minute per account — a code is not a settings change: the grant it needs was already confirmed). Never over the
  // public link; the caller asked again after the body, as the sign-out below.
  if (path === "/api/settings/guests/people" && method === "GET") {
    if (!ctx.guestPeople) { json(res, 404, { error: "not available" }); return true; }
    if (!guestSettingsCaller(req, url, ctx)) { json(res, 401, { error: "not authorized" }); return true; }
    res.setHeader("Cache-Control", "no-store");
    json(res, 200, ctx.guestPeople());
    return true;
  }
  if (path === "/api/settings/guests/lookup-discord" && method === "POST") {
    if (!ctx.lookupDiscordGuest) { json(res, 404, { error: "not available" }); return true; }
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 401, { error: "not authorized" }); return true; }
    readBody(req, 4096).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" });
      let body: { adapterId?: unknown; query?: unknown };
      try { body = JSON.parse(buf.toString("utf-8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body?.adapterId !== "string" || !body.adapterId || typeof body?.query !== "string" || !body.query.trim()) {
        return json(res, 400, { ok: false, code: "invalid_query", error: "adapterId and query required" });
      }
      const out = await ctx.lookupDiscordGuest!({ adapterId: body.adapterId, query: body.query }, caller, () => guestSettingsCaller(req, url, ctx) === caller);
      res.setHeader("Cache-Control", "no-store");
      json(res, out.status, out.body);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }
  if (path === "/api/settings/guests/telegram-invite" && method === "POST") {
    if (!ctx.createGuestTelegramInvite) { json(res, 404, { error: "not available" }); return true; }
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 401, { error: "not authorized" }); return true; }
    readBody(req, 4096).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" });
      let body: { adapterId?: unknown; label?: unknown };
      try { body = JSON.parse(buf.toString("utf-8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body?.adapterId !== "string" || !body.adapterId || (body.label !== undefined && typeof body.label !== "string")) {
        return json(res, 400, { ok: false, code: "invalid_input", error: "adapterId required" });
      }
      const out = ctx.createGuestTelegramInvite!({ adapterId: body.adapterId, ...(body.label !== undefined ? { label: body.label } : {}) }, caller, () => guestSettingsCaller(req, url, ctx) === caller);
      res.setHeader("Cache-Control", "no-store");
      json(res, out.status, out.body);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }
  if (path === "/api/settings/guests/telegram-invite/cancel" && method === "POST") {
    if (!ctx.cancelGuestTelegramInvite) { json(res, 404, { error: "not available" }); return true; }
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 401, { error: "not authorized" }); return true; }
    readBody(req, 2048).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" });
      let body: { id?: unknown };
      try { body = JSON.parse(buf.toString("utf-8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body?.id !== "string" || !body.id.trim()) {
        return json(res, 400, { ok: false, code: "invalid_input", error: "id required" });
      }
      const out = ctx.cancelGuestTelegramInvite!(body.id.trim(), caller, () => guestSettingsCaller(req, url, ctx) === caller);
      res.setHeader("Cache-Control", "no-store");
      json(res, out.status, out.body);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }
  if (path === "/api/settings/guests/send-code" && method === "POST") {
    if (!ctx.sendGuestCodeByAdmin) { json(res, 404, { error: "not available" }); return true; }
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 401, { error: "not authorized" }); return true; }
    readBody(req, 4096).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" });
      let body: { adapterId?: unknown; userId?: unknown };
      try { body = JSON.parse(buf.toString("utf-8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body?.adapterId !== "string" || !body.adapterId || typeof body.userId !== "string" || !body.userId) return json(res, 400, { error: "adapterId and userId required" });
      // #2365 review: the initiating admin's session, asked again after every wait inside the issuance.
      const out = await ctx.sendGuestCodeByAdmin!({ adapterId: body.adapterId, userId: body.userId }, caller, () => guestSettingsCaller(req, url, ctx) === caller);
      json(res, out.status, out.body);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }
  if (path === "/api/settings/guests/revoke" && method === "POST") {
    if (!ctx.revokeGuestWebSessions) { json(res, 404, { error: "not available" }); return true; }
    // #2103 review: not a gated settings change (it only takes away), so no transaction fences it — the caller is
    // asked again after the body: the same admin session (or the header token) still current, else nothing happens.
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 401, { error: "not authorized" }); return true; }
    readBody(req, 4096).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" });
      let body: { adapterId?: unknown; userId?: unknown };
      try { body = JSON.parse(buf.toString("utf-8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body?.adapterId !== "string" || !body.adapterId || typeof body.userId !== "string" || !body.userId) return json(res, 400, { error: "adapterId and userId required" });
      const ended = ctx.revokeGuestWebSessions!({ adapterId: body.adapterId, userId: body.userId });
      json(res, 200, { ok: true, count: ended.count, durable: ended.durable });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── #1939 S2a: Settings → Web → Web authority. What is in force (GET) and "Revoke web authority" (POST — it only
  // takes away, so it is not a confirmed change; the caller is asked again after the body, as the guests' sign-out).
  // Over the public link the list is an admin's, and the revoke a verified one's on the fixed link. The switches and the lists are fleet/web's PUT.
  if (path === "/api/settings/web-authority" && method === "GET") {
    // Fable on #4100 (F3): an admin's on any listener — it lists the authorized sessions and LAN hosts.
    if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
    if (!ctx.webAuthorityOverview) { json(res, 404, { error: "not available" }); return true; }
    res.setHeader("Cache-Control", "no-store");
    json(res, 200, ctx.webAuthorityOverview(req));
    return true;
  }
  if (path === "/api/settings/web-authority/revoke" && method === "POST") {
    if (!ctx.revokeWebAuthority) { json(res, 404, { error: "not available" }); return true; }
    // AGEND-138: only the verified owner (webAuthorityRevoker: this fleet's owner, or a chat fleet's web-verified admin) may
    // revoke — any other admin sign-in, a guest, a read-only session: 403 `owner_required`, whatever the page showed. The
    // owner's own session stays verified; everyone else's authorization ends. The CLI's header token (the host's own
    // credential, no session to keep) revokes everything, as it always could.
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 401, { error: "not authorized" }); return true; }
    const owner = caller === "header-token" ? null : ctx.webAuthorityRevoker?.(req) ?? null;
    if (caller !== "header-token" && !owner) { json(res, 403, { error: "owner_required" }); return true; }
    readBody(req, 1024).then(() => {
      if (!permitWebContinuation(req, res, ctx)) return;
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" });
      if (owner && !owner.current()) return json(res, 403, { error: "owner_required" });          // asked again, the body is in
      const r = owner ? owner.revoke() : ctx.revokeWebAuthority!();
      json(res, 200, { ok: true, epoch: r.epoch, durable: r.durable, kept: "kept" in r ? r.kept : false });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // S3c (S-55): the member's exposures — an admin only (M-3278: over the public link too). GET the list; POST publish or
  // revise (only as a confirmed Settings replay: the confirmation layer intercepts the first request); POST
  // .../<id>/withdraw at once (narrowing needs no confirmation), ok once the restrictive state is saved.
  if ((path === "/api/hub/member/contact-limit-notice" || path === "/api/hub/member/sharing-policy-notice") && method === "POST") {
    if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }   // M-3278: over the link too
    const api = ctx.hubMemberExposures?.();
    const acknowledge = path.endsWith("/sharing-policy-notice") ? api?.acknowledgeSharingPolicyNotice : api?.acknowledgeContactLimitNotice;
    if (!acknowledge) { json(res, 404, { error: "unavailable" }); return true; }
    try { acknowledge.call(api); json(res, 200, { ok: true }); }
    catch { json(res, 409, { error: "unsaved" }); }
    return true;
  }
  const hubExposures = path === "/api/hub/member/exposures" ? "list" : /^\/api\/hub\/member\/exposures\/[0-9a-f-]{36}\/withdraw$/.test(path) ? "withdraw" : null;
  if (hubExposures) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "hub_member_not_over_public_link" }); return true; }   // M-3278: its admin may
    const api = ctx.hubMemberExposures?.() ?? null;
    if (!api) { json(res, 404, { error: "unavailable" }); return true; }
    const refused = (err: unknown) => { const code = (err as { code?: string }).code; json(res, 409, { ok: false, error: typeof code === "string" ? code : "unsaved" }); };
    if (hubExposures === "list" && method === "GET") { if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; } try { json(res, 200, { ok: true, exposures: api.list() }); } catch (err) { refused(err); } return true; }
    if (hubExposures === "list" && method === "POST") {
      const execution = settingsRequestExecution(req);
      let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
      if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
      readBody(req, 8192).then((bytes) => {
        execution.assert();
        if ((ctx.hubMemberExposures?.() ?? null) !== api) { json(res, 409, { ok: false, error: "unavailable" }); return; }
        try { json(res, 200, { ok: true, view: api.publish(JSON.parse(bytes.toString("utf8"))) }); } catch (err) { refused(err); }
      }).catch(() => json(res, 400, { ok: false, error: "unsaved" }));
      return true;
    }
    if (hubExposures === "withdraw" && method === "POST") {
      const caller = guestSettingsCaller(req, url, ctx);
      if (!caller) { json(res, 403, { error: "admin_required" }); return true; }
      const id = path.split("/")[5]!;
      readBody(req, 4096).then(async (bytes) => {
        // #3115 r1 P3: the same live caller (a rotated token or revoked session is no one) and the same composed member
        // at the effect, after the body's wait.
        if (guestSettingsCaller(req, url, ctx) !== caller) { json(res, 401, { error: "no longer authorized" }); return; }
        if ((ctx.hubMemberExposures?.() ?? null) !== api) { json(res, 409, { ok: false, error: "unavailable" }); return; }
        const body = JSON.parse(bytes.toString("utf8") || "{}") as { expectedRevision?: unknown };
        if (!Number.isSafeInteger(body.expectedRevision)) { json(res, 400, { ok: false, error: "conflict" }); return; }
        try { json(res, 200, { ok: true, ...(await api.withdraw(id, body.expectedRevision as number)) }); } catch (err) { refused(err); }
      }).catch(() => json(res, 400, { ok: false, error: "unsaved" }));
      return true;
    }
    json(res, 405, { error: "method_not_allowed" }); return true;
  }

  if (path === "/api/hub/member/agents" || path.startsWith("/api/hub/member/agents/")) return hubMemberOwnerRoute(req, res, url, ctx, method, path);

  // #3423: an original private cookie session owns each company-join operation. No header token or Hub identity is Fleet authority.
  // #6243: over the fixed public link that session is a verified admin's; reading the saved connection and removing it are any of its admins'.
  const companyRoute = path.match(/^\/api\/hub\/member\/company-join(?:\/(start|resume|cancel|bridge|repair-trust|probe|reconnect|remove))?$/);
  if (companyRoute) {
    const route = companyRoute[1] ?? "read";
    const refuse = (status: number, error: string) => { logJoinRoute(ctx, route, status, error); json(res, status, { error }); return true; };
    if (linkNonAdmin(req, url, ctx)) return refuse(403, "hub_member_not_over_public_link");   // M-3278: its admin may
    if (!ctx.hubCompanyJoin || !ctx.hubCompanySession) return refuse(404, "unavailable");
    const step = companyRoute[1], execution = settingsRequestExecution(req);
    const authority = settingsRequestJoinAuthority(req);
    const confirmed = step === "start" || step === "resume" || step === "repair-trust" || step === "reconnect" || step === "remove";
    const session = confirmed ? authority?.session : ctx.hubCompanySession(req);
    if (!step && method === "GET" && !url.searchParams.has("operationId") && !session?.current()) {
      const reader = ctx.hubLinkCardSession?.(req);
      if (reader?.current()) {
        void ctx.hubCompanyJoin().then(api => reader.current() ? json(res, 200, { ok: true, bound: api.bound(), operation: null, display: api.display() }) : refuse(403, "private_session_required"))
          .catch(() => refuse(409, "unavailable"));
        return true;
      }
    }
    if (!session?.current()) return refuse(403, gatewayRequestContext(req) ? "verified_admin_required" : "private_session_required");
    if (confirmed && (!isSettingsReplay(req) || !execution || !authority?.confirmedCurrent())) return refuse(403, "admin_confirmation_required");
    if ((!step || step === "bridge") ? method !== "GET" : method !== "POST") return refuse(405, "method_not_allowed");
    void (async () => {
      try {
        execution?.assert();
        const api = await ctx.hubCompanyJoin!();
        if (!session.current()) throw new HubProtocolError("revoked");
        if (step === "bridge") {
          const bridge = api.bridge(validated(uuid, url.searchParams.get("operationId")), session), nonce = randomBytes(18).toString("base64");
          const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
          // strict-origin preserves the mandatory browser Origin proof; no tokens or credentials are in the URL/referrer.
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "strict-origin",
            "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; form-action ${new URL(bridge.action).origin}; base-uri 'none'; frame-ancestors 'none'` });
          res.end(`<!doctype html><html><meta charset="utf-8"><title>AgEnD Hub</title><body><form method="post" action="${escape(bridge.action)}"><input type="hidden" name="requestId" value="${escape(bridge.requestId)}"><input type="hidden" name="state" value="${escape(bridge.state)}"></form><script nonce="${nonce}">document.forms[0].submit()</script></body></html>`); return;
        }
        if (!step) {
          const id = url.searchParams.get("operationId");
          json(res, 200, { ok: true, bound: api.bound(), operation: id ? await api.status(validated(uuid, id), session) : api.current(session), display: api.display() }); return;
        }
        const body = JSON.parse((await readBody(req, 16 * 1024)).toString("utf8"));
        execution?.assert(); if (!session.current()) throw new HubProtocolError("revoked");
        if (step === "probe") {
          // M-2921: read only (the Hub's public metadata; no pin, journal, handoff or push) — the same private session as
          // Start (hubCompanySession: an admin cookie session on this computer's own surface, its POST Origin checked);
          // a header token, a guest and the public link hold none (refused above). Not a Settings replay: no local-admin
          // continuation exists here (that is a confirmed write's), so none is asked.
          if (!session.fleetOrigin || !body || typeof body !== "object" || Object.keys(body).length !== 1 || typeof body.address !== "string") throw new HubProtocolError("invalid");
          json(res, 200, await api.probe({ address: body.address, fleetOrigin: session.fleetOrigin }, session)); return;
        }
        if (step === "repair-trust") {
          if (!authority || !settingsRequestLocalAdmin(req) || !body || Object.keys(body).length !== 1 || typeof body.address !== "string") throw new HubProtocolError("invalid");
          await api.repairTrust(body.address, authority); json(res, 200, { ok: true });
        } else if (step === "reconnect" || step === "remove") {
          // M-2921 (spec 1.3, O1): one confirmed press of the connected card — reconnect (its consent covers the disconnect)
          // or 「移除這個連接」 — for exactly the pairing the card showed.
          const pairing = ctx.hubMemberPairing?.() ?? null;
          if (!pairing || !authority || !settingsRequestLocalAdmin(req) || !body || typeof body !== "object") throw new HubProtocolError("invalid");
          if (step === "reconnect") {
            if (!session.fleetOrigin || Object.keys(body).some(k => !["hubId", "binding", "address", "handoffId"].includes(k))) throw new HubProtocolError("invalid");
            json(res, 200, { ok: true, operation: await api.reconnect({ hubId: body.hubId, binding: body.binding, address: body.address, fleetOrigin: session.fleetOrigin,
              ...(body.handoffId !== undefined ? { handoffId: body.handoffId } : {}) }, authority, pairing) });
          } else {
            if (Object.keys(body).some(k => !["hubId", "binding", "address"].includes(k))) throw new HubProtocolError("invalid");
            const removed = await api.remove({ hubId: body.hubId, binding: body.binding, address: body.address }, authority, pairing);
            ctx.invalidateHubCompanyJoin?.();
            json(res, 200, { ok: true, ...removed, pairing: pairing.view() });
          }
        } else if (step === "start") {
          if (!session.fleetOrigin || !authority || !settingsRequestLocalAdmin(req) || Object.keys(body).some(k => !["address", "label", "handoffId", "code", "trust"].includes(k))) throw new HubProtocolError("invalid");
          json(res, 200, { ok: true, operation: await api.start({ address: body.address, label: body.label, fleetOrigin: session.fleetOrigin, handoffId: body.handoffId, ...(body.code !== undefined ? { code: body.code } : {}), ...(body.trust !== undefined ? { trust: body.trust } : {}) }, authority) });
        } else {
          if (!body || Object.keys(body).length !== 1) throw new HubProtocolError("invalid");
          const id = validated(uuid, body.operationId);
          json(res, 200, { ok: true, operation: step === "resume" ? await api.resume(id, authority!) : await api.cancel(id, session) });
        }
      } catch (error) {
        // S-362: the Hub's own refusal (incompatible, not-found…) keeps its word instead of becoming "unavailable".
        const code = error instanceof CompanyBrowserHostnameConflict ? "separate-hostnames" : error instanceof CompanyIdentityChanged ? "identity-changed"
          : remoteJoinCode(error) ?? (error instanceof HubProtocolError ? error.code : "unavailable");
        const status = code === "denied" || code === "revoked" ? 403 : code === "invalid" ? 400 : 409;
        logJoinRoute(ctx, route, status, code);
        json(res, status, { ok: false, error: code });
      }
    })();
    return true;
  }

  // S3c PR B: the member's pairing — GET the projection; POST connect / confirm / disconnect only as a confirmed
  // local-admin Settings replay (its continuation is the S1 call); POST cancel at once (local only). Never over the
  // public link; no member composed: 404 "unavailable".
  const reviewPairingNotice = path.match(/^\/api\/hub\/member\/pairing\/notices\/([0-9a-f-]{36})\/review$/);
  if (reviewPairingNotice && method === "POST") {
    const caller = guestSettingsCaller(req, url, ctx), api = ctx.hubMemberPairing?.();
    if (!caller) { json(res, 403, { error: "admin_required" }); return true; }
    if (!api?.noticeReviewAvailable?.()) { json(res, 404, { error: "unavailable" }); return true; }
    const current = () => guestSettingsCaller(req, url, ctx) === caller && ctx.hubMemberPairing?.() === api;
    readBody(req, 4096).then(bytes => {
      const { binding, hubId } = JSON.parse(bytes.toString("utf8"));
      api.reviewNotice({ id: reviewPairingNotice[1]!, binding, hubId }, current);
      json(res, 200, { ok: true });
    }).catch(() => json(res, 409, { ok: false, error: "unsaved" }));
    return true;
  }
  const pairingRoute = path.match(/^\/api\/hub\/member\/pairing(?:\/(connect|confirm|disconnect|cancel))?$/);
  if (pairingRoute) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "hub_member_not_over_public_link" }); return true; }   // M-3278: its admin may
    const api = ctx.hubMemberPairing?.() ?? null;
    if (!api) { json(res, 404, { error: "unavailable" }); return true; }
    const step = pairingRoute[1];
    if (!step && method === "GET") {
      if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
      // Keep v=2 on the wire for an older host; only a current code-aware renderer asks for the additive v3 notice DTO.
      const version = url.searchParams.get("v") === "3" || url.searchParams.get("v") === "2" && url.searchParams.get("notices") === "3" ? 3 : url.searchParams.get("v") === "2" ? 2 : 1;
      const notices = (api.notices?.() ?? []).filter(n => n.source === "group" || n.source === "manual" && version >= 2 || n.source === "code" && version >= 3);
      json(res, 200, { ok: true, pairing: api.view(), notices, ...(api.noticeReviewAvailable?.() ? { noticeReview: true } : {}) }); return true;
    }
    if (step === "cancel" && method === "POST") { if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; } ctx.invalidateHubCompanyJoin?.(); json(res, 200, { ok: true, pairing: api.cancel() }); return true; }
    if (step && method === "POST") {
      const execution = settingsRequestExecution(req);
      let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
      if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
      const current = () => { try { execution.assert(); return settingsRequestLocalAdminCurrent(req); } catch { return false; } };
      readBody(req, 4096).then(async (bytes) => {
        execution.assert();
        if ((ctx.hubMemberPairing?.() ?? null) !== api) { json(res, 409, { ok: false, error: "unavailable" }); return; }
        const body = JSON.parse(bytes.toString("utf8") || "{}") as Record<string, unknown>;
        if (step === "connect" || step === "disconnect") ctx.invalidateHubCompanyJoin?.();
        const r = step === "connect" ? await api.connect({ address: body.address, code: body.code }, current)
          : step === "confirm" ? await api.confirmFingerprint(body.digest, current) : await api.disconnect({ hubId: body.hubId, binding: body.binding }, current);   // #3675 r2: asked again after member.leave's wait
        json(res, r.ok ? 200 : 409, r);
      }).catch(() => json(res, 400, { ok: false, error: "unsaved" }));
      return true;
    }
    json(res, 405, { error: "method_not_allowed" }); return true;
  }

  if (path === "/api/settings/host-clock" || path === HOST_CLOCK_SYNC_PATH) { handleHostClock(req, res, url, ctx); return true; }

  if (path === LOCAL_PANE_ROOT_PATH && (method === "GET" || method === "POST")) {
    if (gatewayRequestContext(req) && ctx.verifiedLinkAdmin?.(req) !== true) { json(res, 403, { error: "verified_admin_required" }); return true; }
    if (method === "GET") { json(res, 200, { state: ctx.localPaneRootStatus?.() ?? null }); return true; }
    const execution = settingsRequestExecution(req);
    let allowed = false;
    try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
    if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
    if (!ctx.selectLocalPaneRoot) { json(res, 503, { error: "local_pane_selection_unconfirmed" }); return true; }
    void ctx.selectLocalPaneRoot(() => settingsRequestLocalAdminCurrent(req), execution).then(result => {
      json(res, 200, { ok: true, local_pane_root: result.state });
    }).catch(error => {
      const reason = error instanceof Error ? error.message : "";
      const known = ["local_pane_busy_start", "local_pane_workspace_overlap", "local_pane_workspace_unconfirmed", "local_pane_legacy_busy", "local_pane_legacy_exit_unconfirmed", "local_pane_layout_transition_unconfirmed"];
      ctx.logger.warn({ err: error }, "Local Windows pane location change held");
      json(res, 409, { error: known.includes(reason) ? reason : "local_pane_selection_unconfirmed" });
    });
    return true;
  }

  if (path === "/api/settings/general-location" && (method === "GET" || method === "POST")) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "runtime_settings_not_over_public_link" }); return true; }   // M-3278: its admin may
    if (!ctx.generalLocations || !ctx.switchGeneralLocation) { json(res, 404, { error: "not available" }); return true; }
    if (method === "GET") { try { json(res, 200, ctx.generalLocations()); } catch (err) { json(res, 409, { error: (err as Error).message }); } return true; }
    const execution = settingsRequestExecution(req);
    let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
    if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
    readBody(req, 8192).then(async bytes => {
      execution.assert();
      const result = await ctx.switchGeneralLocation!(JSON.parse(bytes.toString("utf8")), () => settingsRequestLocalAdminCurrent(req), execution);
      // A committed settings execution no longer authorizes writes; the scoped operation already checked its start.
      json(res, 200, { ok: true, ...result });
    }).catch(err => { ctx.logger.warn({ err }, "settings: General location change held"); json(res, 409, { error: (err as Error).message }); });
    return true;
  }

  if (["/api/settings/hub/browser-certificate", "/api/settings/hub/browser-certificate/prepare", "/api/settings/hub/browser-certificate/apply"].includes(path)) {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "hub_settings_not_over_public_link" }); return true; }   // M-3278: its admin may
    const control = ctx.hubBrowserCertificate?.() ?? null;
    if (!control) { json(res, 404, { error: "unavailable" }); return true; }
    const refused = (err: unknown) => {
      const code = err instanceof Error && ["invalid_browser_certificate", "conflict", "unavailable", "browser_certificate_busy"].includes(err.message) ? err.message : "unsaved";
      json(res, code === "invalid_browser_certificate" ? 400 : code === "conflict" ? 409 : 503, { ok: false, error: code });
    };
    if (path.endsWith("/apply") && method === "POST") {
      const execution = settingsRequestExecution(req);
      let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
      if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
      readBody(req, 4096).then(bytes => {
        try {
          execution.assert();
          if (ctx.hubBrowserCertificate?.() !== control) throw Error("unavailable");
          const certificate = settingsWrite(req, () => control.apply(JSON.parse(bytes.toString("utf8")), requestSessionBinding(req),
            () => settingsRequestLocalAdmin(req) && ctx.hubBrowserCertificate?.() === control));
          json(res, 200, { ok: true, certificate });
        } catch (err) { refused(err); }
      }).catch(refused);
      return true;
    }
    const caller = guestSettingsCaller(req, url, ctx);
    if (!caller) { json(res, 403, { error: "admin_required" }); return true; }
    if (path.endsWith("/prepare") && method === "POST") {
      const binding = requestSessionBinding(req);
      const current = () => !req.aborted && !res.destroyed && ctx.hubBrowserCertificate?.() === control
        && guestSettingsCaller(req, url, ctx) === caller && requestSessionBinding(req) === binding;
      readBody(req, 16 * 1024).then(async bytes => {
        if (!current()) throw Error("unavailable");
        const proposal = await control.prepare(JSON.parse(bytes.toString("utf8")), binding, current);
        if (!current()) throw Error("unavailable");
        json(res, 200, { ok: true, proposal });
      }).catch(refused);
      return true;
    }
    if (path === "/api/settings/hub/browser-certificate" && method === "GET") {
      try { json(res, 200, { ok: true, certificate: control.read() }); } catch (err) { refused(err); }
      return true;
    }
    json(res, 405, { error: "method_not_allowed" }); return true;
  }

  if(handleHubWebInitHttp(req,res,url,ctx))return true;
  if(handleHubWebAddressHttp(req,res,url,ctx))return true;
  if(handleHubWebAliasesHttp(req,res,url,ctx))return true;   // M-4300
  if(handleHubMemberAddressHttp(req,res,url,ctx))return true;
  if (handleHubDirectoryHostNoticeHttp(req, res, url, ctx)) return true;
  if (handleHubDirectoryHostSettingsHttp(req, res, url, ctx)) return true;

  // M-2682 (leader, cid-hubname-ui): "Run this Hub" — hub.enabled, not sealed: the ordinary save; the runtime mounts or stops the
  // Hub on it. Host owner only, confirmed like retention (and the page asks once before stopping it); M-3278: over the public link too.
  if (path === "/api/settings/hub/run") {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "hub_settings_not_over_public_link" }); return true; }   // M-3278: its admin may
    if (method === "GET") {
      if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
      json(res, 200, { ok: true, ...hubRunView(ctx.getRawFleetConfig()) }); return true;
    }
    if (method === "PUT") {
      const execution = settingsRequestExecution(req);
      let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
      if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
      readBody(req, 256).then(bytes => {
        let body: unknown; try { body = JSON.parse(bytes.toString("utf8")); } catch { return json(res, 400, { ok: false, error: "invalid" }); }
        const plan = hubRunPatch(ctx.getRawFleetConfig(), body, { busy: () => ctx.hubSettingsBusy?.() === true });
        if ("refused" in plan) return json(res, plan.refused === "not_initialized" ? 404 : plan.refused === "busy" ? 409 : 400, { ok: false, error: plan.refused });
        try {
          execution.assert();
          if (!settingsRequestLocalAdmin(req)) throw Error("unavailable");
          settingsWrite(req, () => ctx.saveFleetConfig([plan.patch]));
        } catch (err) {
          ctx.logger.warn({ err }, "settings: Hub run switch save refused");
          return json(res, 503, { ok: false, error: "unsaved" });
        }
        json(res, 200, { ok: true, ...hubRunView(ctx.getRawFleetConfig()) });
      }).catch(() => json(res, 400, { ok: false, error: "invalid" }));
      return true;
    }
    json(res, 405, { error: "method_not_allowed" }); return true;
  }

  // M-2682: "HTML previews on this Hub" — hub.web.preview_port, outside the sealed digest: the ordinary save (no reseal), checked
  // against the Hub's own rule, this fleet's ports and a free bind. Host owner only, confirmed like retention; M-3278: over the public link too.
  if (path === "/api/settings/hub/preview") {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "hub_settings_not_over_public_link" }); return true; }   // M-3278: its admin may
    if (method === "GET") {
      if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
      json(res, 200, { ok: true, ...hubPreviewSettingsView(ctx.getRawFleetConfig()) }); return true;
    }
    if (method === "PUT") {
      const execution = settingsRequestExecution(req);
      let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
      if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
      readBody(req, 1024).then(async bytes => {
        let body: unknown; try { body = JSON.parse(bytes.toString("utf8")); } catch { return json(res, 400, { ok: false, error: "invalid_port" }); }
        const plan = await hubPreviewPatch(ctx.getRawFleetConfig(), body, { busy: () => ctx.hubSettingsBusy?.() === true });
        if ("refused" in plan) {
          return json(res, plan.refused === "not_hosted" ? 404 : plan.refused === "busy" || plan.refused === "port_in_use" || plan.refused === "port_conflict" ? 409 : 400, { ok: false, error: plan.refused });
        }
        try {
          execution.assert();
          if (!settingsRequestLocalAdmin(req) || ctx.hubSettingsBusy?.() === true) throw Error("unavailable");
          settingsWrite(req, () => ctx.saveFleetConfig([plan.patch]));
        } catch (err) {
          ctx.logger.warn({ err }, "settings: Hub preview save refused");
          return json(res, 503, { ok: false, error: "unsaved" });
        }
        json(res, 200, { ok: true, ...hubPreviewSettingsView(ctx.getRawFleetConfig()) });
      }).catch(() => json(res, 400, { ok: false, error: "invalid_port" }));
      return true;
    }
    json(res, 405, { error: "method_not_allowed" }); return true;
  }

  // M-5866: whether the Hub's audit record keeps full IP addresses. Only the Hub host's owner turns it, never Hub Administration.
  if (path === "/api/settings/hub/audit-addresses") {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "hub_settings_not_over_public_link" }); return true; }
    const control = ctx.hubAuditAddresses?.() ?? null;
    const refused = (err: unknown) => {
      const code = err instanceof Error && ["invalid", "conflict", "unavailable"].includes(err.message) ? err.message : "unsaved";
      json(res, code === "invalid" ? 400 : code === "conflict" ? 409 : 503, { ok: false, error: code });
    };
    if (method === "GET") {
      if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
      // No recorder: nothing to turn on, which is no error.
      try { json(res, 200, { ok: true, addresses: control?.read() ?? null }); } catch (err) { refused(err); }
      return true;
    }
    if (method === "PUT") {
      const execution = settingsRequestExecution(req);
      let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
      if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
      readBody(req, 256).then(async bytes => {
        let ask; try { ask = parseAuditAddresses(JSON.parse(bytes.toString("utf8"))); } catch { throw Error("invalid"); }
        if (!control) throw Error("unavailable");
        const by = settingsRequestRequester(req);
        const addresses = await control.turn(ask.on, ask.revision, by?.overLink ? { who: by.label } : null, change => settingsWrite(req, () => {
          if (!settingsRequestLocalAdmin(req) || ctx.hubAuditAddresses?.() !== control) throw Error("unavailable");
          change();
        }));
        json(res, 200, { ok: true, addresses });
      }).catch(refused);
      return true;
    }
    json(res, 405, { error: "method_not_allowed" }); return true;
  }

  if (path === "/api/settings/hub/retention") {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "hub_settings_not_over_public_link" }); return true; }   // M-3278: its admin may
    const control = ctx.hubRetention?.() ?? null;
    if (!control) { json(res, 404, { error: "unavailable" }); return true; }
    const refused = (err: unknown) => {
      const code = err instanceof Error && ["invalid_retention", "conflict", "unavailable", "retention_unavailable"].includes(err.message) ? err.message : "unsaved";
      json(res, code === "invalid_retention" ? 400 : code === "conflict" ? 409 : 503, { ok: false, error: code });
    };
    if (method === "GET") {
      if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
      try { json(res, 200, { ok: true, policy: control.read() }); } catch (err) { refused(err); }
      return true;
    }
    if (method === "PUT") {
      const execution = settingsRequestExecution(req);
      let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
      if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
      readBody(req, 4096).then(bytes => {
        try {
          execution.assert();
          if (ctx.hubRetention?.() !== control) throw Error("unavailable");
          const policy = settingsWrite(req, () => control.update(JSON.parse(bytes.toString("utf8")),
            () => settingsRequestLocalAdmin(req) && ctx.hubRetention?.() === control));
          json(res, 200, { ok: true, policy });
        } catch (err) { refused(err); }
      }).catch(refused);
      return true;
    }
    json(res, 405, { error: "method_not_allowed" }); return true;
  }

  if(path==='/api/settings/fleet/host-alerts'&&(method==='GET'||method==='PUT')){
    const auth=()=>evaluateWebRequest(req as any,url,ctx.webToken??null,ctx.webSessions,{touch:false});
    // Confirmed replays deliberately contain no session cookie. The server-owned
    // execution retains the current original admin and confirmer/baseline fences.
    const execution=method==='PUT'?settingsRequestExecution(req):undefined;
    const who=execution?null:auth();
    const allowed=()=>{
      if(execution){try{return settingsRequestLocalAdmin(req);}catch{return false;}}
      const current=auth();return who?.kind==='allow'&&who.via==='session'&&current.kind==='allow'&&current.via==='session'&&current.session.tier==='admin'&&current.session.idHash===who.session.idHash;
    };
    if(!allowed()){json(res,403,{error:'admin_session_required'});return true;}
    if(method==='GET'){json(res,200,ctx.hostAlertSettings?.()??null);return true;}
    void readBody(req,32*1024).then(buf=>{
      if(!permitWebContinuation(req,res,ctx))return;
      if(!allowed())return json(res,403,{error:'admin_session_required'});
      let next;try{next=parseHostAlertSettings(JSON.parse(buf.toString('utf8')));}catch{return json(res,400,{error:'invalid_alert_settings'});}
      if(!ctx.saveHostAlertSettings)return json(res,503,{error:'host_alert_unavailable'});
      try{let result;settingsWrite(req,()=>{result=ctx.saveHostAlertSettings!(next);});json(res,200,{ok:true,alerts:result});}
      catch{return json(res,400,{error:'invalid_alert_settings'});}
    }).catch(()=>{if(!res.headersSent)json(res,400,{error:'invalid_alert_settings'});});return true;
  }

  // M-3454: settings are inert until the collector slice is connected. False
  // values are always written, including the untouched companion preference.
  if (method === "PUT" && path === "/api/settings/fleet/monitoring") {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    void readBody(req, 4096).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: unknown;
      try { body = JSON.parse(buf.toString("utf8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      const parsed = parseMonitoringSettings(body);
      if ("error" in parsed) return json(res, 400, { error: parsed.error });
      if (parsed.suggestion && !ctx.hostMonitoringSuggested?.()) return json(res, 409, {error:'suggestion_unavailable'});
      if (parsed.suggestion === 'dismiss') {
        try { settingsWrite(req, () => ctx.dismissHostMonitoringSuggestion!()); }
        catch { return json(res, 500, {error:'monitoring_save_failed'}); }
        return json(res, 200, {ok:true});
      }
      const monitoring = { ...monitoringConfig(cfg.monitoring), ...parsed.patch };
      if (monitoring.enabled && ctx.hostMonitoringAvailable?.() !== true) return json(res, 409, { error: "monitoring_unavailable" });
      const before = validateFleet(cfg), after = validateFleet({ ...cfg, monitoring });
      if (rejectIfWorse(res, before, after)) return;
      const previous = { value: cfg.monitoring, had: Object.hasOwn(cfg, "monitoring") };
      try {
        settingsWrite(req, () => {
          if(ctx.saveHostMonitoringSettings)ctx.saveHostMonitoringSettings(parsed.patch);
          else {
            if(Object.hasOwn(parsed.patch,'wsl_drive'))throw Error('monitoring_sidecar_unavailable');
            cfg.monitoring = monitoringConfig(monitoring);
            ctx.saveFleetConfig(Object.entries(cfg.monitoring).map(([key,value])=>({path:['monitoring',key],value})));
          }
        });
      } catch (error) {
        if (previous.had) cfg.monitoring = previous.value; else delete cfg.monitoring;
        ctx.logger.warn({ error }, "settings: monitoring save refused");
        return json(res, 500, { error: "monitoring_save_failed" });
      }
      json(res, 200, { ok: true, monitoring:ctx.hostMonitoringSettings?.()??monitoringConfig(monitoring) });
    }).catch(() => { if (!res.headersSent) json(res, 400, { error: "bad request" }); });
    return true;
  }

  // ── M-3770 1.4 (design #4480 §6): Settings → Version and update's controls — `updates.*` in fleet.yaml: when not to
  // update (pause windows), the pin and the longest wait for idle (Advanced), and the mode (Phase 1 acts only on "ask").
  // A partial patch: only the keys sent change; `pin: null` removes the pin. Validated as fleet.yaml is (applyUpdatesPatch).
  // #4487 review P1: a held settings change (isSettingsMutation; settings-effect.ts). What lets an update go ahead sooner is
  // confirmed and what only holds updates back applies at once (updatesLoosened); either way it reaches here only through the
  // settings transaction, as a current admin session's (local or the public link's), checked again after the body is read
  // and inside the write.
  if (method === "PUT" && path === "/api/settings/fleet/updates") {
    const execution = settingsRequestExecution(req), configPath = ctx.configPath;
    let allowed = false; try { allowed = !!execution && settingsRequestLocalAdmin(req); } catch { /* stale */ }
    if (!allowed || !execution) { json(res, 403, { error: "admin_required" }); return true; }
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    const stillAdmin = (): boolean => { try { execution.assert(); return settingsRequestLocalAdmin(req) && ctx.fleetConfig === cfg && ctx.configPath === configPath; } catch { return false; } };
    void readBody(req, 4096).then(buf => {
      if (!stillAdmin()) return json(res, 403, { error: "admin_required" });
      let body: unknown;
      try { body = JSON.parse(buf.toString("utf8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      const current = (cfg as { updates?: Record<string, unknown> }).updates;
      const applied = applyUpdatesPatch(current, body);
      if (!applied.ok) return json(res, 400, { error: applied.error, ...(applied.problems ? { problems: applied.problems } : {}) });
      const { next, keys, patch } = applied;
      const before = validateFleet(cfg), after = validateFleet({ ...cfg, updates: next } as typeof cfg);
      if (rejectIfWorse(res, before, after)) return;
      const previous = { value: current, had: Object.hasOwn(cfg, "updates") };
      try {
        settingsWrite(req, () => {
          if (!stillAdmin()) throw new Error("admin_required");
          (cfg as { updates?: unknown }).updates = next;
          ctx.saveFleetConfig(keys.map((key): RawConfigPatch => (key === "pin" && patch.pin === null ? { path: ["updates", "pin"], remove: true } : { path: ["updates", key], value: next[key] })));
        });
      } catch (error) {
        if (previous.had) (cfg as { updates?: unknown }).updates = previous.value; else delete (cfg as { updates?: unknown }).updates;
        if (error instanceof Error && error.message === "admin_required") return json(res, 403, { error: "admin_required" });
        ctx.logger.warn({ error }, "settings: updates save refused");
        return json(res, 500, { error: "updates_save_failed" });
      }
      // A pin change or an idempotent save cannot rearm a failed update.
      if (patch.compatibility === true && current?.compatibility !== true) {
        try { ctx.compatibilityReenabled?.(); }
        catch (error) {
          ctx.logger.warn({ error }, "Compatibility update recovery failed");
          return json(res, 500, { error: "updates_save_failed" });
        }
      }
      json(res, 200, { ok: true, updates: resolveUpdates(updatesFromRaw(next)) });
    }).catch(() => { if (!res.headersSent) json(res, 400, { error: "bad request" }); });
    return true;
  }

  // ── M-2255: Settings → Runtime's switches — "Use the AgEnD computer's Windows CLIs" (runtimes.windows_cli) and "Allow other
  // Windows computers to pair" (runtimes.remote_runtime). Off by default; the environment overrides them (said here).
  // M-3278: over the public link too, for its admin session. Switching one on is confirmed by a General admin (settings-change.ts); off applies at once.
  if (method === "GET" && path === "/api/settings/runtimes") {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "runtime_settings_not_over_public_link" }); return true; }   // M-3278: its admin may
    json(res, 200, runtimeSettingsView(cfg));
    return true;
  }
  if (method === "PUT" && path === "/api/settings/fleet/runtimes") {
    if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "runtime_settings_not_over_public_link" }); return true; }   // M-3278: its admin may
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    readBody(req, 4096).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: unknown;
      try { body = JSON.parse(buf.toString("utf-8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      const parsed = parseRuntimesSettingsBody(body);
      if ("error" in parsed) return json(res, parsed.status, { error: parsed.error });
      const changes: RawConfigPatch[] = Object.entries(parsed.patch).map(([key, value]) => ({ path: ["runtimes", key], value }));
      if (!changes.length) return json(res, 200, { ok: true });
      const runtimes = { ...cfg.runtimes, ...parsed.patch };
      const before = validateFleet(cfg), after = validateFleet({ ...cfg, runtimes });
      if (rejectIfWorse(res, before, after)) return;
      const previous = { runtimes: cfg.runtimes, had: "runtimes" in cfg };
      try {
        settingsWrite(req, () => { cfg.runtimes = runtimes; ctx.saveFleetConfig(changes); });
      } catch (err) {
        // The save refused (fleet.yaml unchanged): memory goes back to what the file still says.
        if (previous.had) cfg.runtimes = previous.runtimes; else delete (cfg as { runtimes?: unknown }).runtimes;
        ctx.logger.warn({ err }, "settings: runtime switches save refused");
        return json(res, 500, { ok: false, error: (err as Error).message });
      }
      json(res, 200, { ok: true, ...runtimeSettingsView(cfg), warnings: saveWarnings(before, after) });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  if (method === "PUT" && path === "/api/settings/fleet/web") {
    // M-3278: an admin session's over the public link too (before, #1620 refused it there).
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    // #1920 phase 3: room for guest lists (open_instances, narrow — up to 200 names each); the gate reads up to 512 KiB.
    readBody(req, 256 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: unknown;
      try { body = JSON.parse(buf.toString("utf-8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      const parsed = parseWebSettingsBody(body);
      if ("error" in parsed) return json(res, 400, { error: parsed.error });
      const { session: sessionPatch, terminal: terminalPatch } = parsed;
      // #2499 review: who is saving, asked now, before the save — a session policy saved with it can end this very session
      // (a shorter sign-in time), and the audit must still name who did it. A confirmation's replay is no one's: null.
      const auditBy = parsed.guests?.grants !== undefined && !isSettingsReplay(req) ? guestSettingsCaller(req, url, ctx) : null;
      const changes: RawConfigPatch[] = [];
      let web = { ...cfg.web };
      let webTerminal = cfg.web_terminal;
      if (parsed.notifyLogin !== undefined) {
        const holder = { defaults: cfg.defaults, web }; setNoticeMode(holder, "login", parsed.notifyLogin); web = holder.web;
        changes.push({ path: ["web", "notify_login"], value: web.notify_login },
          { path: ["web", "notice_delivery", "login"], remove: true });
      }
      if (parsed.echo !== undefined) { web.echo_to_channel = parsed.echo; changes.push({ path: ["web", "echo_to_channel"], value: parsed.echo }); }
      if (parsed.logTab !== undefined) { web.log_tab = parsed.logTab; changes.push({ path: ["web", "log_tab"], value: parsed.logTab }); }
      if (parsed.logThinking !== undefined) { web.log_thinking = parsed.logThinking; changes.push({ path: ["web", "log_thinking"], value: parsed.logThinking }); }
      if (parsed.dashboardPreview !== undefined) { web.dashboard_preview = parsed.dashboardPreview; changes.push({ path: ["web", "dashboard_preview"], value: parsed.dashboardPreview }); }
      if (parsed.usageOnPublicLink !== undefined) { web.usage_report_on_public_link = parsed.usageOnPublicLink; changes.push({ path: ["web", "usage_report_on_public_link"], value: parsed.usageOnPublicLink }); }
      if (parsed.officeLevels !== undefined) { web.office_levels = parsed.officeLevels; changes.push({ path: ["web", "office_levels"], value: parsed.officeLevels }); }
      if (parsed.previewCdn !== undefined) { web.preview_cdn = parsed.previewCdn; changes.push({ path: ["web", "preview_cdn"], value: parsed.previewCdn }); }
      if (parsed.loginQr !== undefined) { web.login_qr = parsed.loginQr; changes.push({ path: ["web", "login_qr"], value: parsed.loginQr }); }
      if (parsed.publicLink) {
        if (Object.keys(parsed.publicLink).length) web.public_link = { ...web.public_link, ...parsed.publicLink };
        for (const [key, value] of Object.entries(parsed.publicLink)) changes.push({ path: ["web", "public_link", key], value });
      }
      if (sessionPatch) {
        const local: Record<string, number> = { ...web.session?.local };
        for (const [key, value] of Object.entries(sessionPatch)) {
          if (value === null) { delete local[key]; changes.push({ path: ["web", "session", "local", key], value: undefined, remove: true }); }
          else { local[key] = value; changes.push({ path: ["web", "session", "local", key], value }); }
        }
        web.session = { ...web.session, local };
      }
      if (parsed.publicLinkSession) {
        const pl: Record<string, number> = { ...web.session?.public_link };
        for (const [key, value] of Object.entries(parsed.publicLinkSession)) {
          if (value === null) { delete pl[key]; changes.push({ path: ["web", "session", "public_link", key], value: undefined, remove: true }); }
          else { pl[key] = value; changes.push({ path: ["web", "session", "public_link", key], value }); }
        }
        const { public_link: _old, ...rest } = web.session ?? {};
        web.session = Object.keys(pl).length ? { ...rest, public_link: pl } : rest;
      }
      if (terminalPatch) {
        const wt: Record<string, unknown> = { ...cfg.web_terminal };
        for (const [key, value] of Object.entries(terminalPatch)) {
          if (value === null) { delete wt[key]; changes.push({ path: ["web_terminal", key], value: undefined, remove: true }); }
          else { wt[key] = value; changes.push({ path: ["web_terminal", key], value }); }
        }
        webTerminal = wt as typeof cfg.web_terminal;
      }
      // #1920 phase 3: guest sign-in (Settings → Web sign-ins → Guests); widening it is confirmed (settings-change.ts).
      if (parsed.guests) {
        // M-3734: checked again as it applies (a confirmation's replay comes here): what the page read must still be saved.
        const stale = guestsPreconditionFailure(cfg.web?.guests, parsed.guests)
          ?? guestsConversionFailure(parsed.guests, parsed.guests.if_grants === "unset" ? ctx.guestDerivedScopes?.() : undefined);
        if (stale) return json(res, 409, { error: "This person's guest access changed since the page read it. Read it again and retry.", key: "guest_grant_changed", ...(stale.account ? { account: stale.account } : {}) });
        // #2348: a new grant names someone AgEnD has seen in chat, on a connection of this fleet, who is not a fleet admin
        // (admins sign in as admins). One already granted may be edited or removed whatever the list says now.
        for (const [key, grant] of Object.entries(parsed.guests.grants ?? {})) {
          if (grant === null || (cfg.web?.guests?.grants && Object.hasOwn(cfg.web.guests.grants, key))) continue;
          const at = key.indexOf(":");
          const refused = ctx.guestGrantRefusal ? ctx.guestGrantRefusal(key.slice(0, at), key.slice(at + 1)) : "guest grants are not available";
          if (refused) return json(res, 400, { error: refused, key: "guest_grant_refused", account: key });
        }
        const applied = applyGuestsPatch(cfg.web?.guests, parsed.guests);
        if (applied.next) web.guests = applied.next; else delete web.guests;
        changes.push(...applied.changes);
      }
      // M-3281: the archived chat files' size limit. Raising it applies at once; a lower one that would remove kept files is
      // saved only with the page's confirmation, which named how much goes (`confirm_remove`) — refused here otherwise, with
      // that amount, before anything is written.
      if (parsed.chatArchive) {
        const gb = parsed.chatArchive.filesMaxGb, control = ctx.chatArchiveFiles?.() ?? null;
        const would = control ? control.usage(Math.floor((gb ?? 5) * GIB)) : null;
        if (would && would.removeBytes > 0 && !parsed.chatArchive.confirmRemove) {
          return json(res, 409, { ok: false, error: "confirm_remove", remove_bytes: would.removeBytes, remove_files: would.removeFiles });
        }
        const ca: Record<string, number> = { ...web.chat_archive };
        if (gb === null) { delete ca.files_max_gb; changes.push({ path: ["web", "chat_archive", "files_max_gb"], value: undefined, remove: true }); }
        else { ca.files_max_gb = gb; changes.push({ path: ["web", "chat_archive", "files_max_gb"], value: gb }); }
        if (Object.keys(ca).length) web.chat_archive = ca; else delete web.chat_archive;
      }
      // M-4244: the web chat's upload limits (null: back to the default); read on every upload, so the next one uses them.
      if (parsed.uploads) {
        // Prism on #4963: lowering the ceiling of files already served (judged on the live config, not the page's) waits
        // for the page's confirmation, which named the new ceiling; refused with it otherwise, before anything is written.
        const next = { ...web };
        for (const [key, mb] of [["upload_max_file_mb", parsed.uploads.fileMb], ["upload_max_total_mb", parsed.uploads.totalMb]] as const) {
          if (mb === null) delete next[key]; else if (mb !== undefined) next[key] = mb;
        }
        const ceiling = servedCeilingBytes(uploadLimits(next));
        if (ceiling < servedCeilingBytes(uploadLimits(cfg.web)) && !parsed.uploads.confirmLower) {
          return json(res, 409, { ok: false, error: "confirm_lower", ceiling_mb: Number(mbText(ceiling)) });
        }
        for (const [key, mb] of [["upload_max_file_mb", parsed.uploads.fileMb], ["upload_max_total_mb", parsed.uploads.totalMb]] as const) {
          if (mb === undefined) continue;
          if (mb === null) { delete web[key]; changes.push({ path: ["web", key], value: undefined, remove: true }); }
          else { web[key] = mb; changes.push({ path: ["web", key], value: mb }); }
        }
      }
      // #1939 S2a: web authority; loosening it is confirmed, tightening applies at once (settings-change.ts).
      if (parsed.verifiedAuthority) {
        const applied = applyVerifiedAuthorityPatch(cfg.web?.verified_authority, parsed.verifiedAuthority);
        if (applied.next) web.verified_authority = applied.next; else delete web.verified_authority;
        changes.push(...applied.changes);
      }
      if (!changes.length) return json(res, 200, { ok: true });
      const before = validateFleet(cfg);
      const after = validateFleet({ ...cfg, web, web_terminal: webTerminal });
      if (rejectIfWorse(res, before, after)) return;
      const previous = { web: cfg.web, hadWeb: "web" in cfg, terminal: cfg.web_terminal, hadTerminal: "web_terminal" in cfg };
      try {
        settingsWrite(req, () => { cfg.web = web; if (terminalPatch) cfg.web_terminal = webTerminal; ctx.saveFleetConfig(changes); });
      } catch (err) {
        // #1627 review: the save refused (fleet.yaml unchanged): memory goes back to what the file still says — a session
        // limit or the browser terminal must never be live while the file (and the next start) says otherwise.
        if (previous.hadWeb) cfg.web = previous.web; else delete (cfg as { web?: unknown }).web;
        if (previous.hadTerminal) cfg.web_terminal = previous.terminal; else delete (cfg as { web_terminal?: unknown }).web_terminal;
        ctx.logger.warn({ err }, "settings: web save refused");
        return json(res, 500, { ok: false, error: (err as Error).message });
      }
      // #2348: a grant taken away (or emptied) ends that person's guest access now — sessions, an outstanding code, and
      // remembered browsers — not at their next request. A narrowed grant keeps its sessions; they see less from now on.
      const ended = new Map<string, number>();
      for (const [key, grant] of Object.entries(parsed.guests?.grants ?? {})) {
        if (grant !== null && grant.instances.length) continue;
        const at = key.indexOf(":");
        try { ended.set(key, ctx.revokeGuestWebSessions?.({ adapterId: key.slice(0, at), userId: key.slice(at + 1) })?.count ?? 0); }
        catch (err) { ctx.logger.warn({ err }, "settings: could not end a removed guest's sessions"); }
        // #2855: removed (not just emptied): the guest's own preferences go too. Its name stays for its past messages.
        if (grant === null) {
          try { ctx.forgetGuestPrefs?.({ adapterId: key.slice(0, at), userId: key.slice(at + 1) }); }
          catch (err) { ctx.logger.warn({ err }, "settings: could not delete a removed guest's preferences"); }
        }
      }
      // #2348 delta §5: every grant change is audited, widening (confirmed in General, replayed here) or narrowing (at
      // once) alike: who, how, the agents added and taken away. Agent names only; never message content. Shown under
      // Recent changes in Settings → Guests (guestOverview), never to a guest or over the public link.
      if (parsed.guests?.grants !== undefined && ctx.noteGuestGrantChange) {
        const was = previous.web?.guests?.grants ?? {}, now = cfg.web?.guests?.grants ?? {};
        const by = auditBy, via = isSettingsReplay(req) ? "confirmed" as const : "direct" as const;
        for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
          const a = new Set(Object.hasOwn(was, key) ? was[key]!.instances : []), b = new Set(Object.hasOwn(now, key) ? now[key]!.instances : []);
          const added = [...b].filter((n) => !a.has(n)), removed = [...a].filter((n) => !b.has(n));
          // #2855: a kept grant's level, when it changed (Chat ↔ Trusted).
          const levelOf = (g: { level?: string } | undefined) => (g?.level === "trusted" ? "trusted" as const : "chat" as const);
          const level = Object.hasOwn(was, key) && Object.hasOwn(now, key) && levelOf(was[key]) !== levelOf(now[key]) ? levelOf(now[key]) : undefined;
          if (!added.length && !removed.length && !level) continue;
          try { ctx.noteGuestGrantChange({ by, via, account: key, added, removed, endedSessions: ended.get(key) ?? 0, ...(level ? { level } : {}) }); }
          catch (err) { ctx.logger.warn({ err }, "settings: could not audit a guest grant change"); }
        }
      }
      // M-3281: a lower limit (confirmed above) removes the oldest archived files now, not at the next file kept.
      let archiveRemoved: number | undefined;
      if (parsed.chatArchive) {
        try { archiveRemoved = ctx.chatArchiveFiles?.()?.enforce(); }
        catch (err) { ctx.logger.warn({ err }, "settings: the archived chat files' new limit could not be applied now"); }
      }
      json(res, 200, { ok: true, warnings: saveWarnings(before, after), ...(archiveRemoved !== undefined ? { chat_archive_removed_files: archiveRemoved } : {}) });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── M-3281: the archived chat files — what they take, and what a lower limit (`?gb=`) would remove, for Settings' field
  // and its confirmation. An admin's, on any listener (as the other Web settings since #4100); a change is a PUT of
  // /api/settings/fleet/web (chat_archive), through the confirmation gate like any other.
  if (path === "/api/settings/chat-archive" && method === "GET") {
    if (!guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    const control = ctx.chatArchiveFiles?.() ?? null;
    const configured = cfg.web?.chat_archive?.files_max_gb;
    const inEffect = typeof configured === "number" && Number.isFinite(configured) && configured >= 0 ? configured : 5;
    const asked = url.searchParams.get("gb");
    let cap = Math.floor(inEffect * GIB);
    if (asked !== null) {
      const n = Number(asked);
      if (asked.trim() === "" || !Number.isFinite(n) || n < 0 || n > 100_000) { json(res, 400, { error: "gb must be 0..100000" }); return true; }
      cap = Math.floor(n * GIB);
    }
    const u = control ? control.usage(cap) : { usedBytes: 0, files: 0, removeBytes: 0, removeFiles: 0, capBytes: cap };
    json(res, 200, { ok: true, files_max_gb: inEffect, configured: typeof configured === "number", available: !!control,
      used_bytes: u.usedBytes, files: u.files, ...(asked !== null ? { remove_bytes: u.removeBytes, remove_files: u.removeFiles } : {}) });
    return true;
  }

  // ── #1629 r4.1 Q3 (b): the identity card's upload limits (Settings → Appearance), an admin's over the public link too
  // (M-3278). A lower limit applies directly; a higher one is confirmed (settings-change.ts).
  if (path === "/api/settings/fleet/appearance" && (method === "GET" || method === "PUT")) {
    // Fable on #4100 (F3): reading it is an admin's on any listener (a change comes through the confirmation gate, which asks
    // who it is, and is applied by its replay).
    if (method === "GET" && !guestSettingsCaller(req, url, ctx)) { json(res, 403, { error: "admin_required" }); return true; }
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    const view = (configured: unknown) => {
      const { limits, warnings } = effectiveAppearanceLimits(configured);
      const kib = (n: number) => n / 1024;
      return {
        configured: configured ?? {},
        effective: {
          portrait: { max_width: limits.portrait.maxWidth, max_height: limits.portrait.maxHeight, max_kib: kib(limits.portrait.maxBytes) },
          banner: { max_width: limits.banner.maxWidth, max_height: limits.banner.maxHeight, max_kib: kib(limits.banner.maxBytes) },
          instance_quota: { files: limits.quota.files, mib: limits.quota.bytes / 1024 / 1024 },
        },
        defaults: APPEARANCE_DEFAULTS, bounds: APPEARANCE_BOUNDS, warnings,
      };
    };
    if (method === "GET") { json(res, 200, view(cfg.web?.appearance)); return true; }
    readBody(req, 4096).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: unknown;
      try { body = JSON.parse(buf.toString("utf-8")); } catch { return json(res, 400, { error: "invalid JSON" }); }
      const parsed = parseAppearanceSettingsBody(body);
      if ("error" in parsed) return json(res, 400, { error: parsed.error });
      if (!parsed.length) return json(res, 200, { ok: true, ...view(cfg.web?.appearance) });
      const appearance = applyAppearanceChanges(cfg.web?.appearance, parsed);
      const web = { ...cfg.web };
      if (appearance) web.appearance = appearance; else delete web.appearance;
      const changes: RawConfigPatch[] = parsed.map(c => c.value === null
        ? { path: ["web", "appearance", c.group, c.key], value: undefined, remove: true }
        : { path: ["web", "appearance", c.group, c.key], value: c.value });
      const before = validateFleet(cfg);
      const after = validateFleet({ ...cfg, web });
      if (rejectIfWorse(res, before, after)) return;
      const previous = { web: cfg.web, hadWeb: "web" in cfg };
      try {
        settingsWrite(req, () => { cfg.web = web; ctx.saveFleetConfig(changes); });
      } catch (err) {
        if (previous.hadWeb) cfg.web = previous.web; else delete (cfg as { web?: unknown }).web;
        ctx.logger.warn({ err }, "settings: appearance save refused");
        return json(res, 500, { ok: false, error: (err as Error).message });
      }
      json(res, 200, { ok: true, ...view(web.appearance) });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── Fleet defaults ──
  if (method === "PUT" && path === "/api/settings/fleet/defaults") {
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    readBody(req, 512 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return json(res, 400, { error: "expected an object" });
      const restored = restoreRedactedSecrets(normalizeSettingsDefaultsPatch(body), cfg.defaults);
      if ("path" in restored) return json(res, 400, { error: `redacted value has no stored credential: defaults.${restored.path}` });
      const merged = { ...cfg.defaults, ...restored.value };
      // A backend-only edit must not relabel the previous backend's model as a
      // default for the new CLI. An explicitly supplied model still passes through.
      if ((body.backend !== undefined && body.backend !== cfg.defaults.backend && !Object.hasOwn(body, "model"))
        || body.model === null || body.model === "") delete (merged as Record<string, unknown>).model;
      // #3212: backend_options is replaced whole, like every nested map in this write (the top-level keys merge): Settings
      // → Accounts sends the whole map, and so does the Advanced editor, where leaving a key out removes it.
      if (body.backend_options !== undefined && body.backend_options && typeof body.backend_options === "object" && !Array.isArray(body.backend_options)) {
        const sent = body.backend_options;
        // A fleet default moved onto a signed-out profile would leave every agent that follows it at a sign-in prompt.
        for (const b of Object.keys(sent as object)) {
          const after = instanceCredentialProfile(undefined, merged as never, b), before = instanceCredentialProfile(undefined, cfg.defaults as never, b);
          if (!after || after === before) continue;
          const login = signedOutCredentialProfile(ctx.dataDir, b, after);
          if (login) return json(res, 409, { error: "credential_profile_signed_out", backend: b, profile: after, loginCommand: login.loginCommand });
        }
      }
      // #1310: locale:null means "clear the key" (user chose Auto). Mirrors
      // how the instance save handles model ("" → delete) and nullable overrides.
      if (body.locale === null || body.locale === "") delete (merged as Record<string, unknown>).locale;
      // General → Defaults' "not set" for the tool profile: the key goes (worker for an agent, general for a General).
      if (body.tool_set === null || body.tool_set === "") delete (merged as Record<string, unknown>).tool_set;
      const before = validateFleet(cfg);
      const after = validateFleet({ ...cfg, defaults: merged });
      if (rejectIfWorse(res, before, after)) return;
      let sharedDefaultsConsent: string | undefined;
      settingsWrite(req, () => { cfg.defaults = merged as typeof cfg.defaults;
        if (typeof body.tips === "boolean" || body.tips === "dm") setNoticeMode(cfg, "tips", body.tips);
        ctx.saveFleetConfig();
        sharedDefaultsConsent = ctx.captureSharedDefaultsConsent?.(); });
      json(res, 200, { ok: true, warnings: saveWarnings(before, after), shared_defaults_consent: sharedDefaultsConsent });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── Fleet channels (full replace) ──
  if (method === "PUT" && path === "/api/settings/fleet/channels") {
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    readBody(req, 512 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: unknown;
      try { body = JSON.parse(buf.toString("utf-8") || "[]"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (!Array.isArray(body)) return json(res, 400, { error: "expected an array of channels" });
      const normalizedBody: unknown[] = [];
      // Rebinding an existing provider connection is security-sensitive: a
      // broad channel replace must not bypass the positive provider probe and
      // ready-adapter fence exposed by /connections/:id/binding/*.
      const currentChannels = cfg.channels ?? (cfg.channel ? [cfg.channel] : []);
      const currentById = new Map(currentChannels.map((channel, index) => [channel.id ?? channel.type ?? `channel-${index}`, channel]));
      const currentTokenEnvs = new Set(currentChannels.map(channel => channel.bot_token_env).filter(Boolean));
      for (const [index, raw] of (body as unknown[]).entries()) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          normalizedBody.push(raw);
          continue;
        }
        const sent = raw as Record<string, unknown>;
        const sentId = typeof sent.id === "string" ? sent.id : typeof sent.type === "string" ? sent.type : `channel-${index}`;
        // A placeholder is put back only from the one connection that owns the id: with two owners, refused.
        const owners = currentChannels.filter((channel, i) => (channel.id ?? channel.type ?? `channel-${i}`) === sentId).length;
        const restored = restoreRedactedSecrets(sent, owners === 1 ? currentById.get(sentId) : undefined);
        if ("path" in restored) return json(res, 400, { ok: false, error: `redacted value has no stored credential: channels[${index}].${restored.path}` }, true);
        const candidate = { ...restored.value };
        const group = normalizeChannelIdValue(candidate.group_id, `channels[${index}].group_id`);
        if (!group.ok) return json(res, 400, { ok: false, error: group.error }, true);
        if (group.value !== undefined) candidate.group_id = group.value;
        if (candidate.options && typeof candidate.options === "object" && !Array.isArray(candidate.options)) {
          const options = { ...(candidate.options as Record<string, unknown>) };
          const general = normalizeChannelIdValue(options.general_channel_id, `channels[${index}].options.general_channel_id`);
          if (!general.ok) return json(res, 400, { ok: false, error: general.error }, true);
          if (general.value !== undefined) options.general_channel_id = general.value;
          candidate.options = options;
        }
        normalizedBody.push(candidate);
        const id = typeof candidate.id === "string" ? candidate.id
          : typeof candidate.type === "string" ? candidate.type : `channel-${index}`;
        const previous = currentById.get(id);
        const unowned = unownedChannelField(candidate, previous as Record<string, unknown> | undefined);
        if (unowned) return json(res, 400, { ok: false, error: `unsupported connection field: channels[${index}].${unowned}` }, true);
        const tokenEnv = typeof candidate.bot_token_env === "string" ? candidate.bot_token_env : null;
        if (tokenEnv && (providerRegistryEnvKeys().has(tokenEnv) || isReservedProviderEnvKey(tokenEnv))) {
          return json(res, 409, { ok: false, error: "bot token env conflicts with a protected provider secret key" }, true);
        }
        const reusedByAnotherChannel = tokenEnv !== null && currentChannels.some((channel, channelIndex) => {
          const ownerId = channel.id ?? channel.type ?? `channel-${channelIndex}`;
          return ownerId !== id && channel.bot_token_env === tokenEnv;
        });
        if ((!previous && tokenEnv !== null && currentTokenEnvs.has(tokenEnv))
          || (previous && tokenEnv !== previous.bot_token_env && reusedByAnotherChannel)) {
          return json(res, 409, { ok: false, error: "new connections reusing an existing bot token require verified rebind" }, true);
        }
        if (!previous) continue;
        const oldGeneral = previous.options?.general_channel_id == null ? null : String(previous.options.general_channel_id);
        const nextOptions = candidate.options && typeof candidate.options === "object" && !Array.isArray(candidate.options)
          ? candidate.options as Record<string, unknown> : {};
        const nextGeneral = nextOptions.general_channel_id == null ? null : String(nextOptions.general_channel_id);
        const oldGroup = previous.group_id == null ? null : String(previous.group_id);
        const nextGroup = candidate.group_id == null ? null : String(candidate.group_id);
        if (oldGroup !== nextGroup || oldGeneral !== nextGeneral) {
          return json(res, 409, { ok: false, error: "connection binding changes require verified rebind" }, true);
        }
      }
      const next = { ...cfg, channels: normalizedBody as FleetConfig["channels"] };
      delete (next as { channel?: unknown }).channel; // channels[] supersedes the legacy single channel
      const before = validateFleet(cfg);
      const after = validateFleet(next);
      if (rejectIfWorse(res, before, after)) return;
      const previous = { channels: cfg.channels, channel: cfg.channel, hadChannel: "channel" in cfg };
      try {
        settingsWrite(req, () => {
          // #2211: kept as a load gives it (id and mode defaults filled in), so memory and the next diff agree with the file.
          cfg.channels = normalizedBody.map(item => item && typeof item === "object" && !Array.isArray(item)
            ? channelWithDefaults(item as Record<string, unknown> & { id?: string; type?: string; mode?: string }) : item) as FleetConfig["channels"];
          delete (cfg as { channel?: unknown }).channel; ctx.saveFleetConfig();
        });
      } catch (err) {
        // #1056: the save refused (fleet.yaml unchanged): memory goes back to what the file still says.
        cfg.channels = previous.channels;
        if (previous.hadChannel) cfg.channel = previous.channel;
        ctx.logger.warn({ err }, "settings: channels save refused");
        return json(res, 500, { ok: false, error: (err as Error).message });
      }
      json(res, 200, { ok: true, warnings: saveWarnings(before, after) });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── Classic defaults ──
  if (method === "PUT" && path === "/api/settings/classic/defaults") {
    readBody(req, 512 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return json(res, 400, { error: "expected an object" });
      let classic: Record<string, unknown>;
      try { classic = readClassic(ctx); }
      catch (err) { return json(res, 409, { error: (err as Error).message }); }
      const merged = { ...(classic.defaults as Record<string, unknown> ?? {}), ...body };
      if (body.tool_progress === null) delete merged.tool_progress;
      if (body.reply_completion_guard === null) delete merged.reply_completion_guard;
      if (body.reply_triggers === null) delete merged.reply_triggers;
      const before = validateClassicBotConfig(classic);
      const after = validateClassicBotConfig({ ...classic, defaults: merged });
      if (rejectIfWorse(res, before, after)) return;
      classic.defaults = merged;
      try { settingsWrite(req, () => writeClassicAtomic(ctx, classic)); }
      catch (err) {
        ctx.logger.warn({ err }, "settings: failed to atomically update classicBot.yaml");
        return json(res, 500, { error: "failed to write classicBot.yaml" });
      }
      ctx.logger.info("settings: updated classicBot defaults");
      json(res, 200, { ok: true, warnings: saveWarnings(before, after) });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── Classic channel settings ──
  const classicChannelMatch = path.match(/^\/api\/settings\/classic\/channels\/([^/]+)$/);
  if (method === "PATCH" && classicChannelMatch) {
    let key: string;
    try { key = decodeURIComponent(classicChannelMatch[1]); }
    catch { json(res, 400, { error: "invalid channel key" }); return true; }
    if (!key || /[\\/\x00]/.test(key)) { json(res, 400, { error: "invalid channel key" }); return true; }
    readBody(req, 512 * 1024).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return json(res, 400, { error: "expected an object" });
      const allowed = new Set([
        "backend",
        "model",
        "effort",
        "auto_pause_after",
        "collab",
        "reply_triggers",
        "context_lines",
        "tool_progress",
        "reply_completion_guard",
        "web_echo",
        "quota_notice",
        // M-2909: the room's AI account (backend_options.<cli>.credential_profile; null: back to the fleet default).
        "backend_options",
      ]);
      const unknown = Object.keys(body).filter(field => !allowed.has(field));
      if (unknown.length) return json(res, 400, { error: `unsupported fields: ${unknown.join(", ")}` });
      if (body.backend !== undefined && (typeof body.backend !== "string" || !KNOWN_BACKENDS.includes(body.backend))) {
        return json(res, 400, { error: "backend must be a known backend" });
      }
      if (body.model !== undefined && body.model !== null && typeof body.model !== "string") return json(res, 400, { error: "model must be a string" });
      if (body.effort !== undefined && body.effort !== null
        && (typeof body.effort !== "string" || !/^(low|medium|high|xhigh|max)$/.test(body.effort))) {
        return json(res, 400, { error: "effort must be low, medium, high, xhigh, or max" });
      }
      if (body.auto_pause_after !== undefined && body.auto_pause_after !== null
        && (typeof body.auto_pause_after !== "number" || !Number.isFinite(body.auto_pause_after) || body.auto_pause_after < 0)) {
        return json(res, 400, { error: "auto_pause_after must be a non-negative finite number" });
      }
      if (body.reply_triggers !== undefined && body.reply_triggers !== null && typeof body.reply_triggers !== "boolean") {
        return json(res, 400, { error: "reply_triggers must be a boolean" });
      }
      if (body.collab !== undefined && typeof body.collab !== "boolean") return json(res, 400, { error: "collab must be a boolean" });
      if (body.context_lines !== undefined && (!Number.isInteger(body.context_lines) || (body.context_lines as number) < 0)) {
        return json(res, 400, { error: "context_lines must be a non-negative integer" });
      }
      if (body.tool_progress !== undefined && body.tool_progress !== null
        && !["off", "standard", "verbose"].includes(String(body.tool_progress))) {
        return json(res, 400, { error: "tool_progress must be off, standard, or verbose" });
      }
      if (body.reply_completion_guard !== undefined && body.reply_completion_guard !== null
        && typeof body.reply_completion_guard !== "boolean") {
        return json(res, 400, { error: "reply_completion_guard must be a boolean" });
      }
      if (body.web_echo !== undefined && typeof body.web_echo !== "boolean") {
        return json(res, 400, { error: "web_echo must be a boolean" });
      }
      if (body.backend_options !== undefined && body.backend_options !== null) {
        const { problems } = normalizeBackendOptions(body.backend_options);
        if (problems.length) return json(res, 400, { error: `backend_options: ${problems.map(p => `${p.path ? `${p.path}: ` : ""}${p.message}`).join("; ")}` });
        // An emptied choice is no choice: drop a null/"" profile, then a backend left with nothing, then the map itself.
        const kept: Record<string, Record<string, unknown>> = {};
        for (const [b, o] of Object.entries(body.backend_options as Record<string, Record<string, unknown>>)) {
          const copy = { ...o };
          if (copy.credential_profile === null || copy.credential_profile === "") delete copy.credential_profile;
          if (Object.keys(copy).length) kept[b] = copy;
        }
        body.backend_options = Object.keys(kept).length ? kept : null;
      }

      let classic: Record<string, unknown>;
      try { classic = readClassic(ctx); }
      catch (err) { return json(res, 409, { error: (err as Error).message }); }
      const channels = classic.channels;
      if (!channels || typeof channels !== "object" || Array.isArray(channels)) return json(res, 404, { error: "classic channel not found" });
      const current = Object.hasOwn(channels, key) ? (channels as Record<string, unknown>)[key] : undefined;
      if (!current || typeof current !== "object" || Array.isArray(current)) return json(res, 404, { error: "classic channel not found" });
      const previous = structuredClone(classic);
      const merged = { ...(current as Record<string, unknown>), ...body };
      if (body.model === null || body.model === "") delete merged.model;
      if (body.effort === null) delete merged.effort;
      if (body.auto_pause_after === null) delete merged.auto_pause_after;
      if (body.tool_progress === null) delete merged.tool_progress;
      if (body.reply_completion_guard === null) delete merged.reply_completion_guard;
      if (body.reply_triggers === null) delete merged.reply_triggers;
      if (body.quota_notice === null) delete merged.quota_notice;
      if (body.backend_options === null) delete merged.backend_options;
      // M-2909 (as for an agent, #3212): moving a room onto a signed-out profile would leave its agent at a sign-in prompt.
      // Prism on #3691: the binding before (its current backend and options) against after (the merged ones), whenever
      // either can change — a backend change can land the room on a saved or inherited profile of the other CLI.
      if (body.backend_options !== undefined || body.backend !== undefined) {
        const cd = (classic.defaults && typeof classic.defaults === "object" ? classic.defaults : {}) as Record<string, unknown>;
        const backendOf = (room: Record<string, unknown>) => String(room.backend ?? cd.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code");
        const fleetOptions = ctx.fleetConfig?.defaults?.backend_options as Record<string, Record<string, unknown>> | undefined;
        const beforeBackend = backendOf(current as Record<string, unknown>), afterBackend = backendOf(merged);
        const before = classicProfile(normalizeBackendOptions((current as Record<string, unknown>).backend_options).options, fleetOptions, beforeBackend);
        const after = classicProfile(normalizeBackendOptions(merged.backend_options).options, fleetOptions, afterBackend);
        if (after.state === "profile" && !(before.state === "profile" && before.name === after.name && beforeBackend === afterBackend)) {
          const login = signedOutCredentialProfile(ctx.dataDir, afterBackend, after.name);
          if (login) return json(res, 409, { error: "credential_profile_signed_out", backend: afterBackend, profile: after.name, loginCommand: login.loginCommand });
        }
      }
      (channels as Record<string, unknown>)[key] = merged;
      const before = validateClassicBotConfig(previous);
      const after = validateClassicBotConfig(classic);
      if (rejectIfWorse(res, before, after)) return;
      try { settingsWrite(req, () => writeClassicLeaves(ctx, classic, Object.keys(body).map(field => ["channels", key, field])), false); }
      catch (err) {
        ctx.logger.warn({ err, key }, "settings: failed to atomically update classic channel");
        return json(res, 500, { error: "failed to write classicBot.yaml" });
      }
      const undo = settingsUndo(classicPath(ctx), previous, classic, Object.keys(body).map(field => ["channels", key, field]));
      const execution = settingsRequestExecution(req);
      const instanceName = typeof merged.instanceName === "string" ? merged.instanceName : undefined;
      // M-2966: the restart and its compensation are one owned operation (as #3719's tool switch): a plain Save's restart is
      // owned too, so after a failed start the compensation still owns the room and brings it back on what it had.
      const op = instanceName ? ctx.beginClassicSettingsRestart?.(instanceName, Object.keys(body), execution) : undefined;
      const restore = !op && instanceName ? ctx.captureClassicSettingsRestoration?.(instanceName, Object.keys(body), execution) : undefined;
      try {
        if (instanceName && ctx.restartClassicInstanceFromSettings) {
          if (op) await op.restart();
          else if (execution) await ctx.restartClassicInstanceFromSettings(instanceName, Object.keys(body), execution);
          else await ctx.restartClassicInstanceFromSettings(instanceName, Object.keys(body));
          execution?.assert();
        }
      } catch (err) {
        // Keep disk and runtime consistent if the requested restart fails.
        let rolledBack = false;
        try {
          const retained = undoSettingsPaths(classicPath(ctx), readClassic(ctx), undo);
          writeClassicAtomic(ctx, retained.value);
          if (retained.conflicts) throw new Error("concurrent Classic edit retained");
          rolledBack = true;
        } catch (rollbackErr) {
          ctx.logger.error({ err: rollbackErr, key }, "settings: failed to roll back classic channel update");
        }
        // M-2966 (Prism on #3721): the owned compensation may start a stopped room, so it runs only on a conflict-free
        // rollback — never onto a newer edit that undo kept, nor onto a file it couldn't put back (as #3719's tool path).
        if (op && !rolledBack) ctx.logger.warn({ key, instanceName }, "settings: classic rollback incomplete; the room is not restarted");
        else if (instanceName && ctx.restartClassicInstanceFromSettings) {
          try {
            if (op) {
              // Never over a runtime someone else stopped or started meanwhile ("superseded"): that one stays as it is.
              const outcome = await op.restore();
              if (outcome === "superseded") ctx.logger.warn({ key, instanceName }, "settings: classic room changed meanwhile; not restarted after rollback");
            } else if (restore) await restore();
            else await ctx.restartClassicInstanceFromSettings(instanceName, Object.keys(body));
          }
          catch (recoveryErr) { ctx.logger.error({ err: recoveryErr, key, instanceName }, "settings: failed to restore classic instance after rollback"); }
        }
        op?.close();
        ctx.logger.warn({ err, key, instanceName }, "settings: classic channel restart failed; config rolled back");
        return json(res, 409, { error: `classic instance restart failed: ${(err as Error).message}` });
      }
      op?.close();
      execution?.complete();
      ctx.logger.info({ key, instanceName }, "settings: updated classic channel");
      const hotOnly = Object.keys(body).length > 0
        && Object.keys(body).every(field => CLASSIC_HOT_CONFIG_KEYS.has(field));
      json(res, 200, {
        ok: true,
        warnings: saveWarnings(before, after),
        restarted: !!instanceName && !hotOnly,
        hot_updated: !!instanceName && hotOnly,
      });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── Apply (observable) ──
  //
  // Replaces the fire-and-forget SIGHUP below for anything that wants to watch:
  // the answer is a job, and the job is the authority. `apply_progress` SSE
  // frames are an accelerator carrying no event id, so a client that reconnects
  // cannot replay what it missed — it re-reads the job.
  if (method === "POST" && path === "/api/settings/apply") {
    if (!ctx.startSettingsApply) { json(res, 501, { error: "apply jobs unavailable" }); return true; }
    readBody(req, 64 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; } catch { /* key may come from the header */ }
      // The client generates the key before its first attempt. A server-minted
      // id cannot deduplicate a retry whose first response was lost.
      const header = req.headers["idempotency-key"];
      const key = (typeof header === "string" ? header : undefined)
        ?? (typeof body.idempotency_key === "string" ? body.idempotency_key : undefined);
      if (!key || !/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) {
        json(res, 400, { error: "Idempotency-Key required (8-128 chars of [A-Za-z0-9_.:-])" });
        return;
      }
      if (body.shared_defaults !== undefined && !["next-start", "restart"].includes(body.shared_defaults as string)) {
        json(res, 400, { error: "invalid shared_defaults choice" }); return;
      }
      const targets = body.shared_defaults_targets;
      const receipt = body.shared_defaults_consent;
      if ((targets !== undefined && (!Array.isArray(targets) || targets.some(name => typeof name !== "string" || name.length < 1 || name.length > 256 || /[\x00-\x1f\x7f]/.test(name))))
        || (body.shared_defaults === "restart" && (!Array.isArray(targets) || !targets.length || typeof receipt !== "string" || !/^[0-9a-f-]{36}$/.test(receipt)))) {
        json(res, 400, { error: "confirmed shared_defaults_targets required for restart" }); return;
      }
      const result = ctx.startSettingsApply!(key, body.shared_defaults === "restart" ? "restart" : "next-start",
        body.shared_defaults === "restart" ? targets as string[] : [],
        body.shared_defaults === "restart" ? receipt as string : undefined);
      if ("busy" in result) {
        // One reconcile at a time: two of them stop and start the same agent in
        // parallel. The running job's id lets the client watch that one instead.
        ctx.logger.info({ runningJobId: result.busy?.id ?? null }, "settings: apply refused — a reconcile is already running");
        json(res, 409, {
          error: "a configuration reload is already running",
          running_job_id: result.busy?.id ?? null,
        });
        return;
      }
      ctx.logger.info({ jobId: result.job.id, reused: result.reused }, result.reused
        ? "settings: apply retry rejoined the existing job"
        : "settings: apply job started");
      json(res, result.reused ? 200 : 202, viewOf(result.job));
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // ── Setup wizard ──
  // Served by the same handlers the pre-fleet setup host serves, so the wizard
  // asks the same questions whether or not a fleet is running yet.
  if (handleQuickstartRequest(req, res, url, ctx)) return true;

  // ── Restart AgEnD itself ──
  //
  // Deliberately not part of Apply. The panel is reachable from outside the
  // LAN, so restarting the whole fleet is its own action with its own
  // confirmation, its own idempotency key, and its own rate limit.
  if (method === "POST" && path === "/api/settings/restart-fleet") {
    if (!ctx.requestSettingsSelfRestart) { json(res, 501, { error: "self restart unavailable" }); return true; }
    readBody(req, 64 * 1024).then(async buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(buf.toString("utf-8") || "{}") as Record<string, unknown>; } catch { /* reported below */ }
      const header = req.headers["idempotency-key"];
      const key = (typeof header === "string" ? header : undefined)
        ?? (typeof body.idempotency_key === "string" ? body.idempotency_key : undefined);
      if (!key || !/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) {
        json(res, 400, { error: "Idempotency-Key required (8-128 chars of [A-Za-z0-9_.:-])" });
        return;
      }
      // A literal, not a boolean: a stray `true` in a replayed body should not
      // be able to mean "yes, restart the fleet".
      if (body.confirm !== "restart-agend") {
        json(res, 400, { error: 'confirm must be the literal "restart-agend"' });
        return;
      }
      // S-92: `pending: true` (the literal) asks for the pending changes' restart when no Settings job carries it.
      const jobId = typeof body.job_id === "string" && body.job_id ? body.job_id : body.pending === true ? null : "";
      if (jobId === "") { json(res, 400, { error: "job_id required" }); return; }

      const result = await ctx.requestSettingsSelfRestart!(jobId, key);
      if (result.ok) {
        ctx.logger.info({ jobId: result.jobId, reused: !!result.reused }, "settings: self restart accepted");
        json(res, result.reused ? 200 : 202, { job_id: result.jobId, restarting: true });
        return;
      }
      ctx.logger.warn({ jobId, status: result.status, reason: result.error }, "settings: self restart refused");
      if (result.retryAfterSeconds) res.setHeader("Retry-After", String(result.retryAfterSeconds));
      json(res, result.status, {
        error: result.error,
        ...(result.retryAfterSeconds ? { retry_after_seconds: result.retryAfterSeconds } : {}),
      });
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  const jobMatch = path.match(/^\/api\/settings\/apply\/([A-Za-z0-9-]+)$/);
  if (method === "GET" && jobMatch) {
    const job = ctx.applyJobs?.get(jobMatch[1]!) ?? null;
    if (!job) { json(res, 404, { error: "job not found" }); return true; }
    json(res, 200, viewOf(job));
    return true;
  }

  // ── Reload (SIGHUP) ──
  // The unobserved path, kept for scripts. Nothing reports what it did.
  if (method === "POST" && path === "/api/settings/reload") {
    ctx.logger.info("settings: reload requested — sending SIGHUP");
    try { process.kill(process.pid, "SIGHUP"); } catch (err) { ctx.logger.warn({ err }, "settings: SIGHUP failed"); }
    json(res, 200, { ok: true });
    return true;
  }

  // ── Instances (create / patch / delete) ──
  const validName = (n: string) => !!n && /^[^\\/\x00]+$/.test(n);
  const rawInstancePatches = (name: string, patch: Record<string, unknown>): RawConfigPatch[] => {
    const changes: RawConfigPatch[] = [];
    for (const [key, value] of Object.entries(patch)) {
      // A nested switch set to null follows the default again: its key goes from fleet.yaml, never a literal null (#2391
      // review: a saved `dashboard.task_board: null` hid the default's false after a reload).
      if ((key === "hang_detector" || key === "dashboard") && value && typeof value === "object" && !Array.isArray(value)) {
        for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
          changes.push({ path: ["instances", name, key, nestedKey], value: nestedValue, remove: nestedValue === null });
        }
      } else if (key === "backend_options" && value && typeof value === "object" && !Array.isArray(value)) {
        // M-2446: per backend namespace and key, as normalizeSettingsInstancePatch merges it; null removes the key.
        for (const [backend, options] of Object.entries(value as Record<string, unknown>)) {
          if (!options || typeof options !== "object" || Array.isArray(options)) continue;
          for (const [optionKey, optionValue] of Object.entries(options as Record<string, unknown>)) {
            changes.push({ path: ["instances", name, key, backend, optionKey], value: optionValue, remove: optionValue === null });
          }
        }
      } else {
        changes.push({ path: ["instances", name, key], value, remove: removesInstanceOverride(key, value) });
      }
    }
    return changes;
  };
  // Create-or-merge an instance, blocking only on newly-introduced errors.
  const commitInstance = (name: string, exists: boolean, body: unknown): void => {
    if (typeof body !== "object" || body === null || Array.isArray(body)) { json(res, 400, { error: "expected an object" }); return; }
    const base = (exists ? cfg!.instances[name] : {}) as Record<string, unknown>;
    const restored = restoreRedactedSecrets(body as Record<string, unknown>, base);
    if ("path" in restored) { json(res, 400, { error: `redacted value has no stored credential: instances.${name}.${restored.path}` }); return; }
    // M-4349, M-4372: what only the Fleet writes (FLEET_WRITTEN_INSTANCE_KEYS) is never taken from a Settings request;
    // a Settings write keeps the stored values, whatever it sends.
    const patch = { ...(officeInputPatch(restored.value) as Record<string, unknown>) };
    for (const key of FLEET_WRITTEN_INSTANCE_KEYS) delete patch[key];
    let mergedInst: Record<string, any>;
    try { mergedInst = normalizeSettingsInstancePatch(base, patch); }
    catch { json(res, 400, { error: "unsupported_instance_null" }); return; }
    const before = validateFleet(cfg!);
    const after = validateFleet({ ...cfg!, instances: { ...cfg!.instances, [name]: mergedInst } });
    if (rejectIfWorse(res, before, after)) return;
    // #3212: moving an agent onto a named credential profile that is signed out is refused, as update_instance_config
    // refuses it — the agent would wait at a sign-in prompt instead of working. Unknown (cannot tell) is let through.
    if (!(mergedInst as { machine_id?: unknown }).machine_id && mergedInst.runtime !== "windows") {
      const backendAfter = String(mergedInst.backend ?? cfg!.defaults?.backend ?? "claude-code");
      const backendBefore = String(base.backend ?? cfg!.defaults?.backend ?? "claude-code");
      const profileAfter = instanceCredentialProfile(mergedInst, cfg!.defaults, backendAfter);
      const profileBefore = exists ? instanceCredentialProfile(base as never, cfg!.defaults, backendBefore) : null;
      if (profileAfter && (profileAfter !== profileBefore || backendAfter !== backendBefore)) {
        const login = signedOutCredentialProfile(ctx.dataDir, backendAfter, profileAfter);
        if (login) { json(res, 409, { error: "credential_profile_signed_out", backend: backendAfter, profile: profileAfter, loginCommand: login.loginCommand }); return; }
      }
    }
    // #3055 review r2: a topic whose agent is being deleted is going away on the platform now — binding it here would
    // lose it. Asked at commit, by physical destination; try again once the deletion is over.
    if (ctx.topicBindingInFlight?.(mergedInst)) { json(res, 409, { error: "topic_deletion_in_flight" }); return; }
    settingsWrite(req, () => {
      // M-4372 (#5104 review): what only the Fleet writes is taken from the entry as it is NOW, never from the copy this
      // request read (a change held for confirmation and applied after a replace would bring the old agent's nonces
      // back). A new agent gets none.
      const live = exists && Object.hasOwn(cfg!.instances, name) ? cfg!.instances[name] as unknown as Record<string, unknown> : undefined;
      for (const key of FLEET_WRITTEN_INSTANCE_KEYS) { delete mergedInst[key]; if (live && Object.hasOwn(live, key)) mergedInst[key] = live[key]; }
      Object.defineProperty(cfg!.instances, name, { value: mergedInst, writable: true, enumerable: true, configurable: true });
      if (!exists) clearPausedMarker(join(ctx.dataDir, "instances", name));
      ctx.saveFleetConfig(rawInstancePatches(name, patch));
    });
    json(res, 200, { ok: true, warnings: saveWarnings(before, after) });
  };

  // POST /api/settings/fleet/instances  — create, name taken from the body.
  if (method === "POST" && path === "/api/settings/fleet/instances") {
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    readBody(req, 512 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
      let body: Record<string, unknown>;
      try { body = JSON.parse(buf.toString("utf-8") || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return json(res, 400, { error: "expected an object" });
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!validName(name)) return json(res, 400, { error: "missing or invalid instance name (provide `name` in the body)" });
      if (Object.hasOwn(cfg.instances, name)) return json(res, 409, { error: "instance already exists" });
      const { name: _n, ...instBody } = body;
      commitInstance(name, false, instBody);
    }).catch(() => json(res, 400, { error: "bad request" }));
    return true;
  }

  // /api/settings/fleet/instances/:name  — create / patch / delete.
  const instPrefix = "/api/settings/fleet/instances/";
  if (path.startsWith(instPrefix)) {
    if (!cfg) { json(res, 503, { error: "fleet not loaded" }); return true; }
    const name = decodeURIComponent(path.slice(instPrefix.length));
    if (!validName(name)) { json(res, 400, { error: "invalid instance name" }); return true; }

    if (method === "DELETE") {
      if (!Object.hasOwn(cfg.instances, name)) { json(res, 404, { error: "instance not found" }); return true; }
      if (ctx.removeInstance) {
        // Settings → Agents → Delete, confirmed: the same removal as delete_instance — the agent stops, nothing of it is
        // left behind (schedules, team places), and its fleet.yaml entry goes.
        // M-4350: `?discard_changes=1` — the page showed the worktree's uncommitted changes and the person went ahead.
        const discardChanges = url.searchParams.get("discard_changes") === "1";
        const execution = settingsRequestExecution(req), authorization = authorizeDashboardRemoval(discardChanges, url.searchParams.get("worktree_preview"));
        // …and its own topic (the user's default), as delete_instance does; the answer says whether the platform took it.
        const removal: Promise<TopicDeleteOutcome | null> = ctx.removeInstanceAndTopic
          ? ctx.removeInstanceAndTopic(name, authorization, { deleteTopic: true, ...(execution ? { execution } : {}) })
          : (execution ? ctx.removeInstance(name, authorization, execution) : ctx.removeInstance(name, authorization)).then(() => null);
        removal.then(
          (topic) => json(res, 200, { ok: true, deleted: name, ...topicFields(name, topic), warnings: validateFleet(cfg).warnings }),
          (err: unknown) => err instanceof UncommittedWorktreeError || err instanceof WorktreeInUseError || err instanceof AgentProcessRunningError ? json(res, 409, uncommittedBody(err)) : json(res, 500, { error: (err as Error).message }));
        return true;
      }
      // DELETE never blocks on validation; surface any resulting warnings.
      settingsWrite(req, () => {
        delete cfg.instances[name];
        clearReportingParent(cfg.instances, name);
        clearPausedMarker(join(ctx.dataDir, "instances", name));
        ctx.saveFleetConfig();
      });
      json(res, 200, { ok: true, warnings: validateFleet(cfg).warnings });
      return true;
    }

    if (method === "POST" || method === "PATCH") {
      const exists = Object.hasOwn(cfg.instances, name);
      if (method === "POST" && exists) { json(res, 409, { error: "instance already exists" }); return true; }
      if (method === "PATCH" && !exists) { json(res, 404, { error: "instance not found" }); return true; }
      readBody(req, 512 * 1024).then(buf => {
      if (!permitWebContinuation(req, res, ctx)) return;
        let body: Record<string, unknown>;
        try { body = JSON.parse(buf.toString("utf-8") || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
        commitInstance(name, exists, body);
      }).catch(() => json(res, 400, { error: "bad request" }));
      return true;
    }

    json(res, 405, { error: "method not allowed" });
    return true;
  }

  json(res, 404, { error: "not found" });
  return true;
}

/**
 * M-4183 S-322 (design §2 G1/G2, §5 "Fleet side"): Settings → Hub → Shared agents, over owner-manage-v1. Every route is an
 * admin's (an admin session on any listener, or the header token: G1). Reads and narrowing run at once. Widening (add,
 * extend, resume, findable on, use the previous list) is one held change, POST /api/hub/member/agents/changes, accepted
 * only as a confirmed Settings replay — the header token alone gets `admin_confirmation_required` (G2). The Fleet keeps
 * nothing beyond the answer: cursors go to the Hub unchanged.
 */
function hubMemberOwnerRoute(req: IncomingMessage, res: ServerResponse, url: URL, ctx: SettingsApiContext, method: string, path: string): boolean {
  if (linkNonAdmin(req, url, ctx)) { json(res, 403, { error: "hub_member_not_over_public_link" }); return true; }   // M-3278: its admin may
  const api = ctx.hubMemberOwner?.() ?? null;
  if (!api) { json(res, 404, { error: "unavailable" }); return true; }
  type Refusal = import("./hub/member/owner-manage.js").HubOwnerRefusal;
  const refused = (err: unknown) => {
    const r = err as Partial<Refusal>, code = typeof r.code === "string" ? r.code : "uncertain";
    json(res, code === "invalid" ? 400 : 409, { ok: false, error: code === "hub-too-old" ? "hub_too_old" : code, retryable: r.retryable === true });
  };
  const id = "[0-9a-f-]{36}";
  const m = (re: string) => new RegExp(`^/api/hub/member/agents${re}$`).exec(path);
  const cursor = url.searchParams.get("cursor") ?? undefined;
  // The Idempotency-Key header is the write's operation id (G10): a retry with the same key replays on the Hub.
  const key = req.headers["idempotency-key"];
  const operationId = typeof key === "string" ? key : undefined;
  if (operationId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(operationId)) { json(res, 400, { ok: false, error: "invalid" }); return true; }

  if (path === "/api/hub/member/agents/changes") {
    if (method !== "POST") { json(res, 405, { error: "method_not_allowed" }); return true; }
    const execution = settingsRequestExecution(req);
    let allowed = false; try { allowed = !!execution && isSettingsReplay(req) && settingsRequestLocalAdmin(req); } catch { /* stale */ }
    if (!allowed || !execution) { json(res, 403, { error: "admin_confirmation_required" }); return true; }
    readBody(req, 256 * 1024).then(async (bytes) => {
      execution.assert();
      if ((ctx.hubMemberOwner?.() ?? null) !== api) { json(res, 409, { ok: false, error: "unavailable" }); return; }
      // Asked again before each item goes out: the confirmed change, its live administrator and the same member (G2).
      const current = () => { try { return settingsRequestLocalAdmin(req) && (ctx.hubMemberOwner?.() ?? null) === api; } catch { return false; } };
      try { json(res, 200, { ok: true, ...(await api.apply(JSON.parse(bytes.toString("utf8")), current)) }); } catch (err) { refused(err); }
    }).catch(() => json(res, 400, { ok: false, error: "invalid" }));
    return true;
  }

  const caller = guestSettingsCaller(req, url, ctx);
  if (!caller) { json(res, 403, { error: "admin_required" }); return true; }
  // A read: the same live caller and the same composed member when the Hub answers.
  const read = (run: () => Promise<unknown>) => {
    void run().then(value => {
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" });
      if ((ctx.hubMemberOwner?.() ?? null) !== api) return json(res, 409, { ok: false, error: "unavailable" });
      json(res, 200, { ok: true, value });
    }, refused);
    return true;
  };
  // A write: its body, then the caller and member checked again before anything is sent. A read with a body (a search,
  // a group preview) is also checked after the Hub answers, before anything it disclosed goes out (G1).
  const write = (max: number, run: (body: Record<string, unknown>, op: string) => Promise<unknown>, disclose = false) => {
    readBody(req, max).then(async (bytes) => {
      if (guestSettingsCaller(req, url, ctx) !== caller) { json(res, 401, { error: "no longer authorized" }); return; }
      if ((ctx.hubMemberOwner?.() ?? null) !== api) { json(res, 409, { ok: false, error: "unavailable" }); return; }
      const body = JSON.parse(bytes.toString("utf8") || "{}") as unknown;
      if (!body || typeof body !== "object" || Array.isArray(body)) { json(res, 400, { ok: false, error: "invalid" }); return; }
      // A write's retry must replay, not repeat (G10): the caller names it with its Idempotency-Key. Reads need none.
      if (!disclose && operationId === undefined) { json(res, 400, { ok: false, error: "idempotency_key_required" }); return; }
      let value: unknown;
      try { value = await run(body as Record<string, unknown>, operationId ?? randomUUID()); } catch (err) { refused(err); return; }
      if (disclose && guestSettingsCaller(req, url, ctx) !== caller) { json(res, 401, { error: "no longer authorized" }); return; }
      if (disclose && (ctx.hubMemberOwner?.() ?? null) !== api) { json(res, 409, { ok: false, error: "unavailable" }); return; }
      json(res, 200, { ok: true, value });
    }).catch(() => json(res, 400, { ok: false, error: "invalid" }));
    return true;
  };

  if (path === "/api/hub/member/agents") {
    if (method !== "GET") { json(res, 405, { error: "method_not_allowed" }); return true; }
    const state = api.state();
    if (state !== "ready") { json(res, 200, { ok: true, state }); return true; }   // an older Hub: hubTooOld, nothing sent
    void api.read("view", { ...(cursor ? { cursor } : {}) }).then(value => {
      if (guestSettingsCaller(req, url, ctx) !== caller) return json(res, 401, { error: "no longer authorized" });
      if ((ctx.hubMemberOwner?.() ?? null) !== api) return json(res, 409, { ok: false, error: "unavailable" });
      // S-324: the realm a group grant from this page names (the paired owner's; the Hub's group rows carry none).
      json(res, 200, { ok: true, state, value, groupRealm: api.groupRealm() });
    }, refused);
    return true;
  }
  let r: RegExpExecArray | null;
  if ((r = m(`/(${id})`)) && method === "GET") return read(() => api.read("detail", { exposureId: r![1] }));
  if ((r = m(`/(${id})/grants`)) && method === "GET") return read(() => api.read("grants", { exposureId: r![1], ...(cursor ? { cursor } : {}) }));
  if ((r = m(`/(${id})/previous`)) && method === "GET") return read(() => api.read("previous-view", { exposureId: r![1] }));
  if ((r = m(`/(${id})/activity`)) && method === "GET") return read(() => api.read("activity", { exposureId: r![1] }));
  if ((r = m(`/(${id})/rooms`)) && method === "GET") return read(() => api.read("rooms", { exposureId: r![1], ...(cursor ? { cursor } : {}) }));
  const exposureId = (r = m(`/(${id})(?:/.*)?`)) ? r[1]! : null;
  if (!exposureId) { json(res, 404, { error: "not_found" }); return true; }
  // Reads that carry a body (a search query or pasted list, a group preview): POST, never stored.
  if (m(`/${id}/search`) && method === "POST") return write(64 * 1024, body => api.read("search", { ...body, exposureId }), true);
  if (m(`/${id}/grant-preview`) && method === "POST") return write(8192, body => api.read("grant-preview", { ...body, exposureId }), true);
  // Narrowing and the owner's own agent text, at once (G2).
  if ((r = m(`/${id}/grants/(${id})`)) && method === "DELETE") { const grantId = r[1]!; return write(1024, (body, op) => api.write("revoke", { grantId, revision: body.revision }, op)); }
  if (m(`/${id}/pause`) && method === "POST") return write(1024, (body, op) => api.write("sharing", { exposureId, revision: body.revision, sharingEpoch: body.sharingEpoch, paused: true }, op));
  if (m(`/${id}/intro`) && method === "PUT") return write(16 * 1024, (body, op) => api.write("intro", { exposureId, revision: body.revision, text: body.text }, op));
  if (m(`/${id}/quota`) && method === "PUT") return write(1024, (body, op) => api.write("quota", { exposureId, revision: body.revision, visible: body.visible }, op));
  if (m(`/${id}/test`) && method === "POST") return write(1024, (_b, op) => api.write("test", { exposureId }, op));   // #5946
  if (m(`/${id}/room-discovery`) && method === "PUT") return write(1024, (body, op) => api.write("room-discovery", { exposureId, exposureRevision: body.exposureRevision, ifRevision: body.ifRevision, findable: body.findable }, op));
  if ((r = m(`/${id}/rooms/(${id})`)) && method === "DELETE") { const roomId = r[1]!; return write(1024, (_b, op) => api.write("room-remove", { exposureId, roomId }, op)); }
  json(res, 405, { error: "method_not_allowed" }); return true;
}
