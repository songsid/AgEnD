/** First setup only, on this computer's D3 host page. Every effect reauthorizes on the server. */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Skeleton, ErrorState } from "/assets/ui-states.js";
import { api } from "./settings-confirm.js";
import { hs, setupError } from "./settings-hub-setup-strings.js";
import { HUB_NAME_MAX } from "./hub-client.js";   // M-3235: the one Hub-name maximum (what the brand shows)
import { dateTimeText } from "/assets/clock-text.js";
import { atAgendComputer } from "./settings-link-words.js";
// These words travel with the new renderer, even when the tab retains the setup dictionary.
register("hubSetupReady", {
  en: {
    hint: "The settings are saved. This page checks startup automatically; once the Hub is ready, sign in with the designated directory account.",
    checking: "Checking whether the Hub is ready…", ready: "The Hub is ready. You can open sign-in.",
    waiting: "The Hub isn't ready yet. Check the Hub's status on this computer, then check again here.",
    notRunning: "The Hub isn't running yet. Turn on Run this Hub below; this page keeps checking.",
    agendDown: "AgEnD isn't running. Start AgEnD first; this page keeps checking.",
    check: "Check again",
  },
  "zh-TW": {
    hint: "設定已儲存。這個頁面會自動檢查啟動狀態；Hub 就緒後，請以指定的目錄帳號登入。",
    checking: "正在確認 Hub 是否就緒…", ready: "Hub 已就緒，可以開啟登入。",
    waiting: "Hub 尚未就緒。請檢查這台電腦上的 Hub 狀態，再回到這裡檢查。", check: "再次檢查",
    notRunning: "Hub 還沒有執行。請開啟下方的「執行這個 Hub」，這個頁面會持續檢查。",
    agendDown: "AgEnD 尚未啟動，請先啟動 AgEnD。這個頁面會持續檢查。",
  },
});
const readyText = key => atAgendComputer(t(`hubSetupReady.${key}`));
/** M-5073: how often the created Hub is checked again while it is not ready (a read-only GET). */
const RECHECK_MS = 5000;
const PREFIX = "/api/settings/hub/setup";
const REF = /^[A-Za-z0-9_-]{32}$/;
export function hubSetupMarked(doc = typeof document !== "undefined" ? document : null) {
  return doc?.body?.dataset.hubSetup === "1" && doc.body.dataset.hub !== "hub";
}
/** Display-only PEM fingerprints. The server independently parses, validates and confirms every CA before bind. */
export async function setupCaFingerprints(pem) {
  const blocks = String(pem).match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
  if (!blocks.length || blocks.length > 4 || pem.length > 65536 || pem.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, "").trim()) throw Error("caInvalid");
  return Promise.all(blocks.map(async block => {
    const raw = atob(block.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, ""));
    const sha = await crypto.subtle.digest("SHA-256", Uint8Array.from(raw, c => c.charCodeAt(0)));
    return [...new Uint8Array(sha)].map(b => b.toString(16).padStart(2, "0").toUpperCase()).join(":");
  }));
}
/**
 * M-5075 (A2): one answer, "Where will people open the Hub?", gives the other addresses: Fleets use the next port, and this computer
 * listens on the same two. A port below 1024 (443) stands for a reverse proxy in front: the Hub itself then keeps to 19443. null: not an address.
 */
