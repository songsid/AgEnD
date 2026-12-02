/** Offline only: injected journal latency on private scratch files. No fleet or host disk tuning. */
import { Worker } from "node:worker_threads";
import { fsyncSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { atomicWriteFileSync } from "../../../src/atomic-write.js";
import { atomicWriteFile } from "../../../src/atomic-write-async.js";

export async function reproduce(delayMs = 300) {
  const root = mkdtempSync(join(tmpdir(), "agend-fsync-stall-"));
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads');
    const { fsyncSync } = require('node:fs');
    parentPort.on('message', ({ fd, delay }) => {
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay); fsyncSync(fd); parentPort.postMessage({ok:true}); }
      catch (e) { parentPort.postMessage({ok:false, message:e.message}); }
    });`, { eval: true });
  try {
    await new Promise<void>((resolve, reject) => { worker.once("online", resolve); worker.once("error", reject); });
    async function sample(write: () => Promise<void> | void) {
      let last = performance.now(), maximumGapMs = 0, ticks = 0, stalls = 0;
      const heartbeat = setInterval(() => {
        const now = performance.now(), gap = now - last; last = now;
        maximumGapMs = Math.max(maximumGapMs, gap); ticks++; if (gap >= delayMs / 2) stalls++;
      }, 5);
      const start = performance.now();
      try { await write(); await new Promise(resolve => setTimeout(resolve, 20)); }
      finally { clearInterval(heartbeat); }
      return { elapsedMs: Math.round(performance.now() - start), maximumGapMs: Math.round(maximumGapMs), ticks, stalls };
    }
    const before = await sample(() => atomicWriteFileSync(join(root, "sync"), "scratch", { fsync: fd => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs); fsyncSync(fd);
    } }));
    const after = await sample(() => atomicWriteFile(join(root, "async"), "scratch", { sync: file => new Promise<void>((resolve, reject) => {
      const done = (result: { ok: boolean; message?: string }) => { cleanup(); result.ok ? resolve() : reject(Error(result.message)); };
      const error = (reason: Error) => { cleanup(); reject(reason); };
      const cleanup = () => { worker.off("message", done); worker.off("error", error); };
      worker.once("message", done); worker.once("error", error); worker.postMessage({ fd: file.fd, delay: delayMs });
    }) }));
    return { delayMs, before, after };
  } finally { await worker.terminate(); rmSync(root, { recursive: true, force: true }); }
}

if (process.argv[1]?.endsWith("reproduce.mts")) console.log(JSON.stringify(await reproduce(), null, 2));
