/**
 * AI usage HTTP API.
 *
 *   GET /api/ai-usage → { fetchedAt, providers: [...] } — live subscription
 *   usage for active providers and logged-in credential profiles (see providers.ts).
 *
 * Auth: read-only GET, open like the other /view data routes (the caller's
 * global token gate exempts isUsagePath, mirroring isViewPath). Server binds
 * 127.0.0.1 only. Disabled entirely with `web.usage_panel: false` in fleet.yaml.
 *
 * Vendors rate-limit their usage endpoints aggressively, so responses are
 * cached for 5 minutes with in-flight dedup; `?force=1` bypasses the cache.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FleetConfig } from "../types.js";
import type { Logger } from "pino";
import { antigravityCapKey, bindAntigravityLogin, getProviderRateLimit, retireAntigravityLogin } from "./provider-alerts.js";
import { currentReading, loginCurrent } from "./codex-generation.js";
import { deferred, measured } from "./read-receipt.js";
import { withUsageCause } from "./vendor-attempts.js";
import { isAgyCapRow, sameUsageStore, unavailableUsageCards, agyLoginKey, agyReadingBinding, agyStoreStamp, defaultUsageProviderIds, redactManagedClaudeUsage, fetchAllUsage, isHostLoginUsageProvider, isIdleUsageAccount, type ProviderUsage, type UsageMetric, type UsageStaleCause } from "./providers.js";
import { museUsageRevision } from "../muse-usage-relay.js";
import { credentialProfileLogin } from "../backend/credential-profile.js";
import { hostFacts } from "../cli-registry.js";
import { readFileSync, statSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgendHome } from "../paths.js";
import { t } from "../locale.js";
import { usageExpiryText, usageResetSinceText, usageResetText, usageRowName, usageStaleText, usageText } from "./i18n.js";
import { guestRequestOf } from "../web-guest-access.js";
import { quotaHistoryOffForTests, recordQuotaReadings } from "./quota-history.js";
import type { CapacityBasis, CapacityEstimate } from "./capacity.js";
import type { UsageI18nRef } from "./providers.js";
import { USAGE_KEYS_GENERATION, usageKeysGeneration, usageRefKnownTo } from "./key-generation.js";

export interface UsageApiContext {
  readonly fleetConfig: FleetConfig | null;
  readonly logger: Logger;
  /** Providers used by running or paused fleet/Classic instances. */
  getActiveUsageProviderIds?(): ReadonlySet<string>;
  accountUsageForPanel?(req: IncomingMessage, url: URL, rows: ProviderUsage[], adminRows: () => ProviderUsage[]): ProviderUsage[];
}

/**
 * `refreshing` (#1585): this is the last snapshot, served while a fresh one is being fetched — `fetchedAt` says how old
 * it is. Only the dashboard panel is ever answered this way; chat, tools and Discord presence wait for a fresh one.
 */
export type UsagePayload = { fetchedAt: string; providers: ProviderUsage[]; refreshing?: boolean };

/**
 * Keep primary account limits even at zero; hide only unused per-model noise (another vendor's 0% model quota, e.g.
 * Codex-Spark). M-2815 (the user): a Claude login's per-model weekly ("Fable (weekly)") is shown even at 0% — it is the
 * limit that model will hit, and the card has room for it. `provider` is the row the metric belongs to.
 */
export function isVisibleUsageMetric(metric: UsageMetric, provider?: { id: string }): boolean {
  if (metric.scope === "model" && provider && isClaudeUsageRow(provider.id)) return true;
  return !(metric.scope === "model"
    && metric.type === "percent"
    && typeof metric.used === "number"
    && metric.used <= 0);
}
const isClaudeUsageRow = (id: string): boolean => id === "claude" || id.startsWith("claude:");

/** Map runtime backend names to the subscription provider row they consume (cli-registry.ts: `host.usage.providerId`); null for a backend with no row. */
export function usageProviderIdForBackend(backend: string | undefined): string | null {
  return hostFacts(backend, "usage")?.providerId ?? null;
}

function isIdleKiroDefault(provider: ProviderUsage): boolean {
  return provider.id === "kiro" && provider.defaultLogin === true;
}

/** Filter a cached all-provider snapshot without mutating the shared cache. */
export function filterUsageProviders(
  payload: UsagePayload,
  providerIds?: Iterable<string>,
  opts: { hostLogins?: boolean; adminPanel?: boolean } = {},
): UsagePayload {
  const active = providerIds
    ? (providerIds instanceof Set ? providerIds : new Set(providerIds))
    : null;
  return {
    ...payload,
    providers: payload.providers
      // #2236: with `hostLogins`, a host credential profile stays though no running instance uses it.
      .filter(provider => {
        if (opts.adminPanel && isIdleUsageAccount(provider)) return true;
        // Only the newly enumerated idle Kiro default has this tag. Keep it out
        // of legacy unscoped consumers too, including tools without a bindings callback.
        if (isIdleKiroDefault(provider)) return false;
        return !active || active.has(provider.id) || (opts.hostLogins === true && isHostLoginUsageProvider(provider.id));
      })
      .map(provider => ({
        ...provider,
        metrics: provider.metrics.filter(m => isVisibleUsageMetric(m, provider)),
      })),
  };
}

/** Completed owned reads only; observers never trigger additional provider calls. */
const usageObservers = new Set<(payload: UsagePayload) => void>();
export function onUsageSnapshot(observer: (payload: UsagePayload) => void): () => void {
  usageObservers.add(observer); return () => { usageObservers.delete(observer); };
}

const CACHE_MS = 5 * 60 * 1000;
const IDLE_CACHE_MS = 30 * 60_000;
let runningProviders: (() => ReadonlySet<string>) | null = null;
export function setRunningUsageProviders(get: typeof runningProviders): void {
  runningProviders = get;
}

/** A local inventory change does not reset the clock of a vendor read.
 * Without live activity information use the shorter active interval. */
function readUntil(row: ProviderUsage, running: ReadonlySet<string> | undefined): number {
  const read = row.read;
  if (!read || (read.source !== "service" && read.source !== "signin") ||
      read.result === "waiting" || read.result === "busy" || row.transient) return 0;
  if (isAgyCapRow(row)) {
    return getProviderRateLimit(row.id.toLowerCase())?.resetsAtMs ?? 0;
  }
  const at = Date.parse(read.completedAt);
  let until = at + (running && !running.has(row.id) ? IDLE_CACHE_MS : CACHE_MS);
  for (const metric of row.metrics) {
    if (metric.resetKind === "expiry") continue;
    const reset = Date.parse(metric.resetsAt ?? "");
    if (reset > at) until = Math.min(until, reset);
  }
  return until;
}

/** Token rollover is routine and normally heals within seconds. */
const TRANSIENT_CACHE_MS = 30 * 1000;
/**
 * `?force=1` still cannot fire more often than this. Force exists so the panel's
 * refresh button can beat the 5-minute TTL, not so repeated clicks can hammer
 * vendor endpoints — the Anthropic usage endpoint is shared with every
 * claude-code CLI on the same account, which polls it for its own statusline,
 * so our margin there is thinner than it looks.
 */
const FORCE_FLOOR_MS = 30 * 1000;
/** How old an expired snapshot may be and still be answered at once to the dashboard panel (#1585). */
const STALE_MAX_MS = 60 * 60 * 1000;
/**
 * How old a provider's last good numbers may be and still stand in for a failed read: a week. Older weekly numbers
 * say nothing; a window that has reset since is marked as such (`resetPassed`) at any age.
 */
const LAST_KNOWN_MAX_MS = 7 * 24 * 60 * 60 * 1000;
/** Respect a service's Retry-After across its accounts, independently of local account cooldowns. */
const RETRY_AFTER_MAX_MS = 15 * 60 * 1000; // 15 minutes

type UsageCache = { at: number; baseUntil: number; payload: UsagePayload; owner: UsageOwner; pending: Set<string>; invalidationLogged?: boolean };
let cache: UsageCache | null = null;

type WaitReason = "cooldown" | "429" | "backoff" | "source-invalidated";
type WaitLogger = (event: { service: string; reason: WaitReason; until?: number }) => void;
let waitLogger: WaitLogger | null = null;
const lastWait = new Map<string, WaitReason>();
export function setUsageWaitLogger(logger: WaitLogger | null): void {
  waitLogger = logger;
  lastWait.clear();
}

// Only registry-owned service names and fixed reason codes may reach the log.
function usageWait(id: string, reason?: WaitReason, until?: number): void {
  if (!waitLogger) return;
  const service = id.split(":")[0]!;
  if (!defaultUsageProviderIds().includes(service)) return;
  if (!reason) { lastWait.delete(service); return; }
  if (lastWait.get(service) === reason) return;
  lastWait.set(service, reason);
  try { waitLogger({ service, reason, ...(until && Number.isFinite(until) ? { until } : {}) }); } catch { /* diagnostics are optional */ }
}

/**
 * #1585: which fleet config a snapshot was taken under — fleet.yaml's and classicBot.yaml's size and mtime. A snapshot
 * is served, fresh or stale, and an in-flight fetch is joined, only under the config it was fetched for: a credential
 * profile or binding added, removed or moved since means another set of accounts, so that read waits for its own
 * fetch. Metadata only; at most every 5 s. `null` when a file's metadata cannot be read (anything but ENOENT): an unknown
 * config matches nothing, not even another unknown one, and is not remembered.
 */
