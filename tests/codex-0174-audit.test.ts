import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { CodexBackend, codexAppServerDisconnected } from "../src/backend/codex.js";
import { stripCodexComposerRules } from "../src/backend/codex-footer-hints.js";
import { PaneStateMachine } from "../src/daemon.js";

// M-4156: codex 0.173.0 → 0.174.0, captured on loopback mocks (tests/fixtures/codex-audit-0174/README.md).
const home = mkdtempSync(join(tmpdir(), "codex-0174-fixtures-"));
writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["session-id", "context-remaining", "model-with-reasoning", "current-dir", "git-branch"]\n');
const backend = new CodexBackend(join(home, "missing-instance"));
(backend as any).isolatedCodexHome = home;
(backend as any).sharedCodexHome = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
const versions = ["01730", "01740"];
const frame = (v: string, name: string) => readFileSync(new URL(`./fixtures/codex-audit-0174/${v}/${name}.pane.txt`, import.meta.url), "utf8");
const derived = (name: string) => readFileSync(new URL(`./fixtures/codex-audit-0174/derived/${name}.pane.txt`, import.meta.url), "utf8");
const active = (d: any, pane: string) => {
  if (d.isActive) return d.isActive(pane);
  d.pattern.lastIndex = 0;
  return d.pattern.test(pane);
};
const matching = (pane: string) => backend.getErrorPatterns().filter(p => { p.pattern.lastIndex = 0; return p.pattern.test(pane); });
function reading(pane: string) {
  const dialogs = (ds: readonly any[]) => ds.filter(d => active(d, pane)).map(d => ({ description: d.description, keys: d.keys, hold: !!d.holdOnly }));
  return {
    ready: backend.getReadyPattern().test(pane), busy: backend.getBusyPattern().test(pane),
    deliverable: backend.isDeliveryInputReadyPane(pane), redraw: backend.isPeriodicRedrawIdlePane(pane),
    stable: backend.isStableUnknownLayoutIdlePane(pane), disconnected: codexAppServerDisconnected(pane),
    resume: backend.getInputUnavailableTransients().some(d => d.isActive(pane)),
    runtime: dialogs(backend.getRuntimeDialogs()), startup: dialogs(backend.getStartupDialogs()),
    errors: [...new Set(matching(pane).map(p => p.type))].sort(),
  };
}
const surfaces = ["idle", "turn-idle", "busy", "near-suppressed", "usage", "ws-credits", "ws-credits-dismissed", "ws-spend", "ws-spend-dismissed",
  "e401", "e500", "capacity", "model-not-found", "compact", "resume-loading", "resumed", "resumed-turn", "app-server-killed", "trust", "plain-dir",
  "rate-picker", "rate-dismissed", "rate-picker-80", "signin-menu", "signin-other-selected", "signin-another-way"];
const statusStates = ["production-150", "production-80", "production-50", "workspace-production-flag", "owned-main-150", "owned-unfocused-150",
  "owned-refocused-150", "owned-main-110", "owned-unfocused-110", "owned-main-95", "owned-sidebar-only-95", "owned-refocused-95"];

