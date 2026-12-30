/** M-5867 scratch only, never merged: runs one part of the measuring kit from a named test, its files beside the source (a real disk), and removes them. */
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, statfsSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
export async function part(script: string, args: string[], minutes: number, needGiB = 6): Promise<void> {
  const repo = process.cwd(), out = mkdtempSync(join(repo, ".m5867-")), core = cpus().length - 1, s = statfsSync(out), free = s.bavail * s.bsize / 2 ** 30; chmodSync(out, 0o700);
  try {
    console.log(`part ${script} cores ${cpus().length} ${cpus()[0]!.model} fs 0x${s.type.toString(16)} free ${free.toFixed(0)} GiB`); expect(free).toBeGreaterThan(needGiB);
    const code = await new Promise<number | null>(done => {
      const child = spawn("/usr/bin/timeout", ["--foreground", "-k", "10", String(minutes * 60), "/usr/bin/taskset", "-c", script === "fill.mts" ? String(core - 2) : `0-${core - 2}`, process.execPath, `--max-old-space-size=${script === "fill.mts" ? 64 : 1536}`, "--import", join(repo, "node_modules/tsx/dist/loader.mjs"), join(repo, "tests/m5867", script), repo, out, ...args.map(a => a === "CORE" ? String(core) : a)], { stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.on("data", d => process.stdout.write(d)); child.stderr.on("data", d => process.stdout.write(d)); child.on("close", done);
    });
    expect(code).toBe(0);
  } finally { rmSync(out, { recursive: true, force: true }); }
}
