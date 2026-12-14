/**
 * M-4513: a session title too wide for the box's upper rule is cut with `…` and keeps no dash before it — the row is
 * ` <title>… ─` from column 0. Seen live on Claude Code 2.1.346 (a 120-column fleet pane): a branched session's title
 * was its first message, a person's web message holding wide CJK characters. M-4442's reader wanted at least four dashes
 * before a title, so it found no box: every person's message to that agent, from Discord and the web alike, was
 * post-submit proof "unverifiable", its receipt stayed "uncertain" with no proof_kind, and `forwards` refused it.
 *
 * TITLED is the captured row's shape at its captured width (120 columns, wide characters counted as two), with the
 * receipt id, the person and the title words made up.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { FleetManager } from "../src/fleet-manager.js";
import { ClaudeCodeBackend, ClaudePaneDetectors, claudeAccountCopiedNow, readClaudeInputBox } from "../src/backend/claude-code.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";

const live = readFileSync(join(__dirname, "fixtures", "claude-2.1.341-titled-box.pane.txt"), "utf8");
const rows = live.split("\n");
const top = rows.findIndex(r => / my-title ─\s*$/.test(r));
const CUT = " [hid:hmsg-00000000-0000-4000-8000-000000000000] [user:rig-perso@web:v#100000000000000001] 這是測試用的標題文 ( (Bran… ─";
const columns = (s: string) => [...s].reduce((n, c) => n + (/[　-鿿＀-￯]/.test(c) ? 2 : 1), 0);
const withTop = (row: string, typed?: string) => {
  const r = [...rows]; r[top] = row;
  if (typed !== undefined) r[top + 1] = `❯ ${typed}`;
  return r.join("\n");
};
const EMPTY = { text: "", collapsedPastes: 0 };

describe("a box whose title was cut with no dash before it (live 2.1.346 row)", () => {
  it("the row fills the 120-column pane and starts with the title, not a dash", () => {
    expect([columns(CUT), CUT.startsWith(" [hid:"), CUT.endsWith("… ─")]).toEqual([120, true, true]);
  });
  it("is read: the empty box, and with what is typed in it", () => {
    expect(readClaudeInputBox(withTop(CUT))).toEqual(EMPTY);
    expect(readClaudeInputBox(withTop(CUT, "hello there"))).toEqual({ text: "hello there", collapsedPastes: 0 });
  });
  it("one to three dashes before a cut title make the rule too", () => {
    for (const n of [1, 2, 3]) expect(readClaudeInputBox(withTop("─".repeat(n) + CUT)), String(n)).toEqual(EMPTY);
  });
  it("the account-copy check finds the same box", () => {
    const r = [...rows]; r[top] = CUT;
    r.splice(top, 0, "∷ Copied to work. The original stays with personal.", "");
    expect(claudeAccountCopiedNow(r.join("\n"), "work")).toBe(true);
  });
  it("a live retry row above that box is still the 429 retry (CLAUDE_LIVE_TAIL)", () => {
    const retry = readFileSync(join(__dirname, "fixtures", "claude-2.1.306-error-429-retrying-statusline.pane.txt"), "utf8");
    const cut = retry.split("\n").map((r, i, all) => (i === all.findIndex(x => /^─{10,}\s*$/.test(x)) ? CUT : r)).join("\n");
    const types = new ClaudePaneDetectors().getErrorPatterns().filter(e => { e.pattern.lastIndex = 0; return e.pattern.test(cut); }).map(e => e.type);
    expect(cut).not.toBe(retry);
    expect(types).toEqual(["rate_limit"]);
  });
});

describe("still no false box", () => {
  it("a title row with fewer than four dashes and no cut mark is not the rule", () => {
    expect(readClaudeInputBox(withTop(CUT.replace("… ─", " ─")))).toBeNull();
    expect(readClaudeInputBox(withTop("─" + CUT.replace("… ─", " ─")))).toBeNull();
  });
  it("the cut row quoted in the transcript (indented) does not start a box", () => {
    expect(readClaudeInputBox(withTop(`  ${CUT}`))).toBeNull();
  });
  it("a cut title with no rule after it is not a title", () => {
    expect(readClaudeInputBox(withTop(CUT.slice(0, -2)))).toBeNull();
  });
});

// The receipt itself, end to end: a Discord person's message, pasted into a Claude pane whose box carries the cut title,
// submitted, and echoed above the box. Before the fix the box was unreadable here and the receipt stayed "uncertain".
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
const boxWith = (text: string) => withTop(CUT, text.split("\n").join("\n  "));
const echoed = (wire: string) => {
  const r = [...rows]; r[top] = CUT;
  r.splice(top, 0, ...wire.split("\n").map((line, i) => (i === 0 ? `❯ ${line}` : `  ${line}`)), "");
  return r.join("\n");
};

function claudeHarness() {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), "agend-human-m4513-"));
  process.env.HOME = root;
  process.env.AGEND_HOME = root;
  const dir = join(root, "instances/cc");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "window-id"), "@private");
  const backend = new ClaudeCodeBackend(dir);
  const daemon: any = new Daemon("cc", {
    backend: "claude-code", working_directory: root, log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { max_age_hours: 0, grace_period_ms: 600000 },
  } as any, dir, false, backend as any, undefined, log);
  const state = { pane: withTop(CUT), wire: "" };
  daemon.tmux = {
    getWindowId: () => "@private", capturePane: vi.fn(async () => state.pane), getPaneInputMode: async () => "raw",
    isWindowAlive: async () => true,
    pasteBuffer: vi.fn(async (wire: string) => { state.wire = wire; state.pane = boxWith(wire); return true; }),
    sendSpecialKey: vi.fn(async () => { state.pane = echoed(state.wire); return true; }),
    getLastPasteError: () => null, isLastPasteFailureRecoverable: () => false, getLastSendSpecialKeyError: () => null,
  };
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
    lifecycle: { daemons: new Map([["cc", daemon]]), epochOf: () => 0, isPaused: () => false },
    instanceIpcClients: new Map([["cc", { connected: true, send: vi.fn((p: any) => {
      daemon.pushChannelMessage(p.content, p.meta, undefined, p.delivery_epoch);
      return true;
    }) }]]),
  });
  roots.push({ root, outbox, daemon });
  return { outbox, fm, state };
}

describe("a Discord person's message to a Claude pane with the cut title (M-4513)", () => {
  it("is delivered with unique-id-pane and can be forwarded", async () => {
    const h = claudeHarness();
    const body = "Deploy the tag";
    await h.fm.deliverHumanToInstance("cc", {
      type: "fleet_inbound", content: body,
      meta: { message_id: "900", chat_id: "room", user: "person", user_id: "42", source: "discord", adapter_id: "bot-one" },
    }, person, body);
    await vi.advanceTimersByTimeAsync(60000);
    const sent = h.fm.instanceIpcClients.get("cc").send.mock.calls[0][0];
    const row = h.outbox.getHumanReceipt(sent.meta.human_receipt_id)!;
    expect(h.state.wire).toContain(row.message_id);
    expect(readClaudeInputBox(h.state.pane)).toEqual(EMPTY);
    expect(row).toMatchObject({ state: "delivered", proof_tag: "unique-id-pane", proof_mode: "idle_submit" });
    expect(h.outbox.queryStatusForInstance("cc", { messageId: row.message_id }).items[0])
      .toMatchObject({ state: "delivered", proof_kind: "unique-id-pane", origin: person });
    expect(h.outbox.admit({
      operationId: "relay", sourceKey: "relay-m4513", sourceInstance: "cc", sourceDaemonBootId: "boot",
      targetInstance: "worker", kind: "fleet_inbound", forwards: [row.message_id],
      payload: { type: "fleet_inbound", content: "relay", meta: { message_id: "xmsg-m4513-forward", forwards: JSON.stringify([row.message_id]) } },
    }).delivery).toMatchObject({ kind: "fleet_inbound" });
  });
});
