import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { MuseBackend, museHostTrustActive, museHostTrustIdentity, museQuestionActive } from "../src/backend/muse.js";

const backend = new MuseBackend("/tmp/agend-muse-154-audit");
const pane = (name: string) => readFileSync(join("tests/fixtures/muse-1.5.4", name + ".pane.txt"), "utf8");
const dialogs = (s: string) => backend.getRuntimeDialogs().filter(d => d.pattern.test(s) && (!d.isActive || d.isActive(s)));
const held = { keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true };

describe("Muse 1.5.4 remote host trust (synthetic relay prompt on a captured composer)", () => {
  const frame = pane("host-trust-synthetic");
  const footer = "Enter to confirm ·  to reject";
  it.each(["", "Escape", "Esc"])("keeps the whole request with reject key %j, even without the first option", key => {
    const line = "Enter to confirm · " + key + " to reject";
    const text = frame.replace(footer, line);
    for (const screen of [text, text.replace(/^.*Allow once.*\n/m, "")]) {
      expect(museHostTrustActive(screen)).toBe(true);
      expect(museHostTrustIdentity(screen)).toContain(" | 2. Reject | " + line);
      expect(dialogs(screen)[0]).toMatchObject({ ...held, interactionKind: "permission", requestIdentity: museHostTrustIdentity });
      expect(backend.isPeriodicRedrawIdlePane(screen)).toBe(false);
    }
  });

  it("holds the menu before the footer is drawn", () => {
    const screen = frame.replace(footer, "");
    expect(museHostTrustActive(screen)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(screen)).toBe(false);
  });

  it("does not promote an unrelated footer, transcript history or prose to live trust", () => {
    const beforeBox = (s: string) => pane("echo-idle").replace(/^─/m, s + "\n─");
    const question = "Trust this host? Its messages will reach every app on this machine.";
    for (const screen of [beforeBox(footer), beforeBox(question + "\nHow to reject"), beforeBox(question + "\n" + footer + "\n" + "later\n".repeat(12))]) {
      expect(museHostTrustIdentity(screen)).toBeNull();
      expect(backend.isPeriodicRedrawIdlePane(screen)).toBe(true);
    }
  });
});

describe("Muse 1.5.4 offline captures", () => {
  it("distinguishes a running turn from Computer Use advice", () => {
    expect(backend.getBusyPattern().test(pane("echo-busy"))).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(pane("echo-busy"))).toBe(false);
    expect(backend.isPeriodicRedrawIdlePane(pane("echo-checking"))).toBe(false);
    expect(backend.isPeriodicRedrawIdlePane(pane("reply"))).toBe(true);
    expect(backend.getBusyPattern().test("◆ Thinking (esc to interrupt) is an example")).toBe(false);
    const advice = "Press Esc to interrupt the turn.";
    expect(backend.getBusyPattern().test(advice)).toBe(false);
    expect(backend.getBusyPattern().test("(esc to interrupt)")).toBe(false);
    expect(backend.isPeriodicRedrawIdlePane(pane("err429"))).toBe(false);
    expect(dialogs(advice)).toEqual([]);
  });
  it.each(["question", "narrow", "multi", "two", "second", "review"])("holds %s for a person", name => {
    const screen = pane(name);
    expect(museQuestionActive(screen)).toBe(true);
    expect(dialogs(screen)[0]).toMatchObject(held);
    expect(backend.isPeriodicRedrawIdlePane(screen)).toBe(false);
  });
  it("does not answer the permission prompt", () => {
    expect(backend.getBusyPattern().test(pane("approval"))).toBe(true);
    expect(dialogs(pane("approval"))[0]).toMatchObject({ ...held, interactionKind: "permission" });
  });
});

describe("Muse 1.5.4 first launch", () => {
  const startup = (text: string) => backend.getStartupDialogs()
    .filter(d => d.isActive ? d.isActive(text) : d.pattern.test(text)).map(d => d.keys);
  const picker = pane("colors-echo");

  it("skips only the untouched startup color picker", () => {
    expect(startup(picker)).toEqual([["Escape"]]);
    expect(startup(pane("colors-narrow"))).toEqual([["Escape"]]);
    expect(startup(picker.replace("⟩ Match my terminal", "  Match my terminal"))).toEqual([]);
    expect(backend.isPeriodicRedrawIdlePane(picker)).toBe(false);
    expect(startup(pane("echo-idle"))).toEqual([]);
    expect(startup(pane("workspace"))).toEqual([["1", "Enter"]]);
    expect(startup(pane("logged-out")).flat()).toEqual([]);
    expect(dialogs(pane("logged-out"))[0]).toMatchObject({ holdOnly: true, keys: [] });
  });

  it.each(["Colors for your terminal's background", "⟩ Match my terminal", "Dark", "Light", "↑↓ choose · Enter save · Esc skip"])(
    "does not send Escape without %s", marker => {
      expect(startup(picker.replace(marker, ""))).toEqual([]);
    },
  );

  it.each(["approval", "host-trust-synthetic", "logged-out", "reply"])("does not dismiss a later %s", name => {
    expect(startup(picker + pane(name)).flat()).not.toContain("Escape");
  });
});

it("keeps the interrupted draft out of idle", () => {
  expect(pane("echo-esc")).toContain("❯ interrupt fixture");
  expect(backend.isPeriodicRedrawIdlePane(pane("echo-esc"))).toBe(false);
});

it.each([["err402", "quota"], ["err429", "rate_limit"], ["final429", "rate_limit"]])(
  "classifies %s", (name, type) => {
    expect(backend.getErrorPatterns().filter(e => e.pattern.test(pane(name))).map(e => e.type)).toEqual([type]);
  },
);

it("does not pause the agent on an assistant-prefixed API-key error", () => {
  expect(backend.getErrorPatterns().find(e => e.type === "auth_error")!.pattern.test(pane("err401"))).toBe(false);
});

it.each(["colors-echo", "approval", "host-trust-synthetic", "logged-out"])(
  "rechecks the picker before Escape when the next frame is %s", async next => {
    const root = mkdtempSync(join(tmpdir(), "muse-colors-"));
    try {
      const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } };
      const daemon: any = new Daemon("worker", {
        working_directory: root, log_level: "error", backend: "muse",
        restart_policy: { max_retries: 1, backoff: "linear", reset_after: 1 },
        context_guardian: { max_age_hours: 4, grace_period_ms: 600_000 },
      } as any, root, false, new MuseBackend(root), undefined, logger as any);
      const sendSpecialKey = vi.fn(async () => true);
      daemon.tmux = {
        capturePane: vi.fn(async () => pane("echo-idle"))
          .mockResolvedValueOnce(pane("colors-echo")).mockResolvedValueOnce(pane(next)),
        sendSpecialKey, sendKeys: vi.fn(async () => true),
      };
      vi.spyOn(daemon, "paneLiveness").mockResolvedValue("alive");
      await daemon.dismissDialogsUntilReady(400, 10);
      expect(daemon.tmux.capturePane.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(sendSpecialKey.mock.calls).toEqual(next === "colors-echo" ? [["Escape"]] : []);
      expect(daemon.tmux.sendKeys).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
