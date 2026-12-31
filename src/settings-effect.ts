import { getLocale, t } from "./locale.js";
import { RequestContextControlDecisionSchema, RequestContextControlViewSchema, type RequestContextControlView } from "./request-context-control-api.js";
import {parseHostAlertSettings,type HostAlertSettings} from './host-monitoring-alert-settings.js';
import { applyUpdatesPatch } from "./update-settings.js";
import { monitoringConfig, parseMonitoringSettings } from "./host-monitoring-config.js";
import { clearReportingParent } from "./reporting-lines.js";
import { addsSecondGeneral, generalNames, isWebOnlyFleetConfig } from "./web-only-fleet.js";
import { createInstanceAdapterFields } from "./adapters/create-fields.js";

/**
 * #3008 G1 / #3021 review: a change that leaves a fleet with no chat connection with more Generals than one (or than it
 * had) is refused before it is proposed — and so is "every agent is a General" in its defaults, which the next new agent
 * would turn into a second one.
 */
function assertOneGeneral(before: unknown, after: unknown): void {
  const a = after as Parameters<typeof generalNames>[0] & Parameters<typeof isWebOnlyFleetConfig>[0], b = before as typeof a;
  if (!a || !isWebOnlyFleetConfig(a)) return;
  if (generalNames(a).length > Math.max(1, generalNames(b).length)) throw new SettingsConfirmationError(409, "one_general");
  if (a.defaults?.general_topic === true && b?.defaults?.general_topic !== true) throw new SettingsConfirmationError(409, "one_general");
}
import { setNoticeMode } from "./notice-delivery.js";
import { PUBLIC_TUNNEL_SECRET_ID } from "./public-tunnel-config.js";
import { normalizeSettingsDefaultsPatch, normalizeSettingsInstancePatch } from "./settings-instance-patch.js";
import { basename } from "node:path";
import { agentConflict, draftQuickstart, draftWebOnly, newConnectionConflict, planQuickstart, validateWizardInput, webOnlyConflict, withExistingAgent, withWorkingDirectory, wizardChannels, type WizardPlanInput } from "./quickstart-api.js";
import type { FleetConfig } from "./types.js";
import { channelWithDefaults } from "./config.js";
import { settingsChangeDiff, settingsDisplay, type SettingsChangeDiff } from "./settings-change.js";
import { applyAppearanceChanges, applyGuestsPatch, applyVerifiedAuthorityPatch, guestsConversionFailure, guestsPreconditionFailure, parseAppearanceSettingsBody, parseWebSettingsBody } from "./web-settings-patch.js";
import { SettingsConfirmationError, type LinkNoticeKind, type VerifiedLinkScope } from "./settings-confirmation.js";
import { validateFleetConfig, validateClassicBotConfig } from "./config-validator.js";
import { settingsEffectAuthority, settingsSecretAuthority, type SettingsChangeAuthority } from "./settings-authority.js";
import { namedLinkEffective, quickLinkEffective } from "./authority/web-authority.js";
import { parseNativeInstanceCreate, nativePaneTopicTarget } from "./native-instance-input.js";
import { parseRuntimesSettingsBody } from "./runtime-switches.js";
import { parseGeneralSwitchInput } from "./general-binding.js";
import { settingsFingerprint } from "./settings-transaction.js";
import { parseHubBrowserCertificateApply, type HubBrowserCertificateProposal } from "./hub-browser-certificate-policy.js";
import { parseHubRetention } from "./hub-retention-policy.js";
import { parseAuditAddresses } from "./hub-audit-addresses-policy.js";
import { parseHubMembership } from "./hub-membership-settings.js";
import { parseHubRoomHistory } from "./hub-room-history-settings.js";
import { parseHubAccountRecognition } from "./hub-account-recognition-settings.js";
import { CLOCK_COMMANDS, hostClockSupported, isClockMethod } from "./host-clock.js";
import { settingsSummary, summaryLine, summaryMessage, translatedSummary, type SettingsSummaryLine, type SettingsSummaryPresentation } from "./settings-summary.js";
import { isConnectorMutation } from "./connector-settings.js";
import { hostUpdateAckError, hostUpdatePlan } from "./web-host-install.js";
import { LATEST_ACK_FIELD } from "./cli-audited.js";
import { hostFacts, runtimeFacts } from "./cli-registry.js";
import { INSTALLABLE_CLIS, isInstallableCli } from "./runtime-cli-install.js";
import { pilotTrustChoice } from "./hub/join/certificate-trust.js";
import { ENROLMENT_CODE, parseCompanyAddress } from "./hub/join/descriptor.js";

export interface SettingsSecretProof {
  readonly key: string; readonly secret: string; readonly previous?: string;
  readonly remainingMs: number; readonly binding?: { group_id: string; general_channel_id?: string | null };
  discard(): void;
}
export interface SettingsEffectContext {
  config: FleetConfig | null; classic: Record<string, any>;
  requestContextControl?(): RequestContextControlView | null;
  hostMonitoringAvailable?(): boolean;
  hostMonitoringDrive?(): string | undefined;
  hostAlertSettings?():HostAlertSettings;
  proof?(kind: "provider" | "secret" | "binding", target: string, verification: string, binding?: string, key?: string): SettingsSecretProof | null;
  generalLocation?(input: unknown): { summary: string[]; summary_i18n?: SettingsSummaryPresentation; connections: string[] };
  /** S3c (S-55): a Hub exposure publish's summary (absent: no Hub member here). Throws on a refused input. */
  hubBrowserCertificate?(input: unknown, binding: string): HubBrowserCertificateProposal;
  hubMembership?(): { enabled: boolean };
  hubRoomHistory?(): { enabled: boolean };
  /** M-5947: the current pairing's switch as Settings shows it; null: no Hub membership runs. */
  hubAccountRecognition?(): { on: boolean; available: boolean; binding: string; hub: { name: string; webOrigin: string }; account: string } | null;
  hubPilotTrust?(): { enabled: boolean };
  hubExposure?(input: unknown): { summary: string[]; summary_i18n?: SettingsSummaryPresentation };
  /** M-4183 S-322: a held change to this Fleet's shared agents on the Hub (grants, extends, resume, findable on, previous list). */
  /** S-324: `labels` are the names the Hub confirmed when the change was proposed (the confirmation gate resolves them). */
  hubOwnerChanges?(input: unknown, labels?: Readonly<Record<string, string | { name: string; login: string }>>): { summary: string[]; summary_i18n?: SettingsSummaryPresentation };
  /** S3c PR B: a Hub pairing step's summary (connect, confirm the fingerprint, disconnect). Throws on a refused input. */
  hubPairing?(action: "connect" | "confirm" | "disconnect", input: unknown): { summary: string[]; summary_i18n?: SettingsSummaryPresentation };
  /** M-3734: each guest's derived agents now (#1920's access while no grants are saved), for Start from today's guests. */
  guestDerivedScopes?(): Record<string, string[]>;
  /** S-340: a held AgEnD connectors change's summary and fingerprint (connector-settings.ts). Throws ConnectorSettingsError. */
  connectorChange?(method: string, path: string, body: unknown, binding: string): { summary: SettingsSummaryLine[]; fingerprint: unknown; stdioCommand?: true };
}
/** The dashboard's host CLI installs (web-host-install.ts): the change this gate holds is "install <CLI>" — only its id is ever in the request. */
/** M-4267: Settings' Sync time now (src/host-clock.ts). */
export const LOCAL_PANE_ROOT_PATH = "/api/settings/local-pane-root";
/** M-5947: only an administrator proposes it (settings-http-confirmation.ts); over the fixed public link, a verified one (#6243). */
export const HUB_ACCOUNT_RECOGNITION_PATH = "/api/settings/hub/account-recognition";
export const HOST_CLOCK_SYNC_PATH = "/api/settings/host-clock/sync";
/**
 * #6243: the held changes that need a verified admin when they come over a public link — to propose one and to apply it
 * (settings-http-confirmation.ts, FleetManager.verifiedLinkAdmin). On the AgEnD computer and its network they are as they
 * were. "fixed": the temporary link refuses them. "any": connecting to a Hub with a code, from a verified admin over
 * either link (disconnecting and cancelling stay any admin's, as removing an organization connection is).
 */
