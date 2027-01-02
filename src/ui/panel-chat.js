import { QuickReplies, replyKey, useReplyLists } from "./quick-replies.js";
import { TopNotice } from "/assets/top-notice.js";
import { stripText } from "/assets/strip-text.js";
import { focusComposerStrip } from "/assets/composer-focus.js";
import { liftOf } from "/assets/keyboard-move.js";
import * as kbMove from "/assets/keyboard-move.js";
const isKbSliding = () => !!kbMove.isKbSliding?.();
const onKbSlideEnd = (fn) => (kbMove.onKbSlideEnd ? kbMove.onKbSlideEnd(fn) : (fn(), () => {}));
import { previewReplyFile, replyPreviewLabel } from "./reply-file-preview.js";
import { NativePaneRecovery } from "./native-pane-recovery.js";
import { confirmStopAgent } from "./stop-agent.js";   // S-1552
import { discards, discardWarning, inUseText, refusedForChanges, refusedInUse, refusedRunning, refusedText, runningText, worktreeChangesOf } from "./worktree-delete.js";
import { applyColumns, ClearColumns, ColumnMenu, columnsActive, columnsLabel, loadColumns, NO_COLUMNS, saveColumns } from "./report-columns.js";
import { GeneralLocation } from "./general-location.js";
import { SetupFinishCard } from "./setup-finish-card.js";
import * as setupFinishCard from "./setup-finish-card.js";
// #1408 step 1: the chat panel. Behind the session gate (/ui/js/), loaded by the app with a dynamic import in "full"
// mode only. boot() runs once per page (the chat store must hear the stream from the first frame); <ChatPanel> mounts
// for /ui and /ui/chat/<name>.
//
// The look follows the design (§2): the conversation in a centred column, the person's messages as bubbles on the
// right, the agent's at full width, and one rounded composer pinned below with attach, Stop reply and Send inside it.
// The instance's own actions (details, start, stop, restart, delete) are in the header's ⋯ menu, and only the ones
// that apply to its state are offered (#1408 rough edges 4 and 7).
import { html, Fragment, useEffect, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
import { JUMP_IDLE_MS, useJumpIdle } from "/assets/jump-idle.js";
import { lang, register, t } from "/assets/app-i18n.js";
import { AgentSheetButton, AgentSheet } from "/assets/agent-sheet.js";
import { appStore, createStore, guestPage, guestTrusted, useStore } from "/assets/app-store.js";
/** M-4936 (D9): guest page whose host has `web.guests.chat: false` (read-only). Defined locally for stale-tab safety. */
const guestReadOnly = () => guestPage() && typeof document !== "undefined" && !!document.body && document.body.dataset.guestChat === "0";
import { ComposerAuth, useWebAuthorization } from "/assets/web-authorize.js";
import { useLease } from "/assets/app-ctx.js";
import * as paneContext from "/assets/app-ctx.js";
import { backendLabel, dotLabel, dotState, modelText, namesOf, namesStore, navStore as instanceNavStore, supportsInstanceFeature } from "/assets/instance-nav.js";
import { machineName } from "/assets/machine-name.js";
import { contextWindowLines } from "/assets/context-window.js";
import { compactionLine } from "/assets/compaction-divider.js";
import { effortShown } from "/assets/effort-shown.js";
import { PanelHeader, onPanelKey, setTitle, statusClass, statusLabel, openDrawer, requestNewInstance, needsCount, openSearch } from "/assets/app-shell.js";
import { chatPath, detailsPath, sectionPath, NEEDS_PATH, fleetEntryPath, settingsPath, viewPath, logPath } from "/assets/app-route.js";
import { InstanceSwitch } from "/assets/instance-switch.js";
import { HeaderTools, UsageButton, setTextSize, textSizeStore, usageOffered, TEXT_SIZES } from "/assets/header-tools.js";
import { UsageDialog } from "/assets/usage-dialog.js";
import { navigate, navStore } from "/assets/app-nav.js";
import { Menu } from "/assets/ui-menu.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { Icon } from "/assets/ui-icons.js";
import { recordEdit } from "/assets/text-undo.js";
import { toast } from "/assets/ui-toast.js";
import { openUpdateCard } from "/assets/app-update.js";
// cc3ce4fe: registered here, not in the shared chat strings, so a newer panel never shows a bare key on an older page.
register("nativecli", {
  en: { unverified:"Not yet verified", unverifiedHint:"{0} {1}: AgEnD has not tested this version in Windows panes yet. It still runs; any screen AgEnD does not recognise stops and waits for you in Needs you." },
  "zh-TW": { unverified:"尚未驗證", unverifiedHint:"{0} {1}：AgEnD 還沒在 Windows 面板中測試過這個版本。它仍然可以執行；遇到 AgEnD 認不得的畫面時，會停下來在「需要你」等你處理。" },
});
// M-4856: phone top-bar compact CLI logo button accessible labels (registered here for safe mixed-version loads).
register("chatCli", {
  en: { label: "CLI and model: {0}", cliOnly: "CLI: {0}" },
  "zh-TW": { label: "CLI 與模型：{0}", cliOnly: "CLI：{0}" },
});
// M-4936: read-only guest notice when web.guests.chat is false (registered here for safe mixed-version loads).
register("guestReadOnly", {
  en: { notice: "You can read this chat. Sending messages is turned off for your access." },
  "zh-TW": { notice: "你可以閱讀這個對話，但目前的權限不能傳送訊息。" },
});
/**
 * The effort chip's text: the effort set; else the level the CLI reports in use, marked as the default (M-4466,
 * 「high（預設）」); else "auto" (the CLI's own default) for a backend that takes an effort setting (`effort_supported`,
 * sent by the daemon since the always-shown chip); else none. An older daemon sends neither: the chip then shows only
 * for a set effort, as it always did. `word` dresses a level ("high" → "High").
 */
export function effortChip(inst, word) {
  return effortShown(inst, word);
}
function nativeCliTag(inst) {
  if (inst.native_cli_verification !== "unverified") return null;
  const cli = inst.backend === "codex" ? "Codex" : inst.backend === "claude-code" ? "Claude Code" : inst.backend;
  return html`<span class="tag native-cli-unverified" title=${t("nativecli.unverifiedHint", cli, inst.native_cli_version || "")}>${t("nativecli.unverified")}</span>`;
}
/**
 * M-5498: the header names an agent's state only when it is an exception: queued, starting, paused, stopped or crashed, which
 * nothing else in a chat shows. Working, stuck and waiting for the person are in the row at the message box, idle is nothing to
 * say. It comes after the sub-topics and the CLI, so while the row has room for it, nothing before it moves.
 */
export function exceptionLabel(inst) {
  const starting = ["queued", "starting"].includes(inst?.startup_phase);
  if (!starting && (!inst?.status || inst.status === "running")) return "";
  return !starting && inst.status === "paused" ? t("app.statusPaused") : statusLabel(inst, "", null);
}
function ExceptionTag({ inst, beside = [] }) {
  const label = exceptionLabel(inst);
  return label ? html`<span class="status chat-exception" title=${[label, ...beside].filter(Boolean).join(" · ")}><span class=${`dot ${statusClass(inst, "", null)}`} aria-hidden="true"></span>${label}</span>` : null;
}
import { confirmDialog } from "/assets/ui-confirm.js";
import { ForwardHost, mayForward, openForward } from "./chat-forward.js";
import { isPinned, pinOffered, PinCopyDialog, PinsButton, PinsDialog, setPin, usePins } from "./chat-pins.js";
import { ArchivedSubTopicsDialog, archivedMenuItems, composerOpen, hasProposal, loadProposals, mayStartSubTopic, openSubTopicStart, proposalsStore,
  SubTopicChildLine, SubTopicChip, subTopicCardHtml, SubTopicNotice, SubTopicStartHost, subTopicThreadAction } from "./sub-topics.js";
// M-4521's exports, through the namespace: a tab that loaded an older sub-topics.js (Agent details imports it) still links
// this module, and gets the older menu (Neon on #5294).
import * as subTopics from "./sub-topics.js";
const hasSubTopics = (key) => key in subTopics && typeof subTopics[key] === "function";
/** Whether the chat header hides the sub-topic chip (app.css .ws-pane-head and the narrow rules): a narrow screen, a
 *  Split Chat pane, or a pop-out window. */
export const chipHidden = (pane) => narrowScreen() || !!pane || new URLSearchParams(location.search).get("presentation") === "popout";
const isSubTopicMenuItem = (item) => (hasSubTopics("isSubTopicMenuItem") ? subTopics.isSubTopicMenuItem(item) : false);
const subTopicFirstLine = (inst) => (hasSubTopics("subTopicFirstLine") ? subTopics.subTopicFirstLine(inst) : "");
import { CliProductMark } from "./cli-picker.js";
import { modelLabel, modelPickerStyles, mw } from "./model-picker.js";
import * as rt from "./s1898-controls.js";   // S-1898: preview only
/** An effort level as a word: low → Low, xhigh → XHigh (the CLIs' own names). Local: a tab on an older model-picker.js still has it. */
const effortWord = (level) => ({ xhigh: "XHigh" }[level] || String(level).charAt(0).toUpperCase() + String(level).slice(1));
import * as replyPrefs from "/assets/app-prefs.js";
import { applyTheme, clearAmbient, resolvedMode, themeFor, themeImageUrl, themeMenuItems, themesStore } from "/assets/app-themes.js";
import { colorMenuItem } from "/assets/identity-color.js";
import { brokenPictures, cardFoldable, IdentityCard, useCard } from "/assets/identity-card.js";
import { AgentWidget, instanceBinds, widgetFor } from "/assets/agent-widget.js";
import { assetUrl } from "/assets/asset-url.js";

// M-4302 P2 (docs/design/agent-secrets.md §4.2): an agent's ask for a secret, drawn under its reply by chat-thread.js.
// The person asked answers in a masked field (the server checks it is them); everyone else, and an ask made in Discord,
// reads who it waits for. The value is read from the field at Save and sent once — never kept or put in a message.
// M-4312: 📎's menu item that opens the system file picker (beside Send a secret).
register("composerMenu", {
  en: { attach: "Attach files" },
  "zh-TW": { attach: "附加檔案" },
});
register("secretAsk", {
  en: {
    group: "Ask for a secret", value: "Secret value for {0}", save: "Save", forWho: "Only {0} can answer.",
    saved: "{0} saved \"{1}\".", ended: "This ask ended.",
    done: "Saved. The agent was told how to use it.", e_not_for_you: "This ask is for someone else.", e_gone: "This ask has ended.",
    e_invalid_value: "The value must be 1 to 4,000 characters.", e_not_verified: "Only a verified administrator can answer.",
    e_failed: "Couldn't save the secret. Try again.",
    e_updating: "AgEnD is finishing an update. Try again in a moment.",
  },
  "zh-TW": {
    group: "索取機密", value: "{0} 的機密內容", save: "儲存", forWho: "只有 {0} 可以回覆。",
    saved: "{0} 已儲存「{1}」。", ended: "這次索取已結束。",
    done: "已儲存，並已告訴 Agent 如何使用。", e_not_for_you: "這次索取的對象是其他人。", e_gone: "這次索取已結束。",
    e_invalid_value: "內容須為 1 到 4,000 個字元。", e_not_verified: "只有已驗證的管理員可以回覆。",
    e_failed: "無法儲存機密，請再試一次。",
    e_updating: "AgEnD 正在完成更新，請稍後再試。",
  },
});
// #1629 r4 §1: the identity card under the chat's header — hidden by default; shown or not is this device's choice.
// #2217 (the user, 2026-10-19): no row of its own; its picture and bio can be folded away (the banner stays) — this
// device's choice too, kept the same way. The user (2026-10-20): no control on the card — one card button in the header
// (a guest's and the public link's header too: they have no ⋯ menu), pressed-looking while the card is shown, opens a
// small menu of two checkboxes: Show card, and Show picture and bio (disabled while the card is hidden, or when it cannot
// fold: no banner, or nothing on its row).
const CHAT_CARD_KEY = "agend_chat_card";
const CHAT_CARD_ROW_KEY = "agend_chat_card_row";
const readKey = (k, v) => { try { return localStorage.getItem(k) === v; } catch { return false; } };
const writeKey = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* this page only */ } };
/** Shared by the header's Show card and the card itself, so the two never disagree. */
export const chatCardPrefs = createStore({ open: readKey(CHAT_CARD_KEY, "open"), rowHidden: readKey(CHAT_CARD_ROW_KEY, "hidden") });
export const setChatCardOpen = (open) => { writeKey(CHAT_CARD_KEY, open ? "open" : null); chatCardPrefs.set((s) => ({ ...s, open })); };
export const setChatCardRowHidden = (rowHidden) => { writeKey(CHAT_CARD_ROW_KEY, rowHidden ? "hidden" : null); chatCardPrefs.set((s) => ({ ...s, rowHidden })); };
// Full width (the header's ⋯ menu): this browser's choice, like code wrap. The thread and the composer take the panel's
// width; a person's bubble keeps its cap (app.css). A phone's column is the screen already: no item there.
const CHAT_WIDE_KEY = "agend_chat_full_width";
export const chatWide = createStore({ on: readKey(CHAT_WIDE_KEY, "on") });
export const setChatWide = (on) => { writeKey(CHAT_WIDE_KEY, on ? "on" : null); chatWide.set({ on }); };
function ChatCard({ name, card }) {
  const prefs = useStore(chatCardPrefs);
  if (!card || !prefs.open) return null;
  return html`<div data-trust="card" class="chat-card open">
    <${IdentityCard} name=${name} card=${card} compact=${true} rowHidden=${prefs.rowHidden} />
  </div>`;
}
/** The header's card menu: ☑ Show card, ☑ Show picture and bio. */
function CardMenu({ card, ownerKey }) {
  const prefs = useStore(chatCardPrefs);
  useStore(brokenPictures);                        // a banner that failed to load: the card cannot fold, the item greys out
  if (!card) return null;
  const items = [
    { key: "card", checkbox: true, checked: prefs.open, label: t("card.show"), onSelect: () => setChatCardOpen(!prefs.open) },
    { key: "row", checkbox: true, checked: !prefs.rowHidden && cardFoldable(card), disabled: !prefs.open || !cardFoldable(card), label: t("card.showRow"),
      onSelect: () => setChatCardRowHidden(!prefs.rowHidden) },
  ];
  return html`<${Menu} items=${items} label=${t("card.menu")} icon="idcard" cls="chat-card-menu" active=${prefs.open} ownerKey=${ownerKey} />`;
}

// M-3115 (phone v2): kept beside its caller — a retained chat dictionary has no such words.
register("chatPhone", {
  en: { goTo: "Go to", thisChat: "This chat", verifiedUntil: "Verified · speaks as you until {0}", needsToast: "{0} needs you", ctxHide: "Hide this for now" },
  "zh-TW": { goTo: "前往", thisChat: "這個對話", verifiedUntil: "已驗證 · 以你的身分發言到 {0}", needsToast: "{0} 正在等你回應", ctxHide: "這次先不提醒" },
});
const untilClock = (ms) => { try { return timeText(ms, { hour: "2-digit", minute: "2-digit" }, []); } catch { return ""; } };
/** A Needs-you item's identity: its nonce, else its id, else what it says. */
const needKey = (item) => String(item?.nonce || item?.id || JSON.stringify(item || null));
/**
 * The chat's ⋯ (M-3115): on a phone, where an agent's pages have no bottom tabs, it starts with 「前往」 — Needs you (its
 * count), Fleet, Settings — then this chat's items, and ends with 「✓ 已驗證」 (the line under the composer no longer
 * says it). A Needs-you item that arrives meanwhile, for another agent, is a short toast. A desk's ⋯ is unchanged.
 */
