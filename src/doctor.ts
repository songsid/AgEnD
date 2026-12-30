import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { platform } from "node:os";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import net from "node:net";
import { loadRawFleetConfig } from "./config.js";
import { validateFleetConfig } from "./config-validator.js";
import { readClassicRoomNames } from "./classic-channel-manager.js";
import { hasPausedMarker } from "./pause-marker.js";
import { getTmuxSessionName } from "./paths.js";
import { resolveTmux, TmuxUnavailableError, TMUX_BIN_ENV, tmuxArgs as tmuxArgsFor, tmuxSocket } from "./tmux-binary.js";
import { BACKENDS } from "./setup-wizard.js";
import { getSystemServicePath, serviceLeftovers } from "./service-installer.js";
import { homedir, userInfo } from "node:os";
import { notifySocketProblem } from "./notify-socket.js";
import type { ServiceInfo } from "./service-installer.js";
import { getLocale, t } from "./locale.js";
import type { LoginPathAdvice } from "./agend-login-path.js";
import { checkStartFailure, fleetLogTail, type StartFailure } from "./start-failure.js";
import { readRestoreRecord, type RestoreRecord } from "./mac-auto-restore.js";
import { startFailureLines } from "./start-failure-notice.js";
import { resolveBinary } from "./backend/types.js";
import { codexPackageProblemMessage, inspectCodexPackage, type CodexPackageReport } from "./backend/codex-package.js";
import { collectResourceReport, resourceChecks, type ResourceReport } from "./resource-report.js";
import {
  AGEND_NETWORK_FAMILY_ATTEMPT_TIMEOUT_MS,
  getNetworkFamilyState,
  type NetworkFamilyState,
} from "./network-family.js";

export type DoctorCheckStatus = "ok" | "warn" | "error";

export interface DoctorCheck {
  section: "Prerequisites" | "Service" | "Fleet" | "Channel gateways" | "MCP IPC" | "Resources";
  status: DoctorCheckStatus;
  label: string;
  detail: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  errors: number;
  warnings: number;
}

interface DoctorDeps {
  loginPath?: LoginPathAdvice | null;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  run: (file: string, args: string[]) => SpawnSyncReturns<string>;
  processAlive: (pid: number) => boolean;
  connectSocket: (path: string) => Promise<boolean>;
  networkFamily: () => NetworkFamilyState;
  /** #2331: the legacy system unit, when one runs the fleet (it wins over a user unit, as `agend restart` picks it). */
  systemUnitPath: () => string | null;
  collectResources: (dataDir: string) => Promise<ResourceReport>;
  /** #2357: the package layout of the codex AgEnD launches (read from disk; codex is never run). */
  codexPackage: () => CodexPackageReport | null;
  /** #2481: does the installed version's fleet keep failing to start (start-failure.ts)? */
  startFailure: (dataDir: string) => StartFailure;
  /** #2481: the automatic restore this host made, if any (fleet-auto-restore.json). */
  autoRestore?: (dataDir: string) => RestoreRecord | null;
  /** This user's id, for the user manager's notify socket (/run/user/<uid>/systemd/notify); null: not known. */
  uid?: () => number | null;
  /** Why a notify socket cannot be reached (sd-notify.ts notifySocketProblem); a file check, the fleet is never asked. */
  notifySocketProblem?: (socket: string) => Record<string, unknown> | null;
  fetchFleetHealth: (port: number) => Promise<{
    adapters?: { details?: Record<string, { status?: string; isReady?: boolean; reconnectCount?: number; heartbeatAgeMs?: number | null; shards?: Array<{ heartbeatAgeMs?: number | null }> }> };
  }>;
}

const defaultDeps: DoctorDeps = {
  startFailure: dataDir => checkStartFailure(dataDir),
  autoRestore: dataDir => readRestoreRecord(dataDir),
  env: process.env,
  platform: platform(),
  run: (file, args) => spawnSync(file, args, { encoding: "utf8", timeout: 5000 }),
  systemUnitPath: () => getSystemServicePath(),
  processAlive: pid => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  connectSocket: connectUnixSocket,
  networkFamily: getNetworkFamilyState,
  collectResources: collectResourceReport,
  codexPackage: () => inspectCodexPackage(resolveBinary("codex")),
  fetchFleetHealth: async port => {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) });
    return await response.json() as any;
  },
};

/** This fleet's tmux socket (and, with the bundled tmux, its config) in front of `args` (tmux-binary.ts). */
const tmuxArgs = (args: string[]): string[] => tmuxArgsFor(args);

