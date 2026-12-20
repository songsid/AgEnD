import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stageLinuxUpdate, type LinuxUpdateHost } from "../src/linux-runtime-update.js";

const homes: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const profile = "a".repeat(32), file = "agend-runtime.mjs";
const version = "2.5.0-alpha.10", origin = "https://paired.invalid";
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const marker = "// agend-runtime linux x64 " + version + "\n";
const code = Buffer.from(marker + 'throw Error("must never launch");\n');
function fixture(bytes = code) {
  const home = mkdtempSync(join(tmpdir(), "stage-5285-"));
  homes.push(home);
  const root = join(home, ".agend-linux-runtime"), dir = join(root, profile);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const bundle = Buffer.from("old");
  writeFileSync(join(dir, file), bundle, { mode: 0o600 });
  const pair = { origin, machineId: "12345678-1234-4321-abcd-123456789012", revision: "one" };
  const target = { version, sha256: sha(bytes) };
  const manifest = { ...target, platform: "linux", arch: "x64", bytes: bytes.length, file };
  const confirm = vi.fn(async () => true), manage = vi.fn(), run = vi.fn();
  const host: LinuxUpdateHost = {
    profile, version: "2.5.0-alpha.9", pairing: () => pair, confirmLocally: confirm,
    service: { home, bundle, node: process.execPath, manage, worker: { ready: () => true, run, disconnect: vi.fn() },
      host: { platform: "linux", arch: "x64", node: "22.14.0", glibc: "2.35", uid: statSync(home).uid,
        kernel: "6.8", osRelease: "ID=ubuntu\nVERSION_ID=24.04", systemd: true, userManager: true, freeBytes: 1e9 } },
  };
  const fetcher = vi.fn(async (url: string, _options: RequestInit) => url.endsWith(".json") ? Response.json(manifest) : new Response(new Uint8Array(bytes)));
  vi.stubGlobal("fetch", fetcher);
  const stage = (request: unknown = target) => stageLinuxUpdate(host, request);
  const unchanged = () => {
    expect(readdirSync(dir)).toEqual([file]);
    expect(readFileSync(join(dir, file))).toEqual(bundle);
    expect(manage).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  };
  return { host, stage, unchanged, confirm, target, pair, fetcher, manifest, root, dir, run, manage };
}

