// M-4214: a fixed public link behind a company firewall. Step ③ ("wait for the public address to answer") fetches the
// link's /signin through the public address from this machine and needs this exposure's marker (cloudflared.ts
// probeReady): that proves the hostname reaches this fleet — not a missing route (404), a wrong origin port (502) or
// another page (200 without the marker). Behind a firewall or DNS filter that fetch never gets an HTTP answer at all.
// Then, and only then, the tunnel itself may prove it: the connector registered, its output names no failure, and the
// configuration Cloudflare gave it ("Updated to new configuration", cloudflared 2026.9.3) routes exactly this hostname
// to this origin's port. The progress message says how it was checked.
// M-4278 (the user, 12/9): whatever the self-probe got instead — no answer, a block page, any answer that isn't the page —
// the configuration decides after the grace; the proof also takes 0.0.0.0 and a wildcard rule reached first to this same
// origin (leader 12/9); a failure says in daemon.log why the configuration didn't prove it.
import { syntheticTunnelToken } from "./helpers/named-tunnel-token.js";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudflaredProvider } from "../src/tunnel/cloudflared.js";
import { ingressRouteProof, ingressRoutesTo, latestNamedIngress, type NamedIngressRule } from "../src/tunnel/named-diagnostics.js";
import { PublicLinkProgressTracker, renderPublicLinkProgress } from "../src/public-link-progress.js";
import { PublicWebLink } from "../src/public-web-link.js";
import { PUBLIC_TUNNEL_TOKEN_ENV as ENV } from "../src/public-tunnel-config.js";
import { getLocale, setLocale } from "../src/locale.js";
import type { TunnelStartContext } from "../src/tunnel/types.js";

const TOKEN = syntheticTunnelToken();
const HOST = "agend.example.com";
const PORT = 19282;
const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** One line as cloudflared's console logger prints it: the config string Go-quoted (ASCII: the same as JSON's quoting). */
function configLine(ingress: Array<Record<string, string | undefined>>, version = 3): string {
  return `2026-12-07T04:00:00Z INF Updated to new configuration config=${JSON.stringify(JSON.stringify({ ingress, "warp-routing": { enabled: false } }))} version=${version}\n`;
}
const HERE = [{ hostname: HOST, service: `http://127.0.0.1:${PORT}` }, { service: "http_status:404" }];
const REGISTERED = "2026-12-07T04:00:00Z INF Registered tunnel connection connIndex=0 event=0 ip=198.41.200.13 location=tpe01 protocol=http2\n";
const rules = (ingress: Array<Record<string, string | undefined>>): NamedIngressRule[] => latestNamedIngress(configLine(ingress))!.slice();

