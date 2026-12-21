// M-4320 (#5053): Settings → Access & security → Personal assistant. The Fleet's
// Muse door tokens — list, create (the secret shows once), revoke. Local
// dashboard only: over a public link the tab shows the refused note instead
// (the API answers 403 there). All words in the module's own table.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { lang, register, t } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { api } from "./settings-confirm.js";
import { bareHost } from "./settings-preview-address.js";

register("musedoor", {
  en: {
    tab: "Personal assistant",
    title: "Personal assistant",
    lead: "Connect your personal assistant (for example Muse, Grok Bot, Dot, Claude Duet) to this Fleet's agents. The token works only on this computer's local dashboard or your named link.",
    tokens: "Tokens",
    empty: "No tokens yet.",
    address: "Address",
    connections: "Use one token for both connections. The MCP connector calls Fleet tools. The WebSocket (WSS) helper also sends and receives messages and files through your fixed link. Revoking the token disconnects both.",
    setup: "In Muse, add this address and token as a custom connector.",
    cloudAddress: "Address for Muse in the cloud",
    cloudNote: "If Muse runs in the cloud, use this address. It reaches this Fleet while your fixed named link is open.",
    localAddress: "Address on this computer only",
    needsFixed: "Muse in the cloud can't reach a localhost address. It needs a fixed named link: set Fixed public hostname in Settings › Access & security › Public & sharing.",
    create: "Create token",
    nameLabel: "Name",
    createGo: "Create",
    bound: "Bound to {0}. Messages sent with it count as yours.",
    newTitle: "New token",
    once: "Copy it now. It won't be shown again.",
    copy: "Copy",
    copied: "Copied.",
    copyFailed: "Could not copy; select the text and copy it by hand.",
    createdOn: "Created {0}",
    lastUsed: "Last used {0}",
    neverUsed: "Not used yet",
    revoke: "Revoke",
    revokeTitle: "Revoke {0}?",
    revokeLead: "Revoking stops it at once. Removing the connector in Muse leaves the token valid, so revoke it here too.",
    revoked: "Token revoked.",
    localOnly: "Tokens can only be managed on this computer's local dashboard.",
    failed: "Couldn't save. Try again.",
    done: "Done",
  },
  "zh-TW": {
    tab: "個人助理",
    title: "個人助理",
    lead: "連接你的個人助理（例如 Muse、Grok Bot、Dot、Claude Duet），讓它呼叫這個 Fleet 的 Agent。權杖只在這台電腦的本機儀表板或固定網址上有效。",
    tokens: "權杖",
    empty: "還沒有權杖。",
    address: "網址",
    connections: "兩種連線方式共用同一個權杖。MCP 連接器可以呼叫 Fleet 工具。WebSocket（WSS）輔助程式還能透過固定網址收發訊息和檔案。撤銷權杖會中斷這兩種連線。",
    setup: "在 Muse 中把這個網址和權杖新增為自訂連接器。",
    cloudAddress: "雲端 Muse 用的網址",
    cloudNote: "如果 Muse 在雲端執行，請用這個網址。固定網址開啟時，它就能連到這個 Fleet。",
    localAddress: "只在這台電腦上可用的網址",
    needsFixed: "雲端的 Muse 連不到 localhost 網址，需要固定網址。請到「設定 › 存取與安全 › 公開與分享」填寫「固定公開網域」。",
    create: "建立權杖",
    nameLabel: "名稱",
    createGo: "建立",
    bound: "已綁定 {0}。用它送出的訊息等同你本人發出。",
    newTitle: "新增的權杖",
    once: "請現在複製，之後不會再顯示。",
    copy: "複製",
    copied: "已複製。",
    copyFailed: "無法複製。請選取文字手動複製。",
    createdOn: "建立於 {0}",
    lastUsed: "上次使用 {0}",
    neverUsed: "還沒使用過",
    revoke: "撤銷",
    revokeTitle: "撤銷 {0}？",
    revokeLead: "撤銷後立即失效。只在 Muse 移除連接器的話，權杖仍然有效，請也在這裡撤銷。",
    revoked: "已撤銷權杖。",
    localOnly: "只能在這台電腦的本機儀表板管理權杖。",
    failed: "沒能儲存，請再試一次。",
    done: "完成",
  },
});
const to = (k, ...a) => t(`musedoor.${k}`, ...a);

const doorUrl = () => `${String((typeof location !== "undefined" && location.origin) || "")}/mcp/fleet`;
/** M-4378: a stored ISO time as local date and time for people (the raw text when it is not a time). */
export const museTime = (iso) => {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return String(iso ?? "");
  return d.toLocaleString(lang() === "zh-TW" ? "zh-TW" : "en-GB", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
};
/** M-4378: the address a cloud Muse can reach — the saved fixed hostname (web.public_link.hostname), or none. */
export const cloudDoorUrl = (hostname) => { const host = bareHost(hostname); return host ? `https://${host}/mcp/fleet` : ""; };

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { return false; }
}

/** M-4378 (#5111 review): while the tab is shown, the list is read again this often, so "Last used" follows a connection. */
export const MUSE_REFRESH_MS = 15_000;
/**
 * The Personal assistant card: the token list with create (secret once) and revoke. `hostname`: the saved fixed hostname.
 * `active`: its tab is shown — the list is read again each time it is, and every MUSE_REFRESH_MS while it stays shown.
 */
