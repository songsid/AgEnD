// M-4183 S-323 (slice 3a, design docs/design/hub-owner-management-in-fleet.md §6): the owner's view of this Fleet's shared
// agents in Settings → Hub, read over owner-manage-v1 through the slice-2 routes. The member client's reads; the view and
// its pages; each shared row's summary or state; one open row's Who may ask, Recent questions, Intro and Rooms with Show
// more; the older-Hub, unreachable and no-longer-eligible lines; an older client or host keeps today's section.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, MiniElement } from "./helpers/mini-dom.js";

const E1 = "11111111-2222-4333-8444-555555555555", E2 = "22222222-3333-4444-8555-666666666666";
const G1 = "33333333-4444-4555-8666-777777777777", G2 = "44444444-5555-4666-8777-888888888888", G3 = "55555555-6666-4777-8888-999999999999";
const R1 = "66666666-7777-4888-8999-aaaaaaaaaaaa", R2 = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const DAY = 86_400_000;
const summary = (id: string, over: Record<string, unknown> = {}) => ({ id, revision: 3, displayName: "Atlas", state: "published", sharingEpoch: 1, grantCount: 2,
  earliestExpiry: null, quotaVisible: false, findable: { on: false, available: true, revision: 0 }, previousList: false, ...over });
const grant = (id: string, subject: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ id, revision: 1, expiresAt: Date.now() + 7 * DAY, expired: false, approvedAt: 0, subject, ...over });
const PERSON = { kind: "person", person: { realm: "corp", objectId: "88888888-9999-4aaa-8bbb-cccccccccccc" }, name: "Ada Lovelace", login: "ada" };
const TEAM = { kind: "team", teamId: "99999999-aaaa-4bbb-8ccc-dddddddddddd", name: "Platform" };

describe("the member client's owner reads", () => {
  let client: any;
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    client = await import("/ui/js/hub-client.js"); pg.restore();
  });
  const rig = (answer: (path: string) => { ok: boolean; status: number; body: any }) => {
    const paths: string[] = [];
    const c = client.createMemberClient({ confirm: { api: async (path: string, opts?: any) => { paths.push(`${opts?.method ?? "GET"} ${path}`); return answer(path); } }, doc: null });
    return { c, paths };
  };
  it("each read is its slice-2 route, GET only, with the cursor when there is one", async () => {
    const { c, paths } = rig(() => ({ ok: true, status: 200, body: { ok: true, value: {} } }));
    expect(c.ownerManageV1).toBe(true);
    await c.ownerView(); await c.ownerView("next page"); await c.ownerDetail(E1); await c.ownerGrants(E1, "c2"); await c.ownerActivity(E1); await c.ownerRooms(E1); await c.ownerRooms(E1, "r2");
    expect(paths).toEqual(["GET /api/hub/member/agents", "GET /api/hub/member/agents?cursor=next%20page", `GET /api/hub/member/agents/${E1}`,
      `GET /api/hub/member/agents/${E1}/grants?cursor=c2`, `GET /api/hub/member/agents/${E1}/activity`, `GET /api/hub/member/agents/${E1}/rooms`, `GET /api/hub/member/agents/${E1}/rooms?cursor=r2`]);
  });
  it("answers the route's own body; a refusal keeps its code; a host without the routes is absent; a failed request is unavailable", async () => {
    expect(await rig(() => ({ ok: true, status: 200, body: { ok: true, state: "ready", value: { exposures: [] } } })).c.ownerView()).toEqual({ ok: true, state: "ready", value: { exposures: [] } });
    expect(await rig(() => ({ ok: false, status: 409, body: { ok: false, error: "owner-ineligible", retryable: false } })).c.ownerDetail(E1)).toEqual({ ok: false, error: "owner-ineligible" });
    expect(await rig(() => ({ ok: false, status: 404, body: { error: "unavailable" } })).c.ownerView()).toEqual({ ok: false, error: "absent" });
    expect(await rig(() => ({ ok: false, status: 403, body: { error: "hub_member_not_over_public_link" } })).c.ownerView()).toEqual({ ok: false, error: "hub_member_not_over_public_link" });
    const broken = client.createMemberClient({ confirm: { api: async () => { throw new Error("offline"); } }, doc: null });
    expect(await broken.ownerActivity(E1)).toEqual({ ok: false, error: "unavailable" });
  });
});

