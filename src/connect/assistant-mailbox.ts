/** #5422. One explicit recipient per Fleet. A ticket does not subscribe: the
 * first valid resume does. A replacement token never inherits queued data. */
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { INBOX_RETAIN, INBOX_TTL, type InboxPosition } from "../muse-door-inbox.js";
import { sniffUpload, type UploadLimits } from "../web-upload.js";
import { ASSISTANT_FILES_MAX, decodeMessage, encodeMessage, type AssistantRequest, MESSAGE_BYTES, type AssistantDelivery, type AssistantMailbox } from "./assistant-messages.js";

export const STORE_BYTES = 100 * 1024 * 1024;
export class QueuePermissionsError extends Error {}

// The receiver requires an operator-provisioned directory. Fleet creates its own.
export function openStore(dir: string, name: string, requirePrivateQueue = false) {
  if (!requirePrivateQueue) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const parent = lstatSync(dir, { throwIfNoEntry: false });
  if (!parent && requirePrivateQueue) throw new QueuePermissionsError();
  // Never suggest chmod for a link or another user's files.
  if (!parent?.isDirectory() || parent.uid !== process.getuid?.()) throw Error("unsafe-directory");
  if (requirePrivateQueue && (parent.mode & 0o777) !== 0o700) throw new QueuePermissionsError();
  if (parent.mode & 0o077) throw Error("unsafe-directory");
  const path = join(dir, name);
  try { closeSync(openSync(path, "wx", 0o600)); }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
  const st = lstatSync(path);
  if (!st.isFile() || st.nlink !== 1 || st.uid !== parent.uid) throw Error("unsafe-store");
  if (requirePrivateQueue && (st.mode & 0o777) !== 0o600) throw new QueuePermissionsError();
  if (st.mode & 0o077) throw Error("unsafe-store");
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new sqlite.DatabaseSync(path);
  db.exec("PRAGMA synchronous=FULL; PRAGMA secure_delete=ON");
  return db;
}

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* SQLite may already have rolled back. */ }
    throw err;
  }
}

export function attachments(root: string, paths: string[], restricted: boolean, limits?: UploadLimits) {
  let remaining = Math.min(MESSAGE_BYTES, limits?.maxTotalBytes ?? MESSAGE_BYTES);
  if (paths.length > ASSISTANT_FILES_MAX || !root || realpathSync(root) !== resolve(root)) throw Error("files");
  return paths.map(path => {
    const parts = path.split("/");
    if (parts.some(p => !p || p === "." || p.startsWith(".") || /[\\:\0]/.test(p)) ||
        (restricted && !["inbox", "scratch"].includes(parts[0]))) throw Error("path");
    const file = join(root, ...parts);
    if (realpathSync(file) !== file) throw Error("link");
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || !st.size || st.size > remaining || st.size > (limits?.maxFileBytes ?? MESSAGE_BYTES) ||
          realpathSync(file) !== file || (process.platform === "linux" && realpathSync("/proc/self/fd/" + fd) !== file)) throw Error("file");
      remaining -= st.size;
      const data = Buffer.alloc(st.size);
      let offset = 0;
      while (offset < st.size) {
        const n = readSync(fd, data, offset, st.size - offset, null);
        if (!n) throw Error("short");
        offset += n;
      }
      const name = basename(file);
      if (!sniffUpload(data, name)) throw Error("empty");
      return { name, data };
    } finally { closeSync(fd); }
  });
}

interface Feed { token: string; epoch: string; high: number; ack: number }
export type Send = Pick<AssistantDelivery, "sender" | "source" | "id" | "text" | "files">;

export class Occupied extends Error {}

