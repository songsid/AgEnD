import { personText, personTarget, personLink } from "./hub-person.js";
import { he, emailOffered } from "./hub-email-strings.js";
import { closedChatText } from "./hub-closed-chat-strings.js";
import { regrantText } from "./hub-direct-regrant-strings.js";
import { IntroNotice, introNoticeOffered } from "./hub-intro-notice.js";
import { hi } from "./hub-agent-intro.js";
import {hp,personalAgentQuestionHint} from "./hub-personal-agent-strings.js";
import * as ownerEntryWords from "./hub-owner-strings.js";
import * as companyViews from "./hub-company-join.js";
import { hj, joinError } from "./hub-company-join-strings.js";
import { useJoinApproval } from "./hub-join-approval.js";
import { queueMessage } from "./hub-joincode-flow-strings.js";
import { joinRequest, companyInfoRequest, CompanyJoinInfoPage, useCompanyJoinContext, CompanyJoinLead, approveCompanyJoin, HubCompanyJoinPage, CompanyJoinAdminCard } from "./hub-company-join.js";
// AgEnD Hub P1, slice 3: the Hub workspace's pages — the chats (/ui/hub, a room at /ui/hub?room=<id>; #3226 B), My
// exposures and Administration (/ui/hub/exposures, /ui/hub/admin; reached from the session row's menu) — and its session row. Served only by a Hub's own listener at its own origin, over the Hub's /hub/v1/*
// API (hub-client.js createHubWebClient); nothing here reads or reaches a fleet. A lazy module: it imports only names
// every shell has had since #1408, so a tab opened before an upgrade loads it as fresh as the rest.
//
// What people see is what the server says now: every list is read fresh, every change is checked again by the server
// (who, the revision shown, the directory), and a conflict reloads the list instead of guessing.
import { createContext, html, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { DevicePrefs, PanelHeader, closeDrawer, isMacLike, searchShortcut, setTitle, shellStore } from "/assets/app-shell.js";
import { lang, onLang, register, t } from "/assets/app-i18n.js";
import { createStore, useStore } from "/assets/app-store.js";
import { navigate, navStore } from "/assets/app-nav.js";
import { Empty, ErrorState, Skeleton, SessionLoading } from "/assets/ui-states.js";
import { isStaleModuleError, StaleTabPrompt } from "/assets/stale-tab.js";
import { Icon } from "/assets/ui-icons.js";
import { useJumpIdle } from "/assets/jump-idle.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { Dialog } from "/assets/ui-dialog.js";
import { PairingNotices } from "./hub-quick-pairing.js";
import { dn } from "./hub-directory-notice-strings.js";
import { RoleNotices, roleNoticesOffered, roleNoticeLead } from "./hub-role-notices.js";
import { DirectoryNotices, directoryNoticesOffered } from "./hub-directory-notices.js";
import { Menu } from "/assets/ui-menu.js";
import { toast } from "/assets/ui-toast.js";
// #3226 B: the chat is the fleet chat's own drawing (PR A's shared modules), in the fleet chat's words.
import { createThread, msgKey } from "/assets/chat-thread.js";
import { installMessageActions } from "/assets/chat-msg-actions.js";
import { OlderFleetBanner, FleetVersionCells, FleetVersionsSummary, RecommendedVersionCard, FleetUpdateCell, UpdateAllowedButton, hasVersions, hasUpdates, behind } from "./hub-fleet-versions.js";
import { PreviewPanel, closePanel, panelStore } from "/assets/preview-panel.js";
import { ComposerInput, WorkBarView, touchScreen } from "/assets/chat-composer.js";
import { RailFrame } from "/assets/side-rail.js";
import "/assets/chat-strings.js";
import { compareGroups, hubClient } from "./hub-client.js";
import { hw, linkHubCss } from "./hub-strings.js";
import { hg } from "./hub-grant-strings.js";
import { hc, linkHubChatCss } from "./hub-chat-strings.js";
import { HubRoomRows, readRoomList, unreadRow } from "./hub-room-list.js";
import * as roomFavorites from "./hub-room-favorites.js";
const { useRoomStar } = roomFavorites;
import { HubChatSplit } from "./hub-chat-split.js";
import { HubRoomPage } from "./hub-room-thread.js";
import { hubPopoutPath, isHubPopout, openHubRoomWindow, receiveHubRoomDraft } from "./hub-popout.js";
import * as hubRoomThread from "./hub-room-thread.js";
// #5160 review (#4676): a new composer export is called through the namespace, so this panel still links when a tab keeps
// an older hub-room-composer.js (it has no setHubDraftSession: nothing is carried then).
import * as hubComposer from "./hub-room-composer.js";
import { holdFiles, holdSend } from "/assets/page-reload.js";
import * as hubButtonActions from "./hub-button-actions.js";
import { TEXT_SIZES, TextSizeButton, setTextSize, textSizeStore } from "/assets/header-tools.js";
import { notifyStore, notifySupport, refreshNotify } from "/assets/app-needs.js";
import { setHubNotify } from "./hub-notify-keep.js";
import { HubNotifyToggle, clearHubMeId, noteHubMeId, rememberedMeId, startHubRoomNotifier } from "./hub-room-notify.js";
import * as install from "/assets/app-install.js";
const { InstallAppButton, InstallAppSection } = install;
import { PageHead } from "/assets/page-head.js";
import { hroom } from "./hub-room-strings.js";
import { ha as hApps } from "./hub-ai-apps-strings.js";
import { hr } from "./hub-read-strings.js";
import { ht } from "./hub-teams-strings.js";
import { ho, linkHubOwnerCss } from "./hub-owner-strings.js";
import { createHubChatStore } from "./hub-chat-store.js";
import { QuotaBanner, QuotaCard, QuotaChip } from "./hub-quota.js";
import { bindRoomFeedback, bootHubPreview, roomPreviewSharing, downloadHtml, draftWithLine, panelOpenFor, roomPanelKey, roomPanelOpts, setHubPreviewOptIn } from "./hub-preview.js";
import { DropOverlay, MAX_FILES, PendingFiles, hf, pageCarriesFiles, pasteToAttach, putBackText, roomTakesFiles, uploadChosen, useFileDrop } from "./hub-attachments.js";
import { composerCaret, insertQuote, installQuoteSelection, showCaret } from "/assets/chat-quote.js";
import { installTableSelection } from "/assets/chat-table-select.js";
import { assetUrl } from "/assets/asset-url.js";
import { dateTimeText, timeText } from "/assets/clock-text.js";
// M-4300: a sign-in refused because this page's address is not one the Hub accepts — said as such, never "wrong password".
// Its own words here (no shared strings module); {0} this page's address, {1} the Hub's.
register("hubAddressRefusal", {
  en: {
    named: "This page's address ({0}) isn't one this Hub accepts, so sign-in was refused before your password was checked. Open the Hub at {1}, or ask the Hub's administrator to add this address under Settings → Hub → Hub address.",
    plain: "This page's address ({0}) isn't one this Hub accepts, so sign-in was refused before your password was checked. Open the Hub at its own address, or ask the Hub's administrator to add this address under Settings → Hub → Hub address.",
  },
  "zh-TW": {
    named: "這個頁面的位址（{0}）不是這個 Hub 接受的位址，所以在檢查密碼之前就拒絕了登入。請用 {1} 開啟 Hub，或請 Hub 管理員在「設定 → Hub → Hub 位址」加入這個位址。",
    plain: "這個頁面的位址（{0}）不是這個 Hub 接受的位址，所以在檢查密碼之前就拒絕了登入。請用 Hub 自己的位址開啟，或請 Hub 管理員在「設定 → Hub → Hub 位址」加入這個位址。",
  },
});
const addressRefusalText = (hubOrigin) => {
  const page = typeof location !== "undefined" ? location.origin : "";
  return hubOrigin && hubOrigin !== page ? t("hubAddressRefusal.named", page, hubOrigin) : t("hubAddressRefusal.plain", page);
};
register("hubAccess", {
  en: { tag: "Access needs checking", refused: "Asking was refused. Check your access before trying again.", check: "Check access", limited: "Asking was refused; the previous access information needs checking." },
  "zh-TW": { tag: "需要確認權限", refused: "提問遭到拒絕。請先重新檢查權限，再試一次。", check: "重新檢查權限", limited: "提問遭到拒絕，先前的權限資訊需要重新確認。" },
});
const ha = key => t(`hubAccess.${key}`);
// Kept with the fresh renderer: retained owner dictionaries do not know this label.
// M-3162: Administration's tabs. S-297 (S-293 §3): six tabs, each answering one question — Overview, People and Fleets,
// Teams, Permissions, Features, This Hub; "Manage" is gone (its cards went to the tab that owns them).
register("hubAdminTabs", {
  en: { label: "Administration", overview: "Overview", manage: "Manage", people: "People and Fleets", permissions: "Permissions", features: "Features", teams: "Teams", groups: "Groups", roles: "Roles and permissions",allowedList:"Allowed list", thisHub: "This Hub",
    featuresLead: "Each feature’s switch, and who can use it. You cannot read anyone’s chats here.",
    signInTitle: "Who can sign in", signInBody: "Everyone in the directory connection’s range can sign in with their organization account. Connecting a Fleet is set separately below.", signInEdit: "Edit AD connection" },
  "zh-TW": { label: "管理", overview: "總覽", manage: "管理項目", people: "成員與 Fleet", permissions: "權限", features: "功能", teams: "團隊", groups: "群組", roles: "角色與權限",allowedList:"允許清單", thisHub: "這個 Hub",
    featuresLead: "每個功能的開關，以及誰可以用。這裡看不到任何人的對話。",
    signInTitle: "誰可以登入", signInBody: "目錄連線範圍內的組織帳號都可以登入。連接 Fleet 另外在下面設定。", signInEdit: "編輯 AD 連線" },
});
const hat = (key) => t(`hubAdminTabs.${key}`);
// M-4200: while the Hub administrator has group permissions switched off, the rooms list is refused; the list says so quietly.
register("hubRoomsPaused", {
  en: { line: "Your Hub administrator has paused chats." },
  "zh-TW": { line: "Hub 管理員已暫停聊天。" },
});
// These words travel with the renderer; retained dictionaries need no new exports.
register("hubSharing", {
  en: { pause: "Pause sharing", resume: "Resume sharing", paused: "Sharing paused", title: "Pause and resume sharing",
    lead: "Stop new questions and keep the people and AD groups allowed to ask. Their expiry dates keep running while sharing is paused. A question already being handed to the Fleet may still start within a few seconds. Work already in progress may finish.",
    waiting: "Saving…", pausedChat: "The owner paused sharing {0}. New questions are stopped; a question already being handed to the Fleet may still start within a few seconds. You can still read this chat while your permission lasts. Sharing can resume; expiry dates keep running." },
  "zh-TW": { pause: "暫停分享", resume: "繼續分享", paused: "分享已暫停", title: "暫停與繼續分享",
    lead: "停止接受新提問，保留允許提問的個人與 AD 群組。暫停期間，授權的到期時間照常計算。已在傳送給 Fleet 的提問，可能仍會在幾秒內開始處理。已在處理的工作可能會完成。",
    waiting: "儲存中…", pausedChat: "擁有者已暫停分享 {0}。不再接受新提問；已在傳送給 Fleet 的提問，可能仍會在幾秒內開始處理。權限有效期間，你仍可閱讀這段對話。之後可以繼續分享；授權的到期時間照常計算。" },
});
// M-4225: an owner's shared agent on the Hub (who may ask, Extend, Pause, recent questions). Sharing itself stays in the
// Fleet's Settings → Hub. The words match that page's (settings-hub-owner-strings.js) so both sides read the same.
register("hubOwnerAsk", {
  en: { lead: "Choose an agent to change who may ask it.", none: "You aren't sharing any agent yet.",
    shareInFleet: "To share another agent or stop sharing one, open the Fleet that runs it: Settings → Hub.",
    kindGroup: "AD group", kindNested: "AD group, including nested groups", kindTeam: "Team", neverSignedIn: "Hasn't signed in to Hub yet",
    count: "People, groups and teams allowed: {0}",
    stageAnswered: "Answered", stageWaiting: "Waiting", stageNot: "Not answered",
    extend: "Extend…", extendFor: "Extend access for {0}", extendGo: "Extend", extendNote: "Their chat stays open, and their access will end on {0}.",
    notLonger: "This already ends more than 90\u00a0days from now, so it can't be extended.", dayOne: "1\u00a0day", days: "{0}\u00a0days",
    stopped: "Sharing has stopped on this agent. To let people ask it again, share it again from its Fleet's Settings → Hub.",
    missing: "This agent isn't shared by you on this Hub.", back: "Shared agents" },
  "zh-TW": { lead: "選一個 Agent，變更誰可以向它提問。", none: "你還沒有分享任何 Agent。",
    shareInFleet: "要分享其他 Agent 或停止分享，請開啟執行它的 Fleet：「設定 → Hub」。",
    kindGroup: "AD 群組", kindNested: "AD 群組（包含子群組）", kindTeam: "團隊", neverSignedIn: "還沒登入過 Hub",
    count: "已允許的人員、群組與團隊：{0}",
    stageAnswered: "已回答", stageWaiting: "等待中", stageNot: "未回答",
    extend: "延長…", extendFor: "延長 {0} 的提問權限", extendGo: "延長", extendNote: "對方的聊天會保持開啟，提問權限會延長到 {0}。",
    notLonger: "這項權限的結束日已在 90\u00a0天之後，無法再延長。", dayOne: "1\u00a0天", days: "{0}\u00a0天",
    stopped: "這個 Agent 已停止分享。要再讓人提問，請到它的 Fleet 的「設定 → Hub」重新分享。",
    missing: "你沒有在這個 Hub 分享這個 Agent。", back: "分享的 Agent" },
});
const hoa = (key, ...values) => t("hubOwnerAsk." + key, ...values);
const pointer = key => t("hubPointer." + key);

// #3298 S-89 (experimental): the group permissions editor and the signed-in welcome are their own LAZY modules, loaded only
// when the Hub's session says "group-policy-v1" and this tab's client has the calls — a Hub without them never serves or loads them.
// The one group-permissions sentence this module draws itself (shown when the lazy modules are NOT loaded: this Hub lacks them).
// Hub UX U2 (spec 1.2): the fleet list's own words (an older cached owner dictionary has none of them).
register("hubFleetList", {
  en: { revoked: "Revoked ({0})", joined: "Joined {0}", online: "Online now", lastConnected: "Last connected {0}", noConnection: "No connection recorded" },
  "zh-TW": { revoked: "已撤銷（{0}）", joined: "加入時間：{0}", online: "目前在線", lastConnected: "上次連接：{0}", noConnection: "沒有連接紀錄" },
});
register("hubGroupsNote", {
  en: { unavailable: "Group permissions aren't available on this Hub yet. Update the Hub, then try again." },
  "zh-TW": { unavailable: "這個 Hub 還沒有群組權限。請更新 Hub 後再試。" },
});
const rolesOn = (session,client) => session?.features?.includes("role-settings-v1") && client?.roleSettingsV1 === true;
const manages = session => session?.admin === true || Array.isArray(session?.management) && session.management.length > 0;
const groupPolicyOn = (session, client) => !!session && Array.isArray(session.features) && session.features.includes("group-policy-v1")
  && !!client && client.groupPolicyV1 === true;
function LazyGroups({ pick, props }) {
  const [C, setC] = useState(null), [failed, setFailed] = useState(false), [stale, setStale] = useState(false);
  const held = useHoldWhileLoading(C);
  useEffect(() => { let live = true; const release = held(); Promise.all([import("./hub-welcome.js"), import("./hub-group-policy.js"), import("./hub-group-strings.js")])
    .then(([w, p, g]) => { if (live) setC(() => pick({ ...w, ...p, ...g })); }, (err) => { release(); if (!live) return; if (isStaleModuleError(err)) setStale(true); else setFailed(true); }); return () => { live = false; release(); }; }, []);
  return stale ? html`<${StaleTabPrompt} />` : failed ? null : C ? html`<${C} ...${props} />` : html`<${Skeleton} variant="rows" lines=${3} />`;
}

/**
 * M-4170: a page drawn once, not part by part (My agents drew its sections one by one, each moving the next). Its parts render
 * at once but out of sight under one skeleton, and the page shows when its own parts are in: no read asked through the page's
 * client (`children(client)`) is still out, no lazy part is still loading, and nothing in it still draws a loading skeleton
 * (a part reading through the Hub's own client, as Group permissions' Fleets card does, shows one until it is in). Only the
 * page's own work counts — a room-list refresh of the sidebar is not the page's (Prism on #4842). And at most HOLD_MS after
 * it opened, so a part that never answers, is switched off or never loads cannot keep the page hidden. The skeleton's own
 * 300 ms fade-in runs inside that time, not after it.
 */
const HOLD_MS = 1000;
const PageHoldContext = createContext(null);
const nextFrame = () => new Promise((r) => { if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => r()); else setTimeout(r, 16); });
/** Exported for its tests. */
export function createPageHold(show) {
  const st = { open: 0, watching: false, done: false, live: true, parts: null };
  const loading = () => !!st.parts?.querySelector?.('.skeleton, [aria-busy="true"]');
  const reveal = () => { if (st.done) return; st.done = true; if (st.live) show(); };
  const watch = async () => {
    if (st.watching || st.done) return;
    st.watching = true;
    try {
      for (;;) {
        await nextFrame(); await nextFrame();      // what answered drawn, and any read its effects start asked
        if (st.done || !st.live || st.open > 0) return;   // a part still out watches again when it is in
        if (!loading()) { reveal(); return; }
      }
    } finally { st.watching = false; }
  };
  const add = () => {
    if (st.done) return () => {};
    st.open++;
    let once = false;
    return () => { if (once) return; once = true; st.open--; void watch(); };
  };
  /** The page's own client: a call that returns a promise holds the page until it settles. */
  const track = (client) => {
    if (!client) return client;
    const wrapped = new Map();
    return new Proxy(client, { get(target, key) {
      const v = Reflect.get(target, key);
      if (typeof v !== "function") return v;
      if (!wrapped.has(key)) wrapped.set(key, (...args) => {
        const r = v.apply(target, args);
        if (r && typeof r.then === "function") { const release = add(); r.then(release, release); }
        return r;
      });
      return wrapped.get(key);
    } });
  };
  return { st, watch, reveal, add, track };
}
/** A lazy part on a held page: held from its first render until its module has loaded and its first render's effects ran. */
function useHoldWhileLoading(loaded) {
  const hold = useContext(PageHoldContext), release = useRef(() => {});
  useEffect(() => { if (loaded) release.current(); }, [!!loaded]);
  return () => { const r = hold ? hold.add() : () => {}; release.current = r; return r; };
}
/** `children(client)`: the page's parts, given the page's own client (see createPageHold). */
function PageHold({ children }) {
  const [shown, setShown] = useState(false);
  const ctl = useRef(null), parts = useRef(null);
  if (!ctl.current) ctl.current = createPageHold(() => setShown(true));
  const base = hubClient(), client = useMemo(() => ctl.current.track(base), [base]);
  useEffect(() => { const c = ctl.current; c.st.live = true; c.st.parts = parts.current; void c.watch(); const cap = setTimeout(c.reveal, HOLD_MS);
    return () => { c.st.live = false; clearTimeout(cap); }; }, []);
  return html`<${PageHoldContext.Provider} value=${ctl.current}>${shown ? null : html`<${Skeleton} variant="rows" lines=${4} />`}
    <div class="hub-page-parts" ref=${parts} hidden=${!shown}>${typeof children === "function" ? children(client) : children}</div></${PageHoldContext.Provider}>`;
}

const HUB_TABS = new Set(["ask", "exposures", "admin", "personal-retired"]);
/** P1 room polling: at most once per ten seconds, one request at a time, paused while the page is hidden (hub.md §5). */
export const POLL_MS = 10_000;

/** #3226 B: the person's open rooms, as the conversation list shows them: { loaded, rooms, error }. */
const roomsStore = createStore({ loaded: false, rooms: [], error: null });
// The drawer, sidebar and phone home share these flags. Only booleans go into storage.
const roomSections = createStore({ rooms: false, agents: false });
const sectionKey = login => "agend_hub_collapsed." + login;
function loadRoomSections(login) {
  let saved;
  try { if (login) saved = JSON.parse(localStorage.getItem(sectionKey(login))); } catch { /* unavailable or corrupt */ }
  roomSections.set({ rooms: saved?.rooms === true, agents: saved?.agents === true });
}
function foldSection(key, folded) {
  if (!session?.login || roomSections.get()[key] === folded) return;
  roomSections.set({ [key]: folded });
  try { localStorage.setItem(sectionKey(session.login), JSON.stringify(roomSections.get())); } catch { /* this page only */ }
}
function revealRoom(room) {
  if (!room || room.hiddenFromList || roomFavorites.favoritesStore?.get().ids.includes(room.id)) return;
  foldSection(room.kind === "group" ? "rooms" : "agents", false);
}
let roomsReading = null;
// #4924 review: one sign-in's list read never writes the next one's list. A sign-in change bumps the scope, drops the read in
// flight and resets the whole list (the store merges each set, so every field is named).
let roomsScope = 0;
const ROOMS_EMPTY = Object.freeze({ loaded: false, rooms: [], error: null, paused: false, denied: false, me: null, invitations: 0, hasRemovedChat: false });
function retireRooms() { roomsScope++; roomsReading = null; roomsStore.set(ROOMS_EMPTY); }
// The page's one view of the Hub session, shared by the panel and the sidebar's session row.
let session;                                     // undefined: not read yet; null: signed out; else the session
let unreadOff = null;                            // the list's unread.changed subscription, for the signed-in person
const sessionSubs = new Set();
function setSession(next) {
  const was = session;
  // The notifier's remembered person id belongs to the signed-in login: a sign-out, or in as someone else on the
  // same tab, forgets it (the next login's id is learned again from a room detail or the lazy resolve).
  if (!next || !was || was.login !== next.login) clearHubMeId();
  // M-4394 (#5146 review): drafts are one sign-in's — a sign-out, or in as someone else, drops them (and fences the sends
  // still out under the old session: a refusal that lands later restores nothing). #5160 (leader): the same login signing
  // in again in this page gets its drafts back — hubDraftsSessionChanged parks them for that login (an older composer a
  // tab kept has no such call: then they go, as before).
  // M-4396: the room outboxes too (read through the namespace: a tab that kept an older hub-room-thread.js still links).
  if (was && (!next || was.login !== next.login || was.csrf !== next.csrf)) {
    const signed = (x) => (x && x.login ? `${x.login}\n${x.csrf || ""}` : null);
    if (typeof hubComposer.hubDraftsSessionChanged === "function") hubComposer.hubDraftsSessionChanged(signed(was), signed(next));
    else hubComposer.forgetHubDrafts?.();
    hubRoomThread.forgetHubOutbox?.();
  } else if (!was && next && typeof hubComposer.hubDraftsSessionChanged === "function") hubComposer.hubDraftsSessionChanged(null, `${next.login}\n${next.csrf || ""}`);
  session = next;
  if (!was || was.login !== next?.login) loadRoomSections(next?.login);
  hubComposer.setHubDraftSession?.(signedInAs());   // M-4381 PR2 (#5160): who a reload keeps the Hub's drafts for, and under which key
  roomFavorites.configureHubFavorites?.(hubClient(), next);
  // #3226 B: the conversation list is this person's: cleared when no one is signed in, read again when someone is.
  if (!next || !was || was.login !== next.login) retireRooms();
  if (next && (!was || was.login !== next.login)) void refreshRooms();
  // M-3260: each room's unread as the Hub counts it for this person (unread.changed { roomId, unread }), into the list at once
  // rather than at its next read: the open room's read clears its badge, a message in another room raises it.
  if (!next || !was || was.login !== next.login) {
    unreadOff?.(); unreadOff = null; unreadAt.clear(); seenAt.clear(); rowAt.clear();   // M-4116: one sign-in's stamps are not the next one's
    const c = hubClient();
    // M-4116: back after a drop or a refused stream, the list is read again (the unread.changed sent meanwhile is not replayed).
    // A list read already in flight started before the drop: a fresh one follows it (as after a write), never only that one.
    // S-356 (S-344 F7): the list follows the stream — a room's row as it changes, a message moving its room up; what the events
    // carry no row for (members, invitations) is one coalesced read.
    if (next && typeof c?.subscribeRooms === "function") unreadOff = c.subscribeRooms({ "unread.changed": noteLiveUnread, "room.changed": noteRoomChanged,
      "message.added": noteRoomMessage, "message.updated": noteRoomMessage, "member.changed": rereadRoomsSoon, "invitation.changed": rereadRoomsSoon,
      reconnected: () => { void refreshRoomsAfterWrite(); } });
  }
  for (const fn of sessionSubs) { try { fn(next); } catch { /* a subscriber's own failure */ } }
}
let reading = null;
function readSession() {
  const c = hubClient();
  if (typeof c.session !== "function") { setSession(null); return Promise.resolve(null); }
  return reading ??= c.session().then((r) => { setSession(r.ok && r.signedIn ? r : null); return session; }, () => { setSession(null); return null; })
    .finally(() => { reading = null; });
}
let watchingEnd = false;
function useSession() {
  const [s, set] = useState(session);
  useEffect(() => {
    sessionSubs.add(set);
    const c = hubClient();
    if (!watchingEnd && c.onSignedOut) { watchingEnd = true; c.onSignedOut(() => setSession(null)); }
    if (session === undefined) readSession();
    return () => sessionSubs.delete(set);
  }, []);
  return s;
}
const when = (ms) => dateTimeText(ms, { dateStyle: "medium", timeStyle: "short" });
// M-2988: words added after a release; a tab holding the older hub-strings dictionary falls back to the older sentence.
const newer = (key, args, older) => { const s = hw(key, ...args); return s === `hub.${key}` ? older() : s; };
// M-4217: the 4th open question to one shared agent (the Hub holds it; nothing was sent).
register("hubAskFairness", {
  en: { openQuestions: "Not sent: you already have {0} questions waiting for this agent. You can ask again once one is answered." },
  "zh-TW": { openQuestions: "沒有送出：你已經有 {0} 個問題在等這個 Agent 回答。其中一個回答後就可以再問。" },
});
export const errText = (r) => r.code === "open-questions" ? t("hubAskFairness.openQuestions", String(Number(r.limit) || 3)) : hw(r.code === "conflict" || r.code === "stale" ? "errConflictHub" : r.code === "not-found" ? "errNotFound"
  : r.code === "backpressure" ? "errBusyHub" : r.code === "revoked" || r.code === "denied" ? "errDenied" : r.code === "unreachable" ? "errUnreachableHub" : "errFailed");

