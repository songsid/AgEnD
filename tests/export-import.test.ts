import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  chmodSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const TMP = join(tmpdir(), "ccd-export-import-test");

function makeDataDir(name: string): string {
  const dir = join(TMP, name, ".agend");
  mkdirSync(dir, { recursive: true });
  return dir;
}

beforeEach(() => {
  mkdirSync(TMP, { recursive: true });
});

afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe("ccd export", () => {
  it("exports minimal config files", async () => {
    const { exportConfig } = await import("../src/export-import.js");
    const dataDir = makeDataDir("export-minimal");
    writeFileSync(join(dataDir, "fleet.yaml"), "instances: {}");
    writeFileSync(join(dataDir, ".env"), "CCD_BOT_TOKEN=test");

    const outFile = join(TMP, "test-export.tar.gz");
    await exportConfig(dataDir, outFile, false);

    expect(existsSync(outFile)).toBe(true);

    // Verify contents
    const listing = execSync(`tar tzf "${outFile}"`).toString();
    expect(listing).toContain("fleet.yaml");
    expect(listing).toContain(".env");
    expect(listing).not.toContain("scheduler.db"); // doesn't exist
  });

  it("exports full data dir excluding runtime files", async () => {
    const { exportConfig } = await import("../src/export-import.js");
    const dataDir = makeDataDir("export-full");
    writeFileSync(join(dataDir, "fleet.yaml"), "instances: {}");
    writeFileSync(join(dataDir, ".env"), "CCD_BOT_TOKEN=test");
    writeFileSync(join(dataDir, "fleet.log"), "log line");
    mkdirSync(join(dataDir, "instances", "test"), { recursive: true });
    writeFileSync(
      join(dataDir, "instances", "test", "session-id"),
      "abc-123"
    );
    writeFileSync(
      join(dataDir, "instances", "test", "daemon.log"),
      "log"
    );

    const outFile = join(TMP, "test-full.tar.gz");
    await exportConfig(dataDir, outFile, true);

    const listing = execSync(`tar tzf "${outFile}"`).toString();
    expect(listing).toContain("fleet.yaml");
    expect(listing).toContain("session-id");
    expect(listing).not.toContain("fleet.log");
    expect(listing).not.toContain("daemon.log");
  });
});

describe.skipIf(process.platform === "win32")("Hub archive admission", () => {
  it.each([".hub-owner.sqlite", ".hub-owner.sqlite-journal"])(
    "rejects an archive containing %s before writing to the home",
    (lockFile) => {
      const source = makeDataDir("reserved-lock-export");
      writeFileSync(join(source, "fleet.yaml"), "instances: { incoming: {} }");
      writeFileSync(join(source, lockFile), "synthetic archive entry");
      const archive = join(TMP, "reserved-lock.tar.gz");
      execFileSync("tar", ["czf", archive, "-C", join(source, ".."), ".agend"]);

      const home = makeDataDir("reserved-lock-import");
      chmodSync(home, 0o700);
      const config = join(home, "fleet.yaml"), original = "instances: { existing: {} }";
      writeFileSync(config, original);
      const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
        'import { importConfig } from "./src/export-import.ts"; await importConfig(process.argv[1], process.argv[2]);',
        home, archive], { encoding: "utf8", timeout: 10_000 });
      expect(child.status, child.error?.message ?? child.stderr).toBe(1);
      expect(child.stderr).toContain("Refusing to import an archive containing a Hub ownership lock file.");
      expect(readdirSync(home)).toEqual(["fleet.yaml"]);
      expect(readFileSync(config, "utf8")).toBe(original);
    },
  );

  it("holds full exports behind the Hub lease and does not archive its inode", async () => {
    const { exportConfig } = await import("../src/export-import.js");
    const { takeHubOwnerLease } = await import("../src/hub/owner-lease.js");
    const home = makeDataDir("hub-archive-export");
    chmodSync(home, 0o700);
    mkdirSync(join(home, "hub", "floors"), { recursive: true });
    writeFileSync(join(home, "hub", "floors", "transport"), "5");
    const archive = join(TMP, "hub-full.tar.gz");
    const owner = takeHubOwnerLease(home);
    try {
      await expect(exportConfig(home, archive, true)).rejects.toThrow(/already in use/);
      expect(existsSync(archive)).toBe(false);
    } finally { owner.release(); }
    await exportConfig(home, archive, true);
    const files = execFileSync("tar", ["tzf", archive], { encoding: "utf8" });
    expect(files).toContain("hub/floors/transport");
    expect(files).not.toContain(".hub-owner.sqlite");
  });

  it("rejects a config import against a running Hub before creating backups", async () => {
    const { exportConfig, importConfig } = await import("../src/export-import.js");
    const { takeHubOwnerLease } = await import("../src/hub/owner-lease.js");
    const source = makeDataDir("hub-archive-src");
    writeFileSync(join(source, "fleet.yaml"), "hub: { enabled: false }");
    const archive = join(TMP, "to-running-hub.tar.gz");
    await exportConfig(source, archive, false);
    const home = makeDataDir("hub-archive-dst");
    chmodSync(home, 0o700);
    mkdirSync(join(home, "hub", "floors"), { recursive: true });
    writeFileSync(join(home, "hub", "floors", "transport"), "5");
    writeFileSync(join(home, "fleet.yaml"), "hub: { enabled: true }");
    const owner = takeHubOwnerLease(home);
    try {
      await expect(importConfig(home, archive)).rejects.toThrow(/already in use/);
      expect(readFileSync(join(home, "fleet.yaml"), "utf8")).toBe("hub: { enabled: true }");
      expect(readdirSync(home)).not.toContain(expect.stringMatching(/^fleet\.yaml\.bak\./));
    } finally { owner.release(); }
  });
});

