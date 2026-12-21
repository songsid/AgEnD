/**
 * Claude rate limits read from what the CLI already knows.
 *
 * Every claude-code instance writes `statusline.json` on each turn, and that
 * file carries the same 5-hour and weekly percentages the usage API returns:
 *
 *   "rate_limits": {
 *     "five_hour": { "used_percentage": 29, "resets_at": 1785669000 },
 *     "seven_day": { "used_percentage": 22, "resets_at": 1786147200 }
 *   }
 *
 * (`resets_at` is epoch **seconds** in the real files; the parser below also
 * accepts milliseconds and ISO strings so a format change is not an outage.)
 *
 * This source costs no token and no API call. When it is present, though, is
 * decided entirely by the CLI, and reading its 2.1.220 binary pins that down:
 * the statusline payload includes `rate_limits` only when the CLI's own cache
 * of the `anthropic-ratelimit-unified-{5h,7d}-*` response headers is non-empty,
 * and that cache is cleared unless the session is first-party Anthropic
 * (not Bedrock/Vertex) and authenticating with an OAuth token carrying the
 * `user:inference` scope. So:
 *
 * - interactive `/login` and `CLAUDE_CODE_OAUTH_TOKEN` (incl. `setup-token`)
 *   both qualify — the env-token path defaults its scopes to exactly
 *   `["user:inference"]`;
 * - a plain `ANTHROPIC_API_KEY` login does NOT, and never writes the field;
 * - it is also absent until the process has received its first API response,
 *   so a freshly started or idle instance has no reading yet.
 *
 * What it never carries is the plan name, the per-model weekly windows, which
 * window is currently binding, or extra-usage credits; only the API has those.
 *
 * Merge rule across instances: **the freshest file wins.** Every instance on
 * one subscription shares one account (a credential profile is a subscription
 * of its own, #1699 — the caller says which), so they observe the same counter;
 * when two readings disagree the newer one is simply the more recent
 * observation. Taking the maximum instead would be wrong precisely when it
 * matters — a pre-reset 95% from an hour ago would drown out a fresh 4%.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { getAgendHome } from "../paths.js";

/** Older than this and we would rather say nothing — see isFresh below. */
export const STATUSLINE_MAX_AGE_MS = 60 * 60_000;

export interface StatuslineWindow {
  usedPercent: number;
  /** Epoch ms, or null when the file has no usable reset time. */
  resetsAtMs: number | null;
}

export interface StatuslineRateLimits {
  fiveHour: StatuslineWindow | null;
  sevenDay: StatuslineWindow | null;
  /** Which instance the reading came from — shown when the data is not fresh. */
  instance: string;
  /** When that instance last wrote the file. */
  observedAtMs: number;
  /** Where claude said the conversation is (#1699: under a credential profile's own config dir for a profile). */
  transcriptPath: string | null;
  /** M-4084: the AgEnD launch that wrote it (`_agendLaunchId`, from AGEND_CLAUDE_LAUNCH_ID), or null. */
  launchId?: string | null;
}

/** A statusline window's `resets_at` as epoch ms, or null when it has no usable reset time. */
export function statuslineResetsAtMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Seconds in practice; tolerate milliseconds so a format change is not an outage.
    return Math.abs(value) < 1e10 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value).getTime();
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function parseWindow(raw: unknown, now: number): StatuslineWindow | null {
  const w = raw as { used_percentage?: unknown; resets_at?: unknown } | undefined;
  if (typeof w?.used_percentage !== "number" || !Number.isFinite(w.used_percentage)) return null;

  const resetsAtMs = statuslineResetsAtMs(w.resets_at);

  // A window whose reset time has passed has rolled over: the percentage in the
  // file describes a window that no longer exists. Reporting it would show a
  // scary 95% for a quota that is actually empty.
  if (resetsAtMs !== null && resetsAtMs <= now) return null;

  return { usedPercent: w.used_percentage, resetsAtMs };
}

function readOne(dir: string, name: string, now: number): StatuslineRateLimits | null {
  const file = join(dir, name, "statusline.json");
  let observedAtMs: number;
  let raw: string;
  try {
    observedAtMs = statSync(file).mtimeMs;
    raw = readFileSync(file, "utf-8");
  } catch {
    return null; // no statusline: not a claude-code instance, or it never ran
  }

  let parsed: { rate_limits?: unknown; transcript_path?: unknown; _agendLaunchId?: unknown };
  try { parsed = JSON.parse(raw) as { rate_limits?: unknown; transcript_path?: unknown; _agendLaunchId?: unknown }; } catch { return null; }

  // The CLI writes this file mid-turn, so a truncated read is normal, not a bug.
  const rl = parsed.rate_limits as { five_hour?: unknown; seven_day?: unknown } | undefined;
  if (!rl) return null;

  const fiveHour = parseWindow(rl.five_hour, now);
  const sevenDay = parseWindow(rl.seven_day, now);
  if (!fiveHour && !sevenDay) return null;

  const transcriptPath = typeof parsed.transcript_path === "string" && parsed.transcript_path ? parsed.transcript_path : null;
  const launchId = typeof parsed._agendLaunchId === "string" && parsed._agendLaunchId ? parsed._agendLaunchId : null;
  return { fiveHour, sevenDay, instance: name, observedAtMs, transcriptPath, launchId };
}

