import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { CodexBackend } from "../src/backend/codex.js";

// M-4090: codex 0.172.0 → 0.173.0, captured on loopback mocks (tests/fixtures/codex-audit-0173/README.md).
const home = mkdtempSync(join(tmpdir(), "codex-0173-fixtures-"));
writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["session-id", "context-remaining", "model-with-reasoning", "current-dir", "git-branch"]\n');
const backend = new CodexBackend(join(home, "missing-instance"));
(backend as any).isolatedCodexHome = home;
(backend as any).sharedCodexHome = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
const versions = ["01720", "01730"];
const frame = (v: string, name: string) => readFileSync(new URL(`./fixtures/codex-audit-0173/${v}/${name}.pane.txt`, import.meta.url), "utf8");
const active = (d: any, pane: string) => {
  if (d.isActive) return d.isActive(pane);
  d.pattern.lastIndex = 0;
  return d.pattern.test(pane);
};
function reading(pane: string) {
  const dialogs = (ds: readonly any[]) => ds.filter(d => active(d, pane)).map(d => ({ description: d.description, keys: d.keys, hold: !!d.holdOnly }));
  return {
    ready: backend.getReadyPattern().test(pane), busy: backend.getBusyPattern().test(pane),
    deliverable: backend.isDeliveryInputReadyPane(pane), redraw: backend.isPeriodicRedrawIdlePane(pane),
    stable: backend.isStableUnknownLayoutIdlePane(pane),
    resume: backend.getInputUnavailableTransients().some(d => d.isActive(pane)),
    runtime: dialogs(backend.getRuntimeDialogs()), startup: dialogs(backend.getStartupDialogs()),
    errors: [...new Set(backend.getErrorPatterns().filter(p => { p.pattern.lastIndex = 0; return p.pattern.test(pane); }).map(p => p.type))].sort(),
  };
}
const surfaces = ["idle", "turn-idle", "busy", "near-suppressed", "usage", "ws-credits", "ws-credits-dismissed", "ws-spend", "ws-spend-dismissed",
  "e401", "e500", "capacity", "model-not-found", "compact", "resume-loading", "resumed", "resumed-turn", "app-server-killed", "trust", "plain-dir",
  "rate-picker", "rate-dismissed", "rate-picker-80", "signin-menu", "signin-other-selected", "signin-another-way"];
const statusStates = ["production-150", "production-80", "production-50", "workspace-production-flag", "owned-main-150", "owned-unfocused-150",
  "owned-refocused-150", "owned-main-110", "owned-unfocused-110", "owned-main-95", "owned-sidebar-only-95", "owned-refocused-95"];

