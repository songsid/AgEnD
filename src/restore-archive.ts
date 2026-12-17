/** Stopped-Fleet restore format. No tar extraction or shell, including for CLI-owned paths. */
import {
  closeSync, constants, createReadStream, createWriteStream, existsSync, fsyncSync,
  linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync,
  realpathSync, rmSync, rmdirSync, statfsSync, statSync, unlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import Database from "better-sqlite3";
import { ensureAgendHome } from "./agend-home.js";
import { readCurrent } from "./update-journal.js";
import { takeExclusiveLease, STATE_LEASE_FILE } from "./state-lease.js";
import { ArchiveDetail, planRestore, restorePath, type Source } from "./restore-plan.js";

const MAGIC = Buffer.from("AgEnD-restore-v1\n");
const MAX_HEADER = 8 * 1024 ** 2;
const MAX_BYTES = 128 * 1024 ** 3;
const STOP = "Stop the Fleet and its CLIs first.";
function archiveFailure(operation: "export" | "import", error: unknown): never {
  const code = (error as NodeJS.ErrnoException)?.code;
  const detail = error instanceof ArchiveDetail ? error.message
    : operation === "import" && (code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR") ? "Incomplete restore archive" : null;
  if (!detail) throw error;
  const lead = operation === "import"
    ? "Restore stopped: this file isn't a complete AgEnD restore backup, or it was changed after export. No existing file was replaced."
    : "Backup stopped. Check the source files and available space, then try again.";
  throw new Error(lead + "\nDetail: " + detail);
}

type Entry = { name: string; bytes: number };
type Manifest = { files: Entry[]; agents: ReturnType<typeof planRestore>["agents"]; missing: number };

function stopped(data: string) {
  for (const file of ["fleet.pid", "fleet.lock"]) {
    if (existsSync(join(data, file))) throw new Error(STOP);
  }
  const instances = join(data, "instances");
  if (existsSync(instances)) for (const name of readdirSync(instances)) {
    const pidFile = join(instances, name, "daemon.pid");
    if (!existsSync(pidFile)) continue;
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(STOP);
    try { process.kill(pid, 0); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") continue; throw new Error(STOP); }
    throw new Error(STOP);
  }
}

function size(bytes: number): string {
  const unit = bytes >= 1e9 ? 1e9 : bytes >= 1e6 ? 1e6 : bytes >= 1e3 ? 1e3 : 1;
  return unit === 1 ? bytes + " bytes" : (bytes / unit).toFixed(2) + (unit === 1e9 ? " GB" : unit === 1e6 ? " MB" : " kB");
}

export function checkRestoreSpace(dir: string, bytes: number, available?: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_BYTES * 4) throw new ArchiveDetail("Restore size exceeds limit");
  const free = available ?? (() => {
    const stats = statfsSync(dir);
    return stats.bavail * stats.bsize;
  })();
  const needed = Math.ceil(bytes * 1.05) + 64 * 1024 ** 2;
  if (free < needed) throw new Error(`Insufficient space: need ${size(needed)}, have ${size(free)}.`);
}

async function locked<T>(data: string, work: () => Promise<T>): Promise<T> {
  ensureAgendHome(data);
  stopped(data);
  const lease = takeExclusiveLease(data, 0);
  if (!lease.ok) throw new Error(STOP);
  try {
    stopped(data);
    const journal = readCurrent(data);
    if (journal.state !== "none") throw new Error("Check the pending update before restoring.");
    return await work();
  } finally { lease.lease.release(); }
}

// Only prune a private SQLite backup. VACUUM removes even free pages from the result.
async function snapshot(source: Source, target: string) {
  const input = new Database(source.path, { readonly: true, fileMustExist: true });
  try { await input.backup(target); } finally { input.close(); }
  if (!source.filter) return;
  const db = new Database(target);
  try {
    db.pragma("journal_mode = DELETE");
    db.pragma("foreign_keys = OFF");
    db.pragma("secure_delete = ON");
    db.exec("CREATE TEMP TABLE kept(id TEXT PRIMARY KEY)");
    const insert = db.prepare("INSERT INTO kept VALUES (?)");
    for (const id of source.ids!) insert.run(id);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
    for (const table of tables) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new ArchiveDetail("Unsupported CLI database");
      let key: string | undefined;
      if (source.filter === "threads") {
        if (table === "_sqlx_migrations") continue;
        if (table === "threads") key = "id";
      } else if (source.filter === "session") {
        if (["__drizzle_migrations", "project", "account", "account_state"].includes(table)) continue;
        if (table === "session") key = "id";
        if (["message", "part", "todo", "session_share"].includes(table)) key = "session_id";
      } else {
        if (table === "conversations_v2") key = "conversation_id";
        else if (!table.startsWith("conversation")) continue;
      }
      db.exec(`DELETE FROM "${table}"` + (key ? ` WHERE ${key} IS NULL OR ${key} NOT IN (SELECT id FROM temp.kept)` : ""));
    }
    db.exec("VACUUM");
  } finally { db.close(); }
}

function total(files: Entry[]) {
  let size = 0;
  for (const f of files) {
    if (!Number.isSafeInteger(f.bytes) || f.bytes < 0 || f.bytes > MAX_BYTES - size) throw new ArchiveDetail("Invalid restore size");
    size += f.bytes;
  }
  return size;
}

function write(fd: number, bytes: Buffer) {
  for (let offset = 0; offset < bytes.length;) {
    const n = writeSync(fd, bytes, offset, bytes.length - offset);
    if (!n) throw new ArchiveDetail("Short restore write");
    offset += n;
  }
}

export async function exportRestore(data: string, output: string, home = homedir()) {
  data = resolve(data);
  home = resolve(home);
  await locked(data, async () => {
    const plan = planRestore(data, home);
    const sources = [...plan.files.values()];
    const input = sources.reduce((n, f) => n + f.bytes, 0);
    const dbBytes = sources.reduce((n, f) => n + (f.database ? f.bytes : 0), 0);
    console.log(`Estimated uncompressed size: ${size(input)}.`);
    if (input > MAX_BYTES) throw new ArchiveDetail("Restore size exceeds limit");
    const dir = dirname(output);
    checkRestoreSpace(dir, input + 2 * dbBytes + MAX_HEADER);
    const scratch = mkdtempSync(join(dir, ".agend-export-"));
    let fd: number | undefined;
    let complete = false;
    try {
      const entries: Entry[] = [];
      for (const [name, src] of plan.files) {
        const temp = join(scratch, String(entries.length));
        if (src.database) await snapshot(src, temp);
        if (src.json !== undefined) writeFileSync(temp, src.json, { mode: 0o600, flag: "wx" });
        if (src.database || src.json !== undefined) src.path = temp;
        entries.push({ name, bytes: statSync(src.path).size });
      }
      const missing = plan.agents.filter(a => a.status !== "included").length;
      const header = Buffer.from(JSON.stringify({ files: entries, agents: plan.agents, missing } satisfies Manifest) + "\n");
      if (header.length > MAX_HEADER) throw new ArchiveDetail("Restore manifest exceeds limit");
      checkRestoreSpace(dir, total(entries) + header.length);
      async function* payload() {
        yield header;
        for (const [i, src] of sources.entries()) {
          if (realpathSync(src.path) !== src.path) throw new ArchiveDetail("Unsafe restore input");
          const stream = createReadStream(src.path, { fd: openSync(src.path, constants.O_RDONLY | constants.O_NOFOLLOW) });
          let remaining = entries[i].bytes;
          for await (const chunk of stream) {
            remaining -= chunk.length;
            if (remaining < 0) throw new Error(STOP);
            yield chunk;
          }
          if (remaining) throw new Error(STOP);
        }
      }
      fd = openSync(output, "wx", 0o600);
      write(fd, MAGIC);
      await pipeline(payload(), createGzip(), createWriteStream(output, { fd, autoClose: false }));
      stopped(data);
      fsyncSync(fd);
      complete = true;
      console.log(`Exported ${entries.length} files, ${size(statSync(output).size)}. Conversations not included: ${missing}.`);
      console.warn("This archive contains sign-ins and secrets. Keep it private.");
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
        if (!complete) unlinkSync(output);
      }
      rmSync(scratch, { recursive: true, force: true });
    }
  }).catch(error => archiveFailure("export", error));
}

