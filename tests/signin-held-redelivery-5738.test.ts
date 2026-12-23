/**
 * #5738 (Rule 3 rig, head run): General held for an expired sign-in kept two messages: MSG-2, which the CLI swallowed
 * (written, answered by "Not logged in"), and MSG-3, held before any write. After the sign-in, the restarted CLI
 * reconciled both ("redelivered: 2"), but MSG-3's write threw "Human delivery preparation is unavailable" and it was lost:
 * a message held before its first write still carried the old CLI's one-time human_prepare_token, which only that daemon's
 * memory knew. MSG-2 reached the model once (its original swallowed turn plus the "SENT AGAIN" resend in one request).
 *
 * Expected: across the restart each kept message is pushed exactly once, in the order it was kept, with no receipt binding
 * and no stale prepare token, so its write cannot throw; a second reconciliation sends nothing more.
 *
 * Isolation: temp dirs; no tmux, no CLI, no network.
 */
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/daemon.js";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { QueuedHandoffStore } from "../src/queued-handoffs.js";
import type { Logger } from "../src/logger.js";

const logger = pino({ level: "silent" }) as Logger;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-5738-")); dirs.push(d); return d; };

const TEXT = "Not logged in · Please run /login";
const RECORD = () => ({
  parentUuid: "p", isSidechain: false, type: "assistant", uuid: "u", timestamp: new Date().toISOString(),
  message: { id: "m", model: "<synthetic>", role: "assistant", stop_reason: "stop_sequence", type: "message", content: [{ type: "text", text: TEXT }] },
  error: "authentication_failed", isApiErrorMessage: true, sessionId: "s", version: "2.1.354",
});
const PERSON = { chat_id: "", human_receipt_id: "hmsg-2", human_owner_key: "k", human_daemon_owner: "o", human_wire_sha256: "s" };
const WIRE2 = "[hid:hmsg-2]\n[user:web-user@web#web-user] MSG-2 please answer";

function heldGeneral() {
  const dir = tmp();
  const daemon = new Daemon("general", { working_directory: dir, log_level: "silent", backend: "claude-code" } as any, dir, false, undefined, undefined, logger) as any;
  const transcript = join(tmp(), "session.jsonl");
  writeFileSync(transcript, `${JSON.stringify({ type: "user", message: { role: "user", content: WIRE2 } })}\n`);
  const monitor = new TranscriptMonitor(tmp(), logger) as any;
  monitor.currentPath = () => transcript;
  daemon.transcriptMonitor = monitor;
  monitor.on("api_error", (text: string, status: number | null, at: number | null, kind: string | null) => daemon.noteClaudeApiError(text, status, kind, at));
  // MSG-2: written to the idle CLI, which then recorded that its sign-in ended (swallowed).
  daemon.noteIdleSubmission("claude-code", "[hid:hmsg-2]", WIRE2, { content: "MSG-2 please answer", meta: { ...PERSON, message_id: "web-2" } });
  monitor.processEntry(RECORD());
  expect(daemon.claudeSignInLostIssue()).not.toBeNull();
  // MSG-3: arrives during the hold, carrying this CLI's one-time prepare token, and is kept before any write.
  const verdict: any = { trackHandoff: { content: "MSG-3 still there",
    meta: { chat_id: "", message_id: "web-3", human_receipt_id: "hmsg-3", human_owner_key: "k", human_daemon_owner: "o", human_wire_sha256: "s3", human_prepare_token: "tok-old-cli" } } };
  expect(daemon.refuseBlockedDelivery(verdict, undefined, "[hid:hmsg-3]\n[user:web-user@web#web-user] MSG-3 still there")).toBe(true);
  const store = new QueuedHandoffStore(dir);
  expect(store.list().map((e: any) => e.content)).toEqual(["MSG-2 please answer", "MSG-3 still there"]);
  return { daemon, transcript, store };
}

/** The restart after the sign-in: a new CLI on the same instance folder, whose pushes are recorded. */
function nextCli(daemon: any) {
  daemon.spawnGeneration++;
  const pushed: Array<[string, Record<string, string>]> = [];
  daemon.pushChannelMessage = (content: string, meta: Record<string, string>) => { pushed.push([content, meta]); };
  return pushed;
}

describe("#5738: kept messages land exactly once, in order, across the sign-in restart", () => {
  it("MSG-2 then MSG-3, each once; neither carries a receipt binding or the gone CLI's prepare token", async () => {
    const { daemon, transcript } = heldGeneral();
    const pushed = nextCli(daemon);
    appendFileSync(transcript, `${JSON.stringify({ type: "system", subtype: "informational", content: "resumed" })}\n`);
    await daemon.reconcileQueuedHandoffs();
    expect(pushed.map(([content]) => content)).toEqual(["MSG-2 please answer", "MSG-3 still there"]);
    for (const [, meta] of pushed) {
      for (const key of ["human_receipt_id", "human_owner_key", "human_daemon_owner", "human_wire_sha256", "human_prepare_token"]) expect(meta).not.toHaveProperty(key);
      expect(meta.handoff_redeliveries).toBe("1");
    }
  });

  it("the new CLI can write MSG-3: its meta no longer points at a preparation only the old daemon had", async () => {
    const { daemon, transcript } = heldGeneral();
    const pushed = nextCli(daemon);
    appendFileSync(transcript, `${JSON.stringify({ type: "system", subtype: "informational", content: "resumed" })}\n`);
    await daemon.reconcileQueuedHandoffs();
    const msg3 = pushed.find(([content]) => content === "MSG-3 still there")![1];
    expect(() => daemon.prepareHumanReceiptWrite(msg3, "fallback")).not.toThrow();
    // Control: the stale token is exactly what threw in the rig.
    expect(() => daemon.prepareHumanReceiptWrite({ ...msg3, human_prepare_token: "tok-old-cli", human_receipt_id: "hmsg-3" }, "fallback"))
      .toThrow("Human delivery preparation is unavailable");
  });

  it("a second reconciliation by the same CLI sends nothing more (each record is now this CLI's)", async () => {
    const { daemon, transcript, store } = heldGeneral();
    const pushed = nextCli(daemon);
    appendFileSync(transcript, `${JSON.stringify({ type: "system", subtype: "informational", content: "resumed" })}\n`);
    await daemon.reconcileQueuedHandoffs();
    await daemon.reconcileQueuedHandoffs();
    expect(pushed).toHaveLength(2);
    expect(store.list().map((e: any) => [e.content, e.holder === daemon.handoffHolder(), e.redeliveries]))
      .toEqual([["MSG-2 please answer", true, 1], ["MSG-3 still there", true, 1]]);
  });
});