let configKeyMemo: { at: number; key: string } | null = null;
const CONFIG_KEY_MS = 5_000;
function usageConfigKey(now = Date.now()): string | null {
  if (configKeyMemo && now - configKeyMemo.at < CONFIG_KEY_MS) return configKeyMemo.key;
  const parts: string[] = [];
  for (const f of ["fleet.yaml", "classicBot.yaml"]) {
    try {
      const st = statSync(join(getAgendHome(), f));
      parts.push(`${f}:${st.size}:${st.mtimeMs}`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return null;
      parts.push(`${f}:-`);                                  // known to be absent
    }
  }
  configKeyMemo = { at: now, key: parts.join("|") };
  return configKeyMemo.key;
}
/** The config a snapshot or a fetch belongs to: the fleet config and the Muse usage revision. */
type UsageOwner = { configKey: string | null; museRevision: number };
const sameOwner = (a: UsageOwner, b: UsageOwner) =>
  a.configKey !== null && a.configKey === b.configKey && a.museRevision === b.museRevision;
let inflight: { promise: Promise<UsagePayload>; owner: UsageOwner } | null = null;
const accountForcedAt = new Map<string, number>();
const batchForcedAt = new Map<string, number>();
const preparingAccounts = new Set<string>();
let accountRead: Promise<UsageCache | void> | null = null;
let lastForcedFetchStartedAt: number | null = null;
/**
 * Last successful per-provider rows: a failed read shows these, marked (withStaleFallback). Kept on disk too
 * (usage-last-good.json in AGEND_HOME), so a restart with an expired token still shows the numbers it had.
 */
type LastGood = { agyStore?: string; agyLogin?: string; at: number; provider: ProviderUsage };
const lastGood = new Map<string, LastGood>();
/**
 * #5714: failed reads change nothing on screen until an account has failed continuously for this long. Measured on a
 * monotonic clock in this process (`readRuns`), so a wall-clock jump never shortens or stretches it. Quiet only for a
 * reading this process made, which was less than this old when the failures began; after a restart, or for an older
 * reading, a failure shows the saved numbers marked as before.
 */
export const QUIET_FAILURE_MS = 15 * 60_000;
const readRuns = new Map<string, { okAt: number; failingSince?: number }>();
let monoNow = (): number => performance.now();
/** Tests: the monotonic clock `QUIET_FAILURE_MS` is measured on. */
export function setUsageMonoClockForTests(fn: (() => number) | null): void { monoNow = fn ?? (() => performance.now()); }
/** Whether `id`'s run of failures is still inside its quiet window, now (read-only: also for rows served from a snapshot). */
function quietNow(id: string): boolean {
  const run = readRuns.get(id);
  return !!run && run.failingSince !== undefined && monoNow() - run.failingSince < QUIET_FAILURE_MS
    && run.failingSince - run.okAt < QUIET_FAILURE_MS;
}
/** A failed read of `id`: the window starts at the first one after a good read; whether it is still quiet. */
function quietFailure(id: string): boolean {
  const run = readRuns.get(id);
  if (!run) return false;
  run.failingSince ??= monoNow();
  return quietNow(id);
}
/** Where lastGood persists (null: memory only, as in tests); read once, on first use. */
let lastGoodFile: (() => string) | null = () => join(getAgendHome(), "usage-last-good.json");
let lastGoodLoaded = false;
let lastGoodWrite: Promise<void> = Promise.resolve();
/** Retry-After deadline per provider: do not fetch until after this timestamp. */
const retryAfterUntil = new Map<string, number>();
// Test seam: lets tests stub the network layer without real credentials.
let fetcher: typeof fetchAllUsage = fetchAllUsage;

export function setUsageFetcherForTests(fn: (() => Promise<UsagePayload>) | null): void {
  fetcher = fn ?? fetchAllUsage;
  cache = null;
  lastWait.clear();
  configKeyMemo = null;
  inflight = null;
  accountForcedAt.clear();
  batchForcedAt.clear();
  preparingAccounts.clear();
  accountRead = null;
  lastForcedFetchStartedAt = null;
  lastGood.clear();
  readRuns.clear();
  lastGoodFile = null;
  lastGoodLoaded = true;
  quotaHistoryOffForTests();
  retryAfterUntil.clear();
}

/** Tests: persist lastGood at `path` (read it on the next use), or not at all (null). */
export function setUsageLastGoodFileForTests(path: string | null): Promise<void> {
  lastGoodFile = path === null ? null : () => path;
  lastGoodLoaded = false;
  return lastGoodWrite;
}

/** The latest time a Date can hold (ECMAScript: ±8.64e15 ms). */
const MAX_DATE_MS = 8.64e15;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const opt = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || ok(v);
const isStr = (v: unknown) => typeof v === "string";
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isTime = (v: unknown) => v === null || (typeof v === "string" && Number.isFinite(Date.parse(v)));
const isI18n = (v: unknown) => isObj(v) && typeof v.key === "string"
  && opt(v.args, a => Array.isArray(a) && a.every(x => typeof x === "string" || isNum(x)));

/** A metric as the renderers read it: every field it has is of its type (a persisted file is not trusted). */
function isUsageMetric(v: unknown): v is UsageMetric {
  return isObj(v) && isStr(v.label) && (v.type === "percent" || v.type === "dollars" || v.type === "count" || v.type === "text")
    && opt(v.labelI18n, isI18n) && opt(v.scope, x => x === "model") && opt(v.used, isNum) && opt(v.limit, isNum)
    && opt(v.value, x => isNum(x) || isStr(x)) && opt(v.valueI18n, isI18n) && opt(v.unit, isStr) && opt(v.unitI18n, isI18n)
    && opt(v.note, isStr) && opt(v.noteI18n, isI18n) && opt(v.resetsAt, isTime) && opt(v.resetKind, x => x === "expiry")
    && opt(v.expiresAt, isTime) && opt(v.windowMs, x => x === null || isNum(x)) && opt(v.resetPassed, x => x === true)
    && opt(v.pool, x => isObj(x) && isStr(x.label) && opt(x.labelI18n, isI18n));
}

/**
 * A persisted entry, checked whole before it is admitted (Prism #2257 P2): a good read at a time a Date can hold, not in
 * the future, of a row whose every field is of its type. One bad entry is skipped; the rest still load.
 */
function isLastGood(v: unknown, now: number): v is LastGood {
  if (!isObj(v) || !isNum(v.at) || (v.at as number) > now || (v.at as number) < -MAX_DATE_MS) return false;
  const p = v.provider;
  return isObj(p) && isStr(p.id) && isStr(p.name) && p.status === "ok" && Array.isArray(p.metrics) && p.metrics.every(isUsageMetric)
    && opt(p.read, r => isObj(r) && ["service", "signin", "statusline", "reply"].includes(String(r.source))
      && opt(r.serviceAt, isTime) && opt(r.recordedAt, isTime))
    && opt(p.plan, x => x === null || isStr(x)) && opt(p.unlimited, x => typeof x === "boolean") && opt(p.profile, isStr)
    && opt(p.noAgents, x => x === true) && opt(p.defaultLogin, x => x === true) && opt(p.backend, isStr) && opt(p.hint, isStr) && opt(p.hintI18n, isI18n);
}

/** Read the persisted rows once (a missing or unreadable file is no rows); a row read since wins. */
function loadLastGood(now: number): void {
  if (lastGoodLoaded) return;
  lastGoodLoaded = true;
  if (!lastGoodFile) return;
  try {
    const data = JSON.parse(readFileSync(lastGoodFile(), "utf8")) as { v?: number; rows?: Record<string, unknown> };
    if (data?.v !== 1 || !data.rows || typeof data.rows !== "object") return;
    for (const [id, entry] of Object.entries(data.rows)) {
      const vendor = id.split(":")[0];
      if (vendor === "codex") continue;
      if (!isLastGood(entry, now) || entry.provider.id !== id || now - entry.at >= LAST_KNOWN_MAX_MS || lastGood.has(id)) continue;
      if (vendor === antigravityCapKey(null)) {
        const binding = agyReadingBinding(id);
        if (!entry.agyStore || entry.agyStore !== binding[agyStoreStamp]) continue;
        Object.assign(entry.provider, binding);
      }
      lastGood.set(id, entry);
    }
  } catch { /* none yet, or unreadable: memory only until the next good read */ }
}

/** Write the rows (atomically: a temp file renamed over it), one write at a time, off the fleet's loop. */
function saveLastGood(): void {
  if (!lastGoodFile) return;
  const path = lastGoodFile();
  const rows = Object.fromEntries([...lastGood].filter(([id, g]) =>
    id.split(":")[0] === antigravityCapKey(null) ? !!g.agyStore && currentReading(g.provider) : !g.provider[loginCurrent])
    // #5714: the login key is a credential digest; it stays in memory.
    .map(([id, { agyLogin: _agyLogin, ...g }]) => [id, g]));
  const body = JSON.stringify({ v: 1, rows });
  lastGoodWrite = lastGoodWrite.then(async () => {
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, body, { mode: 0o600 });
    await rename(tmp, path);
  }).catch(() => { /* the next good read writes again */ });
}

/**
 * Transient fetch failures — a network jitter, a timed-out query, an overloaded vendor's 5xx: like a 429 they say
 * nothing about the user's subscription, so their last known numbers are marked "transient" (when, nothing more).
 * Every other failure (an expired or refused login, a schema error) keeps its numbers too since #2236's follow-up,
 * marked "expired" or "error" with the error itself beside them — never hidden (withStaleFallback).
 */
const TRANSIENT_ERROR_PATTERNS = [
  /could not reach/i, // provider fail-soft rows (fetch + 16s-deadline alike)
  /timed? ?out/i, /deadline/i, // timeouts surfacing raw past the fetch wrappers
  /econnreset|econnrefused|econnaborted|epipe/i,
  /eai_again|enotfound/i, // DNS blips
  /socket hang up|fetch failed|network/i,
  /\b5\d{2}\b|bad gateway|service unavailable|gateway timeout/i, // any HTTP 5xx: vendors report every non-2xx as `Usage request failed (HTTP <status>)`
];

function isTransientFailure(p: ProviderUsage): boolean {
  if (p.errorI18n?.key === "usage.error.agy_access_denied") return false; // Reason codes and HTTP 403 describe permissions.
  return p.status === "error"
    && TRANSIENT_ERROR_PATTERNS.some(re => re.test(p.error ?? ""));
}

/**
 * Usage copy keys whose error means the login's token expired or was refused: the row says "expired" and the error is
 * how to refresh it.
 */
const EXPIRED_ERROR_KEYS = new Set<string>([
  "usage.error.token_rejected", "usage.error.claude_token_expired", "usage.error.codex_token_expired",
  "usage.error.codex_profile_token_expired", "usage.error.codex_profile_token_rejected", "usage.error.grok_expired", "usage.error.agy_no_refresh", "usage.error.agy_token_expired",
  "usage.error.agy_login_expired", "usage.error.grok_auth_readonly", "usage.error.grok_no_refresh",
]);
/**
 * #5714: the vendor refused a token that had not expired (Claude M-4296, Codex M-4240): the login itself is gone, which
 * other paths act on. Such a row is marked at once, never kept quiet.
 */
