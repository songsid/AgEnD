/**
 * #1425 review r2/r3: the chat recovering from a failed first load sees what is open now — in order, and even when
 * its first catch-up read fails.
 *
 * Through the real entry (app.js), its Outlet, the real stream and the real chat store, in a fresh module graph per
 * case: the first import of the chat fails, the stream opens anyway and its connect frames reach no chat; Retry loads
 * the chat (?retry=1), which catches up over /ui/poll (passive):
 * - the prompt still open shows, one resolved during the gap does not, the tick is current; one EventSource, live;
 * - live events that arrive while that read is in flight win over its older snapshot (P1 resolved meanwhile stays
 *   resolved, P3 posted meanwhile stays answerable);
 * - a failed read (network or JSON) is retried and says so; when every retry fails the page says so, with Retry.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { installDom, settle, fire } from "./helpers/mini-dom.js";

const P1 = "a".repeat(32), P2 = "b".repeat(32), P3 = "c".repeat(32);
const MSG = { instance: "alpha", boot: 1, id: 5, role: "user", sender: "web-user", text: "hello", ts: "2026-10-09T00:00:00Z", messageId: "m5" };
const STATUS = { uptime: 1, instances: [{ name: "alpha", status: "running", state: "idle", execution_state: "idle" }] };
const prompt = (nonce: string, text: string) => ({ instance: "alpha", nonce, text, actions: [{ id: "ok", label: "OK" }], expiresAt: 9e15 });
const SNAPSHOT = { status: STATUS, messages: [], cursor: "1-5", deliveries: [{ instance: "alpha", messageId: "m5", delivery: "delivered" }], prompts: [prompt(P1, "still open")], needs: [] };

type PollAnswer = () => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
let restore: (() => void) | null = null;
// The first, un-queried import of the chat always fails here (a factory that throws leaves nothing cached between
// cases); a retry asks for ?retry=<n>, which is not mocked and loads the real module.
vi.doMock("/ui/js/panel-chat.js", async () => { throw new Error("network: the first load failed"); });
afterEach(() => { vi.useRealTimers(); restore?.(); restore = null; vi.resetModules(); });

/** A page with the real entry, whose first chat import fails. `poll` answers each /ui/poll in turn. */
async function scenario(poll: PollAnswer[], badge?: number[], early?: { read: unknown; history: unknown[] }) {
  vi.resetModules();
  const dom = installDom({ url: "http://127.0.0.1:19280/ui/chat/alpha", storage: { agend_tour_done: "1" } });
  const app = dom.document.createElement("div"); app.id = "app"; dom.document.body.appendChild(app);
  dom.document.body.setAttribute("data-mode", "full");
  const sources: any[] = [], requests: string[] = [];
  const g = globalThis as any;
  if (early) g.AgendFirstRead = { instance: "alpha", done: Promise.resolve(early.read) };
  if (badge) {
    g.matchMedia = (q: string) => ({ matches: q === "(display-mode: standalone)", addEventListener() {}, removeEventListener() {} });
    g.navigator.setAppBadge = async (n: number) => { badge.push(n); };
    g.navigator.clearAppBadge = async () => { badge.push(0); };
  }
  g.EventSource = class { url: string; listeners: Record<string, (e: unknown) => void> = {}; onerror: unknown = null;
    constructor(u: string) { this.url = u; sources.push(this); }
    addEventListener(n: string, f: (e: unknown) => void) { this.listeners[n] = f; } close() {} };
  let polls = 0;
  g.fetch = async (path: string, init: { method?: string } = {}) => {
    requests.push(`${init.method ?? "GET"} ${path}`);
    if (path.startsWith("/ui/poll")) return (poll[polls++] ?? poll[poll.length - 1]!)();
    // The history carries each message's current tick, as the server's web-chat history does (m.delivery).
    const json = path.startsWith("/ui/history") ? { messages: early?.history ?? [{ ...MSG, delivery: "delivered" }] } : {};
    return { ok: !path.startsWith("/auth/"), status: path.startsWith("/auth/") ? 401 : 200, json: async () => json };
  };
  const { options, render } = await import("/assets/preact.module.js");
  options.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
  restore = () => {
    // Stop the real stream and unmount before replacing globals; an unfinished retry must never poll the next case.
    dom.window._fire(new Event("pagehide", { target: dom.window, eventPhase: 2 } as any), false); render(null, app);
    dom.restore(); delete g.EventSource; delete g.fetch; delete g.AgendFirstRead;
  };
  await import("/assets/app.js");
  await vi.waitFor(() => expect(sources.map(s => s.url)).toEqual([`/ui/events?status=changes${early ? "&rev=p-1&after=1-4&ticks=1-2" : ""}`]));
  await vi.waitFor(() => expect(app.querySelector(".error-state")).not.toBeNull());
  // The page's stream: the newest EventSource (#1580: a reconnect opens a new one and lets the old one go).
  const send = (name: string, data: unknown, lastEventId?: string) => sources.at(-1).listeners[name]?.({ data: JSON.stringify(data), lastEventId });
  // The connect frames go out while no chat listens.
  send("status", STATUS);
  send("prompts", [prompt(P1, "still open"), prompt(P2, "answered meanwhile")]);
  send("deliveries", [{ instance: "alpha", messageId: "m5", delivery: "queued" }]);
  return {
    app, sources, requests, send,
    retry: () => { requests.length = 0; app.querySelector(".error-state button")!.click(); },
    cards: () => app.querySelectorAll(".prompt").map((c: any) => ({ text: c.querySelector(".txt")?.textContent, done: c.className.includes("done"),
      buttons: c.querySelectorAll("button").map((b: any) => !b.disabled) })),
    polls: () => requests.filter(r => r.startsWith("GET /ui/poll")).length,
    conn: () => app.querySelector(".conn .notice-detail")?.textContent?.trim() ?? null,
  };
}
const answer = (body: unknown): PollAnswer => async () => ({ ok: true, json: async () => body });
function held() {
  let open!: () => void;
  const gate = new Promise<void>(r => { open = r; });
  const ans: PollAnswer = async () => { await gate; return { ok: true, json: async () => SNAPSHOT }; };
  return { open, answer: ans };
}

