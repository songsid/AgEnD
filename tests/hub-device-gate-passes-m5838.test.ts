/** M-5838 (#6110): device passes, and what they mean for signing in at an external address with the gate on. */
import { afterEach, expect, it, vi } from "vitest";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { browserName, DEVICE_IDLE_MS, hubDevices, readNamedCookie } from "../src/hub/device-gate/devices.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const OUT = "https://hub.example.org", OPEN = "https://open.example.org", DAY = 86_400_000;
let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
async function world(gates: string[] = [OUT]) {
  const clock = { now: Date.now(), tick: 0 };
  r = await s3bRig({ now: () => clock.now });
  r.httpDeps.signInClock = () => clock.tick;
  const anna = r.addPerson("anna"), ben = r.addPerson("ben");
  const mount = (deviceGates: string[]) => new HubSessions(new HubCore({ ...r!.httpDeps, config: { ...r!.httpDeps.config, webAliases: [OUT, OPEN], deviceGates } }, r!.sql));
  const register = (person = anna, login = "anna", origin = OUT) => hubDevices.add(r!.db, { person, login, origin, browser: "Chrome on Windows" }, clock.now);
  const sessions = mount(gates), attempt = (login: string, password: string, pass?: unknown, origin = OUT) => sessions.signIn(login, password, origin, pass).then(() => "ok", e => e.code as string);
  return { r, clock, anna, ben, mount, register, sessions, attempt, directory: vi.spyOn(r.directory, "signIn") };
}

