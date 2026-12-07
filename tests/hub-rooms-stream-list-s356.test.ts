/**
 * S-356 (S-344 F7): the Hub's chat list follows the rooms stream — a room's row as room.changed gives it (or its removal), a
 * message moving its room up with its words, one coalesced read for member.changed / invitation.changed bursts. With the
 * stream the full read is a 5-minute safety net; a Hub without it (an older Hub, a stub) still reads every 30 s.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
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
const realES = g.EventSource, realFetch = g.fetch, realSet = g.setInterval, realClear = g.clearInterval;
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  client.setHubClient(null); g.EventSource = realES; g.fetch = realFetch; g.setInterval = realSet; g.clearInterval = realClear;
});

/** The list at /ui/hub; `reads()` counts the full list reads (GET /hub/v1/rooms), `intervals` the timers set by ms. */
async function list(features?: string[]) {
  const fx = createHubRoomsFixture(features ? { features } : {});
  let listReads = 0, catalogReads = 0, gate: Promise<void> | null = null;
  g.fetch = async (url: string, init?: any) => {
    const path = new URL(String(url), "https://hub.fixture.test").pathname, get = !init?.method || init.method === "GET";
    if (get && path === "/hub/v1/rooms") { listReads++; if (gate) { const answer = fx.fetch(url, init); await gate; return answer; } }
    if (get && path === "/hub/v1/exposures") catalogReads++;
    return fx.fetch(url, init);
  };
  g.EventSource = fx.EventSource;
  const intervals: Array<{ ms: number; fn: () => void; cleared: boolean }> = [];
  g.setInterval = (fn: () => void, ms: number) => (ms >= 30_000 ? (intervals.push({ ms, fn, cleared: false }), -intervals.length) : realSet(fn, ms));
  g.clearInterval = (id: any) => (typeof id === "number" && id < 0 ? (intervals[-id - 1]!.cleared = true) : realClear(id));
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
  (pg.window as any).innerWidth = 1400;
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector('[data-room="room-rd"]'));
  await settle(20);
  const live = (ms: number) => intervals.filter(t => !t.cleared && t.ms === ms);
  /** The next list reads are answered (as the Hub had it when asked) only when `release()` is called. */
  const hold = () => { let release!: () => void; gate = new Promise<void>(r => { release = () => { gate = null; r(); }; }); return release; };
  return { pg, fx, reads: () => listReads, catalogReads: () => catalogReads, live, hold };
}
/** The sidebar list's rows in order, starred rows aside (they lead), each once. */
const order = (pg: AppPage) => [...new Set([...pg.root.querySelectorAll(".hub-rooms > [data-room]")]
  .filter((li: any) => !li.querySelector(".inst-favorite")).map((li: any) => li.getAttribute("data-room")))];
const rowText = (pg: AppPage, id: string) => (pg.root.querySelector(`.hub-rooms > [data-room="${id}"]`)?.textContent || "").replace(/\s+/g, " ");