export class FleetMailbox implements AssistantMailbox {
  private store?: DatabaseSync;
  dispatch?: AssistantMailbox["receive"];
  constructor(private home: string, private authorized: (token: string) => boolean, private now = Date.now, private revoked: (token: string) => boolean = () => false) {}
  private get db() {
    if (!this.store) {
      const db = openStore(join(this.home, "assistant-inbox"), "messages.sqlite");
      db.exec(`
        CREATE TABLE IF NOT EXISTS recipient(singleton INTEGER PRIMARY KEY CHECK(singleton=1),token TEXT,epoch TEXT,high INTEGER,ack INTEGER);
        CREATE TABLE IF NOT EXISTS message(seq INTEGER PRIMARY KEY,ts INTEGER,frame BLOB);
        CREATE TABLE IF NOT EXISTS outbound(id TEXT PRIMARY KEY, hash TEXT NOT NULL, ts INTEGER NOT NULL, outcome TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS receipt(id TEXT PRIMARY KEY, hash TEXT, seq INTEGER, ts INTEGER);
      `);
      this.store = db;
    }
    return this.store;
  }
  close() { this.store?.close(); this.store = undefined; }
  private feed() { return this.db.prepare("SELECT * FROM recipient").get() as unknown as Feed | undefined; }
  private clear() { this.db.exec("DELETE FROM message; DELETE FROM outbound; DELETE FROM receipt; DELETE FROM recipient"); }
  forget(token: string) {
    transaction(this.db, () => { if (this.feed()?.token === token) this.clear(); });
  }
  position(token: string) {
    let f = this.feed();
    if (f && this.revoked(f.token)) {
      this.forget(f.token);
      f = undefined;
    }
    if (f && f.token !== token) throw new Occupied();
    if (!this.authorized(token)) throw Error("unavailable");
    return { epoch: f?.epoch ?? randomUUID(), after: f?.ack ?? 0 };
  }
  private expire() {
    this.db.prepare("DELETE FROM message WHERE ts<=?").run(this.now() - INBOX_TTL);
    this.db.prepare("DELETE FROM receipt WHERE ts<=?").run(this.now() - INBOX_TTL);
  }
  enqueue(send: Send) {
    return transaction(this.db, () => {
      const f = this.feed();
      if (!f || !this.authorized(f.token)) throw Error("unavailable");
      this.expire();
      const seq = f.high + 1;

      const frame = encodeMessage({ ...send, type: "delivery", epoch: f.epoch, seq });
      const hash = createHash("sha256").update(JSON.stringify([send.source, send.sender, send.text,
        send.files.map(f => [f.name, f.data.length])]));
      for (const file of send.files) hash.update(file.data);
      const digest = hash.digest("hex");
      const prior = this.db.prepare("SELECT hash,seq FROM receipt WHERE id=?").get(send.id);
      if (prior) {
        if (prior.hash !== digest) throw Error("conflict");
        return { seq: Number(prior.seq), duplicate: true };
      }
      this.db.prepare("INSERT INTO message VALUES(?,?,?)").run(seq, this.now(), frame);
      this.db.prepare("INSERT INTO receipt VALUES(?,?,?,?)").run(send.id, digest, seq, this.now());
      this.db.prepare("UPDATE recipient SET high=?").run(seq);
      this.db.prepare("DELETE FROM receipt WHERE seq<=?").run(seq - INBOX_RETAIN);
      this.db.prepare(`DELETE FROM message WHERE seq IN (
        SELECT seq FROM (SELECT seq,sum(length(frame)) OVER (ORDER BY seq DESC) AS bytes FROM message)
        WHERE bytes>? OR seq<=?)`).run(STORE_BYTES, seq - INBOX_RETAIN);
      return { seq, duplicate: false };
    });
  }
  next(token: string, cursor: InboxPosition, ticketEpoch: string): ReturnType<AssistantMailbox["next"]> {
    if (!this.authorized(token)) throw Error("unavailable");
    const f = this.feed();
    if (!f) {
      if (cursor.epoch !== ticketEpoch || cursor.after !== 0) return { type: "gap", epoch: ticketEpoch, oldest: 1, high: 0 };
      this.db.prepare("INSERT INTO recipient VALUES(1,?,?,0,0)").run(token, cursor.epoch);
      return { type: "page", epoch: cursor.epoch, oldest: 1, high: 0 };
    }
    if (token !== f.token) throw Error("unavailable");
    this.expire();
    const oldest = Number(this.db.prepare("SELECT min(seq) AS n FROM message").get()?.n ?? f.high + 1);
    const bounds = { epoch: f.epoch, oldest, high: f.high };
    if (cursor.epoch !== f.epoch || cursor.after < oldest - 1 || cursor.after > f.high) return { type: "gap", ...bounds };
    const row = this.db.prepare("SELECT frame FROM message WHERE seq=?").get(cursor.after + 1);
    return { type: "page", ...bounds, delivery: row ? decodeMessage(Buffer.from(row.frame as Uint8Array), "delivery") : undefined };
  }
  acknowledge(token: string, p: InboxPosition) {
    this.db.prepare("UPDATE recipient SET ack=max(ack,?) WHERE token=? AND epoch=? AND high>=?").run(p.after, token, p.epoch, p.after);
  }
  /** Persist an uncertain outcome before handoff. A crash or disconnect never
   * causes an automatic second send. IDs are scoped to the enrolled token. */
  async receive(token: string, request: AssistantRequest, current: () => boolean) {
    const valid = () => current() && this.authorized(token) && this.feed()?.token === token;
    if (!this.dispatch || !valid()) return "refused" as const;
    const hash = createHash("sha256").update(encodeMessage(request)).digest("hex");
    const prior = transaction(this.db, () => {
      this.db.prepare("DELETE FROM outbound WHERE ts<=?").run(this.now() - INBOX_TTL);
      const row = this.db.prepare("SELECT hash,outcome FROM outbound WHERE id=?").get(request.id);
      if (row) return row.hash === hash ? row.outcome as "accepted" | "uncertain" | "refused" : "refused";
      if (Number(this.db.prepare("SELECT count(*) AS n FROM outbound").get()?.n) >= INBOX_RETAIN) return "refused";
      this.db.prepare("INSERT INTO outbound VALUES(?,?,?,'uncertain')").run(request.id, hash, this.now());
    });
    if (prior) return prior;
    const result = await this.dispatch(token, request, valid).catch(() => "uncertain" as const);
    if (valid()) this.db.prepare("UPDATE outbound SET outcome=? WHERE id=? AND hash=?").run(result, request.id, hash);
    return result;
  }
}
