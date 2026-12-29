/**
 * M-5829 (#6100): Web chat one-time, per-agent quick-reply suggestion card for admins.
 * Covers:
 * - Backend 7-day typed human message counting (window + archive fallback; excludes agent, status, failed, character, button clicks)
 * - Backend server-side per-agent dismissal in WebPrefsStore + HTTP /ui/history & /ui/prefs admin/guest/temporary-link gates
 * - UI visibility per condition (guest, temporary link, own replies, team list present, under threshold, dismissed/used, independent per agent)
 * - Suggest flow: send first via normal admin /ui/send (leaving draft/files/quote untouched), then dismiss with quiet retry; failed send keeps card with error
 * - Live threshold crossing (9 -> 10) in chat-store.js and token-only CSS check
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebChatHistory } from "../src/web-chat-history.js";
import { WebChatArchive } from "../src/web-chat-archive.js";
import { instanceTeams } from "../src/team-membership.js";
import { QUICK_REPLIES, QUICK_REPLIES_HINT_DISMISSED, WebPrefsStore } from "../src/web-prefs.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { bindGuestRequest } from "../src/web-guest-access.js";
import { handleWebRequest } from "../src/web-api.js";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

const dirs: string[] = [];
const pages: AppPage[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "m5829-qr-hint-")); dirs.push(d); return d; };
const CSS = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");

afterEach(async () => {
  vi.useRealTimers();
  for (const p of pages.splice(0).reverse()) { await p.unmount(); p.restore(); }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-12-29T08:00:00Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe("M-5829 backend: WebChatHistory.recentUserMessageCount", () => {
  it("counts only typed human messages within 7 days, excludes clicks/failed/character/agent/status, and caps at 10", () => {
    const history = new WebChatHistory();
    // 8 days old: outside window
    for (let i = 0; i < 5; i++) {
      history.record({ instance: "alpha", role: "user", sender: "Admin", text: `old-${i}`, ts: iso(NOW - 8 * DAY + i * 1000) });
    }
    // Non-counted types within 7 days
    history.record({ instance: "alpha", role: "agent", sender: "Alpha", text: "reply", ts: iso(NOW - DAY) });
    history.record({ instance: "alpha", role: "status", sender: "system", text: "started", ts: iso(NOW - DAY) });
    history.record({ instance: "alpha", role: "user", sender: "Admin", text: "clicked", ts: iso(NOW - DAY), click: { label: "Yes", of: "b1" } });
    history.record({ instance: "alpha", role: "user", sender: "Admin", text: "char msg", ts: iso(NOW - DAY), character: "npc-1" });
    history.record({ instance: "alpha", role: "user", sender: "Admin", text: "failed msg", ts: iso(NOW - DAY), messageId: "m-fail" });
    history.setDelivery("alpha", "m-fail", "failed");
    // 9 valid typed human messages within 7 days
    for (let i = 0; i < 9; i++) {
      history.record({ instance: "alpha", role: "user", sender: "Admin", text: `msg-${i}`, ts: iso(NOW - 6 * DAY + i * 60_000) });
    }
    expect(history.recentUserMessageCount("alpha", 7 * DAY, 10, NOW)).toBe(9);
    // 10th and 11th typed messages cross threshold and cap at 10
    history.record({ instance: "alpha", role: "user", sender: "Admin", text: "msg-9", ts: iso(NOW - 10_000) });
    history.record({ instance: "alpha", role: "user", sender: "Admin", text: "msg-10", ts: iso(NOW - 5_000) });
    expect(history.recentUserMessageCount("alpha", 7 * DAY, 10, NOW)).toBe(10);
    // Independent per agent
    expect(history.recentUserMessageCount("beta", 7 * DAY, 10, NOW)).toBe(0);
  });

  it("falls back to WebChatArchive when the live window stays within 7 days", async () => {
    const home = tmp();
    const archive = new WebChatArchive({ home, ownerOf: () => "owner-1", logger: { warn() {} }, now: () => NOW });
    const history = new WebChatHistory();
    history.setArchive(archive);
    // Write 6 recent typed messages directly into the archive + 1 button click + 2 old messages
    archive.append("alpha", [
      { key: "b0-1", id: 1, boot: "b0", role: "user", sender: "Admin", text: "old-a", ts: iso(NOW - 9 * DAY) },
      { key: "b0-2", id: 2, boot: "b0", role: "user", sender: "Admin", text: "old-b", ts: iso(NOW - 8 * DAY) },
      { key: "b0-3", id: 3, boot: "b0", role: "user", sender: "Admin", text: "click", ts: iso(NOW - 3 * DAY), click: { label: "OK", of: "x" } },
      ...Array.from({ length: 6 }, (_, i) => ({
        key: `b0-${i + 4}`, id: i + 4, boot: "b0", role: "user", sender: "Admin", text: `arch-${i}`, ts: iso(NOW - 2 * DAY + i * 1000),
      })),
    ]);
    await archive.flush();
    // 4 typed messages in live window -> total 10 across window + archive
    for (let i = 0; i < 4; i++) {
      history.record({ instance: "alpha", role: "user", sender: "Admin", text: `live-${i}`, ts: iso(NOW - 3600_000 + i * 1000) });
    }
    expect(history.recentUserMessageCount("alpha", 7 * DAY, 10, NOW)).toBe(10);
  });
});

describe("M-5829 backend: WebPrefsStore & HTTP routes", () => {
  const token = "c".repeat(48), local = "http://127.0.0.1:19280", pub = "https://sample.trycloudflare.com", exposureId = "a".repeat(32);

  function reqRes(path: string, method = "GET", headers: Record<string, string> = {}, host = "127.0.0.1:19280") {
    const req = Object.assign(new EventEmitter(), { method, url: path, headers: { host, ...headers } as Record<string, string>, destroy: vi.fn(), socket: { destroy: vi.fn() } });
    let status = 0, body = "";
    const res = Object.assign(new EventEmitter(), {
      destroyed: false, headersSent: false, writableEnded: false,
      setHeader() {}, writeHead: (code: number) => { status = code; }, end: (text = "") => { body = String(text); }, write: () => true, destroy: vi.fn(),
    });
    return {
      req, res, status: () => status, json: () => JSON.parse(body),
      feed: (value: unknown) => { req.emit("data", Buffer.from(JSON.stringify(value))); req.emit("end"); },
    };
  }
  const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };

  it("WebPrefsStore atomically merges per-agent dismissals, persists across reloads, and cleans up on forgetInstance", () => {
    const dir = tmp();
    const store1 = new WebPrefsStore(dir, { exists: (n) => n === "alpha" || n === "beta" });
    expect(store1.dismissQuickReplyHint("unknown")).toMatchObject({ ok: false, status: 400, error: "unknown_instance" });
    expect(store1.dismissQuickReplyHint("alpha")).toMatchObject({ ok: true, changed: [QUICK_REPLIES_HINT_DISMISSED] });
    expect(store1.dismissQuickReplyHint("alpha")).toMatchObject({ ok: true, changed: [] });
    expect(store1.dismissQuickReplyHint("beta")).toMatchObject({ ok: true, changed: [QUICK_REPLIES_HINT_DISMISSED] });

    const store2 = new WebPrefsStore(dir, { exists: (n) => n === "alpha" || n === "beta" });
    expect(store2.read().values[QUICK_REPLIES_HINT_DISMISSED]).toEqual(["alpha", "beta"]);

    store2.forgetInstance("alpha");
    expect(store2.read().values[QUICK_REPLIES_HINT_DISMISSED]).toEqual(["beta"]);
  });

  it("GET /ui/history returns recentUserMessages for admin only, and POST /ui/prefs restricts dismissal to admins on local/named links", async () => {
    const dir = tmp();
    const sessions = new WebSessionStore();
    const adminSess = sessions.create({ tier: "admin", surface: "local", label: "a", tokenEpoch: tokenEpoch(token) });
    const guestSess = sessions.create({ tier: "guest", surface: "local", label: "g", tokenEpoch: tokenEpoch(token), owner: { adapterId: "discord", userId: "g1" } });
    const tempSess = sessions.create({ tier: "admin", surface: "gateway", label: "t", tokenEpoch: tokenEpoch(token), exposureId });
    const prefs = new WebPrefsStore(dir, { exists: (n) => n === "alpha" || n === "beta" });
    const history = new WebChatHistory();
    for (let i = 0; i < 12; i++) {
      history.record({ instance: "alpha", role: "user", sender: "Admin", text: `hi-${i}`, ts: iso(Date.now() - 60_000 + i * 1000), channel: true });
    }
    const ctx = {
      webToken: token, webSessions: sessions, webPrefs: prefs, webChatHistory: history,
      logger: { info() {}, debug() {}, error() {}, warn() {} },
      sseClients: new Set(), getUiStatus: () => ({ instances: [], prefs_rev: prefs.rev() }), emitSseEvent: vi.fn(),
    } as any;

    // 1. Admin GET /ui/history includes capped recentUserMessages=10
    const adminHist = reqRes("/ui/history?instance=alpha&limit=50", "GET", { cookie: `agend_session=${adminSess.sessionId}` });
    handleWebRequest(adminHist.req as never, adminHist.res as never, new URL(adminHist.req.url, local), ctx);
    expect(adminHist.status()).toBe(200);
    expect(adminHist.json().recentUserMessages).toBe(10);

    // 2. Guest GET /ui/history omits recentUserMessages
    const guestHist = reqRes("/ui/history?instance=alpha&limit=50", "GET", { cookie: `agend_session=${guestSess.sessionId}` });
    bindGuestRequest(guestHist.req as never, {
      person: "person:dc:g1", owner: { adapterId: "discord", userId: "g1" }, scope: () => new Set(["alpha"]), current: () => true, chat: () => true,
      name: "Guest", adapter: "discord", userId: "g1", tier: "guest",
    } as any);
    handleWebRequest(guestHist.req as never, guestHist.res as never, new URL(guestHist.req.url, local), ctx);
    expect(guestHist.status()).toBe(200);
    expect(guestHist.json().recentUserMessages).toBeUndefined();

    // 3. Admin POST /ui/prefs dismisses alpha, second read (another browser) sees it
    const dismiss = reqRes("/ui/prefs", "POST", {
      cookie: `agend_session=${adminSess.sessionId}`, origin: local, "sec-fetch-site": "same-origin",
      "x-agend-csrf": csrfTokenFor(adminSess.sessionId), "content-type": "application/json",
    });
    handleWebRequest(dismiss.req as never, dismiss.res as never, new URL(dismiss.req.url, local), ctx);
    dismiss.feed({ set: { [QUICK_REPLIES_HINT_DISMISSED]: ["alpha"] } });
    await flush();
    expect(dismiss.status()).toBe(200);
    expect(dismiss.json().values[QUICK_REPLIES_HINT_DISMISSED]).toEqual(["alpha"]);

    // 4. Another browser GET /ui/prefs sees alpha dismissed
    const otherBrowser = reqRes("/ui/prefs", "GET", { cookie: `agend_session=${adminSess.sessionId}` });
    handleWebRequest(otherBrowser.req as never, otherBrowser.res as never, new URL(otherBrowser.req.url, local), ctx);
    expect(otherBrowser.status()).toBe(200);
    expect(otherBrowser.json().values[QUICK_REPLIES_HINT_DISMISSED]).toEqual(["alpha"]);

    // 5. Temporary unnamed link cannot dismiss
    const tempDismiss = reqRes("/ui/prefs", "POST", {
      cookie: `__Host-agend_session=${tempSess.sessionId}`, origin: pub, "sec-fetch-site": "same-origin",
      "x-agend-csrf": csrfTokenFor(tempSess.sessionId), "content-type": "application/json",
    }, "sample.trycloudflare.com");
    bindGatewayRequest(tempDismiss.req as never, { surface: "gateway", exposureId, expectedOrigin: pub, isCurrent: () => true });
    handleWebRequest(tempDismiss.req as never, tempDismiss.res as never, new URL(tempDismiss.req.url, local), ctx);
    tempDismiss.feed({ set: { [QUICK_REPLIES_HINT_DISMISSED]: ["beta"] } });
    await flush();
    expect(tempDismiss.status()).toBe(403);

    // 6. Guest GET /ui/prefs does not see dismissed list, and POST /ui/prefs refuses it
    const guestRead = reqRes("/ui/prefs", "GET", { cookie: `agend_session=${guestSess.sessionId}` });
    bindGuestRequest(guestRead.req as never, {
      person: "person:dc:g1", owner: { adapterId: "discord", userId: "g1" }, scope: () => new Set(["alpha"]), current: () => true, chat: () => true,
      name: "Guest", adapter: "discord", userId: "g1", tier: "guest",
    } as any);
    handleWebRequest(guestRead.req as never, guestRead.res as never, new URL(guestRead.req.url, local), ctx);
    expect(guestRead.status()).toBe(200);
    expect(guestRead.json().values[QUICK_REPLIES_HINT_DISMISSED]).toBeUndefined();

    const guestDismiss = reqRes("/ui/prefs", "POST", {
      cookie: `agend_session=${guestSess.sessionId}`, origin: local, "sec-fetch-site": "same-origin",
      "x-agend-csrf": csrfTokenFor(guestSess.sessionId), "content-type": "application/json",
    });
    bindGuestRequest(guestDismiss.req as never, {
      person: "person:dc:g1", owner: { adapterId: "discord", userId: "g1" }, scope: () => new Set(["alpha"]), current: () => true, chat: () => true,
      name: "Guest", adapter: "discord", userId: "g1", tier: "guest",
    } as any);
    handleWebRequest(guestDismiss.req as never, guestDismiss.res as never, new URL(guestDismiss.req.url, local), ctx);
    guestDismiss.feed({ set: { [QUICK_REPLIES_HINT_DISMISSED]: ["beta"] } });
    await flush();
    expect(guestDismiss.status()).toBe(400);
    expect(guestDismiss.json().error).toContain("guest_pref_not_yours");

    // 7. Mixed or multi-agent patch on QUICK_REPLIES_HINT_DISMISSED is refused (400)
    const badPatch = reqRes("/ui/prefs", "POST", {
      cookie: `agend_session=${adminSess.sessionId}`, origin: local, "sec-fetch-site": "same-origin",
      "x-agend-csrf": csrfTokenFor(adminSess.sessionId), "content-type": "application/json",
    });
    handleWebRequest(badPatch.req as never, badPatch.res as never, new URL(badPatch.req.url, local), ctx);
    badPatch.feed({ set: { [QUICK_REPLIES_HINT_DISMISSED]: ["alpha", "beta"] } });
    await flush();
    expect(badPatch.status()).toBe(400);
    expect(badPatch.json().error).toBe("invalid_scope");
  });
});

describe("M-5829 UI: QuickReplies one-time hint card & chat-store integration", () => {
  interface MountOpts {
    lang?: "en" | "zh-TW";
    agent?: string;
    teams?: string[];
    lists?: Record<string, string[]>;
    dismissed?: string[];
    limit?: number;
    recentUserMessages?: number;
    guest?: boolean;
    temporary?: boolean;
    blocked?: boolean;
    draft?: string;
    sendBehavior?: "ok" | "fail" | "fail-no-reason";
    echoBeforeHttp?: boolean;
    dismissFailuresBeforeOk?: number;
    useRealStore?: boolean;
  }

  async function mountHint(opts: MountOpts = {}) {
    for (const prev of pages.splice(0).reverse()) { await prev.unmount(); prev.restore(); }
    vi.resetModules();
    const { h, page: create } = await import("./helpers/app-harness.js");
    const p = create({ storage: { agend_lang: opts.lang ?? "en" } });
    pages.push(p);

    const view: { rev: number; values: Record<string, unknown> } = {
      rev: 1,
      values: {
        [QUICK_REPLIES]: { ...(opts.lists ?? {}) },
        ...(opts.limit !== undefined ? { "chat.quickRepliesLimit": opts.limit } : {}),
        ...(opts.dismissed ? { [QUICK_REPLIES_HINT_DISMISSED]: [...opts.dismissed] } : {}),
      },
    };
    p.document.documentElement.setAttribute("data-prefs", JSON.stringify(view));
    if (opts.guest) p.document.body.dataset.tier = "guest";
    if (opts.temporary) p.document.body.dataset.webTransport = "poll";

    const events: string[] = [];
    const sendPosts: Array<{ url: string; body: any }> = [];
    const dismissPosts: string[][] = [];
    let dismissFailsLeft = opts.dismissFailuresBeforeOk ?? 0;

    let realStore: any = null;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/ui/send") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        events.push("send");
        sendPosts.push({ url, body });
        if (opts.echoBeforeHttp && realStore) {
          // Real server order (src/web-api.ts): SSE "message" with clientId is emitted before HTTP 200.
          realStore.ingest({
            boot: "b1", id: 99, instance: body.instance, role: "user", sender: "Admin",
            text: body.message, ts: iso(NOW), messageId: "wmsg-1", clientId: body.clientId,
          });
          await Promise.resolve();
        }
        if (opts.sendBehavior === "fail") {
          return { ok: false, status: 503, json: async () => ({ error: "Agent offline", sent: false }) };
        }
        return { ok: true, status: 200, json: async () => ({ sent: true, messageId: "wmsg-1" }) };
      }
      if (url === "/ui/prefs") {
        const set = JSON.parse(String(init?.body ?? "{}")).set;
        if (Object.hasOwn(set, QUICK_REPLIES_HINT_DISMISSED)) {
          events.push("dismiss");
          dismissPosts.push(set[QUICK_REPLIES_HINT_DISMISSED]);
          if (dismissFailsLeft > 0) {
            dismissFailsLeft--;
            return { ok: false, status: 503, json: async () => ({ error: "busy" }) };
          }
          const cur = (view.values[QUICK_REPLIES_HINT_DISMISSED] as string[] | undefined) ?? [];
          const agent = set[QUICK_REPLIES_HINT_DISMISSED][0];
          view.values[QUICK_REPLIES_HINT_DISMISSED] = cur.includes(agent) ? cur : [...cur, agent];
          view.rev++;
          return { ok: true, status: 200, json: async () => view };
        }
      }
      return { ok: true, status: 200, json: async () => view };
    });
    vi.stubGlobal("fetch", fetchMock);

    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang(opts.lang ?? "en", { store: false });
    const ui = await import("/ui/js/quick-replies.js" as string);
    const agent = opts.agent ?? "alpha";
    const teams = opts.teams ?? [];
    let sendSpy: ReturnType<typeof vi.fn> | null = null;
    if (opts.useRealStore) {
      const { createChatStore } = await import("/ui/js/chat-store.js" as string);
      realStore = createChatStore({ fetch: fetchMock, toast: vi.fn(), announce: vi.fn(), t: i18n.t });
      realStore.setDraft(agent, opts.draft ?? "KEEP MY DRAFT");
      realStore.startReply(agent, { boot: "b1", id: 1, sender: "Alpha", text: "prior" });
    } else {
      sendSpy = vi.fn(async (_target: string, _text: string) => {
        events.push("send");
        if (opts.sendBehavior === "fail") return { ok: false, error: "Could not reach agent" };
        if (opts.sendBehavior === "fail-no-reason") return { ok: false };
        return { ok: true };
      });
    }
    const store = realStore ?? { sendQuickReply: sendSpy };

    function View() {
      const data = ui.useReplyLists();
      const scope = ui.replyKey(data, agent, teams);
      return h(ui.QuickReplies, {
        scope, agent, recentUserMessages: opts.recentUserMessages ?? 10, lists: data, store, target: agent,
        insert: vi.fn(), draft: opts.draft ?? "", blocked: !!opts.blocked,
      });
    }
    await p.mount(h(View, {}));
    const q = (sel: string) => p.root.querySelector(sel) as any;
    const click = async (sel: string) => { fire(q(sel), "click"); await settle(10); };
    return { p, q, click, events, sendPosts, dismissPosts, sendSpy, realStore, view };
  }

  it.each([
    ["en", "Let this agent suggest quick replies", "Suggest", "Close this suggestion"],
    ["zh-TW", "讓這個 Agent 幫你整理常用訊息", "幫我整理", "關閉這個提示"],
  ] as const)("renders copy-PASS hint card in %s with Icon close button", async (lang, text, suggest, dismissLabel) => {
    const { q } = await mountHint({ lang, recentUserMessages: 10 });
    expect(q(".qr-hint")).toBeTruthy();
    expect(q(".qr-hint-text").textContent).toBe(text);
    expect(q(".qr-hint-suggest").textContent).toBe(suggest);
    expect(q(".qr-hint-close").getAttribute("aria-label")).toBe(dismissLabel);
    expect(q(".qr-hint-close svg")).toBeTruthy();
  });

  it("hides for guest, temporary link, own quick replies, under threshold (<10), and already dismissed", async () => {
    expect((await mountHint({ guest: true, recentUserMessages: 10 })).q(".qr-hint")).toBeNull();
    expect((await mountHint({ temporary: true, recentUserMessages: 10 })).q(".qr-hint")).toBeNull();
    expect((await mountHint({ lists: { "agent:alpha": ["Status?"] }, recentUserMessages: 10 })).q(".qr-hint")).toBeNull();
    expect((await mountHint({ recentUserMessages: 9 })).q(".qr-hint")).toBeNull();
    expect((await mountHint({ dismissed: ["alpha"], recentUserMessages: 10 })).q(".qr-hint")).toBeNull();
  });

  it("still shows when a team quick-reply list is present, and stays independent per agent", async () => {
    const withTeam = await mountHint({ teams: ["ops"], lists: { "team:ops": ["Run check"] }, recentUserMessages: 10 });
    expect(withTeam.q(".qr-chip")?.textContent?.trim()).toBe("Run check");
    expect(withTeam.q(".qr-hint")).toBeTruthy();

    // alpha dismissed -> beta still qualifies
    const beta = await mountHint({ agent: "beta", dismissed: ["alpha"], recentUserMessages: 10 });
    expect(beta.q(".qr-hint")).toBeTruthy();
  });

  it("Suggest sends fixed prompt as normal admin /ui/send BEFORE dismissing, leaves draft/quote intact, and disappears on another browser", async () => {
    const { q, click, events, sendPosts, dismissPosts, realStore, view } = await mountHint({
      lang: "en", limit: 3, recentUserMessages: 10, useRealStore: true,
    });
    await click(".qr-hint-suggest");
    expect(events).toEqual(["send", "dismiss"]);
    expect(sendPosts).toHaveLength(1);
    expect(sendPosts[0]!.body).toMatchObject({
      instance: "alpha",
      message: "Look at what I've asked you most often in this chat and suggest up to 3 quick replies I can send with one tap. Show me the list first; save them only after I agree.",
    });
    expect(dismissPosts).toEqual([["alpha"]]);
    expect(q(".qr-hint")).toBeNull();
    // Draft and quote untouched
    expect(realStore.state.drafts.alpha).toBe("KEEP MY DRAFT");
    expect(realStore.state.replies.alpha?.id).toBe(1);

    // Another browser loads the updated server prefs -> card is gone
    const secondBrowser = await mountHint({
      lang: "en", dismissed: view.values[QUICK_REPLIES_HINT_DISMISSED] as string[], recentUserMessages: 10,
    });
    expect(secondBrowser.q(".qr-hint")).toBeNull();
  });

  it.each([
    ["en", 1, "Look at what I've asked you most often in this chat and suggest 1 quick reply I can send with one tap. Show it to me first, and save it only after I agree."],
    ["en", 5, "Look at what I've asked you most often in this chat and suggest up to 5 quick replies I can send with one tap. Show me the list first; save them only after I agree."],
    ["zh-TW", 3, "請看看我在這個對話裡最常請你做的事，整理最多 3 則常用訊息，讓我之後點一下就能送出。先列給我看，我同意後再存。"],
    ["zh-TW", 1, "請看看我在這個對話裡最常請你做的事，整理最多 1 則常用訊息，讓我之後點一下就能送出。先列給我看，我同意後再存。"],
  ] as const)("Suggest prompt matches copy PASS for %s with limit=%d", async (lang, limit, expected) => {
    const { click, sendSpy } = await mountHint({ lang, limit, recentUserMessages: 10 });
    await click(".qr-hint-suggest");
    expect(sendSpy).toHaveBeenCalledWith("alpha", expected);
  });

  it("if send fails, card stays visible with error and does NOT dismiss", async () => {
    const { q, click, events, dismissPosts } = await mountHint({
      sendBehavior: "fail", recentUserMessages: 10, useRealStore: true,
    });
    await click(".qr-hint-suggest");
    expect(events).toEqual(["send"]);
    expect(dismissPosts).toEqual([]);
    expect(q(".qr-hint")).toBeTruthy();
    expect(q(".qr-hint-err")?.getAttribute("role")).toBe("alert");
    expect(q(".qr-hint-err")?.textContent).toContain("Agent offline");
  });

  it("if dismissal POST fails transiently after a good send, card stays hidden and retries quietly until saved", async () => {
    const { q, dismissPosts, view } = await mountHint({
      sendBehavior: "ok", dismissFailuresBeforeOk: 2, recentUserMessages: 10,
    });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      fire(q(".qr-hint-suggest"), "click");
      for (let i = 0; i < 8; i++) await Promise.resolve();
      // Card hidden immediately after good send, first dismiss failed
      expect(q(".qr-hint")).toBeNull();
      expect(dismissPosts).toHaveLength(1);
      // Retry 1 (1000ms): fails again; Retry 2 (3000ms): succeeds
      await vi.advanceTimersByTimeAsync(1000);
      expect(dismissPosts).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(3000);
      expect(dismissPosts).toHaveLength(3);
      expect(view.values[QUICK_REPLIES_HINT_DISMISSED]).toEqual(["alpha"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Close (×) dismisses for this agent without sending a message", async () => {
    const { q, click, sendSpy, dismissPosts } = await mountHint({ recentUserMessages: 10 });
    await click(".qr-hint-close");
    expect(sendSpy).not.toHaveBeenCalled();
    expect(dismissPosts).toEqual([["alpha"]]);
    expect(q(".qr-hint")).toBeNull();
  });

  it("M-5871: Suggest succeeds and dismisses even when SSE echo beats HTTP /ui/send, preserving unsent composer draft ('好')", async () => {
    const { q, click, events, sendPosts, dismissPosts, realStore } = await mountHint({
      lang: "zh-TW", agent: "weaver", draft: "好", recentUserMessages: 10, useRealStore: true, echoBeforeHttp: true,
    });
    await click(".qr-hint-suggest");
    expect(events).toEqual(["send", "dismiss"]);
    expect(sendPosts).toHaveLength(1);
    expect(sendPosts[0]!.body.instance).toBe("weaver");
    expect(dismissPosts).toEqual([["weaver"]]);
    expect(q(".qr-hint")).toBeNull();
    expect(q(".qr-hint-err")).toBeNull();
    expect(realStore.state.drafts.weaver).toBe("好");
  });

  it("M-5871: detached paging SSE echo still settles sendQuickReply as ok even if the HTTP POST drops", async () => {
    vi.resetModules();
    const { createChatStore } = await import("/ui/js/chat-store.js" as string);
    let store: any;
    store = createChatStore({
      fetch: vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        store.ingest({
          boot: "b1", id: 101, instance: body.instance, role: "user", sender: "Admin",
          text: body.message, ts: iso(NOW), messageId: "wmsg-detached", clientId: body.clientId,
        });
        throw new TypeError("Failed to fetch");
      }),
      toast: vi.fn(), announce: vi.fn(), t: (k: string) => k,
    });
    store.state.paging.weaver = { detached: true };
    store.setDraft("weaver", "好");
    const res = await store.sendQuickReply("weaver", "Suggest quick replies");
    expect(res).toEqual({ ok: true });
    expect(store.state.drafts.weaver).toBe("好");
  });

  it.each([
    ["en", "Couldn’t send the request. Try again.", "Couldn’t save quick replies"],
    ["zh-TW", "無法送出請求，請再試一次。", "無法儲存常用訊息"],
  ] as const)("M-5871: send failure without reason shows send-failure fallback in %s (never save-failure text) and keeps draft", async (lang, expected, forbidden) => {
    const { q, click, dismissPosts } = await mountHint({
      lang, draft: "好", sendBehavior: "fail-no-reason", recentUserMessages: 10,
    });
    await click(".qr-hint-suggest");
    expect(dismissPosts).toEqual([]);
    expect(q(".qr-hint")).toBeTruthy();
    expect(q(".qr-hint-err")?.textContent).toBe(expected);
    expect(q(".qr-hint-err")?.textContent).not.toContain(forbidden);
  });

  it.each([
    ["en", "Couldn’t close this suggestion. Try again.", "Couldn’t save quick replies"],
    ["zh-TW", "無法關閉這個提示，請再試一次。", "無法儲存常用訊息"],
  ] as const)("M-5871: Close (×) failure shows dismiss-failure message in %s (never save-failure text)", async (lang, expected, forbidden) => {
    const { q, click } = await mountHint({
      lang, draft: "好", dismissFailuresBeforeOk: 1, recentUserMessages: 10,
    });
    await click(".qr-hint-close");
    expect(q(".qr-hint")).toBeTruthy();
    expect(q(".qr-hint-err")?.textContent).toBe(expected);
    expect(q(".qr-hint-err")?.textContent).not.toContain(forbidden);
  });

  it("chat-store tracks recentUserMessages from /ui/history, emits state notifications on openHistory (including detached paging) and live 9->10 ingest only", async () => {
    vi.resetModules();
    const { createChatStore } = await import("/ui/js/chat-store.js" as string);
    const store = createChatStore({
      fetch: vi.fn(async (url: string) => ({
        ok: true,
        json: async () => ({ messages: [], recentUserMessages: url.includes("instance=beta") ? 10 : 9 }),
      })),
      toast: vi.fn(), announce: vi.fn(), t: (k: string) => k,
    });
    const events: Array<[string | null, string]> = [];
    store.subscribe((instance: string | null, kind: string) => events.push([instance, kind]));

    await store.openHistory("alpha");
    expect(store.recentUserMessages("alpha")).toBe(9);
    expect(events.filter(([i, k]) => i === "alpha" && k === "state")).toHaveLength(1);
    events.length = 0;

    // Agent reply and button click do not increment or emit state
    store.ingest({ boot: "b1", id: 1, instance: "alpha", role: "agent", sender: "Alpha", text: "ok", ts: iso(NOW) });
    store.ingest({ boot: "b1", id: 2, instance: "alpha", role: "user", sender: "Admin", text: "yes", ts: iso(NOW), click: { label: "Yes", of: "m1" } });
    expect(store.recentUserMessages("alpha")).toBe(9);
    expect(events.filter(([i, k]) => i === "alpha" && k === "state")).toHaveLength(0);
    events.length = 0;

    // Typed user message increments 9 -> 10 and emits state so Dock/Composer re-renders
    store.ingest({ boot: "b1", id: 3, instance: "alpha", role: "user", sender: "Admin", text: "check status", ts: iso(NOW) });
    expect(store.recentUserMessages("alpha")).toBe(10);
    expect(events.filter(([i, k]) => i === "alpha" && k === "state")).toHaveLength(1);
    events.length = 0;

    // Already at cap (10): another typed message does not emit an extra state notification
    store.ingest({ boot: "b1", id: 4, instance: "alpha", role: "user", sender: "Admin", text: "one more", ts: iso(NOW) });
    expect(store.recentUserMessages("alpha")).toBe(10);
    expect(events.filter(([i, k]) => i === "alpha" && k === "state")).toHaveLength(0);
    events.length = 0;

    // Detached paging early return still updates count and emits state
    store.state.paging.beta = { detached: true };
    await store.openHistory("beta");
    expect(store.recentUserMessages("beta")).toBe(10);
    expect(events.filter(([i, k]) => i === "beta" && k === "state")).toHaveLength(1);
  });

  it("team member resolves team quick replies from WebPrefsStore alongside .qr-hint", async () => {
    const teamName = "Example Infrastructure and Long Release Engineering Team";
    const teamAgent = "example-agent-01";
    const teamsConfig = { [teamName]: { members: [teamAgent] } };
    expect(instanceTeams(teamsConfig, teamAgent)).toEqual([teamName]);
    const dir = tmp();
    const prefs = new WebPrefsStore(dir, {
      exists: (n) => n === "general" || n === teamAgent,
      teamExists: (t) => Object.hasOwn(teamsConfig, t),
    });
    const upd = prefs.updateReplies(`team:${teamName}`, ["Daily status", "Next priority"]);
    expect(upd.ok).toBe(true);
    const lists = prefs.read().values[QUICK_REPLIES] as Record<string, string[]>;
    const rendered = await mountHint({
      agent: teamAgent,
      teams: instanceTeams(teamsConfig, teamAgent),
      lists,
      recentUserMessages: 10,
    });
    expect([...rendered.p.root.querySelectorAll(".qr-chip")].map((c: any) => c.textContent.trim())).toEqual(["Daily status", "Next priority"]);
    expect(rendered.q(".qr-hint")).toBeTruthy();
  });

  it("stylesheet styles .qr-hint with semantic tokens only (no literal colors or opacity dim)", () => {
    const block = CSS.match(/\.qr-hint\s*\{[^}]+\}/)?.[0] ?? "";
    expect(block).toContain("var(--surface)");
    expect(block).toContain("var(--border)");
    expect(block).toContain("var(--r-md)");
    expect(block).not.toMatch(/#[0-9a-f]{3,8}|rgb\(|hsl\(|opacity/i);
  });
});
