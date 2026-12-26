import { randomBytes } from "node:crypto";
import { SettingsBaselines, readSettingsCommittedFile, SETTINGS_BASELINE_MAX_FILE_BYTES } from "./settings-baseline.js";
import { SettingsConfirmationStore, SettingsConfirmationError } from "./settings-confirmation.js";
import { SettingsHttpConfirmation } from "./settings-http-confirmation.js";
import { SettingsControlServer } from "./settings-control.js";
import { settingsFingerprint, settingsRevision, noteSettingsWrite, type SettingsExecution } from "./settings-transaction.js";
/**
 * The form that runs before there is a fleet.
 *
 * This process exists only to collect what `agend quickstart` collects, write
 * it, and hand the port to the real fleet. Three properties matter more than
 * anything it does:
 *
 * - **It cannot reach the fleet.** Its imports stop at the config and the
 *   provider probes; `tests/prefleet-host.test.ts` asserts the graph never
 *   reaches fleet-manager, daemon or instance-lifecycle. A pre-fleet surface
 *   that could start or stop agents would be a much larger thing to defend.
 * - **It lets go of the port before the fleet is started.** The fleet's
 *   health-port takeover is not a safety net: on a busy port it signals
 *   whatever fleet.pid names and then disables the dashboard for the rest of
 *   its life. So the listener is closed — including its open connections —
 *   and only then is the fleet spawned.
 * - **It goes away on its own.** A setup form left open is an unauthenticated-
 *   by-default surface waiting for someone to find it, so it exits on its TTL
 *   and on idleness as readily as on success.
 *
 * Hardened ahead of being reachable from outside (see
 * `docs/design/setup-host-tunnel.zh-TW.md`): the page lives under a random sid
 * so a scanner cannot find it, the credential is a short code typed into the
 * page rather than anything in the URL, the cookie is derived from a freshly
 * minted 256-bit secret rather than from that code, and every presented-and-
 * wrong credential spends one of five shared attempts.
 */
import { performance } from "node:perf_hooks";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { spawn } from "./child-process.js";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadFleetConfig, NEW_FLEET_IDLE_MINUTES } from "./config.js";
import { acquireFleetLock, releaseFleetLock, type FleetLockHandle, type FleetLockProbe } from "./fleet-lock.js";
import { detectWizardBackends, handleQuickstartRequest, type QuickstartApiContext } from "./quickstart-api.js";
import { markSetupComplete } from "./setup-marker.js";
import { beginSetup } from "./setup-progress.js";
import { agendVersion } from "./agent-whats-new.js";
import { isSameOriginRequest, parseCookieHeader, loadOrCreateWebToken } from "./web-auth.js";
import { fleetCookieName } from "./web-cookie-names.js";
import {
  buildSetupCookie,
  formatSetupCode,
  MAX_SETUP_ATTEMPTS,
  SetupCredentials,
  SETUP_COOKIE_NAME,
} from "./setup-auth.js";
import { SETUP_CODE_PAGE_HTML, SETUP_FORM_HTML, setupContentSecurityPolicy, setupPage } from "./setup-form.js";
import { ManagedTunnel } from "./tunnel/manager.js";
import { leasePath } from "./tunnel/lease.js";
import { CloudflaredProvider } from "./tunnel/cloudflared.js";
import type { TunnelHandle, TunnelProvider } from "./tunnel/types.js";
import yaml from "js-yaml";
import { writeFileSync, renameSync, unlinkSync } from "node:fs";
import { canonicalCliEntry } from "./cli-entry.js";
import { dashboardLines, dashboardPort, webOnlyConfigFile } from "./next-steps.js";
import { BrowserBackendSignIns, type BrowserBackendSignInDeps } from "./browser-backend-signins.js";
import { createStructuredSignInTransport } from "./structured-signin-transport.js";
import { LOGIN_FLOWS, checkAuthStatus } from "./login-flows.js";
import { onboardingBackends, type OnboardingBackend } from "./backend-signin-pending.js";
import { readBoundedWebBody } from "./web-body.js";
import { setupSignInScript } from "./setup-signin-assets.js";

/** How long the form may stay open at all. */
export const SETUP_HOST_TTL_MS = 15 * 60_000;
/**
 * …and how long it may stay open with nobody touching it.
 *
 * Strictly shorter than the TTL, which it was not: both were fifteen minutes,
 * so the idle timer could never fire first and the page always stayed open for
 * the full quarter hour whether anyone was using it or not.
 */
export const SETUP_HOST_IDLE_MS = 10 * 60_000;

