/**
 * M-4169: switching Hub rooms drew a provisional frame, then the room's own. HubRoomPage loaded the members panel module
 * on every mount and showed the rail only once that module and the room's read were both in, so the first frames had no
 * rail (the chat full width), no members button, and a box without the room's hints (the list's row was not given to it);
 * the read then brought the rail back and every column moved. Closing the rail lasted one room: the next opened it again.
 * Now a room switch draws the final frame at once, and nothing of an earlier visit:
 * - the rail's place from the first render (a skeleton in it until this visit's read), the members button and ⋯ in the
 *   header and the box in its full shape (Attach's place, the hint row), all held until that read;
 * - the members, the purpose card, the box's words and its files from this visit's read only — a room closed or refused
 *   meanwhile never shows an open box or an old read;
 * - the rail hidden stays hidden on the next room (this device's choice, the one-to-one chat's context rail's key).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";
import { MiniEvent } from "./helpers/mini-dom.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(fn(), "waited for").toBeTruthy(); };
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

/**
 * A desk (the rail's width) on the weekly room. A room's read (GET /hub/v1/rooms/<id>) is answered when asked, then waits
 * while its room is `held` (an answer computed before a change, landing after it); `refuse` answers it 403; `patch` edits
 * an answer's body (the fixture sends no `features`: the Hub's file capability is added where a case needs it).
 */
async function desk({ patch, url = "/ui/hub?room=room-weekly" }: { patch?: (path: string, body: any) => void; url?: string } = {}) {
  const fx = createHubRoomsFixture({ csrf: `csrf-${++signIns}` });   // each case its own sign-in: the page's reads are not shared
  const held = new Map<string, Array<() => void>>(), refused = new Set<string>(), failing = new Set<string>(), calls: string[] = [];
  const hold = (id: string) => { held.set(id, []); };
  const release = (id: string) => { const waiting = held.get(id) || []; held.delete(id); for (const go of waiting) go(); };
  /** The oldest held read of the room alone; the room stays held. */
  const releaseOne = (id: string) => { held.get(id)?.shift()?.(); };
  const refuse = (id: string) => { refused.add(id); };
  /** The room's read fails (503) until `heal`. */
  const fail = (id: string) => { failing.add(id); }, heal = (id: string) => { failing.delete(id); };
  g.fetch = async (input: string, init?: any) => {
    const method = init?.method || "GET", path = new URL(String(input), "http://127.0.0.1:19280").pathname;
    calls.push(`${method} ${path}`);
    const id = path.match(/^\/hub\/v1\/rooms\/([^/]+)$/)?.[1];
    let res: any = id && method === "GET" && refused.has(id)
      ? { ok: false, status: 403, headers: { get: () => null }, json: async () => ({ code: "denied" }) }
      : id && method === "GET" && failing.has(id) ? { ok: false, status: 503, headers: { get: () => null }, json: async () => ({ code: "unavailable" }) }
      : await fx.fetch(input, init);
    if (patch && res.ok) { const body = await res.json(); patch(path, body); const bytes = JSON.stringify(body); res = { ...res, json: async () => JSON.parse(bytes) }; }
    if (id && method === "GET" && held.has(id)) await new Promise<void>((go) => held.get(id)!.push(go));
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
  return { pg, fx, hold, release, releaseOne, refuse, fail, heal, calls };
}
/** The Hub's file store, as a group room's read says it (every group room) and as a one-to-one chat's own row says it. */
let signIns = 0;
const FILES = ["attachments-v1"];
const groupsTakeFiles = (path: string, body: any) => { if (/^\/hub\/v1\/rooms\/[^/]+$/.test(path) && body?.room?.kind === "group") body.room.features = FILES; };
const $ = (pg: AppPage, sel: string) => pg.root.querySelector(sel) as any;
const roomPage = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"]`);
const members = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] > .u-rail .hub-room-members`);
const placeholder = (pg: AppPage, id: string) => String($(pg, `.hub-room-page[data-room="${id}"] #msgIn`)?.getAttribute("aria-label") || "");
/** One render after the switch: what the person sees first. */
const go = async (path: string) => { router.navigate(path); await settle(0); };


