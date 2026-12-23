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
    reception: "Accept secrets from the Hub", off: "Off", direct: "One-to-one only", rooms: "One-to-one and rooms",
    roomRisk: "In a room, this agent can't tell which member is asking it to use a secret, so it can't receive secrets in rooms.",
    proofLost: "This agent can no longer verify who is asking to use a secret. Receiving secrets is off.",
    modeFailed: "Couldn't change who can send secrets. Try again.",
    used: "Used {0} times", level: "Level", top_secret: "Top secret", secret: "Secret",
    useOnly: "The agent can use the value but cannot read it directly.", read: "The agent can read and use the value.",
    reason: "{0} wants to read this value because {1}", expects: "Expected fields",
    paste: "Paste the whole value, including line breaks.", allow: "Allow {0} to read this value",
    lower: "Change “{0}” to Secret? The agent will be able to read it.", raise: "Make top secret",
    saver: "Only the person who saved this value can let the agent read it.",
    fields: "Fields", noneYet: "Untested", passed: "Passed", failed: "Failed",
    send: "Send a secret",
    dialogTitle: "Send a secret to {0}",
    replaceTitle: "Replace the secret \"{0}\"",
    name: "Name",
    nameHint: "Use letters, numbers, dots, dashes and underscores.",
    value: "Value",
    valueHint: "AgEnD encrypts this secret outside the agent's workspace. The agent receives its name and instructions for using it.",
    show: "Show value", hide: "Hide value",
    save: "Save", cancel: "Cancel",
    replaceAsk: "A secret named \"{0}\" is already saved for this agent. Replace it?",
    replaceGo: "Replace",
    saved: "Saved \"{0}\" and told the agent how to use it.",
    savedNotTold: "Saved \"{0}\", but the agent couldn't be told right now.",
    deleteAsk: "Delete the secret \"{0}\"? The agent can no longer use it.",
    hubSecrets: "Top secrets from the Hub",
    deleteGo: "Delete",
    deleted: "Deleted \"{0}\".",
    title: "Secrets",
    note: "AgEnD encrypts secrets outside the agent's workspace. Other agents and programs running under the same operating system account can still access them.",
    none: "No secrets saved.",
    add: "Add a secret",
    replace: "Replace",
    savedAt: "Saved {0}",
    unreadable: "Unreadable",
    e_not_verified: "Only a verified administrator can send or manage secrets.",
    e_invalid_name: "Use up to 64 letters, numbers, dots, dashes or underscores, starting with a letter or number.",
    e_invalid_value: "The value must be 1 to 4,000 characters.",
    e_not_supported: "Secrets aren't available for this agent.",
    e_folder: "AgEnD couldn't use its private secret store for this agent.",
    e_replace_refused: "AgEnD couldn’t replace this secret. Check its latest version and level on the agent’s page.",
    e_save_unconfirmed: "AgEnD couldn’t confirm the save. Check the agent’s secrets before sending again.",
    e_failed: "Couldn't save the secret. Try again.",
    e_updating: "AgEnD is finishing an update. Try again in a moment.",
    e_deleteFailed: "Couldn't delete the secret. Try again.",
    e_loadFailed: "Couldn't load the secrets.",
  },
  "zh-TW": {
    reception: "接受來自 Hub 的機密", off: "關閉", direct: "僅限一對一", rooms: "一對一和房間",
    roomRisk: "在房間裡，這個 Agent 無法分辨是哪位成員要它使用機密，所以不能在房間接收機密。",
    proofLost: "這個 Agent 無法再確認是誰要使用機密，已停止接收機密。",
    modeFailed: "無法變更誰可以傳機密，請再試一次。",
    used: "已使用 {0} 次", level: "等級", top_secret: "極機密", secret: "機密",
    useOnly: "Agent 可以使用這個值，但無法直接讀取。", read: "Agent 可以讀取和使用這個值。",
    reason: "{0} 希望能讀取這個值。原因：{1}", expects: "預期欄位",
    paste: "請貼上完整內容，包含換行。", allow: "允許 {0} 讀取這個值",
    lower: "要把「{0}」改為機密嗎？Agent 將能讀取這個值。", raise: "改為極機密",
    saver: "只有儲存這個值的人可以允許 Agent 讀取。",
    fields: "欄位", noneYet: "尚未測試", passed: "通過", failed: "未通過",
    send: "傳送機密",
    dialogTitle: "傳送機密給 {0}",
    replaceTitle: "取代機密「{0}」",
    name: "名稱",
    nameHint: "可使用英文字母、數字、句點、連字號和底線。",
    value: "內容",
    valueHint: "AgEnD 會加密機密，並存放在 Agent 工作區之外。Agent 會收到名稱和使用方式。",
    show: "顯示內容", hide: "隱藏內容",
    save: "儲存", cancel: "取消",
    replaceAsk: "這個 Agent 已經存有名為「{0}」的機密。要取代嗎？",
    replaceGo: "取代",
    saved: "已儲存「{0}」，並已告訴 Agent 如何使用。",
    savedNotTold: "已儲存「{0}」，但目前無法通知 Agent。",
    deleteAsk: "要刪除機密「{0}」嗎？刪除後 Agent 就無法再使用。",
    hubSecrets: "來自 Hub 的極機密",
    deleteGo: "刪除",
    deleted: "已刪除「{0}」。",
    title: "機密",
    note: "AgEnD 會加密機密，並存放在 Agent 工作區之外。以同一個作業系統帳號執行的其他 Agent 和程式仍可存取。",
    none: "尚未儲存任何機密。",
    add: "新增機密",
    replace: "取代",
    savedAt: "儲存於 {0}",
    unreadable: "無法讀取",
    e_not_verified: "只有已驗證的管理員可以傳送或管理機密。",
    e_invalid_name: "最多 64 個英文字母、數字、句點、連字號或底線，並以字母或數字開頭。",
    e_invalid_value: "內容須為 1 到 4,000 個字元。",
    e_not_supported: "這個 Agent 無法使用機密。",
    e_folder: "AgEnD 無法使用 Agent 的機密儲存空間。",
    e_replace_refused: "AgEnD 無法取代這項機密。請到 Agent 頁面查看最新版本與等級。",
    e_save_unconfirmed: "AgEnD 無法確認機密是否已儲存。再次傳送前，請先到 Agent 頁面查看機密清單。",
    e_failed: "無法儲存機密，請再試一次。",
    e_updating: "AgEnD 正在完成更新，請稍後再試。",
    e_deleteFailed: "無法刪除機密，請再試一次。",
    e_loadFailed: "無法載入機密。",
  },
});
export const sx = (key, ...args) => t(`agentSecrets.${key}`, ...args);

