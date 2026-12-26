import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { toast } from "/assets/ui-toast.js";
import { AudienceAdminCard } from "./hub-ai-apps.js";
import { tp } from "/assets/page-share-strings.js";
import { navigate } from "/assets/app-nav.js";
import { SHARED_LINKS_PATH, askStop, linkTime } from "./hub-shared-links.js";

register("hubPreviewShare", {
  en: {
    adminTitle: "Preview page sharing",
    adminSwitch: "Let people share preview pages",
    narrowWarning: "Turning this off ends all current links. Limiting who can share ends the links of people who can no longer share.",
    longest: "Longest time a link can last",
    longestHint: "Choosing a shorter time also shortens current links that would last longer.",
    counts: "Each person can have up to {0} live links. This Hub can have up to {1}, and {2} MB of pages in all.",
    ownCopy: "A link keeps its own copy of the page until it ends, even after the reply has passed the Hub's retention time.",
    d3: "3 days", d7: "7 days", d30: "30 days",
    ends: "Expires {0}.", mine: "See your shared links",
    reach: "Anyone who can reach the Hub's preview address can open this page without signing in.",
    snapshot: "The link shows the page as it is now. It ends when you stop sharing, when it expires, or when the reply is deleted.",
    once: "The link is shown only once. Copy it before closing this window.",
    invalid: "The Hub couldn't recognize this page. Reload the chat and open the preview again.",
    gone: "This page is no longer available to share. Open the original reply and try again.",
    denied: "You don't have permission to share this page. Ask a Hub administrator for access.",
    signin: "Sign in to the Hub again to share this page.",
    duration: "The Hub couldn't use this duration. Choose a shorter time and try again.",
    too_many: "You already have {0} live links. Stop one you no longer need, then share this page.",
    full: "This Hub has reached its limit for shared pages. Try again later, or ask a Hub administrator to stop links that are no longer needed.",
    empty: "This page is empty. Choose a page with content.",
    busy: "Sharing is temporarily unavailable. Try again later.",
    offline: "Couldn't reach the Hub. Check your connection and try again.",
    failed: "The page couldn't be shared.",
    stopFailed: "The link couldn't be stopped. Try again.",
  },
  "zh-TW": {
    adminTitle: "預覽頁面分享",
    adminSwitch: "允許成員分享預覽頁面",
    narrowWarning: "關閉這個功能會結束所有目前的分享連結。縮小可以分享的人時，失去分享權限的人，他們的連結會結束。",
    longest: "連結最長可以維持多久",
    longestHint: "選擇較短的時間時，目前會超過這個時間的連結也會一起縮短。",
    counts: "每個人最多可以有 {0} 個有效連結。這個 Hub 最多 {1} 個，頁面總共最多 {2} MB。",
    ownCopy: "連結會保留自己的一份頁面，直到連結結束為止。就算回覆已經超過 Hub 的保存期限也一樣。",
    d3: "3 天", d7: "7 天", d30: "30 天",
    ends: "{0} 到期。", mine: "查看你的分享連結",
    reach: "只要能連到 Hub 的預覽位址，不用登入就能開啟這個頁面。",
    snapshot: "連結顯示的是頁面現在的樣子。停止分享、到期或回覆被刪除時，連結就會失效。",
    once: "連結只會顯示這一次，請在關閉視窗前複製。",
    invalid: "Hub 無法辨識這個頁面。請重新載入對話，再開啟預覽。",
    gone: "這個頁面已無法分享。請開啟原本的回覆再試一次。",
    denied: "你沒有分享這個頁面的權限。請向 Hub 管理員申請權限。",
    signin: "請重新登入 Hub 再分享這個頁面。",
    duration: "Hub 無法使用這個分享時間。請選擇較短的時間再試一次。",
    too_many: "你已經有 {0} 個有效的分享連結。請先停止一個不再需要的連結，再分享這個頁面。",
    full: "這個 Hub 的分享頁面已達上限。請稍後再試，或請 Hub 管理員停止不再需要的連結。",
    empty: "這個頁面是空的。請選擇有內容的頁面。",
    busy: "目前暫時無法分享。請稍後再試。",
    offline: "無法連上 Hub。請檢查網路連線再試一次。",
    failed: "無法分享這個頁面。",
    stopFailed: "無法停止這個分享連結，請再試一次。",
  },
});
const words = (key, ...args) => t(`hubPreviewShare.${key}`, ...args);
/** Every choice; a Hub's limit leaves out the longer ones. An older Hub names no limit and takes a day at most. */
const DURATIONS = [["m15", 15, tp], ["h1", 60, tp], ["h8", 480, tp], ["h24", 1440, tp], ["d3", 4320, words], ["d7", 10080, words], ["d30", 43200, words]];
const upTo = (max) => DURATIONS.filter(([, minutes]) => minutes <= (max || 1440));
const policy = {
  scope: "previewShareScope", settings: "previewShareSettings", save: "savePreviewShareSettings",
  search: "searchPreviewShareSubjects", resolve: "resolvePreviewSharePeople",
  extra: (draft, setDraft, disabled) => html`<label class="field"><span>${words("longest")}</span>
    <select class="input" value=${draft.maxMinutes} disabled=${disabled} onChange=${(e) => { const maxMinutes = Number(e.target.value); setDraft((old) => ({ ...old, maxMinutes })); }}>
      ${DURATIONS.map(([key, minutes, say]) => html`<option value=${minutes}>${say(key)}</option>`)}</select></label>
    <p class="note">${words("longestHint")}</p><p class="note">${words("counts", ...COUNTS)}</p><p class="note">${words("ownCopy")}</p>`,
};
const COUNTS = [20, 200, 512];   // HUB_PREVIEW_SHARE_LIMITS

