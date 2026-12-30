import { html, useEffect, useState } from "/assets/app-html.js";
import { lang, register, t } from "/assets/app-i18n.js";
import { Skeleton } from "/assets/ui-states.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { dateTimeText } from "/assets/clock-text.js";
import { everyShown } from "/assets/idle-work.js";
import { he } from "./hub-email-strings.js";

register("hubEmailLanguage", {
  en: {
    senderName: "Sender display name", label: "Notification email language", follow: "Follow each person's Hub language (default)",
    "zh-TW": "Always Traditional Chinese", en: "Always English",
    gated: "Email verification at external addresses needs this. If you turn it off, new browsers can't get in there.",
    gatedAsk: "Turn off Hub email?", gatedOff: "Turn off",
  },
  "zh-TW": {
    senderName: "寄件者顯示名稱", label: "電子郵件通知語言", follow: "跟隨每個人的 Hub 語言（預設）",
    "zh-TW": "一律使用繁體中文", en: "一律使用英文",
    gated: "外部位址的電子郵件驗證需要這項設定。關閉後，新的瀏覽器無法從那裡進入。",
    gatedAsk: "要關閉 Hub 的電子郵件嗎？", gatedOff: "關閉",
  },
});

function useEmailSettings(client, scope, admin) {
  const [saved, setSaved] = useState(undefined);
  const [form, setForm] = useState(null);
  useEffect(() => {
    let active = true;
    setSaved(undefined);
    setForm(null);
    const read = admin ? client.emailAdmin(scope) : client.emailPreferences(scope);
    void read.then(result => {
      if (!active) return;
      setSaved(result.ok ? result : null);
      setForm(result.ok ? { ...result, password: "" } : null);
    });
    return () => { active = false; };
  }, [client, scope, admin]);
  return { saved, setSaved, form, setForm };
}

function EmailActivity({ activity }) {
  const time = at => html`<time datetime=${new Date(at).toISOString()}>${dateTimeText(at)}</time>`;
  const empty = he("noneRecorded"), failure = activity.lastFailure;
  const number = new Intl.NumberFormat(lang() === "zh-TW" ? "zh-TW" : "en-US");
  return html`<section aria-labelledby="hub-email-activity-title">
    <h4 id="hub-email-activity-title">${he("activity")}</h4>
    <dl class="hub-ov-kv">
      <div><dt>${he("lastSent")}</dt><dd>${activity.lastSentAt == null ? empty : time(activity.lastSentAt)}</dd></div>
      <div><dt>${he("lastFailure")}</dt><dd>${failure ? html`${time(failure.at)} ${he(`reason_${failure.reason}`)}` : empty}</dd></div>
    </dl>
    <h5>${he("sent7")}</h5>
    <dl class="hub-ov-kv">
      ${["mention", "direct", "answer", "test"].map(kind => html`<div key=${kind}>
        <dt>${he(kind === "test" ? "testEmails" : kind)}</dt><dd>${number.format(activity.sentLast7Days[kind] ?? 0)}</dd>
      </div>`)}
    </dl>
  </section>`;
}

