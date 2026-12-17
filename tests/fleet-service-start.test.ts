import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const created: string[] = [];

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("agend start service ownership", () => {
  it.each([false, true])("fails closed when a user service cannot reach D-Bus (private bus: %s)", privateBus => {
    const root = join(tmpdir(), `agend-no-bus-${process.pid}-${Date.now()}`);
    const home = join(root, "home");
    const data = join(root, "data");
    const bin = join(root, "bin");
    created.push(root);
    mkdirSync(join(home, ".config/systemd/user"), { recursive: true });
    mkdirSync(data, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(home, ".config/systemd/user/com.agend.fleet.service"), "[Service]\n");
    const systemctl = join(bin, "systemctl");
    writeFileSync(systemctl, "#!/bin/sh\necho 'Failed to connect to bus: No medium found' >&2\nexit 1\n");
    chmodSync(systemctl, 0o755);

    const preload = join(root, "fake-bus.cjs");
    writeFileSync(preload, `
      const fs = require("node:fs"), stat = fs.statSync, exists = fs.existsSync;
      fs.statSync = (file, ...args) => file === "/run/user/" + process.getuid() + "/bus"
        ? { isSocket: () => true } : stat(file, ...args);
      fs.existsSync = file => !String(file).endsWith("/systemd/system/agend.service") && exists(file);
      const cp = require("node:child_process"), spawn = cp.spawn;
      cp.spawn = (cmd, args, opts) => {
        if (opts?.detached) throw Error("no detached children in this test");
        return spawn(cmd, args, opts);
      };
      require("node:module").syncBuiltinESMExports();
    `);
    const result = spawnSync(process.execPath, ["--require", preload, "--import", "tsx", "src/cli.ts", "start"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        HOME: home,
        AGEND_HOME: data,
        PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        NOTIFY_SOCKET: "",
        VITEST: "true",
        DBUS_SESSION_BUS_ADDRESS: privateBus ? "unix:abstract=fixture" : "",
      },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("refusing to start a detached duplicate");
    if (privateBus) {
      expect(result.stderr).toContain(`export XDG_RUNTIME_DIR=/run/user/${process.getuid!()}\nexport DBUS_SESSION_BUS_ADDRESS=unix:path="$XDG_RUNTIME_DIR/bus"`);
      expect(result.stderr).toContain("~/.bashrc");
      expect(result.stderr).not.toMatch(/--direct|abstract=fixture/);
    } else {
      expect(result.stderr).not.toContain("export ");
      expect(result.stderr).toContain("--direct");
    }
    expect(`${result.stdout}\n${result.stderr}`).not.toContain("Fleet starting in background");
  });
});