describe("ccd import", () => {
  it("imports and backs up existing files", async () => {
    const { exportConfig, importConfig } = await import(
      "../src/export-import.js"
    );

    // Create source and export
    const srcDir = makeDataDir("import-src");
    writeFileSync(join(srcDir, "fleet.yaml"), "instances:\n  new-project: {}");
    writeFileSync(join(srcDir, ".env"), "CCD_BOT_TOKEN=new-token");

    const tarFile = join(TMP, "import-test.tar.gz");
    await exportConfig(srcDir, tarFile, false);

    // Create target with existing config
    const dstDir = makeDataDir("import-dst");
    writeFileSync(join(dstDir, "fleet.yaml"), "instances:\n  old-project: {}");
    writeFileSync(join(dstDir, ".env"), "CCD_BOT_TOKEN=old-token");

    await importConfig(dstDir, tarFile);

    // Check new content was imported
    const fleet = readFileSync(join(dstDir, "fleet.yaml"), "utf-8");
    expect(fleet).toContain("new-project");

    // Check backups were created
    const files = readdirSync(dstDir);
    expect(files.some((f) => f.startsWith("fleet.yaml.bak."))).toBe(true);
    expect(files.some((f) => f.startsWith(".env.bak."))).toBe(true);
  });

  it("rejects archive with traversal entries (zip-slip)", async () => {
    const { importConfig } = await import("../src/export-import.js");

    const dstDir = makeDataDir("import-slip-dst");
    const evilStaging = join(TMP, "evil");
    mkdirSync(join(evilStaging, ".agend"), { recursive: true });
    writeFileSync(join(evilStaging, "pwned.txt"), "owned");

    // Build a tar whose entry path escapes the target dataDir.
    const tarFile = join(TMP, "slip.tar.gz");
    execSync(`tar czf "${tarFile}" -C "${evilStaging}" ".agend" "pwned.txt"`);

    const origExit = process.exit;
    const origErr = console.error;
    let exited = false;
    process.exit = ((code?: number) => {
      exited = true;
      throw new Error(`exit ${code ?? 0}`);
    }) as never;
    console.error = () => {};
    try {
      await importConfig(dstDir, tarFile);
    } catch {
      // expected
    }
    process.exit = origExit;
    console.error = origErr;

    expect(exited).toBe(true);
    // And no stray file escaped.
    expect(existsSync(join(TMP, "pwned.txt"))).toBe(false);
  });

  it("warns about missing paths after import", async () => {
    const { exportConfig, importConfig } = await import(
      "../src/export-import.js"
    );

    const srcDir = makeDataDir("import-paths");
    const fleetContent = [
      "project_roots:",
      "  - /nonexistent/path/abc",
      "instances:",
      "  test:",
      "    working_directory: /nonexistent/workdir",
    ].join("\n");
    writeFileSync(join(srcDir, "fleet.yaml"), fleetContent);

    const tarFile = join(TMP, "path-test.tar.gz");
    await exportConfig(srcDir, tarFile, false);

    const dstDir = makeDataDir("import-paths-dst");
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (msg: string) => warnings.push(msg);

    await importConfig(dstDir, tarFile);

    console.warn = origWarn;

    const warningText = warnings.join("\n");
    expect(warningText).toContain("/nonexistent/path/abc");
    expect(warningText).toContain("/nonexistent/workdir");
  });
});
