import { defaultUsageTarget, isDefaultUsageTarget } from "./default-usage-target.js";
import { measured, projected, type UsageRead } from "./read-receipt.js";
import { agyArgonPool, agyModelPool } from "./agy-pool.js";
import { claudeSubscriptionSuppressed, readClaudeCredentialSelection } from "../claude-credential-launch.js";
import { claudeUsageSigninDir, judgeSeat, lastSeat, readUsageSigninLogin, refreshUsageSignin, rememberSeat, usageSigninDue, type UsageSigninStatusRunner } from "./claude-usage-signin.js";
/**
 * AI subscription usage providers — read the credentials the CLI backends
 * already saved on this machine and fetch live plan usage from each vendor's
 * own usage endpoint. Powers `GET /api/ai-usage` (usage-api.ts) and the
 * Usage panel on /view.
 *
 * Vendored from ai-usage-board (https://github.com/songsid/ai-usage-board, MIT),
 * whose provider protocol logic is in turn ported from OpenUsage
 * (https://github.com/robinebers/openusage, MIT, © Robin Ebers). See LICENSE.md
 * in this directory. Not affiliated with or endorsed by OpenUsage.
 *
 * Token policy:
 * - Claude/Codex: read-only, never refreshed — those vendors rotate refresh
 *   tokens, and refreshing behind the CLI's back could invalidate its login.
 *   Their credential files stay fresh as long as the CLIs are used (which, in
 *   a running fleet, they are).
 * - Grok: access tokens expire within hours, so we refresh exactly like the
 *   Grok CLI does and persist rotated tokens back to auth.json — refusing to
 *   refresh at all when the file isn't writable, rather than risk the login.
 */
import { normalizeSubscriptionType } from "../claude-auth-status.js";
import { readFile, writeFile, access, constants } from "node:fs/promises";
import { usageFetch } from "./vendor-attempts.js";
import { bindLogin, loginCurrent } from "./codex-generation.js";
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { execFile } from "../child-process.js";
import { getAgendHome } from "../paths.js";
import { loadFleetConfig } from "../config.js";
import { classicProfile, profileName, readClassicBindings, type ClassicBinding } from "../classic-bindings.js";
import {
  CHAT_PROFILE_LOGIN_BACKENDS,
  credentialHomeSpec,
  credentialProfileHome,
  credentialProfileLogin,
  credentialProfileStoreHome,
  instanceCredentialProfile,
  isCredentialProfileName,
  isSharedCredentialProfile,
  listConfiguredProfiles,
} from "../backend/credential-profile.js";
import { claudeConfigDirFor, claudeKeychainService } from "../backend/claude-code.js";
import { kiroStoreHasLogin, readKiroUsageIdentity, type KiroStoredToken } from "../backend/kiro-auth-store.js";
import { homedir, userInfo } from "node:os";
import { antigravityCapKey, bindAntigravityLogin, getProviderRateLimit } from "./provider-alerts.js";
import { MUSE_USAGE_STALE_MS, readMuseUsageSnapshot } from "../muse-usage-relay.js";
import {
  readStatuslineRateLimits,
  readTokenStatuslineRateLimits,
  type StatuslineRateLimits,
  type StatuslineWindow,
} from "./statusline-usage.js";
import type { UsageI18nKey } from "./i18n-keys.js";
import { hostFacts, hostIds, hostIdsByRank } from "../cli-registry.js";

export interface UsageMetric {
  /** Per-window local observation; null means legacy/unknown, never fresh evidence. */
  observedAt?: string | null;
  quotaPeriod?: import("../quota-notice-config.js").QuotaPeriod;
  label: string;
  /** Locale-neutral semantic text. Renderers translate this and keep `label` as a fallback. */
  labelI18n?: UsageI18nRef;
  /** Vendor-reported per-model quota, rather than an account's primary window. */
  scope?: "model";
  type: "percent" | "dollars" | "count" | "text";
  used?: number;          // percent (including vendor overage) or dollars
  limit?: number;         // dollars, when capped
  value?: number | string; // count / text
  valueI18n?: UsageI18nRef;
  unit?: string;
  unitI18n?: UsageI18nRef;
  note?: string;
  noteI18n?: UsageI18nRef;
  resetsAt?: string | null;
  /**
   * "expiry": `resetsAt` is when this allowance runs out for good (Kiro bonus credits), not when it refills. Such a
   * time is never a provider's next reset (#1232 review). Absent: a genuine reset.
   */
  resetKind?: "expiry";
  /**
   * When the soonest of the things this metric counts expires (#1244: Codex's rate-limit reset tickets), as an ISO
   * time. An expiry, never a reset — it is shown on the metric's own line, and nothing treats it as a reset time.
   */
  expiresAt?: string | null;
  windowMs?: number | null;
  /**
   * #2240: the quota this metric is one window of, when a provider has several (agy: Gemini, Claude & others, Gemini 4
   * Argon, each with its session and weekly limit). The compact view shows a line per pool. Absent: the account's own.
   */
  pool?: { label: string; labelI18n?: UsageI18nRef };
  /**
   * On a row showing its last known numbers (`stale`): this metric's window has reset since they were read, so its
   * number (`used`, `value`) is dropped — it was for a window that has ended. Shown as "reset since <resetsAt>".
   */
  resetPassed?: true;
}

/** Why a row shows its last known numbers instead of a live read. */
export type UsageStaleCause = "expired" | "transient" | "error";

// An in-memory file version follows object spreads but never JSON or the
// persisted last-good cache. A replaced sign-in cannot inherit stale meters.
const storeUnchanged = Symbol("storeUnchanged");
const usageGrant = Symbol("usageGrant");
function grantVersion(dir: string): string | undefined {
  try {
    const file = lstatSync(join(dir, ".credentials.json"), { bigint: true });
    if (file.isFile() && file.nlink === 1n) return [file.dev, file.ino, file.ctimeNs].join(":");
  } catch { /* signed out */ }
  return undefined;
}


export interface ProviderUsage {
  /** Only a local agent observation can supply this row. */
  recordOnly?: true;
  [loginCurrent]?: () => boolean;
  [agyStoreStamp]?: string;
  [agyLoginKey]?: string;
  [usageGrant]?: string;
  [storeUnchanged]?: () => boolean;
  read?: UsageRead;
  /** Real observation time for local CLI/relay readings (not the time the API served them). */
  observedAt?: string;
  id: string;
  name: string;
  /** #2014: the credential profile this row reads (its `name` ends in ` (<profile>)`); the page shows it on its own line. */
  profile?: string;
  /** No configured Fleet or Classic instance currently uses this credential profile. */
  noAgents?: true;
  /** M-4002: the CLI whose login this row reads (its usage spec's providerId); the page lists the row's agents by it. */
  backend?: string;
  /**
   * The default (shared) login's row beside profiles: its `name` ends in ` (default)`. The page shows "default", in the
   * page's language, on its own line, as a profile row shows its profile; the chat text says it in the fleet's.
   */
  defaultLogin?: true;
  status: "ok" | "error" | "no-credentials";
  /** A non-metered subscription whose entitlement is unlimited (not 0/100%). */
  unlimited?: boolean;
  plan?: string | null;
  error?: string;
  errorI18n?: UsageI18nRef;
  hint?: string;
  hintI18n?: UsageI18nRef;
  /** True when the row shows last-good data because the live query failed (rate limit, jitter, expiry, any error). */
  stale?: boolean;
  /** On a `stale` row: when its numbers were read (ISO). */
  cachedAt?: string;
  /**
   * On a `stale` row: why. "expired": the login's token expired or was refused (`hint` says how to refresh);
   * "transient": a rate limit, a network or vendor blip, a token being refreshed; "error": any other failed read
   * (`hint` is that error).
   */
  staleCause?: UsageStaleCause;
  /**
   * #5714: on a `stale` row, the account has failed for less than 15 minutes in a row (a monotonic clock), so displays
   * show its numbers as if nothing failed: no stale mark, no error. It stays a `stale` row to every check and reader.
   */
  quietFailure?: true;
  /** True when a rate-limit error has no stale data — a transient, non-alarming failure. */
  transient?: boolean;
  /** M-4298: a setup-token profile's numbers read through its usage-only sign-in (claude-usage-signin.ts). */
  via?: "usage-signin";
  /** Internal only: a statusline fallback must still respect the usage endpoint's 429. */
  retryAfterSec?: number;
  metrics: UsageMetric[];
}

export interface UsageI18nRef {
  key: UsageI18nKey;
  args?: Array<string | number>;
}

const i18n = (key: UsageI18nKey, ...args: Array<string | number>): UsageI18nRef =>
  args.length ? { key, args } : { key };

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_MS = 5 * 60 * 60 * 1000;

/**
 * Longest timeout any single fetch in a provider chain carries.
 *
 * Defined here (before the fetches) so every AbortSignal.timeout() call can
 * reference it by name instead of a magic 15_000 — keeping the
 * "deadline must exceed this" relationship visible and drift-proof. (#720)
 *
 * The outer deadline (DEFAULT_PROVIDER_DEADLINE_MS = 16s) must exceed this by
 * at least 1s so a slow-but-legitimate single fetch always completes first.
 */
export const LONGEST_SINGLE_FETCH_MS = 15_000;

