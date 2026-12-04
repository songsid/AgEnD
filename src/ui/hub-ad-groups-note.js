// S-299 (S-293 §4): one line wherever an AD group can be picked — the allowed list, a role assignment, a join code's group
// and AI apps' list. Its own namespace, so a tab that kept an older dictionary still has the words.
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";

register("hubAdGroupsNote", {
  en: { text: "Members of an AD group are managed in your organization’s directory, not here." },
  "zh-TW": { text: "AD 群組的成員由組織目錄維護，這裡不能改。" },
});
export const AdGroupsNote = () => html`<p class="note" data-ad-groups-note="1">${t("hubAdGroupsNote.text")}</p>`;
