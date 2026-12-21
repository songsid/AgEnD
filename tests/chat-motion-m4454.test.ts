import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { installDom, MiniElement, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

let panel: any, activity: any, pg: AppPage;
const on: Record<string, Function> = {};
beforeAll(async () => {
  const base = installDom({});
  panel = await import("/ui/js/panel-chat.js");
  activity = await import("/ui/js/chat-activity.js");
  const { appStore } = await import("/assets/app-store.js");
  panel.boot({ stream: { on(name: string, fn: Function) { on[name] = fn; } }, boot: {},
    deps: { fetch: () => new Promise(() => {}), now: () => 100 } });
  appStore.set({ ready: true, instances: [{ name: "w", status: "running" }, { name: "x", status: "running" }] });
  base.restore();
});
afterEach(async () => {
  await pg.unmount();
  panel.forgetKeptThreads();
  delete (MiniElement.prototype as any).animate;
  vi.unstubAllGlobals();
  pg.restore();
});

function harness(reduce: boolean) {
  pg = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_tour_done: "1" } });
  const query = globalThis.matchMedia;
  vi.stubGlobal("matchMedia", (q: string) => q === "(prefers-reduced-motion: reduce)" ? { matches: reduce } : query(q));
  const animate = vi.fn(function(this: MiniElement, frames: unknown, timing: unknown) {
    const rec: any = {
      effect: { target: this },
      connectedAtCall: this.isConnected,
      ownerDocAtCall: this.ownerDocument,
      timelineAtCall: this.ownerDocument?.timeline,
      cancelled: false,
      cancel() { rec.cancelled = true; rec.oncancel?.(); },
      frames, timing,
    };
    return rec;
  });
  (MiniElement.prototype as any).animate = animate;
  return animate;
}

it.each([false, true])("only the local send and live reply enter (reduced=%s)", async reduce => {
  const animate = harness(reduce);
  const state = panel.store.state;
  const boot = reduce ? "ab" : "cd";
  const row = { instance: "w", boot, id: 1, role: "agent", sender: "w", text: "history", ts: new Date().toISOString() };
  state.msgs.w = [row];
  const show = async (instance: string) => {
    await pg.mount(h(panel.ChatPanel, { route: { instance }, navKey: instance }));
    await settle();
  };
  await show("w");
  expect(animate).not.toHaveBeenCalled();
  panel.store.setDraft("w", "hello");
  void panel.store.send("w");
  const clientId = state.outgoing.w[0].clientId;
  const live = { source: "sse", receivedAt: 100 };
  on.message({ ...row, id: 2, role: "user", clientId, sender: "Ann", messageId: "m2", text: "hello" }, live);
  on.delivery({ instance: "w", messageId: "m2", delivery: "delivered" });
  // #5501: an entry is one kind of call; the sent bubble leaving its sending look (.72 → 1, the Fleet chat's settleSent)
  // is the other.
  const isSettle = (i: number) => (animate.mock.calls[i][0] as any)[0]?.opacity === 0.72;
  const entries = () => animate.mock.calls.map((_c, i) => i).filter(i => !isSettle(i));
  const settles = () => animate.mock.calls.map((_c, i) => i).filter(isSettle);
  expect(entries().length).toBe(reduce ? 0 : 1);
  expect(settles().length, "sending → sent fades once (never under reduced motion)").toBe(reduce ? 0 : 1);
  if (!reduce) {
    const [e] = entries(), [st] = settles();
    const enterAnim = animate.mock.results[e].value;
    const settleAnim = animate.mock.results[st].value;
    expect(animate.mock.calls[e][0]).toEqual([{ transform: "translateY(4px)", opacity: 0 }, { transform: "translateY(0)", opacity: 1 }]);
    expect(enterAnim.effect.target).toBe(pg.document.querySelector(".msg.user .body"));
    expect(enterAnim.effect.target.isConnected).toBe(true);
    expect(enterAnim.effect.target.ownerDocument).toBe(pg.document);
    expect(animate.mock.calls[st][0]).toEqual([{ opacity: 0.72 }, { opacity: 1 }]);
    // M-4883: settle() must run after node adoption/insertion, never on <template>.content's inert document timeline.
    expect([settleAnim.connectedAtCall, settleAnim.ownerDocAtCall === pg.document, settleAnim.timelineAtCall?.currentTime !== null])
      .toEqual([true, true, true]);
    // The delivered tick redraws the row: the fade moves onto the new node (its effect's target), never left on a gone one.
    expect(pg.document.querySelector(".msg.user .body")!.contains(settleAnim.effect.target)).toBe(true);
  }
  const reply = { ...row, id: 3, text: "first\n\nsecond" };
  for (let i = 0; i < 2; i++) {
    on.message(reply, live);
    on.agent_reply_live({ v: 1, instance: "w", boot, id: 3 }, live);
  }
  if (!reduce) expect((animate.mock.instances[entries()[1]] as any)?.textContent).toBe("first");
  on.message({ ...row, id: 4 });
  await show("x");
  await show("w");
  expect([entries().length, settles().length], "a chat switch replays nothing").toEqual(reduce ? [0, 0] : [2, 1]);
});

