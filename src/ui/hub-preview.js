// #3226 E: an answer's HTML page in the Hub's side panel — the fleet's own panel (/assets/preview-panel.js: versions,
// pages, Point at it, errors), run at the Hub's own preview address (hub.web.preview_port; the shell's data-preview-*).
// A module of its own: a tab that loaded panel-hub.js or the Hub's words before E keeps them, so E's words come only from
// here. Hub sharing uses the Hub’s own session and source references.
// M-4849 W2-9: defer hub-preview-sharing.js (and its hub-ai-apps / hub-people-paste tree) until a preview panel mounts.
import { html, useEffect, useState } from "/assets/app-html.js";
let shareButtonComp = null, shareButtonLoad = null;
function LazyHubShareButton(props) {
  const [Comp, setComp] = useState(() => shareButtonComp);
  useEffect(() => {
    if (Comp) return undefined;
    let live = true;
    (shareButtonLoad ??= import("./hub-preview-sharing.js").then(m => { shareButtonComp = m.HubShareButton; return m.HubShareButton; }, err => { shareButtonLoad = null; throw err; }))
      .then(C => { if (live && typeof C === "function") setComp(() => C); }, () => {});
    return () => { live = false; };
  }, [Comp]);
  return Comp ? html`<${Comp} ...${props} />` : null;
}
import { register, t } from "/assets/app-i18n.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import "/assets/preview.js";
import { claimPanel, openMarkdown, openPanel, panelClaims, panelStore, panelVersion, shownKey } from "/assets/preview-panel.js";
import { panelFeedback, setPanelFeedback, setShareButton } from "/assets/preview-panel-actions.js";

register("hubPreview", {
  en: {
    confirm: "Allow HTML previews in this browser?\n\nThis applies to this Hub in this browser only. A preview runs HTML from an agent or from a file someone uploaded, in an isolated frame at the Hub's own preview address. It cannot use your Hub sign-in, but it may be able to send data out, and it can slow or freeze this tab. You still click Preview each time.",
    notOfferedHere: "Previews are not offered at this address. You can still download the page.",
    notOffered: "Previews are not offered on this Hub. You can still download the page.",
    whyOrigin: "Previews are off: this page is at {0}, but the Hub believes it is at {1}.",
    whyOptin: "Previews are off in this browser. Allow them from the card's menu.",
    wrongBoot: "Preview unavailable: something other than this Hub answered on its preview port. Reload the page and try again. If it keeps happening, ask the Hub's administrator to check the preview port.",
    banner: "Previews run HTML from an agent or from a file someone uploaded, in an isolated frame. It cannot use your Hub sign-in, but it may be able to send data out. Only preview content you trust. A preview can slow or freeze this tab.",
  },
  "zh-TW": {
    confirm: "要在這個瀏覽器允許 HTML 預覽嗎？\n\n只對這個瀏覽器裡的這個 Hub 有效。預覽會在 Hub 自己的預覽位址、一個隔離的框架裡執行 HTML，來源可能是 Agent，也可能是有人上傳的檔案。它用不到你的 Hub 登入，但可能把資料傳出去，也可能讓這個分頁變慢或卡住。每次仍要你按「預覽」才會執行。",
    notOfferedHere: "這個位址不提供預覽。你仍然可以下載這一頁。",
    notOffered: "這個 Hub 不提供預覽。你仍然可以下載這一頁。",
    whyOrigin: "預覽已關閉：這個頁面在 {0}，但 Hub 認為自己在 {1}。",
    whyOptin: "這個瀏覽器沒有允許預覽。可以從卡片的選單允許。",
    wrongBoot: "無法預覽：Hub 的預覽連接埠上回應的不是這個 Hub。請重新整理頁面再試；如果一直發生，請 Hub 管理員檢查預覽連接埠。",
    banner: "預覽會在隔離的框架裡執行 HTML，來源可能是 Agent，也可能是有人上傳的檔案。它無法使用你的 Hub 登入，但可能把資料傳出去。只預覽你信任的內容。預覽可能讓這個分頁變慢或卡住。",
  },
});
const hp = (key, ...v) => t(`hubPreview.${key}`, ...v);

const P = () => globalThis.AgendPreview;
/** preview.js's words that name the fleet (its settings, "every device where you are signed in") say the Hub's here. */
// M-4257: the banner too — on the Hub a preview may be a file a person uploaded, not only an agent's.
const OWN = { pvServer_notOfferedHere: "notOfferedHere", pvServer_notOffered: "notOffered", pvWhyOrigin: "whyOrigin", pvWhyOptin: "whyOptin", pvWrongBoot: "wrongBoot", pvBanner: "banner" };

/** The Hub page's server address for its shell: any of the shell's paths carries the same preview data. */
export const HUB_SHELL_PATH = "/ui/hub";
/**
 * M-4059: the preview data the Hub's shell carries now, as the page's <body data-*> would read (null when it cannot be
 * read). The Hub makes a new preview boot id each time it starts, and a page opened before a restart still holds the old
 * one; preview.js asks this when a frame answers with another id. Same origin, no-store, the shell's own HTML: the same
 * source and trust as the page's first load. Only a Hub shell counts (its body's data-hub="hub"): the Fleet's shell
 * carries the same three preview attributes. DOMParser runs no script. `signal` (preview.js's) cancels the read when the
 * preview stops, times out or is replaced.
 */
