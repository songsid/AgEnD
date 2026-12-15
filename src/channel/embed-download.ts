/**
 * M-4556 (M-4550 #2): a bounded download of an image that reached a channel as an embed — a link any room member can post,
 * whose URL is the poster's host, not Discord's CDN. Before, it was fetched with redirects followed, no timeout and no byte
 * cap, and saved to the agent's workspace inbox: a request to a host on the Fleet's own network (SSRF), and a disk filled.
 *
 * Now: http(s) only; every hop's host (an address, or every address its name resolves to) must be public — loopback,
 * private, link-local, CGNAT, documentation, multicast and reserved ranges are refused; redirects are followed by hand
 * (at most MAX_REDIRECTS), each target checked the same way; one timeout covers the whole download; the body is streamed
 * to `dest` with a byte cap above Discord's own upload ceiling, so a real image is never refused for its size; a refused
 * or failed download leaves no file. Errors never quote the URL.
 * The connection itself is pinned (Fable #5308): its own name lookup refuses a non-public address, so a host that answers
 * the check with a public address and the connection with a private one (DNS rebinding) is refused too.
 */
import { createWriteStream, unlinkSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent } from "undici";

/** Above Discord's largest upload (500 MB with Nitro): no image a person could upload is refused for its size. */
export const EMBED_DOWNLOAD_MAX_BYTES = 512 * 1024 * 1024;
export const EMBED_DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_REDIRECTS = 5;

const PRIVATE_IPV4 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) PRIVATE_IPV4.addSubnet(address, prefix, "ipv4");
const PRIVATE_IPV6 = new BlockList();
for (const [address, prefix] of [
  ["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) PRIVATE_IPV6.addSubnet(address, prefix, "ipv6");

/** Loopback, private, link-local and other non-public addresses (IPv4-mapped IPv6 included); anything unknown is refused. */
export function nonPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return PRIVATE_IPV4.check(address, "ipv4");
  if (family === 6) return PRIVATE_IPV6.check(address, "ipv6");
  return true;
}

export interface EmbedDownloadOptions {
  fetchImpl?: typeof fetch;
  lookup?: (host: string) => Promise<readonly string[]>;
  /** The connections' dispatcher; default: one pinned to public addresses (pinnedDispatcher). */
  dispatcher?: Agent;
  maxBytes?: number;
  timeoutMs?: number;
}
const defaultLookup = async (host: string) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * An undici dispatcher whose connections resolve their host with `resolveAll` and refuse it when any address is not
 * public, connecting to the first public one: the address checked is the address connected to.
 */
export function pinnedDispatcher(resolveAll: (host: string) => Promise<readonly string[]> = defaultLookup): Agent {
  const lookup: LookupFunction = (hostname, options, callback) => {
    const done = callback as unknown as (err: Error | null, address?: string | { address: string; family: number }[], family?: number) => void;
    resolveAll(hostname).then((addresses) => {
      if (!addresses.length || addresses.some(nonPublicAddress)) { done(new Error("image link refused (not a public address)")); return; }
      const entries = addresses.map((address) => ({ address, family: isIP(address) }));
      if ((options as { all?: boolean }).all) done(null, entries); else done(null, entries[0]!.address, entries[0]!.family);
    }, () => done(new Error("image link refused (its host does not resolve)")));
  };
  return new Agent({ connect: { lookup } });
}
let sharedDispatcher: Agent | null = null;

async function checkTarget(url: URL, lookup: (host: string) => Promise<readonly string[]>): Promise<void> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("image link refused (not http or https)");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: readonly string[];
  if (isIP(host)) addresses = [host];
  else {
    try { addresses = await lookup(host); } catch { throw new Error("image link refused (its host does not resolve)"); }
  }
  if (!addresses.length || addresses.some(nonPublicAddress)) throw new Error("image link refused (not a public address)");
}

/** Download the image at `url` to `dest` under the bounds above; on any refusal or failure, `dest` is removed. */
export async function downloadEmbedImage(url: string, dest: string, opts: EmbedDownloadOptions = {}): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch, lookup = opts.lookup ?? defaultLookup;
  const dispatcher = opts.dispatcher ?? (sharedDispatcher ??= pinnedDispatcher());
  const maxBytes = opts.maxBytes ?? EMBED_DOWNLOAD_MAX_BYTES;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? EMBED_DOWNLOAD_TIMEOUT_MS);
  let target: URL;
  try { target = new URL(url); } catch { throw new Error("image link refused (not a URL)"); }
  let response: Response | undefined;
  for (let hop = 0; ; hop++) {
    await checkTarget(target, lookup);
    try { response = await fetchImpl(target, { redirect: "manual", signal, dispatcher } as RequestInit); }
    catch (err) { throw new Error(`image download failed (${(err as Error)?.name ?? "error"})`); }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) throw new Error(`image download failed (HTTP ${response.status} without a location)`);
      if (hop >= MAX_REDIRECTS) throw new Error("image download failed (too many redirects)");
      try { target = new URL(location, target); } catch { throw new Error("image link refused (bad redirect)"); }
      continue;
    }
    break;
  }
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(`Download failed: ${response.status}`); }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) { await response.body?.cancel().catch(() => {}); throw new Error("image too large"); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No response body");
  const out = createWriteStream(dest, { mode: 0o600 });
  // Neon Review #5308: the stream's own state, kept from the start — an open or write error (ENOSPC, EACCES, a missing
  // folder) auto-closes it at once, so nothing below may wait for an event that already fired.
  let closed = false, failure: Error | null = null;
  out.once("close", () => { closed = true; });
  out.on("error", (err) => { failure ??= err; });
  /** One wait (drain, or the end's finish), its listeners detached whichever way it settles; settled at once if it can't. */
  const until = (event: "drain" | "finish") => new Promise<void>((resolve, reject) => {
    if (failure || closed) { reject(failure ?? new Error("stream closed")); return; }
    const off = () => { out.off(event, onEvent); out.off("error", onError); out.off("close", onClose); };
    const onEvent = () => { off(); resolve(); };
    const onError = (err: Error) => { off(); reject(err); };
    const onClose = () => { off(); if (event === "finish" && !failure) resolve(); else reject(failure ?? new Error("stream closed")); };
    out.once(event, onEvent); out.once("error", onError); out.once("close", onClose);
  });
  let size = 0;
  try {
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("image too large");
      if (failure) throw failure;
      if (!out.write(value)) await until("drain");
    }
    const finished = until("finish");
    out.end();
    await finished;
    if (failure) throw failure;
  } catch (err) {
    await reader.cancel().catch(() => {});
    out.destroy();
    if (!closed) await new Promise<void>((resolve) => { if (closed) resolve(); else out.once("close", () => resolve()); });
    try { unlinkSync(dest); } catch { /* never created */ }
    if (err instanceof Error && err.message === "image too large") throw err;
    throw new Error(`image download failed (${(err as Error)?.name ?? "error"})`);
  }
}
