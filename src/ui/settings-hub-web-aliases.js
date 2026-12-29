// M-4300, M-5838: fleet Settings → Hub → the Hub's other addresses, for this computer's host owner (the server's gate decides,
// and a refusal hides the cards). Internal addresses never ask for an email code. Each external address has a switch, "Require
// email verification", on for a new one; it needs Hub email. Every change prepares and commits both lists at
// once, and the server checks them again. Own lazy module with its own words. Shared components: card, field, btn, note, err, Skeleton.
import { html, useEffect, useState } from "/assets/app-html.js";
import { Skeleton } from "/assets/ui-states.js";
import { register, t } from "/assets/app-i18n.js";
import { api } from "./settings-confirm.js";
import { typedOrigin, shownAddress } from "./settings-hub-web-address.js";

register("hubWebAliases", {
  en: {
    internal: "Internal addresses", own: "Hub address",
    internalHint: "Names people use inside your organization, such as an office name or an office proxy. The Hub never asks for an email code here. Don't list an address that can be reached from the internet.",
    external: "External addresses",
    preview: "Preview address (optional)", savePreview: "Save",
    previewPlaceholder: "https://preview.example.org",
    previewHint: "Where HTML previews load from for people who open this address. It needs HTML previews on this Hub turned on. Use only a hostname you control. It receives the preview files. Route a separate HTTPS hostname to the Hub's preview port and keep the Host header. Leave it blank and previews are off at this address.",
    previewTaken: "That hostname is already used by a Hub address or another preview address. A preview address needs a hostname of its own.",
    externalHint: "Addresses that can be reached from the internet, such as a Cloudflare hostname. List only a hostname that serves this Hub alone, on every path. Links the Hub makes keep using the Hub address.",
    hostHeader: "In your tunnel or proxy, don't change the Host header (httpHostHeader in cloudflared). If it's changed to the Hub address, the Hub can't tell that a visitor comes from outside.",
    ownOutside: "If people outside open the Hub address itself through Cloudflare, they can't get in while any of these switches is on. First make an office name the Hub address, then list the Cloudflare hostname here.",
    onlyProxy: "Email verification works only when visitors come through a tunnel or web proxy that uses this address. Forwarding a router port straight to the Hub bypasses it.",
    verify: "Require email verification", verifyHint: "A new browser must first enter a code sent to the person's organization email. Then the sign-in page appears.",
    noEmail: "Set up Hub email first: open the Hub, then Administration → This Hub → Email. Without it, the Hub can't send codes.",
    stopped: "Turn on Run this Hub first, so AgEnD can check the Hub's email.",
    addOff: "Email verification will be off for {0} until Hub email is set up.", addOffButton: "Add without email verification",
    askOn: "Turn on email verification for {0}? Everyone who uses this address needs a code and has to sign in again.",
    askOff: "Turn off email verification for {0}? Anyone on the internet can then open its sign-in page.",
    turnOn: "Turn on", turnOff: "Turn off", cancel: "Cancel",
    none: "None.", add: "Add", remove: "Remove", placeholder: "hub.example.org", placeholderInternal: "hub.office.example", label: "Address to add",
    limit: "Up to {0} addresses.",
    saved: "Saved. The Hub's pages restart in a few seconds, and connected Fleets reconnect on their own.",
    e_invalid: "That isn't an https address. Enter one like hub.example.org.",
    e_duplicate: "That address is already in the list.",
    e_hub_address: "That's already the Hub address.",
    e_member_address: "That's the Fleet connection address. Use a hostname that serves the Hub's pages.",
    e_preview_address: "That's the Hub's own preview address. Use a hostname that serves the Hub's pages.",
    e_too_many: "This list holds up to {0} addresses. Remove one first.",
    e_other_list: "That address is already in the other list. Remove it there first.",
    e_changed: "The Hub's settings changed in the meantime. Try again.",
    e_unavailable: "That didn't save. Try again.",
  },
  "zh-TW": {
    internal: "內部位址", own: "Hub 位址",
    internalHint: "組織內部使用的名稱，例如辦公室的主機名稱或反向代理。在這些位址，Hub 不會要求電子郵件驗證碼。請不要列出從網際網路可以連到的位址。",
    external: "外部位址",
    preview: "預覽位址（選填）", savePreview: "儲存",
    previewPlaceholder: "https://preview.example.org",
    previewHint: "從這個位址進來的人，HTML 預覽會從這裡載入。需要先開啟「這個 Hub 的 HTML 預覽」。請只使用自己管理的主機名稱。預覽檔案會傳到那裡。請把另一個 HTTPS 主機名稱指到 Hub 的預覽連接埠，並保留 Host 標頭。留空時，這個位址不提供預覽。",
    previewTaken: "這個主機名稱已經用在 Hub 的位址或另一個預覽位址。預覽位址需要自己專用的主機名稱。",
    externalHint: "從網際網路可以連到的位址，例如 Cloudflare 主機名稱。只能列出專門給這個 Hub 用、每個路徑都指向這個 Hub 的主機名稱。Hub 產生的連結仍使用 Hub 位址。",
    hostHeader: "請不要在通道或反向代理中更改 Host 標頭（cloudflared 的 httpHostHeader）。如果改成 Hub 位址，Hub 就無法分辨訪客來自外部。",
    ownOutside: "如果外部的人是經由 Cloudflare 開啟 Hub 位址本身，只要這裡有任何開關開啟，他們就無法進入。請先把 Hub 位址改成組織內部的名稱，再把 Cloudflare 主機名稱加到這裡。",
    onlyProxy: "只有訪客經由使用這個位址的通道或反向代理連進來時，電子郵件驗證才有效。如果把路由器的連接埠直接轉發到 Hub，就會繞過驗證。",
    verify: "需要電子郵件驗證", verifyHint: "新的瀏覽器必須先輸入寄到組織信箱的驗證碼，才會出現一般的登入畫面。",
    noEmail: "請先設定 Hub 的電子郵件：開啟 Hub，前往「管理 → 這個 Hub → 電子郵件」。沒有設定時，Hub 無法寄送驗證碼。",
    stopped: "請先開啟「執行這個 Hub」，AgEnD 才能檢查 Hub 的電子郵件設定。",
    addOff: "在設定好 Hub 的電子郵件之前，{0} 不會要求電子郵件驗證。", addOffButton: "新增，暫不要求電子郵件驗證",
    askOn: "要為 {0} 開啟電子郵件驗證嗎？使用這個位址的每個人都需要驗證碼，並重新登入。",
    askOff: "要為 {0} 關閉電子郵件驗證嗎？關閉後，網際網路上的任何人都能開啟它的登入頁面。",
    turnOn: "開啟", turnOff: "關閉", cancel: "取消",
    none: "沒有。", add: "新增", remove: "移除", placeholder: "hub.example.org", placeholderInternal: "hub.office.example", label: "要新增的位址",
    limit: "最多 {0} 個位址。",
    saved: "已儲存。Hub 的頁面會在幾秒內重新啟動，已連接的 Fleet 會自動重新連接。",
    e_invalid: "這不是 https 位址。請輸入像 hub.example.org 這樣的位址。",
    e_duplicate: "清單裡已經有這個位址。",
    e_hub_address: "這已經是 Hub 位址。",
    e_member_address: "這是 Fleet 連接位址。請改用提供 Hub 頁面的主機名稱。",
    e_preview_address: "這是 Hub 自己的預覽位址。請改用提供 Hub 頁面的主機名稱。",
    e_too_many: "這份清單最多 {0} 個位址。請先移除一個。",
    e_other_list: "另一份清單裡已經有這個位址。請先從那裡移除。",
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
  return { read: () => call(""), prepare: (addresses) => call("/prepare", { addresses }), commit: (ref) => call("/commit", { ref }) };
}

/** A refusal's words: the list's own problem, a change meanwhile, or anything else. */
export function aliasError(r, max) {
  if (r.code === "invalid") {
    if (r.problem === "duplicate") return copy("e_duplicate");
    if (r.problem === "hub-address") return copy("e_hub_address");
    if (r.problem === "member-address") return copy("e_member_address");
    if (r.problem === "preview-host") return copy("previewTaken");
    if (r.problem === "preview-address") return copy("e_preview_address");
    if (r.problem === "other-list") return copy("e_other_list");
    if (r.problem === "no-email") return copy("noEmail");
    if (r.problem === "stopped") return copy("stopped");
    if (r.problem === "choice") return copy("e_changed");
    if (r.problem === "too-many") return copy("e_too_many", max);
    return copy("e_invalid");
  }
  if (r.code === "stale" || r.code === "busy" || r.code === "expired") return copy("e_changed");
  return copy("e_unavailable");
}

/** Save both lists. The answer is `{ ok }`, or a refusal in words. */
export async function saveHubAddresses(client, next, max = 4, edit) {
  // Only the edited row owns its preview. A stale switch or Needs you action must never put back a cleared host.
  const p = await client.prepare({ external: next.external.map(({ origin, verify, preview }) => ({ origin, verify, ...(origin === edit?.origin ? { preview } : {}) })), internal: [...next.internal] });
  if (p.ok && edit) {
    const before = p.summary?.from?.external?.find(row => row.origin === edit.origin);
    if (!before || before.verify !== edit.verify || (before.preview || "") !== (edit.preview || "")) return { ok: false, code: "stale", text: copy("e_changed") };
  }
  const c = p.ok ? await client.commit(p.ref) : p;
  return c.ok ? { ok: true, addresses: c.summary?.to } : { ok: false, code: c.code, problem: c.problem, text: aliasError(c, max) };
}
/** Needs you → "Keep it off": the choice is recorded for that address and nothing else changes. */
export async function keepVerificationOff(origin, client = createWebAliasesClient()) {
  const view = await client.read();
  if (!view.ok || !Array.isArray(view.external)) return { ok: false, text: copy("e_unavailable") };
  if (!view.external.some((x) => x.origin === origin && x.verify === "unset")) return { ok: true };
  const result = await saveHubAddresses(client, { ...view, external: view.external.map((x) => x.origin === origin ? { ...x, verify: "off" } : x) }, view.max);
  return result.ok ? { ok: true } : result;
}

function AddAddress({ busy, onAdd, example = "placeholder" }) {
  const [typed, setTyped] = useState("");
  const submit = async (e) => { e?.preventDefault?.(); if (await onAdd(typed)) setTyped(""); };
  return html`<form class="hub-address-add" onSubmit=${submit}>
    <div class="field"><input type="text" inputmode="url" autocomplete="off" spellcheck=${false} aria-label=${copy("label")} placeholder=${copy(example)}
      value=${typed} disabled=${busy} onInput=${(e) => setTyped(e.currentTarget.value)} /></div>
    <button type="submit" class="btn" disabled=${busy || !typed.trim()}>${copy("add")}</button></form>`;
}

function PreviewAddress({ row, busy, onSave, onEdit }) {
  const saved = row.preview || "";
  const [value, setValue] = useState(saved);
  const [invalid, setInvalid] = useState(false);
  const submit = (event) => {
    event.preventDefault();
    const text = value.trim();
    if (text && !/^(?:https:\/\/)?[^\s/?#@\\]+\/?$/i.test(text)) return setInvalid(true);
    const preview = text ? typedOrigin(text) : "";
    if (preview === null) return setInvalid(true);
    if (preview === saved) return setValue(saved);
    return onSave(preview);
  };
  return html`<form class="hub-address-add hub-preview-address" onSubmit=${submit}>
    <label class="field"><span>${copy("preview")}</span>
      <input type="text" inputmode="url" autocomplete="off" spellcheck=${false}
        aria-label=${copy("preview") + " " + shownAddress(row.origin)} placeholder=${copy("previewPlaceholder")}
        value=${value} disabled=${busy} onInput=${e => { setValue(e.currentTarget.value); setInvalid(false); onEdit(); }} /></label>
    <button class="btn" type="submit" disabled=${busy || value.trim() === saved}>${copy("savePreview")}</button>
    ${invalid ? html`<small class="err" role="alert">${copy("e_invalid")}</small>` : null}
    <small class="note">${copy("previewHint")}</small>
  </form>`;
}

export function HubWebAliasesSettings({ client: given = null } = {}) {
  const [client] = useState(() => given || createWebAliasesClient());
  const [view, setView] = useState(undefined);     // undefined: reading; null: not offered; else { webOrigin, external, internal, email, max }
  const [busy, setBusy] = useState(false), [said, setSaid] = useState(null);   // { list, error } or { list, saved }
  const [ask, setAsk] = useState(null);            // { origin, to: "on" | "off" }, or { origin, add: true } without Hub email
  const read = () => client.read().then((r) => setView(r.ok && Array.isArray(r.external) && Array.isArray(r.internal) ? r : r.code === "denied" || r.code === "host_session_required" || r.code === "not_found" ? null : { failed: true }));
  useEffect(() => { read(); }, []);
  if (view === null) return null;
  const card = (list, body) => html`<section class="card hub-web-aliases" data-section=${list === "external" ? "hub-aliases" : "hub-internal-addresses"}><h3>${copy(list)}</h3><p class="note">${copy(`${list}Hint`)}</p>${body}</section>`;
  if (view === undefined) return card("external", html`<${Skeleton} variant="rows" lines=${2} />`);
  if (view.failed) return card("external", html`<p class="err" role="alert">${copy("e_unavailable")}</p>`);
  const max = Number.isSafeInteger(view.max) ? view.max : 4;
  const save = async (list, change, edit) => {
    const origin = edit?.origin;
    const next = { external: view.external, internal: view.internal, ...change };
    setBusy(true); setSaid(null); setAsk(null);
    const r = await saveHubAddresses(client, next, max, edit);
    setBusy(false);
    if (r.ok) { setView({ ...view, ...(r.addresses || next) }); setSaid({ list, origin, saved: true }); return true; }
    setSaid({ list, origin, error: r.text });
    if (r.code !== "invalid" || ["no-email", "stopped", "choice"].includes(r.problem)) client.read().then((v) => { if (v.ok && Array.isArray(v.external)) setView(v); });
    return false;
  };
  const typedOr = (list, typed) => { const origin = typedOrigin(typed); if (!origin) setSaid({ list, error: copy("e_invalid") }); return origin; };
  const addExternal = async (typed) => {
    const origin = typedOr("external", typed);
    if (!origin) return false;
    if (view.email === "ready") return save("external", { external: [...view.external, { origin, verify: "on" }] });
    // Without Hub email the address can only start with its switch off, and that takes a choice of its own.
    setSaid(null); setAsk({ origin, add: true });
    return false;
  };
  const addInternal = async (typed) => { const origin = typedOr("internal", typed); return origin ? save("internal", { internal: [...view.internal, origin] }) : false; };
  const answer = (list, origin) => said?.list !== list || said.origin !== origin ? null : said.error ? html`<p class="err" role="alert">${said.error}</p>` : html`<p class="note" role="status">${copy("saved")}</p>`;
  const remove = (list, origin, change) => html`<button type="button" class="btn" disabled=${busy} aria-label=${`${copy("remove")} ${shownAddress(origin)}`} onClick=${() => save(list, change)}>${copy("remove")}</button>`;
  const why = view.email === "ready" ? null : copy(view.email === "no-email" ? "noEmail" : "stopped");
  const turn = (origin, verify) => save("external", { external: view.external.map((x) => x.origin === origin ? { ...x, verify } : x) });
  const askBox = (text, yes, act) => html`<div class="hub-verify-ask" role="group" aria-label=${text}><p>${text}</p><div class="hub-verify-buttons">
    <button type="button" class="btn btn-primary" disabled=${busy} onClick=${act}>${yes}</button><button type="button" class="btn" disabled=${busy} onClick=${() => setAsk(null)}>${copy("cancel")}</button></div></div>`;
  const switchOf = ({ origin, verify }) => {
    const on = verify === "on", id = `hub-verify-${origin.replace(/[^a-z0-9]/gi, "-")}`;
    return html`<label class="check"><input class="s-ui-toggle" type="checkbox" role="switch" checked=${on} disabled=${busy || !on && !!why} aria-describedby=${id}
        onChange=${(e) => { e.currentTarget.checked = on; setSaid(null); setAsk({ origin, to: on ? "off" : "on" }); }} /><span>${copy("verify")}</span></label>
      <small class="note" id=${id}>${!on && why ? why : copy("verifyHint")}</small>
      ${ask?.origin === origin && ask.to ? askBox(copy(ask.to === "on" ? "askOn" : "askOff", shownAddress(origin)), copy(ask.to === "on" ? "turnOn" : "turnOff"), () => turn(origin, ask.to)) : null}`;
  };
  return html`${card("internal", html`<ul class="hub-alias-list"><li><code>${shownAddress(view.webOrigin)}</code><span class="note">${copy("own")}</span></li>
      ${view.internal.map((a) => html`<li key=${a}><code>${shownAddress(a)}</code>${remove("internal", a, { internal: view.internal.filter((x) => x !== a) })}</li>`)}</ul>
    ${view.internal.length < max ? html`<${AddAddress} busy=${busy} onAdd=${addInternal} example="placeholderInternal" />` : null}
    <small class="note">${copy("limit", max)}</small>${answer("internal")}`)}
  ${card("external", html`${view.external.length ? html`<ul class="hub-alias-list">${view.external.map((x) => html`<li key=${x.origin} class="hub-external"><div class="hub-external-head"><code>${shownAddress(x.origin)}</code>
        ${remove("external", x.origin, { external: view.external.filter((y) => y.origin !== x.origin) })}</div>${switchOf(x)}
        <${PreviewAddress} key=${x.preview || ""} row=${x} busy=${busy}
          onEdit=${() => setSaid(null)} onSave=${preview => save("external", { external: view.external.map(y => y === x ? { ...y, preview } : y) }, x)} />
        ${answer("external", x.origin)}</li>`)}</ul>` : html`<p class="note">${copy("none")}</p>`}
    ${view.external.length < max ? html`<${AddAddress} busy=${busy || !!ask?.add && view.email === "no-email"} onAdd=${addExternal} />` : null}
    ${ask?.add ? view.email === "no-email" ? askBox(copy("addOff", shownAddress(ask.origin)), copy("addOffButton"), () => save("external", { external: [...view.external, { origin: ask.origin, verify: "unset" }] })) : html`<p class="note" role="status">${why}</p>` : null}
    <small class="note">${copy("limit", max)}</small>${answer("external")}
    <p class="note">${copy("ownOutside")}</p><p class="note">${copy("hostHeader")}</p><p class="note">${copy("onlyProxy")}</p>`)}`;
}