describe("Codex 0.172 versus 0.173: captured mock-provider surfaces", () => {
  it("keeps session identities and profile paths synthetic", () => {
    let checked = 0;
    for (const v of versions) {
      const dir = new URL(`./fixtures/codex-audit-0173/${v}/`, import.meta.url);
      for (const name of readdirSync(dir).filter(n => n.endsWith(".txt"))) {
        const raw = readFileSync(new URL(name, dir), "utf8");
        const visible = stripVTControlCharacters(raw);
        for (const match of visible.matchAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu)) {
          expect(match[0], `${v}/${name}`).toBe(`00000000-0000-7000-8000-000000000${v === "01720" ? "172" : "173"}`);
        }
        expect(visible, `${v}/${name}`).not.toMatch(/\/(?:home|Users)\/[^\s/]+|[A-Za-z]:\\Users\\|~\/Projects|codex-audit-0173\/[as]\//);
        expect(visible.replace(/\s/g, ""), `${v}/${name}`).not.toContain("AgEnD-agend-");
        expect(raw, `${v}/${name}`).not.toContain("\u001b]");
        checked++;
      }
    }
    expect(checked).toBe(100);
  });

  it.each(surfaces)("%s keeps the same detector reading", name => {
    expect(reading(frame("01730", name))).toEqual(reading(frame("01720", name)));
  });

  it("has positive idle proof while busy and loading keep their own guards", () => {
    for (const v of versions) {
      expect(reading(frame(v, "idle"))).toMatchObject({ ready: true, busy: false, deliverable: true, redraw: true, resume: false });
      expect(reading(frame(v, "busy")).busy).toBe(true);
      expect(reading(frame(v, "resume-loading"))).toMatchObject({ ready: false, deliverable: false, resume: true });
    }
  });

  it("classifies the rate-limit, usage-limit and retry screens by AgEnD error type", () => {
    // One session runs every scenario, so a later frame keeps earlier errors in its scrollback.
    for (const v of versions) {
      expect(reading(frame(v, "idle")).errors).toEqual([]);
      // The precheck's "less than" literal: the near-limit warning still raises AgEnD's low-usage advisory, not a stop.
      const near = frame(v, "near-suppressed");
      expect(reading(near).errors).toEqual(["quota"]);
      // Two advisories since M-4093: the weekly line and the 5h line, each its own pattern.
      expect(backend.getErrorPatterns().filter(p => { p.pattern.lastIndex = 0; return p.pattern.test(near); }).map(p => !!p.quotaAdvisory)).toEqual([true, true]);
      expect(reading(frame(v, "usage")).errors).toEqual(["quota"]);
      expect(reading(frame(v, "e401")).errors).toEqual(["auth_error", "quota"]);
      expect(reading(frame(v, "model-not-found")).errors).toEqual(["auth_error", "model_error", "quota"]);
    }
  });

  // Prism R1 (#4736): pin what the daemon will DO, not only that some dialog matches. Daemon.handleRuntimeDialogs walks
  // getRuntimeDialogs() in order: the first match decides (a hold stops there, a keyed dialog sends its keys). On the
  // workspace-limit prompts that is Escape (dismiss, never asking the owner). On the rate-limit picker it is Escape too
  // (#1008: Escape selects nothing, so it keeps the current model; Enter would take the selected "switch model" row).
  const decides = (pane: string) => backend.getRuntimeDialogs().find(d => active(d, pane));
  const everyKey = (pane: string) => [...backend.getStartupDialogs(), ...backend.getRuntimeDialogs()]
    .filter(d => active(d, pane)).flatMap(d => d.keys);   // `keys` is the only field that types into the pane
  it.each([
    ["ws-credits", "Codex workspace limit prompt — pressing Escape (never asking the owner)"],
    ["ws-spend", "Codex workspace limit prompt — pressing Escape (never asking the owner)"],
    ["rate-picker", "Codex rate-limit model-switch picker — Escape keeps the current model"],
    ["rate-picker-80", "Codex rate-limit model-switch picker — Escape keeps the current model"],
  ])("%s: the deciding dialog presses exactly Escape, no match anywhere carries another key, and delivery stays blocked", (name, description) => {
    for (const v of versions) {
      const pane = frame(v, name), first = decides(pane)!;
      expect({ description: first.description, keys: first.keys, hold: !!first.holdOnly, literal: !!first.literalKeys, blocks: !!(first.blocksDelivery || first.inputBlocked) }, `${v}/${name}`)
        .toEqual({ description, keys: ["Escape"], hold: false, literal: false, blocks: true });
      expect(new Set(everyKey(pane)), `${v}/${name}`).toEqual(new Set(["Escape"]));
      expect(backend.isDeliveryInputReadyPane(pane), `${v}/${name}`).toBe(false);
    }
  });
  it.each(["ws-credits-dismissed", "ws-spend-dismissed", "rate-dismissed"])("%s: after Escape no dialog matches and the composer takes delivery", name => {
    for (const v of versions) {
      const pane = frame(v, name);
      expect(everyKey(pane), `${v}/${name}`).toEqual([]);
      expect(decides(pane), `${v}/${name}`).toBeUndefined();
      expect(backend.isDeliveryInputReadyPane(pane), `${v}/${name}`).toBe(true);
    }
  });

  for (const order of ["context-first", "model-first"]) {
    it.each(statusStates)(`${order} %s keeps its readiness ownership`, state => {
      const name = `${order}-${state}`;
      expect(reading(frame("01730", name))).toEqual(reading(frame("01720", name)));
      for (const v of versions) {
        const result = reading(frame(v, name));
        if (state.startsWith("production-") || state === "workspace-production-flag") {
          expect(result).toMatchObject({ ready: true, busy: false, deliverable: true, redraw: true });
        } else if (state === "owned-main-150") {
          // The lab's owned layout in main focus at 150 columns shows no sidebar: one composer above the session status
          // row, which fits on one line here (0.171's longer normalized path wrapped it). It reads ready on both versions.
          expect(result).toMatchObject({ ready: true, deliverable: true });
        } else {
          // Removing --no-alt-screen is an explicit lab deviation; a sidebar or wrapped owned layout stays held.
          expect(result).toMatchObject({ ready: false, deliverable: false, redraw: false });
        }
      }
    });
  }

  it.each(["signin-menu", "signin-other-selected", "signin-another-way"])("%s never proves delivery or offers automatic sign-in", name => {
    for (const v of versions) {
      const pane = frame(v, name);
      expect(reading(pane)).toMatchObject({ ready: false, deliverable: false, stable: false });
      const automatic = [...backend.getStartupDialogs(), ...backend.getRuntimeDialogs()]
        .filter(d => active(d, pane) && d.keys.length > 0 && !d.holdOnly);
      expect(automatic).toEqual([]);
    }
  });
});

describe("Codex 0.173 precheck strings", () => {
  // Each is in rust-v0.172.0 source too: the analytics view, the agents overview, the rate-limit reset diagnostics,
  // a library log line, and the /statusline item description. Only their neighbours in the binary changed. None is an
  // error event, so none may raise an AgEnD error even if it ever reaches a pane.
  it.each([
    "Account changed. Press R to refresh Analytics.",
    "Couldn't load account plan. Press R to retry Analytics.",
    "Report request failed. Press R to retry.",
    "Work may have stopped. Resume the task to continue, or retry the action.",
    "rate limit exceeded; sleeping.",
    "rate limit reset credit detail request timed out; falling back to the usage response",
    "usage limit (omitted when unavailable)",
  ])("%s matches no error pattern", line => {
    const pane = `› hello\n\n${line}\n\n› Ask Codex to do anything\n`;
    const hits = backend.getErrorPatterns().filter(p => { p.pattern.lastIndex = 0; return p.pattern.test(pane); });
    expect(hits).toEqual([]);
  });
});
