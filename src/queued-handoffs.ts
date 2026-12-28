/**
 * #3030: messages handed to a busy CLI's own input queue (Claude Code, Codex) that the CLI has not taken yet.
 *
 * A hand-off is accepted by the CLI's queue long before a turn consumes it, and that queue lives only in the CLI
 * process: an `agend stop` / restart / update (or a crash) before the running turn ends drops it, and nothing in AgEnD
 * knew. Each such hand-off is recorded here before AgEnD calls it handed off, and removed once the CLI's transcript
 * shows it taken (or once it is settled after a restart). What is still here when the instance's next CLI comes up was
 * held by a CLI that is gone: the daemon checks its transcript from the hand-off's checkpoint and redelivers it once
 * only when the transcript proves it was never taken (ownership is evidence: never pasted twice).
 *
 * One small JSON file per instance (`queued-handoffs.json` in the instance directory), written atomically. Entries hold
 * what a redelivery needs (the inbound content and its channel metadata) and the transcript checkpoint taken before
 * the paste.
 *
 * M-2403: a native (Windows) or remote pane has no local transcript file. Its record keeps the runtime transcript
 * reference instead (`runtime`: the pane, its launch and the cursor before the paste), read through the runner. Such a
 * CLI may outlive the coordinator (the runner keeps it), so its record is never redelivered: a later CLI settles it by
 * positive proof (taken), watches it again while the same launch still holds its queue, or reports it unverifiable.
 */
import { busyQueueReleases } from "./cli-registry.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { validateRuntimeTranscriptReference, type RuntimeTranscriptReference } from "./runtime-pane-transcript-protocol.js";

export const QUEUED_HANDOFFS_FILE = "queued-handoffs.json";
/** Entries kept per instance; past this the oldest goes (logged by the caller). */
export const QUEUED_HANDOFFS_MAX = 50;
/** A redelivered message lost again is redelivered again, at most this many times in all. */
export const QUEUED_HANDOFF_MAX_REDELIVERIES = 3;

interface QueuedHandoffBase {
  id: string;
  /** The unique leading marker of the pasted body: `[agend-delivery-id:…]`, `[hid:…]` or legacy `[agend-human-id:…]`. */
  marker: string;
  backend: string;
  /** The inbound as pushChannelMessage got it: a redelivery goes through it again. */
  content: string;
  /** New entries retain exact prepared bytes; older records keep their existing formatter path. */
  wire?: string;
  meta: Record<string, string>;
  /** The CLI that held it: `${bootId}:${spawnGeneration}`. Settled only by a later CLI. */
  holder: string;
  createdAt: number;
  redeliveries: number;
  /** M-4293: a message a sign-in failure swallowed: when it first arrived. Redelivered with a note, or past 24 h not at all. */
  signInHeldAt?: number;
}
/** A local CLI's record: the transcript file and its offset before the paste. */
export interface LocalQueuedHandoff extends QueuedHandoffBase {
  queueSource?: import("./queue-transcript.js").QueueSource;
  queueAttempt?: { deliveryId: string; bootId: string; attemptNo: number };
  path: string;
  offset: number;
  runtime?: never;
  unwritten?: never;
}
/** M-2403: a native or remote pane's record: its runtime transcript reference (the cursor before the paste). */
export interface RuntimeQueuedHandoff extends QueuedHandoffBase { runtime: RuntimeTranscriptReference; path?: never; offset?: never; unwritten?: never }
/**
 * M-4446: a person's message the daemon held (waiting for the CLI to start or for its prompt) when a stop fenced its
 * writes: never written to any pane, so there is no transcript to judge and nothing the next CLI could already have.
 * The next CLI sends it once; the redelivery's own record (or its removal) takes over right before its paste.
 */
export interface UnwrittenQueuedHandoff extends QueuedHandoffBase { unwritten: true; path?: never; offset?: never; runtime?: never }
export type QueuedHandoff = LocalQueuedHandoff | RuntimeQueuedHandoff | UnwrittenQueuedHandoff;

function validRuntime(v: unknown): boolean {
  try { validateRuntimeTranscriptReference(v); return true; } catch { return false; }
}

function validQueueSource(value: unknown, backend: string): boolean {
  if (!value || typeof value !== "object") return false;
  const source = value as Record<string, unknown>;
  return typeof source.sessionId === "string" && (backend === "opencode2" ? /^ses_[A-Za-z0-9]{26}$/.test(source.sessionId) : /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(source.sessionId))
    && Number.isSafeInteger(source.dev) && Number.isSafeInteger(source.ino);
}

function isEntry(v: unknown): v is QueuedHandoff {
  if (!v || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  const local = typeof e.path === "string" && Number.isSafeInteger(e.offset) && (e.offset as number) >= 0 && e.runtime === undefined && e.unwritten === undefined;
  const runtime = e.path === undefined && e.offset === undefined && e.unwritten === undefined && validRuntime(e.runtime);
  const unwritten = e.unwritten === true && e.path === undefined && e.offset === undefined && e.runtime === undefined;
  return typeof e.id === "string" && typeof e.marker === "string" && typeof e.backend === "string"
    && (local || runtime || unwritten)
    && (e.queueSource === undefined || (local && busyQueueReleases(e.backend) !== undefined && validQueueSource(e.queueSource, e.backend)))
    && typeof e.content === "string" && (e.wire === undefined || typeof e.wire === "string") && !!e.meta && typeof e.meta === "object" && !Array.isArray(e.meta)
    && Object.values(e.meta as object).every(x => typeof x === "string")
    && typeof e.holder === "string" && typeof e.createdAt === "number" && Number.isSafeInteger(e.redeliveries)
    && (e.signInHeldAt === undefined || (Number.isSafeInteger(e.signInHeldAt) && (e.signInHeldAt as number) > 0));
}

export class QueuedHandoffStore {
  private readonly path: string;
  constructor(instanceDir: string) { this.path = join(instanceDir, QUEUED_HANDOFFS_FILE); }

  /** Every readable entry; an unreadable file reads as none (logged by the caller through `readError`). */
  list(): QueuedHandoff[] {
    let text: string;
    try { text = readFileSync(this.path, "utf-8"); } catch { return []; }
    try {
      const parsed = JSON.parse(text) as unknown;
      return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
    } catch { return []; }
  }

  private write(entries: QueuedHandoff[]): void {
    atomicWriteFileSync(this.path, JSON.stringify(entries) + "\n", { mode: 0o600 });
  }

  /** Adds (or replaces, by id) an entry; returns the entries dropped for the cap, oldest first. */
  put(entry: QueuedHandoff): QueuedHandoff[] {
    const entries = this.list().filter(e => e.id !== entry.id);
    entries.push(entry);
    const dropped = entries.length > QUEUED_HANDOFFS_MAX ? entries.splice(0, entries.length - QUEUED_HANDOFFS_MAX) : [];
    this.write(entries);
    return dropped;
  }

  /** Removes an entry; true when it was there. */
  remove(id: string): boolean {
    const entries = this.list();
    const rest = entries.filter(e => e.id !== id);
    if (rest.length === entries.length) return false;
    this.write(rest);
    return true;
  }

  get(id: string): QueuedHandoff | undefined { return this.list().find(e => e.id === id); }
}