/** One target-bound action list for the header and sidebar; the server remains the authority. */
export function chatAgentMenuItems({ name, inst, wide, pinCount = 0, onPins, onDelete,
  onDetails = () => navigate(detailsPath(name)), onSplit = () => appStore.get().chatWorkspace?.open(name) }) {
  if (guestPage()) return [];
  const running = inst.status === "running", room = inst.classic === true;
  const action = async (verb) => {
    let r;
    try { const res = await fetch(`/ui/${verb}/${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "application/json" } }); r = await res.json(); }
    catch (err) { r = { error: err && err.message ? err.message : t("chat.disconnected") }; }
    if (r && r.error) toast(r.error, false);
    else if (r && r.held) toast(r.message);
    else toast(t(verb === "start" ? "chat.started" : verb === "stop" ? "chat.stoppedInst" : "chat.restarted", shownName(inst, name)));
  };
  return [
    // #1523 N2: Details is a page now (the Fleet side of this instance), not a dialog.
    supportsInstanceFeature(inst,"details") ? { key: "details", label: t("chat.details"), icon: "info", onSelect: () => onDetails() } : null,
    appStore.get().chatWorkspace ? { key: "splitChat", label: t("chatWorkspace.split"), icon: "sidebar", onSelect: () => onSplit() } : null,
    inst.runtime === "windows" ? {key:"settings",label:t("app.settings"),icon:"settings",onSelect:() => navigate(sectionPath("agents"))} : null,
    // M-5847: a ClassicBot room is not in fleet.yaml, so the server has no Start, Stop or Delete for it; Restart also starts or wakes it.
    running || room || !supportsInstanceFeature(inst,"lifecycle") ? null : { key: "start", label: t("chat.start"), icon: "play", onSelect: () => action("start") },
    (running || room) && supportsInstanceFeature(inst,"lifecycle") ? { key: "restart", label: t("chat.restart"), icon: "restart", onSelect: () => action("restart") } : null,
    running && !room && supportsInstanceFeature(inst,"lifecycle") ? { key: "stop", label: t("chat.stopInstance"), icon: "stop", onSelect: async () => { if (await confirmStopAgent(shownName(inst, name))) await action("stop"); } } : null,
    // #1958: its identity colour and where it shows (the public link too, as profile edits).
    // #3153 P1: the folder it works in, read-only — an admin only (M-3278: over the public link too), and not an
    // agent on another machine (the server also refuses General and coordinators: their folder is the fleet's own).
    inst.runtime === "windows" || inst.machine_id || inst.general_topic === true ? null
      : { key: "workspace", label: t("chat.wsOpen"), icon: "file", onSelect: () => showChanges(name) },
    // M-3271: the pinned list — here too, for a phone (its header shows ← title ⋯ only) and a narrow pane.
    pinCount ? { key: "pins", label: `${t("chat.pinsTitle")} · ${pinCount}`, icon: "pin", onSelect: onPins } : null,
    colorMenuItem(name, inst),
    // #1629: a person's control over this agent's theme — not over the public link (it only views themes).
    ...themeMenuItems(name),
    // #2117: its ambient — why it is not showing here (with the way to change that), and a person's Clear.
    ...ambientMenuItems(name, { publicLink: false, clear: clearAmbient }),   // M-3278
    // AGEND-181: the activity timeline above each reply (this browser's choice), when the Log is on.
    ...(activityOffered() && activityInfo(name)?.level !== "off" ? [
      { key: "activity", checkbox: true, checked: activityPrefs.get().on, label: t("act.menuActivity"), onSelect: () => setActivityOn(!activityPrefs.get().on) },
      ...(activityInfo(name)?.thinking ? [{ key: "thinking", checkbox: true, checked: activityPrefs.get().thinking, disabled: !activityPrefs.get().on, label: t("act.menuThinking"), onSelect: () => setActivityThinking(!activityPrefs.get().thinking) }] : []),
    ] : []),
    narrowScreen() ? null : { key: "fullWidth", checkbox: true, checked: wide, label: t("chat.fullWidth"), onSelect: () => setChatWide(!wide) },
    room ? { key: "removeRoom", label: t("chatDelete.roomMenu"), icon: "info", onSelect: onDelete }
      : { key: "delete", label: t("chat.delete"), icon: "trash", danger: true, onSelect: onDelete },
  ];
}

function ChatMoreMenu({ items, name, inst = null, card = null, navKey, lease = null }) {
  const app = useStore(appStore);
  const auth = useWebAuthorization();
  const seen = useRef(null);
  useEffect(() => {
    // What Needs you held when last heard, and whether it had loaded then: the first load (or a reconnect's) is not news.
    const snap = (a) => ({ keys: new Set([...(a.needs || [])].map(needKey)), loaded: a.needsLoaded === true });
    seen.current = snap(appStore.get());
    return appStore.subscribe((a) => {
      const before = seen.current;
      seen.current = snap(a);
      if (!before?.loaded || !seen.current.loaded || !narrowScreen()) return;
      const fresh = (a.needs || []).find((it) => !before.keys.has(needKey(it)) && it.instance && it.instance !== name);
      if (fresh) toast(t("chatPhone.needsToast", shownOf(fresh.instance)));
    });
  }, [name]);
  if (!narrowScreen()) return html`<${Menu} items=${items} label=${t("app.more")} />`;
  // M-3166 (Argon 3, the user's OK of round 2): a phone's ⋯ is a sheet (below); its Go to went to the drawer.
  if (inst) {
    // The header's chips, here: the same commands, bound to this page's lease (a reply after the page moved on is dropped).
    const run = (command) => store.runCommand(name, command, "", lease ? { alive: () => lease.current() } : {});
    const commands = supportsInstanceFeature(inst, "commands");
    const chat = { card: !!card, onCard: () => setChatCardOpen(!chatCardPrefs.get().open),
      ...(commands ? {
        onModel: () => run("model"),
        modelText: `${shortModelName(modelLabel(inst.model || modelText(inst)))}${supportsInstanceFeature(inst, "effort") && effortChip(inst) ? ` · ${effortChip(inst)}` : ""}`,
        onBackend: () => (inst.runtime === "windows" ? navigate(sectionPath("agents")) : run("backend")), backendText: backendLabel(inst.backend),
      } : {}) };
    // M-4521 (item 3): the sub-topic items are rows of their own on the sheet, never folded under Appearance.
    return html`<${AgentSheetButton} items=${items.filter((i) => !isSubTopicMenuItem(i))} extra=${items.filter(isSubTopicMenuItem)} name=${name} inst=${inst} current="chat" navKey=${navKey} chat=${chat}
      verifiedUntil=${auth.st?.state === "verified" ? auth.st.until : null} />`;
  }
  const waiting = needsCount(app);
  const route = navStore.get().route;
  const verified = auth.st?.state === "verified";
  const all = [
    { key: "goHead", heading: true, label: t("chatPhone.goTo") },
    { key: "goNeeds", label: waiting ? `${t("app.needsTab")} · ${waiting}` : t("app.needsTab"), icon: "inbox", onSelect: () => navigate(NEEDS_PATH) },
    { key: "goFleet", label: t("app.fleet"), icon: "fleet", onSelect: () => navigate(fleetEntryPath(route)) },
    { key: "goSettings", label: t("app.settings"), icon: "settings", onSelect: () => navigate(settingsPath()) },
    { key: "chatHead", heading: true, label: t("chatPhone.thisChat") },
    ...items,
    ...(verified ? [{ key: "verified", label: `✓ ${t("webauth.verifiedShort")}`, title: t("chatPhone.verifiedUntil", untilClock(auth.st.until)), icon: "check", disabled: true, onSelect: () => {} }] : []),
  ];
  return html`<${Menu} items=${all} label=${t("app.more")} />`;
}
import "/assets/chat-strings.js";
import { confirmedWrite } from "./settings-confirm.js";
import { createChatStore } from "./chat-store.js";
import { ModeBadge } from "./adapter-mode.js";
import * as adapterMode from "./adapter-mode.js";   // what a tab open since before may have an older copy of
import { registerDraftSource } from "/assets/page-reload.js";
import { purgeReviewDrafts, reviewDrafts } from "./workspace-review-drafts.js";
import { reviewCard } from "./workspace-review.js";
import { createThread, msgKey } from "/assets/chat-thread.js";
import { keepChats, startChatCopy } from "./chat-copy-keep.js";
import { keepLook } from "/assets/first-look.js";
import * as shellModule from "/assets/app-shell.js";
import { chatTime } from "/assets/chat-time.js";
import { timeChatOpen } from "./chat-open-time.js";
import { ComposerInput, WorkBarView, touchScreen } from "/assets/chat-composer.js";
import { SecretDialog, sx } from "./agent-secrets.js";
import { installMessageActions } from "/assets/chat-msg-actions.js";
import { composerCaret, insertQuote, installQuoteSelection, showCaret } from "./chat-quote.js";
import { installTableSelection } from "/assets/chat-table-select.js";
import { contactBadgeHtml, installBadgeRefresh } from "./contact-ticket-badge.js";
import { createEmojiIndex } from "./chat-emojis.js";
import { pollPublicPreview } from "./preview-status.js";
import { createMentionIndex } from "./chat-mentions.js";
import "./chat-task-ref-strings.js";
import "./chat-mention-strings.js";
import { createTaskRefIndex, insertTaskRef, taskRefAt } from "./chat-task-refs.js";
import { setPanelFeedback } from "./preview-panel-actions.js";
import { PreviewPanel, claimPanel, openMarkdown, openPanel, openWorkspace, panelClaims, panelStore, panelVersion, shownKey } from "./preview-panel.js";
import { CHAT_COMMANDS, isUpdateLine, needsArgument, paletteFor, parseCommandLine, UPDATE_COMMAND } from "./chat-commands.js";
import { chatMentionAt, createPeopleIndex, insertChatMention, keepMentionInView, mentionDotClass, mentionListHasMore, mentionMenuHeight, mentionMenuShowsRow, mentionRows } from "./chat-mention-menu.js";
import { installTour, refreshTourSpot } from "./chat-tour.js";
import { LightboxHost, openLightbox } from "./image-lightbox.js";
import { AmbientMotionNote, ChatAmbient, ambientMenuItems } from "./chat-ambient.js";
/**
 * M-2904: the working bar's Stop has its own stylesheet, linked once when this module loads (before the chat draws): a tab
 * opened before the change keeps its older app.css, which has no rule for it (Prism #3651: a 40×30 Stop on a phone).
 */
/**
 * Fable #3653: ComposerInput still gets a (hidden) stop. A tab that loaded the Hub's panel before the upgrade keeps the OLD
 * chat-composer.js in its module map, which reads stop.* with no default; the new one ignores it.
 */
const HIDDEN_STOP = Object.freeze({ hidden: true, disabled: true, title: "", label: "", onClick: () => {} });

/** #5500: the web chat's motion rules (the pill's fade, the chevrons), linked fresh: a tab keeping an older app.css gets them. */
export function linkMotionCss(doc = typeof document !== "undefined" ? document : null) {
  try {
    if (!doc || !doc.head || doc.querySelector('link[data-chat-motion-css="1"]')) return;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/chat-motion.css")); link.setAttribute("data-chat-motion-css", "1");
    doc.head.appendChild(link);
  } catch { /* the pill still shows and hides without it */ }
}
linkMotionCss();

/** #5501: every UI loop (the work bar's pulse and shimmer, the live step's shimmer) pauses while the tab is hidden: the
 *  root carries `motion-paused` then (chat-motion.css). */
export function trackMotionPause(doc = typeof document !== "undefined" ? document : null) {
  try {
    const root = doc?.documentElement;
    if (!root || root.hasAttribute("data-motion-pause")) return;
    root.setAttribute("data-motion-pause", "1");
    const set = () => root.classList.toggle("motion-paused", !!doc.hidden);
    set(); doc.addEventListener("visibilitychange", set);
  } catch { /* the loops run on, as before */ }
}
trackMotionPause();

/** #5501: a motion token's duration on this element, in ms (0 under reduced motion; the fallback on a tab without it). */
export function motionMs(el, name, fallback) {
  try {
    const v = (el.ownerDocument?.defaultView || globalThis).getComputedStyle(el).getPropertyValue(name).trim(), n = parseFloat(v);
    return Number.isFinite(n) ? (/ms$/.test(v) ? n : n * 1000) : fallback;
  } catch { return fallback; }
}

export function linkWorkBarCss(doc = typeof document !== "undefined" ? document : null) {
  try {
    if (!doc || !doc.head || doc.querySelector('link[data-chat-work-bar-css="1"]')) return;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/chat-work-bar.css")); link.setAttribute("data-chat-work-bar-css", "1");
    doc.head.appendChild(link);
  } catch { /* Stop still works without it */ }
}
linkWorkBarCss();

import { activityDrawCtx, activityInfo, activityInfoStore, activityOffered, activityPrefs, composeActivity, mountActivity, observeActivity, setActivityOn, setActivityThinking } from "./chat-activity.js";
// #3731: namespace import with runtime feature check so a tab caching an older chat-activity-groups.js never fails to link (M-4548).
import * as chatActivityGroups from "./chat-activity-groups.js";
import { timeText } from "/assets/clock-text.js";
import { everyShown } from "/assets/idle-work.js";
import { PromptCard } from "./prompt-card.js";
/** The composer's textarea (#2342: text put back into it is a step Ctrl+Z goes back from). */
const composers = new Map(); // agent → current mounted refs, never a retained thread's stale closure
const composerField = (name) => composers.get(name)?.input.current || null;
/**
 * #3727 (M-2973): where the viewer's 「引用給 Agent」 can put a marked-up picture — this chat's composer (the new PNG as an
 * attachment, and a reply to the message the picture is in), and in split chat the other pane's (the PNG, and a quote
 * line naming the original, since a reply can only point into its own chat). Null when this chat has no composer to put
 * it in (nothing to annotate for).
 */
function annotateFor(name, img) {
  if (!store || typeof File !== "function") return null;
  const key = img?.closest?.(".msg[data-key]")?.getAttribute("data-key") || "";
  const message = (store.state.msgs[name] || []).find((x) => msgKey(x) === key) || null;
  const field = () => composerField(name);
  const targets = [{ key: "self", label: t("lbAnnotateQuote.self"), quote: (file, live = () => true) => {
    if (!field() || !live()) return false;
    store.addFiles(name, [file]);
    if (message) store.startReply(name, message);
    field()?.focus();
    return true;
  } }];
  const other = (appStore.get().chatWorkspace?.quoteTargets?.(name) || [])[0];
  if (other && other.name) {
    // insertPaneQuote heads the quote with the source chat's name itself: this is only what the message said (or the
    // picture's name, for a message with no words).
    const what = String(message?.text || "").replace(/\s+/g, " ").trim().slice(0, 160) || img?.querySelector?.("img")?.getAttribute("alt") || "📷";
    // Prism on #3735: the picture and its quote go in under the pane's one live check (insert's commit) — a pane
    // replaced or retired meanwhile gets neither, and the editor stays open.
    targets.push({ key: "other", label: t("lbAnnotateQuote.other", other.name),
      quote: async (file, live = () => true) => (await other.insert(what, () => store.addFiles(other.name, [file]), live)) === true });
  }
  return { targets, notice: (text) => toast(text, false) };
}
// #3727: the two quote targets' words, here so a page with an older chat dictionary still has them.
register("lbAnnotateQuote", { en: { self: "Quote to agent", other: "Quote to {0}" }, "zh-TW": { self: "引用給 Agent", other: "引用到 {0}" } });
/** Cross-pane quote is plain draft text. It never copies a message id, executes a command or submits the composer. */
export function insertPaneQuote(name, source, text, current = () => true) {
  const binding = composers.get(name), field = binding?.input.current;
  if (!field || !String(text || "").trim() || !current()) return false;
  const value = store.state.drafts[name] || "";
  const caret = field.dataset.touched === "1" ? composerCaret(field, value) : value.length;
  const next = insertQuote(value, caret, `${source}:\n${text}`);
  if (!next || !current()) return false;
  recordEdit(field);
  // The page's undo listener observes input events. Give it the same before/after pair as a paste, so its input
  // listener cannot consume the marked snapshot before the next Undo reads it.
  const Before = field.ownerDocument.defaultView?.InputEvent || Event;
  if (!field.dispatchEvent(new Before("beforeinput", { bubbles: true, cancelable: true, inputType: "insertFromPaste" }))) return false;
  const set = typeof HTMLTextAreaElement === "function" ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set : null;
  if (set) set.call(field, next.value); else field.value = next.value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dataset.touched = "1";
  setTimeout(() => {
    if (!current() || composers.get(name) !== binding || binding.input.current !== field) return;
    try { field.setSelectionRange(next.caret, next.caret); } catch { /* non-text fixture */ }
    field.focus(); showCaret(field, next.caret);
  }, 0);
  return true;
}
export const paneComposerReady = name => !!composerField(name);

/** A scoped pane can change width without changing text. Keep its existing 240px composer cap and IME ownership. */
function observeComposerWidth(field, current, composing) {
  if (!field || typeof ResizeObserver !== "function") return () => {};
  let alive = true, width = -1, deferred = false;
  const resize = () => {
    if (!alive || !current()) return;
    const next = field.getBoundingClientRect().width;
    if (next === width && !deferred) return;
    if (composing()) { deferred = true; return; }
    width = next; deferred = false;
    field.style.height = "auto";
    if (field.value) field.style.height = `${Math.min(field.scrollHeight, 240)}px`;
  };
  let frame = null;
  const schedule = () => {
    if (frame !== null || (field.getBoundingClientRect().width === width && !deferred)) return;
    // Height writes happen outside ResizeObserver delivery, avoiding a self-generated resize loop.
    frame = setTimeout(() => { frame = null; resize(); }, 0);
  };
  const ended = () => queueMicrotask(resize);
  const observer = new ResizeObserver(schedule); observer.observe(field);
  field.addEventListener("compositionend", ended); field.addEventListener("blur", ended); resize();
  return () => { alive = false; clearTimeout(frame); observer.disconnect(); field.removeEventListener("compositionend", ended); field.removeEventListener("blur", ended); };
}


/** #3637: private, write-only local draft handoff; never send, upload or share an outgoing queue. */
export const popoutDraftVersion = 1;
export const popoutDraftReady = () => !!store && ["captureDraft", "draftCurrent", "clearCapturedDraft", "acceptDraft"].every(key => typeof store[key] === "function");
export function capturePaneDraft(name) {
  const owner = store;
  if (!popoutDraftReady() || guestPage() || composers.get(name)?.composing) return null;
  const ticket = owner.captureDraft(name);
  const sameField = () => !composers.get(name)?.composing && (!composerField(name) || composerField(name).value === ticket.payload.text);
  if (!sameField()) return null;
  return { payload: ticket.payload, current: () => store === owner && owner.draftCurrent(ticket) && sameField(),
    clear: () => store === owner && owner.clearCapturedDraft(ticket) };
}
export function acceptPaneDraft(name, data) {
  const field = composerField(name);
  if (!popoutDraftReady() || guestPage() || composers.get(name)?.composing || !field || field.disabled || field.readOnly || field.isConnected === false) return false;
  return store.acceptDraft(name, data);
}


const R = () => globalThis.AgendChatRender;
const P = () => globalThis.AgendPreview;

/** The page's chat store (boot creates it). Exported for the tests. */
export let store = null;

// Keep the live editor across panel mounts, and restore the signed-in admin’s drafts before showing Changes.
const reviews = new Map();
function discardReview(name, removed = false) {
  const review = reviews.get(name);
  reviews.delete(name);
  if (removed) purgeReviewDrafts(name);
  for (const batch of review?.branches.values() || []) {
    batch.forget();
    batch.drafts.discard();
    batch.clearSteps?.();
  }
}
function showChanges(name) {
  if (guestPage()) return;
  if (typeof store?.sendReview !== "function") {
    // A long-lived tab may have cached a chat store from before review sends.
    openWorkspace({ key: `ws:${name}`, instance: name });
    return;
  }
  if (!reviews.has(name)) {
    const review = { branches: new Map() };
    reviews.set(name, review);
    review.ready = (async () => {
      let handle;
      try { handle = await globalThis.AgendAuth?.sessionHandle?.(); } catch { /* page only */ }
      if (reviews.get(name) !== review) return;
      // Pin one editor and its send callbacks to the branch returned with this diff.
      // A refresh may switch branches while the previous branch's POST is in flight.
      review.forBranch = (branch, comparison) => {
        const source = !comparison || comparison.base === "head" ? "head"
          : comparison.base + ":" + (comparison.base === "task" ? comparison.task.code + ":" : "") + comparison.sha;
        const base = comparison?.workspace ? comparison.workspace + ":" + source : source;
        const key = JSON.stringify([branch, base]);
        if (!review.branches.has(key)) {
          const drafts = reviewDrafts(handle, name, base, branch);
          const steps = new Map();
          review.branches.set(key, {
            step(head) {
              if (!steps.has(head)) {
                const owner = reviewDrafts(handle, name, "next:" + base + ":" + head, branch);
                steps.set(head, {
                  owner, open: owner.notes.size > 0,
                  edit(value) { store.forgetReview(owner); owner.edit({}, value); },
                  send: (format, accepted) => store.sendReview(name, owner, format, accepted, head?.slice(0, 8)),
                });
              }
              return steps.get(head);
            },
            clearSteps() {
              for (const { owner } of steps.values()) { store.forgetReview(owner); owner.discard(); }
            },
            drafts, notes: drafts.notes, busy: () => agentBusy(name),
            send: (format, accepted, head, locate) => store.sendReview(name, drafts, format, accepted, head, locate),
            forget: () => store.forgetReview(drafts),
          });
        }
        return review.branches.get(key);
      };
    })();
  }
  openWorkspace({ key: `ws:${name}`, instance: name, review: reviews.get(name) });
}

/**
 * AGEND-181/197: the thread's rows with the activity block put in — each turn's steps above the reply they produced, the
 * turn in progress at the end — for an admin session, when this browser shows activity. Else the rows. (Which agents have
 * anything: each one's tool_progress, the feed's answer.)
 */
const activityShown = () => activityOffered() && activityPrefs.get().on;
const agentBusy = (name) => R().isBusy(store.state.exec[name]);
/** Epoch ms the agent began working, by the working bar's own clock (a monotonic one), or null. */
const agentSince = (name) => { const t = store.state.workingSince[name]; return t == null ? null : Date.now() - (performance.now() - t); };
// #3731: a message waiting for the running turn is at the bottom, below the work block; one that has been handed over is where that happened.
const rowsOf = (name) => {
  const rows = store.threadRows(name);
  const { main, tail } = typeof chatActivityGroups.splitQueued === "function" ? chatActivityGroups.splitQueued(rows) : { main: rows, tail: [] };
  return (activityShown() ? composeActivity(name, main, Date.now(), { busy: agentBusy(name), since: agentSince(name), detached: store.pagingState(name).detached }) : main).concat(tail);
};
const publicLinkPage = () => typeof document !== "undefined" && document.body?.dataset?.publicLink === "1";
const adminViewer = () => !guestPage() && (typeof document === "undefined" || document.body?.dataset?.chatActivity !== "0");
/** What a chat's activity blocks need to draw: its paths to shorten, and whether thinking is shown. */
const activityCtx = (name) => () => activityDrawCtx(name);

// ── Announcements: one polite, visually hidden line for the coarse events only (a reply arrived, the agent started,
// finished, or waits on you). Messages themselves are not read out as they arrive; the list is a log to browse.
let announceTimer = null;
/** #1630: which Discord server emoji this page may draw (created with the store, in boot). */
let emojiIndex = null;
let mentionIndex = null;   // #1682: the names of the mentions shown
let taskRefIndex = null;   // The task cards the person's messages name (chips) and the ones offered while `#` is typed
let peopleIndex = null;    // M-4159: the people seen in this fleet's chats, offered while `@` is typed (never on a guest page)
/** What a chip draws for a card the page knows — its words, its status in the page's language, and a tip with who has it. */
function taskChipInfo(code) {
  const v = taskRefIndex ? taskRefIndex.get(code) : null;
  if (!v) return null;
  const status = t(`taskref.s.${v.status}`);
  const tip = [`${v.code} · ${v.title}`, status, v.assignee ? `@${v.assignee}` : null].filter(Boolean).join(" · ");
  return { title: v.title, status: v.status, statusLabel: status, tip };
}
function announce(text) {
  let el = document.getElementById("announcer");
  if (!el) { el = document.createElement("div"); el.id = "announcer"; el.className = "sr-only"; el.setAttribute("role", "status"); el.setAttribute("aria-live", "polite"); el.setAttribute("aria-atomic", "true"); document.body.appendChild(el); }
  if (!text) return;
  el.textContent = "";
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { el.textContent = text; }, 60);
}

/**
 * This device's preview opt-in: asks once (the app's dialog) and says what it means; turning it off stops every
 * running preview. Resolves to the choice in force. commit(apply): runs `apply` (the change itself) — the panel's Allow
 * wraps it to know which change of the choice is its own (#1704).
 */
export async function setPreviewOptIn(on, commit = (apply) => apply()) {
  if (on && !P().optedIn() && !(await confirmDialog({ message: t("chat.pvConfirm"), confirmLabel: t("chat.pvAllowButton") }))) on = false;
  commit(() => P().setOptIn(on));
  // #1665: kept on the host for every device (only a signed-in page writes it; never the public link).
  replyPrefs.savePref("preview.optIn", P().optedIn());
  return P().optedIn();
}

/** Once per page, in "full" mode: the store on the app's stream, previews (#1306), the sidebar's chat controls. */
export function boot({ stream, boot: bootData, firstRead = null, deps = {} }) {
  if (store) return store;
  appStore.set({ cliProductMark: CliProductMark });
  const chatCopy = startChatCopy(document.body);                            // M-5444: with this sign-in's key, or none (then any copy found is deleted)
  store = createChatStore({
    chatCopy, fetch: (...a) => fetch(...a), toast, announce, t, setTimeout: (fn, ms) => setTimeout(fn, ms), confirm: confirmDialog, firstRead,
    XMLHttpRequest: typeof XMLHttpRequest === "function" ? XMLHttpRequest : undefined,   // an upload's progress (chat-store.js)
    nameOf: shownOf,
    ...deps,
  });
  emojiIndex = createEmojiIndex((url) => (deps.fetch || fetch)(url, { credentials: "same-origin" }));
  mentionIndex = createMentionIndex((url) => guestPage() ? null : (deps.fetch || fetch)(url, { credentials: "same-origin" }));
  // A guest has no task board (the server refuses it too); everyone else reads the cards a message names.
  taskRefIndex = guestPage() ? null : createTaskRefIndex((url) => (deps.fetch || fetch)(url, { credentials: "same-origin" }));
  // M-4159: a guest's @ menu is its granted agents only — the page never asks for people (and the server refuses it).
  peopleIndex = guestPage() ? null : createPeopleIndex((url, opts) => (deps.fetch || fetch)(url, opts));
  store.attach(stream);
  if (!guestPage()) keepChats(store, roomBelow);
  // M-4381 PR2: a reload keeps each chat's unsent text, and a quiet one waits while there is any.
  registerDraftSource(store.draftSource());
  // A removed agent's draft must not follow a later agent that takes its name.
  let roster = appStore.get().instances;
  appStore.subscribe(({ ready, instances }) => {
    if (!ready || roster === instances || guestPage()) return;
    const live = new Set(instances.map(i => i.name));
    for (const { name } of roster) if (!live.has(name)) discardReview(name, true);
    roster = instances;
  });
  globalThis.AgendAuth?.onSessionEnd?.(() => {
    for (const name of reviews.keys()) discardReview(name);
  });
  // #1306: what the server said about previews for this load. The page-wide message and storage listeners this adds
  // belong to the app, once (they are never per mount).
  // #1554: its words in the page's language (chat.pv*); a key the dictionary does not have keeps preview.js's English.
  if (P() && bootData) P().init(bootData, { text: (key, ...v) => { const k = `chat.${key}`, s = t(k, ...v); return s === k ? null : s; } });
  // #1723: the public link's preview was still starting when this page loaded: ask until it is up (or failed).
  if (P() && bootData) pollPublicPreview(P());
  // #1568: the banner's "I understand" lasts until the next sign-in — preview.js is told which sign-in this page is
  // (the session handle, from the one /auth/session read); none (no session, or no AgendAuth): this tab only.
  if (P() && typeof P().setBannerScope === "function") {
    const auth = globalThis.AgendAuth;
    if (auth && typeof auth.sessionHandle === "function") auth.sessionHandle().then((h) => P().setBannerScope(h), () => P().setBannerScope(null));
    else P().setBannerScope(null);
  }
  // #2911: the preview panel's "Reply about this page" reaches the composer through these (an undoable edit, as typing).
  let feedbackInstance = null; // an older actions module calls focus() without its instance
  setPanelFeedback({
    findMsg: (instance, key) => (store.state.msgs[instance] || []).find((x) => msgKey(x) === key) || null,
    startReply: (instance, x) => store.startReply(instance, x),
    clearReply: (instance) => store.clearReply(instance),
    addToDraft: (instance, line) => { feedbackInstance = instance; recordEdit(composerField(instance)); store.addToDraft(instance, line); },
    focus: (instance = feedbackInstance) => {
      import("./preview-popout.js").then(m => m.leavePreviewWindow()).catch(() => {});
      const el = composerField(instance); if (!el) return;
      el.focus();
      // After the render that shows the line: the caret at its end.
      setTimeout(() => { if (composerField(instance) !== el) return; el.focus(); try { const n = el.value.length; el.setSelectionRange(n, n); } catch { /* not a text field */ } }, 0);
    },
  });
  // #1604: the preview opt-in and Tour live in Settings → This device now (and on each preview card's menu).
  installTour();
  return store;
}


// ── Code wrap: this browser's choice (agend_code_wrap). On a phone, code wraps whatever it is (app.css).
const stored = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
// M-4394 (#5146 review): one choice for the Fleet chat and the Hub. Read from storage each time (a chat drawn, Wrap
// pressed), and a change goes to the page's one set of listeners (Symbol.for("agend.codeWrap"), the Hub's too, with no
// import either way): whichever side changed it, the other follows at once.
const codeWrapListeners = () => (globalThis[Symbol.for("agend.codeWrap")] ??= new Set());
// The choice as it is now lives on the page too (#5146 review): storage is what a reload starts from, and a browser that
// refuses to store it still turns it over on each press.
const WRAP_ON = Symbol.for("agend.codeWrap.on");
const codeWrapNow = () => (typeof globalThis[WRAP_ON] === "boolean" ? globalThis[WRAP_ON] : stored("agend_code_wrap") === "1");
/** Wrap on a code block: this browser's choice turned over. Exported for the Hub ↔ Fleet test (#5146). */
export function toggleWrap() {
  const codeWrap = !codeWrapNow();
  globalThis[WRAP_ON] = codeWrap;
  try { localStorage.setItem("agend_code_wrap", codeWrap ? "1" : "0"); } catch { /* this page only */ }
  for (const fn of [...codeWrapListeners()]) { try { fn(codeWrap); } catch { /* one listener's error stops no other */ } }
}

async function copyText(text) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall back */ }
  const ta = document.createElement("textarea"); ta.value = text; ta.setAttribute("readonly", ""); ta.className = "offscreen";
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
}
/** The HTML as a file: a blob of the source as application/octet-stream, saved as reply.html — never opened. */
function downloadHtml(code, name) {
  const url = URL.createObjectURL(new Blob([code], { type: "application/octet-stream" }));
  const a = document.createElement("a"); a.href = url; a.download = typeof name === "string" && name.trim() ? name.trim() : "reply.html"; a.className = "offscreen";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

/** Re-render when the store changes for `name` (or for everyone). `kind` "msgs" is the thread's alone. */
function useChatTick(name, kinds) {
  const [, tick] = useState(0);
  // #4936 review: the store's revision this view was drawn at. It subscribes in an effect, after the paint: a change in
  // between (a catch-up's prompts, under load) reaches no listener, so the subscription draws it if the store moved.
  const drawnAt = useRef(0); drawnAt.current = store.rev ? store.rev() : 0;
  useEffect(() => {
    const off = store.subscribe((instance, kind) => {
      if ((instance === null || instance === name) && (!kinds || kinds.includes(kind || "state"))) tick(n => n + 1);
    });
    if (store.rev && store.rev() !== drawnAt.current) tick(n => n + 1);
    return off;
  }, [name]);
}

// ── The panel ──

/** #1722: the chat's title — the name that leads, the other on hover. */
// M-4327: the name this page shows for the agent — its chat header's: a Windows agent's display name, else the
// person's names choice. Kept here, not exported from instance-nav.js: a tab opened before an upgrade still has the
// older instance-nav.js, and a page loaded later may take only what that one has (chat-stale-shell-3052).
const shownName = (it, name) => !it ? name : it.runtime === "windows" ? (typeof it.display_name === "string" && it.display_name.trim()) || name
  : namesOf(it).primary || name;
/** M-5888: the same name for an agent known by its instance name: a message's sender, the reply bar, a toast. */
const shownOf = (name) => shownName((appStore.get().instances || []).find((i) => i && i.name === name), name);
const headerName = ({ primary, secondary }) => (secondary ? html`<span title=${secondary}>${primary}</span>` : primary);
/** #2478: who the composer writes to — the display name, else the instance's name (a long id made the box two lines). */
const composerLabel = (inst, name) => subTitleOf(inst) || (inst && typeof inst.display_name === "string" && inst.display_name.trim()) || name;
/** M-4521 (item 2): a sub-topic's title — its name in the header, the composer, the thread and the tab; "" for any other agent. */
const subTitleOf = (it) => (it && typeof it.parent === "string" && it.parent && it.sub_topic && typeof it.sub_topic.title === "string" ? it.sub_topic.title.trim() : "");
/** #2478: a touch screen (a coarse pointer) — Return is a new line there and only the Send button sends. Asked each time. */

const deletingChats = createStore([]);

export function ChatPanel({ route, navKey }) {
  const pane = paneContext.usePane?.();
  const shown = useRef(null);
  const lease = useLease(navKey);
  const name = route.instance;
  const emptyGuide = typeof setupFinishCard.useSetupGuideEmpty === "function" ? setupFinishCard.useSetupGuideEmpty() : false;
  const [emptyGuideAway, setEmptyGuideAway] = useState(false);
  useEffect(() => { if (!emptyGuide) setEmptyGuideAway(false); }, [emptyGuide]);
  const deleting = useStore(deletingChats, (requests) => requests.some((request) => request.name === name));
  // S-356 (S-344 F3): only what this panel shows — a status frame that moves another agent doesn't draw it again.
  const app = useStore(appStore, (s) => ({ ready: s.ready, none: !s.instances.length, inst: name ? s.instances.find(i => i.name === name) ?? null : null,
    exec: name ? s.exec[name] : undefined, awaiting: name && Object.prototype.hasOwnProperty.call(s.awaiting, name) ? s.awaiting[name] : null }));
  const inst = app.inst;
  // M-5444: a page just opened knows no agent yet: that comes with the chat's own messages, however long the server takes. The device's copy needs neither.
  const [kept, setKept] = useState(null);
  useEffect(() => {
    if (app.ready || !name || !store.showKept) return undefined;
    let live = true; void store.showKept(name).then((shown) => { if (live && shown) setKept(name); });
    return () => { live = false; };
  }, [name, app.ready]);

  // M-5491: with the copy comes what the chat's header and box are drawn with. The chat is drawn with it as it will be, and goes on when the agent is known.
  // A split pane's or a pop-out's header is built elsewhere: they wait as before.
  const early = !pane && new URLSearchParams(location.search).get("presentation") !== "popout" && !app.ready && !inst && kept === name ? store.keptHead?.(name) ?? null : null, seen = inst ?? early;

  useEffect(() => {
    if (store.show) {
      if (!name || !inst) return;
      const owner = store.show(name); shown.current = owner;
      return () => { owner.close(); if (shown.current === owner) shown.current = null; };
    }
    store.setCurrent(name && inst ? name : null);
    return () => store.setCurrent(null); // old cached store: the legacy single-panel path
  }, [name, !!inst]);
  useEffect(() => { shown.current?.focus(pane?.focused !== false); }, [name, !!inst, pane?.focused]);
  useEffect(() => { if (pane?.focused !== false) setTitle(seen?.runtime === "windows" ? seen.display_name || name : subTitleOf(seen) || name || t("app.chat")); }, [name, navKey, seen?.runtime, seen?.display_name, seen?.sub_topic?.title, pane?.focused]);
  if (!name) {
    // #1854 (rank 7) / M-5771: when no agents exist yet, show the three-step first-use guide while setup is active,
    // otherwise the Empty state opening the short first-agent dialog.
    const none = app.ready && app.none;
    return html`<div class="panel p-chat"><${PanelHeader} title=${t("app.chat")} />
      <div class="panel-body center">
        ${none && emptyGuide && !emptyGuideAway ? html`<${SetupFinishCard} empty=${true} onPutAway=${() => setEmptyGuideAway(true)} />`
        : none ? html`<${Empty} icon="bot" title=${t("chat.noAgents")}
          action=${html`<button type="button" class="btn btn-primary" onClick=${requestNewInstance}><${Icon} name="plus" size=${16} />${t("chat.newAgent")}</button>`} />`
        : html`<${Empty} icon="chat" title=${t("chat.pick")}
          action=${html`<button type="button" class="btn only-narrow" onClick=${openDrawer}>${t("chat.backToList")}</button>`} />`}</div></div>`;
  }
  if (!early && !app.ready && kept === name) return html`<${KeptChat} key=${`kept-${name}`} name=${name} />`;
  if (!early && (!app.ready || (!inst && deleting))) return html`<div class="panel p-chat"><${PanelHeader} title=${app.ready ? name : nameToCome(name)} waiting=${!app.ready} />${!app.ready && typeof shellModule.ChatToCome === "function" ? html`<${shellModule.ChatToCome} lines=${5} />`
    : html`<div class="panel-body"><${Skeleton} lines=${5} say=${true} /></div>`}</div>`;
  if (!seen) return html`<${NotFound} name=${name} />`;
  return html`<${ChatView} key=${name} name=${name} inst=${seen} early=${!!early} lease=${lease} navKey=${navKey} exec=${app.exec}
    awaiting=${app.awaiting} />`;
}

/** M-5491: room for the agent's name until it is known. By feature: a tab open across an update may hold the app-shell.js from before. */
const nameToCome = (name) => (typeof shellModule.NameToCome === "function" ? html`<${shellModule.NameToCome} />` : name);
/** M-5444: what stands under a shown chat's messages (the composer with this person's quick replies, a notice), in px; null when the chat isn't shown. */
function roomBelow(name) {
  try {
    const main = mountedThreads.has(name) ? keptThreads.get(name)?.list.closest(".chat-main") : null, end = main?.querySelector(".jump-dock");
    return end ? Math.round(main.getBoundingClientRect().bottom - end.getBoundingClientRect().bottom) : null;
  } catch { return null; }
}
/**
 * M-5444: the copy while the server's first answer is awaited: to read only. Its message list is the one the chat then goes on with, and the room the chat had
 * under it is kept free, so the messages stay where they are when the composer comes.
 */
function KeptChat({ name }) {
  // As the element's ref, not in an effect: it has to stand before the message list goes to its end (its layout effect runs first).
  const room = useRef((el) => {
    const b = store.keptBelow?.(name);
    if (el && b && b.width === globalThis.innerWidth && b.px > 0 && b.px < globalThis.innerHeight / 2) el.style.setProperty("height", `${b.px}px`);
  }).current;
  const thread = useRef(null), bindings = useRef({ input: { current: null }, box: { current: null }, composing: false }).current;
  return html`<div class="panel p-chat"><${PanelHeader} title=${nameToCome(name)} waiting=${true} />
    <div class="chat-split"><div class="chat-main">
      <${Thread} name=${name} bindings=${bindings} th=${thread} handsOver=${true} />
      <div class="kept-room" aria-hidden="true" ref=${room}></div>
    </div></div></div>`;
}

function NotFound({ name }) {
  // A remembered chat that no longer exists is forgotten, so /ui does not come back here.
  useEffect(() => { try { if (localStorage.getItem("agend_last_instance") === name) localStorage.removeItem("agend_last_instance"); } catch { /* none */ } }, [name]);
  return html`<div class="panel p-chat"><${PanelHeader} title=${name} />
    <div class="panel-body center"><${Empty} icon="alert" title=${t("chat.notFound", name)} hint=${t("chat.notFoundHint")}
      action=${html`<button type="button" class="btn only-narrow" onClick=${openDrawer}>${t("chat.backToList")}</button>`} /></div></div>`;
}

/**
 * #1629: the mode the page is drawn in, followed live (the chosen theme, or the system's for "system"), so an agent's
 * light and dark palettes swap with it.
 */
function useResolvedMode(lease) {
  const [mode, setMode] = useState(resolvedMode);
  useEffect(() => {
    const T = globalThis.AgendTheme;
    const update = () => setMode(resolvedMode());
    const off = T && typeof T.onChange === "function" ? T.onChange(update) : null;
    let mq = null;
    try { mq = globalThis.matchMedia ? globalThis.matchMedia("(prefers-color-scheme: light)") : null; } catch { mq = null; }
    if (mq && typeof mq.addEventListener === "function") lease.on(mq, "change", update);
    return () => { if (typeof off === "function") off(); };
  }, [lease]);
  return mode;
}

/** `early` (M-5491): drawn from this device's copy before the server has said which agents there are: `inst` is the copy's (headOf), and the agent's state is unknown. */
function ChatView({ name, inst, lease, navKey, exec, awaiting, early = false }) {
  const [previewPopout, setPreviewPopout] = useState(null);
  useEffect(() => {
    let alive = true, owner = null; setPreviewPopout(null);
    if (!name || !inst) return;
    import("./preview-popout.js").then(m => m.createPreviewPopout(name)).then(value => {
      if (!alive) { value?.close(); return; } owner = value;
      if (owner) setPreviewPopout(() => spec => owner.open(spec));
    }).catch(() => {});
    return () => { alive = false; owner?.close(); };
  }, [name, !!inst]);
  const pane = paneContext.usePane?.(), paneNow = useRef(pane); paneNow.current = pane;
  const bindings = useRef({ input: { current: null }, box: { current: null }, composing: false }).current;
  const ids = pane ? Object.fromEntries(["msgIn", "attachBtn", "stopBtn", "sendBtn", "cmdPalette"].map(key => [key, `pane-${pane.id}-${key}`])) : {};
  useLayoutEffect(() => {
    composers.set(name, bindings);
    let cut = false, implicit = false;               // M-5877 / M-5944: blur-cut or implicit composition; each input says whether the IME still composes
    const composingInput = (e) => !!e.isComposing && e.inputType !== "insertFromComposition" && /^(insertCompositionText|deleteCompositionText|deleteContentBackward|deleteContentForward)$/.test(e.inputType || "");
    const field = bindings.input.current, start = () => { bindings.composing = true; cut = false; implicit = false; }, end = (e) => { cut = e.type === "blur" && (cut || bindings.composing); bindings.composing = false; implicit = false; };
    const again = (e) => {
      if (cut || implicit) {
        bindings.composing = composingInput(e);
        if (!bindings.composing) implicit = false;
      } else if (!bindings.composing && composingInput(e)) {
        implicit = true; bindings.composing = true;
      }
    };
    field?.addEventListener("compositionstart", start); field?.addEventListener("compositionend", end); field?.addEventListener("blur", end); field?.addEventListener("input", again);
    return () => {
      field?.removeEventListener("compositionstart", start); field?.removeEventListener("compositionend", end); field?.removeEventListener("blur", end); field?.removeEventListener("input", again);
      if (composers.get(name) === bindings) composers.delete(name);
    };
  }, [name, composerOpen(inst), guestReadOnly()]);
  useLayoutEffect(() => {
    if (!pane && new URLSearchParams(location.search).get("presentation") !== "popout") return;
    return observeComposerWidth(bindings.input.current, () => composers.get(name) === bindings, () => bindings.composing);
  }, [name, !!pane]);
  const readOnlyGuest = guestReadOnly();
  const attachmentsSupported = !readOnlyGuest && supportsInstanceFeature(inst,"attachments");
  const names = useStore(namesStore);   // #1722: which name leads (the title)
  // #1629: this agent's theme, on this surface only; redrawn when the themes, the viewer's switch or the mode move.
  useStore(themesStore);
  const mode = useResolvedMode(lease);
  const theme = themeFor(name);
  const themeKey = JSON.stringify(theme);
  const card = useCard(name, inst.card_v);
  const [dialog, setDialog] = useState(null);       // "delete" | null
  const [recovering,setRecovering] = useState(false);
  const recoverNative = async () => {
    if (recovering) return;
    setRecovering(true);
    try {
      const response = await lease.fetch(`/ui/instances/${encodeURIComponent(name)}/recover`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirmedStopped:true})});
      const result = await response.json();
      if (lease.current() && (!response.ok || result.error)) toast(result.error || t("chat.disconnected"),false);
    } catch(error) { if (lease.current()) toast(error.message || t("chat.disconnected"),false); }
    finally { if (lease.current()) setRecovering(false); }
  };
  const [wrap, setWrap] = useState(codeWrapNow);
  const wide = useStore(chatWide).on;
  useStore(activityPrefs); useStore(activityInfoStore);          // AGEND-181: the ⋯ menu's Show activity / Show thinking
  const view = useRef(null), split = useRef(null), thread = useRef(null), bg = useRef(null), effectSurface = useRef(null);
  // M-3271: this agent's pinned messages — the header's 📌 opens the list; a pin no longer in the chat opens its copy.
  const [pinsOpen, setPinsOpen] = useState(false), [pinCopy, setPinCopy] = useState(null);
  const pinCount = usePins(guestPage() ? "" : name).pins?.length || 0;
  const openPins = () => setPinsOpen(true);
  const jumpPin = (p) => { setPinsOpen(false); void thread.current?.jumpTo(p.key, { onGone: () => setPinCopy(p) }); };
  useLayoutEffect(() => { applyTheme(view.current, theme, mode); }, [themeKey, mode]);
  // Until the agent is known its controls stand in their place, inert where each is drawn, and no command goes out. The box takes text: a draft.
  useLayoutEffect(() => { store.hold?.(name, early); return () => store.hold?.(name, false); }, [name, early]);
  // M-5491: how it looks now is what the next page starts with (first-look.js), once the host's themes are known. A split pane or a pop-out isn't that page.
  const themesRev = themesStore.get().rev;
  useEffect(() => {
    if (early || pane || guestPage() || themesRev < 0 || new URLSearchParams(location.search).get("presentation")) return undefined;
    const h = lease.timeout(() => keepLook(name, view.current, themesStore.get().themes[name] ?? null, mode), 1_000);
    return () => lease.clear(h);
  }, [name, early, themeKey, mode, themesRev]);
  useLayoutEffect(() => {
    const img = bg.current;
    if (img && img.style && theme && theme.background) img.style.setProperty("--th-bg-opacity", String(theme.background.opacity));
  }, [themeKey]);
  useEffect(() => {
    const on = codeWrapNow();
    setWrap(on); thread.current?.syncWrap?.(on);          // shown again: the choice as it is now
    const onWrap = (v) => { setWrap(v); thread.current?.syncWrap?.(v); };
    const set = codeWrapListeners(); set.add(onWrap);
    return () => set.delete(onWrap);
  }, []);
  // First visit to this instance's chat on this page: its history (a navigation — it counts as use). Back again: nothing.
  // #2188: left before it answered (passing through on the way to another chat) — the read is aborted.
  useEffect(() => {
    if (early) return undefined;                                            // M-5491: its read comes with the first status, as before
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    store.openHistory(name, lease, ac?.signal);
    return () => ac?.abort();
  }, [name, early]);
  useEffect(() => { try { if (pane?.focused !== false) localStorage.setItem("agend_last_instance", name); } catch { /* none */ } }, [name, pane?.focused]);
  // Files dragged over the chat show where they go; a drop attaches them (counted, so moving over messages does not flicker).
  useEffect(() => {
    const el = view.current; if (!el) return undefined;
    let depth = 0;
    const hasFiles = (e) => !!(e.dataTransfer && [...e.dataTransfer.types].includes("Files"));
    const offs = [
      lease.on(el, "dragenter", (e) => { if (attachmentsSupported && hasFiles(e)) { depth++; el.classList.add("dragging"); } }),
      lease.on(el, "dragover", (e) => { if (hasFiles(e)) e.preventDefault(); }),
      lease.on(el, "dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; el.classList.remove("dragging"); } }),
      lease.on(el, "drop", (e) => { depth = 0; el.classList.remove("dragging"); if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); if (attachmentsSupported) store.addFiles(name, e.dataTransfer.files); else if (!readOnlyGuest) toast(t("chat.runtimeNoAttachments"),false); } }),
    ];
    return () => offs.forEach(off => off());
  }, [lease,attachmentsSupported,readOnlyGuest]);
  // Esc stops the agent's reply (as Esc in its terminal would): from the chat, while it works, and only when nothing
  // else that Esc would close is open (a dialog, a menu, the Session menu).
  useEffect(() => lease.hold(onPanelKey((e) => {
    if (readOnlyGuest || paneNow.current?.focused === false || e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
    if (!R().isBusy(store.state.exec[name]) || store.state.stopping[name] || store.state.cancelling[name]) return;
    if (document.querySelector("dialog[open], .menu-list, .pop")) return;
    const active = document.activeElement;
    if (active && active !== document.body && !(view.current && view.current.contains(active))) return;
    e.preventDefault();
    store.cancelReply(name);
  })), [lease]);
  const items = [...chatAgentMenuItems({ name, inst, wide, pinCount, onPins: openPins, onDelete: () => setDialog("delete"),
    onDetails: () => (paneNow.current?.navigate || navigate)(detailsPath(name)), onSplit: () => appStore.get().chatWorkspace.pick() }),
    // M-4350 PR 2: its archived sub-topics (only when there are some). M-4521: a child's Back and Archive; a parent's
    // open sub-topics and New sub-topic on a narrow screen, where the header's chip doesn't fit.
    // In a Split Chat pane and a pop-out window (any width) the header hides the chip, as a narrow screen does (Neon and
    // Prism on #5294): a pop-out has no pane, so it is known by its presentation, as the composer's width watch knows it.
    ...(hasSubTopics("subTopicMenuItems")
      ? subTopics.subTopicMenuItems(name, inst, appStore.get().instances, { narrow: chipHidden(pane), onArchived: () => setDialog("archivedSubTopics") })
      : archivedMenuItems(name, inst, appStore.get().instances, () => setDialog("archivedSubTopics")))];
  // #1920 phase 3: a guest has this chat only — no Details, View or Log to switch to, no lifecycle, colour, theme,
  // effect management or delete (a guest's status frame carries no model or effort either, so those chips do not show).
  const guest = guestPage();
  const guestCtx = guest && inst.runtime !== "windows" && typeof inst.context_pct === "number" && Number.isFinite(inst.context_pct)
    ? Math.round(Math.min(100, Math.max(0, inst.context_pct))) : null;
  // #1269 quick actions: the model and effort it runs, each a way to /model or /effort (the same pick list).
  const pick = (command) => store.runCommand(name, command, "", { alive: () => lease.current() });
  const narrow = useMedia(PHONE_Q);
  modelPickerStyles(); rt.s1898Styles();
  const rtPlace = rt.usePlace(), rtOn = rtPlace !== "now" && !guest && supportsInstanceFeature(inst, "commands") && inst.runtime !== "windows";
  // M-5472: these tooltips have what the row may have no room for. To a screen reader one tag says it all, whichever are drawn
  // (Prism, #5910): the computer's, or its state while it is offline; the others are hidden from it, so nothing is read twice.
  const machineTitle = inst.machine_id ? `${t("chat.machineName",machineName(inst.machine_id,inst.machine_name))}${inst.runtime === "windows" ? " · Windows" : ""}` : "", offlineKey = inst.machine_status === "revoked" ? "chat.machineRevoked" : "chat.machineOffline";
  const offlineTitle = !early && inst.machine_id && inst.machine_status !== "online" ? `${t(offlineKey)} · ${machineTitle}` : "";
  const sub = html`<${SubTopicChildLine} name=${name} inst=${inst} /><${SubTopicChip} name=${name} inst=${inst} />
    ${inst.backend ? (narrow
      ? html`<${PhoneCliBadge} name=${name} inst=${inst} guest=${guest} />`
      : rtOn ? rtPlace === "header" ? html`<${rt.HeaderBox} name=${name} inst=${inst} />` : null
      : html`<${HeaderCli} inst=${inst} guest=${guest} onPick=${pick} />`) : null}
    <${ExceptionTag} inst=${inst} beside=${[machineTitle || (inst.runtime === "windows" ? "Windows" : ""), inst.native_cli_verification === "unverified" ? t("nativecli.unverified") : "", adapterMode.modeBadgeText?.(inst)]} />
    <${ModeBadge} inst=${inst} className="hd-mode" />
    ${inst.runtime === "windows" ? html`<span class="tag hd-windows" aria-hidden=${inst.machine_id ? "true" : undefined}>Windows</span>` : null}
    ${nativeCliTag(inst)}${inst.machine_id ? html`<span class="tag runtime-machine-tag" title=${machineTitle} role=${offlineTitle ? undefined : "img"} aria-label=${offlineTitle ? undefined : machineTitle} aria-hidden=${offlineTitle ? "true" : undefined}>${machineName(inst.machine_id,inst.machine_name)}</span>${offlineTitle ? html`<span class="tag runtime-machine-offline" role="img" title=${offlineTitle} aria-label=${offlineTitle}>${t(offlineKey)}</span>` : null}` : null}
    ${!(rtOn && !narrow) && effortChip(inst) && supportsInstanceFeature(inst,"effort") ? (guest
      ? html`<span class="tag chat-effort-readonly" title=${t("chat.chipEffort", effortChip(inst))}>${effortChip(inst)}</span>`
      : html`<button type="button" class="hd-chip" title=${t("chat.chipEffort", effortChip(inst))} aria-label=${t("chat.chipEffort", effortChip(inst))} onClick=${() => pick("effort")}>${effortChip(inst)} ▾</button>`) : null}
    ${guestCtx != null ? html`<span class="tag chat-ctx-readonly" title=${t("chat.chipContext", guestCtx)}>${guestCtx}%</span>` : null}`;

  return html`<div class=${`panel p-chat${wrap ? " wrap-code" : ""}`} data-width=${wide ? "full" : undefined} ref=${view}>
    <${PanelHeader} held=${early} title=${inst.runtime === "windows" ? inst.display_name || name : headerName(namesOf(inst || { name }, names.primary))} sub=${sub}
      pageControls=${{ CardMenu, card, navKey, usage: supportsInstanceFeature(inst,"usage"), ...(guest ? {} : { Pins: PinsButton, pins: { name, onOpen: openPins } }) }} pageActions=${[
        ...items]}
      nav=${guest ? (guestTrusted() ? html`<${InstanceSwitch} name=${name} instance=${inst} current="chat" guest=${true} held=${early} />` : null) : html`<${InstanceSwitch} name=${name} instance=${inst} current="chat" held=${early} />`}>${guest ? null : html`<${PinsButton} name=${name} onOpen=${openPins} />`}<${CardMenu} card=${card} /><${HeaderTools} navKey=${navKey} usage=${false} />${guest ? null : html`<${rt.AccountTag} name=${name} inst=${inst} />`}${supportsInstanceFeature(inst,"usage") ? html`<${UsageButton} navKey=${navKey} />` : null}${guest ? null : html`<${ChatMoreMenu} items=${items} name=${name} inst=${inst} card=${card} navKey=${navKey} lease=${lease} />`}</${PanelHeader}>
    <${ChatCard} key=${name} name=${name} card=${card} />
    ${pinsOpen ? html`<${PinsDialog} name=${name} onClose=${() => setPinsOpen(false)} onJump=${jumpPin} />` : null}
    ${pinCopy ? html`<${PinCopyDialog} pin=${pinCopy} onClose=${() => setPinCopy(null)} />` : null}
    <${AgentWidget} slot="chat_header" widget=${widgetFor(name, "chat_header")} binds=${instanceBinds(inst, exec, awaiting)} />
    <div class="chat-split" ref=${split}>
      <div ref=${effectSurface} class=${`chat-main${theme && theme.background ? " has-th-bg" : ""}`}>
        ${theme && theme.background ? html`<img ref=${bg} class=${`th-bg th-bg-${theme.background.fit}`} src=${themeImageUrl(name, theme.background.image)} alt="" aria-hidden="true" decoding="async" />` : null}
        <${ChatAmbient} name=${name} surface=${effectSurface} part="layer" />
        <${AmbientMotionNote} name=${name} />
        <${SetupFinishCard} name=${name} onSendStarter=${(text) => {
          if (!store || !text) return;
          if (typeof store.sendQuickReply === "function") void store.sendQuickReply(name, text);
          else { store.setDraft(name, text); void store.send(name); }
        }} />
        ${inst.general_topic ? html`<${GeneralLocation} name=${name} attentionOnly=${true} />` : null}
        <${NativePaneRecovery} name=${name} inst=${inst} lease=${lease} />
        ${inst.native_blocked ? html`<${TopNotice} cls="windows-agent-blocked" role="alert" summary=${stripText("blocked")} actions=${html`<button type="button" class="btn" disabled=${recovering} onClick=${recoverNative}>${t("chat.nativeRecover")}</button>`}><p>${t("chat.nativeBlocked")}</p></${TopNotice}>` : null}
        <${Thread} name=${name} bindings=${bindings} label=${shownName(inst, name)} th=${thread} firstLine=${subTopicFirstLine(inst)} />
        <${SubTopicNotice} name=${name} inst=${inst} />
        ${composerOpen(inst) ? html`<${Dock} name=${name} inst=${inst} bindings=${bindings} ids=${ids} focused=${pane?.focused !== false} lease=${lease} exec=${exec} awaiting=${awaiting} early=${early} workingLabel=${theme ? theme.workingLabel : undefined} />` : null}
        <${ChatAmbient} name=${name} surface=${effectSurface} part="front" />
      </div>
      <${PreviewPanel} name=${name} nameShown=${shownName(inst, name)} split=${split} msgs=${() => store.state.msgs[name] || []} subscribe=${(fn) => store.subscribe(fn)}
        popout=${previewPopout} keyOf=${msgKey} reveal=${(k) => { const owner = thread.current; import("./preview-popout.js").then(m => m.leavePreviewWindow(), () => {}).then(() => { if (lease.current() && thread.current === owner) owner?.reveal(k); }); }} download=${downloadHtml} allow=${(commit) => setPreviewOptIn(true, commit)} />
    </div>
    <${LightboxHost} owner=${view} />
    ${attachmentsSupported ? html`<div data-trust="drop" class="drop-overlay" aria-hidden="true"><div class="drop-card"><${Icon} name="attach" size=${32} /><span>${t("chat.dropHere")}</span></div></div>` : null}
    ${dialog === "delete" ? html`<${DeleteDialog} name=${name} inst=${inst} onClose=${() => setDialog(null)} />` : null}
    ${dialog === "archivedSubTopics" ? html`<${ArchivedSubTopicsDialog} name=${name} onClose=${() => setDialog(null)} />` : null}
    <${SubTopicStartHost} name=${name} />
    <${ForwardHost} name=${name} />
    ${guest ? null : html`<${rt.RtMenuHost} name=${name} inst=${inst} working=${R().isBusy(exec)} /><${rt.PreviewSwitch} />`}
  </div>`;
}

