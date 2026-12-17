/**
 * M-2738 (#3332): updating AgEnD from the web — what the page is told and the rules it follows. The update itself is
 * the one chat `/update` runs (FleetManager.launchInstalledUpdate: the installed `agend`, verified, launched
 * independently, on its own channel); nothing here installs anything.
 *
 * - Offer: the same rules as the "update available" notice (FleetManager.checkForUpdates): the target is what the
 *   install's own channel offers. A beta install is never offered a stable (#2775). An alpha install told about a newer
 *   STABLE gets it shown with no button: a plain `agend update` stays on @alpha, and switching lines is not offered on
 *   the web (the leader's D2).
 * - Progress: update-in-progress.json, the marker the updater already writes its stages into. A web-started update's
 *   target is WEB_UPDATE_TARGET (no chat message: the chat progress monitor and the new fleet's completion leave it alone).
 * - Failure: the page says a user-level cause; the updater's own words (which may name host paths) only in the log view.
 */
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { installedChannel, updateNoticeKey, type UpdateChannel } from "./update-check.js";
import type { UpdateMarker, UpdateProgressStage, UpdateProgressState, UpdateProgressTarget } from "./update-marker.js";

/**
 * The version this process runs, read once as it loads (at fleet start): never the package.json on disk later, which an
 * update replaces under the running fleet (missing for a moment, then the new version before the restart). Null: unknown.
 */
export const RUNNING_AGEND_VERSION: string | null = (() => {
  try {
    const v = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && v ? v : null;
  } catch { return null; }
})();

/** The adapter id of a web-started update's progress target: no channel adapter has it, so no chat message is edited. */
export const WEB_UPDATE_ADAPTER = "web-update";
export function webUpdateTarget(startedAt: number): UpdateProgressTarget {
  // S-92: a web surface (no chat message): every reader of the marker that knows `surface: "web"` leaves its chat alone.
  return { surface: "web", adapterId: WEB_UPDATE_ADAPTER, chatId: "web", messageId: `web-update:${startedAt}` };
}
/** Known by its web surface (#3373 review P3: never by the id alone, which a chat connection could also be called). */
export function isWebUpdateTarget(target: UpdateProgressTarget | undefined | null): boolean {
  return target?.surface === "web" && target.adapterId === WEB_UPDATE_ADAPTER;
}

export interface UpdateOffer {
  version: string;
  /** The channel the offered version is on. */
  channel: UpdateChannel;
  /** A plain `agend update` installs it: the page offers Update. False: shown, no button (an alpha's newer stable). */
  installable: boolean;
}

/**
 * The offer for `target`, as checkForUpdates picked it (`fromChannel`: it came from the install's own dist-tag), or null
 * when nothing newer should be shown. `newer` is the caller's own "target > current" (the notice's comparison).
 */
export function updateOffer(current: string, target: string | null | undefined, fromChannel: boolean, newer: boolean): UpdateOffer | null {
  if (!target || !newer) return null;
  const key = fromChannel ? "update.available_current" : updateNoticeKey(current, target);
  if (!key) return null;
  return { version: target, channel: fromChannel ? installedChannel(current) : installedChannel(target), installable: key === "update.available_current" };
}

/** What the page says a failure was, never the updater's own words. */
export type WebUpdateCause = "network" | "permission" | "other";
export function failureCause(error: string | undefined): WebUpdateCause {
  const e = error ?? "";
  // M-2797: npm's own agent names its timeouts too (a silent connection, one that never connects or answers), and npm
  // reports a registry that never answers as FETCH_ERROR ("network timeout at: …" is on the line the cause leaves out).
  if (/\bE(NOTFOUND|AI_AGAIN|TIMEDOUT|CONNREFUSED|CONNRESET|NETUNREACH|HOSTUNREACH|IDLETIMEOUT|CONNECTIONTIMEOUT|RESPONSETIMEOUT|TRANSFERTIMEOUT)\b|\bFETCH_ERROR\b|getaddrinfo|socket hang up|network|fetch failed|registry|timeout reached/i.test(e)) return "network";
  if (/\bE(ACCES|PERM)\b|permission denied|operation not permitted/i.test(e)) return "permission";
  return "other";
}

