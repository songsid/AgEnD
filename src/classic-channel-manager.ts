import { scopedDefaultModel } from "./model-defaults.js";
import { DEFAULT_REPLY_TRIGGERS } from "./reply-triggers.js";
import { ensureAgendHome } from "./agend-home.js";
import { mergeSettingsDelta, noteSettingsWrite } from "./settings-transaction.js";
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, copyFileSync, readdirSync, unlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import yaml from "js-yaml";
import { getAgendHome } from "./paths.js";
import { classicInstanceName, sanitizeInstanceName } from "./instance-names.js";
import type { Logger } from "./logger.js";
import { ConfigHistory, ConfigStartupError, type ConfigSource } from "./config-history.js";
import { KNOWN_BACKENDS } from "./config-validator.js";
import { classicProfile, normalizeBackendOptions, type BackendOptions, type ClassicProfile } from "./classic-bindings.js";
import type { Choice } from "./channel/types.js";
import type { InstanceConfig } from "./types.js";
import { ChatLogLines } from "./chat-log-ids.js";


/** Last real channel activity recorded in a ClassicBot chat log. */
export function readClassicLastActivityAt(dataDir: string, instanceName: string): number | null {
  const logDir = join(dataDir, "workspaces", instanceName, "chat-logs");
  try {
    let latest = 0;
    for (const file of readdirSync(logDir)) {
      if (!file.endsWith(".log")) continue;
      try { latest = Math.max(latest, statSync(join(logDir, file)).mtimeMs); } catch { /* skip unreadable log */ }
    }
    return latest || null;
  } catch {
    return null;
  }
}

/**
 * #2667: the ClassicBot rooms' instance names as classicBot.yaml has them, read only (no repair, no write) — for a
 * check that runs without the fleet (`agend doctor`, validate_config, the start's warnings). A loaded registry persists
 * each room's instanceName; an old-format entry (its key the channel id) gets its historical unsuffixed name, as load().
 */
export function readClassicRoomNames(dataDir: string): string[] {
  try {
    const raw = yaml.load(readFileSync(join(dataDir, "classicBot.yaml"), "utf-8")) as ClassicBotYaml | null;
    const names: string[] = [];
    for (const [key, val] of Object.entries(raw?.channels ?? {})) {
      if (!val || typeof val !== "object") continue;
      if (typeof val.instanceName === "string" && val.instanceName) names.push(val.instanceName);
      else if (!val.adapterId) { const channelId = val.channelId ?? key; names.push(classicInstanceName(sanitizeInstanceName(val.name ?? channelId), channelId, undefined)); }
    }
    return names;
  } catch {
    return [];
  }
}

/** Backends offered by ClassicBot onboarding. `mock` is test-only. */
export function getClassicBackendChoices(): Choice[] {
  return KNOWN_BACKENDS
    .filter(backend => backend !== "mock")
    .map(backend => ({ id: backend, label: backend }));
}

/** Reject test-only/unknown values supplied through `/start <backend>`. */
export function isSelectableClassicBackend(backend: string | undefined): backend is string {
  return !!backend && KNOWN_BACKENDS.includes(backend) && backend !== "mock";
}

export interface ClassicChannel {
  channelId: string;
  /**
   * Which bot adapter owns this channel's agent. `undefined` only transiently
   * for legacy (pre-multi-bot) entries loaded before the primary adapter id is
   * known — {@link ClassicChannelManager.setPrimaryAdapterId} migrates those to
   * the primary. Enables same-channel multi-bot: two bots in one channel are
   * distinct entries keyed by (channelId, adapterId).
   */
  adapterId?: string;
  name: string;
  instanceName: string;
  backend?: string;
  model?: string;
  effort?: string;
  displayName?: string;
  description?: string;
  autoPauseAfter?: number;
  collab?: boolean;
  replyTriggers?: boolean;
  preTaskCommand?: string;
  contextLines?: number;
  toolProgress?: InstanceConfig["tool_progress"];
  replyCompletionGuard?: boolean;
  quotaNotice?: InstanceConfig["quota_notice"];
  /**
   * Echo owner web-chat messages into this channel (#1320 part B). #2054: unset (`undefined`) means on, following the
   * fleet-wide `web.echo_to_channel` (classicWebEchoOn); an explicit `false` keeps the room off, an explicit `true` on.
   * Load/save preserve an explicit value; anything non-boolean in YAML reads as off (the validator rejects it).
   */
  webEcho?: boolean;
  /**
   * Per-backend options, as in fleet.yaml (#1220). Only `credential_profile`
   * is read today: it puts this channel's agent on a second subscription.
   */
  backendOptions?: BackendOptions;
  createdAt: string;
  createdBy: string;
  /** Missing on existing rooms means legacy; only explicit admin action changes it. */
  restrictedMode?: boolean;
}

interface ClassicDefaults {
  backend?: string;
  model?: string;
  auto_pause_after?: number;
  context_lines?: number;
  tool_progress?: InstanceConfig["tool_progress"];
  reply_completion_guard?: boolean;
  reply_triggers?: boolean;
  allowed_guilds?: string[];
  admin_users?: string[];
  allowed_groups?: string[];
  allowed_users?: string[];
}