function readPid(path: string): number | null {
  try {
    const pid = Number.parseInt(readFileSync(path, "utf8").trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function hasCrashLoop(dataDir: string, name: string): boolean {
  try {
    const value = JSON.parse(readFileSync(join(dataDir, "instances", name, "crash-state.json"), "utf8"));
    return Number(value?.crashesInWindow) >= 3;
  } catch {
    return false;
  }
}

export async function connectUnixSocket(path: string, timeoutMs = 1000): Promise<boolean> {
  if (!existsSync(path)) return false;
  return new Promise(resolve => {
    const client = net.createConnection(path);
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    client.once("connect", () => finish(true));
    client.once("error", () => finish(false));
  });
}

/** Collect read-only diagnostics. Dependencies are injectable for deterministic tests. */
export async function collectDoctorReport(
  dataDir: string,
  service: ServiceInfo,
  overrides: Partial<DoctorDeps> = {},
): Promise<DoctorReport> {
  const deps = { ...defaultDeps, ...overrides };
  const checks: DoctorCheck[] = [];
  const add = (section: DoctorCheck["section"], status: DoctorCheckStatus, label: string, detail: string) => {
    checks.push({ section, status, label, detail });
  };
  if (deps.loginPath) {
    const { kind, nvmDefault, installNode } = deps.loginPath;
    const detail = t(kind === "missing" ? "doctor.path_missing" : "doctor.path_different");
    add("Prerequisites", "warn", t("doctor.path_label"),
      nvmDefault && installNode ? detail + " " + t("doctor.path_nvm", nvmDefault, installNode) : detail);
  }
  const configPath = join(dataDir, "fleet.yaml");
  let raw: ReturnType<typeof loadRawFleetConfig> = {};
  try {
    raw = loadRawFleetConfig(configPath);
    // #1874 follow-up: the validator's warnings (settings it ignores, e.g. `web.access`), where a hand-editor looks —
    // `agend validate` is not run by someone who edits fleet.yaml by hand.
    if (existsSync(configPath)) {
      for (const w of validateFleetConfig(raw, { rooms: readClassicRoomNames(dataDir) }).warnings) add("Fleet", "warn", "fleet.yaml", w.path ? `${w.path}: ${w.message}` : w.message);
    }
  } catch (err) {
    add("Fleet", "error", "fleet.yaml", t("doctor.config_invalid", (err as Error).message.split("\n")[0]));
  }

  const defaultBackend = raw.defaults?.backend ?? "claude-code";
  const backendIds = new Set<string>([defaultBackend]);
  for (const config of Object.values(raw.instances ?? {})) {
    backendIds.add(config.backend ?? defaultBackend);
  }
  for (const id of backendIds) {
    // `mock` is an in-process test backend and deliberately has no CLI binary.
    if (id === "mock") continue;
    if (id === "opencode2") {
      const { diagnoseOpenCode2 } = await import("./backend/opencode2-probe.js");
      const { status, detail } = await diagnoseOpenCode2();
      add("Prerequisites", status, "OpenCode 2", detail);
      continue;
    }
    const backend = BACKENDS.find(item => item.id === id);
    if (!backend) {
      add("Prerequisites", "error", t("doctor.backend_label", id), t("doctor.backend_unknown"));
      continue;
    }
    const result = deps.run(backend.binary, ["--version"]);
    const version = String(result.stdout ?? "").trim().split("\n")[0];
    if (!result.error && result.status === 0) {
      add("Prerequisites", "ok", backend.label, version || t("doctor.binary_available", backend.binary));
    } else {
      add("Prerequisites", "error", backend.label, t("doctor.binary_missing", backend.binary));
    }
  }

  // #2357: a codex binary copied without its package companions starts and takes messages, then fails every tool call
  // of a code-mode-only account (AgEnD's reply included) with nothing on its pane.
  if (backendIds.has("codex")) {
    const report = deps.codexPackage();
    if (report && report.problems.length === 0) add("Prerequisites", "ok", t("doctor.codex_package"), t("doctor.codex_package_ok", report.root));
    for (const problem of report?.problems ?? []) add("Prerequisites", "error", t("doctor.codex_package"), codexPackageProblemMessage(report!.root, problem));
  }

  // M-2457: the tmux AgEnD runs — the bundle (or AGEND_TMUX_BIN), named with its socket, and a clear reason when it
  // cannot be used (there is no fallback to PATH).
  let tmuxBin = "tmux", tmuxWhich = "", tmuxRefused: string | null = null;
  try {
    const r = resolveTmux({ env: deps.env });
    tmuxBin = r.binary;
    tmuxWhich = ` — ${r.source === "bundled" ? "AgEnD's bundled tmux" : TMUX_BIN_ENV} ${r.binary}, socket ${tmuxSocket()}: use \`agend attach\``;
  } catch (e) { tmuxRefused = e instanceof TmuxUnavailableError ? e.textIn(getLocale()) : (e as Error).message; }
  const tmuxVersion = tmuxRefused === null ? deps.run(tmuxBin, ["-V"]) : null;
  const tmuxAvailable = !!tmuxVersion && !tmuxVersion.error && tmuxVersion.status === 0;
  add(
    "Prerequisites",
    tmuxAvailable ? "ok" : "error",
    "tmux",
    tmuxAvailable ? String(tmuxVersion!.stdout ?? "").trim() + tmuxWhich : tmuxRefused?.replaceAll("\n", "\n      ") ?? t("doctor.not_found"),
  );
  add(
    "Prerequisites",
    deps.env.TERM ? "ok" : "warn",
    "TERM",
    deps.env.TERM || t("doctor.term_unset"),
  );

  const networkFamily = deps.networkFamily();
  const networkFamilyNeedsAttention = networkFamily.autoSelectFamily
    && networkFamily.attemptTimeoutMs < AGEND_NETWORK_FAMILY_ATTEMPT_TIMEOUT_MS;
  add(
    "Prerequisites",
    networkFamilyNeedsAttention ? "warn" : "ok",
    t("doctor.network_family"),
    networkFamily.autoSelectFamily
      ? networkFamilyNeedsAttention
        ? t("doctor.network_family_short", networkFamily.attemptTimeoutMs, AGEND_NETWORK_FAMILY_ATTEMPT_TIMEOUT_MS)
        : t("doctor.network_family_auto", networkFamily.attemptTimeoutMs)
      : t("doctor.network_family_disabled", networkFamily.attemptTimeoutMs),
  );

  // #2481: first, and whether or not a service is installed — the one thing to fix before anything below matters.
  const startFailure = deps.startFailure(dataDir);
  if (startFailure.failing) {
    const [headline, ...rest] = startFailureLines(startFailure, dataDir);
    const tail = fleetLogTail(dataDir).map(line => `    | ${line}`);
    add("Service", "error", t("startfail.doctor_label"), [headline!.replace(/^⚠ /, ""), ...rest.map(l => `  ${l.trim()}`), ...tail].join("\n"));
  }
  // #2481: an automatic restore this host made (the record outlives it: the restored version cannot write one).
  const restore = deps.autoRestore?.(dataDir) ?? null;
  if (restore) {
    add("Service", restore.result === "failed" ? "error" : "warn", t("startfail.doctor_restored_label"), restore.result === "failed"
      ? t("startfail.doctor_restore_failed", restore.from, restore.to, restore.at, restore.reason ?? "?")
      : t("startfail.doctor_restored", restore.from, restore.to, restore.at, restore.failedTree ?? restore.preimage));
  }

  if (!service.installed) {
    add("Service", "warn", t("doctor.service_installed"), t("doctor.service_none"));
  } else {
    const managerUnavailable = service.manager === "systemd --user"
      ? t("doctor.manager_user_unavailable")
      : t("doctor.manager_unavailable");
    add("Service", "ok", t("doctor.service_installed"), `${service.manager}: ${service.path}`);
    add(
      "Service",
      service.enabled === true ? "ok" : "warn",
      t("doctor.service_enabled"),
      service.enabled == null ? managerUnavailable : service.enabled ? t("doctor.yes") : t("doctor.no_install"),
    );
    add(
      "Service",
      service.active === true ? "ok" : "warn",
      t("doctor.service_active"),
      service.active == null ? managerUnavailable : service.active ? t("doctor.service_running") : t("doctor.inactive_start"),
    );
  }

  // #2331: the unit as systemd LOADED it (never the file), the files it came from, and leftovers that change how the
  // fleet starts. A Type=notify unit without NotifyAccess=all refuses the fleet's READY: restarted every 15 minutes.
  const systemUnitPath = deps.platform === "linux" ? deps.systemUnitPath() : null;
  const unitPath = systemUnitPath ?? (service.installed ? service.path : null);
  if (deps.platform === "linux" && unitPath) {
    const system = !unitPath.includes("/.config/systemd/user/");
    const unit = unitPath.split("/").pop()!.replace(/\.service$/, "");
    const shown = deps.run("systemctl", [...(system ? [] : ["--user"]), "show", "-p", "Type,NotifyAccess,TimeoutStartUSec,FragmentPath,DropInPaths", unit]);
    const loaded = new Map<string, string>();
    if (!shown.error && shown.status === 0) {
      for (const line of String(shown.stdout ?? "").split("\n")) { const at = line.indexOf("="); if (at > 0) loaded.set(line.slice(0, at), line.slice(at + 1).trim()); }
    }
    const type = loaded.get("Type"), notifyAccess = loaded.get("NotifyAccess");
    if (type && notifyAccess) {
      const refused = type === "notify" && notifyAccess !== "all";
      add("Service", refused ? "error" : "ok", t("doctor.loaded_unit"),
        `Type=${type} NotifyAccess=${notifyAccess} TimeoutStartSec=${loaded.get("TimeoutStartUSec") || "?"}${refused ? ` — ${t("doctor.notify_refused")}` : ""}`);
      const dropIns = (loaded.get("DropInPaths") ?? "").split(/\s+/).filter(Boolean);
      add("Service", "ok", t("doctor.unit_files"), [loaded.get("FragmentPath") || unitPath, ...dropIns].join(", "));
      for (const l of serviceLeftovers({ home: deps.env.HOME || homedir(), dropIns, systemUnit: system ? unit : null })) {
        add("Service", "warn", t("doctor.leftover"), `${l.path}: ${l.detail}`);
      }
    }
    // A user unit's NOTIFY_SOCKET is its manager's, in /run/user/<uid>: gone with that dir (logind removes it when the
    // last session ends without linger), READY never arrives and systemd restarts the fleet every 15 minutes. Asked even
    // when systemctl could not answer above: the user bus lives in the same dir and is gone with it.
    const uid = system || (type && type !== "notify") ? null : (deps.uid ?? (() => typeof process.getuid === "function" ? process.getuid() : null))();
    if (uid !== null) {
      const socket = `/run/user/${uid}/systemd/notify`;
      const missing = (deps.notifySocketProblem ?? notifySocketProblem)(socket);
      let user = "<user>";
      try { user = userInfo().username || user; } catch { /* no passwd entry: the placeholder */ }
      add("Service", missing ? "error" : "ok", t("doctor.notify_socket"),
        missing ? t("doctor.notify_socket_missing", socket, user, uid, uid === 0 ? "" : "sudo ") : t("doctor.notify_socket_ok", socket));
    }
  }

  if (deps.platform === "linux") {
    add(
      "Service",
      deps.env.DBUS_SESSION_BUS_ADDRESS ? "ok" : "warn",
      "D-Bus",
      deps.env.DBUS_SESSION_BUS_ADDRESS
        ? t("doctor.dbus_set")
        : t("doctor.dbus_unset"),
    );
  }

  const fleetPidPath = join(dataDir, "fleet.pid");
  const fleetPid = readPid(fleetPidPath);
  const fleetAlive = fleetPid != null && deps.processAlive(fleetPid);
  if (!existsSync(fleetPidPath)) {
    add("Fleet", "warn", t("doctor.fleet_process"), t("doctor.pid_missing"));
  } else if (fleetPid == null) {
    add("Fleet", "error", t("doctor.fleet_process"), t("doctor.pid_invalid"));
  } else if (!fleetAlive) {
    add("Fleet", "error", t("doctor.fleet_process"), t("doctor.pid_stale", fleetPid));
  } else {
    add("Fleet", "ok", t("doctor.fleet_process"), t("doctor.pid_alive", fleetPid));
  }

  const sessionName = getTmuxSessionName();
  const tmuxSession = tmuxAvailable
    ? deps.run(tmuxBin, tmuxArgs(["has-session", "-t", sessionName]))
    : null;
  const sessionAlive = !!tmuxSession && !tmuxSession.error && tmuxSession.status === 0;
  add(
    "Fleet",
    sessionAlive ? "ok" : fleetAlive ? "error" : "warn",
    t("doctor.tmux_session"),
    sessionAlive ? t("doctor.session_exists", sessionName) : t("doctor.session_missing", sessionName),
  );

  if (!existsSync(configPath)) {
    add("Fleet", "warn", t("doctor.instances"), t("doctor.config_missing", configPath));
  }
  const names = Object.keys(raw.instances ?? {});
  const counts = { running: 0, paused: 0, stopped: 0, crashed: 0 };
  const runningNames: string[] = [];
  for (const name of names) {
    const instanceDir = join(dataDir, "instances", name);
    if (hasPausedMarker(instanceDir)) {
      counts.paused++;
      continue;
    }
    if (hasCrashLoop(dataDir, name)) {
      counts.crashed++;
      continue;
    }
    const pid = readPid(join(instanceDir, "daemon.pid"));
    if (pid != null && deps.processAlive(pid)) {
      counts.running++;
      runningNames.push(name);
    } else {
      counts.stopped++;
    }
  }
  add(
    "Fleet",
    "ok",
    t("doctor.instances"),
    t("doctor.instance_counts", counts.running, counts.paused, counts.stopped, counts.crashed, names.length),
  );

  const rawChannels = Array.isArray((raw as any).channels)
    ? (raw as any).channels
    : (raw as any).channel ? [(raw as any).channel] : [];
  const hasDiscord = rawChannels.some((channel: any) => channel?.type === "discord");
  if (!hasDiscord) {
    // Telegram and local-only fleets have no Discord Gateway session to inspect.
  } else if (!fleetAlive) {
    add("Channel gateways", "warn", t("doctor.gateway_health"), t("doctor.gateway_unknown"));
  } else {
    try {
      const healthPort = typeof raw.health_port === "number" ? raw.health_port : 19280;
      const health = await deps.fetchFleetHealth(healthPort);
      const details = health.adapters?.details ?? {};
      const entries = Object.entries(details);
      if (entries.length === 0) {
        add("Channel gateways", "warn", t("doctor.gateway_health"), t("doctor.gateway_no_details"));
      } else {
        for (const [id, detail] of entries) {
          const ages = (detail.shards ?? [])
            .map(shard => shard.heartbeatAgeMs)
            .filter((age): age is number => typeof age === "number");
          const newestAge = typeof detail.heartbeatAgeMs === "number"
            ? detail.heartbeatAgeMs
            : ages.length > 0 ? Math.max(...ages) : null;
          const healthy = detail.status === "connected" && detail.isReady === true;
          add(
            "Channel gateways",
            healthy ? "ok" : "error",
            id,
            t("doctor.gateway_detail", detail.status ?? "unknown", detail.reconnectCount ?? 0, newestAge == null ? "—" : `${Math.round(newestAge / 1000)}s`),
          );
        }
      }
    } catch (err) {
      add("Channel gateways", "warn", t("doctor.gateway_health"), t("doctor.gateway_unreachable", (err as Error).message));
    }
  }

  const ipcResults = await Promise.all(runningNames.map(async name => {
    const socketPath = join(dataDir, "instances", name, "channel.sock");
    return { name, socketPath, exists: existsSync(socketPath), connected: await deps.connectSocket(socketPath) };
  }));
  const connected = ipcResults.filter(result => result.connected).length;
  const missing = ipcResults.filter(result => !result.exists).map(result => result.name);
  const unreachable = ipcResults.filter(result => result.exists && !result.connected).map(result => result.name);
  const ipcProblems = [...missing, ...unreachable];
  add(
    "MCP IPC",
    ipcProblems.length === 0 ? "ok" : "error",
    "channel.sock",
    ipcProblems.length === 0
      ? t("doctor.ipc_ok", connected, runningNames.length)
      : t("doctor.ipc_failed", connected, runningNames.length, ipcProblems.join(", ")),
  );

  try {
    for (const check of resourceChecks(await deps.collectResources(dataDir))) {
      add("Resources", check.status, check.label, check.detail);
    }
  } catch {
    add("Resources", "warn", t("resources.title"), t("resources.report_unknown"));
  }

  return {
    checks,
    errors: checks.filter(check => check.status === "error").length,
    warnings: checks.filter(check => check.status === "warn").length,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const sectionLabels: Record<DoctorCheck["section"], string> = {
    Prerequisites: t("doctor.section.prerequisites"),
    Service: t("doctor.section.service"),
    Fleet: t("doctor.section.fleet"),
    "Channel gateways": t("doctor.section.gateways"),
    "MCP IPC": t("doctor.section.ipc"),
    Resources: t("resources.title"),
  };
  const lines = ["", `  \x1b[1m${t("doctor.title")}\x1b[0m`];
  let section: DoctorCheck["section"] | undefined;
  for (const check of report.checks) {
    if (check.section !== section) {
      section = check.section;
      lines.push("", `  \x1b[1m${sectionLabels[section]}\x1b[0m`);
    }
    const icon = check.status === "ok"
      ? "\x1b[32m✓\x1b[0m"
      : check.status === "warn"
        ? "\x1b[33m⚠\x1b[0m"
        : "\x1b[31m✗\x1b[0m";
    lines.push(`  ${icon} ${check.label}: ${check.detail}`);
  }
  lines.push(
    "",
    report.errors === 0
      ? `  \x1b[32m✓ ${t("doctor.complete", report.warnings)}\x1b[0m`
      : `  \x1b[31m✗ ${t("doctor.errors", report.errors, report.warnings)}\x1b[0m`,
    "",
  );
  return lines.join("\n");
}
