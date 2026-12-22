import { defaultUsageTarget, isDefaultUsageTarget, storedDefaultUsageTarget } from "./default-usage-target.js";
/**
 * M-4298: a usage-only Claude sign-in beside a setup-token profile.
 *
 * A profile whose agents run on a setup-token cannot read `api/oauth/usage` (a setup-token's own `/usage` says "Other
 * limits and usage credits aren't shown for this sign-in"), so its per-model limits (Fable) stay out of sight. This is a
 * second, separate OAuth grant, in a config dir of its own, used to read usage and nothing else:
 *
 * - **Where:** `<AGEND_HOME>/credential-profiles/claude-code-usage/<profile>/` (0700). Never the runner's dir, never the
 *   credential vault. No agent's launch ever names it.
 * - **What runs in it:** `claude auth login` (the dashboard's sign-in window), `claude auth status --json` (the refresh)
 *   and `claude auth logout` (Disconnect), plus the usage GET. Only an explicit Renew now or warned account refresh can also run one fixed
 *   Haiku request if status did not renew it. The keeper and usage reader never supply that callback.
 * - **Refresh never beside a runner:** only in this dir; it rotates this grant's own tokens. A setup-token
 *   has no refresh, so the two never meet.
 * - **Same seat:** a setup-token carries no account ids. Compare fresh weekly reset times once both readings show usage.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isCredentialProfileName } from "../backend/credential-profile.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** The usage reader refreshes when the access token is this close to its end (the CLI's own window). */
export const USAGE_SIGNIN_REFRESH_WINDOW_MS = 5 * MIN;
/** Check twice inside the CLI's renewal window. A failed attempt can retry on a later pass. */
export const USAGE_SIGNIN_CHECK_MS = 2 * MIN;
/** "Sign in again" shows this long before the sign-in's stored end (the CLI's own "expires in N days" window). */
export const USAGE_SIGNIN_ENDS_SOON_MS = 3 * DAY;
/** The agents' statusline reading counts as fresh this long (statusline-usage.ts STATUSLINE_MAX_AGE_MS). */
export const USAGE_SIGNIN_STATUSLINE_FRESH_MS = 60 * MIN;
export const CLAUDE_USAGE_PROFILE_FOLDER = "claude-code-usage";
const SETTINGS_FILE = "claude-usage-signin.json";

/** The status and logout commands. Manual renewal reuses the fixed keep-alive fallback. */
export const USAGE_SIGNIN_ARGS = Object.freeze({
  status: Object.freeze(["auth", "status", "--json"]),
  logout: Object.freeze(["auth", "logout"]),
});

/** The folder that holds every usage sign-in. */
export function claudeUsageSigninRoot(agendHome: string): string {
  return join(resolve(agendHome), "credential-profiles", CLAUDE_USAGE_PROFILE_FOLDER);
}

/** A profile's usage sign-in dir, or null for a name that is not a credential profile's. */
export function claudeUsageSigninDir(agendHome: string, profile: string): string | null {
  if (isDefaultUsageTarget(profile)) {
    if (defaultUsageTarget(agendHome) !== profile) return null;
    const root = claudeUsageSigninRoot(agendHome);
    const dir = join(root, profile);
    try {
      for (const p of [dirname(root), root, dir]) {
        const st = lstatSync(p, { throwIfNoEntry: false });
        if (st && (!st.isDirectory() || (p === dir && process.platform !== "win32" && (st.mode & 0o077)))) return null;
      }
      const grant = lstatSync(join(dir, ".credentials.json"), { throwIfNoEntry: false });
      if (grant && (!grant.isFile() || grant.nlink !== 1)) return null;
    } catch { return null; }
  } else if (!isCredentialProfileName(profile)) return null;
  return join(claudeUsageSigninRoot(agendHome), profile);
}

/** The dir, made (0700) if it is missing. Refused (null) when anything on its path is a link or not a folder. */
export function ensureClaudeUsageSigninDir(agendHome: string, profile: string): string | null {
  const dir = claudeUsageSigninDir(agendHome, profile);
  if (!dir) return null;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const p of [dir, dirname(dir)]) { const s = lstatSync(p); if (s.isSymbolicLink() || !s.isDirectory()) return null; }
  return dir;
}

