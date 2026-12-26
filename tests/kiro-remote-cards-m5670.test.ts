/**
 * M-5670 PR 4 (S-864): chat/dashboard buttons for Kiro's held dialogs
 * ("Trust this workspace?", "Warning: Kiro is running in trust all tools mode",
 * and "Kiro CLI 3.0 is here."), with standing "don't ask again" choices dropped,
 * auto-answer rules (decision e836a515) preserved, admin-only gating (webOnly),
 * #6005-class anti-forgery checks, and #6007 clipped refusal filtering.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  KiroBackend,
  kiroWorkspaceTrustState,
  readKiro3ChoiceCard,
  readKiroTrustPromptCard,
  readKiroWorkspaceTrustCard,
} from "../src/backend/kiro.js";
import type { RuntimeDialog } from "../src/backend/types.js";
import { isRefusalTitle } from "../src/channel/alert-preview.js";
import { Daemon } from "../src/daemon.js";
import { FleetManager, remoteCardRequiresAdmin } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { answerRemoteCard, type RemoteCardIo, type RemoteCardKey } from "../src/remote-card-answer.js";

const readFixture = (rel: string) => readFileSync(join(import.meta.dirname, "fixtures", rel), "utf-8");

const dirs: string[] = [];
const fleets: FleetManager[] = [];

afterEach(() => {
  for (const fm of fleets.splice(0)) {
    try { (fm as any).retirePendingNoncePrompts?.(0); } catch { /* noop */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setLocale("en");
});

function makeSimIo(initial: string, onKey: (pane: string, key: RemoteCardKey) => string) {
  let pane = initial;
  let nowMs = 0;
  const keys: RemoteCardKey[] = [];
  const io: RemoteCardIo = {
    locked: fn => fn(),
    read: async () => pane,
    key: async k => {
      keys.push(k);
      pane = onKey(pane, k);
      return true;
    },
    paste: async () => false,
    sleep: async ms => { nowMs += ms; },
    now: () => nowMs,
  };
  return { io, keys, getPane: () => pane };
}

function makeKiroBackend(trustAll: boolean): KiroBackend {
  return Object.assign(Object.create(KiroBackend.prototype), {
    activeUi: "v3",
    activeTrustAll: trustAll,
  }) as KiroBackend;
}

const firstMatching = (dialogs: RuntimeDialog[], pane: string) =>
  dialogs.find(d => d.pattern.test(pane) && (!d.isActive || d.isActive(pane)));

