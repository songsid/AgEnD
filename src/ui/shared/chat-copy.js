// M-5444: the copy of recent chats this browser may keep, so that a chat is there at once while the server's answer is on its way
// (docs/design/local-chat-copy-m5444.md). This file is the copy itself: what is written, how it is locked, and when it goes. It draws nothing.
//
// - Locked with a key only the server can give, for this sign-in only, held in memory in a form that can't be read out again. Everything is encrypted:
//   the messages, and the list of chats with its names and times. A record is named by a keyed hash. What shows from outside: that there is a copy, how
//   many chats it has and how big they are.
// - Two rules end it: a page without a key deletes all of it (dropChatCopy), and what this page's key does not open is deleted (open, read).
// - The database carries the mark of the sign-in that owns it. Every write and delete asks for it in the same transaction, so a tab left from an earlier
//   sign-in can do nothing to it. A tab that deletes the database closes every other tab's connection first; those stop there.
// - Text of an agent's own chat only: see `keepable`. Anything that fails means no copy, never an error for the chat.
export const DB_NAME = "agend-chat-copy";
/**
 * `version`: the database is emptied when it is opened with a newer one, before anything is read from it. 2 (M-5847): version 1 also kept ClassicBot rooms
 * and their sub-topics, and a page shows a copy before it knows which chats are rooms.
 */
export const COPY = Object.freeze({ version: 2, chats: 10, messages: 50, chatBytes: 256 * 1024, days: 7 });
const DAY_MS = 86_400_000;
const utf8 = new TextEncoder(), text = new TextDecoder();

/** The page's mark, taken off the page: { on, key, mark } for a sign-in with a copy, { off: true } where the person turned it off, else null. */
export function takeChatCopyMark(body = globalThis.document?.body) {
  const d = body?.dataset; if (!d) return null;
  const { chatCopy: state, chatCopyKey: key, chatCopyMark: mark } = d;
  delete d.chatCopy; delete d.chatCopyKey; delete d.chatCopyMark;
  if (state === "off") return { off: true };
  return state === "on" && key && /^[0-9a-f]{16}$/.test(mark || "") ? { on: true, key, mark } : null;
}

// ── The browser's database, as the few steps the copy needs. `owned`: a change in one transaction, only while the database carries `mark` and its list is the
// one the change was made from (`rev`): two tabs of one sign-in keep one list. Its answer: true, false (not ours any more) or "changed" (start again). ──
/** Which list this is: every one is sealed with a new random start value. */
export const revOf = (sealed) => (sealed ? [...sealed.iv].join() : "");
const asked = (req) => new Promise((ok, no) => { req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error); });
export async function openIndexedDb(idb = globalThis.indexedDB) {
  const req = idb.open(DB_NAME, COPY.version);
  req.onupgradeneeded = () => { const db = req.result; for (const s of [...db.objectStoreNames]) db.deleteObjectStore(s); db.createObjectStore("meta"); db.createObjectStore("chats"); };
  const db = await asked(req); let gone = false;
  db.onversionchange = () => { gone = true; db.close(); };       // another tab deletes it: let it, and stop
  const run = (fn) => new Promise((ok, no) => {
    if (gone) { no(new Error("gone")); return; }
    const tx = db.transaction(["meta", "chats"], "readwrite"); let out;
    tx.oncomplete = () => ok(out); tx.onerror = tx.onabort = () => no(tx.error || new Error("aborted"));
    fn(tx.objectStore("meta"), tx.objectStore("chats"), (v) => { out = v; });
  });
  return {
    claim: (mark) => run((meta, chats, done) => { const r = meta.get("mark"); r.onsuccess = () => { done(r.result === mark); if (r.result !== mark) { meta.clear(); chats.clear(); meta.put(mark, "mark"); } }; }),
    get: (store, id) => run((meta, chats, done) => { const r = (store === "meta" ? meta : chats).get(id); r.onsuccess = () => done(r.result); }),
    owned: (mark, change, rev) => run((meta, chats, done) => { const r = meta.get("mark"), l = meta.get("list"); l.onsuccess = () => { if (r.result !== mark) { done(false); return; } if (revOf(l.result) !== rev) { done("changed"); return; }
      for (const [store, id, value] of change) { const s = store === "meta" ? meta : chats; if (value === undefined) s.delete(id); else s.put(value, id); } done(true); }; }),
    wipe: (mark) => run((meta, chats, done) => { const r = meta.get("mark"); r.onsuccess = () => { if (r.result !== mark) { done(false); return; } meta.delete("list"); chats.clear(); done(true); }; }),
    close: () => { gone = true; db.close(); },
  };
}
/** Deletes the whole copy, whoever's it is. A tab that still has it open lets go of it. */
export async function dropChatCopy(idb = globalThis.indexedDB) {
  try { if (idb) await new Promise((ok) => { const r = idb.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => ok(); }); } catch { /* storage refused: there is nothing to delete either */ }
}

