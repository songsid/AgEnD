/**
 * M-4321 (user 12/10): switching the web chat back to an idle Claude agent flashed "working". The page keeps each agent's
 * steps between showings (observeActivity's memory). Left mid-turn and shown again after the turn ended, the held steps
 * (no `turn_end` yet) were drawn as the live group, spinner and all, until the first read after the switch brought the end.
 *
 * Now: steps held from an earlier showing are stale until that first read answers. While stale, an unfinished turn is live
 * only if the page knows the agent is busy (its execution state, from the stream). A real turn still shows at once, and
 * after the read the steps are what they say, as before.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";
import { installDom } from "./helpers/mini-dom.js";

type Mod = any;
let act: Mod, groups: Mod;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  act = await import("/ui/js/chat-activity.js");
  groups = await import("/ui/js/chat-activity-groups.js");
  base.restore();
});
let pg: AppPage | null = null;
afterEach(async () => { await pg?.unmount(); pg?.restore(); pg = null; act.forgetActivity(); });

const answer = (o: Record<string, unknown> = {}) => ({ enabled: true, instance: "w", backend: "claude-code", supported: true, thinking: false, cwd: "/srv/w", home: "/home/me", key: "1-2", steps: [], events: [], before: null, after: 100, ev: 0, ...o });
const MID_TURN = [{ id: "u", turn: "t", ts: 1, kind: "user", body: "go" }, { id: "a", turn: "t", ts: 2, kind: "tool", tool: "Bash", status: "running" }];
const ENDED = [{ id: "a", turn: "t", ts: 2, kind: "tool", tool: "Bash", status: "done" }, { id: "e", turn: "t", ts: 3, kind: "turn_end" }];

/** A feed whose reads answer only when `release()` is called: the window between a switch back and its first read. */
function feedFor(opts: { busy?: () => boolean } = {}) {
  const pending: Array<(v: unknown) => void> = [];
  const fetcher = vi.fn(() => new Promise((resolve) => { pending.push(resolve); }));
  const changed = vi.fn();
  const feed = act.observeActivity("w", { fetcher, changed, streamOn: () => () => {}, setTimer: () => ({}), clearTimer: () => {}, shown: () => true,
    working: opts.busy ?? (() => false) });
  const answerNext = async (body: Record<string, unknown>) => { await settle(); pending.shift()!({ ok: true, status: 200, json: async () => structuredClone(body) }); await settle(); };
  return { feed, fetcher, answerNext, changed };
}
// A reply call still running (or just sent) whose message row is not in the ledger yet: the reply-wait live group.
const REPLY_WAIT = [{ id: "u", turn: "t", ts: 1, kind: "user", body: "go" }, { id: "b", turn: "t", ts: 2, kind: "tool", tool: "Bash", status: "done" },
  { id: "r", turn: "t", ts: 3, kind: "tool", tool: "mcp__agend__reply", status: "running", anchor: { replyText: "Done." } }];
const liveOf = (rows: any[]) => rows.filter((r) => r.role === "activity" && r.group.level === "live").map((r) => r.group.items.map((x: any) => `${x.id}:${x.status ?? x.kind}`));

