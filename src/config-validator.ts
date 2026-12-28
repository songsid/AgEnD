import { AGENT_CPU_PRIORITIES } from "./agent-priority.js";
import { monitoringProblem } from "./host-monitoring-config.js";
import { t } from "./locale.js";
import { quotaNoticeProblem } from "./quota-notice-config.js";
import { publicLinkModeProblem, publicLinkNamedHostname, publicLinkPatchShape } from "./public-web-link.js";
import { generalNames, isWebOnlyFleetConfig } from "./web-only-fleet.js";
import { adaptersWithoutGeneral, type ChannelLike } from "./platform-general.js";
import { PROMPT_CACHE_TTLS, validateProvider } from "./backend/types.js";
import { CODEX_SPEEDS, isCodexSpeed } from "./backend/codex-speed.js";
import { DELIVERY_WORKER_MODES, type WebConfig } from "./types.js";
import { credentialHomeSpec, resolveCredentialProfile } from "./backend/credential-profile.js";
import { STATUS_EMOJI_CONFIG_KEYS, statusEmojiProblem, type StatusEmojiKey } from "./status-emojis.js";
import { hostnameOf } from "./web-host-guard.js";
import { mbText, PUBLIC_LINK_MAX_FILE_BYTES, UPLOAD_LIMITS, UPLOAD_MB_RANGE } from "./web-upload.js";
import { previewOriginProblem } from "./web-preview.js";
import { DEFAULT_SESSION_POLICY, GUEST_SESSION_BOUNDS, GUEST_SESSION_POLICY, LOCAL_SESSION_HOURS, PUBLIC_LINK_SESSION_BOUNDS } from "./web-session.js";
import { effectiveAppearanceLimits } from "./web-appearance-limits.js";
import { VERIFIED_SESSION_HOURS } from "./authority/web-authority.js";
import { existsSync } from "node:fs";
import { isUnsupportedHomeRef, resolveFileRefPath, systemPromptParts } from "./prompt-file-ref.js";
import { OPERATIONS_MAX_CHARS } from "./instructions.js";
import { isRemovedBackend, removedBackendMessage } from "./backend/removed.js";
import { CROSS_INSTANCE_VISIBILITY_MODES, isCrossInstanceVisibility } from "./cross-instance-notice.js";
import { dashboardAccessProblem } from "./dashboard-permissions.js";
import { validWindowsAgentId, validWindowsDirectory } from "./windows-cli-worker.js";
import { isNativeProviderId, nativeProvider } from "./windows-cli-providers.js";
import { linuxMode, linuxSelection } from "./linux-runtime-config.js";
import { acpAccountProblem, cliAdapterProblem, runtimeProblem, windowsAdapterProblem } from "./adapters/config.js";
import { updatesProblems } from "./update-settings.js";
import { connectorConfigProblems } from "./connector-registry.js";
import { reportingLines } from "./reporting-lines.js";
import { generalByName } from "./general-instance.js";

/**
 * Shared config validation for fleet.yaml and classicBot.yaml.
 *
 * Pure functions with no fleet-manager / filesystem dependencies so both the
 * CLI (`agend validate`) and the Settings API can import them. `errors` block a
 * write (they break the fleet); `warnings` are advisory (write is allowed).
 */

export interface ValidationIssue {
  path: string;
  message: string;
}

/** Every key `web:` takes (WebConfig, checked both ways at compile time): anything else is a typo or a guess, ignored. */
const WEB_KEYS = ["dashboard_preview", "experimental", "public_link", "echo_to_channel", "usage_panel", "usage_report_on_public_link", "log_tab", "log_thinking", "provider_secrets", "allowed_hosts", "view_access",
  "notify_login", "notice_delivery", "session", "preview", "preview_port", "preview_origin", "preview_on_public_link", "preview_cdn", "themes", "appearance", "upload_max_file_mb", "upload_max_total_mb", "guests", "verified_authority", "search", "chat_archive", "office_share", "page_share", "office_levels", "login_qr", "chat_copy"] as const satisfies ReadonlyArray<keyof WebConfig>;
const WEB_KEYS_COMPLETE: Exclude<keyof WebConfig, typeof WEB_KEYS[number]> extends never ? true : never = true;
void WEB_KEYS_COMPLETE;

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

/** Backends the factory can instantiate (keep in sync with backend/factory.ts). */
export const KNOWN_BACKENDS = ["claude-code", "codex", "opencode", "opencode2", "kiro-cli", "antigravity", "grok", "muse", "mock"];

/**
 * The error for a backend field: a removed backend names its replacement (#1280); anything else unknown lists the
 * known ones. `inheritsWhenEmpty`: ClassicBot reads its backends with `||` (ClassicChannelManager.getBackend), so
 * an empty string or null there means "inherit", not an unknown backend.
 */
