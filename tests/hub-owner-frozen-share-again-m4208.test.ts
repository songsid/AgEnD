// M-4208 item 3 (design docs/design/hub-owner-management-in-fleet.md §3, "Freeze and Withdraw"): a share stopped on the
// Hub (an owner or Hub-administrator freeze) comes back from Settings → Hub with its one control, the Share switch: a
// published row whose owner summary is frozen is drawn stopped (switch off, "Sharing stopped on the Hub" and a note), and
// turning it on is the ordinary confirmed publish at the row's revision (a new revision, which lifts the stop on the Hub,
// catalog.ts). A row the Fleet itself holds as frozen does the same. Neither skips the share confirmation.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const E1 = "11111111-2222-4333-8444-555555555555", E2 = "22222222-3333-4444-8555-666666666666";
const summary = (id: string, over: Record<string, unknown> = {}) => ({ id, revision: 2, displayName: "Atlas", state: "published", sharingEpoch: 1, grantCount: 0,
  earliestExpiry: null, quotaVisible: false, findable: { on: false, available: true, revision: 0 }, previousList: false, ...over });
const row = (agent: string, exposureId: string, over: Record<string, unknown> = {}) => ({ agent, display: agent[0]!.toUpperCase() + agent.slice(1), exposureId, revision: 2, state: "published",
  policy: { dataView: "agent", tools: [] }, enforceable: true, choices: { dataViews: [{ id: "agent", label: agent }], tools: [] }, pending: null, ...over });
const PAIRED = { state: "paired", binding: "b1", hub: { hubId: "h", name: "Team", memberOrigin: "https://hub.test", webOrigin: "https://hub.test", fingerprint: { kind: "hub-key", digest: "a".repeat(64) } }, link: "online" };

describe("Settings → Hub: a share stopped on the Hub can be shared again (M-4208)", () => {
  let client: any, card: any, i18n: any;
  const mounted: AppPage[] = [];
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
    i18n = await import("/assets/app-i18n.js"); await import("/assets/app-store.js");
    client = await import("/ui/js/hub-client.js"); card = await import("/ui/js/settings-hub.js");
    pg.restore();
  });
  afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); });

  async function rig(rows: any[], summaries: any[], lang = "en") {
    i18n.setLang(lang, { store: false });
    const setExposed = vi.fn(async () => ({ ok: true, pending: { id: "p1" } }));
    const c = { stub: false, pairing: async () => PAIRED, exposures: async () => rows, setExposed, subscribe: () => () => {},
      ownerManageV1: true, ownerView: vi.fn(async () => ({ ok: true, state: "ready", value: { exposures: summaries, canGrantGroups: false, ownerName: "Grace" } })),
      ownerPause: vi.fn(), ownerApply: vi.fn() };
    client.setHubClient(c);
    const pg = page({ url: "http://127.0.0.1:19280/settings/hub", storage: { agend_tour_done: "1", agend_lang: lang } }); mounted.push(pg);
    pg.document.body.setAttribute("data-hub", "member");
    await pg.mount(h(card.HubConnectCard, {}));
    for (let i = 0; i < 200 && !pg.root.querySelector(".hub-exposure input"); i++) await settle(5);
    await settle(20);
    const rowEl = (agent: string) => [...pg.root.querySelectorAll(".hub-exposure")].find((li: any) => li.textContent.includes(agent[0]!.toUpperCase() + agent.slice(1))) as any;
    return { pg, c, setExposed, rowEl };
  }

  it("a row stopped on the Hub: the switch off with the stopped line and its note under it; no Pause, second button or Hub-page link", async () => {
    const { rowEl } = await rig([row("atlas", E1), row("bolt", E2)], [summary(E1, { state: "frozen" }), summary(E2, { displayName: "Bolt" })]);
    const atlas = rowEl("atlas"), sw = atlas.querySelector("input[role=switch]");
    expect([sw.checked, sw.disabled]).toEqual([false, false]);
    expect(atlas.querySelector(".hub-exposure-stopped").textContent).toBe("Sharing stopped on the Hub To let people ask it again, share it again, then choose who may ask.");
    expect(atlas.querySelector(".shared-agent-summary, .shared-agent-pause, .shared-agent-resume")).toBeNull();
    // The one button left is Details, which stays read-only (S-325).
    expect([...atlas.querySelectorAll("button, a")].map((b: any) => b.className)).toEqual(["btn btn-sm shared-agent-toggle"]);
    expect(atlas.className).not.toContain("is-shared");
    // A share that runs is untouched: switch on, Pause and Details, no stopped line.
    const bolt = rowEl("bolt");
    expect(bolt.querySelector("input[role=switch]").checked).toBe(true);
    expect(bolt.querySelector(".shared-agent-pause")).not.toBeNull();
    expect(bolt.querySelector(".hub-exposure-stopped")).toBeNull();
  });

  it("turning the switch on is the confirmed publish at the row's revision, and the page says it waits for confirmation", async () => {
    const { pg, setExposed, rowEl } = await rig([row("atlas", E1)], [summary(E1, { state: "frozen" })]);
    const sw = rowEl("atlas").querySelector("input[role=switch]");
    sw.checked = true; fire(sw, "change");
    for (let i = 0; i < 100 && !setExposed.mock.calls.length; i++) await settle(5);
    expect(setExposed).toHaveBeenCalledTimes(1);
    const [agent, on, revision, choice] = setExposed.mock.calls[0] as any[];
    expect([agent, on, revision, choice.dataViewId, choice.tools]).toEqual(["atlas", true, 2, "agent", []]);
    await settle(20);
    expect(pg.root.textContent).toMatch(/confirm/i);
  });

  it("on a stopped row, \"ask only when needed\" waits for the publish: it sends nothing, and turning the switch on carries it", async () => {
    const { setExposed, rowEl } = await rig([row("atlas", E1, { contactLimit: true })], [summary(E1, { state: "frozen" })]);
    const box = rowEl("atlas").querySelector(".hub-contact-limit input");
    box.checked = false; fire(box, "change"); await settle(20);
    expect(setExposed).not.toHaveBeenCalled();
    const sw = rowEl("atlas").querySelector("input[role=switch]");
    sw.checked = true; fire(sw, "change");
    for (let i = 0; i < 100 && !setExposed.mock.calls.length; i++) await settle(5);
    expect((setExposed.mock.calls[0] as any[])[3].contactLimit).toBe(false);
  });

  it("zh-TW: the stopped line and its note", async () => {
    const { rowEl } = await rig([row("atlas", E1)], [summary(E1, { state: "frozen" })], "zh-TW");
    expect(rowEl("atlas").querySelector(".hub-exposure-stopped").textContent).toBe("已在 Hub 停止分享 要再讓人提問，請重新分享，再選擇誰可以提問。");
  });

  it("a row the Fleet holds as frozen keeps its Share switch usable: turning it on asks for the share confirmation", async () => {
    const { setExposed, rowEl } = await rig([row("atlas", E1, { state: "frozen" })], []);
    const sw = rowEl("atlas").querySelector("input[role=switch]");
    expect(sw.disabled).toBe(false);
    expect(sw.checked).toBe(false);
    expect(rowEl("atlas").textContent).toContain("Sharing stopped on the Hub");
    sw.checked = true; fire(sw, "change");
    for (let i = 0; i < 100 && !setExposed.mock.calls.length; i++) await settle(5);
    expect((setExposed.mock.calls[0] as any[]).slice(0, 3)).toEqual(["atlas", true, 2]);
  });
});
