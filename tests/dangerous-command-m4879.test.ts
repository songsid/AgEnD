/**
 * M-4879:
 *  1. OpenCode 2 auto-declining a dangerous command with Escape queues the same two-line
 *     [system:dangerous-command-blocked] notice to the main agent as Claude Code (rule e836a515),
 *     using the rule-specific guard reason with CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE as fallback
 *     and zero command text.
 *  2. Needs you reason and detail labels for dangerous_command read as review-style prompts.
 *  3. A successful auto-decline (OpenCode 2 and Claude Code) never reaches Needs you, while a
 *     held unsafe prompt or an auto-decline still on screen past AGEND_ANSWER_GRACE_MS (20 s) does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { CLAUDE_DANGER_GUARD_REASONS, CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE } from "../src/backend/claude-danger-guard.js";
import { OpenCode2Backend, openCode2DangerousBlockedNotice, openCode2Permission } from "../src/backend/opencode2.js";
import { Daemon } from "../src/daemon.js";
import { getLocale, setLocale, t } from "../src/locale.js";
import { deriveNeedsYou } from "../src/needs-you.js";

const OC2_IDLE = readFileSync(new URL("./fixtures/opencode2-2.5.1-idle-context.pane.txt", import.meta.url), "utf8");
const OC2_BUSY = [
  "  ┃",
  "  ┃  Build · Gemini 4 Hydrogen",
  "  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
  "   ⬝⬝⬝⬝⬝■■■ esc interrupt                 shift+tab agents  ctrl+p commands",
].join("\n");

const oc2Card = (body: string, choices = "Allow once   Reject") => [
  "  ┃",
  "  ┃  △ Permission required",
  `  ┃    ${body}`,
  "  ┃",
  `  ┃   ${choices}   ctrl+f fullscreen  ⇆ select  enter confirm`,
  "  ┃",
].join("\n");

const CLAUDE_READY = "──────────\n❯\n──────────\n  ok";
const CLAUDE_DANGER_YES = [
  "─".repeat(40),
  " Bash command",
  "╌".repeat(20),
  "   rm -rf -- \"$TARGET\"/*",
  "╌".repeat(20),
  " │ Dangerous rm operation on possibly-empty variable path",
  "Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. No",
  " Esc to cancel",
].join("\n");
const CLAUDE_DANGER_NO = CLAUDE_DANGER_YES.replace(" ❯ 1. Yes", "   1. Yes").replace("   2. No", " ❯ 2. No");
const CLAUDE_DANGER_UNREADABLE = CLAUDE_DANGER_YES.replace(" ❯ 1. Yes", "   1. Yes").replace("   2. No", "   2. No");
// Unproven card (not a shell card — MCP tool title) with an unreadable cursor: held for a person (holdOnly: true).
const CLAUDE_DANGER_HELD_UNPROVEN = [
  "─".repeat(40),
  " Tool use",
  "   Dangerous rm operation on possibly-empty variable path",
  "Do you want to proceed?",
  "   1. Yes",
  "   2. No",
  " Esc to cancel",
].join("\n");

const dirs: string[] = [];
const origLocale = getLocale();

afterEach(() => {
  vi.useRealTimers();
  setLocale(origLocale);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDaemon(
  backendKind: "opencode2" | "claude-code",
  initialPane: string,
  options: {
    onKey?: (key: string, state: { pane: string }) => void;
    onPaste?: (text: string, state: { pane: string }) => boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), `agend-m4879-${backendKind}-`));
  dirs.push(dir);
  writeFileSync(join(dir, "window-id"), "@9");
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const backend = backendKind === "opencode2" ? new OpenCode2Backend(dir) : new ClaudeCodeBackend(dir);
  const daemon = new Daemon(`m4879-${backendKind}`, {
    working_directory: "/tmp",
    backend: backendKind,
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    log_level: "silent",
  } as any, dir, false, backend, undefined, { child: () => logger } as any) as any;

  const state = { pane: initialPane };
  const keys: string[] = [];
  const pastes: string[] = [];
  const tmux = {
    capturePane: vi.fn(async () => state.pane),
    isWindowAlive: vi.fn(async () => true),
    isPaneInMode: vi.fn(async () => false),
    sendSpecialKey: vi.fn(async (key: string) => {
      keys.push(key);
      options.onKey?.(key, state);
      return true;
    }),
    pasteText: vi.fn(async () => true),
    pasteBuffer: vi.fn(async (text: string) => {
      pastes.push(text);
      if (options.onPaste) return options.onPaste(text, state);
      // Echo pasted text into the pane so confirmSubmitted observes payload growth.
      state.pane = `${text}\n${state.pane}`;
      return true;
    }),
    getWindowId: () => "@9",
    getLastPasteError: () => null,
    isLastPasteFailureRecoverable: () => true,
    getLastSendSpecialKeyError: () => null,
  };
  daemon.tmux = tmux;
  daemon.controlClient = { isIdle: () => true, waitUntilIdle: async () => true };
  return { daemon, state, keys, pastes, tmux, logger };
}

function needsYouForDaemon(daemon: any, name: string) {
  const snap = daemon.getInteractionSnapshot();
  const isWaiting = snap.phase === "waiting" && snap.kind !== null;
  return deriveNeedsYou({
    prompts: [],
    deliveries: [],
    ownerOf: () => "dc",
    instances: [{
      name,
      state: isWaiting ? "awaiting_input" : "working",
      ...(isWaiting ? {
        interaction: {
          kind: snap.kind,
          owner: JSON.stringify(snap.owner),
          episode: snap.episode,
          since: snap.firstObservedAt ?? Date.now(),
        },
        interactionSummary: snap.summary ?? "",
      } : {}),
    }],
  });
}

describe("M-4879: OpenCode 2 dangerous-command blocked notice", () => {
  it.each([
    ["find-delete", "$ find /tmp/SECRET_SENTINEL_FIND -type f -delete", "SECRET_SENTINEL_FIND"],
    ["cd-delete", "$ cd /tmp/SECRET_SENTINEL_CD_DEL && rm -rf build", "SECRET_SENTINEL_CD_DEL"],
    ["cd-variable", "$ cd $SECRET_SENTINEL_CD_VAR", "SECRET_SENTINEL_CD_VAR"],
  ] as const)("builds a 2-line rule-specific notice for %s without leaking command text", (rule, body, sentinel) => {
    const pane = oc2Card(body);
    const notice = openCode2DangerousBlockedNotice(pane);
    expect(notice).toBe(`[system:dangerous-command-blocked]\n${CLAUDE_DANGER_GUARD_REASONS[rule]}`);
    expect(notice.split("\n")).toHaveLength(2);
    expect(notice).not.toContain(sentinel);
    expect(notice).not.toContain("$ ");
  });

  it("falls back to CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE when no guarded rule matches", () => {
    expect(openCode2DangerousBlockedNotice(OC2_IDLE)).toBe(CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE);
    expect(openCode2DangerousBlockedNotice(oc2Card("$ pwd"))).toBe(CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE);
    // Clipped footer (partial repaint) cannot be read as a complete card.
    const clipped = "  ┃  △ Permission required\n  ┃    $ find . -delete\n";
    expect(openCode2DangerousBlockedNotice(clipped)).toBe(CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE);
  });

  it("wires postDismissNotice on the dangerous_command dialog only, never on ordinary permission holds", () => {
    const dialogs = new OpenCode2Backend("/unused").getRuntimeDialogs();
    const perm = dialogs.find(d => d.interactionKind === "permission")!;
    const danger = dialogs.find(d => d.interactionKind === "dangerous_command")!;
    expect(perm.holdOnly).toBe(true);
    expect(perm.postDismissNotice).toBeUndefined();
    expect(danger.answeredByAgend).toBe(true);
    expect(danger.verifyAfterKeys).toBe(true);
    expect(danger.keys).toEqual(["Escape"]);
    expect(danger.postDismissNotice).toEqual({
      text: CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE,
      label: "dangerous-command-blocked",
      retryAfterDismissal: true,
      build: openCode2DangerousBlockedNotice,
      completeRequest: openCode2Permission,
    });
  });

  it("delivers the rule-specific notice once through the real deliverPendingDialogNotice + submitSystemPaste path", async () => {
    vi.useFakeTimers();
    const card = oc2Card("$ find /tmp/SECRET_LIVE_PATH -delete");
    const { daemon, keys, pastes } = makeDaemon("opencode2", card, {
      onKey: (key, state) => {
        if (key === "Escape" && state.pane === card) state.pane = OC2_IDLE;
        // After Enter submits the notice, OpenCode 2 transitions to busy.
        else if (key === "Enter") state.pane = OC2_BUSY;
      },
    });
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(7_000);
      expect(keys).toEqual(["Escape", "Enter"]);
      expect(pastes).toEqual([`[system:dangerous-command-blocked]\n${CLAUDE_DANGER_GUARD_REASONS["find-delete"]}`]);
      expect(pastes[0]).not.toContain("SECRET_LIVE_PATH");
      // Subsequent scans never double-paste the retired notice.
      await vi.advanceTimersByTimeAsync(15_000);
      expect(pastes).toHaveLength(1);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("defers the notice while OpenCode 2 is still busy after Escape, then pastes once when ready", async () => {
    vi.useFakeTimers();
    const card = oc2Card("$ cd $UNSET_VAR_SECRET");
    const { daemon, state, keys, pastes, logger } = makeDaemon("opencode2", card, {
      onKey: (key, s) => {
        if (key === "Escape" && s.pane === card) s.pane = OC2_BUSY;
        else if (key === "Enter") s.pane = OC2_BUSY;
      },
    });
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(15_500);
      expect(keys).toEqual(["Escape"]);
      expect(pastes).toHaveLength(0);
      // Wait is logged once, not on every busy scan.
      const followUps = logger.warn.mock.calls.filter(([, msg]) => msg === "Safety dialog notice follow-up failed");
      expect(followUps).toHaveLength(1);
      expect(followUps[0]![0]).toEqual(expect.objectContaining({ reason: "pane-not-ready" }));

      state.pane = OC2_IDLE;
      await vi.advanceTimersByTimeAsync(7_000);
      expect(keys).toEqual(["Escape", "Enter"]);
      expect(pastes).toEqual([`[system:dangerous-command-blocked]\n${CLAUDE_DANGER_GUARD_REASONS["cd-variable"]}`]);
      expect(pastes[0]).not.toContain("UNSET_VAR_SECRET");
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("withholds Enter if a new permission dialog paints between paste and Enter", async () => {
    vi.useFakeTimers();
    const card = oc2Card("$ find . -delete");
    const nextPerm = oc2Card("← Access external directory /tmp/outside");
    const { daemon, keys, pastes } = makeDaemon("opencode2", card, {
      onKey: (key, state) => {
        if (key === "Escape" && state.pane === card) state.pane = OC2_IDLE;
      },
      onPaste: (_text, state) => {
        // A fresh permission card mounts right before Enter would be sent.
        state.pane = nextPerm;
        return true;
      },
    });
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(pastes).toHaveLength(1);
      // Enter MUST NEVER be sent onto the newly mounted permission card.
      expect(keys).toEqual(["Escape"]);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("confirms A when consecutive card B replaces it (A -> B -> idle) and sends both reasons in one 2-line notice", async () => {
    vi.useFakeTimers();
    const cardA = oc2Card("$ find . -delete");
    const cardB = oc2Card("$ cd $TARGET_DIR");
    const { daemon, keys, pastes } = makeDaemon("opencode2", cardA, {
      onKey: (key, state) => {
        if (key === "Escape" && state.pane === cardA) state.pane = cardB;
        else if (key === "Escape" && state.pane === cardB) state.pane = OC2_IDLE;
        else if (key === "Enter") state.pane = OC2_BUSY;
      },
    });
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(keys).toEqual(["Escape", "Escape", "Enter"]);
      expect(pastes).toHaveLength(1);
      const sent = pastes[0]!;
      expect(sent.split("\n")).toHaveLength(2);
      expect(sent).toContain(CLAUDE_DANGER_GUARD_REASONS["find-delete"]);
      expect(sent).toContain(CLAUDE_DANGER_GUARD_REASONS["cd-variable"]);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("sends no notice when Escape is ignored and the person later resolves the same card", async () => {
    vi.useFakeTimers();
    const card = oc2Card("$ cd /tmp/x && rm -rf y");
    const { daemon, state, keys, pastes } = makeDaemon("opencode2", card); // Escape ignored: pane stays card
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      expect(keys).toEqual(["Escape"]);
      state.pane = OC2_IDLE; // person resolved manually
      await vi.advanceTimersByTimeAsync(15_000);
      expect(pastes).toHaveLength(0);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("confirms A when an ordinary permission hold B replaces it (A -> hold B -> idle) and delivers A once B clears", async () => {
    vi.useFakeTimers();
    const cardA = oc2Card("$ find . -delete");
    const holdB = oc2Card("← Access external directory /tmp/outside");
    const { daemon, state, keys, pastes } = makeDaemon("opencode2", cardA, {
      onKey: (key, s) => {
        if (key === "Escape" && s.pane === cardA) s.pane = holdB;
        else if (key === "Enter") s.pane = OC2_BUSY;
      },
    });
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(15_000);
      // B is holdOnly: zero keys after A's Escape, zero pastes while B is held.
      expect(keys).toEqual(["Escape"]);
      expect(pastes).toHaveLength(0);

      // Person resolves B and OpenCode 2 returns to idle: A's confirmed notice is delivered once.
      state.pane = OC2_IDLE;
      await vi.advanceTimersByTimeAsync(7_000);
      expect(keys).toEqual(["Escape", "Enter"]);
      expect(pastes).toEqual([`[system:dangerous-command-blocked]\n${CLAUDE_DANGER_GUARD_REASONS["find-delete"]}`]);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("sends no notice when Escape is ignored, person answers A, then ordinary hold B appears and clears", async () => {
    vi.useFakeTimers();
    const cardA = oc2Card("$ find . -delete");
    const holdB = oc2Card("← Access external directory /tmp/outside");
    const { daemon, state, keys, pastes } = makeDaemon("opencode2", cardA); // Escape ignored on A
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      expect(keys).toEqual(["Escape"]);
      state.pane = holdB; // person answered A; a held permission prompt mounted
      await vi.advanceTimersByTimeAsync(6_000);
      state.pane = OC2_IDLE; // person resolved B
      await vi.advanceTimersByTimeAsync(10_000);
      expect(pastes).toHaveLength(0);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("withholds the 1 s defensive retry Enter if a new permission dialog appears during the settle window", async () => {
    vi.useFakeTimers();
    const card = oc2Card("$ cd /tmp/x && rm -rf y");
    const nextPerm = oc2Card("← Access external directory /tmp/outside");
    let enters = 0;
    const { daemon, keys, pastes } = makeDaemon("opencode2", card, {
      onKey: (key, state) => {
        if (key === "Escape" && state.pane === card) state.pane = OC2_IDLE;
        else if (key === "Enter") {
          enters++;
          // Right after first Enter, a new permission dialog mounts before the 1 s defensive retry fires.
          state.pane = nextPerm;
        }
      },
    });
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(pastes).toHaveLength(1);
      expect(enters).toBe(1);
      expect(keys).toEqual(["Escape", "Enter"]);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });
});

describe("M-4879: Needs you labels for dangerous_command", () => {
  it("uses the review-style EN and zh-TW labels in locale.ts, app-i18n.js, and web-dashboard SKILL.md", () => {
    setLocale("en");
    expect(t("needs.reason.dangerous_command")).toBe("Dangerous command held: review it");
    expect(t("interactive.kind.dangerous_command")).toBe("dangerous command held for review");

    setLocale("zh-TW");
    expect(t("needs.reason.dangerous_command")).toBe("危險指令已暫停：請檢查");
    expect(t("interactive.kind.dangerous_command")).toBe("危險指令已暫停待檢查");

    const appI18n = readFileSync(new URL("../src/ui/shared/app-i18n.js", import.meta.url), "utf8");
    expect(appI18n).toContain('needs_reason_dangerous_command: "Dangerous command held: review it"');
    expect(appI18n).toContain('needs_reason_dangerous_command: "危險指令已暫停：請檢查"');
    expect(appI18n).not.toContain('"Dangerous command waiting"');
    expect(appI18n).not.toContain('"危險指令待確認"');

    const skill = readFileSync(new URL("../src/general-knowledge/skills/web-dashboard/SKILL.md", import.meta.url), "utf8");
    expect(skill).toContain('"Dangerous command held: review it"');
    expect(skill).not.toContain('"Dangerous command waiting"');
  });
});

describe("M-4879: successful auto-declines never reach Needs you (held and >20s stuck prompts do)", () => {
  it("OpenCode 2: successful auto-decline with Escape never reaches Needs you", async () => {
    vi.useFakeTimers();
    const card = oc2Card("$ find . -delete");
    const { daemon, keys } = makeDaemon("opencode2", card, {
      onKey: (key, state) => {
        if (key === "Escape" && state.pane === card) state.pane = OC2_IDLE;
        else if (key === "Enter") state.pane = OC2_BUSY;
      },
    });
    const observedSnapshots: Array<{ phase: string; kind: string | null }> = [];
    daemon.on("instance_interaction", ({ interaction }: any) => {
      observedSnapshots.push({ phase: interaction.phase, kind: interaction.kind });
    });

    // Observe twice across > INTERACTION_CONFIRM_MS (500 ms) before Escape fires: without answeredByAgend,
    // the second observation would promote to phase "waiting" and surface Needs you.
    daemon.observeInteractionPane(card, Date.now(), performance.now());
    await vi.advanceTimersByTimeAsync(1_000);
    daemon.observeInteractionPane(card, Date.now(), performance.now());
    expect(needsYouForDaemon(daemon, "oc2-agent")).toEqual([]);

    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(keys).toContain("Escape");
      expect(needsYouForDaemon(daemon, "oc2-agent")).toEqual([]);
      expect(observedSnapshots.some(s => s.phase === "waiting" && s.kind === "dangerous_command")).toBe(false);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("Claude Code: 2-poll Down -> Enter auto-decline never reaches Needs you", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = makeDaemon("claude-code", CLAUDE_DANGER_YES, {
      onKey: (key, state) => {
        if (key === "Down" && state.pane === CLAUDE_DANGER_YES) state.pane = CLAUDE_DANGER_NO;
        else if (key === "Enter" && state.pane === CLAUDE_DANGER_NO) state.pane = CLAUDE_READY;
      },
    });
    daemon.confirmSubmitted = vi.fn(async () => "submitted");
    const observedSnapshots: Array<{ phase: string; kind: string | null }> = [];
    daemon.on("instance_interaction", ({ interaction }: any) => {
      observedSnapshots.push({ phase: interaction.phase, kind: interaction.kind });
    });

    // Observe twice across > INTERACTION_CONFIRM_MS before Down fires so removing answeredByAgend on Yes fails.
    daemon.observeInteractionPane(CLAUDE_DANGER_YES, Date.now(), performance.now());
    await vi.advanceTimersByTimeAsync(1_000);
    daemon.observeInteractionPane(CLAUDE_DANGER_YES, Date.now(), performance.now());
    expect(needsYouForDaemon(daemon, "claude-agent")).toEqual([]);

    daemon.startErrorMonitor();
    try {
      // Poll 1 (~5 s): Down moves cursor to No. Observe twice on No too so removing answeredByAgend on No fails.
      await vi.advanceTimersByTimeAsync(5_500);
      expect(keys).toEqual(["Down"]);
      daemon.observeInteractionPane(CLAUDE_DANGER_NO, Date.now(), performance.now());
      await vi.advanceTimersByTimeAsync(1_000);
      daemon.observeInteractionPane(CLAUDE_DANGER_NO, Date.now(), performance.now());
      expect(needsYouForDaemon(daemon, "claude-agent")).toEqual([]);

      // Poll 2 (~10 s): Enter declines and clears the menu → zero Needs you.
      await vi.advanceTimersByTimeAsync(5_500);
      expect(keys.slice(0, 2)).toEqual(["Down", "Enter"]);
      expect(needsYouForDaemon(daemon, "claude-agent")).toEqual([]);
      expect(observedSnapshots.some(s => s.phase === "waiting" && s.kind === "dangerous_command")).toBe(false);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("Claude Code: Escape auto-decline on unreadable choices never reaches Needs you", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = makeDaemon("claude-code", CLAUDE_DANGER_UNREADABLE, {
      onKey: (key, state) => {
        if (key === "Escape" && state.pane === CLAUDE_DANGER_UNREADABLE) state.pane = CLAUDE_READY;
      },
    });
    daemon.confirmSubmitted = vi.fn(async () => "submitted");
    const observedSnapshots: Array<{ phase: string; kind: string | null }> = [];
    daemon.on("instance_interaction", ({ interaction }: any) => {
      observedSnapshots.push({ phase: interaction.phase, kind: interaction.kind });
    });

    // Observe twice across > INTERACTION_CONFIRM_MS before Escape fires so removing answeredByAgend on Escape fails.
    daemon.observeInteractionPane(CLAUDE_DANGER_UNREADABLE, Date.now(), performance.now());
    await vi.advanceTimersByTimeAsync(1_000);
    daemon.observeInteractionPane(CLAUDE_DANGER_UNREADABLE, Date.now(), performance.now());
    expect(needsYouForDaemon(daemon, "claude-esc")).toEqual([]);

    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(keys[0]).toBe("Escape");
      expect(needsYouForDaemon(daemon, "claude-esc")).toEqual([]);
      expect(observedSnapshots.some(s => s.phase === "waiting" && s.kind === "dangerous_command")).toBe(false);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("positive control: a held unsafe prompt (holdOnly) DOES reach Needs you as dangerous_command", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = makeDaemon("claude-code", CLAUDE_DANGER_HELD_UNPROVEN);
    daemon.startErrorMonitor();
    try {
      // Two observations separated by >= INTERACTION_CONFIRM_MS confirm a held prompt with zero keys sent.
      await vi.advanceTimersByTimeAsync(11_000);
      expect(keys).toEqual([]);
      const items = needsYouForDaemon(daemon, "claude-held");
      expect(items).toMatchObject([{ type: "awaiting_input", instance: "claude-held", reason: "dangerous_command" }]);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it.each([
    ["opencode2", oc2Card("$ find . -delete"), "Escape"],
    ["claude-code", CLAUDE_DANGER_NO, "Enter"],
  ] as const)("positive control (%s): an auto-decline still present past 20 s DOES reach Needs you", async (backendKind, pane, expectedKey) => {
    vi.useFakeTimers();
    const { daemon, keys } = makeDaemon(backendKind, pane); // key ignored: card stays on screen
    daemon.startErrorMonitor();
    try {
      // Before 20 s grace elapses, auto-decline is still hidden from Needs you.
      await vi.advanceTimersByTimeAsync(15_500);
      expect(keys).toContain(expectedKey);
      expect(needsYouForDaemon(daemon, `${backendKind}-stuck`)).toEqual([]);

      // Past AGEND_ANSWER_GRACE_MS (20 s) + confirmation poll, Needs you surfaces dangerous_command.
      await vi.advanceTimersByTimeAsync(20_000);
      const items = needsYouForDaemon(daemon, `${backendKind}-stuck`);
      expect(items).toMatchObject([{ type: "awaiting_input", instance: `${backendKind}-stuck`, reason: "dangerous_command" }]);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });
});
