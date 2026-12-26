import { NEW_FLEET_IDLE_MINUTES } from "./config.js";
import { ensureAgendHome } from "./agend-home.js";
import { createInterface } from "node:readline/promises";
import { writeFileSync, readFileSync, existsSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { discordInviteUrl } from "./discord-permissions.js";
import { writeSecretFile, type SecretWriteResult } from "./secret-file.js";
// The same probes the Settings wizard makes — one copy, one behaviour.
import { awaitDiscordUserMessage, awaitTelegramGroupStart, isAdminUserId, isDiscordSnowflake, listDiscordGuilds, TelegramPollConflictError, verifyDiscordToken } from "./provider-probe.js";
import { t } from "./locale.js";
import { join, resolve } from "node:path";
import { homedir, platform } from "node:os";
import { stdin, stdout } from "node:process";
import { execSync, spawnSync as spawnSyncImpl } from "node:child_process";
import yaml from "js-yaml";
// M-4386: fleet.yaml is read keeping long platform IDs as text, so a write-back never rounds them.
import { loadYamlKeepingIds } from "./yaml-id-safe.js";
import { chatConnections } from "./web-only-fleet.js";
import { BACKENDS, validateBotToken, verifyBotToken } from "./setup-wizard.js";
import { ensureWorkspaceGit, getAgendHome } from "./paths.js";
import { envLineKey, parseEnvText } from "./env-file.js";
import { setupGuideUrl } from "./setup-guide.js";
import { canonicalCliEntry, delayedSelfCommand } from "./cli-entry.js";
import { dashboardLines, dashboardPort, webOnlyConfigFile } from "./next-steps.js";
import { platformGeneralPlan } from "./platform-general.js";
import { quickstartReload } from "./fleet-pid-signal.js";
import { beginSetup, dropAnswers, readSetupProgress, saveAnswers, savedPlatform, setupUnfinished, type SavedPlatform, type SetupAnswers } from "./setup-progress.js";
import { finishSetup, yes } from "./setup-finish.js";

/** `agend restart` in 2 s, on this Node and this CLI (C5: never `sh -c agend …` through PATH): the service-aware
 *  restart — systemd unit, launchd job or detached hand-off (#2356; never the in-process `fleet restart --reload`). */
const delayedRestart = (): [string, string[]] => {
  const c = delayedSelfCommand(2, ["restart"]);
  return [c.command, c.args];
};
export { SETUP_GUIDE_URLS, setupGuideUrl } from "./setup-guide.js";

const DATA_DIR = getAgendHome();
const FLEET_CONFIG_PATH = join(DATA_DIR, "fleet.yaml");
const ENV_PATH = join(DATA_DIR, ".env");

/**
 * .env holds the bot tokens. If it could not be made owner-only, say so here —
 * quickstart is interactive, so this is the one moment a human is watching and
 * can actually fix it. Not fatal: an exposed token still works, and aborting
 * setup over a permission bit would be worse than warning about it.
 */
function warnIfEnvNotPrivate(result: SecretWriteResult): void {
  if (result.ok) return;
  console.log(`  ⚠️  ${ENV_PATH} is not owner-only (${result.reason ?? "unknown"}).`);
  console.log(`     It contains your bot token. Fix with: chmod 600 ${ENV_PATH}`);
}

// ── ANSI helpers ─────────────────────────────────────────

const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;

// ── Backend detection ────────────────────────────────────

function detectBackends(): typeof BACKENDS {
  return BACKENDS.filter(b => {
    try {
      execSync(`which ${b.binary}`, { stdio: "pipe" });
      return true;
    } catch { return false; }
  });
}

// ── Group + User ID auto-detect via Telegram polling ─────

// ── Discord bot verification ─────────────────────────────

// ── Telegram group + user detection ──────────────────────

const DETECT_TIMEOUT = 3 * 60_000;

async function detectGroupAndUser(
  token: string,
): Promise<{ groupId: number; userId: number }> {
  const start = Date.now();
  let offset = 0;
  while (Date.now() - start < DETECT_TIMEOUT) {
    process.stdout.write(`  Waiting for message... ${dim("(Ctrl+C to cancel)")}\r`);
    const slice = await awaitTelegramGroupStart(token, { deadlineMs: 30_000, offset });
    offset = slice.offset;
    if (slice.found) {
      process.stdout.write("\x1b[2K"); // clear line
      return slice.found;
    }
  }
  throw new Error("Timed out (3 min). Please run `agend quickstart` again.");
}

// ── Project roots detection ──────────────────────────────

function detectProjectRoots(): { path: string; gitCount: number }[] {
  const home = homedir();
  const candidates = platform() === "darwin"
    ? ["Documents", "Projects", "Developer"]
    : ["projects", "src", "workspace", "code"];

  const results: { path: string; gitCount: number }[] = [];
  for (const name of candidates) {
    const dir = join(home, name);
    if (!existsSync(dir)) continue;
    try {
      const entries = readdirSync(dir);
      const gitCount = entries.filter(e => {
        try { return statSync(join(dir, e, ".git")).isDirectory(); } catch { return false; }
      }).length;
      results.push({ path: dir, gitCount });
    } catch { continue; }
  }
  results.sort((a, b) => b.gitCount - a.gitCount);
  return results;
}

// ── ClassicBot guild append helper ───────────────────────

const CLASSIC_BOT_PATH = join(DATA_DIR, "classicBot.yaml");

/**
 * Add `newUsers` to the allowed_users of the chosen connection in `config`.
 * Supports both channel-shaped (singular) and channels-shaped (array) files.
 * For multi-connection files, `pickIndex` selects the target (default: 0).
 * Never writes a phantom `channel:` key into a channels-shaped file.
 * Exported for direct testing.
 */
export function addAllowedUsersToConfig(
  config: Record<string, any>,
  newUsers: string[],
  pickIndex = 0,
): void {
  let channelTarget: Record<string, any>;
  if (config.channels && Array.isArray(config.channels)) {
    channelTarget = config.channels[Math.max(0, Math.min(config.channels.length - 1, pickIndex))];
  } else {
    config.channel ??= {};
    channelTarget = config.channel;
  }
  const existing: string[] = channelTarget?.access?.allowed_users ?? [];
  for (const uid of newUsers) {
    if (!existing.includes(uid)) existing.push(uid);
  }
  (channelTarget.access ??= { mode: "locked" }).allowed_users = existing;
}

/**
 * Write a backup of `configPath` to `<configPath>.bak-<now>` using atomicWriteFileSync.
 * Throws on failure — callers must abort the overwrite if backup fails (fail-closed).
 * Returns the backup path on success.
 * Exported for direct testing.
 */
export async function backupFleetConfig(configPath: string, now = Date.now()): Promise<string> {
  const { atomicWriteFileSync } = await import("./atomic-write.js");
  const backupPath = `${configPath}.bak-${now}`;
  atomicWriteFileSync(backupPath, readFileSync(configPath, "utf-8"), { mode: 0o600 });
  return backupPath;
}


async function maybeUpdateClassicBot(rl: import("node:readline/promises").Interface): Promise<void> {
  if (!existsSync(CLASSIC_BOT_PATH)) return;
  const config = yaml.load(readFileSync(CLASSIC_BOT_PATH, "utf-8")) as Record<string, any>;
  let changed = false;

  // ── Add allowed guilds ──
  const addGuilds = await rl.question(`\n  classicBot.yaml found. Add allowed guilds? [y/N] `);
  if (addGuilds.toLowerCase() === "y") {
    const guilds: string[] = ((config as any)?.defaults?.allowed_guilds ?? []).map(String);
    console.log(`  Current allowed guilds: ${guilds.join(", ") || "(none)"}`);

    const token = readDiscordToken();
    if (token) {
      const available = await listDiscordGuilds(token);
      if (available.length > 0) {
        const unregistered = available.filter(g => !guilds.includes(g.id));
        if (unregistered.length > 0) {
          console.log(`\n  Bot is in these servers:`);
          for (let i = 0; i < unregistered.length; i++) {
            console.log(`    ${i + 1}. ${unregistered[i].name} ${dim(`(${unregistered[i].id})`)}`);
          }
          console.log(`    0. Skip`);
          while (true) {
            const choice = (await rl.question("  Add server [0]: ")).trim();
            if (!choice || choice === "0") break;
            const idx = parseInt(choice, 10) - 1;
            if (idx >= 0 && idx < unregistered.length) {
              guilds.push(unregistered[idx].id);
              console.log(`  ${green("✓")} Added: ${unregistered[idx].name} (${unregistered[idx].id})`);
              unregistered.splice(idx, 1);
              if (unregistered.length === 0) break;
            }
          }
        } else {
          console.log(`  All servers already in allowed list.`);
        }
      }
    }
    while (true) {
      const gid = (await rl.question("  Add guild ID manually (Enter to finish): ")).trim();
      if (!gid) break;
      if (guilds.includes(gid)) { console.log(`  Already in list.`); continue; }
      guilds.push(gid);
      console.log(`  ${green("✓")} Added: ${gid}`);
    }
    ((config as any).defaults ??= {}).allowed_guilds = guilds;
    changed = true;
  }

  // ── Add admin users ──
  const addAdmins = await rl.question(`  Add admin users? [y/N] `);
  if (addAdmins.toLowerCase() === "y") {
    const admins: string[] = ((config as any)?.defaults?.admin_users ?? []).map(String);
    console.log(`  Current admin users: ${admins.join(", ") || "(none)"}`);
    while (true) {
      const uid = (await rl.question("  Add user ID (Enter to finish): ")).trim();
      if (!uid) break;
      if (admins.includes(uid)) { console.log(`  Already in list.`); continue; }
      admins.push(uid);
      console.log(`  ${green("✓")} Added: ${uid}`);
    }
    ((config as any).defaults ??= {}).admin_users = admins;
    changed = true;
  }

  if (changed) {
    writeFileSync(CLASSIC_BOT_PATH, `# ClassicBot Configuration\n${yaml.dump(config, { quotingType: '"', forceQuotes: false })}`);
    console.log(`  ${green("✓")} Updated ${CLASSIC_BOT_PATH}`);
  }
}

/** The first Discord connection of a fleet.yaml as written (M-5292: never an ignored `channel` beside `channels`, nor another platform's). */
export function discordConnection(fleet: Record<string, any> | null | undefined): Record<string, any> | undefined {
  return chatConnections<Record<string, any>>(fleet).find(c => c?.type === "discord");
}

/** Read Discord bot token from .env (uses bot_token_env from fleet.yaml) */
function readDiscordToken(): string | null {
  if (!existsSync(ENV_PATH)) return null;
  const content = readFileSync(ENV_PATH, "utf-8");
  // Try bot_token_env from fleet.yaml first
  if (existsSync(FLEET_CONFIG_PATH)) {
    try {
      const fleet = loadYamlKeepingIds(readFileSync(FLEET_CONFIG_PATH, "utf-8")) as Record<string, any>;
      const envName = discordConnection(fleet)?.bot_token_env;
      if (envName) {
        const m = content.match(new RegExp(`^${envName}=(\\S+)`, "m"));
        if (m) return m[1];
      }
    } catch { /* ignore */ }
  }
  // Fallback: common Discord token env var names
  const match = content.match(/^(?:AGEND_DISCORD_TOKEN|DISCORD_TOKEN)=(\S+)/m);
  return match?.[1] ?? null;
}

// ── Platform flow results ────────────────────────────────

interface PlatformResult {
  type: "telegram" | "discord";
  token: string;
  tokenEnvName: string;
  botUsername: string;
  groupId: string;
  userId: string;
  generalChannelId?: string;
}

/** M-5487: a token kept from a setup that was stopped (checked again before it is used), and where a checked one is kept. */
interface TokenMemory {
  token?: string | null; keep?(tokenEnvName: string, token: string): void;
  /** M-5507: the Discord IDs answered before the stop, and where each new one is kept. Used only with the kept token: another bot has other servers. */
  ids?: { groupId?: string; userId?: string }; keepIds?(ids: { groupId?: string; userId?: string }): void;
}

/** `step`: "Step 3/4" when it is a step of the whole setup (#1519 P7); none when it adds a platform later. */
async function runTelegramFlow(rl: import("node:readline/promises").Interface, step?: string, memory: TokenMemory = {}): Promise<PlatformResult> {
  console.log(bold(step ? `${step}: Telegram Bot` : "Telegram Bot"));
  console.log(`  1. Open BotFather: ${dim("https://t.me/BotFather")}`);
  console.log(`  2. Send /newbot and pick a name`);
  console.log(`  3. Copy the token`);
  console.log(`  📖 Setup guide: ${dim(setupGuideUrl("telegram"))}\n`);

  let token = "";
  let botUsername = "";
  const tokenEnvName = "AGEND_BOT_TOKEN";
  const kept = memory.token && validateBotToken(memory.token) ? await verifyBotToken(memory.token) : null;
  if (kept?.valid) {
    token = memory.token!; botUsername = kept.username ?? "";
    console.log(`  ${green("✓")} ${t("setup.resume.kept", "Bot", `@${botUsername}`)}\n`);
  }
  while (!token) {
    const typed = (await rl.question("  Paste token: ")).trim();
    if (!validateBotToken(typed)) {
      console.log(`  ${yellow("Invalid format.")} Should look like: 123456789:ABCdef...`);
      continue;
    }
    const result = await verifyBotToken(typed);
    if (!result.valid) {
      console.log(`  ${yellow("Token rejected by Telegram.")} Try again.`);
      continue;
    }
    token = typed;
    botUsername = result.username ?? "";
    memory.keep?.(tokenEnvName, token);
    console.log(`  ${green("✓")} Bot verified: @${botUsername}\n`);
  }

  console.log(`  Add @${botUsername} to a Telegram group, then send /start in the group.\n`);
  let detected: { groupId: number; userId: number };
  try {
    detected = await detectGroupAndUser(token);
  } catch (err) {
    if (err instanceof TelegramPollConflictError) {
      // getUpdates has one consumer. Before the shared probe reported this, the
      // CLI polled against the other reader and timed out after three silent
      // minutes; now it says what is wrong and how to get past it.
      console.log(`\n  ${yellow("!")} Another process is already reading this bot's updates.`);
      console.log(`    A running AgEnD, or a second quickstart, is polling the same token.`);
      console.log(`    Stop it (${dim("agend stop")}) and try again, or enter the group id by hand in Settings.\n`);
    }
    throw err;
  }
  const groupId = String(detected.groupId);
  const userId = String(detected.userId);
  console.log(`  ${green("✓")} Group: ${groupId} | User: ${userId}\n`);

  return { type: "telegram", token, tokenEnvName, botUsername, groupId, userId };
}

/** The person's own account: seen in the server and confirmed, or typed. */
async function askDiscordAdmin(rl: import("node:readline/promises").Interface, token: string, groupId: string, botUsername: string): Promise<string> {
  console.log(`\n  ${t("setup.discord_admin.connecting")}`);
  const stop = new AbortController(), onClose = () => stop.abort();
  rl.once("close", onClose);
  let candidate;
  try {
    candidate = await awaitDiscordUserMessage(token, groupId, {
      deadlineMs: 30_000, signal: stop.signal,
      onReady: () => console.log(`  ${t("setup.discord_admin.wait", groupId, botUsername)}`),
    });
  } finally { rl.off("close", onClose); }
  if (stop.signal.aborted) throw new Error(t("setup.admin.cancelled"));
  let userId = "";
  if (candidate) {
    console.log(`  ${t("setup.discord_admin.found", candidate.username, candidate.userId)}`);
    if (/^(y|yes)$/i.test((await rl.question(`  ${t("setup.discord_admin.confirm")} `)).trim())) userId = candidate.userId;
  } else console.log(`  ${t("setup.discord_admin.not_found")}`);
  if (!userId) console.log(`  ${t("setup.discord_admin.manual_help")}`);
  while (!isAdminUserId("discord", userId)) {
    userId = (await rl.question(`  ${t("setup.discord_admin.manual")} `)).trim();
    if (!isAdminUserId("discord", userId)) console.log(`  ${yellow(t("setup.admin.discord_invalid"))}`);
  }
  return userId;
}

export async function runDiscordFlow(rl: import("node:readline/promises").Interface, step?: string, memory: TokenMemory = {}): Promise<PlatformResult> {
  console.log(bold(step ? `${step}: Discord Bot` : "Discord Bot"));
  console.log(`  1. Go to Discord Developer Portal: ${dim("https://discord.com/developers/applications")}`);
  console.log(`  2. New Application → Bot → Reset Token → Copy`);
  console.log(`  3. Enable ${bold("Message Content Intent")} under Bot → Privileged Gateway Intents`);
  console.log(`  📖 Setup guide: ${dim(setupGuideUrl("discord"))}\n`);

  let token = "";
  let botUsername = "";
  const tokenEnvName = "AGEND_DISCORD_TOKEN";
  const kept = memory.token ? await verifyDiscordToken(memory.token) : null;
  if (kept?.valid) {
    token = memory.token!; botUsername = kept.username ?? "";
    console.log(`  ${green("✓")} ${t("setup.resume.kept", "Bot", botUsername)}\n`);
  }
  while (!token) {
    const typed = (await rl.question("  Paste bot token: ")).trim();
    if (!typed) continue;
    const result = await verifyDiscordToken(typed);
    if (!result.valid) {
      console.log(`  ${yellow("Token rejected by Discord.")} Try again.`);
      continue;
    }
    token = typed;
    botUsername = result.username ?? "";
    memory.keep?.(tokenEnvName, token);
    memory.keepIds?.({});   // another bot: the IDs from before are not its own
    console.log(`  ${green("✓")} Bot verified: ${botUsername}\n`);
  }

  const ids = kept?.valid ? memory.ids ?? {} : {};
  let groupId = "";
  const guilds = await listDiscordGuilds(token);
  // The server answered last time, if the bot is still in it (or still in none: then the ID was typed).
  const same = guilds.find(g => g.id === ids.groupId);
  if (ids.groupId && (same || guilds.length === 0)) {
    groupId = ids.groupId;
    keptLine("Guild", same ? `${same.name} (${groupId})` : groupId);
  } else if (guilds.length === 0) {
    console.log(`  Bot is not in any server. Invite it first:`);
    console.log(`  ${dim("https://discord.com/developers/applications → OAuth2 → URL Generator")}`);
    console.log(`  Scopes: bot | Permissions: Send Messages, Read Message History, Manage Channels\n`);
    // Only an ID: a bot token pasted here by mistake would end up in the answers file and in fleet.yaml.
    while (!isDiscordSnowflake(groupId)) {
      groupId = (await rl.question("  Paste Guild ID: ")).trim();
      if (!isDiscordSnowflake(groupId)) console.log(`  ${yellow(t("setup.discord_id_invalid"))}`);
    }
  } else if (guilds.length === 1) {
    groupId = guilds[0].id;
    console.log(`  ${green("✓")} Guild: ${guilds[0].name} (${groupId})`);
  } else {
    console.log("  Bot is in multiple servers:");
    for (let i = 0; i < guilds.length; i++) {
      console.log(`    ${i + 1}. ${guilds[i].name} ${dim(`(${guilds[i].id})`)}`);
    }
    const gChoice = await rl.question(`  Choose [1]: `);
    const gIdx = Math.max(0, Math.min(guilds.length - 1, parseInt(gChoice || "1", 10) - 1));
    groupId = guilds[gIdx].id;
    console.log(`  ${green("✓")} Guild: ${guilds[gIdx].name}`);
  }
  memory.keepIds?.({ groupId });

  let userId = "";
  if (ids.userId && isAdminUserId("discord", ids.userId)) {
    userId = ids.userId;
    keptLine("User", userId);
  } else {
    userId = await askDiscordAdmin(rl, token, groupId, botUsername);
    console.log(`  ${green("✓")} User: ${userId}\n`);
  }
  memory.keepIds?.({ groupId, userId });

  console.log(`\n  To get a Channel ID for the General channel:`);
  console.log(`  Right-click the text channel → ${bold("Copy Channel ID")}\n`);
  let generalChannelId = "";
  while (!isDiscordSnowflake(generalChannelId)) {   // only an ID, as for the server
    generalChannelId = (await rl.question("  Paste General Channel ID (required): ")).trim();
    if (!generalChannelId) {
      console.log(`  ${yellow("⚠")} General Channel ID is required for Discord. The General dispatcher needs a channel to operate in.`);
    } else if (!isDiscordSnowflake(generalChannelId)) console.log(`  ${yellow(t("setup.discord_id_invalid"))}`);
  }
  console.log(`  ${green("✓")} General Channel: ${generalChannelId}\n`);

  return { type: "discord", token, tokenEnvName, botUsername, groupId, userId, generalChannelId: generalChannelId || undefined };
}

/** Build a channel config object from a PlatformResult */
/**
 * The fleet.yaml a quickstart writes for a new fleet (or a fresh start, the old one backed up first): its connections,
 * project roots and defaults.
 */
export function newQuickstartFleet(platforms: PlatformResult[], projectRoots: string[], backend: string): Record<string, any> {
  const fleetObj: Record<string, any> = {};
  if (platforms.length === 1) {
    // Single platform: use channel (singular) for simplicity
    fleetObj.channel = buildChannelConfig(platforms[0]);
    delete fleetObj.channel.id; // not needed for single
  } else {
    // Multi-platform: use channels array
    fleetObj.channels = platforms.map(p => buildChannelConfig(p));
  }
  if (projectRoots.length > 0) fleetObj.project_roots = projectRoots;
  // #2598: a new kiro fleet runs kiro's TUI engine (an entry without kiro_ui would be classic).
  // S-341, C23: a new fleet's agents are all new: "Only AgEnD connectors" on.
  fleetObj.defaults = { backend, auto_pause_after: NEW_FLEET_IDLE_MINUTES, ...(backend === "kiro-cli" ? { kiro_ui: "tui" } : {}), only_agend_connectors: true };
  return fleetObj;
}

/**
 * #2910 (the user, hmsg-41f549f7: web first): a web-only fleet — no channel, no token — and its one agent, bound to
 * no connection (the setup page's web-only write, src/quickstart-api.ts draftWebOnly, makes the same entry).
 */
export function newWebOnlyFleet(projectRoots: string[], backend: string, agent: { name: string; workingDirectory: string; ownWorkspace?: boolean }): Record<string, any> {
  const fleetObj = newQuickstartFleet([], projectRoots, backend);
  delete fleetObj.channels;
  // alpha.3: an agent called `general` is the General by its name — ticked when it works in its own workspace (the
  // fleet's ticked General, as the setup page makes it), unticked in a folder of the user's (#2744): never half a General.
  const general = agent.name === "general" ? { general_topic: agent.ownWorkspace === true } : {};
  fleetObj.instances = { [agent.name]: { working_directory: agent.workingDirectory, backend, ...general } };
  return fleetObj;
}

/**
 * #3095: a fresh quickstart's first question — this machine is my own fleet (Enter, "1", anything else) unless "2", a team
 * Hub (experimental; `agend hub init`). The fleet is the default, so Enter keeps quickstart as it was.
 */
export function quickstartMachine(answer: string): "fleet" | "hub" {
  return answer.trim() === "2" ? "hub" : "fleet";
}

/** #2910: the first question — web only (Enter, "1", anything else) unless "2", with a bot. Web is the default. */
export function quickstartMode(answer: string): "web" | "bot" {
  return answer.trim() === "2" ? "bot" : "web";
}

/** #2910 review: a typed folder — `~` and `~/…` are the home directory; anything else must be absolute (else null). */
export function firstAgentFolder(typed: string): string | null {
  if (typed === "~" || typed.startsWith("~/")) return resolve(homedir() + typed.slice(1));
  return typed.startsWith("/") ? resolve(typed) : null;
}

/** #2910: the agent's own workspace is made as the setup page makes it (a typed folder is the user's: left alone). */
export function prepareFirstAgent(agent: { workingDirectory: string; ownWorkspace: boolean }): void {
  if (!agent.ownWorkspace) return;
  try { mkdirSync(agent.workingDirectory, { recursive: true, mode: 0o700 }); ensureWorkspaceGit(agent.workingDirectory); } catch { /* best effort */ }
}

/**
 * #2910 review: "start fresh" from a bot fleet to web only — the old fleet's bot tokens leave .env (the daemon loads
 * .env into every agent's environment), after the whole file is kept as a backup. Other secrets in it stay. Returns the
 * keys taken out and the backup's path, or null when there was nothing to take out.
 */
export function retireOldBotTokens(envPath: string, oldFleet: unknown, now = Date.now()): { keys: string[]; backup: string } | null {
  const cfg = (oldFleet && typeof oldFleet === "object" ? oldFleet : {}) as { channel?: { bot_token_env?: unknown }; channels?: Array<{ bot_token_env?: unknown }> };
  const keys = [cfg.channel, ...(Array.isArray(cfg.channels) ? cfg.channels : [])]
    .map(c => c?.bot_token_env).filter((k): k is string => typeof k === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
  if (!keys.length || !existsSync(envPath)) return null;
  const text = readFileSync(envPath, "utf-8");
  const lines = text.split("\n");
  // #2912 review: each line keyed the way the daemon's .env reader keys it (env-file.ts), `export KEY=…` included.
  const keyOf = (l: string) => envLineKey(l);
  const kept = lines.filter(l => !keys.includes(keyOf(l) ?? ""));
  if (kept.length === lines.length) return null;
  const backup = `${envPath}.bak-${now}`;
  warnIfEnvNotPrivate(writeSecretFile(backup, text));
  warnIfEnvNotPrivate(writeSecretFile(envPath, kept.join("\n")));
  return { keys: [...new Set(keys)].filter(k => lines.some(l => keyOf(l) === k)), backup };
}

/** #2910: the web-only path's first agent — a name, and a folder (none typed: its own workspace under AGEND_HOME). */
export async function askFirstAgent(rl: Pick<import("node:readline/promises").Interface, "question">, step: string,
  /** A name answered last time (it goes on at the folder), and where a name just answered is kept (M-5487). */
  kept: { name?: string; keepName?(name: string): void } = {}): Promise<{ name: string; workingDirectory: string; ownWorkspace: boolean }> {
  const { defaultWorkingDirectory, instanceNameInvalid } = await import("./quickstart-api.js");
  console.log(`\n${bold(t("qs.agent_title", step))}`);
  let name = kept.name ?? "";
  const known = !!name && !instanceNameInvalid(name);
  if (known) keptLine("Agent", name);
  while (!known) {
    name = (await rl.question(`  ${t("qs.agent_name", "agent-1")} `)).trim() || "agent-1";
    if (!instanceNameInvalid(name)) break;
    console.log(`  ${yellow(t("qs.agent_name_invalid"))}`);
  }
  if (!known) kept.keepName?.(name);
  const own = defaultWorkingDirectory(name);
  for (;;) {
    const typed = (await rl.question(`  ${t("qs.agent_dir", own)} `)).trim();
    if (!typed) { console.log(`  ${green("✓")} ${name} → ${own}\n`); return { name, workingDirectory: own, ownWorkspace: true }; }
    const dir = firstAgentFolder(typed);
    if (dir) {
      console.log(`  ${green("✓")} ${name} → ${dir}\n`);
      return { name, workingDirectory: dir, ownWorkspace: false };
    }
    console.log(`  ${yellow(t("qs.agent_dir_invalid"))}`);
  }
}

/**
 * #2910: the sign-in code for a fleet that has just started (its web listener may take a few seconds): `agend web
 * --code`, retried until the deadline. Null: not reachable in time (the caller then says how to get one).
 */
export async function fetchWebSignInCode(run: () => { status: number | null; stdout: string } = () => {
  const r = spawnSyncImpl(process.execPath, [canonicalCliEntry(), "web", "--code"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
  return { status: r.status, stdout: r.stdout ?? "" };
}, deadlineMs = 30_000, waitMs = 2_000): Promise<string | null> {
  const end = performance.now() + deadlineMs;
  for (;;) {
    const r = run();
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
    if (performance.now() + waitMs > end) return null;
    await new Promise(res => setTimeout(res, waitMs));
  }
}

/**
 * User 2026-11-06: a platform added with its own group gets its own General — the fleet makes one by itself only for
 * the first connection. Asked with Yes as the default, saying the cost. Nothing is asked for a persona or when a
 * General already answers for that connection. Returns whether one was added (to config.instances; caller writes).
 */
export async function offerPlatformGeneral(rl: { question(q: string): Promise<string> }, config: Record<string, any>, channels: any[], index: number, home = DATA_DIR): Promise<boolean> {
  config.instances ??= {};
  const plan = platformGeneralPlan(config.instances, channels, index, home, config.defaults);
  if (!plan) return false;
  const platformName = channels[index]?.type === "telegram" ? "Telegram" : channels[index]?.type === "discord" ? "Discord" : String(channels[index]?.type);
  const answer = (await rl.question(`  ${t("setup.platform_general.ask", platformName, plan.name)} `)).trim().toLowerCase();
  if (answer === "n" || answer === "no") { console.log(`  ${dim(t("setup.platform_general.skipped", plan.name))}`); return false; }
  mkdirSync(plan.instance.working_directory, { recursive: true, mode: 0o700 });
  config.instances[plan.name] = plan.instance;
  console.log(`  ${green("✓")} ${t("setup.platform_general.created", plan.name)}`);
  return true;
}

export function buildChannelConfig(p: PlatformResult): Record<string, any> {
  if (!isAdminUserId(p.type, p.userId)) throw new Error(t(`setup.admin.${p.type}_invalid`));
  const cfg: Record<string, any> = {
    id: p.type,
    type: p.type,
    mode: "topic",
    bot_token_env: p.tokenEnvName,
    group_id: p.groupId,
    access: { mode: "locked", allowed_users: [p.userId] },
  };
  if (p.generalChannelId) {
    cfg.options = { general_channel_id: p.generalChannelId };
  }
  return cfg;
}

// ── Persona bot (secondary Discord bot in the same guild) ───

/** Restart a running fleet to pick up config changes (systemd first, else a
 * detached `agend restart`). No-op if the fleet isn't running. */
async function restartFleetIfRunning(): Promise<void> {
  const pidPath = join(DATA_DIR, "fleet.pid");
  if (!existsSync(pidPath)) return;
  try { process.kill(parseInt(readFileSync(pidPath, "utf-8").trim(), 10), 0); }
  catch { return; } // stale pid / not running
  console.log(`\n  Fleet is running. Restarting to apply changes...`);
  const { execSync } = await import("node:child_process");
  const { spawn } = await import("./child-process.js");
  try {
    execSync("systemctl --user is-active com.agend.fleet", { stdio: "pipe" });
    execSync("systemctl --user restart com.agend.fleet", { stdio: "pipe" });
    console.log(`  ${green("✓")} Fleet restarted via systemd.`);
  } catch {
    const child = spawn(...delayedRestart(), { detached: true, stdio: "ignore" });
    child.unref();
    console.log(`  ${green("✓")} Fleet restart scheduled (2s).`);
  }
}

/** Add a second Discord bot ("persona") that shares the primary's guild and
 * answers on behalf of selected instances (via their channel_id binding). */
async function addPersonaBot(rl: import("node:readline/promises").Interface): Promise<void> {
  const config = loadYamlKeepingIds(readFileSync(FLEET_CONFIG_PATH, "utf-8")) as Record<string, any>;
  // Normalize singular channel → channels array.
  if (config.channel && !config.channels) {
    config.channels = [{ ...config.channel, id: config.channel.id ?? config.channel.type }];
    delete config.channel;
  }
  const channels: any[] = config.channels ?? [];
  const primary = channels.find((c: any) => c.type === "discord");
  if (!primary) { console.log(`  ${yellow("No Discord channel found — persona bots are Discord-only.")}`); return; }
  const primaryGroup = String(primary.group_id ?? "");

  console.log(`\n  ${bold("Add persona bot (Discord)")}`);
  console.log(`  ${dim("A second bot in the same server that answers as selected agents.")}\n`);

  // Step 1: bot token → verify → username + application id.
  let token = "", botUser = "", appId = "";
  while (true) {
    token = (await rl.question("  Paste new bot token: ")).trim();
    if (!token) { console.log("  Cancelled."); return; }
    const v = await verifyDiscordToken(token);
    if (v.valid) { botUser = v.username ?? "persona"; appId = v.id ?? ""; console.log(`  ${green("✓")} Bot verified: ${botUser}`); break; }
    console.log(`  ${yellow("Token rejected by Discord.")} Try again.`);
  }

  // Step 2: ensure the bot is in the primary guild (invite + re-check loop).
  // The one permission set (#1519 P3): the same as Settings' invite button; never Administrator.
  while (true) {
    const guilds = await listDiscordGuilds(token);
    if (guilds.some(g => g.id === primaryGroup)) { console.log(`  ${green("✓")} Bot is in the server (${primaryGroup}).`); break; }
    console.log(`  ${yellow("Bot is not in your server yet.")} Invite it:`);
    if (appId) console.log(`  ${dim(discordInviteUrl(appId))}`);
    else console.log(`  ${dim("https://discord.com/developers/applications → OAuth2 → URL Generator (scopes: bot, applications.commands)")}`);
    const again = (await rl.question("  Press Enter after inviting (or type 'skip' to abort): ")).trim();
    if (again.toLowerCase() === "skip") { console.log("  Cancelled."); return; }
  }

  // Step 3: adapter id — the fleet.yaml channel `id`. Any characters except
  // whitespace, path separators, and null (CJK / emoji are fine).
  const existingIds = new Set(channels.map((c: any) => String(c.id ?? c.type)));
  const defaultId = botUser.trim().replace(/[\s\\/\x00]+/g, "-").replace(/^-+|-+$/g, "") || "persona";
  let adapterId = "";
  while (true) {
    adapterId = (await rl.question(`  Adapter ID [${defaultId}]: `)).trim() || defaultId;
    if (!/^[^\s\\/\x00]+$/.test(adapterId)) { console.log(`  ${yellow("No spaces, slashes, or control characters.")}`); continue; }
    if (existingIds.has(adapterId)) { console.log(`  ${yellow(`"${adapterId}" is already a channel id — pick another.`)}`); continue; }
    break;
  }

  // Step 4: select instances to bind to this bot (multi-select).
  // Exclude general_topic instances: a general's adapter binding is managed by
  // the fleet's auto-general logic, not hand-picked here. Binding a general to a
  // persona would hijack the fleet's general topic to the wrong bot.
  const instanceNames = Object.keys(config.instances ?? {}).filter(n => !config.instances[n]?.general_topic);
  const selected: string[] = [];
  if (instanceNames.length === 0) {
    console.log(`  ${yellow("No bindable instances in fleet.yaml — the bot will start but answer for nobody until you set channel_id.")}`);
  } else {
    console.log(`\n  Bind which instances to ${botUser}? (comma-separated numbers, Enter for none)`);
    instanceNames.forEach((n, i) => console.log(`    ${i + 1}. ${n}${config.instances[n]?.channel_id ? dim(` (currently → ${config.instances[n].channel_id})`) : ""}`));
    const pick = (await rl.question("  Select (Enter for none): ")).trim();
    for (const tok of pick.split(",").map(s => s.trim()).filter(Boolean)) {
      const idx = parseInt(tok, 10) - 1;
      if (idx >= 0 && idx < instanceNames.length) selected.push(instanceNames[idx]);
    }
  }

  // Step 5: env var name. Derive an UPPER_SNAKE base from the adapter id; a CJK/
  // emoji id yields no usable ASCII, so fall back to PERSONA_<N> (N = this bot's
  // position among Discord bots). Then de-dup against existing .env vars so a
  // second persona never defaults to a name already in use.
  const envText0 = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf-8") : "";
  const existingEnvVars = new Set(envText0.split("\n").map(l => l.split("=")[0].trim()).filter(Boolean));
  let envBase = adapterId.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!envBase) envBase = `PERSONA_${channels.filter((c: any) => c.type === "discord").length}`;
  let defaultEnv = `${envBase}_BOT_TOKEN`;
  if (existingEnvVars.has(defaultEnv)) {
    let n = 2;
    while (existingEnvVars.has(`${envBase}_${n}_BOT_TOKEN`)) n++;
    defaultEnv = `${envBase}_${n}_BOT_TOKEN`;
  }
  let envVar = "";
  while (true) {
    envVar = (await rl.question(`  Env var name [${defaultEnv}]: `)).trim() || defaultEnv;
    if (/^[A-Z_][A-Z0-9_]*$/.test(envVar)) break;
    console.log(`  ${yellow("Env var must be UPPER_SNAKE (A-Z, 0-9, _), not starting with a digit.")}`);
  }

  // Step 6: summary + confirm.
  console.log(`\n  ${bold("Summary")}`);
  console.log(`    Bot:        ${botUser}`);
  console.log(`    Adapter ID: ${adapterId}`);
  console.log(`    Guild:      ${primaryGroup} (shared with primary)`);
  console.log(`    Env var:    ${envVar}`);
  console.log(`    Instances:  ${selected.length ? selected.join(", ") : "(none)"}`);
  const confirm = (await rl.question(`  Apply? [Y/n] `)).trim().toLowerCase();
  if (confirm === "n" || confirm === "no") { console.log("  Cancelled — nothing written."); return; }

  // Step 7: write fleet.yaml (channel + instance bindings) + .env, then restart.
  channels.push({
    id: adapterId,
    type: "discord",
    mode: "topic",
    bot_token_env: envVar,
    group_id: primary.group_id,
    // Inherit the primary's access policy; a shared-guild persona uses the same
    // allow-list. No general_channel_id — it shares the primary's routing.
    access: primary.access ?? { mode: "locked" },
  });
  config.channels = channels;
  for (const name of selected) {
    (config.instances[name] ??= {}).channel_id = adapterId;
  }
  writeFileSync(FLEET_CONFIG_PATH, yaml.dump(config, { quotingType: '"', forceQuotes: false }));
  console.log(`\n  ${green("✓")} Updated ${FLEET_CONFIG_PATH}`);

  // .env: append or replace the token line.
  const existingEnv = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf-8") : "";
  const lines = existingEnv.split("\n");
  const idx = lines.findIndex(l => l.startsWith(envVar + "="));
  if (idx >= 0) { lines[idx] = `${envVar}=${token}`; console.log(`  ${yellow("!")} ${envVar} already in .env — overwritten.`); }
  else lines.push(`${envVar}=${token}`);
  warnIfEnvNotPrivate(writeSecretFile(ENV_PATH, lines.filter(l => l !== "").join("\n") + "\n"));
  console.log(`  ${green("✓")} ${ENV_PATH}`);

  await restartFleetIfRunning();
}

// ── Main ─────────────────────────────────────────────────

/** Offers the system service, which also starts the fleet. */
async function offerService(rl: import("node:readline/promises").Interface): Promise<{ running: boolean; failed: boolean }> {
  let serviceRunning = false;
  let serviceFailed = false;
  const installAnswer = await rl.question("  Install as system service? [Y/n] ");
  if (!installAnswer || installAnswer.toLowerCase() === "y" || installAnswer.toLowerCase() === "yes") {
    try {
      const { installService, activateService } = await import("./service-installer.js");
      const DATA_DIR = (await import("./paths.js")).getAgendHome();
      const { join } = await import("node:path");
      const svcPath = installService({
        label: "com.agend.fleet",
        execPath: canonicalCliEntry(),
        path: process.env.PATH!,
        workingDirectory: DATA_DIR,
        logPath: join(DATA_DIR, "fleet.log"),
      });
      activateService(svcPath, join(DATA_DIR, "fleet.pid"));
      console.log(`\n  ${green("✅")} Fleet service installed and running.`);
      serviceRunning = true;
    } catch (err) {
      console.log(`\n  ${yellow("⚠")}  ${t("qs.service_install_failed", (err as Error).message)}`);
      // #2356: the service file may already be written, and `agend start` then refuses a fleet beside it.
      console.log(`     ${t("qs.start_direct", bold("agend fleet start --direct"), bold("agend start"))}`);
      serviceFailed = true;
    }
  }
  return { running: serviceRunning, failed: serviceFailed };
}

/** M-5487: a fleet answers on the dashboard's port (any answer will do: only a running one gives it). */
async function fleetAnswers(): Promise<boolean> {
  try { return (await fetch(`http://127.0.0.1:${dashboardPort(FLEET_CONFIG_PATH)}/health`, { signal: AbortSignal.timeout(2_000) })).status > 0; } catch { return false; }
}

/** M-5487: setup's last step, the first agent's answer. Says by itself how it ended. */
const lastStep = (rl: import("node:readline/promises").Interface, service: { running: boolean; failed: boolean }) => finishSetup({ dataDir: DATA_DIR, port: dashboardPort(FLEET_CONFIG_PATH),
  command: "agend quickstart", startCommand: service.failed ? "agend fleet start --direct" : "agend start",
  say: line => console.log(line), ask: q => rl.question(q) }, { fleetStarting: service.running });

/** M-5487: this platform's token as a setup that was stopped left it in .env. */
function keptToken(type: "telegram" | "discord"): string | null {
  try { return parseEnvText(readFileSync(ENV_PATH, "utf-8")).get(type === "telegram" ? "AGEND_BOT_TOKEN" : "AGEND_DISCORD_TOKEN") || null; } catch { return null; }
}
function keepToken(tokenEnvName: string, token: string): void {
  const before = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf-8") : "";
  const lines = before.split("\n").filter(l => l !== "" && envLineKey(l) !== tokenEnvName);
  warnIfEnvNotPrivate(writeSecretFile(ENV_PATH, [...lines, `${tokenEnvName}=${token}`].join("\n") + "\n"));
}
/** A platform answered in full last time, if its token still works. */
async function keptPlatform(p: SavedPlatform, token: string): Promise<PlatformResult | null> {
  const check = p.type === "telegram" ? await verifyBotToken(token) : await verifyDiscordToken(token);
  return check.valid && (p.type === "telegram" || p.generalChannelId) ? { ...savedPlatform(p), token } : null;
}

/** M-5487: the line for an answer kept from a setup that was stopped. */
const keptLine = (what: string, value: string) => console.log(`  ${green("✓")} ${t("setup.resume.kept", what, value)}`);

export async function runQuickstart(): Promise<void> {
  // Quickstart requires an interactive terminal for prompts.
  if (!stdin.isTTY) {
    console.error(
      "Error: Quickstart requires an interactive terminal.\n" +
      "Run this command directly in a terminal (not piped, not via systemd exec, not headless).\n" +
      "If you're in WSL, open a WSL terminal. If via SSH, ensure TTY allocation (ssh -t)."
    );
    process.exit(1);
  }

  const rl = createInterface({ input: stdin, output: stdout });

  // #1519 P7: every way out of a quickstart that leaves a fleet says where its dashboard is and how to sign in.
  const printDashboard = () => {
    const [where, signIn] = dashboardLines(dashboardPort(FLEET_CONFIG_PATH), { webOnly: webOnlyConfigFile(FLEET_CONFIG_PATH) });
    console.log(`\n  ${bold(where)}`);
    console.log(`  ${dim(signIn)}`);
  };
  const printDone = () => { printDashboard(); console.log(`\n${bold("═══ Done ═══")}\n`); };
  try {
    console.log(`\n${bold("═══ AgEnD Quickstart ═══")}\n`);

    // M-5487: a setup that was stopped goes on where it was. Only one begun by this version or a later one is known here.
    const earlier = readSetupProgress(DATA_DIR);
    let saved: SetupAnswers = {};
    if (setupUnfinished(earlier) && existsSync(FLEET_CONFIG_PATH)) {
      if (yes(await rl.question(`  ${t("setup.resume.fleet")} [Y/n] `))) {
        const already = await fleetAnswers();
        if (already) console.log(`  ${green("✓")} ${t("setup.resume.running")}`);
        const service = already ? { running: true, failed: false } : await offerService(rl);
        printDashboard();
        await lastStep(rl, service);
        return;
      }
      console.log();
    } else if (setupUnfinished(earlier) && earlier.answers && Object.keys(earlier.answers).length > 0) {
      if (yes(await rl.question(`  ${t("setup.resume.answers")} [Y/n] `))) saved = earlier.answers;
      console.log();
    }

    // Check existing config
    if (existsSync(FLEET_CONFIG_PATH)) {
      // Persona bot is only offered when there's already a Discord channel.
      const existingCfg = loadYamlKeepingIds(readFileSync(FLEET_CONFIG_PATH, "utf-8")) as Record<string, any>;
      const hasDiscord = !!discordConnection(existingCfg);
      console.log(`  ${yellow("fleet.yaml already exists.")} What would you like to do?`);
      console.log("    1. Add allowed users");
      console.log("    2. Add another platform");
      if (hasDiscord) console.log("    3. Add persona bot (Discord)");
      console.log("    4. Overwrite (start fresh — existing fleet.yaml backed up)");
      console.log("    5. Skip");
      const action = (await rl.question("  Choose [5]: ")).trim();

      if (action === "3" && hasDiscord) {
        await addPersonaBot(rl);
        printDone();
        return;
      }

      if (action === "1") {
        // ── Add allowed users to existing fleet.yaml ──
        const raw = readFileSync(FLEET_CONFIG_PATH, "utf-8");
        const config = loadYamlKeepingIds(raw) as Record<string, any>;
        // Pick which connection to update (P3: show id + group_id for disambiguation)
        let pickIndex = 0;
        if (config.channels && Array.isArray(config.channels) && config.channels.length > 1) {
          console.log("\n  Which connection?");
          for (let i = 0; i < config.channels.length; i++) {
            const c = config.channels[i];
            const label = [c.type, c.id ? `id:${c.id}` : null, c.group_id ? `group:${c.group_id}` : null]
              .filter(Boolean).join("  ");
            console.log(`    ${i + 1}. ${label || `connection ${i + 1}`}`);
          }
          const pick = (await rl.question("  Choose [1]: ")).trim();
          pickIndex = Math.max(0, Math.min(config.channels.length - 1, parseInt(pick || "1", 10) - 1));
        }
        const existingUsers: string[] = (() => {
          if (config.channels && Array.isArray(config.channels)) {
            return config.channels[pickIndex]?.access?.allowed_users ?? [];
          }
          return config.channel?.access?.allowed_users ?? [];
        })();
        console.log(`\n  Current allowed users: ${existingUsers.join(", ") || "(none)"}`);
        const newUsersList: string[] = [];
        while (true) {
          const uid = (await rl.question("  Add user ID (Enter to finish): ")).trim();
          if (!uid) break;
          newUsersList.push(uid);
          console.log(`  ${green("✓")} Added: ${uid}`);
        }
        addAllowedUsersToConfig(config, newUsersList, pickIndex);
        writeFileSync(FLEET_CONFIG_PATH, yaml.dump(config, { quotingType: '"', forceQuotes: false }));
        console.log(`  ${green("✓")} Updated ${FLEET_CONFIG_PATH}`);

        // Hot-reload if fleet is running
        quickstartReload(join(DATA_DIR, "fleet.pid"), `  ${green("✓")} Fleet hot-reloaded.`);

        await maybeUpdateClassicBot(rl);
        printDone();
        return;
      }

      if (action === "2") {
        // ── Add another platform ──
        const raw = readFileSync(FLEET_CONFIG_PATH, "utf-8");
        const config = loadYamlKeepingIds(raw) as Record<string, any>;

        // Normalize channel → channels
        if (config.channel && !config.channels) {
          config.channels = [{ ...config.channel, id: config.channel.type }];
          delete config.channel;
        }
        const channels: any[] = config.channels ?? [];
        const existingTypes = channels.map((c: any) => c.type);

        const available = ["telegram", "discord"].filter(t => !existingTypes.includes(t));
        if (available.length === 0) {
          console.log(`  Both platforms already configured.`);
          // A platform added before (or declined then) without its General: offered again — never a second one.
          let added = false;
          for (let i = 1; i < channels.length; i++) added = (await offerPlatformGeneral(rl, config, channels, i)) || added;
          if (added) {
            config.channels = channels;
            writeFileSync(FLEET_CONFIG_PATH, yaml.dump(config, { quotingType: '"', forceQuotes: false }));
            console.log(`  ${green("✓")} Updated ${FLEET_CONFIG_PATH}`);
            // A running fleet applies it now (its reconciliation starts the new General), as Add allowed users does.
            quickstartReload(join(DATA_DIR, "fleet.pid"), `  ${green("✓")} Fleet hot-reloaded.`);
          }
          await maybeUpdateClassicBot(rl);
          printDone();
          return;
        }

        let platformType: string;
        if (available.length === 1) {
          platformType = available[0];
          console.log(`\n  Adding: ${platformType}\n`);
        } else {
          console.log(`\n  Available platforms:`);
          for (let i = 0; i < available.length; i++) {
            console.log(`    ${i + 1}. ${available[i]}`);
          }
          const pChoice = (await rl.question("  Choose [1]: ")).trim();
          platformType = available[Math.max(0, Math.min(available.length - 1, parseInt(pChoice || "1", 10) - 1))];
        }

        console.log();
        const result = platformType === "telegram" ? await runTelegramFlow(rl) : await runDiscordFlow(rl);
        channels.push(buildChannelConfig(result));
        config.channels = channels;

        await offerPlatformGeneral(rl, config, channels, channels.length - 1);

        writeFileSync(FLEET_CONFIG_PATH, yaml.dump(config, { quotingType: '"', forceQuotes: false }));
        console.log(`  ${green("✓")} Updated ${FLEET_CONFIG_PATH}`);

        // Append or replace token in .env
        const envLine = `${result.tokenEnvName}=${result.token}`;
        const existingEnv = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf-8") : "";
        const lines = existingEnv.split("\n");
        const idx = lines.findIndex(l => l.startsWith(result.tokenEnvName + "="));
        if (idx >= 0) lines[idx] = envLine;
        else lines.push(envLine);
        warnIfEnvNotPrivate(writeSecretFile(ENV_PATH, lines.filter(l => l !== "").join("\n") + "\n"));
        console.log(`  ${green("✓")} ${ENV_PATH}`);

        await maybeUpdateClassicBot(rl);

        // Auto-restart fleet if running — prefer systemd to keep watchdog/crash recovery
        const pidPath = join(DATA_DIR, "fleet.pid");
        if (existsSync(pidPath)) {
          const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
          try {
            process.kill(pid, 0); // check alive
            console.log(`\n  Fleet is running. Restarting to apply new channel...`);
            const { execSync } = await import("node:child_process");
            const { spawn } = await import("./child-process.js");
            let usedSystemd = false;
            try {
              execSync("systemctl --user is-active com.agend.fleet", { stdio: "pipe" });
              execSync("systemctl --user restart com.agend.fleet", { stdio: "pipe" });
              usedSystemd = true;
              console.log(`  ${green("✓")} Fleet restarted via systemd.`);
            } catch {
              const child = spawn(...delayedRestart(), { detached: true, stdio: "ignore" });
              child.unref();
              console.log(`  ${green("✓")} Fleet restart scheduled (2s). New platform will be available shortly.`);
            }
          } catch { /* not running, user will start manually */ }
        }

        printDone();
        return;
      }

      if (action !== "4") {
        // Skip (default, option 5). Options 1/2/3 already returned above.
        await maybeUpdateClassicBot(rl);
        printDone();
        return;
      }
      // action === "4" → overwrite requires fleet to be stopped
      if (existsSync(join(DATA_DIR, "fleet.pid"))) {
        try { process.kill(parseInt(readFileSync(join(DATA_DIR, "fleet.pid"), "utf-8").trim(), 10), 0); console.error("Fleet is running. Stop it first: agend stop"); process.exit(1); } catch { /* stale pid, ok to proceed */ }
      }
    }

    // #3095: the first question of a fresh setup (an existing fleet keeps its menu above), asked only once this build
    // can actually set up a Hub (its key generation ships with the Hub transport); until then quickstart is unchanged.
    // A team Hub is set up by its own wizard and needs no tmux or AI CLI, so it is asked before those checks.
    if (!saved.mode && (await import("./hub/init/identity.js")).hubIdentityProvider().available) {
      console.log(bold(t("qs.machine_title")));
      console.log(`    1. ${t("qs.machine_fleet")}`);
      console.log(`    2. ${t("qs.machine_hub")}`);
      if (quickstartMachine(await rl.question("  Choose [1]: ")) === "hub") {
        rl.close();
        const { runHubInitCommand } = await import("./hub/init/cli.js");
        await runHubInitCommand();
        return;
      }
      console.log();
    }

    // Check tmux
    // AgEnD's bundled tmux (M-2457) must resolve — never a fallback to PATH.
    const { resolveTmux } = await import("./tmux-binary.js");
    try { resolveTmux(); } catch (e) { console.error((e as Error).message); process.exit(1); }

    // ── Web only, or with a bot ─────────────────────────
    // #2910 (the user, hmsg-41f549f7): web first — a fleet with no Discord or Telegram is the first choice (and the
    // default). The bot path below it is as it was.

    // A kept answer is one line: the question and its choices would read as if they were asked again (M-5487).
    if (!saved.mode) {
      console.log(bold(t("qs.mode_title")));
      console.log(`    1. ${t("qs.mode_web")}`);
      console.log(`    2. ${t("qs.mode_chat")}`);
    }
    // M-5487: from here on the answers are kept as they are given, so a setup that is stopped goes on where it was. Not
    // while an existing fleet is being replaced: it stays as it is, its tokens included, until the new files are written.
    const fresh = !existsSync(FLEET_CONFIG_PATH);
    if (fresh && !saved.mode) { ensureAgendHome(DATA_DIR); beginSetup(DATA_DIR, "quickstart"); }
    const keep = (answers: SetupAnswers) => { if (fresh) saveAnswers(DATA_DIR, answers); };
    const webOnly = (saved.mode ?? quickstartMode(await rl.question(`  Choose [1]: `))) === "web";
    if (saved.mode) keptLine(t("setup.resume.mode"), t(webOnly ? "qs.mode_web" : "qs.mode_chat"));
    keep({ mode: webOnly ? "web" : "bot" });
    if (webOnly && !saved.mode) console.log(`  ${green("✓")} ${t("qs.mode_web_chosen")}`);
    console.log();
    const steps = webOnly ? 3 : 4;

    // ── Step 1: Backend ──────────────────────────────────

    console.log(bold(`Step 1/${steps}: Backend`));
    const found = detectBackends();

    let backend: string;
    const keptBackend = found.find(f => f.id === saved.backend);
    if (keptBackend) {
      backend = keptBackend.id;
      keptLine("CLI", keptBackend.label);
    } else if (found.length === 0) {
      console.log(`  No supported backend found in PATH.`);
      console.log(`  Install Claude Code: ${dim("curl -fsSL https://claude.ai/install.sh | bash")}`);
      process.exit(1);
    } else if (found.length === 1) {
      backend = found[0].id;
      const depNote = found[0].deprecated ? ` ${yellow("(⚠️ deprecated)")}` : "";
      console.log(`  ${green("✓")} Detected: ${found[0].label}${depNote} ${dim(`(${found[0].binary})`)}`);
    } else {
      console.log("  Multiple backends detected:");
      for (let i = 0; i < found.length; i++) {
        const dep = found[i].deprecated ? ` ${yellow("(⚠️ deprecated)")}` : "";
        console.log(`    ${i + 1}. ${found[i].label}${dep} ${dim(`(${found[i].binary})`)}`);
      }
      const choice = await rl.question(`  Choose [1]: `);
      const idx = Math.max(0, Math.min(found.length - 1, parseInt(choice || "1", 10) - 1));
      backend = found[idx].id;
      console.log(`  ${green("✓")} Selected: ${found[idx].label}`);
    }
    keep({ backend });

    // ── Step 2: Channel (or, web only, the first agent) ──

    const platforms: PlatformResult[] = [];
    let agent: Awaited<ReturnType<typeof askFirstAgent>> | null = null;
    if (webOnly) {
      agent = saved.agent ?? await askFirstAgent(rl, `2/${steps}`, { name: saved.agentName, keepName: agentName => keep({ agentName }) });
      if (saved.agent) { console.log(`\n${bold(t("qs.agent_title", `2/${steps}`))}`); keptLine("Agent", `${agent.name} → ${agent.workingDirectory}`); console.log(); }
      keep({ agent });
    } else {
      console.log(`\n${bold("Step 2/4: Channel")}`);
      if (!saved.channels) {
        console.log("    1. Telegram");
        console.log("    2. Discord");
        console.log("    3. Both (Telegram + Discord)");
      }
      const chChoice = saved.channels ? "" : await rl.question(`  Choose [1]: `);
      const channelChoice = saved.channels ? (saved.channels.length > 1 ? "both" : saved.channels[0]!)
        : chChoice.trim() === "3" ? "both" : chChoice.trim() === "2" ? "discord" : "telegram";
      keep({ channels: channelChoice === "both" ? ["telegram", "discord"] : [channelChoice] });
      console.log(`  ${green("✓")} ${channelChoice}\n`);

      // Collect platform configs
      for (const type of ["telegram", "discord"] as const) {
        if (channelChoice !== type && channelChoice !== "both") continue;
        const before = saved.platforms?.find(p => p.type === type);
        const token = fresh && saved.mode ? keptToken(type) : null;   // "start over" starts without it
        const complete = before && token ? await keptPlatform(before, token) : null;
        if (complete) keptLine(type === "telegram" ? "Telegram" : "Discord", complete.botUsername);
        else {
          // A checked token goes to .env at once, where it ends up anyway — nowhere else — so making the group may take a day.
          const memory: TokenMemory = { token, ...(fresh ? { keep: keepToken, ids: saved.discord, keepIds: (discord: SetupAnswers["discord"]) => keep({ discord }) } : {}) };
          platforms.push(type === "telegram" ? await runTelegramFlow(rl, "Step 3/4", memory) : await runDiscordFlow(rl, "Step 3/4", memory));
        }
        if (complete) platforms.push(complete);
        keep({ platforms: platforms.map(savedPlatform), ...(type === "discord" ? { discord: undefined } : {}) });   // its IDs are in the platform now
      }
    }

    const primaryPlatform = platforms[0];

    // ── Project roots ────────────────────────────────────

    console.log(bold(`Step ${steps}/${steps}: Project Roots (optional)`));
    console.log(`  ${dim("Directories containing your projects. Agents use these to find repos.")}\n`);

    const roots = saved.projectRoots ? [] : detectProjectRoots();
    let projectRoots: string[] = saved.projectRoots ?? [];
    if (saved.projectRoots) keptLine(t("setup.resume.projects"), projectRoots.join(", ") || "-");
    if (roots.length > 0) {
      console.log("  Detected project directories:");
      for (const r of roots) {
        console.log(`    ${r.path} ${dim(`(${r.gitCount} git repos)`)}`);
      }
      const best = roots[0];
      const confirm = await rl.question(`\n  Use ${best.path}? [Y/n] `);
      if (confirm.toLowerCase() !== "n") {
        projectRoots = [best.path];
        console.log(`  ${green("✓")} ${best.path}`);
      }
    }
    if (projectRoots.length === 0 && !saved.projectRoots) {
      const manual = (await rl.question("  Enter path (or leave blank to skip): ")).trim();
      if (manual) {
        const expanded = resolve(manual.replace(/^~/, homedir()));
        projectRoots = [expanded];
        console.log(`  ${green("✓")} ${expanded}`);
        if (!existsSync(expanded)) {
          console.log(`  ${dim("(directory does not exist yet — will be used when created)")}`);
        }
      } else {
        console.log(`  ${dim("Skipped")}`);
      }
    }
    keep({ projectRoots });
    console.log();

    // ── Write config ─────────────────────────────────────

    ensureAgendHome(DATA_DIR);

    const fleetObj = agent ? newWebOnlyFleet(projectRoots, backend, agent) : newQuickstartFleet(platforms, projectRoots, backend);

    // #2910 review: what the fleet being replaced connected with (its bot tokens leave .env on the web-only path).
    let oldFleet: unknown = null;
    try { if (existsSync(FLEET_CONFIG_PATH)) oldFleet = loadYamlKeepingIds(readFileSync(FLEET_CONFIG_PATH, "utf-8")); } catch { /* unreadable: nothing to retire */ }

    // Backup existing fleet.yaml before overwriting (action === "4" / start fresh).
    // Fail-closed: if the backup cannot be written, abort the overwrite so the
    // user does not lose their only copy while believing a backup exists.
    if (existsSync(FLEET_CONFIG_PATH)) {
      try {
        const backupPath = await backupFleetConfig(FLEET_CONFIG_PATH);
        console.log(`  ${green("✓")} Backed up existing config to ${backupPath}`);
      } catch (err) {
        console.error(`  ${red("✗")} Could not back up ${FLEET_CONFIG_PATH}: ${(err as Error).message}`);
        console.error(`  Overwrite aborted — your existing config is unchanged.`);
        process.exit(1);
      }
    }
    writeFileSync(FLEET_CONFIG_PATH, yaml.dump(fleetObj, { quotingType: '"', forceQuotes: false }));
    if (!fresh) beginSetup(DATA_DIR, "quickstart");   // M-5487: this new fleet's setup, not the replaced one's
    console.log(`\n  ${green("✓")} ${FLEET_CONFIG_PATH}`);

    if (agent) {
      // #2910: no token, so no new .env; a replaced bot fleet's tokens leave it; the agent's own workspace is made.
      const retired = retireOldBotTokens(ENV_PATH, oldFleet);
      if (retired) console.log(`  ${green("✓")} ${t("qs.env_tokens_retired", retired.keys.join(", "), retired.backup)}`);
      prepareFirstAgent(agent);
    } else {
      // Write .env with all tokens
      const envLines = platforms.map(p => `${p.tokenEnvName}=${p.token}`).join("\n") + "\n";
      warnIfEnvNotPrivate(writeSecretFile(ENV_PATH, envLines));
      console.log(`  ${green("✓")} ${ENV_PATH}`);
    }

    dropAnswers(DATA_DIR);   // the files are what counts now

    // ── ClassicBot setup (Discord only) ──────────────────

    const discordPlatform = platforms.find(p => p.type === "discord");
    const classicPath = join(DATA_DIR, "classicBot.yaml");
    if (discordPlatform && existsSync(classicPath)) {
      await maybeUpdateClassicBot(rl);
    } else if (discordPlatform) {
      const setupClassic = await rl.question(`\n  Set up ClassicBot? (allows /start in any channel) [Y/n] `);
      if (setupClassic.toLowerCase() !== "n") {
        const allowedGuilds: string[] = [discordPlatform.groupId];
        console.log(`  ${green("✓")} Primary guild added: ${discordPlatform.groupId}`);
        while (true) {
          const more = (await rl.question(`  Add another guild ID? (Enter to skip): `)).trim();
          if (!more) break;
          allowedGuilds.push(more);
          console.log(`  ${green("✓")} Added: ${more}`);
        }

        const cbBackend = (await rl.question(`  Default backend [${backend}]: `)).trim() || backend;

        const adminUsers: string[] = [discordPlatform.userId];
        console.log(`  ${green("✓")} Admin user added: ${discordPlatform.userId}`);
        while (true) {
          const uid = (await rl.question(`  Add another admin user ID? (Enter to skip): `)).trim();
          if (!uid) break;
          adminUsers.push(uid);
          console.log(`  ${green("✓")} Added: ${uid}`);
        }

        writeFileSync(classicPath, `# ClassicBot Configuration\n${yaml.dump({
          defaults: { backend: cbBackend, allowed_guilds: allowedGuilds, admin_users: adminUsers },
        }, { quotingType: '"', forceQuotes: false })}`);
        console.log(`  ${green("✓")} ${classicPath}`);
      }
    }

    // ── Next steps ───────────────────────────────────────

    console.log(`\n${bold(`═══ ${t("setup.files_written")} ═══`)}\n`);
    console.log(`  1. ${dim("(Optional)")} Edit ~/.agend/fleet.yaml to customize\n`);

    const { running: serviceRunning, failed: serviceFailed } = await offerService(rl);

    if (!serviceRunning && !serviceFailed) {
      console.log(`  ${t("qs.start_fleet", bold("agend start"))}`);
    }
    if (agent) {
      // #2910: no bot to send /web to — the code from this machine, or how to get it.
      console.log(`\n  ${bold(t("qs.web_signin_title"))}`);
      const code = serviceRunning ? (console.log(`  ${dim(t("qs.web_signin_wait"))}`), await fetchWebSignInCode()) : null;
      if (code) for (const line of code.split("\n")) console.log(`  ${line}`);
      else {
        console.log(`  ${t("qs.web_dashboard", `http://localhost:${dashboardPort(FLEET_CONFIG_PATH)}/`)}`);
        console.log(`  ${t("qs.web_signin_next", bold("agend web --code"))}`);
      }
    } else printDashboard();

    // Shell completion. bash costs nothing to say yes to (a static file, no
    // rc edit); zsh is asked separately because it appends a line to ~/.zshrc.
    // Runs `agend completion install` as a subprocess: the script generator
    // needs the commander program, which lives in the cli entry module —
    // importing that from here would re-run its top-level parse().
    try {
      const { detectShells, probeBashCompletion } = await import("./completion-install.js");
      const shells = detectShells();
      if (shells.length > 0) {
        const wantsCompletion = await rl.question(`\n  Install shell tab completion (${shells.join(", ")})? [Y/n] `);
        if (!wantsCompletion || wantsCompletion.toLowerCase() === "y" || wantsCompletion.toLowerCase() === "yes") {
          const args = ["completion", "install"];
          // #1003: bash also needs an rc line when bash-completion is not
          // loaded — otherwise the installed file is silently never read.
          const rcFiles = [
            ...(shells.includes("zsh") ? ["~/.zshrc"] : []),
            ...(shells.includes("bash") && probeBashCompletion() === "inactive" ? ["~/.bashrc"] : []),
          ];
          if (rcFiles.length > 0) {
            const rcAnswer = await rl.question(`  Tab completion needs one line in ${rcFiles.join(" and ")} — add it? [Y/n] `);
            if (!rcAnswer || rcAnswer.toLowerCase() === "y" || rcAnswer.toLowerCase() === "yes") args.push("--modify-rc");
          }
          const { spawnSync } = await import("node:child_process");
          spawnSync(process.execPath, [canonicalCliEntry(), ...args], { stdio: "inherit", timeout: 15_000 });
        }
      }
    } catch (err) {
      console.log(`  ${yellow("⚠")}  Completion setup skipped (${(err as Error).message})`);
    }

    const outcome = await lastStep(rl, { running: serviceRunning, failed: serviceFailed });
    if (outcome === "unfinished") return;

    const hasDiscord = platforms.some(p => p.type === "discord");
    if (agent) {
      console.log(`    • ${t("qs.web_talk", agent.name)}\n`);
    } else if (hasDiscord) {
      for (const p of platforms) {
        if (p.type === "discord") console.log(`    • Talk to ${p.botUsername} in your Discord server`);
        else console.log(`    • Talk to @${p.botUsername} in your Telegram group`);
      }
      console.log(`\n  ${dim("Classic Bot Mode: Use /start in any Discord channel to start an agent. Use /chat to talk.")}\n`);
    } else {
      console.log(`    • Talk to @${primaryPlatform.botUsername} in your Telegram group\n`);
    }
  } finally {
    rl.close();
  }
}
