// #1408 step 3: what Settings computes, apart from how it is shown — pure functions over the loaded configuration.
// Ported from settings.html with their reasons: every rule here was a fix (the review or issue named beside it).
// No DOM, no fetch; the panel (panel-settings.js) and the tests call these directly.

/** #1854: the stuck timeout when none is set — the daemon's DEFAULT_STUCK_TIMEOUT_MS (src/daemon.ts), in minutes. */
export const HANG_TIMEOUT_DEFAULT_MINUTES = 10;
export const BACKENDS = ["claude-code", "kiro-cli", "codex", "opencode", "opencode2", "antigravity", "grok", "muse"];
export const CH_TYPES = ["discord", "telegram"];
export const LOCALES = [["en", "English"], ["zh-TW", "繁體中文 (zh-TW)"]];
export const VISIBILITY_MODES = ["full", "summary", "hidden"];
export const LOG_LEVELS = ["trace", "debug", "info", "warn", "error"];
/**
 * The tool profiles a person may choose (src/tool-permissions.ts; the validator's list). `general` is not one: AgEnD
 * gives it to a General that sets none.
 */
export const TOOL_SETS = ["worker", "coordinator", "standard", "minimal", "full"];
/**
 * The profile an agent runs under while it sets none (resolveToolSet, on the config as loaded: the defaults merged
 * under the agent's own): the fleet default's, else `general` for a General — its own `general_topic`, else the
 * default's (#2407 review: `defaults.general_topic: true` makes every agent without its own a General), or the instance
 * named general — else `worker`; never `full`, which the page used to show.
 */
export function toolSetDefault(defaults, inst, name = "") {
  if (TOOL_SETS.includes(defaults && defaults.tool_set)) return defaults.tool_set;
  const general = hasOwn(inst, "general_topic") ? inst.general_topic === true : !!defaults && defaults.general_topic === true;
  // The literal-name fallback, unless unticked (general-instance.ts generalByName: an explicit general_topic: false).
  return general || (name === "general" && !(hasOwn(inst, "general_topic") && inst.general_topic === false)) ? "general" : "worker";
}
export const TOOL_PROGRESS = ["off", "standard", "verbose"];
export const AGENT_MODES = ["mcp", "cli"];
export const ACCESS_MODES = ["locked", "open", "pairing"];
export const EFFORT_BACKENDS = new Set(["claude-code", "codex", "kiro-cli", "grok", "antigravity", "muse"]);
export const STATUS_ORDER = { running: 0, paused: 1, crashed: 2, stopped: 3 };

export const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
export const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The fields of `next` that differ from `baseline`. */
export function changedFields(next, baseline) {
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => !sameValue(value, baseline[key])));
}

/**
 * The dashboard features an agent may use (dashboard-permissions.ts): each "inherit" (the fleet default: `defaults.dashboard`,
 * else allowed — off for OFF_UNLESS_ON, `appearance`, `office` and `office_packs`), "on" or "off". The patch names only the features that changed: null
 * follows the default again.
 */
export const DASHBOARD_FEATURES = ["appearance", "task_board", "web_settings", "office", "office_packs", "scene"];
/** #2578, #2692, M-2133: the features a person switches on — unset is off (dashboard-permissions.ts OFF_UNLESS_ON). */
export const OFF_UNLESS_ON = ["appearance", "office", "office_packs", "scene"];
/** #2601, #2692: the features kept beside `dashboard` under their own key (dashboard-permissions.ts SEPARATE_FEATURE_KEYS). */
export const SEPARATE_FEATURE_KEYS = { office: "office_access", office_packs: "office_pack_access", scene: "scene_access" };
export const DASHBOARD_CHOICES = ["inherit", "on", "off"];
const dashboardOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
/** What a feature is for an agent with no setting of its own: the default's, else allowed (off for OFF_UNLESS_ON). */
export const dashboardDefault = (defaults, feature) => {
  const key = Object.hasOwn(SEPARATE_FEATURE_KEYS, feature) ? SEPARATE_FEATURE_KEYS[feature] : null;
  const v = key && defaults && Object.hasOwn(defaults, key) ? defaults[key] : dashboardOf(defaults && defaults.dashboard)[feature];
  return OFF_UNLESS_ON.includes(feature) ? v === true : v !== false;
};
export function dashboardForm(inst) {
  const own = { ...dashboardOf(inst.dashboard) };
  for (const [feature, key] of Object.entries(SEPARATE_FEATURE_KEYS)) if (Object.hasOwn(inst, key)) own[feature] = inst[key];
  return Object.fromEntries(DASHBOARD_FEATURES.map((f) => [f, own[f] === true ? "on" : own[f] === false ? "off" : "inherit"]));
}
export function dashboardPatchValue(choices) {
  return Object.fromEntries(DASHBOARD_FEATURES.filter((f) => !Object.hasOwn(SEPARATE_FEATURE_KEYS, f)).map((f) => [f, choices[f] === "on" ? true : choices[f] === "off" ? false : null]));
}
/** A separately kept feature's own key in a patch (office_access, office_pack_access): true, false or null (inherit). */
export const separateChoice = (choice) => (choice === "on" ? true : choice === "off" ? false : null);

/** #1302: cross-instance notices. Unset, or a value the fleet does not know, means full. */
export const visibilityDefault = (defaults) => (VISIBILITY_MODES.includes(defaults && defaults.cross_instance_visibility) ? defaults.cross_instance_visibility : "full");

