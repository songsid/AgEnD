import type { IncomingMessage, ServerResponse } from "node:http";
import { ServerResponse as Response } from "node:http";
import { readBoundedWebBody } from "./web-body.js";
import { requestSessionBinding } from "./connection-secrets.js";
import { cacheSettingsBody, createSettingsReplay, settingsRequestExecution } from "./settings-request-capability.js";
import { prepareSettingsEffect, isSettingsMutation, isCliInstallPath, linkNoticeOf, linkVerifiedChange, LOCAL_PANE_ROOT_PATH, HOST_CLOCK_SYNC_PATH, HUB_ACCOUNT_RECOGNITION_PATH, type SettingsEffectContext } from "./settings-effect.js";
import { SettingsConfirmationStore, SettingsConfirmationError, type SettingsPendingView, type VerifiedLinkScope } from "./settings-confirmation.js";
import { SettingsExecution, settingsFingerprint } from "./settings-transaction.js";
import { gatewayRequestContext } from "./web-request-context.js";
import { isConnectorMutation } from "./connector-settings.js";
import {basename} from "node:path";
import { prepareRequestContextControlReplay, type RequestContextControlHost } from "./request-context-control-api.js";
import { REQUEST_CONTEXT_BLOCKED } from "./settings-confirmation.js";
import {sanitizeInstanceName} from "./instance-names.js";

export interface SettingsPrincipal {
  id: string; label: string; source: SettingsPendingView["source"]; current(): boolean;
  /** Only an authenticated local web administrator supplies this; setup/header/public principals do not. */
  localAdmin?(): boolean;
  requester?: import("./settings-request-capability.js").SettingsRequester;
  /** The session that owns an organization sign-in: on this Fleet's own dashboard or, for a verified admin, over the fixed public link (#6243). */
  localSession?: import("./hub/join/local-journal.js").JoinLocalSession;
  /** #6243: Remove over the fixed public link, for any of its admins, as on the AgEnD computer. It starts no sign-in. */
  removeSession?: import("./hub/join/local-journal.js").JoinLocalSession;
}
export interface SettingsBaseline extends SettingsEffectContext { fingerprint: string }
/**
 * #2170: the requester's own confirmation — a web-verified session whose account is an admin of exactly the change's
 * effect owners. `current()` is asked again at execution (store.decide); `done` hears the outcome (General's notice).
 */
export interface SettingsSelfConfirmation { label: string; current(): boolean; done?(view: SettingsPendingView): void | Promise<void>;
  followStop?(name: string, begin: () => Promise<unknown>): Promise<void> }
export type SettingsRequestHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => boolean;
/**
 * alpha.6 feedback #2c, the user's decision hmsg-468cc290 (option A): a web-only fleet's pending change confirmed on this
 * computer's own page with the owner's authenticator code — for a local admin session that is not the host operator (who has
 * "Apply now"). `state`: whether this request may (ready), could once an authenticator is set up (not_set_up), or not (null).
 * `confirm`: the code checked (one use per time step, the fleet-wide wrong-code limit), then a confirmation asked again at
 * execution — or why not.
 */