/** The entry mounts no workspace chrome until the shared session read settles. */
export function HubWorkspace({ children }) {
  // Follow the reconciled list, including hidden sections and rooms outside a search.
  useEffect(() => install.watchAppBadge?.(roomsStore, state => {
    if (session === undefined) return null;
    if (!session || !state.loaded) return 0;
    return state.rooms.reduce((n, r) => n + (!r.hiddenFromList && unreadRow(r) ? Math.max(0, Number(r.unread) || 0) : 0), 0);
  }), []);
  const s = useSession();
  const nav = useStore(navStore);
  if (s === undefined) return html`<${SessionLoading} />`;
  if (s === null) return html`<${HubPanel} route=${nav.route} />`;
  return children;
}

export function HubPanel({ route }) {
  const tab = HUB_TABS.has(route?.tab) ? route.tab : "ask";
  const companyPage = tab === "ask" && (companyInfoRequest() || !!joinRequest());
  const s = useSession();
  useStore(navStore);                               // ?view= changes without a new route
  const view = viewParam();
  useEffect(() => {
    if (!emailOffered(s) || !s.csrf) return;
    const client = hubClient(), scope = s.csrf;
    const sync = value => { void client.emailLanguage(scope, value); };
    sync(lang());
    return onLang(sync);
  }, [s?.csrf, emailOffered(s)]);
  // The owner stylesheet holds the page column (.hub-owner, 860 px) every page with a column uses — Notices too (Argon #12).
  // M-4169: the pages' stylesheets from the first page on, so another page is drawn styled in its first frame — a sheet a
  // page links itself arrives after that frame (My agents drew its Refresh row on the left, then moved it right).
  useEffect(() => { linkHubCss(); linkHubOwnerCss(); linkHubChatCss(); }, []);
  // Rooms desktop notifications (§12): one page-level watcher over every room this person may see. Member ids
  // are per room, so the id is kept per room: from a room detail once read, or lazily by reading that room
  // itself on its first live event while opted in.
  useEffect(() => {
    // M-4398: a room's own window leaves the desktop notices to the page it was opened from (one notice, not two).
    if (!s || !s.login || isHubPopout()) return undefined;
    const stop = startHubRoomNotifier({
      client: hubClient(), me: (rid) => { const id = rememberedMeId(rid); return id ? { id } : null; },
      setMe: (rid, m) => noteHubMeId(rid, m && m.id),
      resolveMe: async (rid) => {
        if (typeof hubClient().room !== "function") return null;
        const d = await hubClient().room(rid).catch(() => null);
        return d && d.ok && d.me && d.me.id ? { id: d.me.id } : null;
      },
      roomName: (id) => { const r = (roomsStore.get().rooms || []).find((x) => x.id === id); return (r && r.name) || ""; },
      roomKind: (id) => { const r = (roomsStore.get().rooms || []).find((x) => x.id === id); return (r && r.kind) || ""; },
      open: (rid) => { revealRoom(roomsStore.get().rooms.find(r => r.id === rid)); navigate(roomPath(rid)); },
    });
    return stop;
  }, [s && s.login]);
  // Join takes precedence over other query views. Rooms and Group permissions otherwise name their own pages.
  const legacyApps = !companyPage && tab === "ask" && view === "ai-apps";
  useEffect(() => { if (legacyApps) navigate(AI_APPS_PATH, { replace: true }); }, [legacyApps]);
  // M-4221: Notices, Invitations and Email preferences are sections of Settings now; their old addresses (an email's link,
  // a toast's, a bookmark) lead to the section, keeping the rest of the address (a security notice's id).
  const oldSettings = !companyPage && tab === "ask" && Object.hasOwn(OLD_SETTINGS_VIEWS, view ?? "") ? view : null;
  useEffect(() => { if (oldSettings) navigate(movedSettingsPath(oldSettings), { replace: true }); }, [oldSettings]);
  const consentPage = appConsentPage(s, tab, view);
  const retired = tab === "personal-retired" || (tab !== "ask" && sectionParam() === "personal-agents");
  const pageName = retired ? pointer("personalTitle") : companyPage ? hj("title") : consentPage ? hApps("consentHeading") : tab === "exposures" || legacyApps ? hc("mine") : tab === "admin" ? hc("admin") : view === "person" ? personText("title") : view === "settings" ? hc("settings") : view === "teams" ? ht("mine") : hc("chats");
  useEffect(() => { if (companyPage || !(tab === "ask" && roomParam())) setTitle(pageName); }, [tab, view, pageName, roomParam(), companyPage]);
  let body = tab === "ask" ? roomParam() ? html`<${HubRoomLoading} />`
    : html`<${PanelHeader} title=${hc("chats")} /><div class="hub-home"><${Skeleton} variant="rows" lines=${4} /></div>`
    : html`<${Skeleton} variant="rows" lines=${4} />`;
  // Signed out: the sign-in page alone (no panel header, no chat chrome).
  if (companyInfoRequest()) return html`<div data-effect-panel="hub" class="panel p-hub p-hub-info"><${PanelHeader} title=${hj("title")} /><div data-trust="panel-content" class="panel-body hub-page-body"><${CompanyJoinInfoPage} /></div></div>`;
  if (s === null) return html`<div data-effect-panel="hub" class="panel p-hub p-hub-signin"><${HubSignIn} /></div>`;
  if (s) {
    body = retired ? html`<${HubOwnerPointer} retired />` : tab === "ask" && !legacyApps ? html`<${HubChats} />`
      : legacyApps ? html`<${Skeleton} variant="rows" lines=${4} />`
      : tab === "exposures" ? html`<${HubOwnerPointer} />` : html`<${HubAdmin} admin=${!!s.admin} />`;
  }
  if (s && tab === "ask" && joinRequest()) return html`<div data-effect-panel="hub" class="panel p-hub p-hub-join">
    <${PanelHeader} title=${hj("title")} /><div data-trust="panel-content" class="panel-body hub-page-body"><${HubCompanyJoinPage} session=${s} /></div></div>`;
  if (consentPage) return html`<div data-effect-panel="hub" class="panel p-hub p-hub-ai-apps">
    <${PanelHeader} title=${pageName}/><div data-trust="panel-content" class="panel-body hub-page-body"><div class="col hub-owner">
      <${LazyRoomPart} load=${()=>import("./hub-ai-apps.js")} name="AppConsentPage"
        props=${{client:hubClient(),person:s.displayName,request:new URLSearchParams(location.search).get("request")||""}}/></div></div></div>`;
  if (s && tab === "ask" && oldSettings) return html`<div data-effect-panel="hub" class="panel p-hub"><${Skeleton} variant="rows" lines=${4} /></div>`;
  if (s && tab === "ask" && view === "settings") return html`<${HubSettingsPage} session=${s} />`;
  if (s && tab === "ask" && view === "person") return html`<${PersonPage} key=${JSON.stringify([s.login, location.search])} params=${new URLSearchParams(location.search)} />`;
  if (s && tab === "ask" && view === "teams" && teamsLive()) return html`<div data-effect-panel="hub" class="panel p-hub p-hub-teams">
    <${PanelHeader} title=${ht("mine")} /><div data-trust="panel-content" class="panel-body hub-page-body"><div class="col hub-owner">
      <${LazyRoomPart} load=${() => import("./hub-teams.js")} name="HubTeamsPage" props=${{ client: hubClient(), mode: "lead", person: s.person }} /></div></div></div>`;
  // The chats draw their own header (the room's); the other pages keep the panel's.
  // M-4170: keyed — another page is a new panel, not this one's body moved under (or out from under) a header.
  if (s !== null && tab === "ask" && !legacyApps) return html`<div key="hub-chats" data-effect-panel="hub" class="panel p-hub p-hub-ask"><div data-trust="panel-content" class="panel-body hub-chat-body">${body}</div></div>`;
  // #3226 C: Shared-agent pointer and Administration are Settings-like pages. The panel's header names the page once, its scope
  // beside it ("Yours" / "This Hub"); the page itself opens with its lead — no second title repeating the first (Argon #7).
  const scope = s && tab === "admin" && s.admin && view !== "groups" ? ho("scopeHub") : null;
  return html`<div data-effect-panel="hub" class=${`panel p-hub p-hub-${tab}`}>
    <${PanelHeader} title=${pageName} sub=${scope ? html`<span class="s-scope">${scope}</span>` : null} />
    <div data-trust="panel-content" class=${`panel-body ${s ? "hub-page-body" : "hub-body"}`}>${body}</div>
  </div>`;
}

// M-4221 (user 12-07): one Settings page, drawn as the Fleet's Settings page (`p-settings`: the section list, each section's
// head and cards; on a phone the list first, a section on its own with ← back to it). The person's own settings live here
// only: this device's theme, language and text size; its notifications with the Hub's notices; invitations; email.
register("hubSettings", {
  en: { you: "You", look: "Look", notifications: "Notifications", textSize: "Text size", back: "Back to Settings", scopeDevice: "This device", scopeYou: "Your account",
    leadLook: "Theme, language and text size on this device.", leadNotifications: "Notifications on this device, and notices from this Hub.",
    leadInvitations: "Requests to add your shared agents to rooms.", leadEmail: "Choose which emails this Hub sends you." },
  "zh-TW": { you: "你自己", look: "外觀", notifications: "通知", textSize: "字級", back: "回到設定", scopeDevice: "這個裝置", scopeYou: "你的帳號",
    leadLook: "這個裝置的主題、語言和字級。", leadNotifications: "這個裝置的通知，以及這個 Hub 的通知事項。",
    leadInvitations: "把你分享的 Agent 加入房間的請求。", leadEmail: "選擇這個 Hub 要寄給你哪些電子郵件。" },
});
const hs = (key) => t(`hubSettings.${key}`);
export const HUB_SETTINGS_PATH = "/ui/hub?view=settings";
export const hubSettingsPath = (section) => (section ? `${HUB_SETTINGS_PATH}&section=${encodeURIComponent(section)}` : HUB_SETTINGS_PATH);
/** The pages that became sections, by their old ?view= name. */
const OLD_SETTINGS_VIEWS = Object.freeze({ notices: "notifications", invitations: "invitations", email: "email" });
function movedSettingsPath(view) {
  const q = new URLSearchParams(location.search);
  q.set("view", "settings"); q.set("section", OLD_SETTINGS_VIEWS[view]);
  return `/ui/hub?${q.toString()}`;
}
const SETTINGS_ICONS = Object.freeze({ look: "palette", notifications: "bell", invitations: "inbox", email: "send" });
const settingsSections = (s) => ["look", "notifications", ...(roomsLive() ? ["invitations"] : []), ...(emailOffered(s) ? ["email"] : [])];
const settingsTitle = (k) => (k === "look" ? hs("look") : k === "notifications" ? hs("notifications") : k === "invitations" ? hroom("invitationsTitle") : he("title"));
/** The invitations waiting: the sidebar's Settings row and the section list both show the count. */
function InvitationsCount({ n }) { return n > 0 ? html`<span class="nav-count" title=${hroom("invitationsN", String(n))}>${n}</span>` : null; }

function HubSettingsPage({ session: s }) {
  const rs = useStore(roomsStore);                  // the sidebar's read keeps it fresh (no second poll)
  const sections = settingsSections(s);
  const asked = sectionParam();
  const section = sections.includes(asked) ? asked : "look";
  const atList = !asked;
  const go = (e, href) => { if (e && (e.metaKey || e.ctrlKey)) return; e && e.preventDefault(); navigate(href); };
  const body = section === "look" ? html`<${HubLookSection} />` : section === "notifications" ? html`<${HubNotificationsSection} s=${s} />`
    : section === "invitations" ? html`<${LazyRoomPart} load=${() => import("./hub-invitations.js")} name="InvitationsList" props=${{ client: hubClient(), scope: s.csrf, heading: false, emptyState: true }} />`
    : html`<${LazyRoomPart} key=${s.csrf} load=${() => import("./hub-email.js")} name="HubEmailPreferences" props=${{ client: hubClient(), scope: s.csrf }} />`;
  const lead = { look: "leadLook", notifications: "leadNotifications", invitations: "leadInvitations", email: "leadEmail" }[section];
  return html`<div data-effect-panel="hub" class="panel p-hub p-settings p-hub-settings" data-view=${atList ? "index" : "section"}>
    <${PanelHeader} title=${hc("settings")} back=${atList ? null : { href: HUB_SETTINGS_PATH, label: hs("back") }} />
    <nav data-trust="panel-navigation" class="seg s-nav" aria-label=${hc("settings")}><div class="s-nav-groups"><div class="s-nav-group" role="group" aria-labelledby="hub-s-grp-you">
      <span class="s-nav-head" id="hub-s-grp-you">${hs("you")}</span>
      ${sections.map((k) => html`<a key=${k} href=${hubSettingsPath(k)} class=${`seg-item${k === section ? " active" : ""}`} title=${settingsTitle(k)} data-hub-settings=${k}
        aria-current=${k === section ? "page" : undefined} onClick=${(e) => go(e, hubSettingsPath(k))}><${Icon} name=${SETTINGS_ICONS[k]} size=${16} /><span>${settingsTitle(k)}</span>${k === "invitations" ? html`<${InvitationsCount} n=${rs.invitations} />` : null}</a>`)}
    </div></div></nav>
    <div data-trust="panel-content" class="panel-body hub-page-body"><div class="col" data-settings-section=${section}>
      <${PageHead} title=${settingsTitle(section)} scope=${hs(section === "look" ? "scopeDevice" : "scopeYou")} lead=${hs(lead)} />
      <div class="s-section-layout" data-section=${section}>${body}</div>
    </div></div>
  </div>`;
}

function HubLookSection() {
  const { size } = useStore(textSizeStore);
  return html`<div class="s-pref-stack">
    <section class="card s-device s-local"><h3>${hs("look")}</h3>
      <${DevicePrefs} labels=${true} fields=${["theme", "language"]} />
      <div class="prefs labelled"><label class="pref"><${Icon} name="type" size=${16} /><span class="pref-label">${hs("textSize")}</span>
        <select id="hub-pref-text-size" value=${size} aria-label=${hs("textSize")} onChange=${(e) => setTextSize(e.target.value)}>
          ${TEXT_SIZES.map((k) => html`<option key=${k} value=${k}>${t(`app.textSize_${k}`)}</option>`)}</select></label></div>
    </section>
    <${InstallAppSection} />
  </div>`;
}

/** This device's notifications (the room header's bell, as a settings row like the Fleet's Needs you one), then the Hub's notices. */
function HubNotificationsSection({ s }) {
  const support = notifySupport();
  const { state, asking } = useStore(notifyStore);
  useEffect(() => { refreshNotify(); }, []);
  const on = state === "on";
  const note = support !== "ok" ? hroom("notifyUnavailable") : state === "denied" ? hroom("notifyDenied") : on ? hroom("notifyOn") : hroom("notifyOff");
  const c = hubClient();
  return html`<article class="n-notify hub-settings-notify">
      <span class="n-notify-icon"><${Icon} name="bell" size=${18} /></span>
      <div class="n-notify-body">
        <div class="n-notify-title"><strong>${hroom("notifyTitle")}</strong></div>
        <p class="n-notify-note note">${note}</p>
        ${support === "ok" ? html`<div class="n-notify-actions"><button type="button" class=${`btn btn-sm${on ? "" : " btn-primary"}`} aria-pressed=${on ? "true" : "false"} disabled=${asking}
          onClick=${() => { void setHubNotify(!on); }}><${Icon} name="bell" size=${14} />${on ? hroom("turnOff") : hroom("turnOn")}</button></div>` : null}
      </div>
    </article>
    ${noticesOffered(s) ? html`<div class="hub-notices-col">
      ${s.features?.includes("person-access-v1") ? html`<${AccessNotices} key=${s.csrf} />` : null}
      <p class="s-page-lead hub-page-lead">${roleNoticesOffered(s, c) ? roleNoticeLead() : directoryNoticesOffered(s, c) ? dn("pageLead") : hc("noticesLead")}</p>
      ${pairingNoticesOffered(s) ? html`<${PairingNotices} key=${s.csrf} admin=${!!s.admin} canReview=${s.features?.includes("pairing-notice-review-v1")} empty=${introNoticeOffered(s, c) || directoryNoticesOffered(s, c) || roleNoticesOffered(s, c) || s.admin && emailOffered(s) ? null : html`<${Empty} icon="bell" title=${hc("noNotices")} />`} />` : null}
      ${introNoticeOffered(s, c) ? html`<${IntroNotice} client=${c} />` : null}${directoryNoticesOffered(s, c) ? html`<${DirectoryNotices} client=${c} />` : null}${roleNoticesOffered(s, c) ? html`<${RoleNotices} client=${c} />` : null}
      ${s.admin && emailOffered(s) ? html`<${LazyRoomPart} key=${s.csrf} load=${() => import("./hub-email.js")} name="HubEmailNotice" optional=${true} props=${{ client: c, scope: s.csrf }} />` : null}
    </div>` : null}`;
}

/** The sidebar's session row: who is signed in to this Hub, and Sign out. */
export function HubSessionMenu() {
  const s = useSession();
  const [busy, setBusy] = useState(false);
  if (s === undefined) return html`<div class="session hub-session"><${Skeleton} variant="inline" lines=${1} /></div>`;
  if (!s) return html`<div class="session hub-session"><span class="side-row"><span class="dot" aria-hidden="true"></span><span class="grow">${hw("signedOutHub")}</span></span></div>`;
  const out = async () => { setBusy(true); await hubClient().signOut(); setBusy(false); setSession(null); };
  // #3226 B: Shared-agent pointer and Administration are secondary — in this menu, not the main surface.
  const items = [
    { key: "admin", label: hc("admin"), icon: "key", onSelect: () => navigate("/ui/hub/admin") },
    { key: "out", label: hw("signOut"), icon: "user", onSelect: out, disabled: busy },
  ];
  return html`<div class="session hub-session">
    <span class="side-row"><span class="dot ok" aria-hidden="true"></span><span class="grow">${s.displayName}</span></span>
    <${Menu} items=${items} label=${hc("menu")} icon="settings" cls="hub-menu" />
  </div>`;
}

/**
 * alpha.6 feedback: the signed-out Hub is a sign-in page, in AgEnD's own sign-in style (signin.html: one centred card
 * on the page's background, the brand, the fields, a primary button) — none of the chat app around it: while it is on
 * screen the shell's sidebar and tabs are hidden (not just covered, so focus and screen readers skip them too).
 * Its stylesheet is its own (/assets/hub-signin.css): a tab holding an older hub.css still draws it.
 */
function linkHubSigninCss(doc = typeof document !== "undefined" ? document : null) {
  try {
    if (!doc || !doc.head || doc.querySelector('link[data-hub-signin-css="1"]')) return;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/hub-signin.css")); link.setAttribute("data-hub-signin-css", "1");
    doc.head.appendChild(link);
  } catch { /* the page still works without it */ }
}
function HubSignIn() {
  const company = useCompanyJoinContext();
  const generation = useRef(0);
  const approval = useJoinApproval({ requestId: company.requestId, deadline: company.view?.outerDeadline, approve: approveCompanyJoin, current: () => joinRequest() === company.requestId });
  useEffect(() => {
    linkHubSigninCss();
    // #3318 review F1: signed out from the phone drawer's session menu (or a session that ended while it was open), the
    // drawer would stay open with <main> inert under it — and this page, inside <main>, would take no input while the
    // sidebar and scrim that used to close it are hidden or covered. The sign-in page closes it.
    closeDrawer();
    const body = typeof document !== "undefined" ? document.body : null;
    if (body) body.classList.add("hub-signed-out");
    return () => { if (body) body.classList.remove("hub-signed-out"); };
  }, []);
  const name = typeof document !== "undefined" ? (document.body.dataset.hubName || "") : "";
  const [form, setForm] = useState({ login: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => { setBusy(false); setMsg(null); return () => { generation.current++; }; }, [company.requestId]);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    // Password managers can fill DOM values without a framework input event. Snapshot the real fields at submit.
    const submittedLogin = e.currentTarget?.querySelector("#hubLogin")?.value ?? form.login;
    const submittedPassword = e.currentTarget?.querySelector("#hubPassword")?.value ?? form.password;
    // The button is always ready (a disabled one reads as grey, "broken"): an empty field just takes the focus.
    if (!submittedLogin.trim() || !submittedPassword) {
      const doc = typeof document !== "undefined" ? document : null;
      doc?.getElementById(!submittedLogin.trim() ? "hubLogin" : "hubPassword")?.focus();
      return;
    }
    const mine = ++generation.current, requestId = company.requestId;
    setForm({ login: submittedLogin, password: submittedPassword });
    setBusy(true); setMsg(null);
    const r = await hubClient().signIn(submittedLogin.trim(), submittedPassword);
    if (mine !== generation.current || joinRequest() !== requestId) return;
    if (r.ok) {
      // Keep the successful identifier as typed (account name, UPN or email), so the browser offers it next time.
      // The fields keep their values until the form goes away; browsers judge a sign-in by them.
      rememberLogin(submittedLogin, submittedPassword);
      if (company.requestId) {
        const joined = await approval.run(r.csrf);
        if (mine !== generation.current || joined.code === "retired") return;
        if (!joined.ok) { setBusy(false); setSession({ ...r, companyJoinFailure: { requestId: company.requestId, code: joined.code, reason: joined.reason } }); return; }
      }
      setBusy(false); setSession(r); return;
    }
    setBusy(false);
    setForm((f) => ({ ...f, password: "" }));
    setMsg(r.code === "backpressure" ? hw("errBusyHub") : r.code === "unavailable" ? hw("errDirectory")
      : r.code === "cross-site" ? addressRefusalText(r.webOrigin) : hw("errSignIn"));
  };
  return html`<main class="hub-signin-page"><section class="hub-signin hub-signin-card" aria-labelledby="hubSignInTitle">
    <div class="hub-signin-brand"><strong>${t("hubShell.brand")}</strong>${name ? html`<span>${name}</span>` : null}</div>
    <h1 id="hubSignInTitle">${hw("signInTitle")}</h1>
    ${company.requestId ? html`<${CompanyJoinLead} context=${company.view?.ok ? company.view : null} />` : html`<p class="hub-signin-lead">${hw("signInLead")}</p>`}
    <p class="note hub-signin-preview">${hw("signInPreview")}</p>
    ${company.requestId && company.view === undefined ? html`<${Skeleton} variant="form" lines=${2} label=${hj("loading")} />` : company.requestId && company.view && !company.view.ok ? html`<${ErrorState} message=${joinError(company.view.code)} onRetry=${company.retry} />` : null}
    ${!company.requestId || company.view?.ok && company.view.state === "pending" ? html`<form class="hub-signin-form" onSubmit=${submit}>
      <label for="hubLogin">${hw("login")}</label>
      <input id="hubLogin" name="username" autocomplete="username" spellcheck=${false} autocapitalize="none"
        value=${form.login} onInput=${(e) => { const v = e.target.value; setForm((f) => ({ ...f, login: v })); }} />
      ${typeof document !== "undefined" && document.body?.dataset?.hubLogin === "email-or-account" ? html`<p class="note">${hw("loginEmailHint")}</p>` : null}
      <label for="hubPassword">${hw("password")}</label>
      <input id="hubPassword" name="password" type="password" autocomplete="current-password"
        value=${form.password} onInput=${(e) => { const v = e.target.value; setForm((f) => ({ ...f, password: v })); }} />
      <button type="submit" class="hub-signin-go" disabled=${busy || company.requestId && !company.view?.ok}>${company.requestId ? hj("signInConnect") : hw("signIn")}</button>
    </form>` : company.view?.ok ? html`<p role="status">${joinError(company.view.reason || company.view.state)}</p>` : null}
    ${approval.queued ? html`<p class="note" role="status">${queueMessage(approval.retryAttempt)}</p>` : null}
    <p class="hub-signin-msg" role=${msg ? "alert" : undefined}>${msg || ""}</p>
    ${company.requestId && (msg || company.view?.state !== "pending") && company.view?.returnPath ? html`<a class="btn btn-sm" href=${company.view.returnPath} rel="noreferrer">${hj("return")}</a>` : null}
  </section></main>`;
}

function directChatChoices(catalog) {
  const granted = Array.isArray(catalog?.askable) ? catalog.askable : [];
  const own = (Array.isArray(catalog?.mine) ? catalog.mine : []).filter(e => e.canAskAsOwner && !granted.some(row => row.exposure.id === e.id));
  return [...granted, ...own.map(exposure => ({ exposure, ownerName: hc("you") }))];
}
/**
 * M-3565: a room's 「和它一對一對話」 — the viewer's own chat with that agent: the one they have, else one started as 新聊天
 * starts it (their grant for that agent, from the catalog). Resolves to whether it opened; says why not when it did not.
 */