const REFUSED_TOKEN_KEYS = new Set<string>(["usage.error.token_rejected", "usage.error.codex_profile_token_rejected"]);
function isExpiredFailure(p: ProviderUsage): boolean {
  if (p.errorI18n?.key === "usage.error.agy_access_denied") return false; // Reason codes and HTTP 403 describe permissions.
  return EXPIRED_ERROR_KEYS.has(p.errorI18n?.key ?? "")
    || /expired|unauthori[sz]ed|\b401\b|\b403\b|invalid api key|token (?:was )?(?:rejected|revoked)/i.test(p.error ?? "");
}

/** Snapshot only. Never log the submitted id, provider text or credential data. */
export function usageRefreshContext(id: string) {
  const row = cache?.payload.providers.find(p => p.id === id);
  if (!row || !currentReading(row)) return null;
  const source = row.hintI18n?.key.startsWith("usage.hint.statusline_") ? "statusline"
    : row.via === "usage-signin" || ((id === "claude" || id.startsWith("claude:")) && row.metrics.length && !row.observedAt)
      ? "token" : "unknown";
  return { profile: row.profile ?? "default", source } as const;
}

/**
 * M-4296: a Claude usage read the server refused (401/403) with an access token that had not expired — its error row,
 * or the last known numbers kept with that error. An access token that only lapsed (normal for
 * a login whose agents sit idle) does not count: only a refusal says the login itself is gone.
 */
const readsTokenRefused = (p: ProviderUsage): boolean =>
  (p.status === "error" ? p.errorI18n?.key : p.stale === true && p.staleCause === "expired" ? p.hintI18n?.key : undefined) === "usage.error.token_rejected";
export function usageReadsTokenRefused(providerId: string, now: number = Date.now()): boolean {
  if (!cache || now - cache.at > STALE_MAX_MS) return false;
  const p = cache.payload.providers.find(x => x.id === providerId);
  return !!p && readsTokenRefused(p);
}
/** M-4296: the providers a snapshot reads as refused (the rule of usageReadsTokenRefused). */
export function tokenRefusedUsageProviderIds(payload: UsagePayload): string[] {
  return payload.providers.filter(readsTokenRefused).map(p => p.id);
}

/**
 * A metric of the last known numbers whose window has reset since they were read: its number is dropped (it was for
 * a window that has ended) and it says so. An expiry (`resetKind: "expiry"`) is not a reset and is left alone.
 */
function ageMetric(m: UsageMetric, now: number): UsageMetric {
  if (!m.resetsAt || m.resetKind === "expiry") return m;
  const at = Date.parse(m.resetsAt);
  if (!(at <= now)) return m;
  const { used: _used, value: _value, valueI18n: _valueI18n, ...rest } = m;
  return { ...rest, resetPassed: true };
}

/**
 * A failed read's row, shown as its last known numbers: marked `stale` with when they were read (`cachedAt`) and why
 * (`staleCause`); `hint` says what to do (an expiry or another error) or how old the numbers are (a transient failure).
 * Never made up: with no good read in the last week, the failed row stands as it is.
 */
function lastKnown(p: ProviderUsage, now: number, cause: UsageStaleCause, hint: Pick<ProviderUsage, "hint" | "hintI18n">, quiet = false): ProviderUsage | null {
  const good = lastGood.get(p.id);
  if (!good || !currentReading(good.provider) || now - good.at >= LAST_KNOWN_MAX_MS) return null;
  try {
    // An unbound error (including a pane cap) can stand alone. Two missing
    // file identities never authorize attaching another reading to it.
    // #5714: or the same agy login, after agy refreshed its token file in place (its refresh-token digest is unchanged).
    if (p.id.split(":")[0] === antigravityCapKey(null) && (!good.agyStore || good.agyStore !== p[agyStoreStamp])
      && (!good.agyLogin || good.agyLogin !== p[agyLoginKey])) return null;
    const marked = lastKnownRow(p, good, now, cause, hint);
    // #5714: still a stale row to every check and reader here; only the displays show it unmarked (quietFailure).
    const row = quiet ? { ...marked, quietFailure: true as const } : marked;
    // Check the grant before caching or notifying observers, as well as at display time.
    if (p.via === "usage-signin" && (row.via !== p.via || redactManagedClaudeUsage(row, now) !== row)) return null;
    return row;
  } catch { return null; }   // never break the read: the error row stands
}
function lastKnownRow(p: ProviderUsage, good: LastGood, now: number, cause: UsageStaleCause, hint: Pick<ProviderUsage, "hint" | "hintI18n">): ProviderUsage {
  const { hint: _hint, hintI18n: _hintI18n, profile: _profile, defaultLogin: _defaultLogin, noAgents: _noAgents, backend: _backend, ...row } = good.provider;
  return {
    ...row,
    // The row as it is now (its name, a profile, the default login), with the numbers as they were.
    id: p.id, name: p.name, ...(p.noAgents ? { noAgents: true as const } : {}), ...(p.profile ? { profile: p.profile } : {}), ...(p.defaultLogin ? { defaultLogin: true as const } : {}),
    ...(p.backend ? { backend: p.backend } : {}),
    read: p.read && {
      ...p.read, source: row.read?.source ?? (row.observedAt ? row.id === "muse" ? "reply" : "statusline" : row.via ? "signin" : "service"),
      result: "saved", reason: cause, recordedAt: row.observedAt ?? row.read?.recordedAt, serviceAt: row.read?.serviceAt,
    },
    ...(p[loginCurrent] ? { [loginCurrent]: p[loginCurrent] } : {}),
    stale: true, cachedAt: new Date(good.at).toISOString(), staleCause: cause,
    ...(hint.hint !== undefined ? { hint: hint.hint } : {}), ...(hint.hintI18n ? { hintI18n: hint.hintI18n } : {}),
    metrics: good.provider.metrics.map(m => ageMetric(m, now)),
  };
}

function sameAgyPlan(p: ProviderUsage, now: number): string | undefined {
  const good = lastGood.get(p.id);
  if (!good || !good.provider.plan || !currentReading(good.provider) || now - good.at >= LAST_KNOWN_MAX_MS) return undefined;
  if (p.id.split(":")[0] === antigravityCapKey(null)
    && (!good.agyStore || good.agyStore !== p[agyStoreStamp])
    && (!good.agyLogin || good.agyLogin !== p[agyLoginKey])) return undefined;
  return good.provider.plan;
}

function signedOutClaudeProfile(row: ProviderUsage): boolean {
  const key = row.hintI18n?.key;
  return key === "usage.hint.claude_profile_signed_out" || key === "usage.hint.claude_profile_signed_out_chat";
}

/** Service backoff is independent of whether the caller can use the readings. */
function recordServiceWaits(payload: UsagePayload, now: number, opts: { waits?: Map<string, number>; discarded?: boolean } = {}): void {
  const limited = new Set<string>();
  for (const row of payload.providers) {
    const legacy = row.status === "error" && row.errorI18n?.key !== "usage.error.agy_access_denied" &&
      /rate.?limit/i.test(row.error ?? "") ? row.hint?.match(/^retry-after:(\d+)$/)?.[1] : undefined;
    const seconds = Math.max(row.retryAfterSec ?? 0, Number(legacy ?? 0));
    if (seconds > 0 || row.errorI18n?.key === "usage.error.rate_limited" ||
      (row.errorI18n?.key === "usage.error.http" && row.errorI18n.args?.[0] === 429)) limited.add(row.id.split(":")[0]!);
    if (seconds > 0) {
      const end = now + Math.min(seconds * 1000, RETRY_AFTER_MAX_MS);
      retryAfterUntil.set(row.id, Math.max(end, retryAfterUntil.get(row.id) ?? 0));
    }
  }
  if (waitLogger) {
    const skipped = new Set(Array.from(opts.waits?.keys() ?? [], id => id.split(":")[0]!));
    for (const p of payload.providers) {
      const service = p.id.split(":")[0]!;
      if (limited.has(service)) usageWait(p.id, "429", serviceRetryEnd(p.id));
      else if (!opts.discarded && !skipped.has(service)) usageWait(p.id);
    }
  }
}

/**
 * A row whose live read failed keeps its last known numbers, marked (#2236 follow-up, the user's request): a token
 * that expired, a rate limit, a network blip or any other failure shows the numbers from the last good read, with when
 * that was and what went wrong, instead of wiping the row. A provider never read successfully keeps its error row.
 * A good read replaces them (and clears the mark).
 */
