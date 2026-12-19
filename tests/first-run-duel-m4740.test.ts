/**
 * M-4740 (#5448): the first-run two-agent trial. The line travels as a
 * separate system note next to General's first real human message — the signed
 * receipt is never touched.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";
import { DEFAULT_INSTANCE_CONFIG } from "../src/config.js";
import { compareVersions } from "../src/agent-whats-new.js";
import { markSetupComplete } from "../src/setup-marker.js";
import {
  FIRST_RUN_DUEL_LINE,
  consumeFirstRunDuelOffer,
  firstRunDuelNoteFor,
  isFirstRunDuelEligible,
  readSetupMarkerVersion,
  shouldArmFirstRunDuel,
  wasFirstRunDuelOffered,
} from "../src/first-run-duel.js";

/** Explicit versions throughout: agendVersion() is null under vitest by design. */
const RUNNING = "1.22.0-test";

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
    expect(isFirstRunDuelEligible(null, RUNNING)).toBe(false);
    expect(isFirstRunDuelEligible("", RUNNING)).toBe(false);
    expect(isFirstRunDuelEligible("not-a-version", RUNNING)).toBe(false);
    expect(isFirstRunDuelEligible("0.0.1", RUNNING)).toBe(false);
    expect(isFirstRunDuelEligible(RUNNING, RUNNING)).toBe(true);
    expect(isFirstRunDuelEligible(RUNNING, null)).toBe(false);
    // A newer setup than the running build still counts (downgrade edge, harmless).
    if (compareVersions("0.0.1", RUNNING) !== null) expect(isFirstRunDuelEligible("9999.0.0", RUNNING)).toBe(true);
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
    markerVersion: RUNNING,
    runningVersion: RUNNING,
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

describe("first-run duel note decision", () => {
  function human(content = "hello", type = "fleet_inbound", extraMeta: Record<string, string> = {}) {
    return { type, content, meta: { human_receipt_id: "r1", ...extraMeta } };
  }
  it("notes a real human message; guests, raw and non-human traffic never trigger", () => {
    const note = firstRunDuelNoteFor(human(), FIRST_RUN_DUEL_LINE)!;
    expect(note.content).toBe(FIRST_RUN_DUEL_LINE);
    expect(note.meta).toMatchObject({ user: "AgEnD", source: "fleet", first_run_duel: "1" });
    expect(note.meta.ts).toEqual(expect.any(String));
    // No armed offer: no note.
    expect(firstRunDuelNoteFor(human(), null)).toBe(null);
    // A public-link guest never triggers the owner's one-time offer.
    expect(firstRunDuelNoteFor(human("hi", "fleet_inbound", { web_guest: "1" }), FIRST_RUN_DUEL_LINE)).toBe(null);
    // /raw stays byte-exact: it never acquires a verification capability.
    expect(firstRunDuelNoteFor({ ...human("/raw hi"), content: "/raw hi" }, FIRST_RUN_DUEL_LINE)).toBe(null);
    expect(firstRunDuelNoteFor({ ...human("hi", "raw_paste") }, FIRST_RUN_DUEL_LINE)).toBe(null);
    // System traffic without a receipt id passes through untouched.
    expect(firstRunDuelNoteFor({ type: "x", content: "s", meta: {} }, FIRST_RUN_DUEL_LINE)).toBe(null);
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
    // Unwritable: the caller must skip the note, never nag or lose it silently.
    expect(() => consumeFirstRunDuelOffer(join(dir, "no-such-dir"))).toThrow();
  });
});

