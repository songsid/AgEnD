/**
 * M-4296: a Claude sign-in its agents use is "in use" — keep connected stands by while they renew it. But a login that
 * ended while they all sat idle went unnoticed until a message hit it (12/9: last check 08:57, ended 16:58, found 22:39).
 * Now each hourly wake reads it (never a CLI, never a refresh, so nothing races their CLIs for the single-use refresh
 * token) and, with every agent idle an hour, a blanked or missing file, a refused usage read or a Team/Enterprise end
 * date passed records needs_sign_in (the Needs you item) and holds the agents; one of their CLIs recording the end does
 * so at once. A sign-in last found in use is also looked at hourly, so one whose agents have all gone is taken over.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDLE_LOOK_AFTER_MS, SignInKeepAlive, attentionOf, claudeInUseRecord, readClaudeMeta, type InUseLook, type KeepAliveDeps } from "../src/signin-keepalive.js";

const HOUR = 3_600_000, DAY = 24 * HOUR, NOW = Date.UTC(2026, 11, 9, 9, 0, 0);
const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-ka-m4296-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.restoreAllMocks(); });
const creds = (home: string, o: Record<string, unknown>) => writeFileSync(join(home, ".credentials.json"),
  JSON.stringify({ claudeAiOauth: { accessToken: "a".repeat(40), refreshToken: "r".repeat(40), subscriptionType: "team", ...o } }));
const idle = (since = NOW - IDLE_LOOK_AFTER_MS, o: Partial<InUseLook> = {}): InUseLook => ({ users: ["ridge"], idleSince: since, signInLost: false, usageRejected: false, ...o });
const valid = { expiresAt: NOW + HOUR, refreshTokenExpiresAt: NOW + 5 * DAY };

describe("claudeInUseRecord: the read-only look's rule", () => {
  const rec = (o: Record<string, unknown>, look: InUseLook, keychain = false) => {
    const h = scratch(); if (Object.keys(o).length) creds(h, o);
    return claudeInUseRecord(undefined, readClaudeMeta(h), NOW, look, keychain);
  };
  it("still valid with every agent idle an hour: in use, its agents and the time of the look kept", () => {
    expect(rec(valid, idle())).toMatchObject({ outcome: "in_use", keptBy: ["ridge"], idleLookAt: NOW, lastAt: NOW });
  });
  it("ended, with every agent idle an hour: blanked file, file gone, a refused usage read, a Team end date passed", () => {
    expect(rec({ expiresAt: 0, refreshToken: "" }, idle())).toMatchObject({ outcome: "needs_sign_in", endedInUse: true, attentionSince: NOW });
    expect(rec({}, idle())).toMatchObject({ outcome: "needs_sign_in", endedInUse: true });
    expect(rec(valid, idle(undefined, { usageRejected: true }))).toMatchObject({ outcome: "needs_sign_in" });
    expect(rec({ expiresAt: NOW - HOUR, refreshTokenExpiresAt: NOW - 1 }, idle())).toMatchObject({ outcome: "needs_sign_in" });
    expect(rec({ expiresAt: NOW - HOUR, refreshTokenExpiresAt: NOW - 1, subscriptionType: "enterprise" }, idle())).toMatchObject({ outcome: "needs_sign_in" });
  });
  it("not proof: an end date passed on another plan (it may run past it), a file kept in the keyring, an expired access token alone", () => {
    expect(rec({ expiresAt: NOW - HOUR, refreshTokenExpiresAt: NOW - 1, subscriptionType: "max" }, idle()).outcome).toBe("in_use");
    expect(rec({}, idle(), true).outcome).toBe("in_use");
    expect(rec({ expiresAt: NOW - 3 * HOUR, refreshTokenExpiresAt: NOW + DAY }, idle()).outcome).toBe("in_use");
  });
  it("not looked at while an agent is not idle, idle under an hour, or something else uses it — even when the file says ended", () => {
    const dead = { expiresAt: 0, refreshToken: "" };
    expect(rec(dead, idle(null as never))).toMatchObject({ outcome: "in_use" });
    expect(rec(dead, idle(NOW - IDLE_LOOK_AFTER_MS + 1)).outcome).toBe("in_use");
    expect(rec(dead, idle(undefined, { users: null })).outcome).toBe("in_use");
    expect(rec(dead, idle(NOW - IDLE_LOOK_AFTER_MS + 1)).idleLookAt).toBeUndefined();
  });
  it("one of its CLIs recorded the end (M-4293): needs_sign_in at once, idle or not", () => {
    expect(rec(valid, idle(null as never, { signInLost: true }))).toMatchObject({ outcome: "needs_sign_in", endedInUse: true });
  });
  it("needs you: the attention it raises says it ended in use", () => {
    const record = rec({ expiresAt: 0, refreshToken: "" }, idle());
    expect(attentionOf([{ backend: "claude-code", profile: "teamlogin", enabled: true, record }], NOW))
      .toEqual([{ backend: "claude-code", profile: "teamlogin", kind: "needs_sign_in", since: NOW, endedInUse: true }]);
  });
});

describe("the hourly wake: read only, never a CLI", () => {
  function fixture(look: () => InUseLook | null, backend: "claude-code" | "codex" = "claude-code") {
    const data = scratch(), home = scratch();
    let now = NOW;
    const runners = new Proxy({}, { get: () => vi.fn(async () => { throw new Error("no CLI may run for an in-use sign-in"); }) });
    const acquire = vi.fn(() => "in_use" as const), loginEnded = vi.fn(), changed = vi.fn();
    const deps: KeepAliveDeps = { dataDir: data, now: () => now, log: () => {}, homeOf: () => home, acquire, inUseLook: () => look(), loginEnded, changed, runners: runners as never };
    const ka = new SignInKeepAlive(deps);
    ka.set(backend, "teamlogin", true);
    return { ka, home, acquire, loginEnded, changed, runners, at: (t: number) => { now = t; }, record: () => ka.list()[0]!.record };
  }
  it("ended while idle: needs_sign_in, the agents held, no CLI; still valid an hour later is looked at again", async () => {
    const f = fixture(() => idle());
    creds(f.home, valid);
    await f.ka.tick({ force: true });
    expect(f.record()).toMatchObject({ outcome: "in_use", idleLookAt: NOW });
    f.at(NOW + HOUR + 1000);
    creds(f.home, { expiresAt: 0, refreshToken: "" });
    await f.ka.tick();                                     // not forced: the hourly wake
    expect(f.record()).toMatchObject({ outcome: "needs_sign_in", endedInUse: true });
    expect(f.loginEnded).toHaveBeenCalledWith("claude-code", "teamlogin", ["ridge"]);
    expect(f.acquire).toHaveBeenCalledTimes(2);
  });
  it("a sign-in last in use is admitted again within the hour (Codex too): its agents gone, the run takes over", async () => {
    const f = fixture(() => null, "codex");
    await f.ka.tick({ force: true });
    expect(f.record()!.outcome).toBe("in_use");
    f.at(NOW + HOUR + 1000);
    await f.ka.tick();
    expect(f.acquire).toHaveBeenCalledTimes(2);
  });
  it("a sign-in not in use keeps its daily look", async () => {
    const f = fixture(() => idle());
    creds(f.home, valid);
    await f.ka.tick({ force: true });
    f.acquire.mockReturnValue({ release() {} } as never);
    (f.ka as any).entries = f.ka.list().map(e => ({ ...e, record: { ...e.record, outcome: "not_needed" } }));
    f.at(NOW + HOUR + 1000);
    await f.ka.tick();
    expect(f.acquire).toHaveBeenCalledTimes(1);
  });
});
