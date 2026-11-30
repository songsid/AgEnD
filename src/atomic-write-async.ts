/** Explicit async persistence. Never substitute this for a no-await authority/commit boundary. */
import { open, rename, unlink, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

export interface AsyncAtomicWriteOptions {
  mode?: number;
  /** Dependency injection for scratch-file durability/latency tests, not a runtime switch. */
  sync?: (file: FileHandle) => Promise<void>;
}

/** A timeout reports failure, never cancellation or proof that an in-flight kernel operation retired. */
export async function persistenceWithin<T>(work: Promise<T>, label: string, timeoutMs = 5_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: persistence drain timed out; shutdown is unconfirmed`)), timeoutMs);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Same durability policy as atomicWriteFileSync: file sync is required, directory sync is best effort. */
export async function atomicWriteFile(path: string, data: string, options: AsyncAtomicWriteOptions = {}): Promise<void> {
  const temp = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  const sync = options.sync ?? (file => file.sync());
  let file: FileHandle | undefined;
  let created = false;
  try {
    file = await open(temp, "wx", options.mode ?? 0o644);
    created = true;
    await file.writeFile(data, "utf8");
    await sync(file);
    await file.close();
    file = undefined;
    await rename(temp, path);
  } catch (error) {
    if (file) await file.close().catch(() => {});
    if (created) await unlink(temp).catch(() => {});
    throw error;
  }
  let directory: FileHandle | undefined;
  try {
    directory = await open(dirname(path), "r");
    await sync(directory);
  } catch { /* Rename committed; keep the existing best-effort directory-sync policy. */ }
  finally { if (directory) await directory.close().catch(() => {}); }
}

/** One owned file, bounded FIFO; capture bytes at invocation, never coalesce or discard a reset. */
export class OrderedAtomicFileWriter {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private queuedBytes = 0;
  private closed = false;
  constructor(private readonly path: string, private readonly options: AsyncAtomicWriteOptions = {}) {}

  write(data: string): Promise<void> {
    const bytes = Buffer.byteLength(data);
    if (this.closed || this.pending >= 128 || bytes + this.queuedBytes > 16 * 1024 * 1024) {
      return Promise.reject(new Error(this.closed ? "Atomic writer is closed" : "Atomic writer capacity exceeded"));
    }
    this.pending++;
    this.queuedBytes += bytes;
    const result = this.tail.then(() => atomicWriteFile(this.path, data, this.options)).finally(() => {
      this.pending--;
      this.queuedBytes -= bytes;
    });
    // The caller observes its own error. A failed write never prevents the next snapshot from being attempted.
    this.tail = result.catch(() => {});
    return result;
  }

  /** Wait for accepted attempts, including failures; only each write's promise proves that snapshot was saved. */
  drain(): Promise<void> { return this.tail; }
  close(): Promise<void> { this.closed = true; return this.drain(); }
}
