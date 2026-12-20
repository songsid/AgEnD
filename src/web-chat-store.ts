/**
 * #1565: the web chat's history on the local disk, so it survives a fleet restart — the latest messages per instance
 * (the same bounds as in memory: 500 messages, about 1 MB of text), one file per instance:
 * `<AGEND_HOME>/workspaces/<instance>/web-chat.json`, mode 0600, next to the instance's other files.
 *
 * Writes never block the fleet loop: they are debounced per instance, one in flight at a time, and go through
 * fs.promises — a temporary file, fsync, then rename, so a crash leaves either the old file or the new one, never half
 * of one. Reading happens once, at fleet start, for the instances that are configured; a file that is too large, not
 * JSON, or not ours in shape is skipped with one log line and never stops the fleet.
 */
import { closeSync, existsSync, openSync, readFileSync, fstatSync } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { constants } from "node:fs";
import type { StoredWebChatMessage } from "./web-chat-history.js";

export const WEB_CHAT_FILE = "web-chat.json";
/** A file larger than this is not read (the bounds keep a real one far smaller). */
export const WEB_CHAT_FILE_MAX_BYTES = 8 * 1024 * 1024;
const FORMAT = 1;

export interface WebChatStoreLogger { warn(obj: unknown, msg?: string): void; debug?(obj: unknown, msg?: string): void }

export interface WebChatStoreFs {
  mkdir: typeof mkdir;
  open: typeof open;
  rename: typeof rename;
  unlink: typeof unlink;
}

const DEFAULT_FS: WebChatStoreFs = { mkdir, open, rename, unlink };

/** The rule instance paths are held to: no separator, no control character, no traversal. */
export function isSafeInstanceDirName(name: string): boolean {
  return typeof name === "string" && name.length > 0 && name.length <= 128 && !/[/\\\u0000-\u001f\u007f]/.test(name) && name !== "." && !name.includes("..");
}

export class WebChatDiskStore {
  private readonly home: string;
  private readonly logger: WebChatStoreLogger;
  private readonly debounceMs: number;
  private readonly fs: WebChatStoreFs;
  /**
   * Who the instance is now: a fleet agent's working directory, a ClassicBot room's channel. Written with the file
   * and required to match when it is read, so a later instance that only shares the name (deleted while the fleet was
   * down, then created again elsewhere) never gets another one's history. Null: not configured — not written.
   */
  private readonly ownerOf: (instance: string) => string | null;
  /** Monotonic per-instance generation, bumped on every remove() so any older write sees it is stale even if the name is reused. */
  private readonly gen = new Map<string, number>();
  /** instance → its pending debounced write timer, queued resnapshot flag, and latest snapshot callback. */
  private readonly pending = new Map<string, { timer: ReturnType<typeof setTimeout> | null; again: boolean; snapshot: () => StoredWebChatMessage[] }>();
  /** instance → currently executing disk op (write or remove); serialized per instance and always drained by flush(). */
  private readonly active = new Map<string, Promise<void>>();

  constructor(opts: { home: string; logger: WebChatStoreLogger; debounceMs?: number; ownerOf: (instance: string) => string | null; fs?: WebChatStoreFs }) {
    this.home = opts.home;
    this.ownerOf = opts.ownerOf;
    this.logger = opts.logger;
    this.debounceMs = opts.debounceMs ?? 300;
    this.fs = opts.fs ?? DEFAULT_FS;
  }

  pathOf(instance: string): string | null {
    return isSafeInstanceDirName(instance) ? join(this.home, "workspaces", instance, WEB_CHAT_FILE) : null;
  }