export interface SetupHostOptions {
  dataDir: string;
  configPath: string;
  port: number;
  ttlMs?: number;
  idleMs?: number;
  /** Injected so a test can observe the handover without starting a fleet. */
  spawnFleet?: () => void;
  now?: () => number;
  log?: (message: string) => void;
  /** Test seam: the same probe `acquireFleetLock` already accepts. */
  lockProbe?: FleetLockProbe;
  /** Fixed in tests so the URL and the code are predictable. */
  credentials?: SetupCredentials;
  /**
   * Expose the page through a tunnel.
   *
   * Turning this on forces the listener onto an ephemeral port — see
   * `resolvePort`. That is not a convenience; it is the reason a tunnel that
   * outlives this process cannot end up pointed at a fleet dashboard.
   */
  tunnel?: boolean;
  /** Test seam: the real one runs cloudflared. */
  tunnelProvider?: TunnelProvider;
  /** Fixed canonical IDs selected by the installer; no executable or environment from the client. */
  backendSignIns?: OnboardingBackend[];
  /** Inert backend seam for setup HTTP/browser proofs. */
  signInDeps?: Pick<BrowserBackendSignInDeps, "installed" | "checkAuth" | "transport" | "checkConsoleAuth">;
}

/**
 * The port a setup host may bind.
 *
 * In tunnel mode it is always zero. Not "unless `--port` was given", and not
 * "unless fleet.yaml names a health port" — those are the two ways a fixed
 * port creeps back behind a tunnel, and the second one needs no flag at all.
 * Whatever the fleet would later bind must never be the thing the tunnel is
 * pointed at.
 */
export function resolvePort(opts: { tunnel?: boolean; port?: number; healthPort?: number }): number {
  if (opts.tunnel) return 0;
  return opts.port ?? opts.healthPort ?? 19280;
}

function defaultSpawnFleet(): void {
  const cliEntry = canonicalCliEntry();
  const child = spawn(process.execPath, [cliEntry, "start"], { detached: true, stdio: "ignore" });
  child.unref();
}

export class SetupHost {
  private cookieToken: string | null = null;
  private server: Server | null = null;
  private lock: FleetLockHandle | undefined;
  private ttlTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stopping = false;
  private readonly credentials: SetupCredentials;
  /** Where this page lives. Random, and not a credential — see setup-auth.ts. */
  readonly sid: string;
  /** What the person types. Printed by the CLI; never put in a URL. */
  readonly code: string;

  constructor(private readonly opts: SetupHostOptions) {
    this.credentials = opts.credentials ?? new SetupCredentials();
    this.sid = this.credentials.sid;
    this.code = this.credentials.code;
  }

  /** The page's own path. Everything outside it is not this page. */
  private get basePath(): string { return `/s/${this.sid}/`; }

  private managedTunnel: ManagedTunnel | null = null;
  private tunnelHandle: TunnelHandle | null = null;
  private tunnelStartup: Promise<import("./tunnel/manager.js").ManagedStartResult> | null = null;
  private tunnelAbort: AbortController | null = null;
  /** The exact host the tunnel answers on; nothing else is added to the set. */
  private externalHost: string | null = null;
  private tunnelStopResult: "confirmed" | "unconfirmed" | "none" = "none";
  /**
   * Set when the wizard asked to hand over, so a shutdown that started for
   * another reason still completes it.
   *
   * Without this the tunnel dying in the moment between "finish" answering and
   * the handover beginning would take the `stopping` flag first, and the
   * handover would silently return: configuration written, page saying
   * "starting", and no fleet.
   */
  private handoverRequested = false;
  private confirmation: SettingsHttpConfirmation | null = null;
  private confirmationControl: SettingsControlServer | null = null;
  private setupContext: QuickstartApiContext | null = null;
  private committedFingerprint: string | null = null;
  private committedOwner: { readonly id: string } | null = null;
  private committedExecution: SettingsExecution | null = null;
  private committedApproved = false;
  private startedAt = 0;
  private admittedFinish = false;
  private shutdownPromise: Promise<void> | null = null;
  private signIns: BrowserBackendSignIns | null = null;

  private signInCoordinator(): BrowserBackendSignIns {
    return this.signIns ??= new BrowserBackendSignIns({
      dataDir: this.opts.dataDir, selected: this.opts.backendSignIns,
      current: owner => !this.stopping && !this.admittedFinish && this.credentials.isSessionCurrent(owner)
        && (this.opts.now?.() ?? performance.now()) < this.startedAt + this.ttlMs,
      installed: this.opts.signInDeps?.installed ?? (async () => detectWizardBackends()),
      checkAuth: this.opts.signInDeps?.checkAuth ?? (backend => checkAuthStatus(LOGIN_FLOWS[backend]!.authCheck!)),
      checkConsoleAuth: this.opts.signInDeps ? this.opts.signInDeps.checkConsoleAuth : backend => checkAuthStatus(LOGIN_FLOWS[backend]!.authCheck!),
      transport: this.opts.signInDeps?.transport ?? (() => createStructuredSignInTransport()),
      changed: event => this.log(`Backend sign-in: ${JSON.stringify(event)}`),
    });
  }