describe("the owner's view and its lines", () => {
  let owner: any, i18n: any;
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    i18n = await import("/assets/app-i18n.js"); owner = await import("/ui/js/settings-hub-owner.js"); pg.restore();
  });
  afterEach(() => i18n.setLang("en", { store: false }));
  it("an older client (no owner reads) or host (absent) keeps today's section", async () => {
    expect(await owner.readOwnerView({ exposures: async () => [] })).toEqual({ state: "absent" });
    expect(await owner.readOwnerView({ ownerManageV1: true, ownerView: async () => ({ ok: false, error: "absent" }) })).toEqual({ state: "absent" });
  });
  it("follows the view's pages into one map, bounded; the heading names the owner", async () => {
    const ownerView = vi.fn(async (cursor?: string) => cursor ? { ok: true, state: "ready", value: { exposures: [summary(E2)], canGrantGroups: true, ownerName: "Other" } }
      : { ok: true, state: "ready", value: { exposures: [summary(E1)], cursor: "p2", canGrantGroups: false, ownerName: "Grace" } });
    const v = await owner.readOwnerView({ ownerManageV1: true, ownerView });
    expect([v.state, v.ownerName, v.canGrantGroups, [...v.summaries.keys()]]).toEqual(["ready", "Grace", false, [E1, E2]]);
    expect(ownerView.mock.calls).toEqual([[undefined], ["p2"]]);
    expect(owner.ownerHeadingLine(v)).toBe("Changes here are made as Grace, this Fleet's Hub owner.");
    const endless = vi.fn(async () => ({ ok: true, state: "ready", value: { exposures: [], cursor: "again", canGrantGroups: false, ownerName: "Grace" } }));
    await owner.readOwnerView({ ownerManageV1: true, ownerView: endless });
    expect(endless).toHaveBeenCalledTimes(owner.OWNER_VIEW_PAGES);
  });
  it("an older Hub, an unreachable Hub and an owner the Hub no longer allows each say so", async () => {
    const too = await owner.readOwnerView({ ownerManageV1: true, ownerView: async () => ({ ok: true, state: "hub-too-old" }) });
    expect(owner.ownerHeadingLine(too)).toBe("To manage who may ask here, ask your Hub administrator to update the Hub.");
    // The refusal spelling the route uses when the Hub changed between its state check and the read (settings-api.ts).
    expect(owner.ownerHeadingLine(await owner.readOwnerView({ ownerManageV1: true, ownerView: async () => ({ ok: false, error: "hub_too_old" }) }))).toBe("To manage who may ask here, ask your Hub administrator to update the Hub.");
    const down = await owner.readOwnerView({ ownerManageV1: true, ownerView: async () => ({ ok: false, error: "unavailable" }) });
    expect(owner.ownerHeadingLine(down)).toMatch(/^Can't reach the Hub right now\./);
    expect(owner.ownerHeadingLine(await owner.readOwnerView({ ownerManageV1: true, ownerView: async () => ({ ok: true, state: "unavailable" }) }))).toMatch(/^Can't reach the Hub/);
    const gone = await owner.readOwnerView({ ownerManageV1: true, ownerView: async () => ({ ok: false, error: "owner-ineligible" }) });
    expect(owner.ownerHeadingLine(gone)).toBe("The Hub no longer lets this Fleet's Hub owner manage sharing. Ask your Hub administrator.");
  });
  it("a row's line: paused, stopped on the Hub, nobody yet, one, many; a withdrawn row none (en and zh-TW)", () => {
    expect(["paused", "frozen", "withdrawn"].map(state => owner.ownerRowLine(summary(E1, { state })))).toEqual(["Sharing paused", "Sharing stopped on the Hub", null]);
    expect([0, 1, 4].map(grantCount => owner.ownerRowLine(summary(E1, { grantCount })))).toEqual(["Shared · nobody may ask yet", "Shared · Who may ask: 1", "Shared · Who may ask: 4"]);
    i18n.setLang("zh-TW", { store: false });
    expect([0, 4].map(grantCount => owner.ownerRowLine(summary(E1, { grantCount })))).toEqual(["已分享 · 還沒有人可以提問", "已分享 · 可以提問的對象：4"]);
    expect(["answered", "queued", "delivered", "consumed", "failed"].map(owner.stageWord)).toEqual(["已回答", "等待中", "等待中", "等待中", "未回答"]);
  });
});