/** The environment a run in the dir gets on top of the runner's own: the dir, and nothing else. */
export function claudeUsageSigninEnv(dir: string): { CLAUDE_CONFIG_DIR: string } {
  return { CLAUDE_CONFIG_DIR: dir };
}

/** Profiles that have a usage sign-in dir (one level, no recursion). */
export function claudeUsageSigninProfiles(agendHome: string): string[] {
  let names: string[];
  try { names = readdirSync(claudeUsageSigninRoot(agendHome)); } catch { return []; }
  const current = defaultUsageTarget(agendHome);
  return names.filter(name => isCredentialProfileName(name) || name === current).sort();
}

// ── The stored login, as dates ─────────────────────────────────────────────────────────────────────────────────

export interface UsageSigninLogin {
  state: "missing" | "ok" | "ended";
  expiresAt?: number;
  /** The stored end of the sign-in (`refreshTokenExpiresAt`): the server may hold it there. */
  endsAt?: number;
  plan?: string;
}

/** The dir's `.credentials.json`, as dates — never its tokens. "ended": the CLI blanked it after a refused refresh. */
export function readUsageSigninLogin(dir: string): UsageSigninLogin {
  let o: Record<string, unknown> | null = null;
  try { o = (JSON.parse(readFileSync(join(dir, ".credentials.json"), "utf8")) as { claudeAiOauth?: Record<string, unknown> })?.claudeAiOauth ?? null; }
  catch { return { state: "missing" }; }
  if (!o || typeof o !== "object") return { state: "missing" };
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const expiresAt = num(o.expiresAt), endsAt = num(o.refreshTokenExpiresAt);
  const plan = typeof o.subscriptionType === "string" && /^[a-z0-9_-]{1,32}$/i.test(o.subscriptionType) ? o.subscriptionType.toLowerCase() : undefined;
  const blank = expiresAt === 0 || typeof o.accessToken !== "string" || !o.accessToken || typeof o.refreshToken !== "string" || !o.refreshToken;
  return { state: blank ? "ended" : "ok", ...(expiresAt !== undefined ? { expiresAt } : {}), ...(endsAt !== undefined ? { endsAt } : {}), ...(plan ? { plan } : {}) };
}

// ── Settings: Keep sign-in alive (on unless turned off) and the last renewal ───────────────────────────────────

export type UsageSigninOutcome = "refreshed" | "not_needed" | "needs_sign_in" | "transient";
interface Stored { keepAlive?: boolean; lastAt?: number; lastOutcome?: UsageSigninOutcome; retryMs?: number; retryExpiry?: number }
const OUTCOMES: ReadonlySet<string> = new Set(["refreshed", "not_needed", "needs_sign_in", "transient"]);

function readSettings(dataDir: string): Map<string, Stored> {
  const out = new Map<string, Stored>();
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(join(dataDir, SETTINGS_FILE), "utf8")); } catch { return out; }
  const profiles = (raw as { profiles?: unknown })?.profiles;
  if (!profiles || typeof profiles !== "object" || Array.isArray(profiles)) return out;
  for (const [name, v] of Object.entries(profiles as Record<string, unknown>)) {
    if ((!isCredentialProfileName(name) && !isDefaultUsageTarget(name)) || !v || typeof v !== "object") continue;
    const s = v as Record<string, unknown>;
    out.set(name, {
      ...(typeof s.keepAlive === "boolean" ? { keepAlive: s.keepAlive } : {}),
      ...(typeof s.lastAt === "number" && Number.isFinite(s.lastAt) ? { lastAt: s.lastAt } : {}),
      ...(typeof s.retryMs === "number" && s.retryMs >= USAGE_SIGNIN_CHECK_MS && s.retryMs <= HOUR
        && typeof s.retryExpiry === "number" && Number.isFinite(s.retryExpiry) ? { retryMs: s.retryMs, retryExpiry: s.retryExpiry } : {}),
      ...(typeof s.lastOutcome === "string" && OUTCOMES.has(s.lastOutcome) ? { lastOutcome: s.lastOutcome as UsageSigninOutcome } : {}),
    });
  }
  return out;
}
function writeSettings(dataDir: string, all: Map<string, Stored>): void {
  const profiles: Record<string, Stored> = Object.create(null);
  for (const [name, s] of all) profiles[name] = s;
  const path = join(dataDir, SETTINGS_FILE), tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ v: 1, profiles }, null, 1) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}
