/**
 * The experiment asked for with M2: how far can the relay keep an agent's browser off `file://` and off private
 * addresses by looking at the protocol commands it passes on?
 *
 * Not far, and this file is honest about it. A command names an address in only a few cases: a direct navigation, a
 * new tab opened with an address, and a new browser context that brings its own proxy settings. Those are refused
 * here. Everything a PAGE does (a redirect, a link, a script, an iframe, a fetch) names no address in any command,
 * so it passes untouched: those are stopped at the network instead (forward-proxy.ts), and `file://` from a page is
 * stopped by the browser itself. What neither stops is listed in the README: the protocol has more ways to reach a
 * file or the network than a deny-list will ever name, and only a short allow-list of commands could close that.
 */
import { privateAddressReason } from "./net-guard.js";

export interface CommandVerdict {
  allowed: boolean;
  /** One sentence for the agent, returned as the command's error. */
  reason?: string;
}

export interface FilterOptions {
  /** `host:port` pairs that stay reachable although they are private: the test server of the container run. */
  allowHostPorts?: readonly string[];
}

/**
 * Whether an address names a local file. This part is always on, guard or no guard: an agent whose file access is
 * limited must not get around that through its browser, and nobody needs `file://` to test a website. Told from the
 * text alone, as the browser reads it: any case, and behind any number of `view-source:` prefixes.
 */
/**
 * An address as a browser reads it before it looks at the scheme: every tab, CR and LF is dropped wherever it
 * stands, and control characters and spaces are cut from both ends. Without this a judge and the browser read
 * different things: `view-<TAB>source:file:///x` is no `view-source:` to a plain text test, and is one to Chromium.
 */
export function asBrowserReads(url: string): string {
  // eslint-disable-next-line no-control-regex
  return url.replace(/[\t\r\n]/g, "").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "");
}

/** The address behind any number of `view-source:` prefixes, each read as the browser reads it. */
function behindViewSource(url: string): string {
  let rest = asBrowserReads(url);
  while (/^view-source:/i.test(rest)) rest = asBrowserReads(rest.slice("view-source:".length));
  return rest;
}

export function isFileUrl(url: string): boolean {
  const rest = behindViewSource(url);
  if (/^file:/i.test(rest)) return true;
  try {
    return new URL(rest).protocol === "file:";
  } catch {
    return false;
  }
}

/**
 * Whether a command that opens a page may open this address. A list of what is allowed, not of what is refused: an
 * odd spelling nobody thought of then fails instead of passing. Allowed: `http:` and `https:`, and the empty page
 * by its name, `about:blank`, where Playwright opens every new page. Everything else is refused, an address that
 * cannot be read as one included. Judged from the address as the browser reads it, like the test for files.
 */
