// M-5866: fleet Settings → Hub, for the Hub host's owner: whether the audit log keeps full IP addresses. Nothing to show
// while this Hub keeps no audit log of its own. Own lazy module with its own words, so an older tab's strings still work.
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { dateTimeText } from "/assets/clock-text.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { api, confirmedWrite } from "./settings-confirm.js";
register("hubAuditAddresses", {
  en: {
    title: "Full IP addresses in the audit log", on: "Store full IP addresses", save: "Save",
    hint: "When this is on, the audit log also stores the full IP address of sign-ins and refused attempts. Every Hub administrator can see them. Others who can open the audit log see only that an address is stored.",
    leave: "An address is deleted together with its event. Turning this off deletes all stored addresses within a day, and the events stay. Exported files and backups keep theirs.",
    since: "On since %s.", deleting: "Stored addresses are still being deleted.",
    askTitle: "Delete all stored IP addresses?", ask: "Turning this off deletes every stored IP address within a day. The events stay. This can't be undone.", askGo: "Delete and turn off",
    saved: "Saved.", conflict: "This was changed while the page was open. Reload before saving.", failed: "This could not be saved. Reload and try again.", unread: "This setting could not be read. Reload to try again.",
  },
  "zh-TW": {
    title: "稽核紀錄中的完整 IP 位址", on: "保存完整 IP 位址", save: "儲存",
    hint: "開啟後，稽核紀錄也會保存登入與遭拒嘗試的完整 IP 位址。所有 Hub 管理員都看得到。其他能開啟稽核紀錄的人只會看到有保存位址。",
    leave: "位址會和它的事件一起刪除。關閉後會在一天內刪除所有已保存的位址，事件會留著。已匯出的檔案和備份仍會保有位址。",
    since: "從 %s 開始保存。", deleting: "正在刪除已保存的位址。",
    askTitle: "要刪除所有已保存的 IP 位址嗎？", ask: "關閉後，一天內會刪除所有已保存的 IP 位址，事件會留著。刪除後無法復原。", askGo: "刪除並關閉",
    saved: "已儲存。", conflict: "這個頁面開啟期間，設定已變更。請重新整理後再儲存。", failed: "無法儲存。請重新整理後再試。", unread: "無法讀取這項設定。請重新整理後再試。",
  },
});
const copy = (key) => t(`hubAuditAddresses.${key}`);
// A confirmed save answers through the pending change: the route's own refusal is its failed outcome's detail.
const refusalOf = (r) => /^apply_rejected: ([a-z_]+)$/.exec(r.confirmed?.outcome?.detail ?? "")?.[1] ?? r.body?.error;

export function HubAuditAddressSettings() {
  const [view, setView] = useState(null), [on, setOn] = useState(false), [busy, setBusy] = useState(false), [messageKey, setMessageKey] = useState("");
  const show = (v) => { setView(v); setOn(v.on); };
  useEffect(() => {
    let live = true;
    api("/api/settings/hub/audit-addresses").then((r) => {
      if (!live) return;
      if (!r.ok) setMessageKey("unread"); else if (r.body?.addresses) show(r.body.addresses);
    }, () => { if (live) setMessageKey("unread"); });
    return () => { live = false; };
  }, []);
  const save = async (e) => {
    e.preventDefault();
    if (!view || busy || on === view.on) return;
    // Turning it off deletes what is stored, so it asks first. Cancel leaves it on, the toggle too.
    if (!on && !(await confirmDialog({ title: copy("askTitle"), message: copy("ask"), confirmLabel: copy("askGo"), danger: true }))) { setOn(true); return; }
    setBusy(true); setMessageKey("");
    try {
      const r = await confirmedWrite("/api/settings/hub/audit-addresses", { method: "PUT", label: copy("title"), body: { on, revision: view.revision } });
      if (r.ok && r.body?.addresses) { show(r.body.addresses); setMessageKey("saved"); }
      else setMessageKey(refusalOf(r) === "conflict" ? "conflict" : "failed");
    } catch { setMessageKey("failed"); } finally { setBusy(false); }
  };
  if (!view && !messageKey) return null;
  return html`<section class="card hub-audit-addresses"><h3>${copy("title")}</h3>
    ${view ? html`<p class="note">${copy("hint")}</p><p class="note">${copy("leave")}</p>
    <form class="form" onSubmit=${save}>
      <label class="check"><input type="checkbox" class="s-ui-toggle" id="hubAuditAddressesOn" checked=${on} disabled=${busy} onChange=${(e) => { setOn(e.target.checked); setMessageKey(""); }} /> ${copy("on")}</label>
      ${view.on && view.changedAt ? html`<p class="note">${copy("since").replace("%s", () => dateTimeText(view.changedAt))}</p>` : null}
      ${view.deleting ? html`<p class="note" role="status">${copy("deleting")}</p>` : null}
      <button class="btn" type="submit" disabled=${busy || on === view.on}>${copy("save")}</button></form>` : null}
    ${messageKey ? html`<p role="status" class=${messageKey === "saved" ? "note" : "err"}>${copy(messageKey)}</p>` : null}
  </section>`;
}
