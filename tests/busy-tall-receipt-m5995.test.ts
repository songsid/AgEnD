/**
 * M-5995: a person's message taller than the screen stayed "uncertain" when it came just as the agent's turn ended. AgEnD still
 * counted the agent as busy, so it looked for a queue; the CLI took the text at once, and the receipt's own marker, in the first
 * line, left the screen. The idle path also reads the scrollback; the busy path looked at the screen only and gave up. Now it takes
 * the same second look: same marker, same judge, never a second paste or another Enter. The screens are captures of the real CLIs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { CodexBackend } from "../src/backend/codex.js";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";

const FIX = join(import.meta.dirname, "fixtures"), claude = (name: string) => readFileSync(join(FIX, `claude-2.1.293-${name}.pane.txt`), "utf8");
const codex = (name: string) => readFileSync(join(FIX, "codex-receipt-3578", `${name}.pane.txt`), "utf8");
const codexIdle = codex("idle");
/** The working screen without the echo the capture holds: what is left once a taller message has scrolled by. */
const codexBusy = codex("submitted-busy").replace(/^› \[agend-human-id:[\s\S]*?\n\n/m, "\n");
const SCREENS = {
  "claude-code": { idle: claude("idle-empty"), busy: claude("busy-empty") },
  codex: { idle: codexIdle, busy: codexBusy },
};
type Cli = keyof typeof SCREENS;
const CLIS: Cli[] = ["claude-code", "codex"];
const BODY = Array.from({ length: 78 }, (_, i) => `line ${i + 1}`).join("\n");
const log: any = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } };
const person = nativeHumanOrigin("telegram", "bot-one", "42", "person", false, "900")!;

interface State { wire: string; enters: number; idled: boolean; looks: number }
interface Case {
  /** The screen after the Enter; by default the end of our text above the CLI's screen, its beginning gone. */
  after?: (s: State, cli: Cli) => string;
  /** The scrollback; by default the whole message above the CLI's screen. */
  history?: (s: State, cli: Cli) => string;
  /** AgEnD delivers this message again: the same marker may already stand in the scrollback. */
  again?: boolean;
  /** Runs at each scrollback read. */
  onHistory?: (daemon: any, s: State) => void;
}

const open: Array<{ root: string; outbox: DeliveryOutbox; daemon: any }> = [];
let saved: Record<string, string | undefined>;
beforeEach(() => { saved = Object.fromEntries(["HOME", "AGEND_HOME", "CODEX_HOME"].map(k => [k, process.env[k]])); vi.useFakeTimers(); });
afterEach(() => {
  for (const h of open.splice(0)) { h.daemon.fenceDeliveryWritesForStop(); h.outbox.close(); rmSync(h.root, { recursive: true, force: true }); }
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.useRealTimers(); vi.restoreAllMocks();
});

/** The real receipt, the real write and the real judge; only the pane and its keys are stand-ins. */
async function send(cli: Cli, c: Case = {}) {
  const root = mkdtempSync(join(tmpdir(), "agend-m5995-")), dir = join(root, "instances/worker");
  process.env.HOME = root; process.env.AGEND_HOME = root; process.env.CODEX_HOME = join(root, "codex");
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "window-id"), "@private");
  const outbox = new DeliveryOutbox(join(root, "outbox.db"), "manager");
  const daemon: any = new Daemon("worker", { backend: cli, working_directory: root, log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { max_age_hours: 0, grace_period_ms: 600_000 } } as any,
    dir, false, (cli === "codex" ? new CodexBackend(dir) : new ClaudeCodeBackend(dir)) as any, undefined, log);
  open.push({ root, outbox, daemon });
  const s: State = { wire: "", enters: 0, idled: false, looks: 0 }, screens = SCREENS[cli];
  const now = () => s.idled ? screens.idle : screens.busy, tail = () => s.wire.split("\n").slice(-20).join("\n");
  const screen = () => !s.enters ? now() : c.after ? c.after(s, cli) : `${tail()}\n${now()}`;
  const tmux = {
    getWindowId: () => "@private", getPaneInputMode: async () => "raw", isWindowAlive: async () => true,
    capturePane: vi.fn(async () => screen()),
    capturePaneWithHistory: vi.fn(async () => { s.looks++; c.onHistory?.(daemon, s); return s.wire ? (c.history ?? ((x: State) => `${x.wire}\n${screens.idle}`))(s, cli) : screen(); }),
    pasteBuffer: vi.fn(async (wire: string) => { s.wire = wire; return true; }),
    sendSpecialKey: vi.fn(async (key: string) => { if (key === "Enter") s.enters++; return true; }),
    getLastPasteError: () => null, isLastPasteFailureRecoverable: () => false, getLastSendSpecialKeyError: () => null,
  };
  daemon.controlClient = { isIdle: () => s.idled, waitUntilIdle: vi.fn(async () => { s.idled = true; return true; }), hasOutputSince: () => true, getLastOutputAt: () => 0, getObservationResetAt: () => 0 };
  vi.spyOn(daemon, "wake").mockResolvedValue(undefined);
  vi.spyOn(daemon, "probeBlockingDialog").mockResolvedValue({ state: "clear" });
  vi.spyOn(daemon, "waitForInputTransientToClear").mockResolvedValue(true);
  vi.spyOn(daemon, "paneReadinessForDelivery").mockResolvedValue("busy");
  vi.spyOn(daemon, "waitForPaneReadyForDelivery").mockResolvedValue(true);
  vi.spyOn(daemon, "hasPositiveDeliveryInput").mockResolvedValue(true);
  vi.spyOn(daemon, "markTurnStarted").mockImplementation(() => {});
  daemon.tmux = tmux;
  const confirmed = vi.fn(); daemon.on("message_confirmed", confirmed);   // the ✅ in the chat
  const fm: any = Object.assign(Object.create(FleetManager.prototype), {
    worlds: new Map(), managerBootId: "manager", deliveryOutbox: outbox, logger: log, shuttingDown: false,
    deliveryEpochs: new Map(), lastDeliveryAt: new Map(), ipcWaitTails: new Map(),
    lifecycle: { daemons: new Map([["worker", daemon]]), epochOf: () => 0, isPaused: () => false },
    instanceIpcClients: new Map([["worker", { connected: true, send: vi.fn((p: any) => {
      if (c.again) vi.spyOn(daemon, "redeliveryStillOurs").mockReturnValue(true);
      daemon.pushChannelMessage(p.content, c.again ? { ...p.meta, handoff_redelivery: "kept-1", handoff_redeliveries: "1" } : p.meta, undefined, p.delivery_epoch); return true; }) }]]),
  });
  const payload = { type: "fleet_inbound", content: BODY, meta: { message_id: "900", chat_id: "room", user: "person", user_id: "42", source: "telegram", adapter_id: "bot-one" } };
  await fm.deliverHumanToInstance("worker", payload, person, BODY);
  await vi.advanceTimersByTimeAsync(60_000);
  const meta = fm.instanceIpcClients.get("worker").send.mock.calls.at(-1)[0].meta;
  return { row: outbox.getHumanReceipt(meta.human_receipt_id)!, tmux, s, confirmed };
}
const once = (r: Awaited<ReturnType<typeof send>>) => { expect(r.tmux.pasteBuffer).toHaveBeenCalledTimes(1); expect(r.s.enters).toBe(1); };

