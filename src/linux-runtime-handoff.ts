/** Dormant target supervisor. Only the injected host owns processes. A trial is
 * a handshake without turn capability until the supervisor releases the fence. */
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, realpathSync,
  renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { linuxMachineId } from "./linux-runtime-identity.js";
import { openLinuxTurnJournal } from "./linux-runtime-turns.js";
import { consumeLinuxStage, type LinuxUpdateHost, type StagedLinuxUpdate } from "./linux-runtime-update.js";
import { compareSemver } from "./update-semver.js";

type Handoff = StagedLinuxUpdate & { readonly attempt: string };
type Owner = { sha256: string; attempt?: string };
export interface LinuxSupervisor {
  /** A single, authoritative local owner. Include pending launches and
   * restarts in unknown. A stopped report guarantees no delayed start. */
  observe(): { idle: boolean; owner: Owner | "unknown" | "stopped" };
  stop(expected: Owner): Promise<void>;
  /** Start synchronously, with automatic restarts and job admission disabled.
   * Only the authenticated trial connection can supply this receipt. */
  trial(path: string, attempt: string, signal: AbortSignal): Promise<{
    attempt: string; machineId: string; origin: string; profile: string;
    version: string; sha256: string; capabilities: string[];
  }>;
  /** Adopt this live trial as the installed process, without another start.
   * Keep it jobless until the journal has cleared and admission reopens. */
  promote(expected: Owner): Promise<void>;
  /** Start only the exact installed build, behind the admission fence. */
  restartInstalled(sha256: string): Promise<void>;
}

const entry = "agend-runtime.mjs";
const blocked = (): never => { throw Error("handoff-unconfirmed"); };
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function owned(path: string, directory = false, max = 8 * 1024 * 1024) {
  const st = lstatSync(path);
  if (st.uid !== process.getuid?.() || (st.mode & 0o077) || realpathSync.native(path) !== path ||
      (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1 || st.size > max)) blocked();
}
function verify(file: string, sha256: string) {
  owned(file);
  if (digest(readFileSync(file)) !== sha256) blocked();
}
function sync(path: string) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// A fixed journal doubles as the service mutation lock. Publish without
// replacing an existing install/stop lock. No paths from disk are executed.
function publish(lock: string, record: Handoff) {
  const temp = join(dirname(lock), "." + record.attempt + ".tmp");
  writeFileSync(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
  try {
    sync(temp);
    linkSync(temp, lock);
  } finally { unlinkSync(temp); }
  sync(dirname(lock));
}

function pairing(host: LinuxUpdateHost, folder: string, r: Handoff) {
  const pair = host.pairing(folder);
  if (!pair || !host.service.worker?.ready(folder) || host.profile !== r.profile ||
      folder !== join(host.service.home, ".agend-linux-runtime", host.profile) ||
      host.service.host.uid !== process.getuid?.() || r.root !== (host.service.host.uid === 0) ||
      pair.machineId !== r.machineId || pair.revision !== r.revision ||
      (pair.origin !== r.origin && pair.origin !== r.origin + "/")) blocked();
}

function inspect(supervisor: LinuxSupervisor, r: Handoff, committed: boolean) {
  const { idle, owner } = supervisor.observe();
  if (idle !== true || owner === "unknown") return blocked();
  if (owner === "stopped") return owner;
  if (owner.sha256 === r.current.sha256 && owner.attempt === undefined) return owner;
  if (owner.sha256 === r.next.sha256 && (owner.attempt === r.attempt || (committed && owner.attempt === undefined))) return owner;
  return blocked();
}

async function handshake(supervisor: LinuxSupervisor, r: Handoff) {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("trial-timeout")), 30_000);
    });
    // A supervisor may reject on abort after the timeout has won.
    const pending = supervisor.trial(r.path, r.attempt, abort.signal).catch(() => null);
    const hello = await Promise.race([pending, expired]);
    if (!hello) { abort.abort(); return false; }
    return hello.attempt === r.attempt && hello.origin === r.origin && hello.profile === r.profile &&
      hello.machineId === r.machineId && hello.version === r.next.version && hello.sha256 === r.next.sha256 &&
      Array.isArray(hello.capabilities) && ["linux", "exec", "linux-turns", "linux-check"].every(c => hello.capabilities.includes(c));
  } catch { abort.abort(); return false; }
  finally { clearTimeout(timer); }
}

/** Omit candidate to recover. Never reissue a trial on restart. The atomic
 * rename is the commit point. Until then the only rollback is a restart of
 * the exact original still installed, never a download or backup selection. */