  private async handleSignIns(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const owner = this.credentials.sessionIdentity;
    const current = () => !!owner && !this.stopping && !this.admittedFinish && this.credentials.isSessionCurrent(owner)
      && (this.opts.now?.() ?? performance.now()) < this.startedAt + this.ttlMs;
    if (this.opts.tunnel || this.externalHost || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) {
      this.deny(res, 403, "backend_signin_local_only"); return;
    }
    if (!current() || !owner) { this.deny(res, 409, "signin_session_expired"); return; }
    const json = (status: number, value: unknown) => {
      if (res.destroyed) return;
      res.setHeader("Content-Type", "application/json"); res.writeHead(status); res.end(JSON.stringify(value));
    };
    try {
      const signIns = this.signInCoordinator();
      if (req.method === "GET") { const view = await signIns.refresh(owner); if (current()) json(200, view); else json(409, { error: "signin_session_expired" }); return; }
      const body = JSON.parse((await readBoundedWebBody(req, 8192)).toString("utf8"));
      if (!current() || req.aborted || res.destroyed) { json(409, { error: "signin_session_expired" }); return; }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid_signin_action");
      let view;
      if (body.operation === "select") {
        const selected = onboardingBackends(body.backends);
        if (!selected) throw new Error("invalid_signin_checklist");
        view = await signIns.select(owner, [...new Set([...(this.opts.backendSignIns ?? []), ...selected])]);
      } else if (body.operation === "start" && typeof body.backend === "string" && (body.relogin === undefined || typeof body.relogin === "boolean")) {
        view = await signIns.begin(owner, body.backend, body.relogin === true);
      } else if (body.operation === "input" && typeof body.id === "string" && /^[0-9a-f]{32}$/.test(body.id) && Number.isSafeInteger(body.revision)) {
        view = await signIns.input(owner, body.id, body.revision, body.action);
      } else if (body.operation === "cancel") view = await signIns.cancel(owner);
      else if (body.operation === "skip" && typeof body.backend === "string") view = await signIns.skip(owner, body.backend);
      else if (body.operation === "refresh") view = await signIns.refresh(owner, true);
      else throw new Error("invalid_signin_action");
      if (current()) json(200, view); else json(409, { error: "signin_session_expired" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const safe = /^(?:signin_(?:session_expired|console_only|cleanup_failed|action_(?:stale|invalid|ended|busy))|invalid_signin_(?:action|checklist))$/.test(message) ? message : "signin_failed";
      json(safe === "signin_cleanup_failed" || safe === "signin_failed" ? 503 : 409, { error: safe });
    }
  }

  private confirmationGate(): SettingsHttpConfirmation {
    if (this.confirmation) return this.confirmation;
    const ctx = this.setupContext ??= this.context();
    const baselines = new SettingsBaselines({ dataDir: this.opts.dataDir, configPath: () => this.opts.configPath,
      config: () => ctx.fleetConfig, current: () => [this.stopping, this.credentials.sessionIdentity?.id ?? null] });
    const store = new SettingsConfirmationStore({ audit: (event, fields) => this.log(`Settings confirmation ${event}: ${JSON.stringify(fields)}`) });
    this.confirmation = new SettingsHttpConfirmation(store, {
      principal: () => {
        const owner = this.credentials.sessionIdentity;
        if (!owner || this.stopping || this.admittedFinish) return null;
        return { id: owner.id, label: "setup session", source: "setup_session", current: () => !this.stopping && !this.admittedFinish
          && this.credentials.isSessionCurrent(owner) && (this.opts.now?.() ?? performance.now()) < this.startedAt + this.ttlMs };
      }, baseline: () => baselines.read(), snapshot: () => baselines.snapshot(),
      applied: (path, _result, execution) => {
        if (path === "/api/settings/quickstart/commit" && this.committedExecution === execution) this.committedApproved = true;
      },
    });
    ctx.settingsCommitted = execution => {
      const owner = this.credentials.sessionIdentity;
      if (!execution || !owner || !this.credentials.isSessionCurrent(owner) || this.stopping || this.admittedFinish) throw new Error("setup commit superseded");
      // This runs synchronously INSIDE the authorized writer. Never adopt a later async disk read.
      this.committedFingerprint = baselines.captureCommitted(); this.committedOwner = owner;
      this.committedExecution = execution; this.committedApproved = false;
    };
    return this.confirmation;
  }

  private async finishReady(): Promise<boolean> {
    const owner = this.credentials.sessionIdentity, gate = this.confirmationGate(), expected = this.committedFingerprint;
    const eligible = () => !!owner && owner === this.committedOwner && this.credentials.isSessionCurrent(owner)
      && !this.stopping && !this.admittedFinish && this.committedApproved && !!expected && expected === this.committedFingerprint
      && (this.opts.now?.() ?? performance.now()) < this.startedAt + this.ttlMs && !gate.store.list(owner.id).length
      && (this.opts.tunnel || this.signInCoordinator().ready);
    if (!eligible()) return false;
    const baseline = new SettingsBaselines({ dataDir: this.opts.dataDir, configPath: () => this.opts.configPath,
      config: () => this.setupContext!.fleetConfig, current: () => [this.stopping, this.credentials.sessionIdentity?.id ?? null] });
    try { const fresh = await baseline.read(); return eligible() && fresh.fingerprint === expected; }
    catch { return false; }
  }

  private async finishSetup(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const owner = this.credentials.sessionIdentity, gate = this.confirmationGate();
    const ready = await this.finishReady();
    const baseline = new SettingsBaselines({ dataDir: this.opts.dataDir, configPath: () => this.opts.configPath,
      config: () => this.setupContext!.fleetConfig, current: () => [this.stopping, this.credentials.sessionIdentity?.id ?? null] });
    let commitCurrent = false; try { commitCurrent = baseline.captureCommitted() === this.committedFingerprint; } catch { /* fail closed */ }
    if (!ready || !commitCurrent || req.aborted || res.destroyed || !owner || !this.credentials.isSessionCurrent(owner)
      || this.stopping || this.admittedFinish || owner !== this.committedOwner || gate.store.list(owner.id).length
      || (this.opts.now?.() ?? performance.now()) >= this.startedAt + this.ttlMs) {
      this.deny(res, 409, "Setup changed; review and confirm again."); return;
    }
    this.admittedFinish = true; // seal login admission before awaiting cleanup
    if (this.signIns && !await this.signIns.close()) {
      this.deny(res, 503, "signin_cleanup_failed"); return;
    }
    // Teardown may have waited while authority or the committed file changed.
    try { commitCurrent = baseline.captureCommitted() === this.committedFingerprint; } catch { commitCurrent = false; }
    if (!commitCurrent || req.aborted || res.destroyed || !this.committedApproved || owner !== this.committedOwner
      || gate.store.list(owner.id).length || this.stopping || !this.credentials.isSessionCurrent(owner)
      || (this.opts.now?.() ?? performance.now()) >= this.startedAt + this.ttlMs) {
      this.deny(res, 409, "Setup confirmation unavailable."); return;
    }
    this.handoverRequested = true;
    gate.store.close();
    res.setHeader("Content-Type", "application/json"); res.writeHead(202);
    res.end(JSON.stringify({ starting: true, watch: this.externalHost === null }));
    setTimeout(() => { void this.shutdown(true, "finished"); }, 10);
  }


  private get ttlMs(): number { return this.opts.ttlMs ?? SETUP_HOST_TTL_MS; }
  private get idleMs(): number { return this.opts.idleMs ?? SETUP_HOST_IDLE_MS; }
  private log(message: string): void { (this.opts.log ?? console.log)(message); }

  /**
   * The config the wizard edits: a file if there is one, otherwise a blank (a new fleet: nothing is written about the task
   * board, which is on); a file that does not load stays the plain blank it always was.
   */
  private readConfig() {
    if (!existsSync(this.opts.configPath)) return { defaults: { auto_pause_after: NEW_FLEET_IDLE_MINUTES }, instances: {} };
    try { return loadFleetConfig(this.opts.configPath); }
    catch { return { defaults: {}, instances: {} }; }
  }

  private context(): QuickstartApiContext {
    const config = this.readConfig();
    return {
      fleetConfig: config,
      dataDir: this.opts.dataDir,
      logger: { info: () => {}, warn: () => {} },
      // Nothing to preserve: before a fleet there are no comments and no hand
      // edits to keep, so a plain dump is the whole writer.
      saveFleetConfig: () => {
        const path = this.opts.configPath, before = readSettingsCommittedFile(path);
        const previousConfig = this.readConfig(), writtenConfig = structuredClone(config);
        const written = Buffer.from(yaml.dump(writtenConfig, { quotingType: '"', forceQuotes: false }));
        if (written.length > SETTINGS_BASELINE_MAX_FILE_BYTES) throw new SettingsConfirmationError(413, "settings_baseline_too_large");
        const replace = (bytes: Buffer): void => {
          const temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
          try {
            writeFileSync(temp, bytes, { mode: 0o600, flag: "wx" });
            renameSync(temp, path);
          } finally { try { unlinkSync(temp); } catch { /* renamed or not created */ } }
        };
        noteSettingsWrite(path, previousConfig, writtenConfig);
        replace(written);
        const revision = settingsRevision(path);
        return () => {
          // A receipt failure can compensate only this write, never a newer writer or an ABA revision.
          if (settingsRevision(path) !== revision || !readSettingsCommittedFile(path)?.equals(written)) return false;
          noteSettingsWrite(path, writtenConfig, previousConfig);
          if (before === null) unlinkSync(path); else replace(before);
          return true;
        };
      },
      // No fleet, so nothing is polling any bot token.
    };
  }

  async start(): Promise<{ port: number; sid: string; code: string; path: string; publicUrl: string | null }> {
    // This host writes fleet.yaml by dumping the loader's output, which expands
    // every default and drops every comment. That is fine for a file it is
    // creating and destructive to one somebody already has — and an existing
    // installation should be using the panel's wizard anyway, which edits the
    // document in place.
    const existing = this.readConfig();
    if (Object.keys(existing.instances ?? {}).length > 0) {
      throw new Error(
        "This installation already has agents configured. Open Settings in the dashboard and use the setup wizard there — it edits your fleet.yaml in place.",
      );
    }
    // Refuses while a fleet runs, and — since the record carries a role — is
    // equally refused to a fleet that starts while this host is up.
    this.lock = acquireFleetLock(this.opts.dataDir, { role: "setup-host", ...this.opts.lockProbe });
    this.startedAt = this.opts.now?.() ?? performance.now();
    const control = new SettingsControlServer(this.opts.dataDir, this.confirmationGate().store, () => !this.stopping && !this.admittedFinish);
    this.confirmationControl = control;
    try { this.cookieToken = loadOrCreateWebToken(this.opts.dataDir); await control.listen(); if (this.stopping) throw new Error("setup startup cancelled"); } catch (err) { await this.shutdown(false, "confirmation unavailable"); throw err; }

    const server = createServer((req, res) => this.handle(req, res));
    this.server = server;
    // Zero in tunnel mode, and the caller cannot override it: `resolvePort` is
    // the only thing that decides, so a flag or a config value cannot put a
    // fixed port behind a tunnel.
    const bindPort = this.opts.tunnel ? 0 : this.opts.port;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(bindPort, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
      });
      if (this.stopping) throw new Error("setup startup cancelled");
    } catch (err) { await this.shutdown(false, "listener unavailable"); throw err; }
    this.ttlTimer = setTimeout(() => { void this.shutdown(false, "ttl"); }, this.ttlMs);
    this.ttlTimer.unref?.();
    this.boundPort = (server.address() as { port: number }).port;
    this.touch();

    const publicUrl = this.opts.tunnel ? await this.openTunnel() : null;
    return { port: this.boundPort, sid: this.sid, code: this.code, path: this.basePath, publicUrl };
  }

