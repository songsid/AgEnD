import { request } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { createPublicWebGateway } from "../src/public-web-gateway.js";
import { handleWebRequest } from "../src/web-api.js";
import { LoginWindowLock } from "../src/login-window-lock.js";
import { FleetManager } from "../src/fleet-manager.js";
import { ClaudeSetupTokens } from "../src/claude-setup-token.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { setLocale } from "../src/locale.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const route = "/ui/claude-credentials/setup-token";
const start = { operation: "start", profile: "sample", revision: 2 };
const secret = "synthetic-private-fixture";
async function fixture(platform = "discord", quick = false) {
  setLocale("en");
  const hostname = quick ? "synthetic.trycloudflare.com" : "dashboard.example.com";
  const token = "sample-" + "x".repeat(32), exposureId = "synthetic-link";
  const owner = { adapterId: "channel", userId: "operator-test" };
  const sessions = new WebSessionStore({});
  const create = (tier: "admin" | "guest" = "admin") => sessions.create({
    tier, owner, exposureId, surface: "gateway", label: "Test browser", tokenEpoch: tokenEpoch(token),
  });
  const admin = create(), dm = vi.fn(async (_id: string, _text: string, _opts: unknown) => ({ messageId: "sent", chatId: "direct" }));
  let authorized = true, alive = true;
  const adapter = { type: platform, sendDirect: dm };
  const transport = {
    start: vi.fn(async () => {}), capture: async () => alive ? "https://claude.ai/oauth/authorize?code=true\nPaste code here if prompted >" : "",
    status: async () => ({ alive, exitCode: 0 }), write: vi.fn(async () => { alive = false; }),
    close: async () => {}, takeToken: () => secret,
  };
  const commit = vi.fn(async () => ({ credential: { revision: 3 } as any, pending: [] }));
  const controller = new ClaudeSetupTokens({ lock: new LoginWindowLock(), transport: () => transport,
    metadata: () => ({ revision: 2 } as any), commit });
  const log = vi.fn();
  const fm = Object.assign(Object.create(FleetManager.prototype, { webToken: { value: token } }), {
    logger: { warn: log, error: log, info: log, debug: log },
    adapters: new Map([[owner.adapterId, adapter]]), webSessions: sessions,
    fleetConfig: { channels: [{ type: platform }] }, outsideLink: () => null, adminGate: () => "ok",
    webAuthorityState: () => ({ enabled: true, namedLink: true, loopbackOnly: false, epoch: 1 }),
    sessionAuthorizationStore: () => ({ get: () => authorized ? {
      handle: admin.record.handle, owner, epoch: 1, authorizedAt: Date.now(), until: Date.now() + 60_000,
    } : null }),
    claudeCredentialMetadata: () => ({ revision: 2 }), claudeCredentialConsumers: () => ({ users: [] }),
    claudeSetupTokensInstance: controller,
  });
  const gateway = createPublicWebGateway({ hostname: quick ? undefined : hostname, exposureId, isCurrent: () => true, isOpen: () => true,
    dispatch(req, res) { if (!handleWebRequest(req, res, new URL(req.url!, "https://" + hostname), fm)) { res.writeHead(404); res.end(); } },
  });
  const base = await gateway.listen(); gateway.setHost(hostname);
  cleanup.push(async () => { gateway.close(); await controller.close(); });
  const responses: string[] = [];
  function call(body?: unknown, session = admin, path = route, csrf = csrfTokenFor(session.sessionId)) {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request(new URL(path, base), { method: body ? "POST" : "GET", headers: {
        host: hostname, origin: "https://" + hostname, cookie: "__Host-agend_session=" + session.sessionId,
        "x-agend-csrf": csrf, "content-type": "application/json",
      } }, res => {
        let data = ""; res.on("data", chunk => data += chunk);
        res.on("end", () => { responses.push(data); resolve({ status: res.statusCode!, body: JSON.parse(data) }); });
      });
      req.on("error", reject); req.end(body ? JSON.stringify(body) : undefined);
    });
  }
  return { call, admin, create, fm, dm, commit, transport, log, responses, revoke() { authorized = false; } };
}