export function mayOpen(url: string): boolean {
  const read = asBrowserReads(url);
  if (/^about:blank(?:[?#].*)?$/i.test(read)) return true;
  let parsed: URL;
  try {
    parsed = new URL(read);
  } catch {
    return false;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:";
}

const NO_FILES = "file:// addresses are not opened in the agent browser";
const ONLY_WEB = "only http and https addresses are opened in the agent browser";

/** How many values of one command are looked at. A command larger than this is refused: it cannot be checked. */
const MAX_VALUES = 200_000;

/**
 * Whether any parameter of a command that holds an address is a local file's, at any depth. "Holds an address" is
 * told by the parameter's name: one with "url" in it, in any case (`url`, `urls`, `documentURL`, `baseURL`). So a
 * command added to the protocol later is covered without being named here. Text under any other name is not an
 * address and is not looked at: a script (`expression`, `source`) may mention `file:` freely, and what a page's own
 * script may reach is the browser's to refuse.
 *
 * Depth is no reason to refuse: Playwright's own tools send arguments nested many levels deep (container run 6
 * refused them at 16 levels, and every page snapshot hung). The walk keeps its own list instead of calling itself,
 * so no depth can exhaust it, and what bounds the work is the number of values.
 */
export function namesLocalFile(params: unknown): boolean {
  const waiting: Array<[unknown, boolean]> = [[params, false]];
  let seen = 0;
  while (waiting.length > 0) {
    const [value, isAddress] = waiting.pop()!;
    seen += 1;
    if (seen > MAX_VALUES) return true;
    if (typeof value === "string") {
      if (isAddress && isFileUrl(value)) return true;
    } else if (Array.isArray(value)) {
      for (const item of value) waiting.push([item, isAddress]);
    } else if (typeof value === "object" && value !== null) {
      for (const [name, inner] of Object.entries(value)) waiting.push([inner, /url/i.test(name)]);
    }
  }
  return false;
}

/**
 * The shape of a command's parameters: how many levels they are nested, and how many values they hold in all (every
 * text, number, list and object counts as one). For the door's records only: it decides nothing. The second number
 * is what `MAX_VALUES` is measured against.
 */
export function shapeOf(params: unknown): { depth: number; values: number } {
  let depth = 0, values = 0;
  const waiting: Array<[unknown, number]> = [[params, 0]];
  while (waiting.length > 0 && values < MAX_VALUES) {
    const [value, level] = waiting.pop()!;
    values += 1;
    if (typeof value !== "object" || value === null) continue;
    if (level + 1 > depth) depth = level + 1;
    for (const inner of Array.isArray(value) ? value : Object.values(value)) waiting.push([inner, level + 1]);
  }
  return { depth, values };
}

/** How many values of one command the door looks at before it refuses the command as too large to check. */
export const MAX_COMMAND_VALUES = MAX_VALUES;

const ALLOW: CommandVerdict = { allowed: true };
const refuse = (reason: string): CommandVerdict => ({ allowed: false, reason });

/** Commands whose `url` parameter is where the browser goes next. */
const NAVIGATING: ReadonlySet<string> = new Set(["Page.navigate", "Target.createTarget"]);

/**
 * Whether an address named in a command may be opened. Only what can be told from the text: the scheme, and a host
 * that is written as an IP address or is a name for this computer. A public-looking name that resolves to a
 * private address is not caught here; the forward proxy catches it, because it resolves the name itself.
 */
export function judgeUrl(url: string, options: FilterOptions = {}): CommandVerdict {
  if (url === "" || url === "about:blank") return ALLOW;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refuse("that is not an address");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return refuse(`${parsed.protocol}// addresses are not opened in the agent browser (only http and https)`);
  }
  const port = parsed.port !== "" ? parsed.port : parsed.protocol === "https:" ? "443" : "80";
  // URL keeps the brackets of an IPv6 host.
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if ((options.allowHostPorts ?? []).includes(`${host}:${port}`)) return ALLOW;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return refuse("addresses on this computer or the local network are not opened in the agent browser");
  }
  const why = privateAddressReason(host);
  if (why !== null && why !== "not an address") return refuse(`a ${why} address is not opened in the agent browser`);
  return ALLOW;
}

/**
 * Whether a protocol command from the agent's client is passed on to the browser.
 * Without `options` only local files are refused, which is how the app runs: no command may carry a `file:` address,
 * in any parameter that holds one. With `options` the whole experiment applies as well: private addresses in the
 * commands that say where the browser goes, and a context with its own proxy settings.
 */
export function judgeCommand(method: string, params: unknown, options?: FilterOptions): CommandVerdict {
  const fields = typeof params === "object" && params !== null ? params as Record<string, unknown> : {};
  // Always, for every command, whatever it is called: no address in it may be a local file's.
  if (namesLocalFile(params)) return refuse(options === undefined ? NO_FILES : `${NO_FILES} (only http and https)`);
  // Always, for the commands that open a page: only what is on the list of addresses a page may be opened at.
  if (NAVIGATING.has(method) && typeof fields.url === "string" && !mayOpen(fields.url)) return refuse(ONLY_WEB);
  if (options === undefined) return ALLOW;
  if (NAVIGATING.has(method)) return typeof fields.url === "string" ? judgeUrl(fields.url, options) : ALLOW;
  if (method === "Target.createBrowserContext") {
    // A new context may bring its own proxy settings, which would take it around the forward proxy.
    if (fields.proxyServer !== undefined || fields.proxyBypassList !== undefined) return refuse("a browser context with its own proxy settings is not allowed in the agent browser");
  }
  return ALLOW;
}
