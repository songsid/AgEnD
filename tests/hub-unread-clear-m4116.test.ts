/**
 * M-4116 (the user: "a chat's red dot only clears after I open it and wait a while; I can't clear it without opening it").
 * Root cause: the page's one Hub stream, once refused (a reconnect after sleep or a network change answered 429/5xx, a
 * Hub restart), dropped every listener for good — the list's unread.changed among them — so the list's badge waited for
 * its 30 s read. Now:
 * - a refused stream is joined again after a backoff, and the list hears unread.changed again;
 * - the open room's read clears its row's badge as soon as the Hub confirms it (no stream needed), and a list read that
 *   started before it does not bring the old count back;
 * - 標為已讀 / Mark as read in the row's menu (⋯, right-click) and 全部標為已讀 / Mark all as read above the list read the room
 *   on the Hub (POST /rooms/:id/read with no upTo), so a reload and other devices agree.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
const realES = g.EventSource, realFetch = g.fetch;
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); g.EventSource = realES; g.fetch = realFetch; vi.restoreAllMocks(); });

type Opts = { appBadge?: number[]; refuseFirst?: boolean; hold?: () => boolean; holdRead?: () => boolean; holdReadUncommitted?: () => boolean; patchList?: (body: any) => any; csrf?: () => string | null };
/** room-weekly open; `reads` every POST /read as [roomId, body]. `refuseFirst`: the page's first stream is refused (CLOSED). */
async function openRoom(fx = createHubRoomsFixture(), opts: Opts = {}) {
  const reads: Array<[string, any]> = [], held: Array<() => void> = [], heldReads: Array<() => void> = [];
  g.fetch = (url: string, init?: any) => {
    const m = /\/hub\/v1\/rooms\/([^/]+)\/read$/.exec(String(url));
    if (m && init?.method === "POST") reads.push([m[1]!, JSON.parse(init.body)]);
    if (m && init?.method === "POST" && opts.holdReadUncommitted?.())   // not on the Hub yet: applied when released
      return new Promise((done) => heldReads.push(() => done(fx.fetch(url, init))));
    if (m && init?.method === "POST" && opts.holdRead?.()) {
      const answer = fx.fetch(url, init);                             // applied on the Hub now; its answer arrives later
      return new Promise((done) => heldReads.push(() => done(answer)));
    }
    if (opts.csrf?.() && /\/hub\/v1\/session$/.test(String(url)) && (init?.method ?? "GET") === "GET")   // a new sign-in: a new token
      return fx.fetch(url, init).then((r: any) => ({ ...r, json: async () => ({ ...(await r.json()), csrf: opts.csrf!() }) }));
    if (opts.patchList && /\/hub\/v1\/rooms\?v=2$/.test(String(url)) && (init?.method ?? "GET") === "GET")
      return fx.fetch(url, init).then((r: any) => ({ ...r, json: async () => opts.patchList!(await r.json()) }));
    if (opts.hold?.() && /\/hub\/v1\/rooms\?v=2$/.test(String(url)) && (init?.method ?? "GET") === "GET") {
      const answer = fx.fetch(url, init);                             // the Hub's answer as it is NOW, delivered later
      return new Promise((done) => held.push(() => done(answer)));
    }
    return fx.fetch(url, init);
  };
  let made = 0;
  class Stream extends (fx.EventSource as any) {
    constructor(url: string) {
      super(url);
      if (opts.refuseFirst && made++ === 0) { this.close(); setTimeout(() => this.refuse(), 0); }   // 429: the browser gives up (CLOSED)
    }
    private errs: Array<(e: unknown) => void> = [];
    private opens: Array<(e: unknown) => void> = [];
    addEventListener(name: string, fn: any) {
      if (name === "error") this.errs.push(fn);
      else if (name === "open") { this.opens.push(fn); if (this.readyState === 1) setTimeout(() => { if (this.readyState === 1) fn({}); }, 0); }   // a browser's open, once connected
      else super.addEventListener(name, fn);
    }
    refuse() { this.readyState = 2; for (const fn of this.errs) fn({}); }
  }
  g.EventSource = Stream;
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-weekly", storage: { agend_tour_done: "1" } });
  if (opts.appBadge) {
    g.navigator.standalone = true;
    g.navigator.setAppBadge = async (n: number) => { opts.appBadge!.push(n); };
    g.navigator.clearAppBadge = async () => { opts.appBadge!.push(0); };
  }
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  const tree = h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} });
  await pg.mount(opts.appBadge ? h(hubPanel.HubWorkspace, {}, tree) : tree);
  await until(() => pg.root.querySelectorAll(".hub-room-page .thread .msg").length > 5 && reads.length > 0);
  const shell2 = () => h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} });
  return { pg, fx, reads, held, heldReads, remount: async () => { await pg.unmount(); hubPanel.resetHubSession(); await pg.mount(shell2()); } };
}
const badge = (pg: AppPage, id: string) => pg.root.querySelector(`[data-room="${id}"] .nav-count`)?.textContent ?? null;
const room = (fx: any, id: string) => fx.rooms.find((r: any) => r.id === id);
/** room-rd with one unread (its first, system, row read) before the page reads the list. */
const withUnreadRd = () => { const fx = createHubRoomsFixture(), rd = room(fx, "room-rd"); rd.readUpTo = rd.messages[0].id; return fx; };
/** A message from someone else lands in room-rd on the "Hub" (after any read), and the stream says its count. */
const landInRd = (fx: any, id: string, emit = true) => {
  const rd = room(fx, "room-rd"), last = rd.messages.at(-1);
  rd.messages.push({ ...last, id, text: `${id}, after the read`, at: last.at + 1 });
  const from = rd.readUpTo ? rd.messages.findIndex((m: any) => m.id === rd.readUpTo) + 1 : 0;
  const n = rd.messages.slice(from).filter((m: any) => m.author.kind !== "system").length;
  if (emit) fx.emit("unread.changed", { roomId: "room-rd", unread: n });
  return n;
};
const menuItem = (pg: AppPage, label: string) => [...pg.root.querySelectorAll("[role=menuitem]")].find((b: any) => b.textContent.trim() === label) as any;

