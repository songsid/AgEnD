import { scopedDefaultModel } from "./model-defaults.js";
import { monitoringConfig } from "./host-monitoring-config.js";
import { DEFAULT_REPLY_TRIGGERS } from "./reply-triggers.js";
import { ensureAgendHome } from "./agend-home.js";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { unshareParsed } from "./yaml-shared-nodes.js";
import { loadYamlKeepingIds } from "./yaml-id-safe.js";
import { getAgendHome, getTmuxSessionName, ensureWorkspaceGit } from "./paths.js";
import { normalizeOfficeStorage, dashboardSwitches } from "./dashboard-permissions.js";
import { linuxMode, linuxSelection } from "./linux-runtime-config.js";
import { runtimeProblem, windowsAdapterProblem } from "./adapters/config.js";
import type { CostGuardConfig, HangDetectorConfig, DailySummaryConfig, FleetConfig, FleetDefaults, FleetTemplate, InstanceConfig, RawFleetConfig } from "./types.js";
import { updatesFromRaw } from "./update-settings.js";
import { connectorServersFromRaw } from "./connector-registry.js";

export function deepMergeGeneric<T extends object>(target: T, source: Partial<T>): T {
  const result = { ...target } as Record<string, unknown>;
  const sourceRecord = source as Record<string, unknown>;

  for (const key of Object.keys(sourceRecord)) {
    const sourceVal = sourceRecord[key];
    const targetVal = result[key];
    if (
      sourceVal !== null &&
      typeof sourceVal === "object" &&
      !Array.isArray(sourceVal) &&
      typeof targetVal === "object" &&
      targetVal !== null &&
      !Array.isArray(targetVal)
    ) {
      result[key] = deepMergeGeneric(
        targetVal as object,
        sourceVal as Partial<object>,
      );
    } else if (sourceVal !== undefined) {
      result[key] = sourceVal;
    }
  }
  return result as unknown as T;
}

export function getTmuxSession(): string {
  return process.env.AGEND_TMUX_SESSION ?? getTmuxSessionName();
}

export const DEFAULT_COST_GUARD: CostGuardConfig = {
  daily_limit_usd: 0, // 0 = disabled
  warn_at_percentage: 80,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};

/** #1854: matches the stuck detector's DEFAULT_STUCK_TIMEOUT_MS (src/daemon.ts, 10 min); factual-ui-1854.test.ts holds them together. */
export const DEFAULT_HANG_DETECTOR: HangDetectorConfig = {
  enabled: true,
  timeout_minutes: 10,
};

// Only written at creation. Existing files keep the runtime fallback of zero.
export const NEW_FLEET_IDLE_MINUTES = 120;

export const DEFAULT_DAILY_SUMMARY: DailySummaryConfig = {
  // #2804: off unless set — General shows only tips and update notices on a normal day. Its clock still runs: the
  // daily log/inbox rotation rides on it. (The daily tip has its own clock at the same hour/minute.)
  enabled: false,
  hour: 21,
  minute: 0,
};

/** Product-level context protection for cross-instance message bodies (12 KiB). */
export const DEFAULT_MAX_CROSS_INSTANCE_MESSAGE_BYTES = 12 * 1024;

/** Output size budget for list_instances progressive disclosure (8 KiB). */
export const DEFAULT_LIST_INSTANCES_OUTPUT_BUDGET = 8 * 1024;

/** Maximum lines for get_instance_logs to prevent context flooding. */
export const MAX_INSTANCE_LOG_LINES = 200;

/**
 * #2598: the engine a NEWLY created kiro instance is written with — the TUI (kiro 3.0 drops classic) — or undefined
 * when it does not apply (not kiro, or the fleet's own default names an engine, which it then inherits). Only creation
 * paths call this: an existing entry without kiro_ui stays classic (DEFAULT_INSTANCE_CONFIG). Its engine is never
 * guessed from launch history: moving an existing conversation is migrate_kiro_instance's, with that history.
 */
