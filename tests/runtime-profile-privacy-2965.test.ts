import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, existsSync, readdirSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
const f = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), execFileSync: f.exec }));
import { RuntimeClientStore } from "../src/runtime-client-store.js";
import { protectRuntimeProfileDirectorySync } from "../src/runtime-pane-private.js";
const homes: string[] = []; const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
function scratch() { const p = mkdtempSync(join(tmpdir(), "agend-profile-privacy-2965-")); homes.push(p); return p; }
beforeEach(() => { f.exec.mockReset(); Object.defineProperty(process, "platform", { value: "win32", configurable: true }); });
afterEach(() => { Object.defineProperty(process, "platform", platform); for (const p of homes.splice(0)) rmSync(p, { recursive: true, force: true }); });
it("refuses a shared custom profile before reading its credential or even malformed job JSON", () => {
  const p = scratch(); writeFileSync(join(p, "jobs.json"), "invalid JSON"); writeFileSync(join(p, "unrelated.txt"), "leave me alone"); const mode = statSync(p).mode;
  f.exec.mockImplementation(() => { throw Error("modeled broad ACL"); });
  expect(() => new RuntimeClientStore(p)).toThrow(/profile.*privacy|private.*profile/i);
  expect(f.exec).toHaveBeenCalledOnce(); expect(readFileSync(join(p, "unrelated.txt"), "utf8")).toBe("leave me alone"); expect(statSync(p).mode).toBe(mode);
});
it("a proven private custom profile remains usable with one bounded fixed-script check before state access", () => {
  const p = scratch(), store = new RuntimeClientStore(p);
  store.saveCredentials({ server: "http://127.0.0.1", machineId: "12345678-1234-4234-8234-123456789012", credential: "a".repeat(64), name: "fixture" });
  expect(store.credentials()?.name).toBe("fixture"); expect(f.exec).toHaveBeenCalledOnce();
  const [exe, args, opts] = f.exec.mock.calls[0]!;
  expect(exe).toContain("WindowsPowerShell"); expect(args).toEqual(expect.arrayContaining(["-File", expect.stringContaining("runtime-pane-private.ps1"), "-Directory", p, "-RuntimeProfile"]));
  expect(opts).toMatchObject({ timeout: 30000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); expect(opts.shell).not.toBe(true);
});
it("a directory swapped during the privacy check is not used", () => {
  const p = scratch(), old = p + "-old"; homes.push(old); const before = statSync(p);
  f.exec.mockImplementation(() => { renameSync(p, old); mkdirSync(p); });
  expect(() => new RuntimeClientStore(p)).toThrow(/changed|privacy/i); expect(statSync(p).ino).not.toBe(before.ino);
});
it("new directories are created by the Windows ACL gate, before any state file", () => {
  const p = join(scratch(), "new"); f.exec.mockImplementation(() => { expect(existsSync(p)).toBe(false); mkdirSync(p, { mode: 0o700 }); });
  new RuntimeClientStore(p); expect(f.exec).toHaveBeenCalledOnce(); expect(readdirSync(p)).toEqual([]);
});

it("an existing file or symlink is refused before invoking the ACL gate", () => {
  const p = join(scratch(), "file"); writeFileSync(p, "untouched");
  expect(() => new RuntimeClientStore(p)).toThrow(/real directory/i);
  expect(f.exec).not.toHaveBeenCalled(); expect(readFileSync(p, "utf8")).toBe("untouched");
  const link = join(scratch(), "linked"); symlinkSync(scratch(), link, "dir");
  expect(() => new RuntimeClientStore(link)).toThrow(/real directory/i); expect(f.exec).not.toHaveBeenCalled();
});
it("the check cannot expose PowerShell diagnostics or continue when its result is missing", () => {
  const p = scratch(); f.exec.mockImplementation(() => { throw Error("private child diagnostic"); });
  let message = ""; try { new RuntimeClientStore(p); } catch (error) { message = (error as Error).message; }
  expect(message).toMatch(/bounded check|dedicated directory/); expect(message).not.toContain("private child diagnostic");
  f.exec.mockReset(); const absent = join(p, "missing");
  expect(() => new RuntimeClientStore(absent)).toThrow(); expect(existsSync(absent)).toBe(false);
});

it("names the blocked ancestor and the ACL rights without forwarding child stderr", () => {
  const ancestor = scratch();
  const profile = join(ancestor, "missing", "profile");
  const mask = 0x40 | 0x40000;
  f.exec.mockImplementation(() => {
    throw Object.assign(Error("child failure"), {
      status: 1,
      stdout: Buffer.from(`AGEND_RUNTIME_ANCESTOR_ACL 2 ${mask} ${Buffer.from("FIXTURE\\CodexSandboxUsers").toString("base64")}\r\n`),
      stderr: Buffer.from("private child diagnostic"),
    });
  });
  let message = "";
  try { new RuntimeClientStore(profile); } catch (error) { message = (error as Error).message; }
  expect(message).toContain(`"${ancestor}"`);
  expect(message).toContain("DeleteChild (DC), WriteDac (WDAC)");
  expect(message).toContain("FIXTURE\\CodexSandboxUsers");
  expect(message).toContain("請使用 --profile");
  expect(message).not.toContain("private child diagnostic");
  expect(existsSync(profile)).toBe(false);
});

it.each(["AGEND_RUNTIME_ANCESTOR_ACL 9999 64", "AGEND_RUNTIME_ANCESTOR_ACL 0 4", "AGEND_RUNTIME_ANCESTOR_ACL 0 64\r\nextra output", "AGEND_RUNTIME_PROFILE_PRINCIPAL eAo="])(
  "uses the bounded generic error for invalid diagnostic %j",
  (stdout) => {
    f.exec.mockImplementation(() => {
      throw Object.assign(Error("child failure"), { status: 1, stdout: Buffer.from(stdout) });
    });
    expect(() => new RuntimeClientStore(scratch())).toThrow(/within the bounded check/);
  },
);


it("passes the same normalized path to the child for a missing profile with a trailing separator", () => {
  const ancestor = scratch();
  const profile = join(ancestor, "missing", "profile");
  f.exec.mockImplementation((_exe, args: string[]) => {
    expect(args[args.indexOf("-Directory") + 1]).toBe(profile);
    throw Object.assign(Error("expected refusal"), {
      status: 1, stdout: Buffer.from("AGEND_RUNTIME_ANCESTOR_ACL 2 64\r\n"),
    });
  });
  expect(() => protectRuntimeProfileDirectorySync(profile + sep)).toThrow(`Windows ACL at "${ancestor}"`);
});

it("keeps the generic error for a valid diagnostic line with the wrong exit status", () => {
  f.exec.mockImplementation(() => {
    throw Object.assign(Error("child failure"), {
      status: 2, stdout: Buffer.from("AGEND_RUNTIME_ANCESTOR_ACL 0 64\r\n"),
    });
  });
  expect(() => new RuntimeClientStore(scratch())).toThrow(/within the bounded check/);
});

it("keeps an unresolved profile principal readable as a SID", () => {
  const sid = "S-1-15-3-10001-10002-10003";
  f.exec.mockImplementation(() => {
    throw Object.assign(Error("fixture refusal"), {
      status: 1, stdout: Buffer.from(`AGEND_RUNTIME_PROFILE_PRINCIPAL ${Buffer.from(sid).toString("base64")}\r\n`),
    });
  });
  expect(() => protectRuntimeProfileDirectorySync(scratch())).toThrow(`Windows 帳號「${sid}」`);
});