export async function openDirectChat(member, rooms = [], pathFor = roomPath, failed = text => toast(text, false)) {
  const id = member && member.id;
  if (!id) return false;
  const have = rooms.find((r) => r && r.kind === "direct" && !r.archived && (r.agent || r.legacy || {}).exposureId === id);
  if (have) { navigate(pathFor(have.id)); return true; }
  const cat = await hubClient().catalog().catch(() => null);
  const it = directChatChoices(cat).find(x => x.exposure.id === id);
  if (!it) { failed(hw("errNotFound")); return false; }
  const r = await hubClient().openRoom(it.exposure.id, it.grant?.id);
  if (!r.ok) { failed(errText(r)); return false; }
  await refreshRoomsAfterWrite(); navigate(pathFor(r.room.id));
  return true;
}

/**
 * M-3563: hand a login that worked to the browser's password manager (Chrome, Edge: the Credential Management API), the
 * account exactly as typed. Where the browser has none, or the person declines, nothing happens; never an error.
 */
export function rememberLogin(login, password) {
  try {
    const PC = globalThis.PasswordCredential, store = globalThis.navigator?.credentials?.store;
    if (typeof PC !== "function" || typeof store !== "function" || !login || !password) return;
    Promise.resolve(globalThis.navigator.credentials.store(new PC({ id: login, password, name: login }))).catch(() => {});
  } catch { /* none */ }
}

/** Load a list from the client; `reload` reads it again. null while loading, { error } on failure. */
export function useRead(read, pollMs = 0) {
  const [data, setData] = useState(null);
  const live = useRef(true), latest = useRef(0), pending = useRef(false);
  // M-3567 (Prism): only the newest read may answer. A return reads again while the first read can still be on its way; that
  // older answer, success or failure, landing last must not undo the fresh one (a grant given while away would vanish).
  const reload = () => {
    const n = ++latest.current, current = () => live.current && n === latest.current;
    const failed = (error) => { if (current()) setData((old) => ({ ...old, error })); };
    pending.current = true;
    return read().then((r) => { if (current()) { if (r.ok) setData(r); else failed(errText(r)); } }, () => failed(hw("errFailed"))).finally(() => { if (current()) pending.current = false; });
  };
  useEffect(() => {
    live.current = true;
    reload();
    const timer = pollMs && setInterval(() => {
      if (!document.hidden && !pending.current) void reload();
    }, pollMs);
    return () => { live.current = false; if (timer) clearInterval(timer); };
  }, [pollMs]);
  return [data, reload];
}

// ── Chats (#3226 B): the conversation list, one room's chat, and the right-hand panel ──
// The list is the shell's sidebar (HubNav, below) on a wide screen and the page itself on a phone; a room is
// /ui/hub?room=<id>. The thread, the composer row, the WorkBar and the rail frame are the fleet chat's own modules
// (/assets/chat-thread.js, chat-composer.js, side-rail.js); the room's data is hub-chat-store.js's.

/** The person's open rooms, as the list shows them: { loaded, rooms, error }; read on demand and every ROOMS_MS. */
export const ROOMS_MS = 30_000;
/**
 * S-356 (S-344 F7): on a Hub with the rooms stream the list follows its events, and this slower read is a safety net for what
 * the stream doesn't carry yet (an agent newly shared, a 1:1 chat newly opened, other members' counts, who is online). A
 * stub, a member Fleet's client or an older Hub has no stream: ROOMS_MS.
 */
export const ROOMS_SAFETY_MS = 300_000;
const roomsStreamed = () => roomsLive() && typeof hubClient()?.subscribeRooms === "function";
export const roomsPollMs = () => (roomsStreamed() ? ROOMS_SAFETY_MS : ROOMS_MS);
/** Events that say "read the list again" (members, invitations) arrive in bursts: one read for the burst. */
export const ROOMS_REREAD_MS = 500;
let rereadTimer = null;
function rereadRoomsSoon() {
  if (rereadTimer) return;
  const scope = roomsScope;
  rereadTimer = setTimeout(() => { rereadTimer = null; if (session && scope === roomsScope) void refreshRoomsAfterWrite(); }, ROOMS_REREAD_MS);
}
const listening = (s) => s.loaded && !s.paused && !s.denied;   // a list not read yet, paused or refused waits for its read
/** room.changed: { roomId, room } — that room's row as the list read gives it — or { roomId, removed: true }. */
function noteRoomChanged(d) {
  const s = roomsStore.get();
  if (!d || typeof d.roomId !== "string" || !listening(s)) return;
  // Removed: gone from the list. The room open on this page keeps its row, hidden, so the page still says why its box went
  // (hub-room-thread.js's banner); the next list read drops it.
  if (d.removed === true) {
    if (!s.rooms.some((r) => r.id === d.roomId)) return;
    stampRow(d.roomId);
    // Prism on #5287: its unsent files and draft go too — not the room open here (its page's closed effect does that,
    // and its banner says why).
    if (roomParam() !== d.roomId) releaseRoomDraft(d.roomId, signedInAs());
    roomsStore.set({ rooms: roomParam() === d.roomId ? s.rooms.map((r) => (r.id === d.roomId ? { ...r, hiddenFromList: true } : r)) : s.rooms.filter((r) => r.id !== d.roomId) });
    return;
  }
  const room = d.room, held = s.rooms.find((r) => r.id === d.roomId);
  if (!room || typeof room !== "object" || room.id !== d.roomId) { rereadRoomsSoon(); return; }
  // A 1:1 chat with an agent the list doesn't hold may be one the person removed (the list read leaves those out): read it.
  if (!held && room.kind !== "group" && !room.assistant) { rereadRoomsSoon(); return; }
  // Its unread is the Hub's count when it was sent, newer than a list read in flight (as noteLiveUnread). A 1:1 row's event
  // has no `quota`: merged, the row keeps the one its read gave.
  const at = stampRow(d.roomId);
  seenAt.set(d.roomId, at); unreadAt.set(d.roomId, Math.max(unreadAt.get(d.roomId) || 0, at));
  roomsStore.set({ rooms: held ? s.rooms.map((r) => (r.id === d.roomId ? { ...r, ...room } : r)) : [...s.rooms, room] });
}
/** message.added / message.updated: the room's last message, as the list read would show it — its time, and (a group or the
 *  assistant's chat) its words and author. A question still waiting for its answer is not the last message yet. */
function noteRoomMessage(d) {
  const s = roomsStore.get(), m = d && d.message;
  if (!m || typeof m !== "object" || typeof d.roomId !== "string" || !listening(s)) return;
  if (m.stage && m.stage !== "answered") return;
  const held = s.rooms.find((r) => r.id === d.roomId);
  if (!held) { rereadRoomsSoon(); return; }
  const at = Number(m.at);
  if (!Number.isFinite(at) || at < (held.lastAt || 0)) return;
  const next = { ...held, lastAt: at };
  if (held.kind === "group" || held.assistant) {
    delete next.lastRemoved; delete next.lastSystem;
    Object.assign(next, { lastText: String(m.text || "").slice(0, 240), lastAuthor: String(m.author?.name || "") },
      m.removed ? { lastRemoved: m.removed } : {}, m.system ? { lastSystem: m.system } : {});
  }
  stampRow(held.id);
  roomsStore.set({ rooms: s.rooms.map((r) => (r.id === held.id ? next : r)) });
}
export function refreshRooms() {
  const since = ++unreadTick;                     // M-4116: this read's start, a stamp like any other
  // M-3092: the rooms list (docs/design/hub-rooms-split.md seam 1). A Hub without rooms yet answers today's chats in the
  // same shape (kind "direct", `limited`, the old item under `legacy`: hub-client.js legacyRoom()).
  if (roomsReading) return roomsReading;
  // #4924 review: this read belongs to the sign-in and the client it started under; it writes nothing once either changed.
  const scope = roomsScope, client = hubClient(), current = () => scope === roomsScope && client === hubClient();
  const read = readRoomList(client).then(async (r) => {
    if (!current()) return;
    // roomsStore.set merges into the last state (app-store.js): each answer resets the flags that don't apply to it.
    // M-4200: with group permissions switched off the Hub refuses the list: 503 "unavailable" on a Hub before M-4226, 403 "denied"
    // after it. The welcome tells that apart: "suspended" is the administrator's choice, said quietly ("chats are paused").
    const refused = !r.ok && (r.code === "denied" || r.code === "revoked"), groupsOn = groupPolicyOn(session, client);
    const paused = (refused || (!r.ok && r.code === "unavailable")) && groupsOn && await chatsPaused(client);
    if (!current()) return;
    if (paused) { roomsStore.set({ loaded: true, rooms: [], error: null, paused: true, denied: false, me: null, invitations: 0, hasRemovedChat: false }); return; }
    // With group permissions on, a person whose groups don't include chatting is refused the list: that is their access, shown
    // by the welcome, not a failure (Cairn #3372) — the list stays empty and quiet. Every chat action still asks the server.
    // A real outage ("unavailable" with any other mode, or a welcome that can't be read) stays an error.
    if (refused && groupsOn) { roomsStore.set({ ...ROOMS_EMPTY, loaded: true, denied: true }); return; }
    // The list as this page will show it: the Hub's read, with what the page learned after the read started (keepNewer).
    const rooms = r.ok ? keepNewer(r.rooms || [], since) : null;
    // Prism on #5287: a room this list held that the reconciled list no longer has (a removal event missed) releases its
    // draft too — judged on that same reconciled list, so a room added while the read was out keeps its draft.
    if (rooms) {
      const now = new Set(rooms.map((x) => x && x.id)), who = signedInAs();
      for (const was of roomsStore.get().rooms || []) if (was && !now.has(was.id) && was.id !== roomParam()) releaseRoomDraft(was.id, who);
    }
    roomsStore.set(r.ok ? { loaded: true, rooms, hasRemovedChat: r.hasRemovedChat === true, me: r.me || null, invitations: Number(r.invitations) || 0, error: null, denied: false, paused: false } : { ...roomsStore.get(), loaded: true, error: errText(r), paused: false });
  }, () => { if (current()) roomsStore.set({ ...roomsStore.get(), loaded: true, error: hw("errFailed"), paused: false }); })
    .finally(() => { if (roomsReading === read) roomsReading = null; });
  roomsReading = read;
  return read;
}
/** M-4200: the Hub administrator has switched group permissions off (the welcome's mode). Any failure reads as "no". */
async function chatsPaused(client) {
  try { const w = await client.welcome(); return w?.ok === true && w.mode === "suspended"; } catch { return false; }
}
async function refreshRoomsAfterWrite() {
  if (roomsReading) await roomsReading;
  await refreshRooms();
}
async function removeChat(room) {
  // Prism on #5287: the sign-in this removal belongs to, taken before the request — a completion that lands after the
  // session changed (signed out, renewed with a new CSRF) touches nothing of the new one.
  const who = signedInAs();
  const result = await hubClient().updateRoom(room.id, room.assistant ? { assistantChatHidden: true } : { hideChatGrant: room.grantId });
  if (!result.ok) { if (signedInAs() === who) toast(errText(result), false); return; }
  // M-4523 (Carbon on #5287): its unsent files and draft go with it.
  releaseRoomDraft(room.id, who);
  await refreshRoomsAfterWrite();
  if (who && signedInAs() === who && roomParam() === room.id) navigate("/ui/hub");
}
/**
 * M-4523 (Carbon, Prism on #5287): a chat gone from me — removed here, removed by the Hub, or missing from an
 * authoritative list read — takes its unsent files and draft with it (a held reload with no chip to remove, otherwise).
 * Only under the sign-in `who` it belongs to, and only while that sign-in is still this page's. Through the namespaces:
 * an older module a tab kept has neither call.
 */
function releaseRoomDraft(roomId, who) {
  if (!who || signedInAs() !== who || typeof roomId !== "string") return;
  for (const kind of ["room", "ask"]) { hubRoomThread.forgetHubRoomFiles?.(`${kind}\n${who}\n${roomId}`); hubComposer.clearHubDraft?.(`${kind}\n${who}\n${roomId}`); }
}
/** Tests only: this page's Hub session as if read now (a renewal: the same login, a new CSRF). */
export function setHubSessionForTests(next) { setSession(next); }
// M-4116: what this page learned about a room's unread after a list read started is newer than that read's answer. Each
// change is stamped with a counter (not a clock) in `unreadAt`, and every source of the Hub's own count in `seenAt`: a
// stream count when it arrives, a list read at its START (it may carry anything the Hub had from then on). A list read
// keeps the page's own value for a room changed after it started. A confirmed read clears a row only when the Hub said
// nothing newer about that room after the read was SENT (a stream count, or a list read started after it): a newer
// positive count stands. The read's zero is stamped at its sending, so a list read started after it still wins.
let unreadTick = 0;
/** Who this page is signed in as: the login and the sign-in's CSRF token (a re-read session keeps both; signing out and in
 *  again, even as the same person, is a new sign-in), or null. */
const signedInAs = () => (session && session.login ? `${session.login}\n${session.csrf || ""}` : null);
const unreadAt = new Map(), seenAt = new Map();
// S-356 (Fable #4936): a row the stream changed (room.changed, its removal, a message) after a list read started is newer than
// that read's answer: the read keeps the page's own row, drops a room removed meanwhile, and keeps one added meanwhile.
const rowAt = new Map();
const stampRow = (roomId) => { const at = ++unreadTick; rowAt.set(roomId, at); return at; };
function keepNewer(rooms, since) {
  const held = new Map((roomsStore.get().rooms || []).map((r) => [r.id, r]));
  const read = new Set(rooms.map((r) => r && r.id));
  const kept = [...rowAt].filter(([id, at]) => at > since && held.has(id) && !read.has(id)).map(([id]) => held.get(id));
  return rooms.flatMap((r) => {
    if (r && rowAt.get(r.id) > since) return held.has(r.id) ? [held.get(r.id)] : [];
    const now = r && unreadAt.get(r.id) > since ? held.get(r.id) : null;
    if (now) return [{ ...r, unread: now.unread, mentioned: now.mentioned === true }];
    if (r && typeof r.id === "string" && !(seenAt.get(r.id) > since)) seenAt.set(r.id, since);
    return [r];
  }).concat(kept);
}
/**
 * A read of `roomId` is being sent (an open room's, or Mark as read): → `done()` to call once the Hub confirms it, which
 * clears the row's unread and @ mark at once — unless this page is no longer the same sign-in, or the Hub said something
 * about the room after the read was sent. That report may be newer than the read (a message after it) or older (a list read
 * the Hub answered before it committed the read): the page cannot tell, so the list is read again now that the read is in.
 */
export function beginRoomRead(roomId) {
  const since = ++unreadTick, who = signedInAs();
  return () => {
    if (typeof roomId !== "string" || !roomId || !who || signedInAs() !== who) return;
    if (seenAt.get(roomId) > since) { void refreshRoomsAfterWrite(); return; }
    setUnread(roomId, 0, since);
  };
}
/**
 * M-4116: Mark as read / Mark all as read — each room read through its newest message on the Hub (POST /rooms/:id/read with
 * no upTo: the same read cursor an open room moves, so every device and M-4115's pending emails follow), four at a time.
 * The click belongs to the sign-in it was made in: a later batch is not sent, and an answer not applied, after another
 * sign-in (or a sign-out) on this page. Each room's badge goes as the Hub confirms it; a failure is said once, with how many.
 */
async function markRoomsRead(rooms) {
  const c = hubClient(), who = signedInAs();
  if (!who || typeof c?.markRoomRead !== "function") return;
  const ids = (rooms || []).filter(unreadRow).map((r) => r.id);
  let failed = 0;
  for (let i = 0; i < ids.length && signedInAs() === who; i += 4) {
    await Promise.all(ids.slice(i, i + 4).map(async (id) => {
      const done = beginRoomRead(id);
      const r = await c.markRoomRead(id).catch(() => null);
      if (r?.ok) done(); else failed++;
    }));
  }
  if (failed && signedInAs() === who) toast(ids.length === 1 ? hroom("markReadFailed") : hroom("markAllReadFailed", String(failed)), false);
}
// An open room can gain and clear unread within one read round trip. Keep the
// action beside an existing control so its appearance never pushes the rows down.
function markAllButton(listed) {
  const unread = listed.filter(unreadRow); // Includes rooms outside the search results.
  return unread.length ? html`<button type="button" class="chip-btn icon-only hub-read-all-btn" onClick=${() => markRoomsRead(unread)}>
    <${Icon} name="check" size=${12} />${hroom("markAllRead")}</button>` : null;
}
/** One room's unread from the stream: the Hub's count when it was sent, newer than any list read already in flight. */
function noteLiveUnread(d) {
  const n = Number(d?.unread);
  if (!Number.isSafeInteger(n) || n < 0 || typeof d.roomId !== "string") return;
  const at = ++unreadTick;
  seenAt.set(d.roomId, at);
  setUnread(d.roomId, n, at);
}
/** A room's unread into the list as it is (a room the list does not hold yet waits for the next read). Read through (0): its
 *  @ mark goes too — also on a row whose count was already 0 (an @ alone). */
function setUnread(roomId, n, at) {
  unreadAt.set(roomId, Math.max(unreadAt.get(roomId) || 0, at));
  const s = roomsStore.get();
  if (!s.rooms.some((r) => r.id === roomId && (r.unread !== n || (n === 0 && r.mentioned)))) return;
  roomsStore.set({ ...s, rooms: s.rooms.map((r) => (r.id === roomId ? { ...r, unread: n, ...(n === 0 ? { mentioned: false } : {}) } : r)) });
}
/** M-3567: the gap between a page left and a page back (another tab, another window) is when a grant or a new room lands. */
export const RETURN_MIN_MS = 5_000;
/**
 * M-3567: `fn` when the person comes back to the page — it is shown again (visibilitychange) or its window gains focus —
 * at most once per RETURN_MIN_MS (both fire on one return). The 30 s poll pauses while the page is hidden, so a grant
 * given meanwhile showed only after a reload.
 */
export function useOnReturn(fn) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    let last = -Infinity;
    const back = () => {
      if (document.hidden) return;
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();   // a gap, not a date
      if (now - last < RETURN_MIN_MS) return;
      last = now; latest.current();
    };
    document.addEventListener("visibilitychange", back);
    const w = typeof window !== "undefined" ? window : null;
    w?.addEventListener?.("focus", back);
    return () => { document.removeEventListener("visibilitychange", back); w?.removeEventListener?.("focus", back); };
  }, []);
}
/** Keeps the list fresh while something shows it (every roomsPollMs(), paused while the page is hidden; again on return). */
function useRooms() {
  const rs = useStore(roomsStore), every = roomsPollMs();
  useEffect(() => {
    if (!roomsStore.get().loaded && session) refreshRooms();
    const tick = setInterval(() => { if (session && (typeof document === "undefined" || !document.hidden)) refreshRooms(); }, every);
    return () => clearInterval(tick);
  }, [every]);
  useOnReturn(() => { if (session) refreshRooms(); });
  return rs;
}
// A room's id as the list gives it (today's are UUIDs; a Hub with rooms may name them otherwise): matched against the list
// and encoded into each call, never trusted as anything else.
const roomParam = () => { try { const v = new URLSearchParams(location.search).get("room"); return v && /^[A-Za-z0-9-]{1,64}$/.test(v) ? v : null; } catch { return null; } };
const roomPath = (id) => `/ui/hub?room=${encodeURIComponent(id)}`;
// Preserve manual folds on reload and automatic selection. Only a new destination reveals a section.
let keepFoldedFor = globalThis.performance?.getEntriesByType?.("navigation")?.[0]?.type === "reload" ? roomParam() : null;
/** M-3533 R1: a group room's Chat or Office tab (design §2.1). */
const roomViewPath = (id, view) => (view === "office" ? `${roomPath(id)}&view=office` : roomPath(id));
const viewParam = () => { try { return new URLSearchParams(location.search).get("view"); } catch { return null; } };
const pairingNoticesOffered = (s) => !!s && Array.isArray(s.features) && s.features.includes("quick-pairing-v1") && !!hubClient().quickPairingV1;
const noticesOffered = s => s?.features?.includes("person-access-v1") || introNoticeOffered(s,hubClient()) || pairingNoticesOffered(s) || directoryNoticesOffered(s, hubClient()) || roleNoticesOffered(s, hubClient()) || !!s?.admin && emailOffered(s);
const initial = (name) => (String(name || "?").trim()[0] || "?").toUpperCase();
const AV_TONES = 6;
const tone = (name) => { let h = 0; for (const c of String(name || "")) h = (h * 31 + c.codePointAt(0)) >>> 0; return h % AV_TONES; };
function Avatar({ name, size = "" }) { return html`<span class=${`hub-av t${tone(name)} ${size}`} aria-hidden="true">${initial(name)}</span>`; }
// M-4069: a zh-TW page shows a zh-TW date (2026年12月9日), whatever the browser's own language; en keeps the browser's.
const dateOnly = (ms) => new Date(ms).toLocaleDateString(lang() === "zh-TW" ? "zh-TW" : undefined, { year: "numeric", month: "long", day: "numeric" });
function daysLeft(ms) {
  const d = Math.ceil((ms - Date.now()) / 86_400_000);
  return d <= 0 ? hc("endsToday") : d === 1 ? hc("dayLeft") : hc("daysLeft", d);
}

/** The conversation list: New chat, a filter, and one row per open room (the most recently active first). */
export function HubNav({ onPick } = {}) {
  const s = useSession();
  const rs = useRooms();
  const [q, setQ] = useState("");
  const folded = useStore(roomSections);
  const star = useRoomStar(rs.rooms, s?.login);
  useEffect(() => { linkHubChatCss(); }, []);
  if (!s) return null;
  const current = roomParam();
  const listedRooms = rs.rooms.filter(r => !r.hiddenFromList);
  const shown = listedRooms.filter((r) => !q.trim() || [r.name, r.agent?.owner?.name, r.lastText].some((v) => String(v || "").toLowerCase().includes(q.trim().toLowerCase())));
  const pick = (e, r) => { if (onPick) onPick(); if (e && (e.metaKey || e.ctrlKey)) return; e && e.preventDefault(); navigate(roomPath(r.id)); };
  return html`<div class="hub-nav">
    <button type="button" class="btn hub-new" onClick=${() => { if (onPick) onPick(); navigate(NEW_CHAT_PATH); }}><${Icon} name="plus" size=${16} />${hc("newChat")}</button>
    <label class="hub-search"><${Icon} name="search" size=${14} /><input type="search" placeholder=${hc("search")} aria-label=${hc("search")} value=${q}
      onInput=${(e) => setQ(e.target.value)} /></label>
    <div class="hub-sec hub-list-actions">${hc("chats")}${markAllButton(listedRooms)}</div>
    ${rs.error ? html`<${ErrorState} message=${rs.error} onRetry=${refreshRooms} />` : null}
    ${!rs.loaded ? html`<${Skeleton} variant="rows" lines=${4} />` : null}
    ${rs.paused ? html`<p class="note hub-list-empty" role="status">${t("hubRoomsPaused.line")}</p>` : null}
    ${rs.loaded && !rs.error && !rs.denied && !rs.paused && !listedRooms.length ? html`<p class="note hub-list-empty">${hc("noChats")}</p>` : null}
    ${listedRooms.length && !shown.length ? html`<p class="note hub-list-empty">${hc("noMatch")}</p>` : null}
    <div class="view-roster inst-nav compact hub-side-rooms"><${HubRoomRows} folded=${folded} onFold=${foldSection} onRemoveChat=${removeChat} onMarkRead=${markRoomsRead} rooms=${rs.rooms} q=${q} current=${current} href=${(r) => roomPath(r.id)} onGo=${pick} star=${star} /></div>
  </div>`;
}

/**
 * cid-hub-shell-parity (the user: 「agend 排得很好看, agend hub 醜到不行」; approved mockup): the Hub's sidebar is the fleet
 * dashboard's own — style guide rule 1, its shell components, not Hub-only ones. Icon rows (`side-row`): Conversations, My
 * shared agents, Administration (the administrator only), Notices (only where the Hub offers its security notices), Search
 * (Ctrl K: the conversation filter) and New conversation (`side-new`); then the conversation list under a `side-label`
 * section, with a one-line empty state. The app shell mounts it (HubSidebar); an older shell keeps HubNav.
 * Notices has no count: the Hub exposes the retained notices, not which of them this person has read.
 */
