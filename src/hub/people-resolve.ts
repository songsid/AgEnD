/**
 * M-3975: a pasted list in the places that add people. Each place takes `entries` beside its `q`, under its own
 * authority, rate bucket and fences, and maps the rows into its own result shape. Rows are suggestions only, like
 * search: the place's add still resolves every person against the live directory.
 */
import { z } from "zod";
import { personKeyString } from "./identity.js";
import { HubProtocolError, person, plain, validated } from "./validation.js";
import { GRANT_RESOLVE_MAX, type GrantPersonResolve } from "./directory/types.js";

/**
 * What a pasted list costs in a place's search bucket (Fable, #4652): one unit per 10 entries, so a list can't read more of
 * the index per minute than ordinary searching. A search is 1; a 50-entry list is 5.
 */
export function pasteUnits(entries: readonly unknown[] | undefined): number { return entries ? Math.max(1, Math.ceil(entries.length / 10)) : 1; }
export { resolveEntries } from "./people-entries.js";
const text = plain(1024).max(256).regex(/^[^\u0000-\u001f\u007f]*$/);
export interface SearchFeedback { accountUnavailable?: true }
export async function candidateReply<T>(search: (feedback: SearchFeedback) => Promise<T>) {
  const feedback: SearchFeedback = {};
  const candidates = await search(feedback);
  return { candidates, ...feedback };
}
export const directorySource = (p: { fromDirectory?: true }) => p.fromDirectory ? { fromDirectory: true as const } : {};
const row = z.strictObject({
  accountUnavailable: z.literal(true).optional(), entry: z.string().max(256), match: z.enum(["exact", "possible", "choose", "none"]),
  people: z.array(z.strictObject({ fromDirectory: z.literal(true).optional(), person, login: text.min(1), displayName: text, department: text.optional() })).max(10),
});
export type HubResolvedRow<T> = { readonly entry: string; readonly accountUnavailable?: true; readonly match: "exact" | "possible" | "choose" | "none"; readonly candidates: readonly T[] };
export type HubResolved<T> = { readonly resolved: readonly HubResolvedRow<T>[] } | { readonly resolved: null; readonly reason: "people-search-off" };

/** The directory's answer, checked, in the place's own row shape. "unsupported" (the index is off) is an answer, not an error. */
export function mapResolved<T>(result: GrantPersonResolve, realm: string, entries: readonly string[],
  map: (p: { person: { realm: string; objectId: string }; login: string; displayName: string; department?: string }) => T): HubResolved<T> {
  if (!result.ok) {
    if (result.reason === "unsupported") return { resolved: null, reason: "people-search-off" };
    throw new HubProtocolError("unavailable");
  }
  const rows = validated(z.array(row).max(GRANT_RESOLVE_MAX), result.rows);
  if (rows.length !== entries.length) throw new HubProtocolError("unavailable");
  for (const r of rows) {
    if (r.people.some(p => p.person.realm !== realm) || new Set(r.people.map(p => personKeyString(p.person))).size !== r.people.length
      || (r.match === "none") !== (r.people.length === 0) || ((r.match === "exact" || r.match === "possible") && r.people.length !== 1)) throw new HubProtocolError("unavailable");
  }
  return { resolved: rows.map(r => ({
    entry: r.entry, match: r.match, ...(r.accountUnavailable ? { accountUnavailable: true as const } : {}),
    candidates: r.people.map(p => p.fromDirectory ? { ...map(p), ...directorySource(p) } : map(p)),
  })) };
}
