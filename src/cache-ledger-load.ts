import { readFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { emptyLedger, reviveLedger, type Ledger } from "./cache-ledger.js";
import type { LedgerChunk } from "./cache-ledger-worker.js";

export async function loadLedger(path: string): Promise<Ledger> {
  const bytes = await readFile(path).catch(() => null);
  if (!bytes) return emptyLedger();
  if (bytes.length < 256 * 1024) {
    try { return reviveLedger(JSON.parse(bytes.toString("utf8"))); }
    catch { return emptyLedger(); }
  }

  // Transfer an owned buffer. Never detach a pooled Buffer or clone its neighbours.
  const buffer = new ArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  const options = { execArgv: [], transferList: [buffer], workerData: { bytes: buffer } };
  const worker = import.meta.url.endsWith(".ts")
    ? new Worker(`const {workerData}=require("node:worker_threads");import("tsx/esm/api").then(({tsImport})=>tsImport(workerData.entry,workerData.entry));`,
      { ...options, eval: true, workerData: { bytes: buffer, entry: new URL("./cache-ledger-worker.ts", import.meta.url).href } })
    : new Worker(new URL("./cache-ledger-worker.js", import.meta.url), options);

  // Reuse the v2 validator, including its null-prototype dictionaries. Never
  // publish partial cursors or interpret worker failure as an empty ledger.
  let ledger: Ledger | undefined;
  try {
    return await new Promise<Ledger>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("messageerror", reject);
      worker.once("exit", () => reject(new Error("Ledger worker exited before completing the load")));
      worker.on("message", (chunk: LedgerChunk | null) => {
        if (!chunk) return resolve(ledger ?? emptyLedger());
        try {
          const part = reviveLedger(chunk.data, true);
          // Each generation begins with its own validated header.
          if (!ledger) ledger = part;
          else if (chunk.candidate && !ledger.codexRebuild) ledger.codexRebuild = part;
          else {
            const target = chunk.candidate ? ledger.codexRebuild! : ledger;
            Object.assign(target.files, part.files);
            Object.assign(target.hours, part.hours);
            target.gaps.push(...part.gaps);
            if (target.codexEvents) Object.assign(target.codexEvents, part.codexEvents);
          }
          worker.postMessage(null);
        } catch (error) { reject(error); }
      });
    });
  } finally { await worker.terminate(); }
}
