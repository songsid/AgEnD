/** M-4254: the room's AI-app switch names what it lets through (files too) and where it goes. */
import { afterEach, beforeAll, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
let ui: any, i18n: any;
const mounted: AppPage[] = [];
beforeAll(async () => { const pg = page(); ui = await import("/ui/js/hub-room-settings.js"); i18n = await import("/assets/app-i18n.js"); pg.restore(); });
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } i18n.setLang("en", { store: false }); });
const detail = { room: { id: "room-one", name: "Example room", archived: false }, me: { id: "manager-one", role: "manager" }, members: [],
  settings: { membersCanAddOwnAgents: false, allMention: true, historyForNew: "since-join", aiApps: true } };
it.each([
  ["en", "AI apps that members connect can read this room's messages and files, and post here. What they read goes to each app's provider."],
  ["zh-TW", "成員連接的 AI App 可以讀這個房間的訊息和檔案，也可以在這裡發言。它們讀到的內容會交給各 App 的服務商。"],
])("the AI-app switch carries its hint (%s)", async (lang, hint) => {
  const pg = page(); mounted.push(pg); i18n.setLang(lang, { store: false });
  const client = { roomList: async () => ({ ok: true }), updateRoom: async () => ({ ok: true }), setRoomAiApps: async () => ({ ok: true }), aiAppsScope: () => "scope" };
  await pg.mount(h(ui.RoomSettings, { client, roomId: "room-one", detail, onChanged: () => {} })); await settle(15);
  const sw = pg.root.querySelector("#hubRoomAiApps") as any; expect(sw).toBeTruthy();
  expect([...pg.root.querySelectorAll("p.note")].map((p: any) => p.textContent)).toContain(hint);
});