interface ClassicBotYaml {
  defaults?: ClassicDefaults;
  channels?: Record<string, {
    // New format persists channelId/adapterId/instanceName explicitly so the
    // yaml key is just a unique id and naming never drifts. Old format omitted
    // these (key WAS the channelId) — load() migrates on read.
    channelId?: string;
    adapterId?: string;
    instanceName?: string;
    name?: string;
    backend?: string;
    model?: string;
    effort?: string;
    display_name?: string;
    description?: string;
    auto_pause_after?: number;
    context_lines?: number;
    tool_progress?: InstanceConfig["tool_progress"];
    reply_completion_guard?: boolean;
    quota_notice?: InstanceConfig["quota_notice"];
    reply_triggers?: boolean;
    backend_options?: unknown;
    web_echo?: unknown;
    collab?: boolean;
    pre_task_command?: string;
    createdBy?: string;
    createdAt?: string;
    restricted_mode?: boolean;
  }>;
}

interface ClassicAdapterIdentity {
  id: string;
  type: string;
}

interface LoadedClassicChannel {
  channel: ClassicChannel;
  /** The adapter persisted in YAML. Undefined means pre-multi-bot legacy data. */
  persistedAdapterId?: string;
  /** Platform inferred from the externally assigned chat/channel id. */
  inferredType?: "telegram" | "discord";
}

const YAML_HEADER = `# ClassicBot Configuration
# Available backends: claude-code, codex, opencode, kiro-cli, antigravity, grok, muse
`;

/**
 * Derive instance name from channel name + last 4 digits of channelId.
 * When `adapterId` is given (a non-primary bot in the same channel), append a
 * sanitized adapter suffix so two bots in one channel get distinct instance
 * names (dirs / tmux windows / IPC). The primary bot passes `undefined` to keep
 * the historical name — single-bot users see no change across the upgrade.
 */
export { classicInstanceName };

/**
 * Infer the platform which issued a Classic channel id.
 *
 * Telegram group ids are negative. Telegram private-chat ids are positive but
 * fit in 52 bits (at most 16 decimal digits), while Discord snowflakes are
 * currently 17-20 decimal digits. Anything else is deliberately left unknown
 * so custom/future adapters retain the backwards-compatible primary fallback.
 */
export function inferClassicChannelType(channelId: string): "telegram" | "discord" | undefined {
  const value = channelId.trim();
  if (!/^-?\d+$/.test(value)) return undefined;
  if (value.startsWith("-")) return "telegram";
  if (value.length >= 17 && value.length <= 20) return "discord";
  if (value.length >= 1 && value.length <= 16) return "telegram";
  return undefined;
}

/**
 * Manages classic bot channel lifecycle — register/unregister/persist.
 * Persists to ~/.agend/classicBot.yaml with per-channel backend override.
 * YAML keys are channelId to avoid duplicate name collisions.
 */
/**
 * #2054: whether a ClassicBot room copies web chat into its channel. The room's own `web_echo` wins; unset follows the
 * fleet-wide `web.echo_to_channel` (default on), so a fleet that turned web echo off does not echo into rooms either.
 */
export function classicWebEchoOn(roomWebEcho: boolean | undefined, fleetEchoToChannel: boolean | undefined): boolean {
  return roomWebEcho ?? fleetEchoToChannel !== false;
}

export class ClassicChannelManager {
  /** Keyed by compositeKey(channelId, adapterId) — see {@link ClassicChannel.adapterId}. */
  private channels = new Map<string, ClassicChannel>();
  /** Distinct channelIds across all adapters — makes hasChannel() O(1) (hot path: every inbound). */
  private channelIds = new Set<string>();
  private defaults: ClassicDefaults = {};
  private readonly configPath: string;
  private lastMtime = 0;
  private savedProjection: ClassicBotYaml = { defaults: {}, channels: {} };
  private sourceDocument: ClassicBotYaml = { defaults: {}, channels: {} };
  /** The primary (channels[0]) adapter id. It names without a suffix. */
  private primaryAdapterId?: string;
  /** Config-order adapter identities, used to migrate legacy rows by platform. */
  private adapters: ClassicAdapterIdentity[] = [];

  private fallbackSource: ConfigSource | undefined;

  constructor(private dataDir: string, private logger: Logger, private history = new ConfigHistory(dataDir)) {
    this.configPath = join(dataDir, "classicBot.yaml");
    this.history.track("classicBot.yaml", this.configPath);
    this.load(true);
  }

  /**
   * Backwards-compatible single-adapter configuration used by tests and older
   * callers. Production startup supplies the complete adapter list through
   * {@link configureAdapters} so legacy rows can be matched by platform.
   */
  setPrimaryAdapterId(adapterId: string): void {
    this.configureAdapters([{ id: adapterId, type: adapterId }]);
  }

  /**
   * Configure all adapters in fleet.yaml order, then migrate/repair persisted
   * Classic registrations. The full list matters when the primary adapter is
   * a different platform from a legacy channel.
   */
  configureAdapters(adapters: ReadonlyArray<{ id?: string; type: string }>): void {
    const identities = adapters.map(adapter => ({ id: adapter.id ?? adapter.type, type: adapter.type }));
    const primaryAdapterId = identities[0]?.id;
    const unchanged = this.primaryAdapterId === primaryAdapterId
      && this.adapters.length === identities.length
      && this.adapters.every((adapter, index) => adapter.id === identities[index]?.id && adapter.type === identities[index]?.type);
    if (unchanged) return;

    this.primaryAdapterId = primaryAdapterId;
    this.adapters = identities;
    const repaired = this.load(false, this.fallbackSource);
    if (repaired && !this.fallbackSource && this.backupBeforeAdapterRepair()) this.save();
  }

  /** Map key for a (channelId, adapterId) pair. adapterId-less = legacy entry (pre-migration). */
  private compositeKey(channelId: string, adapterId?: string): string {
    return adapterId ? `${channelId}#${adapterId}` : channelId;
  }

  /** Rebuild the channelId presence set from the entry map (call after any mutation). */
  private rebuildChannelIds(): void {
    this.channelIds = new Set([...this.channels.values()].map(ch => ch.channelId));
  }

