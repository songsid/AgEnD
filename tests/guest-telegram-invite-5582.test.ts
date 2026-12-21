/**
 * #5582 (M-4858 PR 2): Settings → Guests → Add by Telegram one-time start link.
 * - guest-telegram-invites.ts: 128-bit random hex tokens (`gi_<32 hex>`), only sha256(token) persisted in SQLite,
 *   atomic single-use redemption, 24 h expiry, revoke, active cap (20), 7-day redeemed visibility, 30-day prune.
 * - TelegramAdapter: private-chat `/start gi_<token>` consumed before any raw-text logging or ClassicBot `/start`;
 *   group chats, bot senders, and mismatched `@otherbot` mentions are ignored.
 * - FleetManager: admin-only create/cancel (10/10m rate limit, botUsername required, raw token never logged or listed),
 *   fleet admin clicking link gets notice without consuming it, unseen redeemer passes guestGrantRefusal across restarts
 *   with zero auto-granted agents and feeds existing explicit grants + guestBadge + sendGuestCodeByAdmin DM,
 *   already-granted redeemer gets exact leader wording (no `/web`).
 * - settings-api: POST /api/settings/guests/telegram-invite and /cancel require admin (local or public-link per M-3278),
 *   set Cache-Control: no-store, refuse public-link read / guest / unauthenticated callers.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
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
  GUEST_TG_INVITE_MAX_ACTIVE,
  GUEST_TG_INVITE_TOKEN_RE,
  createGuestTelegramInviteRow,
  hashGuestTelegramToken,
  initializeGuestTelegramInvites,
  isRedeemedTelegramGuest,
  listGuestTelegramInviteRows,
  pruneGuestTelegramInvites,
  redeemGuestTelegramInviteRow,
  redeemedTelegramGuestInfo,
  revokeGuestTelegramInviteRow,
} from "../src/guest-telegram-invites.js";
import { TelegramAdapter } from "../src/channel/adapters/telegram.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { FleetManager } from "../src/fleet-manager.js";
import { EventLog } from "../src/event-log.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { setLocale, t } from "../src/locale.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { WEB_CSRF_HEADER, WEB_SESSION_COOKIE, WEB_SESSION_COOKIE_SECURE } from "../src/web-auth.js";
import { handleSettingsRequest, type SettingsApiContext } from "../src/settings-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";

const roots: string[] = [];
const closables: Array<{ close(): void }> = [];
afterEach(() => {
  setLocale("en");
  for (const c of closables.splice(0)) { try { c.close(); } catch { /* closed */ } }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  vi.restoreAllMocks();
});
const tmp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); roots.push(d); return d; };

