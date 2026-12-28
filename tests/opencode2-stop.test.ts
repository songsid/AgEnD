import { afterEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { OpenCode2Backend } from "../src/backend/opencode2.js";

const confirm = [
  "  ┃  Build · Rig Local Local Rig",
  "  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
  "   ⬝⬝⬝⬝⬝■■■ esc again to interrupt          shift+tab agents  ctrl+p commands",
  "",
].join("\n");
const busy = confirm.replace("again to ", "");

function setup() {
  vi.useFakeTimers();
  const tmux = {
    getWindowId: () => "@2",
    sendSpecialKey: vi.fn(async (_key: string) => true),
    capturePane: vi.fn(async () => confirm),
  };
  const daemon = Object.assign(Object.create(Daemon.prototype), {
    tmux, backend: new OpenCode2Backend("unused"), launchFenceEpoch: 1,
  });
  return { tmux, daemon, keys: () => tmux.sendSpecialKey.mock.calls.map(([key]) => key) };
}

afterEach(() => { vi.useRealTimers(); });

describe("OpenCode 2 Stop", () => {
  it("coalesces overlapping Stops and confirms once after a busy repaint", async () => {
    const { daemon, tmux, keys } = setup();
    tmux.capturePane.mockResolvedValueOnce(busy);
    const stops = Promise.all([daemon.sendEscape(), daemon.sendEscape()]);
    expect(keys()).toEqual(["Escape"]);
    await vi.advanceTimersByTimeAsync(800);
    await stops;
    expect(keys()).toEqual(["Escape", "Escape"]);
    expect(tmux.capturePane).toHaveBeenCalledTimes(2);
  });

  it.each([busy, "", confirm + "Permission required", confirm + "idle", "esc again to interrupt",
    confirm.replace("⬝", "x"), confirm.replace("╹", "x")])("never confirms an unproved screen %#", async pane => {
    const { daemon, tmux, keys } = setup();
    tmux.capturePane.mockResolvedValue(pane);
    const stop = daemon.sendEscape();
    await vi.advanceTimersByTimeAsync(800);
    await stop;
    expect(keys()).toEqual(["Escape"]);
  });

  it("does not arm confirmation after a refused first key", async () => {
    const { daemon, tmux, keys } = setup();
    tmux.sendSpecialKey.mockResolvedValue(false);
    await daemon.sendEscape();
    expect(keys()).toEqual(["Escape"]);
    expect(tmux.capturePane).not.toHaveBeenCalled();
  });

  it.each(["restart", "late", "unreadable"])("drops stale confirmation after %s", async reason => {
    const { daemon, tmux, keys } = setup();
    tmux.capturePane.mockImplementation(async () => {
      if (reason === "restart") daemon.launchFenceEpoch++;
      if (reason === "late") await new Promise(resolve => setTimeout(resolve, 800));
      if (reason === "unreadable") throw new Error("pane unavailable");
      return confirm;
    });
    const stop = daemon.sendEscape();
    await vi.advanceTimersByTimeAsync(1000);
    await stop;
    expect(keys()).toEqual(["Escape"]);
  });
});
