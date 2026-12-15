import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { toast } from "/assets/ui-toast.js";
import { clockFormat } from "/assets/clock-text.js";
import { AudienceAdminCard } from "./hub-ai-apps.js";
import { DURATIONS, tp } from "/assets/page-share-strings.js";

register("hubPreviewShare", {
  en: {
    adminTitle: "Preview page sharing",
    adminSwitch: "Let people share preview pages",
    narrowWarning: "Turning this off or limiting who can share ends all current links.",
    reach: "Anyone who can reach the Hub's preview address can open this page without signing in.",
    snapshot: "The link shows the page as it is now. It ends when you stop sharing, when it expires, or if the Hub restarts.",
    once: "The link is shown only once. Copy it before closing this window.",
    sharer: "Shared by {0}",
    created: "Created {0}",
    invalid: "The Hub couldn't recognize this page. Reload the chat and open the preview again.",
    gone: "This page is no longer available to share. Open the original reply and try again.",
    denied: "You don't have permission to share this page. Ask a Hub administrator for access.",
    signin: "Sign in to the Hub again to share this page.",
    duration: "The Hub couldn't use this duration. Choose a shorter time and try again.",
    empty: "This page is empty. Choose a page with content.",
    busy: "Sharing is temporarily unavailable. Try again later.",
    offline: "Couldn't reach the Hub. Check your connection and try again.",
    failed: "The page couldn't be shared.",
    stopFailed: "The link couldn't be stopped. Try again.",
    origin: "Preview address",
  },
  "zh-TW": {
    adminTitle: "預覽頁面分享",
    adminSwitch: "允許成員分享預覽頁面",
    narrowWarning: "關閉這個功能或縮小可以分享的人，會結束所有目前的分享連結。",
    reach: "只要能連到 Hub 的預覽位址，不用登入就能開啟這個頁面。",
    snapshot: "連結顯示的是頁面現在的樣子。停止分享、到期或 Hub 重新啟動時，連結就會失效。",
    once: "連結只會顯示這一次，請在關閉視窗前複製。",
    sharer: "由 {0} 分享",
    created: "建立於 {0}",
    invalid: "Hub 無法辨識這個頁面。請重新載入對話，再開啟預覽。",
    gone: "這個頁面已無法分享。請開啟原本的回覆再試一次。",
    denied: "你沒有分享這個頁面的權限。請向 Hub 管理員申請權限。",
    signin: "請重新登入 Hub 再分享這個頁面。",
    duration: "Hub 無法使用這個分享時間。請選擇較短的時間再試一次。",
    empty: "這個頁面是空的。請選擇有內容的頁面。",
    busy: "目前暫時無法分享。請稍後再試。",
    offline: "無法連上 Hub。請檢查網路連線再試一次。",
    failed: "無法分享這個頁面。",
    stopFailed: "無法停止這個分享連結，請再試一次。",
    origin: "預覽位址",
  },
});
const words = (key, ...args) => t(`hubPreviewShare.${key}`, ...args);
const when = (ms) => clockFormat({ month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const policy = {
  scope: "previewShareScope", settings: "previewShareSettings", save: "savePreviewShareSettings",
  search: "searchPreviewShareSubjects", resolve: "resolvePreviewSharePeople",
};

function useShares(client, scope, admin = false) {
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState(null);
  useEffect(() => {
    if (!scope) return;
    let live = true, timer;
    const refresh = async () => {
      let result;
      try { result = await client.previewShares(scope, admin); } catch { result = { ok: false }; }
      if (!live) return;
      setRead({ scope, result });
      const soonest = Math.min(...(result.shares ?? []).map(share => share.expiresAt));
      const wait = Math.min(30_000, Math.max(1000, soonest - Date.now() + 100));
      timer = setTimeout(refresh, wait);
    };
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [client, scope, admin, revision]);
  return [read?.scope === scope ? read.result : null, () => setRevision(n => n + 1)];
}

export function SharedPreviewPages({ client, admin = false }) {
  const scope = client.previewShareScope?.();
  const [read, reload] = useShares(client, scope, admin);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const stop = async (id) => {
    if (busy) return;
    setBusy(true);
    let result;
    try { result = await client.stopPreviewShare(scope, id, admin); } catch { result = { ok: false }; }
    setMessage(result.ok ? tp("stopped") : words("stopFailed"));
    setBusy(false);
    reload();
  };
  if (!read || !read.ok || (!admin && !read.canShare && !read.shares?.length)) return null;
  return html`<section class="card"><h3>${tp("cardTitle")}</h3>
    ${admin ? html`<p class="note">${words("origin")} <bdi>${read.origin}</bdi></p><p class="note">${words("reach")}</p>` : null}
    ${read.shares.length ? html`<ul class="os-rows">${read.shares.map(share => html`<li class="os-row" key=${share.id}>
      <div class="os-what"><strong>${admin ? words("sharer", share.sharer) : share.title || tp("untitled")}</strong>
        <div class="note">${words("created", when(share.createdAt))} · ${tp("ends", when(share.expiresAt))}</div>
      </div>
      <button type="button" class="btn danger" disabled=${busy} onClick=${() => stop(share.id)}>${tp("stop")}</button>
    </li>`)}</ul>` : html`<p class="note">${tp("none")}</p>`}
    ${message ? html`<p role="status">${message}</p>` : null}
  </section>`;
}

export function PreviewSharingAdmin({ client }) {
  return html`<${AudienceAdminCard} client=${client} policy=${policy} words=${words}/><${SharedPreviewPages} client=${client} admin=${true}/>`;
}

function shareRefusal(code) {
  switch (code) {
    case "too_many": case "too_large": return tp(`e_${code}`);
    case "invalid": case "duration": case "empty": return words(code);
    case "not-found": case "expired": return words("gone");
    case "denied": case "revoked": return words("denied");
    case "unauthenticated": case "signed-out": case "csrf": return words("signin");
    case "backpressure": case "unavailable": case "stale": return words("busy");
    case "unreachable": return words("offline");
    default: return words("failed");
  }
}

function HubShareDialog({ preview, onClose, reload }) {
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const { client, scope, input } = preview;
  const change = async () => {
    if (busy) return;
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
      else setError(shareRefusal(made.code));
    }
    setBusy(false); reload();
  };
  const copy = async () => { try { await navigator.clipboard.writeText(result.url); toast(tp("copied")); } catch { /* Select the link in the field. */ } };
  const actions = html`<button type="button" class="btn" disabled=${busy} onClick=${onClose}>${tp(result ? "close" : "cancel")}</button>
    <button type="button" class=${result ? "btn danger" : "btn btn-primary"} disabled=${busy} onClick=${change}>
      ${tp(result ? (busy ? "stopping" : "stop") : (busy ? "creating" : "create"))}
    </button>`;
  return html`<${Dialog} title=${tp("title")} onClose=${onClose} busy=${busy} actions=${actions}>
    <div class="os ps"><p>${words("reach")}</p><p>${words("snapshot")}</p>
      ${result ? html`<div class="os-made"><input class="input mono os-url" readonly value=${result.url} aria-label=${tp("copy")} onFocus=${event => event.target.select()}/>
        <button type="button" class="btn" onClick=${copy}>${tp("copy")}</button>
        <p class="note">${tp("shared", when(result.share.expiresAt))}. ${words("once")}</p></div>`
        : html`<label>${tp("how")} <select class="input" value=${minutes} disabled=${busy} onChange=${event => setMinutes(Number(event.target.value))}>
          ${DURATIONS.map(([label, duration]) => html`<option value=${duration}>${tp(label)}</option>`)}
        </select></label>`}
      ${error ? html`<p role="alert">${error}</p>` : null}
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
  ${open ? html`<${HubShareDialog} preview=${preview} reload=${reload} onClose=${() => setOpen(false)}/>` : null}`;
}