/** The backends whose turn end the reply guard can see (backend replyCompletionGuard: claude-code, codex and muse since #1510, kiro legacy/tui), with the MCP server it needs. */
export const replyGuardSupported = (backend, mode, kiroUi = "legacy") =>
  mode === "mcp" && (["claude-code", "codex", "muse"].includes(backend) || (backend === "kiro-cli" && ["legacy", "tui"].includes(kiroUi || "legacy")));

/**
 * Backends AgEnD no longer runs, with the one to use instead (#1280). The browser cannot import src/backend/removed.ts;
 * tests/settings-removed-backend-1280.test.ts keeps this list equal to it.
 */
export const REMOVED_BACKEND_REPLACEMENTS = Object.freeze({ "gemini-cli": "antigravity" });
export const removedBackendReplacement = (backend) =>
  typeof backend === "string" && Object.prototype.hasOwnProperty.call(REMOVED_BACKEND_REPLACEMENTS, backend) ? REMOVED_BACKEND_REPLACEMENTS[backend] : null;

/**
 * The backend picker's options. A current value it does not offer (the removed gemini-cli, #1280 review) stays first
 * and selected: otherwise the select falls to its first option and an unrelated edit switches the CLI and account.
 */
export function backendOptions(value) {
  return BACKENDS.includes(value) ? BACKENDS.map((b) => ({ value: b, label: b })) : [{ value, label: null, unavailable: true }, ...BACKENDS.map((b) => ({ value: b, label: b }))];
}
/**
 * The locale picker (#1310): "Auto" for unset — without it the select falls to English and any unrelated defaults save
 * writes locale: en, pinning the language and disabling timezone auto-detect. A value it does not offer is kept.
 */
export function localeOptions(value) {
  const out = [{ value: "", auto: true }];
  if (value && !LOCALES.some(([v]) => v === value)) out.push({ value, label: value });
  for (const [v, label] of LOCALES) out.push({ value: v, label });
  return out;
}

// ── Connections ──
export const channelsOf = (fleet) => (fleet && fleet.channels) || (fleet && fleet.channel ? [fleet.channel] : []);
export const channelId = (ch, i) => ch.id || ch.type || `channel-${i}`;
export const chLabel = (i) => (i === 0 ? "primary" : "persona");

// ── Impacts: the server's (/api/settings/schema, derived from HOT_INSTANCE_CONFIG_KEYS); this page never decides one ──
export const DEFAULT_SCHEMA = { impacts: {}, order: ["now", "instance", "fleet"] };
export const impactOf = (schema, field) => (schema.impacts && schema.impacts[field]) || "instance";
/** #2347: what a change costs that touches nothing in fleet.yaml (this person's or this device's own): the cheapest kind. */
export const ownChoiceImpact = (schema) => (schema && Array.isArray(schema.order) && schema.order.length ? schema : DEFAULT_SCHEMA).order[0];
/** #2346: a new connection starts at once while another one runs (the schema says so); the first one needs AgEnD restarted. */
export const newConnectionImpact = (schema) => (schema && schema.connections_start_live === true ? "now" : impactOf(schema || DEFAULT_SCHEMA, "fleet.channels"));
/** A batch costs as much as its worst member, in the order the server ships. */
export function batchImpact(schema, keys, impactFor) {
  const order = schema.order;
  return order[keys.reduce((worst, k) => Math.max(worst, order.indexOf(impactFor(k))), 0)];
}
/** A defaults key's cost. `startup` holds the fleet's spawn settings, which the schema names on their own. */
export function defaultsImpact(schema, key) {
  if (key === "startup") return worstImpact(schema, [impactOf(schema, "fleet.spawn_concurrency"), impactOf(schema, "fleet.spawn_stagger_ms")]);
  return impactOf(schema, `defaults.${key}`);
}
/** What one write costs, from the schema: the worst of the fields it changes (Developer YAML's writes). */
export function requestImpact(schema, { method, url, body }) {
  const keys = Object.keys(body && typeof body === "object" && !Array.isArray(body) ? body : {});
  if (/\/fleet\/defaults$/.test(url)) return batchImpact(schema, keys, (k) => defaultsImpact(schema, k));
  if (/\/fleet\/channels$/.test(url)) return impactOf(schema, "fleet.channels");
  if (/\/fleet\/instances\/[^/]+$/.test(url)) {
    if (method === "DELETE") return impactOf(schema, "instance.delete");
    return batchImpact(schema, keys, (k) => impactOf(schema, `instance.${k}`));
  }
  return schema.order[schema.order.length - 1];
}
export function worstImpact(schema, impacts) {
  const order = schema.order;
  return order[impacts.reduce((worst, k) => Math.max(worst, order.indexOf(k)), 0)];
}

// ── Agents ──
/** Profile display_name, else the name without its -t<topicId> suffix. */
export const shortName = (name, inst) => (inst && inst.display_name) || String(name).replace(/-t\d+$/, "");
export const groupOf = (inst) => (inst && inst.tags && inst.tags[0]) || "Other";

