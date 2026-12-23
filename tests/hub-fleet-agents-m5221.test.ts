/** M-5221: Administration → Connected Fleets → a Fleet's menu → Shared agents, each with Stop sharing. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";

let panel: any, clients: any, words: any; const pages: AppPage[] = [];
const until = async (fn: () => unknown) => { for (let i = 0; i < 100 && !fn(); i++) await settle(5); expect(fn()).toBeTruthy(); };
beforeAll(async () => { const p = page(); panel = await import("/ui/js/panel-hub.js"); clients = await import("/ui/js/hub-client.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } panel.resetHubSession(); clients.setHubClient(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const FLEET = { id: "f1", status: "active", label: "build-box", owner: { realm: "example", objectId: "carol", name: "Carol", login: "carol" } };
const AGENTS = [{ id: "a1", name: "Sales helper", revision: 4, state: "published" }, { id: "a2", name: "Notes", revision: 1, state: "paused" }, { id: "a3", name: "Old one", revision: 2, state: "frozen" }];
async function fixture(o: { admin?: boolean; agents?: any[]; freeze?: any; without?: boolean; lang?: string } = {}) {
  const p = page({ url: "https://hub.example.test/ui/hub/admin", storage: { agend_lang: o.lang ?? "en", agend_tour_done: "1" } }); pages.push(p); words.setLang(o.lang ?? "en");
  const admin = o.admin ?? true, session = { ok: true, signedIn: true, displayName: "Ada", login: "ada", admin, ...(admin ? {} : { management: ["fleets.manage"] }), csrf: "c", features: [] };
  const c: any = { stub: false, web: true, onSignedOut: () => () => {}, session: async () => session, rooms: async () => ({ ok: true, rooms: [] }), catalog: async () => ({ ok: true, askable: [] }),
    pairings: async () => ({ ok: true, pairings: [] }), myFleets: async () => ({ ok: true, fleets: [] }),
    adminOverview: async () => ({ ok: true, fleets: [FLEET], pairings: [], permissions: admin ? ["fleets.manage", "join.manage"] : ["fleets.manage"] }),
    freeze: vi.fn(async () => o.freeze ?? { ok: true }) };
  if (!o.without) c.fleetAgents = vi.fn(async () => ({ ok: true, agents: o.agents ?? AGENTS }));
  clients.setHubClient(c); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })));
  await p.mount(h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } }));
  await until(() => p.root.querySelector('[data-fleet="f1"] .icon-btn'));
  (p.root.querySelector('[data-fleet="f1"] .icon-btn') as any).click(); await until(() => p.document.querySelector('[role="menuitem"]'));
  const items = [...p.document.querySelectorAll('[role="menuitem"]')] as any[];
  const open = async () => { items[0].click(); await until(() => p.document.querySelector("dialog [data-agent], dialog .note")); };
  const row = (id: string) => p.document.querySelector(`dialog [data-agent="${id}"]`) as any;
  const stop = async (id: string, yes: boolean) => {
    const asked: string[] = []; vi.stubGlobal("confirm", (m: string) => { asked.push(m); return yes; });
    row(id).querySelector("button").click(); await settle(20); return asked;
  };
  return { p, c, items, open, row, stop };
}

describe("a Fleet's shared agents", () => {
  it("lists each agent with its state; only one still shared has Stop sharing", async () => {
    const w = await fixture(); expect(w.items.map(i => i.textContent)).toEqual([expect.stringContaining("Shared agents"), expect.stringContaining("Revoke")]);
    expect(w.items.every(i => i.querySelector("svg")), "every item has an icon, so the labels line up").toBe(true);
    await w.open(); expect(w.c.fleetAgents).toHaveBeenCalledWith("f1");
    expect(w.p.document.querySelector("dialog .dlg-title")!.textContent).toBe("Agents shared by build-box");
    expect(["a1", "a2", "a3"].map(id => [w.row(id).querySelector(".tag").textContent, w.row(id).querySelectorAll("button").length])).toEqual([["Shared", 1], ["Sharing paused", 1], ["Sharing stopped on the Hub", 0]]);
  });
  it("asks first, stops the listed revision, and reads the list again", async () => {
    const w = await fixture(); await w.open();
    const asked = await w.stop("a1", false); expect(asked).toHaveLength(1); expect(asked[0]).toContain("Stop sharing Sales helper?"); expect(w.c.freeze).not.toHaveBeenCalled();
    await w.stop("a1", true); await until(() => w.c.fleetAgents.mock.calls.length === 2);
    expect(w.c.freeze.mock.calls).toEqual([["a1", 4]]); expect(w.p.document.querySelector('dialog [role="alert"]')).toBeNull();
  });
  it("one that changed meanwhile is said, and the list is read again", async () => {
    const w = await fixture({ freeze: { ok: false, status: 409, code: "conflict" } }); await w.open(); await w.stop("a1", true);
    await until(() => w.p.document.querySelector('dialog [role="alert"]'));
    expect(w.p.document.querySelector('dialog [role="alert"]')!.textContent).toContain("changed since the list was read"); expect(w.c.fleetAgents).toHaveBeenCalledTimes(2);
  });
  it("a Fleet that shares nothing says so", async () => {
    const w = await fixture({ agents: [], lang: "zh-TW" }); await w.open();
    expect(w.p.document.querySelector("dialog .note")!.textContent).toBe("這個 Fleet 沒有分享任何 Agent。");
  });
  it("is not offered to someone who only manages Fleets", async () => {
    expect((await fixture({ admin: false })).items.map(i => i.textContent)).toEqual([expect.stringContaining("Revoke")]);
  });
  it("is not offered by a page whose client has no such read", async () => {
    expect((await fixture({ without: true })).items.map(i => i.textContent)).toEqual([expect.stringContaining("Revoke")]);
  });
});
