import { expect, it, vi } from "vitest";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { person, s3bRig } from "./helpers/hub-s3b-rig.js";

it("a full label table admits new names while enforcing tracked labels and resolved accounts", async () => {
  let now = Date.now(), elapsed = 0;
  const r = await s3bRig({ now: () => now });
  r.httpDeps.signInClock = () => elapsed;
  try {
    r.addPerson("known");
    const sessions = new HubSessions(new HubCore(r.httpDeps, r.sql));
    await sessions.signIn("known", "pw-known");
    const directory = vi.spyOn(r.directory, "signIn");
    const attempt = (name: string) => sessions.signIn(name, "wrong").then(() => "ok", e => e.code);
    const failures = sessions["failures"];
    for (let i = 0; i < 4095; i++) {
      if (await attempt("unknown" + i) !== "denied") throw new Error("early refusal at " + i);
    }
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    directory.mockImplementationOnce(async () => {
      await held;
      return { ok: false, reason: "invalid-credentials" };
    });
    const last = attempt("last");
    expect(failures.size).toBe(4096);
    const overflow = await attempt("extra");
    release();
    expect(await last).toBe("denied");
    expect(overflow).toBe("denied");
    expect(failures.size).toBe(4096);
    for (let i = 0; i < 16; i++) expect(await attempt("extra" + i)).toBe("denied");
    let unblock!: () => void;
    const blocked = new Promise<void>(resolve => { unblock = resolve; });
    for (let i = 0; i < 8; i++) directory.mockImplementationOnce(async () => {
      await blocked;
      return { ok: false, reason: "invalid-credentials" };
    });
    const busy = Array.from({ length: 8 }, (_, i) => attempt("untracked" + i));
    const ninth = await attempt("ninth");
    unblock();
    expect(await Promise.all(busy)).toEqual(Array(8).fill("denied"));
    expect(ninth).toBe("backpressure");
    expect((await sessions.signIn("known", "pw-known")).view.login).toBe("known");
    expect(sessions["accountFailures"].size).toBe(0);
    for (let i = 0; i < 5; i++) expect(await attempt("known")).toBe("denied");
    expect(await attempt("known")).toBe("backpressure");
    expect([...sessions["accountFailures"].values()]).toEqual([{ since: 0, count: 5, pending: 0 }]);
    expect(failures.size).toBe(4096);
    for (let i = 0; i < 4; i++) expect(await attempt("LAST")).toBe("denied");
    expect(await attempt("last")).toBe("backpressure");
    now -= 3_600_000;
    elapsed += 5 * 60_000;
    // Restarting the oldest window must not hide the expired entries behind it.
    expect(await attempt("unknown0")).toBe("denied");
    expect((await sessions.signIn("known", "pw-known")).view.login).toBe("known");
    expect(failures.size).toBeLessThan(4096);
  } finally { await r.close(); }
});

it("releases login reservations on directory errors, overload and successful sign-in", async () => {
  const r = await s3bRig();
  try {
    const sessions = new HubSessions(new HubCore(r.httpDeps, r.sql));
    const directory = vi.spyOn(r.directory, "signIn");
    for (const reason of ["unavailable", "backpressure"] as const) {
      directory.mockResolvedValueOnce({ ok: false, reason });
      await expect(sessions.signIn("known", "test")).rejects.toMatchObject({ code: reason });
      expect(sessions["failures"].size).toBe(0);
    }
    directory.mockRejectedValueOnce(new Error("offline"));
    await expect(sessions.signIn("known", "test")).rejects.toThrow();
    expect(sessions["failures"].size).toBe(0);
    r.addPerson("known");
    await expect(sessions.signIn("known", "wrong")).rejects.toMatchObject({ code: "denied" });
    await sessions.signIn("known", "pw-known");
    expect(sessions["failures"].size).toBe(0);
  } finally { await r.close(); }
});

it("keeps sign-in windows independent of a wall-clock correction", async () => {
  let wall = Date.now(), elapsed = 0;
  const r = await s3bRig({ now: () => wall });
  try {
    const deps = { ...r.httpDeps, signInClock: () => elapsed };
    const sessions = new HubSessions(new HubCore(deps, r.sql));
    const key = r.addPerson("known");
    vi.spyOn(r.directory, "signIn").mockImplementation(async (_name, _password, reserve) =>
      ({ ok: false, reason: reserve!(key) ? "invalid-credentials" : "backpressure" }));
    const attempt = (name: string) => sessions.signIn(name, "test");
    for (let i = 0; i < 5; i++) await expect(attempt("known")).rejects.toMatchObject({ code: "denied" });
    wall -= 3_600_000;
    elapsed += 299_999;
    await expect(attempt("known")).rejects.toMatchObject({ code: "backpressure" });
    await expect(attempt("alias")).rejects.toMatchObject({ code: "backpressure" });
    elapsed++;
    await expect(attempt("known")).rejects.toMatchObject({ code: "denied" });
    expect(sessions["accountFailures"].size).toBe(1);
  } finally { await r.close(); }
});

it.each([1, 5])("does not restart an expired window with %i pending binds", async count => {
  let now = Date.now();
  const r = await s3bRig({ now: () => now });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const pending: Promise<unknown>[] = [];
  try {
    const sessions = new HubSessions(new HubCore(r.httpDeps, r.sql));
    const key = r.addPerson("known");
    vi.spyOn(r.directory, "signIn").mockImplementation(async (_name, _password, reserve) => {
      if (!reserve!(key)) return { ok: false, reason: "backpressure" };
      await held;
      return { ok: false, reason: "invalid-credentials" };
    });
    const attempt = (name: string) => sessions.signIn(name, "test").catch(error => error.code);
    for (let i = 0; i < count; i++) pending.push(attempt("alias" + i));
    await vi.waitFor(() => expect([...sessions["accountFailures"].values()][0]?.pending).toBe(count));
    now += 300_000;
    const during = attempt("alias");
    expect([...sessions["accountFailures"].values()][0]?.since).toBe(now - 300_000);
    release();
    expect(await during).toBe("backpressure");
    expect(await Promise.all(pending)).toEqual(Array(count).fill("denied"));
    expect(await attempt("known")).toBe("denied");
  } finally { release(); await Promise.allSettled(pending); await r.close(); }
});

it("bounds resolved accounts separately when login slots expire before their binds", async () => {
  let now = Date.now();
  const r = await s3bRig({ now: () => now });
  try {
    const sessions = new HubSessions(new HubCore(r.httpDeps, r.sql));
    const start = now;
    const next = person();
    const directory = vi.spyOn(r.directory, "signIn").mockImplementation(async (name, _password, reserve) => {
      if (name === "user0") now++;
      const admitted = reserve!(name === "new" ? next : person());
      return { ok: false, reason: admitted ? "invalid-credentials" : "backpressure" };
    });
    const attempt = (name: string) => sessions.signIn(name, "test").catch(error => error.code);
    for (let i = 0; i < 4096; i++) {
      if (await attempt("user" + i) !== "denied") throw new Error("early refusal at " + i);
    }
    now = start + 300_000;
    expect(await attempt("new")).toBe("backpressure");
    expect(directory).toHaveBeenCalledTimes(4097);
    expect(sessions["accountFailures"].size).toBe(4096);
    now++;
    expect(await attempt("new")).toBe("denied");
    expect(sessions["accountFailures"].size).toBe(4096);
  } finally { await r.close(); }
});