/**
 * #2053: the last THREAD_KEEP chats' threads are kept when their view leaves (the chat view is keyed by instance, so
 * each switch built the thread again: a revisit was no faster than a first visit). A kept thread is its list element
 * and its renderer, and nothing more: it leaves as a chat always did (previews stop), with no subscription or timer
 * left; shown again, one render draws only what changed meanwhile, where the reader was. A new language, another
 * document, or more than the budget lets one go.
 *
 * #2184: the budget (raised for people who switch among ~10 favourites): up to THREAD_KEEP threads on a wide screen and
 * THREAD_KEEP_NARROW on a narrow one (a phone), and THREAD_KEEP_NODES drawn messages in all, so memory stays bounded
 * however long the chats are. Over it, the least recently shown goes first — one that is not a favourite before a
 * favourite; the chat on screen never goes.
 */
export const THREAD_KEEP = 12;
export const THREAD_KEEP_NARROW = 6;
export const THREAD_KEEP_NODES = 2400;
/**
 * #2188: a chat shown for less than this, on the way to another (clicking down the sidebar), is not kept: it is let go
 * as it leaves, so passing through chats never evicts the ones in use. One that was already kept stays kept.
 */
export const THREAD_PASS_MS = 1000;
const monotonic = () => (typeof performance === "object" && typeof performance.now === "function" ? performance.now() : Date.now());
let now = monotonic;
/** Tests only: the clock THREAD_PASS_MS is measured on (null: the page's monotonic clock). */
export function setThreadClock(fn) { now = typeof fn === "function" ? fn : monotonic; }
/**
 * The kept threads to let go, in order. `kept`: [name, drawn messages], least recently shown first; `current`: the
 * one on screen (never let go).
 */
