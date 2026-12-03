# Sort and filter on the web status report's columns (M-3943, slice B)

These are real-app captures from `scripts/manual/smoke/smoke-chat-system-reports.mts` at source `50b969b0f`. The smoke runs the product's own web server on a scratch FleetManager with synthetic names. It starts no fleet, no CLI and no tmux. In each case it:
1. opens the **Backend** column's menu and unticks `codex`;
2. sorts **Instance** Z to A;
3. reloads the page and runs `/status` again, then checks that the same rows come back in the same order;
4. clicks **Clear sort and filters** and checks that every row is back.

On a desk the menu opens from the table header. On a phone, where the header is hidden, it opens from a row of column buttons.

| Capture | What it shows |
|---|---|
| `desk-light-en-status-menu-filtered.png`, `desk-dark-zh-TW-status-menu-filtered.png` | The Backend menu: the two sorts, Filter by value / 「依值篩選」, Select all, a box per value (`codex` unticked) and Clear filter. The open menu's button has a plain fill. The table shows 4 of 5 rows. |
| `desk-light-en-status-sorted-filtered.png`, `desk-dark-zh-TW-status-sorted-filtered.png` | Instance sorted Z to A (arrow mark, `aria-sort`), Backend filtered (sliders mark), "Showing 4 of 5", and Clear sort and filters. Latin sorts before CJK in both languages, so the CJK-named row comes first in Z to A in English and in zh-TW alike. |
| `desk-light-en-status-after-reload.png`, `phone-dark-zh-TW-status-after-reload.png` | After a reload and a new `/status`, the same sort and filter are kept for this browser. |
| `phone-light-en-status-menu-filtered.png`, `phone-dark-zh-TW-status-menu.png` | Phone: the column buttons above the cards, and a menu opened from one of them. Before any choice, the open button (後端) has a plain fill and the same grey chevron as the rest; the smoke asserts that no column is marked yet. The search field takes its own row. |
| `phone-light-en-status-menu-end.png` | A phone menu longer than the space below it scrolls inside itself; scrolled to the end, Clear filter is fully on screen with room below it. |
| `phone-light-en-status-sorted-filtered.png` | Phone: the active columns' buttons in the accent colour. |

`checks-columns.json` records, for each case:
- the rows before and after the filter (5 and 4);
- that the choice was kept after the reload;
- whether the menu scrolled;
- that the menu was inside the viewport.

`checks.json` is the report smoke's own checks: seven columns, no overflow, and no page or CSP errors. All pass.
