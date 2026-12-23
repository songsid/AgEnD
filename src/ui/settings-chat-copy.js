// M-5444: Settings → Preferences: keep recent chats on this device, or not, and delete what is here now. The host keeps the choice (by account and device);
// where it offers no copy (a guest, a temporary link, turned off for the Fleet) there is no row at all.
import { html, useEffect, useState } from "/assets/app-html.js";
import { t } from "/assets/app-i18n.js";
import { chatCopyChoice, chooseChatCopy, deleteChatCopyNow } from "./chat-copy-keep.js";

export function ChatCopyPref() {
  const [choice, setChoice] = useState(null), [busy, setBusy] = useState(false), [said, setSaid] = useState(""), [asked, setAsked] = useState(null);
  useEffect(() => { let live = true; void chatCopyChoice().then((c) => { if (live) setChoice(c); }); return () => { live = false; }; }, []);
  if (!choice?.offered || !globalThis.isSecureContext) return null;
  const change = async (on) => {
    setBusy(true); setSaid(""); setAsked(on);          // the switch stays where it was put while the server is asked
    const c = await chooseChatCopy(on);
    if (c) setChoice(c); else setSaid("notSaved");
    setAsked(null); setBusy(false);
  };
  const drop = async () => { setBusy(true); await deleteChatCopyNow(); setSaid("dropped"); setBusy(false); };
  const on = asked ?? choice.on;
  return html`<label class="check s-pref-preview s-pref-chat-copy"><span>${t("chatCopy.keep")}</span><input id="pref-chat-copy" class="s-ui-toggle" type="checkbox" checked=${on} disabled=${busy}
      onChange=${(e) => { const want = e.target.checked; void change(want); }} /><small>${t("chatCopy.keepHelp")}${choice.scope === "sign-in" ? ` ${t("chatCopy.signinOnly")} ${t("chatCopy.forEveryone")}` : ""}</small></label>
    ${on || said ? html`<div class="s-pref-chat-copy-now">${on ? html`<button type="button" id="chatCopyDrop" class="btn btn-sm" disabled=${busy} onClick=${() => void drop()}>${t("chatCopy.drop")}</button>` : null}
      <span class="note" role="status">${said ? t(`chatCopy.${said}`) : ""}</span></div>` : null}`;
}
