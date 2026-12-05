import fs, { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureStableAgendPath } from "../launcher/stable-agend-path.cjs";
import { AGEND_PATH_LINE, offerAgendPathFix, probeAgendLoginPath, profileForAgendPath } from "../src/agend-login-path.js";

const roots: string[] = [];
const uid = process.getuid?.() ?? -1;
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "agend path ")));
  roots.push(home);
  // Isolate from the running account and from the system login profile, some of which reset HOME.
  mkdirSync(join(home, ".local"), { mode: 0o700 });
  const shell = join(home, "login-shell");
  writeFileSync(shell, '#!/bin/sh\n[ "$1" = -l ] || exit 2\nshift\n[ ! -f "$HOME/.profile" ] || . "$HOME/.profile"\nexec /bin/sh "$@"\n', { mode: 0o700 });
  return { home, shell, uid, user: "fixture", shim: join(home, ".local/bin/agend"), profile: join(home, ".profile") };
}

function install(prefix: string, version = "old") {
  const dir = join(prefix, "lib/node_modules/@songsid/agend");
  const launcher = join(dir, "launcher/agend");
  mkdirSync(dirname(launcher), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@songsid/agend", version, bin: { agend: "./launcher/agend" } }));
  writeFileSync(launcher, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o700 });
  mkdirSync(join(prefix, "bin"), { recursive: true });
  const bin = join(prefix, "bin/agend");
  if (!existsSync(bin)) symlinkSync(launcher, bin);
  return { dir, launcher, bin };
}

