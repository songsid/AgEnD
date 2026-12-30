// M-5444: the page's side of the chat copy (/assets/chat-copy.js): opens it with this sign-in's key, keeps the chats this person opens, and ends it.
// The store shows what `read` gives until the server's own answer is there (chat-store.js showKept); nothing here is ever shown after that.
import { dropChatCopy, lockOf, openChatCopy, takeChatCopyMark } from "/assets/chat-copy.js";
import { appStore } from "/assets/app-store.js";
import { register } from "/assets/app-i18n.js";
import { forgetLook, keepsLook } from "/assets/first-look.js";
import { childrenOf, shownAs, subTopicOf } from "./sub-topics.js";

register("chatCopy", {
  en: {
    updating: "Saved copy from {0} · updating…", failed: "Saved copy from {0} · couldn't update", again: "Try again", files: "{0} files not kept in this browser", fileOne: "1 file not kept in this browser",
    keep: "Keep recent chats in this browser",
    keepHelp: "Recent chats show at once, also when AgEnD is busy. This browser keeps the text of the last 50 messages of 10 chats, encrypted. After you sign out, it can't be read. The switch counts for your account in this browser, at this address.",
    yesterday: "yesterday {0}", drop: "Delete saved chats", dropped: "Deleted from this browser.", notSaved: "This couldn't be saved. Try again.",
  },
  "zh-TW": {
    updating: "{0} 存下的內容 · 更新中…", failed: "{0} 存下的內容 · 無法更新", again: "再試一次", files: "{0} 個檔案未保留在這個瀏覽器", fileOne: "1 個檔案未保留在這個瀏覽器",
    keep: "在這個瀏覽器保留最近的聊天",
    keepHelp: "最近的聊天會立刻顯示，AgEnD 忙碌時也一樣。這個瀏覽器會保留 10 個聊天、每個最近 50 則訊息的文字，並且加密。登出後就無法讀取。這個開關只套用在你的帳號、這個瀏覽器和這個網址。",
    yesterday: "昨天 {0}", drop: "刪除保留的聊天", dropped: "已從這個瀏覽器刪除。", notSaved: "無法儲存，請再試一次。",
  },
});

/** A chat is written this long after its last change, and at once when the page goes to the background (a phone may end it there). */
export const WRITE_AFTER_MS = 3_000;
/** This sign-in's mark with the lock made from its key, not the key itself: nothing on the page holds that after this. No lock (no https): no copy. */
const locked = (m) => (m?.on ? { on: true, mark: m.mark, lock: lockOf(m).catch(() => null) } : m);
let marked = null, copy = Promise.resolve(null), ended = false;
const offered = () => marked?.on === true && !ended;
const opened = () => { copy = offered() ? openChatCopy(marked).catch(() => null) : Promise.resolve(null); return copy; };
/** Chats waiting to be written; `emptied` counts the deletions. What was to be written before one is not written after it: deleted is deleted. */
const waiting = new Map(); let emptied = 0;
async function drop() {
  forgetLook(); emptied++; for (const timer of waiting.values()) clearTimeout(timer); waiting.clear();
  const c = await copy; c?.close(); copy = Promise.resolve(null); await dropChatCopy();
}

/** Takes the key off the page, once. A page without one deletes whatever copy it finds. Returns what the chat's store reads from. */
export function startChatCopy(body) {
  marked = locked(takeChatCopyMark(body)); ended = false; keepsLook(offered());      // M-5491: how the last chat looked is kept, and goes, with the copy
  if (offered()) void opened(); else void dropChatCopy();
  globalThis.AgendAuth?.onSessionEnd?.(() => { ended = true; marked = null; void drop(); keepsLook(false); });
  return { read: async (name) => (await copy)?.read(name) ?? null };
}

/**
 * M-5491: what a chat's header and box are drawn with, from the agent's status row: names, CLI, model. Not what it is doing: that is only known now.
 * With it the kept chat opens in its final form. It is kept inside the encrypted copy, like the messages.
 * Two things the header takes from other agents' rows: a sub-topic's parent by its name (`kept_parent`), and how many sub-topics are open (`kept_subs`).
 */
