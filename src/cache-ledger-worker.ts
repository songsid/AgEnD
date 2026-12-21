import { parentPort, workerData } from "node:worker_threads";
import type { Ledger } from "./cache-ledger.js";

// Keep the large parse, key enumeration and temporary arrays off the Fleet loop.
// Send only one chunk at a time. A single structured clone of the whole ledger
// would reintroduce a long synchronous deserialize on the receiving thread.
export type LedgerChunk = { candidate: boolean; data: Partial<Ledger> };
const port = parentPort!;
function* chunks(raw: Ledger, candidate = false): Generator<LedgerChunk> {
  if (raw?.v !== 2) return;
  const { v, spv, codexMethod, codexGapFloor, writesSeen } = raw;
  const header = { v, spv, codexMethod, codexGapFloor, writesSeen };
  yield { candidate, data: header };
  for (const key of ["files", "hours", "codexEvents"] as const) {
    if (key === "codexEvents" && codexMethod !== 1) continue;
    const entries = Object.entries(raw[key] ?? {});
    const size = key === "hours" ? 32 : 512;
    for (let i = 0; i < entries.length; i += size) {
      yield { candidate, data: { ...header, [key]: Object.fromEntries(entries.slice(i, i + size)) } };
    }
  }
  if (Array.isArray(raw.gaps)) {
    for (let i = 0; i < raw.gaps.length; i += 512) {
      yield { candidate, data: { ...header, gaps: raw.gaps.slice(i, i + 512) } };
    }
  }
  if (!candidate && raw.codexRebuild?.codexMethod === 1) yield* chunks(raw.codexRebuild, true);
}

let raw: Ledger;
try { raw = JSON.parse(Buffer.from(workerData.bytes).toString("utf8")); }
catch { raw = { v: 2 } as Ledger; }
const parts = chunks(raw);
function send(): void {
  const part = parts.next();
  port.postMessage(part.done ? null : part.value);
  if (part.done) port.close();
  else port.once("message", send);
}
send();