it.each(["discord", "telegram"])("a verified %s browser gets one direct notice at each boundary", async platform => {
  const f = await fixture(platform);
  expect((await f.call(undefined, f.admin, route + "?profile=sample")).body).toMatchObject({ setupTokenOnly: true, credential: { revision: 2 } });
  expect(f.dm).not.toHaveBeenCalled();
  const first = await f.call(start);
  expect(first.status).toBe(200);
  const { id, revision } = first.body.login;
  expect((await f.call(start)).body.login.id).toBe(id);
  expect(f.dm).toHaveBeenCalledOnce();
  expect(f.dm.mock.invocationCallOrder[0]).toBeLessThan(f.transport.start.mock.invocationCallOrder[0]!);
  await f.call({ operation: "input", id, revision, action: { kind: "code", value: "synthetic-code" } });
  await vi.waitFor(() => expect(f.dm).toHaveBeenCalledTimes(2), { timeout: 3000 });
  expect((await f.call({ operation: "read", id })).body.login.phase).toBe("done");
  expect(f.commit).toHaveBeenCalledOnce();
  expect(f.commit.mock.invocationCallOrder[0]).toBeLessThan(f.dm.mock.invocationCallOrder[1]!);
  expect(f.dm.mock.calls[0]![1]).toContain("replacement started");
  expect(f.dm.mock.calls[1]![1]).toContain("token replaced");
  for (const [recipient, text] of f.dm.mock.calls) {
    expect(recipient).toBe("operator-test");
    expect(text).toContain("sample"); expect(text).toContain("Test browser"); expect(text).toContain("fixed link");
    expect(text).toMatch(/\d{4}-\d\d-\d\dT/);
  }
  expect(JSON.stringify([f.responses, f.dm.mock.calls, f.log.mock.calls])).not.toContain(secret);
});

it("refuses unverified, guest, wrong CSRF, temporary link and general credential requests", async () => {
  const f = await fixture(), quick = await fixture("discord", true);
  expect((await f.call(start, f.create())).status).toBe(403);
  expect((await f.call(start, f.create("guest"))).status).toBeGreaterThanOrEqual(400);
  expect((await f.call(start, f.admin, route, "bad")).status).toBe(401);
  expect((await f.call(undefined, f.admin, "/ui/claude-credentials")).status).toBe(404);
  expect((await quick.call(start)).status).toBe(404);
  expect((await quick.call()).status).toBe(404);
  for (const fixture of [f, quick]) {
    expect(fixture.dm).not.toHaveBeenCalled(); expect(fixture.transport.start).not.toHaveBeenCalled();
  }
});

it("cancelling a started flow keeps only the first notice", async () => {
  const f = await fixture(), first = await f.call(start);
  await f.call({ operation: "cancel", id: first.body.login.id });
  expect(f.dm).toHaveBeenCalledOnce(); expect(f.commit).not.toHaveBeenCalled();
});
it("a failed start notice or lost authorization during delivery prevents launch", async () => {
  const f = await fixture();
  f.dm.mockRejectedValueOnce(Error("unreachable"));
  await f.call(start);
  expect(f.dm).toHaveBeenCalledOnce(); expect(f.transport.start).not.toHaveBeenCalled();
  const g = await fixture();
  g.dm.mockImplementationOnce(async () => { g.revoke(); return { messageId: "sent", chatId: "direct" }; });
  await g.call(start);
  expect(g.dm).toHaveBeenCalledOnce(); expect(g.transport.start).not.toHaveBeenCalled();
});

it("losing verification after start prevents input and saving", async () => {
  const f = await fixture();
  const { id, revision } = (await f.call(start)).body.login;
  f.revoke();
  expect((await f.call({ operation: "input", id, revision, action: { kind: "code", value: "synthetic-code" } })).status).toBe(403);
  expect(f.transport.write).not.toHaveBeenCalled();
  expect(f.commit).not.toHaveBeenCalled();
  expect(f.dm).toHaveBeenCalledOnce();
});

it("completion notice failure retries once without repeating or undoing the save", async () => {
  const f = await fixture();
  const { id, revision } = (await f.call(start)).body.login;
  f.dm.mockRejectedValue(Error(secret));
  await f.call({ operation: "input", id, revision, action: { kind: "code", value: "synthetic-code" } });
  await vi.waitFor(() => expect(f.dm).toHaveBeenCalledTimes(3), { timeout: 3000 });
  expect((await f.call({ operation: "read", id })).body.login.phase).toBe("done");
  expect(f.dm.mock.calls[1]).toEqual(f.dm.mock.calls[2]);
  expect(f.commit).toHaveBeenCalledOnce();
  expect(JSON.stringify([f.log.mock.calls, f.responses])).not.toContain(secret);
});

it("a named link still honors the authority policy and requires a DM-capable admin adapter", async () => {
  const f = await fixture();
  const normal = f.fm.webAuthorityState;
  for (const policy of [{ namedLink: false }, { enabled: false }, { loopbackOnly: true }]) {
    f.fm.webAuthorityState = () => ({ ...normal(), ...policy });
    expect((await f.call()).status).toBe(403);
    expect((await f.call(start)).status).toBe(403);
  }
  f.fm.webAuthorityState = normal;
  f.fm.adapters.get("channel").sendDirect = undefined;
  expect((await f.call(start)).status).toBe(403);
  expect(f.dm).not.toHaveBeenCalled();
  expect(f.transport.start).not.toHaveBeenCalled();
});
