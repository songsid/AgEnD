import { html, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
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

/**
 * M-5898: a part of the card that scrolls when it is long: what is asked, so its answers stay in view under it, and the
 * card itself where even the answers don't fit. While there is more below, its end fades. `stop` (text with nothing to
 * focus in it): while it scrolls, the Tab key stops on it (Safari makes no scroller focusable by itself).
 */
function Scrolls({ stop = false, children, ...rest }) {
  const box = useRef(null);
  const measure = () => {
    const el = box.current; if (!el) return;
    if (stop) el.style.setProperty("--prompt-q-all", `${el.scrollHeight}px`);   // a short question keeps its own height
    const more = el.scrollHeight - el.clientHeight;
    el.toggleAttribute("data-more-below", el.clientHeight > 0 && more - el.scrollTop > 1);
    if (stop && el.clientHeight > 0 && more > 1) el.setAttribute("tabindex", "0"); else el.removeAttribute("tabindex");
  };
  useLayoutEffect(measure);
  useLayoutEffect(() => {   // the phone turns, the keyboard opens: a new height without a new card
    const watch = typeof ResizeObserver === "function" && box.current ? new ResizeObserver(measure) : null;
    watch?.observe(box.current);
    return () => watch?.disconnect();
  }, []);
  return html`<div ...${rest} ref=${box} onScroll=${measure}>${children}</div>`;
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
  return html`<${Scrolls} class=${`prompt${credits ? " prompt-usage-credits" : ""}${mo}`} role="group" inert=${gone} aria-label=${heading || prompt.text}>
    <${Scrolls} class="prompt-q" stop=${true}>
    ${heading ? html`<div class="txt"><strong>${heading}</strong></div>` : null}
    ${credits ? html`<div class="txt prompt-detail">${usageCreditsDetail(credits)}</div>
      <details class="n-raw"><summary>${showRawLabel()}</summary><pre class="n-raw-text">${credits.raw || prompt.text}</pre></details>`
      : html`<div class="txt">${textLinkSegments(prompt.text, prompt.links).map(segment => segment.href
        ? html`<a data-trust="link" class="st-link" href=${segment.href}>${segment.text}</a>` : segment.text)}</div>`}
    ${when}
    <//>
    <div class="acts">
      ${actions.filter(a => !a.input).map(a => html`<button key=${a.id} type="button" class=${`btn${compact || credits ? " btn-sm" : ""}${credits ? kindClass(a.kind) : ""}`}
        disabled=${busy} onClick=${() => answer(a.id)}>${a.label}${a.hint ? html`<span class="btn-hint">${a.hint}</span>` : null}</button>`)}
      ${busy && !confirming ? html`<span class="wait">${t("chat.promptAnswering")}</span>` : null}
    </div>
    ${actions.filter(a => a.input).map(a => html`<${PromptText} key=${a.id} action=${a} busy=${busy} answer=${answer} />`)}
  <//>`;
}