export function HubSide({ onPick } = {}) {
  const s = useSession();
  const rs = useRooms();
  const { route } = useStore(navStore);
  const [q, setQ] = useState("");
  const [filtering, setFiltering] = useState(false);
  const [newRoom, setNewRoom] = useState(false);
  // M-3127 C: on a Hub with rooms, Ctrl K is the search dialog (names, then messages); before rooms, the list's filter.
  const [searching, setSearching] = useState(false);
  const filter = useRef(null);
  useEffect(() => { linkHubChatCss(); }, []);
  const openFilter = () => { if (roomsLive()) { setSearching(true); return; } setFiltering(true); setTimeout(() => filter.current?.focus(), 0); };
  // Ctrl K (⌘K): the conversation filter — the dashboard's search shortcut, on the Hub's own search (no fleet search here).
  useEffect(() => {
    const onKey = (e) => {
      if (e.isComposing || e.altKey || e.shiftKey || !(isMacLike() ? e.metaKey : e.ctrlKey) || (e.key || "").toLowerCase() !== "k") return;
      if (typeof document !== "undefined" && document.querySelector("dialog[open]:not(.side-panel)")) return;
      e.preventDefault(); openFilter();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  if (!s) return null;
  const tab = route && route.panel === "hub" ? route.tab : "ask";
  const view = viewParam();
  const consent = appConsentPage(s, tab, view);
  const here = (key) => key === "teams" ? tab === "ask" && view === key
    : key === "ask" ? tab === "ask" && !consent && view !== "settings" && view !== "teams" : tab === key;
  const go = (e, href) => { if (onPick) onPick(); if (e && (e.metaKey || e.ctrlKey)) return; e && e.preventDefault(); navigate(href); };
  const row = (key, href, icon, label) => html`<a class=${`side-row${here(key) ? " active" : ""}`} href=${href} aria-current=${here(key) ? "page" : undefined}
    onClick=${(e) => go(e, href)}><${Icon} name=${icon} /><span class="grow">${label}</span></a>`;
  // On the chats' own home (no room open, no filter) the page already says "No chats yet": the list doesn't say it twice (Argon #19).
  const home = tab === "ask" && view !== "settings" && !roomParam();
  return html`<nav data-trust="navigation" class="side-nav" aria-label=${t("app.menu")}>
      ${row("ask", "/ui/hub", "chat", hc("chats"))}
      ${row("exposures", MY_AGENTS_PATH, "globe", hc("mine"))}
      ${teamsLive() ? html`<${LazyRoomPart} load=${() => import("./hub-teams.js")} name="HubMyTeamsEntry" optional=${true} props=${{ client: hubClient(), person: s.person, active: here("teams"), onPick }} />` : null}
      ${manages(s) ? row("admin", "/ui/hub/admin", "key", hc("admin")) : null}
      <button type="button" class="side-row side-search" onClick=${openFilter} title=${`${hc("search")} (${searchShortcut()})`}
        aria-keyshortcuts=${isMacLike() ? "Meta+K" : "Control+K"}><${Icon} name="search" /><span class="grow">${hc("navSearch")}</span><kbd class="kbd-hint" aria-hidden="true">${searchShortcut()}</kbd></button>
      ${searching ? html`<${LazyRoomPart} load=${() => import("./hub-room-search.js")} name="RoomSearch" props=${{ client: hubClient(), rooms: rs.rooms || [], onClose: () => setSearching(false),
        openRoom: (r) => { if (onPick) onPick(); navigate(roomPath(r.id)); },
        openHit: (h) => { if (onPick) onPick(); navigate(`${roomPath(h.roomId)}&m=${encodeURIComponent(h.messageId)}`); } }} />` : null}
    </nav>

    ${/* M-3190 (Argon): 新聊天 and 新房間 head the conversation list, not the primary rows. */ ""}
    <${HubRoomList} rs=${rs} q=${q} setQ=${setQ} filtering=${filtering} setFiltering=${setFiltering} filterRef=${filter} onPick=${onPick} quietEmpty=${home} foot=${roomsLive()}
      onNew=${() => { if (onPick) onPick(); navigate(NEW_CHAT_PATH); }} onNewRoom=${roomsLive() && rs.me?.canCreateRooms ? () => setNewRoom(true) : null} />
    ${newRoom ? html`<${LazyRoomPart} load=${() => import("./hub-room-new.js")} name="NewRoomDialog" props=${{ client: hubClient(), assistant: !!rs.me?.assistant, purposeSupported: roomPurposeLive(),
      onClose: () => setNewRoom(false), onOpenRoom: (id) => { setNewRoom(false); void refreshRooms(); navigate(roomPath(id)); } }} />` : null}`;
}

/**
 * The conversation list, as the dashboard draws its roster (`view-roster inst-nav > side-section`, the section's label and
 * count, one-line empty states) — the sidebar's (HubSide) and, on a phone, the chats' home page's (with its own New chat
 * row and the filter always shown): one drawing, not two (Argon #9). `quietEmpty`: the page beside it already says "No chats yet".
 */
function HubRoomList({ rs, q, setQ, filtering, setFiltering, filterRef, onPick, quietEmpty = false, onNew = null, onNewRoom = null, foot = false, home = false }) {
  const current = roomParam();
  const folded = useStore(roomSections);
  const star = useRoomStar(rs.rooms, useSession()?.login);   // S-145: favourites, as the Fleet sidebar's
  const go = (e, href) => { if (onPick) onPick(); if (e && (e.metaKey || e.ctrlKey)) return; e && e.preventDefault(); navigate(href); };
  const listedRooms = rs.rooms.filter(r => !r.hiddenFromList);
  const shown = listedRooms.filter((r) => !q.trim() || [r.name, r.agent?.owner?.name, r.lastText].some((v) => String(v || "").toLowerCase().includes(q.trim().toLowerCase())));
  const always = home;                                // the phone's home list: its filter is always there (when there's a list to filter)
  return html`<div class="view-roster inst-nav compact hub-side-rooms"><div data-trust="navigation" class="side-section">
      <div class="hub-list-actions">
        ${onNew ? html`<button type="button" class="side-row side-new" onClick=${onNew}><${Icon} name="plus" /><span class="grow">${hc("newChat")}</span></button>` : null}
        ${markAllButton(listedRooms)}
      </div>
      ${/* Lumen (spec §2): on the phone's list too, beside New chat — not only in the drawer. */ ""}
      ${onNewRoom ? html`<button type="button" class="side-row side-new hub-new-room" onClick=${onNewRoom}><${Icon} name="room" /><span class="grow">${hroom("newRoomTitle")}</span></button>` : null}
      ${!listedRooms.length ? html`<div class="inst-head"><h2 class="side-label">${hc("chats")}</h2></div>` : null}
      ${/* M-3127 C (web-claude): on a Hub with rooms the sidebar's filter is the Fleet's, at its foot, always there (below). */ ""}
      ${!foot && (filtering || q || (always && listedRooms.length)) ? html`<label class="hub-side-filter"><${Icon} name="search" size=${14} /><input ref=${filterRef} type="search" placeholder=${hc("search")} aria-label=${hc("search")} value=${q}
        onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === "Escape") { setQ(""); setFiltering(false); } }} /></label>` : null}
      ${rs.error ? html`<${ErrorState} message=${rs.error} onRetry=${refreshRooms} />` : null}
      ${!rs.loaded ? html`<${Skeleton} variant="rows" lines=${4} />` : null}
      ${rs.paused && !quietEmpty ? html`<p class="side-empty muted" role="status">${t("hubRoomsPaused.line")}</p>` : null}
      ${rs.loaded && !rs.error && !rs.denied && !rs.paused && !listedRooms.length && !quietEmpty ? html`<p class="side-empty muted">${hc("noChats")}</p>` : null}
      ${listedRooms.length && !shown.length ? html`<p class="side-empty muted">${hc("noMatch")}</p>` : null}
      <${HubRoomRows} folded=${folded} onFold=${foldSection} onRemoveChat=${removeChat} onMarkRead=${markRoomsRead} rooms=${rs.rooms} q=${q} current=${current} href=${(r) => roomPath(r.id)} onGo=${(e, r) => go(e, roomPath(r.id))} star=${star} />
    </div>
    ${/* The Fleet sidebar's filter box (instance-nav.js .v-filter): a name or an owner; Esc or ✕ clears it. Ctrl K is the search. */ ""}
    ${foot && listedRooms.length ? html`<div class="v-filter hub-side-foot-filter">
      <label class="v-filter-box"><${Icon} name="search" size=${14} /><span class="sr-only">${hroom("filterPh")}</span>
        <input ref=${filterRef} type="text" autocomplete="off" spellcheck=${false} placeholder=${hroom("filterPh")} value=${q}
          onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); } }} />
        ${q ? html`<button type="button" class="icon-btn v-filter-clear" aria-label=${hroom("filterClear")} title=${hroom("filterClear")}
          onClick=${() => { setQ(""); filterRef.current && filterRef.current.focus(); }}><${Icon} name="close" size=${14} /></button>` : null}
      </label></div>` : null}
  </div>`;
}

/** The phone's chats home: the same roster, with New chat at its head and the filter in place. */
function HubHomeList() {
  const rs = useRooms();
  const [q, setQ] = useState(""), [filtering, setFiltering] = useState(false), [newRoom, setNewRoom] = useState(false);
  const filter = useRef(null);
  return html`<${HubRoomList} rs=${rs} q=${q} setQ=${setQ} filtering=${filtering} setFiltering=${setFiltering} filterRef=${filter} home=${true} onNew=${() => navigate(NEW_CHAT_PATH)}
      onNewRoom=${roomsLive() && rs.me?.canCreateRooms ? () => setNewRoom(true) : null} />
    ${newRoom ? html`<${LazyRoomPart} load=${() => import("./hub-room-new.js")} name="NewRoomDialog" props=${{ client: hubClient(), assistant: !!rs.me?.assistant, purposeSupported: roomPurposeLive(),
      onClose: () => setNewRoom(false), onOpenRoom: (id) => { setNewRoom(false); void refreshRooms(); navigate(roomPath(id)); } }} />` : null}`;
}

/**
 * cid-hub-shell-parity: the sidebar's foot, as the dashboard's — Settings (this device's theme and language: the shell's own
 * DevicePrefs) and the session row ("Signed in", the person's name beside it), whose menu holds Sign out.
 */
export function HubFoot() {
  const s = useSession();
  const [busy, setBusy] = useState(false);
  const rs = useStore(roomsStore);                  // the sidebar's read keeps it fresh (no second poll)
  useStore(navStore);                               // ?view= changes without a new route
  // M-4221: Settings is a page (theme, language and the rest live there); signed out, the foot keeps this device's theme and
  // language as before, since there is no Settings page to open. The invitations waiting are counted on the row.
  const onSettings = !!s && navStore.get().route?.panel === "hub" && (navStore.get().route?.tab ?? "ask") === "ask" && viewParam() === "settings";
  const prefs = s ? html`<a class=${`side-row hub-settings-row${onSettings ? " active" : ""}`} href=${HUB_SETTINGS_PATH} aria-current=${onSettings ? "page" : undefined}
    onClick=${(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); closeDrawer(); navigate(HUB_SETTINGS_PATH); }}><${Icon} name="settings" /><span class="grow">${hc("settings")}</span><${InvitationsCount} n=${roomsLive() ? rs.invitations : 0} /></a>`
    : html`<details class="prefs-pop hub-prefs"><summary class="side-row"><${Icon} name="settings" /><span class="grow">${hc("settings")}</span></summary>
    <div data-trust="popover" class="pop" role="group" aria-label=${t("app.devicePrefs")}><${DevicePrefs} labels=${true} fields=${["theme", "language"]} /></div></details>`;
  if (s === undefined) return html`${prefs}<div class="session"><${Skeleton} variant="inline" lines=${1} /></div>`;
  if (!s) return prefs;
  const out = async () => { setBusy(true); await hubClient().signOut(); setBusy(false); setSession(null); };
  // Who is signed in heads the menu — their name and sign-in name (the foot's row says "Signed in", as the dashboard's) — then
  // Sign out. Shared-agent pointer and Administration are the sidebar's own rows, not repeated here (Argon #10).
  const items = [
    { key: "who", label: s.login && s.login !== s.displayName ? `${s.displayName} (${s.login})` : s.displayName, icon: "user", onSelect: () => navigate("/ui/hub?view=person&self=1") },
    { key: "out", label: hc("signOut"), icon: "back", onSelect: out, disabled: busy },
  ];
  return html`${prefs}<div class="session hub-session-row"><${Menu} items=${items} label=${hc("signedIn")} cls="hub-session-menu" triggerClass="side-row"
    trigger=${html`<span class="dot ok" aria-hidden="true"></span><span class="grow">${hc("signedIn")}</span><span class="meta" title=${s.displayName}>${s.displayName}</span>`} /></div>`;
}

/** The viewer's own id in a listed room: a group room's (and the assistant chat's) row says it; a direct chat's is its asker. */
const ownMemberId = (r) => typeof r?.memberId === "string" && r.memberId ? r.memberId
  : r?.kind === "direct" && typeof r.asker?.realm === "string" && typeof r.asker?.objectId === "string" ? `${r.asker.realm}/${r.asker.objectId}` : "";
const MY_AGENTS_PATH = "/ui/hub/exposures";
export const AI_APPS_PATH = `${MY_AGENTS_PATH}?section=ai-apps`;
const appConsentPage = (s, tab, view) => tab === "ask" && view === "app-consent" && s?.features?.includes("mcp-apps-v1") === true;
/** M-3190: 新聊天 is the launcher's own address (the sidebar's and the phone list's 新聊天 open it). */
const NEW_CHAT_PATH = "/ui/hub?view=new";
/**
 * Once per page load (this window): 對話 opens the most recent room or 1:1 chat, by when it last moved; back on 對話 later shows
 * the list / launcher. M-3204: by recency, never by preview text — the Hub sends a 1:1 chat without one. The one exception is the
 * Hub assistant's chat, which the Hub makes for everyone when the list is read: unused (no message yet) it is not a chat to open.
 */
const openedIn = new WeakSet();
const thisWindow = () => (typeof window !== "undefined" ? window : globalThis);
const autoOpened = () => openedIn.has(thisWindow());
const recentRoom = (rooms) => rooms.filter((r) => !r.hiddenFromList && !r.archived && r.legacy?.state !== "closed" && (!r.assistant || !!r.lastText))
  .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))[0] || null;

/**
 * The Ask tab: the chosen room; else (M-3190, Argon's chat-first review) the most recent room once per visit, and otherwise the
 * launcher — beside the sidebar's list on a wide screen; on a phone the list, or the launcher on 新聊天 or with nothing to list.
 */
function HubChats() {
  useStore(navStore);                               // ?room= changes without a new route
  const rs = useRooms();
  const s = useSession();
  useEffect(() => { linkHubChatCss(); }, []);
  const id = roomParam(), launch = viewParam() === "new";
  const target = id && rs.rooms.find(r => r.id === id);
  useLayoutEffect(() => {
    if (id && !target) return;
    if (id && id !== keepFoldedFor) revealRoom(target);
    keepFoldedFor = null;
  }, [id, !!target, s?.login]);
  const opening = !id && !launch && !autoOpened();
  // M-4398: a room's own window (hub-popout.js) — that conversation alone (the shell drops the rooms list), and the draft
  // its opener offers, taken once this page knows who is signed in.
  const pop = isHubPopout();
  // The flag follows the address (Prism on #5221): set while the window shows its room, back off when it leaves it.
  useLayoutEffect(() => { shellStore.set({ hubPopout: pop, ...(pop ? { drawer: false } : {}) }); return () => { if (pop) shellStore.set({ hubPopout: false }); }; }, [pop]);
  useEffect(() => (pop && id && s?.login
    ? receiveHubRoomDraft({ roomId: id, login: s.login, draftKey: () => (signedInAs() ? `room\n${signedInAs()}\n${id}` : null) })
    : undefined), [pop, id, s?.login]);
  // A room's own window keeps to windows: another room, a one-to-one chat and the Office open in it as windows too.
  const pathFor = (rid) => (pop ? hubPopoutPath(rid) : roomPath(rid));
  const viewPathFor = (rid, v) => (pop ? `${hubPopoutPath(rid)}${v === "office" ? "&view=office" : ""}` : roomViewPath(rid, v));
  const toRoom = (rid) => navigate(pathFor(rid));
  // The menu's window: this render's sign-in and draft key, and that sign-in still the page's when it moves the draft.
  const rendered = signedInAs();
  useLayoutEffect(() => {
    if (!rs.loaded || autoOpened()) return;
    openedIn.add(thisWindow());
    const recent = !id && !launch ? recentRoom(rs.rooms) : null;
    if (recent) { keepFoldedFor = recent.id; navigate(roomPath(recent.id), { replace: true }); }
  }, [rs.loaded, id, launch]);
  // Today's chats (the list's `legacy` item) open the room view they always had; a room of a Hub with rooms opens the
  // shared thread (M-3092 PR 2).
  const listed = id ? rs.rooms.find((r) => r.id === id) : null;
  const room = id ? (listed ? listed.legacy || listed : rs.loaded ? { id, exposureName: "", ownerName: "", features: [] } : null) : null;
  // A room of a Hub with rooms: the shared thread with the room's store, composer and members panel (hub-room-thread.js).
  // M-4170: who "me" is in this room before (or without) its read — the row's own member id (a direct chat's: its asker, the
  // key its read names as me), else this page's last read of it — so a failed first read draws my messages as mine.
  if (id && listed && !listed.legacy) {
    const renderRoom = (listed, pane) => {
      const id = listed.id;
      return html`<${HubRoomPage} key=${`${signedInAs() || ""}\n${id}`} roomId=${id} pane=${pane} draftKey=${`room\n${signedInAs() || ""}\n${id}`} listed=${listed} Thread=${HubThread} client=${hubClient()} scope=${signedInAs() || ""} meId=${ownMemberId(listed) || rememberedMeId(id) || ""}
        rooms=${rs.rooms} openRoom=${toRoom} openDirect=${(m) => openDirectChat(m, rs.rooms, pathFor)} goList=${() => (pop ? window.close() : navigate("/ui/hub"))}
        openWindow=${pop || !rendered ? null : () => openHubRoomWindow({ roomId: id, draftKey: `room\n${rendered}\n${id}`, login: s?.login, signedIn: () => signedInAs() === rendered })}
        onLeft=${() => { void refreshRooms(); if (pane.split) pane.close(); else navigate("/ui/hub"); }} onMe=${noteHubMeId} pinsOn=${roomPinsLive()} onRead=${beginRoomRead}
        view=${viewParam() === "office" ? "office" : "chat"} officeHref=${(v) => viewPathFor(id, v)} onView=${(v) => navigate(viewPathFor(id, v))} />`;
    };
    return html`<${HubChatSplit} key=${rendered} primary=${listed} rooms=${rs.rooms} enabled=${!!rendered && !pop && viewParam() !== "office"}
      go=${toRoom} renderRoom=${renderRoom} />`;
  }
  if (id && room) return html`<${HubRoomView} key=${`${signedInAs() || ""}\n${id}`} room=${room} />`;   // M-4394: one sign-in's view (its draft)
  if (id) return html`<${HubRoomLoading} error=${rs.error} />`;
  if (opening && (!rs.loaded || recentRoom(rs.rooms))) return html`<${PanelHeader} title=${hc("chats")} /><div class="hub-home"><div class="hub-home-pick center"><${Skeleton} variant="rows" lines=${4} /></div></div>`;
  // On a phone the launcher takes the page on 新聊天 and when there is nothing to list; otherwise the list does.
  const emptyList = rs.rooms.every(r => r.hiddenFromList);
  const alone = launch || (rs.loaded && !rs.error && emptyList);
  return html`<${PanelHeader} title=${launch ? hc("newChat") : hc("chats")}><span class="hub-head-tools"><${InstallAppButton} /></span></${PanelHeader}>
  ${/* M-3137 (versions spec §2.3): the signed-in person whose own Fleet is behind is told here, once per sign-in. */ ""}
  <${OlderFleetBanner} client=${hubClient()} signIn=${s?.csrf || ""} />
  <div class=${`hub-home${alone ? " is-launch" : ""}`}>
    <div class="hub-home-list"><${HubHomeList} /></div>
    <div class="hub-home-pick hub-home-launch">${rs.error && emptyList ? html`<${ErrorState} message=${rs.error} onRetry=${refreshRooms} />` : html`<${ChatLauncher} />`}</div>
  </div>`;
}

/**
 * M-3190: the launcher — one centred column, 「今天想找哪位 Agent？」, one row per agent this person can talk to: shared with them
 * (one-to-one), the Hub's own (the assistant's chat) and the agents in their rooms (the five most recent rooms, read from each
 * room's members); a row opens (or reopens) its chat or room. With no agent shared directly, a compact card says the next step.
 * On a Hub with group permissions the welcome's frame adds its notes and the Fleet status line (hub-welcome.js).
 */
/** M-4052 (Prism on #4687): "View my rooms" goes to the room list — a phone's own page, but on a wide screen the home route
 *  is this launcher again and the list is the sidebar's. So after the route settles, focus my newest room's row where the
 *  person can see it: the phone's home list first, else the sidebar (a closed drawer is hidden, not gone: visibility counts;
 *  a drawer is opened, and a sidebar filter that hides the room is cleared), so the action always lands on a room. */
export function focusMyRooms(roomId, tries = 8) {
  if (!roomId) return;
  const shown = (el) => {
    if (!el) return false;
    if (typeof el.checkVisibility === "function") return el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true });
    if (typeof el.getClientRects === "function" && !el.getClientRects().length) return false;
    return typeof getComputedStyle !== "function" || getComputedStyle(el).visibility !== "hidden";
  };
  const rowIn = (scope) => [...document.querySelectorAll(`${scope} .hub-rooms > [data-room] > a`)]
    .find((a) => a.parentElement.getAttribute("data-room") === roomId && shown(a));
  let opened = false, cleared = false;   // each once; the sidebar may only draw after the drawer opens, so clearing is retried
  const step = (left) => setTimeout(() => {
    const row = rowIn(".hub-home-list") || rowIn(".hub-side-rooms");
    if (row) {
      row.classList?.add("hub-landed");   // seen, not only focused (no :focus-visible after a pointer click)
      row.addEventListener?.("blur", () => row.classList?.remove("hub-landed"), { once: true });
      row.focus({ focusVisible: true }); row.scrollIntoView?.({ block: "nearest" }); return;
    }
    const open = document.getElementById("sbOpen");
    const homeList = [...document.querySelectorAll(".hub-home-list .hub-rooms > [data-room] > a")].some(shown);
    if (!opened && !homeList && shown(open) && open.tagName === "BUTTON") { opened = true; open.click(); }   // no list on the page: open the drawer
    if (!cleared) {
      // The sidebar's filter (its own Clear button), or the older list's search box.
      const clear = [...document.querySelectorAll(".v-filter-box .v-filter-clear")].find(shown);
      const filter = [...document.querySelectorAll(".hub-search input")].find((x) => x.value && shown(x));
      if (clear) { cleared = true; clear.click(); }
      if (filter) { cleared = true; filter.value = ""; filter.dispatchEvent(new Event("input", { bubbles: true })); }
    }
    if (left > 0) step(left - 1);
  }, 40);
  step(tries);
}
function ChatLauncher() {
  const s = useSession(), rs = useRooms();
  const [cat, reloadCat] = useRead(() => hubClient().catalog(), roomsPollMs());
  // M-3567: a grant given while the page was away (a Team's, a person's) is listed on return, with no reload.
  useOnReturn(() => reloadCat());
  const [inRooms, setInRooms] = useState([]);
  const [q, setQ] = useState(""), [busy, setBusy] = useState(false), [msg, setMsg] = useState(null), [newRoom, setNewRoom] = useState(false);
  const groups = rs.rooms.filter((r) => r.kind === "group" && !r.archived).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)).slice(0, 5);
  const groupKey = groups.map((r) => r.id).join(",");
  useEffect(() => {
    let live = true;
    if (typeof hubClient().room !== "function") return undefined;
    Promise.all(groups.map((r) => hubClient().room(r.id).then((d) => (d && Array.isArray(d.members) ? d.members : [])
      .filter((m) => m && m.kind === "agent" && !m.mine).map((m) => ({ key: `room:${r.id}:${m.id}`, name: m.name || "", sub: [m.intro,hc("launchInRoom", r.name)].filter(Boolean).join(" · "), href: roomPath(r.id) })), () => [])))
      .then((all) => { if (live) setInRooms(all.flat()); });
    return () => { live = false; };
  }, [groupKey]);
  const removedEmpty = rs.loaded && (rs.hasRemovedChat || rs.rooms.some(r => r.hiddenFromList))
    && rs.rooms.every(r => r.hiddenFromList);
  const askable = directChatChoices(cat);
  const emptyCatalog = cat && !cat.error && !askable.length;
  const open = async (it) => {
    if (busy) return;
    setBusy(true); setMsg(null);
    const r = await hubClient().openRoom(it.exposure.id, it.grant?.id);
    setBusy(false);
    if (!r.ok) { setMsg(errText(r)); return; }
    await refreshRoomsAfterWrite(); navigate(roomPath(r.room.id));
  };
  const chats = rs.rooms.filter((r) => r.kind !== "group" && !r.archived);
  const shownIn = new Set(chats.map((r) => (r.legacy || r.agent || {}).exposureId).filter(Boolean));
  const rows = [
    ...chats.map((r) => ({ key: r.id, name: r.assistant ? hroom("hubAssistant") : r.name, sub: r.assistant ? hi("assistant") : [r.agent?.intro,r.agent?.owner?.name ? hc("launchOwner", r.agent.owner.name) : ""].filter(Boolean).join(" · "),
      href: roomPath(r.id), hiddenAssistant: r.assistant && r.hiddenFromList, online: r.assistant ? (r.presence || "idle") !== "unavailable" : r.agent?.presence === "online" })),
    ...askable.filter((it) => !shownIn.has(it.exposure.id)).map((it) => ({ key: it.exposure.id, name: it.exposure.displayName, sub: [it.exposure.intro,it.exposure.answerOnly ? hp("answerOnlyAsker") : hc("launchOwner", it.ownerName || "—")].filter(Boolean).join(" · "), ask: it })),
    ...inRooms,
  ];
  const needle = q.trim().toLowerCase();
  const shown = rows.filter((r) => !needle || `${r.name} ${r.sub}`.toLowerCase().includes(needle));
  const go = async (e, r) => {
    if (r.hiddenAssistant) {
      e.preventDefault();
      const result = await hubClient().updateRoom(r.key, { assistantChatHidden: false });
      if (!result.ok) { setMsg(errText(result)); return; }
      await refreshRoomsAfterWrite(); navigate(r.href); return;
    }
    if (r.ask) { e.preventDefault(); void open(r.ask); return; } if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate(r.href); };
  const roomActions = html`${groups.length ? html`<a class="btn btn-primary hub-launch-pill" data-launch="my-rooms" href="/ui/hub" onClick=${(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate("/ui/hub"); focusMyRooms(groups[0]?.id); }}><${Icon} name="room" size=${16} />${hc("launchMyRooms")}</a>` : null}
    ${roomsLive() && rs.me?.canCreateRooms ? html`<button type="button" class=${`btn${groups.length ? "" : " btn-primary"} hub-launch-pill`} onClick=${() => setNewRoom(true)}><${Icon} name="room" size=${16} />${hc("launchNewRoom")}</button>` : null}`;
  const emptyState = removedEmpty || emptyCatalog ? html`<section class="hub-launch-empty" data-launch=${removedEmpty ? "removed" : "none-shared"}>
      ${removedEmpty ? html`<p>${closedChatText("removed")}</p>` : html`<strong><${Icon} name="chat" size=${18} />${hc("launchNone")}</strong>
        <p>${hc(groups.length ? "launchNoneHintRooms" : "launchNoneHint")}</p>`}
      <div class="hub-launch-actions">${roomActions}</div></section>` : null;
  const list = html`<h2 class="hub-launch-title">${hc("launchTitle")}</h2>
    ${rows.length > 8 ? html`<label class="field hub-launch-filter"><span class="sr-only">${hc("launchFilter")}</span><input type="search" placeholder=${hc("launchFilter")} value=${q} onInput=${(e) => setQ(e.target.value)} /></label>` : null}
    ${!cat || !rs.loaded ? html`<${Skeleton} variant="rows" lines=${3} />` : html`<div class="hub-launch-rows" role="list">${shown.map((r) => html`<a key=${r.key} role="listitem" class="hub-launch-row"
        href=${r.href || NEW_CHAT_PATH} aria-disabled=${r.ask && busy ? "true" : undefined} onClick=${(e) => go(e, r)}>
        <span class="hub-launch-av"><${Avatar} name=${r.name} />${r.online ? html`<span class="dot ok" aria-hidden="true"></span>` : null}</span>
        <span class="hub-launch-text"><strong>${r.name}</strong><small>${r.sub}</small></span><span class="hub-launch-go" aria-hidden="true">${hc("launchGo")}</span></a>`)}</div>
      ${rows.length && !shown.length ? html`<p class="note">${hc("launchNoMatch")}</p>` : null}`}
    ${cat && cat.error ? html`<${ErrorState} message=${cat.error} onRetry=${reloadCat} />` : null}
    ${msg ? html`<p class="err" role="alert">${msg}</p>` : null}
    ${newRoom ? html`<${LazyRoomPart} load=${() => import("./hub-room-new.js")} name="NewRoomDialog" props=${{ client: hubClient(), assistant: !!rs.me?.assistant, purposeSupported: roomPurposeLive(),
      onClose: () => setNewRoom(false), onOpenRoom: (rid) => { setNewRoom(false); void refreshRooms(); navigate(roomPath(rid)); } }} />` : null}`;
  const standaloneRoomActions = groups.length || (roomsLive() && rs.me?.canCreateRooms)
    ? html`<div class="hub-launch-actions">${roomActions}</div>` : null;
  const children = html`${list}${emptyState}`;
  return html`<div class="hub-launch">${groupPolicyOn(s, hubClient())
    ? html`<${LazyGroups} pick=${(m) => m.ChatLauncherFrame || (({ children }) => children)} props=${{ admin: s.admin === true, features: s.features, children, rows: list, emptyState, roomActions: removedEmpty ? emptyState : standaloneRoomActions, pollMs: ROOMS_MS, pausedLine: t("hubRoomsPaused.line") }} />` : children}</div>`;
}