describe("the connector's configuration: read and matched (M-4214)", () => {
  it("reads the ingress rules of the newest whole configuration line", () => {
    const out = REGISTERED + configLine([{ hostname: "old.example.com", service: "http://127.0.0.1:1" }], 2) + configLine(HERE, 3);
    expect(latestNamedIngress(out)).toEqual([{ hostname: HOST, path: "", service: `http://127.0.0.1:${PORT}` }, { hostname: "", path: "", service: "http_status:404" }]);
    // A line still being written (no end yet) is not read; the older whole one stands.
    expect(latestNamedIngress(configLine(HERE, 2) + configLine([{ hostname: HOST, service: "http://127.0.0.1:1" }], 3).slice(0, -12))?.[0]?.service).toBe(`http://127.0.0.1:${PORT}`);
  });
  it("only a line of its own counts: the same words inside another line's field are no line, an unreadable config is no proof", () => {
    const quotedInField = `2026-12-07T04:00:00Z ERR Request failed error=${JSON.stringify("x\n" + configLine(HERE).trim())}\n`;
    expect(latestNamedIngress(quotedInField)).toBeUndefined();
    expect(latestNamedIngress(`2026-12-07T04:00:00Z INF Updated to new configuration config="{\\"ingress\\":\\x41}" version=3\n`)).toBeNull();
    expect(latestNamedIngress(`2026-12-07T04:00:00Z INF Updated to new configuration config="{\\"warp-routing\\":{}}" version=3\n`)).toBeNull();
    expect(latestNamedIngress("")).toBeUndefined();
    // Fable #4907: a newer config that can't be read replaces the older one's proof (null), never leaves it standing.
    const many = Array.from({ length: 300 }, (_, i) => ({ hostname: `h${i}.example.com`, service: "http_status:404" }));
    expect(latestNamedIngress(configLine(HERE, 1) + configLine(many, 2))).toBeNull();
  });
  it("the first rule cloudflared would use must be exactly this hostname, no path, plain http to this machine's port", () => {
    expect(ingressRoutesTo(rules(HERE), HOST, String(PORT))).toBe(true);
    expect(ingressRoutesTo(rules([{ hostname: "AGEND.example.com", service: `http://localhost:${PORT}/` }]), HOST, String(PORT))).toBe(true);
    expect(ingressRoutesTo(rules([{ hostname: "other.example.com", service: "http://127.0.0.1:1" }, ...HERE]), HOST, String(PORT))).toBe(true);
    // M-4278 (leader 12/9): 0.0.0.0 is this machine; a wildcard reached first proves it when it sends to this same origin.
    expect(ingressRoutesTo(rules([{ hostname: HOST, service: `http://0.0.0.0:${PORT}` }]), HOST, String(PORT))).toBe(true);
    for (const origin of ["127.0.0.1", "localhost", "0.0.0.0"]) {
      expect(ingressRoutesTo(rules([{ hostname: "*.example.com", service: `http://${origin}:${PORT}` }, ...HERE]), HOST, String(PORT))).toBe(true);
    }
    for (const wrong of [
      [{ hostname: HOST, service: "http://127.0.0.1:19283" }],                     // another port
      [{ hostname: HOST, service: `https://127.0.0.1:${PORT}` }],                  // not our plain-http origin
      [{ hostname: HOST, service: `http://10.0.0.5:${PORT}` }],                    // another machine
      [{ hostname: HOST, service: `http://127.0.0.1:${PORT}/app` }],               // a path on the origin
      [{ hostname: HOST, path: "^/api", service: `http://127.0.0.1:${PORT}` }],    // a path rule
      [{ hostname: "*.example.com", service: "http://127.0.0.1:1" }, ...HERE],     // a wildcard reached first, to another origin
      [{ hostname: "*.example.com", path: "^/ui", service: `http://127.0.0.1:${PORT}` }, ...HERE], // a wildcard first, catching /ui
      [{ hostname: "*", service: `http://127.0.0.1:${PORT}` }, ...HERE],           // a catch-all first, even to this origin
      [{ hostname: HOST, service: `http://0.0.0.0:${PORT + 1}` }],                 // 0.0.0.0, another port
      [{ service: "http_status:404" }, ...HERE],                                   // the catch-all first
      [{ hostname: "other.example.com", service: `http://127.0.0.1:${PORT}` }],    // only another hostname
      [{ hostname: HOST, service: "hello_world" }],
    ]) expect(ingressRoutesTo(rules(wrong), HOST, String(PORT))).toBe(false);
  });
});

class Child extends EventEmitter {
  stdout = new Readable({ read() {} }); stderr = new Readable({ read() {} }); pid = 4214001;
  exitCode: number | null = null; signalCode: string | null = null;
  kill = vi.fn((signal?: string) => { if (this.exitCode === null) { this.exitCode = 0; this.signalCode = signal ?? null; this.emit("exit", 0, signal); this.emit("close"); } return true; });
  say(text: string) { this.stderr.emit("data", Buffer.from(text)); }
}
const coded = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
type Attempt = "reset" | "dns" | "hang" | "page" | 403 | 404 | 502 | "other-page" | { status: number; cf: true; body?: string };

/**
 * A named start whose connector says `log` once the first probe is made (an array: one output chunk each, in order), and
 * whose probes go as `attempts` (the last repeats).
 */
