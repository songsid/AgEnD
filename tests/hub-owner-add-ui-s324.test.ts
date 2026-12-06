// M-4183 S-324 (slice 3b, design docs/design/hub-owner-management-in-fleet.md §6): Allow someone to ask and Extend in
// Settings → Hub's open shared row. Picks (people, teams, AD groups; a search or a pasted list; 1/7/30/90 days) and
// extends gather into one pending change with one Apply: the member client's held change, followed through its Settings
// confirmation, then the list read again. A team carries the picked name, an extend its exposure (the backend has the Hub
// confirm both); a group with nested members carries the Hub's preview digest and goes first.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const E1 = "11111111-2222-4333-8444-555555555555", E2 = "22222222-3333-4444-8555-666666666666";
const G1 = "33333333-4444-4555-8666-777777777777", G2 = "44444444-5555-4666-8777-888888888888";
const T1 = "99999999-aaaa-4bbb-8ccc-dddddddddddd", GR = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const P1 = { realm: "corp", objectId: "88888888-9999-4aaa-8bbb-cccccccccccc" }, P2 = { realm: "corp", objectId: "77777777-9999-4aaa-8bbb-cccccccccccc" };
const DAY = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const summary = (id: string, over: Record<string, unknown> = {}) => ({ id, revision: 3, displayName: "Atlas", state: "published", sharingEpoch: 1, grantCount: 2,
  earliestExpiry: null, quotaVisible: false, findable: { on: false, available: true, revision: 0 }, previousList: false, ...over });
const grant = (id: string, subject: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ id, revision: 4, expiresAt: Date.now() + 7 * DAY, expired: false, approvedAt: 0, subject, ...over });
const PERSON = { kind: "person", person: P1, name: "Ada Lovelace", login: "ada" };
const GROUP = { kind: "group", group: { realm: "corp", objectId: GR }, name: "Release managers", includeNested: true };