export async function currentHubShellData(fetchImpl = globalThis.fetch, Parser = globalThis.DOMParser, signal = undefined) {
  if (typeof fetchImpl !== "function" || typeof Parser !== "function") return null;
  const r = await fetchImpl(HUB_SHELL_PATH, { credentials: "same-origin", cache: "no-store", redirect: "error", ...(signal ? { signal } : {}) });
  if (!r || !r.ok) return null;
  const doc = new Parser().parseFromString(await r.text(), "text/html");
  const d = doc && doc.body ? doc.body.dataset : null;
  return d && d.hub === "hub" ? { dashboardOrigin: d.dashboardOrigin ?? "", previewOrigin: d.previewOrigin ?? "", previewBoot: d.previewBoot ?? "" } : null;
}

let bootedFor = null;   // the document the page's previews were set up for (one per page; a test's pages are several)
/**
 * Once per page: what this Hub's shell said about previews (data-preview-origin/-boot, or why not). An older shell
 * without them gives none — every card then says previews are not offered. The banner's "I understand" lasts for this
 * tab (the Hub has no fleet session handle).
 */
export function bootHubPreview(doc = typeof document !== "undefined" ? document : null) {
  const p = P();
  if (!p || !doc || !doc.body || bootedFor === doc) return;
  bootedFor = doc;
  setShareButton(LazyHubShareButton);
  p.init(doc.body.dataset, { text: (key, ...v) => {
    if (Object.hasOwn(OWN, key)) return hp(OWN[key], ...v);
    const k = `chat.${key}`, s = t(k, ...v);
    return s === k ? null : s;
  }, recheck: (o) => currentHubShellData(globalThis.fetch, globalThis.DOMParser, o && o.signal) });
  if (typeof p.setBannerScope === "function") p.setBannerScope(null);
}

/** This browser's opt-in for this Hub (its own origin's storage): asks once, in the Hub's words. As the fleet's
 *  setPreviewOptIn: commit(apply) runs the change (the panel's Allow wraps it). Resolves to the choice in force. */
export async function setHubPreviewOptIn(on, commit = (apply) => apply()) {
  const p = P();
  if (!p) return false;
  if (on && !p.optedIn() && !(await confirmDialog({ message: hp("confirm"), confirmLabel: t("chat.pvAllowButton") }))) on = false;
  commit(() => p.setOptIn(on));
  return p.optedIn();
}

/** The HTML as a file (application/octet-stream, never opened), as the fleet's chat saves it. */
export function downloadHtml(code, name) {
  const url = URL.createObjectURL(new Blob([code], { type: "application/octet-stream" }));
  const a = document.createElement("a"); a.href = url; a.download = typeof name === "string" && name.trim() ? name.trim() : "reply.html"; a.className = "offscreen";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The panel's key for one room: what its cards open the panel under (the fleet uses the instance's name). */
export const roomPanelKey = (roomId) => `hub-room:${roomId}`;

/** The thread's opts.panel for one room: the panel calls, each open put under the room's key. */
export function roomPanelOpts(key) {
  return {
    shown: shownKey, version: panelVersion, claim: claimPanel, claims: panelClaims,
    open: (spec, o) => openPanel({ ...spec, instance: key }, o),
    openMarkdown: (spec) => openMarkdown({ ...spec, instance: key }),
  };
}

/** Whether the panel shows a page of this room now. */
export const panelOpenFor = (key) => { const s = panelStore.get(); return !!(s && s.open && s.open.instance === key); };

// The shared panel has one feedback slot per document. Resolve every action by the
// page's room, including when the original message has left the loaded history.
const feedbackByRoom = new Map();
export function bindRoomFeedback(deps) {
  const room = (key) => feedbackByRoom.get(key)?.deps;
  const mine = {
    findMsg: (key, msg) => room(key)?.findMsg(msg) ?? null,
    sharePage: (open, msg) => room(open.instance)?.sharePage?.(open, msg),
    startReply: () => {}, clearReply: () => {},
    addToDraft: (key, line) => room(key)?.addLine(line),
    focus: (key) => room(key)?.focus(),
  };
  feedbackByRoom.set(deps.panelKey, { deps, mine });
  setPanelFeedback(mine);
  return () => {
    if (feedbackByRoom.get(deps.panelKey)?.mine !== mine) return;
    feedbackByRoom.delete(deps.panelKey);
    if (panelFeedback() === mine) setPanelFeedback(feedbackByRoom.values().next().value?.mine ?? null);
  };
}

// hubFileAttachment removes the UUID separators for the shared chat renderer.
// Restore them only at the Hub request boundary, leaving panel keys unchanged.
const shareFileId = id => id.replace(/^([a-f0-9]{8})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{12})$/, "$1-$2-$3-$4-$5");

export function roomPreviewSharing(client, room, kind, offered) {
  if (!offered) return undefined;
  const scope = client.previewShareScope?.();
  return (open, message) => {
    if (!scope || !message?.shareablePreview) return null;
    const page = open.att?.id ? { kind: "file", id: shareFileId(open.att.id) }
      : Number.isInteger(open.n) ? { kind: "fence", index: open.n } : null;
    return page && { client, scope, key: open.key, input: { kind, room, answer: message.roomMessage, page } };
  };
}

/** A line added to a draft, once: on its own line after what is there. */
export const draftWithLine = (d, line) => (!line || d.split("\n").includes(line) ? d : d ? `${d.replace(/\n+$/, "")}\n${line}` : line);
