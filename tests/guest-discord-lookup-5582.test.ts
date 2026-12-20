/**
 * #5582 (M-4858 PR 1): Settings → Guests → Add by Discord ID / @username (for someone who has never written).
 * - DiscordAdapter.resolveGuildMember: strictly guild-scoped REST GET /guilds/{id}/members/{user} and
 *   GET /guilds/{id}/members/search — zero GatewayIntentBits.GuildMembers privileged intent, bots filtered,
 *   avatars fetched server-side into bounded data: URIs so CSP `img-src 'self' data: blob:` holds.
 * - FleetManager.lookupDiscordGuest: admin-only, per-admin rate-limited (10/60s), caller re-checked after await,
 *   non-members and fleet admins store nothing, verified guild members pass guestGrantRefusal even when unseen in chat,
 *   and flow through existing explicit grants + guestBadge + sendGuestCodeByAdmin DM.
 * - settings-api POST /api/settings/guests/lookup-discord: admin local session only (refused on public link, guest,
 *   or unauthenticated), Cache-Control: no-store.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child() { return this; } }),
  rotateLogIfNeeded: () => { throw new Error("log rotation is outside this harness"); },
  rotateLogIfNeededAsync: async () => { throw new Error("log rotation is outside this harness"); },
}));
vi.mock("node:child_process", async importOriginal => {
  const original = await importOriginal<typeof import("node:child_process")>();
  const blocked = () => { throw new Error("process execution is outside this harness"); };
  return { ...original, spawn: blocked, spawnSync: blocked, exec: blocked, execSync: blocked, execFile: blocked, execFileSync: blocked, fork: blocked };
});
vi.mock("../src/backend/index.js", async original => ({ ...await original<typeof import("../src/backend/index.js")>(), createBackend: () => { throw Error("No backend"); } }));
vi.mock("../src/tmux-manager.js", async original => ({ ...await original<typeof import("../src/tmux-manager.js")>(), TmuxManager: new Proxy({}, { get: () => () => { throw Error("No tmux"); } }) }));

import {
  DiscordAdapter,
  discordGuildMemberFromRaw,
  fetchDiscordAvatarDataUrl,
  parseDiscordLookupQuery,
} from "../src/channel/adapters/discord.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { FleetManager } from "../src/fleet-manager.js";
import { EventLog } from "../src/event-log.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { WEB_CSRF_HEADER, WEB_SESSION_COOKIE, WEB_SESSION_COOKIE_SECURE } from "../src/web-auth.js";
import { handleSettingsRequest, type SettingsApiContext } from "../src/settings-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";

const roots: string[] = [];
const outboxes: Array<{ close(): void }> = [];
afterEach(() => {
  for (const o of outboxes.splice(0)) { try { o.close(); } catch { /* closed */ } }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  vi.restoreAllMocks();
});
const tmp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); roots.push(d); return d; };

const TINY_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082", "hex");

function pngFetch(ok = true, bytes: Uint8Array = TINY_PNG, contentType = "image/png"): typeof fetch {
  return vi.fn(async () => new Response(ok ? Buffer.from(bytes) : null, {
    status: ok ? 200 : 404,
    headers: ok ? { "content-type": contentType } : {},
  })) as unknown as typeof fetch;
}

