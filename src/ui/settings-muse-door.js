// M-4320 (#5053): Settings → Access & security → Muse access. The Fleet's
// Muse door tokens — list, create (the secret shows once), revoke. Local
// dashboard only: over a public link the tab shows the refused note instead
// (the API answers 403 there). All words in the module's own table.
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { api } from "./settings-confirm.js";

register("musedoor", {
  en: {
    tab: "Muse access",
    title: "Muse access",
    lead: "Let your own Muse assistant call this Fleet's agents through Muse's custom connector. The token works only on this computer's local dashboard or your named link.",
    tokens: "Tokens",
    empty: "No tokens yet.",
    address: "Address",
    setup: "In Muse, add this address and token as a custom connector.",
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
    revoke: "Revoke",
    revokeTitle: "Revoke {0}?",
    revokeLead: "Revoking stops it at once. Removing the connector in Muse leaves the token valid, so revoke it here too.",
    revoked: "Token revoked.",
    failed: "Couldn't save. Try again.",
    done: "Done",
  },
  "zh-TW": {
    tab: "Muse 存取",
    title: "Muse 存取",
    lead: "讓你自己的 Muse 助理透過 Muse 的自訂連接器呼叫這個 Fleet 的 Agent。權杖只在這台電腦的本機儀表板或固定網址上有效。",
    tokens: "權杖",
    empty: "還沒有權杖。",
    address: "網址",
    setup: "在 Muse 中把這個網址和權杖新增為自訂連接器。",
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
    revoke: "撤銷",
    revokeTitle: "撤銷 {0}？",
    revokeLead: "撤銷後立即失效。只在 Muse 移除連接器的話，權杖仍然有效，請也在這裡撤銷。",
    revoked: "已撤銷權杖。",
    failed: "沒能儲存，請再試一次。",
    done: "完成",
  },
});
const to = (k, ...a) => t(`musedoor.${k}`, ...a);

const doorUrl = () => `${String((typeof location !== "undefined" && location.origin) || "")}/mcp/fleet`;

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { return false; }
}

/** The Muse access card: the token list with create (secret once) and revoke. */
export function MuseDoorCard() {
  const [rows, setRows] = useState(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const r = await api("/api/settings/muse-door");
      setRows(r.ok && r.body && Array.isArray(r.body.tokens) ? r.body.tokens : false);
    } catch { setRows(false); }
  };
  useEffect(() => { load(); }, []);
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
  const copy = async (secret) => {
    const ok = await copyText(secret);
    toast(to(ok ? "copied" : "copyFailed"), ok);
  };
  return html`<section class="card" id="museDoor">
    <h3>${to("title")}</h3>
    <p class="note">${to("lead")}</p>
    <p class="note">${to("setup")}</p>
    <p class="note mono">${doorUrl()}</p>
    <h4>${to("tokens")}</h4>
    ${rows === null ? html`<p class="note">${to("empty")}</p>` : rows === false ? html`<p class="note">${to("failed")}</p>` : rows.length === 0 ? html`<p class="note">${to("empty")}</p>` : html`<ul class="s-muse-tokens">${rows.map((row) => html`<li>
      <span><strong>${row.label}</strong><small>${to("bound", row.person)} · ${to("createdOn", row.created_at)}${row.revoked_at ? " · " + to("revoked") : ""}</small></span>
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
  </section>`;
}