describe("S-356: the chat list follows the rooms stream", () => {
  it("room.changed: the row as the event gives it, then its removal — no list read", async () => {
    const { pg, fx, reads } = await list();
    const before = reads();
    const rd = fx.rooms.find((r: any) => r.id === "room-rd")!;
    const row = (await (await fx.fetch("/hub/v1/rooms")).json()).rooms.find((r: any) => r.id === "room-rd");
    expect(rd).toBeTruthy();
    fx.emit("room.changed", { roomId: "room-rd", room: { ...row, name: "Renamed weekly sync" } }); await settle(20);
    expect(rowText(pg, "room-rd")).toContain("Renamed weekly sync");
    fx.emit("room.changed", { roomId: "room-rd", removed: true }); await settle(20);
    expect(pg.root.querySelector('.hub-rooms > [data-room="room-rd"]'), "gone from the list").toBeNull();
    expect(reads()).toBe(before);
  });

  it("message.added: the room moves up — no list read", async () => {
    const { pg, fx, reads } = await list();
    const before = reads();
    // Rows of one rank (unread rooms are listed first: the stream reads them through), the oldest of them moved up.
    const rows = (await (await fx.fetch("/hub/v1/rooms")).json()).rooms.filter((r: any) => !r.archived && r.kind === "group");
    for (const r of rows) fx.emit("unread.changed", { roomId: r.id, unread: 0 });
    await settle(10);
    const ids = rows.map((r: any) => r.id), groups = () => order(pg).filter(id => ids.includes(id));
    expect(ids.length).toBeGreaterThan(1);
    const last = groups().at(-1)!;
    const newest = Math.max(...fx.rooms.flatMap((r: any) => r.messages.map((m: any) => m.at)));
    fx.emit("message.added", { roomId: last, message: { id: "m-s356", roomId: last, at: newest + 60_000, sequence: 9999,
      author: { kind: "person", id: "person-chen", name: "陳主任" }, text: "Status moved to Friday", mentions: [] } });
    await settle(20);
    expect(groups()[0]).toBe(last);
    expect(reads()).toBe(before);
  });

  it("a question still waiting for its answer moves nothing; its answer does", async () => {
    const { pg, fx } = await list();
    const rows = (await (await fx.fetch("/hub/v1/rooms")).json()).rooms.filter((r: any) => !r.archived && r.kind === "group");
    for (const r of rows) fx.emit("unread.changed", { roomId: r.id, unread: 0 });
    await settle(10);
    const ids = rows.map((r: any) => r.id), groups = () => order(pg).filter(id => ids.includes(id));
    const first = groups()[0], last = groups().at(-1)!;
    const newest = Math.max(...fx.rooms.flatMap((r: any) => r.messages.map((m: any) => m.at)));
    const msg = (stage: string) => ({ id: "m-wait", roomId: last, at: newest + 60_000, sequence: 9999, author: { kind: "agent", id: "exp-01", name: "agent" },
      text: stage === "answered" ? "Done" : "", stage, mentions: [] });
    fx.emit("message.added", { roomId: last, message: msg("waiting") }); await settle(20);
    expect(groups()[0]).toBe(first);
    fx.emit("message.updated", { roomId: last, message: msg("answered") }); await settle(20);
    expect(groups()[0]).toBe(last);
  });

  it("a list read already on its way when the stream changes a row does not undo it (rename, removal, a message, a new room)", async () => {
    const { pg, fx, hold } = await list();
    const rows = (await (await fx.fetch("/hub/v1/rooms")).json()).rooms;
    const meta = (id: string) => pg.root.querySelector(`.hub-rooms > [data-room="${id}"] .v-meta`)?.textContent ?? null;
    const helperWas = meta("room-helper");
    const rd = rows.find((r: any) => r.id === "room-rd"), weekly = rows.find((r: any) => r.id === "room-weekly");
    for (const r of rows.filter((r: any) => !r.archived && r.kind === "group")) fx.emit("unread.changed", { roomId: r.id, unread: 0 });
    await settle(10);
    const release = hold();
    const reading = hubPanel.refreshRooms();
    await settle(5);
    fx.emit("room.changed", { roomId: "room-rd", room: { ...rd, unread: 0, name: "Renamed while reading" } });
    fx.emit("room.changed", { roomId: "room-weekly", removed: true });
    fx.emit("room.changed", { roomId: "room-new", room: { ...rd, id: "room-new", name: "Made while reading", unread: 0 } });
    fx.emit("message.added", { roomId: "room-helper", message: { id: "m-now", roomId: "room-helper", at: Date.now(), sequence: 9999,
      author: { kind: "agent", id: "exp-01", name: "agent" }, text: "Now", mentions: [] } });
    await settle(10);
    release(); await reading; await settle(20);
    expect(rowText(pg, "room-rd")).toContain("Renamed while reading");
    expect(pg.root.querySelector('.hub-rooms > [data-room="room-weekly"]'), "the removed room stays gone").toBeNull();
    expect(rowText(pg, "room-new")).toContain("Made while reading");
    expect(meta("room-helper"), "the message's time stays").not.toBe(helperWas);
    void weekly;
  });

  it("member.changed / invitation.changed in a burst: one list read", async () => {
    const { fx, reads } = await list();
    const before = reads();
    fx.emit("member.changed", { roomId: "room-rd" }); fx.emit("member.changed", { roomId: "room-weekly" }); fx.emit("invitation.changed", {});
    await until(() => reads() > before);
    await new Promise(r => setTimeout(r, hubPanel.ROOMS_REREAD_MS + 50)); await settle(10);
    expect(reads()).toBe(before + 1);
  });

  it("with the stream, the list and the catalog are read every 5 minutes, not every 30 s", async () => {
    const { live, reads } = await list();
    expect(live(hubPanel.ROOMS_MS)).toHaveLength(0);
    expect(live(hubPanel.ROOMS_SAFETY_MS).length).toBeGreaterThan(0);
    const before = reads();
    for (const t of live(hubPanel.ROOMS_SAFETY_MS)) t.fn();
    await settle(20);
    expect(reads()).toBe(before + 1);
  });

  it("an older Hub (no rooms stream) still reads the list every 30 s", async () => {
    const { pg, live, reads } = await list(["attachments-v1"]);
    expect(hubPanel.roomsPollMs()).toBe(hubPanel.ROOMS_MS);
    expect(live(hubPanel.ROOMS_SAFETY_MS)).toHaveLength(0);
    const ticks = live(hubPanel.ROOMS_MS);
    expect(ticks.length).toBeGreaterThan(0);
    const before = reads();
    for (const t of ticks) t.fn();
    await settle(20);
    expect(reads()).toBeGreaterThan(before);
    void pg;
  });

  it("the stub client (no Hub) has no stream: 30 s", () => {
    client.setHubClient(null);
    expect(hubPanel.roomsPollMs()).toBe(hubPanel.ROOMS_MS);
  });
});
