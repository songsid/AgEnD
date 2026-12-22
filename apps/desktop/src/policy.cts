/**
 * The decisions that keep the window safe, as pure functions: where the dashboard may go, what may be handed to the
 * system browser, and which command-line switches the shell refuses to run with. `hardening.ts` applies them.
 *
 * This file is CommonJS (`.cts`) because the entry point, `main.cts`, must read it synchronously, before Chromium
 * has started anything. The rest of the shell imports it as any other module.
 */

/** The private scheme the shell's own page is served from, and the privileges it is registered with. */
export const SHELL_SCHEME = "agend-shell";
export const SHELL_SCHEME_PRIVILEGES = { standard: true, secure: true } as const;

/** Exit code of a refused launch (sysexits' EX_USAGE: the command was used incorrectly). */
export const REFUSED_LAUNCH_EXIT_CODE = 64;

export type UrlVerdict =
  /** The dashboard's own origin: the view may load it. */
  | "dashboard"
  /** A web or mail address somewhere else: never loaded in the shell, handed to the system browser. */
  | "external"
  /** Anything else (file:, javascript:, data:, a custom scheme, something that is not a URL): dropped. */
  | "blocked";

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * `dashboardOrigin` is `http://127.0.0.1:<port>`. The comparison is on the parsed origin, so a look-alike such as
 * `http://127.0.0.1:<port>@evil.example/` or `http://127.0.0.1.evil.example:<port>/` is not the dashboard.
 */
export function classifyUrl(url: string, dashboardOrigin: string): UrlVerdict {
  const parsed = parse(url);
  if (parsed === null) return "blocked";
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    // Credentials in a URL have no use here, on either side: not loaded, and not handed on.
    if (parsed.username !== "" || parsed.password !== "") return "blocked";
    return parsed.origin === dashboardOrigin ? "dashboard" : "external";
  }
  if (parsed.protocol === "mailto:") return "external";
  return "blocked";
}

/** What the sign-in page is called. A URL on it may carry a one-time code in its fragment, so it is never shown, logged or handed on. */
export function isSigninUrl(url: string, dashboardOrigin: string): boolean {
  const parsed = parse(url);
  return parsed !== null && parsed.origin === dashboardOrigin && (parsed.pathname === "/signin" || parsed.hash.includes("code="));
}

/**
 * Command-line switches that would open the signed-in dashboard to another program, or switch off what protects it.
 * The shell refuses to start with any of them (`findRefusedSwitches`).
 *
 *  - remote-debugging-*, remote-allow-origins: Chromium's DevTools protocol. Whoever connects can read and drive
 *    every page of the shell, the signed-in dashboard included. The browser agents get in M2 is a separate
 *    process with its own profile for exactly this reason.
 *  - inspect*: the same for the main process, which holds the session and can read the web token.
 *  - no-sandbox, disable-web-security: the renderer sandbox and the same-origin policy.
 *  - host-rules, host-resolver-rules: point the dashboard's address somewhere else, for the very view that holds
 *    the session cookie.
 *  - log-net-log: writes every request, cookies and URLs included, to a file.
 *  - load-extension: code that runs inside the dashboard's pages.
 */
export const REFUSED_SWITCHES: readonly string[] = [
  "remote-debugging-port", "remote-debugging-pipe", "remote-debugging-address", "remote-debugging-targets", "remote-allow-origins",
  "inspect", "inspect-brk", "inspect-port", "inspect-wait", "inspect-brk-node", "inspect-publish-uid",
  "no-sandbox", "disable-web-security",
  "host-rules", "host-resolver-rules",
  "log-net-log",
  "load-extension",
];

/** The name of a switch argument (`--name`, `--name=value`, `-name`), lower-cased, or null for anything else. */
function switchName(arg: string): string | null {
  const match = /^--?([A-Za-z][A-Za-z0-9-]*)(=.*)?$/.exec(arg);
  return match ? match[1]!.toLowerCase() : null;
}

/**
 * The refused switches present in a command line (`argv`) or in `NODE_OPTIONS`, by name. An empty list means the
 * shell may start. Arguments after a bare `--` are still read: Chromium does not stop at it.
 */
export function findRefusedSwitches(argv: readonly string[], nodeOptions: string | undefined): string[] {
  const found = new Set<string>();
  const words = [...argv, ...(nodeOptions ?? "").split(/\s+/)];
  for (const word of words) {
    const name = switchName(word);
    if (name !== null && REFUSED_SWITCHES.includes(name)) found.add(name);
  }
  return [...found].sort();
}

/**
 * Permissions a page of the dashboard may be given. Everything else is refused without asking: the camera, the
 * microphone, the location, notifications, screen capture, MIDI, USB and the rest have no use in this prototype.
 * `clipboard-sanitized-write` is what the dashboard's copy buttons use.
 */
export const ALLOWED_PERMISSIONS: readonly string[] = ["clipboard-sanitized-write"];

export function permissionAllowed(permission: string, requestingUrl: string, dashboardOrigin: string): boolean {
  return ALLOWED_PERMISSIONS.includes(permission) && classifyUrl(requestingUrl, dashboardOrigin) === "dashboard";
}
