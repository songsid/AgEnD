import type Database from "better-sqlite3";
import { lstatSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { join, resolve } from "node:path";
import { HubStateError, type HubMigration } from "./db.js";
import { SERVER_SET } from "./compose/storage.js";
import { HUB_OWNER_LEASE_FILE } from "./owner-lease-paths.js";
import type { HubOwnerLease } from "./owner-lease.js";

const OWNER_PROTOCOL: HubMigration = Object.freeze({ component: "s5-owner-lease", version: 1, up() {} });
const localFilesystems = new Map([
  ["ext4", 0xef53n], ["xfs", 0x58465342n], ["btrfs", 0x9123683en], ["tmpfs", 0x01021994n],
]);

function mountFor(mounts: string, path: string) {
  let found: { id: string; root: string; type: string } | undefined;
  for (const line of mounts.trimEnd().split("\n")) {
    const [before, after] = line.split(" - ");
    if (!before || !after) return undefined;
    const [id, , , , encoded] = before.split(" ");
    if (!id || !encoded) return undefined;
    const root = encoded.replace(/\\(040|011|012|134)/g, (_, value: string) => String.fromCharCode(parseInt(value, 8)));
    if (path !== root && !path.startsWith(root === "/" ? "/" : root + "/")) continue;
    if (!found || root.length > found.root.length) {
      found = { id, root, type: after.split(" ")[0]! };
    } else if (root === found.root) {
      return undefined; // stacked mounts make this observation ambiguous
    }
  }
  return found;
}

/** A Hub-only bind or a filesystem outside the native allowlist cannot enable cached authority. */
export function supportsNativeHubOwnership(lease: HubOwnerLease): boolean {
  if (process.platform !== "linux" || !lease.held()) return false;
  try {
    const home = lease.home, hub = join(home, "hub"), lock = join(home, HUB_OWNER_LEASE_FILE);
    if (resolve(home) !== home || realpathSync(home) !== home || realpathSync(hub) !== hub
      || !lstatSync(hub).isDirectory() || !lstatSync(lock).isFile()) return false;
    const mounts = readFileSync("/proc/self/mountinfo", "utf8");
    const homeMount = mountFor(mounts, home), hubMount = mountFor(mounts, hub), lockMount = mountFor(mounts, lock);
    if (!homeMount || hubMount?.id !== homeMount.id || lockMount?.id !== homeMount.id) return false;
    const expected = localFilesystems.get(homeMount.type);
    return expected !== undefined && [home, hub, lock].every(path =>
      (statfsSync(path, { bigint: true }).type & 0xffffffffn) === expected);
  } catch { return false; }
}

function hasOwnerProtocol(db: Database.Database): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_schema'").get()) return false;
  return !!db.prepare("SELECT 1 FROM hub_schema WHERE component=?").get(OWNER_PROTOCOL.component);
}

/** Recognize the durable protocol on every serving and recovery open. Unmarked databases remain legacy-readable. */
export function hubMigrationsWithOwner(
  db: Database.Database, migrations: readonly HubMigration[], lease: HubOwnerLease | undefined,
): readonly HubMigration[] {
  if (!hasOwnerProtocol(db)) return migrations;
  if (!lease?.held()) throw new HubStateError("service-unavailable", "The Hub ownership lock is required for this database");
  return [...migrations, OWNER_PROTOCOL];
}

/** Called only at exclusive-authority activation, after the update has committed and writer coverage is proven. */
export function markHubOwnerProtocol(db: Database.Database, lease: HubOwnerLease): void {
  if (!supportsNativeHubOwnership(lease) || db.inTransaction
    || realpathSync(db.name) !== join(lease.home, SERVER_SET.database)) {
    throw new HubStateError("service-unavailable", "Native Hub writer ownership is not proven");
  }
  db.prepare("INSERT INTO hub_schema(component, version) VALUES (?, ?) ON CONFLICT(component) DO NOTHING")
    .run(OWNER_PROTOCOL.component, OWNER_PROTOCOL.version);
}

/** A warm mount may reuse the existing marker. Never mark a legacy DB just to cache reads. */
export function ownsHubTransport(db: Database.Database, lease: HubOwnerLease): boolean {
  if (db.inTransaction || !supportsNativeHubOwnership(lease)) return false;
  try {
    return realpathSync(db.name) === join(lease.home, SERVER_SET.database)
      && !!db.prepare("SELECT 1 FROM hub_schema WHERE component=? AND version=?").get(OWNER_PROTOCOL.component, OWNER_PROTOCOL.version);
  } catch { return false; }
}
