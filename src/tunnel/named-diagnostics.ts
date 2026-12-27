/** #2344: private vendor text is evidence for a closed reason, never a user/log message. */
import { redactDiagnostics } from "../diagnostic-redaction.js";

export const NAMED_TUNNEL_FAILURE_MESSAGES = {
  "named-auth-failed": "Named tunnel credentials were refused; copy only the connector token from Cloudflare and set it again.",
  "named-route-missing": "The named hostname did not reach a published application; check this tunnel's hostname, DNS and published application route.",
  "named-hostname-mismatch": "The named hostname answered with a different page; check that its published application points to AgEnD's origin URL.",
  "named-origin-unreachable": "Cloudflare could not reach the local origin; check the published application's origin URL and port.",
  "named-connection-failed": "The named tunnel could not connect to Cloudflare; check that this machine's network allows outbound connections to Cloudflare, or try protocol http2.",
  // The connector registered, but this machine's own HTTPS request to the hostname was reset or timed out: the tunnel
  // is up; this machine's network does not open its own address (from elsewhere it may work).
  "named-self-unreachable": "The named tunnel is connected to Cloudflare, but this machine could not open its own address; this machine's network may block the hostname or its DNS.",
} as const;
export type NamedTunnelFailureKind = keyof typeof NAMED_TUNNEL_FAILURE_MESSAGES;
export function namedTunnelFailureMessage(kind: string): string | undefined {
  return Object.hasOwn(NAMED_TUNNEL_FAILURE_MESSAGES, kind) ? NAMED_TUNNEL_FAILURE_MESSAGES[kind as NamedTunnelFailureKind] : undefined;
}