  /**
   * Put the page behind a tunnel, or say why it is not.
   *
   * Three outcomes, and the third is the one that matters: a start that failed
   * while leaving a process it could not account for is not a fallback, it is a
   * stop. Carrying on would mean serving this page on loopback while something
   * we cannot see may still be exposing it.
   */
  private async openTunnel(): Promise<string | null> {
    if (this.stopping) throw new Error("Setup host stopped before tunnel startup");
    const abort = new AbortController(); this.tunnelAbort = abort;
    const managed = new ManagedTunnel({ dataDir: this.opts.dataDir, log: m => this.log(m) });
    this.managedTunnel = managed;
    const provider = this.opts.tunnelProvider ?? new CloudflaredProvider();
    const startup = managed.start(provider, {
      sid: this.sid,
      origin: new URL(`http://127.0.0.1:${this.boundPort}`),
      pagePath: this.basePath,
      readinessMarker: this.credentials.readinessMarker,
      expiresAt: (this.opts.now ?? Date.now)() + this.ttlMs,
      signal: abort.signal,
      // The provider's own readiness probe arrives here under the public
      // hostname, so it has to be on the list before that probe runs. Exactly
      // the one host the validator just accepted — the alternative shortcuts,
      // accepting any Host during startup or any `*.trycloudflare.com`, are
      // each a hole that outlives the ten seconds they would save.
      onCandidateHost: host => { if (!this.stopping && !abort.signal.aborted) this.externalHost = host; },
    });
    this.tunnelStartup = startup;
    let result: import("./tunnel/manager.js").ManagedStartResult;
    try { result = await startup; }
    finally { if (this.tunnelStartup === startup) this.tunnelStartup = null; }
    if (this.stopping || abort.signal.aborted) throw new Error("Setup host stopped during tunnel startup");

    if (result.ok) {
      this.tunnelHandle = result.handle;
      this.externalHost = new URL(result.handle.baseUrl).host;
      // The page is gone the moment the tunnel is, and a session whose
      // hostname has changed underneath it is not a session to keep.
      result.handle.onUnexpectedExit(() => {
        this.log("The tunnel closed unexpectedly. Run `agend setup --tunnel` again for a new link.");
        void this.shutdown(false, "tunnel died");
      });
      return result.handle.pageUrl;
    }

    // Whatever happens below, a host that never became a working tunnel does
    // not stay on the list.
    if (!result.ok) this.externalHost = null;

    if (result.leaseHeld) {
      // Fail closed: a tunnel process we cannot account for may still be
      // pointed at this listener, so there is no honest "falling back to
      // localhost" to announce.
      await this.shutdown(false, "tunnel could not be cleaned up");
      throw new Error(`Could not open a tunnel, and could not confirm it was cleaned up: ${result.message}`);
    }

    this.log(`No public tunnel: ${result.message}`);
    this.log("The link below only works on this machine — a phone will not be able to open it.");
    return null;
  }