export function threadsToLetGo(kept, current, { keep, maxNodes, favorites, protected: protectedNames = new Set() }) {
  let count = kept.length, nodes = kept.reduce((n, [, d]) => n + d, 0);
  const out = [];
  const order = [...kept.filter(([n]) => n !== current && !protectedNames.has(n) && !favorites.has(n)), ...kept.filter(([n]) => n !== current && !protectedNames.has(n) && favorites.has(n))];
  for (const [n, d] of order) {
    if (count <= keep && nodes <= maxNodes) break;
    out.push(n); count--; nodes -= d;
  }
  return out;
}
const PHONE_Q = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";
const narrowScreen = () => typeof matchMedia === "function" && matchMedia(PHONE_Q).matches;

/** M-5469: the least of a model ID without a shorter name that is worth showing (its end, after "…"): about ten letters. */
const MODEL_TAIL_MIN = 64;
/**
 * What the header's row beside the name gives up for the rest to be whole, in this order (M-5469, M-5472), so that no label is
 * cut to a leftover like ")" or "Cla", and no button at all: the note that a sub-topic is kept open; the model, down to its
 * short name, or the end of an ID that has none, or nothing; the CLI's name, its logo stays; the names of the parent and the
 * computer end in "…"; "Archive sub-topic" and "Discord sync paused" are icons, and an offline computer's name is in its
 * tooltip; and last, so are the way to the parent and "Windows". If an exception (M-5498) still lacks room then, a long name gives
 * it a little more; then what only describes the agent goes (its computer, ACP, an unverified CLI; the exception's tooltip has
 * them); and only if that isn't enough is it its dot, as on a phone. Tried on the drawn row (model-picker.css reads the attributes), before anything is painted.
 * Answers how the model and the CLI are shown: full, short, tail, none (no model), or logo (no CLI name either).
 */
export function fitHeaderRow(row, strip = row.querySelector(".chat-cli")) {
  const model = strip.querySelector(".chat-cli-model"), short = model?.getAttribute("data-short");
  const wider = (el) => !!el && el.scrollWidth > el.clientWidth, topic = row.querySelector(".sub-topic-of");   // topic: what it can't hold lies on its neighbour
  const over = () => wider(row) || wider(strip) || wider(topic);
  const whole = () => !over() && !wider(model);
  const show = (fit) => { strip.setAttribute("data-fit", fit); return fit; };
  for (const [el, name] of [[row, "data-note"], [row, "data-names"], [row, "data-state"], [strip, "data-cli"]]) el.removeAttribute(name);
  show("full");
  if (whole()) return "full";
  if (row.querySelector(".sub-topic-kept, .sub-topic-paused")) { row.setAttribute("data-note", "off"); if (whole()) return "full"; }
  if (model) {
    if (short) { show("short"); if (whole()) return "short"; }
    else { show("tail"); if (!over() && model.clientWidth >= MODEL_TAIL_MIN) return "tail"; }
    show("none"); if (!over()) return "none";
  }
  const logo = !!strip.querySelector(".cli-product-mark");
  if (logo) strip.setAttribute("data-cli", "logo");
  for (const names of ["short", "off", "least"]) if (over()) row.setAttribute("data-names", names);
  if (row.querySelector(".chat-exception")) for (const state of ["tight", "alone", "dot"]) if (over()) row.setAttribute("data-state", state);
  return logo ? "logo" : "none";
}
/**
 * The desktop header's "Claude Code · Opus 5.6": two ways to /backend and /model (#5552), or the same as text for a guest.
 * The model's whole name is its button's name and tooltip; while there is no room for that button, they are the CLI's, as is
 * the CLI's own name while only its logo shows.
 */
function HeaderCli({ inst, guest, onPick }) {
  const strip = useRef(null), [gone, setGone] = useState(false);
  const cli = backendLabel(inst.backend), buttons = !guest && supportsInstanceFeature(inst, "commands");
  const model = inst.model ? (buttons || guest ? modelLabel(modelText(inst)) : modelText(inst)) : buttons ? mw("model") : "";
  const brief = shortModelName(String(model).replace(/\s*（[^）]*）\s*$/, "")), short = brief && brief !== model ? brief : undefined;
  const modelTitle = inst.model ? t("chat.chipModel", modelText(inst)) : mw("model"), cliName = `${mw("backend")} · ${cli}${gone ? ` · ${model}` : ""}`;
  useLayoutEffect(() => {
    const el = strip.current, row = el?.closest?.(".panel-sub"), room = el?.closest?.(".panel-title");
    if (!el || !row || !room || typeof ResizeObserver !== "function") return undefined;
    // M-5498: a short name keeps its own width free, not the least a long one needs, so what follows stands right after it.
    const own = room.querySelector?.("h1")?.scrollWidth;
    if (own > 0) room.style?.setProperty?.("--hd-name-own", `${own + 1}px`);
    const fit = () => setGone(["none", "logo"].includes(fitHeaderRow(row, el)));
    fit();
    const watch = new ResizeObserver(fit);                     // the room it has: the window, the sidebar, the tabs beside it
    watch.observe(room);
    return () => watch.disconnect();
  });
  // Text without buttons: one image to a screen reader, named in full whatever of it is drawn (Prism, #5910). The buttons have names of their own.
  const whole = `${cli}${model ? ` · ${model}` : ""}`;
  return html`<span class="chat-cli" ref=${strip} role=${buttons ? undefined : "img"} aria-label=${buttons ? undefined : whole} title=${!buttons && gone ? whole : undefined}>
      ${buttons ? html`
        <button type="button" class="hd-chip chat-model-entry" title=${gone ? cliName : mw("backend")} aria-label=${cliName}
          onClick=${() => inst.runtime === "windows" ? navigate(sectionPath("agents")) : onPick("backend")}><${CliProductMark} id=${inst.backend} size=${14} /><span class="chat-cli-name">${cli}</span></button>
        <span class="chat-cli-dot" aria-hidden="true">·</span><button type="button" class="hd-chip chat-model-entry chat-cli-model" data-short=${short} title=${modelTitle} aria-label=${modelTitle}
          onClick=${(e) => { noteModelMenuAnchor(e.currentTarget); onPick("model"); }}><bdi>${model}</bdi></button>`
        : html`<${CliProductMark} id=${inst.backend} size=${14} /><span class="chat-cli-name">${cli}</span>${model ? html`<span class="chat-cli-dot"> · </span><span class="chat-cli-model" data-short=${short} title=${model}><bdi>${model}</bdi></span>` : ""}`}
    </span>`;
}

/**
 * M-4856: on phone widths the chat top bar shrinks the #5567 CLI marker to a small backend logo beside the name
 * and status dot so the name isn't truncated; tapping (or activating via keyboard) shows the full "CLI · model".
 */
function PhoneCliBadge({ name, inst, guest }) {
  const [open, setOpen] = useState(false);
  const btn = useRef(null), pop = useRef(null);
  const cli = backendLabel(inst.backend);
  const model = inst.model ? modelLabel(modelText(inst)) : "";
  const effort = guest && supportsInstanceFeature(inst, "effort") ? effortChip(inst) : "";
  const pct = guest && inst.runtime !== "windows" && typeof inst.context_pct === "number" && Number.isFinite(inst.context_pct)
    ? `${Math.round(Math.min(100, Math.max(0, inst.context_pct)))}%` : "";
  const extras = [model, effort, pct].filter(Boolean);
  const full = extras.length ? `${cli} · ${extras.join(" · ")}` : cli;
  const label = extras.length ? t("chatCli.label", full) : t("chatCli.cliOnly", full);
  const popId = `cli-pop-${String(name || "").replace(/[^A-Za-z0-9_-]/g, "_")}`;

  useEffect(() => { setOpen(false); }, [name]);

  useLayoutEffect(() => {
    if (!open || !btn.current || !pop.current) return undefined;
    const place = () => {
      const anchor = btn.current, card = pop.current;
      if (!anchor || !card) return;
      const r = anchor.getBoundingClientRect?.();
      const pr = card.getBoundingClientRect?.();
      if (!r || !pr) return;
      const vw = (typeof window !== "undefined" && window.innerWidth) || 390;
      const left = Math.max(8, Math.min(r.left + r.width / 2 - pr.width / 2, vw - pr.width - 8));
      const top = Math.max(8, r.bottom + 6);
      card.style.setProperty("--cli-pop-x", `${Math.round(left)}px`);
      card.style.setProperty("--cli-pop-y", `${Math.round(top)}px`);
    };
    place();
    window.addEventListener?.("resize", place);
    window.addEventListener?.("scroll", place, true);
    return () => {
      window.removeEventListener?.("resize", place);
      window.removeEventListener?.("scroll", place, true);
    };
  }, [open, full]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (btn.current?.contains(e.target) || pop.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        btn.current?.focus({ preventScroll: true });
      } else if (e.key === "Tab") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return html`<span class="cli-badge">
    <button ref=${btn} type="button" class="cli-badge-btn" aria-label=${label} title=${full}
      aria-expanded=${open ? "true" : "false"} aria-controls=${open ? popId : undefined}
      onClick=${() => setOpen((v) => !v)}><${CliProductMark} id=${inst.backend} size=${16} /></button>
    ${open ? html`<div ref=${pop} id=${popId} class="cli-badge-pop" role="status">
      <${CliProductMark} id=${inst.backend} size=${16} />
      <span class="cli-badge-text"><span>${cli}</span>${extras.map((part) => html`<span class="cli-badge-sep" aria-hidden="true"> · </span><bdi>${part}</bdi>`)}</span>
    </div>` : null}
  </span>`;
}
/**
 * M-3167: the composer's own model picker and context ring, below this width. The header's chips give way to them
 * there (chat-work-bar.css, the same width), so the model is always in one place and never under the agent's tabs.
 */
const COMPOSER_TOOLS_Q = "(max-width: 1439px)";
/** M-3167: whether a media query matches, kept current as the window is resized (read once, it went stale: #3166). */
function useMedia(query) {
  const read = () => typeof matchMedia === "function" && matchMedia(query).matches;
  const [on, setOn] = useState(read);
  useEffect(() => {
    if (typeof matchMedia !== "function") return undefined;
    const mq = matchMedia(query), changed = () => setOn(mq.matches);
    changed();
    mq.addEventListener?.("change", changed);
    return () => mq.removeEventListener?.("change", changed);
  }, [query]);
  return on;
}
/** M-3167: the model's short name for the composer's chip on a desk ("Opus 5.5 (claude-opus-5-5)" → "Opus 5.5"). */
export function shortModelName(label) {
  const s = String(label || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  // M-3304: a version is one or two digits each (`5`, `5-5`); a dated id's date is not a minor version —
  // "claude-sonnet-6-20270101" is "Sonnet 6" (was "Sonnet 6.20270101"), "claude-opus-5-5-20261201" "Opus 5.5".
  const family = /^claude-(opus|sonnet|haiku|fable)-(\d{1,2})(?:-(\d{1,2}))?(?![\d.])/i.exec(s);
  if (family) return `${family[1][0].toUpperCase()}${family[1].slice(1).toLowerCase()} ${family[2]}${family[3] ? `.${family[3]}` : ""}`;
  return s;
}
/** Let go what the budget does not hold (after `current` was shown, or drew more). */
function trimKept(current) {
  const kept = [...keptThreads].map(([n, e]) => [n, e.thread.nodes.size]);
  const favorites = new Set(instanceNavStore.get().favorites);
  for (const n of threadsToLetGo(kept, current, { keep: narrowScreen() ? THREAD_KEEP_NARROW : THREAD_KEEP, maxNodes: THREAD_KEEP_NODES, favorites, protected: new Set(mountedThreads.keys()) })) {
    letGo(keptThreads.get(n), true); keptThreads.delete(n);
  }
}
const mountedThreads = new Map();
const keptThreads = new Map();                 // name → { thread, list, sink, lang }

// ── M-4432 (#5162): focus mode — only the messages meant for the person, per chat and per tab, nothing deleted. ──
register("chatFocus", {
  en: { onlyForYou: "Only messages for you", switchLabel: "Focus", lead: "Show only messages for you", hidden: "{0} hidden", showAll: "Show all" },
  "zh-TW": { onlyForYou: "只看給你的訊息", switchLabel: "專注", lead: "只顯示給你的訊息", hidden: "已隱藏 {0} 則", showAll: "顯示全部" },
});
const FOCUS_KEY = "agend_chat_focus";
export const focusStore = createStore({ on: null });
/** M-4440: one focus state for every chat, kept in this browser (localStorage: another chat, a reload and a new tab keep it). */
const readFocus = () => { try { return localStorage.getItem(FOCUS_KEY) === "1"; } catch { return false; } };
export function focusOf() {
  const { on } = focusStore.get(); return on !== null ? on : readFocus();
}
function applyFocus(on) {
  focusStore.set({ on });
  // The same rows through the other filter: the reader stays put, and rows that come back are not new (refilter). Every chat
  // on screen (split view shows two); a kept one off screen is drawn through the filter when it is shown again.
  for (const name of mountedThreads.keys()) keptThreads.get(name)?.thread.render(rowsOf(name), { refilter: true });
}
export function setFocus(on) {
  try { if (on) localStorage.setItem(FOCUS_KEY, "1"); else localStorage.removeItem(FOCUS_KEY); } catch { /* storage blocked: this page only */ }
  applyFocus(!!on);
}
/** Another tab's (or window's) switch: this page follows, through the same update, without writing it back. */
const focusSynced = new WeakSet();
function followFocus(win) {
  if (!win || focusSynced.has(win) || typeof win.addEventListener !== "function") return;
  focusSynced.add(win);
  win.addEventListener("storage", (e) => {
    if (e && e.key !== FOCUS_KEY && e.key !== null) return;
    // Against what this page holds (never toggled here: nothing held yet, so the change is applied).
    const held = focusStore.get().on, on = readFocus(); if (held === null || on !== held) applyFocus(on);
  });
}
/**
 * For the person: their own messages (sent, sending or failed), the agent's replies to them, and AgEnD's own lines to
 * them. Not: tool and activity steps, and one agent's messages to another — marked by the server (`crossInstance`); a
 * row from before that mark is known by what it always was: a status line with an instance link and an arrow label.
 */
export const forMe = (x) => {
  if (!x || x.role === "activity") return false;
  if (x.role !== "status") return true;
  if (x.crossInstance === true) return false;
  return !(Array.isArray(x.links) && x.links.length && / → /.test(String(x.text || "").split("\n")[0]));
};
/**
 * On: the strip above the thread says so, how many rows are hidden (counted by the thread as it draws), and Show all.
 * M-4563 (the user 12-15): it shows and fades with 最新, on the same trigger — `shown` is 最新 drawn and not idle
 * (jump-idle.js) — floating over the top of the thread, so it never moves a row. Faded, it stays in the page and the tab
 * order, and keyboard focus shows it again (as 最新); the switch under the box turns focus off too.
 */
export function FocusStrip({ name, hidden, shown = true }) {
  useStore(focusStore);
  if (!focusOf()) return null;
  return html`<div class=${`focus-strip${shown ? "" : " is-idle"}`} role="status"><span>${t("chatFocus.lead")} · ${t("chatFocus.hidden", hidden)}</span>
    <button type="button" class="btn btn-sm" onClick=${() => setFocus(false)}>${t("chatFocus.showAll")}</button></div>`;
}
/** The switch under the box (a phone's status line): the same state as the button and the strip. */
function FocusSwitch({ name }) {
  useStore(focusStore);
  const on = focusOf();
  return html`<button type="button" role="switch" class=${`focus-switch${on ? " on" : ""}`} aria-checked=${on ? "true" : "false"} title=${t("chatFocus.lead")}
    onClick=${() => setFocus(!on)}><span>${t("chatFocus.switchLabel")}</span><span class="focus-track" aria-hidden="true"><span class="focus-knob"></span></span></button>`;
}
/** Tests only: let every kept thread go. */
export function forgetKeptThreads() { for (const e of keptThreads.values()) letGo(e, true); keptThreads.clear(); }
function letGo(e, own) { e.thread.dispose(own); e.list.remove(); }

/** A chat's thread: its own list element and renderer, and a sink for the view that shows it. */
function threadEntry(name, doc) {
  const list = doc.createElement("div");
  list.className = "thread";
  list.setAttribute("role", "log");
  list.setAttribute("aria-live", "off");
  list.setAttribute("aria-label", t("chat.conversationWith", name));
  const e = { list, sink: null, lang: lang(), thread: null };
  // M-4432: the button that turns focus on shows while nothing on screen is for the person (and focus is off) — looked
  // at once per frame, after the thread's own scroll and draw reports.
  let offerFrame = 0;
  const askOffer = () => {
    if (offerFrame) return;
    offerFrame = (globalThis.requestAnimationFrame || ((f) => setTimeout(f, 16)))(() => {
      offerFrame = 0;
      const th = e.thread; if (!th || !e.sink?.setOffer) return;
      e.sink.setOffer(!focusOf() && th.hiddenCount > 0 && !th.inView((x) => forMe(x)));
    });
  };
  const thread = createThread(list, doc.createElement("div"), {
    t, tf: t, isUser: (x) => store.isUser(x, name), compactionLine, settleSent: true,   // #5501: sending → sent fades
    // M-4521, M-5888: the agent's own replies show the name its header shows (a sub-topic's title), never its id.
    senderLabel: (x) => (x && x.role === "agent" && x.sender === name ? shownOf(name) : ""), onJump: (j) => { e.sink?.setJump(j); store.setReadingUp(name, !!j.show); e.sink?.setHidden?.(e.thread?.hiddenCount ?? 0); askOffer(); },   // M-4381: what the chat holds
    // #2848: which empty — "hidden" (a guest's chat whose every message is hidden from it) differs from a plain empty
    // chat, so the explanation shows when the history answer comes after the first (empty) draw.
    onEmpty: (v) => e.sink?.setEmpty(v && store.allHidden(name) ? "hidden" : v),
    setPreviewOptIn, copyText, download: downloadHtml, toggleWrap, codeWrap: codeWrapNow,
    clickReplyButton: guestReadOnly() ? undefined : (id, index) => store.clickReplyButton(name, id, index),      // #1266
    openSecretRequest: guestPage() ? undefined : request => e.sink?.setAsk({ name, request }),   // M-4302 P2
    contactBadge: (x) => { installBadgeRefresh(); return contactBadgeHtml(x); },   // M-3339: 聯絡申請 #R… / 已准轉交 #R… (kept current)
    reviewCard: guestPage() ? undefined : (text, escape) => reviewCard(text, name, escape),
    openReview: () => showChanges(name),
    canResend: (message) => !guestReadOnly() && store.canResend(name, message),
    resendMessage: (key) => store.resendMessage(name, key),
    retryOutgoing: (clientId) => store.retryOutgoing(name, clientId),              // a failed send's Retry and Delete
    deleteOutgoing: (clientId) => store.deleteOutgoing(name, clientId),
    ...(typeof store.cancelOutgoing === "function" ? { cancelOutgoing: (clientId) => store.cancelOutgoing(name, clientId) } : {}),
    putBackOutgoing: (clientId) => { recordEdit(composerField(name)); store.putBackOutgoing(name, clientId); },   // undoable, as typing
    // #2272: reply to a message (the bar above the composer), and show the one a reply quotes.
    startReply: guestReadOnly() ? undefined : (x) => { store.startReply(name, x); focusForReply(composerField(name)); },
    findQuoted: (key, own) => store.findQuoted(name, key, own), quoteSettled: (own, shown) => store.quoteSettled(name, own, shown),
    // M-3272: scroll-back — older at the very top, the unloaded newest end again at the bottom (chat-store.js loadOlder).
    onTop: (how) => { if (!guestPage()) void store.loadOlder(name, how); },   // #4103 review N1: a guest is refused; never asked
    onBottom: () => { void store.loadNewer(name); },
    detached: () => store.pagingState(name).detached,
    notice: (text, ok = false) => toast(text, ok),
    replyButtonBusy: (id) => store.state.rbBusy.has(id),
    showWaiting: m => (appStore.get().needs || []).some(i => i.instance === name && i.reason === "claude_safeguard") || store.showWaiting(m),
    // #3731: "Send now" on a message that waits for the running turn — only while the agent works, for an ACP agent, never for a guest or public link,
    // and only for the message's author or a fleet admin (must-fix 3; server enforces author-or-admin as well).
    canSendNow: (msg) => {
      if (guestPage() || publicLinkPage() || !agentBusy(name)) return false;
      if (appStore.get().instances.find((i) => i.name === name)?.send_now_supported !== true) return false;
      if (msg?.from && store.state.resendOwner && msg.from !== store.state.resendOwner && !adminViewer()) return false;
      return true;
    },
    // M-5573: a waiting message from this device's copy leaves its room: the copy knows how the agent runs, not yet whether it still works.
    roomForSendNow: () => !guestPage() && !publicLinkPage() && (appStore.get().instances.find((i) => i.name === name) ?? store.keptHead?.(name))?.cli_adapter === "acp",
    sendNow: (messageId) => store.sendNow(name, messageId),
    sendNowBusy: (messageId) => store.state.sendingNow.has(messageId),
    pollMine: (id) => store.state.pollMine[id],                            // #1823: this device's own vote
    serverNow: () => Date.now() + store.state.clockSkew,                   // #1823: the deadline is the server's
    panel: { shown: shownKey, open: (spec, o) => openPanel(spec, o), version: panelVersion, claim: claimPanel, claims: panelClaims,   // #1481, #1704
      openMarkdown: (spec) => openMarkdown(spec) },   // M-2448: a Markdown file in the side panel
    previewFile: !guestPage() ? (spec, opener, msgKey) => previewReplyFile(name, spec, opener, msgKey) : undefined,
    previewFileLabel: replyPreviewLabel,
    openImage: (links, img) => openLightbox(links, img, annotateFor(name, img)),   // an image, full size, in the page (#3727: with 標註)
    emojis: (id) => !!emojiIndex && emojiIndex.known(id),                  // #1630: the fleet's server emoji
    mentions: (kind, id) => (mentionIndex ? mentionIndex.name(kind, id) : null),   // #1682: mention names
    taskRefs: taskRefIndex ? taskChipInfo : undefined,                          // A person's and an agent's task numbers as chips
    activity: { mount: (node, group) => mountActivity(node, group, activityCtx(name)) },   // AGEND-181: the timeline's blocks
    // M-4350 PR 2: a sub-topic line's card (started, closed, a proposal with Start / Not now), and its buttons.
    statusCard: (x) => subTopicCardHtml(x, name),
    subTopicAction: (arg, el) => subTopicThreadAction(arg, el, name),
    // M-4432: focus mode — its rule, whether it is on, and a jump to a row it hides (focus goes off, the row is shown).
    focus: { rule: forMe, on: () => focusOf(), onUnhide: () => setFocus(false) },
  });
  e.thread = thread;
  return e;
}
/** Reply puts the cursor in the box. Where the app lifts the box itself, the phone isn't to scroll the page to it (M-5877); else that scroll is what shows the box. */
const focusForReply = (field) => (field && liftOf(field) ? field.focus({ preventScroll: true }) : field?.focus());
/** While a thread is shown: what it follows. Returns what lets it all go. */
function follow(name, thread) {
  // #1630: the server-emoji list is read once a message shows a tag; when it arrives, those messages are drawn again.
  // #1682: the same for mention names — asked for the ids the messages carry; when names arrive, drawn again.
  let sawProposal = false;
  const wantEmojis = (msgs) => { if (emojiIndex && emojiIndex.wants(msgs)) emojiIndex.ensure(); if (mentionIndex) mentionIndex.ensure(msgs); if (taskRefIndex) taskRefIndex.ensure(msgs);
    if (hasProposal(msgs)) { void loadProposals(name, !sawProposal); sawProposal = true; } };   // M-4350 PR 2: a proposal card's state (pending, started, not started)
  const offs = [];
  const streamOn = appStore.get().streamOn;
  if (typeof streamOn === "function" && hasSubTopics("followProposals"))
    offs.push(subTopics.followProposals(streamOn, name, () => store.state.msgs[name]));
  offs.push(proposalsStore.subscribe(() => thread.render(rowsOf(name))));
  // M-5888: its rows carry the name it shows by: drawn again when that changes (the roster came, a rename, the names choice).
  let named = shownOf(name);
  const renamed = () => { const now = shownOf(name); if (now !== named) { named = now; thread.render(rowsOf(name)); } };
  offs.push(appStore.subscribe(renamed), namesStore.subscribe(renamed));
  if (emojiIndex) offs.push(emojiIndex.subscribe(() => thread.render(rowsOf(name))));
  if (mentionIndex) offs.push(mentionIndex.subscribe(() => thread.render(rowsOf(name))));
  // The cards the messages name — drawn again when their answer arrives, and read again when the board changed.
  if (taskRefIndex) {
    offs.push(taskRefIndex.subscribe(() => thread.render(rowsOf(name))));
    const sub = appStore.get().streamOn;
    if (typeof sub === "function") {
      let timer = null;
      const offPoll = sub("poll-applied", () => {
        if (taskRefIndex.refreshMessages) taskRefIndex.refreshMessages(store.state.msgs[name]);
        else taskRefIndex.refresh(); // A retained release index only has the board-wide refresh.
      });
      if (typeof offPoll === "function") offs.push(offPoll);
      const off = sub("tasks", () => { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = null; taskRefIndex.refresh(); }, 400); });
      offs.push(() => { if (timer) clearTimeout(timer); if (typeof off === "function") off(); });
    }
  }
  wantEmojis(store.state.msgs[name]);
  // AGEND-181/197: the activity feed — this instance's steps while the chat is shown (the Log's own read, live by steps_tick,
  // or by a poll when the stream has fallen back to polling); switched by this browser's Show activity / Show thinking.
  // Nothing is read for anyone but an admin session on the local dashboard.
  let feed = null;
  const sync = () => {
    if (activityShown() && !feed) {
      feed = observeActivity(name, {
        changed: (liveSteps) => thread.render(rowsOf(name), { liveSteps }),
        streamOn: appStore.get().streamOn,
        polling: () => globalThis.document?.body?.dataset?.webTransport === "poll" || appStore.get().connection === "polling",
        wantThinking: () => activityPrefs.get().thinking,
        working: () => agentBusy(name),
      });
      feed.start();
    } else if (!activityShown() && feed) { feed.stop(); feed = null; }
    thread.render(rowsOf(name));
  };
  if (activityShown()) sync();
  offs.push(activityPrefs.subscribe(sync));
  offs.push(() => { if (feed) { feed.stop(); feed = null; } });
  // the agent starting or stopping work redraws the live line (a turn with nothing to show yet is only a "Working…"
  // line, and the reply row that ends it may come first); a status poll that changes nothing here draws nothing.
  let wasBusy = agentBusy(name);
  // Only live receipts and this tab's send event trigger motion. History and redraws never do.
  offs.push(store.onAgentReply((reply) => {
    if (reply.instance === name) thread.enter?.(reply);
  }));
  offs.push(store.subscribe((instance, kind, sent) => {
    // A fleet-wide status poll says `null`; an activity event, the instance.
    if ((instance === null || instance === name) && wasBusy !== agentBusy(name)) {
      wasBusy = !wasBusy;
      thread.render(rowsOf(name));                                       // (a waiting message's "Send now" goes with the work)
      if (feed) feed.nudge();
    }
    if (instance !== name) return;
    if (kind === "msgs") { thread.render(rowsOf(name)); wantEmojis(store.state.msgs[name]); if (feed) feed.nudge(); }   // a message came or went: read the steps now
    // M-3272: a page of scroll-back (older at the top, newer at the bottom): drawn with the reader kept where they were.
    else if (kind === "page") { thread.render(rowsOf(name), { keep: true }); wantEmojis(store.state.msgs[name]); }
    else if (kind === "progress") thread.progress();                       // an upload moved: its bar, in place
    // Sent while scrolled back past an unloaded newest end: the live chat again, then its end (M-3272).
    else if (kind === "sent") {
      if (store.pagingState(name).detached) void store.backToLatest(name).then(() => thread.jumpLatest());
      else { thread.jumpLatest(); if (sent) thread.enter?.(sent); }
    }
  }));
  offs.push(P() ? P().onChange(() => thread.refreshCards()) : () => {});
  offs.push(panelStore.subscribe(() => thread.refreshCards()));   // a card shows whether the panel has its block
  return () => { for (const off of offs) off(); };
}