const CONNECTION_CODES = new Set(["EAI_AGAIN", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

/** Node fetch wraps DNS/connect failures in cause; AggregateError can contain several address attempts. */
export function classifyNamedTunnelProbeError(error: unknown, token: string): NamedTunnelFailureKind | undefined {
  const pending: unknown[] = [error], seen = new Set<object>(), messages: string[] = [];
  let connection = false;
  // Bound both nested errors and text; cycles or a large address list must not turn a failed probe into work.
  while (pending.length && seen.size < 8) {
    const next = pending.shift();
    if (!next || typeof next !== "object" || seen.has(next)) continue;
    seen.add(next);
    const node = next as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    if (node.code === "ENOTFOUND") return "named-route-missing";
    if (typeof node.code === "string" && CONNECTION_CODES.has(node.code)) connection = true;
    if (typeof node.message === "string") messages.push(node.message.slice(0, 8 * 1024));
    if (node.cause) pending.push(node.cause);
    if (Array.isArray(node.errors)) pending.push(...node.errors.slice(0, 8));
  }
  return connection ? "named-connection-failed" : classifyNamedTunnelOutput(messages.join("\n"), token);
}

/** Exact configured credentials and the shared redactor's credential shapes are removed before interpretation. */
export function classifyNamedTunnelOutput(output: string, token: string): NamedTunnelFailureKind | undefined {
  const exactRemoved = token ? output.split(token).join("[REDACTED]") : output;
  const clean = redactDiagnostics("cloudflared diagnostics: " + exactRemoved.slice(-64 * 1024), { keepIdentifiers: true });
  if (/\b(?:invalid|unauthorized|unauthorised|expired|revoked)\b.{0,100}\b(?:token|credentials?|tunnel)\b|\b(?:token|credentials?)\b.{0,100}\b(?:not valid|invalid|unauthorized|unauthorised|expired|revoked)\b|\bauthentication (?:failed|error)\b/i.test(clean)) return "named-auth-failed";
  if (/\b(?:no|missing) (?:ingress|published application) (?:rules?|routes?)\b|\bno ingress rules\b/i.test(clean)) return "named-route-missing";
  if (/\bunable to reach the origin service\b|\b(?:origin|127\.0\.0\.1|localhost)\b.{0,160}\b(?:connection refused|ECONNREFUSED)\b/i.test(clean)) return "named-origin-unreachable";
  if (/\b(?:failed to (?:dial|connect|resolve)|unable to (?:dial|connect|resolve)|no such host|network is unreachable|i\/o timeout|connection timed out|connect timeout|context deadline exceeded|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH)\b/i.test(clean)) return "named-connection-failed";
  return undefined;
}

/**
 * M-4214: what Cloudflare told this connector to do with its hostnames. A remotely managed connector (our `--config
 * /dev/null` + token) logs every configuration it is given, ingress rules included (cloudflared 2026.9.3
 * orchestration/orchestrator.go: `Info().Int32("version").Str("config").Msg("Updated to new configuration")`). Its
 * console logger (zerolog ConsoleWriter) prints that string field Go-quoted (strconv.Quote), on one line of its own:
 *
 *   2026-12-07T04:00:00Z INF Updated to new configuration config="{\"ingress\":[…]}" version=3
 *
 * Only a whole line of exactly that shape counts (a quoted field of another line can't start one: ConsoleWriter escapes
 * its newlines), and the newest one wins: undefined when there is no such line, null when the newest one can't be read
 * (Fable #4907: an unreadable newer config must replace an older one's proof, never leave it standing).
 */
export interface NamedIngressRule { readonly hostname: string; readonly path: string; readonly service: string }
const CONFIG_LINE = /^\S+ INF Updated to new configuration config=("(?:[^"\\\n]|\\.)*") version=\d+\r?$/gm;
export function latestNamedIngress(output: string): readonly NamedIngressRule[] | null | undefined {
  let quoted: string | undefined;
  for (const m of output.matchAll(CONFIG_LINE)) quoted = m[1];
  if (quoted === undefined) return undefined;
  try {
    const config = JSON.parse(JSON.parse(quoted) as string) as { ingress?: unknown };
    if (!Array.isArray(config?.ingress) || config.ingress.length > 256) return null;
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    return config.ingress.map((r: unknown) => {
      const rule = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
      return { hostname: text(rule.hostname), path: text(rule.path), service: text(rule.service) };
    });
  } catch {
    return null;
  }
}

/**
 * M-4214: the rule cloudflared would use for `hostname` (its first match, as cloudflared picks it) is exactly that
 * hostname (M-4278, leader 12/9: or a wildcard such as `*.example.com` reached first), with no path, sending everything
 * to this machine's origin on `port` over plain http (127.0.0.1, localhost, or 0.0.0.0, which cloudflared on the same
 * machine connects to locally; not on Windows, Fable #5010). A catch-all reached first, another port or any other service is not proof.
 * M-4278 (leader 12/9, a colleague's routes; Fable #5010 F2): a path rule for this hostname is passed over only when its
 * pattern provably never matches a path the link serves: `^/` and a literal that none of the link's top-level segments
 * (PUBLIC_LINK_SEGMENTS) starts with, followed by `/`, `$`, a group, or nothing, and no `|` anywhere. Anything else refuses, so the pattern is read as text and never compiled here (no RE2
 * vs JavaScript differences). A partly routed dashboard isn't a working link.
 * Why not, as a closed word for daemon.log (never shown, nothing from the configuration itself).
 */
export type IngressRouteProof = "ok" | "no-rule" | "other-rule-first" | "path" | "service";
/**
 * M-4278: the first path segment of everything the public link serves (public-web-gateway.ts isPublicWebRoute, the
 * shell's /ui pages, web-icons.ts, the M-4320 Muse door /mcp): pinned against them by a test. The root page `/` has none.
 */
export const PUBLIC_LINK_SEGMENTS: readonly string[] = ["signin", "ui", "view", "auth", "api", "assets", "settings", "stop", "mcp", "preview",
  "apple-touch-icon.png", "favicon.ico", "favicon.svg", "icon-192.png", "icon-512.png", "icon-maskable-192.png",
  "icon-maskable-512.png", "manifest.webmanifest", "sw.js"];
/** `^/`, a literal segment (letters, digits, `_~-`, an escaped dot), then what follows it. */
const LITERAL_FIRST_SEGMENT = /^\^\/((?:[A-Za-z0-9_~-]|\\\.)+)(.*)$/s;
const SEGMENT_ENDS = ["/", "\\/", "$", "(/", "(\\/", "(?:/", "(?:\\/"];
/** The rule's path pattern can't match any path the link serves (true), or that isn't certain (false). */
function pathMissesLink(pattern: string): boolean {
  if (pattern.length > 1024 || pattern.includes("|")) return false;
  const m = LITERAL_FIRST_SEGMENT.exec(pattern);
  if (!m) return false;
  const literal = m[1]!.replaceAll("\\.", "."), rest = m[2]!;
  // Whatever follows (an optional group, a path), a request it matches has a first segment starting with the literal.
  return (rest === "" || SEGMENT_ENDS.some(end => rest.startsWith(end))) && !PUBLIC_LINK_SEGMENTS.some(s => s.startsWith(literal));
}
export function ingressRouteProof(rules: readonly NamedIngressRule[], hostname: string, port: string, platform: NodeJS.Platform = process.platform): IngressRouteProof {
  const host = hostname.toLowerCase();
  const matches = (rule: NamedIngressRule): boolean => {
    const h = rule.hostname.toLowerCase();
    return !h || h === "*" || h === host || (h.startsWith("*.") && host.endsWith(h.slice(1)));
  };
  let first: NamedIngressRule | undefined;
  for (const rule of rules) {
    if (!matches(rule)) continue;
    if (!rule.path) { first = rule; break; }
    if (!pathMissesLink(rule.path)) return "path";
  }
  if (!first) return "no-rule";
  const firstHost = first.hostname.toLowerCase();
  if (firstHost !== host && !firstHost.startsWith("*.")) return "other-rule-first";
  let service: URL;
  try { service = new URL(first.service); } catch { return "service"; }
  return service.protocol === "http:" && (service.hostname === "127.0.0.1" || service.hostname === "localhost" || (service.hostname === "0.0.0.0" && platform !== "win32"))
    && (service.port || "80") === port && (service.pathname === "/" || service.pathname === "")
    && !service.search && !service.hash && !service.username && !service.password ? "ok" : "service";
}
export function ingressRoutesTo(rules: readonly NamedIngressRule[], hostname: string, port: string): boolean {
  return ingressRouteProof(rules, hostname, port) === "ok";
}

/**
 * M-4278 (Fable #5010 F1): an answer from Cloudflare's own edge (a `cf-ray` header) that is another page (200), no route
 * (404) or an origin or connector failure (5xx, 530 included) says where the hostname really goes: it decides as it did
 * before the tunnel-config fallback, which then can't open the link. No answer, an answer not from Cloudflare (a block
 * page), and Cloudflare's other answers (a 403 challenge, a redirect) leave it to the configuration.
 */
export function cloudflareAnswerDecides(res: { status: number; fromCloudflare?: boolean }): boolean {
  return !!res.fromCloudflare && (res.status === 200 || res.status === 404 || res.status >= 500);
}
