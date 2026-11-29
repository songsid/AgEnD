# Credential profile on the web status report (M-3943, slice A)

These are real-app captures from `scripts/manual/smoke/smoke-chat-system-reports.mts` at source `7b7c84690`. The smoke runs the product's own web server on a scratch FleetManager with synthetic names. It starts no fleet, no CLI and no tmux, and probes no backends. The smoke gives two agents named profiles (`work` and `personal`); the rest are on the shared login (`default`) or on a backend without profiles (`-`).

| Capture | What it shows |
|---|---|
| `desk-light-en-status.png` | Desktop, light, English: **Profile** is the 3rd column, showing `work`, `personal`, `default` and `-`. |
| `desk-dark-zh-TW-status.png` | Desktop, dark, zh-TW: 「帳號設定檔」 in the same place. |
| `phone-light-en-status.png`, `phone-dark-zh-TW-status.png` | Phone (390 px), light and dark: each row is a stacked card, with Profile 3rd. |
| `scale80-*.png` | 80 rows (60 agents and 20 ClassicBot rooms), inline and expanded. No word breaks in Model or Effort. |

`checks.json` and `checks-scale80.json` record, for each case:
- seven columns, and the `work` and `default` profile values present;
- every row rendered;
- no page overflow, no overflow inside the report, and no page or CSP errors.

All pass.
