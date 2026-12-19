/**
 * M-4740 (#5448): the first-run two-agent trial. The line rides the first
 * receipt-bound human message to a fresh General, inside the bound wire.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { DEFAULT_INSTANCE_CONFIG } from "../src/config.js";
import { agendVersion, compareVersions } from "../src/agent-whats-new.js";
import { markSetupComplete } from "../src/setup-marker.js";
import {
  FIRST_RUN_DUEL_LINE,
  attachFirstRunDuelLine,
  consumeFirstRunDuelOffer,
  isFirstRunDuelEligible,
  readSetupMarkerVersion,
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

describe("first-run duel attach", () => {
  it("prepends the line; never touches raw payloads or an unarmed offer", () => {
    expect(attachFirstRunDuelLine("hi", "fleet_inbound", FIRST_RUN_DUEL_LINE))
      .toBe(`${FIRST_RUN_DUEL_LINE}\n\nhi`);
    expect(attachFirstRunDuelLine("hi", "fleet_inbound", null)).toBe(null);
    // /raw stays byte-exact: it never acquires a verification capability.
    expect(attachFirstRunDuelLine("/raw hi", "fleet_inbound", FIRST_RUN_DUEL_LINE)).toBe(null);
    expect(attachFirstRunDuelLine("hi", "raw_paste", FIRST_RUN_DUEL_LINE)).toBe(null);
  });
});

describe("first-run duel offered record", () => {
  it("round-trips through the data dir, and a failed write throws", () => {
    const dir = tempDataDir();
    expect(wasFirstRunDuelOffered(dir)).toBe(false);
    consumeFirstRunDuelOffer(dir);
    expect(wasFirstRunDuelOffered(dir)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "first-run-duel-offered.json"), "utf-8")).offeredAt)
      .toEqual(expect.any(String));
    // Unwritable: the caller must skip the line, never nag or lose it silently.
    expect(() => consumeFirstRunDuelOffer(join(dir, "no-such-dir"))).toThrow();
  });
});

describe("first-run duel binding (Rule 3)", () => {
  function fleet(dataDir: string, config: unknown) {
    const fm = new FleetManager(dataDir);
    (fm as any).fleetConfig = config;
    (fm as any).deliveryOutbox = {
      bindHumanReceipt: (id: string, _inst: string, _owner: string, wire: string) => ({
        wire_sha256: createHash("sha256").update(wire).digest("hex"),
      }),
      markHumanReceiptUncertain: () => {},
    };
    return fm as any;
  }
  function daemonStub() {
    return {
      adoptFleetDeliveryEpoch: () => {},
      captureHumanReceiptOwner: () => "owner",
      humanReceiptWire: (content: string) => content,
    };
  }
  function payload(content = "hello", type = "fleet_inbound") {
    return { type, content, meta: { human_receipt_id: "r1" } };
  }

  it("the first receipt-bound human message carries the line inside the bound wire, once", () => {
    const dir = tempDataDir();
    markSetupComplete(dir, "1.22.0-test");
    const fm = fleet(dir, generalOnlyConfig());
    Object.defineProperty(fm, "daemons", { value: new Map([["general", daemonStub()]]), configurable: true });
    (fm as any).humanReceiptOwner = () => "owner";
    (fm as any).listenForHumanReceipt = () => {};
    const bound = (fm as any).bindHumanReceiptPayload("general", payload());
    const expected = `${FIRST_RUN_DUEL_LINE}\n\nhello`;
    expect(bound.content).toBe(expected);
    // The bound hash covers the line: the receipt proves exactly what General saw.
    expect(bound.meta.human_wire_sha256).toBe(createHash("sha256").update(expected).digest("hex"));
    expect(wasFirstRunDuelOffered(dir)).toBe(true);
    // Repeat: the record disarms, the message goes out unchanged.
    const again = (fm as any).bindHumanReceiptPayload("general", payload());
    expect(again.content).toBe("hello");
  });

  it("system traffic, raw payloads, a joined worker and a failed record never take the line", () => {
    const dir = tempDataDir();
    markSetupComplete(dir, "1.22.0-test");
    // No receipt id: system traffic and unbound paths pass through untouched.
    const fm = fleet(dir, generalOnlyConfig());
    Object.defineProperty(fm, "daemons", { value: new Map([["general", daemonStub()]]), configurable: true });
    (fm as any).humanReceiptOwner = () => "owner";
    (fm as any).listenForHumanReceipt = () => {};
    expect((fm as any).bindHumanReceiptPayload("general", { type: "x", content: "s", meta: {} }))
      .toEqual({ type: "x", content: "s", meta: {} });
    // Raw stays byte-exact.
    expect((fm as any).bindHumanReceiptPayload("general", { ...payload("/raw hi"), meta: { human_receipt_id: "r2" } }).content)
      .toBe("/raw hi");
    // A public-link guest never triggers the owner's one-time offer.
    expect((fm as any).bindHumanReceiptPayload("general",
      { ...payload(), meta: { human_receipt_id: "r3", web_guest: "1" } }).content).toBe("hello");
    expect(wasFirstRunDuelOffered(dir)).toBe(false);
    // A worker joined since launch: the fleet is no longer General-only.
    (fm as any).fleetConfig = { instances: { general: {}, worker: {} } };
    expect((fm as any).bindHumanReceiptPayload("general", payload()).content).toBe("hello");
    // Failed record: no line, no record, retry on the next message.
    const unwritable = join(dir, "locked");
    mkdirSync(unwritable);
    markSetupComplete(unwritable, "1.22.0-test");
    chmodSync(unwritable, 0o555);
    const bad = fleet(unwritable, generalOnlyConfig());
    Object.defineProperty(bad, "daemons", { value: new Map([["general", daemonStub()]]), configurable: true });
    (bad as any).humanReceiptOwner = () => "owner";
    (bad as any).listenForHumanReceipt = () => {};
    expect((bad as any).bindHumanReceiptPayload("general", payload()).content).toBe("hello");
    expect(wasFirstRunDuelOffered(unwritable)).toBe(false);
    chmodSync(unwritable, 0o755);
  });
});