/** The thread's view: Preact owns the scroller and the jump pill; the kept list (chat-thread.js) is put inside it. */
export { JUMP_IDLE_MS };
// M-5223: here, not in the shared chat-strings.js: a tab open across an update keeps that one.
register("chatHistoryFail", {
  en: { all: "This chat's messages couldn't be loaded.", earlier: "Earlier messages couldn't be loaded." },
  "zh-TW": { all: "無法載入這個聊天的訊息。", earlier: "無法載入先前的訊息。" },
});
function Thread({ name, label = name, th, bindings, firstLine = "", handsOver = false }) {
  const pane = paneContext.usePane?.(), paneNow = useRef(pane); paneNow.current = pane;
  const scroller = useRef(null), host = useRef(null);
  const [jump, setJump] = useState({ show: false, unseen: 0 });
  const [offer, setOffer] = useState(false);                                   // M-4432: nothing on screen is for the person
  const [hidden, setHidden] = useState(0);                                     // M-4432: rows the focus rule hides (the thread counts)
  const focusOn = useStore(focusStore).on ?? focusOf();
  const [empty, setEmpty] = useState(false);
  useChatTick(name, ["history"]);
  const history = store.historyState(name);                                    // M-5223: a failed read is never an empty chat
  // M-3492/M-3493: 最新 fades out JUMP_IDLE_MS after the last scroll (shared with the Hub's threads: jump-idle.js).
  const [ask, setAsk] = useState(null);
  const jumpIdle = useJumpIdle(scroller, jump.show, name);
  // #5500: the pill stays mounted when it goes; a focused one lets focus go then, as an unmounted one did (its idle fade
  // reads focus from the button, and a hidden, inert button must never hold it).
  useLayoutEffect(() => {
    const b = jumpIdle.ref.current;
    if (!jump.show && b && b.ownerDocument.activeElement === b) b.blur();
  }, [jump.show]);
  useLayoutEffect(() => { keptThreads.get(name)?.list.setAttribute("aria-label",t("chat.conversationWith",label)); },[name,label]);
  useLayoutEffect(() => {
    const doc = host.current.ownerDocument;
    let e = keptThreads.get(name);
    // Kept only while it can be shown as it is: the same language, and this page's own document.
    if (e && (e.lang !== lang() || e.list.ownerDocument !== doc)) { letGo(e, true); keptThreads.delete(name); e = undefined; }
    const owner = {}; mountedThreads.set(name, owner);
    followFocus(doc.defaultView ?? globalThis.window);                        // M-4440: focus is one state in this browser
    const kept = !!e;
    if (e) keptThreads.delete(name);
    else e = threadEntry(name, doc);
    keptThreads.set(name, e);                                              // the most recent last
    // A thread already kept is trimmed against at once; a new one first has to stay (see THREAD_PASS_MS).
    if (kept) trimKept(name);
    const shownAt = now();
    const thread = e.thread, sc = scroller.current, ls = e.list;
    ls.setAttribute("aria-label",t("chat.conversationWith",label));
    e.sink = { setJump, setEmpty, setAsk, setOffer, setHidden };
    host.current.append(ls);
    thread.attach(sc);
    th.current = thread;
    // Up to date, at the reader's place (the bottom unless they had scrolled up); a kept one's cards say what they can do.
    thread.render(rowsOf(name), { restore: store.state.scrollMemo[name] ?? null });
    if (kept) thread.refreshCards();
    const opening = guestPage() ? null : timeChatOpen(kept ? null : ls, name, () => store.keptAt?.(name) != null, () => store.keptLookup?.(name) ?? null); // M-5444: a kept one is there at once
    const unfollow = follow(name, thread);
    // After `follow`, which draws what a change brought: by now an empty list is an empty chat, or one that couldn't be read.
    const settled = () => { if (store.state.historyLoaded.has(name) || store.state.historyFailed.has(name)) opening?.settled(); };
    const offSettled = store.subscribe((instance) => { if (instance === name) settled(); });
    settled();
    const onScroll = () => { store.state.scrollMemo[name] = thread.onScroll(); };
    sc.addEventListener("scroll", onScroll, { passive: true });
    ls.addEventListener("click", thread.onClick);
    // #2272: the message menu, swipe left / long-press on a phone, R on a focused message.
    const offActions = installMessageActions(ls, {
      t, messageOf: thread.messageOf, rove: thread.rove, canReply: () => !guestReadOnly(),
      reply: (x) => { store.startReply(name, x); focusForReply(bindings.input.current); },
      copyText, notice: (text, ok = true) => toast(text, ok),
      linkOf: (x) => `${location.origin}/ui/chat/${encodeURIComponent(name)}#m=${msgKey(x)}`,
      // M-5992: Forward — an administrator's, on a stored message of a person or an agent.
      forward: (x) => openForward(name, x), forwardLabel: t("chatForward.menu"), canForward: (x) => !guestReadOnly() && mayForward(x),
      // M-3271: Pin / Unpin — an admin's (the host answers who may: pinOffered), on a stored agent or person message.
      pin: (x) => { const key = msgKey(x); void setPin(name, key, !isPinned(name, key)); },
      pinned: (x) => isPinned(name, msgKey(x)),
      canPin: (x) => !guestPage() && pinOffered(name) && (x.role === "agent" || x.role === "user") && /^[0-9a-f]{1,32}-\d{1,15}$/.test(msgKey(x)),
      // M-4350 PR 2: Branch into a sub-topic — from a stored agent or person message of an agent that may have one.
      subTopic: (x) => openSubTopicStart(name, msgKey(x)), subTopicLabel: t("subTopic.branchHere"),
      canSubTopic: (x) => mayStartSubTopic(appStore.get().instances.find((i) => i.name === name)) && (x.role === "agent" || x.role === "user")
        && /^[0-9a-f]{1,32}-\d{1,15}$/.test(msgKey(x)),
    });
    // M-3326: a table's cells selected as a spreadsheet's (a desk: drag down a column or across a block; Ctrl/Cmd+C as TSV).
    const offCells = installTableSelection(ls, { phone: () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches });
    // M-2789: select a passage in a message → 「引用」 → it goes into the composer as a quote at the caret, repeatable.
    const offQuote = installQuoteSelection(ls, {
      field: () => bindings.input.current,
      canQuote: () => !!bindings.input.current,
      phone: () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches,
      composerBox: () => bindings.box.current,
      threadBox: () => sc,
      targets: () => appStore.get().chatWorkspace?.quoteTargets?.(name) || [],
      insert: (text) => {
        const field = bindings.input.current;
        const value = store.state.drafts[name] || "";
        // The caret where the person left it in the composer (kept when it lost the focus); never touched: the end.
        const caret = field && field.dataset.touched === "1" ? composerCaret(field, value) : value.length;
        const r = insertQuote(value, caret, text);
        if (!r) return;
        // Through the composer's own typing path (its onInput: the draft, the palette, the box's height), as a keystroke
        // would — the store alone doesn't redraw the box. No composer on screen: the draft, for when it is.
        if (field) {
          const set = typeof HTMLTextAreaElement === "function" ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set : null;
          if (set) set.call(field, r.value); else field.value = r.value;
          field.dispatchEvent(new Event("input", { bubbles: true }));
        } else store.setDraft(name, r.value);
        const phone = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
        // After the box redraws with the new text: the caret after the quote, in view. A phone keeps its keyboard down.
        setTimeout(() => {
          const el = bindings.input.current; if (!el || composers.get(name) !== bindings || el !== field) return;
          el.dataset.touched = "1";
          try { el.setSelectionRange(r.caret, r.caret); } catch { /* not a text field */ }
          if (!phone) el.focus();
          showCaret(el, r.caret);
        }, 0);
      },
    });
    // A copied message link (#m=<boot>-<id>): show that message, flashed.
    const linked = !paneNow.current && /^#m=([0-9a-f]{1,32}-\d{1,15})$/.exec(location.hash);
    if (linked) void thread.jumpTo(linked[1]);
    // #2293: search opening a message of this chat while it is shown — the address's #m= changes, the route does not.
    // Only this chat's address: during a jump to another chat this one is still mounted for a moment.
    const onHash = () => {
      const m = /^#m=([0-9a-f]{1,32}-\d{1,15})$/.exec(location.hash);
      if (m && location.pathname === `/ui/chat/${encodeURIComponent(name)}`) void thread.jumpTo(m[1]);
    };
    if (!paneNow.current) window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      offSettled(); if (!handsOver) opening?.stop();                         // handed over: the list stays on screen, and so does its first message
      unfollow();
      offActions(); offQuote(); offCells();
      sc.removeEventListener("scroll", onScroll);
      ls.removeEventListener("click", thread.onClick);
      if (mountedThreads.get(name) === owner) mountedThreads.delete(name);
      e.sink = null;
      th.current = null;
      // Passed through (new, and shown under THREAD_PASS_MS): let go. Otherwise kept for a later visit, within the budget; so is one that hands over to the
      // full chat (KeptChat), however soon that comes: it is not drawn twice while the page is opening.
      if (keptThreads.get(name) === e && !kept && !handsOver && now() - shownAt < THREAD_PASS_MS) { keptThreads.delete(name); letGo(e, false); }
      else if (keptThreads.get(name) === e) { thread.park(); ls.remove(); trimKept(null); }   // kept for a later visit: the chat left
      else letGo(e, false);                                                // let go meanwhile (a new language)
    };
  }, [name]);
  useLayoutEffect(() => {
    if (!pane) return;
    const linked = /^#m=([0-9a-f]{1,32}-\d{1,15})$/.exec(pane.hash || "");
    if (linked) void th.current?.jumpTo(linked[1]);
  }, [name, pane?.hash]);
  return html`<${Fragment}>
    ${ask?.name === name && html`<${SecretDialog} key=${ask.request.id} instance=${name} label=${label} request=${ask.request} onClose=${() => setAsk(null)} />`}
    <div class="scroller" ref=${scroller}>
    <div class="focus-dock"><${FocusStrip} name=${name} hidden=${hidden} shown=${!!jump.show && !jumpIdle.idle} /></div>
    ${history === "failed" ? html`<${ErrorState} message=${t(empty ? "chatHistoryFail.all" : "chatHistoryFail.earlier")} onRetry=${() => void store.openHistory(name)} />`
      : history === "loading" || (history === "first" && empty) ? html`<${Skeleton} variant="rows" lines=${3} say=${true} />` : null}
    ${history === "kept" || history === "keptFailed" ? html`<div class="kept-line" role="status"><span class="note">${t(history === "kept" ? "chatCopy.updating" : "chatCopy.failed", chatTime(new Date(store.keptAt(name)).toISOString(), { yesterday: (hm) => t("chatCopy.yesterday", hm) }))}</span>${
      history === "keptFailed" ? html`<button type="button" data-trust="thread-control" class="btn btn-sm" onClick=${() => void store.openHistory(name)}>${t("chatCopy.again")}</button>` : null}</div>` : null}
    <div class="thread-host" ref=${host}></div>
    ${history ? null : empty === "hidden" ? html`<${Empty} icon="chat" title=${t("chat.guestAllHidden")} hint=${t("chat.guestAllHiddenHint")} />`
      : empty ? html`<${Empty} icon="chat" title=${firstLine || t("chat.noMessages")} hint=${firstLine ? t("chat.noMessages") : undefined} />` : null}
    </div><div class="jump-dock">${/* #5500: always mounted, so it fades in and out (chat-motion.css) instead of popping; while not needed it is
      hidden, inert and out of the tab order. It is idle too, so a tab with an app.css older than chat-motion.css still
      hides it (unseen, untappable). */ ""}<button data-trust="thread-control" type="button" ref=${jumpIdle.ref} class=${`jump-latest${!jump.show ? " is-hidden is-idle" : jumpIdle.idle ? " is-idle" : ""}`}
        inert=${!jump.show} aria-hidden=${jump.show ? undefined : "true"} tabIndex=${jump.show ? undefined : -1} onClick=${() => { const t2 = th.current; if (!t2) return; if (store.pagingState(name).detached) void store.backToLatest(name).then(() => t2.jumpLatest()); else t2.jumpLatest(); }}
        onFocus=${jumpIdle.onFocus} onBlur=${jumpIdle.onBlur}
        aria-label=${jump.unseen > 0 ? t("chat.newBelow", jump.unseen) : t("chat.jumpLatest")}>
      <${Icon} name="down" size=${16} /><span class="jump-text">${jump.unseen > 0 ? t("chat.newBelow", jump.unseen) : t("chat.jumpLatest")}</span>${
        /* The user (before 2.4.0-beta.3): no unread counts for now — a phone's round button has no badge. */ ""}</button>${
      /* M-4432: nothing on screen is for the person (and focus is off): the way into focus mode, above 最新. */
      offer && !focusOn ? html`<button data-trust="thread-control" type="button" class="focus-offer" onClick=${() => setFocus(true)}>${t("chatFocus.onlyForYou")}</button>` : null}</div>
  </${Fragment}>`;
}

// Missing optional chunks on an older server never prevent chat from loading. No shared export added.
function SubagentProgress({ name }) {
  const [Component, setComponent] = useState(null);
  const offered = typeof document !== "undefined" && document.body?.dataset.subagents === "1" && !guestPage();   // M-3278: the public link's admin too
  useEffect(() => {
    if (!offered) return;
    let live = true;
    import("./subagent-row.js").then(m => { if (live && typeof m.SubagentRow === "function") setComponent(() => m.SubagentRow); }, () => {});
    return () => { live = false; };
  }, [offered]);
  return offered && Component ? html`<${Component} key=${name} name=${name} />` : null;
}

/** The key that interjects, as this machine words it (⌘ on a Mac, Ctrl elsewhere). */
const steerKeyName = () => (/Mac|iPhone|iPad/.test((typeof navigator === "object" && navigator && (navigator.userAgentData?.platform || navigator.platform)) || "") ? "⌘" : "Ctrl");
/** The small text under the composer: while an agent that can take an interjection works, it says what Enter and the interject key do (#3731). */
function composerHint(inst, busy) {
  if (busy && inst?.steer_supported && !guestPage() && !publicLinkPage()) return touchScreen() ? t("chat.composerHintBusyTouch") : t("chat.composerHintBusy", steerKeyName());
  return t(supportsInstanceFeature(inst,"commands") ? touchScreen() ? "chat.composerHintTouch" : "chat.composerHint" : touchScreen() ? "chat.nativeComposerHintTouch" : "chat.nativeComposerHint");
}

/** Everything under the thread: prompts, the working line, a failed send, files waiting, and the composer. */
function Dock({ name, inst, lease, exec, awaiting, workingLabel, bindings, ids, focused, early = false }) {
  useChatTick(name, ["state"]);
  const s = store.state;
  if (guestReadOnly()) {
    return html`<div data-trust="composer" class="dock"><div class="dock-col">
      <${WorkBar} ids=${ids} name=${name} shown=${shownName(inst, name)} lease=${lease} exec=${exec} awaiting=${awaiting} workingLabel=${workingLabel} allowStop=${false} />
      <div class="sub-topic-notice guest-readonly-notice" role="status"><p>${t("guestReadOnly.notice")}</p></div>
    </div></div>`;
  }
  // M-3166 (Argon 0): a phone's one line above the box — model · effort · context, or what the agent is doing — instead of
  // the working bar; the line under the box goes with it (its Not verified is this line's right end).
  const metaLine = useMedia("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)");
  const rtUnder = rt.usePlace() === "composer" && !guestPage() && supportsInstanceFeature(inst, "commands") && inst.runtime !== "windows";
  // M-5473 (the user): what comes and goes while the agent works — its state and Stop, its subagents, "Waking…" — has one
  // place that is always there, so none of it moves the messages or the box: a phone's line above the box; on a desk the
  // quick replies' row, or without quick replies the reserved strip (#3724). chat-work-bar.css lays it out.
  // `brief`: beside quick replies there is room for the state's own word only (the header has the agent's name).
  const workLine = (brief) => html`<div class="work-line" data-composer-focus inert=${early}><${SubagentProgress} name=${name} />${metaLine
    ? html`<${ChatMetaLine} ids=${ids} name=${name} inst=${inst} lease=${lease} exec=${exec} awaiting=${awaiting} bindings=${bindings} />`
    : html`<${WorkBar} ids=${ids} name=${name} shown=${shownName(inst, name)} lease=${lease} exec=${exec} awaiting=${awaiting} workingLabel=${workingLabel} brief=${brief} bindings=${bindings} />`}</div>`;
  return html`<div data-trust="composer" class="dock"><div class="dock-col">
    <${Prompts} name=${name} />
    <div class="composer-hit" data-composer-focus onPointerDown=${focusComposerStrip} onClick=${focusComposerStrip}>
    ${metaLine ? workLine(false) : null}
    <${CommandCard} name=${name} lease=${lease} />
    ${s.waking[name] && !metaLine ? html`<p class="send-waking sr-only" role="status">${t("chat.waking", shownName(inst, name))}</p>` : null}
    <${Composer} name=${name} status=${metaLine ? null : workLine} inst=${inst} bindings=${bindings} ids=${ids} focused=${focused} label=${composerLabel(inst, name)} lease=${lease} busy=${R().isBusy(exec)} early=${early} />
    ${metaLine ? null : html`<div class="composer-row" data-composer-focus inert=${early}><${FocusSwitch} name=${name} /><${ComposerAuth} /><span
      class="hint" data-composer-focus title=${t(guestPage() || !supportsInstanceFeature(inst,"commands") ? "chat.guestMore" : "chat.composerMore")}>${composerHint(inst, R().isBusy(exec))}</span>${rtUnder ? html`<${rt.ComposerBox} name=${name} inst=${inst} />` : null}</div>`}
  </div></div></div>`;
}

/** #2233: a backend's "not signed in" choice offers Sign in (the module behind the session gate, loaded when asked). */
function openBackendSignIn(backend) {
  import("./backend-signin.js").then((m) => m.openSignIn({ backend }), () => toast(t("app.loadFailed"), false));
}

/** Reports contain plain strings; HTM escapes every title, header, cell and note. */
function CommandReport({ report, command }) {
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef(null);
  const wasExpanded = useRef(false);
  // The inline trigger is recreated when the modal closes; restore focus after its ref is mounted.
  useLayoutEffect(() => {
    if (wasExpanded.current && !expanded) trigger.current?.focus({ preventScroll: true });
    wasExpanded.current = expanded;
  }, [expanded]);
  const query = filter.trim().toLocaleLowerCase();
  // M-3943: the status report's columns sort and filter like a spreadsheet's (report-columns.js), kept per browser.
  const status = command === "status";
  const [columns, setColumnsState] = useState(() => status ? loadColumns(command, report.columns.length) : NO_COLUMNS);
  const setColumns = (next) => { setColumnsState(next); saveColumns(command, report.columns.length, next); };
  const arranged = status && columnsActive(report.rows, columns);
  const matched = status && query
    ? report.rows.filter(row => row.some(value => value.toLocaleLowerCase().includes(query))) : report.rows;
  const rows = status ? applyColumns(matched, columns) : matched;
  const narrowed = !!query || rows.length !== report.rows.length;
  const colMenu = (label, i, triggerClass) => html`<${ColumnMenu} label=${label} col=${i} rows=${report.rows} state=${columns} onChange=${setColumns} triggerClass=${triggerClass} />`;
  const ariaSort = (i) => columns.sort?.col === i ? (columns.sort.dir === "asc" ? "ascending" : "descending") : undefined;
  const view = html`<section class=${`cmd-report cmd-report-${command}${expanded ? " cmd-report-expanded" : ""}`} aria-label=${report.title}>
    ${expanded ? null : html`<h3>${report.title}</h3>`}
    <div class="cmd-report-tools">
      ${status ? html`<label class="field"><span class="sr-only">${t("chat.cmdReportFilter")}</span>
        <input type="search" aria-label=${t("chat.cmdReportFilter")} placeholder=${t("chat.cmdReportFilter")}
          value=${filter} onInput=${e => setFilter(e.target.value)} /></label>` : null}
      ${arranged ? html`<${ClearColumns} onClear=${() => setColumns(NO_COLUMNS)} />` : null}
      ${expanded ? null : html`<button type="button" class="btn btn-sm btn-ghost" ref=${trigger} data-report-expand onClick=${() => setExpanded(true)}>${t("chat.cmdReportOpen")}</button>`}
    </div>
    ${status ? html`<div class="report-col-bar" role="group" aria-label=${columnsLabel()}>${report.columns.map((label, i) => colMenu(label, i, "btn btn-sm btn-ghost report-col-chip"))}</div>` : null}
    ${status ? html`<p class="note cmd-report-count">${narrowed ? t("chat.cmdReportMatches", rows.length, report.rows.length) : t("chat.cmdReportCount", report.rows.length)}${report.notes[0] ? " · " + report.notes[0] : ""}</p>` : null}
    <div class="cmd-report-body" tabIndex="0" aria-label=${report.title}>
      ${rows.length ? html`<table class=${status ? "us-table" : "cmd-metrics"}><thead><tr>${report.columns.map((label, i) => status
          ? html`<th scope="col" aria-sort=${ariaSort(i)}>${colMenu(label, i)}</th>` : html`<th scope="col">${label}</th>`)}</tr></thead>
        <tbody>${rows.map(row => html`<tr>${row.map((value, i) => html`<td data-label=${report.columns[i]}>${value}</td>`)}</tr>`)}</tbody></table>` : narrowed ? html`<p class="note">${t("chat.cmdReportEmpty")}</p>` : null}
      ${(command === "status" ? report.notes.slice(1) : report.notes).map(note => html`<p class="note">${note}</p>`)}
    </div>
  </section>`;
  return expanded ? html`<div class="cmd-report-modal"><${Dialog} title=${report.title} wide onClose=${() => setExpanded(false)}>${view}</${Dialog}></div>` : view;
}