  /**
   * The stored messages of one instance, as written (validated later by the history), or null: no file, or one that
   * is skipped (too large, unreadable, not JSON, not ours, another instance's) — said once in the log.
   */
  load(instance: string): unknown[] | null {
    const path = this.pathOf(instance);
    if (!path || !existsSync(path)) return null;
    let text: string;
    try {
      const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.size > WEB_CHAT_FILE_MAX_BYTES) {
          this.logger.warn({ instance, path, size: st.size }, "web chat history: file skipped (not a file, or too large)");
          return null;
        }
        text = readFileSync(fd, "utf-8");
      } finally { closeSync(fd); }
    } catch (err) {
      this.logger.warn({ instance, path, err: (err as Error).message }, "web chat history: file skipped (unreadable)");
      return null;
    }
    let data: unknown;
    try { data = JSON.parse(text); } catch {
      this.logger.warn({ instance, path }, "web chat history: file skipped (not JSON)");
      return null;
    }
    const d = data as { format?: unknown; instance?: unknown; owner?: unknown; messages?: unknown };
    if (!d || typeof d !== "object" || d.format !== FORMAT || d.instance !== instance || !Array.isArray(d.messages)) {
      this.logger.warn({ instance, path }, "web chat history: file skipped (not this instance's web chat history)");
      return null;
    }
    const owner = this.ownerOf(instance);
    if (owner === null || d.owner !== owner) {
      this.logger.warn({ instance, path }, "web chat history: file skipped (written for another instance of this name)");
      return null;
    }
    return d.messages;
  }

  /** The instance's history changed: write it soon (debounced; serialized per instance; the latest snapshot wins). */
  schedule(instance: string, snapshot: () => StoredWebChatMessage[]): void {
    if (!this.pathOf(instance)) return;
    let p = this.pending.get(instance);
    if (!p) { p = { timer: null, again: false, snapshot }; this.pending.set(instance, p); }
    p.snapshot = snapshot;
    if (this.active.has(instance)) { p.again = true; return; }
    if (p.timer) return;
    p.timer = setTimeout(() => { p!.timer = null; this.startWrite(instance); }, this.debounceMs);
    p.timer.unref?.();
  }

  private startWrite(instance: string): void {
    const p = this.pending.get(instance);
    if (!p || this.active.has(instance)) return;
    const writeGen = this.gen.get(instance) ?? 0;
    const messages = p.snapshot();
    p.again = false;
    const op = this.writeFile(instance, messages, writeGen).catch((err) => {
      this.logger.warn({ instance, err: (err as Error).message }, "web chat history: could not be written");
    }).finally(() => {
      if (this.active.get(instance) === op) this.active.delete(instance);
      const cur = this.pending.get(instance);
      if (cur && cur.again && !this.active.has(instance)) {
        this.startWrite(instance);
      } else if (cur && !cur.timer && !cur.again) {
        this.pending.delete(instance);
      }
    });
    this.active.set(instance, op);
  }

  private async writeFile(instance: string, messages: StoredWebChatMessage[], writeGen: number): Promise<void> {
    const path = this.pathOf(instance)!;
    const owner = this.ownerOf(instance);
    if (owner === null) return;                       // not a configured instance: nothing to keep it for
    if ((this.gen.get(instance) ?? 0) !== writeGen) return;
    const dir = join(this.home, "workspaces", instance);
    await this.fs.mkdir(dir, { recursive: true, mode: 0o700 });
    if ((this.gen.get(instance) ?? 0) !== writeGen) return;
    const tmp = `${path}.tmp-${process.pid}`;
    const body = JSON.stringify({ format: FORMAT, instance, owner, messages });
    const fh = await this.fs.open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      await fh.writeFile(body, "utf-8");
      await fh.sync();
    } finally { await fh.close(); }
    if ((this.gen.get(instance) ?? 0) !== writeGen) { await this.fs.unlink(tmp).catch(() => {}); return; }
    await this.fs.rename(tmp, path);
  }

  /** Every pending write and removal done (tests; a clean shutdown). */
  async flush(): Promise<void> {
    for (;;) {
      for (const [instance, p] of [...this.pending.entries()]) {
        if (p.timer) { clearTimeout(p.timer); p.timer = null; this.startWrite(instance); }
        else if (p.again && !this.active.has(instance)) { this.startWrite(instance); }
      }
      const running = [...this.active.values()];
      if (running.length) {
        await Promise.all(running);
        continue;
      }
      if (![...this.pending.values()].some((p) => p.timer || p.again)) return;
    }
  }

  /** The instance is gone: no further write, and the file (and any temporary one of ours) is deleted. */
  async remove(instance: string): Promise<void> {
    const path = this.pathOf(instance);
    if (!path) return;
    this.gen.set(instance, (this.gen.get(instance) ?? 0) + 1);
    const p = this.pending.get(instance);
    if (p?.timer) { clearTimeout(p.timer); p.timer = null; }
    this.pending.delete(instance);
    const prev = this.active.get(instance) ?? Promise.resolve();
    const op = prev.then(async () => {
      await this.fs.unlink(path).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") this.logger.warn({ instance, err: err.message }, "web chat history: could not be deleted"); });
      await this.fs.unlink(`${path}.tmp-${process.pid}`).catch(() => {});
    }).finally(() => {
      if (this.active.get(instance) === op) this.active.delete(instance);
      const cur = this.pending.get(instance);
      if (cur && cur.again && !this.active.has(instance)) {
        this.startWrite(instance);
      }
    });
    this.active.set(instance, op);
    await op;
  }
}
