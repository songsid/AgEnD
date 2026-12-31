#!/usr/bin/env node
// M-3357: the iPhone keyboard regression suite. Each beta fixed one keyboard bug and brought back another, so every
// past case is listed here once: its card or PR, the unit tests and WebKit smokes that pin it, and a "revert" (the fix
// undone in the code as it is now) that must turn its tests red. docs/dev/iphone-keyboard-suite.md is the human view
// (which cases need a real iPhone or the iOS Simulator).
//
//   node scripts/ci/keyboard-suite.mjs --list               the cases, their tests and smokes
//   node scripts/ci/keyboard-suite.mjs --touches [files…]   "true" when a keyboard file changed (files from argv, or the
//                                                           BASE_SHA...HEAD_SHA diff; no diff readable = true); with
//                                                           GITHUB_OUTPUT set, writes run=true|false there
//   node scripts/ci/keyboard-suite.mjs --unit               every listed unit test passes (each one found and run)
//   node scripts/ci/keyboard-suite.mjs --reverts [ids…]     each case's fix undone, alone: at least one of its listed tests
//                                                           fails (the file is always put back, on Ctrl+C or SIGTERM too)
//   node scripts/ci/keyboard-suite.mjs --reverts --shard 2/3  one of n parallel jobs (CI: M-5935): every n-th case from the
//                                                           k-th, in CASES' order, so each case is in exactly one shard
//   node scripts/ci/keyboard-suite.mjs --smokes [files…]    the smokes, one after another, PW_ENGINE as set (CI: webkit in
//                                                           the pinned Playwright image), each on its own port
//
// The manifest's integrity (files, test titles, each revert's text found exactly once) is pinned on every PR by
// tests/keyboard-suite-m3357.test.ts; CI's keyboard-suite job runs --unit, --reverts and the WebKit smokes when a PR
// touches the keyboard's code (KEYBOARD_PATHS).
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { shardOf } from "./shard.mjs";

/** The keyboard's code: a change to any of these runs the whole suite (and so does a change to the suite itself). */
export const KEYBOARD_PATHS = [
  /^src\/ui\/shared\/app-shell\.js$/,          // the shell's keyboard detector and fit (kb-open, the view, the pan)
  /^src\/ui\/shared\/hub-shell\.js$/,          // the Hub's own copy of the detector and fit
  /^src\/ui\/shared\/keyboard-move\.js$/,      // what moves when it opens: this browser's choice, the lifted box
  /^src\/ui\/shared\/shell-core\.js$/,         // opening the drawer leaves the text box first
  /^src\/ui\/shared\/app\.css$/,               // kb-open / data-kb-closing / data-kb-left rules, 100dvh, the dock
  /^src\/ui\/app\.html$/,                      // the viewport meta (interactive-widget)
  /^src\/ui\/shared\/chat-composer\.js$/,      // the composer's box: IME ownership, its height
  /^src\/ui\/shared\/composer-focus\.js$/,     // padding taps around the composer textarea (preventScroll)
  /^src\/ui\/panel-chat\.js$/,                 // the Fleet chat's composer
  /^src\/ui\/hub-room-composer\.js$/,          // the Hub's composer
  /^src\/ui\/shared\/text-undo\.js$/,          // document listeners that read the box's selection
  /^src\/ui\/shared\/chat-quote\.js$/,
  /^src\/ui\/shared\/app\.js$/,                // installs text-undo's document listeners, mounts the Shell
  /^src\/ui\/panel-hub\.js$/,                 // the Hub conversation's quote listeners
  /^src\/ui\/chat-workspace\.js$/,            // the desktop panes' quote listeners
  /^scripts\/ci\/(keyboard-suite|shard)\.mjs$/,           // shard: which case runs in which job
  /^tests\/helpers\/(mini-dom|app-harness)\.ts$/, // the harness every case runs on: a change could make the suite pass for nothing
  /^package(-lock)?\.json$/,                    // vitest, tsx, playwright-core
  /^tests\/(web-keyboard-2478|web-keyboard-fit-3111|web-typing-steady-m3265|web-composer-2478|web-ime-composition-m3356|web-ime-resume-m5877|web-ime-fleet-m5944|keyboard-suite-m3357|composer-scroll-m4055|phone-filter-keyboard-m4870|phone-drawer-keyboard-m5645|phone-keyboard-move-m5688)\.test\.ts$/,
  /^scripts\/manual\/smoke\/(smoke-ime-composition|smoke-phone-kb-steady|smoke-phone-ime-keyboard-m3244|smoke-phone-typing-steady-m3265|smoke-phone-keyboard-motion-m3327|smoke-phone-kb-gap-back-m5152|smoke-phone-drawer-keyboard-m5645|smoke-phone-keyboard-move-m5688)\.mts$/,
  /^scripts\/manual\/smoke-fixture\//,
  /^\.github\/workflows\/ci\.yml$/,
];

const SHELL = "src/ui/shared/app-shell.js", HUBSHELL = "src/ui/shared/hub-shell.js", COMPOSER = "src/ui/shared/chat-composer.js";
const T2478 = "tests/web-keyboard-2478.test.ts", T3111 = "tests/web-keyboard-fit-3111.test.ts";
const T3265 = "tests/web-typing-steady-m3265.test.ts", TCOMP = "tests/web-composer-2478.test.ts";
const T3356 = "tests/web-ime-composition-m3356.test.ts";
const T5877 = "tests/web-ime-resume-m5877.test.ts";
const T5944 = "tests/web-ime-fleet-m5944.test.ts";
const T4055 = "tests/composer-scroll-m4055.test.ts";
const T4870 = "tests/phone-filter-keyboard-m4870.test.ts";

/**
 * Every past case. `tests`: file → titles (it(...) as written) that pin it; `smokes`: the WebKit smokes (and their
 * cases) that show it in the real app; `revert`: the fix undone, as an exact text swap in today's code — `from` must be
 * found exactly once; with it applied at least one of `tests` fails.
 */
