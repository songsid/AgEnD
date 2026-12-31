/**
 * #4948: agy (Antigravity CLI) had no input-box reader, so a human message it took could never be proven: the receipt
 * stayed `uncertain` with no proof_kind, and `forwards` refused it. agy 1.5.25's box, captured live (read-only) and on an
 * isolated gateway rig (tests/fixtures/agy-1.5.25-input-4948): the LAST pair of full-width `─` rules, a `>` first row
 * and two-column continuation rows between them, then at most one footer row. A long paste shows collapsed
 * (`[Pasted text #1 +42 lines]`); a message sent during a turn is held in agy's queue above the box (`▸ <first row>...`)
 * with "Press up to edit queued messages" in the footer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { FleetManager } from "../src/fleet-manager.js";
import { AntigravityBackend, readAgyInputBox, readAgyTakenMarkers } from "../src/backend/antigravity.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";

const FIX = join(import.meta.dirname, "fixtures");
const RIG = join(FIX, "agy-1.5.25-input-4948");
const pane = (...parts: string[]) => readFileSync(join(...parts), "utf8");
const EMPTY = { text: "", collapsedPastes: 0 };
const RULE = "─".repeat(120);
const FOOTER = { idle: "? for shortcuts" + " ".repeat(95) + "rig-model", queued: "  Press up to edit queued messages" + " ".repeat(77) + "rig-model", statusline: "Context 24% used" };

/** agy 1.5.25's box as drawn: rules, the `>` row (the draft's rows: first after `> `, the rest indented two), footer. */
function agyBox(draft = "", footer: string = FOOTER.idle): string {
  const lines = draft === "" ? [">"] : draft.split("\n").map((line, i) => (i === 0 ? `> ${line}` : line === "" ? "" : `  ${line}`));
  for (const line of lines) if (line.length > 120) throw new Error("this helper draws rows that fit the pane only");
  return `${RULE}\n${lines.join("\n")}\n${RULE}\n${footer}\n\n\n`;
}
/** agy's transcript echo of a message it took: a rule, then the text as the box showed it. */
const echo = (wire: string) => `${RULE}\n${wire.split("\n").map((line, i) => (i === 0 ? `> ${line}` : line === "" ? "" : `  ${line}`)).join("\n")}\n\n  ok\n\n`;

