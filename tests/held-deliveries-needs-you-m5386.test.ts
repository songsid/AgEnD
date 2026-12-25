/**
 * M-5386: on 2026-12-23 AgEnD had lost track of four agents' windows (fixed in #5812). They were idle, but each message
 * waited up to 30 minutes for the pane to read idle, then the next one did, for over an hour, and only daemon.log said so.
 * Now an idle agent whose messages have waited over 10 minutes is listed in Needs you until one gets through.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { setLocale, t } from "../src/locale.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { NeedsYouHub } from "../src/needs-you-hub.js";

const MIN = 60_000, T0 = Date.parse("2026-12-23T07:32:00Z");
let dir: string;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); dir = mkdtempSync(join(tmpdir(), "agend-m5386-")); });
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

function agent() {
  const warned: string[] = [], logger = { info() {}, warn(_o: unknown, m: string) { warned.push(m); }, error() {}, debug() {}, child() { return logger; } } as any;
  const waits: Array<{ resolve(v: boolean): void; reject(e: Error): void }> = [];
  const control = { isIdle: () => false, getLastOutputAt: () => undefined, getObservationResetAt: () => 0, hasOutputSince: () => false,
    waitUntilIdle: () => new Promise<boolean>((resolve, reject) => { waits.push({ resolve, reject }); }) };
  const d: any = new Daemon("dev", { working_directory: dir, backend: "claude-code", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } } as any,
    dir, false, new ClaudeCodeBackend(dir) as any, control as any, logger);
  vi.spyOn(d, "canTrustRedrawIdleState").mockReturnValue(false);
  d.instanceState = "idle";
  const told: boolean[] = [];
  d.on("deliveries_held", (e: { held: boolean }) => told.push(e.held));
  const wait = () => { const p = d.waitForPaneIdleForDelivery("@1", 30 * MIN) as Promise<boolean>; p.catch(() => {}); return p; };
  /** A wait of its own that ends "stopped" when `stop.now` says so: its message was cancelled or handed over. */
  const stoppable = () => { const stop = { now: false }; return { stop, p: d.waitForPaneIdleForDelivery("@1", 30 * MIN, async () => stop.now) as Promise<boolean | "stopped"> }; };
  return { d, waits, told, wait, warned, stoppable };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("an idle agent whose messages don't get through", () => {
  it("is told after 10 minutes, since the first wait, and no longer once a message gets through", async () => {
    const { d, waits, told, wait } = agent();
    const first = wait();
    await pass(9 * MIN + 59_000);
    expect(d.heldDeliveries()).toBeNull();
    await pass(1_000);
    expect(d.heldDeliveries()).toEqual({ since: T0 });
    waits[0]!.resolve(true);
    await expect(first).resolves.toBe(true);
    expect([d.heldDeliveries(), told]).toEqual([null, [true, false]]);
  });

  it("stays one item through waits that give up one after another", async () => {
    const { d, waits, told, wait } = agent();
    for (let i = 0; i < 3; i++) {
      wait(); await pass(30 * MIN); waits[i]!.resolve(false); await pass(20_000);
      expect(d.heldDeliveries()).toEqual({ since: T0 });
    }
    expect(told).toEqual([true]);
    await pass(2 * MIN);                                         // nothing waits any more
    expect([d.heldDeliveries(), told]).toEqual([null, [true, false]]);
  });

  it("waits that give up add up to the 10 minutes only when they follow each other; nothing is left behind by one alone", async () => {
    for (const [gap, listed] of [[MIN, true], [3 * MIN, false]] as const) {
      vi.setSystemTime(T0);
      const { d, waits, wait } = agent(), before = vi.getTimerCount();
      wait(); await pass(6 * MIN); waits[0]!.resolve(false); await pass(0);
      expect(vi.getTimerCount(), "no timer after a wait nobody was told of").toBe(before);
      await pass(gap); wait(); await pass(6 * MIN);
      expect(d.heldDeliveries() !== null, `${gap / MIN} min apart`).toBe(listed);
      waits[1]!.resolve(true); await pass(0);
    }
  });

  it("a wait that fails ends like one that gave up, and still fails for its caller", async () => {
    const { d, waits, wait } = agent();
    const p = wait(); await pass(11 * MIN);
    waits[0]!.reject(new Error("pane gone"));
    await expect(p).rejects.toThrow("pane gone");
    expect(d.heldDeliveries()).toEqual({ since: T0 });
    await pass(2 * MIN + 1);
    expect(d.heldDeliveries()).toBeNull();
  });

  it("two waits at once: one that gives up doesn't end the other's", async () => {
    const { d, waits, wait } = agent();
    wait(); wait(); await pass(10 * MIN);
    waits[0]!.resolve(false); await pass(5 * MIN);
    expect(d.heldDeliveries()).toEqual({ since: T0 });
    waits[1]!.resolve(true); await pass(0);
    expect(d.heldDeliveries()).toBeNull();
  });
});

describe("M-5407: a listener that throws changes no delivery", () => {
  const failing = () => { const a = agent(); a.d.on("deliveries_held", () => { throw new Error("listener"); }); return a; };
  it.each([[true, "gets through"], [false, "gives up"]] as const)("a wait that ends %s still does (%s), and the once-a-minute log goes on", async (result, _how) => {
    const { d, waits, told, wait, warned } = failing();
    const p = wait();
    await pass(15 * MIN);                                        // told at 10 minutes, from the timer: nothing escapes it
    expect([told, warned.filter(m => m === "Delivery waiting for the pane to read idle").length, warned.filter(m => m.startsWith("A listener for held deliveries failed")).length]).toEqual([[true], 15, 1]);
    waits[0]!.resolve(result);
    await expect(p).resolves.toBe(result);
    await pass(2 * MIN + 1);
    expect([d.heldDeliveries(), told]).toEqual([null, [true, false]]);
  });
  it("a wait that fails keeps its own error", async () => {
    const { waits, wait } = failing(), p = wait(); await pass(11 * MIN);
    waits[0]!.reject(new Error("pane gone")); await expect(p).rejects.toThrow("pane gone");
  });
});

