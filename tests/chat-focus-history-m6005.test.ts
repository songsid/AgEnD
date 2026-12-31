/**
 * M-6005 (the user, 2027-01-01): after Focus was switched on and off while the agent worked, the tool-history rows all stood at the
 * bottom of the chat, under the last message, until F5. Through the real chat panel, store and transcript parser:
 * - The steps held begin after a call whose result is too long to read whole (an image): only its start is read, which has no time.
 *   The group it opens had no time either, and every group after it in the queue waited behind it, to the end.
 * - It took Focus to see it: with most rows hidden the chat reads older messages, and then holds the time that group is from.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { fire, installDom, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";
import { ClaudeStepParser } from "../src/log-steps.js";

const T0 = Date.parse("2026-12-31T08:00:00.000Z"), at = (min: number, s = 0) => new Date(T0 + min * 60_000 + s * 1000).toISOString();
const row = (id: number, min: number, role: string, text: string, more: object = {}) => ({ boot: "b", id, instance: "w", sender: role === "agent" ? "w" : "Alex", role, text, ts: at(min), ...more });
const cross = (id: number, min: number) => row(id, min, "status", `Leader → w: job ${id}`, { sender: "Leader", crossInstance: true });
const OLDER = [row(1, 0, "user", "first question"), row(2, 5, "agent", "first answer"), cross(3, 40), cross(4, 55), cross(5, 70)];
const NEWEST = [row(10, 100, "agent", "the report"), cross(11, 120), row(12, 400, "user", "anything since?")];

/** A turn of the transcript: its prompt, `n` calls 10 s apart, and its end. `open`: still running. */
let made = 0;
const turn = (min: number, n: number, open = false) => {
  const rec = (o: object, s: number) => JSON.stringify({ ...o, timestamp: at(min, s) }), id = ++made;
  return [rec({ type: "user", uuid: `turn-${id}`, message: { role: "user", content: `prompt ${id}` } }, 0),
    ...Array.from({ length: n }, (_, i) => [rec({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${id}-${i}`, name: "Bash", input: { command: "ls" } }] } }, i * 10 + 1),
      rec({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${id}-${i}`, content: "ok" }] } }, i * 10 + 5)]).flat(),
    ...(open ? [] : [rec({ type: "system", subtype: "turn_duration" }, n * 10)])];
};
/** What the chat holds: the window starts at a long result (its call lies before it), then the rest of that turn; two turns; one; the turn under way. */
function steps() {
  made = 0; const p = new ClaudeStepParser({}), head = `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"before","content":"${"A".repeat(4000)}`;
  p.push({ at: 0, head, bytes: 900_000, complete: true, offset: 0 } as never, 0);
  [...turn(30, 2).slice(1), ...turn(45, 3), ...turn(60, 4), ...turn(110, 5), ...turn(400, 1, true)].forEach((r, i) => p.push(r, 1000 * (i + 1)));
  return p.steps;
}

