// The Test Room (scene actions v1): the person's own H5 scene runs in the preview origin's sandboxed /scene frame, and
// the agents act in it through the server's scene session. The page does three things, none of them the scene's:
// - it checks every message the scene sends (parseSceneMessage) and forwards only what the protocol allows, each
//   within its allowance (rateLimiter, stateSender);
// - it draws the dialogue itself, outside the frame: who is in the room, the transcript (createTalk, the same chat
//   the Office reads), the composer, the host lines, the "read" chips and the activity chips with their host Cancel;
// - it sends an interaction only on a real user activation (gestureGate), so a scene cannot talk to an agent by itself.
// The scene never receives a message text, a reply, or any API. With the scene's Agent signals switch on (off by default)
// it also hears when the agents in its room messaged each other (`traffic`) and when one was talked to or answered
// (`heard` / `answered`): names and times only (signalOf). Pure helpers are exported for the tests.
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, guestPage } from "/assets/app-store.js";
import { assetUrl } from "/assets/asset-url.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { safeMode } from "/assets/owner-css.js";
import "/assets/preview.js";
import { buildOrgView } from "./fleet-org.js";
import { createTalk } from "./fleet-office-talk.js";
import { supportsInstanceFeature } from "/assets/instance-nav.js";
import * as dialogueUI from "./fleet-test-room-dialogue.js";
import { characterThread, gestureOf, SceneDockedDialogue } from "./fleet-test-room-dialogue.js";
import { parseDialogueDock, phoneActionAllowed } from "./test-room-dialogue-protocol.js";

import * as sceneFeatures from "./test-room-features.js";
import { hasEnhancedDialogue, MAX_SCENE_SAVE_BYTES, MAX_SCENE_STATE_BYTES } from "./test-room-features.js";

register("testroom", {
  en: {
    name: "Test Room", intro: "Run one of your scenes with your agents in it. The agents can act in the scene, and you talk to them here.",
    scenes: "My scenes", none: "No scenes yet. Upload one below.", pick: "Pick a scene", run: "Run", stop: "Stop",
    del: "Delete scene", delConfirm: "Delete the scene “{0}”? Its saved state goes with it.", sha: "Version {0}",
    actions: "Scene actions", actionsHint: "Off: the agents cannot act in this scene.", packSet: "Skin pack set", packNone: "None (automatic)",
    signals: "Agent signals", signalsHint: "On: the scene hears when the agents in the room message each other, and when one is talked to or answers. Times only, never what was said.",
    sceneFeatures: "Scene compatibility", sceneFeaturesHint: "Changes apply the next time you run this scene.",
    err_scene_features: "Choose supported scene switches.",
    startupContext: "Extended startup information",
    startupSave: "Saved state under the save field",
    saveLimit: "Private save limit (bytes)", saveLimitHint: "Enter 0 for legacy state only. Enter 262144 for a 256 KiB private save.",
    err_scene_save_limit: "Enter a whole byte limit within the displayed range.",
    agentSave: "Let agents read the private save in scene actions",
    agentSaveHint: "Off by default. When on, agents in a scene turn can read the full private save. Turning this off stops future reads.",
    memberUpdates: "Live room member and state updates",
    visibilityUpdates: "Live scene visibility updates",
    talkOpenId: "Accept dialogue requests by member ID",
    assetBytes: "Return picture bytes under the bytes field",
    actionMessage: "Deliver actions as scene.action",
    talkDock: "Dock face-to-face dialogue inside the scene",
    talkPhone: "Show phone conversations inside the scene",
    talkAnchor: "Allow a scene to update its dialogue position",
    talkClose: "Allow a scene to close its active phone conversation",
    dialoguePhases: "Notify the scene when a conversation opens, sends or closes",
    talkResult: "Return dialogue request results",
    talkPhoneActions: "Send phone card button clicks to the scene",
    talkCharacter: "Keep conversations apart by the character an agent plays",
    multiPack: "Use the scene's pinned skin pack suite",
    assetCatalog: "Use a private scene asset library",
    sceneLibraryTitle: "Scene asset library",
    sceneLibraryEmpty: "No scene packs imported yet.",
    sceneLibraryRemove: "Remove this version",
    sceneLibraryRemoveConfirm: "Remove {0} at version {1} from this scene?",
    importScenePacks: "Import scene packs (.json)",
    importedScenePacks: "Imported {0} scene pack(s).",
    sceneLibraryBusy: "An asset upload is already in progress.",
    sceneLibraryQuota: "The asset library has reached its limit.",
    arrayParams: "Allow array action parameters and state fields",
    expandedEnums: "Allow expanded lists of values in scene actions and state",
    objectState: "Allow object, map, object-list and null scene state",
    durationParam: "Allow action durations from parameters",
    sceneEvents: "Accept declared scene events",
    stateLimit: "Scene state limit (bytes)",
    stateLimitHint: "Use 0 for the default 2,048-byte limit.",
    actionReceipt: "Wait for scene action acknowledgments",
    liveActionState: "Query the scene for current action state",
    actionCancel: "Send scene activity cancellation",
    upload: "Upload a scene", sceneName: "Name", sceneFile: "Scene file (.html)", manifestFile: "Manifest (.json)", uploadBtn: "Upload", uploading: "Uploading…",
    noAgents: "No agent can join yet. Turn on the agent’s Test Room switch in its settings (dashboard).",
    who: "Who is in the room", inRoom: "{0} in the room", startFirst: "Run the scene to talk to them here.",
    needName: "Give the scene a name.", needFiles: "Choose the scene file and the manifest.", badManifest: "The manifest file is not valid JSON.",
    setsTitle: "Pack sets", setsHint: "A set is one shared pack plus per-character packs, each pinned to its current version.",
    setName: "Set name", sharedPack: "Shared pack", characterPacks: "Per-character packs", createSet: "Create set", noSets: "No pack sets yet.",
    noPacks: "No skin packs yet.", delSet: "Delete set", setOk: "OK", setBroken: "Problem: {0}", needShared: "Choose a shared pack.", needSetName: "Give the set a name.",
    repin: "Use the current versions", repinTitle: "Use the current versions of “{0}”?",
    repinChanged: "These packs were replaced since the set was saved. Their new contents have not been checked by you: {0}.", repinMember: "{0} ({1} → {2})",
    repinDeleted: "Deleted, cannot be re-pinned, left as it is: {0}.", repinNothing: "No pack in this set has a newer version.", repinDone: "The set now uses the current versions.",
    acts: "Running now", dialogue: "Dialogue", pickAgent: "Choose who to talk to", you: "You", gestureLine: "(You did “{0}” to {1}.)", readChip: "Read the scene’s state",
    activityChip: "{0}: {1} · {2} left", cancel: "Cancel", resetSaved: "Reset saved state",
    resetConfirm: "Reset the saved state of this scene for everyone? Open scenes start again from the beginning.", resetDone: "The saved state was reset.",
    composer: "Say something to {0}…", send: "Send", notes: "Notes", dismiss: "Dismiss",
    view: "View", viewNormal: "Normal", viewFocus: "Focus", viewFull: "Full screen",
    viewFocusHint: "The scene fills the page; the scene list, settings and Fleet bars are hidden.",
    viewFullHint: "Only the scene, on the whole screen. Esc or Normal leaves it.",
    running: "Running", starting: "Starting the scene…", ended: "The scene session ended.", stopped: "Stopped.",
    startupTimeout: "The scene did not say it was ready within 10 seconds.", lost: "The connection to the scene was lost.",
    sceneError: "The scene reported: {0}", failed: "Could not do that ({0}).", previewOff: "Previews are not available here.",
    err_scene_manifest: "The manifest does not match the format.", err_scene_name: "The name is not valid.", err_scene_empty: "The scene file is empty.",
    err_too_large: "That file is too large.", err_test_room_person_only: "Only the person can use the Test Room.",
    err_boot: "The preview service restarted. Reload this page.", err_gesture: "Click in the scene first, then try again.",
    err_rate_limited: "Too many at once. Wait a moment.", err_unavailable: "That is not available.", err_network: "The server did not answer.",
    err_scene_session: "That scene session is gone.", err_forbidden: "Only an admin can do that.",
    err_interaction: "The agent cannot take that interaction.", err_session_ended: "The scene session ended.",
    err_character: "The scene does not have that character.",
    err_character_busy: "Still answering another character. Try again when that reply is done.",
    err_confirm: "The packs changed again since you looked. Try again to see the new list.",
  },
  "zh-TW": {
    name: "測試間", intro: "讓你的 Agent 進到你的場景裡。Agent 可以在場景中行動，你在這裡跟他們說話。",
    scenes: "我的場景", none: "還沒有場景，請在下方上傳。", pick: "選一個場景", run: "開始", stop: "停止",
    del: "刪除場景", delConfirm: "刪除場景「{0}」？它儲存的狀態也會一起刪除。", sha: "版本 {0}",
    actions: "場景行動", actionsHint: "關閉時，Agent 不能在這個場景裡行動。", packSet: "外觀包組合", packNone: "不指定（自動）",
    signals: "Agent 動態", signalsHint: "開啟時，場景會知道房間裡的 Agent 何時互相傳訊息、何時被搭話或回覆。只有時間，不含說了什麼。",
    sceneFeatures: "場景相容功能", sceneFeaturesHint: "下次執行此場景時套用。",
    err_scene_features: "請選擇支援的場景開關。",
    startupContext: "延伸開場資料",
    startupSave: "以 save 欄位提供已存狀態",
    saveLimit: "私人存檔上限（位元組）", saveLimitHint: "填 0 只使用原有狀態。填 262144 可開放 256 KiB 私人存檔。",
    err_scene_save_limit: "請在顯示範圍內填入整數位元組。",
    agentSave: "允許 Agent 透過場景行動讀取私人存檔",
    agentSaveHint: "預設關閉。開啟時，場景回合中的 Agent 可以讀取完整私人存檔。關閉後即停止後續讀取。",
    memberUpdates: "即時成員和狀態更新",
    visibilityUpdates: "即時場景可見性更新",
    talkOpenId: "接受以成員 ID 開啟對話",
    assetBytes: "以 bytes 欄位回傳圖片",
    actionMessage: "以 scene.action 傳遞場景行動",
    talkDock: "在場景內停靠面對面對話",
    talkPhone: "在場景內顯示手機聊天",
    talkAnchor: "允許場景更新對話位置",
    talkClose: "允許場景關閉自己的手機聊天",
    dialoguePhases: "回報對話開啟、送出與關閉",
    talkResult: "回報對話開啟結果",
    talkPhoneActions: "將手機卡片按鈕的點擊交給場景",
    talkCharacter: "依 Agent 扮演的角色分開對話",
    multiPack: "使用場景指定版本的外觀套組",
    assetCatalog: "使用場景專用素材庫",
    sceneLibraryTitle: "場景素材庫",
    sceneLibraryEmpty: "尚未匯入素材包。",
    sceneLibraryRemove: "移除此版本",
    sceneLibraryRemoveConfirm: "要從此場景移除 {0} 的版本 {1} 嗎？",
    importScenePacks: "匯入場景素材包（.json）",
    importedScenePacks: "已匯入 {0} 個場景素材包。",
    sceneLibraryBusy: "已有素材包正在匯入。",
    sceneLibraryQuota: "素材庫已達容量上限。",
    arrayParams: "允許陣列動作參數與狀態欄位",
    expandedEnums: "允許場景動作與狀態使用較長的選項清單",
    objectState: "允許物件、對照表、物件清單與空值（null）形式的場景狀態",
    durationParam: "允許由參數指定動作時長",
    sceneEvents: "接受已宣告的場景事件",
    stateLimit: "場景狀態上限（位元組）",
    stateLimitHint: "輸入 0 使用預設 2,048 位元組。",
    actionReceipt: "等待場景動作回執",
    liveActionState: "向場景查詢即時動作狀態",
    actionCancel: "通知場景取消活動",
    upload: "上傳場景", sceneName: "名稱", sceneFile: "場景檔（.html）", manifestFile: "清單檔（.json）", uploadBtn: "上傳", uploading: "上傳中…",
    noAgents: "還沒有 Agent 可以加入。請到該 Agent 的設定（儀表板）打開「測試間」開關。",
    who: "誰在房間裡", inRoom: "房間裡有 {0} 位", startFirst: "開始場景後，就能在這裡跟他們說話。",
    needName: "請替場景取個名字。", needFiles: "請選擇場景檔和清單檔。", badManifest: "清單檔不是有效的 JSON。",
    setsTitle: "外觀包組合", setsHint: "組合是一個共用外觀包，加上每個角色的外觀包，每個都固定在目前的版本。",
    setName: "組合名稱", sharedPack: "共用外觀包", characterPacks: "每個角色的外觀包", createSet: "建立組合", noSets: "還沒有組合。",
    noPacks: "還沒有外觀包。", delSet: "刪除組合", setOk: "正常", setBroken: "有問題：{0}", needShared: "請選擇共用外觀包。", needSetName: "請替組合取個名字。",
    repin: "改用目前的版本", repinTitle: "「{0}」要改用目前的版本嗎？",
    repinChanged: "這些外觀包在組合儲存後被換過，新內容你還沒看過：{0}。", repinMember: "{0}（{1} → {2}）",
    repinDeleted: "已刪除，無法改用新版本，維持原狀：{0}。", repinNothing: "這個組合裡沒有外觀包有新版本。", repinDone: "組合已改用目前的版本。",
    acts: "進行中", dialogue: "對話", pickAgent: "選擇要對話的 Agent", you: "你", gestureLine: "（你對{1}做了「{0}」）", readChip: "讀取場景的狀態",
    activityChip: "{0}：{1} · 剩 {2}", cancel: "取消", resetSaved: "重設已儲存的狀態",
    resetConfirm: "要重設這個場景大家已儲存的狀態嗎？開著的場景會從頭開始。", resetDone: "已重設儲存的狀態。",
    composer: "對 {0} 說…", send: "送出", notes: "註記", dismiss: "關閉",
    view: "檢視", viewNormal: "一般", viewFocus: "放大", viewFull: "全螢幕",
    viewFocusHint: "場景佔滿頁面，隱藏場景清單、設定和 Fleet 列。",
    viewFullHint: "整個螢幕只顯示場景。按 Esc 或「一般」離開。",
    running: "執行中", starting: "場景啟動中…", ended: "場景已結束。", stopped: "已停止。",
    startupTimeout: "場景 10 秒內沒有回報已準備好。", lost: "和場景的連線中斷了。",
    sceneError: "場景回報：{0}", failed: "沒辦到（{0}）。", previewOff: "這裡無法使用預覽。",
    err_scene_manifest: "清單格式不符。", err_scene_name: "名稱不合法。", err_scene_empty: "場景檔是空的。",
    err_too_large: "檔案太大。", err_test_room_person_only: "只有本人可以使用測試間。",
    err_boot: "預覽服務已重新啟動，請重新整理這個頁面。", err_gesture: "請先在場景裡點一下，再試一次。",
    err_rate_limited: "太頻繁了，請稍候。", err_unavailable: "無法使用。", err_network: "伺服器沒有回應。",
    err_scene_session: "這個場景已經結束。", err_forbidden: "只有管理員可以這樣做。",
    err_interaction: "這個 Agent 不能接受這個互動。", err_session_ended: "場景已結束。",
    err_character: "場景裡沒有這個角色。",
    err_character_busy: "對方還在回覆另一個角色，等那邊回完再試。",
    err_confirm: "你看過之後外觀包又被換過了，請再試一次查看新的清單。",
  },
});
const tr = (k, ...v) => t(`testroom.${k}`, ...v);
const JSON_HEADERS = { "Content-Type": "application/json" };
const STARTUP_MS = 10_000;
const ASSET_MAX_BYTES = 4 * 1024 * 1024;
const STATE_MAX_BYTES = 4096;
const NAME_MAX = 128;
const ID_RE = /^[a-z0-9_-]{1,40}$/;
const ACTION_REQUEST = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SESSION_RE = /^[A-Za-z0-9_-]{8,80}$/;
const ERROR_CODES = ["scene_features", "scene_save_limit", "scene_manifest", "scene_name", "scene_empty", "test_room_person_only", "boot", "gesture", "rate_limited", "unavailable", "network", "scene_session", "forbidden", "interaction", "session_ended", "confirm", "character", "character_busy"];