/** What an agent runs: live values first, then its config, then the defaults. */
export function effectiveSummary(live, config, fleetDefaults, classicDefaults) {
  const defaults = classicDefaults || fleetDefaults || {};
  const backend = live.backend || config.backend || defaults.backend || (fleetDefaults && fleetDefaults.backend) || "claude-code";
  const scoped = (d, fallbackBackend) => backend === (d?.backend || fallbackBackend || "claude-code") ? d?.model : undefined;
  const model = live.model_display || config.model || scoped(defaults, fleetDefaults?.backend) || scoped(fleetDefaults) || "default";
  const effortSupported = live.effort_supported ?? EFFORT_BACKENDS.has(backend);
  const set = live.effort && live.effort !== "auto" ? live.effort : config.effort || (fleetDefaults && fleetDefaults.effort);
  const effort = effortSupported ? (set || "auto") : "—";
  // M-4466: none set, the level the CLI reports in use (the panel shows it marked as the default: "high (default)").
  const observedEffort = effortSupported && !set && typeof live.effort_observed === "string" && live.effort_observed ? live.effort_observed : null;
  return { backend, model, effort, observedEffort };
}

/**
 * Group by `groupFor(name)` — #2172: the sidebar's rule (instance-nav groupOf: its first team, else its first tag); the
 * first tag when not given — teams first, then tags, "Other" last; within a group Running → Paused → Crashed → Stopped,
 * then by name. `labelOf(group)` sorts by what the heading says.
 */
export function groupAgents(instances, live, filter, groupFor = (n) => groupOf(instances[n]), labelOf = (g) => g) {
  const needle = String(filter || "").trim().toLowerCase();
  let names = Object.keys(instances || {});
  if (needle) names = names.filter((n) => n.toLowerCase().includes(needle) || shortName(n, instances[n]).toLowerCase().includes(needle));
  const groups = {};
  for (const n of names) (groups[groupFor(n)] ??= []).push(n);
  const order = (n) => STATUS_ORDER[(live[n] && live[n].status) || "stopped"] ?? 9;
  const team = (g) => g.charCodeAt(0) < 32;                     // a team's key (instance-nav TEAM_GROUP)
  return Object.keys(groups).sort((a, b) => (a === "Other" ? 1 : b === "Other" ? -1 : team(a) !== team(b) ? (team(a) ? -1 : 1) : labelOf(a).localeCompare(labelOf(b))))
    .map((g) => ({ group: g, names: groups[g].sort((a, b) => order(a) - order(b) || a.localeCompare(b)) }));
}

/**
 * The agent form's patch: only what changed against what the form showed. An override toggle "inherit" sends null
 * (the key is removed); the visibility baseline is what the picker showed, so a value it cannot show (a typo, read as
 * unset) is never rewritten by an unrelated edit (#1302).
 */