describe("#5582: guest-telegram-invites SQLite store", () => {
  function makeDb() {
    const db = new Database(join(tmp("agend-5582-tgdb-"), "invites.db"));
    closables.push(db);
    initializeGuestTelegramInvites(db);
    return db;
  }

  it("persists only sha256(rawToken), never returns token_hash or rawToken in list, and enforces atomic single-use redemption", () => {
    const db = makeDb();
    const now = 1_800_000_000_000;
    const created = createGuestTelegramInviteRow(db, { adapterId: "tg", label: "  Dana\nOps  ", createdBy: "session:A", now });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("expected ok");
    expect(GUEST_TG_INVITE_TOKEN_RE.test(created.rawToken)).toBe(true);
    expect(created.invite.label).toBe("Dana Ops");

    // Raw token must NEVER appear anywhere in SQLite; only its sha256 hash is stored.
    const rawRow = db.prepare("SELECT * FROM guest_telegram_invites WHERE id = ?").get(created.invite.id) as Record<string, unknown>;
    expect(rawRow.token_hash).toBe(hashGuestTelegramToken(created.rawToken));
    expect(JSON.stringify(rawRow)).not.toContain(created.rawToken);

    // List exposes metadata only, never token or hash.
    const listed = listGuestTelegramInviteRows(db, now + 1000);
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.rawToken);
    expect(JSON.stringify(listed)).not.toContain(String(rawRow.token_hash));

    // Wrong adapter or malformed token fails.
    expect(redeemGuestTelegramInviteRow(db, { adapterId: "other", rawToken: created.rawToken, userId: "9001", username: "dana", displayName: "Dana", now: now + 2000 })).toBeNull();
    expect(redeemGuestTelegramInviteRow(db, { adapterId: "tg", rawToken: "not-hex", userId: "9001", username: "dana", displayName: "Dana", now: now + 2000 })).toBeNull();

    // First valid redemption succeeds; second redemption with same token fails (single-use).
    const first = redeemGuestTelegramInviteRow(db, { adapterId: "tg", rawToken: created.rawToken, userId: "9001", username: "dana_ops", displayName: "Dana Lin", now: now + 3000 });
    expect(first).toMatchObject({
      id: created.invite.id,
      adapterId: "tg",
      redeemedAt: now + 3000,
      redeemedUserId: "9001",
      redeemedUsername: "dana_ops",
      redeemedDisplayName: "Dana Lin",
    });
    expect(redeemGuestTelegramInviteRow(db, { adapterId: "tg", rawToken: created.rawToken, userId: "9002", username: "other", displayName: "Other", now: now + 4000 })).toBeNull();
    expect(revokeGuestTelegramInviteRow(db, created.invite.id, now + 5000)).toBe(false);
    expect(isRedeemedTelegramGuest(db, "tg", "9001")).toBe(true);
    expect(redeemedTelegramGuestInfo(db, "tg", "9001")).toEqual({ username: "dana_ops", displayName: "Dana Lin" });
  });

  it("enforces expiry, cancellation, active cap (20), and pruning", () => {
    const db = makeDb();
    const now = 1_800_000_000_000;
    const exp = createGuestTelegramInviteRow(db, { adapterId: "tg", createdBy: "session:A", now, ttlMs: 1000 });
    if (!exp.ok) throw new Error("expected ok");
    expect(redeemGuestTelegramInviteRow(db, { adapterId: "tg", rawToken: exp.rawToken, userId: "1", username: null, displayName: "Late", now: now + 1000 })).toBeNull();

    const rev = createGuestTelegramInviteRow(db, { adapterId: "tg", createdBy: "session:A", now: now + 2000 });
    if (!rev.ok) throw new Error("expected ok");
    expect(revokeGuestTelegramInviteRow(db, rev.invite.id, now + 2500)).toBe(true);
    expect(redeemGuestTelegramInviteRow(db, { adapterId: "tg", rawToken: rev.rawToken, userId: "2", username: null, displayName: "Rev", now: now + 3000 })).toBeNull();

    // Active cap: 20 active invites permitted, 21st returns limit_reached.
    const t0 = now + 10_000;
    for (let i = 0; i < GUEST_TG_INVITE_MAX_ACTIVE; i++) {
      expect(createGuestTelegramInviteRow(db, { adapterId: "tg", createdBy: "session:A", now: t0 }).ok).toBe(true);
    }
    expect(createGuestTelegramInviteRow(db, { adapterId: "tg", createdBy: "session:A", now: t0 })).toEqual({ ok: false, code: "limit_reached" });

    // Prune removes expired and revoked rows older than cutoff.
    expect(pruneGuestTelegramInvites(db, now + 5000)).toBe(2);
  });
});

