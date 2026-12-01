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

The panel is in compact mode (one line per login). On a desktop it is the usage rail beside a chat. On a phone it opens from the agent's ⋯ sheet → Usage.

Reproduce with: `PW_DIR=<dir with node_modules/playwright-core> REPO=<checkout> OUT=<dir> FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/usage-row-agents-m4002/capture.mts`

## Frames

Each frame is named `<device>-<theme>-<language>-<state>.png`. There are 8 cases: desktop and phone, light and dark, en and zh-TW.

- **`closed`**: every login's row has the ⓘ, after its name (on Grok, after the plan's badge).
- **`open`**: the `team-a` row's bubble, opened by a hover on a desktop and a tap on a phone. It shows "Agents on this account (2)" with Reviewer (paused) and Web dev (running), and opens under the row so the row's own figures stay in view.
- **`default-open`**: the default sign-in's bubble, listing General.

## Checks in `receipt.json` (69 of 69 pass)

- every login row has the ⓘ, after the name and inside the row, with the row's first line still one line;
- on a phone, the ⓘ's tap box is 44 px;
- the bubble lists the right agents and states, is inside the window and leaves its row's figures in view;
- the ⓘ's tap opens no card;
- there were no CSP violations.

The fixture does not load ClassicBot rooms into the fleet. A room's account follows the same rule list_instances uses, and the unit tests cover it.
