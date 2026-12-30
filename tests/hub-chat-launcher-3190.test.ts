/**
 * M-3190 (Argon's chat-first review): 對話 opens the most recent room once per visit — replacing the history entry, so Back on it
 * doesn't loop into the room — and the launcher lists the agents the person can talk to: one row per shared agent (an agent they
 * already have a chat with is that chat's row, not a second one), the Hub assistant, and the other people's agents in their rooms
 * (never their own). On the real shell over the seam-1 fixture (tests/support/hub-rooms-fixture.ts).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";
import { fire } from "./helpers/mini-dom.js";

const g = globalThis as any;
let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const realES = g.EventSource;
const until = async (fn: () => unknown, n = 400) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0).reverse()) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; });

/** The Hub app at `path` on the fixture; `askable` answers the catalog; `myAgentIn`: the room whose members also list one of mine. */
/** `list`: reshapes the room list's answer (GET /hub/v1/rooms) — which rooms this person has, and when each last moved. */
async function hubAt(path: string, { askable = [] as any[], myAgentIn = "", catalogFails = 0, chatDenied = false as boolean | (() => boolean), canCreateRooms = true, list = null as null | ((rooms: any[]) => any[]) } = {}) {
  const fx = createHubRoomsFixture(chatDenied ? { features: ["rooms-v1", "group-policy-v1"] } : {}), realFetch = g.fetch;
  if (!canCreateRooms) await fx.fetch("/hub/v1/admin/rooms/creators", { method: "PUT", headers: { "x-agend-hub-csrf": fx.csrf }, body: JSON.stringify({ people: [], teams: [] }) });
  g.fetch = async (url: string, init?: any) => {
    const p = new URL(url, "http://127.0.0.1:19280").pathname;
    if (p === "/hub/v1/exposures" && catalogFails > 0) { catalogFails--; return { ok: false, status: 503, headers: { get: () => null }, json: async () => ({ code: "unreachable" }), text: async () => "" }; }
    if (p === "/hub/v1/exposures") return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ mine: [], askable: structuredClone(askable) }), text: async () => "" };
    if (chatDenied && p === "/hub/v1/me/welcome") return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({
      mode: "enabled", chat: (typeof chatDenied === "function" ? chatDenied() : chatDenied) ? { state: "deny", reason: "no-group" } : { state: "allow" }, connect: { state: "deny", reason: "no-group", fleets: [] }
    }) };
    const res = await fx.fetch(url, init);
    if (list && p === "/hub/v1/rooms" && (!init || !init.method || init.method === "GET")) {
      const body = await res.json();
      return { ...res, ok: true, status: 200, json: async () => ({ ...body, rooms: list(body.rooms) }) };
    }
    if (myAgentIn && p === `/hub/v1/rooms/${myAgentIn}` && (!init || !init.method || init.method === "GET")) {
      const body = await res.json();
      body.members = [...body.members, { kind: "agent", id: "exp-mine-1", name: "my-notes", owner: { name: FIXTURE_ME.name }, mine: true }];
      return { ...res, ok: true, status: 200, json: async () => body };
    }
    return res;
  };
  g.EventSource = fx.EventSource;
  const pg = page({ url: `http://127.0.0.1:19280${path}`, storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub"); mounted.push(pg);
  // What the router writes to the history (pushState: a new entry; replaceState: this one replaced).
  const writes: Array<[string, string]> = [];
  for (const kind of ["pushState", "replaceState"] as const) {
    const real = pg.window.history[kind].bind(pg.window.history);
    pg.window.history[kind] = (state: unknown, title: string, url: string) => { writes.push([kind, String(url)]); return real(state, title, url); };
  }
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
  return { pg, writes, restore: () => { g.fetch = realFetch; } };
}
const rows = (pg: AppPage) => [...pg.root.querySelectorAll(".hub-launch-row")].map((r: any) => [r.querySelector("strong").textContent, r.querySelector("small").textContent]);

describe("M-3190: 對話 opens the most recent room once, without a history entry to come back into", () => {
  it("the first visit replaces /ui/hub with the room (no new entry); 對話 again shows the launcher, not the room", async () => {
    const { pg, writes, restore } = await hubAt("/ui/hub");
    try {
      await until(() => pg.window.location.search.startsWith("?room="));
      const opened = pg.window.location.search;
      expect(writes.filter(([, url]) => url.includes("?room="))).toEqual([["replaceState", `/ui/hub${opened}`]]);
      router.navigate("/ui/hub"); await settle(30);
      await until(() => pg.root.querySelector(".hub-launch-title"));
      expect([pg.window.location.search, !!pg.root.querySelector(".hub-launch-title")]).toEqual(["", true]);
    } finally { restore(); }
  });
});

/**
 * M-3204: the room list as the real Hub sends it — a 1:1 chat has no preview text (src/hub/rooms/direct-view.ts), and the Hub
 * assistant's chat is made for everyone when the list is read, so an unused one is the newest thing there.
 */
const asTheHubSends = (rooms: any[]) => rooms.map((r) => r.kind === "direct" && !r.assistant ? { ...r, lastText: "", lastAuthor: "" }
  : r.assistant && !r.lastText ? { ...r, lastAt: Date.now() } : r);
const opensFirst = async (list: (rooms: any[]) => any[]) => {
  const { pg, writes, restore } = await hubAt("/ui/hub", { list: (rooms) => list(asTheHubSends(rooms)) });
  try {
    await until(() => pg.window.location.search.startsWith("?room=") || pg.root.querySelector(".hub-launch-title"));
    await settle(30);
    return { search: pg.window.location.search, launcher: !!pg.root.querySelector(".hub-launch-title"), writes: writes.filter(([, u]) => u.includes("?room=")) };
  } finally { restore(); }
};
const at = (rooms: any[], id: string, lastAt: number) => rooms.map((r) => (r.id === id ? { ...r, lastAt } : r));
const latest = (rooms: any[]) => Math.max(...rooms.filter((r) => !r.assistant).map((r) => r.lastAt));

it.each(["en", "zh-TW"])("the hidden assistant alone leaves the phone launcher available (%s)", async lang => {
  i18n.setLang(lang, {store: false});
  const { pg, restore } = await hubAt("/ui/hub", { list: rooms => rooms.filter(r => r.assistant).map(r => ({ ...r, hiddenFromList: true })) });
  try {
    await until(() => pg.root.querySelector('[data-launch="removed"]'));
    expect(pg.root.querySelector(".hub-home.is-launch")).toBeTruthy();
    expect(pg.root.querySelector('[data-launch="none-shared"]')).toBeNull();
    expect(pg.root.querySelector('[data-launch="removed"]')?.textContent).toContain(lang === "en" ? "New chat" : "新聊天");
    expect(rows(pg)).toHaveLength(1);
    const removed = pg.root.querySelector('[data-launch="removed"]')!;
    expect(removed.querySelector(".hub-launch-share")).toBeNull();
    const create = removed.querySelector("button")!;
    expect(create.textContent).toBe(i18n.t("hubChat.launchNewRoom"));
    fire(create, "click");
    await until(() => pg.document.querySelector('dialog.hub-room-new'));
    expect(pg.document.querySelector('dialog.hub-room-new')?.textContent).toContain(i18n.t("hubRoom.newRoomTitle"));
  } finally { restore(); }
});

it("keeps New chat open without offering actions the person cannot take", async () => {
  const { pg, restore } = await hubAt("/ui/hub", { canCreateRooms: false,
    list: rooms => rooms.filter(r => r.assistant).map(r => ({ ...r, hiddenFromList: true })),
  });
  try {
    await until(() => pg.root.querySelector('[data-launch="removed"]'));
    const removed = pg.root.querySelector('[data-launch="removed"]')!;
    expect(removed.querySelector(".hub-launch-share")).toBeNull();
    expect(removed.querySelector("button")).toBeNull();
  } finally { restore(); }
});

it.each(["direct", "assistant"])("restoring a %s chat waits for a post-write list snapshot", async kind => {
  const askable = [{ exposure: { id: "exp-hidden", displayName: "Hidden agent" }, grant: { id: "fresh" } }];
  const roomId = kind === "assistant" ? "room-assistant" : "room-helper";
  let restored = false;
  const { pg, restore } = await hubAt("/ui/hub?view=new", {
    askable: kind === "assistant" ? [] : askable,
    list: rooms => rooms.filter(r => r.id === roomId && (restored || r.assistant)).map(r => ({ ...r, hiddenFromList: !restored })),
  });
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const fetch = g.fetch;
  let reads = 0;
  try {
    await until(() => rows(pg).length === 1);
    g.fetch = async (url: string, init?: any) => {
      const path = new URL(url, "http://localhost").pathname;
      if (path === "/hub/v1/rooms" && (!init?.method || init.method === "GET")) {
        const response = await fetch(url, init), body = await response.json();
        if (++reads === 1) await barrier;
        return { ...response, json: async () => body };
      }
      if ((init?.method === "POST" && path === "/hub/v1/rooms") || (init?.method === "PATCH" && path.endsWith(roomId))) {
        restored = true;
        return { ok: true, status: 200, json: async () => ({ room: { id: roomId } }) };
      }
      return fetch(url, init);
    };
    const oldRead = hubPanel.refreshRooms();
    await until(() => reads === 1);
    fire(pg.root.querySelector(".hub-launch-row") as any, "click");
    await until(() => restored);
    expect(restored).toBe(true);
    release();
    await oldRead;
    await until(() => pg.root.querySelector(".hub-room-page"));
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(pg.root.querySelector(`[data-room="${roomId}"]`)).toBeTruthy();
    expect(pg.root.querySelector(".hub-room-page")).toBeTruthy();
  } finally { release(); g.fetch = fetch; restore(); }
});

describe("M-3204: 對話 opens the most recent room or 1:1 chat by when it last moved, not by its preview text", () => {
  it("a member with only 1:1 chats gets the most recent one (the unused Hub assistant chat is not one)", async () => {
    const got = await opensFirst((rooms) => rooms.filter((r) => r.kind === "direct"));
    expect(got).toEqual({ search: "?room=room-helper", launcher: false, writes: [["replaceState", "/ui/hub?room=room-helper"]] });
  });
  it("with rooms and 1:1 chats, the newest of either opens", async () => {
    expect((await opensFirst((rooms) => at(rooms, "room-report", latest(rooms) + 60_000))).search).toBe("?room=room-report");
    expect((await opensFirst((rooms) => at(rooms, "room-weekly", latest(rooms) + 60_000))).search).toBe("?room=room-weekly");
  });
  it("only an unused Hub assistant chat: the launcher, not the assistant", async () => {
    const got = await opensFirst((rooms) => rooms.filter((r) => r.assistant));
    expect([got.search, got.launcher, got.writes]).toEqual(["", true, []]);
  });
  it("a Hub assistant chat that was used counts like any other chat", async () => {
    const got = await opensFirst((rooms) => rooms.filter((r) => r.assistant).map((r) => ({ ...r, lastText: "幫我整理今天的待辦", lastAt: Date.now() })));
    expect(got.search).toBe("?room=room-assistant");
  });
});

describe("M-3190: the launcher's rows", () => {
  it("the agents in my rooms are the other people's — never my own agent there", async () => {
    const { pg, restore } = await hubAt("/ui/hub?view=new", { myAgentIn: "room-weekly" });
    try {
      await until(() => rows(pg).some(([, sub]) => sub === "In #每週主管會議"));
      const inWeekly = rows(pg).filter(([, sub]) => sub === "In #每週主管會議").map(([name]) => name);
      expect(inWeekly).toContain("spec-writer");
      expect(rows(pg).map(([name]) => name)).not.toContain("my-notes");
    } finally { restore(); }
  });
  it("an agent shared with me that I already have a chat with is that chat's row — not a second row; one I haven't asked is its own row", async () => {
    const askable = [
      { exposure: { id: "exp-01", displayName: "project-helper", revision: 1 }, grant: { id: "g-01", expiresAt: 2_000_000_000_000 }, ownerName: "林小華" },   // room-helper's agent
      { exposure: { id: "exp-77", displayName: "fresh-agent", revision: 1 }, grant: { id: "g-77", expiresAt: 2_000_000_000_000 }, ownerName: "吳小安" },
    ];
    const { pg, restore } = await hubAt("/ui/hub?view=new", { askable });
    try {
      await until(() => rows(pg).some(([name]) => name === "fresh-agent"));
      const owned = rows(pg).filter(([, sub]) => sub.startsWith("Owner: "));
      expect(owned.filter(([name]) => name === "project-helper")).toHaveLength(1);
      expect(owned.filter(([name]) => name === "fresh-agent")).toEqual([["fresh-agent", "Owner: 吳小安"]]);
      // The chat's row opens that chat (its own address); the new one asks the Hub to open a chat.
      const helper = [...pg.root.querySelectorAll(".hub-launch-row")].find((r: any) => r.querySelector("strong").textContent === "project-helper") as any;
      expect(helper.getAttribute("href")).toBe("/ui/hub?room=room-helper");
    } finally { restore(); }
  });
});

describe("M-3190: the launcher's catalog read", () => {
  it("updates a visible New chat after the person joins an already shared Team", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const askable: any[] = [];
    const { pg, restore } = await hubAt("/ui/hub?view=new", { askable });
    try {
      await until(() => pg.root.querySelector('[data-launch="none-shared"]'));
      expect(pg.root.querySelector('[data-launch="none-shared"]')).toBeTruthy();
      askable.push({ exposure: { id: "team-agent", displayName: "Later member agent" }, grant: { id: "team-grant" } });
      await vi.advanceTimersByTimeAsync(hubPanel.roomsPollMs());   // S-356: 5 min with the rooms stream, 30 s without
      await settle(30);
      expect(rows(pg).map(([name]) => name)).toContain("Later member agent");
    } finally { restore(); vi.useRealTimers(); }
  });

  it.each([
    ["en", "Your permissions don't include “Chat with agents”. Ask your Hub administrator for this permission."],
    ["zh-TW", "你的權限未包含「和 Agent 聊天」。請向 Hub 管理員申請這項權限。"],
  ])("explains missing Chat with agents permission in %s instead of asking for another share", async (language, expected) => {
    i18n.setLang(language, { store: false });
    const { pg, restore } = await hubAt("/ui/hub?view=new", { chatDenied: true });
    try {
      await until(() => pg.root.querySelector('[data-welcome="no-actions"], [data-welcome="chat-off"]'));
      expect(pg.root.querySelector('[data-welcome="chat-off"]')?.textContent).toBe(expected);
      expect(pg.root.querySelector('[data-launch="none-shared"]')).toBeNull();
    } finally { restore(); }
  });

  // S-1496: nobody is asked who they want to talk to when they may not chat with agents.
  it.each([
    ["en", "You can't chat with agents on this Hub right now", "Your chats and rooms", "Who do you want to talk to today?"],
    ["zh-TW", "你目前無法在這個 Hub 和 Agent 聊天", "你的聊天和房間", "今天想找哪位 Agent？"],
  ])("S-1496 (%s): no chat permission is a card that says so, never the greeting; what the person still has is listed under its own heading", async (language, title, heading, greeting) => {
    i18n.setLang(language, { store: false });
    const seen: unknown[] = [];
    for (const list of [null, () => []]) {
      const { pg, restore } = await hubAt("/ui/hub?view=new", { chatDenied: true, canCreateRooms: false, list });
      try {
        await until(() => pg.root.querySelector('[data-launch="no-chat"]')); await settle(20);
        const card = pg.root.querySelector('[data-launch="no-chat"]')!;
        expect(card.querySelector("strong")?.textContent).toBe(title);
        expect(pg.root.querySelector(".hub-launch")?.textContent).not.toContain(greeting);
        seen.push([rows(pg).length > 0, pg.root.querySelector(".hub-launch-title")?.textContent ?? null,
          !!card.querySelector('[data-launch="my-rooms"]'), card.querySelector('[data-launch="rooms-who"]')?.textContent ?? null, pg.root.querySelectorAll('[data-launch="rooms-who"]').length]);
      } finally { restore(); }
    }
    expect(seen).toEqual([[true, heading, true, null, 0], [false, null, false, i18n.t("hubChat.launchRoomsWho"), 1]]);
  });
  it("S-1496: chat allowed keeps the greeting and no such card", async () => {
    const { pg, restore } = await hubAt("/ui/hub?view=new", { chatDenied: () => false });
    try {
      await until(() => rows(pg).length > 0); await settle(20);
      expect(pg.root.querySelector(".hub-launch-title")?.textContent).toBe("Who do you want to talk to today?");
      expect(pg.root.querySelector('[data-launch="no-chat"]')).toBeNull();
    } finally { restore(); }
  });

  it.each([true, false])("refreshes chat permission with a continuously empty catalog (initial denial=%s)", async initial => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let denied = initial;
    const { pg, restore } = await hubAt("/ui/hub?view=new", { chatDenied: () => denied });
    const hint = () => pg.root.querySelector('[data-launch="none-shared"]');
    const refusal = () => pg.root.querySelector('[data-welcome="chat-off"]');
    try {
      await until(() => initial ? refusal() : hint());
      expect(Boolean(refusal())).toBe(initial);
      expect(Boolean(hint())).toBe(!initial);
      denied = !initial;
      await vi.advanceTimersByTimeAsync(hubPanel.roomsPollMs());   // S-356: 5 min with the rooms stream, 30 s without
      await settle(30);
      expect(Boolean(refusal())).toBe(denied);
      expect(Boolean(hint())).toBe(!denied);
    } finally { restore(); vi.useRealTimers(); }
  });

  it.each([true, false])("preserves independent room actions when chat is denied (creator=%s)", async creator => {
    const { pg, restore } = await hubAt("/ui/hub?view=new", { chatDenied: true, canCreateRooms: creator });
    try {
      await until(() => pg.root.querySelector('[data-welcome="chat-off"]'));
      expect(pg.root.querySelector('[data-launch="my-rooms"]')?.getAttribute("href")).toBe("/ui/hub");
      const actions = pg.root.querySelector(".hub-launch-actions");
      expect(Boolean(actions?.querySelector("button"))).toBe(creator);
      expect(pg.root.querySelector('[data-launch="none-shared"]')).toBeNull();
    } finally { restore(); }
  });

  // M-3567 (dev-claude2's diagnosis, 11-24): a grant given while the page was away (a Team's) showed only after a reload —
  // the 30 s poll pauses while the page is hidden. Coming back (shown again, or its window focused) reads the list again.
  it("a grant given while the page was away is listed on return; hidden reads nothing; one return, one read", async () => {
    const askable: any[] = [];
    const { pg, restore } = await hubAt("/ui/hub?view=new", { askable });
    const realFetch = g.fetch; let reads = 0, roomReads = 0;
    g.fetch = async (url: string, init?: any) => { const p = new URL(url, "http://127.0.0.1:19280").pathname;
      if (p === "/hub/v1/exposures") reads++; if (p === "/hub/v1/rooms" && (!init?.method || init.method === "GET")) roomReads++; return realFetch(url, init); };
    try {
      await until(() => pg.root.querySelector(".hub-launch"));
      await settle(10);
      expect(rows(pg).map(([name]) => name)).not.toContain("team-agent");
      // While away, the agent is shared with the person's Team.
      askable.push({ exposure: { id: "exp-88", displayName: "team-agent", revision: 1 }, grant: { id: "g-88", expiresAt: 2_000_000_000_000 }, ownerName: "吳小安" });
      const doc = globalThis.document as any, setHidden = (v: boolean) => Object.defineProperty(doc, "hidden", { configurable: true, get: () => v });
      setHidden(true); fire(doc, "visibilitychange"); await settle(10);
      expect([reads, rows(pg).some(([name]) => name === "team-agent")], "hidden: nothing read").toEqual([0, false]);
      setHidden(false); fire(doc, "visibilitychange"); await until(() => rows(pg).some(([name]) => name === "team-agent"));
      expect(reads, "back: read once").toBe(1);
      expect(roomReads, "the room list too, once").toBe(1);
      fire(globalThis.window as any, "focus"); await settle(10);
      expect(reads, "the focus that comes with the same return: no second read").toBe(1);
    } finally { delete (globalThis.document as any).hidden; g.fetch = realFetch; restore(); }
  });

  it("a failed read says so with Retry; Retry reads again and the rows come", async () => {
    const askable = [{ exposure: { id: "exp-77", displayName: "fresh-agent", revision: 1 }, grant: { id: "g-77", expiresAt: 2_000_000_000_000 }, ownerName: "吳小安" }];
    const { pg, restore } = await hubAt("/ui/hub?view=new", { askable, catalogFails: 1 });
    try {
      await until(() => pg.root.querySelector(".hub-launch .error-state button"));
      expect(rows(pg).map(([name]) => name)).not.toContain("fresh-agent");
      (pg.root.querySelector(".hub-launch .error-state button") as any).click();
      await until(() => rows(pg).some(([name]) => name === "fresh-agent"));
      expect(pg.root.querySelector(".hub-launch .error-state")).toBe(null);
    } finally { restore(); }
  });
});

