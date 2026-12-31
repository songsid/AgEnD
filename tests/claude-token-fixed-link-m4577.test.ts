import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { handleClaudeCredentials } from "../src/web-claude-credentials.js";
import * as webAuth from "../src/web-auth.js";
import { afterEach, expect, it, vi } from "vitest";
import { createPublicWebGateway, isPublicWebRoute } from "../src/public-web-gateway.js";
import { handleWebRequest } from "../src/web-api.js";
import { LoginWindowLock } from "../src/login-window-lock.js";
import { FleetManager } from "../src/fleet-manager.js";
import { ClaudeSetupTokens, type SetupTokenOwner } from "../src/claude-setup-token.js";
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
    start: vi.fn(async () => {}), capture: async (): Promise<string> => alive ? "https://claude.ai/oauth/authorize?code=true\nPaste code here if prompted >" : "",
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
    claudeCredentialMetadata: () => ({ revision: 2, kind: "setup-token", state: "expired", account: "private" }), claudeCredentialConsumers: () => ({ users: [] }),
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
  expect((await f.call(undefined, f.admin, route + "?profile=sample")).body).toStrictEqual({ setupTokenOnly: true, credential: { revision: 2 }, consumers: { users: [] } });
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
  expect((await quick.call(undefined, quick.admin, "/ui/claude-credentials")).status).toBe(404);   // the fixed link's: verified-fixed-link-keys-6243.test.ts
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

// Exercise the credential handler independently of the listener's route filter.
// Use a real gateway session and vary the verified actor independently of it.
function handlerFixture(withOwner = true) {
  const origin = "https://dashboard.example.com", exposureId = "test-link";
  const webToken = "sample-" + "x".repeat(32), webSessions = new WebSessionStore({});
  const owner = { adapterId: "channel", userId: "operator-test" };
  const actor = { ...owner, platform: "discord" };
  const { sessionId } = webSessions.create({
    tier: "admin", surface: "gateway", exposureId, label: "Test browser",
    tokenEpoch: tokenEpoch(webToken), ...(withOwner ? { owner } : {}),
  });
  let current = true;
  const operation = vi.fn(async (run: SetupTokenOwner) => ({ current: run.current() }));
  const ctx = {
    webToken, webSessions, contactActor: () => actor,
    claudeSetupTokenNotifier: () => async () => {},
    claudeSetupTokenOperation: operation, claudeCredentialMetadata: () => ({ revision: 2 }),
    writeClaudeCredential: vi.fn(), auditClaudeCredential: vi.fn(),
  };
  function call(method = "POST", path = route, named = true) {
    const req = Object.assign(Readable.from(method === "GET" ? [] : [JSON.stringify(start)]), {
      method, url: path, headers: { origin, host: new URL(origin).host,
        cookie: "__Host-agend_session=" + sessionId, "x-agend-csrf": csrfTokenFor(sessionId),
        "content-type": "application/json" },
    }) as unknown as IncomingMessage;
    bindGatewayRequest(req, { surface: "gateway", named, exposureId, expectedOrigin: origin, isCurrent: () => current });
    return new Promise<number>(resolve => {
      let status = 0;
      const res = { setHeader() {}, writeHead(code: number) { status = code; }, end() { resolve(status); } };
      expect(handleClaudeCredentials(req, res as unknown as ServerResponse, new URL(path, origin),
        ctx as unknown as Parameters<typeof handleClaudeCredentials>[3])).toBe(true);
    });
  }
  return { call, actor, operation, expire() { current = false; } };
}

it.each([
  ["different adapter", { adapterId: "another" }, true],
  ["different user", { userId: "another" }, true],
  ["unsupported platform", { platform: "web" }, true],
  ["missing owner", {}, false],
] as const)("the handler refuses a verified actor with %s", async (_reason, change, withOwner) => {
  const f = handlerFixture(withOwner);
  Object.assign(f.actor, change);
  expect(await f.call("GET")).toBe(403);
  expect(await f.call()).toBe(403);
  expect(f.operation).not.toHaveBeenCalled();
});