describe("readAgyInputBox on agy 1.5.25 captures", () => {
  it("an empty box, a short draft, a wrapped draft and a multi-line paste are read as the box's own rows", () => {
    expect(readAgyInputBox(pane(RIG, "after-submit-long.txt"))).toEqual(EMPTY);
    expect(readAgyInputBox(pane(RIG, "draft-short.txt"))).toEqual({ text: "hello draft", collapsedPastes: 0 });
    expect(readAgyInputBox(pane(RIG, "draft-wrap.txt"))!.text.replace(/\s+/g, "")).toBe("word".repeat(60));
    expect(readAgyInputBox(pane(RIG, "human-draft-idle.txt"))!.text).toBe([
      "[hid:hmsg-0f0f0f0f-1111-2222-3333-444444444444]", "[user:rig@dc#100000000000000001] please check the build",
      "(message_id: 1500000000000000001)", "(Answer with the reply tool; terminal text does not reach them.)"].join("\n"));
  });

  it("the transcript echo above the box is never the box, though it opens with a rule too", () => {
    const echoed = pane(RIG, "human-echo-idle.txt");
    expect(echoed).toContain("> [hid:hmsg-0f0f0f0f-1111-2222-3333-444444444444]");
    expect(readAgyInputBox(echoed)).toEqual(EMPTY);
    expect(readAgyTakenMarkers(echoed)).toEqual(["[hid:hmsg-0f0f0f0f-1111-2222-3333-444444444444]"]);
  });

  it("a long paste is collapsed; a held queue is the footer's, and its first rows are taken markers", () => {
    expect(readAgyInputBox(pane(RIG, "paste-long.txt"))!.collapsedPastes).toBe(1);
    const collapsed = readAgyInputBox(pane(RIG, "human-long-collapsed-busy.txt"))!;
    expect(collapsed).toMatchObject({ text: "[Pasted text #1 +42 lines]", collapsedPastes: 1, queued: true });
    const queued = pane(RIG, "human-queued-busy.txt");
    expect(readAgyInputBox(queued)).toEqual({ ...EMPTY, queued: true });
    const updated = queued.replace("Press up to edit queued messages", "press ↑ to edit queued messages");
    expect(updated).not.toBe(queued);
    expect(readAgyInputBox(updated)).toEqual({ ...EMPTY, queued: true });
    expect(readAgyTakenMarkers(queued)).toContain("[hid:hmsg-0e0e0e0e-1111-2222-3333-444444444444]");
    expect(queued).not.toContain("1500000000000000002");   // a queued envelope shows its first row only
    expect(readAgyInputBox(pane(RIG, "busy-draft.txt"))).toEqual({ text: "typed while busy", collapsedPastes: 0 });
  });

  it("the empty composer's mode placeholder and AgEnD's statusLine footer read as an empty box (live 1.5.25 shape)", () => {
    expect(readAgyInputBox(agyBox("Auto mode: edits & safe commands auto-approved (shift+tab to cycle)", FOOTER.statusline))).toEqual(EMPTY);
    expect(readAgyInputBox(agyBox("Plan mode: research & plan only (shift+tab to cycle)"))).toEqual(EMPTY);
    expect(readAgyInputBox(agyBox("", "esc to cancel" + " ".repeat(97) + "rig-model"))).toEqual(EMPTY);
    expect(readAgyInputBox(agyBox("", " ".repeat(111) + "rig-model"))).toEqual(EMPTY);
  });

  it("dialogs, pickers and older screens without the box are unreadable", () => {
    for (const f of ["agy-1.3.1-trust-dialog.pane.txt", "agy-1.3.1-logged-out.pane.txt", "agy-1.3.5-audit/model-picker.pane.txt",
      "agy-1.5.9-banner/model-picker.pane.txt", "agy-1.5.20-retry-m3933/synthetic-retry-prompt-footer.txt",
      "agy-1.5.20-retry-m3933/synthetic-retry-prompt-below-error.txt", "agy-survey-3143/legacy-width-37.txt"]) {
      expect(readAgyInputBox(pane(FIX, f)), f).toBeNull();
      expect(readAgyTakenMarkers(pane(FIX, f)), f).toEqual([]);
    }
  });

  it("is anchored to the bottom and strict about the frame", () => {
    const box = agyBox("draft");
    expect(readAgyInputBox(box + "an unknown row under the footer\n")).toBeNull();     // more than one footer row
    expect(readAgyInputBox(box.replace(FOOTER.idle, "> Gemini 3.8 Flash      (current)"))).toBeNull();   // a picker row
    expect(readAgyInputBox(box.replace("> draft", "draft without the prompt"))).toBeNull();
    expect(readAgyInputBox(`${RULE}\n> one\nnot indented\n${RULE}\n`)).toBeNull();
    expect(readAgyInputBox(`${"─".repeat(60)}\n> one\n${RULE}\n`)).toBeNull();          // rules of different widths
    expect(readAgyInputBox(`  ${RULE}\n  > quoted box in a reply\n  ${RULE}\n`)).toBeNull();
  });

  it("the backend exposes it as readInputRow and readTakenMarkers", () => {
    const backend = new AntigravityBackend(mkdtempSync(join(tmpdir(), "agy-4948-")));
    expect(backend.readInputRow(pane(RIG, "draft-short.txt"))?.text).toBe("hello draft");
    expect(backend.readTakenMarkers(pane(RIG, "busy-paste-queued.txt"))).toEqual(["[agend-delivery-id:bbbbbbbb-2222-3333-4444-555555555555]"]);
    expect((backend as { getBottomReadyPattern?: unknown }).getBottomReadyPattern).toBeUndefined();
  });
});

