/**
 * S-400 (M-4544 / M-4543 P2-6): /api/settings/guests/send-code, /api/settings/guests/revoke,
 * and the admin branch of guestSettingsCaller must live-check adminGate (isFleetAdmin) when
 * an admin web session is bound to a chat account (`session.owner`).
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { handleSettingsRequest, type SettingsApiContext } from "../src/settings-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { WEB_CSRF_HEADER, WEB_SESSION_COOKIE, WEB_SESSION_COOKIE_SECURE } from "../src/web-auth.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";

const dirs: string[] = [];
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const TOKEN = "c".repeat(48);
const EXPOSURE = "e".repeat(32);

function makeFleetHarness(allowedByAdapter: Record<string, string[]>) {
  const dir = mkdtempSync(join(tmpdir(), "agend-s400-"));
  dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  const quiet = () => {};
  fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, child: () => fm.logger };
  fm.fleetConfig = {
    defaults: {},
    instances: { a: { working_directory: dir } },
    channels: Object.entries(allowedByAdapter).map(([id, users]) => ({
      id,
      type: id === "tg" ? "telegram" : "discord",
      access: { allowed_users: [...users] },
    })),
    web: { guests: { enabled: true, grants: { "dc:111": { instances: ["a"] } } } },
  };
  writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 });
  fm.initializeWebAuthTokens();
  cleanups.push(() => { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); });

  const sendCode = vi.fn(async (_owner: unknown, _by: string, current?: () => boolean): Promise<{ status: number; body: Record<string, unknown> }> => ({
    status: 200,
    body: { ok: true, outcome: "sent", stillCurrent: current?.() ?? null },
  }));
  const revoke = vi.fn(() => ({ count: 1, durable: true }));
  const overview = vi.fn(() => ({ enabled: true, guests: [] }));
  const people = vi.fn(() => ({ people: [] }));
  fm.sendGuestCodeByAdmin = sendCode;
  fm.revokeGuestWebSessions = revoke;
  fm.guestOverview = overview;
  fm.guestPeople = people;

  const setAdmins = (adapterId: string, users: string[]) => {
    const ch = fm.fleetConfig.channels.find((c: any) => c.id === adapterId);
    if (ch) ch.access.allowed_users = [...users];
  };

  const token = fm.webToken as string;
  const makeSession = (opts: { owner?: { adapterId: string; userId: string }; gateway?: boolean }) =>
    fm.webSessions.create({
      tier: "admin",
      surface: opts.gateway ? "gateway" : "local",
      ...(opts.gateway ? { exposureId: EXPOSURE } : {}),
      label: "admin-browser",
      tokenEpoch: tokenEpoch(token),
      ...(opts.owner ? { owner: opts.owner } : {}),
    }).sessionId as string;

  const call = (
    method: string,
    path: string,
    body: unknown,
    opts: { sid?: string; headerToken?: boolean; gateway?: boolean; beforeBody?: () => void } = {},
  ) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = new EventEmitter() as any;
      req.method = method;
      req.url = path;
      req.destroy = () => undefined;
      if (opts.headerToken) {
        req.headers = { host: "localhost", "x-agend-token": token };
      } else {
        const sid = opts.sid ?? "";
        req.headers = opts.gateway
          ? { host: "localhost", origin: "https://x.example", cookie: `${WEB_SESSION_COOKIE_SECURE}=${sid}`, [WEB_CSRF_HEADER]: csrfTokenFor(sid) }
          : { host: "localhost", origin: "http://localhost", cookie: `${WEB_SESSION_COOKIE}=${sid}`, [WEB_CSRF_HEADER]: csrfTokenFor(sid) };
      }
      if (opts.gateway) {
        bindGatewayRequest(req, { surface: "gateway", exposureId: EXPOSURE, expectedOrigin: "https://x.example", isCurrent: () => true });
      }
      let status = 0;
      const res = {
        headersSent: false,
        destroyed: false,
        writeHead(code: number) { status = code; this.headersSent = true; },
        setHeader: vi.fn(),
        end(text: string) { resolve({ status, body: text ? JSON.parse(text) : {} }); },
      } as any;
      try {
        const handled = handleSettingsRequest(req, res, new URL(path, "http://localhost"), fm as unknown as SettingsApiContext);
        expect(handled).toBe(true);
        queueMicrotask(() => {
          opts.beforeBody?.();
          if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
          req.emit("end");
        });
      } catch (err) {
        reject(err);
      }
    });

  return { fm, sendCode, revoke, overview, people, setAdmins, makeSession, call };
}

describe("S-400: live admin re-check in guestSettingsCaller for guests/send-code and guests/revoke", () => {
  it("allows a current chat admin and refuses the same live session after removal from admin_users", async () => {
    const h = makeFleetHarness({ dc: ["admin-1"] });
    const sid = h.makeSession({ owner: { adapterId: "dc", userId: "admin-1" } });
    const gwSid = h.makeSession({ owner: { adapterId: "dc", userId: "admin-1" }, gateway: true });

    // While still an admin: both routes succeed on local and gateway.
    expect((await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { sid })).status).toBe(200);
    expect((await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, { sid })).status).toBe(200);
    expect((await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { sid: gwSid, gateway: true })).status).toBe(200);
    expect((await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, { sid: gwSid, gateway: true })).status).toBe(200);
    expect((await h.call("GET", "/api/settings/guests", undefined, { sid })).status).toBe(200);
    expect((await h.call("GET", "/api/settings/guests/people", undefined, { sid })).status).toBe(200);
    expect(h.sendCode).toHaveBeenCalledTimes(2);
    expect(h.revoke).toHaveBeenCalledTimes(2);

    // Demote admin-1 without revoking the web session itself.
    h.setAdmins("dc", ["admin-2"]);

    // Every guestSettingsCaller-gated route now refuses the demoted session.
    expect((await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { sid })).status).toBe(401);
    expect((await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, { sid })).status).toBe(401);
    expect((await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { sid: gwSid, gateway: true })).status).toBe(401);
    expect((await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, { sid: gwSid, gateway: true })).status).toBe(401);
    expect((await h.call("GET", "/api/settings/guests", undefined, { sid })).status).toBe(403);
    expect((await h.call("GET", "/api/settings/guests/people", undefined, { sid })).status).toBe(401);
    expect(h.sendCode).toHaveBeenCalledTimes(2);
    expect(h.revoke).toHaveBeenCalledTimes(2);
  });

  it("refuses demotion happening mid-request (during body read and inside sendGuestCodeByAdmin current() re-check)", async () => {
    const h = makeFleetHarness({ dc: ["admin-1"] });
    const sid = h.makeSession({ owner: { adapterId: "dc", userId: "admin-1" } });

    // Demoted after initial check, before request body finishes on /guests/revoke.
    const revokedMidBody = await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, {
      sid,
      beforeBody: () => h.setAdmins("dc", []),
    });
    expect(revokedMidBody.status).toBe(401);
    expect(h.revoke).not.toHaveBeenCalled();

    // Re-add admin-1 and verify sendGuestCodeByAdmin's live current() callback drops to false upon demotion.
    h.setAdmins("dc", ["admin-1"]);
    const observed: boolean[] = [];
    h.sendCode.mockImplementationOnce(async (_o, _by, current) => {
      observed.push(current!());
      h.setAdmins("dc", []);
      observed.push(current!());
      return { status: 401, body: { ok: false, outcome: "revoked", error: "no longer authorized" } };
    });
    const res = await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { sid });
    expect(observed).toEqual([true, false]);
    expect(res.status).toBe(401);
  });

  it("checks the session owner's own adapter (admin on tg does not authorize a dc-owned session)", async () => {
    const h = makeFleetHarness({ dc: [], tg: ["admin-1"] });
    const dcSid = h.makeSession({ owner: { adapterId: "dc", userId: "admin-1" } });
    const tgSid = h.makeSession({ owner: { adapterId: "tg", userId: "admin-1" } });

    expect((await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { sid: dcSid })).status).toBe(401);
    expect((await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, { sid: dcSid })).status).toBe(401);
    expect((await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { sid: tgSid })).status).toBe(200);
    expect((await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, { sid: tgSid })).status).toBe(200);
  });

  it("keeps host-operator sessions (no owner) and header-token callers working, and fails closed if ctx.isFleetAdmin is missing for an owner-bound session", async () => {
    const h = makeFleetHarness({ dc: [] });
    const hostSid = h.makeSession({});
    expect((await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { sid: hostSid })).status).toBe(200);
    expect((await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, { sid: hostSid })).status).toBe(200);
    expect((await h.call("POST", "/api/settings/guests/send-code", { adapterId: "dc", userId: "111" }, { headerToken: true })).status).toBe(200);
    expect((await h.call("POST", "/api/settings/guests/revoke", { adapterId: "dc", userId: "111" }, { headerToken: true })).status).toBe(200);

    // Context without isFleetAdmin must fail closed for an owner-bound admin session.
    const sessions = new WebSessionStore();
    const ownedSid = sessions.create({ tier: "admin", surface: "local", label: "owned", tokenEpoch: tokenEpoch(TOKEN), owner: { adapterId: "dc", userId: "admin-1" } }).sessionId as string;
    const bareCtx = {
      webToken: TOKEN,
      webSessions: sessions,
      fleetConfig: null,
      configPath: null,
      dataDir: dirs[0]!,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      getRawFleetConfig: () => ({}),
      saveFleetConfig: vi.fn(),
      lifecycle: { isPaused: () => false, pause: vi.fn(), wake: vi.fn() },
      sendGuestCodeByAdmin: vi.fn(async () => ({ status: 200, body: { ok: true } })),
      revokeGuestWebSessions: vi.fn(() => ({ count: 1, durable: true })),
    } as unknown as SettingsApiContext;

    for (const path of ["/api/settings/guests/send-code", "/api/settings/guests/revoke"]) {
      const req = new EventEmitter() as any;
      req.method = "POST"; req.url = path; req.destroy = () => undefined;
      req.headers = { host: "localhost", origin: "http://localhost", cookie: `${WEB_SESSION_COOKIE}=${ownedSid}`, [WEB_CSRF_HEADER]: csrfTokenFor(ownedSid) };
      let status = 0;
      const done = new Promise<number>(resolve => {
        const res = { headersSent: false, destroyed: false, writeHead(c: number) { status = c; this.headersSent = true; }, setHeader: vi.fn(), end() { resolve(status); } } as any;
        handleSettingsRequest(req, res, new URL(path, "http://localhost"), bareCtx);
      });
      expect(await done, path).toBe(401);
    }
    expect(bareCtx.sendGuestCodeByAdmin).not.toHaveBeenCalled();
    expect(bareCtx.revokeGuestWebSessions).not.toHaveBeenCalled();
  });
});
