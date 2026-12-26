/**
 * M-5671: a kiro question taller than AgEnD's 36 rows could not be read: no buttons, no notice, and the agent waited. The
 * daemon now makes the window taller while such a question is open, and a menu nothing recognises is reported to a person.
 *
 * Real screens: tests/fixtures/kiro-long-question-5665 (kiro 3.3.0 and 3.14.0). The daemon's real scan and kiro's real
 * dialog table run against a stub window that shows the 36-row or the 120-row screen, by its size. No CLI, fleet or tmux.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The backend asks its CLI for its version: nothing real is started here.
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  execFileSync: () => "kiro-cli 3.14.0\n" }));

import { KiroBackend, kiroQuestionCutActive, readKiroQuestionCard } from "../src/backend/kiro.js";
import { Daemon, UNRECOGNISED_PROMPT_STABLE_MS } from "../src/daemon.js";
import { unrecognisedPromptShape } from "../src/unrecognised-prompt.js";

const DIR = new URL("./fixtures/kiro-long-question-5665/", import.meta.url);
const screen = (name: string) => readFileSync(new URL(`${name}.pane.txt`, DIR), "utf8");
const VERSIONS = ["3.3.0", "3.14.0"];
const IDLE = "› ask a question or describe a task ↵\n";

let dir: string;
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger } as any;
beforeEach(() => { vi.useFakeTimers(); dir = mkdtempSync(join(tmpdir(), "agend-5671-")); mkdirSync(join(dir, "inst")); });
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

function rig(version: string, opts: { grows?: boolean; noResize?: boolean } = {}) {
  const small = screen(`${version}-options-25-rows-36`), tall = screen(`${version}-options-25-rows-120`);
  const window = { rows: 36, open: true, text: null as string | null };
  const sizes: (number | null)[] = [], keys: string[] = [], cards: any[] = [], gone: any[] = [], parked: any[] = [];
  const d: any = new Daemon("k", {
    working_directory: dir, backend: "kiro", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
  } as any, join(dir, "inst"), false, new KiroBackend(join(dir, "inst")), undefined, logger);
  const read = async () => window.text ?? (!window.open ? IDLE : window.rows === 36 ? small : tall);
  const make = () => ({
    isWindowAlive: async () => true, capturePane: read, capturePaneWithHistory: read, getWindowId: () => "@1",
    sendSpecialKey: async (k: string) => { keys.push(k); return true; }, sendKeys: async (k: string) => { keys.push(k); return true; },
    pasteText: async (t: string) => { keys.push(t); return true; },
    ...(opts.noResize ? {} : { setTemporaryRows: async (rows: number | null) => { sizes.push(rows); if (opts.grows === false && rows) return false; window.rows = rows ?? 36; return true; } }),
  });
  d.tmux = make();
  d.on("remote_card", (e: any) => cards.push(e.card)); d.on("remote_card_gone", (e: unknown) => gone.push(e)); d.on("dialog_parked", (e: unknown) => parked.push(e));
  d.startErrorMonitor();
  return { d, window, sizes, keys, cards, gone, parked, make, poll: (n = 1) => vi.advanceTimersByTimeAsync(5_000 * n), stop: () => d.stopErrorMonitor?.() };
}

describe("a kiro question taller than the window", () => {
  it.each(VERSIONS)("%s: the 36-row screen is known as a question whose top is off the screen; the 120-row one is not", version => {
    const small = screen(`${version}-options-25-rows-36`), tall = screen(`${version}-options-25-rows-120`);
    expect(readKiroQuestionCard(small)).toBeNull();
    expect(kiroQuestionCutActive(small)).toBe(true);
    expect(kiroQuestionCutActive(tall)).toBe(false);
    expect(kiroQuestionCutActive(screen(`${version}-suboptions-25-rows-36`))).toBe(false);
  });

  it("is not one: text below the key hints, kiro's input row, no divider, fewer than two options", () => {
    const small = screen("3.14.0-options-25-rows-36").trimEnd(), rows = small.split("\n");
    expect(kiroQuestionCutActive(`${small}\nmore output`)).toBe(false);
    expect(kiroQuestionCutActive(`› earlier\n${small}`)).toBe(false);
    expect(kiroQuestionCutActive([...rows.slice(0, -2), rows.at(-1)].join("\n"))).toBe(false);
    expect(kiroQuestionCutActive(["some text", ...rows.slice(-2)].join("\n"))).toBe(false);
  });

  it.each(VERSIONS)("%s: the window grows, the whole question is offered, and the window goes back afterwards", async version => {
    const r = rig(version);
    await r.poll(4);
    expect(r.sizes).toEqual([120]);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0].options.map((o: { title: string }) => o.title).slice(0, 25)).toEqual(Array.from({ length: 25 }, (_, i) => `host ${String(i + 1).padStart(2, "0")}`));
    await r.poll(20);
    expect(r.sizes).toEqual([120]);            // it stays tall while the question is open
    r.window.open = false;
    await r.poll(1);
    expect(r.sizes).toEqual([120]);
    await r.poll(2);
    expect(r.sizes).toEqual([120, null]);
    expect(r.gone).toHaveLength(1);
    expect(r.keys).toEqual([]);
    r.stop();
  });

  it.each(VERSIONS)("%s, from the real run: 70 options don't fit 120 rows either; kiro idle again is no question", version => {
    const after = (name: string) => readFileSync(new URL(`./fixtures/kiro-question-window-5671/${version}-${name}.pane.txt`, import.meta.url), "utf8");
    expect(readKiroQuestionCard(after("opts70-tall"))).toBeNull();
    expect(kiroQuestionCutActive(after("opts70-tall"))).toBe(true);
    expect(kiroQuestionCutActive(after("opts25-back"))).toBe(false);
    expect(unrecognisedPromptShape(after("opts25-back"))).toBeNull();
  });

  it("one unreadable scan in between does not shrink it", async () => {
    const r = rig("3.14.0");
    await r.poll(2);
    r.window.text = "half a frame"; await r.poll(1);
    r.window.text = null; await r.poll(3);
    expect(r.sizes).toEqual([120]);
    r.stop();
  });

  it.each([["the window will not grow", { grows: false }], ["this kind of window can't be resized", { noResize: true }]])("%s: a person is told", async (_why, opts) => {
    const r = rig("3.14.0", opts);
    await r.poll(6);
    expect(r.cards).toEqual([]);
    expect(r.sizes).toEqual("noResize" in opts ? [] : [120]);       // asked once, not at every scan
    expect(r.parked).toHaveLength(1);
    expect(r.parked[0].description).toContain("too long for its window");
    expect(r.keys).toEqual([]);
    r.stop();
  });

  it("a new window starts at its own size: the old one's is not put back", async () => {
    const r = rig("3.14.0");
    await r.poll(3);
    r.window.open = false; r.window.rows = 36; r.d.tmux = r.make();
    await r.poll(4);
    expect(r.sizes).toEqual([120]);
    r.stop();
  });
});

describe("a menu nothing recognises", () => {
  const menu = (hints: string) => ["Pick what to do with the thing", "", "   First", "", " ❯ Second", "", hints].join("\n");
  it.each(["esc to cancel · ↑↓ to navigate · ↵ to submit", "↑/↓ Navigate · enter Select", "Enter to select · ↑/↓ to move · Esc to interrupt"])("its key hints are enough: %s", hints => {
    expect(unrecognisedPromptShape(menu(hints))?.kind).toBe("hints");
  });
  it("not from hints that are not the last row, or half of them", () => {
    expect(unrecognisedPromptShape(`${menu("esc to cancel · ↑↓ to navigate · ↵ to submit")}\nDone.`)).toBeNull();
    expect(unrecognisedPromptShape(menu("↑↓ history"))).toBeNull();
    expect(unrecognisedPromptShape(menu("press enter to continue"))).toBeNull();
  });
  it("is reported once after a minute, and never answered; not while kiro's input row is on screen", async () => {
    const r = rig("3.14.0", { noResize: true });
    r.window.text = `${IDLE}${menu("esc to cancel · ↑↓ to navigate · ↵ to submit")}`;
    await r.poll(20);
    expect(r.parked).toEqual([]);
    r.window.text = menu("esc to cancel · ↑↓ to navigate · ↵ to submit");
    await r.poll(5);
    expect(r.parked).toEqual([]);
    await vi.advanceTimersByTimeAsync(UNRECOGNISED_PROMPT_STABLE_MS);
    expect(r.parked).toHaveLength(1);
    expect(r.parked[0]).toMatchObject({ unrecognised: true });
    expect(r.keys).toEqual([]);
    r.stop();
  });
  it("fixtures of the real question are all covered by one reader or the other", () => {
    for (const f of readdirSync(DIR).filter(n => n.endsWith(".pane.txt"))) {
      const pane = readFileSync(new URL(f, DIR), "utf8");
      expect(Number(readKiroQuestionCard(pane) !== null) + Number(kiroQuestionCutActive(pane)), f).toBe(1);
    }
  });
});
