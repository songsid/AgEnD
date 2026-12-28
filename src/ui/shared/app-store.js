// #1408 §5: the app-wide state every panel and the sidebar read — the instances and what the stream says about them.
// It lives as long as the page; panels come and go. A tiny observable: subscribe(fn) → unsubscribe; a change notifies
// once per update. Chat's own state (messages, drafts, files…) is the chat store (chat-store.js), page-lived as well.
import { useEffect, useRef, useState } from "./app-html.js";

/** S-356 (S-344 F3): equal at the top level — the same value, or plain objects/arrays whose own entries are the same values. */
export function shallowEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && Object.is(a[k], b[k]));
}

export function createStore(initial) {
  let state = initial;
  const subs = new Set();
  return {
    get: () => state,
    set(patch) {
      const next = typeof patch === "function" ? patch(state) : { ...state, ...patch };
      if (next === state) return;
      state = next;
      for (const fn of [...subs]) fn(state);
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

/** The app's store. `ready`: a status frame has arrived (before it, an unknown instance may just not be listed yet).
 *  `exec`: each instance's raw execution state (working / idle / stuck / null); `awaiting`: what it
 *  waits on at its terminal (text, "" when unknown), absent when it waits on nothing. `hydration`: a late catch-up
 *  (app-stream.js catchUp) — "catching" / "retrying" / "failed" / "ok"; `retryHydration` asks for it again.
 *  `connections`: how many chat connections the fleet has (#1519 P7: 0 is web-only — the first-run card); null until known. */
export const appStore = createStore({ ready: false, instances: [], exec: {}, awaiting: {}, connection: "connecting", needs: [], connections: null,
  hydration: "none", retryHydration: null });

/**
 * #1920 phase 3: this page is a guest's — the server says so on <body> (data-tier="guest"). A guest sees only its own
 * agents' chats: no fleet, Needs you, Settings or new agent, and nothing it may not read is asked
 * for (each would be refused). The server checks every request regardless; this only keeps the page to what works.
 */
export function guestPage() {
  return typeof document !== "undefined" && !!document.body && document.body.dataset.tier === "guest";
}
/** #2855: this guest's access is Trusted — its page offers View (read-only) and search (the server's, on <body>). */
export function guestTrusted() {
  return guestPage() && document.body.dataset.guestLevel === "trusted";
}
/** Who a guest's page is signed in as: its web name and its platform (the server's, on <body>). */
export function guestBadge() {
  const d = typeof document !== "undefined" && document.body ? document.body.dataset : {};
  return { name: d.guestName || "", platform: d.guestPlatform || "" };
}

// S-356 (S-344 F3): a frame's values that equal the store's keep the store's own objects, so a frame that repeats the last
// one changes nothing (createStore notifies nobody) and an instance that didn't move keeps its object (a component that
// selects it, useStore's `select`, isn't drawn again). Compared as JSON: the frame is JSON.
const sameJson = (a, b) => a === b || (a !== undefined && JSON.stringify(a) === JSON.stringify(b));
const kept = (old, next) => (sameJson(old, next) ? old : next);
function keptList(old, next) {
  if (!Array.isArray(old)) return next;
  const byName = new Map(old.map(i => [i?.name, i]));
  const out = next.map(i => kept(byName.get(i?.name), i));
  return out.length === old.length && out.every((i, k) => i === old[k]) ? old : out;
}

/** Fold one status frame (stream or poll) into the store. */
export function applyStatus(d) {
  if (!d || !Array.isArray(d.instances)) return;
  const s = appStore.get();
  const exec = {}, awaiting = {};
  for (const i of d.instances) {
    // The raw execution state, as the "activity" events carry it; `state` may be the presentation "awaiting_input".
    exec[i.name] = (i.execution_state !== undefined ? i.execution_state : i.state) ?? null;
    if (i.state === "awaiting_input") awaiting[i.name] = typeof i.interaction_summary === "string" ? i.interaction_summary : "";
  }
  // The server's uptime is not kept: nothing reads it, and it moves every frame (S-356).
  const patch = { ready: true, instances: keptList(s.instances, d.instances), exec: kept(s.exec, exec), awaiting: kept(s.awaiting, awaiting),
    startup: kept(s.startup, d.startup?.phase === "starting" ? d.startup : null),
    connections: typeof d.connections === "number" ? d.connections : null,
    windowsCli: d.windows_cli === true,
    // M-5487 / M-5771: setup guide or post-answer starter panel ({ agent, later, answered? }), else null.
    setup: kept(s.setup, d.setup && typeof d.setup === "object"
      ? { agent: typeof d.setup.agent === "string" ? d.setup.agent : null, later: d.setup.later === true, ...(d.setup.answered === true ? { answered: true } : {}) }
      : null),
    // S-120: the public link's state as the status frame carries it ({ state, expiresAt?, noExpiry? }), for 存取與安全 → 總覽.
    publicLink: kept(s.publicLink, d.publicLink && typeof d.publicLink.state === "string" ? d.publicLink : null),
    // #1665: the host preferences' revision (app-prefs.js re-reads them when it moves).
    prefsRev: typeof d.prefs_rev === "number" ? d.prefs_rev : null,
    // #1629: the agents' themes' revision (app-themes.js re-reads them when it moves).
    themesRev: typeof d.themes_rev === "number" ? d.themes_rev : null,
    // #1685: host memory pressure slowing or holding new agents ("elevated" | "critical"), else null.
    hostMemory: d.host_memory === "elevated" || d.host_memory === "critical" ? d.host_memory : null,
    // #2015: while it lasts, the largest processes in the fleet and whose they are (at most 3; anything else dropped).
    hostMemoryTop: kept(s.hostMemoryTop, hostMemoryTop(d.host_memory_top)),
    // #2910 D2 (#2925 review): the newest Notice on a web-only fleet — a polling page reads the list again when it moves.
    noticesNewest: Number.isSafeInteger(d.notices_newest) ? d.notices_newest : null,
    // M-5355: its change number, which moves for one reworded or taken back too.
    noticesRev: Number.isSafeInteger(d.notices_rev) ? d.notices_rev : null };
  // S-356 (S-344 F3): a frame that changes nothing notifies nobody (only here: other callers may set an object they changed in place).
  if (Object.keys(patch).every(k => Object.prototype.hasOwnProperty.call(s, k) && Object.is(s[k], patch[k]))) return;
  appStore.set(patch);
}

/**
 * #2910 D2 (#2925 review): a web-only fleet's Notices as the page keeps them. A list read (GET /ui/notices/list), a live
 * one (SSE `notice`) and a read mark (POST /ui/notices/seen) can answer in any order, so each is merged, never
 * replaced: the newest NOTICES_KEPT by id (a list read never drops one that arrived live after it was taken), and the
 * read mark only moves forward. Unread is counted here from the two.
 */
export const NOTICES_KEPT = 500;
const revOf = (v) => (v && Number.isSafeInteger(v.rev) ? v.rev : null);
/**
 * M-5355: the Fleet numbers every change to its Notices (one added, reworded or taken back). `listRev`: the change the last
 * list read was taken at. `live`: id → the change a live event brought for it since; a list read before that change neither
 * undoes a rewording nor brings a removed one back. `rev`: up to which change the page is complete — a gap (an event
 * missed) leaves it behind, and so does a page that hears no events: the status frame's number then asks for a read.
 */
function noticesState(enabled, byId, seen, { listRev = null, rev = null, live = {} } = {}) {
  const all = [...byId.values()].sort((a, b) => b.id - a.id);
  const items = all.filter((notice, index) => index < NOTICES_KEPT || (notice.hubSharing?.undoUntil || 0) > Date.now());
  return { enabled, items, seen, unread: items.filter((n) => n.id > seen).length, listRev, rev, live };
}
const validNotice = (n) => !!n && Number.isSafeInteger(n.id) && n.id > 0 && typeof n.text === "string";
const itemsById = (cur) => new Map((cur && Array.isArray(cur.items) ? cur.items : []).map((x) => [x.id, x]));
export function mergeNoticeList(cur, d) {
  const had = itemsById(cur), seen = Math.max(cur ? cur.seen | 0 : 0, d ? d.seen | 0 : 0), listRev = revOf(d);
  // Older than the list the page already has: nothing in it is news.
  if (listRev !== null && cur && Number.isSafeInteger(cur.listRev) && listRev < cur.listRev) return noticesState(cur.enabled, had, seen, cur);
  const live = Object.fromEntries(Object.entries((cur && cur.live) || {}).filter(([, r]) => listRev !== null && r > listRev));
  const byId = new Map();
  for (const n of Array.isArray(d && d.items) ? d.items : []) if (validNotice(n) && !(n.id in live)) byId.set(n.id, n);
  const listNewest = Math.max(0, ...byId.keys());
  // Kept from the page: what a live event changed after the list was read (with no change numbers: what is newer than it).
  for (const [id, n] of had) if (!byId.has(id) && (listRev === null ? id > listNewest : id in live)) byId.set(id, n);
  let rev = listRev;
  if (rev !== null) for (const r of Object.values(live).sort((a, b) => a - b)) if (r === rev + 1) rev = r;
  return noticesState(!!(d && d.enabled === true), byId, seen, { listRev, rev, live });
}
/** `event` (M-5355) is the whole SSE `notice`, with its change number: it may take a kept notice back (`removed`: its id) or reword one (`changed`). */
export function addNotice(cur, n, event = null) {
  if (!cur || !cur.enabled) return cur;
  const removed = event && Number.isSafeInteger(event.removed) ? event.removed : null, changed = !!(event && event.changed === true);
  if (removed === null && !validNotice(n)) return cur;
  const id = removed ?? n.id, r = revOf(event), live = cur.live || {}, byId = itemsById(cur), previous = byId.get(id);
  if (r !== null && r <= Math.max(cur.listRev ?? 0, live[id] ?? 0)) return cur;     // the page has this change, or a later one
  if (removed !== null) byId.delete(id);
  else if (changed ? !!previous : !previous || (n.hubSharing && previous.hubSharing && n.hubSharing.key === previous.hubSharing.key
    && n.hubSharing.version > previous.hubSharing.version)) byId.set(id, n);
  else if (r === null) return cur;
  return noticesState(true, byId, cur.seen | 0, { listRev: cur.listRev ?? null, rev: r !== null && r === cur.rev + 1 ? r : cur.rev ?? null,
    live: r === null ? live : Object.fromEntries([...Object.entries(live).filter(([k]) => k !== String(id)), [id, r]].sort((a, b) => a[1] - b[1]).slice(-NOTICES_KEPT)) });
}
/** What the status frame names that the page does not have yet: its newest Notice, or (M-5355) its latest change. 0: nothing. */
export function noticesCatchUp(s) {
  const have = s && s.notices && s.notices.items.length ? s.notices.items[0].id : 0;
  if (s && Number.isSafeInteger(s.noticesNewest) && s.noticesNewest > have) return s.noticesNewest;
  return s && Number.isSafeInteger(s.noticesRev) && s.noticesRev > ((s.notices && s.notices.rev) || 0) ? s.noticesRev : 0;
}
/** After a read that left the page still behind: try again this soon (a failed read waits longer). */
export const NOTICES_RETRY_MS = { stale: 1000, failed: 5000 };
/**
 * #2910 D2 (#2925 review r2): the page's reads of GET /ui/notices/list. One at a time (a second ask joins the read in
 * flight); once a read settles, the page asks again if it is still behind what the status frame names (an older read
 * that was already in flight, or one that failed) — after NOTICES_RETRY_MS, and again until it catches up. Never a
 * watermark set before a read succeeded.
 */
export function createNoticesSync({ store, fetchList, setTimer = (fn, ms) => setTimeout(fn, ms), now = () => Date.now() }) {
  let inFlight = null, retryAt = 0, timer = null, on = false;
  const behind = () => on && noticesCatchUp(store.get()) > 0;
  const recheck = () => { if (!inFlight && behind() && now() >= retryAt) read(); };
  const later = (ms) => {
    retryAt = now() + ms;
    if (timer === null) timer = setTimer(() => { timer = null; recheck(); }, ms);
  };
  function read() {
    return (inFlight ??= Promise.resolve().then(fetchList).then((d) => {
      if (!d || !Array.isArray(d.items)) throw new Error("no list");
      store.set({ notices: mergeNoticeList(store.get().notices, d), noticesError: false });
      return true;
    }).catch(() => { store.set({ noticesError: true }); return false; }).then((ok) => {
      inFlight = null;
      if (behind()) later(ok ? NOTICES_RETRY_MS.stale : NOTICES_RETRY_MS.failed);
      else retryAt = 0;
    }));
  }
  return {
    /** The fleet is web-only: start (the first read), and follow the status frame from now on. */
    start() { if (!on) { on = true; read(); } },
    read,
    recheck,
    started: () => on,
  };
}
export function applyNoticesSeen(cur, seen) {
  if (!cur || !Number.isSafeInteger(seen) || seen <= (cur.seen | 0)) return cur;
  return noticesState(cur.enabled, new Map(cur.items.map((x) => [x.id, x])), seen, cur);
}

/** #2015: the status frame's host_memory_top, as the dashboard keeps it: well-formed entries only, at most 3. */
export function hostMemoryTop(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 3).flatMap(p => p && typeof p.name === "string" && Number.isSafeInteger(p.pid) && Number.isSafeInteger(p.rssBytes) && p.rssBytes >= 0
    && ["fleet", "tmux", "instance", "other"].includes(p.owner)
    ? [{ name: p.name.slice(0, 64), pid: p.pid, rssBytes: p.rssBytes, owner: p.owner, ...(p.owner === "instance" && typeof p.instance === "string" ? { instance: p.instance.slice(0, 128) } : {}) }]
    : []);
}

/** One "activity" event: an instance started or stopped working. */
export function applyActivity(d) {
  if (!d || typeof d.instance !== "string") return;
  // S-356: an edge that repeats the state already held changes nothing.
  appStore.set(s => (Object.prototype.hasOwnProperty.call(s.exec, d.instance) && s.exec[d.instance] === (d.state ?? null) ? s : { ...s, exec: { ...s.exec, [d.instance]: d.state ?? null } }));
}

const UNSET = Object.freeze({});
/** Re-render on every store change; returns the current state. S-356 (S-344 F3): with `select`, returns select(state) and
 *  re-renders only when that slice changes (shallowEqual: return the values a component reads, e.g. `{ ready, inst }`).
 *  The slice is taken again at each render, so a `select` that reads props (an instance's name) is never stale. */
export function useStore(store = appStore, select = null) {
  const pick = useRef(select); pick.current = select;
  const slice = useRef(UNSET), [, redraw] = useState(0);
  // Without `select`, every new state is drawn (as before S-356): a store may set an object it changed in place to say so.
  const of = (s) => (pick.current ? pick.current(s) : s), same = (a, b) => (pick.current ? shallowEqual(a, b) : Object.is(a, b));
  const now = of(store.get());
  if (slice.current === UNSET || !same(slice.current, now)) slice.current = now;
  useEffect(() => {
    const on = (s) => { if (!same(slice.current, of(s))) redraw(n => n + 1); };
    on(store.get());
    return store.subscribe(on);
  }, [store]);
  return slice.current;
}