/** The agent's own Codex speed, as the picker shows it ("" when unset or not one AgEnD knows). */
export function codexSpeedOf(inst) {
  const v = inst && inst.backend_options && inst.backend_options.codex && inst.backend_options.codex.speed;
  return v === "fast" || v === "standard" ? v : "";
}
/** what is in effect for the three keys the page adds (types.ts: unset = 1 / the default's, else true / the default's, else false). */
export const boardCardsOf = (inst) => (Number.isInteger(inst && inst.board_cards_at_once) && inst.board_cards_at_once >= 1 ? inst.board_cards_at_once : 1);
/** M-4329: the agent's saved org-chart parent (`reports_to`), or null for none. */
export const reportsToOf = (inst) => (inst && typeof inst.reports_to === "string" && inst.reports_to ? inst.reports_to : null);
export const resumeWorkOf = (inst, defaults) => (typeof (inst && inst.resume_interrupted_work) === "boolean" ? inst.resume_interrupted_work : (defaults && typeof defaults.resume_interrupted_work === "boolean" ? defaults.resume_interrupted_work : true));
/** S-341 "Only AgEnD connectors": the agent's own, else the Fleet default's, else off (C23: an existing agent is off). */
export const onlyAgendConnectorsOf = (inst, defaults) => (typeof (inst && inst.only_agend_connectors) === "boolean" ? inst.only_agend_connectors : (defaults && typeof defaults.only_agend_connectors === "boolean" ? defaults.only_agend_connectors : false));
export const proxyReplyOf = (inst, defaults) => (typeof (inst && inst.mcp_proxy_reply) === "boolean" ? inst.mcp_proxy_reply : (defaults && typeof defaults.mcp_proxy_reply === "boolean" ? defaults.mcp_proxy_reply : false));
export function agentPatch(form, inst, defaults, visibilityBaseline, statusEmojisBaseline) {
  const hang = inst.hang_detector || {};
  const next = {
    backend: form.backend, model: form.model.trim() || null,
    working_directory: form.working_directory, channel_id: form.channel_id || undefined,
    description: form.description || undefined, systemPrompt: form.systemPrompt || undefined,
    // M-3522: null clears it (settings-instance-patch.ts removes the key); undefined would be dropped from the JSON body.
    operations: form.operations.trim() || null,
    tags: form.tags.length ? form.tags : undefined, general_topic: form.general_topic,
    auto_pause_after: form.inherit.auto_pause_after ? null : Number(form.auto_pause_after),
    hang_detector: { timeout_minutes: form.inherit.hang ? null : Number(form.hang) },
    agent_mode: form.inherit.agent_mode ? null : form.agent_mode,
    tool_set: form.inherit.tool_set ? null : form.tool_set,
    tool_progress: form.inherit.tool_progress ? null : form.tool_progress,
    cross_instance_visibility: form.inherit.cross_instance_visibility ? null : form.cross_instance_visibility,
    reply_completion_guard: form.inherit.reply_completion_guard ? null : form.reply_completion_guard,
    log_level: form.inherit.log_level ? null : form.log_level,
    lightweight: form.inherit.lightweight ? null : form.lightweight,
    model_failover: form.inherit.model_failover ? null : (form.model_failover.trim() ? [form.model_failover.trim()] : []),
    display_name: form.inherit.display_name ? null : form.display_name.trim(),
    status_emojis: form.status_emojis,
    dashboard: dashboardPatchValue(form.dashboard),
    office_access: separateChoice(form.dashboard.office),
    office_pack_access: separateChoice(form.dashboard.office_packs),
    scene_access: separateChoice(form.dashboard.scene),
    // the three keys the page never showed. Written only when changed from what is in effect (the server
    // accepts a value, not null, so a field left alone is never put into fleet.yaml).
    board_cards_at_once: form.board_cards_at_once === undefined ? boardCardsOf(inst) : Number(form.board_cards_at_once),
    resume_interrupted_work: form.resume_interrupted_work === undefined ? resumeWorkOf(inst, defaults) : form.resume_interrupted_work,
    mcp_proxy_reply: form.mcp_proxy_reply === undefined ? proxyReplyOf(inst, defaults) : form.mcp_proxy_reply,
    // S-340 (C7): the agent's own, off unless true; written only when changed.
    mcp_servers_in_hub_answers: form.mcp_servers_in_hub_answers === true,
    // M-4553: off unless true; written only when changed.
    reread_soul_after_compact: form.reread_soul_after_compact === true,
    only_agend_connectors: form.only_agend_connectors === undefined ? onlyAgendConnectorsOf(inst, defaults) : form.only_agend_connectors === true,
    // M-4329: the org-chart parent; null removes it. Ticking the General box clears it in the same write (General is a root).
    reports_to: form.general_topic === true ? null : form.reports_to === undefined ? reportsToOf(inst) : (form.reports_to || null),
  };
  return Object.assign(changedFields(next, {
    backend: inst.backend || defaults.backend || "claude-code",
    model: (inst.model && inst.model.trim()) || null,
    working_directory: inst.working_directory || "",
    channel_id: inst.channel_id || undefined,
    description: inst.description || undefined,
    systemPrompt: inst.systemPrompt || undefined,
    operations: (typeof inst.operations === "string" && inst.operations.trim()) || null,
    tags: inst.tags && inst.tags.length ? inst.tags : undefined,
    general_topic: !!inst.general_topic,
    auto_pause_after: hasOwn(inst, "auto_pause_after") ? inst.auto_pause_after : null,
    hang_detector: { timeout_minutes: hasOwn(hang, "timeout_minutes") ? hang.timeout_minutes : null },
    agent_mode: hasOwn(inst, "agent_mode") ? inst.agent_mode : null,
    tool_set: hasOwn(inst, "tool_set") ? inst.tool_set : null,
    tool_progress: hasOwn(inst, "tool_progress") ? inst.tool_progress : null,
    cross_instance_visibility: visibilityBaseline,
    reply_completion_guard: hasOwn(inst, "reply_completion_guard") ? inst.reply_completion_guard : null,
    log_level: hasOwn(inst, "log_level") ? inst.log_level : null,
    lightweight: hasOwn(inst, "lightweight") ? inst.lightweight : null,
    model_failover: hasOwn(inst, "model_failover") ? inst.model_failover : null,
    display_name: hasOwn(inst, "display_name") ? inst.display_name : null,
    status_emojis: statusEmojisBaseline,
    dashboard: dashboardPatchValue(dashboardForm(inst)),
    office_access: separateChoice(dashboardForm(inst).office),
    office_pack_access: separateChoice(dashboardForm(inst).office_packs),
    scene_access: separateChoice(dashboardForm(inst).scene),
    board_cards_at_once: boardCardsOf(inst),
    resume_interrupted_work: resumeWorkOf(inst, defaults),
    mcp_proxy_reply: proxyReplyOf(inst, defaults),
    mcp_servers_in_hub_answers: inst.mcp_servers_in_hub_answers === true,
    reread_soul_after_compact: inst.reread_soul_after_compact === true,
    only_agend_connectors: onlyAgendConnectorsOf(inst, defaults),
    reports_to: reportsToOf(inst),
  }), codexSpeedPatch(form, inst), executionModePatch(form, inst, defaults));
}
/** Whether the agent runs its tools without asking: its own `skipPermissions`, else the fleet default's, on unless it says false. */
const skipsPermissions = (inst, defaults) => (inst.skipPermissions ?? (defaults || {}).skipPermissions) !== false;
/**
 * #3731: how the agent runs. "tmux" is the default, so going back to it sends null (the key is removed from fleet.yaml),
 * never a written default; skipPermissions (the agent's own, else the fleet default's, on unless it says false) only matters to an ACP agent here and goes
 * with it, written as true or false (an unset one would follow the fleet default). Only what changed is named.
 */