function updateSettings(dataDir: string, profile: string, change: (s: Stored) => Stored | null): void {
  const all = readSettings(dataDir), next = change(all.get(profile) ?? {});
  if (next) all.set(profile, next); else all.delete(profile);
  writeSettings(dataDir, all);
}

/** A new grant starts with no retry history. Preserve the person's keeper choice. */
export function resetUsageSigninRetry(dataDir: string, profile: string): void {
  try { updateSettings(dataDir, profile, s => s.keepAlive === undefined ? null : { keepAlive: s.keepAlive }); }
  catch { /* A settings failure must not undo a completed sign-in. */ }
}

/** Keep sign-in alive for this usage sign-in: on unless the person turned it off. */
export function usageSigninKeepAlive(dataDir: string, profile: string): boolean {
  return readSettings(dataDir).get(profile)?.keepAlive !== false;
}
export function setUsageSigninKeepAlive(dataDir: string, profile: string, enabled: boolean): void {
  updateSettings(dataDir, profile, s => ({ ...s, keepAlive: enabled }));
}

// ── Same seat ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface WeeklyReading { usedPercent: number; resetsAtMs: number | null; observedAtMs: number }
export type SeatVerdict = "same" | "different" | "unknown";

/** M-4575: statusline percentages lag the API. Compare weekly resets, allowing for rollover. */
export function judgeSeat(api: WeeklyReading | null, agents: WeeklyReading | null, now: number): SeatVerdict {
  if (!api || !agents || api.resetsAtMs === null || agents.resetsAtMs === null) return "unknown";
  const week = 7 * DAY, tolerance = 3 * MIN;
  for (const reading of [api, agents]) {
    const age = now - reading.observedAtMs;
    if (!Number.isFinite(age) || age < 0 || age > USAGE_SIGNIN_STATUSLINE_FRESH_MS || !(reading.usedPercent > 0)) return "unknown";
  }
  const a = api.resetsAtMs, b = agents.resetsAtMs;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= now || b <= now) return "unknown";
  const gap = Math.abs(a - b);
  if (gap < MIN) return "same";
  if (gap <= tolerance || Math.abs(gap - week) <= tolerance) return "unknown";
  // One source may have advanced to its next cycle while the other still reports the old reset.
  if (api.observedAtMs - (a - week) < HOUR || agents.observedAtMs - (b - week) < HOUR) return "unknown";
  return "different";
}

/** The last verdict per profile, as the usage reader found it (memory only: a restart judges again). */
const seats = new Map<string, SeatVerdict>();
export function rememberSeat(profile: string, verdict: SeatVerdict): void { seats.set(profile, verdict); }
export function lastSeat(profile: string): SeatVerdict { return seats.get(profile) ?? "unknown"; }

// ── Refresh: `claude auth status` in the usage dir, one at a time per profile ──────────────────────────────────

/** Runs `claude auth status --json` with `CLAUDE_CONFIG_DIR` = the dir (keep-alive's runner; code null: it did not finish). */
export type UsageSigninStatusRunner = (dir: string) => Promise<{ code: number | null; loggedIn?: boolean | null }>;
const running = new Map<string, Promise<UsageSigninOutcome>>();

/** Synchronous under Fleet's usage reservation. Never follow a link into another account.
 * A status child can still write its grant, so the next keeper sweep handles a busy folder. */
export function pruneDefaultUsageSignins(dataDir: string, current: () => string | null,
  busy: Set<string>, signingIn: (key: string) => boolean): void {
  const root = claudeUsageSigninRoot(dataDir);
  const uid = process.getuid?.();
  for (const path of [dirname(root), root]) {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st || !st.isDirectory() || (uid !== undefined && st.uid !== uid)) return;
  }
  const targets = readdirSync(root).filter(isDefaultUsageTarget);
  if (!targets.length) return;
  // Read the actual stored revision, even if unusable. A vault error aborts the sweep.
  const keep = current();
  let failed = false;
  for (const key of targets) {
    const dir = join(root, key);
    if (key === keep || busy.has(key) || signingIn(key) || running.has(dir)) continue;
    busy.add(key);
    try {
      const st = lstatSync(dir, { throwIfNoEntry: false });
      if (!st || (uid !== undefined && st.uid !== uid)) continue;
      if (st.isDirectory()) rmSync(dir, { recursive: true, force: true });
      else unlinkSync(dir); // Includes dangling links. Never recurse through a link.
      seats.delete(key);
      if (readSettings(dataDir).has(key)) updateSettings(dataDir, key, () => null);
    } catch {
      failed = true; // One locked entry must not prevent cleanup of later revisions.
    } finally { busy.delete(key); }
  }
  if (failed) throw new Error("usage cleanup incomplete");
}