describe("M-4116: a room's unread clears at once, and can be cleared without opening it", () => {
  it("after a refused stream: the open room's read clears its badge at once, and the list's stream is joined again", async () => {
    const retries: Array<() => void> = [], real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms: any, ...a: any[]) => {
      if (ms === client.ROOM_STREAM_RETRY_MS) { retries.push(fn); return 0 as any; }
      return real(fn, ms, ...a);
    }) as any);
    const fx = withUnreadRd();
    const { pg, reads } = await openRoom(fx, { refuseFirst: true });
    expect(reads[0]![0]).toBe("room-weekly");
    await until(() => badge(pg, "room-weekly") === null);
    expect(badge(pg, "room-weekly"), "the read alone clears it: no stream event arrived").toBeNull();
    expect(badge(pg, "room-rd")).toBe("1");
    // the refused stream: each subscriber waits ROOM_STREAM_RETRY_MS (not the list's 30 s), then joins a new stream
    await until(() => retries.length > 0);
    expect(retries.length).toBeGreaterThan(0);
    for (const fn of retries.splice(0)) fn();
    await settle(10);
    fx.emit("unread.changed", { roomId: "room-rd", unread: 4 });
    await until(() => badge(pg, "room-rd") === "4");
    expect(badge(pg, "room-rd"), "the list hears unread.changed again").toBe("4");
  });

  it("Mark as read in a row's menu reads the whole room on the Hub; right-click opens the same menu", async () => {
    const fx = withUnreadRd();
    const { pg, reads } = await openRoom(fx);
    await until(() => badge(pg, "room-rd") === "1");
    // right-click: the row's menu, as the Fleet sidebar's (instance-nav.js)
    fire(pg.root.querySelector(`[data-room="room-rd"]`) as any, "contextmenu");
    await until(() => !!menuItem(pg, "Mark as read"));
    expect(pg.root.querySelector(".hub-room-context [role=menu]")).toBeTruthy();
    const before = reads.length;
    menuItem(pg, "Mark as read").click();
    await until(() => badge(pg, "room-rd") === null);
    expect(reads.slice(before)).toEqual([["room-rd", {}]]);
    expect(badge(pg, "room-rd")).toBeNull();
    expect(room(fx, "room-rd").readUpTo, "read on the Hub: a reload and other devices agree").toBe(room(fx, "room-rd").messages.at(-1).id);
    // a read room offers no Mark as read
    (pg.root.querySelector(`[data-room="room-rd"] .inst-row-menu > button`) as any).click();
    await settle(10);
    expect(menuItem(pg, "Mark as read")).toBeUndefined();
  });

  it("keeps the list and every row mounted while the open room gains and clears unread", async () => {
    const fx = createHubRoomsFixture();
    for (const room of fx.rooms) room.readUpTo = room.messages.at(-1)?.id ?? null;
    let hold = false;
    const { pg, heldReads } = await openRoom(fx, { holdReadUncommitted: () => hold });
    const room = fx.rooms.find(r => r.id === "room-weekly")!;
    await until(() => !pg.root.querySelector(".hub-read-all-btn"));
    const section = pg.root.querySelector("#sidebar .hub-side-rooms .side-section")!;
    const children = () => [...section.children];
    const before = children();
    const nodes = [...section.querySelectorAll(".hub-rooms > [data-room]")];
    expect(nodes.length).toBeGreaterThan(1);
    const emptyTime = section.querySelector('[data-room="room-assistant"] .v-meta')!;
    expect(emptyTime.childNodes.length).toBe(0);
    section.scrollTop = 42;
    const stable = () => {
      expect(children().length).toBe(before.length);
      before.forEach((node, i) => expect(children()[i] === node).toBe(true));
      for (const node of nodes) expect(section.querySelector('[data-room="' + node.getAttribute("data-room") + '"]') === node).toBe(true);
      expect(section.scrollTop).toBe(42);
    };
    hold = true;
    const author = room.messages.find(m => m.author.kind === "person" && m.author.id !== FIXTURE_ME.id)!.author;
    for (let i = 1; i <= 3; i++) {
      const message = { id: "incoming-" + i, roomId: room.id, at: Date.now() + i * 60000, text: "Update " + i, author, mentions: [] };
      room.messages.push(message);
      fx.emit("message.added", { roomId: room.id, message, unread: 1 });
      await until(() => heldReads.length > 0 && !!section.querySelector(".hub-read-all-btn"));
      expect(badge(pg, room.id)).toBe("1");
      expect(section.querySelector(".hub-read-all-btn")).toBeTruthy();
      stable();
      expect(heldReads).toHaveLength(1);
      heldReads.shift()!();
      await until(() => !section.querySelector(".hub-read-all-btn"));
      expect(badge(pg, room.id)).toBeNull();
      stable();
    }
  });

  it("Mark all as read reads every unread room, and goes when nothing is unread", async () => {
    const fx = withUnreadRd();
    // a one-to-one with its agent's messages unread too: two rooms to read
    const direct = fx.rooms.find((r: any) => r.kind === "direct" && !r.archived && r.messages.some((m: any) => m.author.kind === "agent" && m.text))!;
    expect(direct).toBeTruthy();
    direct.readUpTo = null;
    const appBadge: number[] = [];
    const { pg, reads } = await openRoom(fx, { appBadge });
    await until(() => !!pg.root.querySelector(".hub-read-all-btn") && badge(pg, direct.id) !== null);
    expect(badge(pg, "room-rd")).toBe("1");
    expect(appBadge.at(-1)).toBe(1 + Number(badge(pg, direct.id)));
    const n = landInRd(fx, "new-unread");
    expect(appBadge.at(-1)).toBe(n + Number(badge(pg, direct.id)));
    const btn = pg.root.querySelector(".hub-read-all-btn") as any;
    expect(btn.textContent.trim()).toBe("Mark all as read");
    const before = reads.length;
    btn.click();
    await until(() => !pg.root.querySelector(".hub-read-all-btn"));
    expect(appBadge.at(-1)).toBe(0);
    expect(reads.slice(before).map(([id]) => id).sort()).toEqual([direct.id, "room-rd"].sort());
    expect(reads.slice(before).every(([, body]) => JSON.stringify(body) === "{}")).toBe(true);
    expect([badge(pg, "room-rd"), badge(pg, direct.id)]).toEqual([null, null]);
    for (const r of [room(fx, "room-rd"), direct]) expect(r.readUpTo).toBe(r.messages.at(-1).id);
  });

  it("a list read that started before the room was read does not bring its old count back", async () => {
    const fx = withUnreadRd();
    let holding = false;
    const { pg, held } = await openRoom(fx, { hold: () => holding });
    await until(() => badge(pg, "room-rd") === "1");
    holding = true;
    const reading = hubPanel.refreshRooms();                        // the list's 30 s read, answered with room-rd at 1
    await until(() => held.length > 0);
    holding = false;
    fire(pg.root.querySelector(`[data-room="room-rd"]`) as any, "contextmenu");
    await until(() => !!menuItem(pg, "Mark as read"));
    menuItem(pg, "Mark as read").click();
    await until(() => badge(pg, "room-rd") === null);
    held.splice(0).forEach((go) => go());
    await reading;
    expect(badge(pg, "room-rd"), "the older list read's answer does not put the old count back").toBeNull();   // not just healed by a later read
    await settle(10);
    expect(badge(pg, "room-rd"), "the older list read keeps the room read").toBeNull();
  });

  // Prism on #4767 (P2): a read's late answer, or a list read from before it, never hides a newer positive count.
  it("a read answered late does not clear a newer unread that the stream sent meanwhile", async () => {
    const fx = withUnreadRd();
    let holding = false;
    const { pg, heldReads } = await openRoom(fx, { holdRead: () => holding });
    await until(() => badge(pg, "room-rd") === "1");
    holding = true;
    fire(pg.root.querySelector(`[data-room="room-rd"]`) as any, "contextmenu");
    await until(() => !!menuItem(pg, "Mark as read"));
    menuItem(pg, "Mark as read").click();
    await until(() => heldReads.length > 0);
    holding = false;
    const n = landInRd(fx, "msg-after-read");                       // a message after the read's point, on the stream
    await until(() => badge(pg, "room-rd") === String(n));
    heldReads.splice(0).forEach((go) => go());
    await settle(30);
    expect(badge(pg, "room-rd"), "the stream's newer count stands").toBe(String(n));
  });

  it("a list read from before the read does not hide a newer positive count from the stream", async () => {
    const fx = withUnreadRd();
    let holding = false;
    const { pg, held } = await openRoom(fx, { hold: () => holding });
    await until(() => badge(pg, "room-rd") === "1");
    holding = true;
    const reading = hubPanel.refreshRooms();                        // answered with room-rd at 1
    await until(() => held.length > 0);
    holding = false;
    fire(pg.root.querySelector(`[data-room="room-rd"]`) as any, "contextmenu");
    await until(() => !!menuItem(pg, "Mark as read"));
    menuItem(pg, "Mark as read").click();
    await until(() => badge(pg, "room-rd") === null);
    const n = landInRd(fx, "msg-after-read");
    await until(() => badge(pg, "room-rd") === String(n));
    held.splice(0).forEach((go) => go());
    await reading; await settle(30);
    expect(badge(pg, "room-rd"), "neither the read nor the older list read hides it").toBe(String(n));
  });

  // Prism (P2): the reconnect's list read is a fresh one, not one that was already in flight before the drop.
  it("after a reconnect the list is read again even when a list read was in flight", async () => {
    const retries: Array<() => void> = [], real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms: any, ...a: any[]) => {
      if (ms === client.ROOM_STREAM_RETRY_MS) { retries.push(fn); return 0 as any; }
      return real(fn, ms, ...a);
    }) as any);
    const fx = createHubRoomsFixture();
    let holding = false;
    const { pg, held } = await openRoom(fx, { refuseFirst: true, hold: () => holding });
    await until(() => retries.length > 0);
    expect(badge(pg, "room-rd")).toBeNull();
    holding = true;
    const reading = hubPanel.refreshRooms();                        // started while the stream is away: room-rd at 0
    await until(() => held.length > 0);
    holding = false;
    const rd = room(fx, "room-rd"); rd.readUpTo = rd.messages[0].id;  // a message counted while nothing is heard
    for (const fn of retries.splice(0)) fn();                       // the stream is joined again and opens: reconnected
    await settle(10);
    held.splice(0).forEach((go) => go());
    await reading;
    await until(() => badge(pg, "room-rd") === "1");
    expect(badge(pg, "room-rd"), "a fresh list read follows the one in flight").toBe("1");
  });

  // Prism (P2): a Mark all click belongs to its sign-in.
  it("Mark all sends no later batch once the page is signed in as someone else (or signed out)", async () => {
    const fx = withUnreadRd(), rd = room(fx, "room-rd");
    for (let i = 1; i <= 4; i++) fx.rooms.push({ ...structuredClone(rd), id: `room-extra-${i}`, name: `Extra ${i}` });
    let holding = true;
    const { pg, reads, heldReads } = await openRoom(fx, { holdRead: () => holding });
    heldReads.splice(0).forEach((go) => go());                       // the open room's own read
    await until(() => !!pg.root.querySelector(".hub-read-all-btn") && badge(pg, "room-extra-4") === "1");
    const before = reads.length;
    (pg.root.querySelector(".hub-read-all-btn") as any).click();
    await until(() => reads.length - before === 4);
    expect(reads.length - before, "the first batch of four").toBe(4);
    hubPanel.resetHubSession();                                     // another sign-in (or a sign-out) on this page
    holding = false;
    heldReads.splice(0).forEach((go) => go());
    await settle(30);
    expect(reads.length - before, "no fifth read under the next sign-in").toBe(4);
  });

  // Prism (P3): an @ alone (count 0) goes with a confirmed read too.
  it("a row with an @ but no count loses its @ once Mark as read is confirmed", async () => {
    // the stream stays away: the confirmed read alone must clear the @ (no stream count or fresh list read to lean on)
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms: any, ...a: any[]) => (ms === client.ROOM_STREAM_RETRY_MS ? 0 : real(fn, ms, ...a))) as any);
    const fx = createHubRoomsFixture(), rd = room(fx, "room-rd"), readTo = rd.readUpTo;
    // the Hub's @ on a row with no count — until the row is read on the Hub (its read position moves)
    const { pg } = await openRoom(fx, { refuseFirst: true, patchList: (body) => ({ ...body, rooms: body.rooms.map((r: any) => (r.id === "room-rd" && rd.readUpTo === readTo ? { ...r, unread: 0, mentioned: true } : r)) }) });
    rd.messages.push({ ...rd.messages.at(-1), id: "msg-at-me", text: "an @ for me", at: rd.messages.at(-1).at + 1, author: { ...rd.messages.at(-1).author, id: FIXTURE_ME.id } });   // my own: no count
    await until(() => !!pg.root.querySelector(`[data-room="room-rd"] .hub-room-at`));
    expect(badge(pg, "room-rd")).toBeNull();
    fire(pg.root.querySelector(`[data-room="room-rd"]`) as any, "contextmenu");
    await until(() => !!menuItem(pg, "Mark as read"));
    menuItem(pg, "Mark as read").click();
    await until(() => !pg.root.querySelector(`[data-room="room-rd"] .hub-room-at`));
    expect(pg.root.querySelector(`[data-room="room-rd"] .hub-room-at`)).toBeNull();
  });

  // Prism on #4767, second round (P2): with the stream away, a list read is the Hub's word too.
  for (const order of ["list applied, then the late answer", "the late answer, then a list read sent after the read"]) {
    it(`with the stream away, a newer unread from a list read stands (${order})`, async () => {
      const retries: Array<() => void> = [], real = globalThis.setTimeout;
      vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms: any, ...a: any[]) => {
        if (ms === client.ROOM_STREAM_RETRY_MS) { retries.push(fn); return 0 as any; }   // the stream stays away
        return real(fn, ms, ...a);
      }) as any);
      const fx = withUnreadRd(), rd = room(fx, "room-rd");
      let holdingRead = false, holdingList = false;
      const { pg, heldReads, held } = await openRoom(fx, { refuseFirst: true, holdRead: () => holdingRead, hold: () => holdingList });
      await until(() => badge(pg, "room-rd") === "1");
      holdingRead = true;
      fire(pg.root.querySelector(`[data-room="room-rd"]`) as any, "contextmenu");
      await until(() => !!menuItem(pg, "Mark as read"));
      menuItem(pg, "Mark as read").click();
      await until(() => heldReads.length > 0);                      // read through A on the Hub; its answer is late
      holdingRead = false;
      rd.messages.push({ ...rd.messages.at(-1), id: "msg-b-4116", text: "B, after the read", at: rd.messages.at(-1).at + 1 });   // B: unread
      if (order.startsWith("list applied")) {
        await hubPanel.refreshRooms();
        await until(() => badge(pg, "room-rd") === "1");
        heldReads.splice(0).forEach((go) => go());
      } else {
        holdingList = true;
        const reading = hubPanel.refreshRooms();                    // sent after the read: it has B
        await until(() => held.length > 0);
        holdingList = false;
        heldReads.splice(0).forEach((go) => go());
        await settle(10);
        held.splice(0).forEach((go) => go());
        await reading;
      }
      await settle(20);
      expect(badge(pg, "room-rd"), "B is still unread on the Hub").toBe("1");
    });
  }

  // Prism, second round (P2): signing out and in again as the same person is a new sign-in.
  it("Mark all sends no later batch after signing in again as the same person", async () => {
    const fx = withUnreadRd(), rd = room(fx, "room-rd");
    for (let i = 1; i <= 4; i++) fx.rooms.push({ ...structuredClone(rd), id: `room-extra-${i}`, name: `Extra ${i}` });
    let holding = true, token: string | null = null;
    const { pg, reads, heldReads, remount } = await openRoom(fx, { holdRead: () => holding, csrf: () => token });
    heldReads.splice(0).forEach((go) => go());
    await until(() => !!pg.root.querySelector(".hub-read-all-btn") && badge(pg, "room-extra-4") === "1");
    const before = reads.length;
    (pg.root.querySelector(".hub-read-all-btn") as any).click();
    await until(() => reads.length - before === 4);
    token = "csrf-second-sign-in";                                  // the same login, a new sign-in
    await remount();
    await until(() => !!pg.root.querySelector(`[data-room="room-rd"]`));
    holding = false;
    heldReads.splice(0).forEach((go) => go());
    await settle(30);
    const batch = reads.slice(before).map(([id]) => id).filter((id) => id !== "room-weekly");   // the reopened room reads itself: its own
    expect(batch.length, `no fifth read under the new sign-in: ${batch.join(" ")}`).toBe(4);
    expect(batch).not.toContain("room-extra-4");
  });

  // Prism on #4767, third round (P2): the competing report can also be OLDER than the read (a list read the Hub answered
  // before it committed the read). The page cannot tell which, so it reads the list again once the read is confirmed.
  it("with the stream away, a list read the Hub answered before committing the read does not keep the old count", async () => {
    const retries: Array<() => void> = [], real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms: any, ...a: any[]) => {
      if (ms === client.ROOM_STREAM_RETRY_MS) { retries.push(fn); return 0 as any; }
      return real(fn, ms, ...a);
    }) as any);
    const fx = withUnreadRd();
    let holding = false;
    const { pg, heldReads } = await openRoom(fx, { refuseFirst: true, holdReadUncommitted: () => holding });
    await until(() => badge(pg, "room-rd") === "1");
    holding = true;
    fire(pg.root.querySelector(`[data-room="room-rd"]`) as any, "contextmenu");
    await until(() => !!menuItem(pg, "Mark as read"));
    menuItem(pg, "Mark as read").click();
    await until(() => heldReads.length > 0);                        // sent, not yet committed on the Hub
    holding = false;
    await hubPanel.refreshRooms();                                  // started after the read, answered before it: still 1
    expect(badge(pg, "room-rd")).toBe("1");
    heldReads.splice(0).forEach((go) => go());                      // the read commits and is confirmed
    await until(() => badge(pg, "room-rd") === null);
    expect(badge(pg, "room-rd"), "a fresh list read after the confirmation has the Hub's 0").toBeNull();
  });
});