// ── Pure helpers (exported for tests) ──

export const testRoomName = () => tr("name");

/** The Test Room is offered on the dashboard only: not to a guest, not on a share link (/o/…), not in ?safe=1. */
export function testRoomShown() {
  try {
    if (guestPage() || safeMode()) return false;
    return !(globalThis.location && String(globalThis.location.pathname).startsWith("/o/"));
  } catch { return false; }
}

export const isPlainObject = (v) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const str = (v, max) => typeof v === "string" && v.length > 0 && v.length <= max;
const bounded = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

/** The size of a value as JSON, or Infinity when it cannot be one (a cycle, a bigint): such a value is refused. */
function jsonSize(v) {
  try { return JSON.stringify(v).length; } catch { return Infinity; }
}

const SCENE_MESSAGES = {
  "scene.event": ["id", "event", "period", "value"],
  "talk.anchor": ["id", "dock"], "talk.close": ["id"],
  "scene.action.result": ["request", "ok"], "scene.actions.state": ["request", "data"],
  save: ["req", "data"], state: ["data"], "activity.done": ["agent"], interact: ["agent", "id"], "asset.get": ["req", "name"], "talk.open": ["agent"], error: ["message"],
};

/**
 * One message from the scene, checked: a plain object with v 1, a known type and exactly its fields, each bounded.
 * Returns the checked message, or null (dropped silently). Membership (who is in the room, which interactions the
 * manifest declares) is the view's to check.
 */
export function parseSceneMessage(d, features = {}, saveEnabled = false, stateLimit = 0) {
  if (!isPlainObject(d) || d.v !== 1 || typeof d.type !== "string" || !Object.hasOwn(SCENE_MESSAGES, d.type)) return null;
  if (d.type === "talk.open" && (features.talkOpenId === true || hasEnhancedDialogue(features)) && Object.hasOwn(d, "id")) {
    // talkCharacter: which of the agent's characters the conversation is with (an id the manifest declares; the view checks).
    const keys = ["v", "type", "id", "req", "dock", ...(features.talkCharacter === true ? ["character"] : [])];
    if (Object.keys(d).some(k => !keys.includes(k)) ||
        !str(d.id, NAME_MAX) || (d.req !== undefined && !str(d.req, 64)) ||
        (d.character !== undefined && (typeof d.character !== "string" || !ID_RE.test(d.character)))) return null;
    if (hasEnhancedDialogue(features)) {
      const dock = parseDialogueDock(d.dock, features);
      return { type: "talk.open", agent: d.id, compatibility: true, req: d.req, dock, invalidDock: d.dock !== undefined && !dock,
        ...(d.character !== undefined ? { character: d.character } : {}) };
    }
    // The normal Test Room dialogue owns its layout. Accept an optional face placement hint without using it.
    if (d.dock !== undefined && (!isPlainObject(d.dock) ||
        Object.keys(d.dock).some(k => !["mode", "left", "top", "width", "height"].includes(k)) ||
        d.dock.mode !== "face" || ["left", "top", "width", "height"].some(k =>
          typeof d.dock[k] !== "number" || !Number.isFinite(d.dock[k]) || d.dock[k] < 0 || d.dock[k] > 1))) return null;
    return { type: "talk.open", agent: d.id, compatibility: true, req: d.req };
  }
  const allowed = SCENE_MESSAGES[d.type];
  if (Object.keys(d).some((k) => k !== "v" && k !== "type" && !allowed.includes(k))) return null;
  const fitsState = data => {
    if (!isPlainObject(data)) return false;
    if (!stateLimit) return jsonSize(data) <= STATE_MAX_BYTES;
    try { return new TextEncoder().encode(JSON.stringify(data)).byteLength <= stateLimit; }
    catch { return false; }
  };
  switch (d.type) {
    case "scene.event":
      return features.sceneEvents === true && str(d.id, NAME_MAX) && typeof d.event === "string" && ID_RE.test(d.event) &&
        str(d.period, 40) && typeof d.value === "string" && ID_RE.test(d.value)
        ? { type: d.type, id: d.id, event: d.event, period: d.period, value: d.value } : null;
    case "scene.action.result": return features.actionReceipt === true && typeof d.request === "string" &&
      ACTION_REQUEST.test(d.request) && typeof d.ok === "boolean" ? { type: d.type, request: d.request, ok: d.ok } : null;
    case "scene.actions.state": return features.liveActionState === true && typeof d.request === "string" &&
      ACTION_REQUEST.test(d.request) && fitsState(d.data)
      ? { type: d.type, request: d.request, data: d.data } : null;
    case "save": return saveEnabled && str(d.req, 64) && isPlainObject(d.data) ? { type: "save", req: d.req, data: d.data } : null;
    case "state": return fitsState(d.data) ? { type: "state", data: d.data } : null;
    case "activity.done": return str(d.agent, NAME_MAX) ? { type: "activity.done", agent: d.agent } : null;
    case "interact": return str(d.agent, NAME_MAX) && typeof d.id === "string" && ID_RE.test(d.id) ? { type: "interact", agent: d.agent, id: d.id } : null;
    case "asset.get": return typeof d.req === "string" && d.req.length <= 64 && str(d.name, 200) ? { type: "asset.get", req: d.req, name: d.name } : null;
    case "talk.anchor": {
      const dock = features.talkAnchor === true && str(d.id, NAME_MAX) ? parseDialogueDock(d.dock, features) : null;
      return dock ? { type: d.type, agent: d.id, dock } : null;
    }
    case "talk.close": return features.talkClose === true && str(d.id, NAME_MAX) ? { type: d.type, agent: d.id } : null;
    case "talk.open": return str(d.agent, NAME_MAX) ? { type: "talk.open", agent: d.agent } : null;
    case "error": return typeof d.message === "string" ? { type: "error", message: d.message.slice(0, 300) } : null;
    default: return null;
  }
}

/**
 * The gesture gate for in-scene interactions. offer() is true only when the page saw a real user activation (the
 * activation is on, the page is visible and focused) and no interaction has used this activation yet. poll() (the view
 * calls it on a short timer) sees the activation end, which is what lets the next click count. env: { navigator, document }.
 */
export function gestureGate(env) {
  let spent = false;
  const active = () => env.navigator?.userActivation?.isActive === true;
  const visible = () => env.document?.visibilityState === "visible" && env.document.hasFocus?.() === true;
  return {
    active: () => active() && visible(),
    offer() {
      if (!active()) { spent = false; return false; }
      if (spent || !visible()) return false;
      spent = true;
      return true;
    },
    poll() { if (!active()) spent = false; },
  };
}

/** Scene state for the session, at most one send per `gapMs`, the latest value wins (the scene may send often). */
export function stateSender({ send, gapMs = 500, now = () => Date.now(), later = (fn, ms) => setTimeout(fn, ms), cancel = (h) => clearTimeout(h) }) {
  let latest = null, has = false, last = -Infinity, timer = null;
  const flush = () => {
    timer = null;
    if (!has) return;
    const data = latest;
    has = false; latest = null; last = now();
    send(data);
  };
  return {
    offer(data) {
      latest = data; has = true;
      if (timer === null) timer = later(flush, Math.max(0, last + gapMs - now()));
    },
    close() { if (timer !== null) cancel(timer); timer = null; has = false; latest = null; },
  };
}

/** A sliding allowance: at most `max` calls in any `windowMs`; each call answers true when it is within it. */
export function rateLimiter(max, windowMs, now = () => Date.now()) {
  const seen = [];
  return () => {
    const at = now();
    while (seen.length && at - seen[0] >= windowMs) seen.shift();
    if (seen.length >= max) return false;
    seen.push(at);
    return true;
  };
}