export const linkVerifiedChange = (method: string, path: string): VerifiedLinkScope | null =>
  isConnectorMutation(method, path) ? "fixed" : method === "POST" && (path === HOST_CLOCK_SYNC_PATH || path === LOCAL_PANE_ROOT_PATH || /^\/api\/hub\/member\/company-join\/(?:start|resume|repair-trust|reconnect)$/.test(path))
    || method === "PUT" && path === HUB_ACCOUNT_RECOGNITION_PATH ? "fixed"
    : method === "POST" && /^\/api\/hub\/member\/pairing\/(?:connect|confirm)$/.test(path) ? "any" : null;
/**
 * #6243: the changes that, asked for or applied over a public link, always post a Notice, since they outlast the browser that made them: the Fleet
 * starts connecting to a Hub (organization sign-in, Reconnect, or a code's last step), or account recognition is turned on.
 */
export const linkNoticeOf = (method: string, path: string, body: unknown): LinkNoticeKind | null =>
  method === "POST" && /^\/api\/hub\/member\/(?:company-join\/(?:start|reconnect)|pairing\/confirm)$/.test(path) ? "hub"
    : method === "PUT" && path === HUB_ACCOUNT_RECOGNITION_PATH && (body as { enabled?: unknown } | null)?.enabled === true ? "recognition" : null;
export const HOST_CLI_PATHS: ReadonlySet<string> = new Set(["/ui/host-install", "/ui/host-update", "/ui/host-native-switch", "/ui/host-npm-remove"]);
/**
 * AGEND-148 (Prism R3 on #3539): installing — and so Updating — an AI CLI on a paired Windows computer from the dashboard (runtime-api.ts). The Update button reuses this route, and Install
 * had inherited it unguarded; both are held changes like the host's. Only the CLI's id is ever in the request; which version, folder and checks are the Runtime's (the pinned table).
 */
const RUNTIME_CLI_INSTALL_PATH = /^\/ui\/runtimes\/machines\/([a-f0-9-]{36})\/cli-install$/;
export const isRuntimeCliInstallPath = (path: string): boolean => RUNTIME_CLI_INSTALL_PATH.test(path);
/** Any dashboard route that installs or updates an AI CLI somewhere (the AgEnD computer, or a paired one): only a signed-in local administrator proposes it, never over the public link. */
export const isCliInstallPath = (path: string): boolean => HOST_CLI_PATHS.has(path) || isRuntimeCliInstallPath(path);
export function isSettingsMutation(method: string, path: string): boolean {
  if (method === "POST" && path === "/api/settings/request-context") return true;
  if (method === "POST" && /^\/api\/hub\/member\/company-join\/(start|resume|repair-trust|reconnect|remove)$/.test(path)) return true;
  if (method === "PUT" && (path === "/api/settings/hub/membership" || path === "/api/settings/hub/pilot-trust" || path === "/api/settings/hub/room-history" || path === HUB_ACCOUNT_RECOGNITION_PATH)) return true;
  if (method === "POST" && path === "/api/settings/hub/browser-certificate/apply") return true;
  if (method === "PUT" && (path === "/api/settings/hub/retention" || path === "/api/settings/hub/audit-addresses")) return true;
  if (method === "PUT" && (path === "/api/settings/hub/run" || path === "/api/settings/hub/preview")) return true;   // #3451 (M-2682)
  if (method === "POST" && path === "/api/settings/general-location") return true;
  if (method === "POST" && path === LOCAL_PANE_ROOT_PATH) return true;
  if (method === "POST" && path === HOST_CLOCK_SYNC_PATH) return true;   // M-4267: sets this computer's clock (as root)
  if (method === "POST" && path === "/api/hub/member/exposures") return true;      // S3c: an owner's publish/revise
  if (method === "POST" && path === "/api/hub/member/agents/changes") return true;   // M-4183 S-322: widening who may ask (G2)
  if (method === "POST" && /^\/api\/hub\/member\/pairing\/(?:connect|confirm|disconnect)$/.test(path)) return true;   // S3c PR B
  if (method === "POST" && path === "/api/settings/public-tunnel-token/apply") return true;
  if (isConnectorMutation(method, path)) return true;   // S-340: AgEnD connectors (a server, its agents, a tools review)
  // AGEND-144 (Prism on #3536/#3539): installing an AI CLI on the AgEnD computer from the dashboard is a held change like any other that acts on the host.
  if (method === "POST" && HOST_CLI_PATHS.has(path)) return true;
  // AGEND-148: and on a paired Windows computer (Install, and the Runtime's Update which is that install over an older copy). The computer's owner's own switch is asked there, separately.
  if (method === "POST" && isRuntimeCliInstallPath(path)) return true;
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) return false;
  return /^\/api\/settings\/(?:fleet\/(?:defaults|channels|web|appearance|runtimes|monitoring|updates|host-alerts|instances(?:\/[^/]+)?)|classic\/(?:defaults|channels\/[^/]+)|(?:provider-secrets|secrets)\/[^/]+\/apply|connections\/[^/]+\/(?:secret|binding)\/apply|quickstart\/commit)$/.test(path)
    || path === "/ui/config" || path === "/ui/instances" || /^\/ui\/instances\/[^/]+\/delete$/.test(path);
}
function record(body: unknown): Record<string, any> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new SettingsConfirmationError(400, "invalid_settings_body");
  return body as Record<string, any>;
}
/**
 * #3326 finding 1 (alpha.6 feedback #2c): the Hub changes — membership, retention, the browser certificate, publishing an
 * agent, the pairing steps — change no chat connection, so like General's location (and settingsEffectAuthority's own rule
 * for a change with no connection targets) they are the primary General's to confirm. Scoped to no connection and no
 * General, no card was ever posted and "Apply now" never showed, while the page said to confirm in General.
 */
