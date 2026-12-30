/**
 * #2906 (the user, hmsg-9fbabce8): the fixed address's "Test connection", and the launch-time split of
 * named-connection-failed (the tunnel is down vs the tunnel is up but the AgEnD computer can't open its own address).
 *
 * The runner is driven with a stub cloudflared (a fake child that prints what a real one prints) and a REAL local
 * origin: ⑤ is proven by fetching the stand-in's page through a fake edge that forwards to 127.0.0.1:<port>, so the
 * nonce check is the real one. No real tunnel, token or network (the leader: none from this host).
 */
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { createServer, request, type Server } from "node:http";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import { namedTestLane, runNamedLinkTest, type NamedLinkTestDeps, type NamedTestResult } from "../src/tunnel/named-link-test.js";
import { TunnelPurposeLane } from "../src/tunnel/purpose-lane.js";
import { ManagedTunnel } from "../src/tunnel/manager.js";
import { CloudflaredProvider } from "../src/tunnel/cloudflared.js";
import { NAMED_TUNNEL_FAILURE_MESSAGES } from "../src/tunnel/named-diagnostics.js";
import { failureOf } from "../src/public-link-progress.js";
import { getLocale, setLocale, t } from "../src/locale.js";
import { syntheticTunnelToken } from "./helpers/named-tunnel-token.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import type { TunnelStartContext } from "../src/tunnel/types.js";

const TOKEN = syntheticTunnelToken();
const HOST = "agend.example.com";
const locale = getLocale();
const servers: Server[] = [];
const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks(); setLocale(locale);
  for (const s of servers.splice(0)) { s.closeAllConnections?.(); await new Promise<void>(r => s.close(() => r())); }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

class Child extends EventEmitter {
  stdout = new Readable({ read() {} }); stderr = new Readable({ read() {} }); pid = 2906001;
  exitCode: number | null = null; signalCode: string | null = null;
  kill = vi.fn((signal?: string) => { if (this.exitCode === null) { this.exitCode = 0; this.signalCode = signal ?? null; this.emit("exit", 0, signal); this.emit("close"); } return true; });
  say(text: string) { this.stderr.emit("data", Buffer.from(text)); }
}
/** A port nothing listens on right now (freed again before use). */
async function freePort(): Promise<number> {
  const s = createServer(); await new Promise<void>(r => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port; await new Promise<void>(r => s.close(() => r())); return port;
}
/** The fake edge: what Cloudflare would do with a request to the hostname — forward it to the test's origin. */
function edgeTo(port: number) {
  return async (url: string): Promise<{ status: number; contentType: string; body: string }> => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: new URL(url).pathname, headers: { host: new URL(url).host } }, res => {
      let body = ""; res.on("data", c => { body += c; }); res.on("end", () => resolve({ status: res.statusCode!, contentType: String(res.headers["content-type"] ?? ""), body }));
    }); req.on("error", reject); req.end();
  });
}
const never = <T>() => new Promise<T>(() => {});
interface Rig { deps: NamedLinkTestDeps; lane: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; releaseUnused: ReturnType<typeof vi.fn> }; reserve: ReturnType<typeof vi.fn>; port: number }
/** The runner with a fake lane (its start/stop are what the managed lane answers); the stand-in and the edge are real. */
async function rig(over: Partial<NamedLinkTestDeps> & { start?: () => Promise<{ ok: true; routeProof?: () => string } | { ok: false; kind: string }>; stop?: () => Promise<{ confirmed: boolean }>; port?: number } = {}): Promise<Rig> {
  const port = over.port ?? await freePort();
  const lane = { start: vi.fn(over.start ?? (async () => ({ ok: true as const }))), stop: vi.fn(over.stop ?? (async () => ({ confirmed: true }))), releaseUnused: vi.fn() };
  const reserve = vi.fn(() => lane);
  const deps: NamedLinkTestDeps = {
    healthPort: 19280, ensureBinary: async () => "/private/cloudflared", liveMarker: () => null, reserve: reserve as never,
    resolve4: async () => ["104.16.1.1"], systemLookup: async () => ({}), fetchPage: edgeTo(port),
    reachMs: 300, retryMs: 20, ...over,
  };
  return { deps, lane, reserve, port };
}
const codes = (r: NamedTestResult) => r.steps.map(s => `${s.step}:${s.ok ? "✓" : "✗"}${s.code}`);
const input = (port: number, extra: Record<string, unknown> = {}) => ({ hostname: HOST, port, protocol: "http2", token: TOKEN, ...extra });
/** Nothing is left listening on the test's port once it returns. */
async function portFree(port: number): Promise<boolean> {
  const s = createServer();
  return new Promise(r => { s.once("error", () => r(false)); s.listen(port, "127.0.0.1", () => s.close(() => r(true))); });
}

