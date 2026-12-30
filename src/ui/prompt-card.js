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

/** M-5898: marks a box that scrolls while there is more below (its end fades: app.css), and tells `then` after each measure. */
function useMoreBelow(box, then) {
  const measure = () => {
    const el = box.current; if (!el) return;
    const over = el.clientHeight > 0 ? el.scrollHeight - el.clientHeight : 0, below = over - el.scrollTop > 1;
    el.toggleAttribute("data-more-below", below); then?.(el, over > 1, below);
  };
  const latest = useRef(measure); latest.current = measure;
  useLayoutEffect(measure);
  useLayoutEffect(() => {   // the phone turns, the keyboard opens, the question opens: a new height without a new card
    const el = box.current, watch = typeof ResizeObserver === "function" && el ? new ResizeObserver(() => latest.current()) : null;
    if (watch) for (const x of [el, ...el.children]) watch.observe(x);
    return () => watch?.disconnect();
  }, []);
  return measure;
}

/** The card: where even the answers don't fit under the question, it scrolls as a whole. */
function CardBox({ children, ...rest }) {
  const box = useRef(null), measure = useMoreBelow(box, (el, over) => el.toggleAttribute("data-scrolls", over));   // app.css: who keeps a swipe
  return html`<div ...${rest} ref=${box} onScroll=${measure}>${children}</div>`;
}

/**
 * What is asked. In the chat a long one scrolls here, so its answers stay in view under it. A person must be able to read
 * all of it before an answer: "Show more", a tap on it, or Enter / Space opens it to its full height (the card then
 * scrolls as a whole, from the same place); "Show less", or a second tap, folds it back.
 */
function PromptQuestion({ children }) {
  const box = useRef(null), from = useRef(0), [open, setOpen] = useState(false), [below, setBelow] = useState(false);
  const measure = useMoreBelow(box, (el, over, more) => {
    if (!open) el.style.setProperty("--prompt-q-all", `${el.scrollHeight}px`);   // a short question keeps its own height
    if (over) el.setAttribute("tabindex", "0"); else if (!open) el.removeAttribute("tabindex");   // Safari makes no scroller focusable by itself
    setBelow(more);
  });
  useLayoutEffect(() => { const card = box.current?.parentNode; if (card) card.scrollTop = open ? from.current : 0; }, [open]);
  const toggle = () => { const el = box.current; if (!open && !(el && el.scrollHeight - el.clientHeight > 1)) return; from.current = el ? el.scrollTop : 0; setOpen(!open); };
  const tap = (e) => { if (e.target.closest?.("a, button, summary, .n-raw-text") || String(globalThis.getSelection?.() || "")) return; toggle(); };
  const key = (e) => { if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return; e.preventDefault(); toggle(); };
  return html`<div class=${`prompt-q${open ? " open" : ""}`} ref=${box} onScroll=${measure} onClick=${tap} onKeyDown=${key}>${children}</div>
    ${open || below ? html`<button type="button" class="prompt-more" aria-expanded=${open ? "true" : "false"} onClick=${toggle}>${t(open ? "chat.showLess" : "chat.showMore")}</button>` : null}`;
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
  return html`<${CardBox} class=${`prompt${credits ? " prompt-usage-credits" : ""}${mo}`} role="group" inert=${gone} aria-label=${heading || prompt.text}>
    <${PromptQuestion}>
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
