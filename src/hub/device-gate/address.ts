/**
 * M-5838 (#6110): which of the Hub's addresses a web request came in on, for the device gate on external addresses.
 *
 * The Host name is chosen by whoever opens the connection unless a web proxy sets it, so this sorts requests; it proves
 * nothing about a raw connection forwarded to the Hub. Every name in a request has to agree (`:authority`, each Host
 * header, an absolute request target). Design: docs/design/hub-device-gate.md.
 */
import { BlockList, isIP } from "node:net";

export interface HubAddressRules {
  readonly webOrigin: string;
  /** Office names and proxies the owner listed: no gate. */
  readonly internal: readonly string[];
  /** Addresses reachable from outside, and those of them that ask for a device pass. */
  readonly external: readonly string[];
  readonly gated: readonly string[];
}
export interface HubAddressRequest {
  readonly url?: string;
  /** Node's raw name, value, name, value… list: the parsed headers keep only the first Host. */
  readonly rawHeaders: readonly string[];
  readonly remoteAddress?: string;
}
export type HubAddressDecision =
  | { readonly kind: "open"; /** An address without a gate, reached from a public network address. */ readonly publicAt?: string }
  | { readonly kind: "gate"; readonly origin: string }
  | { readonly kind: "refused"; readonly reason: "names" | "cloudflare" | "unlisted" };

