// M-4159 (#4808): the web chat composer's `@` menu — agents, then the people seen in this fleet's chats. The person types
// `@`, picks a row, and the box holds `@<instance name>` (what send_to_instance takes) or `@<name>`, then a space. Nothing
// about it is stored: the text is the message.
//   - The word at the caret and its replacement are the shared trigger-complete.js's "@" rule — the one the Tasks comment
//     box uses: no menu inside an address (`me@host`), a path or code.
//   - mentionRows: what the menu offers for a query (pure).
//   - createPeopleIndex: the names from GET /ui/people (an admin's only: the server refuses a guest), asked when a menu
//     first opens and again after PEOPLE_TTL_MS; a refusal or a failure is simply no people.

import { insertAtTrigger, triggerAt } from "./trigger-complete.js";

export const MENTION_ROWS_MAX = 8;
export const PEOPLE_TTL_MS = 60_000;

/** The `@query` being typed at the caret, or null: { start: where the "@" is, query: the characters after it }. */
export const chatMentionAt = (text, caret) => triggerAt(text, caret, "@");

const fold = (s) => String(s || "").toLocaleLowerCase();
/** 0: a word of it starts with the query, 1: it has the query inside, -1: neither. */
function rank(values, q) {
  let best = -1;
  for (const v of values) {
    const s = fold(v);
    if (!s) continue;
    if (s.startsWith(q) || s.split(/[\s._-]+/).some((w) => w.startsWith(q))) return 0;
    if (s.includes(q)) best = 1;
  }
  return best;
}

/**
 * The rows for a query: the agents (by instance name or display name), then the people (by name), starting matches before
 * inner ones within each, each kept in the order given (the roster's; the people newest first), at most `limit` in all.
 * A guest page passes no people. A person whose name is an agent's instance name is not offered twice.
 * Row: { kind: "agent", key, insert: instance name, label: display name or the name, inst } | { kind: "person", key, insert, label }.
 */
export function mentionRows({ instances = [], people = [], query = "", limit = MENTION_ROWS_MAX }) {
  const q = fold(query);
  const agents = [], persons = [];
  const names = new Set();
  for (const inst of instances) {
    if (!inst || typeof inst.name !== "string" || !inst.name) continue;
    names.add(fold(inst.name));
    const label = typeof inst.display_name === "string" && inst.display_name.trim() ? inst.display_name.trim() : inst.name;
    const r = q ? rank([inst.name, label], q) : 0;
    if (r >= 0) agents.push({ r, row: { kind: "agent", key: `a:${inst.name}`, insert: inst.name, label, inst } });
  }
  const seen = new Set();
  for (const name of people) {
    if (typeof name !== "string" || !name.trim()) continue;
    const clean = name.trim(), k = fold(clean);
    if (names.has(k) || seen.has(k)) continue;
    seen.add(k);
    const r = q ? rank([clean], q) : 0;
    if (r >= 0) persons.push({ r, row: { kind: "person", key: `p:${k}`, insert: clean, label: clean } });
  }
  const order = (list) => [...list.filter((x) => x.r === 0), ...list.filter((x) => x.r === 1)].map((x) => x.row);
  return [...order(agents), ...order(persons)].slice(0, limit);
}

/**
 * The sidebar's dot for a status (instance-nav.js `dotState` → its DOT table): the same colour and shape the person sees beside
 * the agent there. Quota pauses show a warning, manual pauses an empty ring and stopped agents a solid grey dot.
 * Keep this table local because a tab opened before an upgrade
 * keeps its old instance-nav.js, which does not export the table (tests pin the two together).
 */
export const MENTION_DOT_CLASS = Object.freeze({
  quota: "warn", queued: "off", starting: "busy", needs: "warn", crashed: "bad", paused: "off hollow",
  stopped: "off", stuck: "warn", working: "busy", idle: "ok",
});
export const mentionDotClass = (state) => (Object.hasOwn(MENTION_DOT_CLASS, state) ? MENTION_DOT_CLASS[state] : MENTION_DOT_CLASS.stopped);

/** Are there rows below what the list shows (its bottom fades then)? A px of rounding is not "more". */
export function mentionListHasMore(list) {
  const rest = Number(list?.scrollHeight) - Number(list?.scrollTop) - Number(list?.clientHeight);
  return Number.isFinite(rest) && rest > 1;
}

/**
 * The list's height when more rows than fit remain: its bottom edge cut through the text of the last row it can reach
 * (MENTION_CUT of its height), so a cut row (under the fade) says "more below" — a whole row, dimmed by the fade, read as a disabled one. null: everything fits
 * (no snap). `cap`: the most the stylesheet allows (border box, px); `rows`: the options' offsetTop/offsetHeight (from the
 * list's padding edge); `inset`: the top border; `full`: the border-box height everything would need.
 */
