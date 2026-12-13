import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Pass the basename for pending copy. Once shipped, pin the release directly. */
export function changelogEntry(version: string, marker: string, changelog: string, pending?: string, root = "."): string {
  const fragment = pending && join(root, "changes", pending);
  const file = join(root, changelog);
  const text = fragment && existsSync(fragment)
    ? readFileSync(fragment, "utf8")
    : readFileSync(file, "utf8").split(/^## /m).find(section => section.startsWith(`[${version}] `));
  const matches = text?.split("\n").filter(line => line.includes(marker)) ?? [];
  if (matches.length !== 1 || matches[0]!.split(marker).length !== 2) throw new Error(`Expected one ${version} entry containing ${marker}, got ${matches.length}`);
  return matches[0]!;
}