export const CASES = [
  { id: "tabs-over-keyboard", refs: ["#2478"], what: "With the keyboard up, the bottom tabs and the line under the composer sat between the box and the keyboard; innerHeight shrinks with the view on iOS, so it is no measure.",
    tests: { [T2478]: ["innerHeight stays, the visual viewport shrinks — kb-open while typing; back at once on blur",
      "innerHeight shrinks with the view (iOS Safari; Android under resizes-content) — still the keyboard: the old innerHeight − height test saw 0, the strips stayed"] },
    // No smoke: smoke-2478-keyboard measured the tabs in an agent's chat, which M-3115 (#3911) took away; retired (M-3362).
    smokes: [],
    revert: { file: SHELL, from: "if (!held) tallest = Math.max(tallest, window.innerHeight || 0, typing ? 0 : h);", to: "if (!held) tallest = window.innerHeight || 0;" } },
  { id: "candidate-bar-flips-tabs", refs: ["#2517"], what: "An IME's candidate bar crossing the keyboard threshold took the tabs out and back on every keystroke.",
    tests: { [T2478]: ["a compact keyboard (120 px) whose candidate bar (44 px) crosses the threshold: up once, it stays up on every keystroke; blur takes it down",
      "M-3357: the compact keyboard's bar gone for longer than #4011's 300 ms hold (a pause between words): still up"] },
    smokes: [{ file: "smoke-ime-composition.mts", cases: ["compact keyboard"] }],
    revert: { file: SHELL, from: "if (!up && was && typing && h - upLowest <= KEYBOARD_MIN_PX) up = true;", to: "" } },
  { id: "composition-without-end", refs: ["#2517"], what: "A composition that never sent compositionend (the field left or removed) kept the keyboard state frozen.",
    tests: { [T2478]: ["#2517 review: a composition that ends without compositionend (the field left) holds nothing after — focus and the view are heard again",
      "#2517 review: the composing field removed from the page holds nothing after"] },
    smokes: [],
    revert: { file: SHELL, from: "if (imeOpen()) { fit(); return; }", to: "if (composing) { fit(); return; }" } },
  { id: "composer-ime-ownership", refs: ["#2517"], what: "Mid-composition the page wrote the box (its value, its height): iOS redrew the candidate bar on every key.",
    tests: { [TCOMP]: ["IME: while composing nothing is written to the box or the composer; compositionend takes the text once"] },
    smokes: [{ file: "smoke-ime-composition.mts" }],
    revert: { file: COMPOSER, from: "    if (composing.current || (e.isComposing && !cut.current && !wasImplicit)) return;\n", to: "" } },
  { id: "composition-after-blur", refs: ["M-5877"], what: "Home-screen app, 注音, the agent working: the candidate bar vanished and the text stayed as bopomofo. After a blur mid-composition the IME went on with no new compositionstart, and the next redraw wrote the older draft over its text.",
    tests: { [T5877]: ["the focus lost for a moment with the composition still open: the IME goes on, and the page still writes nothing in it",
      "after a lost focus, a commit with no compositionend is sent as it is, with nothing typed after it"] },
    smokes: [],
    revert: { file: COMPOSER, from: "    if (cut.current || implicit.current) {\n      composing.current = composingInput(e);\n      if (!composing.current) implicit.current = false;\n    } else if (!composing.current && composingInput(e)) {\n      implicit.current = true; composing.current = true;\n    }\n    if (composing.current || (e.isComposing && !cut.current && !wasImplicit)) return;\n", to: "    if (composing.current || e.isComposing) return;\n" } },
  { id: "band-under-composer", refs: ["M-3111", "#3900"], what: "A black band between the composer and the keyboard; the box snapped on the way down. With the keyboard up the shell is the view.",
    tests: { [T3111]: ["up: the view's height at the top; a pan is undone (scrollTo 0), never followed; nothing set before the keyboard"] },
    smokes: [{ file: "smoke-phone-keyboard-motion-m3327.mts" }, { file: "smoke-phone-kb-steady.mts", cases: ["1-typing"] }],
    revert: { file: SHELL, from: "el.style.setProperty(\"height\", `${shellH}px`);", to: "el.style.removeProperty(\"height\");" } },
  { id: "realign-per-key", refs: ["#4011"], what: "beta.4: one reading per key said \"no keyboard\"; the keyboard state went down and up, the page re-aligned on every key.",
    tests: { [T2478]: ["keystrokes with the keyboard up: bars, pans and a one-reading full height — kb-open never drops"],
      [T3111]: ["typing: a keyboard state that dips for a moment leaves the shell as the view (no re-align on a keystroke)"] },
    smokes: [{ file: "smoke-phone-kb-steady.mts", cases: ["1-typing"] }],
    revert: { file: SHELL, from: "if (now() - downSince < DOWN_HOLD_MS) {", to: "if (false) {" } },
  { id: "shell-steady-per-key", refs: ["M-3206", "#4026"], what: "beta.5: the shell followed every per-key reading (the suggestion bar, a few px of pan): the box moved on every key.",
    tests: { [T3111]: ["typing, settled: per-key readings (the suggestion bar on and off, a pan) move nothing; one that holds is taken"],
      [T3265]: ["English: per-key readings (the bar on and off, a pan, one full-height reading) — no change on any key"] },
    smokes: [{ file: "smoke-phone-kb-steady.mts" }, { file: "smoke-phone-typing-steady-m3265.mts", cases: ["en"] }],
    revert: { file: SHELL, from: "const settled = fitH && typingNow && w === fitW && now() >= followUntil;", to: "const settled = false;" } },
  { id: "composer-height-per-key", refs: ["M-3206", "#4026"], what: "The box collapsed and re-measured its height on every key (a write per key).",
    tests: { [TCOMP]: ["M-3206: a key that adds text writes nothing to the box's height; a new line grows it once; a deletion measures again"] },
    smokes: [{ file: "smoke-phone-kb-steady.mts" }],
    revert: { file: COMPOSER, from: "if (grew) {", to: "if (false) {" } },
  { id: "box-under-candidate-bar", refs: ["M-3244", "#4057"], what: "Mid-composition the view got shorter (the keyboard, its candidate bar) and the shell kept its height: the box sat under the keyboard.",
    tests: { [T3111]: ["composing: the keyboard coming up mid-composition — the shell is the view at once, not the whole screen"] },
    smokes: [{ file: "smoke-phone-ime-keyboard-m3244.mts" }],
    revert: { file: SHELL, from: "if (imeOpen()) { fit(); return; }", to: "if (imeOpen()) { return; }" } },
  { id: "zhuyin-per-character", refs: ["M-3265", "#4089"], what: "注音: every character moved the box twice (up for its bar, down 300 ms after it was chosen).",
    tests: { [T3265]: ["注音, a person's pace (each character chosen after a pause): the first bar is followed once, then nothing per character"] },
    smokes: [{ file: "smoke-phone-typing-steady-m3265.mts", cases: ["zhuyin", "zhuyin-fast", "bar-stays"] }],
    revert: { file: SHELL, from: "const IME_GROW_HOLD_MS = 2000;", to: "const IME_GROW_HOLD_MS = 0;" } },
  { id: "zhuyin-per-key-nudge", refs: ["M-3265", "#4089"], what: "注音: each key while the candidates show nudged the view a few px, and the shell followed every one.",
    tests: { [T3265]: ["the user's case: each 注音 key while the candidates show nudges the view's height — after the first bar, no change per key",
      "a nudge that stays (a few px) is no move while typing; a bar's height is"] },
    smokes: [{ file: "smoke-phone-typing-steady-m3265.mts", cases: ["keys", "keys-pan"] }],
    revert: { file: SHELL, from: "const NUDGE_PX = 12;", to: "const NUDGE_PX = 0;" } },
  { id: "open-header-drop", refs: ["M-3327", "#4171"], what: "Opening: the shell chased iOS's pan with a transform; the header dropped mid-screen over a black band, then snapped back.",
    tests: { [T3111]: ["up: the view's height at the top; a pan is undone (scrollTo 0), never followed; nothing set before the keyboard"] },
    smokes: [{ file: "smoke-phone-keyboard-motion-m3327.mts", cases: ["open (both orders)"] }],
    revert: { file: SHELL, from: "if (!still) unpan(top);", to: "el.style.setProperty(\"transform\", `translateY(${top}px)`);" } },
  { id: "close-midair", refs: ["M-3327", "#4171"], what: "Closing: the box hung mid-air over a band for ~350 ms (iOS reports the taller view late), then dropped in one frame.",
    tests: { [T3111]: ["down: leaving the field, the shell takes its full height at once (easing: data-kb-closing), then its stylesheet's",
      "close — the taller view first, focusout 50 ms later: the full height at the focusout (not held 300 ms), not eased"] },
    smokes: [{ file: "smoke-phone-keyboard-motion-m3327.mts", cases: ["close (both orders)"] }],
    revert: { file: SHELL, from: "fitH = gone ? tallest : left ? h : pending ? fitH : h;", to: "fitH = pending ? fitH : h;" } },
  { id: "tap-focused-box", refs: ["M-3327", "#4171"], what: "A tap on a box that already had the focus (no focus event): iOS's keyboard-sized pan was held 300 ms instead of undone.",
    tests: { [T3111]: ["M-3327: a tap on a box that already had the focus (no focus event): a keyboard-sized pan is undone at once, not held"] },
    smokes: [],
    revert: { file: SHELL, from: " && !(top - fitTop > KEYBOARD_MIN_PX)", to: "" } },
  { id: "focus-to-another-field", refs: ["M-3327", "#4171"], what: "Focus moving from the box to another text field is not the keyboard going away.",
    tests: { [T3111]: ["M-3327: focus going from the box to another text field is not the keyboard going away"] },
    smokes: [],
    revert: { file: SHELL, from: "leaving = e?.type === \"focusout\" && !isTextEntry(e.relatedTarget);", to: "leaving = e?.type === \"focusout\";" } },
  { id: "selection-reads-composing", refs: ["M-3356", "#4208"], what: "Typing 注音 flickered iOS's candidate bar: the page's document listeners read the box's selection on every composition key.",
    tests: { [T3356]: ["three 注音 characters: no selection read, no getSelection, no style write on the box between compositionstart and the commit"] },
    smokes: [],
    revert: { file: "src/ui/shared/text-undo.js", from: "if (h.composing || (e.isComposing && !h.cut && !wasImplicit)) return;\n    h.last = snap(el);", to: "h.last = snap(el);" } },
  { id: "quote-reads-composing", refs: ["M-3356", "#4208"], what: "The same, from the Quote pill's selectionchange check.",
    tests: { [T3356]: ["three 注音 characters: no selection read, no getSelection, no style write on the box between compositionstart and the commit"] },
    smokes: [],
    revert: { file: "src/ui/shared/chat-quote.js", from: "if (composing) { if (timer) { clearTimeout(timer); timer = null; } return; }\n    soon();", to: "soon();" } },
  { id: "standalone-turn-unreported", refs: ["M-4054"], what: "Home-screen app, turned to landscape and back: iOS reported no keyboard (the view stayed the whole screen, no pan), and the composer sat under the keyboard while it was up.",
    tests: { [T3111]: [
      "home-screen app: after the turn, a focus with no keyboard reading takes the keyboard last seen — the box above it",
      "home-screen app, nothing seen yet on this phone: an estimate of the keyboard, never the whole screen",
    ] },
    smokes: [],
    revert: { file: SHELL, from: "if (!unreported(typing)) return vv.height;", to: "return vv.height;" } },
  { id: "gap-outlives-keyboard", refs: ["M-5152"], what: "Home-screen app: a keyboard's height of blank under the composer with no keyboard open (seen in the app switcher) — a stand-in or a keyboard state from before the app was left stayed, as iOS showed no keyboard on the way back and the view reported nothing new.",
    tests: { [T3111]: [
      "home-screen app, turned, field focused (the stand-in's gap), then away and back: the whole screen",
      "the field lost while away with no focusout, the view unchanged: pageshow gives the screen back, noted without text",
      "a composition open when the app was left, never ended: back with the box focused, the whole screen",
    ] },
    smokes: [{ file: "smoke-phone-kb-gap-back-m5152.mts" }],
    revert: { file: SHELL, from: "coming = 0; turned = false; focusedAt = 0; held = false; downSince = 0; upLowest = 0; leaving = false; retireKb();", to: "return;" } },
  { id: "gap-after-dropped-composition", refs: ["M-5877"], what: "Home-screen app, 注音: the chat ended mid-screen, blank where the keyboard was. A composition that never sent compositionend, its box still focused, kept the shell at the keyboard's height after the keyboard had gone.",
    tests: { [T3111]: ["a composition iOS dropped without a compositionend: the keyboard gone for good, the shell takes the whole screen"] },
    smokes: [],
    revert: { file: SHELL, from: "      if (now() - roomSince >= DOWN_HOLD_MS) { roomSince = 0; roomBack = true; upLowest = fitH; return false; }\n", to: "" } },
  { id: "composer-drag-pans-page", refs: ["M-4055"], what: "A long draft could not be scrolled: a swipe in the box moved the whole page (iOS's pan with the keyboard up), so earlier lines stayed out of reach.",
    tests: { [T4055]: ["at the draft's start a drag toward it, at its end a drag toward it, and a box that does not overflow: cancelled (the page never pans)"] },
    smokes: [],
    revert: { file: COMPOSER, from: "if (room <= 1 || (dy > 0 && el.scrollTop <= 0) || (dy < 0 && el.scrollTop >= room - 1)) e.preventDefault();", to: "void room;" } },
  { id: "drawer-filter-above-keyboard", refs: ["M-4870"], what: "iPhone mobile drawer: focusing the bottom filter floated the row over a safe-area gap where list rows bled underneath sticky .v-filter, and kept .side-foot below it.",
    tests: { [T4870]: ["kb-open drops safe-area padding and hides .side-foot so .v-filter docks flush above the keyboard",
      "short-view (<= 500 px) drops scroll-container safe-area padding so sticky .v-filter never lets rows bleed below it, and keeps it bottom-docked via flex: 1 0 auto"] },
    smokes: [],
    revert: { file: "src/ui/shared/app.css", from: ".kb-open .sidebar.fleet-side { bottom: auto; height: var(--view-h, 100dvh); padding-bottom: 0; }\n  .kb-open .sidebar.fleet-side .side-foot { display: none; }", to: ".kb-open .sidebar.fleet-side { bottom: auto; height: var(--view-h, 100dvh); }" } },
  { id: "drawer-half-height", refs: ["M-5645"], what: "Home-screen app: the drawer opened from a chat with the keyboard up stood at the keyboard's height, its last row missing and black below, for half a second, then jumped.",
    tests: { "tests/phone-drawer-keyboard-m5645.test.ts": ["the box is left first, and the drawer has the whole height at once, not when iOS reports it"] },
    smokes: [{ file: "smoke-phone-drawer-keyboard-m5645.mts" }],
    revert: { file: "src/ui/shared/shell-core.js", from: "if (narrow() && !shellStore.get().drawer) leaveTextBox(); ", to: "" } },
  { id: "box-moves-page-stays", refs: ["M-5688"], what: "The page moved after the keyboard, not with it. With this browser's choice \"Only the input box moves\" the box starts with the focus and the page is never resized.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["lifted at the focus, before any reading of the view; the late reading corrects the box; the page never changes its size"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: SHELL, from: "const shellH = still ? tallest : fitH;", to: "const shellH = fitH;" } },
  { id: "reply-box-behind-keyboard", refs: ["M-5877"], what: "\"The chat moves with the keyboard\": after Reply, the box's lower part stayed behind the keyboard. Its own place was read once, while the phone was scrolling the page to it; now it is read again whenever the box stands still.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["its place read wrong, for whatever reason: read again once the box has stopped, and put right"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "    else if (!runs.length && !frame) own = place();\n", to: "" } },
  { id: "padding-tap-native-pan", refs: ["M-5923"], what: "Tapping the composer padding around the 1-line textarea called focus() without preventScroll, letting iOS natively pan the page in box and chat modes.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: tapping composer padding calls preventScroll in box and chat, never in push or native"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/composer-focus.js", from: "field.focus(liftOf(field) ? { preventScroll: true } : undefined);", to: "field.focus();" } },
  { id: "pressed-padding-pan", refs: ["M-5923"], what: "pressed() only intercepted mousedown directly on the textarea, letting taps on surrounding composer padding fall through to a late focus pan.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: pressed() takes a touch press on composer padding in box and chat (preventScroll), leaving controls and push/native alone"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: SHELL, from: "const field = pressField(e?.target);", to: "const field = e?.target;" } },
  { id: "unpan-mid-pan", refs: ["M-5923"], what: "Calling window.scrollTo(0, 0) while iOS was actively panning collided with UIKit's pan animation, dropping the header to mid-screen over a black band.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: box and chat never call scrollTo(0, 0) while iOS is actively panning; push still unpans at once and native never while typing"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: SHELL, from: "else if (kbMoveStore.get().mode !== \"native\") settlePan(top, !typingNow || tallest - Math.round(viewHeight(typingNow)) > KEYBOARD_MIN_PX);", to: "else if (kbMoveStore.get().mode !== \"native\") unpan(top);" } },
  { id: "tall-jitter-snaps-rise", refs: ["M-5923"], what: "A >1 px tall-height jitter mid-rise called stop() and returned early when want === px, snapping the box and chat with no spring animation.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: a tall-height jitter mid-rise when lift is unchanged resumes the spring instead of snapping"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "if (want === px) { if (stopped && rising()) rise(); if (!eye) refit(); return; }", to: "if (want === px) { if (!eye) refit(); return; }" } },
  { id: "close-pinned-starttime", refs: ["M-5923"], what: "Pinning close animation startTime to pre-paint document.timeline.currentTime turned any commit stall into a 200–350 px single-frame teleport.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: closing does not pin startTime before paint and matches iOS dismiss duration (CLOSE_MS)"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "const start = since ? (began != null ? began : typeof line === \"number\" ? line - gone : null) : null;", to: "const start = since && began != null ? began : typeof line === \"number\" ? line - gone : null;" } },
  { id: "close-duration-match", refs: ["M-5923"], what: "Closing ran for the 350 ms opening spring instead of matching iOS's ~167 ms dismiss, trailing 150–200 ms after the keyboard had gone.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: closing does not pin startTime before paint and matches iOS dismiss duration (CLOSE_MS)"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "if (now || !moved) stop(); else slide(ways, { duration: CLOSE_MS });", to: "if (now || !moved) stop(); else slide(ways, { duration: SPRING_MS });" } },
  { id: "close-tapqueue-delay", refs: ["M-5923"], what: "Tapping non-interactive space to dismiss the keyboard waited in tapQueue until click + setTimeout, blocking early viewport-driven dismissal.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: tapping non-interactive chat space dismisses immediately in chat and box; controls still wait for click; push keeps tapQueue"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: SHELL, from: "const hold = e?.type === \"focusout\" ? holdsTap(e.target) : tapQueue.length > 0 || holdsTap(e?.relatedTarget);", to: "const hold = true;" } },
  { id: "close-start-alignment", refs: ["M-5923"], what: "Starting drop() immediately on focusout while a touch tap was still in flight ran 35–45 ms ahead of iOS's keyboard dismiss, diving the box behind the keyboard.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: drop() aligns start to visualViewport resize/scroll or tap release (no fixed delay) and cancels on refocus"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: SHELL, from: "else if (still && left && !dropped && tapAt && now() - tapAt < TAP_MS && tallest - Math.round(viewHeight(false)) > KEYBOARD_MIN_PX) {", to: "else if (false) {" } },
  { id: "close-gentle-curve", refs: ["M-5923"], what: "Compressing the steep opening spring way() into 200 ms dropped 60%+ of the distance in the first quarter and tucked the composer box behind the falling keyboard.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923: closeWay uses a gentle S-curve matching iOS dismiss (no dive behind keyboard, chat stays locked to box)"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "const ways = all(closeWay(px, px), closeWay(chat, px)), moved = px > 0;", to: "const ways = all(way(px, px, false), way(chat, px, false)), moved = px > 0;" } },
  { id: "follow-memoized-writes", refs: ["M-5923"], what: "The 800 ms follow() rAF loop unconditionally rewrote shell height, --view-h, and data-kb-* attributes on every frame, causing per-frame style invalidations.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923 PR 2: follow() ticks do not rewrite unchanged shell or host styles; push still updates when height changes"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: SHELL, from: "if (!sameEl || appliedH !== shellH) {", to: "if (true) {" } },
  { id: "raise-read-before-write", refs: ["M-5923"], what: "raise() interleaved DOM writes with getBoundingClientRect() reads and called refit() on every follow() tick even when ResizeObserver was already watching.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923 PR 2: raise() batches all layout reads before DOM writes and skips per-tick refit() when ResizeObserver watches"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "if (!eye) refit();", to: "refit();" } },
  { id: "steady-kb-layers", refs: ["M-5923"], what: "Without steady data-kb-move layer hints, WebKit promoted .dock/.scroller/.composer-box cold and toggled .chat-main overflow: clip on every keyboard open/close.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923 PR 2: steady data-kb-move root attribute and CSS layer rules for box and chat, absent for push and native"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "if (mode === \"box\" || mode === \"chat\") root.setAttribute(\"data-kb-move\", mode);", to: "if (false) root.setAttribute(\"data-kb-move\", mode);" } },
  { id: "no-first-frame-flash", refs: ["M-5923"], what: "Deferring fill:backwards WAAPI attachment to requestAnimationFrame without holding translateY(0px) left a 1-frame window where --kb-lift jumped the box ahead of the keyboard.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923 PR 2: opening holds resting transform via data-kb-wait until rAF attaches WAAPI (no 1-frame --kb-lift flash)"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "    if (soon) { for (const [el] of ways) { el.setAttribute(\"data-kb-wait\", \"\"); waits.push(el); } frame = requestAnimationFrame(go); } else go();", to: "    if (soon) frame = requestAnimationFrame(go); else go();" } },
  { id: "dense-motion-keyframes", refs: ["M-5923"], what: "24 keyframes over 350 ms (14.6 ms/step) was coarser than 120 Hz ProMotion's 8.33 ms frame interval; 60 steps (61 keyframes) keeps every step sub-frame.",
    tests: { "tests/phone-keyboard-move-m5688.test.ts": ["M-5923 PR 2: way() defaults to 60 steps (61 keyframes, finer than 120 Hz frames)"] },
    smokes: [{ file: "smoke-phone-keyboard-move-m5688.mts" }],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "WAY_STEPS = 60;", to: "WAY_STEPS = 24;" } },
  { id: "composer-selection-on-sse-rerender", refs: ["M-5944"], what: "Fleet chat Composer read box.selectionStart on every appStore SSE re-render before checking bindings.composing, making iOS drop the 注音 candidate row.",
    tests: { [T5944]: ["SSE re-render, 1 s working tick and fitPhoneLine observers mid-composition touch nothing and flush after compositionend"] },
    smokes: [],
    revert: { file: "src/ui/panel-chat.js", from: "const caret = bindings.composing ? value.length : refCaret.current !== null ? refCaret.current : box && typeof box.selectionStart === \"number\" ? box.selectionStart : value.length;", to: "const caret = refCaret.current !== null ? refCaret.current : box && typeof box.selectionStart === \"number\" ? box.selectionStart : value.length;" } },
  { id: "meta-line-reflow-while-composing", refs: ["M-5944"], what: "ChatMetaLine ran its 1 s elapsed tick and fitPhoneLine's 6× getBoundingClientRect() + [data-gone] mutations inside .dock while an IME composed.",
    tests: { [T5944]: ["SSE re-render, 1 s working tick and fitPhoneLine observers mid-composition touch nothing and flush after compositionend"] },
    smokes: [],
    revert: { file: "src/ui/panel-chat.js", from: "      if (bindings?.composing) { deferred = true; return; }\n      deferred = false;\n      fitPhoneLine(line);", to: "      fitPhoneLine(line);" } },
  { id: "implicit-composing-value-overwrite", refs: ["M-5944"], what: "A composing input without compositionstart returned without latching composing.current, letting the next SSE re-render overwrite textarea.value with the stale draft.",
    tests: { [T5944]: ["Hole A: composing input without compositionstart latches composing so SSE re-renders never overwrite value or read selection"] },
    smokes: [],
    revert: { file: COMPOSER, from: "    } else if (!composing.current && composingInput(e)) {\n      implicit.current = true; composing.current = true;\n    }\n", to: "    }\n" } },
  { id: "hub-compositionstart-selection-read", refs: ["M-5944"], what: "Hub RoomComposer read el.selectionStart/selectionEnd synchronously inside compositionstart.",
    tests: { [T5944]: ["compositionstart uses prior caret instead of querying selectionStart/selectionEnd"] },
    smokes: [],
    revert: { file: "src/ui/hub-room-composer.js", from: "compositionstart: () => { cut = false; implicit = false; edit.current.composing = true; edit.current.ime = edit.current.input || edit.current.key || lastCaret || { start: el.value.length, end: el.value.length }; },", to: "compositionstart: () => { cut = false; implicit = false; edit.current.composing = true; edit.current.ime = at(); }," } },
  { id: "padding-tap-refocus-composing", refs: ["M-5944"], what: "focusComposerPadding cleared document selection and called focus() even when the textarea was already focused (cancelling active iOS composition).",
    tests: { [T5944]: ["focusComposerPadding skips removeAllRanges() and focus() when the textarea is already focused"] },
    smokes: [],
    revert: { file: "src/ui/shared/composer-focus.js", from: "  if (field.ownerDocument?.activeElement === field) return;\n", to: "" } },
  { id: "lift-composing-guards", refs: ["M-5944"], what: "createLift raise()/refit()/mine.onfinish mutated --view-h, --kb-lift and WAAPI transforms while composing in box/chat modes.",
    tests: { [T5944]: ["createLift skips raise(), refit() and mine.onfinish while composing, then flushes deferred refit on compositionend"] },
    smokes: [],
    revert: { file: "src/ui/shared/keyboard-move.js", from: "    if (!first && isComposing()) { deferredRefit = true; return; }\n", to: "" } },
  { id: "settle-pan-composing-guard", refs: ["M-5944"], what: "settlePan and pressed() ran window.scrollTo(0, 0) and blur/focus while an IME was composing in box/chat modes.",
    tests: { [T5944]: ["app-shell settlePan and pressed skip while composing in chat mode, and settlePan runs after compositionend"] },
    smokes: [],
    revert: { file: SHELL, from: "const isComposingNow = () => !!composing && composing.isConnected !== false && document.activeElement === composing;", to: "const isComposingNow = () => false;" } },
  { id: "push-ime-open-and-unpan-guard", refs: ["M-5944"], what: "In push mode, unpan called scrollTo(0, 0) while composing and a transient full-height reading during active compositionupdate dropped .kb-open.",
    tests: { [T5944]: ["push mode: unpan skips scrollTo while composing, and active compositionupdate keeps imeOpen from dropping .kb-open"] },
    smokes: [],
    revert: { file: SHELL, from: "if (composing) { composingAt = now(); roomSince = 0; }", to: "if (false) { composingAt = now(); roomSince = 0; }" } },
  { id: "holds-tap-composer-padding", refs: ["M-5944"], what: "holdsTap skipped [data-composer-focus] padding taps in box/chat modes, dropping lift before click could refocus the textarea.",
    tests: { [T5944]: ["holdsTap keeps [data-composer-focus] padding taps in tapQueue so a grazed padding tap does not drop lift before click"] },
    smokes: [],
    revert: { file: SHELL, from: "      const hit = tapOn?.closest?.(CLICK_CONTROL) || (tapOn?.matches?.(\"[data-composer-focus]\") ? tapOn : null);", to: "      const hit = tapOn?.closest?.(CLICK_CONTROL);" } },
  { id: "hub-back-keeps-old-composition", refs: ["S-1616", "M-5152"], what: "The Hub's page kept the keyboard's height and an open composition from before the app was left: the Fleet page's way back (M-5152) was never given to the Hub's shell.",
    tests: { [T3111]: [
      "the Hub: the field lost while away with no focusout, the view unchanged: pageshow gives the screen back",
      "the Hub: a composition open when the app was left, never ended: back with the box focused, the whole screen",
    ] },
    smokes: [],
    revert: { file: HUBSHELL, from: "      if (!visible()) return;\n", to: "      return;\n" } },
  { id: "hub-unpan-composing-guard", refs: ["S-1616", "M-5944"], what: "The Hub's shell called window.scrollTo(0, 0) while an IME was composing (the Fleet's stopped in M-5944).",
    tests: { [T3111]: ["the Hub: a pan right after the focus, composing (compositionstart to its end): no scroll until the end"] },
    smokes: [],
    revert: { file: HUBSHELL, from: "if (isComposingNow()) { if (top > 0) deferredFit = true; return; } ", to: "" } },
  { id: "hub-implicit-composition", refs: ["S-1616", "M-5944"], what: "The Hub's shell didn't see a composition iOS went on with after an app switch, with no new compositionstart, and scrolled the page in the middle of it.",
    tests: { [T3111]: ["the Hub: back in the app and composing again: a pan mid-composition is undone only once the IME is done"] },
    smokes: [],
    revert: { file: HUBSHELL, from: "{ composing = e.target; implicitComposing = true; }", to: "{ /* not seen */ }" } },
  { id: "hub-left-with-box-focused", refs: ["S-1616"], what: "Hub home-screen app, 注音: left for another app with its message box focused, it came back with no candidates above the keyboard, in any chat, until it was closed and opened again.",
    tests: { [T3111]: ["the Hub, a home-screen app: left with the box focused, its keyboard up: the box is let go and its text stays", "the Hub, a home-screen app: left with the box focused, no keyboard raised: the box is let go and its text stays", "the Hub, a home-screen app: focused again before it came back: let go on the way back", "the Hub, a home-screen app: back while the other app's keyboard is still up: no keyboard of its own, and the next tap starts afresh"] },
    smokes: [],
    revert: { file: HUBSHELL, from: "if (affected() && isTextEntry(el) && !el.hasAttribute?.(\"data-saves-on-blur\")) el.blur?.();", to: "" } },
  { id: "fleet-left-with-box-focused", refs: ["S-1616"], what: "The Fleet's home-screen app: as hub-left-with-box-focused, with the two apps the other way round.",
    tests: { [T3111]: ["the Fleet, a home-screen app: left with the box focused, its keyboard up: the box is let go and its text stays", "the Fleet, a home-screen app: left with the box focused, no keyboard raised: the box is let go and its text stays", "the Fleet, a home-screen app: back while the other app's keyboard is still up: no keyboard of its own, and the next tap starts afresh"] },
    smokes: [{ file: "smoke-phone-kb-gap-back-m5152.mts" }],
    revert: { file: SHELL, from: "if (affected() && isTextEntry(el) && !el.hasAttribute?.(\"data-saves-on-blur\")) el.blur?.();", to: "" } },
];

