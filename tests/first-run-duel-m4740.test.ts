/**
 * M-4740 (#5448): the first-run two-agent trial. A fresh General gets one
 * offer line on its first human message; everything else is the skill's job.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { Daemon } from "../src/daemon.js";
import { DEFAULT_INSTANCE_CONFIG } from "../src/config.js";
import { agendVersion, compareVersions } from "../src/agent-whats-new.js";
import { markSetupComplete } from "../src/setup-marker.js";
import {
  FIRST_RUN_DUEL_LINE,
  applyFirstRunDuel,
  firstRunDuelRides,
  isFirstRunDuelEligible,
  readSetupMarkerVersion,
  recordFirstRunDuelOffered,
  shouldArmFirstRunDuel,
  wasFirstRunDuelOffered,
} from "../src/first-run-duel.js";

/** Deterministic running version: the real one resolves to null under vitest. */
vi.mock("../src/agent-whats-new.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/agent-whats-new.js")>();
  return { ...orig, agendVersion: () => "1.22.0-test" };
});

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agend-duel-"));
  dirs.push(dir);
  return dir;
}
function generalOnlyConfig() {
  return { instances: { general: { ...DEFAULT_INSTANCE_CONFIG, general_topic: true } } } as never;
}

describe("first-run duel eligibility", () => {
  it("needs a marker version at least the running one; missing or older means no offer", () => {
    const running = agendVersion() ?? "9.9.9";
    expect(isFirstRunDuelEligible(null, running)).toBe(false);
    expect(isFirstRunDuelEligible("", running)).toBe(false);
    expect(isFirstRunDuelEligible("not-a-version", running)).toBe(false);
    expect(isFirstRunDuelEligible("0.0.1", running)).toBe(false);
    expect(isFirstRunDuelEligible(running, running)).toBe(true);
    expect(isFirstRunDuelEligible(running, null)).toBe(false);
    // A newer setup than the running build still counts (downgrade edge, harmless).
    if (compareVersions("0.0.1", running) !== null) expect(isFirstRunDuelEligible("9999.0.0", running)).toBe(true);
  });

  it("reads the version the setup stamped; the backfill writes none", () => {
    const dir = tempDataDir();
    expect(readSetupMarkerVersion(dir)).toBe(null);
    // The startup backfill path: no version.
    markSetupComplete(dir);
    expect(readSetupMarkerVersion(dir)).toBe(null);
    // The setup path: stamped.
    markSetupComplete(dir, "1.2.3-test");
    expect(readSetupMarkerVersion(dir)).toBe("1.2.3-test");
    // Corrupt marker: no offer, never a crash.
    writeFileSync(join(dir, "setup-complete.json"), "{ truncated");
    expect(readSetupMarkerVersion(dir)).toBe(null);
  });
});

describe("first-run duel arming", () => {
  const base = {
    instanceName: "general",
    fleetConfig: generalOnlyConfig(),
    markerVersion: agendVersion() ?? "9.9.9",
    runningVersion: agendVersion() ?? "9.9.9",
    alreadyOffered: false,
  };
  it("arms only for a fresh General in a General-only fleet, once", () => {
    expect(shouldArmFirstRunDuel(base)).toBe(true);
    expect(shouldArmFirstRunDuel({ ...base, alreadyOffered: true })).toBe(false);
    expect(shouldArmFirstRunDuel({ ...base, markerVersion: null })).toBe(false);
    expect(shouldArmFirstRunDuel({ ...base, instanceName: "worker" })).toBe(false);
    expect(shouldArmFirstRunDuel({
      ...base,
      fleetConfig: { instances: { general: {}, worker: {} } } as never,
    })).toBe(false);
    expect(shouldArmFirstRunDuel({ ...base, fleetConfig: null })).toBe(false);
  });

  it("renamed generals (general_topic) arm; unticked `general` does not", () => {
    expect(shouldArmFirstRunDuel({
      ...base, instanceName: "helper", fleetConfig: { instances: { helper: { general_topic: true } } } as never,
    })).toBe(true);
    expect(shouldArmFirstRunDuel({
      ...base, fleetConfig: { instances: { general: { general_topic: false } } } as never,
    })).toBe(false);
  });
});