describe("#2906 the Test connection runner: every step and every ✗", () => {
  it("all five steps pass against a real local origin through the fake edge: the nonce proves THIS AgEnD", async () => {
    const h = await rig();
    const result = await runNamedLinkTest(input(h.port), h.deps);
    expect(codes(result)).toEqual(["values:✓ok", "origin:✓ok", "tunnel:✓ok", "dns:✓ok", "reach:✓ok"]);
    expect([result.hostname, result.port, result.cleanup]).toEqual([HOST, h.port, undefined]);
    const started = h.lane.start.mock.calls[0]![0] as { binary: string; hostname: string; token: string; protocol: string; origin: URL };
    expect([started.binary, started.hostname, started.token === TOKEN, started.protocol, started.origin.href]).toEqual(["/private/cloudflared", HOST, true, "http2", `http://127.0.0.1:${h.port}/`]);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    // Torn down: the connector stopped through the lane (which gives the lane back on a proven stop), the port free.
    expect([h.lane.stop.mock.calls.length, h.lane.releaseUnused.mock.calls.length, await portFree(h.port)]).toEqual([1, 0, true]);
  });
  it.each([
    [{ hostname: "https://agend.example.com/path" }, "values:✗bad-hostname"],
    [{ hostname: "localhost" }, "values:✗bad-hostname"],
    [{ port: 80 }, "values:✗bad-port"],
    [{ port: "x" }, "values:✗bad-port"],
    [{ token: "" }, "values:✗no-token"],
    [{ token: null }, "values:✗no-token"],
    [{ token: "eyJ-not-a-token" }, "values:✗bad-token"],
  ])("① %j → %s, and nothing is reserved or started", async (bad, expected) => {
    const h = await rig();
    const result = await runNamedLinkTest({ ...input(h.port), ...bad }, h.deps);
    expect(codes(result).at(-1)).toBe(expected);
    expect([h.reserve.mock.calls.length, h.lane.start.mock.calls.length]).toEqual([0, 0]);
  });
  it("② the dashboard's own port, a port another program holds (the lane given back unused), a link open with other values, another tunnel", async () => {
    const dash = await rig();
    expect(codes(await runNamedLinkTest(input(19280), dash.deps)).at(-1)).toBe("origin:✗dashboard-port");
    const held = await rig();
    const other = createServer(); servers.push(other); await new Promise<void>(r => other.listen(held.port, "127.0.0.1", r));
    expect(codes(await runNamedLinkTest(input(held.port), held.deps)).at(-1)).toBe("origin:✗port-in-use");
    expect([held.lane.start.mock.calls.length, held.lane.stop.mock.calls.length, held.lane.releaseUnused.mock.calls.length]).toEqual([0, 0, 1]);
    const open = await rig({ reserve: () => ({ busy: "link-open" }) });
    expect(codes(await runNamedLinkTest(input(open.port), open.deps)).at(-1)).toBe("origin:✗link-open-other");
    const busy = await rig({ reserve: () => ({ busy: "other" }) });
    expect(codes(await runNamedLinkTest(input(busy.port), busy.deps)).at(-1)).toBe("origin:✗tunnel-busy");
  });
  it("② with the link open on exactly these values (protocol included): tested as it is — nothing reserved, its page is the proof", async () => {
    const asked: unknown[] = [];
    const h = await rig({ liveMarker: v => { asked.push(v); return v.hostname === HOST && v.token === TOKEN && v.protocol === "quic" ? "marker-of-the-open-link" : null; },
      fetchPage: async () => ({ status: 200, contentType: "text/html", body: "<p>marker-of-the-open-link</p>" }) });
    expect(codes(await runNamedLinkTest(input(h.port, { protocol: "quic" }), h.deps))).toEqual(["values:✓ok", "origin:✓live", "tunnel:✓live", "dns:✓ok", "reach:✓ok"]);
    expect([asked, h.reserve.mock.calls.length]).toEqual([[{ hostname: HOST, port: h.port, token: TOKEN, protocol: "quic" }], 0]);
  });
  it.each([
    ["named-auth-failed", "tunnel:✗auth"],
    ["named-connection-failed", "tunnel:✗network"],
    ["timeout", "tunnel:✗network"],
    ["no-url", "tunnel:✗stopped"],
    ["spawn-failed", "tunnel:✗stopped"],
    ["binary-missing", "tunnel:✗no-binary"],
    ["lease-held", "tunnel:✗tunnel-busy"],
  ])("③ the managed start answers %s → %s; what was started is stopped through the lane", async (kind, expected) => {
    const h = await rig({ start: async () => ({ ok: false, kind }) });
    const result = await runNamedLinkTest(input(h.port), h.deps);
    expect(codes(result).at(-1)).toBe(expected);
    expect([h.lane.stop.mock.calls.length, h.lane.releaseUnused.mock.calls.length, await portFree(h.port)]).toEqual([1, 0, true]);
  });
  it("③ a binary that cannot be prepared: nothing started, the lane given back", async () => {
    const h = await rig({ ensureBinary: async () => { throw new Error("download failed"); } });
    expect(codes(await runNamedLinkTest(input(h.port), h.deps)).at(-1)).toBe("tunnel:✗no-binary");
    expect([h.lane.start.mock.calls.length, h.lane.releaseUnused.mock.calls.length, await portFree(h.port)]).toEqual([0, 1, true]);
  });
  it("④ not in DNS (public resolver), the public resolver unreachable but the system finds it, neither can answer, only private answers", async () => {
    const notFound = Object.assign(new Error("queryA ENOTFOUND"), { code: "ENOTFOUND" }), timeout = Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" });
    const missing = await rig({ resolve4: async () => { throw notFound; } });
    expect(codes(await runNamedLinkTest(input(missing.port), missing.deps)).at(-1)).toBe("dns:✗dns-missing");
    const fallback = await rig({ resolve4: async () => { throw timeout; } });
    expect(codes(await runNamedLinkTest(input(fallback.port), fallback.deps)).at(-1)).toBe("reach:✓ok");
    const blocked = await rig({ resolve4: async () => { throw timeout; }, systemLookup: async () => { throw timeout; } });
    expect(codes(await runNamedLinkTest(input(blocked.port), blocked.deps)).at(-1)).toBe("dns:✗dns-failed");
    const privateOnly = await rig({ resolve4: async () => ["10.0.0.5"] });
    expect(codes(await runNamedLinkTest(input(privateOnly.port), privateOnly.deps)).at(-1)).toBe("dns:✗dns-missing");
  });
  it.each([
    ["502 from the edge", { status: 502 }, "reach:✗wrong-service"],
    ["530 (error 1033)", { status: 530 }, "reach:✗wrong-service"],
    ["404", { status: 404 }, "reach:✗route-missing"],
    ["200 without the nonce", { status: 200, body: "<p>some other site</p>" }, "reach:✗other-page"],
    ["a reset while the tunnel is up", { error: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) }, "reach:✗self-unreachable"],
    ["a timeout while the tunnel is up", { error: Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }) }) }, "reach:✗self-unreachable"],
    ["something else", { error: new Error("certificate has expired") }, "reach:✗reach-failed"],
  ])("⑤ %s", async (_why, answer: { status?: number; body?: string; error?: unknown }, expected) => {
    const h = await rig({ fetchPage: async () => { if (answer.error) throw answer.error; return { status: answer.status!, contentType: "text/html", body: answer.body ?? "" }; } });
    const result = await runNamedLinkTest(input(h.port), h.deps);
    expect(codes(result).slice(0, 4)).toEqual(["values:✓ok", "origin:✓ok", "tunnel:✓ok", "dns:✓ok"]);
    expect(codes(result).at(-1)).toBe(expected);
    expect([h.lane.stop.mock.calls.length, await portFree(h.port)]).toEqual([1, true]);
  });
  it("⑤ retries while the edge learns the new connector, then passes", async () => {
    const h = await rig({ reachMs: 2_000 });
    let n = 0; const edge = edgeTo(h.port);
    h.deps.fetchPage = async url => (++n < 3 ? { status: 530, contentType: "text/html", body: "" } : edge(url));
    expect(codes(await runNamedLinkTest(input(h.port), h.deps)).at(-1)).toBe("reach:✓ok");
    expect(n).toBe(3);
  });
  it("a protocol other than http2/quic/auto is http2", async () => {
    const h = await rig();
    await runNamedLinkTest(input(h.port, { protocol: "--evil" }), h.deps);
    expect((h.lane.start.mock.calls[0]![0] as { protocol: string }).protocol).toBe("http2");
  });
});