describe.skipIf(uid <= 0 || !["linux", "darwin"].includes(process.platform))("M-3898 stable launcher and login PATH", () => {
  it("survives nvm default drift and a package replacement at the same prefix", async () => {
    const f = fixture();
    const nvm = join(f.home, ".nvm");
    const old = join(nvm, "versions/node/v22.22.2"), next = join(nvm, "versions/node/v22.23.5");
    const source = install(old);
    mkdirSync(join(next, "bin"), { recursive: true });
    mkdirSync(join(nvm, "alias"));
    writeFileSync(join(nvm, "alias/default"), "22\n");
    writeFileSync(f.profile, `export PATH="${old}/bin:/usr/bin:/bin"\n`, { mode: 0o600 });
    expect(await probeAgendLoginPath(source.bin, f)).toBe("ready");
    expect(ensureStableAgendPath(f.home, source.dir, uid, process.platform)).toBe("created");
    writeFileSync(f.profile, `export PATH="${next}/bin:/usr/bin:/bin"\n`);
    expect(await probeAgendLoginPath(source.bin, f)).toEqual({ kind: "missing", nvmDefault: "22", installNode: "v22.22.2" });
    const ensureShortcut = () => ensureStableAgendPath(f.home, source.dir, uid, process.platform) === "ready";
    const print = vi.fn();
    const before = readFileSync(f.profile);
    expect(await offerAgendPathFix({ ...f, confirm: async () => false, ensureShortcut, print })).toBe("manual");
    expect(print).toHaveBeenCalledExactlyOnceWith(AGEND_PATH_LINE);
    expect(readFileSync(f.profile)).toEqual(before);
    const fix = () => offerAgendPathFix({ ...f, confirm: async () => true, ensureShortcut, print });
    expect(await fix()).toBe("saved");
    expect(await fix()).toBe("already");
    expect(await probeAgendLoginPath(source.bin, f)).toBe("ready");
    const run = () => execFileSync(f.shell, ["-l", "-c", "agend"], { env: { HOME: f.home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    expect(run().trim()).toBe("old");
    rmSync(source.dir, { recursive: true });
    rmSync(source.bin);
    install(old, "updated");
    expect(ensureStableAgendPath(f.home, source.dir, uid, process.platform)).toBe("ready");
    expect(run().trim()).toBe("updated");
    expect(existsSync(join(next, "lib/node_modules/@songsid/agend"))).toBe(false);
  });

  it.each([".local/share/fnm/node-versions/v22.22.2/installation", ".volta/tools/image/packages/agend", "npm prefix"])(
    "links an installed launcher at %s without looking up another npm",
    async prefix => {
      const f = fixture(), source = install(join(f.home, prefix));
      expect(ensureStableAgendPath(f.home, source.dir, uid, process.platform)).toBe("created");
      expect(realpathSync(f.shim)).toBe(source.launcher);
      writeFileSync(f.profile, AGEND_PATH_LINE + "\n");
      expect(await probeAgendLoginPath(source.bin, f)).toBe("ready");
    },
  );

  it("updates a prior AgEnD link and leaves unrelated and dangling links in place", () => {
    const f = fixture(), one = install(join(f.home, "one")), two = install(join(f.home, "two"));
    const ensure = (dir: string) => ensureStableAgendPath(f.home, dir, uid, process.platform);
    expect(ensure(one.dir)).toBe("created");
    expect(ensure(two.dir)).toBe("updated");
    expect(readlinkSync(f.shim)).toBe(two.launcher);
    for (const foreign of [join(f.home, "missing"), "/bin/sh"]) {
      rmSync(f.shim);
      symlinkSync(foreign, f.shim);
      expect(ensure(one.dir)).toBe("obstructed");
      expect(readlinkSync(f.shim)).toBe(foreign);
    }
    rmSync(f.shim);
    writeFileSync(f.shim, "user script");
    expect(ensure(one.dir)).toBe("obstructed");
    expect(readFileSync(f.shim, "utf8")).toBe("user script");
  });

  it("recognizes a Volta router to this install and warns if the router selects another one", async () => {
    const f = fixture(), source = install(join(f.home, "npm prefix")), other = install(join(f.home, "other"));
    const volta = join(f.home, ".volta/bin");
    mkdirSync(volta, { recursive: true });
    writeFileSync(join(volta, "agend"), "#!/bin/sh\nexit 88\n", { mode: 0o700 });
    const which = (bin: string) => writeFileSync(join(volta, "volta"), `#!/bin/sh\n[ "$*" = "which agend" ] && printf '%s\\n' '${bin}'\n`, { mode: 0o700 });
    writeFileSync(f.profile, `export PATH="${volta}:/usr/bin:/bin"\n`);
    which(source.bin);
    expect(await probeAgendLoginPath(source.bin, f)).toBe("ready");
    which(other.bin);
    expect(await probeAgendLoginPath(source.bin, f)).toEqual({ kind: "different" });
  });

  it("offers the approved profile only when the login shell reads it by default", async () => {
    const f = fixture();
    expect(await profileForAgendPath(f.home, "/bin/bash")).toBe("~/.profile");
    writeFileSync(join(f.home, ".bash_login"), "# use bash_login");
    expect(await profileForAgendPath(f.home, "/bin/bash")).toBe("~/.bash_login");
    writeFileSync(join(f.home, ".bash_profile"), "# use bash_profile");
    expect(await profileForAgendPath(f.home, "/bin/bash")).toBe("~/.bash_profile");
    expect(await profileForAgendPath(f.home, "/bin/zsh")).toBe("~/.zprofile");
    expect(await profileForAgendPath(f.home, "/bin/fish")).toBeNull();
    expect(await profileForAgendPath(f.home, "/bin/dash")).toBe("~/.profile");
    expect(existsSync(f.profile)).toBe(false);
  });

  it("refuses noncanonical launchers, a root request and a shared shortcut directory", () => {
    const f = fixture(), one = install(join(f.home, "one")), two = install(join(f.home, "two"));
    expect(ensureStableAgendPath(f.home, one.dir, 0, process.platform)).toBe("skipped");
    const ensure = (dir: string) => ensureStableAgendPath(f.home, dir, uid, process.platform);
    rmSync(one.launcher);
    symlinkSync(two.launcher, one.launcher);
    expect(ensure(one.dir)).toBe("skipped");
    writeFileSync(join(two.dir, "package.json"), JSON.stringify({ name: "@songsid/agend", bin: { agend: "./other" } }));
    expect(ensure(two.dir)).toBe("skipped");
    const three = install(join(f.home, "three"));
    const shortcutDir = dirname(f.shim);
    mkdirSync(shortcutDir, { mode: 0o700 });
    chmodSync(shortcutDir, 0o770);
    expect(ensure(three.dir)).toBe("obstructed");
    expect(existsSync(f.shim)).toBe(false);
  });

  it.each(["foreign-uid", "changed-inode"])("preserves an existing link with %s", variant => {
    const f = fixture(), one = install(join(f.home, "one")), two = install(join(f.home, "two"));
    const ensure = (dir: string) => ensureStableAgendPath(f.home, dir, uid, process.platform);
    expect(ensure(one.dir)).toBe("created");
    const nativeStat = fs.lstatSync;
    let checks = 0;
    const spy = vi.spyOn(fs, "lstatSync").mockImplementation(((path: unknown, ...args: unknown[]) => {
      const stat = Reflect.apply(nativeStat, fs, [path, ...args]) as fs.Stats;
      if (path === f.shim) {
        checks++;
        if (variant === "foreign-uid") stat.uid++;
        if (variant === "changed-inode" && checks === 2) stat.ino++;
      }
      return stat;
    }) as typeof nativeStat);
    try { expect(ensure(two.dir)).toBe("obstructed"); }
    finally { spy.mockRestore(); }
    expect(readlinkSync(f.shim)).toBe(one.launcher);
  });

  it.each(["writable", "hard-linked"])("refuses to append to a %s profile", async variant => {
    const f = fixture();
    writeFileSync(f.profile, "existing", { mode: 0o600 });
    if (variant === "writable") chmodSync(f.profile, 0o660);
    else linkSync(f.profile, join(f.home, "profile-alias"));
    await expect(offerAgendPathFix({ ...f, confirm: async () => true, ensureShortcut: () => true, print: vi.fn() })).rejects.toThrow();
    expect(readFileSync(f.profile, "utf8")).toBe("existing");
  });

  it.each(["flood", "hang"])("does not accept a result after a login shell %s", async variant => {
    const f = fixture(), source = install(join(f.home, "prefix"));
    const body = variant === "flood" ? "printf '%09000d' 1" : "sleep 3.1";
    writeFileSync(f.shell, `#!/bin/sh\n${body}\nprintf '\nAGEND_LOGIN_PATH_1\t%s\t\t\n' '${source.bin}'\n`, { mode: 0o700 });
    expect(await probeAgendLoginPath(source.bin, f)).toBeNull();
  }, 8000);

  it("leaves profile symlinks untouched and never creates a shim from an npm exec copy", async () => {
    const f = fixture(), symlinkTarget = join(f.home, "dotfiles");
    writeFileSync(symlinkTarget, "existing");
    symlinkSync(symlinkTarget, f.profile);
    await expect(offerAgendPathFix({ ...f, confirm: async () => true, ensureShortcut: () => true, print: vi.fn() })).rejects.toThrow();
    expect(readFileSync(symlinkTarget, "utf8")).toBe("existing");
    const cached = install(join(f.home, "_npx", "cache"));
    expect(ensureStableAgendPath(f.home, cached.dir, uid, process.platform)).toBe("skipped");
    expect(existsSync(f.shim)).toBe(false);
  });
});
