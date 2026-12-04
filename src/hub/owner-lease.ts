import Database from "better-sqlite3";
import { closeSync, lstatSync, openSync, realpathSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { privatePath } from "./private-files.js";
import { HUB_OWNER_LEASE_FILE } from "./owner-lease-paths.js";

export class HubOwnerLeaseError extends Error {
  constructor(readonly reason: "busy" | "unavailable", options?: ErrorOptions) {
    super(reason === "busy"
      ? "The Hub state is already in use. Stop the Hub and wait for other Hub maintenance to finish."
      : "AgEnD couldn't confirm that the Hub is stopped. Stop the Hub and try again.", options);
  }
}

export interface HubOwnerLease {
  readonly home: string;
  held(): boolean;
  release(): void;
}

// SQLite uses process-scoped file locks on Unix. In particular, opening and closing a second descriptor for a
// held inode from this process can drop its lock. Check the path and inode before opening any SQLite handle.
const heldHomes = new Map<string, HubOwnerLease | null>();
const heldInodes = new Set<string>();

function privateLeaseInode(path: string): string {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== BigInt(process.getuid?.() ?? -1)
    || (stat.mode & 0o077n) !== 0n) throw new HubOwnerLeaseError("unavailable");
  return `${stat.dev}:${stat.ino}`;
}

/** Acquire after the state lease or update drain, before opening or modifying the Hub state. */
export function takeHubOwnerLease(home: string): HubOwnerLease {
  let canonical: string | undefined;
  let inode: string | undefined;
  let db: Database.Database | undefined;
  let reserved = false;
  try {
    canonical = realpathSync(home);
    privatePath(canonical, "", true);
    if (heldHomes.has(canonical)) throw new HubOwnerLeaseError("busy");
    const path = join(canonical, HUB_OWNER_LEASE_FILE);
    try { inode = privateLeaseInode(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try { closeSync(openSync(path, "wx", 0o600)); }
      catch (createError) { if ((createError as NodeJS.ErrnoException).code !== "EEXIST") throw createError; }
      inode = privateLeaseInode(path);
    }
    if (heldInodes.has(inode)) throw new HubOwnerLeaseError("busy");
    heldHomes.set(canonical, null);
    heldInodes.add(inode);
    reserved = true;

    db = new Database(path, { fileMustExist: true, timeout: 0 });
    if (db.pragma("journal_mode", { simple: true }) !== "delete") throw new HubOwnerLeaseError("unavailable");
    db.exec("BEGIN EXCLUSIVE");
    if (privateLeaseInode(path) !== inode || !db.inTransaction) throw new HubOwnerLeaseError("unavailable");
    const locked = db, lockedHome = canonical, lockedInode = inode;
    let released = false;
    const lease: HubOwnerLease = Object.freeze({
      home: lockedHome,
      held: () => !released && locked.open && locked.inTransaction,
      release() {
        if (released) return;
        locked.close(); // Closes the read-only transaction and drops the kernel lock.
        released = true;
        heldHomes.delete(lockedHome);
        heldInodes.delete(lockedInode);
      },
    });
    heldHomes.set(lockedHome, lease);
    return lease;
  } catch (error) {
    // Never advertise this inode as free in the current process until its SQLite descriptor really closed.
    db?.close();
    if (reserved) {
      heldHomes.delete(canonical!);
      heldInodes.delete(inode!);
    }
    if (error instanceof HubOwnerLeaseError) throw error;
    const code = (error as { code?: string }).code;
    throw new HubOwnerLeaseError(code?.startsWith("SQLITE_BUSY") || code?.startsWith("SQLITE_LOCKED") ? "busy" : "unavailable",
      { cause: error });
  }
}

/** Filesystems this build will never use for exclusive in-process authority. Unknown stays a refusal. */
function knownFreshOnly(home: string): boolean {
  if (process.platform !== "linux") return true;
  try {
    // NFS, SMB/CIFS, 9p (including WSL drvfs), FUSE (including VM binds), and overlay.
    const type = statfsSync(home, { bigint: true }).type;
    return [0x6969n, 0xff534d42n, 0xfe534d42n, 0x01021997n, 0x65735546n, 0x794c7630n].includes(type & 0xffffffffn);
  } catch { return false; }
}

/** A legacy serving layout may retain fresh reads if kernel coordination is unavailable and fast ownership is impossible. */
export function takeHubServingOwnerLease(home: string): HubOwnerLease | undefined {
  try { return takeHubOwnerLease(home); }
  catch (error) {
    if (error instanceof HubOwnerLeaseError && error.reason === "unavailable" && knownFreshOnly(home)) return undefined;
    throw error;
  }
}

/** The synchronous settings writer uses the serving or recovery lease without opening its inode again. */
export function withHubSettingsWrite<T>(home: string, write: () => T): T {
  const owner = heldHomes.get(realpathSync(home));
  const acquired = owner?.held() ? undefined : takeHubServingOwnerLease(home);
  try { return write(); }
  finally { acquired?.release(); }
}