describe("#5582: Discord lookup query parsing, raw projection, and CSP-safe avatar inlining", () => {
  it("parses valid snowflake IDs and @username / bare username queries; rejects malformed inputs", () => {
    expect(parseDiscordLookupQuery("123456789012345678")).toEqual({ kind: "id", userId: "123456789012345678" });
    expect(parseDiscordLookupQuery("  9876543210  ")).toEqual({ kind: "id", userId: "9876543210" });
    expect(parseDiscordLookupQuery("@mira.chen")).toEqual({ kind: "search", query: "mira.chen" });
    expect(parseDiscordLookupQuery("mira_c")).toEqual({ kind: "search", query: "mira_c" });
    for (const bad of ["", "   ", "@", "a", "@a", "x".repeat(33), "has space", "a/b", "a?b", "a#b", "a\nb", null, 12345]) {
      expect(parseDiscordLookupQuery(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("projects guild members with nick > global_name > username, rejects bots, and validates avatar hashes", () => {
    const m = discordGuildMemberFromRaw("999000111222333444", {
      nick: "Mira (Ops)",
      avatar: "abcdef0123456789abcdef0123456789",
      user: { id: "555000111222333444", username: "mira.chen", global_name: "Mira Chen", avatar: "0123456789abcdef0123456789abcdef", bot: false },
    });
    expect(m).toEqual({
      userId: "555000111222333444",
      username: "mira.chen",
      displayName: "Mira (Ops)",
      avatarUrl: "https://cdn.discordapp.com/guilds/999000111222333444/users/555000111222333444/avatars/abcdef0123456789abcdef0123456789.png?size=64",
    });
    const fallback = discordGuildMemberFromRaw("999000111222333444", {
      avatar: "../evil",
      user: { id: "555000111222333444", username: "mira.chen", global_name: "Mira Chen", avatar: "a_0123456789abcdef0123456789abcdef" },
    });
    expect(fallback?.displayName).toBe("Mira Chen");
    expect(fallback?.avatarUrl).toBe("https://cdn.discordapp.com/avatars/555000111222333444/a_0123456789abcdef0123456789abcdef.png?size=64");
    expect(discordGuildMemberFromRaw("999000111222333444", { user: { id: "555000111222333444", username: "helper", bot: true } })).toBeNull();
    expect(discordGuildMemberFromRaw("999000111222333444", { user: { id: "not-a-snowflake", username: "x" } })).toBeNull();
  });

  it("fetchDiscordAvatarDataUrl accepts only Discord CDN URLs and returns bounded data: URIs (null on error)", async () => {
    const okFetch = pngFetch(true);
    const dataUrl = await fetchDiscordAvatarDataUrl("https://cdn.discordapp.com/avatars/555000111222333444/0123456789abcdef0123456789abcdef.png?size=64", okFetch);
    expect(dataUrl).toBe(`data:image/png;base64,${TINY_PNG.toString("base64")}`);
    expect(await fetchDiscordAvatarDataUrl("https://evil.example/a.png", okFetch)).toBeNull();
    expect(await fetchDiscordAvatarDataUrl("https://cdn.discordapp.com/avatars/1/2.png", pngFetch(false))).toBeNull();
    expect(await fetchDiscordAvatarDataUrl("https://cdn.discordapp.com/avatars/1/2.png", pngFetch(true, TINY_PNG, "text/html"))).toBeNull();
    expect(await fetchDiscordAvatarDataUrl("https://cdn.discordapp.com/avatars/1/2.png", pngFetch(true, new Uint8Array(70 * 1024)))).toBeNull();
  });
});

describe("#5582: DiscordAdapter.resolveGuildMember requires NO GuildMembers privileged intent", () => {
  it("never enables GatewayIntentBits.GuildMembers in discord.ts", () => {
    const src = readFileSync("src/channel/adapters/discord.ts", "utf8");
    expect(src).not.toContain("GatewayIntentBits.GuildMembers");
    // Verify the REST routes used are strictly member-by-ID and member search (never List Guild Members).
    expect(src).toContain("/guilds/${this.guildId}/members/${parsed.userId}");
    expect(src).toContain("/guilds/${this.guildId}/members/search");
  });

  function makeAdapter(restGet: ReturnType<typeof vi.fn>, fetchImpl: typeof fetch = pngFetch(true)) {
    const fakeClient = Object.assign(new EventEmitter(), {
      isReady: () => true,
      rest: { get: restGet },
      users: { fetch: vi.fn(() => { throw new Error("must never call global client.users.fetch"); }) },
      guilds: { fetch: vi.fn(() => { throw new Error("must never use gateway guild.members.fetch"); }) },
      destroy: vi.fn(),
    });
    const dir = tmp("agend-5582-dc-");
    const adapter = new DiscordAdapter({
      id: "dc",
      botToken: "fake-token",
      accessManager: new AccessManager({ mode: "pairing", allowed_users: [], max_pending_codes: 10, code_expiry_minutes: 10 }, join(dir, "access.json")),
      inboxDir: join(dir, "inbox"),
      guildId: "999000111222333444",
      registerCommands: false,
      clientFactory: () => fakeClient as any,
      fetchImpl,
    });
    (adapter as any).desiredRunning = true;
    return { adapter, fakeClient };
  }

  it("looks up by snowflake ID via REST GET /guilds/{id}/members/{user} and inlines avatar as data: URI", async () => {
    const restGet = vi.fn(async () => ({
      nick: "Mira",
      user: { id: "555000111222333444", username: "mira.chen", global_name: "Mira Chen", avatar: "0123456789abcdef0123456789abcdef" },
    }));
    const { adapter } = makeAdapter(restGet);
    const out = await adapter.resolveGuildMember("555000111222333444");
    expect(restGet).toHaveBeenCalledTimes(1);
    expect(restGet).toHaveBeenCalledWith("/guilds/999000111222333444/members/555000111222333444");
    expect(out).toEqual([{
      userId: "555000111222333444",
      username: "mira.chen",
      displayName: "Mira",
      avatarUrl: `data:image/png;base64,${TINY_PNG.toString("base64")}`,
    }]);
  });

  it("treats Discord Unknown Member (10007), Unknown User (10013), and 404 as empty; rethrows 5xx; tolerates avatar fetch failure", async () => {
    for (const err of [Object.assign(new Error("Unknown Member"), { code: 10007 }), Object.assign(new Error("Unknown User"), { code: 10013 }), Object.assign(new Error("Not Found"), { status: 404 })]) {
      const { adapter } = makeAdapter(vi.fn(async () => { throw err; }));
      expect(await adapter.resolveGuildMember("555000111222333444")).toEqual([]);
    }
    const { adapter: failing } = makeAdapter(vi.fn(async () => { throw Object.assign(new Error("500"), { status: 500 }); }));
    await expect(failing.resolveGuildMember("555000111222333444")).rejects.toThrow("500");

    const { adapter: noAvatar } = makeAdapter(
      vi.fn(async () => ({ user: { id: "555000111222333444", username: "mira.chen", avatar: "0123456789abcdef0123456789abcdef" } })),
      pngFetch(false),
    );
    expect(await noAvatar.resolveGuildMember("555000111222333444")).toEqual([{
      userId: "555000111222333444",
      username: "mira.chen",
      displayName: "mira.chen",
      avatarUrl: null,
    }]);
  });

  it("searches by @username via REST GET /guilds/{id}/members/search, filters bots, and ranks exact username first", async () => {
    const restGet = vi.fn(async (_route: string, _opts?: { query?: URLSearchParams }) => [
      { user: { id: "111000111222333444", username: "mira_bot", bot: true } },
      { user: { id: "222000111222333444", username: "mira_other", global_name: "Mira Other" } },
      { user: { id: "333000111222333444", username: "mira", global_name: "Mira Exact" } },
    ]);
    const { adapter } = makeAdapter(restGet);
    const out = await adapter.resolveGuildMember("@mira");
    expect(restGet).toHaveBeenCalledTimes(1);
    const [route, opts] = restGet.mock.calls[0]!;
    expect(route).toBe("/guilds/999000111222333444/members/search");
    expect(opts?.query?.get("query")).toBe("mira");
    expect(opts?.query?.get("limit")).toBe("10");
    expect(out.map((m) => [m.userId, m.username, m.displayName])).toEqual([
      ["333000111222333444", "mira", "Mira Exact"],
      ["222000111222333444", "mira_other", "Mira Other"],
    ]);
  });
});

function fleetHarness(resolveImpl?: (q: string) => Promise<Array<{ userId: string; username: string; displayName: string; avatarUrl: string | null }>>) {
  const dir = tmp("agend-5582-fm-");
  const fm = new FleetManager(dir);
  const s = fm as any;
  const dms: Array<{ user: string; text: string }> = [];
  const resolveGuildMember = vi.fn(resolveImpl ?? (async (q: string) => {
    if (q === "555000111222333444" || q === "@mira.chen") {
      return [{ userId: "555000111222333444", username: "mira.chen", displayName: "Mira Chen", avatarUrl: `data:image/png;base64,${TINY_PNG.toString("base64")}` }];
    }
    if (q === "admin") {
      return [{ userId: "admin", username: "boss", displayName: "Boss", avatarUrl: null }];
    }
    if (q === "@mixed") {
      return [
        { userId: "admin", username: "boss", displayName: "Boss", avatarUrl: null },
        { userId: "555000111222333444", username: "mira.chen", displayName: "Mira Chen", avatarUrl: null },
      ];
    }
    return [];
  }));
  const adapter = {
    id: "dc",
    type: "discord",
    resolveGuildMember,
    sendDirect: vi.fn(async (user: string, text: string) => { dms.push({ user, text }); return { chatId: user, messageId: `dm-${dms.length}` }; }),
    sendText: vi.fn(async () => ({ messageId: "x" })),
    stop: vi.fn(async () => {}),
  };
  const channel = { id: "dc", type: "discord", group_id: "999000111222333444", bot_token_env: "X", access: { mode: "pairing", allowed_users: ["admin"] } };
  fm.fleetConfig = {
    defaults: {},
    channel,
    channels: [channel],
    instances: { a: { working_directory: dir, topic_id: "T1", channel_id: "dc" }, b: { working_directory: dir, topic_id: "T2", channel_id: "dc" } },
    web: { guests: { enabled: true, grants: {} } },
  } as never;
  fm.routing.rebuild(fm.fleetConfig!);
  s.adapters.set("dc", adapter);
  s.worlds.set("dc", { id: "dc", adapter, groupId: "999000111222333444", channelConfig: channel, accessManager: { isAllowed: () => true, getMode: () => "pairing" }, stop: async () => {} });
  s.classicChannels = { getAll: () => [] };
  writeFileSync(join(dir, "web.token"), "c".repeat(48), { mode: 0o600 });
  s.initializeWebAuthTokens?.();
  s.initializeWebSessions();
  const outbox = new DeliveryOutbox(join(dir, "outbox.db"), "boot");
  outboxes.push(outbox);
  s.deliveryOutbox = outbox;
  return { fm, s, dir, adapter, dms, resolveGuildMember };
}

describe("#5582: FleetManager.lookupDiscordGuest, guestGrantRefusal, guestBadge, and sendGuestCodeByAdmin", () => {
  it("refuses non-members and fleet admins without storing anything", async () => {
    const { fm } = fleetHarness();
    const nonMember = await fm.lookupDiscordGuest({ adapterId: "dc", query: "999999999999999999" }, "session:A");
    expect([nonMember.status, nonMember.body.code]).toEqual([404, "not_member"]);
    expect(fm.guestGrantRefusal("dc", "999999999999999999")).toMatch(/seen in chat/);

    const adminRes = await fm.lookupDiscordGuest({ adapterId: "dc", query: "admin" }, "session:A");
    expect([adminRes.status, adminRes.body.code]).toEqual([409, "fleet_admin"]);
    expect(fm.guestGrantRefusal("dc", "admin")).toMatch(/fleet admin/);

    const mixed = await fm.lookupDiscordGuest({ adapterId: "dc", query: "@mixed" }, "session:A");
    expect(mixed.status).toBe(200);
    expect((mixed.body.matches as Array<{ userId: string }>).map((m) => m.userId)).toEqual(["555000111222333444"]);
    expect(fm.guestGrantRefusal("dc", "admin")).toMatch(/fleet admin/);
  });

  it("allows an unseen verified guild member to be granted, shows their real name (not web-user), and DMs a sign-in code", async () => {
    const { fm, s, dms } = fleetHarness();
    // Before lookup: unseen person is refused.
    expect(fm.guestGrantRefusal("dc", "555000111222333444")).toMatch(/seen in chat/);

    const found = await fm.lookupDiscordGuest({ adapterId: "dc", query: "555000111222333444" }, "session:A");
    expect(found.status).toBe(200);
    expect(found.body.matches).toEqual([{
      adapterId: "dc",
      userId: "555000111222333444",
      username: "mira.chen",
      displayName: "Mira Chen",
      avatarUrl: `data:image/png;base64,${TINY_PNG.toString("base64")}`,
    }]);

    // After lookup: guestGrantRefusal admits this verified member even though seen_people is empty.
    expect(fm.guestGrantRefusal("dc", "555000111222333444")).toBeNull();

    // Grant agent "a" only, check guestBadge and audit name (never "web-user").
    (fm.fleetConfig as any).web.guests.grants = { "dc:555000111222333444": { name: "Mira Chen", instances: ["a"] } };
    s.eventLog = new EventLog(join(tmp("agend-5582-ev-"), "events.db"));
    fm.noteGuestGrantChange({ by: "session:A", via: "confirmed", account: "dc:555000111222333444", added: ["a"], removed: [], endedSessions: 0 });
    expect(fm.guestBadge({ adapterId: "dc", userId: "555000111222333444" })).toEqual({ name: "Mira Chen", platform: "discord" });
    expect(fm.guestOverview().audit[0]?.name).toBe("Mira Chen");
    expect([...fm.guestScope({ adapterId: "dc", userId: "555000111222333444" })]).toEqual(["a"]);

    // Send sign-in code via DM; issued code carries initial username from grant/verified lookup.
    const issuedSpy = vi.spyOn(s.webGuestLoginCodes, "issue");
    const sent = await fm.sendGuestCodeByAdmin({ adapterId: "dc", userId: "555000111222333444" }, "session:A");
    expect([sent.status, sent.body.outcome]).toEqual([200, "sent"]);
    expect(dms.map((d) => d.user)).toEqual(["555000111222333444", "555000111222333444"]);
    expect((issuedSpy.mock.calls[0]?.[0] as { recipient?: unknown } | undefined)?.recipient).toEqual({ adapterId: "dc", userId: "555000111222333444", username: "Mira Chen" });
    s.eventLog.close();
  });

  it("enforces per-admin lookup rate limit (10/60s) and checks caller session after async lookup", async () => {
    const { fm } = fleetHarness();
    for (let i = 0; i < 10; i++) {
      expect((await fm.lookupDiscordGuest({ adapterId: "dc", query: "555000111222333444" }, "session:A")).status).toBe(200);
    }
    const limited = await fm.lookupDiscordGuest({ adapterId: "dc", query: "555000111222333444" }, "session:A");
    expect([limited.status, limited.body.code]).toEqual([429, "rate_limited"]);
    expect(typeof limited.body.retryAfterMs).toBe("number");
    // Independent budget for another admin.
    expect((await fm.lookupDiscordGuest({ adapterId: "dc", query: "555000111222333444" }, "session:B")).status).toBe(200);

    // Caller revoked while REST call is in flight -> 401 and nothing cached.
    let release!: () => void;
    const { fm: fm2 } = fleetHarness(() => new Promise((resolve) => {
      release = () => resolve([{ userId: "777000111222333444", username: "late", displayName: "Late", avatarUrl: null }]);
    }));
    let alive = true;
    const pending = fm2.lookupDiscordGuest({ adapterId: "dc", query: "777000111222333444" }, "session:A", () => alive);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    alive = false;
    release();
    const out = await pending;
    expect([out.status, out.body.code]).toEqual([401, "revoked"]);
    expect(fm2.guestGrantRefusal("dc", "777000111222333444")).toMatch(/seen in chat/);
  });

  it("handles invalid queries, unavailable connections, and upstream Discord errors", async () => {
    const { fm } = fleetHarness(async () => { throw new Error("discord down"); });
    expect((await fm.lookupDiscordGuest({ adapterId: "missing", query: "555000111222333444" }, "session:A")).status).toBe(404);
    expect((await fm.lookupDiscordGuest({ adapterId: "dc", query: "a" }, "session:A")).status).toBe(400);
    const failed = await fm.lookupDiscordGuest({ adapterId: "dc", query: "555000111222333444" }, "session:A");
    expect([failed.status, failed.body.code]).toEqual([502, "lookup_failed"]);
  });
});

describe("#5582: settings-api POST /api/settings/guests/lookup-discord access control", () => {
  function apiHarness() {
    const root = tmp("agend-5582-api-");
    const path = join(root, "fleet.yaml");
    const config: any = {
      defaults: {},
      channels: [{ id: "dc", type: "discord", group_id: "999000111222333444", bot_token_env: "X" }],
      instances: { a: { working_directory: root } },
    };
    writeFileSync(path, yaml.dump(config));
    const TOKEN = "c".repeat(48);
    const sessions = new WebSessionStore();
    const adminSid = sessions.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(TOKEN) }).sessionId as string;
    const guestSid = sessions.create({ tier: "guest", surface: "local", label: "guest", tokenEpoch: tokenEpoch(TOKEN), owner: { adapterId: "dc", userId: "111" } }).sessionId as string;
    const EXPOSURE = "e".repeat(32);
    const gwAdminSid = sessions.create({ tier: "admin", surface: "gateway", exposureId: EXPOSURE, label: "gw-admin", tokenEpoch: tokenEpoch(TOKEN) }).sessionId as string;
    const gwReadSid = sessions.create({ tier: "read", surface: "gateway", exposureId: EXPOSURE, label: "gw-read", tokenEpoch: tokenEpoch(TOKEN) }).sessionId as string;
    const lookupDiscordGuest = vi.fn(async () => ({
      status: 200,
      body: { ok: true, matches: [{ adapterId: "dc", userId: "555000111222333444", username: "mira.chen", displayName: "Mira Chen", avatarUrl: null }] },
    }));
    const ctx = {
      fleetConfig: config,
      dataDir: root,
      configPath: path,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      webToken: TOKEN,
      webSessions: sessions,
      getRawFleetConfig: () => config,
      saveFleetConfig: vi.fn(),
      lifecycle: { isPaused: () => false, pause: vi.fn(), wake: vi.fn() },
      lookupDiscordGuest,
    } as unknown as SettingsApiContext;

    function post(body: unknown, opts: { as?: "admin" | "read" | "guest" | "none"; publicLink?: boolean } = {}) {
      return new Promise<{ status: number; headers: Record<string, string>; body: any }>((resolve, reject) => {
        const req = new EventEmitter() as any;
        req.method = "POST";
        req.url = "/api/settings/guests/lookup-discord";
        req.destroy = () => undefined;
        const sid = opts.publicLink ? (opts.as === "read" ? gwReadSid : opts.as === "none" ? "bad" : gwAdminSid)
          : opts.as === "guest" ? guestSid : opts.as === "none" ? "bad" : adminSid;
        req.headers = opts.publicLink
          ? { host: "localhost", origin: "https://x.example", cookie: `${WEB_SESSION_COOKIE_SECURE}=${sid}`, [WEB_CSRF_HEADER]: csrfTokenFor(sid) }
          : { host: "localhost", origin: "http://localhost", cookie: `${WEB_SESSION_COOKIE}=${sid}`, [WEB_CSRF_HEADER]: csrfTokenFor(sid) };
        if (opts.publicLink) bindGatewayRequest(req, { surface: "gateway", exposureId: EXPOSURE, expectedOrigin: "https://x.example", isCurrent: () => true });
        const headers: Record<string, string> = {};
        const res = {
          statusCode: 0,
          setHeader(k: string, v: unknown) { headers[k.toLowerCase()] = String(v); },
          writeHead(code: number, h?: Record<string, string>) { this.statusCode = code; if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v); },
          end(chunk?: string) { resolve({ status: this.statusCode, headers, body: chunk ? JSON.parse(chunk) : null }); },
        } as any;
        const handled = handleSettingsRequest(req, res, new URL("http://localhost/api/settings/guests/lookup-discord"), ctx);
        if (!handled) return reject(new Error("route not handled"));
        if (body !== undefined) req.emit("data", Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
        req.emit("end");
      });
    }
    return { post, lookupDiscordGuest };
  }

  it("permits admin (local or public-link per M-3278) with Cache-Control: no-store and refuses public-link read, guest, and unauthenticated callers", async () => {
    const h = apiHarness();
    const ok = await h.post({ adapterId: "dc", query: "555000111222333444" }, { as: "admin" });
    expect(ok.status).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(h.lookupDiscordGuest).toHaveBeenCalledTimes(1);

    const pubRead = await h.post({ adapterId: "dc", query: "555000111222333444" }, { publicLink: true, as: "read" });
    expect(pubRead.status).toBe(401);
    const pubNone = await h.post({ adapterId: "dc", query: "555000111222333444" }, { publicLink: true, as: "none" });
    expect(pubNone.status).toBe(401);
    const guest = await h.post({ adapterId: "dc", query: "555000111222333444" }, { as: "guest" });
    expect([401, 403]).toContain(guest.status);
    const anon = await h.post({ adapterId: "dc", query: "555000111222333444" }, { as: "none" });
    expect(anon.status).toBe(401);
    expect(h.lookupDiscordGuest).toHaveBeenCalledTimes(1);

    const pubAdmin = await h.post({ adapterId: "dc", query: "555000111222333444" }, { publicLink: true, as: "admin" });
    expect(pubAdmin.status).toBe(200);
    expect(pubAdmin.headers["cache-control"]).toBe("no-store");
    expect(h.lookupDiscordGuest).toHaveBeenCalledTimes(2);
    expect(isPublicWebRoute("POST", "/api/settings/guests/lookup-discord")).toBe(true);
    expect(isPublicWebRoute("GET", "/api/settings/guests/lookup-discord")).toBe(false);

    const bad = await h.post({ adapterId: "dc", query: "   " }, { as: "admin" });
    expect([bad.status, bad.body.code]).toEqual([400, "invalid_query"]);
  });
});