function executionModePatch(form, inst, defaults) {
  const mode = form.cli_adapter === "acp" ? "acp" : null;
  const out = {};
  if (mode !== (inst.cli_adapter === "acp" ? "acp" : null)) out.cli_adapter = mode;
  if (mode === "acp" && (form.skipPermissions !== false) !== (skipsPermissions(inst, defaults))) out.skipPermissions = form.skipPermissions !== false;
  return out;
}
/**
 * M-2446: only the Codex speed key, merged per backend by the server (settings-instance-patch.ts), so the agent's other
 * backend options are kept; back to "" removes it (null). Nothing when it did not change.
 */
function codexSpeedPatch(form, inst) {
  const next = form.codex_speed || "";
  return next === codexSpeedOf(inst) ? {} : { backend_options: { codex: { speed: next || null } } };
}

/** The agent form's starting values (an override shows the inherited value while "inherit" is on). */
export function agentForm(inst, defaults, name = "") {
  const hang = inst.hang_detector || {};
  const inherit = (key) => !hasOwn(inst, key);
  return {
    backend: inst.backend || defaults.backend || "claude-code",
    model: inst.model || "", working_directory: inst.working_directory || "", channel_id: inst.channel_id || "",
    cli_adapter: inst.cli_adapter === "acp" ? "acp" : "tmux", skipPermissions: skipsPermissions(inst, defaults),
    description: inst.description || "", systemPrompt: inst.systemPrompt || "", operations: inst.operations || "", tags: [...(inst.tags || [])],
    general_topic: !!inst.general_topic,
    auto_pause_after: String(inst.auto_pause_after ?? defaults.auto_pause_after ?? 0),
    hang: String(hang.timeout_minutes ?? (defaults.hang_detector && defaults.hang_detector.timeout_minutes) ?? HANG_TIMEOUT_DEFAULT_MINUTES),
    agent_mode: inst.agent_mode || defaults.agent_mode || "mcp",
    // What the picker offers when the agent sets its own: a profile a person may choose (a General's inherited
    // `general` is shown while inheriting, but not offered to write back).
    tool_set: TOOL_SETS.includes(inst.tool_set) ? inst.tool_set : TOOL_SETS.includes(toolSetDefault(defaults, inst, name)) ? toolSetDefault(defaults, inst, name) : "worker",
    tool_progress: inst.tool_progress ?? defaults.tool_progress ?? "off",
    // #1302: a value the fleet does not know (a typo) is read as unset — the picker shows "full", as the old page did,
    // and the baseline is that same "full", so an unrelated edit never writes the typo back (the server refuses it).
    cross_instance_visibility: hasOwn(inst, "cross_instance_visibility")
      ? (VISIBILITY_MODES.includes(inst.cross_instance_visibility) ? inst.cross_instance_visibility : VISIBILITY_MODES[0])
      : visibilityDefault(defaults),
    reply_completion_guard: inst.reply_completion_guard ?? defaults.reply_completion_guard ?? true,
    log_level: inst.log_level || defaults.log_level || "info",
    lightweight: inst.lightweight ?? defaults.lightweight ?? false,
    model_failover: Array.isArray(inst.model_failover) ? (inst.model_failover[0] || "") : ((defaults.model_failover && defaults.model_failover[0]) || ""),
    display_name: inst.display_name ?? defaults.display_name ?? "",
    status_emojis: inst.status_emojis || null,
    dashboard: dashboardForm(inst),
    codex_speed: codexSpeedOf(inst),
    board_cards_at_once: String(boardCardsOf(inst)),
    resume_interrupted_work: resumeWorkOf(inst, defaults),
    mcp_proxy_reply: proxyReplyOf(inst, defaults),
    mcp_servers_in_hub_answers: inst.mcp_servers_in_hub_answers === true,
    reread_soul_after_compact: inst.reread_soul_after_compact === true,
    only_agend_connectors: onlyAgendConnectorsOf(inst, defaults),
    reports_to: reportsToOf(inst) || "",
    inherit: {
      auto_pause_after: inherit("auto_pause_after"), hang: !hasOwn(hang, "timeout_minutes"), agent_mode: inherit("agent_mode"),
      tool_set: inherit("tool_set"), tool_progress: inherit("tool_progress"), cross_instance_visibility: inherit("cross_instance_visibility"),
      reply_completion_guard: inherit("reply_completion_guard"), log_level: inherit("log_level"), lightweight: inherit("lightweight"),
      model_failover: inherit("model_failover"), display_name: inherit("display_name"),
    },
  };
}


/** Validation messages (keys of the settings namespace), or "" when the value is fine. */
export const nonNegative = (v) => (!Number.isFinite(Number(v)) || String(v).trim() === "" || Number(v) < 0 ? "mustNonNegative" : "");
export const positive = (v) => (!Number.isFinite(Number(v)) || String(v).trim() === "" || Number(v) <= 0 ? "mustPositive" : "");
export const nonNegativeInteger = (v) => (!Number.isInteger(Number(v)) || String(v).trim() === "" || Number(v) < 0 ? "nonnegativeInteger" : "");

/**
 * The confirmations an access change needs (#996): opening a locked connection, and locking one with nobody allowed
 * (which shuts everyone out). Keys of the settings namespace, in order.
 */
export function accessConfirmations(previousAccess, nextMode, nextUsers) {
  const previousMode = (previousAccess && previousAccess.mode) || "locked";
  const previousUsers = (previousAccess && previousAccess.allowed_users) || [];
  const out = [];
  if (previousMode !== "open" && nextMode === "open") out.push("confirmOpenAccess");
  if (nextMode === "locked" && nextUsers.length === 0 && (previousMode !== "locked" || previousUsers.length > 0)) out.push("confirmLockedEmpty");
  return out;
}