const HUB_AUTHORITY = { connections: [] as string[], primaryGeneral: true, unknown: false };
// #3352 review F1 (security): of these, the ones that open the fleet outward — trusting a Hub (pairing connect / confirm),
// publishing an agent to it, replacing the Hub's browser certificate — are never confirmed by their asker's own browser
// ("Apply now", #2170), as #2453 §0.2 drew for the named link: a hijacked or left-open verified browser must not pair with a
// Hub of its choosing and publish an agent there. They take the primary General's card (or the host). Membership on/off,
// retention and disconnecting widen nothing and stay self-confirmable.
/** A pure projection. Original handler validation still runs against the admitted baseline. */
export function prepareSettingsEffect(method: string, path: string, body: unknown, context: SettingsEffectContext, binding?: string, key?: string): {
  diff: SettingsChangeDiff | null; proof?: SettingsSecretProof;
} {
  const cfg = context.config, before: any = { fleet: structuredClone(cfg), classic: structuredClone(context.classic) }, after = structuredClone(before);
  const operation = `${method} ${path}`;
  if (path === "/api/settings/request-context") {
    const parsed = RequestContextControlDecisionSchema.safeParse(body);
    if (method !== "POST" || !parsed.success) throw new SettingsConfirmationError(400, "invalid-request");
    const input = parsed.data;
    if (input.action === "check") return { diff: null };
    const view = RequestContextControlViewSchema.safeParse(context.requestContextControl?.());
    if (!view.success) throw new SettingsConfirmationError(503, "unavailable");
    if (input.action === "enable" && view.data.enableUnavailable)
      throw new SettingsConfirmationError(409, t("request_context_control.enableUnavailable"));
    if (input.revision !== view.data.revision || input.action === "resolve" && !view.data.blockers.some(b => b.id === input.blockerId && b.action === input.resolution))
      throw new SettingsConfirmationError(409, "stale");
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    const suffix = input.action === "resolve" ? input.resolution : input.action;
    const keys = { enable: "enableTitle", disable: "confirmTitle", "stop-waiting": "waitTitle", "stop-work": "stopTitle", decline: "decline", withdraw: "withdraw", acknowledge:"ackTitle", retire:"retireTitle" } as const;
    const line = (backend: string, ui: string, ...args: (string | number)[]) => summaryLine(t(`request_context_control.${backend}`, ...args), summaryMessage(`requestContextControl.${ui}`, ...args));
    // M-3963: a grouped earlier result names how many messages the one Acknowledge covers.
    const group = input.action === "resolve" && input.resolution === "acknowledge" ? view.data.blockers.find(b => b.id === input.blockerId && (b.count ?? 1) > 1) : undefined;
    const groupTitle = group?.id.startsWith("legacy-uncertain-all:") ? "ackAllTitle" : "ackManyTitle";
    const summary = [group ? line(groupTitle, groupTitle, group.count!) : line(suffix, keys[suffix])];
    if (input.action === "enable") {
      summary.push(line("floor", "floorBefore"));
      if (view.data.goBack) {
        const options: Intl.DateTimeFormatOptions = getLocale() === "zh-TW"
          ? { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: view.data.goBack.timeZone }
          : { dateStyle: "medium", timeStyle: "short", timeZone: view.data.goBack.timeZone };
        summary.push(line("goBack", "goBack", new Intl.DateTimeFormat(getLocale(), options).format(new Date(view.data.goBack.availableUntil))));
      }
      if (view.data.restartCount) summary.push(line("restart", "restart", view.data.restartCount));
    } else if (input.action === "disable") summary.push(line("offBody", "confirmBody"));
    else if (input.action === "resolve" && input.resolution === "stop-work") {
      summary.push(line("stopBody", "stopBody"));
      if(view.data.goBack)summary.push(line("stopGoBack","stopGoBack"));
    }
    else if (input.action === "resolve" && input.resolution === "stop-waiting") summary.push(line("waitBody", "waitBody"));
    else if (input.action === "resolve" && input.resolution === "acknowledge")summary.push(group ? line("ackManyBody", "ackManyBody") : line("ackBody","ackBody"));
    else if (input.action === "resolve" && input.resolution === "retire") {
      summary.push(line("retireBody", "retireBody"));
      // M-3897 (Sentinel's Go back contract): a retirement ends Go back for the latest update; say so when it is offered.
      if (view.data.goBack) {
        const options: Intl.DateTimeFormatOptions = getLocale() === "zh-TW"
          ? { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: view.data.goBack.timeZone }
          : { dateStyle: "medium", timeStyle: "short", timeZone: view.data.goBack.timeZone };
        summary.push(line("retireGoBack", "retireGoBack", new Intl.DateTimeFormat(getLocale(), options).format(new Date(view.data.goBack.availableUntil))));
      }
    }
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, input, view.data]),
      ...settingsSummary(summary), affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  if(path==='/api/settings/fleet/host-alerts'){
    if(method!=='PUT'||!context.hostAlertSettings)throw new SettingsConfirmationError(503,'host_alert_unavailable');
    let next:HostAlertSettings,previous:HostAlertSettings;
    try{next=parseHostAlertSettings(body);previous=parseHostAlertSettings(context.hostAlertSettings());}catch{throw new SettingsConfirmationError(400,'invalid_alert_settings');}
    const fingerprint=settingsFingerprint([operation,previous,next]);if(settingsFingerprint(previous)===settingsFingerprint(next))return {diff:null};
    const diff=settingsChangeDiff({}, {}, {operation,force:true})!;
    const summary=[`Host alerts: Needs you ${next.needsYou?'on':'off'}; General ${next.general?'on':'off'}`,...Object.entries(next.rules).map(([key,r])=>`${key}: ${r.kind}; warning ${r.warning}; urgent ${r.urgent}; clear ${r.clear}; holds ${r.warningMs}/${r.urgentMs}/${r.clearMs} ms; samples ${r.warningSamples}/${r.urgentSamples}${r.kind==='memory'?`; critical only ${r.criticalOnly===true?'on':'off'}`:''}`)];
    return {diff:{...diff,fingerprint,summary,affectedConnections:[]}};
  }
  // M-4267: Sync time now runs one of two fixed commands (src/host-clock.ts). The body names only which one the page was
  // shown ({ method }); the route runs it only if this computer's plan is still that one (#4991 r1).
  if (path === HOST_CLOCK_SYNC_PATH) {
    const input = record(body);
    if (method !== "POST" || Object.keys(input).length !== 1 || !isClockMethod(input.method)) throw new SettingsConfirmationError(400, "host_clock_args");
    if (!hostClockSupported(process.platform)) throw new SettingsConfirmationError(404, "host_clock_unavailable");
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, input.method]),
      ...settingsSummary([translatedSummary("host_clock.sync", CLOCK_COMMANDS[input.method])]), affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  if (path === "/ui/host-install") {
    const input = record(body);
    if (method !== "POST" || Object.keys(input).length !== 1 || typeof input.backend !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(input.backend))
      throw new SettingsConfirmationError(400, "install_args");
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, input.backend]),
      ...settingsSummary([translatedSummary("host_cli.install_confirm", input.backend)]), affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  if (path === "/api/settings/hub/browser-certificate/apply") {
    if (method !== "POST" || !cfg || !binding || !context.hubBrowserCertificate) throw new SettingsConfirmationError(404, "unavailable");
    let input, proposal;
    try { input = parseHubBrowserCertificateApply(body); proposal = context.hubBrowserCertificate(input, binding); }
    catch { throw new SettingsConfirmationError(409, "conflict"); }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, input, proposal.certificate]),
      ...settingsSummary([translatedSummary("hub.browserCertificate.replace"), translatedSummary("hub.browserCertificate.fingerprint", proposal.certificate.fingerprint256),
        translatedSummary("hub.browserCertificate.expires", proposal.certificate.validTo),
        ...(proposal.certificate.selfSigned ? [translatedSummary("hub.browserCertificate.selfSigned")] : [])]),
      affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  // AGEND-136: the Update button beside Install (#3542's held install is `/ui/host-install` above; an update is that change with the audited release in it).
  if (path === "/ui/host-update") {
    if (method !== "POST") throw new SettingsConfirmationError(404, "unavailable");
    const b = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
    // The request is exactly `{ backend }` naming a CLI that has an update and an audited release to go to (the release is the server's, never the page's; the change shows it) — and, for the one named
    // exception (the vendor's latest, not audited), `{ backend, acceptLatestUnaudited: true }` (AGEND-154, Prism P2-1 on #3552): a page that does not know the exception cannot say it, so it is refused here.
    // Refused before it is proposed, so a held change is never one that cannot run.
    if (!b || typeof b.backend !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(b.backend) || Object.keys(b).some(k => k !== "backend" && k !== LATEST_ACK_FIELD)) throw new SettingsConfirmationError(400, "install_args");
    const plan = hostUpdatePlan(b.backend);
    if (!plan) throw new SettingsConfirmationError(400, "unsupported");
    const ackError = hostUpdateAckError(b.backend, b[LATEST_ACK_FIELD]);
    if (ackError) throw new SettingsConfirmationError(409, ackError);
    const input = { backend: b.backend, target: plan.target }, diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, input]),
      ...settingsSummary([plan.target === null ? translatedSummary("host_cli.update_latest", input.backend) : translatedSummary("host_cli.update", input.backend, plan.target)]), affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  // Switching the Fleet to a native Claude or standalone Codex install and removing the old npm copy are separate held changes.
  // The server chooses the audited release and rechecks which install is active before applying either change.
  if (path === "/ui/host-native-switch" || path === "/ui/host-npm-remove") {
    if (method !== "POST") throw new SettingsConfirmationError(404, "unavailable");
    const b = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
    const migration = hostFacts(b?.backend, "update")?.nativeMigration;
    if (!b || typeof b.backend !== "string" || !migration || Object.keys(b).length !== 1) throw new SettingsConfirmationError(400, "install_args");
    const plan = hostUpdatePlan(b.backend);
    if (path === "/ui/host-native-switch" && (!plan || plan.target === null)) throw new SettingsConfirmationError(400, "unsupported");
    const input = { backend: b.backend, ...(path === "/ui/host-native-switch" ? { target: plan!.target } : {}) }, diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    const summary = migration === "select"
      ? path === "/ui/host-native-switch" ? translatedSummary("host_cli.codex_switch", plan!.target!) : translatedSummary("host_cli.codex_npm_remove")
      : path === "/ui/host-native-switch" ? translatedSummary("host_cli.native_switch", plan!.target!) : translatedSummary("host_cli.npm_remove");
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, input]),
      ...settingsSummary([summary]), affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  if (isRuntimeCliInstallPath(path)) {
    if (method !== "POST") throw new SettingsConfirmationError(404, "unavailable");
    const b = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
    // The request is exactly `{ cli }` naming a CLI the Runtime installs from its pinned table: refused before it is proposed, so a held change is never one that cannot run. The one named exception's
    // Update (AGEND-153) is `{ cli, acceptLatestUnaudited: true }` (AGEND-154, Prism P2-1 on #3552) — claimed for any other CLI it is refused; whether the CLI is already on that computer (so that the request
    // must carry it) is decided by the route, which can see the computer's inventory.
    if (!b || typeof b.cli !== "string" || Object.keys(b).some(k => k !== "cli" && k !== LATEST_ACK_FIELD)) throw new SettingsConfirmationError(400, "install_args");
    if (!isInstallableCli(b.cli)) throw new SettingsConfirmationError(400, "unsupported");
    if (b[LATEST_ACK_FIELD] !== undefined && (b[LATEST_ACK_FIELD] !== true || runtimeFacts(b.cli, "update")?.kind !== "latest-unaudited")) throw new SettingsConfirmationError(409, "latest_ack_mismatch");
    const machine = RUNTIME_CLI_INSTALL_PATH.exec(path)![1], input = { cli: b.cli, machine, ...(b[LATEST_ACK_FIELD] === true ? { [LATEST_ACK_FIELD]: true } : {}) }, diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, input]),
      // AGEND-153: a CLI whose update is the named exception is, when it is already on that computer, taken to the vendor's newest release — the held change says so in its own words.
      ...settingsSummary([translatedSummary("runtime_cli.install", input.cli, INSTALLABLE_CLIS[b.cli].version, machine.slice(0, 8)), ...(runtimeFacts(b.cli, "update")?.kind === "latest-unaudited" ? [translatedSummary("runtime_cli.update_latest", input.cli, machine.slice(0, 8))] : [])]), affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  if (path === "/api/settings/hub/audit-addresses") {
    if (method !== "PUT" || !cfg) throw new SettingsConfirmationError(404, "unavailable");
    let ask;
    try { ask = parseAuditAddresses(body); } catch { throw new SettingsConfirmationError(400, "invalid"); }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, ask]),
      ...settingsSummary([translatedSummary(ask.on ? "hub.auditAddresses.on" : "hub.auditAddresses.off")]),
      affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  if (path === "/api/settings/hub/retention") {
    if (method !== "PUT" || !cfg) throw new SettingsConfirmationError(404, "unavailable");
    let policy;
    try { policy = parseHubRetention(body); } catch { throw new SettingsConfirmationError(400, "invalid_retention"); }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, policy]),
      ...settingsSummary([translatedSummary("hub.retention.content", policy.contentDays), translatedSummary("hub.retention.events", policy.eventDays), translatedSummary("hub.retention.purge")]),
      affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  // #3451 (M-2682): the host owner's Hub switches — "Run this Hub" (hub.enabled) and "HTML previews on this Hub"
  // (hub.web.preview_port). Their routes save only as a confirmed replay, so like retention they are proposed here first;
  // the route re-checks everything (initialized, conflicts, a free port, an unfinished sealed commit) at the replay.
  // Starting the Hub or opening a preview port opens a listener: outward. AGEND-122: confirmed as any change is (a signed-in
  // admin's Apply now). Stopping and turning previews off widen nothing.
  if (path === "/api/settings/hub/run" || path === "/api/settings/hub/preview") {
    if (method !== "PUT" || !cfg) throw new SettingsConfirmationError(404, "unavailable");
    const b = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const run = path === "/api/settings/hub/run";
    if (typeof b.enabled !== "boolean") throw new SettingsConfirmationError(400, run ? "invalid" : "invalid_port");
    const port = b.port;
    if (!run && b.enabled && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)) throw new SettingsConfirmationError(400, "invalid_port");
    const input = run ? { enabled: b.enabled } : b.enabled ? { enabled: true, port } : { enabled: false };
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, section: "access", fingerprint: settingsFingerprint([operation, input]),
      ...settingsSummary([run ? translatedSummary(b.enabled ? "hub.run.start" : "hub.run.stop") : b.enabled ? translatedSummary("hub.preview.on", String(port)) : translatedSummary("hub.preview.off")]),
      affectedConnections: [], authority: HUB_AUTHORITY } };
  }
  if (path === "/api/settings/hub/pilot-trust") {
    if (method !== "PUT" || !cfg || !context.hubPilotTrust) throw new SettingsConfirmationError(503, "unavailable");
    const next = parseHubMembership(body), previous = context.hubPilotTrust();
    const diff = settingsChangeDiff({ fleet: { hub_member: { pilot_trust: previous.enabled } } }, { fleet: { hub_member: { pilot_trust: next.enabled } } }, { operation });
    return { diff: diff ? { ...diff, section: "access", ...settingsSummary([translatedSummary(next.enabled ? "hub.pilotTrust.enable" : "hub.pilotTrust.disable")]), affectedConnections: [], authority: HUB_AUTHORITY } : null };
  }
  if (path === HUB_ACCOUNT_RECOGNITION_PATH) {
    const now = context.hubAccountRecognition?.();
    if (method !== "PUT" || !cfg || !now) throw new SettingsConfirmationError(503, "unavailable");
    let next: ReturnType<typeof parseHubAccountRecognition>;
    try { next = parseHubAccountRecognition(body); } catch { throw new SettingsConfirmationError(400, "invalid_hub_account_recognition"); }
    if (next.enabled && (!now.available || next.binding !== now.binding)) throw new SettingsConfirmationError(409, "unavailable");
    const diff = settingsChangeDiff({ fleet: { hub_member: { account_recognition: now.on } } }, { fleet: { hub_member: { account_recognition: next.enabled } } }, { operation });
    // The Hub writes its own name: plain text here, no formatting, disguised link or mention where the card goes to chat. Without one, its address.
    const hubShown = now.hub.name ? settingsDisplay(now.hub.name) : now.hub.webOrigin;
    return { diff: diff ? { ...diff, section: "access", ...settingsSummary(next.enabled
      ? [translatedSummary("hub.accountRecognition.enable", hubShown, now.account), translatedSummary("hub.accountRecognition.notice")] : [translatedSummary("hub.accountRecognition.disable")]),
      affectedConnections: [], authority: HUB_AUTHORITY } : null };
  }
  if (path === "/api/settings/hub/room-history") {
    if (method !== "PUT" || !cfg || !context.hubRoomHistory) throw new SettingsConfirmationError(503, "unavailable");
    let next: { enabled: boolean }, previous: { enabled: boolean };
    try { next = parseHubRoomHistory(body); previous = context.hubRoomHistory(); }
    catch { throw new SettingsConfirmationError(400, "invalid_hub_room_history"); }
    const diff = settingsChangeDiff({ fleet: { hub_member: { room_history: previous.enabled } } }, { fleet: { hub_member: { room_history: next.enabled } } }, { operation });
    return { diff: diff ? { ...diff, section: "access", ...settingsSummary([translatedSummary(next.enabled ? "hub.roomHistory.enable" : "hub.roomHistory.disable")]),
      affectedConnections: [], authority: HUB_AUTHORITY } : null };
  }
  if (path === "/api/settings/hub/membership") {
    if (method !== "PUT" || !cfg || !context.hubMembership) throw new SettingsConfirmationError(503, "unavailable");
    let next: { enabled: boolean }, previous: { enabled: boolean };
    try { next = parseHubMembership(body); previous = context.hubMembership(); }
    catch { throw new SettingsConfirmationError(400, "invalid_hub_membership"); }
    const diff = settingsChangeDiff({ fleet: { hub_member: previous } }, { fleet: { hub_member: next } }, { operation });
    return { diff: diff ? { ...diff, section: "access", ...settingsSummary([translatedSummary(next.enabled ? "hub.membership.enable" : "hub.membership.disable")]),
      affectedConnections: [], authority: HUB_AUTHORITY } : null };
  }
  // #2453 (§0.2): the trusted effect — the named-link option off before, on after — marks the change as one that opens a
  // public link (a Notice for every confirmation from another device; never over a link while a code is asked).
  // §0.3: likewise the quick-link option, on its value as in force (explicit, else the release default) before and after.
  const opensPublicLink = () => (!namedLinkEffective(before.fleet?.web?.verified_authority) && namedLinkEffective(after.fleet?.web?.verified_authority))
    || (!quickLinkEffective(before.fleet?.web?.verified_authority) && quickLinkEffective(after.fleet?.web?.verified_authority));
  const scoped = (diff: SettingsChangeDiff | null, authority?: SettingsChangeAuthority): SettingsChangeDiff | null => diff
    ? { ...diff, authority: authority ?? settingsEffectAuthority(before.fleet, after.fleet, before.classic, after.classic), ...(opensPublicLink() ? { opensLink: true as const } : {}) } : null;
  const secret = (path === "/api/settings/public-tunnel-token/apply" ? `/api/settings/secrets/${PUBLIC_TUNNEL_SECRET_ID}/apply` : path).match(/^\/api\/settings\/(?:provider-secrets|secrets)\/([^/]+)\/apply$/);
  const connection = path.match(/^\/api\/settings\/connections\/([^/]+)\/(secret|binding)\/apply$/);
  // S-340: an AgEnD connectors change. A stdio server is a command run as the Fleet's account, so like every Fleet setting
  // it is confirmed; the plan is the handler's own (connector-settings.ts), and no secret value is in the request.
  if (isConnectorMutation(method, path)) {
    if (!cfg || !context.connectorChange || !binding) throw new SettingsConfirmationError(503, "connectors_unavailable");
    let plan: { summary: SettingsSummaryLine[]; fingerprint: unknown; stdioCommand?: true };
    try { plan = context.connectorChange(method, path, body, binding); }
    catch (err) {
      const e = err as { status?: number; code?: string; problems?: unknown };
      const problems = Array.isArray(e?.problems) && e.problems.every((p): p is string => typeof p === "string") && e.problems.length ? [...e.problems] : undefined;
      throw new SettingsConfirmationError(typeof e?.status === "number" ? e.status : 400, typeof e?.code === "string" ? e.code : "invalid_connector_change", undefined, problems);
    }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, fingerprint: settingsFingerprint([operation, plan.fingerprint]), ...settingsSummary(plan.summary),
      affectedConnections: [], authority: { connections: [], primaryGeneral: true, unknown: false }, ...(plan.stdioCommand ? { stdioCommand: true as const } : {}) } };
  }
  if (path === LOCAL_PANE_ROOT_PATH) {
    if (method !== "POST" || !cfg || !body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) {
      throw new SettingsConfirmationError(400, "invalid_local_pane_root");
    }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, ...settingsSummary([translatedSummary("local_pane_root.confirm")]),
      affectedConnections: [], authority: { connections: [], primaryGeneral: true, unknown: false } } };
  }
  if (path === "/api/settings/general-location") {
    if (method !== "POST" || !cfg || !context.generalLocation) throw new SettingsConfirmationError(400, "general_location_unavailable");
    const input = parseGeneralSwitchInput(body), preview = context.generalLocation(input);
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, fingerprint: settingsFingerprint([operation, input]), summary: preview.summary, summary_i18n: preview.summary_i18n,
      affectedConnections: [], authority: { connections: preview.connections, primaryGeneral: true, unknown: false } } };
  }
  // S3c (S-55): publishing (or revising) an exposure to the Hub widens what the Hub may ask — the owner confirms it as
  // any other Settings change; nothing in the fleet config changes, so the effect is the request itself.
  if (path === "/api/hub/member/exposures") {
    if (method !== "POST" || !context.hubExposure) throw new SettingsConfirmationError(404, "hub_member_unavailable");
    let preview: { summary: string[]; summary_i18n?: SettingsSummaryPresentation };
    try { preview = context.hubExposure(body); } catch (err) {
      const code = String((err as { code?: string }).code ?? "conflict");
      throw new SettingsConfirmationError(code === "hub_member_unavailable" ? 404 : 409, code);
    }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, fingerprint: settingsFingerprint([operation, body]), summary: preview.summary, summary_i18n: preview.summary_i18n, affectedConnections: [],
      authority: HUB_AUTHORITY } };
  }
  // M-4183 S-322 (design §2 G2): one batch that widens who may ask this Fleet's shared agents. Like publish, nothing in
  // the fleet config changes: the effect is the request, and each item's operation id is held with it, so a retried
  // Apply replays on the Hub instead of repeating.
  if (path === "/api/hub/member/agents/changes") {
    if (method !== "POST" || !context.hubOwnerChanges) throw new SettingsConfirmationError(404, "hub_member_unavailable");
    let preview: { summary: string[]; summary_i18n?: SettingsSummaryPresentation };
    try { preview = context.hubOwnerChanges(body); } catch (err) {
      const code = String((err as { code?: string }).code ?? "conflict");
      throw new SettingsConfirmationError(code === "hub_member_unavailable" ? 404 : code === "invalid" ? 400 : 409, code);
    }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, fingerprint: settingsFingerprint([operation, body]), summary: preview.summary, summary_i18n: preview.summary_i18n, affectedConnections: [],
      authority: HUB_AUTHORITY } };
  }
  if (/^\/api\/hub\/member\/company-join\/(start|resume|repair-trust|reconnect|remove)$/.test(path)) {
    const b = record(body), start = path.endsWith("/start"), repair = path.endsWith("/repair-trust"), reconnect = path.endsWith("/reconnect"), remove = path.endsWith("/remove");
    const pairingOf = (keys: string[], optional: string[] = []) => {
      const given = Object.keys(b).filter(k => !optional.includes(k));
      if (given.length !== keys.length || Object.keys(b).some(k => !keys.includes(k) && !optional.includes(k)) || typeof b.hubId !== "string" || !/^[a-f0-9-]{36}$/.test(b.hubId)
        || typeof b.binding !== "string" || !/^[a-f0-9]{64}$/.test(b.binding)) throw Error();
    };
    let target: string;
    try {
      if (repair) {
        if (Object.keys(b).length !== 1 || typeof b.address !== "string") throw Error();
        const address = parseCompanyAddress(b.address); if (!address.expected || address.invitation) throw Error();
        target = address.webOrigin;
      } else if (start) {
        if (Object.keys(b).some(k => !["address", "label", "handoffId", "code", "trust"].includes(k)) || typeof b.address !== "string" || typeof b.label !== "string" || !b.label.trim() || b.label.length > 120) throw Error();
        if (b.handoffId !== undefined && (typeof b.handoffId !== "string" || !/^[a-f0-9-]{36}$/.test(b.handoffId))) throw Error();
        if (b.code !== undefined && (typeof b.code !== "string" || !ENROLMENT_CODE.test(b.code))) throw Error();
        if (b.trust !== undefined) pilotTrustChoice.parse(b.trust);
        target = parseCompanyAddress(b.address).webOrigin;
      } else if (reconnect) {
        pairingOf(["hubId", "binding", "address"], ["handoffId"]);
        if (typeof b.address !== "string") throw Error();
        if (b.handoffId !== undefined && (typeof b.handoffId !== "string" || !/^[a-f0-9-]{36}$/.test(b.handoffId))) throw Error();
        target = parseCompanyAddress(b.address).webOrigin;
      } else if (remove) {
        pairingOf(["hubId", "binding", "address"]);
        if (typeof b.address !== "string") throw Error();
        target = parseCompanyAddress(b.address).webOrigin;
      } else {
        if (Object.keys(b).length !== 1 || typeof b.operationId !== "string" || !/^[a-f0-9-]{36}$/.test(b.operationId)) throw Error();
        target = b.operationId;
      }
    } catch { throw new SettingsConfirmationError(400, "invalid_company_join"); }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, fingerprint: settingsFingerprint([operation, body]), ...settingsSummary([translatedSummary(repair ? "hub.companyJoin.repair" : reconnect ? "hub.companyJoin.reconnect" : remove ? "hub.companyJoin.remove" : "hub.companyJoin.confirm", target)]), affectedConnections: [],
      authority: HUB_AUTHORITY } };
  }
  const pairingStep = path.match(/^\/api\/hub\/member\/pairing\/(connect|confirm|disconnect)$/);
  if (pairingStep) {
    if (method !== "POST" || !context.hubPairing) throw new SettingsConfirmationError(404, "hub_member_unavailable");
    let preview: { summary: string[]; summary_i18n?: SettingsSummaryPresentation };
    try { preview = context.hubPairing(pairingStep[1] as "connect" | "confirm" | "disconnect", body); } catch (err) {
      const code = String((err as { code?: string }).code ?? "conflict");
      throw new SettingsConfirmationError(code === "hub_member_unavailable" ? 404 : 409, code);
    }
    const diff = settingsChangeDiff({}, {}, { operation, force: true })!;
    return { diff: { ...diff, fingerprint: settingsFingerprint([operation, body]), summary: preview.summary, summary_i18n: preview.summary_i18n, affectedConnections: [],
      authority: HUB_AUTHORITY } };
  }
  if (secret || connection) {
    const payload = record(body), kind = secret ? "provider" : connection![2] as "secret" | "binding", target = decodeURIComponent((secret ?? connection)![1]);
    const proof = context.proof?.(kind, target, String(payload.verification_id ?? ""), binding, key);
    if (!proof || !(proof.remainingMs > 0)) throw new SettingsConfirmationError(422, "verification_expired");
    if (kind === "binding") {
      const channels = cfg?.channels ?? (cfg?.channel ? [cfg.channel] : []), current = channels.find((item, i) => (item.id ?? item.type ?? `channel-${i}`) === target);
      if (!current || !proof.binding) throw new SettingsConfirmationError(422, "invalid_binding_proof");
      const candidate = { ...current, group_id: proof.binding.group_id, options: { ...current.options } };
      if (proof.binding.general_channel_id === null) delete candidate.options.general_channel_id;
      else if (proof.binding.general_channel_id !== undefined) candidate.options.general_channel_id = proof.binding.general_channel_id;
      return { diff: scoped(settingsChangeDiff({ channels: [current] }, { channels: [candidate] }, { operation, force: true }),
        { connections: [target], primaryGeneral: false, unknown: false }), proof };
    }
    const diff = settingsChangeDiff(null, null, { operation, secret: { key: proof.key, before: proof.previous, after: proof.secret }, force: true })!;
    return { diff: scoped({ ...diff, affectedConnections: connection ? [target] : [] },
      settingsSecretAuthority(cfg, connection ? target : undefined, proof.key)), proof };
  }
  let force = false, discarding: string | undefined;
  if (path === "/api/settings/fleet/channels") {
    if (!cfg || !Array.isArray(body)) throw new SettingsConfirmationError(400, "invalid_channels");
    after.fleet.channels = body.map((item: unknown) => {
      const ch = structuredClone(record(item));
      if (typeof ch.group_id === "number") { if (!Number.isSafeInteger(ch.group_id)) throw new SettingsConfirmationError(400, "invalid_channel_id"); ch.group_id = String(ch.group_id); }
      if (typeof ch.options?.general_channel_id === "number") { if (!Number.isSafeInteger(ch.options.general_channel_id)) throw new SettingsConfirmationError(400, "invalid_channel_id"); ch.options.general_channel_id = String(ch.options.general_channel_id); }
      return channelWithDefaults(ch);                                       // #2211: absent = the default, as a load says
    }); delete after.fleet.channel;
    before.fleet.channels = cfg.channels ?? (cfg.channel ? [cfg.channel] : []); delete before.fleet.channel;
  } else if (path === "/api/settings/fleet/defaults") {
    if (!cfg) throw new SettingsConfirmationError(503, "fleet_unavailable");
    after.fleet.defaults = { ...cfg.defaults, ...normalizeSettingsDefaultsPatch(record(body)) };
    if (typeof record(body).tips === "boolean" || record(body).tips === "dm") setNoticeMode(after.fleet, "tips", record(body).tips);
    if (after.fleet.defaults.locale === null || after.fleet.defaults.locale === "") delete after.fleet.defaults.locale;
    if (after.fleet.defaults.tool_set === null || after.fleet.defaults.tool_set === "") delete after.fleet.defaults.tool_set;
  } else if (path === "/api/settings/fleet/web") {
    if (!cfg) throw new SettingsConfirmationError(503, "fleet_unavailable");
    // #1620: read as the handler reads it (one parser): what it would refuse — a read-only web field, a malformed limit —
    // is refused here, never proposed (#1627 review). null = back to the default.
    const parsed = parseWebSettingsBody(body);
    if ("error" in parsed) throw new SettingsConfirmationError(400, "invalid_web_settings");
    const { session: sessionPatch, terminal: terminalPatch } = parsed;
    after.fleet.web = { ...cfg.web };
    if (parsed.notifyLogin !== undefined) setNoticeMode(after.fleet, "login", parsed.notifyLogin);
    if (parsed.echo !== undefined) after.fleet.web.echo_to_channel = parsed.echo;
    if (parsed.logTab !== undefined) after.fleet.web.log_tab = parsed.logTab;
    if (parsed.logThinking !== undefined) after.fleet.web.log_thinking = parsed.logThinking;
    if (parsed.dashboardPreview !== undefined) after.fleet.web.dashboard_preview = parsed.dashboardPreview;
    if (parsed.usageOnPublicLink !== undefined) after.fleet.web.usage_report_on_public_link = parsed.usageOnPublicLink;
    if (parsed.officeLevels !== undefined) after.fleet.web.office_levels = parsed.officeLevels;
    if (parsed.previewCdn !== undefined) after.fleet.web.preview_cdn = parsed.previewCdn;
    if (parsed.loginQr !== undefined) after.fleet.web.login_qr = parsed.loginQr;
    if (parsed.chatArchive) {                                                  // M-3281
      const ca: Record<string, any> = { ...cfg.web?.chat_archive };
      if (parsed.chatArchive.filesMaxGb === null) delete ca.files_max_gb; else ca.files_max_gb = parsed.chatArchive.filesMaxGb;
      if (Object.keys(ca).length) after.fleet.web.chat_archive = ca; else delete after.fleet.web.chat_archive;
    }
    for (const [key, mb] of [["upload_max_file_mb", parsed.uploads?.fileMb], ["upload_max_total_mb", parsed.uploads?.totalMb]] as const) {   // M-4244
      if (mb === null) delete after.fleet.web[key]; else if (mb !== undefined) after.fleet.web[key] = mb;
    }
    if (parsed.publicLink && Object.keys(parsed.publicLink).length) after.fleet.web.public_link = { ...cfg.web?.public_link, ...parsed.publicLink };
    if (sessionPatch) {
      const local: Record<string, any> = { ...cfg.web?.session?.local, ...sessionPatch };
      for (const k of Object.keys(local)) if (local[k] === null) delete local[k];
      after.fleet.web.session = { ...cfg.web?.session, local };
    }
    if (parsed.publicLinkSession) {
      const pl: Record<string, any> = { ...cfg.web?.session?.public_link, ...parsed.publicLinkSession };
      for (const k of Object.keys(pl)) if (pl[k] === null) delete pl[k];
      const session: Record<string, any> = { ...after.fleet.web.session ?? cfg.web?.session };
      if (Object.keys(pl).length) session.public_link = pl; else delete session.public_link;
      after.fleet.web.session = session;
    }
    if (terminalPatch) {
      const wt: Record<string, any> = { ...cfg.web_terminal, ...terminalPatch };
      for (const k of Object.keys(wt)) if (wt[k] === null) delete wt[k];
      after.fleet.web_terminal = wt;
    }
    if (parsed.guests) {
      // M-3734: a grant changed since the page read it is refused here, before any confirmation is asked for.
      if (guestsPreconditionFailure(cfg.web?.guests, parsed.guests)
        || guestsConversionFailure(parsed.guests, parsed.guests.if_grants === "unset" ? context.guestDerivedScopes?.() : undefined)) throw new SettingsConfirmationError(409, "guest_grant_changed");
      const applied = applyGuestsPatch(cfg.web?.guests, parsed.guests);
      if (applied.next) after.fleet.web.guests = applied.next; else delete after.fleet.web.guests;
    }
    if (parsed.verifiedAuthority) {
      const applied = applyVerifiedAuthorityPatch(cfg.web?.verified_authority, parsed.verifiedAuthority);
      if (applied.next) after.fleet.web.verified_authority = applied.next; else delete after.fleet.web.verified_authority;
    }
  } else if (path === "/api/settings/fleet/monitoring") {
    if (!cfg) throw new SettingsConfirmationError(503, "fleet_unavailable");
    const parsed = parseMonitoringSettings(body);
    if ("error" in parsed) throw new SettingsConfirmationError(400, parsed.error);
    const drive=context.hostMonitoringDrive?.();
    before.fleet.monitoring={...monitoringConfig(cfg.monitoring),...(drive?{wsl_drive:drive}:{})};
    const monitoring = { ...before.fleet.monitoring, ...parsed.patch };
    if (monitoring.enabled && context.hostMonitoringAvailable?.() !== true) throw new SettingsConfirmationError(409, "monitoring_unavailable");
    after.fleet.monitoring = monitoring;
  } else if (path === "/api/settings/fleet/updates") {
    // M-3770 1.4 (#4487 review P1): one parser with the handler; each key judged by direction (updatesLoosened, settings-change.ts).
    if (!cfg) throw new SettingsConfirmationError(503, "fleet_unavailable");
    const applied = applyUpdatesPatch(cfg.updates, body);
    if (!applied.ok) throw new SettingsConfirmationError(400, applied.error === "invalid_updates" ? "invalid_updates" : "invalid_updates_body");
    after.fleet.updates = applied.next;
  } else if (path === "/api/settings/fleet/runtimes") {
    if (!cfg) throw new SettingsConfirmationError(503, "fleet_unavailable");
    // M-2255: one parser with the handler; each switch is judged by direction (settings-change.ts).
    const parsed = parseRuntimesSettingsBody(body);
    if ("error" in parsed) throw new SettingsConfirmationError(parsed.status, parsed.error);
    after.fleet.runtimes = { ...cfg.runtimes, ...parsed.patch };
  } else if (path === "/api/settings/fleet/appearance") {
    if (!cfg) throw new SettingsConfirmationError(503, "fleet_unavailable");
    // #1629 r4.1 Q3 (b): one parser with the handler; each limit is judged by direction (settings-change.ts).
    const parsed = parseAppearanceSettingsBody(body);
    if ("error" in parsed) throw new SettingsConfirmationError(400, "invalid_appearance_settings");
    const appearance = applyAppearanceChanges(cfg.web?.appearance, parsed);
    after.fleet.web = { ...cfg.web };
    if (appearance) after.fleet.web.appearance = appearance; else delete after.fleet.web.appearance;
  } else if (path === "/api/settings/classic/defaults") {
    after.classic.defaults = { ...(before.classic.defaults ?? {}), ...record(body) };
    for (const key of ["tool_progress", "reply_completion_guard"]) if (after.classic.defaults[key] === null) delete after.classic.defaults[key];
  } else if (path.startsWith("/api/settings/classic/channels/")) {
    const key = decodeURIComponent(path.split("/").at(-1)!); after.classic.channels ??= {};
    if (!Object.hasOwn(after.classic.channels, key) || !after.classic.channels[key] || typeof after.classic.channels[key] !== "object" || Array.isArray(after.classic.channels[key]))
      throw new SettingsConfirmationError(404, "classic_channel_not_found");
    after.classic.channels = { ...after.classic.channels, [key]: { ...after.classic.channels[key], ...record(body) } };
    for (const key2 of ["model", "auto_pause_after", "tool_progress", "reply_completion_guard", "backend_options"]) if (after.classic.channels[key][key2] === null) delete after.classic.channels[key][key2];
  } else if (path === "/ui/config") {
    if (!cfg) throw new SettingsConfirmationError(503, "fleet_unavailable");
    const patch = record(body);
    if (patch.channel && cfg.channel) {
      if (patch.channel.group_id != null) after.fleet.channel.group_id = patch.channel.group_id;
      if (patch.channel.access) after.fleet.channel.access = patch.channel.access;
    }
    if (patch.defaults) {
      if (patch.defaults.backend) after.fleet.defaults.backend = patch.defaults.backend;
      if (patch.defaults.model) after.fleet.defaults.model = patch.defaults.model;
    }
    if (patch.project_roots) after.fleet.project_roots = patch.project_roots;
  } else if (path === "/api/settings/quickstart/commit" && record(body).web_only === true) {
    // #2233: a web-only setup — the agent alone; no connection and no secret, so nothing in the diff is one.
    const patch = record(body);
    if (!cfg || validateWizardInput(patch)) throw new SettingsConfirmationError(400, "invalid_quickstart");
    if (webOnlyConflict(cfg)) throw new SettingsConfirmationError(409, "connection_exists");
    if (agentConflict(patch as WizardPlanInput, cfg)) throw new SettingsConfirmationError(409, "agent_conflict");
    const draft = draftWebOnly(cfg, withWorkingDirectory(patch) as WizardPlanInput);
    assertOneGeneral(cfg, draft);                                          // #3021 review: this door too
    before.fleet = structuredClone(cfg); after.fleet = draft;
    return { diff: scoped(settingsChangeDiff(before.fleet, draft, { operation: `${operation} instance ${patch.instance_name} (web only)`, force: true })) };
  } else if (path === "/api/settings/quickstart/commit") {
    const patch = record(body); if (!cfg || typeof patch.token !== "string" || typeof patch.token_env !== "string") throw new SettingsConfirmationError(400, "invalid_quickstart");
    if (validateWizardInput(patch)) throw new SettingsConfirmationError(400, "invalid_quickstart");
    const channels = wizardChannels(cfg);
    // #1519 P1 (S1): a new connection only — one that would take another's id or token env is refused, not proposed.
    if (newConnectionConflict(patch as WizardPlanInput, { channels })) throw new SettingsConfirmationError(409, "connection_exists");
    if (agentConflict(patch as WizardPlanInput, cfg)) throw new SettingsConfirmationError(409, "agent_conflict");
    const input = withWorkingDirectory(patch) as WizardPlanInput;
    const plan = planQuickstart(withExistingAgent(input, cfg), { channels, has_fleet: !!Object.keys(cfg.instances).length, backends: [] });
    const draft = draftQuickstart(cfg, input, plan);
    const normalizedBefore = structuredClone(cfg); normalizedBefore.channels = cfg.channels ?? (cfg.channel ? [cfg.channel] : []); delete normalizedBefore.channel;
    const what = patch.connection_only === true ? `connection ${plan.channel_id}` : `instance ${patch.instance_name}`;
    before.fleet = normalizedBefore; after.fleet = draft;
    return { diff: scoped(settingsChangeDiff(normalizedBefore, draft, { operation: `${operation} ${what}`, force: true, secret: { key: patch.token_env, after: patch.token } })) };
  } else if (path === "/ui/instances") {
    const payload = record(body), channels = cfg?.channels ?? (cfg?.channel ? [cfg.channel] : []);
    // #3021 review: New agent (either runtime) inherits the defaults — never a second General on a web-only fleet.
    if (cfg && addsSecondGeneral(cfg, { general_topic: payload.general_topic })) throw new SettingsConfirmationError(409, "one_general");
    if (payload.runtime === "windows") {
      let draft,target;
      try { draft = parseNativeInstanceCreate(payload).input;target=draft.native_adapter==="pane"?nativePaneTopicTarget(cfg,draft.channel_id):null; }
      catch { throw new SettingsConfirmationError(400, "invalid_native_instance"); }
      return { diff: scoped(settingsChangeDiff({}, { new_instance: {...draft,...(target?{topic_destination:target}:{})} }, { operation, force: true }),
        { connections: target?[target.id]:[], primaryGeneral: !target, unknown: false }) };
    }
    const name = payload.topic_name ?? (typeof payload.directory === "string" ? basename(payload.directory) : null);
    if (typeof name !== "string" || !name) throw new SettingsConfirmationError(400, "invalid_instance_name");
    const adapterFields = createInstanceAdapterFields(payload, cfg?.defaults?.backend);
    if (!adapterFields.ok) throw new SettingsConfirmationError(400, adapterFields.error);
    const draft = { topic_name: name, directory: payload.directory,
      channels: channels.slice(0, 1).map((item, index) => ({ id: item.id ?? item.type ?? `channel-${index}`, type: item.type, group_id: item.group_id })),
      ...Object.fromEntries(Object.entries(payload).filter(([key]) => !["topic_name", "directory"].includes(key))) };
    // Target allocation is deferred; the approved request and current owner binding stay pinned.
    return { diff: scoped(settingsChangeDiff({}, { new_instance: draft }, { operation, force: true }),
      { connections: [], primaryGeneral: true, unknown: false }) };

  } else {
    if (!cfg) throw new SettingsConfirmationError(503, "fleet_unavailable");
    const payload = method === "DELETE" ? {} : record(body), pieces = path.split("/");
    const name = path === "/ui/instances" || path === "/api/settings/fleet/instances" ? typeof payload.name === "string" ? payload.name.trim() : payload.name : decodeURIComponent(path.startsWith("/ui/") ? pieces[3] : pieces.at(-1)!);
    if (typeof name !== "string" || !name) throw new SettingsConfirmationError(400, "invalid_instance_name");
    const exists = Object.hasOwn(cfg.instances, name);
    if (method === "DELETE" || path.endsWith("/delete")) {
      delete after.fleet.instances[name];
      clearReportingParent(after.fleet.instances, name);
      force = true;
      // M-4350: the person chose to discard the worktree's uncommitted work: the confirmer is shown that, too.
      if (record(body).discard_changes === true) discarding = name;
    }
    else {
      const patch = { ...payload }; delete patch.name;
      if (path === "/ui/instances") {
        after.fleet.instances = { ...after.fleet.instances, [name]: { ...(exists ? cfg.instances[name] : {}), working_directory: payload.working_directory, backend: payload.backend ?? cfg.defaults?.backend, model: payload.model } };
      } else {
        after.fleet.instances = { ...after.fleet.instances, [name]: normalizeSettingsInstancePatch(exists ? cfg.instances[name] : {}, patch) };
      }
      force = !exists;
    }
  }
  // #3008 G1: a fleet with no chat connection has at most one General — a change that would make a second is refused
  // before it is proposed (untick the one there is first).
  if (after.fleet) assertOneGeneral(before.fleet, after.fleet);
  if (after.fleet && !validateFleetConfig(after.fleet).valid && validateFleetConfig(before.fleet).valid) throw new SettingsConfirmationError(400, "invalid_settings_effect");
  if (!validateClassicBotConfig(after.classic).valid && validateClassicBotConfig(before.classic).valid) throw new SettingsConfirmationError(400, "invalid_classic_effect");
  const diff = scoped(settingsChangeDiff(before, after, { operation, force, ...(discarding ? { discarding } : {}) }));
  // A fresh Save has a fresh request key but can still coalesce with a pending effect. Only reuse the same preview.
  if (diff && discarding) return { diff: { ...diff, fingerprint: settingsFingerprint([diff.fingerprint, record(body).worktree_preview]) } };
  return { diff };
}
