/**
 * One source of truth for "what does changing this setting cost?".
 *
 * `HOT_INSTANCE_CONFIG_KEYS` is the authority: a hot key is pushed into a live
 * daemon over IPC (`Daemon.applyConfigUpdate`), anything else needs the CLI
 * process restarted. That knowledge used to be spelled out in five places —
 * the fleet manager, the settings API, twice in the settings page, and once per
 * field as a hand-written badge — so the four copies could drift away from the
 * one that decides what actually happens.
 *
 * Everything here is derived from the two sets below. The settings page reads
 * it from `GET /api/settings/schema` instead of carrying its own copy.
 */
import { isDeepStrictEqual } from "node:util";
import type { InstanceConfig } from "./types.js";

/** ⚡ applied to the running agent / 🔄 restart the agent / 🔄🔄 restart AgEnD. */
export type ConfigImpact = "now" | "instance" | "fleet";

/** Cheapest first. A batch of edits costs as much as its worst member. */
export const IMPACT_ORDER: readonly ConfigImpact[] = ["now", "instance", "fleet"];

/**
 * Instance settings a live daemon can take without a restart.
 *
 * Adding a key here is only half the change: `Daemon.applyConfigUpdate` has to
 * learn it too, or the setting is written to disk, reported as applied, and
 * silently ignored by the running agent. `tests/hot-cold-parity.test.ts` fails
 * when the two drift.
 */
export const HOT_INSTANCE_CONFIG_KEYS: ReadonlySet<keyof InstanceConfig> = new Set<keyof InstanceConfig>([
  "quota_notice",
  "tool_progress",
  "reply_completion_guard",
  "reply_triggers",
  "mcp_proxy_reply",
  "resume_interrupted_work",
  "auto_pause_after",
  "warm_cap",
  "display_name",
  "description",
  "tags",
  "log_level",
  // #1302: the fleet reads it when it posts a notice; the daemon only keeps it current.
  "cross_instance_visibility",
  // #2303: the fleet reads it at each task board claim; the daemon only keeps it current.
  "board_cards_at_once",
  // M-4553: the fleet reads it when a compaction is seen; the daemon only keeps it current.
  "reread_soul_after_compact",
  // The fleet reads it at each tool call; the daemon keeps it current for the next spawn's tool menu.
  "dashboard", "office_access", "office_pack_access", "scene_access",
]);

/**
 * The hot keys a ClassicBot channel edit can use.
 *
 * Narrower than the fleet-wide set because a classic channel's hot path carries
 * exactly what `FleetManager.classicBehaviorUpdate()` builds; a key that is hot
 * for a fleet instance but absent from that payload (auto_pause_after) would be
 * dropped on the way. Derived, not re-listed: dropping a key from the hot set
 * drops it here too.
 */
export const CLASSIC_HOT_CONFIG_KEYS: ReadonlySet<string> = new Set(
  (["quota_notice", "tool_progress", "reply_completion_guard", "reply_triggers"] as const)
    .filter(key => HOT_INSTANCE_CONFIG_KEYS.has(key)),
);

/**
 * Instance keys that are not the instance's own business: they change how the
 * fleet binds and routes the instance, so the fleet process has to restart.
 */
const FLEET_SCOPED_INSTANCE_KEYS: ReadonlySet<string> = new Set([
  "topic_id",
  "channel_id",
  "general_topic",
]);

/** Instance-scoped fields the settings page renders. */
const INSTANCE_FIELDS = [
  "quota_notice", "display_name", "description", "backend", "cli_adapter", "skipPermissions", "model", "working_directory",
  "resume_interrupted_work", "auto_pause_after", "warm_cap", "topic_id", "channel_id", "general_topic",
  "tool_progress", "reply_completion_guard", "reply_triggers", "mcp_proxy_reply", "log_level",
  "systemPrompt", "operations", "tags", "hang_detector", "agent_mode", "tool_set",
  "lightweight", "model_failover", "effort", "pre_task_command",
  // #1005: the status reactions follow at once, but the instructions' avoid
  // list is built at spawn, so the honest cost is an agent restart.
  "status_emojis",
  "cross_instance_visibility",
  // #2303: read by the fleet at each task board claim.
  "board_cards_at_once",
  // M-4553: read by the fleet when a compaction is seen.
  "reread_soul_after_compact",
  // Read by the fleet at each tool call (dashboard-permissions.ts).
  "dashboard", "office_access", "office_pack_access", "scene_access",
  // M-2446: the agent dialog's Codex speed (backend_options.codex.speed) — read at launch, so an agent restart.
  "backend_options",
  // S-338: the AgEnD connectors this agent uses — read at launch, so an agent restart.
  "mcp_servers",
  // S-341: "Only AgEnD connectors" — applied when the agent's CLI starts: an agent restart.
  "only_agend_connectors", "workspace_read_only",
  // S-339 (C7): read by the agent's daemon, which keeps the config it started with: an agent restart.
  "mcp_servers_in_hub_answers",
] as const;