export function HubEmailAdmin({ client, scope }) {
  const { saved, setSaved, form, setForm } = useEmailSettings(client, scope, true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  if (saved === undefined) return html`<${Skeleton} variant="rows" lines=${4} />`;
  if (!saved || !form) return html`<p role="alert">${he("unavailable")}</p>`;
  const set = (key, value) => { setForm({ ...form, [key]: value }); setFeedback(null); };
  const fields = ["enabled", "host", "port", "security", "user", "sender", "senderName", "language"];
  const changed = fields.some(key => form[key] !== saved[key]) || !!form.password;
  const save = async e => {
    e.preventDefault();
    if (busy || !changed) return;
    // M-5838: at an external address with email verification, turning this off locks new browsers out.
    if (saved.deviceGates && saved.enabled && !form.enabled && !await confirmDialog({ title: t("hubEmailLanguage.gatedAsk"), message: t("hubEmailLanguage.gated"), confirmLabel: t("hubEmailLanguage.gatedOff"), danger: true })) return;
    setBusy(true);
    const value = Object.fromEntries(fields.map(key => [key, key === "port" ? Number(form[key]) : typeof form[key] === "string" ? form[key].trim() : form[key]]));
    const result = await client.saveEmailAdmin(scope, { ...value, ...(form.password ? { password: form.password } : {}) });
    if (result.ok) { setSaved(result); setForm({ ...result, password: "" }); }
    setFeedback({ ok: result.ok, text: he(result.ok ? "saved" : "failed") });
    setBusy(false);
  };
  const test = async () => {
    if (busy || changed) return;
    setBusy(true);
    const result = await client.testEmailAdmin(scope);
    setFeedback({ ok: result.ok, text: he(result.ok ? "sent" : result.reason ? `reason_${result.reason}` : "sendFailed") });
    const refreshed = await client.emailAdmin(scope);
    if (refreshed.ok) setSaved(refreshed);
    setBusy(false);
  };
  const input = (key, type = "text", opts = {}) => html`<label class="field"><span>${opts.label ?? he(key)}</span>
    <input id=${`hub-email-${key}`} type=${type} value=${form[key]} disabled=${busy}
      maxlength=${opts.maxLength} min=${opts.min} max=${opts.max} autocomplete=${opts.autocomplete ?? "off"} placeholder=${opts.placeholder}
      required=${opts.required} onInput=${e => set(key, e.currentTarget.value)} /></label>`;
  return html`<section class="card" id="hub-admin-email">
    <h3>${he("title")}</h3>
    <form data-unsaved=${String(changed || busy)} onSubmit=${save}>
      <label class="s-hang-row"><input type="checkbox" role="switch" checked=${form.enabled} disabled=${busy} onChange=${e => set("enabled", e.currentTarget.checked)} /><span>${he("enabled")}</span></label>
      ${saved.deviceGates ? html`<p class="note">${t("hubEmailLanguage.gated")}</p>` : null}
      <label class="field"><span>${t("hubEmailLanguage.label")}</span>
        <select id="hub-email-language" value=${form.language ?? "follow"} disabled=${busy} onChange=${e => set("language", e.currentTarget.value)}>
          ${["follow", "zh-TW", "en"].map(value => html`<option key=${value} value=${value}>${t(`hubEmailLanguage.${value}`)}</option>`)}
        </select>
      </label>
      <div class="grid2">
        ${input("host", "text", { required: form.enabled })}
        ${input("port", "number", { min: 1, max: 65535, required: true })}
        <label class="field"><span>${he("security")}</span><select value=${form.security} disabled=${busy} onChange=${e => set("security", e.currentTarget.value)}>
          ${["starttls", "required", "tls", "none"].map(key => html`<option key=${key} value=${key}>${he(key)}</option>`)}</select></label>
        ${input("sender", "email", { required: form.enabled })}
        ${input("senderName", "text", { label: t("hubEmailLanguage.senderName"), maxLength: 120, placeholder: saved.defaultSenderName })}
        ${input("user")}
        ${input("password", "password", { autocomplete: "new-password", placeholder: saved.hasPassword ? he("savedPassword") : "" })}
      </div>
      <p class="note">${he("testHint")}</p>
      ${saved.skipped ? html`<p class="note">${he("skipped", saved.skipped)}</p>` : null}
      ${feedback ? html`<p role=${feedback.ok ? "status" : "alert"} class=${feedback.ok ? "note" : "err"}>${feedback.text}</p>` : null}
      <div class="row">
        <button class="btn btn-primary" type="submit" disabled=${busy || !changed}>${he("save")}</button>
        <button class="btn" type="button" disabled=${busy || changed || !saved.host || !saved.sender} onClick=${test}>${he("test")}</button>
      </div>
    </form>
    ${saved.activity ? html`<${EmailActivity} activity=${saved.activity} />` : null}
  </section>`;
}

export function HubEmailPreferences({ client, scope }) {
  const { saved, setSaved, form, setForm } = useEmailSettings(client, scope, false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  if (saved === undefined) return html`<${Skeleton} variant="rows" lines=${4} />`;
  if (!saved || !form) return html`<p role="alert">${he("unavailable")}</p>`;
  const fields = ["enabled", "mention", "direct", "answer"];
  const changed = fields.some(key => form[key] !== saved[key]);
  const save = async e => {
    e.preventDefault();
    if (busy || !changed) return;
    setBusy(true);
    const result = await client.saveEmailPreferences(scope, { ...Object.fromEntries(fields.map(key => [key, !!form[key]])), lang: lang() });
    if (result.ok) { setSaved(result); setForm(result); }
    setFeedback({ ok: result.ok, text: he(result.ok ? "saved" : "failed") });
    setBusy(false);
  };
  return html`<section class="card" id="hub-email-preferences"><form data-unsaved=${String(changed || busy)} onSubmit=${save}>
    <p>${he("hint")}</p><p class="note">${he("privacy")}</p>
    ${fields.map(key => html`<label key=${key} class="s-hang-row">
      <input type="checkbox" role="switch" checked=${form[key]} disabled=${busy || key !== "enabled" && !form.enabled}
        onChange=${e => { setForm({ ...form, [key]: e.currentTarget.checked }); setFeedback(null); }} /><span>${he(key)}</span></label>`)}
    ${feedback ? html`<p role=${feedback.ok ? "status" : "alert"} class=${feedback.ok ? "note" : "err"}>${feedback.text}</p>` : null}
    <button class="btn btn-primary" type="submit" disabled=${busy || !changed}>${he("save")}</button>
  </form></section>`;
}

export function HubEmailNotice({ client, scope }) {
  const [failure, setFailure] = useState(null);
  useEffect(() => {
    let active = true;
    const load = async () => {
      const result = await client.emailAdmin(scope);
      if (active) setFailure(result.ok ? result.failure ?? null : null);
    };
    void load();
    const stop = everyShown(load, 30_000);
    return () => { active = false; stop(); };
  }, [client, scope]);
  return failure ? html`<section class="card"><h3>${he("failure")}</h3>
    <p>${he(`reason_${failure.reason}`)} <time dateTime=${new Date(failure.at).toISOString()}>${dateTimeText(failure.at)}</time></p>
    <a href="/ui/hub/admin?view=email">${he("title")}</a></section>` : null;
}