export function newInstanceKiroUi(
  backend: string | undefined,
  defaults: { backend?: string; kiro_ui?: InstanceConfig["kiro_ui"] } | undefined,
): "tui" | undefined {
  return (backend ?? defaults?.backend ?? "claude-code") === "kiro-cli" && defaults?.kiro_ui === undefined ? "tui" : undefined;
}

/**
 * The General the fleet creates for a connection that has none. It is written whole (built-in defaults included), so
 * its kiro_ui is set from the fleet's own: a new kiro instance's (newInstanceKiroUi), else the fleet default's — never
 * the built-in legacy over a fleet default of tui (#2621 review).
 */
export function autoGeneralInstanceConfig(
  defaults: { backend?: string; kiro_ui?: InstanceConfig["kiro_ui"] } | undefined,
  workingDirectory: string,
  channelId: string,
): InstanceConfig {
  const kiroUi = newInstanceKiroUi(undefined, defaults) ?? defaults?.kiro_ui;
  return {
    ...DEFAULT_INSTANCE_CONFIG,
    working_directory: workingDirectory,
    general_topic: true,
    channel_id: channelId,
    ...(kiroUi ? { kiro_ui: kiroUi } : {}),
    ...NEW_INSTANCE_CONNECTORS_ONLY,
  } as InstanceConfig;
}

/**
 * S-341, C23 (docs/design/agend-connector.md §11): "Only AgEnD connectors" is written on for an agent created from
 * S-341 on. Only creation paths use this; an existing entry without the key stays off until an administrator switches
 * it on, so nothing disappears under a running agent.
 */
export const NEW_INSTANCE_CONNECTORS_ONLY: Pick<InstanceConfig, "only_agend_connectors"> = Object.freeze({ only_agend_connectors: true });

export const DEFAULT_INSTANCE_CONFIG: Omit<InstanceConfig, "working_directory"> = {
  auto_pause_after: 0, // minutes; 0 = disabled (opt-in)
  mcp_auto_restart: true, // restart (idle-gated) when the MCP server dies
  mcp_proxy_reply: false, // opt-in: relaying raw pane text can leak more than regex redaction catches
  tool_progress: "off", // opt-in: the bubble tool list broadcasts activity into the channel
  reply_triggers: DEFAULT_REPLY_TRIGGERS,
  reply_completion_guard: true, // detect and recover a human turn that ended without a delivered reply

  // An entry that sets no kiro_ui is classic, as it always was; new ones are written with tui (newInstanceKiroUi).
  kiro_ui: "legacy",
  terminal: {
    enabled: true,
    columns: 120,
    rows: 36,
  },
  restart_policy: {
    max_retries: 10,
    backoff: "exponential",
    reset_after: 300,
  },
  // context_guardian removed from built-in defaults (#1296): context rotation is
  // gone, neither field is read, and an empty {} would propagate into fleet.yaml
  // whenever create_instance persists an instance config. Users who still have
  // max_age_hours / grace_period_ms in fleet.yaml get a validator warning.
  log_level: "info",
};

export function applyInstanceModel(merged: Partial<InstanceConfig>, explicit: string | undefined, fleetDefaults: FleetDefaults): void {
  // A model name belongs to the backend whose defaults declare it. An explicit
  // agent model remains authoritative; a blank/null override follows the default.
  const model = explicit?.trim() || (merged.runtime === "windows" ? undefined
    : scopedDefaultModel(merged.backend, fleetDefaults));
  if (model) merged.model = model;
  else if (merged.runtime === "windows") merged.model = ""; // native CLI-default sentinel, never a host model
  else delete merged.model;
}