describe("the member client's owner writes", () => {
  let client: any;
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    client = await import("/ui/js/hub-client.js"); pg.restore();
  });
  const rig = (answer: (path: string, opts: any) => { ok: boolean; status: number; body: any }, track: (view: any) => any = () => ({ state: "applied", outcome: { result: { ok: true, partial: false, items: [] } } })) => {
    const sent: any[] = [];
    const c = client.createMemberClient({ doc: null, confirm: {
      api: async (path: string, opts?: any) => { sent.push({ path, method: opts?.method ?? "GET", body: opts?.body === undefined ? undefined : JSON.parse(opts.body), key: opts?.headers?.["Idempotency-Key"] }); return answer(path, opts); },
      newKey: () => "k-1", isPendingResponse: (r: any) => r.status === 202 && !!r.body?.pending_change, track: async (view: any) => track(view) } });
    return { c, sent };
  };
  it("a search and a group's preview are POST reads on their routes, body as given; the answer is the route's", async () => {
    const { c, sent } = rig(() => ({ ok: true, status: 200, body: { ok: true, value: { ok: true, people: [], truncated: false } } }));
    expect(await c.ownerSearch(E1, { exposureId: E1, exposureRevision: 3, kind: "person", q: "ada" })).toEqual({ ok: true, value: { ok: true, people: [], truncated: false } });
    await c.ownerGrantPreview(E1, { exposureId: E1, exposureRevision: 3, days: 7, subject: { kind: "team", teamId: T1 } });
    expect(sent.map(s => [s.method, s.path, s.body])).toEqual([
      ["POST", `/api/hub/member/agents/${E1}/search`, { exposureId: E1, exposureRevision: 3, kind: "person", q: "ada" }],
      ["POST", `/api/hub/member/agents/${E1}/grant-preview`, { exposureId: E1, exposureRevision: 3, days: 7, subject: { kind: "team", teamId: T1 } }]]);
    expect(await rig(() => ({ ok: false, status: 409, body: { ok: false, error: "limited" } })).c.ownerSearch(E1, {})).toEqual({ ok: false, error: "limited" });
  });
  it("Apply is one held change with its Idempotency-Key, followed to its decision: applied answers every item's outcome", async () => {
    const pendingChange = { id: "pc-1", state: "pending" };
    const items = [{ operationId: "o1", kind: "grant", ok: true, value: {} }, { operationId: "o2", kind: "extend", ok: false, error: "conflict", retryable: false }];
    const onPending = vi.fn();
    const { c, sent } = rig(() => ({ ok: true, status: 202, body: { ok: true, result: "pending_confirmation", pending_change: pendingChange } }),
      () => ({ state: "applied", outcome: { result: { ok: true, partial: true, items } } }));
    expect(await c.ownerApply([{ kind: "grant" }], { label: "Apply", onPending })).toEqual({ ok: true, partial: true, items });
    expect(sent).toEqual([{ path: "/api/hub/member/agents/changes", method: "POST", body: { items: [{ kind: "grant" }] }, key: "k-1" }]);
    expect(onPending).toHaveBeenCalledWith("pc-1");
  });
  it("a refusal before anything is held keeps its code; a decision other than applied says so, with the apply's own reason; a lost answer is uncertain", async () => {
    const held = () => ({ ok: true, status: 202, body: { pending_change: { id: "pc-2" } } });
    expect(await rig(() => ({ ok: false, status: 409, body: { error: "conflict" } })).c.ownerApply([])).toEqual({ ok: false, error: "conflict" });
    expect(await rig(() => ({ ok: false, status: 404, body: { error: "not_found" } })).c.ownerApply([])).toEqual({ ok: false, error: "absent" });
    expect(await rig(held, () => ({ state: "rejected", outcome: { reason_code: "rejected" } })).c.ownerApply([])).toEqual({ ok: false, error: "not-applied", state: "rejected" });
    expect(await rig(held, () => ({ state: "failed", outcome: { detail: "apply_rejected: owner-ineligible" } })).c.ownerApply([])).toEqual({ ok: false, error: "not-applied", state: "failed", detail: "owner-ineligible" });
    expect(await rig(held, () => ({ state: "applied", outcome: {} })).c.ownerApply([])).toEqual({ ok: false, error: "uncertain" });
    expect(await rig(held, () => { throw new Error("gone"); }).c.ownerApply([])).toEqual({ ok: false, error: "uncertain" });
    const broken = client.createMemberClient({ doc: null, confirm: { api: async () => { throw new Error("offline"); }, newKey: () => "k" } });
    expect(await broken.ownerApply([])).toEqual({ ok: false, error: "uncertain" });
  });
});

describe("the pending change's sentences", () => {
  let owner: any, i18n: any;
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    i18n = await import("/assets/app-i18n.js"); owner = await import("/ui/js/settings-hub-owner.js"); pg.restore();
  });
  afterEach(() => i18n.setLang("en", { store: false }));
  const g = (kind: string, days: number) => ({ kind: "grant", days, subject: { kind } });
  const x = (days: number) => ({ kind: "extend", days });
  it("one Allow line per duration, naming how many of each kind; then the extends (en and zh-TW)", () => {
    expect(owner.pendingLines([g("person", 7), g("person", 7), g("team", 7), g("group", 30), x(7)], "Atlas")).toEqual([
      "Allow 2 people and 1 team to ask \"Atlas\" for 7 days", "Allow 1 AD group to ask \"Atlas\" for 30 days", "Extend 1 entry's access"]);
    expect(owner.pendingLines([g("person", 1), g("team", 1), g("group", 1), x(1), x(30)], "Atlas")).toEqual([
      "Allow 1 person, 1 team and 1 AD group to ask \"Atlas\" for 1 day", "Extend 2 entries' access"]);
    i18n.setLang("zh-TW", { store: false });
    expect(owner.pendingLines([g("person", 7), g("person", 7), g("team", 7), g("group", 90), x(7)], "Atlas")).toEqual([
      "允許 2 位人員、1 個團隊向「Atlas」提問，為期 7 天", "允許 1 個 AD 群組向「Atlas」提問，為期 90 天", "延長 1 項提問權限"]);
  });
  it("operation ids are UUIDs, also where crypto.randomUUID is missing", () => {
    expect(owner.operationId()).toMatch(UUID);
    const saved = crypto.randomUUID;
    try { (crypto as any).randomUUID = undefined; expect(owner.operationId()).toMatch(UUID); } finally { (crypto as any).randomUUID = saved; }
  });
});