const roots: Array<{ root: string; outbox: DeliveryOutbox; daemon: any }> = [];
afterEach(() => {
  for (const h of roots.splice(0)) {
    h.daemon.fenceDeliveryWritesForStop();
    h.outbox.close();
    rmSync(h.root, { recursive: true, force: true });
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const log: any = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } };
const person = nativeHumanOrigin("discord", "bot-one", "42", "person", false, "900")!;

/** What agy does with the Enter: takes it (echo), holds it in its queue (busy), leaves it in the box, or shows a picker. */
type AgyBehavior = "accepted" | "queued" | "stays" | "picker";

function agyHarness(behavior: AgyBehavior) {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), "agend-human-4948-"));
  process.env.HOME = root;
  process.env.AGEND_HOME = root;
  const dir = join(root, "instances/agy");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "window-id"), "@private");
  const backend = new AntigravityBackend(dir);
  const daemon: any = new Daemon("agy", {
    backend: "antigravity", working_directory: root, log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { max_age_hours: 0, grace_period_ms: 600000 },
  } as any, dir, false, backend as any, undefined, log);
  const state = { pane: agyBox(""), wire: "", epoch: 0 };
  const tmux = {
    getWindowId: () => "@private", capturePane: vi.fn(async () => state.pane), getPaneInputMode: async () => "raw",
    isWindowAlive: async () => true,
    pasteBuffer: vi.fn(async (wire: string) => { state.wire = wire; state.pane = agyBox(wire); return true; }),
    sendSpecialKey: vi.fn(async () => {
      if (behavior === "accepted") state.pane = echo(state.wire) + agyBox("");
      else if (behavior === "queued") state.pane = `⣯  Generating...\n▸ ${state.wire.split("\n")[0]}... (alt+m to send immediately)\n${agyBox("", FOOTER.queued)}`;
      else if (behavior === "picker") state.pane = echo(state.wire) + `${RULE}\n>\n${RULE}\n> Gemini 3.8 Flash      (current)\n`;
      return true;
    }),
    getLastPasteError: () => null, isLastPasteFailureRecoverable: () => false, getLastSendSpecialKeyError: () => null,
  };
  daemon.tmux = tmux;
  daemon.controlClient = {
    isIdle: () => true, waitUntilIdle: async () => true, hasOutputSince: () => false,
    getLastOutputAt: () => 0, getObservationResetAt: () => 0,
  };
  vi.spyOn(daemon, "wake").mockResolvedValue(undefined);
  vi.spyOn(daemon, "probeBlockingDialog").mockResolvedValue({ state: "clear" });
  vi.spyOn(daemon, "waitForInputTransientToClear").mockResolvedValue(true);
  vi.spyOn(daemon, "paneReadinessForDelivery").mockResolvedValue("ready");
  vi.spyOn(daemon, "waitForPaneReadyForDelivery").mockResolvedValue(true);
  vi.spyOn(daemon, "hasPositiveDeliveryInput").mockResolvedValue(true);
  vi.spyOn(daemon, "markTurnStarted").mockImplementation(() => {});
  const outbox = new DeliveryOutbox(join(root, "outbox.db"), "manager");
  const fm: any = Object.assign(Object.create(FleetManager.prototype), {
    managerBootId: "manager", deliveryOutbox: outbox, logger: log, shuttingDown: false,
    deliveryEpochs: new Map(), lastDeliveryAt: new Map(), ipcWaitTails: new Map(),
    lifecycle: { daemons: new Map([["agy", daemon]]), epochOf: () => state.epoch, isPaused: () => false },
    instanceIpcClients: new Map([["agy", { connected: true, send: vi.fn((p: any) => {
      daemon.pushChannelMessage(p.content, p.meta, undefined, p.delivery_epoch);
      return true;
    }) }]]),
  });
  roots.push({ root, outbox, daemon });
  return { root, outbox, fm, daemon, state, tmux };
}