const WEB_PORT = 19443, DERIVED = ["webOrigin", "memberOrigin", "webPort", "memberPort", "webHost", "memberHost"];
export function setupAddress(text) {
  const raw = String(text).trim(), full = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "https://" + raw;
  let u; try { u = new URL(full); } catch { return null; }
  if (!raw || u.protocol !== "https:" || !u.hostname || u.hostname.endsWith(".") || u.username || u.password || u.pathname !== "/" || u.search || u.hash) return null;
  // The URL drops ":443", the default: somebody who typed it meant it.
  const port = u.port ? Number(u.port) : /:0*443\/?$/.test(full) ? 443 : WEB_PORT, webPort = port < 1024 ? WEB_PORT : port, memberPort = webPort === 65535 ? 65534 : webPort + 1;
  if (!port) return null;
  return { host: u.hostname.replace(/^\[|\]$/g, ""), port, webOrigin: new URL(`https://${u.hostname}:${port}`).origin, memberOrigin: `https://${u.hostname}:${memberPort}`, webPort: String(webPort), memberPort: String(memberPort) };
}
const PLACES = ["here", "this-computer", "self", "elsewhere", "unresolved"], PLACE_TEXT = { "this-computer": "placeOnly", self: "placeSelf", elsewhere: "placeElsewhere", unresolved: "placeUnresolved" };
/** `own`: the derived fields somebody changed by hand; the answer no longer changes those. */
const defaults = () => ({ name: "", address: "", own: [], webOrigin: "", memberOrigin: "", webHost: "", webPort: "", memberHost: "", memberPort: "", coexistence: "dedicated",
  certificate: "generate", certPem: "", keyPem: "", realm: "", profile: "ad", url: "", baseDn: "", bindDn: "", bindPassword: "", ca: "system", caPem: "", loginAttribute: "", userFilter: "", timeoutMs: "5000", administratorLogin: "", contentDays: "30", eventDays: "90" });
const httpsOrigin = value => { try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash; } catch { return false; } };
const directoryEndpoint = value => {
  try {
    const u = new URL(value);
    if (u.protocol !== "ldaps:" || !u.hostname || u.username || u.password || (u.pathname && u.pathname !== "/") || u.search || u.hash) return null;
    return `ldaps://${u.hostname}:${u.port || "636"}`;
  } catch { return null; }
};
const validInt = (v, lo, hi) => /^\d+$/.test(v) && Number(v) >= lo && Number(v) <= hi;
export function setupInput(f, confirmedCa) {
  const optional = v => v.trim() || undefined;
  return { ...(f.name.trim() ? { name: f.name.trim() } : {}), webOrigin: f.webOrigin.trim(), memberOrigin: f.memberOrigin.trim(),
    webListen: { host: f.webHost.trim(), port: Number(f.webPort) }, memberListen: { host: f.memberHost.trim(), port: Number(f.memberPort) }, coexistence: f.coexistence,
    ...(f.certificate === "import" ? { browserTls: { certPem: f.certPem, keyPem: f.keyPem } } : {}),
    directory: { realm: f.realm.trim(), profile: f.profile, url: f.url.trim(), baseDn: f.baseDn.trim(), bindDn: f.bindDn.trim(), ...(f.ca !== "system" ? { caPem: f.caPem } : {}),
      loginAttribute: optional(f.loginAttribute), userFilter: optional(f.userFilter), timeoutMs: Number(f.timeoutMs) }, bindPassword: f.bindPassword,
    administratorLogin: f.administratorLogin.trim(), confirmedCa: f.ca === "system" ? [] : confirmedCa, retention: { contentDays: Number(f.contentDays), eventDays: Number(f.eventDays) } };
}
function Fingerprint({ value }) {
  const bytes = String(value).split(":");
  return html`<code class="mono hub-setup-fingerprint">${bytes.map((byte, i) => html`<span>${byte + (i + 1 < bytes.length ? ":" : "")}</span><wbr />`)}</code>`;
}
function Field({ name, form, update, type = "text", hint, required = true, max = 2048, min, maxNumber, multiline = false }) {
  const id = "hubSetup-" + name;
  const props = { id, name, value: form[name], required, maxLength: max, autoComplete: type === "password" ? "new-password" : "off", spellcheck: false,
    onInput: e => update(name, e.target.value), ...(type === "number" ? { min, max: maxNumber, step: 1, inputmode: "numeric" } : {}) };
  return html`<label class="field" for=${id}>${hs(name)}${multiline ? html`<textarea ...${props} rows="4" />` : html`<input ...${props} type=${type} />`}${hint ? html`<small class="note">${hs(hint)}</small>` : null}</label>`;
}
/**
 * `onHold(on)`: true from the moment Create commits (Prism #5734 r2: the fleet can learn of its new Hub before the commit answers), so
 * the section keeps this card, its checks and its sign-in link, beside Run this Hub; false when the commit is refused or the session ends.
 */