/** The smokes, with the loopback port each boots on in the suite's run (one each). */
export const SMOKES = [
  { file: "smoke-ime-composition.mts", hp: 48848 },
  { file: "smoke-phone-kb-steady.mts", hp: 19661 },
  { file: "smoke-phone-ime-keyboard-m3244.mts", hp: 19671 },
  { file: "smoke-phone-typing-steady-m3265.mts", hp: 19681 },
  { file: "smoke-phone-keyboard-motion-m3327.mts", hp: 49127 },
  { file: "smoke-phone-kb-gap-back-m5152.mts", hp: 19715 },
  { file: "smoke-phone-drawer-keyboard-m5645.mts", hp: 19737 },
  { file: "smoke-phone-keyboard-move-m5688.mts", hp: 19741 },
];

/** Problems with the manifest against the tree at `root` (empty: fine). */
export function check(root = process.cwd()) {
  const errors = [], read = (f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : null);
  const ids = new Set();
  for (const c of CASES) {
    if (ids.has(c.id)) errors.push(`${c.id}: two cases with this id`);
    ids.add(c.id);
    if (!c.refs?.length) errors.push(`${c.id}: no card or PR`);
    for (const [file, titles] of Object.entries(c.tests)) {
      const text = read(file);
      if (text == null) { errors.push(`${c.id}: ${file} is missing`); continue; }
      for (const t of titles) if (!text.includes(JSON.stringify(t).slice(1, -1)) && !text.includes(t)) errors.push(`${c.id}: no test "${t}" in ${file}`);
    }
    for (const s of c.smokes) if (!SMOKES.some((k) => k.file === s.file)) errors.push(`${c.id}: smoke ${s.file} is not in SMOKES`);
    const src = read(c.revert.file);
    if (src == null) errors.push(`${c.id}: ${c.revert.file} is missing`);
    else {
      const n = src.split(c.revert.from).length - 1;
      if (n !== 1) errors.push(`${c.id}: its revert's text is found ${n} times in ${c.revert.file} (must be once): the fix moved — update the revert to undo it in the code as it is now`);
    }
  }
  for (const s of SMOKES) if (!existsSync(join(root, "scripts/manual/smoke", s.file))) errors.push(`smoke ${s.file} is missing`);
  if (new Set(SMOKES.map((s) => s.hp)).size !== SMOKES.length) errors.push("two smokes on one port");
  return errors;
}

