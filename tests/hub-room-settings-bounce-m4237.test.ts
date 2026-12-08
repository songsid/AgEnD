/**
 * M-4237 (user, 2.4.4-beta.2): in a new group room, the manager turned on "Members can add their own agents" and it flipped
 * back off, with no error, though the Hub saved it. The save's room.changed carries the room's list row, not its settings:
 * the page laid that row over its copy of the room (old settings, new object), the dialog reset its switches from every new
 * copy, and the re-read after the save was dropped as older than the event.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let ui: any, thread: any, i18n: any;
const mounted: AppPage[] = [];
beforeAll(async () => {
  const pg = page(); ui = await import("/ui/js/hub-room-settings.js"); thread = await import("/ui/js/hub-room-thread.js"); i18n = await import("/assets/app-i18n.js"); pg.restore();
});
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } i18n.setLang("en", { store: false }); });
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); expect(f()).toBe(true); };
const row = { id: "g", kind: "group", name: "Team", role: "manager" };
const detail = (own: boolean, extra: Record<string, unknown> = {}) => ({ ok: true, room: { ...row }, me: { id: "me", role: "manager" }, members: [],
  settings: { membersCanAddOwnAgents: own, allMention: true, historyForNew: "since-join" }, ...extra });

describe("M-4237: the room store", () => {
  /** A group room's client: the room GET answers the Hub's settings as they are when asked; `hold` keeps the next GETs out. */
  function fakeClient() {
    const handlers: any[] = [], held: Array<() => void> = [];
    let own = false, holding = false, presence = "working";
    const client = {
      room: async () => { const answer = detail(own, { members: [{ id: "notes", kind: "agent", name: "Notes", role: "member", presence }] }); return holding ? new Promise((done) => held.push(() => done(answer))) : answer; },
      roomMessages: async () => ({ ok: true, messages: [], more: false }), roomPins: async () => ({ ok: true, pins: [] }), markRoomRead: async () => ({ ok: true }),
      subscribeRooms: (h: any) => { handlers.push(h); return () => {}; },
    };
    return { client, save: (v: boolean) => { own = v; },
      /** A member's presence changes on the Hub and its presence.changed reaches the page. */
      /** It changes on the Hub with no event reaching the page (the stream was away). */
      missedPresence: (v: string) => { presence = v; },
      presence: (v: string) => { presence = v; for (const h of handlers) h["presence.changed"]?.({ roomId: "g", memberId: "notes", presence: v }); }, hold: () => { holding = true; }, release: () => { holding = false; held.splice(0).forEach((go) => go()); }, held: () => held.length,
      /** The Hub's room.changed for a group room, as each member's stream projects it: the list row only. */
      changed: () => { for (const h of handlers) h["room.changed"]?.({ roomId: "g", room: { ...row } }); } };
  }

  it("a setting saved, then its room.changed while the re-read is out: the room's settings are the saved ones", async () => {
    const fx = fakeClient();
    const store = thread.createRoomStore("g", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    expect(store.detail().settings.membersCanAddOwnAgents).toBe(false);
    fx.save(true);                                                   // the PATCH answered ok
    fx.hold(); const reread = store.refresh();                       // the dialog's onChanged: the room read again
    await until(() => fx.held() > 0);
    fx.changed();                                                    // the save's event lands while that read is out
    fx.release(); await reread;
    await until(() => store.detail().settings.membersCanAddOwnAgents === true);
    store.stop?.();
  });

  it("Prism on #4952: room.changed, its read held, then a member's presence.changed: the read's settings land, the newer presence stays", async () => {
    const fx = fakeClient();
    const store = thread.createRoomStore("g", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    fx.hold();
    fx.save(true); fx.changed();                                     // another manager's save: its read goes out
    await until(() => fx.held() > 0);
    fx.presence("idle");                                             // newer, on the stream (the held read says "working")
    fx.release();
    await until(() => store.detail().settings.membersCanAddOwnAgents === true);
    expect(store.detail().members[0].presence, "the live presence stands").toBe("idle");
    store.stop?.();
  });

  it("a read asked after the presence.changed takes its own presence", async () => {
    const fx = fakeClient();
    const store = thread.createRoomStore("g", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    fx.presence("idle");
    fx.missedPresence("working");                                    // newer than the event, and only the read knows it
    await store.refresh();
    expect(store.detail().members[0].presence).toBe("working");
    store.stop?.();
  });

  it("another manager's change (only its room.changed reaches this page): read again and drawn", async () => {
    const fx = fakeClient();
    const store = thread.createRoomStore("g", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    fx.save(true); fx.changed();
    await until(() => store.detail().settings.membersCanAddOwnAgents === true);
    expect(store.detail().room.name).toBe("Team");
    store.stop?.();
  });
});

describe("M-4237: the settings dialog", () => {
  const mount = async (props: any) => { const pg = page(); mounted.push(pg); i18n.setLang("en", { store: false }); await pg.mount(h(ui.RoomSettings, props)); await settle(15); return { pg, again: async (next: any) => { await pg.mount(h(ui.RoomSettings, { ...props, ...next })); await settle(10); } }; };
  const client = (answer: any = { ok: true }) => ({ roomList: async () => ({ ok: true }), updateRoom: async () => answer });

  it("a new copy of the room with the old settings leaves a switch just turned on; the saved value from any manager is drawn", async () => {
    const { pg, again } = await mount({ client: client(), roomId: "g", detail: detail(false), onChanged: () => {} });
    const input = () => pg.root.querySelector("#hubRoomMemberAgents") as any;
    input().checked = true; fire(input(), "change"); await settle(10);
    expect(input().checked).toBe(true);
    await again({ detail: detail(false, { room: { ...row, name: "Team" } }) });   // the list row laid over the old copy
    expect(input().checked, "the switch stays on").toBe(true);
    await again({ detail: detail(true) });                                       // the re-read
    expect(input().checked).toBe(true);
    await again({ detail: detail(false) });                                      // another manager turned it off
    expect(input().checked).toBe(false);
  });

  it("@all and history follow their saved values the same way", async () => {
    const { pg, again } = await mount({ client: client(), roomId: "g", detail: detail(false), onChanged: () => {} });
    const all = () => pg.root.querySelector("#hubRoomAllMention") as any;
    all().checked = false; fire(all(), "change"); await settle(10);
    await again({ detail: detail(false) });
    expect(all().checked).toBe(false);
    const d = detail(false); (d.settings as any).historyForNew = "all";
    await again({ detail: d });
    const radio = (v: string) => [...pg.root.querySelectorAll('input[name="hubRoomHistory"]')].find((x: any) => x.value === v) as any;
    expect(radio("all").checked).toBe(true);
    expect(all().checked, "@all as saved: still off in this copy").toBe(false);
  });

  it.each([["en", "Only room managers can change this. Ask a room manager."], ["zh-TW", "只有房間管理員可以變更這項設定。請房間管理員協助。"]])(
    "refused for my role (%s): the switch goes back and says only room managers can change it", async (lang, text) => {
    const pg = page(); mounted.push(pg); i18n.setLang(lang, { store: false });
    await pg.mount(h(ui.RoomSettings, { client: client({ ok: false, status: 403, code: "denied" }), roomId: "g", detail: detail(false), onChanged: () => {} })); await settle(15);
    const input = pg.root.querySelector("#hubRoomMemberAgents") as any;
    input.checked = true; fire(input, "change"); await settle(10);
    expect(input.checked).toBe(false);
    expect(pg.root.querySelector(".hub-room-settings-error")?.textContent).toBe(text);
  });

  it("Prism on #4952: a tab that kept an older settings dictionary still has the refusal's words (they live with the dialog)", async () => {
    const { readFileSync } = await import("node:fs");
    // A retained hub-room-settings-strings.js (the release's) has no such key: the words must not come from it.
    expect(readFileSync(new URL("../src/ui/hub-room-settings-strings.js", import.meta.url), "utf8")).not.toContain("managersOnly");
    const pg = page(); mounted.push(pg); i18n.setLang("en", { store: false });
    await pg.mount(h(ui.RoomSettings, { client: client({ ok: false, status: 403, code: "denied" }), roomId: "g", detail: detail(false), onChanged: () => {} })); await settle(15);
    const input = pg.root.querySelector("#hubRoomMemberAgents") as any;
    input.checked = true; fire(input, "change"); await settle(10);
    expect(pg.root.querySelector(".hub-room-settings-error")?.textContent).toBe("Only room managers can change this. Ask a room manager.");
  });

  it("any other failure still says it was not saved", async () => {
    const { pg } = await mount({ client: client({ ok: false, status: 503, code: "unavailable" }), roomId: "g", detail: detail(false), onChanged: () => {} });
    const input = pg.root.querySelector("#hubRoomMemberAgents") as any;
    input.checked = true; fire(input, "change"); await settle(10);
    expect(input.checked).toBe(false);
    expect(pg.root.querySelector(".hub-room-settings-error")?.textContent).toBe("That was not saved. Try again.");
  });
});
