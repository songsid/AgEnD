// Deterministic asset-pack assembly with the released host's per-pack budgets.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { imageSize, sniffMedia, stripMetadata } from "./image-metadata.mjs";

const MiB = 1024 * 1024;
export const LIMITS = Object.freeze({ files: 220, fileBytes: 4 * MiB, packBytes: 42 * MiB, manifestBytes: 64 * 1024,
  side: 5120, pixels: 16 * MiB, packPixels: 64 * MiB });
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const poses = ["idle", "stand", "working", "paused", "needs", "walk", "walkDown", "walkUp", "walkSide", "walkLeft", "eat", "dragged", "pat", "prop"];

export function sourceFile(root, name) {
  if (typeof name !== "string" || !/^(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.(?:png|webp)$/.test(name)) {
    throw new Error("Invalid asset path");
  }
  const base = realpathSync(root);
  const file = realpathSync(resolve(base, name));
  const path = relative(base, file);
  if (!path || path.startsWith("..") || isAbsolute(path)) throw new Error("Asset is outside its source directory");
  return file;
}

export function picture(root, name) {
  const bytes = readFileSync(sourceFile(root, name));
  const kind = name.endsWith(".webp") ? "webp" : "png";
  if (bytes.length > LIMITS.fileBytes || sniffMedia(bytes) !== kind) throw new Error(`Invalid or oversized image: ${name}`);
  const size = imageSize(bytes, kind);
  if (!size || size.width < 1 || size.height < 1 || size.width > LIMITS.side || size.height > LIMITS.side || size.width * size.height > LIMITS.pixels) {
    throw new Error(`Invalid image dimensions: ${name}`);
  }
  const kept = stripMetadata(bytes, kind);
  if (!kept) throw new Error(`Invalid image chunks: ${name}`);
  return { bytes: Buffer.from(kept), ...size };
}

export function makeManifest(names, id) {
  const characters = {};
  names.forEach((src, index) => {
    const group = Math.floor(index / poses.length);
    const entry = group === 0 ? "default" : `assets${group}`;
    characters[entry] ??= {};
    characters[entry][poses[index % poses.length]] = { src, frames: 1, w: 1, h: 1, row: 0, col: 0, fps: 0 };
  });
  return { format: 1, id, characters };
}

export function buildPacks(config, artwork, assetRoot) {
  if (!/^[a-z][a-z0-9-]{0,25}$/.test(config.id) || !Array.isArray(config.groups) || config.groups.length !== 3) {
    throw new Error("The example requires an ID and exactly three asset groups");
  }
  const allNames = new Set();
  const allIds = new Set();
  const marker = picture(assetRoot, "build-marker.png");
  return config.groups.map(({ id, label, files }) => {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(id) || allIds.has(id) || !Array.isArray(files) || !files.length) throw new Error("Invalid asset group");
    allIds.add(id);
    const images = new Map();
    const digest = createHash("sha256").update(JSON.stringify({ id, artwork }));
    for (const name of files) {
      if (allNames.has(name) || name.startsWith("meta/")) throw new Error(`Duplicate or reserved asset: ${name}`);
      allNames.add(name);
      const image = picture(assetRoot, name);
      digest.update(name).update(hash(image.bytes));
      images.set(name, image);
    }
    const versionTag = `meta/build-${digest.digest("hex").slice(0, 16)}.png`;
    images.set(versionTag, marker);
    const names = [...images.keys()];
    const manifest = makeManifest(names, id);
    const bytes = [...images.values()].reduce((sum, image) => sum + image.bytes.length, 0);
    const pixels = [...images.values()].reduce((sum, image) => sum + image.width * image.height, 0);
    const manifestBytes = Buffer.byteLength(JSON.stringify(manifest));
    if (images.size > LIMITS.files || bytes > LIMITS.packBytes || pixels > LIMITS.packPixels || manifestBytes > LIMITS.manifestBytes) {
      throw new Error(`Asset group ${id} exceeds the official file, byte, pixel or manifest budget; move assets to another group`);
    }
    const fileHashes = Object.fromEntries([...images].map(([name, image]) => [name, hash(image.bytes).slice(0, 32)]));
    const sha = hash(JSON.stringify({ manifest, files: fileHashes })).slice(0, 32);
    return { payload: { name: `${config.title} ${label}`, manifest, files: Object.fromEntries([...images].map(([name, image]) => [name, image.bytes.toString("base64")])) },
      member: { id, label, versionTag, sha, files: names }, summary: { id, files: images.size, bytes, pixels, manifestBytes } };
  });
}