/** #1269: what the last chat command answered — its text, why it was refused, or a list to choose from. */
// M-3166 PR 3: the model menu's words (kept beside their caller: a retained chat dictionary has no such words).
register("modelMenu", {
  en: { title: "Model", effort: "Reasoning effort", loading: "Loading models…", opus: "Most capable, for complex and long work",
    sonnet: "Fast and capable, for everyday work", haiku: "Fastest, for simple and high-volume work",
    defaultName: "Default", defaultDesc: "Account default", opusplanDesc: "Opus plans, Sonnet executes", ctx1m: "1M context (plan-dependent)", close: "Close" },
  "zh-TW": { title: "模型", effort: "推理強度", loading: "正在讀取模型…", opus: "最強，適合複雜、長時間的工作",
    sonnet: "速度與品質兼顧，適合日常工作", haiku: "最快，適合簡單、大量的工作",
    defaultName: "預設", defaultDesc: "帳號預設", opusplanDesc: "Opus 規劃，Sonnet 執行", ctx1m: "1M 上下文（視方案而定）", close: "關閉" },
});
const mm = (key, ...args) => t(`modelMenu.${key}`, ...args);
/** Where the model control that opened the menu is (a desk anchors the menu under it); null: under the box's left end. */
let modelMenuAnchor = null, modelMenuOpener = null;
/** The control that opens the menu: where it sits (the menu goes by it) and itself (focus goes back to it on close, M-3192). */
export function noteModelMenuAnchor(el) {
  try { modelMenuAnchor = el ? el.getBoundingClientRect() : null; } catch { modelMenuAnchor = null; }
  modelMenuOpener = el || null;
}
/** M-5889: localize known Claude alias rows (default, opusplan, [1m]) and avoid repeating family descriptions or ids. */
export function modelRowCopy(o) {
  const raw = String(o.label || o.id).replace(/^✓\s*/, "");
  const sep = raw.indexOf(" — ");
  const head = sep > 0 ? raw.slice(0, sep).trim() : raw;
  const tail = sep > 0 ? raw.slice(sep + 3).trim() : "";
  const id = String(o.id || "");
  const lowerId = id.toLowerCase();
  let title;
  if (lowerId === "default") title = mm("defaultName");
  else if (lowerId === "opusplan") title = "Opus Plan";
  else title = shortModelName(modelLabel(head));
  if (o.disabled) return { title, desc: String(o.disabled), raw };
  if (lowerId === "default") return { title, desc: mm("defaultDesc"), raw };
  if (lowerId === "opusplan") return { title, desc: mm("opusplanDesc"), raw };
  if (/\[\s*1m\s*\]/i.test(id) || /1M context/i.test(tail)) return { title, desc: mm("ctx1m"), raw };
  if (lowerId === "opus" || lowerId === "sonnet" || lowerId === "haiku") return { title, desc: mm(lowerId), raw };
  if (tail && tail.toLowerCase() !== title.toLowerCase()) return { title, desc: tail, raw };
  if (id && id.toLowerCase() !== title.toLowerCase() && !title.toLowerCase().includes(id.toLowerCase())) return { title, desc: id, raw };
  return { title, desc: "", raw };
}
/**
 * M-3166 PR 3 (the user's OK of round 2): /model as a menu. One row per model — its name and one line, ✓ on the current
 * one; "More models" in place; the current model's reasoning effort as one segmented row; Refresh in the head. Picking a
 * model or an effort runs the same commands the card ran (its result then shows as the card does). A failed Refresh says
 * so in the menu and keeps the list (M-2731); a refused switch (no list with it) is the card's.
 */
function ModelMenu({ name, c, lease }) {
  const narrow = useMedia("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)");
  const close = () => store.dismissCommand(name);
  const alive = () => lease.current();
  const run = (args, action) => store.runCommand(name, "model", args, { alive, ...(action ? { action } : {}) });
  // The control that opened it is this opening's only: gone with the menu, a later typed /model is placed by the box.
  // M-3192: on a desk, focus goes back where it came from when the menu closes — that control, else the box (a typed /model).
  useEffect(() => () => {
    const back = modelMenuOpener;
    modelMenuAnchor = null; modelMenuOpener = null;
    if (narrow || typeof document === "undefined") return;
    const inMenu = !document.activeElement || document.activeElement === document.body || !!document.activeElement.closest?.(".model-menu-pop");
    if (!inMenu) return;                                   // the person moved on (clicked elsewhere): leave their focus be
    const to = back && back.isConnected !== false ? back : document.getElementById("msgIn");
    try { to?.focus?.(); } catch { /* gone */ }
  }, []);
  const pop = useRef(null);
  // M-3192: a desk's menu takes the keyboard — focus on the model in use (else the first), ↑ ↓ Home End move between its
  // buttons (rows, More, the effort row), Enter picks (they are buttons), Escape closes, Tab goes on as anywhere.
  const items = () => [...(pop.current?.querySelectorAll(".model-menu button:not([disabled])") || [])];
  useEffect(() => {
    if (narrow || !pop.current || pop.current.contains(document.activeElement)) return;
    const first = pop.current.querySelector(".model-menu-row.on:not([disabled])") || items()[0];
    try { first?.focus?.(); } catch { /* none */ }
  }, [narrow, c.choices?.options?.length || 0, !!c.busy]);
  const onKeys = (e) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const list = items(); if (!list.length) return;
    e.preventDefault();
    const at = list.indexOf(document.activeElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1
      : e.key === "ArrowDown" ? (at + 1) % list.length : (at <= 0 ? list.length - 1 : at - 1);
    try { list[next].focus(); } catch { /* gone */ }
  };
  const options = c.choices?.options || [], current = c.choices?.current ?? null, actions = c.choices?.actions || [];
  const refresh = actions.find((a) => a === "refresh" || a === "refreshAll");
  const cur = options.find((o) => o.id === current && o.effort);
  useEffect(() => {
    if (narrow) return undefined;
    const esc = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    document.addEventListener("keydown", esc, true);
    return () => document.removeEventListener("keydown", esc, true);
  }, [narrow]);
  const rows = options.filter((o) => !o.signIn).map((o) => {
    const { title: short, desc, raw: label } = modelRowCopy(o), on = o.id === current;
    return html`<button key=${o.id} type="button" role="menuitemradio" aria-checked=${on ? "true" : "false"} class=${`model-menu-row${on ? " on" : ""}`}
      disabled=${c.busy || !!o.disabled} title=${label} onClick=${() => (on ? close() : run(o.id))}>
      <span class="model-menu-text"><b>${short}</b>${desc ? html`<small>${desc}</small>` : null}</span>${on ? html`<${Icon} name="check" size=${18} />` : null}</button>`;
  });
  const body = html`<div class="model-menu" role="menu" aria-label=${mm("title")}>
    ${narrow ? null : html`<div class="model-menu-head"><span>${mm("title")}</span>${refresh ? html`<button type="button" class="icon-btn" data-model-action=${refresh} title=${mw("refresh")}
      aria-label=${mw("refresh")} disabled=${c.busy} onClick=${() => run(c.choices.args || "", refresh)}><${Icon} name="restart" size=${16} /></button>` : null}</div>`}
    ${c.error ? html`<p class="err model-menu-error" role="alert">${c.error}</p>` : null}
    ${c.busy && !options.length ? html`<p class="note model-menu-loading" role="status">${mm("loading")}</p>` : rows}
    ${actions.includes("more") ? html`<button type="button" class="model-menu-more" data-model-action="more" disabled=${c.busy} onClick=${() => run("", "more")}>${mw("more")}</button>` : null}
    ${cur ? html`<div class="model-menu-label">${mm("effort")}</div>
      <div class="model-menu-seg" role="group" aria-label=${mm("effort")}>${cur.effort.levels.map((level) => html`<button key=${level} type="button"
        class=${level === cur.effort.current ? "on" : ""} aria-pressed=${level === cur.effort.current ? "true" : "false"} disabled=${c.busy}
        onClick=${() => store.runCommand(name, "effort", level, { alive })}>${effortWord(level)}</button>`)}</div>` : null}
    ${options.some((o) => o.signIn) ? html`<div class="model-menu-signin">${options.filter((o) => o.signIn).map((o) => html`<button
      key=${`signin:${o.signIn}`} type="button" class="btn btn-sm btn-primary" onClick=${() => openBackendSignIn(o.signIn)}>${t("chat.cmdSignInTo", o.signIn)}</button>`)}</div>` : null}
  </div>`;
  if (narrow) return html`<${Dialog} title=${mm("title")} onClose=${close} cls="model-menu-sheet"
    tools=${refresh ? html`<button type="button" class="icon-btn" data-model-action=${refresh} title=${mw("refresh")} aria-label=${mw("refresh")} disabled=${c.busy}
      onClick=${() => run(c.choices.args || "", refresh)}><${Icon} name="restart" size=${16} /></button>` : null}>${body}</${Dialog}>`;
  // A desk: under the control that opened it (else above the box's left end); a click outside closes it.
  const place = (el) => {
    if (!el) return;
    const at = modelMenuAnchor, w = el.offsetWidth || 320;
    const vw = globalThis.innerWidth || 1280, vh = globalThis.innerHeight || 800;   // (a test DOM has no viewport)
    let left, top;
    // M-3304 (the user, beta.11): under the control — or above it when it sits in the lower half (the composer's chip) — and
    // never over it: a list longer than the room there scrolls within the menu (its height capped to that room), instead
    // of the menu moving up over the control and the header. Its left at the control's (kept in the viewport).
    if (at) {
      const up = at.top > vh / 2, room = Math.max(160, Math.floor(up ? at.top - 6 - 8 : vh - at.bottom - 6 - 8));
      el.style.setProperty("max-height", `${room}px`);
      const h = Math.min(el.offsetHeight || 0, room);
      left = Math.min(Math.max(8, at.left), vw - w - 8);
      top = up ? Math.max(8, at.top - 6 - h) : at.bottom + 6;
    } else {
      const box = el.closest(".p-chat")?.querySelector(".composer-box")?.getBoundingClientRect();
      el.style.setProperty("max-height", `${Math.max(160, Math.floor((box ? box.top : vh) - 16))}px`);
      const h = el.offsetHeight || 0;
      left = box ? box.left : 16; top = box ? Math.max(8, box.top - h - 8) : 72;
    }
    el.style.setProperty("left", `${Math.round(left)}px`); el.style.setProperty("top", `${Math.round(top)}px`);
  };
  return html`<div class="model-menu-scrim" onClick=${close}></div><div class="model-menu-pop" ref=${(el) => { pop.current = el; place(el); }} onKeyDown=${onKeys}>${body}</div>`;
}

const usesModelMenu = c => c?.command === "model" && (c.choices ? c.choices.step !== "backend" : c.busy && !c.error && !c.args);

function CommandCard({ name, lease }) {
  const c = store.state.commands[name];
  if (!c) return null;
  const run = (args, action) => store.runCommand(name, c.command, args, { alive: () => lease.current(), ...(action ? { action } : {}) });
  const actions = c.choices?.actions || [];
  const refresh = actions.find(a => a === "refresh" || a === "refreshAll");
  // The phone's second level: a /model option with an `effort` (its levels and the one set) opens its own list, with a way back.
  const [sub, setSub] = useState(null);
  // M-3166 PR 3 (the user's OK of round 2): /model's pick list is a menu — anchored under the model control on a desk, a
  // bottom sheet on a phone — not a card above the box. A failure, its result text and /backend stay the card.
  // The menu is /model's list: shown with its choices, or while that list loads. A model being switched to (a pick from the
  // menu, a typed "/model <id>") is the card's, as before (#4003 review).
  if (usesModelMenu(c)) return html`<${ModelMenu} name=${name} c=${c} lease=${lease} />`;
  const open = sub && sub.for === c.choices ? c.choices.options.find((o) => o.id === sub.id && o.effort) : null;
  const pickEffort = async (model, level) => {
    setSub(null);
    if (model.id !== c.choices.current) { await run(model.id); if (!lease.current() || !store.state.commands[name] || store.state.commands[name].error) return; }
    await store.runCommand(name, "effort", level, { alive: () => lease.current() });
  };
  return html`<div class=${`cmd-card${c.command === "model" ? " cmd-model" : ""}${c.error ? " bad" : ""}`} role=${c.error ? "alert" : "status"}>
    <div class="cmd-head"><span class="cmd-name mono">/${c.command}${c.command === "model" || c.choices?.step === "model" ? html` · ${mw("model")}` : null}</span>
      <div class="cmd-head-actions">${refresh ? html`<button type="button" class="icon-btn" data-model-action=${refresh} title=${mw("refresh")} aria-label=${mw("refresh")} disabled=${c.busy}
        onClick=${() => run(c.choices.args || "", refresh)}><${Icon} name="restart" size=${16} /></button>` : null}
      ${c.busy ? html`<span class="wait">${t("chat.cmdRunning", c.command)}</span>` : html`<button type="button" class="icon-btn" title=${t("chat.cmdDismiss")}
        aria-label=${t("chat.cmdDismiss")} onClick=${() => store.dismissCommand(name)}><${Icon} name="close" size=${14} /></button>`}</div></div>
    ${c.error ? html`<p class="cmd-text">${c.error}</p>` : null}
    ${c.report ? html`<${CommandReport} report=${c.report} command=${c.command} />` : c.text ? html`<pre class="cmd-text">${c.text}</pre>` : null}
    ${c.compact ? html`<p class="cmd-text cmd-phase">${c.compact === "running" ? t("chat.compactRunning")
      : c.compact === "done" ? t("chat.compactDone") : c.compact === "timeout" ? t("chat.compactTimeout", "10")
      : c.compact === "lost" ? t("chat.compactLost") : c.compact === "not_compacted" ? t("chat.compactNotCompacted") : t("chat.compactUnknown")}</p>` : null}
    ${c.choices?.step === "backend" ? html`<p class="note">${mw("next")}</p>` : null}
    ${c.choices && c.choices.prompt ?  html`<pre class="cmd-text">${c.choices.prompt}</pre>` : null}
    ${open ? html`<div class="cmd-sub"><button type="button" class="btn btn-sm btn-ghost cmd-sub-back" disabled=${c.busy} onClick=${() => setSub(null)}>‹ ${modelLabel(open.label.replace(/^✓\s*/, ""))}</button></div>
      <div class="cmd-choices cmd-effort-levels" role="group" aria-label=${mw("effort")}>${open.effort.levels.map((level) => html`<button key=${level} type="button"
        class=${`btn btn-sm${level === open.effort.current ? " current" : ""}`} aria-current=${level === open.effort.current ? "true" : undefined}
        disabled=${c.busy} onClick=${() => pickEffort(open, level)}>${effortWord(level)}</button>`)}</div>`
    : c.choices ? html`<div class="cmd-choices" role="group" aria-label=${t("chat.cmdChoose")}>${c.choices.options.map((o) => {
      const choice = html`<button key=${o.id} type="button"
      class=${`btn btn-sm${o.id === c.choices.current ? " current" : ""}`} aria-current=${o.id === c.choices.current ? "true" : undefined}
      disabled=${c.busy || !!o.disabled} title=${o.disabled || undefined} onClick=${() => { if (!o.disabled) run(o.id); }}>${c.choices.step === "backend" ? html`<span>${backendLabel(o.id)}</span>${o.disabled ? html`<span class="note">${o.disabled}</span>` : null}` : modelLabel(c.command === "model" ? o.label.replace(/^✓\s*/, "") : o.label)}</button>`;
      // On a phone (model-picker.css) the row shows its effort and a "›" to the effort list; elsewhere only the model button shows.
      return c.command === "model" && c.choices.step !== "backend" && o.effort && !o.disabled ? html`<div key=${o.id} class="cmd-choice">${choice}<button type="button" class="btn btn-sm btn-ghost cmd-effort-go"
        disabled=${c.busy} aria-label=${mw("effortFor", modelLabel(o.label.replace(/^✓\s*/, "")))} onClick=${() => setSub({ for: c.choices, id: o.id })}><span class="cmd-effort-now">${o.effort.current ? effortWord(o.effort.current) : mw("effortAuto")}</span> ›</button></div>` : choice;
    })}</div>` : null}
    ${c.command === "model" && c.choices ? html`<p class="note">${mw("selectionHint")}</p>` : null}
    ${actions.includes("more") ? html`<div class="cmd-model-more"><button type="button" class="btn btn-sm btn-ghost" data-model-action="more" disabled=${c.busy} onClick=${() => run("", "more")}>${mw("more")}</button></div>` : null}
    ${c.choices && c.choices.options.some((o) => o.signIn) ? html`<div class="cmd-choices" role="group" aria-label=${t("chat.cmdSignIn")}>${c.choices.options.filter((o) => o.signIn).map((o) => html`<button
      key=${`signin:${o.signIn}`} type="button" class="btn btn-sm btn-primary" onClick=${() => openBackendSignIn(o.signIn)}>${t("chat.cmdSignInTo", o.signIn)}</button>`)}</div>` : null}
  </div>`;
}

/** #1269 quick actions: Compact and Clear… once the instance's context is 70% used (from the status it already has). */
/** M-3115 (phone v2): a phone's context hint put away (✕) for this agent, for this tab's session. */
const CTX_HINT_KEY = (name) => `agend_ctx_hint_hidden:${name}`;
const ctxHintHidden = (name) => { try { return sessionStorage.getItem(CTX_HINT_KEY(name)) === "1"; } catch { return false; } };
function QuickActions({ name, inst, lease }) {
  const [, rerender] = useState(0);
  if (guestPage()) return null;
  const pct = inst && typeof inst.context_pct === "number" ? Math.round(inst.context_pct) : null;
  if (pct == null || pct < 70) return null;
  // M-3115: on a phone, one thin line in the status line's place (while the agent is idle) — the words, 壓縮 / 清空… as
  // text, and ✕ that puts it away for this session (the ring by the box still shows the %). A desk is unchanged.
  const line = narrowScreen() && !guestPage();
  if (line && ctxHintHidden(name)) return null;
  const busy = !!(store.state.commands[name] && store.state.commands[name].busy);
  const run = (command) => store.runCommand(name, command, "", { alive: () => lease.current() });
  const hide = () => { try { sessionStorage.setItem(CTX_HINT_KEY(name), "1"); } catch { /* this render only */ } rerender((n) => n + 1); };
  return html`<div class=${`quick-actions${line ? " qa-line" : ""}`} role="group" aria-label=${t("chat.chipContext", pct)}>
    <span class="qa-ctx">${t("chat.chipContext", pct)}</span>
    <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => run("compact")}>${t("chat.chipCompact")}</button>
    <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => run("clear")}>${t("chat.chipClear")}</button>
    ${line ? html`<button type="button" class="btn btn-sm qa-dismiss" title=${t("chatPhone.ctxHide")} aria-label=${t("chatPhone.ctxHide")} onClick=${hide}><${Icon} name="close" size=${12} /></button>` : null}
  </div>`;
}