function jwtExpiryMs(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

// ── Claude ───────────────────────────────────────────────────────────────────

const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

function claudeResetIso(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = Math.abs(value) < 1e10 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  return null;
}

/**
 * Shell rc files an interactive login would have exported the token into.
 *
 * `claude setup-token` writes NO file — verified: there is no
 * ~/.config/claude-code, and the binary only ever reads
 * CLAUDE_CODE_OAUTH_TOKEN from the environment. It prints the token and the
 * user exports it, typically into a shell rc. A systemd daemon inherits none of
 * that, which is why the token was invisible to the fleet.
 *
 * Reading these is bounded and defensible: same machine, same user, the user's
 * own token, and only one specific variable is extracted. It is a fallback —
 * anything already in the environment or the credentials file wins.
 */
const SHELL_RC_FILES = [".bashrc", ".bash_profile", ".zshrc", ".profile"];

/** `CLAUDE_CODE_OAUTH_TOKEN` as exported in a shell rc file, or null. */
export function tokenFromShellRc(
  read: (path: string) => string,
  home = homedir(),
  files: readonly string[] = SHELL_RC_FILES,
): string | null {
  // Last assignment wins, matching how a shell would evaluate the file.
  const pattern = /^[ \t]*(?:export[ \t]+)?CLAUDE_CODE_OAUTH_TOKEN[ \t]*=[ \t]*["']?([^"'\s#]+)/gm;
  for (const file of files) {
    let content: string;
    try { content = read(join(home, file)); } catch { continue; }
    let found: string | null = null;
    for (const m of content.matchAll(pattern)) found = m[1];
    // A literal shell expansion ("$OTHER_VAR") is not a token; skip rather than
    // send a dollar sign to Anthropic as a bearer.
    if (found && !found.startsWith("$")) return found;
  }
  return null;
}

/**
 * Where the Claude OAuth bearer comes from, in preference order:
 *
 * 1. `~/.claude/.credentials.json` (`claudeAiOauth.accessToken`) when present and
 *    unexpired — the interactive `/login` flow. Carries plan metadata.
 * 2. `CLAUDE_CODE_OAUTH_TOKEN` — the long-lived (annual) token minted by
 *    `claude setup-token`. Users on this flow often have NO credentials file at
 *    all (or a stale one from an old login), which is why /usage showed them
 *    "not logged in" / "token expired" while their CLI worked fine. Same token
 *    family (`sk-ant-oat…`), same usage endpoint; it just carries no plan
 *    metadata, so plan shows unknown.
 * 3. The same variable as exported in a shell rc file. A systemd-launched daemon
 *    inherits none of the user's interactive shell, so a `setup-token` login was
 *    invisible to /usage unless the user duplicated it into ~/.agend/.env.
 * 4. An expired file token with no other source stays an explicit error.
 * 5. `ANTHROPIC_API_KEY` alone is named in the hint but NOT used: console API
 *    keys are pay-per-token and have no subscription usage to query — the OAuth
 *    endpoint rejects them, and pretending otherwise would render a misleading
 *    error instead of an accurate "log in" hint.
 */
export function resolveClaudeAuth(
  file: { accessToken?: string; expiresAt?: number; subscriptionType?: string; rateLimitTier?: string } | null,
  env: NodeJS.ProcessEnv = process.env,
  // Injectable so tests never depend on the developer's own ~/.bashrc.
  rcLookup: () => string | null = readShellRcToken,
): { token: string; plan: string | null } | { error: string; plan: string | null } | null {
  let plan: string | null = null;
  if (file?.subscriptionType?.trim()) {
    const subscriptionType = normalizeSubscriptionType(file.subscriptionType)!;
    const rateLimitTier = file.rateLimitTier?.trim().toLowerCase() ?? "";
    if (subscriptionType === "team") {
      // Anthropic reuses the Max rate-limit tier identifier for Team Premium,
      // but the plan multiplier is 6.25x rather than the identifier's 5x.
      plan = rateLimitTier.includes("max")
        ? "Team Premium (6.25x)"
        : "Team Standard (1.25x)";
    } else if (subscriptionType === "max") {
      const tier = rateLimitTier.match(/(?:max_)?(\d+)x/);
      plan = tier ? `Max (${tier[1]}x)` : "Max";
    } else if (subscriptionType === "pro") {
      plan = "Pro";
    } else {
      plan = subscriptionType.replace(/^./, c => c.toUpperCase());
    }
  }

  const fileFresh = !!file?.accessToken && !(file.expiresAt && file.expiresAt < Date.now());
  if (file?.accessToken && fileFresh) return { token: file.accessToken.trim(), plan };

  const envToken = env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  if (envToken) return { token: envToken, plan };

  // Last resort: the shell rc the user exported it into. A systemd daemon does
  // not inherit that, so without this the fleet cannot see a setup-token login
  // unless the user duplicates it into ~/.agend/.env.
  const rcToken = rcLookup();
  if (rcToken) return { token: rcToken, plan };

  if (file?.accessToken) {
    // AgEnD runs claude instances itself, and each run refreshes this file — so
    // this usually clears on its own rather than needing a human.
    return {
      error: "Access token expired — it refreshes the next time any claude instance runs.",
      plan,
    };
  }
  return null;
}

/** Cached so /usage does not stat four rc files on every call. */
let shellRcTokenCache: { token: string | null; at: number } | null = null;
function readShellRcToken(): string | null {
  if (shellRcTokenCache && Date.now() - shellRcTokenCache.at < 5 * 60_000) {
    return shellRcTokenCache.token;
  }
  const token = tokenFromShellRc(path => readFileSync(path, "utf-8"));
  shellRcTokenCache = { token, at: Date.now() };
  return token;
}


/**
 * Render a statusline reading as provider metrics.
 *
 * Kept deliberately close to the API path's shape so the panel looks the same
 * wherever the numbers came from — the hint is what tells the difference, and
 * it names the source because a number with no provenance invites "is this
 * even live?".
 */
export function statuslineUsage(
  reading: StatuslineRateLimits,
  plan: string | null,
  now: number = Date.now(),
): Omit<ProviderUsage, "id" | "name"> {
  const metrics: UsageMetric[] = [];
  const add = (w: StatuslineWindow | null, label: string, labelKey: UsageI18nKey, windowMs: number) => {
    if (!w) return;
    metrics.push({
      label,
      labelI18n: i18n(labelKey),
      type: "percent",
      used: w.usedPercent,
      resetsAt: w.resetsAtMs !== null ? new Date(w.resetsAtMs).toISOString() : null,
      windowMs,
    });
  };
  add(reading.fiveHour, "Session", "usage.metric.session", SESSION_MS);
  add(reading.sevenDay, "Weekly", "usage.metric.weekly", WEEK_MS);

  const ageMin = Math.round((now - reading.observedAtMs) / 60_000);
  const age = ageMin <= 0 ? "just now" : `${ageMin}m ago`;
  return {
    status: "ok",
    plan,
    observedAt: new Date(reading.observedAtMs).toISOString(),
    // Say what is missing as well as where it came from: someone comparing this
    // against claude.ai should not have to guess why per-model rows vanished.
    hint: `from ${reading.instance}'s statusline, ${age} — no API call; plan and per-model limits need a CLI login`,
    hintI18n: i18n(
      ageMin <= 0 ? "usage.hint.statusline_now" : "usage.hint.statusline_minutes",
      reading.instance,
      ageMin,
    ),
    metrics,
  };
}

type ClaudeOAuthFile = { accessToken?: string; expiresAt?: number; subscriptionType?: string; rateLimitTier?: string };

/** `claudeAiOauth` of a credentials document (the `.credentials.json` file, or the same JSON in a Keychain item). */
function claudeOAuthOf(json: string): ClaudeOAuthFile | null {
  try {
    const value = (JSON.parse(json) as { claudeAiOauth?: unknown } | null)?.claudeAiOauth;
    return value && typeof value === "object" ? value as ClaudeOAuthFile : null;
  } catch {
    return null;
  }
}
async function readClaudeCredentialsFile(dir: string): Promise<ClaudeOAuthFile | null> {
  try { return claudeOAuthOf(await readFile(join(dir, ".credentials.json"), "utf8")); } catch { return null; }
}

/** `security find-generic-password -w`: the item's secret, or null (no such item, locked, not macOS). */
type KeychainRead = (service: string, account: string) => Promise<string | null>;
const readKeychainItem: KeychainRead = (service, account) => new Promise(done => {
  execFile("security", ["find-generic-password", "-a", account, "-w", "-s", service], { timeout: 5_000 }, (err, stdout) => {
    done(err ? null : String(stdout).trim() || null);
  });
});
const defaultKeychain = () => ({ platform: process.platform, read: readKeychainItem, username: () => userInfo().username });
let claudeKeychain: { platform: NodeJS.Platform; read: KeychainRead; username: () => string } = defaultKeychain();
/** Test seam (#1699): the platform, the Keychain read and the OS user name; null restores all three. */
export function setClaudeKeychainForTests(seam: Partial<typeof claudeKeychain> | null): void {
  claudeKeychain = seam ? { ...claudeKeychain, ...seam } : defaultKeychain();
}

/**
 * The account claude files its Keychain item under (2.1.296, as Prism read it from the official darwin bundle, #1713
 * review): `$USER`, else the OS user name; one that cannot be read or is not `[a-zA-Z0-9._-]+` is "claude-code-user".
 */
function claudeKeychainAccount(): string {
  let name: string | undefined;
  try { name = process.env.USER || claudeKeychain.username(); } catch { name = undefined; }
  return name && /^[a-zA-Z0-9._-]+$/.test(name) ? name : "claude-code-user";
}

/**
 * A credential profile's own Claude login (#1699) — and nothing else: on macOS the Keychain item claude keeps for
 * exactly this config dir (claudeKeychainService; the account is $USER, as claude names it), else — or when that has
 * none — the dir's `.credentials.json`. Never the shared login, `CLAUDE_CODE_OAUTH_TOKEN` or a shell rc: those are
 * another account's, and their numbers on this row would be a lie about this subscription.
 */
async function readClaudeProfileLogin(configDir: string): Promise<ClaudeOAuthFile | null> {
  if (claudeKeychain.platform === "darwin") {
    // As claude: a credentials document in the Keychain is THE login — one with no OAuth in it (say only MCP
    // logins) means no OAuth login, and an older `.credentials.json` beside it is not consulted (#1713 review).
    const secret = await claudeKeychain.read(claudeKeychainService(configDir), claudeKeychainAccount());
    const document = secret ? credentialsDocument(secret) : null;
    if (document) return claudeOAuthOf(secret!);
  }
  return readClaudeCredentialsFile(configDir);
}

/** A credentials document (any JSON object), or null — unparseable is no document, as claude reads its storage. */
function credentialsDocument(json: string): Record<string, unknown> | null {
  try { const v: unknown = JSON.parse(json); return v && typeof v === "object" ? v as Record<string, unknown> : null; } catch { return null; }
}

/**
 * Whether a token the profile's own login does not control can reach claude in a profile's pane: AgEnD sets only
 * `CLAUDE_CONFIG_DIR` for a profile, so `CLAUDE_CODE_OAUTH_TOKEN` from the fleet's environment, or set in a shell rc
 * the pane's shell reads, still signs it in — and outranks the stored login (#1713 review).
 */
function envTokenReachesClaude(): boolean {
  return !!process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim() || shellRcSetsClaudeToken((path) => readFileSync(path, "utf-8"));
}

/**
 * Whether a shell rc sets `CLAUDE_CODE_OAUTH_TOKEN` at all — any assignment, export or declaration that is not a
 * comment, whatever its value: `"$OTHER"` or `${OTHER}` is a token once the pane's shell expands it, so unlike
 * tokenFromShellRc (which must hand the API a literal bearer) this never discounts one it cannot read (#1713 review).
 * Files those rcs `source` are not followed.
 */
export function shellRcSetsClaudeToken(
  read: (path: string) => string,
  home = homedir(),
  files: readonly string[] = SHELL_RC_FILES,
): boolean {
  const sets = [
    /^[ \t]*(?:(?:export|readonly|local|declare|typeset)(?:[ \t]+-[a-zA-Z]+)*[ \t]+(?:[^#\n]*[ \t])?)?CLAUDE_CODE_OAUTH_TOKEN[ \t]*=/m,
    /^[ \t]*(?:export|declare[ \t]+-[a-zA-Z]*x[a-zA-Z]*|typeset[ \t]+-[a-zA-Z]*x[a-zA-Z]*)[ \t]+(?:[^#\n]*[ \t])?CLAUDE_CODE_OAUTH_TOKEN\b/m,
    /^[ \t]*setenv[ \t]+CLAUDE_CODE_OAUTH_TOKEN\b/m,
  ];
  for (const file of files) {
    let content: string;
    try { content = read(join(home, file)); } catch { continue; }
    if (sets.some((re) => re.test(content))) return true;
  }
  return false;
}

/** `path` is `dir` or inside it. */
const isWithin = (path: string, dir: string) => { const p = resolve(path); return p === dir || p.startsWith(dir + sep); };

/**
 * Best-effort OAuth access token for direct Anthropic API calls (the /model
 * catalog probe). Same resolution order as the usage panel: credentials file →
 * CLAUDE_CODE_OAUTH_TOKEN → shell rc. Null when nothing usable exists. With
 * `storeHome` (a credential profile's config dir, #1699): that profile's login only.
 */
export async function getClaudeOAuthToken(storeHome?: string): Promise<string | null> {
  const auth = storeHome !== undefined
    ? resolveClaudeAuth(await readClaudeProfileLogin(storeHome), {}, () => null)
    : resolveClaudeAuth(await readClaudeCredentialsFile(process.env.CLAUDE_HOME || join(homedir(), ".claude")));
  return auth && "token" in auth ? auth.token : null;
}

/**
 * Which subscription a Claude row is (#1699): a profile's (with its name), or the shared one beside profiles.
 * #2236: `hostOnly` — a profile on the host that no instance uses: shown only when it has a login (signed out, it is
 * not set up, not something to act on). No row is ever dropped as "the same account as another": which account a
 * login is cannot be proven from config files (a stale `.claude.json`, an env token), and a hidden quota in use is
 * worse than two rows of one subscription (Prism, #2237 review).
 */
export interface ClaudeUsageScope { statusChecked?: boolean; profile?: string; besideProfiles?: boolean; hostOnly?: boolean; hasChat?: boolean }

/**
 * Exported for tests — the statusline/API preference order is the subject.
 *
 * `storeHome` (#1699): a credential profile's config dir — the row reads that profile's login and only the rate
 * limits its own instances wrote (their conversations are under its `projects/`); a profile with no login says so,
 * with the line that signs it in, and never shows the shared account's numbers. Without it: the shared login as
 * always; beside profiles (`besideProfiles`), its statusline fallback leaves the profiles' instances out.
 */
export function redactManagedClaudeUsage(provider:ProviderUsage,now:number=Date.now()):ProviderUsage{
 if(provider.id!=="claude"&&!provider.id.startsWith("claude:"))return provider;
 const profile=provider.profile??(provider.id.startsWith("claude:")?provider.id.slice(7):null);
 if(!claudeSubscriptionSuppressed(getAgendHome(),profile)){
   // A cached usage-only grant cannot turn into the ordinary Default login.
   if (!profile && provider.via === "usage-signin") return { id: provider.id, name: provider.name, status: "ok", metrics: [] };
   return provider;
 }
 const target = profile ?? defaultUsageTarget(getAgendHome());
 // M-4298: read through the profile's usage sign-in, while that sign-in is still in place and not another account's.
 const readable = provider.via === "usage-signin" && target && usageSigninReadable(target, provider, now);
 if (readable && !provider.stale) return provider;
 // M-4084: a profile signed in by setup-token has its own agents' statusline limits, when they are provably this token's.
 const token=tokenStatusline(profile,now);
 // A bound agent can reply during the cache lifetime. Prefer that reading
 // over saved service meters, without carrying over the service plan.
 if (readable && !token?.reading) return provider;
 const dir = token && target ? claudeUsageSigninDir(getAgendHome(), target) : null;
 const local = token && (!dir || readUsageSigninLogin(dir).state === "missing");
 const account = { ...(local ? { recordOnly: true as const } : {}), id: provider.id, name: provider.name, ...(provider.profile ? { profile: provider.profile } : {}),
   ...(provider.defaultLogin ? { defaultLogin: true as const } : {}), ...(provider.backend ? { backend: provider.backend } : {}) };
 if (token?.reading) return projected(provider, { ...account, ...tokenStatuslineUsage(token.reading, now) });
 if (token) return projected(provider, { ...account, status: "ok", metrics: [], hint: "Usage will appear here when an agent on this account replies and reports usage.", hintI18n: i18n("usage.hint.claude_token_waiting") });
 return projected(provider, {...account,status:"ok",hint:"Saved credentials have no subscription meters. Manage this connection in Settings → AI accounts & keys → Accounts.",hintI18n:i18n("usage.hint.claude_managed_source"),metrics:[]});
}
/** A connected subscription token may have no reading yet. Return null only for ineligible sources. */
function tokenStatusline(profile: string | null, now: number): { reading: StatuslineRateLimits | null } | null {
  if (profile !== null && !isCredentialProfileName(profile)) return null;
  const home = getAgendHome();
  let m;
  try { m = readClaudeCredentialSelection(home, profile); } catch { return null; }
  if (!m || m.source !== "managed" || m.kind !== "setup-token" || m.state === "not-connected" || m.state === "needs-replacement") return null;
  // Default launches bind profile: null and use Claude's own config directory.
  const profileHome = profile === null ? claudeConfigDirFor(null) : credentialProfileHome(home, "claude-code", profile);
  return { reading: readTokenStatuslineRateLimits({ profile, id: m.id, revision: m.revision, profileHome }, home, now) };
}
/** A setup-token profile's statusline reading as meters, with when it was last seen (minutes, then hours). */
export function tokenStatuslineUsage(reading:StatuslineRateLimits,now:number=Date.now()):Omit<ProviderUsage,"id"|"name">{
 const base=statuslineUsage(reading,null,now);
 const min=Math.max(0,Math.round((now-reading.observedAtMs)/60_000));
 const [key,n,text]=min<1?["usage.hint.statusline_token_now",0,"just now"] as const:min<60?["usage.hint.statusline_token_minutes",min,`${min}m ago`] as const:["usage.hint.statusline_token_hours",Math.floor(min/60),`${Math.floor(min/60)}h ago`] as const;
 return {...base,hint:`Last seen ${text} on ${reading.instance}'s statusline (no API call). A setup-token shows no plan or per-model limits.`,hintI18n:i18n(key,reading.instance,n)};
}
/**
 * M-4298: how a usage sign-in's `claude auth status --json` is run (keep-alive's own runner: that command only, in the
 * usage dir, with no competing credential in its environment). A test seam.
 */
// Inside a usage read: bounded like any single fetch (#720), so the provider deadline still holds. The periodic keep-alive
// (FleetManager's own runner) is outside that deadline and keeps its longer one.
const readUsageSigninStatus: UsageSigninStatusRunner = async dir => {
 const { realRunners } = await import("../signin-keepalive.js");
 return realRunners.claudeStatus(dir, dir, AbortSignal.timeout(LONGEST_SINGLE_FETCH_MS));
};
let usageSigninStatus: UsageSigninStatusRunner = readUsageSigninStatus;
export function setUsageSigninStatusRunnerForTests(run: UsageSigninStatusRunner | null): void {
 usageSigninStatus = run ?? readUsageSigninStatus;
}
/** A usage sign-in whose numbers may still be shown: signed in, and not judged another account's. */
function usageSigninReadable(profile: string, provider: ProviderUsage, now: number, requireVersion = false): boolean {
  const dir = claudeUsageSigninDir(getAgendHome(), profile);
  if (!dir || lastSeat(profile) === "different") return false;
  const login = readUsageSigninLogin(dir);
  if (login.state !== "ok" || (login.endsAt !== undefined && login.endsAt <= now)) return false;
  if (requireVersion && login.expiresAt !== undefined && login.expiresAt <= now) return false;
  if (isDefaultUsageTarget(profile)) return !!provider[usageGrant] && provider[usageGrant] === profile + ":" + grantVersion(dir)
    && (login.expiresAt === undefined || login.expiresAt > now);
  return (!requireVersion && !provider.stale) || (!!provider[usageGrant] && provider[usageGrant] === grantVersion(dir));
}
/**
 * M-4298: a setup-token profile's usage through its usage-only sign-in, or null (none, signed out, refused, or judged
 * another account's — the row then stays the agents' own numbers). macOS keeps a Claude login in the Keychain, not in a
 * file this reads: not offered there yet.
 */
function renewInBackground(home:string,profile:string):void{
 try{void refreshUsageSignin(home,profile,usageSigninStatus).catch(()=>{});}catch{/* the read still answers */}
}
async function usageSigninUsage(profile:string, statusChecked = false, now:number=Date.now()):Promise<Omit<ProviderUsage,"id"|"name">|null>{
 if(process.platform==="darwin")return null;
 const home=getAgendHome(),dir=claudeUsageSigninDir(home,profile);
 if(!dir)return null;
 const login=readUsageSigninLogin(dir);
 const isDefault = isDefaultUsageTarget(profile);
 if(login.state!=="ok" || (isDefault && login.endsAt !== undefined && login.endsAt <= now))return null;
 // A fast renewal keeps the first read after expiry out of the five-minute fallback cache.
 // A keeper run may take 60s. Leave the full 10s GET inside the 16s provider deadline (#720).
 const due = usageSigninDue(login, now);
 if (due && !statusChecked) {
   let timer: ReturnType<typeof setTimeout> | undefined;
   try {
     await Promise.race([
       refreshUsageSignin(home, profile, usageSigninStatus),
       new Promise<void>(resolve => { timer = setTimeout(resolve, 4_000); }),
     ]);
   } catch { return null; }
   finally { clearTimeout(timer); }
 }
 const version = grantVersion(dir);
 const current = () => !!version && defaultUsageTarget(home) === profile && grantVersion(dir) === version;
 if (isDefault && !current()) return null;
 const file = await readClaudeCredentialsFile(dir);
 if (due && (!file?.expiresAt || file.expiresAt <= Date.now())) return null;
 const auth=resolveClaudeAuth(file,{},()=>null);
 if(!auth||"error" in auth)return null;
 if (isDefault && !current()) return null;
 const read=await claudeApiUsage(auth.token,auth.plan,null);
 if (isDefault && !current()) return null;
 if(read.status!=="ok"||read.metrics.length===0){
  // Preserve a temporary failure for withStaleFallback instead of turning
  // it into a successful empty row. A live bound statusline still wins.
  if (read.retryAfterSec || read.errorI18n?.key === "usage.error.unreachable"
      || (read.errorI18n?.key === "usage.error.http" && Number(read.errorI18n.args?.[0]) >= 500)) {
    const fallback = redactManagedClaudeUsage({ ...(isDefault ? { id: "claude" } : { id: "claude:" + profile, profile }), name: "Claude", status: "ok", metrics: [] });
    if (fallback.metrics.length) return { ...fallback, retryAfterSec: read.retryAfterSec };
    return { ...read, via: "usage-signin" };
  }
  // Refused: one renewal, which blanks a login the server ended (the card then says sign in again). No second GET.
  if(!due && read.errorI18n?.key==="usage.error.token_rejected")renewInBackground(home,profile);
  return null;
 }
 const weekly=read.metrics.find(m=>m.label==="Weekly"),agents=tokenStatusline(isDefault ? null : profile,now)?.reading;
 const verdict=judgeSeat(
  weekly&&typeof weekly.used==="number"?{usedPercent:weekly.used,resetsAtMs:weekly.resetsAt?Date.parse(weekly.resetsAt):null,observedAtMs:now}:null,
  agents?.sevenDay?{usedPercent:agents.sevenDay.usedPercent,resetsAtMs:agents.sevenDay.resetsAtMs,observedAtMs:agents.observedAtMs}:null,now);
 rememberSeat(profile,verdict);
 return verdict==="different"?null:{...read,via:"usage-signin",[usageGrant]:isDefault ? profile + ":" + version : version, ...(isDefault ? { [loginCurrent]: current } : {})};
}
export async function fetchClaudeUsage(storeHome?: string, scope: UsageFetchScope = {}): Promise<Omit<ProviderUsage, "id" | "name">> {
 const profile=scope.profile??null;
 if(claudeSubscriptionSuppressed(getAgendHome(),profile)){
  const target = profile ?? defaultUsageTarget(getAgendHome());
  const viaUsage=target?await usageSigninUsage(target, scope.statusChecked):null;
  if(viaUsage)return viaUsage;
  return redactManagedClaudeUsage({id:"claude"+(profile?":"+profile:""),name:"Claude",...(profile?{profile}:{}),status:"ok",metrics:[]});
 }
 const explicitSubscription=readClaudeCredentialSelection(getAgendHome(),profile)?.source==="subscription";
  const profileHome = storeHome !== undefined ? resolve(storeHome) : null;
  // M-4802: a named profile's login file, bound as the read starts (as Codex's auth.json). An account removed and added
  // again under the same name mid-read makes this another login's reading, and the caller drops it. (The Keychain holds
  // the login on macOS: no file to bind there.)
  if (profileHome !== null && claudeKeychain.platform !== "darwin") {
    const loginFile = join(profileHome, ".credentials.json");
    try { scope.onLoginBound?.(bindLogin(loginFile, readFileSync(loginFile))); } catch { /* no login file: nothing to bind */ }
  }
  const shared = process.env.CLAUDE_HOME || process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
  const sharedFile = join(shared, ".credentials.json");
  const stamp = profileHome === null ? usageFileStamp(sharedFile) : undefined;
  const file = profileHome !== null
    ? await readClaudeProfileLogin(profileHome)
    : await readClaudeCredentialsFile(shared);

  // Read before anything else: it costs one stat per instance, needs no token,
  // and it is what keeps the panel useful when the API path cannot run at all.
  // A profile's: only readings written under its own `projects/` — and only when nothing but its own login can
  // have signed those instances in. Where the conversation is says which config dir, not whose subscription: with
  // a token in the environment the readings may be another account's, so none is this row's (#1713 review).
  const profilesRoot = resolve(getAgendHome(), "credential-profiles", "claude-code");
  const statusline = profileHome !== null
    ? (envTokenReachesClaude() ? null : readStatuslineRateLimits(undefined, undefined, (path) => path !== null && isWithin(path, join(profileHome, "projects"))))
    : readStatuslineRateLimits(undefined, undefined, scope.besideProfiles ? (path) => path === null || !isWithin(path, profilesRoot) : undefined);

  const auth = profileHome !== null ? resolveClaudeAuth(file, {}, () => null) : explicitSubscription?resolveClaudeAuth(file,{}):resolveClaudeAuth(file);
  if (auth === null) {
    // No token anywhere — but the CLI itself is logged in somehow (including an
    // API key, which the usage endpoint rejects outright), and it wrote its
    // limits down. This is the case the whole statusline source exists for.
    if (statusline) return statuslineUsage(statusline, null);
    // #2236: a profile on the host that no instance uses, signed out: not set up here — no row.
    if (profileHome !== null && scope.hostOnly) return { status: "no-credentials", hint: "Not logged in.", metrics: [] };
    if (profileHome !== null) {
      // On screen (`ok`, as kiro's signed-out row): Settings is always on the
      // dashboard. Chat `/login` only when this fleet has a chat channel — CHAT_PROFILE_LOGIN_BACKENDS is a backend
      // capability, not this fleet's chat availability.
      if (scope.profile && scope.hasChat && CHAT_PROFILE_LOGIN_BACKENDS.has("claude-code")) {
        const chat = `/login claude-code ${scope.profile}`;
        return { status: "ok", hint: `Not connected — connect it in Settings → AI accounts & keys → Accounts, or with \`${chat}\`.`, hintI18n: i18n("usage.hint.claude_profile_signed_out_chat", chat), metrics: [] };
      }
      return { status: "ok", hint: "Not connected — connect it in Settings → AI accounts & keys → Accounts.", hintI18n: i18n("usage.hint.claude_profile_signed_out"), metrics: [] };
    }
    const hint = process.env.ANTHROPIC_API_KEY
      ? "API-key login has no subscription usage. Use `claude /login` or set CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`)."
      : "Log in with the Claude Code CLI (`claude`).";
    return {
      status: "no-credentials",
      hint,
      hintI18n: process.env.ANTHROPIC_API_KEY
        ? i18n("usage.hint.claude_api_key")
        : i18n("usage.hint.login_claude"),
      metrics: [],
    };
  }
  if ("error" in auth) {
    if (statusline) return statuslineUsage(statusline, auth.plan);
    return { status: "error", plan: auth.plan, error: auth.error, errorI18n: i18n("usage.error.claude_token_expired"), metrics: [] };
  }
  // The default can fall through to an environment or shell token. A
  // coincidentally present credentials file cannot vouch for that source.
  const expiresAt = file?.expiresAt;
  const fromFile = file?.accessToken?.trim() === auth.token && (!expiresAt || expiresAt > Date.now());
  const result = await claudeApiUsage(auth.token, auth.plan, statusline);
  if (stamp && fromFile) {
    result[storeUnchanged] = () => (!expiresAt || expiresAt > Date.now()) && stamp === usageFileStamp(sharedFile);
  }
  return result;
}

/** `api/oauth/usage` with this token, as meters. Every API failure degrades to the statusline (when there is one). */
async function claudeApiUsage(token: string, plan: string | null, statusline: StatuslineRateLimits | null): Promise<Omit<ProviderUsage, "id" | "name">> {
  const auth = { token };
  /** Every API failure degrades to the statusline rather than to an error row. */
  const orStatusline = (failure: Omit<ProviderUsage, "id" | "name">) =>
    statusline ? statuslineUsage(statusline, plan) : failure;

  let res: Response;
  try {
    res = await usageFetch("claude", CLAUDE_USAGE_URL, {
      headers: {
        Authorization: `Bearer ${auth.token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code/2.1.69",
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return orStatusline({ status: "error", plan, error: "Could not reach api.anthropic.com.", errorI18n: i18n("usage.error.unreachable", "api.anthropic.com"), metrics: [] });
  }
  if (res.status === 401 || res.status === 403) {
    return orStatusline({ status: "error", plan, error: "Token rejected. Run `claude` once to refresh the login.", errorI18n: i18n("usage.error.token_rejected", "claude"), metrics: [] });
  }
  if (res.status === 429) {
    const retryAfterSec = parseInt(res.headers?.get?.("Retry-After") ?? "0", 10) || 60;
    return { ...orStatusline({ status: "error", plan, error: "Rate limited by Anthropic — try again later.", errorI18n: i18n("usage.error.rate_limited", "Anthropic"), hint: `retry-after:${retryAfterSec}`, metrics: [] }), retryAfterSec };
  }
  if (!res.ok) return orStatusline({ status: "error", plan, error: `Usage request failed (HTTP ${res.status}).`, errorI18n: i18n("usage.error.http", res.status), metrics: [] });

  let body: Record<string, unknown>;
  try { body = await res.json() as Record<string, unknown>; } catch {
    return orStatusline({ status: "error", plan, error: "Invalid response from usage endpoint.", errorI18n: i18n("usage.error.invalid_response"), metrics: [] });
  }

  const metrics: UsageMetric[] = [];
  const window = (obj: unknown, label: string, labelKey: UsageI18nKey, windowMs: number) => {
    const o = obj as { utilization?: unknown; resets_at?: unknown } | undefined;
    if (typeof o?.utilization !== "number") return;
    metrics.push({ label, labelI18n: i18n(labelKey), type: "percent", used: o.utilization, resetsAt: claudeResetIso(o.resets_at), windowMs });
  };
  window(body.five_hour, "Session", "usage.metric.session", SESSION_MS);
  window(body.seven_day, "Weekly", "usage.metric.weekly", WEEK_MS);
  const sonnet = body.seven_day_sonnet as { utilization?: unknown; resets_at?: unknown } | undefined;
  if (typeof sonnet?.utilization === "number") {
    metrics.push({
      label: "Sonnet (weekly)", labelI18n: i18n("usage.metric.named_weekly", "Sonnet"),
      scope: "model",
      type: "percent", used: sonnet.utilization, resetsAt: claudeResetIso(sonnet.resets_at), windowMs: WEEK_MS,
    });
  }

  // Per-model weekly windows live in the `limits` array (kind: weekly_scoped).
  // `limits` also carries which window is currently BINDING (`is_active`) and a
  // severity the top-level windows do not expose. Probed live on a Team account:
  // the scoped weekly (26%) was active while the plain weekly (15%) was not —
  // i.e. the number that will actually stop you is not always the biggest one.
  const activeKinds = new Set<string>();
  for (const entry of Array.isArray(body.limits) ? body.limits : []) {
    const e = entry as { kind?: string; percent?: unknown; resets_at?: unknown; severity?: unknown; is_active?: unknown; scope?: { model?: { display_name?: string } } };
    if (e?.is_active === true && typeof e.kind === "string") activeKinds.add(e.kind);
    if (e?.kind !== "weekly_scoped") continue;
    const model = e.scope?.model?.display_name;
    if (!model || typeof e.percent !== "number") continue;
    metrics.push({
      label: `${model} (weekly)`,
      labelI18n: i18n("usage.metric.named_weekly", model),
      scope: "model",
      type: "percent",
      used: e.percent,
      resetsAt: claudeResetIso(e.resets_at),
      windowMs: WEEK_MS,
      ...(e.is_active === true ? { note: "binding", noteI18n: i18n("usage.note.binding") } : {}),
      ...(typeof e.severity === "string" && e.severity !== "normal"
        ? { note: `binding · ${e.severity}`, noteI18n: i18n("usage.note.binding_severity", e.severity) }
        : {}),
    });
  }
  // Mark the two plain windows too, using the same source.
  for (const m of metrics) {
    if (m.note) continue;
    if (m.label === "Session" && activeKinds.has("session")) {
      m.note = "binding";
      m.noteI18n = i18n("usage.note.binding");
    }
    if (m.label === "Weekly" && activeKinds.has("weekly_all")) {
      m.note = "binding";
      m.noteI18n = i18n("usage.note.binding");
    }
  }

  const extra = body.extra_usage as { is_enabled?: boolean; used_credits?: unknown; monthly_limit?: unknown } | undefined;
  if (extra?.is_enabled === true && typeof extra.used_credits === "number") {
    const used = extra.used_credits / 100;
    const limit = typeof extra.monthly_limit === "number" && extra.monthly_limit > 0 ? extra.monthly_limit / 100 : null;
    if (limit) metrics.push({ label: "Extra usage", labelI18n: i18n("usage.metric.extra_usage"), type: "dollars", used, limit });
    else if (used > 0) metrics.push({ label: "Extra usage", labelI18n: i18n("usage.metric.extra_usage"), type: "dollars", used });
  }

  // A 200 with nothing in it is not better than the file on disk.
  if (metrics.length === 0 && statusline) return statuslineUsage(statusline, plan);

  return { status: "ok", plan, metrics };
}

// ── Antigravity ──────────────────────────────────────────────────────────────
//
// Cloud Code quota API, verified live against this machine's real agy login
// (2026-08-02): refresh the Google OAuth token, then POST
// `retrieveUserQuotaSummary`. The flow and the installed-app client pair come
// from OpenUsage's Antigravity provider; for installed-app OAuth clients Google
// does not treat the "secret" as confidential (it ships inside every copy of
// the app), so embedding it is the accepted norm, not a leaked key. It is
// required for the refresh-token grant.

const AGY_TOKEN_FILE = "antigravity-oauth-token";
/**
 * The daily base first, the production base as the fallback. Checked live 2026-10-20 (#2240, a user's Google AI Pro
 * account, read-only) against agy's own /quota: only the daily base, asked as agy's CLI asks (agyUserAgent), answers with
 * the plan's Gemini quota and the Gemini 4 Argon group — agy's numbers exactly. The production base answers with a
 * free-tier Gemini bucket and no Argon whatever the client says.
 */
const AGY_CLOUDCODE_URLS = [
  "https://daily-cloudcode-pa.googleapis.com",
  "https://cloudcode-pa.googleapis.com",
];
/**
 * The agy CLI version AgEnD names itself as, in agy's own User-Agent (`antigravity/cli/<version> (aidev_client; …)`, as
 * captured from agy 1.4.3's /quota, #2240, 2026-10-20). The daily base gates its summary on it: as `antigravity/cli/1.2.0`
 * there was no Argon group, from 1.3.0 on there was; as `antigravity/cli/1.0.0` no Gemini group either; without the
 * `cli/` segment (`antigravity/2.24.0`, OpenUsage's value) Gemini but never Argon. If Google raises the gate past it, a
 * group disappears again and the row falls back to the busiest model's quota — a visible gap, never wrong numbers.
 * Bump it here.
 */
export const AGY_CLIENT_VERSION = "1.4.3";
/** agy's own User-Agent shape (`antigravity/cli/%s (aidev_client; os_type=…; arch=…)`), for this host. */
export function agyUserAgent(platform: string = process.platform, arch: string = process.arch): string {
  const os = platform === "win32" ? "windows" : platform;
  const cpu = arch === "x64" ? "amd64" : arch;
  return `antigravity/cli/${AGY_CLIENT_VERSION} (aidev_client; os_type=${os}; arch=${cpu})`;
}
/**
 * The Google installed-app OAuth client pair, READ FROM THE INSTALLED agy
 * BINARY rather than committed here.
 *
 * Installed-app clients embed their "secret" in every copy, so Google does not
 * treat it as confidential — but that does not make it ours to publish, and
 * GitHub's push protection agrees. Scanning the binary we are already
 * authenticating on behalf of keeps the credential where its owner put it: if
 * agy is not installed, we simply cannot refresh, which is the correct answer
 * anyway. ~180MB scans in well under a second and the result is cached.
 */
/**
 * Refresh the Google OAuth token — only when the operator has supplied the
 * installed-app client pair.
 *
 * agy stores a Google OAuth token that expires hourly and refreshes it whenever
 * agy itself runs. Refreshing it ourselves needs the app's installed-app client
 * pair, and there is no honest way for AgEnD to obtain it: it is not recoverable
 * from the shipped binary (the strings that look like it are a different
 * client), and hard-coding the published pair would mean committing a
 * credential to a public repo — which GitHub push protection blocks, correctly.
 *
 * So it is opt-in. Without it, an expired token yields a clear "run `agy` once"
 * hint rather than a broken panel — and in the case this provider actually
 * exists for (a fleet with a live agy instance), agy is running and keeping its
 * own token fresh, so the refresh is rarely needed at all.
 */
function agyOAuthClient(env: NodeJS.ProcessEnv = process.env): { id: string; secret: string } | null {
  const id = env.AGY_OAUTH_CLIENT_ID?.trim();
  const secret = env.AGY_OAUTH_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

/** Refreshed bearer, cached until shortly before expiry. The CLI's token file is
 * never written back — it belongs to agy; refresh tokens are reusable. */
const agyTokenCache = new Map<string, { token: string; until: number; current: () => boolean }>();

/**
 * One quota bucket of `retrieveUserQuotaSummary` (agy's proto: QuotaSummaryBucket). `group` is not on the wire: it is
 * the display name of the QuotaSummaryGroup the bucket came in, copied on by agyQuotaBuckets.
 */
interface AgyBucket {
  bucketId?: string; displayName?: string; window?: string; disabled?: boolean;
  remainingFraction?: number; resetTime?: string; group?: string;
  /** Not on the summary's wire: the model's `modelProvider` (MODEL_PROVIDER_GOOGLE …), copied on by agyModelBuckets. */
  provider?: string;
}
interface AgyQuotaSummary { groups?: { displayName?: string; buckets?: AgyBucket[] }[]; buckets?: AgyBucket[] }

/** The summary's buckets, each tagged with its group's name. The top-level list (deprecated in the proto) only counts
 * when no group carries any bucket. */
export function agyQuotaBuckets(body: AgyQuotaSummary): AgyBucket[] {
  const grouped = (body.groups ?? []).flatMap(g => (g.buckets ?? []).map(b => ({ ...b, group: g.displayName?.trim() || undefined })));
  return grouped.length ? grouped : (body.buckets ?? []);
}

/** `fetchAvailableModels`: each model's own quota (agy's proto: ModelDetails.quotaInfo). */
interface AgyModels { models?: Record<string, { displayName?: string; modelProvider?: string; quotaInfo?: { remainingFraction?: number; resetTime?: string } }> }

/**
 * Each model's quota as a per-model bucket. Only models with a reset time count: agy's internal models (tab completion,
 * `chat_…`) report a bare 1 with none, which is no limit anyone runs into.
 */
export function agyModelBuckets(body: AgyModels): AgyBucket[] {
  return Object.entries(body.models ?? {}).flatMap(([id, m]) => m?.quotaInfo?.resetTime
    ? [{ bucketId: id, remainingFraction: m.quotaInfo.remainingFraction, resetTime: m.quotaInfo.resetTime, provider: m.modelProvider }]
    : []);
}

/**
 * The buckets to show: the summary's, then — for each pool the summary does not name — the models' own quotas
 * (#2174). agy 1.4 (2026-10-19, this machine's live account) answered the summary with only the "Claude and GPT
 * models" group while every Gemini model still had a quota of its own, so the Gemini pool vanished from the row.
 */
export function agyUsageBuckets(summary: AgyQuotaSummary, models: AgyModels | null): AgyBucket[] {
  const fromSummary = agyQuotaBuckets(summary);
  const named = new Set(fromSummary.map(b => { const id = agyBucketId(b); return id ? agyPool(b, id) : null; }));
  const allModels = models ? agyModelBuckets(models) : [];
  const fromModels = allModels.filter(b => !named.has(agyPool(b, b.bucketId!)));
  // AGEND-119: Gemini 4 Argon has a limit of its own only on some plans. The summary says so (a group of its own, as on a Pro plan); the models' quotas alone do not: on an Ultra plan (checked live 2026-11-09)
  // the summary has no Argon group and every Argon model carries the very quota the other Gemini models do — one snapshot of the Gemini five-hour pool (the same fraction and the same reset) — so a pool made of
  // them was that pool shown twice under another name. An Argon model whose quota repeats another bucket's — the summary's, or another (non-Argon) model's in the same answer — is that pool's, not a limit of
  // Argon's own; one whose quota differs from every other bucket's is a limit of its own and stays. (Not compared to the summary alone: its numbers are a little fresher than the models' — measured 0.8936
  // against 0.8911 for the same pool and the same reset — while the models of one pool agree with each other exactly.) What is read is the data's, never a plan's name.
  const isArgon = (b: AgyBucket) => !!(agyArgonPool(b.group) ?? agyArgonPool(b.bucketId));
  const references = [...fromSummary, ...allModels.filter(b => !isArgon(b))];
  return [...fromSummary, ...fromModels.filter(b => !isArgon(b) || !references.some(o => sameQuota(o, b)))];
}

/**
 * Two buckets that count against one limit: the same remaining fraction and the same reset (a rolling window of its own never ties to the second with another's). The trade-off: an independent pool that is exactly
 * in step with another (the same fraction AND the same reset time, both untouched at 100% for instance) is taken for a repeat and not drawn as a line of its own, until its numbers part. A quota with no reset time
 * never matches. That is a line missing for a while, never a wrong number; the other reading drew a repeat as a pool of its own (the Ultra account's Argon, measured) for as long as the account existed.
 */
function sameQuota(a: AgyBucket, b: AgyBucket): boolean {
  return typeof a.remainingFraction === "number" && typeof b.remainingFraction === "number" && Math.abs(a.remainingFraction - b.remainingFraction) < 1e-9
    && !!a.resetTime && a.resetTime === b.resetTime;
}

function agyBucketId(b: AgyBucket): string | undefined {
  return b.bucketId?.trim() || (b.group ? b.displayName?.trim() : undefined);
}

type AgyWindow = "session" | "weekly";
/** agy's limits: a five-hour session and a week (the buckets' own `window`: "5h", "weekly"). */
const AGY_WINDOW_MS: Record<AgyWindow, number> = { session: 5 * 3_600_000, weekly: 7 * 24 * 3_600_000 };
const AGY_POOLED: Record<string, { pool: string; window: AgyWindow }> = {
  "gemini-5h": { pool: "Gemini", window: "session" },
  "gemini-weekly": { pool: "Gemini", window: "weekly" },
  "3p-5h": { pool: "Claude & others", window: "session" },
  "3p-weekly": { pool: "Claude & others", window: "weekly" },
};

/**
 * The pool a bucket belongs to: its group when the summary names one (#1898), else its model's provider, else its id.
 * One nobody recognises is a pool of its own under its own name — never folded into another, so a vendor rename shows
 * up as a new row instead of hiding one (#2174).
 */
function agyPool(b: AgyBucket, id: string): string {
  const pooled = AGY_POOLED[id];
  if (pooled) return pooled.pool;
  // #2240: Gemini 4 Argon has a quota of its own on paid Pro plans ("Argon quota is separate", as agy shows it): its own pool,
  // from a summary group or from its models (gemini-4-argon-*), never folded into Gemini's worst-of by the rule below.
  const argon = agyArgonPool(b.group) ?? agyArgonPool(id);
  if (argon) return argon;
  const group = b.group;
  if (group) {
    if (/gemini/i.test(group)) return "Gemini";
    if (/claude|gpt|third.?party|\b3p\b/i.test(group)) return "Claude & others";
    return group;
  }
  const provider = b.provider?.replace(/^MODEL_PROVIDER_/, "");
  if (provider) {
    if (provider === "GOOGLE") return "Gemini";
    if (provider === "ANTHROPIC" || provider === "OPENAI") return "Claude & others";
    if (provider !== "UNSPECIFIED") return provider.replace(/_/g, " ");
  }
  return agyModelPool(id) ?? id;
}


/** The limit a bucket counts against ("Five Hour Limit", window "5h" …), or null for a per-model bucket. */
function agyWindow(b: AgyBucket, id: string): AgyWindow | null {
  const pooled = AGY_POOLED[id];
  if (pooled) return pooled.window;
  // One source at a time, the most specific first: the bucket's own window, then its id, then — only inside a named
  // group, where a per-model name ("Gemini 2.5 High") cannot occur — its display name. A word that merely appears in an
  // opaque id never overrides a window the bucket states.
  for (const text of [b.window, id, b.group ? b.displayName : undefined]) {
    const window = text ? agyWindowOf(text) : null;
    if (window) return window;
  }
  return null;
}

/** "5h", "5 h", "5-hour", "5_hours", "Five Hour Limit", "session" → session; "weekly", "7d", "7 days" → weekly. */
function agyWindowOf(text: string): AgyWindow | null {
  if (/(^|[^0-9.])5[\s_-]*h(ours?|rs?)?\b|five[\s_-]*h(ours?|rs?)\b|\bsession\b/i.test(text)) return "session";
  if (/week|(^|[^0-9.])7[\s_-]*d(ays?)?\b|seven[\s_-]*days?\b/i.test(text)) return "weekly";
  return null;
}

function agyLabel(pool: string, window: AgyWindow | null): { text: string; i18n: UsageI18nRef } {
  if (pool === "Claude & others") {
    return window === "session" ? { text: "Claude & others (session)", i18n: i18n("usage.metric.agy_claude_others_session") }
      : window === "weekly" ? { text: "Claude & others (weekly)", i18n: i18n("usage.metric.agy_claude_others_weekly") }
      : { text: pool, i18n: i18n("usage.metric.agy_claude_others") };
  }
  return window === "session" ? { text: `${pool} (session)`, i18n: i18n("usage.metric.named_session", pool) }
    : window === "weekly" ? { text: `${pool} (weekly)`, i18n: i18n("usage.metric.named_weekly", pool) }
    : { text: pool, i18n: i18n("usage.metric.named", pool) };
}

/**
 * Pool the summary's buckets into one metric per pool and limit.
 *
 * Three payload shapes exist:
 * - pooled ids (`gemini-5h`, `gemini-weekly`, `3p-5h`, `3p-weekly`), which map 1:1;
 * - PER-MODEL buckets (`gemini-3.6-flash-high`, `claude-sonnet-4-6`, …), aggregated into a Gemini pool and an
 *   everything-else pool;
 * - (#1898, agy 2026-10) named groups ("Gemini Models", "Claude and GPT Models") whose buckets are the group's
 *   five-hour and weekly limits. The group decides the pool; the bucket's window, id or name decides the limit.
 *
 * Every metric keeps the WORST remaining fraction of its buckets, because the binding constraint is the one that runs
 * out first. Within one pool a bucket with a known limit is authoritative over per-model buckets; one pool never hides
 * another. Disabled buckets (agy dims them, no number) are left out.
 */
export function agyPoolMetrics(buckets: AgyBucket[]): UsageMetric[] {
  const entries = new Map<string, { pool: string; window: AgyWindow | null; fraction: number; resetsAt: string | null; models: number }>();
  for (const b of buckets) {
    const id = agyBucketId(b);
    if (!id || b.disabled === true || typeof b.remainingFraction !== "number" || !Number.isFinite(b.remainingFraction)) continue;
    const pool = agyPool(b, id);
    const window = agyWindow(b, id);
    const key = `${pool}\u0000${window ?? ""}`;
    const reset = b.resetTime ?? null;
    const existing = entries.get(key);
    if (!existing) {
      entries.set(key, { pool, window, fraction: b.remainingFraction, resetsAt: reset, models: 1 });
      continue;
    }
    // Count every bucket in the entry; track the worst separately. Replacing the
    // whole entry on a new worst would restart the count at that bucket.
    existing.models += 1;
    if (b.remainingFraction < existing.fraction) {
      existing.fraction = b.remainingFraction;
      existing.resetsAt = reset;
    }
  }
  const limited = new Set([...entries.values()].filter(e => e.window).map(e => e.pool));
  const order = (w: AgyWindow | null) => (w === "session" ? 0 : w === "weekly" ? 1 : 2);
  const pools = [...new Set([...entries.values()].map(e => e.pool))];
  return [...entries.values()]
    .filter(e => e.window || !limited.has(e.pool))
    .sort((a, b) => pools.indexOf(a.pool) - pools.indexOf(b.pool) || order(a.window) - order(b.window))
    .map(e => {
      const label = agyLabel(e.pool, e.window), pool = agyLabel(e.pool, null);
      const metric: UsageMetric = { label: label.text, labelI18n: label.i18n, type: "percent", used: (1 - e.fraction) * 100, resetsAt: e.resetsAt,
        // #2240: its window's length and its pool — the compact view shows a line per pool (Argon among them).
        ...(e.window ? { windowMs: AGY_WINDOW_MS[e.window] } : {}), pool: { label: pool.text, labelI18n: pool.i18n } };
      // Which number this is: the highest usage across the pool's models. Without
      // it a flat 0% right after a weekly rollover is indistinguishable from a
      // broken reading — which is exactly how it was reported.
      if (!e.window || e.models > 1) {
        metric.note = `busiest of ${e.models} model${e.models === 1 ? "" : "s"}`;
        metric.noteI18n = i18n(e.models === 1 ? "usage.note.busiest_model" : "usage.note.busiest_models", e.models);
      }
      return metric;
    });
}

interface AgyStoredToken { access_token?: string; refresh_token?: string; expiry?: string; expiry_date?: number }

/**
 * agy's token file, in either shape.
 *
 * This machine writes it nested (`{ token: {...}, id_token, auth_method }`),
 * which is what the provider was built against. Flat (`{ access_token, ... }`)
 * is accepted too — it costs one `??` and other installs or future agy versions
 * may differ. `expiry_date` (epoch ms, the shape ~/.gemini/oauth_creds.json
 * uses) is read alongside `expiry` (RFC3339) for the same reason.
 */
export function readAgyToken(file: unknown): AgyStoredToken {
  const f = (file ?? {}) as { token?: AgyStoredToken } & AgyStoredToken;
  const nested = f.token;
  return nested?.access_token || nested?.refresh_token ? nested : f;
}

/** RFC3339 `expiry` or epoch-ms `expiry_date`, whichever the file carries. */
function agyExpiryMs(t: AgyStoredToken): number {
  if (typeof t.expiry_date === "number" && Number.isFinite(t.expiry_date)) return t.expiry_date;
  return t.expiry ? new Date(t.expiry).getTime() : 0;
}

export const agyStoreStamp = Symbol("agyStoreStamp");
/**
 * #5714: which agy login a reading belongs to, across agy's own token refreshes. A refresh rewrites the token file (a new
 * stamp) but keeps its refresh token; a different sign-in never has the same one. Only a digest, kept in memory (never
 * persisted, logged or sent), and computed once per file stamp.
 */
export const agyLoginKey = Symbol("agyLoginKey");
const agyLoginKeys = new Map<string, { stamp: string; key: string | undefined }>();
function agyLoginKeyOf(file: string, stamp: string | undefined): string | undefined {
  if (!stamp) return undefined;
  const known = agyLoginKeys.get(file);
  if (known?.stamp === stamp) return known.key;
  let key: string | undefined;
  try {
    const refresh = readAgyToken(JSON.parse(readFileSync(file, "utf8"))).refresh_token;
    if (typeof refresh === "string" && refresh.length >= 16) key = createHash("sha256").update("agend-agy-login\0").update(refresh).digest("hex");
  } catch { /* unreadable: no key, so only the exact stamp vouches */ }
  agyLoginKeys.set(file, { stamp, key });
  return key;
}

/** 2.5's credential-home resolver and single token filename (the 2.4.x helper split a two-part path). */
function agyTokenFile(storeHome?: string): string {
  return join(storeHome ?? credentialHomeSpec("antigravity")!.sharedRoot(), AGY_TOKEN_FILE);
}

// Bind the read before I/O. Only a regular file with unchanged identity can
// vouch for a saved reading after restart. Never persist its path or contents.
function usageFileStamp(file: string): string | undefined {
  try {
    // Follow links just like readFile so a retargeted login changes the stamp.
    const st = statSync(file, { bigint: true });
    if (st.isFile()) return [st.dev, st.ino, st.size, st.ctimeNs, st.mtimeNs].join(":");
  } catch { /* no reuse without a verifiable login */ }
}

// Additional guard for reusing HTTP readings across inventory rebuilds.
// This never authorizes stale fallback, nor is it serialized with the row.
function bindUsageStore(p: UsageProvider): (() => boolean) | undefined {
  let file: string;
  if (p.id === "grok") file = join(process.env.GROK_HOME || join(homedir(), ".grok"), "auth.json");
  else if (p.id === "kiro" || p.id.startsWith("kiro:")) {
    file = join(p.profile ? credentialProfileStoreHome(getAgendHome(), "kiro-cli", p.profile) : kiroDefaultHome(), "data.sqlite3");
  } else return;
  const stamp = usageFileStamp(file);
  if (!stamp) return;
  const wal = file.endsWith(".sqlite3") ? file + "-wal" : undefined;
  const before = wal && usageFileStamp(wal);
  return () => stamp === usageFileStamp(file) && (!wal || before === usageFileStamp(wal));
}

/** True when a row represents the CLI-observed Antigravity account cap overlay (live binding window or legacy error key). */
export function isAgyCapRow(row: Pick<ProviderUsage, "metrics" | "errorI18n" | "hintI18n">): boolean {
  return row.errorI18n?.key === "usage.error.agy_cap"
    || row.hintI18n?.key === "usage.error.agy_cap"
    || row.metrics.some(m => m.labelI18n?.key === "usage.metric.agy_account_cap");
}

export function sameUsageStore(row: ProviderUsage, now: number): boolean {
  if (row.id === "antigravity" || row.id.startsWith("antigravity:")) {
    // The pane cap is local and overrides even a fresh service reading.
    if (getProviderRateLimit(row.id.toLowerCase(), now) || isAgyCapRow(row)) return false;
  }
  if (row.id === "claude" || row.id.startsWith("claude:")) {
    if (claudeSubscriptionSuppressed(getAgendHome(), row.profile ?? null)) {
      const target = row.profile ?? defaultUsageTarget(getAgendHome());
      return row.via === "usage-signin" && !!target && !!row[usageGrant]
        && usageSigninReadable(target, row, now, true);
    }
    if (row.via === "usage-signin") return false;
  }
  return row[loginCurrent]?.() ?? row[storeUnchanged]?.() ?? false;
}

export function agyReadingBinding(id: string) {
  const profile = id === "antigravity" ? null : id.slice("antigravity:".length);
  if (profile !== null && !isCredentialProfileName(profile)) return {};
  const file = agyTokenFile(profile ? credentialProfileStoreHome(getAgendHome(), "antigravity", profile) : undefined);
  const stamp = usageFileStamp(file);
  const key = agyLoginKeyOf(file, stamp);
  const current = bindAntigravityLogin(id);
  // The same file, or (#5714) the same login after agy refreshed its token in place.
  const same = () => { const now = usageFileStamp(file); return stamp === now || (!!key && key === agyLoginKeyOf(file, now)); };
  return { [agyStoreStamp]: stamp, [agyLoginKey]: key, [loginCurrent]: () => current() && same() };
}

/** `storeHome` (AGEND-119): a named account's own folder, which holds its `antigravity-oauth-token`; none: the default sign-in's (`~/.gemini/antigravity-cli`). */
async function agyAccessToken(storeHome: string | undefined, current: () => boolean): Promise<{ token: string } | { error: string; errorI18n: UsageI18nRef } | null> {
  const file = agyTokenFile(storeHome);
  const stamp = usageFileStamp(file);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null; // no agy login on this machine (or in this account's folder)
  }
  const t = readAgyToken(raw);
  const expiryMs = agyExpiryMs(t);
  if (t.access_token && expiryMs > Date.now() + 60_000) return { token: t.access_token };
  const cached = agyTokenCache.get(file);
  if (stamp && cached && cached.current() && cached.until > Date.now()) return { token: cached.token };

  const client = agyOAuthClient();
  if (!t.refresh_token || !client) {
    if (!t.access_token) return null;
    return {
      error: client
        ? "Access token expired and no refresh token is stored. Run `agy` once."
        : "Access token expired. Turn on Keep connection alive for this account (Settings → AI accounts & keys) to renew it every hour, or run `agy` once.",
      errorI18n: client
        ? i18n("usage.error.agy_no_refresh")
        : i18n("usage.error.agy_token_expired"),
    };
  }
  try {
    const res = await usageFetch("antigravity", "https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: client.id,
        client_secret: client.secret,
        refresh_token: t.refresh_token,
        grant_type: "refresh_token",
      }),
      signal: AbortSignal.timeout(LONGEST_SINGLE_FETCH_MS),
    });
    if (!res.ok) return { error: "Google sign-in expired. Run `agy` once to log in again.", errorI18n: i18n("usage.error.agy_login_expired") };
    const body = await res.json() as { access_token?: string; expires_in?: number };
    if (!body.access_token) return { error: "Google token refresh returned no token.", errorI18n: i18n("usage.error.agy_refresh_empty") };
    if (stamp && current()) agyTokenCache.set(file, {
      current: () => current() && stamp === usageFileStamp(file),
      token: body.access_token,
      until: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 120) * 1000,
    });
    return { token: body.access_token };
  } catch {
    return { error: "Could not reach oauth2.googleapis.com.", errorI18n: i18n("usage.error.unreachable", "oauth2.googleapis.com") };
  }
}

/**
 * The models' own quotas (`fetchAvailableModels`, the list agy's model picker reads), from the same base as the
 * summary. Only what the summary leaves out is taken from it, so a failure here costs nothing: null. Optional, so it
 * never costs the row the summary already in hand (#2176 review, as the Codex ticket list, #1246): once the summary
 * has answered it gets only what is left before the provider deadline, less a margin, and is then cancelled.
 */
const AGY_MODELS_DEADLINE_MARGIN_MS = 1_000;

function agyModels(base: string, token: string): AgyOptionalRead<AgyModels> {
  return agyOptionalRead<AgyModels>(base, token, "fetchAvailableModels", "{}");
}

/**
 * The plan's name for the row (Google AI Pro …): `loadCodeAssist`, asked as agy asks it (its client metadata), read
 * like the models' quotas — alongside the summary, optional, cancelled at the deadline. The paid tier wins over the
 * current one, as OpenUsage reads it: a Pro account's current tier is "free-tier" (named "Antigravity").
 */
const AGY_LOAD_CODE_ASSIST_BODY = JSON.stringify({ metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" } });
interface AgyCodeAssist { paidTier?: { id?: unknown; name?: unknown }; currentTier?: { id?: unknown; name?: unknown } }
function agyCodeAssist(base: string, token: string): AgyOptionalRead<AgyCodeAssist> {
  return agyOptionalRead<AgyCodeAssist>(base, token, "loadCodeAssist", AGY_LOAD_CODE_ASSIST_BODY);
}
/** The plan's name from loadCodeAssist: the paid tier's, else the current tier's (its name, else its id), else null; at most
 *  AGY_PLAN_MAX characters (it is a badge on one line, and the text comes from the server). */
export function agyPlan(body: AgyCodeAssist | null): string | null {
  for (const tier of [body?.paidTier, body?.currentTier]) {
    for (const v of [tier?.name, tier?.id]) if (typeof v === "string" && v.trim()) return truncatePlan(v.trim());
  }
  return null;
}
const AGY_PLAN_MAX = 64;
function truncatePlan(name: string): string {
  const chars = [...name];
  return chars.length <= AGY_PLAN_MAX ? name : `${chars.slice(0, AGY_PLAN_MAX - 1).join("")}…`;
}

type AgyOptionalRead<T> = { within(budgetMs: number): Promise<T | null>; cancel(): void };
/** One optional Cloud Code read beside the summary: its body, or null on any failure; bounded by the caller's budget. */
function agyOptionalRead<T extends object>(base: string, token: string, method: string, requestBody: string): AgyOptionalRead<T> {
  const abort = new AbortController();
  const result = (async () => {
    const res = await usageFetch("antigravity", `${base}/v1internal:${method}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": agyUserAgent() },
      body: requestBody,
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(LONGEST_SINGLE_FETCH_MS)]),
    });
    if (!res.ok) return null;
    const body = await res.json() as T | null;
    return body && typeof body === "object" ? body : null;
  })().catch(() => null);
  return {
    cancel: () => abort.abort(),
    async within(budgetMs) {
      // No time left: an answer already in hand still counts (it settles first), nothing is waited for.
      if (!(budgetMs > 0)) return Promise.race([result, Promise.resolve(null)]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The timer settles the race, so a fetch that ignores its signal cannot hold the row; the caller then cancels it.
      const timedOut = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), budgetMs); });
      try { return await Promise.race([result, timedOut]); } finally { clearTimeout(timer); }
    },
  };
}

// A quota entitlement failure can occur with a valid login. Keep vendor messages and metadata out of the row.
async function agyDenial(res: Response): Promise<"auth" | "subscription" | { reason: string }> {
  const body = await res.json().catch(() => null) as { error?: { status?: unknown; details?: unknown } } | null;
  const error = body?.error;
  const reasons: string[] = Array.isArray(error?.details) ? error.details
    .map(detail => detail?.reason)
    .filter(reason => typeof reason === "string" && /^[A-Z][A-Z0-9_]{0,95}$/.test(reason)) : [];
  const invalid = ["INVALID_TOKEN", "ACCESS_TOKEN_INVALID", "ACCESS_TOKEN_EXPIRED", "ACCESS_TOKEN_REVOKED"];
  if (error?.status === "UNAUTHENTICATED" || reasons.some(r => invalid.includes(r))) return "auth";
  if (error?.status === "PERMISSION_DENIED" && reasons.includes("SUBSCRIPTION_REQUIRED")) return "subscription";
  return { reason: reasons[0] ?? "HTTP 403" };
}

export async function fetchAntigravityUsage(storeHome?: string, scope: ClaudeUsageScope = {}): Promise<Omit<ProviderUsage, "id" | "name">> {
  // Monotonic: the deadline the models' budget is measured against is a timer, which a wall-clock change does not move.
  const startedAt = performance.now();
  // A CLI-observed rate limit outranks anything the quota API says. The bucket
  // summary cannot see the account-level individual cap: verified live, it
  // reported every bucket 0% used in the same minute the CLI was refusing work
  // with "Individual quota reached". Showing those buckets would be the exact
  // misleading 🟢 0% this overlay exists to correct — so the row goes red and
  // the buckets are withheld until the cap lifts.
  // The cap is kept per account (AGEND-250, #3771 review P2-6): the pane of an agent that hit it is reported under the credential that agent was launched with (`antigravityCapKey`: the default's, or the
  // named account's), and this row reads its own account's key only. A row asked for a folder without saying which account it is (no `scope.profile`) has none to read: never another account's.
  const capAlert = storeHome && !scope.profile ? null : getProviderRateLimit(antigravityCapKey(storeHome ? scope.profile : null));
  if (capAlert) {
    return {
      status: "ok",
      metrics: [{
        label: "Account cap",
        labelI18n: i18n("usage.metric.agy_account_cap"),
        pool: { label: "Account cap", labelI18n: i18n("usage.metric.agy_account_cap") },
        type: "percent",
        used: 100,
        resetsAt: new Date(capAlert.resetsAtMs).toISOString(),
        note: "binding",
        noteI18n: i18n("usage.note.binding"),
      }],
    };
  }

  const auth = await agyAccessToken(storeHome, bindAntigravityLogin(antigravityCapKey(scope.profile)));
  if (auth === null) {
    return { status: "no-credentials", hint: "Log in with the Antigravity CLI (`agy`).", hintI18n: i18n("usage.hint.login_agy"), metrics: [] };
  }
  if ("error" in auth) return { status: "error", error: auth.error, errorI18n: auth.errorI18n, metrics: [] };

  let denied: "subscription" | { reason: string } | undefined;
  for (const base of AGY_CLOUDCODE_URLS) {
    // Alongside the summary, not after it: one more round trip in the chain would push a slow-but-healthy pair past
    // the provider deadline. Cancelled when the summary fails (it never rejects).
    const models = agyModels(base, auth.token);
    const codeAssist = agyCodeAssist(base, auth.token);
    try {
      let res: Response;
      try {
        res = await usageFetch("antigravity", `${base}/v1internal:retrieveUserQuotaSummary`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${auth.token}`,
            "Content-Type": "application/json",
            "User-Agent": agyUserAgent(),
          },
          body: "{}",
          signal: AbortSignal.timeout(LONGEST_SINGLE_FETCH_MS),
        });
      } catch { continue; }
      const denial = res.status === 403 ? await agyDenial(res) : undefined;
      if (res.status === 401 || denial === "auth") {
        return { status: "error", error: "Token rejected. Run `agy` once to refresh the login.", errorI18n: i18n("usage.error.token_rejected", "agy"), metrics: [] };
      }
      // Try the alternate endpoint, retaining the most specific denial if neither returns quota.
      if (denial === "subscription") denied = denial;
      else if (denial && denied !== "subscription" && (!denied || denied.reason === "HTTP 403")) denied = denial;
      if (!res.ok) continue;
      let body: AgyQuotaSummary;
      try { body = await res.json() as typeof body; } catch { continue; }
      const budgetMs = providerDeadlineMs - (performance.now() - startedAt) - AGY_MODELS_DEADLINE_MARGIN_MS;
      const [modelList, assist] = await Promise.all([models.within(budgetMs), codeAssist.within(budgetMs)]);
      const metrics = agyPoolMetrics(agyUsageBuckets(body ?? {}, modelList));
      if (denied && !metrics.length) continue; // An empty summary cannot resolve a previous permission denial.
      const plan = agyPlan(assist);
      return metrics.length
        ? { status: "ok", plan, metrics }
        : { status: "ok", plan, hint: "No quota information reported for this account.", hintI18n: i18n("usage.hint.no_quota"), metrics: [] };
    } finally {
      models.cancel();                                  // a base given up on, or a read already settled: nothing left to wait for
      codeAssist.cancel();
    }
  }
  if (denied === "subscription") {
    return { status: "error", error: "A subscription is required to view Antigravity usage. Check this account's subscription or switch to a subscribed account.",
      errorI18n: i18n("usage.error.agy_subscription_required"), metrics: [] };
  }
  if (denied) {
    return { status: "error", error: `Google denied access to Antigravity usage (${denied.reason}). Check this account's permissions.`,
      errorI18n: i18n("usage.error.agy_access_denied", denied.reason), metrics: [] };
  }
  return { status: "error", error: "Could not reach the Cloud Code quota endpoints.", errorI18n: i18n("usage.error.unreachable", "Cloud Code quota endpoints"), metrics: [] };
}

// ── Codex ────────────────────────────────────────────────────────────────────

const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
/** The reset tickets one by one (read only; the CLI redeems through `…/consume`, which AgEnD never calls). */
const CODEX_RESET_CREDITS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
/**
 * The ticket list is optional — only the expiry hangs on it — so it gets a short budget, and never more than the time
 * left before the provider deadline minus a margin (#1246 review): a slow usage answer followed by a stalled list must
 * still return the numbers already in hand, not lose the whole row to the deadline.
 */
const CODEX_TICKET_LOOKUP_MS = 3_000;
const CODEX_TICKET_DEADLINE_MARGIN_MS = 1_000;
const CREDIT_USD_RATE = 0.04;

type CodexWindow = { used_percent?: unknown; limit_window_seconds?: unknown; reset_at?: unknown; reset_after_seconds?: unknown };

function codexResetIso(win: CodexWindow, nowMs: number): string | null {
  if (typeof win.reset_at === "number" && Number.isFinite(win.reset_at)) return new Date(win.reset_at * 1000).toISOString();
  if (typeof win.reset_after_seconds === "number" && Number.isFinite(win.reset_after_seconds)) {
    return new Date(nowMs + win.reset_after_seconds * 1000).toISOString();
  }
  return null;
}

// Codex normally puts the 5-hour window in primary and weekly in secondary, but
// a window's own limit_window_seconds wins when present. Some plans (e.g. Team)
// report a monthly window — label by actual duration, never by slot.
function codexWindows(
  rateLimit: { primary_window?: unknown; secondary_window?: unknown } | undefined,
  labels: {
    session: { text: string; i18n: UsageI18nRef };
    weekly: { text: string; i18n: UsageI18nRef };
    monthly: { text: string; i18n: UsageI18nRef };
    other: (days: number) => { text: string; i18n: UsageI18nRef };
  },
  nowMs: number,
): UsageMetric[] {
  const candidates = [
    { win: rateLimit?.primary_window as CodexWindow | undefined, fallback: "session" as const },
    { win: rateLimit?.secondary_window as CodexWindow | undefined, fallback: "weekly" as const },
  ].filter(c => c.win && typeof c.win === "object");

  const metrics: UsageMetric[] = [];
  for (const { win, fallback } of candidates) {
    if (!win || typeof win.used_percent !== "number") continue;
    const explicitMs = typeof win.limit_window_seconds === "number" && Number.isFinite(win.limit_window_seconds)
      ? win.limit_window_seconds * 1000 : null;
    const windowMs = explicitMs ?? (fallback === "session" ? SESSION_MS : WEEK_MS);
    let label: { text: string; i18n: UsageI18nRef };
    if (windowMs === SESSION_MS) label = labels.session;
    else if (windowMs === WEEK_MS) label = labels.weekly;
    else if (windowMs >= 27 * 864e5 && windowMs <= 32 * 864e5) label = labels.monthly;
    else if (explicitMs) label = labels.other(Math.round(windowMs / 864e5));
    else label = fallback === "session" ? labels.session : labels.weekly;
    metrics.push({ label: label.text, labelI18n: label.i18n, type: "percent", used: win.used_percent, resetsAt: codexResetIso(win, nowMs), windowMs });
  }
  return metrics;
}

function codexPlan(planType: unknown): string | null {
  if (typeof planType !== "string" || !planType.trim()) return null;
  switch (planType.trim().toLowerCase()) {
    case "prolite": return "Pro 5x";
    case "pro": return "Pro 20x";
    default: return planType.trim().split("_").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  }
}

/**
 * When the soonest of the still-available reset tickets expires (#1244): min(expires_at) over the tickets whose status
 * is "available", skipping ones with no expiry or one already past. null when there is none — or when the list cannot
 * be read: the count still shows, without an expiry.
 */
export function codexTicketsNearestExpiry(body: unknown, nowMs: number): string | null {
  const credits = (body as { credits?: unknown } | null)?.credits;
  let best: number | null = null;
  for (const c of Array.isArray(credits) ? credits : []) {
    const ticket = c as { status?: unknown; expires_at?: unknown } | null;
    if (ticket?.status !== "available" || typeof ticket.expires_at !== "string") continue;
    const at = Date.parse(ticket.expires_at);
    if (Number.isFinite(at) && at > nowMs && (best === null || at < best)) best = at;
  }
  return best === null ? null : new Date(best).toISOString();
}

async function codexNearestTicketExpiry(headers: Record<string, string>, nowMs: number, budgetMs: number): Promise<string | null> {
  if (!(budgetMs > 0)) return null;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The timer both aborts the request and settles the race, so a fetch that ignores its signal cannot hold the row.
  const timedOut = new Promise<null>(resolve => { timer = setTimeout(() => { abort.abort(); resolve(null); }, budgetMs); });
  const lookup = (async () => {
    const res = await usageFetch("codex", CODEX_RESET_CREDITS_URL, { headers, signal: abort.signal });
    if (!res.ok) return null;
    return codexTicketsNearestExpiry(await res.json(), nowMs);
  })().catch(() => null);
  try {
    return await Promise.race([lookup, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchCodexUsage(storeHome?: string, scope?: UsageFetchScope): Promise<Omit<ProviderUsage, "id" | "name">> {
  // Monotonic: the deadline this budget is measured against is a timer, which a wall-clock change does not move.
  const startedAt = performance.now();
  // A credential profile owns its own auth.json; without one this is the shared
  // login, exactly as before.
  const home = storeHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
  const file = join(home, "auth.json");
  let auth: CodexAuth;
  let current: () => boolean;
  try {
    const bytes = await readFile(file);
    current = bindLogin(file, bytes);
    scope?.onLoginBound?.(current);
    auth = JSON.parse(bytes.toString("utf8"));
  } catch {
    return { status: "no-credentials", hint: "Log in with the Codex CLI (`codex`).", hintI18n: i18n("usage.hint.login_codex"), metrics: [] };
  }
  if (!current()) return { status: "error", metrics: [], [loginCurrent]: current };
  const row = await readCodexMeters(auth, storeHome !== undefined, startedAt);
  return { ...row, [loginCurrent]: current };
}

type CodexAuth = { tokens?: { access_token?: string; account_id?: string } };
async function readCodexMeters(auth: CodexAuth, profile: boolean, startedAt: number): Promise<Omit<ProviderUsage, "id" | "name">> {
  const accessToken = auth?.tokens?.access_token;
  if (!accessToken) {
    return { status: "no-credentials", hint: "auth.json has no OAuth login (API-key-only auth cannot read usage).", hintI18n: i18n("usage.hint.codex_no_oauth"), metrics: [] };
  }

  // M-4240: a named account's login lives in its own folder, which a bare `codex` (the default ~/.codex) never touches.
  // Its fix is an agent on it (its next request refreshes the login, through the link into that folder), or Reconnect.
  const exp = jwtExpiryMs(accessToken);
  if (exp && exp < Date.now()) {
    return profile
      ? { status: "error", error: "Access token expired. If an agent uses this account, send it a message to refresh the login. If that doesn't help, or no agent uses it, press Reconnect in Settings → AI accounts & keys.", errorI18n: i18n("usage.error.codex_profile_token_expired"), metrics: [] }
      : { status: "error", error: "Access token expired. Run `codex` once to refresh it.", errorI18n: i18n("usage.error.codex_token_expired"), metrics: [] };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json",
    "User-Agent": "agend-usage",
  };
  if (auth.tokens?.account_id) headers["ChatGPT-Account-Id"] = auth.tokens.account_id;

  let res: Response;
  try {
    res = await usageFetch("codex", CODEX_USAGE_URL, { headers, signal: AbortSignal.timeout(10_000) });
  } catch {
    return { status: "error", error: "Could not reach chatgpt.com.", errorI18n: i18n("usage.error.unreachable", "chatgpt.com"), metrics: [] };
  }
  // #5381: 401/403 here only establish that the usage request failed. The model API can still accept the login.
  if (res.status === 401 || res.status === 403) {
    return {
      status: "error", metrics: [],
      error: profile ? "Couldn’t read Codex usage. If an agent uses this account, send it a message to refresh the login. If that doesn’t help, or no agent uses it, press Reconnect in Settings → AI accounts & keys." : "Couldn't read Codex usage. Run `codex` once to refresh the login.",
      errorI18n: i18n(profile ? "usage.error.codex_profile_usage_refused" : "usage.error.codex_usage_refused"),
    };
  }
  if (!res.ok) return { status: "error", error: `Usage request failed (HTTP ${res.status}).`, errorI18n: i18n("usage.error.http", res.status), metrics: [] };

  let body: Record<string, unknown>;
  try { body = await res.json() as Record<string, unknown>; } catch {
    return { status: "error", error: "Invalid response from usage endpoint.", errorI18n: i18n("usage.error.invalid_response"), metrics: [] };
  }

  const nowMs = Date.now();
  const metrics = codexWindows(body.rate_limit as never, {
    session: { text: "Session", i18n: i18n("usage.metric.session") },
    weekly: { text: "Weekly", i18n: i18n("usage.metric.weekly") },
    monthly: { text: "Monthly", i18n: i18n("usage.metric.monthly") },
    other: d => ({ text: `${d}-day window`, i18n: i18n("usage.metric.days_window", d) }),
  }, nowMs);

  // Model-specific limits (e.g. Spark) ride in additional_rate_limits, same window shape.
  for (const entry of Array.isArray(body.additional_rate_limits) ? body.additional_rate_limits : []) {
    const e = entry as { limit_name?: string; metered_feature?: string; normal_model_slug?: unknown; rate_limit?: unknown };
    if (!e || typeof e !== "object" || !e.rate_limit) continue;
    const rawName = e.limit_name || e.metered_feature || "Model limit";
    // A reserve is not one more per-model limit (#936). The API names it only
    // `gpt-reserve`; the Codex TUI calls it after the model it backs — "Luna
    // Reserve" for `normal_model_slug: gpt-5.6-luna` — so that is the label,
    // with the raw name kept as a note. And it is not model-scoped: model rows
    // at 0% are hidden to spare a list of untouched per-model limits, but an
    // untouched reserve is exactly the thing worth seeing, and hiding it is how
    // /usage came to show a single weekly line.
    const reserveFor = /-reserve$/i.test(rawName) && typeof e.normal_model_slug === "string"
      ? e.normal_model_slug.split("-").pop()?.trim() : undefined;
    const name = reserveFor ? `${reserveFor.charAt(0).toUpperCase()}${reserveFor.slice(1)} Reserve` : rawName;
    const windows = codexWindows(e.rate_limit as never, {
      session: { text: name, i18n: i18n("usage.metric.named", name) },
      weekly: { text: `${name} (weekly)`, i18n: i18n("usage.metric.named_weekly", name) },
      monthly: { text: `${name} (monthly)`, i18n: i18n("usage.metric.named_monthly", name) },
      other: d => ({ text: `${name} (${d}d)`, i18n: i18n("usage.metric.named_days", name, d) }),
    }, nowMs);
    metrics.push(...windows.map(metric => reserveFor
      ? { ...metric, note: rawName }
      : { ...metric, scope: "model" as const }));
  }

  const resets = body.rate_limit_reset_credits as { available_count?: unknown } | undefined;
  if (typeof resets?.available_count === "number" && resets.available_count >= 0) {
    const available = Math.floor(resets.available_count);
    // #1244: the usage endpoint gives only the count; when each ticket expires is on the tickets' own list.
    const budgetMs = Math.min(CODEX_TICKET_LOOKUP_MS, providerDeadlineMs - (performance.now() - startedAt) - CODEX_TICKET_DEADLINE_MARGIN_MS);
    const expiresAt = available > 0 ? await codexNearestTicketExpiry(headers, nowMs, budgetMs) : null;
    metrics.push({
      label: "Rate limit resets", labelI18n: i18n("usage.metric.rate_limit_resets"),
      type: "count", value: available,
      unit: "available", unitI18n: i18n("usage.unit.available"),
      ...(expiresAt ? { expiresAt } : {}),
    });
  }

  const credits = body.credits as { balance?: unknown; has_credits?: unknown } | undefined;
  let remaining: number | null = null;
  if (typeof credits?.balance === "number") remaining = credits.balance;
  else if (credits?.has_credits === false) remaining = 0;
  if (remaining !== null) {
    const count = Math.max(0, Math.floor(remaining));
    metrics.push({
      label: "Credits", labelI18n: i18n("usage.metric.credits"), type: "count", value: count,
      unit: "credits", unitI18n: i18n("usage.unit.credits"), note: `≈ $${(count * CREDIT_USD_RATE).toFixed(2)}`,
    });
  }

  return { status: "ok", plan: codexPlan(body.plan_type), metrics };
}

// ── Grok ─────────────────────────────────────────────────────────────────────

const GROK_CREDITS_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const GROK_SETTINGS_URL = "https://cli-chat-proxy.grok.com/v1/settings";
const GROK_REFRESH_URL = "https://auth.x.ai/oauth2/token";
const GROK_DEFAULT_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
const GROK_WEEKLY_PERIOD = "USAGE_PERIOD_TYPE_WEEKLY";
const GROK_REFRESH_BUFFER_MS = 5 * 60 * 1000;

interface GrokAuthEntry {
  key?: string;
  refresh_token?: string;
  refresh?: string;
  id_token?: string;
  expires_at?: string;
  expires?: string;
  oidc_client_id?: string;
}

function grokEntryExpiryMs(entry: GrokAuthEntry, token: string): number | null {
  const fromJwt = jwtExpiryMs(token);
  if (fromJwt) return fromJwt;
  const raw = entry.expires_at || entry.expires;
  if (typeof raw === "string") {
    const ms = new Date(raw).getTime();
    if (!Number.isNaN(ms)) return ms;
  }
  return null;
}

async function grokRefreshAndPersist(
  file: string,
  auth: Record<string, GrokAuthEntry>,
  entryKey: string,
  entry: GrokAuthEntry,
): Promise<{ token: string; error?: never; errorI18n?: never } | { token?: never; error: string; errorI18n: UsageI18nRef }> {
  // Refuse to refresh unless the rotated tokens can be written back — a rotated
  // refresh token that only lives in our memory would break `grok` itself.
  try { await access(file, constants.W_OK); } catch {
    return { error: "Token expired and auth.json is read-only. Run `grok` once to refresh it.", errorI18n: i18n("usage.error.grok_auth_readonly") };
  }
  const refreshToken = (entry.refresh_token || entry.refresh || "").trim();
  if (!refreshToken) return { error: "Token expired and no refresh token found. Run `grok login`.", errorI18n: i18n("usage.error.grok_no_refresh") };

  const clientId = entry.oidc_client_id?.trim()
    || entryKey.split("::").pop()?.trim()
    || GROK_DEFAULT_CLIENT_ID;

  let res: Response;
  try {
    res = await usageFetch("grok", GROK_REFRESH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken }),
      signal: AbortSignal.timeout(LONGEST_SINGLE_FETCH_MS),
    });
  } catch {
    return { error: "Could not reach auth.x.ai to refresh the token.", errorI18n: i18n("usage.error.grok_refresh_unreachable") };
  }
  if (!res.ok) return { error: "Grok session expired. Run `grok login` again.", errorI18n: i18n("usage.error.grok_expired") };

  let body: { access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number };
  try { body = await res.json() as typeof body; } catch {
    return { error: "Invalid refresh response from auth.x.ai.", errorI18n: i18n("usage.error.grok_invalid_refresh") };
  }
  if (!body.access_token) return { error: "Grok session expired. Run `grok login` again.", errorI18n: i18n("usage.error.grok_expired") };

  // Update only this entry's fields, preserving everything else in the file
  // (other accounts' entries included).
  const updated: GrokAuthEntry = { ...(auth[entryKey] ?? {}) };
  updated.key = body.access_token;
  if (body.refresh_token) updated.refresh_token = body.refresh_token;
  if (body.id_token) updated.id_token = body.id_token;
  if (typeof body.expires_in === "number") updated.expires_at = new Date(Date.now() + body.expires_in * 1000).toISOString();
  try {
    await writeFile(file, JSON.stringify({ ...auth, [entryKey]: updated }, null, 2));
  } catch {
    return { error: "Refreshed but could not write auth.json — refusing to continue without persisting. Run `grok` once instead.", errorI18n: i18n("usage.error.grok_persist") };
  }
  return { token: body.access_token };
}

function grokHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    "X-XAI-Token-Auth": "xai-grok-cli",
    Accept: "application/json",
    "User-Agent": "agend-usage",
  };
}

async function fetchGrokUsage(): Promise<Omit<ProviderUsage, "id" | "name">> {
  const home = process.env.GROK_HOME || join(homedir(), ".grok");
  const file = join(home, "auth.json");
  let auth: Record<string, GrokAuthEntry>;
  try {
    auth = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return { status: "no-credentials", hint: "Log in with the Grok CLI (`grok login`).", hintI18n: i18n("usage.hint.login_grok"), metrics: [] };
  }

  const entries = Object.entries(auth).filter(([, e]) => typeof e?.key === "string" && e.key.trim());
  if (!entries.length) return { status: "no-credentials", hint: "auth.json has no usable login. Run `grok login`.", hintI18n: i18n("usage.hint.grok_no_login"), metrics: [] };

  const [entryKey, entry] = entries[0];
  let token = (entry.key as string).trim();

  const expiry = grokEntryExpiryMs(entry, token);
  if (expiry && expiry - Date.now() <= GROK_REFRESH_BUFFER_MS) {
    const refreshed = await grokRefreshAndPersist(file, auth, entryKey, entry);
    if (refreshed.error) return { status: "error", error: refreshed.error, errorI18n: refreshed.errorI18n, metrics: [] };
    token = refreshed.token as string;
  }

  const fetchBoth = async (tok: string) => {
    const [credits, settings] = await Promise.all([
      usageFetch("grok", GROK_CREDITS_URL, { headers: grokHeaders(tok), signal: AbortSignal.timeout(10_000) }),
      usageFetch("grok", GROK_SETTINGS_URL, { headers: grokHeaders(tok), signal: AbortSignal.timeout(10_000) }).catch(() => null),
    ]);
    return { credits, settings };
  };

  let credits: Response, settings: Response | null;
  try {
    ({ credits, settings } = await fetchBoth(token));
    if (credits.status === 401 || credits.status === 403) {
      const refreshed = await grokRefreshAndPersist(file, auth, entryKey, entry);
      if (refreshed.error) return { status: "error", error: refreshed.error, errorI18n: refreshed.errorI18n, metrics: [] };
      token = refreshed.token as string;
      ({ credits, settings } = await fetchBoth(token));
    }
  } catch {
    return { status: "error", error: "Could not reach cli-chat-proxy.grok.com.", errorI18n: i18n("usage.error.unreachable", "cli-chat-proxy.grok.com"), metrics: [] };
  }
  if (credits.status === 401 || credits.status === 403) {
    return { status: "error", error: "Grok session expired. Run `grok login` again.", errorI18n: i18n("usage.error.grok_expired"), metrics: [] };
  }
  if (!credits.ok) return { status: "error", error: `Billing request failed (HTTP ${credits.status}).`, errorI18n: i18n("usage.error.billing_http", credits.status), metrics: [] };

  let body: { config?: { creditUsagePercent?: unknown; currentPeriod?: { type?: string; start?: string; end?: string }; onDemandCap?: { val?: unknown } } };
  try { body = await credits.json() as typeof body; } catch {
    return { status: "error", error: "Invalid response from billing endpoint.", errorI18n: i18n("usage.error.invalid_billing_response"), metrics: [] };
  }

  const config = body?.config;
  const period = config?.currentPeriod;
  if (!config || !period?.type) return { status: "error", error: "Grok billing response changed.", errorI18n: i18n("usage.error.grok_response_changed"), metrics: [] };

  const metrics: UsageMetric[] = [];
  if (period.type === GROK_WEEKLY_PERIOD) {
    // proto-JSON drops zero-valued fields: an absent creditUsagePercent means 0%.
    const pct = typeof config.creditUsagePercent === "number" ? config.creditUsagePercent : 0;
    const start = new Date(period.start ?? "").getTime();
    const end = new Date(period.end ?? "").getTime();
    metrics.push({
      label: "Weekly limit",
      labelI18n: i18n("usage.metric.weekly_limit"),
      type: "percent",
      used: Math.min(100, Math.max(0, pct)),
      resetsAt: Number.isNaN(end) ? null : new Date(end).toISOString(),
      windowMs: Number.isNaN(end - start) ? null : end - start,
    });
  }
  const cap = typeof config.onDemandCap?.val === "number" ? config.onDemandCap.val : 0;
  metrics.push({
    label: "Pay as you go", labelI18n: i18n("usage.metric.pay_as_you_go"), type: "text",
    value: cap > 0 ? `${cap} cap` : "Disabled",
    valueI18n: cap > 0 ? i18n("usage.value.cap", cap) : i18n("usage.value.disabled"),
  });

  let plan: string | null = null;
  if (settings?.ok) {
    try {
      const s = await settings.json() as { subscription_tier_display?: string };
      if (typeof s.subscription_tier_display === "string" && s.subscription_tier_display.trim()) {
        plan = s.subscription_tier_display.trim();
      }
    } catch { /* plan is optional */ }
  }

  return { status: "ok", plan, metrics };
}

// ── Kiro (Amazon Q Developer) ────────────────────────────────────────────────
// Read-only GetUsageLimits, bound to the CLI's selected identity/profile.
// Sign-in flow is not a subscription tier. The CLI owns token refresh; this
// collector never starts a chat or refreshes a login. See docs/evidence/kiro-quota-m3863/.

const KIRO_TARGET = "AmazonCodeWhispererService.GetUsageLimits";

type KiroToken = KiroStoredToken;

/** Authentication describes sign-in only. Entitlements come from GetUsageLimits. */
export type KiroAuthKind = "identity-center" | "social";
export function kiroAuthKind(token: KiroToken): KiroAuthKind {
  return typeof token.start_url === "string" && token.start_url.trim() ? "identity-center" : "social";
}

function kiroTitleCase(s: string): string {
  return s.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
}
function kiroEpochIso(sec: unknown): string | null {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 1_000_000_000 || sec > 4_102_444_800) return null;
  const date = new Date(sec * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
const KIRO_USAGE_ENDPOINTS: Readonly<Record<string, string>> = {
  "us-east-1": "https://codewhisperer.us-east-1.amazonaws.com/",
  "eu-central-1": "https://q.eu-central-1.amazonaws.com/",
};

function kiroDefaultHome(): string {
  return process.env.KIRO_CLI_HOME ?? join(homedir(), ".local", "share", "kiro-cli");
}

/** Read-only quota lookup for the CLI-selected identity. No refresh or chat fallback. */
export async function fetchKiroUsage(storeHome?: string): Promise<Omit<ProviderUsage, "id" | "name">> {
  const home = storeHome ?? kiroDefaultHome();
  const identity = readKiroUsageIdentity(home);
  if (identity.kind === "no-store" && !storeHome) {
    return { status: "no-credentials", hint: "Log in with the Kiro CLI (`kiro-cli`).", hintI18n: i18n("usage.hint.login_kiro"), metrics: [] };
  }
  if (identity.kind === "missing" || identity.kind === "no-store") {
    return { status: "ok", plan: "Kiro", hint: "Signed out — run `kiro-cli` to log in.", hintI18n: i18n("usage.hint.kiro_signed_out"), metrics: [] };
  }
  const unknown = (reason: "account" | "profile" | "region" | "quota" | "bonus"): Omit<ProviderUsage, "id" | "name"> => ({
    status: "ok", plan: "Kiro", metrics: [],
    hint: `Not measurable — ${reason} information is unavailable or ambiguous.`,
    hintI18n: i18n(`usage.hint.kiro_${reason}_unknown`),
  });
  if (identity.kind === "unknown") return unknown(identity.reason);
  const {token, profileArn} = identity;
  const expiresAt = token.expires_at ? new Date(token.expires_at).getTime() : null;
  if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) {
    return { status: "ok", plan: "Kiro", hint: "Token refreshing — try again in a moment.", hintI18n: i18n("usage.hint.token_refreshing"), metrics: [] };
  }
  // Profile ARN is the runtime region, not the OIDC authentication region.
  let region = "us-east-1";
  if (profileArn !== undefined) {
    if (typeof profileArn !== "string") return unknown("profile");
    const parsed = /^arn:aws:codewhisperer:([a-z0-9-]+):[0-9]{12}:profile\/[A-Za-z0-9._-]+$/.exec(profileArn);
    if (!parsed) return unknown("profile");
    region = parsed[1];
  } else if (kiroAuthKind(token) === "identity-center") return unknown("profile");
  const endpoint = KIRO_USAGE_ENDPOINTS[region];
  if (!endpoint) return unknown("region");
  let res: Response;
  try {
    res = await usageFetch("kiro", endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-amz-json-1.0", "X-Amz-Target": KIRO_TARGET, Authorization: `Bearer ${token.access_token}` },
      body: JSON.stringify(profileArn ? { profileArn } : {}),
      signal: AbortSignal.timeout(LONGEST_SINGLE_FETCH_MS),
    });
  } catch {
    return { status: "error", error: `Could not reach ${new URL(endpoint).hostname}.`, errorI18n: i18n("usage.error.unreachable", new URL(endpoint).hostname), metrics: [] };
  }
  if (res.status === 401) {
    return { status: "ok", plan: "Kiro", hint: "Not measurable — login was rejected (HTTP 401). Run `kiro-cli` to sign in again.", hintI18n: i18n("usage.hint.kiro_unauthorized"), metrics: [] };
  }
  if (res.status === 403) {
    return { status: "ok", plan: "Kiro", hint: `Not measurable — usage access was rejected (HTTP ${res.status}).`, hintI18n: i18n("usage.hint.kiro_rejected", res.status), metrics: [] };
  }
  if (!res.ok) return { status: "error", error: `Usage request failed (HTTP ${res.status}).`, errorI18n: i18n("usage.error.http", res.status), metrics: [] };
  interface Pool {
    status?: string; currentUsage?: number; currentUsageWithPrecision?: number;
    usageLimit?: number; usageLimitWithPrecision?: number; expiresAt?: number;
    freeTrialStatus?: string; freeTrialExpiry?: number;
  }
  interface Breakdown extends Pool {
    displayName?: string; displayNamePlural?: string; resourceType?: string;
    currentOverages?: number; currentOveragesWithPrecision?: number;
    overageCap?: number; overageCapWithPrecision?: number;
    overageCharges?: number; nextDateReset?: number;
    bonuses?: Pool[]; freeTrialInfo?: Pool;
  }
  let body: { nextDateReset?: number; subscriptionInfo?: {subscriptionTitle?: string}; usageBreakdownList?: Breakdown[]; overageConfiguration?: {overageStatus?: string} };
  try {
    const value: unknown = await res.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    body = value as typeof body;
  } catch {
    return { status: "error", error: "Invalid response from GetUsageLimits.", errorI18n: i18n("usage.error.invalid_kiro_response"), metrics: [] };
  }
  const title = body.subscriptionInfo?.subscriptionTitle;
  const plan = typeof title === "string" && title.trim() ? kiroTitleCase(title.trim()) : "Kiro";
  const metrics: UsageMetric[] = [];
  const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
  let ambiguousBonus = false;
  for (const ub of Array.isArray(body.usageBreakdownList) ? body.usageBreakdownList : []) {
    if (!ub || typeof ub !== "object") continue;
    const displayName = typeof ub.displayNamePlural === "string" ? ub.displayNamePlural : typeof ub.displayName === "string" ? ub.displayName : ub.resourceType === "CREDIT" ? "Credits" : "Usage";
    const unit = displayName.toLowerCase();
    const reset = kiroEpochIso(ub.nextDateReset ?? body.nextDateReset);
    const addPool = (label: string, key: UsageI18nKey, used: unknown, limit: unknown, expiry?: string | null) => {
      if (!finite(used) || !finite(limit) || limit <= 0 || used > limit) return;
      metrics.push({ label, labelI18n: key === "usage.metric.named_monthly" ? i18n(key, displayName) : i18n(key), type: "percent", used: Math.min(100, used / limit * 100),
        resetsAt: expiry === undefined ? reset : expiry, ...(expiry === undefined ? {quotaPeriod: "monthly" as const} : {resetKind: "expiry" as const}),
        note: `${+used.toFixed(1)} / ${+limit.toFixed(1)} ${unit}`, noteI18n: i18n("usage.note.used_limit_unit", +used.toFixed(1), +limit.toFixed(1), unit) });
    };
    const used = ub.currentUsageWithPrecision ?? ub.currentUsage;
    const limit = ub.usageLimitWithPrecision ?? ub.usageLimit;
    const overage = ub.currentOveragesWithPrecision ?? ub.currentOverages ?? 0;
    const bonuses = Array.isArray(ub.bonuses) ? ub.bonuses.filter(bonus => bonus?.status === "ACTIVE") : [];
    // Active bonus spend is not separated from plan consumption. Historical
    // expired codes alone must not suppress the current monthly gauge forever.
    if (bonuses.length) ambiguousBonus = true;
    else if (finite(used) && finite(overage) && overage <= used) {
      addPool(`${displayName} (monthly)`, "usage.metric.named_monthly", used - overage, limit);
    }
    for (const bonus of bonuses) {
      if (bonus?.status === "ACTIVE") addPool("Bonus credits", "usage.metric.bonus_credits", bonus.currentUsageWithPrecision ?? bonus.currentUsage, bonus.usageLimitWithPrecision ?? bonus.usageLimit, kiroEpochIso(bonus.expiresAt));
    }
    const trial = ub.freeTrialInfo;
    if (trial?.freeTrialStatus === "ACTIVE") addPool("Trial credits", "usage.metric.kiro_trial", trial.currentUsageWithPrecision ?? trial.currentUsage, trial.usageLimitWithPrecision ?? trial.usageLimit, kiroEpochIso(trial.freeTrialExpiry));
    addPool("Overage credits", "usage.metric.kiro_overage", overage, ub.overageCapWithPrecision ?? ub.overageCap);
    if (finite(overage) && overage > 0 && finite(ub.overageCharges)) metrics.push({ label: "Overage charges", labelI18n: i18n("usage.metric.overage_charges"), type: "dollars", used: ub.overageCharges });
  }
  if (metrics.length === 0) return {...unknown("quota"), plan};
  const overageStatus = body.overageConfiguration?.overageStatus;
  if (typeof overageStatus === "string") metrics.push({ label: "Pay-per-use", labelI18n: i18n("usage.metric.pay_per_use"), type: "text", value: kiroTitleCase(overageStatus.replace(/_/g, " ")) });
  return ambiguousBonus ? {...unknown("bonus"), plan, metrics} : {status: "ok", plan, metrics};
}

// ── Registry ─────────────────────────────────────────────────────────────────

type UsageFetchScope = ClaudeUsageScope & { onLoginBound?: (current: () => boolean) => void };
type UsageProvider = { showWhileWaiting?: boolean; id: string; name: string; profile?: string; noAgents?: true; defaultLogin?: true; fetch: (storeHome?: string, scope?: UsageFetchScope) => Promise<Omit<ProviderUsage, "id" | "name">> };

type UsageFleetConfig = Parameters<typeof listConfiguredProfiles>[0];

/** How each provider's usage is read (behaviour, keyed by the provider id the registry gives each CLI: cli-registry.ts `host.usage.providerId`). */
const USAGE_FETCHERS: Readonly<Record<string, UsageProvider["fetch"]>> = {
  claude: fetchClaudeUsage, codex: fetchCodexUsage, muse: fetchMuseUsage, grok: fetchGrokUsage, kiro: fetchKiroUsage, antigravity: fetchAntigravityUsage,
};
/** The usage panel's providers, in its order: the registry's CLIs with a usage row, each with the function that reads it. */
const DEFAULT_PROVIDERS: UsageProvider[] = hostIdsByRank("usage").map(cli => {
  const { providerId, name } = hostFacts(cli, "usage")!, fetch = USAGE_FETCHERS[providerId];
  if (!fetch) throw new Error(`usage: ${cli} has a usage row in the registry (${providerId}) but nothing reads it`);
  return { id: providerId, name, fetch };
});
/** The ids of the providers the panel reads by default, in its order (tests check each has a reader, and the registry says the same). */
export function defaultUsageProviderIds(): string[] { return DEFAULT_PROVIDERS.map(provider => provider.id); }

const MUSE_SESSION_MS = 5 * 60 * 60 * 1000;

/** Read the daemon-written, token-free Muse relay snapshot for active Muse instances. */
export async function fetchMuseUsage(): Promise<Omit<ProviderUsage, "id" | "name">> {
  let config: ReturnType<typeof loadFleetConfig> | null = null;
  try { config = loadFleetConfig(join(getAgendHome(), "fleet.yaml")); } catch { /* unavailable config is an honest empty row */ }
  const instanceRoot = join(getAgendHome(), "instances");
  const configuredMuseNames = Object.entries(config?.instances ?? {})
    .filter(([, instance]) => ((instance as { backend?: string }).backend ?? config?.defaults?.backend) === "muse")
    .map(([name]) => name);
  // Classic channels may own an instance that is not present in fleet.yaml.
  // Reading only daemon-written, token-free state files is not credential
  // discovery and keeps the usage row useful for those instances too.
  let stateNames = configuredMuseNames;
  try {
    const names = readdirSync(instanceRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);
    stateNames = [...new Set([...configuredMuseNames, ...names])];
  } catch { /* no instances directory yet */ }
  const snapshots = stateNames
    .map(name => readMuseUsageSnapshot(join(instanceRoot, name)))
    .filter((snapshot): snapshot is NonNullable<typeof snapshot> => snapshot !== null)
    .sort((a, b) => b.observedAt - a.observedAt);
  const snapshot = snapshots[0];
  if (!snapshot) {
    return { status: "ok", plan: "Subscription", hint: "Muse usage unavailable — no response frame observed.", metrics: [] };
  }
  const metric = (label: string, window: { usedPercent: number; resetsAt: number; windowMs?: number; observedAt?: number } | undefined, windowMs: number): UsageMetric | null => {
    if (!window) return null;
    return {
      label,
      type: "percent",
      used: window.usedPercent,
      observedAt: typeof window.observedAt === "number" && Number.isFinite(window.observedAt)
        ? new Date(window.observedAt).toISOString() : null,
      resetsAt: new Date(window.resetsAt * 1000).toISOString(),
      windowMs: window.windowMs ?? windowMs,
    };
  };
  const metrics = [
    metric("Session", snapshot.session, MUSE_SESSION_MS),
    metric("Weekly", snapshot.weekly, WEEK_MS),
  ].filter((m): m is UsageMetric => m !== null);
  // An idle snapshot past the freshness threshold keeps its last-known windows
  // (#904) but must say so: the "cached Nm ago" prefix is the same marker
  // `formatDiscordUsageActivity` already renders as "Muse: stale" for claude.
  const ageMs = Date.now() - snapshot.observedAt;
  const stale = ageMs > MUSE_USAGE_STALE_MS;
  const ageMin = Math.max(1, Math.round(ageMs / 60_000));
  return {
    status: "ok",
    plan: snapshot.plan || "Subscription",
    observedAt: new Date(snapshot.observedAt).toISOString(),
    hint: metrics.length
      ? (stale ? `cached ${ageMin}m ago — idle, no new response frame` : undefined)
      : "Muse usage unavailable — no response frame observed.",
    metrics,
  };
}

/**
 * One row per subscription, not one row per backend.
 *
 * A fleet running two kiro/codex logins has two quotas, and a single row could
 * only ever show one of them — or worse, add them together and show a number
 * that is true of neither. Each effective credential profile reads its own
 * store and gets its own row; a mixed fleet also keeps one row for effective
 * legacy shared bindings. Instance-private homes are never scanned: their
 * auth files point at these same logical sources.
 */
export function providersForConfig(
  config: UsageFleetConfig,
  base: UsageProvider[] = DEFAULT_PROVIDERS,
  inventory: { includeIdleDefaults?: boolean } = {},
): UsageProvider[] {
  return base.flatMap(provider => {
    const backendName = usageBackendForProviderId(provider.id);
    if (!backendName || !credentialHomeSpec(backendName)) return [provider];
    if (provider.id === "claude") return claudeHostRows(config, provider, backendName);
    if (hostFacts(backendName, "usage")?.hostRows) return hostLoginRows(config, provider, backendName);
    const hostProfiles = profilesOnHost(backendName).filter(profile =>
      credentialProfileLogin(getAgendHome(), backendName, profile).state === "logged-in");
    const profiles = [...new Set([...effectiveCredentialProfiles(config, backendName), ...hostProfiles])].sort();
    if (profiles.length === 0) return [provider];

    // A fleet can mix profiled and legacy instances.  The old expansion
    // returned only profile rows whenever *any* profile existed, which hid the
    // shared subscription from a running legacy instance.  Include the shared
    // source only when an effective binding actually uses it. Named host
    // logins remain visible even after their last instance moves away.
    const rows: UsageProvider[] = [];
    // Keep the shared Codex row available so active-provider filtering can
    // retain a shared binding the config cannot see (a classic channel added
    // since this config was read); unlike filesystem scanning this row is
    // harmless when no shared instance is live.
    const shared = hasEffectiveSharedBinding(config, backendName);
    const idleKiro = inventory.includeIdleDefaults && provider.id === "kiro" && !shared
      && kiroStoreHasLogin(kiroDefaultHome());
    if (provider.id === "codex" || idleKiro || shared) {
      rows.push({
        id: provider.id,
        name: provider.id === "codex" || idleKiro ? `${provider.name} (default)` : provider.name,
        ...(provider.id === "codex" || idleKiro ? { defaultLogin: true as const } : {}),
        // Claude's shared row keeps its statusline fallback to the shared instances (#1699); others ignore the scope.
        fetch: (_home, scope) => provider.fetch(undefined, { ...scope, besideProfiles: true }),
      });
    }
    rows.push(...profiles.map(profile => ({
      id: `${provider.id}:${profile}`,
      name: `${provider.name} (${profile})`,
      profile,
      ...profileActivity(config, backendName, profile),
      fetch: (_home?: string, scope?: UsageFetchScope) => provider.fetch(credentialProfileStoreHome(getAgendHome(), backendName, profile), { ...scope, profile }),
    })));
    return rows;
  });
}

/**
 * #2236: one row per Claude login ON THE HOST, used by an instance or not — the default (shared) login and every
 * credential profile there. A subscription at its limit is exactly the one a person stops using; it must not vanish
 * because nothing runs on it (a user's first account, full, had no row once every instance moved to new profiles).
 * The shared row is "Claude (default)" beside profiles (shown whenever that login exists); a profile no instance uses
 * shows only when signed in. isHostLoginUsageProvider keeps these rows through the snapshot's running-instances filter.
 */
function fleetHasChat(config: UsageFleetConfig | null | undefined): boolean {
  const channels = (config as { channels?: unknown } | null | undefined)?.channels;
  return Array.isArray(channels) && channels.length > 0;
}

function claudeHostRows(config: UsageFleetConfig, provider: UsageProvider, backendName: string): UsageProvider[] {
  const inUse = effectiveCredentialProfiles(config, backendName);
  const profiles = [...new Set([...inUse, ...profilesOnHost(backendName)])].sort();
  if (profiles.length === 0) return [provider];
  const homes = profiles.map(profile => credentialProfileStoreHome(getAgendHome(), backendName, profile));
  const hasChat = fleetHasChat(config);
  return [
    { id: provider.id, name: `${provider.name} (default)`, defaultLogin: true, fetch: () => provider.fetch(undefined, { besideProfiles: true }) },
    ...profiles.map((profile, i) => ({
      id: `${provider.id}:${profile}`,
      name: `${provider.name} (${profile})`,
      profile,
      // Bound Claude profiles have a row even before sign-in. A directory alone does not.
      showWhileWaiting: inUse.includes(profile),
      ...profileActivity(config, backendName, profile),
      fetch: (_home?: string, scope?: UsageFetchScope) => provider.fetch(homes[i], {
        profile, hasChat, ...(!inUse.includes(profile) ? { hostOnly: true } : {}),
        ...(scope?.statusChecked ? { statusChecked: true } : {}),
        ...(scope?.onLoginBound ? { onLoginBound: scope.onLoginBound } : {}),   // M-4802
      }),
    })),
  ];
}

/**
 * AGEND-119: one row per login on the host for a CLI whose spec says `host.usage.hostRows` (Antigravity): the default sign-in, and every named account in its folder, used by an agent or not, so
 * Settings → AI accounts & keys has the numbers of an account nothing runs on yet. Each reads its own token file; a folder with none says "log in" and shows no numbers. The usage filter also retains these named login rows; absent credentials are still hidden by fetchAllUsage.
 */
function hostLoginRows(config: UsageFleetConfig, provider: UsageProvider, backendName: string): UsageProvider[] {
  const profiles = [...new Set([...effectiveCredentialProfiles(config, backendName), ...profilesOnHost(backendName)])].sort();
  if (profiles.length === 0) return [provider];
  return [
    { id: provider.id, name: `${provider.name} (default)`, defaultLogin: true, fetch: () => provider.fetch(undefined) },
    ...profiles.map(profile => ({
      id: `${provider.id}:${profile}`, name: `${provider.name} (${profile})`, profile,
      ...profileActivity(config, backendName, profile),
      fetch: () => provider.fetch(credentialProfileStoreHome(getAgendHome(), backendName, profile), { profile }),
    })),
  ];
}

/** Rebuild only public inventory labels for invalidated panel slots. Never
 * copy even a hint or plan from the retired login, or revive a removed login. */
export function unavailableUsageCards(ids: Set<string>): Map<string, ProviderUsage> {
  const cards = new Map<string, ProviderUsage>();
  for (const p of providersForConfig(readFleetConfigForUsage(), PROVIDERS, { includeIdleDefaults: true })) {
    if (!ids.has(p.id)) continue;
    const backend = usageRowBackend(p.id);
    if (!backend) continue;
    const spec = credentialHomeSpec(backend);
    const present = p.profile
      ? credentialProfileLogin(getAgendHome(), backend, p.profile).state === "logged-in"
      : spec?.hasLogin?.(spec.sharedRoot());
    if (present) cards.set(p.id, { id: p.id, name: p.name, ...rowTags(p), status: "error", metrics: [] });
  }
  return cards;
}

/** What a row says about whose login it reads: its profile (#2014), or that it is the default login beside profiles. */
function rowTags(p: UsageProvider): Pick<ProviderUsage, "profile" | "defaultLogin" | "noAgents" | "backend"> {
  const backend = usageRowBackend(p.id);
  return { ...(p.profile ? { profile: p.profile } : {}), ...(p.noAgents ? { noAgents: true as const } : {}), ...(p.defaultLogin ? { defaultLogin: true as const } : {}),
    ...(backend ? { backend } : {}) };
}
/** M-4002: the CLI a usage row belongs to — the one whose usage spec names the row's provider id (before any `:<profile>`). */
export function usageRowBackend(id: string): string | null {
  const providerId = id.split(":")[0];
  return hostIds("usage").find(cli => hostFacts(cli, "usage")?.providerId === providerId) ?? null;
}

/** Named profile directories only; never scan instance-private homes or follow directory links. */
function profilesOnHost(backendName: string): string[] {
  try {
    return readdirSync(dirname(credentialProfileHome(getAgendHome(), backendName, "x")), { withFileTypes: true })
      .filter(e => e.isDirectory() && isCredentialProfileName(e.name) && !isSharedCredentialProfile(e.name))
      .map(e => e.name);
  } catch {
    return [];
  }
}

/** Host profile rows survive the dashboard/chat/tool active-instance filter. */
export function isHostLoginUsageProvider(id: string): boolean {
  if (id === "claude") return true;
  const colon = id.indexOf(":");
  const backend = colon > 0 ? usageBackendForProviderId(id.slice(0, colon)) : null;
  return !!backend && !!credentialHomeSpec(backend);
}

/** Additional defaults for an authenticated admin. Direct readers omit missing logins.
 * A relay without a frame is not evidence of a host account. */
export function isIdleUsageAccount(row: ProviderUsage): boolean {
  if (row.status === "no-credentials" || !Object.hasOwn(USAGE_FETCHERS, row.id) || row.id.includes(":")) return false;
  if (row.id === "muse") return !!row.observedAt && row.metrics.length > 0;
  if (row.id === "kiro") return row.hintI18n?.key !== "usage.hint.kiro_signed_out";
  return true;
}

/** Configured bindings, including Classic bindings merged by readFleetConfigForUsage. */
function profileActivity(config: UsageFleetConfig, backendName: string, profile: string): { noAgents?: true } {
  if (!config) return {}; // Unknown config is not proof of no agents.
  const used = Object.values(config.instances ?? {}).some(instance =>
    (instance.backend ?? defaultBackend(config.defaults)) === backendName
    && bindingProfile(instance, config.defaults, backendName) === profile);
  return used ? {} : { noAgents: true };
}

/**
 * Whether at least one effective fleet binding uses the legacy shared login.
 *
 * This deliberately follows effective backend/profile inheritance instead of
 * looking at directories on disk.  Instance-private Codex homes are config
 * homes whose auth file points at this same shared/profile source; scanning
 * them would duplicate one quota and make usage depend on stale instance
 * directories.  A missing/unknown config keeps the legacy shared row for
 * backwards compatibility.
 */
function hasEffectiveSharedBinding(config: UsageFleetConfig, backendName: string): boolean {
  if (!config) return true;
  const defaults = config.defaults;
  const instances = config.instances ?? {};
  let sawEffectiveBinding = false;
  for (const instance of Object.values(instances)) {
    const backend = instance.backend ?? defaultBackend(defaults);
    if (backend !== backendName) continue;
    sawEffectiveBinding = true;
    if (!bindingProfile(instance, defaults, backendName)) return true;
  }

  // A defaults-only fleet has one effective shared binding when the default
  // backend is this provider and no profile was configured.  With no known
  // binding at all, preserve the pre-profile shared-provider behaviour.
  if (!sawEffectiveBinding) {
    if (defaultBackend(defaults) === backendName && !instanceCredentialProfile(undefined, defaults, backendName)) return true;
    return Object.keys(instances).length === 0;
  }
  return false;
}

/**
 * The backend an instance without one runs: the fleet default, else Claude Code — as the fleet launches it
 * (fleet-manager's bindings). Claude Code is the backend instances most often leave unnamed, so without this a
 * Claude profile on such an instance had no row of its own (#1699).
 */
function defaultBackend(defaults: { backend?: string } | undefined): string {
  return defaults?.backend ?? "claude-code";
}

/** Profiles on effective bindings only (not dormant backend_options on another backend). */
function effectiveCredentialProfiles(config: UsageFleetConfig, backendName: string): string[] {
  if (!config) return [];
  const found = new Set<string>();
  const defaults = config.defaults;
  for (const instance of Object.values(config.instances ?? {})) {
    const backend = instance.backend ?? defaultBackend(defaults);
    if (backend !== backendName) continue;
    const profile = bindingProfile(instance, defaults, backendName);
    if (profile) found.add(profile);
  }
  if (Object.keys(config.instances ?? {}).length === 0 && defaultBackend(defaults) === backendName) {
    const profile = instanceCredentialProfile(undefined, defaults, backendName);
    if (profile) found.add(profile);
  }
  return [...found].sort();
}

/**
 * The fleet configuration, for working out which subscriptions exist.
 *
 * Usage runs in the fleet process and in the CLI, and it is never worth failing
 * a usage snapshot over an unreadable config — no config simply means no
 * profiles, which is the behaviour every fleet had before profiles existed.
 */
function readFleetConfigForUsage(): Parameters<typeof listConfiguredProfiles>[0] {
  try {
    return withClassicBindings(loadFleetConfig(join(getAgendHome(), "fleet.yaml")), readClassicBindings(getAgendHome()));
  } catch {
    return null;
  }
}

/**
 * ClassicBot channels are bindings too (#1220): a channel on a credential
 * profile needs that subscription's row, and one on the shared login keeps the
 * shared row. They join the config this module reads as extra instances, under
 * keys no fleet instance can have, carrying the login already resolved by the
 * one classic contract (classic-bindings.ts) — an explicit "" over an inherited
 * profile stays the shared login here as at launch. A channel whose setting is
 * invalid cannot start, so it binds no subscription at all.
 */
export function withClassicBindings<T extends Parameters<typeof listConfiguredProfiles>[0]>(config: T, classic: ClassicBinding[]): T {
  if (!config || classic.length === 0) return config;
  const instances: Record<string, UsageInstance> = { ...(config.instances ?? {}) };
  for (const channel of classic) {
    const backend = channel.backend ?? config.defaults?.backend ?? "claude-code";
    const profile = classicProfile(channel.backend_options, config.defaults?.backend_options, backend);
    if (profile.state === "invalid") continue;
    instances[`classic:${channel.key}`] = { backend, classicProfile: profileName(profile) };
  }
  return { ...config, instances };
}

type UsageInstance = { backend?: string; backend_options?: Record<string, Record<string, unknown>>; classicProfile?: string | null };

/** A binding's profile: a classic channel's is already resolved; a fleet instance inherits as always. */
function bindingProfile(
  instance: UsageInstance,
  defaults: { backend_options?: Record<string, Record<string, unknown>> } | undefined,
  backendName: string,
): string | null {
  return instance.classicProfile !== undefined ? instance.classicProfile : instanceCredentialProfile(instance, defaults, backendName);
}

/** The backend whose named accounts have a usage row of their own under this provider id (cli-registry.ts: `host.usage.profileRows`); null for any other. */
function usageBackendForProviderId(id: string): string | null {
  return hostIds("usage").find(cli => { const usage = hostFacts(cli, "usage")!; return usage.providerId === id && usage.profileRows; }) ?? null;
}

let PROVIDERS: UsageProvider[] = DEFAULT_PROVIDERS;

/** Test seam: a provider that hangs cannot be simulated with real vendors. */
export function setUsageProvidersForTests(providers: UsageProvider[] | null): void {
  PROVIDERS = providers ?? DEFAULT_PROVIDERS;
}

/**
 * Upper bound on one provider's whole chain.
 *
 * Every individual fetch already carries an AbortSignal timeout, but several
 * providers chain them and nothing bounded the total: grok can refresh, query,
 * re-refresh on a 401 and query again (up to ~50s), and antigravity refreshes
 * its token then tries each Cloud Code base in turn (up to ~45s). Since
 * fetchAllUsage waits for the slowest provider, and usage-api.ts shares a single
 * in-flight promise across /api/ai-usage, the /usage command and the get_usage
 * tool, one slow vendor stalled every surface at once — and a provider that
 * never settled left that in-flight promise uncleared, so the stall persisted
 * and retries simply joined the same dead promise.
 *
 * This deadline is what guarantees the snapshot always settles.
 *
 * It is set just above the longest *legitimate* single operation — a token
 * refresh carries a 15s AbortSignal timeout — so a refresh that is slow but
 * would have succeeded is not cut short and reported as unreachable. The hangs
 * this bounds are 45–50s and come from *chains* of such operations, and since
 * the deadline wraps a provider's whole chain, 16s still cuts those down
 * drastically. A tighter value (8s was tried) bounds the snapshot harder but
 * manufactures false "could not be reached" rows for slow-but-healthy refreshes.
 */
export const DEFAULT_PROVIDER_DEADLINE_MS = 16_000;

// LONGEST_SINGLE_FETCH_MS is defined near the top of this file (before the
// fetch calls that use it), so the deadline relationship is always visible.

let providerDeadlineMs: number = DEFAULT_PROVIDER_DEADLINE_MS;

/** Test seam: keeps the deadline regression fast. */
export function setUsageProviderDeadlineForTests(ms: number | null): void {
  providerDeadlineMs = ms ?? DEFAULT_PROVIDER_DEADLINE_MS;
}

const DEADLINE_EXCEEDED = Symbol("usage-provider-deadline");

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | typeof DEADLINE_EXCEEDED> {
  // Once the deadline wins the race, a late rejection from the abandoned chain
  // would otherwise surface as an unhandled rejection.
  work.catch(() => { /* reported through the race, or already too late to matter */ });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof DEADLINE_EXCEEDED>(resolve => {
    timer = setTimeout(() => resolve(DEADLINE_EXCEEDED), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch every provider in parallel. Providers without local credentials are
 * skipped (per the panel's contract: absent CLIs simply don't show). */
export async function fetchAllUsage(
  config?: Parameters<typeof listConfiguredProfiles>[0],
  accountId?: string,
  statusChecked = false,
  admit?: (id: string, tags: ReturnType<typeof rowTags> & { name: string }, showWhileWaiting: boolean) => boolean,
  inventory: { includeIdleDefaults?: boolean } = {},
): Promise<{ fetchedAt: string; providers: ProviderUsage[] }> {
  // Expanded per call: a profile added through Settings or General should show
  // up on the next snapshot, not on the next restart. Callers that already hold
  // the config pass it; the rest get it read here, behind the same five-minute
  // cache as the snapshot itself.
  const providers = providersForConfig(config === undefined ? readFleetConfigForUsage() : config, PROVIDERS, inventory)
    .filter(p => (accountId === undefined || p.id === accountId) && (!admit || admit(p.id, { name: p.name, ...rowTags(p) }, p.showWhileWaiting === true)));
  const readOne = async (p: UsageProvider): Promise<ProviderUsage> => {
    // The deadline can win before the provider returns. Keep the guard from
    // the actual request so a timeout cannot be attributed to a later login.
    const binding: Pick<ProviderUsage, typeof loginCurrent | typeof storeUnchanged> = {};
    const unchanged = bindUsageStore(p);
    if (unchanged) binding[storeUnchanged] = unchanged;
    if (p.id.split(":")[0] === "antigravity") Object.assign(binding, agyReadingBinding(p.id));
    const scope: UsageFetchScope = statusChecked ? { statusChecked: true } : {};
    // M-4802: Claude's named profiles bind their login file too.
    if (p.id.split(":")[0] === "codex" || p.id.split(":")[0] === "claude") {
      scope.onLoginBound = current => { binding[loginCurrent] = current; };
    }
    try {
      const outcome = await withDeadline(scope.onLoginBound || statusChecked ? p.fetch(undefined, scope) : p.fetch(), providerDeadlineMs);
      if (outcome === DEADLINE_EXCEEDED) {
        // Fail soft: this row says it could not be read, the rest still answer,
        // and the snapshot returns in bounded time.
        return {
          id: p.id, name: p.name, ...rowTags(p), ...binding, status: "error",
          error: `Could not reach ${p.name}.`,
          errorI18n: i18n("usage.error.unreachable", p.name),
          metrics: [],
        };
      }
      return { id: p.id, name: p.name, ...rowTags(p), ...binding, ...outcome };
    } catch (err) {
      return { id: p.id, name: p.name, ...rowTags(p), ...binding, status: "error", error: String((err as Error)?.message ?? err), metrics: [] };
    }
  };
  const results = await Promise.all(providers.map(async p => {
    const requestedAt = new Date().toISOString();
    const row = await readOne(p);
    return measured(row, requestedAt, new Date().toISOString());
  }));
  return {
    fetchedAt: new Date().toISOString(),
    // `no-credentials` now means exactly "this CLI is not set up on this
    // machine" — those are hidden. Anything a user could act on (signed out,
    // token rolled over, no quota for this account type) is reported as `ok`
    // with a hint by its provider, so it stays on screen. A provider that
    // vanishes silently is the failure this filter used to cause.
    providers: results.filter(r => r.status !== "no-credentials"),
  };
}