describe("Retry after a failed first load of the chat", () => {
  it("waits for a scoped prompt to settle before showing its localized result", async () => {
    const s = await scenario([answer(SNAPSHOT)]);
    const { setLang } = await import("/assets/app-i18n.js");
    setLang("zh-TW");
    try {
      const close = { webPrompt: true, instance: "alpha", nonce: P2 };
      s.send("prompt_resolved", close);
      await settle(4);
      expect(s.app.querySelectorAll(".toast")).toHaveLength(0);
      const result = { ...close, result: "refused", decision: { actor: "Alice", at: Date.now() } };
      s.send("prompt_resolved", result);
      s.send("prompt_resolved", result);
      await vi.waitFor(() => expect(s.app.querySelectorAll(".toast.err")).toHaveLength(1));
      const text = s.app.querySelector(".toast.err")?.textContent;
      expect(text).toContain("無法送出回覆，請再試一次。");
      expect(text).toMatch(/Alice 已於 .+ 嘗試回覆，但沒有成功。/);
      expect(s.app.querySelector(".toast.ok")).toBeNull();
    } finally { setLang("en"); }
  });

  it("M-5149 (#5760 review): the page's first read is not the late chat's — a message said before Retry is there, with the one before it", async () => {
    const m4 = { ...MSG, id: 4, text: "in the first read", messageId: "m4" }, m5 = { ...MSG, text: "said while no chat listened" };
    const s = await scenario([answer({ ...SNAPSHOT, prompts: [] })], undefined,
      { read: { messages: [m4], status: STATUS, statusRev: "p-1", cursor: "1-4", tickCursor: "1-2" }, history: [m4, m5] });
    s.send("message", m5, "1-5");                                        // the cursor moves past it, and nobody has it
    s.retry();
    await vi.waitFor(() => expect(s.app.querySelectorAll(".msg")).toHaveLength(2), { timeout: 8000 });
    expect(s.app.querySelector("#msgs, .p-chat")!.textContent).toContain("said while no chat listened");
    expect(s.requests).toContain("GET /ui/poll?after=1-5&ticks=1-2");     // the catch-up alone would never bring it
    expect(s.requests.filter(r => r.startsWith("GET /ui/history?instance=alpha"))).toHaveLength(1);
  });

  it("shows the prompt still open, not the one resolved in the gap, with the current tick — on one live stream", async () => {
    const s = await scenario([answer(SNAPSHOT)]);
    s.send("prompt_resolved", { instance: "alpha", nonce: P2, outcome: "done on Telegram" });
    s.send("delivery", { instance: "alpha", messageId: "m5", delivery: "delivered" });
    s.send("status", STATUS); s.send("status", STATUS);
    s.retry();
    // The retried import is deliberately cold; use the same bounded readiness budget as the late-join case below.
    await vi.waitFor(() => expect(s.cards().length).toBeGreaterThan(0), { timeout: 8000 });
    await vi.waitFor(() => expect(s.app.querySelector(".tick")).not.toBeNull());
    expect(s.polls()).toBe(1);
    expect(s.requests.some(r => r.startsWith("GET /ui/history?instance=alpha"))).toBe(true);
    expect(s.sources).toHaveLength(1);
    const { appStore } = await import("/assets/app-store.js");
    expect(appStore.get().connection).toBe("live");
    expect(appStore.get().hydration).toBe("ok");
    expect(s.cards()).toEqual([{ text: "still open", done: false, buttons: [true] }]);
    expect(s.app.querySelector(".tick")!.className).toContain("tick-delivered");
    s.send("status", STATUS); await settle(4);
    expect(s.cards()).toHaveLength(1);
    await new Promise(r => setTimeout(r, 50));
    expect(s.polls()).toBe(1);
    expect(s.conn()).toBeNull();
    // The store the recovery booted is the one the page keeps.
    const chat = await import("/ui/js/panel-chat.js?retry=1");
    expect(chat.boot({ stream: { on() { return () => {}; } }, boot: null })).toBe(chat.store);
    const box = s.app.querySelector("#msgIn") as any;
    box.value = "draft"; fire(box, "input"); await settle();
    expect(chat.store.state.drafts.alpha).toBe("draft");
  });

  it("live events that arrive while the catch-up read is in flight win over its older snapshot", async () => {
    const h = held();
    const s = await scenario([h.answer]);
    s.retry();
    await vi.waitFor(() => expect(s.polls()).toBe(1));
    // While the read is on its way: P1 is answered elsewhere and P3 is posted. The read's snapshot has P1, not P3.
    s.send("prompt_resolved", { instance: "alpha", nonce: P1, outcome: "answered on Discord" });
    s.send("prompt", prompt(P3, "posted meanwhile"));
    h.open();
    await vi.waitFor(() => expect(s.cards().length).toBe(2));
    await vi.waitFor(() => expect(s.cards()).toEqual([
      { text: "answered on Discord", done: true, buttons: [] },
      { text: "posted meanwhile", done: false, buttons: [true] },
    ]));
    // A later heartbeat, or a full prompts frame from a reconnect, keeps it so.
    // Send both frames and let them process before asserting the state holds.
    s.send("status", STATUS);
    s.send("prompts", [prompt(P3, "posted meanwhile")]);
    await settle(4);  // let the frames process
    expect(s.cards().find(c => c.text === "posted meanwhile")).toEqual({ text: "posted meanwhile", done: false, buttons: [true] });
    expect(s.sources).toHaveLength(1);
  });

  it("a fallback poll already on its way when Retry loads the chat: the catch-up joins it, and the live events after it win", async () => {
    const h = held();
    const s = await scenario([h.answer]);
    // The fallback loop's 5 s interval is not what this test is about: a slow chat load must not let its next tick
    // queue a read behind A. Only the interval is frozen.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    s.sources[0].onerror();                                   // the stream drops (#1580): it is reopened on the backoff's first step
    await vi.waitFor(() => expect(s.sources).toHaveLength(2), { timeout: 3000 });
    s.sources[1].onerror();                                   // that attempt fails before it speaks: its probe poll A, which hangs
    await vi.waitFor(() => expect(s.requests.filter(r => r.startsWith("GET /ui/poll"))).toHaveLength(1), { timeout: 8000 });
    s.retry();                                                // the chat loads now and catches up — on A
    await vi.waitFor(() => expect(s.app.querySelector("#msgIn")).not.toBeNull(), { timeout: 8000 });   // a slow load still joins A
    // polls=0 at this point: retry() cleared the log and no new read was issued.
    // Assert immediately after the state is visible (msgIn), before h.open() can trigger more reads.
    expect(s.polls()).toBe(0);
    h.open();
    await vi.waitFor(() => expect(s.cards()).toEqual([{ text: "still open", done: false, buttons: [true] }]));
    // A answered: the fleet is there; the stream is reopened on the backoff's next step — a new EventSource.
    await vi.waitFor(() => expect(s.sources).toHaveLength(3), { timeout: 5000 });
    // The stream is back: P1 answered elsewhere, P3 posted, a new message — its first frame starts the reconnect's one
    // catch-up read, and these live events are held behind that read's (older) snapshot.
    s.send("prompt_resolved", { instance: "alpha", nonce: P1, outcome: "answered on Discord" });
    s.send("prompt", prompt(P3, "posted meanwhile"));
    s.send("message", { ...MSG, id: 6, text: "later", messageId: "m6" }, "1-6");
    await vi.waitFor(() => expect(s.polls()).toBe(1), { timeout: 10000 }); // wait for the reconnect catch-up read
    await vi.waitFor(() => expect(s.cards()).toEqual([
      { text: "answered on Discord", done: true, buttons: [] },
      { text: "posted meanwhile", done: false, buttons: [true] },
    ]), { timeout: 10000 });
    // "once": advance the frozen setInterval past two fallback poll cycles to confirm
    // no second read was queued behind A.
    await vi.advanceTimersByTimeAsync(12_000);  // two 5 s fallback intervals
    expect(s.polls()).toBe(1);                  // still exactly 1 — nothing queued behind A
    expect(s.sources).toHaveLength(3);
    vi.useRealTimers();
  }, 25_000);

  it("live events dropped during the catch-up read, then a failed recovery read: retried and shown, then P3 is there", async () => {
    const h = held();
    const s = await scenario([
      h.answer,                                                     // A: held; its snapshot (P1) predates P3
      async () => { throw new Error("offline"); },                  // B: the recovery read fails
      answer({ ...SNAPSHOT, prompts: [prompt(P1, "still open"), prompt(P3, "posted meanwhile")] }),
    ]);
    s.retry();
    await vi.waitFor(() => expect(s.polls()).toBe(1));
    // Any live events but status: a burst of statuses is one (M-2260, each a whole snapshot — the newest is kept).
    for (let i = 0; i < 1000; i++) s.send("deliveries", []);
    s.send("prompt", prompt(P3, "posted meanwhile"));               // event 1,001: more than can be held
    h.open();
    await vi.waitFor(() => expect(s.conn()).toBe("Loading what is open now…"));
    const { appStore } = await import("/assets/app-store.js");
    expect(appStore.get().hydration).toBe("retrying");              // never "ok" while the dropped events are unrecovered
    // A healthy stream meanwhile: heartbeats do not end it.
    for (let i = 0; i < 3; i++) { s.send("status", STATUS); await settle(2); }
    await vi.waitFor(() => expect(s.cards().map(c => c.text)).toEqual(["still open", "posted meanwhile"]), { timeout: 5000 });
    expect(s.cards().find(c => c.text === "posted meanwhile")).toEqual({ text: "posted meanwhile", done: false, buttons: [true] });
    expect(appStore.get().hydration).toBe("ok");
    expect(s.conn()).toBeNull();
    expect(s.polls()).toBe(3);
    expect(s.sources).toHaveLength(1);
  }, 20_000);

  it("a failed catch-up read (network, then bad JSON) is retried, says so meanwhile, then shows what is open", async () => {
    const s = await scenario([
      async () => { throw new Error("offline"); },
      async () => ({ ok: true, json: async () => { throw new SyntaxError("bad json"); } }),
      answer(SNAPSHOT),
    ]);
    s.retry();
    await vi.waitFor(() => expect(s.conn()).toBe("Loading what is open now…"));
    expect(s.cards()).toEqual([]);
    await vi.waitFor(() => expect(s.cards().length).toBe(1), { timeout: 6000 });
    expect(s.polls()).toBe(3);
    expect(s.conn()).toBeNull();
    expect(s.sources).toHaveLength(1);
  }, 15_000);

  it("when every retry fails the page says so (bounded), and its Retry reads again", async () => {
    const fail: PollAnswer = async () => { throw new Error("offline"); };
    const s = await scenario([fail, fail, fail, fail, answer(SNAPSHOT)]);
    s.retry();
    await vi.waitFor(() => expect(s.conn()).toContain("Could not load what is open now"), { timeout: 12_000 });
    expect(s.polls()).toBe(4);
    await new Promise(r => setTimeout(r, 1500));
    expect(s.polls()).toBe(4);                        // bounded: no loop of its own
    (s.app.querySelector(".conn button.btn") as any).click();
    await vi.waitFor(() => expect(s.cards().length).toBe(1));
    expect(s.polls()).toBe(5);
    expect(s.conn()).toBeNull();
  }, 25_000);
});

