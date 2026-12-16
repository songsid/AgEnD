import { randomUUID } from "node:crypto";
import { chmodSync, linkSync, readdirSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validInventory } from "../src/linux-runtime-inventory.js";
import { enrollLinuxAccount, linuxInventory, linuxReadiness, type LinuxPolicy, type LinuxSelection } from "../src/linux-runtime-readiness.js";

const ownership = vi.hoisted(() => ({ foreign: "" }));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, lstatSync(path: string, options?: { throwIfNoEntry?: boolean }) {
    const st = fs.lstatSync(path, options);
    if (!st) return st;
    if (path === ownership.foreign) st.uid++;
    return st;
  } };
});

describe.runIf(process.platform === "linux")("Linux target preflight", () => {
  let home: string, policy: LinuxPolicy, request: LinuxSelection;
  // This fixture is a shell builtins-only responder. No provider executable is called.
  function script(body: string) {
    writeFileSync(join(home, "fixture-status-only"), "#!/bin/sh\n" + body, { mode: 0o700 });
  }
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "linux-location-"));
    vi.stubEnv("AGEND_HOME", home);
    vi.stubEnv("CODEX_API_KEY", "fixture");
    for (const name of ["default", "work", "projects", "projects/repo"]) mkdirSync(join(home, name), { mode: 0o700 });
    const executable = join(home, "fixture-status-only");
    script(`
      test -z "$CODEX_API_KEY" || exit 2
      case "$*" in
        "login status") test "$CODEX_HOME" = "$HOME/work" || exit 2
          echo "Logged in using ChatGPT" >&2 ;;
        "auth status") test "$CLAUDE_CONFIG_DIR" = "$HOME/default" || exit 2
          echo '{"loggedIn":true,"email":"private@example.com"}' ;;
        *) exit 2 ;;
      esac`);
    policy = { machineId: randomUUID(), home, roots: [{ id: "src", path: join(home, "projects") }], accounts: [
      { backend: "codex", name: "work", executable, profile: join(home, "work") },
      { backend: "claude-code", name: "default", executable, profile: join(home, "default") },
    ] };
    request = { backend: "codex", name: "work", agentId: randomUUID(), workspace: { kind: "private" } };
  });
  afterEach(() => {
    ownership.foreign = "";
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("uses the exact profile for each adapter and projects only public aliases", async () => {
    expect(await linuxInventory(policy)).toEqual({
      accounts: [
        { backend: "codex", name: "work", status: "ready", writable: false },
        { backend: "claude-code", name: "default", status: "ready", writable: false },
      ], roots: [{ id: "src", writable: false }],
    });
    expect((await linuxReadiness(policy, request)).env).toEqual({ HOME: home, CODEX_HOME: join(home, "work") });
    await expect(linuxReadiness(policy, { ...request, name: "default" })).rejects.toThrow("unknown-account");
    policy.accounts.pop();
    await expect(linuxReadiness(policy, { ...request, backend: "claude-code", name: "default" })).rejects.toThrow("unknown-account");
  });

  it.each(["codex", "claude"])("persists the %s launcher pin and requires explicit rebind on change", async name => {
    const account = policy.accounts[name === "codex" ? 0 : 1];
    const bin = join(home, ".local/bin");
    mkdirSync(bin, { recursive: true });
    const launcher = join(bin, name);
    symlinkSync("../../fixture-status-only", launcher);
    const selected = { ...account, executable: launcher };
    policy.accounts = [selected];
    expect((await linuxInventory(policy)).accounts[0].status).toBe("missing");
    policy.accounts = JSON.parse(JSON.stringify([enrollLinuxAccount(selected, home)]));
    request = { ...request, backend: account.backend, name: account.name };
    expect((await linuxReadiness(policy, request)).binary).toBe(account.executable);
    const next = join(home, "next");
    writeFileSync(next, '#!/bin/sh\necho ran > "$HOME/probed"\n', { mode: 0o700 });
    rmSync(launcher);
    const check = async () => {
      const inventory = await linuxInventory(policy);
      expect(validInventory(inventory)).toBe(true);
      expect(inventory.accounts[0]).toMatchObject({ status: "missing", reason: "rebind-required" });
      expect(JSON.stringify(inventory)).not.toContain(home);
      await expect(linuxReadiness(policy, request)).rejects.toThrow("rebind-required");
    };
    await check();
    symlinkSync(next, launcher);
    await check();
    expect(readdirSync(home)).not.toContain("probed");
    expect(enrollLinuxAccount(selected, home).executable).toBe(next);
  });

  it("rejects unsafe targets at enrollment and rechecks permissions on a pinned executable", async () => {
    const original = policy.accounts[0];
    const launcher = join(home, "launcher");
    symlinkSync(original.executable, launcher);
    const selected = { ...original, executable: launcher };
    expect(() => enrollLinuxAccount({ ...original, executable: "relative" }, home)).toThrow("unsafe-cli");
    policy.accounts = [enrollLinuxAccount(selected, home)];
    chmodSync(original.executable, 0o775);
    expect(() => enrollLinuxAccount(selected, home)).toThrow("unsafe-cli");
    expect((await linuxInventory(policy)).accounts[0].reason).toBe("cli-unavailable");
  });

  it("discards a successful probe if the launcher changes during the probe", async () => {
    const launcher = join(home, "launcher");
    symlinkSync(policy.accounts[0].executable, launcher);
    policy.accounts = [enrollLinuxAccount({ ...policy.accounts[0], executable: launcher }, home)];
    script('ln -sfn "$HOME/work" "$HOME/launcher" || exit 2\necho "Logged in using ChatGPT" >&2');
    expect((await linuxInventory(policy)).accounts[0].reason).toBe("rebind-required");
    expect(readdirSync(home)).not.toContain(".agend-linux-workspaces");
  });

  describe.each([[0, "auth.json"], [1, ".credentials.json"]] as const)("profile %i", (index, filename) => {
    it.each([0o700, 0o755])("accepts owner directories mode %i and private or absent credentials", async mode => {
      const { profile } = policy.accounts[index];
      chmodSync(profile, mode);
      expect((await linuxInventory(policy)).accounts[index].status).toBe("ready");
      writeFileSync(join(profile, filename), "dummy", { mode: 0o600 });
      expect((await linuxInventory(policy)).accounts[index].status).toBe("ready");
    });
    it.each(["foreign", "writable", "public-write", "link"])("rejects %s profile before probe", async kind => {
      const account = policy.accounts[index];
      if (kind === "foreign") ownership.foreign = account.profile;
      else if (kind === "link") {
        const link = join(home, "linked");
        symlinkSync(account.profile, link);
        account.profile = link;
      } else chmodSync(account.profile, kind === "writable" ? 0o775 : 0o757);
      policy.accounts = [account];
      script('echo probe > "$HOME/probed"');
      const inv = await linuxInventory(policy);
      expect(inv.accounts[0]).toMatchObject({ status: "unknown", reason: "unsafe-profile" });
      expect(validInventory(inv)).toBe(true);
      expect(readdirSync(home)).not.toContain("probed");
    });
    it.each(["foreign", "0644", "0640", "0604", "0620", "0601", "link", "hardlink", "directory"])("rejects %s credentials", async kind => {
      const { profile, name, backend } = policy.accounts[index];
      policy.accounts = [policy.accounts[index]];
      const file = join(profile, filename);
      if (kind === "link") symlinkSync(join(home, "absent"), file);
      else if (kind === "directory") mkdirSync(file);
      else {
        writeFileSync(file, "private-marker", { mode: 0o600 });
        if (kind === "foreign") ownership.foreign = file;
        else if (kind === "hardlink") linkSync(file, join(home, "alias"));
        else chmodSync(file, parseInt(kind, 8));
      }
      script('echo probe > "$HOME/probed"');
      const inv = await linuxInventory(policy);
      const row = inv.accounts[0];
      expect(validInventory(inv)).toBe(true);
      expect(row.status).toBe("unknown");
      if (["link", "hardlink", "directory"].includes(kind)) {
        expect(row.reason).toBe("unsafe-credential");
        expect(row.hint).toBeUndefined();
      } else {
        expect(row.reason).toBe("credential-permissions");
        expect(row.hint).toContain("chmod 600");
      }
      expect(JSON.stringify(inv)).not.toContain(home);
      expect(JSON.stringify(inv)).not.toContain("private-marker");
      await expect(linuxReadiness(policy, { ...request, backend, name })).rejects.toThrow("unknown");
      expect(readdirSync(home)).not.toContain("probed");
      expect(readdirSync(home)).not.toContain(".agend-linux-workspaces");
      for (const patch of [{ reason: home }, { hint: home }, { status: "ready" }, { path: file }])
        expect(validInventory({ ...inv, accounts: [{ ...row, ...patch }] })).toBe(false);
    });
  });

  it("rechecks credential permissions after the status probe", async () => {
    script('echo dummy > "$CODEX_HOME/auth.json"; chmod 644 "$CODEX_HOME/auth.json"; echo "Logged in"');
    await expect(linuxReadiness(policy, request)).rejects.toThrow("location-unavailable");
    expect(readdirSync(home)).not.toContain(".agend-linux-workspaces");
  });

  it("checks again after sign-out, malformed status, removed profile and missing executable", async () => {
    await linuxReadiness(policy, request);
    script('echo "Not logged in" >&2; exit 1');
    await expect(linuxReadiness(policy, request)).rejects.toThrow("signed-out");
    script('echo "private@example.com"');
    await expect(linuxReadiness(policy, request)).rejects.toThrow("unknown");
    script('echo "Logged in"; exit 1');
    await expect(linuxReadiness(policy, request)).rejects.toThrow("unknown");
    script('echo "Logged in"');
    rmSync(join(home, "work"), { recursive: true });
    await expect(linuxReadiness(policy, request)).rejects.toThrow("unknown");
    rmSync(join(home, "fixture-status-only"));
    await expect(linuxReadiness(policy, request)).rejects.toThrow("missing");
  });

  it("keeps private workspaces separate, owner-only and read-only by default", async () => {
    const first = await linuxReadiness(policy, request);
    expect(first.permission).toBe("read-only");
    expect((await linuxReadiness({ ...policy, machineId: randomUUID() }, request)).cwd).not.toBe(first.cwd);
    expect(statSync(first.cwd).mode & 0o777).toBe(0o700);
    expect((await linuxReadiness(policy, request)).cwd).toBe(first.cwd);
    expect((await linuxReadiness(policy, { ...request, agentId: randomUUID() })).cwd).not.toBe(first.cwd);
    chmodSync(first.cwd, 0o755);
    await expect(linuxReadiness(policy, request)).rejects.toThrow("location-unavailable");
    await expect(linuxReadiness(policy, { ...request, agentId: ".." })).rejects.toThrow("invalid-agent");
  });

  it("leaves no files or directories behind when permission is refused", async () => {
    const before = readdirSync(home, { recursive: true });
    request.permission = "workspace-write";
    await expect(linuxReadiness(policy, request)).rejects.toThrow("unsupported-permission");
    policy.accounts[0].writable = true;
    request.workspace = { kind: "project", root: "src", relative: "repo" };
    await expect(linuxReadiness(policy, request)).rejects.toThrow("unsupported-permission");
    expect(readdirSync(home, { recursive: true })).toEqual(before);
  });

  it("requires both local write grants and refuses unsupported access", async () => {
    request.workspace = { kind: "project", root: "src", relative: "repo" };
    request.permission = "workspace-write";
    await expect(linuxReadiness(policy, request)).rejects.toThrow("unsupported-permission");
    policy.accounts[0].writable = true;
    await expect(linuxReadiness(policy, request)).rejects.toThrow("unsupported-permission");
    policy.roots[0].writable = true;
    expect(await linuxReadiness(policy, request)).toMatchObject({ cwd: join(home, "projects/repo"), permission: "workspace-write" });
    await expect(linuxReadiness(policy, { ...request, permission: "full" as never })).rejects.toThrow("unsupported-permission");
  });

  it("refuses a policy root below a symlinked parent even when the leaf is a real directory", async () => {
    symlinkSync(join(home, "projects"), join(home, "alias"));
    policy.roots[0].path = join(home, "alias", "repo");
    request.workspace = { kind: "project", root: "src", relative: "" };
    await expect(linuxReadiness(policy, request)).rejects.toThrow("location-unavailable");
    policy.roots[0].path = join(home, "projects", "repo");
    expect((await linuxReadiness(policy, request)).cwd).toBe(policy.roots[0].path);
  });

  it("reports a group-writable CLI binary as missing", async () => {
    chmodSync(policy.accounts[0].executable, 0o775);
    expect((await linuxInventory(policy)).accounts[0].status).toBe("missing");
    await expect(linuxReadiness(policy, request)).rejects.toThrow("missing");
  });

  it("rejects unknown roots, missing folders, traversal, links and mutable components", async () => {
    const project = (relative: string, root = "src") =>
      linuxReadiness(policy, { ...request, workspace: { kind: "project", relative, root } });
    await expect(project("repo", "missing")).rejects.toThrow("location-unavailable");
    symlinkSync(home, join(home, "projects/link"));
    for (const rel of ["missing", "../work", "/repo", "repo/.", "link/work", "repo\\folder", "repo//file"])
      await expect(project(rel)).rejects.toThrow("location-unavailable");
    chmodSync(join(home, "projects"), 0o777);
    await expect(project("repo")).rejects.toThrow("location-unavailable");
    chmodSync(join(home, "projects"), 0o700);
    ownership.foreign = join(home, "projects", "repo");
    await expect(project("repo")).rejects.toThrow("location-unavailable");
    ownership.foreign = join(home, "projects");
    await expect(project("repo")).rejects.toThrow("location-unavailable");
  });

  it("rejects duplicate and oversized manifests and unexpected metadata", async () => {
    const inv = await linuxInventory(policy);
    expect(validInventory(inv)).toBe(true);
    for (const patch of [
      { roots: Array(17).fill(0).map((_, i) => ({ id: String(i), writable: false })) },
      { roots: [...inv.roots, ...inv.roots] }, { accounts: [...inv.accounts, ...inv.accounts] },
      { roots: policy.roots }, { accounts: [{ ...inv.accounts[0], name: "../secret" }] },
      { accounts: [{ ...inv.accounts[0], backend: "other" }] }, { output: "private" },
    ]) expect(validInventory({ ...inv, ...patch })).toBe(false);
    policy.accounts.push(policy.accounts[0]);
    await expect(linuxInventory(policy)).rejects.toThrow("invalid-policy");
  });
});