describe("M-5995: a tall message from a person, just as the agent's turn ends", () => {
  it.each(CLIS)("%s: its marker, scrolled off the screen, is found in the scrollback: delivered, one paste, one Enter", async cli => {
    const r = await send(cli);
    expect(r.s.wire.split("\n").length).toBeGreaterThan(78);
    expect(r.row).toMatchObject({ state: "delivered", proof_tag: "unique-id-pane", proof_mode: "native_queue_handoff" });
    expect(r.confirmed).toHaveBeenCalledTimes(1);
    once(r);
  });
  it.each(CLIS)("%s: the marker nowhere, only the end of the text: still uncertain, and nothing is sent again", async cli => {
    const r = await send(cli, { history: (s, c) => `${s.wire.split("\n").slice(-20).join("\n")}\n${SCREENS[c].idle}` });
    expect(r.s.looks).toBeGreaterThan(0);
    expect(r.row.state).not.toBe("delivered"); expect(r.row.proof_tag).toBeNull(); expect(r.confirmed).not.toHaveBeenCalled();
    once(r);
  });
  it.each(CLIS)("%s: a screen whose box can't be read is never overruled by the scrollback", async cli => {
    const r = await send(cli, { history: s => `${s.wire}\nan unknown screen` });
    expect(r.s.looks).toBeGreaterThan(0);
    expect(r.row.state).not.toBe("delivered"); expect(r.row.proof_tag).toBeNull(); expect(r.confirmed).not.toHaveBeenCalled();
    once(r);
  });
  it.each(CLIS)("%s: the end of the text still in the box, its first line only in an older frame: not delivered, no other Enter", async cli => {
    // The CLI's empty box, holding the last lines of our text instead.
    const held = (s: State) => SCREENS[cli].idle.replace(/^([❯›])[^\n]*$/m, (_row, mark) => `${mark} line 77\n  line 78`);
    const r = await send(cli, { after: held, history: s => `${s.wire}\n${held(s)}` });
    expect(held(r.s)).not.toBe(SCREENS[cli].idle);
    expect(r.s.looks).toBeGreaterThan(0);
    expect(r.row.state).not.toBe("delivered"); expect(r.row.proof_tag).toBeNull(); expect(r.confirmed).not.toHaveBeenCalled();
    once(r);
  });
  it.each(CLIS)("%s: a message delivered again: a copy of its marker in the scrollback may be the first one and proves nothing", async cli => {
    const r = await send(cli, { again: true });
    expect(r.s.wire).not.toBe(""); expect(r.s.looks).toBe(0);
    expect(r.row.state).not.toBe("delivered"); expect(r.row.proof_tag).toBeNull(); expect(r.confirmed).not.toHaveBeenCalled();
    once(r);
  });
  it.each(CLIS)("%s: the window was replaced during the look: the new window proves nothing", async cli => {
    const r = await send(cli, { onHistory: (daemon, s) => { if (s.wire) daemon.spawnGeneration++; } });
    expect(r.s.looks).toBeGreaterThan(0);
    expect(r.row.state).not.toBe("delivered"); expect(r.row.proof_tag).toBeNull(); expect(r.confirmed).not.toHaveBeenCalled();
    once(r);
  });
});
