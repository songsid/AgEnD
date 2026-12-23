/**
 * M-5372: agy (seen on 1.6.3) renews its login a few minutes before it ends, about hourly, by renaming a new file over
 * the agent's link. So nearly every restart found a real file, warned the person and kept a copy of the login. Now the
 * same account's login is re-linked with a log note only, one copy at most is kept, and only while it is newer than the
 * account's own. A login of another account is still told to the person, once.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGY_LINKED_ACCOUNT_FILE, ensureAntigravityAgentHome, linkAntigravityAuthFile } from "../src/backend/antigravity-home.js";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";

const TOKEN = "antigravity-oauth-token", HOUR = 3_600_000, NOW = Date.parse("2026-12-23T06:00:00Z");
let dir: string, agyHome: string, warned: string[];
const account = (name: string) => { const d = join(dir, "accounts", name); mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };
/** A token file as agy writes it: the address, the refresh token (one per sign-in) and when the access token ends. */
const login = (o: { email?: string; refresh?: string; ends: number }) => JSON.stringify({
  ...(o.email ? { id_token_email: o.email } : {}), token: { access_token: `fake-at-${o.ends}`, ...(o.refresh ? { refresh_token: o.refresh } : {}), expiry: new Date(o.ends).toISOString() } });
const put = (folder: string, text: string) => writeFileSync(join(folder, TOKEN), text, { mode: 0o600 });
/** What agy's renewal does to the link: a new real file in its place. */
const renew = (text: string, home = agyHome) => { rmSync(join(home, TOKEN), { force: true }); put(home, text); };
const copies = (home = agyHome) => readdirSync(home).filter(name => name.startsWith(`${TOKEN}.replaced-`));
const linkedTo = (home = agyHome) => { const p = join(home, TOKEN); return lstatSync(p).isSymbolicLink() ? readlinkSync(p) : null; };

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "agend-m5372-")));
  agyHome = ensureAntigravityAgentHome(join(dir, "instances", "dev"));
  warned = [];
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => { warned.push(a.join(" ")); });
});
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

const A = { email: "one@example.invalid", refresh: "fake-rt-1" }, B = { email: "two@example.invalid", refresh: "fake-rt-2" };

describe("the same account's renewed login", () => {
  it("re-links and keeps no copy when the account's own login is as new", () => {
    const a = account("a"); put(a, login({ ...A, ends: NOW + 2 * HOUR }));
    linkAntigravityAuthFile(agyHome, a);
    for (const ends of [NOW + HOUR, NOW + 2 * HOUR]) {
      renew(login({ ...A, ends }));
      expect(linkAntigravityAuthFile(agyHome, a)).toEqual({ status: "recovered_replaced", replaced: "renewed" });
      expect(linkedTo()).toBe(join(a, TOKEN));
      expect(copies()).toEqual([]);
    }
  });

  it("keeps one owner-only copy while the agent's is newer, through many restarts, and drops it once the account's catches up", () => {
    const a = account("a"); put(a, login({ ...A, ends: NOW }));
    linkAntigravityAuthFile(agyHome, a);
    for (let i = 1; i <= 4; i++) {
      vi.spyOn(Date, "now").mockReturnValue(NOW + i * 1000);
      renew(login({ ...A, ends: NOW + i * HOUR })); chmodSync(join(agyHome, TOKEN), 0o644);
      expect(linkAntigravityAuthFile(agyHome, a).replaced).toBe("renewed");
      expect(copies()).toEqual([`${TOKEN}.replaced-${NOW + i * 1000}`]);
      expect(lstatSync(join(agyHome, copies()[0]!)).mode & 0o777).toBe(0o600);
    }
    put(a, login({ ...A, ends: NOW + 3 * HOUR }));
    expect(linkAntigravityAuthFile(agyHome, a)).toEqual({ status: "unchanged" });
    expect(copies()).toHaveLength(1);
    put(a, login({ ...A, ends: NOW + 5 * HOUR }));
    expect(linkAntigravityAuthFile(agyHome, a)).toEqual({ status: "unchanged" });
    expect(copies()).toEqual([]);
  });

  it("cleans up a pile an older version left", () => {
    const a = account("a"); put(a, login({ ...A, ends: NOW }));
    linkAntigravityAuthFile(agyHome, a);
    for (const n of [1, 20, 3]) writeFileSync(join(agyHome, `${TOKEN}.replaced-${n}`), login({ ...A, ends: NOW + n * HOUR }), { mode: 0o644 });
    linkAntigravityAuthFile(agyHome, a);
    expect(copies()).toEqual([`${TOKEN}.replaced-20`]);
    expect(lstatSync(join(agyHome, copies()[0]!)).mode & 0o777).toBe(0o600);
  });

  it("without an address in the file, the same refresh token is the same login", () => {
    const a = account("a"); put(a, login({ refresh: "fake-rt-1", ends: NOW }));
    linkAntigravityAuthFile(agyHome, a);
    renew(login({ refresh: "fake-rt-1", ends: NOW + HOUR }));
    expect(linkAntigravityAuthFile(agyHome, a).replaced).toBe("renewed");
    renew(login({ refresh: "fake-rt-9", ends: NOW + HOUR }));
    expect(linkAntigravityAuthFile(agyHome, a).replaced).toBe("unconfirmed");
  });
});

