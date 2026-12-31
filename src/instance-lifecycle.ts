import type { RequestContextStartPreparation } from "./request-context-start.js";
import type { SettingsStopAdvance } from "./settings-route-lifetime.js";
import { NativePaneRecoveryError } from "./native-pane-recovery.js";
import type { SwitchHandover } from "./cli-switch-handover.js";
import { addsSecondGeneral } from "./web-only-fleet.js";
import { NativePaneCrashBudget } from "./native-pane-crash-budget.js";
import { localWindowsCliEnabled, remoteRuntimeEnabled } from "./runtime-switches.js";
import type { RuntimePaneSnapshot } from "./runtime-pane-protocol.js";
import type { InteractionOwner } from "./backend/types.js";
import { pinCreator, renewProvenance, stampChild, type CreatorPin } from "./instance-provenance.js";
import { clearReportingParent } from "./reporting-lines.js";
import { SettingsExecution, settingsUndo, undoSettingsPaths, type SettingsUndo } from "./settings-transaction.js";
import { instanceTeams } from "./team-membership.js";
import { classifyInstanceChange } from "./instance-config-impact.js";
import type { ActiveDecisionRow } from "./daemon.js";
import { measureSyncWork } from "./sync-work-attribution.js";
import { hostFacts, hostIds } from "./cli-registry.js";
import type { InstanceRunner } from "./adapters/types.js";
type Daemon = InstanceType<typeof import("./daemon.js").Daemon>;
import { AcpRunner } from "./adapters/acp/acp-runner.js";
import { AcpAdapter } from "./adapters/acp/acp-adapter.js";
import { acpProfileFor } from "./adapters/acp/profiles.js";
import { buildAcpLaunch, acpTraceSink } from "./adapters/acp/launch.js";
import { adapterOf, requestContextTmuxRunner } from "./adapters/registry.js";
import { adapterConfigOf, selectAdapter } from "./adapters/select.js";
import { REMOVED_BACKENDS, isRemovedBackend, removedBackendMessage } from "./backend/removed.js";
import { activeSince, subTopicOf } from "./sub-topic.js";

/** M-4759: a sub-topic's tool_set is its parent's as the start read it; anything else (a named one, a parent changed since)
 *  creates nothing. */
export const SUB_TOPIC_TOOL_SET_REFUSAL = "The sub-topic takes its parent's tool_set, and the parent's changed since it was started.";
import { existsSync, readFileSync, mkdirSync, realpathSync, writeFileSync, statSync, lstatSync, renameSync, mkdtempSync } from "node:fs";
import { createFreshInstanceDir, ensureInstanceDir } from "./private-dir.js";
import { assertNoSessionOomStop } from "./session-oom-stop.js";
import { execFileSync } from "node:child_process";
import { execFile } from "./child-process.js";
import { join, basename, dirname, resolve, sep as pathSep } from "node:path";
import { access, unlink, rm } from "node:fs/promises";
import { ownWorkspace, checkWorkspace, WORKSPACE_REFUSAL } from "./sub-topic-workspace.js";
import { readOnlyWorkspaceExcludesHome } from "./classic-cli-guard.js";
import { fleetConversionFolder, launchReference } from "./sub-topic-conversion.js";
import { getAgendHome, ensureWorkspaceGit } from "./paths.js";
import type { InstanceConfig, FleetConfig } from "./types.js";
import type { TopicDeleteOutcome } from "./instance-topic-delete.js";
import { DEFAULT_INSTANCE_CONFIG, applyInstanceModel, getEffectiveInstanceDefaults, getTmuxSession, newInstanceKiroUi, NEW_INSTANCE_CONNECTORS_ONLY } from "./config.js";
import { readStatuslineModel, uniqueInstanceName } from "./topic-commands.js";
import { sanitizeInstanceName } from "./instance-names.js";
import { isModelCompatible, noteResolvedBinary } from "./backend/types.js";
import { RoutingEngine } from "./routing-engine.js";
import { safeHandler } from "./safe-async.js";
import { t } from "./locale.js";
import { interactionCategory } from "./interaction-observation.js";
import type { InteractionKind } from "./backend/types.js";
import {
  EMBEDDED_CREDENTIAL_REMOTE_REPAIR_FAILED,
  EMBEDDED_CREDENTIAL_REMOTE_WARNING,
  secureGitHubRemotesForWorktree,
} from "./remote-credential-check.js";
import type { Logger } from "./logger.js";
import type { InstanceClient } from "./channel/ipc-bridge.js";
import type { EventLog } from "./event-log.js";
import { thinkingOn } from "./log-service.js";
import type { TmuxControlClient } from "./tmux-control.js";
import type { FleetInstructionsParams } from "./instructions.js";
import type { DeliveryStatus } from "./status-emojis.js";
import { clearPausedMarker, hasPausedMarker, isOpenCodeLimit, isSignInPause, readPausedAt, readPausedLogin, readPauseReason, writePausedLogin, writePausedMarker, type PauseReason, type WakeReason } from "./pause-marker.js";
import { antigravityCapKey, bindAntigravityLogin, reportProviderRateLimit } from "./usage/provider-alerts.js";
import { isFleetStartCommandLine } from "./fleet-lock.js";
import { GENERAL_PAUSE_ERROR, isGeneralInstance, GENERAL_NAME } from "./general-instance.js";
import { resolveToolSet, toolSetGrantRefusal } from "./tool-permissions.js";
import { BACKEND_AUTH_CHECKS, checkAuthStatus, LOGIN_FLOWS } from "./login-flows.js";
import { CHAT_PROFILE_LOGIN_BACKENDS, credentialHomeSpec, credentialProfileStoreHome, credentialProfileLaunch, credentialProfileLoginCommand, instanceCredentialProfile } from "./backend/credential-profile.js";
import { managedClaudeAuthVerdict, claudeSubscriptionSuppressed } from "./claude-credential-launch.js";
import { currentReading } from "./usage/codex-generation.js";
import { fetchClaudeUsage, fetchCodexUsage, type ProviderUsage } from "./usage/providers.js";
import type { CapacityNudgePauseGuard } from "./daemon.js";
import type { SpawnGate } from "./spawn-gate.js";
import type { StormWindow } from "./storm-window.js";
import type { BackendOutageTracker } from "./backend-outage.js";
import { AgentProcessRunningError, assertExplicitInstanceRemoval, assertRemovalGranted, authorizeExplicitInstanceRemoval, RemovalGrantEndedError, UncommittedWorktreeError, WorktreeInUseError, type ExplicitInstanceRemoval } from "./instance-removal.js";
import { worktreeInUse } from "./worktree-in-use.js";
import { worktreeChanges } from "./worktree-changes.js";
import type { DeliveryOutbox } from "./delivery-outbox.js";
import { WINDOWS_CREATE_REFUSED, isNativePaneInstance, isWindowsInstance } from "./native-instance-registry.js";
import {
  capturePendingTargetReconciliation,
  finishTargetReconciliation,
  reconcileTargetBeforeStart,
  RECONCILIATION_WRITE_DRAIN_TIMEOUT_MS,
  retireCapturedTargetWindows,
} from "./delivery-reconciliation.js";

import { noPlaceMarkers, placeRef } from "./topic-link.js";

/** M-4350: where a worktree waits while it is checked for removal, and its marker: fixed, so startup finds both. */
export const worktreeAside = (path: string): string => `${path}.agend-removing`;
export const worktreeAsideMarker = (path: string): string => `${path}.agend-removing.json`;
/** The pane's process group captured before stop. A surviving or unreadable group blocks removal. */
export interface AgentProcessGroup { pid: number }