describe("first-run duel ride guard", () => {
  it("rides a plain human message; never agent traffic or receipt-bearing ones", () => {
    expect(firstRunDuelRides({})).toBe(true);
    expect(firstRunDuelRides({ from_instance: "worker" })).toBe(false);
    expect(firstRunDuelRides({ human_receipt_id: "r1" })).toBe(false);
    expect(firstRunDuelRides({ handoff_redelivery: "h1" })).toBe(false);
  });
});

describe("first-run duel paste composition", () => {
  const body = "do the thing";
  const marked = "[agend-delivery-id:abc]\n" + body;
  it("markers stay first, then the notices, then the message", () => {
    expect(applyFirstRunDuel(body, null, null)).toBe(body);
    expect(applyFirstRunDuel(body, "NEW", null)).toBe("NEW\n\n" + body);
    expect(applyFirstRunDuel(body, null, FIRST_RUN_DUEL_LINE)).toBe(FIRST_RUN_DUEL_LINE + "\n\n" + body);
    const both = applyFirstRunDuel(body, "NEW", FIRST_RUN_DUEL_LINE);
    expect(both).toBe("NEW\n\n" + FIRST_RUN_DUEL_LINE + "\n\n" + body);
    // Markers are never pushed behind a notice.
    expect(applyFirstRunDuel(marked, "NEW", FIRST_RUN_DUEL_LINE))
      .toBe("[agend-delivery-id:abc]\nNEW\n\n" + FIRST_RUN_DUEL_LINE + "\n\n" + body);
  });
});

describe("first-run duel offered record", () => {
  it("round-trips through the data dir", () => {
    const dir = tempDataDir();
    expect(wasFirstRunDuelOffered(dir)).toBe(false);
    recordFirstRunDuelOffered(dir);
    expect(wasFirstRunDuelOffered(dir)).toBe(true);
  });
});

describe("first-run duel synthetic fleet (Rule 3)", () => {
  it("a fresh General-only fleet arms; a second instance or an offer disarms", () => {
    const dir = tempDataDir();
    const fm = new FleetManager(dir);
    (fm as any).fleetConfig = generalOnlyConfig();
    markSetupComplete(dir, agendVersion() ?? "9.9.9-test");
    expect((fm as any).firstRunDuelArmed("general")).toBe(FIRST_RUN_DUEL_LINE);
    (fm as any).fleetConfig = { instances: { general: {}, worker: {} } };
    expect((fm as any).firstRunDuelArmed("general")).toBe(null);
    expect((fm as any).firstRunDuelArmed("worker")).toBe(null);
  });

  it("consuming the pending offer writes the fleet record and clears it", () => {
    const dir = tempDataDir();
    const instanceDir = join(dir, "instances", "general");
    const offerPath = join(dir, "first-run-duel-offered.json");
    const daemon = new Daemon("general",
      { ...DEFAULT_INSTANCE_CONFIG, general_topic: true } as never,
      instanceDir, false, undefined, undefined,
      { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } } as never);
    (daemon as any).setPendingFirstRunDuel(FIRST_RUN_DUEL_LINE, offerPath);
    expect((daemon as any).pendingFirstRunDuel).not.toBe(null);
    // A stale offer object never consumes the pending one.
    (daemon as any).consumeFirstRunDuelOffer({ line: "other", offerPath });
    expect((daemon as any).pendingFirstRunDuel).not.toBe(null);
    expect(wasFirstRunDuelOffered(dir)).toBe(false);
    (daemon as any).consumeFirstRunDuelOffer((daemon as any).pendingFirstRunDuel);
    expect((daemon as any).pendingFirstRunDuel).toBe(null);
    expect(wasFirstRunDuelOffered(dir)).toBe(true);
    expect(JSON.parse(readFileSync(offerPath, "utf-8")).offeredAt).toEqual(expect.any(String));
  });
});
