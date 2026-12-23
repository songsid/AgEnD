/**
 * Opens the fleet's dashboard already signed in.
 *
 * It is `agend web` without the browser and without the launch file (src/web-signin-link.ts): the running fleet is
 * asked for a one-time code, and the dashboard's own sign-in page is loaded at `/signin#code=…`. That page takes the
 * code out of the address before it does anything else, exchanges it, and goes on to `/ui`; it never displays the
 * code, even when the exchange fails (src/ui/shared/signin.js).
 *
 * Where the code can and cannot be:
 *   - it is in this process's memory, inside a `Secret`, and in the one URL handed to `loadURL`, an in-process call;
 *   - a URL fragment is not sent to the server, so it is in no request and no server log;
 *   - it is in no command line: nothing is started to open the page;
 *   - Electron puts the whole URL in the error text of a failed `loadURL`, so that text is never used: a failure is
 *     reported by Chromium's error name only;
 *   - the view is kept hidden until its address no longer carries a code, so a screenshot of the window cannot
 *     show one even if a later sign-in page were to display it.
 *
 * A dashboard that is still signed in from last time (the session cookie is kept in the shell's own profile) is
 * opened directly, and no code is asked for. Either way the view is shown only after its address has been seen to be
 * a dashboard page.
 */
import { RuntimeError, isProvenFleetListener, type DaemonRuntime } from "./daemon-runtime.js";
import type { LoopbackRequest } from "./loopback-http.js";
import { classifyUrl, isSigninUrl } from "./policy.cjs";
import { Secret } from "./secret.js";

/** The part of Electron's `WebContents` this module uses. */
export interface PageLike {
  loadURL(url: string): Promise<void>;
  getURL(): string;
}

export interface OpenDeps {
  page: PageLike;
  runtime: Pick<DaemonRuntime, "origin" | "issueSigninCode">;
  /** HTTP status of `GET /auth/session` sent with the dashboard session's cookies; null when nothing answered. */
  sessionStatus(): Promise<number | null>;
  /** Shows or hides the dashboard view. */
  setVisible(visible: boolean): void;
  /** True once this open has been overtaken (the fleet stopped, the window closed): stop, and show nothing. */
  cancelled(): boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How long the sign-in page gets to exchange the code and move on. */
  signinTimeoutMs?: number;
}

export type OpenOutcome =
  /** The dashboard is showing, signed in: by the session it already had, or by a new code. */
  | { kind: "open"; by: "session" | "code" }
  /** The sign-in page is showing: the automatic sign-in did not complete, and the person can type a code there. */
  | { kind: "signin-page" }
  /** Nothing is showing. `message` is safe to display. */
  | { kind: "failed"; message: string }
  | { kind: "cancelled" };

const CHROMIUM_ERROR = /^ERR_[A-Z0-9_]+$/;

/** Chromium's name for a failed load (`ERR_CONNECTION_REFUSED`), or null. Never the error's text: it quotes the URL. */
function loadErrorName(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && CHROMIUM_ERROR.test(code) ? code : null;
}

/**
 * `loadURL` whose failure says nothing about the URL. `ERR_ABORTED` is not a failure here: it is what a page that
 * moves on before it finished loading looks like, and the sign-in page does exactly that.
 */
export async function loadQuietly(page: PageLike, url: string): Promise<void> {
  try {
    await page.loadURL(url);
  } catch (err) {
    const name = loadErrorName(err);
    if (name === "ERR_ABORTED") return;
    throw new RuntimeError(`The dashboard could not be loaded (${name ?? "load failed"})`);
  }
}

export interface SavedSessionDeps {
  runtime: Pick<DaemonRuntime, "origin" | "probe">;
  /** The cookies in the dashboard's own jar for the fleet's address. */
  cookies(): Promise<ReadonlyArray<{ name: string; value: string }>>;
  /** HTTP straight to 127.0.0.1, never through a proxy (loopback-http.ts). */
  request: LoopbackRequest;
}