const HEAD = ["name", "display_name", "backend", "runtime", "cli_adapter", "model", "model_source", "effort", "effort_observed", "effort_supported", "context_pct", "capabilities", "general_topic",
  "parent", "sub_topic", "machine_id", "machine_name", "native_cli_version", "native_cli_verification", "pane_view"];
export function headOf(inst, instances = []) {
  const head = Object.fromEntries(HEAD.filter((k) => inst[k] !== undefined && inst[k] !== null).map((k) => [k, inst[k]]));
  const parent = subTopicOf(inst) ? instances.find((x) => x.name === inst.parent) : null, subs = childrenOf(instances, inst.name, ["open", "closing"]).length;
  return { ...head, ...(parent ? { kept_parent: shownAs(parent.name, parent) } : {}), ...(subs ? { kept_subs: subs } : {}) };
}

/** Only an agent's own chat: a ClassicBot room holds other people's messages from Discord or Telegram, and so does a sub-topic opened from one. */
const ownRow = (i) => !i.classic && !subTopicOf(i)?.from_room;
const ownChat = (name) => { const i = (appStore.get().instances || []).find((x) => x.name === name); return !!i && ownRow(i); };
/** Keeps what the store holds of the chats this person opened, for the life of the page. `below(name)`: the room under a shown chat's messages now, in px. */
export function keepChats(store, below = () => null) {
  const write = async (name) => {
    clearTimeout(waiting.get(name)); waiting.delete(name);
    const rows = offered() && ownChat(name) ? store.settledMessages(name) : null; if (!rows) return;
    const px = below(name), before = emptied, c = await copy; if (before !== emptied) return;
    const inst = (appStore.get().instances || []).find((x) => x.name === name);
    await c?.write(name, rows, px > 0 ? { px, width: globalThis.innerWidth } : null, inst ? headOf(inst, appStore.get().instances || []) : null);
  };
  store.subscribe((name, kind) => {
    if (kind !== "msgs" || !offered() || !store.settledMessages(name)) return;
    clearTimeout(waiting.get(name)); waiting.set(name, setTimeout(() => void write(name), WRITE_AFTER_MS));
  });
  const flush = () => { for (const name of [...waiting.keys()]) void write(name); };
  globalThis.document?.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); else void copy.then((c) => c?.prune()); });
  globalThis.addEventListener?.("pagehide", flush);
  // An agent that is gone takes its copy with it; a ClassicBot room and its sub-topics keep none (M-5847).
  let roster = null;
  appStore.subscribe(({ ready, instances }) => { if (!ready || roster === instances) return; roster = instances; void copy.then((c) => c?.only(new Set(instances.filter(ownRow).map((i) => i.name)))); });
}

// ── Settings → Preferences ──
const ask = async (o) => { const r = await fetch("/ui/chat-copy", { cache: "no-store", ...o }); const b = await r.json().catch(() => null); return r.ok && b && typeof b.on === "boolean" ? b : null; };
/** { offered, on } as the server has it, or null when it can't say. */
export const chatCopyChoice = () => ask({}).catch(() => null);
/** Turns it on or off. Off deletes the copy first: it is gone from here even if the server can't be reached. */
export async function chooseChatCopy(on) {
  if (!on) await drop();
  const b = await ask({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }) }).catch(() => null);
  if (b && !b.on) marked = { off: true };
  else if (b?.on && b.key && /^[0-9a-f]{16}$/.test(b.mark || "")) { marked = locked({ on: true, key: b.key, mark: b.mark }); ended = false; }
  keepsLook(offered()); if (offered()) await opened();
  return b ? { offered: b.offered, on: b.on } : null;
}
/** Deletes the copy and starts an empty one; what is on screen stays. */
export async function deleteChatCopyNow() { await drop(); if (offered()) await opened(); }
