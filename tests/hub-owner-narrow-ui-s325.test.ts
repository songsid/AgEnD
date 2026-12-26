// M-4183 S-325 (slice 3c, design docs/design/hub-owner-management-in-fleet.md §6): the owner's at-once actions in
// Settings → Hub's shared rows. Remove and Remove from room ask first and run at once; Pause runs at once from the folded
// line (its note once under the heading); the usage line, findable off and the intro run at once. Resume and findable on
// widen who can reach the agent, so they join the row's pending change (G2). Every at-once write goes to its slice-2
// route with the page's operation id as its Idempotency-Key (G10), and whatever the answer the row is read again.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const E1 = "11111111-2222-4333-8444-555555555555", E2 = "22222222-3333-4444-8555-666666666666";
const G1 = "33333333-4444-4555-8666-777777777777", G2 = "44444444-5555-4666-8777-888888888888";
const R1 = "66666666-7777-4888-8999-aaaaaaaaaaaa", R2 = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const P1 = { realm: "corp", objectId: "88888888-9999-4aaa-8bbb-cccccccccccc" };
const DAY = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const summary = (id: string, over: Record<string, unknown> = {}) => ({ id, revision: 3, displayName: "Atlas", state: "published", sharingEpoch: 1, grantCount: 2,
  earliestExpiry: null, quotaVisible: false, findable: { on: false, available: true, revision: 0 }, previousList: false, ...over });
const grant = (id: string, subject: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ id, revision: 4, expiresAt: Date.now() + 7 * DAY, expired: false, approvedAt: 0, subject, ...over });
const PERSON = { kind: "person", person: P1, name: "Ada Lovelace", login: "ada" };
const GR = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", G3 = "55555555-6666-4777-8888-999999999999";
const TEAM = { kind: "team", teamId: "99999999-aaaa-4bbb-8ccc-dddddddddddd", name: "Platform" };

describe("the member client's at-once owner writes", () => {
  let client: any;
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    client = await import("/ui/js/hub-client.js"); pg.restore();
  });
  const rig = (answer: (path: string, opts: any) => any) => {
    const sent: any[] = [];
    const c = client.createMemberClient({ doc: null, confirm: {
      api: async (path: string, opts?: any) => { sent.push({ path, method: opts?.method ?? "GET", body: opts?.body === undefined ? undefined : JSON.parse(opts.body), key: opts?.headers?.["Idempotency-Key"] }); return answer(path, opts); },
      newKey: () => "k-unused", isPendingResponse: () => false, track: async () => null } });
    return { c, sent };
  };
  it("each write is its slice-2 route and method, with its body and the page's operation id as the Idempotency-Key", async () => {
    const { c, sent } = rig(() => ({ ok: true, status: 200, body: { ok: true, value: {} } }));
    expect(await c.ownerRevoke(E1, G1, 4, "k1")).toEqual({ ok: true, value: {} });
    await c.ownerPause(E1, { revision: 3, sharingEpoch: 1 }, "k2");
    await c.ownerIntro(E1, 3, "I review code", "k3");
    await c.ownerQuota(E1, 3, true, "k4");
    await c.ownerFindableOff(E1, { exposureRevision: 3, ifRevision: 2 }, "k5");
    await c.ownerRoomRemove(E1, R1, "k6");
    const base = `/api/hub/member/agents/${E1}`;
    expect(sent).toEqual([
      { path: `${base}/grants/${G1}`, method: "DELETE", body: { revision: 4 }, key: "k1" },
      { path: `${base}/pause`, method: "POST", body: { revision: 3, sharingEpoch: 1 }, key: "k2" },
      { path: `${base}/intro`, method: "PUT", body: { revision: 3, text: "I review code" }, key: "k3" },
      { path: `${base}/quota`, method: "PUT", body: { revision: 3, visible: true }, key: "k4" },
      // Off only: findable on goes through the held change.
      { path: `${base}/room-discovery`, method: "PUT", body: { exposureRevision: 3, ifRevision: 2, findable: false }, key: "k5" },
      { path: `${base}/rooms/${R1}`, method: "DELETE", body: {}, key: "k6" }]);
  });
  it("a refusal keeps its code; an older host is absent; a lost answer (thrown, 5xx, no code) is uncertain", async () => {
    expect(await rig(() => ({ ok: false, status: 409, body: { ok: false, error: "conflict" } })).c.ownerRevoke(E1, G1, 4, "k")).toEqual({ ok: false, error: "conflict" });
    expect(await rig(() => ({ ok: false, status: 400, body: { ok: false, error: "idempotency_key_required" } })).c.ownerPause(E1, { revision: 3, sharingEpoch: 1 }, "k")).toEqual({ ok: false, error: "idempotency_key_required" });
    expect(await rig(() => ({ ok: false, status: 404, body: { error: "unavailable" } })).c.ownerQuota(E1, 3, false, "k")).toEqual({ ok: false, error: "absent" });
    expect(await rig(() => ({ ok: false, status: 502, body: null })).c.ownerIntro(E1, 3, "x", "k")).toEqual({ ok: false, error: "uncertain" });
    expect(await rig(() => { throw new Error("offline"); }).c.ownerRoomRemove(E1, R1, "k")).toEqual({ ok: false, error: "uncertain" });
  });
});

describe("the pending change's sentences: Resume and findable on", () => {
  let owner: any, i18n: any;
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    i18n = await import("/assets/app-i18n.js"); owner = await import("/ui/js/settings-hub-owner.js"); pg.restore();
  });
  afterEach(() => i18n.setLang("en", { store: false }));
  it("after the grants and extends, one line each (en and zh-TW); an extend count leaves them out", () => {
    const items = [{ kind: "grant", days: 7, subject: { kind: "person" } }, { kind: "extend", days: 7 }, { kind: "resume" }, { kind: "findable" }];
    expect(owner.pendingLines(items, "Atlas")).toEqual(["Allow 1 person to ask \"Atlas\" for 7 days", "Extend access for 1 entry", "Resume sharing \"Atlas\"", "Let people add \"Atlas\" to rooms"]);
    expect(owner.pendingLines([{ kind: "resume" }], "Atlas")).toEqual(["Resume sharing \"Atlas\""]);
    i18n.setLang("zh-TW", { store: false });
    expect(owner.pendingLines(items.slice(2), "Atlas")).toEqual(["繼續分享「Atlas」", "讓其他人可以把「Atlas」加入房間"]);
  });
});