describe("Settings → Hub: Allow someone to ask, Extend and Apply", () => {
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
  const row = (agent: string, exposureId: string) => ({ agent, display: agent[0]!.toUpperCase() + agent.slice(1), exposureId, revision: 2, state: "published",
    policy: { dataView: "agent", tools: [] }, enforceable: true, choices: { dataViews: [{ id: "agent", label: agent }], tools: [] }, pending: null });
  const PAIRED = { state: "paired", binding: "b1", hub: { hubId: "h", name: "Team", memberOrigin: "https://hub.test", webOrigin: "https://hub.test", fingerprint: { kind: "hub-key", digest: "a".repeat(64) } }, link: "online" };
  const owner = (over: Record<string, unknown> = {}, view: Record<string, unknown> = {}): any => ({
    ownerManageV1: true,
    ownerView: vi.fn(async () => ({ ok: true, state: "ready", value: { exposures: [summary(E1), summary(E2)], canGrantGroups: false, ownerName: "Grace", ...view }, groupRealm: "corp" })),
    ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1), intro: null, grants: [grant(G1, PERSON), grant(G2, GROUP)] } })),
    ownerGrants: vi.fn(), ownerActivity: vi.fn(async () => ({ ok: true, value: { activity: [] } })), ownerRooms: vi.fn(async () => ({ ok: true, value: { rooms: [] } })),
    ownerSearch: vi.fn(async (_id: string, body: any) => body.entries ? { ok: true, value: { ok: true, remaining: 2, resolved: [
        { entry: "ada", match: "exact", candidates: [{ person: P1, login: "ada", displayName: "Ada Lovelace" }] },
        { entry: "lin", match: "choose", candidates: [{ person: P2, login: "linus", displayName: "Linus" }, { person: { realm: "corp", objectId: "66666666-9999-4aaa-8bbb-cccccccccccc" }, login: "lin2", displayName: "Lin Two" }] },
        { entry: "zed", match: "none", candidates: [] }] } }
      : body.kind === "team" ? { ok: true, value: { ok: true, teams: [{ id: T1, name: "Platform", people: 4 }], truncated: false } }
      : body.kind === "group" ? { ok: true, value: { ok: true, groups: [{ objectId: GR, cn: "Release managers", dn: "CN=Release managers,OU=Groups,DC=corp" }], truncated: true } }
      : { ok: true, value: { ok: true, people: [{ person: P2, login: "linus", displayName: "Linus" }], truncated: false } }),
    ownerGrantPreview: vi.fn(async () => ({ ok: true, value: { digest: "d".repeat(64), gainedCount: 3, lostCount: 0, gained: [], lost: [] } })),
    ownerApply: vi.fn(async (items: any[]) => ({ ok: true, partial: false, items: items.map(i => ({ operationId: i.operationId, kind: i.kind, ok: true, value: {} })) })),
    ...over,
  });
  async function rig(o: Record<string, any>, lang = "en") {
    i18n.setLang(lang, { store: false });
    client.setHubClient({ stub: false, pairing: async () => PAIRED, exposures: async () => [row("atlas", E1), row("bolt", E2)], setExposed: vi.fn(), subscribe: () => () => {}, ...o });
    const pg = page({ url: "http://127.0.0.1:19280/settings/hub", storage: { agend_tour_done: "1", agend_lang: lang } }); mounted.push(pg);
    pg.document.body.setAttribute("data-hub", "member");
    await pg.mount(h(card.HubConnectCard, {}));
    for (let i = 0; i < 200 && !pg.root.querySelector(".shared-agent-toggle"); i++) await settle(5);
    const atlas = () => [...pg.root.querySelectorAll(".hub-exposure")].find((li: any) => li.textContent.includes("Atlas")) as any;
    fire(atlas().querySelector(".shared-agent-toggle"), "click");
    for (let i = 0; i < 100 && !atlas().querySelector(".shared-agent-grants"); i++) await settle(5);
    const detail = () => atlas().querySelector(".shared-agent-detail");
    const button = (text: string, within = detail()) => [...within.querySelectorAll("button")].find((b: any) => b.textContent.trim() === text) as any;
    const until = async (ok: () => unknown) => { for (let i = 0; i < 200 && !ok(); i++) await settle(5); };
    const search = async (kind: string | null, q: string) => {
      if (kind) { fire(button(kind), "click"); await settle(5); }
      const input = detail().querySelector(".shared-agent-search input"); input.value = q; fire(input, "input"); await settle(3);
      fire(detail().querySelector(".shared-agent-search"), "submit"); await until(() => detail().querySelector(".shared-agent-results, .shared-agent-add-form .note"));
    };
    return { pg, detail, button, until, search };
  }
  const lines = (detail: any) => [...detail.querySelectorAll(".shared-agent-pending-line")].map((p: any) => p.textContent);

  it("picks people and a team into one pending change; Apply sends one held change: a person with its login, a team with the picked name", async () => {
    const o = owner();
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    expect([...detail().querySelectorAll(".shared-agent-kinds button")].map((b: any) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["People", "true"], ["Teams", "false"], ["AD groups", "false"]]);
    expect([...detail().querySelectorAll(".shared-agent-add-form .shared-agent-days button")].map((b: any) => [b.textContent, b.getAttribute("aria-pressed")]))
      .toEqual([["1 day", "false"], ["7 days", "true"], ["30 days", "false"], ["90 days", "false"]]);
    await search(null, "lin");
    expect(o.ownerSearch).toHaveBeenLastCalledWith(E1, { exposureId: E1, exposureRevision: 3, kind: "person", q: "lin" });
    expect(detail().querySelector(".shared-agent-results").textContent).toContain("linus");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect(detail().querySelector(".shared-agent-results .shared-agent-add").textContent).toBe("Added");
    await search("Teams", "plat");
    expect(detail().querySelector(".shared-agent-results").textContent).toContain("4 people");
    fire(button("30 days", detail().querySelector(".shared-agent-add-form")), "click"); await settle(3);
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect([...detail().querySelectorAll(".shared-agent-picked li")].map((li: any) => li.textContent.replace("×", "").trim())).toEqual(["Linus7 days", "Platform30 days"]);
    expect(lines(detail())).toEqual(["Allow 1 person to ask \"Atlas\" for 7 days", "Allow 1 team to ask \"Atlas\" for 30 days"]);
    fire(button("Apply"), "click");
    await until(() => !detail().querySelector(".shared-agent-pending"));
    expect(o.ownerApply).toHaveBeenCalledTimes(1);
    const [items, opts] = o.ownerApply.mock.calls[0]!;
    expect(items.map((i: any) => i.operationId).every((id: string) => UUID.test(id))).toBe(true);
    expect(items.map(({ operationId, ...i }: any) => i)).toEqual([
      { kind: "grant", input: { exposureId: E1, exposureRevision: 3, subject: { kind: "person", person: P2 }, days: 7, login: "linus" } },
      { kind: "grant", input: { exposureId: E1, exposureRevision: 3, subject: { kind: "team", teamId: T1 }, days: 30 }, label: "Platform" }]);
    expect(opts.label).toBe("Apply");
    expect(o.ownerGrantPreview).not.toHaveBeenCalled();
    // The Hub's list read again, and the owner view (the row's count) with it.
    expect(o.ownerDetail).toHaveBeenCalledTimes(2);
    await until(() => o.ownerView.mock.calls.length >= 2);
    expect(o.ownerView.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("AD groups: only a Hub admin; a group carries the owner's realm, its CN, nested members with the Hub's preview, first in the change", async () => {
    const plain = await rig(owner());
    fire(plain.button("Allow someone to ask…"), "click"); await settle(5);
    fire(plain.button("AD groups"), "click"); await settle(5);
    expect(plain.detail().querySelector(".shared-agent-admin-only").textContent).toBe("Only a Hub administrator can add an AD group. Add people or a team instead.");
    expect(plain.detail().querySelector(".shared-agent-search")).toBeNull();
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }

    const o = owner({}, { canGrantGroups: true });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search(null, "ada");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    await search("AD groups", "release");
    expect(detail().querySelector(".shared-agent-results .shared-agent-name").textContent).toBe("Release managers");
    expect(detail().querySelector(".shared-agent-add-form").textContent).toContain("Showing the first 20.");
    const nested = detail().querySelector(".shared-agent-nested input"); nested.checked = true; fire(nested, "change"); await settle(3);
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect(lines(detail())).toEqual(["Allow 1 person and 1 AD group to ask \"Atlas\" for 7 days"]);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    const group = { kind: "group", group: { realm: "corp", objectId: GR }, dn: "CN=Release managers,OU=Groups,DC=corp", includeNested: true };
    expect(o.ownerGrantPreview).toHaveBeenCalledWith(E1, { exposureId: E1, exposureRevision: 3, subject: group, days: 7 });
    const items = o.ownerApply.mock.calls[0]![0];
    expect(items.map((i: any) => [i.input.subject.kind, i.input.previewDigest ?? null])).toEqual([["group", "d".repeat(64)], ["person", null]]);
  });

  it("a group grant replacing one with nested members also carries the preview; a failed preview sends nothing", async () => {
    const o = owner({ ownerGrantPreview: vi.fn(async () => ({ ok: false, error: "unavailable" })) }, { canGrantGroups: true });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search("AD groups", "release");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-pending .err"));
    expect(o.ownerGrantPreview.mock.calls[0]![1].subject.includeNested).toBeUndefined();
    expect(detail().querySelector(".shared-agent-pending .err").textContent).toMatch(/^Can't reach the Hub right now\./);
    expect(o.ownerApply).not.toHaveBeenCalled();
    expect(detail().querySelectorAll(".shared-agent-picked li")).toHaveLength(1);
  });

  it("Extend: the end it would have, not shorter than today's; it carries its exposure; a group's is a Hub admin's", async () => {
    const o = owner();
    const { detail, button, until } = await rig(o);
    const [ada, group] = [...detail().querySelectorAll(".shared-agent-grant")] as any[];
    fire(group.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    expect(group.querySelector(".shared-agent-admin-only").textContent).toBe("Only a Hub administrator can extend an AD group's access. You can remove it.");
    fire(ada.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    expect(ada.querySelector(".shared-agent-extend-toggle").getAttribute("aria-label")).toBe("Extend Ada Lovelace's access");
    fire(button("1 day", ada.querySelector(".shared-agent-extend")), "click"); await settle(3);
    expect(ada.querySelector(".shared-agent-extend .note").textContent).toBe("That isn't later than the current end date. Choose a longer time.");
    expect(button("Add", ada.querySelector(".shared-agent-extend")).disabled).toBe(true);
    fire(button("30 days", ada.querySelector(".shared-agent-extend")), "click"); await settle(3);
    expect(ada.querySelector(".shared-agent-extend .note").textContent).toMatch(/^Their chat stays open, and their access will end on \S.+\.$/);
    fire(button("Add", ada.querySelector(".shared-agent-extend")), "click"); await settle(5);
    expect(lines(detail())).toEqual(["Extend 1 entry's access"]);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    const [{ operationId, ...item }] = o.ownerApply.mock.calls[0]![0];
    expect(item).toEqual({ kind: "extend", input: { grantId: G1, revision: 4, days: 30 }, exposureId: E1 });
  });

  it("a pasted list: each entry found, to choose, or not found; how many weren't checked", async () => {
    const o = owner();
    const { detail, button, until } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    fire(button("Paste a list"), "click"); await settle(5);
    const area = detail().querySelector(".shared-agent-paste textarea"); area.value = "ada\n\n lin \nzed"; fire(area, "input"); await settle(3);
    fire(button("Find these people"), "click");
    await until(() => detail().querySelector(".shared-agent-resolved"));
    expect(o.ownerSearch).toHaveBeenLastCalledWith(E1, { exposureId: E1, exposureRevision: 3, kind: "person", entries: ["ada", "lin", "zed"] });
    const text = detail().querySelector(".shared-agent-paste").textContent;
    expect(text).toContain("Choose who \"lin\" is");
    expect(text).toContain("No one found for \"zed\"");
    expect(text).toContain("2 more weren't checked. Find them again.");
    fire(detail().querySelector(".shared-agent-resolved .shared-agent-add"), "click"); await settle(5);
    expect(lines(detail())).toEqual(["Allow 1 person to ask \"Atlas\" for 7 days"]);
  });

  it("partly applied: the applied items leave, a failed one stays (its id kept when a replay is safe) and says so; Discard clears", async () => {
    const o = owner({ ownerApply: vi.fn(async (items: any[]) => ({ ok: true, partial: true, items: [
      { operationId: items[0].operationId, kind: "grant", ok: true, value: {} }, { operationId: items[1].operationId, kind: "grant", ok: false, error: "uncertain", retryable: true }] })) });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search(null, "lin");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    await search("Teams", "plat");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-pending .err"));
    expect(detail().querySelector(".shared-agent-pending .err").textContent).toBe("Only part of this change was applied. The list shows what's in place now. Apply the rest again.");
    expect([...detail().querySelectorAll(".shared-agent-picked li .shared-agent-name")].map((n: any) => n.textContent)).toEqual(["Platform"]);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 2);
    expect(o.ownerApply.mock.calls[1]![0][0].operationId).toBe(o.ownerApply.mock.calls[0]![0][1].operationId);
    await until(() => !detail().querySelector(".shared-agent-pending button[disabled]"));
    fire(button("Discard"), "click"); await settle(5);
    expect(detail().querySelector(".shared-agent-pending")).toBeNull();
  });

  it("the Hub no longer confirms a name: changed elsewhere, the list read again, the change kept; while held it says where to confirm (zh-TW)", async () => {
    let release: (v: unknown) => void = () => {};
    const o = owner({ ownerApply: vi.fn(async (_items: any[], { onPending }: any) => { onPending("pc-9"); return new Promise(r => { release = r; }); }) });
    const { detail, button, until, search } = await rig(o, "zh-TW");
    fire(button("允許他人提問…"), "click"); await settle(5);
    await search("團隊", "plat");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect(lines(detail())).toEqual(["允許 1 個團隊向「Atlas」提問，為期 7 天"]);
    fire(button("套用"), "click");
    await until(() => detail().querySelector(".shared-agent-pending [role=status]"));
    expect(detail().querySelector(".shared-agent-pending [role=status]").textContent).toBe("已送出確認：請在上方的確認卡完成，才會套用。");
    expect(button("套用").disabled).toBe(true);
    release({ ok: false, error: "conflict" });
    await until(() => detail().querySelector(".shared-agent-pending .err"));
    expect(detail().querySelector(".shared-agent-pending .err").textContent).toBe("這項設定已在其他地方變更，目前顯示最新狀態。");
    expect(detail().querySelectorAll(".shared-agent-picked li")).toHaveLength(1);
    expect(o.ownerDetail).toHaveBeenCalledTimes(2);
  });

  it("no writes offered on an older client, or on a paused agent", async () => {
    const { ownerApply, ownerSearch, ...reads } = owner();
    const old = await rig(reads);
    expect(old.button("Allow someone to ask…")).toBeUndefined();
    expect(old.detail().querySelector(".shared-agent-extend-toggle")).toBeNull();
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    const paused = await rig(owner({ ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1, { state: "paused" }), intro: null, grants: [grant(G1, PERSON)] } })) }));
    expect(paused.button("Allow someone to ask…")).toBeUndefined();
  });
});