async function start(log: string | string[], attempts: Attempt[], opts: { fallback?: boolean } = {}) {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "agend-4214-")); roots.push(dir);
  const binary = join(dir, "inert-cloudflared"); writeFileSync(binary, "#!/bin/sh\n", { mode: 0o755 });
  const child = new Child();
  let n = 0;
  const fetchPage = async (_url: string, signal: AbortSignal) => {
    if (n === 0) for (const chunk of [log].flat()) child.say(chunk);
    const a = attempts[Math.min(n++, attempts.length - 1)]!;
    if (a === "reset") throw coded("ECONNRESET");
    if (a === "dns") throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${HOST}`), { code: "ENOTFOUND" }) });
    if (a === "hang") return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError", code: "ABORT_ERR" })), { once: true }));
    if (a === "page") return { status: 200, contentType: "text/html; charset=utf-8", body: "<html><body>m4214</body></html>" };
    if (a === "other-page") return { status: 200, contentType: "text/html", body: "<html>someone else</html>" };
    if (typeof a === "object") return { status: a.status, contentType: "text/html", body: a.body ?? "", fromCloudflare: true };
    return { status: a, contentType: "text/html", body: "" };
  };
  const p = new CloudflaredProvider({ binaryName: binary, named: { hostname: HOST, token: TOKEN }, spawnProcess: (() => child) as never,
    probe: () => ({ kind: "gone" }), access: async () => {}, graceMs: 1, fetchPage, ...(opts.fallback === false ? {} : { tunnelConfigFallback: true }) });
  const ctx: TunnelStartContext = { sid: "inert4214", origin: new URL(`http://127.0.0.1:${PORT}`), pagePath: "/signin", readinessMarker: "m4214",
    expiresAt: Date.now() + 120_000, signal: new AbortController().signal };
  const began = Date.now();
  let settledAt = 0;
  const out = p.start(ctx).then(h => { settledAt = Date.now() - began; return { handle: h, kind: undefined as string | undefined, message: undefined as string | undefined }; },
    e => { settledAt = Date.now() - began; return { handle: undefined, kind: e?.errorKind as string | undefined, message: e?.message as string | undefined }; });
  await vi.runAllTimersAsync();
  const r = await out;
  return { ...r, checkedVia: r.handle?.checkedVia, settledAt, attempts: n, child };
}

