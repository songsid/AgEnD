import { HubPilotTrustSettings } from "./hub-pilot-trust.js";
/** Single connection card. Projections only; existing company, membership and exact pairing routes own every effect. */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { Skeleton, ErrorState } from "/assets/ui-states.js";
import { register, t } from "/assets/app-i18n.js";
import { api, confirmedWrite } from "./settings-confirm.js";
import * as legacy from "./settings-hub-membership.js";
import { j1 } from "./hub-join-one-strings.js";
import { joinError } from "./hub-company-join-strings.js";
import { refusalCode, refusalMessage } from "./settings-hub-join-refusal.js";
import { clockMessage } from "./settings-hub-join-clock.js";
import { LinkRefusal, linkKind } from "./settings-link-gate.js";
register("hubConnection", {
  en: {
    rights: "Whether you can share agents or chat depends on what your Hub administrator allows; the Hub's home page shows yours.",
    title: "Hub connection", unconnected: "Not connected", connected: "Connected", paused: "Paused", connecting: "Connecting…", attention: "Connection needs attention",
    external: "External addresses", emailCode: "A new browser needs a code sent to your organization email before sign-in.",
    externalHint: "Use one of these when you are outside your organization's network.",
    hub: "Hub", fleet: "Fleet", thisFleet: "This Fleet", open: "Open Hub", pause: "Pause connection", resume: "Resume connection",
    verifyFirst: "Over the fixed public link, only a verified administrator can connect this Fleet to a Hub or let agents recognize its account.",
    connectedHint: "This Fleet can use the Hub. Connecting does not share any agent: other people can see and ask one only after you share it.",
    pausedHint: "New Hub work and answer delivery are stopped. The saved connection and existing conversations are kept.",
    pauseLine: "Pause: this Fleet gets no new Hub questions and sends no answers until you resume. The connection and what you share are kept.",
    removeLine: "Remove: ends the connection, stops sharing your agents there, and clears this Hub from this page. It can't be undone: to come back, connect and share your agents again.",
    clearLine: "Remove: clears this Hub from this page. To come back, connect and share your agents again.",
    revokeLine: "Revoke: ends the connection and stops sharing your agents there, but keeps this Hub on this page so you can reconnect. Sharing doesn't come back by itself: share your agents again.",
    revokeAsk: "Revoke the connection to {0}? Every agent you share there is withdrawn.",
    connectingHint: "The connection is saved. Waiting for the Hub link before reporting Connected.",
    restarting: "Hub restarting", restartingHint: "The Hub is restarting to update to v{0}. This Fleet reconnects by itself, usually within a minute or two.",
    advanced: "Connect with a pairing code (Advanced)", manualHint: "Use this for a Hub with a pairing code. The main sign-in flow enables membership when it succeeds.",
    enabled: "Allow this Fleet to use a Hub", pair: "Connect with pairing code", settings: "Connection settings", disconnect: "Revoke connection",
    pausedSettings: "Resume the connection to use its existing connection settings or revoke it.",
    pending: "Waiting for your confirmation…", review: "Go to the confirm card", retry: "Check again",
    failed: "The connection settings could not be verified. Check again before making another change.", unavailable: "Connection settings could not be read. Check again.",
    roomHistoryLabel: "Let agents read Hub room history",
    roomHistoryHint: "Agents can read earlier text messages in the group rooms they belong to. When answering a question in a room, only that room.",
    roomHistoryFailed: "Couldn't save. Try again.",
  },
  "zh-TW": {
    rights: "連接後能不能分享 Agent、和 Agent 聊天，由 Hub 管理員設定；Hub 首頁會顯示你目前的權限。",
    title: "Hub 連接", unconnected: "尚未連接", connected: "已連接", paused: "已暫停", connecting: "正在連接…", attention: "連接需要處理",
    external: "外部位址", emailCode: "新瀏覽器登入前，需要先輸入寄到組織信箱的驗證碼。",
    externalHint: "不在組織內部網路時，請用這裡的位址開啟 Hub。",
    hub: "Hub", fleet: "Fleet", thisFleet: "這個 Fleet", open: "開啟 Hub", pause: "暫停連接", resume: "恢復連接",
    verifyFirst: "透過固定連結時，只有已驗證的管理員能把這個 Fleet 連接到 Hub，或讓 Agent 辨認它的帳號。",
    connectedHint: "這個 Fleet 已可使用 Hub。連接不會自動分享 Agent：要你自己分享之後，其他人才看得到、才能提問。",
    pausedHint: "已停止新的 Hub 工作與回答傳送；連接資料和既有對話仍保留。",
    pauseLine: "暫停：恢復之前，這個 Fleet 不會收到 Hub 的新提問，也不會傳送回答。連接和分享設定都會保留。",
    removeLine: "移除：結束連接，停止在那裡分享你的 Agent，並從這個頁面清除這個 Hub。無法復原：要再使用，需要重新連接並重新分享 Agent。",
    clearLine: "移除：從這個頁面清除這個 Hub。要再使用，需要重新連接並重新分享 Agent。",
    revokeLine: "撤銷：結束連接，並停止在那裡分享你的 Agent，但這個頁面會保留這個 Hub，方便重新連接。分享不會自動恢復，需要重新分享 Agent。",
    revokeAsk: "要撤銷與 {0} 的連接嗎？你在那裡分享的 Agent 都會撤回。",
    connectingHint: "連接資料已儲存，正在等待與 Hub 的網路連線；尚未顯示為已連接。",
    restarting: "Hub 重新啟動中", restartingHint: "Hub 正在更新到 v{0}，重新啟動中。這個 Fleet 會自動重新連接，通常一兩分鐘內完成。",
    advanced: "使用配對碼連接（進階）", manualHint: "供使用配對碼的 Hub 使用。上方登入流程成功後會自動啟用成員功能。",
    enabled: "允許這個 Fleet 使用 Hub", pair: "以配對碼連接", settings: "連接設定", disconnect: "撤銷連接",
    pausedSettings: "恢復連接後，可使用既有連接設定或撤銷連接。",
    pending: "等待你的確認…", review: "前往確認卡", retry: "再次檢查",
    failed: "無法確認連接設定。請再次檢查，再嘗試其他變更。", unavailable: "無法讀取連接設定，請再次檢查。",
    roomHistoryLabel: "允許 Agent 讀取 Hub 房間歷史",
    roomHistoryHint: "Agent 可以讀取自己所在群組房間較早的文字訊息。回答房間裡的提問時，只能讀那個房間。",
    roomHistoryFailed: "無法儲存，請再試一次。",
  },
});
const hc = (key, ...args) => t(`hubConnection.${key}`, ...args), path = "/api/settings/hub/membership";
const states = new Set(["unpaired", "pending", "paired", "held"]);
const endpoint = value => { try { const u = new URL(value); return u.protocol === "https:" && u.origin === value; } catch { return false; } };
const validPairing = p => !!p && states.has(p.state) && (p.state === "unpaired" || p.state === "held" && typeof p.hold === "string"
  || p.state === "pending" && endpoint(p.memberOrigin) && /^[a-f0-9]{64}$/i.test(p.fingerprint?.digest || "") && Number.isFinite(p.expiresAt)
  || p.state === "paired" && endpoint(p.hub?.memberOrigin) && endpoint(p.hub?.webOrigin) && /^[a-f0-9]{64}$/i.test(p.hub?.fingerprint?.digest || "") && ["online", "offline"].includes(p.link));