function withStaleFallback(payload: UsagePayload, waits?: Map<string, number>): UsagePayload {
  const now = Date.now();
  payload = currentRows(payload);
  recordServiceWaits(payload, now, { waits });
  loadLastGood(now);
  let changed = false;
  const providers = payload.providers.map(({ retryAfterSec, ...p }) => {
    // An explicit sign-out supersedes any earlier reading, even if the
    // binding disappears from the next batch and is later restored.
    if (signedOutClaudeProfile(p)) {
      if (lastGood.delete(p.id)) changed = true;
      return p;
    }
    // A real Antigravity account cap is live and authoritative: show it as its
    // own binding 100% window, never under stale cached numbers, never
    // overwriting lastGood or writing a synthetic quota-history point.
    if (isAgyCapRow(p)) {
      const plan = p.plan ?? sameAgyPlan(p, now);
      return plan && plan !== p.plan ? { ...p, plan } : p;
    }
    if (p.status === "ok" && p.metrics.length > 0) {
      lastGood.set(p.id, { at: now, provider: p, agyStore: p[agyStoreStamp], ...(p[agyLoginKey] ? { agyLogin: p[agyLoginKey] } : {}) });
      readRuns.set(p.id, { okAt: monoNow() });
      recordQuotaReadings(p, now);                         // #3066 §1d: the weekly percent over time (only when it moved)
      changed = true;
      return p;
    }
    const ageMin = (): number => Math.max(1, Math.round((now - (lastGood.get(p.id)?.at ?? now)) / 60_000));
    const transientHint = (why: string): Pick<ProviderUsage, "hint" | "hintI18n"> => ({
      hint: `cached ${ageMin()}m ago — ${why}`,
      hintI18n: { key: "usage.stale_rate_limited" as import("./i18n-keys.js").UsageI18nKey, args: [ageMin()] },
    });
    // An access token can lapse while its usage sign-in is still renewable.
    // Without an agent reading the provider returns an empty success. Require
    // the same in-memory grant and seat checks as a failed usage-sign-in GET.
    if (p.hintI18n?.key === "usage.hint.claude_token_waiting" && p.profile && !p.recordOnly) {
      return lastKnown({ ...p, via: "usage-signin" }, now, "transient", {}) ?? p;
    }
    // Only an actual failed read starts or continues the quiet window.
    const quiet = () => quietFailure(p.id);
    if (isTransientEmpty(p)) return lastKnown(p, now, "transient", transientHint(p.hint ?? ""), quiet()) ?? p;
    if (p.status === "error" && p.errorI18n?.key !== "usage.error.agy_access_denied" && /rate.?limit/i.test(p.error ?? "")) {
      const known = lastKnown(p, now, "transient", transientHint("live query is rate limited"), quiet());
      if (known) return known;
      // No stale data: use a gentler message and mark as transient so format-rich
      // shows a neutral icon instead of alarming 🔴.
      return {
        ...p,
        transient: true,
        hint: undefined,
        error: p.error,
        errorI18n: { key: "usage.error.rate_limited_transient" as import("./i18n-keys.js").UsageI18nKey, args: [p.name] },
      };
    }
    if (isTransientFailure(p)) return lastKnown(p, now, "transient", transientHint("live query failed, will retry"), quiet()) ?? p;
    if (p.status === "error") {
      // An expired login or any other failure: the numbers stay, and the error is what to do about it.
      const detail = { hint: p.error ?? "", ...(p.errorI18n ? { hintI18n: p.errorI18n } : {}) };
      return lastKnown(p, now, isExpiredFailure(p) ? "expired" : "error", detail, !REFUSED_TOKEN_KEYS.has(p.errorI18n?.key ?? "") && quiet()) ?? p;
    }
    return p;
  });
  if (changed) saveLastGood();
  return { ...payload, providers: providers.map(row => {
    const until = retryAfterUntil.get(row.id);
    if (!row.read) return row;
    if (until && until > now) return { ...row, read: { ...row.read, reason: "rate" as const, retryAt: new Date(until).toISOString() } };
    if (row.read.result === "failed") {
      if (isTransientFailure(row)) row.read.reason = "transient";
      else if (isExpiredFailure(row)) row.read.reason = "expired";
    }
    return row;
  }) };
}

function isTransientEmpty(provider: ProviderUsage): boolean {
  return provider.status === "ok"
    && provider.metrics.length === 0
    && /token refreshing/i.test(provider.hint ?? "");
}