const ERRORS = { secret_not_verified: "e_not_verified", secret_not_allowed: "e_not_verified", secret_invalid_name: "e_invalid_name",
  secret_invalid_value: "e_invalid_value", secret_not_supported: "e_not_supported", secret_folder: "e_folder", secret_updating: "e_updating" };
const SAVE_ERRORS = { ...ERRORS, secret_no_folder: "e_folder", secret_request_folder: "e_folder",
  secret_refused: "e_replace_refused", secret_write: "e_save_unconfirmed", secret_request_write: "e_save_unconfirmed" };
/** A refusal in words (the server's code, never its text). */
export function secretError(res, errors = ERRORS) {
  const code = res && res.body && typeof res.body.error === "string" ? res.body.error : "";
  return sx(Object.prototype.hasOwnProperty.call(errors, code) ? errors[code] : "e_failed");
}
/** M-5223: whether the server refused with a reason of its own; otherwise the read or delete just failed, in its own words. */
const refused = (res) => typeof res?.body?.error === "string" && Object.prototype.hasOwnProperty.call(ERRORS, res.body.error);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const chars = (v) => [...v].length;

/**
 * The send dialog. `instance`: the agent; `label`: its name as shown; `fixedName`: Replace from the list (the name is
 * not editable, and replacing is what was asked). `onDone(saved)` after a save; `onClose` when it goes.
 */
