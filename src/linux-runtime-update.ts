/** Target side only. The standalone binding provides no worker or update host
 * in production. A Fleet request can identify a build, never approve it. */
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { diagnoseLinux } from "./linux-runtime-host.js";
import { linuxMachineId } from "./linux-runtime-identity.js";
import type { LinuxServiceEnv } from "./linux-runtime-service.js";
import { compareSemver } from "./update-semver.js";

const entry = "agend-runtime.mjs";
const base = "/runtime/v1/bundle/linux-x64/";
const limit = 8 * 1024 * 1024;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const refused = (): never => { throw Error("update-refused"); };

interface Build { version: string; sha256: string }
interface Pair { origin: string; machineId: string; revision: string }
export interface LinuxUpdateApproval extends Pair {
  profile: string;
  current: Readonly<Build>;
  next: Readonly<Build>;
  root: boolean;
}
export interface LinuxUpdateHost {
  service: LinuxServiceEnv;
  profile: string;
  version: string;
  /** Local pairing revision must change on credential replacement or revocation.
   * Return nothing unless this profile still owns its service (including root consent). */
  pairing(folder: string): Pair | undefined;
  /** Injected by the target only. Never sourced from a command frame or web request. */
  confirmLocally(offer: Readonly<LinuxUpdateApproval>): Promise<boolean>;
}

// Only a completed target-local staging operation can authorize a handoff.
// Losing this in-memory proof before the journal exists requires fresh consent.
export type StagedLinuxUpdate = Readonly<LinuxUpdateApproval & { path: string }>;
const staged = new WeakMap<StagedLinuxUpdate, LinuxUpdateHost>();
export function consumeLinuxStage(host: LinuxUpdateHost, candidate: StagedLinuxUpdate) {
  if (staged.get(candidate) !== host || !staged.delete(candidate)) refused();
}

function request(value: unknown): Build {
  if (!value || typeof value !== "object" || Object.keys(value).sort().join(",") !== "sha256,version") return refused();
  const { version, sha256 } = value as Build;
  if (typeof version !== "string" || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) return refused();
  return Object.freeze({ version, sha256 });
}

async function download(origin: string, name: string, max: number): Promise<Buffer> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 30_000);
  try {
    const response = await fetch(origin + base + name, {
      signal: abort.signal, redirect: "error", credentials: "omit", headers: { "accept-encoding": "identity" },
    });
    const length = response.headers.get("content-length");
    if (response.status !== 200 || !response.body || response.redirected ||
        (response.headers.get("content-encoding") ?? "identity") !== "identity" ||
        (length !== null && (!/^\d+$/.test(length) || Number(length) > max))) return refused();
    const bytes = Buffer.alloc(max);
    let size = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > max) return refused();
      bytes.set(value, size);
      size += value.length;
    }
    if (length !== null && Number(length) !== size) return refused();
    return bytes.subarray(0, size);
  } catch { return refused(); }
  finally { clearTimeout(timer); abort.abort(); }
}

function checkPath(path: string, uid: number, file = false) {
  const st = lstatSync(path);
  if (st.uid !== uid || (st.mode & 0o077) || realpathSync.native(path) !== path ||
      (file ? !st.isFile() || st.nlink !== 1 || st.size > limit : !st.isDirectory())) refused();
}

function stage(folder: string, code: Buffer) {
  // Private, unique, and never selected as the installed entry. Only return a
  // candidate after writing all bytes. Handoff must recheck its digest.
  const dir = mkdtempSync(join(folder, ".stage-"));
  const path = join(dir, entry);
  let created = false;
  try {
    const fd = openSync(path, "wx", 0o600);
    created = true;
    try { writeFileSync(fd, code); fsyncSync(fd); } finally { closeSync(fd); }
    return path;
  } catch (error) {
    if (created) unlinkSync(path);
    rmdirSync(dir);
    throw error;
  }
}

export async function stageLinuxUpdate(host: LinuxUpdateHost, raw: unknown) {
  const { profile, service, version } = host;
  const { worker, home, host: target } = service;
  if (!worker || typeof profile !== "string" || !/^[a-f0-9]{32}$/.test(profile)) return refused();
  const root = join(home, ".agend-linux-runtime"), folder = join(root, profile);
  const installed = join(folder, entry);
  const current = Object.freeze({ version, sha256: digest(service.bundle) });
  const next = request(raw);
  for (const v of [version, next.version]) {
    if (typeof v !== "string" || v.length > 64 || v !== v.trim() || v.startsWith("v")) return refused();
  }
  const order = compareSemver(next.version, version);
  if (order === null || order < 0 || next.sha256 === current.sha256) return refused();

  function binding() {
    checkPath(root, target.uid);
    checkPath(folder, target.uid);
    checkPath(installed, target.uid, true);
    const pair = host.pairing(folder);
    if (!pair || host.service !== service || service.worker !== worker || service.home !== home ||
        !worker?.ready(folder) || !linuxMachineId(pair.machineId) || !pair.revision ||
        digest(readFileSync(installed)) !== current.sha256) return refused();
    let url: URL;
    try { url = new URL(pair.origin); } catch { return refused(); }
    if (url.protocol !== "https:" || (pair.origin !== url.origin && pair.origin !== url.origin + "/")) return refused();
    return { origin: url.origin, machineId: pair.machineId, revision: pair.revision };
  }
  const offer = Object.freeze({ ...binding(), profile, current, next, root: target.uid === 0 });
  const recheck = () => {
    const pair = binding();
    if (host.profile !== profile || host.version !== version || pair.origin !== offer.origin ||
        pair.machineId !== offer.machineId || pair.revision !== offer.revision) refused();
  };
  if (!diagnoseLinux(target, 0, offer.root).ok || await host.confirmLocally(offer) !== true) return refused();
  recheck();
  const rawManifest = await download(offer.origin, "bundle-manifest.json", 4096);
  let manifest;
  try { manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawManifest)); }
  catch { return refused(); }
  if (!manifest || Object.keys(manifest).sort().join(",") !== "arch,bytes,file,platform,sha256,version" ||
      manifest.platform !== "linux" || manifest.arch !== "x64" || manifest.file !== entry ||
      manifest.version !== next.version || manifest.sha256 !== next.sha256 ||
      !Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0 || manifest.bytes > limit ||
      !diagnoseLinux(target, manifest.bytes, offer.root).ok) return refused();
  recheck();
  const code = await download(offer.origin, entry, manifest.bytes);
  if (code.length !== manifest.bytes || digest(code) !== next.sha256) return refused();
  const marker = "// agend-runtime linux x64 " + next.version + "\n";
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(code);
  if (!text.startsWith(marker) || !text.slice(marker.length).trim() || text.includes("\0")) return refused();

  // Serialize the final recheck and write with service install/uninstall.
  checkPath(root, target.uid);
  const lock = join(root, profile + ".lock");
  mkdirSync(lock, { mode: 0o700 });
  try {
    recheck();
    const candidate = Object.freeze({ ...offer, path: stage(folder, code) });
    staged.set(candidate, host);
    return candidate;
  } finally { rmdirSync(lock); }
}
