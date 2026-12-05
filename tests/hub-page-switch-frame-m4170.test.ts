/**
 * M-4170: Hub page switches draw the page's final frame, as M-4169 made room switches do.
 * - A: the chats and the other pages are different panels. Before, one `.panel-body` was kept and moved under (or out from
 *   under) the page header, a re-layout on every chats ↔ page switch (Administration → Chats scored .148).
 * - B: the sharing pointer waits for its Fleet and pairing reads, with a one-second cap.
 * - C: a room whose first read failed draws the viewer's own messages as theirs, from the list row's own member id, so
 *   nothing moves sides when the retry answers; its rail keeps its column, empty (no loading skeleton beside the retry).
 * - D: the composer's Attach, held or off, is dimmed like the other off controls.
 * - E: a held box whose read is slow (not failed) says "Loading…" after a second; a failed read says so when it fails, while
 *   the history may still be out.
 * - G: the members panel offers no second "Add a purpose" beside the purpose card; a set purpose still shows there.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 400) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(fn(), "waited for").toBeTruthy(); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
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

let signIns = 0;
const MINE = [{ id: "exp-mine-1", displayName: "my-notes", state: "published", grants: [], kind: "fleet" }];
/**
 * A desk on the Hub (the rooms fixture, plus the Fleet pointer's data). `hold(path)` keeps a GET of that path
 * unanswered until `release(path)`; `fail(path)` answers it 503 until `heal(path)`; `patch` edits an answer's body.
 */
async function desk({ patch, url = "/ui/hub?room=room-rd", onFetch, features }: { patch?: (path: string, body: any) => void; url?: string; onFetch?: (method: string, path: string) => void; features?: string[] } = {}) {
  const fx = createHubRoomsFixture({ csrf: `csrf-m4170-${++signIns}`, ...(features ? { features } : {}) });
  const held = new Map<string, Array<() => void>>(), failing = new Set<string>();
  const hold = (path: string) => { held.set(path, []); };
  const release = (path: string) => { const waiting = held.get(path) || []; held.delete(path); for (const go of waiting) go(); };
  const fail = (path: string) => { failing.add(path); }, heal = (path: string) => { failing.delete(path); };
  const json = (body: any) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });
  g.fetch = async (input: string, init?: any) => {
    const method = init?.method || "GET", path = new URL(String(input), "http://127.0.0.1:19280").pathname;
    onFetch?.(method, path);
    let res: any = method === "GET" && failing.has(path) ? { ok: false, status: 503, headers: { get: () => null }, json: async () => ({ code: "unavailable" }) }
      : method === "GET" && path === "/hub/v1/exposures" ? json({ mine: MINE, shared: [] })
      : method === "GET" && path === "/hub/v1/me/fleets" ? json({ fleets: [{ id: "fleet-lab", label: "Sample Fleet", connected: true }] })
      : method === "GET" && path === "/hub/v1/pairings" ? json({ pairings: [] })
      : method === "GET" && path === "/hub/v1/me/welcome" ? json({ mode: "groups", connect: { state: "allow", fleets: [], maxFleets: 3 }, publish: { state: "allow" } })
      : method === "GET" && path === "/hub/v1/join/metadata" ? json({ features: ["company-join-v1"] })
      : await fx.fetch(input, init);
    if (patch && res.ok) { const body = await res.json(); patch(path, body); const bytes = JSON.stringify(body); res = { ...res, json: async () => JSON.parse(bytes) }; }
    if (method === "GET" && held.has(path)) await new Promise<void>((go) => held.get(path)!.push(go));
    return res;
  };
  g.EventSource = fx.EventSource;
  const pg = page({ url: `http://127.0.0.1:19280${url}`, storage: { agend_tour_done: "1" } });
  g.matchMedia = (q: string) => ({ matches: /min-width/.test(q), addEventListener() {}, removeEventListener() {} });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub");
  mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  return { pg, fx, hold, release, fail, heal };
}
const $ = (pg: AppPage, sel: string) => pg.root.querySelector(sel) as any;
const $$ = (pg: AppPage, sel: string) => [...pg.root.querySelectorAll(sel)] as any[];
const go = async (path: string) => { router.navigate(path); await settle(0); };
const members = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] > .u-rail .hub-room-members`);
const box = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] #msgIn`);
const placeholder = (pg: AppPage, id: string) => String(box(pg, id)?.getAttribute("aria-label") || "");
const parts = (pg: AppPage) => $(pg, ".hub-page-body > .hub-page-parts");
const partsHeld = (pg: AppPage) => !!parts(pg) && parts(pg).hasAttribute("hidden");
const shown = (pg: AppPage) => !!parts(pg) && !parts(pg).hasAttribute("hidden");
/** The group rows say whose they are, as the Hub's list does (M-4170): the fixture's me is in every room it lists. */
const ownIds = (path: string, body: any) => { if (path === "/hub/v1/rooms" && Array.isArray(body?.rooms)) for (const r of body.rooms) if (r.kind === "group") r.memberId = FIXTURE_ME.id; };

