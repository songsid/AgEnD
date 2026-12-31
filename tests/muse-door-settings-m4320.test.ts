/**
 * M-4320 (#5053): Settings token routes — list/create/revoke for an admin on
 * the AgEnD computer. Over the fixed link: verified-fixed-link-keys-6243.test.ts.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupGuide } from "../src/connect/assistant-setup.js";
import { MuseDoorTokens } from "../src/muse-door-tokens.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";

const token = "t".repeat(48);
let dir = "";

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "muse-door-settings-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

function sessionsFor(tier: "admin" | "read" = "admin", owner?: { adapterId: string; userId: string }) {
  const sessions = new WebSessionStore();
  const s = sessions.create({ tier, surface: "local", label: "Device label", tokenEpoch: tokenEpoch(token), ...(owner ? { owner } : {}) } as never);
  return { sessions, sessionId: (s as { sessionId: string }).sessionId };
}

function call(method: string, path: string, body?: unknown, opts: { tier?: "admin" | "read"; link?: boolean; noAuth?: boolean; owner?: { adapterId: string; userId: string }; personName?: string } = {}) {
  const { sessions, sessionId } = sessionsFor(opts.tier, opts.owner);
  const headers: Record<string, string> = { host: "127.0.0.1:19280", "content-type": "application/json" };
  if (!opts.noAuth) {
    headers.cookie = `agend_session=${sessionId}`;
    headers.origin = "http://127.0.0.1:19280";
    headers["sec-fetch-site"] = "same-origin";
    headers["x-agend-csrf"] = csrfTokenFor(sessionId);
  }
  return new Promise<{ status: number; body: unknown }>((resolve) => {
    const req = Object.assign(new EventEmitter(), { method, url: path, headers, destroy: vi.fn() });
    if (opts.link) bindGatewayRequest(req as never, { surface: "gateway", named: true, exposureId: "e".repeat(32), expectedOrigin: "https://x", isCurrent: () => true });
    let status = 0;
    const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {}, writeHead: (c: number) => { status = c; }, end: (t = "") => resolve({ status, body: t ? JSON.parse(String(t)) : null }) });
    const ctx = { dataDir: dir, webToken: token, webSessions: sessions, logger: { debug() {}, info() {}, warn() {}, error() {} },
      ...(opts.personName !== undefined ? { webPerson: () => ({ name: opts.personName }) } : {}) } as never;
    handleSettingsRequest(req as never, res as never, new URL(path, "http://127.0.0.1:19280"), ctx);
    if (body !== undefined) { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); } else { req.emit("end"); }
  });
}

describe("settings muse-door tokens", () => {
  it.each(["en", "zh-TW"] as const)("serves only the shared %s guide to local admins", async language => {
    const path = "/api/settings/muse-door?guide=" + language;
    expect(await call("GET", path)).toEqual({ status: 200, body: { guide: setupGuide[language] } });
    for (const opts of [{ link: true }, { noAuth: true }, { tier: "read" as const }]) {
      expect((await call("GET", path, undefined, opts)).status).toBe(403);
    }
  });

  it("starts empty, creates a token showing its secret once, then lists without it", async () => {
    expect((await call("GET", "/api/settings/muse-door")).body).toEqual({ tokens: [] });
    const created = await call("POST", "/api/settings/muse-door", { label: "my Muse" });
    expect(created.status).toBe(200);
    const { id, secret } = created.body as { id: string; secret: string };
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    // The stored verifier authenticates the bearer on the door.
    expect(new MuseDoorTokens(dir).verify(secret)?.id).toBe(id);
    const listed = await call("GET", "/api/settings/muse-door");
    expect(listed.body).toEqual({ tokens: [{ id, label: "my Muse", person: expect.any(String), created_at: expect.any(String), revoked_at: null, last_used_at: null }] });
    expect(JSON.stringify(listed.body)).not.toContain(secret);
    // M-4378: the door's last use, once there is one.
    new MuseDoorTokens(dir).markUsed(id, Date.parse("2026-12-11T01:00:00.000Z"));
    expect(((await call("GET", "/api/settings/muse-door")).body as { tokens: Array<{ last_used_at: string | null }> }).tokens[0]!.last_used_at)
      .toBe("2026-12-11T01:00:00.000Z");
  });

  it("revokes, and an unknown id revokes nothing", async () => {
    const created = await call("POST", "/api/settings/muse-door", { label: "t" });
    const id = (created.body as { id: string }).id;
    expect(await call("POST", "/api/settings/muse-door/revoke", { id })).toMatchObject({ status: 200, body: { ok: true, revoked: true } });
    expect(await call("POST", "/api/settings/muse-door/revoke", { id })).toMatchObject({ status: 200, body: { ok: true, revoked: false } });
    expect(await call("POST", "/api/settings/muse-door/revoke", { id: "nope" })).toMatchObject({ status: 200, body: { ok: true, revoked: false } });
  });

  it("refuses no session, a read tier, and a session that is not the link's own", async () => {
    const anon = await call("GET", "/api/settings/muse-door", undefined, { noAuth: true });
    const reader = await call("GET", "/api/settings/muse-door", undefined, { tier: "read" });
    const linked = await call("GET", "/api/settings/muse-door", undefined, { link: true });
    expect([anon.status, reader.status, linked.status]).toEqual([403, 403, 403]);
    expect((linked.body as { error: string }).error).toBe("admin_required");
  });

  it("validates input", async () => {
    expect((await call("POST", "/api/settings/muse-door", {})).status).toBe(400);
    expect((await call("POST", "/api/settings/muse-door/revoke", {})).status).toBe(400);
  });

  it("binds an owner account by name, not the device label", async () => {
    const me = { adapterId: "discord", userId: "999" };
    const created = await call("POST", "/api/settings/muse-door", { label: "t" }, { owner: me, personName: "Pat" });
    expect(created.status).toBe(200);
    const listed = (await call("GET", "/api/settings/muse-door", undefined, { owner: me, personName: "Pat" })).body as { tokens: Array<{ id: string; person: string }> };
    const row = listed.tokens.find(t => t.id === (created.body as { id: string }).id)!;
    expect(row.person).toBe("Pat");
  });

  it("treats the unset default name as no name: the token speaks as the Owner", async () => {
    const created = await call("POST", "/api/settings/muse-door", { label: "t" }, { personName: "web-user" });
    expect(created.status).toBe(200);
    const listed = (await call("GET", "/api/settings/muse-door", undefined, { personName: "web-user" })).body as { tokens: Array<{ id: string; person: string }> };
    const row = listed.tokens.find(t => t.id === (created.body as { id: string }).id)!;
    expect(row.person).toBe("Owner");
  });

  it("uses a real name once one is set", async () => {
    const me = { adapterId: "discord", userId: "999" };
    const created = await call("POST", "/api/settings/muse-door", { label: "t" }, { owner: me, personName: "Pat" });
    expect(created.status).toBe(200);
    const listed = (await call("GET", "/api/settings/muse-door", undefined, { owner: me, personName: "Pat" })).body as { tokens: Array<{ id: string; person: string }> };
    const row = listed.tokens.find(t => t.id === (created.body as { id: string }).id)!;
    expect(row.person).toBe("Pat");
  });

  it("revoked tokens free the cap: 16 live is the limit", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 16; i++) {
      const r = await call("POST", "/api/settings/muse-door", { label: `t${i}` });
      expect(r.status).toBe(200);
      ids.push((r.body as { id: string }).id);
    }
    expect((await call("POST", "/api/settings/muse-door", { label: "one-more" })).status).toBe(400);
    expect(await call("POST", "/api/settings/muse-door/revoke", { id: ids[0] })).toMatchObject({ status: 200, body: { revoked: true } });
    expect((await call("POST", "/api/settings/muse-door", { label: "again" })).status).toBe(200);
  });
});