  /**
   * Resolve the entry for a channel as seen by a specific bot. Exact
   * (channelId, adapterId) match wins; the primary adapter also matches a
   * not-yet-migrated legacy entry as a defensive fallback.
   */
  private find(channelId: string, adapterId?: string): ClassicChannel | undefined {
    const exact = this.channels.get(this.compositeKey(channelId, adapterId));
    if (exact) return exact;
    if (adapterId && adapterId === this.primaryAdapterId) {
      const legacy = this.channels.get(this.compositeKey(channelId, undefined));
      if (!legacy) return undefined;
      const inferredType = inferClassicChannelType(channelId);
      const primaryType = this.adapterType(adapterId);
      // A known cross-platform legacy row must wait for its owning adapter to
      // return; never expose it to the current primary merely as a fallback.
      if (inferredType && primaryType && inferredType !== primaryType) return undefined;
      return legacy;
    }
    return undefined;
  }

  /** Type of a configured adapter id, including historical default ids. */
  private adapterType(adapterId: string | undefined): string | undefined {
    if (!adapterId) return undefined;
    return this.adapters.find(adapter => adapter.id === adapterId)?.type
      ?? (adapterId === "telegram" || adapterId === "discord" ? adapterId : undefined);
  }

  /** Deterministically choose the first configured adapter for a platform. */
  private adapterForType(type: string | undefined): string | undefined {
    if (!type) return undefined;
    const primary = this.adapters.find(adapter => adapter.id === this.primaryAdapterId);
    if (primary?.type === type) return primary.id;
    return this.adapters.find(adapter => adapter.type === type)?.id;
  }

  /** Preserve the pre-repair file once; instance/workspace data is never deleted. */
  private backupBeforeAdapterRepair(): boolean {
    const backupPath = `${this.configPath}.pre-adapter-repair.bak`;
    if (existsSync(backupPath) || !existsSync(this.configPath)) return true;
    try {
      copyFileSync(this.configPath, backupPath);
      return true;
    } catch (err) {
      this.logger.warn({ err, backupPath }, "Failed to back up classicBot.yaml before adapter repair");
      return false;
    }
  }

  /**
   * Load the persisted registry. Returns true when it migrated/repaired data
   * and the caller should write the normalized registry back to disk.
   */
  private load(startup = false, override?: ConfigSource): boolean {
    if (!existsSync(this.configPath)) return false;
    try {
      const selected = override ?? this.history.read("classicBot.yaml", this.configPath, startup);
      const raw = yaml.load(selected.source) as ClassicBotYaml | null;
      if (!raw) { this.history.accepted("classicBot.yaml", this.configPath, selected); return false; }
      this.sourceDocument = structuredClone(raw);
      this.defaults = raw.defaults ?? {};
      this.reportUnquotedIds();
      this.channels.clear();
      let repaired = false;
      if (raw.channels) {
        const loaded: LoadedClassicChannel[] = [];
        for (const [key, val] of Object.entries(raw.channels)) {
          // Old format: key IS the channelId, no adapterId/instanceName fields.
          const channelId = val.channelId ?? key;
          const inferredType = inferClassicChannelType(channelId);
          const inferredAdapterId = this.adapterForType(inferredType);
          // Prefer the adapter whose platform issued the id. Unknown/custom ids
          // retain the historical primary fallback.
          const adapterId = val.adapterId
            ?? (inferredType ? inferredAdapterId : this.primaryAdapterId);
          const name = val.name ?? channelId;
          // An explicit non-primary registration carries a suffix. A legacy
          // registration always keeps its historical unsuffixed instance name
          // even when platform inference moves it away from channels[0].
          const suffixAdapter = val.adapterId && adapterId !== this.primaryAdapterId ? adapterId : undefined;
          const instanceName = val.instanceName ?? classicInstanceName(sanitizeInstanceName(name), channelId, suffixAdapter);
          loaded.push({
            persistedAdapterId: val.adapterId,
            inferredType,
            channel: {
              channelId,
              adapterId,
              name,
              instanceName,
              backend: val.backend,
              model: val.model,
              effort: val.effort,
              displayName: val.display_name,
              description: val.description,
              autoPauseAfter: val.auto_pause_after,
              collab: val.collab,
              replyTriggers: val.reply_triggers,
              preTaskCommand: val.pre_task_command,
              contextLines: val.context_lines,
              toolProgress: val.tool_progress,
              replyCompletionGuard: val.reply_completion_guard,
              quotaNotice: val.quota_notice,
              webEcho: val.web_echo === undefined ? undefined : val.web_echo === true,
              backendOptions: this.readBackendOptions(val.backend_options, key),
              createdAt: val.createdAt ?? "",
              createdBy: val.createdBy ?? "",
              ...(val.restricted_mode !== undefined ? { restrictedMode: val.restricted_mode !== false } : {}),
            },
          });
        }

        for (const entry of loaded) {
          const { channel, persistedAdapterId, inferredType } = entry;
          const inferredAdapterId = this.adapterForType(inferredType);
          const persistedType = this.adapterType(persistedAdapterId);
          const isLegacy = persistedAdapterId === undefined;
          const isCrossPlatformMisbind = !!(
            persistedAdapterId
            && inferredType
            && inferredAdapterId
            && persistedType
            && persistedType !== inferredType
          );

          if (isLegacy && channel.adapterId) {
            repaired = true;
            this.logger.warn(
              { channelId: channel.channelId, adapterId: channel.adapterId, instanceName: channel.instanceName, inferredType },
              "Migrated legacy Classic channel to inferred adapter",
            );
          }
          if (isLegacy && inferredType && !channel.adapterId) {
            this.logger.warn(
              { channelId: channel.channelId, inferredType, instanceName: channel.instanceName },
              "Classic legacy channel has no configured adapter for its platform; leaving it unbound",
            );
          }

          if (isCrossPlatformMisbind) {
            const correctlyBound = loaded.filter(candidate =>
              candidate !== entry
              && candidate.channel.channelId === channel.channelId
              && candidate.persistedAdapterId !== undefined
              && this.adapterType(candidate.persistedAdapterId) === inferredType,
            );
            if (correctlyBound.length > 0) {
              // A post-migration /start already created the right registration.
              // Keep the live/correct target, drop only the phantom registry row;
              // its instance/workspace remains on disk for manual recovery.
              repaired = true;
              this.logger.warn({
                channelId: channel.channelId,
                staleAdapterId: persistedAdapterId,
                staleInstanceName: channel.instanceName,
                activeAdapters: correctlyBound.map(candidate => candidate.persistedAdapterId),
                activeInstances: correctlyBound.map(candidate => candidate.channel.instanceName),
              }, "Removed phantom Classic channel registration; instance data retained on disk");
              continue;
            }

            channel.adapterId = inferredAdapterId;
            repaired = true;
            this.logger.warn({
              channelId: channel.channelId,
              fromAdapterId: persistedAdapterId,
              toAdapterId: inferredAdapterId,
              instanceName: channel.instanceName,
            }, "Repaired cross-platform Classic channel adapter binding");
          }

          const mapKey = this.compositeKey(channel.channelId, channel.adapterId);
          const existing = this.channels.get(mapKey);
          if (existing) {
            // Malformed/hand-edited duplicates: prefer the already normalized
            // explicit row and keep all instance data on disk.
            repaired = true;
            this.logger.warn({
              channelId: channel.channelId,
              adapterId: channel.adapterId,
              keptInstanceName: existing.instanceName,
              ignoredInstanceName: channel.instanceName,
            }, "Ignored duplicate Classic channel registration; instance data retained on disk");
            continue;
          }
          this.channels.set(mapKey, channel);
        }
      }
      this.rebuildChannelIds();
      this.lastMtime = statSync(this.configPath).mtimeMs;
      this.savedProjection = structuredClone(repaired ? raw : this.document());
      this.history.accepted("classicBot.yaml", this.configPath, selected);
      this.fallbackSource = selected.fallback ? selected : undefined;
      this.logger.info({ count: this.channels.size }, "Loaded classic channels");
      return repaired;
    } catch (err) {
      if (startup && (err instanceof ConfigStartupError || this.history.isFallback(this.configPath))) throw err;
      this.logger.warn({ err }, "Failed to load classicBot.yaml");
      return false;
    }
  }