export interface SettingsTotpConfirmation {
  state(req: IncomingMessage, id: string): "ready" | "not_set_up" | "on_host" | "host_only" | null;
  confirm(req: IncomingMessage, id: string, code: string, digest: string): (SettingsSelfConfirmation & { audit?: Record<string, unknown> }) | { error: "wrong" | "paused" | "unavailable" | "not_here" | "changed"; retryAfterMs?: number };
}
function json(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body));
}
/** The same server-side gate serves a running fleet and the no-fleet SetupHost. */
export class SettingsHttpConfirmation {
  private passed = new WeakSet<object>();
  constructor(readonly store: SettingsConfirmationStore, private readonly options: {
    principal(req: IncomingMessage): SettingsPrincipal | null;
    /** Installed control host only; absence preserves the ordinary 404 route. */
    requestContextControl?(): RequestContextControlHost | undefined;
    baseline(): Promise<SettingsBaseline>;
    /**
     * M-4183 S-324: a held change to this Fleet's shared agents names its team grants and extends by what the Hub
     * confirms now (never a short id or the page's text). Resolved before the summary is built; a refusal refuses the proposal.
     */
    hubOwnerLabels?(body: unknown): Promise<Readonly<Record<string, string | { name: string; login: string }>>>;
    snapshot(): unknown;
    job?(id: string): Promise<boolean>;
    applied?(path: string, result: unknown, execution: SettingsExecution): void | Promise<void>;
    /** #2170: this request's own confirmation, or null (the chat or host confirmation, as before). */
    selfConfirm?(req: IncomingMessage, id: string): SettingsSelfConfirmation | null;
    /** alpha.6 #2c (hmsg-468cc290): the authenticator-code confirmation, on a web-only fleet's own page. */
    totp?: SettingsTotpConfirmation;
    /** AGEND-122: whether the ordinary New Agent shortcut is open to this request (the role policy; false: it waits as a held change). */
    directCreationPolicy?(req: IncomingMessage): boolean;
    /** AGEND-122: this page is a remote one (not the browser on the AgEnD computer): words only, no authority. */
    remote?(req: IncomingMessage): boolean;
    /** M-4291: a public-link request may propose an AgEnD connectors change (the fixed link, a verified admin). */
    connectorsOverLink?(req: IncomingMessage): boolean;
    /** #6243: this request is a verified admin's over the fixed public link, or over either with "any" (FleetManager.verifiedLinkAdmin). */
    verifiedLinkAdmin?(req: IncomingMessage, scope?: VerifiedLinkScope): boolean;
    /** #6243: the Notice of a change its own request confirms at once (organization sign-in); asked before it runs. Null: none is owed. */
    directNotice?(req: IncomingMessage, id: string): ((view: SettingsPendingView) => void) | null;
    /** A running Fleet may admit an ordinary New Agent request from its current local-dashboard admin.
     * Still uses the store's exact request claim, replay and execution fences; never grants this to agent requests. */
    directAgentCreation?: boolean;
    /** Host CLI installation consumes the same per-admin policy as ordinary creation. */
    directHostInstall?: boolean;
    /** Only Fleet company Start: a signed-in Fleet administrator folds consent into Start, subject to their code policy. */
    directCompanyJoin?: boolean;
    /** M-4266: a company-join request this gate refused (its route, HTTP status and code), for the Fleet log. */
    companyJoinRefused?(route: string, status: number, code: string): void;
    /** M-4892: a connector mutation this gate refused (method, path, HTTP status, code and problem paths only — never values). */
    connectorRefused?(method: string, path: string, status: number, code: string, problems?: readonly string[]): void;
    /** Fresh Fleet role and this admin’s own enforced-code policy, independent of message authority. */
    companyJoinPolicy?(req: IncomingMessage): boolean;
  }) {}
  handle(req: IncomingMessage, res: ServerResponse, url: URL, next: SettingsRequestHandler): boolean {
    if (settingsRequestExecution(req) || this.passed.has(req)) return false;
    const path = url.pathname, method = req.method ?? "GET";
    const pending = path.match(/^\/api\/settings\/pending(?:\/([0-9a-f]{32}))?$/);
    // #2868: whether this browser could confirm a pending one itself now (#2170's own checks, asked at each read).
    const mine = (view: SettingsPendingView): SettingsPendingView => this.forPage(req, view);
    if (pending && (method === "GET" || method === "DELETE" && pending[1])) {
      const principal = this.options.principal(req);
      if (!principal?.current()) { json(res, 401, { error: "session_required" }); return true; }
      const result = pending[1] ? method === "DELETE" ? this.store.withdraw(pending[1], principal.id) : this.store.get(pending[1], principal.id) : this.store.list(principal.id);
      json(res, result === null ? 404 : 200, result === null ? { error: "not_found" } : Array.isArray(result) ? result.map(mine) : mine(result)); return true;
    }
    // #2868: "Apply now" — the requester's own pending change, confirmed by this browser exactly as its save would have
    // been (#2170): web-verified now, an admin of its effect owners, a General told. Over a link the settings role decides
    // (settingsSelfConfirmation: its link option; M-3278). Anything else: 403, and the change keeps waiting for General or
    // the host.
    const self = path.match(/^\/api\/settings\/pending\/([0-9a-f]{32})\/confirm$/);
    if (self && method === "POST") {
      const principal = this.options.principal(req);
      if (!principal?.current()) { json(res, 401, { error: "session_required" }); return true; }
      const view = this.store.get(self[1], principal.id);
      if (!view) { json(res, 404, { error: "not_found" }); return true; }
      if (view.state !== "pending") { json(res, 409, { error: "confirmation_not_pending" }); return true; }
      const confirm = this.options.selfConfirm?.(req, view.id) ?? null;
      if (!confirm) { json(res, 403, { error: "self_confirm_unavailable" }); return true; }
      void this.store.decide(view.id, "confirm", { ...confirm, via: "web" }).then(done => confirm.done?.(done)).catch(() => {});
      json(res, 202, { ok: true, result: "pending_confirmation", pending_change: this.store.get(view.id, principal.id) ?? view }); return true;
    }
    // alpha.6 #2c (hmsg-468cc290): confirm a pending change with the authenticator's code, on this computer's own page.
    const totp = path.match(/^\/api\/settings\/pending\/([0-9a-f]{32})\/confirm-totp$/);
    if (totp && method === "POST") {
      const principal = this.options.principal(req);
      if (!principal?.current()) { json(res, 401, { error: "session_required" }); return true; }
      // AGEND-122: over a link too — the fleet decides who may (settingsCodeSession): never a change that opens a link, over one.
      if (!this.options.totp) { json(res, 403, { error: "totp_confirm_unavailable" }); return true; }
      void readBoundedWebBody(req, 1024).then(raw => {
        let code: unknown, digest: unknown;
        try { const b = JSON.parse(raw.toString("utf8") || "{}"); code = b?.code; digest = b?.digest; } catch { code = undefined; }
        if (typeof code !== "string" || code.length > 32 || typeof digest !== "string" || digest.length > 64) { json(res, 400, { error: "code_required" }); return; }
        if (!principal.current()) { json(res, 401, { error: "session_required" }); return; }
        const view = this.store.get(totp[1], principal.id);
        if (!view) { json(res, 404, { error: "not_found" }); return; }
        if (view.state !== "pending") { json(res, 409, { error: "confirmation_not_pending" }); return; }
        const result = this.options.totp!.confirm(req, view.id, code, digest);
        if ("error" in result) {
          if (result.error === "paused") { res.setHeader("Retry-After", String(Math.ceil((result.retryAfterMs ?? 60_000) / 1000))); json(res, 429, { error: "paused", retryAfterMs: result.retryAfterMs ?? null }); return; }
          if (result.error === "changed") { json(res, 409, { error: "confirmation_changed" }); return; }
          json(res, result.error === "wrong" ? 401 : result.error === "unavailable" ? 503 : 403, { error: result.error === "wrong" ? "wrong_code" : result.error === "unavailable" ? "unavailable" : "totp_confirm_unavailable" });
          return;
        }
        void this.store.decide(view.id, "confirm", { ...result, via: "web" }).then(done => result.done?.(done)).catch(() => {});
        json(res, 202, { ok: true, result: "pending_confirmation", pending_change: this.store.get(view.id, principal.id) ?? view });
      }, () => json(res, 400, { error: "code_required" }));
      return true;
    }
    if (!isSettingsMutation(method, path)) return false;
    if (path === "/api/settings/request-context") {
      const host = this.options.requestContextControl?.();
      if (!host) return false;
      if (url.searchParams.size) { json(res,400,{error:"invalid-request"}); return true; }
      if (!host.permitContinuation(req, res)) return true;
    }
    // M-3278 (decision 7933bf90): an install (and update) is proposed over the public link too, by its admin session (the
    // principal's localAdmin below; the same confirmation policy as anywhere off the AgEnD computer).
    const installPrincipal = isCliInstallPath(path) ? this.options.principal(req) : undefined;
    if (isCliInstallPath(path) && !installPrincipal?.current()) { json(res, 401, { error: "session_required" }); return true; }
    // M-3278 (decision 7933bf90): the web settings, the appearance limits, the fixed link's Cloudflare token, Settings →
    // Runtime (M-2255), the Hub's settings and membership and General's location are proposed over the public link too, by
    // its admin session — the handlers ask for an admin as anywhere else; what may be confirmed there is the settings
    // role's (the leader's (a): a change that opens a link too, by Apply now or the code).
    void this.prepare(req, res, url, next, installPrincipal).catch(err => {
      const status = err instanceof SettingsConfirmationError ? err.status : 409, error = err instanceof SettingsConfirmationError ? err.code : "settings_confirmation_unavailable";
      const problems = err instanceof SettingsConfirmationError && err.problems?.length ? [...err.problems] : undefined;
      // M-4266: a company join refused before it is even proposed (private_session_required…) is said in the Fleet log.
      if (url.pathname.startsWith("/api/hub/member/company-join/")) { try { this.options.companyJoinRefused?.(url.pathname.slice("/api/hub/member/company-join/".length), status, error); } catch { /* logging only */ } }
      // M-4892: a connector change refused before confirmation is logged (problem paths/keys only, never values).
      if (isConnectorMutation(method, url.pathname)) { try { this.options.connectorRefused?.(method, url.pathname, status, error, problems); } catch { /* logging only */ } }
      const message = err instanceof SettingsConfirmationError ? err.detail : undefined;
      json(res, status, { error, ...(message ? { message } : {}), ...(problems ? { problems } : {}) });
    });
    return true;
  }
  private async prepare(req: IncomingMessage, res: ServerResponse, url: URL, next: SettingsRequestHandler, installPrincipal?: SettingsPrincipal | null): Promise<void> {
    const method = req.method ?? "POST", raw = method === "DELETE" ? Buffer.from("{}") : await readBoundedWebBody(req, isCliInstallPath(url.pathname) ? 1024 : 512 * 1024);
    if (res.destroyed || req.aborted) return;
    let body: unknown; try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch { throw new SettingsConfirmationError(400, "invalid_json"); }
    // M-4350 (#5082 review): a DELETE has no body here; Settings' agent delete says it discards uncommitted worktree work
    // in its query. It is part of what is confirmed (the preview says it) and of the request's identity (a same-key retry
    // with the other intent is another request).
    if (method === "DELETE" && url.searchParams.get("discard_changes") === "1") body = { discard_changes: true, worktree_preview: url.searchParams.get("worktree_preview") };
    // M-2921 (O1): a reconnect is a start (for the saved address) — the same private-session rule, presentation and direct consent.
    const companyStart = this.options.directCompanyJoin === true && method === "POST"
      && (url.pathname === "/api/hub/member/company-join/start" || url.pathname === "/api/hub/member/company-join/reconnect");
    const principal = this.options.principal(req);
    const control = url.pathname === "/api/settings/request-context" ? this.options.requestContextControl?.() : undefined;
    let bindControlReplay: ReturnType<typeof prepareRequestContextControlReplay> | undefined;
    if (control && (body as {action?:unknown})?.action !== "check") {
      try { bindControlReplay = prepareRequestContextControlReplay(req, url, control); }
      catch { throw new SettingsConfirmationError(403, "verification-required"); }
    }
    if (installPrincipal && (!installPrincipal.current() || !principal?.current())) throw new SettingsConfirmationError(401, "session_required");
    if (installPrincipal && (principal!.id !== installPrincipal.id || principal!.requester?.handle !== installPrincipal.requester?.handle))
      throw new SettingsConfirmationError(409, "install_session_changed");
    const localAdmin = principal?.localAdmin ? () => principal.current() && principal.localAdmin?.() === true : undefined;
    // AGEND-144 / #3542: only a signed-in administrator proposes a host CLI install (a guest, a read session or a header token never even holds one for another admin to confirm).
    // M-3278 (decision 7933bf90): the public link's admin session too (its source is "public_link"); it is confirmed as any admin off the AgEnD computer is.
    if (isCliInstallPath(url.pathname) && (!principal?.requester || (principal.source !== "web_session" && principal.source !== "public_link") || localAdmin?.() !== true))
      throw new SettingsConfirmationError(403, "install_needs_a_local_admin");
    // M-4183 S-322 (G1): only an administrator proposes a change to who may ask this Fleet's shared agents — no summary
    // (it names this Fleet's agents) and no pending change for anyone else, before the route's own replay check.
    if (url.pathname === "/api/hub/member/agents/changes" && (!principal?.current() || localAdmin?.() !== true))
      throw new SettingsConfirmationError(403, "admin_required");
    // M-4291: an AgEnD connectors change over the public link is proposed only on the fixed link by a verified admin (the
    // handler asks the same; a stdio connector is a command run as the Fleet's account). Locally, as before.
    if (isConnectorMutation(method, url.pathname) && gatewayRequestContext(req) && this.options.connectorsOverLink?.(req) !== true)
      throw new SettingsConfirmationError(403, "connectors_local_only");
    // The private folder for this computer's Windows panes: an administrator's; over the fixed public link a verified one's (#6243, below).
    if (url.pathname === LOCAL_PANE_ROOT_PATH && (principal?.source !== "web_session" && principal?.source !== "public_link" || localAdmin?.() !== true))
      throw new SettingsConfirmationError(403, "admin_required");
    // M-5947: whose Hub account agents recognize — an administrator's; over the fixed public link a verified one's (below).
    if (url.pathname === HUB_ACCOUNT_RECOGNITION_PATH && (principal?.source !== "web_session" && principal?.source !== "public_link" || localAdmin?.() !== true))
      throw new SettingsConfirmationError(403, "admin_required");
    // M-4267: Sync time now sets this computer's clock — an administrator's, from the dashboard.
    if (url.pathname === HOST_CLOCK_SYNC_PATH && (principal?.source !== "web_session" && principal?.source !== "public_link" || localAdmin?.() !== true))
      throw new SettingsConfirmationError(403, "admin_required");
    // #6243: over a public link, some changes are a verified admin's only — asked here, when it is applied, and at every step between.
    const verifiedLink = linkVerifiedChange(method, url.pathname);
    const linkVerified = () => !verifiedLink || !gatewayRequestContext(req) || this.options.verifiedLinkAdmin?.(req, verifiedLink) === true;
    if (!linkVerified()) throw new SettingsConfirmationError(403, "verified_admin_required");
    // Over the fixed public link too (#6243): its session is a verified admin's, bound to the link's own address.
    const privateSource = principal?.source === "web_session" || principal?.source === "public_link";
    if (companyStart && (!privateSource || localAdmin?.() !== true || !principal!.localSession?.current()))
      throw new SettingsConfirmationError(403, "private_session_required");
    const key = typeof req.headers["idempotency-key"] === "string" ? req.headers["idempotency-key"]
      : body && typeof body === "object" && typeof (body as any).idempotency_key === "string" ? (body as any).idempotency_key : undefined;
    const requestFingerprint = settingsFingerprint([method, url.pathname, body]);
    const link = gatewayRequestContext(req);
    const deleteTarget = link && (method === "POST"
      ? /^\/ui\/instances\/([^/]+)\/delete$/.exec(url.pathname)
      : method === "DELETE" ? /^\/api\/settings\/fleet\/instances\/([^/]+)$/.exec(url.pathname) : null);
    const reusePending = (): boolean => {
      if (!principal?.current() || !key) return false;
      const prior = this.store.findRequest(principal.id, key, requestFingerprint);
      if (!prior) return false;
      json(res, 202, { ok: true, result: "pending_confirmation", pending_change: companyStart ? this.forPage(req, prior, false) : prior });
      return true;
    };
    if (!deleteTarget && reusePending()) return;
    let baseline = await this.options.baseline();
    if (res.destroyed || req.aborted) return;
    // Both dashboard delete routes use this held change. For Windows, a public requester must remain an admin of the fixed link.
    const windowsLinkDelete = !!deleteTarget && baseline.config?.instances[decodeURIComponent(deleteTarget[1]!)]?.runtime === "windows";
    const stillAllowed = () => linkVerified() && (!windowsLinkDelete ||
      (link?.named === true && link.isCurrent() && localAdmin?.() === true && this.options.verifiedLinkAdmin?.(req) === true));
    if (!stillAllowed()) throw new SettingsConfirmationError(403, link?.named === true ? "admin_required" : "windows_delete_fixed_link_required");
    if (deleteTarget && reusePending()) return;
    if (method === "POST" && url.pathname === "/api/hub/member/agents/changes" && this.options.hubOwnerLabels && baseline.hubOwnerChanges) {
      let labels: Readonly<Record<string, string | { name: string; login: string }>>;
      try { labels = await this.options.hubOwnerLabels(body); } catch (err) {
        const code = String((err as { code?: string }).code ?? "conflict");
        throw new SettingsConfirmationError(code === "hub_member_unavailable" ? 404 : code === "invalid" ? 400 : 409, code === "hub-too-old" ? "hub_too_old" : code);
      }
      if (res.destroyed || req.aborted) return;
      const preview = baseline.hubOwnerChanges.bind(baseline);
      baseline = { ...baseline, hubOwnerChanges: (input: unknown) => preview(input, labels) };
    }
    const classifiedSnapshot = settingsFingerprint(this.options.snapshot());
    const effect = prepareSettingsEffect(method, url.pathname, body, baseline, requestSessionBinding(req), key);
    if (!effect.diff) {
      const execution = new SettingsExecution({ current: () => (principal ? principal.current() : true) && stillAllowed(),
        snapshot: () => this.options.snapshot(), expectedFingerprint: classifiedSnapshot });
      res.once?.("finish", () => execution.close()); res.once?.("close", () => execution.cancel());
      this.passed.add(req); cacheSettingsBody(req, raw, execution, requestSessionBinding(req), localAdmin); next(req, res, url); return;
    }
    if (!principal?.current()) throw new SettingsConfirmationError(401, "session_required");
    const binding = requestSessionBinding(req), snapshot = settingsFingerprint(this.options.snapshot());
    const linkNotice = linkNoticeOf(method, url.pathname, body);
    const payload = { method, url: url.pathname + url.search, key, body: Buffer.from(raw), binding, localAdmin, requester: principal.requester,
      localSession: principal.localSession ?? (url.pathname === "/api/hub/member/company-join/remove" ? principal.removeSession : undefined) };
    const result = this.store.propose({ session: principal.id, key: key ?? `operation:${requestFingerprint}`,
      requestFingerprint, fingerprint: effect.diff.fingerprint, section: effect.diff.section, requestedBy: principal.label,
      source: principal.source, summary: effect.diff.summary, summary_i18n: effect.diff.summary_i18n, ...(companyStart ? { presentation: "hub-join" as const, hubJoin: { handoffId: typeof (body as any).handoffId === "string" ? (body as any).handoffId : null, target: new URL((body as any).address).origin } } : {}), affectedConnections: effect.diff.affectedConnections, authority: effect.diff.authority,
      ...(companyStart ? { codePolicy: { kind: "company-start" as const, current: (session: string) => session === principal.id
        && principal.current() && localAdmin?.() === true && principal.localSession?.current() === true } } : {}),
      ...(effect.diff.opensLink ? { opensLink: true as const } : {}),
      ...(effect.diff.stdioCommand ? { stdioCommand: true as const } : {}),
      ...(verifiedLink ? { verifiedLink } : {}),
      ...(linkNotice ? { linkNotice: { kind: linkNotice, asked: !!link } } : {}),
      bytes: raw.length, remainingMs: effect.proof?.remainingMs,
      current: () => principal.current() && stillAllowed(), snapshot: () => this.options.snapshot(),
      unchanged: async () => (await this.options.baseline()).fingerprint === baseline.fingerprint && settingsFingerprint(this.options.snapshot()) === snapshot,
      apply: async (_current, execution, confirmedCurrent) => {
        // Recheck after replay/body/queue awaits in the real handler and actual job.
        execution.assert();
        const replay = createSettingsReplay({ ...payload, confirmedCurrent }, execution);
        if (bindControlReplay) bindControlReplay(replay, confirmedCurrent ?? (() => false));
        const response = await new Promise<{ status: number; body: any }>((yes, no) => {
          const collector = new Response(replay);
          collector.end = ((chunk: any) => {
            try { yes({ status: collector.statusCode, body: JSON.parse(String(chunk ?? "{}")) }); } catch { no(new Error("invalid_apply_response")); }
            return collector;
          }) as typeof collector.end;
          try { if (!next(replay, collector, new URL(payload.url, "http://localhost"))) no(new Error("unsupported_apply")); }
          catch (err) { no(err); }
        });
        // S-35: keep the handler's own reason (e.g. "Local pane relay startup unconfirmed"); the store bounds and sanitizes it.
        if (response.status >= 400) {
          const why = response.body && typeof response.body === "object" && typeof (response.body as { error?: unknown }).error === "string"
            ? (response.body as { error: string }).error : "";
          throw new Error(why ? `apply_rejected: ${why}` : "apply_rejected");
        }
        if (response.body.job_id && (!this.options.job || !await this.options.job(response.body.job_id))) throw new Error("apply_job_failed");
        // M-3864 R4: a turn-on of request-based approvals that ended waiting (blocked) did not turn anything on: it is not
        // "Change applied". The section in Settings says what it waits for.
        if (control && (body as { action?: unknown })?.action === "enable" && response.body?.enabled !== true && response.body?.phase === "blocked")
          throw new Error(REQUEST_CONTEXT_BLOCKED);
        await this.options.applied?.(url.pathname, response.body, execution);
        return response.body;
      }, discard: () => { payload.body.fill(0); effect.proof?.discard(); },
    });
    // #2170: a web-verified admin of exactly this change's effect owners confirms it by applying it. The store claims it
    // (state "applying") before the chat prompt is queued to run, so no card is posted; every check of a confirmation
    // still runs at execution, with this requester's authority asked again (self.current()).
    // Creating on an already authorized runtime is an administrator's ordinary dashboard operation. General is
    // not a per-runtime prerequisite. Keep the server-owned claim/replay (including deduplication) and ask the
    // administrator capability again at execution. SetupHost, public links and agent proposals keep consent.
    const createBody=body&&typeof body==="object"&&!Array.isArray(body)?body as Record<string,unknown>:null;
    const ordinaryCreate = method === "POST" && url.pathname === "/ui/instances" && createBody
      && Object.keys(createBody).every(key => ["runtime", "native_adapter", "channel_id", "machineId",
        "directory", "topic_name", "backend", "cli_adapter", "model", "description", "systemPrompt", "sandbox", "tags", "branch",
        "detach", "worktree_path", "workflow", "backend_options", "credentialProfile"].includes(key))
      && (createBody.runtime==="windows"||sanitizeInstanceName(typeof createBody.topic_name==="string"?createBody.topic_name:basename(typeof createBody.directory==="string"?createBody.directory:""))!=="general");
    // AGEND-122 (Prism P2): this shortcut is a confirmation like any other — it follows the same policy (Only this computer can
    // authorize; the admin's own code switch), asked here and again at execution. Refused: the creation waits as a held change.
    // #3542 / AGEND-144 / AGEND-148: so is Install (and Update) of an AI CLI — on the AgEnD computer, and on a paired Windows computer — an administrator's ordinary dashboard operation,
    // whose request is exactly `{ backend }` / `{ cli }` (the effect refused anything else before it was proposed). The same policy; a strict admin off this computer takes their own
    // digest-bound code instead.
    const policy = (): boolean => this.options.directCreationPolicy?.(req) !== false;
    const ordinaryInstall = this.options.directHostInstall === true && method === "POST" && isCliInstallPath(url.pathname);
    // M-3278 (decision 7933bf90): no public-link term — the link's admin session follows the same policy (an admin off the
    // AgEnD computer whose own code switch is on, or "Only the AgEnD computer can authorize", takes the held change).
    const direct = (this.options.directAgentCreation === true && ordinaryCreate || ordinaryInstall) && principal.source === "web_session"
      && localAdmin?.() === true && policy();
    const companyPolicy = (): boolean => this.options.companyJoinPolicy?.(req) === true;
    // A company join needs the session that owns it (principal.localSession): on this Fleet's own dashboard, or a verified
    // admin's over the fixed public link (#6243), bound to that page's own address (authority/company-join.ts).
    const companyDirect = companyStart && privateSource
      && localAdmin?.() === true && principal.localSession?.current() === true && companyPolicy();
    const notice = companyDirect && !result.reused ? this.options.directNotice?.(req, result.view.id) ?? null : null;
    const self: SettingsSelfConfirmation | null = result.reused ? null : direct || companyDirect
      ? { label: principal.label, current: () => localAdmin?.() === true && (!direct || policy()) && (!companyDirect || companyPolicy() && principal.localSession?.current() === true),
          ...(notice ? { done: notice } : {}) }
      : companyStart ? null : this.options.selfConfirm?.(req, result.view.id) ?? null;
    if (self) {
      const decided = this.store.decide(result.view.id, "confirm", { ...self, via: "web" });
      void decided.then(view => self.done?.(view)).catch(() => {});
      json(res, 202, { ok: true, result: "pending_confirmation", pending_change: this.store.get(result.view.id, principal.id) ?? result.view });
      return;
    }
    // B2b: the first answer already says how this page may confirm it (Apply now, the code, or where), not only the next read.
    json(res, 202, { ok: true, result: "pending_confirmation", pending_change: this.forPage(req, result.view, false) });
  }
  /** #2868 / B2b: how THIS request's page may confirm a pending change — Apply now, the authenticator code (with the digest
   *  it is bound to), or where to go — asked at each read. */
  private forPage(req: IncomingMessage, view: SettingsPendingView, self?: false): SettingsPendingView {
    if (view.state !== "pending") return view;
    // AGEND-122: said whichever way this page may confirm — the card names no host step to a page that is not on the host.
    const page: SettingsPendingView = this.options.remote?.(req) === true ? { ...view, remote: true } : view;
    // (`self` false: the caller has just asked — it is not — so it is not asked twice.)
    if (self !== false && this.options.selfConfirm?.(req, view.id)) return { ...page, can_self_confirm: true };
    const totp = this.options.totp?.state(req, view.id) ?? null;
    return totp ? { ...page, totp, ...(totp === "ready" ? { confirm_digest: this.store.confirmDigest(view.id) ?? undefined } : {}) } : page;
  }
}
