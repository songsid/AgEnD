// M-5856: Administration → This Hub → External addresses — rolling 1h/24h usage per external address, top coarse
// networks (/24 or /64, never full IPv4), active spike alerts, and the Hub-wide hourly verification-code email cap.
import { html, useEffect, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
import { lang, register, t } from "/assets/app-i18n.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { clockFormat } from "/assets/clock-text.js";

register("hubExternalUsage", {
  en: {
    title: "External address activity",
    lead: "Rolling 1-hour and 24-hour counts per external address. Networks are masked to /24 or /64 and kept for 24 hours.",
    refresh: "Refresh",
    failed: "Couldn't load external-address usage.",
    none: "No external address is configured.",
    gateOn: "Email verification on",
    gateOff: "Email verification off",
    capTitle: "Hub-wide external code limit",
    capUsed: "External verification codes sent in the last hour: {0} / {1}",
    capPaused: "External verification-code emails are paused until {0}. Normal Hub emails and registered browsers keep working.",
    capLabel: "Max external verification-code emails per hour (5–1000)",
    capSave: "Save limit",
    capSaved: "Limit saved ({0}/hour).",
    capInvalid: "Enter a whole number from 5 to 1000.",
    capFailed: "Couldn't save the limit. Try again.",
    spikeHeading: "Active alerts (last hour)",
    spike_cap_hit: "Hub-wide limit reached ({0}/hour): external verification-code sends are paused.",
    spike_codes_sent: "{0}: {1} verification codes sent in the last hour.",
    spike_unknown_names: "{0}: {1} requests named no account in the last hour.",
    spike_rate_limited: "{0}: {1} requests hit a rate limit in the last hour.",
    spike_codes_failed: "{0}: {1} verification or send failures in the last hour.",
    spike_limits_full: "{0}: rate-limit tables filled up in the last hour.",
    spike_limits_full_hub: "Hub rate-limit tables filled up in the last hour.",
    colMetric: "Activity",
    col1h: "1h",
    col24h: "24h",
    codesSent: "Codes sent",
    codesVerified: "Verified",
    codesFailed: "Failed",
    unknownNames: "Unknown names",
    rateLimited: "Rate-limited",
    newBrowsers: "New browsers",
    signIns: "Sign-ins",
    topNetworks1h: "Top networks (1h, /24 or /64)",
    topNetworks24h: "Top networks (24h, /24 or /64)",
    noNetworks: "None",
  },
  "zh-TW": {
    title: "外部位址使用狀況",
    lead: "每個外部位址過去 1 小時與 24 小時的用量統計。來源網段一律遮罩為 /24 或 /64，僅保留 24 小時。",
    refresh: "重新整理",
    failed: "無法載入外部位址用量。",
    none: "尚未設定任何外部位址。",
    gateOn: "已開啟電子郵件驗證",
    gateOff: "未開啟電子郵件驗證",
    capTitle: "Hub 全域外部驗證碼上限",
    capUsed: "過去 1 小時已寄出的外部驗證碼：{0} / {1}",
    capPaused: "外部驗證碼寄信已暫停至 {0}。一般 Hub 通知信和已登記的瀏覽器照常運作。",
    capLabel: "每小時外部驗證碼寄信上限（5–1000）",
    capSave: "儲存上限",
    capSaved: "已儲存上限（每小時 {0} 封）。",
    capInvalid: "請輸入 5 到 1000 之間的整數。",
    capFailed: "無法儲存上限，請再試一次。",
    spikeHeading: "目前警示（過去 1 小時）",
    spike_cap_hit: "已達 Hub 全域上限（每小時 {0} 封）：外部驗證碼寄信已暫停。",
    spike_codes_sent: "{0}：過去 1 小時寄出 {1} 封驗證碼。",
    spike_unknown_names: "{0}：過去 1 小時有 {1} 次查無此帳號的要求。",
    spike_rate_limited: "{0}：過去 1 小時有 {1} 次被限速。",
    spike_codes_failed: "{0}：過去 1 小時有 {1} 次驗證或寄送失敗。",
    spike_limits_full: "{0}：過去 1 小時限流表已滿。",
    spike_limits_full_hub: "過去 1 小時 Hub 限流表已滿。",
    colMetric: "項目",
    col1h: "1 小時",
    col24h: "24 小時",
    codesSent: "寄出的驗證碼",
    codesVerified: "驗證成功",
    codesFailed: "失敗",
    unknownNames: "查無此帳號",
    rateLimited: "被限速",
    newBrowsers: "新登記的瀏覽器",
    signIns: "登入次數",
    topNetworks1h: "主要來源網段（1 小時，/24 或 /64）",
    topNetworks24h: "主要來源網段（24 小時，/24 或 /64）",
    noNetworks: "沒有",
  },
});

const heu = (key, ...args) => t(`hubExternalUsage.${key}`, ...args);
const hostOf = (origin) => String(origin || "").replace(/^https:\/\//, "");
const clock = (ms) => clockFormat({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const METRICS = ["codesSent", "codesVerified", "codesFailed", "unknownNames", "rateLimited", "newBrowsers", "signIns"];

function spikeLine(spike) {
  const host = hostOf(spike.origin);
  if (spike.kind === "cap_hit") return heu("spike_cap_hit", spike.capPerHour ?? spike.threshold);
  if (spike.kind === "limits_full") return host ? heu("spike_limits_full", host) : heu("spike_limits_full_hub");
  return heu(`spike_${spike.kind}`, host, spike.count1h);
}

function CapMeter({ sent, cap }) {
  const bar = useRef(null);
  const pct = cap > 0 ? Math.min(100, Math.max(0, Math.round((sent / cap) * 100))) : 0;
  const cls = pct >= 100 ? "crit" : pct >= 70 ? "warn" : "";
  useLayoutEffect(() => { if (bar.current) bar.current.style.width = `${pct}%`; }, [pct]);
  return html`<div class="u-meter hub-ext-meter" role="progressbar" aria-valuenow=${sent} aria-valuemin=${0} aria-valuemax=${cap}>
    <div ref=${bar} class=${`u-fill ${cls}`} data-zero=${pct <= 0 ? "" : undefined}></div>
  </div>`;
}

export function HubExternalUsage({ client, scope }) {
  const [read, setRead] = useState(null);
  const [capInput, setCapInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const newest = useRef(0);

  const load = async () => {
    const mine = ++newest.current;
    const r = await Promise.resolve(client.externalUsage(scope)).catch(() => ({ ok: false }));
    if (mine !== newest.current) return;
    setRead((old) => (r.ok || !old?.ok ? r : old));
    if (r.ok && typeof r.capPerHour === "number") setCapInput(String(r.capPerHour));
  };

  useEffect(() => { void load(); return () => { newest.current++; }; }, [client, scope]);

  if (!read) return html`<section class="card" id="hub-external-usage"><${Skeleton} variant="rows" lines=${4} /></section>`;
  if (!read.ok) return html`<section class="card" id="hub-external-usage"><h3>${heu("title")}</h3><${ErrorState} message=${heu("failed")} onRetry=${() => load()} /></section>`;

  const num = new Intl.NumberFormat(lang() === "zh-TW" ? "zh-TW" : "en-US");
  const addresses = Array.isArray(read.addresses) ? read.addresses : [];
  const spikes = Array.isArray(read.activeSpikes) ? read.activeSpikes : [];
  const parsedCap = Number(capInput);
  const capValid = Number.isInteger(parsedCap) && parsedCap >= 5 && parsedCap <= 1000;
  const capChanged = capValid && parsedCap !== read.capPerHour;

  const saveCap = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!capValid) { setFeedback({ ok: false, text: heu("capInvalid") }); return; }
    if (!capChanged) return;
    setBusy(true); setFeedback(null);
    const r = await Promise.resolve(client.saveExternalCodeCap(scope, parsedCap)).catch(() => ({ ok: false }));
    if (r.ok) {
      setRead(r);
      setCapInput(String(r.capPerHour));
      setFeedback({ ok: true, text: heu("capSaved", num.format(r.capPerHour)) });
    } else {
      setFeedback({ ok: false, text: heu("capFailed") });
    }
    setBusy(false);
  };

  return html`<section class="card hub-ext" id="hub-external-usage" data-external-usage="1">
    <div class="hub-ext-head">
      <h3>${heu("title")}</h3>
      <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => void load()}>${heu("refresh")}</button>
    </div>
    <p class="note">${heu("lead")}</p>

    ${read.externalSendsPaused || spikes.length ? html`<div class="hub-ext-alert" role="alert">
      <strong>${heu("spikeHeading")}</strong>
      ${read.externalSendsPaused && read.pausedUntil ? html`<p>${heu("capPaused", clock(read.pausedUntil))}</p>` : null}
      ${spikes.length ? html`<ul>${spikes.map((s, i) => html`<li key=${`${s.origin}:${s.kind}:${i}`}>${spikeLine(s)}</li>`)}</ul>` : null}
    </div>` : null}

    <div class="hub-ext-cap">
      <h4>${heu("capTitle")}</h4>
      <p class="note">${heu("capUsed", num.format(read.codesSent1h ?? 0), num.format(read.capPerHour ?? 60))}</p>
      <${CapMeter} sent=${read.codesSent1h ?? 0} cap=${read.capPerHour ?? 60} />
      ${read.canEditCap !== false ? html`<form class="hub-ext-cap-form" onSubmit=${saveCap}>
        <label class="field">
          <span>${heu("capLabel")}</span>
          <input id="hub-ext-cap-input" type="number" min="5" max="1000" step="1" value=${capInput} disabled=${busy}
            onInput=${(e) => { setCapInput(e.currentTarget.value); setFeedback(null); }} />
        </label>
        <button type="submit" class="btn btn-primary" disabled=${busy || !capChanged}>${heu("capSave")}</button>
      </form>` : null}
      ${feedback ? html`<p role=${feedback.ok ? "status" : "alert"} class=${feedback.ok ? "note" : "err"}>${feedback.text}</p>` : null}
    </div>

    ${!addresses.length ? html`<${Empty} icon="view" title=${heu("none")} />`
      : html`<div class="hub-ext-list">${addresses.map((addr) => html`<article class="hub-ext-addr" key=${addr.origin} data-origin=${addr.origin}>
        <div class="hub-ext-addr-head">
          <code class="hub-ext-host">${hostOf(addr.origin)}</code>
          <span class=${`tag ${addr.gated ? "ok" : "warn"}`}>${heu(addr.gated ? "gateOn" : "gateOff")}</span>
        </div>
        <table class="hub-ext-table">
          <thead><tr><th scope="col">${heu("colMetric")}</th><th scope="col">${heu("col1h")}</th><th scope="col">${heu("col24h")}</th></tr></thead>
          <tbody>
            ${METRICS.map((m) => html`<tr key=${m}>
              <th scope="row">${heu(m)}</th>
              <td>${num.format(addr.last1h?.[m] ?? 0)}</td>
              <td>${num.format(addr.last24h?.[m] ?? 0)}</td>
            </tr>`)}
          </tbody>
        </table>
        <div class="hub-ext-nets">
          <div>
            <h5>${heu("topNetworks1h")}</h5>
            ${addr.topNetworks1h?.length ? html`<ul>${addr.topNetworks1h.map((n) => html`<li key=${n.network}><code>${n.network}</code><span>${num.format(n.count)}</span></li>`)}</ul>`
              : html`<p class="note">${heu("noNetworks")}</p>`}
          </div>
          <div>
            <h5>${heu("topNetworks24h")}</h5>
            ${addr.topNetworks24h?.length ? html`<ul>${addr.topNetworks24h.map((n) => html`<li key=${n.network}><code>${n.network}</code><span>${num.format(n.count)}</span></li>`)}</ul>`
              : html`<p class="note">${heu("noNetworks")}</p>`}
          </div>
        </div>
      </article>`)}</div>`}
  </section>`;
}