describe("step ③ behind a firewall: the tunnel's own configuration proves the route (M-4214)", () => {
  const PROOF = REGISTERED + configLine(HERE);
  it("connections reset (a firewall): opens, checked through the tunnel's configuration, after the grace and not before", async () => {
    const r = await start(PROOF, ["reset"]);
    expect([r.kind, r.checkedVia]).toEqual([undefined, "tunnel-config"]);
    expect(r.settledAt).toBeGreaterThanOrEqual(10_000);
    expect(r.settledAt).toBeLessThan(15_000);
    expect(r.handle!.pageUrl).toBe(`https://${HOST}/signin`);
  });
  it("this machine's DNS can't find the hostname (a DNS filter): opens the same way, no longer \"route missing\"", async () => {
    expect((await start(PROOF, ["dns"])).checkedVia).toBe("tunnel-config");
  });
  it("every attempt times out unanswered (packets dropped): opens the same way, after three attempts (not at the grace)", async () => {
    const r = await start(PROOF, ["hang"]);
    expect([r.checkedVia, r.attempts]).toEqual(["tunnel-config", 3]);
    expect(r.settledAt).toBeGreaterThanOrEqual(15_000);
  });
  it("the page itself answering is the proof, as before", async () => {
    const r = await start(PROOF, ["page"]);
    expect([r.kind, r.checkedVia, r.attempts]).toEqual([undefined, "page", 1]);
  });
  it("M-4278 (the user, 12/9): an answer that isn't the page and isn't Cloudflare's (a block page, 403, 404, 502) no longer decides: the configuration does", async () => {
    for (const answered of [404, 502, 403, "other-page"] as const) {
      for (const seq of [[answered], [answered, "reset"], ["reset", "reset", "reset", answered, "reset"]] as Attempt[][]) {
        const on = await start(PROOF, seq);
        expect([on.kind, on.checkedVia], String(seq)).toEqual([undefined, "tunnel-config"]);
        expect(on.settledAt).toBeGreaterThanOrEqual(10_000);
        // Without the fallback (and without proof, below) the same answers fail as they always did.
        expect((await start(PROOF, seq, { fallback: false })).kind).toBeTruthy();
      }
    }
    expect((await start(PROOF, [404], { fallback: false })).kind).toBe("named-route-missing");
    expect((await start(PROOF, [502], { fallback: false })).kind).toBe("named-origin-unreachable");
    expect((await start(PROOF, ["other-page"], { fallback: false })).kind).toBe("named-hostname-mismatch");
  });
  it("Fable #5010 F1: Cloudflare's own edge saying the hostname goes elsewhere (another page, 404, 502, 530) still decides, proof or not", async () => {
    const cf = (status: number, body?: string) => ({ status, cf: true as const, ...(body ? { body } : {}) });
    for (const [answer, kind] of [[cf(200, "<html>another fleet</html>"), "named-hostname-mismatch"], [cf(404), "named-route-missing"],
      [cf(502), "named-origin-unreachable"], [cf(530), "readiness-failed"]] as const) {
      expect((await start(PROOF, [answer])).kind, String(answer.status)).toBe(kind);
      // Later attempts may change the reason (as they did before #4907); the link never opens.
      for (const seq of [[answer, "reset"], ["reset", "reset", "reset", answer, "reset"]] as Attempt[][]) {
        const r = await start(PROOF, seq);
        expect([r.handle, !!r.kind], `${answer.status} ${seq.length}`).toEqual([undefined, true]);
      }
    }
  });
  it("Fable #5010 F1: Cloudflare's other answers (a 403 challenge, a redirect) leave it to the configuration; the log counts them", async () => {
    for (const status of [403, 302, 429]) {
      const r = await start(PROOF, [{ status, cf: true }]);
      expect([r.kind, r.checkedVia], String(status)).toEqual([undefined, "tunnel-config"]);
      expect(r.handle!.selfProbe).toMatch(new RegExp(`^HTTP ${status} \\((\\d+) answered, \\1 from Cloudflare\\)$`));
    }
  });
  it("M-4278: with no proof, an answer still fails with the reason it has today", async () => {
    const elsewhere = REGISTERED + configLine([{ hostname: HOST, service: "http://127.0.0.1:19283" }]);
    expect((await start(elsewhere, [404])).kind).toBe("named-route-missing");
    expect((await start(elsewhere, [502])).kind).toBe("named-origin-unreachable");
    expect((await start(elsewhere, ["other-page"])).kind).toBe("named-hostname-mismatch");
    expect((await start(REGISTERED, [403])).handle).toBeUndefined();
  });
  it("no proof from the tunnel, no opening: what fails today still fails, with the same reasons", async () => {
    // A configuration routing elsewhere, or none at all.
    expect((await start(REGISTERED + configLine([{ hostname: HOST, service: "http://127.0.0.1:19283" }]), ["reset"])).kind).toBe("named-self-unreachable");
    expect((await start(REGISTERED, ["reset"])).kind).toBe("named-self-unreachable");
    expect((await start(REGISTERED + configLine([{ hostname: "other.example.com", service: `http://127.0.0.1:${PORT}` }]), ["dns"])).kind).toBe("named-route-missing");
    // Not registered: the tunnel is down, whatever its configuration says.
    expect((await start(configLine(HERE), ["reset"])).kind).toBe("named-connection-failed");
    // Its own output names a failure.
    expect((await start(PROOF + "2026-12-07T04:00:01Z ERR Unable to reach the origin service. The service may be down error=\"dial tcp 127.0.0.1:19282: connect: connection refused\"\n", ["reset"])).kind).toBe("named-origin-unreachable");
  });
  it("an unreadable newer configuration takes the older one's proof away (Fable #4907)", async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ hostname: `h${i}.example.com`, service: "http_status:404" }));
    // Each in its own output chunk, as cloudflared prints them: v1 is read first, then v2 must replace it.
    expect((await start([REGISTERED, configLine(HERE, 1), configLine(many, 2)], ["reset"])).kind).toBe("named-self-unreachable");
    expect((await start(REGISTERED + configLine(HERE, 1) + configLine(many, 2), ["reset"])).kind).toBe("named-self-unreachable");
    // and a readable one after it brings the proof back
    expect((await start([REGISTERED, configLine(many, 2), configLine(HERE, 3)], ["reset"])).checkedVia).toBe("tunnel-config");
  });
  it("only where it is asked for: without tunnelConfigFallback the same start fails as before", async () => {
    expect((await start(PROOF, ["reset"], { fallback: false })).kind).toBe("named-self-unreachable");
  });
});

