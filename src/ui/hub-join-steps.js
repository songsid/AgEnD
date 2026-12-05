/**
 * Hub UX U2 (spec 1.2 / 2.6): the administrator's 「讓同仁加入」 card — three steps, each done from server state.
 * S-306 (Lumen, S-304 point 3): step 2 holds both ways to say who can connect — the allowed list, then the join codes
 * (the slot below) — and step 3 only the instructions. The slot keeps its id, so a link to it still lands on it.
 *
 * Slot contract (agreed with Ridge, hub-b2-mount-contract / hub-b2-create-gate):
 *   <div id="hubEnrolmentCodeSlot"> mounts `HubEnrolmentCode` from ./hub-enrolment-code.js, lazily, only when the session
 *   advertises "enrolment-code-v1" (an implementation capability, independent of the on/off switch) and the module exports
 *   `enrolmentCodeV1 === true`. A missing module, a failed import or a missing flag leaves the slot empty (upgrade skew).
 *   Props: { client, enabled, host, onChanged } — `enabled` = step 1 done (code creation needs only company join on; a live
 *   code then satisfies step 2), `host` = the display host of step 3's sentence, `onChanged()` after create/revoke so this
 *   card reads its steps again. Revoking stays the component's own (it lists retained codes even with creation off).
 */
import { html, useEffect, useState } from "/assets/app-html.js";
import { policyRows } from "./hub-policy-subjects.js";