// Create each parent separately. Never follow a link or publish over an existing name.
function parents(root: string, path: string, created: string[]) {
  if (realpathSync(root) !== root) throw new Error("Restore refuses a folder reached through a link. Use the folder's real path.");
  let dir = root;
  for (const segment of dirname(path).slice(root.length).split(sep).filter(Boolean)) {
    dir = join(dir, segment);
    try { mkdirSync(dir, { mode: 0o700 }); created.push(dir); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw new Error("Restore refuses a folder reached through a link. Use the folder's real path.");
  }
}

export async function importRestore(data: string, archive: string, home = homedir()): Promise<boolean> {
  const magic = Buffer.alloc(MAGIC.length);
  const input = openSync(archive, "r");
  try { readSync(input, magic, 0, magic.length, 0); } finally { closeSync(input); }
  if (!magic.equals(MAGIC)) return false;
  data = resolve(data);
  home = resolve(home);
  await locked(data, async () => {
    if (readdirSync(data).some(x => x !== STATE_LEASE_FILE && x !== STATE_LEASE_FILE + "-journal")) {
      throw new Error("Restore requires a clean AgEnD home.");
    }
    if (realpathSync(data) !== data || realpathSync(home) !== home) throw new Error("Restore refuses a folder reached through a link. Use the folder's real path.");
    const scratch = mkdtempSync(join(data, ".restore-"));
    const paths: string[] = [], installed: string[] = [], created: string[] = [];
    let fd: number | undefined;
    let manifest: Manifest | undefined;
    let index = 0, left = 0;
    const header = Buffer.alloc(MAX_HEADER);
    let length = 0;
    try {
      const consume = (bytes: Buffer) => {
        if (!manifest) {
          const end = bytes.indexOf(10);
          const n = end < 0 ? bytes.length : end;
          if (length + n >= MAX_HEADER) throw new ArchiveDetail("Restore manifest exceeds limit");
          bytes.copy(header, length, 0, n);
          length += n;
          if (end < 0) return;
          // JSON parser errors may contain private snippets of the manifest.
          try { manifest = JSON.parse(header.toString("utf8", 0, length)) as Manifest; }
          catch { throw new ArchiveDetail("Invalid restore manifest"); }
          if (!Array.isArray(manifest?.files) || !Array.isArray(manifest.agents)
              || manifest.files.some(f => typeof f?.name !== "string")
              || manifest.agents.some(a => typeof a?.name !== "string" || typeof a.cli !== "string"
                || (a.status !== "included" && a.status !== "conversation not included"))
              || manifest.missing !== manifest.agents.filter(a => a.status !== "included").length) throw new ArchiveDetail("Invalid restore manifest");
          checkRestoreSpace(data, total(manifest.files));
          const seen = new Set<string>();
          for (const entry of manifest.files) {
            const path = restorePath(data, home, entry.name);
            if (seen.has(path) || ["", "-wal", "-shm", "-journal"].some(s => lstatSync(path + s, { throwIfNoEntry: false }))) throw new Error("Restore refuses to overwrite files.");
            seen.add(path);
            paths.push(path);
          }
          if (!seen.has(join(data, "fleet.yaml"))) throw new ArchiveDetail("Missing Fleet configuration");
          bytes = bytes.subarray(end + 1);
        }
        while (bytes.length || manifest.files[index]?.bytes === 0) {
          if (fd === undefined) {
            if (index >= paths.length) throw new ArchiveDetail("Unexpected restore data");
            fd = openSync(join(scratch, String(index)), "wx", 0o600);
            left = manifest.files[index].bytes;
          }
          const n = Math.min(left, bytes.length);
          write(fd, bytes.subarray(0, n));
          bytes = bytes.subarray(n);
          left -= n;
          if (!left) { closeSync(fd); fd = undefined; index++; }
        }
      };
      await pipeline(createReadStream(archive, { start: MAGIC.length }), createGunzip(), new Writable({
        write(chunk, _encoding, done) {
          try { consume(chunk); done(); } catch (e) { done(e as Error); }
        },
      }));
      if (!manifest || fd !== undefined || index !== paths.length) throw new ArchiveDetail("Incomplete restore archive");
      stopped(data);
      for (const [i, path] of paths.entries()) {
        const root = manifest.files[i].name.startsWith("fleet/") ? data : home;
        parents(root, path, created);
        linkSync(join(scratch, String(i)), path);
        installed.push(path);
      }
      console.log(`Restored ${paths.length} files. Conversations not included: ${manifest.missing}.`);
    } catch (e) {
      for (const path of installed.reverse()) unlinkSync(path);
      for (const dir of created.reverse()) {
        try { rmdirSync(dir); } catch { /* never remove anything added by another writer */ }
      }
      throw e;
    } finally {
      if (fd !== undefined) closeSync(fd);
      rmSync(scratch, { recursive: true, force: true });
    }
  }).catch(error => archiveFailure("import", error));
  return true;
}
