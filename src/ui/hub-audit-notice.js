// S-1535: told once to every Hub administrator, at the top of Administration, after the update that turned the audit
// recorder on: what the audit log holds, who can see it, and how to turn it off. It stays until that person puts it away.
// A Hub that was new then, or that has no recorder, has nothing to say, and members never ask.
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { toast } from "/assets/ui-toast.js";
import * as panelHub from "./panel-hub.js";

register("hubAuditNotice", {
  en: {
    title: "The audit log now keeps more",
    text: 'This Hub now keeps a separate record for its audit log, for at least 90 days: permissions, settings, sign-ins, refused attempts, and what members do with agents and rooms. It never holds what anyone wrote. Everyone whose role has "View audit log" can see it.\nTo turn it off, add `AGEND_HUB_AUDIT_RECORDER=0` to `~/.agend/.env` on the Hub\'s computer and restart AgEnD. That restart also deletes any full IP addresses stored in the log.',
    open: "Open audit log", gotIt: "Got it",
  },
  "zh-TW": {
    title: "稽核紀錄現在會保留更多內容",
    text: "這個 Hub 現在會另外保存一份稽核紀錄，至少保留 90 天，內容包括權限、設定、登入、遭拒的嘗試，以及成員使用 Agent 和房間的情形，但不包含任何人寫的內容。角色有「查看稽核紀錄」權限的人都看得到。\n若要關閉，請在 Hub 所在電腦的 `~/.agend/.env` 加上 `AGEND_HUB_AUDIT_RECORDER=0`，然後重新啟動 AgEnD。重新啟動時也會刪除稽核紀錄中保存的所有完整 IP 位址。",
    open: "開啟稽核紀錄", gotIt: "知道了",
  },
});
const w = key => t(`hubAuditNotice.${key}`);
/** What stands between backticks is something to type: shown as code. */
const withCode = text => text.split("`").map((part, i) => i % 2 ? html`<code key=${i}>${part}</code>` : part);

/** `onOpen`: goes to the audit log; without it (a Hub that doesn't show that page) there is no button for it. */
export function AuditNotice({ client, onOpen = null }) {
  const [id, setId] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => client.auditRecordNotices()).then(out => { if (live && out.ok) setId(out.started?.id ?? null); }, () => { /* the next visit asks again */ });
    return () => { live = false; };
  }, [client]);
  if (id === null) return null;
  const seen = async () => {
    setBusy(true);
    let out; try { out = await client.auditRecordNoticeSeen(id); } catch { out = { ok: false }; }
    setBusy(false);
    if (!out.ok) { toast(panelHub.errText(out), true); return; }
    setId(null);
    globalThis.document?.querySelector?.('.hub-admin-tab[aria-current="page"]')?.focus?.();   // its button is gone
  };
  return html`<div class="col hub-owner hub-admin-col hub-audit-started-col"><aside class="hub-audit-started" aria-labelledby="hubAuditStarted">
    <div class="hub-audit-started-text"><h2 id="hubAuditStarted">${w("title")}</h2>${w("text").split("\n").map((part, i) => html`<p key=${i}>${withCode(part)}</p>`)}</div>
    <div class="hub-audit-started-go">${onOpen ? html`<button type="button" class="btn" onClick=${onOpen}>${w("open")}</button>` : null}<button type="button" class="btn" disabled=${busy} onClick=${seen}>${w("gotIt")}</button></div>
  </aside></div>`;
}