import { register, t } from "/assets/app-i18n.js";
import { hubClient } from "./hub-client.js";
import { navigate } from "/assets/app-nav.js";
export const joinStepsV1 = true;
// S-294: this copy takes `admitted` (no read before admission) and `groupScope`. A tab's older copy ignores both, so
// hub-company-join.js mounts it only for the Hub administrator and gives anyone else its own card.
export const joinAdmissionV1 = true;
register("hubJoinSteps", {
  en: {
    // S-295: the step-3 slot beside a tab's older join-code copy that cannot hide the AD-group scope (same line as the card's).
    codesReload: "Reload this page to create join codes.",
    step3: "Tell members how to connect", sentence: "In AgEnD, open Settings → Hub, enter {0}, then sign in with the organization account.",
    // M-3190: 我分享的 Agent → My fleets — the same step, its address in a copyable chip under this line.
    pasteLead: "In AgEnD, open Settings → Hub, paste this address, then sign in with the organization account:",
    copy: "Copy these instructions", copied: "Copied", copyFailed: "Copy failed. Select the sentence and copy it.",
    step3Off: "Finish steps 1 and 2 first.", reading: "Checking the saved Hub settings…", readFailed: "Could not refresh the Hub settings. Try again.", retry: "Try again",
    title: "Let members connect Fleets", lead: "Three steps. Each one is checked against what the Hub has saved.", done: "Done",
    step1: "Let members connect Fleets with their organization account", step1Switch: "Allow organization-account Fleet connections",
    step2: "Who can connect a Fleet", step2Hint: "This step counts the allowed-list entries that allow connecting a Fleet; roles can allow it too.", step2CountAllOne: "1 allowed-list entry lets people connect a Fleet.", step2CountAll: "{0} allowed-list entries let people connect a Fleet.", step2CountOne: "1 of {0} allowed-list entries lets people connect a Fleet.", step2Count: "{0} of {1} allowed-list entries let people connect a Fleet.", step2CountNone: "No entries in the allowed list yet", step2CountPaused: "The allowed list is paused: its entries let no one connect a Fleet until it is turned back on.",
    step2Admin: "Hub administrators set who can connect a Fleet.", step2AdminCode: " A live join code you make below counts for this step.",
    step2Either: "Use the allowed list or a join code; either is enough.", step2CodeOnly: "Create a join code below; a live code completes this step.", step3CodeOnly: "Members who join with a join code need the code itself: send its own instructions from step 2 (its Copy button).", step2ByCode: "Done because a join code is live: anyone it covers can connect.",
    unsupported: "This directory can't list groups for permissions: that needs Active Directory over LDAPS. Check it under This Hub → Edit AD connection, or send individual invitations instead.", unsupportedNoEditor: "This directory can't list groups for permissions: that needs Active Directory over LDAPS. Send individual invitations instead.", repair: "The saved permissions need repair on the Group permissions page.",
    groupsPage: "Edit the allowed list", advanced: "Link with key fingerprint (Advanced)", advancedHint: "Only for a member who must check the key fingerprint by hand.",
    exceptions: "Individual invitations", otherWays: "Other ways",
    // S-305 (S-304 points 1–2): steps 2–3 while step 1 is off; step 3 names only the step still missing; turning step 1 off.
    paused: "Paused while step 1 is off: no one can connect a Fleet with an organization account, and join codes don't work.", step3Need2: "Finish step 2 first.",
    offConfirm: "Turn this off? Connection requests still in progress end, and join codes stop working until you turn it back on.", offYes: "Turn off", offNo: "Keep on",
    savedOn: "Saved: members can connect Fleets.", savedOff: "Saved: turned off. Join codes don't work until you turn it back on.",
  },
  "zh-TW": {
    codesReload: "重新整理這個頁面後才能建立加入碼。",
    step3: "告訴成員怎麼連接", sentence: "在 AgEnD 的「設定 → Hub」輸入 {0}，再用組織帳號登入。",
    pasteLead: "在 AgEnD 的「設定 → Hub」貼上這個位址，再用組織帳號登入：",
    copy: "複製這段說明", copied: "已複製", copyFailed: "複製失敗。請選取這段說明再複製。",
    step3Off: "請先完成步驟 1 和 2。", reading: "正在確認 Hub 已儲存的設定…", readFailed: "目前無法更新 Hub 設定，請再試一次。", retry: "再試一次",
    title: "讓成員連接 Fleet", lead: "三個步驟，每一步都依 Hub 已儲存的設定判斷是否完成。", done: "已完成",
    step1: "允許成員用組織帳號連接 Fleet", step1Switch: "允許以組織帳號連接 Fleet",
    step2: "誰可以連接 Fleet", step2Hint: "這一步看允許清單裡可以連接 Fleet 的項目；角色也可以允許連接。", step2CountAllOne: "允許清單有 1 個項目可以連接 Fleet。", step2CountAll: "允許清單有 {0} 個項目可以連接 Fleet。", step2CountOne: "允許清單有 {0} 個項目，其中 1 個可以連接 Fleet。", step2Count: "允許清單有 {1} 個項目，其中 {0} 個可以連接 Fleet。", step2CountNone: "允許清單還沒有項目", step2CountPaused: "允許清單已暫停：重新開啟之前，清單裡的項目都不能讓人連接 Fleet。",
    step2Admin: "誰可以連接 Fleet 由 Hub 管理員設定。", step2AdminCode: "你在下方建立的有效加入碼也算完成這一步。",
    step2Either: "用允許清單或加入碼，兩種都可以。", step2CodeOnly: "在下方建立加入碼；有一組有效的加入碼，這一步就算完成。", step3CodeOnly: "用加入碼連接的成員需要那組碼：請傳步驟 2 那組碼的說明（按那組碼的「複製」）。", step2ByCode: "這一步已完成，因為有一組有效的加入碼：加入碼涵蓋的人都可以連接。",
    unsupported: "這個目錄無法列出群組來設定權限：需要 Active Directory 並使用 LDAPS。請到「這個 Hub」分頁的「編輯 AD 連線」檢查，或改用個別邀請。", unsupportedNoEditor: "這個目錄無法列出群組來設定權限：需要 Active Directory 並使用 LDAPS。請改用個別邀請。", repair: "已儲存的權限需要在「群組權限」頁修復。",
    groupsPage: "編輯允許清單", advanced: "含金鑰指紋的連結（進階）", advancedHint: "只給需要自己核對金鑰指紋的成員。",
    exceptions: "個別邀請", otherWays: "其他方式",
    paused: "步驟 1 關閉時暫停：沒有人能用組織帳號連接 Fleet，加入碼也不能用。", step3Need2: "請先完成步驟 2。",
    offConfirm: "要關閉嗎？還在進行的連接要求會結束，加入碼也會失效，直到你重新開啟。", offYes: "關閉", offNo: "保持開啟",
    savedOn: "已儲存：成員可以連接 Fleet。", savedOff: "已儲存：已關閉。重新開啟之前，加入碼都不能用。",
  },
});
const sw = (key, ...args) => t(`hubJoinSteps.${key}`, ...args);
// S-299: step 2 counts the allowed list's saved entries (the server's); the list is edited on its own page.
// Done by a live join code alone with an empty list, the reason stands instead (S-296, Prism #4819 P3).
// Leader/Lumen: the count is about connecting — the entries that allow it (groupLetsJoin, as step2Done counts them), the total as context.
// Prism: a paused list's entries connect no one (step2Done agrees); a join code or an approval still can, as the hint says.
const entries = (rows, state) => { const n = rows.length, k = rows.filter(groupLetsJoin).length;
  return n === 0 ? sw("step2CountNone") : state === "suspended" ? sw("step2CountPaused") : k === n ? (n === 1 ? sw("step2CountAllOne") : sw("step2CountAll", n)) : k === 1 ? sw("step2CountOne", n) : sw("step2Count", k, n); };
