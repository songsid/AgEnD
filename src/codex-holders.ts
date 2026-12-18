import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { writeFileAtomic } from "./backend/kiro-engine-ledger.js";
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
type Holder = { host: string; boot: string | null; location: string; pid: number | null; keeper: boolean };

// One receipt per physical spawn, independent of the logical agent name and
// daemon map. A new Fleet must see it even if its predecessor died during start.
export function reserveCodexProcess(data: string, location: string, keeper = false) {
  const dir = join(data, "codex-holders");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, randomUUID() + ".json");
  const save = (pid: number | null) => {
    const record: Holder = { location, host, boot, pid, keeper };
    writeFileAtomic(path, JSON.stringify(record));
  };
  save(null);
  // Publish first, then recheck. Overlapping starts can coexist, but a helper
  // and an agent must never both pass the check. All helpers share a scratch home.
  if (codexProcessHeld(data, location, !keeper, path)) {
    unlinkSync(path);
    throw Error("Codex sign-in already in use");
  }
  return {
    started(pid: number | null | undefined) {
      if (pid && Number.isSafeInteger(pid) && pid > 1) save(pid);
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
      if (r.host === host && ((boot && r.boot && r.boot !== boot)
        || (r.pid && requestContextProcessGroupGone(r.pid)))) {
        unlinkSync(path);
        continue;
      }
      if ((location === r.location && (!keeperOnly || r.keeper)) || (ownPath && !keeperOnly && r.keeper)) held = true;
    } catch { return true; }
  }
  return held;
}
