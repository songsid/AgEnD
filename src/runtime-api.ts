/** Local administrator API for pairing and managing execution computers. */
import { remoteRuntimeEnabled } from "./runtime-switches.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBoundedWebBody } from "./web-body.js";
import { accountIdentityVisible, machineWithoutAccountIdentity, nativeCliAuthorization, probeWithoutAccountIdentity, remoteSetupActor, runtimePairingAdmin, type WindowsCliApiContext } from "./windows-cli-api.js";
import { runtimeFacts } from "./cli-registry.js";
import { INSTALLABLE_CLIS, isInstallableCli, type InstallableCliId } from "./runtime-cli-install.js";
import type { RuntimeSwitchStates } from "./runtime-protocol.js";
import { RuntimeNotPendingError, type RuntimeCoordinator } from "./runtime-coordinator.js";
import { createRuntimeBundle } from "./runtime-bundle.js";
import type { RuntimeMachine } from "./runtime-protocol.js";
import type { WindowsCliProbe } from "./windows-cli.js";
import { validateNativeTask } from "./windows-cli-worker.js";
import { runtimeServerOrigin } from "./runtime-connection.js";
import { gatewayRequestContext } from "./web-request-context.js";
import type { RuntimeInstallService } from "./runtime-install.js";
import { LATEST_ACK_FIELD } from "./cli-audited.js";
import { cachedSettingsBody, isSettingsReplay, settingsRequestExecution, settingsRequestLocalAdmin, settingsRequestRequester } from "./settings-request-capability.js";

export interface RuntimeApiContext extends WindowsCliApiContext { linuxDashboard?: import("./linux-runtime-dashboard.js").LinuxDashboard; runtimeCoordinator?(): RuntimeCoordinator; runtimeInstaller?(): RuntimeInstallService;
  /** #6243: a computer was just approved over a public link (FleetManager posts the Notice). */
  runtimeApprovedOverLink?(req: IncomingMessage, computer: { name: string; hostname?: string }): void }
/** #6243: over a public link, why a Runtime step was refused: the sentence, and a code the page says in its own words with "Authorize this browser". */
const VERIFIED_ONLY = { error: "Over a public link, only a verified administrator can do this", code: "verified_admin_required" };
/**
 * #6243: a Runtime connects straight to the AgEnD computer and the public link never carries that connection (`/runtime/v1/*`),
 * so an address that is the link's own can't be the one a package connects to. By name, whatever the port or a final dot.
 */
export function isLinkAddress(req: IncomingMessage, origin: string): boolean {
  const link = gatewayRequestContext(req), name = (value: string): string => new URL(value).hostname.toLowerCase().replace(/\.$/, "");
  try { return !!link && name(origin) === name(link.expectedOrigin); } catch { return true; }
}
/**
 * #3190 Part 3b: one CLI install the dashboard asked a computer for. Kept in memory only (never the journal, never a file): who asked, which CLI and
 * how it ended. The text is the Runtime's own refusal sentence (it carries no path, URL or output), or a fixed one of ours.
 */
export interface CliInstallJob { cli: InstallableCliId; state: "installing" | "done" | "failed"; startedAt: number; finishedAt?: number; version?: string; error?: string }
const INSTALL_DEADLINE_MS = 11 * 60_000;          // longer than the Runtime's own overall limit (CLI_INSTALL_TIMEOUT_MS, 10 minutes), so the Runtime's answer is the one shown
const installJobs = new WeakMap<RuntimeCoordinator, Map<string, CliInstallJob>>();
/** What `accounts.switches` must answer, checked here before it goes on to the browser: only these fields, and only these types. Null: not that. */
function switchStatesOf(value: unknown): RuntimeSwitchStates | null {
  const one = (entry: unknown): { on: boolean; until?: number } | null => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const { on, until } = entry as { on?: unknown; until?: unknown };
    if (typeof on !== "boolean" || (until !== undefined && (typeof until !== "number" || !Number.isFinite(until)))) return null;
    return { on, ...(until !== undefined ? { until: until as number } : {}) };
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const accounts = one((value as { accounts?: unknown }).accounts), install = one((value as { install?: unknown }).install);
  return accounts && install ? { accounts, install } : null;
}
/**
 * How long a POST waits to see whether the Runtime refuses at once. The refusals that matter (the owner's switch is off, an install the Runtime
 * will not take) come back from the computer in a few milliseconds over its connection, and a bare `setImmediate` is gone before they can: the page
 * got a 202 and only later a failed job. A run that is really under way is still answered 202 after this long, and followed through the job.
 */
