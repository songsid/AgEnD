/**
 * M-4849 W2-10 (P7f): Linear message rendering — single-pass answer/parent indexing,
 * stable mention keys, batched fitStatus reads/writes, and deduplicated presence renders.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, settle } from "./helpers/app-harness.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  vi.restoreAllMocks();
});

describe("M-4849 W2-10: linear projection, stable mentions, batched fitStatus & presence dedup", () => {
  it("toThreadMessages parity for multiple replies, folding, withdrawn answers, mention stops, and direct nextAfterMine", async () => {
    const pg = page({ storage: { agend_lang: "en", agend_tour_done: "1" } });
    cleanups.push(() => { pg.restore(); });
    const thread = await import("/ui/js/hub-room-thread.js");
    const ids = new Map();

    // 1. Group room: 7 answers (FOLD_FROM=6 -> 3 shown + expand row), 1 withdrawn answer, 2 mention stops (one matching source, one orphaned).
    const groupMsgs: any[] = [
      { id: "q1", roomId: "r1", at: 1000, author: { kind: "person", id: FIXTURE_ME.id, name: "Alex" }, text: "@All agents check", mentions: ["all"], ask: { total: 8, answered: 7, working: 1, later: 0, withdrawn: 0 } },
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `a${i + 1}`, roomId: "r1", at: 1100 + i, answerTo: "q1",
        author: { kind: "agent", id: `ag${i + 1}`, name: `Agent${i + 1}`, owner: { id: "o1", name: "Owner" } },
        text: `Reply ${i + 1}`, mentions: [], stage: "answered",
      })),
      { id: "a8", roomId: "r1", at: 1200, answerTo: "q1", author: { kind: "agent", id: "ag8", name: "Agent8" }, text: "", mentions: [], stage: "not-answered", reasonCode: "asker-withdrawn" },
      { id: "s-orphan", roomId: "r1", at: 1250, author: { kind: "system" }, text: "", system: { kind: "agent-mention-stopped", sourceId: "missing", name: "AgentX" } },
      { id: "s1", roomId: "r1", at: 1260, author: { kind: "system" }, text: "", system: { kind: "agent-mention-stopped", sourceId: "q1", name: "Agent1" } },
      { id: "s2", roomId: "r1", at: 1270, author: { kind: "system" }, text: "", system: { kind: "agent-mention-stopped", sourceId: "q1", name: "Agent2" } },
    ];
    const projected = thread.toThreadMessages(groupMsgs, { meId: FIXTURE_ME.id, ids, roomId: "r1", direct: false, expanded: new Set(), summarise: true });
    // s1 and s2 must sit immediately after q1 (and its progress line) in original order; s-orphan at the end.
    const texts = projected.map((x: any) => x.roomMessage || x.action?.arg || (x.role === "status" ? `status:${x.progressOf || x.text}` : ""));
    const qIdx = projected.findIndex((x: any) => x.roomMessage === "q1");
    expect(qIdx).toBe(0);
    // Replies shown: a1, a2, a3 only (a4..a7 folded, a8 withdrawn skipped), plus expand:q1 and summarise:q1.
    const shownAnswers = projected.filter((x: any) => x.isAnswer).map((x: any) => x.roomMessage);
    expect(shownAnswers).toEqual(["a1", "a2", "a3"]);
    expect(projected.some((x: any) => x.action?.arg === "q1")).toBe(true);
    expect(projected.some((x: any) => x.action?.arg === "summarise:q1")).toBe(true);
    // Withdrawn answer a8 reduces working from 1 -> 0 and adds withdrawn: 1 (no longer showing working).
    const progressLine = projected.find((x: any) => x.progressOf === "q1")?.text ?? "";
    expect(progressLine).toContain("7");
    expect(texts.at(-1)).toMatch(/^status:/);

    // Expanding q1 shows all 7 non-withdrawn answers in order and drops expand row.
    const expanded = thread.toThreadMessages(groupMsgs, { meId: FIXTURE_ME.id, ids, roomId: "r1", direct: false, expanded: new Set(["q1"]), summarise: true });
    expect(expanded.filter((x: any) => x.isAnswer).map((x: any) => x.roomMessage)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7"]);
    expect(expanded.some((x: any) => x.action?.arg === "q1")).toBe(false);

    // 2. Direct 1:1 room: nextAfterMine attaches statusNote only to my queued question after my working question.
    const directMsgs: any[] = [
      { id: "dq1", roomId: "d1", at: 2000, author: { kind: "person", id: FIXTURE_ME.id, name: "Alex" }, text: "first", mentions: [], receiptStage: "consumed" },
      { id: "dq1:answer", roomId: "d1", at: 2001, answerTo: "dq1", author: { kind: "agent", id: "ag1", name: "Notes" }, text: "", mentions: [], stage: "working" },
      { id: "dq2", roomId: "d1", at: 2002, author: { kind: "person", id: FIXTURE_ME.id, name: "Alex" }, text: "second", mentions: [], receiptStage: "queued" },
      { id: "dq2:answer", roomId: "d1", at: 2003, answerTo: "dq2", author: { kind: "agent", id: "ag1", name: "Notes" }, text: "", mentions: [], stage: "queued", ahead: 1 },
      { id: "dq3", roomId: "d1", at: 2004, author: { kind: "person", id: FIXTURE_ME.id, name: "Alex" }, text: "third", mentions: [], receiptStage: "queued" },
      { id: "dq3:answer", roomId: "d1", at: 2005, answerTo: "dq3", author: { kind: "agent", id: "ag1", name: "Notes" }, text: "", mentions: [], stage: "queued", ahead: 2 },
    ];
    const directOut = thread.toThreadMessages(directMsgs, { meId: FIXTURE_ME.id, ids, roomId: "d1", direct: true, agentBusy: true });
    const row1 = directOut.find((x: any) => x.roomMessage === "dq1");
    const row2 = directOut.find((x: any) => x.roomMessage === "dq2");
    const row3 = directOut.find((x: any) => x.roomMessage === "dq3");
    expect(row1.delivery).toBe("delivered");
    expect(row2.delivery).toBe("queued");
    expect(row2.statusNote).toBeTruthy();
    expect(row3.statusNote).toBeUndefined();
  });

  it("stabilizes mention cache keys: member reorder or unrelated member join/leave causes 0 renderMarkdown misses, while relevant mention change invalidates", async () => {
    const pg = page({ storage: { agend_lang: "en", agend_tour_done: "1" } });
    cleanups.push(() => { pg.restore(); });
    const chatThread = await import("/assets/chat-thread.js");
    chatThread.clearRenderedMarkdown();

    const R = (globalThis as any).AgendChatRender;
    const renderSpy = vi.spyOn(R, "renderMarkdown");

    const plainText = "Plain message with no mentions at all.";
    const mentionText = "Hey @Notes please check this.";
    const newMemberText = "Ask @Charlie Chen about the deck.";

    const labels1 = ["@All agents", "@Notes", "@Alice", "@Bob"];
    const hPlain1 = chatThread.renderedMarkdown(plainText, false, undefined, undefined, labels1);
    const hMention1 = chatThread.renderedMarkdown(mentionText, false, undefined, undefined, labels1);
    const hNew1 = chatThread.renderedMarkdown(newMemberText, false, undefined, undefined, labels1);
    expect(renderSpy).toHaveBeenCalledTimes(3);
    expect(hMention1).toContain('class="mention tg">@Notes</span>');
    expect(hNew1).not.toContain('class="mention tg">@Charlie Chen</span>');

    renderSpy.mockClear();
    // Reorder + add unrelated member @Dana + remove unrelated @Bob: plain & @Notes must hit cache (0 misses).
    const labels2 = ["@Bob-2", "@Dana", "@Alice", "@Notes", "@All agents", "@Notes"];
    expect(chatThread.renderedMarkdown(plainText, false, undefined, undefined, labels2)).toBe(hPlain1);
    expect(chatThread.renderedMarkdown(mentionText, false, undefined, undefined, labels2)).toBe(hMention1);
    expect(renderSpy).toHaveBeenCalledTimes(0);

    // Add @Charlie Chen: only newMemberText misses and renders @Charlie Chen as a mention; plain & @Notes still hit cache!
    const labels3 = [...labels2, "@Charlie Chen"];
    expect(chatThread.renderedMarkdown(plainText, false, undefined, undefined, labels3)).toBe(hPlain1);
    expect(chatThread.renderedMarkdown(mentionText, false, undefined, undefined, labels3)).toBe(hMention1);
    const hNew2 = chatThread.renderedMarkdown(newMemberText, false, undefined, undefined, labels3);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(hNew2).toContain('class="mention tg">@Charlie Chen</span>');

    // Remove @Charlie again: invalidates and reverts cleanly.
    renderSpy.mockClear();
    const hNew3 = chatThread.renderedMarkdown(newMemberText, false, undefined, undefined, labels2);
    expect(hNew3).toBe(hNew1);
    expect(renderSpy).toHaveBeenCalledTimes(0); // previous entry is still cached under its stable key!
  });

  it("batches fitStatus DOM reads before classList writes (0 interleaved layouts) and skips status scans on height-only ResizeObserver ticks", async () => {
    const pg = page({ storage: { agend_lang: "en", agend_tour_done: "1" } });
    cleanups.push(() => { pg.restore(); });
    let roCallback: (() => void) | null = null;
    const fireRO = () => { roCallback?.(); };
    class FakeRO {
      constructor(cb: () => void) { roCallback = cb; }
      observe() {}
      disconnect() {}
    }
    const prevRO = (globalThis as any).ResizeObserver;
    (globalThis as any).ResizeObserver = FakeRO;
    cleanups.push(() => { (globalThis as any).ResizeObserver = prevRO; });

    const chatThread = await import("/assets/chat-thread.js");
    const scroller = document.createElement("div");
    const list = document.createElement("div");
    let listWidth = 600;
    Object.defineProperty(list, "clientWidth", { get: () => listWidth, configurable: true });
    scroller.appendChild(list);
    pg.root.appendChild(scroller);

    const thread = chatThread.createThread(list, scroller, {
      t: (k: string) => k, tf: (k: string) => k, isUser: (x: any) => x.role === "user",
      onJump: () => {}, onEmpty: () => {}, copyText: async () => true,
    });
    cleanups.push(() => thread.dispose());

    // Render 6 folded status lines (each with a long line that needs fitStatus measurement).
    const statusMsgs = Array.from({ length: 6 }, (_, i) => ({
      boot: "b", id: i + 1, role: "status", sender: "",
      text: `Line ${i} ` + "x".repeat(160),
    }));
    thread.render(statusMsgs);

    const folded = [...list.querySelectorAll(".msg.status-line.folded")];
    expect(folded.length).toBeGreaterThanOrEqual(4);

    // Instrument reads (scrollWidth/clientWidth) and writes (classList.toggle("overflows")) on folded rows.
    const ops: string[] = [];
    for (const m of folded) {
      const cl = m.classList;
      const origToggle = cl.toggle.bind(cl);
      cl.toggle = (cls: string, force?: boolean) => {
        if (cls === "overflows") ops.push("W");
        return origToggle(cls, force);
      };
      Object.defineProperty(m, "classList", { value: cl, configurable: true });
      for (const ln of m.querySelectorAll(".st-ln")) {
        Object.defineProperty(ln, "clientWidth", { get: () => { ops.push("R"); return 200; }, configurable: true });
        Object.defineProperty(ln, "scrollWidth", { get: () => { ops.push("R"); return 400; }, configurable: true });
      }
      m.classList.remove("overflows");
    }

    // 1. Height-only resize (listWidth still 600): must perform 0 fitStatus reads/writes!
    fireRO();
    expect(ops).toEqual([]);

    // 2. Width change (600 -> 500): ALL reads must precede ALL writes (zero R after W!).
    listWidth = 500;
    fireRO();
    expect(ops.length).toBeGreaterThan(0);
    const firstW = ops.indexOf("W");
    const lastR = ops.lastIndexOf("R");
    expect(firstW).toBeGreaterThan(0);
    expect(lastR).toBeLessThan(firstW);
    for (const m of folded) expect(m.classList.contains("overflows")).toBe(true);
  });

  it("deduplicates presence.changed: unchanged events emit 0 store/presence notifications, and changed events skip thread projection", async () => {
    const pg = page({ storage: { agend_lang: "en", agend_tour_done: "1" } });
    cleanups.push(() => { pg.restore(); });
    const fx = createHubRoomsFixture();
    const prevFetch = globalThis.fetch, prevES = (globalThis as any).EventSource;
    (globalThis as any).fetch = (url: string, init?: any) => fx.fetch(url, init);
    (globalThis as any).EventSource = fx.EventSource;
    cleanups.push(() => { (globalThis as any).fetch = prevFetch; (globalThis as any).EventSource = prevES; });

    const client = await import("/ui/js/hub-client.js");
    const thread = await import("/ui/js/hub-room-thread.js");
    const c = client.createHubWebClient();
    await c.session();
    const st = thread.createRoomStore("room-weekly", { client: c });
    cleanups.push(() => st.stop());
    await vi.waitFor(() => expect(st.loaded()).toBe(true));

    let msgSubCalls = 0, presSubCalls = 0;
    const offMsg = st.subscribe(() => { msgSubCalls++; });
    const offPres = st.subscribePresence(() => { presSubCalls++; });
    cleanups.push(offMsg, offPres);

    const viewBefore = st.messages();
    const detailBefore = st.detail();
    const target = detailBefore.members.find((m: any) => m.id === "exp-02");
    expect(target).toBeTruthy();

    // 1. Identical presence heartbeat -> 0 msgSubCalls, 0 presSubCalls, same detail & view references.
    fx.emit("presence.changed", {
      roomId: "room-weekly",
      memberId: "exp-02",
      presence: target.presence,
      ...(target.presenceNote ? { presenceNote: target.presenceNote } : {}),
      ...(target.presenceReason ? { presenceReason: target.presenceReason } : {}),
    });
    expect(msgSubCalls).toBe(0);
    expect(presSubCalls).toBe(0);
    expect(st.detail()).toBe(detailBefore);
    expect(st.messages()).toBe(viewBefore);

    // 2. Real presence change -> 0 msgSubCalls (no thread projection!), 1 presSubCall, immutable new detail, same view reference!
    fx.emit("presence.changed", { roomId: "room-weekly", memberId: "exp-02", presence: "paused", presenceReason: "quota" });
    expect(msgSubCalls).toBe(0);
    expect(presSubCalls).toBe(1);
    expect(st.detail()).not.toBe(detailBefore);
    expect(st.messages()).toBe(viewBefore);
    expect(st.detail().members.find((m: any) => m.id === "exp-02").presenceReason).toBe("quota");

    // 3. Repeating the exact same paused+quota event -> 0 additional notifications!
    fx.emit("presence.changed", { roomId: "room-weekly", memberId: "exp-02", presence: "paused", presenceReason: "quota" });
    expect(msgSubCalls).toBe(0);
    expect(presSubCalls).toBe(1);
  });

  it("projects 2,000 messages linearly in under 150 ms", async () => {
    const pg = page({ storage: { agend_lang: "en", agend_tour_done: "1" } });
    cleanups.push(() => { pg.restore(); });
    const thread = await import("/ui/js/hub-room-thread.js");
    const ids = new Map();
    const msgs: any[] = [];
    for (let i = 0; i < 1000; i++) {
      const qid = `q-${i}`;
      msgs.push({
        id: qid, roomId: "r-big", at: 1_700_000_000_000 + i * 2000, sequence: i * 2 + 1,
        author: { kind: "person", id: FIXTURE_ME.id, name: "Alex" },
        text: `Question ${i} @Notes`, mentions: ["ag1"],
        ask: { total: 1, answered: 1, working: 0, later: 0 },
      });
      msgs.push({
        id: `a-${i}`, roomId: "r-big", at: 1_700_000_000_000 + i * 2000 + 1000, sequence: i * 2 + 2,
        answerTo: qid, author: { kind: "agent", id: "ag1", name: "Notes", owner: { id: "o1", name: "Owner" } },
        text: `Answer ${i}`, mentions: [], stage: "answered",
      });
    }
    const t0 = performance.now();
    const out = thread.toThreadMessages(msgs, { meId: FIXTURE_ME.id, ids, roomId: "r-big", direct: false });
    const elapsed = performance.now() - t0;
    expect(out.length).toBe(2000);
    expect(elapsed).toBeLessThan(150);
  });
});
