/**
 * M-4381 (the user, 12-11): back from lunch, typing in the local dashboard's chat lagged; F5 cured it. A chat left open
 * holds up to 500 messages (F5 starts from 200), each reply with its turn's activity block ("Tool history · used N tools"),
 * and every redraw of the thread — each message, delivery tick or steps read while an agent works — drew every block
 * again, the shut ones' rows included. Now:
 *  - a block is drawn again only when its group or its drawing context changed (sameGroup: the feed's step objects);
 *  - a shut block holds its one-line summary only; its rows are drawn when it is opened.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";
import { ClaudeStepParser, type LogStep } from "../src/log-steps.js";

type Mod = any;
let thread: Mod, act: Mod, groups: Mod, i18n: Mod, time: Mod;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  thread = await import("/ui/js/chat-thread.js");
  act = await import("/ui/js/chat-activity.js");
  groups = await import("/ui/js/chat-activity-groups.js");
  await import("/ui/js/chat-strings.js");
  i18n = await import("/assets/app-i18n.js");
  time = await import("/ui/js/chat-time.js");
  base.restore();
});
let pg: AppPage | null = null;
afterEach(async () => { await pg?.unmount(); pg?.restore(); pg = null; act.forgetActivity(); });

const FIX = join(import.meta.dirname, "fixtures", "chat-activity-3648");
const ledger = JSON.parse(readFileSync(join(FIX, "claude-web-chat.ledger.json"), "utf8")) as Array<Record<string, any>>;
const records = readFileSync(join(FIX, "claude-web-chat.jsonl"), "utf8").split("\n").filter(Boolean);
const steps = (): LogStep[] => { const p = new ClaudeStepParser({ thinking: true }); records.forEach((r, i) => p.push(r, i * 1000)); return p.steps; };
const NOW = Date.parse("2026-11-11T07:00:00Z");

function mount(ctx: () => Mod = () => ({ paths: { cwd: "/srv/w", home: "/home/me" }, thinking: true })) {
  pg = page({ storage: { agend_tour_done: "1" } });
  const doc = pg.document as any;
  const scroller = doc.createElement("div"), list = doc.createElement("div");
  scroller.append(list); doc.body.append(scroller);
  const th = thread.createThread(list, scroller, {
    t: (k: string) => i18n.t(k), tf: (k: string, ...a: unknown[]) => i18n.t(k, ...a), isUser: (x: any) => x.role === "user", onJump() {}, onEmpty() {},
    setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {},
    activity: { mount: (node: unknown, g: unknown) => act.mountActivity(node, g, ctx) },
  });
  return { list, th };
}
/** As the chat composes its thread on every redraw: new row and group objects each time, the feed's own steps inside. */
const draw = (th: Mod, rows: Mod[], s: LogStep[]) => th.render(groups.composeRows(rows.map((r) => ({ ...r })), groups.groupSteps(rows, s, { now: NOW, complete: true })));
const blocks = (list: Mod) => [...list.querySelectorAll(".activity-row")] as Mod[];

