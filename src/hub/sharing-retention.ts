/** Retained grants for the owner's explicit previous-access choice after sharing again. */
import type Database from "better-sqlite3";
import { canonicalArguments, personKeyString, sha256 } from "./identity.js";
import { readExposure } from "./catalog.js";
import type { HubCore } from "./http/core.js";
export const HUB_SHARING_RETENTION_MIGRATION = Object.freeze({ component: "s3-sharing-retention", version: 1, up(db: Database.Database) {
  db.exec(`CREATE TABLE hub_stopped_ask_lists(exposure_id TEXT PRIMARY KEY,owner TEXT NOT NULL,fleet_id TEXT NOT NULL,generation INTEGER NOT NULL,
    revision INTEGER NOT NULL,stopped_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,image TEXT NOT NULL,grants TEXT NOT NULL,digest TEXT NOT NULL,restored_by TEXT);
    CREATE INDEX hub_stopped_ask_expiry ON hub_stopped_ask_lists(expires_at);`);
} });
export type RetainedGrant = { id: string; revision: number; owner: string; exposure_id: string; exposure_revision: number; approved_by: string; approved_at: number;
  subject: string; subject_kind: string; subject_label: string | null; include_nested?: number; permissions: string; starts_at: number; expires_at: number; state: string };
function grants(db: Database.Database, id: string): RetainedGrant[] {
  // Preserve the canonical bytes of direct grants already retained by an older Hub.
  return (db.prepare("SELECT * FROM hub_grants WHERE exposure_id=? ORDER BY id").all(id) as RetainedGrant[]).map(row => {
    if (row.include_nested === 0) delete row.include_nested;
    return row;
  });
}
function stoppedImage(db: Database.Database, id: string) {
  const exposure = readExposure(db, id);
  return exposure ? { exposure, grants: grants(db, id) } : null;
}
export type StoppedImage = NonNullable<ReturnType<typeof stoppedImage>>;
interface Kept { exposure_id: string; owner: string; fleet_id: string; generation: number; revision: number; stopped_at: number; expires_at: number; image: string; grants: string; digest: string; restored_by: string | null }
/** Must precede grant revocation in the catalog's own transaction. Repeated snapshots never extend the window. */
export function keepStoppedList(db: Database.Database, core: HubCore, id: string, at: number): void {
  const captured = stoppedImage(db, id), exposure = captured?.exposure;
  if (!captured || !exposure?.fleet_id || exposure.state === "withdrawn" || exposure.source_kind === "personal") return;
  const fleet = core.deps.store.read().fleets.find(row => row.id === exposure.fleet_id);
  if (!fleet || fleet.status !== "active" || personKeyString(fleet.owner) !== exposure.owner) return;
  const prior = db.prepare("SELECT revision,owner,generation FROM hub_stopped_ask_lists WHERE exposure_id=?").get(id) as Kept | undefined;
  if (prior?.revision === exposure.revision && prior.owner === exposure.owner && prior.generation === fleet.generation) return;
  const image = canonicalArguments(exposure), entries = canonicalArguments(captured.grants);
  db.prepare(`INSERT INTO hub_stopped_ask_lists VALUES(?,?,?,?,?,?,?,?,?,?,NULL) ON CONFLICT(exposure_id) DO UPDATE SET
    owner=excluded.owner,fleet_id=excluded.fleet_id,generation=excluded.generation,revision=excluded.revision,stopped_at=excluded.stopped_at,
    expires_at=excluded.expires_at,image=excluded.image,grants=excluded.grants,digest=excluded.digest,restored_by=NULL`)
    .run(id, exposure.owner, exposure.fleet_id, fleet.generation, exposure.revision, at, at + 86_400_000, image, entries, sha256(canonicalArguments([image, entries])));
}
