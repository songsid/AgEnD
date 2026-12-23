/**
 * M-5335, #5778's check on 2.4.x. Muse gets a second Enter one second after every message, in case its box swallowed the first
 * (requiresDeliveryEnterRetry). The turn that message started can put up an approval within that second, and the Enter would
 * answer it: on the network prompt with "Yes, don't ask again this session". Real Muse 1.5.1 frames
 * (fixtures/muse-1.5.1, SOURCES.md); no CLI is run.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { MuseBackend } from "../src/backend/muse.js";

const pane = (name: string) => readFileSync(join(__dirname, "fixtures/muse-1.5.1", `${name}.pane.txt`), "utf8");
const IDLE = pane("live/echo-idle"), BUSY = pane("live/echo-busy");
const PROMPTS = ["net-fetch", "file-write-protected", "tool-action", "net-shell", "shell-write-protected"].flatMap(name => [`prompts-m5301/${name}-staged`, `prompts-m5301/${name}-prompt`]);
const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** A Muse agent whose pane is idle until the first Enter, and shows `after` from then on. */
function rig(after: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agend-m5335-"))); roots.push(root);
  writeFileSync(join(root, "window-id"), "@1");
  const logger: any = { info() {}, warn: vi.fn(), error() {}, debug() {}, child() { return this; } };
  const control = { isIdle: () => true, waitUntilIdle: async () => true, hasOutputSince: () => false, getLastOutputAt: () => undefined, getObservationResetAt: () => 0 };
  const daemon: any = new Daemon("w", { working_directory: root, backend: "muse", log_level: "silent" } as never, root, false, new MuseBackend(root), control as never, logger);
  const keys: string[] = [];
  daemon.tmux = {
    getWindowId: () => "@1", pasteBuffer: vi.fn(async () => true), getLastPasteError: () => null, isLastPasteFailureRecoverable: () => true,
    sendSpecialKey: vi.fn(async (key: string) => { keys.push(key); return true; }),
    capturePane: vi.fn(async () => (keys.length ? after : IDLE)),
  };
  daemon.firstDeliveryDelay = { consume: () => 0 };
  daemon.confirmBusyAfterEnter = vi.fn(async () => true);
  return { daemon, keys, logger };
}

/** One whole delivery on simulated time: its waits add up to about nine seconds. */
async function deliver(daemon: any): Promise<void> {
  vi.useFakeTimers();
  let done = false;
  const delivery = daemon.deliverMessage("do it").finally(() => { done = true; });
  for (let step = 0; step < 1_000 && !done; step++) await vi.advanceTimersByTimeAsync(100);
  expect(done).toBe(true);
  await delivery;
}

describe("the second Enter after a Muse message", () => {
  it.each(PROMPTS)("%s appears after the first: the second is not sent", async name => {
    const { daemon, keys, logger } = rig(pane(name));
    await deliver(daemon);
    expect(daemon.tmux.pasteBuffer).toHaveBeenCalledOnce();
    expect(keys).toEqual(["Enter"]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ phase: "queue-less-defensive-retry" }), expect.stringContaining("the delivery's Enter is withheld"));
  });
  it.each([["working", BUSY], ["idle again", IDLE]])("Muse is %s: the second is sent as before", async (_what, screen) => {
    const { daemon, keys } = rig(screen);
    await deliver(daemon);
    expect(keys).toEqual(["Enter", "Enter"]);
  });
});

describe("every other Enter AgEnD sends again", () => {
  const PHASES = ["queue-less-defensive-retry", "unobserved-defensive-retry", "idle-to-busy-retry", "stranded-input-submit", "stranded-text-retry"];
  it.each(PROMPTS)("%s: none is sent", async name => {
    const { daemon, keys } = rig("");
    daemon.tmux.capturePane = async () => pane(name);
    for (const phase of PHASES) expect(await daemon.sendDeliveryEnter(phase)).toBe(false);
    expect(keys).toEqual([]);
  });
  it("on the idle screen, and on one AgEnD cannot read, they go as before", async () => {
    for (const capture of [async () => IDLE, async () => { throw Error("unreadable"); }]) {
      const { daemon, keys } = rig("");
      daemon.tmux.capturePane = capture;
      for (const phase of PHASES) expect(await daemon.sendDeliveryEnter(phase)).toBe(true);
      expect(keys).toHaveLength(PHASES.length);
    }
  });
});