describe("Hub page switches draw the page's final frame (M-4170)", () => {
  it("A: the chats and a page are different panels — the chats' body is not moved under the page's header", async () => {
    const { pg } = await desk();
    await until(() => members(pg, "room-rd"));
    const chats = $(pg, '[data-effect-panel="hub"] > .panel-body.hub-chat-body');
    expect(chats).toBeTruthy();
    await go("/ui/hub/admin");
    await until(() => $(pg, '[data-effect-panel="hub"] > .panel-body.hub-page-body'));
    expect(pg.root.contains(chats), "the chats' body is gone, not reused").toBe(false);
    const admin = $(pg, '[data-effect-panel="hub"] > .panel-body.hub-page-body');
    await go("/ui/hub?room=room-rd");
    await until(() => $(pg, '[data-effect-panel="hub"] > .panel-body.hub-chat-body'));
    expect(pg.root.contains(admin), "the page's body is gone, not reused").toBe(false);
  });

  it("B: the pointer waits for the Fleet and pending pairings reads", async () => {
    const { pg, hold, release } = await desk();
    await until(() => members(pg, "room-rd"));
    hold("/hub/v1/me/fleets");
    hold("/hub/v1/pairings");
    await go("/ui/hub/exposures");
    await until(() => parts(pg));
    expect(partsHeld(pg)).toBe(true);
    release("/hub/v1/pairings");
    await settle(40);
    expect(partsHeld(pg)).toBe(true);
    release("/hub/v1/me/fleets");
    await until(() => shown(pg));
    expect(parts(pg).textContent).toContain("Sample Fleet");
    expect($(pg, ".hub-page-body > .skeleton")).toBeNull();
  });

  it("B: a part still drawing a loading skeleton (one reading through the Hub's own client) holds the page until it is in", async () => {
    let busy = true, shownAt = 0;
    const hold = hubPanel.createPageHold(() => { shownAt = Date.now(); });
    hold.st.parts = { querySelector: (sel: string) => (busy && /\.skeleton/.test(sel) ? {} : null) };
    void hold.watch();
    await wait(200);
    expect(shownAt, "held while a skeleton is drawn").toBe(0);
    busy = false;
    await wait(150);
    expect(shownAt, "shown once it is in").toBeGreaterThan(0);
  });

  it("B: a part that never answers keeps the page hidden no longer than the cap (1 s)", async () => {
    const { pg, hold } = await desk();
    await until(() => members(pg, "room-rd"));
    hold("/hub/v1/me/fleets");                       // never released
    await go("/ui/hub/exposures");
    await until(() => parts(pg));
    const t0 = Date.now();
    await wait(500);
    expect(partsHeld(pg), "still held at half the cap").toBe(true);
    await until(() => shown(pg), 400);
    expect(Date.now() - t0, "shown at the cap, not later").toBeLessThan(1400);
    // Shown with what it has: the parts that answered, and the one still out drawn as loading.
    expect($(pg, "[data-hub-owner-pointer]")).toBeTruthy();
    expect($(pg, ".hub-page-parts .hub-owner .skeleton"), "the unanswered part, loading").toBeTruthy();
    expect($(pg, ".hub-page-body > .skeleton"), "the page's skeleton gone").toBeNull();
  });

  it("C: a room whose first read failed draws my messages as mine (the row's own id); nothing moves when the retry answers", async () => {
    const { pg, fail, heal } = await desk({ patch: ownIds });
    await until(() => members(pg, "room-rd"));
    fail("/hub/v1/rooms/room-weekly");
    await go("/ui/hub?room=room-weekly");
    const retry = () => $(pg, '.hub-room-page[data-room="room-weekly"] .hub-dock .error-state button');
    await until(retry);
    await until(() => $$(pg, '.hub-room-page[data-room="room-weekly"] .msg').length > 3);
    const mine = () => $$(pg, '.hub-room-page[data-room="room-weekly"] .msg.user').length;
    const before = mine();
    expect(before, "my own messages, on my side, before the room's read").toBeGreaterThan(0);
    const rail = () => $(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail');
    expect(rail(), "the rail keeps its column").toBeTruthy();
    expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail .skeleton'), "no loading skeleton beside a failed read").toBeNull();
    heal("/hub/v1/rooms/room-weekly");
    retry().click();
    await until(() => members(pg, "room-weekly"));
    await settle(20);
    expect(mine(), "the same messages are mine after the read").toBe(before);
  });

  it("C/E: a room read that failed while the history is still out says so at once — the retry, an empty rail, no Loading… (Prism on #4842)", async () => {
    const { pg, hold, release, fail } = await desk();
    await until(() => members(pg, "room-rd"));
    fail("/hub/v1/rooms/room-weekly");
    hold("/hub/v1/rooms/room-weekly/messages");
    await go("/ui/hub?room=room-weekly");
    await until(() => $(pg, '.hub-room-page[data-room="room-weekly"] .error-state button'));
    expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail'), "the rail keeps its column").toBeTruthy();
    expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail .skeleton'), "no loading skeleton in it").toBeNull();
    await wait(1100); await settle(5);
    expect(placeholder(pg, "room-weekly"), "a failed read is not loading, history or not").toBe("");
    release("/hub/v1/rooms/room-weekly/messages");
    await until(() => $(pg, '.hub-room-page[data-room="room-weekly"] .hub-dock .error-state button'));
    expect(placeholder(pg, "room-weekly")).toBe("");
  });

  it("E: a held box whose read is slow says Loading… after a second; a failed read's box does not", async () => {
    const { pg, hold, release, fail } = await desk();
    await until(() => members(pg, "room-rd"));
    hold("/hub/v1/rooms/room-weekly");
    await go("/ui/hub?room=room-weekly");
    await until(() => box(pg, "room-weekly"));
    expect(placeholder(pg, "room-weekly"), "nothing at first").toBe("");
    await wait(1100); await settle(5);
    expect(placeholder(pg, "room-weekly")).toBe("Loading…");
    release("/hub/v1/rooms/room-weekly");
    await until(() => members(pg, "room-weekly"));
    expect(placeholder(pg, "room-weekly")).not.toBe("Loading…");
    expect(placeholder(pg, "room-weekly")).not.toBe("");
    fail("/hub/v1/rooms/room-rd");
    await go("/ui/hub?room=room-rd");
    await until(() => $(pg, '.hub-room-page[data-room="room-rd"] .hub-dock .error-state button'));
    await wait(1100); await settle(5);
    expect(placeholder(pg, "room-rd"), "a failed read is not loading").toBe("");
  });

  it("G: a manager's members panel has no second Add a purpose beside the card; a set purpose still shows there", async () => {
    let purpose = "";
    const { pg } = await desk({ url: "/ui/hub?room=room-weekly", patch: (path, body) => { if (path === "/hub/v1/rooms/room-weekly" && body?.room) body.room.purpose = purpose; } });
    await until(() => members(pg, "room-weekly"));
    const card = $(pg, '.hub-room-page[data-room="room-weekly"] .hub-room-card .hub-room-card-add');
    expect(String(card?.textContent), "the card offers it").toContain("Add a purpose");
    expect(String(members(pg, "room-weekly").textContent), "the panel does not offer it again").not.toContain("Add a purpose");
    purpose = "Plan the week";
    await go("/ui/hub?room=room-rd");
    await until(() => members(pg, "room-rd"));
    await go("/ui/hub?room=room-weekly");
    await until(() => $(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail .hub-room-purpose-panel'));
    expect(String($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail .hub-room-purpose-panel').textContent)).toContain("Plan the week");
  });

  it("D: the composer's Attach, held or off, is dimmed as the shared off button is, and takes no hover", () => {
    const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
    const rule = css.match(/\.composer > \.icon-btn:disabled, \.composer > \.icon-btn:disabled:hover \{([^}]*)\}/)?.[1] || "";
    const off = css.match(/\n\.btn:disabled \{([^}]*)\}/)?.[1] || "";
    const colour = (decl: string) => decl.match(/(?:^|;)\s*color:\s*([^;]+);/)?.[1]?.trim();
    expect(colour(rule), "Attach's off colour").toBeTruthy();
    expect(colour(rule), "the shared off button's").toBe(colour(off));
    expect(rule).toMatch(/background:\s*transparent/);
    expect(rule).toMatch(/cursor:\s*default/);
  });
});
