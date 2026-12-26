import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { writeFileAtomic } from "./backend/kiro-engine-ledger.js";
import { detachedProcessExited } from "./fleet-stop-budget.js";
import { requestContextProcessGroupGone } from "./request-context-retirement.js";

// Follow directory aliases, including when a login is atomically replaced.
export function codexLocation(home: string): string {
  try { return realpathSync(join(home, "auth.json")); }
  catch {
    try { return join(realpathSync(home), "auth.json"); }
    catch { return resolve(home, "auth.json"); }
  }
}

const host = hostname();
function bootId(): string | null {
  try { return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null; }
  catch { return null; }
}
const boot = bootId();
type Holder = { host: string; boot: string | null; location: string; pid: number | null; keeper: boolean;
  pendingOwner?: number };

/** A dead worker can leave a zombie in the Fleet. kill(pid, 0) still succeeds
 * for it. Require the group to be absent too, and never guess on EPERM. */
export function codexKeeperGone(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  if (requestContextProcessGroupGone(pid)) return true;
  if (!detachedProcessExited(pid)) return false;
  try { process.kill(-pid, 0); return false; }
  catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH"; }
}

function retired(r: Holder): boolean {
  if (r.host !== host) return false;
  if (boot && r.boot && r.boot !== boot) return true;
  if (r.pid !== null) return r.keeper ? codexKeeperGone(r.pid) : requestContextProcessGroupGone(r.pid);
  // Only new, gated launches can be cancelled before PID publication. Older
  // receipts could already have spent a refresh token, even with no PID.
  return r.keeper && r.pendingOwner !== undefined && codexKeeperGone(r.pendingOwner);
}

// One receipt per physical spawn, independent of the logical agent name and
// daemon map. A new Fleet must see it even if its predecessor died during start.
export function reserveCodexProcess(data: string, location: string, keeper = false, launch?: number | "app-server") {
  const dir = join(data, "codex-holders");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pending = join(dir, randomUUID() + ".json");
  let path = pending;
  const save = (pid: number | null) => {
    const record: Holder = { location, host, boot, pid, keeper };
    if (keeper && pid === null) {
      // Only the main daemon prepares the shared scratch directory.
      if (launch === "app-server") record.pendingOwner = process.pid;
    }
    writeFileAtomic(path, JSON.stringify(record));
  };
  if (typeof launch === "number" && (!Number.isSafeInteger(launch) || launch <= 1)) throw Error("Missing Codex helper PID");
  save(typeof launch === "number" ? launch : null);
  // Publish first, then recheck. Overlapping starts can coexist, but a helper
  // and an agent must never both pass the check. All helpers share a scratch home.
  if (codexProcessHeld(data, location, !keeper, path)) {
    unlinkSync(path);
    throw Error("Codex sign-in already in use");
  }
  return {
    started(pid: number | null | undefined) {
      if (!keeper || launch !== "app-server") {
        if (pid && Number.isSafeInteger(pid) && pid > 1) save(pid);
        return;
      }
      if (!pid || !Number.isSafeInteger(pid) || pid <= 1) throw Error("Missing Codex helper PID");
      // Publish under a distinct name BEFORE consuming the reservation. A
      // concurrent sweep can only remove the pending file. If it won, never
      // send initialize to this child.
      path = join(dir, randomUUID() + ".json");
      try {
        save(pid);
        unlinkSync(pending);
      } catch (error) {
        try { unlinkSync(path); } catch { /* sweep on next admission */ }
        path = pending;
        throw error;
      }
    },
    exited() { try { unlinkSync(path); } catch { /* checked again on next admission */ } },
  };
}

export function codexProcessHeld(data: string, location: string, keeperOnly = false, ownPath?: string): boolean {
  const dir = join(data, "codex-holders");
  let names: string[];
  try { names = readdirSync(dir); }
  catch (err) { return (err as NodeJS.ErrnoException).code !== "ENOENT"; }
  let held = false;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    if (path === ownPath) continue;
    try {
      const r: Holder = JSON.parse(readFileSync(path, "utf8"));
      if (!r.location || typeof r.keeper !== "boolean") return true;
      if (retired(r)) {
        unlinkSync(path);
        continue;
      }
      if ((location === r.location && (!keeperOnly || r.keeper)) || (ownPath && !keeperOnly && r.keeper)) held = true;
    } catch { return true; }
  }
  return held;
}