/** Effective instance defaults, including AgEnD built-ins and fleet overrides. */
export function getEffectiveInstanceDefaults(
  fleetDefaults: FleetDefaults = {},
): Partial<InstanceConfig> {
  // Fleet-only controls live under defaults for YAML ergonomics but must not
  // leak into every daemon's InstanceConfig (where an on/off toggle would look
  // like an unknown cold field and restart the whole fleet).
  //
  // Rule: strip every key that exists in FleetDefaults but NOT in InstanceConfig.
  // (cost_guard, hang_detector appear in both → keep them as instance defaults.)
  const {
    // Already stripped in the original code:
    tips: _tips,
    // Hand-authored YAML can contain keys outside the FleetDefaults type.
    reports_to: _reportsTo,
    // Evaluated per account by the fleet; an agent keeps only its explicit override.
    quota_notice: _quotaNotice,
    max_cross_instance_message_bytes: _maxCrossInstanceMessageBytes,
    // #1302: read by the fleet when it posts a notice, so changing the default never touches a daemon's config.
    cross_instance_visibility: _crossInstanceVisibility,
    // Fleet-level startup controls (concurrency, stagger_delay_ms) are read
    // directly from fleetConfig.defaults.startup by the fleet manager and must
    // NOT be merged into instance configs — they have no meaning there and cause
    // every instance to appear "changed" when defaults.startup is updated.
    startup: _startup,
    // All remaining fleet-only keys (not in InstanceConfig):
    locale: _locale,
    progress_min_elapsed: _progressMinElapsed,
    reply_overdue_minutes: _replyOverdueMinutes,
    reply_obligation_ttl_hours: _replyObligationTtlHours,
    scheduler: _scheduler,
    retention_days: _retentionDays,
    daily_summary: _dailySummary,
    webhooks: _webhooks,
    // Fleet-level only (#2804: its daily summary is gone; an old summary_at is accepted and ignored).
    task_board: _taskBoard,
    // M-4349: an operation's own marker, written only on the agent its create made; never a default for every agent.
    door_operation: _doorOperation,
    // M-4372: deploy_template's caller, written only on the agents it deployed (teardown's authority); never a default.
    deployed_by: _deployedBy,
    // M-4372: which agent created which, written only on the agents themselves; never a default.
    workspace_read_only: _workspaceReadOnly,
    agent_nonce: _agentNonce,
    created_by: _createdBy,
    creator_nonce: _creatorNonce,
    // M-4350: a sub-topic's parent and record are its own; never a default. Phase 2's switch is per agent, off by default.
    parent: _parent,
    sub_topic: _subTopic,
    conversion_reference: _conversionReference,
    card_sub_chats: _cardSubChats,
    // M-4553 (Carbon Review #5313): the soul.md reminder is each agent's own switch, off by default; never a default.
    reread_soul_after_compact: _rereadSoul,
    ...instanceDefaults
  } = fleetDefaults as FleetDefaults & { reports_to?: unknown; door_operation?: unknown; deployed_by?: unknown; agent_nonce?: unknown; created_by?: unknown; creator_nonce?: unknown; parent?: unknown; sub_topic?: unknown; conversion_reference?: unknown; card_sub_chats?: unknown; reread_soul_after_compact?: unknown };
  return deepMergeGeneric(
    DEFAULT_INSTANCE_CONFIG as Partial<InstanceConfig>,
    instanceDefaults,
  );
}

/** Validate IANA timezone string. Throws if invalid. */
export function validateTimezone(tz: string, field: string): void {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
  } catch {
    throw new Error(`${field}: invalid timezone "${tz}". Use IANA format (e.g. Asia/Taipei)`);
  }
}

/**
 * A connection as a load gives it: `id` defaults to its `type`, `mode` to `topic`. Every channels write is judged and
 * kept in this shape too (#2211), so a key the file leaves to its default is never "changed" by being absent.
 */
export function channelWithDefaults<T extends { id?: string; type?: string; mode?: string }>(ch: T): T & { id: string | undefined; mode: NonNullable<T["mode"]> | "topic" } {
  return { ...ch, id: ch.id ?? ch.type, mode: ch.mode ?? "topic" as const };
}

export function loadFleetConfig(configPath: string): FleetConfig {
  if (!existsSync(configPath)) {
    return { defaults: {}, instances: {}, monitoring: monitoringConfig() };
  }

  return loadFleetConfigSource(readFileSync(configPath, "utf-8"));
}

