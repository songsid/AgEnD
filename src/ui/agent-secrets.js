// M-4302 P1 (docs/design/agent-secrets.md §2–§3): give an agent a secret, and manage the ones it has.
// - SecretDialog: a name and a masked value, sent to POST /ui/secrets (never through the chat's send or its retry queue);
//   a saved name asks before replacing. The value lives in this dialog's state only and is cleared when it closes.
// - AgentSecrets: the agent page's list (names and times, never values) with Replace and Delete.
// Who may: a web-verified administrator (the server decides; a refusal is said here in words).
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Icon } from "/assets/ui-icons.js";
import { ErrorState } from "/assets/ui-states.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { dateTimeText } from "/assets/clock-text.js";
import { api, newKey } from "./settings-confirm.js";

register("agentSecrets", {
  en: {
    send: "Send a secret",
    dialogTitle: "Send a secret to {0}",
    replaceTitle: "Replace the secret \"{0}\"",
    name: "Name",
    nameHint: "Letters, numbers, dots, dashes and underscores. It becomes the file name.",
    value: "Value",
    valueHint: "Saved to a private file in the agent's folder. The agent gets only the name and path, never the value.",
    show: "Show value", hide: "Hide value",
    save: "Save", cancel: "Cancel",
    replaceAsk: "A secret named \"{0}\" is already saved for this agent. Replace it?",
    replaceGo: "Replace",
    saved: "Saved \"{0}\". The agent was told where it is.",
    savedNotTold: "Saved \"{0}\", but the agent couldn't be told right now.",
    deleteAsk: "Delete the secret \"{0}\"? The agent can no longer use it.",
    deleteGo: "Delete",
    deleted: "Deleted \"{0}\".",
    title: "Secrets",
    note: "Saved in {0}. This computer's user and every agent that works in this folder can read them.",
    none: "No secrets saved.",
    add: "Add a secret",
    replace: "Replace",
    savedAt: "Saved {0}",
    e_not_verified: "Only a verified administrator can send or manage secrets.",
    e_invalid_name: "Use up to 64 letters, numbers, dots, dashes or underscores, starting with a letter or number.",
    e_invalid_value: "The value must be 1 to 4,000 characters.",
    e_not_supported: "Secrets aren't available for this agent.",
    e_folder: "The agent's .agend-secrets folder can't be used: it must be created by AgEnD and readable only by you.",
    e_failed: "Couldn't save the secret. Try again.",
    e_deleteFailed: "Couldn't delete the secret. Try again.",
    e_loadFailed: "Couldn't load the secrets.",
  },
  "zh-TW": {
    send: "傳送機密",
    dialogTitle: "傳送機密給 {0}",
    replaceTitle: "取代機密「{0}」",
    name: "名稱",
    nameHint: "可使用英文字母、數字、句點、連字號和底線。名稱會成為檔案名稱。",
    value: "內容",
    valueHint: "會存成 Agent 資料夾裡的私人檔案。Agent 只會收到名稱和路徑，不會收到內容。",
    show: "顯示內容", hide: "隱藏內容",
    save: "儲存", cancel: "取消",
    replaceAsk: "這個 Agent 已經存有名為「{0}」的機密。要取代嗎？",
    replaceGo: "取代",
    saved: "已儲存「{0}」，並已告訴 Agent 檔案位置。",
    savedNotTold: "已儲存「{0}」，但目前無法通知 Agent。",
    deleteAsk: "要刪除機密「{0}」嗎？刪除後 Agent 就無法再使用。",
    deleteGo: "刪除",
    deleted: "已刪除「{0}」。",
    title: "機密",
    note: "存放在 {0}。這台電腦的使用者，以及在這個資料夾工作的每個 Agent，都能讀取。",
    none: "尚未儲存任何機密。",
    add: "新增機密",
    replace: "取代",
    savedAt: "儲存於 {0}",
    e_not_verified: "只有已驗證的管理員可以傳送或管理機密。",
    e_invalid_name: "最多 64 個英文字母、數字、句點、連字號或底線，並以字母或數字開頭。",
    e_invalid_value: "內容須為 1 到 4,000 個字元。",
    e_not_supported: "這個 Agent 無法使用機密。",
    e_folder: "無法使用 Agent 的 .agend-secrets 資料夾。這個資料夾必須由 AgEnD 建立，且只有你能讀取。",
    e_failed: "無法儲存機密，請再試一次。",
    e_deleteFailed: "無法刪除機密，請再試一次。",
    e_loadFailed: "無法載入機密。",
  },
});
export const sx = (key, ...args) => t(`agentSecrets.${key}`, ...args);

const ERRORS = { secret_not_verified: "e_not_verified", secret_not_allowed: "e_not_verified", secret_invalid_name: "e_invalid_name",
  secret_invalid_value: "e_invalid_value", secret_not_supported: "e_not_supported", secret_folder: "e_folder" };
/** A refusal in words (the server's code, never its text). */
export function secretError(res) {
  const code = res && res.body && typeof res.body.error === "string" ? res.body.error : "";
  return sx(Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code] : "e_failed");
}
/** M-5223: whether the server refused with a reason of its own; otherwise the read or delete just failed, in its own words. */
const refused = (res) => typeof res?.body?.error === "string" && Object.prototype.hasOwnProperty.call(ERRORS, res.body.error);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const chars = (v) => [...v].length;

