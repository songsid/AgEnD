// M-4300: fleet Settings → Hub → "Also accept these addresses" (hub.webAliases), for this computer's host owner (the
// server's gate decides; a refusal hides the card). The Hub's pages and sign-in also work at each listed address — for
// example a Cloudflare or reverse-proxy hostname for this Hub; links keep using the Hub address. Add and Remove each
// prepare and commit the whole list at once (the server re-checks it). Own lazy module with its own words.
// Shared components: card, field, btn, note, err, Skeleton.
import { html, useEffect, useState } from "/assets/app-html.js";
import { Skeleton } from "/assets/ui-states.js";
import { register, t } from "/assets/app-i18n.js";
import { api } from "./settings-confirm.js";
import { typedOrigin, shownAddress } from "./settings-hub-web-address.js";

register("hubWebAliases", {
  en: {
    title: "Also accept these addresses",
    hint: "The Hub's pages and sign-in also work at these addresses. List only a hostname that serves this Hub alone, on every path (for example a Cloudflare or reverse-proxy hostname for this Hub). Links the Hub makes keep using the Hub address.",
    none: "None.", add: "Add", remove: "Remove", placeholder: "hub.example.org", label: "Address to add",
    limit: "Up to {0} other addresses.",
    saved: "Saved. The Hub's pages restart in a few seconds, and connected Fleets reconnect on their own.",
    e_invalid: "That isn't an https address. Enter one like hub.example.org.",
    e_duplicate: "That address is already in the list.",
    e_hub_address: "That's already the Hub address.",
    e_member_address: "That's the Fleet connection address. Use a hostname that serves the Hub's pages.",
    e_preview_address: "That's the Hub's own preview address. Use a hostname that serves the Hub's pages.",
    e_too_many: "This Hub accepts up to {0} other addresses. Remove one first.",
    e_changed: "The Hub's settings changed in the meantime. Try again.",
    e_unavailable: "That didn't save. Try again.",
  },
  "zh-TW": {
    title: "也接受這些位址",
    hint: "Hub 的頁面和登入也能在這些位址使用。只能列出專門給這個 Hub 用、每個路徑都指向這個 Hub 的主機名稱（例如這個 Hub 專用的 Cloudflare 或反向代理主機名稱）。Hub 產生的連結仍使用 Hub 位址。",
    none: "沒有。", add: "新增", remove: "移除", placeholder: "hub.example.org", label: "要新增的位址",
    limit: "最多 {0} 個其他位址。",
    saved: "已儲存。Hub 的頁面會在幾秒內重新啟動，已連接的 Fleet 會自動重新連接。",
    e_invalid: "這不是 https 位址。請輸入像 hub.example.org 這樣的位址。",
    e_duplicate: "清單裡已經有這個位址。",
    e_hub_address: "這已經是 Hub 位址。",
    e_member_address: "這是 Fleet 連接位址。請改用提供 Hub 頁面的主機名稱。",
    e_preview_address: "這是 Hub 自己的預覽位址。請改用提供 Hub 頁面的主機名稱。",
    e_too_many: "這個 Hub 最多接受 {0} 個其他位址。請先移除一個。",
    e_changed: "Hub 的設定在這段期間有變動。請再試一次。",
    e_unavailable: "沒有儲存成功。請再試一次。",
  },
});
const copy = (k, ...v) => t(`hubWebAliases.${k}`, ...v);
const PREFIX = "/api/settings/hub/web-aliases";

export function createWebAliasesClient() {
  const call = async (action, body) => {
    try {
      const r = await api(PREFIX + action, { credentials: "same-origin", cache: "no-store", ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
      if (r.ok && r.body?.ok) return r.body;
      // The fixed link doesn't pass this route yet (#5023 passes the other host cards): its 404 hides the card there.
      const code = r.status === 404 && r.body?.code === undefined ? "not_found" : r.body?.code || "unavailable";
      return { ok: false, code, ...(typeof r.body?.problem === "string" ? { problem: r.body.problem } : {}) };
    } catch { return { ok: false, code: "unavailable" }; }
  };
  return { read: () => call(""), prepare: (aliases) => call("/prepare", { aliases }), commit: (ref) => call("/commit", { ref }) };
}

/** A refusal's words: the list's own problem, a change meanwhile, or anything else. */
export function aliasError(r, max) {
  if (r.code === "invalid") {
    if (r.problem === "duplicate") return copy("e_duplicate");
    if (r.problem === "hub-address") return copy("e_hub_address");
    if (r.problem === "member-address") return copy("e_member_address");
    if (r.problem === "preview-address") return copy("e_preview_address");
    if (r.problem === "too-many") return copy("e_too_many", max);
    return copy("e_invalid");
  }
  if (r.code === "stale" || r.code === "busy" || r.code === "expired") return copy("e_changed");
  return copy("e_unavailable");
}

export function HubWebAliasesSettings({ client: given = null } = {}) {
  const [client] = useState(() => given || createWebAliasesClient());
  const [view, setView] = useState(undefined);     // undefined: reading; null: not offered; else { webOrigin, aliases, max }
  const [typed, setTyped] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const read = () => client.read().then((r) => setView(r.ok && Array.isArray(r.aliases) ? r : r.code === "denied" || r.code === "host_session_required" || r.code === "not_found" ? null : { failed: true }));
  useEffect(() => { read(); }, []);
  if (view === null) return null;
  const head = html`<h3>${copy("title")}</h3><p class="note">${copy("hint")}</p>`;
  if (view === undefined) return html`<section class="card hub-web-aliases" data-section="hub-aliases">${head}<${Skeleton} variant="rows" lines=${2} /></section>`;
  if (view.failed) return html`<section class="card hub-web-aliases" data-section="hub-aliases">${head}<p class="err" role="alert">${copy("e_unavailable")}</p></section>`;
  const max = Number.isSafeInteger(view.max) ? view.max : 4;
  const save = async (aliases) => {
    setBusy(true); setError(""); setSaved(false);
    const p = await client.prepare(aliases);
    const c = p.ok ? await client.commit(p.ref) : p;
    setBusy(false);
    if (!c.ok) { setError(aliasError(c, max)); return false; }
    setSaved(true); setView({ ...view, aliases: [...aliases] });
    return true;
  };
  const add = async (e) => {
    e?.preventDefault?.();
    const origin = typedOrigin(typed);
    if (!origin) { setError(copy("e_invalid")); return; }
    if (await save([...view.aliases, origin])) setTyped("");
  };
  return html`<section class="card hub-web-aliases" data-section="hub-aliases">${head}
    ${view.aliases.length ? html`<ul class="hub-alias-list">${view.aliases.map((a) => html`<li><code>${shownAddress(a)}</code>
      <button type="button" class="btn" disabled=${busy} onClick=${() => save(view.aliases.filter((x) => x !== a))}>${copy("remove")}</button></li>`)}</ul>`
      : html`<p class="note">${copy("none")}</p>`}
    ${view.aliases.length < max ? html`<form class="s-row" onSubmit=${add}>
      <input class="field" type="text" inputmode="url" autocomplete="off" spellcheck=${false} aria-label=${copy("label")} placeholder=${copy("placeholder")}
        value=${typed} disabled=${busy} onInput=${(e) => setTyped(e.currentTarget.value)} />
      <button type="submit" class="btn" disabled=${busy || !typed.trim()}>${copy("add")}</button></form>` : null}
    <small class="note">${copy("limit", max)}</small>
    ${error ? html`<p class="err" role="alert">${error}</p>` : null}
    ${saved ? html`<p class="note" role="status">${copy("saved")}</p>` : null}
  </section>`;
}
