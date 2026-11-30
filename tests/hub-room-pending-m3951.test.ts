/**
 * M-3951 (Prism #4630, 2): my message is drawn before the Hub stores it, under `local:<key>`. Until the Hub has it, nothing
 * may name that id: no Reply (hover strip, menu, swipe or R all end in startReply), no Pin, no React, no Copy link. Once the
 * Hub's copy replaces it, Reply quotes the stored message, never the drawn one. Real page: the Hub panel on the rooms
 * fixture (tests/support/hub-rooms-fixture.ts), its send held until the test lets it go.
 */
import { afterEach, beforeAll, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
const realES = g.EventSource;
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; });

/** The group room "room-weekly" on the fixture, with its sends held until `release()`; `posts` are the sends' bodies. */
async function heldRoom() {
  const fx = createHubRoomsFixture(), realFetch = g.fetch, posts: any[] = [];
  let release: () => void = () => {};
  g.fetch = async (url: string, init?: any) => {
    if (String(url).endsWith("/hub/v1/rooms/room-weekly/messages") && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      await new Promise<void>((done) => { release = done; });
    }
    return fx.fetch(url, init);
  };
  g.EventSource = fx.EventSource;
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelectorAll(".hub-room-page .thread .msg").length > 5);
  return { pg, fx, posts, release: () => release(), restore: () => { g.fetch = realFetch; } };
}
const bubble = (pg: AppPage, text: string) => ([...pg.root.querySelectorAll(".hub-room-page .thread .msg.user")] as any[]).filter((m) => m.textContent.includes(text)).pop();
const menuItems = (pg: AppPage, el: any) => {
  fire(el.querySelector(".body") ?? el, "contextmenu", { clientX: 10, clientY: 10 });
  const items = [...pg.document.querySelectorAll(".msg-menu [data-item]")].map((b: any) => b.dataset.item);
  fire(pg.document, "keydown", { key: "Escape" });
  return items;
};

it("a message still being sent offers no Reply, Pin, React or link; once stored, Reply quotes the stored message", async () => {
  const r = await heldRoom();
  try {
    const box = r.pg.root.querySelector("#msgIn") as any;
    box.value = "Example pending message"; fire(box, "input"); await settle(5);
    fire(box, "keydown", { key: "Enter" }); await settle(10);
    const pending = bubble(r.pg, "Example pending message");
    expect(pending, "drawn before the Hub answers").toBeTruthy();
    expect(pending.querySelector('[data-act="reply"]')).toBeNull();
    expect(pending.querySelector('[data-act="reactPick"]')).toBeNull();
    const pendingItems = menuItems(r.pg, pending);
    expect(pendingItems).not.toContain("reply");
    expect(pendingItems).not.toContain("pin");
    expect(pendingItems).not.toContain("react");
    expect(pendingItems).not.toContain("copyLink");

    r.release(); await until(() => !!bubble(r.pg, "Example pending message")?.querySelector('[data-act="reply"]'));
    const stored = bubble(r.pg, "Example pending message");
    expect(stored.querySelector('[data-act="reply"]')).toBeTruthy();
    expect(menuItems(r.pg, stored)).toContain("reply");
    // Reply to it, then send: the quote names the Hub's id, never `local:`.
    fire(stored.querySelector('[data-act="reply"]'), "click"); await settle(10);
    box.value = "Example follow-up"; fire(box, "input"); await settle(5);
    fire(box, "keydown", { key: "Enter" }); await settle(10);
    r.release(); await settle(20);
    expect(r.posts).toHaveLength(2);
    const storedId = r.fx.rooms.find((x: any) => x.id === "room-weekly")!.messages.find((m: any) => m.idempotencyKey === r.posts[0].idempotencyKey)!.id;
    expect(r.posts[1].replyTo).toBe(storedId);
    expect(String(r.posts[1].replyTo)).not.toMatch(/^local:/);
  } finally { r.restore(); }
});
