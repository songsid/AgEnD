// M-5947: Fleet Settings → Hub, in the Hub connection card: whether shared agents are told that a one-to-one question comes
// from the Hub account that connected this Fleet. Off by default. Turning it on says what it does and doesn't prove, then
// goes through the ordinary confirmation; turning it off applies at once, also while the Hub can't be reached.
// Only on the Fleet's own dashboard, and only for a Hub that signs where a question came from: anything else draws nothing,
// except a switch that is already on, which can always be turned off. Its own words here (upgrade skew: an older dictionary still has them).
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { api, confirmedWrite } from "./settings-confirm.js";

register("hubRecognition", {
  en: {
    switch: "Let agents recognize the account that connected this Fleet",
    lead: "When you ask one of your shared agents a one-to-one question on the Hub's web page with this account, the agent is told that the account matches. What it may share stays the same.",
    hub: "Hub: {0}", hubAddress: "Hub address: {0}", account: "Account: {0}", accountId: "Account ID: {0}",
    askTitle: "Let agents recognize this account?", allow: "Turn on",
    notice: "The Hub says this is the account that connected this Fleet. Anyone else who can use this account or controls the Hub could also be taken for you. This doesn't grant administrator rights.",
    offline: "This Fleet isn't connected to the Hub now, so agents don't recognize the account.",
    hubOlder: "This Hub's version doesn't support this, so agents don't recognize the account.",
    pending: "Waiting for confirmation.",
    failed: "It wasn't changed. Try again.",
  },
  "zh-TW": {
    switch: "讓 Agent 辨認連接這個 Fleet 的帳號",
    lead: "你用這個帳號在 Hub 網頁向自己分享的 Agent 一對一提問時，Agent 會知道帳號相符。它能分享的內容不會改變。",
    hub: "Hub：{0}", hubAddress: "Hub 位址：{0}", account: "帳號：{0}", accountId: "帳號 ID：{0}",
    askTitle: "要讓 Agent 辨認這個帳號嗎？", allow: "開啟",
    notice: "Hub 表示這是連接這個 Fleet 的帳號。能使用這個帳號或控制 Hub 的其他人，也可能被當成你。開啟這個選項不會給予管理員權限。",
    offline: "這個 Fleet 目前沒有連接到 Hub，所以 Agent 不會辨認帳號。",
    hubOlder: "這個 Hub 的版本不支援這項功能，所以 Agent 不會辨認帳號。",
    pending: "等待確認中。",
    failed: "沒有變更，請再試一次。",
  },
});
const hr = (key, ...args) => t(`hubRecognition.${key}`, ...args);
const PATH = "/api/settings/hub/account-recognition";
const usable = (v) => !!v && typeof v.on === "boolean" && typeof v.binding === "string" && typeof v.account === "string" && !!v.hub;

/** `pairingKey`: what the card shows now; another Hub, or its link coming or going, is read again. */
export function HubAccountRecognition({ pairingKey = "" }) {
  const [state, setState] = useState(null), [busy, setBusy] = useState(false), [pending, setPending] = useState(false), [err, setErr] = useState("");
  const live = useRef(true), seq = useRef(0);
  const read = async () => {
    const mine = ++seq.current, r = await api(PATH).catch(() => null);
    if (live.current && mine === seq.current) setState(r && r.ok && usable(r.body) ? r.body : null);
  };
  useEffect(() => { live.current = true; void read(); return () => { live.current = false; }; }, [pairingKey]);
  if (!state || !state.on && !state.available) return null;
  // The note and the question name the same. A label for each: a name is the Hub's to choose, and can't pass for the address or the id.
  const pairing = [["hub", state.hub.name], ["hubAddress", state.hub.webOrigin], ["account", state.accountName], ["accountId", state.account]].filter(([, value]) => value).map(([key, value]) => hr(key, value));
  const change = async (on, box) => {
    if (busy) return;
    const shown = state; setErr("");
    if (on && !(await confirmDialog({ title: hr("askTitle"), message: `${hr("notice")}\n\n${pairing.join("\n")}`, confirmLabel: hr("allow") }))) { if (box) box.checked = false; return; }
    if (!live.current) return;
    setBusy(true);
    const r = await confirmedWrite(PATH, { method: "PUT", body: on ? { enabled: true, binding: shown.binding } : { enabled: false }, label: hr("switch"),
      onPending: () => { if (live.current) setPending(true); } }).catch(() => null);
    if (!live.current) return;
    setBusy(false); setPending(false);
    if (!r || !r.ok) { setErr(hr("failed")); if (box) box.checked = shown.on; }   // not changed: the switch shows what is saved
    await read();
  };
  return html`<div class="hub-update-consent hub-account-recognition">
    <label class="check hub-update-switch"><input class="s-ui-toggle" type="checkbox" role="switch" id="hubAccountRecognition"
      checked=${state.on} disabled=${busy} aria-describedby="hubAccountRecognition-note hubAccountRecognition-pairing"
      onChange=${(e) => { void change(e.target.checked, e.target); }} /><span>${hr("switch")}</span></label>
    <p class="note" id="hubAccountRecognition-note">${hr("lead")}</p>
    <p class="note hub-recognition-pairing" id="hubAccountRecognition-pairing">${pairing.map((line, i) => html`${i ? html`<br />` : null}${line}`)}</p>
    ${state.on && !state.available ? html`<p class="note" role="status">${hr(state.reason === "hub-older" ? "hubOlder" : "offline")}</p>` : null}
    ${pending ? html`<p class="note" role="status">${hr("pending")}</p>` : null}
    ${err ? html`<p class="err" role="alert">${err}</p>` : null}
  </div>`;
}