const RAIL_KEY = "agend_hub_context";
const railOpen = () => { try { return localStorage.getItem(RAIL_KEY) !== "0"; } catch { return true; } };
const setRailPref = (open) => { try { localStorage.setItem(RAIL_KEY, open ? "1" : "0"); } catch { /* not remembered */ } };
const wideQuery = () => (typeof matchMedia === "function" ? matchMedia("(min-width: 1100px)") : null);
function useWide() {
  const [wide, setWide] = useState(() => !!wideQuery()?.matches);
  useEffect(() => { const q = wideQuery(); if (!q) return undefined; const on = () => setWide(!!q.matches); q.addEventListener?.("change", on); return () => q.removeEventListener?.("change", on); }, []);
  return wide;
}
/** The same room frame while its metadata is unknown: reserve the saved context rail and header width. */
function HubRoomLoading({ error } = {}) {
  const wide = useWide(), [rail, setRail] = useState(railOpen);
  const showRail = wide && rail;
  return html`<div class=${`hub-chat${showRail ? " with-rail" : ""}`}>
    <section class="hub-chat-main"><header class="hub-chat-head"><${Skeleton} variant="inline" lines=${1} /></header>
      <div class="scroller hub-scroller hub-room-loading">${error ? html`<${ErrorState} message=${error} onRetry=${refreshRooms} />` : html`<${Skeleton} variant="rows" lines=${6} />`}</div>
    </section>
    ${showRail ? html`<${RailFrame} trust="hub-context" label=${hc("infoLabel")} title=${hc("info")} closeLabel=${hc("hideInfo")}
      onClose=${() => { setRail(false); setRailPref(false); }}><${Skeleton} variant="rows" lines=${4} /></${RailFrame}>` : null}
  </div>`;
}
/** The thread's words are the fleet chat's; its delivery marks say the Hub's stages. */
const threadT = (key, ...a) => (key.startsWith("chat.tick_") ? hc(key.slice(5), ...a) : t(key, ...a));
const REASONS = { "share-needs-reshare": "reason_reshare", expired: "reason_expired", revoked: "reason_revoked", frozen: "reason_frozen", withdrawn: "reason_withdrawn" };
export function reasonText(code, stage, agent) {
  if (code === "sharing-policy-wait") return hroom("policyWaiting");
  if (code === "sharing-owner-decision") return hroom("ownerDecisionWaiting");
  if (code === "sharing-policy-expired") return hroom("policyExpired");
  if (code === "direct-reopened") return regrantText("reopened");
  if (code === "access-ended") return regrantText("ended");
  if (code === "finished-without-answer") return hc("finishedNoReply", agent || "");
  return stage === "uncertain" ? hc("uncertain") : hc("notAnswered", hc(REASONS[code] || "reason_unknown"));
}
async function copyText(text) { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } }

/** One room: its header, the thread, what blocks asking, the working line and the composer; the panel beside it. */
function HubRoomView({ room: given }) {
  const s = useSession();
  const wide = useWide();
  const store = useMemo(() => createHubChatStore(given, { me: (s && s.displayName) || "", reason: reasonText, progress: agent=>hc("deliveredNextTurn",agent) }), [given.id]);
  useEffect(() => () => store.stop(), [store]);
  const [, tick] = useState(0);
  useEffect(() => {
    // The list's "waiting" follows this room: read again when a question starts or stops waiting here.
    let was = null;
    const update = () => {
      tick((n) => n + 1);
      const waiting = store.entries().some((e) => ["queued", "delivered", "consumed"].includes(e.receipt && e.receipt.stage));
      if (was !== null && waiting !== was) {
        // The row says so at once; the list is read again behind it.
        roomsStore.set((rs) => ({ ...rs, rooms: rs.rooms.map((r) => (r.id === given.id ? (r.legacy ? { ...r, legacy: { ...r.legacy, waiting } } : { ...r, waiting }) : r)) }));
        void refreshRooms();
      }
      was = waiting;
    };
    const off = store.subscribe(update); update();
    return off;
  }, [store]);
  // The store's room starts as the list's and is the server's latest after each read (its quota included or withdrawn).
  const room = store.room();
  const [rail, setRail] = useState(railOpen);
  const [sheet, setSheet] = useState(false);
  // M-4394: the question typed here stays for the page's life when another chat is opened (the Fleet chat's drafts).
  const draftKey = `ask\n${signedInAs() || ""}\n${given.id}`;
  const [draft, setDraft] = useState(() => hubComposer.hubDraft?.(draftKey)?.text || "");
  useLayoutEffect(() => { hubComposer.keepHubDraft?.(draftKey, { text: draft }); }, [draftKey, draft]);   // as drawn: see RoomComposer
  // #5146 review: a refused question put back while this view is the chat's (restoreHubDraft's fence decides).
  useLayoutEffect(() => hubComposer.watchHubDraft?.(draftKey, (d) => setDraft(d.text || "")), [draftKey]);
  // S-353: the box as it is now, for a refusal that lands after the person typed something new (see send).
  const draftRef = useRef(""); draftRef.current = draft;
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState(null);
  // #3226 D: files chosen for the next question (uploaded at once; Send names the uploaded ids).
  const [files, setFilesState] = useState([]);
  const filesRef = useRef([]);
  // M-4381 PR2 (#5160): the page's reload check sees these files (attached or uploading) — no quiet reload, and Reload asks.
  const setFiles = (next) => { filesRef.current = next; setFilesState(next); holdFiles(filesRef, next); };
  useEffect(() => () => holdFiles(filesRef, 0), []);
  // Uploads still queued when the room is left are not started.
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const input = useRef(null);
  useEffect(() => { setTitle(room.exposureName || hw("askTitle")); }, [room.exposureName]);
  // #3226 E: the side panel for this room's HTML pages (the fleet's panel). Its "Reply about this page" / Point at it
  // lines go into this composer; leaving the room closes it.
  const split = useRef(null), threadRef = useRef(null);
  const panelKey = roomPanelKey(given.id);
  const [panelOpen, setPanelOpen] = useState(() => panelOpenFor(panelKey));
  useEffect(() => { bootHubPreview(); }, []);
  useEffect(() => {
    setPanelOpen(panelOpenFor(panelKey));
    const off = panelStore.subscribe(() => setPanelOpen(panelOpenFor(panelKey)));
    const release = bindRoomFeedback({
      panelKey,
      sharePage: roomPreviewSharing(hubClient(), given.id, "direct", s?.features?.includes("preview-shares-v1")),
      findMsg: (key) => store.messages().find((x) => msgKey(x) === key) || null,
      addLine: (line) => setDraft((d) => draftWithLine(d, line)),
      focus: () => {
        const el = input.current; if (!el) return;
        el.focus();
        setTimeout(() => { try { const n = el.value.length; el.setSelectionRange(n, n); } catch { /* not a text field */ } }, 0);
      },
    });
    return () => { off(); release(); };
  }, [store]);
  const closed = store.closed() || room.state === "closed";
  const denied = store.accessDenied?.() === true;
  useEffect(() => {
    if (!denied) setMsg(current => current === errText({ code: "denied" }) ? null : current);
  }, [denied]);
  const paused = !closed && room.exposureState === "paused";
  const frozen = !closed && (room.exposureState === "frozen" || paused);
  const working = store.working();
  const name = room.exposureName || "";
  const client = hubClient();
  const pageFiles = pageCarriesFiles(client, store);
  const takesFiles = pageFiles && roomTakesFiles(room) && !closed && !frozen && !denied;
  const uploading = files.some((f) => f.state === "uploading");
  // M-4144: files ready to go may be the question alone (an image with no words), as in a room and the Fleet chat.
  const ready = files.some((f) => f.state === "ready");
  const send = async () => {
    const q = draft.trim();
    if ((!q && !filesRef.current.some((f) => f.state === "ready")) || sending || closed || frozen || denied) return;
    if (uploading) { setMsg(hf("waitUpload")); return; }
    // Chosen files are never dropped quietly: while the room can't take them, the question waits (or they are removed).
    const chosen = filesRef.current.filter((f) => f.state === "ready");
    if (chosen.length && !takesFiles) { setMsg(hf("held")); return; }
    setSending(true); setMsg(null);
    // S-353 (as the Fleet chat, chat-store.js, and a room's composer, M-3951): the box empties at once, so what is typed while
    // the question is on its way stays; a refusal puts the question back unless something new was typed meanwhile.
    const was = draft; setDraft(""); draftRef.current = "";
    // M-4394 (#5146 review): the chat's draft is empty from this send on, whether or not this view is still here when the
    // answer comes; a refusal puts it back unless something newer was typed for the chat since, or the session ended.
    hubComposer.keepHubDraft?.(draftKey, null);
    const since = hubComposer.hubDraftVersion?.(draftKey), epoch = hubComposer.hubDraftEpoch?.();
    // Prism (#4811): `shown` keeps the sent files on the question's own row until the history read brings it back.
    // M-4381 PR2 (#5160 review): the text is in no draft until this is answered — a reload waits for it.
    const sendHold = {};
    holdSend(sendHold, true);
    let r;
    try { r = await store.send(q, chosen.length ? { files: chosen.map((f) => f.id), shown: chosen.map(({ id, name, size, mime, url }) => ({ id, name, size, mime, url })) } : {}); }
    finally {
      // An older composer module has no send token to release.
      queueMicrotask(() => { hubComposer.finishHubDraftSend?.(draftKey, since); holdSend(sendHold, false); });
    }
    setSending(false);
    if (!r.ok) {
      if (hubComposer.restoreHubDraft) hubComposer.restoreHubDraft(draftKey, { text: was }, since, epoch);
      else if (!draftRef.current) setDraft(was); // Pre-draft-store tab: keep any newer text in this box.
      setMsg(r.code === "sharing-paused" ? null : errText(r));
      return;
    }
    // Only the files this question carried; ones chosen while it was on its way stay for the next.
    const sent = new Set(chosen.map((f) => f.key));
    setFiles(filesRef.current.filter((f) => !sent.has(f.key))); refreshRooms();
  };
  // M-3311: a paste (#4151 review: this composer's was empty) and a drop attach as the Fleet chat's — `left` and `notice` for them.
  const attach = takesFiles ? { title: hf("attach"), left: () => MAX_FILES - filesRef.current.length, notice: (text) => { if (alive.current) toast(text); },
    onFiles: async (list) => {
      setMsg(null);
      const refused = await uploadChosen(client, room.id, list, { current: () => filesRef.current, set: setFiles, alive: () => alive.current });
      if (!alive.current) return refused;
      if (refused.length) setMsg(refused.join(" "));
      return refused;
    } } : null;
  const mainRef = useRef(null);
  useFileDrop(mainRef, attach);
  // M-3311 (2): 「引用」 on a selected passage goes into this question's box (the thread reads it at selection time; the box is
  // there only while the conversation is open).
  const askExtra = useMemo(() => ({ quote: { field: () => input.current } }), []);
  const onKeyDown = (e) => { if (globalThis.AgendChatRender?.composerKey(e, { touch: touchScreen() }) === "send") { e.preventDefault(); send(); } };
  const toggleInfo = () => {
    if (!wide) { setSheet(true); return; }
    // The panel is where the rail was: the info button puts the rail back (and closes the page).
    if (panelOpen) { closePanel(); setRail(true); setRailPref(true); return; }
    setRail((v) => { setRailPref(!v); return !v; });
  };
  const tag = closed ? html`<span class="tag danger">${hc("tagClosed")}</span>` : frozen ? html`<span class="tag warn">${paused ? t("hubSharing.paused") : hc("tagFrozen")}</span>`
    : denied ? html`<span class="tag warn">${ha("tag")}</span>` : html`<${QuotaChip} room=${room} fallback=${html`<span class="tag ok">${hc("tagCanAsk")}</span>`} />`;
  const back = !wide ? html`<a class="icon-btn hub-back" href="/ui/hub" aria-label=${hc("back")} title=${hc("back")}><${Icon} name="back" /></a>` : null;
  const info = html`<${HubRoomInfo} room=${room} closed=${closed} denied=${denied} />`;
  // The panel takes the info rail's place while it shows a page (the rail's button brings the rail back).
  const showRail = wide && rail && !panelOpen;
  return html`<div class=${`hub-chat${showRail ? " with-rail" : ""}`} ref=${split}>
    <section class="hub-chat-main" aria-label=${name} ref=${mainRef}>
      ${attach ? html`<${DropOverlay} />` : null}
      <header class=${`hub-chat-head${room.answerOnly?" hub-answer-only-head":""}`} data-trust="panel-content">${back}<${Avatar} name=${name} size="sm" />
        <span class="hub-chat-title"><strong>${name}</strong><span class=${`s${room.answerOnly?" hub-answer-only-note":""}`}>${room.answerOnly?hp("answerOnlyAsker"):room.ownerName ? hc("answersFor", room.ownerName) : ""}</span>${room.intro?html`<span class="s hub-agent-intro-line">${room.intro}</span>`:null}</span>
        ${tag}
        <button type="button" class="icon-btn" aria-pressed=${wide ? String(showRail) : undefined} aria-label=${hc("showInfo")} title=${hc("showInfo")} onClick=${toggleInfo}><${Icon} name="info" /></button>
        <span class="hub-head-tools"><${TextSizeButton} /></span>
      </header>
      <${HubThread} store=${store} name=${name} panelKey=${panelKey} threadRef=${threadRef} extra=${askExtra} />
      <div class="dock hub-dock" data-trust="composer"><div class="dock-col">
        ${closed ? html`<p class="hub-banner danger" role="status">${closedChatText("closed")}</p>` : null}
        ${frozen ? html`<p class="hub-banner warn" role="status">${paused ? t("hubSharing.pausedChat", name) : hc("frozen", name)}</p>` : null}
        ${!closed ? html`<${QuotaBanner} room=${room} />` : null}
        ${denied && !closed ? html`<div class="hub-banner warn" role="status">${ha("refused")}<div class="n-actions"><button type="button" class="btn btn-sm" onClick=${() => store.refresh()}>${ha("check")}</button></div></div>` : null}
        ${working ? html`<${HubWorkBar} name=${name} since=${working.since} />` : null}
        ${!closed && !frozen && !denied && !takesFiles ? html`<p class="note hub-files-off" role="status">${hf(pageFiles ? "off" : "reload")}</p>` : null}
        ${msg ? html`<p class="err" role="alert">${msg}</p>` : null}
        ${closed ? null : html`<div class="composer-box"><${PendingFiles} files=${files} onRemove=${(key) => setFiles(filesRef.current.filter((f) => f.key !== key))}
          onAsText=${(key) => { const f = filesRef.current.find((x) => x.key === key); if (!f) return; setFiles(filesRef.current.filter((x) => x.key !== key)); putBackText(input.current, f.text); input.current?.focus(); }}
          formatSize=${(n) => (globalThis.AgendChatRender?.formatSize ? globalThis.AgendChatRender.formatSize(n) : `${n} B`)} />
          <${ComposerInput} inputRef=${input} value=${draft} placeholder=${hc("composer", name)} onValue=${setDraft}
          onKeyDown=${onKeyDown} onPaste=${(e) => { if (!frozen && !denied) pasteToAttach(e, attach); }} attach=${attach}
          stop=${{ hidden: true, disabled: true, title: hc("stop"), label: hc("stop"), onClick: () => {} }}
          send=${{ hidden: false, disabled: (!draft.trim() && !ready) || sending || frozen || denied || uploading, label: hc("send"), onClick: send }} /></div>`}
        ${closed ? null : html`<div class="composer-row hub-hints"><span class="hint hub-enter-hint">${t(touchScreen() ? "chat.nativeComposerHintTouch" : "chat.nativeComposerHint")}</span><span class="hint hub-identity">${hw("roomNote")}</span></div>`}
      </div></div>
    </section>
    <${PreviewPanel} name=${panelKey} split=${split} msgs=${() => store.messages()} subscribe=${(fn) => store.subscribe(() => fn(panelKey, "msgs"))}
      keyOf=${msgKey} reveal=${(k) => threadRef.current && threadRef.current.reveal(k)} download=${downloadHtml} allow=${(commit) => setHubPreviewOptIn(true, commit)} />
    ${showRail ? html`<${RailFrame} trust="hub-context" label=${hc("infoLabel")} title=${hc("info")} closeLabel=${hc("hideInfo")}
      onClose=${() => { setRail(false); setRailPref(false); }}>${info}</${RailFrame}>` : null}
    ${!wide && sheet ? html`<${Dialog} title=${hc("info")} label=${hc("infoLabel")} onClose=${() => setSheet(false)}><div class="hub-rail-sheet">${info}</div></${Dialog}>` : null}
  </div>`;
}

function HubWorkBar({ name, since }) {
  const [, tick] = useState(0);
  useEffect(() => { const h = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(h); }, []);
  const R = globalThis.AgendChatRender;
  return html`<${WorkBarView} kind="working" label=${hc("working", name)} elapsed=${R && since ? R.formatElapsed(Math.max(0, Date.now() - since)) : ""} elapsedTitle=${hc("elapsed")} />`;
}

// M-4394: code wrap — this browser's choice (agend_code_wrap, the Fleet chat's own key: one choice per browser), held here
// so every Hub thread on the page follows it at once. A Hub module: no import from the Fleet chat.
// The choice as it is now lives on the page too (Symbol.for("agend.codeWrap.on"), the Fleet chat's own): storage is what a
// reload starts from, and a browser that refuses to store it still turns it over on each press (#5146 review).
const WRAP_ON = Symbol.for("agend.codeWrap.on");
const storedCodeWrap = () => {
  if (typeof globalThis[WRAP_ON] === "boolean") return globalThis[WRAP_ON];
  try { return localStorage.getItem("agend_code_wrap") === "1"; } catch { return false; }
};
// #5146 review: read from storage each time (a thread drawn, Wrap pressed), and a change goes to the page's one set of
// listeners (Symbol.for("agend.codeWrap"), the Fleet chat's too, with no import either way): either side follows the other.
const codeWrapListeners = () => (globalThis[Symbol.for("agend.codeWrap")] ??= new Set());
export function toggleHubCodeWrap() {
  const on = !storedCodeWrap();
  globalThis[WRAP_ON] = on;
  try { localStorage.setItem("agend_code_wrap", on ? "1" : "0"); } catch { /* this page only */ }
  for (const fn of [...codeWrapListeners()]) { try { fn(on); } catch { /* one listener's error stops no other */ } }
}