/** Parse an already selected source without rewriting the on-disk file. */
/**
 * M-5266: the primary connection: channels[0], else a legacy `channel`. Take a group, thread or token for it from here, not from
 * `channel`: a connections write in Settings drops that key from memory until the config is next loaded.
 */
export function primaryChannel(cfg: Pick<FleetConfig, "channel" | "channels"> | null | undefined): FleetConfig["channel"] {
  return cfg?.channels?.[0] ?? cfg?.channel;
}

export function loadFleetConfigSource(raw: string): FleetConfig {
  // Discord snowflakes and Telegram group IDs are 64-bit and exceed JS MAX_SAFE_INTEGER: a bare 16+ digit integer is read
  // as its text, in any list form (M-4386).
  // #2208: an anchor and its aliases become separate copies, so editing one place never changes another.
  const parsed = unshareParsed(loadYamlKeepingIds(raw), "fleet.yaml") as {
    channel?: FleetConfig["channel"];
    channels?: FleetConfig["channels"];
    project_roots?: string[];
    defaults?: FleetDefaults;
    instances?: Record<string, Partial<InstanceConfig>>;
    teams?: FleetConfig["teams"];
    templates?: Record<string, FleetTemplate>;
    profiles?: FleetConfig["profiles"];
    health_port?: number;
    web?: FleetConfig["web"];
    needs_you?: unknown;
    monitoring?: unknown;
    runtimes?: unknown;
    hostname?: string;
    fleet_label?: string;
    login?: FleetConfig["login"];
    web_terminal?: FleetConfig["web_terminal"];
    updates?: unknown;
    mcp_servers?: unknown;
  } | null;

  if (!parsed) {
    return { defaults: {}, instances: {}, monitoring: monitoringConfig() };
  }

  normalizeOfficeStorage(parsed);
  // #3731: a `cli_adapter` this build does not have (written by a newer AgEnD before a rollback, or a typo) does not stop the fleet from
  // loading. It is kept as written, the validator reports it, and only the instance it applies to is refused when it starts
  // (`adapterRefusal`): that instance stays stopped with the reason, every other instance starts.
  // …and a Windows runtime agent takes no adapter key (its native_adapter is how it runs).
  for (const [n, i] of Object.entries(parsed.instances ?? {})) {
    const windows = i?.runtime === "windows" ? windowsAdapterProblem(i) : null;
    if (windows) throw new Error(`instances.${n}.${windows.key}: ${windows.message}`);
  }
  const fleetDefaults: FleetDefaults = parsed.defaults ?? {};
  const defaultRuntimeError = runtimeProblem(fleetDefaults.runtime);
  if (defaultRuntimeError) throw new Error(`defaults.runtime: ${defaultRuntimeError}`);
  const rawInstances = parsed.instances ?? {};
  const instances: Record<string, InstanceConfig> = {};

  const linuxIds = new Set<string>();
  for (const [name, written] of Object.entries(rawInstances)) {
    // #2391 review: a dashboard switch written as null follows the default (dashboardSwitches), so it never masks it.
    const overrides = written && typeof written === "object" && written.dashboard !== undefined
      ? { ...written, dashboard: dashboardSwitches(written.dashboard) } : written;
    if (overrides?.workspace_read_only !== undefined && typeof overrides.workspace_read_only !== "boolean")
      throw Error("Invalid workspace_read_only");
    if (overrides?.office_access === null) delete overrides.office_access;
    if (overrides?.office_pack_access === null) delete overrides.office_pack_access;
    if (overrides?.scene_access === null) delete overrides.scene_access;
    const merged = deepMergeGeneric(
      getEffectiveInstanceDefaults(fleetDefaults),
      overrides,
    ) as Partial<InstanceConfig>;

    // A paired assignment cannot inherit its identity or allocate a local workspace.
    if ((merged.runtime === "linux" && linuxMode() === "exec") || merged.linux_location !== undefined) {
      const selection = linuxMode() === "exec" && linuxSelection(name, overrides);
      if (!selection || !linuxSelection(name, merged) || linuxIds.has(selection.agentId))
        throw new Error(`instances.${name}.runtime: Invalid paired Linux assignment`);
      linuxIds.add(selection.agentId);
      instances[name] = { ...DEFAULT_INSTANCE_CONFIG, ...overrides, working_directory:"", model:overrides.model || "" };
      continue;
    }
    const runtimeError = runtimeProblem(merged.runtime);
    if (runtimeError) throw new Error(`instances.${name}.runtime: ${runtimeError}`);

    applyInstanceModel(merged, overrides?.model, fleetDefaults);

    if (!merged.working_directory && merged.runtime === "windows") throw new Error(`Windows instance ${name} requires its native working_directory`);
    if (!merged.working_directory) {
      ensureAgendHome(getAgendHome());
      const defaultDir = join(getAgendHome(), "workspaces", name);
      mkdirSync(defaultDir, { recursive: true, mode: 0o700 });
      ensureWorkspaceGit(defaultDir);
      merged.working_directory = defaultDir;
    }

    instances[name] = merged as InstanceConfig;
  }

  // Validate templates: each must have at least one instance definition
  const templates: Record<string, FleetTemplate> = {};
  if (parsed.templates) {
    for (const [name, tpl] of Object.entries(parsed.templates)) {
      if (!tpl.instances || Object.keys(tpl.instances).length === 0) {
        throw new Error(`Template "${name}" must define at least one instance`);
      }
      templates[name] = tpl;
    }
  }

  // Normalize channel → channels (backward compat: single channel auto-wraps into array)
  const channelSingle = parsed.channel
    ? channelWithDefaults(parsed.channel)
    : undefined;
  const channels: FleetConfig["channels"] = parsed.channels
    ? parsed.channels.map(ch => channelWithDefaults(ch))
    : channelSingle ? [channelSingle] : undefined;

  return {
    // The first connection, for code that reads fleetConfig.channel. M-5266: `channels` decides when it is there, even empty, as the
    // validator says; a `channel` left beside it is ignored, never the primary connection.
    channel: parsed.channels ? channels?.[0] : channelSingle,
    channels,
    project_roots: parsed.project_roots,
    defaults: fleetDefaults,
    instances,
    teams: parsed.teams ?? {},
    templates,
    profiles: parsed.profiles,
    health_port: parsed.health_port,
    web: parsed.web,
    needs_you: needsYouConfig(parsed.needs_you),
    monitoring: monitoringConfig(parsed.monitoring),
    runtimes: runtimesConfig(parsed.runtimes),
    hostname: parsed.hostname,
    fleet_label: parsed.fleet_label,
    login: validateLoginConfig(parsed.login),
    web_terminal: validateWebTerminalConfig(parsed.web_terminal),
    updates: updatesFromRaw(parsed.updates),
    mcp_servers: connectorServersFromRaw(parsed.mcp_servers),
  };
}