describe("M-4321 a chat shown again draws its held steps as they were, not as a turn running now", () => {
  it("restoring a running step from a cursor skips motion until the next live increment", async () => {
    pg = page();
    const first = feedFor();
    first.feed.start();
    await first.answerNext(answer({ steps: MID_TURN, after: 10 }));
    first.feed.stop();
    const again = feedFor({ busy: () => true });
    again.feed.start();
    try {
      expect(liveOf(again.feed.compose([]))).toEqual([["a:running"]]);
      expect(again.fetcher.mock.calls[0]).toContainEqual(expect.stringContaining("after=10"));
      const second = { ...MID_TURN[1], id: "b", ts: 3 };
      await again.answerNext(answer({ steps: [ENDED[0], second], after: 20 }));
      expect(again.changed).toHaveBeenCalledExactlyOnceWith(false);
      again.feed.nudge();
      await again.answerNext(answer({ steps: [{ ...second, status: "done" }], after: 30 }));
      expect(again.changed).toHaveBeenLastCalledWith(true);
    } finally { again.feed.stop(); }
  });
  it("left mid-turn, shown again while idle: no live group before the first read; the read's turn_end closes it", async () => {
    pg = page(); (pg.document as any).body.dataset.chatActivity = "1";
    const first = feedFor();
    first.feed.start();
    await first.answerNext(answer({ steps: MID_TURN, after: 10 }));
    expect(liveOf(first.feed.compose([]))).toEqual([["a:running"]]);     // read this showing: the unfinished turn is live
    first.feed.stop();                                                   // switched to another agent

    const again = feedFor();                                             // switched back; the agent finished meanwhile
    again.feed.start();
    expect(again.fetcher).toHaveBeenCalledTimes(1);                      // the read after the cursor is on its way…
    expect(liveOf(again.feed.compose([]))).toEqual([]);                  // …and meanwhile nothing says it is working
    expect(again.feed.compose([]).some((r: any) => r.role === "activity")).toBe(true);   // the held steps are still drawn (ended)
    await again.answerNext(answer({ steps: ENDED, after: 20 }));
    expect(liveOf(again.feed.compose([]))).toEqual([]);
  });

  it("a real turn still shows at once: busy (the stream's execution state) keeps the held unfinished turn live", async () => {
    pg = page(); (pg.document as any).body.dataset.chatActivity = "1";
    const first = feedFor();
    first.feed.start();
    await first.answerNext(answer({ steps: MID_TURN, after: 10 }));
    first.feed.stop();
    const again = feedFor({ busy: () => true });
    again.feed.start();
    expect(liveOf(again.feed.compose([]))).toEqual([["a:running"]]);
  });

  it("after the first read the steps are what they say: still unfinished, it is live again, busy or not", async () => {
    pg = page(); (pg.document as any).body.dataset.chatActivity = "1";
    const first = feedFor();
    first.feed.start();
    await first.answerNext(answer({ steps: MID_TURN, after: 10 }));
    first.feed.stop();
    const again = feedFor();
    again.feed.start();
    expect(liveOf(again.feed.compose([]))).toEqual([]);
    await again.answerNext(answer({ steps: [], after: 10 }));            // nothing new: the turn has not ended
    expect(liveOf(again.feed.compose([]))).toEqual([["a:running"]]);
  });

  it("another view's feed kept the steps current meanwhile: shown again, they are not stale", async () => {
    pg = page(); (pg.document as any).body.dataset.chatActivity = "1";
    const keeper = feedFor();                                            // e.g. the task card's page, still open
    keeper.feed.start();
    await keeper.answerNext(answer({ steps: MID_TURN, after: 10 }));
    const chat = feedFor();
    chat.feed.start();
    expect(liveOf(chat.feed.compose([]))).toEqual([["a:running"]]);
    chat.feed.stop(); keeper.feed.stop();
  });

  it("the reply-wait branch too (Prism P2): held steps with a reply whose row is missing are not live while idle", async () => {
    const at = (o: Record<string, unknown>) => groups.groupSteps([], REPLY_WAIT, { now: 4, complete: true, ...o }).live;
    expect(at({ stale: true, busy: false })).toBeNull();                          // held, idle: nothing waits for a row
    expect(at({ stale: false, busy: false })?.level).toBe("live");                // read this showing: the existing placement
    expect(at({ stale: true, busy: true })?.level).toBe("live");                  // busy: the existing placement
    expect(at({})?.level).toBe("live");                                           // the task pages' callers pass no `stale`: unchanged
    const held = groups.groupSteps([], REPLY_WAIT, { now: 4, complete: true, stale: true, busy: false });
    expect(held.groups.map((g: any) => [g.level, g.ended, g.items.map((x: any) => x.id)])).toEqual([["none", true, ["b"]]]);
  });

  it("through the feed: a held first read with a missing reply row shows no live block until the read; after it, the existing placement", async () => {
    pg = page(); (pg.document as any).body.dataset.chatActivity = "1";
    const first = feedFor();
    first.feed.start();
    await first.answerNext(answer({ steps: REPLY_WAIT, after: 10 }));
    expect(liveOf(first.feed.compose([]))).toEqual([["b:done"]]);
    first.feed.stop();
    const again = feedFor();
    again.feed.start();
    expect(liveOf(again.feed.compose([]))).toEqual([]);                         // the first read after the switch is held
    await again.answerNext(answer({ steps: [], after: 10 }));
    expect(liveOf(again.feed.compose([]))).toEqual([["b:done"]]);                // read: the reply still waits for its row
    again.feed.stop();
    const busyAgain = feedFor({ busy: () => true });
    busyAgain.feed.start();
    expect(liveOf(busyAgain.feed.compose([]))).toEqual([["b:done"]]);            // busy: live at once
  });
});
