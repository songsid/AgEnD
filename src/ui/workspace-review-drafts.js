// A session handle identifies the sign-in, never a credential. Without one keep the
// page-local map only. Never put a patch or an empty editor in browser storage.
const prefix = "agend_review_v1:";
const keyOf = (handle, instance, base) => prefix + JSON.stringify([handle, instance, base]);
export const reviewKey = a => JSON.stringify([a.path, a.side, a.number, a.code]);

function readNotes(key) {
  const notes = new Map();
  const raw = localStorage.getItem(key);
  let rows;
  try { rows = JSON.parse(raw || "[]"); } catch { return notes; }
  if (Array.isArray(rows)) for (const row of rows) {
    if (!row || typeof row.text !== "string" || !row.text.trim()) continue;
    const { path, side, number, code, text } = row;
    if (path !== undefined && (typeof path !== "string" || !path)) continue;
    if (side !== undefined && (!path || !["added", "removed"].includes(side)
      || !Number.isSafeInteger(number) || number < 1 || typeof code !== "string" || code.includes("\n"))) continue;
    const note = side ? { path, side, number, code, text } : { path, text };
    notes.set(reviewKey(note), note);
  }
  return notes;
}

export function reviewDrafts(handle, instance, base) {
  const key = handle ? keyOf(handle, instance, base) : null;
  let notes = new Map(), discarded = false;
  try { if (key) notes = readNotes(key); } catch { /* corrupt or blocked storage */ }
  function write(rows) {
    if (rows.size) localStorage.setItem(key, JSON.stringify([...rows.values()]));
    else localStorage.removeItem(key);
  }
  return {
    notes,
    edit(anchor, value) {
      if (discarded) return;
      const id = reviewKey(anchor);
      if (value == null) notes.delete(id);
      else notes.set(id, { ...anchor, text: value });
      if (!key) return;
      try {
        // Update just this anchor. Another tab may have edited a different file.
        const stored = readNotes(key);
        if (value?.trim()) stored.set(id, notes.get(id));
        else stored.delete(id);
        write(stored);
      } catch { /* the in-memory editor still works */ }
    },
    sent(submitted) {
      notes.clear();
      if (discarded || !key) return;
      try {
        const stored = readNotes(key);
        for (const note of submitted) {
          const id = reviewKey(note);
          if (stored.get(id)?.text === note.text) stored.delete(id);
        }
        write(stored);
      } catch { /* storage may have become unavailable */ }
    },
    discard() {
      discarded = true;
      notes.clear();
      try { if (key) localStorage.removeItem(key); } catch { /* storage blocked */ }
    },
  };
}