  private boundPort = 0;

  /**
   * The hosts this listener will answer to.
   *
   * Origin==Host alone accepts any Host at all, which was harmless while the
   * only way in was loopback. It stops being harmless the moment something in
   * front of the listener can set it, so the set is named rather than inferred.
   */
  private allowedHosts(): string[] {
    const hosts = [`127.0.0.1:${this.boundPort}`, `localhost:${this.boundPort}`, `[::1]:${this.boundPort}`];
    // Exactly the host this tunnel answers on, and only while it is ours. An
    // ephemeral port can be handed to a later listener, and a tunnel nobody
    // cleaned up would then be pointed at that one — this list is what makes
    // the zombie's requests 403 instead of reaching a stranger's page.
    if (this.externalHost) hosts.push(this.externalHost);
    return hosts;
  }

  /**
   * Whether the browser reached this over TLS.
   *
   * Derived from what this process knows it is serving, never from
   * `X-Forwarded-Proto`: that header is set by whatever is in front, including
   * an attacker, and a cookie's Secure attribute is not something to take on
   * trust from a request.
   */
  private get endpointIsHttps(): boolean { return this.externalHost !== null; }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { void this.shutdown(false, "idle"); }, this.idleMs);
    this.idleTimer.unref?.();
  }

  /**
   * The answer for anything that is not this page.
   *
   * Byte-identical whatever the reason, because the difference between "wrong
   * sid" and "no such path" is precisely how a sid gets found.
   */
  private notFound(res: ServerResponse): void {
    res.setHeader("Content-Type", "application/json");
    res.writeHead(404);
    res.end(JSON.stringify({ error: "not found" }));
  }

  private deny(res: ServerResponse, status: number, error: string): void {
    res.setHeader("Content-Type", "application/json");
    res.writeHead(status);
    res.end(JSON.stringify({ error }));
  }

  private hostAllowed(req: IncomingMessage): boolean {
    const host = req.headers.host;
    return typeof host === "string" && this.allowedHosts().includes(host);
  }

  private presentedCookie(req: IncomingMessage): string | undefined {
    return parseCookieHeader(req.headers.cookie).get(fleetCookieName(SETUP_COOKIE_NAME, this.cookieToken));
  }

  /** Spend an attempt's worth of consequence: at zero the page is over. */
  private afterFailure(res: ServerResponse, kind: "locked" | "rejected", attemptsLeft: number): void {
    if (kind === "locked") {
      this.deny(res, 410, "too many failed attempts — run `agend setup` again on the host");
      setTimeout(() => { void this.shutdown(false, "lockout"); }, 10);
      return;
    }
    this.deny(res, 401, `incorrect — ${attemptsLeft} attempt${attemptsLeft === 1 ? "" : "s"} left`);
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Vary", "Cookie");
    // On every response, not just the redirect that used to carry it: a shared
    // cache in front of this — which is what a tunnel edge is — must never keep
    // a copy of a page or an answer belonging to one setup session.
    res.setHeader("Cache-Control", "no-store");
    // #1490: no response of this host may be framed or load anything; the HTML pages below get their own nonce.
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    // M-4078: an unparseable target is a 400, never a throw out of this synchronous listener.
    let url: URL;
    try { url = new URL(req.url ?? "/", `http://127.0.0.1:${this.boundPort}`); }
    catch { res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" }).end("Bad request"); return; }

    // Everything below the sid, and nothing else. Checked before the idle timer
    // is touched, or a scanner that cannot find the page could still keep it
    // open forever by knocking on the wrong paths.
    const segments = url.pathname.split("/");
    if (segments[1] !== "s" || !this.credentials.matchesSid(segments[2] ?? "")) {
      this.notFound(res);
      return;
    }
    const rest = `/${segments.slice(3).join("/")}`;

    if (!isSameOriginRequest(req) || !this.hostAllowed(req)) {
      this.deny(res, 403, "cross-site request rejected");
      return;
    }

    // The two unauthenticated endpoints: the page that asks for the code, and
    // the exchange itself. Everything else needs the cookie.
    if (req.method === "GET" && (rest === "/" || rest === "")) {
      const signedIn = this.credentials.checkCookie(this.presentedCookie(req)).kind === "ok";
      // Only a session that exists keeps the page alive. Reloading the code
      // prompt is not use of the page, and treating it as such would let
      // anyone holding the link hold the window open indefinitely.
      if (signedIn) this.touch();
      const nonce = randomBytes(16).toString("base64");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Content-Security-Policy", setupContentSecurityPolicy(nonce));
      res.writeHead(200);
      // The wizard itself is only served to a session that has the cookie; an
      // unauthenticated visitor gets the code prompt and nothing about this
      // machine.
      res.end(setupPage(signedIn
        ? SETUP_FORM_HTML
        : SETUP_CODE_PAGE_HTML.replace("__AGEND_SETUP_MARKER__", this.credentials.readinessMarker), nonce));
      return;
    }
    if (req.method === "POST" && rest === "/open") {
      this.redeem(req, res);
      return;
    }

    const verdict = this.credentials.checkCookie(this.presentedCookie(req));
    if (verdict.kind === "locked") { this.afterFailure(res, "locked", 0); return; }
    if (verdict.kind === "rejected") { this.afterFailure(res, "rejected", verdict.attemptsLeft); return; }
    if (verdict.kind === "unauthenticated") {
      this.deny(res, 401, "enter the setup code first");
      return;
    }

    // Only now: an authorized request is the only kind that should be able to
    // keep this page alive.
    if (!(req.method === "GET" && (/^\/api\/settings\/pending(?:\/[0-9a-f]{32})?$/.test(rest) || rest === "/setup/signins"))) this.touch();

    if (req.method === "GET" && rest === "/setup/signin.js") {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8"); res.writeHead(200); res.end(setupSignInScript()); return;
    }
    if ((req.method === "GET" || req.method === "POST") && rest === "/setup/signins") {
      void this.handleSignIns(req, res); return;
    }

    if (req.method === "GET" && rest === "/setup/status") {
      const owner = this.credentials.sessionIdentity;
      void this.finishReady().then(ready => {
        if (req.aborted || res.destroyed) return;
        if (!owner || this.stopping || !this.credentials.isSessionCurrent(owner) || this.admittedFinish) {
          this.deny(res, 409, "Setup confirmation unavailable."); return;
        }
        res.setHeader("Content-Type", "application/json"); res.writeHead(200);
        // #2650 item 10: remaining_ms lets the page count down to the TTL (performance.now() based, as startedAt is).
        const remaining = Math.max(0, Math.round(this.startedAt + this.ttlMs - (this.opts.now?.() ?? performance.now())));
        res.end(JSON.stringify({ pre_fleet: true, ttl_ms: this.ttlMs, remaining_ms: remaining, finish_ready: ready }));
      }).catch(() => this.deny(res, 409, "Setup confirmation unavailable."));
      return;
    }
    if (req.method === "POST" && rest === "/setup/finish") {
      void this.finishSetup(req, res).catch(() => this.deny(res, 409, "Setup confirmation unavailable.")); return;
    }
    // The wizard API is mounted under the sid too, so its paths are rewritten
    // rather than exposed at the root where a scanner could reach them.
    const inner = new URL(rest + url.search, "http://127.0.0.1");
    const next = (request: IncomingMessage, response: ServerResponse, address: URL): boolean =>
      handleQuickstartRequest(request, response, address, this.setupContext ??= this.context());
    if (this.confirmationGate().handle(req, res, inner, next) || next(req, res, inner)) return;

    this.notFound(res);
  }

  /** Exchange the typed code for a session cookie. The only way in. */
  private redeem(req: IncomingMessage, res: ServerResponse): void {
    let body = "";
    req.on("data", chunk => {
      body += String(chunk);
      if (body.length > 4096) { req.destroy(); }
    });
    req.on("end", () => {
      let provided = "";
      try { provided = String((JSON.parse(body || "{}") as { code?: unknown }).code ?? ""); } catch { /* empty */ }
      const verdict = this.credentials.redeem(provided);
      if (verdict.kind === "ok" && verdict.secret) {
        this.touch();
        res.setHeader("Set-Cookie", buildSetupCookie(verdict.secret, {
          path: this.basePath,
          secure: this.endpointIsHttps,
          maxAgeSeconds: Math.ceil(this.ttlMs / 1000),
          webToken: this.cookieToken,
        }));
        res.setHeader("Content-Type", "application/json");
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (verdict.kind === "locked") { this.afterFailure(res, "locked", 0); return; }
      if (verdict.kind === "rejected") { this.afterFailure(res, "rejected", verdict.attemptsLeft); return; }
      this.deny(res, 400, "enter the setup code");
    });
  }

  /**
   * Let go of the port, then hand it over.
   *
   * `closeAllConnections()` first, and not as a nicety: a browser polling for
   * the fleet holds a connection open, and `close()` waits for it. Measured, a
   * single open poll stops the close from ever completing — so the form would
   * hang at "starting…" and the fleet would never be spawned.
   */
  shutdown(spawnSuccessor: boolean, reason: string): Promise<void> {
    return this.shutdownPromise ??= this.performShutdown(spawnSuccessor, reason);
  }

  private async performShutdown(spawnSuccessor: boolean, reason: string): Promise<void> {
    this.stopping = true;
    this.tunnelAbort?.abort(); this.externalHost = null;
    this.confirmation?.store.close();
    const confirmationClosed = this.confirmationControl?.close();
    // A handover asked for by the wizard survives a shutdown that began for a
    // different reason.
    const handOver = this.admittedFinish && (spawnSuccessor || this.handoverRequested);
    if (this.ttlTimer) clearTimeout(this.ttlTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);

    // 1. Capability first. Anything still in flight — including a request
    //    arriving through a tunnel that is still up — is already unauthorized
    //    from here, so the order below can take its time without a window.
    this.credentials.revoke();
    const signInsClosed = this.signIns?.close();

    // 2. The listener, and its open connections. From this point the public URL
    //    reaches nothing, whatever the tunnel is doing.
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }

    // 3. The tunnel, with proof.
    await this.tunnelStartup?.catch(() => {});
    if (this.managedTunnel) {
      const stopped = await this.managedTunnel.stop(reason);
      this.tunnelStopResult = stopped.confirmed ? "confirmed" : "unconfirmed";
      if (!stopped.confirmed) {
        this.log(
          `The tunnel could not be confirmed closed${stopped.pid !== null ? ` (pid ${stopped.pid})` : ""}: ${stopped.reason}. `
          + "That URL may keep answering 'origin unavailable' for a while; nothing behind it is reachable. "
          + `To clean up by hand, kill ${stopped.pid !== null ? `pid ${stopped.pid}` : "the cloudflared process"}. `
          + "No new tunnel will be opened until this is resolved.",
        );
      }
    }

    await confirmationClosed;
    const loginCleanup = await signInsClosed;
    releaseFleetLock(this.lock);
    this.lock = undefined;

    if (!handOver || loginCleanup === false) {
      if (loginCleanup === false) this.log("Backend sign-in cleanup could not be confirmed; AgEnD was NOT started. Close the setup-owned login process before retrying.");
      this.log(`Setup host stopped (${reason}). Run \`agend setup\` again to reopen it.`);
      return;
    }

    if (this.tunnelStopResult === "unconfirmed" && !this.mayHandOverWithUnconfirmedTunnel()) {
      // Fail closed. The config is written; what is missing is a process this
      // one is not willing to start while a tunnel it cannot account for could
      // still be pointed at the port that process would bind.
      this.log(
        "Your configuration has been saved, but AgEnD was NOT started: a tunnel could not be confirmed closed "
        + "and this host is not on an ephemeral port, so starting the fleet could put its dashboard behind that tunnel. "
        + "Kill the cloudflared process, then run `agend start` on this machine.",
      );
      return;
    }

    // M-4740: stamp the release this setup ran on; the first-run trial is for new installs only.
    markSetupComplete(this.opts.dataDir, agendVersion() ?? undefined);
    // M-5487: the page is done, setup is not: the dashboard's card asks the first agent for its answer. Never in the way of the start.
    // An earlier record is replaced on purpose. This page only makes a NEW fleet (start() refuses one that has agents), which
    // hasn't run yet: what is there is a quickstart stopped halfway, or a removed fleet's, whose "answered" isn't this one's.
    try { beginSetup(this.opts.dataDir, "setup"); } catch (err) { this.log(`Setup progress could not be written: ${(err as Error).message}`); }
    this.log("Setup complete — starting AgEnD.");
    // #1519 P7: where its dashboard will be, and how to sign in to it.
    for (const line of dashboardLines(dashboardPort(this.opts.configPath), { webOnly: webOnlyConfigFile(this.opts.configPath) })) this.log(line);
    (this.opts.spawnFleet ?? defaultSpawnFleet)();
  }

  /**
   * Whether an unconfirmed tunnel may be left behind while the fleet starts.
   *
   * Ruled on by fable, and conditional by construction. The reasoning only
   * holds because a leftover tunnel points at an ephemeral port this process
   * owned and nothing will deliberately bind again — so the damage of being
   * wrong is a URL that answers "unavailable", not a public dashboard.
   *
   * **If anyone puts this host back on the health port, this ruling is void**
   * and the path must return to refusing the handover. That is the first
   * condition below rather than a note in a comment, precisely so the change
   * that breaks the reasoning also flips the behaviour.
   */
  private mayHandOverWithUnconfirmedTunnel(): boolean {
    // Each of these reads the thing itself rather than a flag set alongside it.
    // A boolean assigned on the same line that does the work is true whenever
    // the line ran, which makes "all four conditions are checked" a sentence
    // about nothing — remove the work and the flag goes with it.
    const onEphemeralPort = this.opts.tunnel === true && this.opts.port === 0;
    const listenerClosed = this.server === null;
    const credentialsRevoked = this.credentials.revokedNow;
    const leaseKept = existsSync(leasePath(this.opts.dataDir));
    return onEphemeralPort && listenerClosed && credentialsRevoked && leaseKept;
  }
}
