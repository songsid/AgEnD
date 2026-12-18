import { html, useState } from "/assets/app-html.js";
import { t } from "/assets/app-i18n.js";
import { textLinkSegments } from "/assets/app-route.js";
import { usageCreditsActions, usageCreditsTitle, usageCreditsDetail, kindClass, showRawLabel } from "./usage-credits-card.js";
import { promptClock } from "/assets/prompt-words.js";

function PromptText({ action, busy, answer }) {
  const [text, setText] = useState("");
  return html`<form class="prompt-text" onSubmit=${e => { e.preventDefault(); if (text.trim() && !busy) answer(action.id, text); }}>
    <input type="text" maxlength="4000" aria-label=${action.label} placeholder=${t("chat.promptTextPlaceholder")} value=${text} disabled=${busy}
      onInput=${e => setText(e.currentTarget.value)} />
    <button type="submit" class="btn" disabled=${busy || !text.trim()}>${t("chat.promptTextSend")}</button>
  </form>`;
}

export function PromptCard({ prompt, answer, title, busy = false, confirming = false, skipAction, compact = false, motion = "" }) {
  // #5501: "leave" — the card is going: it fades, then its height collapses (chat-motion.css); inert meanwhile.
  const gone = motion === "leave", mo = gone ? " prompt-leave" : "";
  const expiry = typeof prompt.expiresAt === "number" ? new Date(prompt.expiresAt) : null;
  const when = expiry && Number.isFinite(expiry.getTime())
    ? html`<time class="muted" dateTime=${expiry.toISOString()}>${t("webPrompt.until", promptClock(expiry))}</time>`
    : null;
  if (prompt.kind === "status") return html`<div class=${`prompt${mo}`} role="group" inert=${gone}>
    <div class="txt">${t("webPrompt.settings", `${prompt.platform === "discord" ? "Discord" : "Telegram"} · General`)}</div>
    <div class="txt">${t("webPrompt.settingsHint")} ${when}</div>
  </div>`;
  if (prompt.resolved) return html`<div class=${`prompt done${mo}`} inert=${gone}><div class="txt">${prompt.outcome || t("chat.promptGone")}</div></div>`;
  const credits = prompt.view?.kind === "usage-credits" ? prompt.view : null;
  const heading = credits ? usageCreditsTitle(credits, { named: !compact }) : title;
  const actions = (credits ? usageCreditsActions(credits, prompt.actions) : prompt.actions || []).filter(a => a.id !== skipAction);
  return html`<div class=${`prompt${credits ? " prompt-usage-credits" : ""}${mo}`} role="group" inert=${gone} aria-label=${heading || prompt.text}>
    ${heading ? html`<div class="txt"><strong>${heading}</strong></div>` : null}
    ${credits ? html`<div class="txt prompt-detail">${usageCreditsDetail(credits)}</div>
      <details class="n-raw"><summary>${showRawLabel()}</summary><pre class="n-raw-text">${credits.raw || prompt.text}</pre></details>`
      : html`<div class="txt">${textLinkSegments(prompt.text, prompt.links).map(segment => segment.href
        ? html`<a data-trust="link" class="st-link" href=${segment.href}>${segment.text}</a>` : segment.text)}</div>`}
    ${when}
    <div class="acts">
      ${actions.filter(a => !a.input).map(a => html`<button key=${a.id} type="button" class=${`btn${compact || credits ? " btn-sm" : ""}${credits ? kindClass(a.kind) : ""}`}
        disabled=${busy} onClick=${() => answer(a.id)}>${a.label}${a.hint ? html`<span class="btn-hint">${a.hint}</span>` : null}</button>`)}
      ${busy && !confirming ? html`<span class="wait">${t("chat.promptAnswering")}</span>` : null}
    </div>
    ${actions.filter(a => a.input).map(a => html`<${PromptText} key=${a.id} action=${a} busy=${busy} answer=${answer} />`)}
  </div>`;
}
