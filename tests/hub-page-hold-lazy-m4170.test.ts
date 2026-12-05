/**
 * M-4170: a held page (panel-hub.js PageHold) also waits for its lazy parts' modules, not only for the reads already out:
 * here the Invitations module loads slowly while no read is held, and My agents is not shown until its section is in.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

// The Invitations module (one of My agents' lazy parts) answers its import 400 ms late, once: its first load in this file.
vi.mock("/ui/js/hub-invitations.js", async (original) => { await new Promise((r) => setTimeout(r, 400)); return await original<Record<string, unknown>>(); });
let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 400) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(fn(), "waited for").toBeTruthy(); };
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
 * A desk on the Hub (the rooms fixture, plus My agents' catalog and pairings). `hold(path)` keeps a GET of that path
 * unanswered until `release(path)`; `fail(path)` answers it 503 until `heal(path)`; `patch` edits an answer's body.
 */
async function desk({ patch, url = "/ui/hub?room=room-rd" }: { patch?: (path: string, body: any) => void; url?: string } = {}) {
  const fx = createHubRoomsFixture({ csrf: `csrf-m4170-${++signIns}` });
  const held = new Map<string, Array<() => void>>(), failing = new Set<string>();
  const hold = (path: string) => { held.set(path, []); };
  const release = (path: string) => { const waiting = held.get(path) || []; held.delete(path); for (const go of waiting) go(); };
  const fail = (path: string) => { failing.add(path); }, heal = (path: string) => { failing.delete(path); };
  const json = (body: any) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });
  g.fetch = async (input: string, init?: any) => {
    const method = init?.method || "GET", path = new URL(String(input), "http://127.0.0.1:19280").pathname;
    let res: any = method === "GET" && failing.has(path) ? { ok: false, status: 503, headers: { get: () => null }, json: async () => ({ code: "unavailable" }) }
      : method === "GET" && path === "/hub/v1/exposures" ? json({ mine: MINE, shared: [] })
      : method === "GET" && path === "/hub/v1/pairings" ? json({ pairings: [] })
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
const go = async (path: string) => { router.navigate(path); await settle(0); };
const members = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] > .u-rail .hub-room-members`);
const parts = (pg: AppPage) => $(pg, ".hub-owner > .hub-page-parts");
const partsHeld = (pg: AppPage) => !!parts(pg) && parts(pg).hasAttribute("hidden");
const shown = (pg: AppPage) => !!parts(pg) && !parts(pg).hasAttribute("hidden");

describe("a held page waits for its lazy parts (M-4170)", () => {
  it("B: My agents is not shown while a part's module is still loading; shown, the part is in", async () => {
    const { pg } = await desk();
    await until(() => members(pg, "room-rd"));
    await go("/ui/hub/exposures");
    await until(() => $(pg, ".hub-owner > .hub-page-parts .hub-shared"));   // the catalog's read answered
    await settle(60);
    expect($(pg, ".hub-owner > .hub-page-parts .hub-invitations"), "the module is still loading").toBeNull();
    expect(partsHeld(pg), "held for it").toBe(true);
    await until(() => shown(pg));
    expect($(pg, ".hub-owner > .hub-page-parts .hub-invitations"), "in the first frame shown").toBeTruthy();
  });
});