describe("Settings → Hub: the shared rows and one open row", () => {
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
  const row = (agent: string, exposureId: string, over: Record<string, unknown> = {}) => ({ agent, display: agent[0]!.toUpperCase() + agent.slice(1), exposureId, revision: 2, state: "published",
    policy: { dataView: "agent", tools: [] }, enforceable: true, choices: { dataViews: [{ id: "agent", label: agent }], tools: [] }, pending: null, ...over });
  const PAIRED = { state: "paired", binding: "b1", hub: { hubId: "h", name: "Team", memberOrigin: "https://hub.test", webOrigin: "https://hub.test", fingerprint: { kind: "hub-key", digest: "a".repeat(64) } }, link: "online" };
  async function rig(owner: Record<string, unknown>, rows = [row("atlas", E1), row("bolt", E2)], lang = "en", hash = "") {
    i18n.setLang(lang, { store: false });
    const c = { stub: false, pairing: async () => PAIRED, exposures: async () => rows, setExposed: vi.fn(), subscribe: () => () => {}, ...owner };
    client.setHubClient(c);
    const pg = page({ url: `http://127.0.0.1:19280/settings/hub${hash}`, storage: { agend_tour_done: "1", agend_lang: lang } }); mounted.push(pg);
    pg.document.body.setAttribute("data-hub", "member");
    await pg.mount(h(card.HubConnectCard, {}));
    for (let i = 0; i < 200 && !pg.root.querySelector(".hub-exposure input"); i++) await settle(5);
    await settle(20);
    const rowEl = (agent: string) => [...pg.root.querySelectorAll(".hub-exposure")].find((li: any) => li.textContent.includes(agent[0]!.toUpperCase() + agent.slice(1))) as any;
    const toggle = async (agent: string) => { fire(rowEl(agent).querySelector(".shared-agent-toggle"), "click"); for (let i = 0; i < 100; i++) { await settle(5); if (!pg.root.querySelector(".shared-agent-detail[aria-busy]")) break; } };
    return { pg, c, rowEl, toggle };
  }
  const ready = (exposures = [summary(E1, { grantCount: 2 }), summary(E2, { grantCount: 0 })]) => vi.fn(async () => ({ ok: true, state: "ready", value: { exposures, canGrantGroups: false, ownerName: "Grace" } }));
  const reads = (over: Record<string, unknown> = {}) => ({
    ownerManageV1: true, ownerView: ready(),
    ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1), intro: { text: "Ask me about the release plan.", by: "owner" },
      grants: [grant(G1, PERSON), grant(G2, TEAM, { expired: true, expiresAt: Date.now() - DAY })], cursor: "g2" } })),
    ownerGrants: vi.fn(async () => ({ ok: true, value: { grants: [grant(G3, { kind: "group", group: { realm: "corp", objectId: G3 }, name: "Release managers" })] } })),
    ownerActivity: vi.fn(async () => ({ ok: true, value: { activity: [{ askerName: "Ada Lovelace", askedAt: Date.now() - 60_000, stage: "answered" }, { askerName: "Linus", askedAt: Date.now() - 120_000, stage: "queued" }] } })),
    ownerRooms: vi.fn(async (_id: string, cursor?: string) => cursor ? { ok: true, value: { rooms: [{ id: R2, name: "Launch room", people: 3 }] } }
      : { ok: true, value: { rooms: [{ id: R1, name: "Release room", people: 5 }], cursor: "r2" } }),
    ...over,
  });

  it("the heading names the owner; each shared row has its line and Details; nothing is read for a row until it opens", async () => {
    const owner = reads();
    const { pg, rowEl } = await rig(owner);
    expect(pg.root.querySelector(".shared-agent-heading")!.textContent).toBe("Changes here are made as Grace, this Fleet's Hub owner.");
    expect(rowEl("atlas").querySelector(".shared-agent-summary").textContent).toBe("Shared · Who may ask: 2");
    expect(rowEl("bolt").querySelector(".shared-agent-summary").textContent).toBe("Shared · nobody may ask yet");
    expect([...pg.root.querySelectorAll(".shared-agent-toggle")].map((b: any) => [b.textContent, b.getAttribute("aria-expanded")])).toEqual([["Details", "false"], ["Details", "false"]]);
    expect([...pg.root.querySelectorAll(".shared-agent-toggle")].map((b: any) => b.getAttribute("aria-label"))).toEqual(["Details for Atlas", "Details for Bolt"]);
    expect(owner.ownerView).toHaveBeenCalledTimes(1);
    expect([owner.ownerDetail, owner.ownerActivity, owner.ownerRooms].map(f => f.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it("an open row shows Who may ask (kind, name, until or expired), Recent questions (name, time, stage), Intro and Rooms; Show more adds the next page below", async () => {
    const owner = reads();
    const { pg, rowEl, toggle } = await rig(owner);
    await toggle("atlas");
    const detail = rowEl("atlas").querySelector(".shared-agent-detail");
    expect(rowEl("atlas").querySelector(".shared-agent-toggle").getAttribute("aria-expanded")).toBe("true");
    const who = [...detail.querySelectorAll(".shared-agent-grants li")].map((li: any) => [li.querySelector(".shared-agent-kind-label").textContent, li.querySelector(".shared-agent-name").textContent, li.querySelector(".shared-agent-when").textContent]);
    expect(who[0]!.slice(0, 2)).toEqual(["Person", "Ada Lovelace"]);
    expect(who[0]![2]).toMatch(/^Valid until \S/);
    expect(who[1]).toEqual(["Team", "Platform", "Expired"]);
    expect(detail.querySelector(".shared-agent-grants li.is-expired")).not.toBeNull();
    expect([...detail.querySelectorAll(".shared-agent-recent li .shared-agent-stage")].map((s: any) => s.textContent)).toEqual(["Answered", "Waiting"]);
    expect(detail.querySelector(".shared-agent-intro-text").textContent).toBe("Ask me about the release plan.");
    expect([...detail.querySelectorAll(".shared-agent-rooms li")].map((li: any) => li.textContent)).toEqual(["Release room"]);
    fire(detail.querySelector(".shared-agent-grants .shared-agent-more"), "click");
    for (let i = 0; i < 100 && detail.querySelectorAll(".shared-agent-grants li").length < 3; i++) await settle(5);
    expect(owner.ownerGrants).toHaveBeenCalledWith(E1, "g2");
    expect(detail.querySelectorAll(".shared-agent-grants li")[2].textContent).toContain("Release managers");
    expect(detail.querySelector(".shared-agent-grants .shared-agent-more")).toBeNull();
    fire(detail.querySelector(".shared-agent-rooms .shared-agent-more"), "click");
    for (let i = 0; i < 100 && detail.querySelectorAll(".shared-agent-rooms li").length < 2; i++) await settle(5);
    expect(owner.ownerRooms).toHaveBeenLastCalledWith(E1, "r2");
    expect([...detail.querySelectorAll(".shared-agent-rooms li")].map((li: any) => li.textContent)).toEqual(["Release room", "Launch room"]);
    expect(pg.root.querySelectorAll(".shared-agent-detail")).toHaveLength(1);
  });

  it("arriving at #hub-agent-<name> (the agent page's Hub card, M-4208) opens that row's Details; an unknown name opens nothing", async () => {
    const { pg, rowEl } = await rig(reads(), undefined, "en", "#hub-agent-bolt");
    for (let i = 0; i < 100 && !rowEl("bolt").querySelector(".shared-agent-detail"); i++) await settle(5);
    expect(rowEl("bolt").getAttribute("id")).toBe("hub-agent-bolt");
    expect(rowEl("bolt").querySelector(".shared-agent-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(pg.root.querySelectorAll(".shared-agent-detail")).toHaveLength(1);
    await pg.unmount(); pg.restore(); mounted.splice(mounted.indexOf(pg), 1);
    const other = await rig(reads(), undefined, "en", "#hub-agent-nobody");
    expect(other.pg.root.querySelectorAll(".shared-agent-detail")).toHaveLength(0);
  });

  it("a row with no Details (not shared) is still brought into view at #hub-agent-<name>, its Details closed (Prism #4902 r1)", async () => {
    const scrolled: string[] = [];
    const spy = vi.spyOn(MiniElement.prototype, "scrollIntoView").mockImplementation(function (this: any) { scrolled.push(this.getAttribute("id") ?? ""); });
    try {
      const { pg } = await rig(reads(), [row("atlas", E1), row("bolt", E2, { state: "withdrawn", policy: null })], "en", "#hub-agent-bolt");
      for (let i = 0; i < 50 && !scrolled.includes("hub-agent-bolt"); i++) await settle(5);
      expect(scrolled).toContain("hub-agent-bolt");
      expect(scrolled).not.toContain("hub-agent-atlas");
      expect(pg.root.querySelectorAll(".shared-agent-detail")).toHaveLength(0);
    } finally { spy.mockRestore(); }
  });

  it("no always-on hint points to the Hub's removed sharing page (M-4208)", async () => {
    const { pg } = await rig(reads());
    expect(pg.root.querySelector(".hub-sharing-hint")).toBeNull();
    expect(pg.root.textContent).not.toContain("My agents on the Hub");
  });

  it("one row open at a time: opening another closes the first; Hide details closes it", async () => {
    const { pg, rowEl, toggle } = await rig(reads());
    await toggle("atlas"); await toggle("bolt");
    expect(rowEl("atlas").querySelector(".shared-agent-detail")).toBeNull();
    expect(rowEl("bolt").querySelector(".shared-agent-detail")).not.toBeNull();
    expect(rowEl("bolt").querySelector(".shared-agent-toggle").textContent).toBe("Hide details");
    expect(rowEl("bolt").querySelector(".shared-agent-toggle").getAttribute("aria-label")).toBe("Hide details for Bolt");
    await toggle("bolt");
    expect(pg.root.querySelectorAll(".shared-agent-detail")).toHaveLength(0);
  });

  it("empty lists say so; a list the Hub didn't answer says the Hub can't be reached; an owner no longer allowed says that", async () => {
    const owner = reads({
      ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1), intro: null, grants: [] } })),
      ownerActivity: vi.fn(async () => ({ ok: true, value: { activity: [] } })),
      ownerRooms: vi.fn(async () => ({ ok: false, error: "unavailable" })),
    });
    const { rowEl, toggle } = await rig(owner);
    await toggle("atlas");
    const detail = rowEl("atlas").querySelector(".shared-agent-detail");
    expect(detail.querySelector(".shared-agent-grants").textContent).toContain("Nobody may ask yet.");
    expect(detail.querySelector(".shared-agent-recent").textContent).toContain("No questions yet.");
    expect(detail.querySelector(".shared-agent-intro")).toBeNull();
    // S-324 (Lumen #4894 G): the line is the info block at the top of the open row, not inside a section.
    const top = [...detail.children].find((x: any) => x.classList.contains("shared-agent-unreachable")) as any;
    expect(top.textContent).toMatch(/^Can't reach the Hub right now\./);
    expect(detail.querySelector(".shared-agent-rooms .shared-agent-unreachable")).toBeNull();
    owner.ownerDetail.mockImplementation(async () => ({ ok: false, error: "owner-ineligible" }) as any);
    await toggle("atlas"); await toggle("atlas");
    expect(rowEl("atlas").querySelector(".shared-agent-detail").textContent).toContain("The Hub no longer lets this Fleet's Hub owner manage sharing.");
  });

  it("an older Hub: today's section with the update line and no Details", async () => {
    const tooOld = await rig({ ownerManageV1: true, ownerView: vi.fn(async () => ({ ok: true, state: "hub-too-old" })) });
    expect(tooOld.pg.root.querySelector(".shared-agent-heading")!.textContent).toBe("To manage who may ask here, ask your Hub administrator to update the Hub.");
    expect(tooOld.pg.root.querySelectorAll(".shared-agent-toggle")).toHaveLength(0);
    expect([...tooOld.pg.root.querySelectorAll("a")].some((a: any) => /grant=1/.test(a.getAttribute("href") || ""))).toBe(true);
  });

  it("an older client (no owner reads): no owner lines at all", async () => {
    const older = await rig({});
    expect(older.pg.root.querySelector(".shared-agent-heading")).toBeNull();
    expect(older.pg.root.querySelectorAll(".shared-agent-toggle")).toHaveLength(0);
  });

  it("the Hub unreachable: one line under the heading, no Details; the Share switch stays", async () => {
    const { pg } = await rig({ ownerManageV1: true, ownerView: vi.fn(async () => ({ ok: false, error: "unavailable" })) });
    const line = pg.root.querySelector(".shared-agent-heading.shared-agent-unreachable")!;
    expect([line.textContent, line.getAttribute("role")]).toEqual(["Can't reach the Hub right now. Sharing stays as it is, and you can make changes when the Hub is back.", "status"]);
    expect(pg.root.querySelectorAll(".shared-agent-toggle")).toHaveLength(0);
    expect((pg.root.querySelector(".hub-exposure input") as any).disabled).toBe(false);
  });

  it("a row whose summary has no line (withdrawn on the Hub) shows no owner block and no Details", async () => {
    const { rowEl } = await rig(reads({ ownerView: ready([summary(E1, { state: "withdrawn" }), summary(E2, { grantCount: 1 })]) }));
    expect(rowEl("atlas").querySelector(".shared-agent-row")).toBeNull();
    expect(rowEl("bolt").querySelector(".shared-agent-summary").textContent).toBe("Shared · Who may ask: 1");
  });

  it("an open row says the Hub can't be reached once, at its top, however many reads failed (S-324: Lumen #4894 G)", async () => {
    const owner = reads({ ownerActivity: vi.fn(async () => ({ ok: false, error: "unavailable" })), ownerRooms: vi.fn(async () => ({ ok: false, error: "unavailable" })),
      ownerGrants: vi.fn(async () => ({ ok: false, error: "unavailable" })) });
    const { rowEl, toggle } = await rig(owner);
    await toggle("atlas");
    const detail = rowEl("atlas").querySelector(".shared-agent-detail");
    const atTop = () => [...rowEl("atlas").querySelectorAll(".shared-agent-unreachable")].map((x: any) => x.parentElement.classList.contains("shared-agent-detail"));
    expect(atTop()).toEqual([true]);
    fire(detail.querySelector(".shared-agent-grants .shared-agent-more"), "click"); await settle(30);
    expect(atTop()).toEqual([true]);
  });

  it("a Rooms Show more the Hub didn't answer says so once, at the row's top", async () => {
    const owner = reads({ ownerRooms: vi.fn(async (_id: string, cursor?: string) => cursor ? { ok: false, error: "unavailable" } : { ok: true, value: { rooms: [{ id: R1, name: "Release room", people: 5 }], cursor: "r2" } }) });
    const { rowEl, toggle } = await rig(owner);
    await toggle("atlas");
    fire(rowEl("atlas").querySelector(".shared-agent-rooms .shared-agent-more"), "click"); await settle(30);
    const lines = [...rowEl("atlas").querySelectorAll(".shared-agent-unreachable")];
    expect(lines.map((x: any) => x.parentElement.classList.contains("shared-agent-detail"))).toEqual([true]);
  });

  it("a view with pages left: a shared row it doesn't list still has Details and opens its own detail", async () => {
    const view = vi.fn(async () => ({ ok: true, state: "ready", value: { exposures: [summary(E1, { grantCount: 2 })], canGrantGroups: false, ownerName: "Grace", cursor: "next" } }));
    const owner = reads({ ownerView: view });
    const { rowEl, toggle } = await rig(owner);
    expect(view).toHaveBeenCalledTimes(8);
    expect(rowEl("bolt").querySelector(".shared-agent-summary")).toBeNull();
    await toggle("bolt");
    expect(owner.ownerDetail).toHaveBeenCalledWith(E2);
    expect(rowEl("bolt").querySelector(".shared-agent-grants")).not.toBeNull();
  });

  it("an owner read in flight when the link goes offline never lands", async () => {
    const listeners = new Set<(p: any) => void>();
    let release: (v: any) => void = () => {};
    const owner = reads();
    const first = owner.ownerView;
    let calls = 0;
    owner.ownerView = vi.fn((cursor?: string) => ++calls === 1 ? new Promise(r => { release = r; }) : (first as any)(cursor)) as any;
    const { pg } = await rig({ ...owner, subscribe: (fn: (p: any) => void) => { listeners.add(fn); return () => listeners.delete(fn); } });
    const tick = async (p: any) => { for (const fn of [...listeners]) fn(structuredClone(p)); await settle(20); };
    await tick({ ...PAIRED, link: "offline" });
    release({ ok: true, state: "ready", value: { exposures: [summary(E1, { grantCount: 2 }), summary(E2)], canGrantGroups: false, ownerName: "Grace" } });
    await settle(30);
    expect(pg.root.querySelectorAll(".shared-agent-toggle")).toHaveLength(0);
  });

  it("a new revision of the open agent reads its detail afresh; the old revision's late answer and Show more never land", async () => {
    const listeners = new Set<(p: any) => void>();
    let rows = [row("atlas", E1), row("bolt", E2)];
    let releaseOld: (v: any) => void = () => {};
    const owner = reads();
    const { rowEl, c, toggle } = await rig({ ...owner, subscribe: (fn: (p: any) => void) => { listeners.add(fn); return () => listeners.delete(fn); } }, rows);
    c.exposures = async () => rows;
    await toggle("atlas");
    expect(rowEl("atlas").querySelector(".shared-agent-grants").textContent).toContain("Ada Lovelace");
    // Show more on the old revision is still on its way when the revision changes.
    owner.ownerGrants.mockImplementation((() => new Promise(r => { releaseOld = r; })) as any);
    fire(rowEl("atlas").querySelector(".shared-agent-grants .shared-agent-more"), "click"); await settle(10);
    owner.ownerDetail.mockImplementation(async () => ({ ok: true, value: { exposure: summary(E1, { revision: 3, grantCount: 0 }), intro: null, grants: [] } }) as any);
    owner.ownerView.mockImplementation(async () => ({ ok: true, state: "ready", value: { exposures: [summary(E1, { revision: 3, grantCount: 0 }), summary(E2)], canGrantGroups: false, ownerName: "Grace" } }) as any);
    rows = [row("atlas", E1, { revision: 3 }), row("bolt", E2)];
    for (const fn of [...listeners]) fn(structuredClone(PAIRED));
    for (let i = 0; i < 40; i++) { await settle(10); if (rowEl("atlas").querySelector(".shared-agent-grants")?.textContent.includes("Nobody may ask yet.")) break; }
    releaseOld({ ok: true, value: { grants: [grant(G3, { kind: "group", group: { realm: "corp", objectId: G3 }, name: "Release managers" })] } });
    await settle(30);
    const grants = rowEl("atlas").querySelector(".shared-agent-grants");
    expect(grants.textContent).toContain("Nobody may ask yet.");
    expect(grants.textContent).not.toContain("Ada Lovelace");
    expect(grants.textContent).not.toContain("Release managers");
    expect(grants.querySelector(".shared-agent-more")).toBeNull();
  });

  it("a newly shared agent reads the owner view again; a poll with the same shared rows doesn't", async () => {
    const listeners = new Set<(p: any) => void>();
    let rows = [row("atlas", E1), row("bolt", E2, { state: "private" })];
    const owner = reads({ ownerView: ready([summary(E1, { grantCount: 2 })]) });
    const { pg, c, rowEl } = await rig({ ...owner, subscribe: (fn: (p: any) => void) => { listeners.add(fn); return () => listeners.delete(fn); } }, rows);
    c.exposures = async () => rows;
    const tick = async () => { for (const fn of [...listeners]) fn(structuredClone(PAIRED)); await settle(30); };
    await tick(); await tick();
    expect(owner.ownerView).toHaveBeenCalledTimes(1);
    rows = [row("atlas", E1), row("bolt", E2)];
    owner.ownerView.mockImplementation(async () => ({ ok: true, state: "ready", value: { exposures: [summary(E1, { grantCount: 2 }), summary(E2, { grantCount: 1 })], canGrantGroups: false, ownerName: "Grace" } }) as any);
    await tick();
    expect(owner.ownerView).toHaveBeenCalledTimes(2);
    expect(rowEl("bolt").querySelector(".shared-agent-summary").textContent).toBe("Shared · Who may ask: 1");
    await tick();
    expect(owner.ownerView).toHaveBeenCalledTimes(2);
    expect(pg.root.querySelectorAll(".shared-agent-toggle")).toHaveLength(2);
  });

  it("a row the view doesn't list (not shared, waiting for confirmation) has no owner line", async () => {
    const { rowEl } = await rig(reads({ ownerView: ready([summary(E1)]) }), [row("atlas", E1, { pending: { expiresAt: Date.now() + 60_000 } }), row("bolt", E2)]);
    expect(rowEl("atlas").querySelector(".shared-agent-row")).toBeNull();
    expect(rowEl("bolt").querySelector(".shared-agent-row")).toBeNull();
  });

  it("the pairing poll doesn't read the Hub view again; the link going offline says unreachable, and coming back reads it once", async () => {
    const listeners = new Set<(p: any) => void>();
    const owner = reads();
    const { pg } = await rig({ ...owner, subscribe: (fn: (p: any) => void) => { listeners.add(fn); return () => listeners.delete(fn); } });
    const tick = async (p: any) => { for (const fn of [...listeners]) fn(structuredClone(p)); await settle(20); };
    await tick(PAIRED); await tick(PAIRED); await tick(PAIRED);
    expect(owner.ownerView).toHaveBeenCalledTimes(1);
    await tick({ ...PAIRED, link: "offline" });
    expect(pg.root.querySelector(".shared-agent-heading.shared-agent-unreachable")!.textContent).toMatch(/^Can't reach the Hub right now\./);
    expect(pg.root.querySelectorAll(".shared-agent-toggle")).toHaveLength(0);
    expect(owner.ownerView).toHaveBeenCalledTimes(1);
    await tick(PAIRED);
    expect(owner.ownerView).toHaveBeenCalledTimes(2);
    expect(pg.root.querySelector(".shared-agent-heading")!.textContent).toBe("Changes here are made as Grace, this Fleet's Hub owner.");
  });

  it("zh-TW: the made-as line, a row's line and the open row's section titles", async () => {
    const { pg, rowEl, toggle } = await rig(reads(), undefined, "zh-TW");
    expect(pg.root.querySelector(".shared-agent-heading")!.textContent).toBe("在這裡的變更會以這個 Fleet 的 Hub 擁有者 Grace 的名義進行。");
    expect(rowEl("atlas").querySelector(".shared-agent-summary").textContent).toBe("已分享 · 可以提問的對象：2");
    await toggle("atlas");
    expect([...rowEl("atlas").querySelectorAll(".shared-agent-section > h5")].map((x: any) => x.textContent)).toEqual(["誰可以提問", "最近的提問", "簡介", "設定", "房間"]);
    expect(rowEl("atlas").querySelector(".shared-agent-toggle").textContent).toBe("隱藏詳細資料");
    expect([rowEl("atlas"), rowEl("bolt")].map(r => r.querySelector(".shared-agent-toggle").getAttribute("aria-label"))).toEqual(["隱藏 Atlas 的詳細資料", "Bolt 的詳細資料"]);
  });
});
