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

/**
 * M-4350 (#5082 review r5/r6): when a process started, as this host records it (Linux and WSL: /proc/<pid>/stat's start
 * time; macOS: `ps -o lstart`). A pid names the same process only while this matches. "gone": provably no such process
 * (Linux: no /proc entry; macOS: ps found none). null: this host couldn't tell (another platform, a read or ps failure,
 * a timeout) — never read as gone.
 */
export async function processStart(pid: number): Promise<{ start: string } | "gone" | null> {
  try {
    if (existsSync("/proc/self/stat")) {
      const { readFile } = await import("node:fs/promises");
      const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT" || err.code === "ESRCH") return "gone" as const;
        throw err;
      });
      if (stat === "gone") return "gone";
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];   // field 22, counted after the name
      return start ? { start } : null;
    }
    if (process.platform === "darwin") {
      const out = await run("ps", ["-o", "lstart=", "-p", String(pid)], { timeout: 5_000 })
        .catch((err: { code?: unknown; stdout?: string; killed?: boolean }) => {
          if (err.code === 1 && !err.killed && !String(err.stdout ?? "").trim()) return "gone" as const;   // ps: no such pid
          throw err;
        });
      if (out === "gone") return "gone";
      const start = out.stdout.trim();
      return start ? { start } : null;
    }
  } catch { /* couldn't tell */ }
  return null;
}

/**
 * M-4350 (#5082 review r6): the processes in process group `pgid` now, each with its start time (Linux and WSL, from
 * /proc). null: this host can't list them (another platform, or a read that failed for a reason other than a process
 * ending meanwhile).
 */
export async function groupMembers(pgid: number): Promise<Array<[number, string]> | null> {
  if (!existsSync("/proc/self/stat")) return null;
  try {
    const { readFile } = await import("node:fs/promises");
    const members: Array<[number, string]> = [];
    for (const entry of await readdir("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      let stat: string;
      try { stat = await readFile(`/proc/${entry}/stat`, "utf8"); } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ESRCH") continue;   // ended meanwhile
        return null;
      }
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[2]) === pgid && fields[19]) members.push([Number(entry), fields[19]]);   // field 5: pgrp
    }
    return members;
  } catch { return null; }
}