export function touches(files) { return files.some((f) => KEYBOARD_PATHS.some((re) => re.test(f))); }

// KEYBOARD_SUITE_VITEST: another runner in vitest's place (tests/keyboard-suite-m3357.test.ts: one that waits to be stopped).
const VITEST = [process.env.KEYBOARD_SUITE_VITEST || "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2"];
/** The vitest run in progress (for a stop to end it with the rest). */
let running = null;
/** Run vitest on `files`; per test title, its status ("passed", "failed", "skipped" …); null when vitest gave no report. */
async function vitest(root, files) {
  const dir = mkdtempSync(join(tmpdir(), "kb-suite-")), out = join(dir, "report.json");
  try {
    running = spawn(process.execPath, [...VITEST, "--reporter=json", `--outputFile=${out}`, ...files], { cwd: root, stdio: ["ignore", "ignore", "inherit"], env: process.env });
    await new Promise((done) => { running.on("close", done); running.on("error", done); });
    running = null;
    if (!existsSync(out)) return null;
    const report = JSON.parse(readFileSync(out, "utf8")), seen = new Map();
    for (const f of report.testResults ?? []) for (const a of f.assertionResults ?? []) {
      const key = `${f.name.slice(f.name.indexOf("tests/"))}\u0000${a.title}`;
      if (!seen.has(key) || a.status === "failed") seen.set(key, a.status);
    }
    return seen;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const statusOf = (seen, file, title) => seen?.get(`${file}\u0000${title}`);

export async function runUnit(root = process.cwd()) {
  const files = [...new Set(CASES.flatMap((c) => Object.keys(c.tests)))];
  const seen = await vitest(root, files), bad = [];
  if (!seen) return ["vitest gave no report"];
  for (const c of CASES) for (const [f, titles] of Object.entries(c.tests)) for (const t of titles) {
    const s = statusOf(seen, f, t);
    if (s !== "passed") bad.push(`${c.id}: "${t}" (${f}) ${s ?? "did not run"}`);
  }
  return bad;
}

/**
 * Each case's fix undone alone, its tests run. The source file is written in place and always put back: after the run,
 * on an error, and on Ctrl+C or a SIGTERM (#4210 review: a stop must never leave a fix undone in someone's checkout) —
 * the run in progress is stopped, the file put back, and the exit is 130 / 143.
 */
export async function runReverts(root = process.cwd(), only = [], shard = null) {
  const cases = CASES.filter((k) => !only.length || only.includes(k.id));
  const mine = shard ? shardOf(cases, shard) : cases, bad = [];
  // A typo in an id, or more shards than cases: say so instead of passing with nothing run.
  if (!mine.length) return [`no case to run (${shard ? `shard ${shard}` : only.join(", ")})`];
  let restore = null;
  const stop = (signal) => {
    try { running?.kill(signal); } catch { /* already gone */ }
    if (restore) { restore(); restore = null; }
    console.error(`keyboard suite: stopped (${signal}); every source file is as it was`);
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  try {
    for (const c of mine) {
      const path = join(root, c.revert.file), before = readFileSync(path, "utf8");
      if (before.split(c.revert.from).length !== 2) { bad.push(`${c.id}: its revert does not apply (see --list / the manifest test)`); continue; }
      let seen;
      const from = performance.now();
      restore = () => writeFileSync(path, before);
      try { writeFileSync(path, before.replace(c.revert.from, () => c.revert.to)); seen = await vitest(root, Object.keys(c.tests)); }
      finally { if (restore) { restore(); restore = null; } }
      const failed = Object.entries(c.tests).flatMap(([f, ts]) => ts.filter((t) => statusOf(seen, f, t) === "failed"));
      console.log(`${failed.length ? "red  " : "GREEN"} ${c.id} (${c.refs.join(", ")}): ${failed.length} of its tests failed with the fix undone, ${Math.round((performance.now() - from) / 1000)} s`);
      if (!failed.length) bad.push(`${c.id}: its fix undone, none of its tests failed — the suite no longer pins it`);
    }
  } finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); }
  return bad;
}

export function runSmokes(root = process.cwd(), only = []) {
  const bad = [];
  for (const s of SMOKES.filter((k) => !only.length || only.includes(k.file))) {
    console.log(`::group::${s.file} (${process.env.PW_ENGINE || "chromium"}, HP ${s.hp})`);
    const r = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", join("scripts/manual/smoke", s.file)], { cwd: root, stdio: "inherit", env: { ...process.env, HP: String(s.hp) } });
    console.log("::endgroup::");
    if (r.status !== 0) bad.push(`${s.file} failed (exit ${r.status ?? r.signal})`);
  }
  return bad;
}

function changedFiles() {
  const base = process.env.BASE_SHA, head = process.env.HEAD_SHA;
  if (process.env.EVENT_NAME && process.env.EVENT_NAME !== "pull_request") return null;
  if (!base || !head) return null;
  const r = spawnSync("git", ["diff", "--name-only", `${base}...${head}`], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const files = r.stdout.split("\n").filter(Boolean);
  return files.length ? files : null;
}

async function main(argv) {
  const [mode, ...rest] = argv, root = process.cwd();
  const fail = (list) => { for (const e of list) console.error(`::error title=keyboard suite::${e}`); return list.length ? 1 : 0; };
  if (mode === "--list") {
    for (const c of CASES) {
      console.log(`${c.id}  [${c.refs.join(", ")}]  ${c.what}`);
      for (const [f, ts] of Object.entries(c.tests)) for (const t of ts) console.log(`    unit   ${f}: ${t}`);
      for (const s of c.smokes) console.log(`    smoke  ${s.file}${s.cases ? ` (${s.cases.join(", ")})` : ""}`);
      console.log(`    revert ${c.revert.file}`);
    }
    return fail(check(root));
  }
  if (mode === "--touches") {
    const files = rest.length ? rest : changedFiles();
    const run = files == null ? true : touches(files);
    console.log(String(run));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
    return 0;
  }
  const errors = check(root);
  if (errors.length) return fail(errors);
  if (mode === "--unit") return fail(await runUnit(root));
  if (mode === "--reverts") {
    if (rest[0] !== "--shard") return fail(await runReverts(root, rest));
    if (rest.length !== 2) { console.error("--shard takes one k/n, and no ids"); return 2; }
    try { shardOf(CASES, rest[1]); } catch (err) { console.error(err.message); return 2; }
    return fail(await runReverts(root, [], rest[1]));
  }
  if (mode === "--smokes") return fail(runSmokes(root, rest));
  console.error("usage: keyboard-suite.mjs --list | --touches [files…] | --unit | --reverts [ids… | --shard k/n] | --smokes [files…]");
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main(process.argv.slice(2));