describe("dormant Linux target staging (#5285)", () => {
  it("requires the paired worker and never accepts dashboard self-approval", async () => {
    const r = fixture();
    await expect(r.stage({ ...r.target, approved: true })).rejects.toThrow();
    expect(r.confirm).not.toHaveBeenCalled();
    r.confirm.mockResolvedValue(false);
    await expect(r.stage()).rejects.toThrow();
    expect(r.confirm).toHaveBeenCalledOnce();
    r.host.service.worker = undefined;
    r.confirm.mockResolvedValue(true);
    await expect(r.stage()).rejects.toThrow();
    expect(r.confirm).toHaveBeenCalledOnce();
    expect(r.fetcher).not.toHaveBeenCalled();
    r.unchanged();
  });

  it.each(["linux", "wsl2"])("only stages the approved code under the private %s profile", async env => {
    const r = fixture();
    if (env === "wsl2") r.host.service.host.kernel = "5.15-microsoft-standard-WSL2";
    const staged = await r.stage();
    expect(r.confirm).toHaveBeenCalledWith(expect.objectContaining({ ...r.pair, profile, next: r.target,
      current: { version: r.host.version, sha256: sha(r.host.service.bundle) } }));
    expect(r.fetcher.mock.calls.map(([url]) => url)).toEqual(["bundle-manifest.json", file].map(name =>
      origin + "/runtime/v1/bundle/linux-x64/" + name));
    for (const args of r.fetcher.mock.calls) expect(args[1]).toMatchObject({ redirect: "error", credentials: "omit" });
    expect(staged.path.startsWith(join(r.dir, ".stage-"))).toBe(true);
    expect(readFileSync(staged.path)).toEqual(code);
    expect(statSync(staged.path).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(r.dir, file), "utf8")).toBe("old");
    expect(existsSync(join(r.root, profile + ".lock"))).toBe(false);
    expect(r.run).not.toHaveBeenCalled();
    expect(r.manage).not.toHaveBeenCalled();
  });

  it.each(["2.5.0-alpha.8", "2.4.99", "2.5.0-alpha.01", "v3.0.0", "bad"])("refuses %s before consent", async v => {
    const r = fixture();
    await expect(r.stage({ ...r.target, version: v })).rejects.toThrow();
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.fetcher).not.toHaveBeenCalled();
  });

  it.each([{ platform: "win32" }, { arch: "arm64" }, { file: "../evil" }, { version: "3.0.0" },
    { bytes: 0 }, { bytes: 8388609 }, { sha256: "a".repeat(64) }, { extra: true }])("refuses manifest mismatch %j", async delta => {
    const r = fixture();
    Object.assign(r.manifest, delta);
    await expect(r.stage()).rejects.toThrow();
    expect(r.fetcher).toHaveBeenCalledOnce();
    r.unchanged();
  });

  it.each(["http://paired.invalid", origin + "/path", "https://user@paired.invalid"])("refuses origin %s", async value => {
    const r = fixture();
    r.pair.origin = value;
    await expect(r.stage()).rejects.toThrow();
    expect(r.fetcher).not.toHaveBeenCalled();
  });

  it.each(["profile", "worker", "installed", "version"])("loses approval on a changed %s", async kind => {
    const r = fixture();
    r.confirm.mockImplementation(async () => {
      if (kind === "profile") r.host.profile = "b".repeat(32);
      if (kind === "worker") r.host.service.worker = undefined;
      if (kind === "installed") writeFileSync(join(r.dir, file), "other");
      if (kind === "version") r.host.version = "2.6.0";
      return true;
    });
    await expect(r.stage()).rejects.toThrow();
    expect(r.fetcher).not.toHaveBeenCalled();
    expect(readdirSync(r.dir)).toEqual([file]);
  });

  it.each(["consent", "manifest", "code"])("rechecks binding after %s", async step => {
    const r = fixture();
    if (step === "consent") r.confirm.mockImplementation(async () => { r.pair.revision = "two"; return true; });
    else r.fetcher.mockImplementation(async url => {
      if (url.endsWith(".json")) {
        if (step === "manifest") r.pair.origin = "https://other.invalid";
        return Response.json(r.manifest);
      }
      r.pair.machineId = "22345678-1234-4321-abcd-123456789012";
      return new Response(new Uint8Array(code));
    });
    await expect(r.stage()).rejects.toThrow();
    expect(r.fetcher).toHaveBeenCalledTimes(["consent","manifest","code"].indexOf(step));
    r.unchanged();
  });

  it("refuses a different module digest even with the approved marker and byte count", async () => {
    const r = fixture();
    const altered = code.toString("utf8").replace("never", "still");
    expect(altered.startsWith(marker)).toBe(true);
    expect(Buffer.byteLength(altered)).toBe(r.manifest.bytes);
    expect(sha(Buffer.from(altered))).not.toBe(r.target.sha256);
    r.fetcher.mockResolvedValueOnce(Response.json(r.manifest)).mockResolvedValueOnce(new Response(altered));
    await expect(r.stage()).rejects.toThrow("update-refused");
    expect(r.fetcher).toHaveBeenCalledTimes(2);
    r.unchanged(); // The profile contains only the original entry, no staging directory.
  });

  it.each(["redirect", "size", "short", "tamper", "compressed"])("rejects %s during transfer", async kind => {
    const r = fixture();
    r.fetcher.mockResolvedValueOnce(Response.json(r.manifest)).mockResolvedValueOnce(
      kind === "redirect" ? Response.redirect("https://other.invalid") :
      new Response("x".repeat(code.length + (kind === "size" ? 1 : kind === "short" ? -1 : 0)),
        { headers: kind === "compressed" ? { "content-encoding": "gzip" } : {} }));
    await expect(r.stage()).rejects.toThrow();
    r.unchanged();
  });

  it.each(["// agend-runtime linux x64 2.4.0\nold", "PK\x03\x04", marker, marker + "x\0"])("rejects wrong code identity %#", async text => {
    const r = fixture(Buffer.from(text));
    await expect(r.stage()).rejects.toThrow();
    r.unchanged();
  });

  it.each(["busy", "changed", "public", "symlink"])("preserves local state on %s", async kind => {
    const r = fixture();
    if (kind === "busy") mkdirSync(join(r.root, profile + ".lock"));
    if (kind === "changed") r.host.service.bundle = Buffer.from("different");
    if (kind === "public") chmodSync(r.dir, 0o755);
    if (kind === "symlink") {
      symlinkSync(r.host.service.home, r.host.service.home + "/alias");
      r.host.service.home += "/alias";
    }
    await expect(r.stage()).rejects.toThrow();
    r.unchanged();
  });
});
