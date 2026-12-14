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
  const head = typeof saved?.head === "string" && /^[a-f0-9]{8}$/.test(saved.head) ? saved.head : undefined;
  const positions = Array.isArray(saved?.positions) ? saved.positions : [];
  return { notes, clientId, head, positions };
}

export function reviewDrafts(handle, instance, base, branch) {
  const key = handle ? keyOf(handle, instance, base, branch) : null;
  let notes = new Map(), attempt, discarded = false;
  try {
    if (key) {
      const saved = readNotes(key);
      notes = saved.notes;
      if (saved.clientId) attempt = { clientId: saved.clientId, head: saved.head, positions: saved.positions, rows: [...notes.values()] };
    }
  } catch { /* corrupt or blocked storage */ }
  function write(rows, clientId, head, positions) {
    if (rows.size) localStorage.setItem(key, JSON.stringify({ rows: [...rows.values()], clientId, head, positions }));
    else localStorage.removeItem(key);
  }
  return {
    notes,
    snapshot() {
      const local = [...notes].filter(([, n]) => n.text.trim());
      const ids = new Set(local.map(([id]) => id));
      let retry = attempt;
      if (key && !discarded) try {
        const saved = readNotes(key);
        // Mirror begin() for a retry initiated by another tab before this one.
        if (!retry && saved.clientId && saved.notes.size === local.length &&
          local.every(([id, n]) => saved.notes.get(id)?.text === n.text)) {
          retry = { head: saved.head, rows: [...saved.notes.values()], positions: saved.positions };
        }
        for (const id of saved.notes.keys()) ids.add(id);
      } catch { /* page only */ }
      return { count: ids.size, retry };
    },
    watch(draw) {
      if (!key || typeof window === "undefined") return;
      const changed = e => { if (e.key == null || e.key === key) draw(); };
      window.addEventListener("storage", changed);
      return () => window.removeEventListener("storage", changed);
    },
    // The first attempt binds a client ID to an ordered batch. Resolve both before
    // formatting: a second tab may have opened these editors in another order.
    begin(fresh, head, locate) {
      if (attempt) return attempt;
      const submitted = new Map([...notes].filter(([, note]) => note.text.trim()));
      const rows = [...submitted.values()];
      // Freeze line positions with the client ID. A later retry can see a different diff.
      const positions = locate && rows.map(locate);
      attempt = { clientId: fresh, head, rows, positions };
      if (!key || discarded) return attempt;
      try {
        const stored = readNotes(key);
        if (submitted.size !== stored.notes.size || [...submitted].some(([id, note]) =>
          stored.notes.get(id)?.text !== note.text)) return attempt;
        if (stored.clientId) {
          attempt = { clientId: stored.clientId, head: stored.head, positions: stored.positions, rows: [...stored.notes.values()] };
        } else {
          write(submitted, fresh, head, positions);
        }
      } catch { /* keep this attempt in memory */ }
      return attempt;
    },
    edit(anchor, value) {
      if (discarded) return;
      const id = reviewKey(anchor);
      const previous = notes.get(id)?.text ?? "";
      if (value == null) notes.delete(id);
      else notes.set(id, { ...anchor, text: value });
      if (value === previous) return; // opening an empty editor is local to this tab
      attempt = null;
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
      const sentId = attempt?.clientId;
      attempt = null;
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
      attempt = null;
      notes.clear();
      try { if (key) localStorage.removeItem(key); } catch { /* storage blocked */ }
    },
  };
}