  private document(): ClassicBotYaml {
    const obj: ClassicBotYaml = { ...this.sourceDocument, defaults: this.defaults, channels: {} };
    for (const ch of this.channels.values()) {
      const entry: Record<string, unknown> = {
        ...this.sourceDocument.channels?.[this.compositeKey(ch.channelId, ch.adapterId)],
        channelId: ch.channelId,
        instanceName: ch.instanceName,
        name: ch.name,
        createdBy: ch.createdBy,
        createdAt: ch.createdAt,
      };
      for (const key of ["adapterId", "backend", "model", "effort", "display_name", "description", "auto_pause_after", "context_lines", "tool_progress", "reply_completion_guard", "quota_notice", "reply_triggers", "web_echo", "backend_options", "collab", "pre_task_command"]) delete entry[key];
      if (ch.adapterId) entry.adapterId = ch.adapterId;
      if (ch.backend) entry.backend = ch.backend;
      if (ch.model) entry.model = ch.model;
      if (ch.effort) entry.effort = ch.effort;
      if (ch.displayName) entry.display_name = ch.displayName;
      if (ch.description) entry.description = ch.description;
      if (ch.autoPauseAfter !== undefined) entry.auto_pause_after = ch.autoPauseAfter;
      if (ch.contextLines) entry.context_lines = ch.contextLines;
      if (ch.toolProgress !== undefined) entry.tool_progress = ch.toolProgress;
      if (ch.quotaNotice !== undefined) entry.quota_notice = ch.quotaNotice;
      if (ch.replyCompletionGuard !== undefined) entry.reply_completion_guard = ch.replyCompletionGuard;
      if (ch.webEcho !== undefined) entry.web_echo = ch.webEcho;            // #2054: an explicit off survives a save
      if (ch.backendOptions && Object.keys(ch.backendOptions).length > 0) entry.backend_options = ch.backendOptions;
      if (ch.replyTriggers !== undefined) entry.reply_triggers = ch.replyTriggers;
      if (ch.collab) entry.collab = ch.collab;
      if (ch.preTaskCommand) entry.pre_task_command = ch.preTaskCommand;
      if (ch.restrictedMode !== undefined) entry.restricted_mode = ch.restrictedMode;
      obj.channels![this.compositeKey(ch.channelId, ch.adapterId)] = entry as any;
    }
    return obj;
  }

  private save(): void {
    ensureAgendHome(this.dataDir);
    const projected = this.document();
    const fresh = existsSync(this.configPath) ? yaml.load(readFileSync(this.configPath, "utf8")) as ClassicBotYaml : { defaults: {}, channels: {} };
    if (fresh !== null && (typeof fresh !== "object" || Array.isArray(fresh))) throw new Error("invalid Classic configuration");
    const next = mergeSettingsDelta(this.savedProjection, projected, fresh ?? {});
    noteSettingsWrite(this.configPath, this.savedProjection, projected);
    writeFileSync(this.configPath, YAML_HEADER + yaml.dump(next, { lineWidth: -1 }));
    this.savedProjection = structuredClone(projected);
    this.sourceDocument = structuredClone(next);
    this.history.accepted("classicBot.yaml", this.configPath, { source: readFileSync(this.configPath, "utf8"), fallback: false });
    this.fallbackSource = undefined;
    this.lastMtime = existsSync(this.configPath) ? statSync(this.configPath).mtimeMs : 0;
  }