/** The web origin as people see it (spec 1.2): no https://, no :443. */
/** S-296: This Hub → Edit AD connection exists only when the Hub offers the directory editor and this tab's client has it. */
export const directoryEditorOffered = (features, client) => Array.isArray(features) && features.includes("directory-editor-v1") && client?.directoryEditorV1 === true;
export function displayHost(webOrigin) {
  try { const u = new URL(String(webOrigin || "")); return u.protocol === "https:" ? u.host.replace(/:443$/, "") : ""; } catch { return ""; }
}
/** The one sentence colleagues need (step 3's), for this Hub. */
export const joinSentence = (webOrigin) => { const host = displayHost(webOrigin); return host ? sw("sentence", host) : ""; };
export const otherWaysLabel = () => sw("otherWays");
export const pasteLeadLabel = () => sw("pasteLead");
/** B2's join-code component in its slot, or nothing (see the contract above). */
// B2 ships the module; until then (and on a Hub that does not serve it) the import fails and the slot stays empty.
const CODE_MODULE = "./hub-enrolment-code.js";
const loadCode = () => import(/* @vite-ignore */ CODE_MODULE);
export function EnrolmentCodeSlot({ features = [], client = hubClient(), enabled = false, host = "", onChanged, load = loadCode, groupScope = true } = {}) {
  const offered = Array.isArray(features) && features.includes("enrolment-code-v1");
  const [Code, setCode] = useState(null), [stale, setStale] = useState(false);
  useEffect(() => {
    let live = true; setCode(null); setStale(false);
    if (offered) Promise.resolve().then(load).then(m => { if (!live || !m || m.enrolmentCodeV1 !== true || typeof m.HubEnrolmentCode !== "function") return;
      // S-295: an older copy offers the administrator's AD-group scope; for anyone else it is not mounted, and the slot says
      // why (step 2 points here), instead of staying empty.
      if (groupScope === true || m.enrolmentScopeGateV1 === true) setCode(() => m.HubEnrolmentCode); else setStale(true); }, () => {});
    return () => { live = false; };
  }, [offered, groupScope]);
  return html`<div id="hubEnrolmentCodeSlot">${offered && Code ? html`<${Code} client=${client} enabled=${enabled} host=${host} onChanged=${onChanged} groupScope=${groupScope} />`
    : offered && stale ? html`<p class="note" data-join-reload>${sw("codesReload")}</p>` : null}</div>`;
}
/** Step 3: the one sentence colleagues need and its copy button (only once steps 1 and 2 are done). `codes: false` (S-306):
 * the caller shows the join-code slot in step 2; the default keeps it here, as before. `codeOnly` (Lumen #4827): step 2
 * is done by a join code (byCode; roles or invitations may also let people in), so a line says members who use the code
 * need its own instructions (Prism: conditional, never "only"). */
export function JoinStep3({ webOrigin, step1 = false, step2 = false, features = [], client = hubClient(), onChanged, load, pending = false, groupScope = true, codes = true, codeOnly = false } = {}) {
  const host = displayHost(webOrigin), ready = step1 && step2 && !!host, [copied, setCopied] = useState(null);
  const copy = async () => { try { await navigator.clipboard.writeText(sw("sentence", host)); setCopied("copied"); } catch { setCopied("copyFailed"); } };
  return html`<li class=${ready ? "now" : ""} data-step="3"><div class="hub-step-body"><span><b>${sw("step3")}</b>
      ${ready ? html`<small class="note hub-join-sentence">${sw("sentence", host)}</small>${codeOnly === true ? html`<small class="note" role="status" data-step3-code-only="1">${sw("step3CodeOnly")}</small>` : null}` : html`<small class="note" id="hubJoinStep3Off">${sw(pending ? "reading" : !step1 ? "paused" : step2 && !host ? "step3Off" : "step3Need2")}</small>`}</span>
    <button type="button" class="btn btn-sm" disabled=${!ready} aria-describedby=${ready ? undefined : "hubJoinStep3Off"} onClick=${copy}>${copied === "copied" ? sw("copied") : sw("copy")}</button>
    ${copied === "copyFailed" ? html`<p class="note" role="alert">${sw("copyFailed")}</p>` : null}
    ${codes ? html`<${EnrolmentCodeSlot} features=${features} client=${client} enabled=${step1} host=${host} onChanged=${onChanged} groupScope=${groupScope} ...${load ? { load } : {}} />` : null}
  </div></li>`;
}