/**
 * The most recent rate-limit reading any claude-code instance has written, or
 * null when no instance has one worth using. `from` keeps only the readings of
 * one subscription (#1699): it is asked where each reading's conversation is —
 * a credential profile's instances write under that profile's own config dir.
 */
export function readStatuslineRateLimits(
  agendHome: string = getAgendHome(),
  now: number = Date.now(),
  from?: (transcriptPath: string | null) => boolean,
): StatuslineRateLimits | null {
  const instancesDir = join(agendHome, "instances");
  let names: string[];
  try {
    names = readdirSync(instancesDir);
  } catch {
    return null;
  }

  let best: StatuslineRateLimits | null = null;
  for (const name of names) {
    const reading = readOne(instancesDir, name, now);
    if (!reading) continue;
    // Too old to trust: the window may have reset since, and an over-report is
    // the failure that makes people stop believing the panel.
    if (now - reading.observedAtMs > STATUSLINE_MAX_AGE_MS) continue;
    if (from && !from(reading.transcriptPath)) continue;
    if (!best || reading.observedAtMs > best.observedAtMs) best = reading;
  }
  return best;
}

/** M-4084: how old a setup-token profile's reading may be. Its agents are often idle for hours; each window that reset since is dropped. */
export const TOKEN_STATUSLINE_MAX_AGE_MS = 24 * 60 * 60_000;

/** The saved setup-token a reading must have been written under: the vault record's identity, never its value. */
export interface TokenBinding { profile: string | null; id: string; revision: number; profileHome: string }

/**
 * M-4084: the 5-hour and weekly limits of a Claude profile signed in by setup-token, from its own agents' statuslines. The
 * usage API needs a scope such a token lacks; the CLI writes the same windows on every reply. A reading counts only when it
 * is provably this token's: written by an AgEnD launch whose launch spec (`claude-credential-*.json` in the same instance
 * folder: references only, no credential value) is bound to this profile's current record (id and revision), with its
 * conversation under the profile's own `projects/`. Freshest wins; up to 24 hours old.
 */
export function readTokenStatuslineRateLimits(binding: TokenBinding, agendHome: string = getAgendHome(), now: number = Date.now()): StatuslineRateLimits | null {
  const instancesDir = join(agendHome, "instances");
  let names: string[];
  try { names = readdirSync(instancesDir); } catch { return null; }
  const projects = join(binding.profileHome, "projects");
  const under = (path: string) => { const r = relative(projects, path); return !!r && !r.startsWith("..") && !isAbsolute(r); };
  let best: StatuslineRateLimits | null = null;
  for (const name of names) {
    const reading = readOne(instancesDir, name, now);
    if (!reading?.launchId || !reading.transcriptPath || !under(reading.transcriptPath)) continue;
    if (now - reading.observedAtMs > TOKEN_STATUSLINE_MAX_AGE_MS) continue;
    if (best && reading.observedAtMs <= best.observedAtMs) continue;
    if (!launchBoundTo(join(instancesDir, name), reading.launchId, binding)) continue;
    best = reading;
  }
  return best;
}

/** Launch specs to look at per instance: the newest ones (old specs pile up across wakes and respawns; #4730 review). */
const LAUNCH_SPECS_CHECKED = 64;

function launchBoundTo(instanceDir: string, launchId: string, binding: TokenBinding): boolean {
  const specs: Array<{ path: string; mtimeMs: number; size: number }> = [];
  try {
    for (const f of readdirSync(instanceDir)) {
      if (!/^claude-credential-[0-9a-f-]{36}\.json$/.test(f)) continue;
      const path = join(instanceDir, f);
      try { const st = statSync(path); specs.push({ path, mtimeMs: st.mtimeMs, size: st.size }); } catch { /* gone */ }
    }
  } catch { return false; }
  // readdir order is not age (ext4 hashes it): the running launch's spec is the newest, so rank by mtime before the cap.
  specs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { path, size } of specs.slice(0, LAUNCH_SPECS_CHECKED)) {
    try {
      if (size > 65536) continue;
      const spec = JSON.parse(readFileSync(path, "utf8")) as { binding?: { profile?: unknown; id?: unknown; revision?: unknown; kind?: unknown }; env?: Record<string, unknown> };
      if (spec.env?.AGEND_CLAUDE_LAUNCH_ID !== launchId) continue;
      const b = spec.binding;
      return !!b && b.kind === "setup-token" && b.profile === binding.profile && b.id === binding.id && b.revision === binding.revision;
    } catch { /* unreadable: not proof */ }
  }
  return false;
}
