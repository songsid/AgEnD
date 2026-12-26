// #5914: a person's live share links as a page of their own in the Hub's menu, and every live link under Administration.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { navigate } from "/assets/app-nav.js";
import { Icon } from "/assets/ui-icons.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { clockFormat } from "/assets/clock-text.js";

register("hubSharedLinks", {
  en: {
    title: "Shared links",
    lead: "Pages you shared with a link. Anyone who can reach the Hub's preview address can open them without signing in. A link is shown only once, when you make it. If you need it again, share the page again to get a new one.",
    adminLead: "Every live link to a shared page on this Hub. Anyone who can reach {0} can open them without signing in.",
    none: "You have no live links.", noneHint: "To share a page, open the preview of an agent's reply and press Share page.", noneAdmin: "There are no live links.",
    untitled: "Untitled page", room: "Room: {0}", chat: "Chat with {0}", by: "Shared by {0}", times: "Created {0} · Expires {1}",
    stopAsk: "Stop sharing “{0}”?", stopNote: "The link stops working at once for everyone who has it, and you can't turn it back on.",
    stop: "Stop sharing", stopOf: "Stop sharing {0}", stopped: "“{0}” is no longer shared.", stopFailed: "The link couldn't be stopped. Try again.", failed: "Couldn't load the shared links.",
  },
  "zh-TW": {
    title: "分享連結",
    lead: "你用連結分享的頁面。只要能連到 Hub 的預覽位址，不用登入就能開啟。連結只會在建立時顯示一次。如果還需要連結，請再分享一次頁面，取得新的連結。",
    adminLead: "這個 Hub 上所有還有效的頁面分享連結。只要能連到 {0}，不用登入就能開啟。",
    none: "你目前沒有有效的分享連結。", noneHint: "想分享頁面時，開啟 Agent 回覆的預覽，再按「分享頁面」。", noneAdmin: "目前沒有有效的分享連結。",
    untitled: "未命名的頁面", room: "房間：{0}", chat: "和 {0} 的聊天", by: "由 {0} 分享", times: "建立於 {0} · {1} 到期",
    stopAsk: "要停止分享「{0}」嗎？", stopNote: "連結會立刻失效，所有拿到連結的人都無法再開啟，而且無法復原。",
    stop: "停止分享", stopOf: "停止分享「{0}」", stopped: "「{0}」已停止分享。", stopFailed: "無法停止這個分享連結，請再試一次。", failed: "無法載入分享連結。",
  },
});
const sl = (key, ...args) => t(`hubSharedLinks.${key}`, ...args);
export const SHARED_LINKS_PATH = "/ui/hub?view=links";
export const linkTime = (ms) => clockFormat({ year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));

/** The menu row: for a person who may share, or who still has a live link. */
export function SharedLinksEntry({ client, active, onPick }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.resolve(client.previewShares(client.previewShareScope())).then((r) => { if (live && r?.ok) setShown(r.canShare === true || r.shares.length > 0); }, () => {});
    return () => { live = false; };
  }, [client, active]);
  if (!shown && !active) return null;
  return html`<a class=${`side-row${active ? " active" : ""}`} href=${SHARED_LINKS_PATH} aria-current=${active ? "page" : undefined}
    onClick=${(e) => { onPick?.(); if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate(SHARED_LINKS_PATH); }}><${Icon} name="link" /><span class="grow">${sl("title")}</span></a>`;
}

const where = (share, admin) => [admin ? sl("by", share.sharer) : null, share.place ? sl(share.kind === "direct" ? "chat" : "room", share.place) : null].filter(Boolean).join(" · ");
/** A stopped link can't come back, and two pages may have the same title: the question names the page and where it came from. */
export const askStop = (share, admin = false) => confirmDialog({ title: sl("stopAsk", share.title || sl("untitled")), message: [where(share, admin), sl("stopNote")].filter(Boolean).join("\n\n"),
  confirmLabel: sl("stop"), danger: true });

/** "Created … · Expires …", each half in one piece; a phone shows them on two lines, without the dot. */
const times = (share) => { const [made, ends] = sl("times", linkTime(share.createdAt), linkTime(share.expiresAt)).split(" · "); return html`<span>${made}</span><i> · </i><span>${ends}</span>`; };

export function SharedLinks({ client, admin = false }) {
  const scope = client.previewShareScope?.();
  const [read, setRead] = useState(null), [busy, setBusy] = useState(""), [said, setSaid] = useState(""), again = useRef(() => {}), newest = useRef(0);
  useEffect(() => {
    let live = true, timer = null;
    const load = async () => {
      clearTimeout(timer);
      const mine = ++newest.current;
      const r = await Promise.resolve(client.previewShares(scope, admin)).catch(() => ({ ok: false }));
      if (!live || mine !== newest.current) return;   // a later read, or a link stopped since, makes this one old
      setRead((old) => (r.ok || !old?.ok ? r : old));   // a failed refresh keeps the list
      const soonest = Math.min(Infinity, ...(r.shares ?? []).map((s) => s.expiresAt));
      timer = setTimeout(load, Math.min(30_000, Math.max(1000, soonest - Date.now() + 100)));
    };
    again.current = load; void load();
    return () => { live = false; clearTimeout(timer); };
  }, [client, scope, admin]);
  const stop = async (share) => {
    if (busy || !(await askStop(share, admin))) return;
    setBusy(share.id);
    const r = await Promise.resolve(client.stopPreviewShare(scope, share.id, admin)).catch(() => ({ ok: false }));
    if (r.ok) { newest.current++; setRead((old) => (old?.ok ? { ...old, shares: old.shares.filter((s) => s.id !== share.id) } : old)); }   // gone, whatever the refresh says
    setSaid(r.ok ? sl("stopped", share.title || sl("untitled")) : sl("stopFailed"));
    await again.current(); setBusy("");
  };
  if (!read) return html`<${Skeleton} variant="rows" lines=${3} />`;
  if (!read.ok) return html`<${ErrorState} message=${sl("failed")} onRetry=${() => again.current()} />`;
  return html`<section class="card" data-shared-links=${admin ? "all" : "mine"}><p class="note">${admin ? sl("adminLead", read.origin) : sl("lead")}</p>
    ${read.shares.length ? html`<ul class="os-rows">${read.shares.map((share) => { const title = share.title || sl("untitled"); return html`<li class="os-row shared-link" key=${share.id}>
      <div class="os-what"><strong>${title}</strong>
        <div class="note">${where(share, admin)}</div>
        <div class="note shared-link-times">${times(share)}</div></div>
      <button type="button" class="btn danger" disabled=${!!busy} aria-label=${sl("stopOf", title)} onClick=${() => stop(share)}>${sl("stop")}</button>
    </li>`; })}</ul>` : html`<${Empty} icon="link" title=${sl(admin ? "noneAdmin" : "none")} hint=${admin ? undefined : sl("noneHint")} />`}
    <p role="status">${said}</p></section>`;
}
