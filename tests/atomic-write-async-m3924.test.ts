import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFile, OrderedAtomicFileWriter } from "../src/atomic-write-async.js";

const nonce = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("node:crypto", async importOriginal => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomBytes: (size: number) => nonce.value ? Buffer.from(nonce.value, "hex") : actual.randomBytes(size) };
});

const roots: string[] = [];
function target() { const root = mkdtempSync(join(tmpdir(), "agend-async-atomic-")); roots.push(root); return join(root, "state.json"); }
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
afterEach(() => { nonce.value = undefined; for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("async atomic durability and owned FIFO", () => {
  it("keeps old bytes until the file sync completes; waits for directory sync too", async () => {
    const path = target(); writeFileSync(path, "old");
    const fileGate = gate(), dirGate = gate(), enteredFile = gate(), enteredDir = gate();
    const write = atomicWriteFile(path, "new", { mode: 0o600, sync: async file => {
      if ((await file.stat()).isFile()) { expect(readFileSync(path, "utf8")).toBe("old"); enteredFile.release(); await fileGate.promise; }
      else { expect(readFileSync(path, "utf8")).toBe("new"); enteredDir.release(); await dirGate.promise; }
      await file.sync();
    } });
    let done = false; void write.then(() => { done = true; });
    await enteredFile.promise; expect(done).toBe(false); fileGate.release();
    await enteredDir.promise; expect(done).toBe(false); dirGate.release(); await write;
    expect(statSync(path).mode & 0o777).toBe(0o600);
    if (process.getuid) expect(statSync(path).uid).toBe(process.getuid());
    expect(readdirSync(join(path, ".."))).toEqual(["state.json"]);
  });

  it("a failed file sync leaves old state and no temp; directory failure remains best effort", async () => {
    const path = target(); writeFileSync(path, "old");
    await expect(atomicWriteFile(path, "bad", { sync: async () => { throw Error("injected sync failure"); } })).rejects.toThrow("injected");
    expect(readFileSync(path, "utf8")).toBe("old");
    expect(readdirSync(join(path, ".."))).toEqual(["state.json"]);
    await atomicWriteFile(path, "new", { sync: async file => {
      if ((await file.stat()).isDirectory()) throw Error("directory unsupported");
      await file.sync();
    } });
    expect(readFileSync(path, "utf8")).toBe("new");
  });

  it("orders complete writes including a lower sequence reset, and drains before close", async () => {
    const path = target(), blocked = gate(), entered = gate(); let calls = 0;
    const writer = new OrderedAtomicFileWriter(path, { sync: async file => {
      if (++calls === 1) { entered.release(); await blocked.promise; }
      await file.sync();
    } });
    const first = writer.write("900"), reset = writer.write("12"), latest = writer.write("13");
    await entered.promise; let closed = false;
    const closing = writer.close().then(() => { closed = true; });
    await expect(writer.write("late")).rejects.toThrow("closed");
    await new Promise(resolve => setImmediate(resolve)); expect(closed).toBe(false);
    blocked.release(); await Promise.all([first, reset, latest, closing]);
    expect(readFileSync(path, "utf8")).toBe("13"); expect(calls).toBe(6);
  });

  it("failure rejects its caller and does not poison later snapshots", async () => {
    const path = target(); let calls = 0;
    const writer = new OrderedAtomicFileWriter(path, { sync: async file => {
      if (++calls === 1) throw Error("one failed sync"); await file.sync();
    } });
    const failed = expect(writer.write("bad")).rejects.toThrow("one failed");
    const good = writer.write("good"); await failed; await good; await writer.close();
    expect(readFileSync(path, "utf8")).toBe("good");
  });

  it("a failed middle snapshot cannot poison or overtake the last invocation", async () => {
    const path = target(), blocked = gate(), entered = gate(); let files = 0;
    const writer = new OrderedAtomicFileWriter(path, { sync: async file => {
      if ((await file.stat()).isFile()) {
        if (++files === 1) { entered.release(); await blocked.promise; }
        if (files === 2) throw Error("middle failed");
      }
      await file.sync();
    } });
    const first = writer.write("first"); await entered.promise;
    const middle = expect(writer.write("middle")).rejects.toThrow("middle failed");
    const last = writer.write("last");
    await new Promise(resolve => setTimeout(resolve, 20)); expect(files).toBe(1);
    blocked.release();
    await Promise.all([first, middle, last]); await writer.close();
    expect(readFileSync(path, "utf8")).toBe("last"); expect(files).toBe(3);
  });

  it("a crash-left temp cannot prevent later writes, and is not swept as somebody else's file", async () => {
    const path = target(), leftover = `${path}.123.old.tmp`;
    writeFileSync(leftover, "uncommitted");
    await atomicWriteFile(path, "committed");
    expect(readFileSync(path, "utf8")).toBe("committed");
    expect(readFileSync(leftover, "utf8")).toBe("uncommitted");
  });

  it("a failed exclusive create never deletes the pre-existing temp it did not create", async () => {
    const path = target(); nonce.value = "1122334455667788";
    const collision = `${path}.${process.pid}.${nonce.value}.tmp`;
    writeFileSync(collision, "another operation owns this");
    await expect(atomicWriteFile(path, "new")).rejects.toMatchObject({ code: "EEXIST" });
    expect(readFileSync(collision, "utf8")).toBe("another operation owns this");
  });

  it("refuses excess queued bytes without disturbing accepted writes", async () => {
    const path = target(), blocked = gate(), entered = gate(); let first = true;
    const writer = new OrderedAtomicFileWriter(path, { sync: async file => {
      if (first) { first = false; entered.release(); await blocked.promise; } await file.sync();
    } });
    const writing = writer.write("ok"); await entered.promise;
    await expect(writer.write("x".repeat(16 * 1024 * 1024))).rejects.toThrow("capacity");
    blocked.release(); await writing; await writer.close(); expect(readFileSync(path, "utf8")).toBe("ok");
  });
});
