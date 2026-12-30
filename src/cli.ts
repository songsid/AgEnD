#!/usr/bin/env node
// #2481: first — counts a `fleet start` attempt before anything below can fail (start-failure.ts).
import "./start-attempt.js";
import "./node-warnings.js";
import { installFleetProcessHandlers, startFleetOrExit } from "./fleet-process-handlers.js";
import { applyNetworkReliabilityDefaults } from "./network-family.js";

// Preserve Node's dual-stack Happy Eyeballs behavior, but avoid its 250ms
// premature-connect failure on WSL/VPN/high-load hosts (#658).
applyNetworkReliabilityDefaults();

// ── Runtime version guard ───────────────────────────────────────────────────
// better-sqlite3 v13 requires Node-API 10 (>=22.14.0 / >=23.6.0 / >=24).
// This MUST run at bootstrap so that even `agend --version` exits 1 on an
// incompatible runtime. The old updater checks `agend --version` before
// restarting; a non-zero exit makes it call failUpdate() and abort — the fleet
// never restarts into a binary that would crash at the first native DB open.
import { checkNodeVersion } from "./node-version-guard.js";
checkNodeVersion();

import { Command, Option } from "commander";
import { registerBuildInfoCommand } from "./build-provenance-cli.js";
import { launchdServiceDomain } from "./launchd-service-domain.js";
import { registerBugReportCommand } from "./bug-report-cli.js";
import { registerAgentSecretCommand } from "./agent-secret-cli.js";
import { basename, join, dirname, parse } from "node:path";
import { SchedulerDb } from "./scheduler/db.js";
import { Cron } from "croner";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  unlinkSync,
  mkdirSync,
  chmodSync,
  readdirSync,
  rmSync,
  statSync,
  realpathSync,
  openSync,
  writeSync,
  closeSync,
} from "node:fs";
import { homedir, totalmem, freemem, userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { acquireHomeUpdateLock, admitFleetStart, holdsHomeUpdateLock, installPrefixOf } from "./home-update-lock.js";
import { admitServiceCommand } from "./service-lock.js";
import { claimHandoff, fleetStartGate, readCurrent } from "./update-journal.js";
import { unresolvedAttemptRefusal } from "./update-phase.js";
import { holdHomeForStep, writeUnderHomeLock } from "./update-home-hold.js";
import { takeSharedLease } from "./state-lease.js";
import { ensureAgendHome } from "./agend-home.js";
import { spawnSync, execSync, execFileSync } from "node:child_process";
import { spawn } from "./child-process.js";
import { getAgendHome, isDefaultAgendHome, realDefaultAgendHome } from "./paths.js";
import { tmuxArgs as tmuxArgsFor, tmuxBinary as tmuxBin, tmuxEnvOption as tmuxEnvOpt } from "./tmux-binary.js";
import { hasPausedMarker } from "./pause-marker.js";
import { COMPLETION_SHELLS, completionScript, type CompletionShell } from "./completion.js";
import {
  getUpdateSelector,
  isExactVersion,
  isUnrequestedDowngrade,
  downgradeRefusal,
  lookupTargetVersion,
  reportUpdateRestart,
  shouldSkipUpdate,
  runningFleetPredatesInstall,
  fleetProvenStopped,
  readFleetPidEvidence,
  pidAlive,
  processStartMs,
} from "./update-check.js";
import { clearOwnUpdateMarker, clearUpdateMarker, markUpdateInProgress, setRecordOutcome, readUpdateProgress, setUpdateProgressStage, type UpdateReceipt } from "./update-marker.js";
import { describeSignalSource, forceAllowed, gateFleetControl, recordInstanceControl, withOrigin } from "./fleet-control-audit.js";
import { takeUpdateLaunch } from "./update-selection-preflight.js";
import { dropUpdateNpmBounds, npmAllowScripts, npmGlobalPrefix, withoutUpdateNpmBounds } from "./update-npm-env.js";
import { notifyFleetReload, reloadFleetByPid, stopFleetByPid, stopServiceFleetByPid } from "./fleet-pid-signal.js";
import { FLEET_STOP_TIMEOUT_MS, stopDetachedOwner, systemdStopTimeoutMs, detachedProcessStart, detachedProcessExited, type DetachedOwnerState } from "./fleet-stop-budget.js";
import { fleetServiceOwner } from "./fleet-service-owner.js";
import { retargetInstallLock } from "./install-lock.js";
import { acquireFleetLock, isFleetStartCommandLine, readFleetLockRecord, readProcessCommandLine, releaseProcessFleetLock, setProcessFleetLock } from "./fleet-lock.js";
import { limitFleetCoreDumps } from "./coredump-filter.js";
import { loadYamlKeepingIds } from "./yaml-id-safe.js";
import { SYSTEMD_RESTART_TIMEOUT_MS, getServicePath, getSystemServicePath, serviceDefinitionHome } from "./service-installer.js";
import { withFsPlanLock } from "./service-plan.js";
import {
  selectSystemdRestartTarget,
  SYSTEMD_RESTART_INDETERMINATE_EXIT_CODE,
} from "./service-restart-selection.js";
import { getTmuxSession, loadRawFleetConfig } from "./config.js";
import { detectLocale, setLocale, getLocale, readBackLine, t, tForLocale } from "./locale.js";
import { settingsOutcomeText, settingsSourceLabel } from "./settings-confirmation.js";
import { DeliveryOutbox, deliveryStatusSelector, type DeliveryStatusSelector } from "./delivery-outbox.js";
import { DeliveryStatusArgs } from "./outbound-schemas.js";
import type { CpuProfile } from "./cpu-profile.js";
import { requestCpuProfile } from "./profile-control.js";
import { confirmInspectedSettingsChange, requestSettingsConfirmation, type SettingsInspection } from "./settings-control.js";
import { canonicalCliEntry, selfCommand } from "./cli-entry.js";
import { DIRECT_FLEET_START_ENV, redirectsToService, serviceRunsHome, startedByServiceManager } from "./service-owner.js";
import { handOff, shouldHandOff } from "./launchd-handoff.js";

// S-252 (Prism #4854 r2): the key a fleet hands the `agend update` it launched, and its mark on an unclaimed chat /update's,
// taken out of this process's environment before any command or hook runs — so no npm or other subprocess, on any path,
// inherits them. Only update's selection reads them (the key: the fleet's /update/preflight header).
const UPDATE_LAUNCH = takeUpdateLaunch();

/** This fleet's tmux socket (and, with the bundled tmux, its config) in front of `args` (tmux-binary.ts). */
const tmuxArgs = (args: string[]): string[] => tmuxArgsFor(args);

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DATA_DIR = getAgendHome();

/** Real-filesystem, real-process deps for the launchd plan (service-plan.ts) and its activation. */
function planDeps() {
  return {
    run: (command: string, args: string[]) => {
      const r = spawnSync(command, args, { encoding: "utf-8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
      return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    },
    readFile: (path: string) => { try { return readFileSync(path, "utf-8"); } catch { return null; } },
    writeFile: (path: string, content: string) => writeFileSync(path, content),
    removeFile: (path: string) => { try { unlinkSync(path); } catch { /* absent */ } },
    withPlanLock: (fn: () => void) => withFsPlanLock(DATA_DIR, fn),
    realpath: (path: string) => { try { return realpathSync(path); } catch { return null; } },
    isExecutable: (path: string) => { try { return statSync(path).isFile() && (statSync(path).mode & 0o111) !== 0; } catch { return false; } },
    now: () => new Date(),
  };
}
/**
 * #1871: hand this command to a detached copy that outlives the fleet's stop (see launchd-handoff.ts). True when it
 * did; false to carry on here (not an agent session, or the copy could not be started — said so).
 */
async function handOffLaunchdActivation(action: string): Promise<boolean> {
  if (!shouldHandOff(process.env)) return false;
  const handed = await handOff({ agendHome: DATA_DIR, self: selfCommand(process.argv.slice(2)), env: process.env, action }, {
    open: path => openSync(path, "a", 0o600),
    write: (fd, text) => writeSync(fd, text),
    close: fd => closeSync(fd),
    spawn: (command, args, options) => spawn(command, args, options),
    now: () => new Date(),
  });
  if (handed.ok) {
    console.log(`  ↪ This session belongs to the fleet that launchd is about to stop, so \`agend ${action}\` goes on in the background.`);
    console.log(`  Its output: ${handed.log}`);
    return true;
  }
  console.log(`  ⚠ Could not continue in the background (${handed.reason}); going on in this session.`);
  return false;
}
const FLEET_CONFIG_PATH = join(DATA_DIR, "fleet.yaml");

// CLI commands run outside FleetManager, in the fleet's language as the fleet decides it (#2390 follow-up): an explicit
// defaults.locale, else the host's zone (UTC+8 → zh-TW), else English. A line another program reads (the updater, the
// Windows installer and shortcuts, the rehearsal scripts) is never a locale string: tests/cli-machine-lines-2390 pins them.
let configForLocale: { defaults?: { locale?: string } } | undefined;
try { configForLocale = loadRawFleetConfig(FLEET_CONFIG_PATH); } catch { /* malformed or missing config: the zone decides */ }
setLocale(detectLocale(configForLocale));

const program = new Command();

program.command("connect")
  .description("Connect a local personal app to your Fleet over stdio MCP (chat and reads only)")
  .option("--home <directory>", "AgEnD data directory", DATA_DIR)
  .action(async (options: { home: string }) => {
    const [{ serveOwnerApp }, { requestOwnerApp }] = await Promise.all([import("./connect/stdio.js"), import("./connect/control.js")]);
    await serveOwnerApp((operation, input) => requestOwnerApp(options.home, operation, input));
  });

// These read-only entry points need an existing fleet. Check once before any
// token lookup, YAML read or status probe; setup/help/version remain available.
program.hook("preAction", (_hooked, action) => {
  const readOnly = action.parent === program && ["ls", "status", "web"].includes(action.name());
  const legacyStatus = action.name() === "status" && action.parent?.name() === "fleet";
  if (!readOnly && !legacyStatus) return;
  try { statSync(FLEET_CONFIG_PATH); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    console.error(t("cli.setup_required"));
    process.exit(1);
  }
});

/**
 * #2481: an installed version whose fleet keeps failing to start is said on every command, with what to run to go back.
 * Not for the fleet process itself (its own `fleet start`/`stop`, whose output is the service's log), completion, or
 * machine output (--json); free once the installed version has started here (start-failure.ts).
 */
const NO_START_BANNER = new Set(["fleet", "completion", "web-token", "health"]);
program.hook("preAction", async (_hooked, action) => {
  let top = action;
  while (top.parent && top.parent !== program) top = top.parent;
  if (top.name() === "update" && top.opts().forcedCheck !== undefined) return;
  if (NO_START_BANNER.has(top.name()) || (action.opts() as { json?: unknown }).json) return;
  try {
    const { checkStartFailure } = await import("./start-failure.js");
    const failure = checkStartFailure(DATA_DIR);
    if (!failure.failing) return;
    const { startFailureLines } = await import("./start-failure-notice.js");
    console.error(["", ...startFailureLines(failure, DATA_DIR), ""].join("\n"));
  } catch { /* the banner never stands in a command's way */ }
});

/**
 * Prism #5177: an open, closing or unresolved update attempt, read now (null: none stands in the way). One text with
 * selection's (unresolvedAttemptRefusal); a journal that can't be read refuses.
 */
function unresolvedAttemptSync(): string | null {
  let journal: ReturnType<typeof readCurrent> | null = null;
  try { journal = readCurrent(DATA_DIR); } catch { /* unreadable: refused below */ }
  return unresolvedAttemptRefusal(journal === null ? { journal: "unknown" } : {
    journal: journal.state, ...(journal.state === "open" || journal.state === "manual" ? { attempt: { id: journal.attempt.id, stage: journal.attempt.stage } } : {}) });
}

/**
 * Prism #5177: `agend update` refused before it wrote a marker of its own. The record its launch handed it (a web or chat
 * /update's receipt) says so; any other updater's in-progress record is left exactly as it is.
 */
function refuseUpdate(why: string): void {
  console.error(`\n  ✗ ${t("update.terminal.notUpdatedWhy", why)}\n`);
  failUpdateRecord(`Not updated: ${why}`);
  process.exitCode = 1;
}

/**
 * Prism #5177 / leader: `agend update` writes its update record (markUpdateInProgress) only once it holds the home update
 * lock — no other updater can be mid-update on this home then. Until it does, a failure lands only on the record its launch
 * handed it (the fleet's receipt); another updater's in-progress record is never written.
 */
let ownRecordStartedAt: number | null = null;
function markOwnUpdate(opts: { writerBound?: true } = {}): void {
  const startedAt = sharedWrite("this update's start", () => markUpdateInProgress(DATA_DIR, Date.now(), process.pid, opts));
  if (startedAt !== false) ownRecordStartedAt = startedAt;
}
/**
 * Prism #5177 (round 3): every outcome is scoped to one record by its startedAt AND its writer — a takeover keeps the
 * startedAt but not the pid, so another updater's record never matches.
 * - Owned (this updater wrote its record): that record, while its writer is still this process.
 * - Not yet owned: the record the launch handed it (its receipt), while its writer is still the fleet that launched it
 *   (fleet.lock's pid) or this process.
 */
function updateRecordOutcome(stage: "failed" | "complete", details: { error?: string; version?: string; warning?: string; cleanupCommand?: string }): boolean {
  if (ownRecordStartedAt !== null) return setRecordOutcome(DATA_DIR, ownRecordStartedAt, [process.pid], stage, details);
  if (UPDATE_LAUNCH.receipt === undefined) return false;
  const launcher = readFleetLockRecord(DATA_DIR)?.pid;
  return setRecordOutcome(DATA_DIR, UPDATE_LAUNCH.receipt, launcher ? [launcher, process.pid] : [process.pid], stage, details);
}
function failUpdateRecord(error: string): void {
  if (updateRecordOutcome("failed", { error })) return;
  // This updater's own record with no progress to carry the failure (a typed update): removed, only while it is still its own.
  const own = ownRecordStartedAt;
  if (own !== null) sharedWrite("removing its record", () => clearOwnUpdateMarker(DATA_DIR, own));
}

/**
 * Prism #5177 (round 3, leader): `agend update` holds the home update lock — the lock every attempt opens under, and
 * S-230's activation takes — from its start until it exits, so every write to the shared update record happens under it
 * (sharedWrite refuses any other) and every gate is read under it, never on a snapshot. `installPrefix` names the install
 * whose fleet the update restarts (admitFleetStart admits only the holder's own prefix; none, a checkout: its fleet start
 * is admitted with a note). A step for another prefix swaps the lock (takeHome again), reading the journal again.
 */
let heldHome: { installPrefix: string | null; release(): void; token: string; path: string } | null = null;
let homeExitHooked = false;
function releaseHome(): void { const held = heldHome; heldHome = null; held?.release(); }
function homeLockDeps() {
  const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null; exists(pid: number): boolean };
  return { pid: process.pid, processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId, exists: admission.exists,
    newToken: () => randomBytes(16).toString("hex"), now: () => new Date(), log: (message: string) => console.log(message) };
}
/**
 * Take the home lock and read the journal under it. Already held (round 5, the lock model): kept — for another install
 * prefix its record is retargeted in place (the same token, never released, so ownership never lapses) — and the journal
 * is read again. Held no longer (another holder, stale): refused. Null: held. A string: refused.
 */
function takeHome(spec: string, installPrefix: string | null): string | null {
  if (heldHome) {
    if (!holdsHomeUpdateLock(DATA_DIR, process.pid, homeLockDeps())) return "this update no longer holds the home update lock";
    if (heldHome.installPrefix !== installPrefix) {
      const why = retargetHome(installPrefix);
      if (why) return why;
    }
    return unresolvedAttemptSync();
  }
  try { ensureAgendHome(DATA_DIR); } catch (err) { return `the AgEnD home ${DATA_DIR} could not be made (${(err as Error).message})`; }
  let lock: { release(): void; token: string; path: string } | null = null;
  const why = holdHomeForStep({
    acquire: () => { const l = acquireHomeUpdateLock(DATA_DIR, { spec, ...(installPrefix ? { installPrefix } : {}) }, homeLockDeps()); if (l.ok) lock = l; return l; },
    unresolved: unresolvedAttemptSync,
    onExit: () => { /* releaseHome, registered once below */ },
  });
  if (why) return why;
  if (!lock) return "the home update lock could not be taken";
  const taken = lock as { release(): void; token: string; path: string };
  heldHome = { installPrefix, release: taken.release, token: taken.token, path: taken.path };
  if (!homeExitHooked) { homeExitHooked = true; process.once("exit", releaseHome); }
  return null;
}
/** The held lock names another install prefix — rewritten in place, never released (retargetInstallLock). Null: done. */
function retargetHome(installPrefix: string | null): string | null {
  if (!heldHome) return "this update doesn't hold the home update lock";
  const next = retargetInstallLock({ path: heldHome.path, token: heldHome.token }, installPrefix ?? undefined, homeLockDeps());
  if (!next.ok) return next.reason;
  heldHome = { installPrefix, release: next.release, token: next.token, path: next.path };
  return null;
}
/**
 * The only way this command writes the shared update record (markOwnUpdate, progress stages, the S-312 wait marks, the
 * cleanup outcome, Go back's claim): checked against the lock file itself right before the write. Not held: not written,
 * and said on the console. A launch's receipt-scoped outcome (setRecordOutcome) is that launch's own file, not shared.
 */
function sharedWrite<T>(what: string, write: () => T): T | false {
  return writeUnderHomeLock(() => holdsHomeUpdateLock(DATA_DIR, process.pid, homeLockDeps()), what, write, line => console.log(line));
}

/**
 * M-3770 (#4480 §4.2): before claiming fleet.lock, take the home update lock: another install's update in progress on
 * this home keeps this fleet from starting (its own update's restart goes through). Sync, like the claim it guards.
 */
function admitAgainstHomeUpdate(): { ok: true; release(): void } | { ok: false } {
  try {
    ensureAgendHome(DATA_DIR);                                     // as acquireFleetLock does next: the lock lives in it
    const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null };
    const ownPrefix = installPrefixOf(fileURLToPath(new URL("..", import.meta.url)));
    const admitted = admitFleetStart(DATA_DIR, ownPrefix, {
      pid: process.pid, processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId,
      newToken: () => randomBytes(16).toString("hex"), now: () => new Date(), log: message => console.log(message),
    });
    if (!admitted.ok) { console.error(admitted.reason); process.exitCode = 1; return { ok: false }; }
    if (admitted.note) console.log(`  Home update lock: ${admitted.note}.`);
    return { ok: true, release: admitted.release };
  } catch (err) {
    // The lock's own failure never keeps a fleet down: fleet.lock still keeps one fleet per home.
    console.log(`  Home update lock not checked (${(err as Error).message}).`);
    return { ok: true, release: () => {} };
  }
}

/**
 * M-3770 (design update-transaction §3.4): a service command takes the service lock for its run, and is refused at once
 * while a live update holds it (admitted only with the updater's token). Released when this process exits.
 */
function guardServiceCommand(command: string): boolean {
  try {
    const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null };
    const admitted = admitServiceCommand(DATA_DIR, command, {
      pid: process.pid, processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId,
      newToken: () => randomBytes(16).toString("hex"), now: () => new Date(), log: message => console.log(message),
    });
    if (!admitted.ok) { console.error(admitted.reason); process.exitCode = 1; return false; }
    process.once("exit", () => admitted.release());
    return true;
  } catch (err) {
    console.error(`\`agend ${command}\` is refused: the service lock could not be checked (${(err as Error).message}).`);
    process.exitCode = 1;
    return false;
  }
}

/**
 * M-3770 (design update-transaction §4.2 step 3): a state-writing command holds the state lease for its whole run, and
 * is refused while an update is in progress. Released when this process exits.
 */
function holdStateLease(command: string): void {
  const taken = takeSharedLease(DATA_DIR, command);
  if (!taken.ok) { console.error(taken.reason); process.exit(1); }
  process.once("exit", () => taken.lease.release());
}

/** The CLI's only way to open scheduler.db (it migrates on open, so even a read writes): under the state lease. */
function openCliSchedulerDb(): SchedulerDb {
  holdStateLease("schedule");
  return new SchedulerDb(join(DATA_DIR, "scheduler.db"));
}

/**
 * S-312: before any lock or attempt, wait (nothing held) for the running fleet to be idle — up to `updates.maxIdleWait`.
 * M-5314: only an idle or automatic update comes here (the fleet marks those, UPDATE_LAUNCH.waitIdle); a person's own start
 * goes through startManualUpdate below. No fleet, or no answer: the update goes on as before ("go-on").
 * While it waits, the update's record is marked waiting (Fable #4949 F2): still an update for admission, not yet one for
 * crash alerts or a full restart, and its 15-minute life starts when the wait ends. `create`: with no record (a typed
 * update), this updater writes its own. "superseded": a restart or another update replaced that record — stop.
 */
async function waitForIdleFleetBeforeUpdate(create: boolean): Promise<"go-on" | "timeout" | "superseded"> {
  const [{ loadFleetConfig }, { resolveUpdates }, { readFleetLockRecord }, w, m] = await Promise.all([
    import("./config.js"), import("./update-settings.js"), import("./fleet-lock.js"), import("./update-idle-wait.js"), import("./update-marker.js")]);
  const fleet = runningFleetAsk(readFleetLockRecord, loadFleetConfig);
  if (!fleet) return "go-on";
  const { port, token } = fleet;
  const maxMs = resolveUpdates(fleet.updates).maxIdleWait * 3_600_000;
  let marked = false;
  const r = await w.waitForIdleFleet({
    ask: () => w.askFleetIdle(port, token), sleep: ms => new Promise(res => setTimeout(res, ms)), now: () => performance.now(),
    log: line => console.log(line), maxMs,
    onWait: () => { marked = sharedWrite("the idle wait", () => m.markUpdateWaiting(DATA_DIR, { now: Date.now(), pid: process.pid, untilMs: maxMs + 60_000, create })) === true; },
    stillMine: () => !marked || m.holdsUpdateWait(DATA_DIR, process.pid),
  });
  if (r === "superseded") return r;
  if (marked) sharedWrite("the idle wait's end", () => m.endUpdateWait(DATA_DIR, process.pid, r === "timeout" ? "timeout" : "go-on"));
  return r === "timeout" ? "timeout" : "go-on";
}

/** The running fleet's port, its token and its update settings, to ask it something; null with no fleet on this home. */
function runningFleetAsk(readLock: typeof import("./fleet-lock.js").readFleetLockRecord, loadConfig: typeof import("./config.js").loadFleetConfig,
): { port: number; token: string; updates: import("./update-settings.js").UpdatesSettings | undefined } | null {
  if (readLock(DATA_DIR)?.role !== "fleet") return null;
  let port = 19280, updates: import("./update-settings.js").UpdatesSettings | undefined, token = "";
  try { const fleet = loadConfig(FLEET_CONFIG_PATH); port = fleet.health_port ?? 19280; updates = fleet.updates; } catch { /* the defaults */ }
  try { token = readFileSync(join(DATA_DIR, "web.token"), "utf-8").trim(); } catch { /* no answer without it */ }
  return { port, token, updates };
}

/**
 * M-5314: a manual update's or Go back's start through the transaction, before any lock or attempt. It never waits for an
 * agent to finish, and gives a hand-off, a starting fleet or a topic check two minutes. `sayInterrupted` says how many
 * working agents it interrupts: for just before the fleet is asked to stop them, so a refused update never says it.
 */
async function startManualUpdate(create: boolean): Promise<import("./update-idle-wait.js").ManualStart & { sayInterrupted?(): void }> {
  const [{ loadFleetConfig }, { readFleetLockRecord }, w, m] = await Promise.all([
    import("./config.js"), import("./fleet-lock.js"), import("./update-idle-wait.js"), import("./update-marker.js")]);
  const fleet = runningFleetAsk(readFleetLockRecord, loadFleetConfig);
  if (!fleet) return { result: "go-on", working: 0 };
  const maxMs = w.MANUAL_START_WAIT_MS;
  let marked = false;
  const r = await w.waitForManualStart({
    ask: () => w.askManualStart(fleet.port, fleet.token), sleep: ms => new Promise(res => setTimeout(res, ms)), now: () => performance.now(),
    log: line => console.log(line), maxMs,
    onWait: () => { marked = sharedWrite("the short wait", () => m.markUpdateWaiting(DATA_DIR, { now: Date.now(), pid: process.pid, untilMs: maxMs + 60_000, create })) === true; },
    stillMine: () => !marked || m.holdsUpdateWait(DATA_DIR, process.pid),
  });
  if (r.result === "superseded") return r;
  if (marked) sharedWrite("the short wait's end", () => m.endUpdateWait(DATA_DIR, process.pid, r.result === "not-ready" ? "timeout" : "go-on"));
  if (r.result !== "go-on") return r;
  return { ...r, sayInterrupted: () => { const line = w.interruptedLine(r.working); if (line) console.log(line); } };
}

/** M-5314: today's updater never waited; it says how many working agents it interrupts, when the running fleet can tell. */
async function sayInterruptedAgents(): Promise<number> {
  const [{ loadFleetConfig }, { readFleetLockRecord }, w] = await Promise.all([import("./config.js"), import("./fleet-lock.js"), import("./update-idle-wait.js")]);
  const fleet = runningFleetAsk(readFleetLockRecord, loadFleetConfig);
  const working = fleet ? (await w.askManualStart(fleet.port, fleet.token, fetch, 5_000))?.working ?? 0 : 0;
  const line = w.interruptedLine(working);
  if (line) console.log(line);
  return working;
}

const NOT_UPDATED = { starting: "update.terminal.notUpdatedStarting", reconcile: "update.terminal.notUpdatedTopics" } as const;
const NOT_BACK = { starting: "update.terminal.notBackStarting", reconcile: "update.terminal.notBackTopics" } as const;

/**
 * M-3770 2.5: the service a Phase 2 update drives — a systemd unit (the user's, else the system's) as the transaction
 * records it, a launchd job (kind only: launchd keeps Phase 1 until S-260), or none (a detached fleet).
 */
async function transactionServiceOf(): Promise<{ kind: "systemd" | "launchd" | null; system: boolean; owned: import("./install-ownership.js").OwnedService | null }> {
  const { getServicePath, getSystemServicePath, detectPlatform } = await import("./service-installer.js");
  const user = getServicePath(), path = user ?? getSystemServicePath();
  if (!path) return { kind: null, system: false, owned: null };
  if (detectPlatform() === "macos") return { kind: "launchd", system: false, owned: null };
  // The user unit when both exist; the Phase 2 driver then proves it is the one running the fleet (its MainPID).
  return { kind: "systemd", system: !user, owned: { kind: "systemd", unit: basename(path), fragmentPath: path, scope: user ? "user" : "system" } };
}

/** Go back refused before it began: why, in the person's language where the reason has one. */
function refuseGoBack(why: string): void {
  console.error(`  ✗ ${t("update.terminal.notBack", why)}`);
  process.exitCode = 1;
}

/**
 * S-327: `agend update --go-back <attempt>` — Go back through the update transaction (update-phase2.ts runGoBackUpdate),
 * the web's Go back launches it detached. The same host wiring as Phase 2's updater, S-230's real guard, and the update
 * marker (its receipt kept: a web Go back's progress is the web update's), tagged as the transaction's own (S-252).
 */
async function goBackFromCli(committedId: string): Promise<void> {
  if (!/^\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(committedId)) { refuseGoBack(t("update.terminal.why.id")); return; }
  // Prism #4896 P2-1: a web Go back names what the person confirmed would be moved aside; unreadable, nothing runs.
  // A launch bound to the fleet's receipt is the web's: it must carry the list (Prism #4896 r2); `agend update --go-back` typed
  // by a person (no receipt) has none and keeps the CLI's path.
  if (UPDATE_LAUNCH.setAside === "invalid" || (UPDATE_LAUNCH.receipt !== undefined && UPDATE_LAUNCH.setAside === undefined)) { refuseGoBack(t("update.terminal.why.confirmed")); return; }
  const service = await transactionServiceOf();
  if (service.kind === "launchd") { refuseGoBack(t("update.terminal.why.macBack")); return; }
  const { spawnSync } = await import("node:child_process");
  const [{ runGoBackUpdate, goBackWords, claimGoBackProgress }, { realGoBackGuard }, { realHostEnv }, { realHands }, { randomBytes }, { createRequire }] = await Promise.all([
    import("./update-phase2.js"), import("./update-goback-guard.js"), import("./update-host.js"), import("./update-recovery/recover.js"), import("node:crypto"), import("node:module")]);
  const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null; exists(pid: number): boolean };
  const processStart = admission.processStart(process.pid);
  if (!processStart) { refuseGoBack(t("update.terminal.why.start")); return; }
  const ticks = admission.startTicks(process.pid), boot = admission.bootId();
  const self = { pid: process.pid, start: { processStart, ...(ticks !== null && boot !== null ? { startTicks: ticks, bootId: boot } : {}) } };
  const liveness = { processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId, exists: admission.exists };
  const hands = realHands(DATA_DIR), outside = await outsideHand(self, liveness);
  // Prism #4876: an update is marked running only under the locks, once everything is proven, and only where no one
  // else's record is touched (claimGoBackProgress). No stage is written after it: a web launch's record is the fleet's
  // (S-327 PR B: recognised by the receipt the fleet named at spawn, never written here).
  const { readFleetLockRecord } = await import("./fleet-lock.js");
  const fleetPid = readFleetLockRecord(DATA_DIR)?.pid ?? null;
  const launch = UPDATE_LAUNCH.receipt !== undefined && fleetPid !== null ? { receipt: UPDATE_LAUNCH.receipt, fleetPid } : undefined;
  const confirmed = Array.isArray(UPDATE_LAUNCH.setAside) ? { confirmedSetAside: UPDATE_LAUNCH.setAside } : {};
  // Prism #5177 (round 3): the home update lock first, held until this command exits, the journal read under it — so the
  // wait's mark below and Go back's claim are written under it (sharedWrite).
  const homeRefused = takeHome("go back", installPrefixOf(fileURLToPath(new URL("..", import.meta.url))));
  if (homeRefused) { refuseGoBack(homeRefused); return; }
  // A web Go back's record is the fleet's: it is marked waiting, never given a stage here (the fleet writes those).
  // M-5314: a Go back is always a person's own start: it never waits for working agents.
  const started = await startManualUpdate(false);
  if (started.result !== "go-on") {
    console.error(started.result === "not-ready" ? `  ✗ ${t(NOT_BACK[started.why])}` : `  ✗ ${t("update.terminal.backReplaced")}`);
    process.exitCode = 1; return;
  }
  const r = runGoBackUpdate({ home: DATA_DIR, committedId, service: service.owned, cliEntry: canonicalCliEntry(), ...confirmed, ...(launch ? { webReceipt: launch.receipt } : {}) }, {
    host: realHostEnv(), liveness, self, hex8: () => randomBytes(4).toString("hex"), date: () => new Date(),
    lockDeps: { ...liveness, pid: process.pid, newToken: () => randomBytes(16).toString("hex"), now: () => new Date(), log: (message: string) => console.log(message) },
    installEnv: { run: (command, args, o) => { const x = spawnSync(command, args, { stdio: "inherit", env: o.env, cwd: o.cwd }); return { status: x.status, signal: x.signal }; } },
    proveWritersGone: () => hands.proveWritersGone({ updater: { pid: self.pid, start: self.start }, runner: null, helpers: [] }), outsidePrograms: outside,
    beforeHold: () => started.sayInterrupted?.(),
    waitHandedBack: done => hands.waitHandedBack(done),
    log: line => console.log(line),
    guard: realGoBackGuard,
    claimProgress: () => { const claimed = sharedWrite("Go back's claim", () => claimGoBackProgress(DATA_DIR, Date.now(), process.pid, launch)); return claimed === false ? "this Go back doesn't hold the home update lock" : claimed; },
    ...(heldHome ? { heldHome: { installPrefix: heldHome.installPrefix, retarget: (prefix: string) => retargetHome(prefix) } } : {}),
  });
  const words = goBackWords(r);
  for (const line of words.lines) (words.exitCode ? console.error : console.log)(line);
  process.exitCode = words.exitCode;
}