export function MuseDoorCard({ hostname = "", active = true } = {}) {
  const cloud = cloudDoorUrl(hostname);
  const [rows, setRows] = useState(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState(null);
  const [busy, setBusy] = useState(false);
  // #5111 review: a poll, a tab activation and the refresh after create or revoke can overlap. Only the latest read is
  // shown, so an older reply (sampled before a revoke) never puts a revoked token back as live.
  const reads = useRef(0);
  const load = async () => {
    const mine = ++reads.current;
    let next;
    try {
      const r = await api("/api/settings/muse-door");
      if (r.status === 403 && r.body?.error === "muse_door_local_only") next = "localOnly";
      else next = r.ok && r.body && Array.isArray(r.body.tokens) ? r.body.tokens : false;
    } catch { next = false; }
    if (mine === reads.current) setRows(next);
  };
  useEffect(() => {
    if (!active) return undefined;
    load();
    const timer = setInterval(() => { if (typeof document === "undefined" || document.visibilityState !== "hidden") load(); }, MUSE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active]);
  const create = async () => {
    const label = name.trim();
    if (!label || busy) return;
    setBusy(true);
    try {
      const r = await api("/api/settings/muse-door", { method: "POST", body: JSON.stringify({ label }) });
      if (r.ok && r.body && r.body.secret) {
        setFresh({ id: r.body.id, label: r.body.label, secret: r.body.secret });
        setCreating(false);
        setName("");
        load();
      } else toast(to("failed"), false);
    } catch { toast(to("failed"), false); }
    setBusy(false);
  };
  const revoke = async (row) => {
    const yes = await confirmDialog({ title: to("revokeTitle", row.label), message: to("revokeLead"), confirmLabel: to("revoke"), danger: true });
    if (!yes) return;
    try {
      const r = await api("/api/settings/muse-door/revoke", { method: "POST", body: JSON.stringify({ id: row.id }) });
      if (r.ok) { toast(to("revoked")); load(); }
      else toast(to("failed"), false);
    } catch { toast(to("failed"), false); }
  };
  const copy = async (text) => {
    const ok = await copyText(text);
    toast(to(ok ? "copied" : "copyFailed"), ok);
  };
  return html`<section class="card" id="museDoor">
    <h3>${to("title")}</h3>
    <p class="note">${to("lead")}</p>
    <p class="note">${to("connections")}</p>
    <p class="note">${to("setup")}</p>
    ${cloud ? html`<h4>${to("cloudAddress")}</h4>
    <p class="note">${to("cloudNote")}</p>
    <p class="s-muse-address"><span class="note mono" id="museCloudAddress">${cloud}</span>
      <button type="button" class="btn" id="museCopyCloud" onClick=${() => { copy(cloud); }}>${to("copy")}</button></p>
    <h4>${to("localAddress")}</h4>
    <p class="note mono" id="museLocalAddress">${doorUrl()}</p>` : html`<p class="note mono" id="museLocalAddress">${doorUrl()}</p>
    <p class="note" id="museNeedsFixed">${to("needsFixed")}</p>`}
    <h4>${to("tokens")}</h4>
    ${rows === "localOnly" ? html`<p class="note" role="status">${to("localOnly")}</p>` : html`
    ${rows === null ? html`<p class="note">${to("empty")}</p>` : rows === false ? html`<p class="note">${to("failed")}</p>` : rows.length === 0 ? html`<p class="note">${to("empty")}</p>` : html`<ul class="s-muse-tokens">${rows.map((row) => html`<li>
      <span><strong>${row.label}</strong><small>${to("bound", row.person)} · ${to("createdOn", museTime(row.created_at))} · <span class="s-muse-last-used">${row.last_used_at ? to("lastUsed", museTime(row.last_used_at)) : to("neverUsed")}</span>${row.revoked_at ? " · " + to("revoked") : ""}</small></span>
      ${!row.revoked_at ? html`<button type="button" class="btn btn-danger" onClick=${() => revoke(row)}>${to("revoke")}</button>` : null}
    </li>`)}</ul>`}
    <p><button type="button" class="btn" onClick=${() => setCreating(true)}>${to("create")}</button></p>
    ${creating ? html`<${Dialog} title=${to("create")} onClose=${() => { if (!busy) setCreating(false); }} busy=${busy} actions=${html`
      <button type="button" class="btn" disabled=${busy} onClick=${() => setCreating(false)}>${t("app.cancel")}</button>
      <button type="button" class="btn btn-primary" id="museCreateGo" disabled=${busy || !name.trim()} onClick=${create}>${to("createGo")}</button>`}>
      <p><label for="museTokenName">${to("nameLabel")}</label>
      <input id="museTokenName" type="text" maxLength="64" value=${name} onInput=${(e) => setName(e.target.value)} /></p>
    </${Dialog}>` : null}
    ${fresh ? html`<${Dialog} title=${to("newTitle")} onClose=${() => setFresh(null)} actions=${html`
      <button type="button" class="btn" onClick=${() => { copy(fresh.secret); }}>${to("copy")}</button>
      <button type="button" class="btn btn-primary" id="museFreshDone" onClick=${() => setFresh(null)}>${to("done")}</button>`}>
      <p class="note">${to("once")}</p>
      <p class="note mono" id="museFreshSecret">${fresh.secret}</p>
    </${Dialog}>` : null}
    `}
  </section>`;
}
