/**
 * S-252 (M-3770 2.5): the readiness check `agend update`'s Phase 1/2 selection reads.
 *
 * P2 ("this home's fleet is this process") and P3 ("a service manager started this process") judge the process that
 * runs them. Run inside `agend update` they judged the updater itself — P2 was always unknown-owner (a stop), so Phase
 * 2 could never be selected from a terminal, a card or the web (found by the scratch rig). So:
 * - a fleet runs on this home (fleet.lock's holder is alive, role fleet): the FLEET answers, from its own process, over
 *   its local HTTP port with the host's header token (GET /update/preflight?target=<exact version>);
 * - no fleet runs (no record, or its holder is gone): this process asks itself, P2 and P3 judging "no fleet";
 * - anything else (an update or recovery holds fleet.lock, the fleet doesn't answer): no readiness result — selection
 *   keeps today's updater, and says why.
 */
import { timingSafeEqual } from "node:crypto";
import type { UpdatePreflight } from "./update-readiness.js";

/** An exact version (never a dist-tag): what the route accepts and what `agend update` asks for. */
export const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface SelectionPreflightDeps {
  /** fleet.lock's record (null: none or unreadable). */
  readLock(): { pid: number; role?: string } | null;
  alive(pid: number): boolean;
  /** The running fleet's answer, or null when it gave none. */
  askFleet(target: string): Promise<UpdatePreflight | null>;
  /** This process's own run, with no fleet on this home. */
  runLocal(opts: { target: string; noFleet: true }): Promise<UpdatePreflight>;
}

export type SelectionPreflight =
  | { source: "fleet" | "no-fleet"; preflight: UpdatePreflight }
  | { source: "none"; reason: string };

export async function selectionPreflight(target: string, d: SelectionPreflightDeps): Promise<SelectionPreflight> {
  const rec = d.readLock();
  if (!rec || !d.alive(rec.pid)) return { source: "no-fleet", preflight: await d.runLocal({ target, noFleet: true }) };
  if ((rec.role ?? "fleet") !== "fleet") return { source: "none", reason: `fleet.lock is held by ${rec.role} (pid ${rec.pid})` };
  const answer = await d.askFleet(target);
  return answer ? { source: "fleet", preflight: answer } : { source: "none", reason: `the running fleet (pid ${rec.pid}) didn't answer the readiness check` };
}

/** The class selection reads: a missing result is a stop (today's updater runs). */
export function selectionClass(r: SelectionPreflight): UpdatePreflight["class"] {
  return r.source === "none" ? "stop" : r.preflight.class;
}

/**
 * Ask the fleet on `port`. The token goes in the header only (never the URL); so does `launchKey`, the key a fleet hands
 * the updater it launched (AGEND_UPDATE_LAUNCH_KEY), so its own launch marker is not read as another update. Any failure — refused, a timeout, not 200,
 * a body that isn't a preflight — is no answer. The bound covers the fleet's own run (its npm ping is bounded at 90 s).
 */
export async function askFleetPreflight(port: number, token: string, target: string,
  fetchImpl: typeof fetch = fetch, timeoutMs = 120_000, launchKey?: string): Promise<UpdatePreflight | null> {
  if (!EXACT_VERSION.test(target) || !token) return null;
  try {
    const resp = await fetchImpl(`http://127.0.0.1:${port}/update/preflight?target=${encodeURIComponent(target)}`, {
      headers: { "X-Agend-Token": token, ...(launchKey ? { "X-Agend-Update-Launch": launchKey } : {}) }, signal: AbortSignal.timeout(timeoutMs),
    });
    if (resp.status !== 200) return null;
    const body = await resp.json() as { preflight?: Partial<UpdatePreflight> };
    const p = body?.preflight;
    return p && typeof p.class === "string" && Array.isArray(p.checks) ? p as UpdatePreflight : null;
  } catch {
    return null;
  }
}

/**
 * The fleet side's rules for GET /update/preflight: the host's header token only (the credential a local `agend
 * update` has — never a browser session, never the public link's gateway), and an exact target version.
 */
export function updatePreflightRequest(via: "session" | "header-token" | null, throughGateway: boolean, url: URL):
  { ok: true; target: string } | { ok: false; status: 400 | 403; error: string } {
  if (via !== "header-token" || throughGateway) return { ok: false, status: 403, error: "the host's token is required" };
  const target = url.searchParams.get("target") ?? "";
  if (!EXACT_VERSION.test(target)) return { ok: false, status: 400, error: "target must be an exact version" };
  return { ok: true, target };
}

/** The fleet's record of the updater it launched last (S-252, Prism #4854). */
export interface OwnLaunch { key: string; claim: object; markerStartedAt: number }

/** A claim and the progress marker on disk, read at one moment (the marker's `startedAt`, if any). */
export interface LaunchSnapshot { claim: { startedAt: number } | null; marker: number | undefined }

/**
 * The launch record a claimed launch's updater gets a key for, or null (no key: the updater's own marker is then
 * another update to the readiness check, and selection keeps today's updater). Prism #4854 r2: the claim and its own
 * marker (the one written with the claim's `startedAt`) are captured when the launch begins, and both are proved
 * unchanged again just before the key is issued: a marker another update wrote meanwhile is never exempted.
 * A launch without a claim (chat /update, typed or slash, and the Hub notice's Update now) gets no key.
 */
export function boundLaunch(atEntry: LaunchSnapshot, atSpawn: LaunchSnapshot, newKey: () => string): OwnLaunch | null {
  const claim = atEntry.claim;
  if (!claim || atSpawn.claim !== claim || atEntry.marker !== claim.startedAt || atSpawn.marker !== claim.startedAt) return null;
  return { key: newKey(), claim, markerStartedAt: claim.startedAt };
}

/** The launch key's environment variable: read once at `agend update`'s entry and removed before anything is spawned. */
export const UPDATE_LAUNCH_KEY_ENV = "AGEND_UPDATE_LAUNCH_KEY";

/** Take the launch key out of `env` (Prism #4854 r2: no npm or other subprocess inherits it). */
export function takeUpdateLaunchKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env[UPDATE_LAUNCH_KEY_ENV];
  delete env[UPDATE_LAUNCH_KEY_ENV];
  return key || undefined;
}

/**
 * The marker `startedAt` the fleet exempts from P8 for this request, or null. Only when the request shows the key the
 * fleet handed its own updater, and the fleet still owns the claim that launch ran under (`owned`, the same object).
 */
export function ownLaunchMarker(presented: unknown, launch: OwnLaunch | null, owned: object | null): number | null {
  if (typeof presented !== "string" || !launch || !owned || owned !== launch.claim) return null;
  const a = Buffer.from(presented), b = Buffer.from(launch.key);
  return a.length === b.length && timingSafeEqual(a, b) ? launch.markerStartedAt : null;
}