function Prompts({ name }) {
  const list = store.promptsFor(name);
  // #5501: a card that arrives while this chat shows enters (opacity + 4px, Web Animations: its class stays as it was);
  // the ones there when the chat opens don't. A card that goes keeps its last look for --t-exit + --t-leave (it fades,
  // then collapses; inert), and only then leaves the DOM. Reduced motion (the tokens are 0) or a tab without the tokens:
  // it goes at once.
  const m = useRef(null), box = useRef(null), [, redraw] = useState(0);
  if (!m.current || m.current.name !== name) {
    for (const g of m.current?.leaving.values() || []) clearTimeout(g.timer);
    m.current = { name, first: new Set(list.map(p => p.nonce)), shown: [], leaving: new Map(), entered: new Set() };
  }
  const st = m.current, now = new Set(list.map(p => p.nonce));
  for (const [i, p] of st.shown.entries()) {
    if (now.has(p.nonce) || st.leaving.has(p.nonce)) continue;
    const root = typeof document !== "undefined" ? document.documentElement : null;
    const ms = root ? motionMs(root, "--t-exit", 0) + motionMs(root, "--t-leave", 0) : 0;
    if (!(ms > 0)) continue;
    const g = { p, at: i, timer: setTimeout(() => { if (m.current !== st) return; st.leaving.delete(p.nonce); redraw(n => n + 1); }, ms) };
    st.leaving.set(p.nonce, g);
  }
  for (const nonce of now) if (st.leaving.has(nonce)) { clearTimeout(st.leaving.get(nonce).timer); st.leaving.delete(nonce); }
  const rows = list.map(p => ({ p, motion: st.first.has(p.nonce) ? "" : "enter" }));
  for (const g of [...st.leaving.values()].sort((a, b) => a.at - b.at)) rows.splice(Math.min(g.at, rows.length), 0, { p: g.p, motion: "leave" });
  st.shown = rows.filter(r => r.motion !== "leave").map(r => r.p);
  useEffect(() => () => { for (const g of m.current?.leaving.values() || []) clearTimeout(g.timer); }, []);
  useLayoutEffect(() => {
    const cards = box.current ? [...box.current.children] : [];
    rows.forEach((r, i) => {
      if (r.motion !== "enter" || st.entered.has(r.p.nonce)) return;
      st.entered.add(r.p.nonce);
      const el = cards[i], duration = el ? motionMs(el, "--t-med", 0) : 0;
      if (duration > 0) el.animate?.([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    });
  });
  if (!rows.length) return null;
  return html`<div data-trust="permission" class="prompts" ref=${box} aria-live="polite">${rows.map(({ p, motion }) => html`
    <${PromptCard} key=${p.nonce} prompt=${p} busy=${p.busy} confirming=${p.confirming} motion=${motion}
      answer=${(action, text) => (motion === "leave" ? undefined : store.answerPrompt(p, action, text))} />`)}</div>`;
}

/**
 * "<name> is working… 0:42", "looks stuck", "Stopping…", or what it waits on at its terminal. Text only.
 * #3724: the strip is always there — idle it keeps its height and shows nothing (no button), so a state change only changes
 * what is inside it and never moves the thread or the composer (chat-work-bar.css fixes the height; long text stays one line).
 */
/** The words of a phone's line that may give way, the most needed first (the leader's and Lumen's order, M-5884). */
const lineWords = (line) => { const q = (sel) => line.querySelector(sel); return [
  q(".subagent-progress > summary > span"),                                       // "Subagents": the number stays
  q(".webauth-ask")?.parentElement.querySelector(".note") ?? q(".webauth-more"),    // "Not verified ·" only where Authorize stays, in its amber; or "· Settings"
  q(".focus-switch > span"), q(".chat-meta-more"),                                 // "Focus": the switch stays; "reply": "Stop" stays
  q(".chat-meta-time"), q(".chat-meta-word"),                                      // the dot says "Working"
]; };
/**
 * M-5884: a phone's line shows each of its words whole or not at all: from the most needed on, each that still fits. So the room one
 * leaves goes to the next, which style alone can't do. The others are out of sight (data-gone, chat-work-bar.css), not out of the page.
 */
export function fitPhoneLine(line) {
  const meta = line.querySelector(".chat-meta"), words = lineWords(line).filter(Boolean); if (!meta) return;
  const fits = () => meta.getBoundingClientRect().right <= line.getBoundingClientRect().right + 0.5;
  for (const w of line.querySelectorAll("[data-gone]")) if (!words.includes(w)) w.removeAttribute("data-gone");   // drawn again as something else
  for (const w of words) w.setAttribute("data-gone", "");
  let time = true;
  for (const w of words) {
    if (w.classList.contains("chat-meta-word") && !time) break;                    // "Working" without its time would only look cut
    w.removeAttribute("data-gone"); if (fits()) continue;
    w.setAttribute("data-gone", ""); if (w.classList.contains("chat-meta-time")) time = false;
  }
}
/** M-5936: only the running time moved on, and is as long as before (its digits are of one width): the line fits as it did, so nothing is measured. */
export const onlyTimeMoved = (changes) => !!changes?.length && changes.every((c) => c.type === "characterData" && c.target.parentElement?.classList.contains("chat-meta-time") && c.oldValue?.length === c.target.data.length);
/**
 * M-3166 (Argon 0, the user's OK of round 2): a phone's meta line above the box, 26 px, 12 px text. Left: the model, its
 * effort and the context ("Opus 5.5 · high · 56%", which opens the model's pick list) — or, while the agent is busy, what it
 * is doing and for how long ("處理中 0:12 · 56%"). Right: Not verified · Authorize (and its other states) only while this
 * browser is not verified; while the agent works with something typed, Stop (Send sends again). Hit targets 44 px.
 * M-5884: the context's percentage is never cut. Where the line has no room for all of it, words give way whole (fitPhoneLine).
 * The right end has a key: without one, it was built anew as the left turned from a button into text, and what Authorize had answered was lost.
 * What pressing Authorize answered is a sentence: it has a line of its own above this one, until it is closed or no longer true.
 */
function ChatMetaLine({ name, inst, lease, exec, awaiting, ids = {}, bindings = null }) {
  const s = store.state, busy = R().isBusy(exec) ? exec : "";
  const kind = awaiting != null ? "awaiting" : s.stopping[name] && busy ? "stopping" : busy;
  const [, tick] = useState(0), [said, setSaid] = useState(null), meta = useRef(null), missedTick = useRef(false);
  useLayoutEffect(() => {
    const line = meta.current?.closest?.(".work-line"), right = meta.current?.querySelector?.(".chat-meta-right"); if (!line) return undefined;
    // M-5944: never run fitPhoneLine (6× synchronous getBoundingClientRect() + [data-gone] mutations inside .dock)
    // while an IME composes on iPhone; defer until compositionend/blur so iOS never drops its candidate bar.
    let deferred = false, offSlide = null;
    const flushSlide = () => {
      offSlide = null;
      if (bindings?.composing || isKbSliding()) return;
      if (deferred) { deferred = false; fitPhoneLine(line); }
      if (missedTick.current) { missedTick.current = false; tick((n) => n + 1); }
    };
    const holdForSlide = () => { if (!offSlide) offSlide = onKbSlideEnd(flushSlide); };
    const fit = () => {
      if (isKbSliding()) { deferred = true; holdForSlide(); return; }
      if (bindings?.composing) { deferred = true; return; }
      deferred = false;
      fitPhoneLine(line);
    };
    fit();
    if (typeof ResizeObserver !== "function" || typeof MutationObserver !== "function") return undefined;
    // The line's own room, and what is in it (the sign-in state, the subagents, the time: drawn by others too). Stop shows by style alone, as text is
    // typed: only the right end's width tells; its fit is a frame later, as it changes that width itself.
    let frame = 0; const room = new ResizeObserver(fit), stop = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); }), words = new MutationObserver((changes) => { if (!onlyTimeMoved(changes)) fit(); });
    room.observe(line); if (right) stop.observe(right); words.observe(line, { childList: true, characterData: true, characterDataOldValue: true, subtree: true });
    const field = bindings?.input?.current;
    const onEnd = () => {
      queueMicrotask(() => {
        if (bindings?.composing) return;
        if (isKbSliding()) { holdForSlide(); return; }
        if (deferred) { deferred = false; fitPhoneLine(line); }
        if (missedTick.current) { missedTick.current = false; tick((n) => n + 1); }
      });
    };
    field?.addEventListener?.("compositionend", onEnd);
    field?.addEventListener?.("blur", onEnd);
    field?.addEventListener?.("input", onEnd);
    return () => {
      offSlide?.(); offSlide = null;
      cancelAnimationFrame(frame); room.disconnect(); stop.disconnect(); words.disconnect();
      field?.removeEventListener?.("compositionend", onEnd);
      field?.removeEventListener?.("blur", onEnd);
      field?.removeEventListener?.("input", onEnd);
    };
  }, [name, bindings?.input?.current]);
  useEffect(() => {
    if (!kind || kind === "awaiting") return undefined;
    let offSlide = null;
    const offTick = everyShown(() => {
      if (bindings?.composing) { missedTick.current = true; return; }
      if (isKbSliding()) {
        missedTick.current = true;
        if (!offSlide) offSlide = onKbSlideEnd(() => { offSlide = null; if (!bindings?.composing && missedTick.current) { missedTick.current = false; tick((n) => n + 1); } });
        return;
      }
      tick((n) => n + 1);
    }, 1000, lease);
    return () => { offSlide?.(); offTick(); };
  }, [kind, lease]);
  const pct = inst?.context_pct == null ? null : Math.round(inst.context_pct);
  const since = s.workingSince[name];
  const tail = pct != null ? ` · ${pct}%` : "", cut = (text) => html`<span key="text" class="chat-meta-text" data-composer-focus><span class="chat-meta-cut" data-composer-focus>${text}</span>${tail ? html`<span data-composer-focus>${tail}</span>` : null}</span>`;
  const commands = !guestPage() && supportsInstanceFeature(inst, "commands");
  const model = shortModelName(modelLabel(inst?.model || modelText(inst || {})));
  const effort = supportsInstanceFeature(inst, "effort") ? effortChip(inst || {}) : "";
  const word = kind ? t(kind === "stuck" ? "chat.metaStuck" : kind === "stopping" ? "chat.metaStopping" : kind === "awaiting" ? "chat.metaAwaiting" : "chat.metaWorking") : "";
  const time = kind && kind !== "awaiting" && since != null ? R().formatElapsed(performance.now() - since) : "", dot = pct != null ? " · " : "";
  // Working: the dot says it, so the word goes whole. Waiting for you, or stuck: the word matters more than its end, so it is cut with "…".
  const doing = kind === "awaiting" || kind === "stuck" ? cut(`${word}${time ? ` ${time}` : ""}`)
    : html`<span key="fit" class="chat-meta-fit" data-composer-focus><span class="chat-meta-word" data-composer-focus>${word}${time ? " " : dot}</span>${time ? html`<span class="chat-meta-time" data-composer-focus>${time}${dot}</span>` : null}${pct != null ? html`<span data-composer-focus>${pct}%</span>` : null}</span>`;
  const stop = t("chat.stopReply"), stopWord = stop.startsWith(t("chat.stopReplyShort")) ? t("chat.stopReplyShort") : stop;
  const run = (command) => store.runCommand(name, command, "", { alive: () => lease.current() });
  const label = `${model}${effort ? ` · ${effort}` : ""}`;
  return html`<div ref=${meta} class=${`chat-meta${kind ? ` busy ${kind}` : ""}`} data-trust="status" role="status" data-composer-focus>
    ${!kind && s.waking[name] ? html`<span class="chat-meta-left" data-composer-focus><span class="chat-meta-dot" data-composer-focus aria-hidden="true"></span>${cut(t("chat.waking", shownName(inst, name)))}</span>`
      : kind ? html`<span class=${`chat-meta-left${kind === "awaiting" || kind === "stuck" ? "" : " chat-meta-doing"}`} data-composer-focus><span class="chat-meta-dot" data-composer-focus aria-hidden="true"></span>${doing}</span>`
      : commands ? html`<button type="button" class="chat-meta-left chat-meta-model" title=${t("chat.chipModel", label)} aria-label=${t("chat.chipModel", label)}
          onClick=${() => (inst?.runtime === "windows" ? navigate(sectionPath("agents")) : run("model"))}>${cut(label)}<span class="chev" aria-hidden="true">⌄</span></button>`
      : html`<span class="chat-meta-left" data-composer-focus>${cut(label)}</span>`}
    <span key="right" class="chat-meta-right" data-composer-focus><${FocusSwitch} name=${name} />${busy ? html`<button type="button" id=${ids.stopBtn || "stopBtn"} class="chat-meta-stop btn-stop" disabled=${!!s.cancelling[name]} title=${t("chat.stopReplyTitle")}
      onClick=${() => store.cancelReply(name)}><span>${stopWord}</span><span class="chat-meta-more">${stop.slice(stopWord.length)}</span></button>` : null}<${ComposerAuth} onNotice=${setSaid} /></span>
  </div>${said ? html`<div class="chat-meta-said" data-composer-focus><span role="status" data-composer-focus>${said}</span><button type="button" class="chat-meta-said-close"
      title=${t("chat.cmdDismiss")} aria-label=${t("chat.cmdDismiss")} onClick=${() => setSaid(null)}><${Icon} name="close" size=${12} /></button></div>` : null}`;
}
function WorkBar({ name, shown = name, lease, exec, awaiting, workingLabel, ids, allowStop = true, brief = false, bindings = null }) {
  const s = store.state;
  const busy = R().isBusy(exec) ? exec : "";
  const kind = awaiting != null ? "awaiting" : s.stopping[name] && busy ? "stopping" : busy;
  // #5501: a state change while this chat shows fades the new state in (opacity only; the bar keeps its one height and its
  // elements, so a focused Stop keeps focus). A chat switch or a first draw doesn't: nothing replays.
  const bar = useRef(null), seen = useRef({ name, kind }), missedTick = useRef(false);
  useLayoutEffect(() => {
    const was = seen.current; seen.current = { name, kind };
    const el = bar.current;
    if (!el || was.name !== name || was.kind === kind || !kind) return;
    const duration = motionMs(el, "--t-med", 0);
    if (!(duration > 0)) return;
    for (const part of [...el.children]) {
      if (!["pulse", "lbl", "note", "elapsed"].some((c) => part.classList.contains(c))) continue;   // never Stop
      part.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    }
  }, [name, kind]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!kind || kind === "awaiting") return undefined;
    const stop = everyShown(() => { if (bindings?.composing) { missedTick.current = true; return; } tick(n => n + 1); }, 1000, lease);      // ticks only while it shows, cleared with the lease
    const field = bindings?.input?.current;
    const onEnd = () => { queueMicrotask(() => { if (!bindings?.composing && missedTick.current) { missedTick.current = false; tick(n => n + 1); } }); };
    field?.addEventListener?.("compositionend", onEnd);
    field?.addEventListener?.("blur", onEnd);
    field?.addEventListener?.("input", onEnd);
    return () => { stop(); field?.removeEventListener?.("compositionend", onEnd); field?.removeEventListener?.("blur", onEnd); field?.removeEventListener?.("input", onEnd); };
  }, [kind, lease, bindings?.input?.current]);
  // M-5473: a paused agent that a message is waking: said here, not in a line of its own.
  if (!kind && s.waking[name]) return html`<${WorkBarView} barRef=${bar} ids=${ids} kind="working" label=${t("chat.waking", shown)} elapsed="" elapsedTitle="" />`;
  if (!kind) return html`<div class="work-bar idle" ref=${bar} data-composer-focus aria-hidden="true"></div>`;
  // #1629: the agent's own working label (its theme), shown as text — only for "working", never for the other states.
  const label = kind === "working" && workingLabel ? workingLabel
    : brief ? t(kind === "stuck" ? "chat.metaStuck" : kind === "stopping" ? "chat.metaStopping" : kind === "awaiting" ? "chat.metaAwaiting" : "chat.metaWorking")
    : t(kind === "stuck" ? "chat.stuck" : kind === "stopping" ? "chat.stopping" : kind === "awaiting" ? "chat.awaiting" : "chat.working", shown);   // M-4327: the header's name
  const since = s.workingSince[name];
  // M-2904: Stop is the bar's, while the agent is busy — in the composer row it took the box's width away.
  return html`<${WorkBarView} barRef=${bar} ids=${ids} kind=${kind} label=${label} note=${awaiting || t("chat.approxNote")} noteTitle=${t("chat.approxNote")}
    elapsed=${kind === "awaiting" || since == null ? "" : R().formatElapsed(performance.now() - since)} elapsedTitle=${t("chat.elapsedTitle")}
    stop=${allowStop && busy ? { disabled: !!s.cancelling[name], title: t("chat.stopReplyTitle"), label: t("chat.stopReply"), onClick: () => store.cancelReply(name) } : null} />`;
}

/** #2272: the reply bar's quote — the first ~80 characters, or what it had instead of text. */
function replySnippet(r) {
  const text = r.text ? (r.text.length > 80 ? `${r.text.slice(0, 79).trimEnd()}…` : r.text) : "";
  return text || (r.media === "photo" ? t("chat.replyPhoto") : r.media === "document" ? t("chat.replyFile") : "");
}

const EMPTY_LIST = [];

function Composer({ name, inst, label = name, lease, busy, bindings, ids = {}, focused = true, status = null, early = false }) {
  const s = store.state;
  const input = bindings.input;
  const [, tick] = useState(0);
  const [sel, setSel] = useState(0);
  const [closedFor, setClosedFor] = useState(null);    // the draft the palette was closed on (Esc); it opens again on change
  // An IME composing: the box is the IME's until compositionend (ComposerInput, /assets/chat-composer.js).
  const value = s.drafts[name] || "";
  const files = s.pendingFiles[name] || [];
  const reply = s.replies[name];                       // #2272: the message this one will reply to
  const content = !!value.trim() || files.length > 0;
  // M-3115 (phone v2): one row — the box, the context ring and the model picker beside it — and, while the agent works
  // with nothing typed, Send is Stop (typed: Send again, and Stop is the status line's).
  // M-3167: both read live, so a window resized across them redraws (read once, a phone's ring and picker stayed on a
  // desk, unstyled). Between the phone's width and a wide desk the composer has the ring and a short model chip too.
  const narrow = useMedia("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)"), toolsHere = useMedia(COMPOSER_TOOLS_Q);
  const kbSlim = useStore(shellModule.shellStore, (st) => narrow && !!st.keyboard);
  const stopNow = narrow && busy && !content;
  // A file waiting: what goes is a message with its file, never a command (no palette, no command line). #2855: a guest's
  // palette offers only what it may run on this agent — the table's "anyone" commands (its status frame's `commands`).
  const guest = guestPage();
  const guestAllowed = useStore(appStore, (s) => (guest ? (s.instances.find((i) => i.name === name)?.commands ?? EMPTY_LIST) : null));
  // M-5944: only subscribe to the fleet roster when the @-mention menu could open (never on plain typing or mid-composition).
  const menInstances = useStore(appStore, (s) => (!bindings.composing && !/^\s*\//.test(value) && value.includes("@") ? s.instances : null));
  const attachmentsSupported = supportsInstanceFeature(inst,"attachments"), commandsSupported = supportsInstanceFeature(inst,"commands");
  // M-4302: "Send a secret" — a verified administrator's, for an agent on this computer (the server decides; the item is
  // offered only where it would be taken). M-4312: it is an item in 📎's menu, so phones (M-3115's one row) have it too.
  const [secretOpen, setSecretOpen] = useState(false);
  const webAuth = useWebAuthorization({ live: true });   // verified from the line under the composer: 📎 offers Send a secret at once
  const secretsHere = !guest && webAuth.st?.state === "verified" && !inst?.machine_id && inst?.runtime !== "windows";
  const machineUnavailable = !early && !!inst?.machine_id && inst.machine_status !== "online";
  const sendingBlocked = early || machineUnavailable || inst?.native_blocked || inst?.native_busy || (busy && !supportsInstanceFeature(inst,"send_while_busy"));
  const palette0 = !commandsSupported || files.length || closedFor === value || (guest && !guestAllowed?.length) ? null : paletteFor(value, guest ? guestAllowed : undefined);
  // M-2738 (D3): /update is the fleet's, not the agent's: offered (never to a guest). M-3967: it opens the update card.
  const rtc = rt.useChoices(), [slashAll, setSlashAll] = useState(false), slashNew = rtc.p4 !== "now" && !narrow && !guest;
  const slashOff = !commandsSupported || files.length || closedFor === value;
  useEffect(() => { if (!value.startsWith("/")) setSlashAll(false); }, [value]);
  const palette = slashNew ? (slashOff ? null : rt.slashRows(value, [...CHAT_COMMANDS, UPDATE_COMMAND], slashAll, rtc.p4))
    : palette0 && !guest && UPDATE_COMMAND.name.startsWith(value.slice(1)) ? [...palette0, UPDATE_COMMAND] : palette0;
  const rtPlaceHere = rt.usePlace();
  const pick = palette && palette.length ? palette[Math.min(sel, palette.length - 1)] : null;
  useEffect(() => { if (focused && input.current) input.current.focus(); }, [name]);
  useEffect(() => { refreshTourSpot(); });
  const setValue = (v) => { store.setDraft(name, v); setSel(0); tick(n => n + 1); };
  // A `#` at the caret offers the task cards (what the board has: its number, title, status); Enter or Tab put the
  // number in, Esc closes the list, the arrow keys choose. The caret is read from the box as the page draws (a key that only
  // moves it redraws: the box's keyup and click, below). Not for a guest (no board), a command line, or an IME still composing.
  const [refSel, setRefSel] = useState(0);
  const [refResult, setRefResult] = useState(null);
  const [refClosed, setRefClosed] = useState(null);    // the draft the list was closed on (Esc); it opens again on change
  const refCaret = useRef(null);                       // where the caret goes once a chosen number is in the box
  const box = input.current;
  // While a chosen number is on its way into the box the caret is where it will be (the box still has the old text's caret until the page has drawn it).
  // M-5944: never read box.selectionStart while an IME composes — iOS redraws/drops its candidate bar (M-3356).
  const caret = bindings.composing ? value.length : refCaret.current !== null ? refCaret.current : box && typeof box.selectionStart === "number" ? box.selectionStart : value.length;
  const refAt = taskRefIndex && !guest && !bindings.composing ? taskRefAt(value, caret) : null;
  const refKey = refAt ? `${refAt.start}:${refAt.query}` : "";
  const refItems = refResult?.key === refKey ? refResult.items : [];
  const refOpen = !!refAt && refClosed !== value && refItems.length > 0;
  const refPick = Math.min(refSel, Math.max(refItems.length - 1, 0));
  // M-4159: an `@` at the caret offers the agents — the sidebar's own roster (a guest's is only its granted agents: the
  // server filters its status) — then, never on a guest page, the people seen in this fleet's chats (GET /ui/people, an
  // admin's only). Not on a command line, and nothing while an IME is still composing.
  const [menSel, setMenSel] = useState(0);
  const [menClosed, setMenClosed] = useState(null);    // the draft the menu was closed on (Esc); it opens again on change
  const [people, setPeople] = useState(() => (peopleIndex ? peopleIndex.current() : []));
  const menAt = !bindings.composing && !/^\s*\//.test(value) ? chatMentionAt(value, caret) : null;
  const menRows = menAt ? mentionRows({ instances: menInstances || appStore.get().instances, people: guest ? [] : people, query: menAt.query }) : [];
  const menOpen = !!menAt && !refOpen && menClosed !== value && menRows.length > 0;
  const menPick = Math.min(menSel, Math.max(menRows.length - 1, 0));
  useEffect(() => {
    if (!menAt || guest || !peopleIndex) return undefined;
    let live = true;
    peopleIndex.load().then((names) => { if (live) setPeople(names); });
    return () => { live = false; };
  }, [!!menAt]);
  useEffect(() => { setMenSel(0); }, [menAt ? `${menAt.start}:${menAt.query}` : ""]);
  // The list scrolls when it is taller than the room above the box: the row the arrows reach is kept in view, and the bottom
  // fades while more rows are below (a row cut by a few px read as the end of the list).
  const menList = useRef(null);
  const [menMore, setMenMore] = useState(false);
  const [menRoomless, setMenRoomless] = useState(false);
  const menLive = menOpen && !menRoomless;             // the menu the box drives (shown, with room for a row)
  useEffect(() => { if (!menOpen) setMenRoomless(false); }, [menOpen]);
  const syncMenMore = () => { const el = menList.current; const more = !!el && mentionListHasMore(el); setMenMore((was) => (was === more ? was : more)); };
  // The list's height: never more than the room between the top of what is visible (the panel's header, or the visible
  // view's top) and the menu's bottom edge, which sits over the composer however tall the draft, a reply bar or the files make
  // it (Prism #4810: a fixed allowance let the first rows go above the view); and when more rows remain, snapped so its
  // bottom cuts the last row it shows through its text.
  const snapMenu = () => {
    const el = menList.current;
    if (!el || typeof getComputedStyle !== "function") return;
    el.style.removeProperty("--men-snap");               // CSSOM: the page's CSP allows no style attribute; app.css keeps the view's cap too
    const cs = getComputedStyle(el), inset = parseFloat(cs.borderTopWidth) || 0, bottom = parseFloat(cs.borderBottomWidth) || 0;
    const head = el.closest(".p-chat, .pane, .shell")?.querySelector(".panel-head")?.getBoundingClientRect();
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const rows = [...el.querySelectorAll("li[role=option]")].map((li) => ({ top: li.offsetTop, height: li.offsetHeight }));
    const h = mentionMenuHeight({ cssCap: el.offsetHeight, menuBottom: el.getBoundingClientRect().bottom,
      viewTop: Math.max(vv ? vv.offsetTop || 0 : 0, head ? head.bottom : 0), rows, inset, full: el.scrollHeight + inset + bottom });
    if (h != null) el.style.setProperty("--men-snap", `${h}px`);
    // Prism #4810: no room for even one row's text — the menu steps aside (laid out but hidden, so it can be measured again)
    // and the box is a plain box: not a combobox, and Enter/Tab/the arrows are its own. It comes back when the room does.
    const roomless = !mentionMenuShowsRow({ height: h, cssCap: el.offsetHeight, rows, inset });
    setMenRoomless((was) => (was === roomless ? was : roomless));
  };
  useLayoutEffect(() => {
    snapMenu();
    const el = menList.current;
    if (el) { const opt = el.querySelector('[aria-selected="true"]'); if (opt) keepMentionInView(el, opt); }
    syncMenMore();
  }, [menOpen, menPick, menRows.length, menRows.map((r) => r.key).join("\n"), value]);
  useEffect(() => {
    // The room changes without a render of this menu: the keyboard rising or the view panned (the visible view), a turn, the
    // composer box growing or shrinking (its draft's lines, a reply bar, files). Judged again a frame later — the shell sets
    // --view-h (app-shell.js) on the same resize. The menu is out of the box's flow, so its own snap never resizes the box.
    const el = menList.current;
    if (!menOpen || !el) return undefined;
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    let frame = 0;
    const raf = window.requestAnimationFrame?.bind(window) || ((f) => setTimeout(f, 16)), caf = window.cancelAnimationFrame?.bind(window) || clearTimeout;
    const again = () => { caf(frame); frame = raf(() => { snapMenu(); syncMenMore(); }); };
    window.addEventListener?.("resize", again);
    vv?.addEventListener?.("resize", again);
    vv?.addEventListener?.("scroll", again);
    const ro = typeof ResizeObserver === "function" && bindings.box.current ? new ResizeObserver(again) : null;
    ro?.observe(bindings.box.current);
    return () => { caf(frame); ro?.disconnect(); window.removeEventListener?.("resize", again); vv?.removeEventListener?.("resize", again); vv?.removeEventListener?.("scroll", again); };
  }, [menOpen]);
  useEffect(() => {
    const el = menList.current;
    if (!menOpen || !el || typeof ResizeObserver !== "function") return undefined;
    const ro = new ResizeObserver(() => syncMenMore());
    ro.observe(el);
    return () => ro.disconnect();
  }, [menOpen]);
  useEffect(() => {
    if (!refAt) { setRefResult(null); return undefined; }
    let live = true;
    const timer = setTimeout(() => { taskRefIndex.suggest(refAt.query).then((items) => { if (live) { setRefResult({ key: refKey, items }); setRefSel(0); } }); }, refAt.query ? 120 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [refKey]);
  useEffect(() => {
    const el = input.current;
    if (!el || typeof el.addEventListener !== "function") return undefined;   // the `#` list and the `@` menu (M-4159) follow the caret
    const moved = (e) => { if (bindings.composing || e.isComposing || e.keyCode === 229) return; if (e.type === "click" || /^(Arrow(Left|Right)|Home|End)$/.test(String(e.key || ""))) tick((n) => n + 1); };
    el.addEventListener("keyup", moved); el.addEventListener("click", moved);
    return () => { el.removeEventListener("keyup", moved); el.removeEventListener("click", moved); };
  }, [input.current]);
  useEffect(() => {    // after a chosen number is in the box, the caret goes behind it
    const c = refCaret.current;
    if (c === null) return;
    refCaret.current = null;
    const el = input.current;
    if (el) try { el.focus(); el.setSelectionRange(c, c); } catch { /* no selection API */ }
  });
  // Task rows keep their own interaction; only exact marked background surfaces opt into strip focus.
  const chooseRef = (v) => {
    if (!v || !refAt || bindings.composing) return;
    recordEdit(input.current);                         // #2342: a step Ctrl+Z goes back from
    const r = insertTaskRef(value, refAt, caret, v.code);
    refCaret.current = r.caret;
    setValue(r.text);
  };
  const chooseMention = (row) => {
    // Never mid-composition, whatever picked it (a key, a tap, a click): the draft and caret this render has are from before
    // the IME started, and its text would be lost (Prism #4810). compositionstart does not render, so this is the only gate.
    if (!row || !menAt || bindings.composing || !menLive) return;
    recordEdit(input.current);                         // #2342: a step Ctrl+Z goes back from
    const r = insertChatMention(value, menAt, caret, row, menRows.map((x) => x.insert));
    refCaret.current = r.caret;
    setValue(r.text);
  };
  // #1269: a command line runs the command (POST /ui/command); anything else — "/" included — is sent as before.
  // The draft is consumed only by a command that starts: one still out keeps the new line in the composer (#1476 review).
  const runLine = (cmd) => {
    if (!store.commandFree(name)) return;
    setValue("");
    if (!narrow && !cmd.args && rtPlaceHere !== "now" && rt.ownMenuFor(cmd.command)) { rt.openMenu(name, rt.ownMenuFor(cmd.command), bindings.box?.current || input.current, true); return; }
    store.runCommand(name, cmd.command, cmd.args, { alive: () => lease.current() });
  };
  // #2342: a completion is a step Ctrl+Z goes back from (to what was typed); a command that runs consumes the line.
  const complete = (c) => { if (c.more) { setSlashAll(true); setSel(4); return; } recordEdit(input.current); setValue(`/${c.name}${c.arg ? " " : ""}`); };
  // `o.steer` (#3731): Ctrl+Enter / ⌘+Enter while the agent works — the message goes into the running turn.
  const submit = (o = {}) => {
    if (early) return;
    // M-2738 (D3): AgEnD's own Update, whatever the agent's runtime can take (it never reaches the agent).
    if (!guest && !files.length && isUpdateLine(value)) { setValue(""); void openUpdateCard(); return; }
    if (sendingBlocked) return;
    if (!attachmentsSupported && files.length) { toast(t("chat.runtimeNoAttachments"),false); return; }
    if (!commandsSupported && parseCommandLine(value)) { toast(t("chat.runtimeNoCommands"),false); return; }
    if (pick) {
      if (pick.more) { complete(pick); return; }
      if (value === `/${pick.name}` && !needsArgument(pick.name)) runLine({ command: pick.name, args: "" });
      else complete(pick);
      return;
    }
    const cmd = files.length ? null : parseCommandLine(value);
    // #1920/#2855: a guest's "/…" that is not one it may run here is refused here, why said, the draft kept to edit — a
    // known command: only the channel's admins run it; anything else: it would not go as a message either.
    if (guest && /^\s*\//.test(value) && !(cmd && guestAllowed?.includes(cmd.command))) {
      toast(cmd ? t("chat.guestCommandNotAllowed", `/${cmd.command}`) : t("chat.guestNoCommands"), false); return;
    }
    if (cmd && needsArgument(cmd.command) && !cmd.args) { recordEdit(input.current); setValue(`/${cmd.command} `); return; }
    // #3731: `/steer text` is an interjection: its result is a mark on the message's own bubble, not a card.
    if (cmd && cmd.command === "steer" && cmd.args && !guest && !publicLinkPage()) { store.setDraft(name, cmd.args); store.send(name, { steer: true }); return; }
    if (cmd) { runLine(cmd); return; }
    store.send(name, o.steer ? { steer: true } : undefined);
  };
  const onKeyDown = (e) => {
    // M-4159 / M-5944: while an IME composes (Chinese, Japanese…) its keys are its own — the arrows move its candidates
    // and Enter commits one; some engines report that Enter as keyCode 229 or unflagged while bindings.composing is still true.
    if (e.isComposing || e.keyCode === 229 || bindings.composing) return;
    if (menLive) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setMenSel((n) => (Math.min(n, menRows.length - 1) + (e.key === "ArrowDown" ? 1 : menRows.length - 1)) % menRows.length); return; }
      // On a touch screen Enter is a new line (the row is tapped); anywhere else it, and Tab, put the highlighted row in.
      if (((e.key === "Enter" && !touchScreen()) || e.key === "Tab") && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); chooseMention(menRows[menPick]); return; }
      if (e.key === "Escape") { e.preventDefault(); setMenClosed(value); return; }
    }
    if (refOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setRefSel((n) => (Math.min(n, refItems.length - 1) + (e.key === "ArrowDown" ? 1 : refItems.length - 1)) % refItems.length); return; }
      // On a touch screen Enter is a new line (the list is tapped); anywhere else it, and Tab, put the highlighted card in.
      if (((e.key === "Enter" && !touchScreen()) || e.key === "Tab") && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.isComposing) { e.preventDefault(); chooseRef(refItems[refPick]); return; }
      if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); setRefClosed(value); return; }
    }
    if (palette && palette.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setSel((n) => (Math.min(n, palette.length - 1) + (e.key === "ArrowDown" ? 1 : palette.length - 1)) % palette.length);
      return;
    }
    if (pick && e.key === "Tab" && !e.shiftKey) { e.preventDefault(); complete(pick); return; }
    if (palette && e.key === "Escape" && !e.isComposing) { e.preventDefault(); setClosedFor(value); return; }
    if (reply && e.key === "Escape" && !e.isComposing) { e.preventDefault(); store.clearReply(name); return; }   // #2272
    // Enter: send (a working agent queues it). Ctrl+Enter / ⌘+Enter: an interjection while it works, a plain send when it is idle.
    const key = R().composerKey(e, { touch: touchScreen(), steer: true });
    if (key === "send") { e.preventDefault(); submit(); }
    else if (key === "steer") { e.preventDefault(); submit(busy && !guest && !publicLinkPage() ? { steer: true } : {}); }
  };
  // Files in a paste are attached; a very long text paste goes as a text file — only once it is really attached.
  const onPaste = (e) => {
    const list = e.clipboardData && e.clipboardData.files;
    const text = e.clipboardData ? e.clipboardData.getData("text") : "";
    if (list && list.length) { if (!attachmentsSupported) { if (!text) e.preventDefault(); toast(t("chat.runtimeNoAttachments"),false); return; } store.addFiles(name, list); if (!text) e.preventDefault(); return; }
    if (attachmentsSupported && R().isLongPaste(text) && store.attachPastedText(name, text)) e.preventDefault();
  };
  const paletteId = ids.cmdPalette || "cmdPalette";
  const optId = (c) => ids.cmdPalette ? `${ids.cmdPalette}-${c.name}` : `cmd-${c.name}`;
  const refListId = `${paletteId}-tasks`, refOptId = (v) => `${refListId}-${v.code}`;
  const menListId = `${paletteId}-mentions`, menOptId = (row) => `${menListId}-${menRows.indexOf(row)}`;
  const lists = useReplyLists();
  const scope = replyKey(lists, name, inst?.teams);
  const recentUserMessages = store.recentUserMessages?.(name) ?? 0;
  const addRef = useRef();
  const firstReply = lists && !lists[scope]?.length && replyPrefs.quickReplies.writable()
    ? { label: t("quick.add"), onClick: () => addRef.current?.() } : null;
  const insertReply = text => {
    const field = input.current;
    recordEdit(field);
    const start = field?.selectionStart ?? value.length;
    setValue(value.slice(0, start) + text + value.slice(field?.selectionEnd ?? start));
    requestAnimationFrame(() => {
      if (field && input.current === field) {
        field.focus();
        field.setSelectionRange(start + text.length, start + text.length);
      }
    });
  };
  return html`<${Fragment}>
    <div class="composer-shortcuts" data-composer-focus inert=${early}>
      <${QuickActions} name=${name} inst=${inst} lease=${lease} />
      <${QuickReplies} key=${name + ":" + scope} scope=${scope} agent=${name} recentUserMessages=${recentUserMessages} lists=${lists} addRef=${addRef} draft=${value} insert=${insertReply} blocked=${sendingBlocked}
        store=${store} target=${name} />
      ${status?.(!!lists?.[scope]?.length)}
    </div>
    <div class="composer-box" data-composer-focus ref=${bindings.box}>
    ${machineUnavailable ? html`<p class="note runtime-machine-unavailable" role="status">${t(inst.machine_status === "revoked" ? "chat.machineRevokedHint" : "chat.machineUnavailable",machineName(inst.machine_id,inst.machine_name))}</p>` : null}
    ${inst?.native_busy && !busy && !inst?.native_blocked ? html`<p class="note" role="status">${t("chat.nativeBusy")}</p>` : null}
    ${rtPlaceHere !== "now" ? html`<${rt.ResultNote} name=${name} />` : null}
    ${palette ? html`<ul data-trust="palette" class=${`cmd-palette${slashNew ? " rt-slash" : ""}`} data-slash=${slashNew ? rtc.p4 : undefined} id=${paletteId} role="listbox" aria-label=${t("chat.cmdCommands")}>
      ${palette.length ? palette.map((c) => c.more ? html`<li key="more" id=${optId(c)} role="option" aria-selected=${c === pick ? "true" : "false"} class=${`rt-more${c === pick ? " on" : ""}`}
          onMouseDown=${(e) => { e.preventDefault(); complete(c); }}>${t("rt.more", c.count)}</li>` : html`<li key=${c.name} id=${optId(c)} role="option" aria-selected=${c === pick ? "true" : "false"}
          class=${c === pick ? "on" : ""} onMouseDown=${(e) => { e.preventDefault(); complete(c); }}>
          <span class="cmd-name mono">/${c.name}${c.arg ? html` <span class="cmd-arg">${c.arg}</span>` : null}</span><span class="cmd-desc">${slashNew ? rt.slashLine(c.name) : t(`chat.cmd_${c.name}`)}</span></li>`)
        : html`<li class="cmd-none" role="option" aria-selected="false">${t(guest ? "chat.cmdNotGuests" : "chat.cmdNotCommand")}</li>`}
    </ul>` : null}
    ${refOpen ? html`<ul data-trust="palette" class="cmd-palette task-ref-list" id=${refListId} role="listbox" aria-label=${t("taskref.pickHint")}>
      ${refItems.map((v, i) => html`<li key=${v.code} id=${refOptId(v)} role="option" tabindex="-1" aria-selected=${i === refPick ? "true" : "false"}
          class=${i === refPick ? "on" : ""} onMouseDown=${(e) => { e.preventDefault(); chooseRef(v); }}>
          <span class="cmd-name mono">${v.code}</span><span class="cmd-desc">${v.title}</span>
          <span class=${`tb-pill st-${v.status}`}>${t(`taskref.s.${v.status}`)}</span></li>`)}
    </ul>` : null}
    ${menOpen ? html`<ul data-trust="palette" ref=${menList} class=${`cmd-palette mention-menu${menMore ? " men-more" : ""}${menRoomless ? " men-roomless" : ""}`} aria-hidden=${menRoomless ? "true" : undefined} id=${menListId} role="listbox"
      aria-label=${t("mention.list")} onScroll=${syncMenMore}>
      ${menRows.map((row, i) => html`${i === 0 || menRows[i - 1].kind !== row.kind
          ? html`<li key=${`h:${row.kind}`} class="men-head" role="presentation" aria-hidden="true">${t(row.kind === "agent" ? "mention.agents" : "mention.people")}</li>` : null}
        <li key=${row.key} id=${menOptId(row)} role="option" tabindex="-1" aria-selected=${i === menPick ? "true" : "false"}
          class=${`${row.kind === "person" ? "men-person" : "men-agent"}${i === menPick ? " on" : ""}`} onMouseDown=${(e) => { e.preventDefault(); chooseMention(row); }}>
          ${row.kind === "agent"
            ? html`<span class="cmd-name"><span class=${`dot ${mentionDotClass(dotState(row.inst, s.exec[row.insert], null))}`} aria-hidden="true"></span><span class="men-label">${row.label}</span></span>
              <span class="cmd-desc"><span class="mono">@${row.insert}</span><span class="sr-only"> · ${t("mention.agent")} · ${dotLabel(dotState(row.inst, s.exec[row.insert], null))}</span></span>`
            : html`<span class="cmd-name"><span class="dot men-nodot" aria-hidden="true"></span><span class="men-label">${row.label}</span><span class="sr-only"> · ${t("mention.person")}</span></span>`}</li>`)}
    </ul>` : null}
    ${reply ? html`<div class="reply-bar" data-trust="composer" role="status">
      <span class="reply-mark" aria-hidden="true"><svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg></span><span class="reply-label">${t("chat.replyingTo", reply.sender === name ? shownName(inst, name) : reply.sender)}</span>
      <span class="reply-text">${replySnippet(reply)}</span>
      <button type="button" class="icon-btn reply-cancel" title=${t("chat.replyCancel")} aria-label=${t("chat.replyCancel")} onClick=${() => { store.clearReply(name); input.current?.focus(); }}><${Icon} name="close" size=${14} /></button>
    </div>` : null}
    ${files.length ? html`<div class="pending-files">${files.map((f, i) => html`<${FileChip} bindings=${bindings} key=${`${f.name}-${i}`} f=${f} i=${i} name=${name} />`)}</div>` : null}
    <${ComposerInput} inputRef=${input} firstReply=${firstReply} ids=${ids} value=${value} placeholder=${t("chat.composerPlaceholder", label)} onValue=${setValue} rowKey=${kbSlim}
      onKeyDown=${onKeyDown} onPaste=${onPaste} controls=${palette ? paletteId : refOpen ? refListId : menLive ? menListId : undefined} expanded=${!!palette || refOpen || menLive}
      activeDescendant=${pick ? optId(pick) : refOpen ? refOptId(refItems[refPick]) : menLive ? menOptId(menRows[menPick]) : undefined}
      attach=${attachmentsSupported ? { title: t("chat.attachTitle"), menuLabel: t("composerMenu.attach"), onFiles: (list) => store.addFiles(name, list) } : null}
      secret=${secretsHere ? { title: sx("send"), onClick: () => setSecretOpen(true) } : null}
      stop=${HIDDEN_STOP} notYet=${early}
      tools=${toolsHere && !narrow && !guestPage() ? html`<${ComposerTools} name=${name} inst=${inst} lease=${lease} short=${true} early=${early} ringOnly=${rtPlaceHere !== "now"} />` : null}
      send=${stopNow ? { hidden: false, stop: true, disabled: !!s.cancelling[name], label: t("chat.stopReply"), title: t("chat.stopReplyTitle"), onClick: () => store.cancelReply(name) }
        : { hidden: false, disabled: !content || sendingBlocked, label: t("chat.send"), onClick: () => submit() }} />
    ${secretOpen ? html`<${SecretDialog} instance=${name} label=${label} onClose=${() => setSecretOpen(false)} />` : null}
    </div><//>`;
}

