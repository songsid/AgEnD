// Downloads the example's images listed in assets-manifest.json and checks each one's size and SHA-256.
// Node.js only, no dependencies. Run it from anywhere: node examples/scene-game/tools/fetch-assets.mjs
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const directory = fileURLToPath(new URL("../", import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Every listed path must be a plain relative path inside assets/: no absolute path, drive, backslash, empty or ".." segment.
export function checkPath(path) {
  if (typeof path !== "string" || path.startsWith("/") || /^[a-z]:/i.test(path) || path.includes("\\")) throw new Error(`Refusing absolute or invalid path: ${path}`);
  const parts = path.split("/");
  if (parts.some((part) => part === ".." || part === "." || part === "")) throw new Error(`Refusing path with "..", "." or an empty part: ${path}`);
  if (parts[0] !== "assets" || parts.length < 2) throw new Error(`Refusing path outside assets/: ${path}`);
  return path;
}

export function readManifest(root = directory) {
  const manifest = JSON.parse(readFileSync(join(root, "assets-manifest.json"), "utf8"));
  if (!Array.isArray(manifest.files) || !Array.isArray(manifest.mirrors) || !manifest.mirrors.length) throw new Error("assets-manifest.json needs files and mirrors");
  const seen = new Set();
  for (const file of manifest.files) {
    checkPath(file?.path);
    if (seen.has(file.path)) throw new Error(`Duplicate path: ${file.path}`);
    seen.add(file.path);
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error(`Invalid size or sha256 for ${file.path}`);
  }
  for (const mirror of manifest.mirrors) if (!/^https?:\/\//.test(mirror)) throw new Error(`Invalid mirror: ${mirror}`);
  return manifest;
}

// A symlink at the file itself does not count as present; the download replaces the link rather than following it.
function matches(file, target) {
  try {
    const stat = lstatSync(target);
    return stat.isFile() && stat.size === file.bytes && sha256(readFileSync(target)) === file.sha256;
  } catch { return false; }
}

// Returns the first existing directory from assets/ down to the file's folder that is a symlink or not a directory.
function unsafeDirectory(root, path) {
  const parts = path.split("/").slice(0, -1);
  for (let depth = 1; depth <= parts.length; depth++) {
    const folder = join(root, ...parts.slice(0, depth));
    let stat;
    try { stat = lstatSync(folder); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return parts.slice(0, depth).join("/");
  }
  return null;
}

async function download(url, limit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("larger than listed");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function fetchOne(file, mirrors, root, log) {
  const target = resolve(root, file.path);
  const inside = relative(resolve(root, "assets"), target);
  if (!inside || inside.startsWith("..") || inside.startsWith(sep)) throw new Error(`Refusing path outside assets/: ${file.path}`);
  const blocked = unsafeDirectory(root, file.path);
  if (blocked) {
    log(`${file.path}: refusing to write through ${blocked}, which is a symlink or not a directory`);
    return "failed";
  }
  if (matches(file, target)) return "present";
  const reasons = [];
  for (const mirror of mirrors) {
    const url = new URL(file.path.split("/").map(encodeURIComponent).join("/"), mirror.endsWith("/") ? mirror : `${mirror}/`);
    const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      const bytes = await download(url, file.bytes);
      if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw new Error("size or sha256 does not match");
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(temp, bytes);
      renameSync(temp, target);
      return "downloaded";
    } catch (error) {
      rmSync(temp, { force: true });
      reasons.push(`${url.host}: ${error.message}`);
    }
  }
  log(`${file.path}: no mirror gave matching bytes (${reasons.join("; ")})`);
  return "failed";
}

// Returns the counts and the paths no mirror could supply; throws before any download if the manifest is invalid.
export async function fetchAssets({ root = directory, log = console.error, concurrency = 4 } = {}) {
  const manifest = readManifest(root);
  const result = { downloaded: 0, present: 0, failed: [] };
  const queue = [...manifest.files];
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const outcome = await fetchOne(file, manifest.mirrors, root, log);
      if (outcome === "failed") result.failed.push(file.path);
      else result[outcome]++;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  result.failed.sort();
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await fetchAssets();
    console.log(`Images: ${result.downloaded} downloaded, ${result.present} already present, ${result.failed.length} failed`);
    if (result.failed.length) {
      console.error(`Could not download: ${result.failed.join(", ")}`);
      process.exitCode = 1;
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
