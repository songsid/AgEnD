/**
 * M-4350 (#5082 review r6): a process's identity — "gone" only when provably gone; a read that fails for any other
 * reason is "can't tell" (null), never taken as gone (the delete then signals nothing).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ fail: null as null | string }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, readFile: (async (path: unknown, ...rest: unknown[]) => {
    if (reads.fail && String(path).startsWith("/proc/") && String(path).endsWith("/stat") && String(path) !== "/proc/self/stat")
      throw Object.assign(new Error(reads.fail), { code: reads.fail });
    return (real.readFile as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof real.readFile };
});
import { groupMembers, processStart } from "../src/worktree-in-use.js";

const linux = process.platform === "linux";
afterEach(() => { reads.fail = null; });

describe.runIf(linux)("processStart and groupMembers (Linux)", () => {
  it("this process: its start time; the same on a second read", async () => {
    const a = await processStart(process.pid), b = await processStart(process.pid);
    expect(a).toEqual({ start: expect.stringMatching(/^\d+$/) });
    expect(b).toEqual(a);
  });
  it("no such process: gone", async () => {
    reads.fail = "ENOENT";
    expect(await processStart(process.pid)).toBe("gone");
  });
  it("a read refused, or failing otherwise: can't tell (null), never gone", async () => {
    for (const code of ["EACCES", "EPERM", "EIO"]) {
      reads.fail = code;
      expect(await processStart(process.pid), code).toBeNull();
    }
  });
  it("a group's members: listed with their start times; a failed listing is null, not empty", async () => {
    const pgid = Number((await import("node:fs")).readFileSync("/proc/self/stat", "utf8").split(") ")[1]!.split(" ")[2]);
    const members = await groupMembers(pgid);
    expect(members!.some(([pid]) => pid === process.pid)).toBe(true);
    reads.fail = "EACCES";
    expect(await groupMembers(pgid)).toBeNull();
  });
});
