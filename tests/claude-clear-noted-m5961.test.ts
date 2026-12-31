/**
 * M-5961, found with the real Claude Code 2.1.356 and 2.1.358: without a status line, the proof that AgEnD's own `/clear` arrived takes
 * longer than the CLI may live. A stop came first, and the next start resumed what had been cleared. So the record knows it before the
 * text is typed. The real Daemon delivers here, up to the terminal: a stub that serves a real pane (tests/fixtures) and is slow to prove.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { closeLaunch, emptyRecord, noteLaunch, placeOf, readConversationRecord, writeConversationRecord } from "../src/claude-conversation.js";

const AT_PROMPT = readFileSync(join(process.cwd(), "tests", "fixtures", "claude-2.1.296-after-turn.pane.txt"), "utf8"), ID = "11111111-2222-4333-8444-555555555555";
let dir: string; const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger } as any;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agend-5961c-")); mkdirSync(join(dir, "inst")); vi.stubEnv("HOME", dir); vi.stubEnv("AGEND_HOME", dir); vi.stubEnv("CLAUDE_CONFIG_DIR", ""); });
afterEach(() => { chmodSync(join(dir, "inst"), 0o700); rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

/** A running agent in its conversation; `paste` is what the terminal does with the text. */
function rig(paste: (d: any) => Promise<boolean>) {
  const inst = join(dir, "inst"), d: any = new Daemon("w", { working_directory: dir, backend: "claude-code", log_level: "silent", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } } as any, inst, false, new ClaudeCodeBackend(inst), undefined, logger);
  const place = placeOf(null, dir), record = { ...emptyRecord(), own: { ...place, id: ID }, next: "resume" as const }, launch = d.backend.modelObservationLaunch().id;
  writeConversationRecord(inst, noteLaunch({ dataDir: dir }, record, launch, place).record); d.notedClaudeLaunch = launch; const pasted: string[] = [];
  d.tmux = { isWindowAlive: async () => true, getWindowId: () => "@1", capturePane: async () => AT_PROMPT, capturePaneWithHistory: async () => AT_PROMPT, sendSpecialKey: async () => true, sendKeys: async () => true, pasteText: async () => true, getLastPasteError: () => "no such pane", isLastPasteFailureRecoverable: () => false, lastInputWasNotSent: () => true,
    pasteBuffer: async (text: string) => { pasted.push(text); return paste(d); } };
  return { d, pasted, clear: () => { d.queueRawPaste("/clear", d.deliveryEpoch, false, undefined, undefined, undefined, "clear"); return d.pasteLock as Promise<void>; }, note: () => readConversationRecord(inst)!.launch!.switched === true, close: () => closeLaunch({ dataDir: dir }, readConversationRecord(inst)!, null) };
}
it("noted when the text goes into the terminal, not once its arrival is proven: a start that comes first begins a new conversation and says why", async () => {
  let atPaste: boolean | null = null, go!: () => void; const never = new Promise<boolean>((resolve) => { go = () => resolve(true); }), r = rig(async () => { atPaste = r.note(); return never; });
  void r.clear(); await vi.waitFor(() => expect(r.pasted).toEqual(["/clear"]), { timeout: 8000 }); expect(atPaste).toBe(true); expect(r.close()).toMatchObject({ own: null, next: "new", due: [{ what: "clear-unseen" }] }); r.d.deliveryWritesStopping = true; go();
}, 20_000);
it("taken back when nothing was typed: the conversation goes on; but not one that was noted before", async () => {
  const r = rig(async () => false); await r.clear(); expect(r.pasted).toEqual(["/clear"]); expect(r.note()).toBe(false); expect(r.close()).toMatchObject({ own: { id: ID }, next: "resume", due: [] });
  expect(r.d.noteClaudeCleared()).toBe(true); await r.clear(); expect(r.pasted).toHaveLength(2); expect(r.note()).toBe(true);
}, 20_000);
it("not typed when it can't be written down (Prism, S-1707): the terminal gets nothing, the conversation goes on, and the next /clear works", async () => {
  const r = rig(async () => true), refused = vi.fn(); r.d.on("clear_not_noted", refused); chmodSync(join(dir, "inst"), 0o500); await r.clear(); expect(r.pasted).toEqual([]); expect(refused).toHaveBeenCalledTimes(1); expect(r.note()).toBe(false); expect(r.close()).toMatchObject({ own: { id: ID }, next: "resume", due: [] });
  chmodSync(join(dir, "inst"), 0o700); void r.clear(); await vi.waitFor(() => expect(r.pasted).toEqual(["/clear"]), { timeout: 8000 }); expect(r.note()).toBe(true); expect(refused).toHaveBeenCalledTimes(1); r.d.deliveryWritesStopping = true;
}, 20_000);
it("not typed when the record of this launch can't be read; a launch that no record knows is no reason", async () => {
  const r = rig(async () => true), refused = vi.fn(), path = join(dir, "inst", "claude-conversation.json"); r.d.on("clear_not_noted", refused); writeFileSync(path, "{broken"); await r.clear(); expect(r.pasted).toEqual([]); expect(refused).toHaveBeenCalledTimes(1); expect(readFileSync(path, "utf8")).toBe("{broken");
  r.d.notedClaudeLaunch = null; void r.clear(); await vi.waitFor(() => expect(r.pasted).toEqual(["/clear"]), { timeout: 8000 }); r.d.deliveryWritesStopping = true;
}, 20_000);