/** The thread: the fleet chat's own (createThread), fed by the room's store. */
function HubThread({ store, name, panelKey, threadRef, extra = null, emptyView = null }) {
  const scroller = useRef(null), host = useRef(null);
  const [jump, setJump] = useState({ show: false, unseen: 0 });
  const [empty, setEmpty] = useState(false);
  const th = useRef(null);
  const loaded = typeof store.loaded === "function" ? store.loaded() : true;
  useLayoutEffect(() => {
    const doc = host.current.ownerDocument;
    const list = doc.createElement("div");
    list.className = "thread"; list.classList.toggle("wrap-code", storedCodeWrap()); list.setAttribute("role", "log"); list.setAttribute("aria-live", "off"); list.setAttribute("aria-label", name);
    const thread = createThread(list, doc.createElement("div"), {
      t: threadT, tf: threadT, isUser: (x) => x.role === "user", onJump: setJump, onEmpty: setEmpty, canReply: () => false,
      // #3226 E: an HTML page opens in the room's side panel, at the Hub's own preview address (hub-preview.js).
      setPreviewOptIn: setHubPreviewOptIn, copyText, download: downloadHtml, toggleWrap: toggleHubCodeWrap, codeWrap: storedCodeWrap, notice: (text) => toast(text, false),
      panel: roomPanelOpts(panelKey),
      clickReplyButton: (id, index) => { void store.clickButton(id, index).then((r) => {
        if (!r.ok && r.code !== "busy" && r.code !== "stopped") {
          const key = hubButtonActions.hubButtonFailureKey?.(r.code);
          toast(key ? newer(key, [], () => errText(r)) : errText(r), false);
          store.refresh();
        }
      }); },
      replyButtonBusy: (id) => store.busy(id), pollMine: (id) => store.mine(id), serverNow: () => Date.now(),
      retryOutgoing: () => {}, deleteOutgoing: () => {}, putBackOutgoing: () => {}, startReply: () => {}, findQuoted: () => null,
      emojis: () => false, mentions: () => null,
      // M-3092: a room of a Hub with rooms (hub-room-thread.js) says whose messages are mine, and replies and quotes.
      ...(extra || {}),
    });
    th.current = thread;
    if (threadRef) threadRef.current = thread;
    host.current.append(list);
    thread.attach(scroller.current);
    thread.render(store.messages());
    const sc = scroller.current;
    // The next `before=` page when the reader is at the top, or when the held messages do not fill the view. createThread
    // already grows through what is held; a tall room at the bottom must not fetch the whole history on open.
    let paging = true;
    const maybeOlder = () => {
      if (!paging || !sc || typeof store.older !== "function" || !store.more?.()) return;
      const high = sc.scrollHeight, view = sc.clientHeight;
      if (high > view && sc.scrollTop >= 96) return;
      void store.older();
    };
    // Keep the live region outside the redrawn log. Separate additions let the same author speak twice.
    const announcements = doc.createElement("div");
    announcements.className = "sr-only hub-announcements";
    announcements.setAttribute("role", "status");
    announcements.setAttribute("aria-live", "polite");
    announcements.setAttribute("aria-atomic", "false");
    announcements.setAttribute("aria-relevant", "additions");
    host.current.append(announcements);
    let clearAnnouncements;
    const off = store.subscribe((incoming, arrivals) => {
      thread.render(store.messages()); maybeOlder();
      for (const row of arrivals || []) thread.enter?.(row);
      for (const { sender, reply } of incoming || []) {
        const line = doc.createElement("div");
        line.textContent = reply ? t("chat.a11yReplied", sender || name) : hc("incoming", sender);
        announcements.append(line);
        if (announcements.childElementCount > 20) announcements.firstElementChild.remove();
        clearTimeout(clearAnnouncements);
        clearAnnouncements = setTimeout(() => { announcements.textContent = ""; }, 10000);
      }
    });
    // M-4394: Wrap on any code block wraps this thread's code (and every other Hub thread's), as the Fleet chat does.
    const onWrap = (on) => { list.classList.toggle("wrap-code", !!on); thread.syncWrap?.(!!on); };
    const wrapSet = codeWrapListeners(); wrapSet.add(onWrap);
    requestAnimationFrame(() => requestAnimationFrame(maybeOlder));
    // A card shows whether this browser allows previews and whether the panel has its page.
    const P = globalThis.AgendPreview;
    const offOpt = P && typeof P.onChange === "function" ? P.onChange(() => thread.refreshCards()) : () => {};
    const offPanel = panelStore.subscribe(() => thread.refreshCards());
    const onScroll = () => { thread.onScroll(); maybeOlder(); };
    sc.addEventListener("scroll", onScroll, { passive: true });
    list.addEventListener("click", thread.onClick);
    // S-152 (M-3117): the Fleet chat's message menu — right-click, a phone's long press (where the hover strip is hidden),
    // swipe left to reply, R on a focused message. Reply where this page may reply (a room), Copy text everywhere; no Copy
    // link (a Hub message has no address). React (the picker) when the page gives extra.react (M-3127).
    const ex = extra || {};
    const offActions = installMessageActions(list, {
      t: threadT, messageOf: thread.messageOf, rove: thread.rove, copyText, notice: (text, ok = true) => toast(text, ok),
      canReply: (x) => (typeof ex.canReply === "function" ? ex.canReply(x) !== false : false) && typeof ex.startReply === "function",
      reply: (x) => ex.startReply?.(x),
      // React opens the thread's picker for that message (extra.react is the thread's own add/remove call, with an emoji).
      ...(typeof ex.react === "function" ? { react: (x) => thread.pickReaction?.(msgKey(x)), canReact: (x) => !!x.roomMessage && ex.canReact?.(x) !== false, reactLabel: ex.reactLabel } : {}),
      // M-3311 (3): Copy link where the page gives a message an address (a room: extra.linkOf).
      ...(typeof ex.linkOf === "function" ? { linkOf: (x) => ex.linkOf(x) } : {}),
      // M-3340: Pin / Unpin where the page keeps pins (a room of a Hub with room-pins-v1: extra.pin), mine only.
      ...(typeof ex.pin === "function" ? { pin: (x) => ex.pin(x), pinned: (x) => ex.pinned?.(x) === true, canPin: (x) => ex.canPin?.(x) !== false } : {}),
      ...(typeof ex.deleteMessage === "function" ? { deleteMessage: ex.deleteMessage, canDelete: ex.canDelete, deleteLabel: ex.deleteLabel } : {}),
      // M-4522: 「撤回這個問題」 on a question of mine that still waits (a Hub room or one-to-one chat: extra.withdraw).
      ...(typeof ex.withdraw === "function" ? { withdraw: (x) => ex.withdraw(x), canWithdraw: (x) => ex.canWithdraw?.(x) === true, withdrawLabel: ex.withdrawLabel } : {}),
    });
    // M-3311 (2): the Fleet chat's 「引用」 — a passage selected in one message goes into this conversation's composer as a quote
    // at the caret (chat-quote.js; panel-chat.js's own install), through the box's typing path. `extra.quote.field()`: the box.
    const q = ex.quote;
    const phone = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    const offQuote = q ? installQuoteSelection(list, {
      field: () => q.field(), canQuote: () => !!q.field() && q.can?.() !== false, phone,
      composerBox: () => q.field()?.closest?.(".composer-box") || null, threadBox: () => sc,
      insert: (text) => {
        const field = q.field(); if (!field) return;
        const value = field.value || "";
        // The caret where the person left it in the box (kept when it lost the focus); never touched: the end.
        const caret = field.dataset.touched === "1" ? composerCaret(field, value) : value.length;
        const r = insertQuote(value, caret, text); if (!r) return;
        const set = typeof HTMLTextAreaElement === "function" ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set : null;
        if (set) set.call(field, r.value); else field.value = r.value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        // After the box redraws: the caret after the quote, in view. A phone keeps its keyboard down.
        setTimeout(() => {
          if (q.field() !== field) return;
          field.dataset.touched = "1";
          try { field.setSelectionRange(r.caret, r.caret); } catch { /* not a text field */ }
          if (!phone()) field.focus();
          showCaret(field, r.caret);
        }, 0);
      },
    }) : () => {};
    // M-3326: the Fleet chat's table cell selection (a desk; chat-table-select.js), in every Hub conversation.
    const offCells = installTableSelection(list, { phone });
    return () => {
      offActions(); offQuote(); offCells();
      paging = false;
      off(); offOpt(); offPanel(); wrapSet.delete(onWrap); sc.removeEventListener("scroll", onScroll); list.removeEventListener("click", thread.onClick);
      clearTimeout(clearAnnouncements); announcements.remove();
      thread.dispose(true); list.remove(); th.current = null; if (threadRef && threadRef.current === thread) threadRef.current = null;
    };
  }, [store]);
  // M-3493: the Fleet chat's 最新 (M-3492): it fades out JUMP_IDLE_MS after the last scroll (shared/jump-idle.js).
  const jumpIdle = useJumpIdle(scroller, jump.show, store);
  return html`<div class="scroller hub-scroller" ref=${scroller}>
    <div class="thread-host" ref=${host}></div>
    ${/* #3145: that every asker shares the agent's one conversation is said before anyone types. */ ""}
    ${!loaded && !store.error() && !store.closed() ? html`<${Skeleton} variant="rows" lines=${5} />` : null}
    ${store.error() === "backpressure" ? html`<p class="hub-banner warn" role="status">${hr("busy")}</p>`
      : !loaded && store.error() ? html`<${ErrorState} message=${errText({ code: store.error() })} onRetry=${() => store.refresh()} />` : null}
    ${empty && loaded && !store.closed() && emptyView ? html`<div class="center hub-room-empty">${emptyView}</div>` : null}
    ${empty && loaded && !store.closed() && !emptyView ? html`<div class="center hub-room-empty"><${Empty} icon="chat" title=${hc("emptyRoom", name)} hint=${personalAgentQuestionHint(store.room())??`${hc("emptyRoomHint", store.room().ownerName || name)}${lang() === "zh-TW" ? "" : " "}${hw("roomShared")}`} /></div>` : null}
    <div class="jump-dock">${jump.show ? html`<button data-trust="thread-control" type="button" ref=${jumpIdle.ref} class=${`jump-latest${jumpIdle.idle ? " is-idle" : ""}`}
      onClick=${() => th.current && th.current.jumpLatest()} onFocus=${jumpIdle.onFocus} onBlur=${jumpIdle.onBlur}>
      <${Icon} name="down" size=${16} />${jump.unseen > 0 ? t("chat.newBelow", jump.unseen) : t("chat.jumpLatest")}</button>` : null}</div>
  </div>`;
}

/** The right-hand panel's cards (the usage rail's look): the agent, its quota (G), your access, who sees it, what is not here. */
function HubRoomInfo({ room, closed = false, denied = false }) {
  const name = room.exposureName || "", owner = room.ownerName || "";
  return html`<section class="u-provider hub-card hub-agent-card"><${Avatar} name=${name} size="lg" /><strong>${name}</strong>${room.intro?html`<p class="note">${room.intro}</p>`:null}
      ${owner ? html`<span class="note">${hc("answersFor", owner)}</span>` : null}</section>
    <${QuotaCard} room=${room} />
    ${room.grantExpiresAt && !closed ? html`<section class="u-provider hub-card"><div class="u-head"><strong>${hc("yourAccess")}</strong></div>
      <dl class="hub-kv"><dt>${hc("canDo")}</dt><dd>${denied ? ha("limited") : hc("canDoValue")}</dd><dt>${hc("until")}</dt><dd>${dateOnly(room.grantExpiresAt)} <span class="tag">${daysLeft(room.grantExpiresAt)}</span></dd></dl>
    </section>` : null}
    <section class="u-provider hub-card"><div class="u-head"><strong>${hc("whoSees")}</strong></div>
      <ul class="hub-aud" role="list">
        <li><${Icon} name="user" size=${16} /><span><b>${hc("you")}</b><br />${hc("youSee")}</span></li>
        ${owner ? html`<li><${Icon} name="eye" size=${16} /><span><b>${owner}</b><br />${hc("ownerSees", owner)}</span></li>` : null}
        <li><${Icon} name="chat" size=${16} /><span><b>${name}</b><br />${hc("agentShares")}</span></li>
        <li><${Icon} name="key" size=${16} /><span><b>${hc("adminTitle")}</b><br />${hc("adminSees")}</span></li>
      </ul></section>
    <section class="u-provider hub-card"><div class="u-head"><strong>${hc("notHere")}</strong></div>
      <p class="note">${hc("notHereText", name, owner || name)}</p></section>
    <p class="note hub-p1">${hc("oneToOne")}</p>`;
}

// ── Shared-agent pointer and Administration (#3226 C): Settings' page layout (PageHead, .s-section-layout cards, .s-row
// rows), a destructive step behind a row's menu and a confirmation ──
function ownerMessageTime(ms) {
  const date = new Date(ms), now = new Date();
  return dateTimeText(ms, {
    hour: "numeric", minute: "2-digit",
    ...(date.toDateString() === now.toDateString() ? {} : {
      month: "numeric", day: "numeric",
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    }),
  });
}
/** M-4224 (#4921 capture): the log's time is short and never clipped — today's time of day, an older day's date, an older
 *  year's full date (the email-list habit). The full date and time stay in the head's title and the delete confirmation. */
