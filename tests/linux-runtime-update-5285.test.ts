import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handoffLinuxUpdate, type LinuxSupervisor } from "../src/linux-runtime-handoff.js";
import { LinuxTurns } from "../src/linux-runtime-turns.js";
import { stageLinuxUpdate, type LinuxUpdateHost } from "../src/linux-runtime-update.js";

const homes: string[] = [];
afterEach(() => {
  vi.useRealTimers();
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

async function paired() {
  const r = fixture(), stage = await r.stage();
  const installed = join(r.dir, file), lock = r.dir + ".lock";
  const state: ReturnType<LinuxSupervisor["observe"]> = { idle: true, owner: { sha256: stage.current.sha256 } };
  const stop = vi.fn<LinuxSupervisor["stop"]>(async expected => {
    expect(state.owner).toEqual(expected);
    state.owner = "stopped";
  });
  const trial = vi.fn<LinuxSupervisor["trial"]>(async (path, attempt) => {
    expect(state.owner).toBe("stopped");
    expect(readFileSync(installed, "utf8")).toBe("old");
    expect(path).toBe(stage.path);
    state.owner = { sha256: stage.next.sha256, attempt };
    return { attempt, origin, machineId: r.pair.machineId, profile, version, sha256: stage.next.sha256,
      capabilities: ["linux", "exec", "linux-turns", "linux-check"] };
  });
  const restart = vi.fn<LinuxSupervisor["restartInstalled"]>(async sha256 => {
    expect(state.owner).toBe("stopped");
    expect(sha(readFileSync(installed))).toBe(sha256);
    state.owner = { sha256 };
  });
  const promote = vi.fn<LinuxSupervisor["promote"]>(async expected => {
    expect(state.owner).toEqual(expected);
    expect(sha(readFileSync(installed))).toBe(expected.sha256);
    state.owner = { sha256: expected.sha256 };
  });
  const supervisor = { observe: () => state, stop, trial, promote, restartInstalled: restart };
  const update = () => handoffLinuxUpdate(r.host, supervisor, stage);
  const recover = () => handoffLinuxUpdate(r.host, supervisor);
  return { ...r, stage, installed, lock, state, stop, trial, promote, restart, supervisor, update, recover };
}

async function ready() {
  const r = await paired();
  const turns = new LinuxTurns(r.dir, r.pair.machineId);
  turns.connect(r.pair.machineId, 1);
  turns.reconcile(1, []);
  const start = () => turns.start(1, { requestId: randomUUID(), agentId: randomUUID() }, async () => "completed");
  return { ...r, turns, start };
}

describe.runIf(process.platform === "linux")("target handoff (#5285)", () => {
  it("updates a freshly paired target before its first turn journal opens", async () => {
    const r = await paired();
    expect(readdirSync(r.dir).some(name => name.endsWith(".sqlite"))).toBe(false);
    await expect(r.update()).resolves.toBe("updated");
    expect(r.promote).toHaveBeenCalledTimes(1);
    expect(existsSync(r.lock)).toBe(false);
  });

  it("commits only after a fresh trial, fencing other handoffs, dispatch and approval replay", async () => {
    const r = await ready(), hello = r.trial.getMockImplementation()!;
    r.trial.mockImplementationOnce(async (...args) => {
      expect(existsSync(r.lock)).toBe(true);
      expect(() => r.start()).toThrow();
      await expect(r.recover()).rejects.toThrow();
      return hello(...args);
    });
    await expect(handoffLinuxUpdate(r.host, r.supervisor, { ...r.stage })).rejects.toThrow();
    await expect(r.update()).resolves.toBe("updated");
    expect(readFileSync(r.installed)).toEqual(code);
    expect(r.stop).toHaveBeenCalledOnce();
    expect(r.promote).toHaveBeenCalledOnce();
    expect(r.trial).toHaveBeenCalledOnce();
    expect(r.restart).not.toHaveBeenCalled();
    expect(existsSync(r.lock)).toBe(false);
    await expect(r.update()).rejects.toThrow();
    r.turns.close();
  });

  it("refuses to stop for an update while a terminal survives disconnect", async () => {
    const r = await ready();
    let exit!: () => void;
    const active = r.turns.startTerminal(1, { requestId: randomUUID(), agentId: randomUUID() },
      () => new Promise(resolve => { exit = () => resolve("completed"); }));
    r.turns.disconnect(1);
    await expect(r.update()).rejects.toThrow();
    expect(r.stop).not.toHaveBeenCalled();
    exit();
    await active;
    r.turns.close();
  });

  it.each(["busy", "unknown", "other", "receipt", "staged", "binding", "installed", "locked"])("blocks %s before stop", async kind => {
    const r = await ready();
    if (kind === "busy") r.state.idle = false;
    if (kind === "unknown") r.state.owner = "unknown";
    if (kind === "other") r.state.owner = { sha256: "0".repeat(64) };
    if (kind === "receipt") await r.turns.start(1, { requestId: randomUUID(), agentId: randomUUID() }, async () => { throw Error(); }).catch(() => {});
    if (kind === "staged") writeFileSync(r.stage.path, "changed");
    if (kind === "binding") r.pair.revision = "other";
    if (kind === "installed") writeFileSync(r.installed, "changed");
    if (kind === "locked") mkdirSync(r.lock);
    await expect(r.update()).rejects.toThrow();
    expect(r.stop).not.toHaveBeenCalled();
    expect(r.trial).not.toHaveBeenCalled();
    r.turns.close();
  });

  it.each(["attempt","machineId","profile","origin","version","sha256","capabilities","timeout","abort-rejection"])("restores only the prior build for bad trial %s", async key => {
    const r = await ready(), hello = r.trial.getMockImplementation()!;
    const timed = key === "timeout" || key === "abort-rejection";
    const aborted = vi.fn();
    if (timed) vi.useFakeTimers();
    r.trial.mockImplementationOnce(async (...args) => {
      const result = await hello(...args);
      if (key === "abort-rejection") return new Promise<never>((_, reject) => {
        args[2].addEventListener("abort", () => {
          aborted();
          reject(Error("trial cancelled"));
        }, { once: true });
      });
      if (key === "timeout") return new Promise<never>(() => {});
      return { ...result, [key]: key === "capabilities" ? ["linux","exec"] : "wrong" };
    });
    const result = r.update();
    if (timed) await vi.advanceTimersByTimeAsync(30_001);
    if (key === "abort-rejection") expect(aborted).toHaveBeenCalledTimes(1);
    await expect(result).resolves.toBe("restored");
    expect(r.stop).toHaveBeenCalledTimes(2);
    expect(r.restart).toHaveBeenCalledExactlyOnceWith(r.stage.current.sha256);
    expect(readFileSync(r.installed, "utf8")).toBe("old");
    expect(existsSync(r.lock)).toBe(false);
    r.turns.close();
  });

  it("preserves the fence across interruption after stop and refuses a substituted prior build", async () => {
    const r = await ready();
    r.stop.mockImplementationOnce(async () => { r.state.owner = "stopped"; throw Error("interrupted"); });
    await expect(r.update()).rejects.toThrow("interrupted");
    expect(() => r.start()).toThrow();
    writeFileSync(r.installed, "another older build");
    await expect(r.recover()).rejects.toThrow();
    expect(r.restart).not.toHaveBeenCalled();
    writeFileSync(r.installed, "old");
    await expect(r.recover()).resolves.toBe("restored");
    expect(r.trial).not.toHaveBeenCalled();
    await expect(r.recover()).rejects.toThrow();
    expect(r.restart).toHaveBeenCalledOnce();
    await expect(r.start()).resolves.toMatchObject({ state: "completed" });
    r.turns.close();
  });

  it("requires positive stop proof for both old and trial owners", async () => {
    const r = await ready();
    r.stop.mockResolvedValueOnce(undefined);
    await expect(r.update()).rejects.toThrow();
    expect(r.trial).not.toHaveBeenCalled();
    expect(existsSync(r.lock)).toBe(true);
    await expect(r.recover()).resolves.toBe("restored");
    expect(r.restart).not.toHaveBeenCalled();
    r.turns.close();

    const t = await ready(), hello = t.trial.getMockImplementation()!;
    t.trial.mockImplementationOnce(async (...args) => {
      await hello(...args);
      t.stop.mockResolvedValueOnce(undefined);
      throw Error("trial failed");
    });
    await expect(t.update()).rejects.toThrow();
    expect(t.restart).not.toHaveBeenCalled();
    expect(existsSync(t.lock)).toBe(true);
    await expect(t.recover()).resolves.toBe("restored");
    expect(t.trial).toHaveBeenCalledOnce();
    expect(t.restart).toHaveBeenCalledExactlyOnceWith(t.stage.current.sha256);
    t.turns.close();
  });

  it.each(["changed", "revoked", "unknown"])("rechecks %s before commit", async kind => {
    const r = await ready(), hello = r.trial.getMockImplementation()!;
    r.trial.mockImplementationOnce(async (...args) => {
      const result = await hello(...args);
      if (kind === "changed") writeFileSync(r.stage.path, "edited");
      if (kind === "revoked") r.pair.revision = "new";
      if (kind === "unknown") r.state.owner = "unknown";
      return result;
    });
    await expect(r.update()).rejects.toThrow();
    expect(existsSync(r.lock)).toBe(true);
    expect(readFileSync(r.installed, "utf8")).toBe("old");
    expect(r.restart).not.toHaveBeenCalled();
    r.turns.close();
  });

  it("adopts a surviving trial after commit without starting a second process", async () => {
    const r = await ready();
    r.promote.mockRejectedValueOnce(Error("interrupted"));
    await expect(r.update()).rejects.toThrow("interrupted");
    expect(() => r.start()).toThrow();
    r.host.service.bundle = code;
    r.host.version = version;
    await expect(r.recover()).resolves.toBe("updated");
    expect(r.trial).toHaveBeenCalledOnce();
    expect(r.restart).not.toHaveBeenCalled();
    expect(r.state.owner).toEqual({ sha256: r.target.sha256 });
    r.turns.close();
  });

  it("keeps an interrupted rollback fenced until the observed prior process is confirmed", async () => {
    const r = await ready();
    r.trial.mockRejectedValueOnce(Error("trial failed"));
    r.restart.mockImplementationOnce(async () => {
      r.state.owner = "unknown";
      throw Error("interrupted");
    });
    await expect(r.update()).rejects.toThrow("interrupted");
    await expect(r.recover()).rejects.toThrow();
    expect(() => r.start()).toThrow();
    r.state.owner = { sha256: r.stage.current.sha256 };
    await expect(r.recover()).resolves.toBe("restored");
    expect(r.restart).toHaveBeenCalledOnce();
    expect(r.trial).toHaveBeenCalledOnce();
    r.turns.close();
  });

  it("will not restore a different prior build named by an edited journal", async () => {
    const r = await ready();
    r.stop.mockImplementationOnce(async () => { r.state.owner = "stopped"; throw Error("interrupted"); });
    await expect(r.update()).rejects.toThrow("interrupted");
    const journal = JSON.parse(readFileSync(r.lock, "utf8"));
    const other = Buffer.from("another build");
    journal.current.sha256 = sha(other);
    writeFileSync(r.lock, JSON.stringify(journal));
    writeFileSync(r.installed, other);
    await expect(r.recover()).rejects.toThrow();
    expect(r.restart).not.toHaveBeenCalled();
    expect(existsSync(r.lock)).toBe(true);
    r.turns.close();
  });

  it("recognizes an interrupted commit from the installed digest without replay or downgrade", async () => {
    const r = await ready();
    const observe = r.supervisor.observe;
    r.supervisor.observe = () => {
      if (readFileSync(r.installed).equals(code)) throw Error("interrupted");
      return observe();
    };
    await expect(r.update()).rejects.toThrow("interrupted");
    r.supervisor.observe = observe;
    expect(existsSync(r.lock)).toBe(true);
    r.state.owner = "stopped";
    r.host.service.bundle = code;
    r.host.version = version;
    await expect(r.recover()).resolves.toBe("updated");
    expect(r.trial).toHaveBeenCalledOnce();
    expect(r.restart).toHaveBeenCalledExactlyOnceWith(r.stage.next.sha256);
    expect(readFileSync(r.installed)).toEqual(code);
    r.turns.close();
  });
});