describe("#5582: TelegramAdapter.takeGuestInviteUpdate deep-link interception", () => {
  function makeAdapter(botUsername = "agend_fleet_bot") {
    const dir = tmp("agend-5582-tgad-");
    const adapter = new TelegramAdapter({
      id: "tg",
      botToken: "123456:fake-token",
      accessManager: new AccessManager({ mode: "pairing", allowed_users: [], max_pending_codes: 10, code_expiry_minutes: 10 }, join(dir, "access.json")),
      inboxDir: join(dir, "inbox"),
    });
    const sentMessages: Array<{ chatId: number; text: string }> = [];
    (adapter as any).bot.botInfo = { id: 999999, is_bot: true, first_name: "AgEnD", username: botUsername };
    (adapter as any).bot.api.sendMessage = vi.fn(async (chatId: number, text: string) => {
      sentMessages.push({ chatId, text });
      return { message_id: sentMessages.length };
    });
    return { adapter, sentMessages };
  }

  it("consumes private-chat /start gi_<token> (with or without matching @bot mention) and ignores group chats, bots, and other bots", () => {
    const { adapter, sentMessages } = makeAdapter("agend_fleet_bot");
    const events: Array<{ token: string; userId: string; username: string | null; displayName: string }> = [];
    adapter.on("guest_invite_start", (e: any) => {
      events.push({ token: e.token, userId: e.userId, username: e.username, displayName: e.displayName });
      e.reply("linked-ok");
    });

    const token = "a".repeat(32);
    const take = (m: unknown) => (adapter as any).takeGuestInviteUpdate(m) as boolean;

    // Private chat valid deep link -> consumed and emitted.
    expect(take({ from: { id: 7001, username: "dana", first_name: "Dana", last_name: "Lin" }, chat: { id: 7001, type: "private" }, text: `/start gi_${token}` })).toBe(true);
    // Matching @bot mention -> consumed and emitted.
    expect(take({ from: { id: 7002, first_name: "Ken" }, chat: { id: 7002, type: "private" }, text: `/start@AGEND_FLEET_BOT gi_${token}` })).toBe(true);
    // Malformed gi_ payload in private chat -> still consumed safely (never leaks to ClassicBot /start).
    expect(take({ from: { id: 7003, first_name: "Bad" }, chat: { id: 7003, type: "private" }, text: "/start gi_short" })).toBe(true);
    // Group chat -> NOT consumed (never redeems in a group!).
    expect(take({ from: { id: 7004, first_name: "Grp" }, chat: { id: -1001234, type: "supergroup" }, text: `/start gi_${token}` })).toBe(false);
    // Bot sender -> NOT consumed.
    expect(take({ from: { id: 7005, is_bot: true, first_name: "Bot" }, chat: { id: 7005, type: "private" }, text: `/start gi_${token}` })).toBe(false);
    // Different @otherbot mention -> NOT consumed.
    expect(take({ from: { id: 7006, first_name: "Other" }, chat: { id: 7006, type: "private" }, text: `/start@someone_else_bot gi_${token}` })).toBe(false);
    // Plain /start without gi_ -> NOT consumed.
    expect(take({ from: { id: 7007, first_name: "Plain" }, chat: { id: 7007, type: "private" }, text: "/start" })).toBe(false);

    expect(events).toEqual([
      { token, userId: "7001", username: "dana", displayName: "Dana Lin" },
      { token, userId: "7002", username: null, displayName: "Ken" },
      { token: "short", userId: "7003", username: null, displayName: "Bad" },
    ]);
    expect(sentMessages).toEqual([
      { chatId: 7001, text: "linked-ok" },
      { chatId: 7002, text: "linked-ok" },
      { chatId: 7003, text: "linked-ok" },
    ]);
  });
});

function fleetHarness(opts: { botUsername?: string } = {}) {
  const dir = tmp("agend-5582-tgfm-");
  const fm = new FleetManager(dir);
  const s = fm as any;
  const dms: Array<{ user: string; text: string }> = [];
  const adapter = Object.assign(new EventEmitter(), {
    id: "tg",
    type: "telegram",
    sendDirect: vi.fn(async (user: string, text: string) => { dms.push({ user, text }); return { chatId: user, messageId: `dm-${dms.length}` }; }),
    sendText: vi.fn(async () => ({ messageId: "x" })),
    stop: vi.fn(async () => {}),
  });
  const channel = { id: "tg", type: "telegram", group_id: "-1001234567890", bot_token_env: "X", access: { mode: "pairing", allowed_users: ["1000"] } };
  fm.fleetConfig = {
    defaults: {},
    channel,
    channels: [channel],
    instances: { a: { working_directory: dir, topic_id: "1", channel_id: "tg" }, b: { working_directory: dir, topic_id: "2", channel_id: "tg" } },
    web: { guests: { enabled: true, grants: {} } },
  } as never;
  fm.routing.rebuild(fm.fleetConfig!);
  s.adapters.set("tg", adapter);
  s.worlds.set("tg", {
    id: "tg",
    adapter,
    groupId: "-1001234567890",
    channelConfig: channel,
    botUsername: opts.botUsername,
    accessManager: { isAllowed: () => true, getMode: () => "pairing" },
    stop: async () => {},
  });
  s.classicChannels = { getAll: () => [] };
  writeFileSync(join(dir, "web.token"), "c".repeat(48), { mode: 0o600 });
  s.initializeWebAuthTokens?.();
  s.initializeWebSessions();
  const outboxPath = join(dir, "outbox.db");
  const outbox = new DeliveryOutbox(outboxPath, "boot");
  closables.push(outbox);
  s.deliveryOutbox = outbox;
  const eventLog = new EventLog(join(dir, "events.db"));
  closables.push(eventLog);
  s.eventLog = eventLog;
  return { fm, s, dir, outboxPath, adapter, dms, eventLog };
}