/**
 * The send dialog. `instance`: the agent; `label`: its name as shown; `fixedName`: Replace from the list (the name is
 * not editable, and replacing is what was asked). `onDone(saved)` after a save; `onClose` when it goes.
 */
export function SecretDialog({ instance, label = instance, fixedName = "", onClose, onDone = () => {} }) {
  const [name, setName] = useState(fixedName);
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const close = () => { setValue(""); onClose(); };
  const ok = NAME.test(name) && value.length > 0 && chars(value) <= 4000 && !value.includes("\0");
  async function send(replace) {
    const res = await api("/ui/secrets", { method: "POST", body: JSON.stringify({ instance, name, value, replace, clientId: newKey("secret") }) });
    if (!alive.current) return;
    if (res.status === 409 && !replace) {
      if (!(await confirmDialog({ title: sx("replaceTitle", name), message: sx("replaceAsk", name), confirmLabel: sx("replaceGo"), danger: true }))) { setBusy(false); return; }
      if (alive.current) await send(true);
      return;
    }
    if (!res.ok) { setError(secretError(res)); setBusy(false); return; }
    toast(sx(res.body && res.body.told === false ? "savedNotTold" : "saved", name), res.body && res.body.told !== false);
    onDone(res.body);
    close();
  }
  async function go() {
    if (!ok || busy) return;
    setBusy(true); setError("");
    try { await send(!!fixedName); } catch { if (alive.current) { setError(sx("e_failed")); setBusy(false); } }
  }
  return html`<${Dialog} title=${fixedName ? sx("replaceTitle", fixedName) : sx("dialogTitle", label)} onClose=${close} busy=${busy}
    actions=${html`<button type="button" class="btn" onClick=${close} disabled=${busy}>${sx("cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${!ok || busy} onClick=${go}>${sx("save")}</button>`}>
    <div class="secret-dialog">
      <label class="field"><span class="label">${sx("name")}</span>
        <input type="text" value=${name} maxLength=${64} autocomplete="off" spellcheck=${false} autocapitalize="off" disabled=${!!fixedName || busy}
          onInput=${(e) => setName(e.target.value)} /></label>
      <p class="note">${sx("nameHint")}</p>
      <label class="field"><span class="label">${sx("value")}</span>
        <span class="secret-value"><input type=${shown ? "text" : "password"} value=${value} autocomplete="off" spellcheck=${false} autocapitalize="off"
          data-1p-ignore="true" data-lpignore="true" disabled=${busy} onInput=${(e) => setValue(e.target.value)}
          onKeyDown=${(e) => { if (e.key === "Enter") go(); }} />
        <button type="button" class="icon-btn" title=${sx(shown ? "hide" : "show")} aria-label=${sx(shown ? "hide" : "show")} aria-pressed=${shown ? "true" : "false"}
          onClick=${() => setShown(!shown)}><${Icon} name="eye" size=${16} /></button></span></label>
      <p class="note">${sx("valueHint")}</p>
      ${error ? html`<p class="feedback error" role="alert">${error}</p>` : null}
    </div>
  </${Dialog}>`;
}

/** The agent page's list: names and when each was saved, Replace and Delete, and Add. */
export function AgentSecrets({ name }) {
  const [data, setData] = useState(null);          // { secrets, folder } | { error }
  const [dialog, setDialog] = useState(null);      // { fixedName } while open
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  async function load() {
    let res;
    try { res = await api(`/ui/secrets?instance=${encodeURIComponent(name)}`); } catch { res = null; }
    if (!alive.current) return;
    setData(res && res.ok && res.body && Array.isArray(res.body.secrets) ? res.body : refused(res) ? { error: secretError(res) } : { failed: true });
  }
  useEffect(() => { load(); }, [name]);
  async function remove(secret) {
    if (!(await confirmDialog({ title: sx("deleteGo"), message: sx("deleteAsk", secret), confirmLabel: sx("deleteGo"), danger: true }))) return;
    let res;
    try { res = await api("/ui/secrets/delete", { method: "POST", body: JSON.stringify({ instance: name, name: secret }) }); } catch { res = null; }
    if (res && res.ok) toast(sx("deleted", secret)); else toast(refused(res) ? secretError(res) : sx("e_deleteFailed"), false);
    load();
  }
  if (!data) return null;
  if (data.failed) return html`<${ErrorState} message=${sx("e_loadFailed")} onRetry=${() => { setData(null); load(); }} />`;
  if (data.error) return html`<p class="note">${data.error}</p>`;
  return html`<div class="agent-secrets">
    ${data.secrets.length ? html`<ul class="agent-secrets-list">${data.secrets.map((s) => html`<li key=${s.name}>
        <span class="mono">${s.name}</span><span class="note">${sx("savedAt", dateTimeText(s.savedAt))}</span>
        <button type="button" class="link-btn" onClick=${() => setDialog({ fixedName: s.name })}>${sx("replace")}</button>
        <button type="button" class="link-btn danger" onClick=${() => remove(s.name)}>${sx("deleteGo")}</button></li>`)}</ul>`
      : html`<p class="note">${sx("none")}</p>`}
    <button type="button" class="btn btn-sm" onClick=${() => setDialog({ fixedName: "" })}>${sx("add")}</button>
    <p class="note">${sx("note", data.folder)}</p>
    ${dialog ? html`<${SecretDialog} instance=${name} fixedName=${dialog.fixedName} onClose=${() => setDialog(null)} onDone=${load} />` : null}
  </div>`;
}
