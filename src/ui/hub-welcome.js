// The New chat welcome shows what this signed-in person can do, using the Hub’s welcome projection.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Icon } from "/assets/ui-icons.js";
import { hubClient } from "./hub-client.js";
import { hg } from "./hub-group-strings.js";
import { hr } from "./hub-read-strings.js";

register("hubWelcome", {
  en: { shareHow: "Want to share agents from your own AgEnD? Use {0}.", sharePath: "Fleet Settings → Hub" },
  "zh-TW": { shareHow: "想從自己的 AgEnD 分享 Agent？請到 {0}。", sharePath: "Fleet 的「設定 → Hub」" },
});

register("hubChatAccess", {
  en: { missing: "Your permissions do not include Chat with agents. " },
  "zh-TW": { missing: "你的權限未包含「和 Agent 聊天」。" },
});


/** Why an entry is unavailable, in the person's words. */
export function reasonText(entry, fallback) {
  if (!entry) return hg(fallback);
  if (entry.state === "unknown") return hg("unknown");
  const r = entry.reason;
  return hg(r === "person-denied" ? "deniedPerson" : r === "ineligible" ? "ineligible" : r === "suspended" ? "suspended" : fallback);
}

/** The welcome projection, read on mount and optionally polled while visible: { w, error ("busy" | "unknown" | null), load, refresh }. Backpressure retries itself. */
export function useWelcome(pollMs = 0) {
  const c = hubClient();
  const [w, setW] = useState(null), [error, setError] = useState(null);
  const live = useRef(true), generation = useRef(0), retry = useRef(null);
  const reading = useRef(false);
  const load = async (background = false) => {
    if (!live.current) return;
    clearTimeout(retry.current); retry.current = null;
    const mine = ++generation.current;
    const current = () => live.current && mine === generation.current;
    const failed = (r) => {
      if (!current()) return;
      setW(null);
      setError(r.code === "backpressure" ? "busy" : "unknown");
      if (r.code === "backpressure") {
        const seconds = Number(r.retryAfter);
        retry.current = setTimeout(() => { if (current()) void load(); },
          (Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.min(300, seconds)) : 10) * 1000);
      }
    };
    reading.current = true;
    if (background !== true) { setError(null); setW(null); }
    try {
      const r = await c.welcome();
      if (!current()) return;
      if (!r.ok) { failed(r); return; }
      setError(null); setW(r);
    } catch { failed({ code: "unreachable" }); }
    finally { if (current()) reading.current = false; }
  };
  useEffect(() => {
    live.current = true;
    void load();
    const timer = pollMs && setInterval(() => {
      if (!document.hidden && !reading.current && retry.current === null) void load(true);
    }, pollMs);
    return () => { live.current = false; generation.current++; clearTimeout(retry.current); if (timer) clearInterval(timer); };
  }, [pollMs]);
  const refresh = async () => { const r = await c.welcome(); if (live.current && r.ok) setW(r); };
  return { w, error, load, refresh };
}

/**
 * Has no Fleet ever connected to this Hub? S-798: an administrator whose role doesn't include Fleets gets an empty list whatever is connected
 * (`permissions` says so; an older Hub sends none), and a Fleet that was removed did connect once: neither is a new Hub.
 */
const nobodyYet = (r) => (!Array.isArray(r.permissions) || r.permissions.includes("fleets.manage")) && !(r.fleets || []).length;
const DISMISS_KEY = "agend_hub_ready_dismissed";
const dismissedReady = () => { try { return globalThis.localStorage?.getItem(DISMISS_KEY) === "1"; } catch { return false; } };

/**
 * M-3190: the launcher's frame on a Hub with group permissions — above the agent rows, the administrator's one-line "Hub ready"
 * (only while no Fleet has ever connected to this Hub; dismissible) and a note when chatting isn't available now; below them, the Fleet
 * status line (desktop only: hub-chat.css). The rows are the caller's (`children`).
 * M-5075: an administrator of a Hub nobody has connected to yet, with nothing to talk to, gets one next step in place of the empty
 * state (`emptyKind` "none-shared"), which sends people to an agent's owner there isn't yet; until the Hub has said whether that is so, neither is
 * drawn. `roomNote`: who can create rooms. `roomsLink`: the way to the rooms somebody is in already.
 */
