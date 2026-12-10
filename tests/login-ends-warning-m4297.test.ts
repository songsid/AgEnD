/**
 * M-4297: an early warning before a Claude login's time limit, as the CLI gives it — for Team and Enterprise logins
 * only (their stored end date is real, M-4293). Within 10 days: the Accounts row's "may end between" note; within 3
 * days: a Needs you line with Connect account. Never "ended" from the date; nothing for other plans, a past date, or a
 * login Claude already blanked.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeLoginEnds, LOGIN_ENDS_ASK_MS, LOGIN_ENDS_EARLIEST_MS, LOGIN_ENDS_NOTE_MS } from "../src/claude-login-ends.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { setLocale } from "../src/locale.js";

const DAY = 86_400_000, HOUR = 3_600_000;
const dirs: string[] = [];
const scratch = (p = "agend-4297-") => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function creds(home: string, o: { end?: number; plan?: string; blank?: boolean; noRefresh?: boolean; zeroExpiry?: boolean }, now = Date.now()) {
  mkdirSync(home, { recursive: true });
  const login = o.blank ? { accessToken: "", refreshToken: "", expiresAt: 0 }
    : { accessToken: "c".repeat(40), refreshToken: o.noRefresh ? "" : "d".repeat(40), expiresAt: o.zeroExpiry ? 0 : now + 8 * HOUR };
  writeFileSync(join(home, ".credentials.json"), JSON.stringify({ claudeAiOauth: { ...login,
    ...(o.end !== undefined ? { refreshTokenExpiresAt: o.end } : {}), scopes: ["user:inference"], ...(o.plan ? { subscriptionType: o.plan } : {}) } }));
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-1" } }));
  return home;
}

describe("claudeLoginEnds: when to say a login may end", () => {
  const NOW = Date.UTC(2026, 11, 10, 6);
  const at = (o: Parameters<typeof creds>[1]) => claudeLoginEnds(creds(scratch(), o, NOW), NOW);
  it("a Team or Enterprise login: within 10 days a window (the date less 3 days → the date); within 3 days it asks", () => {
    const end = NOW + 9 * DAY;
    expect(at({ plan: "team", end })).toEqual({ from: end - 3 * DAY, to: end, ask: false });
    expect(at({ plan: "Enterprise", end: NOW + 2 * DAY })).toEqual({ from: NOW - DAY, to: NOW + 2 * DAY, ask: true });
    expect(at({ plan: "team", end: NOW + LOGIN_ENDS_NOTE_MS })).toMatchObject({ ask: false });
    expect(at({ plan: "team", end: NOW + LOGIN_ENDS_ASK_MS })).toMatchObject({ ask: true });
    expect([LOGIN_ENDS_NOTE_MS, LOGIN_ENDS_ASK_MS, LOGIN_ENDS_EARLIEST_MS]).toEqual([10 * DAY, 3 * DAY, 3 * DAY]);
  });
  it.each([
    ["more than 10 days ahead", { plan: "team", end: NOW + LOGIN_ENDS_NOTE_MS + 1 }],
    ["the date has passed (only Claude says it ended)", { plan: "team", end: NOW - HOUR }],
    ["the date is now", { plan: "team", end: NOW }],
    ["a Max login (its date is not a limit, M-2932)", { plan: "max", end: NOW + 2 * DAY }],
    ["a Pro login", { plan: "pro", end: NOW + 2 * DAY }],
    ["no plan in the file", { end: NOW + 2 * DAY }],
    ["no stored date", { plan: "team" }],
    ["a login Claude blanked (it ended: reconnect says so)", { plan: "team", end: NOW + 2 * DAY, blank: true }],
    ["no refresh token", { plan: "team", end: NOW + 2 * DAY, noRefresh: true }],
    ["a login Claude marked over (expiresAt 0, tokens kept)", { plan: "team", end: NOW + 2 * DAY, zeroExpiry: true }],
  ] as const)("nothing: %s", (_n, o) => { expect(at(o as never)).toBeNull(); });
  it("no file, or a broken one: nothing", () => {
    expect(claudeLoginEnds(scratch(), NOW)).toBeNull();
    const h = scratch(); writeFileSync(join(h, ".credentials.json"), "{");
    expect(claudeLoginEnds(h, NOW)).toBeNull();
  });
});

// ── Through FleetManager: the Accounts rows and Needs you ──
const home = mkdtempSync(join(tmpdir(), "agend-4297-home-"));
const claudeDefault = mkdtempSync(join(tmpdir(), "agend-4297-claude-"));
process.env.AGEND_HOME = home;
const savedClaudeDir = process.env.CLAUDE_CONFIG_DIR;
process.env.CLAUDE_CONFIG_DIR = claudeDefault;                 // the default sign-in's home: a scratch one, never the real ~/.claude
const { FleetManager } = await import("../src/fleet-manager.js");

describe("FleetManager: the Accounts row's window and Needs you's line", () => {
  let dir: string, fm: any;
  const T = Date.now();
  const prof = (name: string) => join(dir, "credential-profiles", "claude-code", name);
  beforeAll(() => {
    setLocale("en");
    dir = mkdtempSync(join(tmpdir(), "agend-4297-fm-"));
    mkdirSync(join(dir, "w"));
    const agent = (n: string, p: string) => `  ${n}:\n    working_directory: ${join(dir, "w")}\n    backend: claude-code\n    backend_options:\n      claude-code:\n        credential_profile: ${p}`;
    writeFileSync(join(dir, "fleet.yaml"), ["health_port: 0", "instances:", agent("a1", "team9"), agent("a2", "team2"), agent("a3", "max2"), agent("a4", "gone")].join("\n") + "\n");
    fm = new FleetManager(dir);
    const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
    fm.loadConfig(join(dir, "fleet.yaml"));
    creds(prof("team9"), { plan: "team", end: T + 9 * DAY });
    creds(prof("team2"), { plan: "team", end: T + 2 * DAY });
    creds(prof("max2"), { plan: "max", end: T + 2 * DAY });
    creds(prof("gone"), { plan: "team", end: T + 2 * DAY, blank: true });
    creds(claudeDefault, { plan: "enterprise", end: T + 1 * DAY });
  });
  afterAll(() => {
    fm?.needsYou?.stop?.(); fm?.signInKeepAlive?.stop?.();
    rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); rmSync(claudeDefault, { recursive: true, force: true });
    if (savedClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedClaudeDir;
  });
  it("the Accounts view: Team/Enterprise rows within 10 days carry when they may end; Max and a blanked login don't", async () => {
    fm.backendAvailabilityRows = () => [{ backend: "claude-code", state: "usable", auth: "valid", path: "/x/claude" }];
    fm.refreshSignInIdentities = () => {};
    const view = await fm.accountsView(0);
    const rows = view.clis.find((c: any) => c.backend === "claude-code").rows.filter((r: any) => r.scope.kind === "host");
    const ends = Object.fromEntries(rows.map((r: any) => [r.profile ?? "default", r.loginEnds ?? null]));
    const iso = (ms: number) => new Date(ms).toISOString();
    expect(ends).toMatchObject({
      team9: { from: iso(T + 6 * DAY), to: iso(T + 9 * DAY) },
      team2: { from: iso(T - DAY), to: iso(T + 2 * DAY) },
      default: { from: iso(T - 2 * DAY), to: iso(T + DAY) },
      max2: null, gone: null,
    });
    expect(rows.find((r: any) => r.profile === "gone").reconnect).toBe(true);
  });
  it("Needs you: one line per login within 3 days (never one 9 days out, a Max one, or a blanked one), with Connect account", () => {
    const lines = fm.loginEndsAttention([]);
    expect(lines.map((l: any) => [l.profile, l.kind, l.since])).toEqual([[null, "ends_soon", T + DAY - 3 * DAY], ["team2", "ends_soon", T + 2 * DAY - 3 * DAY]]);
    const d = new Date(T + 2 * DAY), p2 = (n: number) => String(n).padStart(2, "0");
    const off = -d.getTimezoneOffset(), zone = `UTC${off < 0 ? "-" : "+"}${Math.floor(Math.abs(off) / 60)}${Math.abs(off) % 60 ? `:${p2(Math.abs(off) % 60)}` : ""}`;
    const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())} (${zone})`;   // S-373: with this computer's zone
    expect(lines[1].detail).toBe(`Claude Code · team2: this sign-in can end at any time until ${stamp}. Renewing it does not move that date. Connect the account again before then.`);
    expect(lines[1].detail).toMatch(/:\d{2} \(UTC[+-]\d{1,2}(:\d{2})?\)\. /);
    for (const l of lines) expect(l.detail).not.toMatch(/ended/);
    const items = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], tasks: [], signInKeepAlive: lines, ownerOf: () => undefined } as never);
    expect(items.map((i: any) => [i.id, i.reason, i.keepAlive])).toEqual([
      [`keepalive:ends_soon:claude-code::${T - 2 * DAY}`, "backend_signin", true],
      [`keepalive:ends_soon:claude-code:team2:${T - DAY}`, "backend_signin", true],
    ]);
  });
  it("a login keep-alive already has a line for is left to that line", () => {
    expect(fm.loginEndsAttention([{ backend: "claude-code", profile: "team2", kind: "needs_sign_in", detail: "x", since: 1, signIn: true }]).map((l: any) => l.profile)).toEqual([null]);
  });
  it("Needs you's input joins keep-alive's lines and these", () => {
    fm.keepAliveAttention = () => [];
    fm.loginEndsCache = null;
    fm.startNeedsYou?.();
    const ctx = fm.needsYou?.ctx;
    expect(ctx?.signInKeepAlive?.().map((l: any) => l.profile)).toEqual([null, "team2"]);
  });
  it("a managed selection (a setup token) has no such date: an in-window Team file under it gets no row window and no line (Fable #5041)", async () => {
    const { ClaudeCredentialVault } = await import("../src/claude-credential-vault.js");
    const v = new ClaudeCredentialVault(dir);
    try { v.write("team2", 0, { kind: "setup-token", value: "sk-ant-oat01-" + "z".repeat(40) }, { adapterId: "web", userId: "u" }); } finally { v.close(); }
    expect(fm.claudeLoginEndsOf("team2")).toBeNull();
    expect(fm.claudeLoginEndsOf(null), "the default login is still read").not.toBeNull();
    fm.loginEndsCache = null;
    expect(fm.loginEndsAttention([]).map((l: any) => l.profile)).toEqual([null]);
  });
});