describe("#1463 review: Needs you uses the chat store the page recovered", () => {
  it("first chat import failed, Retry loaded it: Needs you opens, answers through that store, and Chat sees the claim", async () => {
    const s = await scenario([answer(SNAPSHOT)]);
    s.retry();
    await vi.waitFor(() => expect(s.cards()).toEqual([{ text: "still open", done: false, buttons: [true] }]));
    const recovered = await import("/ui/js/panel-chat.js?retry=1");
    s.send("needs", { items: [{ id: `prompt:${P1}`, type: "prompt", instance: "alpha", reason: "assist", detail: "still open", since: Date.now() - 60_000,
      nonce: P1, actions: [{ id: "ok", label: "OK" }] }] });
    const nav = await import("/assets/app-nav.js");
    nav.navigate("/ui/needs");
    await vi.waitFor(() => expect(!!(s.app.querySelector(".n-item") || s.app.querySelector(".error-state"))).toBe(true));
    expect(!!s.app.querySelector(".error-state"), "Needs you must open on the recovered chat, not fail on the first import").toBe(false);
    const { appStore } = await import("/assets/app-store.js");
    expect(appStore.get().chatOwner).toBe(recovered.store);        // the store the Retry booted is the page's owner
    s.requests.length = 0;
    const button = () => s.app.querySelectorAll(".n-item button").find((b: any) => b.textContent.trim() === "OK" || b.textContent.trim() === "Answering…");
    button()!.click();
    expect(recovered.store.state.prompts[P1].busy).toBe(true);    // the claim is the recovered store's: Chat's card is taken too
    button()!.click();
    await settle(4);
    expect(s.requests.filter(r => r.startsWith("POST /ui/prompt"))).toHaveLength(1);
  }, 20_000);
});

it("the installed dashboard tracks Needs you even while hidden and clears on resolution or sign-out", async () => {
  const badge: number[] = [];
  const { send } = await scenario([answer(SNAPSHOT)], badge);
  const { appStore } = await import("/assets/app-store.js");
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  const suggestion = { type: "contact", reason: "contact_restricted_suggestion" };
  send("needs", { items: [suggestion, suggestion, { type: "contact", reason: "contact_verify_needed", contactVerify: { count: 3 } }] });
  expect(badge.at(-1)).toBe(4);
  appStore.set({ proposals: [{}, {}], updateNeeds: true });
  expect(badge.at(-1)).toBe(7);
  appStore.set({ proposals: [], updateNeeds: false });
  send("needs", { items: [{ nonce: P1 }] });
  send("prompt_resolved", { nonce: P1, webPrompt: true });
  expect(badge.slice(-2)).toEqual([1, 0]);
  send("needs", { items: [suggestion] });
  appStore.get().endAppBadge();
  send("needs", { items: [suggestion] });
  expect(badge.slice(-2)).toEqual([1, 0]);
});
