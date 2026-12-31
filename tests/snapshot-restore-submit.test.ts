import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { CodexBackend } from "../src/backend/codex.js";

/**
 * The session snapshot is a one-shot: buildSnapshotPrompt deletes
 * rotation-state.json as it renders the prompt, so if the paste is never
 * submitted the previous session's context is gone with nothing to retry from.
 * It used to go out through tmux.pasteText — one Enter, no verification — and
 * "snapshot_injected" was emitted regardless, which is exactly how a lost
 * context restore stays invisible.
 */
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeDaemon() {
  const dir = mkdtempSync(join(tmpdir(), "agend-snapshot-restore-"));
  dirs.push(dir);
  writeFileSync(join(dir, "rotation-state.json"), JSON.stringify({
    reason: "context_rotation",
    working_directory: "/tmp",
    recent_user_messages: ["carry on with the migration"],
  }));
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const daemon = new Daemon("snapshot-test", {
    working_directory: "/tmp",
    backend: "codex",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    log_level: "silent",
  } as any, dir, false, new CodexBackend(dir) as any, undefined, { child: () => logger } as any) as any;

  let pane = "› Ask Codex to do anything\n  Context 100% left";
  const paste = vi.fn(async (text: string) => { pane = text; return true; });
  daemon.tmux = {
    pasteBuffer: paste,
    sendSpecialKey: vi.fn(async () => true),
    capturePane: async () => pane,
    getLastSendSpecialKeyError: () => null,
  };
  const events: string[] = [];
  for (const e of ["snapshot_injected", "snapshot_failed"]) daemon.on(e, () => events.push(e));
  return { daemon, events, setPane: (p: string) => { pane = p; }, paste };
}

