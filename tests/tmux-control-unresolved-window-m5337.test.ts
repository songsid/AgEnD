import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TmuxControlClient } from "../src/tmux-control.js";
import { TmuxReadError } from "../src/tmux-read.js";

/**
 * M-5337 (12-23): two agents took no message for 13 and 17 minutes while they were idle. After a reconnect of the tmux
 * control client, a window whose one lookup timed out stayed registered with no pane; isIdle answers "not idle" for
 * that, and nothing asked again until the next reconnect.
 *
 * The real TmuxControlClient with its tmux read replaced by a stub: no tmux server, no control process, no fleet.
 */

const SILENCE_MS = 2_000;
const RETRY_MS = 5_000;
type Answer = string | TmuxReadError;
type Internals = {
  registeredWindows: Set<string>; lostWindows: Map<string, unknown>; paneToWindow: Map<string, string>;
  resolveRetries: Map<string, unknown>; mono: () => number; attachment: unknown;
  resolvePanes(windowIds: readonly string[]): Promise<void>; resetPaneObservations(): void; observeOutput(line: string): void;
};

let clients: TmuxControlClient[] = [];

/** @7 registered, and a reconnect just asked for it. `answers` are used in order; the last one repeats. */
async function reconnected(...answers: Answer[]) {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const client = new TmuxControlClient("audit-session", SILENCE_MS, logger as never);
  clients.push(client);
  const internals = client as unknown as Internals;
  internals.mono = () => performance.now();
  const read = vi.fn(async () => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (typeof answer !== "string") throw answer;
    return answer;
  });
  (client as unknown as { read: typeof read }).read = read;
  internals.registeredWindows.add("@7");
  internals.resetPaneObservations();
  await internals.resolvePanes(["@7"]);
  return { client, internals, read, logger };
}
const failed = (kind: TmuxReadError["kind"]) => new TmuxReadError(kind, "stub");

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] }); });
afterEach(() => { for (const client of clients.splice(0)) client.stop(); vi.useRealTimers(); });

describe("a window whose lookup failed after a reconnect is asked for again (M-5337)", () => {
  for (const [name, answer] of [["timed out", failed("timeout")], ["lost its transport", failed("transport")],
    ["found the read queue full", failed("limit")], ["failed once as a command", failed("command")], ["came back empty", "\n"]] as const) {
    it(`a lookup that ${name}: a waiting delivery goes on once the retry finds the silent pane`, async () => {
      const { client, read } = await reconnected(answer, "%7\n");
      let idle: boolean | undefined;
      void client.waitUntilIdle("@7").then(value => { idle = value; });
      await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
      expect(idle, "unknown is not idle").toBeUndefined();
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(SILENCE_MS - 500);
      expect(read).toHaveBeenCalledTimes(2);
      expect(idle, "found, but not yet silent for silenceMs since its mapping").toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(idle).toBe(true);
    });
  }

  it("keeps asking at the same spacing while lookups time out, never drops the window, and says so once", async () => {
    const { client, internals, read, logger } = await reconnected(failed("timeout"));
    await vi.advanceTimersByTimeAsync(RETRY_MS * 10);
    expect(read).toHaveBeenCalledTimes(11);
    expect(client.isIdle("@7")).toBe(false);
    expect(internals.registeredWindows.has("@7")).toBe(true);
    expect(internals.lostWindows.size, "a slow host is not a missing window").toBe(0);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ windowId: "@7", reason: "timeout" }), expect.stringContaining("lookup keeps failing"));
  });

  it("logs the recovery after a warning, and nothing above debug for a single slow lookup", async () => {
    const long = await reconnected(failed("timeout"), failed("timeout"), "%7\n");
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect(long.logger.info).toHaveBeenCalledWith(expect.objectContaining({ windowId: "@7", failures: 2, unresolvedForMs: RETRY_MS * 2 }), "Window's pane lookup works again");
    const blip = await reconnected(failed("timeout"), "%7\n");
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect(blip.internals.paneToWindow.get("%7")).toBe("@7");
    expect(blip.logger.warn).not.toHaveBeenCalled();
    expect(blip.logger.info).not.toHaveBeenCalled();
  });

  it("three command failures in a row still end as a lost window, with no timer left", async () => {
    const { client, internals, read } = await reconnected(failed("command"));
    await vi.advanceTimersByTimeAsync(RETRY_MS * 10);
    expect(read, "the dead window costs nothing once it is lost").toHaveBeenCalledTimes(3);
    expect(internals.lostWindows.has("@7")).toBe(true);
    expect(internals.resolveRetries.size).toBe(0);
    expect(client.isIdle("@7")).toBe(false);
  });

  it("the pane's output events come back with the retry, with no delivery waiting", async () => {
    const { client, internals } = await reconnected(failed("timeout"), "%7\n");
    const seen = vi.fn();
    client.on("output:@7", seen);
    internals.observeOutput("%output %7 hello");
    expect(seen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    internals.observeOutput("%output %7 hello");
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("asks no more once the window is unregistered, the client stops, or a reconnect takes over", async () => {
    const gone = await reconnected(failed("timeout"));
    gone.client.unregisterWindow("@7");
    const stopped = await reconnected(failed("timeout"));
    stopped.client.stop();
    const reset = await reconnected(failed("timeout"));
    reset.internals.resetPaneObservations();
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    for (const { read, internals } of [gone, stopped, reset]) {
      expect(read).toHaveBeenCalledTimes(1);
      expect(internals.resolveRetries.size).toBe(0);
    }
  });

  it("a lookup that fails after its attachment was replaced starts no retry of its own", async () => {
    const { internals, read } = await reconnected("%7\n");
    let reject!: (error: unknown) => void;
    read.mockImplementationOnce(() => new Promise<string>((_resolve, no) => { reject = no; }));
    const old = internals.resolvePanes(["@7"]);
    internals.attachment = { retired: false, proc: { kill: () => true } };
    reject(failed("transport")); await old;
    expect(internals.resolveRetries.size).toBe(0);
  });
});
