# Usage panel ↔ Settings links, accounts without agents (M-4801)

Real-app captures from `scripts/manual/usage-links-m4801/capture.mts`. They use the shared smoke fixture: real web HTTP, sessions and DOM from a scratch FleetManager running only its web server, with no CLI, tmux or fleet start. The usage rows and the account list are synthetic, and no account or network was used. The agent names are plain (general, docs-site-builder), and every page was checked for a chat-id shape before its capture.

There are four cases: desktop 1366×900 and a 390×844 phone, in English light and zh-TW dark.

| File | What it shows |
|---|---|
| `*-1-panel-manage.png` | AI subscription usage: the rail on a desk, or on a phone the dialog opened from an agent's ⋯ → Usage. The account no agent uses ("Codex (spare)") has its ⓘ open, with the no-agents line and **Manage this account** / 「管理這個帳號」 on its own line. |
| `*-2-settings-row.png` | After following the link: Settings → AI accounts & keys, with that account's row focused and on screen. |
| `*-3-view-usage.png` | That row's **View usage** / 「查看用量」: the usage dialog at the account, with full cards and that card focused. Esc returns focus to View usage. |
| `*-4-gone.png` | A link to an account that has since gone: the account list with the note at the top, "That account isn't on this computer any more. These are the accounts it has now." / 「這台電腦上已經沒有那個帳號。以下是目前的帳號。」, and focus left alone. |

## Phone tap target, before and after #5517

| | "Manage this account" height on a phone |
|---|---|
| `before/phone-light-en-1-panel-manage.png` (release/2.5-alpha 3582e135) | 20 px |
| `after/phone-*-1-panel-manage.png` (#5517 head 6c570bed) | 44 px, the tap target |

## Receipts

- **`after/receipt.json`:** 98/98 checks pass, at source 6c570bed84702776ec8cbecf7ad6e41c0bea7709 (#5517), with no `src/` changes. The checks cover:
  - the link's text and href;
  - its bubble being a focusable region;
  - Settings focusing the row, with the row on screen;
  - View usage's text, exactly one marked and focused card, and full cards;
  - focus returning after Esc;
  - the gone note's text, and that it's on screen;
  - the phone link at 44 px or more;
  - no horizontal overflow, page errors, CSP violations or chat-id shapes.
- **`before/receipt.json`:** 24/24 checks pass at 3582e1350737d62669392fbffcb7528d2eca8788, for phone-light-en, with the link recorded at 20 px (no tap check).

## Run

`REPO=<checkout> PW_DIR=<dir with playwright-core> [CHROME=<chrome-headless-shell>] OUT=<dir> [MATRIX=…] [TAP=1] npx tsx scripts/manual/usage-links-m4801/capture.mts`
