// Hub rooms, Administration → Rooms (docs/design/hub-rooms-ux.md section 11), for the Hub administrator:
// - 「誰可以開房間」: people and teams who may start rooms besides the administrators (roles are an independent grant);
//   saved as soon as it changes; everyone can always start a one-to-one chat.
// - 「所有房間」: every group room's name, people, agents, managers, last activity and status, never its content. Each
//   row's menu: 加入自己成為房間管理員 (the room then shows a line saying so) and 封存 (after a confirmation).
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Menu } from "/assets/ui-menu.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { toast } from "/assets/ui-toast.js";
import { chatTime } from "/assets/chat-time.js";
import { navigate } from "/assets/app-nav.js";
import * as hubPermissionsSummary from "./hub-permissions-summary.js";
import { hubClient } from "./hub-client.js";
import { hroom } from "./hub-room-strings.js";
import { ha } from "./hub-admin-rooms-strings.js";
import { RoomPicker } from "./hub-room-new.js";
import { pasteText } from "./hub-people-paste.js";
import { linkRoomsU2Css } from "./hub-room-new-strings.js";

// S-296: the empty list's link lives with its consumer, so a tab that kept the release hub-admin-rooms-strings.js still has it.
register("hubRoomCreation", {
  // S-305 (Lumen): the rooms "everyone" depends on the chat permission; this line gives that difference an address.
  en: { everyone: "Everyone who can chat with agents", chatNote: "Who can chat with agents is set under Permissions.", noneGap: " ", noneGo: "Create one from the chat page with “{0}”" },
  "zh-TW": { everyone: "所有可以和 Agent 聊天的人", chatNote: "誰可以和 Agent 聊天，在「權限」決定。", noneGap: "", noneGo: "到聊天頁按「{0}」開房間" },
});
// M-5858: one-time pre-#6099 waiting-questions clean-up card (own namespace so cached hub-admin-rooms-strings.js still links).
register("hubAdminWaitingCleanup", {
  en: {
    title: "Clean up old waiting questions",
    lead: "These questions still show as waiting, although the agent answered the same person later in the same room. Closing them marks them “Answered together” and keeps the question text. This can be done once and can't be undone.",
    roomClosable: "{0} will close",
    roomBoth: "{0} will close · {1} still waiting",
    otherHintOne: "1 other question is still waiting (from another asker, or asked after the last answer) and will not be closed here. A room manager can clear it from that room’s ⋯ menu with “Withdraw all waiting”.",
    otherHintMany: "{0} other questions are still waiting (from other askers, or asked after the last answer) and will not be closed here. A room manager can clear them from that room’s ⋯ menu with “Withdraw all waiting”.",
    action: "Mark {0} as answered together",
    confirmTitle: "Clean up old waiting questions?",
    confirmOne: "Mark 1 old waiting question in “{0}” as “Answered together”? Question text stays untouched. This clean-up runs once and can't be undone.",
    confirmManyOneRoom: "Mark {0} old waiting questions in “{1}” as “Answered together”? Question text stays untouched. This clean-up runs once and can't be undone.",
    confirmMany: "Mark {0} old waiting questions across {1} rooms as “Answered together”? Question text stays untouched. This clean-up runs once and can't be undone.",
    confirmBtn: "Mark as answered together",
    doneOne: "Closed 1 old waiting question as answered together.",
    doneMany: "Closed {0} old waiting questions as answered together.",
    doneNone: "No old waiting questions remained to close.",
    alreadyDone: "This one-time clean-up has already been run.",
  },
  "zh-TW": {
    title: "清理舊的等待中問題",
    lead: "這些問題還顯示為等待中，但同一個 Agent 後來已經在同一個房間回答了同一位提問者。清理後會標記為「已一起回答」，問題文字會保留。只能執行一次，而且無法復原。",
    roomClosable: "將關閉 {0} 則",
    roomBoth: "將關閉 {0} 則 · 仍有 {1} 則等待中",
    otherHintOne: "另有 1 則問題仍在等待中（來自其他提問者或晚於最後一次回答），不會在這裡關閉。房間管理員可在該房間的 ⋯ 選單使用「撤回全部等待中問題」。",
    otherHintMany: "另有 {0} 則問題仍在等待中（來自其他提問者或晚於最後一次回答），不會在這裡關閉。房間管理員可在該房間的 ⋯ 選單使用「撤回全部等待中問題」。",
    action: "將 {0} 則標記為已一起回答",
    confirmTitle: "要清理舊的等待中問題嗎？",
    confirmOne: "要將「{0}」中的 1 則舊等待中問題標記為「已一起回答」嗎？問題文字會保留，這項清理只能執行一次，而且無法復原。",
    confirmManyOneRoom: "要將「{1}」中的 {0} 則舊等待中問題標記為「已一起回答」嗎？問題文字會保留，這項清理只能執行一次，而且無法復原。",
    confirmMany: "要將 {1} 個房間中共 {0} 則舊等待中問題標記為「已一起回答」嗎？問題文字會保留，這項清理只能執行一次，而且無法復原。",
    confirmBtn: "標記為已一起回答",
    doneOne: "已將 1 則舊等待中問題標記為已一起回答。",
    doneMany: "已將 {0} 則舊等待中問題標記為已一起回答。",
    doneNone: "沒有剩餘可清理的舊等待中問題。",
    alreadyDone: "這項一次性清理已經執行過了。",
  },
});
linkRoomsU2Css();