/** Seconds as m:ss. */
export function formatRemaining(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The agents the server says may join a Test Room: { name, display }. Anything malformed is dropped. */
export function agentsOf(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((a) => isPlainObject(a) && str(a.name, NAME_MAX))
    .slice(0, 500)
    .map((a) => ({ name: a.name, display: str(a.display_name, NAME_MAX) ? a.display_name : a.name }));
}

/** A pack set's members: the shared pack first, then each character pack once, every one pinned at its sha. Null without a shared pack. */
export function packSetMembers(shared, characters) {
  if (!shared || typeof shared.id !== "string") return null;
  const seen = new Set([shared.id]);
  const out = [{ pack: shared.id, sha: shared.sha }];
  for (const p of characters) {
    if (p && typeof p.id === "string" && !seen.has(p.id)) { seen.add(p.id); out.push({ pack: p.id, sha: p.sha }); }
  }
  return out;
}

const SIGNAL_WORD = /^[a-z_]{1,20}$/;
/**
 * An agent-signal event from the server, as the scene may hear it: `traffic` between two agents in the room, or one in
 * the room `heard` / `answered`; names, kinds and times only. Anything else (an agent outside the room, a text, a
 * malformed time) is null and goes nowhere.
 */
export function signalOf(ev, roomIds) {
  if (!isPlainObject(ev) || typeof ev.at !== "number" || !Number.isFinite(ev.at)) return null;
  if (ev.type === "traffic") {
    if (!roomIds.has(ev.from) || !roomIds.has(ev.to) || typeof ev.kind !== "string" || !SIGNAL_WORD.test(ev.kind)
      || typeof ev.state !== "string" || !SIGNAL_WORD.test(ev.state)) return null;
    return { type: "traffic", from: ev.from, to: ev.to, kind: ev.kind, state: ev.state, at: ev.at };
  }
  if ((ev.type === "heard" || ev.type === "answered") && roomIds.has(ev.agent)) return { type: ev.type, agent: ev.agent, at: ev.at };
  return null;
}

/**
 * "Use the current versions": the server's plan ({ changed: [{pack, name, from, to}], deleted: [pack] }) as the confirm
 * dialog says it, and the confirmation it sends back ([{pack, sha}]: exactly the versions shown). Null when malformed.
 */
export function repinSummary(plan) {
  if (!isPlainObject(plan) || !Array.isArray(plan.changed) || !Array.isArray(plan.deleted)) return null;
  const changed = plan.changed.filter((c) => isPlainObject(c) && str(c.pack, NAME_MAX) && str(c.to, 128) && typeof c.from === "string");
  const deleted = plan.deleted.filter((d) => str(d, NAME_MAX));
  const short = (sha) => String(sha).slice(0, 12);
  const lines = [];
  if (changed.length) lines.push(tr("repinChanged", changed.map((c) => tr("repinMember", str(c.name, NAME_MAX) ? c.name : c.pack, short(c.from), short(c.to))).join(", ")));
  if (deleted.length) lines.push(tr("repinDeleted", deleted.join(", ")));
  if (!changed.length) lines.push(tr("repinNothing"));
  return { lines, confirm: changed.map((c) => ({ pack: c.pack, sha: c.to })), canRepin: changed.length > 0 };
}

/** The text for a failed request: the server's code in words, else its message, else the status. */
export function errorTextOf(d, status = 0) {
  if (status === 413) return tr("err_too_large");
  const code = isPlainObject(d) && typeof d.error === "string" ? d.error : "";
  if (ERROR_CODES.includes(code)) return tr(`err_${code}`);
  const msg = isPlainObject(d) ? (typeof d.message === "string" ? d.message : typeof d.detail === "string" ? d.detail : "") : "";
  return msg ? msg.slice(0, 300) : tr("failed", status || code || "?");
}

export function randomHex(bytes) {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A phone held sideways (test-room.css uses the same query): the page's header leaves little height under it. */
export const SHORT_TOUCH = "(pointer: coarse) and (max-height: 540px)";

/**
 * While a scene runs, the height its stage may take (`--tr-fit`, test-room.css): what the page's scrolling area under
 * its header shows, kept as that area changes. It is set on the stage (`.tr-stage` around `holder`, else `holder`), so
 * both the stage in Focus and the scene's frame inside it read it. On a phone held sideways the frame is drawn at most
 * that tall and brought to the top of that area once, so the whole scene is in view below the header, with no
 * scrolling. Elsewhere it is used only by Focus. The returned function undoes it.
 */
export function fitStage(holder, win = globalThis) {
  const stage = holder?.closest?.(".tr-stage") ?? holder;
  if (!stage?.style || typeof win.getComputedStyle !== "function") return () => {};
  let scroller = stage.parentElement;
  while (scroller && !/^(auto|scroll)$/.test(win.getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const measure = () => {
    const height = scroller ? scroller.clientHeight : (win.visualViewport?.height ?? win.innerHeight);
    if (Number.isFinite(height) && height > 0) stage.style.setProperty("--tr-fit", `${Math.floor(height)}px`);
    else stage.style.removeProperty("--tr-fit");
  };
  measure();
  // The scrolling area's own size changes are watched; with none (or no ResizeObserver), the window's.
  const observer = scroller && typeof win.ResizeObserver === "function" ? new win.ResizeObserver(measure) : null;
  observer?.observe(scroller);
  if (!observer) win.addEventListener?.("resize", measure);
  if (win.matchMedia?.(SHORT_TOUCH)?.matches) holder.scrollIntoView?.({ block: "start" });
  return () => {
    observer?.disconnect();
    if (!observer) win.removeEventListener?.("resize", measure);
    stage.style.removeProperty("--tr-fit");
  };
}

/** The Test Room's three views: normal (the page as it is), focus (the scene fills the panel; the scene list, the
 * settings, the page's intro and the Fleet bars are hidden) and full (the browser's full screen, the scene alone). */
export const VIEWS = ["normal", "focus", "full"];

/** Whether the page may offer full screen: an element that can ask for it in a document that allows it. */
export function fullScreenAvailable(doc = globalThis.document) {
  return !!(doc && doc.fullscreenEnabled === true && typeof doc.documentElement?.requestFullscreen === "function");
}

/** The class of the page's root for a view: switching views only changes classes, never the tree, so the scene's
 * frame stays where it is (moving a frame would load it again) and the run keeps its state. `docksTalk`: the scene
 * draws both kinds of dialogue itself, so the page's dialogue panel can go in focus and full. */
export function viewClass(view, docksTalk) {
  const v = VIEWS.includes(view) ? view : "normal";
  return `tr-page tr-view-${v}${docksTalk && v !== "normal" ? " tr-talk-docked" : ""}`;
}

/** The preview's address for the Test Room: { origin, bootId } as the server gave it, else null. */
export function previewOf(v) {
  return isPlainObject(v) && typeof v.bootId === "string" && typeof v.origin === "string" ? { origin: v.origin, bootId: v.bootId } : null;
}

async function api(path, init = {}) {
  try {
    const r = await fetch(path, { credentials: "same-origin", ...init, headers: { ...(init.body ? JSON_HEADERS : {}), ...(init.headers || {}) } });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: "network" } };
  }
}

// ── The run: one scene session, from the frame's "ready" to the close ──

function sceneActionRequestId() {
  const hex = randomHex(16);
  const variant = (8 | (parseInt(hex[16], 16) & 3)).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

function compatibilityCapabilities(features, actions) {
  return [
    ...(features.memberUpdates === true ? ["members", "state"] : []),
    ...(features.visibilityUpdates === true ? ["env"] : []),
    ...(features.talkOpenId === true || hasEnhancedDialogue(features) ? ["talk.open"] : []),
    ...(features.talkAnchor === true ? ["talk.anchor"] : []),
    ...(features.talkPhone === true ? ["talk.phone"] : []),
    ...(features.assetBytes === true ? ["asset.get"] : []),
    ...((actions && [features.actionMessage, features.actionReceipt, features.liveActionState, features.actionCancel].includes(true) || features.sceneEvents === true) ? ["scene.actions"] : []),
  ];
}

/**
 * Runs one scene. deps: { scene (id, name, html, manifest, persists), members ([{id, name, state}]), preview (AgendPreview:
 * mountScene, availability), fetch, mount(frame) (puts the frame on the page), emit(event), gate }. The session is opened
 * with the boot id the frame's own "ready" message carries.
 * Events for the view: status, session, line, read, notice, activity, activity.end, talk.open, reset.
 * Returns { stop(), cancel(agent), session() }.
 */
export function createRun({ scene, members, preview, fetch: f, mount, emit, gate, now = () => Date.now() }) {
  const roomIds = new Set(members.map((m) => m.id));
  const features = scene.features ?? {};
  const enhancedDialogue = hasEnhancedDialogue(features);
  const reportTalkResult = features.talkResult === true || features.talkOpenId === true;
  const sceneMembers = list => list.map(({ id, name, state }) => ({ id, name, state }));
  let currentMembers = sceneMembers(members);
  const isVisible = () => globalThis.document?.visibilityState !== "hidden";
  const onVisibility = () => post({ type: "env", visible: isVisible() });
  const interactionIds = new Set((scene.manifest?.interactions || []).map((x) => x.id));
  // talkCharacter: the characters the manifest declares (checked at upload), each with the name the dialogue shows.
  const characters = (Array.isArray(scene.manifest?.characters) ? scene.manifest.characters : [])
    .filter((c) => isPlainObject(c) && typeof c.id === "string" && ID_RE.test(c.id) && typeof c.label === "string" && c.label.trim())
    .map((c) => ({ id: c.id, label: c.label.slice(0, 40) }));
  const frame = preview.mountScene(globalThis.document);
  const abort = new AbortController();
  const timers = { startup: 0, gate: 0, pause: 0 };
  const allowTalk = rateLimiter(1, 1000, now), allowAsset = rateLimiter(60, 1000, now);
  const allowSceneEvent = rateLimiter(12, 60_000, now);
  const allowAnchor = rateLimiter(10, 1000, now), allowClose = rateLimiter(4, 1000, now), allowPhoneAction = rateLimiter(4, 1000, now);
  let activeDialogue = null, openingDialogue = null, dialogueSerial = 0;
  const sendState = stateSender({ send: (data) => { if (session) void sessionPost("state", { data }).catch(() => {}); } });
  const actionReplies = new Map();
  let session = "", port = null, ready = false, stopped = false, cursor = 0, failures = 0, saveBytes = 0, stateLimit = 0, saving = false;

  const sessionPost = (path, body, headers = {}) => f(`/ui/scene-sessions/${session}/${path}`, {
    method: "POST", credentials: "same-origin", signal: abort.signal, headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body),
  });
  const post = (msg, transfer = []) => {
    if (!port) return;
    try { port.postMessage({ v: 1, ...msg }, transfer); } catch { /* the scene is gone */ }
  };
  const pause = (ms) => new Promise((resolve) => { timers.pause = setTimeout(resolve, ms); });
  const safe = (v, max) => bounded(v, max);

  function teardown() {
    if (activeDialogue) closeDialogue(activeDialogue.token, true);
    openingDialogue = null;
    stopped = true;
    clearTimeout(timers.startup); clearInterval(timers.gate); clearTimeout(timers.pause);
    sendState.close();
    for (const { timer } of actionReplies.values()) clearTimeout(timer);
    actionReplies.clear();
    globalThis.removeEventListener?.("message", onWin);
    globalThis.removeEventListener?.("pagehide", onHide);
    if (features.visibilityUpdates === true) globalThis.document?.removeEventListener("visibilitychange", onVisibility);
    try { port?.close(); } catch { /* closed */ }
    port = null;
    abort.abort();
    frame.remove();
  }
  function finish(kind, note = "") {
    if (stopped) return;
    const sid = session;
    session = "";
    teardown();
    if (sid && kind !== "ended") {
      void f(`/ui/scene-sessions/${sid}/close`, { method: "POST", credentials: "same-origin", headers: JSON_HEADERS, body: "{}" }).catch(() => {});
    }
    emit({ type: "status", status: kind, note });
  }
  /** The tab is going away: the close is sent as a beacon (no headers, so the server ends the session on its own clock too). */
  function onHide() {
    if (stopped || !session) return;
    const sid = session;
    session = "";
    teardown();
    try { globalThis.navigator?.sendBeacon?.(`/ui/scene-sessions/${sid}/close`, new Blob(["{}"], { type: "application/json" })); } catch { /* none */ }
  }

  async function openSession(boot) {
    let r, d;
    try {
      r = await f("/ui/scene-sessions", { method: "POST", credentials: "same-origin", signal: abort.signal, headers: JSON_HEADERS, body: JSON.stringify({ scene: scene.id, boot, members: [...roomIds] }) });
      d = await r.json().catch(() => ({}));
    } catch { if (!stopped) finish("failed", tr("err_network")); return; }
    if (stopped) return;
    if (!r.ok || !isPlainObject(d) || typeof d.session !== "string" || !SESSION_RE.test(d.session)) { finish("failed", errorTextOf(d, r.status)); return; }
    if (Array.isArray(d.members) && (features.startupContext === true || features.memberUpdates === true || features.talkOpenId === true || features.actionMessage === true || enhancedDialogue)) {
      const admitted = new Set(d.members);
      for (const id of roomIds) if (!admitted.has(id)) roomIds.delete(id);
      currentMembers = currentMembers.filter(m => roomIds.has(m.id));
    }
    if (features.memberUpdates === true || enhancedDialogue) currentMembers = authorizedRoster(d.roster);
    session = d.session;
    if ((features.multiPack === true || features.assetCatalog === true) && scene.sha256 !== d.scene?.sha256) {
      finish("failed", tr("err_unavailable")); return;
    }
    emit({ type: "session", session });
    if (Number.isSafeInteger(d.scene?.saveBytes) && d.scene.saveBytes >= 2 && d.scene.saveBytes <= MAX_SCENE_SAVE_BYTES) {
      saveBytes = d.scene.saveBytes;
    }
    if (Number.isSafeInteger(d.scene?.stateBytes) && d.scene.stateBytes >= 2048 && d.scene.stateBytes <= MAX_SCENE_STATE_BYTES) {
      stateLimit = d.scene.stateBytes;
    }
    handOff(d.saved, d.pack, d.scene?.actions === true, d.save);
    void poll();
  }

  /** The scene gets its html and one port; the first thing on the port is init. */
  function handOff(saved, pack, actions, save) {
    const chan = new MessageChannel();
    port = chan.port1;
    port.onmessage = (e) => onScene(e.data);
    frame.contentWindow.postMessage({ v: 1, type: "scene", ch: randomHex(16), html: scene.html }, "*", [chan.port2]);
    const caps = compatibilityCapabilities(features, actions);
    if (saveBytes) caps.push("save");
    post({
      type: "init", scene: { id: scene.id, name: scene.name },
      members: currentMembers, manifest: scene.manifest, saved: saved ?? null,
      ...(features.startupContext === true ? { mode: "live", visible: isVisible() } : features.talkPhone === true ? { mode: "live" } : {}),
      ...(features.startupContext === true || features.multiPack === true || features.assetCatalog === true ? { pack: pack ?? null } : {}),
      ...(features.startupContext === true || caps.length ? { caps } : {}),
      ...(saveBytes ? { save: save ?? null } : features.startupSave === true ? { save: saved ?? null } : {}),
    });
    if (features.visibilityUpdates === true) {
      globalThis.document?.addEventListener("visibilitychange", onVisibility);
      if (features.startupContext !== true) onVisibility();
    }
    emit({ type: "status", status: "running", note: "" });
  }

  function authorizedRoster(list) {
    if (!Array.isArray(list)) return [];
    const incoming = new Map(list.filter(m => isPlainObject(m) && roomIds.has(m.id) &&
      typeof m.name === "string" && typeof m.state === "string").map(m => [m.id, m]));
    return sceneMembers([...roomIds].flatMap(id => incoming.has(id) ? [incoming.get(id)] : []));
  }

  function updateMembers(list) {
    const next = authorizedRoster(list);
    if (features.memberUpdates === true) {
      if (next.length !== currentMembers.length || next.some((m, i) =>
        m.id !== currentMembers[i].id || m.name !== currentMembers[i].name)) post({ type: "members", members: next });
      else for (const [i, m] of next.entries()) {
        if (m.state !== currentMembers[i].state) post({ type: "state", id: m.id, state: m.state });
      }
    }
    currentMembers = next;
    if (activeDialogue && !currentMembers.some(member => member.id === activeDialogue.agent)) closeDialogue(activeDialogue.token, true);
  }

  async function poll() {
    while (!stopped && session) {
      let r;
      try {
        r = await f(`/ui/scene-sessions/${session}/events?after=${cursor}`, { credentials: "same-origin", signal: abort.signal });
      } catch {
        if (stopped) return;
        if (++failures > 5) { finish("failed", tr("lost")); return; }
        await pause(1000);
        continue;
      }
      if (stopped) return;
      if (r.status === 410) { finish("ended", tr("ended")); return; }
      if (!r.ok) {
        if (++failures > 5) { finish("failed", errorTextOf({}, r.status)); return; }
        await pause(1000);
        continue;
      }
      failures = 0;
      const d = await r.json().catch(() => null);
      if (!isPlainObject(d) || !Array.isArray(d.events)) { await pause(1000); continue; }
      if (Number.isSafeInteger(d.next) && d.next > cursor) cursor = d.next;
      if (features.memberUpdates === true || enhancedDialogue) updateMembers(d.roster);
      for (const ev of d.events) handleEvent(ev);
    }
  }

  /** What the server says happened, forwarded to the scene in the protocol's shape (the label stays with the page). */
  function handleEvent(ev) {
    if (!isPlainObject(ev)) return;
    const agent = typeof ev.agent === "string" ? ev.agent : "";
    const inRoom = roomIds.has(agent) && (ev.type === "activity.end" || features.memberUpdates !== true ||
      currentMembers.some(member => member.id === agent));
    switch (ev.type) {
      case "action.request":
        if (inRoom && features.actionReceipt === true && typeof ev.action === "string") {
          const args = isPlainObject(ev.args) ? ev.args : {};
          const values = Object.values(args);
          const arg = values.length === 1 ? values[0] : values.length ? args : undefined;
          awaitSceneReply(ev.request, "action");
          post({ type: "scene.action", id: agent, action: ev.action, arg, request: ev.request });
        }
        return;
      case "state.query":
        if (inRoom && features.liveActionState === true) {
          awaitSceneReply(ev.request, "state");
          post({ type: "scene.actions.query", id: agent, request: ev.request });
        }
        return;
      case "action.cancel":
        if (inRoom && features.actionCancel === true) post({ type: "scene.action.cancel", id: agent });
        return;
      case "activity.start":
        if (inRoom && features.actionReceipt === true) emit({ type: "activity", agent, action: ev.action,
          label: safe(ev.label, 60), remaining: Number(ev.remaining_s) || 0, at: now() });
        return;
      case "act":
        if (!inRoom || typeof ev.action !== "string") return;
        {
          const args = isPlainObject(ev.args) ? ev.args : {};
          if (features.actionMessage === true) {
            const values = Object.values(args);
            const arg = values.length === 1 ? values[0] : values.length ? args : undefined;
            post({ type: "scene.action", id: agent, action: ev.action, arg, request: sceneActionRequestId() });
          } else post({ type: "act", agent, action: ev.action, args });
        }
        if (isPlainObject(ev.activity)) {
          emit({ type: "activity", agent, action: ev.action, label: safe(ev.label, 60), remaining: Number(ev.activity.remaining_s) || 0, at: now() });
        }
        return;
      case "activity.end":
        if (!inRoom || typeof ev.action !== "string") return;
        post({ type: "activity.end", agent, action: ev.action, reason: safe(ev.reason, 20) });
        emit({ type: "activity.end", agent, action: ev.action });
        return;
      case "read":
        if (inRoom) emit({ type: "read", agent, text: safe(ev.text, 20000) });
        return;
      case "line": {   // the host's own line for an interaction: the declared label, worded here in the page's language
        // talkCharacter: the character the gesture was to (one the manifest declares), and the name the line uses.
        const character = typeof ev.character === "string" ? characters.find(c => c.id === ev.character) : undefined;
        if (inRoom && typeof ev.gesture === "string") emit({ type: "line", agent, gesture: safe(ev.gesture, 80), messageId: typeof ev.messageId === "string" ? safe(ev.messageId, 80) : "",
          ...(character ? { character: character.id, characterName: character.label } : {}) });
        return;
      }
      case "state.reset":
        post({ type: "state.reset" });
        emit({ type: "reset" });
        return;
      case "traffic": case "heard": case "answered": {   // agent signals: names and times only, never text
        const sig = signalOf(ev, roomIds);
        if (sig) post(sig);
        return;
      }
      default:
    }
  }

  function awaitSceneReply(request, kind) {
    if (typeof request !== "string" || !ACTION_REQUEST.test(request) || actionReplies.has(request)) return;
    const timer = setTimeout(() => actionReplies.delete(request), 3_000);
    actionReplies.set(request, { kind, timer });
  }

  function acceptSceneReply(request, reply) {
    const expected = actionReplies.get(request);
    if (!expected || expected.kind !== reply.kind) return;
    clearTimeout(expected.timer);
    actionReplies.delete(request);
    void sessionPost("reply", { request, reply }).catch(() => {});
  }

  const dialoguePhase = (dialogue, phase) => {
    if (features.dialoguePhases === true) post({ type: "dialogue", id: dialogue.agent, phase, ...(dialogue.character ? { character: dialogue.character } : {}) });
  };

  function closeDialogue(token, force = false) {
    const dialogue = activeDialogue;
    if (!dialogue || (token !== undefined && dialogue.token !== token)) return;
    if (dialogue.sending && !force) { dialogue.closeRequested = true; return; }
    activeDialogue = null;
    dialoguePhase(dialogue, "closed");
    emit({ type: "dialogue.view", dialogue: null });
  }

  function beginDialogueSend(token) {
    const dialogue = activeDialogue;
    if (!dialogue || dialogue.token !== token || dialogue.sending || dialogue.closeRequested ||
        (dialogue.dock?.mode === "phone" && !dialogue.dock.canWrite)) return null;
    dialogue.sending = true;
    return (ok) => {
      if (activeDialogue !== dialogue) return;
      dialogue.sending = false;
      if (ok) dialoguePhase(dialogue, "sent");
      if (dialogue.closeRequested) closeDialogue(dialogue.token);
    };
  }

  async function openDockedDialogue(m) {
    const member = currentMembers.find(candidate => candidate.id === m.agent);
    const answer = (reason, ok = false) => {
      if (reportTalkResult && m.req && !stopped) post({ type: "talk.result", req: m.req, id: member?.id ?? null, ok, reason });
    };
    if (!session || !member || !roomIds.has(m.agent)) { answer("unknown"); return; }
    if (m.invalidDock) { answer("dock"); return; }
    // talkCharacter: one of the characters the manifest declares (the server checks it again before any history or send).
    const byCharacter = features.talkCharacter === true;
    const character = m.character !== undefined ? characters.find(c => c.id === m.character) : null;
    if (m.character !== undefined && !character) { answer("character"); return; }
    const mode = m.dock?.mode ?? "plain";
    const previous = activeDialogue;
    if (previous?.agent === m.agent && (previous.dock?.mode ?? "plain") === mode &&
        (previous.character ?? null) === (character?.id ?? null)) { answer("open", true); return; }
    if (previous?.dock || openingDialogue) { answer("busy"); return; }
    // Consecutive taps in a focused iframe may share a browser activation window.
    const activeInFrame = globalThis.document?.activeElement === frame && gate.active?.() === true;
    if (!isVisible() || !(gate.offer() || activeInFrame)) { answer("gesture"); return; }
    if (!allowTalk()) { answer("rate"); return; }
    const requested = {};
    openingDialogue = requested;
    try {
      const r = await sessionPost("dialogue", { agent: m.agent, mode, ...(character ? { character: character.id } : {}) });
      const result = r.ok && (await r.json()).ok === true;
      if (stopped || openingDialogue !== requested) return;
      if (!result || !currentMembers.some(candidate => candidate.id === m.agent)) { answer("unknown"); return; }
      if (!isVisible()) { answer("gesture"); return; }
      if (previous && activeDialogue === previous) closeDialogue(previous.token, true);
      activeDialogue = { agent: m.agent, name: character?.label ?? member.name, dock: m.dock, token: ++dialogueSerial,
        ...(byCharacter ? { byCharacter: true, character: character?.id ?? null } : {}) };
      if (!m.dock) emit({ type: "talk.open", agent: m.agent });
      emit({ type: "dialogue.view", dialogue: { ...activeDialogue } });
      dialoguePhase(activeDialogue, "open");
      answer("opened", true);
    } catch { answer("unavailable"); }
    finally { if (openingDialogue === requested) openingDialogue = null; }
  }

  /** What the scene asks, each request checked (parseSceneMessage) and within its membership and allowance. */
  function onScene(d) {
    const m = parseSceneMessage(d, features, saveBytes > 0, stateLimit);
    if (!m || stopped) return;
    switch (m.type) {
      case "scene.event":
        if (isVisible() && roomIds.has(m.id) && currentMembers.some(member => member.id === m.id) && allowSceneEvent()) {
          void sessionPost("event", { id: m.id, event: m.event, period: m.period, value: m.value }).then(async r => {
            const result = await r.json();
            if (r.ok && result.ok === true && !stopped && isVisible()) {
              post({ type: "scene.event.accepted", id: m.id, event: m.event, period: m.period });
            }
          }).catch(() => {});
        }
        return;
      case "scene.action.result": acceptSceneReply(m.request, { kind: "action", ok: m.ok }); return;
      case "scene.actions.state": acceptSceneReply(m.request, { kind: "state", data: m.data }); return;
      case "save": void writeSave(m); return;
      case "state": sendState.offer(m.data); return;
      case "activity.done":
        if (roomIds.has(m.agent)) void sessionPost("activity", { agent: m.agent, end: "done" }).catch(() => {});
        return;
      case "interact": void interact(m); return;
      case "asset.get": void asset(m); return;
      case "talk.anchor": {
        const dialogue = activeDialogue;
        if (dialogue?.agent === m.agent && dialogue.dock?.mode === m.dock.mode && allowAnchor()) {
          dialogue.dock = m.dock;
          emit({ type: "dialogue.view", dialogue: { ...dialogue } });
        }
        return;
      }
      case "talk.close":
        if (activeDialogue?.agent === m.agent && activeDialogue.dock?.mode !== "face" && allowClose()) {
          closeDialogue(activeDialogue.token);
        }
        return;
      case "talk.open": {
        if (!m.compatibility) {
          if (roomIds.has(m.agent) && allowTalk()) emit({ type: "talk.open", agent: m.agent });
          return;
        }
        if (enhancedDialogue) { void openDockedDialogue(m); return; }
        const known = roomIds.has(m.agent) && currentMembers.some(member => member.id === m.agent);
        const reason = !known ? "unknown" : !gate.offer() ? "gesture" : !allowTalk() ? "rate" : "opened";
        if (reason === "opened") emit({ type: "talk.open", agent: m.agent });
        if (m.req) post({ type: "talk.result", req: m.req, id: known ? m.agent : null, ok: reason === "opened", reason });
        return;
      }
      case "error": emit({ type: "notice", text: tr("sceneError", m.message) }); return;
      default:
    }
  }

  /**
   * A click in the scene: only with the person's own activation, once per activation (the gate). It goes through the
   * chat's send as an interaction (no text); the reply is a host line. A 410 means the session is over.
   */
  async function interact(m) {
    if (!roomIds.has(m.agent) || !interactionIds.has(m.id) || !gate.offer()) return;
    // talkCharacter: a gesture while a dialogue with one of the agent's characters is open is to that character.
    const character = activeDialogue?.agent === m.agent && activeDialogue.character ? activeDialogue.character : null;
    try {
      const r = await f("/ui/send", {
        method: "POST", credentials: "same-origin", signal: abort.signal,
        headers: { ...JSON_HEADERS, "X-Agend-Scene-Gesture": "1" },
        body: JSON.stringify({ instance: m.agent, message: "", clientId: randomHex(16), scene: { session, interaction: m.id, ...(character ? { character } : {}) } }),
      });
      const d = await r.json().catch(() => ({}));
      if (stopped) return;
      if (r.ok && d.sent === true) {
        return;   // the host line arrives as the session's "line" event, once
      }
      if (r.status === 410) { finish("ended", tr("ended")); return; }
      emit({ type: "notice", text: errorTextOf(d, r.status) });
    } catch { if (!stopped) emit({ type: "notice", text: errorTextOf({}, 0) }); }
  }

  async function writeSave({ req, data }) {
    let ok = false;
    if (!saving) {
      saving = true;
      try {
        const text = JSON.stringify(data);
        if (new TextEncoder().encode(text).byteLength <= saveBytes) {
          const r = await sessionPost("save", { data });
          ok = r.ok && (await r.json()).ok === true;
        }
      } catch { /* report failure over the scene port */ }
      finally { saving = false; }
    }
    if (!stopped) post({ type: "saved", req, ok });
  }

  const assetPath = name => {
    const version = features.multiPack === true || features.assetCatalog === true ? `&v=${encodeURIComponent(scene.sha256)}` : "";
    return `/ui/scenes/${scene.id}/asset?name=${encodeURIComponent(name)}${version}`;
  };

  /** A picture the scene asks for: the scene's own asset (never another scene's), or a plain "unavailable". */
  async function asset(m) {
    const unavailable = (missing = "unavailable") => post(features.assetBytes === true
      ? { type: "asset", req: m.req, name: m.name, bytes: null, missing }
      : { type: "asset", req: m.req, ok: false, error: "unavailable" });
    if (!allowAsset()) { unavailable(); return; }
    try {
      const r = await f(assetPath(m.name), { credentials: "same-origin", signal: abort.signal });
      let missing;
      if (!r.ok && (features.multiPack === true || features.assetCatalog === true)) {
        const data = await r.json().catch(() => null);
        if (str(data?.missing, 50)) missing = data.missing;
      }
      const buf = r.ok ? await r.arrayBuffer() : null;
      if (stopped) return;
      if (buf && buf.byteLength <= ASSET_MAX_BYTES) {
        post(features.assetBytes === true
          ? { type: "asset", req: m.req, name: m.name, bytes: buf }
          : { type: "asset", req: m.req, ok: true, mime: r.headers.get("content-type") || "application/octet-stream", data: buf }, [buf]);
      } else unavailable(missing);
    } catch { if (!stopped) unavailable(); }
  }

  const onWin = (e) => {
    if (ready || stopped || !frame.contentWindow || e.source !== frame.contentWindow || e.origin !== "null") return;
    const d = e.data;
    if (!isPlainObject(d) || d.v !== 1 || d.type !== "ready" || d.ch !== null || typeof d.boot !== "string") return;
    ready = true;
    clearTimeout(timers.startup);
    void openSession(d.boot);
  };

  mount(frame);
  globalThis.addEventListener?.("message", onWin);
  globalThis.addEventListener?.("pagehide", onHide);
  timers.startup = setTimeout(() => { if (!ready) finish("failed", tr("startupTimeout")); }, STARTUP_MS);
  timers.gate = setInterval(() => gate.poll(), 200);
  emit({ type: "status", status: "starting", note: "" });

  return {
    stop: () => finish("stopped", tr("stopped")),
    /** The host's own Cancel on an activity chip. */
    cancel: (agent) => { if (session && roomIds.has(agent)) void sessionPost("activity", { agent, end: "cancel" }).catch(() => {}); },
    session: () => session,
    closeDialogue, beginDialogueSend,
    phoneAction: (token, action, key, trusted) => {
      const dialogue = activeDialogue;
      if (trusted !== true || features.talkPhoneActions !== true || !dialogue || dialogue.token !== token ||
          dialogue.closeRequested || !isVisible() || !phoneActionAllowed(dialogue.dock, action, key) || !allowPhoneAction()) return;
      post({ type: "talk.phone-action", id: dialogue.agent, action, key });
    },
    dialogueFont: async (token, name, signal) => {
      const { SCENE_FONT_BYTES } = sceneFeatures;
      if (!Number.isSafeInteger(SCENE_FONT_BYTES)) return null;
      const dialogue = activeDialogue;
      if (!dialogue || (features.assetCatalog !== true && features.multiPack !== true && !scene.packSet) || dialogue.token !== token ||
          dialogue.dock?.mode !== "face" || dialogue.dock.style?.fontFile !== name || !allowAsset()) return null;
      const r = await f(assetPath(name) + "&kind=font", {
        credentials: "same-origin", mode: "same-origin", redirect: "error", signal,
      });
      if (!r.ok || r.headers.get("content-type") !== "font/woff2" ||
          Number(r.headers.get("content-length")) > SCENE_FONT_BYTES) return null;
      const bytes = await r.arrayBuffer();
      return !stopped && activeDialogue === dialogue && dialogue.dock.style?.fontFile === name &&
        bytes.byteLength <= SCENE_FONT_BYTES ? bytes : null;
    },
    dialoguePicture: async (token, name) => {
      const dialogue = activeDialogue;
      if (!dialogue || dialogue.token !== token || dialogue.dock?.avatar?.name !== name || !allowAsset()) return null;
      const r = await f(assetPath(name), { credentials: "same-origin", signal: abort.signal });
      const blob = r.ok ? await r.blob() : null;
      return activeDialogue === dialogue && blob && blob.size <= ASSET_MAX_BYTES ? blob : null;
    },
  };
}

// ── The view ──

const NAME_OF = (members, id) => { const m = members.find((x) => x.id === id); return m ? m.name : id; };

/**
 * One dialogue row list for an agent: its messages, with the host's lines and chips after the message they follow. An
 * interaction's line (`of`: the web message id the agent was given) takes that message's place: the person sees the
 * narration in their language, never the sentence written for the agent.
 */
// The sentence web-api.ts writes for the agent when the person makes a gesture (gestureOf reads it). A copy that comes
// back from the chat's history (after a reload) has no "line" event of this page to stand in for it, so it is drawn as
// the same narration.

export function transcriptRows(agent, msgs, log, narrate, dialogue) {
  const after = new Map(), tail = [], instead = new Map();
  const keys = new Set(msgs.map((m) => m.key));
  const sent = new Set(msgs.filter((m) => m.role === "user" && m.messageId).map((m) => m.messageId));
  // talkCharacter: a gesture's line belongs to the conversation with the character it was to (none: the agent's own).
  const own = dialogue?.byCharacter ? (dialogue.character ?? null) : undefined;
  for (const it of log) {
    if (it.agent !== agent) continue;
    if (own !== undefined && it.kind === "line" && (it.character ?? null) !== own) continue;
    if (it.of && sent.has(it.of)) instead.set(it.of, [...(instead.get(it.of) || []), it]);
    else if (it.anchor && keys.has(it.anchor)) after.set(it.anchor, [...(after.get(it.anchor) || []), it]);
    else tail.push(it);
  }
  const rows = [];
  for (const m of msgs) {
    const own = m.role === "user" && m.messageId ? instead.get(m.messageId) : undefined;
    const told = !own && narrate ? gestureOf(m) : null;
    if (own) for (const it of own) rows.push({ kind: "log", it });
    else if (told) rows.push({ kind: "log", it: { kind: "line", agent, text: narrate(told) } });
    else rows.push({ kind: "msg", m });
    for (const it of after.get(m.key) || []) rows.push({ kind: "log", it });
  }
  for (const it of tail) rows.push({ kind: "log", it });
  return rows;
}

function ErrorList({ notes, onDismiss }) {
  if (!notes.length) return null;
  return html`<ul class="tr-notes" aria-label=${tr("notes")}>${notes.map((n) => html`<li key=${n.key}>
    <span>${n.text}</span> <button type="button" class="btn btn-sm btn-ghost" onClick=${() => onDismiss(n.key)}>${tr("dismiss")}</button></li>`)}</ul>`;
}

function SceneRow({ sc, on, pick }) {
  return html`<li><button type="button" class=${`tr-scene${on ? " on" : ""}`} aria-pressed=${on ? "true" : "false"} onClick=${() => pick(sc.id)}>
    <strong>${sc.name}</strong>
    <span class="tr-meta">${tr("sha", String(sc.sha256 || "").slice(0, 12))}${sc.actions ? ` · ${tr("actions")}` : ""}${sc.signals ? ` · ${tr("signals")}` : ""}${sc.persists ? ` · ${tr("resetSaved")}` : ""}</span>
  </button></li>`;
}

// List a switch here once its behavior is implemented.
const sceneFeatureControls = [
  "startupContext", "startupSave", "memberUpdates", "visibilityUpdates", "talkOpenId", "assetBytes", "actionMessage",
  "actionReceipt", "liveActionState", "actionCancel", "arrayParams", "expandedEnums", "objectState", "durationParam", "sceneEvents", "multiPack", "assetCatalog",
  "talkDock", "talkPhone", "talkAnchor", "talkClose", "dialoguePhases", "talkResult", "talkPhoneActions", "talkCharacter",
];

function SceneSettings({ sc, packSets, busy, onActions, onSignals, onPackSet, onFeature, onSaveLimit, onStateLimit, onLibraryNote, onDelete }) {
  return html`<div class="tr-settings">
    <label class="check"><input type="checkbox" checked=${sc.actions === true} disabled=${busy} onChange=${(e) => onActions(e.target.checked)} /> ${tr("actions")}</label>
    <p class="tr-hint">${tr("actionsHint")}</p>
    <label class="check"><input type="checkbox" checked=${sc.signals === true} disabled=${busy} onChange=${(e) => onSignals(e.target.checked)} /> ${tr("signals")}</label>
    <p class="tr-hint">${tr("signalsHint")}</p>
    <label class="field"><span>${tr("packSet")}</span>
      <select value=${sc.packSet || ""} disabled=${busy} onChange=${(e) => onPackSet(e.target.value || null)}>
        <option value="">${tr("packNone")}</option>
        ${packSets.map((p) => html`<option key=${p.id} value=${p.id}>${p.name}</option>`)}
      </select></label>
    ${sceneFeatureControls.length ? html`<fieldset><legend>${tr("sceneFeatures")}</legend>
      ${sceneFeatureControls.map(key => html`<label class="check" key=${key}>
        <input type="checkbox" checked=${sc.features?.[key] === true} disabled=${busy}
          onChange=${e => onFeature(key, e.target.checked)} /> ${tr(key)}
      </label>`)}
      <p class="tr-hint">${tr("sceneFeaturesHint")}</p>
    </fieldset>` : null}
    ${sc.features?.assetCatalog === true ? html`<${SceneLibraryPanel} key=${sc.id} sceneId=${sc.id} busy=${busy} onNote=${onLibraryNote} />` : null}
    <label class="field"><span>${tr("saveLimit")}</span>
      <input type="number" data-saves-on-blur min="0" max=${MAX_SCENE_SAVE_BYTES} step="1" value=${sc.saveBytes ?? 0} disabled=${busy}
        onChange=${e => { if (e.currentTarget.checkValidity() && e.currentTarget.value !== "") onSaveLimit(Number(e.currentTarget.value)); }} />
    </label>
    <p class="tr-hint">${tr("saveLimitHint")}</p>
    <label class="field"><span>${tr("stateLimit")}</span>
      <input type="number" data-saves-on-blur min="0" max=${MAX_SCENE_STATE_BYTES} step="1" value=${sc.stateBytes ?? 0} disabled=${busy}
        onChange=${e => {
          const value = Number(e.currentTarget.value);
          if (e.currentTarget.checkValidity() && e.currentTarget.value !== "" && (value === 0 || value >= 2048)) onStateLimit(value);
        }} />
    </label>
    <p class="tr-hint">${tr("stateLimitHint")}</p>
    <label class="check"><input type="checkbox" checked=${sc.features?.agentSave === true} disabled=${busy}
      onChange=${e => onFeature("agentSave", e.target.checked)} /> ${tr("agentSave")}</label>
    <p class="tr-hint">${tr("agentSaveHint")}</p>
    <button type="button" class="btn btn-danger btn-sm" disabled=${busy} onClick=${onDelete}>${tr("del")}</button>
  </div>`;
}

function SceneLibraryPanel({ sceneId, busy, onNote }) {
  const [packs, setPacks] = useState(null);
  const [uploading, setUploading] = useState(false);
  const path = `/ui/scenes/${encodeURIComponent(sceneId)}/asset-library`;
  const refresh = async () => {
    const r = await api(path);
    if (!r.ok) onNote(errorTextOf(r.data, r.status));
    else setPacks(Array.isArray(r.data.packs) ? r.data.packs : []);
  };
  const upload = async (event) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!files.length) return;
    setUploading(true);
    let completed = 0;
    try {
      for (const file of files) {
        const r = await api(path, { method: "POST", body: file });
        if (!r.ok) {
          const message = r.data.error === "scene_library_busy" ? tr("sceneLibraryBusy") :
            r.data.error === "scene_library_quota" ? tr("sceneLibraryQuota") : errorTextOf(r.data, r.status);
          onNote(`${file.name} · ${message}`);
          break;
        }
        completed++;
      }
      if (completed) { onNote(tr("importedScenePacks", completed)); await refresh(); }
    } finally { setUploading(false); }
  };
  const remove = async (row) => {
    const label = tr("sceneLibraryRemove");
    if (!await confirmDialog({ title: label, message: tr("sceneLibraryRemoveConfirm", row.id, row.sha.slice(0, 12)),
      confirmLabel: label, danger: true })) return;
    const r = await api(`${path}/${encodeURIComponent(row.id)}/${encodeURIComponent(row.sha)}`, { method: "DELETE" });
    if (!r.ok) onNote(errorTextOf(r.data, r.status));
    else await refresh();
  };
  return html`<details onToggle=${event => { if (event.currentTarget.open && packs === null) void refresh(); }}>
    <summary>${tr("sceneLibraryTitle")}</summary>
    <label class="field"><span>${tr("importScenePacks")}</span>
      <input type="file" accept=".json,application/json" multiple disabled=${busy || uploading} onChange=${upload} />
    </label>
    ${packs?.length ? html`<ul class="tr-scene-library-packs">${packs.map(row => html`
      <li key=${row.id + row.sha}><span>${row.id} · ${row.sha.slice(0, 12)}</span>
        <button type="button" class="btn btn-sm" disabled=${busy || uploading} onClick=${() => remove(row)}>${tr("sceneLibraryRemove")}</button></li>`)}
    </ul>` : packs ? html`<p class="tr-hint">${tr("sceneLibraryEmpty")}</p>` : null}
  </details>`;
}

