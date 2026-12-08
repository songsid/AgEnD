/**
 * S-334 (Fable): Go back restores web sign-ins from before the update, but never one withdrawn since: restored =
 * snapshot ∩ current by id; the revocation epoch only moves up; anything unsure fails closed (everyone signs in again).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keepWithdrawnWebSignins } from "../src/update-restore-web-signin.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function rig() {
  const root = mkdtempSync(join(tmpdir(), "s334-")); dirs.push(root);
  const home = join(root, "home"), aside = join(root, "replaced");
  mkdirSync(home); mkdirSync(aside);
  return { home, aside };
}
const put = (dir: string, file: string, body: unknown) => writeFileSync(join(dir, file), typeof body === "string" ? body : JSON.stringify(body));
const get = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));
const sess = (...ids: string[]) => ({ version: 1, sessions: ids.map(idHash => ({ idHash, handle: `h-${idHash}`, label: idHash })) });
const devs = (...ids: string[]) => ({ version: 1, devices: ids.map(idHash => ({ idHash, expires: 9e15 })) });
const auths = (...ids: string[]) => ({ v: 1, authorizations: ids.map(handle => ({ handle })) });

describe("S-334: a restore never brings back a withdrawn web sign-in", () => {
  it("a session revoked after the update is not restored; one signed in after it is gone; an untouched one survives", () => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", sess("kept", "revoked"));          // the snapshot's copy, as the restore put it back
    put(aside, "web-sessions.json", sess("kept", "after-update"));    // current: "revoked" was withdrawn, "after-update" is new
    const r = keepWithdrawnWebSignins(home, aside);
    expect(get(home, "web-sessions.json").sessions.map((s: { idHash: string }) => s.idHash)).toEqual(["kept"]);
    expect(r.kept["web-sessions.json"]).toEqual({ restored: 2, kept: 1 });
    expect(r.failedClosed).toBeUndefined();
  });

  it("devices and authorizations follow the same rule, each by its own id", () => {
    const { home, aside } = rig();
    put(home, "web-devices.json", devs("laptop", "phone")); put(aside, "web-devices.json", devs("phone", "new"));
    put(home, "web-authorizations.json", auths("a1", "a2")); put(aside, "web-authorizations.json", auths("a2"));
    keepWithdrawnWebSignins(home, aside);
    expect(get(home, "web-devices.json").devices.map((d: { idHash: string }) => d.idHash)).toEqual(["phone"]);
    expect(get(home, "web-authorizations.json").authorizations.map((a: { handle: string }) => a.handle)).toEqual(["a2"]);
  });

  it("only removes entries from the snapshot's copy: its shape and fields stay, nothing of the newer file is written in", () => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", { version: 1, sessions: [{ idHash: "x", label: "old" }, { idHash: "y", label: "old" }] });
    put(aside, "web-sessions.json", { version: 1, extra: "new-shape", sessions: [{ idHash: "x", label: "new", newField: 1 }] });
    keepWithdrawnWebSignins(home, aside);
    expect(get(home, "web-sessions.json")).toEqual({ version: 1, sessions: [{ idHash: "x", label: "old" }] });
  });

  it("nothing withdrawn: the restored file is left byte for byte", () => {
    const { home, aside } = rig();
    const text = JSON.stringify(sess("a", "b"));
    put(home, "web-sessions.json", text); put(aside, "web-sessions.json", sess("a", "b", "c"));
    keepWithdrawnWebSignins(home, aside);
    expect(readFileSync(join(home, "web-sessions.json"), "utf8")).toBe(text);
  });

  it("a current file that is missing means all its entries were withdrawn", () => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", sess("a"));
    keepWithdrawnWebSignins(home, aside);
    expect(get(home, "web-sessions.json").sessions).toEqual([]);
  });

  it.each([
    ["unparseable", "{not json"],
    ["an unknown shape", JSON.stringify({ version: 2, sessions: [] })],
    ["an entry without its id", JSON.stringify({ version: 1, sessions: [{ handle: "h" }] })],
  ])("a current file with %s: fail closed — no session, device or authorization is kept (everyone signs in again)", (_what, body) => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", sess("a")); put(home, "web-devices.json", devs("d")); put(home, "web-authorizations.json", auths("z"));
    put(aside, "web-sessions.json", body); put(aside, "web-devices.json", devs("d")); put(aside, "web-authorizations.json", auths("z"));
    const r = keepWithdrawnWebSignins(home, aside);
    for (const f of ["web-sessions.json", "web-devices.json", "web-authorizations.json"]) expect(existsSync(join(home, f))).toBe(false);
    expect(r.failedClosed).toMatch(/web-sessions\.json/);
  });

  it("an unreadable current file (not ENOENT): fail closed, never the plain snapshot", () => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", sess("a")); put(home, "web-devices.json", devs("d"));
    mkdirSync(join(aside, "web-devices.json"));                       // EISDIR on read
    put(aside, "web-sessions.json", sess("a"));
    const r = keepWithdrawnWebSignins(home, aside);
    expect(existsSync(join(home, "web-sessions.json"))).toBe(false);
    expect(existsSync(join(home, "web-devices.json"))).toBe(false);
    expect(r.failedClosed).toMatch(/web-devices\.json can't be read/);
  });

  it("a damaged restored (snapshot) file also fails closed", () => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", "garbage"); put(home, "web-devices.json", devs("d"));
    put(aside, "web-sessions.json", sess("a")); put(aside, "web-devices.json", devs("d"));
    keepWithdrawnWebSignins(home, aside);
    expect(existsSync(join(home, "web-devices.json"))).toBe(false);
  });

  it("the revocation epoch only moves up; the snapshot's switch positions stay", () => {
    const { home, aside } = rig();
    put(home, "web-authority.json", { v: 1, epoch: 3, enabled: true, loopback_only: false });
    put(aside, "web-authority.json", { v: 1, epoch: 5, enabled: false, loopback_only: true, quick_link: true });
    const r = keepWithdrawnWebSignins(home, aside);
    expect(get(home, "web-authority.json")).toEqual({ v: 1, epoch: 5, enabled: true, loopback_only: false });
    expect(r.epoch).toEqual({ from: 3, to: 5 });

    const b = rig();
    const text = JSON.stringify({ v: 1, epoch: 7, enabled: true, loopback_only: false }) + "\n";
    put(b.home, "web-authority.json", text); put(b.aside, "web-authority.json", { v: 1, epoch: 4, enabled: true, loopback_only: false });
    keepWithdrawnWebSignins(b.home, b.aside);
    expect(readFileSync(join(b.home, "web-authority.json"), "utf8")).toBe(text);
  });

  it("an unreadable current web-authority.json: no session, device or authorization is kept", () => {
    const { home, aside } = rig();
    put(home, "web-authority.json", { v: 1, epoch: 1, enabled: true, loopback_only: false });
    put(home, "web-sessions.json", sess("a")); put(aside, "web-sessions.json", sess("a"));
    put(aside, "web-authority.json", { v: 1, epoch: "x" });
    const r = keepWithdrawnWebSignins(home, aside);
    expect(existsSync(join(home, "web-sessions.json"))).toBe(false);
    expect(r.failedClosed).toMatch(/web-authority/);
  });

  it("idempotent: run again on its own output (a crash replay), it changes nothing", () => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", sess("a", "b")); put(aside, "web-sessions.json", sess("a"));
    put(home, "web-authority.json", { v: 1, epoch: 1, enabled: true, loopback_only: false });
    put(aside, "web-authority.json", { v: 1, epoch: 2, enabled: true, loopback_only: false });
    keepWithdrawnWebSignins(home, aside);
    const once = [readFileSync(join(home, "web-sessions.json"), "utf8"), readFileSync(join(home, "web-authority.json"), "utf8")];
    keepWithdrawnWebSignins(home, aside);
    expect([readFileSync(join(home, "web-sessions.json"), "utf8"), readFileSync(join(home, "web-authority.json"), "utf8")]).toEqual(once);
  });

  it("a write that fails throws (the restore's retry replays the step) and leaves no partial file", () => {
    const { home, aside } = rig();
    put(home, "web-sessions.json", sess("a", "b")); put(aside, "web-sessions.json", sess("a"));
    expect(() => keepWithdrawnWebSignins(home, aside, () => { throw new Error("EROFS"); })).toThrow("EROFS");
  });
});

describe("S-334 through the real restore (restoreHome)", () => {
  it("a lost laptop revoked after the update stays signed out after the restore; the other pre-update session stays", async () => {
    const { takeSnapshot } = await import("../src/update-snapshot.js");
    const { restoreHome, RESTORE_LOG } = await import("../src/update-restore.js");
    const gone = { proveWritersGone: () => ({ ok: true as const }) };
    const root = mkdtempSync(join(tmpdir(), "s334-e2e-")); dirs.push(root);
    const home = join(root, "home"), attempt = join(root, "attempt");
    mkdirSync(home); mkdirSync(attempt);
    writeFileSync(join(home, "fleet.yaml"), "version: old\n");
    put(home, "web-sessions.json", sess("desk", "laptop"));
    put(home, "web-authority.json", { v: 1, epoch: 2, enabled: true, loopback_only: false });
    const snap = takeSnapshot(home, attempt, gone);
    if (!snap.ok) throw new Error(snap.reason);
    // On the new version: the laptop is revoked (epoch moves), and this browser signs in.
    put(home, "web-sessions.json", sess("desk", "this-browser"));
    put(home, "web-authority.json", { v: 1, epoch: 3, enabled: true, loopback_only: false });
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(get(home, "web-sessions.json").sessions.map((s: { idHash: string }) => s.idHash)).toEqual(["desk"]);
    expect(get(home, "web-authority.json").epoch).toBe(3);
    expect(readFileSync(join(home, "fleet.yaml"), "utf8")).toBe("version: old\n");
    // A retry after the step is logged changes nothing.
    const before = readFileSync(join(home, "web-sessions.json"), "utf8");
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(readFileSync(join(home, "web-sessions.json"), "utf8")).toBe(before);
    expect(readFileSync(join(attempt, RESTORE_LOG), "utf8").match(/web-signin/g)).toHaveLength(1);
  });
});
