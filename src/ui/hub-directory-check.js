import { personLink } from "./hub-person.js";
/**
 * M-4143: Administration → Manage — ask the organization directory about one person now (POST /hub/v1/admin/people/check).
 * The Hub keeps each person's directory answer and re-checks everyone every 12 hours; this is for someone who left or was
 * disabled in the directory today. Found no longer eligible: the Hub ends their sessions at once. Admins only; audited.
 */
import { html, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { PeopleSearch } from "./hub-subject-picker.js";
import { PersonPermissions } from "./hub-person-permissions.js";

register("hubDirectoryCheck", {
  en: {
    title: "Check a person with the directory",
    lead: "Use when someone left or was disabled in the directory; otherwise the Hub re-checks everyone every 12 hours.",
    check: "Check with directory now", checking: "Checking…",
    eligible: "{0} can still use the Hub.",
    ended: "{0} can no longer use the Hub and has been signed out.",
    notSignedIn: "{0} can no longer use the Hub; they weren’t signed in.",
    unavailable: "The directory didn’t answer. Nothing changed; try again later.",
    busy: "The directory is busy. Try again in a moment.",
    denied: "Only an administrator can do this.",
    failed: "Couldn’t check. Try again.",
  },
  "zh-TW": {
    title: "向組織目錄確認人員",
    lead: "有人離職或在組織目錄被停用時使用；平常 Hub 每 12 小時會自動重新確認所有人。",
    check: "立即向組織目錄確認", checking: "確認中…",
    eligible: "{0} 仍可使用 Hub。",
    ended: "{0} 已不能使用 Hub，已將其登出。",
    notSignedIn: "{0} 已不能使用 Hub；目前沒有登入。",
    unavailable: "組織目錄沒有回應，沒有任何變更，請稍後再試。",
    busy: "組織目錄忙碌中，請稍後再試。",
    denied: "只有管理員可以執行這項操作。",
    failed: "無法確認，請再試一次。",
  },
});
const td = (key, ...a) => t(`hubDirectoryCheck.${key}`, ...a);
const nameOf = (p) => p?.displayName || p?.login || "";
const refusal = (r) => r?.status === 401 || r?.status === 403 ? td("denied") : r?.status === 429 ? td("busy")
  : r?.status === 503 ? td("unavailable") : td("failed");

/** The card. `client.checkPersonWithDirectory(person)` takes "realm/objectId". People come from `client.searchKnownPeople(q)`:
 * the Hub's own people (anyone who has signed in), not the directory search, which leaves out people it has disabled or removed. */
export function HubDirectoryCheckCard({ client, personPerms = false }) {
  const [picked, setPicked] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState(null);
  const [searchKey, setSearchKey] = useState(0);   // a pick clears the search: the person is shown once, below
  const epoch = useRef(0);
  const pick = (row) => { if (!row?.person) return; epoch.current++; setBusy(false); setPicked(row); setMsg(null); setSearchKey((n) => n + 1); };
  const check = async () => {
    if (!picked || busy) return;
    const mine = ++epoch.current, who = nameOf(picked);
    setBusy(true); setMsg(null);
    let r; try { r = await client.checkPersonWithDirectory(`${picked.person.realm}/${picked.person.objectId}`); } catch { r = { ok: false }; }
    if (mine !== epoch.current) return;
    setBusy(false);
    if (r && r.ok !== false && typeof r.eligible === "boolean")
      setMsg({ ok: true, text: r.eligible ? td("eligible", who) : td(r.sessionsEnded > 0 ? "ended" : "notSignedIn", who), eligible: r.eligible });
    else setMsg({ ok: false, text: refusal(r) });
  };
  return html`<section class="card hub-directory-check" id="hub-admin-directory-check"><h3>${td("title")}</h3>
    <p class="note">${td("lead")}</p>
    <${PeopleSearch} key=${searchKey} id="hubDirectoryCheckPerson" search=${(_kind, q) => client.searchKnownPeople(q)} disabled=${busy} onPick=${pick} />
    ${/* Name above, button below: a long button never squeezes the name on a phone. */ ""}
    ${picked ? html`<div class="hub-directory-check-person" data-picked="1"><p><strong>${personLink(picked.person, nameOf(picked))}</strong>
        ${picked.login && picked.login !== nameOf(picked) ? html` <small class="note"><code>${picked.login}</code></small>` : null}</p>
      <button type="button" class="btn btn-sm btn-primary hub-directory-check-go" disabled=${busy} onClick=${check}>${td(busy ? "checking" : "check")}</button></div>` : null}
    ${/* The answer in body text (not the muted hint style): "can no longer use the Hub" is news, not a hint. */ ""}
    ${msg ? html`<p class=${msg.ok ? "hub-directory-check-result" : "err"} role=${msg.ok ? "status" : "alert"} data-result=${msg.ok ? (msg.eligible ? "eligible" : "not-eligible") : "error"}>${msg.text}</p>` : null}
    ${/* S-300: read only, loaded on pick (no directory check needed; leader D1). Older Hub: no route, no section. */ ""}
    ${picked && typeof client.personPermissions === "function" && personPerms ? html`<${PersonPermissions} key=${`${picked.person.realm}/${picked.person.objectId}`} client=${client} person=${`${picked.person.realm}/${picked.person.objectId}`} />` : null}
  </section>`;
}
