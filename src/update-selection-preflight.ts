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
import { tForLocale, type Locale } from "./locale.js";
import { timingSafeEqual } from "node:crypto";
import type { UpdatePreflight } from "./update-readiness.js";
import { isWebUpdateTarget } from "./web-update.js";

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

export async function selectionPreflight(target: string, d: SelectionPreflightDeps, locale: Locale = "en"): Promise<SelectionPreflight> {
  const rec = d.readLock();
  if (!rec || !d.alive(rec.pid)) return { source: "no-fleet", preflight: await d.runLocal({ target, noFleet: true }) };
  if ((rec.role ?? "fleet") !== "fleet") return { source: "none", reason: tForLocale(locale, "update.terminal.held", String(rec.role), rec.pid) };
  const answer = await d.askFleet(target);
  return answer ? { source: "fleet", preflight: answer } : { source: "none", reason: tForLocale(locale, "update.terminal.silent", rec.pid) };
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
  fetchImpl: typeof fetch = fetch, timeoutMs = 120_000, launchKey?: string, homeLockToken?: string): Promise<UpdatePreflight | null> {
  if (!EXACT_VERSION.test(target) || !token) return null;
  try {
    const resp = await fetchImpl(`http://127.0.0.1:${port}/update/preflight?target=${encodeURIComponent(target)}`, {
      headers: { "X-Agend-Token": token, ...(launchKey ? { "X-Agend-Update-Launch": launchKey } : {}), ...(homeLockToken ? { "X-Agend-Update-Home-Lock": homeLockToken } : {}) }, signal: AbortSignal.timeout(timeoutMs),
      // Prism #5177: the home-lock token goes to this loopback endpoint only — a redirect is an error, never followed.
      redirect: "error",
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

/**
 * Which launch a progress marker is (S-252): its `startedAt`, the process that last wrote it, its stage, and whether a
 * claimed launch wrote it (`web`): the web surface (a web press's or a claimed idle/Hub launch's), or, S-315, a chat
 * /update's that took the claim (its target marked `launch: "claimed"`) — never any other chat message's.
 */
export interface LaunchMarker { startedAt: number; pid: number; stage: string | undefined; web: boolean }

/** The identity of a marker read from disk (update-marker.ts readUpdateProgress), or null. */
export function launchMarkerOf(m: { startedAt: number; pid?: number; progress?: { stage?: string; target?: import("./update-marker.js").UpdateProgressTarget } } | null | undefined): LaunchMarker | null {
  const target = m?.progress?.target;
  return m && typeof m.pid === "number" ? { startedAt: m.startedAt, pid: m.pid, stage: m.progress?.stage, web: isWebUpdateTarget(target) || target?.launch === "claimed" } : null;
}

/**
 * The fleet's own launch's marker, still in the fleet's hands (Prism and Fable #4854 r3): the claim's `startedAt`, last
 * written by the fleet itself (`self`), still "preparing", on the web surface its claimed launches write. An updater
 * that took it over (markUpdateInProgress keeps `startedAt` but writes its own pid) or moved it on is another update.
 */
export function isOwnLaunchMarker(m: LaunchMarker | null, startedAt: number, self: number): boolean {
  return !!m && m.startedAt === startedAt && m.pid === self && m.stage === "preparing" && m.web;
}

/** A claim and the progress marker on disk, read at one moment. */
export interface LaunchSnapshot { claim: { startedAt: number } | null; marker: LaunchMarker | null }

/**
 * The launch record a claimed launch's updater gets a key for, or null (no key: the updater's own marker is then
 * another update to the readiness check, and selection keeps today's updater). Prism #4854 r2/r3: `claim` is the one the
 * calling launch made (passed in, never inferred); it and its own marker (the claim's `startedAt`, the fleet's pid,
 * "preparing") are proved when the launch begins and again just before the key is issued.
 * A launch without a claim gets no key. S-315: a chat /update (typed, slash, the Hub notice's Update now) takes a claim
 * when the machine is free (FleetManager launchChatUpdate); one that couldn't launches unclaimed, as before.
 */
export function boundLaunch(atEntry: LaunchSnapshot, atSpawn: LaunchSnapshot, self: number, newKey: () => string): OwnLaunch | null {
  const claim = atEntry.claim;
  if (!claim || atSpawn.claim !== claim || !isOwnLaunchMarker(atEntry.marker, claim.startedAt, self) || !isOwnLaunchMarker(atSpawn.marker, claim.startedAt, self)) return null;
  return { key: newKey(), claim, markerStartedAt: claim.startedAt };
}

/** The launch key's environment variable: read once at `agend update`'s entry and removed before anything is spawned. */
export const UPDATE_LAUNCH_KEY_ENV = "AGEND_UPDATE_LAUNCH_KEY";
/** Set by the fleet on a chat /update's updater that holds no key (it couldn't claim, or its marker changed): it keeps today's updater. */
export const UPDATE_CHAT_LAUNCH_ENV = "AGEND_UPDATE_CHAT_LAUNCH";

/**
 * S-327 PR B: set by the fleet on a web Go back's updater — the `startedAt` of the progress record the fleet wrote for that
 * launch. `agend update --go-back` recognises that record as its own launch's (it writes nothing to it: the fleet does).
 * Recognition, not proof (Fable #4896 P3): the value is the marker's startedAt, readable by the same user in the home —
 * never treat it as authenticating the launch (the S-252 key does that; the locks still serialise every updater).
 */
export const UPDATE_LAUNCH_RECEIPT_ENV = "AGEND_UPDATE_LAUNCH_RECEIPT";
/** Prism #4896 P2-1: set by the fleet on a web Go back's updater — the set-aside items the person confirmed (a JSON array). */
export const GO_BACK_SET_ASIDE_ENV = "AGEND_GO_BACK_SET_ASIDE";

/**
 * M-5314: set by the fleet on the updater of an update nobody is waiting on (Update when idle, a picked time, a Hub request
 * started by the idle queue, an automatic one): that one waits for an idle fleet. Without it the update is a person's own
 * start and never waits for working agents.
 */
export const UPDATE_WAIT_IDLE_ENV = "AGEND_UPDATE_WAIT_IDLE";

/**
 * Whose start a launch is. "press": a person's, now (it never waits for agents). "press-when-idle": a person's Update when
 * idle (their press to the pre-flight, but it waits). "unattended": nobody's (a picked time, the idle queue, an automatic
 * update); it waits too.
 */
export type UpdateLaunchKind = "press" | "press-when-idle" | "unattended";

/** The confirmed items, or "invalid" when the variable is there but isn't a list of names (a Go back then refuses). */
function setAsideOf(raw: string | undefined): string[] | "invalid" | undefined {
  if (raw === undefined) return undefined;
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) && v.length <= 1000 && v.every(x => typeof x === "string" && x.length > 0 && x.length <= 255 && !x.includes("/")) ? v as string[] : "invalid";
  } catch { return "invalid"; }
}

/** Take the launch key, the chat mark, the Go back receipt and the idle mark out of `env` (Prism #4854 r2: no npm or other subprocess inherits them). */
export function takeUpdateLaunch(env: NodeJS.ProcessEnv = process.env): { key: string | undefined; chat: boolean; receipt?: number; setAside?: string[] | "invalid"; waitIdle?: true } {
  const key = env[UPDATE_LAUNCH_KEY_ENV], chat = env[UPDATE_CHAT_LAUNCH_ENV] === "1", raw = env[UPDATE_LAUNCH_RECEIPT_ENV];
  const setAside = setAsideOf(env[GO_BACK_SET_ASIDE_ENV]);
  delete env[UPDATE_LAUNCH_KEY_ENV];
  delete env[UPDATE_CHAT_LAUNCH_ENV];
  delete env[UPDATE_LAUNCH_RECEIPT_ENV];
  const waitIdle = env[UPDATE_WAIT_IDLE_ENV] === "1";
  delete env[GO_BACK_SET_ASIDE_ENV];
  delete env[UPDATE_WAIT_IDLE_ENV];
  const receipt = raw !== undefined && /^\d{1,16}$/.test(raw) ? Number(raw) : null;
  return { key: key || undefined, chat, ...(receipt !== null && Number.isSafeInteger(receipt) ? { receipt } : {}), ...(setAside !== undefined ? { setAside } : {}), ...(waitIdle ? { waitIdle } : {}) };
}

/**
 * The marker `startedAt` the fleet exempts from P8 for this request, or null. Only when the request shows the key the
 * fleet handed its own updater, and the fleet still owns the claim that launch ran under (`owned`, the same object).
 * P8 then exempts that marker only while it is still the fleet's own "preparing" one (isOwnLaunchMarker).
 */
export function ownLaunchMarker(presented: unknown, launch: OwnLaunch | null, owned: object | null): number | null {
  if (typeof presented !== "string" || !launch || !owned || owned !== launch.claim) return null;
  const a = Buffer.from(presented), b = Buffer.from(launch.key);
  return a.length === b.length && timingSafeEqual(a, b) ? launch.markerStartedAt : null;
}
