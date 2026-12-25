// M-4183 S-324 (slice 3b, design docs/design/hub-owner-management-in-fleet.md §6): Allow someone to ask and Extend in
// Settings → Hub's open shared row. Picks (people, teams, AD groups; a search or a pasted list; 1/7/30/90 days) and
// extends gather into one pending change with one Apply: the member client's held change, followed through its Settings
// confirmation, then the list read again. A team carries the picked name, an extend its exposure (the backend has the Hub
// confirm both); a group with nested members carries the Hub's preview digest and goes first.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");

const E1 = "11111111-2222-4333-8444-555555555555", E2 = "22222222-3333-4444-8555-666666666666";
const G1 = "33333333-4444-4555-8666-777777777777", G2 = "44444444-5555-4666-8777-888888888888", G3 = "55555555-6666-4777-8888-999999999999";
const GR2 = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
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
    expect(await rig(held, () => ({ state: "rejected", outcome: { reason_code: "rejected" } })).c.ownerApply([])).toEqual({ ok: false, error: "not-applied", state: "rejected", reason: "rejected" });
    // Prism #4894: a confirmation that ended part-way keeps each item's own outcome.
    const receipts = [{ operationId: "o1", kind: "extend", ok: true, value: {} }, { operationId: "o2", kind: "grant", ok: false, error: "stale", retryable: false }];
    expect(await rig(held, () => ({ state: "expired", outcome: { reason_code: "partially_applied", result: { ok: true, partial: true, items: receipts } } })).c.ownerApply([]))
      .toEqual({ ok: false, error: "not-applied", state: "expired", reason: "partially_applied", items: receipts });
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
      "Allow 2\u00a0people and 1\u00a0team to ask \"Atlas\" for 7\u00a0days", "Allow 1\u00a0AD group to ask \"Atlas\" for 30\u00a0days", "Extend access for 1\u00a0entry"]);
    expect(owner.pendingLines([g("person", 1), g("team", 1), g("group", 1), x(1), x(30)], "Atlas")).toEqual([
      "Allow 1\u00a0person, 1\u00a0team and 1\u00a0AD group to ask \"Atlas\" for 1\u00a0day", "Extend access for 2\u00a0entries"]);
    i18n.setLang("zh-TW", { store: false });
    expect(owner.pendingLines([g("person", 7), g("person", 7), g("team", 7), g("group", 90), x(7)], "Atlas")).toEqual([
      "允許 2\u00a0位人員、1\u00a0個團隊向「Atlas」提問，為期 7\u00a0天", "允許 1\u00a0個 AD 群組向「Atlas」提問，為期 90\u00a0天", "延長 1\u00a0項提問權限"]);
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
      .toEqual([["1\u00a0day", "false"], ["7\u00a0days", "true"], ["30\u00a0days", "false"], ["90\u00a0days", "false"]]);
    await search(null, "lin");
    expect(o.ownerSearch).toHaveBeenLastCalledWith(E1, { exposureId: E1, exposureRevision: 3, kind: "person", q: "lin" });
    expect(detail().querySelector(".shared-agent-results").textContent).toContain("linus");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect(detail().querySelector(".shared-agent-results .shared-agent-add").textContent).toBe("Added");
    await search("Teams", "plat");
    expect(detail().querySelector(".shared-agent-results").textContent).toContain("4\u00a0people");
    fire(button("30\u00a0days", detail().querySelector(".shared-agent-add-form")), "click"); await settle(3);
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect([...detail().querySelectorAll(".shared-agent-picked li .shared-agent-name")].map((n: any) => n.textContent)).toEqual(["Linus", "Platform"]);
    // S-333: a person by name and login, as the confirm card names them; a team has no login.
    expect([...detail().querySelectorAll(".shared-agent-picked li")].map((li: any) => [...li.querySelectorAll(".shared-agent-meta")].map((m: any) => m.textContent)))
      .toEqual([["linus"], []]);
    expect([...detail().querySelectorAll(".shared-agent-picked li .shared-agent-when")].map((n: any) => n.textContent)).toEqual(["7\u00a0days", "30\u00a0days"]);
    expect(lines(detail())).toEqual(["Allow 1\u00a0person to ask \"Atlas\" for 7\u00a0days", "Allow 1\u00a0team to ask \"Atlas\" for 30\u00a0days"]);
    fire(button("Apply"), "click");
    await until(() => !detail().querySelector(".shared-agent-pending"));
    expect(o.ownerApply).toHaveBeenCalledTimes(1);
    const [items, opts] = o.ownerApply.mock.calls[0]!;
    expect(items.map((i: any) => i.operationId).every((id: string) => UUID.test(id))).toBe(true);
    expect(items.map(({ operationId, ...i }: any) => i)).toEqual([
      { kind: "grant", input: { exposureId: E1, exposureRevision: 3, subject: { kind: "person", person: P2 }, days: 7, login: "linus" } },
      { kind: "grant", input: { exposureId: E1, exposureRevision: 3, subject: { kind: "team", teamId: T1 }, days: 30 }, label: "Platform" }]);
    // The held change says what it is, on the confirm card and in General (Lumen #4894).
    expect(opts.label).toBe(`Hub: who may ask "Atlas" (2\u00a0changes)`);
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
    expect(lines(detail())).toEqual(["Allow 1\u00a0person and 1\u00a0AD group to ask \"Atlas\" for 7\u00a0days"]);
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

  it("Extend: only durations that end later, the shortest preselected; past every choice it says so; it carries its exposure; a group's is a Hub administrator's", async () => {
    const o = owner({ ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1), intro: null, grants: [
      grant(G1, PERSON, { expiresAt: Date.now() + 10 * DAY }), grant(G2, GROUP), grant(G3, { ...PERSON, person: P2, name: "Linus", login: "linus" }, { expiresAt: Date.now() + 100 * DAY })] } })) });
    const { detail, button, until } = await rig(o);
    const [ada, group, linus] = [...detail().querySelectorAll(".shared-agent-grant")] as any[];
    fire(group.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    expect(group.querySelector(".shared-agent-admin-only").textContent).toBe("Only a Hub administrator can extend an AD group's access. You can remove it.");
    fire(linus.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    expect([...linus.querySelectorAll(".shared-agent-extend .seg-item")].map((b: any) => b.disabled)).toEqual([true, true, true, true]);
    expect(linus.querySelector(".shared-agent-extend .note").textContent).toBe("This already ends more than 90\u00a0days from now, so it can't be extended.");
    expect(linus.querySelector(".shared-agent-extend .shared-agent-add")).toBeNull();
    fire(ada.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    expect(ada.querySelector(".shared-agent-extend-toggle").getAttribute("aria-label")).toBe("Extend access for Ada Lovelace");
    expect([...ada.querySelectorAll(".shared-agent-extend .seg-item")].map((b: any) => [b.textContent, b.disabled, b.getAttribute("aria-pressed")]))
      .toEqual([["1\u00a0day", true, "false"], ["7\u00a0days", true, "false"], ["30\u00a0days", false, "true"], ["90\u00a0days", false, "false"]]);
    expect(ada.querySelector(".shared-agent-extend .note").textContent).toMatch(/^Their chat stays open, and their access will end on [^ ]+\.$/);   // the date stays whole: no breaking space inside it (leader #4894)
    expect(ada.querySelector(".shared-agent-when").textContent).toMatch(/^Valid until [^ ]+$/);
    fire(button("Add", ada.querySelector(".shared-agent-extend")), "click"); await settle(5);
    expect(lines(detail())).toEqual(["Extend access for 1\u00a0entry"]);
    // S-333: the picked extend names the person by name and login too; the change still carries only the grant.
    expect([...detail().querySelectorAll(".shared-agent-picked li .shared-agent-meta")].map((m: any) => m.textContent)).toEqual([PERSON.login]);
    expect(detail().querySelector(".shared-agent-pending h6").textContent).toBe("Changes to apply");
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    const [{ operationId, ...item }] = o.ownerApply.mock.calls[0]![0];
    expect(item).toEqual({ kind: "extend", input: { grantId: G1, revision: 4, days: 30 }, exposureId: E1 });
  });

  it.each(["en", "zh-TW"])("M-5597: %s: the day in Valid until and in Extend's note is one piece a line never breaks inside; the words before it stay free", async lang => {
    const o = owner(); const { detail } = await rig(o); i18n.setLang(lang, { store: false }); await settle(5);
    const ada = [...detail().querySelectorAll(".shared-agent-grants li")].find((li: any) => li.textContent.includes("Ada Lovelace")) as any;
    fire(ada.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    const date = lang === "en" ? /^[A-Z][a-z]{2}\u00a0\d{1,2},\u00a0\d{4}$/ : /^\d{4}年\d{1,2}月\d{1,2}日$/;
    for (const [where, before, after] of [[".shared-agent-when", lang === "en" ? "Valid until " : "有效到 ", ""], [".shared-agent-extend .note", lang === "en" ? "Their chat stays open, and their access will end on " : "對方的聊天會保持開啟，提問權限會延長到 ", lang === "en" ? "." : "。"]] as const) {
      const line = ada.querySelector(where), days = [...line.querySelectorAll(".shared-agent-day")] as any[];
      expect(days).toHaveLength(1); expect(days[0].textContent).toMatch(date); expect(line.textContent).toBe(before + days[0].textContent + after);
    }
    expect(css).toMatch(/^\.shared-agent-day \{ white-space: nowrap; \}/m);
  });

  it("a pasted list is the Hub's own: matched people ticked and one Add N people; the rest stay; how many the Hub didn't check", async () => {
    const o = owner();
    const { detail, button, until } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    fire(button("Paste a list"), "click"); await settle(5);
    const area = detail().querySelector(".hub-paste-text"); area.value = "ada\nlin\nzed"; fire(area, "input"); await settle(3);
    fire(button("Find these people"), "click");
    await until(() => detail().querySelector(".hub-paste-rows"));
    expect(o.ownerSearch).toHaveBeenLastCalledWith(E1, { exposureId: E1, exposureRevision: 3, kind: "person", entries: ["ada", "lin", "zed"] });
    expect(detail().querySelector(".shared-agent-add-form").textContent).toContain("2 more weren't checked. Find them again.");
    expect(detail().querySelector(".hub-paste-not-found, .hub-paste-none")).not.toBeNull();
    fire(button("Add 1 person"), "click");
    await until(() => detail().querySelector(".shared-agent-pending"));
    expect(lines(detail())).toEqual(["Allow 1\u00a0person to ask \"Atlas\" for 7\u00a0days"]);
    expect([...detail().querySelectorAll(".shared-agent-picked .shared-agent-name")].map((n: any) => n.textContent)).toEqual(["Ada Lovelace"]);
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
    // A number stays with its unit on a narrow screen (a no-break space, as in 「8 台 Fleet」; leader #4894).
    expect(lines(detail())).toEqual(["允許 1\u00a0個團隊向「Atlas」提問，為期 7\u00a0天"]);
    fire(button("套用"), "click");
    await until(() => detail().querySelector(".shared-agent-pending [role=status]"));
    expect(detail().querySelector(".shared-agent-pending [role=status]").textContent).toBe("已送出確認：請在上方的確認卡完成，才會套用。");
    expect(button("套用").disabled).toBe(true);
    // S-333: while held, each row's × is off like Apply and Discard, and looks it (app.css dims a disabled ×).
    expect([...detail().querySelectorAll(".shared-agent-picked .chip-btn")].map((b: any) => b.disabled)).toEqual([true]);
    expect(css).toMatch(/\.shared-agent-picked \.chip-btn:disabled\s*\{[^}]*cursor:\s*default;[^}]*color:[^}]*var\(--text-3\)/);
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

  it("how long comes first, labelled, under the kinds; nested sits above the group results; Done folds the form and keeps the change (Lumen #4894 A, B)", async () => {
    const o = owner({}, { canGrantGroups: true });
    const { detail, button, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    const form = detail().querySelector(".shared-agent-add-form");
    const order = [...form.children].map((c: any) => c.className.split(" ").find((k: string) => k.startsWith("shared-agent-")) || c.tagName.toLowerCase());
    expect(order.slice(0, 3)).toEqual(["shared-agent-kinds", "shared-agent-days-field", "shared-agent-search"]);
    const label = form.querySelector(".shared-agent-days-label");
    expect(label.textContent).toBe("Access lasts");
    expect(form.querySelector(".shared-agent-days").getAttribute("aria-labelledby")).toBe(label.getAttribute("id"));
    await search("AD groups", "rel");
    const kids = [...detail().querySelector(".shared-agent-add-form").children] as any[];
    expect(kids.findIndex(c => c.classList.contains("shared-agent-nested"))).toBeLessThan(kids.findIndex(c => c.classList.contains("shared-agent-results")));
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(button("Done"), "click"); await settle(5);
    expect(detail().querySelector(".shared-agent-add-form")).toBeNull();
    expect(button("Allow someone to ask…")).toBeDefined();
    expect(lines(detail())).toEqual(["Allow 1\u00a0AD group to ask \"Atlas\" for 7\u00a0days"]);
  });

  it("the pending change outlives the open row while the page is open (Lumen #4894 F)", async () => {
    const o = owner();
    const { pg, detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search(null, "lin");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    const atlas = () => [...pg.root.querySelectorAll(".hub-exposure")].find((li: any) => li.textContent.includes("Atlas")) as any;
    fire(atlas().querySelector(".shared-agent-toggle"), "click"); await settle(10);
    expect(atlas().querySelector(".shared-agent-detail")).toBeNull();
    fire(atlas().querySelector(".shared-agent-toggle"), "click");
    await until(() => atlas().querySelector(".shared-agent-pending"));
    expect(lines(atlas())).toEqual(["Allow 1\u00a0person to ask \"Atlas\" for 7\u00a0days"]);
  });

  it("a read the Hub didn't answer: the info block heads the row, and Allow, Extend and Apply are off (Lumen #4894 G)", async () => {
    const o = owner({ ownerActivity: vi.fn(async () => ({ ok: false, error: "unavailable" })) });
    const { detail, button } = await rig(o);
    const first = detail().children[0];
    expect(first.classList.contains("s-info")).toBe(true);
    expect(first.textContent).toMatch(/^Can't reach the Hub right now\./);
    expect(button("Allow someone to ask…").disabled).toBe(true);
    expect([...detail().querySelectorAll(".shared-agent-extend-toggle")].every((b: any) => b.disabled)).toBe(true);
  });

  it("an answer lost on the way sends the exact same item again (operation id, revision); a refused resend leaves it unconfirmed, never rebuilt (Prism #4894 r2)", async () => {
    let revision = 4;
    const answers: any[] = [{ ok: false, error: "uncertain" }, { ok: false, error: "conflict" }];
    const o = owner({ ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1), intro: null, grants: [grant(G1, PERSON, { revision, expiresAt: Date.now() + 10 * DAY })] } })),
      ownerApply: vi.fn(async (items: any[]) => answers.shift() ?? { ok: true, partial: false, items: items.map(i => ({ operationId: i.operationId, kind: i.kind, ok: true, value: {} })) }) });
    const { detail, button, until } = await rig(o);
    const ada = detail().querySelector(".shared-agent-grant");
    fire(ada.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    fire(button("Add", ada.querySelector(".shared-agent-extend")), "click"); await settle(5);
    revision = 5;   // the reload after the lost answer shows the extend's new revision
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-pending .err"));
    expect(detail().querySelector(".shared-agent-pending .err").textContent).toBe("Showing the Hub's latest state. Check that your change is in it.");
    await until(() => !button("Apply").disabled);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 2 && detail().querySelector(".shared-agent-pending .err")?.textContent.startsWith("This changed elsewhere") && !button("Apply").disabled);
    const [first, second] = o.ownerApply.mock.calls.map((c: any) => c[0][0]);
    expect(second).toEqual(first);
    expect(first.input.revision).toBe(4);
    // The resend's `conflict` says nothing of the first send, which may have run (revision 5 may be its own extend): the
    // item stays as sent, says it isn't confirmed, and the next Apply sends it exactly as before again.
    expect(detail().querySelector(".shared-agent-picked .shared-agent-unconfirmed").textContent).toBe("Not confirmed");
    // Said once under the list (Lumen #4894), not on each row.
    expect([...detail().querySelectorAll(".shared-agent-unconfirmed-note")].map((n: any) => n.textContent)).toEqual(["Not confirmed yet. Apply sends it again exactly as before, so it can't run twice."]);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 3 && !detail().querySelector(".shared-agent-pending"));
    expect(o.ownerApply.mock.calls[2]![0][0]).toEqual(first);
  });

  it("a first send refused before anything was held is built again; an unconfirmed item can't be replaced by a new pick (Prism #4894 r2)", async () => {
    const answers: any[] = [{ ok: false, error: "conflict" }, { ok: false, error: "uncertain" }];
    const o = owner({ ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1), intro: null, grants: [grant(G1, PERSON, { revision: 4, expiresAt: Date.now() + 10 * DAY })] } })),
      ownerApply: vi.fn(async () => answers.shift() ?? { ok: false, error: "uncertain" }) });
    const { detail, button, until } = await rig(o);
    const ada = () => detail().querySelector(".shared-agent-grant");
    fire(ada().querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    fire(button("Add", ada().querySelector(".shared-agent-extend")), "click"); await settle(5);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-pending .err")?.textContent.startsWith("This changed elsewhere") && !button("Apply").disabled);
    expect(detail().querySelector(".shared-agent-unconfirmed")).toBeNull();
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-unconfirmed") && !button("Apply").disabled);
    const [first, second] = o.ownerApply.mock.calls.map((c: any) => c[0][0]);
    expect(second.operationId).not.toBe(first.operationId);
    // Picking another duration for that grant doesn't replace the unconfirmed one.
    if (!ada().querySelector(".shared-agent-extend")) { fire(ada().querySelector(".shared-agent-extend-toggle"), "click"); await settle(5); }
    const chips = [...ada().querySelectorAll(".shared-agent-extend .seg-item")] as any[];
    fire(chips.find(c => !c.disabled && c.getAttribute("aria-pressed") !== "true"), "click"); await settle(5);
    expect(button("Add", ada().querySelector(".shared-agent-extend")).disabled).toBe(true);
  });

  it("past the Hub's replay window an unconfirmed item isn't sent again: it says to check the list, and Apply sends only the rest (Prism #4894 r2)", async () => {
    const o = owner({ ownerApply: vi.fn(async (items: any[]) => o.ownerApply.mock.calls.length <= 2 ? { ok: false, error: "uncertain" }
      : { ok: true, partial: false, items: items.map(i => ({ operationId: i.operationId, kind: i.kind, ok: true, value: {} })) }) });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search(null, "lin");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-unconfirmed") && !button("Apply").disabled);
    const owner2 = await import("/ui/js/settings-hub-owner.js") as any;
    const now = Date.now(), mono = performance.now(), wallSpy = vi.spyOn(Date, "now"), monoSpy = vi.spyOn(performance, "now");
    const spy = { mockReturnValue: (t: number) => { wallSpy.mockReturnValue(t); monoSpy.mockReturnValue(mono + (t - now)); }, mockRestore: () => { wallSpy.mockRestore(); monoSpy.mockRestore(); } };
    spy.mockReturnValue(now + owner2.OWNER_RESEND_MS - 60 * 60_000);
    try {
      // A resend an hour inside the window goes, exactly as sent; the window still counts from the first send.
      fire(button("Apply"), "click");
      await until(() => o.ownerApply.mock.calls.length === 2 && detail().querySelector(".shared-agent-unconfirmed") && !button("Apply").disabled);
      expect(o.ownerApply.mock.calls[1]![0]).toEqual(o.ownerApply.mock.calls[0]![0]);
      spy.mockReturnValue(now + owner2.OWNER_RESEND_MS + 1000);
      await search("Teams", "plat");
      fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);   // redrawn under the later clock
      expect(detail().querySelector(".shared-agent-unconfirmed-note").textContent).toMatch(/^Not confirmed, and too long ago to send again safely\./);
      fire(button("Apply"), "click");
      await until(() => o.ownerApply.mock.calls.length === 3);
      expect(o.ownerApply.mock.calls[2]![0].map((i: any) => i.input.subject.kind)).toEqual(["team"]);
      await until(() => [...detail().querySelectorAll(".shared-agent-picked .shared-agent-name")].length === 1 && button("Apply").disabled);
    } finally { spy.mockRestore(); }
  });

  for (const [what, wallAfter, monoAfter] of [
    ["a wall clock set back across the Hub's window (25 h passed, the wall reads 22 h)", 22, 25],
    ["clocks that disagree (the wall reads 22 h, the page's clock 1 h)", 22, 1],
  ] as const) it(`${what}: the time since the first send can't be trusted, so the item isn't sent again (Prism #4894 r3)`, async () => {
    const o = owner({ ownerApply: vi.fn(async () => ({ ok: false, error: "uncertain" })) });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search(null, "lin");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-unconfirmed") && !button("Apply").disabled);
    const H = 60 * 60_000, now = Date.now(), mono = performance.now();
    const wallSpy = vi.spyOn(Date, "now").mockReturnValue(now + wallAfter * H), monoSpy = vi.spyOn(performance, "now").mockReturnValue(mono + monoAfter * H);
    try {
      await search("Teams", "plat");
      fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
      expect(detail().querySelector(".shared-agent-unconfirmed-note").textContent).toMatch(/^Not confirmed, and too long ago to send again safely\. Check Who may ask above\. If/);
      fire(button("Apply"), "click");
      await until(() => o.ownerApply.mock.calls.length === 2);
      expect(o.ownerApply.mock.calls[1]![0].map((i: any) => i.input.subject.kind)).toEqual(["team"]);
    } finally { wallSpy.mockRestore(); monoSpy.mockRestore(); }
  });

  it("a resend refused for that item alone (the Fleet's stale before the Hub is asked) leaves it unconfirmed, sent exactly again (Prism #4894 r3)", async () => {
    let revision = 4;
    const answers: any[] = [{ ok: false, error: "uncertain" }];
    const o = owner({ ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1), intro: null, grants: [grant(G1, PERSON, { revision, expiresAt: Date.now() + 10 * DAY })] } })),
      ownerApply: vi.fn(async (items: any[]) => answers.shift() ?? { ok: false, error: "not-applied", state: "failed", reason: "partially_applied",
        items: items.map(i => ({ operationId: i.operationId, kind: i.kind, ok: false, error: "stale", retryable: false })) }) });
    const { detail, button, until } = await rig(o);
    const ada = detail().querySelector(".shared-agent-grant");
    fire(ada.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    fire(button("Add", ada.querySelector(".shared-agent-extend")), "click"); await settle(5);
    revision = 5;
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-unconfirmed") && !button("Apply").disabled);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-pending .err")?.textContent.startsWith("Only part of this change") && !button("Apply").disabled);
    expect(o.ownerApply).toHaveBeenCalledTimes(2);
    expect(detail().querySelector(".shared-agent-unconfirmed")).not.toBeNull();
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 3);
    const [first, , third] = o.ownerApply.mock.calls.map((c: any) => c[0][0]);
    expect(third).toEqual(first);
    expect(third.input.revision).toBe(4);
  });

  it("an Apply that broke on the way leaves what it sent unconfirmed (Prism #4894 r2)", async () => {
    const o = owner({ ownerApply: vi.fn(async () => { throw new Error("gone"); }) });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search(null, "lin");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-unconfirmed") && !button("Apply").disabled);
    expect(detail().querySelector(".shared-agent-pending .err").textContent).toBe("Showing the Hub's latest state. Check that your change is in it.");
    expect(detail().querySelector(".shared-agent-unconfirmed")).not.toBeNull();
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 2);
    expect(o.ownerApply.mock.calls[1]![0]).toEqual(o.ownerApply.mock.calls[0]![0]);
  });

  it("an Apply in flight outlives a fold: the reopened row can't start a second one, shows where to confirm, and shows how it ended (Prism #4894 r2)", async () => {
    let release: (v: any) => void = () => {}, settled = false;
    const o = owner({ ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: summary(E1), intro: null, grants: settled ? [grant(G1, PERSON)] : [grant(G1, PERSON), grant(G2, GROUP)] } })),
      ownerApply: vi.fn((items: any[], opts: any) => { opts.onPending("pc-1"); return new Promise(res => { release = () => res({ ok: true, partial: false, items: items.map(i => ({ operationId: i.operationId, kind: i.kind, ok: true, value: {} })) }); }); }) });
    const { pg, detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search(null, "lin");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    const atlas = () => [...pg.root.querySelectorAll(".hub-exposure")].find((li: any) => li.textContent.includes("Atlas")) as any;
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 1);
    fire(atlas().querySelector(".shared-agent-toggle"), "click"); await settle(10);
    expect(atlas().querySelector(".shared-agent-row-pending").textContent).toBe("1\u00a0change waiting to apply");
    // The marker and Details wrap together (leader #4894: in zh, Details dropped onto its own line alone).
    const end = atlas().querySelector(".shared-agent-row-pending").parentElement;
    expect(end.className).toBe("shared-agent-row-end");
    expect(end.querySelector(".shared-agent-toggle")?.parentElement).toBe(end);
    fire(atlas().querySelector(".shared-agent-toggle"), "click");
    await until(() => atlas().querySelector(".shared-agent-confirm-place"));
    expect([...atlas().querySelectorAll("button")].find((b: any) => b.textContent === "Apply").disabled).toBe(true);
    fire([...atlas().querySelectorAll("button")].find((b: any) => b.textContent === "Apply"), "click"); await settle(5);
    expect(o.ownerApply).toHaveBeenCalledTimes(1);
    expect(atlas().querySelectorAll(".shared-agent-grant")).toHaveLength(2);
    settled = true; release(null);
    // The reopened row takes the settled Apply's own read of the list.
    await until(() => !atlas().querySelector(".shared-agent-pending") && atlas().querySelectorAll(".shared-agent-grant").length === 1);
    expect(atlas().querySelectorAll(".shared-agent-grant")).toHaveLength(1);
    expect(atlas().querySelector(".shared-agent-row-pending")).toBeNull();
  });

  it("a confirmation that ended part-way keeps each item's outcome: applied ones leave, one not sent stays with a new id (Prism #4894)", async () => {
    const o = owner({ ownerApply: vi.fn(async (items: any[]) => ({ ok: false, error: "not-applied", state: "expired", reason: "partially_applied", items: [
      { operationId: items[0].operationId, kind: "grant", ok: true, value: {} }, { operationId: items[1].operationId, kind: "grant", ok: false, error: "stale", retryable: false }] })) });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search(null, "lin");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    await search("Teams", "plat");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-pending .err"));
    expect(detail().querySelector(".shared-agent-pending .err").textContent).toMatch(/^Only part of this change was applied\./);
    expect([...detail().querySelectorAll(".shared-agent-picked .shared-agent-name")].map((n: any) => n.textContent)).toEqual(["Platform"]);
    await until(() => !button("Apply").disabled);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 2);
    expect(o.ownerApply.mock.calls[1]![0][0].operationId).not.toBe(o.ownerApply.mock.calls[0]![0][1].operationId);
  });

  it("one AD group with nested members per Apply: the second waits, and the panel says so before Apply (Prism #4894)", async () => {
    const groups = { ok: true, value: { ok: true, groups: [{ objectId: GR, cn: "Release managers", dn: "CN=Release managers,OU=Groups,DC=corp" }, { objectId: GR2, cn: "Ops", dn: "CN=Ops,OU=Groups,DC=corp" }], truncated: false } };
    const o = owner({ ownerSearch: vi.fn(async () => groups) }, { canGrantGroups: true });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search("AD groups", "rel");
    const nested = detail().querySelector(".shared-agent-nested input"); nested.checked = true; fire(nested, "change"); await settle(3);
    for (const b of [...detail().querySelectorAll(".shared-agent-results .shared-agent-add")] as any[]) { fire(b, "click"); await settle(5); }
    expect(detail().querySelector(".shared-agent-split").textContent).toBe("Only one AD group that includes nested groups can be applied at a time. 1 more will stay here for the next Apply.");
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    expect(o.ownerApply.mock.calls[0]![0].map((i: any) => i.input.subject.group.objectId)).toEqual([GR]);
    expect(o.ownerGrantPreview).toHaveBeenCalledTimes(1);
    await until(() => !detail().querySelector(".shared-agent-split") && detail().querySelectorAll(".shared-agent-picked li").length === 1);
    expect(detail().querySelector(".shared-agent-picked .shared-agent-name").textContent).toBe("Ops");
  });

  it("the change holds at most 50 entries: the rest aren't added, and the page says why (Prism #4894 P3)", async () => {
    const people = Array.from({ length: 50 }, (_, i) => ({ person: { realm: "corp", objectId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}` }, login: `u${i}`, displayName: `User ${i}` }));
    const o = owner({ ownerSearch: vi.fn(async (_id: string, body: any) => body.entries
      ? { ok: true, value: { ok: true, resolved: body.entries.map((e: string, i: number) => ({ entry: e, match: "exact", candidates: [people[i]] })) } }
      : { ok: true, value: { ok: true, people: [{ person: P2, login: "linus", displayName: "Linus" }], truncated: false } }) });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    fire(button("Paste a list"), "click"); await settle(5);
    const area = detail().querySelector(".hub-paste-text"); area.value = people.map(p => p.login).join("\n"); fire(area, "input"); await settle(3);
    fire(button("Find these people"), "click");
    await until(() => detail().querySelector(".hub-paste-rows"));
    fire(button("Add 50 people"), "click");
    await until(() => detail().querySelectorAll(".shared-agent-picked li").length === 50);
    await search(null, "lin"); await until(() => detail().querySelector(".shared-agent-results"));
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect(detail().querySelectorAll(".shared-agent-picked li")).toHaveLength(50);
    expect(detail().querySelector(".shared-agent-pending .err").textContent).toBe("One change holds up to 50\u00a0entries. Apply these first, then add more.");
  });

  it("a nested group whose answer was lost goes again with the digest it was sent with, never a new preview (Prism #4894)", async () => {
    let n = 0;
    const o = owner({ ownerGrantPreview: vi.fn(async () => ({ ok: true, value: { digest: String(++n).repeat(64), gainedCount: 1, lostCount: 0, gained: [], lost: [] } })),
      ownerApply: vi.fn(async () => ({ ok: false, error: "uncertain" })) }, { canGrantGroups: true });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search("AD groups", "rel");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(button("Apply"), "click");
    await until(() => detail().querySelector(".shared-agent-pending .err") && !button("Apply").disabled);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 2);
    expect(o.ownerGrantPreview).toHaveBeenCalledTimes(1);
    expect(o.ownerApply.mock.calls[1]![0]).toEqual(o.ownerApply.mock.calls[0]![0]);
    expect(o.ownerApply.mock.calls[0]![0][0].input.previewDigest).toBe("1".repeat(64));
  });

  it("one way to allow someone per row: no Hub page link where this page adds people itself; an AD group shows its path, wrapping after commas, without its CN (Lumen #4894)", async () => {
    // The second CN carries an RFC 4514 escaped comma: it is part of the CN, never the path (capture rig find).
    const groups = { ok: true, value: { ok: true, groups: [{ objectId: GR, cn: "Release managers", dn: "CN=Release managers,OU=Groups,DC=corp" }, { objectId: GR2, cn: "Ops, East", dn: "CN=Ops\\, East,OU=Groups,DC=corp" }], truncated: false } };
    const o = owner({ ownerSearch: vi.fn(async () => groups) }, { canGrantGroups: true });
    const { pg, detail, button, search } = await rig(o);
    expect([...pg.root.querySelectorAll("a")].some((a: any) => /grant=1/.test(a.getAttribute("href") || ""))).toBe(false);
    expect([...pg.root.querySelectorAll("button")].filter((b: any) => b.textContent === "Allow someone to ask…")).toHaveLength(1);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search("AD groups", "rel");
    const meta = detail().querySelector(".shared-agent-results .shared-agent-meta");
    expect(meta.textContent).toBe("OU=Groups,DC=corp");
    expect(meta.querySelectorAll("wbr")).toHaveLength(1);
    expect([...detail().querySelectorAll(".shared-agent-results .shared-agent-meta")].map((m: any) => m.textContent)).toEqual(["OU=Groups,DC=corp", "OU=Groups,DC=corp"]);
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect(detail().querySelector(".shared-agent-picked .shared-agent-meta").textContent).toBe("OU=Groups,DC=corp");
  });

  it("the Hub page link goes only from a row that adds people here: a published row the owner view doesn't cover keeps it (Prism #4894 r4)", async () => {
    // The owner view and the share list load apart and can disagree: here the view covers Atlas only.
    const { pg } = await rig(owner({}, { exposures: [summary(E1)] }));
    const li = (name: string) => [...pg.root.querySelectorAll(".hub-exposure")].find((x: any) => x.textContent.includes(name)) as any;
    const hubLink = (x: any) => [...x.querySelectorAll("a")].some((a: any) => /grant=1/.test(a.getAttribute("href") || ""));
    expect(li("Atlas").querySelector(".shared-agent-toggle")).not.toBeNull();
    expect(hubLink(li("Atlas"))).toBe(false);
    expect(li("Bolt").querySelector(".shared-agent-toggle")).toBeNull();
    expect(hubLink(li("Bolt"))).toBe(true);
  });

  it("a team named longer than the hint takes the name's start: the change stays valid and the Hub's search still finds it (capture rig find)", async () => {
    const long = "Product and Platform Infrastructure, Developer Experience and Tooling Working Group (EMEA + APAC)";
    const o = owner({ ownerSearch: vi.fn(async () => ({ ok: true, value: { ok: true, teams: [{ id: T1, name: long, people: 42 }], truncated: false } })) });
    const { detail, button, until, search } = await rig(o);
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    await search("Teams", "prod");
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    expect(detail().querySelector(".shared-agent-picked .shared-agent-name").textContent).toBe(long);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    const label = o.ownerApply.mock.calls[0]![0][0].label;
    expect(label).toBe(long.slice(0, 64));
    const owner2 = await import("/ui/js/settings-hub-owner.js") as any;
    expect(owner2.teamHint("團".repeat(70))).toHaveLength(64);
    expect(owner2.teamHint("a" + "😀".repeat(40))).toHaveLength(63);
  });
});