/** M-3887 S3: the Hub said it restarts for an update; shown while this Fleet's link is down, until its time has passed. */
const hubRestart = p => { const r = p?.hubRestart; return r && typeof r.version === "string" && /^[0-9A-Za-z.+-]{1,64}$/.test(r.version) && Number.isFinite(r.expectedBy) && r.expectedBy > Date.now() ? r : null; };
const hubLink = value => { try { const u = new URL(value); return u.protocol === "https:" && u.origin === value ? u.origin + "/ui/hub" : null; } catch { return null; } };
function externalLinks(rows) {
  const links = Array.isArray(rows) ? rows.filter(row => typeof row?.emailVerification === "boolean" && hubLink(row.origin)) : [];
  if (!links.length) return null;
  return html`<div class="field hub-external-links"><span>${hc("external")}</span>
    ${links.map(({ origin, emailVerification }) => html`<div class="field-row" key=${origin}>
      <div class="field"><strong>${origin}</strong>${emailVerification ? html`<small class="note">${hc("emailCode")}</small>` : null}</div>
      <a class="btn" href=${hubLink(origin)} aria-label=${hc("open") + " " + origin} target="_blank" rel="noopener noreferrer">${hc("open")}</a>
    </div>`)}
    <small class="note">${hc("externalHint")}</small>
  </div>`;
}