/** No linked directories or credentials may redirect renewal to a runner's login. */
function usageFileIdentity(dir: string): string | null {
  try {
    const parents = [dirname(dirname(dir)), dirname(dir), dir].map(path => lstatSync(path));
    const file = lstatSync(join(dir, ".credentials.json"));
    if (parents.some(s => !s.isDirectory()) || !file.isFile() || file.nlink !== 1) return null;
    return [...parents, file].map(s => [s.dev, s.ino].join(":")).join("/");
  } catch { return null; }
}

/** The panel may offer a quota-using press only for this profile's dual login.
 * An unknown seat (no recent agent reading) is not evidence of a mismatch. */
export function usagePanelAction(dataDir: string, profile: string, credential: import("../claude-credential-vault.js").ClaudeCredentialMetadata | null) {
  if (!credential || !credentialOwnsTarget(credential, profile) || credential.source !== "managed" || credential.kind !== "setup-token"
      || credential.state === "not-connected" || credential.state === "needs-replacement") return "read";
  const dir = claudeUsageSigninDir(dataDir, profile);
  if (!dir || !usageFileIdentity(dir)) return "missing";
  const login = readUsageSigninLogin(dir);
  if (login.state === "missing") return "missing";
  if (login.state === "ended" || (login.endsAt !== undefined && login.endsAt <= Date.now())) return "ended";
  if (lastSeat(profile) === "different") return "mismatch";
  if (login.expiresAt === undefined) return "status";
  return usageSigninDue(login, Date.now()) ? "renew" : "read";
}

/** A named profile's own credential, or (M-5059) the Default credential whose current revision is this `@default-…` target. */
function credentialOwnsTarget(credential: import("../claude-credential-vault.js").ClaudeCredentialMetadata, profile: string): boolean {
  if (!isDefaultUsageTarget(profile)) return credential.profile === profile;
  try { return storedDefaultUsageTarget(credential) === profile; } catch { return false; }
}

/** M-5059: a Default grant past its stored end is never renewed (a person signs in again), as the keeper skips it. */
const defaultGrantEnded = (profile: string, login: UsageSigninLogin, now: number) =>
  isDefaultUsageTarget(profile) && login.endsAt !== undefined && login.endsAt <= now;

type ManualRenewal = { current: () => boolean; fallback: UsageSigninStatusRunner };

/** A person's press joins any status check already running before deciding whether to retry. */
export async function renewUsageSigninNow(dataDir: string, profile: string, run: UsageSigninStatusRunner, manual: ManualRenewal): Promise<UsageSigninOutcome> {
  // M-5059: the Default target renews as a named profile does. claudeUsageSigninDir refuses an obsolete revision.
  const dir = claudeUsageSigninDir(dataDir, profile);
  if (!dir || !usageFileIdentity(dir)) return "needs_sign_in";
  const pending = running.get(dir);
  if (pending) await pending;
  if (!manual.current()) return "transient";
  const login = readUsageSigninLogin(dir);
  if (login.state !== "ok" || defaultGrantEnded(profile, login, Date.now())) return "needs_sign_in";
  if (!usageSigninDue(login, Date.now())) return "not_needed";
  return refreshUsageSignin(dataDir, profile, run, Date.now, manual);
}