/** #1386 / #2425: only the known booleans (live_message, dm, task_board); anything else is dropped (the validator reports it). */
function needsYouConfig(raw: unknown): FleetConfig["needs_you"] {
  if (!isPlainObject(raw)) return undefined;
  const out: NonNullable<FleetConfig["needs_you"]> = {};
  if (typeof raw.live_message === "boolean") out.live_message = raw.live_message;
  if (typeof raw.dm === "boolean") out.dm = raw.dm;
  if (typeof raw.task_board === "boolean") out.task_board = raw.task_board;
  return out;
}

/** M-2255: Settings → Runtime's two switches; only booleans are kept (the validator reports anything else). */
function runtimesConfig(raw: unknown): FleetConfig["runtimes"] {
  if (!isPlainObject(raw)) return undefined;
  const out: NonNullable<FleetConfig["runtimes"]> = {};
  if (typeof raw.windows_cli === "boolean") out.windows_cli = raw.windows_cli;
  if (typeof raw.remote_runtime === "boolean") out.remote_runtime = raw.remote_runtime;
  if (Number.isInteger(raw.max_agents_per_machine)) out.max_agents_per_machine = raw.max_agents_per_machine as number;
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validateLoginConfig(raw: unknown): FleetConfig["login"] {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) throw new Error(`login: expected a mapping, got ${JSON.stringify(raw)}`);
  // "relay" was removed (#1139) but stays accepted: rejecting it would stop an existing fleet from starting after an upgrade.
  if (raw.mode !== undefined && raw.mode !== "web" && raw.mode !== "relay") {
    throw new Error(`login.mode: expected "web" or "relay", got ${JSON.stringify(raw.mode)}`);
  }
  return raw as FleetConfig["login"];
}

