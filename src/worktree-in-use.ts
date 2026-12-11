/**
 * M-4350 (#5082 review r4): is a worktree open somewhere — a shell whose current folder is inside it, an editor holding
 * a file or folder in it open? Then it is the person's at work, and a delete without their choice to discard leaves it.
 * Linux and WSL: each process's `cwd` and open files under /proc. macOS: one `lsof` pass. Elsewhere, or when the
 * inspection itself fails, the answer is null: not known (the caller goes ahead; that limit is stated in the PR and
 * the design note). Processes of other users can't be inspected and don't count.
 */
import { existsSync } from "node:fs";
import { readdir, readlink } from "node:fs/promises";
import { promisify } from "node:util";
import { execFile } from "./child-process.js";

const run = promisify(execFile);

/** true: some process has `dir` (a real path) or something inside it open; false: none; null: this host can't tell. */
export async function worktreeInUse(dir: string): Promise<boolean | null> {
  const inside = (p: string): boolean => p === dir || p.startsWith(`${dir}/`);
  try {
    if (existsSync("/proc/self/fd")) {
      const self = String(process.pid);
      for (const pid of await readdir("/proc")) {
        if (!/^\d+$/.test(pid) || pid === self) continue;
        try { if (inside(await readlink(`/proc/${pid}/cwd`))) return true; } catch { /* gone, or another user's */ }
        let fds: string[] = [];
        try { fds = await readdir(`/proc/${pid}/fd`); } catch { continue; }
        for (const fd of fds) {
          try { if (inside((await readlink(`/proc/${pid}/fd/${fd}`)).replace(/ \(deleted\)$/, ""))) return true; } catch { /* closed meanwhile */ }
        }
      }
      return false;
    }
    if (process.platform === "darwin") {
      // -F n: one `n<path>` line per open file, current folders (`cwd`) included; -w: no warnings; exit 1 is "none".
      const out = await run("lsof", ["-n", "-P", "-w", "-F", "n"], { timeout: 15_000, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" })
        .then(r => String(r.stdout), (err: { stdout?: unknown; code?: unknown }) => {
          if (err.code === 1 && typeof err.stdout === "string") return err.stdout;
          throw err;
        });
      return out.split("\n").some(line => line.startsWith("n") && inside(line.slice(1)));
    }
  } catch { /* couldn't inspect */ }
  return null;
}