/** Renew the usage sign-in once (joined when one already runs for the profile), and record the outcome. */
export function refreshUsageSignin(dataDir: string, profile: string, run: UsageSigninStatusRunner, now: () => number = Date.now, manual?: ManualRenewal): Promise<UsageSigninOutcome> {
  const dir = claudeUsageSigninDir(dataDir, profile);
  if (!dir) return Promise.resolve("needs_sign_in");
  if (manual && defaultGrantEnded(profile, readUsageSigninLogin(dir), now())) return Promise.resolve("needs_sign_in");
  const live = running.get(dir);
  if (live) return live;
  // Reads and the keeper share the same retry clock. A new expiry never inherits a long delay.
  const previous = readSettings(dataDir).get(profile);
  let unchangedExpiry: number | undefined;
  // A successful status probe inside the five-minute window may not rotate.
  // Give the first check after expiry its own retry clock, even after restart.
  const at = now();
  const crossedExpiry = previous?.lastAt !== undefined && previous.retryExpiry !== undefined
    && previous.lastAt < previous.retryExpiry && previous.retryExpiry <= at;
  const priorDelay = previous?.retryMs ?? 0;
  if (!manual && !crossedExpiry && previous?.lastOutcome === "transient" && previous.lastAt !== undefined) {
    const elapsed = at - previous.lastAt;
    if (elapsed >= 0 && elapsed < (priorDelay || USAGE_SIGNIN_CHECK_MS)
        && (!priorDelay || (usageFileIdentity(dir) && readUsageSigninLogin(dir).expiresAt === previous.retryExpiry))) {
      return Promise.resolve("transient");
    }
  }
  const p = (async (): Promise<UsageSigninOutcome> => {
    const identity = usageFileIdentity(dir);
    if (!identity) return "needs_sign_in";
    const before = readUsageSigninLogin(dir);
    if (before.state !== "ok") return "needs_sign_in";
    let code: number | null = null;
    let loggedIn: boolean | null | undefined;
    try { ({ code, loggedIn } = await run(dir)); } catch { code = null; }
    if (!usageFileIdentity(dir)) return "needs_sign_in";
    let after = readUsageSigninLogin(dir);
    // M-5059 (Prism r1): a Default grant can end while the status check runs. Never fall back (a paid request) on it.
    if (defaultGrantEnded(profile, after, now())) return "needs_sign_in";
    if (!manual && code === 0 && loggedIn === true && before.expiresAt === after.expiresAt && usageSigninDue(after, now())) {
      unchangedExpiry = after.expiresAt;
    }
    // An unknown expiry warrants a free status check only. Two absent timestamps also compare equal.
    if (manual && code === 0 && before.expiresAt !== undefined
        && after.expiresAt === before.expiresAt && usageSigninDue(after, now())
        && usageFileIdentity(dir) === identity && manual.current()) {
      try { await manual.fallback(dir); } catch { /* only the file proves renewal */ }
      if (!usageFileIdentity(dir)) return "needs_sign_in";
      after = readUsageSigninLogin(dir);
    }
    // Judged from the file, as keep-alive does: the CLI answers loggedIn even after it blanked a refused login.
    if (after.state === "ended" || defaultGrantEnded(profile, after, now())) return "needs_sign_in";
    if (after.state === "ok" && (after.expiresAt ?? 0) > Math.max(before.expiresAt ?? 0, now())) return "refreshed";
    if (code === null) return "transient";
    return after.state === "ok" && (after.expiresAt ?? 0) > now() + USAGE_SIGNIN_REFRESH_WINDOW_MS ? "not_needed" : "transient";
  })().then(outcome => {
    const retryMs = unchangedExpiry === undefined ? undefined
      : !crossedExpiry && previous?.retryExpiry === unchangedExpiry ? Math.min(HOUR, priorDelay * 2) : USAGE_SIGNIN_CHECK_MS;
    try {
      updateSettings(dataDir, profile, s => ({ ...s, lastAt: now(), lastOutcome: outcome, retryMs, retryExpiry: unchangedExpiry }));
    } catch { /* the outcome stands */ }
    return outcome;
  }).finally(() => running.delete(dir));
  running.set(dir, p);
  return p;
}

/** Is the access token at (or within 5 minutes of) its end? */
export function usageSigninDue(login: UsageSigninLogin, now: number): boolean {
  return login.state === "ok" && (login.expiresAt === undefined || login.expiresAt <= now + USAGE_SIGNIN_REFRESH_WINDOW_MS);
}

/**
 * The access token can expire several times a day. Its own expiry decides when to renew.
 * Space attempts out if the CLI or the service is unavailable.
 */
