// One disclosure for status strips. Actions are siblings of the trigger so they
// retain their own focus, confirmation and permission checks.
import { html, useId, useState } from "./app-html.js";
import { register, t } from "./app-i18n.js";
import { Icon } from "./ui-icons.js";

register("topNotice", {
  en: { details: "Details", hide: "Hide" },
  "zh-TW": { details: "詳細資料", hide: "收起" },
});

export function TopNotice({ summary, narrow, mark, actions, progress, children, cls = "", role = "status" }) {
  const id = useId();
  const [mode, setMode] = useState("closed");
  const open = mode !== "closed";
  const close = () => setMode("closed");
  const preview = () => setMode(m => m === "closed" ? "preview" : m);
  return html`<div class=${`top-notice ${cls}${open ? " expanded" : ""}`} role=${role} data-trust="status"
    onMouseLeave=${e => { if (mode === "preview" && !e.currentTarget.contains(document.activeElement)) close(); }}
    onFocusOut=${e => { if (mode === "preview" && !e.currentTarget.contains(e.relatedTarget)) close(); }}
    onKeyDown=${e => {
      if (open && e.key === "Escape") {
        e.stopPropagation();
        e.currentTarget.querySelector(".notice-trigger")?.focus();
        close();
      }
    }}>
    <button type="button" class="notice-trigger" aria-expanded=${String(open)} aria-controls=${id}
      onMouseEnter=${() => { if (globalThis.matchMedia?.("(hover: hover)").matches) preview(); }}
      onFocus=${e => { if (e.currentTarget.matches?.(":focus-visible")) preview(); }}
      onClick=${() => setMode(mode === "pinned" ? "closed" : "pinned")}>
      ${mark}
      ${narrow ? html`<span class="notice-wide">${summary}</span><span class="notice-small">${narrow}</span>` : html`<span>${summary}</span>`}
      <span class="sr-only">${t(open ? "topNotice.hide" : "topNotice.details")}</span><${Icon} name="chevron" size=${14} />
    </button>
    ${actions}
    ${progress}
    <div id=${id} class="notice-detail" hidden=${!open}>${children}</div>
  </div>`;
}
