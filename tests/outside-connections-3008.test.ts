/**
 * #3008 (alpha.3; decision 28c2d3a3 rule 3, the user's simplified form hmsg-33c3d609): "Allow connections from outside"
 * on a web-only fleet.
 *
 * The rule (evaluateWebAuthority, authorityNow): a session signed in from outside with the authenticator's code
 * (SessionRecord.remote) over the link the switch opened is this computer's admin — the switch is its opt-in, in place of
 * the named/quick link options; "Only the AgEnD computer can authorize" still refuses it; the switch off, another link, a chat
 * fleet: none. Its receipts hold while the switch is on and read as none at once when it goes off.
 *
 * AGEND-122 (R1, upstream #3486, per admin): who changes what moved. Each admin has their OWN authenticator and their own
 * "ask for my code from other devices" switch (strict; web-remote-access.json, never fleet.yaml). The set-up / replace / remove and
 * the switch (`POST /ui/outside/strict`) are any role-ok admin session on a DIRECT connection (settings-role.ts: this computer or a
 * LAN/tailnet name, a chat fleet too; never a link, a guest, a header token, an agent) and act ONLY on the caller's own record —
 * another admin's app and switch are unreachable. Replacing, removing and turning the switch off need the caller's CURRENT code off
 * this computer while their own switch is on (the host operator of a web-only fleet with connections from outside on: whatever the
 * switch says). The outside switch (and signing in from outside) stay a web-only fleet's host admin on this computer. A session
 * from outside is "This fleet's admin" (was "This computer's admin").
 *
 * A real fleet over HTTP, its public link through the REAL gateway with only the tunnel stubbed (no cloudflared, no
 * trycloudflare — the leader's rule for this host):
 *  - setting up / removal answer an admin session on a direct connection (a LAN session too) and nobody else (a session over the
 *    link, a guest, a header token, no session: refused; over the link the fleet refuses them — M-3278: the gateway routes them); the switch
 *    answers only this computer's host admin;
 *  - on needs an app set up; it opens the link (owned by this computer's admin); the status shows its address here only;
 *  - over the link: the sign-in code works once, makes an admin session that is web-verified as this computer's admin,
 *    which then decides an agent's request in Needs you and applies its own settings change; a Notice says who signed in;
 *  - 5 wrong codes → a 15-minute wait (429, Retry-After) and a Notice; a code from the host's `agend web --code` never
 *    works over the link;
 *  - Off: the link closes and every session from outside ends; a new app ends them too;
 *  - the link expiring turns the switch off with a Notice (turn it on again on this computer); a tunnel that drops is
 *    reopened (twice at most);
 *  - the switch survives a restart: the link opens again when the fleet starts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { request, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { authorityNow, evaluateWebAuthority, HOST_OPERATOR, webAuthorityPolicy, type HumanAuthority, type WebAuthorityInput } from "../src/authority/web-authority.js";
import { csrfTokenFor, tokenEpoch, type SessionRecord } from "../src/web-session.js";
import { WEB_CSRF_HEADER } from "../src/web-auth.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { PublicWebLink } from "../src/public-web-link.js";
import { TunnelPurposeLane } from "../src/tunnel/purpose-lane.js";
import { WebRemoteAccess, WEB_REMOTE_ACCESS_FILE, base32Decode, hotp, totpStep, SIGNIN_FLEET_WRONG_LIMIT, TOTP_PAUSE_MS, OUTSIDE_LINK_RETRY_MS } from "../src/web-remote-access.js";
import { setLocale } from "../src/locale.js";

const dirs: string[] = [];
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s().catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers(); vi.restoreAllMocks();
});
beforeEach(() => setLocale("en"));

// ── The rule ──
const EPOCH_HASH = "a".repeat(64), NOW = 1_800_000_000_000, EXPOSURE = "e".repeat(32);
const remoteSession = (over: Partial<SessionRecord> = {}): SessionRecord => ({ handle: "0123456789abcdef", idHash: "b".repeat(64), created: NOW - 1000, lastSeen: NOW,
  absoluteExpiry: NOW + 3_600_000, idleExpiry: NOW + 3_600_000, tier: "admin", surface: "gateway", exposureId: EXPOSURE, label: "Safari", tokenEpoch: EPOCH_HASH, remote: "totp", ...over } as SessionRecord);
function judge(over: Partial<WebAuthorityInput> = {}) {
  const session = (over.session === undefined ? remoteSession() : over.session) as SessionRecord | null;
  return evaluateWebAuthority({
    session, gateway: true, peer: "quick_link", tokenEpoch: EPOCH_HASH, isAdmin: () => false,
    authorization: session ? { handle: session.handle, owner: HOST_OPERATOR, authorizedAt: NOW - 500, until: NOW + 3_600_000, epoch: 3 } : null,
    policy: webAuthorityPolicy(undefined), epoch: 3, now: NOW, hostOperator: true, outside: { exposureId: EXPOSURE }, ...over,
  });
}

describe("#3008 the rule: signed in from outside with the code is this computer's admin while the switch is on", () => {
  it.each([["quick_link"], ["named_link"]] as const)("over the %s, the named/quick link options off (the switch is the opt-in): web-verified as host/operator", peer => {
    const r = judge({ peer });
    expect([r.refusal, r.authority.kind, r.authority.actor, r.authority.session?.peer]).toEqual([null, "web-verified", { adapter_id: "host", user_id: "operator" }, peer]);
  });
  it.each([
    ["the switch off (or no app set up)", { outside: null }, "outside_sign_in"],
    ["another link than the switch's", { outside: { exposureId: "f".repeat(32) } }, "outside_sign_in"],
    ["\"Only the AgEnD computer can authorize\" on", { policy: { ...webAuthorityPolicy({ verified_authority: { loopback_only: true } } as never) } }, "loopback_only"],
    ["no authorization (ended)", { authorization: null }, "outside_sign_in"],
    ["its authorization run out", { now: NOW + 3_600_001 }, "outside_sign_in"],
    ["off the link (not a gateway request)", { gateway: false, peer: "loopback" as const }, "public_link"],
    ["a chat fleet (no host operator): today's rule — no account", { hostOperator: false }, "no_account"],
  ] as const)("%s: none (%s)", (_why, over, refusal) => {
    const r = judge(over as Partial<WebAuthorityInput>);
    expect([r.refusal, r.authority.kind]).toEqual([refusal, "none"]);
  });
  it("a session over the link that is not one signed in with the code is unchanged (the link options decide, then its account)", () => {
    expect(judge({ session: remoteSession({ remote: undefined }), policy: { ...webAuthorityPolicy({ verified_authority: { quick_link: false } } as never) } }).refusal).toBe("quick_link_off");
    expect(judge({ session: remoteSession({ remote: undefined }) }).refusal).toBe("host_sign_in");
    // …and the code's own session is not held back by that option (the switch is its opt-in).
    expect(judge({ policy: { ...webAuthorityPolicy({ verified_authority: { quick_link: false, named_link: false } } as never) } }).refusal).toBeNull();
  });
  it("#3015 review 2 (r3): a receipt from outside holds only while its session is one admitted since the last revocation", () => {
    const stored = judge().authority as HumanAuthority;                                   // handle 0123456789abcdef
    const state = { enabled: true, loopbackOnly: false, namedLink: false, quickLink: false, epoch: 3, outside: true };
    expect(authorityNow(stored, { ...state, outsideHandles: new Set(["0123456789abcdef"]) }).kind).toBe("web-verified");
    expect(authorityNow(stored, { ...state, outsideHandles: new Set(["fedcba9876543210"]) })).toMatchObject({ kind: "none", downgraded: "revoked" });
    expect(authorityNow(stored, state)).toMatchObject({ kind: "none", downgraded: "revoked" });   // no list: nobody
  });
  it("its receipts hold while the switch is on — whatever the link options say — and read as none once it is off", () => {
    const stored = judge().authority as HumanAuthority;
    const state = { enabled: true, loopbackOnly: false, namedLink: false, quickLink: false, epoch: 3, outsideHandles: new Set(["0123456789abcdef"]) };
    expect(authorityNow(stored, { ...state, outside: true }).kind).toBe("web-verified");
    expect(authorityNow(stored, { ...state, outside: false })).toMatchObject({ kind: "none", downgraded: "outside_off" });
    expect(authorityNow(stored, { ...state, outside: true, loopbackOnly: true })).toMatchObject({ kind: "none", downgraded: "loopback_only" });
    // An account's receipt over the quick link is unchanged (its option decides).
    const account = { ...stored, actor: { adapter_id: "dc", user_id: "1" } } as HumanAuthority;
    expect(authorityNow(account, { ...state, outside: true })).toMatchObject({ kind: "none", downgraded: "quick_link_off" });
  });
});

// ── A real fleet ──
interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function raw(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method, path, headers }, res => {
      let text = ""; res.on("data", (c: Buffer) => { text += c.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
    });
    r.on("error", reject); if (body !== undefined) r.write(body); r.end();
  });
}
const parse = (r: Res) => { try { return JSON.parse(r.body); } catch { return null; } };
const cookieOf = (r: Res) => { const set = r.headers["set-cookie"]; return (Array.isArray(set) ? set[0] : set)!.split(";")[0]!; };
const HOST = "outside-test.trycloudflare.com";

async function startFleet(dir?: string, opts: { ensure?: () => Promise<{ path: string; source: string }>; now?: () => number; web?: Record<string, unknown>; stopMs?: number } = {}) {
  dir ??= (() => { const d = mkdtempSync(join(tmpdir(), "agend-3008-")); dirs.push(d); return d; })();
  const fm = new FleetManager(dir), any = fm as any;
  // One auth clock for the store AND code generation. Previous-step enrollment followed by current-step
  // sign-in tests replay protection; real HTTP must not age the previous code past the accepted window.
  const authNow = () => NOW;
  const sink = () => {};
  const warns: string[] = [];
  fm.logger = { info: sink, warn: (_o: unknown, m?: string) => { if (m) warns.push(m); }, error: sink, debug: sink, trace: sink, fatal: sink, child: () => fm.logger } as unknown as typeof fm.logger;
  vi.spyOn(fm, "notifyFleetError").mockImplementation(() => true);
  fm.fleetConfig = { defaults: {}, instances: {}, web: { verified_authority: { enabled: true }, ...opts.web } } as never;
  any.webRemoteAccessState = new WebRemoteAccess(join(dir, WEB_REMOTE_ACCESS_FILE), fm.logger, authNow);
  any.initializeWebAuthTokens();
  any.startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  const address = (any.healthServer as Server).address();
  if (!address || typeof address === "string") throw new Error("missing TCP address");
  const port = address.port, origin = `http://127.0.0.1:${port}`, token = fm.getDashboardAccess().token!;
  // The tunnel, stubbed: it "publishes" the real gateway at https://HOST; its drop is ours to fire.
  const tunnel = { port: 0, starts: 0, exits: [] as Array<() => void>, fail: false };
  const manager = {
    start: vi.fn(async (_p: unknown, ctx: any) => {
      tunnel.starts++;
      if (tunnel.fail) return { ok: false as const, errorKind: "unknown", message: "stub failure" };
      tunnel.port = Number(new URL(ctx.origin).port);
      ctx.onCandidateHost(HOST);
      return { ok: true as const, handle: { pageUrl: `https://${HOST}/signin`, onUnexpectedExit: (cb: () => void) => { tunnel.exits.push(cb); return () => {}; } } };
    }),
    // A tunnel's stop takes a moment (cloudflared exiting, its lease proven gone): `stopMs` makes it as slow as asked.
    stop: vi.fn(async () => { if (opts.stopMs) await new Promise(r => setTimeout(r, opts.stopMs)); return { confirmed: true as const }; }),
  };
  any.tunnelPurposeLane = new TunnelPurposeLane(manager as never);
  any.publicWebLink = new PublicWebLink({ ...any.publicWebLinkDeps(), ensure: opts.ensure ?? (async () => ({ path: "/stub/cloudflared", source: "agend" })), provider: () => ({}) as never,
    ...(opts.now ? { now: opts.now } : {}) });
  const stop = async () => { await any.publicWebLink?.close("test end"); await new Promise<void>(resolve => { const s = any.healthServer as Server | null; any.healthServer = null; s ? s.close(() => resolve()) : resolve(); }); };
  stops.push(stop);
  /** This computer's admin: `agend web --code` and its sign-in, here. */
  const hostSignIn = async () => {
    const code = parse(await raw(port, "POST", "/auth/issue-code", { "x-agend-token": token, origin })).code as string;
    const res = await raw(port, "POST", "/auth/login", { "content-type": "application/json", origin }, JSON.stringify({ code }));
    expect(res.status).toBe(200);
    const cookie = cookieOf(res), sessionId = cookie.split("=")[1]!;
    return { cookie, sessionId };
  };
  const local = (s: { cookie: string; sessionId: string }, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    raw(port, method, path, { cookie: s.cookie, origin, "sec-fetch-site": "same-origin", "content-type": "application/json", [WEB_CSRF_HEADER]: csrfTokenFor(s.sessionId), ...extra },
      body === undefined ? undefined : JSON.stringify(body));
  /** Through the link: the gateway's port, with the tunnel's Host and Origin. */
  const outside = (method: string, path: string, opts: { session?: { cookie: string; sessionId: string }; body?: unknown } = {}) =>
    raw(tunnel.port, method, path, { host: HOST, origin: `https://${HOST}`, "sec-fetch-site": "same-origin", "content-type": "application/json", "user-agent": "Mozilla/5.0 (iPhone) Safari",
      ...(opts.session ? { cookie: opts.session.cookie, [WEB_CSRF_HEADER]: csrfTokenFor(opts.session.sessionId) } : {}) }, opts.body === undefined ? undefined : JSON.stringify(opts.body));
  /** Set up the app from this computer; returns its key. */
  const enroll = async (s: { cookie: string; sessionId: string }) => {
    const begun = await local(s, "POST", "/ui/outside/enroll", {});
    expect(begun.status).toBe(200);
    const { secret, uri } = parse(begun);
    expect(uri).toContain(`secret=${secret}`);
    const key = base32Decode(secret)!;
    const ok = await local(s, "POST", "/ui/outside/enroll/confirm", { code: hotp(key, totpStep(authNow()) - 1) });
    expect([ok.status, parse(ok)]).toEqual([200, { ok: true }]);
    return key;
  };
  /** Sign in through the link with the app's code (the current step). */
  const codeIn = async (key: Buffer, offset = 0) => {
    const r = await outside("POST", "/auth/totp", { body: { code: hotp(key, totpStep(authNow()) + offset) } });
    return r.status === 200 ? { status: 200, cookie: cookieOf(r), sessionId: cookieOf(r).split("=")[1]!, res: r } : { status: r.status, res: r };
  };
  const notices = () => (fm.webNoticesFeed()?.view().items ?? []).map(n => n.text);
  return { dir, fm, any, port, origin, token, tunnel, manager, stop, hostSignIn, local, outside, enroll, codeIn, notices, warns, authNow };
}