export function ChatLauncherFrame({ admin = false, features = [], children = null, rows = children, emptyState = null, emptyKind = "", roomActions = null, roomNote = null, roomsLink = null, pollMs = 0, pausedLine = "" }) {
  const c = hubClient(), { w, error, load } = useWelcome(pollMs);
  const companyJoin = Array.isArray(features) && features.includes("company-join-v1");
  const asks = admin && companyJoin && typeof c.adminOverview === "function";
  const [fresh, setFresh] = useState(false), [asking, setAsking] = useState(asks), [dismissed, setDismissed] = useState(dismissedReady);
  useEffect(() => {
    if (!asks) { setAsking(false); return; }
    let live = true; setAsking(true);
    c.adminOverview().then((r) => { if (live && r && r.ok) setFresh(nobodyYet(r)); }, () => {}).then(() => { if (live) setAsking(false); });
    return () => { live = false; };
  }, [admin, companyJoin]);
  const dismiss = () => { setDismissed(true); try { globalThis.localStorage?.setItem(DISMISS_KEY, "1"); } catch { /* this tab only */ } };
  const legacy = w?.mode === "legacy", chat = w?.chat || {}, connect = w?.connect || {};
  // M-4200: the Hub administrator switched group permissions off. Chats are paused for everyone: one quiet line, no agent list
  // and no room actions (nobody can ask or open one now; the actions may still be the last good list's, #4924 review).
  // The words are the room list's (panel-hub.js registers them), passed in: this module may load on its own.
  const paused = !!pausedLine && w?.mode === "suspended" && chat.state === "deny" && chat.reason === "suspended";
  const noActions = !!w && !legacy && chat.state !== "allow" && connect.state !== "allow" && chat.state !== "unknown" && connect.state !== "unknown";
  const fleets = Array.isArray(connect.fleets) ? connect.fleets.filter((f) => f.status !== "revoked") : [];
  const canChat = !!w && (legacy || chat.state === "allow"), firstStep = admin && fresh && canChat && !paused && !!emptyState && emptyKind === "none-shared";
  const letIn = html`<a class="btn btn-primary hub-launch-pill" data-launch="let-members-connect" href="/ui/hub/admin?view=people">${hg("readyGo")}</a>`;
  const [shareLead, shareEnd] = t("hubWelcome.shareHow", "\u0000").split("\u0000");
  const shareHint = html`${shareLead}<span class="hub-welcome-settings-path">${t("hubWelcome.sharePath")}</span>${shareEnd}`;
  return html`${admin && fresh && !dismissed && !firstStep ? html`<div class="hub-launch-banner" role="status" data-welcome="ready"><${Icon} name="info" size=${16} />
      <span>${hg("readyBanner")}</span><a class="btn btn-sm" href="/ui/hub/admin?view=people">${hg("readyGo")}</a>
      <button type="button" class="icon-btn" aria-label=${hg("readyDismiss")} title=${hg("readyDismiss")} onClick=${dismiss}><${Icon} name="close" size=${16} /></button></div>` : null}
    ${error === "busy" ? html`<p class="note" role="status" data-welcome="busy">${hr("busy")}</p>` : null}
    ${error === "unknown" || chat.state === "unknown" ? html`<p class="note" role="status" data-welcome="unknown">${hg("unknown")} <button type="button" class="btn btn-sm" onClick=${load}>${hg("retry")}</button></p>` : null}
    ${paused ? html`<p class="note" role="status" data-welcome="paused">${pausedLine}</p>`
      : chat.state === "deny" && chat.reason === "no-group" ? html`<p class="note" role="status" data-welcome="chat-off">${t("hubChatAccess.missing")}<span class="hub-chat-access-contact">${hg("contactAdmin")}</span></p>`
      : noActions ? html`<p class="note" role="status" data-welcome="no-actions">${hg("noActions")} ${hg("contactAdmin")}</p>`
      : w && !legacy && chat.state !== "allow" && chat.state !== "unknown" ? html`<p class="note" role="status" data-welcome="chat-off">${reasonText(chat, "contactAdmin")}</p>` : null}
    ${paused ? null : rows}
    ${paused ? null : firstStep ? html`<section class="hub-launch-empty" data-launch="first-step"><strong><${Icon} name="check" size=${18} />${hg("readyTitle")}</strong>
        <p>${hg("readyFirst")}</p><div class="hub-launch-actions">${letIn}${roomsLink}</div></section>`
      : canChat ? asking && emptyKind === "none-shared" ? null : emptyState : roomActions}
    ${canChat && !paused && !emptyState ? roomNote : null}
    ${w && !legacy && connect.state === "allow" ? html`<p class="hub-launch-foot" data-welcome="fleets">${fleets.length
      ? html`<span class="hub-launch-ok" aria-hidden="true">●</span> ${hg("footFleets", fleets.length, fleets.map((f) => f.label || f.id).join(hg("listSep")))} · ${shareHint}`
      : html`${shareHint}`}</p>` : null}`;
}
