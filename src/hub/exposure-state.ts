import type { HubExposure } from "./types.js";

/**
 * S-345: the stored columns that decide an exposure's effective state. "Frozen" has two encodings: a Hub freeze
 * (owner Stop or administrator) raises only frozen_through, a member or personal freeze also writes state='frozen'.
 * Every reader derives the state here (or through the SQL below) so both encodings read the same.
 */
export interface ExposureStateColumns { state: string; revision: number; frozen_through: number; sharing_paused?: number | null }

export function effectiveExposureState(row: ExposureStateColumns): HubExposure["state"] {
  if (row.state !== "published") return row.state as HubExposure["state"];
  if (row.frozen_through >= row.revision) return "frozen";
  return row.sharing_paused ? "paused" : "published";
}

/** Still shared: published, or paused by its owner (a pause keeps the share and its grants). */
export function exposureShared(row: ExposureStateColumns): boolean {
  const state = effectiveExposureState(row);
  return state === "published" || state === "paused";
}

const prefix = (alias?: string) => alias ? `${alias}.` : "";
/** SQL form of exposureShared for hub_exposures (optionally aliased). */
export function exposureSharedSql(alias?: string): string {
  const a = prefix(alias);
  return `(${a}state='published' AND ${a}frozen_through<${a}revision)`;
}
/** SQL form of effectiveExposureState(row) === "published": shared and not paused. */
export function exposurePublishedSql(alias?: string): string {
  return `(${exposureSharedSql(alias)} AND ${prefix(alias)}sharing_paused=0)`;
}