export interface WebUpdateProgress {
  stage: UpdateProgressStage;
  failed_stage?: UpdateProgressStage;
  cause?: WebUpdateCause;
  started_at: number;
  version?: string;
  /** Started from the web (else from chat `/update`). */
  web: boolean;
  /** S-327: a Go back's progress (`version` is the one it returns to); absent for an update. */
  kind?: "go-back";
}

/** How long a finished (failed / complete) marker is still shown. */
export const SETTLED_SHOWN_MS = 24 * 60 * 60_000;

/** The page's view of an update marker: an update's (never a `/restart full`'s), and a settled one only for a day. */
export function webProgressOf(marker: (UpdateMarker & { progress: UpdateProgressState }) | null, now = Date.now()): WebUpdateProgress | null {
  if (!marker || marker.progress.operation === "full-restart") return null;
  const p = marker.progress;
  const settled = p.stage === "failed" || p.stage === "complete";
  // S-312: aged from when the update went on after its idle wait (activeSince), else from its start.
  const since = marker.activeSince ?? marker.startedAt;
  if (settled && !(now - since >= 0 && now - since < SETTLED_SHOWN_MS)) return null;
  return {
    stage: p.stage,
    ...(p.failedStage ? { failed_stage: p.failedStage } : {}),
    ...(p.stage === "failed" ? { cause: failureCause(p.error) } : {}),
    started_at: marker.startedAt,
    ...(p.version ? { version: p.version } : {}),
    web: isWebUpdateTarget(p.target),
    ...(p.goBack === true ? { kind: "go-back" as const } : {}),
  };
}

/** The end of the update log, at most `max` bytes (the log view). Null when there is none. */
export function readLogTail(path: string, max = 32 * 1024): string | null {
  let fd: number;
  try { fd = openSync(path, "r"); } catch { return null; }
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - max);
    const buf = Buffer.alloc(size - start);
    const n = readSync(fd, buf, 0, buf.length, start);
    let text = buf.subarray(0, n).toString("utf8");
    if (start > 0) text = text.slice(text.indexOf("\n") + 1);
    return text;
  } catch { return null; } finally { closeSync(fd); }
}

/** M-3140: the Hub recommendation a pinned Update was offered from — which advice, never what to install. */
export interface WebUpdatePin { version: string; revision: number }

/** M-4194: Pick a time's view of the rules a scheduled update waits for (updates.pause / maxIdleWait, in the host's zone). */
export interface UpdateSchedulePlan {
  pause: ReadonlyArray<{ days: readonly number[]; from: string; to: string }>;
  maxIdleWait: number;
  /** IANA name, e.g. "Asia/Taipei"; null when the runtime can't say (the page then says nothing about the windows). */
  timeZone: string | null;
}

/** This process's IANA time zone, or null. */
export function hostTimeZone(): string | null {
  try { const z = Intl.DateTimeFormat().resolvedOptions().timeZone; return typeof z === "string" && z ? z : null; } catch { return null; }
}

/**
 * S-327: Go back as Settings → Version shows it — readGoBackOffer's projection: the one step back that is offered, or
 * why there is none (null: nothing was ever updated through the transaction here, so nothing to say).
 */
export interface WebGoBackView {
  eligible: { attemptId: string; from: string; version: string; committedAt: number; expiresAt: number } | null;
  unavailable: string | null;
  /** M-4664: why this Fleet's updates take the previous path (no trial, so never Go back): only with no step back offered,
   *  and absent when its updates run as trials. */
  previousPath?: PreviousUpdatePath;
}

/** M-4664: the three setups whose updates keep the previous path (update-phase.ts selectUpdatePhase), as Settings names them. */
export type PreviousUpdatePath = "default" | "manual" | "mac" | "approvals";
/**
 * M-4664 (2.5.0-alpha.1 Mac testing, M-4663): Go back follows a trial update only. A Fleet with no service (started by
 * hand), a macOS service install, or request-based contact approvals on updates the previous way, so it is never offered
 * Go back: which of the three this Fleet is, in selectUpdatePhase's order, or null. An approvals mode that can't be read
 * ("unknown") also keeps the previous path, but it isn't named as "on".
 */
export function previousUpdatePath(i: { servicePath: string | null; platform: "macos" | "linux"; requestContext: "off" | "on" | "unknown" }): PreviousUpdatePath | null {
  if (!i.servicePath) return "manual";
  if (i.platform === "macos") return "mac";
  if (i.requestContext === "on") return "approvals";
  return null;
}
export type WebGoBackChanges = { ok: true; attemptId: string; from: string; committedAt: number; changed: string[] } | { ok: false; status: number; error: string };

