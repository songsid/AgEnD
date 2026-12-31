/**
 * M-2988: Fleet-side Hub flow gaps from Lumen's user-story board (docs/evidence/hub-ux-stories-m2986), wording and
 * state-dependent hints only — no new product behaviour.
 *  #1  ClassicBot room sharing explains private routing and the shared memory.
 *  #6  「暫停提問」 is 「停止分享」, and its confirm says sharing again needs the Fleet to share it again and everyone to be
 *      allowed again (there is no resume on the Hub, and the grants do not come back).
 *  #8  after a Share switch, the hint names General only when a General holds the card; otherwise the confirm card.
 *      (#9, the company-join wait, is pinned in hub-company-join-wait.test.ts with the same helper.)
 *  #11 a directory that can't list groups no longer tells the Hub administrator to ask the Hub administrator.
 *  #12 an approval the Hub refuses because of the owner (not eligible / blocked) names the owner, not "you".
 *  #13 the non-host Hub setup says how: agend web on the AgEnD computer.
 *  #16 revoking a Fleet names the Fleet as the list does.
 *  #17 the ask page's note says what the asker cares about.
 * (#7, the sign-in lead, is pinned in signin-copy-1854 / signin-outside-3008.)
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let i18n: any, place: any, store: any, client: any, card: any, panel: any;
const mounted: AppPage[] = [];
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); return fn(); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  i18n = await import("/assets/app-i18n.js");
  store = await import("/assets/app-store.js");
  place = await import("/ui/js/hub-confirm-place.js");
  client = await import("/ui/js/hub-client.js");
  card = await import("/ui/js/settings-hub.js");
  panel = await import("/ui/js/panel-hub.js");
  await import("/ui/js/hub-owner-strings.js"); await import("/ui/js/hub-join-steps.js"); await import("/ui/js/settings-hub-setup-strings.js");
  await import("/ui/js/hub-agent-copy.js");
  pg.restore();
});
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  client.setHubClient(null); panel.resetHubSession?.(); store.appStore.set({ pendingChanges: [], hubJoinChanges: [] });
  i18n.setLang("en", { store: false }); vi.restoreAllMocks(); (globalThis as any).confirm = undefined;
});
const T = (lang: string, key: string, ...args: unknown[]) => { i18n.setLang(lang, { store: false }); return i18n.t(key, ...args); };

describe("#8 / #9: where a waiting Hub step is confirmed", () => {
  const chat = (where: unknown) => ({ id: "p", confirmation: { kind: "chat", code: "p", where } });
  it("a card in General names its chat app (and a connection of its own); anything else is the confirm card", () => {
    expect(place.confirmChat(chat([{ platform: "discord", connection: "discord" }]))).toBe("Discord");
    expect(place.confirmChat(chat([{ platform: "discord", connection: "team-b" }, { platform: "telegram", connection: "telegram" }]))).toBe("Discord (team-b) / Telegram");
    for (const v of [null, {}, { confirmation: { kind: "posting" } }, { confirmation: { kind: "host_cli", reason: "no_chat" } }, { confirmation: { kind: "web" } }, chat([])])
      expect(place.confirmChat(v)).toBeNull();
    i18n.setLang("en", { store: false });
    expect(place.confirmPlace("share", chat([{ platform: "telegram", connection: "telegram" }]))).toBe("Sent for confirmation: press Confirm on the card in General on Telegram to share it.");
    expect(place.confirmPlace("share", { confirmation: { kind: "host_cli", reason: "no_chat" } })).toBe("Sent for confirmation: finish it on the confirm card at the top of this page to share it.");
    i18n.setLang("zh-TW", { store: false });
    expect(place.confirmPlace("share", { confirmation: { kind: "posting" } })).toBe("已送出確認：請在上方的確認卡完成，才會分享。");
    expect(place.confirmPlace("join", chat([{ platform: "discord", connection: "discord" }]))).toContain("請先到 Discord 的 General");
  });
  it("pendingView finds the live view in either shell list", () => {
    expect(place.pendingView({ pendingChanges: [{ id: "a" }], hubJoinChanges: [{ id: "b", x: 1 }] }, "b")).toEqual({ id: "b", x: 1 });
    expect(place.pendingView({ pendingChanges: [{ id: "a" }] }, "z")).toBeNull();
    expect(place.pendingView({}, null)).toBeNull();
  });

  const ROW = { agent: "atlas", display: "Atlas", exposureId: null, revision: 0, state: "withdrawn", policy: null, enforceable: true,
    choices: { dataViews: [{ id: "agent", label: "Atlas" }], tools: [] }, pending: null };
  async function shareOn(lang: string) {
    i18n.setLang(lang, { store: false });
    const setExposed = vi.fn(async () => ({ ok: true, pending: { id: "q".repeat(32), expiresAt: 9 }, view: { ...ROW, pending: { expiresAt: 9 } }, settled: new Promise(() => {}) }));
    client.setHubClient({ stub: false, subscribe: () => () => {}, exposures: async () => [ROW], setExposed,
      pairing: async () => ({ state: "paired", hub: { hubId: "h", name: "Team", memberOrigin: "https://hub.test", webOrigin: "https://hub.test", fingerprint: { kind: "hub-key", digest: "a".repeat(64) } }, link: "online" }) });
    const pg = page({ url: "http://127.0.0.1:19280/settings/access", storage: { agend_tour_done: "1", agend_lang: lang } }); mounted.push(pg);
    pg.document.body.setAttribute("data-hub", "member");
    await pg.mount(h(card.HubConnectCard, {}));
    await until(() => pg.root.querySelector(".hub-exposure input"));
    const box = pg.root.querySelector(".hub-exposure input") as any; box.checked = true; fire(box, "change");
    await until(() => pg.root.querySelector(".hub-exposures > [role=status]"));
    return pg;
  }
  const status = (pg: AppPage) => pg.root.querySelector(".hub-exposures > [role=status]")!.textContent;
  it.each(["en", "zh-TW"])("a web-only Fleet's Share is never sent to General; the hint follows the request's card (%s)", async (lang) => {
    const pg = await shareOn(lang);
    store.appStore.set({ pendingChanges: [{ id: "q".repeat(32), state: "pending", confirmation: { kind: "host_cli", code: "q", reason: "no_chat" } }] });
    await settle(10);
    expect(status(pg)).toBe(lang === "en" ? "Sent for confirmation: finish it on the confirm card at the top of this page to share it." : "已送出確認：請在上方的確認卡完成，才會分享。");
    expect(status(pg)).not.toContain("General");
    store.appStore.set({ pendingChanges: [{ id: "q".repeat(32), state: "pending", confirmation: { kind: "chat", code: "q", where: [{ platform: "discord", connection: "discord" }] } }] });
    await settle(10);
    expect(status(pg)).toBe(lang === "en" ? "Sent for confirmation: press Confirm on the card in General on Discord to share it." : "已送出確認：請到 Discord 的 General，在確認卡上按「確認」，才會分享。");
  });
});

describe("#12 / #16: the Hub administrator's approve and revoke", () => {
  async function admin(over: Record<string, unknown> = {}, lang = "en") {
    const pg = page({ url: "https://hub.example.test/ui/hub/admin", storage: { agend_lang: lang } }); mounted.push(pg); i18n.setLang(lang, { store: false });
    const session = { ok: true, signedIn: true, displayName: "Ada Admin", login: "ada", admin: true, csrf: "c".repeat(64), features: [] };
    const c: any = { stub: false, web: true, onSignedOut: () => () => {}, session: vi.fn(async () => session), rooms: async () => ({ ok: true, rooms: [] }), catalog: async () => ({ ok: true, askable: [] }),
      adminOverview: vi.fn(async () => ({ ok: true,
        pairings: [{ id: "p1", owner: { name: "Carol" }, ownerConfirmed: true, adminApproved: false, fingerprint: "f".repeat(64) }],
        fleets: [{ id: "a1", label: "build-box", status: "active", owner: { name: "Dave", login: "dave" } }, { id: "a2", status: "active", owner: { name: "Erin", login: "erin" } }] })),
      approvePairing: vi.fn(async () => ({ ok: false, code: "denied" })), revokeFleet: vi.fn(async () => ({ ok: true })), ...over };
    client.setHubClient(c);
    await pg.mount(h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } }));
    expect(await until(() => pg.root.querySelector("[data-fleet]")), pg.root.textContent!.slice(0, 400)).toBeTruthy();
    return { pg, c };
  }
  const button = (pg: AppPage, text: string) => [...pg.root.querySelectorAll("button")].find((b: any) => b.textContent === text) as any;
  // The harness answers each question the app asks with globalThis.confirm (tests/helpers/app-harness.ts): yes, recorded.
  const asked = () => { const f = vi.fn((_m: string) => true); (globalThis as any).confirm = f; return f; };
  it.each([["en", "Approve…", "Carol can't connect a Fleet right now: they aren't in the allowed groups, or they've been blocked from connecting."],
    ["zh-TW", "核准…", "Carol 目前不能連接 Fleet（不在允許的範圍，或已被禁止連接）。"]])("a refusal because of the owner names the owner (%s)", async (lang, go, words) => {
    const { pg, c } = await admin({}, lang); asked();
    fire(button(pg, go), "click");
    await until(() => c.approvePairing.mock.calls.length && pg.root.textContent!.includes("Carol "));
    expect(pg.root.textContent).toContain(words);
    expect(pg.root.textContent).not.toContain(lang === "en" ? "You're not allowed" : "你沒有權限");
  });
  it("any other refusal keeps its own words", async () => {
    const { pg, c } = await admin({ approvePairing: vi.fn(async () => ({ ok: false, code: "revoked" })) }); asked();
    fire(button(pg, "Approve…"), "click");
    await until(() => c.approvePairing.mock.calls.length && pg.root.textContent!.includes("You're not allowed"));
    expect(pg.root.textContent).not.toContain("can't connect a Fleet right now");
  });
  // Fable #3750 r1 (P1): a tab still holding the older hub-strings dictionary (no new keys) shows the older sentences, never
  // a raw "hub.<key>".
  it("an older hub dictionary without the new keys: the older refusal and revoke sentences", async () => {
    const keys = ["approveOwnerDenied", "revokeFleetNamedAsk"], saved: Record<string, Record<string, string>> = {};
    for (const lang of ["en", "zh-TW"]) { saved[lang] = {}; for (const k of keys) saved[lang]![k] = T(lang, `hub.${k}`); }
    i18n.register("hub", { en: { approveOwnerDenied: undefined, revokeFleetNamedAsk: undefined }, "zh-TW": { approveOwnerDenied: undefined, revokeFleetNamedAsk: undefined } });
    try {
      const { pg, c } = await admin(); const said = asked();
      fire(button(pg, "Approve…"), "click");
      await until(() => c.approvePairing.mock.calls.length && pg.root.textContent!.includes("You're not allowed"));
      expect(pg.root.textContent).toContain("You're not allowed to do that (or no longer).");
      expect(pg.root.textContent).not.toContain("hub.approveOwnerDenied");
      fire(pg.root.querySelector('[data-fleet="a1"] button[aria-haspopup=menu]') as any, "click");
      await until(() => pg.root.querySelector('[data-fleet="a1"] [role=menuitem]'));
      fire(pg.root.querySelector('[data-fleet="a1"] [role=menuitem]') as any, "click");
      await until(() => c.revokeFleet.mock.calls.length);
      expect(said.mock.calls.map(x => x[0]).at(-1)).toBe("Revoke Dave's Fleet? It disconnects and everything it shares is withdrawn.");
    } finally { i18n.register("hub", saved); }
  });
  it.each([["en", "Online now", "No connection recorded", "Joined"], ["zh-TW", "目前在線", "沒有連接紀錄", "加入時間"]])("distinguishes same-name active Fleets through revoke confirmation (%s)", async (lang, online, unseen, joined) => {
    const first = { id: "11111111-1111-4111-8111-111111111111", status: "active", label: "Office", owner: { name: "Dave" }, createdAt: Date.UTC(2026, 10, 1), connected: false, lastConnectedAt: null };
    const second = { ...first, id: "22222222-2222-4222-8222-222222222222", createdAt: Date.UTC(2026, 10, 2), connected: true };
    const { pg, c } = await admin({ adminOverview: async () => ({ ok: true, pairings: [], fleets: [first, second] }) }, lang);
    const old = pg.root.querySelector(`[data-fleet="${first.id}"]`)!;
    const live = pg.root.querySelector(`[data-fleet="${second.id}"]`)!;
    expect(old.textContent).toContain("ID 11111111");
    expect(old.textContent).not.toContain(first.id);
    expect(old.textContent).toContain(unseen);
    expect(old.textContent).toContain(joined);
    expect(live.textContent).toContain(online);
    const said = asked();
    fire(old.querySelector('[aria-haspopup=menu]') as any, "click");
    await until(() => old.querySelector('[role=menuitem]'));
    fire(old.querySelector('[role=menuitem]') as any, "click");
    await until(() => c.revokeFleet.mock.calls.length);
    expect(said.mock.calls[0]?.[0]).toContain(first.id);
    expect(said.mock.calls[0]?.[0]).toContain(unseen);
    expect(c.revokeFleet).toHaveBeenCalledExactlyOnceWith(first.id);
  });
  it.each(["en", "zh-TW"])("distinguishes two unlabeled Fleets with the same displayed owner (%s)", async lang => {
    const first = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", label: null, status: "active", owner: { name: "Dave" } };
    const second = { ...first, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
    const { pg, c } = await admin({ adminOverview: async () => ({ ok: true, pairings: [], fleets: [first, second] }) }, lang);
    const said = asked().mockReturnValueOnce(false);
    for (const fleet of [first, second]) {
      const row = pg.root.querySelector(`[data-fleet="${fleet.id}"]`)!;
      expect(row.textContent).toContain("ID " + fleet.id.slice(0, 8));
      fire(row.querySelector('[aria-haspopup=menu]') as any, "click");
      await until(() => row.querySelector('[role=menuitem]'));
      fire(row.querySelector('[role=menuitem]') as any, "click");
      await until(() => said.mock.calls.some(([words]) => words.includes(fleet.id)));
      expect(said.mock.calls.at(-1)?.[0]).toContain(fleet.id);
      if (fleet === first) expect(c.revokeFleet).not.toHaveBeenCalled();
    }
    await until(() => c.revokeFleet.mock.calls.length);
    expect(c.revokeFleet).toHaveBeenCalledExactlyOnceWith(second.id);
  });
  it.each([["a1", "Revoke Dave's Fleet “build-box”? It disconnects and everything it shares is withdrawn."],
    ["a2", "Revoke Erin's Fleet? It disconnects and everything it shares is withdrawn."]])("revoking %s names the Fleet as its row does", async (fleet, words) => {
    const { pg, c } = await admin(); const said = asked();
    fire(pg.root.querySelector(`[data-fleet="${fleet}"] button[aria-haspopup=menu]`) as any, "click");
    await until(() => pg.root.querySelector(`[data-fleet="${fleet}"] [role=menuitem]`));
    fire(pg.root.querySelector(`[data-fleet="${fleet}"] [role=menuitem]`) as any, "click");
    await until(() => c.revokeFleet.mock.calls.length);
    expect(said.mock.calls.map(x => x[0])).toEqual([words]);
    expect(c.revokeFleet).toHaveBeenCalledExactlyOnceWith(fleet);
  });
});

describe("#1 / #6 / #11 / #13 / #17: the words", () => {
  it("#6: stop sharing, and the confirm says the Fleet shares it again and everyone is allowed again", () => {
    expect([T("en", "hub.freeze"), T("en", "hubOwner.pauseTitle"), T("en", "hubOwner.pauseGo")]).toEqual(["Stop sharing", "Stop sharing", "Stop sharing…"]);
    expect([T("zh-TW", "hub.freeze"), T("zh-TW", "hubOwner.pauseTitle"), T("zh-TW", "hubOwner.pauseGo")]).toEqual(["停止分享", "停止分享", "停止分享…"]);
    for (const lang of ["en", "zh-TW"]) for (const key of ["hub.freezeAsk", "hubOwner.pauseLead"]) {
      const s = T(lang, key, "Atlas");
      expect(s).toMatch(lang === "en" ? /shared again from its Fleet/ : /回到它的 Fleet 重新分享/);
      expect(s).toMatch(lang === "en" ? /everyone has to be allowed to ask again/ : /每個人都要重新允許/);
    }
    for (const lang of ["en", "zh-TW"]) for (const key of ["hub.freeze", "hub.freezeAsk", "hub.frozen", "hub.state_frozen", "hubOwner.pauseGo", "hubOwner.pauseTitle", "hubOwner.pauseLead", "hubOwner.statePaused"])
      expect(T(lang, key, "Atlas")).not.toMatch(/暫停|凍結|Pause|Frozen|Stop all asking|停止所有提問/);
  });
  it("#1: Classic sharing explains private routing and the one-memory cost", () => {
    expect(T("en", "hub.classicRoomLead")).toContain("one agent with one memory");
    expect(T("en", "hub.classicRoomLead")).toContain("room's chat stays in its Discord or Telegram room");
    expect(T("zh-TW", "hub.classicRoomLead")).toContain("同一個 Agent、同一份記憶");
    expect(T("zh-TW", "hub.classicRoomLead")).toContain("房間的聊天留在它的 Discord 或 Telegram 房間");
  });
  it("#11: the administrator is told why and what to do, not to ask the administrator", () => {
    for (const lang of ["en", "zh-TW"]) {
      const s = T(lang, "hubJoinSteps.unsupported");
      expect(s).not.toMatch(/Ask your Hub administrator|請找 Hub 管理員/);
      expect(s).toContain("LDAPS");
      expect(s).toMatch(lang === "en" ? /Edit AD connection.*individual invitations/ : /編輯 AD 連線.*個別邀請/);
      // S-296: where This Hub has no directory editor, the same sentence without the place it would name.
      const bare = T(lang, "hubJoinSteps.unsupportedNoEditor");
      expect(bare).not.toMatch(/Edit AD connection|編輯 AD 連線|Ask your Hub administrator|請找 Hub 管理員/);
      expect(bare).toContain("LDAPS"); expect(bare).toMatch(lang === "en" ? /individual invitations/ : /個別邀請/);
    }
  });
  it("#13: a setup the server refuses to a sign-in that may not do it says how to get one that may", async () => {
    const { setupError } = await import("/ui/js/settings-hub-setup-strings.js");
    for (const code of ["denied", "host_session_required"]) {
      i18n.setLang("en", { store: false });
      expect(setupError(code)).toBe("This sign-in can't set up a Hub. On the AgEnD computer, run agend web in a terminal and use the page it opens, or authorize this browser as an administrator and reload.");
      i18n.setLang("zh-TW", { store: false });
      expect(setupError(code)).toBe("這個登入不能設定 Hub。請在 AgEnD 電腦的終端機執行 agend web，再用它開啟的頁面設定，或以管理員身分授權這個瀏覽器後重新整理。");
    }
  });
  it("#17: the ask page says the owner sees who asked and the agent answers within the owner's allowance", () => {
    expect(T("en", "hub.roomNote")).toBe("You're asking as yourself: the owner sees that you asked. The agent answers within what its owner allows.");
    expect(T("zh-TW", "hub.roomNote")).toBe("你是以自己的身分提問：對方會看到是你問的；Agent 用擁有者允許的範圍回答。");
  });
});

describe("round 2 #1: the join code in the Fleet's one Hub input", () => {
  let code: any;
  beforeAll(async () => { const pg = page(); code = await import("/ui/js/hub-join-code-input.js"); pg.restore(); });
  const handoffEn = "In AgEnD Settings → Hub, enter hub.example.com and this code.\nAB12-CD34";
  const handoffZh = "在 AgEnD「設定 → Hub」輸入 hub.example.com:8443 和這組碼。\nab12-cd34";
  it("the administrator's copied text (either language, line break kept or dropped) is the address and the code", () => {
    expect(code.fromHandoffText(handoffEn)).toBe("hub.example.com AB12-CD34");
    expect(code.fromHandoffText(handoffEn.replace("\n", ""))).toBe("hub.example.com AB12-CD34");     // a text field drops the break
    expect(code.fromHandoffText(handoffZh)).toBe("hub.example.com:8443 AB12-CD34");
    expect(code.fromHandoffText(handoffZh.replace("\n", ""))).toBe("hub.example.com:8443 AB12-CD34");
    expect(code.classifyJoinInput(handoffEn)).toEqual({ kind: "address", address: "https://hub.example.com", code: "AB12-CD34" });
  });
  it("what is not a handoff stays as before: the normal form, two addresses, no code, a pairing code", () => {
    expect(code.fromHandoffText("hub.example.com AB12-CD34")).toBeNull();
    expect(code.classifyJoinInput("hub.example.com AB12-CD34")).toEqual({ kind: "address", address: "https://hub.example.com", code: "AB12-CD34" });
    expect(code.fromHandoffText("enter a.example.com or b.example.com and this code.\nAB12-CD34")).toBeNull();
    expect(code.fromHandoffText("In AgEnD Settings → Hub, enter hub.example.com")).toBeNull();
    expect(code.classifyJoinInput("abcd-ef01-2345").kind).toBe("pairing");
    expect(code.classifyJoinInput("hub.example.com")).toEqual({ kind: "address", address: "https://hub.example.com" });
  });
  it("a code typed alone gets its own words, not 'cannot reach abcd-efgh'", () => {
    expect(code.classifyJoinInput(" ab12-cd34 ")).toEqual({ kind: "error", error: "codeOnly", code: "AB12-CD34" });
    expect(T("en", "joinCode.codeOnly", "AB12-CD34")).toBe("That is a join code. Put the Hub address before it, with a space: hub.example.com AB12-CD34");
    expect(T("zh-TW", "joinCode.codeOnly", "AB12-CD34")).toBe("這是加入碼。請在前面加上 Hub 位址，中間空一格：hub.example.com AB12-CD34");
    expect(T("en", "joinCode.hint")).toContain("A join code goes after the address with a space");
    expect(T("zh-TW", "joinCode.included")).toBe("已帶入加入碼。");
  });
});

describe("round 2 #2 (interim, the leader's option A): the connected card says who decides sharing and chat", () => {
  it("one neutral line for every connection; the hint no longer sends anyone to pick agents", async () => {
    const pg = page(); await import("/ui/js/settings-hub-connection.js"); pg.restore();
    expect(T("en", "hubConnection.rights")).toBe("Whether you can share agents or chat depends on what your Hub administrator allows; the Hub's home page shows yours.");
    expect(T("zh-TW", "hubConnection.rights")).toBe("連接後能不能分享 Agent、和 Agent 聊天，由 Hub 管理員設定；Hub 首頁會顯示你目前的權限。");
    expect(T("en", "hubConnection.connectedHint")).not.toMatch(/Choose the Agents to share/);
    expect(T("zh-TW", "hubConnection.connectedHint")).not.toMatch(/請在下方選擇要分享/);
  });
});