it("the handler checks link currency before authentication and throughout a run", async () => {
  const f = handlerFixture();
  expect(await f.call()).toBe(200);
  const run = f.operation.mock.calls[0]![0];
  // Authentication also rejects stale links. Pin the handler's independent check.
  const auth = vi.spyOn(webAuth, "evaluateWebRequest");
  try {
    expect(run.current()).toBe(true);
    expect(auth).toHaveBeenCalled();
    auth.mockClear();
    f.expire();
    expect(run.current()).toBe(false);
    expect(await f.call()).toBe(403);
    expect(auth).not.toHaveBeenCalled();
    expect(f.operation).toHaveBeenCalledOnce();
  } finally { auth.mockRestore(); }
});

it("the handler independently refuses the temporary link, and a saved credential where the account can't be told", async () => {
  const f = handlerFixture();
  expect(await f.call("GET")).toBe(200);
  for (const method of ["GET", "POST"]) expect(await f.call(method, route, false)).toBe(403);
  for (const method of ["GET", "POST", "PUT", "DELETE"]) {
    expect(await f.call(method, "/ui/claude-credentials")).toBe(403);
  }
  expect(f.operation).not.toHaveBeenCalled();
});

it("the public helper route accepts only reads and operations", () => {
  for (const method of ["GET", "POST"]) expect(isPublicWebRoute(method, route)).toBe(true);
  for (const method of ["PUT", "DELETE"]) expect(isPublicWebRoute(method, route)).toBe(false);
});

it("the notifier rejects other adapter types even with direct messaging", async () => {
  const f = await fixture("web");
  expect(f.fm.claudeSetupTokenNotifier({ adapterId: "channel", userId: "operator-test" }, "Test browser")).toBeUndefined();
  expect(f.dm).not.toHaveBeenCalled();
});

it("a stalled fixed-link status read cannot strand the browser at authorization", async () => {
  const f = await fixture();
  const url = "https://claude.ai/oauth/authorize?code=true";
  let ready = false;
  f.transport.capture = async () => ready ? url + "\nPaste code here if prompted >" : url;
  const read = (await f.call()).body;
  const started = (await f.call({ ...start, profile: null })).body;
  expect(started.login.phase).toBe("authorization");
  const poll = { operation: "read", id: started.login.id };
  const late = (await f.call(poll)).body;
  ready = true;
  let code: any;
  await vi.waitFor(async () => {
    code = (await f.call(poll)).body;
    expect(code.login.phase).toBe("code");
  }, { timeout: 3000 });

  // Replay the gateway views, holding the first read even if the client aborts.
  const { page, h } = await import("./helpers/app-harness.js");
  const { fire } = await import("./helpers/mini-dom.js");
  const p = page({ url: "https://dashboard.example.com/settings/accounts" });
  const calls: any[] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    const response = calls.length === 1 ? started : calls.length === 2 ? late : code;
    if (calls.length === 2) await blocked;
    return { ok: true, json: async () => response };
  });
  try {
    const { ClaudeTokenFetch } = await import("/ui/js/claude-setup-token.js");
    await p.mount(h(ClaudeTokenFetch, { profile: null, read: { ok: true, ...read } }));
    vi.useFakeTimers();
    fire(p.root.querySelector("button")!, "click");
    await vi.advanceTimersByTimeAsync(750);
    expect(p.root.querySelector("a")?.getAttribute("href")).toBe(url);
    expect(p.root.querySelector("#claudeSetupTokenCode")).toBeNull();
    expect(calls[1]).toEqual(poll);
    await vi.advanceTimersByTimeAsync(10500);
    expect(p.root.querySelector("#claudeSetupTokenCode")).toBeTruthy();
    expect(calls[2]).toEqual(poll);
    release();
    await vi.advanceTimersByTimeAsync(20);
    expect(p.root.querySelector("#claudeSetupTokenCode")).toBeTruthy();
    expect(calls.filter(c => c.operation !== "read")).toEqual([{ ...start, profile: null }]);
  } finally {
    release();
    vi.useRealTimers();
    await p.unmount();
    p.restore();
    vi.unstubAllGlobals();
  }
});