const PRIVATE = new BlockList(), LOCAL = new BlockList();
for (const [net, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["127.0.0.0", 8]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
PRIVATE.addAddress("::1", "ipv6");
// Not private for an unlisted name, and not the internet either: no gate is skipped for them and no warning is raised.
for (const [net, bits] of [["0.0.0.0", 8], ["100.64.0.0", 10], ["169.254.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) LOCAL.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) LOCAL.addSubnet(net, bits, "ipv6");

/** An address without its zone and without the IPv6 form of an IPv4 address. */
function plainIp(value: string | undefined): { ip: string; family: "ipv4" | "ipv6" } | null {
  if (!value) return null;
  const bare = value.replace(/%.*$/, "").replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, ""), kind = isIP(bare);
  return kind ? { ip: bare, family: kind === 4 ? "ipv4" : "ipv6" } : null;
}
/** One address in the one way it is written, or null: no list, no zone, no name. The same reading as for the limits below. */
export function canonicalIp(value: string | undefined): string | null {
  const at = plainIp(value);
  if (!at || at.family === "ipv4") return at?.ip ?? null;
  try { return new URL(`http://[${at.ip}]/`).hostname.slice(1, -1); } catch { return null; }
}
export function isPrivateAddress(value: string | undefined): boolean {
  const at = plainIp(value);
  return !!at && PRIVATE.check(at.ip, at.family);
}
export function isPublicAddress(value: string | undefined): boolean {
  const at = plainIp(value);
  return !!at && !PRIVATE.check(at.ip, at.family) && !LOCAL.check(at.ip, at.family);
}

/** Who a request counts as for the code limits: an IPv4 address, or an IPv6 address's /64, which is what one connection gets. */
export function networkOf(value: string | undefined): string {
  const at = plainIp(value);
  if (!at) return value ? "other" : "";
  if (at.family === "ipv4") return at.ip;
  const [head = "", tail] = at.ip.split("::"), groups = (text: string) => text ? text.split(":").flatMap(x => x.includes(".") ? ["0", "0"] : [x]) : [];
  const first = groups(head), last = groups(tail ?? ""), all = tail === undefined ? first : [...first, ...Array<string>(Math.max(0, 8 - first.length - last.length)).fill("0"), ...last];
  return `${all.slice(0, 4).map(x => parseInt(x, 16).toString(16)).join(":")}::/64`;
}

/** Mask a `networkOf` result to a coarse prefix (/24 for IPv4, /64 for IPv6) so stats never keep a full IPv4 address. */
export function maskNetwork(net: string): string {
  if (!net || net === "other") return net;
  if (net.endsWith("/64")) return net;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(net);
  return m ? `${m[1]}.${m[2]}.${m[3]}.0/24` : "other";
}

/**
 * M-5856: single source of truth for both rate limits and external-address monitoring.
 * Uses the exact same `networkOf` inputs (`remoteAddress` + `CF-Connecting-IP`) so stats and limits never disagree,
 * and masks each component to /24 or /64 so full IPv4 addresses are never stored.
 */
export function requestNetwork(remoteAddress: string | undefined, cfConnectingIp: string | string[] | undefined): { limitKey: string; coarse: string } {
  const cfRaw = Array.isArray(cfConnectingIp) ? cfConnectingIp[0] ?? "" : String(cfConnectingIp ?? "");
  const remote = networkOf(remoteAddress), cf = networkOf(cfRaw);
  const mr = maskNetwork(remote), mc = maskNetwork(cf);
  return {
    limitKey: `${remote}\n${cf}`,
    coarse: mc ? `${mr || "unknown"} / ${mc}` : (mr || "unknown"),
  };
}

/** `host[:port]` as an https origin (no case, no default port), or null when it isn't a plain host name. */
export function originOf(name: string): string | null {
  if (!name || name.length > 300 || /[^A-Za-z0-9.:_[\]-]/.test(name)) return null;
  try {
    const url = new URL(`https://${name}`);
    return url.username || url.password || url.pathname !== "/" || url.hostname.endsWith(".") ? null : url.origin;
  } catch { return null; }
}

const CLOUDFLARE = new Set(["cf-connecting-ip", "cf-ray"]);
const FORWARDED = new Set(["forwarded", "via", "x-real-ip", "true-client-ip"]);
/** The client addresses a forwarding header names, without ports, quotes or brackets. */
function namedClients(name: string, value: string): string[] {
  const parts = name === "forwarded" ? [...value.matchAll(/for\s*=\s*("[^"]*"|[^;,\s]+)/gi)].map(m => m[1]!) : value.split(",");
  return parts.slice(0, 32).map(part => {
    const text = part.trim().replace(/^"|"$/g, "");
    return /^\[([^\]]+)\]/.exec(text)?.[1] ?? text.replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1");
  });
}

/** Where a request came in. With no gated address every request is open, exactly as without this feature. */
export function hubAddressOf(req: HubAddressRequest, rules: HubAddressRules): HubAddressDecision {
  if (!rules.gated.length) return { kind: "open" };
  const names: string[] = [], clients: string[] = [];
  let cloudflare = false, forwarded = false;
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!.toLowerCase(), value = req.rawHeaders[i + 1]!;
    if (name === "host" || name === ":authority") names.push(value);
    else if (CLOUDFLARE.has(name)) cloudflare = true;
    else if (FORWARDED.has(name) || name.startsWith("x-forwarded-")) {
      forwarded = true;
      if (name === "forwarded" || name === "x-forwarded-for" || name === "x-real-ip" || name === "true-client-ip") clients.push(...namedClients(name, value));
    }
  }
  const target = req.url ?? "/";
  if (!target.startsWith("/")) names.push(/^https?:\/\/([^/?#]*)/i.exec(target)?.[1] ?? "");
  const origins = names.map(originOf), origin = origins[0];
  if (!origin || origins.some(other => other !== origin)) return { kind: "refused", reason: "names" };
  if (rules.gated.includes(origin)) return { kind: "gate", origin };
  if (rules.external.includes(origin)) return { kind: "open" };
  if (cloudflare) return { kind: "refused", reason: "cloudflare" };
  const listed = origin === rules.webOrigin || rules.internal.includes(origin);
  // The Hub's bare office IP address keeps working from the office. Any other unlisted name is refused: people who come
  // through a raw tunnel use the tunnel's own name, so an honest mistake shows at once (Fable).
  if (!listed && (forwarded || !isPrivateAddress(new URL(origin).hostname.replace(/^\[|\]$/g, "")) || !isPrivateAddress(req.remoteAddress))) return { kind: "refused", reason: "unlisted" };
  return isPublicAddress(req.remoteAddress) || clients.some(isPublicAddress) ? { kind: "open", publicAt: origin } : { kind: "open" };
}

/** Where to go after the code: a path on this same address, never another site. */
export function safeReturnPath(value: unknown): string {
  return typeof value === "string" && value.length <= 2048 && /^\/(?!\/)[\x21-\x7e]*$/.test(value) && !value.includes("\\") ? value : "/";
}