function backendProblem(value: unknown, instance?: string, inheritsWhenEmpty = false): string | null {
  if (value === undefined) return null;
  if (inheritsWhenEmpty && (value === null || value === "")) return null;
  if (typeof value === "string" && isRemovedBackend(value)) return removedBackendMessage(value, instance);
  if (typeof value !== "string" || !KNOWN_BACKENDS.includes(value)) return `unknown backend "${String(value)}" (known: ${KNOWN_BACKENDS.join(", ")})`;
  return null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every value is a non-empty string or a number (Telegram/Discord ids). */
function isIdArray(v: unknown): boolean {
  return Array.isArray(v) && v.every(x => (typeof x === "string" && x.length > 0) || typeof x === "number");
}

/** The adapter id used to bind instances: explicit `id`, else `type`. */
function channelIdOf(ch: Record<string, unknown>): string | undefined {
  const id = ch.id ?? ch.type;
  return typeof id === "string" && id ? id : undefined;
}

/**
 * `rooms`: the ClassicBot rooms' instance names (#2667) — a guest grant or list may name one. Callers that know them pass
 * them (the running fleet's, or classicBot.yaml's: readClassicRoomNames); without them a room's name warns as unknown.
 */
export function validateFleetConfig(config: unknown, opts: { rooms?: Iterable<string> } = {}): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const err = (path: string, message: string) => errors.push({ path, message });
  const warn = (path: string, message: string) => warnings.push({ path, message });

  /**
   * #1314: a `file:` ref in systemPrompt/workflow that names no file under the instance's working directory. A
   * warning, not an error: the file may be created later. Only paths are named, never contents.
   */
  const warnUnresolvedPromptFiles = (inst: Record<string, unknown>, path: string, defaults: Record<string, unknown>): void => {
    if (typeof inst.working_directory !== "string" || !inst.working_directory) return;
    // The effective value: the instance's own wins, else the fleet default — what the daemon is given after merge.
    const effective = (key: "systemPrompt" | "workflow") =>
      inst[key] !== undefined ? { value: inst[key], inherited: false } : { value: defaults[key], inherited: defaults[key] !== undefined };
    const refs: Array<[string, string, boolean]> = [];
    const sp = effective("systemPrompt");
    if (typeof sp.value === "string") {
      for (const part of systemPromptParts(sp.value)) if (part.startsWith("file:")) refs.push(["systemPrompt", part.slice(5), sp.inherited]);
    }
    const wf = effective("workflow");
    if (typeof wf.value === "string" && wf.value.startsWith("file:")) refs.push(["workflow", wf.value.slice(5), wf.inherited]);
    for (const [field, ref, inherited] of refs) {
      const from = inherited ? " (from defaults)" : "";
      if (isUnsupportedHomeRef(ref)) {
        warn(`${path}.${field}`, `file: "${ref.trim()}"${from} — ~user paths are not supported; use ~/ or an absolute path`);
        continue;
      }
      const resolved = resolveFileRefPath(ref, inst.working_directory);
      if (!existsSync(resolved)) {
        warn(`${path}.${field}`, `file: "${ref.trim()}"${from} is not at ${resolved} — a relative path is under the instance's working_directory (until 2.2, AgEnD still falls back to the fleet's directory)`);
      }
    }
  };
  const validateAutoPause = (value: unknown, path: string) => {
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
      err(path, "must be a non-negative finite number of minutes (0 disables auto-pause)");
    }
  };
  const validateDeliveryWorker = (value: unknown, path: string) => {
    if (value !== undefined && !(typeof value === "string" && (DELIVERY_WORKER_MODES as readonly string[]).includes(value))) {
      err(path, `must be one of ${DELIVERY_WORKER_MODES.join(", ")}`);
    }
  };
  /**
   * #1005: a malformed map is an error; an unusable emoji is only a warning,
   * because at runtime that key falls back to the default (it never fails a
   * reaction). `platforms`: the channel types the value will be used on.
   */
  const validateStatusEmojis = (value: unknown, path: string, platforms: Array<string | undefined>) => {
    if (value === undefined) return;
    if (!isObj(value)) { err(path, `must be a mapping of ${STATUS_EMOJI_CONFIG_KEYS.join(", ")}`); return; }
    for (const [key, v] of Object.entries(value)) {
      if (!STATUS_EMOJI_CONFIG_KEYS.includes(key as StatusEmojiKey)) {
        warn(`${path}.${key}`, `unknown status (known: ${STATUS_EMOJI_CONFIG_KEYS.join(", ")}) — ignored`);
        continue;
      }
      if (typeof v !== "string") { err(`${path}.${key}`, "must be an emoji string"); continue; }
      for (const platform of new Set(platforms)) {
        const problem = statusEmojiProblem(platform, key as StatusEmojiKey, v);
        if (problem) { warn(`${path}.${key}`, `${problem} — the default is used instead`); break; }
      }
    }
  };
  const validateInstanceOptions = (value: Record<string, unknown>, path: string) => {
    if (value.quota_notice !== undefined) { const problem = quotaNoticeProblem(value.quota_notice, path === "defaults"); if (problem) err(`${path}.quota_notice`, problem); }
    if (value.resume_interrupted_work !== undefined && typeof value.resume_interrupted_work !== "boolean") err(`${path}.resume_interrupted_work`, "must be a boolean");
    // `v3` is refused rather than merely undocumented. Measured on kiro-cli
    // 2.23.0: `--v3` stops at two dialogs AgEnD does not answer — a config
    // migration prompt, then a trust screen whose default option is "No,
    // exit" — so the instance never reaches a prompt. Past those, the busy
    // pattern does not match v3's working line either, so a working instance
    // reads as idle. A value that can be written but cannot start looks like
    // AgEnD is broken; failing here says what is actually wrong. See #849.
    if (value.kiro_ui === "v3") {
      err(`${path}.kiro_ui`, "v3 is not supported yet: it stops at startup dialogs AgEnD cannot answer, and its working state reads as idle (see #849). Use legacy or tui.");
    } else if (value.kiro_ui !== undefined && !["legacy", "tui"].includes(String(value.kiro_ui))) {
      err(`${path}.kiro_ui`, "must be legacy or tui");
    }
    if (value.cpu_priority !== undefined && !(AGENT_CPU_PRIORITIES as readonly unknown[]).includes(value.cpu_priority)) err(`${path}.cpu_priority`, "must be low or normal");
    if (value.agent_mode !== undefined && value.agent_mode !== "mcp" && value.agent_mode !== "cli") err(`${path}.agent_mode`, "must be mcp or cli");
    // `general` stays out on purpose: it is an identity, assigned from
    // `general_topic`, not a profile anyone picks. Everything else that a
    // refusal or a migration notice tells someone to write has to validate,
    // or the only widening that passes is `full` — which is where #804 came
    // from.
    if (value.tool_set !== undefined && !["full", "coordinator", "worker", "standard", "minimal"].includes(String(value.tool_set))) err(`${path}.tool_set`, "must be full, coordinator, worker, standard, or minimal");
    if (value.log_level !== undefined && !["trace", "debug", "info", "warn", "error"].includes(String(value.log_level))) err(`${path}.log_level`, "must be trace, debug, info, warn, or error");
    if (value.lightweight !== undefined && typeof value.lightweight !== "boolean") err(`${path}.lightweight`, "must be a boolean");
    if (value.display_name !== undefined && typeof value.display_name !== "string") err(`${path}.display_name`, "must be a string");
    // M-3522: the "Owner and routine operations" text — context for the model, so only its shape is checked.
    if (value.operations !== undefined && typeof value.operations !== "string") err(`${path}.operations`, "must be a string");
    else if (typeof value.operations === "string" && value.operations.length > OPERATIONS_MAX_CHARS) err(`${path}.operations`, `must be at most ${OPERATIONS_MAX_CHARS} characters`);
    if (value.model_failover !== undefined && (!Array.isArray(value.model_failover) || !value.model_failover.every(v => typeof v === "string" && v.length > 0))) err(`${path}.model_failover`, "must be a list of non-empty model names");
    if (value.backend_options !== undefined) {
      if (!isObj(value.backend_options)) {
        err(`${path}.backend_options`, "must be a mapping keyed by backend name");
      } else {
        for (const [backendName, settings] of Object.entries(value.backend_options)) {
          const optionPath = `${path}.backend_options.${backendName}`;
          if (!KNOWN_BACKENDS.includes(backendName)) {
            warn(optionPath, "unknown backend namespace — option will be ignored");
            continue;
          }
          if (!isObj(settings)) {
            err(optionPath, "must be a mapping");
            continue;
          }
          if (settings.credential_profile !== undefined) {
            // Validated here, not only at launch: Settings and General write
            // this, and a bad value should be refused where it is entered
            // rather than surface as a failed spawn minutes later. A number or
            // a boolean must not become a directory name via String().
            if (typeof settings.credential_profile !== "string") {
              err(`${optionPath}.credential_profile`, "must be a string");
            } else {
              try {
                resolveCredentialProfile({ credential_profile: settings.credential_profile });
              } catch (error) {
                err(`${optionPath}.credential_profile`, error instanceof Error ? error.message : String(error));
              }
              if (!credentialHomeSpec(backendName)) {
                warn(`${optionPath}.credential_profile`,
                  `${backendName} has no credential home yet — the profile will be ignored`);
              }
            }
          }
          // #2010: opt-in Claude prompt-cache TTL ("1h" | "5m"); unset leaves the CLI's own choice.
          if (backendName === "claude-code" && settings.prompt_cache_ttl !== undefined && !PROMPT_CACHE_TTLS.includes(settings.prompt_cache_ttl as never)) {
            err(`${optionPath}.prompt_cache_ttl`, `must be one of: ${PROMPT_CACHE_TTLS.join(", ")}`);
          }
          // M-2446: Codex speed, allow-listed (codex itself silently drops an unknown tier).
          if (backendName === "codex" && settings.speed !== undefined && !isCodexSpeed(settings.speed)) {
            err(`${optionPath}.speed`, `must be one of: ${CODEX_SPEEDS.join(", ")}`);
          }
          if (backendName === "codex" && settings.provider !== undefined) {
            if (typeof settings.provider !== "string") {
              err(`${optionPath}.provider`, "must be a string");
            } else {
              try {
                validateProvider(settings.provider);
              } catch (error) {
                err(`${optionPath}.provider`, error instanceof Error ? error.message : String(error));
              }
            }
          }
        }
      }
    }
    if (value.progress_min_elapsed !== undefined) {
      const v = value.progress_min_elapsed;
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
        err(`${path}.progress_min_elapsed`, "must be a non-negative number of seconds");
      }
    }
    if (value.tool_progress !== undefined && !["off", "standard", "verbose"].includes(String(value.tool_progress))) {
      err(`${path}.tool_progress`, "must be off, standard, or verbose");
    }
    if (value.reply_triggers !== undefined && typeof value.reply_triggers !== "boolean") {
      err(`${path}.reply_triggers`, "must be a boolean");
    }
    if (value.reply_completion_guard !== undefined && typeof value.reply_completion_guard !== "boolean") {
      err(`${path}.reply_completion_guard`, "must be a boolean");
    }
    if (value.cross_instance_visibility !== undefined && !isCrossInstanceVisibility(value.cross_instance_visibility)) {
      err(`${path}.cross_instance_visibility`, `must be one of: ${CROSS_INSTANCE_VISIBILITY_MODES.join(", ")}`);
    }
    if (value.board_cards_at_once !== undefined && !(Number.isInteger(value.board_cards_at_once) && (value.board_cards_at_once as number) >= 1)) {
      err(`${path}.board_cards_at_once`, "must be a whole number of at least 1");
    }
    if (value.reread_soul_after_compact !== undefined && typeof value.reread_soul_after_compact !== "boolean") {
      err(`${path}.reread_soul_after_compact`, "must be a boolean");
    }
    if (value.office_access !== undefined && value.office_access !== null && typeof value.office_access !== "boolean") err(`${path}.office_access`, "must be a boolean");
    if (value.office_pack_access !== undefined && value.office_pack_access !== null && typeof value.office_pack_access !== "boolean") err(`${path}.office_pack_access`, "must be a boolean");
    if (value.scene_access !== undefined && value.scene_access !== null && typeof value.scene_access !== "boolean") err(`${path}.scene_access`, "must be a boolean");
    const dashboardProblem = dashboardAccessProblem(value.dashboard);
    if (dashboardProblem) err(`${path}.dashboard`, dashboardProblem);

    // #1296: context rotation was removed. max_age_hours and grace_period_ms
    // are retained in the schema for backwards compatibility but have no effect.
    // They are no longer in DEFAULT_INSTANCE_CONFIG, so loadFleetConfig never
    // fills them into a normalized config — they only appear when the user
    // explicitly writes them.
    if (isObj(value.context_guardian)) {
      const cg = value.context_guardian as Record<string, unknown>;
      if (cg.max_age_hours !== undefined) {
        warn(`${path}.context_guardian.max_age_hours`, "no effect; context rotation was removed");
      }
      if (cg.grace_period_ms !== undefined) {
        warn(`${path}.context_guardian.grace_period_ms`, "no effect; context rotation was removed");
      }
    }

    if (value.effort !== undefined) {
      const e = value.effort;
      if (typeof e !== "string" || !/^(low|medium|high|xhigh|max)$/.test(e.trim().toLowerCase())) {
        err(`${path}.effort`, "must be one of: low, medium, high, xhigh, max");
      }
    }

    if (value.hang_detector !== undefined) {
      if (!isObj(value.hang_detector)) err(`${path}.hang_detector`, "must be a mapping");
      else {
        if (value.hang_detector.enabled !== undefined && typeof value.hang_detector.enabled !== "boolean") err(`${path}.hang_detector.enabled`, "must be a boolean");
        const timeout = value.hang_detector.timeout_minutes;
        if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0)) err(`${path}.hang_detector.timeout_minutes`, "must be a positive finite number");
      }
    }
    if (value.terminal !== undefined) {
      if (!isObj(value.terminal)) {
        err(`${path}.terminal`, "must be a mapping");
      } else {
        if (value.terminal.enabled !== undefined && typeof value.terminal.enabled !== "boolean") {
          err(`${path}.terminal.enabled`, "must be a boolean");
        }
        const columns = value.terminal.columns;
        if (columns !== undefined && (!Number.isInteger(columns) || (columns as number) < 80 || (columns as number) > 300)) {
          err(`${path}.terminal.columns`, "must be an integer from 80 to 300 (narrower panes can break TUI prompt detection)");
        }
        const rows = value.terminal.rows;
        if (rows !== undefined && (!Number.isInteger(rows) || (rows as number) < 24 || (rows as number) > 120)) {
          err(`${path}.terminal.rows`, "must be an integer from 24 to 120");
        }
      }
    }
  };

  if (!isObj(config)) {
    return { valid: false, errors: [{ path: "", message: "config must be a mapping" }], warnings: [] };
  }

  // ── Channels ──────────────────────────────────────────────
  // `channels: []` (multi) takes precedence; the legacy singular `channel:` is
  // used ONLY when `channels` is absent (matching fleet-manager's
  // `channels ?? [channel]`). Counting both would double-count a shared id and
  // wrongly flag a "duplicate channel id".
  const channelList: Record<string, unknown>[] = [];
  const usingChannels = Array.isArray(config.channels);
  if (usingChannels) {
    (config.channels as unknown[]).forEach((ch, i) => {
      if (!isObj(ch)) { err(`channels[${i}]`, "must be a mapping"); return; }
      channelList.push(ch);
    });
    if (config.channel !== undefined) warn("channel", "both `channel` (deprecated) and `channels` are set — `channel` is ignored");
  } else if (config.channels !== undefined) {
    err("channels", "must be a list");
  } else if (isObj(config.channel)) {
    channelList.push(config.channel);
  } else if (config.channel !== undefined) {
    err("channel", "must be a mapping");
  }

  if (channelList.length === 0) {
    warn("channels", "no channel configured — the fleet has no Telegram/Discord adapter");
  }

  const channelIds = new Set<string>();
  const channelTypes = new Map<string, string>();
  // #1231: one bot token is one bot. Two connections on it both receive every
  // Discord interaction and race to acknowledge it (the loser's is refused);
  // two Telegram pollers on it fight over getUpdates.
  const tokenOwners = new Map<string, string>();
  const multi = channelList.length > 1;
  channelList.forEach((ch, i) => {
    const at = Array.isArray(config.channels) && i < config.channels.length ? `channels[${i}]` : "channel";
    if (isObj(ch.options) && ch.options.topic_probe !== undefined) {
      if (ch.type !== "telegram") {
        warn(`${at}.options.topic_probe`, "only Telegram honours topic_probe — Discord always probes passively on the periodic scan");
      } else if (ch.options.topic_probe !== "periodic" && ch.options.topic_probe !== "on-demand") {
        err(`${at}.options.topic_probe`, 'must be "on-demand" (default) or "periodic"');
      }
    }
    if (typeof ch.type !== "string" || !ch.type) err(`${at}.type`, "required (e.g. \"telegram\" or \"discord\")");
    if (typeof ch.bot_token_env !== "string" || !ch.bot_token_env) err(`${at}.bot_token_env`, "required — the env var holding the bot token");
    // With multiple channels an explicit id is needed to disambiguate bindings.
    if (multi && (ch.id === undefined || ch.id === null || ch.id === "")) {
      warn(`${at}.id`, "multiple channels present — set a unique `id` so instances can bind to this adapter");
    }
    const cid = channelIdOf(ch);
    if (cid) {
      if (channelIds.has(cid)) err(`${at}.id`, `duplicate channel id "${cid}"`);
      channelIds.add(cid);
    }
    if (isObj(ch.options)) validateStatusEmojis(ch.options.status_emojis, `${at}.options.status_emojis`, [typeof ch.type === "string" ? ch.type : undefined]);
    // #1226: the sticker sets list_stickers shows on Telegram when no set is named.
    if (isObj(ch.options) && ch.options.sticker_sets !== undefined) {
      const sets = ch.options.sticker_sets;
      if (ch.type !== "telegram") {
        warn(`${at}.options.sticker_sets`, "only Telegram has sticker sets — Discord lists the channel's server's stickers");
      } else if (!Array.isArray(sets) || sets.some(x => typeof x !== "string" || !/^[A-Za-z0-9_]{1,64}$/.test(x))) {
        err(`${at}.options.sticker_sets`, "must be a list of sticker set names (the <name> in t.me/addstickers/<name>)");
      }
    }
    if (typeof ch.bot_token_env === "string" && ch.bot_token_env) {
      const value = process.env[ch.bot_token_env];
      const key = value ? `value:${value}` : `env:${ch.bot_token_env}`;
      const first = tokenOwners.get(key);
      if (first) {
        warn(`${at}.bot_token_env`, `the same bot token as ${first} — both connections would receive and race to handle the same events; give each connection its own bot`);
      } else {
        tokenOwners.set(key, at);
      }
    }
    if (cid && typeof ch.type === "string") channelTypes.set(cid, ch.type);
    if (isObj(ch.access) && ch.access.allowed_users !== undefined && !isIdArray(ch.access.allowed_users)) {
      err(`${at}.access.allowed_users`, "must be an array of strings/numbers");
    }
    if (isObj(ch.access) && ch.access.mode !== undefined && !["open", "locked", "pairing"].includes(String(ch.access.mode))) {
      err(`${at}.access.mode`, "must be open, locked, or pairing");
    }
    if (isObj(ch.access) && ch.access.mode === "locked"
      && (ch.access.allowed_users === undefined || (Array.isArray(ch.access.allowed_users) && ch.access.allowed_users.length === 0))) {
      warn(`${at}.access.allowed_users`, "locked access has no allowed users — add an administrator to avoid lockout");
    }
  });

  if (config.fleet_label !== undefined && (typeof config.fleet_label !== "string" || !config.fleet_label.trim())) {
    err("fleet_label", "must be a non-empty string");
  }

  // ── Web UI ────────────────────────────────────────────────
  // #1306: the preview listener defaults to health_port + 1, which does not exist above 65535.
  if (config.health_port === 65535 && !(isObj(config.web) && (config.web.preview === false || config.web.preview_port !== undefined))) {
    warn("web.preview_port", "health_port is 65535, so there is no default preview port (health_port + 1) — set web.preview_port, or previews are off");
  }
  // M-2255: Settings → Runtime's two switches (off by default; the environment can override them).
  if (config.runtimes !== undefined && !isObj(config.runtimes)) {
    err("runtimes", "must be a mapping");
  } else if (isObj(config.runtimes)) {
    for (const key of Object.keys(config.runtimes)) {
      const value = (config.runtimes as Record<string, unknown>)[key];
      if (key === "max_agents_per_machine") {
        if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 16) err("runtimes.max_agents_per_machine", "must be a whole number from 1 to 16");
      } else if (key !== "windows_cli" && key !== "remote_runtime") err(`runtimes.${key}`, "unknown key (windows_cli, remote_runtime, max_agents_per_machine)");
      else if (typeof value !== "boolean") err(`runtimes.${key}`, "must be a boolean");
    }
  }
  if (config.monitoring !== undefined) {
    const problem = monitoringProblem(config.monitoring);
    if (problem) err("monitoring", problem);
  }
  for (const problem of updatesProblems((config as { updates?: unknown }).updates)) err(problem.path, problem.message);
  // S-338: AgEnD connectors — the server registry and every selection of it.
  for (const problem of connectorConfigProblems(config)) (problem.warning ? warn : err)(problem.path, problem.message);
  if (config.needs_you !== undefined && !isObj(config.needs_you)) {
    err("needs_you", "must be a mapping");
  } else if (isObj(config.needs_you)) {
    for (const key of Object.keys(config.needs_you)) {
      if (key !== "live_message" && key !== "dm" && key !== "task_board") err(`needs_you.${key}`, "unknown key (live_message, dm, task_board)");
      else if (typeof (config.needs_you as Record<string, unknown>)[key] !== "boolean") err(`needs_you.${key}`, "must be a boolean");
    }
  }
  if (config.web !== undefined && !isObj(config.web)) {
    err("web", "must be a mapping");
  } else if (isObj(config.web)) {
    // Unknown keys warn (they are ignored). `web.access` is the usual guess for who may run /web — that is the
    // channel's fleet-admin list.
    for (const key of Object.keys(config.web)) {
      if ((WEB_KEYS as readonly string[]).includes(key)) continue;
      warn(`web.${key}`, key === "access"
        ? "web.access is not a setting; fleet admins come from channel(s).access.allowed_users — ignored"
        : `unknown key (known: ${WEB_KEYS.join(", ")}) — ignored`);
    }
    if (config.web.dashboard_preview !== undefined && typeof config.web.dashboard_preview !== "boolean") err("web.dashboard_preview", "must be a boolean");
    if (config.web.experimental !== undefined) {
      if (!isObj(config.web.experimental)) err("web.experimental", "must be a mapping");
      else {
        for (const key of Object.keys(config.web.experimental)) if (key !== "canvas_worker") err(`web.experimental.${key}`, "unknown experimental feature");
        if (config.web.experimental.canvas_worker !== undefined && typeof config.web.experimental.canvas_worker !== "boolean") err("web.experimental.canvas_worker", "must be a boolean");
      }
    }
    if (config.web.themes !== undefined) {
      if (!isObj(config.web.themes)) err("web.themes", "must be a mapping");
      else {
        for (const k of Object.keys(config.web.themes)) if (k !== "agent_edit") warn(`web.themes.${k}`, "unknown key (known: agent_edit) — ignored");
        if (config.web.themes.agent_edit !== undefined && typeof config.web.themes.agent_edit !== "boolean") err("web.themes.agent_edit", "must be a boolean");
      }
    }
    // #1629 r4.1 Q3 (b): never an error — a value out of its bound is clamped, a wrong one falls back to its default.
    if (config.web.appearance !== undefined) for (const w of effectiveAppearanceLimits(config.web.appearance).warnings) warn(w.path, w.message);
    if (config.web.public_link !== undefined) {
      if (!publicLinkPatchShape(config.web.public_link)) err("web.public_link", "expected allow_public boolean, ttl_minutes integer 1..480 (with a hostname: 0..10080, 0 = no expiry), protocol http2/quic/auto, optional named hostname/token reference/origin port/preview hostname, auto_open boolean");
      else {
        // #named-link-ttl: the longer lifetime, no expiry and auto_open belong to a fixed hostname (named tunnel) only.
        const problem = publicLinkModeProblem(config.web.public_link);
        if (problem) err(`web.public_link.${problem.key}`, problem.message);
        // M-3814: the fixed preview address is a separate site too — never a name the dashboard answers to.
        const preview = config.web.public_link.preview_hostname;
        if (!problem && typeof preview === "string" && preview !== "") {
          const clash = previewOriginProblem(`https://${preview.trim()}`, config);
          if (clash) err("web.public_link.preview_hostname", clash);
        }
      }
    }
    if (config.web.echo_to_channel !== undefined && typeof config.web.echo_to_channel !== "boolean") {
      err("web.echo_to_channel", "must be a boolean");
    }
    if (config.web.usage_panel !== undefined && typeof config.web.usage_panel !== "boolean") {
      err("web.usage_panel", "must be a boolean");
    }
    if (config.web.usage_report_on_public_link !== undefined && typeof config.web.usage_report_on_public_link !== "boolean") {
      err("web.usage_report_on_public_link", "must be a boolean");
    }
    if (config.web.office_levels !== undefined && typeof config.web.office_levels !== "boolean") {
      err("web.office_levels", "must be a boolean");
    }
    if (config.web.chat_copy !== undefined && typeof config.web.chat_copy !== "boolean") {
      err("web.chat_copy", "must be a boolean");
    }
    if (config.web.log_thinking !== undefined && typeof config.web.log_thinking !== "boolean") {
      err("web.log_thinking", "must be a boolean");
    }
    if (config.web.log_tab !== undefined && typeof config.web.log_tab !== "boolean") {
      err("web.log_tab", "must be a boolean");
    }
    // #2293: the global search's index.
    if (config.web.search !== undefined) {
      if (!isObj(config.web.search)) err("web.search", "must be a mapping");
      else {
        for (const k of Object.keys(config.web.search)) if (k !== "enabled" && k !== "retention_days" && k !== "public_link") warn(`web.search.${k}`, "unknown key (known: enabled, retention_days, public_link) — ignored");
        if (config.web.search.enabled !== undefined && typeof config.web.search.enabled !== "boolean") err("web.search.enabled", "must be a boolean");
        if (config.web.search.public_link !== undefined && typeof config.web.search.public_link !== "boolean") err("web.search.public_link", "must be a boolean");
        const days = config.web.search.retention_days;
        if (days !== undefined && (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > 3650)) err("web.search.retention_days", "must be a whole number of days (0-3650; 0 = no age limit)");
      }
    }
    // M-3272: the web chat's archive past the 500-message window.
    if (config.web.chat_archive !== undefined) {
      if (!isObj(config.web.chat_archive)) err("web.chat_archive", "must be a mapping");
      else {
        for (const k of Object.keys(config.web.chat_archive)) if (k !== "retention_days" && k !== "files_max_gb") warn(`web.chat_archive.${k}`, "unknown key (known: retention_days, files_max_gb) — ignored");
        const days = config.web.chat_archive.retention_days;
        if (days !== undefined && (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > 3650)) err("web.chat_archive.retention_days", "must be a whole number of days (0-3650; 0 = keep everything)");
        // M-3281: the archived messages' kept files, every agent's together.
        const gb = config.web.chat_archive.files_max_gb;
        if (gb !== undefined && (typeof gb !== "number" || !Number.isFinite(gb) || gb < 0 || gb > 100_000)) err("web.chat_archive.files_max_gb", "must be a number of GB (0-100000; default 5; 0 = keep no files)");
      }
    }
    // #2636: Office share links.
    if (config.web.office_share !== undefined) {
      if (!isObj(config.web.office_share)) err("web.office_share", "must be a mapping");
      else {
        for (const k of Object.keys(config.web.office_share)) if (k !== "enabled" && k !== "max_hours") warn(`web.office_share.${k}`, "unknown key (known: enabled, max_hours) — ignored");
        if (config.web.office_share.enabled !== undefined && typeof config.web.office_share.enabled !== "boolean") err("web.office_share.enabled", "must be a boolean");
        const h = config.web.office_share.max_hours;
        if (h !== undefined && (typeof h !== "number" || !Number.isInteger(h) || h < 1 || h > 24)) err("web.office_share.max_hours", "must be a whole number of hours (1-24)");
      }
    }
    // #2911: page share links (as office_share).
    if (config.web.page_share !== undefined) {
      if (!isObj(config.web.page_share)) err("web.page_share", "must be a mapping");
      else {
        for (const k of Object.keys(config.web.page_share)) if (k !== "enabled" && k !== "max_hours") warn(`web.page_share.${k}`, "unknown key (known: enabled, max_hours) — ignored");
        if (config.web.page_share.enabled !== undefined && typeof config.web.page_share.enabled !== "boolean") err("web.page_share.enabled", "must be a boolean");
        const h = config.web.page_share.max_hours;
        if (h !== undefined && (typeof h !== "number" || !Number.isInteger(h) || h < 1 || h > 24)) err("web.page_share.max_hours", "must be a whole number of hours (1-24)");
      }
    }
    if (config.web.provider_secrets !== undefined && typeof config.web.provider_secrets !== "boolean") {
      err("web.provider_secrets", "must be a boolean");
    }
    if (config.web.view_access !== undefined && config.web.view_access !== "open" && config.web.view_access !== "session") {
      err("web.view_access", "must be open or session");
    }
    if (config.web.notice_delivery !== undefined) {
      const delivery = config.web.notice_delivery;
      if ((!delivery || typeof delivery !== "object" || Array.isArray(delivery)) || Object.entries(delivery).some(([key, value]) => !["login", "tips"].includes(key) || value !== "dm")) {
        err("web.notice_delivery", 'must contain only login/tips: "dm"');
      }
      // Tolerated so an older file stays valid; notices no longer go by DM (hmsg-d1809f2a, hmsg-3b8ac2af).
      else warn("web.notice_delivery", "ignored: sign-in notices and daily tips post in the topic, never by DM");
    }
    if (config.web.notify_login !== undefined && typeof config.web.notify_login !== "boolean" && config.web.notify_login !== "dm") {
      err("web.notify_login", "must be a boolean");
    }
    if (config.web.notify_login === "dm") warn("web.notify_login", '"dm" is no longer offered: sign-in notices post in the topic (read as true)');
    // #1306 HTML previews
    if (config.web.preview !== undefined && typeof config.web.preview !== "boolean") err("web.preview", "must be a boolean");
    // #1723: previews over the temporary public link (a second quick tunnel of the link's own).
    if (config.web.preview_on_public_link !== undefined && typeof config.web.preview_on_public_link !== "boolean") err("web.preview_on_public_link", "must be a boolean");
    if (config.web.preview_cdn !== undefined && typeof config.web.preview_cdn !== "boolean") err("web.preview_cdn", "must be a boolean");
    if (config.web.login_qr !== undefined && typeof config.web.login_qr !== "boolean") err("web.login_qr", "must be a boolean");
    if (config.web.preview_port !== undefined) {
      const p = config.web.preview_port;
      if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > 65535) err("web.preview_port", "must be a port number (1-65535)");
      else if (p === (typeof config.health_port === "number" ? config.health_port : 19280)) err("web.preview_port", "must differ from health_port");
    }
    if (config.web.preview_origin !== undefined) {
      const problem = previewOriginProblem(config.web.preview_origin, config);
      if (problem) err("web.preview_origin", problem);
    }
    if (config.web.session !== undefined) validateWebSession(config.web.session, err, warn, publicLinkNamedHostname(config.web));
    if (config.web.guests !== undefined) validateWebGuests(config.web.guests, config, opts.rooms, err, warn);
    // #1939: the server switch and the §3 keys (§0: a session is authorized once; no step-up list).
    if (config.web.verified_authority !== undefined) {
      const v = config.web.verified_authority;
      if (!isObj(v)) err("web.verified_authority", "must be a mapping");
      else {
        const known = ["enabled", "loopback_only", "max_session_hours", "guest_max_session_hours", "named_link", "quick_link"];
        for (const k of Object.keys(v)) if (!known.includes(k)) warn(`web.verified_authority.${k}`, `unknown key (known: ${known.join(", ")}) — ignored`);
        if (v.enabled !== undefined && typeof v.enabled !== "boolean") err("web.verified_authority.enabled", "must be a boolean");
        if (v.loopback_only !== undefined && typeof v.loopback_only !== "boolean") err("web.verified_authority.loopback_only", "must be a boolean");
        if (v.named_link !== undefined && typeof v.named_link !== "boolean") err("web.verified_authority.named_link", "must be a boolean");
        if (v.quick_link !== undefined && typeof v.quick_link !== "boolean") err("web.verified_authority.quick_link", "must be a boolean");
        const guestHours = v.guest_max_session_hours;
        if (guestHours !== undefined && (typeof guestHours !== "number" || !Number.isFinite(guestHours) || guestHours < 1 || guestHours > 48))
          err("web.verified_authority.guest_max_session_hours", "must be a number of hours from 1 to 48");
        const h = v.max_session_hours;
        if (h !== undefined && (typeof h !== "number" || !Number.isFinite(h) || h < VERIFIED_SESSION_HOURS.min || h > VERIFIED_SESSION_HOURS.max)) {
          err("web.verified_authority.max_session_hours", `must be a number of hours from ${VERIFIED_SESSION_HOURS.min} to ${VERIFIED_SESSION_HOURS.max}`);
        }
      }
    }
    validateUploadLimits(config.web, warn);
    if (config.web.allowed_hosts !== undefined) {
      if (!Array.isArray(config.web.allowed_hosts)) {
        err("web.allowed_hosts", "must be a list of host names");
      } else {
        config.web.allowed_hosts.forEach((entry: unknown, i: number) => {
          if (typeof entry !== "string" || hostnameOf(entry) === null) {
            err(`web.allowed_hosts[${i}]`, "must be a bare host name or IP (optionally with :port) — no scheme, path or credentials");
          }
        });
      }
    }
  }

  // ── Defaults ──────────────────────────────────────────────
  if (config.defaults !== undefined && !isObj(config.defaults)) {
    err("defaults", "must be a mapping");
  } else if (isObj(config.defaults)) {
    const runtimeError = runtimeProblem(config.defaults.runtime);
    if (runtimeError) err("defaults.runtime", runtimeError);
    const b = config.defaults.backend;
    const problem = backendProblem(b);
    if (problem) err("defaults.backend", problem);
    const adapterProblem = cliAdapterProblem(config.defaults.cli_adapter, undefined);
    if (adapterProblem) err("defaults.cli_adapter", adapterProblem);
    validateAutoPause(config.defaults.auto_pause_after, "defaults.auto_pause_after");
    validateDeliveryWorker(config.defaults.delivery_worker, "defaults.delivery_worker");
    if (config.defaults.warm_overflow !== undefined && (!Number.isInteger(config.defaults.warm_overflow) || (config.defaults.warm_overflow as number) < 0)) {
      err("defaults.warm_overflow", "must be a non-negative integer");
    }
    if (config.defaults.warm_cap !== undefined && (!Number.isInteger(config.defaults.warm_cap) || (config.defaults.warm_cap as number) < 0)) {
      err("defaults.warm_cap", "must be a non-negative integer (0 = unlimited)");
    }
    // #2802: reply_overdue_minutes is ignored now, but a value written while ignored must still load on the previous
    // stable (a downgrade), so it keeps that release's check.
    const overdue = config.defaults.reply_overdue_minutes;
    if (overdue !== undefined && (typeof overdue !== "number" || !Number.isFinite(overdue) || overdue < 0)) {
      err("defaults.reply_overdue_minutes", "must be a non-negative number of minutes (the setting is obsolete and ignored)");
    }
    const replyTtl = config.defaults.reply_obligation_ttl_hours;
    if (replyTtl !== undefined && (typeof replyTtl !== "number" || replyTtl <= 0 || !Number.isFinite(replyTtl * 3_600_000))) {
      err("defaults.reply_obligation_ttl_hours", "must be a positive finite number of hours (default 24)");
    }
    const retentionDays = config.defaults.retention_days;
    if (retentionDays !== undefined && (!Number.isInteger(retentionDays) || (retentionDays as number) < 1)) {
      err("defaults.retention_days", "must be a positive integer (days to keep terminal deliveries and done/cancelled tasks; default 30)");
    }
    validateInstanceOptions(config.defaults, "defaults");
    // Merged into every instance, so it applies on every configured platform.
    validateStatusEmojis(config.defaults.status_emojis, "defaults.status_emojis", [...channelTypes.values()]);
    if (config.defaults.max_cross_instance_message_bytes !== undefined) {
      const v = config.defaults.max_cross_instance_message_bytes;
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) {
        err("defaults.max_cross_instance_message_bytes", "must be a positive integer number of bytes");
      }
    }
    if (config.defaults.tips !== undefined && typeof config.defaults.tips !== "boolean" && config.defaults.tips !== "dm") {
      err("defaults.tips", "must be a boolean");
    }
    if (config.defaults.tips === "dm") warn("defaults.tips", '"dm" is no longer offered: daily tips post in the General topic (read as true)');
    if (config.defaults.task_board !== undefined) {
      // #2804: summary_at is accepted and ignored (the daily summary is gone).
      if (!isObj(config.defaults.task_board)) err("defaults.task_board", "must be a mapping");
      else if (config.defaults.task_board.liveness !== undefined) {
        // #3647: the dispatcher-liveness thresholds.
        const lv = config.defaults.task_board.liveness;
        if (!isObj(lv)) err("defaults.task_board.liveness", "must be a mapping");
        else for (const [k, v] of Object.entries(lv)) {
          if (k === "enabled") { if (typeof v !== "boolean") err("defaults.task_board.liveness.enabled", "must be true or false"); }
          else if (k === "quiet_minutes" || k === "prompt_minutes" || k === "crash_grace_minutes") {
            if (typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > 1440) err(`defaults.task_board.liveness.${k}`, "must be a number of minutes from 1 to 1440");
          } else err(`defaults.task_board.liveness.${k}`, "unknown key (enabled, quiet_minutes, prompt_minutes, crash_grace_minutes)");
        }
      }
      // Comments and @mentions wake (docs/design/task-board.md): on unless false.
      if (isObj(config.defaults.task_board) && config.defaults.task_board.comment_wakes !== undefined && typeof config.defaults.task_board.comment_wakes !== "boolean") {
        err("defaults.task_board.comment_wakes", "must be true or false");
      }
      // Following a card (docs/design/task-board.md, "Following a card"): on unless false; the board's leader is an instance.
      if (isObj(config.defaults.task_board) && config.defaults.task_board.progress_wakes !== undefined && typeof config.defaults.task_board.progress_wakes !== "boolean") {
        err("defaults.task_board.progress_wakes", "must be true or false");
      }
      // The person is told of a main task that finished by itself or waits for them: on unless false.
      if (isObj(config.defaults.task_board) && config.defaults.task_board.person_news !== undefined && typeof config.defaults.task_board.person_news !== "boolean") {
        err("defaults.task_board.person_news", "must be true or false");
      }
      // Main tasks an agent opens wait for the person's confirmation: off unless true.
      if (isObj(config.defaults.task_board) && config.defaults.task_board.person_confirms_main !== undefined && typeof config.defaults.task_board.person_confirms_main !== "boolean") {
        err("defaults.task_board.person_confirms_main", "must be true or false");
      }
      // M-3668: the dashboard's archive age.
      if (isObj(config.defaults.task_board) && config.defaults.task_board.archive_after_days !== undefined) {
        const days = config.defaults.task_board.archive_after_days;
        if (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > 3650) err("defaults.task_board.archive_after_days", "must be a whole number of days (0-3650; 0 = never archive)");
      }
      if (isObj(config.defaults.task_board) && config.defaults.task_board.leader !== undefined) {
        const leader = config.defaults.task_board.leader;
        if (typeof leader !== "string" || !leader.trim()) err("defaults.task_board.leader", "must be the name of an instance");
        else if (isObj(config.instances) && !Object.hasOwn(config.instances, leader.trim())) warn("defaults.task_board.leader", `"${leader.trim()}" is not one of the fleet's instances — nobody is told until it is`);
      }
    }
    if (config.defaults.startup !== undefined) {
      if (!isObj(config.defaults.startup)) err("defaults.startup", "must be a mapping");
      else {
        const concurrency = config.defaults.startup.concurrency;
        if (concurrency !== undefined && (!Number.isInteger(concurrency) || (concurrency as number) < 1 || (concurrency as number) > 20)) err("defaults.startup.concurrency", "must be an integer from 1 to 20");
        const stagger = config.defaults.startup.stagger_delay_ms;
        if (stagger !== undefined && (typeof stagger !== "number" || !Number.isFinite(stagger) || stagger < 0 || stagger > 30_000)) err("defaults.startup.stagger_delay_ms", "must be between 0 and 30000 ms");
      }
    }
  }

  // ── Instances ─────────────────────────────────────────────
  // M-4553 (Carbon Review #5313): each agent's own switch; a default would turn it on for every agent unseen.
  if (isObj(config.defaults) && Object.hasOwn(config.defaults, "reread_soul_after_compact")) err("defaults.reread_soul_after_compact", "belongs under an instance");
  if (isObj(config.defaults) && Object.hasOwn(config.defaults, "reports_to")) {
    err("defaults.reports_to", "belongs under an instance");
  }
  let generalCount = 0;
  const nativeOwners = new Map<string,string>();
  if (config.instances !== undefined && !isObj(config.instances)) {
    err("instances", "must be a mapping");
  } else if (isObj(config.instances)) {
    const instances = config.instances;
    reportingLines(instances, name => {
      const instance = instances[name];
      return isObj(instance) && (instance.general_topic === true || generalByName(name, instance));
    }, err);
    for (const [name, inst] of Object.entries(instances)) {
      if (!isObj(inst)) { err(`instances.${name}`, "must be a mapping"); continue; }
      if (inst.general_topic === true) generalCount++;
      // channel_id must reference a real channel id.
      if (inst.channel_id !== undefined && inst.channel_id !== null && inst.channel_id !== "") {
        const ref = String(inst.channel_id);
        if (!channelIds.has(ref)) {
          err(`instances.${name}.channel_id`, `references unknown channel "${ref}" (known: ${[...channelIds].join(", ") || "none"})`);
        }
      }
      const boundTo = inst.channel_id !== undefined && inst.channel_id !== null && inst.channel_id !== ""
        ? channelTypes.get(String(inst.channel_id)) : channelTypes.values().next().value;
      validateStatusEmojis(inst.status_emojis, `instances.${name}.status_emojis`, [boundTo]);
      const b = inst.backend;
      const problem = backendProblem(b, name);
      if (problem) err(`instances.${name}.backend`, problem);
      const adapterProblem = cliAdapterProblem(inst.cli_adapter, (typeof inst.backend === "string" ? inst.backend : undefined) ?? (isObj(config.defaults) && typeof config.defaults.backend === "string" ? config.defaults.backend : undefined) ?? "claude-code");
      if (adapterProblem) err(`instances.${name}.cli_adapter`, adapterProblem);
      else {
        const instBackend = (typeof inst.backend === "string" ? inst.backend : undefined) ?? (isObj(config.defaults) && typeof config.defaults.backend === "string" ? config.defaults.backend : undefined) ?? "claude-code";
        const accountProblem = acpAccountProblem(inst, instBackend);
        if (accountProblem) err(`instances.${name}.cli_adapter`, accountProblem);
      }
      if (inst.working_directory !== undefined && typeof inst.working_directory !== "string") {
        err(`instances.${name}.working_directory`, "must be a string path");
      }
      const paired = inst.runtime === "linux" || inst.linux_location !== undefined;
      const runtimeError = paired ? linuxMode() === "exec" && linuxSelection(name, inst)
        ? null : "Invalid paired Linux assignment" : runtimeProblem(inst.runtime);
      if (runtimeError) err(`instances.${name}.runtime`, runtimeError);
      if (paired) {
        if (typeof inst.native_agent_id === "string") {
          if (nativeOwners.has(inst.native_agent_id)) err(`instances.${name}.native_agent_id`, "Invalid paired Linux assignment");
          nativeOwners.set(inst.native_agent_id,name);
        }
      } else if (inst.runtime === "windows") {
        const noAdapter = windowsAdapterProblem(inst);
        if (noAdapter) err(`instances.${name}.${noAdapter.key}`, noAdapter.message);
        if (inst.native_adapter !== undefined && inst.native_adapter !== "exec" && inst.native_adapter !== "pane") err(`instances.${name}.native_adapter`, "must be exec or pane");
        if (inst.native_general_binding !== undefined && (!validWindowsAgentId(inst.native_general_binding) || inst.general_topic !== true || inst.native_adapter !== "pane" || !validWindowsAgentId(inst.machine_id))) err(`instances.${name}.native_general_binding`, "requires a paired persistent General pane and a binding UUID");
        if (inst.native_adapter === "pane" && inst.backend !== "codex" && inst.backend !== "claude-code") err(`instances.${name}.native_adapter`, "persistent panes require codex or claude-code");
        if (inst.machine_id !== undefined && !validWindowsAgentId(inst.machine_id)) err(`instances.${name}.machine_id`, "must name a paired runtime machine UUID");
        if (!validWindowsAgentId(inst.native_agent_id)) err(`instances.${name}.native_agent_id`, "must name an existing Windows agent UUID");
        else {
          const id = inst.native_agent_id.toLowerCase(), owner = nativeOwners.get(id);
          if (owner) err(`instances.${name}.native_agent_id`, `is already used by instance ${owner}`);
          else nativeOwners.set(id,name);
        }
        if (!validWindowsDirectory(inst.working_directory)) err(`instances.${name}.working_directory`, "must be an absolute Windows drive path");
        if (inst.native_sandbox !== "read-only" && inst.native_sandbox !== "workspace-write") err(`instances.${name}.native_sandbox`, "must be read-only or workspace-write");
        if (inst.backend !== undefined) {
          if (!isNativeProviderId(inst.backend) || !nativeProvider(inst.backend).supports.execution) err(`instances.${name}.backend`, "must be a supported native Windows CLI");
          else if (inst.native_sandbox === "read-only" && !nativeProvider(inst.backend).readOnlySupport) err(`instances.${name}.native_sandbox`, "this Windows CLI does not support read-only execution");
        }
      } else {
        if (inst.native_adapter !== undefined) err(`instances.${name}.native_adapter`, "is only valid for a Windows runtime");
        if (inst.native_general_binding !== undefined) err(`instances.${name}.native_general_binding`, "is only valid for a paired Windows General");
        if (inst.machine_id !== undefined) err(`instances.${name}.machine_id`, "is only supported for a Windows runtime");
        if (inst.native_agent_id !== undefined) err(`instances.${name}.native_agent_id`, "is only valid for a Windows runtime");
        if (inst.native_sandbox !== undefined) err(`instances.${name}.native_sandbox`, "is only valid for a Windows runtime");
      }
      validateAutoPause(inst.auto_pause_after, `instances.${name}.auto_pause_after`);
      validateDeliveryWorker(inst.delivery_worker, `instances.${name}.delivery_worker`);
      validateInstanceOptions(inst, `instances.${name}`);
      warnUnresolvedPromptFiles(inst, `instances.${name}`, isObj(config.defaults) ? config.defaults : {});
      // startup is a fleet-level key (concurrency, stagger_delay_ms); it has no per-instance
      // meaning. An explicit startup entry in an instance will not cause spontaneous restarts
      // (classifyInstanceChange only sees a diff when the entry itself changes), but the key
      // has no effect on instance behaviour and should live under defaults.startup instead.
      if ((inst as Record<string, unknown>).startup !== undefined) {
        warn(`instances.${name}.startup`, "`startup` is a fleet-level key and has no effect under an instance entry — move it to `defaults.startup` or remove it");
      }
    }
  }
  // #3008 G1: a web-only fleet (no chat connection) needs no General — its Notices and Needs you need no model — and may
  // have one, opted into by ticking an agent; never two (Settings refuses a second; a hand-edited fleet.yaml is warned).
  if (isWebOnlyFleetConfig(config as Parameters<typeof isWebOnlyFleetConfig>[0])) {
    if (generalNames(config as Parameters<typeof generalNames>[0]).length > 1) warn("instances", "more than one general_topic instance on a fleet with no chat connection — keep one General (untick the others)");
  } else if (generalCount === 0) {
    warn("instances", "no general_topic instance — there is no general dispatcher to receive un-topic'd messages");
  } else if (isObj(config.instances)) {
    // A fleet with more than one connection: each connection with its own group needs its own General (the fleet makes
    // one by itself only for the first). A persona bot in an earlier connection's guild shares that General.
    const chans = (Array.isArray(config.channels) ? config.channels : isObj(config.channel) ? [config.channel] : [])
      .filter((ch): ch is Record<string, unknown> => isObj(ch) && typeof ch.type === "string");
    if (chans.length > 1) {
      const defaults = isObj(config.defaults) ? config.defaults : undefined;
      for (const id of adaptersWithoutGeneral(config.instances as Parameters<typeof adaptersWithoutGeneral>[0], chans as unknown as ChannelLike[], defaults)) {
        warn("instances", t("config.general_missing", id));
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function validateClassicBotConfig(config: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const err = (path: string, message: string) => errors.push({ path, message });
  const validateAutoPause = (value: unknown, path: string) => {
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
      err(path, "must be a non-negative finite number of minutes (0 disables auto-pause)");
    }
  };

  // An empty / absent classicBot.yaml is valid (classic bot is optional).
  if (config === null || config === undefined) return { valid: true, errors, warnings };
  if (!isObj(config)) {
    return { valid: false, errors: [{ path: "", message: "config must be a mapping" }], warnings: [] };
  }

  if (config.defaults !== undefined && !isObj(config.defaults)) {
    err("defaults", "must be a mapping");
  } else if (isObj(config.defaults)) {
    const d = config.defaults;
    const b = d.backend;
    const problem = backendProblem(b, undefined, true);
    if (problem) err("defaults.backend", problem);
    validateAutoPause(d.auto_pause_after, "defaults.auto_pause_after");
    if (d.tool_progress !== undefined && !["off", "standard", "verbose"].includes(String(d.tool_progress))) {
      err("defaults.tool_progress", "must be off, standard, or verbose");
    }
    if (d.reply_triggers !== undefined && typeof d.reply_triggers !== "boolean") {
      err("defaults.reply_triggers", "must be a boolean");
    }
    if (d.reply_completion_guard !== undefined && typeof d.reply_completion_guard !== "boolean") {
      err("defaults.reply_completion_guard", "must be a boolean");
    }
    for (const key of ["allowed_guilds", "admin_users", "allowed_groups", "allowed_users"]) {
      if (d[key] !== undefined && !isIdArray(d[key])) {
        err(`defaults.${key}`, "must be an array of strings/numbers");
      }
    }
  }

  if (config.channels !== undefined && !isObj(config.channels)) {
    err("channels", "must be a mapping (keyed by channelId or channelId#adapterId)");
  } else if (isObj(config.channels)) {
    for (const [key, channel] of Object.entries(config.channels)) {
      if (!isObj(channel)) { err(`channels.${key}`, "must be a mapping"); continue; }
      const backendIssue = backendProblem(channel.backend, typeof channel.instanceName === "string" ? channel.instanceName : typeof channel.name === "string" ? channel.name : key, true);
      if (backendIssue) err(`channels.${key}.backend`, backendIssue);
      if (channel.effort !== undefined && (typeof channel.effort !== "string" || !/^(low|medium|high|xhigh|max)$/.test(channel.effort))) {
        err(`channels.${key}.effort`, "must be one of: low, medium, high, xhigh, max");
      }
      validateAutoPause(channel.auto_pause_after, `channels.${key}.auto_pause_after`);
      if (channel.quota_notice !== undefined) { const problem = quotaNoticeProblem(channel.quota_notice); if (problem) err(`channels.${key}.quota_notice`, problem); }
      if (channel.tool_progress !== undefined && !["off", "standard", "verbose"].includes(String(channel.tool_progress))) {
        err(`channels.${key}.tool_progress`, "must be off, standard, or verbose");
      }
      if (channel.reply_triggers !== undefined && typeof channel.reply_triggers !== "boolean") {
        err(`channels.${key}.reply_triggers`, "must be a boolean");
      }
      if (channel.reply_completion_guard !== undefined && typeof channel.reply_completion_guard !== "boolean") {
        err(`channels.${key}.reply_completion_guard`, "must be a boolean");
      }
      if (channel.web_echo !== undefined && typeof channel.web_echo !== "boolean") {
        err(`channels.${key}.web_echo`, "must be a boolean");
      }
      if (channel.restricted_mode !== undefined && typeof channel.restricted_mode !== "boolean") {
        err(`channels.${key}.restricted_mode`, "must be a boolean");
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * #1620: `web.session` — only `local` (the dashboard reached directly); a public-link session's limits are fixed.
 * Hours, decimals allowed (1.5 = 90 minutes), 1 ≤ idle_hours ≤ absolute_hours ≤ 720. An absolute_hours left out is
 * its default (DEFAULT_SESSION_POLICY, 48) for the comparison; an idle_hours left out follows a shorter absolute_hours,
 * as the store applies it (localSessionPolicy cuts it) — so only an idle_hours that is SET can exceed the limit (#1670:
 * with a 48 h idle default, `absolute_hours: 24` alone must stay valid).
 */
/**
 * #1937: the web chat's upload sizes — whole MB in UPLOAD_MB_RANGE. Warnings (so `agend doctor` and the fleet's start
 * show them, #1879), each saying what applies: a value it cannot use (the default then), a per-file size above the
 * per-message one (a file is held to the message's), and one above what the public link carries (it stays at that).
 */
function validateUploadLimits(web: Record<string, unknown>, warn: (path: string, message: string) => void): void {
  const range = `a whole number of MB, ${UPLOAD_MB_RANGE.min}–${UPLOAD_MB_RANGE.max}`;
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= UPLOAD_MB_RANGE.min && v <= UPLOAD_MB_RANGE.max;
  const file = web.upload_max_file_mb, total = web.upload_max_total_mb;
  if (file !== undefined && !ok(file)) warn("web.upload_max_file_mb", `must be ${range} — ignored, the default ${mbText(UPLOAD_LIMITS.maxFileBytes)} MB applies`);
  if (total !== undefined && !ok(total)) warn("web.upload_max_total_mb", `must be ${range} — ignored, the default ${mbText(UPLOAD_LIMITS.maxTotalBytes)} MB applies`);
  // What applies (a value it cannot use is the default), as uploadLimits() reads it.
  const fileMb = ok(file) ? file : UPLOAD_LIMITS.maxFileBytes / 1024 / 1024;
  const totalMb = ok(total) ? total : UPLOAD_LIMITS.maxTotalBytes / 1024 / 1024;
  if (fileMb > totalMb) warn("web.upload_max_file_mb", `is above web.upload_max_total_mb (${fileMb} > ${totalMb}): one file can be at most ${totalMb} MB`);
  const publicMb = PUBLIC_LINK_MAX_FILE_BYTES / 1024 / 1024;
  if (Math.min(fileMb, totalMb) > publicMb) {
    warn("web.upload_max_file_mb", `over the public link a file stays at ${publicMb} MB (a Cloudflare quick tunnel carries about 100 MB per request)`);
  }
}

/** #1920: `web.guests` — its switches, the instance lists (names of this fleet's instances or ClassicBot rooms, #2667) and the guest session. */
function validateWebGuests(guests: unknown, config: Record<string, any>, rooms: Iterable<string> | undefined, err: (path: string, message: string) => void, warn: (path: string, message: string) => void): void {
  if (!isObj(guests)) { err("web.guests", "must be a mapping"); return; }
  const g = guests as Record<string, unknown>;
  const KEYS = ["enabled", "chat", "open_instances", "narrow", "grants", "session"];
  for (const key of Object.keys(g)) if (!KEYS.includes(key)) err(`web.guests.${key}`, `unknown key (${KEYS.join(", ")})`);
  for (const key of ["enabled", "chat"]) if (g[key] !== undefined && typeof g[key] !== "boolean") err(`web.guests.${key}`, "must be a boolean");
  const known = new Set([...(isObj(config.instances) ? Object.keys(config.instances) : []), ...(rooms ?? [])]);
  const lists = (key: "open_instances" | "narrow", keyOk: (k: string) => boolean, keyHint: string) => {
    const v = g[key];
    if (v === undefined) return;
    if (!isObj(v)) { err(`web.guests.${key}`, "must be a mapping"); return; }
    for (const [k, names] of Object.entries(v as Record<string, unknown>)) {
      if (!keyOk(k)) { err(`web.guests.${key}.${k}`, `the key must be ${keyHint}`); continue; }
      if (!Array.isArray(names) || !names.every((n) => typeof n === "string" && n.length > 0 && n.length <= 128)) { err(`web.guests.${key}.${k}`, "must be a list of instance names"); continue; }
      for (const n of names as string[]) if (!known.has(n)) warn(`web.guests.${key}.${k}`, `"${n}" is not an instance or ClassicBot room of this fleet: it gives nothing`);
    }
  };
  const ID = /^[A-Za-z0-9_.-]{1,64}$/;
  lists("open_instances", (k) => ID.test(k), "a connection id");
  const accountKey = (k: string) => { const i = k.indexOf(":"); return i > 0 && ID.test(k.slice(0, i)) && /^[0-9A-Za-z_-]{1,64}$/.test(k.slice(i + 1)); };
  lists("narrow", accountKey, "<connection id>:<user id>");
  // #2348: explicit grants — { "<connection id>:<user id>": { name?, instances: [instance…] } }.
  if (g.grants !== undefined) {
    if (!isObj(g.grants)) err("web.guests.grants", "must be a mapping");
    else {
      for (const [k, grant] of Object.entries(g.grants as Record<string, unknown>)) {
        const at = `web.guests.grants.${k}`;
        if (!accountKey(k)) { err(at, "the key must be <connection id>:<user id>"); continue; }
        if (!isObj(grant)) { err(at, "must be { name?, instances: [instance…], level? }"); continue; }
        const gr = grant as Record<string, unknown>;
        for (const key of Object.keys(gr)) if (key !== "name" && key !== "instances" && key !== "level") err(`${at}.${key}`, "unknown key (name, instances, level)");
        // #2855: chat (the default) or trusted (adds a read-only View and search).
        if (gr.level !== undefined && gr.level !== "chat" && gr.level !== "trusted") err(`${at}.level`, "must be chat or trusted");
        if (gr.name !== undefined && (typeof gr.name !== "string" || gr.name.length > 100)) err(`${at}.name`, "must be a text of at most 100 characters");
        const names = gr.instances;
        if (!Array.isArray(names) || names.length > 200 || !names.every((n) => typeof n === "string" && n.length > 0 && n.length <= 128)) { err(`${at}.instances`, "must be a list of instance names"); continue; }
        for (const n of names as string[]) if (!known.has(n)) warn(`${at}.instances`, `"${n}" is not an instance or ClassicBot room of this fleet: it gives nothing`);
      }
    }
  }
  const session = g.session;
  if (session === undefined) return;
  if (!isObj(session)) { err("web.guests.session", "must be a mapping"); return; }
  const sv = session as Record<string, unknown>;
  for (const key of Object.keys(sv)) if (key !== "absolute_hours" && key !== "idle_minutes") err(`web.guests.session.${key}`, "unknown key (absolute_hours, idle_minutes)");
  const { absoluteHours: a, idleMinutes: i } = GUEST_SESSION_BOUNDS;
  const num = (key: string, min: number, max: number, unit: string): number | null => {
    const v = sv[key];
    if (v === undefined) return null;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) { err(`web.guests.session.${key}`, `must be a number of ${unit} from ${min} to ${max}`); return NaN; }
    return v;
  };
  const abs = num("absolute_hours", a.min, a.max, "hours"), idle = num("idle_minutes", i.min, i.max, "minutes");
  if (Number.isNaN(abs) || Number.isNaN(idle) || idle === null) return;
  const absolute = abs ?? GUEST_SESSION_POLICY.absoluteMs / 3_600_000;
  if (idle > absolute * 60) err("web.guests.session.idle_minutes", `must not exceed absolute_hours (${idle} min > ${absolute} h${abs === null ? ", the default" : ""})`);
}

function validateWebSession(session: unknown, err: (path: string, message: string) => void, warn?: (path: string, message: string) => void, named?: boolean): void {
  if (!isObj(session)) { err("web.session", "must be a mapping"); return; }
  for (const key of Object.keys(session)) {
    if (key !== "local" && key !== "public_link") err(`web.session.${key}`, key === "gateway" ? "unknown key: the public link's limits are web.session.public_link" : "unknown key (local, public_link)");
  }
  validatePublicLinkSession((session as Record<string, unknown>).public_link, err, warn, named === true);
  const local = (session as Record<string, unknown>).local;
  if (local === undefined) return;
  if (!isObj(local)) { err("web.session.local", "must be a mapping"); return; }
  const l = local as Record<string, unknown>;
  for (const key of Object.keys(l)) if (key !== "absolute_hours" && key !== "idle_hours") err(`web.session.local.${key}`, "unknown key (absolute_hours, idle_hours)");
  const { min, max } = LOCAL_SESSION_HOURS;
  const ok = (key: "absolute_hours" | "idle_hours"): number | null => {
    const v = l[key];
    if (v === undefined) return null;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) { err(`web.session.local.${key}`, `must be a number of hours from ${min} to ${max}`); return NaN; }
    return v;
  };
  const abs = ok("absolute_hours"), idle = ok("idle_hours");
  if (Number.isNaN(abs) || Number.isNaN(idle)) return;
  const absolute = abs ?? DEFAULT_SESSION_POLICY.local.absoluteMs / 3_600_000;
  if (idle !== null && idle > absolute) {
    err("web.session.local.idle_hours", `must not exceed absolute_hours (${idle} > ${absolute}${abs === null ? ", the default" : ""})`);
  }
}

/**
 * #3708: `web.session.public_link` — idle_minutes 5–1440, absolute_hours 1–168, idle ≤ absolute (an absolute left out
 * is its default, 8 h). Set without a fixed hostname it is a warning: a quick tunnel keeps at most 30 min / 8 h.
 */
function validatePublicLinkSession(value: unknown, err: (path: string, message: string) => void, warn: ((path: string, message: string) => void) | undefined, named: boolean): void {
  if (value === undefined) return;
  if (!isObj(value)) { err("web.session.public_link", "must be a mapping"); return; }
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) if (key !== "absolute_hours" && key !== "idle_minutes") err(`web.session.public_link.${key}`, "unknown key (absolute_hours, idle_minutes)");
  const { absoluteHours: a, idleMinutes: i } = PUBLIC_LINK_SESSION_BOUNDS;
  const num = (key: string, min: number, max: number, unit: string): number | null => {
    const n = v[key];
    if (n === undefined) return null;
    if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) { err(`web.session.public_link.${key}`, `must be a number of ${unit} from ${min} to ${max}`); return NaN; }
    return n;
  };
  const abs = num("absolute_hours", a.min, a.max, "hours"), idle = num("idle_minutes", i.min, i.max, "minutes");
  if (Number.isNaN(abs) || Number.isNaN(idle)) return;
  const def = DEFAULT_SESSION_POLICY.gateway, absolute = abs ?? def.absoluteMs / 3_600_000;
  if (idle !== null && idle > absolute * 60) err("web.session.public_link.idle_minutes", `must not exceed absolute_hours (${idle} min > ${absolute} h${abs === null ? ", the default" : ""})`);
  else if (!named && ((abs !== null && abs * 60 > def.absoluteMs / 60_000) || (idle !== null && idle > def.idleMs / 60_000))) {
    warn?.("web.session.public_link", `longer limits need web.public_link.hostname (a named tunnel): on a quick tunnel a session keeps at most ${def.idleMs / 60_000} min unused and ${def.absoluteMs / 3_600_000} h in all`);
  }
}

/**
 * #2233: how many chat connections a parsed fleet.yaml configures — as the fleet reads them (`channels` when present,
 * even empty; else the legacy singular `channel`). Null when it is not a mapping. For `agend validate --connections`
 * (the Windows installer asks it whether the setup page made a web-only fleet).
 */
export function configuredConnectionCount(config: unknown): number | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  const c = config as { channels?: unknown; channel?: unknown };
  if (c.channels !== undefined) return Array.isArray(c.channels) ? c.channels.length : null;
  return c.channel && typeof c.channel === "object" && !Array.isArray(c.channel) ? 1 : 0;
}