describe("first-run duel note (Rule 3)", () => {
  function human(content = "hello") {
    return { type: "fleet_inbound", content, meta: { human_receipt_id: "r1" } };
  }
  function fleet(dataDir: string, config: unknown, calls: unknown[], armed: string | null) {
    const fm = new FleetManager(dataDir) as any;
    fm.fleetConfig = config;
    fm.firstRunDuelArmed = () => armed;
    fm.deliverToInstance = async (name: string, p: unknown, o: unknown) => {
      calls.push({ name, p, o });
      return true;
    };
    return fm;
  }

  it("the first real human message is followed by the separate note, once", async () => {
    const dir = tempDataDir();
    const calls: any[] = [];
    const fm = fleet(dir, generalOnlyConfig(), calls, FIRST_RUN_DUEL_LINE);
    await fm.deliverHumanToInstance("general", human(), undefined, "hello");
    // The human message goes out untouched; the note is its own fleet_inbound.
    expect(calls).toHaveLength(2);
    expect(calls[0].p.content).toBe("hello");
    expect(calls[0].p.meta.human_receipt_id).toBe("r1");
    expect(calls[1].p).toMatchObject({ content: FIRST_RUN_DUEL_LINE, targetSession: "general" });
    expect(calls[1].p.meta.user).toBe("AgEnD");
    expect(calls[1].o).toMatchObject({ isCrossInstance: true });
    expect(wasFirstRunDuelOffered(dir)).toBe(true);
    // Repeat: disarmed now, the message goes out alone.
    fm.firstRunDuelArmed = () => null;
    await fm.deliverHumanToInstance("general", human(), undefined, "hello");
    expect(calls).toHaveLength(3);
    expect(calls[2].p.content).toBe("hello");
  });

  // Fable on #5514: with a real origin the receipt id exists only on the admitted payload (humanReceiptPayload creates it
  // in the outbox); the caller's payload has none. The note must be decided on the admitted one, or it never fires.
  it("a real origin: the receipt id comes from the outbox, and the note still follows the first human message", async () => {
    const dir = tempDataDir();
    const calls: any[] = [];
    const fm = fleet(dir, generalOnlyConfig(), calls, FIRST_RUN_DUEL_LINE);
    const outbox = new DeliveryOutbox(join(dir, "outbox.db"), fm.managerBootId ?? "manager");
    fm.deliveryOutbox = outbox;
    try {
      const origin = nativeHumanOrigin("discord", "bot-one", "42", "person", false, "900")!;
      const payload = { type: "fleet_inbound", content: "hello", meta: { message_id: "900", chat_id: "room", user: "person", user_id: "42", source: "discord", adapter_id: "bot-one" } };
      await fm.deliverHumanToInstance("general", payload, origin, "hello");
      expect((payload.meta as Record<string, string>).human_receipt_id).toBeUndefined();   // the caller's payload never had one
      const receipt = calls[0].p.meta.human_receipt_id;
      expect(typeof receipt).toBe("string");
      expect(outbox.getHumanReceipt(receipt)).toBeTruthy();
      expect(calls.map(c => c.p.content)).toEqual(["hello", FIRST_RUN_DUEL_LINE]);
      expect(wasFirstRunDuelOffered(dir)).toBe(true);
    } finally {
      outbox.close();
    }
  });

  // Fable on #5514: the record is written only after the note's handover is confirmed.
  it("a refused handover leaves the offer, with a warn; the next human message offers it again and consumes it once", async () => {
    const dir = tempDataDir();
    const calls: any[] = [];
    const fm = fleet(dir, generalOnlyConfig(), calls, FIRST_RUN_DUEL_LINE);
    const warn = vi.spyOn(fm.logger, "warn");
    let refuse = true;
    fm.deliverToInstance = async (name: string, p: any, o: unknown) => {
      calls.push({ name, p, o });
      return p.content === FIRST_RUN_DUEL_LINE && refuse ? false : true;
    };
    await fm.deliverHumanToInstance("general", human(), undefined, "hello");
    expect(calls.map(c => c.p.content)).toEqual(["hello", FIRST_RUN_DUEL_LINE]);
    expect(wasFirstRunDuelOffered(dir)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ instanceName: "general" }), expect.stringContaining("not handed over"));
    refuse = false;
    await fm.deliverHumanToInstance("general", human(), undefined, "hello");
    expect(calls.map(c => c.p.content)).toEqual(["hello", FIRST_RUN_DUEL_LINE, "hello", FIRST_RUN_DUEL_LINE]);
    expect(wasFirstRunDuelOffered(dir)).toBe(true);
  });

  it("a handover that answers undefined (no confirmation) leaves the offer too", async () => {
    const dir = tempDataDir();
    const calls: any[] = [];
    const fm = fleet(dir, generalOnlyConfig(), calls, FIRST_RUN_DUEL_LINE);
    fm.deliverToInstance = async (name: string, p: any, o: unknown) => {
      calls.push({ name, p, o });
      return p.content === FIRST_RUN_DUEL_LINE ? undefined : true;
    };
    await fm.deliverHumanToInstance("general", human(), undefined, "hello");
    expect(calls.map(c => c.p.content)).toEqual(["hello", FIRST_RUN_DUEL_LINE]);
    expect(wasFirstRunDuelOffered(dir)).toBe(false);
  });

  it("a handover that throws leaves the offer too, and the human message still counts as delivered", async () => {
    const dir = tempDataDir();
    const calls: any[] = [];
    const fm = fleet(dir, generalOnlyConfig(), calls, FIRST_RUN_DUEL_LINE);
    const warn = vi.spyOn(fm.logger, "warn");
    fm.deliverToInstance = async (name: string, p: any, o: unknown) => {
      calls.push({ name, p, o });
      if (p.content === FIRST_RUN_DUEL_LINE) throw new Error("ipc gone");
      return true;
    };
    await expect(fm.deliverHumanToInstance("general", human(), undefined, "hello")).resolves.toBe(true);
    expect(wasFirstRunDuelOffered(dir)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), expect.stringContaining("not handed over"));
  });

  it("two human messages at once hand over one note, and the record is written once", async () => {
    const dir = tempDataDir();
    const calls: any[] = [];
    const fm = fleet(dir, generalOnlyConfig(), calls, FIRST_RUN_DUEL_LINE);
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    fm.deliverToInstance = async (name: string, p: any, o: unknown) => {
      calls.push({ name, p, o });
      if (p.content === FIRST_RUN_DUEL_LINE) await held;
      return true;
    };
    const first = fm.deliverHumanToInstance("general", human("one"), undefined, "one");
    await new Promise(r => setTimeout(r, 0));
    const second = fm.deliverHumanToInstance("general", human("two"), undefined, "two");
    await new Promise(r => setTimeout(r, 0));
    release();
    await Promise.all([first, second]);
    expect(calls.filter(c => c.p.content === FIRST_RUN_DUEL_LINE)).toHaveLength(1);
    expect(wasFirstRunDuelOffered(dir)).toBe(true);
  });

  it("a record that cannot be written after a confirmed handover is warned, and this run never sends the note again", async () => {
    const dir = tempDataDir();
    const unwritable = join(dir, "locked");
    mkdirSync(unwritable);
    chmodSync(unwritable, 0o555);
    try {
      const calls: any[] = [];
      const fm = fleet(unwritable, generalOnlyConfig(), calls, FIRST_RUN_DUEL_LINE);
      const warn = vi.spyOn(fm.logger, "warn");
      await fm.deliverHumanToInstance("general", human(), undefined, "hello");
      expect(calls.map(c => c.p.content)).toEqual(["hello", FIRST_RUN_DUEL_LINE]);
      expect(wasFirstRunDuelOffered(unwritable)).toBe(false);
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ err: expect.anything() }), expect.stringContaining("record was not written"));
      // The reviewer on #5514: the in-memory flag, not the missing record, decides; later messages go out alone.
      await fm.deliverHumanToInstance("general", human("again"), undefined, "again");
      await fm.deliverHumanToInstance("general", human("and again"), undefined, "and again");
      expect(calls.map(c => c.p.content)).toEqual(["hello", FIRST_RUN_DUEL_LINE, "again", "and again"]);
    } finally {
      chmodSync(unwritable, 0o755);
    }
  });
});