function ownerLogTime(ms) {
  const date = new Date(ms), now = new Date();
  if (date.toDateString() === now.toDateString()) return dateTimeText(ms, { hour: "numeric", minute: "2-digit" });
  return dateTimeText(ms, { month: "numeric", day: "numeric", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
function ownerMessageDetails(row) {
  const answer = row.kind.endsWith("answer"), group = row.kind.startsWith("room-");
  const kind = group ? hroom(answer ? "agentRoomAnswer" : "agentRoomPost") : hroom(answer ? "agentDirectAnswer" : "agentDirectPost");
  const location = group ? "" : row.recipient || hroom("agentRecipient");
  return [kind, location].filter(Boolean).join(" · ");
}
function ownerConversationLabel(row) {
  return row.preview?.kind === "unavailable" && !row.roomTitle && row.conversationNumber
    ? hroom("agentConversation", row.conversationNumber) : "";
}
function ownerMessageText(row) {
  if (row.preview?.kind === "text") return row.preview.text;
  return hroom({
    attachment: "agentPreviewAttachment", removed: "agentPreviewRemoved", empty: "agentPreviewEmpty",
  }[row.preview?.kind] || "agentPreviewUnavailable");
}
/**
 * M-4224 (user 12-07): a row is a log line — time · agent · kind · the room or the person — then at most one clipped preview line.
 * A conversation the owner can't read has no preview line and no "Conversation N": the row is the head line alone (the delete
 * confirmation still names it, as before). Without showPreview (a Hub that doesn't offer owner-message-preview-v1, or a client
 * without ownedMessage) the row shows no preview and no room title, as the old no-preview row did (#4921 review).
 */
function ownerMessageHead(row, showPreview) {
  const group = row.kind.startsWith("room-"), answer = row.kind.endsWith("answer");
  const kind = hroom(group ? (answer ? "agentRoomAnswer" : "agentRoomPost") : (answer ? "agentDirectAnswer" : "agentDirectPost"));
  const where = group ? (showPreview && row.roomTitle) || "" : row.recipient || hroom("agentRecipient");
  return [ownerLogTime(row.at), row.agent || hroom("unknownAgent"), kind, where].filter(Boolean);
}
function ownerMessagePreview(row, showPreview) {
  const kind = row.preview?.kind;
  return !showPreview || !kind || kind === "unavailable" ? "" : ownerMessageText(row);
}
export function OwnerAgentMessages({ client, scope, showPreview }) {
  const generation = useRef(0), acting = useRef(false), conversations = useRef(new Map());
  const [page, setPage] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const work = async (run) => {
    if (acting.current) return;
    const version = generation.current, current = () => version === generation.current;
    acting.current = true; setError(null); setBusy(true);
    try { await run(current); }
    finally { if (current()) { acting.current = false; setBusy(false); } }
  };
  const labelConversation = (row) => {
    const key = row.conversationKey;
    if (!key || row.roomTitle || row.preview?.kind !== "unavailable") return row;
    if (!conversations.current.has(key)) conversations.current.set(key, conversations.current.size + 1);
    return { ...row, conversationNumber: conversations.current.get(key) };
  };
  const load = (next = null) => work(async (current) => {
    const result = await client.ownedMessages(next);
    if (!current()) return;
    if (!result.ok) { setError(errText(result)); return; }
    const rows = result.messages.map(labelConversation);
    setPage(old => {
      const messages = next ? old?.messages || [] : [];
      const seen = new Set(messages.map(row => row.id));
      return { messages: [...messages, ...rows.filter(row => !seen.has(row.id))], next: result.next };
    });
  });
  useEffect(() => {
    generation.current++;
    acting.current = false;
    conversations.current.clear();
    setPage(null);
    void load();
    return () => { generation.current++; };
  }, [client, scope]);
  const erase = (row) => work(async (current) => {
    const label = hroom(row.kind.endsWith("answer") ? "deleteAnswer" : "deleteMessage");
    let message = hroom("deleteConfirm");
    if (showPreview) {
      // Never build a confirmation from the list's preview. An intervening revocation must redact it.
      const fresh = await client.ownedMessage(row.id);
      if (!current()) return;
      const { roomTitle, questionAt, preview, ...metadata } = row;
      const target = labelConversation(fresh.ok && fresh.message
        ? fresh.message
        : { ...metadata, preview: { kind: "unavailable" } });
      setPage(previous => previous && { ...previous, messages: previous.messages.map(msg => msg.id === row.id ? target : msg) });
      const heading = [target.agent || hroom("unknownAgent"), ownerMessageDetails(target),
        target.roomTitle || ownerConversationLabel(target)].filter(Boolean).join(" · ");
      message = [heading, ownerMessageText(target),
        target.questionAt == null ? "" : hroom("agentQuestionTime", ownerMessageTime(target.questionAt)),
        ownerMessageTime(target.at), message].filter(Boolean).join("\n\n");
    }
    if (!await confirmDialog({ title: label, message, confirmLabel: label, danger: true }) || !current()) return;
    const result = await client.deleteOwnedMessage(row.id);
    if (!current()) return;
    if (!result.ok) { setError(errText(result)); return; }
    setPage(previous => previous && { ...previous, messages: previous.messages.filter(msg => msg.id !== row.id) });
  });
  const messages = page?.messages || [];
  if (!messages.length && !error && !page?.next) return null;
  return html`<section class="hub-agent-section" aria-labelledby="hub-owned-messages-title">
    <h2 id="hub-owned-messages-title">${hroom("agentMessages")}</h2>
    <div class="card hub-owned-messages"><p class="note">${hroom("agentMessagesLead")}</p>
      ${error ? html`<${ErrorState} message=${error} onRetry=${() => load()} />` : null}
      <div class="hub-rows hub-owned-log">${messages.map(row => {
        const label = hroom(row.kind.endsWith("answer") ? "deleteAnswer" : "deleteMessage");
        const head = ownerMessageHead(row, showPreview), preview = ownerMessagePreview(row, showPreview);
        // The agent name is what people scan for. On a narrow screen the time stays whole, the kind and the place clip and then
        // drop to a hidden second line, and only then does the name clip, with its own ellipsis (CSS).
        return html`<div class="s-row hub-row hub-owned-message" key=${row.id}><span class="hub-row-text">
            <span class="hub-owned-message-head" title=${[ownerMessageTime(row.at), ...head.slice(1)].join(" · ")}><span class="note hub-owned-message-time">${head[0]}</span><span class="hub-owned-message-sep"> · </span><span class="hub-owned-message-body"><strong class="hub-owned-message-agent">${head[1]}</strong>${head.length > 2
              ? html`<span class="hub-owned-message-rest"><span class="hub-owned-message-sep"> · </span>${head.slice(2).join(" · ")}</span>` : null}</span></span>
            ${preview ? html`<small class=${row.preview?.kind === "text" ? "hub-owned-message-preview" : "note hub-owned-message-preview"}>${preview}</small>` : null}
          </span>
          <${Menu} cls="agent-menu hub-owned-message-menu" fit=${true} topLayer=${true} label=${label} items=${[{ key: "delete", label, icon: "trash", danger: true, disabled: busy, onSelect: () => erase(row) }]} /></div>`;
      })}</div>
      ${page?.next ? html`<div class="field-row"><button type="button" class="btn btn-sm" disabled=${busy}
        onClick=${() => load(page.next)}>${hroom("agentOlder")}</button></div>` : null}
    </div>
  </section>`;
}

// ── M-4225: an owner's shared agents on the Hub. Who may ask (allow, extend, revoke), pause and resume, recent questions
// and rooms; the Hub DB is the one source, so Fleet Settings → Hub shows the same on its next read. Putting an agent on
// the Hub, or taking it off, stays in the Fleet that runs it. ──
const ownerAskOffered = (s, client) => s?.features?.includes("owner-who-may-ask-v1") === true && client?.ownerWhoMayAskV1 === true;
const agentParam = () => { try { const v = new URLSearchParams(location.search).get("agent"); return v && /^[a-f0-9-]{36}$/.test(v) ? v : null; } catch { return null; } };
const OWNER_DAYS = [1, 7, 30, 90], DAY_MS = 86_400_000;
const ownerDays = (n) => (n === 1 ? hoa("dayOne") : hoa("days", n));
/** M-4069: "until <date> (<n days left>)" with its bracket group on one line. */
function untilLeft(ms) {
  const mark = "\u0001";
  const [head, tail = ""] = ho("untilLeft", dateOnly(ms), mark).split(mark);
  const open = /[(（]$/.test(head) ? head.slice(-1) : "";
  return html`${open ? head.slice(0, -1) : head}<span class="hub-nowrap">${open}${daysLeft(ms)}${tail}</span>`;
}
const stateTag = (state) => state === "published" ? html`<span class="tag ok">${ho("stateShared")}</span>`
  : state === "paused" ? html`<span class="tag warn">${t("hubSharing.paused")}</span>`
  : state === "frozen" ? html`<span class="tag warn">${ho("statePaused")}</span>` : html`<span class="tag">${ho("stateWithdrawn")}</span>`;
const mayAsk = (n) => (n === 0 ? ho("mayAskNone") : n === 1 ? ho("mayAskOne") : ho("mayAsk", n));
const grantSummary = (grants = []) => grants.some(g => ["group", "team"].includes(g.subject?.kind)) ? hoa("count", grants.length) : mayAsk(grants.length);
// Prism #4922: a grant for an older revision of the agent confers no access (Extend refuses it too), as owner-manage's lists.
const fleetShared = (mine) => (Array.isArray(mine) ? mine : []).filter(e => e && e.kind !== "personal")
  .map(e => ({ ...e, grants: (e.grants || []).filter(g => g.exposureRevision === e.revision) }));
const SharedAgentsCrumb = () => html`<a class="hub-crumb" href="/ui/hub/exposures"><${Icon} name="back" size=${14} />${hoa("back")}</a>`;

register("hubAccess", {
  en: { ask:"Ask for access", need:"What do you need?", hint:"Up to 1,000 characters.", send:"Send request",
    declineTitle:"Decline request", confirmDecline:"Decline", declineBody:"Decline the request from {0}? They’ll be notified and can ask again in 24 hours.",
    empty:"Share an agent before allowing access.", duration:"For how long",
    agents:"Choose agents", expiredNotice:"Your request to {0} expired.",
    title:"Access requests", pending:"Requested", allowed:"Allowed", declined:"Declined", expired:"Expired",
    group:"Your group permissions don’t allow you to chat with agents.", limit:"You already have five open requests.",
    cooldown:"You can ask again 24 hours after a decline.", one:"{0} asked for access for 1 day.", many:"{0} asked for access for {1} days.",
    yes:"{0} allowed access to {1}.", no:"{0} declined your request." },
  "zh-TW": { ask:"申請開通", need:"你需要什麼協助？", hint:"最多 1,000 字。", send:"送出申請",
    declineTitle:"拒絕申請", confirmDecline:"拒絕", declineBody:"要拒絕 {0} 的申請嗎？對方會收到通知，24 小時後才能再次申請。",
    empty:"請先分享 Agent，才能開通提問權限。", duration:"開通多久",
    agents:"選擇 Agent", expiredNotice:"你向 {0} 提出的申請已到期。",
    title:"開通申請", pending:"已申請", allowed:"已開通", declined:"已拒絕", expired:"已到期",
    group:"你的群組權限不允許你與 Agent 聊天。", limit:"你已有五筆待回覆的申請。",
    cooldown:"申請遭拒後需等 24 小時才能再次申請。", one:"{0} 申請開通 1 天。", many:"{0} 申請開通 {1} 天。",
    yes:"{0} 已開通 {1} 的提問權限。", no:"{0} 拒絕了你的申請。" },
});
const accessText = (key, ...args) => t("hubAccess." + key, ...args);
const durationField = (days, setDays, label = ho("allowDays")) => html`<label class="field"><span>${label}</span>
  <select value=${String(days)} onChange=${e => setDays(Number(e.target.value))}>
  ${OWNER_DAYS.map(d => html`<option value=${String(d)}>${ownerDays(d)}</option>`)}
  </select></label>`;

function AskAccess({ target, request, refresh }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [need, setNeed] = useState(""), [days, setDays] = useState(7);
  const count = [...need].length;
  const submit = async () => {
    if (busy || request.reason) return;
    setBusy(true);
    try {
      const result = await hubClient().askAccess({ ...(target.person ? { owner: target.person } : target), days, need:need.trim() });
      if (result.ok) { setOpen(false); setNeed(""); }
      else setError(errText(result));
      await refresh();
    } finally { setBusy(false); }
  };
  return html`<div class="field-row">
    ${request.state ? html`<span role="status" class="tag">${accessText(request.state)}</span>` : null}
    ${request.reason && request.reason !== "pending" ? html`<span class="note">${accessText(request.reason)}</span>` : null}
    ${!request.reason ? html`<button class="btn" type="button" onClick=${() => { setError(""); setOpen(true); }}>${accessText("ask")}</button>` : null}
    ${open && !request.reason ? html`<${Dialog} title=${accessText("ask")} onClose=${() => setOpen(false)}
      actions=${html`<button class="btn" disabled=${busy} onClick=${() => setOpen(false)}>${hw("pickCancel")}</button>
        <button class="btn btn-primary" disabled=${busy || !need.trim() || count > 1000} onClick=${submit}>${accessText("send")}</button>`}>
      <div class="form hub-grant">
        <label class="field"><span>${accessText("need")}</span><textarea rows="5" value=${need} onInput=${e => setNeed(e.target.value)}></textarea>
          <small class="note">${count} / 1,000</small>
          ${count > 1000 ? html`<small class="err" role="alert">${accessText("hint")}</small>` : null}</label>
        ${durationField(days,setDays,accessText("duration"))}
        ${error ? html`<p class="err" role="alert">${error}</p>` : null}
      </div>
    </${Dialog}>` : null}
  </div>`;
}

function AccessNotice({ row, refresh, target }) {
  const card = useRef(null);
  useEffect(() => {
    if (target) card.current?.scrollIntoView?.({ block: "nearest" });
  }, [target]);
  const [choices, setChoices] = useState(null), [days, setDays] = useState(row.days);
  const [picked, setPicked] = useState([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const close = () => { setChoices(null); setPicked([]); };
  const act = async action => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const c = hubClient();
      if (action === "pick") {
        const cat = await c.catalog();
        if (!cat.ok) setError(errText(cat));
        else setChoices(cat.mine.filter(e => e.state === "published"));
        return;
      }
      if (action === "decline" && !await confirmDialog({
        title: accessText("declineTitle"), message: accessText("declineBody", row.name),
        confirmLabel: accessText("confirmDecline"), danger: true,
      })) return;
      const result = await c.decideAccess(row.id, action === "decline" ? { action } :
        { action, days, agents:choices.filter(e => picked.includes(e.id)).map(({id,revision}) => ({id,revision})) });
      close();
      if (!result.ok) setError(errText(result));
      await refresh();
    } finally { setBusy(false); }
  };
  const status = row.state === "pending" ? accessText(row.days === 1 ? "one" : "many", row.name, row.days)
    : row.state === "allowed" && row.agents.length ? accessText("yes",row.name,row.agents.join(", "))
    : row.state === "declined" ? accessText("no",row.name) : row.state === "expired" ? accessText("expiredNotice",row.name) : accessText(row.state);
  return html`<article ref=${card} class="card" data-request=${row.id}>
    <strong>${personLink(row.person,row.name)}</strong><p>${status}</p>
    ${error ? html`<p role="alert" class="err">${error}</p>` : null}
    ${row.state === "pending" ? html`<p class="hub-access-need" dir="auto">${row.need}</p>
      <div class="field-row">
        <button class="btn btn-primary" disabled=${busy} onClick=${() => act("pick")}>${ho("allow")}</button>
        <button class="btn" disabled=${busy} onClick=${() => act("decline")}>${accessText("confirmDecline")}</button>
      </div>` : null}
    ${choices ? html`<${Dialog} title=${ho("allowGo")} onClose=${close}
      actions=${html`<button class="btn" disabled=${busy} onClick=${close}>${hw("pickCancel")}</button>
        <button class="btn btn-primary" disabled=${busy || !picked.length} onClick=${() => act("allow")}>${ho("allowGo")}</button>`}>
      <div class="form hub-grant">
        <strong>${row.name} · ${row.login}</strong>
        <p class="hub-access-need" dir="auto">${row.need}</p>
        ${!choices.length ? html`<p>${accessText("empty")}</p><a href=${MY_AGENTS_PATH}>${personText("mine")}</a>` : html`
        <fieldset><legend>${accessText("agents")}</legend>
        ${choices.map(e => html`<label key=${e.id}><input type="checkbox" checked=${picked.includes(e.id)}
          onChange=${ev => setPicked(ev.target.checked ? [...picked,e.id] : picked.filter(id => id !== e.id))} /> ${e.displayName}</label>`)}
        </fieldset>
        ${durationField(days,setDays)}`}
      </div>
    </${Dialog}>` : null}
  </article>`;
}

function AccessNotices() {
  const [data, refresh] = useRead(() => hubClient().accessRequests(), 30000);
  const target = new URLSearchParams(location.search).get("request");
  const rows = [...(data?.requests || [])].sort((a,b) => Number(b.id === target) - Number(a.id === target));
  if (data?.error) return html`<${ErrorState} message=${data.error} onRetry=${refresh} />`;
  return rows.length ? html`<section class="hub-notices-col"><h3>${accessText("title")}</h3>
    ${rows.map(row => html`<${AccessNotice} key=${row.id} row=${row} target=${row.id === target} refresh=${refresh}/>`)}
  </section>` : null;
}

function PersonPage({ params }) {
  const target = params.get("self") === "1" ? { self: true } : personTarget(params.get("person") || params.get("member"), params.get("group"));
  const [data, retry] = useRead(() => target ? hubClient().personPage(target) : Promise.resolve({ ok: false, code: "not-found" }));
  const [opening, setOpening] = useState(false);
  const [startError, setStartError] = useState("");
  const start = async agent => {
    setStartError(""); setOpening(true);
    try { if (!await openDirectChat(agent, [], roomPath, setStartError)) await retry(); }
    finally { setOpening(false); }
  };
  const chip = (key, yes) => html`<span class=${yes ? "tag ok" : "tag"}>${personText(yes ? key : key + "Off")}</span>`;
  return html`<div class="panel p-hub" data-effect-panel="hub">
    <${PanelHeader} title=${personText("title")} />
    <div data-trust="panel-content" class="panel-body hub-page-body"><div class="col hub-owner hub-person-page">
      <a class="hub-crumb" href="/ui/hub"><${Icon} name="back" size=${14} />${hc("chats")}</a>
      ${data?.error ? html`<${ErrorState} message=${data.error} onRetry=${retry} />` : !data ? html`<${Skeleton} variant="rows" lines=${4} />` : html`
        <section class="card">
          <div class="hub-row s-row"><${Avatar} name=${data.name} size="lg" />
            <div class="hub-row-text"><h2>${data.name}</h2><span class="note">${[data.login, data.department, data.email].filter(Boolean).join(" · ")}</span></div>
          </div>
          <div class="hub-person-connections">${chip("fleet", data.fleetConnected)}${chip("app", data.appConnected)}</div>
          ${data.accessRequest ? html`<${AskAccess} target=${target} request=${data.accessRequest} refresh=${retry} />` : null}
        </section>
        <section class="card"><div class="hub-card-head"><h3>${personText("ask")}</h3>
          ${data.self ? html`<a class="btn btn-sm" href=${MY_AGENTS_PATH}>${personText("mine")}</a>` : null}</div>
          ${startError ? html`<p class="err" role="alert">${startError}</p>` : null}
          ${data.agents.length ? html`<div class="hub-rows">${data.agents.map(agent => html`
            <div key=${agent.id} class="hub-row s-row"><${Avatar} name=${agent.name} size="sm" />
              <strong class="hub-row-text">${agent.name}</strong>
              <button type="button" class="btn btn-primary btn-sm" disabled=${opening} onClick=${() => start(agent)}>${personText("start")}</button>
            </div>`)}</div>` : html`<p class="note">${personText("empty")}</p>`}
        </section>`}
    </div></div>
  </div>`;
}

function HubOwnerPointer({ retired = false }) {
  const session = useSession();
  useStore(navStore);                                 // ?agent= changes without a new route
  const agent = !retired && ownerAskOffered(session, hubClient()) ? agentParam() : null;
  return html`<${PageHold} key=${retired ? "retired" : agent ? `agent:${agent}` : "pointer"}>${client => retired ? html`<div class="col hub-owner"><section class="card hub-personal-retired">
    <p>${pointer("personalRetired")}</p><a class="btn btn-primary" href=${AI_APPS_PATH}>${pointer("openAiApps")}</a>
  </section></div>` : agent ? html`<${HubOwnerAgent} client=${client} id=${agent} />` : html`<${HubOwnerFleetList} client=${client} />`}</${PageHold}>`;
}

function HubOwnerFleetList({ client }) {
  const session = useSession();
  const ownerAsk = ownerAskOffered(session, client);
  const [result, reload] = useRead(() => client.myFleets());
  return html`<div class="col hub-owner s-section-layout" data-hub-owner-pointer>
    ${session?.features?.includes("mcp-apps-v1") ? html`<section id="my-ai-apps" class="hub-agent-section" aria-labelledby="my-ai-apps-title">
      <h2 id="my-ai-apps-title">${hApps("title")}</h2>
      <${LazyRoomPart} key=${session.csrf} load=${() => import("./hub-ai-apps.js")} name="MyAiAppsPage" props=${{ client }} />
    </section>` : null}
    ${session?.features?.includes("preview-shares-v1") ? html`<${LazyRoomPart} key=${session.csrf} load=${() => import("./hub-preview-sharing.js")} name="SharedPreviewPages" props=${{ client }} />` : null}
    <section class="hub-agent-section" aria-labelledby="hub-shared-agents-title">
      <h2 id="hub-shared-agents-title">${pointer("title")}</h2>
      ${ownerAsk ? html`<${HubSharedAgentList} client=${client} />` : null}
      <div class="card">
        <p>${ownerAsk ? hoa("shareInFleet") : pointer("moved")}</p>
        ${!result ? html`<${Skeleton} variant="rows" lines=${2} />` : !result.ok
          ? html`<${ErrorState} message=${result.error || hw("errFailed")} onRetry=${reload} />`
          : result.fleets.length ? html`<div class="hub-rows hub-owner-fleet-list">${result.fleets.map(fleet => html`
            <div class="s-row hub-row" key=${fleet.id}>
              <span class="hub-row-text"><strong>${fleet.label || fleet.id}</strong>
                ${fleet.ownerManage === false && !ownerAsk ? html`<small class="note">${pointer("updateFleet")}</small>` : null}</span>
              <span class="status"><span class=${`dot ${fleet.connected ? "ok" : "off"}`} aria-hidden="true"></span>${pointer(fleet.connected ? "online" : "offline")}</span>
            </div>`)}</div>` : html`<p>${pointer("noFleet")}</p>`}
        ${result?.ok && result.fleets.length && !ownerAsk ? html`<p class="note">${pointer("away")}</p>` : null}
      </div>
    </section>
    ${session?.features?.includes("message-moderation-v1") && typeof client.ownedMessages === "function"
      ? html`<${OwnerAgentMessages} client=${client} scope=${session.csrf} showPreview=${session.features.includes("owner-message-preview-v1") && typeof client.ownedMessage === "function"} />` : null}
    <${HubPendingPairings} client=${client} />
  </div>`;
}

/** The agents this person shares from their Fleets, each a link to its own page. */
function HubSharedAgentList({ client }) {
  const [cat, reload] = useRead(() => client.catalog());
  const mine = fleetShared(cat?.mine);
  return html`<div class="card" data-hub-shared-agents>
    ${!cat ? html`<${Skeleton} variant="rows" lines=${2} />` : cat.error ? html`<${ErrorState} message=${cat.error} onRetry=${reload} />`
      : !mine.length ? html`<p class="note">${hoa("none")}</p>` : html`<p class="note">${hoa("lead")}</p>
      <div class="hub-rows">${mine.map(e => html`<a key=${e.id} class="s-row hub-row hub-row-link" href=${`/ui/hub/exposures?agent=${encodeURIComponent(e.id)}`}>
        <${Avatar} name=${e.displayName} /><span class="hub-row-text"><strong>${e.displayName}</strong><small class="note">${grantSummary(e.grants)}</small></span>
        ${stateTag(e.state)}<${Icon} name="next" size=${16} /></a>`)}</div>`}
  </div>`;
}

/** One agent's page, found among the person's own (catalog.mine): any other id shows only that it isn't theirs. */
function HubOwnerAgent({ client, id }) {
  const [cat, reload] = useRead(() => client.catalog());
  const [msg, setMsg] = useState(null);
  useEffect(() => { linkHubOwnerCss(); }, []);
  const act = async (fn, after = reload, refused = (r) => setMsg(errText(r))) => {
    setMsg(null);
    const r = await fn();
    if (!r.ok) refused(r);
    await after();
    return r;
  };
  const x = fleetShared(cat?.mine).find(e => e.id === id);
  if (!cat) return html`<${Skeleton} variant="rows" lines=${4} />`;
  if (x) return html`<${HubAgentPage} key=${x.id} x=${x} act=${act} msg=${msg} client=${client} refresh=${reload} />`;
  return html`<div class="col hub-owner" data-hub-owner-agent><${SharedAgentsCrumb} />
    ${cat.error ? html`<${ErrorState} message=${cat.error} onRetry=${reload} />` : html`<p class="note">${hoa("missing")}</p>`}</div>`;
}

function HubAgentPage({ x, act, msg, client, refresh }) {
  const session = useSession();
  const pausable = session?.features?.includes("sharing-pause-v1") && client?.sharingPauseV1 === true && typeof client.sharing === "function";
  const [sharingBusy, setSharingBusy] = useState(false);
  const [roomCount, setRoomCount] = useState(null);
  // #3338: the old ?grant=1 link opens the form, never a grant; read once on this keyed page so a reload never reopens it.
  const [allowing, setAllowing] = useState(() => x.state === "published" && new URLSearchParams(location.search).get("grant") === "1");
  const [extending, setExtending] = useState(null);
  const [activity, reloadActivity] = useRead(() => client.activity(x.id));
  const sharing = async () => {
    if (sharingBusy) return; setSharingBusy(true);
    try { await act(() => client.sharing(x.id, x.revision, x.sharingEpoch ?? 0, x.state !== "paused")); }
    finally { setSharingBusy(false); }
  };
  const revoke = async (g) => {
    if (!(await confirmDialog({ message: hw("revokeAsk", g.subjectName || g.subjectLogin), confirmLabel: hw("revoke"), danger: true }))) return;
    await act(() => client.revokeGrant(g.id, g.revision));
  };
  const grants = x.grants || [], shared = x.state === "published", paused = x.state === "paused", live = shared || paused;
  // An AD group's access is extended by a Hub administrator only (M-4147); the Hub refuses anyone else.
  const extendable = (g) => live && (g.subject?.kind !== "group" || (typeof client?.hubAdmin === "function" && client.hubAdmin() === true));
  const stageWord = (s) => (s === "answered" ? html`<span class="tag ok">${hoa("stageAnswered")}</span>`
    : ["queued", "delivered", "consumed"].includes(s) ? html`<span class="tag warn">${hoa("stageWaiting")}</span>` : html`<span class="tag danger">${hoa("stageNot")}</span>`);
  const acts = activity && activity.activity ? activity.activity : [];
  const kindTag = (g) => g.subject?.kind === "group" ? html`<small class="tag">${hoa(g.subject.includeNested ? "kindNested" : "kindGroup")}</small>`
    : g.subject?.kind === "team" ? html`<small class="tag">${hoa("kindTeam")}</small>`
    : g.subjectSignedIn === false ? html`<small class="tag warn">${hoa("neverSignedIn")}</small>` : null;
  return html`<div class="col hub-owner" data-hub-owner-agent>
    <${SharedAgentsCrumb} />
    <${PageHead} title=${x.displayName} scope=${stateTag(x.state)} lead=${!live ? hoa("stopped") : !grants.length && roomCount > 0
      ? `${hroom("agentNoOneToOne")} · ${roomCount === 1 ? hroom("inRoomsOne") : hroom("inRoomsMany", String(roomCount))}` : grantSummary(grants)} />
    <div class="s-section-layout">
      ${msg ? html`<p class="err" role="alert">${msg}</p>` : null}
      ${live ? html`<section class="card" data-hub-who-may-ask><div class="hub-card-head"><h3>${ho("whoMayAsk")}</h3>${shared ? html`<button type="button" class="btn btn-sm" onClick=${() => setAllowing(true)}><${Icon} name="plus" size=${14} />${ho("allow")}</button>` : null}</div>
        ${grants.length ? html`<div class="hub-rows">${grants.map((g) => html`<div key=${g.id} class="s-row hub-row">
          <${Avatar} name=${g.subjectName || g.subjectLogin} size="sm" />
          <span class="hub-row-text"><strong>${personLink(g.subject?.kind === "person" && g.subject.person, g.subjectName || g.subjectLogin)}</strong><small class="note">${g.subjectLogin ? html`<code>${g.subjectLogin}</code> · ` : null}${untilLeft(g.expiresAt)}</small>${kindTag(g)}</span>
          <${Menu} label=${ho("rowMenu", g.subjectName || g.subjectLogin)} items=${[
            ...(extendable(g) ? [{ key: "extend", label: hoa("extend"), icon: "clock", onSelect: () => setExtending(g) }] : []),
            { key: "revoke", label: ho("revokeItem"), icon: "trash", danger: true, onSelect: () => revoke(g) }]} />
        </div>`)}</div>` : html`<p class="note">${roomCount > 0 ? hroom("agentNoOneToOne") : hw("noGrants")}</p>`}
        ${roomCount > 0 ? html`<p class="note hub-rooms-can-ask">${hroom("roomsCanAskIt")}</p>` : null}
      </section>` : null}
      ${live && roomsLive() ? html`<${LazyRoomPart} load=${() => import("./hub-invitations.js")} name="AgentRoomsSection" props=${{ client, exposureId: x.id, onRooms: setRoomCount, readOnly: true }} />` : null}
      <section class="card" data-hub-recent-questions><h3>${ho("recent")}</h3><p class="note">${ho("recentLead")}</p>
        ${!activity ? html`<${Skeleton} variant="rows" lines=${3} />` : activity.error ? html`<${ErrorState} message=${activity.error} onRetry=${reloadActivity} />` : null}
        ${activity && !activity.error && !acts.length ? html`<p class="note">${ho("recentNone")}</p>` : null}
        ${acts.length ? html`<div class="hub-rows">${acts.map((a, i) => html`<div key=${i} class="s-row hub-row">
          <${Avatar} name=${a.askerName || "?"} size="sm" /><span class="hub-row-text"><strong>${a.askerName || "—"}</strong><small class="note">${when(a.askedAt)}</small></span>${stageWord(a.stage)}
        </div>`)}</div>` : null}
        <div class="field-row"><button type="button" class="btn btn-sm btn-ghost" onClick=${() => { void reloadActivity(); void refresh(); }}>${ho("refresh")}</button></div>
      </section>
      ${pausable && live ? html`<section class="card hub-sharing-control" data-hub-sharing-pause><h3>${t("hubSharing.title")}</h3><p class="note">${t("hubSharing.lead")}</p>
        <div class="field-row"><button type="button" class="btn btn-sm btn-primary" disabled=${sharingBusy} onClick=${sharing}>${t(sharingBusy ? "hubSharing.waiting" : paused ? "hubSharing.resume" : "hubSharing.pause")}</button></div></section>` : null}
    </div>
    ${allowing && shared ? html`<${AllowDialog} x=${x} act=${act} refresh=${refresh} onClose=${() => setAllowing(false)} />` : null}
    ${extending ? html`<${ExtendDialog} grant=${extending} act=${act} client=${client} onClose=${() => setExtending(null)} />` : null}
  </div>`;
}

/** Allow someone to ask: the people/team/AD-group picker where this Hub offers it; otherwise a sign-in name. */
// Prism #4922: the picker fences each write on `client === hubClient()` (the account and sign-in it opened under), so it gets
// the client itself, not the page's held view of it.
function AllowDialog({ x, act, refresh, onClose }) {
  const client = hubClient(), s = useSession(), marked = s?.features?.includes("grant-subjects-v1") && client?.grantSubjectsV1 === true && typeof client.searchGrantSubjects === "function";
  const [Picker, setPicker] = useState(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!marked) return undefined; let live = true;
    import("./hub-grant-picker.js").then(m => { if (live) { if (typeof m.HubGrantPicker === "function") { m.linkHubGrantPickerCss?.(); setPicker(() => m.HubGrantPicker); } else setFailed(true); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [marked]);
  if (!marked || failed) return html`<${LoginAllowDialog} x=${x} act=${act} client=${client} onClose=${onClose} />`;
  if (Picker) return html`<${Picker} x=${x} client=${client} act=${act} onSettled=${refresh} onClose=${onClose} />`;
  return html`<${Dialog} title=${ho("allowTitle", x.displayName)} onClose=${onClose}><${Skeleton} rows=${2} /></${Dialog}>`;
}
function LoginAllowDialog({ x, act, client, onClose }) {
  const [form, setForm] = useState({ login: "", days: 7 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e && e.preventDefault && e.preventDefault();
    if (busy || !form.login.trim()) return;
    setError(null); setBusy(true);
    const r = await act(() => client.grant({ exposureId: x.id, exposureRevision: x.revision, login: form.login.trim(), days: form.days }), undefined,
      (r) => setError(r.code === "not-found" ? hg("recipientRefused") : r.code === "unavailable" ? hg("directoryUnavailable") : errText(r)));
    setBusy(false);
    if (r && r.ok) onClose();
  };
  return html`<${Dialog} title=${ho("allowTitle", x.displayName)} onClose=${onClose}
    actions=${html`<button type="button" class="btn" onClick=${onClose}>${hw("pickCancel")}</button><button type="button" class="btn btn-primary" disabled=${busy || !form.login.trim()} onClick=${submit}>${ho("allowGo")}</button>`}>
    <form class="form hub-grant" onSubmit=${submit}>
      ${error ? html`<p class="err" role="alert">${error}</p>` : null}
      <label class="field"><span>${ho("allowLogin")}</span><input autocomplete="off" spellcheck=${false} autocapitalize="none" value=${form.login}
        onInput=${(e) => { const v = e.target.value; setError(null); setForm((f) => ({ ...f, login: v })); }} /><small class="note">${ho("allowLoginHint")}</small></label>
      <label class="field"><span>${ho("allowDays")}</span><select value=${String(form.days)} onChange=${(e) => { const v = Number(e.target.value); setForm((f) => ({ ...f, days: v })); }}>
        ${OWNER_DAYS.map((d) => html`<option value=${String(d)}>${ownerDays(d)}</option>`)}</select></label>
    </form>
  </${Dialog}>`;
}
/** Extend one grant: only lengths that end later than it does now (the Hub refuses a shorter one). */
function ExtendDialog({ grant, act, client, onClose }) {
  const choices = OWNER_DAYS.filter(d => Date.now() + d * DAY_MS > grant.expiresAt);
  const [days, setDays] = useState(choices[0] ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const name = grant.subjectName || grant.subjectLogin;
  const submit = async (e) => {
    e && e.preventDefault && e.preventDefault();
    if (busy || days === null) return;
    setError(null); setBusy(true);
    const r = await act(() => client.extendGrant(grant.id, grant.revision, days), undefined,
      (r) => setError(r.code === "not-longer" ? hoa("notLonger") : errText(r)));
    setBusy(false);
    if (r && r.ok) onClose();
  };
  return html`<${Dialog} title=${hoa("extendFor", name)} onClose=${onClose}
    actions=${html`<button type="button" class="btn" onClick=${onClose}>${hw("pickCancel")}</button>${days !== null ? html`<button type="button" class="btn btn-primary" disabled=${busy} onClick=${submit}>${hoa("extendGo")}</button>` : null}`}>
    <form class="form hub-grant" data-hub-extend onSubmit=${submit}>
      ${error ? html`<p class="err" role="alert">${error}</p>` : null}
      ${days === null ? html`<p class="note">${hoa("notLonger")}</p>` : html`<label class="field"><span>${ho("allowDays")}</span><select value=${String(days)} onChange=${(e) => setDays(Number(e.target.value))}>
        ${choices.map((d) => html`<option value=${String(d)}>${ownerDays(d)}</option>`)}</select></label>
        <p class="note" role="status">${hoa("extendNote", dateOnly(Date.now() + days * DAY_MS))}</p>`}
    </form>
  </${Dialog}>`;
}

register("hubPendingPairing", {
  en: {
    named: "To connect {0} to this Hub, check that the fingerprint matches the one {1} shows, then confirm.",
    unnamed: "To connect your Fleet to this Hub, check that the fingerprint matches the one your Fleet shows, then confirm.",
    local: "If you haven't yet, also press \"It matches the Hub's screen\" in the Fleet's Settings → Hub.",
    quick: "The Fleet then finishes connecting by itself, as long as your account may connect another Fleet.",
    manual: "A Hub administrator then approves the connection.",
  },
  "zh-TW": {
    named: "要把 {0} 連接到這個 Hub，請核對指紋和 {1} 上顯示的一致，再按「確認」。",
    unnamed: "要把你的 Fleet 連接到這個 Hub，請核對指紋和 Fleet 上顯示的一致，再按「確認」。",
    local: "如果還沒按，也請在 Fleet 的「設定 → Hub」按「和 Hub 畫面上的一致」。",
    quick: "之後只要你的帳號還能連接 Fleet，它就會自己完成連接。",
    manual: "之後由 Hub 管理員核准連接。",
  },
});
function pendingPairingHelp(pairing) {
  const lines = [pairing.label ? t("hubPendingPairing.named", pairing.label, pairing.label) : t("hubPendingPairing.unnamed")];
  if (pairing.kind === "quick" || pairing.kind === "manual") {
    lines.push(t("hubPendingPairing.local"), t(`hubPendingPairing.${pairing.kind}`));
  }
  return lines.join(lang() === "zh-TW" ? "" : " ");
}

function pendingPairingExpiry(at) {
  const [before, after] = hw("expires", "\u0000").split("\u0000");
  return html`${before}${dateTimeText(at, { dateStyle: "medium" })} <span class="hub-nowrap">${timeText(at, { timeStyle: "short" })}</span>${after}`;
}

function HubPendingPairings({ client }) {
  const [result, reload] = useRead(() => client.pairings());
  const [error, setError] = useState("");
  const confirmPendingPairing = async pairing => {
    if (!(await confirmDialog({ message: hw("confirmPairingAsk", compareGroups(pairing.fingerprint)), confirmLabel: hw("confirmPairing") }))) return;
    setError("");
    const answer = await client.confirmPairing(pairing.id, pairing.fingerprint);
    if (!answer.ok) setError(errText(answer));
    await reload();
  };
  if (!result?.ok || !result.pairings?.length) return null;
  return html`<section class="hub-pairings">
    <h3>${ho("pendingPairings")}</h3>
    ${error ? html`<p class="err" role="alert">${error}</p>` : null}
    ${result.pairings.map(pairing => html`<article class="card hub-pending-pairing" key=${pairing.id}>
      ${pairing.label ? html`<strong class="hub-pairing-name">${pairing.label}</strong>` : null}
      <p class="note">${pendingPairingHelp(pairing)}</p>
      <div class="hub-pairing-actions">
        <div class="hub-pairing-details">
          <code class="hub-fp-groups">${compareGroups(pairing.fingerprint)}</code>
          <small class="note">${pendingPairingExpiry(pairing.expiresAt)}</small>
        </div>
        ${pairing.ownerConfirmed ? html`<span class="tag ok">${hw("confirmed")}</span>`
          : html`<button type="button" class="btn btn-sm btn-primary" onClick=${() => confirmPendingPairing(pairing)}>${hw("confirmPairing")}</button>`}
      </div>
    </article>`)}
  </section>`;
}

// ── Administration ──
/**
 * M-3162 (Lumen): Administration's tabs; S-297 (S-293 §3, §6): Overview (the counts dashboard, the default where this Hub
 * serves it), People and Fleets (who gets in and who connected), Teams, Permissions (roles, or the allowed list), Features
 * (rooms, room assistant, personal agents, AI apps) and This Hub (name, AD connection, sign-in length, email); a tab with
 * nothing to show is not drawn. The tab is the address's ?view=, so a reload or a shared link lands on it; the older
 * views (manage, groups, roles, allowed-list, email) still land on the tab that now holds their card. On a phone the row
 * scrolls sideways.
 */
// S-296: "allowed-list" opens the allowed list in both modes (roles mode maps it to its own route below).
const ADMIN_TAB_VIEWS = { overview: "overview", people: "people", manage: "people", teams: "teams", permissions: "permissions", groups: "permissions", "allowed-list": "permissions",
  roles: "permissions", features: "features", "this-hub": "this-hub", directory: "this-hub", email: "this-hub" };
let pendingAnchor = "";   // M-3162: a card on Manage to bring into view once it is drawn (Overview's links: "join", "fleets")
export function takeAdminAnchor() { const a = pendingAnchor; pendingAnchor = ""; return a; }
function openAdminTab(view, anchor = "") { pendingAnchor = anchor; navigate(`/ui/hub/admin?view=${view}`); }
function AdminTabs({ tabs, current }) {
  const row = useRef(null);
  useEffect(() => {
    const show = () => row.current?.querySelector?.('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    show();
    // M-4129: the row scrolls sideways only once hub-owner.css has loaded; on a first visit that is after this effect, and a
    // phone opened on a far tab (Email) showed the row from its start with the current tab off the edge. Show it again then.
    linkHubOwnerCss();
    const link = typeof document !== "undefined" ? document.querySelector?.('link[data-hub-owner-css="1"]') : null;
    if (!link || link.sheet || typeof link.addEventListener !== "function") return undefined;
    link.addEventListener("load", show, { once: true });
    return () => link.removeEventListener("load", show);
  }, [current]);
  const label = { overview: hat("overview"), people: hat("people"), teams: hat("teams"), permissions: hat("permissions"), features: hat("features"), "this-hub": hat("thisHub") };
  return html`<div class="hub-admin-tabs-wrap"><nav class="hub-admin-tabs" aria-label=${hat("label")} ref=${row}>
    ${tabs.map((k) => html`<a key=${k} href=${`/ui/hub/admin?view=${k}`} class=${`hub-admin-tab${k === current ? " active" : ""}`} aria-current=${k === current ? "page" : undefined}
      onClick=${(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); openAdminTab(k); }}>${label[k]}</a>`)}
  </nav></div>`;
}
function HubAdmin({ admin }) {
  useStore(navStore);                               // ?view= changes without a new route
  const s = useSession();
  const [overviewGone, setOverviewGone] = useState(false);   // the route answered 404: an older Hub after all
  useEffect(() => { linkHubOwnerCss(); }, []);             // the tab row and Overview are styled there too (not only Manage)
  if (!admin && !manages(s)) return html`<div class="center hub-empty"><${Empty} icon="key" title=${hw("adminOnly")} hint=${hw("adminOnlyHint")} /></div>`;
  const directory = s?.features?.includes("directory-editor-v1") && hubClient()?.directoryEditorV1 === true;
  const groups = groupPolicyOn(s, hubClient()), teams = teamsLive(), roles = rolesOn(s,hubClient());
  const canRole = admin || s?.management?.some(p => ["roles.assign","audit.view"].includes(p));
  const canManage = admin || s?.management?.some(p => ["fleets.manage","join.manage"].includes(p));
  const overview = !overviewGone && s?.features?.includes("admin-dashboard-v1") && typeof hubClient()?.adminDashboard === "function";
  const features = admin && (roomsLive() || assistantLive(s) || s?.features?.includes("mcp-apps-v1"));
  const tabs = [admin && overview ? "overview" : null, canManage ? "people" : null, admin && teams ? "teams" : null, (roles && canRole) || (admin && groups) ? "permissions" : null,
    features ? "features" : null, admin ? "this-hub" : null].filter(Boolean);
  const view = adminView();
  const selected = ADMIN_TAB_VIEWS[view];
  const current = view === "" ? tabs[0] : tabs.includes(selected) ? selected : tabs[0];
  const bar = html`<${AdminTabs} tabs=${tabs} current=${current} />`;
  // M-3887 S2: AgEnD on this Hub — the Hub host's own update, at the top of Overview (a Hub that offers it, a client that can ask).
  const selfUpdate = s?.features?.includes("hub-self-update-v1") && hubClient()?.hubSelfUpdateV1 === true;
  if (current === "overview") return html`${bar}<div class="col hub-owner hub-admin-col hub-admin-ov-col">${selfUpdate ? html`<${LazyRoomPart} load=${() => import("./hub-self-update.js")} name="HubSelfUpdateCard" props=${{ client: hubClient() }} />` : null}<${LazyRoomPart} load=${() => import("./hub-admin-overview.js")} name="HubAdminOverview"
    props=${{ client: hubClient(), onOpen: openAdminTab, onGone: () => { setOverviewGone(true); openAdminTab("people"); } }} /></div>`;
  // This Hub: what the Hub is (with its AD connection page), how long a sign-in lasts, and email. ?view=email lands on its card.
  if (current === "this-hub") return html`${bar}${directory && view === "directory" ? html`<${LazyDirectory} session=${s} />` : html`<div class="col hub-owner hub-admin-col"><div class="s-section-layout">
    <${LazyThisHub} directory=${directory} />
    ${/* M-3592: how long a sign-in lasts; nothing from a Hub without the setting (the card's read fails). */ ""}
    <${LazyRoomPart} load=${() => import("./hub-session-limits.js")} name="HubSessionLimitsCard" props=${{ client: hubClient() }} />
    ${emailOffered(s) ? html`<${LazyRoomPart} key=${s.csrf} load=${() => import("./hub-email.js")} name="HubEmailAdmin" props=${{client:hubClient(),scope:s.csrf}} />` : null}
    ${view === "email" ? html`<${ScrollToCard} selector="#hub-admin-email" />` : null}</div></div>`}`;
  if (current === "features") return html`${bar}<${HubAdminFeatures} session=${s} />`;
  // Permissions (S-299): a Hub administrator sees "Who can do what" first; then the Roles and Allowed list sub-tabs where
  // both are offered (?view=allowed-list or the older ?view=groups opens the allowed list), else the one page there is.
  if (current === "permissions") {
    const roleTab = roles && canRole, listTab = admin && groups, onList = listTab && (!roleTab || view === "allowed-list" || view === "groups");
    const summary = (part, props = {}) => html`<${LazyRoomPart} load=${() => import("./hub-permissions-summary.js")} name=${part} props=${props} />`;
    const top = admin ? html`<div class="col hub-owner hub-admin-col hub-perm-top"><div class="s-section-layout">${summary("PermissionsSummary", { client: hubClient(), scope: s?.csrf ?? null,
      features: { rooms: roomsLive(), apps: !!s?.features?.includes("mcp-apps-v1") } })}
      ${roleTab && listTab ? summary("PermissionSubTabs", { current: onList ? "allowed-list" : "roles" }) : null}</div></div>` : null;
    if (onList) return html`${bar}${top}<${LazyGroups} pick=${m=>m.HubGroupPolicyPage} props=${{roleShortcut:roleTab,directory,ownTitle:false}} />`;
    return html`${bar}${top}<div class="col hub-owner hub-admin-col"><div class="s-section-layout"><${LazyRoomPart} load=${() => import("./hub-roles.js")} name="HubRoles" props=${{client:hubClient()}} /></div></div>`;
  }
  if (current === "teams") return html`${bar}<div class="col hub-owner hub-admin-col"><h2 class="sr-only">${ht("title")}</h2><${LazyRoomPart} load=${() => import("./hub-teams.js")} name="HubTeamsPage" props=${{ client: hubClient(), mode: "admin", person: s?.person }} /></div>`;
  // Reached from a fleet's Settings link on a Hub (or a tab) without group permissions: say so instead of a silent admin page.
  const unavailable = view === "groups" && !groups;
  return html`${bar}${unavailable ? html`<p class="note" role="status" data-groups="unavailable">${t("hubGroupsNote.unavailable")}</p>` : null}
    <${HubAdminPage} groups=${groups} companyJoin=${s?.features?.includes("company-join-v1")} directory=${directory} />`;
}
const assistantLive = (s) => s?.features?.includes("room-assistant-v1") && hubClient().assistantAdminV1 === true;
/** S-297: an older address's card on its new tab (?view=email → This Hub's Email card): brought into view once drawn. */
function ScrollToCard({ selector }) {
  useEffect(() => {
    let tries = 0, timer = null;
    const go = () => { const el = typeof document !== "undefined" ? document.querySelector?.(selector) : null;
      if (el) { el.scrollIntoView?.({ block: "start" }); return; }
      if (++tries < 40) timer = setTimeout(go, 50); };
    go(); return () => clearTimeout(timer);
  }, [selector]);
  return null;
}
/** S-297 (S-293 §3): Features — each feature's switch and who can use it (Hub administrators only). */
function HubAdminFeatures({ session: s }) {
  return html`<div class="col hub-owner hub-admin hub-admin-col"><p class="s-page-lead hub-page-lead">${hat("featuresLead")}</p>
    <div class="s-section-layout">
      ${roomsLive() ? html`<${LazyRoomPart} load=${() => import("./hub-admin-rooms.js")} name="AdminRooms" props=${{ client: hubClient() }} />` : null}
      ${assistantLive(s) ? html`<${LazyAssistantAdmin} />` : null}
      ${s?.features?.includes("mcp-apps-v1") ? html`<${LazyRoomPart} load=${()=>import("./hub-ai-apps.js")} name="AiAppsAdminCard" props=${{client:hubClient()}}/>` : null}
      ${s?.features?.includes("preview-shares-v1") ? html`<${LazyRoomPart} key=${s.csrf} load=${() => import("./hub-preview-sharing.js")} name="PreviewSharingAdmin" props=${{ client: hubClient() }} />` : null}
    </div></div>`;
}
/** S-297 (S-293 §3): People and Fleets opens with who can sign in — read-only; the AD connection is edited under This Hub. */
function WhoCanSignInCard({ directory }) {
  return html`<section class="card" data-who-signs-in="1"><h3>${hat("signInTitle")}</h3><p class="note">${hat("signInBody")}</p>
    ${directory ? html`<div class="field-row"><a class="btn btn-sm" href="/ui/hub/admin?view=directory" onClick=${(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); openAdminTab("directory"); }}>${hat("signInEdit")}</a></div>` : null}</section>`;
}
function LazyDirectory({ session }) {
  const [Page, setPage] = useState(null), [stale, setStale] = useState(false);
  useEffect(() => { let live = true; import("./hub-directory-editor.js").then(m => { if (live) setPage(() => m.HubDirectoryPage); }, (err) => { if (live && isStaleModuleError(err)) setStale(true); }); return () => { live = false; }; }, []);
  return stale ? html`<${StaleTabPrompt} />` : Page ? html`<${Page} client=${hubClient()} offered=${true} login=${session.login} afterSave=${async () => !!(await readSession())} />` : null;
}
/** M-2682: Administration → This Hub, its own lazy module (an older server doesn't serve it: then it's left out). */
/**
 * M-3092: one of the Hub rooms' own screens (dev-claude2's modules: new room, invitations, administration → rooms), loaded
 * when first shown; nothing while it loads or if this Hub does not serve it. On a stale tab (SyntaxError after upgrade),
 * shows StaleTabPrompt unless `optional` marks a quiet chrome slot.
 */
export function LazyRoomPart({ load, name, props = {}, optional = false }) {
  const [loaded, setLoaded] = useState(null), [stale, setStale] = useState(false);
  const C = loaded?.name === name ? loaded.Component : null;
  const held = useHoldWhileLoading(C);                // M-4170: on a held page, the page waits for this part
  // Inline loaders change identity on render; the requested component name identifies the page.
  useEffect(() => { let live = true; setStale(false); const release = held();
    load().then((m) => { if (live && typeof m[name] === "function") setLoaded({ name, Component: m[name] }); else release(); }, (err) => { release(); if (live && isStaleModuleError(err)) setStale(true); });
    return () => { live = false; release(); }; }, [name]);
  return stale && !optional ? html`<${StaleTabPrompt} />` : C ? html`<${C} ...${props} />` : null;
}
const teamsLive = () => { const c = hubClient(); return typeof c.teamsLive === "function" && c.teamsLive() === true; };
const roomPurposeLive=()=>session?.features?.includes("room-purpose-v1")&&hubClient().roomPurposeV1===true;
// M-3340: personal pins — a Hub that keeps them (room-pins-v1) and a client that can ask; an older Hub shows no Pin at all.
const roomPinsLive=()=>session?.features?.includes("room-pins-v1")===true&&typeof hubClient().roomPins==="function";
const roomsLive = () => { const c = hubClient(); return typeof c.roomsLive === "function" && c.roomsLive() === true; };
function LazyThisHub({ directory }) {
  const [C, setC] = useState(null), [stale, setStale] = useState(false);
  useEffect(() => { let live = true; import("./hub-this-hub.js").then((m) => { if (live) setC(() => m.ThisHubCard); }, (err) => { if (live && isStaleModuleError(err)) setStale(true); }); return () => { live = false; }; }, []);
  return stale ? html`<${StaleTabPrompt} />` : C ? html`<${C} directory=${directory} />` : null;
}
function LazyAssistantAdmin() {
  const [C, setC] = useState(null), [stale, setStale] = useState(false);
  useEffect(() => { let live = true; import("./hub-assistant-admin.js").then(m => { if (live) setC(() => m.HubAssistantAdmin); }, (err) => { if (live && isStaleModuleError(err)) setStale(true); }); return () => { live = false; }; }, []);
  return stale ? html`<${StaleTabPrompt} />` : C ? html`<${C} client=${hubClient()} />` : null;
}
/** #3298 S-89: Administration's sub-page (?view=groups: Group permissions), from the page's own address. */
function adminView() { try { return new URLSearchParams(location.search).get("view") || ""; } catch { return ""; } }
function sectionParam() { try { return new URLSearchParams(location.search).get("section") || ""; } catch { return ""; } }
function HubAdminPage({ groups = false, companyJoin = false, directory = false } = {}) {
  const assistantSession = useSession();
  const fullAdmin=assistantSession?.admin===true;
  const [view, reload] = useRead(() => hubClient().adminOverview());
  const canFleets=Array.isArray(view?.permissions)?view.permissions.includes("fleets.manage"):fullAdmin;
  const canJoin=Array.isArray(view?.permissions)?view.permissions.includes("join.manage"):fullAdmin;
  const [needsOnly, setNeedsOnly] = useState(false);   // M-3137: Connected fleets' "Needs update" filter
  const [canRecommend, setCanRecommend] = useState(false);   // M-3141: this Hub serves the recommended-version setting
  const [login, setLogin] = useState("");
  const [offer, setOffer] = useState(null);
  const [msg, setMsg] = useState(null);
  useEffect(() => { linkHubChatCss(); linkHubOwnerCss(); }, []);
  const create = async (e) => {
    e.preventDefault();
    // The button is always ready (a disabled one reads as grey, "broken" — Argon #16): an empty field just takes the focus.
    if (!login.trim()) { (typeof document !== "undefined" ? document.getElementById("hubOwnerLogin") : null)?.focus(); return; }
    setMsg(null);
    const r = await hubClient().createPairing(login.trim());
    if (!r.ok) { setMsg(errText(r)); return; }
    setOffer({ code: r.code, expiresAt: r.expiresAt, memberOrigin: r.memberOrigin, login: login.trim() }); setLogin(""); reload();
  };
  const approve = async (p) => {
    if (!(await confirmDialog({ message: hw("approveAsk", compareGroups(p.fingerprint)), confirmLabel: hw("approve") }))) return;
    setMsg(null);
    const r = await hubClient().approvePairing(p.id, p.fingerprint);
    // M-2988 #12: "denied" here is the owner — no longer eligible in the directory, or blocked from connecting a Fleet — not you.
    if (!r.ok) setMsg(r.code === "denied" && p.owner && p.owner.name ? newer("approveOwnerDenied", [p.owner.name], () => errText(r)) : errText(r));
    reload();
  };
  const fleetTitle = f => f.label || ho("fleetOf", f.owner ? f.owner.name : "—");
  const fleetDetail = (f, confirm = false) => {
    const details = [];
    if (Number.isFinite(f.createdAt)) details.push(t("hubFleetList.joined", when(f.createdAt)));
    if (confirm || f.status === "revoked" || !hasVersions(view.fleets)) {
      if (f.connected === true) details.push(t("hubFleetList.online"));
      else if (Number.isFinite(f.lastConnectedAt)) details.push(t("hubFleetList.lastConnected", when(f.lastConnectedAt)));
      else if (f.connected === false) details.push(t("hubFleetList.noConnection"));
    }
    const peers = view.fleets.filter(other => other.id !== f.id && fleetTitle(other) === fleetTitle(f));
    if (peers.length) {
      const prefix = f.id.slice(0, 8);
      const ambiguous = peers.some(other => other.id.startsWith(prefix));
      details.push("ID " + (confirm || ambiguous ? f.id : prefix));
    }
    return details;
  };
  const revoke = async (f) => {
    // M-2988 #16: name the Fleet as the list does, so one owner's two Fleets can be told apart.
    const who = f.owner ? f.owner.name : f.id;
    const message = typeof f.label === "string" && f.label ? newer("revokeFleetNamedAsk", [f.label, who], () => hw("revokeFleetAsk", who)) : hw("revokeFleetAsk", who);
    const detail = fleetDetail(f, true).join(" · ");
    if (!(await confirmDialog({ message: detail ? message + "\n" + detail : message, confirmLabel: hw("revoke"), danger: true }))) return;
    setMsg(null);
    const r = await hubClient().revokeFleet(f.id);
    if (!r.ok) setMsg(errText(r));
    reload();
  };
  const lead = html`<p class="s-page-lead hub-page-lead">${ho("adminLead")}</p>`;
  if (!view || (view.error && !view.fleets)) return html`<div class="col hub-owner hub-admin hub-admin-col">${lead}
    <div class="s-section-layout">${view?.error ? html`<${ErrorState} message=${view.error} onRetry=${reload} />`
      : html`<section class="card"><h3>${ho("pairSteps")}</h3><${Skeleton} variant="rows" lines=${3} /></section><section class="card"><${Skeleton} variant="rows" lines=${3} /></section>`}</div></div>`;
  const fleets = view.fleets || [], pairings = view.pairings || [];
  const anchorAsked = takeAdminAnchor();   // M-3162: Overview's "See Connected Fleets" / "Let colleagues join"
  const anchorSel = { fleets: "#hub-admin-fleets", join: '[data-entry="let-colleagues-join"]' }[anchorAsked];
  if (anchorSel) setTimeout(() => { try { document.querySelector(anchorSel)?.scrollIntoView?.({ block: "start" }); } catch { /* none */ } }, 0);
  const accessEntry = companyJoin && companyViews.companyJoinAdminEntryV1 === true && ownerEntryWords.ownerAdminEntryV1 === true;
  const ManualFrame = accessEntry ? "details" : "div";
  return html`<div class="col hub-owner hub-admin hub-admin-col">${lead}
    <div class="s-section-layout">
      ${/* S-297 (S-293 §3): People and Fleets — who can sign in, letting members connect Fleets (join codes, invitations),
          checking a person, people search, the recommended version, connected Fleets and manual pairing. The cards that
          were here and belong elsewhere moved: rooms, room assistant and personal agents to Features; sign-in length to
          This Hub; the Teams and Group permissions entries and the second This Hub card are gone (they are tabs now). */ ""}
      ${fullAdmin ? html`<${WhoCanSignInCard} directory=${directory} />` : null}
      ${canJoin && companyJoin ? html`<${CompanyJoinAdminCard} entry=${accessEntry} groups=${groups} />` : null}
      ${/* M-4143: ask the directory about one person now (found by the admin people search). */ ""}
      ${fullAdmin && groups && session?.features?.includes("person-directory-check-v1") && typeof hubClient().checkPersonWithDirectory === "function" && typeof hubClient().searchKnownPeople === "function" ? html`<${LazyRoomPart} load=${() => import("./hub-directory-check.js")} name="HubDirectoryCheckCard" props=${{ client: hubClient(), personPerms: session?.features?.includes("person-permissions-v1") === true }} />` : null}
      ${/* M-3975: the people list for search, on a Hub that offers it. */ ""}
      ${fullAdmin && session?.features?.includes("people-index-v1") ? html`<${LazyRoomPart} load=${() => import("./hub-people-index.js")} name="HubPeopleIndexCard" props=${{ client: hubClient() }} />` : null}
      ${view.error ? html`<${ErrorState} message=${view.error} onRetry=${reload} />` : null}
      ${msg ? html`<p class="err" role="alert">${msg}</p>` : null}
      ${/* M-3141 (versions spec §3.1): the recommended version, a small card above the list. */ ""}
      ${fullAdmin && hasVersions(fleets) ? html`<${RecommendedVersionCard} client=${hubClient()} onSaved=${reload} onAvailable=${setCanRecommend} />` : null}
      ${canFleets?html`<section class="card hub-fleet-list" id="hub-admin-fleets"><h3>${ho("pairedFleets", fleets.filter((f) => f.status !== "revoked").length)}</h3>
        ${/* M-3137 (versions spec §2.2): the summary line and its filter, when this Hub reports versions. */ ""}
        ${hasVersions(fleets) ? html`<${FleetVersionsSummary} fleets=${fleets} recommended=${view.recommendedVersion ?? null} canRecommend=${canRecommend} filtered=${needsOnly} onFilter=${setNeedsOnly} />` : null}
        ${/* M-3145 (§4.2): "Update {n} Fleets that allow it", while at least one qualifies. */ ""}
        ${hasUpdates(fleets) ? html`<${UpdateAllowedButton} fleets=${fleets} recommended=${view.recommendedVersion ?? null} revision=${view.recommendationRevision ?? 0} client=${hubClient()} onChanged=${reload} />` : null}
        ${fleets.length ? (() => {
          // Spec 1.2: the row's title is the Fleet's label (S1 overview), its subtitle the owner; active first, revoked folded.
          const row = (f) => html`<div key=${f.id} class="s-row hub-row" data-fleet=${f.id}>
            <${Avatar} name=${f.owner ? f.owner.name : "?"} size="sm" />
            <span class="hub-row-text"><strong>${fleetTitle(f)}</strong>${f.owner ? html`<small class="note">${personLink(f.owner.person, f.owner.name)}${f.owner.login ? html` · <code>${f.owner.login}</code>` : null}</small>` : null}${fleetDetail(f).map(text => html`<small class="note hub-fleet-detail">${text}</small>`)}</span>
            ${hasVersions(fleets) && f.status !== "revoked" ? html`<${FleetVersionCells} fleet=${f} recommended=${view.recommendedVersion ?? null} />` : null}
            ${hasUpdates(fleets) && f.status === "active" ? html`<${FleetUpdateCell} fleet=${f} recommended=${view.recommendedVersion ?? null} revision=${view.recommendationRevision ?? 0} client=${hubClient()} onChanged=${reload} />` : null}
            ${f.status === "active" ? html`<span class="tag ok">${ho("active")}</span><${Menu} label=${ho("rowMenu", f.label || (f.owner ? f.owner.name : f.id))} items=${[{ key: "revoke", label: ho("revokeItem"), icon: "trash", danger: true, onSelect: () => revoke(f) }]} />`
              : html`<span class="tag">${ho("revokedTag")}</span>`}
          </div>`;
          const current = fleets.filter((f) => f.status !== "revoked" && (!needsOnly || behind(f))).sort((a, b) => (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1));
          const revoked = fleets.filter((f) => f.status === "revoked");
          return html`${current.length ? html`<div class="hub-rows">${current.map(row)}</div>` : html`<p class="note">${ho("noFleets")}</p>`}
            ${revoked.length ? html`<details class="s-ui-disclosure hub-fleets-revoked"><summary>${t("hubFleetList.revoked", revoked.length)}</summary><div class="hub-rows">${revoked.map(row)}</div></details>` : null}`;
        })() : html`<p class="note">${ho("noFleets")}</p>`}
      </section>`:null}
      ${canJoin?html`<${ManualFrame} class=${accessEntry ? "s-ui-disclosure hub-admin-manual" : ""} open=${accessEntry && (!!offer || pairings.some(p => p.ownerConfirmed && !p.adminApproved))}>${accessEntry ? html`<summary>${ho("manualAdvanced")}</summary>` : null}<section class="card"><h3>${ho("pairSteps")}</h3>
        <ol class="hub-steps">
          <li class=${offer || pairings.length ? "done" : "now"}><div class="hub-step-body"><span><b>${ho("stepCode")}</b><small class="note">${ho("stepCodeHint")}</small></span>
            <form class="hub-step-form" onSubmit=${create}><label class="field"><span class="sr-only">${ho("ownerLogin")}</span><input id="hubOwnerLogin" placeholder=${ho("ownerLogin")} autocomplete="off" spellcheck=${false} autocapitalize="none" value=${login} onInput=${(e) => setLogin(e.target.value)} /></label>
              <button type="submit" class="btn btn-sm btn-primary">${ho("makeCode")}</button></form>
            ${offer ? html`<div class="hub-offer" role="status"><small class="note">${ho("codeFor", offer.login)}</small><code class="hub-code">${offer.code}</code><small class="note">${hw("expires", when(offer.expiresAt))}</small>
              ${offer.memberOrigin ? html`<div class="field"><span>${ho("memberAddress")}</span><span class="hub-origin"><code>${offer.memberOrigin}</code></span><small class="note">${ho("memberAddressHint")}</small></div>
                <button type="button" class="btn btn-sm" onClick=${async () => { const ok = await copyText(`${ho("memberAddress")}: ${offer.memberOrigin}\n${ho("codeFor", offer.login)}: ${offer.code}\n${hw("expires", when(offer.expiresAt))}`); toast(ho(ok ? "handoffCopied" : "handoffCopyFailed"), !ok); }}><${Icon} name="copy" size=${14} />${ho("copyHandoff")}</button>`
                : html`<small class="note">${ho("memberAddressMissing")}</small>`}</div>` : null}</div></li>
          <li class=${pairings.some((p) => p.ownerConfirmed) ? "done" : pairings.length ? "now" : ""}><div class="hub-step-body"><span><b>${ho("stepOwner")}</b><small class="note">${ho("stepOwnerHint")}</small></span></div></li>
          <li class=${pairings.some((p) => p.ownerConfirmed && !p.adminApproved) ? "now" : ""}><div class="hub-step-body"><span><b>${ho("stepApprove")}</b><small class="note">${ho("stepApproveHint")}</small></span></div></li>
        </ol>
        ${pairings.length ? html`<div class="hub-rows">${pairings.map((p) => html`<div key=${p.id} class="s-row hub-row">
          <${Avatar} name=${p.owner ? p.owner.name : "?"} size="sm" />
          <span class="hub-row-text"><strong>${p.owner ? personLink(p.owner.person, p.owner.name) : "—"}</strong>
            ${p.fingerprint ? html`<code class="hub-fp-groups">${compareGroups(p.fingerprint)}</code>` : html`<small class="note">${ho("codeUnusedYet")}</small>`}</span>
          ${p.adminApproved ? html`<span class="tag ok">${ho("approvedTag")}</span>`
            : p.ownerConfirmed ? html`<button type="button" class="btn btn-sm btn-primary" disabled=${!p.fingerprint} onClick=${() => approve(p)}>${ho("approveGo")}</button>`
            : html`<span class="tag warn">${ho("waitingOwner")}</span>`}
        </div>`)}</div>` : null}
      </section></${ManualFrame}>`:null}
    </div></div>`;
}

/** Tests only: forget the page's session view. */
export function resetHubSession() { session = undefined; reading = null; watchingEnd = false; sessionSubs.clear(); retireRooms(); unreadAt.clear(); seenAt.clear(); rowAt.clear(); hubComposer.forgetHubDrafts?.(); hubRoomThread.forgetHubOutbox?.(); }