describe("M-4278: the wider proof, and why it didn't prove it", () => {
  it("path rules (Fable #5010 F2): passed over only when provably outside every path the link serves; anything else refuses", () => {
    // The structure of the colleague's routes (public-link-5-1209), names replaced: another hostname, then a path rule
    // for this hostname to another service, then this hostname to AgEnD.
    const colleague = [
      { hostname: "www.example01.test", service: "http://127.0.0.1:19281" },
      { hostname: "www.example.test", path: "^/dujie(/.*)?$", service: "http://127.0.0.1:4300" },
      { hostname: "www.example.test", service: "http://localhost:19282" },
    ];
    expect(ingressRouteProof(rules(colleague), "www.example.test", "19282")).toBe("ok");
    const before = (path: string) => ingressRouteProof(rules([{ hostname: HOST, path, service: "http://127.0.0.1:4300" }, ...HERE]), HOST, String(PORT));
    for (const outside of ["^/dujie(/.*)?$", "^/dujie", "^/dujie/", "^/dujie$", "^/blog(/.*)?$", "^/docs(?:/.*)?$", "^/x\\.php$", "^/ui2$", "^/shop\\/cart"]) {
      expect(before(outside), outside).toBe("ok");
    }
    // Fable's probes (unanchored, a later segment, a suffix, a prefix of ours), RE2-only syntax, and doubt of any kind.
    for (const refused of ["/events", "^/ui/.+", "\\.js$", "^/assets/.", "^/view/.", "blog", "\\A/ui", "[[:alpha:]]", "^/(?i)UI",
      "^/", "^/$", "^/ui", "^/signin", "^/api/", "^/auth", "^/view", "^/sw\\.js", "^/favicon", "^/a", "^/u/", "^/s", "^/settings", "^/stop/", "^/pre", "^/preview$", "^/preview(/.*)?$", "^/preview/status",
      "^/dujie|ui", "^/dujie(/a|b)", "^/dujie.*", "^/dujie?", "^/du[j]ie", "^\\/dujie", ".*", "(", `^/dujie${"x".repeat(1030)}`]) {
      expect(before(refused), refused).toBe("path");
    }
    // Passed over, it still needs a rule for the rest: a path rule alone is no route for the link.
    expect(ingressRouteProof(rules([{ hostname: HOST, path: "^/dujie", service: `http://127.0.0.1:${PORT}` }]), HOST, String(PORT))).toBe("no-rule");
  });
  it("the link's top-level segments are pinned to what the public gateway serves", async () => {
    const { PUBLIC_LINK_SEGMENTS } = await import("../src/tunnel/named-diagnostics.js");
    const { isPublicWebRoute } = await import("../src/public-web-gateway.js");
    const { readFileSync } = await import("node:fs");
    const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
    const gateway = read("public-web-gateway.ts"), route = gateway.slice(gateway.indexOf("export function isPublicWebRoute"), gateway.indexOf("export function createPublicWebGateway"));
    const sources = [route, read("web-icons.ts").slice(0, read("web-icons.ts").indexOf("export function isWebIconPath")), read("web-shell-routes.ts")];
    const found = new Set<string>();
    for (const text of sources) {
      for (const m of text.matchAll(/["'`]\/([A-Za-z0-9._~-]+)/g)) found.add(m[1]!);
      for (const m of text.matchAll(/\^\\\/([A-Za-z0-9_~-]+)/g)) found.add(m[1]!);
    }
    expect(found.size).toBeGreaterThan(5);
    // Two words the scan reads that aren't routes of the link: a comment naming a protocol kept off it, and the suffix
    // a helper appends under /api/hub/member/agents. Both are checked as not served below.
    const notRoutes = ["runtime", "changes"];
    expect([...found].filter(seg => !PUBLIC_LINK_SEGMENTS.includes(seg) && !notRoutes.includes(seg)).sort()).toEqual([]);
    // Every listed segment is one the gateway or the Hub's icons serve something under (none is stale).
    for (const seg of PUBLIC_LINK_SEGMENTS) expect([...found], seg).toContain(seg);
    expect([isPublicWebRoute("GET", "/settings"), isPublicWebRoute("POST", "/stop/dev")]).toEqual([true, true]);
    // And what it doesn't list, it doesn't serve.
    for (const seg of ["dujie", "blog", "events", "docs", "x.php", ...notRoutes]) for (const method of ["GET", "POST"]) {
      expect(isPublicWebRoute(method, `/${seg}`) || isPublicWebRoute(method, `/${seg}/x`) || isPublicWebRoute(method, `/${seg}/v1/x`), seg).toBe(false);
    }
  });
  it("0.0.0.0 counts as this machine, except on Windows (Fable #5010)", () => {
    const zero = rules([{ hostname: HOST, service: `http://0.0.0.0:${PORT}` }]);
    expect([ingressRouteProof(zero, HOST, String(PORT), "linux"), ingressRouteProof(zero, HOST, String(PORT), "win32")]).toEqual(["ok", "service"]);
  });
  it("the colleague's routes open the link through the configuration", async () => {
    const colleague = [
      { hostname: "www.example01.test", service: "http://127.0.0.1:19281" },
      { hostname: HOST, path: "^/dujie(/.*)?$", service: "http://127.0.0.1:4300" },
      { hostname: HOST, service: `http://localhost:${PORT}` },
    ];
    expect((await start(REGISTERED + configLine(colleague), ["reset"])).checkedVia).toBe("tunnel-config");
  });
  it("each refusal has its closed reason", () => {
    expect(ingressRouteProof(rules(HERE), HOST, String(PORT))).toBe("ok");
    expect(ingressRouteProof(rules([{ hostname: "other.example.com", service: `http://127.0.0.1:${PORT}` }]), HOST, String(PORT))).toBe("no-rule");
    expect(ingressRouteProof(rules([{ service: "http_status:404" }, ...HERE]), HOST, String(PORT))).toBe("other-rule-first");
    expect(ingressRouteProof(rules([{ hostname: HOST, path: "^/api", service: `http://127.0.0.1:${PORT}` }]), HOST, String(PORT))).toBe("path");
    expect(ingressRouteProof(rules([{ hostname: "*.example.com", service: `http://127.0.0.1:${PORT + 1}` }, ...HERE]), HOST, String(PORT))).toBe("service");
    expect(ingressRouteProof(rules([{ hostname: HOST, service: "not a url" }]), HOST, String(PORT))).toBe("service");
  });
  it("0.0.0.0, or a wildcard to this same origin reached first: opens through the configuration", async () => {
    expect((await start(REGISTERED + configLine([{ hostname: HOST, service: `http://0.0.0.0:${PORT}` }]), ["reset"])).checkedVia).toBe("tunnel-config");
    expect((await start(REGISTERED + configLine([{ hostname: "*.example.com", service: `http://localhost:${PORT}` }, ...HERE]), [403])).checkedVia).toBe("tunnel-config");
    expect((await start(REGISTERED + configLine([{ hostname: "*", service: `http://127.0.0.1:${PORT}` }]), ["reset"])).kind).toBe("named-self-unreachable");
  });
  it("a failure's message says why the configuration didn't prove it and what this machine's requests got (closed words, no token)", async () => {
    const none = await start(REGISTERED, ["reset"]);
    expect(none.message).toMatch(/ \[route proof: no-config; this machine's own request: no answer ×\d+\]$/);
    expect((await start(REGISTERED + configLine([{ hostname: HOST, service: "http://127.0.0.1:19283" }]), [403])).message)
      .toMatch(/\[route proof: service; this machine's own request: HTTP 403 \(\d+ answered, 0 from Cloudflare\)\]$/);
    expect((await start(REGISTERED + configLine([{ hostname: HOST, service: "http://127.0.0.1:19283" }]), [403, "reset"])).message)
      .toMatch(/\[route proof: service; this machine's own request: HTTP 403 \(1 answered, 0 from Cloudflare\), no answer ×\d+\]$/);
    expect((await start(configLine(HERE), ["reset"])).message).toContain("[route proof: not-registered;");
    for (const r of [none]) expect(r.message).not.toContain(TOKEN);
    // Without the fallback, the message is the fixed one as before.
    expect((await start(REGISTERED, ["reset"], { fallback: false })).message).not.toContain("route proof");
  });
  it("a /web link's connector stops reading its output once open (only Test connection's keeps reading its configuration)", async () => {
    const r = await start(REGISTERED, ["page"]);
    expect(r.handle!.routeProof!(HOST, String(PORT))).toBe("no-config");
    r.child.say(configLine(HERE));
    expect(r.handle!.routeProof!(HOST, String(PORT))).toBe("no-config");
  });
  it("opened through the configuration: the handle says what this machine's requests got", async () => {
    const r = await start(REGISTERED + configLine(HERE), [403, "reset"]);
    expect(r.handle!.selfProbe).toMatch(/^HTTP 403 \(1 answered, 0 from Cloudflare\), no answer ×\d+$/);
    expect((await start(REGISTERED + configLine(HERE), ["page"])).handle!.selfProbe).toBeUndefined();
  });
});

describe("the public link: the fixed link asks for it, and the message says how it was checked (M-4214)", () => {
  function rig(checkedVia?: "page" | "tunnel-config") {
    process.env[ENV] = TOKEN;
    const dir = mkdtempSync(join(tmpdir(), "agend-4214-link-")); roots.push(dir);
    const web: any = { public_link: { hostname: HOST, tunnel_token_env: ENV, origin_port: PORT } };
    const gateway = { listen: vi.fn(async () => new URL(`http://127.0.0.1:${PORT}`)), setHost: vi.fn(), close: vi.fn(), readinessMarker: "marker", server: {} };
    const handle = { pageUrl: `https://${HOST}/signin`, onUnexpectedExit: () => () => {}, ...(checkedVia ? { checkedVia } : {}),
      ...(checkedVia === "tunnel-config" ? { selfProbe: "HTTP 403 (4 answered)" } : {}) };
    const reservation = { start: vi.fn(async (_p: unknown, ctx: any) => { ctx.onCandidateHost(HOST); return { ok: true, handle }; }), stop: vi.fn(async () => ({ confirmed: true })) };
    const log = vi.fn();
    const link = new PublicWebLink({ dataDir: dir, web: () => web, permitted: () => true, reserve: () => reservation as any,
      createGateway: (() => gateway) as any, ensure: async () => ({ path: "/inert", source: "agend" }), log, revoke: vi.fn() });
    return { link, reservation, log };
  }
  const owner = { adapterId: "discord", userId: "admin", chatId: "admin", binding: {} } as any;
  it("the fixed link's provider is built with the fallback on", async () => {
    const f = rig("page");
    expect(await f.link.deliver(owner, async () => true)).toBe(true);
    expect((f.reservation.start.mock.calls[0]![0] as any).opts).toMatchObject({ named: { hostname: HOST }, tunnelConfigFallback: true });
  });
  it("checked through the tunnel: the progress carries it and the daemon log says so; checked by the page: neither", async () => {
    let last: any;
    const t = rig("tunnel-config");
    expect(await t.link.deliver(owner, async () => true, p => { last = p; })).toBe(true);
    expect(last.checkedVia).toBe("tunnel-config");
    // M-4278: Test connection on the open link's values warns instead of failing.
    const values = { hostname: HOST, port: PORT, token: TOKEN, protocol: "http2" };
    expect([t.link.liveNamedMarker(values), t.link.liveNamedCheckedViaTunnel(values)]).toEqual(["marker", true]);
    expect(t.log.mock.calls.find(c => c[0] === "address checked through the tunnel's configuration (this machine couldn't open the page)")?.[2])
      .toBe("this machine's own request: HTTP 403 (4 answered)");
    const pg = rig("page");
    expect(await pg.link.deliver(owner, async () => true, p => { last = p; })).toBe(true);
    expect(last.checkedVia).toBeUndefined();
    expect(pg.link.liveNamedCheckedViaTunnel({ hostname: HOST, port: PORT, token: TOKEN, protocol: "http2" })).toBe(false);
    expect(pg.log.mock.calls.map(c => c[0]).join("\n")).not.toContain("tunnel's configuration");
  });
  it("M-4278: a failed fixed link logs why the configuration didn't prove it (the provider's closed words)", async () => {
    const f = rig();
    const said = "The named tunnel is connected to Cloudflare, but this machine could not open its own address; this machine's network may block the hostname or its DNS.";
    f.reservation.start.mockImplementationOnce(async (_p: unknown, ctx: any) => { ctx.onCandidateHost(HOST);
      return { ok: false, errorKind: "named-self-unreachable", message: `${said} [route proof: no-config; this machine's own request: no answer ×9]`, leaseHeld: false } as any; });
    await f.link.deliver(owner, async () => true).catch(() => false);
    expect(f.log.mock.calls.find(c => c[0] === "startup failed: named-self-unreachable")?.[2]).toBe(`${said} [route proof: no-config; this machine's own request: no answer ×9]`);
    // Anything else in that message (not the fixed sentence first) is not logged: the fixed sentence is.
    const g = rig();
    g.reservation.start.mockImplementationOnce(async () => ({ ok: false, errorKind: "named-self-unreachable", message: "raw vendor text", leaseHeld: false }) as any);
    await g.link.deliver(owner, async () => true).catch(() => false);
    expect(g.log.mock.calls.find(c => c[0] === "startup failed: named-self-unreachable")?.[2]).toBe(said);
  });
  it("the message: a plain note under the steps, in both languages; none once a step failed", () => {
    const before = getLocale();
    try {
      let now = 0;
      const tracker = new PublicLinkProgressTracker(() => now, () => {}, true);
      tracker.installChecked(false, "2026.9.3"); tracker.begin("tunnel"); now = 2_000; tracker.begin("address"); now = 14_000;
      tracker.checkedThroughTunnel(); tracker.complete();
      setLocale("en");
      const en = renderPublicLinkProgress(tracker.snapshot, now, "Sent.");
      expect(en.split("\n").slice(-3)).toEqual([
        "Opened. The AgEnD computer's network can't open the address, so it was checked through Cloudflare's tunnel settings instead. Other networks, such as a phone on mobile data, should open it.",
        "", "Sent."]);
      expect(en).toContain("✅ ⑤ Wait for the public address to answer · 12 s");
      setLocale("zh-TW");
      expect(renderPublicLinkProgress(tracker.snapshot, now)).toContain("已開啟。AgEnD 電腦的網路打不開這個網址，所以改用 Cloudflare 的通道設定確認。其他網路（例如手機行動網路）應該可以開啟。");
      const failed = new PublicLinkProgressTracker(() => now, () => {}, true);
      failed.begin("address"); failed.fail("named-route-missing"); failed.checkedThroughTunnel();
      expect(failed.snapshot.checkedVia).toBeUndefined();
    } finally { setLocale(before); }
  });
});