/** ClassicBot channel fields the settings page renders. */
const CLASSIC_FIELDS = [
  "quota_notice", "backend", "model", "effort", "auto_pause_after", "tool_progress",
  "reply_completion_guard", "reply_triggers", "collab", "context_lines", "pre_task_command",
  "web_echo",
  // M-2909: the room's AI account (backend_options.<cli>.credential_profile) — read at launch: a restart of that room's agent.
  "backend_options",
] as const;

/**
 * Fleet-level fields, which no per-key rule can derive: they belong to the
 * fleet process or the channel binding rather than to an instance's config.
 */
const FLEET_FIELD_IMPACTS: Readonly<Record<string, ConfigImpact>> = {
  "defaults.tips": "now",
  // #3647: the dispatcher-liveness thresholds — read at every 30 s sweep.
  "defaults.task_board": "now",
  "web.notify_login": "now",
  "web.notice_delivery": "now",
  "defaults.reply_triggers": "now",
  "web.experimental.canvas_worker": "now",
  "web.dashboard_preview": "now",
  "web.echo_to_channel": "now",
  "web.log_tab": "now",
  "web.chat_copy": "now",
  // M-2255: applied when saved (the fleet's observeRuntimeSwitches), no restart.
  "runtimes.windows_cli": "now",
  "runtimes.remote_runtime": "now",
  "runtimes.max_agents_per_machine": "now",
  "web.log_thinking": "now",
  "web.usage_report_on_public_link": "now",
  "web.office_levels": "now",
  "web.preview_cdn": "now",
  "web.login_qr": "now",
  "web.public_link.allow_public": "now",
  "web.public_link.ttl_minutes": "now",
  "web.public_link.protocol": "now",
  "web.public_link.hostname": "now",
  "web.public_link.tunnel_token_env": "now",
  "web.public_link.origin_port": "now",
  // M-3814: read per request (the listener's Host, the page's frame) and when a link's preview starts.
  "web.public_link.preview_hostname": "now",
  // #named-link-ttl: read once, after the fleet starts.
  "web.public_link.auto_open": "fleet",
  // #1620: read at every session check, and by /login when it starts a terminal.
  "web.session.local.absolute_hours": "now",
  "web.session.local.idle_hours": "now",
  // #3708: the public link's own limits, read at every session check like the local ones.
  "web.session.public_link.absolute_hours": "now",
  "web.session.public_link.idle_minutes": "now",
  // #1629 r4.1 Q3 (b): the identity card's upload limits and the picture quota — read at each upload.
  ...Object.fromEntries(["portrait.max_width", "portrait.max_height", "portrait.max_kib", "banner.max_width", "banner.max_height", "banner.max_kib",
    "instance_quota.files", "instance_quota.mib"].map((k) => [`web.appearance.${k}`, "now" as const])),
  "web_terminal.enabled": "now",
  "web_terminal.ttl_minutes": "now",
  // #2346: guests and web authority are read at each sign-in, message and check (`web` is read at the point of use);
  // the page asked for nothing and wrote "now" itself.
  "web.guests": "now",
  // M-3276: the guest session limits, read at every session check (guestPolicy), like the local ones.
  "web.guests.session.absolute_hours": "now",
  "web.guests.session.idle_minutes": "now",
  "web.verified_authority": "now",
  // #2346: read once at startup (fleet-level-config.ts STARTUP_ONLY_FLEET_KEYS: setLocale(detectLocale(fleet))).
  "defaults.locale": "fleet",
  "fleet.channels": "fleet",
  "fleet.channel.access.mode": "fleet",
  "fleet.channel.access.allowed_users": "fleet",
  // #1056: each stamp resolves the connection's status emojis from the live config (an agent's "avoid these" list
  // follows at its next start), so this applies now; the rest of a connection still needs the fleet restart.
  "fleet.channel.options.status_emojis": "now",
  // #2346: read at each spawn by the SpawnGate (fleet-level-config.ts RUNTIME_READ_FLEET_KEYS): the next start uses it.
  "fleet.spawn_concurrency": "now",
  "fleet.spawn_stagger_ms": "now",
  // #2347 §10: checked at each create (instance-lifecycle's project_roots boundary), so the next New agent uses it.
  "fleet.project_roots": "now",
  "classic.admin_users": "fleet",
  "classic.allowed_guilds": "fleet",
  // #2168: a confirmed delete stops and removes the agent at once (removeInstance) — no AgEnD restart.
  "instance.delete": "now",
};