// ── What is kept ──
const STEERED = new Set(["added", "interrupted", "sent", "unsupported", "refused", "held", "held_unverified"]), TICKED = new Set(["queued", "processing", "delivered", "handed", "consumed"]);
/**
 * M-5573: what places and marks a person's message in the thread (#3731): when it was handed over, how its interjection went, that it still waits. The tick only
 * beside one of those marks: there it takes part in how the line wraps. Never the message's own id, so nothing can be sent or resent from the copy.
 */
function placeOf(m) {
  if (m.role !== "user") return {};
  const steer = STEERED.has(m.steer), at = typeof m.sentAt === "string" && m.sentAt.length <= 64 && Number.isFinite(Date.parse(m.sentAt));
  return { ...(at ? { sentAt: m.sentAt } : {}), ...(steer ? { steer: m.steer } : {}), ...(TICKED.has(m.delivery) && (steer || m.delivery === "queued" || m.delivery === "handed" || m.delivery === "consumed") ? { delivery: m.delivery } : {}) };
}
/** A message as it is kept, or null for one that never is: AgEnD's own (sign-in codes, approval cards, notices), and any without text to keep. */
export function keepable(m) {
  if (!m || typeof m.text !== "string" || !m.text || typeof m.boot !== "string" || !Number.isSafeInteger(m.id) || m.contactTicket || m.secretRequest) return null;
  if (m.role !== "user" && m.role !== "agent" && !(m.role === "status" && m.crossInstance === true)) return null;
  const files = Array.isArray(m.attachments) ? m.attachments.length : 0, q = m.replyTo;
  return { boot: m.boot, id: m.id, role: m.role, sender: String(m.sender ?? ""), text: m.text, ts: String(m.ts ?? ""), ...(m.crossInstance ? { crossInstance: true } : {}), ...(m.channel ? { channel: true } : {}),
    ...(Array.isArray(m.links) && m.links.length ? { links: m.links } : {}), ...(q && typeof q.text === "string" ? { replyTo: { boot: q.boot, id: q.id, sender: q.sender, role: q.role, text: q.text } } : {}), ...(files ? { files } : {}), ...placeOf(m) };
}
/** The newest messages that fit: at most COPY.messages, no older than COPY.days, COPY.chatBytes in all. Oldest first, as they are shown. */
export function toKeep(messages, now = Date.now()) {
  const out = []; let bytes = 2;
  for (let i = messages.length - 1; i >= 0 && out.length < COPY.messages; i--) {
    const at = Date.parse(messages[i]?.ts ?? ""); if (Number.isFinite(at) && now - at > COPY.days * DAY_MS) break;
    const k = keepable(messages[i]); if (!k) continue;
    bytes += utf8.encode(JSON.stringify(k)).length + 1; if (bytes > COPY.chatBytes) break;
    out.push(k);
  }
  return out.reverse();
}

// ── The lock ──
/** What opens and closes this sign-in's records, from the key's text. The page keeps this and lets the text go: the keys in it can't be read out again. */
export async function lockOf({ key, mark }, subtle = globalThis.crypto?.subtle) {
  const raw = Uint8Array.from(atob(key), (c) => c.charCodeAt(0)); if (raw.length !== 32) throw new Error("key");
  const base = await subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]); raw.fill(0);
  const from = (info) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8.encode(info) });
  const box = await subtle.deriveKey(from("agend-chat-copy-box-v1"), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const names = await subtle.deriveKey(from("agend-chat-copy-names-v1"), base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]);
  const bound = (id) => utf8.encode(`${COPY.version}|${mark}|${id}`);           // a record opens only as the record it was written as
  return {
    idOf: async (name) => [...new Uint8Array(await subtle.sign("HMAC", names, utf8.encode(name)))].map((b) => b.toString(16).padStart(2, "0")).join(""),
    seal: async (id, value) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return { iv, data: await subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(id) }, box, utf8.encode(JSON.stringify(value))) }; },
    open: async (id, sealed) => JSON.parse(text.decode(await subtle.decrypt({ name: "AES-GCM", iv: sealed.iv, additionalData: bound(id) }, box, sealed.data))),
  };
}

