/**
 * M-5866: the names of the files with full IP addresses, and deleting them. Built-ins only: AgEnD's update and its
 * recovery bundle use this too.
 */
import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const FOLDER = "hub/audit";
const NAME = /^addresses-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.sqlite(?:-journal|-wal|-shm)?$/;
export const addressFileOf = (epoch: string): string => `${FOLDER}/addresses-${epoch}.sqlite`;
/** Of a path relative to the home. */
export const isAuditAddressFile = (rel: string): boolean => rel.startsWith(`${FOLDER}/`) && NAME.test(rel.slice(FOLDER.length + 1));

/** Delete every address file but `keep`'s. Whether none is left. Only plain files with exactly such a name. */
export function sweepAuditAddresses(home: string, keep: string | null): boolean {
  let names: string[];
  try { names = readdirSync(join(home, FOLDER)); }
  catch (error) { return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""); }
  let clean = true;
  for (const name of names) {
    const epoch = NAME.exec(name)?.[1];
    if (!epoch || epoch === keep) continue;
    const path = join(home, FOLDER, name);
    try { if (lstatSync(path).isFile()) unlinkSync(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") clean = false; }
  }
  return clean;
}

/** For going back to an earlier version: all of them, and still gone after a power cut. Whether that worked. */
export function deleteAuditAddresses(home: string): boolean {
  if (!sweepAuditAddresses(home, null)) return false;
  try { const fd = openSync(join(home, FOLDER), "r"); try { fsyncSync(fd); } finally { closeSync(fd); } }
  catch (error) { return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""); }
  return true;
}