export function SecretDialog({ instance, label = instance, request, current, fixedName = request?.name ?? "", onClose, onDone = () => {} }) {
  const existing = current ?? (request?.replaces ? request : null);
  const [level, setLevel] = useState(existing?.level ?? "top_secret");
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
    const res = request
      ? await api("/ui/secret-request", { method: "POST", body: JSON.stringify({ instance, id: request.id, value, level }) })
      : await api("/ui/secrets", { method: "POST", body: JSON.stringify({ instance, name, value, level, replace, revision: current?.revision, clientId: newKey("secret") }) });
    if (!alive.current) return;
    if (!request && res.status === 409 && !replace) {
      if (!(await confirmDialog({ title: sx("replaceTitle", name), message: sx("replaceAsk", name), confirmLabel: sx("replaceGo"), danger: true }))) { setBusy(false); return; }
      if (alive.current) await send(true);
      return;
    }
    if (!res.ok) {
      const code = request && res.body?.error?.replace(/^secret_request_|^secret_/, "");
      setError(["gone", "not_for_you", "invalid_value", "not_verified", "updating"].includes(code) ? t(`secretAsk.e_${code}`) : secretError(res, SAVE_ERRORS));
      setBusy(false); return;
    }
    toast(sx(res.body && res.body.told === false ? "savedNotTold" : "saved", name), res.body && res.body.told !== false);
    onDone(res.body);
    close();
  }
  async function go() {
    if (!ok || busy) return;
    setBusy(true); setError("");
    try {
      if (request?.replaces && !await confirmDialog({ title: sx("replaceTitle", name), message: sx("replaceAsk", name), confirmLabel: sx("replaceGo"), danger: true })) {
        setBusy(false); return;
      }
      if (alive.current) await send(!!fixedName);
    } catch { if (alive.current) { setError(sx("e_failed")); setBusy(false); } }
  }
  return html`<${Dialog} title=${fixedName && !request ? sx("replaceTitle", fixedName) : sx("dialogTitle", label)} onClose=${close} busy=${busy}
    actions=${html`<button type="button" class="btn" onClick=${close} disabled=${busy}>${sx("cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${!ok || busy} onClick=${go}>${sx("save")}</button>`}>
    <div class="secret-dialog">
      ${request?.purpose && html`<p>${request.purpose}</p>`}
      ${request?.expects?.length ? html`<p>${sx("expects")} · ${request.expects.join(", ")}</p>` : null}
      <label class="field"><span class="label">${sx("name")}</span>
        <input type="text" value=${name} maxLength=${64} autocomplete="off" spellcheck=${false} autocapitalize="off" disabled=${!!fixedName || busy}
          onInput=${(e) => setName(e.target.value)} /></label>
      <p class="note">${sx("nameHint")}</p>
      <label class="field"><span class="label">${sx("value")}</span>
        <span class="secret-value"><textarea rows="4" class=${shown ? "" : "masked"} value=${value}
          autocomplete="off" spellcheck=${false} autocapitalize="off" autocorrect="off" data-1p-ignore="true" data-lpignore="true"
          disabled=${busy} onInput=${(e) => setValue(e.target.value)} />
        <button type="button" class="icon-btn" title=${sx(shown ? "hide" : "show")} aria-label=${sx(shown ? "hide" : "show")} aria-pressed=${shown ? "true" : "false"}
          onClick=${() => setShown(!shown)}><${Icon} name="eye" size=${16} /></button></span></label>
      <p class="note">${sx("paste")}</p>
      <fieldset disabled=${busy}><legend>${sx("level")}</legend>
        ${request?.reason && html`<p>${sx("reason", label, request.reason)}</p>`}
        ${["secret", "top_secret"].map(choice => html`<label>
          <input type="radio" name="secret-level" checked=${level === choice} value=${choice}
            disabled=${choice === "secret" && existing?.level === "top_secret"} onChange=${() => setLevel(choice)} />
          ${sx(choice)} — ${sx(choice === "secret" ? "read" : "useOnly")}</label>`)}
      </fieldset>
      <p class="note">${sx("note")}</p>
      ${error ? html`<p class="feedback error" role="alert">${error}</p>` : null}
    </div>
  </${Dialog}>`;
}

function HubReception({ name, view, reload }) {
  const [saving, setSaving] = useState(false);
  const { policy, directProof, roomProof } = view;
  async function change(mode) {
    if (saving || mode === policy.mode) return;
    setSaving(true);
    const result = await api("/ui/secrets/hub-mode", { method: "POST",
      body: JSON.stringify({ instance: name, policy: { generation: policy.generation, version: policy.version, mode } }),
    }).catch(() => null);
    if (!result?.ok) toast(sx("modeFailed"), false);
    await reload();
    setSaving(false);
  }
  return html`<fieldset disabled=${saving}>
    <legend>${sx("reception")}</legend>
    ${["off", "direct", "rooms"].map(mode => html`<label>
      <input type="radio" name=${"hub-reception-" + name} value=${mode} checked=${policy.mode === mode}
        disabled=${mode !== "off" && (!directProof || (mode === "rooms" && !roomProof))}
        onChange=${() => change(mode)} />${sx(mode)}</label>`)}
    ${!directProof ? html`<p class="note">${sx("proofLost")}</p>` : !roomProof ? html`<p class="note">${sx("roomRisk")}</p>` : null}
  </fieldset>`;
}

/** The agent page's list: names and when each was saved, Replace and Delete, and Add. */
export function AgentSecrets({ name }) {
  const [data, setData] = useState(null);          // { secrets } | { error }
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
  async function changeLevel(row) {
    const lower = row.level === "top_secret";
    if (lower && !await confirmDialog({ title: sx("allow", name), message: sx("lower", row.name), confirmLabel: sx("allow", name), danger: true })) return;
    const res = await api("/ui/secrets/level", { method: "POST", body: JSON.stringify({
      instance: name, name: row.name, revision: row.revision, level: lower ? "secret" : "top_secret", confirm: lower,
    }) }).catch(() => null);
    if (!res?.ok) toast(secretError(res), false);
    load();
  }
  async function remove(secret, hub) {
    if (!(await confirmDialog({ title: sx("deleteGo"), message: sx("deleteAsk", secret), confirmLabel: sx("deleteGo"), danger: true }))) return;
    let res;
    const target = hub ? { name: hub.name, segment: hub.segment, revision: hub.revision } : { name: secret };
    try { res = await api(hub ? "/ui/secrets/hub-delete" : "/ui/secrets/delete", { method: "POST", body: JSON.stringify({ instance: name, ...target }) }); } catch { res = null; }
    if (res && res.ok) toast(sx("deleted", secret)); else toast(refused(res) ? secretError(res) : sx("e_deleteFailed"), false);
    load();
  }
  if (!data) return null;
  if (data.failed) return html`<${ErrorState} message=${sx("e_loadFailed")} onRetry=${() => { setData(null); load(); }} />`;
  if (data.error) return html`<p class="note">${data.error}</p>`;
  return html`<div class="agent-secrets">
    ${data.hubReception?.policy ? html`<${HubReception} key=${name} name=${name} view=${data.hubReception} reload=${load} />` : null}
    ${data.secrets.length ? html`<ul class="agent-secrets-list">${data.secrets.map((s) => html`<li key=${s.name}>
        <span class="mono">${s.name}</span><span class="note">${s.state === "broken" ? sx("unreadable") : sx("savedAt", dateTimeText(s.savedAt))}</span>
        ${s.level && html`<strong>${s.level === "top_secret" ? "🔐" : "🔒"} ${sx(s.level)}</strong>
          <span class="note">${sx("fields")} · ${Object.keys(s.fields ?? {}).join(", ")} · ${sx(s.test?.state === "none" ? "noneYet" : s.test?.state ?? "noneYet")}</span>
          ${s.level === "top_secret" && html`<span class="note">${sx("used", s.usage?.count ?? 0)} ${s.usage?.command}</span>`}
          ${s.level === "top_secret" && !s.canLower ? html`<span class="note">${sx("saver")}</span>`
            : html`<button type="button" class="link-btn" onClick=${() => changeLevel(s)}>${s.level === "secret" ? sx("raise") : sx("allow", name)}</button>`}`}
        <button type="button" class="link-btn" onClick=${() => setDialog({ fixedName: s.name, current: s })}>${sx("replace")}</button>
        <button type="button" class="link-btn danger" onClick=${() => remove(s.name)}>${sx("deleteGo")}</button></li>`)}</ul>`
      : html`<p class="note">${sx("none")}</p>`}
    <button type="button" class="btn btn-sm" onClick=${() => setDialog({ fixedName: "" })}>${sx("add")}</button>
    <p class="note">${sx("note")}</p>
    ${data.hubSecrets?.length ? html`<section><h4>${sx("hubSecrets")}</h4>
      <ul class="agent-secrets-list">${data.hubSecrets.map(row => html`<li key=${row.segment + "/" + row.name}>
        <strong>${row.display}</strong><span class="mono">${row.reference}</span>
        <span class="note">${sx("savedAt", dateTimeText(row.savedAt))}</span>
        <button type="button" class="link-btn danger" onClick=${() => remove(row.reference, row)}>${sx("deleteGo")}</button>
      </li>`)}</ul></section>` : null}
    ${dialog ? html`<${SecretDialog} instance=${name} fixedName=${dialog.fixedName} current=${dialog.current} onClose=${() => setDialog(null)} onDone=${load} />` : null}
  </div>`;
}