describe("a login that is not the account's", () => {
  it("another account's is reported once and kept, also when the account's own login is newer", () => {
    const a = account("a"); put(a, login({ ...A, ends: NOW + 9 * HOUR }));
    linkAntigravityAuthFile(agyHome, a);
    renew(login({ ...B, ends: NOW + HOUR }));
    expect(linkAntigravityAuthFile(agyHome, a)).toEqual({ status: "recovered_replaced", replaced: "other_account" });
    expect(linkedTo()).toBe(join(a, TOKEN));
    expect(copies()).toHaveLength(1);
    expect(linkAntigravityAuthFile(agyHome, a)).toEqual({ status: "unchanged" });
    expect(copies()).toHaveLength(1);
  });

  it.each([["not JSON", "not json"], ["no token", "{}"]])("one that can't be read (%s) is unconfirmed and kept", (_n, text) => {
    const a = account("a"); put(a, login({ ...A, ends: NOW }));
    linkAntigravityAuthFile(agyHome, a);
    renew(text);
    expect(linkAntigravityAuthFile(agyHome, a).replaced).toBe("unconfirmed");
    expect(readFileSync(join(agyHome, copies()[0]!), "utf8")).toBe(text);
  });

  it("the account has no login file: unconfirmed, the agent's is kept, nothing is linked", () => {
    const a = account("a"); put(a, login({ ...A, ends: NOW }));
    linkAntigravityAuthFile(agyHome, a);
    renew(login({ ...A, ends: NOW + HOUR })); rmSync(join(a, TOKEN));
    expect(linkAntigravityAuthFile(agyHome, a)).toEqual({ status: "unlinked_missing", replaced: "unconfirmed" });
    expect(existsSync(join(agyHome, TOKEN))).toBe(false);
    expect(copies()).toHaveLength(1);
  });

  it("moved to another account while the one it left has no login as new: quiet, but the agent's is kept, with a log line", () => {
    const a = account("a"), b = account("b");
    put(a, login({ ...A, ends: NOW })); put(b, login({ ...B, ends: NOW }));
    linkAntigravityAuthFile(agyHome, a);
    const text = login({ ...A, ends: NOW + HOUR }); renew(text);
    expect(linkAntigravityAuthFile(agyHome, b)).toEqual({ status: "recovered_replaced", replaced: "moved" });
    expect(copies()).toHaveLength(1);
    expect(readFileSync(join(agyHome, copies()[0]!), "utf8")).toBe(text);
    expect(lstatSync(join(agyHome, copies()[0]!)).mode & 0o777).toBe(0o600);
    expect(warned.filter(w => w.includes("has no login as new as the agent's"))).toHaveLength(1);
    expect(warned.join()).not.toMatch(/fake-|example\.invalid/);
    linkAntigravityAuthFile(agyHome, b);
    expect(copies(), "kept at the next start too").toHaveLength(1);
  });

  it("a person moved the agent to another account: quiet, and no copy when the account it left has a login as new", () => {
    const a = account("a"), b = account("b");
    put(a, login({ ...A, ends: NOW + HOUR })); put(b, login({ ...B, ends: NOW }));
    linkAntigravityAuthFile(agyHome, a);
    renew(login({ ...A, ends: NOW + HOUR }));
    expect(linkAntigravityAuthFile(agyHome, b)).toEqual({ status: "recovered_replaced", replaced: "moved" });
    expect(linkedTo()).toBe(join(b, TOKEN));
    expect(copies()).toEqual([]);
    renew(login({ ...A, ends: NOW + 2 * HOUR }));                     // later, signed in to the old one by hand
    expect(linkAntigravityAuthFile(agyHome, b).replaced).toBe("other_account");
  });

  it("the record of the linked account is a path only, owner-only, and never written through a link", () => {
    const a = account("a"); put(a, login({ ...A, ends: NOW }));
    const outside = join(dir, "outside"); writeFileSync(outside, "keep");
    symlinkSync(outside, join(agyHome, AGY_LINKED_ACCOUNT_FILE));
    linkAntigravityAuthFile(agyHome, a);
    expect(readFileSync(outside, "utf8")).toBe("keep");
    expect(readFileSync(join(agyHome, AGY_LINKED_ACCOUNT_FILE), "utf8")).toBe(`${a}\n`);
    expect(lstatSync(join(agyHome, AGY_LINKED_ACCOUNT_FILE)).mode & 0o777).toBe(0o600);
  });
});

