/**
 * Claude Code 2.1.334 (M-4089, the daily upstream watch's MAJOR of 2026-12-02; the host already runs it): the workspace
 * trust dialog for a folder inside a git repository. Launched in a subfolder (the repository root is not the launch folder;
 * flag tengu_quiet_zebra, default on), 2.1.334 adds "This folder is part of the repository at: … Saying yes trusts that
 * whole repository, including anything added there later, and its settings can run commands." and labels the accept row
 * "Yes, I trust this folder and its repository" when that fits the width (label + 4 columns), else the short label.
 * #4735 review: accepting grants the whole repository, while preTrust() records only the launch folder — so AgEnD holds
 * that dialog for a person at every width (before, the narrow one, with the short label, was accepted on its own). A plain
 * folder is still trusted on its own; a launch folder or repository root already trusted shows no dialog at all.
 * Real panes from the audit rig (scripts/manual/claude-version-audit trust-repo.sh, OLD=333 NEW=334): pass1's onboarded
 * home, a scratch `git init` repository, launched in <repo>/pkg/sub at 160 and 40 columns and at the root (the control),
 * and with `projects[<sub>]` or `projects[<root>]` pre-trusted as preTrust() writes it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeTrustDialogState, claudeTrustRepositoryScope } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { setLocale } from "../src/locale.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-4735-")); dirs.push(d); return d; };
afterEach(() => { vi.useRealTimers(); setLocale("en"); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const pane = (name: string, v = "2.1.334") => readFileSync(new URL(`./fixtures/claude-${v}-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.334-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean; blocksDelivery?: boolean; remoteCard?: unknown; parkedAdvice?: string };
const tables = () => [["startup", backend.getStartupDialogs()], ["runtime", backend.getRuntimeDialogs()]] as Array<[string, Dialog[]]>;
/** The first entry of each table that acts on a pane (the order the watchers use), or null. */
const first = (p: string) => tables().map(([name, t]) => [name, t.find(d => d.isActive ? d.isActive(p) : d.pattern.test(p)) ?? null] as const);
/** The keys each table sends to a pane ("hold" when it holds it for a person, null when nothing acts). */
const answer = (p: string) => first(p).map(([, d]) => d === null ? null : d.holdOnly ? "hold" : d.keys);

const repoPanes = {
  "160 columns, long label": "trust-repo-subfolder",
  "160 columns, cursor on accept": "trust-repo-subfolder-cursor-accept",
  "40 columns, short label": "trust-repo-subfolder-40",
};

