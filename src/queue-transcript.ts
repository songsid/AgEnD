/** The native queue holds a draft until the CLI writes a user entry. Only the
 * current launch's conversation can prove that transition. Never pick the
 * newest transcript in the folder, where two agents can share a workspace. */
import { openCodeCheckpoint, openCodeReader } from "./opencode2-queue.js";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { checkpointGrokDelivery } from "./grok-delivery-proof.js";
import { antigravityAgentHome, AGY_UUID_RE } from "./backend/antigravity-home.js";
import { TranscriptDeltaReader } from "./transcript-delta-reader.js";
import type { LocalQueuedHandoff } from "./queued-handoffs.js";

export interface QueueSource { sessionId: string; dev: number; ino: number }

export async function queueCheckpoint(input: {
  backend: string; instanceDir: string; cwd: string; sessionId: string | null; current(): boolean;
}): Promise<{ path: string; offset: number; queueSource: QueueSource } | null> {
  const { sessionId, backend } = input;
  if (!sessionId || !input.current()) return null;
  if (backend === "opencode2") return openCodeCheckpoint(sessionId);
  if (!AGY_UUID_RE.test(sessionId)) return null;
  const grok = backend === "grok" ? await checkpointGrokDelivery(input) : null;
  const path = backend === "antigravity"
    ? join(antigravityAgentHome(input.instanceDir), "brain", sessionId, ".system_generated", "logs", "transcript.jsonl")
    : grok?.path;
  if (!path || !input.current()) return null;
  // A busy turn must already have a transcript. Require a complete boundary;
  // a CLI appending a partial record gets next-turn delivery instead.
  try {
    const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = await fh.stat();
      if (!st.isFile() || !st.size || (grok && st.size !== grok.offset)) return null;
      const last = Buffer.alloc(1);
      if ((await fh.read(last, 0, 1, st.size - 1)).bytesRead !== 1 || last[0] !== 10) return null;
      if (grok && !await grok.ownedGrok.readChunk(st.size - 1, 1)) return null;
      if (!input.current()) return null;
      return { path, offset: st.size, queueSource: { sessionId, dev: st.dev, ino: st.ino } };
    } finally { await fh.close(); }
  } catch { return null; }
}

export function queueReader(entry: LocalQueuedHandoff) {
  if (entry.backend === "opencode2") return openCodeReader(entry);
  const source = entry.queueSource;
  if (!source || !AGY_UUID_RE.test(source.sessionId)) throw Error("Missing queue transcript identity");
  return new TranscriptDeltaReader(entry.path, entry.offset, entry.backend,
    { marker: entry.marker, wire: entry.wire, queueSession: source.sessionId }, source);
}

/** A missing marker alone cannot authorize replay. A resumed CLI could still
 * drain its queue. Read only complete records from the original file and
 * surface an unsettled delivery if positive proof is missing. */
export async function queueRestartProof(entry: LocalQueuedHandoff): Promise<"user" | "unavailable"> {
  const reader = queueReader(entry);
  // Same 64 MiB bound as restart reconciliation, in bounded forward looks.
  for (let i = 0; i < 256; i++) {
    const pos = reader.readPosition;
    const result = await reader.look();
    if (result === "user") return result;
    if (result !== "no-match" || reader.readPosition === pos) break;
  }
  return "unavailable";
}