/**
 * #2054: whether a ClassicBot room copies web chat, as the fleet decides it (ClassicChannelManager's load +
 * classicWebEchoOn): an absent `web_echo` follows the fleet-wide `web.echo_to_channel` (default on); any other value
 * echoes only when it is `true` (a `null`, `0` or string reads as off, as the manager reads it).
 */
export const classicWebEchoEffective = (room, fleet) => (room?.web_echo === undefined ? fleet?.web?.echo_to_channel !== false : room.web_echo === true);

// ── Developer YAML: the config subset's writer and reader, exactly as settings.html had them (round-trip verified) ──
export function toYaml(value, indent = 0) {
  const pad = "  ".repeat(indent);
  const scalar = (v) => { if (v === null || v === undefined) return "null"; if (typeof v === "boolean" || typeof v === "number") return String(v); const s = String(v); if (s === "") return '""'; if (needsQuotes(s) || /[:#\[\]{}&*!|>'"%@`]/.test(s) || /^[\s-]/.test(s) || /\s$/.test(s) || s.includes("\n")) return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"'; return s; };
  if (Array.isArray(value)) { if (!value.length) return "[]"; return value.map(item => { if (item !== null && typeof item === "object") { const d = toYaml(item, indent + 1); const lines = d.split("\n"); return pad + "- " + lines[0].slice((indent + 1) * 2) + (lines.length > 1 ? "\n" + lines.slice(1).join("\n") : ""); } return pad + "- " + scalar(item); }).join("\n"); }
  if (value !== null && typeof value === "object") { const keys = Object.keys(value); if (!keys.length) return "{}"; return keys.map(k => { const v = value[k]; if (v !== null && typeof v === "object" && (Array.isArray(v) ? v.length : Object.keys(v).length)) return pad + k + ":\n" + toYaml(v, indent + 1); if (v !== null && typeof v === "object") return pad + k + ": " + (Array.isArray(v) ? "[]" : "{}"); return pad + k + ": " + scalar(v); }).join("\n"); }
  return pad + scalar(value);
}
// M-4386: the editor reads a value as fleet.yaml's loader does (js-yaml's core schema, long IDs kept as text), or refuses
// the edit: an ID it read differently would be written as a different ID. A bare integer of 16+ digits is a platform ID
// (a Discord snowflake) and stays its text. A form the loader reads as something this editor does not model (a date, an
// infinity, an unknown escape) throws an UnsupportedYaml before anything is staged.
export class UnsupportedYaml extends Error { constructor(value) { super(`unsupported YAML value: ${value}`); this.name = "UnsupportedYaml"; this.value = value; } }
const ESCAPES = { "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b", " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: " ", P: " " };
const HEX = { x: 2, u: 4, U: 8 };
function doubleQuoted(body, whole) {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') throw new UnsupportedYaml(whole);
    if (c !== "\\") { out += c; continue; }
    const e = body[++i];
    if (e !== undefined && Object.hasOwn(ESCAPES, e)) { out += ESCAPES[e]; continue; }
    const n = e !== undefined && HEX[e], hex = n ? body.slice(i + 1, i + 1 + n) : "";
    if (!n || !new RegExp(`^[0-9a-fA-F]{${n}}$`).test(hex)) throw new UnsupportedYaml(whole);
    out += String.fromCodePoint(parseInt(hex, 16)); i += n;
  }
  return out;
}
function unquote(s) {
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"')) return doubleQuoted(s.slice(1, -1), s);
  if (s.length > 1 && s.startsWith("'") && s.endsWith("'")) { const body = s.slice(1, -1); if (body.replace(/''/g, "").includes("'")) throw new UnsupportedYaml(s); return body.replace(/''/g, "'"); }
  return null;
}
// A plain (unquoted) value as js-yaml's core schema resolves it; UnsupportedYaml for a form this editor does not model.
function plain(s) {
  if (s === "" || s === "~" || /^(null|Null|NULL)$/.test(s)) return null;
  if (/^(true|True|TRUE)$/.test(s)) return true;
  if (/^(false|False|FALSE)$/.test(s)) return false;
  if (/^[-+]?\d{16,}$/.test(s)) return s.replace(/^\+/, "");
  if (/^[-+]?\d+$/.test(s)) return Number(s);
  const based = /^([-+]?)0([xob])([0-9a-fA-F]+)$/.exec(s);
  if (based) { const radix = { x: 16, o: 8, b: 2 }[based[2]], digits = based[3]; if (!new RegExp(radix === 16 ? "^[0-9a-fA-F]+$" : radix === 8 ? "^[0-7]+$" : "^[01]+$").test(digits)) throw new UnsupportedYaml(s); return (based[1] === "-" ? -1 : 1) * parseInt(digits, radix); }
  if (/^[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?$/.test(s)) return Number(s);
  if (/^[-+]?\.(inf|Inf|INF)$|^\.(nan|NaN|NAN)$/.test(s) || /^\d{4}-\d\d?-\d\d?/.test(s)) throw new UnsupportedYaml(s);
  return s;
}
/** Whether a string must be quoted to be read back as that same string. */
const needsQuotes = (s) => { try { return plain(s) !== s; } catch { return true; } };
// A flat flow list (`[a, "b", 3]`) is read item by item as YAML reads it (a trailing comma ends it, `[ ]` is empty, a quote
// escaped inside quotes stays in its item); anything else (an empty item, nesting, a tag, a flow mapping) is refused.
// YAML trims only spaces and tabs: a no-break space (or any other) around a value is part of it, as the loader keeps it.
const yt = (s) => s.replace(/^[ \t]+|[ \t]+$/g, "");
function flowItems(inner, whole) {
  const out = []; let cur = "", q = "";
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (q === '"' && c === "\\") { cur += c + (inner[i + 1] ?? ""); i++; }
    else if (q) { cur += c; if (c === q) q = ""; }
    else if (c === '"' || c === "'") { q = c; cur += c; }
    else if (c === ",") { out.push(yt(cur)); cur = ""; }
    else cur += c;
  }
  if (q || out.some((item) => item === "")) throw new UnsupportedYaml(whole);
  const last = yt(cur);
  if (last !== "") out.push(last);                              // `[a, b,]` ends at b; `[ ]` is empty
  if (out.some((item) => /^[\[{&*|>]/.test(item) || /^![^!]|^!!(?!int\s|str\s)/.test(item) || /^[^"'!].*:(\s|$)/.test(item))) throw new UnsupportedYaml(whole);
  return out;
}
function parseScalar(s) {
  s = yt(s);
  if (/^!!int\s/.test(s)) { const v = yt(s.slice(5)), text = unquote(v) ?? v, n = /^[-+]?\d+$/.test(text) || /^[-+]?0[xob]/.test(text) ? plain(text) : undefined; if (typeof n !== "number" && typeof n !== "string") throw new UnsupportedYaml(s); return n; }
  if (/^!!str\s/.test(s)) { const v = yt(s.slice(5)); return unquote(v) ?? v; }
  if (/^[!&*|>]/.test(s)) throw new UnsupportedYaml(s);
  const quoted = unquote(s); if (quoted !== null) return quoted;
  if (/^["']/.test(s)) throw new UnsupportedYaml(s);           // a quote that does not close
  if (s === "[]") return []; if (s === "{}") return {};
  if (s.startsWith("[") && s.endsWith("]")) { if (/[\[\]{}]/.test(s.slice(1, -1))) throw new UnsupportedYaml(s); return flowItems(s.slice(1, -1), s).map(parseScalar); }
  if (s.startsWith("{") || s.startsWith("[")) throw new UnsupportedYaml(s);
  return plain(s);
}
export function fromYaml(text) {
  const lines = [];
  for (const raw of text.replace(/\r/g, "").split("\n")) { let inS = false, inD = false, out = ""; for (let i = 0; i < raw.length; i++) { const c = raw[i]; if (c === "\\" && inD) { out += c + (raw[i + 1] ?? ""); i++; continue; } if (c === "'" && !inD) inS = !inS; else if (c === '"' && !inS) inD = !inD; else if (c === "#" && !inS && !inD && (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")) break; out += c; } if (yt(out) === "") continue; lines.push({ indent: out.match(/^ */)[0].length, text: yt(out) }); }
  let pos = 0;
  function block() { if (pos >= lines.length) return null; const first = lines[pos]; if (first.text.startsWith("- ")) { const arr = []; while (pos < lines.length && lines[pos].indent === first.indent && lines[pos].text.startsWith("- ")) { const at = lines[pos].indent, rest = lines[pos].text.slice(2); if (rest.includes(":") && !/^".*"$/.test(rest) && !rest.startsWith("[") && !rest.startsWith("{")) { lines[pos] = { indent: at + 2, text: rest }; arr.push(map(at + 2)); } else { arr.push(parseScalar(rest)); pos++; } } return arr; } return map(first.indent); }
  function map(indent) { const obj = {}; while (pos < lines.length && lines[pos].indent === indent) { const line = lines[pos].text, ci = line.indexOf(":"); if (ci < 0) throw new UnsupportedYaml(line); const key = yt(line.slice(0, ci)), val = yt(line.slice(ci + 1)); if (val === "") { pos++; if (pos < lines.length && lines[pos].indent > indent) obj[key] = block(); else obj[key] = null; } else { obj[key] = parseScalar(val); pos++; } } return obj; }
  // M-4386: a document read only in part (a continuation line, an indent this reader does not follow) is refused: the
  // rest of it would silently not be written.
  const value = block();
  if (pos < lines.length) throw new UnsupportedYaml(lines[pos].text);
  return value;
}

/** The fleet model the Developer view shows and edits. */
export const fleetModel = (fleet) => ({
  ...(fleet.channels ? { channels: fleet.channels } : fleet.channel ? { channel: fleet.channel } : {}),
  defaults: fleet.defaults || {}, instances: fleet.instances || {},
});

/** The same value, whatever the order of its keys (a YAML edit may reorder them). */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v === undefined ? null : v);
}
export const sameConfig = (a, b) => canon(a) === canon(b);

/** #5051: one write for an agent. A PATCH keeps a key it leaves out, so a removed parent is cleared explicitly. */
function wholeBody(cfg, previous) {
  if (!previous || typeof previous !== "object" || !cfg || typeof cfg !== "object" || Array.isArray(cfg)) return cfg;
  const { reports_to, ...fields } = cfg, { reports_to: previousParent, ...previousFields } = previous;
  if (reports_to === previousParent) return cfg;
  const reporting = { reports_to: reports_to === undefined ? null : reports_to };
  // A reporting-only change stays a reporting-only write (it takes effect now, with no restart).
  return sameConfig(fields, previousFields) ? reporting : { ...cfg, ...reporting };
}

/**
 * #5051: the fleet validator's reporting rules, for the edited model as a whole: each parent is another agent in it,
 * General has none, and no chain loops.
 */
function validReportingGraph(instances) {
  const parents = new Map();
  for (const [n, cfg] of Object.entries(instances)) {
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) || cfg.reports_to === undefined) continue;
    const parent = cfg.reports_to;
    const general = cfg.general_topic === true || (n === "general" && cfg.general_topic !== false);
    if (typeof parent !== "string" || !parent.trim() || parent === n || general || !Object.hasOwn(instances, parent)) return false;
    parents.set(n, parent);
  }
  for (const start of parents.keys()) {
    const seen = new Set();
    for (let n = start; n !== undefined; n = parents.get(n)) { if (seen.has(n)) return false; seen.add(n); }
  }
  return true;
}

/**
 * The requests an edited full model makes — only for what it changes against the configuration it was edited from
 * (#1408 step 5: an unchanged section is not written again): defaults, channels, then each instance added, changed
 * or removed.
 */
export function fullModelRequests(model, current) {
  const out = [];
  const fleet = current || {};
  if (model.defaults && !sameConfig(model.defaults, fleet.defaults || {})) out.push({ method: "PUT", url: "/api/settings/fleet/defaults", body: model.defaults });
  const chs = model.channels || (model.channel ? [model.channel] : null);
  if (chs && !sameConfig(chs, channelsOf(fleet))) out.push({ method: "PUT", url: "/api/settings/fleet/channels", body: chs });
  if (model.instances && typeof model.instances === "object") {
    const cur = fleet.instances || {};
    const url = (n) => `/api/settings/fleet/instances/${encodeURIComponent(n)}`;
    // #5051 review: the writes apply one by one, stop at the first refusal, and each must leave a valid fleet. For a final
    // graph that is valid, no parent is ever cleared ahead of its replacement: an existing agent whose parent changes gets
    // one write with its changed fields and its final parent together (they may be valid only together, e.g. becoming
    // General while losing its parent). Those writes, and a new agent's parent, go in the final graph's order, roots
    // first, over every edge, changed or not, after the new agents exist, so no intermediate graph has a cycle or an
    // unknown parent, and a refusal anywhere leaves every agent not yet written on its old parent. Agents removed go last.
    // An edit the fleet will refuse is written whole, so the refusal keeps the old parent.
    const valid = validReportingGraph(model.instances);
    const ordered = new Map();
    for (const [n, cfg] of Object.entries(model.instances)) {
      if (cur[n] && sameConfig(cfg, cur[n])) continue;
      if (!valid || !cfg || typeof cfg !== "object" || Array.isArray(cfg)) { out.push({ method: cur[n] ? "PATCH" : "POST", url: url(n), body: wholeBody(cfg, cur[n]) }); continue; }
      const { reports_to, ...fields } = cfg;
      const previous = cur[n] && typeof cur[n] === "object" ? cur[n] : {};
      if (!cur[n]) { out.push({ method: "POST", url: url(n), body: fields }); if (reports_to !== undefined) ordered.set(n, { reports_to }); continue; }
      if (reports_to === previous.reports_to) { out.push({ method: "PATCH", url: url(n), body: cfg }); continue; }
      ordered.set(n, wholeBody(cfg, previous));
    }
    const placed = new Set();
    const place = (n) => {
      if (placed.has(n)) return;
      placed.add(n);
      const parent = model.instances[n]?.reports_to;
      if (typeof parent === "string" && Object.hasOwn(model.instances, parent)) place(parent);
      if (ordered.has(n)) out.push({ method: "PATCH", url: url(n), body: ordered.get(n) });
    };
    for (const n of ordered.keys()) place(n);
    for (const n of Object.keys(cur)) if (!(n in model.instances)) out.push({ method: "DELETE", url: url(n) });
  }
  return out;
}

/**
 * #1519 P6 (design §5.6): one connection's own state, from its own metadata (GET /api/settings/connections) — not the
 * fleet's. { key, cls, bot }: key names the settings string, cls the dot ("ok" | "warn" | "bad" | "off"), bot its @name.
 * In order: no fleet answering, no token, a named problem, then the adapter's own status.
 */
export function connectionState(meta, fleetUp) {
  const m = meta || {};
  if (!fleetUp) return { key: "problem", cls: "bad" };
  if (m.token_present === false) return { key: "connTokenMissing", cls: "bad" };
  if (m.problem === "missing_intent") return { key: "discordMissingIntent", cls: "bad" };
  if (m.problem === "rejected") return { key: "connRejected", cls: "bad" };
  const bot = m.identity && m.identity.username ? `@${String(m.identity.username).replace(/^@/, "")}` : "";
  switch (m.status) {
    case "connected": return { key: bot ? "connConnectedAs" : "connected", cls: "ok", bot };
    case "retrying": return { key: "connReconnecting", cls: "warn" };
    case "starting": return { key: "connStarting", cls: "warn" };
    case "failed": return { key: "connFailed", cls: "bad" };
    default: return { key: "connNotRunning", cls: "off" };
  }
}