/** M-5321: what else uses this home, outside the fleet's own service, seen by this updater (src/update-outside.ts). */
async function outsideHand(self: import("./update-writers.js").Identity, liveness: import("./update-journal.js").LivenessDeps) {
  const [{ outsidePrograms, readCgroup, readSession }, { realHostEnv }, { procWritersDeps }, { sameStart }] = await Promise.all([
    import("./update-outside.js"), import("./update-host.js"), import("./update-writers.js"), import("./update-recovery/recover.js")]);
  const { sleep, now } = realHostEnv(), writers = procWritersDeps(sameStart(liveness), pid => liveness.processStart(pid));
  return (unit: string, fleetPid: number) => outsidePrograms(DATA_DIR, unit, fleetPid, { updater: self, runner: null, helpers: [] }, { writers, cgroupOf: readCgroup, sessionOf: readSession, bootId: () => liveness.bootId?.() ?? null, sleep, now });
}

/** M-3770 part 6 (design update-wiring-m3770.md §15): `agend update --resolve [--clear <value>]` and `--recover`. */
async function resolveOrRecover(opts: { resolve?: boolean; clear?: string; recover?: boolean }): Promise<void> {
  if ((opts.clear !== undefined && !opts.resolve) || (opts.recover && opts.resolve)) {
    console.error("  Use `agend update --resolve`, `agend update --resolve --clear <attempt-or-path>`, or `agend update --recover`.");
    process.exitCode = 1;
    return;
  }
  const { spawnSync } = await import("node:child_process");
  const [resolve, { randomBytes }, { createRequire }, { plistProgramArguments }, { realHostEnv }, { serviceManager }] = await Promise.all([
    import("./update-resolve.js"), import("node:crypto"), import("node:module"), import("./plist-args.js"), import("./update-host.js"), import("./update-recovery/service-manager.js")]);
  const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null; exists(pid: number): boolean };
  const liveness = { processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId, exists: admission.exists };
  const host = realHostEnv();
  const uid = host.uid();
  const d = {
    liveness, uid, plistArgs: plistProgramArguments,
    lockDeps: { ...liveness, pid: process.pid, newToken: () => randomBytes(16).toString("hex"), now: () => new Date(), log: (message: string) => console.log(message) },
    reload: (service: import("./install-ownership.js").OwnedService) => serviceManager(service, { run: (c, a) => host.run(c, a), uid, sleep: host.sleep, now: host.now }).reload(),
    // This user's bus at its own runtime directory, named explicitly (never the caller's environment): reachable or not.
    userBus: () => {
      const env = { PATH: "/usr/local/bin:/usr/bin:/bin", XDG_RUNTIME_DIR: `/run/user/${uid}` };
      const r = spawnSync("busctl", ["--user", "status"], { encoding: "utf-8", timeout: 10_000, env, stdio: ["ignore", "ignore", "pipe"] });
      return r.status === 0 ? { ok: true as const, env } : { ok: false as const, reason: (r.stderr || `busctl exited ${r.status ?? r.signal}`).trim().split("\n")[0]! };
    },
  };
  const say = (said: { lines: string[]; exitCode: number }) => { for (const line of said.lines) (said.exitCode ? console.error : console.log)(line); process.exitCode = said.exitCode; };
  if (opts.resolve) { say(opts.clear !== undefined ? resolve.resolveClear(DATA_DIR, opts.clear, d) : resolve.resolveReport(DATA_DIR, d)); return; }
  const plan = resolve.recoverAttempt(DATA_DIR, d);
  if (plan.kind === "said") { say(plan.said); return; }
  // The runner beside the service (systemd-run --wait --pipe): its output here, its exit status ours; never a child
  // fleet of this terminal, and only the environment named for it.
  const ran = spawnSync(plan.command, plan.args, { stdio: "inherit", ...(plan.env ? { env: plan.env } : {}) });
  process.exitCode = ran.status ?? 1;
}

/** M-3770 part 4: the interrupted commit `fleetStartGate` admitted this start to finish (handed to the FleetManager). */
let commitResumeAtStart: string | null = null;

function claimFleetSingleton(): boolean {
  const home = admitAgainstHomeUpdate();
  if (!home.ok) return false;
  try {
    // M-3770 §4.3, §7: the journal first — an open, unknown or manual attempt refuses every start but the attempt's own
    // (its planned nonce, AGEND_UPDATE_HANDOFF, while its updater lives). That start then takes the fence over by the
    // journal's single-use claim.
    const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null };
    const liveness = { processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId };
    const gate = fleetStartGate(DATA_DIR, process.env.AGEND_UPDATE_HANDOFF ?? null, liveness);
    if (!gate.ok) throw new Error(gate.reason);
    // §7 (rev 13; Fable #4533): an interrupted commit is this start's to finish with the fleet's own commit hands
    // (M-3770 part 4): the fleet starts held, as its trial did, and its control pass drives resumeCommitting(...) — never
    // a plain start that leaves the attempt committing for good.
    if (gate.resumeCommitting) commitResumeAtStart = gate.resumeCommitting;
    setProcessFleetLock(acquireFleetLock(DATA_DIR, {
      claimHandoff: (attemptId, nonce, pid) => {
        const processStart = admission.processStart(pid);
        if (!processStart) return false;
        const ticks = admission.startTicks(pid), boot = admission.bootId();
        const start = { processStart, ...(ticks !== null && boot !== null ? { startTicks: ticks, bootId: boot } : {}) };
        return claimHandoff(DATA_DIR, attemptId, nonce, { pid, start }, liveness);
      },
    }));
    home.release();
    process.once("exit", () => { releaseProcessFleetLock(); });
    // Before anything is spawned, so a tmux server the fleet starts inherits it
    // (each CLI launch also sets it in its pane: coredumpFilterLaunchPrefix).
    limitFleetCoreDumps({ info: m => console.log(m), error: m => console.error(m) });
    return true;
  } catch (err) {
    home.release();
    console.error((err as Error).message);
    process.exitCode = 1;
    return false;
  }
}

