/**
 * S-327: the real S-230 guard for Go back (`GoBackGuard`, update-goback.ts), on Sentinel's read rules (S-252 acceptance 3):
 * - the live outbox DB is an ordinary read-only SQLite open with `fileMustExist`, so it reads SQLite's current WAL view
 *   (no immutable/nolock open, no main-file-only copy), behind the same file and sidecar confinement the boot check uses
 *   (request-context-boot.ts `readRequestContextBootState`), and the same file before and after the open;
 * - a missing live DB is a refusal for now (thrown: Go back's caller refuses without caching) — absence can't tell a
 *   never-initialized home from missing authority state, so no empty handle is made and no DB is created;
 * - the snapshot's DB is the private verified copy `privateSnapshotDb` made (null: the snapshot lists none), opened the
 *   same way; the live handle is closed even when the copy's open throws.
 * Only the guard's own false is definitive (Go back caches it); every throw here is a refusal for this attempt only.
 */
import Database from "better-sqlite3";
import { lstatSync } from "node:fs";
import { dirname } from "node:path";
import { requestContextGoBackAllowed } from "./request-context-activation.js";
import { readRequestContextBootState } from "./request-context-boot.js";
import type { GoBackGuard } from "./update-goback.js";

export const realGoBackGuard: GoBackGuard = (liveDb, attemptId, committedAt, snapshotDb) => {
  let before;
  try { before = lstatSync(liveDb); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error("the live delivery-outbox.db is missing");
    throw err;
  }
  // The boot check's confinement: a regular file with one link at its own path, its sidecars regular files (it throws).
  readRequestContextBootState(dirname(liveDb));
  const live = new Database(liveDb, { readonly: true, fileMustExist: true });
  try {
    const after = lstatSync(liveDb);
    if (after.dev !== before.dev || after.ino !== before.ino || !after.isFile()) throw new Error("the live delivery-outbox.db changed while it was opened");
    const snapshot = snapshotDb ? new Database(snapshotDb, { readonly: true, fileMustExist: true }) : undefined;
    try { return requestContextGoBackAllowed(live, attemptId, committedAt, snapshot); }
    finally { snapshot?.close(); }
  } finally { live.close(); }
};
