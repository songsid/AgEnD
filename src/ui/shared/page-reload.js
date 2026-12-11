// M-4381 PR2 (leader 12-12, run-4 proposal): the page reloads only when it can't be trusted — a new version, a gap its
// catch-up couldn't repair — never on a timer. A reload never drops what the person was writing: each composer's unsent
// text goes to this tab's sessionStorage just before the reload (or the trip to sign in again) and comes back after it;
// that copy is read once, as the page loads, and removed at once, so nothing stale can come back later. Files can't be
// kept that way: a reload the person asks for with files attached asks first; a quiet one never happens then.
import { register, t } from "./app-i18n.js";
import { confirmDialog } from "./ui-confirm.js";
import { toast } from "./ui-toast.js";

register("pageReload", {
  en: {
    updated: "Updated to the latest version.",
    caughtUp: "Reloaded to catch up on what you missed.",
    keptOnSignIn: "Your unsent messages are kept when you sign in again.",
    filesQuestion: "Reloading removes the files you attached. Reload now?",
    reload: "Reload",
    later: "Later",
  },
  "zh-TW": {
    updated: "已更新到最新版本。",
    caughtUp: "已重新載入，補上你錯過的內容。",
    keptOnSignIn: "重新登入後，未送出的訊息會保留。",
    filesQuestion: "重新載入會移除你附加的檔案。要現在重新載入嗎？",
    reload: "重新載入",
    later: "稍後",
  },
});

export const RELOAD_KEY = "agend.reload.v1";
const NOTICES = { version: "pageReload.updated", gap: "pageReload.caughtUp" };

/**
 * A composer that keeps unsent work: `id` (one per kind), `save()` → what to keep (JSON; null for nothing),
 * `restore(saved)`, and `unsent()` → { text, files } — whether it holds text, and files (attached or uploading).
 */
const sources = new Map();
let carried = null;   // what the reload carried for sources not registered yet: read once from storage, then removed
let cameFor = null;   // the reason this page was quietly reloaded for: never quietly again for the same one (no loop)

function storage() { try { return globalThis.sessionStorage || null; } catch { return null; } }

/** As the page loads: what the last reload in this tab carried, taken out of storage at once. */
export function takeCarried() {
  const st = storage();
  let raw = null;
  try { raw = st?.getItem(RELOAD_KEY) ?? null; st?.removeItem(RELOAD_KEY); } catch { /* storage blocked */ }
  let v = null;
  try { v = raw ? JSON.parse(raw) : null; } catch { v = null; }
  carried = v && typeof v === "object" ? { drafts: v.drafts && typeof v.drafts === "object" ? v.drafts : {}, notice: typeof v.notice === "string" ? v.notice : null } : null;
  cameFor = carried?.notice ?? null;
  return carried;
}

// Read as this module loads (the app's first modules), before any composer joins.
takeCarried();

/** A composer joins; what the reload carried for it is handed over once. */
export function registerDraftSource(source) {
  sources.set(source.id, source);
  const saved = carried?.drafts?.[source.id];
  if (saved !== undefined) { delete carried.drafts[source.id]; try { source.restore(saved); } catch { /* a composer that changed shape: its text is lost, never the page */ } }
  return () => { if (sources.get(source.id) === source) sources.delete(source.id); };
}

/** The notice a quiet reload left, shown once (the app's toast). */
export function showCarriedNotice(show = toast) {
  const key = carried?.notice && NOTICES[carried.notice];
  if (carried) carried.notice = null;
  if (key) show(t(key), true);
}

function unsent() {
  let text = false, files = false;
  for (const s of sources.values()) { try { const u = s.unsent() || {}; text ||= !!u.text; files ||= !!u.files; } catch { text = true; } }
  return { text, files };
}

/** Idle: nothing unsent, no dialog open, and no one typing (focus in no text field). */
export function pageIdle(doc = globalThis.document) {
  const u = unsent();
  if (u.text || u.files) return false;
  if (!doc) return true;
  if (doc.querySelector?.("dialog[open]")) return false;
  const a = doc.activeElement;
  if (a && (a.tagName === "TEXTAREA" || a.tagName === "SELECT" || (a.tagName === "INPUT" && !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(a.type || "")) || a.isContentEditable)) return false;
  return true;
}

/** Keep every composer's unsent text for the next page in this tab. */
export function keepForNextPage(notice = null) {
  const drafts = {};
  for (const s of sources.values()) { try { const v = s.save(); if (v !== null && v !== undefined) drafts[s.id] = v; } catch { /* that composer keeps nothing */ } }
  try { storage()?.setItem(RELOAD_KEY, JSON.stringify({ drafts, ...(notice ? { notice } : {}) })); } catch { /* storage full or blocked: the reload still happens */ }
}

/** The person asked to reload: unsent text is kept; with files attached they are asked first. False: not reloaded. */
export async function reloadPage({ reload = () => globalThis.location?.reload(), ask = confirmDialog } = {}) {
  if (unsent().files) {
    const yes = await ask({ message: t("pageReload.filesQuestion"), confirmLabel: t("pageReload.reload"), cancelLabel: t("pageReload.later") });
    if (!yes) return false;
  }
  keepForNextPage();
  reload();
  return true;
}

/** The page can't be trusted (`reason`: "version" or "gap"): reload now when idle, with its notice after. */
export function quietReload(reason, { reload = () => globalThis.location?.reload(), doc = globalThis.document } = {}) {
  if (reason === cameFor || !pageIdle(doc)) return false;      // this page came from that reload: its line offers Reload
  keepForNextPage(reason);
  reload();
  return true;
}

// The session-ended banner (agend-auth.js, a plain script loaded before the app): its line on what is kept, in the page's
// language, and the unsent text kept just before its Sign in again leaves the page.
globalThis.AgendAuth?.prepareSignIn?.({ kept: () => t("pageReload.keptOnSignIn"), before: () => keepForNextPage() });