function validateWebTerminalConfig(raw: unknown): FleetConfig["web_terminal"] {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) throw new Error(`web_terminal: expected a mapping, got ${JSON.stringify(raw)}`);
  const out = { ...raw } as NonNullable<FleetConfig["web_terminal"]> & Record<string, unknown>;
  // A security feature gate must be a real boolean: YAML `enabled: "false"` is
  // the string "false", which would read as "not disabled" (sol M2).
  if (out.enabled !== undefined && typeof out.enabled !== "boolean") {
    throw new Error(`web_terminal.enabled: expected true or false (unquoted), got ${JSON.stringify(out.enabled)}`);
  }
  if (out.ttl_minutes !== undefined) {
    if (typeof out.ttl_minutes !== "number" || !Number.isFinite(out.ttl_minutes)) {
      throw new Error(`web_terminal.ttl_minutes: expected a number 1..20, got ${JSON.stringify(out.ttl_minutes)}`);
    }
    out.ttl_minutes = Math.min(20, Math.max(1, Math.floor(out.ttl_minutes)));   // engine hard cap
  }
  if (out.bind !== undefined && (typeof out.bind !== "string" || !out.bind.trim())) {
    throw new Error("web_terminal.bind: expected a non-empty host/IP string");
  }
  if (out.tunnel !== undefined) out.tunnel = validateWebTerminalTunnelConfig(out.tunnel);
  return out;
}

/**
 * Strict, because this is the switch that lets a login terminal leave the machine: a quoted
 * "false" would read as truthy, and a misspelt key silently doing nothing is how an operator
 * ends up believing a setting is on (or off) when it is not.
 */
function validateWebTerminalTunnelConfig(raw: unknown): NonNullable<FleetConfig["web_terminal"]>["tunnel"] {
  if (!isPlainObject(raw)) throw new Error(`web_terminal.tunnel: expected a mapping, got ${JSON.stringify(raw)}`);
  const known = new Set(["provider", "allow_public", "protocol"]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) throw new Error(`web_terminal.tunnel.${key}: unknown key (expected provider, allow_public, protocol)`);
  }
  if (raw.allow_public !== undefined && typeof raw.allow_public !== "boolean") {
    throw new Error(`web_terminal.tunnel.allow_public: expected true or false (unquoted), got ${JSON.stringify(raw.allow_public)}`);
  }
  if (raw.provider !== undefined && raw.provider !== "cloudflared") {
    throw new Error(`web_terminal.tunnel.provider: only "cloudflared" is supported, got ${JSON.stringify(raw.provider)}`);
  }
  if (raw.protocol !== undefined && raw.protocol !== "http2" && raw.protocol !== "quic" && raw.protocol !== "auto") {
    throw new Error(`web_terminal.tunnel.protocol: expected http2, quic or auto, got ${JSON.stringify(raw.protocol)}`);
  }
  return { ...raw } as NonNullable<FleetConfig["web_terminal"]>["tunnel"];
}

/** Read the user-authored config without applying defaults or normalization. */
export function loadRawFleetConfig(configPath: string): RawFleetConfig {
  if (!existsSync(configPath)) return {};
  return loadRawFleetConfigSource(readFileSync(configPath, "utf-8"));
}

export function loadRawFleetConfigSource(raw: string): RawFleetConfig {
  // Match loadFleetConfig(): preserve platform IDs that exceed MAX_SAFE_INTEGER (M-4386).
  const parsed = unshareParsed(loadYamlKeepingIds(raw), "fleet.yaml");          // #2208, as loadFleetConfig
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as RawFleetConfig
    : {};
}
