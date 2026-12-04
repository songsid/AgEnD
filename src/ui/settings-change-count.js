// M-4053: how many unsaved changes Settings holds, as the Save bar and the leave question both say it. Its own module
// (a new URL): an open tab keeps the settings-model.js it loaded first, and a named import that module lacks would
// stop the panel from linking after an upgrade.
/** A staged entry that carries several edits (the "You" group's preferences) counts each: the question said 1 while the bar said 2. */
export function stagedChangeCount(staged) {
  let n = 0;
  for (const c of staged.values()) n += c && Number.isInteger(c.count) && c.count > 0 ? c.count : 1;
  return n;
}
