import { ensureAgendHome } from "./agend-home.js";
import { hasHubServerState } from "./hub/server-state-paths.js";
import { takeHubOwnerLease } from "./hub/owner-lease.js";
import { STATE_LEASE_FILE, takeSharedLease } from "./state-lease.js";
import { HUB_OWNER_LEASE_FILES } from "./hub/owner-lease-paths.js";
import { execFileSync } from "node:child_process";
import { t } from "./locale.js";
import {
  existsSync,
  statSync,
  copyFileSync,
  readdirSync,
  readFileSync,
  openSync,
  closeSync,
  fsyncSync,
  unlinkSync,
  constants as fsConstants,
} from "node:fs";
import { join, basename, resolve, sep as pathSep } from "node:path";
import { homedir } from "node:os";
import { loadYamlKeepingIds } from "./yaml-id-safe.js";

const MINIMAL_FILES = ["fleet.yaml", ".env", "scheduler.db", "classicBot.yaml"];
const ARCHIVE_STATE_LOCKS = [STATE_LEASE_FILE, STATE_LEASE_FILE + "-journal"];
const RUNTIME_EXCLUDES = [
  "*.sock",
  "*.pid",
  "*.log",
  "output.log",
  "fleet.log",
  "node_modules",
];

/**
 * The archive file, private from its first byte: created here, exclusively, 0600 (the umask can only narrow it), and
 * never through a link. The archive holds the fleet's secrets (.env), so it must never exist readable by others, not
 * even for the moment a chmod afterwards would leave. An existing destination — a file, a directory or a symlink — is
 * refused, never replaced or followed.
 */
export function openPrivateArchive(path: string): number {
  // O_CREAT | O_EXCL fails on any existing path — a symlink included, which it never follows (POSIX open(2)).
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
  try {
    return openSync(path, flags, 0o600);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      console.error(`${path} already exists. Choose another output path, or move that file away first.`);
      process.exit(1);
    }
    throw err;
  }
}

/** tar into the private archive (its stdout is the archive's fd); on failure the partial archive is removed. */
function tarInto(outFile: string, args: string[]): void {
  const fd = openPrivateArchive(outFile);
  try {
    execFileSync("tar", ["czf", "-", ...args], { stdio: ["ignore", fd, "pipe"] });
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    try { unlinkSync(outFile); } catch { /* already gone */ }
    throw err;
  }
  closeSync(fd);
}

/** Hub archives need both leases in the same order as other offline maintenance. */
function withHubArchiveLease(dataDir: string, command: string, work: () => void): void {
  const state = takeSharedLease(dataDir, command);
  if (!state.ok) throw new Error(state.reason);
  try {
    const owner = takeHubOwnerLease(dataDir);
    try { work(); } finally { owner.release(); }
  } finally { state.lease.release(); }
}

// Reject tarballs above this size to blunt zip-bomb style exhaustion.
const MAX_IMPORT_BYTES = 500 * 1024 * 1024;

export async function exportConfig(
  dataDir: string,
  outputPath: string | undefined,
  full: boolean,
  restore = false,
): Promise<void> {
  if (!existsSync(dataDir)) {
    console.error(`Data directory not found: ${dataDir}`);
    process.exit(1);
  }

  // The default name carries the time to the second (UTC), so a second export on the same day gets its own file
  // instead of meeting an existing one (which openPrivateArchive refuses). An explicit path is used as given.
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const outFile = resolve(outputPath ?? `agend-export-${stamp}.tar.gz`);

  if (restore) {
    if (full) throw new Error("Choose either --full or --restore.");
    const { exportRestore } = await import("./restore-archive.js");
    return exportRestore(dataDir, resolve(outputPath ?? `agend-restore-${stamp}.agend`));
  }
  if (full) {
    const rootName = basename(dataDir);
    const leaseExcludes = [...ARCHIVE_STATE_LOCKS, ...HUB_OWNER_LEASE_FILES].map(name => rootName + "/" + name);
    const excludeArgs = [...RUNTIME_EXCLUDES, ...leaseExcludes].flatMap(pattern => ["--exclude", pattern]);
    const archive = () => tarInto(outFile, [...excludeArgs, "-C", join(dataDir, ".."), rootName]);
    // A Hub may be created after the first file check, so even a currently empty Unix home takes the lease.
    if (process.platform !== "win32" || hasHubServerState(dataDir)) withHubArchiveLease(dataDir, "export --full", archive);
    else archive();
  } else {
    // Minimal: only config files that exist
    const existing = MINIMAL_FILES.filter((f) => existsSync(join(dataDir, f)));
    if (existing.length === 0) {
      console.error("No config files found to export.");
      process.exit(1);
    }
    const fileArgs = existing.map((f) => `${basename(dataDir)}/${f}`);
    tarInto(outFile, ["-C", join(dataDir, ".."), ...fileArgs]);
  }

  const size = statSync(outFile).size;
  const sizeStr =
    size < 1024
      ? `${size} B`
      : size < 1024 * 1024
        ? `${(size / 1024).toFixed(1)} KB`
        : `${(size / (1024 * 1024)).toFixed(1)} MB`;

  console.log(`Exported to: ${outFile} (${sizeStr})`);
  console.warn(
    "\n⚠️  This file contains secrets (bot token, API keys). Transfer securely."
  );
}

