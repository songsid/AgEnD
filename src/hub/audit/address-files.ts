/**
 * M-5866: the names of the files with full IP addresses, and deleting them. Built-ins only: AgEnD's update and its
 * recovery bundle use this too.
 */
import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const FOLDER = "hub/audit";
const NAME = /^addresses-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.sqlite(?:-journal|-wal|-shm)?$/;
/** Says whether the switch is on (address-switch.ts). */
export const ADDRESS_SWITCH_FILE = `${FOLDER}/address-switch.json`;
export const addressFileOf = (epoch: string): string => `${FOLDER}/addresses-${epoch}.sqlite`;
/** Of a path relative to the home. */
export const isAuditAddressFile = (rel: string): boolean => rel.startsWith(`${FOLDER}/`) && NAME.test(rel.slice(FOLDER.length + 1));

const missing = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** Deletes every address file but `keep`'s: only plain files with exactly such a name. The paths of those that are left; null when the folder can't be read. */
function sweep(home: string, keep: string | null): string[] | null {
  let names: string[];
  try { names = readdirSync(join(home, FOLDER)).sort(); }
  catch (error) { return missing(error) ? [] : null; }
  const left: string[] = [];
  for (const name of names) {
    const epoch = NAME.exec(name)?.[1];
    if (!epoch || epoch === keep) continue;
    const path = join(home, FOLDER, name);
    try { if (lstatSync(path).isFile()) unlinkSync(path); }
    catch (error) { if (!missing(error)) left.push(`${FOLDER}/${name}`); }
  }
  return left;
}
/** Whether there may be any. */
export function hasAuditAddresses(home: string): boolean {
  try { return readdirSync(join(home, FOLDER)).some(name => NAME.test(name)); } catch (error) { return !missing(error); }
}
/** Delete every address file but `keep`'s. Whether none is left. */
export const sweepAuditAddresses = (home: string, keep: string | null): boolean => sweep(home, keep)?.length === 0;

/**
 * For going back to an earlier version: all of them, and still gone after a power cut. Null when that worked, otherwise why
 * not, for the person. It names one file, never the folder as something to remove: the events are in there too.
 */
export function deleteAuditAddresses(home: string): string | null {
  const left = sweep(home, null);
  if (left?.length) return `stored IP addresses in ${left[0]} can't be deleted. Remove that file by hand.`;
  const unsure = `stored IP addresses in ${FOLDER} can't be deleted. Check that the folder can be read and the disk isn't full.`;
  if (!left) return unsure;
  try { const fd = openSync(join(home, FOLDER), "r"); try { fsyncSync(fd); } finally { closeSync(fd); } }
  catch (error) { return missing(error) ? null : unsure; }
  return null;
}