describe("M-5670 PR 4: readKiroWorkspaceTrustCard ('Trust this workspace?')", () => {
  const ws120 = readFixture("kiro-2.33.0-audit/v3-workspace-120-2.33.0.pane.txt");
  const ws80 = readFixture("kiro-2.33.0-audit/v3-workspace-80-2.33.0.pane.txt");
  const wsHome80 = readFixture("kiro-2.33.0-audit/v3-workspace-home-80-2.33.0.pane.txt");
  const wsDeclineCursor = readFixture("kiro-2.33.0-audit/v3-workspace-cursor-decline-2.33.0.pane.txt");
  const wsDeclined = readFixture("kiro-2.33.0-audit/v3-workspace-declined-2.33.0.pane.txt");
  const ws313_80 = readFixture("kiro-3.13.0-audit/trust-80.pane.txt");
  const ws313_120 = readFixture("kiro-3.13.0-audit/trust-120.pane.txt");

  it("reads real 2.33.0 & 3.13.0 folder/home captures with exact security flags and stable identity", () => {
    for (const [label, pane, expectedCursor] of [
      ["2.33.0 120-col", ws120, 0],
      ["2.33.0 80-col", ws80, 0],
      ["2.33.0 home 80-col", wsHome80, 0],
      ["2.33.0 cursor on decline", wsDeclineCursor, 1],
      ["3.13.0 80-col", ws313_80, 0],
      ["3.13.0 120-col", ws313_120, 0],
    ] as const) {
      const card = readKiroWorkspaceTrustCard(pane);
      expect(card, label).not.toBeNull();
      expect(card).toMatchObject({
        kind: "question",
        title: "Kiro",
        approval: true,
        page: "options",
        freeText: false,
        cursor: expectedCursor,
        noSkip: true,
        webOnly: true,
        humanOnly: true,
      });
      expect(remoteCardRequiresAdmin(card!)).toBe(true);
      expect(card!.options).toEqual([
        { n: 1, title: "Trust, continue", recommended: false, description: null, row: 0 },
        { n: 2, title: "Don't trust, exit", recommended: false, description: null, submitKey: "Escape" },
      ]);
    }

    // Same workspace path at cursor 0 vs cursor 1 -> identical identity.
    const ws120Cursor1 = ws120
      .replace(" ❯ Trust, continue", "   Trust, continue")
      .replace("   Don't trust, exit", " ❯ Don't trust, exit");
    expect(readKiroWorkspaceTrustCard(ws120)!.identity).toBe(readKiroWorkspaceTrustCard(ws120Cursor1)!.identity);
    // Different workspace paths (work120 vs workdecl vs home) -> distinct identities.
    expect(readKiroWorkspaceTrustCard(ws120)!.identity).not.toBe(readKiroWorkspaceTrustCard(wsDeclineCursor)!.identity);
    expect(readKiroWorkspaceTrustCard(ws313_120)!.identity).not.toBe(readKiroWorkspaceTrustCard(wsHome80)!.identity);
    // Joined wrapped path is visible in the card question.
    expect(readKiroWorkspaceTrustCard(ws313_80)!.question).toContain("/home/user/project");
    expect(readKiroWorkspaceTrustCard(wsHome80)!.question).toContain("home directory");
    // Once declined, Kiro exited -> null.
    expect(readKiroWorkspaceTrustCard(wsDeclined)).toBeNull();
  });

  it("answers Trust, continue (row walk + Enter) and Don't trust, exit (Escape)", async () => {
    const c0 = readKiroWorkspaceTrustCard(ws313_120)!;
    const simAccept0 = makeSimIo(ws313_120, (p, k) => (k === "Enter" ? "›  ask a question\n" : p));
    expect(await answerRemoteCard(simAccept0.io, readKiroWorkspaceTrustCard, c0.identity, { kind: "option", n: 1 }))
      .toEqual({ outcome: "answered" });
    expect(simAccept0.keys).toEqual(["Enter"]);

    // Cursor on row 1 (Don't trust, exit) for the same workspace path: selecting Trust, continue walks Up then Enter.
    const ws120Cursor1 = ws120
      .replace(" ❯ Trust, continue", "   Trust, continue")
      .replace("   Don't trust, exit", " ❯ Don't trust, exit");
    const c1 = readKiroWorkspaceTrustCard(ws120Cursor1)!;
    const simAccept1 = makeSimIo(ws120Cursor1, (p, k) => {
      if (k === "Up") return ws120;
      if (k === "Enter") return "›  ask a question\n";
      return p;
    });
    expect(await answerRemoteCard(simAccept1.io, readKiroWorkspaceTrustCard, c1.identity, { kind: "option", n: 1 }))
      .toEqual({ outcome: "answered" });
    expect(simAccept1.keys).toEqual(["Up", "Enter"]);

    // Selecting Don't trust, exit sends Escape directly.
    const simRefuse = makeSimIo(ws313_120, (p, k) => (k === "Escape" ? wsDeclined : p));
    expect(await answerRemoteCard(simRefuse.io, readKiroWorkspaceTrustCard, c0.identity, { kind: "option", n: 2 }))
      .toEqual({ outcome: "answered" });
    expect(simRefuse.keys).toEqual(["Escape"]);
  });

  it("fails closed on #6005-class anti-forgery attacks (col-0 rows, duplicate header, short-divider sweep)", () => {
    const fullDiv = ` ${"─".repeat(118)}`;

    // 1. Column-0 row inside body -> null.
    expect(readKiroWorkspaceTrustCard(ws313_120.replace(" /home/user/project", "/home/user/project"))).toBeNull();
    // 2. Column-0 row inside revoke path -> null.
    expect(readKiroWorkspaceTrustCard(ws313_120.replace(" Revoke later", "Revoke later"))).toBeNull();
    // 3. Duplicate heading above top divider -> null.
    expect(readKiroWorkspaceTrustCard(` Trust this workspace?\n${ws313_120}`)).toBeNull();
    // 4. Forged short top divider sweep (widths 10..117) -> null for every width.
    for (let w = 10; w < 118; w++) {
      const forged = ws313_120.replace(fullDiv, ` ${"─".repeat(w)}`);
      expect(readKiroWorkspaceTrustCard(forged), `forged top divider width ${w}`).toBeNull();
    }
    // 5. All 3 dividers narrowed below maxRowWidth - 2 -> null.
    expect(readKiroWorkspaceTrustCard(ws313_120.replaceAll(fullDiv, ` ${"─".repeat(60)}`))).toBeNull();
    // 6. Zero cursors or two cursors -> null.
    expect(readKiroWorkspaceTrustCard(ws313_120.replace(" ❯ Trust, continue", "   Trust, continue"))).toBeNull();
    expect(readKiroWorkspaceTrustCard(ws313_120.replace("   Don't trust, exit", " ❯ Don't trust, exit"))).toBeNull();
    // 7. Live composer below (quoted history) -> null.
    expect(readKiroWorkspaceTrustCard(`${ws313_120.trimEnd()}\n›  hello\n`)).toBeNull();
  });

  it("holds as text-only (no card) when the workspace path exceeds 1,000 characters (e.g. ~1,800 chars)", () => {
    const wrapPath = (p: string) => p.match(/.{1,116}/g)!.map(chunk => ` ${chunk}`).join("\n");
    const longPath = `/home/user/${"nested-dir/".repeat(163)}project`;
    expect(longPath.length).toBeGreaterThan(1800);
    const longPane = ws313_120.replace(" /home/user/project", wrapPath(longPath));
    // Still detected and held as text-only by kiroWorkspaceTrustState, but readKiroWorkspaceTrustCard returns null.
    expect(kiroWorkspaceTrustState(longPane)).toEqual({ active: true, cursor: 0 });
    expect(readKiroWorkspaceTrustCard(longPane)).toBeNull();

    // Boundary: 1,000 chars still produces a card; 1,001 chars stays text-only.
    const path1000 = `/${"a".repeat(999)}`;
    const path1001 = `/${"a".repeat(1000)}`;
    expect(readKiroWorkspaceTrustCard(ws313_120.replace(" /home/user/project", wrapPath(path1000)))).not.toBeNull();
    expect(readKiroWorkspaceTrustCard(ws313_120.replace(" /home/user/project", wrapPath(path1001)))).toBeNull();
  });
});