export async function importConfig(
  dataDir: string,
  filePath: string
): Promise<void> {
  const absFile = resolve(filePath);
  if (!existsSync(absFile)) {
    console.error(`File not found: ${absFile}`);
    process.exit(1);
  }

  const { importRestore } = await import("./restore-archive.js");
  if (await importRestore(dataDir, absFile)) return;

  // Size guard (zip-bomb style).
  const inputSize = statSync(absFile).size;
  if (inputSize > MAX_IMPORT_BYTES) {
    console.error(`Import file exceeds ${MAX_IMPORT_BYTES} bytes: ${inputSize}`);
    process.exit(1);
  }

  ensureAgendHome(dataDir);

  // Zip-slip / absolute-path protection: list every entry in the archive and
  // verify the resolved path stays under dataDir's parent. Reject absolute
  // paths, `..` segments and entries that escape after path resolution.
  const extractRoot = resolve(join(dataDir, ".."));
  const expectedPrefix = resolve(dataDir) + pathSep;
  const expectedBase = basename(resolve(dataDir));
  let entries: string[];
  try {
    const { stdout } = {
      stdout: execFileSync("tar", ["tzf", absFile], { stdio: ["ignore", "pipe", "pipe"] }),
    };
    entries = stdout
      .toString("utf8")
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  } catch (err) {
    console.error(`Failed to list archive contents: ${(err as Error).message}`);
    process.exit(1);
  }
  let includesHub = false;
  for (const entry of entries) {
    if (entry.startsWith("/") || entry.includes("..")) {
      console.error(`Refusing to import archive with unsafe entry: ${entry}`);
      process.exit(1);
    }
    const dest = resolve(extractRoot, entry);
    // Each entry must land inside the target dataDir (same basename as export).
    // Allow the dataDir itself and anything beneath it.
    if (dest !== resolve(dataDir) && !dest.startsWith(expectedPrefix)) {
      console.error(`Refusing to import entry outside dataDir: ${entry}`);
      process.exit(1);
    }
    const name = dest.slice(expectedPrefix.length).split(pathSep, 1)[0];
    if (name === "hub") includesHub = true;
    if (HUB_OWNER_LEASE_FILES.some(lock => lock === name)) {
      console.error("Refusing to import an archive containing a Hub ownership lock file.");
      process.exit(1);
    }
    // First path component must match dataDir's basename (tar strips nothing
    // here — we rely on the export producing `basename(dataDir)/...`).
    const firstSeg = entry.split(/[\\/]/, 1)[0];
    if (firstSeg !== expectedBase) {
      console.error(`Refusing to import entry with unexpected root: ${entry}`);
      process.exit(1);
    }
  }

  const extract = () => {
    // Backup existing config files
    const timestamp = Date.now();
    for (const name of ["fleet.yaml", ".env"]) {
      const target = join(dataDir, name);
      if (existsSync(target)) {
        const bakPath = `${target}.bak.${timestamp}`;
        copyFileSync(target, bakPath);
        console.log(`Backed up: ${name} → ${basename(bakPath)}`);
      }
    }

    // Extract — strip the top-level directory name.
    // `-P` is intentionally NOT used: we want tar's default behaviour of
    // rejecting absolute paths. The per-entry audit above already caught any
    // absolute or traversal entries.
    const exclude = ARCHIVE_STATE_LOCKS.flatMap(name => ["--exclude", expectedBase + "/" + name]);
    execFileSync("tar", ["xzf", absFile, ...exclude, "-C", extractRoot], { stdio: "pipe" });
  };
  if (process.platform !== "win32" || includesHub || hasHubServerState(dataDir)) {
    withHubArchiveLease(dataDir, "import", extract);
  }
  else extract();
  console.log(`Imported to: ${dataDir}`);

  // Validate paths in fleet.yaml
  const fleetPath = join(dataDir, "fleet.yaml");
  if (existsSync(fleetPath)) {
    const config = loadYamlKeepingIds(readFileSync(fleetPath, "utf-8")) as any;
    const missing: string[] = [];

    // Check project_roots
    if (Array.isArray(config?.project_roots)) {
      for (const root of config.project_roots) {
        const expanded = expandHome(root);
        if (!existsSync(expanded)) missing.push(expanded);
      }
    }

    // Check instance working directories
    if (config?.instances) {
      for (const [name, inst] of Object.entries<any>(config.instances)) {
        if (inst?.working_directory) {
          const expanded = expandHome(inst.working_directory);
          if (!existsSync(expanded)) missing.push(expanded);
        }
      }
    }

    if (missing.length > 0) {
      console.warn(`\n${t("import.missing_paths")}`);
      for (const p of missing) {
        console.warn(`   • ${p}`);
      }
      console.warn(`\n${t("import.fix_paths", fleetPath)}`);
    } else {
      console.log(`\n${t("import.paths_ok")}`);
    }
  }
}

function expandHome(p: string): string {
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}