// Read version from package.json at build time
const pkgVersion = (() => {
  try {
    const pkgPath = join(__dirname, "..", "package.json");
    return JSON.parse(readFileSync(pkgPath, "utf-8")).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

program
  .name("agend")
  .description("AgEnD — AI Engineering Daemon")
  .version(pkgVersion)
  // The root's own options only before a subcommand: otherwise `agend update --version 2.1.9` is read as
  // `agend --version`, prints this version and installs nothing.
  .enablePositionalOptions();

registerBugReportCommand(program, pkgVersion);
registerBuildInfoCommand(program);
registerAgentSecretCommand(program, DATA_DIR);

function signalFleetReload(): void {
  notifyFleetReload(join(DATA_DIR, "fleet.pid"));   // M-5237: only a proven fleet is signalled
}

// === Fleet commands ===
const fleet = program.command("fleet").description("Fleet management");

const settingsCommand = program.command("settings").description("Confirm sensitive Settings changes on this host");
settingsCommand.command("confirm <id>").option("--yes", "Explicit noninteractive confirmation after printing the authoritative diff")
  .action(async (id: string, options: { yes?: boolean }) => {
    try {
      const inspected = await requestSettingsConfirmation(DATA_DIR, { action: "inspect", id }) as SettingsInspection;
      console.log([t("settings_confirm.source", settingsSourceLabel(inspected.pending_change.source)), t("settings_confirm.requester", inspected.pending_change.requested_by), ...inspected.pending_change.summary].join("\n"));
      let change = inspected.pending_change;
      let declined = false;
      if (change.state === "pending") {
        let confirmed = options.yes === true;
        if (!confirmed) {
          if (!process.stdin.isTTY) throw new Error(t("settings_confirm.cli_interactive"));
          const { createInterface } = await import("node:readline/promises");
          const input = createInterface({ input: process.stdin, output: process.stdout });
          try { confirmed = (await input.question(t("settings_confirm.cli_question"))).trim().toLowerCase() === "y"; } finally { input.close(); }
        }
        declined = !confirmed;
        change = confirmed ? await confirmInspectedSettingsChange(DATA_DIR, inspected)
          : (await requestSettingsConfirmation(DATA_DIR, { action: "reject", ticket: inspected.ticket })).pending_change;
      }
      console.log(settingsOutcomeText(change));
      if (change.outcome?.detail) console.log(`  ${change.outcome.detail}`);
      if (change.state !== "applied" && !declined) process.exitCode = 1;
    } catch (err) { console.error((err as Error).message); process.exitCode = 1; }
  });
settingsCommand.command("reject <id>").description("Reject a pending Settings change on this host").action(async (id: string) => {
  try {
    const inspected = await requestSettingsConfirmation(DATA_DIR, { action: "inspect", id }) as SettingsInspection;
    console.log([t("settings_confirm.source", settingsSourceLabel(inspected.pending_change.source)), t("settings_confirm.requester", inspected.pending_change.requested_by), ...inspected.pending_change.summary].join("\n"));
    const result = await requestSettingsConfirmation(DATA_DIR, { action: "reject", ticket: inspected.ticket });
    console.log(settingsOutcomeText(result.pending_change));
  } catch (err) { console.error((err as Error).message); process.exitCode = 1; }
});

program.command("profile")
  .description("Record the running fleet's CPU profile (local operator only; no restart)")
  .argument("[seconds]", "Recording duration, 1–1800 seconds", "60")
  .action(async (seconds: string) => {
    try {
      const result = await requestCpuProfile(DATA_DIR, seconds);
      console.log(result.path);
    } catch (err) { console.error((err as Error).message); process.exitCode = 1; }
  });

fleet
  .command("start")
  .description("Start fleet or specific instance")
  .argument("[instance]", "Specific instance to start")
  .option("--direct", "Start here even though an AgEnD service is installed (operators only: the service cannot run on this host)")
  .action(async (instance?: string, opts?: { direct?: boolean }) => {
    // Root running fleet = sandbox environment (e.g. Docker, WSL root service)
    // Set IS_SANDBOX so child processes (claude-code) don't refuse to run
    if (process.getuid?.() === 0 && !process.env.IS_SANDBOX) {
      process.env.IS_SANDBOX = "1";
    }
    const marked = process.env[DIRECT_FLEET_START_ENV] === "1";
    delete process.env[DIRECT_FLEET_START_ENV];
    // M-2797 (Fable #3544 F1): a fleet started by an update's restart (or an older release's installer) never keeps the
    // npm bounds that update set — every npm the fleet starts follows the person's own npm settings again.
    dropUpdateNpmBounds(process.env);
    // #2356: the way out when the installed service cannot run here (never activated, no GUI session for launchd) — an
    // operator's own decision, as `restart --force` is; the fleet's singleton lock still refuses a second fleet.
    if (opts?.direct && !forceAllowed()) {
      console.error(t("cli.direct_refused"));
      process.exit(1);
    }
    const direct = marked || !!opts?.direct;
    if (!instance && redirectToService("start", [], direct)) return;

    if (instance) {
      // If fleet daemon is already running, delegate via HTTP API
      const { loadFleetConfig } = await import("./config.js");
      const fleet = loadFleetConfig(FLEET_CONFIG_PATH);
      const port = fleet.health_port ?? 19280;
      try {
        // Any HTTP answer means a fleet daemon is listening — including a 503,
        // which /health now returns when the fleet is degraded (no adapter
        // connected, an instance crashed). Checking `.ok` here would treat a
        // degraded fleet as "not running" and start a SECOND fleet on the same
        // data dir, whose startup cleanup kills the first one's tmux windows.
        // Only a connection error means nothing is there (the catch below).
        await fetch(`http://127.0.0.1:${port}/health`);
        {
          try {
            let token = "";
            try { token = readFileSync(join(DATA_DIR, "web.token"), "utf-8").trim(); } catch { /* fleet may not be running */ }
            const resp = await fetch(`http://127.0.0.1:${port}/api/instance/${encodeURIComponent(instance)}/start`, {
              method: "POST",
              headers: token ? { "X-Agend-Token": token } : {},
            });
            const body = await resp.json() as Record<string, unknown>;
            if (resp.ok) {
              console.log(`Instance "${instance}" started via running fleet daemon`);
            } else {
              console.error(`Start failed: ${body.error ?? resp.statusText}`);
              process.exit(1);
            }
          } catch (err) {
            console.error(`Failed to start instance via fleet API: ${(err as Error).message}`);
            process.exit(1);
          }
          return;
        }
      } catch { /* fleet not running, fall through */ }
    }

    // A service manager owns stop/start sequencing. Before this replacement claims any shared fleet state,
    // an enabled Hub waits for the previous process and both old listener endpoints to close.
    if ((loadRawFleetConfig(FLEET_CONFIG_PATH).hub as { enabled?: unknown } | undefined)?.enabled === true) {
      const [{ waitForHubServiceStart, HubServiceStartError }, { ht }] = await Promise.all([
        import("./hub/service-start.js"), import("./hub/init/text.js"),
      ]);
      console.log(ht("service_drain_wait"));
      try { await waitForHubServiceStart(DATA_DIR); }
      catch (err) {
        const reason = err instanceof HubServiceStartError ? err.reason : "config";
        console.error(ht(`service_drain_${reason}`)); process.exitCode = 1; return;
      }
    }

    // Claim the singleton before constructing FleetManager: its constructor and
    // startAll path touch shared tmux, sockets, state files and adapters.
    if (!claimFleetSingleton()) return;

    const { FleetManager } = await import("./fleet-manager.js");
    FleetManager.commitResumeAtStart = commitResumeAtStart;
    const fm = new FleetManager(DATA_DIR);
    let cpuProfile: CpuProfile | null = null;

    // Register crash/signal handlers BEFORE startAll(). Startup routinely takes
    // minutes (sequential general spawn, staggered instances, warmup waits), and
    // without these a Ctrl-C or `systemctl stop` in that window got Node's default
    // behaviour: instant death with fleet.pid already written, databases unclosed,
    // and every tmux window orphaned.
    const handlers = installFleetProcessHandlers({
      dataDir: DATA_DIR, manager: fm, runtime: process, console,
      describeSignal: () => describeSignalSource(DATA_DIR, "SIGTERM"),
    });

    await fm.startCpuProfileControl().catch(err => console.warn(`Local profile control unavailable: ${String(err)}`));
    await fm.startSettingsConfirmationControl().catch(err => console.warn(`Local Settings confirmation unavailable: ${String(err)}`));
    await fm.startOwnerAppControl().catch(err => console.warn(`Local app connector unavailable: ${String(err)}`));
    if (handlers.stopping) return;
    cpuProfile = await fm.startEnvironmentCpuProfile();
    if (handlers.stopping) { await cpuProfile?.stop("startup superseded by shutdown"); return; }

    if (instance) {
      const config = fm.loadConfig(FLEET_CONFIG_PATH);
      const inst = config.instances[instance];
      if (!inst) {
        console.error(`Instance "${instance}" not found in fleet config`);
        process.exit(1);
      }
      const topicMode = config.channel?.mode === "topic";
      // An explicit `agend fleet start <name>` is a resume request when the
      // instance was auto/manual-paused.  Fleet startup itself still leaves
      // persisted pauses alone.
      await fm.startInstance(instance, inst, topicMode, "fleet-topic", true);
    } else {
      if (process.env.AGEND_HOME) {
        console.log(`  Using AGEND_HOME: ${process.env.AGEND_HOME}`);
      }
      await startFleetOrExit(fm, FLEET_CONFIG_PATH, process, console);
    }
    console.log("Fleet started");
  });

fleet
  .command("stop")
  .description("Stop fleet or specific instance")
  .argument("[instance]", "Specific instance to stop")
  .option("-y, --yes", "Confirm when run from a fleet agent session (this affects every instance)")
  .action(async (instance?: string, opts?: { yes?: boolean }) => {
    if (!instance && redirectToService("stop", opts?.yes ? ["--yes"] : [], false)) return;
    if (instance) recordInstanceControl(DATA_DIR, "instance-stop", instance);
    else if (!gateFleetControl(DATA_DIR, "fleet-stop", { yes: opts?.yes })) process.exit(1);
    if (instance) {
      // Stop a single instance via the RUNNING fleet's HTTP API. Do NOT spawn a
      // detached FleetManager and call stopInstance(): its in-memory daemons map
      // is empty, so lifecycle.stop falls back to reading the instance's
      // daemon.pid — which is the shared fleet process pid (daemons run
      // in-process) — and SIGTERMs the whole fleet.
      const { loadFleetConfig } = await import("./config.js");
      const fleet = loadFleetConfig(FLEET_CONFIG_PATH);
      const port = fleet.health_port ?? 19280;
      let token = "";
      try { token = readFileSync(join(DATA_DIR, "web.token"), "utf-8").trim(); } catch { /* fleet may not be running */ }
      try {
        const resp = await fetch(`http://127.0.0.1:${port}/stop/${encodeURIComponent(instance)}`, {
          method: "POST",
          headers: token ? { "X-Agend-Token": token } : {},
        });
        const body = await resp.json().catch(() => ({})) as Record<string, unknown>;
        if (resp.ok) {
          console.log(`Instance "${instance}" stopped`);
        } else {
          console.error(`Stop failed: ${body.error ?? resp.statusText}`);
          process.exit(1);
        }
      } catch {
        console.error(t("cli.fleet_unreachable", port));
        process.exit(1);
      }
      return;
    }
    const code = await stopFleetByPid(join(DATA_DIR, "fleet.pid"));   // M-5237: only a proven fleet is signalled
    if (code) process.exit(code);
  });

fleet
  .command("restart")
  .description("Deprecated: runs `agend restart`; use that instead")
  .argument("[instance]", "Restart only this instance (now `agend restart <instance>`)")
  .option("--reload", "Ignored: every full restart is `agend restart`")
  .option("-y, --yes", "Confirm when run from a fleet agent session (this affects every instance)")
  .action((instance?: string, opts?: { reload?: boolean; yes?: boolean }) => {
    if (instance && opts?.reload) {
      console.error("--reload restarts the entire fleet process. Cannot combine with instance name.");
      process.exit(1);
    }
    // #2356: no restart of its own any more. Its SIGUSR1 reload made the fleet exit 0 and took over in this process, so
    // under a Restart=on-failure unit the fleet stayed down (and this process, in an agent pane, died with the unit's
    // cgroup). It runs `agend restart` itself — this Node, this CLI — with the same gate, guard and exit code.
    const args = instance ? ["restart", instance] : ["restart", ...(opts?.yes ? ["--yes"] : [])];
    console.error(t("cli.fleet_restart_deprecated", args.join(" ")));
    const self = selfCommand(args);
    const result = spawnSync(self.command, self.args, { stdio: "inherit" });
    process.exit(result.status ?? 1);
  });

fleet
  .command("status", { hidden: true })
  .description("Alias of `agend ls --resources`")
  .option("--json", "Output as JSON")
  .action(async (opts: { json?: boolean }) => {
    await lsAction({ ...opts, resources: true });
  });

fleet
  .command("logs", { hidden: true })
  .description("Removed; use `agend logs`")
  .action(() => {
    console.error(t("cli.fleet_logs_removed"));
    process.exitCode = 1;
  });

fleet
  .command("history")
  .description("Show fleet event history")
  .option("--instance <name>", "Filter by instance name")
  .option("--type <type>", "Filter by event type")
  .option("--since <date>", "Filter events since date (ISO format)")
  .option("--limit <n>", "Number of events to show", "50")
  .option("--json", "Output as JSON")
  .action(async (opts: { instance?: string; type?: string; since?: string; limit: string; json?: boolean }) => {
    const { EventLog } = await import("./event-log.js");
    const evLog = new EventLog(join(DATA_DIR, "events.db"));
    try {
      const rows = evLog.query({
        instance: opts.instance,
        type: opts.type,
        since: opts.since,
        limit: parseInt(opts.limit, 10),
      });
      if (opts.json) {
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      if (rows.length === 0) {
        console.log("No events found.");
        return;
      }
      const instWidth = Math.max(20, ...rows.map(r => r.instance_name.length + 2));
      console.log("Time".padEnd(22) + "Instance".padEnd(instWidth) + "Type".padEnd(25) + "Payload");
      console.log("\u2500".repeat(22 + instWidth + 25 + 23));
      for (const r of rows) {
        const payloadStr = r.payload != null ? JSON.stringify(r.payload) : "";
        console.log(
          r.created_at.padEnd(22) +
          r.instance_name.padEnd(instWidth) +
          r.event_type.padEnd(25) +
          payloadStr,
        );
      }
    } finally {
      evLog.close();
    }
  });

const delivery = program.command("delivery").description("Inspect durable cross-instance deliveries");
delivery
  .command("show")
  .description("Read a delivery status (operator access; query is audited locally)")
  .option("--delivery-id <id>", "Exact delivery ID")
  .option("--operation-id <id>", "Operation ID returned by an outbound tool")
  .option("--correlation-id <id>", "Correlation ID (may return multiple rows)")
  .option("--message-id <id>", "message_id from an inbound envelope header (may return multiple rows)")
  .option("--limit <n>", "Maximum rows (1–100)", "20")
  .option("--cursor <id>", "Opaque next-page cursor")
  .action((opts: { deliveryId?: string; operationId?: string; correlationId?: string; messageId?: string; limit: string; cursor?: string }) => {
    const dbPath = join(DATA_DIR, "delivery-outbox.db");
    if (!existsSync(dbPath)) {
      console.error(t("delivery.no_records"));
      process.exitCode = 1;
      return;
    }
    const parsed = DeliveryStatusArgs.safeParse({
      ...(opts.deliveryId ? { delivery_id: opts.deliveryId } : {}),
      ...(opts.operationId ? { operation_id: opts.operationId } : {}),
      ...(opts.correlationId ? { correlation_id: opts.correlationId } : {}),
      ...(opts.messageId ? { message_id: opts.messageId } : {}),
      limit: Number(opts.limit),
      ...(opts.cursor ? { cursor: opts.cursor } : {}),
    });
    if (!parsed.success) {
      console.error(t("delivery.invalid_selector"));
      process.exitCode = 1;
      return;
    }
    const { delivery_id, operation_id, correlation_id, message_id, limit, cursor } = parsed.data;
    const selector: DeliveryStatusSelector = deliveryStatusSelector(parsed.data);
    try {
      const page = DeliveryOutbox.queryStatusReadOnly(dbPath, selector);
      const auditDir = join(DATA_DIR, "delivery-audit");
      mkdirSync(auditDir, { recursive: true, mode: 0o700 });
      chmodSync(auditDir, 0o700);
      const auditPath = join(auditDir, "queries.jsonl");
      const operator = (() => { try { return userInfo().username; } catch { return process.env.USER ?? "unknown"; } })();
      appendFileSync(auditPath, `${JSON.stringify({
        at: new Date().toISOString(),
        operator,
        selector: delivery_id
          ? { delivery_id }
          : operation_id
            ? { operation_id, limit, ...(cursor ? { cursor } : {}) }
            : message_id
              ? { message_id, limit, ...(cursor ? { cursor } : {}) }
              : { correlation_id, limit, ...(cursor ? { cursor } : {}) },
        result_count: page.items.length,
      })}\n`, { encoding: "utf8", mode: 0o600 });
      chmodSync(auditPath, 0o600);
      console.log(JSON.stringify(page, null, 2));
    } catch (err) {
      console.error(t("delivery.read_failed", (err as Error).message));
      process.exitCode = 1;
    }
  });

const kiroRecovery = program.command("kiro").description("Kiro conversation recovery");
kiroRecovery.command("restore-classic")
  .description("Restore a verified frozen classic archive without overwriting existing rows; the instance must be stopped")
  .requiredOption("--instance <name>", "The original owning fleet instance")
  .requiredOption("--archive <path>", "Private archive written by the carried-session repair")
  .option("-y, --yes", "Confirm when run from a fleet agent session")
  .action(async (opts: { instance: string; archive: string; yes?: boolean }) => {
    if (!gateFleetControl(DATA_DIR, "kiro-restore-classic", { yes: opts.yes })) { process.exitCode = 1; return; }
    try {
      const { resolveScanTarget } = await import("./forged-envelope-scan.js");
      const { kiroV1DbPath, kiroV2SessionsDir } = await import("./backend/kiro.js");
      const { resolveCredentialProfile } = await import("./backend/credential-profile.js");
      const { kiroClassicArchiveMetadata, restoreKiroClassicArchive } = await import("./backend/kiro-classic-archive.js");
      const config = loadRawFleetConfig(FLEET_CONFIG_PATH);
      if (!config.instances || !Object.hasOwn(config.instances, opts.instance)) throw new Error("Unknown fleet instance");
      const target = resolveScanTarget(opts.instance, config.instances[opts.instance], config.defaults ?? {});
      if (target.backend !== "kiro-cli" || !target.workingDirectory) throw new Error("The instance is not a configured Kiro instance");
      const profile = resolveCredentialProfile(target.backendOptions?.["kiro-cli"]);
      const archive = kiroClassicArchiveMetadata(opts.archive);
      restoreKiroClassicArchive({ agendHome: DATA_DIR, instance: opts.instance, workingDirectory: target.workingDirectory,
        credentialProfile: profile, sessionId: archive.sessionId, sessionsDir: kiroV2SessionsDir(), dbPath: kiroV1DbPath(profile) }, opts.archive);
      console.log("Classic archive restored. No engine was changed; the duplicate may block a TUI restart until repaired again.");
    } catch (err) { console.error(`Classic archive restore refused: ${(err as Error).message}`); process.exitCode = 1; }
  });

delivery
  .command("scan-forged-envelopes")
  .description("Detect fabricated peer envelopes in a kiro receiver's own transcript (#995)")
  .option("--instance <name>", "Scan one instance")
  .option("--all", "Scan every kiro-cli instance in fleet.yaml")
  .option("--json", "Machine-readable output")
  .option("--kiro-db <path>", "Override the kiro conversation store path (testing)")
  .option("--outbox-db <path>", "Override the delivery-outbox path (testing)")
  .action(async (opts: { instance?: string; all?: boolean; json?: boolean; kiroDb?: string; outboxDb?: string }) => {
    const { executeForgedEnvelopeScan, resolveScanTarget, loadReportedEnvelopeIds, recordReportedEnvelopeIds } =
      await import("./forged-envelope-scan.js");
    if (!opts.instance && !opts.all) {
      console.error("Specify --instance <name> or --all.");
      process.exitCode = 1;
      return;
    }
    let rawConfig: { defaults?: Record<string, unknown>; instances?: Record<string, Record<string, unknown>> };
    try {
      const loaded = loadRawFleetConfig(FLEET_CONFIG_PATH);
      rawConfig = {
        ...(loaded.defaults ? { defaults: loaded.defaults as Record<string, unknown> } : {}),
        ...(loaded.instances ? { instances: loaded.instances as Record<string, Record<string, unknown>> } : {}),
      };
    } catch (err) {
      console.error(`Could not read fleet config: ${(err as Error).message}`);
      process.exitCode = 1;
      return;
    }
    const instances = rawConfig.instances ?? {};
    const defaults = (rawConfig.defaults ?? {}) as Partial<import("./types.js").InstanceConfig>;
    const knownInstances = new Set(Object.keys(instances));
    const names = opts.all ? [...knownInstances] : [opts.instance!];
    if (names.length === 0 || (names.length === 1 && !knownInstances.has(names[0]))) {
      console.error(`Unknown instance: ${names[0] ?? "(fleet has no instances)"}`);
      process.exitCode = 1;
      return;
    }
    // Effective config exactly like the daemon's: fleet defaults deep-merged
    // under instance overrides — a credential profile inherited from defaults
    // must resolve to the profile store (#1007 round-3).
    const targets = names.map(name =>
      resolveScanTarget(name, instances[name] as Partial<import("./types.js").InstanceConfig> | undefined, defaults),
    );
    const reported = loadReportedEnvelopeIds(DATA_DIR);
    const result = executeForgedEnvelopeScan({
      targets,
      knownInstances,
      outboxDbPath: opts.outboxDb ?? join(DATA_DIR, "delivery-outbox.db"),
      dataDir: DATA_DIR,
      ...(opts.kiroDb ? { kiroDbOverride: opts.kiroDb } : {}),
      alreadyReportedIds: reported,
    });
    for (const row of result.rows) {
      for (const f of row.findings) reported.add(f.message_id);
    }
    recordReportedEnvelopeIds(DATA_DIR, reported);
    if (opts.json) {
      console.log(JSON.stringify({ scans: result.rows, new_findings: result.newFindings }, null, 2));
    } else {
      for (const row of result.rows) {
        if (row.status === "unsupported-backend" || row.status === "error" || row.status === "unreadable-store") {
          console.log(`- ${row.instance}: ${row.status} (${row.reason ?? row.note})`);
          continue;
        }
        console.log(`- ${row.instance}: ${row.status} (checked ${row.checked}, delivered ${row.delivered}, unverifiable ${row.unverifiable})`);
        for (const f of row.findings) {
          console.log(`  FORGED [from:${f.from}] (message_id: ${f.message_id})`);
          console.log(`  excerpt: ${f.excerpt}`);
          console.log(`  inject via send_to_instance: ${f.suggested_injection}`);
        }
      }
    }
    // Operator notification: visible here; wire to a schedule for routine runs.
    if (result.newFindings > 0) {
      console.error(`FORGED ENVELOPES: ${result.newFindings} new finding(s) — notify the operator and inject the warning(s) above.`);
    } else if (result.exitCode === 3) {
      console.error(`UNREADABLE TRANSCRIPT: ${result.unreadable} instance(s) could not be scanned — not clean.`);
    } else if (result.exitCode === 4) {
      // Fail-closed: no-conversation / partially-unverified / missing
      // working_directory are "could not verify", never clean.
      console.error(`INCOMPLETE SCAN: ${result.incomplete} instance(s) could not be fully verified — not clean.`);
    }
    process.exitCode = result.exitCode;
  });

fleet
  .command("activity")
  .description("Show fleet activity log — who talked to whom, tool calls, task updates")
  .option("--since <duration>", "Time window, e.g. '2h', '30m', '1d'", "2h")
  .option("--limit <n>", "Max entries", "200")
  .option("--format <fmt>", "Output format: text or mermaid", "text")
  .action(async (opts: { since: string; limit: string; format: string }) => {
    const { EventLog } = await import("./event-log.js");
    const evLog = new EventLog(join(DATA_DIR, "events.db"));
    try {
      // Parse --since duration to ISO timestamp
      const match = opts.since.match(/^(\d+)(m|h|d)$/);
      let sinceIso: string | undefined;
      if (match) {
        const val = parseInt(match[1], 10);
        const unit = match[2] === "d" ? 86400000 : match[2] === "h" ? 3600000 : 60000;
        sinceIso = new Date(Date.now() - val * unit).toISOString();
      }

      const rows = evLog.listActivity({ since: sinceIso, limit: parseInt(opts.limit, 10) });
      if (rows.length === 0) {
        console.log("No activity found.");
        return;
      }

      if (opts.format === "mermaid") {
        console.log(generateMermaid(rows));
      } else {
        for (const r of rows) {
          const time = r.timestamp.replace("T", " ").slice(0, 19);
          const arrow = r.receiver ? `${r.sender} → ${r.receiver}` : r.sender;
          const icon = r.event === "message" ? "💬" : r.event === "tool_call" ? "🔧" : "📋";
          console.log(`${time}  ${icon} ${arrow}: ${r.summary}`);
        }
      }
    } finally {
      evLog.close();
    }
  });

function generateMermaid(rows: import("./event-log.js").ActivityRow[]): string {
  // Collect unique participants
  const participants = new Set<string>();
  for (const r of rows) {
    participants.add(r.sender);
    if (r.receiver) participants.add(r.receiver);
  }

  const lines: string[] = ["sequenceDiagram"];

  // Declare participants (shorter aliases)
  const aliases = new Map<string, string>();
  let idx = 0;
  for (const p of participants) {
    const alias = p.length > 10 ? String.fromCharCode(65 + idx++) : p;
    aliases.set(p, alias);
    lines.push(`    participant ${alias} as ${p}`);
  }

  // Generate events
  for (const r of rows) {
    const s = aliases.get(r.sender) ?? r.sender;
    const summary = r.summary.replace(/"/g, "'").slice(0, 80);
    if (r.event === "tool_call") {
      lines.push(`    Note over ${s}: 🔧 ${summary}`);
    } else if (r.receiver) {
      const recv = aliases.get(r.receiver) ?? r.receiver;
      lines.push(`    ${s}->>${recv}: ${summary}`);
    } else {
      lines.push(`    Note over ${s}: ${summary}`);
    }
  }

  return lines.join("\n");
}

fleet
  .command("cleanup")
  .description("Remove orphaned instance directories and stale instance files")
  .option("--dry-run", "List orphans without deleting")
  .action(async (opts: { dryRun?: boolean }) => {
    const { FleetManager } = await import("./fleet-manager.js");
    const fm = new FleetManager(DATA_DIR);
    const config = fm.loadConfig(FLEET_CONFIG_PATH);
    const configuredNames = new Set(Object.keys(config.instances));
    const instancesDir = join(DATA_DIR, "instances");
    if (!existsSync(instancesDir)) { console.log("No instances directory."); return; }
    const dirs = readdirSync(instancesDir).filter(d => !configuredNames.has(d));
    if (dirs.length === 0) { console.log("No orphaned directories."); return; }
    console.log(`Found ${dirs.length} orphaned instance directories:`);
    for (const d of dirs) console.log(`  ${d}`);
    if (opts.dryRun) return;
    for (const d of dirs) {
      rmSync(join(instancesDir, d), { recursive: true, force: true });
      console.log(`  Removed: ${d}`);
    }
    console.log(`Cleaned up ${dirs.length} directories.`);

    // Clean stale files from active instances
    const staleFiles = ["memory.db", "sandbox-bash"];
    let staleCount = 0;
    for (const name of configuredNames) {
      const instDir = join(instancesDir, name);
      for (const f of staleFiles) {
        const p = join(instDir, f);
        if (existsSync(p)) {
          if (!opts.dryRun) rmSync(p, { force: true });
          staleCount++;
        }
      }
    }
    if (staleCount > 0) console.log(`Removed ${staleCount} stale files (memory.db, sandbox-bash).`);
  });

// === Backend commands ===
const backend = program.command("backend").description("Backend diagnostics");

backend
  .command("doctor")
  .description("Check backend prerequisites and configuration")
  .argument("[backend]", "Backend to check (claude-code, codex, opencode, opencode2, kiro-cli, antigravity, grok, muse)", "claude-code")
  .action(async (backendName: string) => {
    // Single source of truth for backend metadata — a hand-copied list here is
    // how the doctor previously drifted (missing antigravity/grok entirely).
    const { BACKENDS } = await import("./setup-wizard.js");
    const info = BACKENDS.find(b => b.id === backendName);
    const { isRemovedBackend, removedBackendMessage } = await import("./backend/removed.js");
    if (isRemovedBackend(backendName)) {
      console.error(removedBackendMessage(backendName));
      process.exit(1);
    }
    if (!info && backendName !== "opencode2") {
      console.error(`Unknown backend: ${backendName}. Available: ${[...BACKENDS.map(b => b.id), "opencode2"].join(", ")}`);
      process.exit(1);
    }

    let issues = 0;
    const ok = (msg: string) => console.log(`  \x1b[32m✓\x1b[0m ${msg}`);
    const fail = (msg: string) => { issues++; console.log(`  \x1b[31m✗\x1b[0m ${msg}`); };

    console.log(`\n  \x1b[1magend backend doctor ${backendName}\x1b[0m\n`);

    // Binary
    if (backendName === "opencode2") {
      const { diagnoseOpenCode2 } = await import("./backend/opencode2-probe.js");
      const { status, detail } = await diagnoseOpenCode2();
      (status === "ok" ? ok : fail)(`opencode2            ${detail}`);
    } else if (info) {
      try {
        const { execSync } = await import("node:child_process");
        const ver = execSync(`${info.binary} --version`, { stdio: "pipe" }).toString().trim();
        const which = execSync(`which ${info.binary}`, { stdio: "pipe" }).toString().trim();
        ok(`${info.binary.padEnd(20)} ${which} (${ver})`);
      } catch {
        fail(`${info.binary.padEnd(20)} not found — Install: ${info.install}`);
      }
    }

    // tmux
    try {
      const { execSync } = await import("node:child_process");
      const { tmuxBinary, tmuxEnvOption } = await import("./tmux-binary.js");
      const { execFileSync: run } = await import("node:child_process");
      const ver = run(tmuxBinary(), ["-V"], { stdio: "pipe", ...tmuxEnvOption() }).toString().trim();
      ok(`tmux${" ".repeat(16)} ${ver}`);
    } catch {
      fail(`tmux${" ".repeat(16)} not found — brew install tmux / apt install tmux`);
    }

    // TERM
    if (process.env.TERM) {
      ok(`TERM${" ".repeat(16)} ${process.env.TERM}`);
    } else {
      fail(`TERM${" ".repeat(16)} not set — may cause TUI issues in daemon mode`);
    }

    // Claude Code OAuth check
    if (backendName === "claude-code") {
      try {
        const claudeJson = join(homedir(), ".claude.json");
        if (existsSync(claudeJson)) {
          const cfg = JSON.parse(readFileSync(claudeJson, "utf-8"));
          if (cfg.oauthAccount?.accountUuid) {
            ok(`OAuth${" ".repeat(15)} Signed in`);
          } else if (process.env.ANTHROPIC_API_KEY) {
            ok(`API Key${" ".repeat(13)} ANTHROPIC_API_KEY set`);
          } else {
            fail(`Auth${" ".repeat(16)} No OAuth session or ANTHROPIC_API_KEY`);
          }
        } else if (process.env.ANTHROPIC_API_KEY) {
          ok(`API Key${" ".repeat(13)} ANTHROPIC_API_KEY set`);
        } else {
          fail(`Auth${" ".repeat(16)} No ~/.claude.json or ANTHROPIC_API_KEY`);
        }
      } catch {
        fail(`Auth${" ".repeat(16)} Could not check auth status`);
      }
    }

    // ── Fleet-level checks ──
    console.log(`\n  \x1b[1mFleet checks\x1b[0m\n`);

    // fleet.yaml syntax
    const fleetYamlPath = join(DATA_DIR, "fleet.yaml");
    if (existsSync(fleetYamlPath)) {
      try {
        loadYamlKeepingIds(readFileSync(fleetYamlPath, "utf-8"));
        ok(`fleet.yaml${" ".repeat(10)} valid syntax`);
      } catch (e) {
        fail(`fleet.yaml${" ".repeat(10)} parse error: ${(e as Error).message?.split("\n")[0]}`);
      }
    } else {
      fail(`fleet.yaml${" ".repeat(10)} not found at ${fleetYamlPath}`);
    }

    // Port 19280 availability
    try {
      const net = await import("node:net");
      await new Promise<void>((resolve, reject) => {
        const srv = net.createServer();
        srv.once("error", reject);
        srv.listen(19280, () => { srv.close(); resolve(); });
      });
      ok(`port 19280${" ".repeat(10)} available`);
    } catch {
      fail(`port 19280${" ".repeat(10)} in use (fleet already running or port conflict)`);
    }

    // Stale MCP sockets
    const instancesDir = join(DATA_DIR, "instances");
    if (existsSync(instancesDir)) {
      const { execSync: execSyncCheck } = await import("node:child_process");
      let stale = 0;
      for (const d of readdirSync(instancesDir)) {
        const sock = join(instancesDir, d, "channel.mcp.sock");
        if (existsSync(sock)) {
          const pidFile = join(instancesDir, d, "daemon.pid");
          if (existsSync(pidFile)) {
            const pid = parseInt(readFileSync(pidFile, "utf-8").trim(), 10);
            try { process.kill(pid, 0); } catch { stale++; }
          } else { stale++; }
        }
      }
      if (stale > 0) fail(`MCP sockets${" ".repeat(9)} ${stale} stale socket(s) found`);
      else ok(`MCP sockets${" ".repeat(9)} no stale sockets`);
    }

    // Service file ExecStart vs current binary
    try {
      const { execSync: es } = await import("node:child_process");
      const svcPath = join(homedir(), ".config/systemd/user/com.agend.fleet.service");
      if (existsSync(svcPath)) {
        const svc = readFileSync(svcPath, "utf-8");
        // The CLI the unit starts — `<entry> fleet start`, or `<node> <entry> fleet start` — against this CLI's own
        // canonical entry (#1450: `agend` on PATH is the sh launcher, never what a unit records).
        const { unitCliEntry } = await import("./service-installer.js");
        const svcEntry = unitCliEntry(svc);
        let svcReal = svcEntry;
        try { svcReal = realpathSync(svcEntry); } catch { /* reported as is */ }
        const current = canonicalCliEntry();
        if (svcReal === current) ok(`service ExecStart${" ".repeat(3)} matches current binary`);
        else fail(`service ExecStart${" ".repeat(3)} ${svcEntry || "(none)"} ≠ ${current}`);

        // Check Restart=on-failure
        if (svc.includes("Restart=on-failure")) {
          ok(`service restart${" ".repeat(5)} Restart=on-failure configured`);
        } else {
          fail(`service restart${" ".repeat(5)} missing Restart=on-failure — run: agend start --install-service`);
        }

        // Check if daemon-reload needed
        try {
          const status = es("systemctl --user show com.agend.fleet --property=NeedDaemonReload", { stdio: "pipe" }).toString().trim();
          if (status.includes("yes")) {
            fail(`service reload${" ".repeat(6)} daemon-reload needed — run: systemctl --user daemon-reload`);
          } else {
            ok(`service reload${" ".repeat(6)} up to date`);
          }
        } catch { /* systemctl not available */ }
      }
    } catch { /* no service file or which fails */ }

    // kiro-cli auth
    if (backendName === "kiro-cli") {
      const kiroDir = join(homedir(), ".kiro");
      if (existsSync(kiroDir)) {
        ok(`kiro-cli auth${" ".repeat(6)} ~/.kiro/ exists`);
      } else {
        fail(`kiro-cli auth${" ".repeat(6)} ~/.kiro/ not found — run: kiro-cli login`);
      }
    }

    // working_directory existence
    if (existsSync(fleetYamlPath)) {
      try {
        const fleet = loadYamlKeepingIds(readFileSync(fleetYamlPath, "utf-8")) as any;
        if (fleet?.instances) {
          let missing = 0;
          for (const [name, cfg] of Object.entries(fleet.instances) as [string, any][]) {
            if (cfg.working_directory && !existsSync(cfg.working_directory)) {
              missing++;
              fail(`working_dir${" ".repeat(9)} ${name}: ${cfg.working_directory} does not exist`);
            }
          }
          if (missing === 0) ok(`working_dir${" ".repeat(9)} all instance directories exist`);
        }
      } catch { /* already reported parse error above */ }
    }

    console.log();
    if (issues === 0) {
      console.log(`  \x1b[32m✓ All checks passed\x1b[0m`);
    } else {
      console.log(`  \x1b[31m${issues} issue(s) found\x1b[0m`);
    }
    console.log();
  });

// ── doctor mcp ──
program
  .command("doctor")
  .description("Diagnose backends, tmux, service, D-Bus, fleet, IPC, and network; use `mcp` for a deep MCP check")
  .argument("[check]", "Optional deep check: mcp (omit for the full fleet diagnostic)")
  .option("--fix-path", "Offer to add ~/.local/bin to your login PATH in ~/.profile")
  .action(async (check: string | undefined, opts: { fixPath?: boolean }) => {
    const packageDir = fileURLToPath(new URL("..", import.meta.url));
    if (!check && opts.fixPath) {
      const { offerAgendPathFix, AGEND_PATH_LINE, checkAgendLoginPath, profileForAgendPath } = await import("./agend-login-path.js");
      const { ensureStableAgendPath } = await import("../launcher/stable-agend-path.cjs");
      const uid = process.getuid?.() ?? -1;
      const home = homedir();
      const interactive = !!(process.stdin.isTTY && process.stdout.isTTY);
      try {
        const profile = interactive ? await profileForAgendPath(home, userInfo().shell) : null;
        if (interactive && profile !== "~/.profile") {
          console.log(AGEND_PATH_LINE);
          console.log(profile ? t("doctor.path_manual_file", profile) : t("doctor.path_manual_shell"));
          return;
        }
        const outcome = await offerAgendPathFix({
          home, uid, print: line => { if (!interactive) console.log(line); },
          confirm: async () => {
            if (!interactive) return false;
            const { createInterface } = await import("node:readline/promises");
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            try {
              console.log(AGEND_PATH_LINE);
              return /^y(es)?$/i.test((await rl.question(t("doctor.path_ask"))).trim());
            } finally { rl.close(); }
          },
          ensureShortcut: () => ["ready", "created", "updated"].includes(ensureStableAgendPath(home, packageDir, uid, process.platform)),
        });
        if (outcome === "saved" || outcome === "already") {
          const verified = await checkAgendLoginPath(join(packageDir, "launcher", "agend"), home);
          if (verified !== "ready") {
            console.log(t(outcome === "saved" ? "doctor.path_saved_unverified" : "doctor.path_existing_unverified"));
            return;
          }
        }
        if (outcome !== "manual") console.log(t(`doctor.path_${outcome}`));
      } catch {
        console.error(t("doctor.path_profile_refused"));
        process.exitCode = 1;
      }
    } else if (check === "mcp" && !opts.fixPath) {
      await doctorMcp();
    } else if (check) {
      console.log("Usage: agend doctor [mcp | --fix-path]");
      console.log("  mcp  — Check fleet MCP health (IPC sockets, MCP configs, backends)");
      process.exitCode = 2;
    } else {
      const { inspectService } = await import("./service-installer.js");
      const { collectDoctorReport, formatDoctorReport } = await import("./doctor.js");
      const { checkAgendLoginPath } = await import("./agend-login-path.js");
      const loginPath = installPrefixOf(packageDir) ? await checkAgendLoginPath(join(packageDir, "launcher", "agend")) : null;
      const report = await collectDoctorReport(DATA_DIR, inspectService(), { loginPath: typeof loginPath === "object" ? loginPath : null });
      console.log(formatDoctorReport(report));
      if (report.errors > 0) process.exitCode = 1;
    }
  });

async function doctorMcp(): Promise<void> {
  const { execSync } = await import("node:child_process");
  const net = await import("node:net");

  const fleetYamlPath = join(DATA_DIR, "fleet.yaml");
  if (!existsSync(fleetYamlPath)) {
    console.error("  fleet.yaml not found at " + fleetYamlPath);
    process.exit(1);
  }
  const fleet = loadYamlKeepingIds(readFileSync(fleetYamlPath, "utf-8")) as any;
  const instances: Record<string, any> = fleet?.instances ?? {};
  const names = Object.keys(instances);

  let errors = 0, warnings = 0, healthy = 0;
  const ok = (msg: string) => { healthy++; console.log(`  \x1b[32m✓\x1b[0m ${msg}`); };
  const fail = (msg: string) => { errors++; console.log(`  \x1b[31m✗\x1b[0m ${msg}`); };
  const warn = (msg: string) => { warnings++; console.log(`  \x1b[33m⚠\x1b[0m ${msg}`); };

  console.log(`\n  \x1b[1mMCP Health Check (${names.length} instances)\x1b[0m\n`);

  // Detect duplicate working_directories
  const dirMap = new Map<string, string[]>();
  for (const [name, cfg] of Object.entries(instances) as [string, any][]) {
    const dir = cfg.working_directory ?? cfg.directory;
    if (dir) {
      if (!dirMap.has(dir)) dirMap.set(dir, []);
      dirMap.get(dir)!.push(name);
    }
  }

  for (const name of names) {
    const cfg = instances[name] as any;
    const dir = cfg.working_directory ?? cfg.directory;
    const backend = cfg.backend ?? fleet?.defaults?.backend ?? "claude-code";
    const issues: string[] = [];
    const suggestions: string[] = [];

    // 1. IPC socket check
    const sockPath = join(DATA_DIR, "instances", name, "channel.sock");
    let ipcOk = false;
    if (existsSync(sockPath)) {
      ipcOk = await new Promise<boolean>((resolve) => {
        const client = net.connect(sockPath);
        const timeout = setTimeout(() => { client.destroy(); resolve(false); }, 1000);
        client.on("connect", () => { clearTimeout(timeout); client.destroy(); resolve(true); });
        client.on("error", () => { clearTimeout(timeout); resolve(false); });
      });
    }
    if (!ipcOk) {
      issues.push("IPC ✗ (socket not responding)");
      suggestions.push("agend restart");
    }

    // 2. MCP config check
    let mcpOk = false;
    if (dir) {
      let mcpPaths: string[] = [];
      if (backend === "claude-code") mcpPaths = [join(dir, ".claude", "mcp.json"), join(dir, ".mcp.json")];
      else if (backend === "kiro-cli") mcpPaths = [join(dir, ".kiro", "settings", "mcp.json")];
      else mcpPaths = [join(dir, ".mcp.json")];

      for (const mp of mcpPaths) {
        if (existsSync(mp)) {
          try {
            const mcpCfg = JSON.parse(readFileSync(mp, "utf-8"));
            const servers = mcpCfg.mcpServers ?? mcpCfg;
            for (const [, srv] of Object.entries(servers) as [string, any][]) {
              const args: string[] = srv.args ?? [];
              const serverJs = args.find((a: string) => a.includes("mcp-server"));
              if (serverJs && existsSync(serverJs)) { mcpOk = true; break; }
              if (serverJs && !existsSync(serverJs)) {
                issues.push(`MCP config ✗ (server.js not found: ${serverJs})`);
                suggestions.push("npm update -g @songsid/agend");
              }
            }
          } catch { /* parse error */ }
          if (mcpOk) break;
        }
      }
    }

    // 3. Duplicate working_directory
    let dupWarn = false;
    if (dir && dirMap.get(dir)!.length > 1) {
      const others = dirMap.get(dir)!.filter(n => n !== name);
      if (others.length > 0) {
        dupWarn = true;
        warn(`${name.padEnd(24)} Duplicate working_directory with ${others.join(", ")}`);
        console.log(`    → Use --branch to create separate worktrees`);
      }
    }

    // Output
    if (issues.length === 0 && !dupWarn) {
      const parts = [`IPC ${ipcOk ? "✓" : "—"}`];
      if (mcpOk) parts.push("MCP config ✓");
      ok(`${name.padEnd(24)} ${parts.join("  ")}`);
    } else if (!dupWarn) {
      fail(`${name.padEnd(24)} ${issues.join("  ")}`);
      for (const s of suggestions) console.log(`    → ${s}`);
    }
  }

  // Backend PATH check
  console.log(`\n  \x1b[1mBackend PATH\x1b[0m\n`);
  const backendsUsed = new Set<string>();
  for (const cfg of Object.values(instances) as any[]) {
    backendsUsed.add(cfg.backend ?? fleet?.defaults?.backend ?? "claude-code");
  }
  const binaryMap: Record<string, string> = {
    "claude-code": "claude", "codex": "codex",
    "opencode": "opencode", "kiro-cli": "kiro-cli", "antigravity": "agy",
  };
  for (const b of backendsUsed) {
    if (b === "opencode2") {
      const { diagnoseOpenCode2 } = await import("./backend/opencode2-probe.js");
      const { status, detail } = await diagnoseOpenCode2();
      ({ ok, warn, error: fail })[status](`opencode2                ${detail}`);
      continue;
    }
    const bin = binaryMap[b] ?? b;
    try {
      const which = execSync(`which ${bin}`, { stdio: "pipe" }).toString().trim();
      ok(`${bin.padEnd(24)} ${which}`);
    } catch {
      fail(`${bin.padEnd(24)} not found in PATH`);
    }
  }

  const total = healthy + errors + warnings;
  console.log(`\n  Summary: ${healthy}/${total} healthy, ${errors} error(s), ${warnings} warning(s)\n`);
}

// Removed with gemini-cli (#1280): it only ever pre-trusted Gemini CLI folders. Kept, hidden, so the old command
// says what happened instead of failing as an unknown command.
backend
  .command("trust", { hidden: true })
  .argument("[args...]")
  .action(() => {
    console.error("  `agend backend trust` was removed with the gemini-cli backend in AgEnD 2.1.12. The other backends skip their trust dialogs themselves; for Gemini models set `backend: antigravity`.");
    process.exit(1);
  });

// === Topic commands ===
const topic = program.command("topic").description("Topic binding management");

topic
  .command("list")
  .description("List topic bindings")
  .action(async () => {
    const { loadFleetConfig } = await import("./config.js");
    const config = loadFleetConfig(FLEET_CONFIG_PATH);
    let found = false;
    for (const [name, inst] of Object.entries(config.instances)) {
      if (inst.topic_id != null) {
        console.log(`${name} \u2192 topic #${inst.topic_id}`);
        found = true;
      }
    }
    if (!found) {
      console.log("No topic bindings configured");
    }
  });

topic
  .command("bind")
  .description("Bind an instance to a topic")
  .argument("<instance>", "Instance name")
  .argument("<topic-id>", "Topic ID")
  .action(async (instance: string, topicId: string) => {
    const { loadFleetConfig } = await import("./config.js");
    const { applyFleetYamlPatches } = await import("./fleet-yaml-patch.js");

    const config = loadFleetConfig(FLEET_CONFIG_PATH);
    if (!config.instances[instance]) {
      console.error(`Instance "${instance}" not found in fleet config`);
      process.exit(1);
    }
    holdStateLease("topic");
    applyFleetYamlPatches(FLEET_CONFIG_PATH, [{ path: ["instances", instance, "topic_id"], value: topicId }]);
    console.log(`Bound ${instance} \u2192 topic #${topicId}`);
  });

topic
  .command("unbind")
  .description("Unbind an instance from its topic")
  .argument("<instance>", "Instance name")
  .action(async (instance: string) => {
    const { loadFleetConfig } = await import("./config.js");
    const { applyFleetYamlPatches } = await import("./fleet-yaml-patch.js");

    const config = loadFleetConfig(FLEET_CONFIG_PATH);
    if (!config.instances[instance]) {
      console.error(`Instance "${instance}" not found in fleet config`);
      process.exit(1);
    }
    holdStateLease("topic");
    applyFleetYamlPatches(FLEET_CONFIG_PATH, [{ path: ["instances", instance, "topic_id"], remove: true }]);
    console.log(`Unbound ${instance} from topic`);
  });

// === Access commands ===
const access = program
  .command("access")
  .description("Access control for instances");

async function resolveAccessPath(instance: string): Promise<string> {
  const { loadFleetConfig } = await import("./config.js");
  const { resolveAccessPathFromConfig } = await import("./access-path.js");
  const config = loadFleetConfig(FLEET_CONFIG_PATH);
  const inst = config.instances[instance];
  return resolveAccessPathFromConfig(DATA_DIR, instance, config.channel);
}

access
  .command("lock")
  .description("Lock instance access")
  .argument("<instance>", "Instance name")
  .action(async (instance: string) => {
    const { AccessManager } = await import("./channel/access-manager.js");
    const instanceDir = join(DATA_DIR, "instances", instance);
    if (!existsSync(instanceDir)) {
      console.error(`Instance "${instance}" not found`);
      process.exit(1);
    }
    const statePath = await resolveAccessPath(instance);
    const am = new AccessManager({ mode: "locked", allowed_users: [], max_pending_codes: 5, code_expiry_minutes: 10 }, statePath);
    am.setMode("locked");
    console.log(`${instance}: locked`);
  });

access
  .command("unlock")
  .description("Use the saved allowlist (legacy pairing mode)")
  .argument("<instance>", "Instance name")
  .action(async (instance: string) => {
    const { AccessManager } = await import("./channel/access-manager.js");
    const instanceDir = join(DATA_DIR, "instances", instance);
    if (!existsSync(instanceDir)) {
      console.error(`Instance "${instance}" not found`);
      process.exit(1);
    }
    const statePath = await resolveAccessPath(instance);
    const am = new AccessManager({ mode: "pairing", allowed_users: [], max_pending_codes: 5, code_expiry_minutes: 10 }, statePath);
    am.setMode("pairing");
    console.log(`${instance}: unlocked`);
  });

access
  .command("list")
  .description("List allowed users for an instance")
  .argument("<instance>", "Instance name")
  .action(async (instance: string) => {
    const { AccessManager } = await import("./channel/access-manager.js");
    const instanceDir = join(DATA_DIR, "instances", instance);
    if (!existsSync(instanceDir)) {
      console.error(`Instance "${instance}" not found`);
      process.exit(1);
    }
    const statePath = await resolveAccessPath(instance);
    const am = new AccessManager({ mode: "pairing", allowed_users: [], max_pending_codes: 5, code_expiry_minutes: 10 }, statePath);
    const users = am.getAllowedUsers();
    if (users.length === 0) {
      console.log(`${instance}: no allowed users`);
    } else {
      console.log(`${instance} allowed users:`);
      for (const uid of users) {
        console.log(`  - ${uid}`);
      }
    }
  });

access
  .command("remove")
  .description("Remove a user from allowed list")
  .argument("<instance>", "Instance name")
  .argument("<user-id>", "User ID to remove")
  .action(async (instance: string, userId: string) => {
    const { AccessManager } = await import("./channel/access-manager.js");
    const instanceDir = join(DATA_DIR, "instances", instance);
    if (!existsSync(instanceDir)) {
      console.error(`Instance "${instance}" not found`);
      process.exit(1);
    }
    const statePath = await resolveAccessPath(instance);
    const am = new AccessManager({ mode: "pairing", allowed_users: [], max_pending_codes: 5, code_expiry_minutes: 10 }, statePath);
    am.removeUser(userId);
    console.log(`${instance}: removed user ${userId}`);
  });

// === Update + Reload ===
program
  .command("update")
  .description("Update AgEnD to the selected release and restart the fleet service")
  .option("--forced-check <table.json>", t("compat.preview.help"))
  .option("--version <ver>", "Specific version to install")
  .option("--alpha", "Install from the alpha channel (the default when an alpha is installed)")
  .option("--beta", "Install from the beta channel (the default when a beta is installed)")
  .option("--stable", "Install from the stable channel, even from a beta install (may go back a version)")
  .option("--force", "Force reinstall and restart even when already up to date")
  .option("-y, --yes", "Confirm when run from a fleet agent session (this affects every instance)")
  // S-261: shown now the transaction is on. --clear stays out of the list: --resolve names it, with the exact argument, when it applies.
  .option("--resolve", "Show an interrupted or stuck update and what to do next")
  .addOption(new Option("--clear <attempt-or-path>", "With --resolve: clear a manual-recovery attempt (its id) or an unreadable journal (its path), once put right").hideHelp())
  .option("--recover", "Recover an interrupted update whose updater is gone")
  .addOption(new Option("--go-back <attempt>", "Go back to the version before a committed update (Settings → Version offers it)").hideHelp())
  .action(async (opts: { forcedCheck?: string; version?: string; alpha?: boolean; beta?: boolean; stable?: boolean; force?: boolean; yes?: boolean; resolve?: boolean; clear?: string; recover?: boolean; goBack?: string }) => {
    if (opts.forcedCheck !== undefined) {
      const { forcedCheck } = await import("./forced-check.js");
      try { console.log((await forcedCheck(opts.forcedCheck, pkgVersion)).join("\n")); }
      catch (error) { console.error((error as Error).message); process.exitCode = 1; }
      return;
    }
    // S-327: Go back acts on a committed attempt's retained artifacts only (no npm); it stops and restarts the fleet.
    if (opts.goBack !== undefined) {
      if (opts.version || opts.alpha || opts.beta || opts.stable || opts.force || opts.resolve || opts.recover || opts.clear !== undefined) {
        console.error("  --go-back takes no other update option.");
        process.exitCode = 1;
        return;
      }
      if (!gateFleetControl(DATA_DIR, "update", { yes: opts.yes })) process.exit(1);
      if (process.env.AGEND_UPDATE_TX !== "1") {
        console.error(getLocale() === "zh-TW" ? "預設的更新方式不提供退回。" : "The default updater doesn't offer Go back.");
        process.exitCode = 1;
        return;
      }
      await goBackFromCli(opts.goBack);
      return;
    }
    // M-3770 part 6: --resolve / --recover act on the update journal only; nothing is installed.
    if (opts.resolve || opts.recover || opts.clear !== undefined) {
      // Clearing or recovering changes the journal and the service: from a fleet agent's session only with --yes.
      if ((opts.recover || opts.clear !== undefined) && !gateFleetControl(DATA_DIR, "update", { yes: opts.yes })) process.exit(1);
      await resolveOrRecover(opts);
      return;
    }
    if ([opts.alpha, opts.beta, opts.stable].filter(Boolean).length > 1) {
      console.error("  --alpha, --beta and --stable choose different channels; pass one.");
      process.exit(1);
    }
    if (!gateFleetControl(DATA_DIR, "update", { yes: opts.yes })) process.exit(1);
    // #1871: on launchd the activation boots out the fleet this agent session runs in; the update must outlive that.
    {
      const { getServicePath, getSystemServicePath, detectPlatform } = await import("./service-installer.js");
      // Fable #5177: the hand-off copies process.env, which no longer carries a launch's receipt (taken at load), so a
      // receipt-bearing launch never hands off — its outcomes would land nowhere. (Only a typed update from an agent pane hands off.)
      if (UPDATE_LAUNCH.receipt === undefined && detectPlatform() === "macos" && !getSystemServicePath() && getServicePath() && await handOffLaunchdActivation("update")) return;
    }
    // Prism #5177 (rounds 3–4): the home update lock, taken now — after launchd's hand-off, so the detached updater that acts
    // is the one that takes it — and held until this command exits; the journal is read under it. An open or unresolved
    // attempt refuses here, before anything else runs, and none can open while this update runs. Every shared record write
    // below happens under it (sharedWrite). --resolve / --recover (above) stay open.
    {
      const why = takeHome("agend update", installPrefixOf(fileURLToPath(new URL("..", import.meta.url))));
      if (why) { refuseUpdate(why); return; }
    }
    const { spawnSync } = await import("node:child_process");
    // M-2858: every step below runs bare `npm`. With none on this PATH (a service or a runtime that ships Node alone —
    // AgEnD's bundled Node has no npm), find the npm that manages THIS install (#3440's proof: its global root is the
    // running package's own) and put its directory first, for this process and every npm and installer it starts; none
    // → stop before anything is asked or changed, and say what to do.
    {
      const { npmForUpdate } = await import("./update-dispatch.js");
      const found = await npmForUpdate();
      if (!found.ok) {
        console.error(`\n  ✗ ${t("update.terminal.notUpdatedWhy", found.reason)}\n`);
        failUpdateRecord(`Not updated: ${found.reason}`);
        process.exitCode = 1;
        return;
      }
      if (found.path !== null) {
        process.env.PATH = found.path;
        console.log(`  npm is not on PATH; using the npm that manages this install (${found.npmDir}).`);
      }
    }
    // M-2797: from here on, every npm this update starts (the version lookup, the preflight, the release's own installer
    // and its `npm install -g`) gives up on a silent connection instead of waiting minutes per try — set once, in this
    // process's environment, for each key nobody set (a person's .npmrc, variable or flag is kept, whatever its value).
    {
      const { applyUpdateAllowScripts, applyUpdateNpmBounds, npmConfigQuery, parseNpmConfigLs, registryStop, scriptsIgnoredStop, updateRegistry, updateScriptsIgnored } = await import("./update-npm-env.js");
      const listed = spawnSync("npm", npmConfigQuery(), { encoding: "utf-8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] });
      const explicit = listed.status === 0 ? parseNpmConfigLs(listed.stdout ?? "") : null;
      // M-3805: npm set to skip install scripts would install a release that cannot start: stop before anything changes.
      if (updateScriptsIgnored(process.env, explicit)) {
        const stop = scriptsIgnoredStop();
        console.error(`\n${stop}\n`); failUpdateRecord(stop.trim()); process.exitCode = 1; return;
      }
      applyUpdateNpmBounds(process.env, explicit);
      applyUpdateAllowScripts(process.env, explicit);   // M-3805: npm 12 runs AgEnD's install scripts only when allowed
      // With the network gone npm answers the version lookup from its stale cache, and the install then fails as a version
      // that does not exist. Ask the registry AgEnD comes from (the @songsid scope's, never a cache) first: unreachable →
      // stop here, nothing changed. Its config unreadable: nothing is asked, the update goes on as before.
      const registry = updateRegistry(explicit);
      const stop = registry ? registryStop(spawnSync("npm", ["ping", "--registry", registry], { encoding: "utf-8", timeout: 120_000, stdio: ["ignore", "ignore", "pipe"] })) : null;
      if (stop) { console.error(`\n${stop}\n`); failUpdateRecord(stop.trim()); process.exitCode = 1; return; }
    }
    // The channel follows the version being replaced — this CLI's own package — so an alpha or beta stays on its channel.
    const tag = getUpdateSelector(opts, pkgVersion);
    const looked = lookupTargetVersion(tag);
    // Only a strict SemVer answer counts as the version this update is about; anything else is "unknown".
    const targetVersion = looked !== null && isExactVersion(looked) ? looked.trim().replace(/^v/i, "") : null;
    // Install exactly the version checked below: a dist-tag is a moving alias, and could point somewhere older
    // by the time npm resolves it. Unknown target: the tag, as before.
    const pkg = `@songsid/agend@${targetVersion ?? tag}`;

    const ownerRefusal = fleetServiceOwner.updateRefusal(DATA_DIR, { locale: getLocale() });
    if (ownerRefusal) {
      console.error(ownerRefusal);
      failUpdateRecord(ownerRefusal);
      process.exitCode = 1;
      return;
    }

    // The restart stage, shared by a real update and by the stale-fleet case.
    const restartFleetForUpdate = (command: string, args: string[], version: string): "restarted" | "pending" | "failed" => {
      console.log(`  ${t("update.terminal.restarting")}`);
      sharedWrite("the restart", () => setUpdateProgressStage(DATA_DIR, "stopping", { version }));
      // `agend restart` may synchronously wait for a Type=notify service to finish
      // a multi-minute stop/start and send READY=1. Keep this parent wrapper alive
      // longer than the restart command's own bounded wait.
      const restartResult = spawnSync(command, [...args, "restart"], {
        encoding: "utf-8",
        timeout: SYSTEMD_RESTART_TIMEOUT_MS + 60_000,
        stdio: "inherit",
        // This update was already confirmed (or interactive); its own restart is
        // part of it, not a second command for the agent-session guard.
        // M-2797 (Fable #3544 F1): without the update's own npm bounds — the fleet it starts outlives the update.
        env: withOrigin("agend-update", withoutUpdateNpmBounds(process.env)),
      });
      const restartOutcome = reportUpdateRestart(restartResult.status);
      // "pending": systemd is still running the restart job; the replacement fleet settles the marker.
      if (restartOutcome === "failed") {
        // No new fleet is coming up to clear the marker — do it here, or the next
        // 15 minutes of genuine crashes would go unreported.
        failUpdateRecord("fleet restart failed");
        process.exitCode = 1;
      }
      if (restartOutcome === "pending") process.exitCode = 75;
      return restartOutcome;
    };

    const nvmSh = join(homedir(), ".nvm", "nvm.sh");
    /**
     * Activate a VERIFIED install (#1449 review), on both the update path and the already-installed retry: refresh the
     * service through the verified binary, require the authoritative service definition to start code from the
     * verified package, then restart through the verified binary — never through whatever invoked this command
     * (process.argv[1] may be another checkout). A failed target check leaves the running fleet alone.
     */
    const activateVerified = async (verified: { agendPath: string; version: string; dir: string; bin: string; entry: string; node: string; rollback?: { root: string; prefix: string; preimage: import("./package-preimage.js").PackagePreimage | null }; retireSystemCopy?: true; npmPath?: string }, viaNvm: boolean): Promise<void> => {
      const { newAgendInvocation, retireSystemCopy, activationSettled } = await import("./update-install.js");
      // What the restart came to — carried, never inferred from the exit code (pending ≠ restarted).
      let restartResult: "restarted" | "pending" | "failed" | null = null;
      const { activateService, systemdPeerBus } = await import("./service-activation.js");
      const { getServicePath, getSystemServicePath, detectPlatform } = await import("./service-installer.js");
      const { accessSync, constants } = await import("node:fs");
      const newAgend = newAgendInvocation({ viaNvm, nvmSh }, verified.agendPath);
      // The authoritative manager, chosen as `agend restart` chooses: system unit > user unit / launchd plist > none.
      const systemUnit = getSystemServicePath();
      const ownService = systemUnit ? null : getServicePath();
      const manager = systemUnit ? { kind: "systemd" as const, unit: "agend", user: false, unitPath: systemUnit }
        : ownService && detectPlatform() === "macos" ? { kind: "launchd" as const, label: "com.agend.fleet", plistPath: ownService, domain: launchdServiceDomain() }
        : ownService ? { kind: "systemd" as const, unit: "com.agend.fleet", user: true, unitPath: ownService }
        : { kind: "detached" as const };
      // C6: a failure before the fleet runs the new install puts the previous package back too (taken before npm).
      const { restorePackagePreimage, prunePreimages } = await import("./package-preimage.js");
      const rollback = verified.rollback;
      const restoreChecked = rollback?.preimage ? () => {
        const back = restorePackagePreimage(rollback.root, rollback.prefix, rollback.preimage!);
        return { ok: back.ok, message: back.ok ? `The previous package (v${rollback.preimage!.version}) is back in place` : `The previous package could NOT be put back: ${back.reason}` };
      } : undefined;
      const restorePackage = restoreChecked ? () => restoreChecked().message : undefined;
      const capture = (command: string, args: string[]) => {
        const result = spawnSync(command, args, { encoding: "utf-8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
        return { status: result.status, signal: result.signal, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
      };
      // #1660: the retire outcome lands after this process's restart returns —
      // after the new fleet may have consumed this receipt. Capture it now so
      // the cleanup write later can prove it still owns the marker (checklist
      // 3/5). A missed capture only skips the marker write; retire still runs.
      let cleanupReceipt: UpdateReceipt | null = null;
      // #2264 review: the old system copy is retired only for a confirmed 2.1-era layout — the copy this updater runs
      // from is a 2.1.x release (2.1's updater left it there). Never from "nvm" or "root" alone: a 2.2+ copy stays.
      if (verified.retireSystemCopy && !/^2\.1\./.test(pkgVersion)) {
        console.log(t("cli.system_install_kept", pkgVersion));
        delete verified.retireSystemCopy;
      }
      if (verified.retireSystemCopy) {
        try {
          const { markCleanupPending } = await import("./update-marker.js");
          cleanupReceipt = markCleanupPending(DATA_DIR);
        } catch { /* no receipt: retire still runs, the marker write is skipped */ }
      }
      const outcome = activateService(manager, verified, {
        run: capture,
        readFile: path => { try { return readFileSync(path, "utf-8"); } catch { return null; } },
        writeFile: (path, content) => writeFileSync(path, content),
        realpath: path => { try { return realpathSync(path); } catch { return null; } },
        readFirstLine: path => { try { return readFileSync(path, "utf-8").split("\n", 1)[0] ?? null; } catch { return null; } },
        isExecutable: path => { try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; } },
        // `agend install` activates by default; the update owns stop/start, so only the file is refreshed here. Only
        // an existing service is refreshed: a detached fleet's update never calls this (#1631).
        refresh: () => {
          const result = capture(newAgend.command, [...newAgend.args, "install", "--no-activate"]);
          if (result.status === 0) console.log(`  ✓ ${t("update.terminal.serviceFile")}`);
          return result;
        },
        // Through the verified binary: never this process's code, which may be the old version or another checkout.
        restart: () => {
          // The completion script embeds this version's subcommand names; --refresh only rewrites existing artifacts.
          try { spawnSync(newAgend.command, [...newAgend.args, "completion", "install", "--refresh"], { encoding: "utf-8", timeout: 15_000, stdio: "ignore" }); } catch { /* cosmetic */ }
          restartResult = restartFleetForUpdate(newAgend.command, newAgend.args, verified.version);
          return restartResult;
        },
        log: message => console.log(message),
        restorePackage,
        systemdRecovery: restoreChecked ? { restorePackage: restoreChecked } : undefined,
        peerBus: systemdPeerBus,
      });
      // Settled: after a success only this transition's preimage is kept (for a repair); a failure consumed it.
      if (activationSettled(outcome, restartResult) && rollback) prunePreimages(rollback.prefix, rollback.preimage);
      // nvm transition: the old system copy is what the previous service ran. Only once the fleet POSITIVELY runs the
      // new install (activationSettled) is it removed; pending, failed or refused, it stays, so the old unit still starts.
      if (verified.retireSystemCopy) {
        if (activationSettled(outcome, restartResult)) {
          // #1735: the old copy is the package this updater runs from (the nvm route is taken because its prefix is not
          // writable); the warning names it.
          const oldCopyDir = (() => { try { return realpathSync(dirname(__dirname)); } catch { return undefined; } })();
          const retireResult = retireSystemCopy({ run: (command, args) => capture(command, args), log: message => console.log(message) }, verified.npmPath, oldCopyDir);
          // The marker write proves the pre-restart receipt still owns the
          // marker: refused when it is gone or belongs to another operation.
          const recordCleanup = async (result: { warning?: string; cleanupCommand?: string } | null): Promise<void> => {
            if (!cleanupReceipt) return;
            try {
              const { writeCleanupOutcome } = await import("./update-marker.js");
              sharedWrite("the cleanup outcome", () => writeCleanupOutcome(DATA_DIR, cleanupReceipt, result));
            } catch { /* receipt unverifiable: retire already ran; stdout stands */ }
          };
          if (!retireResult.ok) {
            console.error(`  ✗ ${t("update.terminal.oldNotRemoved", retireResult.reason)}`);
            process.exitCode = 1;
            // Resolve the pending flag so no watch waits out the max age.
            await recordCleanup(null);
          } else if (retireResult.warning) {
            // #1660: cleanup only — the new version runs. Exit 0; the single
            // print lives here (retireSystemCopy stays silent, P3-1).
            console.log(`  ⚠️  ${retireResult.warning}`
              + (retireResult.cleanupCommand ? `\n  $ ${retireResult.cleanupCommand}` : ""));
            await recordCleanup({ warning: retireResult.warning, cleanupCommand: retireResult.cleanupCommand });
          } else {
            await recordCleanup(null);
          }
        } else {
          console.log(`  ${t("update.terminal.oldKept")}`);
        }
      }
      // The refresh above (`install --no-activate`) records a launchd plan; this activation consumed it. Compare-and-
      // delete so a newer plan published during the slow bootout is left (#2376 / #2439).
      if (manager.kind === "launchd") {
        const { consumeCarriedOutPlan } = await import("./service-plan.js");
        consumeCarriedOutPlan(DATA_DIR, `${launchdServiceDomain()}/com.agend.fleet`, planDeps());
      }
      // #1853: in a WSL terminal without the Windows desktop shortcuts, say once how to make them (never makes them).
      if (outcome.ok) await import("./windows-shortcuts.js").then(m => m.printUpdateShortcutsHint(DATA_DIR)).catch(() => { /* a hint never fails an update */ });
      if (outcome.ok && outcome.via === "launchd-activation") {
        console.log(`  ✓ ${t("update.terminal.launchdRestarted")}`);
        // The new fleet clears the update marker once it is up.
        return;
      }
      if (!outcome.ok) {
        if (outcome.pending) {
          console.log(outcome.message);
          process.exitCode = 75;
          return;
        }
        console.error(outcome.message);
        failUpdateRecord(outcome.message.trim());
        process.exitCode = 1;
      }
    };

    if (shouldSkipUpdate(pkgVersion, targetVersion, opts.force)) {
      // Installed already — but is the running fleet? An update whose restart
      // failed leaves the old process running against the new files (#1113
      // hotfix); "already up to date" must not leave it there.
      let fleetPid: number | null = null;
      try { fleetPid = Number.parseInt(readFileSync(join(DATA_DIR, "fleet.pid"), "utf-8").trim(), 10) || null; } catch { /* not running */ }
      let installedAtMs = Number.NaN;
      // When this code landed on disk: npm writes the package's files at install.
      try { installedAtMs = statSync(fileURLToPath(import.meta.url)).mtimeMs; } catch { /* unknown */ }
      // The earlier update may have stopped exactly because this install failed verification (#1449 review): a
      // second `agend update` must not restart onto it — nor call it up to date — unchecked.
      const verifyInstalled = async () => {
        const { verifyInstalledPackage } = await import("./update-install.js");
        const verified = verifyInstalledPackage(
          { pkg: `@songsid/agend@${pkgVersion}`, targetVersion: pkgVersion, viaNvm: false, nvmSh },
          {
            run: (command, args, options = {}) => {
              const result = spawnSync(command, args, { encoding: "utf-8", timeout: options.timeoutMs, stdio: ["ignore", "pipe", "pipe"], ...(options.cwd ? { cwd: options.cwd } : {}) });
              return { status: result.status, signal: result.signal, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
            },
            log: message => console.log(message),
          },
        );
        if (!verified.ok) {
          const message = `${verified.message}\n  Not restarting the fleet onto it. Reinstall a working version: npm install -g --allow-scripts=@songsid/agend @songsid/agend@<version>`;
          console.error(message);
          failUpdateRecord(message.trim());
          process.exitCode = 1;
        }
        return verified;
      };
      if (runningFleetPredatesInstall({
        pid: fleetPid,
        installedAtMs,
        processStartMs: pid => processStartMs(pid),
        isFleetProcess: pid => isFleetStartCommandLine(readProcessCommandLine(pid)),
      })) {
        console.log(`\n  ${t("update.terminal.newer", pkgVersion)}`);
        const verified = await verifyInstalled();
        if (!verified.ok) return;
        console.log(`  ✓ ${t("update.terminal.verified", pkgVersion)}\n`);
        // Prism #5177: the restart acts only under the home update lock for this install (held since the command began).
        const held = takeHome(`restart onto @songsid/agend@${pkgVersion}`, installPrefixOf(fileURLToPath(new URL("..", import.meta.url))));
        if (held) { refuseUpdate(held); return; }
        markOwnUpdate();
        await activateVerified(verified, false);
        return;
      }
      // #1829 ⑥: installed, but no fleet runs (a restart that never finished, a stopped service): not "up to date".
      // Verified first, then the exact next step — never started from here, so nothing bypasses `agend start`'s checks.
      // Only a fleet.pid that is missing, or names a pid proven gone / not a fleet, says so (review: unreadable,
      // empty or malformed is unknown, and keeps the old answer).
      const pidEvidence = readFleetPidEvidence(join(DATA_DIR, "fleet.pid"));
      if (pidEvidence.kind !== "unknown" && fleetProvenStopped({
        pid: pidEvidence.kind === "valid" ? pidEvidence.pid : null,
        alive: pid => pidAlive(pid),
        commandLine: pid => readProcessCommandLine(pid),
        isFleetProcess: line => isFleetStartCommandLine(line),
      })) {
        const verified = await verifyInstalled();
        if (!verified.ok) return;
        console.error(`\n  ✗ AgEnD v${pkgVersion} is installed but the fleet is not running — run: agend start\n`);
        process.exitCode = 1;
        return;
      }
      console.log(`\n  ✓ ${t("update.terminal.upToDate", pkgVersion)}\n`);
      updateRecordOutcome("complete", { version: pkgVersion });   // Prism #5177: this launch's own record only
      await import("./windows-shortcuts.js").then(m => m.printUpdateShortcutsHint(DATA_DIR)).catch(() => { /* a hint never fails an update */ });
      return;
    }

    if (isUnrequestedDowngrade(pkgVersion, targetVersion, opts)) {
      const message = downgradeRefusal(pkgVersion, tag, targetVersion!);
      console.error(`\n  ✗ ${message}\n`);
      // A chat-started /update is waiting on this: say why it stops here.
      failUpdateRecord(message);
      process.exitCode = 1;
      return;
    }

    // M-5523: an older version asked for by name can't read the agents' secrets: said before anything is touched.
    // Without one exact answer (the lookup failed, or `2.4` matches several), npm is handed what was asked for (`pkg`
    // above), so that is judged.
    const goingTo = targetVersion ?? opts.version;
    if (goingTo && !await olderSecretsOk(goingTo, opts.yes)) { failUpdateRecord(t("older.secrets.stayed")); return; }

    // Check before any wait and again under the home lock on each install path.
    const { linuxInstallRefusal } = await import("./linux-runtime-downgrade.js");
    const checkLinux = () => linuxInstallRefusal(DATA_DIR, pkgVersion, targetVersion);
    const linuxRefusal = checkLinux();
    if (linuxRefusal) {
      console.error(linuxRefusal);
      failUpdateRecord(linuxRefusal);
      process.exitCode = 1;
      return;
    }

    // ── Check if npm global needs sudo (read-only; decides the nvm path the preflight judges) ──
    let needsSudo = false;
    let npmPrefixFound: string | null = null;                                                      // M-3770 Phase 2's prefix
    try {
      // M-3806: for a UUID in the path, `npm config get prefix` refuses (npm 10–12): read `npm prefix -g`, which npm
      // 11/12 print with `***`; that is asked the way npm tells a child, from the filesystem root (Fable #4526 F2).
      // No answer at all: as before, assume no sudo.
      const quiet = { encoding: "utf-8" as const, stdio: ["ignore", "pipe", "ignore"] as Array<"ignore" | "pipe"> };
      const said = (command: string, cwd?: string) => { try { return execSync(command, cwd ? { ...quiet, cwd } : quiet); } catch { return ""; } };
      let configured = said("npm config get prefix");
      if (!npmGlobalPrefix.lastLine(configured) || npmGlobalPrefix.masked(configured)) configured = said("npm prefix -g");
      const prefix = npmGlobalPrefix.resolve(configured, undefined,
        () => said(`npm ${npmGlobalPrefix.ASK.slice(0, 2).join(" ")} "${npmGlobalPrefix.ASK[2]}"`, npmGlobalPrefix.neutralCwd())).prefix;
      if (!prefix) throw new Error("npm did not say where it installs global packages");
      npmPrefixFound = prefix;
      const { accessSync, constants } = await import("node:fs");
      try { accessSync(prefix, constants.W_OK); } catch { needsSudo = true; }
    } catch { /* assume no sudo needed */ }

    // ── #1441 B: can the target run here, on the Node it will actually run on? ──
    // Read where the install runs (#1623 review): a direct install runs `npm` and the release's `node` from this
    // environment, so it is decided now, before anything is touched. An nvm install runs nvm's npm and Node 22, which
    // exist only once nvm has selected them: runUpdateInstall decides it there, before the lock and npm.
    const preflight = targetVersion ? await import("./update-preflight.js") : null;
    if (preflight && targetVersion && !needsSudo) {
      const verdict = preflight.preflightUpdate({
        run: (argv, timeoutMs) => {
          const r = spawnSync(argv[0]!, argv.slice(1), { encoding: "utf-8", timeout: timeoutMs, stdio: ["ignore", "pipe", "ignore"] });
          return { status: r.status, stdout: r.stdout ?? "" };
        },
        npm: "npm",
      }, pkg, targetVersion, "the `node` on PATH");
      if (verdict.kind === "refuse") {
        console.error(`\n${verdict.message}\n`);
        // A chat-started /update (Discord, Telegram, an agent) is waiting on this: the reason is its outcome.
        failUpdateRecord(`Not updated: ${verdict.summary}. Nothing was changed.`);
        process.exitCode = 1;
        return;
      }
      if (verdict.kind === "unknown") console.log(verdict.note);
    }

    let interruptedSaid: number | null = null;   // M-5314: how many working agents Phase 2 said it interrupts, if it got that far
    // ── M-3770 2.5: the update transaction (Phase 2), only where selection says so; Phase 1 below otherwise, unchanged ──
    // The journal comes first (Fable #4551 F1): an open or unresolved attempt refuses either updater. S-261: the switch is
    // opt-in with AGEND_UPDATE_TX=1. Otherwise there is no transaction metadata lookup and
    // no readiness run.
    {
      const phase = await import("./update-phase.js");
      const { readCurrent } = await import("./update-journal.js");
      const journal = readCurrent(DATA_DIR);
      const service = await transactionServiceOf();
      const switchedOn = process.env.AGEND_UPDATE_TX === "1";
      const runQuiet = (command: string, args: string[]) => { const r = spawnSync(command, args, { encoding: "utf-8", timeout: 60_000, stdio: ["ignore", "pipe", "ignore"] }); return { status: r.status, stdout: r.stdout ?? "" }; };
      // S-252: the readiness check is the running fleet's own (P2 and P3 judge the fleet, not this updater), or this
      // process's with no fleet on this home. Asked only with the switch on and a known target.
      let readiness: import("./update-selection-preflight.js").SelectionPreflight | null = null;
      // Prism #4854 r3: an unclaimed chat /update (the fleet marks it: the machine was busy, it had no progress message,
      // or its marker changed before the spawn) keeps today's updater — nothing is asked, marker or not. S-315: one that
      // claimed has the key instead, and is asked like a web press.
      if (switchedOn && targetVersion && !UPDATE_LAUNCH.chat) {
        const [sel, rd, { readFleetLockRecord }, { loadFleetConfig }] = await Promise.all([import("./update-selection-preflight.js"), import("./update-readiness.js"), import("./fleet-lock.js"), import("./config.js")]);
        let port = 19280;
        try { port = loadFleetConfig(FLEET_CONFIG_PATH).health_port ?? 19280; } catch { /* the default port */ }
        let token = "";
        try { token = readFileSync(join(DATA_DIR, "web.token"), "utf-8").trim(); } catch { /* no answer without it */ }
        readiness = await sel.selectionPreflight(targetVersion, {
          readLock: () => readFleetLockRecord(DATA_DIR),
          alive: pid => { try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; } },
          askFleet: target => sel.askFleetPreflight(port, token, target, fetch, 120_000, UPDATE_LAUNCH.key, heldHome?.token),
          // Fable #4854 R1: with no fleet, P3 judges the unit this update would start the new generation through.
          runLocal: opts => rd.runUpdatePreflight({ ...opts, noFleetUnit: service.kind === "systemd" && service.owned?.kind === "systemd"
            ? { manager: service.system ? "system" : "user", unit: service.owned.unit } : null }, { ...rd.defaultReadinessDeps(), home: DATA_DIR }),
        }, getLocale());
      }
      const choice = phase.selectUpdatePhase({
        switchedOn,
        preflightClass: readiness ? (await import("./update-selection-preflight.js")).selectionClass(readiness) : "stop",
        runningTx: phase.updateTxOf((() => { try { return JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf-8")); } catch { return null; } })()),
        targetTx: switchedOn && targetVersion ? phase.targetUpdateTx(runQuiet, "npm", "@songsid/agend", targetVersion) : 0,
        service: service.kind,
        systemUnit: service.system, root: (process.getuid?.() ?? 0) === 0,
        // S-261 gate (b): S-230's persisted mode; On or unreadable keeps today's updater.
        requestContext: switchedOn ? (await import("./update-request-context.js")).updateRequestContextMode(DATA_DIR) : "off",
        journal: journal.state,
        ...(journal.state === "open" || journal.state === "manual" ? { attempt: { id: journal.attempt.id, stage: journal.attempt.stage } } : {}),
      }, getLocale());
      // With the switch on, say why today's updater runs (a readiness check that had no answer says that too).
      if (switchedOn && "phase" in choice && choice.phase === 1) {
        const reason = UPDATE_LAUNCH.chat ? t("update.terminal.chat") : readiness?.source === "none" ? readiness.reason : choice.why;
        console.log(`  ℹ ${t("update.terminal.fallback", reason)}`);
        // M-4443: the readiness check is why (the first condition after the switch): name the checks that weren't ok.
        if (readiness && readiness.source !== "none" && readiness.preflight.class !== "self") {
          // Prism #5194: a diagnostic only — whatever it meets, it never stops the hand-off to the selected updater.
          try {
            const { preflightNotOkLines } = await import("./update-readiness.js");
            for (const line of preflightNotOkLines(readiness.preflight, t)) console.log(`    · ${line}`);
          } catch { /* the checks go unnamed; the update goes on */ }
        }
      }
      if ("refuse" in choice) { refuseUpdate(choice.why); return; }
      if (choice.phase === 2 && targetVersion && npmPrefixFound && !needsSudo) {
        const [{ runTransactionUpdate, phase2Words }, { realHostEnv }, { realHands }, { randomBytes }, { createRequire }] = await Promise.all([
          import("./update-phase2.js"), import("./update-host.js"), import("./update-recovery/recover.js"), import("node:crypto"), import("node:module")]);
        const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null; exists(pid: number): boolean };
        const processStart = admission.processStart(process.pid);
        if (!processStart) { console.error(`\n  ✗ ${t("update.terminal.notUpdated", t("update.terminal.why.start"))}\n`); process.exitCode = 1; return; }
        const ticks = admission.startTicks(process.pid), boot = admission.bootId();
        const self = { pid: process.pid, start: { processStart, ...(ticks !== null && boot !== null ? { startTicks: ticks, bootId: boot } : {}) } };
        const liveness = { processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId, exists: admission.exists };
        const hands = realHands(DATA_DIR), outside = await outsideHand(self, liveness);
        let installPrefix = npmPrefixFound;
        try { installPrefix = realpathSync(npmPrefixFound); } catch { /* the prefix lock says so */ }
        // S-312: the wait comes first, so the record isn't "in progress" (alerts held back, its 15 minutes running) for it.
        // M-5314: only an idle or automatic update waits for idle agents; a person's own start never does.
        const manual = !UPDATE_LAUNCH.waitIdle;
        const started = manual ? await startManualUpdate(true) : null;
        const waited = manual ? "go-on" : await waitForIdleFleetBeforeUpdate(true);
        if (started?.result === "not-ready") {
          console.error(`  ✗ ${t(NOT_UPDATED[started.why], targetVersion)}`);
          failUpdateRecord(`✗ ${tForLocale("en", NOT_UPDATED[started.why], targetVersion)}`);   // the record stays in English, as below
          process.exitCode = 1;
          return;
        }
        if (waited === "superseded" || started?.result === "superseded") {
          console.error(`  ✗ ${t("update.terminal.replaced")}`);
          process.exitCode = 1;
          return;
        }
        // The progress record keeps its original English error regardless of the terminal language.
        if (waited === "timeout") {
          console.error(`  ✗ ${t("update.terminal.timeout", targetVersion)}`);
          failUpdateRecord(`✗ Not updated to v${targetVersion}: the fleet isn't idle — nothing was changed.`);
          process.exitCode = 1;
          return;
        }
        const r = runTransactionUpdate({ home: DATA_DIR, target: { name: "@songsid/agend", version: targetVersion }, prefix: installPrefix, service: service.owned, cliEntry: canonicalCliEntry(), manual }, {
          host: realHostEnv(), liveness, self, hex8: () => randomBytes(4).toString("hex"), date: () => new Date(),
          lockDeps: { ...liveness, pid: process.pid, newToken: () => randomBytes(16).toString("hex"), now: () => new Date(), log: (message: string) => console.log(message) },
          installEnv: { run: (command, args, o) => { const x = spawnSync(command, args, { stdio: "inherit", env: o.env, cwd: o.cwd }); return { status: x.status, signal: x.signal }; } },
          proveWritersGone: () => hands.proveWritersGone({ updater: { pid: self.pid, start: self.start }, runner: null, helpers: [] }), outsidePrograms: outside,
          beforeHold: () => { if (started?.result === "go-on") { interruptedSaid = started.working; started.sayInterrupted?.(); } },
          waitHandedBack: done => hands.waitHandedBack(done),
          progress: stage => { sharedWrite(`the ${stage} stage`, () => setUpdateProgressStage(DATA_DIR, stage, stage === "downloading" || stage === "installed" ? { version: targetVersion } : stage === "stopping" ? { interrupted: interruptedSaid ?? 0 } : {})); },
          // Prism #5177: the record is written once the home lock is held and nothing stands in the way ("preparing" until the
          // barrier holds; S-252).
          homeHeld: () => markOwnUpdate({ writerBound: true }),
          // Prism #5177 (round 3): the home lock this command has held since it began (used when it names this prefix).
          ...(heldHome ? { heldHome: { installPrefix: heldHome.installPrefix, retarget: (prefix: string) => retargetHome(prefix) } } : {}),
          log: line => console.log(line),
        });
        // Prism #5177: an open or unresolved attempt found under the home lock stops here — never today's updater after it.
        if (!r.ran && r.terminal) { refuseUpdate(r.reason); return; }
        // Nothing opened (the install couldn't be proven, or a lock was refused) and every lock released: this host keeps
        // updating the way it does today (Fable part 5 (b)), and says why.
        // M-5321: a refusal is the person's to clear first; today's updater must not go on in its place.
        if (!r.ran && !r.refused) {
          console.log(`  ℹ ${t("update.terminal.cantRunHere", r.reason)}`);
        } else {
        const words = phase2Words(r, targetVersion);
        for (const line of words.lines) (words.exitCode ? console.error : console.log)(line);
        // A refresh warning travels with the completion (the chat's and the web's update receipt), with its command.
        // Prism #5177: the home lock is released by now — the outcome goes to this updater's own record only (a successor's
        // record, published meanwhile, is never written).
        updateRecordOutcome(words.exitCode ? "failed" : "complete", words.record !== null ? { error: words.record }
          : { version: targetVersion, ...(words.notice ? { warning: words.notice, ...(words.command ? { cleanupCommand: words.command } : {}) } : {}) });
        process.exitCode = words.exitCode;
        return;
        }
      }
    }

    // ── #2264: the target release installs itself ──
    // `agend update` only chooses the version; the install — repair, `npm install -g`, proof, service, restart, the
    // chat's progress — is that release's own installer (launcher/agend-install.cjs), fetched pinned by npm with its
    // integrity checks. So every update runs the NEWEST install logic, never this (possibly old) package's, and the
    // one-liner runs the same program. The code below this branch is the compatibility path, unchanged: for a prefix
    // that needs sudo (the nvm route), and for a target from before the installer.
    // Only a known target that ships the installer runs it: `npm exec --package <a release without agend-install>` would
    // run whatever agend-install PATH has (#2264 review). An older target, or one npm cannot describe, takes the
    // compatibility path below; `--target` makes any other installer refuse.
    const shipsInstaller = (): boolean => {
      const viewed = spawnSync("npm", ["view", pkg, "bin", "--json"], { encoding: "utf-8", timeout: 60_000, stdio: ["ignore", "pipe", "ignore"] });
      try {
        const parsed: unknown = JSON.parse(viewed.stdout || "null");
        const bin = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
        return viewed.status === 0 && !!bin && typeof bin === "object" && Object.hasOwn(bin, "agend-install");
      } catch { return false; }
    };
    const viaInstaller = !needsSudo && targetVersion !== null && shipsInstaller();
    if (!needsSudo && !viaInstaller) console.log(t("cli.no_own_installer", pkg));
    // M-5314: a person's own update says how many working agents it interrupts; an idle or automatic one has waited for them.
    const interrupted = UPDATE_LAUNCH.waitIdle ? 0 : interruptedSaid ?? await sayInterruptedAgents();
    if (viaInstaller) {
      // Prism #5177: the journal again, under the home update lock, before the target's own installer runs. Its prefix is
      // the one npm installs into, so the fleet it restarts is admitted under this hold.
      let installerPrefix: string | null = npmPrefixFound;
      try { if (npmPrefixFound) installerPrefix = realpathSync(npmPrefixFound); } catch { /* as found */ }
      const held = takeHome(pkg, installerPrefix) ?? checkLinux();
      if (held) { refuseUpdate(held); return; }
      console.log(readBackLine(`\n  Updating AgEnD v${pkgVersion} → v${targetVersion} (its own installer)...\n`, `\n  正在用新版的安裝程式，將 AgEnD 從 v${pkgVersion} 更新到 v${targetVersion}…\n`));
      markOwnUpdate();
      sharedWrite("its download", () => setUpdateProgressStage(DATA_DIR, "downloading", { version: targetVersion!, interrupted }));
      // AGEND_UPDATE_OWNER_PID: the marker this process just wrote is the installer's to carry on (and no one else's).
      // M-3812: from the filesystem (drive) root, never the folder `agend update` was started in. Inside a project npm
      // exec puts its node_modules/.bin first on PATH, and the installer would run on that project's own `node`. `pkg`
      // is a registry spec (an exact version), so it does not depend on the folder.
      const installer = spawnSync("npm", ["exec", "--yes", "--package", pkg, "--", "agend-install", "--upgrade", "--target", targetVersion!], {
        stdio: "inherit", cwd: parse(process.cwd()).root, env: { ...withOrigin("agend-update"), AGEND_UPDATE_OWNER_PID: String(process.pid) },
      });
      if (installer.status === 0 || installer.status === 75) { process.exitCode = installer.status ?? 0; return; }
      // The installer records its own failure; one that never started (npm could not fetch it) is recorded here.
      const progress = readUpdateProgress(DATA_DIR)?.progress;
      if (progress && progress.stage !== "failed" && progress.stage !== "complete") {
        failUpdateRecord(`the installer for ${pkg} did not run (npm exec exited ${installer.status ?? installer.signal ?? installer.error?.message}); nothing was changed`);
      }
      process.exitCode = installer.status || 1;
      return;
    }

    if (targetVersion) {
      console.log(readBackLine(`\n  Updating AgEnD v${pkgVersion} → v${targetVersion}...\n`, `\n  正在將 AgEnD 從 v${pkgVersion} 更新到 v${targetVersion}…\n`));
    } else {
      console.log(readBackLine(`\n  Updating AgEnD to ${tag}...\n`, `\n  正在將 AgEnD 更新到 ${tag}…\n`));
    }

    // Tell the running fleet that what happens next is planned. `npm install -g`
    // replaces the package directory underneath the live daemon — MCP servers
    // die, then the restart stops every instance — and without this marker the
    // old daemon reports each one as a crash. The new fleet deletes the marker
    // once it finishes starting; it also expires on its own, so an update that
    // dies here does not silence real alerts.
    // Prism #5177: the record is written in the install's lock below, once the home update lock is held and the journal is
    // read again under it — never over another updater's record. A failure before that lands only on this launch's receipt.
    const failUpdate = (message: string, record = message.trim()): never => {
      failUpdateRecord(record);
      console.error(message);
      process.exit(1);
    };

    if (needsSudo) {
      // ── nvm path: install without sudo ──
      if (!existsSync(nvmSh)) {
        console.log(`  ${t("update.terminal.nvm")}`);
        try {
          execSync("curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash", { stdio: "inherit" });
        } catch {
          const link = "https://github.com/nvm-sh/nvm";
          failUpdate(`  ${t("update.terminal.nvmFailed", link)}`, tForLocale("en", "update.terminal.nvmFailed", link));
        }
      }
      console.log(`  ${t("update.terminal.nvmNode")}`);
    }

    // ── Install, then verify, then clean up (#1446): nothing is removed before the new install is proven ──
    // #1450 C6: npm replaces THIS package in place. Everything the rest of the update runs — verification, rollback,
    // service work — is loaded now, before npm; a later import would load the NEW package's files into this process.
    await Promise.all([
      import("./service-activation.js"), import("./service-installer.js"), import("./service-plan.js"),
      import("./restart-guard.js"), import("./package-preimage.js"), import("./install-lock.js"), import("./update-check.js"),
    ]);
    const { runUpdateInstall } = await import("./update-install.js");
    // #1450 C1: this update owns the npm prefix from before npm runs until it settles (verify, service, restart) —
    // released when this process exits, however it exits; a crash leaves a lock the next update reclaims.
    const { acquireInstallLock } = await import("./install-lock.js");
    const { randomBytes } = await import("node:crypto");
    const { createRequire } = await import("node:module");
    const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null };
    let releaseLock = (): void => {};
    process.once("exit", () => releaseLock());
    const installed = runUpdateInstall(
      {
        pkg, targetVersion, viaNvm: needsSudo, nvmSh, rollback: true,
        ...(preflight && targetVersion && needsSudo
          ? { preflight: preflight.installPreflight(pkg, targetVersion, "the Node 22 nvm selected", { log: m => console.log(m), error: m => console.error(m) }) }
          : {}),
        lock: prefix => {
          const lockDeps = {
            pid: process.pid, processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId, newToken: () => randomBytes(16).toString("hex"),
            now: () => new Date(), log: (message: string) => console.log(message),
          };
          // M-3770 (#4480 §4.2): the home first — another install updating this home (a second prefix the prefix lock
          // never sees) refuses this one — then the prefix. Both are held until this process exits.
          let installPrefix = prefix;
          try { installPrefix = realpathSync(prefix); } catch { /* the prefix lock below says so */ }
          // A home no fleet has made yet (an update right after a fresh install) is made here, privately, as the fleet
          // lock makes it: the lock lives in it, and a missing home is no reason to refuse.
          try { ensureAgendHome(DATA_DIR); } catch (err) { return { ok: false as const, path: DATA_DIR, reason: `the AgEnD home ${DATA_DIR} could not be made (${(err as Error).message})` }; }
          // Prism #5177 (round 3): this install's home lock — the one held since the command began when it names this prefix,
          // else swapped, the journal read again under it — before npm changes anything. Held until this process exits.
          const homeRefused = takeHome(pkg, installPrefix) ?? checkLinux();
          if (homeRefused) return { ok: false as const, path: DATA_DIR, reason: homeRefused };
          markOwnUpdate();
          sharedWrite("its download", () => setUpdateProgressStage(DATA_DIR, "downloading", { interrupted }));
          const lock = acquireInstallLock(prefix, { spec: pkg, agendHome: DATA_DIR }, lockDeps);
          if (!lock.ok) return lock;
          releaseLock = () => { lock.release(); };
          return { ok: true, token: lock.token };
        },
      },
      {
        run: (command, args, options = {}) => {
          if (options.inherit) console.log("");
          const result = spawnSync(command, args, {
            encoding: "utf-8",
            timeout: options.timeoutMs,
            stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
            ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
            ...(options.cwd ? { cwd: options.cwd } : {}),
          });
          return { status: result.status, signal: result.signal, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
        },
        log: message => console.log(message),
      },
    );
    // M-2797 (Fable #3544 F1): npm is done; nothing after this (service refresh, restart) carries the update's npm bounds.
    dropUpdateNpmBounds(process.env);
    if (!installed.ok) return failUpdate(installed.message);
    const agendPath = installed.agendPath;
    const newVersion = installed.version;
    console.log(readBackLine(`\n  ✓ Installed: v${newVersion} (${agendPath}; opened a database on its Node)`, `\n  ✓ 已安裝 v${newVersion}（${agendPath}，已確認能用這個版本選用的 Node 開啟資料庫）`));
    sharedWrite("the install", () => setUpdateProgressStage(DATA_DIR, "installed", { version: newVersion }));

    await activateVerified(installed, needsSudo);
  });

program
  .command("reload")
  .description("Hot-reload fleet.yaml and reconcile instance configuration")
  .action(async () => {
    const code = reloadFleetByPid(join(DATA_DIR, "fleet.pid"));   // M-5237: only a proven fleet is signalled
    if (code) process.exit(code);
  });

// === Install/Uninstall ===
program
  .command("install")
  .description("Install the AgEnD system service and start it by default")
  .addOption(new Option("--activate").hideHelp())
  .option("--no-activate", "Write the service file without activating it")
  .action(async (opts: { activate?: boolean }) => {
    if (!guardServiceCommand("install")) return;                    // M-3770: not while an update owns the service
    if (process.argv.includes("--activate")) {
      console.error(t("cli.install_activate_removed"));
    }
    const { installService, activateService, detectPlatform, renderLaunchdPlist, launchdPlistPath, getServicePath, getSystemServicePath, serviceHomeFor } = await import(
      "./service-installer.js"
    );
    // #1631 B: an older updater (2.2.0-beta.1 and before) refreshes a hand-started fleet's service too, through this
    // command — which would CREATE a unit or plist, and every later update would then take a manager it may not reach
    // as the authority. When no service exists and it is certain this is that updater's refresh, write nothing. A
    // manual `agend install` (with or without --no-activate) creates the service as always.
    if (opts.activate === false && getServicePath() === null && getSystemServicePath() === null) {
      const { startedByUpdater, systemUpdaterCallerProbe } = await import("./updater-caller.js");
      const caller = startedByUpdater(systemUpdaterCallerProbe(DATA_DIR, pkgVersion));
      if (caller.updater) {
        console.log("  No service to refresh: this update runs a hand-started fleet, so none was created (`agend install` creates one).");
        return;
      }
    }
    const { ensureStableAgendPath } = await import("../launcher/stable-agend-path.cjs");
    // Transactional updates run this service refresh only after committing the new package under the prefix lock.
    const shortcut = ensureStableAgendPath(homedir(), fileURLToPath(new URL("..", import.meta.url)), process.getuid?.() ?? -1, process.platform);
    if (shortcut === "obstructed") console.warn(t("doctor.path_obstructed"));
    const execPath = canonicalCliEntry();
    // A fleet on a custom AGEND_HOME must come back on it after a service restart or an update: the definition names
    // it (the default home adds nothing). A refresh from the default home keeps an existing definition's home.
    const existingPath = getServicePath();
    const service = serviceHomeFor(DATA_DIR, {
      refresh: opts.activate === false,
      existingDefinition: existingPath ? (() => { try { return readFileSync(existingPath, "utf-8"); } catch { return null; } })() : null,
      isDefault: isDefaultAgendHome,
    });
    const isHub = (loadRawFleetConfig(FLEET_CONFIG_PATH).hub as { enabled?: unknown } | undefined)?.enabled === true;
    if (isHub && opts.activate !== false) {
      const [{ assertHubServiceInstallIdle }, { ht }] = await Promise.all([import("./hub/service-start.js"), import("./hub/init/text.js")]);
      try { assertHubServiceInstallIdle(service.workingDirectory); }
      catch { console.error(ht("service_install_idle")); process.exitCode = 1; return; }
    }
    const serviceVars = { label: "com.agend.fleet", execPath, path: process.env.PATH!, ...service,
      ...(!existingPath && isHub ? { launchdSessionType: "Background" as const } : {}) };
    // #1450 C6: on launchd, writing a new plist without activating is a PLANNED activation — proven, recorded, and
    // left for `agend restart` (a reload there would itself start the job). See service-plan.ts.
    if (opts.activate === false && detectPlatform() === "macos") {
      const { refreshLaunchdWithoutActivating, revokePlan } = await import("./service-plan.js");
      // A refresh revokes any earlier plan first, whatever it comes to (a failed refresh leaves nothing to activate).
      revokePlan(DATA_DIR, planDeps());
      const { expectedTuple } = await import("./restart-guard.js");
      const expectation = expectedTuple();
      if (!expectation.ok) { console.error(`  ✗ ${expectation.reason}`); process.exitCode = 1; return; }
      const uid = process.getuid?.() ?? 501;
      const plistPath = launchdPlistPath(serviceVars.label);
      const domain = serviceVars.launchdSessionType === "Background" ? `user/${uid}` : launchdServiceDomain(serviceVars.label);
      mkdirSync(dirname(plistPath), { recursive: true });
      const outcome = refreshLaunchdWithoutActivating({
        label: serviceVars.label, target: `${domain}/${serviceVars.label}`, plistPath, newPlist: renderLaunchdPlist(serviceVars),
        expected: expectation.expected, pkgDir: dirname(dirname(execPath)), agendHome: DATA_DIR,
      }, planDeps());
      if (!outcome.ok) { console.error(`  ✗ ${outcome.message}`); process.exitCode = 1; return; }
      console.log(t("install.path", plistPath));
      console.log(`  ${outcome.message}`);
      return;
    }
    // #1884: a legacy system unit is the service a root fleet runs under; the refresh brings its ExecStart to this
    // install's selection too, or `agend restart` refuses it after an update (see refreshSystemUnitExecStart).
    const systemUnit = opts.activate === false && detectPlatform() !== "macos" ? getSystemServicePath() : null;
    if (systemUnit) {
      const { refreshSystemUnitExecStart } = await import("./service-installer.js");
      try {
        const refreshed = refreshSystemUnitExecStart(systemUnit, serviceVars, dirname(dirname(execPath)));
        if (refreshed.kind === "updated") {
          if (refreshed.execStart) console.log(`  ✓ ${systemUnit}: ExecStart=${refreshed.execStart}`);
          if (refreshed.oomPolicyAdded) console.log(`  ✓ ${systemUnit}: OOMPolicy=continue (one OOM-killed process no longer stops the fleet)`);
        }
        else if (refreshed.kind === "foreign") console.log(`  ℹ ${systemUnit} left as it is: ${refreshed.reason}.`);
        else if (refreshed.kind === "unreadable") console.log(`  ⚠ ${systemUnit} could not be read; left as it is.`);
      } catch (err) {
        console.error(`  ✗ ${systemUnit} could not be updated (${(err as Error).message}): its ExecStart and OOMPolicy=continue (#2015) are not written, and \`agend restart\` refuses until its ExecStart starts this install. Run the update as root, or: sudo agend install --no-activate`);
        process.exitCode = 1;
      }
    }
    // #2331: a host whose fleet runs under the system unit gets no second, user unit from the refresh — it would only
    // sit beside it unused, and be named as a leftover on every update after.
    if (systemUnit) {
      console.log(t("install.path", systemUnit));
      console.log(t("install.updated"));
      return;
    }
    const svcPath = installService(serviceVars);
    console.log(t("install.path", svcPath));
    if (opts.activate !== false) {
      const pidPath = join(DATA_DIR, "fleet.pid");
      try {
        if (isHub) activateService(svcPath, pidPath, { preservePidFile: true });
        else {
          // M-3770 S-246: a hand-started fleet hands over to the service — refused before any stop, stopped by its
          // proof, and started again if the service can't start (service-install-handover.ts).
          const [{ handOverToService }, stop, { prepareServiceActivation }] = await Promise.all([
            import("./service-install-handover.js"), import("./detached-fleet-stop.js"), import("./service-installer.js")]);
          const outcome = await handOverToService({
            prepare: () => prepareServiceActivation(svcPath),
            owner: () => stop.detachedFleetOwner(pidPath),
            stop: owner => stop.stopProvenFleet(owner),
            clear: owner => stop.clearStoppedPublication(pidPath, owner),
            activate: () => activateService(svcPath, pidPath, { fleetStopped: true }),
            restartHandStarted: () => {
              const start = selfCommand(["fleet", "start"]);
              spawn(start.command, start.args, { detached: true, stdio: "ignore", env: { ...process.env, [DIRECT_FLEET_START_ENV]: "1" } }).unref();
            },
            log: line => console.log(line),
          });
          if (!outcome.ok) {
            if (outcome.stage === "stop" || (outcome.stage === "refused" && outcome.error === undefined)) console.error(`  ✗ ${outcome.message}`);
            else {
              console.error(t("install.start_failed", outcome.message));
              const { installActivationHints } = await import("./install-user-systemd.js");
              for (const line of installActivationHints(outcome.error ?? new Error(outcome.message), detectPlatform(), svcPath)) console.error(line);
              if (outcome.stage === "refused") console.error("  Nothing was stopped: the fleet keeps running as it was.");
              else if (outcome.restarted) console.error("  The fleet was started again as it ran before (not as a service).");
            }
            process.exitCode = 1;
            return;
          }
        }
        if (isHub) { const { ht } = await import("./hub/init/text.js"); console.log(ht("service_ok")); }
        else console.log(t("install.running"));
      } catch (err) {
        console.error(t("install.start_failed", (err as Error).message));
        const { installActivationHints } = await import("./install-user-systemd.js");
        for (const line of installActivationHints(err, detectPlatform(), svcPath)) console.error(line);
        process.exitCode = 1;
      }
    } else {
      console.log(t("install.updated"));
    }
  });

program
  .command("shortcuts")
  .description("Create or update the desktop shortcuts (the dashboard and restart): on Windows from WSL, or on a Linux desktop")
  .addOption(new Option("--hint", "print the one-time line about them, if it is due (the installer runs this)").hideHelp())
  .action(async (opts: { hint?: boolean }) => {
    // #1853: for an install that predates the installer's shortcuts, or that is only ever updated with `agend update`.
    const { runShortcuts, realShortcutsDeps, detectWsl, realHost, printUpdateShortcutsHint } = await import("./windows-shortcuts.js");
    // M-2885: the installer's last step (launcher/agend-install.cjs) — a hint never fails an install.
    if (opts.hint) { await printUpdateShortcutsHint(DATA_DIR).catch(() => {}); return; }
    const { spawnSync } = await import("node:child_process");
    // M-2885: a Linux desktop (not WSL) gets XDG launchers instead.
    if (process.platform === "linux" && !detectWsl(realHost()).wsl) {
      const { runLinuxLaunchers, realLinuxHost, packageIcons } = await import("./linux-launchers.js");
      process.exitCode = await runLinuxLaunchers({
        host: realLinuxHost((command, args) => {
          const r = spawnSync(command, args, { encoding: "utf-8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] });
          return { status: r.status, stdout: r.stdout ?? "" };
        }),
        dataDir: DATA_DIR, icons: () => packageIcons(), log: line => console.log(line), now: () => new Date(),
      });
      return;
    }
    const { userInfo } = await import("node:os");
    process.exitCode = await runShortcuts(realShortcutsDeps(DATA_DIR, userInfo().username, (command, args, input) => {
      // M-2885: the script (with the icons) goes in on standard input; -EncodedCommand carries only the loader.
      const r = spawnSync(command, args, { encoding: "utf-8", timeout: 120_000, input, stdio: ["pipe", "pipe", "pipe"] });
      return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
    }));
  });

program
  .command("uninstall")
  .description("Remove the AgEnD system service")
  .option("-f, --force", "Skip confirmation (for CI/automation)")
  .action(async (opts: { force?: boolean }) => {
    const { inspectService, isServiceRemovalConfirmed, uninstallService } = await import("./service-installer.js");
    const service = inspectService("com.agend.fleet");
    if (!service.installed) {
      console.log(t("uninstall.none"));
      return;
    }

    const state = (value: boolean | null, yes: string, no: string) => value == null ? t("uninstall.unknown") : value ? yes : no;
    console.log(t("uninstall.found"));
    console.log(`  ${t("uninstall.manager", service.manager ?? t("uninstall.unknown"))}`);
    console.log(`  ${t("uninstall.path", service.path ?? t("uninstall.unknown"))}`);
    console.log(`  ${t("uninstall.enabled", state(service.enabled, t("uninstall.yes"), t("uninstall.no")))}`);
    console.log(`  ${t("uninstall.active", state(service.active, t("uninstall.running"), t("uninstall.inactive")))}`);

    if (!opts.force && !process.stdin.isTTY) {
      console.log(t("uninstall.non_interactive"));
      process.exitCode = 1;
      return;
    }

    if (!opts.force) {
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      let answer = "";
      try {
        answer = await rl.question(t("uninstall.confirm"));
      } catch {
        console.log(t("uninstall.cancelled_force"));
        return;
      } finally {
        rl.close();
      }
      if (!isServiceRemovalConfirmed(answer)) {
        console.log(t("uninstall.cancelled"));
        return;
      }
    }

    try {
      if (uninstallService("com.agend.fleet")) {
        console.log(t("uninstall.removed"));
      } else {
        console.log(t("uninstall.none"));
      }
    } catch (err) {
      console.error(t("uninstall.failed", (err as Error).message));
      process.exitCode = 1;
    }
  });

program
  .command("stop")
  .description("Stop the AgEnD service or detached fleet")
  .option("-y, --yes", "Confirm when run from a fleet agent session (this affects every instance)")
  .action(async (opts: { yes?: boolean }) => {
    if (!gateFleetControl(DATA_DIR, "stop", { yes: opts.yes })) process.exit(1);
    if (!guardServiceCommand("stop")) return;                       // M-3770: not while an update owns the service
    // #2481: a deliberate stop — the start attempts so far are not a crash loop.
    { const { clearStartAttempts } = await import("./start-failure.js"); clearStartAttempts(DATA_DIR); }
    const { getServicePath, getSystemServicePath, stopService, stopSystemService, serviceStopReport } = await import("./service-installer.js");
    // #2356: the system unit first, as `agend start` and `agend restart` choose it; a SIGTERM would only stop the process.
    if (getSystemServicePath()) {
      if (stopSystemService()) { console.log(t("cli.system_service_stopped")); return; }
      console.error(t("cli.system_service_stop_failed"));
      process.exitCode = 1;
      return;
    }
    if (!getServicePath()) {
      // No service: the fleet fleet.pid names, once it is proven to be one (M-5237)
      const code = await stopServiceFleetByPid(join(DATA_DIR, "fleet.pid"), false);
      if (code) process.exitCode = code;
      return;
    }
    const report = serviceStopReport(stopService());   // #2505: "unloading" is not stopped
    if (report.kind !== "fallback") {
      console.log(report.line);
      if (report.exitCode) process.exitCode = report.exitCode;
    } else {
      // systemd/launchd failed (e.g. no D-Bus user session): the fleet fleet.pid names, once it is proven to be one (M-5237)
      const code = await stopServiceFleetByPid(join(DATA_DIR, "fleet.pid"), true);
      if (code) process.exitCode = code;
    }
  });

program
  .command("start")
  .description("Start the AgEnD service, or start a detached fleet if no service is installed")
  .action(async () => {
    if (!guardServiceCommand("start")) return;                      // M-3770: not while an update owns the service
    const { getServicePath, getSystemServicePath, startService, startSystemService } = await import("./service-installer.js");
    const userServicePath = getServicePath();
    const systemServicePath = getSystemServicePath();
    if (!userServicePath && !systemServicePath) {
      console.log("No service installed. Starting fleet directly...");
      const { spawn } = await import("./child-process.js");
      // This Node on this CLI, not `sh -c "agend fleet start"` through PATH (#1450 C5).
      const start = selfCommand(["fleet", "start"]);
      const child = spawn(start.command, start.args, { detached: true, stdio: "ignore", env: { ...process.env, [DIRECT_FLEET_START_ENV]: "1" } });
      child.unref();
      console.log("Fleet starting in background.");
      return;
    }
    const started = systemServicePath ? startSystemService() : startService();
    if (started) {
      console.log("Service started.");
    } else {
      // A service file means the service manager owns this fleet. Falling back
      // to a detached process here creates a second fleet when the bus recovers.
      console.error("Failed to start the installed AgEnD service; refusing to start a detached duplicate.");
      const busHint = !systemServicePath && fleetServiceOwner.userBusHint(undefined, getLocale());
      if (busHint) console.error(busHint);
      else {
        console.error(t("cli.service_retry", process.platform === "darwin" ? `launchctl print ${launchdServiceDomain()}/com.agend.fleet` : systemServicePath ? "systemctl status agend" : "systemctl --user status com.agend.fleet"));
        // #2356: a service file that cannot run here (never activated, no session for it) would otherwise leave no start.
        console.error(t("cli.service_direct_hint"));
      }
      process.exitCode = 1;
    }
  });

/**
 * #2356 (user decision): on a host with an AgEnD service installed, a hand-run `fleet start` / `fleet stop` would run or
 * kill a fleet the service manager does not own — a duplicate beside the unit, or a stop systemd undoes. Run `agend
 * start` / `agend stop` instead (this Node, this CLI; their own gate and exit code). The manager's own `fleet start`
 * (the unit's ExecStart, the launchd job) and AgEnD's marked detached start go ahead directly; so does every host
 * without a service (Docker, manual setups). Exits when it redirected; false to go on.
 */
function redirectToService(command: "start" | "stop", extra: string[], directMarker: boolean): boolean {
  let ownCgroup: string | null = null;
  try { ownCgroup = readFileSync("/proc/self/cgroup", "utf-8"); } catch { /* not Linux */ }
  const byServiceManager = startedByServiceManager({ platform: process.platform, env: process.env, ownCgroup, ppid: process.ppid, launchdLabel: "com.agend.fleet" });
  const installed = getSystemServicePath() ?? getServicePath();
  // #2741: only a service of this AgEnD home takes the start or stop over.
  let definition: string | null = null;
  try { if (installed) definition = readFileSync(installed, "utf-8"); } catch { /* unreadable: as before */ }
  const told = definition === null ? null : serviceDefinitionHome(definition);
  const sameHome = serviceRunsHome({ serviceHome: told?.known ? told.home : null,
    defaultHome: realDefaultAgendHome(), ownHome: getAgendHome(), definitionRead: !!told?.known });
  if (!redirectsToService({ command, directMarker, byServiceManager, installedServicePath: installed, sameHome })) return false;
  console.error(t("cli.service_redirect", String(installed), [command, ...extra].join(" ")));
  // #2741: a unit waiting for READY that hands over exits before it — say so, with the way out, never silently.
  if (process.env.NOTIFY_SOCKET) console.error(t("cli.service_redirect_notify"));
  const self = selfCommand([command, ...extra]);
  const result = spawnSync(self.command, self.args, { stdio: "inherit" });
  process.exit(result.status ?? 1);
}

/** One instance, at once, through the running fleet's HTTP API; the fleet process keeps running. */
async function restartOneInstance(instance: string): Promise<void> {
  recordInstanceControl(DATA_DIR, "instance-restart", instance);
  const { loadFleetConfig } = await import("./config.js");
  const fleet = loadFleetConfig(FLEET_CONFIG_PATH);
  const port = fleet.health_port ?? 19280;
  let token = "";
  try { token = readFileSync(join(DATA_DIR, "web.token"), "utf-8").trim(); } catch { /* fleet may not be running */ }
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/restart/${encodeURIComponent(instance)}`, {
      method: "POST",
      headers: token ? { "X-Agend-Token": token } : {},
    });
    const body = await resp.json() as Record<string, unknown>;
    if (resp.ok) {
      console.log(t("cli.instance_restarted", instance));
    } else {
      console.error(t("cli.restart_failed", String(body.error ?? resp.statusText)));
      process.exit(1);
    }
  } catch {
    console.error(t("cli.fleet_unreachable", port));
    process.exit(1);
  }
}

program
  .command("restart")
  .description("Restart the AgEnD service (auto-detects systemd/launchd/detached) — the one full restart; or one instance")
  .argument("[instance]", "Restart only this instance, immediately; the fleet keeps running")
  .option("-y, --yes", "Confirm when run from a fleet agent session (this affects every instance)")
  .option("--force", "Restart even when the loaded service does not start this install on its selected Node (operators only)")
  .action(async (instance: string | undefined, opts: { yes?: boolean; force?: boolean }) => {
    if (!instance && !guardServiceCommand("restart")) return;       // M-3770: the whole service, not while an update owns it
    if (instance) {
      if (opts.force) { console.error(t("cli.force_whole_service")); process.exit(1); }
      await restartOneInstance(instance);
      return;
    }
    // --force overrides the C6 guard: an operator's own decision, never a fleet agent's or a fleet-internal spawn's.
    if (opts.force && !forceAllowed()) {
      console.error("  ✗ Not restarting: --force is for an operator's own shell, not a fleet agent session or the fleet's own commands. Nothing was stopped.");
      process.exit(1);
    }
    if (!gateFleetControl(DATA_DIR, "restart", { yes: opts.yes })) process.exit(1);
    // #1450 C6: what the restarted fleet must run, by this package's own selection (C2) — decided before anything stops.
    const guard = await import("./restart-guard.js");
    const guardDeps = {
      realpath: (path: string) => { try { return realpathSync(path); } catch { return null; } },
      isExecutable: (path: string) => { try { return statSync(path).isFile() && (statSync(path).mode & 0o111) !== 0; } catch { return false; } },
    };
    const captureRun = (command: string, args: string[]) => {
      const r = spawnSync(command, args, { encoding: "utf-8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
      return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    };
    const expectation = guard.expectedTuple();
    /** Refuse (nothing stopped) unless the definition about to run is proven; `--force` overrides for an operator. */
    const refuses = (judged: { ok: true } | { ok: false; reason: string; recovery?: string }): boolean => {
      if (judged.ok) return false;
      if (opts.force) { console.log(`  ⚠ --force: ${judged.reason}; restarting anyway.`); return false; }
      console.error(`  ✗ Not restarting: ${judged.reason}. Nothing was stopped.`);
      if (judged.recovery) console.error(`  To repair: ${judged.recovery}`);
      process.exitCode = 1;
      return true;
    };
    if (!expectation.ok && refuses(expectation)) return;
    // Try each runtime environment in order and stop at the first that succeeds.
    // Don't gate on fleet.pid: a fleet under systemd/launchd writes its pid in the
    // service's own HOME, which may differ from what this command resolves (sudo,
    // AGEND_HOME) — an absent pid file does NOT mean it's stopped. Ask the service
    // manager first. This is the canonical restart the `update` flow spawns.
    const {
      detectPlatform,
      getServicePath,
      getSystemServicePath,
      getSystemdServiceState,
      systemdRestartOutcome,
      ensureSystemdUnitHardening,
      effectiveUnitDropIns,
      unitCoredumpFilterState,
      loadedUnitCheck,
    } = await import("./service-installer.js");
    const { spawnSync } = await import("node:child_process");
    const { spawn } = await import("./child-process.js");
    const plat = detectPlatform();
    const pidPath = join(DATA_DIR, "fleet.pid");

    const run = (cmd: string): boolean => {
      try { execSync(cmd, { stdio: "inherit", timeout: 15000 }); return true; }
      catch { return false; }
    };

    // 1–2. Installed systemd service. Selection is centralized and tested so
    // a service-owned fleet can never fall through to a detached duplicate.
    const systemServiceInstalled = plat !== "macos" && getSystemServicePath() !== null;
    const systemState = plat !== "macos" ? getSystemdServiceState("agend", false) : "stopped";
    const userServiceInstalled = plat !== "macos" && !systemServiceInstalled && getServicePath() !== null;
    const userState = plat !== "macos" && !systemServiceInstalled
      ? getSystemdServiceState("com.agend.fleet", true)
      : "stopped";
    const systemdTarget = selectSystemdRestartTarget({
      platform: plat,
      systemServiceInstalled,
      systemState,
      userServiceInstalled,
      userState,
    });
    if (systemdTarget) {
      const ownerTarget = { unit: systemdTarget.unit.endsWith(".service") ? systemdTarget.unit : `${systemdTarget.unit}.service`, user: systemdTarget.user };
      const ownerRefusal = fleetServiceOwner.restartRefusal(DATA_DIR, ownerTarget, { locale: getLocale() });
      if (ownerRefusal) {
        console.error(ownerRefusal);
        process.exitCode = 1;
        return;
      }
      const scope = systemdTarget.user ? "user service" : "system service";
      const statusCommand = systemdTarget.user
        ? "systemctl --user status com.agend.fleet"
        : "systemctl status agend";
      if (systemdTarget.state === "unavailable") {
        console.error(`Cannot reach the ${scope} manager; refusing a detached restart that could duplicate the fleet.`);
        if (systemdTarget.user) {
          const busHint = fleetServiceOwner.userBusHint(undefined, getLocale());
          if (busHint) console.error(busHint);
        }
        console.error(`Check: ${statusCommand}`);
        process.exitCode = 1;
        return;
      }
      // #908: before this restart's stop, so it already lets the fleet quit
      // each CLI itself instead of systemd SIGTERMing them all at once. A
      // restart that would still run on control-group (the line could not be
      // read, written or loaded) is refused: it is exactly the restart that
      // aborts kiro-cli into a core dump.
      const unitPath = systemdTarget.user ? getServicePath() : getSystemServicePath();
      const reloadCmd = systemdTarget.user ? "systemctl --user daemon-reload" : "systemctl daemon-reload";
      // #1113 rides the same migration: crash-dump, start-limit and
      // start-timeout directives are filled in alongside KillMode. KillMode
      // and the loaded #1071 stop grace gate the restart; the others are informational.
      // The drop-ins systemd applies to this unit, by its own account
      // (DropInPaths), plus any on disk it has not loaded yet. Guessing the
      // directories alone misses type-wide service.d and other load paths.
      const scopeFlag = systemdTarget.user ? " --user" : "";
      const loadedDropIns = (): string[] | null => {
        try {
          return execSync(`systemctl${scopeFlag} show -p DropInPaths --value ${systemdTarget.unit}`, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 })
            .trim().split(/\s+/).filter(Boolean);
        } catch { return null; }
      };
      const dropInsFor = (path: string, loaded: string[] | null) => effectiveUnitDropIns(path, loaded ?? []);
      let hardening: Record<string, string> = {};
      let outcome: "added" | "upgraded" | "present" | "custom" | "unreadable" | "unwritable" = "present";
      if (unitPath) {
        try {
          const result = ensureSystemdUnitHardening(unitPath, { dropInPaths: dropInsFor(unitPath, loadedDropIns()) });
          if (result.kind === "unreadable") outcome = "unreadable";
          else {
            hardening = result.directives;
            outcome = result.directives.KillMode === "upgraded" ? "added" : result.directives.KillMode ?? "present";
          }
        } catch { outcome = "unwritable"; }
      }
      if (outcome === "unreadable" || outcome === "unwritable") {
        console.error(`  ✗ Could not ${outcome === "unreadable" ? "read" : "update"} ${unitPath}, so this restart would still let systemd SIGTERM every CLI at once (kiro-cli core dumps, #908).`);
        console.error(`    Not restarting. Add KillMode=mixed under [Service] in ${unitPath}, run \`${reloadCmd}\`, then \`agend restart\`.`);
        process.exitCode = 1;
        return;
      }
      if (outcome === "custom") console.log(`  ⚠ ${unitPath} sets its own KillMode; left as is. KillMode=mixed avoids kiro-cli core dumps on restart (#908).`);
      const reloaded = run(reloadCmd);
      if (outcome !== "custom") {
        // Gate on what systemd has LOADED, not on what this run wrote: `agend
        // update` runs the new binary's `install --no-activate` first, which
        // already puts KillMode=mixed in the file, so a failed reload here
        // would otherwise go unnoticed and stop the fleet with control-group.
        const showCmd = `systemctl${systemdTarget.user ? " --user" : ""} show -p KillMode --value ${systemdTarget.unit}`;
        let loaded = "";
        try { loaded = execSync(showCmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }).trim(); } catch { /* unknown → refused below */ }
        if (loaded !== "mixed") {
          console.error(`  ✗ systemd has ${loaded ? `KillMode=${loaded}` : "an unknown KillMode"} loaded for ${systemdTarget.unit}${reloaded ? "" : ` (\`${reloadCmd}\` failed)`}, so it would still SIGTERM every CLI at once (kiro-cli core dumps, #908).`);
          console.error(`    Not restarting. Make sure ${unitPath ?? "the unit"} has KillMode=mixed under [Service], run \`${reloadCmd}\`, then \`agend restart\`.`);
          process.exitCode = 1;
          return;
        }
      }
      // Migration preserves operator overrides. Admission independently requires
      // the actual loaded budget for EVERY selected systemd target, even if its
      // unit file disappeared or no migration/classification was possible.
      if (hardening.TimeoutStopSec === "custom") {
        console.log(`  ⚠ ${unitPath} sets its own TimeoutStopSec; left as is. A short grace can cut off busy CLI batches (#1071).`);
      }
      let loadedStopGrace = "";
      try { loadedStopGrace = execSync(`systemctl${scopeFlag} show -p TimeoutStopUSec --value ${systemdTarget.unit}`, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }).trim(); } catch { /* unknown refuses */ }
      const milliseconds = systemdStopTimeoutMs(loadedStopGrace);
      if (milliseconds === null || milliseconds < FLEET_STOP_TIMEOUT_MS) {
        console.error(`  ✗ Not restarting: systemd has ${loadedStopGrace || "unknown"} stop grace loaded; this fleet needs ${FLEET_STOP_TIMEOUT_MS / 1000}s. Set TimeoutStopSec to at least ${FLEET_STOP_TIMEOUT_MS / 1000}s in ${unitPath ?? systemdTarget.unit}, run \`${reloadCmd}\`, and retry (#1071).`);
        process.exitCode = 1;
        return;
      }
      if (outcome === "added") {
        console.log(`  ✓ ${unitPath}: added KillMode=mixed (the fleet stops its CLIs; systemd no longer signals them all at once)`);
      }
      const updated = Object.entries(hardening)
        .filter(([key, state]) => key !== "KillMode" && (state === "added" || state === "upgraded"))
        .map(([key]) => key);
      if (updated.length > 0) console.log(t("cli.unit_updated", String(unitPath), updated.join(", ")));
      // #2331: what systemd LOADED — a drop-in that refuses the fleet's READY is overridden by AgEnD's own, leftovers
      // are named. Not a gate: the fleet still restarts, and the line says what will happen and what to remove.
      for (const line of loadedUnitCheck({ user: systemdTarget.user, unit: systemdTarget.unit, unitPath })) console.log(line);
      // Re-judged after the reload, against what systemd now applies: an
      // operator's own mask (anywhere — main file, unit or type drop-in, or a
      // trailing empty assignment that restores the inherited one) is warned
      // about. Nothing about CoredumpFilter gates the restart.
      let filterCustom = hardening.CoredumpFilter === "custom";
      if (unitPath && hardening.CoredumpFilter) {
        try { filterCustom = unitCoredumpFilterState(readFileSync(unitPath, "utf8"), dropInsFor(unitPath, loadedDropIns())) === "custom"; } catch { /* keep the pre-reload answer */ }
      }
      if (hardening.CoredumpFilter && !filterCustom) {
        // Informational only — NOT a gate (#1113 hotfix). systemd 249 silently
        // ignores CoredumpFilter= in a unit file (a transient `systemd-run -p`
        // honours it, a reloaded unit file does not), so a loaded-value gate
        // refused every restart there and stranded `agend update` on the old
        // fleet. The fleet now sets /proc/self/coredump_filter to 0 itself at
        // startup and in every CLI launch command; the unit line
        // stays for systemd versions that do apply it.
        let filter = "";
        try { filter = execSync(`systemctl${scopeFlag} show -p CoredumpFilter --value ${systemdTarget.unit}`, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }).trim(); } catch { /* unknown */ }
        if (!/^(?:0x)?0+$/i.test(filter)) {
          console.log(`  ℹ systemd has ${filter ? `CoredumpFilter=${filter}` : "no CoredumpFilter"} loaded for ${systemdTarget.unit} (some systemd versions ignore it in unit files); the fleet sets coredump_filter=0 itself at startup (#1113).`);
        }
      }
      if (filterCustom) console.log(`  ⚠ ${unitPath} sets its own CoredumpFilter; left as is. CoredumpFilter=0 keeps crash dumps to a few KB (#1113).`);
      const { systemdPeerBus } = await import("./service-activation.js");
      if (expectation.ok && refuses(guard.guardSystemd(captureRun, systemdTarget.user, systemdTarget.unit, expectation.expected, guardDeps, systemdPeerBus))) return;
      // Clears the failed state AND the start-limit counter (#1113:
      // StartLimitBurst=4 in 30min) for whichever unit this restart targets,
      // so an operator's restart is never refused by the limit.
      try {
        execSync(`systemctl${systemdTarget.user ? " --user" : ""} reset-failed ${systemdTarget.unit}`, { stdio: "pipe", timeout: 5000 });
      } catch { /* best effort */ }
      const restartOutcome = systemdRestartOutcome(systemdTarget.unit, systemdTarget.user);
      if (restartOutcome === "restarted") {
        console.log(systemdTarget.user ? "Service restarted (user)." : "Service restarted (system).");
        return;
      }
      // An installed service remains authoritative even when this invocation
      // fails. Falling through would create a second detached fleet.
      if (restartOutcome === "timed-out") {
        // The job may still finish: the replacement fleet settles the update marker, not this command.
        console.log(`  ⚠ ${scope} restart is still running after ${Math.round(SYSTEMD_RESTART_TIMEOUT_MS / 60_000)} minutes; systemd keeps the job going.`);
        console.log(`  Check: ${statusCommand}`);
        process.exitCode = SYSTEMD_RESTART_INDETERMINATE_EXIT_CODE;
        return;
      }
      console.error(`  ✗ ${scope} restart failed (systemctl reported an error). systemd may retry it on its own.`);
      console.error(`  Check: ${statusCommand}`);
      process.exitCode = 1;
      return;
    }
    // 3. launchd (macOS). "Loaded" is launchctl print's own answer (113 = not loaded); nothing here may fall through
    // to the detached restart once a job is known to be loaded.
    if (plat === "macos") {
      const uid = process.getuid?.() ?? 501;
      const label = "com.agend.fleet";
      const domain = launchdServiceDomain(label, { uid });
      const target = `${domain}/${label}`;
      const deps = planDeps();
      const printed = deps.run("launchctl", ["print", target]);
      if (printed.status === 0) {
        const plistPath = getServicePath() ?? join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
        // Path 2 (#1450 C6): a proven new plist waits on disk with its plan — exactly one bootout + bootstrap.
        const { pendingPlan, admitPlan, planPath, consumeUnchangedPlan, consumeCarriedOutPlan } = await import("./service-plan.js");
        // #1871: a plan whose job launchd already runs (an interrupted update, then `agend start`) is done: restart that
        // job as an unchanged one (path 1) instead of refusing it for its new pid. #2375: quietly (no note on every restart).
        const published = deps.readFile(planPath(DATA_DIR));
        const plan = opts.force ? null : pendingPlan(DATA_DIR, target, deps);
        if (plan && expectation.ok) {
          const pkgDir = dirname(dirname(expectation.expected.entry));
          const admitted = admitPlan(plan, { target, expected: expectation.expected, pkgDir }, deps);
          if (!admitted.ok) {
            console.error(`  ✗ Not activating the planned launchd job: ${admitted.reason}. Nothing was stopped.`);
            process.exitCode = 1;
            return;
          }
          if (await handOffLaunchdActivation("restart")) return;
          const { activateService } = await import("./service-activation.js");
          const outcome = activateService({ kind: "launchd", label, plistPath: plan.plistPath, domain },
            { bin: expectation.expected.entry, entry: expectation.expected.entry, node: expectation.expected.node, dir: pkgDir }, {
              ...deps,
              readFirstLine: path => deps.readFile(path)?.split("\n", 1)[0] ?? null,
              isExecutable: path => { try { return statSync(path).isFile() && (statSync(path).mode & 0o111) !== 0; } catch { return false; } },
              refresh: () => ({ status: 0, signal: null, stdout: "", stderr: "" }),
              restart: () => { throw new Error("planned launchd activation does not invoke restart"); },
              log: message => console.log(message),
              launchdPreimage: plan.preimage.plist,
            });
          consumeUnchangedPlan(DATA_DIR, published, deps);
          if (outcome.ok) { console.log("Service restarted (launchd loaded the planned job)."); return; }
          console.error(outcome.message);
          process.exitCode = 1;
          return;
        }
        // Path 1: an unchanged loaded job, or a leftover carried-out plan. Compare-and-delete that leftover (#2439);
        // pendingPlan itself stays read-only (#2376).
        consumeCarriedOutPlan(DATA_DIR, target, deps);
        if (expectation.ok && refuses(guard.guardLaunchd(captureRun, target, plistPath, deps.readFile, expectation.expected, guardDeps))) return;
        if (run(`launchctl kickstart -k ${target}`)) {
          if ((loadRawFleetConfig(FLEET_CONFIG_PATH).hub as { enabled?: unknown } | undefined)?.enabled === true) {
            const { ht } = await import("./hub/init/text.js"); console.log(ht("service_restart_requested"));
          } else console.log("Service restarted.");
          return;
        }
        console.error(`  ✗ launchctl kickstart -k ${target} failed.`);
        process.exitCode = 1;
        return;
      }
      const { LAUNCHD_NOT_LOADED } = await import("./service-plan.js");
      if (!LAUNCHD_NOT_LOADED.includes(printed.status ?? -1) || printed.signal !== null) {
        console.error(`  ✗ Could not tell whether ${label} is loaded (launchctl print ${printed.signal ? `killed by ${printed.signal}` : `exited ${printed.status}`}); refusing a detached restart that could duplicate the fleet.`);
        process.exitCode = 1;
        return;
      }
    }
    // 4. Detached process tracked by fleet.pid (no service manager)
    if (existsSync(pidPath)) {
      const originalPidFile = readFileSync(pidPath, "utf-8");
      const oldPid = Number(originalPidFile.trim());
      let claimedStart: string | null = null;
      const absence = (): DetachedOwnerState | null => {
        try { process.kill(oldPid, 0); }
        catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH" ? "gone" : "unknown"; }
        return detachedProcessExited(oldPid) ? "gone" : null;
      };
      const inspect = (): DetachedOwnerState => {
        try {
          if (existsSync(pidPath) && readFileSync(pidPath, "utf-8") !== originalPidFile) return "unknown";
        } catch { return "unknown"; }
        const missing = absence();
        if (missing) return missing;
        const start = detachedProcessStart(oldPid);
        if (start === null) return absence() ?? "unknown";
        const command = readProcessCommandLine(oldPid);
        if (!command) return absence() ?? (claimedStart !== null && start === claimedStart ? "waiting" : "unknown");
        const fleet = isFleetStartCommandLine(command);
        if (claimedStart !== null && start !== claimedStart) return fleet ? "unknown" : "other";
        // The claimed process is still alive: rewritten argv is not exit proof.
        if (claimedStart !== null && !fleet) return "unknown";
        claimedStart ??= start;
        return fleet ? "fleet" : "other";
      };
      if (!Number.isSafeInteger(oldPid) || oldPid <= 1) {
        console.error("  ✗ Invalid detached fleet PID; nothing was stopped or started.");
        process.exitCode = 1;
        return;
      }
      const state = inspect();
      if (state === "unknown") {
        console.error("  ✗ Cannot confirm the detached fleet owner; nothing was stopped or started.");
        process.exitCode = 1;
        return;
      }
      if (state === "fleet") {
        if (expectation.ok && refuses(guard.guardDetached(process.execPath, expectation.expected, guardDeps))) return;
        console.log(`Stopping detached fleet (up to ${FLEET_STOP_TIMEOUT_MS / 60_000} minutes for graceful shutdown)...`);
        try {
          await stopDetachedOwner({
            inspect,
            signal: signal => {
              if (signal === "SIGKILL") console.log("  ⚠ Grace expired; forcing the confirmed fleet owner to exit.");
              // stdout can block. The helper's earlier proof cannot authorize a
              // signal after that write; prove the exact owner again now.
              const owner = inspect();
              if (owner === "gone" || owner === "other") return;
              if (owner !== "fleet") throw new Error("Detached fleet ownership changed before signalling; refusing the signal");
              try { process.kill(oldPid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
            },
            now: () => performance.now(),
            sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
          });
        } catch (error) {
          console.error(`  ✗ ${(error as Error).message}`);
          process.exitCode = 1;
          return;
        }
        if (expectation.ok && refuses(guard.guardDetached(process.execPath, expectation.expected, guardDeps))) return;
        const start = selfCommand(["fleet", "start"]);
        // The runtime guard and command preparation can read files. Recheck
        // publication AFTER both, immediately before cleanup/spawn. Unreadable
        // publication cannot authorize deleting a newly published owner's file.
        let publicationCurrent = false;
        try { publicationCurrent = readFileSync(pidPath, "utf-8") === originalPidFile; }
        catch (error) { publicationCurrent = (error as NodeJS.ErrnoException | null)?.code === "ENOENT"; }
        if (!publicationCurrent) {
          console.error("  ✗ Fleet owner changed or its publication is unreadable; refusing a duplicate restart.");
          process.exitCode = 1;
          return;
        }
        try { unlinkSync(pidPath); } catch { /* old owner already removed it */ }
        const child = spawn(start.command, start.args, { detached: true, stdio: "ignore", env: { ...process.env, [DIRECT_FLEET_START_ENV]: "1" } });
        child.unref();
        console.log("Fleet restarting in background.");
        return;
      }
      // Stale pid file (process gone) — clean it up before declaring stopped.
      try { unlinkSync(pidPath); } catch { /* best effort */ }
    }
    // 5. Nothing running anywhere
    console.log("Fleet not running. Start with: agend start");
    process.exitCode = 1;
  });

program
  .command("setup")
  .description("Browser first-run page, before a fleet exists (not the CLI wizard; see `agend quickstart`)")
  .option("--reset", "Allow setup again after it has already been completed")
  .option("--port <port>", "Port for the setup page (default: the health port)")
  .option("--tunnel", "Expose the setup page through a Cloudflare quick tunnel so a phone can open it")
  .option("--backend-signins <backends>", "Selected backend IDs, comma-separated, for local browser sign-in")
  .option("--backend-signin-capabilities", "Print installer sign-in capabilities without starting setup")
  .action(async (opts: { reset?: boolean; port?: string; tunnel?: boolean; backendSignins?: string; backendSigninCapabilities?: boolean }) => {
    const { onboardingBackends, ONBOARDING_BROWSER_BACKENDS, ONBOARDING_CONSOLE_BACKENDS } = await import("./backend-signin-pending.js");
    if (opts.backendSigninCapabilities) {
      console.log(JSON.stringify({ version: 1, setup: true, dashboard: true, installer: true, backends: ONBOARDING_BROWSER_BACKENDS, console: ONBOARDING_CONSOLE_BACKENDS }));
      return;
    }
    const selected = opts.backendSignins === undefined ? undefined : onboardingBackends(opts.backendSignins.split(","));
    if (selected === null || (opts.tunnel && selected?.length)) {
      console.error("Backend sign-in requires canonical backend IDs and a local setup page (no --tunnel)."); process.exit(1);
    }
    const { clearSetupComplete, isSetupComplete } = await import("./setup-marker.js");
    if (opts.reset) {
      console.log(clearSetupComplete(DATA_DIR) ? "Setup marker cleared." : "No setup marker to clear.");
    } else if (isSetupComplete(DATA_DIR)) {
      // Not keyed on fleet.yaml existing: a deleted or truncated config must not
      // reopen a setup page that starts out reachable to whoever finds it.
      console.error("Setup has already been completed. Use `agend setup --reset` to run it again, or edit settings from the dashboard.");
      process.exit(1);
    }
    if (opts.tunnel && opts.port) {
      // Not "ignored": a fixed port behind a tunnel is the one arrangement this
      // whole design exists to prevent, and silently overriding the flag would
      // leave someone believing they got the port they asked for.
      console.error("--tunnel and --port cannot be combined: a tunnelled setup page always binds an ephemeral port.");
      process.exit(1);
    }
    const { loadFleetConfig } = await import("./config.js");
    const fleet = existsSync(FLEET_CONFIG_PATH) ? loadFleetConfig(FLEET_CONFIG_PATH) : { defaults: {}, instances: {} };
    const { SetupHost, resolvePort, SETUP_HOST_TTL_MS } = await import("./setup-host.js");

    // Asked before anything is created: no lock taken, no listener bound, no
    // cloudflared spawned. Every time, because there is no configuration that
    // makes the consequences smaller, and there is no chat channel yet to put a
    // confirmation button in.
    if (opts.tunnel) {
      const { confirmPublicTunnel } = await import("./setup-tunnel-consent.js");
      const { createInterface } = await import("node:readline/promises");
      const consent = await confirmPublicTunnel({
        isTTY: !!process.stdin.isTTY,
        say: line => console.log(line),
        ask: async question => {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          try { return await rl.question(question); } finally { rl.close(); }
        },
      }, Math.round(SETUP_HOST_TTL_MS / 60_000));
      if (!consent.granted) { process.exit(1); }
    }

    // In tunnel mode this ignores `--port`, `health_port` and the default
    // alike: the health port is what the fleet will bind later, and a tunnel
    // that outlived this process would then be pointed at its dashboard.
    const port = resolvePort({
      tunnel: opts.tunnel,
      port: opts.port === undefined ? undefined : Number(opts.port),
      healthPort: fleet.health_port,
    });
    const host = new SetupHost({ dataDir: DATA_DIR, configPath: FLEET_CONFIG_PATH, port, tunnel: opts.tunnel, backendSignIns: selected });
    let started: { port: number; sid: string; code: string; path: string; publicUrl: string | null };
    try {
      started = await host.start();
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
    // Two things, and only the second one is a credential. The link is where
    // the page lives — a random path so nothing finds it by looking — and the
    // code is what proves you are the person who ran this command. Putting the
    // credential in the link would mean a preview fetch, a shell history or a
    // forwarded message carries the whole thing.
    const { formatSetupCode } = await import("./setup-auth.js");
    const pageUrl = started.publicUrl ?? `http://127.0.0.1:${started.port}${started.path}`;
    // A tunnel was asked for and there is no public URL: say why, and say what
    // that means, rather than printing a loopback link under a flag that
    // promised a phone could open it.
    if (opts.tunnel && !started.publicUrl) {
      const { noTunnelBinaryMessage } = await import("./setup-tunnel-consent.js");
      console.log("");
      for (const line of noTunnelBinaryMessage()) console.log(line);
    }
    console.log(`\n  Setup page: ${pageUrl}`);
    console.log(`  Setup code: ${formatSetupCode(started.code)}`);
    console.log("  Open the page, type the code. Five wrong attempts closes it,");
    console.log("  and it closes itself after 15 minutes.\n");
    // Every way this command is asked to stop, not just Ctrl-C: a host that
    // exits without releasing the lock leaves the next `agend start` to prove
    // the pid is stale before it can run.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(signal, () => { void host.shutdown(false, signal.toLowerCase()).then(() => process.exit(0)); });
    }
  });

program
  .command("quickstart")
  .description("CLI guided setup: backend, chat channel, projects, and fleet service (recommended)")
  .action(async () => {
    const { runQuickstart } = await import("./quickstart.js");
    await runQuickstart();
  });

// #3095 Hub (experimental, off by default): `agend hub init` sets up a team Hub on this machine. Nothing Hub-related
// loads unless this command runs.
const hub = program.command("hub").description("AgEnD Hub (experimental): a team Hub where members sign in with the directory");
hub.command("handoff")
  .description("Show this Hub's installation record, pairing steps and stop/uninstall guidance")
  .action(async () => { const { runHubHandoffCommand } = await import("./hub/init/handoff.js"); await runHubHandoffCommand(); });
hub
  .command("init")
  .description("Set up this machine as a team Hub: addresses, browser certificate, directory (LDAPS), administrator, service")
  .action(async () => {
    const { runHubInitCommand } = await import("./hub/init/cli.js");
    await runHubInitCommand();
  });

program
  .command("init")
  .description("Interactive advanced wizard (setup-wizard); for first-run use `agend quickstart` or `agend setup`")
  .action(async () => {
    const { runSetupWizard } = await import("./setup-wizard.js");
    await runSetupWizard();
  });

// The opener is optional (a server or WSL without xdg-open): a spawn failure is an `error` event, and unhandled it
// crashed the command after the link was already printed (#1854). The printed link still works, so say so instead.
function openInBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  const child = spawn(cmd, [url], { detached: true, stdio: "ignore" });
  child.on("error", (err: NodeJS.ErrnoException) => {
    console.error(`Could not open a browser (${cmd}: ${err.code ?? err.message}). Open the link above yourself.`);
  });
  child.unref();
}

program
  .command("web")
  .description("Open the Web UI sign-in page in your browser and print a one-time sign-in code")
  .option("--code", "Only print the sign-in page and code; do not open a browser")
  .option("--backend-signins <backends>", "Open the browser sign-in checklist for these backend IDs")
  .action(async (opts: { code?: boolean; backendSignins?: string }) => {
    const { backendSignInGuide } = await import("./backend-signin-guide.js");
    const guide = backendSignInGuide(opts.backendSignins);
    if (guide === null) { console.error("Use canonical backend IDs for the sign-in checklist."); process.exit(1); }
    const tokenPath = join(DATA_DIR, "web.token");
    if (!existsSync(tokenPath)) {
      console.error("Web token not found. Is the fleet running?");
      process.exit(1);
    }
    const token = readFileSync(tokenPath, "utf-8").trim();
    const { loadFleetConfig } = await import("./config.js");
    const fleet = loadFleetConfig(FLEET_CONFIG_PATH);
    const port = fleet.health_port ?? 19280;
    // The code is minted by the running fleet (it lives in that process's memory), so ask it — with
    // the header token, the one credential a local script has. The token never goes into a URL, and neither does the code
    // in anything printed or sent to a server (the only place it appears is a `#fragment`, below).
    let code: string;
    let lifetime: string;
    let firstInstall = false;
    const link = await import("./web-signin-link.js");
    const { codeDeliveryFor, describeCodeLifetime, webSigninLinks } = link;
    const wsl = link.isWsl();
    // #3270: say where this code will be shown, because that decides how long it may live. Only `--code` printing to an
    // interactive terminal off WSL asks for the first-install hour (`tty`); stdout that is a pipe, a redirect or an install
    // log (`non-tty`) and a code that goes into the launch file's URL (`url`) get the ordinary 5 minutes, and on WSL (where a
    // Windows process counts as loopback and can read this distro's files) nothing is asked for — the fleet refuses it too.
    const delivery = codeDeliveryFor({ printOnly: !!opts.code, stdoutIsTty: process.stdout.isTTY === true, wsl });
    const codeDeliveredByUrl = delivery === "url";
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/auth/issue-code`, {
        method: "POST",
        headers: { "X-Agend-Token": token, ...(delivery ? { "X-Agend-Code-Delivery": delivery } : {}) },
        signal: AbortSignal.timeout(5000),
      });
      const body = await resp.json().catch(() => ({})) as { code?: string; expiresAt?: number; bootstrap?: boolean; error?: string };
      if (!resp.ok || !body.code) {
        console.error(`Could not get a sign-in code: ${body.error ?? resp.statusText}`);
        process.exit(1);
      }
      code = body.code;
      firstInstall = body.bootstrap === true;
      lifetime = describeCodeLifetime((body.expiresAt ?? Date.now()) - Date.now());
    } catch {
      console.error(t("cli.fleet_unreachable", port));
      process.exit(1);
    }
    // #3270: the terminal gets the clean address and the code on every run (a WSL or headless user copies them, and so does
    // anyone whose Snap or Flatpak browser cannot open the launch file). The browser this command opens on this computer
    // reaches `#code=…` through a 0600 launch file — never through a command line, which other users of the machine can
    // read — and the sign-in page clears the fragment from the address bar before doing anything else.
    const links = webSigninLinks(port, code, guide || undefined);
    console.log(`Sign-in page: ${links.display}`);
    console.log(`Code:         ${code}   (works once, valid ${lifetime}${firstInstall ? "; after that run agend web again for a new one" : ""})`);
    if (opts.code) return;
    console.log(link.SIGNIN_FALLBACK_HINT);
    if (!codeDeliveredByUrl) { openInBrowser(links.display); return; }   // WSL: the code stays out of a Windows command line: type it
    let launch: string | null = null;
    try {
      link.sweepSigninLaunchFiles(DATA_DIR, Date.now());
      launch = link.writeSigninLaunchFile(DATA_DIR, links.open);
      link.scheduleSigninLaunchCleanup(launch);
    } catch (err) {
      console.error(`Could not prepare the automatic sign-in (${(err as Error).message}). Type the code on the page instead.`);
    }
    openInBrowser(launch ? link.launchFileArgument(launch) : links.display);
  });

program
  .command("web-token")
  .description("Rotate the web dashboard access token")
  .argument("<action>", "rotate")
  .action(async (action: string) => {
    if (action !== "rotate") {
      console.error(`Unknown action "${action}". Only "rotate" is supported.`);
      process.exit(1);
    }
    const { rotateWebToken } = await import("./web-auth.js");
    rotateWebToken(DATA_DIR);
    // The new token is deliberately not printed: it would land in shell history
    // and scrollback, which is what moving it out of URLs and logs was for.
    console.log("Web token rotated.");
    console.log("Every previously issued dashboard link and browser session is now rejected.");
    console.log("A running fleet picks this up immediately — no restart needed.");
    console.log("Sign in again with `agend web` (prints a one-time code), or /web in your chat channel.");
  });

  program
  .command("view")
  .description("Open the read-only View dashboard in your browser")
  .action(async () => {
    // The View dashboard is open (read-only, no token) — open it directly.
    const { loadFleetConfig } = await import("./config.js");
    const fleet = loadFleetConfig(FLEET_CONFIG_PATH);
    const port = fleet.health_port ?? 19280;
    const url = `http://localhost:${port}/view`;
    console.log(`Opening ${url}`);
    openInBrowser(url);
  });

  program
  .command("validate")
  .description("Validate fleet.yaml and classicBot.yaml")
  .option("--connections", "Only print how many chat connections fleet.yaml has, as CONNECTIONS=<n> (for scripts; CONNECTIONS=unknown and exit 1 when it cannot be read)")
  .action(async (opts: { connections?: boolean }) => {
    const { validateFleetConfig, validateClassicBotConfig, configuredConnectionCount } = await import("./config-validator.js");
    const { readClassicRoomNames } = await import("./classic-channel-manager.js");
    const yaml = (await import("js-yaml")).default;
    if (opts.connections) {
      // #2233: the Windows installer's question — did the setup page make a web-only fleet? Parsed, never grepped.
      let count: number | null = null;
      try { count = configuredConnectionCount(loadYamlKeepingIds(readFileSync(FLEET_CONFIG_PATH, "utf-8"))); } catch { count = null; }
      console.log(`CONNECTIONS=${count ?? "unknown"}`);
      if (count === null) process.exit(1);
      return;
    }
    const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
    const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
    const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
    const dim = (s: string) => `\x1b[90m${s}\x1b[0m`;
    let totalErrors = 0, totalWarnings = 0;

    const check = (label: string, path: string, validator: (c: unknown) => import("./config-validator.js").ValidationResult) => {
      console.log(`\n${label} ${dim(path)}`);
      if (!existsSync(path)) { console.log(`  ${dim("(not found — skipped)")}`); return; }
      let parsed: unknown;
      try { parsed = path === FLEET_CONFIG_PATH ? loadYamlKeepingIds(readFileSync(path, "utf-8")) : yaml.load(readFileSync(path, "utf-8")); }
      catch (e) { totalErrors++; console.log(`  ${red("✗")} YAML parse error: ${(e as Error).message}`); return; }
      const r = validator(parsed);
      for (const err of r.errors) { totalErrors++; console.log(`  ${red("✗")} ${err.path ? dim(err.path + ": ") : ""}${err.message}`); }
      for (const w of r.warnings) { totalWarnings++; console.log(`  ${yellow("⚠")} ${w.path ? dim(w.path + ": ") : ""}${w.message}`); }
      if (r.errors.length === 0 && r.warnings.length === 0) console.log(`  ${green("✓ OK")}`);
    };

    // #2851: guest grants may name ClassicBot rooms; without these names the validator warns that they give nothing.
    check("Fleet", FLEET_CONFIG_PATH, (c) => validateFleetConfig(c, { rooms: readClassicRoomNames(DATA_DIR) }));
    check("ClassicBot", join(DATA_DIR, "classicBot.yaml"), validateClassicBotConfig);

    console.log();
    if (totalErrors > 0) {
      console.log(red(`${totalErrors} error(s)`) + (totalWarnings ? `, ${yellow(`${totalWarnings} warning(s)`)}` : ""));
      process.exit(1);
    }
    if (totalWarnings > 0) { console.log(yellow(`${totalWarnings} warning(s)`)); return; }
    console.log(green("✓ All configs valid"));
  });

// === Schedule commands ===
const schedule = program.command("schedule").description("Manage scheduled tasks");

schedule
  .command("list")
  .description("List all schedules")
  .option("--target <instance>", "Filter by target instance")
  .option("--json", "Output as JSON")
  .action((opts) => {
    const db = openCliSchedulerDb();
    try {
      const schedules = db.list(opts.target);
      if (opts.json) {
        console.log(JSON.stringify(schedules, null, 2));
        return;
      }
      if (schedules.length === 0) {
        console.log("No schedules found.");
        return;
      }
      console.log("ID\t\t\t\t\tLabel\t\t\tCron\t\tTarget\tEnabled\tLast Status");
      for (const s of schedules) {
        console.log(`${s.id}\t${s.label ?? "-"}\t${s.cron}\t${s.target}\t${s.enabled ? "✅" : "❌"}\t${s.last_status ?? "-"}`);
      }
    } finally {
      db.close();
    }
  });

schedule
  .command("add")
  .description("Add a new schedule")
  .requiredOption("--cron <expr>", "Cron expression")
  .requiredOption("--target <instance>", "Target instance")
  .requiredOption("--message <text>", "Message to send on trigger")
  .option("--label <text>", "Human-readable name")
  .option("--timezone <tz>", "IANA timezone", "Asia/Taipei")
  .action((opts) => {
    // Validate cron expression
    try { new Cron(opts.cron, { timezone: opts.timezone }); } catch (err) {
      console.error(`Invalid cron expression: ${(err as Error).message}`);
      process.exit(1);
    }
    const db = openCliSchedulerDb();
    try {
      const s = db.create({
        cron: opts.cron,
        message: opts.message,
        source: opts.target,
        target: opts.target,
        reply_chat_id: "",
        reply_thread_id: null,
        label: opts.label,
        timezone: opts.timezone,
      });
      console.log(`Created schedule ${s.id}`);
      signalFleetReload();
    } finally {
      db.close();
    }
  });

schedule
  .command("update")
  .description("Update an existing schedule")
  .argument("<id>", "Schedule ID")
  .option("--cron <expr>", "New cron expression")
  .option("--message <text>", "New message")
  .option("--target <instance>", "New target instance")
  .option("--label <text>", "New label")
  .option("--timezone <tz>", "New timezone")
  .option("--enabled <bool>", "Enable/disable (true/false)")
  .action((id, opts) => {
    const db = openCliSchedulerDb();
    try {
      const params: Record<string, unknown> = {};
      if (opts.cron) params.cron = opts.cron;
      if (opts.message) params.message = opts.message;
      if (opts.target) params.target = opts.target;
      if (opts.label) params.label = opts.label;
      if (opts.timezone) params.timezone = opts.timezone;
      if (opts.enabled !== undefined) params.enabled = opts.enabled === "true";
      db.update(id, params);
      console.log(`Updated schedule ${id}`);
      signalFleetReload();
    } finally {
      db.close();
    }
  });

schedule
  .command("delete")
  .description("Delete a schedule")
  .argument("<id>", "Schedule ID")
  .action((id) => {
    const db = openCliSchedulerDb();
    try {
      db.delete(id);
      console.log(`Deleted schedule ${id}`);
      signalFleetReload();
    } finally {
      db.close();
    }
  });

schedule
  .command("enable")
  .description("Enable a schedule")
  .argument("<id>", "Schedule ID")
  .action((id) => {
    const db = openCliSchedulerDb();
    try {
      db.update(id, { enabled: true });
      console.log(`Enabled schedule ${id}`);
      signalFleetReload();
    } finally {
      db.close();
    }
  });

schedule
  .command("disable")
  .description("Disable a schedule")
  .argument("<id>", "Schedule ID")
  .action((id) => {
    const db = openCliSchedulerDb();
    try {
      db.update(id, { enabled: false });
      console.log(`Disabled schedule ${id}`);
      signalFleetReload();
    } finally {
      db.close();
    }
  });

schedule
  .command("history")
  .description("Show schedule run history")
  .argument("<id>", "Schedule ID")
  .option("--limit <n>", "Number of runs to show", "20")
  .action((id, opts) => {
    const db = openCliSchedulerDb();
    try {
      const runs = db.getRuns(id, parseInt(opts.limit, 10));
      if (runs.length === 0) {
        console.log("No runs found.");
        return;
      }
      console.log("Time\t\t\tStatus\t\t\tDetail");
      for (const r of runs) {
        console.log(`${r.triggered_at}\t${r.status}\t${r.detail ?? ""}`);
      }
    } finally {
      db.close();
    }
  });

schedule
  .command("trigger", { hidden: true })
  .argument("[id]", "Schedule ID")
  .action(() => {
    console.error(t("cli.schedule_trigger_removed"));
    process.exitCode = 1;
  });

// === Chat Export ===
program
  .command("export-chat")
  .description("Export fleet activity as a shareable HTML chat log")
  .option("--from <time>", "Start time (ISO or HH:MM for today)")
  .option("--to <time>", "End time (ISO or HH:MM for today)")
  .option("-o, --output <path>", "Output file path")
  .action(async (opts: { from?: string; to?: string; output?: string }) => {
    const { exportChat } = await import("./chat-export.js");

    // Resolve --from/--to to the UTC "YYYY-MM-DD HH:MM:SS" format the event-db
    // stores. HH:MM shorthand is LOCAL time today; a full date/datetime is parsed
    // per its own form (bare = local, Z/offset = as given) then normalized to UTC.
    const { resolveTz, localWallToUtcDb, localTodayDate } = await import("./tz-utils.js");
    const tz = resolveTz();
    const resolveTime = (t?: string) => {
      if (!t) return undefined;
      if (/^\d{2}:\d{2}$/.test(t)) {
        return localWallToUtcDb(`${localTodayDate(tz)} ${t}:00`, tz);
      }
      const d = new Date(t);
      return Number.isNaN(d.getTime()) ? t : d.toISOString().slice(0, 19).replace("T", " ");
    };

    const dbPath = join(DATA_DIR, "events.db");
    const html = exportChat(dbPath, { from: resolveTime(opts.from), to: resolveTime(opts.to) });
    const outPath = opts.output ?? `chat-export-${Date.now()}.html`;
    const { writeFileSync } = await import("node:fs");
    writeFileSync(outPath, html, "utf-8");
    console.log(`Chat exported to ${outPath}`);
  });

// === Export / Import ===
function archiveCommandError(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

program
  .command("export")
  .description("Export configuration for migration to another device")
  .argument("[output]", "Output file path")
  .option("--full", "Include all instance data (not just config)")
  .option("--restore", "Back up Fleet state, sign-ins, secrets and each agent's current conversation. Stop the Fleet and its CLIs first.")
  .action(async (output?: string, opts?: { full?: boolean; restore?: boolean }) => {
    const { exportConfig } = await import("./export-import.js");
    await exportConfig(DATA_DIR, output, opts?.full ?? false, opts?.restore).catch(archiveCommandError);
  });

program
  .command("import")
  .description("Import configuration from an export file")
  .argument("<file>", "Path to export tarball")
  .action(async (file: string) => {
    const { importConfig } = await import("./export-import.js");
    await importConfig(DATA_DIR, file).catch(archiveCommandError);
  });

// === Quick management commands ===

async function fuzzyMatch(query: string, names: string[]): Promise<string | null> {
  const q = query.toLowerCase();
  // Exact match
  const exact = names.find(n => n.toLowerCase() === q);
  if (exact) return exact;
  // Starts with
  const starts = names.filter(n => n.toLowerCase().startsWith(q));
  if (starts.length === 1) return starts[0];
  // Contains
  const contains = names.filter(n => n.toLowerCase().includes(q));
  if (contains.length === 1) return contains[0];
  if (contains.length > 1) {
    // Interactive selection
    console.log(`Multiple matches for "${query}":`);
    for (let i = 0; i < contains.length; i++) {
      console.log(`  ${i + 1}) ${contains[i]}`);
    }
    const { createInterface } = await import("node:readline");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise<string>(resolve => {
      rl.question("Select [1]: ", resolve);
    });
    rl.close();
    const idx = parseInt(answer.trim() || "1", 10) - 1;
    if (idx >= 0 && idx < contains.length) return contains[idx];
    console.error("Invalid selection.");
    process.exit(1);
  }
  return null;
}

async function resolveInstance(query: string | undefined, config: import("./types.js").FleetConfig): Promise<string> {
  const namesRaw = await listInstanceNames(config);
  const names = [...new Set(namesRaw)];

  const { assignDisplayLabels } = await import("./topic-commands.js");
  const entries = names.map(name => ({
    name,
    displayName: (config.instances[name] as { display_name?: string } | undefined)?.display_name ?? null,
  }));
  const labelMap = assignDisplayLabels(entries);

  // Build candidates with 1-based row index and status, matching ls order.
  const candidates: import("./ls-attach-resolve.js").Candidate[] = names.map((name, i) => ({
    idx: i + 1,
    realName: name,
    displayLabel: labelMap.get(name) ?? name,
    teams: getTeamsForInstance(config, name),
    status: getInstanceStatusStandalone(name),
  }));

  const { resolveCandidate } = await import("./ls-attach-resolve.js");

  // No argument on a TTY: show interactive picker.
  if (query === undefined) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      console.error("No instance specified.");
      process.exit(1);
    }
    return interactivePicker(candidates);
  }

  const result = resolveCandidate(query, candidates);

  if (result.kind === "exact") return result.candidate.realName;

  if (result.kind === "ambiguous") {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      console.log(`"${query}" matches multiple instances:`);
      const { ambiguityLine } = await import("./ls-attach-resolve.js");
      const { computeLsNameWidth: cnw } = await import("./ls-rows.js");
      const maxNameW = cnw(result.candidates.map(c => c.realName), 0);
      for (const c of result.candidates) {
        console.log(ambiguityLine(c, maxNameW));
      }
      return interactivePicker(result.candidates);
    }
    const names2 = result.candidates.map(c => `${c.displayLabel} (${c.realName})`).join(", ");
    console.error(`"${query}" matches multiple instances: ${names2}. Use the real name.`);
    process.exit(1);
  }

  // kind === "none" — show top-5 fuzzy suggestions, not the full list.
  const suggestions = result.suggestions;
  if (suggestions.length > 0) {
    console.error(`No instance matching "${query}". Did you mean:`);
    for (const c of suggestions) {
      console.error(`  ${String(c.idx).padStart(2)}) ${c.displayLabel}  (${c.realName})`);
    }
  } else {
    console.error(`No instance matching "${query}". Run "agend ls" to see all instances.`);
  }
  process.exit(1);
}

async function interactivePicker(candidates: import("./ls-attach-resolve.js").Candidate[]): Promise<string> {
  const running = candidates.filter(c => c.status === "running");
  const rest = candidates.filter(c => c.status !== "running");
  const ordered = [...running, ...rest];

  const { pickerDefaultIdx } = await import("./ls-attach-resolve.js");
  const defaultIdx = pickerDefaultIdx(ordered);

  const { pickerLine } = await import("./ls-attach-resolve.js");
  const { computeLsNameWidth: cnwPicker } = await import("./ls-rows.js");
  const maxNameW = cnwPicker(ordered.map(c => c.realName), 0);

  console.log("Select an instance:");
  for (const c of ordered) {
    console.log(pickerLine(c, maxNameW));
  }

  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Use the unambiguous #N form so Enter always selects the displayed-first
  // row, even when its global idx matches a digit-string real name.
  const answer = await new Promise<string>(resolve => rl.question(`\nRow number or name [#${defaultIdx}]: `, resolve));
  rl.close();
  const trimmed = answer.trim() || `#${defaultIdx}`;

  // Accept a number or re-run resolution.
  const { resolveCandidate } = await import("./ls-attach-resolve.js");
  const reResult = resolveCandidate(trimmed, candidates);
  if (reResult.kind === "exact") return reResult.candidate.realName;

  console.error(`Invalid selection "${trimmed}".`);
  process.exit(1);
}



function getInstanceStatusStandalone(name: string): "running" | "paused" | "stopped" | "crashed" {
  if (hasPausedMarker(join(DATA_DIR, "instances", name))) return "paused";
  // daemon.pid is the shared FleetManager PID, so it remains alive when one
  // CLI has entered the persisted 3-crashes circuit breaker. Consult that
  // marker before using daemon.pid as a fallback.
  try {
    const crash = JSON.parse(readFileSync(join(DATA_DIR, "instances", name, "crash-state.json"), "utf8"));
    if (Number(crash?.crashesInWindow) >= 3) return "crashed";
  } catch { /* no valid crash-loop marker */ }
  const pidPath = join(DATA_DIR, "instances", name, "daemon.pid");
  if (!existsSync(pidPath)) return "stopped";
  const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
  try {
    process.kill(pid, 0);
    return "running";
  } catch {
    return "crashed";
  }
}

function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")              // CSI (covers all)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")   // OSC
    .replace(/\x1b\([A-Z]/g, "")                           // Character set
    .replace(/\x1b[=>]/g, "")                              // Keypad mode
    .replace(/\r/g, "")                                     // Carriage returns
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0e-\x1f]/g, "");                // Control chars
}

function getTeamsForInstance(config: import("./types.js").FleetConfig, instanceName: string): string[] {
  if (!config.teams) return [];
  return Object.entries(config.teams)
    .filter(([, t]) => t.members.includes(instanceName))
    .map(([name]) => name);
}

/** Row collection + shared formatters live in ls-rows.ts (importable by tests;
 * this entry point self-executes via program.parse()). */

/**
 * Every instance name the CLI accepts: fleet.yaml instances plus the
 * dynamically-created ClassicBot ones. Shared by `resolveInstance` (fuzzy
 * matching for `attach`) and `ls --names-only` (shell completion), so the
 * candidates offered by tab-completion are exactly the ones `attach` resolves.
 */
async function listInstanceNames(config: import("./types.js").FleetConfig): Promise<string[]> {
  const names = Object.keys(config.instances);
  try {
    const classicPath = join(DATA_DIR, "classicBot.yaml");
    if (existsSync(classicPath)) {
      const yamlMod = (await import("js-yaml")).default;
      const classic = yamlMod.load(readFileSync(classicPath, "utf-8")) as { channels?: Record<string, { name?: string; channelId?: string; instanceName?: string }> } | null;
      if (classic?.channels) {
        for (const [key, val] of Object.entries(classic.channels)) {
          // New format persists instanceName; old format keyed by channelId.
          if (val.instanceName) { names.push(val.instanceName); continue; }
          const channelId = val.channelId ?? key;
          const chName = (val.name ?? channelId).toLowerCase().replace(/[^\p{L}\d-]/gu, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "project";
          names.push(`classic-${chName}-${channelId.slice(-4)}`);
        }
      }
    }
  } catch { /* ignore */ }
  return names;
}

async function lsAction(opts: { json?: boolean; namesOnly?: boolean; resources?: boolean; running?: boolean; team?: string; backend?: string; display?: boolean }): Promise<void> {
    const yaml = (await import("js-yaml")).default;
    const config = (loadYamlKeepingIds(readFileSync(FLEET_CONFIG_PATH, "utf-8")) ?? {}) as import("./types.js").FleetConfig;
    // A fleet.yaml without an `instances:` section is an empty fleet (as `agend doctor` and the fleet read it), not a crash.
    if (!config.instances || typeof config.instances !== "object") config.instances = {};
    const names = Object.keys(config.instances);

    // --names-only feeds shell completion, so it must return before any tmux or
    // status work (a tab press should not wait on the fleet) and must print
    // nothing but names — a "no instances" notice would become a candidate.
    if (opts.namesOnly) {
      const { validateNamesOnlyFilters } = await import("./ls-attach-resolve.js");
      const filterErr = validateNamesOnlyFilters(opts);
      if (filterErr) { console.error(filterErr); process.exit(1); }
      for (const n of await listInstanceNames(config)) console.log(n);
      return;
    }

    // Keep the existing JSON row-array contract and the fast completion path.
    const printResources = async () => {
      if (!opts.resources || opts.json) return;
      try {
        const { collectResourceReport, formatResourceReport } = await import("./resource-report.js");
        console.log(formatResourceReport(await collectResourceReport(DATA_DIR)));
      } catch {
        console.log(t("resources.report_unknown"));
      }
    };

    // Load classic channels from classicBot.yaml (keyed by channelId)
    const classicPath = join(DATA_DIR, "classicBot.yaml");
    interface ClassicEntry { name?: string; backend?: string; createdBy?: string; createdAt?: string; channelId?: string; adapterId?: string; instanceName?: string }
    interface ClassicBotConfig { defaults?: { backend?: string }; channels?: Record<string, ClassicEntry> }
    let classicConfig: ClassicBotConfig | null = null;
    try {
      if (existsSync(classicPath)) classicConfig = yaml.load(readFileSync(classicPath, "utf-8")) as ClassicBotConfig;
    } catch { /* ignore */ }

    const allNames = [...names];
    const classicNames = new Set<string>();
    const classicBackends = new Map<string, string>();
    const classicChannelIdByName = new Map<string, string>();
    if (classicConfig?.channels) {
      const classicDefault = classicConfig.defaults?.backend || config.defaults?.backend || "claude-code";
      for (const [key, val] of Object.entries(classicConfig.channels)) {
        // New format stores channelId + instanceName explicitly; old format used
        // the map key as the channelId and had no adapter suffix.
        const channelId = val.channelId ?? key;
        const chName = (val.name ?? channelId).toLowerCase().replace(/[^\p{L}\d-]/gu, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "project";
        const iName = val.instanceName ?? `classic-${chName}-${channelId.slice(-4)}`;
        if (!allNames.includes(iName)) {
          allNames.push(iName);
          classicNames.add(iName);
          classicBackends.set(iName, val.backend || classicDefault);
          classicChannelIdByName.set(iName, channelId);
        }
      }
    }

    if (allNames.length === 0) {
      console.log("No instances configured.");
      // The same hint `agend doctor` gives for this file.
      console.log("Hint: no general_topic instance — there is no general dispatcher to receive un-topic'd messages. Run `agend doctor`.");
      await printResources();
      return;
    }

    // Resolve tmux pane PIDs for memory measurement (concurrently — one
    // slow window must not stall the rest).
    const { TmuxManager } = await import("./tmux-manager.js");
    const { getTmuxSession } = await import("./config.js");
    const sessionName = getTmuxSession();
    const pidByName = new Map<string, number>();
    try {
      const windows = await TmuxManager.listWindows(sessionName);
      const pids = await Promise.all(
        windows.map(w => TmuxManager.getPanePid(sessionName, w.id).catch(() => null)),
      );
      windows.forEach((w, i) => { if (pids[i]) pidByName.set(w.name, pids[i] as number); });
    } catch { /* tmux not running */ }

    // Determine platform source for each instance
    const { chatConnections } = await import("./web-only-fleet.js");
    const channelList = chatConnections(config);
    const channelTypes = new Set<string>(channelList.map(ch => ch.type).filter(Boolean));
    const singleSource = channelTypes.size === 1
      ? (channelTypes.has("telegram") ? "TG" : channelTypes.has("discord") ? "DC" : "—")
      : null;

    // A fleet instance's source is the adapter the fleet routes it by: its channel_id, else the first connection
    // (FleetManager.getInstanceAdapterId) — never guessed from its topic id, so `ls` and routing cannot disagree.
    const typeByAdapter = new Map(channelList.map((ch) => [ch.id ?? ch.type, ch.type] as const));
    const firstAdapter = channelList[0] ? (channelList[0].id ?? channelList[0].type) : undefined;
    const sourceOfType = (type: string | undefined): string => (type === "telegram" ? "TG" : type === "discord" ? "DC" : "—");
    const { isNativeExecInstance } = await import("./native-instance-registry.js");
    const getSource = (name: string, inst?: Record<string, unknown>): string => {
      // A Windows exec agent has no chat binding (getInstanceAdapterId gives none): no source, in any fleet. A pane keeps its own.
      if (inst && isNativeExecInstance(inst as Parameters<typeof isNativeExecInstance>[0])) return "—";
      if (singleSource) return singleSource;
      if (classicNames.has(name)) {
        // Telegram IDs are short/negative, Discord snowflakes are 17+ digits.
        const matchedChId = classicChannelIdByName.get(name) ?? "";
        return matchedChId.startsWith("-") || matchedChId.length < 17 ? "TG" : "DC";
      }
      const bound = typeof inst?.channel_id === "string" && inst.channel_id ? inst.channel_id : firstAdapter;
      return sourceOfType(bound === undefined ? undefined : typeByAdapter.get(bound));
    };

    // Row collection runs concurrently (see ls-rows.ts): the per-instance
    // tmux captures overlap instead of stacking their 2s bounds serially.
    const { collectLsRows, capturePaneAsync, enrichLsRowsFromFleetApi, formatTimeSince, lsStatusIcon, lsStatusLabel, displayWidth, computeLsNameWidth, padToDisplayWidth } =
      await import("./ls-rows.js");
    const { tmuxSocket } = await import("./tmux-binary.js");
    const socketName = tmuxSocket();
    const rows = await collectLsRows(
      allNames.map(name => {
        const isClassic = classicNames.has(name);
        const inst = config.instances[name];
        return {
          name,
          isClassic,
          status: getInstanceStatusStandalone(name),
          teams: isClassic ? ["(classic)"] : getTeamsForInstance(config, name),
          backend: isClassic
            ? (classicBackends.get(name) ?? "claude-code")
            : ((inst as unknown as Record<string, unknown>)?.backend as string ?? config.defaults?.backend ?? "claude-code"),
          source: getSource(name, inst as unknown as Record<string, unknown>),
        };
      }),
      {
        dataDir: DATA_DIR,
        pidByName,
        capturePane: target => capturePaneAsync(sessionName, socketName, target),
      },
    );

    // Enrich with idle state from fleet API (if fleet is running; M-4728: the
    // request carries the CLI header token, or the gate answers 401 and every
    // running row falls through to Idle).
    await enrichLsRowsFromFleetApi(rows, {
      port: (config as any).health_port ?? 19280,
      dataDir: DATA_DIR,
      classicNames,
    });

    // Assign stable global indices BEFORE any filtering (#P2-1 — filters must not
    // renumber rows, so `agend attach N` always resolves the same instance).
    const { applyLsFilters } = await import("./ls-attach-resolve.js");
    const allRowsIndexed = rows.map((r, i) => ({ ...r, globalIdx: i + 1 }));

    // Apply --running / --team / --backend CLI filters. Done before --json so
    // `ls --json --running` honours the flag (#P2-2).
    const filteredMeta = applyLsFilters(
      allRowsIndexed.map(r => ({
        globalIdx: r.globalIdx,
        realName: r.name,
        displayLabel: r.name,
        status: (r.status ?? "stopped") as "running" | "paused" | "stopped" | "crashed",
        teams: r.teams,
        backend: r.backend,
      })),
      { running: opts.running, team: opts.team, backend: opts.backend },
    );
    const filteredNames = new Set(filteredMeta.map(m => m.realName));
    const displayRows = allRowsIndexed.filter(r => filteredNames.has(r.name));

    if (opts.json) {
      // Strip internal globalIdx from JSON output to keep the schema stable.
      console.log(JSON.stringify(displayRows.map(({ globalIdx: _idx, ...rest }) => rest), null, 2));
      return;
    }

    // Merged State column (#1052): one glyph per lifecycle/execution state,
    // shared with /status via ls-rows (○ paused, ✗ stopped).
    const statusIcon = lsStatusIcon;
    const statusLabel = lsStatusLabel;
    const padDisplay = (s: string, width: number): string => s + " ".repeat(Math.max(0, width - displayWidth(s)));

    // Human table only: display labels, never long ids (#1301), unique
    // across the fleet (#1305 P2-1). --json and --names-only above keep the
    // real names (machine use + attach target).
    const { assignDisplayLabels } = await import("./topic-commands.js");
    const { lsDisplayAnnotation } = await import("./ls-attach-resolve.js");
    const lsLabels = assignDisplayLabels(displayRows.map((r) => ({
      name: r.name,
      displayName: (config.instances[r.name] as { display_name?: string } | undefined)?.display_name,
    })));
    const displayLabel = (row: { name: string; classic: boolean }): string =>
      lsLabels.get(row.name) ?? row.name;

    // Columns: # (global row number), Name (real, full, copyable), then the rest.
    // Display name (if set) appears at the end of the row as context — secondary.
    const numW = 3;
    const nameW = computeLsNameWidth(displayRows.map(r => r.name));
    const backendW = 14;
    const statusW = 12;
    const teamW = 20;
    const srcW = 4;
    const ctxW = 8;
    const memW = 8;

    console.log(
      "#".padEnd(numW) +
      "Name".padEnd(nameW) +
      "Backend".padEnd(backendW) +
      "Status".padEnd(statusW) +
      "Team".padEnd(teamW) +
      "Src".padEnd(srcW) +
      "Ctx".padEnd(ctxW) +
      "Mem".padEnd(memW) +
      "Activity"
    );
    console.log("\u2500".repeat(numW + nameW + backendW + statusW + teamW + srcW + ctxW + memW + 10));

    for (const r of displayRows) {
      const teamStr = r.teams.length > 0 ? r.teams.join(",") : "-";
      const ctxStr = r.context != null ? `${Math.round(r.context)}%` : "-";
      const memStr = r.memMb != null ? `${r.memMb}MB` : "-";
      // M-3674: a person's side, then the last turn another agent started ("2d ago · agent 3m ago").
      const actStr = r.lastAgentTurn ? `${r.lastActivity ?? "-"} · agent ${r.lastAgentTurn}` : r.lastActivity ?? "-";
      const dispAnnotation = lsDisplayAnnotation(r.name, displayLabel(r), opts.display ?? false);

      console.log(
        String(r.globalIdx).padEnd(numW) +
        padToDisplayWidth(r.name, nameW) +
        r.backend.padEnd(backendW) +
        statusIcon(r.status, r.idle, (r as any).state) + " " + statusLabel(r.status, r.idle, (r as any).state).padEnd(statusW - 2) +
        padDisplay(teamStr, teamW) +
        r.source.padEnd(srcW) +
        ctxStr.padEnd(ctxW) +
        memStr.padEnd(memW) +
        actStr +
        dispAnnotation
      );
    }

    // System memory footer
    const totalMemMb = displayRows.reduce((sum, r) => sum + (r.memMb ?? 0), 0);
    const runningCount = displayRows.filter(r => r.status === "running").length;
    const pausedCount = displayRows.filter(r => r.status === "paused").length;
    const totalGB = totalmem() / (1024 ** 3);
    const usedGB = (totalmem() - freemem()) / (1024 ** 3);
    console.log(`\nInstances: ${runningCount} running, ${pausedCount} paused | Fleet Mem: ${(totalMemMb / 1024).toFixed(1)} GB | System Memory: ${usedGB.toFixed(1)} / ${totalGB.toFixed(1)} GB`);
    await printResources();
    // #1003: a working completion nobody knew to install. Tell the person at
    // the terminal once per `ls` while nothing is installed — file checks only,
    // no shell spawned, so ls stays fast.
    if (process.stdout.isTTY) {
      const { completionTipNeeded } = await import("./completion-install.js");
      if (completionTipNeeded()) console.log("Tip: agend completion install  — then agend attach <TAB> completes instance names.");
    }
}

function addLsOptions(cmd: Command) {
  return cmd
    .option("--json", "Output as JSON")
    .option("--names-only", "Print instance names one per line (for shell completion)")
    .option("--resources", "Also report workspace disk usage, unregistered instance directories, and host memory/swap (text only); `agend fleet status` is a hidden alias of this")
    .option("--running", "Show only running instances")
    .option("--team <name>", "Filter by team name")
    .option("--backend <name>", "Filter by backend (exact match)")
    .option("--display", "Show display names as last column");
}

addLsOptions(program.command("ls").description("List all instances with status, backend, team, and last activity"))
  .action(async (opts: { json?: boolean; namesOnly?: boolean; resources?: boolean; running?: boolean; team?: string; backend?: string; display?: boolean }) => {
    await lsAction(opts);
  });

addLsOptions(program.command("status", { hidden: true }).description("Alias of `agend ls`"))
  .action(async (opts: { json?: boolean; namesOnly?: boolean; resources?: boolean; running?: boolean; team?: string; backend?: string; display?: boolean }) => {
    await lsAction(opts);
  });

program
  .command("completion")
  .description("Print a shell completion script, install it, or check it (bash or zsh)")
  .argument("<target>", `"install", "status", or a shell to print for (${COMPLETION_SHELLS.join(", ")})`)
  .argument("[shell]", "with install/status: limit to one shell (default: detect)")
  .option("--modify-rc", "with install: authorize adding the eval line to ~/.zshrc (or ~/.bashrc when bash-completion is not loaded)")
  .option("--refresh", "with install: only rewrite artifacts that already exist (used by agend update)")
  .addHelpText("after", `
Recommended:
  agend completion install          # bash: static file, no rc edit; zsh: prints what to do
  agend completion install --modify-rc   # also add the rc line (zsh, or bash without bash-completion)
  agend completion status           # does <TAB> actually work in a new shell?

Manual (fallback):
  bash   echo 'eval "$(agend completion bash)"' >> ~/.bashrc
  zsh    echo 'eval "$(agend completion zsh)"'  >> ~/.zshrc

Then reload the shell. Tab-completes instance names for \`agend attach\` and
\`agend fleet start|stop|restart\`, and subcommands elsewhere.`)
  .action(async (target: string, shellArg: string | undefined, opts: { modifyRc?: boolean; refresh?: boolean }) => {
    // Subcommand names come from commander itself, so the script can't drift
    // out of sync with the CLI the way a hardcoded list would.
    const fleetCmd = program.commands.find(c => c.name() === "fleet");
    const visible = (cmds: readonly Command[]) =>
      cmds.filter(c => !(c as Command & { _hidden?: boolean })._hidden).map(c => c.name());
    const spec = {
      topLevel: visible(program.commands),
      fleetSub: visible(fleetCmd?.commands ?? []),
      instanceCommands: ["attach"],
      fleetInstanceCommands: ["start", "stop", "restart"],
    };

    if (target === "status") {
      const { detectShells, completionStatus } = await import("./completion-install.js");
      if (shellArg && !(COMPLETION_SHELLS as readonly string[]).includes(shellArg)) {
        console.error(`Unsupported shell: ${shellArg}. Supported: ${COMPLETION_SHELLS.join(", ")}`);
        process.exit(2);
      }
      const shells = shellArg ? [shellArg as CompletionShell] : detectShells();
      if (shells.length === 0) { console.log("  No bash or zsh detected."); return; }
      for (const r of completionStatus(shells)) console.log(`  ${r.shell}: ${r.state} — ${r.detail}`);
      return;
    }

    if (target === "install") {
      const { detectShells, installCompletions, probeBashCompletion } = await import("./completion-install.js");
      const { zshCompletion } = await import("./completion.js");
      if (shellArg && !(COMPLETION_SHELLS as readonly string[]).includes(shellArg)) {
        console.error(`Unsupported shell: ${shellArg}. Supported: ${COMPLETION_SHELLS.join(", ")}`);
        process.exit(2);
      }
      const shells = shellArg ? [shellArg as CompletionShell] : detectShells();
      if (shells.length === 0) {
        console.log("  No bash or zsh detected — nothing to install.");
        return;
      }
      const results = installCompletions(
        { bash: completionScript("bash", spec), zshFpath: zshCompletion(spec, "fpath") },
        shells,
        // #1003: the bash file only works where bash-completion is loaded;
        // check the user's real interactive bash instead of assuming it.
        { modifyRc: opts.modifyRc, refresh: opts.refresh, bashCompletionActive: () => probeBashCompletion() },
      );
      let active = false;
      for (const r of results) {
        if (r.status === "hint") console.log(`  ${r.shell}: ${r.hint}`);
        else if (r.status === "skipped") { /* refresh mode, nothing was installed before */ }
        else { active = true; console.log(`  ${r.shell}: completion ${r.status}${r.path ? ` (${r.path})` : ""}`); }
      }
      if (active && !opts.refresh) {
        console.log("  Open a new terminal (or reload your shell rc) to use it — e.g. agend attach <TAB>.");
      }
      return;
    }

    if (!(COMPLETION_SHELLS as readonly string[]).includes(target)) {
      console.error(`Unsupported target: ${target}. Supported: install, status, ${COMPLETION_SHELLS.join(", ")}`);
      process.exit(2);
    }
    console.log(completionScript(target as CompletionShell, spec));
  });

program
  .command("health")  .description("Live fleet health of running instances (HTTP, tmux, IPC); for host/setup diagnostics use `agend doctor`")
  .option("--json", "Output as JSON")
  .option("-q, --quiet", "One-line summary only")
  .action(async (opts: { json?: boolean; quiet?: boolean }) => {
    const { loadFleetConfig } = await import("./config.js");
    const { TmuxManager } = await import("./tmux-manager.js");
    const { getTmuxSession } = await import("./config.js");

    if (!existsSync(FLEET_CONFIG_PATH)) {
      console.error("No fleet config found. Run: agend quickstart");
      process.exit(2);
    }
    const config = loadFleetConfig(FLEET_CONFIG_PATH);
    const port = config.health_port ?? 19280;
    const sessionName = getTmuxSession();
    const names = Object.keys(config.instances);

    // Try HTTP first for rich data, fallback to local files
    let fleetUp = false;
    let fleetPid: number | null = null;
    let uptime = 0;
    let fleetApiData: Record<string, { ipc: boolean; rateLimits: { five_hour_pct: number; seven_day_pct: number } | null; lastActivity: number | null }> = {};

    const pidPath = join(DATA_DIR, "fleet.pid");
    try {
      const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
      process.kill(pid, 0);
      fleetPid = pid;
      fleetUp = true;
    } catch { /* fleet not running */ }

    if (fleetUp) {
      try {
        const resp = await fetch(`http://127.0.0.1:${port}/api/fleet`, { signal: AbortSignal.timeout(3000) });
        const data = await resp.json() as { uptime_seconds?: number; instances?: Array<{ name: string; ipc: boolean; idle?: boolean; rateLimits: { five_hour_pct: number; seven_day_pct: number } | null; lastActivity: number | null }> };
        uptime = data.uptime_seconds ?? 0;
        for (const inst of data.instances ?? []) {
          fleetApiData[inst.name] = { ipc: inst.ipc, rateLimits: inst.rateLimits, lastActivity: inst.lastActivity };
        }
      } catch { /* API not reachable, use local data */ }
    }

    // Tmux windows
    const tmuxWindows = new Set<string>();
    try {
      const windows = await TmuxManager.listWindows(sessionName);
      for (const w of windows) tmuxWindows.add(w.name);
    } catch { /* tmux not running */ }

    // Per-instance health
    type HealthStatus = "ok" | "idle" | "degraded" | "no-ipc" | "crash" | "stopped" | "paused";
    interface InstanceHealth {
      name: string;
      status: HealthStatus;
      issues: string[];
      general: boolean;
    }

    const results: InstanceHealth[] = names.map(name => {
      const instConfig = config.instances[name];
      const isGeneral = instConfig.general_topic === true;
      const issues: string[] = [];

      // Process alive?
      const procStatus = getInstanceStatusStandalone(name);
      if (procStatus === "crashed") {
        issues.push("Process dead (daemon.pid stale)");
        // Check crash-state.json
        const crashState = join(DATA_DIR, "instances", name, "crash-state.json");
        if (existsSync(crashState)) issues.push("Crash loop detected (crash-state.json present)");
        return { name, status: "crash" as HealthStatus, issues, general: isGeneral };
      }
      if (procStatus === "stopped") {
        return { name, status: "stopped" as HealthStatus, issues: ["Not running"], general: isGeneral };
      }
      // Paused instances have no tmux window by design — skip running-only checks
      if (procStatus === "paused") {
        return { name, status: "paused" as HealthStatus, issues: [], general: isGeneral };
      }

      // Tmux window alive?
      if (!tmuxWindows.has(name)) issues.push("Tmux window missing");

      // IPC connected? (from API data)
      const api = fleetApiData[name];
      if (api && !api.ipc) issues.push("IPC disconnected");

      // Rate limits
      const rl = api?.rateLimits;
      if (rl && rl.five_hour_pct >= 90) issues.push(`Rate limited (5h: ${Math.round(rl.five_hour_pct)}%)`);
      if (rl && rl.seven_day_pct >= 95) issues.push(`Weekly limit critical (7d: ${Math.round(rl.seven_day_pct)}%)`);

      // Idle check
      const lastAct = api?.lastActivity;
      const idleMs = lastAct ? Date.now() - lastAct : null;
      const idleHours = idleMs ? idleMs / 3600000 : null;
      if (idleHours && idleHours > 1) issues.push(`Idle ${Math.round(idleHours)}h`);

      // Determine status
      let status: HealthStatus = "ok";
      if (issues.some(i => i.includes("Tmux") || i.includes("IPC"))) status = "no-ipc";
      if (issues.some(i => i.includes("Rate") || i.includes("Weekly"))) status = "degraded";
      if (issues.some(i => i.includes("Idle")) && status === "ok") status = "idle";

      return { name, status, issues, general: isGeneral };
    });

    // Fleet classification
    const crashed = results.filter(r => r.status === "crash");
    const problems = results.filter(r => r.status !== "ok" && r.status !== "idle" && r.status !== "stopped" && r.status !== "paused");
    const healthy = results.filter(r => r.status === "ok" || r.status === "idle");
    const stopped = results.filter(r => r.status === "stopped");
    const paused = results.filter(r => r.status === "paused");
    const generalDown = results.some(r => r.general && r.status !== "ok" && r.status !== "idle" && r.status !== "paused");

    let classification: "healthy" | "degraded" | "unhealthy";
    if (generalDown || crashed.length > 0) classification = "unhealthy";
    else if (problems.length > 0) classification = "degraded";
    else classification = "healthy";

    const exitCode = classification === "healthy" ? 0 : fleetUp ? 1 : 2;

    if (opts.json) {
      console.log(JSON.stringify({ fleet: { running: fleetUp, pid: fleetPid, uptime, classification }, instances: results }, null, 2));
      process.exit(exitCode);
    }

    if (opts.quiet) {
      const icon = classification === "healthy" ? "✓" : classification === "degraded" ? "⚠" : "✗";
      const pausedPart = paused.length > 0 ? `, ${paused.length} paused` : "";
      console.log(`${icon} ${classification}: ${healthy.length}/${names.length} healthy${problems.length > 0 ? `, ${problems.length} issues` : ""}${pausedPart}`);
      process.exit(exitCode);
    }

    // Full output
    const fleetIcon = fleetUp ? "\x1b[32m●\x1b[0m" : "\x1b[31m●\x1b[0m";
    const upH = Math.floor(uptime / 3600);
    const upM = Math.floor((uptime % 3600) / 60);
    console.log(`Fleet: ${fleetIcon} ${fleetUp ? `running (uptime ${upH}h ${upM}m, PID ${fleetPid})` : "not running"}`);
    const pausedPart = paused.length > 0 ? `, ${paused.length} paused` : "";
    console.log(`Instances: ${healthy.length} healthy, ${problems.length + crashed.length} issues, ${stopped.length} stopped${pausedPart}\n`);

    // Only show instances with problems (paused is not a problem)
    const unhealthy = results.filter(r => r.issues.length > 0 && r.status !== "stopped" && r.status !== "paused");
    if (unhealthy.length === 0) {
      console.log("\x1b[32m✓ All instances healthy\x1b[0m");
    } else {
      for (const inst of unhealthy) {
        const icon = inst.status === "crash" ? "\x1b[31m✗\x1b[0m" : "\x1b[33m⚠\x1b[0m";
        console.log(`${icon} ${inst.name}${inst.general ? " (general)" : ""}`);
        for (const issue of inst.issues) {
          console.log(`    ${issue}`);
        }
      }
    }

    const classIcon = classification === "healthy" ? "\x1b[32m✓\x1b[0m" : classification === "degraded" ? "\x1b[33m⚠\x1b[0m" : "\x1b[31m✗\x1b[0m";
    console.log(`\n${classIcon} Fleet: ${classification}`);
    process.exit(exitCode);
  });

program
  .command("tmux")
  .description("Run a tmux command on this fleet's own tmux server — its tmux binary and socket — e.g. `agend tmux ls`, `agend tmux capture-pane -p -t <window>`.")
  .argument("[args...]", "tmux's own command and arguments")
  .allowUnknownOption(true)
  .helpOption(false)
  .action(async (rest: string[] = []) => {
    // Everything after the command goes to tmux as typed (its own options and a `--` included: commander keeps them in
    // order, with allowUnknownOption), with this fleet's -L socket (and, with AgEnD's bundled tmux, its binary and -f
    // config) in front: M-2457 §5.
    let bin: string;
    try { bin = tmuxBin(); } catch (e) { console.error((e as Error).message); process.exit(1); }
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync(bin, tmuxArgs(rest), { stdio: "inherit", ...tmuxEnvOpt() });
    if (r.error) { console.error(`tmux could not run: ${r.error.message}`); process.exit(1); }
    process.exit(r.status ?? 1);
  });

/** M-5523: going back below 2.5: the agents whose secrets the older version can't read, and the person's yes. */
async function olderSecretsOk(to: string, yes?: boolean): Promise<boolean> {
  const { olderVersionSecretsOk } = await import("./older-version-secrets.js");
  let configured: string[] = [];
  try { configured = Object.keys((loadYamlKeepingIds(readFileSync(FLEET_CONFIG_PATH, "utf-8")) as { instances?: object } | null)?.instances ?? {}); } catch { /* no fleet file: the store's own folders name them */ }
  return olderVersionSecretsOk({ home: DATA_DIR, to, configured, say: line => console.log(line),
    ask: process.stdin.isTTY && process.stdout.isTTY && !yes ? async question => {
      const { createInterface } = await import("node:readline/promises"), rl = createInterface({ input: process.stdin, output: process.stdout });
      try { return await rl.question(question); } finally { rl.close(); }
    } : null });
}

program
  // M-2457 §7: the supported way back to 2.3.x — it closes AgEnD's own tmux server first, which 2.3.x can't see.
  .command("rollback")
  .description("Go back to an older AgEnD (2.3.x): stop the fleet, close AgEnD's own tmux server and confirm it, then install that version and start it. Stops before installing anything if the close can't be confirmed.")
  .argument("<version>", "the version to go back to, e.g. 2.3.4")
  .option("-y, --yes", "Confirm when run from a fleet agent session (this affects every instance)")
  .addOption(new Option("--package <spec>", "install this npm spec (e.g. a verified tarball) instead of @songsid/agend@<version>").hideHelp())
  .addOption(new Option("--no-start", "install only; do not start the older version (CI)").hideHelp())
  .action(async (version: string, opts: { yes?: boolean; package?: string; start?: boolean }) => {
    if (!gateFleetControl(DATA_DIR, "rollback", { yes: opts.yes, target: version })) process.exit(1);
    const { rollback, rollbackVersionRefusal } = await import("./tmux-rollback.js");
    const refusal = rollbackVersionRefusal(version);   // before the question about secrets (M-5531)
    if (refusal) { console.error(`  ✗ ${refusal}`); process.exit(1); }
    if (!await olderSecretsOk(version, opts.yes)) return;
    const { readServerRecord } = await import("./tmux-server.js");
    const { tmuxSocket } = await import("./tmux-binary.js");
    const { spawnSync } = await import("node:child_process");
    const self = (args: string[]) => spawnSync(process.execPath, [process.argv[1]!, ...args], { stdio: "inherit" });
    const fleetPid = (() => { try { return parseInt(readFileSync(join(DATA_DIR, "fleet.pid"), "utf-8").trim(), 10); } catch { return NaN; } })();
    const { npmForUpdate } = await import("./update-dispatch.js");
    const result = await rollback({
      agendHome: DATA_DIR, from: pkgVersion, to: version.replace(/^v/, ""),
      // M-2897: the npm that manages this install, also when PATH has none — first on PATH for npm install and agend start.
      async npm() { const r = await npmForUpdate(); if (!r.ok) return r; if (r.path !== null) process.env.PATH = r.path; return { ok: true }; },
      socket: readServerRecord(DATA_DIR)?.socket ?? tmuxSocket(),
      async stopFleet() { const r = self(["stop", "--yes"]); return { ok: r.status === 0, detail: `agend stop exited ${r.status ?? r.signal}` }; },
      async fleetGone() {
        if (!Number.isSafeInteger(fleetPid)) return true;
        for (let i = 0; i < 600; i++) {
          try { process.kill(fleetPid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") return true; }
          await new Promise(r => setTimeout(r, 100));
        }
        return false;
      },
      async install(v) { const spec = opts.package ?? `@songsid/agend@${v}`; const r = spawnSync("npm", ["install", "-g", spec, npmAllowScripts.flagFor(spec)], { stdio: "inherit" }); return { ok: r.status === 0, detail: `npm exited ${r.status ?? r.signal}` }; },
      // The newly installed version's own `agend start` (the one now on PATH), never this process's code.
      async startService() {
        if (opts.start === false) return { ok: true, detail: "skipped" };
        const r = spawnSync("agend", ["start"], { stdio: "inherit" }); return { ok: r.status === 0, detail: `agend start exited ${r.status ?? r.signal}` };
      },
      out: line => console.log(line),
    });
    if (!result.ok) { console.error(`  ✗ ${result.message}`); process.exit(1); }
  });

program
  .command("tmux-migrate")   // M-2457 §6 rule 3: named by the Needs-you line of an instance held by an old 2.3 window
  .description("After an upgrade from AgEnD 2.3: release an instance held because an old tmux window (system tmux, default socket) may still run it. You then own that window; the instance starts on its next start.")
  .requiredOption("--release <name>", "the held instance")
  .action(async (opts: { release: string }) => {
    const { instanceNameInvalid } = await import("./quickstart-api.js");
    if (instanceNameInvalid(opts.release)) { console.error(`"${opts.release}" is not an instance name.`); process.exit(1); }
    const { releaseLegacyWindow } = await import("./tmux-legacy.js");
    const { tmuxSocket } = await import("./tmux-binary.js");
    const dir = join(DATA_DIR, "instances", opts.release);
    const id = releaseLegacyWindow(DATA_DIR, opts.release, dir, tmuxSocket());
    if (!id) { console.error(`${opts.release} is not held by an old tmux window.`); process.exit(1); }
    console.log(`Released ${opts.release}: AgEnD will leave the old window ${id} (system tmux) alone. Close it yourself if it still runs that agent, then start ${opts.release} again (agend fleet start ${opts.release}).`);
  });

program
  .command("attach")
  .description("Attach to an instance's tmux window. Accepts display name, instance name, row number from ls, or a substring. No argument: interactive picker.")
  .argument("[name]", "Instance name, display name, row number, or substring (omit for interactive picker)")
  .action(async (query: string | undefined) => {
    const config = loadYamlKeepingIds(readFileSync(FLEET_CONFIG_PATH, "utf-8")) as import("./types.js").FleetConfig;
    const name = await resolveInstance(query, config);
    const status = getInstanceStatusStandalone(name);

    const { configuredCapabilities } = await import("./adapters/select.js");
    const { noPaneMessage } = await import("./adapters/registry.js");
    const inst = config.instances?.[name];
    if (!configuredCapabilities(inst?.backend ?? config.defaults?.backend ?? "claude-code", { cli_adapter: inst?.cli_adapter ?? config.defaults?.cli_adapter }).paneView) {
      console.error(noPaneMessage(name, "Attach"));
      process.exit(1);
    }

    if (status !== "running") {
      console.error(`Instance "${name}" is ${status}. Start it first with: agend start ${name}`);
      process.exit(1);
    }

    // Read window-id for the instance
    const windowIdPath = join(DATA_DIR, "instances", name, "window-id");
    let windowId: string | null = null;
    try {
      if (existsSync(windowIdPath)) {
        windowId = readFileSync(windowIdPath, "utf-8").trim();
      }
    } catch { /* ignore */ }

    // The fleet's session (AGEND_TMUX_SESSION, else per AGEND_HOME), not a hardcoded "agend" (M-2457 §5).
    const session = getTmuxSession();

    // Verify tmux session exists
    try {
      execFileSync(tmuxBin(), tmuxArgs(["has-session", "-t", session]), { stdio: "pipe" });
    } catch {
      console.error(`tmux session "${session}" not found. Is the fleet running?`);
      process.exit(1);
    }

    // Try window-id first (precise), then window name (fallback for stale id)
    const targets = windowId
      ? [`${session}:${windowId}`, `${session}:${name}`]
      : [`${session}:${name}`];
    let selected = false;
    for (const t of targets) {
      try { execFileSync(tmuxBin(), tmuxArgs(["select-window", "-t", t]), { stdio: "pipe" }); selected = true; break; }
      catch { /* try next */ }
    }
    // Fallback: search tmux windows for a partial name match (handles CJK truncation)
    if (!selected) {
      try {
        const winList = execFileSync(tmuxBin(), tmuxArgs(["list-windows", "-t", session, "-F", "#{window_id} #{window_name}"]), { stdio: "pipe" }).toString().trim();
        for (const line of winList.split("\n")) {
          const [wid, ...rest] = line.split(" ");
          const wname = rest.join(" ").replace(/-?\*?$/, ""); // strip trailing -/* markers
          if (wname === name || name.startsWith(wname) || wname.startsWith(name)) {
            try { execFileSync(tmuxBin(), tmuxArgs(["select-window", "-t", `${session}:${wid}`]), { stdio: "pipe" }); selected = true; break; }
            catch { /* try next */ }
          }
        }
      } catch { /* ignore */ }
    }
    if (!selected) {
      console.error(`Cannot find tmux window for "${name}". The instance may need to be restarted.`);
      process.exit(1);
    }

    // Attach or switch-client depending on whether we're already in tmux — in THIS fleet's tmux: with the bundled tmux,
    // $TMUX naming another server (the user's own, on its own socket) is not "inside"; that is an ordinary attach.
    const { insideFleetTmux, tmuxSocket } = await import("./tmux-binary.js");
    const insideOurs = insideFleetTmux(process.env.TMUX, tmuxSocket());
    if (insideOurs) {
      // Already inside tmux — switch client
      try {
        execFileSync(tmuxBin(), tmuxArgs(["switch-client", "-t", session]), { stdio: "inherit", ...tmuxEnvOpt() });
      } catch {
        console.error("Failed to switch tmux client.");
        process.exit(1);
      }
    } else {
      // Outside tmux — attach
      try {
        execFileSync(tmuxBin(), tmuxArgs(["attach-session", "-t", session]), { stdio: "inherit", ...tmuxEnvOpt() });
      } catch {
        console.error("Failed to attach to tmux session.");
        process.exit(1);
      }
    }
  });

program
  .command("logs")
  .description("Show fleet log (daemon.log, or fleet.log if the daemon log is not there yet)")
  .option("-n, --lines <count>", "Number of lines to show", "50")
  .option("-f, --follow", "Follow log output (like tail -f)")
  .option("--instance <name>", "Filter by instance name")
  .action((opts: { lines: string; follow?: boolean; instance?: string }) => {
    // Structured runtime logs live in daemon.log. Before pino has started,
    // service-manager stdout/stderr still leaves diagnostics in fleet.log.
    const daemonLog = join(DATA_DIR, "daemon.log");
    const logPath = existsSync(daemonLog) ? daemonLog : join(DATA_DIR, "fleet.log");
    if (!existsSync(logPath)) {
      console.error("No fleet log found. Is the fleet running?");
      process.exit(1);
    }

    if (opts.follow) {
      const tailArgs = ["-n", opts.lines, "-f", logPath];
      const tail = spawn("tail", tailArgs, { stdio: ["ignore", "pipe", "inherit"] });
      tail.stdout!.on("data", (chunk: Buffer) => {
        const lines = stripAnsi(chunk.toString()).split("\n");
        for (const line of lines) {
          if (!opts.instance || line.includes(opts.instance)) process.stdout.write(line + "\n");
        }
      });
      tail.on("close", () => process.exit(0));
      process.on("SIGINT", () => { tail.kill(); process.exit(0); });
      return;
    }

    const content = readFileSync(logPath, "utf-8");
    let lines = content.trim().split("\n");
    if (opts.instance) lines = lines.filter(l => l.includes(opts.instance!));
    const n = parseInt(opts.lines, 10);
    console.log(stripAnsi(lines.slice(-n).join("\n")));
  });

program.parse();
