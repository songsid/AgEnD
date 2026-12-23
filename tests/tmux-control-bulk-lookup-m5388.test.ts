import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TmuxControlClient } from "../src/tmux-control.js";
import { TmuxReadError, tmuxReadArgs, type TmuxReadQuery } from "../src/tmux-read.js";

/**
 * M-5388: after a reconnect every window's pane was a question of its own. On 2026-12-23 some of 57 were lost and others
 * not, and the lost agents took no messages. Now it is one question for all of them, and so is the retry; a window AgEnD
 * just created needs none, because tmux names its pane then.
 *
 * The real TmuxControlClient with its tmux read replaced by a stub: no tmux server, no control process, no fleet.
 */
const RETRY_MS = 5_000;
type Internals = {
  registeredWindows: Set<string>; registrationTokens: Map<string, number>; lostWindows: Map<string, unknown>; paneToWindow: Map<string, string>;
  resolveRetries: Map<string, unknown>; mono: () => number; attachment: { retired: boolean } | null;
  resolvePanes(windowIds: readonly string[]): Promise<void>; resetPaneObservations(): void; parseLine(line: string): void;
};
const clients: TmuxControlClient[] = [];
const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from);
const list = (ids: readonly number[]) => ids.map(i => `@${i} %${i + 500}\n`).join("");
const failed = (kind: TmuxReadError["kind"]) => new TmuxReadError(kind, "stub");

function client(answer: (query: TmuxReadQuery, call: number) => string | TmuxReadError | Promise<string>) {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const c = new TmuxControlClient("audit-session", 2_000, logger as never); clients.push(c);
  const internals = c as unknown as Internals;
  internals.mono = () => performance.now();
  const queries: TmuxReadQuery[] = [];
  (c as unknown as { read(q: TmuxReadQuery): Promise<string> }).read = async query => {
    queries.push(query);
    const a = await answer(query, queries.length);
    if (typeof a !== "string") throw a;
    return a;
  };
  /** What the ready line of a new connection does. */
  const reconnect = () => { internals.resetPaneObservations(); return internals.resolvePanes([...internals.registeredWindows]); };
  const register = (ids: readonly number[]) => { for (const i of ids) { internals.registeredWindows.add(`@${i}`); internals.registrationTokens.set(`@${i}`, i); } };
  const known = () => [...internals.paneToWindow.values()].map(id => Number(id.slice(1))).sort((a, b) => a - b);
  return { c, internals, logger, queries, reconnect, register, known };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] }); });
afterEach(() => { for (const c of clients.splice(0)) c.stop(); vi.useRealTimers(); });

