# M-4002: who is on each login, in AI usage

These screenshots come from the real web app at the source commit recorded in `receipt.json`. It is the realistic fixture (`scripts/manual/smoke-fixture`), with real HTTP, sessions, status stream and DOM, inert agents and synthetic names.

## Setup

The usage rows come from fake providers, read through the real `providersForConfig` and `getUsageSnapshot`, so no vendor is called. Each agent's account is written in `fleet.yaml` the way Settings writes it (`backend_options.<cli>.credential_profile`). The agents and their accounts:

| Agent | Account |
| --- | --- |
| Web dev (running), Reviewer (paused) | Claude `team-a` |
| Planner | Claude `team-b` |
| General | Claude's default sign-in |
| Codex dev | Codex `alpha` |
| Grok scout | Grok |
| Fifteen agents with long names ("Customer escalations and refund requests reviewer 01" …): 9 running, 4 paused, 2 stopped, states out of name order | Codex `crowd` |
| Codex delta, gamma, kappa, omega, sigma, theta | one Codex login each (so `crowd` sits mid-list) |

The panel is in compact mode (one line per login). On a desktop it is the usage rail beside a chat. On a phone it opens from the agent's ⋯ sheet → Usage.

Reproduce with: `PW_DIR=<dir with node_modules/playwright-core> REPO=<checkout> OUT=<dir> FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/usage-row-agents-m4002/capture.mts`

## Frames

Each frame is named `<device>-<theme>-<language>-<state>.png`. There are 8 cases: desktop and phone, light and dark, en and zh-TW.

- **`closed`**: every login's row has the ⓘ, after its name (on Grok, after the plan's badge).
- **`open`**: the `team-a` row's bubble, opened by a hover on a desktop and a tap on a phone. The title reads "Running 1 / 2" (「執行中 1 / 共 2」), above Web dev (running) and then Reviewer (paused). The bubble opens under the row, so the row's own figures stay in view.
- **`default-open`**: the default sign-in's bubble, listing General.
- **`crowd-sorted`**: the crowded login's bubble in the full window. It lists running agents first, then paused, then stopped, by name within each. The title reads "Running 9 / 15" (「執行中 9 / 共 15」), and twelve names show, then "and 3 more".
- **`crowd-bottom-open`** and **`crowd-top-open`**: the crowded login's bubble in a shorter window (460 px desktop, 560 px phone), so the list scrolls.
  - The row is scrolled to the window's foot, where the bubble opens above it, and to the window's top, where it opens below it. `receipt.json` records each row's y and the side the bubble took.
  - The bubble shows twelve names, then "and 3 more". There is too little room on either side at these heights, so its height is bounded there and it scrolls inside.
  - Its foot fades while more is below, the same cue in every language.
- **`crowd-bottom-scrolled`** and **`crowd-top-scrolled`**: the same bubble scrolled to its end. It stays open, the fade is gone and "and 3 more" shows.

## Checks in `receipt.json` (165 of 165 pass)

- every login row has the ⓘ, after the name and inside the row, with the row's first line still one line;
- on a phone, the ⓘ's tap box is 44 px;
- the bubble lists the right agents and states, is inside the window and leaves its row's figures in view;
- the crowded list is in state order (running, paused, stopped), by name within each, and its title counts the running agents;
- the ⓘ's tap opens no card;
- for the crowded bubble:
  - its row really is near the window's foot or top;
  - the bubble is shown (not hidden, nonzero size), above the row at the foot and below it at the top, and inside the window;
  - it is bounded exactly when it shows the fade;
  - it scrolls inside without closing, and the fade goes at its end;
  - with the `info-tip.js` placement before this fix it runs off the window;
- a phone tap draws no keyboard focus ring. On a phone the rig closes a bubble with a tap, as a person would. A key press first would make Chromium draw the next tap's focus as a keyboard's;
- there were no CSP violations.

The fixture does not load ClassicBot rooms into the fleet. A room's account follows the same rule list_instances uses, and the unit tests cover it.
