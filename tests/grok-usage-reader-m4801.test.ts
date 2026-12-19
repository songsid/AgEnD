/**
 * M-4801 (usage spec §8, Grok): the Grok usage reader, through the panel's own entry point (fetchAllUsage, the "grok" row),
 * over a scratch GROK_HOME and a scripted fetch: no network, no real login. What it must never do is break `grok` itself:
 * a rotated refresh token that can't be written back is refused before any refresh; other entries in auth.json survive.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchAllUsage } from "../src/usage/providers.js";

const DAY = 86_400_000;
const CONFIG = { defaults: {}, instances: {} } as never;
let home: string, file: string, calls: { url: string; auth?: string; body?: string }[];
type Answer = { status: number; json?: unknown } | "throw";
let routes: Record<string, Answer[]>;
const ok = (json: unknown): Answer => ({ status: 200, json });
const weekly = (pct?: number, cap?: number) => ok({ config: {
  ...(pct === undefined ? {} : { creditUsagePercent: pct }),
  currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2030-01-01T00:00:00Z", end: "2030-01-08T00:00:00Z" },
  ...(cap ? { onDemandCap: { val: cap } } : {}),
} });
const login = (entries: Record<string, unknown>) => writeFileSync(file, JSON.stringify(entries, null, 2));
const entry = (key: string, expiresInMs: number, extra: Record<string, unknown> = {}) =>
  ({ key, refresh_token: "r-" + key, expires_at: new Date(Date.now() + expiresInMs).toISOString(), ...extra });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agend-grok-usage-")); file = join(home, "auth.json");
  vi.stubEnv("GROK_HOME", home); vi.stubEnv("AGEND_HOME", home);
  calls = []; routes = {};
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { headers?: Record<string, string>; body?: unknown } = {}) => {
    const u = String(url), key = Object.keys(routes).find(k => u.startsWith(k));
    calls.push({ url: u, auth: init.headers?.Authorization, body: init.body ? String(init.body) : undefined });
    const answer = key ? (routes[key]!.length > 1 ? routes[key]!.shift()! : routes[key]![0]!) : { status: 404 };
    if (answer === "throw") throw new Error("offline");
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => answer.json } as unknown as Response;
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); try { chmodSync(file, 0o600); } catch { /* none */ } rmSync(home, { recursive: true, force: true }); });

const CREDITS = "https://cli-chat-proxy.grok.com/v1/billing", SETTINGS = "https://cli-chat-proxy.grok.com/v1/settings", REFRESH = "https://auth.x.ai/oauth2/token";
const read = async () => (await fetchAllUsage(CONFIG, "grok")).providers.find(p => p.id === "grok")!;
const words = (row: Awaited<ReturnType<typeof read>>) => row.metrics.map(m => m.type === "percent" ? `${m.label} ${m.used}` : `${m.label} ${m.value}`);
const hits = (prefix: string) => calls.filter(c => c.url.startsWith(prefix)).length;

describe("a valid login", () => {
  it("weekly percent, pay-as-you-go cap and plan; no refresh, auth.json untouched", async () => {
    login({ main: entry("tok", 2 * DAY) });
    const before = readFileSync(file, "utf8");
    routes = { [CREDITS]: [weekly(37, 50)], [SETTINGS]: [ok({ subscription_tier_display: "SuperGrok" })] };
    const row = await read();
    expect([row.status, row.plan, words(row)]).toEqual(["ok", "SuperGrok", ["Weekly limit 37", "Pay as you go 50 cap"]]);
    expect(calls.every(c => c.auth === "Bearer tok")).toBe(true);
    expect(hits(REFRESH)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
  it("a weekly pool at 0% (the field absent) reads 0%, never a missing number", async () => {
    login({ main: entry("tok", 2 * DAY) });
    routes = { [CREDITS]: [weekly(undefined)], [SETTINGS]: [ok({})] };
    expect(words(await read())).toEqual(["Weekly limit 0", "Pay as you go Disabled"]);
  });
  it("no weekly plan: no weekly gauge, only pay as you go", async () => {
    login({ main: entry("tok", 2 * DAY) });
    routes = { [CREDITS]: [ok({ config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_MONTHLY" }, onDemandCap: { val: 20 } } })], [SETTINGS]: [ok({})] };
    expect(words(await read())).toEqual(["Pay as you go 20 cap"]);
  });
  it.each([[{ status: 500 }], ["throw" as const]])("the plan endpoint failing keeps the numbers, with no plan (%j)", async (answer) => {
    login({ main: entry("tok", 2 * DAY) });
    routes = { [CREDITS]: [weekly(61)], [SETTINGS]: [answer as Answer] };
    const row = await read();
    expect([row.status, row.plan ?? null, words(row)[0]]).toEqual(["ok", null, "Weekly limit 61"]);
  });
});

describe("rotation", () => {
  it("a token near its end: refreshed once, written back to this entry only, and read with the new token", async () => {
    login({ main: entry("old", 60_000, { oidc_client_id: "client-1" }), other: { key: "keep", refresh_token: "keep-r" } });
    routes = { [REFRESH]: [ok({ access_token: "new", refresh_token: "new-r", expires_in: 3600 })], [CREDITS]: [weekly(12)], [SETTINGS]: [ok({})] };
    const row = await read();
    expect([row.status, words(row)[0]]).toEqual(["ok", "Weekly limit 12"]);
    expect(hits(REFRESH)).toBe(1);
    expect(calls.find(c => c.url.startsWith(REFRESH))!.body).toContain("client_id=client-1");
    expect(calls.filter(c => c.url.startsWith(CREDITS)).map(c => c.auth)).toEqual(["Bearer new"]);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect([saved.main.key, saved.main.refresh_token, saved.other]).toEqual(["new", "new-r", { key: "keep", refresh_token: "keep-r" }]);
  });
  it.skipIf(process.getuid?.() === 0)("a read-only auth.json is never refreshed (a rotated token kept only in memory would break `grok`)", async () => {
    login({ main: entry("old", 60_000) });
    chmodSync(file, 0o400);
    const before = readFileSync(file, "utf8");
    routes = { [REFRESH]: [ok({ access_token: "new" })] };
    const row = await read();
    expect([row.status, row.errorI18n?.key]).toEqual(["error", "usage.error.grok_auth_readonly"]);
    expect(calls).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
  it("a refused rotation: the session-expired error, auth.json untouched, no read with the old token", async () => {
    login({ main: entry("old", 60_000) });
    const before = readFileSync(file, "utf8");
    routes = { [REFRESH]: [{ status: 400 }] };
    const row = await read();
    expect([row.status, row.errorI18n?.key]).toEqual(["error", "usage.error.grok_expired"]);
    expect([hits(REFRESH), hits(CREDITS)]).toEqual([1, 0]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
  it("a 401 on billing: one refresh and one retry; refused again, it stops with session expired (no loop)", async () => {
    login({ main: entry("tok", 2 * DAY) });
    routes = { [CREDITS]: [{ status: 401 }], [SETTINGS]: [ok({})], [REFRESH]: [ok({ access_token: "new" })] };
    const row = await read();
    expect([row.status, row.errorI18n?.key]).toEqual(["error", "usage.error.grok_expired"]);
    expect([hits(REFRESH), hits(CREDITS)]).toEqual([1, 2]);
  });
  it("no refresh token: asks for grok login, nothing sent", async () => {
    login({ main: { key: "old", expires_at: new Date(Date.now() + 60_000).toISOString() } });
    const row = await read();
    expect([row.status, row.errorI18n?.key]).toEqual(["error", "usage.error.grok_no_refresh"]);
    expect(calls).toEqual([]);
  });
});