it("needs a live pass for that address before the directory is asked anything", async () => {
  const w = await world(), { pass } = w.register(), elsewhere = w.register(w.anna, "anna", OPEN);
  for (const bad of [undefined, null, "", "0".repeat(64), pass.toUpperCase(), elsewhere.pass]) expect(await w.attempt("anna", "pw-anna", bad)).toBe("device-required");
  expect(w.directory).not.toHaveBeenCalled();
  expect(await w.attempt("anna", "pw-anna", pass)).toBe("ok");
  expect(await w.attempt("anna", "pw-anna", undefined, OPEN)).toBe("ok");
  expect(await w.attempt("anna", "pw-anna", undefined, w.r.httpDeps.config.webOrigin)).toBe("ok");
});
it("keeps only the hash of a pass", async () => {
  const w = await world(), { pass } = w.register();
  expect(JSON.stringify(w.r.db.prepare("SELECT * FROM hub_devices").all())).not.toContain(pass);
});
it("lets only its own account sign in, says the same for a name that doesn't exist, and never reaches the password check", async () => {
  const w = await world(), { pass } = w.register();
  let binds = 0;
  w.directory.mockImplementation(async (login, password, before) => {
    // Any form of a name resolves to one account, as sign-in does.
    const p = [...w.r.people.values()].find(x => login.toLowerCase().split("@")[0] === x.login);
    if (!p) return { ok: false, reason: "invalid-credentials" };
    if (before && !before(p.key)) return { ok: false, reason: "backpressure" };
    binds++;
    return password === p.password ? { ok: true, person: { key: p.key, login: p.login, dn: "x", groups: [] } } : { ok: false, reason: "invalid-credentials" };
  });
  expect(await w.attempt("ben", "pw-ben", pass)).toBe("device-account");
  expect(await w.attempt("nobody", "x", pass)).toBe("device-account");
  expect(binds).toBe(0);
  expect(await w.attempt("ANNA@example.com", "pw-anna", pass)).toBe("ok");
  expect(await w.attempt("anna", "wrong", pass)).toBe("denied");
  expect(binds).toBe(2);
});
it("counts other names against the pass, not against those accounts", async () => {
  for (const name of ["ben", "nobody"]) {
    const w = await world(), { pass } = w.register();
    const answers = []; for (let i = 0; i < 6; i++) answers.push(await w.attempt(name, "x", pass));
    expect(answers, name).toEqual([...Array(5).fill("device-account"), "backpressure"]);
    expect(await w.attempt("ben", "pw-ben", undefined, w.r.httpDeps.config.webOrigin)).toBe("ok");
    w.clock.tick += 5 * 60_000; expect(await w.attempt("anna", "pw-anna", pass)).toBe("ok");
    await w.r.close(); r = undefined;
  }
});
it("says the directory is unavailable rather than naming the account wrong", async () => {
  const w = await world(), { pass } = w.register();
  w.directory.mockResolvedValueOnce({ ok: false, reason: "unavailable" }); expect(await w.attempt("anna", "pw-anna", pass)).toBe("unavailable");
  w.directory.mockResolvedValueOnce({ ok: false, reason: "backpressure" }); expect(await w.attempt("anna", "pw-anna", pass)).toBe("backpressure");
  expect(await w.attempt("anna", "pw-anna", pass)).toBe("ok");
});
it("ends a sign-in with its pass: removed, 90 days unused, or removed while signing in", async () => {
  const w = await world(), one = w.register(), two = w.register();
  const a = await w.sessions.signIn("anna", "pw-anna", OUT, one.pass), b = await w.sessions.signIn("anna", "pw-anna", OUT, two.pass);
  expect(hubDevices.end(w.r.db, one.device.id, "person", w.clock.now, w.ben)).toBeNull();
  expect(w.sessions.session(a.token)).not.toBeNull();
  expect(hubDevices.end(w.r.db, one.device.id, "person", w.clock.now, w.anna)).toMatchObject({ id: one.device.id });
  expect(w.sessions.session(a.token)).toBeNull(); expect(w.sessions.session(b.token)).not.toBeNull();
  expect(await w.attempt("anna", "pw-anna", one.pass)).toBe("device-required");
  expect(hubDevices.find(w.r.db, two.pass, OUT, "corp", w.clock.now + DEVICE_IDLE_MS - 1)).not.toBeNull();
  w.r.db.prepare("UPDATE hub_devices SET used_at=?").run(w.clock.now - DEVICE_IDLE_MS);
  expect(w.sessions.session(b.token)).toBeNull(); expect(await w.attempt("anna", "pw-anna", two.pass)).toBe("device-required");
  const three = w.register();
  w.directory.mockImplementationOnce(async (_l, _p, before) => { before?.(w.anna); hubDevices.end(w.r.db, three.device.id, "administrator", w.clock.now); return { ok: true, person: { key: w.anna, login: "anna", dn: "x", groups: [] } }; });
  expect(await w.attempt("anna", "pw-anna", three.pass)).toBe("device-required");
});
it("ends sign-ins made at an address before its switch was turned on, and only those", async () => {
  const w = await world([]), before = await w.sessions.signIn("anna", "pw-anna", OUT), open = await w.sessions.signIn("anna", "pw-anna", OPEN), office = await w.sessions.signIn("anna", "pw-anna", w.r.httpDeps.config.webOrigin);
  expect(w.sessions.session(before.token)).not.toBeNull();
  const on = w.mount([OUT]);
  expect(on.session(before.token)).toBeNull();
  expect(on.session(open.token)).not.toBeNull(); expect(on.session(office.token)).not.toBeNull();
});
it("ends passes whose address left the list, and forgets long-ended ones", async () => {
  const w = await world(), kept = w.register(), gone = w.register(w.anna, "anna", OPEN), now = w.clock.now;
  hubDevices.settle(w.r.db, [OUT], now); hubDevices.settle(w.r.db, [OUT, OPEN], now);
  expect(hubDevices.find(w.r.db, gone.pass, OPEN, "corp", now)).toBeNull(); expect(hubDevices.find(w.r.db, kept.pass, OUT, "corp", now)).not.toBeNull();
  expect(hubDevices.ofPerson(w.r.db, w.anna, now).map(d => d.id)).toEqual([kept.device.id]);
  expect(hubDevices.find(w.r.db, kept.pass, OUT, "other", now)).toBeNull();
  hubDevices.settle(w.r.db, [OUT], now + 91 * DAY); expect(w.r.db.prepare("SELECT id FROM hub_devices").pluck().all()).toEqual([kept.device.id]);
  hubDevices.settle(w.r.db, [], now); expect(hubDevices.ofPerson(w.r.db, w.anna, now)).toEqual([]);
});
it("names a browser only from fixed words", () => {
  const of = (ua: string) => browserName(`Mozilla/5.0 ${ua}`);
  expect(of("(Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36")).toBe("Chrome on Windows");
  expect(of("(Windows NT 10.0) Chrome/140.0 Safari/537.36 Edg/140.0")).toBe("Edge on Windows");
  expect(of("(iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Mobile Safari/604.1")).toBe("Safari on iPhone");
  expect([browserName('<img src=x onerror="1">'), browserName(undefined), browserName("Firefox/1 <b>")]).toEqual(["", "", "Firefox"]);
});
it("trusts a cookie only when it is there once", () => {
  expect(readNamedCookie("a=1; x=2", "x")).toBe("2"); expect(readNamedCookie("x=1; x=2", "x")).toBeNull(); expect(readNamedCookie("xx=1", "x")).toBeNull(); expect(readNamedCookie(undefined, "x")).toBeNull();
});
