import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enrollTarget, localEnrollment } from "../src/linux-runtime-enrollment.js";
import { installedWorker } from "../src/linux-runtime-binding.js";
import { serviceCommand, type LinuxServiceEnv } from "../src/linux-runtime-service.js";
import { RUNTIME_CLAIM_PATH, RUNTIME_PAIR_PATH, runtimeClaimFingerprint } from "../src/runtime-protocol.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function setup() {
  const home = mkdtempSync(join(tmpdir(), "agend-enroll-"));
  dirs.push(home);
  const bundle = Buffer.from("fixture"), profile = randomBytes(16).toString("hex");
  const folder = join(home, ".agend-linux-runtime", profile);
  const file = join(folder, "linux-enrollment.json");
  const state = { active: "inactive", unit: "disabled" };
  const manage = vi.fn((...args: string[]) => {
    if (args[1] === "--property=FragmentPath") return join(home, ".config/systemd/user", args[3]);
    if (args[1] === "--property=ActiveState") return state.active;
    if (args[1] === "--property=UnitFileState") return state.unit;
    return "";
  });
  const env: LinuxServiceEnv = { home, bundle, node: process.execPath, manage,
    host: { platform:"linux", arch:"x64", osRelease:'ID=ubuntu\nVERSION_ID="24.04"', node:"22.14.0",
      glibc:"2.39", kernel:"6.8.0", uid:process.getuid!(), systemd:true, userManager:true, freeBytes:5_000_000 } };
  await serviceCommand(env, "install", profile, createHash("sha256").update(bundle).digest("hex"));
  const executable = join(home, "fixture"), account = join(home, "account");
  writeFileSync(executable, "fixture", { mode: 0o700 });
  mkdirSync(account, { mode: 0o700 });
  const roots: { id: string; path: string; writable: boolean }[] = [];
  const input = { origin:"https://example.test", name:"Build", code:"1234-abcd-9876", acceptExecution:true,
    accounts:[{ backend:"codex", name:"work", executable, profile:account, writable:false }], roots };
  const machineId = randomUUID(), credential = randomBytes(32).toString("hex");
  const pending = { status:"pending", machineId, claimSecret:randomBytes(32).toString("hex"), expiresAt:Date.now()+60000 };
  const approved = { status:"approved", machineId, credential };
  const notify = vi.fn();
  const send = vi.fn(async (url: URL, _body: object) => url.pathname === RUNTIME_PAIR_PATH
    ? {status:201, body:pending} : {status:200, body:approved});
  const run = () => enrollTarget(env, profile, input, notify, send);
  return { env, state, folder, file, input, send, notify, pending, approved, run, manage };
}

describe.skipIf(process.platform !== "linux" || !process.getuid?.())("explicit standalone Linux enrollment", () => {
  it("keeps the default binding dormant and stores only the final grant without starting the service", async () => {
    expect(installedWorker).toBeUndefined();
    const { run, send, input, notify, approved, pending, folder, file, manage } = await setup();
    await expect(run()).resolves.toEqual({ ok:true, paired:true, enabled:false });
    expect(send.mock.calls).toEqual([
      [new URL(RUNTIME_PAIR_PATH,input.origin), { platform:"linux", environment:"native", code:input.code, name:input.name }],
      [new URL(RUNTIME_CLAIM_PATH,input.origin), { platform:"linux", machineId:approved.machineId, claimSecret:pending.claimSecret }],
    ]);
    expect(notify.mock.calls).toEqual([[{ status:"pending", expiresAt:pending.expiresAt,
      fingerprint:runtimeClaimFingerprint(pending.claimSecret) }]]);
    expect(manage.mock.calls.some(([cmd]) => cmd === "enable")).toBe(false);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    for (const value of [input.code,pending.claimSecret]) expect(readFileSync(file,"utf8")).not.toContain(value);
    expect(localEnrollment.read(folder)?.credential).toBe(approved.credential);
    await expect(run()).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
    chmodSync(file,0o644);
    expect(() => localEnrollment.read(folder)).toThrow();
    localEnrollment.disconnect(folder);
    expect(localEnrollment.read(folder)).toBeUndefined();
  });
  it.each([0o775, 0o777])("rejects a shared writable project root before pairing (mode %i)", async mode => {
    const { env, input, run, send, file } = await setup();
    const project = join(env.home, "project");
    mkdirSync(project);
    chmodSync(project, mode); // Explicit chmod avoids masking the bits under a restrictive umask.
    input.roots.push({ id: "project", path: project, writable: false });
    await expect(run()).rejects.toThrow("enrollment-failed");
    expect(send).not.toHaveBeenCalled();
    expect(existsSync(file)).toBe(false);

    chmodSync(project, 0o755);
    await expect(run()).resolves.toMatchObject({ paired: true });
  });

  it("requires a private profile folder for both enrollment and reading an existing grant", async () => {
    const { folder, run, send, file, approved } = await setup();
    chmodSync(folder, 0o755);
    await expect(run()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(existsSync(file)).toBe(false);

    chmodSync(folder, 0o700);
    await run();
    expect(localEnrollment.read(folder)?.credential).toBe(approved.credential);
    chmodSync(folder, 0o755);
    expect(() => localEnrollment.read(folder)).toThrow("enrollment-failed");
  });

  it("rejects unsafe or unapproved local inputs before contacting the server", async () => {
    const { input, run, send, env, state } = await setup();
    for (const origin of ["http://example.test","https://user@example.test","https://example.test/path"]) {
      input.origin = origin;
      await expect(run()).rejects.toThrow();
    }
    input.origin = "https://example.test";
    input.acceptExecution = false;
    await expect(run()).rejects.toThrow();
    input.acceptExecution = true;
    state.unit = "enabled";
    await expect(run()).rejects.toThrow();
    state.unit = "disabled";
    state.active = "activating";
    await expect(run()).rejects.toThrow();
    state.active = "inactive";
    input.accounts[0].name = "../bad";
    await expect(run()).rejects.toThrow();
    input.accounts[0].name = "work";
    env.host.uid = 0;
    await expect(run()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it.each(["wrong-machine","expired","redirect","denied","started"])("leaves no binding or lock on %s", async reason => {
    const { run, approved, pending, send, state, notify, file, folder } = await setup();
    if (reason === "wrong-machine") approved.machineId = randomUUID();
    if (reason === "expired") pending.expiresAt = Date.now()-1;
    if (reason === "redirect") send.mockResolvedValueOnce({status:302, body:pending});
    if (reason === "denied") approved.status = "denied";
    if (reason === "started") notify.mockImplementation(() => { state.active = "active"; });
    await expect(run()).rejects.toThrow();
    expect(existsSync(file)).toBe(false);
    expect(existsSync(folder+".lock")).toBe(false);
  });
});
