/**
 * M-5487: "Finish setup": setup is complete once the first agent has answered. At the top of that agent's chat, for this
 * computer's admin, and only after a setup begun by a version that keeps its progress (the status frame's `setup`).
 * The sentences come from the host (setup-check.ts), so they are the command line's own.
 *
 * Nothing moves while its state changes: the card has one fixed height, its first button stays where it is, and once the
 * answer is there it keeps its place until the person closes it or leaves the chat. "Later" is kept on the host, for good;
 * Settings → AI accounts & keys keeps the way back.
 */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { lang, register, t } from "/assets/app-i18n.js";
import { appStore, guestPage, useStore } from "/assets/app-store.js";
import { useLease } from "/assets/app-ctx.js";
import { sectionPath } from "/assets/app-route.js";
import { useCanCreate } from "/assets/app-shell.js";
import { Icon } from "/assets/ui-icons.js";
import { toast } from "/assets/ui-toast.js";

register("setupFinish", {
  en: {
    title: "Finish setup", ask: "Ask now", again: "Try again", later: "Later", close: "Close", accounts: "AI accounts & keys",
    putAway: "You can finish setup any time under Settings → AI accounts & keys.",
    unreachable: "AgEnD didn't respond. Please try again.",
  },
  "zh-TW": {
    title: "完成設定", ask: "現在就問", again: "再試一次", later: "稍後", close: "關閉", accounts: "AI 帳號與金鑰",
    putAway: "之後隨時可以到「設定 → AI 帳號與金鑰」完成設定。",
    unreachable: "AgEnD 沒有回應，請再試一次。",
  },
});
const tr = key => t(`setupFinish.${key}`);
const running = view => view.state === "waiting" || view.state === "asked";
// The host refuses every request that came over the public link, an admin's too.
const overPublicLink = () => typeof document !== "undefined" && document.body?.dataset.publicLink === "1";

/** `name`: the chat it stands in. Without one: Settings, which shows it also after "Later". */
export function SetupFinishCard({ name = null }) {
  const app = useStore(appStore), setup = app.setup || null, inChat = name !== null;
  const may = useCanCreate() && !guestPage() && !overPublicLink();   // an admin's session, on this computer's own address
  const wanted = may && !!setup && (!inChat || (setup.agent === name && !setup.later));
  const [held, setHeld] = useState(false), [closed, setClosed] = useState(false);
  useEffect(() => { if (wanted) setHeld(true); }, [wanted]);
  // Once shown it stays through the answer (the frame's `setup` is gone then); "Later" on another page takes it away.
  if (closed || !may || !(wanted || (held && !setup))) return null;
  return html`<${Card} inChat=${inChat} onClose=${() => setClosed(true)} />`;
}

function Card({ inChat, onClose }) {
  const lease = useLease("setup-finish"), [view, setView] = useState(null), [busy, setBusy] = useState(false), [refused, setRefused] = useState(false);
  const flight = useRef(0), language = lang();
  const call = async (path, method, agent) => {
    const mine = ++flight.current;
    try {
      const response = await lease.fetch(`${path}?lang=${lang()}${agent ? `&agent=${encodeURIComponent(agent)}` : ""}`, { method });
      const next = response.ok ? await response.json() : null;
      // An older answer never replaces a newer one: a slow poll must not undo what the press has started.
      if (!lease.current() || mine !== flight.current) return null;
      // Not this session's any more (or never): nothing shows and nothing is asked again. Any other failure is tried again.
      if (method === "GET" && response.status === 403) { setRefused(true); return null; }
      if (next && next.state !== "none") setView(next);
      return next;
    } catch { return null; }
  };
  const state = view ? view.state : "";
  useEffect(() => { if (!refused) void call("/ui/setup-check", "GET"); }, [language]);
  // Under way: every 1.5 s. Otherwise slowly, for an answer to a message the person wrote themselves.
  useEffect(() => {
    if (refused || state === "answered") return undefined;
    const timer = lease.interval(() => { if (!busy && document.visibilityState !== "hidden") void call("/ui/setup-check", "GET"); }, running({ state }) ? 1500 : 5000);
    return () => lease.clear(timer);
  }, [state, busy, refused]);
  const press = async (path, agent) => {
    if (busy) return null;
    setBusy(true);
    const next = await call(path, "POST", agent);
    if (lease.current()) { setBusy(false); if (!next) toast(tr("unreachable"), false); }
    return next;
  };
  const later = async () => { if (await press("/ui/setup-check/later")) { toast(tr("putAway")); onClose(); } };
  // Not before the host has answered, and not where it refuses.
  if (!view || refused) return null;
  // The press asks only the agent named here; another first agent by now is offered in its own chat.
  const done = state === "answered", failed = state === "failed", going = running(view);
  const account = failed && (view.reason === "signin" || view.reason === "usage_limit");
  return html`<section class=${`setup-finish${inChat ? "" : " in-settings"}`} data-state=${state} aria-label=${tr("title")}><div class="setup-finish-row">
    <span class=${`setup-finish-icon${failed ? " warn" : ""}`} aria-hidden="true"><${Icon} name=${done ? "check" : failed ? "alert" : "bot"} size=${18} /></span>
    <div class="setup-finish-words"><strong>${tr("title")}</strong><p role="status">${view.line}</p></div>
    <div class="setup-finish-actions">
      ${inChat && account ? html`<a class="btn btn-sm" href=${sectionPath("accounts")}>${tr("accounts")}</a>` : null}
      ${inChat && !done ? html`<button type="button" class="btn btn-sm btn-ghost" disabled=${busy} onClick=${later}>${tr("later")}</button>` : null}
      <button type="button" class="btn btn-sm btn-primary" aria-disabled=${String(busy || going || (!done && !view.agent))}
        onClick=${() => { if (done) onClose(); else if (!going && view.agent) void press("/ui/setup-check", view.agent); }}>${tr(done ? "close" : failed ? "again" : "ask")}</button>
    </div></div>
  </section>`;
}
