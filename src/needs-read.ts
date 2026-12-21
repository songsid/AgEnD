import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

// Personal display preferences only. No shared acknowledgement or action IDs.
// One file per viewer in this Fleet, with a bounded history of opaque revisions.
const opaque = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{16}$/.test(x);
export function needsReadPatch(body: Record<string, unknown>) {
  if (!body || Object.keys(body).length !== 4 || typeof body.epoch !== "string" ||
      !opaque(body.key) || !opaque(body.revision) || typeof body.read !== "boolean") return null;
  return { epoch: body.epoch, key: body.key, revision: body.revision, read: body.read };
}

export function needsReads(dir: string, viewer: string, patch?: NonNullable<ReturnType<typeof needsReadPatch>>) {
  const file = join(dir, "needs-read-" + createHash("sha256").update(viewer).digest("hex") + ".json");
  let entries: [string,string][] = [];
  try {
    entries = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(entries) || !entries.every(e => Array.isArray(e) && e.length === 2 && e.every(opaque))) throw Error("Invalid read preferences");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (patch) {
    // A stale undo can only forget the revision actually seen.
    entries = entries.filter(([k,v]) => k !== patch.key || (!patch.read && v !== patch.revision));
    if (patch.read) entries.push([patch.key, patch.revision]);
    entries = entries.slice(-512);
    atomicWriteFileSync(file, JSON.stringify(entries), { mode: 0o600 });
  }
  return Object.fromEntries(entries);
}