function hasTransientEmpty(payload: UsagePayload): boolean {
  return payload.providers.some(p => !currentReading(p) || isTransientEmpty(p));
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

// Keep the batch clock independent of account waits. Retiring a login
// removes its extension immediately without shifting any other deadline.
function batchFresh(snapshot: UsageCache, now: number) {
  if ([...retryAfterUntil.values()].some(until => now < until)) return true;
  if (now >= snapshot.baseUntil) return false;
  // An idle login may have gained a running agent since the last batch.
  // Only consult the fleet when a carried row has reached its active age.
  if (runningProviders) {
    let running: ReadonlySet<string> | undefined;
    for (const row of snapshot.payload.providers) {
      if (!row.read || snapshot.pending.has(row.id) || now - Date.parse(row.read.completedAt) < CACHE_MS) continue;
      running ??= runningProviders();
      if (running.has(row.id) && readUntil(row, running) > 0) return false;
    }
  }
  return true;
}

async function usage(force: boolean, allowStale = false): Promise<UsagePayload> {
  while (accountRead) {
    const completed = await accountRead;
    if (!force && completed && currentSnapshot(completed)) return completed.payload;
  }
  // A user's first force refresh must work even immediately after an automatic
  // fetch (notably when Kiro refreshed its token just after that fetch). Only
  // repeated force requests are floored to protect vendor endpoints.
  const now = Date.now();
  // A whole-snapshot adapter has no row selector. Keep its conservative batch limit.
  const selectable = fetcher === fetchAllUsage;
  const effectiveForce = force && (selectable || (
    ![...retryAfterUntil.values()].some(until => until > now) &&
    ![...accountForcedAt.values()].some(at => now - at < FORCE_FLOOR_MS) &&
    (lastForcedFetchStartedAt === null || now - lastForcedFetchStartedAt >= FORCE_FLOOR_MS)
  ));
  const owner: UsageOwner = { configKey: usageConfigKey(now), museRevision: museUsageRevision() };
  const ownCache = cache && sameOwner(cache.owner, owner) ? cache : null;
  if (waitLogger && cache && !ownCache && !inflight && !cache.invalidationLogged) {
    cache.invalidationLogged = true;
    if (cache.owner.configKey !== owner.configKey) {
      for (const row of cache.payload.providers) usageWait(row.id, "source-invalidated");
    } else if (cache.owner.museRevision !== owner.museRevision) usageWait("muse", "source-invalidated");
  }
  if (!effectiveForce && ownCache && batchFresh(ownCache, now)
    && (now - ownCache.at < TRANSIENT_CACHE_MS || ownCache.payload.providers.every(currentReading)
      || [...retryAfterUntil.values()].some(until => until > now)
      || [...accountForcedAt.values()].some(at => now - at < FORCE_FLOOR_MS))) {
    if (!force) {
      const due = new Set([...ownCache.pending].filter(id => waitEnd(id) <= now && !preparingAccounts.has(id)));
      if (!due.size) return ownCache.payload;
      // Share the same serialization as manual row reads. A concurrent whole
      // round wins and may replace both the pending set and the source.
      if (inflight) {
        await inflight.promise;
        return usage(false, allowStale);
      }
      const work = Promise.resolve().then(() => refreshDue(ownCache, due));
      trackAccountRead(work);
      // Honour the hit made at admission, even if the batch expired while
      // this read was running. A later request still sees the original TTL.
      const completed = await work;
      if (completed && currentSnapshot(completed)) return completed.payload;
      return usage(false, allowStale);
    }
    const retry = Math.max(...retryAfterUntil.values());
    const until = Math.max(retry, (lastForcedFetchStartedAt ?? -Infinity) + FORCE_FLOOR_MS,
      ...Array.from(accountForcedAt.values(), at => at + FORCE_FLOOR_MS));
    return { ...ownCache.payload, providers: ownCache.payload.providers.map(row =>
      row.read ? deferred(row, now, until, retry > now) : row) };
  }
  // An unknown config is served nothing cached, and vendors are still called no more often than the TTL allows: within
  // the last fetch's TTL such a read fails (every caller reports a failed read) instead of starting another round.
  if (owner.configKey === null && !effectiveForce && cache && batchFresh(cache, now)) {
    throw new Error("the fleet config cannot be read: usage is not shown for an unknown config");
  }
  // #1585, stale-while-revalidate (the dashboard panel only): an expired snapshot of this same config and Muse
  // revision, younger than STALE_MAX_MS, is answered at once while the one refresh the expiry would have started anyway
  // runs. Vendors are called exactly as before — the same condition starts the same single shared fetch; only the panel
  // stops waiting for it.
  const stale = allowStale && !effectiveForce && ownCache && now - ownCache.at < STALE_MAX_MS ? ownCache.payload : null;
  const fresh = fetchFor(owner, effectiveForce, () => usage(force, false));
  if (stale) {
    fresh.catch(() => { /* a failed background refresh: the next read tries again, as before */ });
    return { ...stale, refreshing: true };
  }
  // A read that waited is answered only if the config it waited under is still the one it reads now: a profile or
  // binding changed meanwhile means another set of accounts, so it decides again (the result stays cached under the
  // owner it was fetched for). An unknown config that is still unknown gets the round it waited for (never a cache).
  return fresh.then(payload => {
    const configKey = usageConfigKey();
    return configKey === owner.configKey && museUsageRevision() === owner.museRevision ? payload : usage(false, false);
  });
}

function serviceRetryEnd(id: string): number {
  const service = id.split(":")[0];
  let until = -Infinity;
  for (const [key, end] of retryAfterUntil) if (key.split(":")[0] === service) until = Math.max(until, end);
  return until;
}

function clearElapsed(now: number) {
  for (const marks of [accountForcedAt, batchForcedAt]) {
    for (const [id, at] of marks) if (now - at >= FORCE_FLOOR_MS) marks.delete(id);
  }
  for (const [id, end] of retryAfterUntil) if (end <= now) retryAfterUntil.delete(id);
}

function waitEnd(id: string): number {
  return Math.max(serviceRetryEnd(id), (accountForcedAt.get(id) ?? -Infinity) + FORCE_FLOOR_MS,
    (batchForcedAt.get(id) ?? -Infinity) + FORCE_FLOOR_MS);
}

function observeRows(payload: UsagePayload) {
  const ordinary = { ...payload, providers: payload.providers.filter(p => !isIdleKiroDefault(p)) };
  for (const observer of usageObservers) { try { observer(currentRows(ordinary)); } catch { /* usage reads must survive observer failure */ } }
}

function currentSnapshot(snapshot: UsageCache): boolean {
  return cache === snapshot && sameOwner(snapshot.owner, { configKey: usageConfigKey(), museRevision: museUsageRevision() });
}

/** A login can change while its request is in flight. Preserve only its
 * position in the internal batch. Like a subsequently invalidated cache
 * hit, this is never a reading for observers, tools or last-good storage. */
function batchRows(raw: UsagePayload, waits?: Map<string, number>): UsagePayload {
  const valid = withStaleFallback(raw, waits);
  if (valid.providers.length === raw.providers.length) return valid;
  const rows = new Map(valid.providers.map(p => [p.id, p]));
  return { ...valid, providers: raw.providers.map(({ id, profile }) => rows.get(id) ?? {
    id, profile, name: "", status: "error", metrics: [], [loginCurrent]: () => false,
  }) };
}

/** A passive cache hit can finish a previously skipped row. Leave the batch
 * clock, expiry, other receipts and manual budgets alone. */
async function refreshDue(snapshot: UsageCache, due: Set<string>): Promise<UsageCache | void> {
  const fresh = await withUsageCause("deferred", () => fetchAllUsage(undefined, undefined, false, id => due.has(id), { includeIdleDefaults: true }));
  configKeyMemo = null;
  if (!currentSnapshot(snapshot)) {
    snapshot.invalidationLogged = true;
    for (const row of snapshot.payload.providers) usageWait(row.id, "source-invalidated");
    // Retry-After still applies to this service after an inventory change.
    // No data from the discarded source enters last-good, history or observers.
    recordServiceWaits(fresh, Date.now(), { discarded: true });
    return;
  }
  const observed = batchRows(fresh);
  const updated = new Map(observed.providers.map(row => [row.id, row]));
  for (const id of due) snapshot.pending.delete(id);
  snapshot.payload = { ...snapshot.payload, providers: snapshot.payload.providers.flatMap(row =>
    due.has(row.id) ? updated.get(row.id) ?? [] : row) };
  if (observed.providers.length) observeRows(observed);
  return snapshot;
}

/** Select before starting any reads. Blocked rows never enter last-good storage or quota history as a fresh sample. */
async function readBatch(owner: UsageOwner, force: boolean): Promise<{ snapshot: UsagePayload; answer: UsagePayload; observed?: UsagePayload; pending?: Set<string>; attempted: boolean; transient: boolean }> {
  if (fetcher !== fetchAllUsage) {
    const payload = await fetcher();
    const snapshot = batchRows(payload);
    return { snapshot, answer: snapshot, attempted: true, transient: hasTransientEmpty(payload) };
  }
  const now = Date.now();
  clearElapsed(now);
  // A config rewrite invalidates the batch, but the account cooldowns survive.
  // Rejoin only identities enumerated now, with their current visibility tags.
  // Never reuse a whole snapshot across owners or trust an unknown config.
  const previous = owner.configKey !== null && cache?.owner.configKey != null ? cache.payload : undefined;
  const saved = new Map(previous?.providers.map(p => [p.id, p]));
  const running = runningProviders?.();
  const reused = new Map<string, ProviderUsage>();
  const held = new Map<string, ProviderUsage>();
  const order: string[] = [];
  const waits = new Map<string, number>();
  // Only this internal snapshot serves both panel scopes. Ordinary reads and
  // observers must never receive the extra shared store beside named profiles.
  const fresh = await fetchAllUsage(undefined, undefined, false, (id, tags, showWhileWaiting) => {
    order.push(id);
    if (id === "muse") return true; // Local reply files have no service floor.
    const until = waitEnd(id);
    if (until > now) {
      waits.set(id, until);
      usageWait(id, serviceRetryEnd(id) > now ? "backoff" : "cooldown", until);
      // A short-lived intermediate inventory can omit an entire family.
      // Recover only a current binding or a confirmed host login, never the
      // contents of last-good wholesale (which includes removed accounts).
      let prior = saved.get(id);
      // The sign-in prompt belongs to the binding. A host-only directory
      // without a login would have returned no-credentials on a live read.
      if (!showWhileWaiting && prior && signedOutClaudeProfile(prior)) return false;
      if (!prior && owner.configKey !== null && tags.profile) {
        loadLastGood(now);
        const good = lastGood.get(id);
        if (good && (showWhileWaiting || (tags.backend &&
          credentialProfileLogin(getAgendHome(), tags.backend, tags.profile).state === "logged-in"))) {
          prior = good.provider;
        }
      }
      if (prior && prior.profile === tags.profile && !(prior.read?.result === "waiting" && !prior.metrics.length)) {
        const { profile, defaultLogin, noAgents, backend, ...reading } = prior;
        const row = { ...reading, ...tags };
        // Keep existing failures and advice. Only a successful reading needs
        // a stale marker, using its own clock rather than the new batch time.
        if (row.stale || row.status !== "ok" || !row.metrics.length) held.set(id, row);
        else {
          const stale = lastKnown(row, now, "transient", row);
          if (stale) held.set(id, stale);
        }
      }
      // A newly bound profile may have no previous reading. Show the wait
      // without borrowing another login's meters or claiming a service read.
      if (!held.has(id) && showWhileWaiting && owner.configKey !== null) {
        held.set(id, deferred({ id, ...tags, status: "ok", metrics: [], transient: true }, now, until, serviceRetryEnd(id) > now));
      }
      return false;
    }
    const prior = saved.get(id);
    if (!force && prior && prior.profile === tags.profile && prior.defaultLogin === tags.defaultLogin
      && readUntil(prior, running) > now && sameUsageStore(prior, now)) {
      // Only newly enumerated tags can describe the current bindings.
      const { noAgents, backend, ...reading } = prior;
      reused.set(id, { ...reading, ...tags });
      return false;
    }
    if (force) batchForcedAt.set(id, now);
    return true;
  }, { includeIdleDefaults: true });
  const transient = hasTransientEmpty(fresh); // Inspect before a last-good row masks a token rollover.
  const snapshot = batchRows(fresh, waits);
  if (!waits.size && !reused.size) return { snapshot, answer: snapshot, attempted: true, transient };
  const attempted = order.length > waits.size;
  // Observers use fetchedAt when a service has no observation timestamp.
  // Only the panel and cache may include deferred rows under this batch clock.
  const observed = { ...snapshot };
  const updated = new Map(snapshot.providers.map(p => [p.id, p]));
  snapshot.providers = order.flatMap(id => reused.get(id) ?? (waits.has(id) ? held : updated).get(id) ?? []);
  if (!attempted && previous) snapshot.fetchedAt = previous.fetchedAt;
  const answer = { ...snapshot, providers: snapshot.providers.map(p => {
    const until = waits.get(p.id);
    return until && until > Date.now() ? deferred(p, now, until, serviceRetryEnd(p.id) > now) : p;
  }) };
  return { snapshot, answer, observed, attempted, transient, pending: new Set(held.keys()) };
}

/**
 * The fetch for `owner`: joins the one in flight when it belongs to the same config; one for another config is waited
 * out first (never a second vendor round in parallel), then the read is decided again and this config gets its own. Its result is cached under the
 * owner it was started for, so it is never served to another.
 */
function fetchFor(owner: UsageOwner, effectiveForce: boolean, again: () => Promise<UsagePayload>): Promise<UsagePayload> {
  if (inflight && sameOwner(inflight.owner, owner)) return inflight.promise;
  // Another config's fetch: wait it out, then decide again (its result is never this read's).
  if (inflight) return inflight.promise.then(() => undefined, () => undefined).then(again);
  return startBatch(owner, effectiveForce);
}

function startBatch(owner: UsageOwner, effectiveForce = false): Promise<UsagePayload> {
  const startedAt = Date.now();
  const cause = effectiveForce ? "manual" : !cache ? "cold" : cache.owner.configKey !== owner.configKey ? "config"
    : cache.owner.museRevision !== owner.museRevision ? "muse" : "scheduled";
  const promise = withUsageCause(cause, () => readBatch(owner, effectiveForce))
    .then(({ snapshot: resolved, answer, observed = resolved, attempted, transient, pending = new Set<string>() }) => {
      if (!attempted) {
        if (cache && sameOwner(cache.owner, owner)) cache.pending = pending;
        return answer;
      }
      if (effectiveForce) lastForcedFetchStartedAt = startedAt;
      const at = Date.now();
      // A partial batch must not extend another account's original deadline.
      const running = runningProviders?.();
      let baseUntil = at + (transient ? TRANSIENT_CACHE_MS : CACHE_MS);
      for (const row of resolved.providers) {
        if (pending.has(row.id)) continue; // cooldowns use their own refreshDue clock
        const until = readUntil(row, running);
        if (until > 0) baseUntil = Math.min(baseUntil, until);
      }
      cache = {
        at, baseUntil,
        payload: resolved, pending,
        owner,
      };
      // Recheck the source owner after the fetch. Unknown/config-switched reads are not notice evidence.
      configKeyMemo = null;
      if (sameOwner(owner, { configKey: usageConfigKey(), museRevision: museUsageRevision() })) {
        observeRows(observed);
      } else {
        for (const row of observed.providers) usageWait(row.id, "source-invalidated");
      }
      return answer;
    })
    .finally(() => { if (inflight?.promise === promise) inflight = null; });
  inflight = { promise, owner };
  return promise;
}

/** A completed Settings sign-in can replace a login without changing its
 * profile, fleet.yaml or the provider id. Forget only that slot. */
export function forgetAntigravityUsage(profile: string | null) {
  const slot = antigravityCapKey(profile);
  loadLastGood(Date.now());
  retireAntigravityLogin(slot);
  for (const id of retryAfterUntil.keys()) if (id.toLowerCase() === slot) retryAfterUntil.delete(id);
  const before = lastGood.size;
  for (const id of lastGood.keys()) if (id.toLowerCase() === slot) lastGood.delete(id);
  if (lastGood.size !== before) saveLastGood();
  return slot;
}

// A sign-in can queue behind another row read. Only the tail releases the slot.
function trackAccountRead(read: Promise<UsageCache | void>) {
  const pending = read.catch(() => {}).finally(() => { if (accountRead === pending) accountRead = null; });
  accountRead = pending;
  return pending;
}

// Serialize with the previous login's reads. A warm snapshot needs only the
// replacement row, even inside the old login's cooldown. Leave the other
// accounts' Retry-After windows, timestamps and manual budgets untouched.
async function readNewAntigravityLogin(slot: string, profile: string | null, onFetched?: () => void): Promise<boolean> {
  const current = bindAntigravityLogin(slot);
  const prior = accountRead ?? inflight?.promise;
  let fetched = false;
  const read = Promise.resolve().then(async () => {
    await prior?.catch(() => {});
    const snapshot = cache;
    if (!snapshot || !current()) return;
    const owns = () => {
      configKeyMemo = null;
      return current() && snapshot === cache && sameOwner(snapshot.owner,
        { configKey: usageConfigKey(), museRevision: museUsageRevision() });
    };
    if (!owns() || inflight) return;
    // This task already owns the account-read slot, so calling usage()
    // here would wait on itself. Run the ordinary due batch directly.
    if (!batchFresh(snapshot, Date.now())) {
      await startBatch(snapshot.owner);
      if (!current()) return;
    } else {
      const rows = snapshot.payload.providers;
      const index = rows.findIndex(p => p.id.toLowerCase() === slot);
      const id = rows[index]?.id ?? (profile ? `antigravity:${profile}` : slot);
      const result = await withUsageCause("sign-in", () => fetcher(undefined, id));
      if (!owns()) return;
      const [fresh] = withStaleFallback({ ...result, providers: result.providers.filter(p => p.id === id) }).providers;
      const providers = rows.slice();
      providers.splice(index < 0 ? rows.length : index, index < 0 ? 0 : 1, ...(fresh ? [fresh] : []));
      snapshot.pending.delete(id);
      snapshot.payload = { ...snapshot.payload, providers };
    }
    fetched = true;
    try { onFetched?.(); } catch { /* the next poll sees the new row */ }
  });
  await trackAccountRead(read);
  return fetched;
}

let signInRefreshTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Antigravity replaces only the new login’s row. For other providers,
 * AGEND-113: a sign-in from the dashboard just finished. What the usage panel and the Accounts page hold was read before it (an account that was signed out then has no row; a
 * different account has the old one's numbers), and the 5-minute cache would keep saying so. This reads once more NOW — through the very same forced read the panel's refresh button
 * makes, so nothing is bypassed: not `FORCE_FLOOR_MS` (30 s between forced reads), not a Retry-After window (inside one the cache stands, and its TTL already reaches past it), and
 * not the one-fetch-at-a-time rule (a read that began before the sign-in is waited out first, since it may hold the old numbers).
 *  - Nothing was ever read in this process (no cache, nothing in flight): there is nothing stale, the next read fetches anyway, and this does nothing.
 *  - Inside the floor, ONE retry is scheduled for when it ends (no Retry-After window, one timer at a time); the read then goes through the same checks again.
 * `onFetched` is told each time a vendor read really happened, so the page can read its view again. Never throws and is never awaited by the sign-in.
 */
export async function refreshUsageAfterSignIn(onFetched?: () => void, agyProfile?: string | null): Promise<boolean> {
  if (agyProfile !== undefined) {
    const slot = forgetAntigravityUsage(agyProfile);
    if (!inflight && !accountRead && !cache) return false;
    return readNewAntigravityLogin(slot, agyProfile, onFetched);
  }
  if (!cache && !inflight) return false;
  try {
    if (inflight) await inflight.promise.then(() => undefined, () => undefined);
    const before = cache;
    await usage(true, false).catch(() => undefined);
    if (cache !== before) { try { onFetched?.(); } catch { /* the page reads again on its own */ } return true; }   // a new snapshot was stored: a vendor read really ran
    // Not fetched: inside the floor or a Retry-After window. Only the floor ends by itself within seconds.
    const now = Date.now();
    const lastForce = Math.max(lastForcedFetchStartedAt ?? -Infinity, ...accountForcedAt.values());
    const floorLeft = FORCE_FLOOR_MS - (now - lastForce);
    const backoff = [...retryAfterUntil.values()].some(until => until > now);
    if (floorLeft > 0 && !backoff && !signInRefreshTimer) {
      signInRefreshTimer = setTimeout(() => { signInRefreshTimer = null; void refreshUsageAfterSignIn(onFetched); }, floorLeft + 250);
      signInRefreshTimer.unref?.();
    }
  } catch { /* a refresh that failed leaves the cache as it was */ }
  return false;
}
/** Tests: forget a pending post-sign-in retry. */
export function clearUsageSignInRefreshForTests(): void { if (signInRefreshTimer) clearTimeout(signInRefreshTimer); signInRefreshTimer = null; }

/**
 * The same cached snapshot the HTTP route serves, for in-process callers: the
 * `/usage` slash command and the `get_usage` MCP tool. One cache for all three
 * surfaces, because the 5-minute TTL exists to protect vendor rate limits and a
 * second entry point that bypassed it would defeat that.
 */
export async function getUsageSnapshot(force = false, providerIds?: Iterable<string>, opts: { allowStale?: boolean } = {}): Promise<UsagePayload> {
  return projectUsage(await usage(force, opts.allowStale === true), providerIds);
}

/**
 * M-4863 (#5607): read-only lookup of a provider's cached reset time (epoch ms) from the in-memory usage cache.
 * Never triggers a vendor read or disk I/O. Ignores `resetKind === "expiry"` (bonus-credit expiry is not a reset).
 * When one or more windows are exhausted (≥ 100% or used ≥ limit), returns the latest exhausted reset time so the
 * account is not reported reset while a longer window is still full; otherwise returns the highest-used window's reset.
 */
export function cachedAccountResetAt(providerId: string): number | null {
  const row = cache?.payload.providers.find(p => p.id === providerId);
  if (!row?.metrics?.length) return null;
  let exhaustedMax: number | null = null;
  let bestScore = -1;
  let bestNonModel = false;
  let bestReset: number | null = null;
  for (const m of row.metrics) {
    if (m.resetKind === "expiry" || typeof m.resetsAt !== "string") continue;
    const ms = Date.parse(m.resetsAt);
    if (!Number.isFinite(ms)) continue;
    const ratio = m.type === "percent" && typeof m.used === "number"
      ? m.used / 100
      : m.type === "dollars" && typeof m.used === "number" && typeof m.limit === "number" && m.limit > 0
        ? m.used / m.limit
        : -1;
    if (ratio >= 1) {
      exhaustedMax = exhaustedMax === null ? ms : Math.max(exhaustedMax, ms);
    } else if (ratio >= 0) {
      const nonModel = m.scope !== "model";
      if (ratio > bestScore || (ratio === bestScore && nonModel && !bestNonModel)) {
        bestScore = ratio;
        bestNonModel = nonModel;
        bestReset = ms;
      }
    } else if (bestReset === null) {
      bestReset = ms;
    }
  }
  return exhaustedMax ?? bestReset;
}

function currentRows(snapshot: UsagePayload, panel = false): UsagePayload {
  const providers = snapshot.providers.filter(currentReading);
  if (providers.length === snapshot.providers.length) return snapshot;
  if (!panel) return { ...snapshot, providers };

  // Only the panel needs positions. Recheck inventory on a gap and run
  // reconstructed empty cards through the usual visibility filters.
  const valid = new Set(providers);
  const cards = unavailableUsageCards(new Set(snapshot.providers.filter(p => !valid.has(p)).map(p => p.id)));
  return { ...snapshot, providers: snapshot.providers.flatMap(p => valid.has(p) ? p : cards.get(p.id) ?? []) };
}

function projectUsage(snapshot: UsagePayload, providerIds?: Iterable<string>, { adminPanel = false, panel = false } = {}): UsagePayload {
  const payload = withCapacity(filterUsageProviders(reageStale(currentRows(snapshot, panel), Date.now()), providerIds, { hostLogins: true, adminPanel }));
  return {...payload,providers:payload.providers.map(p => redactManagedClaudeUsage(p))};
}

/** Refresh only a visible login. A partial read cannot advance the snapshot clock or
 * record observations for other accounts. Serialize against the ordinary vendor round. */
export async function refreshUsageAccount(
  id: string, active: () => Iterable<string>, current: () => boolean,
  beforeRead?: (row: ProviderUsage, current: () => boolean) => Promise<boolean | "renewed" | "skip-status">,
  adminPanel = false,
): Promise<{ row: ProviderUsage; retryAfterSec?: number; inProgress?: true; updated?: true; failed?: true } | null> {
  const pressedAt = Date.now();
  while (accountRead || inflight) await (accountRead ?? inflight!.promise);
  if (!cache) return null;
  let snapshot = cache;
  const reply = id === "muse";
  const owns = (candidate = snapshot) => {
    configKeyMemo = null;
    return current() && candidate === cache && sameOwner(snapshot.owner, candidate.owner) && sameOwner(snapshot.owner,
      { configKey: usageConfigKey(), museRevision: reply ? snapshot.owner.museRevision : museUsageRevision() });
  };
  if (!owns()) return null;
  const visible = (candidate = snapshot) => projectUsage(candidate.payload, active(), { adminPanel }).providers.find(p => p.id === id);
  const row = visible();
  if (!row) return null;
  // Projection has already checked the live binding and scanned the status lines.
  if (row.recordOnly) return { row: measured(row, new Date(pressedAt).toISOString(), new Date().toISOString()) };
  const now = Date.now();
  clearElapsed(now);
  const retryEnd = () => serviceRetryEnd(id);
  const floorEnd = () => (batchForcedAt.get(id) ?? -Infinity) + FORCE_FLOOR_MS;
  const limited = (row: ProviderUsage, attempted = false) => {
    const end = Math.max(floorEnd(), (accountForcedAt.get(id) ?? -Infinity) + FORCE_FLOOR_MS, retryEnd());
    if (!attempted) usageWait(id, retryEnd() > now ? "backoff" : "cooldown", end);
    // A 429 after a real read is distinct from waiting without a read.
    const answer = attempted && row.read ? { ...row, read: { ...row.read, reason: "rate" as const, retryAt: new Date(end).toISOString() } }
      : deferred(row, pressedAt, end, retryEnd() > Date.now());
    return { row: answer,
      retryAfterSec: Math.max(1, Math.ceil((end - Date.now()) / 1000)) };
  };
  const waitUntil = floorEnd();
  if (preparingAccounts.has(id)) return { row: deferred(row, pressedAt), inProgress: true };
  if (accountForcedAt.has(id) || retryEnd() > now) return limited(row);
  // A forced full read throttles meter GETs. It didn't perform the user's
  // explicit renewal, so allow that step and wait out the floor outside the slot.
  if (now < waitUntil && !beforeRead) return limited(row);
  if (!reply && now >= waitUntil) accountForcedAt.set(id, now);
  // A slow sign-in check reserves only its account. Cached reads and other
  // vendors can proceed until we actually need the shared provider slot.
  let checked = false;
  if (beforeRead && !reply) {
    preparingAccounts.add(id);
    try {
      // A poll during status can replace the object without changing who
      // owns the row. Check the live session and latest visibility before fallback.
      const outcome = await beforeRead(row, () => {
        const latest = cache;
        return !!latest && owns(latest) && !!visible(latest);
      });
      checked = !!outcome;
      if (now < waitUntil && checked && outcome !== "skip-status") {
        accountForcedAt.set(id, Date.now());
        const remaining = waitUntil - Date.now();
        if (outcome === "renewed" && remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
      }
      // A full round or another account read may have started during renewal.
      while (accountRead || inflight) await (accountRead ?? inflight!.promise);
      // A background round can have read this account before the new grant
      // landed. Only a completed renewal may rejoin its replacement snapshot.
      if (outcome === "renewed" && cache && sameOwner(snapshot.owner, cache.owner)) snapshot = cache;
      if (!owns()) return null;
      const latest = visible();
      if (!latest) return null;
      if ((now < waitUntil && outcome !== "renewed") || Date.now() < floorEnd() || retryEnd() > Date.now()) return limited(latest);
    } finally {
      preparingAccounts.delete(id);
    }
    accountForcedAt.set(id, Date.now());
  }
  // #5714: this press's read failed and the row kept its last numbers (quietly or marked): say so briefly, no error card.
  let failedRead = false;
  const read = Promise.resolve().then(async () => {
    if (!owns() || !visible()) return;
    const result = await withUsageCause("row", () => fetchAllUsage(undefined, id, checked, undefined, { includeIdleDefaults: adminPanel && id === "kiro" }));
    if (!owns()) return;
    if (!result.providers.every(currentReading)) return;
    const receipt = result.providers[0]?.read;
    if (receipt) {
      receipt.requestedAt = new Date(pressedAt).toISOString();
      if (receipt.result === "unchanged" && receipt.recordedAt && Date.parse(receipt.recordedAt) > pressedAt) receipt.result = "record";
    }
    const [fresh] = withStaleFallback(result).providers;
    if (result.providers.length && (!fresh || !currentReading(fresh))) return;
    failedRead = !!fresh && fresh.stale === true && fresh.metrics.length > 0;
    snapshot.pending.delete(id);
    snapshot.payload = { ...snapshot.payload, providers: snapshot.payload.providers.flatMap(p =>
      p.id !== id ? [p] : fresh ? [fresh] : []) };
  });
  trackAccountRead(read);
  await read;
  const final = owns() && visible();
  if (!final) return null;
  const completedAt = Date.now();
  if (retryEnd() > completedAt) return limited(final, true);
  // A statusline can be served again on a successful read. Its own observation
  // clock wins. Only a direct meter response can use the fetch completion time.
  const observed = final.observedAt === undefined ? completedAt : Date.parse(final.observedAt);
  const updated = final.status === "ok" && final.metrics.length > 0 && !final.stale && !final.transient
    && observed > pressedAt && observed <= completedAt;
  return updated ? { row: final, updated: true } : failedRead ? { row: final, failed: true } : { row: final };
}

// ── #3066 §1: the measured capacity of each weekly quota, attached when served (never cached or persisted) ──
/** A weekly metric's measured 100%, as served: the numbers, and its lines in words (text + key, like a metric's note). */
export interface UsageCapacity {
  status: "ok" | "not_enough";
  deltaPct: number;
  windows?: number;
  basis?: CapacityBasis;
  median?: number;
  low?: number;
  high?: number;
  /** All tokens at 100% (median), beside an API-equivalent line. */
  tokens?: number;
  bestFit?: CapacityBasis | null;
  mixed?: boolean;
  line: { text: string; i18n: UsageI18nRef };
  notes: Array<{ text: string; i18n: UsageI18nRef }>;
}
/** Published by the fleet (FleetManager.refreshCapacity): the estimate for a provider's metric, read synchronously. */
let capacityLookup: ((provider: string, metric: string) => CapacityEstimate | null) | null = null;
export function setCapacityLookup(fn: ((provider: string, metric: string) => CapacityEstimate | null) | null): void { capacityLookup = fn; }

const money0 = (n: number): string => `$${n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2)}`;
export const compactTokens = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));
const ref = (key: string, args: Array<string | number>): UsageI18nRef => ({ key: key as UsageI18nRef["key"], args });
const fill = (text: string, args: Array<string | number>): string => args.reduce<string>((s, a, i) => s.split(`{${i}}`).join(String(a)), text);

/**
 * The words for an estimate (English text; the page shows its own language from the key). Null when an "ok" estimate
 * has no basis (Prism #3073 P1: estimateCapacity never makes one, but a read must not fail on it).
 */
export function capacityText(est: CapacityEstimate): UsageCapacity | null {
  const onlyAgend = { text: "Counts only this fleet's agents; use of the same account elsewhere makes this low.", i18n: ref("usage.capacity.only_agend", []) };
  if (est.status === "not_enough") {
    const args = [est.deltaPct];
    return { status: "not_enough", deltaPct: est.deltaPct, line: { text: fill("Not enough usage yet to measure 100% (Δ {0}% of 10%)", args), i18n: ref("usage.capacity.not_enough", args) }, notes: [onlyAgend] };
  }
  const api = est.bases.api, tokensBasis = est.bases.all ?? est.bases.output;
  if (!api && !tokensBasis) return null;
  const basis: CapacityBasis = api ? "api" : est.bases.all ? "all" : "output";
  const chosen = est.bases[basis]!;
  let line: { text: string; i18n: UsageI18nRef };
  if (api && est.bases.all) {
    const args = [money0(api.median), money0(api.low), money0(api.high), compactTokens(est.bases.all.median), api.windows];
    line = { text: fill("100% ≈ {0} ({1}–{2}) · ≈ {3} tokens · from {4} weeks", args), i18n: ref("usage.capacity.line", args) };
  } else {
    const args = [compactTokens(chosen.median), compactTokens(chosen.low), compactTokens(chosen.high), chosen.windows];
    line = { text: fill("100% ≈ {0} tokens ({1}–{2}) · from {3} weeks", args), i18n: ref("usage.capacity.line_tokens", args) };
  }
  const notes = [onlyAgend];
  const fit = est.bestFit ? est.bases[est.bestFit] : undefined;
  if (est.bestFit && fit && fit.cv !== null) {
    const args = [Math.round(fit.cv * 100), fit.windows];
    const sentence = { api: "API-equivalent fits best: ±{0}% across {1} weeks", output: "Output tokens fit best: ±{0}% across {1} weeks", all: "All tokens fit best: ±{0}% across {1} weeks" }[est.bestFit];
    notes.push({ text: fill(sentence, args), i18n: ref(`usage.capacity.best_fit_${est.bestFit}`, args) });
  }
  if (est.mixed) notes.push({ text: "Bases disagree — possibly used outside this fleet", i18n: ref("usage.capacity.mixed", []) });
  return { status: "ok", deltaPct: est.deltaPct, windows: chosen.windows, basis, median: chosen.median, low: chosen.low, high: chosen.high,
    ...(api && est.bases.all ? { tokens: est.bases.all.median } : {}), bestFit: est.bestFit, mixed: est.mixed, line, notes };
}

/** Each weekly percent metric with an estimate gets `capacity` — on copies: the cached payload stays as read. */
function withCapacity(payload: UsagePayload): UsagePayload {
  const look = capacityLookup;
  if (!look) return payload;
  let any = false;
  const providers = payload.providers.map((p) => {
    if (p.status !== "ok") return p;
    let changed = false;
    const metrics = p.metrics.map((m) => {
      if (m.type !== "percent" || typeof m.windowMs !== "number" || m.windowMs < 24 * 3_600_000) return m;
      let capacity: UsageCapacity | null = null;
      try { const est = look(p.id, m.label); capacity = est ? capacityText(est) : null; } catch { capacity = null; }
      if (!capacity) return m;                       // an estimate that cannot be put in words never fails the read
      changed = true;
      return { ...m, capacity };
    });
    if (!changed) return p;
    any = true;
    return { ...p, metrics };
  });
  return any ? { ...payload, providers } : payload;
}

/**
 * Last known numbers age while they are served (Prism #2257 P2): a snapshot is reused for minutes, and a window may
 * reset in between. Every read re-marks a stale row's metrics against now — the cached snapshot itself is left as it
 * is (ageMetric is idempotent), and nothing is fetched for it.
 */
function reageStale(payload: UsagePayload, now: number): UsagePayload {
  if (!payload.providers.some(p => p.stale && p.cachedAt)) return payload;
  return { ...payload, providers: payload.providers.map(p => {
    if (!p.stale || !p.cachedAt) return p;
    const row = { ...p, metrics: p.metrics.map(m => ageMetric(m, now)) };
    // #5714: a row kept quiet when it was read is marked once its window has passed, even served from the same snapshot.
    if (row.quietFailure && !quietNow(row.id)) delete row.quietFailure;
    return row;
  }) };
}

/**
 * Render a usage payload as one compact chat message.
 *
 * Plain text on purpose: it is sent through adapter.sendText with no parse mode,
 * so any markup would be shown literally. One line per provider; errors and
 * missing credentials say so inline rather than being silently omitted — "Codex:
 * not logged in" is information, an absent row is a question.
 */
export function formatUsageSummary(payload: UsagePayload): string {
  const lines: string[] = [`📊 ${t("usage.title_plain")}`];
  if (payload.providers.length === 0) {
    lines.push(t("usage.empty_active"));
  }
  for (const provider of payload.providers) {
    const name = provider.plan ? `${usageRowName(provider)} (${provider.plan})` : usageRowName(provider);
    if (provider.status === "no-credentials") {
      lines.push(`· ${name}: ${t("usage.not_logged_in")}`);
      continue;
    }
    if (provider.status === "error") {
      lines.push(`· ${name}: ⚠️ ${usageText(provider.error ?? t("usage.error_fallback"), provider.errorI18n)}`);
      continue;
    }
    if (provider.unlimited) {
      lines.push(`· ${name}: ${t("usage.value.unlimited")}`);
      continue;
    }
    const parts = provider.metrics.filter(m => isVisibleUsageMetric(m, provider)).map(formatMetric).filter(Boolean);
    const marked = usageStaleText(provider);
    // #5714: a quiet failure's hint is the failure's; it is not shown either.
    const staleness = marked ? ` (${marked})` : provider.hint && !provider.quietFailure ? ` (${usageText(provider.hint, provider.hintI18n)})` : "";
    lines.push(`· ${name}: ${parts.length ? parts.join(" | ") : t("usage.no_data")}${staleness}`);
  }
  return lines.join("\n");
}

/**
 * Render the compact, public Discord activity line for the current usage
 * snapshot.  Percentage metrics and explicit non-metered entitlements are
 * surfaced; raw provider errors and hints are intentionally not copied into a
 * public presence (they may contain URLs or account-specific detail).
 * Error/expired and missing-login states remain omitted instead of displaying
 * a stale percentage.
 *
 * Discord limits activity names to 128 Unicode code points.  Keep the leading
 * lightning marker and truncate complete code points so a long profile name or
 * many credential profiles cannot make the update fail.
 */
/**
 * Compact locale-neutral `XdYh` reset countdown for the activity line. Same
 * resetsAt countdown as usageResetText, without window names or reset verbs —
 * the activity line must read identically in every locale.
 */
function activityCountdown(resetsAt?: string | null): string {
  if (!resetsAt) return "";
  const at = new Date(resetsAt);
  if (Number.isNaN(at.getTime())) return "";
  const remainingMs = at.getTime() - Date.now();
  if (remainingMs <= 0) return "";
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  return `${days}d${hours}h`;
}

export function formatDiscordUsageActivity(payload: UsagePayload): string {
  // The scoped payload contains all providers owned by this adapter, including
  // rows that are currently unavailable. Use logical provider ids (profile
  // suffixes such as codex:work still count as the Codex backend) so a single
  // backend can afford a useful reset countdown without leaking it into a
  // crowded multi-backend activity line.
  const backendIds = new Set(payload.providers.map(provider => provider.id.split(":", 1)[0]));
  const singleBackend = backendIds.size === 1;
  const rows = payload.providers.flatMap((provider, index) => {
    const name = provider.name.trim() || provider.id;
    // Presence is a compact live signal, not a diagnostic surface.  Missing
    // credentials, provider errors, and rows without a percentage are omitted
    // entirely, except for explicit unlimited entitlements below; the full
    // /usage output retains other actionable details.
    if (provider.status !== "ok") return [];
    if (provider.unlimited) {
      return [{ text: `${name} ${t("usage.value.unlimited")}`, stale: false, index }];
    }
    // A stale-while-rate-limited row has the old metrics but says so in its
    // hint.  Do not turn an old number into a falsely live presence.
    const percent = provider.metrics
      .filter(m => isVisibleUsageMetric(m, provider))
      .filter(metric => metric.type === "percent" && typeof metric.used === "number")
      .sort((a, b) => Number(/weekly/i.test(b.label)) - Number(/weekly/i.test(a.label)))[0];
    if (!percent) return [];
    // #5714: a quiet failure shows its numbers as before.
    const stale = !provider.quietFailure && (provider.stale === true || /^cached\s+/i.test(provider.hint ?? ""));
    if (stale) return [{ text: `${name}: stale`, stale: true, index }];
    // A glance, not a report: `<Backend> <pct>%` plus a compact `(<XdYh>)`
    // countdown for a single backend, entries joined by ` | ` for several. No
    // window names, no reset verbs — the /usage output keeps the long form.
    const countdown = singleBackend ? activityCountdown(percent.resetsAt) : "";
    return [{ text: `${name} ${Math.round(percent.used ?? 0)}%${countdown ? ` (${countdown})` : ""}`, stale: false, index }];
  });
  rows.sort((a, b) => Number(a.stale) - Number(b.stale) || a.index - b.index);
  if (rows.length === 0) return "⚡ Usage unavailable";

  // Keep complete provider entries whenever possible.  Provider/profile names
  // are bounded by config validation, so an individual entry fits; truncation
  // only drops later entries and never exposes a half-written percentage.
  const prefix = "⚡ ";
  const kept: string[] = [];
  let truncated = false;
  for (const row of rows) {
    const candidate = `${prefix}${kept.concat(row.text).join(" | ")}`;
    if (Array.from(candidate).length + 1 > 128) {
      truncated = true;
      break;
    }
    kept.push(row.text);
  }
  if (kept.length === 0) return "⚡ Usage unavailable";
  const body = `${prefix}${kept.join(" | ")}`;
  return truncated ? `${body}…` : body;
}

function formatMetric(m: UsageMetric): string {
  const label = usageText(m.label, m.labelI18n);
  if (m.resetPassed) return `${label} ${usageResetSinceText(m.resetsAt)}`;
  const note = m.note ? usageText(m.note, m.noteI18n) : "";
  switch (m.type) {
    case "percent":
      return `${label} ${Math.round(m.used ?? 0)}%${resetSuffix(m.resetsAt)}${note ? ` (${note})` : ""}`;
    case "dollars": {
      const used = `$${(m.used ?? 0).toFixed(2)}`;
      return m.limit ? `${label} ${used}/$${m.limit.toFixed(2)}` : `${label} ${used}`;
    }
    case "count": {
      const unit = m.unit ? usageText(m.unit, m.unitI18n) : "";
      return `${label} ${m.value ?? "?"}${unit ? ` ${unit}` : ""}${note ? ` (${note})` : ""}${expirySuffix(m.expiresAt)}`;
    }
    case "text": {
      const value = m.value != null ? usageText(String(m.value), m.valueI18n) : null;
      return value != null ? `${label} ${value}${note ? ` (${note})` : ""}` : "";
    }
  }
}

function expirySuffix(expiresAt?: string | null): string {
  const text = usageExpiryText(expiresAt);
  return text ? ` · ${text}` : "";
}

function resetSuffix(resetsAt?: string | null): string {
  const text = usageResetText(resetsAt);
  return text ? ` (${text})` : "";
}

export { USAGE_KEYS_GENERATION, usageKeysGeneration } from "./key-generation.js";
function metricKnownTo(m: UsageMetric, generation: number): boolean {
  return usageRefKnownTo(m.labelI18n, generation) && usageRefKnownTo(m.pool?.labelI18n, generation);
}
function metricForKeys(m: UsageMetric, generation: number): UsageMetric {
  if (metricKnownTo(m, generation)) return m;
  const { labelI18n, pool, ...rest } = m;
  return {
    ...rest,
    ...(usageRefKnownTo(labelI18n, generation) && labelI18n ? { labelI18n } : {}),
    ...(pool ? { pool: usageRefKnownTo(pool.labelI18n, generation) ? pool : { label: pool.label } } : {}),
  };
}
/** The payload as a page of `generation` reads it: provider- and metric-level references it has no text for are dropped (a copy). */
export function usagePayloadForKeys<T extends { providers: ProviderUsage[] }>(payload: T, generation: number): T {
  if (generation >= USAGE_KEYS_GENERATION) return payload;
  const rowKnown = (p: ProviderUsage) =>
    usageRefKnownTo(p.errorI18n, generation) && usageRefKnownTo(p.hintI18n, generation) && p.metrics.every(m => metricKnownTo(m, generation));
  if (payload.providers.every(rowKnown)) return payload;
  return {
    ...payload,
    providers: payload.providers.map(p => {
      if (rowKnown(p)) return p;
      const { errorI18n, hintI18n, metrics, ...rest } = p;
      return {
        ...rest,
        metrics: metrics.every(m => metricKnownTo(m, generation)) ? metrics : metrics.map(m => metricForKeys(m, generation)),
        ...(usageRefKnownTo(errorI18n, generation) && errorI18n ? { errorI18n } : {}),
        ...(usageRefKnownTo(hintI18n, generation) && hintI18n ? { hintI18n } : {}),
      };
    }),
  };
}
/** True if the path belongs to the usage feature (so the caller can skip the
 * global web-token gate and let this module answer, like isViewPath). */
export function isUsagePath(path: string): boolean {
  return path === "/api/ai-usage";
}

/** #2855: whether this read forces a refresh — asked for, and not a guest's (it reads the snapshot the fleet keeps, which
 * is refreshed behind it as for anyone). */
export function usageForce(req: IncomingMessage, url: URL): boolean { return url.searchParams.has("force") && !guestRequestOf(req); }

/**
 * Handle a usage API request. Returns true if the request was ours (and has
 * been answered), false otherwise.
 */
export function handleUsageRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: UsageApiContext,
): boolean {
  if (!isUsagePath(url.pathname)) return false;

  if (ctx.fleetConfig?.web?.usage_panel === false) {
    json(res, 404, { error: "usage panel disabled" });
    return true;
  }
  if ((req.method ?? "GET") !== "GET") {
    json(res, 405, { error: "method not allowed" });
    return true;
  }

  // #1585: the panel opens from the last snapshot at once (refreshing behind it); never a browser or proxy cache — the
  // snapshot lives in this process, behind the same gate as every read, and goes when a request may not see it.
  usage(usageForce(req, url), true)
    .then(snapshot => {
      const active = ctx.getActiveUsageProviderIds?.();
      const payload = projectUsage(snapshot, active, { panel: true });
      // Managed redaction rebuilds empty and statusline rows. Apply the
      // session-only renewal warning last, outside the shared snapshot.
      const safe = payload.providers.filter(currentReading);
      // Check session authority after the await. Guest links always retain the ordinary projection.
      const providers = guestRequestOf(req) ? safe : ctx.accountUsageForPanel?.(req, url, safe,
        () => projectUsage(snapshot, active, { panel: true, adminPanel: true }).providers) ?? safe;
      json(res, 200, usagePayloadForKeys({ ...payload, providers }, usageKeysGeneration(url)));
    })
    .catch(err => {
      ctx.logger.debug({ err }, "ai-usage fetch failed");
      json(res, 500, { error: String((err as Error)?.message ?? err) });
    });
  return true;
}