let panel: any, act: any, appStore: any, current: AppPage | null = null, olderReads: string[] = [], olderAnswer: (() => Promise<object>) | null = null;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  // @ts-expect-error — a JS module of the app, with no types
  panel = await import("../src/ui/panel-chat.js"); act = await import("/ui/js/chat-activity.js"); ({ appStore } = await import("/assets/app-store.js"));
  const older = async (url: string) => { olderReads.push(url); return { ok: true, status: 200, json: async () => olderAnswer ? await olderAnswer() : { messages: OLDER.map(r => ({ ...r })), more: false } }; };
  panel.boot({ stream: { on() {} }, boot: {}, deps: { fetch: (url: string) => url.startsWith("/ui/history/older") ? older(url) : new Promise(() => {}) } });
  appStore.set({ ready: true, instances: [{ name: "w", status: "running", backend: "claude-code" }], streamOn: () => () => {} });
  base.restore();
});
afterEach(async () => {
  panel.setFocus(false); await current?.unmount(); panel.forgetKeptThreads(); act.forgetActivity(); panel.store.state.msgs.w = []; delete panel.store.state.paging.w; olderReads = []; olderAnswer = null;
  current?.restore(); current = null;
});
async function open() {
  globalThis.fetch = (async (url: string) => url.startsWith("/ui/steps") ? { ok: true, status: 200, json: async () => ({ enabled: true, instance: "w", backend: "claude-code", supported: true, level: "standard", thinking: false, key: "1-1", steps: structuredClone(steps()), events: [], ev: 0, before: 0, after: 9_000_000 }) } : new Promise(() => {})) as never;
  current = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_tour_done: "1" } }); (current.document as any).body.dataset.chatActivity = "1";
  panel.store.state.msgs.w = NEWEST.map(r => ({ ...r })); panel.store.applyActivity({ instance: "w", state: "working" });
  await current.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "one" })); await settle(); await settle();
  return current.document as any;
}
/** The thread, top to bottom: a message by its id, a block by how many tools it holds (`live`: the one under way). */
const shown = (doc: any) => [...doc.querySelector(".thread").children].filter((n: any) => !n.hidden).map((n: any) => n.classList.contains("activity-row")
  ? `${n.querySelector(".act-block").classList.contains("live") ? "live " : ""}${/(\d+) tools?/.exec(n.textContent)?.[1]} tools` : [...OLDER, ...NEWEST].find(m => n.textContent.includes(m.text))?.id ?? n.textContent);
const wait = async (test: () => boolean) => { for (let i = 0; i < 100 && !test(); i++) await settle(5); expect(test()).toBe(true); };