/** A group lets its members join: connect is allowed with at least one Fleet each. */
export const groupLetsJoin = (g) => !!g && Array.isArray(g.allow) && g.allow.includes("pair_fleet") && g.maxFleets >= 1;
/** Step 2 is done from saved state: the policy is on and a group lets members join — or a join code is live (B2). */
export function step2Done(policy, codes) {
  return !!policy && policy.state === "enabled" && policyRows(policy).some(groupLetsJoin) || Array.isArray(codes) && codes.some((c) => c && c.state === "live");
}

/**
 * The card (spec 1.2): first on Administration. Step 1 is the existing switch (its state and writes stay the caller's);
 * step 2 is done from the saved policy or a live join code, read here again whenever step 2 or B2's slot changes something;
 * step 3 waits for both. `groups`: the session offers group permissions (else step 2 cannot be edited here).
 */
/**
 * S-294: `admitted` — the caller may use this card (null: not known yet; false: refused): nothing of the Hub's is read before
 * true. `listElsewhere` — the caller manages joining but not the allowed list (step 2 is the administrator's; "pending" while
 * unknown). `groupScope` — a join code may be limited to an AD group (its picker reads the allowed list's group search: the
 * administrator's). The defaults are the card as it was.
 */
export function HubJoinCard({ view, busy = false, error = null, onToggle, onRetry, groups = false, listElsewhere = false, admitted = true, groupScope = true, features = [], client = hubClient(), webOrigin, children } = {}) {
  const [policy, setPolicy] = useState(null), [codes, setCodes] = useState(null), [tick, setTick] = useState(0);
  const [reading, setReading] = useState(true), [readError, setReadError] = useState(false);
  useEffect(() => {
    let live = true;
    const off = client.onSignedOut?.(() => { live = false; setPolicy(null); setCodes(null); setReading(false); setReadError(true); });
    setReading(admitted !== false); setReadError(false);
    if (admitted !== true) return () => { live = false; off?.(); };
    const read = async () => {
      let failed = false;
      // These also work with a retained client that has no shared read queue.
      for (const [enabled, method, save] of [[groups, "groupPolicy", setPolicy], [true, "enrolmentCodes", setCodes]]) {
        if (!live) return;
        if (!enabled || typeof client[method] !== "function") continue;
        let r; try { r = await client[method](); } catch { r = { ok: false }; }
        if (!live) return;
        if (r?.ok) save(method === "groupPolicy" ? r.policy : Array.isArray(r.codes) ? r.codes : null);
        else { failed = true; if (r?.code !== "backpressure" && r?.timedOut !== true) save(null); }
      }
      if (live) { setReadError(failed); setReading(false); }
    };
    void read();
    return () => { live = false; off?.(); };
  }, [client, groups, tick, admitted]);
  const changed = () => setTick((n) => n + 1);
  // S-305: turning step 1 off asks first (it ends requests in progress); a finished write says what was saved.
  const [askOff, setAskOff] = useState(false), [want, setWant] = useState(null), [saved, setSaved] = useState(null);
  useEffect(() => { if (want !== null && !busy && view && view.enabled === want && !error) { setSaved(want); setWant(null); } else if (error) setWant(null); }, [busy, view, error, want]);
  const write = (on) => { setAskOff(false); setSaved(null); setWant(on); onToggle?.(on); };
  const toggle = (on) => { if (on) write(true); else { setSaved(null); setAskOff(true); } };
  // Prism #4826: while step 1 is off a live code connects no one, so it neither completes step 2 nor gets the reason line.
  const s1 = !!view && view.enabled === true, s2 = step2Done(policy, s1 ? codes : null);
  // S-296: done by a live join code alone (no saved row lets anyone connect): the reason replaces step 2's empty-list line.
  const byCode = s2 && !(policy && policy.state === "enabled" && policyRows(policy).some(groupLetsJoin));
  const origin = webOrigin || (typeof location !== "undefined" ? location.origin : "");
  const mark = (done) => done ? html` <span class="tag ok">${sw("done")}</span>` : null;
  return html`<section class="card hub-company-join hub-join-card" data-entry="let-colleagues-join"><h3>${sw("title")}</h3>
    <p class="note">${sw("lead")}</p>
    ${error ? html`<p class="err" role="alert">${error}${onRetry ? html` <button type="button" class="btn btn-sm btn-ghost" onClick=${onRetry}>${sw("retry")}</button>` : null}</p>` : null}
    ${reading || readError ? html`<div class="hub-join-read-status"><p class="note" role="status" aria-busy=${reading}>${sw(reading ? "reading" : "readFailed")}</p>
      ${readError ? html`<button type="button" class="btn" onClick=${changed}>${sw("retry")}</button>` : null}</div>` : null}
    <ol class="hub-steps hub-join-steps">
      <li class=${s1 ? "done" : "now"} data-step="1"><div class="hub-step-body"><span><b>${sw("step1")}${mark(s1)}</b></span>
        ${view ? html`<label class="check"><input type="checkbox" role="switch" class="s-ui-toggle" checked=${view.enabled && !askOff} disabled=${busy || !!error || askOff} onChange=${(e) => toggle(e.target.checked)} /><span>${sw("step1Switch")}</span></label>` : null}
        ${askOff ? html`<div class="hub-join-off-confirm" role="alertdialog" aria-labelledby="hubJoinOffAsk"><p class="note" id="hubJoinOffAsk">${sw("offConfirm")}</p>
          <div class="field-row"><button type="button" class="btn btn-sm btn-danger" disabled=${busy} onClick=${() => write(false)}>${sw("offYes")}</button>
          <button type="button" class="btn btn-sm" onClick=${() => setAskOff(false)}>${sw("offNo")}</button></div></div>` : null}
        ${saved !== null && view && view.enabled === saved ? html`<p class="note" role="status" data-step1-saved=${saved ? "on" : "off"}>${sw(saved ? "savedOn" : "savedOff")}</p>` : null}</div></li>
      <li class=${s2 ? "done" : s1 ? "now" : ""} data-step="2"><div class="hub-step-body"><span><b>${sw("step2")}${mark(s2)}</b><small class="note">${listElsewhere === true ? html`${sw("step2Admin")}${s1 || !view ? sw("step2AdminCode") : ""}` : features.includes("enrolment-code-v1") && admitted === true && (s1 || !view) ? groups ? sw("step2Either") : s1 ? sw("step2CodeOnly") : sw("step2Hint") : sw("step2Hint")}</small>${byCode ? html`<small class="note" role="status" data-step2-by-code="1">${sw("step2ByCode")}</small>` : null}${view && !s1 ? html`<small class="note" data-step2-paused="1">${sw("paused")}</small>` : null}</span>
        ${groups ? html`${policy && !(byCode && !policyRows(policy).length) ? html`<p class="note" data-step2-count=${String(policyRows(policy).length)}>${entries(policyRows(policy), policy.state)}</p>` : null}
          <div class="field-row hub-join-groups-link"><a class="btn btn-sm" href="/ui/hub/admin?view=allowed-list"
            onClick=${(e) => { e.preventDefault(); navigate("/ui/hub/admin?view=allowed-list"); }}>${sw("groupsPage")}</a></div>`
          : listElsewhere === true ? null : html`<p class="note" role="status">${sw(listElsewhere === "pending" ? "reading" : directoryEditorOffered(features, client) ? "unsupported" : "unsupportedNoEditor")}</p>`}
        ${/* S-306: the second way — join codes, created only while step 1 is on (never gated by step 2). */ ""}
        <${EnrolmentCodeSlot} features=${admitted === true ? features : []} client=${client} enabled=${s1} host=${displayHost(origin)} onChanged=${changed} groupScope=${groupScope} /></div></li>
      <${JoinStep3} webOrigin=${origin} step1=${s1} step2=${s2} features=${admitted === true ? features : []} client=${client} onChanged=${changed} pending=${!view || reading || readError} groupScope=${groupScope} codes=${false} codeOnly=${byCode} />
    </ol>
    ${view && view.enabled && view.companyLink ? html`<details class="s-ui-disclosure hub-join-advanced"><summary>${sw("advanced")}</summary><div class="s-disclosure-body"><p class="note">${sw("advancedHint")}</p>
      <label class="field"><span>${sw("advanced")}</span><textarea rows="4" readonly value=${view.companyLink} /></label></div></details>` : null}
    ${children}
  </section>`;
}