describe("Codex 0.173 versus 0.174: captured mock-provider surfaces", () => {
  it("keeps session identities and profile paths synthetic", () => {
    let checked = 0;
    for (const v of versions) {
      const dir = new URL(`./fixtures/codex-audit-0174/${v}/`, import.meta.url);
      for (const name of readdirSync(dir).filter(n => n.endsWith(".txt"))) {
        const raw = readFileSync(new URL(name, dir), "utf8");
        const visible = stripVTControlCharacters(raw);
        for (const match of visible.matchAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu)) {
          expect(match[0], `${v}/${name}`).toBe(`00000000-0000-7000-8000-000000000${v === "01730" ? "173" : "174"}`);
        }
        expect(visible, `${v}/${name}`).not.toMatch(/\/(?:home|Users)\/[^\s/]+|[A-Za-z]:\\Users\\|~\/Projects|codex-audit-0174\/[as]\//);
        expect(visible.replace(/\s/g, ""), `${v}/${name}`).not.toContain("AgEnD-agend-");
        expect(raw, `${v}/${name}`).not.toContain("\u001b]");
        checked++;
      }
    }
    expect(checked).toBe(100);
  });

  // 0.174 offers the rate-limit model-switch picker only to the OpenAI provider (chatwidget/rate_limits.rs
  // `quota_provider_id() == OPENAI_PROVIDER_ID`); the rig's provider is "mock", so these three are compared separately below.
  const pickerOnly173 = new Set(["rate-picker", "rate-picker-80", "rate-dismissed"]);
  it.each(surfaces.filter(name => !pickerOnly173.has(name)))("%s keeps the same detector reading", name => {
    expect(reading(frame("01740", name))).toEqual(reading(frame("01730", name)));
  });

  it("has positive idle proof while busy and loading keep their own guards; no live screen reads disconnected", () => {
    for (const v of versions) {
      expect(reading(frame(v, "idle"))).toMatchObject({ ready: true, busy: false, deliverable: true, redraw: true, resume: false, disconnected: false });
      expect(reading(frame(v, "busy")).busy).toBe(true);
      expect(reading(frame(v, "resume-loading"))).toMatchObject({ ready: false, deliverable: false, resume: true });
      for (const name of surfaces) expect(codexAppServerDisconnected(frame(v, name)), `${v}/${name}`).toBe(false);
    }
  });

  it("classifies the rate-limit, usage-limit and retry screens by AgEnD error type", () => {
    // One session runs every scenario, so a later frame keeps earlier errors in its scrollback.
    for (const v of versions) {
      expect(reading(frame(v, "idle")).errors).toEqual([]);
      const near = frame(v, "near-suppressed");
      expect(reading(near).errors).toEqual(["quota"]);
      expect(matching(near).map(p => !!p.quotaAdvisory)).toEqual([true, true]);
      expect(reading(frame(v, "usage")).errors).toEqual(["quota"]);
      expect(reading(frame(v, "e401")).errors).toEqual(["auth_error", "quota"]);
      expect(reading(frame(v, "model-not-found")).errors).toEqual(["auth_error", "model_error", "quota"]);
    }
  });

  const decides = (pane: string) => backend.getRuntimeDialogs().find(d => active(d, pane));
  const everyKey = (pane: string) => [...backend.getStartupDialogs(), ...backend.getRuntimeDialogs()]
    .filter(d => active(d, pane)).flatMap(d => d.keys);
  it.each([
    ["ws-credits", "Codex workspace limit prompt — pressing Escape (never asking the owner)"],
    ["ws-spend", "Codex workspace limit prompt — pressing Escape (never asking the owner)"],
    ["rate-picker", "Codex rate-limit model-switch picker — Escape keeps the current model"],
    ["rate-picker-80", "Codex rate-limit model-switch picker — Escape keeps the current model"],
  ])("%s: the deciding dialog presses exactly Escape, no match anywhere carries another key, and delivery stays blocked", (name, description) => {
    for (const v of pickerOnly173.has(name) ? ["01730"] : versions) {
      const pane = frame(v, name), first = decides(pane)!;
      expect({ description: first.description, keys: first.keys, hold: !!first.holdOnly, literal: !!first.literalKeys, blocks: !!(first.blocksDelivery || first.inputBlocked) }, `${v}/${name}`)
        .toEqual({ description, keys: ["Escape"], hold: false, literal: false, blocks: true });
      expect(new Set(everyKey(pane)), `${v}/${name}`).toEqual(new Set(["Escape"]));
      expect(backend.isDeliveryInputReadyPane(pane), `${v}/${name}`).toBe(false);
    }
  });
  it.each(["ws-credits-dismissed", "ws-spend-dismissed", "rate-dismissed"])("%s: after Escape no dialog matches and the composer takes delivery", name => {
    for (const v of pickerOnly173.has(name) ? ["01730"] : versions) {
      const pane = frame(v, name);
      expect(everyKey(pane), `${v}/${name}`).toEqual([]);
      expect(decides(pane), `${v}/${name}`).toBeUndefined();
      expect(backend.isDeliveryInputReadyPane(pane), `${v}/${name}`).toBe(true);
    }
  });

  it("0.174 with a non-OpenAI provider: the limit warnings, no picker, and an idle composer that takes delivery", () => {
    for (const name of ["rate-picker", "rate-picker-80"]) {
      const pane = frame("01740", name);
      expect(pane, name).toContain("⚠ Heads up, you have less than 5% of your 5h limit left.");
      expect(pane, name).not.toContain("Approaching rate limits");
      expect(everyKey(pane), name).toEqual([]);
      expect(reading(pane), name).toMatchObject({ ready: true, busy: false, deliverable: true, redraw: true });
    }
    // The rig's Escape then reached the idle composer: Codex's long-standing backtrack hint replaces the footer hints.
    // No dialog and no key; the footer is unknown, so only the #978 stable-composer proof holds.
    const esc = frame("01740", "rate-dismissed");
    expect(esc).toMatch(/^ {2}esc again to edit previous message\s*$/mu);
    expect(everyKey(esc)).toEqual([]);
    expect(reading(esc)).toMatchObject({ ready: false, busy: false, deliverable: false, stable: true, disconnected: false });
  });

  for (const order of ["context-first", "model-first"]) {
    it.each(statusStates)(`${order} %s keeps its readiness ownership`, state => {
      const name = `${order}-${state}`;
      expect(reading(frame("01740", name))).toEqual(reading(frame("01730", name)));
      for (const v of versions) {
        const result = reading(frame(v, name));
        expect(result.disconnected, `${v}/${name}`).toBe(false);
        if (state.startsWith("production-") || state === "workspace-production-flag") {
          expect(result).toMatchObject({ ready: true, busy: false, deliverable: true, redraw: true });
        } else if (state === "owned-main-150") {
          expect(result).toMatchObject({ ready: true, deliverable: true });
        } else {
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

describe("Codex 0.174: a failed reconnect shows no status row (upstream chatwidget/reconnect.rs)", () => {
  // Derived from rust-v0.174.0 snapshots active_reconnect__reconnect_failed and image_preparation_disconnected plus the
  // reconnect_failed() texts, drawn with Linux key labels (`^r`). The rig cannot reach these panes: AgEnD runs codex
  // with an embedded app-server, which a killed process does not disconnect (fixture README).
  const failed: Array<[string, string]> = [
    ["retry offered", derived("reconnect-failed-retry")],
    ["retry offered, Vim keys", derived("reconnect-failed-retry-vim")],
    ["retry offered, queued follow-up above the composer", derived("reconnect-failed-queued")],
    ["no retry", derived("reconnect-failed-no-retry")],
  ];
  // The snapshots are drawn without a terminal palette, so the composer's top and bottom borders are blank rows; a real
  // terminal draws them as rules (rig captures). Each pane is checked in both forms.
  const RULE = "─".repeat(100);
  const ruled = (pane: string) => pane.replace(/\n\n(› [^\n]*)\n\n(?![\s\S]*\n› )/u, `\n${RULE}\n$1\n${RULE}\n`);
  for (const [label, pane] of failed.slice()) failed.push([`${label}, ruled composer`, ruled(pane)]);
  const legacyFailed = readFileSync(new URL("./fixtures/codex-0160-app-server-reconnect-failed.pane.txt", import.meta.url), "utf8");

  it("the fixtures are the screens they claim to be", () => {
    expect(failed[0][1]).toMatch(/^■ Automatic reconnect failed\. Check the server and press Ctrl\+R to retry\./m);
    expect(failed[0][1]).toMatch(/\n {2}\^r reconnect · \^c quit\n$/);
    expect(failed[1][1]).toMatch(/\n {2}\^r reconnect in Insert mode · \^c quit\n$/);
    expect(failed[3][1]).toMatch(/^■ Automatic reconnect could not restore this session\./m);
    expect(failed[3][1]).toMatch(/\n {2}\^c quit\n$/);
    for (const [label, pane] of failed) expect(pane, label).not.toMatch(/^• Reconnect/m);   // no status row any more
    for (const [label, pane] of failed.slice(4)) expect(pane.split(RULE).length, label).toBe(3);
  });

  it.each(failed)("%s: disconnected, refused by every readiness proof, a settled capture reads working", (_label, pane) => {
    expect(codexAppServerDisconnected(pane)).toBe(true);
    expect(backend.isDeliveryInputReadyPane(pane)).toBe(false);
    expect(backend.isStableUnknownLayoutIdlePane(pane)).toBe(false);
    expect(backend.isPeriodicRedrawIdlePane(pane)).toBe(false);
    const machine = new PaneStateMachine(backend.getReadyPattern(), 600_000, 0, backend.getBusyPattern());
    expect(machine.observe(pane, 10_000, { settled: true }).state).toBe("working");
  });

  it.each(failed)("%s: exactly one network notice", (_label, pane) => {
    expect(matching(pane).map(p => [p.type, p.action])).toEqual([["network", "notify"]]);
  });

  // #4807 review (P2): a narrow pane wraps the give-up item. Its first row alone is not the sentence.
  const noRetry = failed[3][1];
  const giveUp = "■ Automatic reconnect could not restore this session.";
  const wrapped: Array<[string, string]> = [
    ["after “restore”", noRetry.replace(giveUp, "■ Automatic reconnect could not restore\n  this session.")],
    ["every two words", noRetry.replace(giveUp, "■ Automatic reconnect\n  could not\n  restore this\n  session.")],
  ];
  for (const [label, pane] of wrapped.slice()) wrapped.push([`${label}, ruled composer`, ruled(pane)]);
  it.each(wrapped)("no retry, give-up item wrapped %s: disconnected, one notice, no delivery fallback", (_label, pane) => {
    expect(pane).not.toBe(noRetry);
    expect(pane).not.toContain(giveUp);
    expect(codexAppServerDisconnected(pane)).toBe(true);
    expect(backend.isStableUnknownLayoutIdlePane(pane)).toBe(false);
    expect(backend.isDeliveryInputReadyPane(pane)).toBe(false);
    expect(matching(pane).map(p => [p.type, p.message])).toEqual([["network", matching(noRetry)[0].message]]);
  });
  it("a wrapped item that is not the give-up sentence proves nothing", () => {
    const other = noRetry.replace(giveUp, "■ Automatic reconnect could not\n  find the session file.");
    expect(codexAppServerDisconnected(other)).toBe(false);
    expect(matching(other)).toEqual([]);
  });
  // #4807 review (P3): up to 0.173 the give-up item is followed by the failed status row. At either indent the legacy
  // notice owns it, and the 0.174 no-retry notice stays out: one notice. (No ruled form: codex up to 0.173 draws no
  // rules, and 0.174 has no failed status row.)
  it.each(["", "  "])("give-up item, then the legacy failed row indented %j above the composer: one notice", indent => {
    const pane = noRetry.replace("\n\n› Ask Codex", `\n${indent}• Reconnect failed — check the endpoint, then relaunch (2m 24s)\n\n› Ask Codex`);
    expect(pane).not.toBe(noRetry);
    expect(codexAppServerDisconnected(pane)).toBe(true);
    expect(matching(pane).map(p => p.message)).toEqual([expect.stringMatching(/could not reconnect — restart the instance/)]);
  });

  it("the retry notice tells the user about Ctrl+R; the no-retry one says restart", () => {
    expect(matching(failed[0][1])[0].message).toMatch(/press Ctrl\+R in its pane to retry, or restart the instance/);
    expect(matching(failed[3][1])[0].message).toMatch(/could not reconnect — restart the instance/);
  });

  it("up to 0.173 the failed pane still raises one notice, from its status row", () => {
    expect(codexAppServerDisconnected(legacyFailed)).toBe(true);
    expect(matching(legacyFailed).map(p => p.type)).toEqual(["network"]);
  });

  it("lesson #3060: a right-aligned item on the footer row (context, Vim mode, warnings) does not hide the state", () => {
    for (const [label, pane] of failed) {
      for (const right of ["Context 100% left", "INSERT", "⚠ 2 warnings · /warnings to view"]) {
        const variant = pane.replace(/(\^c quit)\n$/, `$1                                        ${right}\n`);
        expect(variant, `${label} + ${right}`).not.toBe(pane);
        expect(codexAppServerDisconnected(variant), `${label} + ${right}`).toBe(true);
        expect(backend.isDeliveryInputReadyPane(variant), `${label} + ${right}`).toBe(false);
        expect(matching(variant).map(p => p.type), `${label} + ${right}`).toEqual(["network"]);
      }
    }
  });

  it("text that only quotes the failure is not the failure", () => {
    for (const [label, pane] of failed) {
      // The same rows inside an answer, followed by Codex's own idle footer.
      const quoted = `› what does a failed reconnect look like?\n\n• It looks like this:\n${pane.split("\n").map(r => `  ${r}`).join("\n")}\n\n  Worked for 2s • 21:30\n\n› Ask Codex to do anything\n\n  00000000-0000-7000-8000-000000000174 · Context 100% left\n  ← for agents · ? for shortcuts\n`;
      expect(codexAppServerDisconnected(quoted), label).toBe(false);
      expect(matching(quoted), label).toEqual([]);
    }
  });

  it("a later transcript item or a new user message ends it", () => {
    for (const [label, pane] of failed) {
      expect(codexAppServerDisconnected(`${pane.trimEnd()}\n• Back online.\n`), label).toBe(false);
    }
    // A user message after the no-retry item: that item is history, and a bare `^c quit` footer alone proves nothing.
    const later = failed[3][1].replace("› Ask Codex to do anything", "› retry please\n\n• ok\n\n› Ask Codex to do anything");
    expect(codexAppServerDisconnected(later)).toBe(false);
    expect(matching(later)).toEqual([]);
  });
});

describe("Codex 0.174 precheck strings", () => {
  // The analytics view, rate-limit reset diagnostics and the agents overview's offline notice: none is an error event
  // on the chat pane, so none may raise an AgEnD error even if it reaches one.
  it.each([
    "Report request failed. Press R to retry.",
    "rate limit reset credit detail request timed out; falling back to the usage response",
    "Reconnect failed — return to the conversation and press Ctrl+R to retry",
    "Reconnect failed — agent list is stale; relaunch to retry",
  ])("%s matches no error pattern", line => {
    const pane = `› hello\n\n${line}\n\n› Ask Codex to do anything\n`;
    expect(matching(pane)).toEqual([]);
  });
});

describe("Codex 0.174 rules its composer (bottom_pane/chat_composer.rs, Borders::TOP | BOTTOM)", () => {
  const RULE = "─".repeat(60);
  it("the captured 0.174 screens draw the rule rows around the composer, which 0.173 never did", () => {
    expect(frame("01740", "idle")).toMatch(/^─{20,}\n› Ask Codex to do anything\n─{20,}\n/mu);
    expect(frame("01730", "idle")).not.toContain("────");
  });
  it("the rows next to the composer are dropped, and nothing else", () => {
    const rows = ["• ok", "", RULE, "› draft", "  wrapped", RULE, "  footer"];
    expect(stripCodexComposerRules(rows)).toEqual(["• ok", "", "› draft", "  wrapped", "  footer"]);
    // A rule that is not touching the composer, or is indented, or is quoted under an indented `›`, stays.
    for (const kept of [[RULE, "", "› x", "  footer"], [`  ${RULE}`, "› x", `  ${RULE}`], ["  › quoted", RULE], ["• note", RULE, "• next"]]) {
      expect(stripCodexComposerRules(kept), kept.join("|")).toEqual(kept);
    }
  });
  it("a rule row alone never proves readiness: the composer and the footer still have to be there", () => {
    for (const pane of [`${RULE}\n  00000000-0000-7000-8000-000000000174 · Context 100% left\n`,
      `› Ask Codex to do anything\n${RULE}\n• Working (3s • esc to interrupt)\n${RULE}\n  00000000-0000-7000-8000-000000000174 · Context 100% left\n`]) {
      expect(backend.getReadyPattern().test(pane), pane).toBe(false);
      expect(backend.isDeliveryInputReadyPane(pane), pane).toBe(false);
      expect(backend.isPeriodicRedrawIdlePane(pane), pane).toBe(false);
    }
  });
  it("the live status row above a ruled composer is still the live row (busy, resume loading)", () => {
    const busy = frame("01740", "busy");
    expect(busy).toMatch(/^• Working \(\d+s • esc to interrupt\)\n\n─{20,}\n› /mu);
    expect(reading(busy)).toMatchObject({ busy: true, redraw: false, stable: false });
    expect(reading(frame("01740", "resume-loading"))).toMatchObject({ ready: false, deliverable: false, resume: true });
  });
});