export async function handoffLinuxUpdate(host: LinuxUpdateHost, supervisor: LinuxSupervisor, candidate?: StagedLinuxUpdate) {
  if (!host.service.worker || typeof host.profile !== "string" || !/^[a-f0-9]{32}$/.test(host.profile)) return blocked();
  const root = join(host.service.home, ".agend-linux-runtime");
  const folder = join(root, host.profile), lock = folder + ".lock", installed = join(folder, entry);
  owned(root, true);
  owned(folder, true);
  let r: Handoff;
  if (candidate) {
    consumeLinuxStage(host, candidate);
    r = Object.freeze({ ...candidate, attempt: randomUUID() });
  } else {
    // A crash between link and unlink can leave the publication temporary.
    // Only remove the exact additional link once we hold the writer lock.
    const st = lstatSync(lock);
    if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & 0o077) || st.size > 4096) return blocked();
    r = JSON.parse(readFileSync(lock, "utf8"));
  }
  if (typeof r.origin !== "string" || typeof r.revision !== "string" || !r.revision ||
      typeof r.current.version !== "string" || typeof r.next.version !== "string" ||
      !linuxMachineId(r.attempt) || !linuxMachineId(r.machineId) ||
      ![r.current.sha256, r.next.sha256].every(s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s)) ||
      r.current.sha256 === r.next.sha256 || (compareSemver(r.next.version, r.current.version) ?? -1) < 0) return blocked();
  pairing(host, folder, r);
  // Use the same admission transaction as LinuxTurns.start. An active or
  // interrupted request has an unknown receipt until explicitly reconciled.
  const db = openLinuxTurnJournal(folder, r.machineId);
  try {
    db.exec("BEGIN IMMEDIATE");
    if (db.prepare("SELECT 1 FROM receipt WHERE state='unknown' LIMIT 1").get()) return blocked();
    if (!candidate && lstatSync(lock).nlink === 2) {
      const temp = join(root, "." + r.attempt + ".tmp");
      const a = lstatSync(lock), b = lstatSync(temp);
      if (a.ino !== b.ino || a.dev !== b.dev) return blocked();
      unlinkSync(temp);
    }
    let committed = false;
    const check = () => {
      owned(lock, false, 4096);
      if (readFileSync(lock, "utf8") !== JSON.stringify(r)) blocked();
      pairing(host, folder, r);
      return inspect(supervisor, r, committed);
    };
    const finish = (build: Handoff["current"], result: "updated" | "restored") => {
      const owner = check();
      if (owner === "stopped" || owner.attempt !== undefined || owner.sha256 !== build.sha256) return blocked();
      verify(installed, build.sha256);
      unlinkSync(lock);
      sync(root);
      return result;
    };
    const adopt = async () => {
      committed = true;
      const owner = check();
      verify(installed, r.next.sha256);
      if (owner === "stopped") await supervisor.restartInstalled(r.next.sha256);
      else if (owner.attempt === r.attempt) await supervisor.promote(owner);
      return finish(r.next, "updated");
    };
    const original = () => {
      if (host.version !== r.current.version || digest(host.service.bundle) !== r.current.sha256) blocked();
      verify(installed, r.current.sha256);
    };
    if (candidate) {
      original();
      if (dirname(dirname(r.path)) !== folder) return blocked();
      owned(dirname(r.path), true);
      verify(r.path, r.next.sha256);
      const old = inspect(supervisor, r, committed);
      if (old === "stopped" || old.sha256 !== r.current.sha256) return blocked();
      publish(lock, r);
      const held = check();
      if (held === "stopped" || held.sha256 !== r.current.sha256) return blocked();
      await supervisor.stop(held);
      if (check() !== "stopped") return blocked();
      original();
      verify(r.path, r.next.sha256);
      const ok = await handshake(supervisor, r);
      const live = check();
      if (ok && live !== "stopped" && live.attempt === r.attempt) {
        original();
        verify(r.path, r.next.sha256);
        renameSync(r.path, installed);
        sync(folder);
        sync(dirname(r.path));
        return await adopt();
      }
    } else {
      // A crash after rename must never cause a downgrade.
      owned(installed);
      if (digest(readFileSync(installed)) === r.next.sha256) {
        if (host.version !== r.next.version || digest(host.service.bundle) !== r.next.sha256) return blocked();
        return await adopt();
      }
    }
    original();
    const live = check();
    if (live !== "stopped" && live.attempt === r.attempt) {
      await supervisor.stop(live);
      if (check() !== "stopped") return blocked();
    }
    if (check() === "stopped") {
      original();
      await supervisor.restartInstalled(r.current.sha256);
    }
    return finish(r.current, "restored");
  } finally { db.close(); }
}