const box = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] #msgIn`);
const held = (el: any) => el?.getAttribute?.("aria-disabled") === "true";
const off = (el: any) => !!el && (el.disabled === true || el.hasAttribute("disabled"));
const menuButton = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] .hub-room-menu > button`);
const card = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] .hub-room-card`);
const banner = (pg: AppPage, id: string) => $(pg, `.hub-room-page[data-room="${id}"] .hub-dock .hub-banner`);
/** The room's frame while its read is out: every place kept, nothing of the room's own but what the list's row says. */
function expectHeldFrame(pg: AppPage, id: string) {
  expect(roomPage(pg, id).classList.contains("with-rail"), "the chat keeps the rail's column").toBe(true);
  expect($(pg, `.hub-room-page[data-room="${id}"] > .u-rail .skeleton`), "a skeleton in the rail").toBeTruthy();
  expect(members(pg, id), "no members before this visit's read").toBeNull();
  expect(off($(pg, `.hub-room-page[data-room="${id}"] .hub-room-rail-toggle`)), "the members button, held").toBe(true);
  expect(off(menuButton(pg, id)), "⋯, held").toBe(true);
  expect(held(box(pg, id)), "the box, held").toBe(true);
  expect(placeholder(pg, id), "no words of the room's yet").toBe("");
  expect(off($(pg, `.hub-room-page[data-room="${id}"] #attachBtn`)), "Attach's place, held").toBe(true);
  expect(off($(pg, `.hub-room-page[data-room="${id}"] #sendBtn`))).toBe(true);
  expect($(pg, `.hub-room-page[data-room="${id}"] .hub-room-hint`), "the hint row").toBeTruthy();
  expect(card(pg, id), "no purpose card before the read").toBeNull();
}

