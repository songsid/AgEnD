import { expect, it, vi } from "vitest";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

it("reserves the last login slot before directory work and admits new names after the window", async () => {
  let now = Date.now();
  const r = await s3bRig({ now: () => now });
  try {
    r.addPerson("known");
    const sessions = new HubSessions(new HubCore(r.httpDeps, r.sql));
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
    const overflow = await attempt("extra");
    release();
    expect(await last).toBe("denied");
    expect(overflow).toBe("backpressure");
    expect(failures.size).toBe(4096);
    for (let i = 0; i < 16; i++) expect(await attempt("extra" + i)).toBe("backpressure");
    expect(directory).toHaveBeenCalledTimes(4096);
    expect(failures.size).toBe(4096);
    for (let i = 0; i < 4; i++) expect(await attempt("LAST")).toBe("denied");
    expect(await attempt("last")).toBe("backpressure");
    now += 5 * 60_000;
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