/**
 * M-3115 (phone v2): beside the box — the context's ring (from 50%; amber from 70%: /ctx, its use, model and effort) and
 * one picker for the model and its effort (/model: a phone's list opens each model's efforts) that shows the model (its
 * name says the effort too; the row leaves the box its room). The backend stays in
 * Details. The ring's fill is painted through the CSSOM (no inline style attribute under the page's CSP).
 */
function ComposerTools({ name, inst, lease, short = false, early = false, ringOnly = false }) {
  const run = (command) => store.runCommand(name, command, "", { alive: () => lease.current() });
  const pct = inst?.context_pct == null ? null : Math.round(inst.context_pct);
  const effort = supportsInstanceFeature(inst, "effort") && effortChip(inst) ? effortChip(inst, effortWord) : null;
  const full = modelLabel(inst?.model || modelText(inst || {}));
  const model = short ? shortModelName(full) : full;
  const pickLabel = effort ? `${full} · ${effort}` : full;   // the whole name is its title and accessible name
  return html`<span class="composer-tools" inert=${early}>
    ${pct != null && pct >= 50 ? html`<button type="button" class=${`ctx-ring${pct >= 70 ? " warn" : ""}`} ref=${(el) => el?.style?.setProperty("--pct", String(pct))}
      title=${[t("chat.chipContext", pct), ...contextWindowLines(inst, backendLabel(inst.backend))].join("\n")} aria-label=${t("chat.chipContext", pct)} onClick=${() => run("ctx")}><span class="ctx-dial" aria-hidden="true"><span class="ctx-pct">${pct}</span></span></button>` : null}
    ${!ringOnly && supportsInstanceFeature(inst, "commands") ? html`<button type="button" class="composer-pick" title=${t("chat.chipModel", pickLabel)} aria-label=${t("chat.chipModel", pickLabel)}
      onClick=${(e) => { if (inst?.runtime === "windows") navigate(sectionPath("agents")); else { noteModelMenuAnchor(e.currentTarget); run("model"); } }}><b>${model}</b><span class="chev" aria-hidden="true">⌄</span></button>` : null}
  </span>`;
}

function FileChip({ f, i, name, bindings }) {
  const img = useRef(null);
  const isImage = /^image\//.test(f.type) && typeof URL.createObjectURL === "function";
  useEffect(() => {
    if (!isImage || !img.current) return undefined;
    const url = URL.createObjectURL(f);
    img.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [f]);
  return html`<span class="file-chip">
    ${isImage ? html`<img ref=${img} alt="" />` : html`<span class="ic"><${Icon} name="file" size=${16} /></span>`}
    <span class="nm">${f.name}</span><span class="sz">${R().formatSize(f.size)}</span>
    ${store.isPasted(f) ? html`<button type="button" class="as-text" onClick=${() => { recordEdit(bindings.input.current); store.fileBackAsText(name, i); }}>${t("chat.asText")}</button>` : null}
    <button type="button" class="chip-x" title=${t("chat.removeFile")} aria-label=${`${t("chat.removeFile")} ${f.name}`} onClick=${() => store.removeFile(name, i)}><${Icon} name="close" size=${14} /></button></span>`;
}

// ── Dialogs ──

register("chatDelete", {
  en: {
    topicDeleted: "{0}'s topic was deleted too.",
    topicGeneral: "The General topic was kept.",
    topicShared: "The topic was kept because another agent uses it.",
    topicUnavailable: "The topic was kept because its bot connection was unavailable.",
    topicPermission: "The topic was kept because its bot doesn't have permission to delete it.",
    topicKept: "The topic was kept.",
    roomMenu: "Remove agent…", roomTitle: "Remove {0}",
    roomHelp: "This agent belongs to a ClassicBot room, so it can't be deleted here. To remove it, a ClassicBot admin sends /stop in that room on Discord or Telegram. Its working directory is kept.",
  },
  "zh-TW": {
    topicDeleted: "{0} 的主題也已一併刪除。",
    topicGeneral: "General 主題已保留。",
    topicShared: "這個主題仍有其他 Agent 使用，因此已保留。",
    topicUnavailable: "這個主題的機器人連線無法使用，因此已保留。",
    topicPermission: "這個主題的機器人沒有刪除權限，因此已保留。",
    topicKept: "主題已保留。",
    roomMenu: "移除 Agent…", roomTitle: "移除 {0}",
    roomHelp: "這個 Agent 屬於 ClassicBot 房間，無法在這裡刪除。要移除它，請由 ClassicBot 管理員在 Discord 或 Telegram 的那個房間輸入 /stop。工作目錄會保留。",
  },
});

function deleteTopicNote(name, result) {
  if (result?.topic_deleted === true) return t("chatDelete.topicDeleted", name);
  if (result?.topic_deleted !== false) return "";
  // The current API returns English reasons. Use them only to choose localized copy.
  const reason = typeof result.topic_reason === "string" ? result.topic_reason : "";
  if (reason.startsWith("the agent has no topic") || reason === "topic not found") return "";
  if (reason === "the General topic is never deleted") return t("chatDelete.topicGeneral");
  if (reason.startsWith("the topic is also used by ")) return t("chatDelete.topicShared");
  if (/^the agent's bot (?:is not connected|changed)|^the Telegram bot is not connected to its group$/.test(reason)) return t("chatDelete.topicUnavailable");
  if (/^the (?:Telegram|Discord) bot lacks the |^this (?:telegram|discord) bot cannot delete topics$/.test(reason)) return t("chatDelete.topicPermission");
  return t("chatDelete.topicKept");
}

function leaveDeletedChat(name) {
  const route = navStore.get().route;
  if (route?.panel !== "chat" || route.instance !== name) return;
  try { if (localStorage.getItem("agend_last_instance") === name) localStorage.removeItem("agend_last_instance"); } catch { /* storage blocked */ }
  navigate("/ui", { replace: true });
}

/** A ClassicBot room's agent ends where it was started: /stop in the room (M-5847). */
function RoomRemoveDialog({ name, inst, onClose }) {
  return html`<${Dialog} title=${t("chatDelete.roomTitle", inst.display_name || name)} onClose=${onClose}
    actions=${html`<button type="button" class="btn" onClick=${onClose}>${t("app.close")}</button>`}>
    <p>${t("chatDelete.roomHelp")}</p>
  </${Dialog}>`;
}

export function DeleteDialog(props) {
  return props.inst?.classic === true ? html`<${RoomRemoveDialog} ...${props} />` : html`<${AgentDeleteDialog} ...${props} />`;
}

function AgentDeleteDialog({ name, inst, onClose, onDeleted = () => leaveDeletedChat(name) }) {
  // The dialog lease owns its form. The route stamp owns navigation after the card takes over.
  const lease = useLease(`delete:${name}`);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  // M-4350: what the delete would discard from the agent's own worktree, asked when the dialog opens.
  const [worktree, setWorktree] = useState(null);
  // Each answer is kept only while it is the newest thing known: a delete started (or a later read) retires an
  // earlier read, so a slow first answer never replaces the count a refusal brought.
  const asked = useRef(0);
  useEffect(() => {
    if (inst?.runtime === "windows") return;
    const mine = ++asked.current;
    let live = true; void worktreeChangesOf(name).then((w) => { if (live && asked.current === mine) setWorktree(w); });
    return () => { live = false; };
  }, [name]);
  const want = `delete ${name}`;
  async function go() {
    if (typed !== want || busy) return;
    setBusy(true);
    asked.current++;                                   // what was asked before now is no longer news
    const requestedFrom = navStore.get();
    const request = { name };
    deletingChats.set((requests) => [...requests, request]);
    try { await remove(requestedFrom); }
    finally { deletingChats.set((requests) => requests.filter((pending) => pending !== request)); }
  }
  async function remove(requestedFrom) {
    let res, error, handedOver = false;
    const outcome = (result) => [t("chat.instanceDeleted", name), deleteTopicNote(name, result)].filter(Boolean).join(" · ");
    try {
      // #5149: a Windows agent takes the same typed POST route (the public gateway routes no bare DELETE); 2.5's
      // discard-changes choice is for a worktree, which a Windows agent never had.
      res = await confirmedWrite(`/ui/instances/${encodeURIComponent(name)}/delete`, { method: "POST", body: { confirm: typed, ...(inst?.runtime !== "windows" && discards(worktree) ? { discard_changes: true, worktree_preview: worktree.preview } : {}) }, label: t("chat.deleteTitle", name),
        displayOutcome: outcome,
        onPending: () => { handedOver = true; if (lease.current()) { setBusy(false); onClose(); } } });
      if (!res.ok) error = refusedForChanges(res.body) ? refusedText() : refusedInUse(res.body) ? inUseText()
        : refusedRunning(res.body) ? runningText()
        : res.body?.error === "windows_delete_fixed_link_required" ? t("chat.deleteWindowsFixedLink")   // #5149
        : res.body?.error || `HTTP ${res.status}`;
      // A refusal for changes made while the dialog was open gives us the new count. Keep Delete held until the re-read.
      if (refusedForChanges(res.body) && lease.current()) {
        setWorktree({ changes: typeof res.body.changes === "number" ? res.body.changes : null });
        const mine = ++asked.current, now = await worktreeChangesOf(name);
        if (now && lease.current() && asked.current === mine) setWorktree(now);
      }
    } catch (err) { error = err?.message || t("chat.disconnected"); }
    const dialogCurrent = !handedOver && lease.current();
    if (!handedOver) {
      toast(error || outcome(res?.body), !error);
      if (dialogCurrent) { setBusy(false); if (!error) onClose(); }
    }
    if (res?.ok) discardReview(name, true);
    if (error || !res?.ok || navStore.get().seq !== requestedFrom.seq) return;
    const originalChat = requestedFrom.route?.panel === "chat" && requestedFrom.route.instance === name;
    if (dialogCurrent || originalChat) onDeleted();
  }
  return html`<${Dialog} title=${t("chat.deleteTitle", name)} onClose=${onClose} busy=${busy}
    actions=${html`<button type="button" class="btn" onClick=${onClose} disabled=${busy}>${t("chat.cancel")}</button>
      <button type="button" class="btn btn-danger" disabled=${typed !== want || busy} onClick=${go}>${t("chat.deleteGo")}</button>`}>
    <p>${t("chat.deleteHelp", name)}</p>
    ${discardWarning(worktree) ? html`<p class="feedback warning" role="status" data-worktree-changes=${worktree.changes ?? "unknown"}>${discardWarning(worktree)}</p>` : null}
    <label class="field"><span class="sr-only">${t("chat.deleteHelp", name)}</span>
      <input type="text" value=${typed} autocomplete="off" spellcheck=${false} placeholder=${want} onInput=${(e) => setTyped(e.target.value)}
        onKeyDown=${(e) => { if (e.key === "Enter") go(); }} /></label>
  </${Dialog}>`;
}
ChatPanel.workspaceVersion = 1;

/** Session-only injection: public InstanceNav never imports this module. */
export function SidebarChatMenu({ inst, context, onClose, favorite = null, topics = null }) {
  const name = inst.name || inst.instance_name, lease = useLease(`sidebar-menu:${name}`);
  const [phase, setPhase] = useState("menu");
  const [, redraw] = useState(0);
  const wide = useStore(chatWide).on;
  useStore(themesStore); useStore(activityInfoStore); useStore(activityPrefs);
  const auth = useWebAuthorization(), card = useCard(name, inst.card_v);
  const pinCount = usePins(name).pins?.length || 0;
  useEffect(() => store?.subscribe(target => { if (target === name) redraw(n => n + 1); }), [name]);
  useEffect(() => {
    if (phase !== "menu" || !activityShown() || activityInfo(name)?.level !== undefined) return;
    const feed = observeActivity(name, { changed: () => feed.stop(), wantThinking: () => activityPrefs.get().thinking });
    feed.start(); return () => feed.stop();
  }, [name, phase, activityPrefs.get().on]);
  const command = store?.state.commands[name];
  useEffect(() => { if ((phase === "command" && !command) || (phase === "card" && !card)) setPhase(null); }, [phase, command, card]);
  useEffect(() => { if (!phase) onClose(); }, [phase]);
  const items = chatAgentMenuItems({ name, inst, wide, pinCount, onPins: () => setPhase("pins"), onDelete: () => setPhase("delete") });
  const run = command => { setPhase("command"); void store.runCommand(name, command, "", { alive: () => lease.current() && !guestPage() }); };
  const dismiss = () => setPhase(null);
  const chat = { card: !!card, onCard: () => setPhase("card"),
    ...(supportsInstanceFeature(inst, "commands") ? { onModel: () => run("model"),
      modelText: `${shortModelName(modelLabel(inst.model || modelText(inst)))}${supportsInstanceFeature(inst, "effort") && effortChip(inst) ? ` · ${effortChip(inst)}` : ""}`,
      onBackend: () => inst.runtime === "windows" ? navigate(sectionPath("agents")) : run("backend"), backendText: backendLabel(inst.backend) } : {}) };
  return html`${phase === "menu" ? narrowScreen()
    ? html`<${AgentSheet} name=${name} inst=${inst} current="chat" items=${items} extra=${[favorite, topics, items.find(item => item?.key === "splitChat")].filter(Boolean)} chat=${chat} targetLabel=${subTitleOf(inst) || inst.display_name || name}
        verifiedUntil=${auth.st?.state === "verified" ? auth.st.until : null} onUsage=${() => setPhase("usage")} onClose=${dismiss} />`
    : html`<${Menu} cls="agent-menu" fit=${true} topLayer=${true} ownerKey=${name} context=${{...context, onClose: dismiss}} items=${[favorite, topics, ...items]} label=${t("agentRow.actions", subTitleOf(inst) || inst.display_name || name)} />` : null}
    ${phase === "delete" ? html`<${DeleteDialog} name=${name} inst=${inst} onClose=${dismiss} />` : null}
    ${phase === "pins" ? html`<${PinsDialog} name=${name} onClose=${dismiss} onJump=${pin => { dismiss(); navigate(`${chatPath(name)}#m=${encodeURIComponent(pin.key)}`); }} />` : null}
    ${phase === "usage" ? html`<${UsageDialog} owner=${`chat:${name}`} onClose=${dismiss} />` : null}
    ${phase === "card" && card ? html`<${Dialog} title=${t("card.label", subTitleOf(inst) || inst.display_name || name)} onClose=${dismiss}><${IdentityCard} name=${name} card=${card} compact=${true} /></${Dialog}>` : null}
    ${phase === "command" && command ? usesModelMenu(command)
      ? html`<${CommandCard} name=${name} lease=${lease} />`
      : html`<${Dialog} title=${subTitleOf(inst) || inst.display_name || name} onClose=${() => { store.dismissCommand(name); dismiss(); }}><${CommandCard} name=${name} lease=${lease} /></${Dialog}>` : null}`;
}

SidebarChatMenu.contextVersion = Menu.contextVersion === 1 && AgentSheet.sidebarTargetVersion === 1 ? 1 : 0;