async function deliver(h: ReturnType<typeof agyHarness>, body = "Reset only resource A") {
  const payload = {
    type: "fleet_inbound", content: body,
    meta: { message_id: "900", chat_id: "room", user: "person", user_id: "42", source: "discord", adapter_id: "bot-one" },
  };
  await h.fm.deliverHumanToInstance("agy", payload, person, body);
  await vi.advanceTimersByTimeAsync(60000);
  const p = h.fm.instanceIpcClients.get("agy").send.mock.calls[0][0];
  return { payload: p, row: p.meta.human_receipt_id ? h.outbox.getHumanReceipt(p.meta.human_receipt_id)! : null };
}
const relay = (h: ReturnType<typeof agyHarness>, messageId: string) => h.outbox.admit({
  operationId: "relay", sourceKey: "relay-4948", sourceInstance: "agy", sourceDaemonBootId: "boot",
  targetInstance: "worker", kind: "fleet_inbound", forwards: [messageId],
  payload: { type: "fleet_inbound", content: "relay", meta: { message_id: "xmsg-4948-forward", forwards: JSON.stringify([messageId]) } },
});

describe("agy human receipts (#4948)", () => {
  it("a message agy took (its echo above a readable box) is delivered with unique-id-pane, and can be forwarded", async () => {
    const h = agyHarness("accepted");
    const r = await deliver(h);
    expect(r.row).toMatchObject({ state: "delivered", proof_tag: "unique-id-pane", proof_mode: "idle_submit" });
    expect(readAgyInputBox(h.state.pane)).toEqual(EMPTY);
    expect(h.outbox.queryStatusForInstance("agy", { messageId: r.row!.message_id }).items[0])
      .toMatchObject({ state: "delivered", proof_kind: "unique-id-pane", origin: person });
    expect(relay(h, r.row!.message_id).delivery).toMatchObject({ kind: "fleet_inbound" });
  });

  it("a message agy holds in its own queue during a turn is delivered too: its first row carries the id", async () => {
    const h = agyHarness("queued");
    const r = await deliver(h);
    expect(h.state.pane).toMatch(/^▸ \[(?:hid|agend-human-id):/m);   // the legacy or compact human marker
    expect(r.row).toMatchObject({ state: "delivered", proof_tag: "unique-id-pane" });
  });

  it("a message still in the box after Enter is never proven, and cannot be forwarded", async () => {
    const h = agyHarness("stays");
    const r = await deliver(h);
    expect(readAgyInputBox(h.state.pane)!.text).toContain(r.row!.message_id);
    expect(r.row?.state).not.toBe("delivered");
    expect(r.row?.proof_tag ?? null).toBeNull();
    expect(() => relay(h, r.row!.message_id)).toThrow(/verification/i);
  });

  it("a screen whose box cannot be read (a picker under it) proves nothing, though the echo is on it", async () => {
    const h = agyHarness("picker");
    const r = await deliver(h);
    expect(readAgyInputBox(h.state.pane)).toBeNull();
    expect(h.state.pane).toContain(r.row!.message_id);
    expect(r.row?.state).not.toBe("delivered");
    expect(r.row?.proof_tag ?? null).toBeNull();
  });

  it("judged directly: our id in the box, or in a collapsed paste, is stranded and fires no human proof", () => {
    const h = agyHarness("accepted");
    const id = "hid:hmsg-4948-control";
    for (const [label, after] of [["in the box", agyBox(`[${id}]\n[user:rig@dc#1] hi`)], ["collapsed", agyBox("[Pasted text #1 +42 lines]")]] as const) {
      const humanPositive = vi.fn();
      const signature = { value: id, unique: true, humanPositive };
      const baseline = h.daemon["paneEvidence"](agyBox(""), signature);
      expect(h.daemon["judgeSubmission"](after, signature, baseline), label).toBe("stranded");
      expect(humanPositive, label).not.toHaveBeenCalled();
    }
  });

  it("before this fix (no reader) the same accepted screen stays uncertain: verification is not loosened elsewhere", async () => {
    const h = agyHarness("accepted");
    h.daemon.backend.readInputRow = undefined;
    h.daemon.backend.readTakenMarkers = undefined;
    const r = await deliver(h);
    expect(r.row?.state).toBe("uncertain");
    expect(r.row?.proof_tag).toBeNull();
    expect(() => relay(h, r.row!.message_id)).toThrow(/verification/i);
  });
});
