/** #3212: FleetManager builds a named account's transport with its backend and this host's data dir — what makes a profile launch land in that profile's folder. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const factory = vi.hoisted(() => vi.fn((_options?: unknown) => ({ start: async () => {}, capture: async () => "", status: async () => ({ alive: false }), write: async () => {}, close: async () => {} })));
vi.mock("../src/structured-signin-transport.js", async (original) => ({ ...(await original<typeof import("../src/structured-signin-transport.js")>()), createStructuredSignInTransport: factory }));
import { FleetManager } from "../src/fleet-manager.js";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; factory.mockClear(); });
it("only the named account transport gets a backend and data dir, and both get the host's Claude switch check", async () => {
  dir = mkdtempSync(join(tmpdir(), "agend-profile-wiring-"));
  const fm = new FleetManager(dir) as any;
  const detected = vi.spyOn(fm, "claudeInstall").mockResolvedValue({ kind: "npm-global", npmPackageDir: "/fixture/claude" });
  fm.profileSignIns.deps.transport({ backend: "claude-code", profile: "CHY" });
  fm.browserBackendSignIns.deps.transport("claude-code");
  expect(factory.mock.calls).toEqual([
    [{ backend: "claude-code", dataDir: dir, claudeNativeSwitchOffered: expect.any(Function) }],
    [{ claudeNativeSwitchOffered: expect.any(Function) }],
  ]);
  for (const [options] of factory.mock.calls) {
    const { claudeNativeSwitchOffered } = options as { claudeNativeSwitchOffered: () => Promise<boolean> };
    expect(await claudeNativeSwitchOffered()).toBe(true);
  }
  detected.mockResolvedValue({ kind: "native" });
  const fallback = factory.mock.calls[1]![0] as { claudeNativeSwitchOffered: () => Promise<boolean> };
  expect(await fallback.claudeNativeSwitchOffered()).toBe(false);
});
