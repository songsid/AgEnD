import { ensureAgendHome } from "./agend-home.js";
import { createInterface } from "node:readline/promises";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { writeSecretFile } from "./secret-file.js";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { stdin, stdout } from "node:process";
import { execFileSync, execSync } from "node:child_process";
import { tmuxBinary, tmuxEnvOption } from "./tmux-binary.js";
import { getAgendHome } from "./paths.js";
import { setupGuideUrl } from "./setup-guide.js";
import { canonicalCliEntry } from "./cli-entry.js";
import { dashboardLines, dashboardPort, webOnlyConfigFile } from "./next-steps.js";
import { DEFAULT_DAILY_SUMMARY, NEW_FLEET_IDLE_MINUTES } from "./config.js";
import { t } from "./locale.js";
import { beginSetup } from "./setup-progress.js";
import { finishSetup } from "./setup-finish.js";

const DATA_DIR = getAgendHome();
const FLEET_CONFIG_PATH = join(DATA_DIR, "fleet.yaml");
const ENV_PATH = join(DATA_DIR, ".env");

// ── Helpers ──────────────────────────────────────────────

export function validateBotToken(token: string): boolean {
  return /^\d+:[A-Za-z0-9_-]{30,}$/.test(token);
}

export async function verifyBotToken(
  token: string,
): Promise<{ valid: boolean; username: string | null }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`);
    const data = await res.json();
    if (data.ok && data.result?.username) {
      return { valid: true, username: data.result.username };
    }
    return { valid: false, username: null };
  } catch {
    return { valid: false, username: null };
  }
}

async function verifyDiscordToken(token: string): Promise<{ valid: boolean; username: string | null }> {
  try {
    const res = await fetch("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: `Bot ${token}` },
    });
    if (!res.ok) return { valid: false, username: null };
    const data = (await res.json()) as { username?: string };
    return { valid: true, username: data.username ?? null };
  } catch { return { valid: false, username: null }; }
}

async function listDiscordGuilds(token: string): Promise<{ id: string; name: string }[]> {
  try {
    const res = await fetch("https://discord.com/api/v10/users/@me/guilds", {
      headers: { Authorization: `Bot ${token}` },
    });
    if (!res.ok) return [];
    return (await res.json()) as { id: string; name: string }[];
  } catch { return []; }
}

function bold(s: string): string {
  return `\x1b[1m${s}\x1b[0m`;
}
function dim(s: string): string {
  return `\x1b[2m${s}\x1b[0m`;
}
function green(s: string): string {
  return `\x1b[32m${s}\x1b[0m`;
}
function red(s: string): string {
  return `\x1b[31m${s}\x1b[0m`;
}
function yellow(s: string): string {
  return `\x1b[33m${s}\x1b[0m`;
}
function cyan(s: string): string {
  return `\x1b[36m${s}\x1b[0m`;
}

function step(n: number, total: number, label: string): void {
  console.log(`\n${cyan(`[${n}/${total}]`)} ${bold(label)}`);
}

/** Ask a question; retry until validator passes. Empty → default. */
async function ask(
  rl: ReturnType<typeof createInterface>,
  prompt: string,
  opts: {
    default?: string;
    validate?: (input: string) => string | null; // null = ok, string = error
  } = {},
): Promise<string> {
  const suffix = opts.default != null ? ` ${dim(`[${opts.default}]`)}` : "";
  for (;;) {
    const raw = await rl.question(`  ${prompt}${suffix}: `);
    const value = raw.trim() || opts.default || "";
    if (opts.validate) {
      const err = opts.validate(value);
      if (err) {
        console.log(`  ${red(err)}`);
        continue;
      }
    }
    return value;
  }
}

/** Ask a yes/no question. */
export async function confirm(
  rl: ReturnType<typeof createInterface>,
  prompt: string,
  defaultYes = true,
): Promise<boolean> {
  const hint = defaultYes ? "Y/n" : "y/N";
  const raw = await rl.question(`  ${prompt} (${hint}): `);
  const v = raw.trim().toLowerCase();
  if (v === "") return defaultYes;
  return v === "y" || v === "yes";
}

/** Ask user to pick from numbered options. Returns 0-based index. */
async function choose(
  rl: ReturnType<typeof createInterface>,
  prompt: string,
  options: { label: string; hint?: string }[],
  defaultIndex = 0,
): Promise<number> {
  console.log(`  ${prompt}`);
  for (let i = 0; i < options.length; i++) {
    const marker = i === defaultIndex ? cyan("→") : " ";
    const hint = options[i].hint ? ` ${dim(options[i].hint!)}` : "";
    console.log(`  ${marker} ${i + 1}. ${options[i].label}${hint}`);
  }
  for (;;) {
    const raw = await rl.question(`  Pick ${dim(`[${defaultIndex + 1}]`)}: `);
    const v = raw.trim();
    if (v === "") return defaultIndex;
    const n = parseInt(v, 10);
    if (n >= 1 && n <= options.length) return n - 1;
    console.log(`  ${red(`Enter 1-${options.length}`)}`);
  }
}

function expandHome(p: string): string {
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  if (p === "~") return homedir();
  return resolve(p);
}

// ── Config builder (pure, testable) ─────────────────────

export interface WizardAnswers {
  channelType: "telegram" | "discord";
  backend: string;
  botTokenEnv: string;
  groupId?: number;
  guildId?: string;
  channelMode: string;
  accessMode: "locked" | "pairing";
  allowedUsers: (number | string)[];
  projectRoots: string[];
  instances: Array<{ name: string; workDir: string; topicId?: string | number }>;
  costGuard: { enabled: boolean; dailyLimitUsd?: number; timezone?: string };
  dailySummary: { enabled: boolean; hour?: number };
}

export function buildFleetConfig(answers: WizardAnswers): Record<string, unknown> {
  const fleetData: Record<string, unknown> = {};

  if (answers.projectRoots.length > 0) {
    fleetData.project_roots = answers.projectRoots;
  }

  if (answers.channelType === "discord") {
    fleetData.channel = {
      type: "discord",
      mode: answers.channelMode,
      bot_token_env: answers.botTokenEnv,
      ...(answers.guildId ? { group_id: answers.guildId } : {}),
      access: {
        mode: answers.accessMode,
        ...(answers.allowedUsers.length > 0 ? { allowed_users: answers.allowedUsers } : {}),
      },
    };
  } else {
    fleetData.channel = {
      type: "telegram",
      mode: answers.channelMode,
      bot_token_env: answers.botTokenEnv,
      ...(answers.groupId != null ? { group_id: answers.groupId } : {}),
      access: {
        mode: answers.accessMode,
        ...(answers.allowedUsers.length > 0 ? { allowed_users: answers.allowedUsers } : {}),
      },
    };
  }

  fleetData.defaults = {
    auto_pause_after: NEW_FLEET_IDLE_MINUTES,
    ...(answers.backend !== "claude-code" ? { backend: answers.backend } : {}),
    // #2598: a new kiro fleet runs kiro's TUI engine (an entry without kiro_ui would be classic).
    ...(answers.backend === "kiro-cli" ? { kiro_ui: "tui" } : {}),
    // S-341, C23: a new fleet's agents are all new: "Only AgEnD connectors" on.
    only_agend_connectors: true,
    restart_policy: {
      max_retries: 10,
      backoff: "exponential",
      reset_after: 300,
    },
    log_level: "info",
    ...(answers.costGuard.enabled && answers.costGuard.dailyLimitUsd ? {
      cost_guard: {
        daily_limit_usd: answers.costGuard.dailyLimitUsd,
        warn_at_percentage: 80,
        timezone: answers.costGuard.timezone ?? "UTC",
      },
    } : {}),
    ...(answers.dailySummary.enabled ? {
      daily_summary: {
        enabled: true,
        hour: answers.dailySummary.hour ?? 21,
        minute: 0,
      },
    } : {}),
  };

  const instancesObj: Record<string, Record<string, unknown>> = {};
  for (const inst of answers.instances) {
    instancesObj[inst.name] = {
      working_directory: inst.workDir,
      ...(inst.topicId != null ? { topic_id: inst.topicId } : {}),
    };
  }
  fleetData.instances = instancesObj;

  return fleetData;
}

// ── Prerequisite checks ──────────────────────────────────

export const BACKENDS: Array<{
  id: string;
  binary: string;
  label: string;
  installUrl: string;
  install: string;
  auth: string;
  /** Still accepted in fleet.yaml, but not offered to new users without a warning label. */
  deprecated?: boolean;
}> = [
  { id: "claude-code", binary: "claude", label: "Claude Code",
    installUrl: "https://code.claude.com/docs/en/quickstart",
    install: "curl -fsSL https://claude.ai/install.sh | bash",
    auth: "claude (OAuth) or set ANTHROPIC_API_KEY" },
  { id: "codex", binary: "codex", label: "OpenAI Codex",
    installUrl: "https://developers.openai.com/codex/quickstart",
    install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    auth: "codex (ChatGPT login) or set OPENAI_API_KEY" },
  { id: "opencode", binary: "opencode", label: "OpenCode",
    installUrl: "https://opencode.ai/download",
    install: "curl -fsSL https://opencode.ai/install | bash",
    auth: "opencode (configure provider)" },
  { id: "kiro-cli", binary: "kiro-cli", label: "Kiro CLI",
    installUrl: "https://kiro.dev/docs/cli/",
    install: "curl -fsSL https://cli.kiro.dev/install | bash",
    auth: "kiro-cli login (AWS Builder ID)" },
  { id: "antigravity", binary: "agy", label: "Antigravity CLI",
    installUrl: "https://antigravity.google/cli",
    install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    auth: "agy (Google Sign-In)" },
  { id: "grok", binary: "grok", label: "Grok Build",
    installUrl: "https://docs.x.ai/build/cli",
    install: "curl -fsSL https://x.ai/cli/install.sh | bash",
    auth: "grok (x.ai OAuth device flow)" },
  { id: "muse", binary: "muse", label: "Meta Muse Code",
    installUrl: "https://api.meta.ai/muse-launcher.sh",
    // Same as /login's install (BACKEND_INSTALLATION_INFO.muse, #1092): piped
    // into bash the launcher installs into the current directory instead.
    install: 'mkdir -p "$HOME/.local/bin" && curl -fsSL https://api.meta.ai/muse-launcher.sh -o "$HOME/.local/bin/muse" && chmod +x "$HOME/.local/bin/muse" && MUSE_LAUNCHER_INSTALL=1 "$HOME/.local/bin/muse"',
    auth: "muse login (Meta account device flow)" },
];

interface PrereqResult {
  backendOk: boolean;
  backendVersion: string;
  tmux: boolean;
  tmuxVersion: string;
}

export function checkPrerequisites(binary: string): PrereqResult {
  let backendOk = false;
  let backendVersion = "";
  let tmux = false;
  let tmuxVersion = "";

  try {
    backendVersion = execSync(`${binary} --version`, { stdio: "pipe" }).toString().trim();
    backendOk = true;
  } catch { /* not installed */ }

  try {
    // AgEnD's bundled tmux (M-2457), never PATH's.
    tmuxVersion = execFileSync(tmuxBinary(), ["-V"], { stdio: "pipe", ...tmuxEnvOption() }).toString().trim();
    tmux = true;
  } catch { /* not installed */ }

  return { backendOk, backendVersion, tmux, tmuxVersion };
}

// ── Main wizard ──────────────────────────────────────────

export async function runSetupWizard(): Promise<void> {
  const rl = createInterface({ input: stdin, output: stdout });

  console.log(`\n${bold("AgEnD — Setup Wizard")}\n`);

  const TOTAL_STEPS = 9;

  // ── Step 1: Backend + Prerequisites ──
  step(1, TOTAL_STEPS, "Backend & Prerequisites");

  const backendIdx = await choose(
    rl,
    "Which AI coding agent?",
    BACKENDS.map(b => ({ label: b.deprecated ? `${b.label} (⚠️ deprecated)` : b.label, hint: b.binary })),
    0,
  );
  const selectedBackend = BACKENDS[backendIdx];

  const prereq = checkPrerequisites(selectedBackend.binary);

  if (prereq.backendOk) {
    console.log(`  ${green("✓")} ${selectedBackend.label} ${dim(prereq.backendVersion)}`);
  } else {
    console.log(`  ${red("✗")} ${selectedBackend.label} (${selectedBackend.binary}) not found`);
    console.log();
    console.log(`  ${bold(`Prerequisites for ${selectedBackend.label}:`)}`);
    console.log(`  ${dim("1. Install:")} ${selectedBackend.install}`);
    console.log(`  ${dim("2. Auth:")}    ${selectedBackend.auth}`);
    console.log(`  ${dim("3. Verify:")}  ${selectedBackend.binary} --version`);
    console.log();
    console.log(`  ${dim(`More info: ${selectedBackend.installUrl}`)}`);
    rl.close();
    process.exit(1);
  }

  if (prereq.tmux) {
    console.log(`  ${green("✓")} tmux ${dim(prereq.tmuxVersion)}`);
  } else {
    console.log(`  ${red("✗")} tmux not found`);
    console.log(`    macOS: ${dim("brew install tmux")}`);
    console.log(`    Linux: ${dim("apt install tmux / dnf install tmux")}`);
    rl.close();
    process.exit(1);
  }

  // Detect existing config
  if (existsSync(FLEET_CONFIG_PATH)) {
    console.log(`\n  ${yellow("⚠")} Existing config found: ${dim(FLEET_CONFIG_PATH)}`);
    const overwrite = await confirm(rl, "Overwrite with new config?", false);
    if (!overwrite) {
      console.log("  Setup cancelled.");
      rl.close();
      return;
    }
  }

  // ── Step 2: Channel type ──
  step(2, TOTAL_STEPS, "Channel Type");
  const channelTypeIdx = await choose(rl, "Which chat platform?", [
    { label: "Telegram", hint: "Forum Topics" },
    { label: "Discord", hint: "Server channels" },
  ], 0);
  const channelType: "telegram" | "discord" = channelTypeIdx === 0 ? "telegram" : "discord";

  let tokenEnvName = "";
  let token = "";
  let botUsername = "";
  let groupId: number | undefined;
  let guildId: string | undefined;
  const allowedUsers: (number | string)[] = [];
  const accessMode = "locked";

  if (channelType === "telegram") {
    // ── Step 3: Telegram Bot Token ──
    step(3, TOTAL_STEPS, "Telegram Bot Token");
    console.log(`  ${dim("Get one from @BotFather on Telegram")}`);
    console.log(`  📖 Setup guide: ${dim(setupGuideUrl("telegram"))}`);

    tokenEnvName = "AGEND_BOT_TOKEN";

    // Check existing .env for token
    if (existsSync(ENV_PATH)) {
      const envContent = readFileSync(ENV_PATH, "utf-8");
      const match = envContent.match(/^([A-Z_]+)=(\d+:[A-Za-z0-9_-]{30,})/m);
      if (match) {
        const maskedToken = match[2].slice(0, 10) + "...";
        console.log(`  ${dim(`Found existing token in .env: ${match[1]}=${maskedToken}`)}`);
        const reuse = await confirm(rl, "Use existing token?");
        if (reuse) { tokenEnvName = match[1]; token = match[2]; }
      }
    }

    if (!token) {
      token = await ask(rl, "Bot Token", {
        validate: (v) => validateBotToken(v) ? null : "Invalid format. Expected: 123456789:ABC...",
      });
    }

    console.log(`  Verifying with Telegram API...`);
    const verification = await verifyBotToken(token);
    if (!verification.valid) {
      console.log(`  ${red("✗")} Token rejected by Telegram. Check your token.`);
      rl.close();
      process.exit(1);
    }
    botUsername = verification.username!;
    console.log(`  ${green("✓")} @${botUsername}`);

    tokenEnvName = await ask(rl, "Env variable name for token", {
      default: tokenEnvName,
      validate: (v) => /^[A-Z_][A-Z0-9_]*$/.test(v) ? null : "Must be uppercase with underscores",
    });

    console.log();
    console.log(`  ${yellow("⚠")}  Only one service can poll a bot token at a time.`);
    console.log(`     ${dim("If this bot is also used by another polling service, stop it first.")}`);

    // ── Step 3b: Telegram Group ID ──
    step(3, TOTAL_STEPS, "Telegram Group");
    console.log();
    console.log(`  ${dim("To get the group ID:")}`);
    console.log(`  ${dim("1. Add the bot to a Telegram group with Forum Topics enabled")}`);
    console.log(`  ${dim("2. Send a message in the group")}`);
    console.log(`  ${dim("3. Open https://api.telegram.org/bot<TOKEN>/getUpdates")}`);
    console.log(`  ${dim("   Or: add @getidsbot to the group")}`);
    console.log();

    const gidStr = await ask(rl, "Group ID", {
      validate: (v) => {
        const n = parseInt(v, 10);
        if (isNaN(n)) return "Must be a number";
        if (n >= 0) return "Group IDs are negative (e.g., -1001234567890)";
        return null;
      },
    });
    groupId = parseInt(gidStr, 10);

    // ── Step 4: Telegram Access Control ──
    step(4, TOTAL_STEPS, "Access Control");
    console.log(`  ${dim("Only whitelisted Telegram user IDs can interact with the bot.")}`);
    console.log(`  ${dim("Your Telegram user ID — send /start to @userinfobot or @getidsbot")}`);

    const uidStr = await ask(rl, "Your Telegram user ID", {
      validate: (v) => {
        const n = parseInt(v, 10);
        return isNaN(n) || n <= 0 ? "Must be a positive number" : null;
      },
    });
    allowedUsers.push(uidStr);

    let addMore = await confirm(rl, "Add another user?", false);
    while (addMore) {
      const uid = await ask(rl, "User ID", {
        validate: (v) => {
          const n = parseInt(v, 10);
          return isNaN(n) || n <= 0 ? "Must be a positive number" : null;
        },
      });
      allowedUsers.push(uid);
      addMore = await confirm(rl, "Add another user?", false);
    }
  } else {
    // ── Step 3: Discord Bot Token ──
    step(3, TOTAL_STEPS, "Discord Bot Token");
    console.log(`  ${dim("Create a bot at https://discord.com/developers/applications")}`);
    console.log(`  📖 Setup guide: ${dim(setupGuideUrl("discord"))}`);

    tokenEnvName = "AGEND_DISCORD_TOKEN";

    // Check existing .env for Discord token
    if (existsSync(ENV_PATH)) {
      const envContent = readFileSync(ENV_PATH, "utf-8");
      const match = envContent.match(/^(AGEND_DISCORD_TOKEN)=(\S+)/m);
      if (match) {
        const masked = match[2].slice(0, 10) + "...";
        console.log(`  ${dim(`Found existing token in .env: ${match[1]}=${masked}`)}`);
        const reuse = await confirm(rl, "Use existing token?");
        if (reuse) { tokenEnvName = match[1]; token = match[2]; }
      }
    }

    if (!token) {
      token = await ask(rl, "Bot Token", {
        validate: (v) => v.length > 20 ? null : "Token too short",
      });
    }

    console.log(`  Verifying with Discord API...`);
    const verification = await verifyDiscordToken(token);
    if (!verification.valid) {
      console.log(`  ${red("✗")} Token rejected by Discord. Check your token.`);
      rl.close();
      process.exit(1);
    }
    botUsername = verification.username!;
    console.log(`  ${green("✓")} ${botUsername}`);

    tokenEnvName = await ask(rl, "Env variable name for token", {
      default: tokenEnvName,
      validate: (v) => /^[A-Z_][A-Z0-9_]*$/.test(v) ? null : "Must be uppercase with underscores",
    });

    // ── Step 3b: Discord Guild Selection ──
    step(3, TOTAL_STEPS, "Discord Server");
    console.log(`  Fetching servers...`);
    const guilds = await listDiscordGuilds(token);
    if (guilds.length === 0) {
      console.log(`  ${red("✗")} Bot is not in any server. Invite it first.`);
      rl.close();
      process.exit(1);
    }
    if (guilds.length === 1) {
      guildId = guilds[0].id;
      console.log(`  ${green("✓")} ${guilds[0].name} (${guildId})`);
    } else {
      const guildIdx = await choose(rl, "Which server?", guilds.map(g => ({ label: g.name, hint: g.id })), 0);
      guildId = guilds[guildIdx].id;
    }

    // ── Step 4: Discord Access Control ──
    step(4, TOTAL_STEPS, "Access Control");
    console.log(`  ${dim("Only whitelisted Discord user IDs can interact with the bot.")}`);
    console.log(`  ${dim("Enable Developer Mode in Discord settings to copy user IDs.")}`);

    const uidStr = await ask(rl, "Your Discord user ID", {
      validate: (v) => /^\d{17,20}$/.test(v) ? null : "Must be a Discord snowflake ID (17-20 digits)",
    });
    allowedUsers.push(uidStr);

    let addMore = await confirm(rl, "Add another user?", false);
    while (addMore) {
      const uid = await ask(rl, "User ID", {
        validate: (v) => /^\d{17,20}$/.test(v) ? null : "Must be a Discord snowflake ID",
      });
      allowedUsers.push(uid);
      addMore = await confirm(rl, "Add another user?", false);
    }
  }

  const mode = "topic";

  // ── Step 5: Project roots ──
  step(5, TOTAL_STEPS, "Project Roots");
  console.log(`  ${dim("Directories containing your projects (for auto-bind browsing)")}`);
  console.log(`  ${dim("When a new topic is created, the bot shows projects from these dirs")}`);
  console.log();

  const projectRoots: string[] = [];
  let addRoot = true;
  while (addRoot) {
    const root = await ask(rl, projectRoots.length === 0 ? "Project root" : "Another root", {
      default: projectRoots.length === 0 ? "~/Projects" : undefined,
      validate: (v) => {
        const expanded = expandHome(v);
        if (!existsSync(expanded)) return `Directory not found: ${expanded}`;
        return null;
      },
    });
    // Store with ~ for readability
    const expanded = expandHome(root);
    const homePrefix = homedir();
    const display = expanded.startsWith(homePrefix)
      ? "~" + expanded.slice(homePrefix.length)
      : expanded;
    projectRoots.push(display);
    console.log(`  ${green("+")} ${display}`);
    addRoot = await confirm(rl, "Add another root?", false);
  }

  // ── Step 6: Initial instance ──
  step(6, TOTAL_STEPS, "Initial Instances");
  if (mode === "topic") {
    console.log(`  ${dim("In topic mode, instances auto-bind to new forum topics.")}`);
    console.log(`  ${dim("You can pre-configure instances now, or let the bot handle it.")}`);
  }

  const instances: { name: string; workDir: string; topicId?: number | string }[] = [];

  const addInstance = await confirm(rl, "Pre-configure an instance now?", false);
  if (addInstance) {
    let more = true;
    while (more) {
      const name = await ask(rl, "Instance name", {
        validate: (v) => {
          if (v.length === 0) return "Name required";
          if (!/^[a-zA-Z0-9._-]+$/.test(v) && !/^[\u4e00-\u9fff\u3400-\u4dbf]+$/.test(v)) {
            return "Name must be alphanumeric (a-z, 0-9, ., -, _) or CJK characters";
          }
          if (instances.some((i) => i.name === v)) return "Name already used";
          return null;
        },
      });

      const workDir = await ask(rl, "Working directory", {
        validate: (v) => {
          const expanded = expandHome(v);
          if (!existsSync(expanded)) {
            return `Not found: ${expanded} — create it first or auto-create on bind`;
          }
          return null;
        },
      });

      let topicId: number | string | undefined;
      if (mode === "topic") {
        const tid = await ask(rl, "Topic ID (leave empty to auto-bind later)", {
          default: "",
        });
        if (tid) topicId = tid;
      }

      const expanded = expandHome(workDir);
      instances.push({ name, workDir: expanded, topicId });
      console.log(`  ${green("+")} ${name} → ${expanded}${topicId ? ` (topic #${topicId})` : ""}`);
      more = await confirm(rl, "Add another instance?", false);
    }
  }

  // ── Step 7: Fleet Defaults ──
  step(7, TOTAL_STEPS, "Fleet Defaults");

  let costGuardLimit = 0;
  let costGuardTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const enableCostGuard = await confirm(rl, "Enable cost guard (daily spending limit)?", false);
  if (enableCostGuard) {
    const limitStr = await ask(rl, "Daily limit (USD)", {
      default: "50",
      validate: (v) => {
        const n = parseFloat(v);
        return isNaN(n) || n <= 0 ? "Must be a positive number" : null;
      },
    });
    costGuardLimit = parseFloat(limitStr);
    costGuardTimezone = await ask(rl, "Timezone", {
      default: costGuardTimezone,
      validate: (v) => {
        try {
          Intl.DateTimeFormat(undefined, { timeZone: v });
          return null;
        } catch {
          return `Invalid timezone: "${v}". Use IANA format (e.g. Asia/Taipei, America/New_York)`;
        }
      },
    });
  }

  let dailySummaryHour = 21;
  // #2804: Enter keeps the fleet default (off); an explicit yes still turns the report on.
  const enableSummary = await confirm(rl, "Enable daily summary report?", DEFAULT_DAILY_SUMMARY.enabled);
  if (enableSummary) {
    const hourStr = await ask(rl, "Summary hour (0-23, local time)", {
      default: "21",
      validate: (v) => {
        const n = parseInt(v, 10);
        return isNaN(n) || n < 0 || n > 23 ? "Must be 0-23" : null;
      },
    });
    dailySummaryHour = parseInt(hourStr, 10);
  }

  // ── Step 8: Voice Transcription (Groq) ──
  step(8, TOTAL_STEPS, "Voice Transcription");
  let groqApiKey = "";

  // Check existing .env for GROQ_API_KEY
  if (existsSync(ENV_PATH)) {
    const existingEnv = readFileSync(ENV_PATH, "utf-8");
    const groqMatch = existingEnv.match(/^GROQ_API_KEY=(gsk_\S+)/m);
    if (groqMatch) {
      const masked = groqMatch[1].slice(0, 8) + "..." + groqMatch[1].slice(-4);
      console.log(`  ${dim(`Found existing key: ${masked}`)}`);
      const keep = await confirm(rl, "Keep existing Groq API key?");
      if (keep) groqApiKey = groqMatch[1];
    }
  }

  if (!groqApiKey) {
    const enableVoice = await confirm(rl, "Enable voice transcription (Groq Whisper)?", false);
    if (enableVoice) {
      console.log(`  ${dim("Get a key from https://console.groq.com/keys")}`);
      groqApiKey = await ask(rl, "Groq API Key", {
        validate: (v) => v.startsWith("gsk_") ? null : "Must start with gsk_",
      });
    }
  }

  // ── Step 9: Summary ──
  step(9, TOTAL_STEPS, "Summary");
  console.log();
  console.log(`  ${bold("Channel:")}    ${channelType}`);
  console.log(`  ${bold("Backend:")}    ${selectedBackend.label}`);
  console.log(`  ${bold("Bot:")}        ${channelType === "telegram" ? "@" : ""}${botUsername}`);
  console.log(`  ${bold("Token env:")}  ${tokenEnvName}`);
  console.log(`  ${bold("Mode:")}       ${mode}${groupId ? ` (group: ${groupId})` : ""}${guildId ? ` (guild: ${guildId})` : ""}`);
  console.log(`  ${bold("Access:")}     ${accessMode}${allowedUsers.length > 0 ? ` — users: ${allowedUsers.join(", ")}` : ""}`);
  console.log(`  ${bold("Roots:")}      ${projectRoots.join(", ") || dim("(none)")}`);
  if (instances.length > 0) {
    console.log(`  ${bold("Instances:")}`);
    for (const inst of instances) {
      console.log(`    ${inst.name} → ${inst.workDir}${inst.topicId ? ` #${inst.topicId}` : ""}`);
    }
  } else {
    console.log(`  ${bold("Instances:")}  ${dim("(none — will auto-create from topics)")}`);
  }
  if (costGuardLimit > 0) {
    console.log(`  ${bold("Cost guard:")} $${costGuardLimit}/day (${costGuardTimezone})`);
  } else {
    console.log(`  ${bold("Cost guard:")} ${dim("disabled")}`);
  }
  console.log(`  ${bold("Daily sum.:")} ${enableSummary ? `${dailySummaryHour}:00` : dim("disabled")}`);
  console.log(`  ${bold("Voice:")}      ${groqApiKey ? green("enabled (Groq Whisper)") : dim("disabled")}`);
  console.log();

  const proceed = await confirm(rl, "Write config?");
  if (!proceed) {
    console.log("  Setup cancelled.");
    rl.close();
    return;
  }

  // ── Write files ──
  ensureAgendHome(DATA_DIR);

  // .env — merge with existing, don't clobber other vars
  let envContent = "";
  if (existsSync(ENV_PATH)) {
    envContent = readFileSync(ENV_PATH, "utf-8");
    // Remove old token line with same env name
    envContent = envContent
      .split("\n")
      .filter((line) => !line.startsWith(`${tokenEnvName}=`) && !(groqApiKey && line.startsWith("GROQ_API_KEY=")))
      .join("\n");
    if (envContent && !envContent.endsWith("\n")) envContent += "\n";
  }
  envContent += `${tokenEnvName}=${token}\n`;
  if (groqApiKey) envContent += `GROQ_API_KEY=${groqApiKey}\n`;
  // .env contains the bot token (and possibly third-party API keys) — restrict
  // to owner read/write so other local users / curious processes can't grab it.
  // writeSecretFile handles the overwrite case (writeFileSync's mode is only
  // honoured on create) AND checks the result — the chmod used to be swallowed,
  // so the one case it existed for was the one case that failed silently.
  const envWrite = writeSecretFile(ENV_PATH, envContent);
  if (!envWrite.ok) {
    console.log(`  ⚠️  ${ENV_PATH} is not owner-only (${envWrite.reason ?? "unknown"}).`);
    console.log(`     It contains your bot token. Fix with: chmod 600 ${ENV_PATH}`);
  }
  console.log(`  ${green("✓")} ${ENV_PATH}`);

  // fleet.yaml
  const yaml = await import("js-yaml");
  const fleetData = buildFleetConfig({
    channelType,
    backend: selectedBackend.id,
    botTokenEnv: tokenEnvName,
    groupId,
    guildId,
    channelMode: mode,
    accessMode,
    allowedUsers,
    projectRoots,
    instances,
    costGuard: { enabled: costGuardLimit > 0, dailyLimitUsd: costGuardLimit || undefined, timezone: costGuardTimezone },
    dailySummary: { enabled: enableSummary, hour: dailySummaryHour },
  });

  writeFileSync(FLEET_CONFIG_PATH, yaml.dump(fleetData, { lineWidth: 120 }));
  console.log(`  ${green("✓")} ${FLEET_CONFIG_PATH}`);
  beginSetup(DATA_DIR, "init");   // M-5487: finished once the first agent has answered; `agend quickstart` goes on from here

  // ── System service (optional) ──
  console.log();
  const installSvc = await confirm(rl, "Install as system service?", false);
  let serviceRunning = false, serviceFailed = false;
  if (installSvc) {
    // #1519 P7: installed AND started, as quickstart does — the unit is com.agend.fleet, not "agend" (the old hint
    // named a unit that does not exist).
    try {
      const { installService, activateService } = await import("./service-installer.js");
      const svcPath = installService({
        label: "com.agend.fleet",
        execPath: canonicalCliEntry(),
        path: process.env.PATH!,
        workingDirectory: DATA_DIR,
        logPath: join(DATA_DIR, "fleet.log"),
      });
      console.log(`  ${green("✓")} ${svcPath}`);
      activateService(svcPath, join(DATA_DIR, "fleet.pid"));
      console.log(`  ${green("✓")} Fleet service installed and running.`);
      serviceRunning = true;
    } catch (err) {
      console.log(`  ${yellow("⚠")}  Could not install the service automatically (${(err as Error).message}).`);
      serviceFailed = true;
    }
  }

  // ── Done ──
  console.log(`\n${green("✓")} ${bold(t("setup.files_written"))}`);
  console.log(`  Bot: ${channelType === "telegram" ? "@" : ""}${botUsername}`);
  console.log(`  Config: ${FLEET_CONFIG_PATH}`);
  console.log();
  if (!serviceRunning) {
    console.log(`  Start the fleet:`);
    console.log(`    ${dim("agend start")}`);
  }
  const [where, signIn] = dashboardLines(dashboardPort(FLEET_CONFIG_PATH), { webOnly: webOnlyConfigFile(FLEET_CONFIG_PATH) });
  console.log(`  ${bold(where)}`);
  console.log(`  ${dim(signIn)}`);
  if (channelType === "discord") {
    console.log();
    console.log(`  ${dim("Classic Bot Mode: Use /start in any Discord channel to start an agent. Use /chat to talk.")}`);
  }
  if (mode === "topic" && channelType === "telegram") {
    console.log();
    console.log(`  ${dim("Create a new topic in the group — the bot will auto-detect it")}`);
    console.log(`  ${dim("and let you bind it to a project.")}`);
  }
  console.log();

  await finishSetup({ dataDir: DATA_DIR, port: dashboardPort(FLEET_CONFIG_PATH), command: "agend quickstart",
    startCommand: serviceFailed ? "agend fleet start --direct" : "agend start", say: line => console.log(line), ask: q => rl.question(q) }, { fleetStarting: serviceRunning });

  rl.close();
}
