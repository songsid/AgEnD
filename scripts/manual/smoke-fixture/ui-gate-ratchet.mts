/**
 * M-5696: the list of known gaps a UI gate allows, with a count per kind and place. It only shrinks: a new place or a
 * higher count fails; `lower` writes a smaller list and refuses to raise anything. Pure: no file and no browser here.
 */
export type Counts = Record<string, number>;
export type Known = Record<string, Counts>;   // kind ("tap", "contrast", …) → place → count

/** Keep the larger count per place: two states or two cases of one page are the same controls, never a sum. */
export function widen(into: Counts, more: Counts): Counts {
  for (const [k, n] of Object.entries(more)) into[k] = Math.max(into[k] ?? 0, n);
  return into;
}
/** What `seen` has beyond the list: a new place, or more at a listed one. */
export function beyond(seen: Counts, allowed: Counts = {}): string[] {
  return Object.entries(seen).filter(([k, n]) => n > (allowed[k] ?? 0)).map(([k, n]) => `${k} ×${n} (allowed ${allowed[k] ?? 0})`).sort();
}
/** Listed gaps the complete matrix no longer reached: fixed, so the list must come down. */
export function stale(seen: Known, allowed: Known): string[] {
  return Object.entries(allowed).flatMap(([kind, places]) => Object.entries(places)
    .filter(([k, n]) => (seen[kind]?.[k] ?? 0) < n).map(([k, n]) => `${kind}: ${k} (${seen[kind]?.[k] ?? 0} now, ${n} listed)`)).sort();
}
export const total = (counts: Counts = {}): number => Object.values(counts).reduce((n, v) => n + v, 0);
/** The list as written: kinds in the given order, places sorted, so a change is one readable line. */
export function sorted(known: Known, kinds: readonly string[]): Known {
  return Object.fromEntries(kinds.map((kind) => [kind, Object.fromEntries(Object.entries(known[kind] ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))]));
}
/** The lowered list, or what would rise (then nothing may be written). */
export function lower(seen: Known, allowed: Known, kinds: readonly string[]): { list: Known } | { rises: string[] } {
  const rises = kinds.flatMap((kind) => beyond(seen[kind] ?? {}, allowed[kind]).map((x) => `${kind}: ${x}`));
  return rises.length ? { rises } : { list: sorted(seen, kinds) };
}