/**
 * Is the dashboard still signed in from an earlier run? The HTTP status of `GET /auth/session` asked with the
 * session's own cookie; 401 when the jar holds none; null when nothing could be asked.
 *
 * The cookie is a credential, so it is sent only after a look, taken here, proved that the program answering on the
 * fleet's address is the fleet itself (`isProvenFleetListener`). Its value never leaves this function.
 */
export async function savedSessionStatus(deps: SavedSessionDeps): Promise<number | null> {
  try {
    const cookie = (await deps.cookies()).find(candidate => /^agend_session_[0-9a-f]+$/.test(candidate.name));
    if (cookie === undefined) return 401;
    if (!isProvenFleetListener(await deps.runtime.probe())) return null;
    const value = new Secret(cookie.value);
    const response = await deps.request(`${deps.runtime.origin}/auth/session`, { headers: { Cookie: `${cookie.name}=${value.reveal()}` }, timeoutMs: 5000 });
    return response.status;
  } catch {
    return null;
  }
}

/**
 * The dashboard's requests name the desktop app, so that AgEnD's notice about a new sign-in and its list of sessions say "AgEnD Desktop" and not "Chrome" (S-483;
 * AgEnD's side is `labelFromUserAgent`). Only the dashboard's own session uses it, and that session reaches nothing but this fleet. A name, not a proof.
 */
export const dashboardUserAgent = (own: string): string => `${own} AgEnDDesktop/1`;

const realSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export async function openDashboard(deps: OpenDeps): Promise<OpenOutcome> {
  const { page, runtime } = deps;
  const origin = runtime.origin;
  const sleep = deps.sleep ?? realSleep;
  const now = deps.now ?? (() => performance.now());
  const timeoutMs = deps.signinTimeoutMs ?? 20_000;

  deps.setVisible(false);
  try {
    let by: "session" | "code";
    if (await deps.sessionStatus() === 200) {
      if (deps.cancelled()) return { kind: "cancelled" };
      by = "session";
      await loadQuietly(page, `${origin}/ui`);
    } else {
      if (deps.cancelled()) return { kind: "cancelled" };
      const code: Secret = await runtime.issueSigninCode();
      if (deps.cancelled()) return { kind: "cancelled" };
      by = "code";
      await loadQuietly(page, `${origin}/signin#code=${encodeURIComponent(code.reveal())}`);
    }

    // One rule for both ways in. The view is shown only once its address is seen to be a dashboard page that is not
    // the sign-in page: a load that "succeeded" proves nothing by itself, because a load that was cut short also
    // returns without an error, and may have left the view empty or on an address that carries a code.
    const deadline = now() + timeoutMs;
    for (;;) {
      if (deps.cancelled()) return { kind: "cancelled" };
      const url = page.getURL();
      if (classifyUrl(url, origin) === "dashboard" && !isSigninUrl(url, origin)) {
        deps.setVisible(true);
        return { kind: "open", by };
      }
      if (now() >= deadline) break;
      await sleep(100);
    }
    // Still not on a dashboard page. The sign-in page may be shown, once its address carries no code any more.
    const url = page.getURL();
    if (classifyUrl(url, origin) === "dashboard" && isSigninUrl(url, origin) && !url.includes("code=")) {
      deps.setVisible(true);
      return { kind: "signin-page" };
    }
    await loadQuietly(page, "about:blank").catch(() => { /* nothing is showing either way */ });
    return { kind: "failed", message: "The dashboard did not load" };
  } catch (err) {
    return { kind: "failed", message: err instanceof RuntimeError ? err.message : "The dashboard could not be opened" };
  }
}

/** Takes the dashboard off the screen and out of the view, so a page of a stopped fleet is not left running in the background. */
export async function closeDashboard(page: PageLike, setVisible: (visible: boolean) => void): Promise<void> {
  setVisible(false);
  await loadQuietly(page, "about:blank").catch(() => { /* already gone */ });
}