describe("a Hub room switch draws the room's final frame at once (M-4169)", () => {
  it("first visit: every place at once, held, a skeleton in the rail; the read fills them", async () => {
    const { pg, hold, release } = await desk({ patch: groupsTakeFiles });
    await until(() => members(pg, "room-weekly"));
    hold("room-rd");
    await go("/ui/hub?room=room-rd");
    await until(() => roomPage(pg, "room-rd"));
    expectHeldFrame(pg, "room-rd");
    release("room-rd");
    await until(() => members(pg, "room-rd"));
    expect($(pg, '.hub-room-page[data-room="room-rd"] > .u-rail .skeleton')).toBeNull();
    expect(off($(pg, '.hub-room-page[data-room="room-rd"] .hub-room-rail-toggle'))).toBe(false);
    expect(off(menuButton(pg, "room-rd"))).toBe(false);
    expect(held(box(pg, "room-rd"))).toBe(false);
    expect(placeholder(pg, "room-rd")).toContain("專案例會");
    expect(off($(pg, '.hub-room-page[data-room="room-rd"] #attachBtn'))).toBe(false);
  });

  it("back to a room read before: the same held frame, nothing of the last visit's read", async () => {
    const { pg, hold, release } = await desk({ patch: (path, body) => { groupsTakeFiles(path, body); if (path === "/hub/v1/rooms/room-weekly" && body?.room) body.room.purpose = "Plan the week"; } });
    await until(() => members(pg, "room-weekly") && card(pg, "room-weekly"));
    await go("/ui/hub?room=room-rd");
    await until(() => members(pg, "room-rd"));
    hold("room-weekly");
    await go("/ui/hub?room=room-weekly");
    await until(() => roomPage(pg, "room-weekly"));
    expectHeldFrame(pg, "room-weekly");
    release("room-weekly");
    await until(() => members(pg, "room-weekly") && card(pg, "room-weekly"));
  });

  it("the purpose card is in the first frame from the list's row as it is now (its purpose, my own role); Edit held until the read", async () => {
    const rows = (path: string, body: any) => {
      if (path !== "/hub/v1/rooms") return;
      for (const r of body.rooms || []) {
        if (r.id === "room-rd") Object.assign(r, { purpose: "Ship the release", role: "member" });
        if (r.id === "room-weekly") Object.assign(r, { purpose: "", role: "manager" });
      }
    };
    const { pg, hold, release } = await desk({ patch: (path, body) => { rows(path, body); if (path === "/hub/v1/rooms/room-rd" && body?.room) body.room.purpose = "Ship the release"; } });
    const edit = (id: string) => $(pg, `.hub-room-page[data-room="${id}"] .hub-room-card-edit`);
    await until(() => members(pg, "room-weekly"));
    hold("room-rd");
    await go("/ui/hub?room=room-rd"); await until(() => roomPage(pg, "room-rd"));
    expect(String(card(pg, "room-rd")?.textContent), "a member: the purpose, no Edit").toContain("Ship the release");
    expect(edit("room-rd")).toBeNull();
    release("room-rd"); await until(() => members(pg, "room-rd"));
    expect(String(card(pg, "room-rd")?.textContent)).toContain("Ship the release");
    // A manager's room with no purpose: the card with Add a purpose, held until the read.
    hold("room-weekly");
    await go("/ui/hub?room=room-weekly"); await until(() => roomPage(pg, "room-weekly"));
    expect(card(pg, "room-weekly"), "a manager's card, from the row").toBeTruthy();
    expect(off(edit("room-weekly")), "Add a purpose, held").toBe(true);
    release("room-weekly"); await until(() => members(pg, "room-weekly"));
    expect(off(edit("room-weekly"))).toBe(false);
  });

  it("the rail hidden stays hidden on the next room (and on a reload: this device's choice)", async () => {
    const { pg } = await desk();
    await until(() => members(pg, "room-weekly"));
    const close = $(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail .u-rail-head button');
    close.click(); await settle(10);
    expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail')).toBeNull();
    expect(g.localStorage.getItem("agend_hub_context")).toBe("0");
    await go("/ui/hub?room=room-rd");
    await until(() => roomPage(pg, "room-rd"));
    await settle(20);
    expect($(pg, '.hub-room-page[data-room="room-rd"] > .u-rail'), "no rail on the next room").toBeNull();
    expect(roomPage(pg, "room-rd").classList.contains("with-rail")).toBe(false);
    // The members button brings it back, and that is kept too.
    $(pg, '.hub-room-page[data-room="room-rd"] .hub-room-rail-toggle').click(); await settle(10);
    await until(() => members(pg, "room-rd"));
    expect(g.localStorage.getItem("agend_hub_context")).toBe("1");
  });

  it("Leave is this visit's read's: ⋯ is held while it is out; after it, Leave goes with my id", async () => {
    const { pg, hold, release, calls } = await desk();
    await until(() => members(pg, "room-weekly"));
    await go("/ui/hub?room=room-rd");
    await until(() => members(pg, "room-rd"));
    hold("room-weekly");
    await go("/ui/hub?room=room-weekly");
    await until(() => roomPage(pg, "room-weekly"));
    expect(off(menuButton(pg, "room-weekly")), "⋯ held").toBe(true);
    menuButton(pg, "room-weekly").click(); await settle(10);
    expect(pg.root.querySelector("[role=menuitem]"), "nothing opens").toBeNull();
    release("room-weekly"); await until(() => members(pg, "room-weekly"));
    menuButton(pg, "room-weekly").click(); await settle(10);
    const leave = [...pg.root.querySelectorAll("[role=menuitem]")].find((b: any) => /Leave/.test(String(b.textContent))) as any;
    expect(leave).toBeTruthy();
    leave.click();
    await until(() => calls.some((c) => c.startsWith("DELETE")));
    expect(calls.filter((c) => c.startsWith("DELETE"))).toEqual(["DELETE /hub/v1/rooms/room-weekly/members/person-wang"]);
  });

  it("a one-to-one chat's Attach and words are its own read's: held until it answers (its list row says files; a group read said so too)", async () => {
    let reportFiles = true;
    const { pg, hold, release } = await desk({ patch: (path, body) => {
      groupsTakeFiles(path, body);
      if (path === "/hub/v1/rooms") for (const r of body.rooms || []) if (r.id === "room-report") r.features = FILES;
      if (path === "/hub/v1/rooms/room-report" && body?.room) body.room.features = reportFiles ? FILES : [];
    } });
    await until(() => members(pg, "room-weekly"));
    await until(() => $(pg, '.hub-room-page[data-room="room-weekly"] #attachBtn'));
    hold("room-helper");
    await go("/ui/hub?room=room-helper");
    await until(() => roomPage(pg, "room-helper")); await settle(5);
    expect(held(box(pg, "room-helper"))).toBe(true);
    expect(off($(pg, '.hub-room-page[data-room="room-helper"] #attachBtn')), "only its place, held").toBe(true);
    release("room-helper");                                                      // the Hub's reads go one at a time
    // Its own read says no files (its Fleet link no longer carries them), though its list row still does.
    reportFiles = false;
    hold("room-report");
    await go("/ui/hub?room=room-report");
    await until(() => roomPage(pg, "room-report")); await settle(5);
    expect(off($(pg, '.hub-room-page[data-room="room-report"] #attachBtn'))).toBe(true);
    release("room-report");
    await until(() => !held(box(pg, "room-report")));
    expect($(pg, '.hub-room-page[data-room="room-report"] #attachBtn'), "its read's: no files").toBeNull();
  });

  it("a room closed meanwhile never shows an open box: held while its read is out, then the closed notice", async () => {
    const { pg, fx, hold, release } = await desk();
    await until(() => members(pg, "room-weekly"));
    await go("/ui/hub?room=room-rd"); await until(() => members(pg, "room-rd"));
    await go("/ui/hub?room=room-weekly"); await until(() => members(pg, "room-weekly"));
    fx.rooms.find((r: any) => r.id === "room-rd")!.archived = true; await hubPanel.refreshRooms();
    hold("room-rd");
    await go("/ui/hub?room=room-rd"); await until(() => roomPage(pg, "room-rd")); await settle(5);
    expect(held(box(pg, "room-rd")), "not an open box").toBe(true);
    expect(off($(pg, '.hub-room-page[data-room="room-rd"] #sendBtn'))).toBe(true);
    release("room-rd");
    await until(() => banner(pg, "room-rd"));
    expect(box(pg, "room-rd"), "no box once the read says closed").toBeNull();
  });

  it("a group room's header takes the list's row as it is now (renamed meanwhile; read held)", async () => {
    const { pg, fx, hold } = await desk();
    await until(() => members(pg, "room-weekly"));
    await go("/ui/hub?room=room-rd"); await until(() => members(pg, "room-rd"));
    fx.rooms.find((r: any) => r.id === "room-weekly")!.name = "Weekly (renamed)"; await hubPanel.refreshRooms();
    hold("room-weekly");
    await go("/ui/hub?room=room-weekly"); await until(() => roomPage(pg, "room-weekly")); await settle(5);
    expect(String($(pg, '.hub-room-page[data-room="room-weekly"] .hub-chat-title strong')?.textContent)).toBe("Weekly (renamed)");
  });

  it("removed from a room after reading it: its members, purpose (the list's row has one too), settings and box go at once", async () => {
    const purpose = (path: string, body: any) => {
      if (path === "/hub/v1/rooms/room-weekly" && body?.room) body.room.purpose = "Plan the week";
      if (path === "/hub/v1/rooms") for (const r of body.rooms || []) if (r.id === "room-weekly") r.purpose = "Plan the week";
    };
    const { pg, fx } = await desk({ patch: purpose });
    await until(() => members(pg, "room-weekly") && card(pg, "room-weekly"));
    menuButton(pg, "room-weekly").click(); await settle(10);
    ([...pg.root.querySelectorAll("[role=menuitem]")].find((b: any) => /Room settings/.test(String(b.textContent))) as any).click();
    await until(() => pg.root.querySelector(".hub-room-settings"));
    fx.emit("room.changed", { roomId: "room-weekly", removed: true }); await settle(10);
    expect(members(pg, "room-weekly"), "no members").toBeNull();
    expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail'), "no rail").toBeNull();
    expect(card(pg, "room-weekly"), "no purpose, though the list's row has one").toBeNull();
    expect(pg.root.querySelector(".hub-room-settings"), "the settings dialog closes").toBeNull();
    expect(box(pg, "room-weekly"), "no box").toBeNull();
    expect(banner(pg, "room-weekly")).toBeTruthy();
  });

  it("a refused re-read after the room was read (a member change, or coming back to the page): none of the read stays", async () => {
    for (const how of ["member.changed", "visible"]) {
      const { pg, fx, refuse } = await desk({ patch: (path, body) => { if (path === "/hub/v1/rooms/room-weekly" && body?.room) body.room.purpose = "Plan the week"; } });
      await until(() => members(pg, "room-weekly") && card(pg, "room-weekly"));
      refuse("room-weekly");
      if (how === "member.changed") fx.emit("member.changed", { roomId: "room-weekly" });
      else { (pg.document as any).visibilityState = "visible"; pg.document.dispatchEvent(new MiniEvent("visibilitychange") as any); }
      await until(() => !members(pg, "room-weekly"));
      expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail'), `${how}: no rail`).toBeNull();
      expect(card(pg, "room-weekly"), `${how}: no purpose`).toBeNull();
      expect(box(pg, "room-weekly"), `${how}: no box`).toBeNull();
      expect(banner(pg, "room-weekly")).toBeTruthy();
      for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
      client.setHubClient(null);
    }
  });

  it("the room's read failing (503) while its messages are in keeps the frame held, with the retry; the retry fills it", async () => {
    const { pg, fail, heal } = await desk();
    await until(() => members(pg, "room-weekly"));
    fail("room-rd");
    await go("/ui/hub?room=room-rd");
    const retry = () => $(pg, '.hub-room-page[data-room="room-rd"] .hub-dock .error-state button');
    await until(retry);
    expect(held(box(pg, "room-rd")), "never an open box without the room's read").toBe(true);
    expect(off($(pg, '.hub-room-page[data-room="room-rd"] #sendBtn'))).toBe(true);
    expect(off(menuButton(pg, "room-rd"))).toBe(true);
    heal("room-rd");
    retry().click();
    await until(() => members(pg, "room-rd"));
    expect(held(box(pg, "room-rd"))).toBe(false);
    expect(retry()).toBeNull();
  });

  it("a refused read shows nothing of the room's but its list row: no members, purpose or rail, and no open box", async () => {
    const { pg, refuse } = await desk();
    await until(() => members(pg, "room-weekly"));
    await go("/ui/hub?room=room-rd");
    await until(() => members(pg, "room-rd"));
    refuse("room-weekly");
    await go("/ui/hub?room=room-weekly");
    await until(() => roomPage(pg, "room-weekly"));
    await settle(30);
    expect(members(pg, "room-weekly")).toBeNull();
    expect($(pg, '.hub-room-page[data-room="room-weekly"] > .u-rail'), "no rail for a refused room").toBeNull();
    expect(card(pg, "room-weekly")).toBeNull();
    expect(box(pg, "room-weekly"), "no box").toBeNull();
  });
});

describe("another sign-in on the same room (M-4169, Prism on #4841)", () => {
  it("a sign-in change keeps the room but not the last sign-in's read, nor a read it had in flight", async () => {
    const thread = await import("/ui/js/hub-room-thread.js") as any;
    const { pg, fx, hold, release, releaseOne, calls } = await desk({ url: "/ui/hub?view=new" });
    const listed = (await (await g.fetch("/hub/v1/rooms")).json()).rooms.find((r: any) => r.id === "room-weekly");
    const at = (scope: string) => h(thread.HubRoomPage, { roomId: "room-weekly", listed, Thread: () => null, client: client.hubClient(), scope });
    const box = pg.document.createElement("div"); pg.root.appendChild(box);
    const { render } = await import("/assets/app-html.js") as any;
    const reads = () => calls.filter((c) => c === "GET /hub/v1/rooms/room-weekly").length;
    const people = () => String(box.querySelector(".hub-chat-title")?.textContent).match(/(\d+) people/)?.[1];
    render(at("wang\ncsrf-1"), box);
    await until(() => box.querySelector(".u-rail .hub-room-members"));
    // The first sign-in's store reads the room again (a member changed) and that read is held: answered with 3 people.
    hold("room-weekly");
    const before = reads();
    fx.emit("member.changed", { roomId: "room-weekly" });
    await until(() => reads() === before + 1);
    // A fourth person joins; then another sign-in on the same room: its own store asks again (answered with 4).
    fx.rooms.find((r: any) => r.id === "room-weekly")!.members.push({ id: "person-lin", kind: "person", name: "林小華", role: "member", presence: "online" });
    void client.hubClient().signIn("lee", "pw-lee");
    render(at("lee\ncsrf-2"), box);
    await until(() => reads() === before + 2);
    expect(box.querySelector(".u-rail .hub-room-members"), "nothing read for the last sign-in").toBeNull();
    // The last sign-in's read lands first: nothing of it is shown.
    releaseOne("room-weekly"); await settle(30);
    expect(box.querySelector(".u-rail .hub-room-members"), "the old store's answer lands nowhere").toBeNull();
    expect(people(), "the list's row, not the old read").toBe("3");
    release("room-weekly");
    await until(() => people() === "4");                                          // the new sign-in's own read
    await until(() => box.querySelector(".u-rail .hub-room-members"));
    render(null, box);
  });
});

describe("a room's reads land in the order they were asked (M-4169, Prism on #4841)", () => {
  /** A client whose reads wait for the case: `answer(kind, value, "newest")` answers the newest such read still out. */
  function slowClient() {
    const asked: Array<{ kind: string; go: (v: any) => void }> = [], on: Record<string, (d: any) => void> = {};
    const wait = (kind: string) => new Promise((go) => asked.push({ kind, go }));
    const client = { room: () => wait("room"), roomMessages: () => wait("page"), subscribeRooms: (h: any) => { Object.assign(on, h); return () => {}; } };
    const answer = async (kind: string, value: any, which: "oldest" | "newest" = "oldest") => {
      await settle(5);
      const all = asked.map((x, i) => [x, i] as const).filter(([x]) => x.kind === kind);
      expect(all.length, `a ${kind} read is out`).toBeGreaterThan(0);
      const [x, i] = which === "oldest" ? all[0]! : all.at(-1)!;
      asked.splice(i, 1); x.go(value); await settle(5);
    };
    return { client, on, answer };
  }
  const read = (members: string[]) => ({ ok: true, room: { id: "r1", kind: "group", name: "Weekly" }, me: { id: "m-me", role: "member" }, members: members.map((id) => ({ id, kind: "person", name: id })) });
  const page = { ok: true, messages: [], more: false };
  const denied = { ok: false, status: 403, code: "denied" };
  async function loaded() {
    const thread = await import("/ui/js/hub-room-thread.js") as any;
    const c = slowClient(), store = thread.createRoomStore("r1", { client: c.client });
    await c.answer("room", read(["a"])); await c.answer("page", page);
    expect(store.detail()?.members?.map((m: any) => m.id)).toEqual(["a"]);
    // A full refresh (older), then a member change's read (newer): both room reads are out.
    void store.refresh();
    c.on["member.changed"]({ roomId: "r1" });
    await settle(5);
    return { ...c, store };
  }

  it("a full refresh's refusal landing after a newer read's success does not hide the room", async () => {
    const { store, answer } = await loaded();
    await answer("room", read(["a", "b"]), "newest");
    await answer("room", denied);                            // the refresh's, older
    await answer("page", page);
    expect(store.error(), "the newer read stands").toBeNull();
    expect(store.detail()?.members?.map((m: any) => m.id)).toEqual(["a", "b"]);
    store.stop();
  });

  it("a full refresh's success landing after a newer read's refusal does not clear it", async () => {
    const { store, answer } = await loaded();
    await answer("room", denied, "newest");
    expect(store.error()).toBe("denied");
    await answer("room", read(["a", "b"]));                  // the refresh's, older
    await answer("page", page);
    expect(store.error(), "the newer refusal stands").toBe("denied");
    store.stop();
  });

  it("a message page that fails never writes over the room read's refusal, nor clears it when it succeeds", async () => {
    const { store, answer } = await loaded();
    await answer("room", denied, "newest");
    await answer("room", denied);
    await answer("page", { ok: false, status: 503, code: "unavailable" });
    expect(store.error()).toBe("denied");
    void store.refresh(); await settle(5);
    await answer("room", denied); await answer("page", page);
    expect(store.error()).toBe("denied");
    store.stop();
  });
});
