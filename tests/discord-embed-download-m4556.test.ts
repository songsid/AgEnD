/**
 * M-4556 (Fable's verification of M-4550 #2): an image that reaches a room as an embed is a link any member can post — its
 * URL is the poster's host. It is downloaded under bounds: public hosts only (every hop, every resolved address), redirects
 * followed by hand, one timeout, a streamed byte cap above Discord's upload ceiling, and no partial file. Discord CDN
 * attachments keep their download unchanged.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMBED_DOWNLOAD_MAX_BYTES, downloadEmbedImage, nonPublicAddress, pinnedDispatcher } from "../src/channel/embed-download.js";
import { createServer } from "node:http";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.restoreAllMocks(); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "m4556-")); dirs.push(d); return d; };
const PUBLIC = "93.184.216.34";
const lookupOf = (table: Record<string, string[]>) => async (host: string) => { const a = table[host]; if (!a) throw Error("ENOTFOUND"); return a; };
const image = (bytes: Uint8Array, headers: Record<string, string> = {}) => new Response(Buffer.from(bytes), { status: 200, headers: { "content-type": "image/png", ...headers } });
const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });

describe("addresses", () => {
  it("loopback, private, link-local, CGNAT, mapped and unique-local addresses are not public; ordinary ones are", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "fd00::1", "fe80::1", "64:ff9b::a00:1", "not-an-ip"])
      expect(nonPublicAddress(a), a).toBe(true);
    for (const a of [PUBLIC, "2606:4700::1111", "1.1.1.1"]) expect(nonPublicAddress(a), a).toBe(false);
  });
  it("the cap is above Discord's largest upload (500 MB)", () => { expect(EMBED_DOWNLOAD_MAX_BYTES).toBeGreaterThan(500 * 1000 * 1000); });
});

describe("downloadEmbedImage", () => {
  it("a public image link under the cap is saved", async () => {
    const dest = join(dir(), "a.png"), bytes = new Uint8Array([1, 2, 3, 4]);
    const fetchImpl = vi.fn(async (_u: URL, _init: RequestInit) => image(bytes));
    await downloadEmbedImage("https://img.example/a.png", dest, { fetchImpl: fetchImpl as never, lookup: lookupOf({ "img.example": [PUBLIC] }) });
    expect([...readFileSync(dest)]).toEqual([1, 2, 3, 4]);
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });
  it("a public redirect is followed by hand, and its target is checked too", async () => {
    const dest = join(dir(), "b.png");
    const fetchImpl = vi.fn(async (u: URL) => u.hostname === "short.example" ? redirect("https://img.example/b.png") : image(new Uint8Array([9])));
    await downloadEmbedImage("https://short.example/x", dest, { fetchImpl: fetchImpl as never, lookup: lookupOf({ "short.example": [PUBLIC], "img.example": [PUBLIC] }) });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect([...readFileSync(dest)]).toEqual([9]);
  });
  it.each([
    ["a loopback address", "http://127.0.0.1/a.png", {}],
    ["a name resolving to a private address", "https://intranet.example/a.png", { "intranet.example": ["10.0.0.5"] }],
    ["a name with one private address among public ones", "https://mixed.example/a.png", { "mixed.example": [PUBLIC, "192.168.1.9"] }],
    ["the cloud metadata address", "http://169.254.169.254/latest", {}],
    ["IPv6 loopback", "http://[::1]/a.png", {}],
    ["an IPv4-mapped loopback", "http://[::ffff:127.0.0.1]/a.png", {}],
    ["a host that does not resolve", "https://nowhere.example/a.png", {}],
    ["a non-http link", "file:///etc/passwd", {}],
  ] as const)("refuses %s before any request, leaving no file", async (_label, url, table) => {
    const d = dir(), dest = join(d, "x.png"), fetchImpl = vi.fn();
    await expect(downloadEmbedImage(url, dest, { fetchImpl: fetchImpl as never, lookup: lookupOf(table as Record<string, string[]>) })).rejects.toThrow(/refused/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(readdirSync(d)).toEqual([]);
  });
  it("refuses a redirect to a private address (the first hop is public): the private host is never requested", async () => {
    const d = dir(), dest = join(d, "r.png");
    const fetchImpl = vi.fn(async () => redirect("http://192.168.0.1/admin"));
    await expect(downloadEmbedImage("https://img.example/a.png", dest, { fetchImpl: fetchImpl as never, lookup: lookupOf({ "img.example": [PUBLIC] }) }))
      .rejects.toThrow("not a public address");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(readdirSync(d)).toEqual([]);
  });
  it("refuses an endless redirect chain", async () => {
    const fetchImpl = vi.fn(async (u: URL) => redirect(`https://img.example/${Number(u.pathname.slice(1) || 0) + 1}`));
    await expect(downloadEmbedImage("https://img.example/0", join(dir(), "l.png"), { fetchImpl: fetchImpl as never, lookup: lookupOf({ "img.example": [PUBLIC] }) }))
      .rejects.toThrow("too many redirects");
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });
  it("past the byte cap the download stops and the partial file is removed (streamed, and by a declared length)", async () => {
    const d = dir(), dest = join(d, "big.png");
    const stream = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024)); } });   // never ends
    await expect(downloadEmbedImage("https://img.example/big.png", dest, { maxBytes: 4096,
      fetchImpl: (async () => new Response(stream, { status: 200 })) as never, lookup: lookupOf({ "img.example": [PUBLIC] }) })).rejects.toThrow("image too large");
    expect(existsSync(dest)).toBe(false);
    await expect(downloadEmbedImage("https://img.example/big.png", dest, { maxBytes: 4096,
      fetchImpl: (async () => image(new Uint8Array(10), { "content-length": "999999" })) as never, lookup: lookupOf({ "img.example": [PUBLIC] }) })).rejects.toThrow("image too large");
    expect(readdirSync(d)).toEqual([]);
  });
  it("a download that does not finish in time is stopped and leaves no file", { timeout: 3000 }, async () => {
    const d = dir(), dest = join(d, "slow.png");
    const fetchImpl = async (_u: URL, init: RequestInit) => new Response(new ReadableStream({
      // The body never ends on its own: only the download's own timeout (its signal) stops it.
      start(c) { c.enqueue(new Uint8Array(8)); init.signal?.addEventListener("abort", () => c.error(init.signal!.reason)); },
    }), { status: 200 });
    await expect(downloadEmbedImage("https://img.example/slow.png", dest, { timeoutMs: 50, fetchImpl: fetchImpl as never, lookup: lookupOf({ "img.example": [PUBLIC] }) }))
      .rejects.toThrow(/image download failed/);
    expect(readdirSync(d)).toEqual([]);
  });
});

describe("the file stream (Neon Review #5308)", () => {
  it("a destination that can't be written (a missing folder) rejects promptly and leaves nothing — never hangs", { timeout: 3000 }, async () => {
    const d = dir(), dest = join(d, "missing", "x.png");
    await expect(downloadEmbedImage("https://img.example/a.png", dest, { fetchImpl: (async () => image(new Uint8Array([1, 2, 3]))) as never,
      lookup: lookupOf({ "img.example": [PUBLIC] }) })).rejects.toThrow(/image download failed/);
    expect(readdirSync(d)).toEqual([]);
  });
  it("a large download through many backpressure waits leaks no listeners (no MaxListenersExceededWarning)", async () => {
    const warnings: string[] = [];
    const onWarning = (w: Error) => { warnings.push(w.name); };
    process.on("warning", onWarning);
    try {
      let sent = 0;
      const chunk = new Uint8Array(64 * 1024);
      const stream = new ReadableStream({ pull(c) { if (sent >= 200) { c.close(); return; } sent++; c.enqueue(chunk); } });   // 12.5 MiB
      const dest = join(dir(), "big.png");
      await downloadEmbedImage("https://img.example/big.png", dest, { fetchImpl: (async () => new Response(stream, { status: 200 })) as never,
        lookup: lookupOf({ "img.example": [PUBLIC] }) });
      expect(readFileSync(dest).byteLength).toBe(200 * 64 * 1024);
      await new Promise((r) => setTimeout(r, 20));
      expect(warnings).not.toContain("MaxListenersExceededWarning");
    } finally { process.off("warning", onWarning); }
  });
});

describe("DNS rebinding (Fable #5308): the connection is pinned to public addresses", () => {
  it("a host that answers the check with a public address and the connection with 127.0.0.1 is refused; nothing reaches the local server", async () => {
    let hits = 0;
    const server = createServer((_req, res) => { hits++; res.writeHead(200, { "content-type": "image/png" }); res.end(Buffer.from([1])); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port, d = dir(), dest = join(d, "r.png");
    let lookups = 0;
    try {
      await expect(downloadEmbedImage(`http://rebind.example:${port}/a.png`, dest, {
        lookup: async () => [PUBLIC],                                     // the check sees a public address
        dispatcher: pinnedDispatcher(async () => { lookups++; return ["127.0.0.1"]; }),   // the connection would get loopback
      })).rejects.toThrow();
      expect(lookups).toBeGreaterThan(0);
      expect(hits).toBe(0);
      expect(readdirSync(d)).toEqual([]);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });
  it("the pinned lookup connects when every address is public, and refuses a mixed answer", async () => {
    // Through the agent's own connect option (undici keeps it as given): call it as net.connect would.
    const agentLookup = (addresses: string[]) => new Promise<{ err: Error | null; address?: unknown }>((resolve) => {
      const opts = (pinnedDispatcher(async () => addresses) as any);
      const sym = Object.getOwnPropertySymbols(opts).find((x) => String(x) === "Symbol(options)");
      const lookup = opts[sym!]?.connect?.lookup;
      lookup("img.example", { all: false }, (err: Error | null, address?: unknown) => resolve({ err, address }));
    });
    expect(await agentLookup([PUBLIC])).toEqual({ err: null, address: PUBLIC });
    expect((await agentLookup([PUBLIC, "10.0.0.1"])).err?.message).toMatch(/not a public address/);
  });
});

describe("the Discord adapter", () => {
  const adapter = (urls: Record<string, string>) => {
    const a: any = Object.create(DiscordAdapter.prototype);
    a.attachmentUrls = new Map(Object.entries(urls)); a.inboxDir = dir();
    return a;
  };
  it("an embed image goes through the bounded download: a private link is refused, nothing is saved", async () => {
    const a = adapter({ "embed-img-1-0": "http://127.0.0.1:8080/secret.png" });
    const net = vi.spyOn(globalThis, "fetch");
    await expect(a.downloadAttachment("embed-img-1-0")).rejects.toThrow("not a public address");
    expect(net).not.toHaveBeenCalled();
    expect(readdirSync(a.inboxDir)).toEqual([]);
  });
  it("a Discord CDN attachment downloads as before", async () => {
    const a = adapter({ "att-1": "https://cdn.discordapp.com/attachments/1/2/photo.png" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(image(new Uint8Array([7, 7])));
    const path = await a.downloadAttachment("att-1");
    expect([...readFileSync(path)]).toEqual([7, 7]);
    expect(path.startsWith(a.inboxDir)).toBe(true);
  });
});