describe("#2907 review: bounded, cancelled before launch, ownership kept on an unproven stop", () => {
  it("(2) a DNS lookup that never answers is ended by the hard deadline, and everything is torn down", async () => {
    const h = await rig({ hardMs: 150, resolve4: async () => { throw Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" }); }, systemLookup: () => never() });
    const t0 = performance.now();
    const result = await runNamedLinkTest(input(h.port), h.deps);
    expect(codes(result).at(-1)).toBe("dns:✗timeout");
    expect(performance.now() - t0).toBeLessThan(1_500);
    expect([h.lane.stop.mock.calls.length, await portFree(h.port)]).toEqual([1, true]);
  });
  it("(2) bounded in live mode too: a DNS lookup that never answers while checking the open link", async () => {
    const h = await rig({ hardMs: 150, liveMarker: () => "marker", resolve4: async () => { throw Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" }); }, systemLookup: () => never() });
    const t0 = performance.now();
    expect(codes(await runNamedLinkTest(input(h.port), h.deps))).toEqual(["values:✓ok", "origin:✓live", "tunnel:✓live", "dns:✗timeout"]);
    expect([performance.now() - t0 < 1_500, h.reserve.mock.calls.length]).toEqual([true, 0]);
  });
  it("(2) a deadline during preparation is never followed by a start", async () => {
    const h = await rig({ hardMs: 100, ensureBinary: () => never() });
    expect(codes(await runNamedLinkTest(input(h.port), h.deps)).at(-1)).toBe("tunnel:✗timeout");
    expect([h.lane.start.mock.calls.length, h.lane.releaseUnused.mock.calls.length, await portFree(h.port)]).toEqual([0, 1, true]);
  });
  it("(2) a start that hangs is ended by the deadline, and still stopped through the lane", async () => {
    const h = await rig({ hardMs: 100, start: () => never() });
    expect(codes(await runNamedLinkTest(input(h.port), h.deps)).at(-1)).toBe("tunnel:✗timeout");
    expect(h.lane.stop.mock.calls.length).toBe(1);
  });
  it("(1) the admin's session ended before anything starts: nothing reserved; ended while preparing: nothing started", async () => {
    const early = await rig({ current: () => false });
    expect(codes(await runNamedLinkTest(input(early.port), early.deps)).at(-1)).toBe("origin:✗cancelled");
    expect(early.reserve.mock.calls.length).toBe(0);
    let signedIn = true;
    const late = await rig({ current: () => signedIn, ensureBinary: async () => { signedIn = false; return "/private/cloudflared"; } });
    expect(codes(await runNamedLinkTest(input(late.port), late.deps)).at(-1)).toBe("tunnel:✗cancelled");
    expect([late.lane.start.mock.calls.length, late.lane.releaseUnused.mock.calls.length]).toEqual([0, 1]);
  });
  it("#2907 r2: any step that throws is its closed failure, after the same cleanup (never a raw error)", async () => {
    const thrown = await rig({ start: async () => { throw Object.assign(new Error("EACCES: lease"), { code: "EACCES" }); } });
    expect(codes(await runNamedLinkTest(input(thrown.port), thrown.deps)).at(-1)).toBe("tunnel:✗stopped");
    expect([thrown.lane.stop.mock.calls.length, await portFree(thrown.port)]).toEqual([1, true]);
    const dnsThrows = await rig({ resolve4: async () => { throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }); }, systemLookup: async () => { throw "not an error"; } });
    dnsThrows.deps.resolve4 = () => { throw new Error("sync throw"); };
    expect(codes(await runNamedLinkTest(input(dnsThrows.port), dnsThrows.deps)).at(-1)).toBe("dns:✗dns-failed");
    const reachThrows = await rig({ fetchPage: () => { throw new Error("sync throw"); } });
    expect(codes(await runNamedLinkTest(input(reachThrows.port), reachThrows.deps)).at(-1)).toBe("reach:✗reach-failed");
    expect([reachThrows.lane.stop.mock.calls.length, await portFree(reachThrows.port)]).toEqual([1, true]);
  });
  it("(3) an unproven stop is reported, and the lane is not given back", async () => {
    const unproven = await rig({ stop: async () => ({ confirmed: false }) });
    const r1 = await runNamedLinkTest(input(unproven.port), unproven.deps);
    expect([codes(r1).at(-1), r1.cleanup, unproven.lane.releaseUnused.mock.calls.length]).toEqual(["reach:✓ok", "unconfirmed", 0]);
    const hangs = await rig({ cleanupMs: 100, stop: () => never() });
    const r2 = await runNamedLinkTest(input(hangs.port), hangs.deps);
    expect([r2.cleanup, hangs.lane.releaseUnused.mock.calls.length, await portFree(hangs.port)]).toEqual(["unconfirmed", 0, true]);
  });
});

describe("#2907 review: the production lane — the managed start (lease, proven stop) of a connector ready once registered", () => {
  function production(options: { output?: string | null; alive?: boolean; holder?: "dashboard"; registerMs?: number } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "agend-2906-lane-")); roots.push(dir);
    const child = new Child();
    if (options.alive) child.kill.mockImplementation(() => true);                       // signals sent, never an exit
    const spawned: Array<{ argv: string[]; env: Record<string, string> }> = [];
    const spawn = vi.fn((_bin: string, argv: string[], opts: { env: Record<string, string> }) => {
      spawned.push({ argv, env: opts.env });
      if (options.output !== null) setTimeout(() => child.say(options.output ?? "INF Registered tunnel connection connIndex=0\n"), 5);
      return child;
    });
    const probe = (pid: number) => ({ kind: "identified" as const, identity: `id-${pid}` });
    const lane = new TunnelPurposeLane(new ManagedTunnel({ dataDir: dir, probe, wait: async () => {}, graceMs: 1 }));
    if (options.holder) lane.reserve(options.holder, "open-link");
    const binary = join(dir, "cloudflared"); writeFileSync(binary, "#!/bin/sh\n", { mode: 0o755 });
    const reserve = namedTestLane(lane, { registerMs: options.registerMs ?? 300, provider: o => new CloudflaredProvider({ access: async () => {} /* #3009: preflight answered at once (timing-tight fixture) */, ...o, spawnProcess: spawn as never, probe, graceMs: 20, env: { PATH: "/usr/bin", HOST_SECRET: "x" } }) });
    return { lane, reserve, child, spawned, binary, dir };
  }
  const startInput = (binary: string, port: number, signal = new AbortController().signal) => ({ binary, hostname: HOST, token: TOKEN, protocol: "http2" as const, origin: new URL(`http://127.0.0.1:${port}`), signal });
  it("registered → ready; the token only in the environment; stopped with proof, and the lane is free again", async () => {
    const p = production();
    const held = p.reserve(); if ("busy" in held) throw new Error("busy");
    expect(p.lane.holder()).toBe("named-test");
    expect(await held.start(startInput(p.binary, 19282))).toMatchObject({ ok: true });
    const { argv, env } = p.spawned[0]!;
    expect([argv, env.TUNNEL_TOKEN === TOKEN, "HOST_SECRET" in env, argv.join(" ").includes(TOKEN)]).toEqual([["tunnel", "--no-autoupdate", "--config", "/dev/null", "--protocol", "http2", "run"], true, false, false]);
    expect(await held.stop()).toEqual({ confirmed: true });
    expect([p.child.kill.mock.calls[0]?.[0], p.lane.holder()]).toEqual(["SIGTERM", null]);
  });
  // M-2208 (Prism saw a 250 ms bound flake under a CPU cap): the budget is 10 s here, so "at once" is anything far
  // below it — < 2 s passes on a loaded runner, and a refusal that waits for the budget (10 s) still fails.
  it("a refused token is said at once (not after the registration budget); silence is a timeout", async () => {
    const refused = production({ output: "ERR Provided Tunnel token is not valid (unexpected end of JSON input)\n", registerMs: 10_000 });
    const a = refused.reserve(); if ("busy" in a) throw new Error("busy");
    const t0 = performance.now();
    expect(await a.start(startInput(refused.binary, 19282))).toEqual({ ok: false, kind: "named-auth-failed" });
    expect(performance.now() - t0).toBeLessThan(2_000);
    const quiet = production({ output: "" });
    const b = quiet.reserve(); if ("busy" in b) throw new Error("busy");
    expect(await b.start(startInput(quiet.binary, 19282))).toEqual({ ok: false, kind: "timeout" });
  }, 20_000);
  it("a connector whose stop cannot be proven keeps the lane held (no /web, no second test) until resolved", async () => {
    const p = production({ alive: true });
    const held = p.reserve(); if ("busy" in held) throw new Error("busy");
    expect(await held.start(startInput(p.binary, 19282))).toMatchObject({ ok: true });
    expect(await held.stop()).toEqual({ confirmed: false });
    expect([p.child.kill.mock.calls.map(c => c[0]), p.lane.holder(), "busy" in p.reserve()]).toEqual([["SIGTERM", "SIGKILL"], "named-test", true]);
  });
  it("#2907 r2: a managed start that throws (the lease write refused, EACCES) still stops through the lane, frees the port and the lane", async () => {
    const p = production();
    chmodSync(p.dir, 0o500);                                       // writes refused: the lease cannot be written
    try {
      const port = await freePort();
      const result = await runNamedLinkTest(input(port), { healthPort: 19280, ensureBinary: async () => p.binary, liveMarker: () => null,
        reserve: p.reserve, resolve4: async () => ["104.16.1.1"], systemLookup: async () => ({}), fetchPage: edgeTo(port), reachMs: 300, retryMs: 20 });
      expect([codes(result).at(-1), result.cleanup, await portFree(port), p.lane.holder(), p.spawned.length]).toEqual(["tunnel:✗stopped", undefined, true, null, 0]);
    } finally { chmodSync(p.dir, 0o700); }
  });
  it("an open link holds the lane: the test is told so", () => {
    expect(production({ holder: "dashboard" }).reserve()).toEqual({ busy: "link-open" });
  });
});

describe("M-4278 (the user, 12/9): ⑤ that can't reach, while the tunnel's configuration routes the hostname here, is a warning", () => {
  const unreachable = { fetchPage: async () => { throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }); } };
  const blockPage = { fetchPage: async () => ({ status: 403, contentType: "text/html", body: "<p>blocked by policy</p>" }) };
  it("a reset or a block page, with the connector's configuration proving the route: ⑤ is a warning, the reason logged", async () => {
    for (const answer of [unreachable, blockPage]) {
      const h = await rig({ ...answer, start: async () => ({ ok: true as const, routeProof: () => "ok" }) });
      const result = await runNamedLinkTest(input(h.port), h.deps);
      expect(result.steps.at(-1)).toEqual({ step: "reach", ok: true, code: "config-proven", warn: true });
      expect(result.routeProof).toBe("ok");
      expect([h.lane.stop.mock.calls.length, await portFree(h.port)]).toEqual([1, true]);
    }
  });
  it("no proof (no configuration, another port, not registered): the same ✗ as before, with why in the result for the log", async () => {
    for (const proof of ["no-config", "service", "not-registered"]) {
      const h = await rig({ ...unreachable, start: async () => ({ ok: true as const, routeProof: () => proof }) });
      const result = await runNamedLinkTest(input(h.port), h.deps);
      expect([codes(result).at(-1), result.routeProof]).toEqual(["reach:✗self-unreachable", proof]);
    }
    const old = await rig(unreachable);
    expect(codes(await runNamedLinkTest(input(old.port), old.deps)).at(-1)).toBe("reach:✗self-unreachable");
  });
  it("Fable #5010 F1: Cloudflare's own edge saying the hostname goes elsewhere fails as before, proof or not; its 403 or redirect warns", async () => {
    const cf = (status: number, body = "") => ({ fetchPage: async () => ({ status, contentType: "text/html", body, fromCloudflare: true }) });
    for (const [answer, expected] of [[cf(404), "reach:✗route-missing"], [cf(502), "reach:✗wrong-service"], [cf(530), "reach:✗wrong-service"],
      [cf(200, "<p>another fleet</p>"), "reach:✗other-page"], [cf(403), "reach:✓config-proven"], [cf(302), "reach:✓config-proven"]] as const) {
      const proof = vi.fn(() => "ok");
      const h = await rig({ ...answer, start: async () => ({ ok: true as const, routeProof: proof }) });
      expect(codes(await runNamedLinkTest(input(h.port), h.deps)).at(-1)).toBe(expected);
    }
    // The open link: Cloudflare serving another page there fails; a block page on the way warns.
    for (const [answer, expected] of [[cf(200, "<p>another fleet</p>"), "reach:✗other-page"], [blockPage, "reach:✓config-proven"],
      [{ fetchPage: async () => ({ status: 200, contentType: "text/html", body: "<p>blocked</p>" }) }, "reach:✓config-proven"]] as const) {
      const h = await rig({ ...answer, liveMarker: () => "marker-of-the-open-link", liveCheckedViaTunnel: () => true });
      expect(codes(await runNamedLinkTest(input(h.port), h.deps)).at(-1)).toBe(expected);
    }
  });
  it("the reach passing needs no proof (not asked)", async () => {
    const proof = vi.fn(() => "no-config");
    const h = await rig({ start: async () => ({ ok: true as const, routeProof: proof }) });
    expect(codes(await runNamedLinkTest(input(h.port), h.deps)).at(-1)).toBe("reach:✓ok");
    expect(proof).not.toHaveBeenCalled();
  });
  it("the open link on these values, opened through its tunnel's configuration: a warning; opened by its page: ✗ as before", async () => {
    for (const [viaTunnel, expected] of [[true, "reach:✓config-proven"], [false, "reach:✗self-unreachable"]] as const) {
      const asked: unknown[] = [];
      const h = await rig({ ...unreachable, liveMarker: () => "marker-of-the-open-link", liveCheckedViaTunnel: v => { asked.push(v); return viaTunnel; } });
      expect(codes(await runNamedLinkTest(input(h.port), h.deps)).at(-1)).toBe(expected);
      expect([asked, h.reserve.mock.calls.length]).toEqual([[{ hostname: HOST, port: h.port, token: TOKEN, protocol: "http2" }], 0]);
    }
  });
  it("the production lane: the test connector keeps reading its configuration after it registered (it comes after)", async () => {
    const config = (port: number) => `2026-12-09T04:00:01Z INF Updated to new configuration config=${JSON.stringify(JSON.stringify({ ingress: [{ hostname: HOST, service: `http://0.0.0.0:${port}` }, { service: "http_status:404" }] }))} version=4\n`;
    const dir = mkdtempSync(join(tmpdir(), "agend-4278-lane-")); roots.push(dir);
    const child = new Child();
    const probe = (pid: number) => ({ kind: "identified" as const, identity: `id-${pid}` });
    const lane = new TunnelPurposeLane(new ManagedTunnel({ dataDir: dir, probe, wait: async () => {}, graceMs: 1 }));
    const binary = join(dir, "cloudflared"); writeFileSync(binary, "#!/bin/sh\n", { mode: 0o755 });
    const seen: unknown[] = [];
    const reserve = namedTestLane(lane, { registerMs: 2_000, provider: o => { seen.push(o); return new CloudflaredProvider({ access: async () => {}, ...o,
      spawnProcess: (() => { setTimeout(() => child.say("2026-12-09T04:00:00Z INF Registered tunnel connection connIndex=0\n"), 5); return child; }) as never, probe, graceMs: 1 }); } });
    const held = reserve(); if ("busy" in held) throw new Error("busy");
    const started = await held.start({ binary, hostname: HOST, token: TOKEN, protocol: "http2", origin: new URL("http://127.0.0.1:19282"), signal: new AbortController().signal });
    if (!started.ok) throw new Error(started.kind);
    expect(seen[0]).toMatchObject({ registeredOnly: true, tunnelConfigFallback: true });
    expect(started.routeProof!()).toBe("no-config");
    child.say(config(19282));
    expect(started.routeProof!()).toBe("ok");
    child.say(config(19283));
    expect(started.routeProof!()).toBe("service");
    expect(await held.stop()).toEqual({ confirmed: true });
  });
});

