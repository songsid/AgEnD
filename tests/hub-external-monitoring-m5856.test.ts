/**
 * M-5856: Hub external-address monitoring, spike alerts, Hub-wide hourly external code cap,
 * new-browser notice email, get_fleet_status exposure, old-tab safety, and downgrade safety.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { maskNetwork, requestNetwork } from "../src/hub/device-gate/address.js";
import {
  EXTERNAL_CODE_CAP_DEFAULT,
  EXTERNAL_USAGE_MAX_NETWORKS_PER_HOUR,
  HubExternalUsage,
  isCoarseNetwork,
  type ExternalSpike,
} from "../src/hub/device-gate/external-usage.js";
import { newBrowserMail } from "../src/hub/device-gate/page.js";
import { HUB_HTTP_MIGRATIONS } from "../src/hub/http/schema.js";
import type { DirectoryLookupResult } from "../src/hub/directory/types.js";
import { externalSpikeText, HubExternalSpikeAttention } from "../src/hub-address-attention.js";
import { setLocale, t } from "../src/locale.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { fakeSmtp } from "./support/hub-email-smtp.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const OUT = "https://hub.example.org", HOST = "hub.example.org";
const OUT2 = "https://hub2.example.org";
let closing: (() => Promise<unknown>)[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const close of closing.reverse()) await close();
  closing = [];
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  setLocale("en");
});

function tmpDir() {
  const d = mkdtempSync(join(tmpdir(), "m5856-"));
  dirs.push(d);
  return d;
}

describe("M-5856: coarse network masking & shared source-network function", () => {
  it("masks IPv4 to /24, keeps IPv6 /64, and uses the exact same inputs as rate limits", () => {
    expect(maskNetwork("203.0.113.42")).toBe("203.0.113.0/24");
    expect(maskNetwork("2001:db8:1:2::/64")).toBe("2001:db8:1:2::/64");
    expect(maskNetwork("other")).toBe("other");
    expect(maskNetwork("")).toBe("");

    const plain = requestNetwork("::ffff:203.0.113.99", undefined);
    expect(plain.limitKey).toBe("203.0.113.99\n");
    expect(plain.coarse).toBe("203.0.113.0/24");
    expect(plain.coarse).not.toContain("99");

    // With CF-Connecting-IP present, BOTH peer and header are masked and retained (no spoofable trust bypass).
    const proxied = requestNetwork("127.0.0.1", "198.51.100.77");
    expect(proxied.limitKey).toBe("127.0.0.1\n198.51.100.77");
    expect(proxied.coarse).toBe("127.0.0.0/24 / 198.51.100.0/24");
    expect(proxied.coarse).not.toContain("77");

    // Public attacker spoofing CF-Connecting-IP still shows their own real /24 peer prefix.
    const spoofed = requestNetwork("192.0.2.88", "203.0.113.5");
    expect(spoofed.coarse).toBe("192.0.2.0/24 / 203.0.113.0/24");

    // Garbage header never echoes raw text.
    const junk = requestNetwork("203.0.113.10", "<script>alert(1)</script>");
    expect(junk.coarse).toBe("203.0.113.0/24 / other");
    expect(isCoarseNetwork(junk.coarse)).toBe(true);
    expect(isCoarseNetwork("203.0.113.10")).toBe(false);
  });
});

describe("M-5856: bounded 24h storage, retention, persistence, spikes, and Hub-wide cap", () => {
  it("tracks 1h and 24h windows, bounds networks to 64/hour, prunes >24h, and persists mode 0600 without full IPs", () => {
    const dir = tmpDir(), file = join(dir, "hub", "external-usage.json");
    let now = Date.UTC(2026, 11, 29, 10, 0);
    const spikes: ExternalSpike[] = [];
    const usage = new HubExternalUsage(file, [OUT, OUT2], [OUT], () => 60, () => now, s => spikes.push(s));

    // Record 4 events on 203.0.113.0/24 first, then 63 more distinct /24s (reaching cap=64) + 10 overflow → "other": 10.
    usage.record(OUT, "codesSent", "203.0.113.0/24");
    usage.record(OUT, "codesSent", "203.0.113.0/24");
    usage.record(OUT, "codesVerified", "203.0.113.0/24");
    usage.record(OUT, "newBrowsers", "203.0.113.0/24");
    for (let i = 0; i < EXTERNAL_USAGE_MAX_NETWORKS_PER_HOUR + 9; i++) {
      usage.record(OUT, "signIns", `10.0.${i}.0/24`);
    }
    usage.flush();

    expect(statSync(file).mode & 0o777).toBe(0o600);
    const raw = readFileSync(file, "utf8");
    expect(raw).not.toMatch(/\d+\.\d+\.\d+\.[1-9]\d*\/24/);

    // Reload from disk across restart: counts and 1h cap timestamps survive.
    const reloaded = new HubExternalUsage(file, [OUT, OUT2], [OUT], () => 60, () => now);
    const snap = reloaded.snapshot();
    expect(snap.codesSent1h).toBe(2);
    const addr = snap.addresses.find(a => a.origin === OUT)!;
    expect(addr.last1h).toMatchObject({ codesSent: 2, codesVerified: 1, newBrowsers: 1, signIns: EXTERNAL_USAGE_MAX_NETWORKS_PER_HOUR + 9 });
    expect(addr.topNetworks1h[0]).toEqual({ network: "other", count: 10 });
    expect(addr.topNetworks1h[1]).toEqual({ network: "203.0.113.0/24", count: 4 });
    expect(addr.topNetworks1h).toHaveLength(5);

    // Advance 2 hours: 1h clears, 24h retains.
    now += 2 * 3_600_000;
    const after2h = reloaded.snapshot();
    expect(after2h.codesSent1h).toBe(0);
    expect(after2h.addresses[0]!.last1h.codesSent).toBe(0);
    expect(after2h.addresses[0]!.last24h.codesSent).toBe(2);

    // Advance past 24h: strictly pruned.
    now += 23 * 3_600_000;
    const after25h = reloaded.snapshot();
    expect(after25h.addresses[0]!.last24h.codesSent).toBe(0);
    expect(after25h.addresses[0]!.topNetworks24h).toEqual([]);
    reloaded.close();
  });

  it("fires spike alerts once per hour per (origin, kind) and reserves concurrent sends atomically against the cap", () => {
    let now = Date.UTC(2026, 11, 29, 12, 0);
    const spikes: ExternalSpike[] = [];
    const usage = new HubExternalUsage(null, [OUT], [OUT], () => 5, () => now, s => spikes.push(s));

    // Concurrent reservation cannot overshoot cap=5.
    const reserved = Array.from({ length: 8 }, () => usage.reserveExternalCode());
    expect(reserved.filter(Boolean)).toHaveLength(5);
    for (let i = 0; i < 5; i++) {
      usage.releaseExternalCode();
      usage.record(OUT, "codesSent", "203.0.113.0/24");
    }
    expect(usage.canSendExternalCode()).toBe(false);
    expect(usage.snapshot().externalSendsPaused).toBe(true);
    expect(usage.snapshot().pausedUntil).toBe(now + 3_600_000);
    expect(spikes.filter(s => s.kind === "cap_hit")).toHaveLength(1);

    // Unknown names spike (>=20 in 1h), debounced to once per hour.
    for (let i = 0; i < 25; i++) usage.record(OUT, "unknownNames", "198.51.100.0/24");
    expect(spikes.filter(s => s.kind === "unknown_names")).toHaveLength(1);

    // After 1 hour, cap pause clears and spike can fire again.
    now += 3_600_000 + 1;
    expect(usage.canSendExternalCode()).toBe(true);
    expect(usage.snapshot().externalSendsPaused).toBe(false);
  });

  it("keeps hub_schema unchanged (downgrade safety)", () => {
    expect(HUB_HTTP_MIGRATIONS.some(m => m.component.includes("5856"))).toBe(false);
  });
});

describe("M-5856: new-browser notice email copy (EN + zh-TW, known & unknown browser)", () => {
  it("matches approved EN and zh-TW copy with zero clickable links", () => {
    const enKnown = newBrowserMail("en", { hub: "Team Hub", host: "hub.example.org", browser: "Chrome on Windows", time: "Dec 29, 2026, 10:00 AM" });
    expect(enKnown.subject).toBe("[Team Hub] A new browser was registered for your account");
    expect(enKnown.text).toContain("A new browser was confirmed for your account on Team Hub: Chrome on Windows at hub.example.org (Dec 29, 2026, 10:00 AM).");
    expect(enKnown.text).toContain("This browser can now reach the sign-in page there. It still needs your password to sign in.");
    expect(enKnown.text).toContain("If this wasn't you, open Team Hub → Settings → Registered browsers and remove it, then contact your Hub administrator.");
    expect(enKnown.text).toContain("This is an automatic email. Please don't reply.");
    expect(enKnown.text).not.toContain("https://");

    const enUnknown = newBrowserMail("en", { hub: "Team Hub", host: "hub.example.org", browser: "", time: "Dec 29, 2026, 10:00 AM" });
    expect(enUnknown.text).toContain("An unrecognized browser was confirmed for your account on Team Hub at hub.example.org (Dec 29, 2026, 10:00 AM).");

    const zhKnown = newBrowserMail("zh-TW", { hub: "Team Hub", host: "hub.example.org", browser: "Chrome on Windows", time: "2026年12月29日 上午10:00" });
    expect(zhKnown.subject).toBe("[Team Hub] 你的帳號登記了新的瀏覽器");
    expect(zhKnown.text).toContain("你的帳號在 Team Hub 確認了新的瀏覽器：Chrome on Windows，位址 hub.example.org（2026年12月29日 上午10:00）。");
    expect(zhKnown.text).toContain("這個瀏覽器現在可以開啟該位址的登入頁，但登入仍需要你的密碼。");
    expect(zhKnown.text).toContain("如果這不是你本人操作，請開啟 Team Hub → 設定 → 已登記的瀏覽器將它移除，並聯絡你的 Hub 管理員。");
    expect(zhKnown.text).toContain("這是自動寄出的郵件，請勿回覆。");

    const zhUnknown = newBrowserMail("zh-TW", { hub: "Team Hub", host: "hub.example.org", browser: "", time: "2026年12月29日 上午10:00" });
    expect(zhUnknown.text).toContain("你的帳號在 Team Hub 的 hub.example.org 確認了一個不明的瀏覽器（2026年12月29日 上午10:00）。");
  });
});

describe("M-5856: end-to-end Hub HTTP routes, cap enforcement, old-tab SMTP save, and new-browser notice", () => {
  async function world() {
    const dir = tmpDir();
    const clock = { now: Date.now() }, r = await s3bRig({ now: () => clock.now }); closing.push(() => r.close());
    const smtp = await fakeSmtp(); closing.push(() => smtp.close());
    const spikes: ExternalSpike[] = [];
    r.httpDeps.emailKey = randomBytes(32);
    r.httpDeps.externalUsageFile = join(dir, "hub", "external-usage.json");
    r.httpDeps.externalAddressSpike = s => spikes.push(s);
    (r.httpDeps as { config: unknown }).config = Object.freeze({ ...r.httpDeps.config, webAliases: [OUT, OUT2], deviceGates: [OUT] });
    for (const name of ["u1", "u2", "u3", "u4", "u5", "u6", "admin"]) {
      if (name !== "admin") r.addPerson(name);
    }
    r.directory.lookupForSignInName = async (login: string): Promise<DirectoryLookupResult> => {
      const p = r.people.get(login.toLowerCase().split("@")[0]!);
      if (!p) return { ok: false, reason: "not-found" };
      return { ok: true, person: { key: p.key, login: p.login, dn: "x", groups: [], email: `${p.login}@example.test` } };
    };
    const origCheckEligibility = r.directory.checkEligibility.bind(r.directory);
    r.directory.checkEligibility = async (key) => {
      const res = await origCheckEligibility(key);
      return res.eligible ? { eligible: true, person: { ...res.person, email: `${res.person.login}@example.test` } } : res;
    };
    await r.restartHttp();
    const admin = await r.signIn("admin");
    const saved = await r.call(admin, "PUT", "/hub/v1/admin/email", { enabled: true, host: "127.0.0.1", port: smtp.port, security: "none", sender: "hub@example.test", user: "" });
    expect(saved.status, saved.text).toBe(200);

    const server: Server = createServer((req, res) => {
      if (r.http.deviceGate.handle(req, res, new URL(req.url ?? "/", "https://x.invalid"))) return;
      if (!r.http.handle(req, res)) { res.writeHead(404); res.end("behind"); }
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    closing.push(() => new Promise(done => server.close(done)));
    const port = (server.address() as { port: number }).port;
    type Answer = { status: number; headers: Record<string, string | string[] | undefined>; text: string };
    const ask = (method: string, path: string, headers: Record<string, string> = {}, body?: string) => new Promise<Answer>((done, fail) => {
      const q = request({ host: "127.0.0.1", port, method, path, headers: { Host: HOST, ...headers }, agent: false }, res => {
        let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }).on("end", () => done({ status: res.statusCode!, headers: res.headers, text }));
      });
      q.on("error", fail); q.end(body);
    });
    const browser = () => {
      const jar = new Map<string, string>();
      const keep = (a: Answer) => { for (const c of [a.headers["set-cookie"] ?? []].flat()) { const [, n, v] = /^([^=]+)=([^;]*)/.exec(c)!; if (/Max-Age=0/.test(c)) jar.delete(n!); else jar.set(n!, v!); } return a; };
      const cookie = () => ({ Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") });
      return {
        post: async (path: string, form: Record<string, string>, headers = {}) => keep(await ask("POST", path, { "Content-Type": "application/x-www-form-urlencoded", Origin: OUT, "Sec-Fetch-Site": "same-origin", ...cookie(), ...headers }, new URLSearchParams(form).toString())),
        signIn: async (login: string, host = HOST, origin = OUT) => keep(await ask("POST", "/hub/v1/session", { Host: host, "Content-Type": "application/json", Origin: origin, ...cookie() }, JSON.stringify({ login, password: `pw-${login}` }))),
      };
    };
    const settled = () => vi.waitFor(() => expect(r.http.deviceGate["running"] + r.http.deviceGate["waiting"].length).toBe(0));
    const codeMails = () => smtp.received.filter(m => /\b\d{6}\b/.test(m.text));
    return { r, clock, smtp, spikes, admin, browser, settled, codeMails };
  }

  it("enforces the Hub-wide hourly cap on external code sends only, preserves cap on old-tab Email saves, and sends new-browser notice even while paused", async () => {
    const w = await world();
    // Session advertises external-usage-v1.
    const sess = JSON.parse((await w.r.call(w.admin, "GET", "/hub/v1/session")).text);
    expect(sess.features).toContain("external-usage-v1");

    // Admin sets Hub-wide hourly cap to 5 (bounds 5..1000 enforced).
    expect((await w.r.call(w.admin, "PUT", "/hub/v1/admin/external-usage/cap", { capPerHour: 4 })).status).toBe(400);
    expect((await w.r.call(w.admin, "PUT", "/hub/v1/admin/external-usage/cap", { capPerHour: 1001 })).status).toBe(400);
    const setCap = await w.r.call(w.admin, "PUT", "/hub/v1/admin/external-usage/cap", { capPerHour: 5 });
    expect(setCap.status).toBe(200);
    expect(JSON.parse(setCap.text).capPerHour).toBe(5);
    expect(w.r.audits.some(a => a.action === "device.cap-updated" && a.reasonCode === "5")).toBe(true);

    // Atomic single-transaction audit: if device.cap-updated audit fails, the cap change rolls back.
    w.r.setAuditFails(true, "device.cap-updated");
    const failedCap = await w.r.call(w.admin, "PUT", "/hub/v1/admin/external-usage/cap", { capPerHour: 12 });
    expect(failedCap.status).toBeGreaterThanOrEqual(500);
    expect(JSON.parse((await w.r.call(w.admin, "GET", "/hub/v1/admin/external-usage")).text).capPerHour).toBe(5);
    w.r.setAuditFails(false);

    // PUT /hub/v1/admin/email rejects externalCodeCapPerHour (cannot bypass cap audit), and ordinary Email saves preserve cap=5.
    const tamperSave = await w.r.call(w.admin, "PUT", "/hub/v1/admin/email", { enabled: true, host: "127.0.0.1", port: w.smtp.port, security: "none", sender: "hub@example.test", user: "", externalCodeCapPerHour: 999 });
    expect(tamperSave.status).toBe(400);
    const oldSave = await w.r.call(w.admin, "PUT", "/hub/v1/admin/email", { enabled: true, host: "127.0.0.1", port: w.smtp.port, security: "none", sender: "hub@example.test", user: "" });
    expect(oldSave.status).toBe(200);
    expect(JSON.parse(oldSave.text)).not.toHaveProperty("externalCodeCapPerHour");
    expect(JSON.parse((await w.r.call(w.admin, "GET", "/hub/v1/admin/external-usage")).text).capPerHour).toBe(5);

    // Send 5 codes across 5 distinct accounts → hits cap=5.
    const b1 = w.browser();
    expect((await b1.post("/hub/device", { login: "u1", to: "/" }, { "User-Agent": "Mozilla/5.0 Chrome/130.0 Windows" })).status).toBe(303);
    for (const u of ["u2", "u3", "u4", "u5"]) {
      expect((await w.browser().post("/hub/device", { login: u, to: "/" })).status).toBe(303);
    }
    await w.settled();
    await vi.waitFor(() => expect(w.codeMails()).toHaveLength(5), { timeout: 4000 });

    // 6th external code request gets generic 429 "Try again later" (no cap leak, no directory lookup).
    const blocked = await w.browser().post("/hub/device", { login: "u6", to: "/" });
    expect(blocked.status).toBe(429);
    expect(blocked.text).toContain("Try again later");
    expect(w.spikes.some(s => s.kind === "cap_hit")).toBe(true);

    // Normal Hub test email is NOT paused by the external code cap!
    const testMail = await w.r.call(w.admin, "POST", "/hub/v1/admin/email/test", {});
    expect(testMail.status).toBe(200);
    expect(JSON.parse(testMail.text)).toEqual({ ok: true });

    // Completing registration for u1 while cap is paused still succeeds AND sends the new-browser security notice!
    const u1CodeMail = w.codeMails().find(m => m.to.includes("u1@example.test"))!;
    const code1 = /\b(\d{6})\b/.exec(u1CodeMail.text)![1]!;
    const done = await b1.post("/hub/device/code", { code: code1, to: "/" }, { "User-Agent": "Mozilla/5.0 Chrome/130.0 Windows" });
    expect(done.status).toBe(303);
    await vi.waitFor(() => expect(w.smtp.received.some(m => m.subject.includes("A new browser was registered"))).toBe(true), { timeout: 4000 });
    const notice = w.smtp.received.find(m => m.subject.includes("A new browser was registered"))!;
    expect(notice.to).toContain("u1@example.test");
    expect(notice.text).toContain("Chrome on Windows");
    expect(notice.text).toContain(HOST);

    // Sign-ins on both gated (OUT) and ungated (OUT2) external addresses are counted.
    expect((await b1.signIn("u1")).status).toBe(200);
    expect((await w.browser().signIn("u2", new URL(OUT2).host, OUT2)).status).toBe(200);

    const report = JSON.parse((await w.r.call(w.admin, "GET", "/hub/v1/admin/external-usage")).text);
    expect(report.externalSendsPaused).toBe(true);
    expect(report.codesSent1h).toBe(5);
    const out1 = report.addresses.find((a: { origin: string }) => a.origin === OUT);
    const out2 = report.addresses.find((a: { origin: string }) => a.origin === OUT2);
    expect(out1.last1h).toMatchObject({ codesSent: 5, codesVerified: 1, rateLimited: 1, newBrowsers: 1, signIns: 1 });
    expect(out2.last1h).toMatchObject({ signIns: 1, codesSent: 0 });
    expect(out1.topNetworks1h[0].network).toBe("127.0.0.0/24");

    // Non-admin is refused 403.
    const u1 = await w.r.signIn("u1");
    expect((await w.r.call(u1, "GET", "/hub/v1/admin/external-usage")).status).toBe(403);
    expect((await w.r.call(u1, "PUT", "/hub/v1/admin/external-usage/cap", { capPerHour: 100 })).status).toBe(403);
  });
});

describe("M-5856: Needs you spike items, dismissal, and get_fleet_status agent readability", () => {
  it("emits hub_external_spike items with readable detail (old-tab fallback) and supports 1h Got-it dismissal", () => {
    const dir = tmpDir();
    let now = Date.UTC(2026, 11, 29, 14, 0);
    const usage = new HubExternalUsage(null, [OUT], [OUT], () => 60, () => now);
    for (let i = 0; i < 20; i++) usage.record(OUT, "unknownNames", "203.0.113.0/24");

    const attention = new HubExternalSpikeAttention(dir, () => now);
    const spikes = attention.items(usage.snapshot(), t);
    expect(spikes).toHaveLength(1);
    expect(spikes[0]!.detail).toContain("hub.example.org");
    expect(spikes[0]!.detail).toContain("20");
    expect(externalSpikeText({ origin: "", kind: "cap_hit", count1h: 60, threshold: 60, capPerHour: 60 }, t)).toContain("60/hour");

    const needs = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], hubExternalSpikes: spikes, ownerOf: () => undefined });
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({ id: `hub-external-spike:unknown_names:${OUT}`, reason: "hub_external_spike", detail: spikes[0]!.detail });

    attention.gotIt(OUT, "unknown_names");
    expect(attention.items(usage.snapshot(), t)).toEqual([]);
    // After 1h dismissal expires (while 5-min bucket is still inside the 1h window), spike re-surfaces.
    now += 60 * 60_000 + 1;
    expect(attention.items(usage.snapshot(), t)).toHaveLength(1);
    // Once the 5-min bucket ages past 1h, spike clears cleanly.
    now += 5 * 60_000;
    expect(attention.items(usage.snapshot(), t)).toEqual([]);
  });

  it("exposes aggregate external-address counts, cap, and pause state in get_fleet_status without visitor network prefixes", () => {
    const usage = new HubExternalUsage(null, [OUT], [OUT], () => EXTERNAL_CODE_CAP_DEFAULT);
    usage.record(OUT, "codesSent", "203.0.113.0/24");
    const handler = outboundHandlers.get("get_fleet_status")!;
    let out: Record<string, unknown> | undefined;
    const baseCtx = {
      fleetConfig: { instances: {}, defaults: {} },
      lifecycle: { daemons: new Map(), isPaused: () => false },
      classicChannels: null,
    } as any;
    handler({ ...baseCtx, hubExternalUsage: () => usage.snapshot() }, {}, (r) => { out = r as Record<string, unknown>; }, { instanceName: "general" } as any);
    expect((out as any)?.hubExternal).toMatchObject({ capPerHour: EXTERNAL_CODE_CAP_DEFAULT, codesSent1h: 1, externalSendsPaused: false });
    expect((out as any)?.hubExternal?.addresses[0]?.last1h?.codesSent).toBe(1);
    expect((out as any)?.hubExternal?.addresses[0]).not.toHaveProperty("topNetworks1h");
    expect((out as any)?.hubExternal?.addresses[0]).not.toHaveProperty("topNetworks24h");

    let outNone: Record<string, unknown> | undefined;
    handler(baseCtx, {}, (r) => { outNone = r as Record<string, unknown>; }, { instanceName: "general" } as any);
    expect(outNone).not.toHaveProperty("hubExternal");
  });
});