function ModuleLoadFailure() {
  return html`<${ErrorState} retryLabel=${t("app.reloadPage")} onRetry=${() => location.reload()} />`;
}

export function HubRoomHistorySettings() {
  const [enabled, setEnabled] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(false), [pending, setPending] = useState(false), live = useRef(true);
  const endpointPath = "/api/settings/hub/room-history";
  const read = async () => { const r = await api(endpointPath); if (live.current && r.ok && typeof r.body?.enabled === "boolean") setEnabled(r.body.enabled); };
  useEffect(() => { live.current = true; read().catch(() => {}); return () => { live.current = false; }; }, []);
  const change = async value => {
    if (busy) return; setBusy(true); setError(false); setPending(false);
    try {
      const r = await confirmedWrite(endpointPath, { method: "PUT", body: { enabled: value }, resendable: true, label: hc("roomHistoryLabel"), onPending: () => { if (live.current) setPending(true); } });
      if (!live.current) return;
      if (!r.ok) { setError(true); return; }
      await read();
    } catch { if (live.current) setError(true); }
    finally { if (live.current) { setBusy(false); setPending(false); } }
  };
  if (enabled === null) return null;
  return html`<div class="form hub-room-history-setting"><label class="check"><input id="hubRoomHistory" class="s-ui-toggle" type="checkbox" role="switch" checked=${enabled} disabled=${busy} onChange=${e => change(e.target.checked)} /><span>${hc("roomHistoryLabel")}</span></label>
    <p class="note">${hc("roomHistoryHint")}</p>${pending ? html`<p class="note" role="status">${hc("pending")}</p>` : null}
    ${error ? html`<p class="note" role="alert">${hc("roomHistoryFailed")}</p>` : null}</div>`;
}

