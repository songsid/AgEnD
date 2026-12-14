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
 */
import { createWriteStream, unlinkSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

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
  maxBytes?: number;
  timeoutMs?: number;
}
const defaultLookup = async (host: string) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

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
  const maxBytes = opts.maxBytes ?? EMBED_DOWNLOAD_MAX_BYTES;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? EMBED_DOWNLOAD_TIMEOUT_MS);
  let target: URL;
  try { target = new URL(url); } catch { throw new Error("image link refused (not a URL)"); }
  let response: Response | undefined;
  for (let hop = 0; ; hop++) {
    await checkTarget(target, lookup);
    try { response = await fetchImpl(target, { redirect: "manual", signal }); }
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
  const done = new Promise<void>((resolve, reject) => { out.once("finish", resolve); out.once("error", reject); });
  let size = 0;
  try {
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("image too large");
      if (!out.write(value)) await new Promise<void>((resolve, reject) => { out.once("drain", resolve); out.once("error", reject); });
    }
    out.end(); await done;
  } catch (err) {
    await reader.cancel().catch(() => {});
    out.destroy();
    await new Promise((resolve) => out.once("close", resolve)).catch(() => {});
    try { unlinkSync(dest); } catch { /* never created */ }
    if (err instanceof Error && err.message === "image too large") throw err;
    throw new Error(`image download failed (${(err as Error)?.name ?? "error"})`);
  }
}