/** Where the edge cuts the last row it shows: through its text (which starts ~16px into a 44px row), so the top of the glyphs
 * shows above the short fade — at half a row, the fade covered the text and it read as empty padding (leader, #4810 shots). */
export const MENTION_CUT = 0.68;

export function mentionSnapHeight({ cap, rows, inset = 0, full }) {
  if (!(cap > 0) || !(full > cap + 1)) return null;
  let best = null;
  for (const { top, height } of rows) {
    const cut = Math.round(inset + top + height * MENTION_CUT);
    if (height > 0 && cut <= cap) best = cut;
  }
  return best;
}

/** Below what is visible above the menu, at least this much is left clear. */
export const MENTION_TOP_CLEAR = 8;

/**
 * The list's height (border box, px), or null to leave the stylesheet's: at most the room between `viewTop` (the panel's
 * header or the visible view's top, whichever is lower) and `menuBottom` (its bottom edge, over the composer — it grows up from
 * there), and the stylesheet's `cssCap`; and when more rows remain than that shows, cut through the middle of the last row it
 * reaches (mentionSnapHeight). A room too small for that much of a row is the room itself: the list never reaches above it.
 */
export function mentionMenuHeight({ cssCap, menuBottom, viewTop = 0, rows, inset = 0, full }) {
  const room = Math.floor(Number(menuBottom) - Number(viewTop) - MENTION_TOP_CLEAR);
  const cap = Number.isFinite(room) ? Math.max(0, Math.min(Number(cssCap) || 0, room)) : Number(cssCap) || 0;
  if (!(full > cap + 1)) return null;
  const cut = mentionSnapHeight({ cap, rows, inset, full });
  return cut != null ? cut : cap;
}

/**
 * Can the list, at this height (mentionMenuHeight's; null: the stylesheet's `cssCap`), show any row's text (MENTION_CUT of it)?
 * No: the menu steps aside until the room comes back (Prism #4810: a list with no visible row still took Enter and Tab).
 */
export function mentionMenuShowsRow({ height, cssCap, rows, inset = 0 }) {
  const room = height != null ? Number(height) : Number(cssCap);
  if (!Number.isFinite(room)) return true;               // no layout to judge by: as the stylesheet draws it
  return rows.some(({ top, height: h }) => h > 0 && Math.round(inset + top + h * MENTION_CUT) <= room);
}

/** Scroll the list (only the list, never the page) so the row is in view — clear of the fade when more rows follow it. */
export function keepMentionInView(list, row, fade = 12) {   // app.css: .men-more::after's height
  const top = Number(row.offsetTop), bottom = top + Number(row.offsetHeight), view = Number(list.clientHeight);
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || !(view > 0)) return;
  const below = row.nextElementSibling ? fade : 0;
  if (top < list.scrollTop) list.scrollTop = Math.max(0, top - (row.previousElementSibling?.classList?.contains("men-head") ? Number(row.previousElementSibling.offsetHeight) || 0 : 0));
  else if (bottom + below > list.scrollTop + view) list.scrollTop = bottom + below - view;
}

/**
 * The text with the `@query` at `at` replaced by `@<row.insert> ` and where the caret goes (the shared rule: one space after,
 * unless one is already there or a line break follows). `names`: every name the menu can offer, so a shorter one is not run
 * on into a longer one by the text after the caret.
 */
export const insertChatMention = (text, at, caret, row, names = []) => insertAtTrigger(text, at, caret, "@", row.insert, names);

/**
 * The people the page knows: GET /ui/people, asked when the menu first needs it and again once PEOPLE_TTL_MS has passed
 * (a monotonic clock). Anything but a 200 with a list is no people — a guest's or a read-only page's 403 included.
 */
export function createPeopleIndex(fetchImpl, now = () => performance.now()) {
  let names = [], at = null, inFlight = null;
  return {
    current: () => names,
    /** Resolves to the names (fresh, or the last ones while one is not due). */
    load() {
      if (at !== null && now() - at < PEOPLE_TTL_MS) return Promise.resolve(names);
      if (inFlight) return inFlight;
      inFlight = Promise.resolve()
        .then(() => fetchImpl("/ui/people", { credentials: "same-origin" }))
        .then((res) => (res && res.ok ? res.json() : null))
        .then((body) => { names = body && Array.isArray(body.people) ? body.people.filter((n) => typeof n === "string" && n.trim()).slice(0, 200) : []; })
        .catch(() => { names = []; })
        .then(() => { at = now(); inFlight = null; return names; });
      return inFlight;
    },
  };
}
