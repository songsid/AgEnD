// M-4244: Settings → Web dashboard — the web chat's upload limits (web.upload_max_file_mb / web.upload_max_total_mb,
// whole MB from 1 to 500; defaults 50 / 100, web-upload.ts). Saved through the confirmation gate like the other Web
// settings; they apply at once either way (settings-change.ts) and the server reads them on each upload (uploadLimits()); an open
// chat page keeps the limits it loaded until it is reloaded, and the saved line says so. Over the
// public link one file stays at 95 MB whatever is set (the quick tunnel's limit), and the card says so.
// Prism on #4963: files already in the chat are served back up to the larger of 50 MB and the file limit in effect
// (WebFileLedger.maxServedBytes), checked when a message's files are restored. So a change that lowers that ceiling
// (a smaller file limit, a smaller limit for a message, or the defaults) asks first, naming the new ceiling, and is sent
// with `upload_confirm_lower`. The server judges it again on the live limits: a page that loaded older ones is refused
// (409 confirm_lower, with the ceiling), and the card then asks with the server's number.
// Its words live here (a file of its own: an open tab may hold an older settings-strings.js; this URL is new).
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { confirmedWrite } from "./settings-confirm.js";

register("uploadLimits", {
  en: {
    title: "Chat uploads",
    hint: "The largest files people can attach in the web chat. One message takes up to 100 files.",
    file: "One file (MB)", total: "All files on one message (MB)",
    defaults: "Defaults: 50 MB for one file, 100 MB for one message.",
    publicLink: "Over the public link, one file stays at 95 MB or less, whatever is set here.",
    range: "Must be a whole number from 1 to 500",
    fileAboveTotal: "One file's limit can't be above the limit for one message.",
    save: "Save limits", saving: "Saving…", saved: "Saved. Reload an open chat page to use the new limits there.",
    useDefaults: "Use the defaults",
    failed: "The limits could not be saved. Reload and try again.",
    lowerTitle: "Lower the upload limit?",
    lowerBody: "Files over {0} MB already in the chat may stop opening there, including after AgEnD restarts. The files themselves are kept.",
    lowerConfirm: "Lower and save", cancel: "Cancel",
  },
  "zh-TW": {
    title: "聊天上傳",
    hint: "網頁聊天中可以附加的檔案大小上限。一則訊息最多 100 個檔案。",
    file: "單一檔案（MB）", total: "一則訊息的所有檔案（MB）",
    defaults: "預設：單一檔案 50 MB，一則訊息 100 MB。",
    publicLink: "透過公開連結時，不論這裡怎麼設定，單一檔案最多 95 MB。",
    range: "必須是 1 到 500 之間的整數",
    fileAboveTotal: "單一檔案的上限不能超過一則訊息的總上限。",
    save: "儲存上限", saving: "儲存中…", saved: "已儲存。已開著的聊天頁面重新整理後才會套用。",
    useDefaults: "改回預設值",
    failed: "無法儲存上限。請重新整理後再試。",
    lowerTitle: "要降低上傳上限嗎？",
    lowerBody: "聊天中已有、超過 {0} MB 的檔案可能會無法在聊天中開啟，AgEnD 重新啟動後也一樣。檔案本身會保留。",
    lowerConfirm: "降低並儲存", cancel: "取消",
  },
});
const copy = (key, ...v) => t(`uploadLimits.${key}`, ...v);

export const UPLOAD_DEFAULTS = { file: 50, total: 100 };
/** A whole number of MB from 1 to 500, as web-settings-patch.ts takes it. */
export const validMb = (v) => /^\d{1,3}$/.test(String(v).trim()) && Number(v) >= 1 && Number(v) <= 500;
/** What is set in fleet.yaml, or the default when nothing valid is (uploadLimits() reads it the same way). */
const setOr = (v, dflt) => (Number.isInteger(v) && v >= 1 && v <= 500 ? v : dflt);
/** The largest file already in the chat that still opens with these limits (MB): WebFileLedger.maxServedBytes(). */
export const servedCeilingMb = (file, total) => Math.max(UPLOAD_DEFAULTS.file, Math.min(file, total));