describe("#5582: FleetManager Telegram invite lifecycle, security invariants, and exact copy", () => {
  it("creates one-time link without logging raw token, survives restart, grants zero agents automatically, and feeds grants + DM code", async () => {
    const { fm, s, outboxPath, dms, eventLog } = fleetHarness({ botUsername: "agend_fleet_bot" });
    const logSpy = s.logger.info as ReturnType<typeof vi.fn>;

    // Before redemption: unseen Telegram user is refused.
    expect(fm.guestGrantRefusal("tg", "777001")).toMatch(/seen in chat/);

    const created = fm.createGuestTelegramInvite({ adapterId: "tg", label: "Dana Lin" }, "session:A");
    expect(created.status).toBe(200);
    const inv = created.body.invite as { id: string; url: string; label: string };
    expect(inv.url).toMatch(/^https:\/\/t\.me\/agend_fleet_bot\?start=gi_[0-9a-f]{32}$/);
    const rawToken = inv.url.split("?start=gi_")[1]!;

    // Raw token must never appear in logger calls, event log, or guestOverview().
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain(rawToken);
    expect(JSON.stringify(eventLog.latestOfTypes("fleet", ["guest_telegram_invite_created"], 10))).not.toContain(rawToken);
    const overviewBefore = fm.guestOverview();
    expect(overviewBefore.connections[0]?.botUsername).toBe("agend_fleet_bot");
    expect(overviewBefore.telegramInvites).toHaveLength(1);
    expect(JSON.stringify(overviewBefore)).not.toContain(rawToken);

    // Fleet admin clicking link receives admin notice and does NOT consume the invite!
    const adminReplies: string[] = [];
    fm.handleGuestTelegramInviteStart("tg", { token: rawToken, userId: "1000", username: "boss", displayName: "Boss", reply: (m) => adminReplies.push(m) });
    expect(adminReplies).toEqual([t("web.guest_invite_admin")]);

    // Unseen non-admin redeems the invite.
    const guestReplies: string[] = [];
    fm.handleGuestTelegramInviteStart("tg", { token: rawToken, userId: "777001", username: "dana_lin", displayName: "Dana Lin", reply: (m) => guestReplies.push(m) });
    expect(guestReplies).toEqual([t("web.guest_invite_linked")]);

    // Second click with the same token is rejected.
    const replayReplies: string[] = [];
    fm.handleGuestTelegramInviteStart("tg", { token: rawToken, userId: "777002", username: "eve", displayName: "Eve", reply: (m) => replayReplies.push(m) });
    expect(replayReplies).toEqual([t("web.guest_invite_invalid")]);

    // Zero agents granted automatically; seen_people stays empty; guestGrantRefusal now admits this user!
    expect([...fm.guestScope({ adapterId: "tg", userId: "777001" })]).toEqual([]);
    expect(fm.guestPeople().people).toEqual([]);
    expect(fm.guestGrantRefusal("tg", "777001")).toBeNull();

    // Persists across restart (close and reopen DeliveryOutbox).
    s.deliveryOutbox.close();
    const reopened = new DeliveryOutbox(outboxPath, "boot-2");
    closables.push(reopened);
    s.deliveryOutbox = reopened;
    expect(fm.guestGrantRefusal("tg", "777001")).toBeNull();
    expect(fm.guestBadge({ adapterId: "tg", userId: "777001" })).toEqual({ name: "Dana Lin", platform: "telegram" });

    // Grant agent "a" and send sign-in code via DM.
    (fm.fleetConfig as any).web.guests.grants = { "tg:777001": { name: "Dana Lin", instances: ["a"] } };
    const issuedSpy = vi.spyOn(s.webGuestLoginCodes, "issue");
    const sent = await fm.sendGuestCodeByAdmin({ adapterId: "tg", userId: "777001" }, "session:A");
    expect([sent.status, sent.body.outcome]).toEqual([200, "sent"]);
    expect(dms.map((d) => d.user)).toEqual(["777001", "777001"]);
    expect((issuedSpy.mock.calls[0]?.[0] as { recipient?: unknown } | undefined)?.recipient).toEqual({
      adapterId: "tg",
      userId: "777001",
      username: "Dana Lin",
    });

    // If an already-granted guest clicks a new invite link, reply uses exact leader wording (never mentions /web).
    const secondInv = fm.createGuestTelegramInvite({ adapterId: "tg" }, "session:A");
    const secondToken = (secondInv.body.invite as { url: string }).url.split("?start=gi_")[1]!;
    const readyEn: string[] = [];
    fm.handleGuestTelegramInviteStart("tg", { token: secondToken, userId: "777001", username: "dana_lin", displayName: "Dana Lin", reply: (m) => readyEn.push(m) });
    expect(readyEn).toEqual(["Your Telegram account is linked and your web access is ready. Ask your admin to send your sign-in code."]);
    expect(readyEn[0]).not.toContain("/web");

    setLocale("zh-TW");
    const thirdInv = fm.createGuestTelegramInvite({ adapterId: "tg" }, "session:A");
    const thirdToken = (thirdInv.body.invite as { url: string }).url.split("?start=gi_")[1]!;
    const readyZh: string[] = [];
    fm.handleGuestTelegramInviteStart("tg", { token: thirdToken, userId: "777001", username: "dana_lin", displayName: "Dana Lin", reply: (m) => readyZh.push(m) });
    expect(readyZh).toEqual(["你的 Telegram 帳號已綁定，網頁存取已就緒。請管理員傳送登入碼給你。"]);
    expect(readyZh[0]).not.toContain("/web");
  });

  it("enforces botUsername presence, per-admin rate limit (10/10m), cancellation, and caller revocation", () => {
    const { fm: noBot } = fleetHarness({ botUsername: undefined });
    expect(noBot.createGuestTelegramInvite({ adapterId: "tg" }, "session:A")).toMatchObject({ status: 409, body: { code: "bot_username_unavailable" } });
    expect(noBot.createGuestTelegramInvite({ adapterId: "missing" }, "session:A")).toMatchObject({ status: 404, body: { code: "connection_unavailable" } });

    const { fm } = fleetHarness({ botUsername: "agend_fleet_bot" });
    expect(fm.createGuestTelegramInvite({ adapterId: "tg" }, "session:A", () => false)).toMatchObject({ status: 401, body: { code: "revoked" } });

    // Cancel unused invite -> subsequent redemption fails.
    const c = fm.createGuestTelegramInvite({ adapterId: "tg" }, "session:cancel");
    const inv = c.body.invite as { id: string; url: string };
    const token = inv.url.split("?start=gi_")[1]!;
    expect(fm.cancelGuestTelegramInvite(inv.id, "session:cancel").status).toBe(200);
    expect(fm.cancelGuestTelegramInvite(inv.id, "session:cancel").status).toBe(404);
    const replies: string[] = [];
    fm.handleGuestTelegramInviteStart("tg", { token, userId: "8881", username: null, displayName: "Late", reply: (m) => replies.push(m) });
    expect(replies).toEqual([t("web.guest_invite_invalid")]);

    // Rate limit: 10 per 10m per admin; independent per admin.
    for (let i = 0; i < 10; i++) {
      expect(fm.createGuestTelegramInvite({ adapterId: "tg" }, "session:A").status).toBe(200);
    }
    const limited = fm.createGuestTelegramInvite({ adapterId: "tg" }, "session:A");
    expect([limited.status, limited.body.code]).toEqual([429, "rate_limited"]);
    expect(fm.createGuestTelegramInvite({ adapterId: "tg" }, "session:B").status).toBe(200);
  });
});