it.each([false, true])("only live running to done cross-fades (reduced=%s)", reduce => {
  const animate = harness(reduce);
  const node = pg.document.createElement("div");
  pg.document.body.append(node);
  const group = (status: string) => ({ items: [{ id: "a", kind: "tool", cat: "read", status }], trailing: [], busy: true });
  const handle = activity.mountActivity(node, group("running"), () => ({ thinking: true }));
  try {
    handle.update(group("done"), true);
    handle.update(group("done"), true);
    expect(animate).toHaveBeenCalledTimes(reduce ? 0 : 2);
    if (!reduce) expect(animate.mock.calls[0][1]).toMatchObject({ duration: 150, fill: "forwards" });
    if (!reduce) expect(animate.mock.calls.map(c => c[0])).toEqual([[{ opacity: 1 }, { opacity: 0 }], [{ opacity: 0 }, { opacity: 1 }]]);
    handle.update(group("running"));
    handle.update(group("done"));
    expect(animate).toHaveBeenCalledTimes(reduce ? 0 : 2);
  } finally { handle.unmount(); }
});

it("a cached store emitting sent without an identity still pumps the send", async () => {
  const animate = harness(false);
  const store = panel.store;
  const subscribe = store.subscribe;
  const old = vi.spyOn(store, "subscribe").mockImplementation((fn: any) =>
    subscribe((instance: string, kind: string) => fn(instance, kind)));
  try {
    store.state.msgs.x = [];
    await pg.mount(h(panel.ChatPanel, { route: { instance: "x" }, navKey: "legacy" }));
    await settle();
    store.setDraft("x", "from an older tab");
    void store.send("x");
    expect(store.state.outgoing.x[0].outgoing.state).toBe("sending");
    expect(animate).not.toHaveBeenCalled();
  } finally { old.mockRestore(); }
});

it("keeps a Hub slide on the receipt's question when another tab took its provisional sequence", async () => {
  const animate = harness(false);
  const { createThread } = await import("/ui/js/chat-thread.js");
  const { createHubChatStore } = await import("/ui/js/hub-chat-store.js");
  const scroller = pg.document.createElement("div"), list = pg.document.createElement("div");
  scroller.append(list);
  pg.document.body.append(scroller);
  const thread = createThread(list, scroller, {
    t: (key: string) => key, tf: (key: string) => key, isUser: (x: any) => x.role === "user", onJump() {}, onEmpty() {},
  });
  let poll!: () => void;
  const entries: any[] = [];
  const store = createHubChatStore({ id: "room" }, {
    doc: null, me: "Alex",
    timers: { setTimeout(fn: () => void) { poll = fn; return 1; }, clearTimeout() {} },
    client: { read: async () => ({ ok: true, entries }), ask: async () => ({ ok: true, receipt: { messageId: "B", at: 123 } }) },
  });
  store.subscribe((_: unknown, arrivals: any[] = []) => {
    thread.render(store.messages());
    arrivals.forEach(thread.enter);
  });
  try {
    await settle();
    await store.send("This tab");
    expect(animate).toHaveBeenCalledTimes(1);
    const effect = animate.mock.results[0].value.effect;
    expect(effect.target.textContent).toContain("This tab");
    entries.push({ messageId: "A", sequence: 1, question: "Other tab" }, { messageId: "B", sequence: 2, question: "This tab" });
    poll();
    await settle();
    const bodies = list.querySelectorAll(".msg.user .body");
    expect(bodies[0].textContent).toContain("Other tab");
    expect(bodies[1].textContent).toContain("This tab");
    expect(animate).toHaveBeenCalledTimes(1);
    expect(effect.target === bodies[1]).toBe(true);
  } finally { store.stop(); thread.dispose(); }
});