/** What the fleet gives the web routes. */
export interface WebUpdateHost {
  /** The running version, the last check's offer, and when it was checked (null: not yet). */
  updateState(): { current: string | null; offer: UpdateOffer | null; hubRecommendation?: import("./hub/recommendation-model.js").HubRecommendedUpdate | null; checkedAt: number | null; checkFailed: boolean;
    /** M-3770: this machine's last pre-flight (admin only; null until the first one ran). */
    preflight?: import("./update-readiness.js").UpdatePreflight | null };
  /** Look now (no chat notice); rate-limited by the caller's host. */
  checkUpdateNow(allowLoginPath?: () => boolean): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  updateProgress(): WebUpdateProgress | null;
  /**
   * Start the update for `person` (a fleet admin's web session); the same answer again for the same `key`. `stillAllowed`
   * asks whether that session is still current and an admin's: checked again right before the updater is launched.
   */
  startWebUpdate(key: string, person: string, stillAllowed: () => boolean, pin?: WebUpdatePin): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  /** Owner action on one retained Hub request. The host resolves its verified version. */
  startHubRequestedUpdate?(key: string, person: string, stillAllowed: () => boolean, requestId: string): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  updateLog(): { text: string | null; error: string | null };
  /** The one update card. Null when nothing is offered (including a pin). */
  card?(): import("./update-card.js").UpdateCardView | null;
  /** M-4194: what decides when a picked time really starts — the "Don't update during" windows, the longest wait for idle
   *  (hours) and this machine's time zone (the windows are its local time) — so Pick a time can say so before Schedule. */
  schedulePlan?(): UpdateSchedulePlan;
  /** POST /ui/update/answer. `by` is a display label, never an id. `stillAllowed` is the asking session, checked again at an immediate launch. */
  answerUpdate?(key: string, by: string, body: import("./update-card.js").UpdateAnswerBody, stillAllowed: () => boolean): Promise<import("./update-card.js").UpdateAnswerResult>;
  /**
   * M-3770 1.6: POST /ui/update/fixes — a pre-flight fix button (update-fix.ts). The same answer again for the same `key`.
   * 200 { preflight } fixed; 409 { error: "not_needed", preflight } the check passes now; 422 { error: "fix_failed", preflight }
   * (+ `reason` for "service"); 202 { restarting: true } — "service" (S-246): this fleet is handing over to the service.
   */
  fixUpdate?(key: string, person: string, fix: import("./update-fix.js").UpdateFix, stillAllowed: () => boolean): Promise<{ status: number; body: Record<string, unknown> }>;
  /** S-327: the Go back Settings → Version offers (admin only). */
  goBackOffer?(): WebGoBackView | null;   // null: not read yet (Prism #4896 P2-3: read off the poll)
  /** S-329: how the last web Go back ended, read from the journal after the restart (null: none, or not ended yet). */
  goBackResult?(): import("./update-goback-outcome.js").GoBackResult | null;
  /** S-327: what Go back would set aside (top-level home entries changed since that update), for its confirmation. */
  goBackChanges?(attemptId: string): WebGoBackChanges;
  /** S-327: Go back from that committed update, for `person` (an admin's session); the same answer for the same `key`. */
  startGoBack?(key: string, person: string, stillAllowed: () => boolean, attemptId: string, setAside: readonly string[]): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
}

/**
 * S-327: Settings → Version's Go back from `readGoBackOffer` (update-goback.ts). At most one entry is offered (one step
 * back). With none, the reason that matters: an older entry's "only one step" is skipped for the latest entry's own.
 */
export function webGoBackView(offer: import("./update-goback.js").GoBackOffer): WebGoBackView {
  const e = offer.eligible.at(-1);
  if (e) return { eligible: { attemptId: e.attemptId, from: e.from, version: e.version, committedAt: e.committedAt, expiresAt: e.expiresAt }, unavailable: null };
  const reasons = offer.unavailable.filter(u => u.attemptId !== "" || offer.unavailable.length === 1);
  const own = reasons.filter(u => !/Go back only returns one step/.test(u.reason));
  return { eligible: null, unavailable: (own.at(-1) ?? reasons.at(-1))?.reason ?? null };
}