/**
 * This sign-in's copy, or null where there can be none (no key, not https or this computer, storage refused). Opening it takes the database over: one of
 * another sign-in is emptied first. `marked`: { on, mark } with its `lock` (lockOf), or with the `key` to make it from. `store`, `subtle`, `now`: the tests.
 */
export async function openChatCopy(marked, { store, subtle = globalThis.crypto?.subtle, now = Date.now } = {}) {
  if (!marked?.on || !subtle) return null;
  let db, lock;
  try { lock = await (marked.lock ?? lockOf(marked, subtle)); if (!lock) return null; db = store ?? await openIndexedDb(); await db.claim(marked.mark); } catch { return null; }
  const { mark } = marked; let dead = false, turn = Promise.resolve();
  /** One change at a time, so that two writes never start from the same list. A failure is no copy, never an error. */
  const next = (fn) => { const p = turn.then(() => (dead ? null : fn())).catch(() => null); turn = p; return p; };
  /** `l`: [{ id, name, opened, saved }], the chat opened last first. A list that doesn't open means nothing here is ours: all of it goes. */
  const list = async () => {
    const sealed = await db.get("meta", "list"); if (!sealed) return { l: [], rev: "" };
    try { const l = await lock.open("list", sealed); return { l: Array.isArray(l) ? l : [], rev: revOf(sealed) }; } catch { if (!(await db.wipe(mark))) dead = true; return { l: [], rev: "" }; }
  };
  /** Changes the list, and records with it: `fn` says how from the list as it is now, again when another tab was faster (null: nothing to change). */
  const edit = async (fn) => {
    for (let i = 0; i < 20 && !dead; i++) {
      const { l, rev } = await list(), steps = await fn(l); if (!steps) return true;
      const ok = await db.owned(mark, steps, rev); if (ok !== "changed") { if (!ok) dead = true; return ok; }
    }
    return null;
  };
  const tooOld = (x) => !(now() - x.saved <= COPY.days * DAY_MS);
  const without = async (l, gone) => [...gone.map((x) => ["chats", x.id]), ["meta", "list", await lock.seal("list", l.filter((x) => !gone.includes(x)))]];
  /** Chats past their days go whether or not they are ever opened again: when the copy is opened, with every write, and when the page is looked at again. */
  const prune = () => next(() => edit((l) => { const gone = l.filter(tooOld); return gone.length ? without(l, gone) : null; }));
  void prune();
  return {
    prune,
    /** { saved, below, messages } as kept, or null. One that is too old or doesn't open is deleted. */
    read: (name) => next(async () => {
      const e = (await list()).l.find((x) => x.name === name); if (!e) return null;
      // As it was seen here: another tab may have written it anew meanwhile.
      const drop = async () => { await edit((l) => { const same = l.find((x) => x.name === name && x.saved === e.saved); return same ? without(l, [same]) : null; }); return null; };
      if (tooOld(e)) return drop();
      const sealed = await db.get("chats", e.id); if (!sealed) return drop();
      try { const messages = await lock.open(e.id, sealed); return Array.isArray(messages) && messages.length ? { saved: e.saved, below: e.below ?? null, ...(e.head ? { head: e.head } : {}), messages } : null; } catch { return drop(); }
    }),
    /**
     * Keeps the newest of `messages` for `name`, which was opened now; the chat opened longest ago makes room. `below`: { px, width }, the room taken under its
     * messages and the page's width then, so that they are in the same place when only the copy is there.
     * `head` (M-5491): what the chat's header and box are drawn with (chat-copy-keep.js headOf): encrypted with the list, like the names.
     */
    write: (name, messages, below = null, head = null) => next(async () => {
      const kept = toKeep(messages, now()), at = now(), id = await lock.idOf(name), record = kept.length ? await lock.seal(id, kept) : undefined;
      return edit(async (all) => {
        const old = all.filter((x) => x.name !== name && tooOld(x)), l = all.filter((x) => x.name !== name && !old.includes(x)); if (record) l.unshift({ id, name, opened: at, saved: at, ...(head ? { head } : {}), ...(below ? { below } : {}) });
        const over = l.splice(COPY.chats);
        return [["chats", id, record], ...[...old, ...over].map((x) => ["chats", x.id]), ["meta", "list", await lock.seal("list", l)]];
      });
    }),
    /** Forgets every chat whose agent is not in `names` any more. */
    only: (names) => next(() => edit((l) => { const gone = l.filter((x) => !names.has(x.name) || tooOld(x)); return gone.length ? without(l, gone) : null; })),
    /** The end: nothing is read or written here any more. The database itself goes with dropChatCopy(). */
    close: () => { dead = true; try { db.close?.(); } catch { /* closed already */ } },
    get closed() { return dead; },
  };
}