async function processGroupGone(group: AgentProcessGroup, current: () => void): Promise<boolean> {
  const end = performance.now() + 2_000;
  for (;;) {
    current();
    try { process.kill(-group.pid, 0); }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
    if (performance.now() >= end) return false;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

interface PreparedWorktreeRemoval {
  restore(): Promise<void>;
  finish(): Promise<void>;
}

/** The reason AgEnD locks a worktree with while it removes it; only a lock with this reason is ever AgEnD's to unlock. */
const AGEND_WORKTREE_LOCK = "agend-removing";
/** Unlocks a worktree (git's record: its gitdir) only when the lock is AgEnD's own, never anyone else's. */
async function unlockOwnWorktree(gitdir: string): Promise<void> {
  const { readFile, unlink } = await import("node:fs/promises");
  try { if ((await readFile(join(gitdir, "locked"), "utf8")).trim() === AGEND_WORKTREE_LOCK) await unlink(join(gitdir, "locked")); }
  catch { /* not locked */ }
}
const gitAsync = (args: string[], cwd: string): Promise<unknown> =>
  new Promise((resolve, reject) => { execFile("git", args, { cwd, timeout: 30_000 }, (err) => err ? reject(err) : resolve(undefined)); });

export { isFleetStartCommandLine } from "./fleet-lock.js";

/** #1990: an instance's name in a fleet notice, linked to its topic where the notice is posted. */
const instancePlace = (name: string): string => placeRef({ kind: "instance", name }, name);

export interface BackendInstallationInfo {
  binary: string;
  /** The install command shown to a person (to copy and run themselves). */
  install: string;
  /**
   * The same install when AgEnD runs it with nobody at the terminal (`/login`'s install window). Codex's
   * install.sh asks "Start Codex now? [y/N]" (and, on a conflict, whether to uninstall) on /dev/tty, so a
   * window nobody types into waits until the install times out; CODEX_NON_INTERACTIVE=1 skips both questions.
   * Omitted: `install` runs as it is.
   */
  unattended?: string;
  /**
   * #1092: where this backend's own installer puts the binary, read from the
   * installer script itself. `/login`'s install verifies on a fresh login shell
   * first, but an installer may record its PATH only in a file a login shell
   * never runs: codex's writes `~/.bashrc` when `$SHELL` is bash, below the
   * stock early `return` for non-interactive shells. Checked only when the
   * login shell cannot find the binary.
   */
  binDirs?: (env: NodeJS.ProcessEnv, home: string) => string[];
}

const localBin = (home: string) => join(home, ".local", "bin");

/**
 * #1092: where each CLI's own installer puts its binary. Behaviour (it reads the environment and the home directory), so it stays here, keyed by CLI id; which CLIs
 * there are, their binary and their install commands are the registry's (cli-registry.ts: `host.install`), and every one of them must have an entry here.
 */
const BIN_DIRS: Readonly<Record<string, NonNullable<BackendInstallationInfo["binDirs"]>>> = {
  "claude-code": (_env, home) => [localBin(home)],
  // The curl installer serves Linux and macOS (verified: 200, text/x-shellscript);
  // the previous `brew install --cask` form only worked on macOS.
  "kiro-cli": (_env, home) => [localBin(home)],
  // install.sh: BIN_DIR="${CODEX_INSTALL_DIR:-$HOME/.local/bin}"; codex there is
  // a symlink into ~/.codex/packages/standalone/current/bin (#1092).
  codex: (env, home) => [env.CODEX_INSTALL_DIR, localBin(home)].filter((d): d is string => !!d),
  opencode2: (_env, home) => [join(home, ".opencode", "agend-v2", "node_modules", ".bin")],
  opencode: (_env, home) => [join(home, ".opencode", "bin")],
  antigravity: (_env, home) => [localBin(home)],
  grok: (env, home) => [env.GROK_BIN_DIR, join(home, ".grok", "bin")].filter((d): d is string => !!d),
  // #1092: the muse launcher keeps its binary NEXT TO ITSELF. Piped into bash
  // it has no file of its own, so it downloaded the binary into the current
  // directory and then started muse there, leaving no `muse` command anywhere.
  // Its install mode (MUSE_LAUNCHER_INSTALL=1, read from the launcher) is run
  // on the launcher saved as ~/.local/bin/muse: it downloads beside it and
  // exits without launching (the command is in cli-spec-muse.ts).
  muse: (_env, home) => [localBin(home)],
};

/** Shared CLI metadata used by startup validation and ClassicBot onboarding: the registry's binary and commands, with the installer's own directories. */
export const BACKEND_INSTALLATION_INFO: Readonly<Record<string, BackendInstallationInfo>> = Object.fromEntries(hostIds("install").map(id => {
  const facts = hostFacts(id, "install")!, binDirs = BIN_DIRS[id];
  if (!binDirs) throw new Error(`BACKEND_INSTALLATION_INFO: ${id} has an install command in the registry but no installer directories`);
  return [id, { binary: facts.binary, install: facts.command, ...(facts.unattended ? { unattended: facts.unattended } : {}), binDirs }] as const;
}));

/** Check one executable using the same PATH visible to the fleet process. */
export function checkBinaryInstalled(binary: string): boolean {
  return measureSyncWork("lifecycle.checkBinaryInstalled", () => checkBinaryInstalledSync(binary));
}
/**
 * M-2281 (#2980): the same check without holding the fleet loop — for paths a chat click runs (`/login`'s install
 * routing), where a slow PATH (WSL's /mnt/c entries) would otherwise stall every adapter for up to the timeout.
 */
export function checkBinaryInstalledAsync(binary: string): Promise<boolean> {
  return new Promise(resolve => {
    try {
      execFile("which", [binary], { timeout: 2000 }, err => resolve(!err));
    } catch {
      resolve(false);
    }
  });
}
function checkBinaryInstalledSync(binary: string): boolean {
  try {
    execFileSync("which", [binary], { stdio: "pipe", timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

function readProcessCommandLine(pid: number): string {
  return measureSyncWork("lifecycle.processIdentity", () => readProcessCommandLineSync(pid));
}
function readProcessCommandLineSync(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim();
  } catch {
    try {
      return execFileSync("ps", ["-p", String(pid), "-o", "command="], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1000,
      }).trim();
    } catch {
      return "";
    }
  }
}

/**
 * Return why an instance daemon PID must not receive SIGTERM, or null when the
 * stale-process cleanup may proceed. daemon.pid historically stores the shared
 * in-process FleetManager PID, so this check is deliberately conservative.
 */
export function getUnsafeInstanceDaemonPidReason(pid: number, dataDir: string): string | null {
  if (!Number.isSafeInteger(pid) || pid <= 1) return "invalid or privileged PID";
  if (pid === process.pid) return "PID is the current shared fleet process";

  try {
    const fleetPid = Number.parseInt(readFileSync(join(dataDir, "fleet.pid"), "utf8").trim(), 10);
    if (Number.isSafeInteger(fleetPid) && pid === fleetPid) {
      return "PID matches fleet.pid";
    }
  } catch {
    // Missing/unreadable fleet.pid: fall through to the process command check.
  }

  const commandLine = readProcessCommandLine(pid);
  if (commandLine && isFleetStartCommandLine(commandLine)) {
    return "process command line is agend fleet start";
  }
  return null;
}

/**
 * Context interface for instance lifecycle operations.
 * FleetManager implements this.
 */
/**
 * #3292: a start's hold on the sign-in it launches on. `current(config)`: the config still names it (checked with no await
 * before the Daemon clones the config). `unknownEnd(ended)`: the start failed and its CLI was not proven gone — the
 * sign-in stays held until `ended()` says so.
 */
export interface CredentialHold {
  reserveProcess?: () => { started(pid: number | null | undefined): void };
  published(): void;
  release(): void;
  current(config: InstanceConfig): boolean;
  unknownEnd(ended: () => Promise<boolean>): void;
}

export interface LifecycleContext {
  resetHubReception?(name: string, config: InstanceConfig): void;
  commitInstanceRemoval?(name: string, persist: () => void): void;
  /** M-4539: throws when the removal's commit would refuse (the agent's secret store: writes held, its lock busy).
   *  Asked before anything is stopped or discarded, so a refusal leaves the agent as it was. */
  assertInstanceRemovable?(name: string): void;
  assertGeneralBindingStart?(name: string, config: InstanceConfig): void;
  /** M-5142: a fresh receipt preparation for a kept, never-written message the next CLI sends (FleetManager). */
  prepareHumanReceiptRedelivery?(name: string, daemon: import("./daemon.js").Daemon,
    request: { receiptId: string; content: string; meta: Record<string, string> }): string | null;
  /**
   * #3292 (review P1): the credential this start will launch on, held against Keep sign-in alive from before the CLI reads
   * it — waits while a renewal of that same sign-in runs (a Codex refresh token is single-use). `published()` once the
   * daemon is registered (it then holds the sign-in while it lives); `release()` when the start fails before that.
   */
  admitCredentialUse?(name: string, config: InstanceConfig, backend: string, assertCurrent: () => void): Promise<CredentialHold | null>;
  /** Prepared native ownership replaces local launch files/configuration, never a failed-local fallback. */
  nativePaneFor?(name: string, config: InstanceConfig, assertCurrent: () => void): Promise<import("./native-pane-lifecycle.js").NativePaneLifecycle>;
  reconcileNativePaneBeforeStart?(name: string, daemon: Daemon): Promise<boolean>;
  closeRetainedNativePane?(name: string): Promise<void>;
  nativePanePinnedSession?(name:string):string|null;
  /** #3731: the sentence that tells a person where to sign `backend` in on this host (the dashboard when it can, else a terminal or /login). */
  signInHint?(backend: string, label: string): string;
  onNativePaneRecoverySettled?(name:string):void;
  holdNativePaneRecovery?(name:string,error:unknown):boolean;
  setNativePanePaused?(name: string, paused: boolean): void;
  /** M-5325: a person paused this agent: what it was on before is not something to continue later. */
  noteStoppedByPerson?(name: string): void;
  invalidateNativeMcp?(name: string): void;
  readonly agentCredentials?: Pick<import("./agent-credentials.js").AgentCredentials, "issue" | "invalidate">;
  readonly fleetConfig: FleetConfig | null;
  readonly logger: Logger;
  readonly dataDir: string;
  getSettingsConfigPath?(): string;
  readonly routing: RoutingEngine;
  readonly instanceIpcClients: Map<string, InstanceClient>;
  readonly ipcStoppingInstances: Set<string>;
  readonly sessionRegistry: Map<string, string>;
  readonly eventLog: EventLog | null;
  readonly controlClient: TmuxControlClient | null;
  readonly spawnGate?: SpawnGate;
  readonly stormWindow?: StormWindow;
  /** Fleet-level backend reachability memory (see backend-outage.ts). */
  readonly backendOutage?: BackendOutageTracker;
  /** Same-process durable delivery store, shared directly with each Daemon. */
  readonly deliveryOutbox?: DeliveryOutbox | null;

  getInstanceDir(name: string): string;
  /** Fleet-level (General topic) notification, throttled per message text. */
  notifyFleetError?(text: string): void;
  /** Hand a failed/blocked instance to the fleet's delayed automatic startup retry. */
  scheduleStartupRetry?(name: string, attempt: number): void;
  /**
   * Stop THIS daemon (identity-checked) and schedule the delayed startup retry,
   * serialized against operator stop/restart so neither can be undone by the
   * other. Fleet-owned; the lifecycle falls back to stopIfCurrent without it.
   */
  handOffToStartupRetry?(name: string, daemon: unknown): Promise<void>;
  /** Retained request owners leave the drain inventory only after positive launch and IPC retirement. */
  requestContextOwnerStopped?(name:string,daemon:Daemon,retired:()=>Promise<boolean>):Promise<void>;
  saveFleetConfig(): void;
  /** Full stop+start. freshStart forces the respawn to skip session resume. */
  restartSingleInstance(name: string, opts?: { freshStart?: boolean }): Promise<void>;
  connectIpcToInstance(name: string): Promise<void>;
  createForumTopic(topicName: string, adapterId?: string): Promise<number | string>;
  /** #2910: no Discord or Telegram connection at all — a new agent gets no topic (it is reached from the dashboard). */
  isWebOnlyFleet?(): boolean;
  /** delete_instance: the removal, then (unless `deleteTopic` is false) the agent's own topic, through its own bot. */
  removeInstanceAndTopic(name: string, authorization: ExplicitInstanceRemoval, opts: { deleteTopic: boolean }): Promise<TopicDeleteOutcome>;
  /**
   * A bound delete for the world `adapterId` selects, captured by the caller
   * BEFORE awaiting createForumTopic. Rollback must use exactly this — never
   * re-resolve afterwards, or a world removed mid-await substitutes the
   * primary. Null when no channel adapter can delete (fail closed).
   */
  getForumTopicDeleter(adapterId?: string): ((topicId: number | string) => Promise<void>) | null;
  setTopicIcon(name: string, state: "green" | "blue" | "red" | "remove"): void;
  /** Remove instance with full cleanup (scheduler, IPC, routing, config). */
  removeInstance(name: string, authorization: ExplicitInstanceRemoval): Promise<void>;
  touchActivity(name: string): void;
  lastSubTopicActivity?(name: string): number;
  sendHangNotification(name: string, unchangedForMs?: number): Promise<void>;
  /**
   * Returns whether the notice was dispatched. Production (FleetManager) says
   * `false` when there is no adapter/route (#693 semantics); `void` from
   * legacy contexts and test doubles counts as dispatched.
   */
  notifyInstanceTopic(name: string, text: string): boolean | void;
  /** M-5961: a launch of this agent has worked: its chat hears, once, what became of its conversation. */
  sayConversationNotice?(name: string): void;
  /** Notify the blocked instance and offer an interactive assist action in General. */
  notifyInteractivePrompt(name: string, kind: string): Promise<void>;
  /** #2675: a card the CLI shows in place of its composer: put it to the people who talk to the instance, with its answers. */
  postRemoteCard?(name: string, card: import("./backend/types.js").RemoteCard): Promise<void>;
  /** #2675: that card is gone from the screen: its post's buttons collapse. */
  retireRemoteCard?(name: string, identity: string | null): void;
  /** #1386: an instance's interaction observation, pause or wake changed ("Needs you" recomputes at once, not at its tick). */
  onAttentionChanged?(name: string): void;
  onSafeguardReleased?(): void;
  /** M-4293: a message kept for after this agent's sign-in (swallowed by the ended login, or held before any write). */
  onSignInHeld?(name: string, held: { first: boolean; swallowed: boolean; fromInstance?: string; deliveryId?: string; status?: { chatId: string; messageId: string; threadId?: string } }): void;
  /** M-3749: a Claude launch found (or no longer has) MCP servers missing after a profile switch: tell the agent once. */
  onMcpMissing?(name: string, missing: import("./backend/claude-mcp-carry.js").McpMissing | null): void;
  /** #3647: supervision gave up on the instance (crash loop, supervision ended): it will not come back by itself. */
  onSupervisionGone?(name: string, kind: "crash_loop" | "supervision_ended", reason: string): void;
  /**
   * Offer a one-tap re-login beside an auth alert. Optional: contexts without
   * it (tests, lightweight fleets) still get the alert's written remedy.
   */
  /** `profile` (#1699 part 2): the button signs that credential profile in, not the backend's default login. */
  offerBackendLogin?(targetInstance: string, backend: string, profile?: string): Promise<void>;
  /** Whether the dashboard has a sign-in button for this account now: an older CLI, or one whose version is not known, may have none. */
  signInFromDashboard?(backend: string, profile: string | null): boolean;
  /**
   * The credential profile an instance's CLI signs in with on `backend` (#1699 follow-up), or null for that backend's
   * default login. Absent: every instance is on the default login (as before profiles).
   */
  credentialProfileOf?(name: string, backend: string): string | null;
  /** Notify a clean CLI exit and offer an admin-only restart action in General. */
  notifyNormalExit(name: string): Promise<void>;
  notifySessionOomStop?(name: string, unclear?: boolean): Promise<void>;
  notifyResumeHeld?(name: string, attempts: number): Promise<void>;
  /** A pre-launch refusal is still a visible wait when no daemon was published. */
  setKiroCompatibilityHold?(name: string, message: string | null): void;
  /** Tell every General, as an agent, that kiro-cli can no longer run this instance as configured. */
  queueKiroIncompatNotice?(name: string, reason: string): void;
  /** True for a dynamic ClassicBot channel instance (not a fleet topic). */
  isClassicInstance?(name: string): boolean;
  /** M-4417: where notifyInstanceTopic would post for this instance (FleetManager.instanceNoticeRoute). */
  instanceNoticeRoute?(name: string): "web" | "topic" | "classic" | "fallback" | "none";
  /** All OTHER configured kiro cwd's, fleet + ClassicBot, including stopped
   * instances. Absent means the complete roster cannot be proven (#1624).
   */
  kiroPeerWorkingDirectories?(name: string): string[];
  /** The fleet's startup snapshot of active decisions; each daemon selects its own Active Decisions from it. */
  activeDecisions?(): readonly ActiveDecisionRow[];
  /** True while the fleet is stopping on purpose or an `agend update` is running. */
  isPlannedRestart(): boolean;
  /** Suppress only incident kinds caused by the active tmux server storm. */
  stormSuppressed?(kind: string): boolean;
  /** List claimed tasks for an instance (from task board). Returns empty array if unavailable. */
  listClaimedTasks(assignee: string): Array<{ id: string; title: string }>;
  webhookEmit(event: string, name: string, data?: Record<string, unknown>): void;
  checkModelFailover(name: string, fiveHourPct: number): void;
  /** Retire (delete) any pending Cancel button for an instance. No-op if none. */
  clearCancelButton(name: string): void;
  /**
   * #2897: a held dialog's notices — the instance-topic one and the General one, each unless its text is null —
   * edited in place on a re-report, never posted twice. Absent: each report is a fresh post (contexts without a ledger).
   */
  /** #5906: `again`: a reminder — a new message in each place (people are notified), and the earlier one goes. */
  showParkedNotice?(name: string, topicText: string | null, generalText: string | null, opts?: { again?: boolean }): void;
  /** #2897: the held dialog is resolved, or the instance stopped/restarted: take its notices back. No-op if none. */
  resolveParkedNotice?(name: string): void;
  /** Called after a replacement Daemon object is live, for generation fencing and post-resume notices. */
  onDaemonReady?(name: string, daemonBootId: string): void;
  configureClassicRestriction?(name: string, daemon: Daemon): void;
  /** S-1599: the handover this start owes the agent (null: it carries on), `up` once its CLI runs, and whether it was made for this config. */
  prepareSwitchHandover?(name: string, config: InstanceConfig, backend: string): Promise<{ handover: SwitchHandover | null; up(running?: boolean): void; current(config: InstanceConfig): boolean }>;
  /** L supplies C/D while preparing a replacement, before native binding or any startup. */
  configureRequestContextBeforeStart?(name: string, daemon: Daemon, config: InstanceConfig, preparation?: RequestContextStartPreparation): void;
  classicSubTopicParent?(name: string): InstanceConfig | undefined;
  inheritContactOrigin?(source: string, target: string): void;
  /** Test/integration seam for the non-LLM Codex quota second opinion. */
  verifyCodexQuota?(profile: string | null): Promise<CodexQuotaVerdict>;
  /** Test/integration seam for the non-LLM Claude quota second opinion. */
  verifyClaudeQuota?(profile: string | null): Promise<ClaudeQuotaVerdict>;
  startStatuslineWatcher(name: string): void;
  stopStatuslineWatcher(name: string): void;
  reactMessageStatus(instanceName: string, chatId: string, messageId: string, status: DeliveryStatus, threadId?: string): void;
  finishDeliveryStatus?(instanceName: string, chatId: string, messageId: string, status: DeliveryStatus, threadId?: string): void;
  /** #3731: a person's message whose turn an earlier daemon never finished (its reply may be lost): tell them where it was written. */
  noticeInterruptedTurn?(instanceName: string, message: { chatId: string; messageId: string; threadId?: string; adapterId?: string; ts?: string; startedAt: number }): void;
  reportCliStage?(instanceName: string, messageId: string, stage: "handed" | "consumed" | "dropped"): void;
  /** #3731: a web message that asked to interject went another way (see WebSteerState). */
  reportSteer?(instanceName: string, messageId: string, steer: "interrupted" | "refused" | "held" | "held_unverified"): void;
  /** #1005: the instance's own status emojis, for the instructions' "avoid these" line. */
  statusEmojiAvoidList?(instanceName: string): string[];
  startPersistedPausedInstance(name: string, transition?: TransitionHandle): Promise<void>;
  /** The restart already in flight for `name`, if any — an explicit wake joins it (Phase 2a). */
  restartInFlight?(name: string): Promise<void> | undefined;
  /** Phase 2b: a wake that the wake coordinator did not start (operator, user message) succeeded. */
  onExternalWake?(name: string): void;
}

/**
 * Proof that the caller is running inside `name`'s current transition. Only
 * direct internal calls hand it on (restart → stop → start, wake → marker-only
 * start); a detached callback — an event handler, timer or setImmediate fired
 * while a transition is still awaiting — has none and queues behind it.
 */
export interface TransitionHandle {
  readonly name: string;
  readonly token: symbol;
}

/**
 * M-3302 (#4146): the backend's CLI is not installed — not on the fleet's PATH and in none of its installer's directories (a definite
 * answer, never an unknown probe). Starting would only fail later with a generic error; the fleet holds the instance instead, says
 * which binary is missing and how to put it back, and starts it the moment the binary is there again (FleetManager.holdMissingBinary).
 */
export class BackendBinaryMissingError extends Error {
  constructor(readonly instance: string, readonly backend: string, readonly binary: string) {
    super(`Backend binary "${binary}" (${backend}) not found in PATH or its install directories`);
    this.name = "BackendBinaryMissingError";
  }
}

/** Thrown by a start whose generation was invalidated (stop/restart) before it could publish. */
export class SupersededStartError extends Error {
  constructor(name: string) {
    super(`Start of '${name}' was superseded by a stop or restart before it registered`);
    this.name = "SupersededStartError";
  }
}

/**
 * How long a target just woken for queued work is held from idle auto-pause
 * before its first queued delivery is claimed (Phase 2 design §1.6): the
 * cross-instance idle gate (60s) plus a 60s grace.
 */
export const PRECLAIM_LEASE_MS = 120_000;


/**
 * Working directories of the fleet's other instances on `backendName` (#984):
 * Codex consults them only to decide whether `resume --last` could take a
 * sibling worktree's session when its own session DB is unreadable.
 */
export function peerWorkingDirectories(fleetConfig: FleetConfig | null, name: string, backendName: string): string[] {
  return Object.entries(fleetConfig?.instances ?? {})
    .filter(([peer, cfg]) => peer !== name
      && (cfg.backend ?? fleetConfig?.defaults?.backend ?? "claude-code") === backendName
      && typeof cfg.working_directory === "string" && cfg.working_directory.length > 0)
    .map(([, cfg]) => cfg.working_directory as string);
}

/** What attachIncidentHandlers needs from a Daemon — the real one satisfies it. */
export interface IncidentEventSource {
  staleAuthIssue?(): { since: number } | null;
  usesNativePane?(): boolean;
  confirmAuthFailure?(): void;
  on(event: string, handler: (...args: any[]) => void): unknown;
  requestPauseWhenIdle(opts?: { reconfirmAuth?: boolean; reason?: PauseReason }): void;
  /** Re-checks that a Codex pane is live after an async quota probe. */
  isCodexLivePane?(): Promise<boolean>;
  /** #3186 review: a usage-pause notice the second opinion dropped was not told — its repeats must reach it again. */
  clearUsagePauseNotice?(): void;
  /** Existing occurrence count used to preserve Codex capacity history on restart. */
  getErrorPatternOccurrenceCount?(type: "model_error", pattern: RegExp): number;
  /** #2648: kiro only — what a model error on its current launch should do (restart once, say once, or nothing). */
  kiroModelError?(): import("./backend/kiro-retired-model.js").KiroModelErrorVerdict | null;
  /** Present on real daemons; hang buttons attach only when it returns one. */
  getHangDetector?(): { on(event: string, handler: (...args: any[]) => void): unknown } | null;
  /** `nudge_continue`: arm / drop the daemon's "tell the agent to keep going" for the error just reported. */
  armCapacityNudge?(pattern: RegExp, delayMs: number): boolean;
  cancelCapacityNudge?(reason: string): void;
  markCapacityNudgePromised?(target: string): void;
  prepareCapacityNudgePause?(): Promise<CapacityNudgePauseGuard | null>;
  /** Real daemons buffer `pty_error` raised by the startup scan until the lifecycle can handle it. */
  holdStartupIncidents?(): void;
  releaseStartupIncidents?(): void;
  /** Reconsider a cooldown-suppressed MCP revival through daemon liveness/idle gates. */
  deferMcpRestart?(delayMs: number): void;
}

/** Arguments accepted by handleCreate — mirrors CreateInstanceArgs in outbound-schemas.ts
 *  plus internal-only fields forwarded by deploy_template (profile-derived). */
/** M-4349: handleCreate with an exact id answers this when the id is taken. */
export const EXACT_NAME_TAKEN = "name_taken";
/** M-4349: handleCreate with an exact id answers this when the door call's authority ended before the config write. */
export const EXACT_AUTHORITY_ENDED = "authority_ended";

export interface LifecycleCreateArgs {
  runtime?: "wsl" | "windows";
  sandbox?: "read-only" | "workspace-write";
  directory?: string;
  topic_name?: string;
  description?: string;
  model?: string;
  backend?: string;
  /** How the instance runs its CLI (`acp` for grok/antigravity; unset/tmux is the default). */
  cli_adapter?: "tmux" | "acp";
  /** Backend-specific launch options, e.g. { codex: { provider: "glm" } }. */
  backend_options?: Record<string, Record<string, unknown>>;
  branch?: string;
  detach?: boolean;
  worktree_path?: string;
  systemPrompt?: string;
  tags?: string[];
  workflow?: string | false;
  model_failover?: string[];
  tool_set?: string;
  skipPermissions?: boolean;
  lightweight?: boolean;
  /** Internal: used by deploy_template when branch is specified to base a new branch off this ref. */
  start_point?: string;
  /** Display-only parent (#5051): an existing instance, or null/undefined for none. The tool handlers resolve the default. */
  reports_to?: string | null;
  /** Preserve any other passthrough keys without loss. */
  [key: string]: unknown;
}

export interface LifecycleDeleteArgs {
  name: string;
  delete_topic?: boolean;
  /** M-4350: discard the worktree's uncommitted changes (the caller was told about them). */
  discard_changes?: boolean;
}

export interface LifecycleReplaceArgs {
  name: string;
  reason?: string;
}

class ReplacementGrantEndedError extends Error {}

/** Suppress duplicate auth alerts for the same backend within this window. */
const AUTH_ALERT_COOLDOWN_MS = 5 * 60_000;

/**
 * Reuse one auth verification per backend for this long. Shared credentials
 * expiring makes EVERY instance of the backend emit auth_error at once — one
 * token-free check answers for all of them.
 */
const AUTH_VERIFY_CACHE_MS = 60_000;
/** #5737: a held General's sign-in recheck: one daemon, one hold episode (its `since`). */
interface GeneralSignInWatch { daemon: unknown; since: number; startedAt: number; checking: boolean; timer: ReturnType<typeof setInterval> }

/**
 * #2872: a one-line notice ("⚠️ Grok weekly limit used up — paused") where it is posted. In the instance's own topic
 * (`elsewhereName` null) as it is; anywhere else (General) it must say whose: "⚠️ <name>: Grok weekly limit used up —
 * paused". A line without a leading emoji gets the name in front.
 */
export function plainNoticeLine(line: string, elsewhereName: string | null): string {
  if (!elsewhereName) return line;
  const m = /^(\p{Extended_Pictographic}\uFE0F?)\s*/u.exec(line);
  return m ? t("inst.notice_named", m[1], elsewhereName, line.slice(m[0].length)) : t("inst.notice_named", "", elsewhereName, line).trimStart();
}

const CODEX_QUOTA_VERIFY_TIMEOUT_MS = 5_000;
/**
 * What the live usage endpoint says about whether this Codex login can work:
 *   available — no regular window is full: the usage-limit text is stale;
 *   reserve   — a regular window is full but the Luna Reserve still has room:
 *               codex continues on the reserve by itself, nothing to pause;
 *   exhausted — a regular window is full and there is no reserve (or it is full too);
 *   unknown   — no usable answer (no OAuth login, API-key auth, expired token,
 *               network, timeout, an unfamiliar response shape).
 */
export type CodexQuotaVerdict = "available" | "reserve" | "exhausted" | "unknown";
type CodexUsageResult = Omit<ProviderUsage, "id" | "name">;
const CLAUDE_QUOTA_VERIFY_TIMEOUT_MS = 5_000;
export type ClaudeQuotaVerdict = "available" | "exhausted" | "unknown";
type ClaudeUsageResult = Omit<ProviderUsage, "id" | "name">;

/**
 * Convert the live Codex usage row into a conservative quota verdict. The
 * provider names the reserve's rows (`note: "gpt-reserve"`, label "<Model>
 * Reserve …"); they are judged apart from the regular windows, because a full
 * regular window with a reserve that still has room is not a reason to stop
 * (#1103). Missing credentials, API errors, and responses without a regular
 * window prove nothing.
 */
export function codexQuotaVerdictFromUsage(usage: CodexUsageResult): CodexQuotaVerdict {
  if (!currentReading(usage) || usage.status !== "ok") return "unknown";
  const windows = usage.metrics.filter(metric =>
    metric.type === "percent"
    && typeof metric.used === "number"
    && Number.isFinite(metric.used)
    && metric.windowMs != null,
  );
  const isReserve = (metric: (typeof windows)[number]): boolean =>
    /\breserve\b/i.test(metric.note ?? "") || /\breserve\b/i.test(metric.label ?? "");
  const regular = windows.filter(metric => !isReserve(metric));
  const reserve = windows.filter(isReserve);
  if (regular.length === 0) return "unknown";
  if (!regular.some(metric => (metric.used ?? 0) >= 100)) return "available";
  return reserve.length > 0 && reserve.every(metric => (metric.used ?? 0) < 100) ? "reserve" : "exhausted";
}

/** Run only the Codex usage provider, bounded independently of its network timeout. */
export async function verifyCodexQuotaStatus(
  fetchUsage: () => Promise<CodexUsageResult> = fetchCodexUsage,
  timeoutMs = CODEX_QUOTA_VERIFY_TIMEOUT_MS,
): Promise<CodexQuotaVerdict> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const usage = await Promise.race([
      fetchUsage(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Codex quota verification timed out")), timeoutMs);
        timer.unref?.();
      }),
    ]);
    return codexQuotaVerdictFromUsage(usage);
  } catch {
    return "unknown";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Convert a LIVE Claude usage API row into a conservative verdict. The
 * provider can degrade to statusline data when the network/API is unavailable;
 * that fallback is intentionally unknown because stale local limits cannot
 * disprove a current API credit-balance error.
 */
export function claudeQuotaVerdictFromUsage(usage: ClaudeUsageResult): ClaudeQuotaVerdict {
  if (usage.status !== "ok" || /statusline/i.test(usage.hint ?? "")) return "unknown";
  const bounded = usage.metrics.filter(metric => {
    if (typeof metric.used !== "number" || !Number.isFinite(metric.used)) return false;
    if (metric.type === "percent") return true;
    return metric.type === "dollars"
      && typeof metric.limit === "number"
      && Number.isFinite(metric.limit)
      && metric.limit > 0;
  });
  if (bounded.length === 0) return "unknown";
  const exhausted = bounded.some(metric => metric.type === "percent"
    ? (metric.used ?? 0) >= 100
    : (metric.used ?? 0) >= (metric.limit ?? Number.POSITIVE_INFINITY));
  return exhausted ? "exhausted" : "available";
}

/** Run only the Claude usage provider, bounded independently of its network timeout. */
export async function verifyClaudeQuotaStatus(
  fetchUsage: () => Promise<ClaudeUsageResult> = fetchClaudeUsage,
  timeoutMs = CLAUDE_QUOTA_VERIFY_TIMEOUT_MS,
): Promise<ClaudeQuotaVerdict> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const usage = await Promise.race([
      fetchUsage(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Claude quota verification timed out")), timeoutMs);
        timer.unref?.();
      }),
    ]);
    return claudeQuotaVerdictFromUsage(usage);
  } catch {
    return "unknown";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** S-352 F8: the wake refusal for an instance that is not paused but whose CLI is not running (leader copy PASS, S-352). */
export const WAKE_UNSUPERVISED_ERROR = "The agent's CLI has stopped and won't restart by itself. Restart the agent instead.";

export class InstanceLifecycle {
  // A pending conversion is not a running agent. Expose only the exact startup card to the answer path.
  private readonly folderStarts = new Map<string, Daemon>();
  folderAnswerTarget(name: string, identity: string) {
    const runner = this.folderStarts.get(name);
    return runner?.currentRemoteCardIdentity() === identity ? runner : undefined;
  }

  readonly readOnlyHolds = new Map<string, number>();
  /** Active daemon processes: instanceName → Daemon */
  readonly daemons = new Map<string, InstanceRunner>();
  /** M-3302 (#4146): the instances whose last start found their backend's CLI definitely not installed. */
  private readonly missingBinaries = new Map<string, { backend: string; binary: string }>();
  /** M-3302: a start of `name` failed with `err`; when that start had found its binary missing, the failure is that (else null). */
  missingBinaryAt(name: string, err: unknown): BackendBinaryMissingError | null {
    if (err instanceof BackendBinaryMissingError) return err;
    const missing = this.missingBinaries.get(name);
    return missing ? new BackendBinaryMissingError(name, missing.backend, missing.binary) : null;
  }
  /**
   * Phase 2a: one transition (start / stop / wake / restart) at a time per
   * instance. A call that passes the current transition's handle runs inline;
   * anything else queues.
   */
  private transitionTails = new Map<string, Promise<void>>();
  private activeTransition = new Map<string, symbol>();
  /** Bumped synchronously by stop/restart: a start begun under an older epoch must not publish. */
  private lifecycleEpochs = new Map<string, number>();
  private nativeExitOwners = new Map<string,{token:symbol;daemon:Daemon;timer?:ReturnType<typeof setTimeout>}>();
  /** Single wake flight per instance: concurrent wakes share it. */
  private wakeFlights = new Map<string, Promise<void>>();
  /** Starts that begin their idle window now instead of at the persisted last inbound. */
  private activitySeedNow = new Set<string>();
  /** When each instance was last woken or started for work — the pre-claim lease clock. */
  private wokeAt = new Map<string, number>();
  /** login (backend, or backend:profile) → last auth-error alert time, so one expiry sends one alert. */
  private lastAuthAlertAt = new Map<string, number>();
  /**
   * login (backend, or backend:profile) → cached token-free auth verification (see AUTH_VERIFY_CACHE_MS).
   * The PROMISE is cached, not the result: a shared credential expiring makes
   * every instance of the backend fire in the same tick, and they must join
   * one in-flight check instead of each spawning their own.
   */
  private authVerifyCache = new Map<string, { at: number; promise: Promise<"valid" | "invalid" | "unknown"> }>();
  /** Only alerts for the same Codex launch account can share a live reading. */
  private readonly codexQuotaVerifyInFlight = new Map<string | null, Promise<CodexQuotaVerdict>>();
  /** Only alerts for the same Claude launch account can share a live reading. */
  private readonly claudeQuotaVerifyInFlight = new Map<string | null, Promise<ClaudeQuotaVerdict>>();
  /**
   * Minimum gap between MCP-revival auto-restarts of one instance. Kept here —
   * not in the daemon — because each restart replaces the daemon object, which
   * would take an in-daemon cooldown with it and allow a tight restart loop.
   */
  private static readonly MCP_AUTO_RESTART_COOLDOWN_MS = 15 * 60_000;
  /** instanceName → time of the last MCP-revival auto-restart. */
  private mcpAutoRestartAt = new Map<string, number>();
  /**
   * Per-instance tracking for model-capacity backoff retries (#905).
   * Counts how many times "Selected model is at capacity" triggered a backoff
   * restart within the sliding window; cleared implicitly when the window expires.
   * Stored on the lifecycle (not the daemon) so the count survives daemon restarts.
   */
  private capacityBackoffAttempts = new Map<string, { count: number; lastAt: number }>();
  /** #2282: transient429 recovery has its own budget; capacity errors cannot spend it. */
  private rateLimitNudgeAttempts = new Map<string, { count: number; lastAt: number }>();
  private static readonly RATE_LIMIT_NUDGE_DELAYS_MS = [30_000, 60_000, 120_000] as const;
  /** Active backoff restart timers, keyed by instance name. One per instance max. */
  private capacityBackoffTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Old Codex capacity rows to baseline in the replacement daemon (#949). */
  private capacityBackoffBaselines = new Map<string, { pattern: RegExp; count: number }>();
  /** Set only while a scheduled capacity retry is stopping/replacing its daemon. */
  private capacityBackoffRestarting = new Set<string>();
  /** 30-minute window for capacity retry accounting. */
  private static readonly CAPACITY_BACKOFF_WINDOW_MS = 30 * 60_000;
  /** Delay before each retry attempt (30s / 60s / 120s). */
  private static readonly CAPACITY_BACKOFF_DELAYS_MS = [30_000, 60_000, 120_000] as const;
  /** Max retries before giving up and pausing. */
  private static readonly CAPACITY_BACKOFF_MAX = 3;

  constructor(private ctx: LifecycleContext) {}

  /** M-2269: the last dialog text logged per instance — the same screen seen again on later scans is not logged again. */
  private readonly lastLoggedScreen = new Map<string, string>();
  /**
   * M-2269: `{ screen }` for a dialog/prompt event's Log row (the daemon already stripped, masked and capped it), or
   * nothing when there is none or it is the same text this instance's Log already has. Bookkeeping only.
   */
  private screenForLog(name: string, screen: string | undefined): { screen?: string } {
    if (typeof screen !== "string" || !screen) return {};
    if (this.lastLoggedScreen.get(name) === screen) return {};
    this.lastLoggedScreen.set(name, screen);
    return { screen };
  }

  /** Seed only the Codex daemon replacing a scheduled capacity retry. */
  private applyCapacityBackoffBaseline(name: string, backendName: string, daemon: InstanceRunner): void {
    if (backendName !== "codex") return;
    const baseline = this.capacityBackoffBaselines.get(name);
    if (baseline) daemon.seedErrorPatternOccurrenceCount("model_error", baseline.pattern, baseline.count);
  }

  /**
   * Report an incident to the user — unless the fleet is deliberately going
   * down, in which case the "incident" is the shutdown doing its job.
   *
   * `agend update` stops instances, kills their MCP servers and restarts the
   * daemon; every one of those looked like a crash to the alert path, so an
   * upgrade produced a burst of ⚠️ for things that were working correctly. That
   * burst is worse than noise: it teaches the operator to ignore the same alert
   * that matters when a process really does die on its own.
   *
   * The event log and daemon.log entries still happen at the call sites — this
   * suppresses the chat message, not the record. A crash outside a planned
   * restart notifies exactly as before.
   */
  /** @returns whether the notice was actually dispatched (false when suppressed). */
  private notifyIncident(name: string, kind: string, text: string): boolean {
    if (this.ctx.isPlannedRestart()) {
      this.ctx.logger.info({ name, kind }, "Incident notification suppressed — planned restart in progress");
      return false;
    }
    if (this.ctx.stormSuppressed?.(kind)) {
      this.ctx.logger.info({ name, kind }, "Incident notification suppressed — included in tmux storm summary");
      return false;
    }
    // A production `false` (no adapter / no route) means nobody saw it — it
    // must not count as dispatched, or a later retraction would be an orphan.
    const dispatched = this.ctx.notifyInstanceTopic(name, text);
    return dispatched !== false;
  }

  /**
   * #2897: a held dialog's notice in the instance's topic and in General — through the fleet's notice ledger when it
   * has one (one live message per place, edited in place, taken back on resolve), else as two fresh posts. The topic
   * notice is suppressed as before; the General text skips notifyFleetError's text throttle, as the ledger keeps it to one.
   */
  private notifyParked(name: string, kind: string, topicText: string, generalText: string, again = false): void {
    if (!this.ctx.showParkedNotice) {
      this.notifyIncident(name, kind, topicText);
      this.ctx.notifyFleetError?.(generalText);
      return;
    }
    if (this.ctx.isPlannedRestart()) {
      this.ctx.logger.info({ name, kind }, "Incident notification suppressed — planned restart in progress");
      return;
    }
    // As before: a storm folds the topic notice into its summary; General's is not part of that.
    const stormed = this.ctx.stormSuppressed?.(kind) === true;
    if (stormed) this.ctx.logger.info({ name, kind }, "Incident notification suppressed — included in tmux storm summary");
    if (again) this.ctx.showParkedNotice(name, stormed ? null : topicText, generalText, { again });
    else this.ctx.showParkedNotice(name, stormed ? null : topicText, generalText);
  }

  /**
   * Per-instance MCP incident fence. The mcp_died handler awaits an auth probe
   * (up to 5s) before it notifies; a recovery that lands inside that window
   * bumps the generation so the late death handler sends nothing — otherwise
   * the user would see "retracted" followed by the stale red alarm. The
   * retraction itself is only sent when a death notice really reached the
   * user (not when it was storm- or planned-restart-suppressed).
   */
  private mcpIncidents = new Map<string, { gen: number; deathNoticeSent: boolean }>();
  private mcpIncident(name: string): { gen: number; deathNoticeSent: boolean } {
    let s = this.mcpIncidents.get(name);
    if (!s) { s = { gen: 0, deathNoticeSent: false }; this.mcpIncidents.set(name, s); }
    return s;
  }

  /** Backend a running instance uses (config → fleet default). */
  private backendOf(name: string): string {
    return this.ctx.fleetConfig?.instances[name]?.backend
      ?? this.ctx.fleetConfig?.defaults?.backend
      ?? "claude-code";
  }

  /**
   * Confirm a pane-detected auth error with the backend's token-free status
   * probe before pausing anything: pattern matching over terminal text also
   * fires on an agent DISCUSSING a 401. "valid" means false positive — ignore.
   * "invalid" and "unknown" (timeout, missing binary) both pause: for a
   * suspected expiry, pausing too much is recoverable, delivering into a dead
   * CLI is not. Cached per backend so simultaneous alerts run one check.
   */
  private verifyAuthError(name: string): Promise<"valid" | "invalid" | "unknown"> {
    const backend = this.backendOf(name);
    return this.verifyBackendAuth(backend, this.profileOf(name, backend));
  }

  /**
   * The credential profile a running instance signs in with (#1699 follow-up): its login is that profile's, so its
   * auth error is judged, cached and reported against that login — never the backend's default one, which can be fine
   * while the profile's has expired.
   */
  private profileOf(name: string, backend: string): string | null {
    return this.ctx.credentialProfileOf?.(name, backend) ?? null;
  }

  private static loginKey(backend: string, profile: string | null): string {
    return profile ? `${backend}:${profile}` : backend;
  }

  private accountQuota<T extends string>(pending: Map<string | null, Promise<T>>, profile: string | null,
    probe: () => Promise<T>, fallback: T): Promise<T> {
    const running = pending.get(profile);
    if (running) return running;
    const promise = probe().catch(() => fallback).finally(() => pending.delete(profile));
    pending.set(profile, promise);
    return promise;
  }

  private verifyCodexQuota(profile: string | null): Promise<CodexQuotaVerdict> {
    return this.accountQuota(this.codexQuotaVerifyInFlight, profile, async () => {
      if (this.ctx.verifyCodexQuota) return this.ctx.verifyCodexQuota(profile);
      const home = profile === null ? undefined : credentialProfileStoreHome(getAgendHome(), "codex", profile);
      return verifyCodexQuotaStatus(() => fetchCodexUsage(home));
    }, "unknown");
  }

  private verifyClaudeQuota(profile: string | null): Promise<ClaudeQuotaVerdict> {
    return this.accountQuota(this.claudeQuotaVerifyInFlight, profile, async () => {
      if (this.ctx.verifyClaudeQuota) return this.ctx.verifyClaudeQuota(profile);
      // A separate usage-only login cannot disprove a managed credential's CLI alert.
      const dir = getAgendHome();
      if (claudeSubscriptionSuppressed(dir, profile)) return "unknown";
      const home = profile === null ? undefined : credentialProfileStoreHome(dir, "claude-code", profile);
      return verifyClaudeQuotaStatus(() => fetchClaudeUsage(home, profile === null ? { besideProfiles: true } : { profile }));
    }, "unknown");
  }

  /**
   * Same verification keyed by login — a backend's default one, or one of its credential profiles, probed with that
   * profile's environment (used by startup pre-flight priming).
   */
  verifyBackendAuth(backend: string, profile: string | null = null): Promise<"valid" | "invalid" | "unknown"> {
    // M-4085: a Claude login that starts on a saved setup-token or API key (the launcher binds it) is judged by that
    // credential, not by the CLI's own login file, which may be ended on purpose. Read each time (metadata only, cheap):
    // it changes as requests are observed. No managed credential, or unreadable state: the CLI is asked as before.
    if (backend === "claude-code") {
      const managed = managedClaudeAuthVerdict(getAgendHome(), profile);
      if (managed) return Promise.resolve(managed);
    }
    const key = InstanceLifecycle.loginKey(backend, profile);
    const cached = this.authVerifyCache.get(key);
    if (cached && Date.now() - cached.at < AUTH_VERIFY_CACHE_MS) return cached.promise;
    const check = LOGIN_FLOWS[backend]?.authCheck ?? BACKEND_AUTH_CHECKS[backend];
    // AGEND-250 (#3771 review P2-2): the whole launch of that account, not its environment alone. A CLI told its account by an argument (agy `--app_data_dir <folder>`) carries it in `args`; probing with the
    // environment only asked the DEFAULT account about a named agent's login (a valid default hid a named failure, a signed-out default paused a valid named agent). The cache key above names the account.
    const launch = profile ? credentialProfileLaunch(getAgendHome(), backend, profile) : null;
    const promise = check ? (launch ? checkAuthStatus(check, launch.env, launch.args) : checkAuthStatus(check)) : Promise.resolve("unknown" as const);
    this.authVerifyCache.set(key, { at: Date.now(), promise });
    return promise;
  }

  /** M-5487: the next question asks the CLI again: a person says that they have just signed in. */
  forgetAuthVerdict(backend: string, profile: string | null): void { this.authVerifyCache.delete(InstanceLifecycle.loginKey(backend, profile)); }

  /**
   * Startup pre-flight: warm the per-backend auth verification cache so the
   * detectors that fire seconds later (login-screen scan, MCP-died gate) get an
   * instant answer. Advisory only — a pre-flight result alone never pauses
   * anything, because e.g. codex on a custom provider runs fine while
   * `codex login status` reports logged out (live-verified on this fleet).
   */
  primeAuthVerification(logins: Iterable<{ backend: string; profile: string | null }>): void {
    const seen = new Set<string>();
    for (const { backend, profile } of logins) {
      const key = InstanceLifecycle.loginKey(backend, profile);
      if (seen.has(key)) continue;
      seen.add(key);
      void this.verifyBackendAuth(backend, profile).then(result => {
        if (result === "invalid") {
          this.ctx.logger.warn({ backend, profile }, "Pre-flight auth check failed — marking backend as auth-suspect");
        }
      }).catch(() => { /* verification is advisory */ });
    }
  }

  /**
   * One alert per backend per cooldown, naming every affected instance — a CLI's
   * credentials are shared, so N instances failing is ONE problem with ONE fix
   * (re-login once). The per-instance daemon cooldown can't dedupe across
   * instances, so the fleet-level map does it here.
   */
  /**
   * #5737: Generals held for an expired sign-in (they cannot pause), each with its token-free recheck. A watch belongs to
   * one daemon and one hold episode (the hold's `since`): a replaced daemon, or a hold that ended and began again, is a
   * new episode with a watch of its own.
   */
  private generalSignInWatch = new Map<string, GeneralSignInWatch>();
  /** How often a held General's sign-in is checked (token-free: the CLI's own status, no model call). */
  private static get GENERAL_SIGNIN_RECHECK_MS(): number { return 60_000; }

  /** The episode `daemon` holds now, or null when it holds none. */
  private static signInHoldSince(daemon: unknown): number | null {
    return (daemon as { claudeSignInLostIssue?(): { since: number } | null }).claudeSignInLostIssue?.()?.since ?? null;
  }

  /** Whether `watch` is still this General's: the same daemon, still live, still in the same hold episode. */
  private generalWatchCurrent(name: string, watch: GeneralSignInWatch | undefined): watch is GeneralSignInWatch {
    return !!watch && this.daemons.get(name) === watch.daemon && InstanceLifecycle.signInHoldSince(watch.daemon) === watch.since;
  }

  /** Retire `name`'s watch when it is no longer current (or `watch` exactly, when given). */
  private retireGeneralWatch(name: string, watch?: GeneralSignInWatch): void {
    const current = this.generalSignInWatch.get(name);
    if (!current || (watch && current !== watch)) return;
    clearInterval(current.timer);
    this.generalSignInWatch.delete(name);
  }

  /** #5737: whether `daemon` (General) already holds for its sign-in under a current watch: it was told once this episode. */
  private generalHeldNow(name: string, daemon: unknown): boolean {
    const watch = this.generalSignInWatch.get(name);
    if (watch && !this.generalWatchCurrent(name, watch)) this.retireGeneralWatch(name, watch);
    const live = this.generalSignInWatch.get(name);
    return !!live && live.daemon === daemon;
  }

  /**
   * #5737: hold General (`daemon`) for its sign-in and recheck it until a token-free check passes, then restart it (its
   * CLI holds the old login in memory) and say so once. False when it cannot hold (not a local Claude Code pane, or no
   * longer this name's daemon): the caller keeps its old path.
   */
  private holdGeneralForSignIn(name: string, daemon: unknown): boolean {
    if (this.daemons.get(name) !== daemon) return false;
    if (this.generalHeldNow(name, daemon)) return true;
    if (InstanceLifecycle.signInHoldSince(daemon) === null && !(daemon as { holdForEndedSignIn?(): boolean }).holdForEndedSignIn?.()) return false;
    const since = InstanceLifecycle.signInHoldSince(daemon);
    if (since === null) return false;
    this.retireGeneralWatch(name);
    this.ctx.logger.warn({ name }, "General's sign-in expired and General cannot pause: its deliveries wait until it signs in again");
    const watch: GeneralSignInWatch = { daemon, since, startedAt: Date.now(), checking: false, timer: setInterval(() => this.recheckGeneralSignIn(name, watch), InstanceLifecycle.GENERAL_SIGNIN_RECHECK_MS) };
    watch.timer.unref?.();
    this.generalSignInWatch.set(name, watch);
    return true;
  }

  /**
   * One recheck, single-flight per watch. Each step re-proves the watch is current (same daemon, same hold episode), so
   * a hold that ended meanwhile (an answer from the model, a new CLI) is never restarted or announced. The watch stays
   * through the restart; a restart that fails leaves it to retry on the next tick while the same hold is current.
   */
  private recheckGeneralSignIn(name: string, watch: GeneralSignInWatch): void {
    if (watch.checking) return;
    if (!this.generalWatchCurrent(name, watch)) { this.retireGeneralWatch(name, watch); return; }
    watch.checking = true;
    // A fresh answer each time: the cached "invalid" from the error itself would otherwise outlive the sign-in.
    const backend = this.backendOf(name);
    this.authVerifyCache.delete(InstanceLifecycle.loginKey(backend, this.profileOf(name, backend)));
    void this.verifyAuthError(name).then(async verdict => {
      if (verdict !== "valid") return;
      if (!this.generalWatchCurrent(name, watch)) { this.retireGeneralWatch(name, watch); return; }
      const secs = Math.round((Date.now() - watch.startedAt) / 1000), mins = Math.floor(secs / 60);
      this.ctx.logger.info({ name, downtime_s: secs }, "General's sign-in works again — restarting it to pick the sign-in up");
      try { await this.ctx.restartSingleInstance(name); }
      catch (err) { this.ctx.logger.warn({ err, name }, "General's restart after its sign-in failed; retrying on the next check"); return; }
      // Prism r2: announce only while this is still the watch on record and the agent that now runs is not held again
      // (a newer hold took over during the restart: its own watch says when that one ends).
      const owned = this.generalSignInWatch.get(name) === watch;
      this.retireGeneralWatch(name, watch);
      const successor = this.daemons.get(name);
      const successorHold = successor ? InstanceLifecycle.signInHoldSince(successor) : null;
      const newerHold = successorHold !== null && !(successor === watch.daemon && successorHold === watch.since);
      if (!owned || newerHold) {
        this.ctx.logger.info({ name }, "General restarted after its sign-in, but a newer hold took over — no recovery announced");
        return;
      }
      this.ctx.notifyInstanceTopic(name, t("inst.recovered", name, mins > 0 ? `${mins}m ${secs % 60}s` : `${secs}s`));
    }).catch(err => this.ctx.logger.warn({ err, name }, "General sign-in recheck failed"))
      .finally(() => { watch.checking = false; });
  }

  private notifyAuthErrorOnce(name: string, message: string, notificationTarget = name): void {
    const backend = this.backendOf(name);
    // #1699 follow-up: a credential profile is a login of its own — its own alert, its own instances, its own fix.
    const profile = this.profileOf(name, backend);
    const key = InstanceLifecycle.loginKey(backend, profile);
    const now = Date.now();
    const last = this.lastAuthAlertAt.get(key) ?? 0;
    if (now - last < AUTH_ALERT_COOLDOWN_MS) {
      this.ctx.logger.info({ name, backend, profile }, "auth error suppressed (this login already alerted)");
      return;
    }
    this.lastAuthAlertAt.set(key, now);

    const affected = [...this.daemons.keys()].filter(n => this.backendOf(n) === backend && this.profileOf(n, backend) === profile);
    const others = affected.filter(n => n !== name);
    const on = profile ? `\`${backend}\` profile \`${profile}\`` : `\`${backend}\``;
    const scope = others.length
      ? `${affected.length} instances on ${on}: ${affected.join(", ")}`
      : profile ? `\`${name}\` (${backend}, profile \`${profile}\`)` : `\`${name}\` (${backend})`;
    // A profile is signed in with its own variable: `/login <backend>` would sign the DEFAULT login in. claude-code's
    // (#1699 part 2), codex's and kiro-cli's (#3212 PR 4) are signed in from chat (`/login <backend> <profile>`); any
    // other backend's on the host.
    const profileLogin = profile ? credentialProfileLoginCommand(getAgendHome(), backend, profile) : null;
    // M-4088: a Claude profile that starts on a saved token or API key launches on it whatever the CLI's own login says,
    // and /login is refused for it: the fix is replacing the credential in Settings, so no sign-in text and no button.
    const savedCredential = backend === "claude-code" && managedClaudeAuthVerdict(getAgendHome(), profile) !== null;
    const chatLogin = !savedCredential && !!profileLogin && CHAT_PROFILE_LOGIN_BACKENDS.has(backend);
    if (savedCredential) {
      // The pane's or MCP's own headline names /login or the CLI sign-in: neither applies here.
      this.notifyIncident(notificationTarget, "auth_error", `🔑 ${t("inst.auth_saved_credential_refused")}\n\nAffects ${scope}. ${t("inst.auth_saved_credential_replace")}`);
      return;
    }
    // M-5230: name only a sign-in that works. Chat's /login declines Antigravity (its account is connected on the dashboard,
    // which wakes its agents) and has no flow for Muse or OpenCode.
    const flow = LOGIN_FLOWS[backend];
    const chatSignsIn = !!flow && flow.remoteLogin !== "unsupported";
    const structured = chatSignsIn ? null : hostFacts(backend, "structuredSignIn");
    let hasButton = false;
    if (structured) try { hasButton = this.ctx.signInFromDashboard?.(backend, profile ?? null) === true; } catch { /* not known: say what to do without the button too */ }
    const remedy = structured && hasButton
      ? `Press Connect or Reconnect on its account in Settings → AI accounts & keys on the dashboard; \`/login\` does not work for ${backend}.`
      : structured
      ? `If its account in Settings → AI accounts & keys on the dashboard has a Connect or Reconnect button, press it. If not, update ${hostFacts(backend, "install")?.binary ?? backend}${structured.minVersion ? ` to ${structured.minVersion} or newer` : ""}, or sign in on the AgEnD computer with \`${profileLogin ?? flow?.command ?? backend}\` and wake the affected instance(s). \`/login\` does not work for ${backend}.`
      : chatLogin
      // 721ca0c3: never guide a person to type a host command — the chat sign-in is the way.
      ? `Use \`/login ${backend} ${profile}\` to sign that profile in remotely.`
      : profileLogin
      ? `Run \`${profileLogin}\` on the AgEnD computer, then wake the affected instance(s).`
      : backend === "opencode"
        ? "Run `opencode auth login` in a terminal, then wake the affected instance(s)."
      : backend === "muse"
        ? "AgEnD has no sign-in for Muse: run `muse login` on the AgEnD computer, then wake the affected instance(s)."
      : !chatSignsIn
        ? `AgEnD has no sign-in for ${backend}: sign in to it on the AgEnD computer, then wake the affected instance(s).`
        : `Use \`/login ${backend}\` to re-login remotely.`;
    const shared = profile
      ? "Credentials are shared per profile — one sign-in restores all of them; affected instances pause until then."
      : "Credentials are shared per backend — one re-login restores all of them; affected instances pause until then.";
    const dispatched = this.notifyIncident(notificationTarget, "auth_error",
      `🔑 ${message}\n\nAffects ${scope}. ${shared} ${remedy}`);
    // Only alongside an alert somebody actually saw: a button on its own, or one
    // trailing a suppressed alert, is a control with no explanation next to it. For a profile only where its login
    // runs from chat, and then the button carries the profile — the plain button signs the default login in.
    if (dispatched && chatSignsIn && (!profileLogin || chatLogin)) {
      void (profile ? this.ctx.offerBackendLogin?.(notificationTarget, backend, profile) : this.ctx.offerBackendLogin?.(notificationTarget, backend))
        ?.catch(err => this.ctx.logger.warn({ err, backend, profile }, "Could not offer the re-login button"));
    }
  }

  /**
   * A fleet-wide backend outage (see backend-outage.ts): record the sighting so
   * startup stops spending `--resume` attempts on it, and notify ONCE per
   * outage at fleet level — kiro prints the line every 10s on every instance,
   * so per-instance incidents would be N × (one message per cooldown).
   */
  private noteBackendOutage(name: string, message: string, notificationTarget?: string): void {
    const backend = this.backendOf(name);
    const result = this.ctx.backendOutage?.record(backend, name, message);
    this.ctx.eventLog?.insert(name, "backend_unreachable", { backend, message });
    if (result && !result.isNew) {
      this.ctx.logger.info({ name, backend }, "backend outage sighting (already alerted)");
      return;
    }
    const text = t("inst.backend_unreachable", backend, message);
    if (this.ctx.notifyFleetError) this.ctx.notifyFleetError(text);
    else if (notificationTarget) this.notifyIncident(notificationTarget, "pty_error", text);
  }

  /**
   * System errors from a ClassicBot belong in the operator's General topic,
   * never in the end user's chat channel. Fleet-topic instances retain their
   * existing local notification target.
   */
  private ptyErrorNotificationTarget(name: string): string | undefined {
    if (!this.ctx.isClassicInstance?.(name)) return name;
    const general = this.findGeneralInstance();
    if (!general) {
      this.ctx.logger.warn({ name }, "ClassicBot PTY error has no General topic notification target");
    }
    return general;
  }

  /**
   * Handlers for the events that mean "something went wrong".
   *
   * Extracted from start() so the planned-restart suppression can be exercised
   * against a plain event emitter — the alternative is a real Daemon, which
   * means a real tmux window, which is why this rule went untested before.
   */
  /**
   * A backend's launch fallback (e.g. Codex could not read its session DB and
   * chose which conversation to continue, #984). Posted even during a planned
   * restart: an upgrade restart is exactly when a changed Codex schema shows
   * up, and the operator needs to know which conversation each instance is in.
   */
  attachLaunchWarningHandler(name: string, daemon: IncidentEventSource): void {
    daemon.on("backend_launch_warning", safeHandler((data: { name: string; message: string; quiet?: boolean }) => {
      this.ctx.eventLog?.insert(name, "backend_launch_warning", { message: data.message });
      // #1794: a quiet warning changes nothing for the user — the Log tab keeps it, the topic does not get it.
      if (data.quiet !== true) this.ctx.notifyInstanceTopic(name, t("inst.backend_launch_warning", name, data.message));
    }, this.ctx.logger, `daemon.backend_launch_warning[${name}]`));
  }

  /**
   * The daemon gave up resuming after repeated startup failures and started a
   * fresh conversation (#737, #749). Without this the only trace was an error
   * line in daemon.log. Attached before start, because the startup spawn is
   * where it happens; and never suppressed for a planned restart, which is
   * exactly when the user expects the conversation to carry on. A ClassicBot's
   * channel is the end user's chat, so its notice goes to General only.
   */
  attachResumeHeldHandler(name: string, daemon: IncidentEventSource): void {
    daemon.on("resume_held", safeHandler(async (_name: string, attempts: number) => {
      this.ctx.eventLog?.insert(name, "resume_held", { attempts });
      this.ctx.logger.warn({ name, attempts }, "The conversation could not be resumed — stopped, a person is asked");
      this.ctx.webhookEmit("resume_held", name, { attempts });
      await this.ctx.notifyResumeHeld?.(name, attempts);
    }, this.ctx.logger, `daemon.resume_held[${name}]`));
    // The CLI itself said that the stored conversation does not exist: nothing to decide, but never a silent new start.
    daemon.on("context_lost", safeHandler((_name: string, reason: string, say: boolean) => {
      this.ctx.eventLog?.insert(name, "context_lost", { reason });
      this.ctx.webhookEmit("context_lost", name, { reason });
      if (say) this.ctx.notifyInstanceTopic(name, t("conversation.gone"));
    }, this.ctx.logger, `daemon.context_lost[${name}]`));
  }

  /**
   * Daemon delivery events → the status reaction on the inbound message. The
   * emoji for each status comes from config (#1005); this only names it.
   */
  /**
   * M-5142: a person's message a stop kept before it was written gets a fresh receipt preparation when the next CLI
   * sends it, so that write settles the person's receipt. No preparation: sent as before, its receipt left as it was.
   */
  attachHumanReceiptRedelivery(name: string, daemon: Pick<import("./daemon.js").Daemon, "humanReceiptRedelivery">): void {
    daemon.humanReceiptRedelivery = (request) => {
      try { return this.ctx.prepareHumanReceiptRedelivery?.(name, daemon as import("./daemon.js").Daemon, request) ?? null; }
      catch (err) { this.ctx.logger.warn({ err, name }, "Could not prepare a kept message's receipt for the next CLI"); return null; }
    };
  }

  attachDeliveryStatusHandlers(name: string, daemon: IncidentEventSource): void {
    daemon.on("message_queued", (data: { chatId: string; messageId: string; threadId?: string }) => {
      this.ctx.reactMessageStatus(name, data.chatId, data.messageId, "queued", data.threadId);
    });
    daemon.on("message_cli_stage", safeHandler((data: { messageId: string; stage: string }) => {
      if (data.stage === "handed" || data.stage === "consumed" || data.stage === "dropped") this.ctx.reportCliStage?.(name, data.messageId, data.stage);
    }, this.ctx.logger, `daemon.message_cli_stage[${name}]`));
    // processing: the agent has the message; delivered: it started on it.
    // The emoji for each comes from config (#1005).
    daemon.on("message_delivered", (data: { chatId: string; messageId: string; threadId?: string }) => {
      this.ctx.reactMessageStatus(name, data.chatId, data.messageId, "processing", data.threadId);
    });
    // #3731: a message that asked to interject went another way than first said (the turn was cut short, the CLI refused it, or it was held).
    daemon.on("message_steered", safeHandler((data: { messageId: string; steer: string }) => {
      if (data && (data.steer === "interrupted" || data.steer === "refused" || data.steer === "held" || data.steer === "held_unverified")) this.ctx.reportSteer?.(name, data.messageId, data.steer);
    }, this.ctx.logger, `daemon.message_steered[${name}]`));
    daemon.on("message_confirmed", (data: { chatId: string; messageId: string; threadId?: string }) => {
      if (this.ctx.finishDeliveryStatus) this.ctx.finishDeliveryStatus(name, data.chatId, data.messageId, "delivered", data.threadId);
      else this.ctx.reactMessageStatus(name, data.chatId, data.messageId, "delivered", data.threadId);
    });
    daemon.on("message_failed", safeHandler((data: { chatId: string; messageId: string; threadId?: string; phase?: string; proof?: string }) => {
      this.ctx.eventLog?.insert(name, "message_failed", { messageId: data.messageId, phase: data.phase, proof: data.proof });
      this.ctx.logger.warn({ name, messageId: data.messageId, phase: data.phase, proof: data.proof }, "Message delivery failed");
      if (this.ctx.finishDeliveryStatus) this.ctx.finishDeliveryStatus(name, data.chatId, data.messageId, "failed", data.threadId);
      else this.ctx.reactMessageStatus(name, data.chatId, data.messageId, "failed", data.threadId);
    }, this.ctx.logger, `daemon.message_failed[${name}]`));
    daemon.on("queue_stop_blocked", safeHandler(() => {
      this.ctx.notifyInstanceTopic(name, t("delivery.queue_stop_blocked", name));
    }, this.ctx.logger, `daemon.queue_stop_blocked[${name}]`));
    // #2770: a cancel dropped these before they reached the CLI. Each is marked ❌ and the person is told once, instead of
    // the messages quietly ending "uncertain".
    daemon.on("human_messages_cancelled", safeHandler((data: { messages: Array<{ chatId: string; messageId: string; threadId?: string }> }) => {
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      if (!messages.length) return;
      this.ctx.eventLog?.insert(name, "messages_cancelled", { count: messages.length });
      this.ctx.logger.info({ name, count: messages.length }, "Messages dropped by a cancel before delivery — telling the person");
      for (const m of messages) {
        if (this.ctx.finishDeliveryStatus) this.ctx.finishDeliveryStatus(name, m.chatId, m.messageId, "failed", m.threadId);
        else this.ctx.reactMessageStatus(name, m.chatId, m.messageId, "failed", m.threadId);
      }
      this.ctx.notifyInstanceTopic(name, t("delivery.cancelled_unsent", messages.length, name));
    }, this.ctx.logger, `daemon.human_messages_cancelled[${name}]`));
    // #3731: an ACP turn an earlier daemon began and never finished (kill -9, OOM, a reboot): its reply may be lost. The person is told once,
    // where the message was written; the runner removed the record first, so a second start says nothing.
    daemon.on("human_turn_interrupted", safeHandler((data: { chatId: string; messageId: string; threadId?: string; adapterId?: string; ts?: string; startedAt: number }) => {
      if (!data || typeof data.messageId !== "string") return;
      this.ctx.eventLog?.insert(name, "turn_interrupted", { messageId: data.messageId });
      this.ctx.logger.warn({ name, messageId: data.messageId }, "A message's turn was cut short by a daemon restart — telling the person");
      this.ctx.noticeInterruptedTurn?.(name, data);
    }, this.ctx.logger, `daemon.human_turn_interrupted[${name}]`));
    // M-4446: messages still waiting for the CLI when it stopped, that could not be carried to the next one. Each is
    // marked ❌ and the person is told once (a web-only fleet: a Notice in the web chat).
    daemon.on("human_messages_unsent", safeHandler((data: { messages: Array<{ chatId: string; messageId: string; threadId?: string }> }) => {
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      if (!messages.length) return;
      this.ctx.eventLog?.insert(name, "messages_cancelled", { count: messages.length, reason: "stopped" });
      this.ctx.logger.warn({ name, count: messages.length }, "Messages waiting for the CLI were not carried across its stop — telling the person");
      for (const m of messages) {
        if (this.ctx.finishDeliveryStatus) this.ctx.finishDeliveryStatus(name, m.chatId, m.messageId, "failed", m.threadId);
        else this.ctx.reactMessageStatus(name, m.chatId, m.messageId, "failed", m.threadId);
      }
      this.ctx.notifyInstanceTopic(name, t("delivery.unsent_after_stop", messages.length, name));
    }, this.ctx.logger, `daemon.human_messages_unsent[${name}]`));
    // #3030: messages handed to the busy CLI's own queue that it never took (it went idle without them), or that a
    // restart left unverifiable (its transcript could not be read, so they were not sent again). Each is marked ❌ and
    // the person is told once — never a silent ✅.
    daemon.on("human_handoffs_unsettled", safeHandler((data: { reason: "not-taken" | "unverifiable"; messages: Array<{ chatId: string; messageId: string; threadId?: string }> }) => {
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      if (!messages.length) return;
      const reason = data.reason === "unverifiable" ? "unverifiable" : "not-taken";
      this.ctx.eventLog?.insert(name, "handoffs_unsettled", { reason, count: messages.length });
      this.ctx.logger.warn({ name, reason, count: messages.length }, "Queued messages not taken by the CLI — telling the person");
      for (const m of messages) {
        if (this.ctx.finishDeliveryStatus) this.ctx.finishDeliveryStatus(name, m.chatId, m.messageId, "failed", m.threadId);
        else this.ctx.reactMessageStatus(name, m.chatId, m.messageId, "failed", m.threadId);
      }
      this.ctx.notifyInstanceTopic(name, t(reason === "unverifiable" ? "delivery.handoff_unverified_after_restart" : "delivery.handoff_not_taken", messages.length, name));
    }, this.ctx.logger, `daemon.human_handoffs_unsettled[${name}]`));
  }

  nativeRecoveryPending(name:string):boolean{return this.nativeExitOwners.has(name);}
  cancelNativeRecovery(name?:string,owner?:symbol):void{
    for(const [target,run] of this.nativeExitOwners){if(name!==undefined&&target!==name||owner!==undefined&&run.token!==owner)continue;clearTimeout(run.timer);this.nativeExitOwners.delete(target);}
  }
  resetNativeCrashBudget(name:string):void{
    this.cancelNativeRecovery(name);const pin=this.ctx.nativePanePinnedSession?.(name);if(pin){ensureInstanceDir(this.ctx.getInstanceDir(name));new NativePaneCrashBudget(join(this.ctx.getInstanceDir(name),"native-crash-state.json")).reset(pin);}
  }
  private async nativePaneExited(name:string,daemon:Daemon,data:{name:string;snapshot:RuntimePaneSnapshot;owner:InteractionOwner}):Promise<void>{
    const config=this.ctx.fleetConfig?.instances[name],epoch=this.epochOf(name),pin=data.snapshot.sessionId,profilePin=this.ctx.nativePanePinnedSession?.(name)??undefined;
    if(!isNativePaneInstance(config)||data.name!==name||this.daemons.get(name)!==daemon||!daemon.nativePaneExitCurrent(data.snapshot,data.owner)
      ||pin!==undefined&&profilePin!==undefined&&profilePin!==pin||this.nativeExitOwners.has(name)||this.ctx.isPlannedRestart())return;
    const token=Symbol(name),run={token,daemon,timer:undefined as ReturnType<typeof setTimeout>|undefined};this.nativeExitOwners.set(name,run);
    const current=()=>this.nativeExitOwners.get(name)===run&&this.daemons.get(name)===daemon&&this.epochOf(name)===epoch
      &&this.ctx.fleetConfig?.instances[name]===config&&((this.ctx.nativePanePinnedSession?.(name)??undefined)===profilePin||profilePin===undefined&&pin!==undefined&&this.ctx.nativePanePinnedSession?.(name)===pin)&&!this.isPaused(name)&&!this.ctx.isPlannedRestart()
      &&(config.machine_id?remoteRuntimeEnabled():localWindowsCliEnabled());
    daemon.fenceDeliveryWritesForStop();
    try{
      const decision=pin&&profilePin?new NativePaneCrashBudget(join(this.ctx.getInstanceDir(name),"native-crash-state.json")).observe(pin,data.snapshot.exitCode,config.restart_policy):null;
      await this.runTransition(name,async()=>{
        if(!current())return;
        if(!await daemon.waitForDeliveryWritesToDrain(RECONCILIATION_WRITE_DRAIN_TIMEOUT_MS)||!current())throw Error("Native input writes have not drained");
        if(this.ctx.deliveryOutbox){
          this.ctx.deliveryOutbox.markTargetReconciliationPending(name,daemon.bootId);
          if(!await daemon.reconcileNativeDeliveries(this.ctx.deliveryOutbox,current)||!current())throw Error("Native delivery reconciliation is unconfirmed");
        }
        // Close finalizes the exact positive exit; no PID lookup or signal exists on this path.
        await daemon.stop({nativePane:"close"});
        if(!current())return;
        this.ctx.eventLog?.insert(name,"native_pane_exited",{exitCode:data.snapshot.exitCode??null,sessionId:pin,decision:decision?.kind??"no-conversation",count:decision?.count??0});
        if(!decision){
          this.ctx.holdNativePaneRecovery?.(name,new NativePaneRecoveryError({kind:"session-unconfirmed",launchId:data.snapshot.launchId,sessionId:this.ctx.nativePanePinnedSession?.(name)??undefined,...(config.backend==="codex"?{provider:"codex" as const}:{})}));
          this.ctx.setTopicIcon(name,"red");return;
        }
        if(decision.kind!=="retry"){
          if(decision.kind==="normal")await this.ctx.notifyNormalExit(name);
          else this.notifyIncident(name,decision.kind==="loop"?"crash_loop":"supervision_ended",t("inst.respawn_paused",name));
          this.ctx.setTopicIcon(name,"red");return;
        }
        const timer=setTimeout(()=>{
          run.timer=undefined;
          void this.runTransition(name,async()=>{
            if(!current())return;
            await this.stopInTransition(name,token);
            // Our own stop advances once. An operator's concurrent stop/config change prevents publication.
            if(this.nativeExitOwners.get(name)!==run||this.epochOf(name)!==epoch+1||this.daemons.has(name)
              ||this.ctx.fleetConfig?.instances[name]!==config||this.ctx.nativePanePinnedSession?.(name)!==pin||this.isPaused(name)||this.ctx.isPlannedRestart()
              ||!(config.machine_id?remoteRuntimeEnabled():localWindowsCliEnabled()))return;
            await this.startInTransition(name,config,true,{kind:"fleet-topic",backend:config.backend??"codex",model:config.model||"default"});
            if(this.nativeExitOwners.get(name)!==run||this.epochOf(name)!==epoch+1||this.ctx.isPlannedRestart())return;
            await this.ctx.connectIpcToInstance(name);
          }).catch(error=>{if(this.nativeExitOwners.get(name)===run&&!this.ctx.isPlannedRestart()){if(this.ctx.holdNativePaneRecovery?.(name,error))return;this.ctx.logger.error({name,err:error},"Native conversation resume failed; its pin was retained");this.notifyIncident(name,"supervision_ended",t("inst.respawn_paused",name));}})
            .finally(()=>{this.cancelNativeRecovery(name,token);this.ctx.onNativePaneRecoverySettled?.(name);});
        },decision.delay);timer.unref?.();run.timer=timer;
      });
      if(!run.timer)this.cancelNativeRecovery(name,token);
    }catch(error){if(this.nativeExitOwners.get(name)===run&&!this.ctx.isPlannedRestart()){this.ctx.logger.error({name,err:error},"Native crash recovery held without a fresh fallback");this.notifyIncident(name,"supervision_ended",t("inst.respawn_paused",name));}this.cancelNativeRecovery(name,token);}
    finally{if(!run.timer)this.ctx.onNativePaneRecoverySettled?.(name);}
  }

  /**
   * The backend and credential profile a launch is bound to. The `config` a start is handed has the fleet defaults ALREADY applied (config.ts), and the daemon only ever reads its own copy of it
   * (`structuredClone` in its constructor), so a missing profile means the DEFAULT login — it is never filled in from the fleet's CURRENT defaults: a named default saved while the start was still
   * waiting (the manager's binary resolution, the credential admission) is not what this daemon runs as. No await, no read of the live fleet configuration for the profile.
   */
  private launchBindingOf(config: InstanceConfig): { backend: string; profile: string | null } {
    const backend = config.backend ?? this.ctx.fleetConfig?.defaults?.backend ?? "claude-code";
    return { backend, profile: isWindowsInstance(config) || !credentialHomeSpec(backend) ? null : instanceCredentialProfile(config, undefined, backend) };
  }

  /**
   * `launch` is what the start captured before its first await; without it (a caller that attaches at creation) the live configuration is read now, which is the same moment.
   */
  attachIncidentHandlers(name: string, daemon: IncidentEventSource, launch?: { backend: string; profile: string | null }): void {
    // #5737 (Prism r1): a deferred auth pause the pane reconfirmed (the token-free check had timed out) cannot land on
    // General either: it holds for its sign-in instead. The start path's auto-pause handler leaves exactly this case here.
    daemon.on("auto_pause_requested", safeHandler((data?: { reason?: PauseReason }) => {
      if (data?.reason !== "auth" || !isGeneralInstance(this.ctx.fleetConfig, name)) return;
      if (!this.holdGeneralForSignIn(name, daemon)) this.ctx.logger.warn({ name }, "General's reconfirmed auth failure could not be held (not a local Claude Code pane)");
    }, this.ctx.logger, `autoPauseAuthGeneral[${name}]`));
    // AGEND-250 (#3771 review P2-6): the credential this daemon was LAUNCHED with, fixed at launch. An agent that keeps running after its account was changed in the configuration still runs as,
    // and hits the quota of, the account it started with. AGEND-251: and a change saved while the START was still awaiting is "after the launch" too, backend included.
    // A missing binding or a Windows runtime is not evidence of a shared host login.
    const instance = this.ctx.fleetConfig?.instances?.[name];
    const hostBound = instance ? instance.runtime !== "linux" && !isWindowsInstance(instance) : launch !== undefined;
    const launchedBackend = launch?.backend ?? this.backendOf(name);
    const launchedProfile = launch ? launch.profile : this.profileOf(name, launchedBackend);
    const agySlot = launchedBackend === "antigravity" ? antigravityCapKey(launchedProfile) : null;
    const sameAgyLogin = agySlot ? bindAntigravityLogin(agySlot) : undefined;
    if(daemon.usesNativePane?.())daemon.on("native_pane_exited",safeHandler((data:{name:string;snapshot:RuntimePaneSnapshot;owner:InteractionOwner})=>this.nativePaneExited(name,daemon as Daemon,data),this.ctx.logger,`daemon.native_pane_exited[${name}]`));
    daemon.on("capacity_nudge_cancelled", safeHandler((data: { reason: string; target: string }) => {
      const reason = data.reason === "the user cancelled" ? t("inst.codex_retry_cancel_reason_user")
        : data.reason === "the instance was stopped, paused or respawned" || data.reason === "the instance is not running" ? t("inst.codex_retry_cancel_reason_stopped")
        : data.reason === "the instance has work of its own" ? t("inst.codex_retry_cancel_reason_work")
        : data.reason === "the failed turn is no longer idle with an empty input" ? t("inst.codex_retry_cancel_reason_pane")
        : t("inst.codex_retry_cancel_reason_unsent");
      this.ctx.eventLog?.insert(name, "capacity_nudge_cancelled", { reason: data.reason });
      // Settle an already-dispatched promise in its original channel, including
      // during a planned stop. This is not a new restart/storm incident alarm.
      if (this.ctx.notifyInstanceTopic(data.target, t("inst.codex_retry_cancelled", name, reason)) === false) {
        this.ctx.logger.warn({ name }, "Could not dispatch retry cancellation notice");
      }
    }, this.ctx.logger, `daemon.capacity_nudge_cancelled[${name}]`));
    const hangDetector = daemon.getHangDetector?.();
    if (hangDetector) {
      hangDetector.on("hang", safeHandler(async (data?: { unchangedForMs?: number }) => {
        this.ctx.eventLog?.insert(name, "hang_detected", {});
        this.ctx.logger.warn({ name }, "Instance appears hung");

        if (this.ctx.isPlannedRestart()) {
          // A graceful stop makes every pane look frozen; alerting on that (with
          // a restart button, no less) during `agend update` is pure noise. The
          // same suppression interactive-prompt and normal-exit already apply.
          // Checked BEFORE the task nudge: injecting new work into a CLI that is
          // being shut down would only delay the stop.
          this.ctx.logger.info({ name }, "Hang notification suppressed — planned restart in progress");
          return;
        }
        if (this.ctx.stormSuppressed?.("hang")) {
          this.ctx.logger.info({ name }, "Hang notification suppressed — included in tmux storm summary");
          return;
        }

        // Check if instance has claimed tasks — nudge it to continue
        const claimedTasks = this.ctx.listClaimedTasks(name);
        if (claimedTasks.length > 0) {
          const task = claimedTasks[0];
          this.ctx.eventLog?.insert(name, "idle_task_nudge", { taskId: task.id, taskTitle: task.title });
          // Inject nudge message into the instance's CLI session
          const ipc = this.ctx.instanceIpcClients.get(name);
          if (ipc?.connected) {
            ipc.send({
              type: "fleet_inbound",
              content: `[system] You have a claimed task: "${task.title}" (#${task.id}). Continue working on it, or use task(done) / task(update, status=blocked) to update status.`,
              meta: { chat_id: "", thread_id: "", ts: new Date().toISOString() },
            });
          }
        }

        await this.ctx.sendHangNotification(name, data?.unchangedForMs);
        this.ctx.webhookEmit("hang", name);
      }, this.ctx.logger, `hangDetector[${name}]`));
    }

    daemon.on("crash_respawn", safeHandler(() => {
      this.ctx.eventLog?.insert(name, "crash_respawn", {});
      this.ctx.logger.warn({ name }, "Instance crashed and respawned");
      this.notifyIncident(name, "crash_respawn", t("inst.crashed_respawned", name));
      const generalName = this.findGeneralInstance();
      if (generalName && generalName !== name) {
        this.notifyIncident(generalName, "crash_respawn", t("inst.crashed_respawned_log", name));
      }
    }, this.ctx.logger, `daemon.crash_respawn[${name}]`));

    // #1314: a relative `file:` ref still read from the fleet directory (one-release fallback): tell the topic once.
    daemon.on("prompt_file_fallback", safeHandler((data: { field: string; path: string; legacyPath: string }) => {
      this.ctx.notifyInstanceTopic(name, t("prompt_file.fleet_dir_fallback", data.field, data.legacyPath, data.path));
    }, this.ctx.logger, `daemon.prompt_file_fallback[${name}]`));

    daemon.on("startup_backend_unreachable", safeHandler(async (data: { name: string; backend: string }) => {
      // The daemon's crash-respawn hit the backend outage and paused itself.
      // Stop it cleanly (session kept) and let the fleet's delayed retry bring
      // it back once the backend answers — instead of `crashed` forever.
      this.ctx.eventLog?.insert(name, "startup_backend_unreachable", { backend: data.backend });
      this.ctx.logger.warn({ name, backend: data.backend }, "Respawn blocked by backend outage — stopping the daemon for a delayed startup retry");
      if (this.ctx.handOffToStartupRetry) {
        await this.ctx.handOffToStartupRetry(name, daemon);
        return;
      }
      // No fleet coordinator: stop only if this daemon is still the registered one.
      if (await this.stopIfCurrent(name, daemon)) this.ctx.scheduleStartupRetry?.(name, 0);
    }, this.ctx.logger, `daemon.startup_backend_unreachable[${name}]`));

    daemon.on("tmux_server_crash", safeHandler(() => {
      this.ctx.eventLog?.insert(name, "tmux_server_crash", {});
      this.ctx.logger.error({ name }, "tmux server crash joined fleet storm window");
    }, this.ctx.logger, `daemon.tmux_server_crash[${name}]`));

    daemon.on("snapshot_failed", safeHandler(() => {
      this.ctx.eventLog?.insert(name, "snapshot_failed", {});
      this.notifyIncident(name, "snapshot_failed", t("inst.restarted_no_context", name));
    }, this.ctx.logger, `daemon.snapshot_failed[${name}]`));

    daemon.on("supervision_ended", safeHandler(async (data: { name: string; reason: string; remedy: string; exitCode?: number; cause?: "cli_unsupported" | "session_oom" | "oom_unclear" | "resume_blocked" | "resume_held" }) => {
      // The instance is dead and nothing will restart it. Say so where the operator
      // is looking, and mark the topic — otherwise messages routed here just queue
      // or fail with a bare ❌ and the dashboard still looks normal.
      this.ctx.eventLog?.insert(name, "supervision_ended", { reason: data.reason });
      this.ctx.onSupervisionGone?.(name, "supervision_ended", data.reason);
      if (data.exitCode === 0) {
        this.ctx.logger.info({ name, exitCode: data.exitCode }, "CLI exited normally and will not restart automatically");
        if (this.ctx.isPlannedRestart()) {
          this.ctx.logger.info({ name }, "Normal-exit controls suppressed — planned restart in progress");
        } else {
          await this.ctx.notifyNormalExit(name);
        }
        this.ctx.setTopicIcon(name, "red");
        return;
      }
      if (data.cause === "session_oom" || data.cause === "oom_unclear") {
        if (this.daemons.get(name) !== daemon) return;
        if (!this.ctx.isPlannedRestart()) await this.ctx.notifySessionOomStop?.(name, data.cause === "oom_unclear");
        if (this.daemons.get(name) !== daemon) return;
      }
      this.ctx.logger.error({ name, reason: data.reason }, "Instance is no longer supervised");
      if (data.cause === "resume_held") { this.ctx.setTopicIcon(name, "red"); return; }   // its card asks (notifyResumeHeld)
      this.notifyIncident(
        name,
        "supervision_ended",
        `🛑 ${name} is no longer running and will not be restarted automatically — ${data.reason}.\n${data.remedy}`,
      );
      if (data.cause === "cli_unsupported") this.ctx.queueKiroIncompatNotice?.(name, data.reason);
      this.ctx.setTopicIcon(name, "red");
    }, this.ctx.logger, `daemon.supervision_ended[${name}]`));

    daemon.on("health_check_error", safeHandler((data: { name: string; message: string }) => {
      this.ctx.eventLog?.insert(name, "health_check_error", { message: data.message });
      this.ctx.logger.error({ name, message: data.message }, "Health check failing — instance supervision degraded");
      this.notifyIncident(
        name,
        "health_check_error",
        `⚠️ ${name}: health check is failing (\`${data.message}\`). Crash detection for this instance may be degraded — see daemon.log.`,
      );
    }, this.ctx.logger, `daemon.health_check_error[${name}]`));

    daemon.on("crash_loop", safeHandler(() => {
      this.ctx.eventLog?.insert(name, "crash_loop", {});
      this.ctx.onSupervisionGone?.(name, "crash_loop", "respawn paused after repeated crashes");
      this.ctx.logger.error({ name }, "Instance in crash loop — respawn paused");
      this.notifyIncident(name, "crash_loop", t("inst.respawn_paused", name));
      this.ctx.setTopicIcon(name, "red");
    }, this.ctx.logger, `daemon.crash_loop[${name}]`));

    daemon.on("muse_relay_exhausted", safeHandler(() => {
      // The usage relay is gone and the CLI is (or will shortly be) back on a
      // direct connection. Without this notice the operator only sees turns
      // failing against a dead relay port, or usage quietly going stale.
      this.ctx.eventLog?.insert(name, "muse_relay_exhausted", {});
      this.notifyIncident(name, "muse_relay_exhausted", t("inst.muse_relay_exhausted", name));
    }, this.ctx.logger, `daemon.muse_relay_exhausted[${name}]`));

    daemon.on("mcp_died", safeHandler(async (data: { name: string; pid: number; autoRestart?: boolean; authSuspected?: boolean; neverConnected?: boolean; acp?: boolean }) => {
      if (daemon.staleAuthIssue?.()) return; // The instance-specific restart notice already covers this symptom.
      const stormAtDetection = this.ctx.stormWindow?.isActive() === true;
      const incident = this.mcpIncident(name);
      const generation = ++incident.gen;
      incident.deathNoticeSent = false;
      this.ctx.eventLog?.insert(name, "mcp_died", { pid: data.pid, ...(data.neverConnected ? { neverConnected: true } : {}) });
      this.ctx.logger.error({ name, pid: data.pid, neverConnected: data.neverConnected === true }, data.neverConnected
        ? "MCP server never connected — instance cannot use agend tools"
        : "MCP server died — instance cannot use agend tools");
      this.ctx.webhookEmit("mcp_died", name, { pid: data.pid });
      // Auth outranks MCP: when the CLI lost authentication, "MCP server died"
      // is a symptom and the fix is /login, not a restart. The daemon flags a
      // suspicion it already confirmed (login screen / 401 pattern); otherwise
      // ask the cached token-free probe. Only a CONFIRMED invalid swaps the
      // message — valid or uncertain keeps the accurate MCP report below.
      const verdict = data.authSuspected ? "invalid" : await this.verifyAuthError(name);
      if (incident.gen !== generation || daemon.staleAuthIssue?.()) {
        // The server recovered (or a newer death superseded this one) while the
        // probe ran. Anything we would say now is stale — say nothing.
        this.ctx.logger.info({ name, pid: data.pid }, "MCP death report superseded during the auth probe — nothing sent");
        return;
      }
      if (verdict === "invalid") {
        this.notifyAuthErrorOnce(name,
          "Sign-in expired — the CLI cannot run its MCP server (agend tools are down) until it is re-authenticated.",
          this.ptyErrorNotificationTarget(name) ?? name);
        return;
      }
      if (stormAtDetection) {
        this.ctx.stormSuppressed?.("mcp_died");
        this.ctx.logger.info({ name, pid: data.pid }, "MCP death notification suppressed — included in tmux storm summary");
        return;
      }
      // The CLI owns the MCP server's stdio pipes, so only restarting the CLI can
      // restore its tools. With mcp_auto_restart (default) the daemon requests an
      // idle-gated restart itself — an immediate one would interrupt whatever the
      // agent is doing. With it off, tell the operator what to run, as before.
      if (data.neverConnected) {
        incident.deathNoticeSent = this.notifyIncident(name, "mcp_died",
          t(data.acp ? "inst.mcp_never_connected_acp" : data.autoRestart ? "inst.mcp_never_connected_auto" : "inst.mcp_never_connected_manual", name));
        return;
      }
      incident.deathNoticeSent = this.notifyIncident(name, "mcp_died",
        `⚠️ \`${name}\` 的 MCP server 已終止 — 這個 instance 目前無法使用 agend 工具（無法 reply / 跨 instance 通訊）。\n`
        + (data.autoRestart
          ? "CLI 本身還在執行；等它閒置後會自動重啟以恢復工具（進行中的工作不會被打斷，session 會保留）。"
          : `CLI 本身還在執行。工具只能由 CLI 自己重新啟動 MCP server，請用 \`restart_instance("${name}")\` 或 \`/restart\` 恢復。`));
    }, this.ctx.logger, `daemon.mcp_died[${name}]`));

    daemon.on("mcp_recovered", safeHandler((data: { name: string; source: string; pid?: number }) => {
      // Retract an earlier "MCP died" report: a live server for this instance
      // is serving (seen at the IPC layer — a connection, mcp_ready, or a tool
      // call — never inferred from the LLM). No restart will follow.
      const incident = this.mcpIncident(name);
      incident.gen++; // fences a death handler still waiting on its auth probe
      this.ctx.eventLog?.insert(name, "mcp_recovered", { source: data.source, pid: data.pid });
      this.ctx.logger.info({ name, source: data.source, pid: data.pid }, "MCP server recovered — earlier death report retracted");
      if (!incident.deathNoticeSent) {
        this.ctx.logger.info({ name }, "No MCP death notice reached the user — nothing to retract");
        return;
      }
      incident.deathNoticeSent = false;
      this.notifyIncident(name, "mcp_recovered",
        t(data.source === "late_connect" ? "inst.mcp_connected_late" : "inst.mcp_recovered", name));
    }, this.ctx.logger, `daemon.mcp_recovered[${name}]`));

    daemon.on("mcp_proxy_reply", safeHandler((data: { name: string; correlationId?: string }) => {
      // The message itself goes out through the daemon's fleet_outbound path;
      // this is the audit trail that it happened (and why the channel saw a ⚠️).
      this.ctx.eventLog?.insert(name, "mcp_proxy_reply", { correlationId: data.correlationId });
      this.ctx.logger.warn({ name, correlationId: data.correlationId },
        "MCP dead at turn end with no reply — daemon relayed the pane text to the channel");
    }, this.ctx.logger, `daemon.mcp_proxy_reply[${name}]`));

    daemon.on("malformed_tool_call", safeHandler((data: { name: string; correlationId?: string; recovered: boolean; recoveryStarted?: boolean }) => {
      this.ctx.eventLog?.insert(name, "malformed_tool_call", {
        correlationId: data.correlationId,
        recovered: data.recovered,
        ...(data.recoveryStarted ? { recoveryStarted: true } : {}),
      });
      // The reply guard owns recovery and log-only detection. Do not duplicate
      // a possible false alarm with the older instance-topic malformed-call notice.
      if (data.recoveryStarted) return;
      const notificationTarget = this.ptyErrorNotificationTarget(name);
      if (notificationTarget) {
        this.notifyIncident(notificationTarget, "malformed_tool_call",
          t(data.recovered ? "inst.malformed_tool_call_recovered" : "inst.malformed_tool_call_unrecoverable", name));
      }
    }, this.ctx.logger, `daemon.malformed_tool_call[${name}]`));

    daemon.on("reply_drop_detected", safeHandler((data: {
      name: string;
      correlationId?: string;
      generation: number;
      reason: string;
      recoveryStarted: boolean;
      message?: string;
    }) => {
      this.ctx.eventLog?.insert(name, "reply_drop_detected", {
        correlationId: data.correlationId,
        generation: data.generation,
        reason: data.reason,
        recoveryStarted: data.recoveryStarted,
        ...(data.message ? { message: data.message } : {}),
      });
      this.ctx.logger.warn(data, "Turn ended without an adapter-confirmed reply");
    }, this.ctx.logger, `daemon.reply_drop_detected[${name}]`));

    daemon.on("reply_drop_recovered", safeHandler((data: {
      name: string;
      correlationId?: string;
      generation: number;
    }) => {
      this.ctx.eventLog?.insert(name, "reply_drop_recovered", {
        correlationId: data.correlationId,
        generation: data.generation,
      });
      this.ctx.logger.info(data, "Reply-drop recovery delivered a reply");
    }, this.ctx.logger, `daemon.reply_drop_recovered[${name}]`));

    daemon.on("reply_drop_unrecovered", safeHandler((data: {
      name: string;
      correlationId?: string;
      generation: number;
      reason: string;
      message?: string;
    }) => {
      this.ctx.eventLog?.insert(name, "reply_drop_unrecovered", {
        correlationId: data.correlationId,
        generation: data.generation,
        reason: data.reason,
        ...(data.message ? { message: data.message } : {}),
      });
      this.ctx.logger.error(data, "Reply-drop recovery ended without a delivered reply");
    }, this.ctx.logger, `daemon.reply_drop_unrecovered[${name}]`));

    daemon.on("mcp_restart_requested", safeHandler((data: { name: string; trigger: string }) => {
      if (this.ctx.stormWindow?.isActive()) {
        this.ctx.eventLog?.insert(name, "mcp_auto_restart_suppressed", { trigger: data.trigger, reason: "tmux_storm" });
        this.ctx.stormSuppressed?.("mcp_auto_restart");
        this.ctx.logger.info({ name, trigger: data.trigger }, "MCP revival restart suppressed — tmux storm recovery will replace MCP");
        return;
      }
      // The daemon object dies with the restart it asks for, so the loop guard
      // lives here: if the previous auto-restart was under the cooldown, the new
      // MCP server evidently died right back (broken install, OOM pressure) and
      // another immediate attempt would just cycle the instance. Keep a bounded
      // reconsideration on the daemon: a one-shot suppression strands this pid
      // forever because later health ticks dedupe the already reported death.
      const last = this.mcpAutoRestartAt.get(name) ?? 0;
      const now = Date.now();
      if (now - last < InstanceLifecycle.MCP_AUTO_RESTART_COOLDOWN_MS) {
        const retryAfterMs = InstanceLifecycle.MCP_AUTO_RESTART_COOLDOWN_MS - (now - last);
        this.ctx.eventLog?.insert(name, "mcp_auto_restart_suppressed", { trigger: data.trigger, retryAfterMs });
        this.ctx.logger.warn({ name, trigger: data.trigger, retryAfterMs },
          "MCP auto-restart deferred — will reconsider after the cooldown with liveness and idle checks");
        daemon.deferMcpRestart?.(retryAfterMs);
        return;
      }
      this.mcpAutoRestartAt.set(name, now);
      this.ctx.eventLog?.insert(name, "mcp_auto_restart", { trigger: data.trigger });
      this.ctx.logger.warn({ name, trigger: data.trigger }, "Auto-restarting instance to revive its MCP server");
      // The restart ends whatever turn the button belonged to; a click on the
      // leftover would target the new CLI. Retire it before tearing down.
      this.ctx.clearCancelButton(name);
      this.notifyIncident(name, "mcp_auto_restart",
        `🔁 \`${name}\` 自動重啟中，以恢復 agend 工具`
        + (data.trigger === "stale_timeout" ? "（等待閒置逾時，強制執行）" : "")
        + "。session 會保留。");
      // Plain restart — NOT freshStart: the session itself is healthy and must
      // survive; the point is only to respawn the CLI so it brings up a new MCP
      // server.
      this.ctx.restartSingleInstance(name).catch(err =>
        this.ctx.logger.error({ err, name }, "MCP auto-restart failed"));
    }, this.ctx.logger, `daemon.mcp_restart_requested[${name}]`));

    daemon.on("dialog_parked", safeHandler((data: { name: string; description: string; holdOnly: boolean; waitedMs?: number; kind?: InteractionKind; episode?: number; backend?: string; unrecognised?: boolean; question?: string | null; advice?: "claude-resume" | "claude-account-owner" | "codex-hooks-review" | "claude-mcp-signin"; screen?: string }) => {
      // A CLI dialog the daemon will NOT answer on its own. No assist buttons
      // here on purpose: the General "Confirm" assist sends Enter, and Enter is
      // exactly the destructive default for Claude's resume prompt. The text
      // differs by case: a hold-only variant means we do not know the cursor
      // position, so the human must LOOK and pick the option explicitly — no
      // fixed key sequence; a known dialog whose auto-dismiss did not take gets
      // the keys we would have pressed.
      const again = data.waitedMs !== undefined;   // #5906: a reminder for one already reported (and already in the Log)
      if (!again) this.ctx.eventLog?.insert(name, "dialog_parked", { description: data.description, holdOnly: data.holdOnly, ...this.screenForLog(name, data.screen) });
      this.ctx.logger.warn({ name, description: data.description, holdOnly: data.holdOnly, ...(again ? { waitedMs: Math.round(data.waitedMs!) } : {}) }, "Instance is parked on a CLI dialog — not auto-answering");
      if (this.ctx.isPlannedRestart()) {
        this.ctx.logger.info({ name, kind: "dialog_parked" }, "Incident notification suppressed — planned restart in progress");
        return;
      }
      const lead = again ? t("inst.dialog_reminder", Math.round(data.waitedMs! / 60_000)) : "";
      const asks = data.question && !data.unrecognised ? t("inst.dialog_asks", noPlaceMarkers(data.question)) : "";
      // kind === "dialog" is the default bucket for dialogs without a specific
      // interactionKind — it says no more than no kind at all, so the
      // code-owned description stays in the notice instead of the generic
      // "waiting for your input". That keeps the kiro outage picker's
      // actionable "model unavailable — choose a replacement" text (#1219).
      // Specific kinds (permission, login, …) keep their category text.
      // (Kept `description` for kind === "dialog" rather than a dedicated
      // kiro interactionKind: a new union member would flow into the category
      // labels, summaries and every exhaustive match for one picker's text.)
      // #1691: a prompt no table knows — what it asks (one sanitised, bounded line from the daemon, never the pane), and
      // that AgEnD will not press anything.
      // S-35: a Windows agent's instance name is windows-<uuid>; people know it by its display name.
      const label = this.ctx.fleetConfig?.instances[name]?.display_name?.trim() || name;
      const place = placeRef({ kind: "instance", name }, label);
      if (data.unrecognised) {
        // #1990: the question is a pane line — it may not name a place of its own.
        const asked = data.question ? t("inst.unrecognised_prompt_question", noPlaceMarkers(data.question)) : "";
        this.notifyParked(name, "dialog_parked", lead + t("inst.unrecognised_prompt", label, asked), lead + t("fleet.unrecognised_prompt", place, asked), again);
        return;
      }
      const category = data.kind && data.kind !== "dialog" ? interactionCategory(data.kind, data.backend) : null;
      const text = category ? t("inst.interaction_parked", label, category) :
        // M-4238: Claude's account dialog — what its choices mean, chosen in the pane.
        data.advice === "claude-account-owner" ? t("inst.dialog_parked_claude_account", label)
        // M-4272: Codex's hooks review — what to do, in the person's own Codex.
        : data.advice === "codex-hooks-review" ? t("inst.dialog_parked_codex_hooks_review", label)
        // M-4720: an MCP server's sign-in modal — what each choice does, answered in the pane (AgEnD never answers it).
        : data.advice === "claude-mcp-signin" ? t("inst.dialog_parked_claude_mcp_signin", label) : data.holdOnly
        // #2872: the Claude session-resume advice only for that prompt (it read as nonsense under a grok or kiro dialog).
        ? t("inst.dialog_parked_hold", label, data.description) + (data.advice === "claude-resume" ? " " + t("inst.dialog_parked_hold_claude_resume") : "")
        : t("inst.dialog_parked_stuck", label, data.description) + (data.advice === "claude-resume" ? " " + t("inst.dialog_parked_stuck_claude_resume") : "");
      // #1990: in General, the instance's name links to its topic.
      this.notifyParked(name, "dialog_parked", lead + text + asks, lead + (category ? t("fleet.interaction_parked", place, category) : t("fleet.dialog_parked", place, data.description)) + asks, again);
    }, this.ctx.logger, `daemon.dialog_parked[${name}]`));

    // M-4238: an answer AgEnD made that a person would want to see: a line on the agent's Log tab.
    daemon.on("dialog_answer_logged", safeHandler((data: { name: string; event: string; detail: Record<string, unknown> }) => {
      this.ctx.eventLog?.insert(name, data.event, data.detail);
    }, this.ctx.logger, `daemon.dialog_answer_logged[${name}]`));
    // M-4505: keep confirmed copies in the Log tab without posting to each agent's chat.
    daemon.on("dialog_answer_confirmed", safeHandler((data: { name: string; event: string; detail: Record<string, unknown> }) => {
      if (data.event !== "claude_account_copied") return;
      this.ctx.eventLog?.insert(name, data.event, data.detail);
    }, this.ctx.logger, `daemon.dialog_answer_confirmed[${name}]`));
    // M-4417 (Prism #5144): answered, but no fresh proof of the copy: the Log tab says so; nothing in the chat.
    daemon.on("dialog_answer_unconfirmed", safeHandler((data: { name: string; event: string; detail?: Record<string, unknown> }) => {
      if (data.event === "claude_account_copied") this.ctx.eventLog?.insert(name, "claude_account_copy_unconfirmed", data.detail ?? {});
    }, this.ctx.logger, `daemon.dialog_answer_unconfirmed[${name}]`));

    // #2897: the held dialog is gone (closed, answered, auto-answered) — its notices go with it.
    // #5906: AgEnD declined a command too long to show in full: the person is told what happened and why, never the command.
    daemon.on("dialog_declined", safeHandler((data: { name: string; reason: string }) => {
      const label = this.ctx.fleetConfig?.instances[name]?.display_name?.trim() || name;
      this.notifyIncident(name, "dialog_declined", t("inst.command_declined", label, data.reason));
    }, this.ctx.logger, `daemon.dialog_declined[${name}]`));
    daemon.on("dialog_unparked", safeHandler(() => this.ctx.resolveParkedNotice?.(name), this.ctx.logger, `daemon.dialog_unparked[${name}]`));

    daemon.on("dialog_answer_ignored", safeHandler((data: { name: string; description: string; attempts: number; holdsDeliveries: boolean }) => {
      // A runtime dialog the daemon DID answer, that did not go away. Same rule as dialog_parked: no assist
      // buttons (a one-tap Enter is exactly what just failed, and may be the wrong choice), and nothing from the
      // pane — only the dialog's static description and the count.
      this.ctx.eventLog?.insert(name, "dialog_answer_ignored", { description: data.description, attempts: data.attempts, holdsDeliveries: data.holdsDeliveries });
      this.ctx.logger.warn({ name, description: data.description, attempts: data.attempts }, "A CLI dialog is not taking the daemon's answer");
      if (this.ctx.isPlannedRestart()) return;
      const text = t(data.holdsDeliveries ? "inst.dialog_answer_ignored_held" : "inst.dialog_answer_ignored", name, data.description, String(data.attempts));
      this.notifyParked(name, "dialog_answer_ignored", text, t("fleet.dialog_answer_ignored", instancePlace(name), data.description, String(data.attempts)));
    }, this.ctx.logger, `daemon.dialog_answer_ignored[${name}]`));

    daemon.on("instance_interaction", () => this.ctx.onAttentionChanged?.(name));
    // #2822: a usage-limit hold began or ended — Needs you lists it while it lasts.
    daemon.on("claude_safeguard_stop", ({ model, announce, released }) => {
      if (released) this.ctx.onSafeguardReleased?.();
      this.ctx.onAttentionChanged?.(name);
      if (announce && this.ctx.instanceNoticeRoute?.(name) !== "fallback") this.ctx.notifyInstanceTopic(name, t("needs.reason.claude_safeguard", model));
    });
    daemon.on("claude_conversation_started", () => this.ctx.sayConversationNotice?.(name));
    // M-5961: the person has read that the /clear was sent. It wasn't: what can't be noted is not typed.
    daemon.on("clear_not_noted", () => this.ctx.notifyInstanceTopic(name, t("clear.failed", name, t("clear.not_noted"))));
    daemon.on("model_observation", () => this.ctx.onAttentionChanged?.(name));
    daemon.on("usage_hold", () => this.ctx.onAttentionChanged?.(name));
    // M-4600 (#5372): a claude.ai connector sign-in held for the person began or ended — Needs you lists it while it lasts.
    daemon.on("connector_signin", () => this.ctx.onAttentionChanged?.(name));
    // M-5386: an idle agent's messages began to be held (or go through again) — Needs you lists it while it lasts.
    daemon.on("deliveries_held", () => this.ctx.onAttentionChanged?.(name));
    // M-4293: Claude's sign-in ended (or works again) — Needs you offers Connect account while it holds.
    daemon.on("signin_lost", () => this.ctx.onAttentionChanged?.(name));
    daemon.on("signin_held", safeHandler((data: { first: boolean; swallowed: boolean; fromInstance?: string; deliveryId?: string; status?: { chatId: string; messageId: string; threadId?: string } }) => {
      this.ctx.onSignInHeld?.(name, data);
    }, this.ctx.logger, `daemon.signin_held[${name}]`));
    daemon.on("mcp_missing", (data: { missing: import("./backend/claude-mcp-carry.js").McpMissing | null }) => {
      try { this.ctx.onMcpMissing?.(name, data?.missing ?? null); } catch (err) { this.ctx.logger.warn({ err, name }, "MCP-missing notice failed"); }
      this.ctx.onAttentionChanged?.(name);
    });

    daemon.on("interactive_prompt", safeHandler(async (data: { name: string; kind: string; prompt: string; screen?: string }) => {
      this.ctx.eventLog?.insert(name, "interactive_prompt", { kind: data.kind, ...this.screenForLog(name, data.screen) });
      this.ctx.logger.warn({ name, kind: data.kind, prompt: data.prompt }, "Instance is waiting for interactive terminal input");
      if (this.ctx.isPlannedRestart()) {
        this.ctx.logger.info({ name }, "Interactive prompt notification suppressed — planned restart in progress");
        return;
      }
      await this.ctx.notifyInteractivePrompt(name, data.kind);
    }, this.ctx.logger, `daemon.interactive_prompt[${name}]`));

    daemon.on("remote_card", safeHandler(async (data: { name: string; card: import("./backend/types.js").RemoteCard }) => {
      this.ctx.eventLog?.insert(name, "remote_card", { kind: data.card.kind });
      await this.ctx.postRemoteCard?.(name, data.card);
    }, this.ctx.logger, `daemon.remote_card[${name}]`));
    daemon.on("remote_card_gone", safeHandler((data: { name: string; identity: string }) => {
      this.ctx.retireRemoteCard?.(name, data.identity);
    }, this.ctx.logger, `daemon.remote_card_gone[${name}]`));

    daemon.on("pty_error", safeHandler(async (data: {
      name: string;
      type: string;
      action: string;
      message: string;
      fleetWide?: boolean;
      verifyQuota?: boolean;
      accountCap?: boolean;
      quotaAdvisory?: true;
      openCodeLimit?: import("./opencode2-quota.js").OpenCodeLimit;
      skipUsageVerify?: boolean;
      /** #2872: the person's whole one-line notice, localised (posted instead of inst.notification); `message` stays for logs and webhooks. */
      notice?: string;
      inProgress?: boolean;
      pattern?: RegExp;
    }) => {
      if ((data.type === "stale_auth" || data.openCodeLimit) && this.daemons.get(name) !== daemon) return;
      this.ctx.eventLog?.insert(name, "pty_error", { type: data.type, action: data.action });
      this.ctx.logger.warn({ name, errorType: data.type, action: data.action }, `PTY error: ${data.message}`);

      if (daemon.usesNativePane?.()) {
        // Native credentials and quotas belong to its runner. Never probe a Linux login or group its peers with it.
        if (this.daemons.get(name) !== daemon) return;
        // M-4093: a low-usage reminder is a record on a native pane too: the webhook, no topic post, no action.
        if (data.quotaAdvisory) {
          this.ctx.webhookEmit("pty_error", name, { type: data.type, action: data.action, message: data.message });
          return;
        }
        this.notifyIncident(name, data.type, data.notice ?? data.message);
        if (data.action === "pause") {
          if (data.type === "auth_error") { daemon.confirmAuthFailure?.(); daemon.requestPauseWhenIdle({ reconfirmAuth: true, reason: "auth" }); }
          else daemon.requestPauseWhenIdle({ reason: data.type === "stale_auth" ? "stale_auth" : data.type === "quota" ? "quota" : "error" });
        }
        return;
      }

      // Antigravity's account-level cap is visible ONLY here: the quota summary
      // API keeps reporting its buckets as barely used while the CLI is blocked
      // (verified live — 0% used and "Individual quota reached" in the same
      // minute). Remember it so /usage can overlay the truth on that row.
      // M-4946: per-pool/plan limits (accountCap === false, e.g. Claude & others
      // on Google AI Ultra while Gemini is still usable) already show 100% in
      // their own bucket and must not overwrite the whole account's Usage row.
      if (data.type === "quota" && data.accountCap !== false && agySlot && sameAgyLogin?.()) {
        reportProviderRateLimit(agySlot, data.message);
      }

      // Codex keeps old errors in pane scrollback. After a restart, the new
      // daemon has no occurrence baseline and can mistake yesterday's
      // `You’ve hit your usage limit` for a current failure, pause, wake, then
      // repeat forever. A live, non-LLM usage query decides whether the account
      // can still work (#1103): a window with room → the text is stale; a full
      // regular window with Luna Reserve room → codex continues on the reserve
      // by itself; otherwise it cannot work and is paused. The pane's composer
      // is deliberately NOT evidence here — codex paints one after a plain hit
      // too. (The daemon already withheld this event for text it knows belongs
      // to a Luna Reserve menu it handled.) Only pause-class quota errors need
      // this gate; low-quota notifications remain immediate. Unknown (no OAuth
      // login, API-key auth, timeout, API failure) pauses: a reserve is a
      // ChatGPT-plan feature, so an account that cannot be asked is almost
      // always a plain one, and a wrongly paused reserve wakes with /wake while
      // a missed pause fails silently forever.
      if (data.type === "quota" && data.action === "pause" && !data.skipUsageVerify && launchedBackend === "codex") {
        const verdict = hostBound ? await this.verifyCodexQuota(launchedProfile) : "unknown";
        this.ctx.logger.info({ name, backend: "codex", decision: verdict === "available" || verdict === "reserve" ? "ignore" : "pause", evidence: `usage-${verdict}` },
          `codex usage-limit decision: decision=${verdict === "available" || verdict === "reserve" ? "ignore" : "pause"} evidence=usage-${verdict}`);
        if (verdict === "available") {
          this.ctx.logger.debug({ name, backend: "codex" },
            "quota pattern ignored — live usage has capacity (stale pane history)");
          return;
        }
        if (verdict === "reserve") {
          this.ctx.logger.debug({ name, backend: "codex" },
            "quota pattern ignored — the regular limit is full but Luna Reserve has room, codex continues on it");
          return;
        }
        if (verdict === "unknown") {
          this.ctx.logger.warn({ name, backend: "codex" },
            "Codex quota verification failed or timed out — pausing conservatively");
        }
      }

      // Claude's credit-balance and hard usage-pause messages can remain in pane
      // scrollback. Only a fresh usage API row can prove them stale; provider
      // fallback to a local statusline, timeout, or missing credentials remains
      // fail-closed. `verifyQuota` lets a notify-only pattern request the same
      // second opinion without entering the destructive pause action below.
      if (data.type === "quota" && launchedBackend === "claude-code"
        && (data.action === "pause" || data.verifyQuota)) {
        const verdict = hostBound ? await this.verifyClaudeQuota(launchedProfile) : "unknown";
        if (verdict === "available") {
          this.ctx.logger.debug({ name, backend: "claude-code" },
            "quota pattern ignored — live usage has capacity (stale pane history)");
          // Not told: the daemon's one-notice-per-pause mark must not hold back the next repeat (the usage API can lag
          // the CLI right as the limit hits; the next "reached again" is verified again).
          if (data.verifyQuota) daemon.clearUsagePauseNotice?.();
          return;
        }
        if (verdict === "unknown") {
          this.ctx.logger.warn({ name, backend: "claude-code" },
            "Claude quota verification failed, degraded, or timed out — pausing conservatively");
        }
      }

      // Pattern-matched auth errors get a second opinion from the real CLI
      // before any pause/alert: an agent quoting "401 Unauthorized" in prose
      // must not pause the fleet. A working credential ends the incident here.
      let authVerdict: "valid" | "invalid" | "unknown" | undefined;
      if (data.type === "auth_error") {
        const verdict = authVerdict = await this.verifyAuthError(name);
        // #5737 (Prism r2): General's answer belongs to the daemon that raised the error. Fenced before anything acts on it:
        // a late "valid" for a replaced daemon must not clear its successor's pending match or login state.
        if (isGeneralInstance(this.ctx.fleetConfig, name) && this.daemons.get(name) !== daemon) {
          this.ctx.logger.info({ name }, "auth check answered for a General daemon that has since been replaced — dropped");
          return;
        }
        if (verdict === "valid") {
          this.ctx.logger.debug({ name, backend: this.backendOf(name) },
            "auth-error pattern ignored — token-free auth check passed (likely conversation text)");
          // #2795: a pattern match armed nothing, so this only drops it. A login-screen report did arm the auth
          // suspicion, and leaving that set would suppress hang notifications and MCP auto-restart.
          this.daemons.get(name)?.clearSuspectedAuthFailure();
          return;
        }
        // #2795: not vouched for — only now is a pattern match an auth failure on the daemon.
        this.daemons.get(name)?.confirmAuthFailure?.();
      }

      // #2648: a kiro model error — the resumed conversation's saved model retired, or the instance's own model
      // unavailable. Restart once on kiro's default (no model of its own), else say it once; never on every start.
      const kiroVerdict = data.type === "model_error" && this.backendOf(name) === "kiro-cli" ? daemon.kiroModelError?.() ?? null : null;
      if (kiroVerdict?.kind === "restart") {
        this.ctx.logger.warn({ name, model: kiroVerdict.model }, "kiro model unavailable on a resumed conversation — restarting once on kiro's default model");
        this.ctx.clearCancelButton(name);
        this.ctx.restartSingleInstance(name).catch(err => this.ctx.logger.error({ err, name }, "kiro model-switch restart failed"));
        return;
      }
      if (kiroVerdict?.kind === "quiet") {
        this.ctx.logger.info({ name }, "kiro model unavailable — already said for this conversation and model");
        return;
      }

      const emoji = data.type === "rate_limit" || data.type === "timeout" ? "⏳" : data.type === "auth_error" ? "🔑" : "⚠️";
      const incidentMessage = kiroVerdict?.kind === "notify"
        ? (kiroVerdict.configured ? t("kiro.model_unavailable_configured", name, kiroVerdict.configured) : t("kiro.model_unavailable_once", name))
        : data.type === "model_error" && this.backendOf(name) === "claude-code"
        ? (() => {
          const liveModel = readStatuslineModel(this.ctx.dataDir, name);
          return liveModel
            ? t("inst.claude_model_fallback", liveModel)
            : t("inst.claude_model_unavailable");
        })()
        : data.message;
      const notificationTarget = this.ptyErrorNotificationTarget(name);
      // Auth failures are a property of the BACKEND's shared credentials, not of
      // one instance: every instance on that CLI fails at once, and one re-login
      // fixes them all. Notify once per backend (listing who's affected) instead
      // of N near-identical alerts, and suppress repeats fleet-wide.
      if (data.type === "network" && data.fleetWide) {
        this.noteBackendOutage(name, data.message, notificationTarget);
      } else if (data.type === "auth_error") {
        // #5737: a held General was told once for this episode; the hold, not a new 🔑, covers what follows.
        if (this.generalHeldNow(name, daemon)) this.ctx.logger.info({ name }, "auth error on a General that already waits for its sign-in");
        else if (notificationTarget) this.notifyAuthErrorOnce(name, data.message, notificationTarget);
      } else if (notificationTarget && !data.quotaAdvisory && data.action !== "backoff_restart" && data.action !== "nudge_continue") {
        // backoff_restart / nudge_continue notifications are handled in the action branch below
        // with per-attempt context (attempt N/max, delay).
        // #2872: a notice the user asked to be one line (grok's weekly limit) is posted as it is: no "(action: …)", and no
        // name in the instance's own topic; elsewhere (a ClassicBot's go to General) the name follows its emoji.
        this.notifyIncident(notificationTarget, "pty_error", data.notice
          ? plainNoticeLine(data.notice, notificationTarget === name ? null : name)
          : t("inst.notification", emoji, name, incidentMessage, data.action));
      }
      this.ctx.webhookEmit("pty_error", name, { type: data.type, action: data.action, message: data.message });
      // M-4093: a low-usage reminder interrupted nothing: the turn and its Cancel button go on, and no action follows.
      // The account's usage evaluator, not this event, tells the person.
      if (data.quotaAdvisory) return;

      // The CLI interrupted itself on this error, so any pending Cancel button is
      // now useless — retire it. We only reach here when the error wasn't
      // cooldown-suppressed (the daemon skips the emit during cooldown), so this
      // won't fire on repeat errors within the 5-min window. No-op if no button.
      // Not for a notice about work that is still running (a Claude API retry):
      // that turn can still be cancelled, and its button must outlive the notice.
      if (!data.inProgress) this.ctx.clearCancelButton(name);

      if (data.action === "failover") {
        this.ctx.checkModelFailover(name, 100); // Force failover trigger
      } else if (data.action === "restart") {
        // A broken *resumed* session (e.g. agy pinned to a dead model) can't
        // self-recover; a plain restart would --continue back into it. freshStart
        // makes the respawn skip resume so the CLI starts a clean session on its
        // default (valid) model.
        this.ctx.restartSingleInstance(name, { freshStart: true }).catch(err =>
          this.ctx.logger.error({ err, name }, "pty_error restart failed"));
      } else if (data.action === "nudge_continue") {
        this.scheduleContinueNudge(name, daemon, data.pattern, data.type === "rate_limit");
      } else if (data.action === "backoff_restart") {
        // Transient model capacity error (#905). The CLI already returned to its
        // prompt (skipRecoveryWait: true in the error pattern), so no additional
        // CLI-level recovery is needed. Wait, then restart to retry the session.
        //
        // Crash-loop isolation: restartSingleInstance (stop + start) creates a
        // FRESH daemon with reset crashTimestamps/crashCount. The backoff counter
        // lives here on the lifecycle, completely separate from the daemon's
        // per-instance crash tracking.
        //
        // Quota/usage-limit isolation: this branch only fires for
        // type:"model_error" action:"backoff_restart". The quota pause path
        // (type:"quota" action:"pause") is a different branch below, unaffected.
        const now = Date.now();

        // Preserve the old daemon's count baseline so its capacity row in
        // resumed scrollback is not counted as a fresh attempt (#949). The
        // replacement still sees later appended rows as new occurrences.
        if (this.backendOf(name) === "codex" && data.type === "model_error" && data.pattern instanceof RegExp) {
          const count = daemon.getErrorPatternOccurrenceCount?.(data.type, data.pattern) ?? 0;
          if (Number.isSafeInteger(count) && count > 0) {
            this.capacityBackoffBaselines.set(name, { pattern: data.pattern, count });
          }
        }

        // B2: if a backoff timer is already pending for this instance, skip.
        // Each daemon restart clears the old daemon's error cooldown, so the
        // fresh daemon could detect the same stale capacity line in scrollback
        // without a real new turn. A pending timer means we're already committed
        // to retrying — don't schedule a second one or advance the counter early.
        if (this.capacityBackoffTimers.has(name)) {
          this.ctx.logger.debug({ name }, "Capacity backoff already pending — skipping duplicate");
          return;
        }

        const prev = this.capacityBackoffAttempts.get(name);
        const windowOk = prev && now - prev.lastAt < InstanceLifecycle.CAPACITY_BACKOFF_WINDOW_MS;
        const attempts = windowOk ? prev!.count : 0;

        if (attempts >= InstanceLifecycle.CAPACITY_BACKOFF_MAX) {
          // Exhausted retries — fall back to pause and notify.
          this.ctx.logger.warn({ name, attempts }, "Model still at capacity after max retries — pausing");
          const notificationTarget = this.ptyErrorNotificationTarget(name);
          if (notificationTarget) this.notifyIncident(notificationTarget, "pty_error", t("inst.codex_capacity_backoff_exhausted", name, String(attempts)));
          void this.pause(name, "error")
            .catch(err => this.ctx.logger.warn({ err, name }, "capacity-exhausted pause failed"))
            .finally(() => { if (!this.isPaused(name)) this.daemons.get(name)?.requestPauseWhenIdle({ reason: "error" }); });
        } else {
          const delays = InstanceLifecycle.CAPACITY_BACKOFF_DELAYS_MS;
          const delayMs = delays[Math.min(attempts, delays.length - 1)];
          this.capacityBackoffAttempts.set(name, { count: attempts + 1, lastAt: now });
          this.ctx.logger.info({ name, attempt: attempts + 1, delayMs }, "Model at capacity — backing off before restart");
          const notificationTarget = this.ptyErrorNotificationTarget(name);
          if (notificationTarget) this.notifyIncident(notificationTarget, "pty_error", t("inst.codex_capacity_backoff_retry", name, String(attempts + 1), String(InstanceLifecycle.CAPACITY_BACKOFF_MAX), String(Math.round(delayMs / 1000))));
          // B1: store the timer so it can be cancelled if the user stops/pauses
          // the instance or the fleet shuts down before the backoff fires.
          const timer = setTimeout(() => {
            this.capacityBackoffTimers.delete(name);
            // Re-check instance state before restarting: user may have stopped,
            // paused, or removed the instance during the backoff window.
            if (!this.daemons.has(name) || this.isPaused(name) || this.ctx.isPlannedRestart()) {
              this.ctx.logger.debug({ name }, "Capacity backoff fired but instance is gone/paused — skipping restart");
              this.capacityBackoffBaselines.delete(name);
              return;
            }
            this.capacityBackoffRestarting.add(name);
            this.ctx.restartSingleInstance(name)
              .catch(err => {
                this.capacityBackoffBaselines.delete(name);
                this.ctx.logger.warn({ err, name }, "capacity backoff restart failed");
              })
              .finally(() => {
                this.capacityBackoffRestarting.delete(name);
                if (!this.daemons.has(name)) this.capacityBackoffBaselines.delete(name);
              });
          }, delayMs);
          timer.unref?.();
          this.capacityBackoffTimers.set(name, timer);
        }
      } else if (data.action === "pause") {
        // Previously unhandled, so an expired session kept receiving messages and
        // re-sending its whole context into a CLI that could only fail — wasted
        // credit and lost work. pause() alone no-ops while the pane is busy (the
        // usual state when auth fails), so mark it to pause as soon as it idles.
        // Queued messages survive: delivery wakes a paused instance.
        if (data.type === "auth_error" && authVerdict === "unknown") {
          // Nothing vouched for an auth hit the CLI could not be asked about
          // (#1044): pause only if it is still on screen when the turn ends.
          // Never the direct pause here — on an already-idle pane it would
          // /quit before anything looked, and the check would never run. The
          // daemon evaluates at once, so an idle pane is decided now.
          daemon.requestPauseWhenIdle({ reconfirmAuth: true });
        } else if (data.type === "auth_error" && isGeneralInstance(this.ctx.fleetConfig, name) && this.holdGeneralForSignIn(name, daemon)) {
          // #5737: pause() refuses General, so the auth pause never landed and a ready prompt "recovered" it on every
          // message. It holds instead (M-4293): deliveries wait, their senders are told once, and a token-free check
          // that passes ends it with a restart (the CLI keeps the old login in memory).
        } else {
          // The marker must say auth (2b never auto-wakes a login failure); any
          // other pause-action error is an error pause, not an operator one.
          const reason: PauseReason = launchedBackend === "opencode2" && isOpenCodeLimit(data.openCodeLimit) ? data.openCodeLimit
            : data.type === "stale_auth" ? "stale_auth" : data.type === "auth_error" ? "auth" : data.type === "quota" ? "quota" : "error";
          void this.pause(name, reason)
            .catch(err => this.ctx.logger.warn({ err, name }, "auth-error pause failed"))
            .finally(() => { if (!this.isPaused(name)) daemon.requestPauseWhenIdle({ reason }); });
        }
      }
    }, this.ctx.logger, `daemon.pty_error[${name}]`));
  }

  /** How long after a capacity error the agent is told to keep going. */
  private static readonly CAPACITY_NUDGE_DELAY_MS = 60_000;

  /**
   * A transient capacity error whose context is intact (#905): tell the user, and have the daemon tell the agent to keep
   * going after a minute — at most CAPACITY_BACKOFF_MAX times per 30 minutes, then pause like the old ladder did.
   * The daemon owns the nudge itself (its fences, its pane lock); this owns only whether one is allowed.
   */
  private scheduleContinueNudge(name: string, daemon: IncidentEventSource, pattern: unknown, rateLimit = false): void {
    // A retired daemon must never pause its replacement after exhausting an
    // old budget. Arming itself also checks the captured spawn and pane.
    if (rateLimit && this.daemons.get(name) !== daemon) return;
    const budget = rateLimit ? this.rateLimitNudgeAttempts : this.capacityBackoffAttempts;
    const now = Date.now();
    const prev = budget.get(name);
    // A wall clock that stepped back must not make an old window look current forever.
    const elapsed = prev ? now - prev.lastAt : -1;
    const attempts = prev && elapsed >= 0 && elapsed < InstanceLifecycle.CAPACITY_BACKOFF_WINDOW_MS ? prev.count : 0;
    const notificationTarget = this.ptyErrorNotificationTarget(name);
    const delayMs = rateLimit
      ? InstanceLifecycle.RATE_LIMIT_NUDGE_DELAYS_MS[Math.min(attempts, InstanceLifecycle.CAPACITY_BACKOFF_MAX - 1)]
      : InstanceLifecycle.CAPACITY_NUDGE_DELAY_MS;
    // Validate the fresh/live episode BEFORE a budget-exhaustion pause too.
    // Arming only records a due time; on the fourth incident it is cancelled
    // synchronously below, before any monitor tick can send a fourth nudge.
    if (rateLimit) {
      if (!(pattern instanceof RegExp) || !daemon.armCapacityNudge?.(pattern, delayMs)) {
        if (notificationTarget) this.notifyIncident(notificationTarget, "pty_error", t("inst.codex_rate_retry_stopped"));
        return;
      }
      // Preserve next-spawn failover bookkeeping only for a vouched fresh
      // failure. It does not itself recover this already-failed turn.
      this.ctx.checkModelFailover(name, 100);
    }
    if (attempts >= InstanceLifecycle.CAPACITY_BACKOFF_MAX) {
      if (rateLimit) {
        void this.pauseAfterRateLimitNudges(name, daemon, attempts)
          .catch(err => this.ctx.logger.warn({ err, name }, "rate-limit-exhausted pause failed"));
        return;
      }
      this.ctx.logger.warn({ name, attempts }, "Model still at capacity after max nudges — pausing");
      daemon.cancelCapacityNudge?.("retries exhausted");
      if (notificationTarget) this.notifyIncident(notificationTarget, "pty_error", t(rateLimit ? "inst.codex_rate_retry_exhausted" : "inst.codex_capacity_backoff_exhausted", name, String(attempts)));
      void this.pause(name, "error")
        .catch(err => this.ctx.logger.warn({ err, name }, "capacity-exhausted pause failed"))
        .finally(() => {
          if (!this.isPaused(name) && (!rateLimit || this.daemons.get(name) === daemon)) {
            (rateLimit ? daemon : this.daemons.get(name))?.requestPauseWhenIdle({ reason: "error" });
          }
        });
      return;
    }
    if (!rateLimit && (!(pattern instanceof RegExp) || !daemon.armCapacityNudge?.(pattern, delayMs))) {
      // Nothing to arm (the screen already moved on): the user still hears about the capacity error, no attempt is used.
      if (notificationTarget) this.notifyIncident(notificationTarget, "pty_error", t(rateLimit ? "inst.codex_rate_retry_stopped" : "inst.codex_model_capacity"));
      return;
    }
    budget.set(name, { count: attempts + 1, lastAt: now });
    this.ctx.logger.info({ name, attempt: attempts + 1 }, "Model at capacity — will tell it to keep going");
    if (notificationTarget) {
      const promised = this.notifyIncident(notificationTarget, "pty_error", t(rateLimit ? "inst.codex_rate_retry_scheduled" : "inst.codex_capacity_nudge_scheduled", name,
        String(attempts + 1), String(InstanceLifecycle.CAPACITY_BACKOFF_MAX), String(Math.round(delayMs / 1000))));
      if (promised) daemon.markCapacityNudgePromised?.(notificationTarget);
    }
  }

  /** An exhausted error must not pause a draft, new delivery or replacement launch. */
  private async pauseAfterRateLimitNudges(name: string, daemon: IncidentEventSource, attempts: number): Promise<void> {
    const admission = await daemon.prepareCapacityNudgePause?.();
    if (!admission || this.daemons.get(name) !== daemon || !admission.current()) return;
    this.ctx.logger.warn({ name, attempts }, "HTTP 429 recovery exhausted — pausing the unchanged failed turn");
    const target = this.ptyErrorNotificationTarget(name);
    if (target) this.notifyIncident(target, "pty_error", t("inst.codex_rate_retry_exhausted", name, String(attempts)));
    try {
      await this.pause(name, "error", admission);
    } finally {
      // pause advances its own monitor fence, so use the captured launch and
      // episode identity plus a fresh pane read, rather than that fence alone.
      if (this.daemons.get(name) === daemon && !this.isPaused(name) && await admission.revalidate()
        && this.daemons.get(name) === daemon && !this.isPaused(name) && admission.current()) {
        daemon.requestPauseWhenIdle({ reason: "error" });
      }
    }
  }

  epochOf(name: string): number {
    return this.lifecycleEpochs.get(name) ?? 0;
  }

  /** Invalidate every start/wake already running for `name` (they will not publish). */
  invalidate(name: string, nativeOwner?:symbol): void {
    this.ctx.invalidateNativeMcp?.(name);
    this.ctx.agentCredentials?.invalidate(name);
    const native=this.nativeExitOwners.get(name);if(native&&native.token!==nativeOwner)this.cancelNativeRecovery(name);
    this.lifecycleEpochs.set(name, this.epochOf(name) + 1);
  }

  /** Whether `transition` is `name`'s transition and is the one running now. */
  holds(name: string, transition: TransitionHandle | undefined): transition is TransitionHandle {
    return transition !== undefined && transition.name === name && this.activeTransition.get(name) === transition.token;
  }

  /** Run `fn` as `name`'s next transition, or inline when `parent` is the transition running now. */
  async runTransition<T>(name: string, fn: (transition: TransitionHandle) => Promise<T>, parent?: TransitionHandle): Promise<T> {
    if (this.holds(name, parent)) return fn(parent);
    const previous = this.transitionTails.get(name) ?? Promise.resolve();
    const handle: TransitionHandle = { name, token: Symbol(name) };
    const run = previous.then(() => {
      this.activeTransition.set(name, handle.token);
      return fn(handle);
    }).finally(() => {
      if (this.activeTransition.get(name) === handle.token) this.activeTransition.delete(name);
    });
    const tail = run.then(() => {}, () => {});
    this.transitionTails.set(name, tail);
    try {
      return await run;
    } finally {
      if (this.transitionTails.get(name) === tail) this.transitionTails.delete(name);
    }
  }

  /** The next start of `name` is a wake/restart/explicit start: begin its idle window now. */
  markActivitySeedNow(name: string): void {
    this.activitySeedNow.add(name);
  }

  /** Drop a seed request that no start consumed (the start returned early or failed before it). */
  clearActivitySeedNow(name: string): void {
    this.activitySeedNow.delete(name);
  }

  /** Record that `name` was just woken or (re)started, opening its pre-claim lease window. */
  noteWokeForWork(name: string, now = Date.now()): void {
    this.wokeAt.set(name, now);
  }

  /**
   * Phase 2a work lease (design §1.6). Held while a durable submission to the
   * target is in flight (unbounded: no timer releases a writer), or for
   * PRECLAIM_LEASE_MS after a wake/start while queued work is still waiting to
   * be claimed. It holds only the idle-timeout pause and warm-cap eviction —
   * never an auth-deferred or operator pause.
   */
  hasWorkLease(name: string, now = Date.now()): boolean {
    const outbox = this.ctx.deliveryOutbox;
    if (!outbox) return false;
    if (outbox.countForTarget(name, ["delivering", "submission_started"]) > 0) return true;
    const woke = this.wokeAt.get(name);
    if (woke === undefined || now - woke >= PRECLAIM_LEASE_MS) return false;
    return outbox.countForTarget(name, ["queued", "retry_wait"]) > 0;
  }

  async start(
    name: string,
    config: InstanceConfig,
    topicMode: boolean,
    runtimeIdentity?: FleetInstructionsParams["runtimeIdentity"],
    transition?: TransitionHandle,
    execution?: SettingsExecution,
    published?: (daemon: InstanceRunner) => void,
    requestContextStart?: RequestContextStartPreparation,
  ): Promise<void> {
    return this.runTransition(name, () => this.startInTransition(name, config, topicMode, runtimeIdentity, execution, published, requestContextStart), transition);
  }

  /**
   * An `acp` instance's adapter: the CLI's ACP profile, this instance's own MCP server and instructions (read at each
   * start, so a respawn sees the current decisions), and the runner that hosts it. No backend binary, no tmux.
   */
  private buildAcpAdapter(p: {
    name: string; config: InstanceConfig; instanceDir: string; topicMode: boolean; backendName: string;
    runtimeIdentity?: FleetInstructionsParams["runtimeIdentity"]; resolvedBinary: string | null;
    capActiveDecisions: <T extends { scope?: string }>(rows: readonly T[]) => T[];
    selectRelevantDecisions: <T extends { scope?: string; project_root?: string; team?: string | null; title: string }>(rows: T[], workDir: string, general: boolean, teams: string[]) => T[];
  }): AcpAdapter {
    const profile = acpProfileFor(p.backendName);
    if (!profile) throw new Error(`cli_adapter acp has no profile for backend "${p.backendName}"`);
    if (!p.resolvedBinary) {
      throw new Error(`cli_adapter: acp needs the ${profile.binary} binary, and it was not found in PATH. Install ${profile.label}, or set cli_adapter to tmux for this instance.`);
    }
    // Only the CLI's own sign-in runs over ACP in this release: a named account (`backend_options.<cli>.credential_profile`) is refused, never run
    // under the default sign-in instead (config validation refuses it first; this is the backstop).
    if (p.config.backend_options?.[p.backendName]?.credential_profile !== undefined) {
      throw new Error(`cli_adapter: acp runs ${profile.label} on its own sign-in only; backend_options.${p.backendName}.credential_profile is not supported over ACP yet. Remove it, or set cli_adapter to tmux for this instance.`);
    }
    const identity = p.runtimeIdentity ?? { kind: "fleet-topic" as const, backend: p.backendName, model: p.config.model ?? "default" };
    let runner!: AcpRunner;
    return new AcpAdapter({
      profile,
      command: p.resolvedBinary,
      cwd: p.config.working_directory,
      instanceDir: p.instanceDir,
      model: p.config.model,
      effort: (p.config as InstanceConfig & { effort?: string }).effort,
      skipPermissions: p.config.skipPermissions !== false,
      cpuPriority: p.config.cpu_priority,
      ...(this.ctx.signInHint ? { signInHint: (label: string) => this.ctx.signInHint!(p.backendName, label) } : {}),
      mcpServers: [],
      logger: this.ctx.logger,
      // AGEND_ACP_TRACE=1 writes every frame to acp-trace.jsonl in the instance directory (owner-only). A debugging aid.
      ...(process.env.AGEND_ACP_TRACE === "1" ? { trace: acpTraceSink(p.instanceDir) } : {}),
      resolveLaunch: () => {
        const inputs = runner.launchInputs();
        const decisions = inputs.decisions
          ? p.capActiveDecisions(p.selectRelevantDecisions([...inputs.decisions] as { title: string; content: string; scope?: string }[], p.config.working_directory, p.config.general_topic === true, inputs.teams))
          : undefined;
        decisions?.sort((a, b) => a.title.localeCompare(b.title));
        return buildAcpLaunch({
          name: p.name, config: inputs.config, instanceDir: p.instanceDir, runtimeIdentity: identity,
          decisions: decisions?.map(d => ({ title: d.title, content: d.content })), statusEmojis: inputs.statusEmojis,
        });
      },
      makeRunner: adapter => {
        runner = new AcpRunner(adapter, { name: p.name, config: p.config, instanceDir: p.instanceDir, topicMode: p.topicMode, backend: p.backendName, logger: this.ctx.logger });
        return runner;
      },
    });
  }

  private async startInTransition(
    name: string,
    config: InstanceConfig,
    topicMode: boolean,
    runtimeIdentity?: FleetInstructionsParams["runtimeIdentity"],
    execution?: SettingsExecution,
    published?: (daemon: InstanceRunner) => void,
    requestContextStart?: RequestContextStartPreparation,
  ): Promise<void> {
    const reference = config.conversion_reference && { ...config.conversion_reference };
    const referenceCurrent = () => {
      const fleet = this.ctx.fleetConfig, live = fleet?.instances[name];
      return !!reference && !!fleet && !!live && live.agent_nonce === reference.nonce
        && launchReference(live) === reference.path && launchReference(config) === reference.path
        && live.conversion_reference?.dev === reference.dev && live.conversion_reference?.ino === reference.ino
        && !!fleetConversionFolder(reference.path, fleet, [getAgendHome(), this.ctx.dataDir], undefined, reference.nonce);
    };
    if ((reference || this.ctx.fleetConfig?.instances[name]?.conversion_reference) && !referenceCurrent()) throw Error("conversionFolder");
    if ((config.workspace_read_only !== undefined && config.workspace_read_only !== false) || this.ctx.fleetConfig?.instances[name]?.workspace_read_only) {
      if (config.workspace_read_only !== true || process.platform !== "linux" || process.arch !== "x64"
        || config.runtime || config.cli_adapter && config.cli_adapter !== "tmux"
        || (config.backend ?? "claude-code") !== "claude-code" || config.agent_mode === "cli"
        || config.skipPermissions !== false || config.only_agend_connectors !== true
        || config.mcp_servers?.length || config.mcp_servers_in_hub_answers || config.pre_task_command) {
        this.readOnlyHolds.set(name, Date.now());
        throw Error("read_only_unavailable");
      }
    } else this.readOnlyHolds.delete(name);
    if (config.runtime === "linux" || this.ctx.fleetConfig?.instances[name]?.runtime === "linux") throw Error("Invalid paired Linux assignment");
    const epoch = this.epochOf(name);
    // M-3302 (Fable F1 on #4149): only THIS start's own binary check is evidence. An earlier start's record must never turn a
    // failure before this start's check (General binding, mkdir, instance dir, imports) into "binary missing".
    this.missingBinaries.delete(name);
    const check = (): void => { execution?.assert(); if (this.epochOf(name) !== epoch || requestContextStart && !requestContextStart.current()) throw new SupersededStartError(name); };
    // AGEND-251 (#3771 review round 2, P2-6): what this start LAUNCHES as, read from the configuration it was handed (inherited defaults included) BEFORE the first await. Reconciliation, the spawn and the
    // readiness wait all yield, and a Settings save in that window changes the fleet configuration the incident handlers would read later; the cap of a running agent belongs to the launch, not to the save.
    const launchBinding = this.launchBindingOf(config);
    check();
    this.ctx.assertGeneralBindingStart?.(name, config);
    assertNoSessionOomStop(this.ctx.getInstanceDir(name));
    const seedNow = this.activitySeedNow.delete(name);
    if (this.daemons.has(name)) {
      this.ctx.logger.info({ name }, "Instance already running, skipping");
      return;
    }

    const native = isNativePaneInstance(config) ? await this.ctx.nativePaneFor?.(name, config, check) : undefined;
    let nativePublished=false;
    let credentialHold: CredentialHold | null = null, credentialPublished = false;
    let launched: Daemon | null = null;
    try {
    check();
    if (isNativePaneInstance(config) && !native) throw Error("Native pane ownership is unavailable; no local CLI was started");
    if (native) config = { ...config, agent_mode: "mcp" };

    if (!native && !existsSync(config.working_directory)) {
      this.ctx.logger.info({ name, working_directory: config.working_directory }, "Working directory does not exist — creating it");
      mkdirSync(config.working_directory, { recursive: true });
    }

    if (config.workspace_read_only && !readOnlyWorkspaceExcludesHome(config.working_directory, this.ctx.dataDir)) {
      this.readOnlyHolds.set(name, Date.now());
      throw Error("read_only_unavailable");
    }

    const instanceDir = this.ctx.getInstanceDir(name);
    ensureInstanceDir(instanceDir);

    // Daemon.start consumes the recovery marker after reading it. A start
    // that fails before reaching the daemon must leave that intent intact.

    const { Daemon, capActiveDecisions, selectRelevantDecisions } = await import("./daemon.js");
    const { createBackend } = await import("./backend/factory.js");
    check();

    // The backend the incident handlers were bound to at launch (launchBinding), not a second read of the live defaults after the awaits above.
    const backendName = launchBinding.backend;

    // A removed backend (#1280): this instance refuses to start, says why and what to use instead, and the rest of
    // the fleet is unaffected. Never a fallback to another backend.
    if (isRemovedBackend(backendName)) {
      const message = removedBackendMessage(backendName, name);
      this.ctx.logger.error({ name, backend: backendName }, `Not starting: ${message}`);
      this.ctx.notifyInstanceTopic(name, t("inst.backend_removed", name, backendName, REMOVED_BACKENDS[backendName]!.replacement));
      return;
    }

    // Verify backend binary is in PATH before spawning. Off-loop resolve pins a
    // hint so createBackend's resolveBinary does not run synchronous `which`
    // (#1490 row 67). Missing still only logs; start continues. M-3302 (#4146): a definite "not installed" (null) is also
    // remembered for this instance, so a start that then fails is told apart as BackendBinaryMissingError (missingBinaryAt).
    const installation = BACKEND_INSTALLATION_INFO[backendName];
    let resolvedBinary: string | null = null;
    // alpha: a native Windows pane's CLI is on that PC — nothing to look for on this one.
    if (!native && installation) {
      const { resolveBackendBinary } = await import("./backend-availability.js");
      const path = await resolveBackendBinary(backendName);
      resolvedBinary = path ?? null;
      noteResolvedBinary(installation.binary, path ?? installation.binary);
      check();
      if (!path) {
        this.ctx.logger.error(
          { binary: installation.binary, backend: backendName, instance: name },
          `Backend binary "${installation.binary}" not found in PATH`,
        );
      }
      if (path === null) this.missingBinaries.set(name, { backend: backendName, binary: installation.binary });
      else this.missingBinaries.delete(name);
    }

    // claude-code refuses --dangerously-skip-permissions as root — fail fast
    // Unless IS_SANDBOX=1 is set (recognized sandbox environment)
    if (!native && process.getuid?.() === 0 && backendName === "claude-code" && !process.env.IS_SANDBOX) {
      const msg = `⚠️ claude-code cannot run with --dangerously-skip-permissions as root. Set IS_SANDBOX=1 or use a non-root user.`;
      this.ctx.logger.error({ name, backend: backendName }, msg);
      this.ctx.notifyInstanceTopic(name, t("inst.root_skip_perms"));
      return;
    }

    // #3292 review P1: never started on a sign-in Keep sign-in alive is renewing; held against renewal from here on.
    // #3313 review r2: the hold names what this config names NOW (nothing awaits between the last check here and the Daemon's clone).
    // S-1599: the handover is made under that hold, before the adapter reads the saved session (a move to another CLI sets it
    // aside). It takes a moment, so the account is checked after it: the hold, the handover and the launch are of one account.
    let switched: Awaited<ReturnType<NonNullable<LifecycleContext["prepareSwitchHandover"]>>> | undefined;
    for (;;) {
      if (!native) {
        credentialHold = await this.ctx.admitCredentialUse?.(name, config, backendName, check) ?? null;
        check();
      }
      if (!credentialHold || credentialHold.current(config)) {
        switched = await this.ctx.prepareSwitchHandover?.(name, config, backendName);
        check();
        if ((!credentialHold || credentialHold.current(config)) && switched?.current(config) !== false) break;
      }
      credentialHold?.release(); credentialHold = null;          // a save changed its account while it waited: ask again
    }
    // A native Windows pane is always the tmux runner's feature set: it never takes another adapter, whatever the config says.
    const adapter = selectAdapter(backendName, adapterConfigOf(config, !!native), {
      tmux: () => {
        const backend = native?.backend ?? createBackend(backendName, instanceDir);
        const runner = new Daemon(
          name,
          config,
          instanceDir,
          topicMode,
          backend,
          this.ctx.controlClient ?? undefined,
          this.ctx.logger,
          runtimeIdentity ?? {
            kind: "fleet-topic",
            backend: backendName,
            model: config.model ?? "default",
          },
          this.ctx.spawnGate,
          this.ctx.stormWindow,
          this.ctx.backendOutage,
        );
        if (reference) runner.referenceCurrent = referenceCurrent;
        if (config.workspace_read_only) runner.on("read_only_hold", (held: boolean) => {
          if (held) this.readOnlyHolds.set(name, Date.now());
          else this.readOnlyHolds.delete(name);
        });
        return { runner, backend };
      },
      acp: () => this.buildAcpAdapter({ name, config, instanceDir, topicMode, backendName, runtimeIdentity, resolvedBinary, capActiveDecisions, selectRelevantDecisions }),
    });
    // The tmux Daemon or an AcpRunner: both have the whole start-up surface used below (see `LaunchSurface`).
    const daemon = adapter.runner as Daemon;
    launched = daemon;
    if (credentialHold?.reserveProcess) daemon.reserveCodexProcess = credentialHold.reserveProcess;
    if (this.ctx.configureRequestContextBeforeStart) {
      this.ctx.configureRequestContextBeforeStart(name, daemon, config, requestContextStart);
      check();
    }
    if (requestContextStart) { check(); daemon.bindRequestContextPolicy(requestContextStart.policy); }
    if (switched?.handover) daemon.setSwitchHandover?.(switched.handover);
    this.ctx.configureClassicRestriction?.(name, daemon);
    if (native) { daemon.setNativePaneLifecycle(native); native.bindDaemon?.(daemon); }
    // Register before start: a pre-launch refusal has no published daemon or later incident handlers.
    daemon.on("kiro_compatibility_hold", (message: string | null) => {
      const owner = this.daemons.get(name);
      if (owner ? owner !== daemon : this.epochOf(name) !== epoch) return;
      this.ctx.setKiroCompatibilityHold?.(name, message);
    });
    daemon.setAgentCredentialIssuer?.(token => {
      if (this.epochOf(name) !== epoch) throw new SupersededStartError(name);
      this.ctx.agentCredentials?.issue(name, token);
    });
    daemon.setDeliveryOutboxPort(this.ctx.deliveryOutbox ?? undefined);
    daemon.setWorkLeaseCheck(() => this.hasWorkLease(name));
    const child = subTopicOf(config);
    if (seedNow) daemon.seedActivityNow();
    else if (child && this.ctx.lastSubTopicActivity) {
      const last = activeSince(child, this.ctx.lastSubTopicActivity(name));
      if (last > 0) daemon.seedActivityNow(last);
    }
    // Read at each spawn, like the peers below: joining or leaving a team changes the next launch's Active Decisions.
    daemon.setDecisionTeams(() => instanceTeams(this.ctx.fleetConfig?.teams, name));
    daemon.setDecisionSource(this.ctx.activeDecisions ? () => this.ctx.activeDecisions!() : undefined);
    // Read at each spawn so a fleet.yaml reload is honoured (#984).
    daemon.setPeerWorkingDirectories(backendName === "kiro-cli"
      ? this.ctx.kiroPeerWorkingDirectories ? () => this.ctx.kiroPeerWorkingDirectories!(name) : undefined
      : () => peerWorkingDirectories(this.ctx.fleetConfig, name, backendName));
    daemon.setStatusEmojiAvoidList(() => this.ctx.statusEmojiAvoidList?.(name));
    // AGEND-181/197: thinking summaries in the transcript, only while the thinking switch is ON (it is off by default: then
    // the CLI's own settings are left exactly as they were).
    daemon.setThinkingSummaries?.(() => thinkingOn(this.ctx.fleetConfig?.web));
    // Before start: the first spawn builds the command and emits its launch
    // warning synchronously inside Daemon.start, long before
    // attachIncidentHandlers runs (#984).
    this.attachLaunchWarningHandler(name, daemon);
    this.attachResumeHeldHandler(name, daemon);
    daemon.on("durable_delivery_deferred", (data: {
      deliveryId: string;
      attemptNo: number;
      targetBootId: string;
      reason: string;
    }) => {
      // A daemon without its outbox port cannot update the row directly. The
      // lifecycle owns the same-process store and records a bounded pre-write
      // retry instead of leaving the lane in delivering forever.
      this.ctx.deliveryOutbox?.retryBeforeBegin(
        data.deliveryId,
        data.targetBootId,
        data.attemptNo,
        data.reason,
        5_000,
      );
    });
    daemon.on("mcp_tool_response_written", (data: { operationId?: string; daemonBootId?: string }) => {
      if (!data.operationId || data.daemonBootId !== daemon.bootId) return;
      try {
        this.ctx.deliveryOutbox?.markResponseDelivered(name, data.operationId);
      } catch (err) {
        this.ctx.logger.error({ name, operationId: data.operationId, err }, "Could not persist MCP response-delivered marker");
      }
    });
    this.applyCapacityBackoffBaseline(name, backendName, daemon);
    // Catch errors from daemon internals (e.g. IPC server) to prevent crashing the fleet process
    daemon.on("error", (err: Error) => {
      this.ctx.logger.error({ err, name }, "Daemon emitted error — instance isolated");
    });
    if (this.ctx.deliveryOutbox) {
      // Fence older-generation submissions and reconcile them before Daemon.start
      // reaches Strategy A's unconditional old-window kill.
      const recovered = this.ctx.deliveryOutbox.recoverTargetGeneration(name, daemon.bootId);
      if (recovered.queued || recovered.reconciliationPending) {
        this.ctx.logger.warn({ name, ...recovered }, "Preparing durable outbox rows before target generation start");
      }
      // M-2457 (Fable #3312 N2): a 2.3 window id goes to the migration journal before reconciliation reads window-id
      // — read as a pane of AgEnD's own server it could be another instance's window. Fleet start sweeps every instance
      // already; this covers a sweep that failed there. A sweep that cannot run holds this instance.
      if (!native) {
        const [{ sweepLegacyWindowIds }, { tmuxSocket }] = await Promise.all([import("./tmux-legacy.js"), import("./tmux-binary.js")]);
        sweepLegacyWindowIds(getAgendHome(), [{ name, dir: instanceDir }], tmuxSocket());
      }
      const reconciled = native
        ? { uncertain: 0, safeToStart: await this.ctx.reconcileNativePaneBeforeStart?.(name, daemon) === true }
        : await reconcileTargetBeforeStart(
        this.ctx.deliveryOutbox,
        name,
        instanceDir,
        this.ctx.logger,
      );
      if (reconciled.uncertain > 0) {
        this.ctx.logger.warn({ name, ...reconciled }, "Some durable submissions need operator reconciliation");
      }
      if (!reconciled.safeToStart) {
        const message = t("delivery.restart_blocked", name);
        this.ctx.logger.error({ name, ...reconciled }, message);
        this.ctx.notifyFleetError?.(message);
        await daemon.abortStartup().catch(err =>
          this.ctx.logger.warn({ err, name }, "Failed to dispose daemon after reconciliation could not verify old CLI exit"));
        throw new Error(message);
      }
    }
    if (this.epochOf(name) !== epoch || execution && !execution.current()) {
      // A stop/restart arrived while this start was reconciling: do not spawn.
      await daemon.abortStartup().catch(() => {});
      throw new SupersededStartError(name);
    }
    // The startup scan can raise an incident (sign-in screen, fatal modal)
    // before the handlers below exist and before this daemon is registered;
    // hold it and deliver it once both are true.
    (daemon as IncidentEventSource).holdStartupIncidents?.();
    if (!reference) await InstanceLifecycle.startOrDispose(daemon, name, this.ctx.logger, execution || native ? check : undefined, check);
    else {
      const post = ({ card }: { card: import("./backend/types.js").RemoteCard }) => {
        if (!card.identity.startsWith("claude-reference:") || !referenceCurrent()) return;
        void this.ctx.postRemoteCard?.(name, card).then(() => {
          if (!this.folderAnswerTarget(name, card.identity)) this.ctx.retireRemoteCard?.(name, card.identity);
        }).catch(() => this.ctx.logger.warn({ name }, "Failed to post folder access card"));
      };
      const retire = ({ identity }: { identity: string }) => this.ctx.retireRemoteCard?.(name, identity);
      this.folderStarts.set(name, daemon);
      daemon.on("remote_card", post);
      daemon.on("remote_card_gone", retire);
      try { await InstanceLifecycle.startOrDispose(daemon, name, this.ctx.logger, check, check); }
      finally {
        daemon.off("remote_card", post);
        daemon.off("remote_card_gone", retire);
        if (this.folderStarts.get(name) === daemon) this.folderStarts.delete(name);
      }
    }
    // Publication fence (Phase 2a): a stop or restart requested meanwhile has
    // been waiting behind this transition. The waits of a start end for it
    // (M-6003); whatever came through them is still checked here. A
    // superseded start must not register, signal ready, or keep its window.
    if (this.epochOf(name) !== epoch || execution && !execution.current()) {
      await daemon.abortStartup().catch(err =>
        this.ctx.logger.warn({ err, name }, "Failed to dispose a superseded start"));
      throw new SupersededStartError(name);
    }
    // M-5516: the room may have been switched to restricted while this start was on its way. A terminal agent then says it needs
    // a restart; an ACP one can't take the limits and isn't registered.
    try { this.ctx.configureClassicRestriction?.(name, daemon); }
    catch (refused) {
      await daemon.abortStartup().catch(err => this.ctx.logger.warn({ err, name }, "Failed to dispose a start its room no longer allows"));
      throw refused;
    }
    this.capacityBackoffBaselines.delete(name);
    this.daemons.set(name, daemon);
    switched?.up(daemon.switchedCliUp);
    if (switched?.handover) this.handovers.set(name, { handover: switched.handover, waitMs: adapter.id === "acp" ? 10_000 : 0 }); else this.handovers.delete(name);
    nativePublished=!!native;
    credentialPublished = true; credentialHold?.published();
    published?.(daemon); // Exact publication, synchronously after the ownership fence.
    if (seedNow) this.noteWokeForWork(name);
    this.ctx.onDaemonReady?.(name, daemon.bootId);


    daemon.on("auto_pause_requested", safeHandler(async (data?: { reason?: PauseReason }) => {
      // #5737: a deferred auth pause on General is the incident handlers' (attachIncidentHandlers): it holds instead.
      if (data?.reason === "auth" && isGeneralInstance(this.ctx.fleetConfig, name)) return;
      await this.pause(name, data?.reason ?? "idle");
    }, this.ctx.logger, `autoPause[${name}]`));

    daemon.on("auto_paused", (data: { pausedAt: number; reason: PauseReason }) => {
      // M-4314: a sign-in pause is for the login this daemon was launched with. If the agent is moved to another login,
      // the pause (and its Needs you item) no longer applies; the manager compares against this record.
      if (isSignInPause(data.reason)) {
        try { writePausedLogin(this.ctx.getInstanceDir(name), {
          ...launchBinding,
          ...(data.reason === "stale_auth" && daemon.staleAuthIssue?.()?.reconnect ? { reconnect: true } : {}),
        }); }
        catch (err) { this.ctx.logger.warn({ name, err: (err as Error).message }, "Could not record the login a sign-in pause is for"); }
      }
      this.ctx.eventLog?.insert(name, "instance_paused", { reason: data.reason, paused_at: data.pausedAt });
      this.ctx.logger.info({ name, ...data }, "Instance paused");
      this.ctx.setTopicIcon(name, "remove");
      this.ctx.onAttentionChanged?.(name);
    });

    daemon.on("auto_woke", (data: { reason: WakeReason; durationMs: number }) => {
      this.ctx.onAttentionChanged?.(name);
      this.ctx.eventLog?.insert(name, "instance_resumed", { reason: data.reason, duration_ms: data.durationMs });
      this.ctx.setTopicIcon(name, "green");
      this.ctx.touchActivity(name);
    });

    this.ctx.setKiroCompatibilityHold?.(name, null);
    this.attachIncidentHandlers(name, daemon, launchBinding);
    // #2897: a new daemon starts with no dialog held; a notice the last one left (a crash, a respawn) is out of date.
    this.ctx.resolveParkedNotice?.(name);

    daemon.on("pty_recovered", safeHandler((data: { name: string; downtime_s: number }) => {
      const mins = Math.floor(data.downtime_s / 60);
      const secs = data.downtime_s % 60;
      const duration = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
      this.ctx.eventLog?.insert(name, "pty_recovered", { downtime_s: data.downtime_s });
      this.ctx.logger.info({ name, downtime_s: data.downtime_s }, "PTY error recovered");
      this.ctx.notifyInstanceTopic(name, t("inst.recovered", name, duration));
      this.ctx.webhookEmit("pty_recovered", name, { downtime_s: data.downtime_s });
    }, this.ctx.logger, `daemon.pty_recovered[${name}]`));

    this.attachDeliveryStatusHandlers(name, daemon);
    this.attachHumanReceiptRedelivery(name, daemon);

    this.ctx.setTopicIcon(name, "green");
    // Booting the Fleet is not activity in a child chat. Keep its persisted idle clock.
    if (seedNow || !child) this.ctx.touchActivity(name);
    // Last: handlers attached and daemon registered, so a held startup incident
    // (pause, notify) finds both.
    (daemon as IncidentEventSource).releaseStartupIncidents?.();
    }catch(error){
      if (!credentialPublished && credentialHold) {
        // #3313 review r2: released only when this start's CLI is positively gone (or never existed); else held until it is.
        const d = launched as (Daemon & { startupCliEnded?(): Promise<boolean>; startupIncarnationEnded?(): Promise<boolean> }) | null;
        const ended = d?.startupCliEnded ? await d.startupCliEnded().catch(() => false) : true;
        if (ended) credentialHold.release();
        // Later re-checks are read-only (#3313 review r3): a retry may already run in a window with the same id.
        else credentialHold.unknownEnd(() => d?.startupIncarnationEnded ? d.startupIncarnationEnded() : Promise.resolve(false));
      }
      // The factory registered helper authority before acquire(). A superseded pre-window start must release it too.
      if(native&&!nativePublished)await native.release("detach").catch(err=>this.ctx.logger.warn({name,err},"Prepared native authority could not detach"));
      throw error;
    }
  }

  /** M-3960: a wake of `name` is under way (joined by any later wake until it settles). */
  wakeInFlight(name: string): boolean {
    return this.wakeFlights.has(name);
  }

  isPaused(name: string): boolean {
    return this.daemons.get(name)?.isPaused ?? hasPausedMarker(this.ctx.getInstanceDir(name));
  }

  getLastPausedAt(name: string): number | null {
    return this.daemons.get(name)?.lastPausedAt ?? readPausedAt(this.ctx.getInstanceDir(name));
  }

  async pause(name: string, reason: PauseReason = "operator", admission?: CapacityNudgePauseGuard): Promise<void> {
    await this.pauseOnce(name, reason, admission);
    if (reason === "operator" && this.isPaused(name)) this.ctx.noteStoppedByPerson?.(name);
  }

  private async pauseOnce(name: string, reason: PauseReason, admission?: CapacityNudgePauseGuard): Promise<void> {
    this.cancelNativeRecovery(name);
    // Final backstop shared by slash, MCP, Settings, warm-cap, and any future
    // caller. General is the coordinator and must remain resident to route work.
    if (isGeneralInstance(this.ctx.fleetConfig, name)) {
      throw new Error(GENERAL_PAUSE_ERROR);
    }
    const nativeDaemon = this.daemons.get(name);
    if (nativeDaemon?.usesNativePane?.()) {
      if (admission && !admission.current()) return;
      await this.runTransition(name, async () => {
        if (this.daemons.get(name) !== nativeDaemon || admission && !admission.current()) return;
        if (!nativeDaemon.nativePaneHasExited() && (!await nativeDaemon.nativePauseReady(admission) || this.daemons.get(name) !== nativeDaemon || !nativeDaemon.nativePauseStillReady())) return;
        if(this.daemons.get(name)!==nativeDaemon||admission&&!admission.current())return;
        await this.stopInTransition(name);
        this.ctx.setNativePanePaused?.(name, true);
        const pausedAt = Date.now();
        writePausedMarker(this.ctx.getInstanceDir(name), pausedAt, reason);
        this.ctx.eventLog?.insert(name, "instance_paused", { reason, paused_at: pausedAt });
        this.ctx.logger.info({ name, pausedAt, reason }, "Instance paused");
        this.ctx.onAttentionChanged?.(name);
      });
      return;
    }
    // B1: cancel any pending capacity backoff — a user-initiated pause should
    // not be undone by a queued restart 30–120s later.
    const pendingBackoff = this.capacityBackoffTimers.get(name);
    if (pendingBackoff) {
      clearTimeout(pendingBackoff);
      this.capacityBackoffTimers.delete(name);
      this.capacityBackoffBaselines.delete(name);
    } else if (!this.capacityBackoffRestarting.has(name)) {
      this.capacityBackoffBaselines.delete(name);
    }
    const daemon = this.daemons.get(name);
    if (!daemon) {
      if (hasPausedMarker(this.ctx.getInstanceDir(name))) return;
      throw new Error(`Cannot pause stopped instance '${name}'`);
    }
    this.ctx.stopStatuslineWatcher(name);
    try {
      if (admission) await daemon.pause(reason, admission);
      else await daemon.pause(reason);
    } finally {
      // A rejected/no-op pause leaves the instance active and must not strand
      // its fleet-level statusline watcher in the frozen state.
      if (!daemon.isPaused) this.ctx.startStatuslineWatcher(name);
      this.ctx.onAttentionChanged?.(name);
    }
  }

  /** When `name` was last woken or (re)started for work, if recorded. */
  wokeAtFor(name: string): number | undefined {
    return this.wokeAt.get(name);
  }

  /**
   * S-1599: the size of the handover the running CLI has taken; 0 when there was none or it hasn't. A terminal agent has taken
   * it when its start ends, or it stays due; an ACP agent gets it as its first turn, so that is waited for a moment.
   */
  private readonly handovers = new Map<string, { handover: SwitchHandover; waitMs: number }>();
  async handoverChars(name: string): Promise<number> {
    const given = this.daemons.has(name) ? this.handovers.get(name) : undefined;
    return given && await given.handover.taken(given.waitMs) && !given.handover.wentOn ? given.handover.text.length : 0;
  }
  /** S-1613: back on its CLI after a change that failed, the agent went on with its conversation. */
  wentOn(name: string): boolean { return this.daemons.has(name) && this.handovers.get(name)?.handover.wentOn === true; }

  async wake(
    name: string,
    timeoutMs = 30_000,
    transition?: TransitionHandle,
    opts: { source?: "coordinator" | "external"; reason?: WakeReason } = {},
  ): Promise<void> {
    const reason = opts.reason ?? (opts.source === "coordinator" ? "coordinator" : "operator");
    const woke = await this.wakeInner(name, timeoutMs, reason, transition).finally(() => this.ctx.onAttentionChanged?.(name));
    // Only a successful operator/user wake lifts the coordinator's park.
    if (opts.source !== "coordinator") this.ctx.onExternalWake?.(name);
    return woke;
  }

  private async wakeInner(name: string, timeoutMs: number, reason: WakeReason, transition?: TransitionHandle): Promise<void> {
    if (this.holds(name, transition)) return this.wakeInTransition(name, timeoutMs, reason, transition);
    // An explicit wake that meets a restart joins it: the restart of a paused
    // instance is itself a wake (Phase 2a), and a second flight would race it.
    const restarting = this.ctx.restartInFlight?.(name);
    if (restarting) { await restarting; return; }
    const inFlight = this.wakeFlights.get(name);
    if (inFlight) return inFlight;
    const flight = this.runTransition(name, handle => this.wakeInTransition(name, timeoutMs, reason, handle))
      .finally(() => { if (this.wakeFlights.get(name) === flight) this.wakeFlights.delete(name); });
    this.wakeFlights.set(name, flight);
    return flight;
  }

  private async wakeInTransition(name: string, timeoutMs: number, wakeReason: WakeReason, transition: TransitionHandle): Promise<void> {
    assertNoSessionOomStop(this.ctx.getInstanceDir(name));
    if (wakeReason !== "operator" && this.isPaused(name) && isOpenCodeLimit(readPauseReason(this.ctx.getInstanceDir(name)))) {
      throw Error(t("opencode2.wake_limit"));
    }
    const epoch = this.epochOf(name);
    let daemon = this.daemons.get(name);
    if (daemon?.waitForPauseWakeTransition) {
      do {
        await daemon.waitForPauseWakeTransition();
        if (this.epochOf(name) !== epoch || this.daemons.get(name) !== daemon) throw new SupersededStartError(name);
        assertNoSessionOomStop(this.ctx.getInstanceDir(name));
        // An admission may have started in the caller's await gap. No yield
        // after this check until the cold stop's existing retirement fence.
      } while (daemon.hasPendingPauseWake);
    }
    const instances = this.ctx.fleetConfig?.instances;
    const next = instances && Object.hasOwn(instances, name) ? instances[name] : undefined;
    const launched = daemon?.getConfigSnapshot?.();
    if (daemon?.isPaused && !daemon.usesNativePane?.() && next && launched && classifyInstanceChange(launched, next) === "restart") {
      // A resident paused daemon still owns its old cold config. Recreate it
      // at this launch boundary, as a marker-only wake already does, rather
      // than respawning the old profile/model. Keep the same serialized wake.
      const instanceDir = this.ctx.getInstanceDir(name);
      const pausedAt = this.getLastPausedAt(name) ?? Date.now();
      const reason = readPauseReason(instanceDir);
      const pausedLogin = readPausedLogin(instanceDir);
      await this.stop(name, transition);
      // Our stop invalidates once; a newer stop/restart must not be revived.
      if (this.epochOf(name) !== epoch + 1) throw new SupersededStartError(name);
      writePausedMarker(instanceDir, pausedAt, reason);
      if (pausedLogin && isSignInPause(reason)) writePausedLogin(instanceDir, pausedLogin);
      daemon = undefined;
    }
    if (daemon) {
      // S-352 F8: daemon.wake() returns at once for an active daemon, so an instance whose supervision ended (its CLI
      // exited and is not being restarted) would be reported woken while it stays down. Say so instead.
      if (!daemon.isPaused && daemon.errorStateCause === "unsupervised") throw new Error(WAKE_UNSUPERVISED_ERROR);
      await daemon.wake(timeoutMs, wakeReason);
      // A stop/restart requested while the resident CLI was respawning is
      // queued behind this wake and will tear it down next: do not open a
      // pre-claim window or restart its watchers on the way out.
      if (this.epochOf(name) !== epoch) return;
    } else {
      const instanceDir = this.ctx.getInstanceDir(name);
      if (!hasPausedMarker(instanceDir)) throw new Error(`Cannot wake stopped instance '${name}'`);
      const pausedAt = readPausedAt(instanceDir) ?? Date.now();
      const reason = readPauseReason(instanceDir);
      const pausedLogin = readPausedLogin(instanceDir);
      clearPausedMarker(instanceDir);
      this.markActivitySeedNow(name);
      const startedAt = performance.now();
      try {
        if (isNativePaneInstance(this.ctx.fleetConfig?.instances[name])) this.ctx.setNativePanePaused?.(name, false);
        await this.ctx.startPersistedPausedInstance(name, transition);
      } catch (err) {
        this.clearActivitySeedNow(name);
        writePausedMarker(instanceDir, pausedAt, reason);
        if (pausedLogin && isSignInPause(reason)) writePausedLogin(instanceDir, pausedLogin);
        if (isNativePaneInstance(this.ctx.fleetConfig?.instances[name])) this.ctx.setNativePanePaused?.(name, true);
        throw err;
      }
      const durationMs = Math.round(performance.now() - startedAt);
      this.ctx.logger.info({ name, reason: wakeReason, durationMs }, "Instance ready after wake");
      this.ctx.eventLog?.insert(name, "instance_resumed", { reason: wakeReason, duration_ms: durationMs });
    }
    this.noteWokeForWork(name);
    if (!isNativePaneInstance(this.ctx.fleetConfig?.instances[name])) this.ctx.startStatuslineWatcher(name);
  }

  /**
   * Ownership boundary for a daemon that is not yet registered: if start()
   * rejects, nothing else will ever dispose it, so do it here before
   * rethrowing. The abort is best-effort — the start error is the one to
   * surface.
   */
  static async startOrDispose(
    daemon: { start(admission?: () => void, stillWanted?: () => void): Promise<void>; abortStartup(): Promise<void> },
    name: string,
    logger: Logger,
    admission?: () => void,
    /** M-6003: throws once the start was superseded, so that its waits end then and a stop need not wait for them. */
    stillWanted?: () => void,
  ): Promise<void> {
    try {
      if (admission || stillWanted) await daemon.start(admission, stillWanted); else await daemon.start();
    } catch (err) {
      await daemon.abortStartup().catch(abortErr =>
        logger.warn({ err: abortErr, name }, "Failed to dispose a daemon whose start() rejected"));
      throw err;
    }
  }

  /** Stop the registered daemon only if it is still `daemon` (a concurrent restart may have replaced it). */
  async stopIfCurrent(name: string, daemon: unknown, advance?: SettingsStopAdvance): Promise<boolean> {
    if (this.daemons.get(name) !== daemon) return false;
    await this.stop(name, undefined, advance);
    return true;
  }

  async stop(name: string, transition?: TransitionHandle, advance?: SettingsStopAdvance,
    /** M-4372 (#5104 review): a creator delete's grant, asked when the queued stop begins and again right before its
     *  first step that can't be undone (the delivery fence); a throw before that stops nothing. Its callers ask it right
     *  before calling. */
    guard?: () => void, preserveWorkspace = false): Promise<void> {
    // Synchronously, before queueing: a start still spawning must see this and
    // not publish when it finishes (Phase 2a publication fence).
    if (!this.holds(name, transition)) {
      const before = this.epochOf(name); this.invalidate(name); advance?.(before, this.epochOf(name));
    }
    return this.runTransition(name, () => { guard?.(); return this.stopInTransition(name, undefined, advance, guard, preserveWorkspace); }, transition);
  }

  private async stopInTransition(name: string,nativeOwner?:symbol,advance?:SettingsStopAdvance,guard?:()=>void,preserveWorkspace=false): Promise<void> {
    const before = this.epochOf(name); this.invalidate(name,nativeOwner); advance?.(before,this.epochOf(name));
    this.wokeAt.delete(name);
    this.ctx.setTopicIcon(name, "remove");
    // #2897: a stopped instance holds no dialog — its "needs a human" notices are out of date.
    this.ctx.resolveParkedNotice?.(name);
    // B1: cancel any pending capacity backoff timer so a stopped/removed
    // instance is not restarted behind the user's back.
    const pendingBackoff = this.capacityBackoffTimers.get(name);
    if (pendingBackoff) {
      clearTimeout(pendingBackoff);
      this.capacityBackoffTimers.delete(name);
      this.capacityBackoffBaselines.delete(name);
    } else if (!this.capacityBackoffRestarting.has(name)) {
      this.capacityBackoffBaselines.delete(name);
    }

    const daemon = this.daemons.get(name);
    if (daemon) {
      const requestRetirement = this.ctx.requestContextOwnerStopped && daemon.requestContextCallsRequired?.()
        ? await daemon.captureRequestContextRetirement() : null;
      // M-4372 (#5104 review r4): the fence below can't be undone (it ends the agent's admissions, drafts and calls),
      // so a creator delete's grant is asked right before it. From the fence on, the stop completes.
      guard?.();
      let captured: Awaited<ReturnType<typeof capturePendingTargetReconciliation>> | undefined;
      if (this.ctx.deliveryOutbox) {
        daemon.fenceDeliveryWritesForStop();
        const drained = await daemon.waitForDeliveryWritesToDrain(RECONCILIATION_WRITE_DRAIN_TIMEOUT_MS);
        if (!drained) this.ctx.logger.warn({ name }, "Pane write did not drain before durable reconciliation capture; relying on the Enter write-ahead fence");
        this.ctx.deliveryOutbox.markTargetReconciliationPending(name, daemon.bootId);
        if(daemon.usesNativePane?.()){
          const reconciled=await daemon.reconcileNativeDeliveries(this.ctx.deliveryOutbox,()=>this.daemons.get(name)===daemon);
          if(!reconciled)this.ctx.logger.warn({name},"Native stop could not settle every old delivery; retained attempts will not be replayed");
        }
        if (!daemon.usesNativePane?.()) captured = await capturePendingTargetReconciliation(
          this.ctx.deliveryOutbox,
          name,
          this.ctx.getInstanceDir(name),
          getTmuxSession(),
          this.ctx.logger,
        );
      }
      let stopped = false;
      try {
        if (daemon.usesNativePane?.()) await daemon.stop({ nativePane: "close" });
        else if (preserveWorkspace) await daemon.stop({ preserveWorkspace: true });
        else {
          const adapter = adapterOf(daemon);
          if (adapter) await adapter.stop(); else await daemon.stop();
        }
        stopped = true;
      } finally {
        if (captured && this.ctx.deliveryOutbox) {
          const oldWindowGone = stopped && await retireCapturedTargetWindows(captured);
          await finishTargetReconciliation(this.ctx.deliveryOutbox, captured, oldWindowGone, this.ctx.logger);
          if (!oldWindowGone) {
            // Daemon.stop removes this file after its best-effort kill. Restore
            // the id so the next startup can retry the verified retirement
            // barrier before creating a replacement CLI window.
            const fencedWindowId = captured.savedWindowId
              ?? captured.attempts.find(item => item.paneWindowId)?.paneWindowId;
            if (fencedWindowId) {
              try {
                writeFileSync(join(this.ctx.getInstanceDir(name), "window-id"), `${fencedWindowId}\n`, { mode: 0o600 });
                // M-2457: a window of AgEnD's own server (tagged), never taken for a 2.3 one (tmux-legacy.ts).
                const [{ tagWindowId }, { tmuxSocket }] = await Promise.all([import("./tmux-legacy.js"), import("./tmux-binary.js")]);
                tagWindowId(this.ctx.getInstanceDir(name), tmuxSocket(), fencedWindowId);
              } catch (err) {
                this.ctx.logger.error({ err, name, windowId: fencedWindowId }, "Could not persist old window id after unverified durable stop");
              }
            }
          }
        }
      }
      // Identity-safe: while we awaited, a concurrent restart may have
      // registered a FRESH daemon under this name — deleting by name alone
      // would drop it from supervision while its CLI keeps running.
      if (this.daemons.get(name) === daemon) this.daemons.delete(name);
      if (requestRetirement) await this.ctx.requestContextOwnerStopped!(name,requestContextTmuxRunner(daemon),requestRetirement.retired);
    } else if (isNativePaneInstance(this.ctx.fleetConfig?.instances[name])) {
      if (!this.ctx.closeRetainedNativePane) throw Error("Retained native pane owner is unavailable; no local PID was signalled");
      await this.ctx.closeRetainedNativePane(name);
    } else {
      const instanceDir = this.ctx.getInstanceDir(name);
      const pidPath = join(instanceDir, "daemon.pid");
      if (existsSync(pidPath)) {
        const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
        const unsafeReason = getUnsafeInstanceDaemonPidReason(pid, this.ctx.dataDir);
        if (unsafeReason) {
          this.ctx.logger.error(
            { instance: name, pid, reason: unsafeReason, pidPath },
            `Refusing to SIGTERM pid ${pid} — it is the shared fleet process, not a per-instance daemon`,
          );
        } else {
          try { process.kill(pid, "SIGTERM"); } catch (e) { this.ctx.logger.debug({ err: e, pid }, "SIGTERM failed for stale process"); }
        }
      }
      // Kill orphaned tmux window (daemon not in memory but window may persist)
      const windowIdPath = join(instanceDir, "window-id");
      if (existsSync(windowIdPath)) {
        const windowId = readFileSync(windowIdPath, "utf-8").trim();
        if (windowId) {
          const { TmuxManager } = await import("./tmux-manager.js");
          const { getTmuxSession } = await import("./config.js");
          const tmux = new TmuxManager(getTmuxSession(), windowId);
          await tmux.killWindowIfNamed(name);
        }
        try { const { unlinkSync } = await import("node:fs"); unlinkSync(windowIdPath); } catch {}
      }
    }

    // Clean up IPC client (prevents stale routing after stop)
    this.ctx.ipcStoppingInstances.add(name);
    const ipc = this.ctx.instanceIpcClients.get(name);
    if (ipc) {
      try { ipc.close(); } catch { /* already closed */ }
      this.ctx.instanceIpcClients.delete(name);
    }
    this.ctx.ipcStoppingInstances.delete(name);
    // Clean up session registry entries pointing to this instance
    for (const [session, instance] of this.ctx.sessionRegistry) {
      if (instance === name) this.ctx.sessionRegistry.delete(session);
    }
  }

  /**
   * M-4350: throws UncommittedWorktreeError when removing `name` would discard uncommitted work in its own worktree
   * (or that can't be read), unless the caller chose to discard it. Nothing is changed either way.
   */
  async refuseUncommittedWork(name: string, authorization: ExplicitInstanceRemoval): Promise<void> {
    if (authorization.discardChanges && authorization.expectedWorktree === undefined) return;
    const config = this.ctx.fleetConfig?.instances[name];
    if (!config || config.general_topic) return;
    const expected = authorization.expectedWorktree;
    const state = await worktreeChanges(config, this.ctx.getInstanceDir(name), undefined, expected !== undefined);
    // M-4539 (Carbon, Fable on #5311): nothing uncommitted (a clean worktree, or none left) passes whatever was reviewed:
    // there is nothing to lose, and a reviewed digest can't match a worktree with no changes. Changes refuse unless the
    // person reviewed exactly these (a digest, never one that couldn't be made).
    if (state === null || state.changes === 0) return;
    if (expected === undefined || state.preview === undefined || state.preview !== expected)
      throw new UncommittedWorktreeError(name, state.path ?? config.working_directory ?? "", state.changes);
  }

  /**
   * M-4350 (#5082 review r3): the removal of a stopped agent's worktree when nobody chose to discard anything. Never
   * forced, and only what was checked is deleted:
   * 0. the agent's own process group has exited after normal stop; a surviving group blocks removal;
   * 1. checked in place (worktree-changes.ts): anything that isn't provably AgEnD's refuses, and nothing changes;
   * 2. a marker naming the agent (and git's record of the worktree) is written next to it, before anything else changes;
   * 3. locked in git (`git worktree lock`, reason `agend-removing`): a prune anywhere in the repo, while its folder is
   *    away, keeps its record; one locked by someone else is not ours to remove (refused). Then the folder is renamed
   *    to `<path>.agend-removing` in one step:
   *    a writer going by its path can't reach the copy any more (one already inside it, a shell or an open file,
   *    still can until the delete);
   * 4. no process may have the copy open (a shell's current folder, an editor's open file: worktree-in-use.ts; where
   *    the host can't tell, that is the stated limit), and only then is it checked again, whole: anything written into
   *    it after that check came from a process that had it open when it was looked for (a new one gets in only by its
   *    aside name). Anything that counts, an open one, or any failure renames it back (then the lock and the marker
   *    go) and refuses;
   * 5. keep the checked copy until the removal is saved. After that, delete the copy, unlock and prune its record.
   * If AgEnD stops between 3 and 5, startup puts the copy back (restoreInterruptedWorktreeRemovals); it never deletes
   * it. The execution and the instance are re-checked after every await, before anything moves. Ignored files go with
   * the worktree, as git's own clean removal takes them.
   */
  /** M-4350: the agent's own process group, to be captured before it is stopped (removeWorktreeKeepingWork). */
  async agentProcessGroup(name: string): Promise<AgentProcessGroup | null> {
    try {
      const pid = await this.daemons.get(name)?.processGroup?.();
      return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? { pid } : null;
    } catch { return null; }
  }

  async removeWorktreeKeepingWork(name: string, execution?: SettingsExecution, group?: AgentProcessGroup | null,
    /** M-4372 (#5104 review): a creator delete's grant is asked at every check here too, the last one right before rm. */
    authorization?: ExplicitInstanceRemoval): Promise<PreparedWorktreeRemoval | undefined> {
    const config = this.ctx.fleetConfig?.instances[name];
    if (!config?.worktree_source || !config.working_directory) return;
    let superseded = false;
    const check = (): void => {
      try {
        execution?.assert(); if (this.ctx.fleetConfig?.instances[name] !== config) throw new Error("instance removal superseded");
        if (authorization) assertRemovalGranted(authorization, name);
      }
      catch (err) { superseded = true; throw err; }
    };
    const path = config.working_directory, source = config.worktree_source, instanceDir = this.ctx.getInstanceDir(name);
    const aside = worktreeAside(path), marker = worktreeAsideMarker(path);
    const refused = (changes: number | null) => new UncommittedWorktreeError(name, path, changes);
    const { readFile, rename, rm, unlink, writeFile } = await import("node:fs/promises"); check();
    // The agent's own processes (its pane's process group, captured before the stop) have exited before anything is
    // looked at: whatever they wrote is in the check. Normal stop owns signalling; a group still alive refuses.
    if (group && !(await processGroupGone(group, check))) { check(); throw new AgentProcessRunningError(name); }
    check();
    const expected = authorization?.expectedWorktree;
    // M-4539 (Carbon, Fable on #5311): no changes pass whatever was reviewed; changes need exactly the reviewed digest.
    const reviewed = (state: { changes: number | null; preview?: string }) =>
      state.changes === 0 || (expected !== undefined && state.preview !== undefined && state.preview === expected);
    const first = await worktreeChanges(config, instanceDir, undefined, expected !== undefined); check();
    if (!first) return;                                                     // already gone
    if (!reviewed(first)) throw refused(first.changes);
    // Only a real worktree is moved (its `.git` is git's pointer file), and never over an earlier attempt's copy.
    const pointer = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(await readFile(join(path, ".git"), "utf8").catch(() => "")); check();
    if (!pointer?.[1]?.trim() || existsSync(aside) || existsSync(marker)) throw refused(null);
    const gitdir = resolve(path, pointer[1].trim());
    const why = (err: unknown): unknown => superseded || err instanceof UncommittedWorktreeError || err instanceof WorktreeInUseError ? err : refused(null);
    // The marker first (#5082 review r4): a stop at any later point — locked, renamed aside, deleting — leaves it for
    // startup, which undoes only what is AgEnD's own.
    let stage: "none" | "marked" | "locked" | "aside" = "none";
    const restore = async (): Promise<void> => {
      if (stage === "aside") {
        try {
          if (existsSync(path)) throw new Error("worktree path is in use");
          await rename(aside, path);
          stage = "locked";
        }
        catch (err) {
          this.ctx.logger.error({ err, worktree: path, aside }, "Couldn't put a checked worktree back; kept beside it, startup puts it back");
          return;
        }
      }
      if (stage === "locked") await unlockOwnWorktree(gitdir);
      if (stage !== "none") await unlink(marker).catch(() => undefined);
    };
    try {
      await writeFile(marker, JSON.stringify({ agent: name, worktree: path, source, gitdir }) + "\n", { flag: "wx" }); stage = "marked"; check();
      // Locked so a prune anywhere in the repo keeps its record while the folder is away; one someone else locked is
      // not ours to remove.
      await gitAsync(["worktree", "lock", "--reason", AGEND_WORKTREE_LOCK, path], source).catch(() => { throw refused(null); });
      stage = "locked"; check();
      await rename(path, aside); stage = "aside"; check();
      // Open in a shell or editor (a current folder or an open file in it): the person is at work there. Back it goes,
      // no waiting. Looked for BEFORE the last check (#5082 review r5): a process that writes and quits after that
      // check had it open now. Where this host can't tell (null), the delete goes ahead: the limit the design note states.
      const open = await worktreeInUse(realpathSync(aside)); check();
      if (open === true) throw new WorktreeInUseError(name, path);
      const frozen = await worktreeChanges({ ...config, working_directory: aside }, instanceDir, undefined, expected !== undefined); check();
      if (!frozen || !reviewed(frozen)) throw refused(frozen ? frozen.changes : null);
    } catch (err) {
      await restore();
      throw why(err);
    }
    return {
      restore,
      finish: async () => {
        try { await rm(aside, { recursive: true, force: true }); }
        catch (err) {
          this.ctx.logger.error({ err, worktree: path, aside }, "Agent removed; its checked worktree copy was kept beside it");
          return;
        }
        await unlockOwnWorktree(gitdir);
        await gitAsync(["worktree", "prune"], source).catch(() => undefined);
        await unlink(marker).catch(() => undefined);
        this.ctx.logger.info({ worktree: path }, "Removed git worktree (nothing uncommitted)");
      },
    };
  }

  /**
   * M-4350: startup's half of removeWorktreeKeepingWork. A worktree AgEnD had renamed aside to check (`<path>.agend-
   * removing`, with its marker naming this agent) when it stopped is renamed back and unlocked. It is never deleted
   * here: what can't be put back (something is at its path again, or its marker doesn't name this agent) stays where
   * it is and is said in the log. Never throws.
   */
  async restoreInterruptedWorktreeRemovals(): Promise<void> {
    for (const [name, config] of Object.entries(this.ctx.fleetConfig?.instances ?? {})) {
      try {
        if (!config.worktree_source || !config.working_directory) continue;
        const path = config.working_directory, aside = worktreeAside(path), marker = worktreeAsideMarker(path);
        if (!existsSync(aside) && !existsSync(marker)) continue;
        const record = ((): { agent?: unknown; worktree?: unknown } | null => {
          try { return JSON.parse(readFileSync(marker, "utf8")) as { agent?: unknown; worktree?: unknown }; } catch { return null; }
        })();
        if (!record || record.agent !== name || record.worktree !== path) {
          this.ctx.logger.error({ name, worktree: path, aside, marker }, "A worktree copy set aside for removal has no marker naming this agent; left as it is");
          continue;
        }
        // The folder the marker is about (the copy aside, else the path) must point at the git record the marker names,
        // before anything moves (#5082 review r5): another record's folder is neither put back nor unlocked.
        const here = existsSync(aside) ? aside : path;
        const dotGit = existsSync(join(here, ".git")) ? readFileSync(join(here, ".git"), "utf8") : "";
        const now = dotGit.startsWith("gitdir: ") ? resolve(here, dotGit.slice("gitdir: ".length).trim()) : null;
        const named = typeof (record as { gitdir?: unknown }).gitdir === "string" ? (record as { gitdir: string }).gitdir : now;
        // A copy aside goes back only with a pointer that is there, readable, and the marker's (#5082 review r6).
        if ((now && named && now !== named) || (here === aside && (!now || !named))) {
          this.ctx.logger.error({ name, worktree: path, folder: here, marker }, "A worktree set aside for removal doesn't point at the git record its marker names; left as it is, its lock and marker too");
          continue;
        }
        // Stopped before the rename (marked, maybe locked): only AgEnD's own lock goes. Renamed aside: back first.
        if (existsSync(aside)) {
          if (existsSync(path)) {
            this.ctx.logger.error({ name, worktree: path, aside }, "A worktree copy set aside for removal can't go back: its path is in use; both kept");
            continue;
          }
          const { rename } = await import("node:fs/promises");
          await rename(aside, path);
          this.ctx.logger.warn({ name, worktree: path }, "Put back a worktree AgEnD had set aside to delete when it stopped (nothing was deleted)");
        }
        // Only AgEnD's own lock, on the record the marker names.
        if (named) await unlockOwnWorktree(named);
        const { unlink } = await import("node:fs/promises");
        await unlink(marker).catch(() => undefined);
      } catch (err) {
        this.ctx.logger.error({ err, name }, "Couldn't put back a worktree set aside for removal; left as it is");
      }
    }
  }

  async remove(name: string, authorization: ExplicitInstanceRemoval, execution?: SettingsExecution, transition?: TransitionHandle,
    /** M-4372 (#5104 review): a creator delete's clean-up of what a refusal couldn't give back (schedules, team places,
     *  Hub consent). It runs once, at the removal's first step that can't be undone, right after a grant check: before a
     *  worktree discard, else in the commit. From then on the delete completes: the grant isn't asked again. */
    inCommit?: () => void): Promise<void> {
    // Automatic topology reconciliation must never reach the destructive path.
    assertExplicitInstanceRemoval(authorization);
    this.missingBinaries.delete(name);
    const config = this.ctx.fleetConfig?.instances[name];
    if (!config) return;
    let committed = false;                                        // past the first step that can't be undone
    const check = (): void => {
      execution?.assert(); if (this.ctx.fleetConfig?.instances[name] !== config) throw new Error("instance removal superseded");
      if (!committed) assertRemovalGranted(authorization, name);
    };
    const commitTo = (): void => { check(); if (committed) return; inCommit?.(); committed = true; };
    check();

    // Never remove the General instance
    if (config.general_topic) {
      this.ctx.logger.warn({ name }, "Refusing to remove General instance");
      return;
    }

    // M-4350 (sub-topic chats §3): uncommitted work in the agent's own worktree stops the removal here, before anything
    // is stopped, unless the caller was told and chose to discard it. Commits are safe either way (the branch stays).
    // FleetManager asks first too (refuseUncommittedWork), before its own clean-up; this is for every other caller.
    await this.refuseUncommittedWork(name, authorization); check();
    // M-4539: the commit's own refusals (the secret store), asked before anything below stops, cleans up or discards.
    this.ctx.assertInstanceRemovable?.(name);

    const effectiveBackend = config.backend ?? this.ctx.fleetConfig?.defaults?.backend;
    const keepWork = !!(config.worktree_source && config.working_directory && (!authorization.discardChanges || authorization.expectedWorktree !== undefined));
    // Kiro can unlink a tagged file even after a user edited it. Keep its workspace unchanged until the worktree check.
    const preserveWorkspace = keepWork && effectiveBackend === "kiro-cli";
    const group = await this.agentProcessGroup(name); check();
    await this.stop(name, transition, undefined, () => assertRemovalGranted(authorization, name), preserveWorkspace); check();

    // Clean up backend config files (MCP config, instructions, etc.)
    // This is needed even when daemon is not in memory — stop() only calls
    // backend.cleanup() when daemon object exists. Without this, stale MCP
    // entries remain in the working directory and crash new instances.
    // By the effective backend: an instance on the fleet default backend (no per-instance `backend`) has the same
    // files to clean up (#906 review: an inherited kiro left its agent, steering and shared entry behind).
    if (config.working_directory && effectiveBackend && !preserveWorkspace) {
      try {
        const { createBackend } = await import("./backend/factory.js");
        check(); const instanceDir = this.ctx.getInstanceDir(name);
        const backend = createBackend(effectiveBackend, instanceDir);
        if (backend?.cleanup) {
          const backendConfig = {
            workingDirectory: config.working_directory,
            instanceDir,
            instanceName: name,
            mcpServers: {
              agend: { command: "", args: [], env: {} },
            },
          };
          backend.cleanup(backendConfig as import("./backend/types.js").CliBackendConfig);
          this.ctx.logger.info({ name }, "Cleaned up backend config files");
        }

      } catch (err) {
        this.ctx.logger.debug({ err, name }, "Backend cleanup failed (best effort)");
      }
    }
    // State a backend keeps outside the instance directory (kiro: which conversations it owns, #906) — by the
    // effective backend, so an instance on the fleet default is forgotten too.
    const forgetBackend = await import("./backend/factory.js").catch(() => undefined);
    check();
    const forget = (): void => {
      try { forgetBackend?.createBackend(effectiveBackend ?? "claude-code", this.ctx.getInstanceDir(name))?.forget?.(name); }
      catch { /* best effort */ }
    };
    if (!preserveWorkspace) forget();

    if (!keepWork && config.worktree_source && config.working_directory) {
      // The person chose to discard what is there: git removes it with --force, or rm as the backstop.
      if (!existsSync(config.working_directory)) {
        this.ctx.logger.info({ worktree: config.working_directory }, "Worktree directory already gone, skipping removal");
      } else {
        // M-4372 (#5104 review r4): the discard can't be undone, so a creator delete commits to it here (its grant asked,
        // its clean-up done, a refusal of either before anything is discarded), outside the fallback below.
        // M-4539: and the commit's own refusals once more, right before it (an update trial may have started meanwhile).
        this.ctx.assertInstanceRemovable?.(name);
        commitTo();
        try {
          const { execFile: execFileCb } = await import("./child-process.js");
          const { promisify } = await import("node:util");
          check(); const execFileAsync = promisify(execFileCb);
          await execFileAsync("git", ["worktree", "remove", "--force", config.working_directory], {
            cwd: config.worktree_source,
          });
          check(); this.ctx.logger.info({ worktree: config.working_directory }, "Removed git worktree");
        } catch {
          check(); // worktree remove failed — directory exists but isn't a valid worktree.
          // Only rm if directory is in the expected location (sibling of source repo or under ~/.agend/).
          const expectedParent = dirname(config.working_directory);
          const sourceParent = dirname(config.worktree_source);
          if (expectedParent === sourceParent || config.working_directory.startsWith(getAgendHome())) {
            const { rm } = await import("node:fs/promises");
            check(); await rm(config.working_directory, { recursive: true, force: true }); check();
            this.ctx.logger.info({ worktree: config.working_directory }, "Removed orphaned worktree directory");
          } else {
            this.ctx.logger.warn({ worktree: config.working_directory }, "Worktree removal failed and directory is outside expected location — skipping rm");
          }
        }
      }
      // Prune stale worktree records (e.g. if directory was manually deleted)
      try {
        const { execFile: execFileCb } = await import("./child-process.js");
        const { promisify } = await import("node:util");
        check(); const execFileAsync = promisify(execFileCb);
        await execFileAsync("git", ["worktree", "prune"], { cwd: config.worktree_source });
      } catch { check(); /* best effort */ }
    }

    check();
    // Clean up IPC
    const ipc = this.ctx.instanceIpcClients.get(name);
    if (ipc) {
      await ipc.close(); check();
      if (this.ctx.instanceIpcClients.get(name) === ipc) this.ctx.instanceIpcClients.delete(name);
    }

    const prepared = keepWork ? await this.removeWorktreeKeepingWork(name, execution, group, authorization) : undefined;
    try {
      check();
      // Remove from fleet config and save
      const persist = (): void => {
        const instances = this.ctx.fleetConfig!.instances;
        delete instances[name];
        const children = clearReportingParent(instances, name);
        try {
          this.ctx.saveFleetConfig();
        } catch (error) {
          instances[name] = config;
          for (const child of children) child.reports_to = name;
          throw error;
        }
      };
      // M-4372: check() asks a creator delete's grant the last time, synchronously in the commit (no await before it).
      // Everything a refused delete couldn't give back happens only here, after it: the caller's clean-up, then routing.
      const commitAndPersist = (): void => {
        commitTo();
        persist();
      };
      const commit = (): void => {
        check();
        if (this.ctx.commitInstanceRemoval) this.ctx.commitInstanceRemoval(name, commitAndPersist);
        else commitAndPersist();
      };
      if (execution) execution.mutate(commit); else { check(); commit(); }
    } catch (error) {
      await prepared?.restore();
      throw error;
    }
    // Remove only this instance's route after the config commit (#1085).
    if (config.topic_id != null) this.ctx.routing.unregister(config.topic_id, name);
    clearPausedMarker(this.ctx.getInstanceDir(name));
    if (preserveWorkspace) forget();
    // Only detach a dedicated folder after persistence succeeds. Rename before yielding so
    // delayed cleanup cannot remove a replacement child that later takes this name.
    if (subTopicOf(config)?.folder === "folder" && !config.worktree_source) {
      const root = join(getAgendHome(), "sub-topics");
      const folder = join(root, name);
      if (dirname(folder) === root && basename(folder) === name && config.working_directory === folder) {
        try {
          if (lstatSync(root).isDirectory() && lstatSync(folder).isDirectory()) {
            const retired = mkdtempSync(join(root, ".retired-"));
            renameSync(folder, join(retired, "child"));
            await rm(retired, { recursive: true, force: true });
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.ctx.logger.warn({ err, name }, "Sub-topic folder cleanup failed");
        }
      }
    }
    if (prepared) await prepared.finish();
    else if (keepWork && config.worktree_source) await gitAsync(["worktree", "prune"], config.worktree_source).catch(() => undefined);

    this.ctx.logger.info({ name }, "Instance removed");
  }

  /**
   * Whether a new instance made in `adapterId`'s world records it as channel_id: in a fleet with more than one
   * connection, or when that world is not the first one (where a missing channel_id would route). A single-connection
   * fleet's fleet.yaml stays as it was.
   */
  private bindsAdapter(adapterId: string): boolean {
    const fleet = this.ctx.fleetConfig;
    const channels = fleet?.channels ?? (fleet?.channel ? [fleet.channel] : []);
    const first = channels[0] ? (channels[0].id ?? channels[0].type) : undefined;
    return channels.length > 1 || adapterId !== first;
  }

  /** Handle create_instance tool call from a daemon. */
  async handleCreate(
    args: LifecycleCreateArgs,
    respond: (result: unknown, error?: string) => void,
    adapterId?: string,
    execution?: SettingsExecution,
    toolSetCaller?: string,
    originCaller?: string,
    deployedBy?: string,
    /**
     * M-4349: the Fleet door's start_agent reserved this exact id. It is used as it is, and a taken id is refused, never
     * renamed. `marker` is written on the instance (door_operation); `current` is the door call's authority, asked again
     * right before the config write (after every await), so a revoke during the topic's creation creates nothing.
     */
    exact?: { name: string; marker: string; current: () => boolean },
    /** M-4372 (#5104 review): deploy_template pins its caller once, for all its members (else: pinned here). */
    deploymentCreator?: CreatorPin | null,
    /**
     * M-4350 PR 2: the Fleet starting a sub-topic (sub-topic.ts). Never from tool args. The child gets exactly `name`
     * (a taken one is refused), no topic of its own on any platform (web only, D5), `parent` and `sub_topic`, and the
     * parent's CLI, model, account and tool set (`inherited`).
     */
    subTopic?: { parent: string; name: string; record: import("./sub-topic.js").SubTopicRecord; inherited: Partial<InstanceConfig>;
      /** Asked at the commit, with no await before the save: the parent, the caps and the person's admission still hold
       *  (null), or the refusal text that stops the create. */
      admit?: () => string | null;
      /** After the commit, before the CLI starts: the parent's soul.md and skills copied in (§8.1). Never throws out. */
      beforeStart?: (workDir: string) => void },
    /** M-5771: admin web short form creating the fleet's first agent as General (never from MCP tool args). */
    firstGeneral?: boolean,
    conversion?: import("./sub-topic-conversion.js").ConversionLaunch,
  ): Promise<void> {
    const check = (): void => execution?.assert(); check();
    if (conversion && (args.directory || args.branch)) { respond(null, WORKSPACE_REFUSAL); return; }
    const exactTaken = (candidate: string) => candidate === GENERAL_NAME || Object.hasOwn(this.ctx.fleetConfig?.instances ?? {}, candidate)
      || existsSync(this.ctx.getInstanceDir(candidate));
    if (exact && (exact.name !== sanitizeInstanceName(exact.name) || exactTaken(exact.name))) { respond(null, EXACT_NAME_TAKEN); return; }
    if (exact && !exact.current()) { respond(null, EXACT_AUTHORITY_ENDED); return; }
    if (args.runtime !== undefined && args.runtime !== "wsl" && args.runtime !== "windows") { respond(null,"Unknown instance runtime"); return; }
    // M-2239 P1-1: a Windows agent is created only from the admin web dashboard (native-instance-api.ts), never through
    // create_instance, deploy_template or any other path that reaches here — an agent holding create_instance could
    // otherwise start one on the Windows host, in any drive path, with write access.
    if (args.runtime === "windows") { respond(null, WINDOWS_CREATE_REFUSED); return; }
    // #3021 review: on a fleet with no chat connection a new agent never becomes a second General (it would inherit
    // defaults.general_topic: true while the fleet has one).
    if (this.ctx.fleetConfig && addsSecondGeneral(this.ctx.fleetConfig as never)) {
      respond(null, "one_general: this fleet already has its General, and a new agent would inherit defaults.general_topic: true — set it to false in the defaults first");
      return;
    }
    if (args.sandbox !== undefined) { respond(null,"sandbox is supported only by the Windows runtime"); return; }
    // #5051: the parent must already be in the fleet; the save's validator asks again at the commit.
    const reportsTo = args.reports_to ?? undefined;
    if (reportsTo !== undefined && (typeof reportsTo !== "string" || !Object.hasOwn(this.ctx.fleetConfig?.instances ?? {}, reportsTo))) {
      respond(null, `reports_to: unknown instance "${String(reportsTo)}"`);
      return;
    }
    // Backstop for create_instance and deploy_template: the caller's resolved
    // profile caps the child, including a fleet default copied onto it.
    const grantCaller = originCaller || toolSetCaller || "";
    // M-4372 (#5104 review): the authenticated calling agent, pinned at admission (before any await). The child is
    // credited at the commit only while it is still the same agent: one replaced or re-created meanwhile gets nothing.
    const creatorPin = deploymentCreator !== undefined ? deploymentCreator
      : originCaller ? pinCreator(this.ctx.fleetConfig?.instances, originCaller) : null;
    // M-4759 (the leader's ruling, 12-18): a sub-topic is started only by a person (Start, or accepting a proposal: the
    // web's admin routes), and it is its parent's copy — the parent's own tool_set, never above it. So the agent grant
    // cap (#804/#814, for an agent's own create_instance) doesn't apply to it; nothing else may name its tool_set.
    const resolveParent = () => {
      if (!subTopic) return;
      if (subTopic.record.room !== undefined) {
        const room = this.ctx.classicSubTopicParent?.(subTopic.parent);
        return room && room.agent_nonce === subTopic.record.room ? room : undefined;
      }
      return this.ctx.fleetConfig?.instances && Object.hasOwn(this.ctx.fleetConfig.instances, subTopic.parent) ? this.ctx.fleetConfig.instances[subTopic.parent] : undefined;
    };
    if (subTopic) {
      const parentNow = resolveParent();
      if (args.tool_set !== undefined || !parentNow || parentNow.tool_set !== subTopic.inherited.tool_set) { respond(null, SUB_TOPIC_TOOL_SET_REFUSAL); return; }
    }
    if (grantCaller && this.ctx.fleetConfig && !subTopic) {
      const instances = this.ctx.fleetConfig.instances;
      const creatorConfig = instances && Object.hasOwn(instances, grantCaller) ? instances[grantCaller] : undefined;
      const grantError = toolSetGrantRefusal({
        caller: grantCaller,
        creator: resolveToolSet(creatorConfig, grantCaller),
        explicit: args.tool_set,
        defaultsToolSet: this.ctx.fleetConfig.defaults?.tool_set,
        isGeneral: isGeneralInstance(this.ctx.fleetConfig, grantCaller),
      });
      if (grantError) { respond(null, grantError); return; }
    }
    const selfToolSetError = "An agent cannot change its own tool_set through a tool; use Settings or fleet.yaml (privilege boundary, #804/#814)";
    const rawDirectory = args.directory;
    const directory = rawDirectory ? rawDirectory.replace(/^~/, process.env.HOME || "~") : undefined;
    const topicName = args.topic_name || (directory ? basename(directory) : undefined);
    const description = args.description;
    const systemPrompt = args.systemPrompt;
    const branch = args.branch;
    const detach = args.detach ?? false;

    if (!directory && !topicName) {
      respond(null, "topic_name is required when directory is not specified");
      return;
    }

    // Validate directory exists (only when explicitly provided)
    if (directory) {
      try {
        await access(directory); check();
      } catch {
        respond(null, `Directory does not exist: ${directory}`);
        return;
      }
    }

    const roots = this.ctx.fleetConfig?.project_roots;
    const allowedDirectory = (path: string, create = false): boolean => {
      if (!roots?.length) return true;
      let resolved: string;
      try {
        // Git creates missing parents. Check the nearest existing ancestor, including
        // the target itself when present. A dangling link must fail realpath.
        let ancestor = resolve(path);
        while (create) {
          try { lstatSync(ancestor); break; }
          catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "ENOENT" || dirname(ancestor) === ancestor) throw err;
            ancestor = dirname(ancestor);
          }
        }
        resolved = realpathSync(ancestor);
        if (create && !statSync(resolved).isDirectory()) throw new Error();
      } catch {
        respond(null, `Directory "${path}" is not accessible`);
        return false;
      }
      const allowed = roots.some(r => {
        try {
          const root = realpathSync(resolve(r.replace(/^~/, process.env.HOME || "~")));
          return resolved === root || resolved.startsWith(root.endsWith(pathSep) ? root : root + pathSep);
        } catch { return false; }
      });
      if (!allowed) respond(null, `Directory "${path}" is not under project_roots. Allowed: ${roots.join(", ")}`);
      return allowed;
    };
    // Only the internal sub-topic call may use its own managed Git source and derived destination.
    const managed = subTopic?.record.folder === "worktree" && directory && ownWorkspace(getAgendHome(), subTopic.parent, directory);
    const validManaged = (destination?: string): boolean => {
      try {
        if (subTopic && branch && !detach && branch === subTopic.record.branch && args.start_point
          && directory === resolveParent()?.working_directory
          && destination === join(getAgendHome(), "sub-topics", subTopic.name)) {
          checkWorkspace(getAgendHome(), subTopic.parent, subTopic.name, true);
          return true;
        }
      } catch { /* refuse on any inaccessible or redirected component */ }
      respond(null, WORKSPACE_REFUSAL);
      return false;
    };
    if (managed && !validManaged(args.worktree_path)) return;
    // Folder-kind sub-topics use AgEnD's own empty folder.
    if (directory && subTopic?.record.folder !== "folder" && !managed && !allowedDirectory(directory)) return;

    // Check for duplicate early (before worktree creation) — only when directory is known and no branch
    if (directory && !branch) {
      const expandHome = (p: string) => p.replace(/^~/, process.env.HOME || "~");
      const existingInstance = Object.entries(this.ctx.fleetConfig?.instances ?? {})
        .find(([_, config]) => expandHome(config.working_directory) === directory);
      if (existingInstance) {
        const [eName, eConfig] = existingInstance;
        if (eName === toolSetCaller) { respond(null, selfToolSetError); return; }
        // M-4350 PR 2: a sub-topic is a new agent in a folder of its own, never one that already works there.
        if (subTopic) { respond(null, EXACT_NAME_TAKEN); return; }
        respond({
          success: true,
          status: "already_exists",
          name: eName,
          topic_id: eConfig.topic_id,
          running: this.daemons.has(eName),
        });
        return;
      }
    }

    // If branch specified, create git worktree (requires directory)
    let workDir = directory ?? "";
    let worktreePath: string | undefined;
    let acquiredWorktree = false;
    let acquiredDirectory: { dev: number; ino: number } | undefined;
    const directoryReferenced = (): boolean => Object.values(this.ctx.fleetConfig?.instances ?? {}).some(config => config.working_directory === workDir);
    const cleanupDirectory = async (): Promise<void> => {
      if (!acquiredDirectory || !workDir || directoryReferenced()) return;
      const ownsPath = (): boolean => {
        if (directoryReferenced()) return false;
        try { const current = statSync(workDir); return current.dev === acquiredDirectory!.dev && current.ino === acquiredDirectory!.ino; }
        catch { return false; }
      };
      if (acquiredWorktree) {
        const { execFile } = await import("./child-process.js"); const { promisify } = await import("node:util");
        if (!ownsPath()) return;
        await promisify(execFile)("git", ["worktree", "remove", "--force", workDir], { cwd: directory });
      } else {
        const { rm } = await import("node:fs/promises"); if (ownsPath()) await rm(workDir, { recursive: true, force: true });
      }
    };
    if (branch && !directory) {
      respond(null, "directory is required when branch is specified");
      return;
    }
    if (branch) {
      try {
        const { execFile: execFileCb } = await import("./child-process.js");
        const { promisify } = await import("node:util");
        const nativeExec = promisify(execFileCb);
        const execFileAsync = async (file: string, args: string[], options: { cwd?: string; timeout?: number }, acquired?: () => void) => {
          check(); const result = await nativeExec(file, args, options); acquired?.(); check(); return result;
        };

        await execFileAsync("git", ["rev-parse", "--git-dir"], { cwd: directory });

        const customPath = args.worktree_path;
        if (customPath) {
          worktreePath = resolve(directory!, customPath.replace(/^~/, process.env.HOME || "~"));
        } else {
          const repoName = basename(directory!);
          const safeBranch = branch.replace(/\//g, "-");
          worktreePath = resolve(dirname(directory!), `${repoName}-${safeBranch}`);
        }

        let branchExists = false;
        try {
          await execFileAsync("git", ["rev-parse", "--verify", branch], { cwd: directory });
          branchExists = true;
        } catch { /* branch doesn't exist */ }

        // #855: secure inherited remotes before creating a linked worktree.
        // This updates only shared remote/credential config; it never touches
        // worktree removal or cleanup. A failure is fail-closed and happens
        // before `git worktree add`, so no new worktree is left behind.
        try {
          const repaired = await secureGitHubRemotesForWorktree(
            async (gitArgs) => (await execFileAsync("git", gitArgs, { cwd: directory, timeout: 5_000 })).stdout,
            async () => {
              await execFileAsync("gh", ["auth", "setup-git", "--hostname", "github.com"], {
                cwd: directory,
                timeout: 15_000,
              });
            },
          );
          if (repaired) {
            this.ctx.logger.warn({ repo: directory }, EMBEDDED_CREDENTIAL_REMOTE_WARNING);
          }
        } catch {
          respond(null, EMBEDDED_CREDENTIAL_REMOTE_REPAIR_FAILED);
          return;
        }

        if (managed) {
          if (branchExists) { respond(null, WORKSPACE_REFUSAL); return; }
          if (!validManaged(worktreePath)) return;
        } else if (!allowedDirectory(worktreePath, true)) return;
        const acquired = (): void => { acquiredWorktree = true; workDir = worktreePath!; acquiredDirectory = statSync(workDir); };
        if (detach) {
          await execFileAsync("git", ["worktree", "add", "--detach", worktreePath, branch], { cwd: directory }, acquired);
        } else if (branchExists) {
          await execFileAsync("git", ["worktree", "add", worktreePath, branch], { cwd: directory }, acquired);
        } else {
          const startPoint = args.start_point;
          const worktreeArgs = ["worktree", "add", worktreePath, "-b", branch];
          if (startPoint) worktreeArgs.push(startPoint);
          await execFileAsync("git", worktreeArgs, { cwd: directory }, acquired);
        }
        this.ctx.logger.info({ worktreePath, branch, repo: directory }, "Created git worktree for instance");
        workDir = worktreePath;
      } catch (err) {
        await cleanupDirectory().catch(e => this.ctx.logger.warn({ err: e }, "Owned worktree cleanup failed"));
        respond(null, `Failed to create worktree: ${(err as Error).message}`);
        return;
      }
    }

    // Check worktree path for duplicates
    if (worktreePath) {
      const expandHome = (p: string) => p.replace(/^~/, process.env.HOME || "~");
      const existingInstance = Object.entries(this.ctx.fleetConfig?.instances ?? {})
        .find(([_, config]) => expandHome(config.working_directory) === workDir);
      if (existingInstance) {
        const [eName, eConfig] = existingInstance;
        if (eName === toolSetCaller) { respond(null, selfToolSetError); return; }
        // M-4350 PR 2: a sub-topic is a new agent in a folder of its own, never one that already works there.
        if (subTopic) { respond(null, EXACT_NAME_TAKEN); return; }
        respond({
          success: true,
          status: "already_exists",
          name: eName,
          topic_id: eConfig.topic_id,
          running: this.daemons.has(eName),
        });
        return;
      }
    }

    // Sequential steps with rollback
    let createdTopicId: number | string | undefined;
    let newInstanceName: string | undefined;
    let createdConfig: InstanceConfig | undefined;
    let createdDaemon: unknown;
    let createUndo: SettingsUndo[] = [];
    // Capture the creating world's delete capability BEFORE the create await:
    // rollback must use exactly this adapter even if the world is removed or
    // replaced while creating. Never re-resolve (that would substitute the
    // primary or a new world). Null means fail closed at rollback.
    const topicDeleter = this.ctx.getForumTopicDeleter?.(adapterId) ?? null;

    try {
      // #2910: a web-only fleet has no topics to create — the agent is reached from the dashboard. M-4350: nor has a
      // sub-topic, on any fleet (no Telegram topic, D5; Discord threads come in a later PR).
      const webOnly = this.ctx.isWebOnlyFleet?.() === true || !!subTopic || !!conversion;
      if (!webOnly) { check(); createdTopicId = await this.ctx.createForumTopic(topicName!, adapterId); check(); }

      // Use explicit topic_name as name base when provided; fall back to directory basename
      const explicitTopicName = args.topic_name;
      const nameBase = explicitTopicName ?? (worktreePath ? topicName! : (directory ? basename(workDir) : topicName!));
      // Short unique suffix (#1301): last 6 topic digits, lengthened on
      // collision. Existing instances are untouched — only new names go here.
      // Reuse of a taken name requires proof it belongs to this same topic
      // (#1305 P1): full topic_id string equality, plus the adapter/world
      // check when the existing entry records one (channel_id). A dir-only
      // collision (no config entry) can never prove that.
      if (exact) {
        if (exactTaken(exact.name)) throw new Error(EXACT_NAME_TAKEN);   // taken while the topic was created
        newInstanceName = exact.name;
      } else if (conversion) {
        if (exactTaken(conversion.name) || conversion.name !== sanitizeInstanceName(conversion.name)) throw new Error(EXACT_NAME_TAKEN);
        newInstanceName = conversion.name;
      } else if (subTopic) {
        if (exactTaken(subTopic.name)) throw new Error(EXACT_NAME_TAKEN);
        newInstanceName = subTopic.name;
      } else if (webOnly) {
        // No topic to suffix with: the name as asked, else the first free "-2", "-3"…. "general" is never handed out
        // here (#2919 review), except when a web admin creates the fleet's very first agent via the first-use short form (M-5771).
        const instances = this.ctx.fleetConfig?.instances ?? {};
        const allowGeneral = firstGeneral === true && !grantCaller && Object.keys(instances).length === 0;
        const taken = (candidate: string) => (!allowGeneral && candidate === GENERAL_NAME) || candidate in instances || existsSync(this.ctx.getInstanceDir(candidate));
        const clean = sanitizeInstanceName(nameBase);
        newInstanceName = clean;
        for (let n = 2; taken(newInstanceName); n++) newInstanceName = `${clean}-${n}`;
      } else {
        const instances = this.ctx.fleetConfig?.instances ?? {};
        const wanted = String(createdTopicId!);
        newInstanceName = uniqueInstanceName(nameBase, createdTopicId!, (candidate) =>
          candidate in instances
          || existsSync(this.ctx.getInstanceDir(candidate)),
        (candidate) => {
          const owner = (instances as Record<string, { topic_id?: unknown; channel_id?: unknown }>)[candidate];
          if (owner == null || String(owner.topic_id) !== wanted) return false;
          if (adapterId != null && owner.channel_id != null && owner.channel_id !== adapterId) return false;
          return true;
        });
      }
      // A retried topic allocation may resolve to an existing General. Its
      // authenticated caller may set other agents' profiles, never its own.
      // Check before markers, config or startup; rollback retains referenced topics.
      if (newInstanceName === toolSetCaller) {
        throw new Error(selfToolSetError);
      }
      // A recycled name must never inherit a stale pause marker.
      clearPausedMarker(this.ctx.getInstanceDir(newInstanceName));

      // If no directory was provided, auto-create default workspace
      if (!directory) {
        workDir = join(getAgendHome(), "workspaces", newInstanceName);
        if (conversion) {
          const base = dirname(workDir);
          mkdirSync(base, { recursive: true, mode: 0o700 });
          if (realpathSync(base) !== join(realpathSync(getAgendHome()), "workspaces")) throw new Error(WORKSPACE_REFUSAL);
          mkdirSync(workDir, { mode: 0o700 });
        } else {
          const existed = existsSync(workDir);
          mkdirSync(workDir, { recursive: true, mode: 0o700 });
          if (!existed) acquiredDirectory = statSync(workDir);
          ensureWorkspaceGit(workDir);
        }
      }

      const makeFirstGeneral = firstGeneral === true && !grantCaller && !subTopic && Object.keys(this.ctx.fleetConfig?.instances ?? {}).length === 0 && !addsSecondGeneral(this.ctx.fleetConfig as never, { general_topic: true });
      const instanceConfig = {
        ...DEFAULT_INSTANCE_CONFIG,
        ...getEffectiveInstanceDefaults(this.ctx.fleetConfig!.defaults ?? {}),
        working_directory: workDir,
        ...(makeFirstGeneral ? { general_topic: true } : {}),
        ...(createdTopicId != null ? { topic_id: createdTopicId } : {}),
        // The topic was made in the caller's world (a Discord General in a fleet that lists Telegram first, or the
        // inverse): the instance is bound to that adapter, so routing and replies use it — not the fleet's first one.
        ...(createdTopicId != null && adapterId && this.bindsAdapter(adapterId) ? { channel_id: adapterId } : {}),
        ...(description ? { description } : {}),
        ...(systemPrompt ? { systemPrompt } : {}),
        ...(args.model ? { model: args.model } : {}),
        ...(args.backend ? { backend: args.backend } : {}),
        ...(args.backend_options ? { backend_options: args.backend_options } : {}),
        // #3731: only "acp" is ever stored (tmux is the default); the web handler validated it against the backend.
        ...(args.cli_adapter === "acp" ? { cli_adapter: "acp" as const } : {}),
        ...(args.model_failover ? { model_failover: args.model_failover } : {}),
        ...(args.tool_set ? { tool_set: args.tool_set } : {}),
        ...(args.skipPermissions != null ? { skipPermissions: args.skipPermissions } : {}),
        ...(args.lightweight != null ? { lightweight: args.lightweight } : {}),
        ...(args.workflow !== undefined ? { workflow: args.workflow === "false" ? false : args.workflow } : {}),
        ...(args.tags ? { tags: args.tags } : {}),
        ...(reportsTo !== undefined ? { reports_to: reportsTo } : {}),
        ...(deployedBy ? { deployed_by: deployedBy } : {}),   // M-4283: from deploy_template's caller, never from args
        ...(exact ? { door_operation: exact.marker } : {}),   // M-4349: from start_agent's reserve, never from args
        ...(worktreePath ? { worktree_source: directory } : {}),
      } as InstanceConfig;
      // Match the loader: a shared model belongs to its declaring backend,
      // including CLIs whose ids cannot be classified by a model-name pattern.
      // Retain the existing advisory guard for newly created agents; explicit ids win.
      if (!args.model && instanceConfig.model
          && ((instanceConfig.backend || "claude-code") !== (this.ctx.fleetConfig?.defaults.backend || "claude-code")
            || !isModelCompatible(instanceConfig.backend || "claude-code", instanceConfig.model))) {
        delete instanceConfig.model;
      }
      // #2598: a new kiro instance is written with the TUI engine, explicitly (an unset one is classic).
      const newKiroUi = newInstanceKiroUi(instanceConfig.backend, this.ctx.fleetConfig?.defaults);
      if (newKiroUi) instanceConfig.kiro_ui = newKiroUi;
      Object.assign(instanceConfig, NEW_INSTANCE_CONNECTORS_ONLY);   // S-341, C23
      // M-4350: a sub-topic is its parent's copy (its CLI, model, account and tool set: D3), and the Fleet's record of it.
      if (subTopic) Object.assign(instanceConfig, structuredClone(subTopic.inherited), { parent: subTopic.parent, sub_topic: structuredClone(subTopic.record) });
      if (conversion) {
        Object.assign(instanceConfig, conversion.settings);
        applyInstanceModel(instanceConfig, conversion.settings.model, this.ctx.fleetConfig!.defaults ?? {});
        if (!conversion.current() || exactTaken(newInstanceName)) throw new Error(WORKSPACE_REFUSAL);
        const instanceDir = this.ctx.getInstanceDir(newInstanceName);
        createFreshInstanceDir(instanceDir);
        writeFileSync(join(instanceDir, "conversion-fresh"), conversion.nonce, { flag: "wx", mode: 0o600 });
      }
      createdConfig = instanceConfig;
      const beforeCreate = structuredClone(this.ctx.fleetConfig);
      const persist = (): void => {
        // M-4349: the door call's authority, synchronously before the write (no await between this and the save).
        if (exact && !exact.current()) throw new Error(EXACT_AUTHORITY_ENDED);
        // M-4350: a sub-topic's parent, the caps and the starting person, asked again here after every await.
        const subTopicRefusal = subTopic?.admit?.();
        if (subTopicRefusal) throw new Error(subTopicRefusal);
        // #3021 review r2: asked again at the commit, after every await — two creates that both saw no General at entry
        // (defaults.general_topic: true) must not both become one.
        if (addsSecondGeneral(this.ctx.fleetConfig as never, { general_topic: instanceConfig.general_topic })) {
          throw new Error("one_general: this fleet already has its General, and a new agent would inherit defaults.general_topic: true — set it to false in the defaults first");
        }
        this.ctx.resetHubReception?.(newInstanceName!, instanceConfig);
        this.ctx.fleetConfig!.instances[newInstanceName!] = instanceConfig;
        // M-4372: the caller pinned at admission is the child's creator, written in this same save; a caller that is no
        // longer that agent credits nothing (the child then has no creator: only itself or General may delete it).
        if (!stampChild(this.ctx.fleetConfig!.instances, instanceConfig, creatorPin) && creatorPin) {
          this.ctx.logger.info({ name: newInstanceName, caller: creatorPin.caller }, "The creating agent changed during the create; the new agent has no creator");
        }
        // stampChild clears provenance on owner-created agents. Pin this new
        // identity *after* stamping without crediting the parent as creator.
        if (conversion) instanceConfig.agent_nonce = conversion.nonce;
        if (createdTopicId != null) this.ctx.routing.register(createdTopicId, { kind: "instance", name: newInstanceName! });
        try { this.ctx.saveFleetConfig(); }
        finally { createUndo = settingsUndo((this.ctx.getSettingsConfigPath?.() ?? join(this.ctx.dataDir, "fleet.yaml")), beforeCreate, this.ctx.fleetConfig, [["instances", newInstanceName!]]); }
      };
      if (execution) execution.mutate(persist); else persist();
      if (originCaller) this.ctx.inheritContactOrigin?.(originCaller, newInstanceName);
      if (subTopic?.beforeStart) {
        try { subTopic.beforeStart(workDir); } catch (err) { this.ctx.logger.warn({ err, name: newInstanceName }, "Sub-topic files were not copied in"); }
      }
      if (execution) await this.start(newInstanceName, instanceConfig, true, undefined, undefined, execution);
      else await this.start(newInstanceName, instanceConfig, true);
      createdDaemon = this.daemons.get(newInstanceName); check();
      await this.ctx.connectIpcToInstance(newInstanceName); check();
      execution?.complete();

      respond({
        success: true,
        name: newInstanceName,
        topic_id: createdTopicId,
        ...(worktreePath ? { worktree_path: worktreePath, branch } : {}),
      });
    } catch (err) {
      // The controller owns conversion rollback, including restart recovery. Keep
      // its nonce-bound entry until stop succeeds and never remove workspace files.
      if (conversion) { respond(null, "conversionBusy"); return; }
      // Rollback in reverse order
      if (newInstanceName && createdDaemon && this.daemons.get(newInstanceName) === createdDaemon) {
        await this.stop(newInstanceName).catch(e => this.ctx.logger.error({ err: e, name: newInstanceName }, "Failed to stop instance during rollback"));
      }
      if (newInstanceName && createdConfig && this.ctx.fleetConfig?.instances[newInstanceName] === createdConfig && createUndo.length) {
        const retained = undoSettingsPaths((this.ctx.getSettingsConfigPath?.() ?? join(this.ctx.dataDir, "fleet.yaml")), this.ctx.fleetConfig, createUndo);
        if (!retained.conflicts) {
          this.ctx.fleetConfig.instances = retained.value.instances;
          if (createdTopicId && !this.ctx.fleetConfig.instances[newInstanceName]) this.ctx.routing.unregister(createdTopicId, newInstanceName);
          this.ctx.saveFleetConfig();
        }
      }
      const topicReferenced = createdTopicId != null && Object.values(this.ctx.fleetConfig?.instances ?? {}).some(config =>
        String(config.topic_id) === String(createdTopicId) && (adapterId == null || config.channel_id == null || config.channel_id === adapterId));
      if (createdTopicId && !topicReferenced) {
        // Delete through the captured creating adapter only (#1305 P2-4/r4).
        // If the world went away, fail closed: log and leave the topic for
        // manual cleanup rather than deleting through a substituted adapter.
        if (topicDeleter) {
          try {
            await topicDeleter(createdTopicId);
          } catch (e) {
            this.ctx.logger.warn({ err: e, topicId: createdTopicId }, "Failed to delete forum topic during rollback");
          }
        } else {
          this.ctx.logger.warn({ topicId: createdTopicId }, "Creating world has no delete capability; leaving topic for manual cleanup");
        }
      }
      await cleanupDirectory().catch(e => this.ctx.logger.warn({ err: e }, "Owned instance directory cleanup failed"));
      respond(null, `Failed to create instance: ${(err as Error).message}`);
    }
  }

  /** Handle delete_instance tool call from a daemon. */
  async handleDelete(
    args: LifecycleDeleteArgs,
    respond: (result: unknown, error?: string) => void,
    /** M-4372: a creator delete's grant (instance-provenance.ts creatorGrant), asked again before every destructive step. */
    stillGranted?: () => boolean,
  ): Promise<void> {
    const instanceName = args.name;
    // The user's decision (beta.9): deleting an agent deletes its topic, unless `delete_topic: false` keeps it.
    const deleteTopic = args.delete_topic ?? true;

    const instanceConfig = this.ctx.fleetConfig?.instances[instanceName];
    if (!instanceConfig) {
      respond(null, `Instance not found: ${instanceName}`);
      return;
    }

    if (instanceConfig.general_topic) {
      respond(null, "Cannot delete the General instance");
      return;
    }

    const subTopic = subTopicOf(instanceConfig);
    const personOnly = "Only a person can discard sub-topic work. Ask them to use the card in Needs you.";
    if (subTopic && (args.discard_changes === true || subTopic.folder === "folder")) {
      respond(null, personOnly);
      return;
    }

    // topic_deleted is the platform's answer, never the request; when the topic stays, topic_reason says why.
    let topic: TopicDeleteOutcome;
    try {
      topic = await this.ctx.removeInstanceAndTopic(instanceName,
        authorizeExplicitInstanceRemoval("delete-instance-tool", { discardChanges: args.discard_changes === true, ...(stillGranted ? { stillGranted } : {}) }), { deleteTopic });
    } catch (err) {
      if (subTopic && (err instanceof UncommittedWorktreeError || err instanceof AgentProcessRunningError)) {
        respond(null, personOnly);
        return;
      }
      // M-4350: refused before anything stopped. Say what is at stake and how to go ahead; the branch is never touched.
      if (err instanceof UncommittedWorktreeError) {
        respond(null, `delete_instance refused: ${err.message}. Commit the work on its branch, or call again with `
          + `discard_changes: true to discard it (its branch and commits stay).`);
        return;
      }
      if (err instanceof RemovalGrantEndedError) {
        respond(null, `delete_instance refused: ${err.message}.`);
        return;
      }
      if (err instanceof WorktreeInUseError) {
        respond(null, `delete_instance refused: ${err.message}. Close it, then call again.`);
        return;
      }
      if (err instanceof AgentProcessRunningError) {
        respond(null, `delete_instance refused: ${err.message}. Stop it and call again, or call again with discard_changes: true `
          + `(its branch and commits stay).`);
        return;
      }
      throw err;
    }
    respond({ success: true, name: instanceName, topic_deleted: topic.deleted, ...(topic.deleted ? {} : { topic_reason: topic.reason }) });
  }

  has(name: string): boolean {
    return this.daemons.has(name);
  }

  /** Handle replace_instance tool call: handover → stop → create new → delete old config.
   *  If the old instance has a worktree_source, ownership transfers to the new instance
   *  implicitly via savedConfig — the worktree itself is not recreated or removed. */
  async handleReplace(
    args: LifecycleReplaceArgs,
    respond: (result: unknown, error?: string) => void,
    stillGranted?: () => boolean,
  ): Promise<void> {
    try {
      await this.runTransition(args.name, transition => this.replaceInTransition(args, respond, transition, stillGranted));
    } catch (error) {
      if (!(error instanceof ReplacementGrantEndedError)) throw error;
      respond(null, "The replacement stopped because the target or your authority changed. Check the agent's status before trying again.");
    }
  }

  private async replaceInTransition(
    args: LifecycleReplaceArgs,
    respond: (result: unknown, error?: string) => void,
    transition: TransitionHandle,
    stillGranted?: () => boolean,
  ): Promise<void> {
    const instanceName = args.name;
    const reason = args.reason || "replaced";

    const oldConfig = this.ctx.fleetConfig?.instances[instanceName];
    if (stillGranted && !stillGranted()) throw new ReplacementGrantEndedError();
    if (!oldConfig) { respond(null, `Instance not found: ${instanceName}`); return; }
    if (oldConfig.general_topic) { respond(null, "Cannot replace the General instance"); return; }
    const check = (): void => {
      if (this.ctx.fleetConfig?.instances[instanceName] !== oldConfig || (stillGranted && !stillGranted())) throw new ReplacementGrantEndedError();
    };

    // 1. Collect handover context from daemon ring buffer (before stopping)
    let handoverContext = "";
    const daemon = this.daemons.get(instanceName);
    if (daemon) {
      handoverContext = daemon.collectHandoverContext();
    }

    // 2. Remember config for recreation
    const savedConfig = { ...oldConfig };
    const topicId = savedConfig.topic_id;

    // 3. Stop old instance (reversible — config still in fleet.yaml)
    await this.stop(instanceName, transition, undefined, check);
    check();
    const oldIpc = this.ctx.instanceIpcClients.get(instanceName);
    if (oldIpc) {
      await oldIpc.close();
      check();
      if (this.ctx.instanceIpcClients.get(instanceName) === oldIpc) this.ctx.instanceIpcClients.delete(instanceName);
    }

    // 5. Clean instanceDir to avoid stale rotation-state.json / crash-history
    const instanceDir = this.ctx.getInstanceDir(instanceName);
    // The replacement starts a fresh context: forget the conversations the old one owned (kiro, #906).
    try {
      const { createBackend } = await import("./backend/factory.js");
      check();
      const effective = savedConfig.backend ?? this.ctx.fleetConfig?.defaults?.backend ?? "claude-code";
      createBackend(effective, instanceDir)?.forget?.(instanceName);
    } catch (error) { if (error instanceof ReplacementGrantEndedError) throw error; }
    try {
      const { rm } = await import("node:fs/promises");
      check();
      await rm(instanceDir, { recursive: true, force: true });
    } catch (error) { if (error instanceof ReplacementGrantEndedError) throw error; }
    check();

    // 6. Create new instance with same config, reusing topic AND name: a
    // respawn is not a rename, so an old long name keeps its long form and
    // only genuinely new instances get short names (#1301).
    const newName = instanceName;
    const instanceConfig = { ...savedConfig } as InstanceConfig;
    // M-4349: the replacement is not the agent a Fleet door operation made, so it never carries that operation's marker
    // (its first task, if still waiting, then fails instead of reaching the replacement). A rollback restores it.
    delete instanceConfig.door_operation;
    // M-4372: nor is it the agent its creator made, or the creator of the old one's children: a fresh nonce of its own
    // and no creator, in the same save (a rollback restores the old entry, nonces included).
    renewProvenance(instanceConfig);
    const ownsReplacement = () => this.ctx.fleetConfig?.instances[newName] === instanceConfig;
    try {
      this.ctx.resetHubReception?.(newName, instanceConfig);
      // Commit the replacement under the old entry's grant. Its own config keeps the topic, name and secret partition.
      if (topicId != null) this.ctx.routing.unregister(topicId, instanceName);
      this.ctx.fleetConfig!.instances[newName] = instanceConfig;
      if (topicId != null) this.ctx.routing.register(topicId, { kind: "instance", name: newName });
      this.ctx.saveFleetConfig();

      await this.start(newName, instanceConfig, true, undefined, transition);
      if (!ownsReplacement()) throw new ReplacementGrantEndedError();
      await this.ctx.connectIpcToInstance(newName);
      if (!ownsReplacement()) throw new ReplacementGrantEndedError();

      // 7. Send handover context via fleet_inbound (standard message delivery path)
      if (handoverContext) {
        await new Promise(r => setTimeout(r, 3_000));
        if (!ownsReplacement()) throw new ReplacementGrantEndedError();
        const newIpc = this.ctx.instanceIpcClients.get(newName);
        if (newIpc) {
          const handoverMsg = `[system:handover]\nYou are replacing instance "${instanceName}" (reason: ${reason}).\n\n${handoverContext}\n\nResume work based on this context. Do NOT reply to this message — wait for the next user message.`;
          newIpc.send({
            type: "fleet_inbound",
            content: handoverMsg,
            meta: { from_instance: "system", source: "handover", user: "system", ts: new Date().toISOString(), chat_id: "", thread_id: "" },
          });
        }
      }

      respond({
        success: true,
        old_name: instanceName,
        new_name: newName,
        topic_id: topicId,
        reason,
        handover_chars: handoverContext.length,
      });
    } catch (err) {
      // Rollback: restore old instance config (new instance failed to start)
      if (!ownsReplacement()) throw new ReplacementGrantEndedError();
      if (this.daemons.has(newName)) await this.stop(newName, transition).catch(() => {});
      if (!ownsReplacement()) throw new ReplacementGrantEndedError();
      delete this.ctx.fleetConfig!.instances[newName];
      // Restore old config so user doesn't lose both instances
      this.ctx.fleetConfig!.instances[instanceName] = savedConfig;
      if (topicId != null) this.ctx.routing.register(topicId, { kind: "instance", name: instanceName });
      this.ctx.saveFleetConfig();
      respond(null, `Failed to replace instance: ${(err as Error).message}. Old instance config restored (stopped).`);
    }
  }

  private findGeneralInstance(): string | undefined {
    const instances = this.ctx.fleetConfig?.instances ?? {};
    for (const [n, config] of Object.entries(instances)) {
      if (config.general_topic) return n;
    }
    return undefined;
  }
}