describe("S-1599: the handover after a switch to another CLI", () => {
  const handover = () => { const h = { text: "[system:handover]\nYou now run on Codex instead of Claude Code.", taken: 0, accept() { h.taken++; } }; return h; };
  it("is taken once the CLI has it, and not before: an Enter that was dropped leaves it due", async () => {
    const h = makeDaemon(), note = handover();
    h.daemon.setSwitchHandover(note);
    h.paste.mockImplementation(async (text: string) => { h.setPane(`› ${text}\n  Context 100% left`); return true; });
    await h.daemon.giveSwitchHandover();
    expect(note.taken).toBe(0);
    h.setPane("› Ask Codex to do anything\n  Context 100% left");
    h.paste.mockImplementation(async (text: string) => { h.setPane(`› ${text}\n• Working (1s)\n› Ask Codex to do anything\n  Context 100% left`); return true; });
    await h.daemon.giveSwitchHandover();
    expect(note.taken).toBe(1);
    const sent = h.paste.mock.calls.length;
    await h.daemon.giveSwitchHandover();
    expect([note.taken, h.paste.mock.calls.length]).toEqual([1, sent]);
  }, 30_000);
  it("is never typed into a sign-in screen", async () => {
    const h = makeDaemon(), note = handover();
    h.daemon.backend.signInScreenActive = () => true;
    h.daemon.setSwitchHandover(note);
    await h.daemon.giveSwitchHandover();
    expect([h.paste.mock.calls.length, note.taken]).toEqual([0, 0]);
  }, 15_000);
  // S-1613, seen in a real round: Codex had the handover, but its box wasn't painted again yet when AgEnD looked, once.
  const BOX = "› Ask Codex to do anything\n  Context 100% left";
  it.each([[600, 1], [60_000, 0]])("Codex's box is painted again %i ms after Enter: taken %i times, never pasted or entered twice", async (after, taken) => {
    const h = makeDaemon(), note = handover();
    h.daemon.setSwitchHandover(note);
    let entered = 0;
    h.paste.mockImplementation(async (text: string) => { h.setPane(`› ${text}\n  Context 100% left`); return true; });
    const enter = vi.fn(async () => {
      entered = Date.now();
      return true;
    });
    h.daemon.tmux.sendSpecialKey = enter;
    const drawn = h.daemon.tmux.capturePane;
    h.daemon.tmux.capturePane = async () => !entered ? drawn() : Date.now() - entered < after
      ? `› ${note.text}\n\n\n` : `› ${note.text}\n\n• Noted.\n\n${BOX}`;
    await h.daemon.giveSwitchHandover();
    expect([note.taken, h.daemon.handoverMissed, h.paste.mock.calls.length, enter.mock.calls.length]).toEqual([taken, taken === 0, 1, 1]);
  }, 20_000);
  // S-1613, a real round: with a few messages in it the note is taller than the pane, and its beginning is gone at the first look.
  it.each([["taken", 1], ["still in the box: its Enter was dropped", 0], ["gone, and an older text on screen ends the same way", 0]])("a handover taller than the pane: %s", async (what, taken) => {
    const h = makeDaemon(), end = "Do NOT reply to this message: wait for the next one.", note = handover();
    note.text = ["[system:handover]", "You now run on Codex instead of Claude Code.", ...Array.from({ length: 40 }, (_, i) => `web-user: message ${i}`), "", end].join("\n");
    h.daemon.setSwitchHandover(note);
    const view = (screen: string) => screen.split("\n").slice(-36).join("\n"), before = what.startsWith("gone") ? `› an older text\n  ${end}\n\n• Noted.\n\n${BOX}` : BOX;
    h.setPane(before);
    h.paste.mockImplementation(async (text: string) => { h.setPane(view(what.startsWith("gone") ? before : `› ${text}\n\n  Context 100% left`)); return true; });
    const enter = vi.fn(async () => { if (taken) h.setPane(view(`› ${note.text}\n\n• Noted.\n\n${BOX}`)); return true; });
    h.daemon.tmux.sendSpecialKey = enter;
    await h.daemon.giveSwitchHandover();
    expect([note.taken, h.daemon.handoverMissed, h.paste.mock.calls.length, enter.mock.calls.length]).toEqual([taken, taken === 0, 1, 1]);
  }, 20_000);
  it.each([["own", true], ["folder", true], [null, true], ["fresh", false]])("S-1613: before it is given it hears what the CLI came up in (%s)", async (conversation, resumed) => {
    const h = makeDaemon(), note = { text: "whole", accept() {}, launched(on: boolean) { note.text = `resumed ${on}`; } };
    h.daemon.launchConversation = conversation;
    h.daemon.setSwitchHandover(note);
    await h.daemon.giveSwitchHandover();
    expect(h.paste.mock.calls[0]![0]).toBe(`resumed ${resumed}`);
  }, 15_000);
  it.each([["it runs, and only the note was missed", { alive: true }, false, true], ["it has ended", { alive: false }, false, false], ["its window is gone", null, false, false], ["it asks for a sign-in", { alive: true }, true, false]])("S-1613: whether the CLI came up at all: %s", async (_what, status, signIn, up) => {
    const h = makeDaemon(), note = handover();
    h.daemon.tmux.getPaneStatus = async () => status;
    h.daemon.backend.signInScreenActive = () => signIn;
    h.daemon.tmux.pasteBuffer = async () => false;
    h.daemon.setSwitchHandover(note);
    await h.daemon.giveSwitchHandover();
    expect([note.taken, h.daemon.switchedCliUp]).toEqual([0, up]);
  }, 15_000);
  it("missed at the sign-in screen, it goes at the CLI's next launch, before any message", async () => {
    const h = makeDaemon(), note = handover();
    let signedIn = false;
    h.daemon.backend.signInScreenActive = () => !signedIn;
    h.daemon.setSwitchHandover(note);
    await h.daemon.giveSwitchHandover();
    expect([note.taken, h.daemon.handoverMissed]).toEqual([0, true]);
    signedIn = true;
    h.paste.mockImplementation(async (text: string) => { h.setPane(`› ${text}\n• Working (1s)\n› Ask Codex to do anything\n  Context 100% left`); return true; });
    h.daemon.trySpawnInsideGate = async () => true;
    for (const step of ["ensureBackendAgent", "ensureKiroSessionProof"]) h.daemon[step] = async () => {};
    await h.daemon.trySpawn(true);
    expect([note.taken, h.daemon.handoverMissed]).toEqual([1, false]);
  }, 30_000);
  it("a message the CLI took first ends it: the note would no longer be true. A refused one, or /raw, doesn't", () => {
    const h = makeDaemon(), note = { ...handover(), lapsed: 0, lapse() { note.lapsed++; } };
    h.daemon.setSwitchHandover(note);
    expect([h.daemon.messageTaken(false, true), h.daemon.messageTaken(true, false), note.lapsed]).toEqual([false, true, 0]);
    expect([h.daemon.messageTaken(true, true), h.daemon.messageTaken(true, true), note.lapsed, h.daemon.switchHandover]).toEqual([true, true, 1, null]);
  });
});

describe("session snapshot restore", () => {
  it("reports snapshot_failed when the restore is left sitting in the input row", async () => {
    const h = makeDaemon();
    // Codex keeps the pasted text in its input row: the Enter was dropped.
    h.paste.mockImplementation(async (text: string) => {
      h.setPane(`› ${text}\n  Context 100% left`);
      return true;
    });

    await h.daemon.injectSnapshotMessage();

    expect(h.events, "a restore nobody submitted is not an injected restore").not.toContain("snapshot_injected");
    expect(h.events).toContain("snapshot_failed");
  }, 15_000);

  it("reports snapshot_injected once the restore is actually submitted", async () => {
    const h = makeDaemon();
    // The CLI echoes the submitted message into the transcript and clears the
    // input row — the pane GAINS the text outside the input area.
    h.paste.mockImplementation(async (text: string) => {
      h.setPane(`› ${text}\n• Working (1s)\n› Ask Codex to do anything\n  Context 100% left`);
      return true;
    });

    await h.daemon.injectSnapshotMessage();

    expect(h.events).toContain("snapshot_injected");
    expect(h.events).not.toContain("snapshot_failed");
  }, 15_000);
});