function UploadForm({ busy, onUpload }) {
  const name = useRef(null), file = useRef(null), manifest = useRef(null);
  const submit = (e) => {
    e.preventDefault();
    onUpload({ name: name.current.value, html: file.current.files?.[0] || null, manifest: manifest.current.files?.[0] || null });
  };
  return html`<form class="tr-upload" onSubmit=${submit}>
    <h3>${tr("upload")}</h3>
    <label class="field"><span>${tr("sceneName")}</span><input type="text" ref=${name} maxlength="80" required /></label>
    <label class="field"><span>${tr("sceneFile")}</span><input type="file" ref=${file} accept=".html,text/html" required /></label>
    <label class="field"><span>${tr("manifestFile")}</span><input type="file" ref=${manifest} accept=".json,application/json" required /></label>
    <button type="submit" class="btn btn-primary" disabled=${busy}>${busy ? tr("uploading") : tr("uploadBtn")}</button>
  </form>`;
}

function PackSets({ packs, sets, onCreate, onDelete, onRepin }) {
  const [name, setName] = useState(""), [shared, setShared] = useState(""), [characters, setCharacters] = useState([]);
  const toggle = (id) => setCharacters((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const submit = (e) => {
    e.preventDefault();
    onCreate(name.trim(), shared, characters);
  };
  return html`<section class="card tr-sets" aria-label=${tr("setsTitle")}>
    <div class="s-group-head"><h3>${tr("setsTitle")}</h3></div>
    <p class="tr-hint">${tr("setsHint")}</p>
    ${sets.length ? html`<ul class="tr-set-list">${sets.map((s) => html`<li key=${s.id}>
      <strong>${s.name}</strong> <span class=${`tr-meta${s.ok ? "" : " bad"}`}>${s.ok ? tr("setOk") : tr("setBroken", s.problem || "?")}</span>
      ${s.ok ? null : html`<button type="button" class="btn btn-sm" onClick=${() => onRepin(s)}>${tr("repin")}</button>`}
      <button type="button" class="btn btn-danger btn-sm" onClick=${() => onDelete(s)}>${tr("delSet")}</button></li>`)}</ul>`
      : html`<p class="tr-hint">${tr("noSets")}</p>`}
    ${packs.length ? html`<form class="tr-set-form" onSubmit=${submit}>
      <label class="field"><span>${tr("setName")}</span><input type="text" value=${name} maxlength="80" onInput=${(e) => setName(e.target.value)} /></label>
      <label class="field"><span>${tr("sharedPack")}</span>
        <select value=${shared} onChange=${(e) => setShared(e.target.value)}>
          <option value="">—</option>${packs.map((p) => html`<option key=${p.id} value=${p.id}>${p.name}</option>`)}
        </select></label>
      <fieldset class="tr-characters"><legend>${tr("characterPacks")}</legend>
        ${packs.filter((p) => p.id !== shared).map((p) => html`<label key=${p.id} class="check"><input type="checkbox" checked=${characters.includes(p.id)} onChange=${() => toggle(p.id)} /> ${p.name}</label>`)}
      </fieldset>
      <button type="submit" class="btn btn-primary btn-sm">${tr("createSet")}</button>
    </form>` : html`<p class="tr-hint">${tr("noPacks")}</p>`}
  </section>`;
}

function ViewSwitch({ view, onView, full }) {
  const btn = (v) => html`<button type="button" class=${`btn btn-sm${view === v ? " btn-primary" : ""}`} aria-pressed=${view === v ? "true" : "false"}
    title=${v === "focus" ? tr("viewFocusHint") : v === "full" ? tr("viewFullHint") : undefined} onClick=${() => onView(v)}>${tr(v === "normal" ? "viewNormal" : v === "focus" ? "viewFocus" : "viewFull")}</button>`;
  return html`<div class="seg-inline tr-views" role="group" aria-label=${tr("view")}>${btn("normal")}${btn("focus")}${full ? btn("full") : null}</div>`;
}

function Stage({ sc, room, agents, status, acts, now, holder, canRun, onRun, onStop, onToggleAgent, onCancel, onReset, members, overlay, view, onView, full }) {
  const running = status.kind === "running", busy = status.kind === "starting" || running;
  return html`<section class=${`card tr-stage${busy ? " is-busy" : ""}`} aria-label=${sc.name}>
    <div class="tr-stage-head">
      <strong>${sc.name}</strong>
      <span class=${`tr-status st-${status.kind}`} role="status">${status.kind === "idle" ? "" : status.kind === "running" ? tr("running") : status.kind === "starting" ? tr("starting") : status.note || tr("stopped")}</span>
      <div class="tr-actions">
        ${busy ? html`<button type="button" class="btn btn-sm" onClick=${onStop}>${tr("stop")}</button>`
          : html`<button type="button" class="btn btn-primary btn-sm" disabled=${!canRun} onClick=${onRun}>${tr("run")}</button>`}
        ${sc.persists ? html`<button type="button" class="btn btn-sm tr-reset" disabled=${busy} onClick=${onReset}>${tr("resetSaved")}</button>` : null}
        <${ViewSwitch} view=${view} onView=${onView} full=${full} />
      </div>
    </div>
    <fieldset class="tr-people" disabled=${busy}><legend>${tr("who")}</legend>
      ${agents.length ? agents.map((a) => html`<label key=${a.name} class="check"><input type="checkbox" checked=${room.includes(a.name)} onChange=${() => onToggleAgent(a.name)} /> ${a.display}</label>`)
        : html`<p class="tr-hint">${tr("noAgents")}</p>`}
    </fieldset>
    <div class=${sc.features?.talkDock === true || sc.features?.talkPhone === true ? "tr-frame tr-frame-dock" : "tr-frame"} ref=${holder}>${overlay}</div>
    ${acts.length ? html`<ul class="tr-acts" aria-label=${tr("acts")}>${acts.map((a) => html`<li key=${`${a.agent}|${a.action}`} class="tr-act">
      <span>${tr("activityChip", NAME_OF(members, a.agent), a.label || a.action, formatRemaining(Math.max(0, a.remaining - (now - a.at) / 1000)))}</span>
      <button type="button" class="btn btn-sm btn-ghost" onClick=${() => onCancel(a.agent)}>${tr("cancel")}</button></li>`)}</ul>` : null}
  </section>`;
}

// A pending send can only restore its caption into the component that started it.
export function Dialogue(props) {
  const { session, focus, dialogue } = props;
  const key = JSON.stringify([session, focus, dialogue?.token, dialogue?.character]);
  return html`<${PlainDialogue} key=${key} ...${props} />`;
}

function PlainDialogue({ members, focus, setFocus, talk, log, canWrite, dialogue, session, begin, supported, exec }) {
  const [draft, setDraft] = useState("");
  // A tab with the previous dialogue module can still send text.
  const images = dialogueUI.useSceneImages?.(focus, session, !focus || !canWrite, exec?.[focus] === "working", supported)
    ?? { send: submit => submit([]) };
  const submit = () => images.send(attachments => {
    if (!canWrite || !session || !focus || (!draft.trim() && !attachments.length)) return false;
    return sendPlainSceneDraft({ talk, agent: focus, draft, session, setDraft, begin, character: dialogue?.character, attachments });
  });
  // talkCharacter: the open dialogue's character's conversation only (dialogue: its view when it is with `focus`).
  const msgs = focus ? characterThread(talk.thread(focus), dialogue).msgs : [];
  // The name shown for them: the character the dialogue is with (talkCharacter), else the agent's.
  const who = focus ? (dialogue?.character && dialogue.name ? dialogue.name : NAME_OF(members, focus)) : "";
  const rows = focus ? transcriptRows(focus, msgs, log, (g) => tr("gestureLine", g, who), dialogue) : [];
  const onKey = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); } };
  return html`<section class="card tr-dialogue" onDragOver=${images.over} onDrop=${images.add} aria-label=${tr("dialogue")}>
    <div class="s-group-head"><h3>${tr("dialogue")}</h3></div>
    ${members.length ? html`<div class="seg-inline tr-pick" role="group" aria-label=${tr("pickAgent")}>${members.map((m) => html`<button type="button" key=${m.id}
      class=${`btn btn-sm${focus === m.id ? " btn-primary" : ""}`} aria-pressed=${focus === m.id ? "true" : "false"} onClick=${() => setFocus(m.id)}>${m.name}</button>`)}</div>`
      : html`<p class="tr-hint">${tr("startFirst")}</p>`}
    <div class="tr-log" role="log" aria-live="polite">${rows.map((r, i) => (r.kind === "msg"
      ? html`<div key=${`m${i}`} class=${`tr-msg ${r.m.role === "user" ? "me" : "them"}${r.m.failed ? " failed" : ""}`}>
          <span class="tr-who">${r.m.role === "user" ? tr("you") : who}</span> <span class="tr-text">${r.m.text}</span>${r.m.hasImage && html` <small>${t("sceneDialogue.image")}</small>`}${r.m.failed && r.m.reason === "character_busy" ? html` <small>(${tr("err_character_busy")})</small>` : null}</div>`
      : r.it.kind === "line" ? html`<div key=${`l${i}`} class="tr-host" role="note">${r.it.text}</div>`
      : r.it.kind === "read" ? html`<details key=${`r${i}`} class="tr-read"><summary>${tr("readChip")}</summary><pre>${r.it.text}</pre></details>`
      : null))}</div>
    ${images.tray}
    <form class="tr-compose" onSubmit=${(e) => { e.preventDefault(); submit(); }}>
      <textarea rows="1" class="tr-input" value=${draft} onPaste=${images.add} disabled=${!focus || !canWrite || images.pending} aria-label=${focus ? tr("composer", who) : tr("pickAgent")}
        placeholder=${focus ? tr("composer", who) : tr("pickAgent")} onInput=${(e) => setDraft(e.target.value)} onKeyDown=${onKey}></textarea>
      <button type="submit" class="btn btn-primary btn-sm" disabled=${!focus || !canWrite || images.pending || (!draft.trim() && !images.attached)}>${tr("send")}</button>
    </form>
  </section>`;
}

