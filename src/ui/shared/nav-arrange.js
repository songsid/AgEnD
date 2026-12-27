// M-5731 PR 2: where an agent or a section of the agent list lands when it is dragged or moved with the keyboard. Pure: no
// page, no storage. An arrangement is { sections: [key…], members: Map(key → [name…]) }; every function returns a new one, or
// null when nothing would change, so a drop on its own place saves nothing and offers no Undo. An agent is in one section.

const copy = (a) => ({ sections: [...a.sections], members: new Map([...a.members].map(([k, names]) => [k, [...names]])) });
/** The section an agent is in, or null. */
export function sectionOf(a, name) {
  for (const key of a.sections) if ((a.members.get(key) || []).includes(name)) return key;
  return null;
}
/** Put agent `name` into `section`, before or after agent `at`; without `at` (an empty or folded section): at its end. */
export function placeAgent(a, name, section, at = null, before = false) {
  const from = sectionOf(a, name);
  if (from === null || !a.sections.includes(section) || at === name) return null;
  const next = copy(a), source = next.members.get(from);
  const was = source.indexOf(name);
  source.splice(was, 1);
  if (!next.members.has(section)) next.members.set(section, []);
  const target = next.members.get(section), i = at === null ? -1 : target.indexOf(at);
  const to = i === -1 ? target.length : i + (before ? 0 : 1);
  if (from === section && to === was) return null;
  target.splice(to, 0, name);
  return next;
}
/** Put a section before or after another one. */
export function placeSection(a, key, at, before = false) {
  const was = a.sections.indexOf(key);
  if (was === -1 || key === at || !a.sections.includes(at)) return null;
  const next = copy(a);
  next.sections.splice(was, 1);
  const to = next.sections.indexOf(at) + (before ? 0 : 1);
  if (to === was) return null;
  next.sections.splice(to, 0, key);
  return next;
}
/**
 * One keyboard step for an agent: up (-1) or down (+1) past its neighbour, and at a section's edge into the next section, at
 * the near end (up: its end, down: its start). `jump`: straight to the previous or next section, the same ends. `shown`: the
 * names drawn (an agent the list doesn't draw is no step of its own); `drawn`: whether a section is (one whose agents are all
 * in Favorites is not: a step goes past it, never into it); `open`: whether a section's rows are — into a folded one it
 * always goes to the end, as a drop on its heading does.
 */
export function stepAgent(a, name, delta, { jump = false, shown = () => true, drawn: visible = () => true, open = () => true } = {}) {
  const section = sectionOf(a, name);
  if (section === null || (delta !== 1 && delta !== -1)) return null;
  const drawn = (a.members.get(section) || []).filter((n) => n === name || shown(n)), beside = drawn[drawn.indexOf(name) + delta];
  if (!jump && beside !== undefined) return placeAgent(a, name, section, beside, delta < 0);
  const next = beyond(a, section, delta, visible);
  if (next === undefined) return null;
  const first = (a.members.get(next) || []).find(shown);
  return delta > 0 && open(next) && first !== undefined ? placeAgent(a, name, next, first, true) : placeAgent(a, name, next);
}
/** The next section up (-1) or down (+1) that is drawn. */
function beyond(a, key, delta, visible) {
  let i = a.sections.indexOf(key) + delta;
  while (a.sections[i] !== undefined && !visible(a.sections[i])) i += delta;
  return a.sections[i];
}
/** One keyboard step for a section: past the next one drawn, so it always changes what is seen. */
export function stepSection(a, key, delta, visible = () => true) {
  const at = beyond(a, key, delta, visible);
  return a.sections.includes(key) && at !== undefined ? placeSection(a, key, at, delta < 0) : null;
}
/** Where an agent stands, for a screen reader: its section, its place in it (from 1) and how many are there; null: nowhere. */
export function standing(a, name) {
  const section = sectionOf(a, name);
  if (section === null) return null;
  const names = a.members.get(section);
  return { section, place: names.indexOf(name) + 1, of: names.length };
}
/**
 * Undo of one move, after the list may have moved on (another device, an agent added or deleted since): the moved agent
 * goes back beside the neighbour it had, or to its old section's end when that neighbour left. Nothing else is touched.
 * null: it, or its old section, is gone, or it is back already.
 */
export function takeBack(now, before, name) {
  const section = sectionOf(before, name);
  if (section === null || sectionOf(now, name) === null || !now.sections.includes(section)) return null;
  const old = before.members.get(section), i = old.indexOf(name), here = now.members.get(section) || [];
  const after = old.slice(0, i).reverse().find((n) => here.includes(n));
  if (after !== undefined) return placeAgent(now, name, section, after, false);
  const ahead = old.slice(i + 1).find((n) => here.includes(n));
  return ahead !== undefined ? placeAgent(now, name, section, ahead, true) : placeAgent(now, name, section);
}
/**
 * How far each row is indented once a person has arranged the list (the leader's ruling on M-5731: a place chosen by hand
 * wins). The rows stay in `names`' order; one is indented only while it stands under its manager: right after it, or after
 * rows that are themselves under that manager. Anywhere else it is a row like any other.
 */
export function handDepths(names, managerOf) {
  const above = [];                                          // the managers this row stands under, outermost first
  return names.map((name) => {
    const manager = managerOf(name), at = manager ? above.lastIndexOf(manager) : -1;
    above.length = at + 1;
    const depth = above.length;
    above.push(name);
    return depth;
  });
}
/** Undo of a group's move: back beside the neighbour it had; the rest stays. null: it is gone, or back already. */
export function takeBackSection(now, before, key) {
  const i = before.sections.indexOf(key);
  if (i === -1 || !now.sections.includes(key)) return null;
  const above = before.sections.slice(0, i).reverse().find((k) => now.sections.includes(k));
  const below = before.sections.slice(i + 1).find((k) => now.sections.includes(k));
  return above !== undefined ? placeSection(now, key, above) : below !== undefined ? placeSection(now, key, below, true) : null;
}
/** `names` with those that are `shown` in the order of `seen`; the others keep their own places among them. */
export function asSeen(names, shown, seen) {
  const next = seen[Symbol.iterator]();
  return names.map((n) => (shown(n) ? next.next().value : n));
}
/** The same groups in the same order, each with the same agents in the same order. */
export function sameArrangement(a, b) {
  const text = (x) => JSON.stringify(x.sections.map((k) => [k, x.members.get(k) || []]));
  return text(a) === text(b);
}
