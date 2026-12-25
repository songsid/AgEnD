/**
 * M-5538: agy lists its running work under the input box, at most three rows, then how many more there are. #5345 taught
 * the box reader the rows of commands and timers; a subagent's row or the count made the whole screen unreadable, so every
 * message was refused for as long as the work ran, and nobody was told. The rows here have the shape of real 1.6.x screens;
 * fixtures/agy-1.6.4-m5538 are real ones, from scripts/manual/agy-version-audit/m5538-rig.sh.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AntigravityBackend, agyInputDraft, readAgyInputBox, readAgyTakenMarkers } from "../src/backend/antigravity.js";
import { Daemon } from "../src/daemon.js";

const RULE = "─".repeat(120), FOOTER = "Context 18% used";
const COMMAND = "  ● [14:47:33] sleep 900 && echo done running";
const LONG = "  ● [14:47:33] cd /srv/project && nice npm run build -- --mode production --log-level error --out-dir dist/we... running";
const TIMER = "  ● [15:18:59] 20m timer running";
const SUB = "  ● Reader(check: the docs and the examples) · Gemini 3.8 Flash  Reading the first chapter of the guide ... · 4m37s";
const SUB_NEW = "  ● Reader(check: the docs) · Gemini 3.8 Flash  Working · 2s";
const SUB_LONG = "  ● Reader(check: the docs) · Gemini 3.8 Flash  Working · 1h2m3s";
const MARKER = "[agend-delivery-id:00000000-0000-0000-0000-000000000000]";
const screen = (box: string, ...panel: string[]) => [RULE, `> ${MARKER}`, "  hello", RULE, "● Working on it", "", RULE, box, RULE, ...(panel.length ? [...panel, RULE] : []), FOOTER].join("\n");

const PANELS: Array<[string, string[]]> = [
  ["one subagent", [SUB]],
  ["a subagent that just started", [SUB_NEW]],
  ["a subagent past an hour", [SUB_LONG]],
  ["two subagents and a command", [SUB, SUB, LONG]],
  ["a command between subagents", [SUB, COMMAND, SUB]],
  ["three rows and one more", [LONG, SUB, SUB, "  ↓ 1 more"]],
  ["only commands, and more of them", [COMMAND, TIMER, LONG, "  ↓ 12 more"]],
];

describe("agy's input box above its list of running work", () => {
  it.each([
    ["one-command", /^  ● \[[\d:]+\] sleep 900 && echo rig-0 running$/m],
    ["subagent-and-command", /^  ● Agent\(research: check: the docs\) · rig-model  Generating · 4s\n  ● \[/m],
    ["three-subagents-and-more", /^  ↓ 2 more$/m],
    ["more-after-a-delivery", /^  ↓ 2 more$/m],
  ])("a real screen, %s: ready, with an empty box", (name, lists) => {
    const pane = readFileSync(join(import.meta.dirname, "fixtures/agy-1.6.4-m5538", `${name}.pane.txt`), "utf8");
    expect(pane).toMatch(lists);
    expect(readAgyInputBox(pane)).toEqual({ text: "", collapsedPastes: 0 });
    expect(AntigravityBackend.prototype.idleComposerReady.call(null, pane)).toBe(true);
  });

  it.each(PANELS)("%s: the box is empty and ready, and the message above it reads as taken", (_name, panel) => {
    const pane = screen(">", ...panel);
    expect(readAgyInputBox(pane)).toEqual({ text: "", collapsedPastes: 0 });
    expect(agyInputDraft(pane)).toEqual({ rows: [], width: 120 });
    expect(AntigravityBackend.prototype.idleComposerReady.call(null, pane)).toBe(true);
    expect(readAgyTakenMarkers(pane)).toEqual([MARKER]);
  });

  it.each(PANELS)("%s: text somebody typed in the box is read as that text", (_name, panel) => {
    expect(readAgyInputBox(screen("> half a thought", ...panel))).toEqual({ text: "half a thought", collapsedPastes: 0 });
  });

  it.each([
    ["a menu under the list", [SUB, "  Pick a model"]],
    ["a menu above the count", ["  Pick a model", "  ↓ 1 more"]],
    ["the count alone", ["  ↓ 1 more"]],
    ["rows after the count", [SUB, "  ↓ 1 more", SUB]],
    ["two counts", [SUB, "  ↓ 1 more", "  ↓ 1 more"]],
    ["a bullet with no time", ["  ● Reader(check: the docs) · Gemini 3.8 Flash  Working"]],
    ["a bullet with no task", ["  ● Allow this command · once · 5s"]],
    ["a half-painted row", [SUB, "                 docs) · Gemini 3.8 Flash  Working · 2s"]],
  ])("%s is not the list: the screen stays unreadable", (_name, panel) => {
    const pane = screen(">", ...panel);
    expect(readAgyInputBox(pane)).toBeNull();
    expect(readAgyTakenMarkers(pane)).toEqual([]);
  });
});

const MIN = 60_000, T0 = Date.parse("2026-12-25T03:00:00Z");
describe("messages the box can't take", () => {
  let dir: string;
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); dir = mkdtempSync(join(tmpdir(), "agend-m5538-")); });
  afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

  function agent(first: string) {
    const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } } as any;
    const d: any = new Daemon("agy-m5538", { working_directory: dir, backend: "antigravity", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } } as any,
      dir, false, new AntigravityBackend(dir), undefined, logger);
    const at = { pane: first }, pasted: string[] = [], told: boolean[] = [], refused: string[] = [];
    d.tmux = { capturePane: async () => at.pane, isWindowAlive: async () => true, getWindowId: () => "@9", sendKeySequence: async () => true, sendKeys: async () => true,
      sendSpecialKey: async () => true, pasteBuffer: async (text: string) => { pasted.push(text); return true; },
      getLastPasteError: () => null, isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null };
    // The pane is quiet every time: this is what ended the wait, and with it the alert's clock, at every retry.
    d.controlClient = { isIdle: () => true, waitUntilIdle: async () => true, waitForIdle: async () => true, hasOutputSince: () => true, getLastOutputAt: () => 0, getObservationResetAt: () => 0 };
    d.instanceState = "idle";
    d.on("deliveries_held", (e: { held: boolean }) => told.push(e.held));
    d.on("message_failed", (e: { phase: string; proof: string }) => refused.push(`${e.phase}:${e.proof}`));
    const send = async () => {
      let done = false; void d.deliverMessage("[from:lead] next", { chatId: "c", messageId: "m" }, {}).then(() => { done = true; }, () => { done = true; });
      for (let i = 0; i < 600 && !done && pasted.length === 0; i++) await vi.advanceTimersByTimeAsync(100);
    };
    return { d, at, pasted, told, refused, send };
  }
  const MENU = screen(">", "  Pick a model", "  ↓ 1 more");

  it("nothing is typed, and after 10 minutes of refusals the person is told, until one gets in", async () => {
    const { d, at, pasted, told, refused, send } = agent(MENU);
    while (Date.now() < T0 + 9 * MIN) { await send(); await vi.advanceTimersByTimeAsync(MIN - 5_000); }
    expect(refused.length).toBeGreaterThan(5);
    expect(new Set(refused)).toEqual(new Set(["input-residue:unreadable"]));
    expect([d.heldDeliveries(), told]).toEqual([null, []]);
    while (Date.now() < T0 + 12 * MIN) { await send(); await vi.advanceTimersByTimeAsync(MIN - 5_000); }
    expect(d.heldDeliveries()?.since).toBeLessThan(T0 + MIN);
    expect([told, pasted]).toEqual([[true], []]);

    at.pane = screen(">", SUB);
    await send();
    expect(pasted).toHaveLength(1);
    expect([d.heldDeliveries(), told]).toEqual([null, [true, false]]);
  });

  it("work between the refusals doesn't start the 10 minutes again; a stretch with nothing waiting does", async () => {
    for (const [gap, listed] of [[MIN, true], [3 * MIN, false]] as const) {
      vi.setSystemTime(T0);
      const { d, send } = agent(MENU);
      await send();
      for (let i = 0; i < 12; i++) { d.instanceState = "working"; await vi.advanceTimersByTimeAsync(gap); d.instanceState = "idle"; await send(); }
      expect(d.heldDeliveries() !== null, `${gap / MIN} min apart`).toBe(listed);
    }
  });

  it("text somebody left in the box is not told as an unreadable screen, and ends one that was", async () => {
    const { d, at, pasted, told, refused, send } = agent(screen("> half a thought", SUB));
    while (Date.now() < T0 + 15 * MIN) { await send(); await vi.advanceTimersByTimeAsync(MIN - 5_000); }
    expect(new Set(refused)).toEqual(new Set(["input-residue:foreign-draft"]));
    expect([d.heldDeliveries(), told, pasted]).toEqual([null, [], []]);
    at.pane = MENU;
    const from = Date.now();
    while (Date.now() < from + 12 * MIN) { await send(); await vi.advanceTimersByTimeAsync(MIN - 5_000); }
    expect(told).toEqual([true]);
    at.pane = screen("> half a thought", SUB); await send();
    expect([d.heldDeliveries(), told, pasted]).toEqual([null, [true, false], []]);
  });

  it("a refusal nobody was told of leaves nothing behind once a message gets in", async () => {
    const { d, at, told, send } = agent(MENU);
    await send(); at.pane = screen(">", SUB); await send();
    expect([d.deliveryHold, told]).toEqual([null, []]);
  });
});
