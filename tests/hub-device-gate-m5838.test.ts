/** M-5838 (#6110): the device gate over real requests: first visit to signed in, the same answer for every account, and nothing served without a pass. */
import { randomBytes } from "node:crypto";
import { createServer, request, type Server } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { hubDevices } from "../src/hub/device-gate/devices.js";
import type { DirectoryLookupResult } from "../src/hub/directory/types.js";
import { HUB_UI_MODULES } from "../src/hub/http/compose.js";
import { fakeSmtp } from "./support/hub-email-smtp.js";
import { personKeyString } from "../src/hub/identity.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const OUT = "https://hub.example.org", HOST = "hub.example.org";
let closing: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of closing.reverse()) await close(); closing = []; });

async function world({ email = true, gates = [OUT] }: { email?: boolean; gates?: string[] } = {}) {
  const clock = { now: Date.now() }, r = await s3bRig({ now: () => clock.now }); closing.push(() => r.close());
  const smtp = await fakeSmtp(); closing.push(() => smtp.close());
  const outside: string[] = [];
  r.httpDeps.emailKey = randomBytes(32); r.httpDeps.internalAddressFromOutside = at => { outside.push(at); };
  (r.httpDeps as { config: unknown }).config = Object.freeze({ ...r.httpDeps.config, webAliases: [OUT], deviceGates: gates });
  const anna = r.addPerson("anna"), ben = r.addPerson("ben"); r.addPerson("plain"); r.addPerson("off"); r.setEligible("off", false);
  const lookup = vi.fn(async (login: string): Promise<DirectoryLookupResult> => {
    const p = r.people.get(login.toLowerCase().split("@")[0]!);
    if (!p) return { ok: false, reason: "not-found" };
    if (!p.eligible) return { ok: false, reason: "not-eligible" };
    return { ok: true, person: { key: p.key, login: p.login, dn: "x", groups: [], ...(p.login === "plain" ? {} : { email: `${p.login}@example.test` }) } };
  });
  r.directory.lookupForSignInName = lookup;
  await r.restartHttp();
  if (email) {
    const admin = await r.signIn("admin");
    const saved = await r.call(admin, "PUT", "/hub/v1/admin/email", { enabled: true, host: "127.0.0.1", port: smtp.port, security: "none", sender: "hub@example.test", user: "" });
    expect(saved.status, saved.text).toBe(200);
  }
  const server: Server = createServer((req, res) => {
    if (r.http.deviceGate.handle(req, res, new URL(req.url ?? "/", "https://x.invalid"))) return;
    if (!r.http.handle(req, res)) { res.writeHead(404); res.end("behind"); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); closing.push(() => new Promise(done => server.close(done)));
  const port = (server.address() as { port: number }).port;
  type Answer = { status: number; headers: Record<string, string | string[] | undefined>; text: string };
  const ask = (method: string, path: string, headers: Record<string, string> = {}, body?: string) => new Promise<Answer>((done, fail) => {
    const q = request({ host: "127.0.0.1", port, method, path, headers: { Host: HOST, ...headers }, agent: false }, res => { let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }).on("end", () => done({ status: res.statusCode!, headers: res.headers, text })); });
    q.on("error", fail); q.end(body);
  });
  /** A browser: it keeps cookies and sends what browsers send. */
  const browser = () => {
    const jar = new Map<string, string>();
    const keep = (a: Answer) => { for (const c of [a.headers["set-cookie"] ?? []].flat()) { const [, name, value] = /^([^=]+)=([^;]*)/.exec(c)!; if (/Max-Age=0/.test(c)) jar.delete(name!); else jar.set(name!, value!); } return a; };
    const cookie = () => ({ Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") });
    return { jar,
      visit: async (path = "/ui/hub", headers = {}) => keep(await ask("GET", path, { Accept: "text/html,*/*", ...cookie(), ...headers })),
      post: async (path: string, form: Record<string, string>, headers = {}) => keep(await ask("POST", path, { "Content-Type": "application/x-www-form-urlencoded", Origin: OUT, "Sec-Fetch-Site": "same-origin", ...cookie(), ...headers }, new URLSearchParams(form).toString())),
      signIn: async (login: string) => keep(await ask("POST", "/hub/v1/session", { "Content-Type": "application/json", Origin: OUT, ...cookie() }, JSON.stringify({ login, password: `pw-${login}` }))),
      api: async (method: string, path: string, headers = {}, body?: string) => keep(await ask(method, path, { ...cookie(), ...headers }, body)) };
  };
  const settled = () => vi.waitFor(() => expect(r.http.deviceGate["running"] + r.http.deviceGate["waiting"].length).toBe(0));
  const codeMails = () => smtp.received.filter(m => /\b\d{6}\b/.test(m.text));
  const code = async (n = 1) => { await vi.waitFor(() => expect(codeMails().length).toBe(n), { timeout: 4000 }); return /\b(\d{6})\b/.exec(codeMails()[n - 1]!.text)![1]!; };
  const register = async (login = "anna", n = 1) => { const b = browser(); await b.post("/hub/device", { login, to: "/ui/hub" }); expect((await b.post("/hub/device/code", { code: await code(n), to: "/ui/hub" })).status).toBe(303); return b; };
  return { port, r, clock, smtp, outside, anna, ben, lookup, ask, browser, settled, code, register };
}
const pass = (b: { jar: Map<string, string> }) => [...b.jar].find(([k]) => k.startsWith("__Host-agend_hub_device_"));

it("takes a new browser from the account name through the emailed code to the ordinary sign-in, then leaves it alone", async () => {
  const w = await world(), b = w.browser(), first = await b.visit("/ui/hub?room=7");
  expect(first.status).toBe(401); expect(first.text).toContain('name="login"'); expect(first.text).toContain('value="/ui/hub?room=7"');
  expect(first.text).not.toMatch(/Team Hub|password|<script/i); expect(first.headers["content-security-policy"]).toContain("frame-ancestors 'none'"); expect(first.headers["cache-control"]).toBe("no-store");
  const asked = await b.post("/hub/device", { login: "Anna@example.com", to: "/ui/hub?room=7" });
  expect([asked.status, asked.headers.location]).toEqual([303, "/ui/hub?room=7"]);
  expect(String(asked.headers["set-cookie"])).toMatch(/^__Host-agend_hub_code_[^;]+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=600$/);
  expect((await b.visit("/ui/hub?room=7")).text).toContain('name="code"');
  const code = await w.code(), mail = w.smtp.received[0]!;
  expect(mail.to).toContain("anna@example.test"); expect(mail.subject).not.toContain(code); expect(mail.text).toContain(HOST); expect(mail.text).not.toContain("https://");
  const done = await b.post("/hub/device/code", { code, to: "/ui/hub?room=7" });
  expect([done.status, done.headers.location]).toEqual([303, "/ui/hub?room=7"]);
  expect([done.headers["set-cookie"]].flat().join("\n")).toMatch(/__Host-agend_hub_device_[^;]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=7776000/);
  expect((await b.visit()).text).toContain("/ui/js/");
  expect(JSON.parse((await b.api("GET", "/hub/v1/session")).text)).toMatchObject({ signedIn: false, device: { login: "anna" } });
  expect(JSON.parse((await b.api("GET", "/hub/v1/bootstrap")).text)).toEqual({ session: { signedIn: false, hub: { name: "Team Hub" }, device: { login: "anna" } } });   // M-5855
  expect(JSON.parse((await b.signIn("ben")).text)).toEqual({ code: "device-account" });
  expect((await b.signIn("anna")).status).toBe(200); expect(JSON.parse((await b.api("GET", "/hub/v1/session")).text)).toMatchObject({ signedIn: true, login: "anna" });
  expect(w.r.audits.filter(a => a.action === "device.registered")).toHaveLength(1);
  // M-5856: 1 verification code email + 1 new-browser notice email to the account owner (no extra email on sign-in).
  await vi.waitFor(() => expect(w.smtp.received).toHaveLength(2), { timeout: 4000 });
  expect(w.smtp.received[1]!.subject).toContain("A new browser was registered for your account");
});
it("serves nothing else at a gated address without a pass", async () => {
  const w = await world(), b = w.browser();
  for (const path of ["/", "/web", "/ui", "/ui/hub/admin", "/hub/email/unsubscribe", "/join/anything", "/no-such-page", "//evil.example/x"]) { const a = await b.visit(path); expect([a.status, a.text.includes('name="login"')], path).toEqual([401, true]); }
  const others: [string, string][] = [["GET", "/hub/v1/session"], ["POST", "/hub/v1/session"], ["DELETE", "/hub/v1/session"], ["GET", "/hub/v1/bootstrap"], ["GET", "/hub/v1/rooms"], ["GET", "/hub/v1/events"], ["GET", "/hub/v1/admin/email"], ["GET", "/mcp"], ["POST", "/mcp"], ["GET", "/.well-known/oauth-protected-resource/mcp"],
    ["POST", "/hub/email/unsubscribe"], ["GET", `/ui/js/${HUB_UI_MODULES[0]}`], ["GET", "/assets/app.css"], ["GET", "/manifest.webmanifest"], ["GET", "/favicon.ico"], ["OPTIONS", "/hub/v1/session"], ["PUT", "/hub/device"]];
  for (const [method, path] of others) { const a = await b.api(method, path, { Accept: "text/html" === path ? path : "*/*", Origin: OUT }); expect([a.status, a.text], `${method} ${path}`).toEqual([401, '{"code":"device-required"}']); }
});
it("answers every kind of account the same, before the directory is asked, and mails only one of them", async () => {
  const w = await world(), seen: unknown[] = [];
  let release!: () => void; const held = new Promise<void>(done => { release = done; }), real = w.lookup.getMockImplementation()!;
  w.lookup.mockImplementation(async login => { await held; return real(login); });
  const strip = (a: { status: number; headers: Record<string, unknown>; text: string }) => ({ status: a.status, text: a.text, headers: { ...a.headers, date: "", "set-cookie": String(a.headers["set-cookie"] ?? "").replace(/=[A-Za-z0-9_-]{43}/, "=T") } });
  const browsers = [];
  for (const login of ["anna", "nobody", "off", "plain"]) {
    const b = w.browser(); browsers.push(b);
    seen.push([strip(await b.post("/hub/device", { login, to: "/" })), strip(await b.visit("/"))]);
  }
  release(); await w.settled(); await w.code();
  for (const [i, b] of browsers.entries()) for (let n = 0; n < 6; n++) (seen[i] as unknown[]).push(strip(await b.post("/hub/device/code", { code: "nope", to: "/" })));
  for (const other of seen.slice(1)) expect(other).toEqual(seen[0]);
  expect(w.lookup).toHaveBeenCalledTimes(4); expect(w.smtp.received.map(m => m.to)).toEqual([expect.stringContaining("anna@")]);
  expect(w.r.http.deviceGate.failures).toEqual({ unknownNames: 2, limitsFullAt: null, recent: [expect.objectContaining({ login: "plain", reason: "no-address", origin: OUT })] });
});
it("ends a code after five wrong tries, and asks for a new one", async () => {
  const w = await world(), b = w.browser(); await b.post("/hub/device", { login: "anna", to: "/" });
  const code = await w.code(), wrong = code === "111111" ? "222222" : "111111";
  for (let i = 0; i < 4; i++) expect((await b.post("/hub/device/code", { code: wrong, to: "/" })).text).toContain("isn&#39;t right");
  expect((await b.post("/hub/device/code", { code: wrong, to: "/" })).text).toContain("no longer works");
  expect((await b.post("/hub/device/code", { code, to: "/" })).text).toContain('name="login"'); expect(pass(b)).toBeUndefined();
});
it("takes a code only from the browser that asked, and forms only from this address", async () => {
  const w = await world(), b = w.browser(); await b.post("/hub/device", { login: "anna", to: "/" });
  const code = await w.code(), other = w.browser(); await other.post("/hub/device", { login: "anna", to: "/" });
  for (const x of [w.browser(), other]) { await x.post("/hub/device/code", { code, to: "/" }); expect(pass(x)).toBeUndefined(); }
  const before = w.lookup.mock.calls.length;
  for (const bad of [{ Origin: "https://evil.example" }, { Origin: "null" }, { Origin: "https://hub.example.test" }, { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }]) for (const path of ["/hub/device", "/hub/device/code", "/hub/device/again", "/hub/device/forget"]) {
    const a = await b.post(path, { login: "ben", code, to: "/" }, bad); expect([a.status, a.headers["set-cookie"]], `${path} ${JSON.stringify(bad)}`).toEqual([403, undefined]);
  }
  expect((await b.post("/hub/device", { login: "ben" }, { "Content-Type": "application/json" })).status).toBe(400);
  await w.settled(); expect(w.lookup.mock.calls.length).toBe(before);
  expect((await b.post("/hub/device/code", { code, to: "//evil.example" })).headers.location).toBe("/"); expect(pass(b)).toBeDefined();
});
it("refuses a sixth code for the same name from the same place, whether or not the account exists", async () => {
  const w = await world(), answers = async (login: string) => { const out = []; for (let i = 0; i < 6; i++) { const a = await w.browser().post("/hub/device", { login, to: "/" }); out.push([a.status, a.text]); } return out; };
  const known = await answers("anna"); expect(known.map(a => a[0])).toEqual([303, 303, 303, 303, 303, 429]); expect(known[5]![1]).toContain("Try again later");
  expect(await answers("nobody")).toEqual(known);
});
it("shows the gate again once the pass is removed or unused for 90 days, and ends the sign-in", async () => {
  const w = await world(), b = await w.register(); expect((await b.signIn("anna")).status).toBe(200);
  const [device] = hubDevices.ofPerson(w.r.db, w.anna, w.clock.now); hubDevices.end(w.r.db, device!.id, "administrator", w.clock.now);
  expect((await b.visit()).status).toBe(401); expect((await b.api("GET", "/hub/v1/session")).status).toBe(401);
  const c = await w.register("ben", 2); w.clock.now += 90 * 86_400_000; expect((await c.visit()).status).toBe(401);
});
it("forgets this browser on request, so another account can register it", async () => {
  const w = await world(), b = await w.register(); await b.signIn("anna");
  expect((await b.post("/hub/device/forget", {})).status).toBe(303); expect(pass(b)).toBeUndefined();
  expect((await b.visit()).text).toContain('name="login"'); expect(hubDevices.ofPerson(w.r.db, w.anna, w.clock.now)).toEqual([]);
  await b.post("/hub/device", { login: "ben", to: "/" }); await b.post("/hub/device/code", { code: await w.code(2), to: "/" });
  expect((await b.signIn("ben")).status).toBe(200);
});
it("says plainly when Hub email isn't set up, and lets nobody in", async () => {
  const w = await world({ email: false }), b = w.browser(), page = await b.visit();
  expect(page.status).toBe(401); expect(page.text).toContain("email isn&#39;t set up"); expect(page.text).not.toContain("<form");
  expect((await b.post("/hub/device", { login: "anna", to: "/" })).text).toBe(page.text); expect(w.lookup).not.toHaveBeenCalled();
});
it("tells the administrator, not the visitor, when the directory or the mail server fails", async () => {
  const w = await world(); w.smtp.reject();
  w.lookup.mockResolvedValueOnce({ ok: false, reason: "unavailable" });
  expect((await w.browser().post("/hub/device", { login: "secret-typed", to: "/" })).status).toBe(303); await w.settled();
  expect(w.r.http.deviceGate.failures.recent).toEqual([expect.objectContaining({ login: "", reason: "directory" })]);
  expect((await w.browser().post("/hub/device", { login: "anna", to: "/" })).status).toBe(303); await w.settled();
  expect(w.r.http.deviceGate.failures.recent[0]).toMatchObject({ login: "anna", reason: "email" });
});
it("leaves the Hub's own address alone, refuses unlisted ones without naming any, and reports an outside visitor once", async () => {
  const w = await world(), own = new URL(w.r.httpDeps.config.webOrigin).host, b = w.browser();
  for (let i = 0; i < 2; i++) expect((await b.visit("/ui/hub", { Host: own, "X-Forwarded-For": "203.0.113.7" })).text).toContain("/ui/js/");
  expect(w.outside).toEqual([w.r.httpDeps.config.webOrigin]);
  for (const headers of [{ Host: "tunnel.example.net" }, { Host: own, "CF-Ray": "x" }]) { const a = await b.visit("/ui/hub", headers); expect(a.status).toBe(403); expect(a.text).not.toContain(own); expect(a.text).not.toContain(HOST); }
  expect((await b.api("GET", "/hub/v1/session", { Host: "tunnel.example.net" })).text).toBe('{"code":"address"}');
});
it("binds a sign-in to the address the request came to, whatever its Origin header says", async () => {
  const w = await world(), office = "https://office.example.test", second = "https://second.example.org", own = w.r.httpDeps.config.webOrigin;
  (w.r.httpDeps as { config: unknown }).config = Object.freeze({ ...w.r.httpDeps.config, webInternal: [office], webAliases: [OUT, second], deviceGates: [OUT] }); await w.r.restartHttp();
  const b = await w.register(), asked = vi.spyOn(w.r.directory, "signIn"), rows = () => (w.r.db.prepare("SELECT count(*) AS n FROM hub_sessions").get() as { n: number }).n, before = rows();
  const as = (origin: string, login: string, password: string) => b.api("POST", "/hub/v1/session", { "Content-Type": "application/json", Origin: origin }, JSON.stringify({ login, password }));
  for (const origin of [own, office, second, "null", "https://evil.example.net"]) for (const password of ["pw-ben", "wrong"]) {
    const a = await as(origin, "ben", password); expect([a.status, a.text], `${origin} ${password}`).toEqual([403, '{"code":"cross-site"}']); expect(a.headers["set-cookie"]).toBeUndefined();
  }
  expect((await as(own, "anna", "pw-anna")).status).toBe(403); expect(asked).not.toHaveBeenCalled(); expect(rows()).toBe(before);
  expect((await b.api("GET", "/hub/v1/session", { Origin: own })).status).toBe(403);
  const upgrade = (origin?: string) => w.r.http.deviceGate.admits({ url: "/", rawHeaders: ["Host", HOST], socket: { remoteAddress: "127.0.0.1" }, headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(origin ? { origin } : {}) } } as never);
  expect([upgrade(OUT), upgrade(), upgrade(own)]).toEqual([true, true, false]);
  expect(JSON.parse((await as(OUT, "ben", "pw-ben")).text)).toEqual({ code: "device-account" }); expect((await as(OUT, "anna", "pw-anna")).status).toBe(200);
});
it("writes one log line a minute for each kind of refusal, not one per request", async () => {
  const w = await world(), lines: [string, unknown][] = []; w.r.httpDeps.log = (_level: unknown, text: string, more: unknown) => { if (/address/.test(text)) lines.push([text, more]); }; await w.r.restartHttp();
  const go = (n: number, headers: Record<string, string>) => Promise.all(Array.from({ length: n }, () => w.browser().visit("/", headers)));
  await go(5, { Host: "tunnel.example.net" }); await go(1, { Host: new URL(w.r.httpDeps.config.webOrigin).host, "CF-Ray": "x" }); expect(lines.map(l => l[1])).toEqual([{ reason: "unlisted" }, { reason: "cloudflare" }]); expect(lines[1]![0]).toContain("Host header");
  w.clock.now += 60_000; await go(2, { Host: "tunnel.example.net" }); expect(lines.slice(2).map(l => l[1])).toEqual([{ reason: "unlisted", alsoRefusedBefore: 4 }]);
});
it("changes nothing while no switch is on", async () => {
  const w = await world({ gates: [] }), b = w.browser();
  for (const Host of [HOST, "tunnel.example.net"]) expect((await b.visit("/ui/hub", { Host })).text).toContain("/ui/js/");
  expect((await b.signIn("anna")).status).toBe(200); expect(w.outside).toEqual([]);
  expect(JSON.parse((await w.browser().api("GET", "/hub/v1/session")).text)).toEqual({ signedIn: false, hub: { name: "Team Hub" } });
});
it("speaks Traditional Chinese to a browser that asks for it, on the page and in the email", async () => {
  const w = await world(), b = w.browser(), zh = { "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8" };
  expect((await b.visit("/", zh)).text).toContain("確認這個瀏覽器");
  await b.post("/hub/device", { login: "anna", to: "/" }, zh); expect(await w.code()).toMatch(/^\d{6}$/);
  expect(w.smtp.received[0]!.subject).toContain("新瀏覽器的驗證碼");
});
it("M-5863: a registered browser whose address is no longer listed ends at the next start, one event each; a second start adds none", async () => {
  const w = await world(); await w.register(); await w.register("ben", 2);
  const events = () => w.r.db.prepare("SELECT action, reason, channel, actor_kind, target_id, target_person FROM hub_audit_pending WHERE action='device.ended' ORDER BY target_person").all() as { target_id: string; target_person: string }[];
  hubDevices.settle(w.r.db, [OUT], w.clock.now); expect(events()).toEqual([]);
  hubDevices.settle(w.r.db, [], w.clock.now); hubDevices.settle(w.r.db, [], w.clock.now);
  expect(events()).toHaveLength(2);
  expect(events().map(e => e.target_person).sort()).toEqual([w.anna, w.ben].map(p => personKeyString(p)).sort());
  for (const e of events()) expect(e).toMatchObject({ action: "device.ended", reason: "address-removed", channel: "host", actor_kind: "local-host", target_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(w.r.db.prepare("SELECT COUNT(*) FROM hub_devices WHERE ended_by='address'").pluck().get()).toBe(2);
});
it("M-5863: a registered browser is removed, and its sign-in ends, also when that can't be recorded", async () => {
  const w = await world(); await w.register();
  const admin = await w.r.signIn("admin"), { id } = JSON.parse((await w.r.call(admin, "POST", "/hub/v1/admin/browsers", { q: "" })).text).browsers[0];
  w.r.setAuditFails(true, "device.removed");
  expect((await w.r.call(admin, "DELETE", `/hub/v1/admin/browsers/${id}`)).status).toBe(200);
  expect(w.r.db.prepare("SELECT ended_by FROM hub_devices WHERE id=?").pluck().get(id)).toBe("administrator");
  expect(w.r.audits.filter(a => a.action === "device.removed")).toEqual([]);
});
it("lists a person's own registered browsers and lets them remove one; an administrator sees and removes everyone's", async () => {
  const w = await world(), anna = await w.register(), ben = await w.register("ben", 2), root = w.r.httpDeps.config.webOrigin;
  const as = async (b: ReturnType<typeof w.browser>, login: string) => {
    const s = JSON.parse((await b.signIn(login)).text); expect(s.features).toContain("registered-browsers-v1");
    return async (method: string, path: string, body?: unknown, headers = {}) => { const a = await b.api(method, path, { Origin: OUT, "X-AgEnD-Hub-CSRF": s.csrf, "Content-Type": "application/json", ...headers }, body === undefined ? undefined : JSON.stringify(body)); return { status: a.status, body: JSON.parse(a.text) }; };
  };
  const mine = await as(anna, "anna"), his = await as(ben, "ben"), list = (await mine("GET", "/hub/v1/me/browsers")).body.browsers;
  expect(list).toEqual([{ id: expect.any(String), address: OUT, browser: "", registeredAt: w.clock.now, usedAt: w.clock.now, current: true }]);
  const other = (await his("GET", "/hub/v1/me/browsers")).body.browsers[0].id;
  expect((await mine("DELETE", `/hub/v1/me/browsers/${other}`)).status).toBe(404);
  for (const [method, path, body] of [["POST", "/hub/v1/admin/browsers", { q: "" }], ["DELETE", `/hub/v1/admin/browsers/${other}`]] as const) expect((await mine(method, path, body)).status).toBe(403);
  expect((await mine("DELETE", `/hub/v1/me/browsers/${list[0].id}`, undefined, { "X-AgEnD-Hub-CSRF": "wrong" })).status).toBe(403);
  await w.browser().post("/hub/device", { login: "plain", to: "/" }); await w.browser().post("/hub/device", { login: "nobody-here", to: "/" }); await w.settled();

  const admin = await w.r.signIn("admin"), all = (q: string) => w.r.call(admin, "POST", "/hub/v1/admin/browsers", { q });
  expect(root).not.toBe(OUT); const everyone = JSON.parse((await all("")).text);
  expect(everyone.browsers.map((x: { login: string }) => x.login).sort()).toEqual(["anna", "ben"]); expect(everyone).toMatchObject({ more: false, unknownNames: 1, limitsFullAt: null, failed: [{ login: "plain", address: OUT, reason: "no-address" }] });
  expect(JSON.stringify(everyone)).not.toContain("nobody-here");
  expect(JSON.parse((await all("BEN")).text).browsers.map((x: { id: string }) => x.id)).toEqual([other]); expect(JSON.parse((await all("100%")).text).browsers).toEqual([]);
  expect((await all("x".repeat(65))).status).toBe(400);
  expect((await w.r.call(admin, "DELETE", `/hub/v1/admin/browsers/${other}`)).status).toBe(200); expect((await ben.visit()).status).toBe(401); expect((await mine("GET", "/hub/v1/me/browsers")).status).toBe(200);
  expect((await mine("DELETE", `/hub/v1/me/browsers/${list[0].id}`)).status).toBe(200); expect((await anna.api("GET", "/hub/v1/session")).text).toBe('{"code":"device-required"}');
  expect(w.r.audits.filter(a => a.action === "device.removed")).toHaveLength(2);
  expect(JSON.parse((await w.r.call(admin, "GET", "/hub/v1/admin/email")).text).deviceGates).toBe(true);
});
it("ends an open event stream when its browser is removed", async () => {
  const w = await world(), b = await w.register(); await b.signIn("anna"); let ended = false, status = 0;
  const cookie = [...b.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  await new Promise<void>((done, fail) => { const q = request({ host: "127.0.0.1", port: w.port, path: "/hub/v1/rooms/events", headers: { Host: HOST, Cookie: cookie }, agent: false }, res => { status = res.statusCode!; res.on("end", () => { ended = true; }).resume(); done(); }); q.on("error", fail); q.end(); });
  expect(status).toBe(200); const [device] = hubDevices.ofPerson(w.r.db, w.anna, w.clock.now);
  hubDevices.end(w.r.db, device!.id, "administrator", w.clock.now);
  await vi.waitFor(() => expect(ended).toBe(true), { timeout: 35_000, interval: 100 });
}, 45_000);
it("closes a removed browser's connections at the moment of removal, and nobody else's", async () => {
  const w = await world(), open = async (b: Awaited<ReturnType<typeof w.register>>) => { const seen = { ended: false, stop: () => {} }; await new Promise<void>((done, fail) => { const q = request({ host: "127.0.0.1", port: w.port, path: "/hub/v1/rooms/events", headers: { Host: HOST, Cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; ") }, agent: false }, res => { expect(res.statusCode).toBe(200); res.on("end", () => { seen.ended = true; }).on("error", () => {}).resume(); done(); }); seen.stop = () => q.destroy(); q.on("error", fail); q.end(); }); return seen; };
  const one = await w.register(), two = await w.register("anna", 2); await one.signIn("anna"); await two.signIn("anna"); const first = await open(one), second = await open(two);
  const csrf = JSON.parse((await one.api("GET", "/hub/v1/session")).text).csrf, list = JSON.parse((await one.api("GET", "/hub/v1/me/browsers")).text).browsers;
  const other = list.find((x: { current: boolean }) => !x.current).id; expect((await one.api("DELETE", `/hub/v1/me/browsers/${other}`, { Origin: OUT, "X-AgEnD-Hub-CSRF": csrf })).status).toBe(200);
  await vi.waitFor(() => expect(second.ended).toBe(true), { timeout: 2_000, interval: 20 }); expect(first.ended).toBe(false); first.stop();
});
it("turning the switch on closes open streams there and asks for a code and a new sign-in", async () => {
  const w = await world({ gates: [] }), b = w.browser(); expect((await b.signIn("anna")).status).toBe(200); let ended = false;
  await new Promise<void>((done, fail) => { const q = request({ host: "127.0.0.1", port: w.port, path: "/hub/v1/rooms/events", headers: { Host: HOST, Cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; ") }, agent: false }, res => { expect(res.statusCode).toBe(200); res.on("end", () => { ended = true; }).resume(); done(); }); q.on("error", fail); q.end(); });
  (w.r.httpDeps as { config: unknown }).config = Object.freeze({ ...w.r.httpDeps.config, deviceGates: [OUT] }); await w.r.restartHttp();
  await vi.waitFor(() => expect(ended).toBe(true)); expect((await b.visit()).text).toContain('name="login"');
  await b.post("/hub/device", { login: "anna", to: "/" }); await b.post("/hub/device/code", { code: await w.code(), to: "/" });
  expect(JSON.parse((await b.api("GET", "/hub/v1/session")).text)).toMatchObject({ signedIn: false, device: { login: "anna" } }); expect((await b.signIn("anna")).status).toBe(200);
});