describe("M-5407: a message that was cancelled or handed over ends only its own wait", () => {
  it("another one waits at the same time: it is told after the 10 minutes, and stays told", async () => {
    const { d, wait, waits, told, stoppable } = agent();
    const { stop, p } = stoppable(); wait();
    await pass(6 * MIN); stop.now = true; await pass(5_000);
    await expect(p).resolves.toBe("stopped");
    await pass(4 * MIN);
    expect(d.heldDeliveries()).toEqual({ since: T0 });
    const second = stoppable(); await pass(MIN); second.stop.now = true; await pass(5_000);
    expect([d.heldDeliveries(), told]).toEqual([{ since: T0 }, [true]]);
    waits[1]!.resolve(true); await pass(0);
    expect(d.heldDeliveries()).toBeNull();
  });
  it.each([[2, true], [1, false]] as const)("%i in the queue, itself included: the minutes go on for the next one: %s", async (queued, listed) => {
    const { d, wait, stoppable } = agent(); d.pasteQueueDepth = queued;
    const { stop, p } = stoppable(); await pass(6 * MIN); stop.now = true; await pass(5_000); await expect(p).resolves.toBe("stopped");
    d.pasteQueueDepth = 1; wait(); await pass(5 * MIN);
    expect(d.heldDeliveries()).toEqual(listed ? { since: T0 } : null);
  });
  it("nothing waits behind it: what was told is taken back at once", async () => {
    const { d, told, stoppable } = agent(); d.pasteQueueDepth = 1;
    const { stop } = stoppable(); await pass(11 * MIN); expect(told).toEqual([true]);
    stop.now = true; await pass(5_000);
    expect([d.heldDeliveries(), told]).toEqual([null, [true, false]]);
  });
});

describe("messages that wait as they should", () => {
  it.each([["an agent at work", (d: any) => { d.instanceState = "working"; }], ["one that waits for a person's answer", (d: any) => { d.inputBlockedDialogKey = "x"; }]])
  ("%s is not listed however long it takes, and is after 10 idle minutes", async (_n, set) => {
    const { d, told, wait } = agent();
    set(d); wait();
    await pass(45 * MIN);
    expect([d.heldDeliveries(), told]).toEqual([null, []]);
    d.instanceState = "idle"; d.inputBlockedDialogKey = null;
    await pass(10 * MIN);
    expect(d.heldDeliveries(), "the work before it doesn't count").toBeNull();
    await pass(MIN);
    expect(d.heldDeliveries()).toEqual({ since: T0 + 46 * MIN });
    set(d); await pass(MIN);
    expect([d.heldDeliveries(), told]).toEqual([null, [true, false]]);
  });
});

describe("the Needs you item", () => {
  const items = (deliveriesHeld: { since: number; unsentText?: true } | null) =>
    deriveNeedsYou({ prompts: [], deliveries: [], ownerOf: () => "w", instances: [{ name: "dev", state: "idle", deliveriesHeld }] } as any);
  it("is the agent's own, one per hold", () => {
    expect(items(null)).toEqual([]);
    expect(items({ since: T0 })).toEqual([expect.objectContaining({ id: `deliveries-held:dev:${T0}`, type: "instance", instance: "dev", reason: "deliveries_held", since: T0 })]);
  });
  it("M-5539: behind text left in the input box it is an item of its own", () => {
    expect(items({ since: T0, unsentText: true })).toEqual([expect.objectContaining({ id: `unsent-text:dev:${T0}`, type: "instance", instance: "dev", reason: "unsent_text", since: T0 })]);
  });
  it.each([
    ["en", "Unsent text is blocking this agent's messages: its input box holds unsent text.", "restart the agent"],
    ["zh-TW", "輸入框裡沒送出的文字擋住了這個 Agent 的訊息：它的輸入框裡有還沒送出的文字，", "請重新啟動"],
  ])("M-5539: the chat line names the text and never advises a restart (%s)", (lang, start, advice) => {
    setLocale(lang as "en" | "zh-TW");
    try {
      const line = (held: object) => (NeedsYouHub.prototype as any).lineTitle.call({ ctx: { t } }, items(held as any)[0]!);
      const text = line({ since: T0, unsentText: true });
      expect(text.startsWith(start), text).toBe(true);
      expect(text).toContain("agend attach");
      expect([text.includes(advice), line({ since: T0 }).includes(advice)]).toEqual([false, true]);
    } finally { setLocale("en"); }
  });
  it("has its words in both languages, on the page too", async () => {
    const { readFileSync } = await import("node:fs");
    for (const locale of ["en", "zh-TW"] as const) for (const key of ["needs.reason.deliveries_held", "needs.deliveries_held_step", "needs.reason.unsent_text", "needs.unsent_text_step"]) {
      const text = (t as any)(key); expect(text, locale).not.toBe(key);
    }
    for (const file of ["../src/ui/shared/app-i18n.js", "../src/ui/shared/app-needs.js", "../src/ui/panel-needs.js"]) {
      const text = readFileSync(join(import.meta.dirname, file), "utf8");
      expect(text.match(/needs_reason_deliveries_held:/g), file).toHaveLength(2);
      expect(text.match(/needs_deliveries_held_step:/g), file).toHaveLength(2);
      expect(text.match(/needs_reason_unsent_text:/g), file).toHaveLength(2);
      expect(text.match(/needs_unsent_text_step:/g), file).toHaveLength(2);
    }
  });
});