describe("M-4381 the chat's activity blocks after a long stay", () => {
  it("a redraw whose steps did not change draws no block again; a step that changed draws its block only", async () => {
    const { list, th } = mount();
    const held = steps();
    draw(th, ledger, held);
    await settle();
    expect(blocks(list)).toHaveLength(2);
    const before = act.activityDraws.n;
    for (let i = 0; i < 5; i++) draw(th, ledger, held);                // five redraws: a message, ticks, a steps read…
    await settle();
    expect(act.activityDraws.n).toBe(before);
    // One step of the second turn changed (a read brought its outcome): a new object for it, the rest the same objects.
    const last = held.map((s) => s.kind === "tool").lastIndexOf(true);
    const changed = held.map((s, i) => (i === last ? { ...s, status: "failed" as const } : s));
    draw(th, ledger, changed);
    await settle();
    expect(act.activityDraws.n).toBe(before + 1);
  });
  it("the drawing context changing (Show thinking) draws the blocks again", async () => {
    let thinking = true;
    const { list, th } = mount(() => ({ paths: null, thinking }));
    const held = steps();
    draw(th, ledger, held);
    await settle();
    const before = act.activityDraws.n;
    thinking = false;
    draw(th, ledger, held);
    await settle();
    expect(act.activityDraws.n).toBe(before + blocks(list).length);
  });
  it("a shut block holds only its summary; opened, its rows; shut again, the summary only", async () => {
    const { list, th } = mount();
    draw(th, ledger, steps());
    await settle();
    const b = blocks(list)[1];
    expect(b.querySelector(".act-title").textContent).toBe(`${i18n.t("act.history")} · ${i18n.t("act.usedTools", 3)}`);
    expect([b.querySelector(".act-body"), b.querySelectorAll(".log-item").length]).toEqual([null, 0]);
    fire(b.querySelector("summary"), "click");
    await settle();
    expect(b.querySelectorAll(".log-item").length).toBeGreaterThan(0);
    draw(th, ledger, steps());                                           // a redraw keeps the reader's choice
    await settle();
    expect(blocks(list)[1].querySelectorAll(".log-item").length).toBeGreaterThan(0);
    fire(blocks(list)[1].querySelector("summary"), "click");
    await settle();
    expect(blocks(list)[1].querySelector(".act-body")).toBeNull();
  });
  it("#5135 review: a step the reader opened inside a block is still open after the block is shut and opened again", async () => {
    const { list, th } = mount();
    draw(th, ledger, steps());
    await settle();
    const summary = () => blocks(list)[1].querySelector("summary");
    const rowToggles = () => [...blocks(list)[1].querySelectorAll("button.log-toggle")] as Mod[];
    fire(summary(), "click");
    await settle();
    expect(rowToggles().length).toBeGreaterThan(1);
    fire(rowToggles()[0], "click");                                       // the reader opens the first step
    await settle();
    const opened = () => rowToggles().map((b) => b.getAttribute("aria-expanded"));
    const was = opened();
    expect(was[0]).toBe("true");
    fire(summary(), "click"); await settle();                            // shuts the block: its rows go
    expect(rowToggles()).toHaveLength(0);
    draw(th, ledger, steps()); await settle();                           // a redraw meanwhile
    fire(summary(), "click"); await settle();                            // opens it again
    expect(opened()).toEqual(was);
  });
  it("the time labels: written when a row is made, not on every redraw; all again once the fleet's day moved", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-11T07:00:00Z"), toFake: ["Date"] });
    try {
      const { list, th } = mount();
      draw(th, ledger, steps());
      await settle();
      const first = () => list.querySelector(".meta .time[data-ts]") as Mod;
      const written = first().textContent;
      expect(written).not.toBe("");
      first().textContent = "untouched";                                  // a marker: a relabel would overwrite it
      for (let i = 0; i < 3; i++) draw(th, ledger, steps());              // redraws the same day
      expect(first().textContent).toBe("untouched");
      vi.setSystemTime(Date.parse("2026-11-14T07:00:00Z"));               // days later, the midnight timer late or gone
      draw(th, ledger, steps());
      expect(first().textContent).not.toBe("untouched");
    } finally { vi.useRealTimers(); }
  });
  it("chatTimeFull keeps its answers (bounded): the same time gives the same tooltip, and an unreadable one stays empty", () => {
    const ts = "2026-11-11T07:00:00Z";
    expect(time.chatTimeFull(ts)).toBe(time.chatTimeFull(ts));
    expect(time.chatTimeFull(ts)).toMatch(/2026/);
    expect(time.chatTimeFull("not a time")).toBe("");
    for (let i = 0; i <= time.FULL_KEPT_MAX + 10; i++) time.chatTimeFull(1_800_000_000_000 + i * 60_000);
    expect(time.chatTimeFull(ts)).toMatch(/2026/);
  });
  it("a chat at its newest end holds what a reload reads; a reader scrolled up keeps the live 500; reaching the top reads older again", async () => {
    const store = await import("/ui/js/chat-store.js") as Mod;
    const reads: string[] = [];
    const fetch = async (path: string) => { reads.push(path); return { ok: true, status: 200, json: async () => ({ messages: [{ boot: "bb", id: 0, instance: "w", sender: "w", role: "agent", text: "older", ts: new Date(1_800_000_000_000).toISOString() }], more: false }) }; };
    const st = store.createChatStore({ fetch, t: (k: string) => k, toast: () => {}, announce: () => {}, now: () => 1, setTimeout, confirm: () => {} });
    st.setCurrent("w");
    const msg = (id: number) => ({ boot: "bb", id, instance: "w", sender: "w", role: "agent", text: `m${id}`, ts: new Date(1_800_000_000_000 + id * 1000).toISOString() });
    for (let id = 1; id <= 600; id++) st.ingest(msg(id));
    expect(st.state.msgs.w).toHaveLength(store.LIVE_HELD);
    expect(st.state.msgs.w.at(-1).id).toBe(600);
    st.setReadingUp("w", true);                                         // the reader scrolls up: nothing more goes
    for (let id = 601; id <= 1000; id++) st.ingest(msg(id));
    expect(st.state.msgs.w).toHaveLength(500);
    st.setReadingUp("w", false);                                        // back at the newest: the next message trims
    st.ingest(msg(1001));
    expect(st.state.msgs.w).toHaveLength(store.LIVE_HELD);
    expect(st.pagingState("w").olderMore).toBe(true);                   // the top still offers what went
    expect(await st.loadOlder("w")).toBe(true);
    expect(reads.at(-1)).toMatch(/^\/ui\/history\/older\?instance=w&before=bb-802/);
  });
  it("#5135 review: at the newest end, a quote 300 messages back is found in the 500-message read and stays to be shown (a guest has no archive)", async () => {
    const store = await import("/ui/js/chat-store.js") as Mod;
    const msg = (id: number) => ({ boot: "bb", id, instance: "w", sender: "w", role: "agent", text: `m${id}`, ts: new Date(1_800_000_000_000 + id * 1000).toISOString() });
    const reads: string[] = [];
    const fetch = async (path: string) => {
      reads.push(path);
      if (path.startsWith("/ui/history/around")) return { ok: false, status: 403, json: async () => ({ error: "refused" }) };   // a guest's
      return { ok: true, status: 200, json: async () => ({ messages: Array.from({ length: 500 }, (_, i) => msg(i + 101)) }) };
    };
    const st = store.createChatStore({ fetch, t: (k: string) => k, toast: () => {}, announce: () => {}, now: () => 1, setTimeout, confirm: () => {} });
    st.setCurrent("w");
    for (let id = 101; id <= 600; id++) st.ingest(msg(id));
    expect(st.state.msgs.w).toHaveLength(store.LIVE_HELD);             // at the newest end: 401–600
    const own = {};                                                    // the jump's token: it holds until the jump shows the quote
    expect(await st.findQuoted("w", "bb-300", own)).toBe(true);        // outside the 200, inside the 500 read
    expect(st.state.msgs.w.some((m: Mod) => m.id === 300)).toBe(true);
    expect(reads.some((r) => r.startsWith("/ui/history/around"))).toBe(false);
    st.ingest(msg(601));                                               // a live message while the reader is up there: nothing goes
    expect(st.state.msgs.w.some((m: Mod) => m.id === 300)).toBe(true);
  });
  it("#5135 review: redraws, scrolling up and down, and another lookup failing while the quote's read is out do not drop the quote", async () => {
    const store = await import("/ui/js/chat-store.js") as Mod;
    const msg = (id: number) => ({ boot: "bb", id, instance: "w", sender: "w", role: "agent", text: `m${id}`, ts: new Date(1_800_000_000_000 + id * 1000).toISOString() });
    let release: (() => void) | null = null, reads = 0;
    const fetch = async (path: string) => {
      if (path.startsWith("/ui/history/around")) return { ok: false, status: 403, json: async () => ({ error: "refused" }) };   // a guest's
      if (++reads > 1) return { ok: true, status: 200, json: async () => ({ messages: [] }) };                                  // the other lookup's read
      await new Promise<void>((r) => { release = r; });
      return { ok: true, status: 200, json: async () => ({ messages: Array.from({ length: 500 }, (_, i) => msg(i + 101)) }) };
    };
    const st = store.createChatStore({ fetch, t: (k: string) => k, toast: () => {}, announce: () => {}, now: () => 1, setTimeout, confirm: () => {} });
    st.setCurrent("w");
    // The chat as panel-chat wires it: the thread draws the store's rows and reports its Jump pill to setReadingUp.
    pg = page({ storage: { agend_tour_done: "1" } });
    const doc = pg.document as any;
    const scroller = doc.createElement("div"), list = doc.createElement("div");
    scroller.append(list); doc.body.append(scroller);
    const th = thread.createThread(list, scroller, {
      t: (k: string) => i18n.t(k), tf: (k: string, ...a: unknown[]) => i18n.t(k, ...a), isUser: () => false, onEmpty() {},
      onJump: (j: Mod) => st.setReadingUp("w", !!j.show), setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {},
    });
    for (let id = 101; id <= 600; id++) st.ingest(msg(id));             // the chat as it was before (drawn once below)
    expect(st.state.msgs.w).toHaveLength(store.LIVE_HELD);
    st.subscribe((name: string, kind: string) => { if (name === "w" && kind === "msgs") th.render(st.state.msgs.w); });
    th.render(st.state.msgs.w);
    const own = {};
    const found = st.findQuoted("w", "bb-300", own);
    await vi.waitFor(() => expect(release).not.toBeNull());
    st.ingest(msg(601));                                               // a live message redraws the thread, still at the bottom
    st.setReadingUp("w", true); st.setReadingUp("w", false);           // the reader scrolls up and back down meanwhile
    expect(st.findQuoted("w", "bb-99999")).toBeInstanceOf(Promise);    // another lookup, of a quote that is gone, comes and fails
    await settle(5);
    release!();
    expect(await found).toBe(true);
    expect(st.state.msgs.w.some((m: Mod) => m.id === 300)).toBe(true);
    st.ingest(msg(602));                                               // and another redraw before the reveal
    expect(st.state.msgs.w.some((m: Mod) => m.id === 300)).toBe(true);
    // A preview popout's lookups meanwhile (no token: their holds end with them) — of the same quote, and a miss.
    expect(await st.findQuoted("w", "bb-300")).toBe(true);
    expect(await st.findQuoted("w", "bb-77777")).toBe(false);
    st.ingest(msg(602.5));
    expect(st.state.msgs.w.some((m: Mod) => m.id === 300)).toBe(true);  // the jump's hold is its own
    st.quoteSettled("w", {}, false);                                   // a token that holds nothing releases nothing
    st.ingest(msg(602.7));
    expect(st.state.msgs.w.some((m: Mod) => m.id === 300)).toBe(true);
    st.quoteSettled("w", own, true);                                   // shown: the reader is up there, the scroll state holds now
    st.ingest(msg(603));
    expect(st.state.msgs.w.some((m: Mod) => m.id === 300)).toBe(true);
    st.setReadingUp("w", false);                                       // back to the newest end: the next message trims again
    st.ingest(msg(604));
    expect(st.state.msgs.w).toHaveLength(store.LIVE_HELD);
  });
  it("#5135 review: the thread settles a lookup's hold where it shows the quote, and gives it up when it cannot", async () => {
    const settled: Array<[Mod, boolean]> = [], tokens: Mod[] = [];
    let have = false;
    pg = page({ storage: { agend_tour_done: "1" } });
    const doc = pg.document as any;
    const scroller = doc.createElement("div"), list = doc.createElement("div");
    scroller.append(list); doc.body.append(scroller);
    const row = (id: number) => ({ boot: "bb", id, instance: "w", sender: "w", role: "agent", text: `m${id}`, ts: new Date(1_800_000_000_000 + id * 1000).toISOString() });
    let th: Mod = null;
    th = thread.createThread(list, scroller, {
      t: (k: string) => i18n.t(k), tf: (k: string, ...a: unknown[]) => i18n.t(k, ...a), isUser: () => false, onEmpty() {}, onJump() {}, notice() {},
      setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {},
      findQuoted: async (_key: string, own: Mod) => { tokens.push(own); if (have) th.render([row(1), row(2)]); return have; },
      quoteSettled: (own: Mod, shown: boolean) => settled.push([own, shown]),
    });
    th.render([row(2)]);
    expect(await th.jumpTo("bb-1")).toBe(false);                        // not found: the store gave it up itself
    expect(settled).toEqual([]);
    have = true;
    expect(await th.jumpTo("bb-1")).toBe(true);                         // found and shown
    expect(settled).toHaveLength(1);
    expect(settled[0][0]).toBe(tokens[1]);                              // the token this jump gave its lookup
    expect(settled[0][1]).toBe(true);
    expect(tokens[0]).not.toBe(tokens[1]);                              // each jump its own
  });
  it("#5135 review: a chat holding its full 200 still announces each new reply once, and a replay of one it holds not at all", async () => {
    const store = await import("/ui/js/chat-store.js") as Mod;
    const announced: string[] = [];
    const st = store.createChatStore({ fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }), t: (k: string) => k, toast: () => {}, announce: (x: string) => announced.push(x), now: () => 1, setTimeout, confirm: () => {} });
    st.setCurrent("w");
    const msg = (id: number) => ({ boot: "bb", id, instance: "w", sender: "w", role: "agent", text: `m${id}`, ts: new Date(1_800_000_000_000 + id * 1000).toISOString() });
    for (let id = 1; id <= store.LIVE_HELD; id++) st.ingest(msg(id));
    const n = announced.length;
    st.ingest(msg(store.LIVE_HELD + 1));                               // full: the oldest goes, the new one comes
    expect(st.state.msgs.w).toHaveLength(store.LIVE_HELD);
    expect(announced.length).toBe(n + 1);
    st.ingest(msg(store.LIVE_HELD + 1));                               // the same row again (a replay)
    st.ingest(msg(150));                                               // one it holds
    expect(announced.length).toBe(n + 1);
  });
  it("run 6b / #5135 review: a reply still held keeps its tool history though its steps came before it; a turn whose reply went is not drawn", () => {
    const all = steps();
    const kinds = (rows: Mod[]) => groups.composeRows(rows, act.heldGroups(rows, groups.groupSteps(rows, all, { now: NOW, complete: true }))).map((r: Mod) => r.role === "activity" ? "activity" : r.role);
    // The oldest held row is the first reply (its person's message went): its steps are older than it, and still its own.
    const fromReply = ledger.slice(1);
    expect(Date.parse(fromReply[0].ts)).toBeGreaterThan(Math.min(...all.filter((x) => x.ts).map((x) => x.ts)));
    expect(kinds(fromReply)).toEqual(["activity", "agent", "user", "activity", "agent"]);
    // The first turn's reply went too: its group has no row to stand above, ended before the oldest held — not drawn.
    const second = ledger.slice(2);
    const raw = groups.groupSteps(second, all, { now: NOW, complete: true });
    const kept = act.heldGroups(second, raw);
    expect(kept.groups.length).toBeLessThan(raw.groups.length);
    expect(kept.groups.every((g: Mod) => g.rowKey || (g.to || g.ts) >= Date.parse(second[0].ts))).toBe(true);
    expect(kinds(second)).toEqual(["user", "activity", "agent"]);
    expect(act.heldGroups(ledger, groups.groupSteps(ledger, all, { now: NOW, complete: true })).groups).toHaveLength(2);
    const whole = groups.groupSteps(ledger, all, { now: NOW, complete: true });
    expect(act.heldGroups(ledger, whole)).toBe(whole);                     // nothing left out: the same object
  });
  it("sameGroup: equal scalars and the same step objects; a different step, field or count is a change", () => {
    const s1 = { id: "a" }, s2 = { id: "b" };
    const g = { key: "act:t:0", ended: true, items: [s1, s2], trailing: [], from: 1, to: 2 };
    expect(act.sameGroup(g, { ...g, items: [s1, s2], trailing: [] })).toBe(true);
    expect(act.sameGroup(g, { ...g, items: [s1, { id: "b" }] })).toBe(false);
    expect(act.sameGroup(g, { ...g, items: [s1] })).toBe(false);
    expect(act.sameGroup(g, { ...g, ended: false })).toBe(false);
    expect(act.sameGroup(g, { ...g, partial: true })).toBe(false);
    expect(act.sameGroup(g, null)).toBe(false);
  });
});
