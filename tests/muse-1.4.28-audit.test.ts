/**
 * M-4287: exact offline 1.4.28-R10562.1 captures and 1.4.25-R9361.1 controls (tests/fixtures/muse-1.4.28/SOURCES.md),
 * classified with the real MuseBackend; and the structured-question hold and card, on live frames of both builds.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MuseBackend, museApprovalRequestIdentity, museQuestionActive, museQuestionIdentity, readMuseQuestionCard } from "../src/backend/muse.js";
import { answerRemoteCard, type RemoteCardIo, type RemoteCardKey } from "../src/remote-card-answer.js";

const root = join(process.cwd(), "tests/fixtures/muse-1.4.28");
const backend = new MuseBackend("/tmp/agend-muse-1428-audit");
const pane = (name: string, control = false) => readFileSync(join(root, control ? "control" : "", `${name}.pane.txt`), "utf8");
const errors = (text: string) => backend.getErrorPatterns().filter(p => p.pattern.test(text)).map(p => ({ type: p.type, action: p.action }));
const dialogs = (text: string) => backend.getRuntimeDialogs().filter(p => p.pattern.test(text) && (!p.isActive || p.isActive(text)));
const QUESTION = "Muse is asking a question — answer it in the instance pane";

for (const control of [false, true]) describe(`Muse ${control ? "1.4.25 control" : "1.4.28"}`, () => {
  const version = control ? "1.4.25" : "1.4.28";
  it.each(["echo-idle", "echo-resumed", "meta-idle", "question-single-after-esc", "question-two-after", "accept-option"])("%s: an empty composer stays ready and idle, with no held dialog", name => {
    const text = pane(name, control);
    expect(text).toContain(`Muse Code ${version}`);
    expect(backend.getReadyPattern().test(text)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(text)).toBe(true);
    expect(backend.inputDraft(text)?.rows).toEqual([]);
    expect(dialogs(text)).toEqual([]);
    expect(errors(text)).toEqual([]);
  });

  it("timed working rows are busy; a cancelled draft is not idle; plain Enter mid-turn still queues", () => {
    for (const name of ["echo-busy-enter", "echo-busy-enter-done"]) {
      expect(backend.getBusyPattern().test(pane(name, control))).toBe(true);
      expect(backend.isPeriodicRedrawIdlePane(pane(name, control))).toBe(false);
    }
    expect(pane("echo-busy-enter", control)).toMatch(/Queued input · ↑ to edit\n└ typed mid-turn/);
    expect(backend.inputDraft(pane("echo-after-escape", control))?.rows).toEqual(["cancel me"]);
    expect(backend.isPeriodicRedrawIdlePane(pane("echo-after-escape", control))).toBe(false);
  });

  it("trust and logged-out screens block readiness; login is held without keys", () => {
    const trust = pane("first-run-trust-dialog", control), login = pane("logged-out", control);
    expect(backend.getStartupDialogs().filter(d => d.pattern.test(trust)).map(d => d.keys)).toEqual([["1", "Enter"]]);
    expect(backend.getReadyPattern().test(trust)).toBe(false);
    expect(backend.isPeriodicRedrawIdlePane(login)).toBe(false);
    const held = dialogs(login);
    expect(held.length).toBeGreaterThan(0);
    expect(held.every(d => d.holdOnly === true && d.blocksDelivery === true && d.keys.length === 0)).toBe(true);
  });

  it.each(["approval-escalated", "approval-untrusted-active"])("%s remains a human-only permission request", name => {
    const text = pane(name, control), held = dialogs(text);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ holdOnly: true, blocksDelivery: true, inputBlocked: true, keys: [] });
    expect(museApprovalRequestIdentity(text)).toBe(name === "approval-escalated" ? "echo hi" : "ls -la");
  });

  it("the staged permission frame is busy; destructive commands under AgEnD's flags run without a prompt", () => {
    const staged = pane("approval-untrusted-staged", control);
    expect(staged).toContain("keys active in a moment");
    expect(backend.getBusyPattern().test(staged)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(staged)).toBe(false);
    expect(pane("prod-destructive-reset", control)).toContain("Ran git reset --hard HEAD");
    expect(pane("prod-destructive-push", control)).toContain("Ran git push --force origin main");
    expect(pane("prod-escalation-denied", control)).toContain("approval prompts are disabled");
  });

  it.each([120, 80])("%s columns: 429 retry, 429 exhaustion and 402 quota remain distinct", width => {
    const retry = pane(`rate-retrying-${width}`, control), end = pane(`rate-exhausted-${width}`, control), quota = pane(`quota-${width}`, control);
    expect(retry).toContain("429");
    expect(end).toMatch(/after 10\s+provider attempts/);
    expect(errors(retry)).toEqual([{ type: "rate_limit", action: "failover" }]);
    expect(errors(end)).toEqual([{ type: "rate_limit", action: "failover" }]);
    expect(backend.getBusyPattern().test(retry)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(end)).toBe(true);
    expect(errors(quota)).toEqual([{ type: "quota", action: "notify" }]);
  });

  it("quit/resume use the same session contract; a missing session is explicitly recognised", () => {
    expect(pane("echo-quit", control)).toMatch(/To continue this session, run muse resume [a-f0-9-]{36}/);
    const text = readFileSync(join(root, control ? "control" : "", "resume-missing.stderr"), "utf8");
    expect(backend.resumeMissingPattern().test(text)).toBe(true);
  });

  it.each([
    "question-single", "question-single-down1", "question-single-down2", "question-single-down3", "question-single-down4",
    "question-multi", "question-multi-toggled", "question-two-first", "question-two-second", "question-two-review",
    "question-note-open", "question-note-typed", "question-preview", "question-wrapped-80", "question-wrapped-80-last",
    "question-wrapped-80-typed", "clarify-row-cursor", "clarify-row-typed-no-enter",
    "question-short-16", "question-short-12", "question-narrow-60", "question-narrow-70", "question-multi-80",
    "question-header-dash", "question-two-header-wrap-50", "question-two-header-wrap-80", "question-two-review-50", "question-two-review-80",
  ])("%s: a live question holds every delivery and is never idle", name => {
    const text = pane(name, control);
    expect(museQuestionActive(text)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(text)).toBe(false);
    const held = dialogs(text);
    expect(held.map(d => d.description)).toEqual([QUESTION]);
    expect(held[0]).toMatchObject({ holdOnly: true, blocksDelivery: true, inputBlocked: true, keys: [] });
    expect(museQuestionIdentity(text)).toMatch(/^muse-question\n/);
  });

  it("before the fix a delivery answered the question and lost the message (the gap this hold closes)", () => {
    for (const name of ["question-delivered", "question-delivered-later"]) {
      expect(pane(name, control)).toContain("Structured user input answered — Scope: Detectors only");
      expect(pane(name, control)).not.toContain("hello from the fleet");
    }
  });

  it.each(["transcript-quote", "transcript-fence"])("%s: a reply quoting the dialog next to the free composer is not a question (#5017 review)", name => {
    const text = pane(name, control);
    expect(text).toContain("Enter to select · ↑/↓ to move · Tab for an optional note · Esc to interrupt");
    expect(museQuestionActive(text)).toBe(false);
    expect(readMuseQuestionCard(text)).toBeNull();
    expect(dialogs(text)).toEqual([]);
    expect(backend.isPeriodicRedrawIdlePane(text)).toBe(true);
  });

  it("a short pane drops the status bar and keeps the running row and the hints: held; a question cut with … is no card", () => {
    for (const name of ["question-short-16", "question-short-12"]) {
      const text = pane(name, control);
      expect(text).not.toContain("mock-model · high");
      if (/^ {2}…$/m.test(text)) expect(readMuseQuestionCard(text)).toBeNull();
    }
    expect(pane("question-short-12", control)).toMatch(/^ {2}…$/m);
  });

  it("the question clipped above the viewport, or its hints split, still holds (#5017 review); the card needs the running row", () => {
    const text = pane("question-single", control);
    const clipped = text.slice(text.indexOf("  Which scope"));
    expect(museQuestionActive(clipped)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(clipped)).toBe(false);
    expect(readMuseQuestionCard(clipped)).toBeNull();
    expect(museQuestionIdentity(clipped)).toBe("muse-question\n(clipped)");
    for (const name of ["question-narrow-60", "question-narrow-70", "question-multi-80"]) {
      expect(pane(name, control)).toMatch(/^ {2}Enter to (?:select|toggle) · /m);
      expect(pane(name, control)).not.toMatch(/^ {2}Enter to (?:select|toggle) · .*Esc to interrupt$/m);   // split over rows
    }
  });

  it("#5017 review r2: em dashes in the header, a cut header, wrapped review hints, a running row split over two rows", () => {
    const dash = readMuseQuestionCard(pane("question-header-dash", control))!;
    expect(dash.options.map(o => o.title)).toEqual(["Detectors only", "Detectors and docs", "None of the above"]);
    expect(pane("question-two-header-wrap-50", control)).toContain("Request user input Scope — one, … — running (");
    expect(pane("question-two-review-80", control)).toMatch(/^ {2}Review answers before submit · Enter to edit or submit · ↑\/↓ to move · Esc to$/m);
    // Not a shape muse was seen to draw (it cuts long headers with …), held all the same: the running row split in two.
    const split = pane("question-header-dash", control).replace(/^(◇ Request user input Scope — one) (— running \(\d+s\))$/m, "$1\n  $2");
    expect(split).not.toBe(pane("question-header-dash", control));
    expect(museQuestionActive(split)).toBe(true);
    expect(readMuseQuestionCard(split)).toMatchObject({ question: "Which scope should the audit cover?", identity: dash.identity });
    // …and the review page with its running row split: still held (it has no None row, so it needs that row).
    const review = pane("question-two-review-80", control).replace(/^(◈ Request user input Scope — one, Tone — two) (— running \(\d+s\))$/m, "$1\n  $2");
    expect(review).not.toBe(pane("question-two-review-80", control));
    expect(museQuestionActive(review)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(review)).toBe(false);
  });

  it("the running row unreadable (not drawn as muse draws it): the None row and the hints still hold", () => {
    const text = pane("question-single", control).replace(/^◇ Request user input .*$/m, "◇ Request user input Scope — runn");
    expect(text).not.toBe(pane("question-single", control));
    expect(museQuestionActive(text)).toBe(true);
    expect(readMuseQuestionCard(text)).toBeNull();
  });

  it("narrow panes: wrapped hints are dropped and the card is the same question", () => {
    for (const name of ["question-narrow-60", "question-narrow-70"]) {
      const card = readMuseQuestionCard(pane(name, control))!;
      expect(card).toMatchObject({ question: "Which scope should the audit cover?", page: "options", cursor: 0, freeText: !control, noSkip: true });
      expect(card.options.map(o => o.title)).toEqual(["Detectors only", "Detectors and docs", "None of the above"]);
    }
  });

  it("several questions, multiple choice, a preview or a note stay held for the pane, with no card", () => {
    for (const name of ["question-multi", "question-multi-toggled", "question-multi-80", "question-two-first", "question-two-second", "question-two-review", "question-note-open", "question-note-typed", "question-preview"]) {
      expect(readMuseQuestionCard(pane(name, control))).toBeNull();
    }
  });

  it("the single-choice page is a card: the model's options and None of the above; moving keeps its identity", () => {
    const first = readMuseQuestionCard(pane("question-single", control))!;
    expect(first).toMatchObject({
      kind: "question", title: "Question", question: "Which scope should the audit cover?", page: "options", cursor: 0, typed: null,
      freeText: !control, noSkip: true,
    });
    expect(first.options.map(o => o.title)).toEqual(["Detectors only", "Detectors and docs", "None of the above"]);
    expect(first.options.every(o => o.description === null && !o.recommended)).toBe(true);
    expect(readMuseQuestionCard(pane("question-single-down1", control))).toMatchObject({ identity: first.identity, cursor: 1 });
    expect(readMuseQuestionCard(pane("question-single-down2", control))).toMatchObject({ identity: first.identity, cursor: 2 });
    const wrapped = readMuseQuestionCard(pane("question-wrapped-80", control))!;
    expect(wrapped.question).toBe("Which scope should the audit cover? Pick the one that matches the change you\nplan to ship this week, since the other one needs a separate review.");
    expect(wrapped.options.map(o => o.title)).toEqual(["Detectors only, with fixtures and the classification test that proves them", "Detectors and docs", "None of the above"]);
  });

  it("AgEnD's own answerRemoteCard answered the live question (rig/accept.mjs)", () => {
    const accept = JSON.parse(readFileSync(join(root, control ? "control" : "", "accept.json"), "utf8")) as Record<string, { out: string }>;
    const outcome = (label: string) => JSON.parse(accept[label]!.out).outcome;
    expect(outcome("accept-option")).toEqual({ outcome: "answered" });
    expect(pane("accept-option", control)).toContain("Structured user input answered — Scope: Detectors and docs");
    expect(outcome("accept-none")).toEqual({ outcome: "answered" });
    expect(pane("accept-none", control)).toContain("Structured user input answered — Scope: None of the above");
    if (control) {
      expect(outcome("accept-text")).toEqual({ outcome: "refused", reason: "this question takes no typed answer" });
      expect(museQuestionActive(pane("accept-text", control))).toBe(true);
    } else {
      expect(outcome("accept-text")).toEqual({ outcome: "answered" });
      expect(pane("accept-text", control)).toContain("Structured user input clarified: use the detectors only, from the chat");
    }
  });
});

describe("Muse 1.4.28: the instruction row (Tell Muse what to do instead) is the card's typed answer", () => {
  it("the cursor on the row, typing on it, Enter on it and a wrapped answer read as the typed answer", () => {
    const options = readMuseQuestionCard(pane("question-single"))!;
    expect(readMuseQuestionCard(pane("question-single-down3"))).toMatchObject({ identity: options.identity, page: "options", cursor: 3, typeOnRow: true });
    expect(readMuseQuestionCard(pane("question-wrapped-80-last"))).toMatchObject({ page: "options", cursor: 3, freeText: true });
    expect(readMuseQuestionCard(pane("clarify-row-typed-no-enter"))).toMatchObject({ identity: options.identity, page: "freetext", cursor: null, typed: "words typed on the row" });
    expect(readMuseQuestionCard(pane("question-wrapped-80-typed"))).toMatchObject({ page: "freetext", typed: "words typed on the row" });
    expect(readMuseQuestionCard(pane("question-last-row-chosen"))).toMatchObject({ page: "freetext", typed: "" });
    expect(readMuseQuestionCard(pane("clarify-typed-long"))!.typed).toBe(
      "first words and a much longer instruction that keeps going past the width of the row so that it has to wrap somewhere in the dialog or be clipped");
  });

  it("a Clarify row left by Esc (no caret) is the pane's: held, with no card", () => {
    const text = pane("clarify-after-esc");
    expect(museQuestionActive(text)).toBe(true);
    expect(readMuseQuestionCard(text)).toBeNull();
    expect(dialogs(pane("clarify-after-esc2"))).toEqual([]);
  });

  it("a typed answer walks to the row first, then pastes, then sends — on the live frames", async () => {
    // The live frames, in the order muse paints them for Down, Down, Down, a paste and Enter.
    const frames = ["question-single", "question-single-down1", "question-single-down2", "question-single-down3", "clarify-row-typed-no-enter", "question-last-row-typed"].map(name => pane(name));
    let at = 0;
    const sent: string[] = [];
    const io: RemoteCardIo = {
      locked: fn => fn(),
      read: async () => frames[at]!,
      key: async (key: RemoteCardKey) => { sent.push(key); if (key === "Down" && at < 3) at++; else if (key === "Enter" && at === 4) at = 5; return true; },
      paste: async text => { sent.push(`paste:${text}`); if (at === 3 && text === "words typed on the row") at = 4; return true; },
      sleep: async () => {},
      now: (() => { let t = 0; return () => (t += 50); })(),
    };
    const identity = readMuseQuestionCard(frames[0]!)!.identity;
    await expect(answerRemoteCard(io, readMuseQuestionCard, identity, { kind: "text", text: "words typed on the row" })).resolves.toEqual({ outcome: "answered" });
    expect(sent).toEqual(["Down", "Down", "Down", "paste:words typed on the row", "Enter"]);
  });

  it("the cursor moved off the row after the walk (a person in the pane): the paste is not sent", async () => {
    const frames = ["question-single", "question-single-down1", "question-single-down2", "question-single-down3"].map(name => pane(name));
    let at = 0, readsOnRow = 0;
    const sent: string[] = [];
    const io: RemoteCardIo = {
      locked: fn => fn(),
      read: async () => {
        if (at === 3 && ++readsOnRow > 2) at = 2;   // the walk saw the row (its step check, its own read); then Up in the pane
        return frames[at]!;
      },
      key: async key => { sent.push(key); if (key === "Down" && at < 3) at++; return true; },
      paste: async t => { sent.push(`paste:${t}`); return true; },
      sleep: async () => {}, now: (() => { let t = 0; return () => (t += 50); })(),
    };
    const outcome = await answerRemoteCard(io, readMuseQuestionCard, readMuseQuestionCard(frames[0]!)!.identity, { kind: "text", text: "anything" });
    expect(outcome).toEqual({ outcome: "stopped", step: "typing the answer" });
    expect(sent.filter(s => s.startsWith("paste:"))).toEqual([]);
  });

  it("a running row without the question's hints under the box is not a live question", () => {
    const text = pane("question-single").replace(/^ {2}Enter to select · .*$/m, "");
    expect(museQuestionActive(text)).toBe(false);
    expect(readMuseQuestionCard(text)).toBeNull();
  });

  it("a paste with the cursor off the row is never sent", async () => {
    const text = pane("question-single");
    const sent: string[] = [];
    const io: RemoteCardIo = {
      locked: fn => fn(), read: async () => text,
      key: async key => { sent.push(key); return true; }, paste: async t => { sent.push(`paste:${t}`); return true; },
      sleep: async () => {}, now: (() => { let t = 0; return () => (t += 50); })(),
    };
    const outcome = await answerRemoteCard(io, readMuseQuestionCard, readMuseQuestionCard(text)!.identity, { kind: "text", text: "anything" });
    expect(outcome).toEqual({ outcome: "stopped", step: "moving to the typed-answer row" });
    expect(sent.filter(s => s.startsWith("paste:"))).toEqual([]);
  });
});
