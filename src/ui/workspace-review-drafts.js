// A session handle identifies the sign-in, never a credential. Without one keep the
// page-local map only. Never put a patch or an empty editor in browser storage.
const prefix = "agend_review_v1:";
const keyOf = (handle, instance, base, branch) => prefix + JSON.stringify([handle, instance, base, branch]);
export const reviewKey = a => JSON.stringify([a.path, a.side, a.number, a.code]);

// A confirmed removal invalidates every comparison for that agent on this origin,
// including a different branch or a draft the current page has never loaded.
export function purgeReviewDrafts(instance) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      let parts;
      try { parts = JSON.parse(key.slice(prefix.length)); } catch { continue; }
      if (Array.isArray(parts) && parts[1] === instance) localStorage.removeItem(key);
    }
  } catch { /* storage blocked */ }
}

function readNotes(key) {
  const notes = new Map();
  const raw = localStorage.getItem(key);
  let saved;
  try { saved = JSON.parse(raw); } catch { return { notes }; }
  const rows = saved?.rows;
  if (Array.isArray(rows)) for (const row of rows) {
    if (!row || typeof row.text !== "string" || !row.text.trim()) continue;
    const { path, side, number, code, text } = row;
    if (path !== undefined && (typeof path !== "string" || !path)) continue;
    if (side !== undefined && (!path || !["added", "removed"].includes(side)
      || !Number.isSafeInteger(number) || number < 1 || typeof code !== "string" || code.includes("\n"))) continue;
    const note = side ? { path, side, number, code, text } : { path, text };
    notes.set(reviewKey(note), note);
  }
  const clientId = typeof saved?.clientId === "string" && /^c[0-9a-f]{24}$/.test(saved.clientId) ? saved.clientId : null;
  return { notes, clientId };
}

export function reviewDrafts(handle, instance, base, branch) {
  const key = handle ? keyOf(handle, instance, base, branch) : null;
  let notes = new Map(), clientId, discarded = false;
  try { if (key) ({ notes, clientId } = readNotes(key)); } catch { /* corrupt or blocked storage */ }
  function write(rows, attempt) {
    if (rows.size) localStorage.setItem(key, JSON.stringify({ rows: [...rows.values()], clientId: attempt }));
    else localStorage.removeItem(key);
  }
  return {
    notes,
    // Save the retry identity with exactly the submitted draft, before starting the
    // POST. A reload after losing the response must not create a second message.
    begin(fresh) {
      if (!key || discarded) return fresh;
      if (clientId) return clientId;
      try {
        const stored = readNotes(key);
        // Opening X before typing on Y can give the editors a different order
        // from storage. Compare by anchor, then save the order the agent receives.
        const submitted = new Map([...notes].filter(([, note]) => note.text.trim()));
        if (submitted.size === stored.notes.size && [...submitted].every(([id, note]) =>
          stored.notes.get(id)?.text === note.text)) {
          clientId = stored.clientId || fresh;
          write(submitted, clientId);
        }
      } catch { /* the queue still retains the ID in memory */ }
      return clientId || fresh;
    },
    edit(anchor, value) {
      if (discarded) return;
      const id = reviewKey(anchor);
      const previous = notes.get(id)?.text ?? "";
      if (value == null) notes.delete(id);
      else notes.set(id, { ...anchor, text: value });
      if (value === previous) return; // opening an empty editor is local to this tab
      clientId = null;
      if (!key) return;
      try {
        // Update just this anchor. Another tab may have edited a different file.
        const stored = readNotes(key).notes;
        if (value?.trim()) stored.set(id, notes.get(id));
        else if (previous && stored.get(id)?.text === previous) stored.delete(id);
        else return; // A stale tab cannot delete a different comment or invalidate its retry ID.
        write(stored);
      } catch { /* the in-memory editor still works */ }
    },
    sent(submitted) {
      const sentId = clientId;
      clientId = null;
      notes.clear();
      if (discarded || !key) return;
      try {
        const { notes: stored, clientId: other } = readNotes(key);
        const before = stored.size;
        for (const note of submitted) {
          const id = reviewKey(note);
          if (stored.get(id)?.text === note.text) stored.delete(id);
        }
        if (stored.size !== before && (!other || other === sentId)) write(stored);
      } catch { /* storage may have become unavailable */ }
    },
    discard() {
      discarded = true;
      notes.clear();
      try { if (key) localStorage.removeItem(key); } catch { /* storage blocked */ }
    },
  };
}