  /** Poll for external file changes (call periodically, e.g. every 30s) */
  checkReload(): boolean {
    if (!existsSync(this.configPath)) return false;
    const mtime = statSync(this.configPath).mtimeMs;
    if (mtime <= this.lastMtime) return false;
    this.logger.info("classicBot.yaml changed — reloading");
    const repaired = this.load();
    if (repaired && this.backupBeforeAdapterRepair()) this.save();
    return true;
  }

  /** Reload immediately after an authenticated settings write. */
  reloadFromDisk(): void {
    const repaired = this.load();
    if (repaired && this.backupBeforeAdapterRepair()) this.save();
  }

  getDefaults(): Readonly<ClassicDefaults> { return this.defaults; }

  /** Check if a guild is allowed. Empty/unset/non-array lists require an access request. */
  isGuildAllowed(guildId: string): boolean {
    const list = this.defaults.allowed_guilds;
    if (!Array.isArray(list) || list.length === 0) return false;
    // String comparison, matching isAdmin. A hand-edited config can hold an
    // UNQUOTED id, which YAML parses as a number; a strict includes() then
    // never matches the string an adapter supplies, and the chat is locked out
    // with no error anywhere. Note this recovers ids below 2^53 only — a
    // Discord snowflake was already truncated at parse time and no comparison
    // can restore it, which is why load() reports those instead (see
    // normalizeId).
    return list.some(entry => String(entry) === String(guildId));
  }

  /** Check if a Telegram group is allowed. Empty/unset/non-array lists require an access request. */
  isGroupAllowed(groupId: string): boolean {
    const list = this.defaults.allowed_groups;
    if (!Array.isArray(list) || list.length === 0) return false;
    // String comparison, matching isAdmin. A hand-edited config can hold an
    // UNQUOTED id, which YAML parses as a number; a strict includes() then
    // never matches the string an adapter supplies, and the chat is locked out
    // with no error anywhere. Note this recovers ids below 2^53 only — a
    // Discord snowflake was already truncated at parse time and no comparison
    // can restore it, which is why load() reports those instead (see
    // normalizeId).
    return list.some(entry => String(entry) === String(groupId));
  }

  /** Check if a Telegram user (private chat) is allowed. Empty/unset/non-array lists require an access request. */
  isUserAllowed(userId: string): boolean {
    const list = this.defaults.allowed_users;
    if (!Array.isArray(list) || list.length === 0) return false;
    // String comparison, matching isAdmin. A hand-edited config can hold an
    // UNQUOTED id, which YAML parses as a number; a strict includes() then
    // never matches the string an adapter supplies, and the chat is locked out
    // with no error anywhere. Note this recovers ids below 2^53 only — a
    // Discord snowflake was already truncated at parse time and no comparison
    // can restore it, which is why load() reports those instead (see
    // normalizeId).
    return list.some(entry => String(entry) === String(userId));
  }

  /** Check if a user is admin. Empty/unset admin_users = no admins (secure default). */
  isAdmin(userId: string): boolean {
    const list = this.defaults.admin_users;
    return Array.isArray(list) && list.some(id => String(id) === String(userId));
  }

  /**
   * Grant access to a Discord guild / Telegram group, or promote a user to
   * ClassicBot admin, and persist. Returns what happened so the caller can say
   * so rather than claiming a change that did not occur.
   *
   * Ids are stored with String(): a Discord snowflake exceeds 2^53 and silently
   * loses precision as a YAML integer, after which the strict `includes()` in
   * the isAllowed checks stops matching it.
   *
   * Empty lists now admit nobody (#1418), so the first grant must be persisted.
   */
  private grantTo(
    field: "allowed_guilds" | "allowed_groups" | "allowed_users" | "admin_users",
    id: string,
  ): "added" | "already" {
    // Additive chat grants must start from current disk, not an old manager's
    // array projection (a confirmed Settings edit may have added another ID).
    const fresh = existsSync(this.configPath) ? yaml.load(readFileSync(this.configPath, "utf8")) as ClassicBotYaml : null;
    if (fresh?.defaults && Object.hasOwn(fresh.defaults, field)) this.defaults[field] = structuredClone(fresh.defaults[field]);
    else delete this.defaults[field];
    const value = String(id);
    const list = this.defaults[field];
    // A truncated entry can never equal the real id, so this comparison will
    // not treat it as a duplicate: the correct quoted id is ADDED ALONGSIDE the
    // broken one, which stays until a human removes it. That is the right
    // outcome — access starts working immediately, and nothing silently
    // discards a line the operator wrote.
    if (Array.isArray(list) && list.some(x => String(x) === value)) return "already";
    // Cast: a preserved out-of-range number stays a number on purpose (see
    // normalizeId). The isAllowed checks compare with String() either way, so
    // the runtime contract holds; only the declared type is narrower than what
    // a hand-edited file can contain.
    this.defaults[field] = [
      ...(Array.isArray(list) ? list.map(v => this.normalizeId(field, v)) : []),
      value,
    ] as string[];
    this.save();
    return "added";
  }