export function HubSetupSettings({ onHold, onOpen } = {}) {
  const hold = on => { try { onHold?.(on); } catch { /* the section keeps its own view */ } };
  const [view, setView] = useState(null), [step, setStep] = useState(0), [form, setForm] = useState(defaults), [busy, setBusy] = useState(false), [error, setFailureCode] = useState(""),
    [probe, setProbe] = useState(null), [fingerprints, setFingerprints] = useState([]), [caChecked, setCaChecked] = useState(false), [caError, setCaError] = useState(false),
    [review, setReview] = useState(null), [created, setCreated] = useState(null), [uncertain, setUncertain] = useState(false), [readiness, setReadiness] = useState("checking"), [readAttempt, setReadAttempt] = useState(0);
  // M-5075: the section folds the card for joining another Hub while this form is open, and still when it says that the Hub was created.
  const filling = step > 0 || !!created;
  useEffect(() => { try { onOpen?.(filling); } catch { /* the section keeps its own view */ } }, [filling]);
  // M-5075: where the entered name leads, asked once per name on Continue; and whether the details are open.
  const [place, setPlace] = useState(null), [detail, setDetail] = useState(false);
  const life = useRef(0), running = useRef(false), requests = useRef(new Set()), draft = useRef(null), probeRef = useRef(null), caGeneration = useRef(0);
  const current = n => n === life.current && hubSetupMarked() && !(typeof window !== "undefined" && window.AgendAuth?.sessionEnded?.());
  const send = async (action, body, signal) => {
    const r = await api(PREFIX + action, { cache: "no-store", credentials: "same-origin", ...(signal ? { signal } : {}), ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
    if (!r.ok) throw Object.assign(Error("setup"), { code: r.body?.error || "unavailable" });
    return r.body;
  };
  const cancelRef = ref => { if (REF.test(ref || "")) void send("/cancel", { ref }).catch(() => {}); };
  const clearDraft = () => { cancelRef(draft.current); draft.current = null; setReview(null); };
  const clearProbe = () => { cancelRef(probeRef.current); probeRef.current = null; setProbe(null); };
  const run = async work => {
    if (running.current || !current(life.current)) return;
    running.current = true; setBusy(true); setFailureCode("");
    const n = life.current, abort = new AbortController(); requests.current.add(abort);
    try { await work(n, abort.signal); } catch (e) { if (current(n)) setFailureCode(e.code || "unavailable"); }
    finally { requests.current.delete(abort); running.current = false; if (current(n)) setBusy(false); }
  };
  useEffect(() => {
    const n = ++life.current;
    if (!hubSetupMarked()) { setFailureCode("host_session_required"); return; }
    const abort = new AbortController(); requests.current.add(abort);
    send("", undefined, abort.signal).then(v => {
      if (!current(n)) return;
      if (v?.v !== 1 || typeof v.initialized !== "boolean" || typeof v.incomplete !== "boolean" || typeof v.existingFleet !== "boolean") { setFailureCode("unsupported"); return; }
      setView(v); setForm(f => ({ ...f, coexistence: v.existingFleet ? "same-user-pilot" : "dedicated" }));
    }, e => { if (current(n)) setFailureCode(e.code || "unavailable"); }).finally(() => requests.current.delete(abort));
    const off = typeof window !== "undefined" ? window.AgendAuth?.onSessionEnd?.(() => {
      life.current++; for (const r of requests.current) r.abort(); setForm(defaults()); setReview(null); setProbe(null); setCreated(null); setFailureCode("denied");
      hold(false);
    }) : null;
    return () => { life.current++; off?.(); for (const r of requests.current) r.abort(); cancelRef(draft.current); cancelRef(probeRef.current); draft.current = null; probeRef.current = null; };
  }, []);
  useEffect(() => {
    const generation = ++caGeneration.current;
    setCaChecked(false); setFingerprints([]); setCaError(false);
    if (form.ca === "system" || !form.caPem) return;
    setupCaFingerprints(form.caPem).then(fps => { if (generation === caGeneration.current) setFingerprints(fps); }, () => { if (generation === caGeneration.current) setCaError(true); });
    return () => { caGeneration.current++; };
  }, [form.ca, form.caPem]);
  useEffect(() => {
    if (!created) return;
    const n = life.current, abort = new AbortController();
    let live = true, timer;
    requests.current.add(abort); setReadiness("checking");
    const checkReady = async () => {
      if (!live || !current(n)) return;
      try {
        const v = await send("", undefined, abort.signal);
        if (!live || !current(n)) return;
        const same = v?.v === 1 && v.initialized === true && v.runtime?.hubId === created.hubId && v.runtime?.webOrigin === created.webOrigin;
        if (same && v.runtime.state === "ready") { setReadiness("ready"); return; }
        // Missing fields on an older server never mean ready. M-5073 (A6): a Hub that is off names where to turn it on, and
        // this page keeps checking (read-only) until it is ready, whatever the state.
        const state = same ? v.runtime.state : null;
        // Prism (#5734): only "off" is the switch; "stopped" is also what a Hub that is shutting down reports.
        setReadiness(state === "starting" ? "checking" : state === "off" ? "notRunning" : "waiting");
        timer = setTimeout(checkReady, state === "starting" ? 2000 : RECHECK_MS);
      } catch (e) {
        if (!live || !current(n)) return;
        // No answer at all (no code): AgEnD itself, which serves this page, is not running.
        setReadiness(e?.code ? "waiting" : "agendDown");
        timer = setTimeout(checkReady, RECHECK_MS);
      }
    };
    void checkReady();
    return () => { live = false; clearTimeout(timer); abort.abort(); requests.current.delete(abort); };
  }, [created, readAttempt]);
  const update = (name, value) => {
    clearDraft(); setFailureCode("");
    if (["url", "ca"].includes(name)) { clearProbe(); setCaChecked(false); setFingerprints([]); }
    setForm(f => ({ ...f, [name]: value, ...(name === "url" ? { caPem: "" } : {}), ...(name === "address" ? derived(value, f) : DERIVED.includes(name) ? { own: [...new Set([...f.own, name])] } : {}) }));
  };
  // The answer's own values, without what was changed by hand; the listening address is known only after the lookup.
  const derived = (text, f) => { const a = setupAddress(text); return Object.fromEntries(DERIVED.filter(k => !f.own.includes(k)).map(k => [k, a?.[k] ?? ""])); };
  const addresses = Array.isArray(view?.addresses) ? view.addresses.filter(a => typeof a === "string" && a.length <= 64) : null;
  const listenOn = host => { clearDraft(); setFailureCode(""); setForm(f => ({ ...f, webHost: host, memberHost: host, own: [...new Set([...f.own, "webHost", "memberHost"])] })); };
  const checkAddress = () => run(async (n, signal) => {
    const a = setupAddress(form.address); if (!a) throw { code: "addressInvalid" };
    // Sign-ins are kept per host name, whatever the port: the Hub can't share the one this page is open at.
    if (typeof location !== "undefined" && a.host === location.hostname.replace(/^\[|\]$/g, "")) throw { code: "sameHost" };
    let hosts = { webHost: form.webHost.trim(), memberHost: form.memberHost.trim() };
    if (addresses && place?.host !== a.host) {
      const r = await send("/address", { host: a.host }, signal); if (!current(n)) return;
      if (!PLACES.includes(r?.place)) throw { code: "unsupported" };
      const known = typeof r.listen === "string" ? r.listen : addresses.length === 1 ? addresses[0] : "";
      hosts = Object.fromEntries(Object.entries(hosts).map(([k, v]) => [k, form.own.includes(k) ? v : known]));
      setForm(f => ({ ...f, ...hosts })); setPlace({ host: a.host, place: r.place });
      // Anything but a plain yes is said first; the next Continue goes on.
      if (r.place !== "here" && !(r.place === "self" && known)) { if (!hosts.webHost && !addresses.length) setDetail(true); return; }
    }
    if (!hosts.webHost || !hosts.memberHost) { setDetail(true); throw { code: "needListen" }; }
    if (!httpsOrigin(form.webOrigin.trim()) || !httpsOrigin(form.memberOrigin.trim()) || !validInt(form.webPort, 1, 65535) || !validInt(form.memberPort, 1, 65535) || Number(form.webPort) === Number(form.memberPort)) { setDetail(true); throw { code: "invalid" }; }
    setStep(2);
  });
  const field = (name, props = {}) => html`<${Field} name=${name} form=${form} update=${update} ...${props} />`;
  const select = (name, choices, hint) => html`<label class="field" for=${"hubSetup-" + name}>${hs(name)}<select id=${"hubSetup-" + name} value=${form[name]} onChange=${e => update(name, e.target.value)} required>
    ${choices.map(([value, key]) => html`<option value=${value}>${hs(key)}</option>`)}
    </select>${hint ? html`<small class="note">${hs(hint)}</small>` : null}</label>`;
  const next = e => {
    e.preventDefault(); if (running.current) return;
    if (step === 1) { void checkAddress(); return; }
    if (step === 2 && !directoryEndpoint(form.url.trim())) { setFailureCode("invalid"); return; }
    if (step === 2 && form.ca !== "system" && (!fingerprints.length || !caChecked || caError)) { setFailureCode("trust"); return; }
    setFailureCode(""); setStep(step + 1);
  };
  const prepare = e => { e.preventDefault(); void run(async (n, signal) => {
    if (form.ca !== "system" && (!caChecked || !fingerprints.length || caError)) throw { code: "trust" };
    const p = await send("/prepare", setupInput(form, fingerprints), signal);
    if (!current(n)) { cancelRef(p?.ref); return; }
    if (p?.v !== 1 || !REF.test(p.ref) || !httpsOrigin(p.webOrigin) || !httpsOrigin(p.memberOrigin) || !p.certificate?.fingerprint || !Number.isSafeInteger(p.expiresAt)) { cancelRef(p?.ref); throw { code: "unsupported" }; }
    draft.current = p.ref;
    try {
      const tested = await send("/test", { ref: p.ref }, signal);
      if (!current(n)) return;
      if (tested?.ok !== true) throw { code: "unavailable" };
      setReview(p); setForm(f => ({ ...f, bindPassword: "", keyPem: "" })); setStep(4);
    } catch (e) { clearDraft(); throw e; }
  }); };
  const inspect = () => void run(async (n, signal) => {
    clearProbe(); const p = await send("/ca/inspect", { url: form.url.trim() }, signal);
    if (!current(n)) { cancelRef(p?.ref); return; }
    if (!REF.test(p?.ref || "") || !p.certificate?.fingerprint256 || directoryEndpoint(p.server) !== directoryEndpoint(form.url.trim()) || !directoryEndpoint(p.server)) { cancelRef(p?.ref); throw { code: "unsupported" }; }
    probeRef.current = p.ref; setProbe(p);
  });
  const fetchCa = () => void run(async (n, signal) => {
    if (!probe || probeRef.current !== probe.ref) return;
    const ca = await send("/ca/fetch", { ref: probe.ref, fingerprint: probe.certificate.fingerprint256,
      ...(form.bindDn && form.bindPassword ? { bindDn: form.bindDn, bindPassword: form.bindPassword } : {}) }, signal);
    if (!current(n)) return;
    if (typeof ca?.caPem !== "string") throw { code: "unavailable" };
    clearProbe(); update("caPem", ca.caPem);
  });
  const commit = () => void run(async (n, signal) => {
    if (!review || draft.current !== review.ref || uncertain) return;
    const ref = draft.current; draft.current = null; // Never replay an ambiguous/consumed commit.
    hold(true);
    try {
      const r = await send("/commit", { ref }, signal);
      if (!current(n)) return;
      if (r?.ok !== true || typeof r.hubId !== "string" || !r.hubId || r.webOrigin !== review.webOrigin) throw { code: "uncertain" };
      setCreated({ hubId: r.hubId, webOrigin: review.webOrigin }); setReview(null); setForm(defaults());
    } catch (e) {
      // A refusal the server answered created nothing: let the card go. No answer (or an unexpected one) may have created the Hub: the
      // card stays, saying so.
      if (e?.code && e.code !== "uncertain") hold(false);
      if (current(n)) { setUncertain(true); setReview(null); setForm(defaults()); setFailureCode("uncertain"); }
    }
  });
  const cancel = () => { clearDraft(); clearProbe(); setForm({ ...defaults(), coexistence: view?.existingFleet ? "same-user-pilot" : "dedicated" }); setPlace(null); setDetail(false); setStep(0); setFailureCode(""); };
  const blocked = view?.initialized ? "initialized" : view?.incomplete ? "incomplete" : "";
  const message = error === "unsupported" || error === "caInvalid" || error === "uncertain" ? hs(error) : setupError(error, form.administratorLogin);
  const answer = setupAddress(form.address);
  // The form is longer than a phone: an error, above it, comes into view.
  const errorAt = useRef(null);
  useEffect(() => { if (error) errorAt.current?.scrollIntoView?.({ block: "center" }); }, [error]);
  const titles = ["title", "hub", "directory", "administrator", "review"];
  return html`<section class="card s-group hub-setup" id="hub-setup"><h3>${hs(created ? "created" : "title")}</h3>
    <p class="note">${created ? readyText("hint") : hs("hint")}</p>
    ${!view && !error ? html`<${Skeleton} variant="form" lines=${2} />` : null}
    ${error ? html`<div ref=${errorAt}><${ErrorState} message=${message} /></div>` : null}
    ${blocked || uncertain || error === "unsupported" || (!view && error) ? html`<p class="note">${blocked ? hs(blocked) : ""}</p><div class="s-row"><a class="btn" href="/settings/hub">${hs("reload")}</a></div>` : null}
    ${created ? html`<p class="note" role="status">${readyText(readiness)}</p>
      <div class="s-row">${readiness === "ready" ? html`<a class="btn btn-primary" href=${created.webOrigin + "/ui/hub"} target="_blank" rel="noopener noreferrer">${hs("open")}</a>`
        : readiness === "waiting" ? html`<button type="button" class="btn" onClick=${() => setReadAttempt(n => n + 1)}>${readyText("check")}</button>` : null}</div>` : null}
    ${view && !blocked && !created && !uncertain && !error?.match(/^(unsupported|denied|host_session_required)$/) ? step === 0 ? html`<div class="s-row"><button class="btn" onClick=${() => setStep(1)}>${hs("start")}</button></div>` : html`
      <p class="note" role="status">${step} / 4 · ${hs(titles[step])}</p>
      <form class="form" onSubmit=${step === 3 ? prepare : step === 4 ? e => e.preventDefault() : next}>
      <fieldset class="form" disabled=${busy}>
      ${step === 1 ? html`${field("name", { required: false, max: HUB_NAME_MAX, hint: "nameHint" })}${field("address", { hint: "addressExample" })}
        ${addresses?.length ? html`<div class="field-row hub-setup-here"><span class="note">${hs("addressHere")}</span>${addresses.map(a => html`<button type="button" class="btn btn-sm mono" key=${a} onClick=${() => update("address", a.includes(":") ? `[${a}]` : a)}>${a}</button>`)}</div>` : null}
        ${answer ? html`<p class="note hub-setup-plan" role="status">${hs("plan", form.webOrigin, form.memberOrigin)}${form.webHost && form.webHost === form.memberHost ? html`<br />${hs("planListen", form.webHost, form.webPort, form.memberPort)}` : null}${answer.port < 1024 ? html`<br />${hs("planProxy", answer.port, form.webPort)}` : null}</p>` : null}
        ${view.existingFleet ? html`<p class="note">${hs("besideFleet")}</p>` : null}
        <details class="s-ui-disclosure" open=${detail} onToggle=${e => setDetail(e.target.open)} onInvalidCapture=${() => setDetail(true)}><summary>${hs("addressDetail")}</summary><div class="s-disclosure-body form">
        <div class="grid2">${field("webOrigin", { type: "url", required: false })}${field("memberOrigin", { type: "url", required: false })}</div><p class="note">${hs("addressHint")}</p>
        <div class="grid2">${field("webHost", { required: false })}${field("webPort", { type: "number", min: 1, maxNumber: 65535, required: false })}${field("memberHost", { required: false })}${field("memberPort", { type: "number", min: 1, maxNumber: 65535, required: false })}</div><p class="note">${hs("listenHint")}</p>
        ${select("coexistence", [["dedicated", "dedicated"], ["same-user-pilot", "shared"]], "coexistenceHint")}</div></details>
        ${select("certificate", [["generate", "generate"], ["import", "import"]], "certificateHint")}
        ${form.certificate === "import" ? html`${field("certPem", { multiline: true, max: 65536 })}${field("keyPem", { multiline: true, max: 16384 })}` : null}` : null}
      ${step === 2 ? html`<div class="grid2">${field("realm", { max: 64, hint: "realmHint" })}${select("profile", [["ad", "ad"], ["openldap", "openldap"]])}</div>${field("url", { type: "url" })}${field("baseDn", { max: 1024 })}${field("bindDn", { max: 1024 })}${field("bindPassword", { type: "password", max: 4096, hint: "secretHint" })}
        ${select("ca", [["system", "system"], ["paste", "paste"], ["fetch", "fetch"]])}
        ${form.ca === "fetch" ? html`<p class="note">${hs("inspectHint")}</p><div class="s-row"><button class="btn" type="button" disabled=${!form.url} onClick=${inspect}>${hs("inspect")}</button></div>
          ${probe ? html`<div class="form"><p class="note">${probe.server}</p><label class="field">${hs("leaf")}<${Fingerprint} value=${probe.certificate.fingerprint256} /></label><p class="note">${probe.certificate.subject}</p><p class="note">${probe.certificate.issuer}</p><p class="note">${hs("validTo")}: ${probe.certificate.validTo}</p>
            <div class="s-row"><button class="btn btn-primary" type="button" onClick=${fetchCa}>${hs("fetchConfirm")}</button><button class="btn" type="button" onClick=${clearProbe}>${hs("stop")}</button></div></div>` : null}` : null}
        ${form.ca === "paste" ? field("caPem", { multiline: true, max: 65536 }) : null}
        ${form.ca !== "system" && fingerprints.length ? html`<div class="form"><p class="note">${hs("caHint")}</p>${fingerprints.map(fp => html`<${Fingerprint} value=${fp} />`)}<label class="check"><input type="checkbox" class="s-ui-toggle" checked=${caChecked} onChange=${e => setCaChecked(e.target.checked)} />${hs("caConfirm")}</label></div>` : null}
        ${caError ? html`<p class="err" role="alert">${hs("caInvalid")}</p>` : null}
        <details class="s-ui-disclosure"><summary>${hs("advanced")}</summary><div class="s-disclosure-body form">${field("loginAttribute", { required: false, max: 64 })}${field("userFilter", { required: false, max: 4096 })}${field("timeoutMs", { type: "number", min: 500, maxNumber: 30000 })}</div></details>` : null}
      ${step === 3 ? html`${field("administratorLogin", { max: 256, hint: "adminHint" })}<div class="grid2">${field("contentDays", { type: "number", min: 1, maxNumber: 3650 })}${field("eventDays", { type: "number", min: 1, maxNumber: 3650 })}</div>` : null}
      ${step === 4 && review ? html`<p class="note">${hs("tested")}</p><div class="form">${[
          ["name", form.name.trim() || "AgEnD Hub"], ["webOrigin", review.webOrigin], ["memberOrigin", review.memberOrigin],
          ["webHost", form.webHost + ":" + form.webPort], ["memberHost", form.memberHost + ":" + form.memberPort],
          ["coexistence", hs(form.coexistence === "dedicated" ? "dedicated" : "shared")], ["administratorLogin", review.administrator],
          ["browserFingerprint", review.certificate.fingerprint], ["validTo", review.certificate.validTo], ["contentDays", form.contentDays], ["eventDays", form.eventDays]
        ].map(([key, value]) => html`<div class="kv"><span class="k">${hs(key)}</span><span class="v mono">${key === "browserFingerprint" ? html`<${Fingerprint} value=${value} />` : value}</span></div>`)}</div>
        <details class="s-ui-disclosure" open><summary>${hs("directory")}</summary><div class="s-disclosure-body form">${[
          ["url", directoryEndpoint(form.url.trim())], ["realm", form.realm.trim()], ["profile", hs(form.profile)], ["baseDn", form.baseDn.trim()], ["bindDn", form.bindDn.trim()],
          ["bindPassword", hs("provided")], ...(form.loginAttribute.trim() ? [["loginAttribute", form.loginAttribute.trim()]] : []),
          ...(form.userFilter.trim() ? [["userFilter", form.userFilter.trim()]] : []), ["timeoutMs", form.timeoutMs]
        ].map(([key, value]) => html`<div class="kv"><span class="k">${hs(key)}</span><span class="v mono">${value}</span></div>`)}
        <div class="kv"><span class="k">${hs("ca")}</span><span class="v">${form.ca === "system" ? hs("system") : html`<span>${fingerprints.map(fp => html`<${Fingerprint} value=${fp} />`)}</span>`}</span></div>
        </div></details>
        <p class="note">${hs("expires")}: ${dateTimeText(review.expiresAt)}</p><p class="note">${hs("reviewHint")}</p>` : null}
      ${/* Right above the buttons: that is where Continue was pressed. */ ""}
      ${step === 1 && answer && place?.host === answer.host && PLACE_TEXT[place.place] ? html`<div class="form hub-setup-place"><p role="alert">${hs(PLACE_TEXT[place.place], answer.host)}</p>
        ${place.place !== "this-computer" && addresses?.length > 1 ? html`<label class="field" for="hubSetup-listenOn">${hs("listenOn")}<select id="hubSetup-listenOn" value=${form.webHost} onChange=${e => listenOn(e.target.value)} required>
          ${form.webHost && addresses.includes(form.webHost) ? null : html`<option value=${form.webHost}>${form.webHost}</option>`}${addresses.map(a => html`<option value=${a}>${a}</option>`)}</select></label>` : null}</div>` : null}
      <div class="s-row">
        ${step > 1 ? html`<button class="btn" type="button" onClick=${() => { clearDraft(); setFailureCode(""); setStep(step === 4 ? (form.certificate === "import" ? 1 : 2) : step - 1); }}>${hs("back")}</button>` : null}
        ${step < 4 ? html`<button class="btn btn-primary" type="submit">${hs(step === 3 ? "test" : "next")}</button>` : html`<button class="btn btn-primary" type="button" disabled=${!review} onClick=${commit}>${hs("create")}</button>`}
        <button class="btn btn-ghost" type="button" onClick=${cancel}>${hs("cancel")}</button>
      </div></fieldset></form>${busy ? html`<p class="note" role="status">${hs(step === 4 ? "creating" : step === 1 ? "checkingAddress" : "testing")}</p>` : null}` : null}
  </section>`;
}