describe("#5582: settings-api POST /api/settings/guests/telegram-invite and /cancel access control", () => {
  function apiHarness() {
    const root = tmp("agend-5582-tgapi-");
    const path = join(root, "fleet.yaml");
    const config: any = {
      defaults: {},
      channels: [{ id: "tg", type: "telegram", group_id: "-100123", bot_token_env: "X" }],
      instances: { a: { working_directory: root } },
    };
    writeFileSync(path, yaml.dump(config));
    const TOKEN = "c".repeat(48);
    const sessions = new WebSessionStore();
    const adminSid = sessions.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(TOKEN) }).sessionId as string;
    const guestSid = sessions.create({ tier: "guest", surface: "local", label: "guest", tokenEpoch: tokenEpoch(TOKEN), owner: { adapterId: "tg", userId: "111" } }).sessionId as string;
    const EXPOSURE = "e".repeat(32);
    const gwAdminSid = sessions.create({ tier: "admin", surface: "gateway", exposureId: EXPOSURE, label: "gw-admin", tokenEpoch: tokenEpoch(TOKEN) }).sessionId as string;
    const gwReadSid = sessions.create({ tier: "read", surface: "gateway", exposureId: EXPOSURE, label: "gw-read", tokenEpoch: tokenEpoch(TOKEN) }).sessionId as string;
    const createGuestTelegramInvite = vi.fn(() => ({
      status: 200,
      body: { ok: true, invite: { id: "inv-1", adapterId: "tg", label: "Dana", createdAt: 1, expiresAt: 2, redeemedAt: null, redeemedUserId: null, redeemedUsername: null, redeemedDisplayName: null, url: "https://t.me/bot?start=gi_" + "a".repeat(32) } },
    }));
    const cancelGuestTelegramInvite = vi.fn(() => ({ status: 200, body: { ok: true } }));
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
      createGuestTelegramInvite,
      cancelGuestTelegramInvite,
    } as unknown as SettingsApiContext;

    function post(route: string, body: unknown, opts: { as?: "admin" | "read" | "guest" | "none"; publicLink?: boolean } = {}) {
      return new Promise<{ status: number; headers: Record<string, string>; body: any }>((resolve, reject) => {
        const req = new EventEmitter() as any;
        req.method = "POST";
        req.url = route;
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
        const handled = handleSettingsRequest(req, res, new URL(`http://localhost${route}`), ctx);
        if (!handled) return reject(new Error("route not handled"));
        if (body !== undefined) req.emit("data", Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
        req.emit("end");
      });
    }
    return { post, createGuestTelegramInvite, cancelGuestTelegramInvite };
  }

  it("permits admin (local or public-link per M-3278) with Cache-Control: no-store and refuses public-link read, guest, and unauthenticated callers", async () => {
    const h = apiHarness();
    const okCreate = await h.post("/api/settings/guests/telegram-invite", { adapterId: "tg", label: "Dana" }, { as: "admin" });
    expect(okCreate.status).toBe(200);
    expect(okCreate.headers["cache-control"]).toBe("no-store");
    expect(h.createGuestTelegramInvite).toHaveBeenCalledTimes(1);

    const okCancel = await h.post("/api/settings/guests/telegram-invite/cancel", { id: "inv-1" }, { as: "admin" });
    expect(okCancel.status).toBe(200);
    expect(okCancel.headers["cache-control"]).toBe("no-store");
    expect(h.cancelGuestTelegramInvite).toHaveBeenCalledTimes(1);

    for (const route of ["/api/settings/guests/telegram-invite", "/api/settings/guests/telegram-invite/cancel"]) {
      const payload = route.endsWith("/cancel") ? { id: "inv-1" } : { adapterId: "tg" };
      expect((await h.post(route, payload, { publicLink: true, as: "read" })).status).toBe(401);
      expect((await h.post(route, payload, { publicLink: true, as: "none" })).status).toBe(401);
      expect([401, 403]).toContain((await h.post(route, payload, { as: "guest" })).status);
      expect((await h.post(route, payload, { as: "none" })).status).toBe(401);
    }
    expect(h.createGuestTelegramInvite).toHaveBeenCalledTimes(1);
    expect(h.cancelGuestTelegramInvite).toHaveBeenCalledTimes(1);

    const pubCreate = await h.post("/api/settings/guests/telegram-invite", { adapterId: "tg" }, { publicLink: true, as: "admin" });
    expect(pubCreate.status).toBe(200);
    expect(pubCreate.headers["cache-control"]).toBe("no-store");
    const pubCancel = await h.post("/api/settings/guests/telegram-invite/cancel", { id: "inv-1" }, { publicLink: true, as: "admin" });
    expect(pubCancel.status).toBe(200);
    expect(pubCancel.headers["cache-control"]).toBe("no-store");

    expect(isPublicWebRoute("POST", "/api/settings/guests/telegram-invite")).toBe(true);
    expect(isPublicWebRoute("GET", "/api/settings/guests/telegram-invite")).toBe(false);
    expect(isPublicWebRoute("POST", "/api/settings/guests/telegram-invite/cancel")).toBe(true);
    expect(isPublicWebRoute("GET", "/api/settings/guests/telegram-invite/cancel")).toBe(false);

    expect((await h.post("/api/settings/guests/telegram-invite", { adapterId: "" }, { as: "admin" })).status).toBe(400);
    expect((await h.post("/api/settings/guests/telegram-invite/cancel", { id: "   " }, { as: "admin" })).status).toBe(400);
  });
});