const EARLY_ANSWER_MS = 1500;
const jobsOf = (hub: RuntimeCoordinator): Map<string, CliInstallJob> => { let jobs = installJobs.get(hub); if (!jobs) installJobs.set(hub, jobs = new Map()); return jobs; };
function json(res: ServerResponse, status: number, value: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end(JSON.stringify(value));
}
export function handleRuntimeRequest(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RuntimeApiContext, bundle = createRuntimeBundle): boolean {
  if (url.pathname !== "/ui/runtimes" && !url.pathname.startsWith("/ui/runtimes/")) return false;
  const method = req.method ?? "GET";
  // The Windows package and its installer pin: over a public link the fixed one's verified admin only (#6243), and the package
  // only for an address that isn't the link's own (isLinkAddress), since a Runtime connects to this computer directly.
  const forComputer = url.pathname === "/ui/runtimes/download/windows" || url.pathname === "/ui/runtimes/installer";
  const linkRefused = (): boolean => forComputer && !!gatewayRequestContext(req) && !runtimePairingAdmin(req, url, ctx, "fixed");
  if (linkRefused()) { json(res, 403, VERIFIED_ONLY); return true; }
  if (!nativeCliAuthorization(req, url, ctx)) { json(res, 403, { error: "Runtime settings require a local dashboard administrator" }); return true; }
  const enabled = remoteRuntimeEnabled() && !!ctx.runtimeCoordinator;
  if (!enabled) { json(res, method === "GET" && url.pathname === "/ui/runtimes" ? 200 : 404, { enabled: false, machines: [] }); return true; }
  if (["GET", "HEAD", "POST"].includes(method) && url.pathname === "/ui/runtimes/download/windows") {
    if (url.search) { json(res,400,{error:"Runtime downloads do not accept file paths or options"});return true; }
    const send = (serverOrigin?: string): void => { try {
      const file=serverOrigin === undefined ? bundle() : bundle({serverOrigin});
      res.writeHead(200,{"Content-Type":"application/zip","Content-Disposition":`attachment; filename="${file.filename}"`,
        "Content-Length":file.bytes.length,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-Agend-SHA256":file.sha256});
      res.end(method === "HEAD" ? undefined : file.bytes);
    } catch { json(res,503,{error:"The matching Windows Runtime package is unavailable on this host. Update or reinstall AgEnD and retry."}); }
    };
    if (method !== "POST" && gatewayRequestContext(req)) { json(res,400,{error:"Over a public link, say which address of the AgEnD computer the Runtime connects to"});return true; }
    if (method === "POST") {
      void (async () => {
        const raw = await readBoundedWebBody(req,4096);
        if (linkRefused()) { json(res,403,VERIFIED_ONLY);return; }
        if (!nativeCliAuthorization(req,url,ctx)) { json(res,403,{error:"Authorization expired"});return; }
        const body: unknown = JSON.parse(raw.toString("utf8"));
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key=>key!=="server") || !("server" in body)) throw Error("Invalid connection information");
        const origin=runtimeServerOrigin(body.server);
        if (isLinkAddress(req,origin)) { json(res,400,{error:"A Runtime connects to the AgEnD computer directly. Enter an address of that computer, not this public link's.",code:"link_address"});return; }
        if (!res.destroyed && !res.writableEnded) send(origin);
      })().catch(()=>json(res,nativeCliAuthorization(req,url,ctx)?400:403,{error:nativeCliAuthorization(req,url,ctx)?"Enter a valid HTTPS AgEnD origin (HTTP is allowed only for loopback)":"Authorization expired"}));
    } else send();
    return true;
  }
  // What the copied PowerShell command pins: the SHA-256 of the exact install.ps1 bytes this server sends. The dashboard an
  // administrator is looking at is the trust anchor, so this is read here (that administrator only), never from the script's own response.
  if (method === "GET" && url.pathname === "/ui/runtimes/installer") {
    if (url.search) { json(res, 400, { error: "The installer information takes no options" }); return true; }
    try { json(res, 200, ctx.runtimeInstaller!().installer()); }
    catch { json(res, 503, { error: "The Windows Runtime installer is unavailable on this host. Update or reinstall AgEnD and retry." }); }
    return true;
  }
  const hub = ctx.runtimeCoordinator!();
  // The header token (an agent's) may still use these routes, but it is shown no account: only an admin session is (accountIdentityVisible; M-3278: the public link's too).
  const machineFor = (machine: RuntimeMachine): RuntimeMachine => accountIdentityVisible(req, url, ctx) ? machine : machineWithoutAccountIdentity(machine);
  // `enrollments` is what the page shows next to a token it issued (a status and a time, never the token or its hash), so a computer that joins is noticed on the next refresh. Only the administrator
  // session that makes and revokes them is shown them: the header token (an agent's) gets none.
  // Paired Linux requires the separate Fleet opt-in. Keep its records out of the Windows picker.
  // An approval can grant control of a computer running as root (#5285): over a public link only the fixed one's verified
  // admin has any of it (#6243), and the computer itself still connects to this one directly.
  const linuxAdmin = () => nativeCliAuthorization(req, url, ctx) && runtimePairingAdmin(req, url, ctx, "fixed");
  // The fixed link's other admins are told the section is there for a verified one; the temporary link says nothing.
  const linuxNeedsVerified = () => gatewayRequestContext(req)?.named === true && !linuxAdmin() && accountIdentityVisible(req, url, ctx);
  const approvedOverLink = (computer: { name: string; hostname?: string } | undefined): void => {
    if (!computer || !gatewayRequestContext(req)) return;
    try { ctx.runtimeApprovedOverLink?.(req, computer); } catch { /* the approval stands; its Notice logs its own failures */ }
  };
  const locations = hub.linux?.dispatch && ctx.linuxDashboard?.linux === hub.linux ? ctx.linuxDashboard : undefined;
  if (method === "GET" && url.pathname === "/ui/runtimes") {
    json(res, 200, {
      enabled: true, machines: hub.listMachines().map(machineFor),
      enrollments: accountIdentityVisible(req, url, ctx) ? hub.listEnrollments() : [],
      ...(locations && linuxAdmin() ? { linuxLocations: locations.machines() } : {}),
      ...(hub.linux && linuxAdmin() ? { linuxMachines: hub.linux.list() } : hub.linux && linuxNeedsVerified() ? { linuxNeedsVerified: true } : {}),
    });
    return true;
  }
  if (locations && method === "POST" && !url.search &&
      (url.pathname === "/ui/runtimes/linux/check" || url.pathname === "/ui/runtimes/linux/save")) {
    const actor = linuxAdmin() && remoteSetupActor(req,url,ctx);
    if (!actor) { json(res,403,{}); return true; }
    const current = () => !req.aborted && !res.destroyed && linuxAdmin() && remoteSetupActor(req,url,ctx) === actor &&
      ctx.linuxDashboard === locations && ctx.runtimeCoordinator?.().linux === locations.linux;
    void (async () => {
      const body = await readBoundedWebBody(req,8192);
      if (!current()) return json(res,403,{});
      const result = await locations.run(url.pathname.endsWith("/check") ? "check" : "save", JSON.parse(body.toString("utf8")),actor,current);
      if (!current()) return json(res,403,{});
      json(res,200,result);
    })().catch(() => json(res,current()?409:403,{}));
    return true;
  }
  if (url.pathname.startsWith("/ui/runtimes/linux/")) {
    const linux = hub.linux;
    const route = /^\/ui\/runtimes\/linux\/(?:pairing|([a-f0-9-]{36})\/(approve|revoke))$/.exec(url.pathname);
    if (!linux || !route || method !== "POST" || url.search) { json(res, 404, {}); return true; }
    if (!linuxAdmin()) { json(res, 403, {}); return true; }
    void (async () => {
      const raw = await readBoundedWebBody(req, 1024);
      if (!linuxAdmin()) { json(res, 403, {}); return; }
      if (req.aborted || res.destroyed) return;
      const body = JSON.parse(raw.toString("utf8"));
      const [, id, action] = route;
      if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, {});
      if (action === "approve") {
        if (Object.keys(body).length !== 2 || body.acceptPrivileges !== true || typeof body.fingerprint !== "string")
          return json(res, 400, {});
        const computer = linux.list().find(machine => machine.id === id);
        linux.approve(id, body.fingerprint);
        approvedOverLink(computer);
      } else {
        if (Object.keys(body).length) return json(res, 400, {});
        if (!action) return json(res, 201, linux.issue());
        linux.revoke(id);
      }
      json(res, 200, { ok: true });
    })().catch(() => json(res, linuxAdmin() ? 400 : 403, {}));
    return true;
  }
  // One-time install-command tokens. Exactly the people who may create a pairing code (#3327): an administrator signed in on this dashboard (its session and CSRF, the
  // page's own buttons; over a public link a verified one, #6243 — ending an unused token stays any admin's), never the bare header token, because a token is a way to join a computer with nobody approving it. Asked again after the body is read. The token
  // is in the one reply that issues it and nowhere else. `actor` is the opaque session handle the audit record keeps.
  const enrollRoute = /^\/ui\/runtimes\/enrollment(?:\/([a-f0-9-]{36})\/(revoke))?$/.exec(url.pathname);
  if (enrollRoute) {
    if (method !== "POST") { json(res, 404, { error: "Unknown runtime operation" }); return true; }
    const mayIssue = (): boolean => !!enrollRoute[1] || runtimePairingAdmin(req, url, ctx);
    const actorNow = (): string | null => nativeCliAuthorization(req, url, ctx) && mayIssue() ? remoteSetupActor(req, url, ctx) : null;
    if (remoteSetupActor(req, url, ctx) && !mayIssue()) { json(res, 403, VERIFIED_ONLY); return true; }
    if (!actorNow()) { json(res, 403, { error: "An install command needs an administrator signed in on this dashboard" }); return true; }
    void (async () => {
      const raw = await readBoundedWebBody(req, 1024);
      const actor = actorNow();
      if (!actor) { json(res, 403, { error: "Authorization expired" }); return; }
      const body: unknown = raw.length ? JSON.parse(raw.toString("utf8")) : {};
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) throw Error("Install-command tokens take no fields");
      if (enrollRoute[1]) json(res, 200, { enrollment: hub.revokeEnrollment(enrollRoute[1], actor) });
      else json(res, 201, hub.createEnrollment(actor));
    })().catch(error => { const authorized = actorNow() !== null; json(res, authorized ? 400 : 403, { error: authorized ? error instanceof Error ? error.message : "Runtime operation failed" : "Authorization expired" }); });
    return true;
  }
  const tasksRoute = /^\/ui\/runtimes\/machines\/([a-f0-9-]{36})\/tasks(?:\/([a-z0-9-]{16,80})\/cancel)?$/.exec(url.pathname);
  if (tasksRoute) {
    const id = tasksRoute[1], runId = tasksRoute[2];
    if (!hub.machine(id)) { json(res, 404, { error: "Runtime machine not found" }); return true; }
    if (method === "GET" && !runId) { json(res, 200, { tasks: hub.diagnosticTasks(id) }); return true; }
    if (method !== "POST") { json(res, 404, { error: "Unknown runtime task operation" }); return true; }
    void (async () => {
      const raw = await readBoundedWebBody(req, 80_000);
      if (!nativeCliAuthorization(req, url, ctx)) { json(res, 403, { error: "Authorization expired" }); return; }
      const input: unknown = JSON.parse(raw.toString("utf8"));
      if (res.destroyed || res.writableEnded) return;
      let task: unknown;
      if (runId) {
        if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length) throw Error("Cancel takes no fields");
        if (!hub.diagnosticTasks(id).some(task => task.id === runId)) throw Error("Task does not belong to this runtime machine");
        task = await hub.call(id, "cancel", { runId });
      } else {
        const value = validateNativeTask(input);
        const existed = hub.diagnosticTasks(id).some(task => task.id === value.requestId);
        try { task = await hub.call(id, "run", { task: value }); }
        catch (error) {
          // A recorded send owns its request ID even if its acknowledgement was lost.
          const recorded = !existed && hub.diagnosticTasks(id).find(task => task.id === value.requestId);
          if (!recorded) throw error;
          task = recorded;
        }
      }
      if (!nativeCliAuthorization(req, url, ctx)) { json(res, 403, { error: "Authorization expired" }); return; }
      json(res, 202, { task });
    })().catch(error => { const authorized = nativeCliAuthorization(req, url, ctx); json(res, authorized ? 400 : 403, { error: authorized ? error instanceof Error ? error.message : "Runtime task operation failed" : "Authorization expired" }); });
    return true;
  }
  const setupRoute = /^\/ui\/runtimes\/machines\/([a-f0-9-]{36})\/(remote-setup|cli-install)$/.exec(url.pathname);
  if (setupRoute) {
    // Only an administrator session (remoteSetupActor; M-3278: the public link's too); a header token or guest gets nothing, and is not told why.
    const id = setupRoute[1], what = setupRoute[2], machine = hub.machine(id);
    // AGEND-148 (Prism R3 on #3539): an install (and the Update that reuses it) is the Settings gate's confirmed replay and nothing else — the same gate, principal, per-admin policy and replay
    // that #3542 put in front of the host's install (settings-http-confirmation.ts proposes it; the administrator's own Apply now / digest-bound code confirms it). The replay has no session: the
    // administrator is the gate's requester, asked the way the host route asks (`settingsRequestLocalAdmin`: the execution not stale, the local-admin principal live), and the name the
    // computer's audit log keeps is the opaque `admin:<handle>`. The computer's owner's own switch is asked on that computer, separately (`cli.install` below).
    const viaGate = isSettingsReplay(req);
    const actorNow = (): string | null => {
      if (!viaGate) return remoteSetupActor(req, url, ctx);
      const handle = settingsRequestRequester(req)?.handle;
      try { return handle && /^[a-f0-9]{16}$/.test(handle) && settingsRequestLocalAdmin(req) ? `admin:${handle}` : null; } catch { return null; }
    };
    if (viaGate && !(what === "cli-install" && method === "POST") || !actorNow()) { json(res, 403, { error: "Installing CLIs on a computer needs a local dashboard administrator" }); return true; }
    if (what === "cli-install" && method === "POST" && !viaGate) { json(res, 403, { error: "install_confirmation_required" }); return true; }
    if (!machine) { json(res, 404, { error: "Runtime machine not found" }); return true; }
    const jobs = jobsOf(hub);
    if (what === "remote-setup" && method === "GET") {
      // What the computer's owner allowed, read from the computer itself (the server cannot change it). An offline or older Runtime has no answer.
      void (async () => {
        let switches: RuntimeSwitchStates | null = null;
        const capable = machine.runtimeInfo?.capabilities.includes("cli-install") === true;
        let answered: unknown, got = false;
        if (capable && machine.status === "online") { try { answered = await hub.callAccount(id, "accounts.switches", {}, 15_000); got = true; } catch { /* shown as "could not read" */ } }
        if (!actorNow()) { json(res, 403, { error: "Authorization expired" }); return; }
        // What came back from the computer is checked before the browser sees it: a wrong shape is one fixed error, not a pass-through.
        if (got) { switches = switchStatesOf(answered); if (!switches) { json(res, 502, { error: "That computer's answer about its setup was not understood" }); return; } }
        json(res, 200, { capable, online: machine.status === "online", switches, job: jobs.get(id) ?? null,
          catalog: Object.values(INSTALLABLE_CLIS).map(({ id: cli, version, kind }) => ({ id: cli, version, kind, pin: runtimeFacts(cli, "install")?.pin ?? "integrity" })) });
      })().catch(() => json(res, 400, { error: "Could not read this computer's setup" }));
      return true;
    }
    if (what === "cli-install" && method === "POST") {
      let spent = false;                                               // the confirmed change's admission was used: its authority is not asked about again (see `execution.complete()`)
      void (async () => {
        const raw = cachedSettingsBody(req) ?? Buffer.alloc(0);       // the gate's replay carries the body it held; there is no stream to read
        const actor = actorNow();
        if (!actor) { json(res, 403, { error: "Authorization expired" }); return; }
        const input: unknown = JSON.parse(raw.toString("utf8"));
        if (!input || typeof input !== "object" || Array.isArray(input) || !("cli" in input) || !isInstallableCli(input.cli) || Object.keys(input).some(k => k !== "cli" && k !== LATEST_ACK_FIELD)) throw Error("Choose a CLI this Runtime installs");
        const cli = input.cli, acked = (input as Record<string, unknown>)[LATEST_ACK_FIELD];
        // AGEND-153: a CLI whose Update is the registry's named exception (the vendor's newest release, not audited) and that the computer already has is UPDATED (`cli.update`); the same route, the same
        // body (the CLI's id and nothing else), the same gate. One the computer does not have yet is installed to the pinned release, as for every other CLI.
        const present = (machine.inventory?.clis ?? []).some(item => item.id === cli && item.path);
        const toLatest = runtimeFacts(cli, "update")?.kind === "latest-unaudited" && present;
        // AGEND-154 (Prism P2-1 on #3552): the vendor's latest, not audited, is started only by a request that says it knows so (`acceptLatestUnaudited: true`, which the page that labels the button
        // "not audited" sends). An older page module — "Update to 1.5.3", `{ cli }` — is refused here, before the job, the call and the one-shot admission; so is a claim of it for a CLI that is not
        // being updated to the latest (a page that read an older inventory). Either way the page is to be refreshed; nothing runs.
        if (toLatest ? acked !== true : acked !== undefined) { json(res, 409, { error: "This page is out of date for this action. Refresh the page and try again.", code: toLatest ? "latest_ack_required" : "latest_ack_mismatch" }); return; }
        // AGEND-152 (Prism R4 on #3539): this one route is Install and Update (the page sends the CLI's id and nothing else), so it is told apart by what the computer already has. A CLI the computer
        // already has, whose `runtime.update` is not "yes" (a CLI whose registry says it is not updated from here), is refused here — before the job, the call and the one-shot admission —
        // whatever the page showed. A computer whose inventory has not been read has nothing to refuse on, and is installed to as before.
        if (!runtimeFacts(cli, "update") && present) {
          json(res, 409, { error: `${runtimeFacts(cli, "provider")?.name ?? cli} is already installed on that computer and is not updated from here` }); return;
        }
        if (jobs.get(id)?.state === "installing") { json(res, 409, { error: "An install is already running on this computer", job: jobs.get(id) }); return; }
        // #3542's rule for an effect that outlives the request: the confirmed change's admission ends at the one effect, asked once more right here with nothing awaited between it and the
        // request to that computer (a stale execution throws: nothing is sent, and no job is left).
        settingsRequestExecution(req)!.complete(); spent = true;
        // Fixed fields only: the Runtime takes the CLI id and the asker's name, and decides everything else itself.
        const job: CliInstallJob = { cli, state: "installing", startedAt: Date.now() };
        // Taken in the same synchronous step as the check above, before any await: of two requests at once, only one gets here.
        const previous = jobs.get(id); jobs.set(id, job);
        const settled = hub.callAccount(id, toLatest ? "cli.update" : "cli.install", { cli, actor }, INSTALL_DEADLINE_MS).then(result => ({ result }), (error: unknown) => ({ error }));
        // A refusal that comes within EARLY_ANSWER_MS (offline, an older Runtime, the switch is off) is answered now; a run that is under way is followed through the job.
        let wait: NodeJS.Timeout | undefined;
        const early = await Promise.race([settled, new Promise<undefined>(resolve => { wait = setTimeout(() => resolve(undefined), EARLY_ANSWER_MS); })]);
        clearTimeout(wait);
        if (early && "error" in early) {
          // Nothing started (offline, an older Runtime, a switch that is off): this attempt leaves no job, and the earlier one (if any) is shown again.
          if (jobs.get(id) === job) { if (previous) jobs.set(id, previous); else jobs.delete(id); }
          throw early.error instanceof Error ? early.error : Error("The install could not start");
        }
        void settled.then(outcome => {
          job.finishedAt = Date.now();
          if ("error" in outcome) { job.state = "failed"; job.error = outcome.error instanceof Error ? outcome.error.message.slice(0, 400) : "The install failed"; return; }
          const version = outcome.result && typeof outcome.result === "object" ? (outcome.result as { version?: unknown }).version : undefined;
          job.state = "done"; if (typeof version === "string") job.version = version.slice(0, 64);
        });
        json(res, 202, { job });
      })().catch(error => { const ok = spent || !!actorNow(); json(res, ok ? 400 : 403, { error: ok ? error instanceof Error ? error.message : "Install request failed" : "Authorization expired" }); });
      return true;
    }
    json(res, 404, { error: "Unknown runtime operation" }); return true;
  }
  const route = /^\/ui\/runtimes\/machines\/([a-f0-9-]{36})(?:\/(approve|reject|revoke|rename|refresh|probe|inventory))?$/.exec(url.pathname);
  if (method === "GET" && route) {
    const found = hub.machine(route[1]), machine = found ? machineFor(found) : found;
    json(res, machine ? 200 : 404, machine ? route[2] === "inventory" ? { machineId: machine.id, inventory: machine.inventory ?? null, updatedAt: machine.inventoryUpdatedAt ?? null, status: machine.status } : { machine } : { error: "Runtime machine not found" }); return true;
  }
  if (method !== "POST" || url.pathname !== "/ui/runtimes/pairing" && !route) { json(res, 404, { error: "Unknown runtime operation" }); return true; }
  // #3327: a pairing code and an approval only from an administrator signed in on this dashboard (its session and CSRF:
  // the page's own buttons), never the bare header token — asked again after the body is read.
  const pairingStep = url.pathname === "/ui/runtimes/pairing" || route?.[2] === "approve";
  const allowed = (): boolean => nativeCliAuthorization(req, url, ctx) && (!pairingStep || runtimePairingAdmin(req, url, ctx));
  if (pairingStep && gatewayRequestContext(req) && accountIdentityVisible(req, url, ctx) && !allowed()) { json(res, 403, VERIFIED_ONLY); return true; }
  if (!allowed()) { json(res, 403, { error: "Pairing a computer needs an administrator signed in on this dashboard" }); return true; }
  void (async () => {
    const raw = await readBoundedWebBody(req, 4096);
    if (!allowed()) { json(res, 403, { error: "Authorization expired" }); return; }
    const body: unknown = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)) throw Error("Runtime operation needs an object");
    const input = body as Record<string, unknown>;
    if (url.pathname === "/ui/runtimes/pairing") {
      if (Object.keys(input).length) throw Error("Pairing takes no fields"); json(res, 201, hub.createPairing()); return;
    }
    if (!route) throw Error("Unknown runtime operation");
    const id = route[1], op = route[2];
    if (Object.keys(input).some(key => op === "rename" ? key !== "name" : op === "approve" ? key !== "fingerprint" : true)) throw Error("Unknown runtime operation field");
    if (op === "approve") { const machine = hub.approve(id, input.fingerprint); approvedOverLink(machine); json(res, 200, { machine: machineFor(machine) }); }
    else if (op === "revoke") json(res, 200, { machine: machineFor(hub.revoke(id)) });
    // The page's Reject: only a computer still waiting. One that was approved meanwhile (another tab) is not touched: 409, and the page says it was already handled.
    else if (op === "reject") {
      try { json(res, 200, { machine: machineFor(hub.reject(id)) }); }
      catch (error) { if (error instanceof RuntimeNotPendingError) json(res, 409, { error: error.message, code: "not-pending" }); else throw error; }
    }
    else if (op === "rename") json(res, 200, { machine: machineFor(hub.rename(id, input.name)) });
    else if (op === "refresh" || op === "probe") {
      const inventory = await hub.call(id, "probe", { force: true });
      if (!nativeCliAuthorization(req, url, ctx)) { json(res, 403, { error: "Authorization expired" }); return; }
      const seen = accountIdentityVisible(req, url, ctx), current = hub.machine(id);
      json(res, 200, { machine: current && !seen ? machineWithoutAccountIdentity(current) : current, inventory: seen ? inventory : probeWithoutAccountIdentity(inventory as WindowsCliProbe) });
    } else throw Error("Unknown runtime operation");
  })().catch(error => json(res, nativeCliAuthorization(req, url, ctx) ? 400 : 403, { error: nativeCliAuthorization(req, url, ctx) ? error instanceof Error ? error.message : "Runtime operation failed" : "Authorization expired" }));
  return true;
}