export function UploadLimitsSetting({ web, onSaved }) {
  const saved = { file: setOr(web && web.upload_max_file_mb, UPLOAD_DEFAULTS.file), total: setOr(web && web.upload_max_total_mb, UPLOAD_DEFAULTS.total) };
  const configured = !!web && (web.upload_max_file_mb !== undefined || web.upload_max_total_mb !== undefined);
  const [file, setFile] = useState(String(saved.file)), [total, setTotal] = useState(String(saved.total));
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(""), [ask, setAsk] = useState(null);
  // What fleet.yaml says now (after a save, or a change elsewhere) is what the fields start from.
  useEffect(() => { setFile(String(saved.file)); setTotal(String(saved.total)); }, [saved.file, saved.total]);
  const valid = validMb(file) && validMb(total), above = valid && Number(file) > Number(total);
  const changed = valid && (Number(file) !== saved.file || Number(total) !== saved.total);
  const write = async (body) => {
    setBusy(true); setMsg("");
    try {
      const r = await confirmedWrite("/api/settings/fleet/web", { method: "PUT", label: copy("title"), body });
      if (r.ok) { setMsg(copy("saved")); if (onSaved) await onSaved(); }
      else if (r.status === 409 && r.body && r.body.error === "confirm_lower" && !body.upload_confirm_lower) setAsk({ body, ceiling: r.body.ceiling_mb });
      else setMsg(copy("failed"));
    } catch { setMsg(copy("failed")); } finally { setBusy(false); }
  };
  // A change that lowers the ceiling of files already served asks first (Prism on #4963).
  const send = (body, next) => {
    const ceiling = servedCeilingMb(next.file, next.total);
    if (ceiling < servedCeilingMb(saved.file, saved.total)) setAsk({ body, ceiling }); else void write(body);
  };
  const save = (e) => {
    e.preventDefault();
    if (busy || !changed || above) return;
    send({ upload_max_file_mb: Number(file), upload_max_total_mb: Number(total) }, { file: Number(file), total: Number(total) });
  };
  const field = (id, key, value, set) => html`<div class="field"><label for=${id}>${copy(key)}</label>
    <input id=${id} type="number" inputmode="numeric" min="1" max="500" step="1" value=${value} disabled=${busy}
      aria-invalid=${validMb(value) ? "false" : "true"} onInput=${(e) => set(e.target.value)} /></div>`;
  return html`<section class="card s-upload-limits" id="webUploadLimits"><h3>${copy("title")}</h3>
    <p class="note">${copy("hint")}</p>
    <form class="form" onSubmit=${save}>
      <div class="grid2">${field("webUploadFileMb", "file", file, setFile)}${field("webUploadTotalMb", "total", total, setTotal)}</div>
      ${!valid ? html`<p class="field-error" role="alert">${copy("range")}</p>` : above ? html`<p class="field-error" role="alert">${copy("fileAboveTotal")}</p>` : null}
      <p class="note">${copy("defaults")}</p>
      <p class="note">${copy("publicLink")}</p>
      <div class="row">
        <button class="btn" type="submit" disabled=${busy || !changed || above}>${busy ? copy("saving") : copy("save")}</button>
        ${configured ? html`<button class="btn" type="button" disabled=${busy} onClick=${() => send({ upload_max_file_mb: null, upload_max_total_mb: null }, UPLOAD_DEFAULTS)}>${copy("useDefaults")}</button>` : null}
      </div>
    </form>
    ${msg ? html`<p role="status">${msg}</p>` : null}
    ${ask ? html`<${Dialog} title=${copy("lowerTitle")} busy=${busy} onClose=${() => setAsk(null)}
      actions=${html`<button class="btn" type="button" disabled=${busy} onClick=${() => setAsk(null)}>${copy("cancel")}</button>
        <button class="btn danger" type="button" disabled=${busy} onClick=${() => { const a = ask; setAsk(null); void write({ ...a.body, upload_confirm_lower: true }); }}>${copy("lowerConfirm")}</button>`}>
      <p>${copy("lowerBody", String(ask.ceiling))}</p>
    </${Dialog}>` : null}
  </section>`;
}
