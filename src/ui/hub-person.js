// Directory references are immutable. Never use a display name or a login as a lookup key.
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";

register("hubPerson", {
  en: { title: "Person", fleet: "AgEnD Fleet: connected", app: "AI app: connected",
    fleetOff: "AgEnD Fleet: not connected", appOff: "AI app: not connected",
    ask: "Agents you can ask", start: "Start chat", mine: "My shared agents", empty: "No agents available to ask.", open: "Open person page" },
  "zh-TW": { title: "個人頁面", fleet: "AgEnD Fleet：已連接", app: "AI App：已連接",
    fleetOff: "AgEnD Fleet：未連接", appOff: "AI App：未連接",
    ask: "你可以提問的 Agent", start: "開始聊天", mine: "我分享的 Agent", empty: "目前沒有你可以提問的 Agent。", open: "開啟個人頁面" },
});
export const personText = key => t("hubPerson." + key);

export function personTarget(key, room) {
  if (typeof key === "string") {
    if (!key.includes("/")) return room && key ? { room, member: key } : null;
    const [realm, objectId] = key.split("/");
    key = { realm, objectId };
  }
  return key?.realm && key.objectId ? { person: { realm: key.realm, objectId: key.objectId } } : null;
}

export function personLink(key, name, room = null) {
  const target = personTarget(key, room);
  if (!target || !name) return name;
  const params = target.person ? { person: target.person.realm + "/" + target.person.objectId }
    : { group: target.room, member: target.member };
  return html`<a class="hub-person-link" href=${"/ui/hub?view=person&" + new URLSearchParams(params)} title=${personText("open")}>${name}</a>`;
}