describe("what the person sees at a launch", () => {
  const launch = (agent: Record<string, string>) => {
    const agendHome = join(dir, "agend"), instanceDir = join(agendHome, "instances", "dev"), work = join(dir, "work");
    mkdirSync(work, { recursive: true });
    const folder = credentialProfileHome(agendHome, "antigravity", "work");
    mkdirSync(folder, { recursive: true, mode: 0o700 }); put(folder, login({ ...A, ends: NOW }));
    const be = new AntigravityBackend(instanceDir, join(dir, "home"), agendHome);
    const cfg = { workingDirectory: work, instanceDir, instanceName: "dev-t1", displayName: "Dev", mcpServers: {}, backendOptions: { credential_profile: "work" } } as never;
    const start = () => { be.writeConfig(cfg); be.buildCommand(cfg); return { warning: be.consumeLaunchWarning(), notes: be.consumeQuietLaunchNotes() }; };
    start();
    renew(login({ email: agent.email, refresh: agent.refresh, ends: NOW + HOUR }), join(instanceDir, "agy-home"));
    return { first: start(), second: start() };
  };

  it("a renewed login: a log note, nothing in the chat, and nothing on the next start", () => {
    const { first, second } = launch(A);
    expect(first.warning).toBeNull();
    expect(first.notes.filter(n => n.includes("renewed its login while Dev was running"))).toHaveLength(1);
    expect(second.warning).toBeNull();
    expect(second.notes.join()).not.toContain("renewed its login");
  });

  it("another account: one message in the chat, naming no address, path or token", () => {
    const { first, second } = launch(B);
    expect(first.warning).toContain("Dev was signed in to a different Antigravity account");
    expect(second.warning).toBeNull();
    for (const text of [first.warning!, ...warned]) expect(text).not.toMatch(/fake-|example\.invalid/);
    expect(first.warning).not.toContain(dir);
  });
});
