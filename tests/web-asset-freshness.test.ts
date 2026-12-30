import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetsUnchanged, assetVersion, resetAssetVersion } from "../src/web-asset-version.js";

// Isolate the inode and ctime signals even on filesystems with coarse clocks.
const clock = vi.hoisted(() => ({ ctimeNs: 1n }));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync),
    statSync(path: string, options?: { bigint: true }) {
      const stat = fs.statSync(path, options);
      return options?.bigint ? { ...stat, ctimeNs: clock.ctimeNs } : stat;
    },
  };
});

let dir: string, file: string;
const stamp = new Date("2020-01-01T00:00:00Z");
function write(path: string, text: string) {
  writeFileSync(path, text);
  utimesSync(path, stamp, stamp);
}
beforeEach(() => {
  clock.ctimeNs = 1n;
  dir = mkdtempSync(join(tmpdir(), "web-assets-"));
  file = join(dir, "app.js");
  write(file, "old");
  write(join(dir, "other.js"), "unchanged");
  assetVersion(dir);
  vi.mocked(readFileSync).mockClear();
});
afterEach(() => {
  resetAssetVersion();
  rmSync(dir, { recursive: true, force: true });
});

it("detects a same-size atomic replacement with preserved mtime and recovers on rollback", () => {
  expect(assetsUnchanged(0, dir)).toBe(true);
  expect(readFileSync).not.toHaveBeenCalled();
  const next = join(dir, "next");
  write(next, "new");
  expect(statSync(next, { bigint: true }).ino).not.toBe(statSync(file, { bigint: true }).ino);
  renameSync(next, file);
  expect(assetsUnchanged(999, dir)).toBe(true);
  expect(assetsUnchanged(1000, dir)).toBe(false);
  expect(assetsUnchanged(2000, dir)).toBe(false);
  expect(readFileSync).toHaveBeenCalledExactlyOnceWith(file);
  clock.ctimeNs++;
  write(file, "old");
  expect(assetsUnchanged(3000, dir)).toBe(true);
});

it("detects an in-place rewrite with restored mtime by ctime", () => {
  const before = statSync(file, { bigint: true });
  clock.ctimeNs++;
  write(file, "new");
  const after = statSync(file, { bigint: true });
  expect([after.ino, after.size, after.mtimeNs]).toEqual([before.ino, before.size, before.mtimeNs]);
  expect(after.ctimeNs).not.toBe(before.ctimeNs);
  expect(assetsUnchanged(0, dir)).toBe(false);
});

it("rehashes only changed metadata once when the bytes still match", () => {
  utimesSync(file, stamp, new Date("2021-01-01T00:00:00Z"));
  expect(assetsUnchanged(0, dir)).toBe(true);
  expect(assetsUnchanged(1000, dir)).toBe(true);
  expect(readFileSync).toHaveBeenCalledExactlyOnceWith(file);
});

it("rejects additions, removals, same-count renames and a missing directory", () => {
  const extra = join(dir, "extra");
  write(extra, "old");
  expect(assetsUnchanged(0, dir)).toBe(false);
  rmSync(file);
  expect(assetsUnchanged(1000, dir)).toBe(false);
  rmSync(extra);
  expect(assetsUnchanged(2000, dir)).toBe(false);
  rmSync(dir, { recursive: true });
  expect(assetsUnchanged(3000, dir)).toBe(false);
});
