/**
 * M-4782: the Antigravity CLI 1.6.0 audit (the daily watch's MAJOR for 1.5.32 → 1.6.0, hard=3; the host had already
 * updated to it). Captured with scripts/manual/agy-version-audit/m4782-rig.sh from the real 1.6.0 binary (sha256
 * 46f8a7a8…, the host's) and 1.5.32 as control, each in its own bubblewrap sandbox: fake OAuth and catalog over loopback
 * TLS, and a loopback OpenAI-wire gateway stub. The production readers read every 1.5.32 and 1.6.0 capture alike.
 *
 * Two changes:
 * - Busy: agy (1.5.32 and 1.6.0 alike) may paint a rotating tip (`└ Tip: …`) and the rows of messages queued behind the
 *   turn (`▸ … (alt+m to send immediately)`) between its working row and the input box. The working-row reader wanted the
 *   box directly under that row, so a working agy with a tip on screen read as idle.
 * - 1.6.0's "Failed to resolve model selection %q." / "Press Enter to retry or Esc to close." is held, never answered,
 *   and Needs you names the model. The rig never showed it (an unknown --model, and a --model launch while the catalog
 *   request fails, both only warn and fall back), so its positives are synthetic, as M-3933's: the binary's literals placed
 *   on a REAL captured 1.6.0 screen. The negatives are the real captures and the same lines quoted in a reply or a fence.
 *
 * The precheck's other flags: "quota reached" 2→3 is 1.6.0's bundled changelog line; "Return to submit a field" is a
 * model-facing tool description; "press Enter to continue" has the same words beside a new neighbour.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AntigravityBackend, agyModelResolveCard, agyModelResolvePrompt } from "../src/backend/antigravity.js";
import { Daemon } from "../src/daemon.js";

const dir = join(import.meta.dirname, "fixtures/agy-1.6.0-m4782");
const fixture = (name: string) => readFileSync(join(dir, name), "utf8");
const backend = () => new AntigravityBackend("/nonexistent-agy-4782", "/nonexistent-home", "/nonexistent-agend");
const runtime = (pane: string) => backend().getRuntimeDialogs().filter(d => (Daemon as any).dialogMatches(d, pane));
const startup = (pane: string) => backend().getStartupDialogs().filter(d => (Daemon as any).dialogMatches(d, pane));
const error = (pane: string) => backend().getErrorPatterns().find(e => e.pattern.test(pane))?.type ?? null;

const IDLE = ["captured-ready.txt", "captured-switch-model-effort-invalid.txt", "captured-unknown-model-launch-warning.txt",
  "captured-catalog-down-launch-warning.txt", "captured-reply-idle.txt", "captured-individual-quota.txt", "captured-third-party-quota.txt"];
const BUSY = ["captured-busy-plain.txt", "captured-busy-tip-queued.txt", "captured-busy-queued.txt", "captured-busy-tip-queued-two.txt", "captured-1.5.32-busy-tip.txt", "captured-rate-limit-retrying.txt"];
const CAPTURED = [...IDLE, ...BUSY, "captured-interrupted.txt"];
const POSITIVES = ["synthetic-model-resolve-above-composer.txt", "synthetic-model-resolve-alone.txt"];

describe("agy 1.6.0 screens (real panes, M-4782)", () => {
  it("are 1.6.0 captures (and one 1.5.32 control)", () => {
    expect(fixture("captured-ready.txt")).toContain("Antigravity CLI 1.6.0");
    expect(fixture("captured-1.5.32-busy-tip.txt")).toContain("└ Tip:");
  });

  it.each(IDLE)("%s: ready, not busy, no dialog", name => {
    const p = fixture(name);
    expect(backend().getReadyPattern().test(p)).toBe(true);
    expect(backend().getBusyPattern().test(p)).toBe(false);
    expect([runtime(p), startup(p)]).toEqual([[], []]);
  });

  it.each(BUSY)("%s: busy — with a tip, queued messages, or neither, on 1.6.0 and 1.5.32", name => {
    expect(backend().getBusyPattern().test(fixture(name))).toBe(true);
    expect(runtime(fixture(name))).toEqual([]);
  });

  it("the tip and the queued rows are the screens that read as idle before", () => {
    expect(fixture("captured-busy-tip-queued.txt")).toMatch(/^└ Tip: .*\n▸ SLOW turn please \(alt\+m to send immediately\)$/m);
    expect(fixture("captured-busy-queued.txt")).toMatch(/^▸ TOOL please run it \(alt\+m to send immediately\)$/m);
    expect(fixture("captured-busy-tip-queued-two.txt")).toMatch(/^└ Tip: .*\n▸ SLOW turn please\n▸ TOOL please run it \(alt\+m to send immediately\)$/m);
  });

  it("an unknown model, typed or at launch, is a refusal or a warning, never a dialog", () => {
    expect(fixture("captured-switch-model-effort-invalid.txt")).toContain('Invalid model "definitely-unknown" (available:');
    expect(fixture("captured-unknown-model-launch-warning.txt")).toContain('Using "Gemini 3.8 Flash (High)"');
    expect(fixture("captured-catalog-down-launch-warning.txt")).toContain("Ignoring the flag.");
  });

  it("both quota lines are read as quota; agy's own 429 retry loop is not an error", () => {
    expect(error(fixture("captured-individual-quota.txt"))).toBe("quota");
    expect(error(fixture("captured-third-party-quota.txt"))).toBe("quota");
    expect(error(fixture("captured-rate-limit-retrying.txt"))).toBeNull();
  });
});

describe("M-4782: 1.6.0's \"Failed to resolve model selection\" screen is held, never answered", () => {
  it("pins the binary's literals", () => {
    const lines = fixture("binary-literal.txt").split("\n").filter(l => l && !l.startsWith("#"));
    expect(lines).toEqual(["Failed to resolve model selection %q.", "Current override: %s (not in catalog)", "Press Enter to retry or Esc to close."]);
  });

  it.each(POSITIVES)("%s: one hold-only dialog, at start-up and at runtime, with no keys", name => {
    const p = fixture(name);
    for (const found of [runtime(p), startup(p)]) {
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ holdOnly: true, blocksDelivery: true, inputBlocked: true, keys: [] });
      expect(found[0]!.description).toContain("Failed to resolve model selection");
    }
  });

  it("Needs you names the model, and offers Retry (Enter) and Close (Esc) to a signed-in person", () => {
    const p = fixture("synthetic-model-resolve-above-composer.txt");
    expect(agyModelResolvePrompt(p)).toEqual({ model: "gemini-9-ultra", line: 'Failed to resolve model selection "gemini-9-ultra".' });
    const card = agyModelResolveCard(p)!;
    expect(card).toMatchObject({ kind: "question", title: "Antigravity", question: 'Failed to resolve model selection "gemini-9-ultra".', humanOnly: true, noSkip: true });
    expect(card.options.map(o => [o.title, o.submitKey])).toEqual([["Retry", "Enter"], ["Close", "Escape"]]);
    expect(runtime(p)[0]!.remoteCard?.(p)?.identity).toBe(card.identity);
  });

  it("quoted in a reply (indented), inside an open code fence, or as a lone footer line: not the screen", () => {
    for (const name of ["synthetic-model-resolve-quoted-reply.txt", "synthetic-model-resolve-open-fence.txt"]) {
      expect(agyModelResolvePrompt(fixture(name)), name).toBeNull();
      expect(runtime(fixture(name)), name).toEqual([]);
    }
    const footerOnly = fixture("synthetic-model-resolve-alone.txt").replace(/^Failed to resolve model selection .*$/m, "");
    expect(agyModelResolvePrompt(footerOnly)).toBeNull();
  });

  // Prism on #5492: the pair inside agy's queued rows (`▸ …`) on a real busy screen, and a stale pair under a live turn.
  const queuedPair = fixture("captured-busy-tip-queued-two.txt").replace(/^▸ SLOW turn please$/m,
    '▸ Failed to resolve model selection "gemini-9-ultra".\n▸ Press Enter to retry or Esc to close.');
  const busyTail = fixture("captured-busy-plain.txt").trimEnd().split("\n").filter(r => r.trim()).slice(-5).join("\n");
  const staleUnderTurn = `${fixture("synthetic-model-resolve-alone.txt").trimEnd()}\n${busyTail}\n`;
  it.each([["queued rows", queuedPair], ["a live turn below", staleUnderTurn]])("the pair in %s: not the screen — no dialog at start-up or runtime, no card", (_label, p) => {
    expect(p).toContain("Press Enter to retry or Esc to close.");
    expect(backend().getBusyPattern().test(p)).toBe(true);
    expect(agyModelResolvePrompt(p)).toBeNull();
    expect(agyModelResolveCard(p)).toBeNull();
    expect([runtime(p), startup(p)]).toEqual([[], []]);
  });

  // The 1.6.7 binary changed both shortcut labels. The model-error layout remains synthetic.
  it("holds the 1.6.7 pair only on an active model error", () => {
    const footer = "Press enter to retry or esc to close.";
    const updated = (pane: string) => pane.replace("Press Enter to retry or Esc to close.", footer);
    const p = updated(fixture("synthetic-model-resolve-alone.txt"));
    for (const matches of [startup(p), runtime(p)]) {
      expect(matches).toMatchObject([{ holdOnly: true, blocksDelivery: true, inputBlocked: true, keys: [] }]);
      expect(matches[0]!.remoteCard?.(p)).toMatchObject({ humanOnly: true, noSkip: true });
    }
    for (const other of [
      footer, p.replace(" or esc", " or Esc"), p.replace(footer, footer + " extra"),
      updated(fixture("synthetic-model-resolve-open-fence.txt")),
      updated(fixture("synthetic-model-resolve-quoted-reply.txt")),
      updated(queuedPair), updated(staleUnderTurn),
      p + "\n  press ↑ to edit queued messages\n",
    ]) {
      expect(agyModelResolveCard(other)).toBeNull();
      expect([runtime(other), startup(other)]).toEqual([[], []]);
    }
  });

  it.each(CAPTURED)("%s (real): never this screen", name => {
    expect(agyModelResolvePrompt(fixture(name))).toBeNull();
  });
});
