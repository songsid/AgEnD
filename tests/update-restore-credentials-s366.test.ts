/**
 * S-366 (Fable, after S-334): Go back never restores a channel access, a connector secret or a first-install code
 * withdrawn after the update; web.token / view.token stay as they are now; the current web-authority.json is carried
 * when the snapshot has none. Anything unsure fails closed.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONNECTOR_SECRETS_FILE, HOST_AUTHORIZED_FILE, keepWithdrawnCredentials } from "../src/update-restore-credentials.js";
import { keepWithdrawnWebSignins } from "../src/update-restore-web-signin.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function rig() {
  const root = mkdtempSync(join(tmpdir(), "s366-")); dirs.push(root);
  const home = join(root, "home"), aside = join(root, "replaced");
  mkdirSync(home); mkdirSync(aside);
  return { home, aside };
}
const put = (dir: string, rel: string, body: unknown) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), typeof body === "string" ? body : JSON.stringify(body));
};
const get = (dir: string, rel: string) => JSON.parse(readFileSync(join(dir, rel), "utf8"));
const ACCESS = "access/access.json";
const secrets = (servers: Record<string, unknown>) => ({ version: 1, servers });

describe("S-366: channel access", () => {
  it("a user removed after the update is not restored; one added after it is gone; one still allowed stays", () => {
    const { home, aside } = rig();
    put(home, ACCESS, { mode: "pairing", allowed_users: ["111", 222, "removed"] });
    put(aside, ACCESS, { mode: "pairing", allowed_users: ["111", "222", "added-later"] });
    const r = keepWithdrawnCredentials(home, aside);
    expect(get(home, ACCESS)).toEqual({ mode: "pairing", allowed_users: ["111", 222] });
    expect(r.access[ACCESS]).toEqual({ restored: 3, kept: 2, mode: "pairing" });
    expect(r.failedClosed).toEqual([]);
  });

  it("the mode only becomes stricter: locked since stays locked; a looser current mode doesn't loosen the snapshot's", () => {
    const { home, aside } = rig();
    put(home, ACCESS, { mode: "open", allowed_users: ["1"] }); put(aside, ACCESS, { mode: "locked", allowed_users: ["1"] });
    put(home, "instances/w/access.json", { mode: "locked", allowed_users: ["1"] }); put(aside, "instances/w/access.json", { mode: "open", allowed_users: ["1"] });
    put(home, "instances/p/access.json", { mode: "open", allowed_users: [] }); put(aside, "instances/p/access.json", { mode: "pairing", allowed_users: [] });
    keepWithdrawnCredentials(home, aside);
    expect(get(home, ACCESS).mode).toBe("locked");
    expect(get(home, "instances/w/access.json").mode).toBe("locked");
    expect(get(home, "instances/p/access.json").mode).toBe("pairing");
  });

  it.each([
    ["A: snapshot none, current open → none (a grant since never overrides fleet.yaml)", undefined, "open", undefined],
    ["B: snapshot open, current none (the override removed) → none", "open", undefined, undefined],
    ["C: snapshot none, current pairing → none", undefined, "pairing", undefined],
    ["snapshot none, current locked → locked", undefined, "locked", "locked"],
    ["snapshot locked, current none → locked", "locked", undefined, "locked"],
    ["snapshot pairing, current none → none", "pairing", undefined, undefined],
    ["neither → none", undefined, undefined, undefined],
  ] as const)("Fable #5001 F1: an absent mode follows fleet.yaml, never the loosest (%s)", (_n, before, now, kept) => {
    const { home, aside } = rig();
    put(home, ACCESS, { ...(before ? { mode: before } : {}), allowed_users: ["1"] });
    put(aside, ACCESS, { ...(now ? { mode: now } : {}), allowed_users: ["1"] });
    keepWithdrawnCredentials(home, aside);
    const after = get(home, ACCESS);
    expect(after.mode).toBe(kept);
    expect("mode" in after).toBe(kept !== undefined);
    expect(after.allowed_users).toEqual(["1"]);
  });

  it("each instance's own file by the same rule; a missing current file allows no one", () => {
    const { home, aside } = rig();
    put(home, "instances/a/access.json", { allowed_users: ["x", "y"] }); put(aside, "instances/a/access.json", { allowed_users: ["y"] });
    put(home, "instances/b/access.json", { mode: "pairing", allowed_users: ["z"] });     // gone since
    keepWithdrawnCredentials(home, aside);
    expect(get(home, "instances/a/access.json").allowed_users).toEqual(["y"]);
    expect(get(home, "instances/b/access.json")).toEqual({ allowed_users: [] });   // its pairing override went with it (F1)
  });

  it("nothing withdrawn: the restored file is left byte for byte", () => {
    const { home, aside } = rig();
    const text = JSON.stringify({ mode: "pairing", allowed_users: ["1", "2"] }, null, 2);
    put(home, ACCESS, text); put(aside, ACCESS, { mode: "pairing", allowed_users: ["1", "2", "3"] });
    keepWithdrawnCredentials(home, aside);
    expect(readFileSync(join(home, ACCESS), "utf8")).toBe(text);
  });

  it.each([
    ["the current file doesn't parse", (h: string, a: string) => { put(h, ACCESS, { allowed_users: ["1"] }); put(a, ACCESS, "{oops"); }],
    ["the restored file doesn't parse", (h: string, a: string) => { put(h, ACCESS, "{oops"); put(a, ACCESS, { allowed_users: ["1"] }); }],
    ["an unknown mode", (h: string, a: string) => { put(h, ACCESS, { allowed_users: ["1"] }); put(a, ACCESS, { mode: "everyone", allowed_users: ["1"] }); }],
    ["a user that isn't an id", (h: string, a: string) => { put(h, ACCESS, { allowed_users: ["1"] }); put(a, ACCESS, { allowed_users: [{ id: 1 }] }); }],
  ] as const)("fail closed (%s): the restored file is removed, never kept as the snapshot had it", (_n, arrange) => {
    const { home, aside } = rig();
    arrange(home, aside);
    const r = keepWithdrawnCredentials(home, aside);
    expect(existsSync(join(home, ACCESS))).toBe(false);
    expect(r.failedClosed).toHaveLength(1);
  });
});

describe("S-366: connector secrets", () => {
  const server = (env: Record<string, string>, headers: Record<string, string> = {}, origin?: string) => ({ ...(origin ? { origin } : {}), env, headers });

  it("a secret replaced or removed since is gone; an unchanged one stays; a server removed since is gone; one added since isn't added", () => {
    const { home, aside } = rig();
    put(home, CONNECTOR_SECRETS_FILE, secrets({
      gh: server({ TOKEN: "old-token-value", KEEP: "same-value-1" }),
      web: server({}, { authorization: "Bearer same-header" }, "https://api.example"),
      gone: server({ KEY: "removed-server-key" }),
    }));
    put(aside, CONNECTOR_SECRETS_FILE, secrets({
      gh: server({ TOKEN: "rotated-token", KEEP: "same-value-1" }),
      web: server({}, { authorization: "Bearer same-header" }, "https://api.example"),
      fresh: server({ KEY: "added-after-update" }),
    }));
    const r = keepWithdrawnCredentials(home, aside);
    expect(get(home, CONNECTOR_SECRETS_FILE)).toEqual(secrets({
      gh: server({ KEEP: "same-value-1" }),
      web: server({}, { authorization: "Bearer same-header" }, "https://api.example"),
    }));
    expect(r.connectors).toEqual({ restored: 4, kept: 2 });
  });

  it("a web address moved since: its headers (bound to the old origin) are not kept", () => {
    const { home, aside } = rig();
    put(home, CONNECTOR_SECRETS_FILE, secrets({ web: server({ E: "env-same-value" }, { authorization: "Bearer h-value" }, "https://old.example") }));
    put(aside, CONNECTOR_SECRETS_FILE, secrets({ web: server({ E: "env-same-value" }, { authorization: "Bearer h-value" }, "https://new.example") }));
    keepWithdrawnCredentials(home, aside);
    expect(get(home, CONNECTOR_SECRETS_FILE).servers.web).toEqual(server({ E: "env-same-value" }, {}, "https://old.example"));
  });

  it("the current file missing: every secret was withdrawn", () => {
    const { home, aside } = rig();
    put(home, CONNECTOR_SECRETS_FILE, secrets({ gh: server({ TOKEN: "old-token-value" }) }));
    keepWithdrawnCredentials(home, aside);
    expect(get(home, CONNECTOR_SECRETS_FILE)).toEqual(secrets({}));
  });

  it("nothing withdrawn: byte for byte", () => {
    const { home, aside } = rig();
    const text = JSON.stringify(secrets({ gh: server({ TOKEN: "same-token-value" }) }));
    put(home, CONNECTOR_SECRETS_FILE, text); put(aside, CONNECTOR_SECRETS_FILE, text);
    keepWithdrawnCredentials(home, aside);
    expect(readFileSync(join(home, CONNECTOR_SECRETS_FILE), "utf8")).toBe(text);
  });

  it.each([
    ["the current file doesn't parse", "{oops"],
    ["an unknown version", JSON.stringify({ version: 2, servers: {} })],
    ["a value that isn't text", JSON.stringify(secrets({ gh: { env: { TOKEN: 5 }, headers: {} } }))],
  ])("fail closed (%s): no connector secret is restored", (_n, current) => {
    const { home, aside } = rig();
    put(home, CONNECTOR_SECRETS_FILE, secrets({ gh: server({ TOKEN: "old-token-value" }) }));
    put(aside, CONNECTOR_SECRETS_FILE, current);
    const r = keepWithdrawnCredentials(home, aside);
    expect(existsSync(join(home, CONNECTOR_SECRETS_FILE))).toBe(false);
    expect(r.failedClosed).toEqual([expect.stringContaining("connector-secrets.json")]);
  });

  it("a server named like an Object prototype key never matches by inheritance", () => {
    const { home, aside } = rig();
    put(home, CONNECTOR_SECRETS_FILE, secrets({ constructor: server({ K: "proto-key-value" }) }));
    put(aside, CONNECTOR_SECRETS_FILE, secrets({}));
    keepWithdrawnCredentials(home, aside);
    expect(get(home, CONNECTOR_SECRETS_FILE)).toEqual(secrets({}));
  });
});

describe("S-366: the host's first-install marker", () => {
  it("made since the snapshot: carried as it is, so no first-install code is offered again", () => {
    const { home, aside } = rig();
    put(aside, HOST_AUTHORIZED_FILE, "2026-12-09T00:00:00.000Z\n");
    expect(keepWithdrawnCredentials(home, aside).hostAuthorizedCarried).toBe(true);
    expect(readFileSync(join(home, HOST_AUTHORIZED_FILE), "utf8")).toBe("2026-12-09T00:00:00.000Z\n");
  });

  it("already in the snapshot: left as it is; absent from both: not made", () => {
    const { home, aside } = rig();
    put(home, HOST_AUTHORIZED_FILE, "old\n"); put(aside, HOST_AUTHORIZED_FILE, "new\n");
    keepWithdrawnCredentials(home, aside);
    expect(readFileSync(join(home, HOST_AUTHORIZED_FILE), "utf8")).toBe("old\n");
    const other = rig();
    expect(keepWithdrawnCredentials(other.home, other.aside).hostAuthorizedCarried).toBeUndefined();
    expect(existsSync(join(other.home, HOST_AUTHORIZED_FILE))).toBe(false);
  });

  it("a current marker that can't be read is still a marker (the closed side): a fresh one is written", () => {
    const { home, aside } = rig();
    mkdirSync(join(aside, HOST_AUTHORIZED_FILE));   // present, unreadable as a file
    keepWithdrawnCredentials(home, aside, undefined, () => new Date("2026-12-09T01:02:03.000Z"));
    expect(readFileSync(join(home, HOST_AUTHORIZED_FILE), "utf8")).toBe("2026-12-09T01:02:03.000Z\n");
  });
});

describe("S-366: the host's first-install marker, unsure", () => {
  it.skipIf(process.getuid?.() === 0)("the set-aside folder can't be looked into (EACCES): counted as present, a fresh marker is written", () => {
    const { home, aside } = rig();
    put(aside, HOST_AUTHORIZED_FILE, "x\n");
    chmodSync(aside, 0o000);
    try {
      expect(keepWithdrawnCredentials(home, aside, undefined, () => new Date("2026-12-09T01:02:03.000Z")).hostAuthorizedCarried).toBe(true);
    } finally { chmodSync(aside, 0o700); }
    expect(readFileSync(join(home, HOST_AUTHORIZED_FILE), "utf8")).toBe("2026-12-09T01:02:03.000Z\n");
  });
});

describe("S-366: web-authority.json absent from the snapshot (Fable #4997 note 1)", () => {
  it("the current file is carried, epoch and all", () => {
    const { home, aside } = rig();
    const current = { v: 1, epoch: 4, enabled: true, loopback_only: false };
    put(aside, "web-authority.json", current);
    expect(keepWithdrawnWebSignins(home, aside).epoch).toEqual({ from: 0, to: 4 });
    expect(get(home, "web-authority.json")).toEqual(current);
  });

  it("the current file unreadable: nothing carried, and no sign-in list kept", () => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", { version: 1, sessions: [{ idHash: "a" }] }); put(aside, "web-sessions.json", { version: 1, sessions: [{ idHash: "a" }] });
    put(aside, "web-authority.json", "{oops");
    const r = keepWithdrawnWebSignins(home, aside);
    expect(existsSync(join(home, "web-authority.json"))).toBe(false);
    expect(existsSync(join(home, "web-sessions.json"))).toBe(false);
    expect(r.failedClosed).toContain("web-authority.json");
  });
});

describe("S-366 through the real restore", () => {
  it("withdrawn access, a rotated connector secret and the host marker hold after the restore; web.token stays as rotated; a retry changes nothing", async () => {
    const { takeSnapshot } = await import("../src/update-snapshot.js");
    const { restoreHome, RESTORE_LOG } = await import("../src/update-restore.js");
    const gone = { proveWritersGone: () => ({ ok: true as const }) };
    const root = mkdtempSync(join(tmpdir(), "s366-e2e-")); dirs.push(root);
    const home = join(root, "home"), attempt = join(root, "attempt");
    mkdirSync(home); mkdirSync(attempt);
    writeFileSync(join(home, "fleet.yaml"), "version: old\n");
    put(home, ACCESS, { mode: "pairing", allowed_users: ["owner", "lost-phone"] });
    put(home, CONNECTOR_SECRETS_FILE, secrets({ gh: { env: { TOKEN: "leaked-token-value" }, headers: {} } }));
    put(home, "web.token", "token-before");
    const snap = takeSnapshot(home, attempt, gone);
    if (!snap.ok) throw new Error(snap.reason);
    // On the new version: the lost phone is removed, the token rotated, the web token rotated, a host session made.
    put(home, ACCESS, { mode: "locked", allowed_users: ["owner"] });
    put(home, CONNECTOR_SECRETS_FILE, secrets({ gh: { env: { TOKEN: "rotated-token-value" }, headers: {} } }));
    put(home, "web.token", "token-rotated");
    put(home, HOST_AUTHORIZED_FILE, "2026-12-09T00:00:00.000Z\n");
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(readFileSync(join(home, "fleet.yaml"), "utf8")).toBe("version: old\n");
    expect(get(home, ACCESS)).toEqual({ mode: "locked", allowed_users: ["owner"] });
    expect(get(home, CONNECTOR_SECRETS_FILE)).toEqual(secrets({}));
    expect(readFileSync(join(home, "web.token"), "utf8")).toBe("token-rotated");
    expect(existsSync(join(home, HOST_AUTHORIZED_FILE))).toBe(true);
    const log = readFileSync(join(attempt, RESTORE_LOG), "utf8").trim().split("\n");
    expect(log.slice(-3)).toEqual([JSON.stringify({ step: "verified" }), JSON.stringify({ step: "web-signin" }), JSON.stringify({ step: "credentials" })]);
    const before = readFileSync(join(home, ACCESS), "utf8");
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(readFileSync(join(home, ACCESS), "utf8")).toBe(before);
    expect(readFileSync(join(attempt, RESTORE_LOG), "utf8").match(/"credentials"/g)).toHaveLength(1);
  });
});