function useShares(client, scope) {
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState(null);
  useEffect(() => {
    if (!scope) return;
    let live = true, timer;
    const refresh = async () => {
      let result;
      try { result = await client.previewShares(scope); } catch { result = { ok: false }; }
      if (!live) return;
      setRead({ scope, result });
      const soonest = Math.min(...(result.shares ?? []).map(share => share.expiresAt));
      const wait = Math.min(30_000, Math.max(1000, soonest - Date.now() + 100));
      timer = setTimeout(refresh, wait);
    };
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [client, scope, revision]);
  return [read?.scope === scope ? read.result : null, () => setRevision(n => n + 1)];
}

export function PreviewSharingAdmin({ client }) {
  return html`<${AudienceAdminCard} client=${client} policy=${policy} words=${words}/>`;
}

function shareRefusal(code) {
  switch (code) {
    case "too_large": return tp("e_too_large");
    case "too_many": return words(code, COUNTS[0]);
    case "full": case "invalid": case "duration": case "empty": return words(code);
    case "not-found": case "expired": return words("gone");
    case "denied": case "revoked": return words("denied");
    case "unauthenticated": case "signed-out": case "csrf": return words("signin");
    case "backpressure": case "unavailable": case "stale": return words("busy");
    case "unreachable": return words("offline");
    default: return words("failed");
  }
}

function HubShareDialog({ preview, onClose, reload, max }) {
  const choices = upTo(max);
  const [minutes, setMinutes] = useState(Math.min(60, choices.at(-1)[1]));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [atLimit, setAtLimit] = useState(false);   // 20 live links: the way to stop one is their list
  const { client, scope, input } = preview;
  const change = async () => {
    if (busy || (result && !(await askStop(result.share)))) return;
    setBusy(true); setError("");
    if (result) {
      let stopped;
      try { stopped = await client.stopPreviewShare(scope, result.share.id); } catch { stopped = { ok: false }; }
      if (stopped.ok) { toast(tp("stopped")); onClose(); }
      else setError(words("stopFailed"));
    } else {
      let made;
      try { made = await client.createPreviewShare(scope, { ...input, minutes }); } catch { made = { ok: false }; }
      if (made.ok) setResult(made);
      else { setError(shareRefusal(made.code)); setAtLimit(made.code === "too_many"); }
    }
    setBusy(false); reload();
  };
  const copy = async () => { try { await navigator.clipboard.writeText(result.url); toast(tp("copied")); } catch { /* Select the link in the field. */ } };
  const toLinks = html`<p><a class="link" href=${SHARED_LINKS_PATH} onClick=${event => { if (event.metaKey || event.ctrlKey) return; event.preventDefault(); onClose(); navigate(SHARED_LINKS_PATH); }}>${words("mine")}</a></p>`;
  const actions = html`<button type="button" class="btn" disabled=${busy} onClick=${onClose}>${tp(result ? "close" : "cancel")}</button>
    <button type="button" class=${result ? "btn danger" : "btn btn-primary"} disabled=${busy} onClick=${change}>
      ${tp(result ? (busy ? "stopping" : "stop") : (busy ? "creating" : "create"))}
    </button>`;
  return html`<${Dialog} title=${tp("title")} onClose=${onClose} busy=${busy} actions=${actions}>
    <div class="os ps"><p>${words("reach")}</p><p>${words("snapshot")}</p>
      ${result ? html`<div class="os-made"><input class="input mono os-url" readonly value=${result.url} aria-label=${tp("copy")} onFocus=${event => event.target.select()}/>
        <button type="button" class="btn" onClick=${copy}>${tp("copy")}</button>
        <p class="note">${words("ends", linkTime(result.share.expiresAt))}</p><p class="note">${words("once")}</p>${toLinks}</div>`
        : html`<label class="field"><span>${tp("how")}</span><select class="input" value=${minutes} disabled=${busy} onChange=${event => setMinutes(Number(event.target.value))}>
          ${choices.map(([key, duration, say]) => html`<option value=${duration}>${say(key)}</option>`)}
        </select></label>`}
      ${error ? html`<p role="alert">${error}</p>` : null}${error && atLimit ? toLinks : null}
    </div>
  </${Dialog}>`;
}

export function HubShareButton({ preview, Icon }) {
  if (!preview) return null;
  return html`<${SharePageAction} key=${preview.key} preview=${preview} Icon=${Icon}/>`;
}
function SharePageAction({ preview, Icon }) {
  const [read, reload] = useShares(preview.client, preview.scope);
  const [open, setOpen] = useState(false);
  if (!read?.canShare && !open) return null;
  return html`<button type="button" class="btn btn-sm" aria-label=${tp("share")} title=${tp("shareTitle")} onClick=${() => setOpen(true)}>
    <${Icon} name="link" size=${14}/><span class="lbl">${tp("share")}</span>
  </button>
  ${open ? html`<${HubShareDialog} preview=${preview} max=${read?.maxMinutes} reload=${reload} onClose=${() => setOpen(false)}/>` : null}`;
}