  /**
   * Coerce an existing list entry to the string form the isAllowed checks
   * compare against — but only when that is lossless.
   *
   * A YAML number below 2^53 (every Telegram group id) round-trips exactly, so
   * String() genuinely repairs it. A Discord snowflake does NOT: YAML already
   * truncated it at parse time (1234567890123456789 arrives as ...456800), so
   * String() would write a plausible-looking WRONG id back to disk and erase
   * the one clue that something is broken — that the entry is a number rather
   * than a quoted string. Leave those untouched and say so; nothing but the
   * original text can recover the id.
   */
  private normalizeId(field: string, value: unknown): unknown {
    if (typeof value !== "number") return value;
    if (Number.isSafeInteger(value)) return String(value);
    // Preserve silently: reportUnquotedIds() already names this entry once at
    // load. Logging here too would emit an error on every subsequent write for
    // a condition the operator has already been told about and cannot fix from
    // this side.
    //
    // Preserving it does NOT keep the original digits: save() re-dumps the
    // truncated number, so after the first write the file itself shows the
    // wrong id. Keeping it as a number is still worth doing — that is the only
    // signal reportUnquotedIds has to find it by — but the file cannot be the
    // source of the correct value, which is why the error says so.
    return value;
  }

  /**
   * Ids found unrecoverable at the last load. Recomputed on every load so a
   * config the operator has fixed stops reporting.
   */
  private unrecoverableIds: Array<{ field: string; value: number }> = [];

  /**
   * Ids that can never match, for surfacing somewhere an operator will actually
   * see. The load-time log alone is still silence for anyone not reading
   * daemon.log — which is the failure this whole line of work set out to remove.
   */
  getUnrecoverableIds(): ReadonlyArray<{ field: string; value: number }> {
    return this.unrecoverableIds;
  }