export function AdminRooms({ client = hubClient() } = {}) {
  const [creators, setCreators] = useState(null), [rooms, setRooms] = useState(null), [failed, setFailed] = useState(false);
  const [cleanup, setCleanup] = useState(null);
  const [revision, setRevision] = useState(0);
  const [everyone, setEveryone] = useState(null);
  const [error, setError] = useState(""), [note, setNote] = useState(""), [busy, setBusy] = useState(false);
  const live = useRef(true);
  const canCleanup = typeof client.roomWaitingCleanup === "function" && typeof client.runRoomWaitingCleanup === "function";
  const load = async () => {
    const [c, r, w] = await Promise.all([
      client.roomCreators(),
      client.adminRooms(),
      canCleanup ? Promise.resolve(client.roomWaitingCleanup()).catch(() => null) : Promise.resolve(null),
    ]);
    if (!live.current) return;
    if (!c?.ok || !r?.ok) { setFailed(true); return; }
    setFailed(false);
    setEveryone(typeof c.everyone === "boolean" ? c.everyone : null);
    setCreators([...(c.people ?? []).map(x => ({ kind: "person", ...named(x) })), ...(c.teams ?? []).map(x => ({ kind: "team", ...named(x) }))]);
    setRooms(Array.isArray(r.rooms) ? r.rooms : []);
    setCleanup(w?.ok ? w : null);
  };
  useEffect(() => { live.current = true; void load(); return () => { live.current = false; }; }, [client]);
  if (failed && !rooms) return html`<section class="hub-admin-rooms"><p class="note" role="alert">${ha("loadFailed")} <button type="button" class="btn btn-link" onClick=${() => { void load(); }}>${ha("retry")}</button></p></section>`;
  if (!rooms || !creators) return html`<section class="hub-admin-rooms" aria-busy="true"></section>`;
  const saveCreators = async (next) => {
    const before = creators;
    setCreators(next); setBusy(true); setError(""); setNote("");
    const r = await client.saveRoomCreators({ people: next.filter(x => x.kind === "person").map(x => x.id), teams: next.filter(x => x.kind === "team").map(x => x.id) });
    if (!live.current) return false;
    setBusy(false);
    if (!r?.ok) { setCreators(before); setError(ha("saveFailed")); return false; }
    setRevision(n => n + 1);
    return true;
  };
  const act = async (send, after) => {
    setBusy(true); setError(""); setNote("");
    const r = await send();
    if (!live.current) return;
    setBusy(false);
    if (!r?.ok) { setError(ha("saveFailed")); return; }
    after?.(); void load();
  };
  const saveEveryone = async (value) => {
    setBusy(true); setError(""); setNote("");
    const result = await client.saveRoomCreators({ everyone: value });
    if (!live.current) return;
    setBusy(false);
    if (result?.ok) { setEveryone(result.everyone); setRevision(n => n + 1); }
    else { setEveryone(everyone); setError(ha("saveFailed")); }
  };
  const archive = async (room) => {
    if (!await confirmDialog({ title: hroom("archiveRoom"), message: ha("archiveAsk", room.name), confirmLabel: hroom("archive"), danger: true })) return;
    await act(() => client.archiveRoomAsAdmin(room.id, true));
  };
  const showCleanup = !!cleanup && cleanup.done !== true && Number(cleanup.totalClosable) > 0;
  const closableRooms = showCleanup ? (Array.isArray(cleanup.rooms) ? cleanup.rooms : []).filter((x) => Number(x?.closable) > 0) : [];
  const otherTotal = showCleanup ? Number(cleanup.totalOtherWaiting) || 0 : 0;
  const runCleanup = async () => {
    if (!canCleanup || !showCleanup || busy) return;
    const total = Number(cleanup.totalClosable) || 0;
    const message = total === 1
      ? t("hubAdminWaitingCleanup.confirmOne", closableRooms[0]?.name || "")
      : closableRooms.length === 1
        ? t("hubAdminWaitingCleanup.confirmManyOneRoom", String(total), closableRooms[0]?.name || "")
        : t("hubAdminWaitingCleanup.confirmMany", String(total), String(closableRooms.length));
    if (!await confirmDialog({ title: t("hubAdminWaitingCleanup.confirmTitle"), message,
      confirmLabel: t("hubAdminWaitingCleanup.confirmBtn"), cancelLabel: hroom("cancel"), danger: true })) return;
    setBusy(true); setError(""); setNote("");
    const r = await client.runRoomWaitingCleanup();
    if (!live.current) return;
    setBusy(false);
    if (r?.ok) {
      const closed = Number(r.closedCount) || 0;
      toast(closed === 0 ? t("hubAdminWaitingCleanup.doneNone") : closed === 1 ? t("hubAdminWaitingCleanup.doneOne") : t("hubAdminWaitingCleanup.doneMany", String(closed)));
      setCleanup({ done: true, totalClosable: 0, totalOtherWaiting: 0, rooms: [] });
      void load();
      return;
    }
    if (r?.code === "already-done" || r?.status === 409) {
      toast(t("hubAdminWaitingCleanup.alreadyDone"), false);
      setCleanup({ done: true, totalClosable: 0, totalOtherWaiting: 0, rooms: [] });
      void load();
      return;
    }
    toast(ha("saveFailed"), false);
  };
  return html`<section class="hub-admin-rooms">
    ${error ? html`<p class="note" role="alert">${error}</p>` : null}
    ${note ? html`<p class="note" role="status">${note}</p>` : null}
    <section class="form hub-admin-creators"><h3>${hroom("whoCanCreate")}</h3>
      ${everyone !== null ? html`<label class="check"><input type="checkbox" checked=${everyone} disabled=${busy}
        onChange=${(e) => { const value = e.currentTarget.checked; setEveryone(value); void saveEveryone(value); }}
        /><span>${t("hubRoomCreation.everyone")}</span></label><p class="note" data-rooms-chat-note>${t("hubRoomCreation.chatNote")}</p>` : null}
      <p class="note">${ha("roleCreators")}</p>
      ${typeof hubPermissionsSummary.EffectiveAccess === "function"
        ? html`<${hubPermissionsSummary.EffectiveAccess} client=${client} ability="rooms" revision=${revision} />` : null}
      <${RoomPicker} client=${client} id="hubRoomCreators" alreadyLabel=${pasteText("alreadyListed")} kinds=${["person", "team"]} label=${hroom("addPeopleOrTeams")} placeholder=${hroom("addPeopleOrTeams")}
        picked=${creators} onChange=${(next) => busy ? false : saveCreators(next)} />
      ${creators.length || everyone ? null : html`<p class="note">${ha("adminOnly")}</p>`}
      <p class="note">${ha("independentGrants")}</p>
      <p class="note">${hroom("everyoneDirect")}</p>
    </section>
    <section class="hub-admin-all-rooms"><h3>${hroom("allRooms")}</h3>
      <p class="note">${hroom("noContent")}</p>
      ${showCleanup ? html`<div class="hub-admin-cleanup" data-waiting-cleanup="1">
        <h4>${t("hubAdminWaitingCleanup.title")}</h4>
        <p class="note">${t("hubAdminWaitingCleanup.lead")}</p>
        <ul class="hub-admin-cleanup-list">${closableRooms.map((r) => {
          const closable = Number(r.closable) || 0, other = Number(r.otherWaiting) || 0;
          const counts = other > 0 ? t("hubAdminWaitingCleanup.roomBoth", String(closable), String(other))
            : t("hubAdminWaitingCleanup.roomClosable", String(closable));
          return html`<li key=${r.id} data-cleanup-room=${r.id}><strong>${r.name}</strong><span class="note">${counts}</span></li>`;
        })}</ul>
        ${otherTotal > 0 ? html`<p class="note" data-cleanup-other-hint="1">${otherTotal === 1 ? t("hubAdminWaitingCleanup.otherHintOne") : t("hubAdminWaitingCleanup.otherHintMany", String(otherTotal))}</p>` : null}
        <div class="hub-admin-cleanup-actions"><button type="button" class="btn" disabled=${busy} onClick=${() => { void runCleanup(); }}>${t("hubAdminWaitingCleanup.action", String(cleanup.totalClosable))}</button></div>
      </div>` : null}
      ${rooms.length ? html`<table class="hub-admin-rooms-table"><thead><tr><th>${hroom("name")}</th><th>${ha("colPeople")}</th><th>${ha("colAgents")}</th><th>${hroom("roomManager")}</th><th>${ha("colLast")}</th><th>${ha("colState")}</th><th></th></tr></thead>
        <tbody>${rooms.map(room => html`<tr key=${room.id} data-room=${room.id}>
          <td>${room.name}</td><td data-label=${ha("colPeople")}>${Number(room.people) || 0}</td><td data-label=${ha("colAgents")}>${Number(room.agents) || 0}</td>
          <td data-label=${hroom("roomManager")}>${Array.isArray(room.managers) ? room.managers.join("、") : ""}</td>
          <td data-label=${ha("colLast")}>${room.lastAt ? chatTime(room.lastAt) : ""}</td>
          <td data-label=${ha("colState")}>${room.archived ? hroom("archived") : hroom("active")}</td>
          <td><${Menu} cls="hub-admin-row-menu" fit=${true} topLayer=${true} label=${ha("rowMenu", room.name)} disabled=${busy} items=${[
            { key: "join", label: hroom("joinAsManager"), onSelect: () => { void act(() => client.joinRoomAsAdmin(room.id), () => setNote(ha("joined", room.name))); } },
            room.archived ? null : { key: "archive", label: hroom("archive"), danger: true, onSelect: () => { void archive(room); } },
          ]} /></td></tr>`)}</tbody></table>` : html`<p class="note" data-rooms-none="1">${ha("none")}${t("hubRoomCreation.noneGap")}<a class="link" href="/ui/hub" onClick=${(e) => { e.preventDefault(); navigate("/ui/hub"); }}>${t("hubRoomCreation.noneGo", hroom("newRoomTitle"))}</a></p>`}
    </section>
  </section>`;
}
const named = (x) => typeof x === "string" ? { id: x, name: x } : { id: String(x?.id ?? ""), name: String(x?.name ?? x?.id ?? ""), ...(Number.isFinite(x?.people) ? { people: x.people } : {}) };