describe("#3008 a real fleet: connections from outside", () => {
  it("M-3893: enrollment and sign-in do not depend on the host crossing a TOTP step during HTTP", async () => {
    // Leave HTTP/timers live, but force the previously racy wall-clock transition at server validation.
    let wall = NOW;
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    const h = await startFleet(), s = await h.hostSignIn();
    const access = h.fm.webRemoteAccess()!;
    const confirm = access.confirmEnrollment.bind(access);
    vi.spyOn(access, "confirmEnrollment").mockImplementation((...args) => {
      wall += 30_000;
      return confirm(...args);
    });
    const key = await h.enroll(s);
    expect((await h.local(s, "POST", "/ui/outside/switch", { on: true })).status).toBe(200);
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    expect((await h.codeIn(key)).status).toBe(200);
  }, 20_000);

  it("a signed-in admin on a direct connection sets it up (this computer or a LAN name); only this computer's host admin switches it; on needs an app; on opens the link, its address shown here only", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    // From a LAN peer (a reverse proxy's forwarding header): the admin may bind the app (R1) — but the switch stays this computer's.
    const lan = { "x-forwarded-for": "10.0.0.5" };
    expect(parse(await h.local(s, "GET", "/ui/outside", undefined, lan))).toMatchObject({ webOnly: true, here: false, manage: true, codeNeeded: false, strict: false });
    expect(parse(await h.local(s, "GET", "/ui/outside"))).toMatchObject({ here: true, manage: true, codeNeeded: false, strict: false });
    expect((await h.local(s, "POST", "/ui/outside/enroll", {}, lan)).status).toBe(200);
    expect((await h.local(s, "POST", "/ui/outside/switch", { on: true }, lan)).status).toBe(403);           // not this computer
    expect(parse(await h.local(s, "POST", "/ui/outside/switch", { on: true }, lan)).error).toBe("outside_not_here");
    expect((await h.local(s, "POST", "/ui/outside/switch", { on: true })).status).toBe(409);                 // no app yet
    expect(parse(await h.local(s, "POST", "/ui/outside/switch", { on: true })).error).toBe("not_enrolled");
    const key = await h.enroll(s);
    const on = await h.local(s, "POST", "/ui/outside/switch", { on: true });
    expect(on.status).toBe(200);
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    const status = parse(await h.local(s, "GET", "/ui/outside"));
    expect(status).toMatchObject({ webOnly: true, here: true, manage: true, enrolled: true, outside: true, link: { state: "open", url: `https://${HOST}/signin`, quick: true } });
    expect(JSON.stringify(status)).not.toContain(Buffer.from(key).toString("hex"));
    expect(parse(await h.local(s, "GET", "/ui/outside", undefined, lan)).link.url).toBeUndefined();          // the address is this computer's only
    // Over the link: the status reads (no address). M-3278 (decision 7933bf90): an admin session there manages it as from the LAN.
    const r = await h.codeIn(key);
    expect(r.status).toBe(200);
    const remote = r as { cookie: string; sessionId: string };
    const there = parse(await h.outside("GET", "/ui/outside", { session: remote }));
    expect([there.here, there.manage, there.outside, there.link.url]).toEqual([false, true, true, undefined]);
    // M-3278: an admin over the link manages the app as from the LAN — changing an app that exists asks its current code (a
    // wrong one: 401); a set-up is finished only by the attempt that was started; the switch stays this computer's host
    // admin's (refused from the LAN too).
    const outcome: Record<string, [number, string]> = {};
    for (const path of ["/ui/outside/enroll", "/ui/outside/enroll/confirm", "/ui/outside/remove", "/ui/outside/switch"]) {
      const over = await h.outside("POST", path, { session: remote, body: { on: false, code: "123456" } });
      outcome[path] = [over.status, parse(over).error];
    }
    expect(outcome).toEqual({ "/ui/outside/enroll": [401, "wrong"], "/ui/outside/enroll/confirm": [403, "outside_not_here"],
      "/ui/outside/remove": [401, "wrong"], "/ui/outside/switch": [403, "outside_not_here"] });
    expect(h.fm.getPublicWebStatus().state).toBe("open");
    // That session's cookie carried straight to this computer's port (not through the link): a gateway session, no one here.
    expect((await h.local(remote, "POST", "/ui/outside/switch", { on: false })).status).not.toBe(200);
    expect((await h.local(remote, "POST", "/ui/outside/enroll", {})).status).not.toBe(200);
    expect((await h.local(remote, "POST", "/ui/outside/remove", {})).status).not.toBe(200);
    expect(parse(await h.local(s, "GET", "/ui/outside")).outside).toBe(true);
    // No session at all: nothing. The CLI's header token is no cookie session: not either.
    expect((await raw(h.port, "POST", "/ui/outside/enroll", { origin: h.origin, "content-type": "application/json" }, "{}")).status).toBe(401);
    expect((await raw(h.port, "POST", "/ui/outside/enroll", { origin: h.origin, "content-type": "application/json", "x-agend-token": h.token }, "{}")).status).toBeGreaterThanOrEqual(401);
    expect((await raw(h.port, "POST", "/ui/outside/remove", { origin: h.origin, "content-type": "application/json", "x-agend-token": h.token }, "{}")).status).toBeGreaterThanOrEqual(401);
    expect(parse(await h.local(s, "GET", "/ui/outside"))).toMatchObject({ enrolled: true });                // still set up
  }, 20_000);

  it("R1: who may bind the app — a guest, an owner-less session on a chat fleet, the web switch off, \"Only this computer\" off this computer: not; a web-only fleet's other signed-in admin, a chat fleet's own admin: yes", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    const cookieName = s.cookie.split("=")[0]!;
    const login = (sessionId: string) => ({ cookie: `${cookieName}=${sessionId}`, sessionId });
    const epoch = tokenEpoch(h.token);
    const make = (over: Record<string, unknown>) => login(h.any.webSessions.create({ tier: "admin", surface: "local", label: "x", tokenEpoch: epoch, ...over }).sessionId);
    // A guest: never (not on the guest routes).
    const guest = await h.local(login(h.any.webSessions.create({ tier: "guest", surface: "local", label: "g", tokenEpoch: epoch, owner: { adapterId: "dc", userId: "9" } }).sessionId), "POST", "/ui/outside/enroll", {});
    expect([guest.status >= 401, parse(guest).secret]).toEqual([true, undefined]);
    // A web-only fleet: the fleet's other signed-in admin (a sign-in code's session, no chat account) may — it is the fleet's admin here.
    const other = make({});
    expect([(await h.local(other, "GET", "/ui/outside")).status, parse(await h.local(other, "GET", "/ui/outside")).manage, (await h.local(other, "POST", "/ui/outside/enroll", {})).status]).toEqual([200, true, 200]);
    // …and it still has no switch: not the host session.
    expect(parse(await h.local(other, "GET", "/ui/outside")).here).toBe(false);
    expect((await h.local(other, "POST", "/ui/outside/switch", { on: true })).status).toBe(403);
    // A chat fleet: the same owner-less session is nobody (only the host's own session is the fleet's admin there); a chat
    // account that is an admin of its connection is.
    h.fm.fleetConfig = { ...h.fm.fleetConfig, channel: { type: "telegram", mode: "topic", bot_token_env: "T", group_id: "-100", access: { mode: "locked", allowed_users: ["1"] } } } as never;
    expect(h.any.isWebOnlyFleet()).toBe(false);
    expect([(await h.local(other, "POST", "/ui/outside/enroll", {})).status, parse(await h.local(other, "GET", "/ui/outside")).manage]).toEqual([403, false]);
    expect((await h.local(s, "POST", "/ui/outside/enroll", {})).status).toBe(200);                          // the host's own session
    const admin = make({ owner: { adapterId: "telegram", userId: "1" } }), notAdmin = make({ owner: { adapterId: "telegram", userId: "2" } });
    expect([(await h.local(admin, "POST", "/ui/outside/enroll", {})).status, (parse(await h.local(admin, "GET", "/ui/outside")) as any).manage]).toEqual([200, true]);
    expect([(await h.local(notAdmin, "POST", "/ui/outside/enroll", {})).status, (parse(await h.local(notAdmin, "GET", "/ui/outside")) as any).manage]).toEqual([403, false]);
    h.fm.fleetConfig = { ...(h.fm.fleetConfig as object), channel: undefined } as never;
    // "Only the AgEnD computer can authorize": off this computer nobody; on it, as before.
    h.fm.fleetConfig = { ...(h.fm.fleetConfig as object), web: { verified_authority: { enabled: true, loopback_only: true } } } as never;
    const lan = { "x-forwarded-for": "10.0.0.5" };
    expect([(await h.local(s, "POST", "/ui/outside/enroll", {}, lan)).status, (parse(await h.local(s, "GET", "/ui/outside", undefined, lan)) as any).manage]).toEqual([403, false]);
    expect([(await h.local(s, "POST", "/ui/outside/enroll", {})).status, (parse(await h.local(s, "GET", "/ui/outside")) as any).manage]).toEqual([200, true]);
    // The web authorization switch off: nobody, not even here.
    h.fm.fleetConfig = { ...(h.fm.fleetConfig as object), web: { verified_authority: { enabled: false } } } as never;
    expect([(await h.local(s, "POST", "/ui/outside/enroll", {})).status, (parse(await h.local(s, "GET", "/ui/outside")) as any).manage]).toEqual([403, false]);
  }, 20_000);

  // AGEND-122: the admin's OWN strict switch (kept inside their enrolled record).
  it("strict mode: the switch needs the app (409), turns on from anywhere without a code, off asks the CURRENT code off this computer; replacing or removing the app does too (400 / 401 / 200); this computer is never asked", async () => {
    const h = await startFleet();
    const say = vi.mocked(h.fm.notifyFleetError);
    const s = await h.hostSignIn();
    const lan = { "x-forwarded-for": "10.0.0.5" };
    // No app yet: no switch to turn on (strict lives inside an enrolled record), and nothing asks a code.
    expect(parse(await h.local(s, "GET", "/ui/outside", undefined, lan))).toMatchObject({ strict: false, manage: true, codeNeeded: false, enrolled: false });
    const none = await h.local(s, "POST", "/ui/outside/strict", { on: true }, lan);
    expect([none.status, parse(none).error]).toEqual([409, "not_enrolled"]);
    const key = await h.enroll(s);                                                                       // this computer: no code asked
    // The switch on from a LAN session: nothing asked (it only tightens), a Notice says who.
    const on = await h.local(s, "POST", "/ui/outside/strict", { on: true }, lan);
    expect([on.status, parse(on)]).toEqual([200, { ok: true }]);
    expect(say.mock.calls.at(-1)).toEqual([expect.stringContaining("turned on"), { throttle: false, tone: "info" }]);
    // An app is set up and the switch is on: the LAN session may manage it, with the code; this computer needs none.
    expect(parse(await h.local(s, "GET", "/ui/outside", undefined, lan))).toMatchObject({ strict: true, manage: true, codeNeeded: true, enrolled: true });
    expect(parse(await h.local(s, "GET", "/ui/outside"))).toMatchObject({ strict: true, manage: true, codeNeeded: false, enrolled: true });
    const missing = await h.local(s, "POST", "/ui/outside/enroll", {}, lan);
    expect([missing.status, parse(missing).error]).toEqual([400, "code_required"]);
    const wrong = await h.local(s, "POST", "/ui/outside/enroll", { code: "000000" }, lan);
    expect([wrong.status, parse(wrong).error]).toEqual([401, "wrong"]);
    const removeWrong = await h.local(s, "POST", "/ui/outside/remove", { code: "000000" }, lan);
    expect([removeWrong.status, parse(removeWrong).error]).toEqual([401, "wrong"]);
    expect(parse(await h.local(s, "GET", "/ui/outside", undefined, lan)).enrolled).toBe(true);           // nothing changed
    expect((await h.local(s, "POST", "/ui/outside/remove", {}, lan)).status).toBe(400);
    // Turning it off from the LAN asks the current code too; the same code twice in one step is not accepted again.
    const offMissing = await h.local(s, "POST", "/ui/outside/strict", { on: false }, lan);
    expect([offMissing.status, parse(offMissing).error]).toEqual([400, "code_required"]);
    const offWrong = await h.local(s, "POST", "/ui/outside/strict", { on: false, code: "000000" }, lan);
    expect([offWrong.status, parse(offWrong).error]).toEqual([401, "wrong"]);
    expect(parse(await h.local(s, "GET", "/ui/outside"))).toMatchObject({ strict: true });
    // The right current code: a new secret is given (the code is the proof it is the owner); the old app still holds until the new one is confirmed.
    const right = await h.local(s, "POST", "/ui/outside/enroll", { code: hotp(key, totpStep(h.authNow())) }, lan);
    expect([right.status, typeof parse(right).secret]).toEqual([200, "string"]);
    const again = await h.local(s, "POST", "/ui/outside/remove", { code: hotp(key, totpStep(h.authNow())) }, lan);
    expect([again.status, parse(again).error]).toEqual([401, "wrong"]);
    // The next step's code turns the switch off from the LAN; then this computer's own removal asks nothing.
    const off = await h.local(s, "POST", "/ui/outside/strict", { on: false, code: hotp(key, totpStep(h.authNow()) + 1) }, lan);
    expect([off.status, parse(off)]).toEqual([200, { ok: true }]);
    expect(say.mock.calls.at(-1)).toEqual([expect.stringContaining("turned off"), { throttle: false, tone: "info" }]);
    // The switch is off now, but an app that exists is still changed only by its owner: off this computer the code is asked whatever the switch says.
    expect(parse(await h.local(s, "GET", "/ui/outside", undefined, lan))).toMatchObject({ strict: false, codeNeeded: true, enrolled: true });
    const noCode = await h.local(s, "POST", "/ui/outside/remove", {}, lan);
    expect([noCode.status, parse(noCode).error]).toEqual([400, "code_required"]);
    expect((await h.local(s, "POST", "/ui/outside/remove", {})).status).toBe(200);                      // this computer: the owner asks nothing of themselves
    expect(parse(await h.local(s, "GET", "/ui/outside"))).toMatchObject({ enrolled: false, strict: false });
    await h.enroll(s);
    expect((await h.local(s, "POST", "/ui/outside/strict", { on: true })).status).toBe(200);
    expect((await h.local(s, "POST", "/ui/outside/remove", {})).status).toBe(200);                        // this computer: no code
    expect(parse(await h.local(s, "GET", "/ui/outside"))).toMatchObject({ enrolled: false, strict: false });   // removing the app removed its switch
  }, 30_000);

  it("per admin: each chat account has its own app and switch; the routes act only on the caller's own — B cannot set, replace, remove or turn off A's, and A's code is not B's", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    const cookieName = s.cookie.split("=")[0]!, epoch = tokenEpoch(h.token);
    const make = (userId: string) => { const id = h.any.webSessions.create({ tier: "admin", surface: "local", label: userId, tokenEpoch: epoch, owner: { adapterId: "telegram", userId } }).sessionId; return { cookie: `${cookieName}=${id}`, sessionId: id }; };
    h.fm.fleetConfig = { ...h.fm.fleetConfig, channel: { type: "telegram", mode: "topic", bot_token_env: "T", group_id: "-100", access: { mode: "locked", allowed_users: ["1", "2"] } } } as never;
    const lan = { "x-forwarded-for": "10.0.0.5" }, A = make("1"), B = make("2");
    const status = async (who: { cookie: string; sessionId: string }, extra: Record<string, string> = lan) => parse(await h.local(who, "GET", "/ui/outside", undefined, extra));
    const setUp = async (who: { cookie: string; sessionId: string }, extra: Record<string, string> = lan) => {
      const begun = await h.local(who, "POST", "/ui/outside/enroll", {}, extra);
      expect(begun.status).toBe(200);
      const secret = parse(begun).secret as string, key = base32Decode(secret)!;
      expect((await h.local(who, "POST", "/ui/outside/enroll/confirm", { code: hotp(key, totpStep(h.authNow()) - 1) }, extra)).status).toBe(200);
      return key;
    };
    // A sets up their own app from the LAN (nothing asked: no switch yet) and turns their own switch on.
    const keyA = await setUp(A);
    expect((await h.local(A, "POST", "/ui/outside/strict", { on: true }, lan)).status).toBe(200);
    expect(await status(A)).toMatchObject({ manage: true, enrolled: true, strict: true, codeNeeded: true });
    // B, no app: sees none of A's state, and every call is B's own — there is nothing of B's to switch or remove.
    expect(await status(B)).toMatchObject({ manage: true, enrolled: false, strict: false, codeNeeded: false });
    const bOff = await h.local(B, "POST", "/ui/outside/strict", { on: false }, lan), bOn = await h.local(B, "POST", "/ui/outside/strict", { on: true }, lan), bRemove = await h.local(B, "POST", "/ui/outside/remove", {}, lan);
    expect([[bOff.status, parse(bOff).error], [bOn.status, parse(bOn).error], bRemove.status]).toEqual([[409, "not_enrolled"], [409, "not_enrolled"], 403]);
    expect(await status(A)).toMatchObject({ enrolled: true, strict: true });                              // A's untouched
    // The host operator (a web-only fleet's other person on this computer) has no app either: A's and B's are not theirs.
    expect(parse(await h.local(s, "GET", "/ui/outside"))).toMatchObject({ manage: true, enrolled: false, strict: false });
    // B sets up their own and turns it on; A's record does not move, and A's code is wrong for B's switch.
    await setUp(B);
    expect((await h.local(B, "POST", "/ui/outside/strict", { on: true }, lan)).status).toBe(200);
    const bWrong = await h.local(B, "POST", "/ui/outside/strict", { on: false, code: hotp(keyA, totpStep(h.authNow())) }, lan);
    expect([bWrong.status, parse(bWrong).error]).toEqual([401, "wrong"]);
    const bRemoveWrong = await h.local(B, "POST", "/ui/outside/remove", { code: hotp(keyA, totpStep(h.authNow())) }, lan);
    expect([bRemoveWrong.status, parse(bRemoveWrong).error]).toEqual([401, "wrong"]);
    expect([await status(A), await status(B)]).toEqual([expect.objectContaining({ enrolled: true, strict: true }), expect.objectContaining({ enrolled: true, strict: true })]);
    // Each one's own current code works for their own, and only theirs: A turns A's off; B's stays on.
    const aOff = await h.local(A, "POST", "/ui/outside/strict", { on: false, code: hotp(keyA, totpStep(h.authNow())) }, lan);
    expect(aOff.status).toBe(200);
    expect([(await status(A)).strict, (await status(B)).strict]).toEqual([false, true]);
    // On this computer (the chat account's own browser on the host), no code: B turns B's off.
    expect((await h.local(B, "POST", "/ui/outside/strict", { on: false })).status).toBe(200);
    expect(await status(B, {})).toMatchObject({ enrolled: true, strict: false });
  }, 30_000);

  it("signed in from outside: once per code, this computer's admin — decides an agent's request, applies its own change; a Notice says who", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    const key = await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    // The host's own code never works over the link (its audience is this computer).
    const hostCode = parse(await raw(h.port, "POST", "/auth/issue-code", { "x-agend-token": h.token, origin: h.origin })).code as string;
    expect((await h.outside("POST", "/auth/login", { body: { code: hostCode } })).status).not.toBe(200);
    const first = await h.codeIn(key) as { status: number; cookie: string; sessionId: string };
    expect(first.status).toBe(200);
    expect((await h.codeIn(key)).status).toBe(401);                                       // the same step again
    const record = h.any.webSessions.authenticate(first.sessionId, tokenEpoch(h.token), { touch: false, surface: "gateway", exposureId: h.any.publicWebLink.exposureId }) as SessionRecord;
    expect([record.remote, record.tier, record.surface, record.owner, record.host]).toEqual(["totp", "admin", "gateway", undefined, undefined]);
    // An agent's Windows request: listed and decided from outside.
    const store = h.any.settingsGate().store;
    const apply = vi.fn(async (_c: () => boolean, execution: any) => execution.commit(() => ({ name: "win-builder" })));
    const view = store.propose({ session: "agent:planner", key: "agent-windows:k", fingerprint: "f", bytes: 1, source: "agent_request", section: "channel", requestedBy: "planner",
      summary: ["Create agent win-builder"], authority: { connections: [], primaryGeneral: true, unknown: false }, affectedConnections: [],
      current: () => true, unchanged: async () => true, snapshot: () => null, apply }).view;
    const listed = parse(await h.outside("GET", "/ui/agent-proposals", { session: first }));
    expect([listed.owner, listed.proposals.map((p: any) => p.id)]).toEqual([true, [view.id]]);
    const decided = await h.outside("POST", `/ui/agent-proposals/${view.id}`, { session: first, body: { decision: "confirm" } });
    expect([decided.status, parse(decided).view.state, apply.mock.calls.length]).toEqual([200, "applied", 1]);
    // Its own settings change, saved over the link, is confirmed by it at once (SettingsHttpConfirmation asks selfConfirm
    // when a change is saved; the routes that save are on the link's manifest — the Apply-now route stays off it, #1423).
    const own = store.propose({ session: record.idHash, key: "web-change", fingerprint: "g", bytes: 1, source: "web", section: "channel", requestedBy: "web",
      summary: ["Change something"], authority: { connections: [], primaryGeneral: true, unknown: false }, affectedConnections: [],
      current: () => true, unchanged: async () => true, snapshot: () => null, apply: vi.fn(async (_c: () => boolean, execution: any) => execution.commit(() => ({}))) }).view;
    const overLink = (s: { cookie: string; sessionId: string }) => {
      const req = { method: "POST", url: "/api/settings/apply", headers: { host: HOST, origin: `https://${HOST}`, "sec-fetch-site": "same-origin", cookie: s.cookie, [WEB_CSRF_HEADER]: csrfTokenFor(s.sessionId) }, socket: { remoteAddress: "127.0.0.1" } };
      bindGatewayRequest(req, { surface: "gateway", named: false, exposureId: h.any.publicWebLink.exposureId, expectedOrigin: `https://${HOST}`, isCurrent: () => true });
      return req;
    };
    const self = h.any.settingsSelfConfirmation(store, overLink(first), own.id);
    expect(self?.label).toBe("This fleet's admin");
    expect((await store.decide(own.id, "confirm", { ...self, via: "web" })).state).toBe("applied");
    // The switch off: the same session confirms nothing any more (it has ended).
    const another = store.propose({ session: record.idHash, key: "web-change-2", fingerprint: "h", bytes: 1, source: "web", section: "channel", requestedBy: "web",
      summary: ["Change more"], authority: { connections: [], primaryGeneral: true, unknown: false }, affectedConnections: [],
      current: () => true, unchanged: async () => true, snapshot: () => null, apply: vi.fn() }).view;
    expect(h.any.settingsSelfConfirmation(store, overLink(first), another.id)?.label).toBe("This fleet's admin");
    const s2 = await h.hostSignIn();
    await h.local(s2, "POST", "/ui/outside/switch", { on: false });
    expect(h.any.settingsSelfConfirmation(store, overLink(first), another.id)).toBeNull();
    expect(h.notices()).toEqual([`Signed in from outside: ${record.label}.`]);
    expect(record.label).toBe("browser on iOS");
  }, 20_000);

  it("the shared wrong-code ceiling → a 15-minute wait (429) and a Notice; a wrong code 2 steps out logs the clock offset", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    const key = await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    expect((await h.codeIn(key, 2)).status).toBe(401);
    expect(h.warns).toContain("A wrong authenticator code matched a nearby time step: this computer's clock may be off");
    // The wrong codes of a sign-in are limited per browser (#3486: five) and for the whole sign-in (SIGNIN_FLEET_WRONG_LIMIT, 20 since AGEND-155: the code
    // is typed alone now, so there is no name's or admin's count). These requests carry no cookies — each is a new browser — so it is the shared ceiling that stops them.
    for (let n = 2; n < SIGNIN_FLEET_WRONG_LIMIT; n++) expect((await h.outside("POST", "/auth/totp", { body: { code: "000000" } })).status).toBe(401);
    const fifth = await h.outside("POST", "/auth/totp", { body: { code: "000000" } });
    expect([fifth.status, fifth.headers["retry-after"], parse(fifth).retryAfterMs]).toEqual([429, String(TOTP_PAUSE_MS / 1000), TOTP_PAUSE_MS]);
    expect((await h.codeIn(key)).status).toBe(429);                                       // even the right code waits
    // #3486: a sign-in's wrong codes have their own limits (per admin and fleet-wide), apart from the confirmations' limiter: an open
    // route cannot pause the confirmations of an admin who is signed in. The wait is said in a Notice; the confirmation status stays 0.
    expect(((h.fm.notifyFleetError as any).mock.calls as unknown[][]).some(c => /Signing in with authenticator codes is paused for 15 minutes/.test(String(c[0])))).toBe(true);
    expect(parse(await h.local(s, "GET", "/ui/outside")).pausedForMs).toBe(0);
  }, 20_000);

  it("Off closes the link and ends every session from outside; setting up a new app ends them too; removing turns it off", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    let key = await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    const a = await h.codeIn(key) as { cookie: string; sessionId: string };
    expect((await h.local(s, "POST", "/ui/outside/switch", { on: false })).status).toBe(200);
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("closed"));
    expect(h.any.webSessions.list(undefined, (r: SessionRecord) => r.remote === "totp")).toEqual([]);
    // On again, signed in again; a new app ends that session.
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    await new Promise(r => setTimeout(r, 10));
    const b = await h.codeIn(key, 1) as { cookie: string; sessionId: string; status: number };
    expect(b.status).toBe(200);
    key = await h.enroll(s);
    expect(h.any.webSessions.list(undefined, (r: SessionRecord) => r.remote === "totp")).toEqual([]);
    expect((await h.outside("GET", "/ui/agent-proposals", { session: b })).status).toBe(401);
    expect(a).toBeTruthy();
    // Remove: the switch off, the link closed.
    expect((await h.local(s, "POST", "/ui/outside/remove", {})).status).toBe(200);
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("closed"));
    expect(parse(await h.local(s, "GET", "/ui/outside"))).toMatchObject({ enrolled: false, outside: false, link: null });
  }, 20_000);

  it("a dropped tunnel is reopened (after 30 s, then 2 min, no more); the link running out turns the switch off with a Notice", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    h.tunnel.fail = true;
    h.tunnel.exits.at(-1)!();                                                              // the tunnel drops
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("closed"));
    expect(h.tunnel.starts).toBe(1);
    await vi.advanceTimersByTimeAsync(OUTSIDE_LINK_RETRY_MS[0]!);
    await vi.waitFor(() => expect(h.tunnel.starts).toBe(2));
    await vi.advanceTimersByTimeAsync(OUTSIDE_LINK_RETRY_MS[1]!);
    await vi.waitFor(() => expect(h.tunnel.starts).toBe(3));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.tunnel.starts).toBe(3);                                                       // twice, no more
    expect(h.notices()).toContain("The outside link has ended (it could not be reopened). Turn it on again on the AgEnD computer, in Settings → Access & security.");
    expect(parse(await h.local(s, "GET", "/ui/outside")).outside).toBe(true);           // still on: the next start tries again
    // It opens again; then its lifetime runs out: off, and said so.
    vi.useRealTimers();
    h.tunnel.fail = false;
    await h.local(s, "POST", "/ui/outside/switch", { on: false });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("closed"));
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    await h.any.publicWebLink.close("expired");
    expect(parse(await h.local(s, "GET", "/ui/outside")).outside).toBe(false);
    expect(h.notices()).toContain("The outside link has ended (its time ran out). Turn it on again on the AgEnD computer, in Settings → Access & security.");
  }, 30_000);

  it("the switch survives a restart: the link opens again when the fleet starts; a chat fleet never opens it", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    await h.stop();
    const again = await startFleet(h.dir);
    expect(again.any.outsideOn()).toBe(true);
    again.any.openOutsideLink([0]);                                                        // what start() does for it
    await vi.waitFor(() => expect(again.fm.getPublicWebStatus().state).toBe("open"));
    expect(again.any.publicWebLink.openSignin().owner).toMatchObject({ adapterId: "host", userId: "operator" });
    await again.any.publicWebLink.close("outside off");
    // A chat-connected fleet: the same file, but the switch reads off and nothing opens.
    again.fm.fleetConfig = { ...again.fm.fleetConfig, channel: { type: "telegram", mode: "topic", bot_token_env: "T", group_id: "-100", access: { mode: "locked", allowed_users: ["1"] } } } as never;
    expect(again.any.outsideOn()).toBe(false);
    again.any.openOutsideLink([0]);
    await new Promise(r => setTimeout(r, 50));
    expect(again.fm.getPublicWebStatus().state).toBe("closed");
  }, 20_000);

  it("#3015 review 2: stored go-ahead receipts from outside: none after Off (and On again), after a new app, after removal; a newly authorized one holds", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    let key = await h.enroll(s);
    const open = async () => { await h.local(s, "POST", "/ui/outside/switch", { on: true }); await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open")); };
    const receipt = async (offset = 0) => {
      const r = await h.codeIn(key, offset) as { status: number; sessionId: string };
      expect(r.status).toBe(200);
      const record = h.any.webSessions.authenticate(r.sessionId, tokenEpoch(h.token), { touch: false, surface: "gateway", exposureId: h.any.publicWebLink.exposureId });
      const now = h.any.webAuthority({ session: record, gateway: true, peer: "quick_link" });
      expect(now.authority.kind).toBe("web-verified");
      return now.authority as HumanAuthority;                                           // what a delivery receipt stores
    };
    const reads = (a: HumanAuthority) => h.fm.receiptAuthorityNow(a).kind;
    await open();
    const first = await receipt();
    expect(reads(first)).toBe("web-verified");
    await new Promise(r => setTimeout(r, 5));
    await h.local(s, "POST", "/ui/outside/switch", { on: false });
    expect(reads(first)).toBe("none");
    await open();
    expect(reads(first)).toBe("none");                                                   // On again: never back
    await new Promise(r => setTimeout(r, 5));
    const second = await receipt(1);                                                      // a newly authorized one: holds
    expect(reads(second)).toBe("web-verified");
    await new Promise(r => setTimeout(r, 5));
    key = await h.enroll(s);                                                              // a new app
    await open();
    expect(reads(second)).toBe("none");
    await new Promise(r => setTimeout(r, 5));
    const third = await receipt();
    expect(reads(third)).toBe("web-verified");
    await new Promise(r => setTimeout(r, 5));
    await h.local(s, "POST", "/ui/outside/remove", {});
    expect(reads(third)).toBe("none");
  }, 30_000);

  it("#3015 review 1: an Off that cannot be saved answers 503 and still closes the link and ends the sessions; asked again once saving works: 200", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    const key = await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    expect((await h.codeIn(key)).status).toBe(200);
    const store = h.any.webRemoteAccess();
    vi.spyOn(store, "flush" as never).mockImplementationOnce(function (this: any) { this.dirty = true; return false; } as never);
    const off = await h.local(s, "POST", "/ui/outside/switch", { on: false });
    expect([off.status, parse(off).error]).toEqual([503, "unsaved"]);
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("closed"));
    expect(h.any.webSessions.list(undefined, (r: SessionRecord) => r.remote === "totp")).toEqual([]);
    expect((await h.local(s, "POST", "/ui/outside/switch", { on: false })).status).toBe(200);   // dirty: written now
    expect(store.unsaved).toBe(false);
  }, 20_000);

  it("#3015 review 3: the link's lifetime running out while it is still opening turns the switch off; that opening retries nothing", async () => {
    let release!: () => void;
    let mono = 0;
    const held = new Promise<void>(r => { release = r; });
    const h = await startFleet(undefined, { ensure: async () => { await held; return { path: "/stub/cloudflared", source: "agend" }; }, now: () => mono,
      web: { public_link: { ttl_minutes: 1 } } });
    const s = await h.hostSignIn();
    await h.enroll(s);
    expect((await h.local(s, "POST", "/ui/outside/switch", { on: true })).status).toBe(200);
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("starting"));
    mono += 61_000;
    expect(h.fm.getPublicWebStatus().state).not.toBe("open");                            // the real deadline check closes it
    await vi.waitFor(() => expect(h.any.outsideOn()).toBe(false));
    release();
    await vi.waitFor(() => expect(h.any.outsideOpening).toBe(false));
    expect([h.any.outsideAttempt, h.tunnel.starts, h.fm.getPublicWebStatus().state]).toEqual([null, 0, "closed"]);
    expect(h.notices()).toContain("The outside link has ended (its time ran out). Turn it on again on the AgEnD computer, in Settings → Access & security.");
  }, 20_000);

  it("#3015 review 4: the quick and named link options going off keep a session from outside authorized; an account's session over the link loses it", async () => {
    const h = await startFleet(undefined, { web: { verified_authority: { enabled: true, named_link: true, quick_link: true } } });
    const s = await h.hostSignIn();
    const key = await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    const remote = await h.codeIn(key) as { status: number; cookie: string; sessionId: string };
    expect(remote.status).toBe(200);
    h.fm.webAuthorityState();                                                             // the options seen on
    // An account's session over the same link, authorized as one would be (control: it is pruned).
    const exposureId = h.any.publicWebLink.exposureId;
    const { record: account } = h.any.webSessions.create({ tier: "admin", surface: "gateway", label: "acct", tokenEpoch: tokenEpoch(h.token), exposureId, owner: { adapterId: "dc", userId: "1" } });
    const auth = h.any.sessionAuthorizationStore();
    const state = h.fm.webAuthorityState();
    auth.authorize(account.handle, { adapterId: "dc", userId: "1" }, Date.now(), state.epoch, Date.now() + 3_600_000, "quick_link");
    const remoteHandle = h.any.webSessions.list(undefined, (r: SessionRecord) => r.remote === "totp")[0].handle;
    expect([!!auth.get(remoteHandle), !!auth.get(account.handle)]).toEqual([true, true]);
    h.fm.fleetConfig = { ...h.fm.fleetConfig, web: { ...h.fm.fleetConfig!.web, verified_authority: { enabled: true, named_link: false, quick_link: false } } } as never;
    h.fm.webAuthorityState();                                                             // the options seen off
    expect([!!auth.get(remoteHandle), !!auth.get(account.handle)]).toEqual([true, false]);
    expect(parse(await h.outside("GET", "/ui/agent-proposals", { session: remote })).owner).toBe(true);
  }, 20_000);

  it("#3015 review r3: a sign-in from outside whose session cannot be admitted (saved) answers 503 and leaves no session", async () => {
    const h = await startFleet();
    const s = await h.hostSignIn();
    const key = await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    vi.spyOn(h.any.webRemoteAccess(), "admit").mockReturnValueOnce(false);
    const r = await h.codeIn(key);
    expect([r.status, parse(r.res).error]).toEqual([503, "unavailable"]);
    expect(h.any.webSessions.list(undefined, (x: SessionRecord) => x.remote === "totp")).toEqual([]);
    expect(h.notices().some(n => n.startsWith("Signed in from outside"))).toBe(false);
  }, 20_000);

  it("alpha CI 4abe58cd: Off then On at once — the link opens again as soon as the old one has closed, not after the 30 s retry", async () => {
    const h = await startFleet(undefined, { stopMs: 300 });                               // the old tunnel takes 300 ms to stop
    const s = await h.hostSignIn();
    await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    expect(h.tunnel.starts).toBe(1);
    expect((await h.local(s, "POST", "/ui/outside/switch", { on: false })).status).toBe(200);
    expect((await h.local(s, "POST", "/ui/outside/switch", { on: true })).status).toBe(200);   // while the old link is still closing
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"), { timeout: 3000 });
    expect(h.tunnel.starts).toBe(2);
    expect(h.any.outsideAttempt).toBeNull();                                             // no 30 s retry left behind
  }, 20_000);

  it("#3062 review: an Off pressed while the reopen waits for the old link to close wins — nothing opens with the switch off", async () => {
    const h = await startFleet(undefined, { stopMs: 300 });                               // the old tunnel takes 300 ms to stop
    const s = await h.hostSignIn();
    await h.enroll(s);
    await h.local(s, "POST", "/ui/outside/switch", { on: true });
    await vi.waitFor(() => expect(h.fm.getPublicWebStatus().state).toBe("open"));
    for (const on of [false, true, false]) expect((await h.local(s, "POST", "/ui/outside/switch", { on })).status).toBe(200);   // all within the 300 ms close
    await new Promise(r => setTimeout(r, 900));                                           // past the old link's close, and the reopen's wait
    expect([h.fm.getPublicWebStatus().state, h.tunnel.starts, h.any.outsideAttempt, h.any.outsideOn()]).toEqual(["closed", 1, null, false]);
  }, 20_000);
});