it("M-4883: template.content is inert in mini-dom, settle() guards disconnected targets, and park/dispose/empty clear settling", async () => {
  const animate = harness(false);
  // 1. mini-dom models <template>.content in an inert template document (distinct ownerDocument, inactive timeline).
  const tpl = pg.document.createElement("template");
  tpl.innerHTML = `<div class="msg"><div class="md">hi</div></div>`;
  const tplNode = tpl.content!.firstElementChild!;
  const tplMd = tplNode.querySelector(".md")!;
  expect([tplNode.ownerDocument === pg.document, tplMd.ownerDocument === pg.document, tplMd.ownerDocument.timeline.currentTime, tplMd.isConnected])
    .toEqual([false, false, null, false]);
  const host = pg.document.createElement("div");
  pg.document.body.append(host);
  host.insertBefore(tplNode, null);
  expect([tplNode.ownerDocument === pg.document, tplMd.ownerDocument === pg.document, tplMd.ownerDocument.timeline.currentTime, tplMd.isConnected])
    .toEqual([true, true, 0, true]);

  // 2. settle() skips disconnected lists (defensive guard against binding an inactive timeline).
  const { createThread } = await import("/ui/js/chat-thread.js");
  const detachedScroller = pg.document.createElement("div"), detachedList = pg.document.createElement("div");
  detachedScroller.append(detachedList);
  const detached = createThread(detachedList, detachedScroller, {
    t: (k: string) => k, tf: (k: string) => k, isUser: (x: any) => x.role === "user", settleSent: true, onJump() {}, onEmpty() {},
  });
  const ts = new Date().toISOString();
  const c0 = "c" + "0".repeat(24);
  detached.render([{ boot: "out", id: 1, instance: "w", role: "user", sender: "You", text: "detached", ts, clientId: c0, outgoing: { state: "sending" }, files: [] }]);
  detached.render([{ boot: "b1", id: 1, instance: "w", role: "user", sender: "han", text: "detached", ts, clientId: c0, messageId: "m0" }]);
  expect(animate, "disconnected target never starts settle()").not.toHaveBeenCalled();
  detached.dispose();

  // 3. Connected thread: park(), render([]), and dispose() cancel in-flight settling/entering animations and clear wentOut.
  const scroller = pg.document.createElement("div"), list = pg.document.createElement("div");
  scroller.append(list);
  pg.document.body.append(scroller);
  const thread = createThread(list, scroller, {
    t: (k: string) => k, tf: (k: string) => k, isUser: (x: any) => x.role === "user", settleSent: true, onJump() {}, onEmpty() {},
  });
  try {
    const c1 = "c" + "1".repeat(24);
    thread.render([{ boot: "out", id: 1, instance: "w", role: "user", sender: "You", text: "one", ts, clientId: c1, outgoing: { state: "sending" }, files: [] }]);
    thread.enter({ boot: "out", id: 1 });
    thread.render([{ boot: "b1", id: 1, instance: "w", role: "user", sender: "han", text: "one", ts, clientId: c1, messageId: "m1" }]);
    const [enter1, settle1] = animate.mock.results.map((r) => r.value);
    expect([settle1.connectedAtCall, settle1.ownerDocAtCall === pg.document, settle1.cancelled]).toEqual([true, true, false]);
    thread.park();
    expect([enter1.cancelled, settle1.cancelled], "park() cancels both entering and settling").toEqual([true, true]);

    // Reattach, start another settle, then clear with render([]).
    thread.attach(scroller);
    const c2 = "c" + "2".repeat(24);
    thread.render([{ boot: "out", id: 2, instance: "w", role: "user", sender: "You", text: "two", ts, clientId: c2, outgoing: { state: "sending" }, files: [] }]);
    thread.render([{ boot: "b1", id: 2, instance: "w", role: "user", sender: "han", text: "two", ts, clientId: c2, messageId: "m2" }]);
    const settle2 = animate.mock.results.at(-1)!.value;
    expect(settle2.cancelled).toBe(false);
    thread.render([]);
    expect(settle2.cancelled, "render([]) cancels in-flight settling").toBe(true);

    // Start another settle + enter, then dispose().
    const c3 = "c" + "3".repeat(24);
    thread.render([{ boot: "out", id: 3, instance: "w", role: "user", sender: "You", text: "three", ts, clientId: c3, outgoing: { state: "sending" }, files: [] }]);
    thread.enter({ boot: "out", id: 3 });
    thread.render([{ boot: "b1", id: 3, instance: "w", role: "user", sender: "han", text: "three", ts, clientId: c3, messageId: "m3" }]);
    const [enter3, settle3] = animate.mock.results.slice(-2).map((r) => r.value);
    expect([enter3.cancelled, settle3.cancelled]).toEqual([false, false]);
    thread.dispose();
    expect([enter3.cancelled, settle3.cancelled], "dispose() cancels both entering and settling").toEqual([true, true]);
  } finally { thread.dispose(); }
});
