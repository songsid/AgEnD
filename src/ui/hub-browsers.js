// M-5838 (#6110): the browsers registered with a code from the organization email. A person's own under Settings, everyone's under
// Administration → This Hub, and the sign-in page's line that says which account this browser belongs to.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { clockFormat } from "/assets/clock-text.js";

register("hubBrowsers", {
  en: {
    title: "Registered browsers", lead: "Browsers you confirmed with a code from your organization email at an external address. One you don't use for 90 days is removed.",
    adminLead: "Browsers people confirmed with a code from their organization email at an external address. One nobody uses for 90 days is removed.",
    none: "You have no registered browsers.", noneAdmin: "No browser is registered yet.", noMatch: "No registered browser matches.",
    this: "This browser", unknown: "Unknown browser", on: "{0} on {1}", times: "Registered {0} · Last used {1}",
    search: "Search registered browsers", placeholder: "Name or address", more: "Showing the {0} most recently used. Search to find others.",
    remove: "Remove", removeOf: "Remove {0}", ask: "Remove “{0}”?", note: "It's signed out right away. To come back, it needs a new code.", noteThis: "This is the browser you're using. You'll be signed out right away, and it needs a new code to come back.",
    removed: "“{0}” was removed.", removeFailed: "The browser couldn't be removed. Try again.", failed: "Couldn't load the registered browsers.",
    codes: "Codes that weren't sent", codesNote: "Since the Hub last started.", noCodes: "None.", names: "Requests with a name that matches no account: {0}", full: "Very many codes were requested, and a limit was full at {0}. Some people may have been asked to try again later.",
    "no-address": "This account has no organization email.", limit: "This account reached the limit of 20 codes a day.", directory: "The organization directory didn't answer.", email: "The email couldn't be sent. Check the Email card.",
    registeredFor: "This browser is registered for {0}.", other: "Use another account",
  },
  "zh-TW": {
    title: "已登記的瀏覽器", lead: "你在外部位址用組織信箱的驗證碼確認過的瀏覽器。超過 90 天沒使用就會移除。",
    adminLead: "大家在外部位址用組織信箱的驗證碼確認過的瀏覽器。超過 90 天沒使用就會移除。",
    none: "你沒有已登記的瀏覽器。", noneAdmin: "目前沒有已登記的瀏覽器。", noMatch: "沒有符合的瀏覽器。",
    this: "這個瀏覽器", unknown: "不明的瀏覽器", on: "{1} 上的 {0}", times: "登記於 {0} · 上次使用 {1}",
    search: "搜尋已登記的瀏覽器", placeholder: "姓名或位址", more: "只顯示最近使用的 {0} 個。請用搜尋找其他瀏覽器。",
    remove: "移除", removeOf: "移除「{0}」", ask: "要移除「{0}」嗎？", note: "它會立即登出。再次進入時需要新的驗證碼。", noteThis: "這是你正在使用的瀏覽器。你會立即登出，再次進入時需要新的驗證碼。",
    removed: "已移除「{0}」。", removeFailed: "無法移除這個瀏覽器，請再試一次。", failed: "無法載入已登記的瀏覽器。",
    codes: "沒有寄出的驗證碼", codesNote: "從 Hub 上次啟動後開始計算。", noCodes: "沒有。", names: "名稱不符合任何帳號的次數：{0}", full: "有大量的驗證碼要求，在 {0} 達到上限。有些人可能會看到「請稍後再試」。",
    "no-address": "這個帳號沒有組織信箱。", limit: "這個帳號已達到每天 20 次驗證碼的上限。", directory: "組織目錄沒有回應。", email: "郵件無法寄出。請檢查「電子郵件」卡片。",
    registeredFor: "這個瀏覽器已登記給 {0}。", other: "使用其他帳號",
  },
});
const hb = (key, ...args) => t(`hubBrowsers.${key}`, ...args);
const day = (ms) => clockFormat({ year: "numeric", month: "short", day: "numeric" }).format(new Date(ms));
const moment = (ms) => clockFormat({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const host = (origin) => String(origin).replace(/^https:\/\//, "");
const browserText = (name) => { const [browser, system] = String(name || "").split(" on "); return system ? hb("on", browser, system) : browser || hb("unknown"); };
/** "name · address" or two dates: the line may break between the parts, never inside one. */
const Parts = ({ text }) => html`<div class="note hub-parts">${text.split(" · ").map((part, i) => html`${i ? " " : null}<span key=${i}>${part}</span>`)}</div>`;
const REASONS = new Set(["no-address", "limit", "directory", "email"]);

export function RegisteredBrowsers({ client, scope, admin = false }) {
  const [read, setRead] = useState(null), [busy, setBusy] = useState(""), [said, setSaid] = useState(""), [typed, setTyped] = useState(""), newest = useRef(0), asked = useRef("");
  const load = async (q = asked.current) => {
    asked.current = q;
    const mine = ++newest.current, r = await Promise.resolve(admin ? client.allBrowsers(scope, q) : client.myBrowsers(scope)).catch(() => ({ ok: false }));
    if (mine === newest.current) setRead((old) => (r.ok || !old?.ok ? r : old));
  };
  useEffect(() => { void load(""); return () => { newest.current++; }; }, [client, scope, admin]);
  if (!read) return html`<section class="card"><${Skeleton} variant="rows" lines=${3} /></section>`;
  if (!read.ok) return html`<${ErrorState} message=${hb("failed")} onRetry=${() => load()} />`;
  const remove = async (row) => {
    const name = browserText(row.browser);
    if (busy || !await confirmDialog({ title: hb("ask", name), message: [admin ? `${row.name} · ${host(row.address)}` : host(row.address), hb(row.current ? "noteThis" : "note")].join("\n\n"), confirmLabel: hb("remove"), danger: true })) return;
    setBusy(row.id); setSaid("");
    const r = await Promise.resolve(client.removeBrowser(scope, row.id, admin)).catch(() => ({ ok: false }));
    if (r.ok && row.current) { location.reload(); return; }
    setSaid(r.ok || r.status === 404 ? hb("removed", name) : hb("removeFailed"));
    await load(); setBusy("");
  };
  const rows = read.browsers.map((row) => { const name = browserText(row.browser); return html`<li class="os-row" key=${row.id}><div class="os-what"><strong>${name}</strong>${row.current ? html` <span class="s-scope">${hb("this")}</span>` : null}
      <${Parts} text=${`${admin ? `${row.name}${row.login && row.login !== row.name ? ` (${row.login})` : ""} · ` : ""}${host(row.address)}`} /><${Parts} text=${hb("times", day(row.registeredAt), day(row.usedAt))} /></div>
    <button type="button" class="btn danger" disabled=${!!busy} aria-label=${hb("removeOf", name)} onClick=${() => remove(row)}>${hb("remove")}</button></li>`; });
  return html`<section class="card" id="hub-browsers" data-browsers=${admin ? "all" : "mine"}>${admin ? html`<h3>${hb("title")}</h3>` : null}<p class="note">${hb(admin ? "adminLead" : "lead")}</p>
    ${admin && (rows.length || asked.current) ? html`<form role="search" onSubmit=${(e) => { e.preventDefault(); void load(typed.trim()); }}>
      <div class="hub-browsers-find"><div class="field"><input type="search" maxlength="64" aria-label=${hb("search")} placeholder=${hb("placeholder")} value=${typed} onInput=${(e) => { setTyped(e.currentTarget.value); if (!e.currentTarget.value) void load(""); }} /></div>
      <button type="submit" class="btn">${t("app.search")}</button></div></form>` : null}
    ${rows.length ? html`<ul class="os-rows">${rows}</ul>` : html`<${Empty} icon="view" title=${hb(!admin ? "none" : asked.current ? "noMatch" : "noneAdmin")} />`}
    ${read.more ? html`<p class="note">${hb("more", rows.length)}</p>` : null}<p role="status">${said}</p>
    ${admin ? html`<h4>${hb("codes")}</h4><p class="note">${hb("codesNote")}</p>${read.failed?.length ? html`<ul class="os-rows">${read.failed.map((f, i) => html`<li class="os-row" key=${i}><div class="os-what"><strong>${f.login || host(f.address)}</strong>
        <div class="note">${REASONS.has(f.reason) ? hb(f.reason) : hb("email")}</div><${Parts} text=${`${moment(f.at)}${f.login ? ` · ${host(f.address)}` : ""}`} /></div></li>`)}</ul>` : html`<p>${hb("noCodes")}</p>`}
      ${read.unknownNames ? html`<p class="note">${hb("names", read.unknownNames)}</p>` : null}${read.limitsFullAt ? html`<p class="note">${hb("full", moment(read.limitsFullAt))}</p>` : null}` : null}
  </section>`;
}

/** The sign-in page at an external address with email verification: only this account can sign in from here. A plain form, so
 *  the gate's own page follows it. */
export function BrowserAccount({ known = "" }) {
  const [login, setLogin] = useState(known);
  useEffect(() => {
    if (known) return undefined;
    let live = true;
    void fetch("/hub/v1/session", { credentials: "same-origin", cache: "no-store" }).then((r) => r.json()).then((s) => { if (live && typeof s?.device?.login === "string") setLogin(s.device.login); }, () => {});
    return () => { live = false; };
  }, []);
  return login ? html`<form class="hub-signin-browser" method="post" action="/hub/device/forget"><span>${hb("registeredFor", login)}</span> <button type="submit" class="btn btn-sm">${hb("other")}</button></form>` : null;
}
