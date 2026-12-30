/**
 * M-5936 (the user, iPhone: the open dashboard uses the battery): what a page that only stands open may do.
 * - An endless pulse is held and moved on by one slow timer (idle-work.js slowLoops): a running animation, steps() or not, makes the
 *   browser draw frame after frame. No timer while the page is hidden, or while nothing pulses.
 * - A repeating timer rests while the page is hidden, and catches up when it is shown (everyShown).
 * - The two lists below: a new endless animation, or a new repeating timer, has to say which kind it is.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error -- a JS module of the app, with no types
import { LOOP_STEP, everyShown, slowLoops } from "../src/ui/shared/idle-work.js";

const UI = join(import.meta.dirname, "..", "src", "ui");
const files = (ext: string) => (readdirSync(UI, { recursive: true }) as string[]).filter((f) => f.endsWith(ext) && !f.includes("vendor")).sort();
const read = (f: string) => readFileSync(join(UI, f), "utf8");

/** A document that can be hidden, with animations that can start and end. */
function fakePage() {
  const on = new Map<string, Set<(e?: any) => void>>(), all: any[] = [];
  const doc: any = {
    hidden: false, getAnimations: () => all.filter((a) => a.playState !== "idle"),
    addEventListener: (n: string, f: any) => { if (!on.has(n)) on.set(n, new Set()); on.get(n)!.add(f); }, removeEventListener: (n: string, f: any) => { on.get(n)?.delete(f); },
  };
  const tell = (n: string, e?: any) => { for (const f of [...(on.get(n) ?? [])]) f(e); };
  const start = (animationName: string, el: Record<string, unknown> = {}) => {
    const sets: number[] = [];
    const target: any = { isConnected: true, closest: () => null, checkVisibility: () => true, ...el, getAnimations: () => [a] };
    const a: any = { animationName, playState: "running", effect: { target }, sets, pause() { a.playState = "paused"; }, set currentTime(t: number) { sets.push(t); } };
    all.push(a); tell("animationstart", { animationName, target });
    return a;
  };
  return { doc, start, listeners: () => [...on.values()].reduce((n, s) => n + s.size, 0), hide(v: boolean) { doc.hidden = v; tell("visibilitychange"); } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("M-5936 the endless pulses move by one slow timer", () => {
  it("held as they start, five steps a second; no timer before the first and none after the last", () => {
    const p = fakePage(); slowLoops(p.doc);
    expect(vi.getTimerCount()).toBe(0);
    const a = p.start("pulse"), b = p.start("wb-pulse");
    expect([a.playState, b.playState, vi.getTimerCount()]).toEqual(["paused", "paused", 1]);
    a.sets.length = b.sets.length = 0;
    vi.advanceTimersByTime(1000);
    expect([a.sets, b.sets]).toEqual([[200, 400, 600, 800, 1000], [200, 400, 600, 800, 1000]]);
    a.playState = "idle"; b.effect.target.isConnected = false;                 // one looks otherwise now, the other's element went
    vi.advanceTimersByTime(200);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("each goes on from its own start: two agents that began at different times don't blink as one", () => {
    const p = fakePage(); slowLoops(p.doc); const first = p.start("pulse");
    vi.advanceTimersByTime(400); const second = p.start("pulse");
    expect([first.sets, second.sets]).toEqual([[0, 200, 400], [0]]);
    vi.advanceTimersByTime(400);
    expect([first.sets.at(-1), second.sets.at(-1), vi.getTimerCount()]).toEqual([800, 400, 1]);
  });

  it("a timer that comes early or late shows every step once; after a long gap it goes on where the time is", () => {
    const p = fakePage(); let tick = () => {}, at = 0; slowLoops(p.doc, { setTimer: ((f: () => void) => { tick = f; return 1; }) as any, clearTimer: () => {}, now: () => at });
    const a = p.start("pulse"); a.sets.length = 0;
    for (const t of [199, 401, 599, 803]) { at = t; tick(); }
    expect(a.sets).toEqual([200, 400, 600, 800]);
    at = 5000; tick(); expect(a.sets.at(-1)).toBe(5000);
  });

  it("a slower and a faster loop share one timer, each at its own pace (tf-shimmer: ten steps a second)", () => {
    const p = fakePage(); slowLoops(p.doc);
    const dot = p.start("pulse"), shimmer = p.start("tf-shimmer"); dot.sets.length = shimmer.sets.length = 0;
    vi.advanceTimersByTime(1000);
    expect([dot.sets.length, shimmer.sets.length, vi.getTimerCount()]).toEqual([5, 10, 1]);
  });

  it("M-5953: the shimmer over a running step moves five times a second, as the dots do", () => {
    const p = fakePage(); slowLoops(p.doc); const shimmer = p.start("wb-shimmer"); shimmer.sets.length = 0;
    vi.advanceTimersByTime(2400); expect(shimmer.sets).toEqual(Array.from({ length: 12 }, (_, i) => (i + 1) * 200));
  });

  it("the page hidden: no timer at all; shown again: on it goes", () => {
    const p = fakePage(); slowLoops(p.doc); const a = p.start("pulse");
    p.hide(true); a.sets.length = 0;
    vi.advanceTimersByTime(60_000);
    expect([vi.getTimerCount(), a.sets.length]).toEqual([0, 0]);
    p.start("pulse");                                                          // an agent starts to work while nobody looks
    expect(vi.getTimerCount()).toBe(0);
    p.hide(false);
    expect([vi.getTimerCount(), a.sets.length]).toEqual([1, 0]);
    vi.advanceTimersByTime(200); expect(a.sets, "on from where it stood").toEqual([200]);
  });

  it("one that can't be seen isn't moved: out of sight, or in a live block that is scrolled away", () => {
    const p = fakePage(); slowLoops(p.doc);
    const shut = p.start("pulse", { checkVisibility: () => false }), away = p.start("wb-shimmer", { closest: (s: string) => (s === ".act-off" ? {} : null) });
    vi.advanceTimersByTime(1000);
    expect([shut.sets, away.sets]).toEqual([[], []]);
  });

  it("other animations are left alone, one already there is held too, and a browser that can't say which run keeps them all", () => {
    const p = fakePage(), early = p.start("pulse"); slowLoops(p.doc);
    expect(early.playState).toBe("paused");
    expect(p.start("out-spin").playState).toBe("running");
    const old = fakePage(); old.doc.getAnimations = undefined; slowLoops(old.doc);
    expect([old.start("pulse").playState, old.listeners(), vi.getTimerCount()]).toEqual(["running", 0, 1]);
  });
});

describe("M-5936 a repeating timer rests while the page is hidden", () => {
  it("runs while shown; hidden: no timer; shown again: at once if a turn was missed, else at its next turn; stopped: nothing left", () => {
    const p = fakePage(); vi.stubGlobal("document", p.doc);
    let n = 0; const stop = everyShown(() => { n++; }, 1000);
    vi.advanceTimersByTime(3000); expect(n).toBe(3);
    p.hide(true); vi.advanceTimersByTime(60_000); expect([n, vi.getTimerCount()]).toEqual([3, 0]);
    p.hide(false); expect([n, vi.getTimerCount()]).toEqual([4, 1]);
    p.hide(true); vi.advanceTimersByTime(300); p.hide(false); expect(n).toBe(4);
    vi.advanceTimersByTime(1000); expect(n).toBe(5);
    stop(); expect([vi.getTimerCount(), p.listeners()]).toEqual([0, 0]);
  });

  it("begun while hidden: it waits; a lease's timer goes with the lease", async () => {
    const p = fakePage(); vi.stubGlobal("document", p.doc); p.doc.hidden = true;
    let n = 0; const held = new Set<unknown>();
    const lease = { interval: (f: () => void, ms: number) => { const t = setInterval(f, ms); held.add(t); return t; }, clear: (t: any) => { held.delete(t); clearInterval(t); }, on: (d: any, e: string, f: () => void) => { d.addEventListener(e, f); return () => d.removeEventListener(e, f); } };
    const stop = everyShown(() => { n++; }, 1000, lease);
    vi.advanceTimersByTime(5000); expect([n, held.size]).toEqual([0, 0]);
    p.hide(false); expect([n, held.size]).toEqual([1, 1]);
    stop(); expect([held.size, p.listeners()]).toEqual([0, 0]);
  });
});

/** Endless, but short: each runs only while something the person asked for is under way. */
const SPINNERS = ["out-spin", "out-indet", "usage-spin", "update-spin", "windows-cli-rotate", "oc-dash", "ot-cue"];
/** Timers that may go on while the page is hidden, or look at that a line further on, by file. A new one: use everyShown (idle-work.js), or say here why not. */
const TIMERS: Record<string, number> = {
  // the helpers themselves
  "shared/app-ctx.js": 2, "shared/idle-work.js": 2,
  // the live stream's fallback and a newer version's check: they work while hidden on purpose
  "shared/app-stream.js": 1, "shared/hub-build.js": 1,
  // something the person has under way: a sign-in, an install, an update, a test question, a window that opens
  "claude-setup-token.js": 1, "settings-discord.js": 1, "host-install.js": 1, "hub-self-update.js": 1, "hub-test-question.js": 1, "hub-welcome.js": 1, "panel-hub.js": 1, "page-share-dialog.js": 1, "setup-finish-card.js": 1, "shared/signin.js": 1, "shared/popout-handshake.js": 2, "shared/usage-dialog.js": 1,
  // the office's own clocks and timers
  "fleet-office-talk.js": 1, "fleet-office.js": 3, "fleet-test-room-dialogue.js": 1, "fleet-test-room.js": 2, "hub-room-office.js": 1, "office-share-page.js": 2,
  // Settings and Runtime pages, and what is open for a moment; not measured in M-5936
  "agent-runtime.js": 1, "fleet-task-flow.js": 1, "panel-runtimes.js": 1, "panel-windows-agent.js": 1, "panel-windows-cli.js": 1, "runtime-catalog.js": 1, "settings-devices.js": 1, "settings-guests.js": 1, "settings-hub-company-join.js": 1, "windows-cli-catalog.js": 1, "workspace-panel.js": 1, "shared/owner-css.js": 1, "shared/chat-thread.js": 1, "shared/panel-view.js": 2,
};

describe("M-5936 nothing new runs on without a word", () => {
  const rules = files(".css").flatMap((f) => [...read(f).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{[^{}]*?animation:\s*([\w-]+)[^;{}]*\binfinite\b[^{}]*\}/g)].map((m) => ({ f, sel: m[1].trim().replace(/\s+/g, " "), name: m[2] })));

  it("every endless animation is one of the slow loops, or a spinner that ends with its work", () => {
    expect(rules.length).toBeGreaterThan(15);
    expect(rules.filter((r) => !LOOP_STEP.has(r.name) && !SPINNERS.includes(r.name))).toEqual([]);
    expect([...LOOP_STEP.keys(), ...SPINNERS].filter((n) => !rules.some((r) => r.name === n)), "no name on the lists without a rule").toEqual([]);
  });

  it("with reduced motion every slow loop stands still", () => {
    const css = files(".css").map((f) => read(f).replace(/\/\*[\s\S]*?\*\//g, "")).join("\n");
    const blocks = (want: string) => { const out: string[] = []; for (let i = css.indexOf(want); i >= 0; i = css.indexOf(want, i + 1)) { let d = 0, j = css.indexOf("{", i); const from = j; do { if (css[j] === "{") d++; if (css[j] === "}") d--; j++; } while (d); out.push(css.slice(from, j)); } return out.join("\n").replace(/\s+/g, " "); };
    const reduce = blocks("(prefers-reduced-motion: reduce)"), only = blocks("(prefers-reduced-motion: no-preference)");
    const still = [...reduce.matchAll(/([^{}]+)\{[^{}]*animation: none/g)].flatMap((m) => m[1].split(/,(?![^(]*\))/).map((s) => s.trim()));
    const moves = rules.filter((r) => LOOP_STEP.has(r.name)).flatMap((r) => r.sel.split(/,(?![^(]*\))/).map((s) => s.trim())).filter((s) => !still.includes(s) && !only.includes(s));
    expect(moves).toEqual([]);
  });

  it("a phone's closed agent list: its dots have no animation", () => {
    expect(read("shared/app.css")).toContain(".shell:not(.sb-open) .sidebar .dot.busy { animation: none; }");
  });

  it("every repeating timer rests while the page is hidden, or is on the list", () => {
    const found: Record<string, number> = {};
    for (const f of files(".js")) for (const line of read(f).split("\n")) {
      if (!/\b(setInterval|interval)\(/.test(line.replace(/\/\/.*$/, "")) || /hidden|shown\(\)|everyShown/i.test(line)) continue;
      const name = relative(".", f); found[name] = (found[name] ?? 0) + 1;
    }
    expect(found).toEqual(TIMERS);
  });
});