export function HubConnectionSettings({ onMode } = {}) {
  const [pilotRevision, setPilotRevision] = useState(0);
  // M-3278 (decision 7933bf90): over the public link too, for its admin session (the server refuses anyone else).
  const [view, setView] = useState(null), [error, setFailureCode] = useState(""), [busy, setBusy] = useState(false), [fallback, setFallback] = useState(typeof legacy.markMember !== "function");
  // null is still loading. A rejected module can be cached until the page is reloaded.
  const [Company, setCompany] = useState(null), [Connect, setConnect] = useState(null), [pending, setPending] = useState(null);
  // M-2921 (spec 1.1 / 1.3): the company-join record of this connection (its address, label, Hub name, owner), the
  // pairing code handed over from the one input, and the held card's reconnect / remove.
  const [display, setDisplay] = useState(null), [prefill, setPrefill] = useState(null), [manualOpen, setManualOpen] = useState(false);
  // User decision 2aeecd58 (P6): one way in — while the typed Hub takes company sign-in, Other ways is not shown.
  const [companyOffered, setCompanyOffered] = useState(false);
  const [asking, setAsking] = useState(false), [cardError, setCardError] = useState(""), [cardNotice, setCardNotice] = useState("");
  // A reconnect's waiting tab: the join panel follows its handoff even while this pairing still reads held (it is started over in the same request).
  const joinWait = (() => { try { return !!new URLSearchParams(location.search).get("joinWait"); } catch { return false; } })();
  // #6243: over the fixed public link, whether this browser still has to be a verified administrator's to connect. (The answer's
  // name is an older page's, which sent the person to the AgEnD computer.)
  const verifyFirst = view?.verifyFirst === true;
  const life = useRef({ live: true, sequence: 0, busy: false, read: null });
  const read = () => {
    if (life.current.read) return life.current.read;
    const seq = ++life.current.sequence;
    const work = (async () => {
      try {
        const r = await api(path + "?v=2");
        if (!life.current.live || life.current.sequence !== seq) return;
        if (r.status === 404 || r.ok && typeof r.body?.enabled === "boolean" && r.body.connectionCardV1 === undefined) { setFallback(true); return; }
        if (!r.ok || r.body?.connectionCardV1 !== true || typeof r.body.enabled !== "boolean" || !validPairing(r.body.pairing)) throw Error("unavailable");
        legacy.markMember(r.body.enabled);
        setView({ enabled: r.body.enabled, pairing: r.body.pairing, verifyFirst: r.body.companySignInOnHost === true });
        setFailureCode("");
      } catch { if (life.current.live && life.current.sequence === seq) setFailureCode("unavailable"); }
    })();
    life.current.read = work; void work.finally(() => { if (life.current.read === work) life.current.read = null; }); return work;
  };
  useEffect(() => {
    life.current.live = true; if (!fallback) void read();
    return () => { life.current.live = false; life.current.sequence++; };
  }, [fallback]);
  useEffect(() => {
    let live = true;
    if (view && !verifyFirst && (view.pairing.state === "unpaired" || joinWait) && !fallback) import("./settings-hub-company-join.js").then(m => {
      if (!live) return; if (m.companyJoinEmbedV1 !== true) { setFallback(true); return; } setCompany(() => m.CompanyJoinSettings);
    }, () => { if (live) setCompany(false); });
    return () => { live = false; };
  }, [view?.pairing?.state, verifyFirst, fallback, joinWait]);
  useEffect(() => {
    let live = true;
    if (view?.enabled && !fallback) import("./settings-hub.js").then(m => {
      if (!live) return; if (m.hubConnectEmbedV1 !== true) { setFallback(true); return; } setConnect(() => m.HubConnectCard);
    }, () => { if (live) setConnect(false); });
    return () => { live = false; };
  }, [view?.enabled, fallback]);
  useEffect(() => {
    let live = true; const st = view?.pairing?.state;
    if (st !== "paired" && st !== "held") { setDisplay(null); return; }
    api("/api/hub/member/company-join").then(r => { if (live) setDisplay(r.ok && r.body?.display && typeof r.body.display.webOrigin === "string" ? r.body.display : null); }, () => { if (live) setDisplay(null); });
    return () => { live = false; };
  }, [view?.pairing?.state, view?.pairing?.binding, verifyFirst]);
  const card = async step => {
    const p = view?.pairing;
    if (verifyFirst && step === "reconnect" || busy || !p?.binding || !(p.hubId || p.hub?.hubId)) return;
    const hubId = p.hubId || p.hub.hubId, address = display?.webOrigin || p.hub?.webOrigin;
    if (!address) return;
    // Reconnect ends at the Hub's sign-in: open the Fleet's own waiting tab now, in the press (as Start does), for this handoff.
    let handoffId = null;
    if (step === "reconnect") {
      handoffId = crypto.randomUUID();
      let target = ""; try { target = new URL(address).origin; } catch {}
      globalThis.open("/settings/hub?joinWait=" + encodeURIComponent(handoffId) + "&joinConsent=1#target=" + encodeURIComponent(target), "_blank", "noopener");
    }
    setBusy(true); setCardError(""); setCardNotice(""); setAsking(false);
    try {
      const r = await confirmedWrite("/api/hub/member/company-join/" + step, { body: { hubId, binding: p.binding, address, ...(handoffId ? { handoffId } : {}) }, label: j1(step === "reconnect" ? "reconnect" : "remove"),
        onPending: id => { if (life.current.live) setPending(id); } });
      if (!life.current.live) return;
      if (!r.ok) { setCardError(clockMessage(refusalCode(r)) || refusalMessage(refusalCode(r), { address }) || joinError(refusalCode(r))); return; }
      if (step === "remove") setCardNotice(j1("removed"));
      setView(null); await read();
    } catch { if (life.current.live) setCardError(joinError("unknown")); }
    finally { if (life.current.live) { setBusy(false); setPending(null); } }
  };
  const change = async enabled => {
    if (!view || life.current.busy || error) return;
    life.current.busy = true; life.current.sequence++; setBusy(true); setPending(null);
    try {
      const result = await confirmedWrite(path, { method: "PUT", body: { enabled }, resendable: true, label: hc("title"),
        onPending: id => { if (life.current.live) setPending(id); } });
      if (!life.current.live) return;
      if (!result.ok) { setView(null); setFailureCode("failed"); return; }
      // An acknowledged write retires the old status and embedded member controls before verification.
      setView(null); if (!enabled) legacy.markMember(false);
      await life.current.read;
      if (life.current.live) await read();
    } catch { if (life.current.live) { setView(null); setFailureCode("failed"); } }
    finally { life.current.busy = false; if (life.current.live) { setBusy(false); setPending(null); } }
  };
  const review = () => {
    const card = [...document.querySelectorAll(".pending-card[data-pending]")].find(e => e.getAttribute("data-pending") === pending);
    if (!card) { location.assign("/ui/needs"); return; }
    card.scrollIntoView?.({ block: "center" }); card.querySelector("button,input,a")?.focus();
  };
  const reported = !view ? "unknown" : view.pairing?.state === "paired" ? (!view.enabled ? "paused" : view.pairing.link === "online" ? "connected" : "connecting") : "unconnected";
  useEffect(() => { onMode?.(reported); }, [reported]);
  if (fallback) return html`<${legacy.HubMembershipSettings} />`;
  const p = view?.pairing, paired = p?.state === "paired", paused = paired && !view.enabled;
  const online = paired && view.enabled && p.link === "online", bound = p && p.state !== "unpaired";
  const restart = paired && view.enabled && !online ? hubRestart(p) : null;
  const status = paused ? "paused" : online ? "connected" : restart ? "restarting" : paired ? "connecting" : bound ? "attention" : "unconnected";
  const mode = !view ? "unknown" : paused ? "paused" : online ? "connected" : paired ? "connecting" : "unconnected";
  const connected = Connect ? html`<${Connect} embedded=${true} key=${verifyFirst ? "verify" : ""} verifyFirst=${verifyFirst} restarting=${!!restart} prefill=${prefill} labels=${{ settings: hc("settings"), pair: hc("pair"), disconnect: hc("disconnect"), disconnectLine: hc("revokeLine"), disconnectAsk: name => hc("revokeAsk", name) }} onPairing=${pairing => setView(v => v ? { ...v, pairing } : v)} />`
    : Connect === false ? html`<${ModuleLoadFailure} />` : html`<${Skeleton} variant="form" lines=${3} />`;
  const hubName = display?.hubName || p?.hub?.name || p?.hub?.webOrigin || display?.webOrigin || p?.memberOrigin || "";
  const reconnectable = !verifyFirst && p?.state === "held" && ["revoked", "rejected", "refused", "expired", "disconnected"].includes(p.hold) && !!p.binding;
  const removable = (paired || p?.state === "held") && !!p.binding && !!(display?.webOrigin || p.hub?.webOrigin);
  const removeAsk = asking ? html`<div class="form hub-remove-ask" role="alertdialog" aria-labelledby="hubRemoveAsk"><p class="note" id="hubRemoveAsk">${j1("removeAsk", hubName)}</p>
    <div class="field-row"><button type="button" class="btn btn-danger btn-sm" disabled=${busy} onClick=${() => card("remove")}>${j1("removeYes")}</button><button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => setAsking(false)}>${j1("removeNo")}</button></div></div>` : null;
  const removeLink = removable && !asking ? html`<button type="button" class="btn btn-ghost btn-sm hub-remove" disabled=${busy} onClick=${() => setAsking(true)}>${j1("remove")}</button>` : null;
  // S-1496: Pause, Remove and Revoke (in Connection settings) each say what they do and whether it can be undone.
  const line = key => html`<p class="note hub-end-line" data-line=${key}>${hc(key)}</p>`, removeLine = removable ? line(paired ? "removeLine" : "clearLine") : null;   // held: the connection has already ended
  const owner = display?.ownerLabel && display?.label ? html`<p class="note hub-owner-line">${j1("ownerLine", display.ownerLabel, display.label)}</p>` : null;
  return html`<section class="card s-group s-hub-connection" id="hub-connection" data-state=${mode}>
    <header class="s-group-head"><h3>${(paired || p?.state === "held") && display?.hubName ? display.hubName : hc("title")}</h3>${view ? html`<span class=${`tag ${online ? "ok" : bound ? "warn" : ""}`}><span class=${`dot ${online ? "ok" : bound ? "warn" : ""}`}></span>${hc(status)}</span>` : null}</header>
    ${restart ? html`<p class="note hub-restart-hint" role="status">${hc("restartingHint", restart.version)}</p>` : null}
    ${error && linkKind() === "temporary" ? html`<${LinkRefusal} />` : error ? html`<${ErrorState} message=${hc(error)} onRetry=${read} />` : null}
    ${!view && !error ? html`<${Skeleton} variant="form" lines=${4} />` : null}
    ${cardError ? html`<p class="note" role="alert">${cardError}</p>` : null}${cardNotice ? html`<p class="note" role="status">${cardNotice}</p>` : null}
    ${verifyFirst ? html`<${LinkRefusal} note=${hc("verifyFirst")} onVerified=${read} />` : null}
    ${paired ? html`<div class="grid2 hub-connection-summary"><div class="field"><span>${hc("hub")}</span><strong>${hubName}</strong></div><div class="field"><span>${hc("fleet")}</span><strong>${display?.label || hc("thisFleet")}</strong></div></div>${owner}
      <p class="note hub-rights-line">${hc("rights")}</p>
      ${restart ? null : html`<p class="note">${hc(paused ? "pausedHint" : online ? "connectedHint" : "connectingHint")}</p>`}
      <div class="field-row">${!paused && hubLink(p.hub?.webOrigin) ? html`<a class=${restart ? "btn" : "btn btn-primary"} href=${hubLink(p.hub?.webOrigin)} target="_blank" rel="noopener noreferrer">${hc("open")}</a>` : null}
        <button type="button" class=${`btn ${paused ? "btn-primary" : "btn-ghost"}`} disabled=${busy || !!error} onClick=${() => change(paused)}>${hc(paused ? "resume" : "pause")}</button>${removeLink}</div>${removeAsk}${paused ? null : line("pauseLine")}${removeLine}
      ${online ? externalLinks(p.externalAddresses) : null}
      <${HubRoomHistorySettings} />
      ${paused ? html`<details class="s-ui-disclosure"><summary>${hc("settings")}</summary><p class="note">${hc("pausedSettings")}</p></details>` : connected}`
    : view ? html`${p.state === "held" && (!joinWait || verifyFirst) ? html`<div class="hub-held"><strong>${hubName}</strong>${owner}
          ${reconnectable && p.hold === "revoked" && j1("revokedHint") !== "joinOne.revokedHint" ? html`<p class="note hub-revoked-hint">${j1("revokedHint")}</p>` : null}
          ${reconnectable || removable ? html`<div class="field-row">${reconnectable ? display ? html`<button type="button" class="btn btn-primary" disabled=${busy} onClick=${() => card("reconnect")}>${j1("reconnect")}</button>`
            : html`<button type="button" class="btn btn-primary" onClick=${() => setManualOpen(true)}>${j1("reconnect")}</button>` : null}${removeLink}</div>${removeAsk}${removeLine}` : null}</div>` : null}
      ${!verifyFirst && (p.state === "unpaired" || joinWait) ? Company ? html`<${Company} embedded=${true} memberEnabled=${view.enabled} onSaved=${read} pilotRevision=${pilotRevision} onPairingCode=${v => { setPrefill(v); setManualOpen(true); }} onOffer=${setCompanyOffered} />` : Company === false ? html`<${ModuleLoadFailure} />` : html`<${Skeleton} variant="form" lines=${3} />`
        : p.state === "unpaired" ? null
        : p.state === "held" && display ? null : view.enabled ? connected : html`<p class="note">${hc("attention")}</p>`}
      ${p.state === "unpaired" && companyOffered && !verifyFirst ? null : html`<details class="s-ui-disclosure hub-connection-manual" open=${manualOpen} onToggle=${e => setManualOpen(e.target.open)}><summary>${p.state === "unpaired" ? j1("other") : hc("advanced")}</summary><div class="s-disclosure-body form">${verifyFirst ? null : html`<p class="note">${hc("manualHint")}</p>`}
        <label class="check"><input id="hubMemberEnabled" class="s-ui-toggle" type="checkbox" role="switch" checked=${view.enabled} disabled=${busy || !!error} onChange=${e => change(e.target.checked)} /><span>${hc("enabled")}</span></label>
        ${view.enabled && p.state === "unpaired" ? connected : null}
      </div></details>`}` : null}
    <${HubPilotTrustSettings} onChanged=${() => setPilotRevision(v => v + 1)} />
    ${pending ? html`<div role="status" class="form"><p class="note">${hc("pending")}</p><button type="button" class="btn" onClick=${review}>${hc("review")}</button></div>` : null}
  </section>`;
}