describe("#2906 at launch: a registered tunnel whose self-probe cannot connect is this machine's network", () => {
  function fixture(log: string, error: unknown) {
    const dir = mkdtempSync(join(tmpdir(), "agend-2906-")); roots.push(dir);
    const binary = join(dir, "inert-cloudflared"); writeFileSync(binary, "#!/bin/sh\n", { mode: 0o755 });
    const child = new Child();
    const p = new CloudflaredProvider({ binaryName: binary, named: { hostname: HOST, token: TOKEN }, spawnProcess: (() => child) as never,
      probe: () => ({ kind: "gone" }), access: async () => {}, deadlineMs: 5, graceMs: 1,
      fetchPage: async () => { child.say(log); throw error; } });
    const ctx: TunnelStartContext = { sid: "inert2906", origin: new URL("http://127.0.0.1:19282"), pagePath: "/signin", readinessMarker: "m2906", expiresAt: Date.now() + 60_000, signal: new AbortController().signal };
    return { p, ctx };
  }
  const reset = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
  async function kind(log: string) {
    vi.useFakeTimers();
    const f = fixture(log, reset);
    const out = f.p.start(f.ctx).then(() => null, e => e);
    await vi.runAllTimersAsync();
    return (await out)?.errorKind;
  }
  it("registered (4 connections) + the self-probe reset → named-self-unreachable, even with transient dial errors in its output", async () => {
    expect(await kind("INF Registered tunnel connection connIndex=0\nINF Registered tunnel connection connIndex=1\nERR failed to dial edge: i/o timeout\n")).toBe("named-self-unreachable");
  });
  it("not registered + the same reset → named-connection-failed (the tunnel is down)", async () => {
    expect(await kind("ERR Failed to dial a quic connection: i/o timeout\n")).toBe("named-connection-failed");
    expect(await kind("")).toBe("named-connection-failed");
  });
  it("registered + a token refusal still says the token (output evidence wins)", async () => {
    expect(await kind("INF Registered tunnel connection connIndex=0\nERR Provided Tunnel token is not valid\n")).toBe("named-auth-failed");
  });
  it("the new reason reaches the progress line in both languages", () => {
    expect(failureOf("named-self-unreachable")).toBe("named-self-unreachable");
    expect(NAMED_TUNNEL_FAILURE_MESSAGES["named-self-unreachable"]).toMatch(/connected to Cloudflare, but this machine could not open its own address/);
    setLocale("en");
    expect(t("dashboard.progress.fail.named-self-unreachable")).toMatch(/^the tunnel is connected to Cloudflare, but the AgEnD computer can't open its own address — its network may block/);
    expect(t("dashboard.progress.fail.named-connection-failed")).toMatch(/^the tunnel could not connect to Cloudflare from the AgEnD computer — ask the network administrator/);
    setLocale("zh-TW");
    expect(t("dashboard.progress.fail.named-self-unreachable")).toMatch(/^通道已連上 Cloudflare，但 AgEnD 電腦打不開自己的網址 — 它所在的網路可能擋了/);
    expect(t("dashboard.progress.fail.named-connection-failed")).toMatch(/^AgEnD 電腦連不上 Cloudflare，通道沒有連線 — 請網路管理員/);
  });
});

describe("#2906 wording (the user: never 公司 / company)", () => {
  const literalCopy = (source: string) => {
    const out: string[] = [], ast = ts.createSourceFile("copy.ts", source, ts.ScriptTarget.Latest, true);
    const add = (text: string) => {
      // Ignore technical tokens/attributes, but retain copy displayed by fields, tooltips and accessibility labels.
      if (/^(?:\.?\.?\/)/.test(text) || text === "company-join-v1") return;
      out.push(text.replace(/<[^>]*>/g, tag => [...tag.matchAll(/\s(?:placeholder|title|aria-label|aria-description|alt)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
        .map(match => match[1] ?? match[2]).join(" ")));
    };
    const atClassAttribute = (prefix: string) => {
      // Track HTML context across every interpolation, including dynamic tag names.
      // A class= suffix in body text or inside a quoted title/ARIA value is visible copy.
      let inTag = false, quote = "";
      for (let i = 0; i < prefix.length; i++) {
        const ch = prefix[i]!;
        if (quote) { if (ch === quote) quote = ""; continue; }
        if (inTag) {
          if (ch === '"' || ch === "'") quote = ch;
          else if (ch === ">") inTag = false;
        } else if (prefix.startsWith("<!--", i)) {
          const end = prefix.indexOf("-->", i + 4);
          if (end < 0) return false;
          i = end + 2;
        } else if (ch === "<" && /[a-z\uFFFC]/i.test(prefix[i + 1] ?? "")) inTag = true;
      }
      return inTag && !quote && /\sclass(?:Name)?\s*=\s*$/.test(prefix);
    };
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
      if (ts.isStringLiteralLike(node)) { add(node.text); return; }
      if (ts.isTemplateExpression(node)) {
        add(node.head.text); let preceding = node.head.text;
        for (const part of node.templateSpans) {
          // An interpolated CSS class is a technical attribute too; visible title/ARIA expressions remain inspected.
          const classAttribute = ts.isTaggedTemplateExpression(node.parent) && ts.isIdentifier(node.parent.tag) && node.parent.tag.text === "html" && atClassAttribute(preceding);
          if (!classAttribute) visit(part.expression);
          add(part.literal.text); preceding += "\uFFFC" + part.literal.text;
        }
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(ast); return out;
  };
  const withoutApprovedHubSignIn = (file: string, source: string) => file === "src/ui/hub-strings.js"
    // #3423 permits company sign-in wording; M-3795's Leader requested the exact company-email hint.
    // Only each complete property line is exempt, never neighbouring copy or the whole dictionary.
    ? source.replace(/^\s*signInLead: ".*$/gm, "")
      .replace(/^\s*loginEmailHint: "(?:[^"\\]|\\.)*",[ \t]*$/gm, "")
    : source;
  it("limits the company-email hint exception to its own whole property line in the Hub dictionary", () => {
    const hint = '    loginEmailHint: "Sign in with your company email or AD account name.",';
    const source = 'const copy = {\n' + hint + '\n    network: "Company network",\n};';
    expect(literalCopy(withoutApprovedHubSignIn("src/ui/hub-strings.js", source))).toEqual(["Company network"]);
    expect(literalCopy(withoutApprovedHubSignIn("src/ui/other.js", source))).toContain("Sign in with your company email or AD account name.");
    const inline = 'const copy = {\n' + hint + ' network: "Company network",\n};';
    expect(literalCopy(withoutApprovedHubSignIn("src/ui/hub-strings.js", inline))).toContain("Company network");
  });
  it("checks visible copy rather than imports or interpolation variables, and still catches network marketing copy", () => {
    const copy = literalCopy('import x from "./hub-company-join.js"; const a = html`<p>${company.message}</p>`; const b = "Company network";');
    expect(copy.filter(s => /公司|\bcompany\b|\bcorporate\b/i.test(s))).toEqual(["Company network"]);
  });
  it("ignores conditional CSS class strings while retaining interpolated visible attributes", () => {
    const copy = literalCopy('const a = html`<${Frame} class=${embedded ? "form s-company-join" : "card s-company-join"} title=${"Company network"} />`;');
    expect(copy.filter(s => /公司|\bcompany\b|\bcorporate\b/i.test(s))).toEqual(["Company network"]);
  });
  it.each([
    'html`<p>class=${"Company network"}</p>`',
    'html`<button title="Network class=${"Company network"}">OK</button>`',
    'html`<button aria-label="Network class=${"Company network"}">OK</button>`',
  ])("keeps visible text that ends in class=: %s", template => {
    const copy = literalCopy("const a = " + template + ";");
    expect(copy.filter(s => /公司|\bcompany\b|\bcorporate\b/i.test(s))).toEqual(["Company network"]);
  });
  it("still inspects a non-HTML template with text that resembles a class attribute", () => {
    const copy = literalCopy('const message = `class=${"Company network"}`;');
    expect(copy.filter(s => /公司|\bcompany\b|\bcorporate\b/i.test(s))).toEqual(["Company network"]);
  });
  it.each(["placeholder", "title", "aria-label"])("keeps visible %s copy while ignoring technical HTML attributes", attribute => {
    const copy = literalCopy('import x from "./hub-company-join.js"; const a = html`<input class="company-field" data-company="company" ' + attribute + '="Company network" />`;');
    expect(copy.filter(s => /公司|\bcompany\b|\bcorporate\b/i.test(s))).toEqual(["Company network"]);
  });
  it("keeps network copy free of 公司/company/corporate; #3423 explicitly permits company sign-in wording", () => {
    const files = ["src/locale.ts", ...readdirSync("src/ui").filter(f => f.endsWith(".js")).map(f => `src/ui/${f}`),
      ...readdirSync("src/ui/shared").filter(f => f.endsWith(".js")).map(f => `src/ui/shared/${f}`)];
    // The later approved #3423 supplies this narrowly named dictionary, two confirmation messages and two search rows.
    // Other network/help/settings copy retains #2906; "corporate" has no exception.
    // #3511 localizes only this existing Hub connection sentence in the shared confirmation card.
    // Exact whole-line exceptions do not permit other company/network copy in the shell.
    // M-2921 (Hub UX U1, decision 428768a0): the one-input form's own dictionary (spec 1.1 messages E3/E9, the owner line) is
    // the same company sign-in wording, in a module of its own for upgrade skew.
    // B2 (#3658) describes company-account/group scope for the same join flow; it does not describe network access.
    const COMPANY_DICTIONARIES = new Set(["src/ui/hub-company-join-strings.js", "src/ui/hub-join-one-strings.js", "src/ui/hub-join-steps.js", "src/ui/hub-enrolment-code-strings.js"]);
    const hubSummary = new Set([
      "Connect this Fleet to Hub {0} using your company account. Agent sharing stays separate.",
      "以公司帳號將這個 Fleet 連接到 Hub {0}。分享 Agent 需另外選擇。",
    ]);
    const hits = files.flatMap(f => {
      // M-5866: the audit record's names for events of joining (`company-join.requested`) are keys, never on screen; their words are checked.
      const source = readFileSync(f, "utf8").replace(f === "src/ui/hub-audit-words.js" ? /^\s*"company-join\.[a-z-]+":(?=\[")/gm : /(?!)/, ' "join":').replace(/^\s*"hub\.companyJoin\.(?:confirm|repair)":.*$/gm, "")
        .replace(/^\s*\["hub\.company-(?:address|name)".*$/gm, "");
      const checkedSource = withoutApprovedHubSignIn(f, source);
      return literalCopy(checkedSource).filter(s => !(f === "src/ui/shared/app-shell.js" && hubSummary.has(s)) && (/\bcorporate\b/i.test(s) || !COMPANY_DICTIONARIES.has(f) && /公司|\bcompany\b/i.test(s))).map(s => `${f}: ${s.slice(0, 80)}`);
    });
    expect(hits).toEqual([]);
  });
});

describe("#2906 the route: admin only (over the public link too, M-3278), closed codes only", () => {
  async function api() {
    const token = "c".repeat(48), sessions = new WebSessionStore({});
    let gateway = false;
    const testNamedLink = vi.fn(async (_input: unknown) => ({ steps: [{ step: "values", ok: true, code: "ok" }], hostname: HOST, port: 19282 }));
    const ctx = { webToken: token, webSessions: sessions, testNamedLink, logger: { warn() {}, info() {}, debug() {}, error() {} } } as never;
    const server = createServer((req, res) => {
      if (gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "e".repeat(32), expectedOrigin: origin, isCurrent: () => true });
      if (!handleSettingsRequest(req, res, new URL(req.url!, origin), ctx)) { res.writeHead(404); res.end(); }
    });
    servers.push(server);
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const session = (tier: "admin" | "read" | "guest", surface: "local" | "gateway" = "local") => {
      const made = sessions.create({ tier, surface, label: "scratch", tokenEpoch: tokenEpoch(token), ...(surface === "gateway" ? { exposureId: "e".repeat(32) } : {}), ...(tier === "guest" ? { owner: { adapterId: "web", userId: "g" } } : {}) });
      last = made.sessionId;
      return { cookie: `${surface === "gateway" ? "__Host-" : ""}agend_session=${made.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(made.sessionId), "content-type": "application/json" } as Record<string, string>;
    };
    let last = "";
    const post = (headers: Record<string, string>, body: unknown) => new Promise<{ status: number; raw: string }>((resolve, reject) => {
      const req = request(origin + "/api/settings/public-link/test", { method: "POST", headers }, res => {
        let raw = ""; res.on("data", c => { raw += c; }); res.on("end", () => resolve({ status: res.statusCode!, raw }));
      }); req.on("error", reject); req.end(JSON.stringify(body));
    });
    /** Headers and the first chunk now; the rest of the body only after `between` ran. */
    const slow = (headers: Record<string, string>, body: unknown, between: () => void) => new Promise<{ status: number; raw: string }>((resolve, reject) => {
      const raw = JSON.stringify(body);
      const req = request(origin + "/api/settings/public-link/test", { method: "POST", headers }, res => {
        let out = ""; res.on("data", c => { out += c; }); res.on("end", () => resolve({ status: res.statusCode!, raw: out }));
      }); req.on("error", reject);
      req.write(raw.slice(0, 5));
      setTimeout(() => { between(); req.end(raw.slice(5)); }, 100);
    });
    return { post, slow, session, testNamedLink, sessions, lastSession: () => last, setGateway: (v: boolean) => { gateway = v; } };
  }
  it("an admin's request reaches the test with the typed token; the answer never carries it", async () => {
    const h = await api();
    const r = await h.post(h.session("admin"), { hostname: HOST, origin_port: "19282", protocol: "http2", token: TOKEN });
    expect(r.status).toBe(200);
    const asked = h.testNamedLink.mock.calls[0]![0] as Record<string, unknown> & { current: () => boolean };
    expect([asked.hostname, asked.port, asked.protocol, asked.token, asked.current()]).toEqual([HOST, "19282", "http2", TOKEN, true]);
    expect(r.raw).not.toContain(TOKEN);
    expect(JSON.parse(r.raw)).toEqual({ steps: [{ step: "values", ok: true, code: "ok" }], hostname: HOST, port: 19282 });
  });
  it("refused: a read or guest session and no session, here or over the public link; an admin's over the link is served (M-3278)", async () => {
    const h = await api();
    for (const headers of [h.session("read"), h.session("guest"), { "content-type": "application/json" }]) expect((await h.post(headers, { hostname: HOST })).status).toBeGreaterThanOrEqual(401);
    h.setGateway(true);
    for (const headers of [h.session("read", "gateway"), h.session("guest", "gateway"), { "content-type": "application/json" }]) expect((await h.post(headers, { hostname: HOST })).status).toBeGreaterThanOrEqual(401);
    expect(h.testNamedLink).not.toHaveBeenCalled();
    // M-3278 (decision 7933bf90): an admin session over the public link tests the named link as on the dashboard reached directly.
    const over = await h.post(h.session("admin", "gateway"), { hostname: HOST });
    expect(over.status).toBe(200);
    expect(h.testNamedLink).toHaveBeenCalledTimes(1);
  });
  it("#2907 review (1): a session revoked while its body is still arriving starts nothing (401)", async () => {
    const h = await api();
    const headers = h.session("admin");
    const r = await h.slow(headers, { hostname: HOST, origin_port: "19282", token: TOKEN }, () => { h.sessions.revokeById(h.lastSession()); });
    expect([r.status, JSON.parse(r.raw).error, h.testNamedLink.mock.calls.length]).toEqual([401, "no longer authorized", 0]);
  });
  it("#2907 review (1): the test is handed a check of the same admin, false once the session is revoked", async () => {
    const h = await api();
    let check: (() => boolean) | undefined;
    h.testNamedLink.mockImplementationOnce(async (i: unknown) => { check = (i as { current: () => boolean }).current; return { steps: [], hostname: HOST, port: 19282 }; });
    await h.post(h.session("admin"), { hostname: HOST });
    expect(check!()).toBe(true);
    h.sessions.revokeById(h.lastSession());
    expect(check!()).toBe(false);
  });
  it("one at a time: a second request while one runs is told so (409)", async () => {
    const h = await api();
    h.testNamedLink.mockResolvedValueOnce({ busy: true } as never);
    expect((await h.post(h.session("admin"), { hostname: HOST })).status).toBe(409);
  });
});
