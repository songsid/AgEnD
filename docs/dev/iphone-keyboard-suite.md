# iPhone keyboard regression suite (M-3357)

Several betas in a row fixed one iPhone keyboard bug and brought another back. The suite collects every past case in one place. Each case is pinned by unit tests on the real Shell and composer, and shown in the real app by WebKit smokes. Each case also carries a **revert**: its fix undone in today's code, which must turn its own tests red. If a revert stays green, the suite no longer protects that case.

The manifest is `scripts/ci/keyboard-suite.mjs` (`CASES`), and it is the source of truth. This page is the human view.

The reverts are synthetic: each one undoes the fix in the code as it is today. They are not the code from before the fix. Some lines never existed on the dev branch; for example, `tallest = window.innerHeight || 0` stands in for #2478's old innerHeight test. What a revert must do is take away the mechanism its case depends on, so that the case's tests show they would notice it going.

## When it runs

- **Every PR.** `tests/keyboard-suite-m3357.test.ts` runs in the unit shards. It checks that each listed test title is still in its file and each smoke exists. It also checks that each revert's text appears exactly once in its file. If a refactor moves a fix, update that case's revert so it undoes the fix in the code as it now stands.
- **A change to the keyboard's code** (`KEYBOARD_PATHS`), or to the suite itself, runs CI's `keyboard-suite` job, which `build` requires. The keyboard's code is the shell's keyboard fit (`app-shell.js`), `app.css`, `app.html`'s viewport, the Fleet and Hub composers, and the document listeners that read the box (`text-undo.js`, `chat-quote.js`). The job runs four parts in parallel: one for the tests and the smokes, and three that share the reverts (`--reverts --shard 1/3` and so on). `build` needs all four. Together they run:
  1. `--unit`: every case's tests pass (each one found and run, never skipped);
  2. `--reverts`: each fix undone, one at a time, turns at least one of its own tests red. This is by far the slowest check, up to a minute and a half for one case, so CI splits it. Every third case goes to the same part; there is no list to keep up to date. The log shows the seconds of each case;
  3. `--smokes`: the keyboard smokes in WebKit (Safari's engine), from the digest-pinned Playwright image.
- A push, a tag or a manual run has no diff to judge, so the job runs everything (fail closed).
- **When a part of the reverts gets near 15 minutes**, add another one: in `ci.yml`, change the parts to `reverts 1/4` … `reverts 4/4`. A test checks that the parts together run every case once.
- The smokes run in the image's node (24) on the node_modules the runner installed with node 22. This works because no native module is on the smokes' path. If one ever is, for example the fixture opening SQLite, run `npm rebuild` in the image or match the runner's node to the image's.

Locally:

```sh
node scripts/ci/keyboard-suite.mjs --list            # the cases, their tests, smokes and reverts
node scripts/ci/keyboard-suite.mjs --unit
node scripts/ci/keyboard-suite.mjs --reverts [id… | --shard k/n]   # rewrites one source file at a time and always puts it back, also on Ctrl+C / SIGTERM (not on SIGKILL): run it in a worktree
# The WebKit smokes, as CI runs them (node_modules from `npm ci` on the host):
docker run --rm --init --ipc=host --memory 3g --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:$PWD" -w "$PWD" \
  -e PW_ENGINE=webkit -e PW_DIR="$PWD" -e REPO="$PWD" -e OUT=/tmp/kb \
  mcr.microsoft.com/playwright:v1.64.0-noble node scripts/ci/keyboard-suite.mjs --smokes
```

`smoke-phone-keyboard-move-m5688` also measures, on every frame, how far the lifted box is from the keyboard's edge while both move. A shared CI runner draws its frames unevenly, so CI allows 120 px there. It checks closely what doesn't depend on speed: where everything ends, that the page keeps its size, and that no message moves or is hidden. Before you push a change to the movement, run this smoke yourself with `KB_TIGHT=1`, which allows 20 px. Neither run says how it looks on a real iPhone.

## The cases

| Case | Card / PR | What the person saw |
|---|---|---|
| `tabs-over-keyboard` | #2478 | With the keyboard up, the bottom tabs and the line under the composer sat between the box and the keyboard. |
| `candidate-bar-flips-tabs` | #2517 | An IME's candidate bar crossing the keyboard threshold took the tabs out and back on every key, and after a pause. |
| `composition-without-end` | #2517 | A composition with no `compositionend` (the field left or removed) froze the keyboard state. |
| `composer-ime-ownership` | #2517 | Mid-composition the page wrote the box (its value, its height), so iOS redrew the candidate bar on every key. |
| `composition-after-blur` | M-5877 | Home-screen app, 注音, the agent working: the candidate bar vanished and the text stayed as bopomofo. The box had lost the focus for a moment mid-composition, and the next redraw wrote the older draft over the text. |
| `band-under-composer` | M-3111 #3900 | A black band between the composer and the keyboard; the box snapped on the way down. |
| `realign-per-key` | #4011 (beta.4) | One reading per key said "no keyboard", so the page re-aligned on every key. |
| `shell-steady-per-key` | M-3206 #4026 | The shell followed every per-key reading (suggestion bar, a few px of pan): the box moved on every key. |
| `composer-height-per-key` | M-3206 #4026 | The box collapsed and re-measured its height on every key. |
| `box-under-candidate-bar` | M-3244 #4057 | Mid-composition the view got shorter and the shell didn't follow: the box sat under the keyboard. |
| `zhuyin-per-character` | M-3265 #4089 | 注音: every character moved the box twice (up for its bar, down after it was chosen). |
| `zhuyin-per-key-nudge` | M-3265 #4089 | 注音: each key while the candidates showed nudged the view a few px, and the shell followed each nudge. |
| `open-header-drop` | M-3327 #4171 | Opening: the header dropped to mid-screen over a black band, then snapped back. |
| `close-midair` | M-3327 #4171 | Closing: the box hung mid-air over a band for ~350 ms, then dropped in one frame. |
| `tap-focused-box` | M-3327 #4171 | A tap on a box that already had the focus: iOS's keyboard-sized pan was held instead of undone. |
| `focus-to-another-field` | M-3327 #4171 | Moving from the box to another text field counted as the keyboard going away. |
| `selection-reads-composing` | M-3356 #4208 | 注音 flickered iOS's candidate bar: the undo history read the box's selection on every composition key. |
| `quote-reads-composing` | M-3356 #4208 | The same, from the Quote pill's selection check. |
| `standalone-turn-unreported` | M-4054 | Home-screen app only: after turning to landscape and back, iOS reported no keyboard (no resize, no pan), so the composer sat under the keyboard while it was up. |
| `gap-outlives-keyboard` | M-5152 | Home-screen app: a keyboard's height of blank under the composer with no keyboard open (seen in the app switcher). On the way back iOS shows no keyboard and the view may report nothing new, so a stand-in or keyboard state from before stayed. Now every return re-measures from scratch. |
| `gap-after-dropped-composition` | M-5877 | Home-screen app, 注音: the chat ended mid-screen, blank where the keyboard was. A composition with no `compositionend`, its box still focused, kept the shell at the keyboard's height after the keyboard had gone. |
| `composer-drag-pans-page` | M-4055 | A long draft could not be scrolled: a swipe in the box moved the whole page instead, so earlier lines were out of reach. |
| `drawer-filter-above-keyboard` | M-4870 | Mobile drawer: focusing the agent filter floated the filter row over a safe-area gap where list rows bled below it, with the account footer still underneath. |
| `drawer-half-height` | M-5645 | Home-screen app: opened from a chat with the keyboard up, the drawer stood at the keyboard's height for half a second, its last row missing and black below, then jumped to the whole screen. |
| `box-moves-page-stays` | M-5688 (a trial, off by default) | The page moved after the keyboard, not with it. With "Only the input box moves" or "The chat moves with the keyboard" the box follows the keyboard's measured movement and the page is never resized. |
| `reply-box-behind-keyboard` | M-5877 | With "The chat moves with the keyboard", the lower part of the message box stayed behind the keyboard after Reply. The box's own place was read once, while the phone was scrolling the page to it. |
| `padding-tap-native-pan` | M-5923 | Tapping the composer padding around the 1-line box focused without `preventScroll`, letting iOS natively pan the page in "Only the input box moves" and "The chat moves with the keyboard". |
| `pressed-padding-pan` | M-5923 | Touch presses on the composer padding missed `pressed()`, letting iOS start its native page pan before the box lifted. |
| `unpan-mid-pan` | M-5923 | Calling `window.scrollTo(0, 0)` while iOS was mid-pan collided with UIKit's pan animation, dropping the chat header to mid-screen over a black band. |
| `tall-jitter-snaps-rise` | M-5923 | A small height jitter mid-rise stopped the animation and returned early when the lift was unchanged, snapping the box and chat without animating. |
| `close-pinned-starttime` | M-5923 | Pinning the close animation's `startTime` before paint turned any commit stall into a single-frame teleport on dismiss. |
| `close-duration-match` | M-5923 | Closing ran for the full 350 ms opening spring instead of matching iOS's ~167 ms keyboard dismiss, leaving the box gliding down after the keyboard had gone. |
| `close-tapqueue-delay` | M-5923 | Tapping non-interactive chat space to dismiss the keyboard waited in `tapQueue` until `click`, blocking viewport-driven dismissal while interactive controls still wait for `click`. |
| `close-start-alignment` | M-5923 | Starting `drop()` on `focusout` while a touch tap was still in flight ran ahead of iOS's keyboard dismiss and tucked the box behind the keyboard; aligning to the first `visualViewport` movement or tap release keeps it above the keyboard. |
| `close-gentle-curve` | M-5923 | Running the steep opening spring `way()` over 200 ms dropped over half the distance in the first quarter and slipped behind the falling keyboard; `closeWay()` uses a smooth S-curve over `CLOSE_MS` (170 ms). |
| `follow-memoized-writes` | M-5923 | The 800 ms `follow()` loop rewrote shell height, `--view-h`, and `data-kb-*` attributes on every frame even when unchanged, dirtying styles per tick. |
| `raise-read-before-write` | M-5923 | `raise()` interleaved DOM writes with `getBoundingClientRect()` reads and polled `refit()` on every `follow()` tick even while `ResizeObserver` was already watching. |
| `steady-kb-layers` | M-5923 | Without steady `data-kb-move` layer hints on phones, WebKit promoted `.dock`/`.scroller`/`.composer-box` cold and toggled `.chat-main` `overflow: clip` mid-tap. |
| `no-first-frame-flash` | M-5923 | Deferring `fill: "backwards"` animation attachment to `requestAnimationFrame` without holding `translateY(0px)` via `data-kb-wait` left a 1-frame window where `--kb-lift` flashed the box ahead of the keyboard. |
| `dense-motion-keyframes` | M-5923 | 24 keyframes over 350 ms (14.6 ms/step) was coarser than a 120 Hz display's 8.33 ms frame; 60 steps keeps every segment sub-frame. |
| `composer-selection-on-sse-rerender` | M-5944 | Fleet chat `Composer` read `box.selectionStart` on every `appStore` SSE re-render before checking `bindings.composing`, making iOS drop the 注音 candidate row. |
| `meta-line-reflow-while-composing` | M-5944 | `ChatMetaLine` ran its 1 s elapsed tick and `fitPhoneLine` reflows/`[data-gone]` mutations inside `.dock` while composing; both now defer until `compositionend`. |
| `implicit-composing-value-overwrite` | M-5944 | Composing `input` without `compositionstart` (and Backspace after a brief blur `cut`) left `composing.current` false, letting the next SSE re-render overwrite `textarea.value`. |
| `hub-compositionstart-selection-read` | M-5944 | Hub `RoomComposer` read `selectionStart`/`selectionEnd` synchronously inside `compositionstart`; it now reuses the caret captured before composition. |
| `padding-tap-refocus-composing` | M-5944 | `focusComposerPadding` cleared selection and called `focus()` even when the textarea was already focused, cancelling active iOS composition. |
| `lift-composing-guards` | M-5944 | `createLift` `raise()`, `refit()`, and `mine.onfinish` mutated `--view-h`/`--kb-lift` and WAAPI transforms while composing; they now defer until `compositionend`. |
| `settle-pan-composing-guard` | M-5944 | `settlePan` and `pressed()` ran `window.scrollTo(0, 0)` and `blur()`/`focus()` while an IME composed in `box`/`chat` modes. |
| `push-ime-open-and-unpan-guard` | M-5944 | In `push` mode, `unpan` called `window.scrollTo(0, 0)` while composing and a transient full-height viewport reading during active `compositionupdate` cleared composing and `.kb-open`. |
| `holds-tap-composer-padding` | M-5944 | `holdsTap` bypassed `tapQueue` for `[data-composer-focus]` composer padding taps in `box`/`chat` modes, dropping the lift before `click` could refocus. |
| `hub-back-keeps-old-composition` | S-1616, M-5152 | The Hub's page kept the keyboard's height and an open composition from before the app was left. The Fleet page had dropped both on the way back since M-5152; the Hub's shell had no such step. |
| `hub-unpan-composing-guard` | S-1616, M-5944 | The Hub's shell called `window.scrollTo(0, 0)` while an IME was composing. |
| `hub-implicit-composition` | S-1616, M-5944 | The Hub's shell didn't see a composition that iOS went on with after an app switch, with no new `compositionstart`, and scrolled the page in the middle of it. |
| `hub-left-with-box-focused` | S-1616 | Two home-screen apps, 注音: the Hub was left with its message box focused, and opened again while the other app's keyboard was up. It showed no candidates above the keyboard, in any chat, until it was closed and opened again. A focused text field is now let go as the app is left, unless it saves on losing the focus (`data-saves-on-blur`). Only a real iPhone can confirm that the candidates stay. |
| `fleet-left-with-box-focused` | S-1616 | The same in the Fleet, with the two apps the other way round. |

The smokes are `smoke-ime-composition`, `smoke-phone-kb-steady`, `smoke-phone-ime-keyboard-m3244`, `smoke-phone-typing-steady-m3265`, `smoke-phone-keyboard-motion-m3327`, `smoke-phone-kb-gap-back-m5152`, `smoke-phone-drawer-keyboard-m5645` and `smoke-phone-keyboard-move-m5688`. `--list` shows which cases each one covers.

#2478's own smoke (`smoke-2478-keyboard`) has been retired (M-3362). It measured the bottom tabs in an agent's chat, and M-3115 (#3911) removed the tabs from an agent's pages, so it failed on today's app for a reason that had nothing to do with the keyboard. The `tabs-over-keyboard` case is pinned by its unit tests in `tests/web-keyboard-2478.test.ts`, including the CSS rule that hides the tabs with the keyboard up. The box staying on the keyboard is shown in WebKit by `smoke-phone-kb-steady` and `smoke-phone-keyboard-motion-m3327`.

## What only a real iPhone or the iOS Simulator can see

No headless browser raises an on-screen keyboard or draws iOS's own interface. The smokes install a stand-in `visualViewport` that replays what recordings showed iOS doing, and they fire WebKit's composition events around real keys. The suite therefore pins the **page's** behaviour: what it writes, reads and moves, per key and per frame. It cannot see the following:

1. **iOS's candidate bar and predictive row, and their redraws.** M-3356's flicker was the bar blanking, not the page moving. The suite pins the cause (no selection read, no style write while composing), not the blanking itself.
2. **The keyboard's real animation and the order and timing of iOS's events.** That covers `resize`, `scroll`, the pan, `focusout`, and `compositionend` before or after the last `input`. The stand-in replays one recording's model (M-3327: both orders each way), and a new iOS version may change it.
3. **iOS's own pan** to show the focused box, how far it pans, and whether `scrollTo(0, 0)` ends it. The stand-in assumes Safari's behaviour as recorded.
4. **A tap on a box that already has the focus.** No focus event arrives; only the pan iOS chooses does.
5. **Real heights for each keyboard and input mode**: 注音, pinyin, kana, emoji, dictation, and a hardware keyboard's bar. The tests use representative numbers (a 44 px bar, a 120 px compact keyboard).
6. **Safe-area and home-indicator insets in WebKit.** There is no CDP inset override there; Chromium covers the inset in `smoke-phone-kb-steady`'s rest case.
7. **The installed home-screen app versus a Safari tab**, Safari's collapsing toolbars, rotating with the keyboard up, and iPad split or floating keyboards.
8. **Frame-level rendering**: a one-frame flash from compositing, rubber-band overscroll, ProMotion timing.

### The Simulator leg (planned)

Once Xcode is installed on the Mac, dev-claude2 will add a Simulator recording leg. In the iOS Simulator's Safari, and in the installed web app, it will record:
- the keyboard opening and closing;
- a tap on an already-focused box;
- steady English typing;
- 注音 typing with the candidate bar.

That covers items 1–5 and 7, frame by frame against the cases above. Item 8 and device-specific timing still need the user's iPhone after each beta.

## Adding a case

When a new keyboard bug is fixed:
1. Add a unit test on the real Shell or composer that fails on the base.
2. If the real app shows it, extend or add a WebKit smoke.
3. Add the case to `CASES` with its card or PR, the tests' titles, the smokes, and a revert that undoes the fix in today's code.
4. Run `--reverts <id>` and see it go red.
5. If the fix lives in a file not yet in `KEYBOARD_PATHS`, add the file there.
6. Add a row to the table above.