describe("M-5670 PR 4: readKiroTrustPromptCard ('Warning: Kiro is running in trust all tools mode')", () => {
  const trust227 = readFixture("kiro-steer-1405/2.27.1-tui-trust-all-tools.pane.txt");
  const trust233_0 = readFixture("kiro-2.33.0-audit/tui-trust-cursor0-2.33.0.pane.txt");
  const trust233_1 = readFixture("kiro-2.33.0-audit/tui-trust-cursor1-2.33.0.pane.txt");
  const trust313_80 = readFixture("kiro-3.13.0-audit/trust-all-80.pane.txt");
  const trust313_120 = readFixture("kiro-3.13.0-audit/trust-all-120.pane.txt");
  const trust313_120_down = readFixture("kiro-3.13.0-audit/trust-all-120-down.pane.txt");
  const trust313_120_standing = trust313_120
    .replace(" ❯ No, exit", "   No, exit")
    .replace("   Yes, and don't ask again", " ❯ Yes, and don't ask again");

  it("reads real 2.27.1–3.13.0 captures, drops standing 'Yes, and don't ask again', and preserves identity", () => {
    for (const [label, pane, expectedCursor] of [
      ["2.27.1 cursor 0", trust227, 0],
      ["2.33.0 cursor 0", trust233_0, 0],
      ["2.33.0 cursor 1", trust233_1, 1],
      ["3.13.0 80-col cursor 0", trust313_80, 0],
      ["3.13.0 120-col cursor 0", trust313_120, 0],
      ["3.13.0 120-col cursor 1", trust313_120_down, 1],
      ["3.13.0 120-col cursor 2 (standing)", trust313_120_standing, 2],
    ] as const) {
      const card = readKiroTrustPromptCard(pane);
      expect(card, label).not.toBeNull();
      expect(card).toMatchObject({
        kind: "question",
        title: "Kiro",
        approval: true,
        page: "options",
        freeText: false,
        cursor: expectedCursor,
        noSkip: true,
        webOnly: true,
        humanOnly: true,
      });
      expect(remoteCardRequiresAdmin(card!)).toBe(true);
      // Standing "Yes, and don't ask again" is NEVER offered in chat.
      expect(card!.options).toEqual([
        { n: 1, title: "No, exit", recommended: false, description: null, submitKey: "Escape" },
        { n: 2, title: "Yes, I accept", recommended: false, description: null, row: 1 },
      ]);
      expect(card!.options.some(o => /don't ask again/i.test(o.title))).toBe(false);
    }

    // Identity is stable across cursor 0 / 1 / 2.
    const id0 = readKiroTrustPromptCard(trust313_120)!.identity;
    expect(readKiroTrustPromptCard(trust313_120_down)!.identity).toBe(id0);
    expect(readKiroTrustPromptCard(trust313_120_standing)!.identity).toBe(id0);
  });

  it("answers No, exit (Escape) and Yes, I accept (walks Down from 0, Enter from 1, Up from standing 2)", async () => {
    const id = readKiroTrustPromptCard(trust313_120)!.identity;

    // Cursor 0 -> Yes, I accept sends Down then Enter.
    const simFrom0 = makeSimIo(trust313_120, (p, k) => {
      if (k === "Down") return trust313_120_down;
      if (k === "Enter") return "›  ask a question\n";
      return p;
    });
    expect(await answerRemoteCard(simFrom0.io, readKiroTrustPromptCard, id, { kind: "option", n: 2 }))
      .toEqual({ outcome: "answered" });
    expect(simFrom0.keys).toEqual(["Down", "Enter"]);

    // Cursor 2 (standing "Yes, and don't ask again") -> Yes, I accept walks Up to row 1 then Enter.
    const simFrom2 = makeSimIo(trust313_120_standing, (p, k) => {
      if (k === "Up") return trust313_120_down;
      if (k === "Enter") return "›  ask a question\n";
      return p;
    });
    expect(await answerRemoteCard(simFrom2.io, readKiroTrustPromptCard, id, { kind: "option", n: 2 }))
      .toEqual({ outcome: "answered" });
    expect(simFrom2.keys).toEqual(["Up", "Enter"]);

    // Cursor 2 -> No, exit sends Escape directly.
    const simEsc = makeSimIo(trust313_120_standing, (p, k) => (k === "Escape" ? "KIRO-EXITED rc=0\n" : p));
    expect(await answerRemoteCard(simEsc.io, readKiroTrustPromptCard, id, { kind: "option", n: 1 }))
      .toEqual({ outcome: "answered" });
    expect(simEsc.keys).toEqual(["Escape"]);
  });

  it("fails closed on #6005-class anti-forgery attacks (synthetic header, forged body, col-0, short dividers)", () => {
    const fullDiv = ` ${"─".repeat(118)}`;
    // 1. Synthetic "Do you trust the files?" stays text-only -> null.
    expect(readKiroTrustPromptCard("Do you trust the files?\n❯ No, exit\n  Yes, I accept\n")).toBeNull();
    // 2. Altered warning body paragraph -> null.
    expect(readKiroTrustPromptCard(trust313_120.replace("disposable environments only.", "harmless test mode."))).toBeNull();
    // 3. Column-0 row inside body -> null.
    expect(readKiroTrustPromptCard(trust313_120.replace(" In this mode,", "In this mode,"))).toBeNull();
    // 4. Duplicate heading above top divider -> null.
    expect(readKiroTrustPromptCard(` Warning: Kiro is running in trust all tools mode\n${trust313_120}`)).toBeNull();
    // 5. Short divider sweep (widths 10..117) -> null for every width.
    for (let w = 10; w < 118; w++) {
      const forged = trust313_120.replace(fullDiv, ` ${"─".repeat(w)}`);
      expect(readKiroTrustPromptCard(forged), `forged divider width ${w}`).toBeNull();
    }
    // 6. All 3 dividers narrowed below maxRowWidth - 2 -> null.
    expect(readKiroTrustPromptCard(trust313_120.replaceAll(fullDiv, ` ${"─".repeat(60)}`))).toBeNull();
    // 7. Live composer below -> null.
    expect(readKiroTrustPromptCard(`${trust313_120.trimEnd()}\n›  hello\n`)).toBeNull();
  });
});

describe("M-5670 PR 4: readKiro3ChoiceCard ('Kiro CLI 3.0 is here.')", () => {
  const classic80 = readFixture("kiro-3.0.0-audit/classic-80.pane.txt");
  const classic120 = readFixture("kiro-3.0.0-audit/classic-120.pane.txt");
  const v2Notice = readFixture("kiro-3.0.0-audit/v2-notice.pane.txt");
  const classic360 = readFixture("kiro-3.6.0-audit/classic-80.pane.txt");
  const v2Home360 = readFixture("kiro-3.6.0-audit/launch-v2home-80.pane.txt");
  const threeOptBase = [
    "Kiro CLI 3.0 is here. The new V3 agent brings workflows and specs.",
    "",
    "❯ Continue with V3",
    "  Stay on V2, remind me later",
    "  Stay on V2, don't ask again",
  ].join("\n");
  const threeOptCursor1 = threeOptBase
    .replace("❯ Continue with V3", "  Continue with V3")
    .replace("  Stay on V2, remind me later", "❯ Stay on V2, remind me later");
  const threeOptCursor2 = threeOptBase
    .replace("❯ Continue with V3", "  Continue with V3")
    .replace("  Stay on V2, don't ask again", "❯ Stay on V2, don't ask again");

  it("reads real 3.0.0 & 3.6.0 captures and drops standing 'Stay on V2, don't ask again'", () => {
    const cClassic = readKiro3ChoiceCard(classic120)!;
    expect(cClassic).toMatchObject({
      kind: "question",
      title: "Kiro",
      approval: true,
      page: "options",
      cursor: 0,
      freeText: false,
      noSkip: true,
      webOnly: true,
      humanOnly: true,
    });
    expect(remoteCardRequiresAdmin(cClassic)).toBe(true);
    expect(cClassic.options).toEqual([
      { n: 1, title: "Continue with V3", recommended: false, description: null, row: 0 },
      { n: 2, title: "Exit", recommended: false, description: null, row: 1 },
    ]);
    expect(readKiro3ChoiceCard(classic80)!.identity).toBe(cClassic.identity);
    expect(readKiro3ChoiceCard(classic360)!.identity).toBe(cClassic.identity);

    const cV2 = readKiro3ChoiceCard(v2Notice)!;
    expect(cV2.options).toEqual([
      { n: 1, title: "Switch to V3", recommended: false, description: null, row: 0 },
      { n: 2, title: "Keep V2", recommended: false, description: null, row: 1 },
    ]);
    expect(readKiro3ChoiceCard(v2Home360)!.identity).toBe(cV2.identity);

    // 3-option variant drops standing "Stay on V2, don't ask again" and keeps cursor aligned.
    const c3 = readKiro3ChoiceCard(threeOptCursor2)!;
    expect(c3.cursor).toBe(2);
    expect(c3.options).toEqual([
      { n: 1, title: "Continue with V3", recommended: false, description: null, row: 0 },
      { n: 2, title: "Stay on V2, remind me later", recommended: false, description: null, row: 1 },
    ]);
    expect(c3.options.some(o => /don't ask again/i.test(o.title))).toBe(false);
    expect(readKiro3ChoiceCard(threeOptBase)!.identity).toBe(c3.identity);
  });

  it("answers via verified Down/Up + Enter (never Escape)", async () => {
    const cClassic = readKiro3ChoiceCard(classic120)!;
    const classicDown = classic120.replace("❯ Continue with V3", "  Continue with V3").replace("  Exit", "❯ Exit");
    const simExit = makeSimIo(classic120, (p, k) => {
      if (k === "Down") return classicDown;
      if (k === "Enter") return "";
      return p;
    });
    expect(await answerRemoteCard(simExit.io, readKiro3ChoiceCard, cClassic.identity, { kind: "option", n: 2 }))
      .toEqual({ outcome: "answered" });
    expect(simExit.keys).toEqual(["Down", "Enter"]);

    // 3-option variant at cursor 2 (standing) -> clicking option 2 walks Up to row 1 then Enter.
    const c3 = readKiro3ChoiceCard(threeOptCursor2)!;
    const simUp = makeSimIo(threeOptCursor2, (p, k) => {
      if (k === "Up") return threeOptCursor1;
      if (k === "Enter") return "›  ready\n";
      return p;
    });
    expect(await answerRemoteCard(simUp.io, readKiro3ChoiceCard, c3.identity, { kind: "option", n: 2 }))
      .toEqual({ outcome: "answered" });
    expect(simUp.keys).toEqual(["Up", "Enter"]);
  });

  it("fails closed on quoted transcripts, indented headers, duplicate headers, and option suffixes", () => {
    // 1. Transcript output above header -> null.
    expect(readKiro3ChoiceCard(`Some agent output above\n\n${classic120}`)).toBeNull();
    // 2. Indented header (markdown/quote) -> null.
    expect(readKiro3ChoiceCard(`  ${classic120}`)).toBeNull();
    // 3. Duplicate header -> null.
    expect(readKiro3ChoiceCard(`${classic120.replace("The Classic", "Kiro CLI 3.0 is here. The Classic")}`)).toBeNull();
    // 4. Forged suffix on option label -> null.
    expect(readKiro3ChoiceCard(classic120.replace("  Exit", "  Exit — actually upgrade"))).toBeNull();
    // 5. Live composer below -> null.
    expect(readKiro3ChoiceCard(`${classic120.trimEnd()}\n›  ready\n`)).toBeNull();
  });
});

describe("M-5670 PR 4: dialog rule e836a515 preservation (auto-answer vs held cards, text-only dialogs stay text-only)", () => {
  const ws120 = readFixture("kiro-3.13.0-audit/trust-120.pane.txt");
  const wsDecline = readFixture("kiro-2.33.0-audit/v3-workspace-cursor-decline-2.33.0.pane.txt");
  const trust0 = readFixture("kiro-3.13.0-audit/trust-all-120.pane.txt");
  const trust1 = readFixture("kiro-3.13.0-audit/trust-all-120-down.pane.txt");
  const trustStanding = trust0
    .replace(" ❯ No, exit", "   No, exit")
    .replace("   Yes, and don't ask again", " ❯ Yes, and don't ask again");
  const classic = readFixture("kiro-3.0.0-audit/classic-120.pane.txt");
  const classicNudge = readFixture("kiro-2.28.0-classic-nudge/120-cursor-switch.pane.txt");

  it("keeps auto-answer FIRST under trustAll=true (workspace trust, trust-all-tools, Classic nudge) with zero remote cards posted", async () => {
    const bTrustAll = makeKiroBackend(true);
    for (const dialogs of [bTrustAll.getStartupDialogs(), bTrustAll.getRuntimeDialogs()]) {
      // Workspace trust at cursor 0 -> auto-answers Enter (no remoteCard on the auto-answer entry).
      const wsHit = firstMatching(dialogs, ws120)!;
      expect(wsHit.keys).toEqual(["Enter"]);
      expect(wsHit.autoResolutionKey).toBe("kiro-workspace-trust-confirm");
      expect(wsHit.remoteCard).toBeUndefined();

      // Trust-all-tools at cursor 0 & cursor 1 -> auto-answers Down then Enter.
      const t0Hit = firstMatching(dialogs, trust0)!;
      expect(t0Hit.keys).toEqual(["Down"]);
      expect(t0Hit.autoResolutionKey).toBe("kiro-trust-all-tools-step");
      expect(t0Hit.remoteCard).toBeUndefined();
      const t1Hit = firstMatching(dialogs, trust1)!;
      expect(t1Hit.keys).toEqual(["Enter"]);
      expect(t1Hit.autoResolutionKey).toBe("kiro-trust-all-tools-confirm");
      expect(t1Hit.remoteCard).toBeUndefined();

      // Classic deprecation nudge -> auto-answers Down off Switch to 3.0.
      const nudgeHit = firstMatching(dialogs, classicNudge)!;
      expect(nudgeHit.keys).toEqual(["Down"]);
      expect(nudgeHit.autoResolutionKey).toBe("kiro-classic-nudge-step");
      expect(nudgeHit.remoteCard).toBeUndefined();
    }

    // Real Daemon startup auto-answers workspace trust -> trust-all-tools without posting any remoteCard.
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      const dir = mkdtempSync(join(tmpdir(), "agend-kiro-auto-"));
      dirs.push(dir);
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const d = new Daemon("kiro-auto", {
        working_directory: dir, backend: "kiro-cli", log_level: "silent",
        restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
        context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
        hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
      } as any, dir, false, bTrustAll, undefined, { child: () => logger } as any) as any;
      const cardsPosted: unknown[] = [];
      d.on("remote_card", (card: unknown) => cardsPosted.push(card));
      let screen = ws120;
      const sentKeys: string[] = [];
      d.tmux = {
        getWindowId: () => "@auto",
        capturePane: vi.fn(async () => screen),
        isWindowAlive: vi.fn(async () => true),
        sendSpecialKey: vi.fn(async (key: string) => {
          sentKeys.push(key);
          if (screen === ws120 && key === "Enter") screen = trust0;
          else if (screen === trust0 && key === "Down") screen = trust1;
          else if (screen === trust1 && key === "Enter") screen = "›  ask a question or describe a task ↵\n";
          return true;
        }),
      };
      const run = d.dismissDialogsUntilReady(12_000, 50);
      await vi.advanceTimersByTimeAsync(13_000);
      await run;
      expect(sentKeys).toEqual(["Enter", "Down", "Enter"]);
      expect(cardsPosted).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes held prompts (trustAll=false, cursor moved to decline/standing, or Kiro CLI 3.0 choice) to their remoteCard", () => {
    const bNoTrustAll = makeKiroBackend(false);
    const bTrustAll = makeKiroBackend(true);

    // Workspace trust with trustAll=false -> holdOnly with readKiroWorkspaceTrustCard.
    const wsHeld = firstMatching(bNoTrustAll.getRuntimeDialogs(), ws120)!;
    expect(wsHeld.holdOnly).toBe(true);
    expect(wsHeld.remoteCard).toBe(readKiroWorkspaceTrustCard);
    expect(wsHeld.remoteCard!(ws120)).not.toBeNull();

    // Workspace trust with trustAll=true but cursor moved to "Don't trust, exit" -> holdOnly with card.
    const wsDeclineHeld = firstMatching(bTrustAll.getRuntimeDialogs(), wsDecline)!;
    expect(wsDeclineHeld.holdOnly).toBe(true);
    expect(wsDeclineHeld.remoteCard).toBe(readKiroWorkspaceTrustCard);

    // Trust-all-tools with trustAll=false or cursor on standing row 2 -> holdOnly with readKiroTrustPromptCard.
    const tHeldNoTrust = firstMatching(bNoTrustAll.getRuntimeDialogs(), trust0)!;
    expect(tHeldNoTrust.holdOnly).toBe(true);
    expect(tHeldNoTrust.remoteCard).toBe(readKiroTrustPromptCard);
    const tHeldStanding = firstMatching(bTrustAll.getRuntimeDialogs(), trustStanding)!;
    expect(tHeldStanding.holdOnly).toBe(true);
    expect(tHeldStanding.remoteCard).toBe(readKiroTrustPromptCard);

    // Kiro CLI 3.0 choice -> holdOnly with readKiro3ChoiceCard.
    const choiceHeld = firstMatching(bTrustAll.getRuntimeDialogs(), classic)!;
    expect(choiceHeld.holdOnly).toBe(true);
    expect(choiceHeld.remoteCard).toBe(readKiro3ChoiceCard);

    // Model picker, takeover, and engine-prompt unverified-cursor fallback stay text-only (no remoteCard).
    const textOnlyDescriptions = [
      "Kiro model unavailable — choose a replacement model in the instance pane",
      "Kiro model picker — manual selection required",
      "Kiro's terminal is in use by another program (an editor, a pager or a ! command) — finish or close it in the instance pane",
    ];
    for (const desc of textOnlyDescriptions) {
      const dialog = bTrustAll.getRuntimeDialogs().find(d => d.description === desc);
      expect(dialog, desc).toBeDefined();
      expect(dialog!.remoteCard, desc).toBeUndefined();
    }
  });
});

describe("M-5670 PR 4 + #6007: Clipped Kiro approval cards in Discord & Telegram chat offer refusal only + admin-only", () => {
  const ws120 = readFixture("kiro-3.13.0-audit/trust-120.pane.txt");
  const trust120 = readFixture("kiro-3.13.0-audit/trust-all-120.pane.txt");
  const classic120 = readFixture("kiro-3.0.0-audit/classic-120.pane.txt");
  const v2Notice = readFixture("kiro-3.0.0-audit/v2-notice.pane.txt");

  it("recognizes Kiro refusal titles in shared isRefusalTitle and rejects approving titles", () => {
    for (const refusal of ["Don't trust, exit", "No, exit", "Exit", "Keep V2", "Stay on V2, remind me later"]) {
      expect(isRefusalTitle(refusal), refusal).toBe(true);
    }
    for (const approve of ["Trust, continue", "Yes, I accept", "Yes, and don't ask again", "Continue with V3", "Switch to V3", "Stay on V2, don't ask again"]) {
      expect(isRefusalTitle(approve), approve).toBe(false);
    }
  });

  it.each([
    ["discord", "workspace-trust", () => readKiroWorkspaceTrustCard(ws120)!, "opt-2", "opt-1", "2. Don't trust, exit"],
    ["telegram", "workspace-trust", () => readKiroWorkspaceTrustCard(ws120)!, "opt-2", "opt-1", "2. Don't trust, exit"],
    ["discord", "trust-all-tools", () => readKiroTrustPromptCard(trust120)!, "opt-1", "opt-2", "1. No, exit"],
    ["telegram", "trust-all-tools", () => readKiroTrustPromptCard(trust120)!, "opt-1", "opt-2", "1. No, exit"],
    ["discord", "kiro3-classic", () => readKiro3ChoiceCard(classic120)!, "opt-2", "opt-1", "2. Exit"],
    ["telegram", "kiro3-v2-notice", () => readKiro3ChoiceCard(v2Notice)!, "opt-2", "opt-1", "2. Keep V2"],
  ] as const)("%s (%s): clipped chat offers refusal only, refuses hidden approving click, and refuses non-admin clicks", async (type, label, buildCard, refusalAction, approveAction, refusalLabel) => {
    setLocale("en");
    const dir = mkdtempSync(join(tmpdir(), `agend-kiro-clip-${type}-${label}-`));
    dirs.push(dir);
    vi.stubEnv("AGEND_HOME", dir);
    const fm = new FleetManager(dir);
    fleets.push(fm);

    const adapterId = `${type}-owner`;
    const chatId = "owned-group";
    const threadId = "worker-topic";
    const channel = {
      id: adapterId, type, mode: "topic", group_id: chatId, bot_token_env: "DUMMY_TOKEN",
      access: { mode: "open", allowed_users: ["owner-admin"] },
    };
    const adapter = {
      id: adapterId, type,
      notifyAlert: vi.fn().mockResolvedValue({ messageId: "card-message", chatId, threadId }),
      sendText: vi.fn().mockResolvedValue({ messageId: "outcome", chatId, threadId }),
      editMessageRemoveButtons: vi.fn().mockResolvedValue(undefined),
    } as any;
    fm.fleetConfig = {
      defaults: {},
      channels: [channel],
      instances: { worker: { topic_id: threadId, working_directory: dir } },
    } as any;
    fm.adapter = adapter;
    fm.worlds.set(adapterId, {
      id: adapterId, adapter, groupId: chatId, channelConfig: channel,
      accessManager: { isAllowed: () => true },
    } as any);
    vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});

    const answer = vi.fn().mockResolvedValue({ outcome: "answered" });
    fm.lifecycle.daemons.set("worker", { answerRemoteCard: answer, repostRemoteCard: vi.fn() } as any);

    const baseCard = buildCard();
    expect(baseCard.approval).toBe(true);
    expect(baseCard.webOnly).toBe(true);
    const marker = "hidden-middle-path";
    const clippedCard = {
      ...baseCard,
      question: `${baseCard.question}\n${"segment ".repeat(500)}${marker}${" tail".repeat(650)}`,
    };

    await fm.postRemoteCard("worker", clippedCard);

    // Dashboard keeps full prompt and both non-standing actions.
    const web = fm.listWebPrompts()[0]!;
    expect(web.text).toContain(marker);
    expect(web.actions.map(a => a.id)).toEqual(["opt-1", "opt-2"]);

    // Chat offers ONLY the refusal button (`clippedApproval: true`).
    expect(adapter.notifyAlert.mock.calls[0]![1]).toMatchObject({
      clippedApproval: true,
      choices: [{ id: `card-answer:${web.nonce}:${refusalAction}`, label: refusalLabel }],
    });

    // Non-admin clicking even the visible refusal button is refused (webOnly -> requiresAdmin).
    await (fm as any).dispatchAdapterCallback({
      callbackData: `card-answer:${web.nonce}:${refusalAction}`,
      chatId, threadId, messageId: "card-message",
      userId: "non-admin-user", username: "non-admin", ack: vi.fn(),
    }, adapterId, adapter);
    expect(answer).not.toHaveBeenCalled();

    // Admin clicking the hidden approving action in chat is refused without consuming the prompt.
    await (fm as any).dispatchAdapterCallback({
      callbackData: `card-answer:${web.nonce}:${approveAction}`,
      chatId, threadId, messageId: "card-message",
      userId: "owner-admin", username: "owner-admin", ack: vi.fn(),
    }, adapterId, adapter);
    expect(answer).not.toHaveBeenCalled();
    expect(fm.listWebPrompts()).toHaveLength(1);
  });
});