describe("Claude Code 2.1.334: the trust dialog in a subfolder of a git repository (real panes)", () => {
  it("is recognised at both widths, with both labels, as a repository-scope trust dialog", () => {
    expect(pane("trust-repo-subfolder")).toMatch(/^   Yes, I trust this folder and its repository$/m);
    expect(pane("trust-repo-subfolder-40")).toMatch(/^ {3}Yes, I trust this folder$/m);
    for (const [label, name] of Object.entries(repoPanes)) {
      const p = pane(name);
      expect(claudeTrustDialogState(p).active, label).toBe(true);
      expect(claudeTrustRepositoryScope(p), label).toBe(true);
    }
    expect(claudeTrustDialogState(pane("trust-repo-subfolder")).cursor).toBe("decline");
    expect(claudeTrustDialogState(pane("trust-repo-subfolder-cursor-accept")).cursor).toBe("accept");
  });

  it("an unapproved repository is held for a person in both tables, at both widths and either cursor: no key, delivery blocked, the terminal notice", () => {
    for (const [label, name] of Object.entries(repoPanes)) {
      const p = pane(name);
      expect(answer(p), label).toEqual(["hold", "hold"]);
      for (const [table, d] of first(p)) {
        expect(d!.description, `${label} ${table}`).toMatch(/^Claude workspace trust dialog — for a whole git repository — holding for a person/);
        expect(d!.keys, `${label} ${table}`).toEqual([]);
        expect(d!.blocksDelivery, `${label} ${table}`).toBe(true);
        // #4735 review P2: its rows are unnumbered, so no dashboard card can offer it — none is advertised; the parked
        // notice (below) is the recovery surface.
        expect(d!.remoteCard, `${label} ${table}`).toBeUndefined();
        expect(d!.parkedAdvice, `${label} ${table}`).toBe("claude-repo-trust");
      }
      // No entry of either table would send a key to it.
      for (const [table, t] of tables()) {
        const sending = t.filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p)) && (d.keys?.length ?? 0) > 0);
        expect(sending.map(d => d.description), `${label} ${table}`).toEqual([]);
      }
    }
  });

  it("a plain folder is still trusted on its own: the repository root (2.1.334) and 2.1.333 — Down, then Enter", () => {
    for (const p of [pane("trust-repo-root"), pane("trust-dialog", "2.1.333")]) {
      expect(p).not.toContain("part of the repository");
      expect(claudeTrustRepositoryScope(p)).toBe(false);
      expect(claudeTrustDialogState(p)).toEqual({ active: true, cursor: "decline", declineLabel: "No, exit" });
      expect(answer(p)).toEqual([["Down"], ["Down"]]);
      const onAccept = p.replace(/^ ❯ No, exit$/m, "   No, exit").replace(/^ {3}Yes, I trust this folder$/m, " ❯ Yes, I trust this folder");
      expect(claudeTrustDialogState(onAccept).cursor).toBe("accept");
      expect(answer(onAccept)).toEqual([["Enter"], ["Enter"]]);
    }
  });

  it("a launch folder or repository root already trusted (as preTrust writes it) shows no dialog: straight to the prompt", () => {
    for (const name of ["trust-repo-pretrusted-sub", "trust-repo-pretrusted-root", "trust-repo-subfolder-after"]) {
      const p = pane(name);
      expect(p, name).toContain("Claude Code v2.1.334");
      expect(claudeTrustDialogState(p).active, name).toBe(false);
      expect(first(p).filter(([, d]) => d?.description.startsWith("Claude workspace trust dialog")), name).toEqual([]);
    }
  });

  it("the scope is read from the dialog itself: the repository text quoted above a plain folder's dialog does not hold it", () => {
    const quoted = "  > This folder is part of the repository at: /x\n  > Saying yes trusts that whole repository\n" + pane("trust-repo-root");
    expect(claudeTrustRepositoryScope(quoted)).toBe(false);
    expect(answer(quoted)).toEqual([["Down"], ["Down"]]);
  });

  it("only the known labels: a longer or reworded accept row is not taken for the trust dialog", () => {
    const p = pane("trust-repo-subfolder-cursor-accept");
    // M-4821: "Yes, I trust this repository" is 2.1.353's own accepting row now (claude-2.1.353-screens.test.ts), read as
    // repository scope and held, so it left this list.
    for (const row of ["Yes, I trust this folder and its repository and more", "Yes, I trust this repo", "Yes, I trust this folder and its repo"]) {
      expect(claudeTrustDialogState(p.replace("Yes, I trust this folder and its repository", row)).active, row).toBe(false);
    }
  });

  describe("#4735 review P2: the recovery surface — what a person is told, in the real Daemon and its notice", () => {
    function makeDaemon(initial: string) {
      const dir = tmp();
      writeFileSync(join(dir, "window-id"), "@9");
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const daemon = new Daemon("claude-4735", {
        working_directory: "/tmp", backend: "claude-code",
        restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
        context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
        hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
        log_level: "silent",
      } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
      const tmux = {
        capturePane: vi.fn(async () => initial), isWindowAlive: vi.fn(async () => true),
        sendSpecialKey: vi.fn(async () => true), sendKeys: vi.fn(async () => true),
        pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true),
        getWindowId: () => "@9", getLastPasteError: () => null, isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null,
      };
      daemon.tmux = tmux;
      daemon.isPaneIdleForDelivery = vi.fn(() => true);
      const parked: any[] = [], cards: any[] = [];
      daemon.on("dialog_parked", (e: any) => parked.push(e));
      daemon.on("remote_card", (e: any) => cards.push(e));
      return { daemon, tmux, parked, cards };
    }

    it.each(Object.entries(repoPanes))("%s: no key, no card; after the grace one parked notice carries the repository advice", async (_label, name) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
      const { daemon, tmux, parked, cards } = makeDaemon(pane(name));
      daemon.startErrorMonitor();
      await vi.advanceTimersByTimeAsync(90_000);
      expect(tmux.sendKeys).not.toHaveBeenCalled();
      expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(tmux.pasteText).not.toHaveBeenCalled();
      expect(cards).toEqual([]);
      expect(parked).toEqual([expect.objectContaining({ holdOnly: true, advice: "claude-repo-trust",
        description: expect.stringMatching(/^Claude workspace trust dialog — for a whole git repository/) })]);
      daemon.freezeRuntimeMonitors();
    });

    function lifecycle() {
      const notifyInstanceTopic = vi.fn();
      const ctx = {
        fleetConfig: { instances: { worker: { backend: "claude-code" } }, defaults: {} },
        logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: null, isPlannedRestart: () => false, notifyInstanceTopic,
        webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {}, restartSingleInstance: async () => {},
        getInstanceDir: (n: string) => `/nonexistent/${n}`,
      } as unknown as LifecycleContext;
      const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn() });
      new InstanceLifecycle(ctx).attachIncidentHandlers("worker", daemon as any);
      return { daemon, text: () => String(notifyInstanceTopic.mock.calls.at(-1)?.[1] ?? "") };
    }

    it.each([
      ["en", /whole git repository/, /entire repository/, /pane on the host/, /No, exit/, /You answer this one/],
      ["zh-TW", /整個 git 儲存庫/, /信任整個儲存庫/, /主機上它的窗格/, /No, exit/, /這個對話框請你到主機上它的窗格回答/],
    ] as const)("%s: the notice says what accepting means, that AgEnD will not answer, and where to choose — not 'not recognised'", (lang, ...want) => {
      setLocale(lang);
      const d = (backend.getRuntimeDialogs() as Dialog[]).find(x => x.parkedAdvice === "claude-repo-trust")!;
      const { daemon, text } = lifecycle();
      daemon.emit("dialog_parked", { name: "worker", description: d.description, holdOnly: true, advice: d.parkedAdvice });
      for (const re of want) expect(text()).toMatch(re);
      expect(text()).not.toMatch(/does NOT recognise|認不準/);
    });
  });
});