describe("M-6005 tool history stays between the messages it belongs to", () => {
  const ALL = [1, 2, "3 tools", 3, "3 tools", 4, "4 tools", 5, 10, "5 tools", 11, 12, "live 1 tools"];
  it("Focus on and off while the agent works: older messages were read, and every row is in its place", async () => {
    const doc = await open(); expect(shown(doc)).toEqual([10, "5 tools", 11, 12, "live 1 tools"]);
    panel.setFocus(true); await wait(() => olderReads.length === 1 && shown(doc).includes(1)); expect(shown(doc)).toEqual([1, 2, 10, 12]);
    panel.setFocus(false); await settle(20); expect(shown(doc)).toEqual(ALL);
    for (const on of [true, false, true, false]) { panel.setFocus(on); await settle(10); } expect(shown(doc)).toEqual(ALL);
  });
  it("the same rows with the history already read, before Focus is touched", async () => {
    const doc = await open(); await panel.store.loadOlder("w"); await settle(20); expect(shown(doc)).toEqual(ALL);
    panel.setFocus(true); await settle(10); panel.setFocus(false); await settle(20); expect(shown(doc)).toEqual(ALL);
  });
  it("a long chat: filling the screen under Focus never unloads the newest messages", async () => {
    const doc = await open(), many = Array.from({ length: 950 }, (_, i) => ({ ...cross(1000 + i, 75), text: `Leader → w: held ${i}` }));
    panel.store.state.msgs.w = [...many, ...NEWEST.map(r => ({ ...r }))]; panel.setFocus(true); await settle(30);
    expect([olderReads.length, panel.store.pagingState("w").detached, shown(doc)]).toEqual([0, false, [10, 12]]);
    panel.setFocus(false); await settle(30); expect(shown(doc).slice(-5)).toEqual([10, "5 tools", 11, 12, "live 1 tools"]);
  });
  const held = (n: number) => [...Array.from({ length: n - NEWEST.length }, (_, i) => ({ ...cross(1000 + i, 75), text: `Leader → w: held ${i}` })), ...NEWEST.map(r => ({ ...r }))];
  const older100 = () => Array.from({ length: 100 }, (_, i) => ({ ...cross(200 + i, 1), text: `Leader → w: older ${i}` }));
  it("…nor when a message comes while that page is on its way: the page is left, and can be read later", async () => {
    const doc = await open(); let send!: (v: object) => void; olderAnswer = () => new Promise(done => { send = done; });
    panel.store.state.msgs.w = held(900); panel.store.state.paging.w = { olderMore: true }; panel.setFocus(true); await wait(() => olderReads.length === 1 && !!send);
    panel.store.ingest({ ...row(5000, 401, "agent", "just now"), instance: "w" }); await settle(5); send({ messages: older100(), more: false }); await settle(30);
    expect(panel.store.pagingState("w")).toEqual({ olderMore: true, detached: false }); expect([panel.store.state.msgs.w.length, panel.store.state.msgs.w.at(-1).text]).toEqual([901, "just now"]);
    expect(doc.querySelector(".thread").textContent).toContain("just now");
  });
  it("…nor when the browser moves the shrunken thread to its top; the reader's own scroll there still reads on", async () => {
    const doc = await open(), scroller = doc.querySelector(".thread").closest(".scroller"); olderAnswer = async () => ({ messages: older100(), more: true });
    panel.store.state.msgs.w = held(950); panel.store.state.paging.w = { olderMore: true }; panel.setFocus(true); await settle(30); expect(shown(doc)).toEqual([10, 12]);
    scroller.scrollTop = 0; fire(scroller, "scroll"); await settle(30); expect([olderReads.length, panel.store.pagingState("w").detached]).toEqual([0, false]);
    Object.defineProperty(scroller, "scrollHeight", { value: 5000, configurable: true }); Object.defineProperty(scroller, "clientHeight", { value: 500, configurable: true });
    fire(scroller, "wheel"); scroller.scrollTop = 0; fire(scroller, "scroll"); await wait(() => olderReads.length === 1);
  });
  it("scrolled back past an unloaded newest end: what the agent did after it isn't heaped under the last message held", async () => {
    const doc = await open(), many = Array.from({ length: 998 }, (_, i) => ({ ...cross(1000 + i, 75), text: `Leader → w: held ${i}` }));
    panel.store.state.msgs.w = [...many, ...NEWEST.map(r => ({ ...r }))]; await panel.store.loadOlder("w"); await settle(30);   // the reader's own scroll to the top
    expect(panel.store.pagingState("w").detached).toBe(true); const rows = shown(doc);
    expect(String(rows.at(-1))).toContain("held"); expect(rows.filter((x: any) => / tools$/.test(x))).toEqual(["3 tools", "3 tools", "4 tools"]);
  });
});
describe("M-6005 steps with no time", () => {
  let groups: any; const step = (id: string, t: string, min: number | null) => ({ id, turn: t, kind: "tool", tool: "Bash", status: "done", ts: min === null ? 0 : T0 + min * 60_000 });
  const end = (t: string, min: number | null) => ({ id: `e${t}`, turn: t, kind: "turn_end", ts: min === null ? 0 : T0 + min * 60_000 }), rows = [row(1, 10, "user", "a"), row(2, 20, "user", "b"), row(3, 30, "user", "c")];
  const order = (steps: object[]) => groups.composeRows(rows, groups.groupSteps(rows, steps, { now: T0 + 1e9, complete: true })).map((r: any) => r.role === "activity" ? r.group.turn : r.id);
  beforeAll(async () => { groups = await import("/ui/js/chat-activity-groups.js" as string); });
  it("a group is where its first step with a time is, and says when it began and ended", () => {
    const steps = [step("1", "A", null), step("2", "A", 12), step("3", "A", 14), step("4", "A", null), end("A", 15)]; expect(order(steps)).toEqual([1, "A", 2, 3]);
    expect(groups.groupSteps(rows, steps, { now: T0 + 1e9 }).groups[0]).toMatchObject({ ts: T0 + 12 * 60_000, from: T0 + 12 * 60_000, to: T0 + 14 * 60_000 });
  });
  it("one with no time at all stands just before the next that has one, else at the end, and holds nobody back", () => {
    expect(order([step("1", "A", null), end("A", null), step("2", "B", 12), end("B", 13), step("3", "C", 22), end("C", 23)])).toEqual([1, "A", "B", 2, "C", 3]);
    expect(order([step("1", "B", 12), end("B", 13), step("2", "Z", null), end("Z", null)])).toEqual([1, "B", 2, 3, "Z"]);
  });
});
