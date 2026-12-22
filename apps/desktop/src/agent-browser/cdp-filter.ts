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

/** Whether a protocol command from the agent's client is passed on to the browser. */
export function judgeCommand(method: string, params: unknown, options: FilterOptions = {}): CommandVerdict {
  const fields = typeof params === "object" && params !== null ? params as Record<string, unknown> : {};
  if (NAVIGATING.has(method)) {
    return typeof fields.url === "string" ? judgeUrl(fields.url, options) : ALLOW;
  }
  if (method === "Target.createBrowserContext") {
    // A new context may bring its own proxy settings, which would take it around the forward proxy.
    if (fields.proxyServer !== undefined || fields.proxyBypassList !== undefined) return refuse("a browser context with its own proxy settings is not allowed in the agent browser");
  }
  return ALLOW;
}