/** Split a config into what a live daemon can take and what needs a restart. */
export function splitHotColdConfig(config: InstanceConfig): {
  hot: Partial<InstanceConfig>;
  cold: Partial<InstanceConfig>;
} {
  const hot: Partial<InstanceConfig> = {};
  const cold: Partial<InstanceConfig> = {};
  for (const [key, value] of Object.entries(config) as Array<[keyof InstanceConfig, InstanceConfig[keyof InstanceConfig]]>) {
    // Read by FleetManager for display, with no daemon update or restart.
    if (key !== "reports_to") (HOT_INSTANCE_CONFIG_KEYS.has(key) ? hot : cold)[key] = value as never;
  }
  return { hot, cold };
}

/** The complete hot snapshot sent over IPC; absent values are explicit nulls so
 * the daemon removes them rather than keeping a stale override. */
export function hotConfigUpdate(config: InstanceConfig): Record<string, unknown> {
  const update: Record<string, unknown> = {};
  for (const key of HOT_INSTANCE_CONFIG_KEYS) update[key] = config[key] ?? null;
  return update;
}

/**
 * What applying `next` to a running instance costs.
 *
 * The one comparison `reconcileInstances` makes when it decides between an IPC
 * hot update and a stop/start — shared so the apply job's plan says what the
 * reconcile will actually do rather than holding a second opinion about it.
 */
export function classifyInstanceChange(
  runtime: InstanceConfig,
  next: InstanceConfig,
): "restart" | "hot" | "none" {
  const before = splitHotColdConfig(runtime);
  const after = splitHotColdConfig(next);
  // Every field not explicitly classified hot is cold by default.
  if (!isDeepStrictEqual(before.cold, after.cold)) return "restart";
  if (!isDeepStrictEqual(before.hot, after.hot)) return "hot";
  return "none";
}

export function instanceFieldImpact(key: string): ConfigImpact {
  if (key === "reports_to") return "now";
  if (FLEET_SCOPED_INSTANCE_KEYS.has(key)) return "fleet";
  return HOT_INSTANCE_CONFIG_KEYS.has(key as keyof InstanceConfig) ? "now" : "instance";
}

export function classicFieldImpact(key: string): ConfigImpact {
  return CLASSIC_HOT_CONFIG_KEYS.has(key) ? "now" : "instance";
}

/**
 * Impact of one staged edit: hot only while every changed key is hot, since a
 * single cold key in the batch forces the restart anyway.
 */
export function batchImpact(keys: readonly string[], impactOf: (key: string) => ConfigImpact): ConfigImpact {
  let worst = 0;
  for (const key of keys) worst = Math.max(worst, IMPACT_ORDER.indexOf(impactOf(key)));
  return IMPACT_ORDER[worst]!;
}

export interface SettingsImpactSchema {
  /** field path → impact, e.g. `instance.tool_progress` → "now". */
  impacts: Record<string, ConfigImpact>;
  /** Escalation order, so the page can cost a batch without knowing the rule. */
  order: readonly ConfigImpact[];
}

/** The payload behind `GET /api/settings/schema`. */
export function buildSettingsImpactSchema(): SettingsImpactSchema {
  const impacts: Record<string, ConfigImpact> = { ...FLEET_FIELD_IMPACTS, "instance.reports_to": instanceFieldImpact("reports_to") };
  for (const key of INSTANCE_FIELDS) {
    impacts[`instance.${key}`] = instanceFieldImpact(key);
    // Fleet defaults carry the same restart cost as the instance field they
    // seed — except the fleet-scoped ones, which are not defaults at all.
    if (!FLEET_SCOPED_INSTANCE_KEYS.has(key)) impacts[`defaults.${key}`] = instanceFieldImpact(key);
  }
  for (const key of CLASSIC_FIELDS) {
    impacts[`classic.${key}`] = classicFieldImpact(key);
    impacts[`classic_defaults.${key}`] = classicFieldImpact(key);
  }
  return { impacts, order: IMPACT_ORDER };
}