/** The scene part of a send from the Test Room: its session, and (talkCharacter) the character the dialogue is with. */
export const sceneSendOf = (session, character, attachments) => ({ ...(attachments?.length ? { attachments } : {}), scene: { session, ...(character ? { character } : {}) } });

/** The plain composer keeps its draft when the enhanced dialogue is still waiting for an earlier send. */
export async function sendPlainSceneDraft({ talk, agent, draft, session, setDraft, begin, character, attachments }) {
  const complete = begin ? begin() : () => {};
  if (!complete) return false;
  let ok = false;
  setDraft("");
  try {
    ok = await talk.send(agent, draft.trim(), sceneSendOf(session, character, attachments));
    return ok;
  } catch { return false; }
  finally {
    complete(ok);
    if (!ok) setDraft(current => current || draft);
  }
}

/** The Test Room page: the scenes, the pack sets, the scene's run, and the dialogue with the agents in it. */
export function TestRoomView({ org, app }) {
  const [scenes, setScenes] = useState(null);
  const [agents, setAgents] = useState([]);
  const [packSets, setPackSets] = useState([]);
  const [packs, setPacks] = useState([]);
  const [sets, setSets] = useState([]);
  const [preview, setPreview] = useState(null);
  const [picked, setPicked] = useState("");
  const [room, setRoom] = useState([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({ kind: "idle", note: "" });
  const [focus, setFocus] = useState("");
  const [docked, setDocked] = useState(null);
  const [log, setLog] = useState([]);
  const [acts, setActs] = useState([]);
  const [notes, setNotes] = useState([]);
  const [, bump] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [view, setView] = useState("normal");
  const runRef = useRef(null), holder = useRef(null), seq = useRef(0), sessionRef = useRef(""), pageRef = useRef(null), before = useRef("normal"), wanted = useRef("normal"), switching = useRef(null);
  const talk = useMemo(() => createTalk(), []);
  const nodes = useMemo(() => {
    const v = buildOrgView(org, app);
    return [...v.top, ...v.teams.flatMap((tm) => tm.nodes), ...v.rest.nodes];
  }, [org, app]);
  const stateOf = (name) => { const n = nodes.find((x) => x.name === name); return n && typeof n.state === "string" ? n.state.slice(0, 16) : "idle"; };

  const note = (text) => setNotes((list) => [...list, { key: `n${++seq.current}`, text }].slice(-20));
  const dismiss = (key) => setNotes((list) => list.filter((n) => n.key !== key));
  const addLog = (item) => setLog((list) => {
    const msgs = item.agent ? talk.thread(item.agent).msgs : [];
    const anchor = msgs.length ? msgs[msgs.length - 1].key : null;
    return [...list, { ...item, key: `g${++seq.current}`, anchor }].slice(-200);
  });

  const load = async () => {
    const [a, b, c] = await Promise.all([api("/ui/scenes"), api("/ui/office-skins"), api("/ui/office-pack-sets")]);
    if (!a.ok) { setScenes([]); note(errorTextOf(a.data, a.status)); return; }
    setScenes(Array.isArray(a.data.scenes) ? a.data.scenes : []);
    setAgents(agentsOf(a.data.agents));
    setPackSets(Array.isArray(a.data.packSets) ? a.data.packSets.filter((p) => isPlainObject(p) && typeof p.id === "string") : []);
    setPreview(previewOf(a.data.preview));
    if (b.ok && Array.isArray(b.data.packs)) setPacks(b.data.packs.filter((p) => isPlainObject(p) && typeof p.id === "string"));
    if (c.ok && Array.isArray(c.data.sets)) setSets(c.data.sets.filter(isPlainObject));
  };
  useEffect(() => { ensureTestRoomStyle(); void load(); }, []);
  // The live replies reach the dialogue as the Office's do (createTalk.take); the thread redraws on each change.
  useEffect(() => talk.subscribe(() => bump((x) => x + 1)), [talk]);
  useEffect(() => {
    const on = appStore.get().streamOn;
    if (typeof on !== "function") return undefined;
    const off = on("message", (m) => talk.take(m));
    return typeof off === "function" ? off : undefined;
  }, [talk]);
  useEffect(() => { if (focus) void talk.open(focus); }, [focus]);
  useEffect(() => { if (acts.length === 0) return undefined; const h = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(h); }, [acts.length]);
  useEffect(() => () => { runRef.current?.stop(); }, []);
  // From the start of a run: Focus sizes the stage by this height as soon as the stage is busy.
  const staged = status.kind === "starting" || status.kind === "running";
  useEffect(() => (staged ? fitStage(holder.current) : undefined), [staged]);
  // Whether the browser shows this page full screen: that, not the button last pressed, says whether the view is full.
  const ownsFull = (doc) => !!doc?.fullscreenElement && doc.fullscreenElement === pageRef.current;
  // Full screen ends by Esc (or the browser) as well as by a button: the view the person left (or chose since) goes
  // back. It starting (a request that completes) makes the view full.
  useEffect(() => {
    const doc = globalThis.document;
    if (!doc?.addEventListener) return undefined;
    const changed = () => { const full = ownsFull(doc); setView((v) => (full ? "full" : v === "full" ? before.current : v)); };
    doc.addEventListener("fullscreenchange", changed);
    return () => doc.removeEventListener("fullscreenchange", changed);
  }, []);
  useEffect(() => () => { const doc = globalThis.document; if (ownsFull(doc)) void doc.exitFullscreen?.()?.catch?.(() => {}); }, []);
  // The latest choice wins. While the browser is still entering or leaving full screen (`switching`), a choice is only
  // remembered; when that transition settles, the page is brought to the latest choice: full screen left or asked for
  // again (the browser may refuse a request it no longer counts as the person's own, and then the view stays as it is).
  // A choice that leaves full screen shows at once only when no exit is needed; otherwise the view stays full until the
  // browser has left it, and a refused exit keeps it full.
  const showView = (next) => {
    setView(next);
    // Focus: the stage starts at the top of the panel.
    if (next === "focus") pageRef.current?.scrollIntoView?.({ block: "start" });
  };
  const enterFull = async () => {
    const doc = globalThis.document;
    if (!fullScreenAvailable(doc) || !pageRef.current) { wanted.current = before.current; return; }
    switching.current = "enter";
    try { await pageRef.current.requestFullscreen(); } catch { switching.current = null; if (wanted.current === "full") wanted.current = before.current; return; }
    switching.current = null;
    settleView();
  };
  const leaveFull = async () => {
    const doc = globalThis.document;
    switching.current = "exit";
    try { await doc.exitFullscreen(); } catch { /* refused: still full screen */ }
    switching.current = null;
    if (ownsFull(doc) && wanted.current !== "full") { wanted.current = "full"; setView("full"); return; }
    settleView();
  };
  // After a transition: bring the page to the latest choice (each step needs a new choice to start another).
  const settleView = () => {
    const doc = globalThis.document, want = wanted.current;
    if (want === "full") { if (ownsFull(doc)) setView("full"); else void enterFull(); return; }
    if (ownsFull(doc)) { void leaveFull(); return; }
    showView(want);
  };
  const pickView = (next) => {
    const doc = globalThis.document;
    if (!VIEWS.includes(next)) return;
    if (next === "full" && !switching.current && !ownsFull(doc) && (!fullScreenAvailable(doc) || !pageRef.current)) return;
    if (next === "full" && !switching.current && !ownsFull(doc) && view !== "full") before.current = view;
    if (next !== "full") before.current = next;
    wanted.current = next;
    // Entering is still pending: a view other than full shows at once; the request, when it completes, is undone.
    if (switching.current) { if (switching.current === "enter" && next !== "full") showView(next); return; }
    if (next === "full") { if (ownsFull(doc)) setView("full"); else void enterFull(); return; }
    if (ownsFull(doc)) { void leaveFull(); return; }
    if (next !== view) showView(next);
  };

  const sc = scenes?.find((x) => x.id === picked) || null;
  const running = status.kind === "running";
  // With no scene on the stage there is nothing to enlarge: back to the normal page.
  useEffect(() => { if (!sc && view === "focus") setView("normal"); }, [sc, view]);
  const members = room.map((name) => ({ id: name, name: agents.find((a) => a.name === name)?.display || name, state: stateOf(name) }));
  const liveRoom = room.filter((name) => agents.some((a) => a.name === name));
  const liveMembers = members.filter(m => liveRoom.includes(m.id));

  const onEvent = (ev) => {
    switch (ev.type) {
      case "status":
        setStatus({ kind: ev.status, note: ev.note || "" });
        if (ev.status !== "running" && ev.status !== "starting") { sessionRef.current = ""; setActs([]); }
        if (ev.note && ev.status !== "running" && ev.status !== "starting") note(ev.note);
        return;
      case "session": sessionRef.current = ev.session; return;
      case "line": addLog({ kind: "line", agent: ev.agent, text: tr("gestureLine", ev.gesture, ev.characterName || NAME_OF(members, ev.agent)),
        ...(ev.messageId ? { of: ev.messageId } : {}), ...(ev.character ? { character: ev.character } : {}) }); return;
      case "read": addLog({ kind: "read", agent: ev.agent, text: ev.text }); return;
      case "notice": note(ev.text); return;
      case "reset": note(tr("resetDone")); return;
      case "activity":
        setActs((list) => [...list.filter((a) => !(a.agent === ev.agent && a.action === ev.action)),
          { agent: ev.agent, action: ev.action, label: ev.label, remaining: ev.remaining, at: ev.at }]);
        return;
      case "activity.end": setActs((list) => list.filter((a) => !(a.agent === ev.agent && a.action === ev.action))); return;
      case "talk.open": setFocus(ev.agent); return;
      case "dialogue.view": setDocked(ev.dialogue); return;
      default:
    }
  };

  const start = async () => {
    if (!sc || busy || running || !liveRoom.length) return;
    const P = globalThis.AgendPreview;
    const can = P ? P.availability() : { ok: false, reason: tr("previewOff") };
    if (!can.ok) { setStatus({ kind: "failed", note: can.reason || tr("previewOff") }); return; }
    setLog([]); setActs([]); setDocked(null); setFocus(liveRoom[0]);
    setStatus({ kind: "starting", note: "" });
    const full = await api(`/ui/scenes/${encodeURIComponent(sc.id)}`);
    if (!full.ok || !isPlainObject(full.data)) { setStatus({ kind: "failed", note: errorTextOf(full.data, full.status) }); return; }
    runRef.current = createRun({
      scene: { id: sc.id, name: sc.name, sha256: full.data.sha256, html: full.data.html, manifest: full.data.manifest, persists: full.data.persists === true, packSet: full.data.packSet, features: full.data.features },
      members: liveMembers,
      preview: P, fetch: (u, o) => fetch(u, o), mount: (frame) => holder.current?.appendChild(frame),
      emit: onEvent, gate: gestureGate({ navigator: globalThis.navigator, document: globalThis.document }),
    });
  };
  const stop = () => { runRef.current?.stop(); runRef.current = null; };
  const cancel = (agent) => runRef.current?.cancel(agent);
  const supportsImages = name => supportsInstanceFeature(nodes.find(n => n.name === name)?.i, "attachments");
  const sendDocked = async (text, attachments) => {
    if (!docked?.dock || !running || !sessionRef.current) return false;
    const complete = runRef.current?.beginDialogueSend(docked.token);
    if (!complete) return false;
    let ok = false;
    try { ok = await talk.send(docked.agent, text, sceneSendOf(sessionRef.current, docked.character, attachments)); return ok; }
    finally { complete(ok); }
  };
  const pickDialogue = (agent) => {
    if (docked && !docked.dock && agent !== docked.agent) runRef.current?.closeDialogue(docked.token);
    setFocus(agent);
  };

  /** Another scene leaves the one that runs: its run stops first, so no frame is left behind. */
  const pickScene = (id) => { if (id !== picked) { runRef.current?.stop(); runRef.current = null; setPicked(id); } };
  const patchScene = (meta) => setScenes((list) => (list || []).map((x) => (x.id === meta.id ? { ...x, ...meta } : x)));
  const sceneSettings = async (body) => {
    if (!sc) return;
    setBusy(true);
    const r = await api(`/ui/scenes/${encodeURIComponent(sc.id)}/settings`, { method: "PUT", body: JSON.stringify(body) });
    setBusy(false);
    if (r.ok && isPlainObject(r.data)) patchScene(r.data); else note(errorTextOf(r.data, r.status));
  };
  const remove = async () => {
    if (!sc) return;
    const go = await confirmDialog({ title: tr("del"), message: tr("delConfirm", sc.name), confirmLabel: tr("del"), danger: true });
    if (!go) return;
    runRef.current?.stop(); runRef.current = null;
    const r = await api(`/ui/scenes/${encodeURIComponent(sc.id)}`, { method: "DELETE" });
    if (!r.ok) { note(errorTextOf(r.data, r.status)); return; }
    setScenes((list) => (list || []).filter((x) => x.id !== sc.id));
    setPicked("");
  };
  const reset = async () => {
    if (!sc) return;
    const go = await confirmDialog({ title: tr("resetSaved"), message: tr("resetConfirm"), confirmLabel: tr("resetSaved"), danger: true });
    if (!go) return;
    const r = await api(`/ui/scenes/${encodeURIComponent(sc.id)}/reset`, { method: "POST" });
    note(r.ok ? tr("resetDone") : errorTextOf(r.data, r.status));
  };
  const upload = async ({ name, html: htmlFile, manifest: manifestFile }) => {
    if (!name.trim()) { note(tr("needName")); return; }
    if (!htmlFile || !manifestFile) { note(tr("needFiles")); return; }
    let manifest;
    try { manifest = JSON.parse(await manifestFile.text()); } catch { note(tr("badManifest")); return; }
    if (!isPlainObject(manifest)) { note(tr("badManifest")); return; }
    setBusy(true);
    const r = await api("/ui/scenes", { method: "POST", body: JSON.stringify({ name: name.trim(), html: await htmlFile.text(), manifest }) });
    setBusy(false);
    if (!r.ok || !isPlainObject(r.data)) { note(errorTextOf(r.data, r.status)); return; }
    setScenes((list) => [...(list || []).filter((x) => x.id !== r.data.id), r.data]);
    setPicked(r.data.id);
  };
  const createSet = async (name, sharedId, characterIds) => {
    if (!name) { note(tr("needSetName")); return; }
    const shared = packs.find((p) => p.id === sharedId);
    if (!shared) { note(tr("needShared")); return; }
    const members = packSetMembers(shared, characterIds.map((id) => packs.find((p) => p.id === id)).filter(Boolean));
    const r = await api("/ui/office-pack-sets", { method: "POST", body: JSON.stringify({ id: `set-${randomHex(6)}`, name, members }) });
    if (!r.ok) { note(errorTextOf(r.data, r.status)); return; }
    await load();
  };
  const deleteSet = async (s) => {
    const go = await confirmDialog({ title: tr("delSet"), message: s.name, confirmLabel: tr("delSet"), danger: true });
    if (!go) return;
    const r = await api(`/ui/office-pack-sets/${encodeURIComponent(s.id)}`, { method: "DELETE" });
    if (!r.ok) { note(errorTextOf(r.data, r.status)); return; }
    await load();
  };

  /** "Use the current versions": the changed members named, re-pinned only on the person's confirm; deleted ones stay. */
  const repinSet = async (s) => {
    const plan = await api(`/ui/office-pack-sets/${encodeURIComponent(s.id)}/repin`);
    const sum = plan.ok ? repinSummary(plan.data) : null;
    if (!sum) { note(errorTextOf(plan.data, plan.status)); return; }
    if (!sum.canRepin) { note(sum.lines.join(" ")); return; }
    const go = await confirmDialog({ title: tr("repinTitle", s.name), message: sum.lines.join("\n\n"), confirmLabel: tr("repin") });
    if (!go) return;
    const r = await api(`/ui/office-pack-sets/${encodeURIComponent(s.id)}/repin`, { method: "POST", body: JSON.stringify({ confirm: sum.confirm }) });
    if (!r.ok) { note(errorTextOf(r.data, r.status)); await load(); return; }
    note(tr("repinDone"));
    await load();
  };

  if (scenes === null) return html`<p class="tr-hint">…</p>`;
  const docksTalk = sc?.features?.talkDock === true && sc?.features?.talkPhone === true;
  return html`<div ref=${pageRef} class=${viewClass(view, docksTalk)}>
    <p class="tr-hint">${tr("intro")}</p>
    <${ErrorList} notes=${notes} onDismiss=${dismiss} />
    <div class="tr-grid">
      <section class="card tr-scenes" aria-label=${tr("scenes")}>
        <div class="s-group-head"><h3>${tr("scenes")}</h3></div>
        ${scenes.length ? html`<ul class="tr-scene-list">${scenes.map((x) => html`<${SceneRow} key=${x.id} sc=${x} on=${x.id === picked} pick=${pickScene} />`)}</ul>`
          : html`<p class="tr-hint">${tr("none")}</p>`}
        ${agents.length ? null : html`<p class="tr-hint">${tr("noAgents")}</p>`}
        ${sc ? html`<${SceneSettings} sc=${sc} packSets=${packSets} busy=${busy} onActions=${(v) => sceneSettings({ actions: v })}
          onSignals=${(v) => sceneSettings({ signals: v })}
          onPackSet=${(v) => sceneSettings({ packSet: v })}
          onFeature=${(key, enabled) => sceneSettings({ features: { [key]: enabled } })}
          onSaveLimit=${saveBytes => sceneSettings({ saveBytes })} onStateLimit=${stateBytes => sceneSettings({ stateBytes })} onLibraryNote=${note} onDelete=${remove} />` : null}
        <${UploadForm} busy=${busy} onUpload=${upload} />
      </section>
      <div class="tr-main">
        ${sc ? html`<${Stage} sc=${sc} room=${room} agents=${agents} status=${status} acts=${acts} now=${now} holder=${holder}
          canRun=${liveRoom.length > 0 && !busy} onRun=${start} onStop=${stop} onCancel=${cancel} onReset=${reset}
          view=${view} onView=${pickView} full=${fullScreenAvailable()}
          onToggleAgent=${(name) => setRoom((r) => (r.includes(name) ? r.filter((x) => x !== name) : [...r, name]))}
          members=${members} overlay=${docked?.dock ? html`<${SceneDockedDialogue} key=${docked.token} dialogue=${docked} talk=${talk}
            exec=${app.exec} supported=${supportsImages(docked.agent)}
            readFont=${(name, signal) => runRef.current?.dialogueFont(docked.token, name, signal)}
            readPicture=${name => runRef.current?.dialoguePicture(docked.token, name)}
            canAct=${sc.features?.talkPhoneActions === true} sceneCloses=${sc.features?.talkClose === true} onSend=${sendDocked}
            onClose=${() => runRef.current?.closeDialogue(docked.token)}
            onAction=${(action, key, trusted) => runRef.current?.phoneAction(docked.token, action, key, trusted)} />` : null} />` : html`<section class="card tr-stage"><div ref=${holder} class="tr-frame"></div></section>`}
        <${Dialogue} session=${sessionRef.current} exec=${app.exec} supported=${supportsImages(focus)} members=${members} focus=${focus} setFocus=${pickDialogue} talk=${talk} log=${log} canWrite=${running && !docked?.dock}
          begin=${docked?.agent === focus ? () => runRef.current?.beginDialogueSend(docked.token) : undefined}
          dialogue=${docked?.agent === focus ? docked
            : sc?.features?.talkCharacter === true ? { byCharacter: true, character: null } : null} />
        <${PackSets} packs=${packs} sets=${sets} onCreate=${createSet} onDelete=${deleteSet} onRepin=${repinSet} />
      </div>
    </div>
  </div>`;
}

/** The Test Room's stylesheet, once (fleet-office-scene.js does the same for the Office's). */
export function ensureTestRoomStyle() {
  const doc = globalThis.document;
  if (!doc?.head || doc.querySelector('link[data-test-room-css="1"]')) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = assetUrl("/assets/test-room.css");
  link.setAttribute("data-test-room-css", "1");
  doc.head.appendChild(link);
}