describe("Settings → Hub: Remove, Pause, Resume, the Settings section, the intro and Remove from room", () => {
  let client: any, card: any, i18n: any, confirm: any;
  const mounted: AppPage[] = [];
  beforeAll(async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
    i18n = await import("/assets/app-i18n.js"); await import("/assets/app-store.js"); confirm = await import("/assets/ui-confirm.js");
    client = await import("/ui/js/hub-client.js"); card = await import("/ui/js/settings-hub.js");
    pg.restore();
  });
  afterEach(async () => {
    for (const q of confirm.confirmStore.get().queue) confirm.answerConfirm(q.id, false);
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    client.setHubClient(null); i18n.setLang("en", { store: false });
  });
  const row = (agent: string, exposureId: string) => ({ agent, display: agent[0]!.toUpperCase() + agent.slice(1), exposureId, revision: 2, state: "published",
    policy: { dataView: "agent", tools: [] }, enforceable: true, choices: { dataViews: [{ id: "agent", label: agent }], tools: [] }, pending: null });
  const PAIRED = { state: "paired", binding: "b1", hub: { hubId: "h", name: "Team", memberOrigin: "https://hub.test", webOrigin: "https://hub.test", fingerprint: { kind: "hub-key", digest: "a".repeat(64) } }, link: "online" };
  const ok = async () => ({ ok: true, value: {} });
  // The Hub as a mutable fake: each write changes what the next read returns.
  const owner = (hub: { exposure: any; grants: any[]; rooms: any[]; intro?: any; canGrantGroups?: boolean; cursor?: string; more?: any[]; pages?: Record<string, any> }, over: Record<string, unknown> = {}): any => ({
    ownerManageV1: true,
    ownerView: vi.fn(async () => ({ ok: true, state: "ready", value: { exposures: [hub.exposure, summary(E2, { displayName: "Bolt" })], canGrantGroups: hub.canGrantGroups === true, ownerName: "Grace" }, groupRealm: "corp" })),
    ownerDetail: vi.fn(async () => ({ ok: true, value: { exposure: hub.exposure, intro: hub.intro === undefined ? { text: "I review code", by: "owner" } : hub.intro, grants: hub.grants, ...(hub.cursor ? { cursor: hub.cursor } : {}) } })),
    ownerGrants: vi.fn(async (_e: string, cursor: string) => ({ ok: true, value: hub.pages ? hub.pages[cursor] : { grants: hub.more ?? [] } })), ownerActivity: vi.fn(async () => ({ ok: true, value: { activity: [] } })),
    ownerRooms: vi.fn(async () => ({ ok: true, value: { rooms: hub.rooms } })),
    ownerSearch: vi.fn(async () => ({ ok: true, value: { ok: true, groups: [{ objectId: GR, cn: "Release managers", dn: "CN=Release managers,OU=Groups,DC=corp" }], truncated: false } })),
    // The real Hub refuses a group's preview while the agent is paused (grant-change-preview.ts).
    ownerGrantPreview: vi.fn(async () => hub.exposure.state === "paused" ? { ok: false, error: "denied" } : { ok: true, value: { digest: "d".repeat(64), gainedCount: 3, lostCount: 0, gained: [], lost: [] } }),
    ownerApply: vi.fn(async (items: any[]) => {
      if (items.some(i => i.kind === "resume")) hub.exposure = { ...hub.exposure, state: "published", sharingEpoch: hub.exposure.sharingEpoch + 1, findable: { ...hub.exposure.findable, available: true, revision: hub.exposure.findable.revision + 1 } };
      return { ok: true, partial: false, items: items.map(i => ({ operationId: i.operationId, kind: i.kind, ok: true, value: {} })) };
    }),
    ownerRevoke: vi.fn(async (_e: string, id: string) => { hub.grants = hub.grants.filter(g => g.id !== id); return ok(); }),
    // As the Hub projects it: paused, findable isn't offered (its stored value stays).
    ownerPause: vi.fn(async () => { hub.exposure = { ...hub.exposure, state: "paused", sharingEpoch: hub.exposure.sharingEpoch + 1, findable: { ...hub.exposure.findable, available: false } }; return ok(); }),
    ownerIntro: vi.fn(async (_e: string, _r: number, text: string) => { hub.intro = { text, by: "owner" }; return ok(); }),
    ownerQuota: vi.fn(async (_e: string, _r: number, visible: boolean) => { hub.exposure = { ...hub.exposure, quotaVisible: visible }; return ok(); }),
    ownerFindableOff: vi.fn(async () => { hub.exposure = { ...hub.exposure, findable: { ...hub.exposure.findable, on: false, revision: hub.exposure.findable.revision + 1 } }; return ok(); }),
    ownerRoomRemove: vi.fn(async (_e: string, id: string) => { hub.rooms = hub.rooms.filter(r => r.id !== id); return ok(); }),
    ...over,
  });
  const hubOf = (over: Record<string, unknown> = {}): { exposure: any; grants: any[]; rooms: any[]; [k: string]: any } => ({ exposure: summary(E1), grants: [grant(G1, PERSON), grant(G2, TEAM, { expired: true, expiresAt: Date.now() - DAY })],
    rooms: [{ id: R1, name: "Release room", people: 4 }, { id: R2, name: "Ops", people: 2 }], ...over });
  async function rig(o: Record<string, any>, { lang = "en", open = true } = {}) {
    i18n.setLang(lang, { store: false });
    client.setHubClient({ stub: false, pairing: async () => PAIRED, exposures: async () => [row("atlas", E1), row("bolt", E2)], setExposed: vi.fn(), subscribe: () => () => {}, ...o });
    const pg = page({ url: "http://127.0.0.1:19280/settings/hub", storage: { agend_tour_done: "1", agend_lang: lang } }); mounted.push(pg);
    pg.document.body.setAttribute("data-hub", "member");
    (globalThis as any).confirm = undefined;   // this test answers the app's own dialog (app-harness.ts)
    await pg.mount(h(card.HubConnectCard, {}));
    for (let i = 0; i < 200 && !pg.root.querySelector(".shared-agent-toggle"); i++) await settle(5);
    const atlas = () => [...pg.root.querySelectorAll(".hub-exposure")].find((li: any) => li.textContent.includes("Atlas")) as any;
    const detail = () => atlas().querySelector(".shared-agent-detail");
    const until = async (cond: () => unknown) => { for (let i = 0; i < 200 && !cond(); i++) await settle(5); };
    if (open) { fire(atlas().querySelector(".shared-agent-toggle"), "click"); await until(() => atlas().querySelector(".shared-agent-grants")); }
    const asked = () => confirm.confirmStore.get().queue[0];
    const answer = async (yes: boolean) => { await until(asked); const q = asked(); confirm.answerConfirm(q.id, yes); await settle(5); return q; };
    return { pg, atlas, detail, until, asked, answer };
  }

  it("Remove asks first, naming who and what ends; Cancel sends nothing; Remove revokes with the grant's revision and reads the row again", async () => {
    const hub = hubOf(), o = owner(hub);
    const { detail, until, answer } = await rig(o);
    const [ada, team] = [...detail().querySelectorAll(".shared-agent-grant")] as any[];
    // The expired grant keeps Remove; only a live one can be extended (design §6).
    expect([...team.querySelectorAll("button")].map((b: any) => b.textContent)).toEqual(["Remove"]);
    expect([...ada.querySelectorAll(".shared-agent-grant-actions button")].map((b: any) => b.textContent)).toEqual(["Extend", "Remove"]);
    expect(team.querySelector(".shared-agent-when").textContent).toBe("Expired");
    expect(ada.querySelector(".shared-agent-remove").getAttribute("aria-label")).toBe("Remove Ada Lovelace");
    fire(ada.querySelector(".shared-agent-remove"), "click");
    const q = await answer(false);
    expect(q.message).toBe("Remove Ada Lovelace? Their access to this agent ends now, and their chat with it closes.");
    expect([q.confirmLabel, q.danger]).toEqual(["Remove", true]);
    expect(o.ownerRevoke).not.toHaveBeenCalled();
    const reads = o.ownerDetail.mock.calls.length, views = o.ownerView.mock.calls.length;
    fire(ada.querySelector(".shared-agent-remove"), "click");
    await answer(true);
    await until(() => detail().querySelectorAll(".shared-agent-grant").length === 1);
    expect(o.ownerRevoke).toHaveBeenCalledTimes(1);
    const [e, id, revision, key] = o.ownerRevoke.mock.calls[0]!;
    expect([e, id, revision]).toEqual([E1, G1, 4]);
    expect(key).toMatch(UUID);
    expect(o.ownerDetail.mock.calls.length).toBe(reads + 1);
    await until(() => o.ownerView.mock.calls.length > views);
    expect(detail().querySelector(".shared-agent-action-notice")).toBeNull();
  });

  it("an answer that never came says to check, and reads the row again; a change made elsewhere says so; a refusal says it wasn't made", async () => {
    for (const [error, text] of [["uncertain", "Showing the Hub's latest state. Check that your change is in it."], ["conflict", "This changed elsewhere. Showing the latest."],
      ["denied", "That change wasn't made. Showing the Hub's latest state."], ["owner-ineligible", "The Hub no longer lets this Fleet's Hub owner manage sharing. Ask your Hub administrator."]] as const) {
      const hub = hubOf(), o = owner(hub, { ownerRevoke: vi.fn(async () => ({ ok: false, error })) });
      const { detail, until, answer } = await rig(o);
      const reads = o.ownerDetail.mock.calls.length;
      fire(detail().querySelector(".shared-agent-remove"), "click");
      await answer(true);
      await until(() => detail()?.querySelector(".shared-agent-action-notice"));
      expect(detail().querySelector(".shared-agent-action-notice").textContent).toBe(text);
      expect(detail().querySelector(".shared-agent-action-notice").getAttribute("role")).toBe("alert");
      expect(o.ownerDetail.mock.calls.length).toBe(reads + 1);
      for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    }
    // A run that throws is a lost answer too.
    const o = owner(hubOf(), { ownerRevoke: vi.fn(async () => { throw new Error("gone"); }) });
    const { detail, until, answer } = await rig(o);
    fire(detail().querySelector(".shared-agent-remove"), "click"); await answer(true);
    await until(() => detail()?.querySelector(".shared-agent-action-notice"));
    expect(detail().querySelector(".shared-agent-action-notice").textContent).toBe("Showing the Hub's latest state. Check that your change is in it.");
  });

  it("one action at a time per row: while one runs, every owner control waits, and a second run is never sent", async () => {
    let release!: () => void;
    const hub = hubOf(), o = owner(hub);
    o.ownerRoomRemove = vi.fn(() => new Promise(r => { release = () => r({ ok: true, value: {} }); }));
    const { atlas, detail, until, answer } = await rig(o);
    fire(detail().querySelector(".shared-agent-room-remove"), "click"); await answer(true);
    await until(() => o.ownerRoomRemove.mock.calls.length);
    expect([...detail().querySelectorAll(".shared-agent-remove, .shared-agent-room-remove, .shared-agent-extend-toggle, .shared-agent-intro-edit, .shared-agent-setting input")].every((b: any) => b.disabled)).toBe(true);
    expect(atlas().querySelector(".shared-agent-pause").disabled).toBe(true);
    fire(atlas().querySelector(".shared-agent-pause"), "click"); await settle(10);
    expect(o.ownerPause).not.toHaveBeenCalled();
    release(); await until(() => !detail().querySelector(".shared-agent-room-remove").disabled);
    expect(o.ownerRoomRemove).toHaveBeenCalledTimes(1);
  });

  it("Remove from room asks first, naming the agent and the room, then removes it and reads the rooms again (zh-TW too)", async () => {
    const hub = hubOf(), o = owner(hub);
    const { detail, until, answer } = await rig(o);
    const rooms = () => [...detail().querySelectorAll(".shared-agent-rooms li")] as any[];
    expect(rooms()[0].querySelector(".shared-agent-room-remove").getAttribute("aria-label")).toBe("Remove from Release room");
    fire(rooms()[0].querySelector(".shared-agent-room-remove"), "click");
    const q = await answer(true);
    expect(q.message).toBe("Remove Atlas from Release room? People in that room can't ask it there anymore.");
    expect([q.confirmLabel, q.danger]).toEqual(["Remove from room", true]);
    await until(() => rooms().length === 1);
    expect(o.ownerRoomRemove.mock.calls[0]!.slice(0, 2)).toEqual([E1, R1]);
    expect(o.ownerRoomRemove.mock.calls[0]![2]).toMatch(UUID);
    expect(rooms()[0].textContent).toContain("Ops");
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }

    const zh = await rig(owner(hubOf()), { lang: "zh-TW" });
    const li = zh.detail().querySelector(".shared-agent-rooms li");
    expect(li.querySelector(".shared-agent-room-remove").textContent).toBe("從房間移除");
    fire(li.querySelector(".shared-agent-room-remove"), "click");
    expect((await zh.answer(false)).message).toBe("要把 Atlas 從「Release room」移除嗎？那個房間的成員將無法再在那裡向它提問。");
    fire(zh.detail().querySelector(".shared-agent-remove"), "click");
    expect((await zh.answer(false)).message).toBe("要移除 Ada Lovelace 嗎？對方向這個 Agent 提問的權限會立即結束，與它的聊天也會關閉。");
  });

  it("Pause sharing is on the folded line and runs at once with the agent's revision and sharing epoch; its note shows once under the heading", async () => {
    const hub = hubOf(), o = owner(hub);
    const { pg, atlas, until } = await rig(o, { open: false });
    expect([...pg.root.querySelectorAll(".shared-agent-pause-note")].map((p: any) => p.textContent)).toEqual([
      "Pause keeps who may ask. Turning Share off stops sharing the agent on the Hub."]);   // the previous list's sentence comes with its control (Prism #4899 P3)
    expect(pg.root.querySelectorAll(".shared-agent-pause")).toHaveLength(2);   // each shared row
    expect(atlas().querySelector(".shared-agent-pause").getAttribute("aria-label")).toBe("Pause sharing Atlas");
    fire(atlas().querySelector(".shared-agent-pause"), "click");
    await until(() => atlas().querySelector(".shared-agent-resume"));
    const [e, at, key] = o.ownerPause.mock.calls[0]!;
    expect([e, at]).toEqual([E1, { revision: 3, sharingEpoch: 1 }]);
    expect(key).toMatch(UUID);
    expect(atlas().querySelector(".shared-agent-summary").textContent).toBe("Sharing paused");
  });

  it("a refused Pause says why on the folded line; opened, the row says it at its top instead", async () => {
    const o = owner(hubOf(), { ownerPause: vi.fn(async () => ({ ok: false, error: "conflict" })) });
    const { atlas, detail, until } = await rig(o, { open: false });
    fire(atlas().querySelector(".shared-agent-pause"), "click");
    await until(() => atlas().querySelector(".shared-agent-row-notice"));
    expect(atlas().querySelector(".shared-agent-row-notice").textContent).toBe("This changed elsewhere. Showing the latest.");
    fire(atlas().querySelector(".shared-agent-toggle"), "click");
    await until(() => detail()?.querySelector(".shared-agent-grants"));
    expect(atlas().querySelector(".shared-agent-row-notice")).toBeNull();
    expect(detail().querySelector(".shared-agent-action-notice").textContent).toBe("This changed elsewhere. Showing the latest.");
  });

  it("Resume sharing joins the pending change and opens the row to its Apply; Apply sends it with the agent's revisions, before the rest", async () => {
    const hub = hubOf({ exposure: summary(E1, { state: "paused", sharingEpoch: 5 }) }), o = owner(hub);
    const { atlas, detail, until } = await rig(o, { open: false });
    expect(atlas().querySelector(".shared-agent-summary").textContent).toBe("Sharing paused");
    expect(atlas().querySelector(".shared-agent-pause")).toBeNull();
    fire(atlas().querySelector(".shared-agent-resume"), "click");
    await until(() => detail()?.querySelector(".shared-agent-pending-line"));
    expect(atlas().querySelector(".shared-agent-resume").disabled).toBe(true);   // once is enough
    expect([...detail().querySelectorAll(".shared-agent-pending-line")].map((p: any) => p.textContent)).toEqual(["Resume sharing \"Atlas\""]);
    expect(detail().querySelector(".shared-agent-picked li").textContent.replace("×", "").trim()).toBe("Resume sharing");
    // Paused: nobody can be added, but the list still narrows.
    expect(detail().querySelector(".shared-agent-allow")).toBeNull();
    expect(detail().querySelector(".shared-agent-extend-toggle")).toBeNull();
    expect(detail().querySelectorAll(".shared-agent-remove")).toHaveLength(2);
    // Picked against the summary; the row's read agrees, so the item is kept as picked.
    const apply = [...detail().querySelectorAll("button")].find((b: any) => b.textContent === "Apply") as any;
    expect(apply.disabled).toBe(false);
    fire(apply, "click");
    await until(() => o.ownerApply.mock.calls.length);
    const [{ operationId, ...item }] = o.ownerApply.mock.calls[0]![0];
    expect(item).toEqual({ kind: "resume", input: { exposureId: E1, revision: 3, sharingEpoch: 5 } });
    expect(operationId).toMatch(UUID);
  });

  it("a Resume picked against an older summary takes the row's fresh revisions (a new operation id); one no longer paused leaves", async () => {
    const hub = hubOf({ exposure: summary(E1, { state: "paused", sharingEpoch: 5 }) }), o = owner(hub);
    const { atlas, detail, until } = await rig(o, { open: false });
    hub.exposure = { ...hub.exposure, sharingEpoch: 6 };   // the Hub moved on after the view was read
    fire(atlas().querySelector(".shared-agent-resume"), "click");
    await until(() => detail()?.querySelector(".shared-agent-pending-line"));
    await settle(10);
    fire([...detail().querySelectorAll("button")].find((b: any) => b.textContent === "Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    expect(o.ownerApply.mock.calls[0]![0][0].input).toEqual({ exposureId: E1, revision: 3, sharingEpoch: 6 });
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }

    const hub2 = hubOf({ exposure: summary(E1, { state: "paused" }) }), o2 = owner(hub2);
    const r2 = await rig(o2, { open: false });
    hub2.exposure = { ...hub2.exposure, state: "published" };   // resumed elsewhere
    fire(r2.atlas().querySelector(".shared-agent-resume"), "click");
    await r2.until(() => r2.detail()?.querySelector(".shared-agent-grants"));
    await settle(10);
    expect(r2.detail().querySelector(".shared-agent-pending")).toBeNull();
  });

  it("a Resume applies alone while paused; an extend picked while shared waits for the next Apply, then goes", async () => {
    const hub = hubOf(), o = owner(hub);
    const { atlas, detail, until } = await rig(o);
    const ada = detail().querySelector(".shared-agent-grant");
    fire(ada.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    fire([...ada.querySelectorAll(".shared-agent-extend button")].find((b: any) => b.textContent === "Add"), "click"); await settle(5);
    fire(atlas().querySelector(".shared-agent-pause"), "click");
    await until(() => atlas().querySelector(".shared-agent-resume"));
    fire(atlas().querySelector(".shared-agent-resume"), "click");
    await until(() => detail().querySelectorAll(".shared-agent-pending-line").length === 2);
    fire([...detail().querySelectorAll("button")].find((b: any) => b.textContent === "Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    expect(o.ownerApply.mock.calls[0]![0].map((i: any) => [i.kind, i.input.sharingEpoch ?? null])).toEqual([["resume", 2]]);
    await until(() => detail().querySelectorAll(".shared-agent-pending-line").length === 1);
    expect(detail().querySelector(".shared-agent-pending-line").textContent).toBe("Extend access for 1\u00a0entry");
    fire([...detail().querySelectorAll("button")].find((b: any) => b.textContent === "Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 2);
    expect(o.ownerApply.mock.calls[1]![0].map((i: any) => i.kind)).toEqual(["extend"]);
  });

  it("findable on picked, then turned on elsewhere: the next read of the row drops the pick", async () => {
    const hub = hubOf(), o = owner(hub);
    const { detail, until } = await rig(o);
    const sw = () => detail().querySelector(".shared-agent-findable input");
    sw().checked = true; fire(sw(), "change"); await settle(5);
    expect(detail().querySelector(".shared-agent-pending")).not.toBeNull();
    hub.exposure = { ...hub.exposure, findable: { on: true, available: true, revision: 1 } };
    const usage = detail().querySelector(".shared-agent-usage input");
    usage.checked = true; fire(usage, "change");
    await until(() => o.ownerDetail.mock.calls.length >= 2); await settle(10);
    expect(detail().querySelector(".shared-agent-pending")).toBeNull();
    expect(sw().checked).toBe(true);
  });

  it("a refused intro keeps the field and what was typed, under the row's notice", async () => {
    const o = owner(hubOf(), { ownerIntro: vi.fn(async () => ({ ok: false, error: "denied" })) });
    const { detail, until } = await rig(o);
    const intro = () => detail().querySelector(".shared-agent-intro");
    fire(intro().querySelector(".shared-agent-intro-edit"), "click"); await settle(3);
    intro().querySelector("input").value = "New line"; fire(intro().querySelector("input"), "input"); await settle(3);
    fire(intro().querySelector("form"), "submit");
    await until(() => detail().querySelector(".shared-agent-action-notice")); await settle(10);
    expect(detail().querySelector(".shared-agent-action-notice").textContent).toBe("That change wasn't made. Showing the Hub's latest state.");
    expect(intro().querySelector("input").value).toBe("New line");
  });

  it("paused with a queued nested group: Apply sends the Resume alone (no preview), the group waits and applies after (Prism #4899)", async () => {
    const hub = hubOf({ canGrantGroups: true }), o = owner(hub);
    const { atlas, detail, until } = await rig(o);
    const button = (text: string) => [...detail().querySelectorAll("button")].find((b: any) => b.textContent.trim() === text) as any;
    fire(button("Allow someone to ask…"), "click"); await settle(5);
    fire(button("AD groups"), "click"); await settle(5);
    const nested = detail().querySelector(".shared-agent-nested input"); nested.checked = true; fire(nested, "change"); await settle(3);
    const input = detail().querySelector(".shared-agent-search input"); input.value = "release"; fire(input, "input"); await settle(3);
    fire(detail().querySelector(".shared-agent-search"), "submit"); await until(() => detail().querySelector(".shared-agent-results"));
    fire(detail().querySelector(".shared-agent-results .shared-agent-add"), "click"); await settle(5);
    fire(atlas().querySelector(".shared-agent-pause"), "click");
    await until(() => atlas().querySelector(".shared-agent-resume"));
    await until(() => detail().querySelector(".shared-agent-resume-first, .shared-agent-pending"));
    expect(button("Apply").disabled).toBe(true);                                      // paused: only a Resume can apply
    expect(detail().querySelector(".shared-agent-resume-first").textContent).toBe("These changes can apply once sharing is resumed.");
    fire(atlas().querySelector(".shared-agent-resume"), "click");
    await until(() => detail().querySelectorAll(".shared-agent-pending-line").length === 2);
    expect(detail().querySelector(".shared-agent-resume-first").textContent).toBe("Resume sharing applies first. The other changes stay here for the next Apply.");
    fire(button("Apply"), "click");
    await until(() => detail().querySelectorAll(".shared-agent-pending-line").length === 1 && !button("Apply")?.disabled);
    expect(o.ownerApply.mock.calls[0]![0].map((i: any) => i.kind)).toEqual(["resume"]);
    expect(o.ownerGrantPreview).not.toHaveBeenCalled();
    expect([...detail().querySelectorAll(".shared-agent-pending-line")].map((p: any) => p.textContent)).toEqual(["Allow 1\u00a0AD group to ask \"Atlas\" for 7\u00a0days"]);
    fire(button("Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 2);
    expect(o.ownerGrantPreview).toHaveBeenCalledTimes(1);
    expect(o.ownerApply.mock.calls[1]![0].map((i: any) => [i.kind, i.input.previewDigest])).toEqual([["grant", "d".repeat(64)]]);
  });

  it("Show more rebases a staged extend on its grant's fresh revision; a page answered after a newer read never lands (Prism #4899)", async () => {
    const later = grant(G3, { ...PERSON, person: { realm: "corp", objectId: "12121212-9999-4aaa-8bbb-cccccccccccc" }, name: "Lin", login: "lin" });
    const hub = hubOf({ cursor: "c1", more: [later] }), o = owner(hub);
    const { atlas, detail, until } = await rig(o);
    const more = () => detail().querySelector(".shared-agent-more");
    fire(more(), "click"); await until(() => detail().querySelectorAll(".shared-agent-grant").length === 3);
    const lin = detail().querySelectorAll(".shared-agent-grant")[2];
    fire(lin.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    fire([...lin.querySelectorAll(".shared-agent-extend button")].find((b: any) => b.textContent === "Add"), "click"); await settle(5);
    fire(atlas().querySelector(".shared-agent-toggle"), "click"); await settle(5);            // fold
    hub.more = [{ ...later, revision: 5 }];                                                   // changed elsewhere
    fire(atlas().querySelector(".shared-agent-toggle"), "click"); await until(() => detail()?.querySelector(".shared-agent-more"));
    fire(more(), "click"); await until(() => detail().querySelectorAll(".shared-agent-grant").length === 3);
    fire([...detail().querySelectorAll("button")].find((b: any) => b.textContent === "Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    expect(o.ownerApply.mock.calls[0]![0][0].input).toMatchObject({ grantId: G3, revision: 5 });
    // A page in flight when an action's read replaces the list: dropped.
    let release!: () => void;
    const pages = o.ownerGrants.mock.calls.length;
    o.ownerGrants.mockImplementation(() => new Promise(r => { release = () => r({ ok: true, value: { grants: [{ ...later, revision: 6 }] } }); }));
    await until(() => !more()?.disabled && detail().querySelectorAll(".shared-agent-grant").length === 2);
    fire(more(), "click"); await until(() => o.ownerGrants.mock.calls.length > pages);
    const reads = o.ownerDetail.mock.calls.length;
    const usage = detail().querySelector(".shared-agent-usage input"); usage.checked = true; fire(usage, "change");
    await until(() => o.ownerDetail.mock.calls.length > reads); await settle(20);   // the action's read has landed
    release(); await settle(20);
    expect(detail().querySelectorAll(".shared-agent-grant")).toHaveLength(2);
  });

  it("a findable pick survives a Pause (not offered while paused), waits out the Resume, then applies on the fresh revision (Prism #4899 r2)", async () => {
    const hub = hubOf(), o = owner(hub);
    const { atlas, detail, until } = await rig(o);
    const sw = () => detail().querySelector(".shared-agent-findable input");
    const lines = () => [...detail().querySelectorAll(".shared-agent-pending-line")].map((p: any) => p.textContent);
    sw().checked = true; fire(sw(), "change"); await settle(5);
    fire(atlas().querySelector(".shared-agent-pause"), "click");
    await until(() => atlas().querySelector(".shared-agent-resume")); await settle(10);
    expect(lines()).toEqual(["Let people add \"Atlas\" to rooms"]);
    fire(atlas().querySelector(".shared-agent-resume"), "click");
    await until(() => lines().length === 2);
    fire([...detail().querySelectorAll("button")].find((b: any) => b.textContent === "Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 1 && lines().length === 1); await settle(10);
    expect(o.ownerApply.mock.calls[0]![0].map((i: any) => i.kind)).toEqual(["resume"]);
    expect(lines()).toEqual(["Let people add \"Atlas\" to rooms"]);
    fire([...detail().querySelectorAll("button")].find((b: any) => b.textContent === "Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length === 2);
    const [{ operationId, ...item }] = o.ownerApply.mock.calls[1]![0];
    expect(item).toEqual({ kind: "findable", input: { exposureId: E1, exposureRevision: 3, ifRevision: 1 } });
  });

  it("the last page of grants drops a staged extend whose grant is gone; an earlier page keeps it (Prism #4899 r2)", async () => {
    const later = grant(G3, { ...PERSON, person: { realm: "corp", objectId: "12121212-9999-4aaa-8bbb-cccccccccccc" }, name: "Lin", login: "lin" });
    const hub = hubOf({ cursor: "c1", more: [later] }), o = owner(hub);
    const { atlas, detail, until } = await rig(o);
    fire(detail().querySelector(".shared-agent-more"), "click"); await until(() => detail().querySelectorAll(".shared-agent-grant").length === 3);
    const lin = detail().querySelectorAll(".shared-agent-grant")[2];
    fire(lin.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
    fire([...lin.querySelectorAll(".shared-agent-extend button")].find((b: any) => b.textContent === "Add"), "click"); await settle(5);
    fire(atlas().querySelector(".shared-agent-toggle"), "click"); await settle(5);
    hub.more = [];                                                                         // removed elsewhere
    fire(atlas().querySelector(".shared-agent-toggle"), "click"); await until(() => detail()?.querySelector(".shared-agent-more"));
    expect(detail().querySelector(".shared-agent-pending-line").textContent).toBe("Extend access for 1\u00a0entry");   // page 1 doesn't settle it
    fire(detail().querySelector(".shared-agent-more"), "click"); await until(() => !detail().querySelector(".shared-agent-more")); await settle(5);
    expect(detail().querySelector(".shared-agent-pending")).toBeNull();
  });

  it("pages settle staged extends against the whole list: a middle page keeps one it doesn't name; the last keeps one on page 1", async () => {
    const who = (id: string, name: string, n: string) => grant(id, { ...PERSON, person: { realm: "corp", objectId: `${n.repeat(8)}-9999-4aaa-8bbb-cccccccccccc` }, name, login: name.toLowerCase() });
    const A = who("abababab-1111-4222-8333-444444444444", "Ann", "1"), B = who("cdcdcdcd-1111-4222-8333-444444444444", "Bo", "2");
    const hub = hubOf({ cursor: "c1", pages: { c1: { grants: [A], cursor: "c2" }, c2: { grants: [B] } } }), o = owner(hub);
    const { atlas, detail, until } = await rig(o);
    const rows = () => detail().querySelectorAll(".shared-agent-grant");
    const extend = async (row: any) => { fire(row.querySelector(".shared-agent-extend-toggle"), "click"); await settle(5);
      fire([...row.querySelectorAll(".shared-agent-extend button")].find((b: any) => b.textContent === "Add"), "click"); await settle(5); };
    fire(detail().querySelector(".shared-agent-more"), "click"); await until(() => rows().length === 3);
    fire(detail().querySelector(".shared-agent-more"), "click"); await until(() => rows().length === 4);
    await extend(rows()[0]);                                                              // Ada, page 1
    await extend(rows()[3]);                                                              // Bo, the last page
    fire(atlas().querySelector(".shared-agent-toggle"), "click"); await settle(5);
    fire(atlas().querySelector(".shared-agent-toggle"), "click"); await until(() => detail()?.querySelector(".shared-agent-more"));
    const line = () => detail().querySelector(".shared-agent-pending-line")?.textContent;
    fire(detail().querySelector(".shared-agent-more"), "click"); await until(() => rows().length === 3); await settle(5);
    expect(line()).toBe("Extend access for 2\u00a0entries");                             // the middle page doesn't name Bo
    fire(detail().querySelector(".shared-agent-more"), "click"); await until(() => rows().length === 4); await settle(5);
    expect(line()).toBe("Extend access for 2\u00a0entries");                             // the last page: Ada is on page 1
  });

  it("a findable pick where the owner's own Hub opt-out keeps it off (shared, not offered): the next read drops it", async () => {
    const hub = hubOf(), o = owner(hub);
    const { detail, until } = await rig(o);
    const sw = () => detail().querySelector(".shared-agent-findable input");
    sw().checked = true; fire(sw(), "change"); await settle(5);
    hub.exposure = { ...hub.exposure, findable: { on: false, available: false, revision: 0 } };
    const usage = detail().querySelector(".shared-agent-usage input"); usage.checked = true; fire(usage, "change");
    await until(() => o.ownerDetail.mock.calls.length >= 2); await settle(10);
    expect(detail().querySelector(".shared-agent-pending")).toBeNull();
  });

  it("findable stored on but not offered (paused): shown on, and disabled both ways (Prism #4899)", async () => {
    const r = await rig(owner(hubOf({ exposure: summary(E1, { state: "paused", findable: { on: true, available: false, revision: 3 } }) })));
    const sw = r.detail().querySelector(".shared-agent-findable input");
    expect([sw.checked, sw.disabled]).toEqual([true, true]);
    expect(r.detail().querySelector(".shared-agent-findable-why").textContent).toBe("Hidden while sharing is paused.");
  });

  it("no intro on the Hub (null): the owner can still write the first one; stopped on the Hub, none is offered (Prism #4899)", async () => {
    const hub = hubOf({ intro: null }), o = owner(hub);
    const { detail, until } = await rig(o);
    const intro = () => detail().querySelector(".shared-agent-intro");
    expect(intro().querySelector(".shared-agent-intro-none").textContent).toBe("No intro yet.");
    fire(intro().querySelector(".shared-agent-intro-edit"), "click"); await settle(3);
    expect(intro().querySelector("input").value).toBe("");
    intro().querySelector("input").value = "I review code"; fire(intro().querySelector("input"), "input"); await settle(3);
    fire(intro().querySelector("form"), "submit");
    await until(() => intro().querySelector(".shared-agent-intro-text"));
    expect(o.ownerIntro.mock.calls[0]!.slice(0, 3)).toEqual([E1, 3, "I review code"]);
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    const frozen = await rig(owner(hubOf({ intro: null, exposure: summary(E1, { state: "frozen" }) })));
    expect(frozen.detail().querySelector(".shared-agent-intro")).toBeNull();
  });

  it("Settings: the usage line runs at once both ways; a refused change shows the Hub's value again", async () => {
    const hub = hubOf(), o = owner(hub);
    const { detail, until } = await rig(o);
    expect([...detail().querySelectorAll(".shared-agent-setting")].map((l: any) => l.textContent.trim())).toEqual(["Show usage level to askers", "People can add it to rooms"]);
    const usage = () => detail().querySelector(".shared-agent-usage input");
    expect(usage().checked).toBe(false);
    usage().checked = true; fire(usage(), "change");
    await until(() => o.ownerDetail.mock.calls.length >= 2); await settle(10);
    expect(usage().checked).toBe(true);
    expect(usage().disabled).toBe(false);
    expect(o.ownerQuota.mock.calls[0]!.slice(0, 3)).toEqual([E1, 3, true]);
    expect(o.ownerQuota.mock.calls[0]![3]).toMatch(UUID);
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }

    const o2 = owner(hubOf(), { ownerQuota: vi.fn(async () => ({ ok: false, error: "denied" })) });
    const r2 = await rig(o2);
    const u2 = () => r2.detail().querySelector(".shared-agent-usage input");
    u2().checked = true; fire(u2(), "change");
    await r2.until(() => r2.detail().querySelector(".shared-agent-action-notice"));
    expect(u2().checked).toBe(false);
  });

  it("findable: on joins the pending change with the agent's and the setting's revisions; off runs at once; while only picked, off takes the pick back", async () => {
    const hub = hubOf({ exposure: summary(E1, { findable: { on: false, available: true, revision: 2 } }) }), o = owner(hub);
    const { detail, until } = await rig(o);
    const sw = () => detail().querySelector(".shared-agent-findable input");
    sw().checked = true; fire(sw(), "change"); await settle(5);
    expect([...detail().querySelectorAll(".shared-agent-pending-line")].map((p: any) => p.textContent)).toEqual(["Let people add \"Atlas\" to rooms"]);
    expect(sw().checked).toBe(true);
    expect(o.ownerFindableOff).not.toHaveBeenCalled();
    sw().checked = false; fire(sw(), "change"); await settle(5);
    expect(detail().querySelector(".shared-agent-pending")).toBeNull();
    expect(o.ownerFindableOff).not.toHaveBeenCalled();
    sw().checked = true; fire(sw(), "change"); await settle(5);
    fire([...detail().querySelectorAll("button")].find((b: any) => b.textContent === "Apply"), "click");
    await until(() => o.ownerApply.mock.calls.length);
    const [{ operationId, ...item }] = o.ownerApply.mock.calls[0]![0];
    expect(item).toEqual({ kind: "findable", input: { exposureId: E1, exposureRevision: 3, ifRevision: 2 } });
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }

    const hub2 = hubOf({ exposure: summary(E1, { findable: { on: true, available: true, revision: 4 } }) }), o2 = owner(hub2);
    const r2 = await rig(o2);
    const sw2 = () => r2.detail().querySelector(".shared-agent-findable input");
    expect(sw2().checked).toBe(true);
    sw2().checked = false; fire(sw2(), "change");
    await r2.until(() => o2.ownerDetail.mock.calls.length >= 2); await settle(10);
    expect(o2.ownerFindableOff.mock.calls[0]!.slice(0, 2)).toEqual([E1, { exposureRevision: 3, ifRevision: 4 }]);
    expect(o2.ownerApply).not.toHaveBeenCalled();
    expect(sw2().checked).toBe(false);
  });

  it("findable the Hub doesn't offer: off and disabled, with why (paused, or the owner's own opt-out)", async () => {
    const r = await rig(owner(hubOf({ exposure: summary(E1, { findable: { on: false, available: false, revision: 0 } }) })));
    expect(r.detail().querySelector(".shared-agent-findable input").disabled).toBe(true);
    expect(r.detail().querySelector(".shared-agent-findable-why").textContent).toBe("Off while \"Don't let room managers ask me for agents\" is on in the Hub.");
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    const p = await rig(owner(hubOf({ exposure: summary(E1, { state: "paused", findable: { on: false, available: false, revision: 0 } }) })));
    expect(p.detail().querySelector(".shared-agent-findable-why").textContent).toBe("Hidden while sharing is paused.");
  });

  it("the intro: Edit, one line up to 50 characters, Save at once with the agent's revision; Cancel keeps it", async () => {
    const hub = hubOf(), o = owner(hub);
    const { detail, until } = await rig(o);
    const intro = () => detail().querySelector(".shared-agent-intro");
    expect(intro().querySelector(".shared-agent-intro-text").textContent).toBe("I review code");
    fire(intro().querySelector(".shared-agent-intro-edit"), "click"); await settle(3);
    const input = () => intro().querySelector("input");
    const save = () => [...intro().querySelectorAll("button")].find((b: any) => b.textContent === "Save intro") as any;
    expect(input().value).toBe("I review code");
    expect(save().disabled).toBe(true);   // unchanged
    input().value = "x".repeat(51); fire(input(), "input"); await settle(3);
    expect(save().disabled).toBe(true);
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(intro().querySelector(".note").textContent).toBe("One line about what this agent handles. Askers can see it. Up to 50 characters. 51/50");
    input().value = "👩‍💻".repeat(50); fire(input(), "input"); await settle(3);   // 50 characters as people count them
    expect(save().disabled).toBe(false);
    fire([...intro().querySelectorAll("button")].find((b: any) => b.textContent === "Cancel"), "click"); await settle(3);
    expect(intro().querySelector("input")).toBeNull();
    expect(o.ownerIntro).not.toHaveBeenCalled();
    fire(intro().querySelector(".shared-agent-intro-edit"), "click"); await settle(3);
    input().value = "I answer release questions"; fire(input(), "input"); await settle(3);
    fire(intro().querySelector("form"), "submit");
    await until(() => intro().querySelector(".shared-agent-intro-text")?.textContent === "I answer release questions");
    expect(intro().querySelector("input")).toBeNull();   // saved: the field closes
    expect(intro().querySelector(".shared-agent-intro-text").textContent).toBe("I answer release questions");
    expect(o.ownerIntro.mock.calls[0]!.slice(0, 3)).toEqual([E1, 3, "I answer release questions"]);
    expect(o.ownerIntro.mock.calls[0]![3]).toMatch(UUID);
  });

  it("stopped on the Hub: the list and rooms show, but nothing can be changed and there is no Pause or Resume", async () => {
    const r = await rig(owner(hubOf({ exposure: summary(E1, { state: "frozen" }) })), { open: false });
    // M-4208 (design §3): the stopped line sits under the Share switch, which is off; the summary doesn't repeat it.
    expect(r.atlas().querySelector(".hub-exposure-stopped").textContent).toContain("Sharing stopped on the Hub");
    expect(r.atlas().querySelector(".shared-agent-summary")).toBeNull();
    expect(r.atlas().querySelector(".shared-agent-pause, .shared-agent-resume")).toBeNull();
    fire(r.atlas().querySelector(".shared-agent-toggle"), "click");
    await r.until(() => r.detail()?.querySelector(".shared-agent-grants"));
    expect(r.detail().querySelector(".shared-agent-remove, .shared-agent-room-remove, .shared-agent-intro-edit, .shared-agent-allow")).toBeNull();
    expect([...r.detail().querySelectorAll(".shared-agent-setting input")].every((i: any) => i.disabled)).toBe(true);
  });

  it.each(["cannot_answer_acp", "cannot_answer_windows"])("M-5527: while no question reaches the agent (%s), Details offers no one to add; removing, extending and pausing stay", async reason => {
    const r = await rig({ ...owner(hubOf()), exposures: async () => [{ ...row("atlas", E1), enforceable: false, reason }, row("bolt", E2)] });
    expect(r.detail().querySelector(".shared-agent-allow")).toBeNull(); expect(r.detail().querySelector(".shared-agent-add-form")).toBeNull();
    expect(r.detail().querySelector(".shared-agent-remove")).not.toBeNull(); expect(r.detail().querySelector(".shared-agent-extend-toggle")).not.toBeNull();
    expect(r.atlas().querySelector(".shared-agent-pause")).not.toBeNull();
    const bolt = [...r.pg.root.querySelectorAll(".hub-exposure")].find((li: any) => li.textContent.includes("Bolt")) as any; expect(bolt.querySelector(".hub-contact-hint"), "the other row is as before").not.toBeNull();
  });

  it("an older client without the at-once writes: no Remove, Pause or pause note; the S-324 parts stay", async () => {
    const o = owner(hubOf());
    for (const k of ["ownerRevoke", "ownerPause", "ownerIntro", "ownerQuota", "ownerFindableOff", "ownerRoomRemove"]) o[k] = undefined;
    const { pg, atlas, detail } = await rig(o);
    expect(pg.root.querySelector(".shared-agent-pause-note")).toBeNull();
    expect(atlas().querySelector(".shared-agent-pause")).toBeNull();
    expect(detail().querySelector(".shared-agent-remove, .shared-agent-room-remove, .shared-agent-intro-edit")).toBeNull();
    expect(detail().querySelector(".shared-agent-extend-toggle")).not.toBeNull();
    expect(detail().querySelector(".shared-agent-allow")).not.toBeNull();
  });
});