  /**
   * Report ids YAML has already truncated, at load rather than on first write.
   *
   * String comparison in the isAllowed checks recovers an unquoted id below
   * 2^53, so those need no warning. A Discord snowflake is different: YAML
   * parsed it into a number that lost its last digits before this code ran, so
   * no comparison can match it and nothing in the stored value can recover it.
   * Without this the symptom is a guild that simply never gets in, with no
   * error anywhere — which is the failure this change exists to remove.
   */
  private reportUnquotedIds(): void {
    this.unrecoverableIds = [];
    for (const field of ["allowed_guilds", "allowed_groups", "allowed_users", "admin_users"] as const) {
      const list = this.defaults[field];
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (typeof entry === "number" && !Number.isSafeInteger(entry)) {
          this.unrecoverableIds.push({ field, value: entry });
          this.logger.error({ field, value: entry, path: this.configPath },
            "classicBot.yaml holds an unquoted id too large for YAML — its precision was lost when the "
            + "file was parsed, so it can never match. Re-enter it as a QUOTED string taken from Discord "
            + "or Telegram: the digits currently in the file are themselves already wrong, because any "
            + "save rewrites this entry from the truncated value. Do not copy it from the file.");
        }
      }
    }
  }

  /** Allow a Discord guild to use ClassicBot. */
  allowGuild(guildId: string): "added" | "already" {
    return this.grantTo("allowed_guilds", guildId);
  }

  /** Allow a Telegram group to use ClassicBot. */
  allowGroup(groupId: string): "added" | "already" {
    return this.grantTo("allowed_groups", groupId);
  }

  /** Allow a Telegram private-chat user to start ClassicBot. */
  allowUser(userId: string): "added" | "already" {
    return this.grantTo("allowed_users", userId);
  }

  /** Promote a user to ClassicBot admin (start/stop/model on classic channels). */
  addAdminUser(userId: string): "added" | "already" {
    return this.grantTo("admin_users", userId);
  }

  /** Set the model override for the channel owning `instanceName` and persist. Returns true if found. */
  setModelByInstance(instanceName: string, model: string): boolean {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) { ch.model = model; this.save(); return true; }
    }
    return false;
  }

  /** Keep the running room's effort unchanged if the new level cannot be saved. */
  setEffortByInstance(instanceName: string, effort: string): boolean {
    const room = this.getAll().find(ch => ch.instanceName === instanceName);
    if (!room) return false;
    const previous = room.effort;
    room.effort = effort;
    try {
      this.save();
      return true;
    } catch (err) {
      room.effort = previous;
      this.logger.warn({ err, instanceName }, "Failed to save Classic room effort");
      return false;
    }
  }

  /** Persist agent-selected identity for a Classic instance. */
  setDisplayNameByInstance(instanceName: string, displayName: string): boolean {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) {
        ch.displayName = displayName;
        this.save();
        return true;
      }
    }
    return false;
  }

  /** Persist agent-selected role/description for a Classic instance. */
  setDescriptionByInstance(instanceName: string, description: string): boolean {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) {
        ch.description = description;
        this.save();
        return true;
      }
    }
    return false;
  }

  /** Toggle collab mode for a channel. Returns new state. */
  toggleCollab(channelId: string, adapterId?: string): boolean {
    const ch = this.find(channelId, adapterId);
    if (!ch) return false;
    ch.collab = !ch.collab;
    this.save();
    return ch.collab;
  }

  isCollab(channelId: string, adapterId?: string): boolean {
    return this.find(channelId, adapterId)?.collab ?? false;
  }

  getPreTaskCommand(channelId: string, adapterId?: string): string | undefined {
    return this.find(channelId, adapterId)?.preTaskCommand;
  }

  /** Context lines fallback: per-channel → defaults → 5 */
  getContextLines(channelId: string, adapterId?: string): number {
    const ch = this.find(channelId, adapterId);
    if (ch?.contextLines != null) return ch.contextLines;
    if (this.defaults.context_lines != null) return this.defaults.context_lines;
    return 5;
  }

  /** Backend fallback: per-channel → classic defaults → fleetDefault → "claude-code" */
  getBackend(channelId: string, adapterId?: string, fleetDefault?: string): string {
    const ch = this.find(channelId, adapterId);
    return ch?.backend || this.defaults.backend || fleetDefault || "claude-code";
  }

  /** A channel's own backend_options (#1220), or undefined. */
  getBackendOptionsByInstance(instanceName: string): BackendOptions | undefined {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) return ch.backendOptions;
    }
    return undefined;
  }

  /**
   * The login a channel's agent runs on: its own backend_options over the fleet
   * defaults', read strictly (classic-bindings.ts) — the same options and the
   * same rule startClassicInstance launches with, so binding, status and reload
   * cannot disagree with the launch. An invalid setting is "invalid", never
   * quietly the shared login or the default.
   */
  getCredentialProfileByInstance(
    instanceName: string,
    fleetDefaults: { backend?: string; backend_options?: BackendOptions } | undefined,
  ): ClassicProfile {
    const backend = this.getBackendByInstance(instanceName, fleetDefaults?.backend);
    return classicProfile(this.getBackendOptionsByInstance(instanceName), fleetDefaults?.backend_options, backend);
  }

  /** Read a channel's backend_options, reporting what will not take effect (as the fleet.yaml validator does). */
  private readBackendOptions(raw: unknown, key: string): BackendOptions | undefined {
    const { options, problems } = normalizeBackendOptions(raw);
    for (const problem of problems) {
      this.logger.warn({ where: `classicBot.yaml channels.${key}.backend_options${problem.path ? `.${problem.path}` : ""}` }, problem.message);
    }
    return options;
  }

  /** Get model for a channel — channel override → defaults → fleet default */
  getModel(channelId: string, adapterId?: string, fleetDefault?: string, fleetBackend?: string): string | undefined {
    const ch = this.find(channelId, adapterId);
    const backend = this.getBackend(channelId, adapterId, fleetBackend);
    return ch?.model || scopedDefaultModel(backend, {
      backend: this.defaults.backend || fleetBackend, model: this.defaults.model,
    }) || scopedDefaultModel(backend, { backend: fleetBackend, model: fleetDefault });
  }

  /** Auto-pause fallback: per-channel → Classic defaults → fleet default. */
  getAutoPauseAfter(channelId: string, adapterId?: string, fleetDefault?: number): number | undefined {
    const ch = this.find(channelId, adapterId);
    return ch?.autoPauseAfter ?? this.defaults.auto_pause_after ?? fleetDefault;
  }

  getAutoPauseAfterByInstance(instanceName: string, fleetDefault?: number): number | undefined {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) return this.getAutoPauseAfter(ch.channelId, ch.adapterId, fleetDefault);
    }
    return this.defaults.auto_pause_after ?? fleetDefault;
  }

  /** Tool-progress fallback: channel → Classic defaults → fleet defaults → off. */
  getToolProgress(
    channelId: string,
    adapterId?: string,
    fleetDefault?: InstanceConfig["tool_progress"],
  ): InstanceConfig["tool_progress"] {
    return this.find(channelId, adapterId)?.toolProgress
      ?? this.defaults.tool_progress
      ?? fleetDefault
      ?? "off";
  }

  getToolProgressByInstance(
    instanceName: string,
    fleetDefault?: InstanceConfig["tool_progress"],
  ): InstanceConfig["tool_progress"] {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) return this.getToolProgress(ch.channelId, ch.adapterId, fleetDefault);
    }
    return this.defaults.tool_progress ?? fleetDefault ?? "off";
  }

  /** Reply-guard fallback: channel → Classic defaults → fleet defaults → true. */
  getReplyCompletionGuard(channelId: string, adapterId?: string, fleetDefault?: boolean): boolean {
    return this.find(channelId, adapterId)?.replyCompletionGuard
      ?? this.defaults.reply_completion_guard
      ?? fleetDefault
      ?? true;
  }

  getReplyCompletionGuardByInstance(instanceName: string, fleetDefault?: boolean): boolean {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) {
        return this.getReplyCompletionGuard(ch.channelId, ch.adapterId, fleetDefault);
      }
    }
    return this.defaults.reply_completion_guard ?? fleetDefault ?? true;
  }

  /** Room → Classic defaults → fleet default → built-in off; explicit false wins. */
  getReplyTriggers(channelId: string, adapterId?: string, fleetDefault?: boolean): boolean {
    return this.find(channelId, adapterId)?.replyTriggers ?? this.defaults.reply_triggers ?? fleetDefault ?? DEFAULT_REPLY_TRIGGERS;
  }

  getReplyTriggersByInstance(instanceName: string, fleetDefault?: boolean): boolean {
    const ch = [...this.channels.values()].find(c => c.instanceName === instanceName);
    return ch ? this.getReplyTriggers(ch.channelId, ch.adapterId, fleetDefault)
      : this.defaults.reply_triggers ?? fleetDefault ?? DEFAULT_REPLY_TRIGGERS;
  }

  /** Get backend for an instance by name */
  getBackendByInstance(instanceName: string, fleetDefault?: string): string {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) return ch.backend || this.defaults.backend || fleetDefault || "claude-code";
    }
    return this.defaults.backend || fleetDefault || "claude-code";
  }

  getChannelIdByInstance(instanceName: string): string | undefined {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) return ch.channelId;
    }
    return undefined;
  }

  /** The bot adapter that owns an instance's channel (for restart rebind). */
  getAdapterIdByInstance(instanceName: string): string | undefined {
    for (const ch of this.channels.values()) {
      if (ch.instanceName === instanceName) return ch.adapterId;
    }
    return undefined;
  }

  /**
   * Resolve the instance a given bot should route to in a channel. Returns
   * undefined if this adapter has no agent here (e.g. a sibling same-guild bot
   * that never ran /start) — callers must NOT fall back to another bot's agent.
   */
  getInstanceByChannel(channelId: string, adapterId?: string): string | undefined {
    return this.find(channelId, adapterId)?.instanceName;
  }

  /** Instance name for a new registration, applying the primary-adapter naming rule. */
  deriveInstanceName(channelName: string, channelId: string, adapterId?: string): string {
    const suffixAdapter = adapterId && adapterId !== this.primaryAdapterId ? adapterId : undefined;
    return classicInstanceName(sanitizeInstanceName(channelName || channelId), channelId, suffixAdapter);
  }

  /** Whether ANY bot has an agent in this channel (adapter-independent). O(1). */
  hasChannel(channelId: string): boolean {
    return this.channelIds.has(channelId);
  }

  /** Exact per-bot check. adapterId omitted matches only a legacy entry. */
  isClassicChannel(channelId: string, adapterId?: string): boolean { return !!this.find(channelId, adapterId); }
  get(channelId: string, adapterId?: string): ClassicChannel | undefined { return this.find(channelId, adapterId); }
  getQuotaNoticeByInstance(name: string): InstanceConfig["quota_notice"] { return this.getAll().find(ch => ch.instanceName === name)?.quotaNotice; }

  getAll(): ClassicChannel[] { return [...this.channels.values()]; }

  register(channelId: string, adapterId: string | undefined, instanceName: string, channelName: string, userId: string, backend?: string, restricted = true): ClassicChannel {
    const ch: ClassicChannel = {
      channelId,
      adapterId,
      name: channelName,
      instanceName,
      ...(backend ? { backend } : {}),
      createdAt: new Date().toISOString(),
      createdBy: userId,
      restrictedMode: restricted,
    };
    this.channels.set(this.compositeKey(channelId, adapterId), ch);
    this.rebuildChannelIds();
    this.save();
    this.logger.info({ channelId, adapterId, instanceName }, "Registered classic channel");
    return ch;
  }

  setRestrictedMode(instanceName: string, restricted: boolean): void {
    const channel = this.getAll().find(value => value.instanceName === instanceName);
    if (!channel) throw Error("Classic room not found");
    const previous = channel.restrictedMode;
    channel.restrictedMode = restricted;
    try { this.save(); } catch (error) { channel.restrictedMode = previous; throw error; }
  }

  unregister(channelId: string, adapterId?: string): ClassicChannel | undefined {
    const ch = this.find(channelId, adapterId);
    if (!ch) return undefined;
    this.channels.delete(this.compositeKey(ch.channelId, ch.adapterId));
    this.rebuildChannelIds();
    this.save();
    this.logger.info({ channelId, adapterId: ch.adapterId, instanceName: ch.instanceName }, "Unregistered classic channel");
    return ch;
  }

  static chatLogDir(instanceName: string): string {
    return join(getAgendHome(), "workspaces", instanceName, "chat-logs");
  }

  /** #2940: the lines written per message key — what a deleted message, or one of our status bubbles, takes out. */
  static readonly loggedLines = new ChatLogLines();

  /**
   * `messageKey` (#2940): the message's platform-and-place identity (chat-log-ids.ts discordMessageKey), when it is one
   * whose line may be taken out again; the line's exact place is then recorded (only when this append is provably it).
   */
  static logMessage(instanceName: string, username: string, text: string, timestamp: Date, replyToText?: string, messageKey?: string): void {
    const logDir = ClassicChannelManager.chatLogDir(instanceName);
    mkdirSync(logDir, { recursive: true, mode: 0o700 });
    const tz = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const localStr = timestamp.toLocaleString("sv-SE", { timeZone: tz, hour12: false }).replace(" ", "T");
    const dateStr = localStr.slice(0, 10);
    const logFile = join(logDir, `${dateStr}.log`);
    const replyPrefix = replyToText ? `[reply: ${replyToText.slice(0, 100)}] ` : "";
    const line = `[${localStr}] <${username}> ${replyPrefix}${text}\n`;
    let before = 0;
    try { before = statSync(logFile).size; } catch { /* a new file */ }
    appendFileSync(logFile, line);
    if (messageKey) {
      // Its place: where the file ended before this append — only when the file grew by exactly this line.
      try {
        const after = statSync(logFile);
        if (after.size === before + Buffer.byteLength(line, "utf8")) ClassicChannelManager.loggedLines.record(messageKey, logFile, after.ino, before, line);
      } catch { /* not recorded: it simply cannot be taken out later */ }
    }
  }

  /** Delete chat log files older than retentionDays. Dates parsed as local to avoid UTC off-by-one. */
  rotateLogs(retentionDays = 7): number {
    let deleted = 0;
    const cutoff = Date.now() - retentionDays * 86400_000;
    for (const ch of this.channels.values()) {
      const logDir = ClassicChannelManager.chatLogDir(ch.instanceName);
      if (!existsSync(logDir)) continue;
      for (const file of readdirSync(logDir)) {
        const match = file.match(/^(\d{4})-(\d{2})-(\d{2})\.log$/);
        if (!match) continue;
        const fileDate = new Date(+match[1], +match[2] - 1, +match[3]).getTime();
        if (fileDate < cutoff) { unlinkSync(join(logDir, file)); deleted++; }
      }
    }
    if (deleted > 0) this.logger.info({ deleted }, "Rotated classic channel chat logs");
    return deleted;
  }
}
