import { PilotTrustPrompt, pilotTrustCandidate } from "./hub-pilot-trust.js";
import { pt } from "./hub-pilot-trust-strings.js";
/** Fleet-only company handoff; all fields live in the actual Settings section and use its shared confirmation card. */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, useStore } from "/assets/app-store.js";
import { Skeleton, ErrorState } from "/assets/ui-states.js";
import { api, applyNow, attach, confirmedWrite, confirmWithCode } from "./settings-confirm.js";
import { hj, joinError } from "./hub-company-join-strings.js";
import { refusalCode, refusalMessage } from "./settings-hub-join-refusal.js";
import { clockMessage, isClockReason } from "./settings-hub-join-clock.js";
import { reachMessage, REACH_START_AGAIN } from "./settings-hub-join-reach.js";
import { j1, probeMessage, waitingMessage, reasonMessage, leftOf } from "./hub-join-one-strings.js";
import { confirmChat, confirmPlace, pendingView } from "./hub-confirm-place.js";
import { classifyJoinInput, fromHandoffText, jc } from "./hub-join-code-input.js";
// Own words: a new panel must also work with a cached older company-join dictionary.
// M-5075: the words of the Fleet's name, kept with the form that says them. hub-join-one-strings.js, which the connection card loads on its
// own, stays as it was: "found" there takes two names.
register("companyJoinName", {
  en: { found: "Found “{0}”.", label: "Fleet name", hint: "Members and your Hub administrator see this name. Leave it empty to use “{0}”." },
  "zh-TW": { found: "找到「{0}」。", label: "Fleet 名稱", hint: "成員和 Hub 管理員會看到這個名稱。留空就使用「{0}」。" },
});
const jn = (key, ...args) => t(`companyJoinName.${key}`, ...args);
register("companyJoinWait", {
  "en": {
    startHint: "Paste the Hub link first.", nameHint: "Enter a Fleet name to continue.",
    getLink: "Enter the Hub address (for example hub.example.com), or paste the link your Hub administrator gave you.",
    connecting: "Opening Hub sign-in…", codeNeeded: "Your authenticator code is required.", target: "Hub: {0}",
    codeLead: "You enabled authenticator codes for remote changes. Enter your own 6-digit code here to continue to Hub sign-in.",
    codeLabel: "Your 6-digit authenticator code", codeGo: "Continue", codeWrong: "That code was not accepted. Try a current code.",
    codeBusy: "Too many attempts. Wait and try again.", codeUnavailable: "This request cannot be verified now. Check the same connection again.",
    codeInOriginal: "Enter your authenticator code here if requested. This tab continues automatically.",
    checking: "Checking this connection’s status…",
    pending: "First confirm on the confirm card that it's really you connecting this Fleet. The Hub sign-in opens after that.",
    pendingNext: "Once you confirm, this connection continues here.",
    localWithdrawn: "The confirmation was withdrawn. The Hub sign-in did not start.",
    reviewConfirmation: "Go to the confirm card",
    localExpired: "The wait for the confirmation has ended without a verified connection result. Check this request before starting another connection.",
    leaveWait: "Returning to Settings does not withdraw a submitted confirmation. Use Withdraw on its confirmation card to cancel it.",
    applyLead: "You're signed in as an admin of this Fleet. Confirm here that it's really you connecting it. The Hub sign-in opens after that.",
    applyGo: "Confirm and continue", applyRefused: "This page can't confirm it now. Go back to Settings → Hub and confirm there.",
    claimEnded: "The confirmation ended without going through. The Hub sign-in did not start.",
    startAgain: "Start again",
  },
  "zh-TW": {
    startHint: "請先貼上 Hub 連結。", nameHint: "請填入 Fleet 名稱以繼續。",
    getLink: "請輸入 Hub 位址（例如 hub.example.com），或貼上 Hub 管理員給你的連結。",
    connecting: "正在開啟 Hub 登入頁面…", codeNeeded: "請輸入你的驗證碼以繼續。", target: "Hub：{0}",
    codeLead: "你已啟用遠端變更的驗證碼保護。請在這裡輸入你自己的 6 位數驗證碼，繼續前往 Hub 登入。",
    codeLabel: "你的 6 位數驗證碼", codeGo: "繼續", codeWrong: "驗證碼未通過，請輸入目前的驗證碼。",
    codeBusy: "嘗試次數過多，請稍候再試。", codeUnavailable: "目前無法驗證這次請求，請再次檢查同一個連接。",
    codeInOriginal: "若你的帳號要求驗證碼，請在這裡輸入。這個分頁會自動繼續。",
    checking: "正在確認這次連接的狀態…",
    pending: "請先在確認卡上確認是你本人要連接這個 Fleet；之後才會開啟 Hub 登入。",
    pendingNext: "確認後，這次連接會在這裡繼續。",
    localWithdrawn: "已撤回確認，尚未開始 Hub 登入。",
    reviewConfirmation: "前往確認卡",
    localExpired: "等候確認的時間已到，目前仍未確認這次連接的結果。請先檢查這次請求，再開始其他連接。",
    leaveWait: "返回設定不會撤回已送出的確認；若要取消，請在該確認卡按「撤回」。",
    applyLead: "你已用這個 Fleet 的管理員身分登入。請在這裡確認是你本人要連接它，之後才會開啟 Hub 登入。",
    applyGo: "確認並繼續", applyRefused: "這個頁面現在無法確認。請回到「設定 → Hub」在那裡確認。",
    claimEnded: "這次確認已結束，沒有完成，所以沒有開始 Hub 登入。",
    startAgain: "重新開始",
  },
});
const jw = (key, ...args) => t(`companyJoinWait.${key}`, ...args);
const root = "/api/hub/member/company-join";
const LOCAL_WAIT_MS = 5 * 60_000; // matches the Settings confirmation ceiling; never renew on a status read
export const companyJoinEmbedV1 = true;
export function CompanyJoinSettings({ onSaved, memberEnabled = false, embedded = false, onPairingCode, onOffer, pilotRevision = 0 } = {}) {
  const notified = useRef(null), submittedTarget = useRef(""), submittedHandoff = useRef(null);
  const shellState = useStore(appStore);
  const { hubJoinChanges = [] } = shellState;
  const waiting = (() => { try { return new URLSearchParams(location.search).get("joinWait"); } catch { return null; } })();
  const consentWait = (() => { try { return new URLSearchParams(location.search).get("joinConsent") === "1"; } catch { return false; } })();
  const [code, setCode] = useState(""), [codeBusy, setCodeBusy] = useState(false), [codeError, setCodeError] = useState(null);
  const [view, setView] = useState(undefined), [error, setError] = useState(null), [busy, setBusy] = useState(false), [pending, setPending] = useState(null), [identityChanged, setIdentityChanged] = useState(false);
  const [bound, setBound] = useState(false), [timedOut, setTimedOut] = useState(false), [notice, setNotice] = useState(null);
  // M-4260: how this waiting tab's own claim ended without applying: "withdrawn" or "ended" (it never ran: sign-in did not
  // start; Start again), or "uncertain" (it ran and failed with no operation in its answer: whether sign-in started is unknown).
  const [ended, setEnded] = useState(null), [applying, setApplying] = useState(false), [applyRefused, setApplyRefused] = useState(false);
  const adopted = useRef(false);
  const waitDeadline = useRef(Date.now() + LOCAL_WAIT_MS), reading = useRef(null);
  // #4977 r4: an attempt whose late Recover was refused as expired, as this page last showed it, and the refusal's words.
  // Every later read keeps it expired (a slower poll answering held, or a discovery that no longer lists it) until another
  // attempt is current or a new Start begins.
  const expiredAttempt = useRef(null);
  const [form, setForm] = useState(() => {
    let address = ""; try { const candidate = new URLSearchParams(location.hash.slice(1)).get("join"); if (candidate && candidate.length <= 8192) address = candidate; } catch {}
    return { address, label: "" };
  }), live = useRef(true), token = useRef(0);
  // M-2921 (spec 1.1): the one input — classified here, probed (read only) 600 ms after typing stops and on blur.
  const [probe, setProbe] = useState(null), [probing, setProbing] = useState(false), [now, setNow] = useState(Date.now());
  // #3675 r1 P2: an answer is kept per address only to show it; it never stops another look. Blur asks again (spec 1.1),
  // a failed or limited answer is asked again on the next blur, and a replaced identity is looked up again at once.
  // The ref only keeps two looks at the same address from running at the same time.
  // #3675 r2: every look is bound to the address it was asked for and to its generation; only the newest answer for the
  // address in the input counts. A forced look (after a replaced identity) retires any look still running.
  const probeSeq = useRef(0), inflight = useRef(""), current = useRef("");
  // M-2988 round 2: the join code — the administrator's copied text, and a code typed alone — read here (hub-join-code-input.js).
  const kind = classifyJoinInput(form.address);
  current.current = kind.kind === "address" ? kind.address : "";
  const host = (() => { try { return new URL(kind.address).host; } catch { return ""; } })();
  const runProbe = async (target = current.current, force = false) => {
    if (!target || target !== current.current || !force && inflight.current === target) return;
    const seq = ++probeSeq.current, address = target; inflight.current = address; setProbing(true);
    try { const r = await api(root + "/probe", { method: "POST", body: JSON.stringify({ address }) });
      if (!live.current || seq !== probeSeq.current || address !== current.current) return;
      // No answer at all (a network error, an older server): recorded as answered-without-a-word, which never blocks Start.
      // #4977 r1 P3: this Fleet's own refusal of the look (no private admin session) is said, not taken for no answer.
      setProbe(r.ok ? { ...r.body, address } : r.body && r.body.ok === false && typeof r.body.reason === "string" ? { ...r.body, address }
        : refusalMessage(r.body?.error) ? { address, refused: r.body.error } : { address, none: true });
    } catch { if (live.current && seq === probeSeq.current) setProbe({ address, none: true }); }
    finally { if (inflight.current === address) inflight.current = ""; if (live.current && seq === probeSeq.current) setProbing(false); }
  };
  useEffect(() => {
    if (kind.kind !== "address") { probeSeq.current++; inflight.current = ""; setProbe(null); setProbing(false); return; }
    setProbe(p => p && p.address === kind.address ? p : null);
    const timer = setTimeout(() => runProbe(kind.address), 600);
    return () => clearTimeout(timer);
  }, [kind.kind, kind.address, pilotRevision]);
  useEffect(() => {
    if (view?.state !== "awaiting-sign-in" || !Number.isFinite(view.expiresAt)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [view?.state, view?.expiresAt]);
  useEffect(() => { if (kind.kind === "pairing") onPairingCode?.({ address: kind.address || "", code: kind.code }); }, [kind.kind, kind.code, kind.address]);
  // User decision 2aeecd58 (P6, "one way in"): the Hub typed here answered that it takes company sign-in, so the other
  // join paths (the pairing-code form under Other ways) are not offered. Unknown (no answer yet, an untrusted
  // certificate, an unreachable Hub) is not an offer: the pairing path stays (#3839's workaround).
  // Lumen (alpha.4 leg P): pressing 「信任這個 Hub 並繼續」 goes straight on to company sign-in, so from that press a trusted
  // self-signed Hub counts as one that takes company sign-in. A start that fails (no company sign-in, or any other refusal)
  // puts it back to unknown, and the pairing path returns; the press counts only for the address it was made for.
  const [trustedStart, setTrustedStart] = useState(null);
  const offered = kind.kind === "address" && (!!probe?.ok && probe.address === kind.address && probe.companyJoin === true || trustedStart === kind.address);
  useEffect(() => { onOffer?.(offered); }, [offered]);
  const read = () => {
    if (reading.current) return reading.current; // one physical status read, including Retry and slow networks
    const gen = token.current;
    const request = (async () => {
      // An older operation can be current while this handoff still awaits local confirmation.
      // Discover the current pointer until our handoff matches; only then retain its operation id.
      // Another session's attempt (foreign) is read only through discovery: its explicit status needs that session (#4977 r3).
      const operationId = view?.operationId && !view.foreign && (!waiting || view.handoffId === waiting) ? view.operationId : null;
      try { const result = await api(root + (operationId ? `?operationId=${encodeURIComponent(operationId)}` : ""));
        if (!live.current || gen !== token.current) return;
        if (!result.ok) { setError(refusalMessage(result.body?.error) || joinError(result.body?.error)); return; }
        let operation = result.body.operation ?? null; const gone = expiredAttempt.current;
        // A fresh terminal view of that attempt (cancelled, ended, saved) wins over the remembered expiry (#4977 r5).
        const settled = gone && operation?.operationId === gone.view.operationId && ["cancelled", "ended", "saved"].includes(operation.state);
        if (gone && !settled && (!operation || operation.operationId === gone.view.operationId)) operation = operation ? { ...operation, reason: "expired" } : gone.view;
        else expiredAttempt.current = null;
        setView(operation); setBound(result.body.bound === true); setError(expiredAttempt.current ? expiredAttempt.current.message : null);
      } catch { if (live.current && gen === token.current) setError(hj("unknown")); }
    })();
    reading.current = request;
    request.finally(() => { if (reading.current === request) reading.current = null; });
    return request;
  };
  // alpha.2 findings 3/4: an attempt that blocks this one (refused, held, or another session's) is shown even in a waiting
  // tab whose own handoff never started, instead of "Opening Hub sign-in…" until the deadline.
  const blocking = !!view && (view.foreign === true || view.state === "held");
  const unmatched = !!waiting && view?.handoffId !== waiting && !blocking;
  useEffect(() => { live.current = true; read(); return () => { live.current = false; token.current++; }; }, []);
  useEffect(() => {
    if (!pending && !unmatched) { setTimedOut(false); return; }
    const deadline = pending?.deadline ?? waitDeadline.current;
    const left = deadline - Date.now();
    if (left <= 0) { setTimedOut(true); return; }
    const timer = setTimeout(() => setTimedOut(true), left);
    return () => clearTimeout(timer);
  }, [pending?.deadline, unmatched]);
  useEffect(() => {
    if (waiting && view?.handoffId === waiting && view.state === "awaiting-sign-in") {
      location.replace(root + "/bridge?operationId=" + encodeURIComponent(view.operationId)); return;
    }
    const active = waiting || view?.operationId && (["joining", "awaiting-sign-in", "durable"].includes(view.state) || view.state === "saved" && view.link !== "online");
    // #4974 r3 P2: a timed-out wait stops looking only for a claim this tab never saw. Once its own claim settled uncertain,
    // the operation it may have started can still appear on a later read: keep reading the same handoff.
    if (!active || unmatched && timedOut && ended !== "uncertain" || ended && ended !== "uncertain") return;
    // Re-arm after the physical read settles, even when its value is still null. A null state setter does not render.
    let stopped = false, timer;
    // M-4260: the waiting tab opens in the press, before its Start reaches the server, so Settings' one look on mount can
    // miss the confirmation it waits for. Until this tab holds that claim, each round looks for this session's held changes
    // again (attach follows a request once, whatever number of looks find it).
    const poll = async () => { await read(); if (!stopped && waiting && !adopted.current) await attach(); if (!stopped) timer = setTimeout(poll, 1500); };
    timer = setTimeout(poll, 1500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [view?.operationId, view?.handoffId, view?.state, view?.link, waiting, unmatched, timedOut, ended]);
  const onPending = (id, change) => {
    setTimedOut(false);
    const remaining = Number(change?.remaining_ms);
    setPending({ id, target: submittedTarget.current, inline: change?.presentation === "hub-join", state: change?.state, totp: change?.totp, deadline: Date.now() + Math.min(LOCAL_WAIT_MS, Number.isFinite(remaining) ? Math.max(0, remaining) : LOCAL_WAIT_MS) });
  };
  // PanelSettings attaches this cookie session’s claims on reload. Only the exact handoff, or a sole
  // active claim when no handoff is selected, can be adopted. No new Start or deadline is created.
  useEffect(() => {
    const handoff = waiting || submittedHandoff.current;
    const matching = hubJoinChanges.filter(v => handoff ? v.hubJoin?.handoffId === handoff : v.id === pending?.id);
    const active = hubJoinChanges.filter(v => v.state === "pending" || v.state === "applying");
    const claim = matching[0] || (!handoff && !pending && active.length === 1 ? active[0] : null);
    if (!claim) return;
    adopted.current = true;
    if (claim.state === "applied") { if (claim.outcome?.result?.operation) setView(claim.outcome.result.operation); setPending(null); return; }
    if (claim.state !== "pending" && claim.state !== "applying") {
      setPending(null);
      // #4974 r1 P2: a settlement that did not apply may still have started the connection (partially_applied): follow it.
      if (claim.outcome?.result?.operation) { setView(claim.outcome.result.operation); return; }
      // M-4260: the waiting tab says how its own claim ended. Only a claim that provably never ran says sign-in did not start
      // (Start again goes back to Settings, as this tab has no Start of its own): rejected (withdrawn too), or expired while
      // still pending — that settlement carries no decider. #4974 r2 P2: an expiry after confirming may have run: unknown.
      const unrun = claim.state === "rejected" || claim.state === "expired" && claim.outcome?.reason_code === "expired" && claim.outcome.decided_by_label === undefined;
      if (waiting) { setEnded(!unrun ? "uncertain" : claim.outcome?.reason_code === "withdrawn" ? "withdrawn" : "ended"); return; }
      setError(jw("localExpired")); return;
    }
    if (pending?.id !== claim.id) setTimedOut(false);
    setPending(old => ({ id: claim.id, inline: true, state: claim.state, totp: claim.totp, self: !!claim.applyNow,
      target: claim.hubJoin?.target || old?.target || submittedTarget.current,
      deadline: old?.id === claim.id ? old.deadline : Date.now() + Math.min(LOCAL_WAIT_MS, Math.max(0, Number(claim.remaining_ms) || 0)) }));
  }, [hubJoinChanges, pending?.id, waiting]);
  // M-4260: Apply now for this connection, inline on whichever tab shows it; the server asks every check again.
  const confirmHere = async () => {
    if (applying || !pending?.self) return;
    const gen = token.current, id = pending.id; setApplying(true); setApplyRefused(false);
    try { const r = await applyNow(id); if (live.current && gen === token.current && !r?.ok) setApplyRefused(true); }
    catch { if (live.current && gen === token.current) setApplyRefused(true); }
    finally { if (live.current && gen === token.current) setApplying(false); }
  };
  // #4974 r1 P2: a claim withdrawn before this tab's first look is never listed; Check again looks for it again too.
  const recheck = async () => { await read(); if (waiting && !adopted.current) await attach(); };
  const toSettings = () => location.assign("/settings/hub");
  const startAgain = () => {
    let address = ""; try { address = new URLSearchParams(location.hash.slice(1)).get("target") || ""; } catch {}
    location.assign("/settings/hub" + (address ? "#join=" + encodeURIComponent(address) : ""));
  };
  const reviewConfirmation = () => {
    const cards = [...document.querySelectorAll(".pending-card[data-pending]")];
    const card = pending ? cards.find(el => el.getAttribute("data-pending") === pending.id) : document.querySelector(".pending-stack");
    if (!card) { location.assign("/settings/hub"); return; }
    card.scrollIntoView?.({ block: "center" });
    const control = pending && card.querySelector("button, input, a");
    if (control) control.focus(); else { card.tabIndex = -1; card.focus(); }
  };
  useEffect(() => { if ((!embedded || bound) && view?.state === "saved" && view.link === "online" && notified.current !== view.operationId) { notified.current = view.operationId; onSaved?.(); } }, [view, onSaved, embedded, bound]);
  const start = async (e, trust) => {
    e.preventDefault(); if (busy || (!trust && !ready) || trust && (trust !== trustCandidate || probing)) return;
    const gen = ++token.current; setBusy(true); setError(null); setNotice(null); setPending(null); setIdentityChanged(false); setCode(""); setCodeError(null);
    expiredAttempt.current = null;
    if (trust) setTrustedStart(kind.address);
    const handoffId = crypto.randomUUID(); submittedHandoff.current = handoffId;
    // Open the Fleet-owned waiting page during the user gesture, with no opener or cross-origin messaging.
    let target = ""; try { target = new URL(kind.address).origin; } catch {}
    submittedTarget.current = target;
    globalThis.open("/settings/hub?joinWait=" + encodeURIComponent(handoffId) + "&joinConsent=1#target=" + encodeURIComponent(target), "_blank", "noopener");
    try {
      const body = { address: kind.address, label: fleetLabel, handoffId, ...(kind.code ? { code: kind.code } : {}), ...(trust ? { trust: { fingerprint: trust.fingerprint, previous: trust.previous } } : {}) };
      const result = await confirmedWrite(root + "/start", { body, label: hj("title"), onPending: (id, change) => { if (live.current && gen === token.current) onPending(id, change); } });
      if (!live.current || gen !== token.current) return;
      if (!result.ok || !result.body?.operation) { if (trust) setTrustedStart(null); await read();
        if (result.confirmed?.state === "rejected" && result.confirmed.outcome?.reason_code === "withdrawn") { setError(null); setNotice(jw("localWithdrawn")); return; }
        const code = refusalCode(result); setError(result.confirmed?.state === "expired" ? jw("localExpired") : code === "conflict" ? jc("blocked") : clockMessage(code) || refusalMessage(code, { address: kind.address }) || joinError(code)); setIdentityChanged(code === "identity-changed"); return; }
      const operation = result.body.operation; setView(operation); setError(null);

    } catch { if (live.current && gen === token.current) { if (trust) setTrustedStart(null); setError(hj("unknown")); } }
    finally { if (live.current && gen === token.current) { setBusy(false); setPending(null); } }
  };
  const repair = async () => {
    if (busy) return; const gen = ++token.current; setBusy(true); setError(null);
    try {
      const repaired = kind.address || form.address;
      const result = await confirmedWrite(root + "/repair-trust", { body: { address: repaired }, label: hj("repair"), onPending: (id, change) => { if (live.current && gen === token.current) onPending(id, change); } });
      if (!live.current || gen !== token.current) return;
      // Look the repaired address up again — only while it is still the one in the input (moved on: that address's own look stands).
      if (result.ok) { setIdentityChanged(false); setError(null); if (current.current === repaired) { setProbe(null); void runProbe(repaired, true); } } else setError((refusalMessage(refusalCode(result)) || joinError(refusalCode(result))));
    } catch { if (live.current && gen === token.current) setError(hj("unknown")); }
    finally { if (live.current && gen === token.current) { setBusy(false); setPending(null); } }
  };
  const action = async step => {
    if (busy || !view?.operationId) return;
    const gen = ++token.current; setBusy(true); setError(null);
    try {
      const options = { body: { operationId: view.operationId }, label: hj("title") };
      const result = step === "resume" ? await confirmedWrite(root + "/resume", options) : await api(root + "/cancel", { method: "POST", body: JSON.stringify(options.body) });
      if (!live.current || gen !== token.current) return;
      // #4977 r3: the refusal stays after the refresh (read() clears errors on success): a late Recover keeps its expiry words.
      // #4977 r5: an answered Cancel (or Recover) is authoritative: the remembered expiry gives way to it.
      if (result.ok) { expiredAttempt.current = null; setView(result.body.operation); }
      else {
        const code = refusalCode(result), message = refusalMessage(code) || joinError(code);
        if (step === "resume" && code === "expired") {
          // Recover is retired at once (an older poll still in flight cannot bring it back): ended, unless a lost reply
          // leaves the outcome open (then held, its expired words naming what to check).
          const gone = { ...view, reason: "expired", state: view.outcomeKnown === false ? view.state : "ended" };
          expiredAttempt.current = { view: gone, message };
          setView(v => v?.operationId === gone.operationId ? { ...v, reason: "expired", state: gone.state } : v);
        }
        setError(message); await read(); if (live.current && gen === token.current) setError(message);
      }
    } catch { if (live.current && gen === token.current) setError(hj("unknown")); }
    finally { if (live.current && gen === token.current) setBusy(false); }
  };
  const submitCode = async e => {
    e.preventDefault(); if (codeBusy || !pending?.inline || pending.totp !== "ready" || !/^\d{6}$/.test(code)) return;
    const gen = token.current, id = pending.id; setCodeBusy(true); setCodeError(null);
    try { const r = await confirmWithCode(id, code);
      if (!live.current || gen !== token.current || pending.id !== id) return;
      setCode(""); if (r.ok) setPending(p => p?.id === id ? { ...p, state: "applying" } : p);
      else setCodeError(jw(r.error === "wrong" ? "codeWrong" : r.error === "paused" ? "codeBusy" : "codeUnavailable"));
    } catch { if (live.current && gen === token.current) setCodeError(jw("codeUnavailable")); }
    finally { if (live.current && gen === token.current) setCodeBusy(false); }
  };
  const fleetLabel = (form.label.trim() || probe?.suggestedLabel || hj("defaultFleet")).slice(0, 120);
  const problem = kind.kind === "error" ? kind.error === "codeOnly" ? jc("codeOnly", kind.code) : j1(kind.error) : probe && !probe.none && probe.address === kind.address ? probe.refused ? refusalMessage(probe.refused) : clockMessage(probe) || (probe.reason === "redirect" ? reachMessage("redirect", host) : null) || probeMessage(probe, host) : null;
  // Start once the probe for exactly this address has answered without a problem. A probe that could not answer at all
  // (no reason: a network error, an older server) does not block Start: Start makes the same checks itself.
  const trustCandidate = probe?.address === kind.address ? pilotTrustCandidate(probe) : null;
  const ready = kind.kind === "address" && !problem && !probing && probe?.address === kind.address;
  // #3837: an address the probe has already CLEARED (answered ok, nothing to say) is not looked up again on blur. A click on
  // Start blurs the input, and that re-check disabled the button under the click (the click was lost). An address with no
  // answer yet, a failed one (unreachable, certificate, not a Hub, limited) or one naming a problem is still asked again on
  // blur (#3675's retry path); the forced look after a repair is unchanged.
  const cleared = kind.kind === "address" && probe?.address === kind.address && (probe.ok === true && !problem || !!trustCandidate);
  const target = (() => { try { return pending?.target || (view && (!waiting || view.handoffId === waiting) ? view.hubOrigin : "") || (waiting ? new URLSearchParams(location.hash.slice(1)).get("target") || "" : new URL(kind.address).origin); } catch { return ""; } })();
  const inlineWait = consentWait || pending?.inline;
  // How this held connection is confirmed here: Apply now, the authenticator code, or (a card posted to General) where.
  const chat = pending?.state === "pending" ? confirmChat(pendingView(shellState, pending.id)) : null;
  const how = pending?.state !== "pending" ? null : pending.self ? "apply" : pending.totp === "ready" ? "code" : chat ? "chat" : "none";
  const retired = embedded && !bound && view?.state === "saved" && view.outcomeKnown;
  const canStart = !pending?.inline && !waiting && (retired || view === null || view && ["ended", "cancelled", "held"].includes(view.state) && !view.issued && view.outcomeKnown);
  // (alpha.2 finding 3: under a held attempt that issued nothing, a new Start is offered — the Fleet retires the held one
  // first, only when the Hub confirms it can't issue; otherwise the Start is refused and says so.)
  // The existing connection card owns ready status, sharing and disconnect. Do not duplicate it after handoff.
  if (!waiting && bound && view === null || !retired && view?.state === "saved" && (memberEnabled || view.link === "online") && onSaved) return null;
  const Frame = embedded ? "div" : "section";
  return html`<${Frame} class=${embedded ? "form s-company-join" : "card s-company-join"}>${!embedded ? html`<h3>${hj("title")}</h3>` : null}<p class="note">${hj("lead")}</p>
    ${view === undefined && !waiting && !timedOut && !error ? html`<${Skeleton} variant="form" lines=${4} label=${hj("loading")} />` : null}
    ${error ? html`<${ErrorState} message=${error} onRetry=${read} />` : null}
    ${notice ? html`<p role="status" class="note">${notice}</p>` : null}
    ${ended && !(view && view.handoffId === waiting) ? html`<div role="status" class="company-local-wait company-wait-ended">
      <p class="note">${jw(ended === "withdrawn" ? "localWithdrawn" : ended === "ended" ? "claimEnded" : "localExpired")}</p>
      ${target ? html`<p class="note">${jw("target", target)}</p>` : null}
      <div class="field-row">${ended === "uncertain" ? html`<button type="button" class="btn" onClick=${read}>${hj("retry")}</button>
        <button type="button" class="btn" onClick=${toSettings}>${hj("return")}</button>`
        : html`<button type="button" class="btn btn-primary" onClick=${startAgain}>${jw("startAgain")}</button>`}</div>
    </div>` : null}
    ${(pending || unmatched) && inlineWait && !ended ? html`<div role="status" class="company-local-wait">
      <p class="note">${timedOut ? jw("localExpired") : how === "apply" ? jw("applyLead") : how === "code" ? jw("codeNeeded") : how === "chat" ? confirmPlace("join", pendingView(shellState, pending.id)) : jw(how === "none" ? "codeUnavailable" : "connecting")}</p>
      ${target ? html`<p class="note">${jw("target", target)}</p>` : null}
      ${how === "apply" ? html`<div class="field-row hub-join-apply"><button type="button" class="btn btn-primary" disabled=${applying} onClick=${confirmHere}>${jw("applyGo")}</button></div>`
      : how === "code" ? html`<form class="form hub-join-code" onSubmit=${submitCode}>
        <p class="note">${jw("codeLead")}</p><label class="field"><span>${jw("codeLabel")}</span><input value=${code} inputmode="numeric" autocomplete="one-time-code" maxlength="6" disabled=${codeBusy} onInput=${e => setCode(e.target.value)} /></label>
        <div class="field-row"><button type="submit" class="btn btn-primary" disabled=${codeBusy || !/^\d{6}$/.test(code)}>${jw("codeGo")}</button></div>
        ${codeError ? html`<p class="note" role="alert">${codeError}</p>` : null}
      </form>` : null}
      ${applyRefused && how !== null ? html`<p class="note" role="alert">${jw("applyRefused")}</p>` : null}
      ${waiting && how !== "apply" && how !== "chat" ? html`<p class="note">${jw("codeInOriginal")}</p>` : null}
      ${timedOut ? html`<div class="field-row"><button type="button" class="btn" onClick=${recheck}>${hj("retry")}</button>
        ${waiting ? html`<button type="button" class="btn" onClick=${toSettings}>${hj("return")}</button>` : null}</div>` : null}
    </div>` : null}
    ${(pending || unmatched) && !inlineWait && !ended ? html`<div role="status" class="company-local-wait">
      <p class="note">${timedOut ? jw("localExpired") : !pending && (view === undefined || error) ? jw("checking") : pending ? confirmPlace("join", pendingView(shellState, pending.id)) : jw("pending")}</p>
      <p class="note">${jw("pendingNext")}</p>
      <div class="field-row"><button type="button" class="btn btn-sm btn-primary" onClick=${reviewConfirmation}>${jw("reviewConfirmation")}</button>
        ${timedOut ? html`<button type="button" class="btn btn-sm" onClick=${read}>${hj("retry")}</button>` : null}
        ${waiting ? html`<a class="btn btn-sm" href="/settings/hub">${hj("return")}</a>` : null}</div>
      ${waiting ? html`<p class="note">${jw("leaveWait")}</p>` : null}
    </div>` : null}
    ${canStart ? html`<form class="form hub-join-one" onSubmit=${e => start(e)}>
      <label class="field" for="hubCompanyAddress"><span>${j1("input")}</span><input id="hubCompanyAddress" type="text" value=${form.address} placeholder=${j1("placeholder")} autocomplete="off" spellcheck=${false} autocapitalize="off"
        aria-describedby="hubCompanyLine" aria-invalid=${problem ? "true" : undefined} onInput=${e => setForm(f => ({ ...f, address: e.target.value }))}
        onPaste=${e => { const n = fromHandoffText(e.clipboardData?.getData("text")); if (n) { e.preventDefault(); setForm(f => ({ ...f, address: n })); } }} onBlur=${() => { if (!cleared) runProbe(); }} /></label>
      <p class="note hub-join-line" id="hubCompanyLine" role=${problem ? "alert" : "status"}>${problem ? probe?.address === kind.address && probe?.selfSigned ? trustCandidate ? null : pt("disabled", host) : problem
        : kind.kind === "pairing" ? j1("otherPairing")
        : probing ? j1("probing")
        : probe?.ok && probe.address === kind.address ? html`${jn("found", probe.hubName || host)}${kind.code ? ` ${jc("included")}` : ""}`
        : !form.address.trim() ? html`${jc("hint")}<span class="hub-join-example" dir="ltr">${jc("exampleHost")} <span>${jc("exampleCode")}</span></span>` : null}</p>
      ${probe?.pilotTrusted && probe.address === kind.address ? html`<p class="note">${pt("trusted")}</p>` : null}
      ${trustCandidate ? html`<${PilotTrustPrompt} trust=${trustCandidate} host=${host} busy=${busy || probing} onTrust=${e => start(e, trustCandidate)} onCancel=${() => { probeSeq.current++; setProbe(null); setForm(f => ({ ...f, address: "" })); }} />` : null}
      ${/* M-5075: the name everybody on the Hub sees is asked for once the Hub is found, not behind a Rename. */ form.label || probe?.ok && probe.address === kind.address ? html`<label class="field" for="hubCompanyFleetName"><span>${jn("label")}</span><input id="hubCompanyFleetName" value=${form.label} maxlength="120" autocomplete="off" placeholder=${probe?.suggestedLabel || hj("defaultFleet")} aria-describedby="hubCompanyFleetNameHint" onInput=${e => setForm(f => ({ ...f, label: e.target.value }))} />
        <small class="note" id="hubCompanyFleetNameHint">${jn("hint", probe?.suggestedLabel || hj("defaultFleet"))}</small></label>` : null}
      ${!trustCandidate ? html`<div class="field-row"><button class="btn btn-primary" type="submit" disabled=${busy || !ready}>${j1("go")}</button></div>` : null}
      ${identityChanged || probe?.identity === "changed" && probe.address === kind.address ? html`<p class="note">${hj("repairLead")}</p><button class="btn btn-sm" type="button" disabled=${busy || kind.kind !== "address"} onClick=${repair}>${hj("repair")}</button>` : null}
    </form>` : null}
    ${view && !retired && (!waiting || view.handoffId === waiting || blocking) ? html`<div role="status" class=${view.foreign ? "hub-join-foreign" : undefined}><strong>${hj(view.state === "saved" ? view.link === "online" ? "saved" : "joining" : view.state === "awaiting-sign-in" ? "awaiting" : view.state === "cancelled" ? "cancelled" : view.state === "held" || view.state === "ended" ? "held" : "joining")}</strong>
      ${view.state === "awaiting-sign-in" ? html`<p class="note hub-join-opened">${j1("opened", probe?.ok && probe.hubName || (() => { try { return new URL(view.hubOrigin).host; } catch { return view.hubOrigin || ""; } })())}${Number.isFinite(view.expiresAt) ? html` <span class="hub-join-left">${j1("left", leftOf(view.expiresAt, now))}</span>` : null}</p>` : null}
      ${view.state === "awaiting-sign-in" && waitingMessage(view.waiting) ? html`<p class="note" role="alert">${waitingMessage(view.waiting)}</p>` : null}
      ${view.state === "saved" ? html`<p class="note">${hj(view.link === "online" ? "fleetDone" : "offline")}</p>` : view.reason && view.reason !== "cancelled" ? html`<p class="note">${view.reason === "code-denied" ? jc("codeDenied") : clockMessage(view.reason) || reasonMessage(view) || refusalMessage(view.reason, view) || joinError(view.reason)}</p>` : null}
      ${view.foreign ? html`<p class="note">${jc(view.state === "held" ? "foreignHeld" : "foreignBusy", Number.isFinite(view.expiresAt) ? leftOf(view.expiresAt, now) : "")}</p>` : null}
      ${view.issued && view.state !== "saved" ? html`<p class="note">${hj("issued")}</p>` : null}
      <div class="field-row">${view.state === "awaiting-sign-in" && !view.foreign ? html`<a class="btn btn-sm" href=${root + "/bridge?operationId=" + encodeURIComponent(view.operationId)} target="_blank" rel="noopener">${j1("reopen")}</a>` : null}${view.state === "held" && !["authority", "expired", "denied", "code-denied", "member-unreachable", ...REACH_START_AGAIN].includes(view.reason) && !isClockReason(view.reason) ? html`<button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => action("resume")}>${hj("resume")}</button>` : null}
        ${!["saved", "cancelled", "ended"].includes(view.state) && (!view.foreign || view.state === "held") ? html`<button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => action("cancel")}>${view.state === "awaiting-sign-in" ? j1("cancel") : hj("stop")}</button>` : null}
        ${view.state === "held" && !view.foreign && ["unknown", "uncertain"].includes(view.reason) ? html`<button type="button" class="btn btn-sm hub-join-check" disabled=${busy} onClick=${read}>${hj("retry")}</button>` : null}
        ${waiting && view.handoffId === waiting && view.outcomeKnown === true && !view.issued && (["cancelled", "ended"].includes(view.state) || view.state === "held" && ["authority", "expired", "denied", "code-denied"].includes(view.reason))
          // #4974 r4 P2: only a known, unissued outcome: a lost answer or an issued credential keeps its recovery, never a second Start.
          ? html`<button type="button" class="btn btn-sm btn-primary hub-join-again" onClick=${startAgain}>${jw("startAgain")}</button>` : null}
        ${view.hubOrigin ? html`<a class="btn btn-sm" href=${view.hubOrigin + "/ui/hub"} target="_blank" rel="noopener noreferrer">${hj("inspect")}</a>` : null}</div>
    </div>` : null}
  </${Frame}>`;
}