export async function keepUsageSigninsAlive(dataDir: string, run: UsageSigninStatusRunner, now: () => number = Date.now,
  eligible: (profile: string) => boolean = () => true): Promise<void> {
  const settings = readSettings(dataDir);
  for (const profile of claudeUsageSigninProfiles(dataDir)) {
    const s = settings.get(profile);
    if (s?.keepAlive === false || !eligible(profile)) continue;

    const dir = claudeUsageSigninDir(dataDir, profile);
    if (!dir) continue;
    const login = readUsageSigninLogin(dir);
    if (isDefaultUsageTarget(profile) && login.endsAt !== undefined && login.endsAt <= now()) continue;
    if (!usageSigninDue(login, now())) continue;
    await refreshUsageSignin(dataDir, profile, run, now);
  }
}

// ── Disconnect ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Runs `claude auth logout` with `CLAUDE_CONFIG_DIR` = the dir. */
export type UsageSigninLogoutRunner = (dir: string) => Promise<unknown>;

/** Sign the usage sign-in out, then remove its dir and its settings. The agents' setup-token is never touched. */
export async function disconnectUsageSignin(dataDir: string, profile: string, logout: UsageSigninLogoutRunner): Promise<boolean> {
  const dir = claudeUsageSigninDir(dataDir, profile);
  if (!dir || !existsSync(dir)) return false;
  // Only this module's own dir, by its exact shape: <root>/<profile>, both real folders (a linked root or dir is never followed).
  if (dirname(dir) !== claudeUsageSigninRoot(dataDir) || basename(dir) !== profile) return false;
  for (const p of [dirname(dir), dir]) { const s = lstatSync(p); if (s.isSymbolicLink() || !s.isDirectory()) return false; }
  try { await logout(dir); } catch { /* the folder goes anyway: the grant in it can no longer be used */ }
  rmSync(dir, { recursive: true, force: true });
  try { updateSettings(dataDir, profile, () => null); } catch { /* nothing kept */ }
  return true;
}

// ── The Accounts card's line ───────────────────────────────────────────────────────────────────────────────────

export interface UsageSigninView {
  defaultTarget?: string;
  meterSource?: "subscription" | "agent";
  unconfirmed?: true;
  connected: boolean;
  /** The stored login says it is over (blanked after a refused refresh): sign in again. */
  ended?: true;
  /** The access token is expired but the CLI still holds a refresh grant. */
  renewalPending?: true;
  canRenew?: true;
  plan?: string;
  /** The stored end of the sign-in, ISO. */
  endsAt?: string;
  /** Within 3 days of `endsAt`. */
  endsSoon?: true;
  keepAlive: boolean;
  lastAt?: string;
  lastOutcome?: UsageSigninOutcome;
  /** "different": the usage sign-in looks like another account; Usage shows the agents' own numbers. */
  seat?: "different";
}

export function usageSigninView(dataDir: string, profile: string, now: number = Date.now()): UsageSigninView {
  const dir = claudeUsageSigninDir(dataDir, profile);
  const s = readSettings(dataDir).get(profile) ?? {};
  const keepAlive = s.keepAlive !== false;
  const login = dir ? readUsageSigninLogin(dir) : { state: "missing" as const };
  if (login.state === "missing") return { connected: false, keepAlive };
  // The current login supersedes old outcomes after a person signs in again.
  const ended = login.state === "ended" || (isDefaultUsageTarget(profile) && login.endsAt !== undefined && login.endsAt <= now);
  const renewalPending = !ended && login.expiresAt !== undefined && login.expiresAt <= now;
  return {
    connected: !ended && !renewalPending, ...(ended ? { ended: true as const } : {}), keepAlive,
    ...(!ended && usageSigninDue(login, now) ? { canRenew: true as const } : {}),
    ...(renewalPending ? { renewalPending: true as const } : {}),
    ...(login.plan ? { plan: login.plan } : {}),
    ...(login.endsAt !== undefined ? { endsAt: new Date(login.endsAt).toISOString() } : {}),
    ...(!ended && login.endsAt !== undefined && login.endsAt - now <= USAGE_SIGNIN_ENDS_SOON_MS ? { endsSoon: true as const } : {}),
    ...(s.lastAt !== undefined ? { lastAt: new Date(s.lastAt).toISOString() } : {}),
    ...(s.lastOutcome ? { lastOutcome: s.lastOutcome } : {}),
    ...(!ended && lastSeat(profile) === "different" ? { seat: "different" as const } : {}),
  };
}