describe("one question for all windows", () => {
  it("asks tmux for the session's panes, windows named", () => {
    expect(tmuxReadArgs({ kind: "panes", session: "agend" })).toEqual(["list-panes", "-s", "-t", "agend", "-F", "#{window_id} #{pane_id}"]);
  });

  it("a reconnect with 100 windows is one read, and knows each window's own pane", async () => {
    const t = client(() => list(range(110)));                        // ten windows that are nobody's agent, too
    t.register(range(100));
    await t.reconnect();
    expect(t.queries).toEqual([{ kind: "panes", session: "audit-session" }]);
    expect(t.known()).toEqual(range(100));
    expect(t.internals.paneToWindow.get("%542")).toBe("@42");
    expect(vi.getTimerCount(), "nothing to ask again").toBe(0);
  });

  it("a slow tmux loses all or none: every window is asked for again in one read, and one line says so", async () => {
    const t = client((_q, call) => call <= 3 ? failed("timeout") : list(range(100)));
    t.register(range(100));
    await t.reconnect();
    expect([t.known(), t.c.isIdle("@1"), t.c.isIdle("@100")]).toEqual([[], false, false]);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(t.queries).toHaveLength(4);
    expect(t.known()).toEqual(range(100));
    expect(t.internals.lostWindows.size, "a slow computer is not a missing window").toBe(0);
    expect(t.logger.warn).toHaveBeenCalledTimes(1);
    expect(t.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ windows: 100, reason: "timeout" }), expect.stringContaining("lookup keeps failing"));
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(t.queries, "and no more once they are known").toHaveLength(4);
  });

  it("only the windows still unknown are asked for again, and one that is gone ends as lost, with no timer left", async () => {
    const t = client(q => q.kind === "panes" ? list([1, 2, 4]) : failed("command"));
    t.register(range(4));
    await t.reconnect();
    expect(t.known()).toEqual([1, 2, 4]);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 4);
    // Left out of the list, it is asked for by itself at once, and twice more: three times tmux says it isn't there.
    expect(t.queries.slice(1)).toEqual(Array(3).fill({ kind: "pane", session: "audit-session", window: "@3", field: "id" }));
    expect([...t.internals.lostWindows.keys()]).toEqual(["@3"]);
    expect([t.internals.registeredWindows.has("@3"), vi.getTimerCount()]).toEqual([false, 0]);
  });

  it("a window with several panes keeps its first; lines that name no window are ignored", async () => {
    const t = client(() => "@1 %7\n@1 %8\nnonsense\n@2 %9\n");
    t.register([1, 2]);
    await t.reconnect();
    expect([...t.internals.paneToWindow]).toEqual([["%7", "@1"], ["%9", "@2"]]);
  });

  it("a window the list left out, and which has two panes, is known by its first one, so its output counts", async () => {
    const t = client(q => q.kind === "panes" ? list([1, 3]) : "%7\n%8\n");
    t.register([1, 2, 3]);
    await t.reconnect();
    expect(t.internals.paneToWindow.get("%7")).toBe("@2");
    expect([...t.internals.paneToWindow.keys()].every(id => /^%\d+$/.test(id)), "never a whole list as one pane").toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);                        // long past the grace after the reconnect
    expect(t.c.isIdle("@2")).toBe(true);
    t.internals.parseLine("%output %7 working");
    expect(t.c.isIdle("@2"), "it is printing").toBe(false);
  });

  it("a lost window that comes back with two panes is known by its first one too", async () => {
    const t = client((_q, call) => call <= 3 ? failed("command") : "%7\n%8\n");
    t.register([2]);
    await t.reconnect(); await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect([...t.internals.lostWindows.keys()]).toEqual(["@2"]);
    await vi.advanceTimersByTimeAsync(RETRY_MS + 1);
    t.c.isIdle("@2"); await vi.advanceTimersByTimeAsync(0);           // the question that tries a lost window again
    expect([...t.internals.paneToWindow]).toEqual([["%7", "@2"]]);
    await vi.advanceTimersByTimeAsync(5_000); t.internals.parseLine("%output %7 working");
    expect(t.c.isIdle("@2")).toBe(false);
  });

  it.each([["empty", "\n"], ["malformed", "no windows here\n%7\n"], ["a session-level command error", failed("command")], ["a full queue", failed("limit")]] as const)
  ("answers that prove nothing (%s) never drop a window, however many: the next good one names them all, with nobody asking", async (_name, answer) => {
    const t = client((_q, call) => call <= 5 ? answer : list([1, 2, 3]));
    t.register([1, 2, 3]);
    await t.reconnect(); await vi.advanceTimersByTimeAsync(RETRY_MS * 4);
    expect([t.known(), t.internals.lostWindows.size, t.internals.registeredWindows.size]).toEqual([[], 0, 3]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(t.known()).toEqual([1, 2, 3]);
    expect(t.queries).toEqual(Array(6).fill({ kind: "panes", session: "audit-session" }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a live window left out of three lists is not dropped: its own lookup finds it", async () => {
    const t = client(q => q.kind === "panes" ? list([1, 3]) : "%502\n");
    t.register([1, 2, 3]);
    for (let i = 0; i < 3; i++) await t.reconnect();
    expect([t.known(), t.internals.lostWindows.size]).toEqual([[1, 2, 3], 0]);
  });

  it("an answer that comes late counts only for windows still registered as asked, and for the same connection", async () => {
    let release!: (s: string) => void;
    const t = client((_q, call) => call === 1 ? new Promise<string>(r => { release = r; }) : list([9]));
    t.register([1, 2, 3]);
    const asked = t.reconnect();
    t.c.unregisterWindow("@1");
    t.internals.registrationTokens.set("@2", 99);                    // registered anew meanwhile
    release(list([1, 2, 3])); await asked;
    expect(t.known()).toEqual([3]);
    const u = client((_q, call) => call === 1 ? new Promise<string>(r => { release = r; }) : list([1, 2]));
    u.register([1, 2]);
    const old = u.reconnect();
    u.internals.attachment = { retired: false };                     // another connection took over: it asks itself
    release(list([1, 2])); await old;
    expect([u.known(), vi.getTimerCount()]).toEqual([[], 0]);
    u.internals.attachment = null;
  });
});

describe("a window AgEnD just created", () => {
  it("is known from the pane tmux named, without a read", async () => {
    const t = client(() => failed("timeout"));
    t.internals.resetPaneObservations();
    await t.c.registerWindow("@7", "%70");
    expect([t.queries, t.internals.paneToWindow.get("%70"), vi.getTimerCount()]).toEqual([[], "@7", 0]);
    expect(t.c.isIdle("@7"), "known, but not yet silent long enough").toBe(false);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(t.c.isIdle("@7")).toBe(true);
  });

  it("is looked up as before when the pane is not named, or is no pane id", async () => {
    const t = client(() => "%70\n");
    await t.c.registerWindow("@7"); await t.c.registerWindow("@7", "garbage");
    expect(t.queries).toEqual(Array(2).fill({ kind: "pane", session: "audit-session", window: "@7", field: "id" }));
  });
});
