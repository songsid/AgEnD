/**
 * M-4169: switching Hub rooms drew a provisional frame, then the room's own. HubRoomPage loaded the members panel module
 * on every mount and showed the rail only once that module and the room's read were both in, so the first frames had no
 * rail (the chat full width), no members button, and a box without the room's hints (the list's row was not given to it);
 * the read then brought the rail back and every column moved. Closing the rail lasted one room: the next opened it again.
 * Now a room switch draws the final frame at once:
 * - the rail's place (and the members button) from the first render, a skeleton in it until the members are in;
 * - a room read before: its members, purpose card and hints from that read until its own read answers;
 * - the box's hints from the list's row on a first visit;
 * - the rail hidden stays hidden on the next room (this device's choice, the one-to-one chat's context rail's key).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(fn(), "waited for").toBeTruthy(); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
const realES = g.EventSource, realMM = g.matchMedia, realFetch = g.fetch;
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  client.setHubClient(null); i18n.setLang("en", { store: false });
  g.EventSource = realES; g.matchMedia = realMM; g.fetch = realFetch;
});

/** A desk (the rail's width) on the weekly room; `held` rooms' reads (GET /hub/v1/rooms/<id>) wait until released. */
async function desk(storage: Record<string, string> = {}) {
  const fx = createHubRoomsFixture();
  const held = new Map<string, Array<() => void>>();
  const hold = (id: string) => { held.set(id, []); };
  const release = (id: string) => { const waiting = held.get(id) || []; held.delete(id); for (const go of waiting) go(); };
  g.fetch = async (url: string, init?: any) => {
    const m = String(url).match(/\/hub\/v1\/rooms\/([^/?]+)$/);
    if (m && (!init || !init.method || init.method === "GET") && held.has(m[1]!)) await new Promise<void>((go) => held.get(m[1]!)!.push(go));
    return fx.fetch(url, init);
  };
  g.EventSource = fx.EventSource;
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1", ...storage } });
  g.matchMedia = (q: string) => ({ matches: /min-width/.test(q), addEventListener() {}, removeEventListener() {} });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub");
  mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  return { pg, hold, release };
}
const $ = (pg: AppPage, sel: string) => pg.root.querySelector(sel) as any;
const roomPage = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"]`);
const members = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] > .u-rail .hub-room-members`);
const placeholder = (pg: AppPage, id: string) => String($(pg, `.hub-room-page[data-room="${id}"] #msgIn`)?.getAttribute("aria-label") || "");
/** One render after the switch: what the person sees first. */
const go = async (path: string) => { router.navigate(path); await settle(0); };

describe("a Hub room switch draws the room's final frame at once (M-4169)", () => {
  it("first visit: the rail's place and the members button at once, a skeleton until the read; the box has the room's hints", async () => {
    const { pg, hold, release } = await desk();
    await until(() => members(pg, "room-weekly"));
    hold("room-rd");
    await go("/ui/hub?room=room-rd");
    await until(() => roomPage(pg, "room-rd"));
    const first = roomPage(pg, "room-rd");
    expect(first.classList.contains("with-rail"), "the chat keeps the rail's column").toBe(true);
    expect($(pg, '.hub-room-page[data-room="room-rd"] > .u-rail .skeleton'), "a skeleton in the rail while the read is out").toBeTruthy();
    expect($(pg, '.hub-room-page[data-room="room-rd"] .hub-room-rail-toggle'), "the members button is there from the start").toBeTruthy();
    expect($(pg, '.hub-room-page[data-room="room-rd"] .hub-room-menu'), "⋯ is there from the start (the header's tools keep their place)").toBeTruthy();
    expect(placeholder(pg, "room-rd")).toContain("專案例會");                    // the room's own words, from the list's row
    expect($(pg, '.hub-room-page[data-room="room-rd"] .hub-room-hint'), "the @agent hint under the box").toBeTruthy();
    release("room-rd");
    await until(() => members(pg, "room-rd"));
    expect($(pg, '.hub-room-page[data-room="room-rd"] > .u-rail .skeleton')).toBeNull();
  });

  it("back to a room read before: its members at once, from that read, while its own read is out", async () => {
    const { pg, hold, release } = await desk();
    await until(() => members(pg, "room-weekly"));
    await go("/ui/hub?room=room-rd");
    await until(() => members(pg, "room-rd"));
    hold("room-weekly");
    await go("/ui/hub?room=room-weekly");
    await until(() => roomPage(pg, "room-weekly"));
    expect(members(pg, "room-weekly"), "the members from the last read, not a skeleton").toBeTruthy();
    expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail .skeleton')).toBeNull();
    release("room-weekly");
    await settle(20);
    expect(members(pg, "room-weekly")).toBeTruthy();
  });

  it("the rail hidden stays hidden on the next room (and on a reload: this device's choice)", async () => {
    const { pg } = await desk();
    await until(() => members(pg, "room-weekly"));
    const close = $(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail .u-rail-head button');
    close.click(); await settle(10);
    expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail')).toBeNull();
    expect(g.localStorage.getItem("agend_hub_context")).toBe("0");
    await go("/ui/hub?room=room-rd");
    await until(() => roomPage(pg, "room-rd"));
    await settle(20);
    expect($(pg, '.hub-room-page[data-room="room-rd"] > .u-rail'), "no rail on the next room").toBeNull();
    expect(roomPage(pg, "room-rd").classList.contains("with-rail")).toBe(false);
    // The members button brings it back, and that is kept too.
    $(pg, '.hub-room-page[data-room="room-rd"] .hub-room-rail-toggle').click(); await settle(10);
    await until(() => members(pg, "room-rd"));
    expect(g.localStorage.getItem("agend_hub_context")).toBe("1");
  });
});