// Prism (review of #4392): a return reads again while the first read can still be on its way. The page's Hub client happens
// to queue its reads in order and to share one in flight, but useRead must not depend on that: the newest read answers, and
// an older one landing after it — success, refusal or a failed fetch — cannot take the fresh list back or put an error over it.
describe("M-3567: useRead — the newest read wins", () => {
  type Pending = { resolve: (v: any) => void; reject: (e: unknown) => void };
  async function probe() {
    const pending: Pending[] = [], seen: { data: any; reload: () => Promise<unknown> } = { data: undefined, reload: async () => {} };
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub" }); mounted.push(pg);
    const Probe = () => { const [data, reload] = hubPanel.useRead(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
      seen.data = data; seen.reload = reload; return h("p", null, data ? "loaded" : "loading"); };
    await pg.mount(h(Probe, null)); await settle();
    return { pending, seen };
  }
  const fresh = { ok: true, askable: [{ exposure: { id: "exp-90", displayName: "team-agent" } }] };
  const lateEndings: Array<[string, (p: Pending) => void]> = [
    ["an older list", (p) => p.resolve({ ok: true, askable: [] })],
    ["an older refusal", (p) => p.resolve({ ok: false, status: 503, code: "unreachable" })],
    ["an older failed fetch", (p) => p.reject(new Error("network"))],
  ];
  it.each(lateEndings)("%s landing after the return's answer changes nothing", async (_name, end) => {
    const { pending, seen } = await probe();
    expect(pending.length, "the first read is on its way").toBe(1);
    void seen.reload(); await settle();
    pending[1].resolve(fresh); await settle();
    expect(seen.data).toEqual(fresh);
    end(pending[0]); await settle();
    expect(seen.data, "still the return's answer, with no error").toEqual(fresh);
  });
  it("the newest read's own failure still shows, over the list it had", async () => {
    const { pending, seen } = await probe();
    pending[0].resolve(fresh); await settle();
    void seen.reload(); await settle();
    pending[1].resolve({ ok: false, status: 503, code: "unreachable" }); await settle();
    expect(seen.data.askable).toEqual(fresh.askable);
    expect(typeof seen.data.error).toBe("string");
  });
});

// M-4052 (Sentinel's M-4048 #7): nobody shared an agent with this person. In rooms already, "View my rooms" is the main
// action (the room list); without rooms the hint says the agent's owner grants access. Sharing one's own agent is secondary.
describe("M-4052: New chat with nothing shared to ask", () => {
  const none = (pg: AppPage) => pg.root.querySelector('[data-launch="none-shared"]') as any;
  it.each(["en", "zh-TW"] as const)("in rooms: View my rooms is the main action and opens the room list (%s)", async (lang) => {
    i18n.setLang(lang, { store: false });
    const { pg, writes, restore } = await hubAt("/ui/hub?view=new");
    try {
      await until(() => none(pg));
      expect(none(pg).querySelector("p").textContent).toBe(i18n.t("hubChat.launchNoneHintRooms"));
      const primary = [...none(pg).querySelectorAll(".btn-primary")] as any[];
      expect(primary).toHaveLength(1);
      expect(primary[0].getAttribute("data-launch")).toBe("my-rooms"); expect(primary[0].getAttribute("href")).toBe("/ui/hub");
      expect(primary[0].textContent).toBe(i18n.t("hubChat.launchMyRooms"));
      expect(none(pg).querySelector(".hub-launch-share")).toBeNull();
      fire(primary[0], "click"); await settle(10);
      expect(writes.at(-1)).toEqual(["pushState", "/ui/hub"]);
    } finally { restore(); }
  });

  it("without rooms: the hint explains how the agent's owner can allow questions; no View my rooms", async () => {
    const { pg, restore } = await hubAt("/ui/hub?view=new", { list: (rooms) => rooms.filter((r: any) => r.kind !== "group") });
    try {
      await until(() => none(pg));
      expect(none(pg).querySelector("p").textContent).toBe("Ask the agent's owner to allow you to ask it. They do this in their Fleet's Settings\u00a0→\u00a0Hub.");
      expect(none(pg).querySelector('[data-launch="my-rooms"]')).toBeNull();
      expect(none(pg).querySelector(".hub-launch-share")).toBeNull();
    } finally { restore(); }
  });
});

describe("M-5075: a member who can't create rooms is told who decides that", () => {
  const who = (pg: AppPage) => pg.root.querySelector('[data-launch="rooms-who"]')?.textContent ?? null;
  it.each(["en", "zh-TW"] as const)("in no room yet: said once, under what is shown; in a room, or able to create one: not said (%s)", async (lang) => {
    i18n.setLang(lang, { store: false }); const none = (rooms: any[]) => rooms.filter((r) => r.kind !== "group"), seen: unknown[] = [];
    for (const opts of [{ canCreateRooms: false, list: none }, { canCreateRooms: false }, { list: none }]) {
      const { pg, restore } = await hubAt("/ui/hub?view=new", opts);
      try { await until(() => pg.root.querySelector('[data-launch="none-shared"]')); seen.push([who(pg), pg.root.querySelectorAll('[data-launch="rooms-who"]').length, !!pg.root.querySelector('[data-launch="none-shared"] .hub-launch-actions')]); } finally { restore(); }
    }
    expect(seen).toEqual([[i18n.t("hubChat.launchRoomsWho"), 1, false], [null, 0, true], [null, 0, true]]);   // S-798: no empty row for buttons that aren't there
  });
});

describe("M-4052 (Prism on #4687): View my rooms always lands on a room", () => {
  it("from New chat and again from the home route, focus moves to my newest room's row", async () => {
    const { pg, restore } = await hubAt("/ui/hub?view=new");
    try {
      const btn = () => pg.root.querySelector('[data-launch="my-rooms"]') as any;
      await until(() => btn());
      const newest = btn() && (pg.root.querySelector(".hub-rooms > [data-room] > a") as any);
      expect(newest).toBeTruthy();
      fire(btn(), "click"); await settle(10);
      const focused = () => pg.document.activeElement as any;
      await until(() => focused()?.parentElement?.getAttribute?.("data-room"));
      const roomId = focused().parentElement.getAttribute("data-room");
      expect(focused().tagName.toLowerCase()).toBe("a");
      pg.document.activeElement = pg.document.body;
      if (btn()) {                                                            // the home route still draws the launcher (wide screen)
        fire(btn(), "click"); await settle(10);
        await until(() => focused()?.parentElement?.getAttribute?.("data-room"));
        expect(focused().parentElement.getAttribute("data-room")).toBe(roomId);
      }
    } finally { restore(); }
  });
});

describe("M-4052 (Prism on #4687, round 2): focusMyRooms picks the copy the person can see", () => {
  const build = (pg: AppPage, scope: string, ids: string[], visible: boolean) => {
    const d = pg.document, box = d.createElement("div"); box.setAttribute("class", scope);
    const ul = d.createElement("ul"); ul.setAttribute("class", "hub-rooms"); box.appendChild(ul);
    for (const id of ids) { const li = d.createElement("li"); li.setAttribute("data-room", id); const a = d.createElement("a") as any; a.checkVisibility = () => visible; li.appendChild(a); ul.appendChild(li); }
    d.body.appendChild(box); return ul;
  };
  const rowOf = (ul: any, id: string) => [...ul.childNodes].find((li: any) => li.getAttribute("data-room") === id).firstChild;
  it("a closed phone drawer's hidden sidebar copy loses to the visible home list (390 px, drawer closed)", async () => {
    const pg = page(); mounted.push(pg);
    const side = build(pg, "hub-side-rooms", ["r1"], false), home = build(pg, "hub-home-list", ["r1"], true);
    hubPanel.focusMyRooms("r1"); await until(() => pg.document.activeElement !== pg.document.body);
    expect(pg.document.activeElement).toBe(rowOf(home, "r1")); expect(pg.document.activeElement).not.toBe(rowOf(side, "r1"));
    const landed = rowOf(home, "r1");                                       // marked where it landed, until focus leaves
    expect(landed.classList.contains("hub-landed")).toBe(true);
    fire(landed, "blur"); expect(landed.classList.contains("hub-landed")).toBe(false);
  });
  it("the launcher's link pills keep their roles: the main one filled with readable text, Share quiet (capture check)", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/ui/shared/hub-chat.css", import.meta.url), "utf8");
    expect(css).toMatch(/a\.hub-launch-pill\.btn-primary \{ background: var\(--accent-fill\); color: var\(--on-accent\);/);
    expect(css).toMatch(/a\.hub-launch-pill\.btn-ghost \{ border-color: transparent;/);
    expect(css).toMatch(/a\.hub-landed \{ outline: 2px solid var\(--focus\)/);
  });
  it("a hidden copy is never focused, even when it is the only one", async () => {
    const pg = page(); mounted.push(pg);
    build(pg, "hub-side-rooms", ["r1"], false);
    hubPanel.focusMyRooms("r1"); await settle(500);
    expect(pg.document.activeElement).toBe(pg.document.body);
  });
  it("a desktop sidebar filter that hides the room is cleared, then the room is focused", async () => {
    const pg = page(); mounted.push(pg);
    const side = build(pg, "hub-side-rooms", ["other"], true);
    const label = pg.document.createElement("label"); label.setAttribute("class", "hub-search");
    const input = pg.document.createElement("input") as any; input.value = "zz"; input.checkVisibility = () => true; label.appendChild(input); pg.document.body.appendChild(label);
    input.addEventListener("input", () => { if (input.value === "") { const li = pg.document.createElement("li"); li.setAttribute("data-room", "r1"); const a = pg.document.createElement("a") as any; a.checkVisibility = () => true; li.appendChild(a); side.appendChild(li); } });
    hubPanel.focusMyRooms("r1"); await until(() => pg.document.activeElement !== pg.document.body);
    expect(input.value).toBe(""); expect(pg.document.activeElement).toBe(rowOf(side, "r1"));
  });
  it("a collapsed desktop sidebar, filtered: opened once, its filter cleared once it draws, then the room focused", async () => {
    const pg = page(); mounted.push(pg); const d = pg.document;
    let opens = 0, clears = 0;
    const toggle = d.createElement("button") as any; toggle.setAttribute("id", "sbOpen"); toggle.checkVisibility = () => true; d.body.appendChild(toggle);
    toggle.addEventListener("click", () => { opens++; queueMicrotask(() => {                // the shell draws the sidebar a little later
      const side = build(pg, "hub-side-rooms", ["other"], true);
      const box = d.createElement("label"); box.setAttribute("class", "v-filter-box");
      const clear = d.createElement("button") as any; clear.setAttribute("class", "icon-btn v-filter-clear"); clear.checkVisibility = () => true;
      clear.addEventListener("click", () => { clears++; const li = d.createElement("li"); li.setAttribute("data-room", "r1"); const a = d.createElement("a") as any; a.checkVisibility = () => true; li.appendChild(a); side.appendChild(li); });
      box.appendChild(clear); d.body.appendChild(box);
    }); });
    hubPanel.focusMyRooms("r1"); await until(() => d.activeElement !== d.body);
    expect((d.activeElement as any).parentElement.getAttribute("data-room")).toBe("r1");
    expect(opens).toBe(1); expect(clears).toBe(1);
  });
  it("the sidebar's own filter is cleared with its Clear button", async () => {
    const pg = page(); mounted.push(pg);
    const side = build(pg, "hub-side-rooms", ["other"], true);
    const box = pg.document.createElement("label"); box.setAttribute("class", "v-filter-box");
    const clear = pg.document.createElement("button") as any; clear.setAttribute("class", "icon-btn v-filter-clear"); clear.checkVisibility = () => true;
    clear.addEventListener("click", () => { const li = pg.document.createElement("li"); li.setAttribute("data-room", "r1"); const a = pg.document.createElement("a") as any; a.checkVisibility = () => true; li.appendChild(a); side.appendChild(li); });
    box.appendChild(clear); pg.document.body.appendChild(box);
    hubPanel.focusMyRooms("r1"); await until(() => pg.document.activeElement !== pg.document.body);
    expect(pg.document.activeElement).toBe(rowOf(side, "r1"));
  });
});
