# People as a table, and the #4881 carries (M-4187 R5)

Every sheet comes from two real-app runs at source `a5d8b94c6`, with a clean tree and no page errors:
- **en:** 169 checks, 33 frames.
- **zh-TW**, in a browser started with `--lang=zh-TW`: 169 checks, 33 frames.

Each receipt failed one check, five times (once per device and theme): "Alex: one row per scope". That was a rig bug. The check compared the first scope with a "Whole Hub" word the rig's table lacked, so it compared with nothing. The pairs the app rendered, recorded in the receipt, are right in all ten cases (below). `capture.mts.txt` has the word added. With it, the check was re-run offline against both receipts' recorded pairs, and all ten cases pass. There was no browser rerun (the leader). Every other check passed.

**Setup** (as R4's, in `../hub-role-drawer-m4187-r4/`):
- **The Hub:** the real Hub web app, served by a separately initialized production Hub runtime (HTTPS, SQLite) on 127.0.0.1. It has synthetic directory people and AD groups, and no Fleet.
- **The policy:** seeded through the real checked preview and apply. Alex holds Member, a custom role (Support leads) and Administrator on the whole Hub, and Manager for one group named Sales North. The AD group Support Team is Manager for each of two groups named Sales North, which sit in different OUs.
- **The browser:** one headless Chromium (156) at a time. A rig fontconfig adds a variable Noto Sans TC.
- **The rig:** `capture.mts.txt`. Run it with `REPO`, `OUT`, `PW_DIR`, `CHROME` and `RIG_FONTCONFIG`. For zh, add `LANGS=zh-TW RIG_BROWSER_LANG=zh-TW`. When a check fails, the rig records it and the run goes on, so one run shows every failure.
- **Devices:** desk 1440 (clicks), a phone at 390, and a 1024×768 touch tablet (taps and typing). Desk and phone in light and dark; the tablet in light.
- **Frames:**
  - A People frame grows the viewport to the whole tab. The page scrolls inside the app's own scroller, so a plain full-page shot shows only the viewport.
  - A `…-drawer` frame is the drawer alone, taken on desk.
  - A `…-all` frame grows the viewport to the drawer's whole body.
- **Nothing is saved:** the drawer flow stops at its review, goes Back, then Cancel. The run checks that the assignment count is unchanged.

| sheet | what it shows |
|---|---|
| `1-people-desk.png` | Roles and permissions → People on desk. The columns are Name, Type, Roles and Applies to. Each person or group has one row per scope, and each row's roles sit beside the scope they apply to (Prism, Lumen note 1). The whole Hub comes first, and the roles in a row follow the matrix's order, with Administrator last. Alex has two rows: "Member, Support leads, Administrator" for the whole Hub (「成員、支援組長、管理員」 for 「整個 Hub」), then "Manager" (「主管」) for Sales North, with that group's path. Name and Type span both rows. "(You)" / 「（你）」 follows the first administrator's name as text. Support Team has two Sales North rows, each with its path, because the two groups share a name. There are no tags and no checkboxes. The filter ("Filter by name" / 「以名稱篩選」), the All / People / AD groups switch and "Assign people or AD groups" share one row. Each row starts at its top line. |
| `2-people-phone-tablet.png` | On a phone each person or group is a card of label and value lines, as in the Members table, and each scope's roles sit right above that scope, pair by pair, as on desk. The switch sits under the filter. The touch tablet shows the table. A wrapped Roles cell breaks only between roles (at 「、」 or a space). |
| `3-people-filter-switch.png` | Typing "sup" leaves Support Team, and choosing AD groups leaves the group. A filter with no match says "No people or AD groups match." (checked by the run, not pictured). |
| `4-review-off-dark.png` | The leader's carry: the drawer's Review, while off, is readable in dark. It keeps the dashed off style, with muted text and the strong border. Desk close-ups of the drawer, the phone, and the full desk frame. |
| `5-hits-closed.png` | Lumen's carry: two ticks from two searches ("Jo", then "Ki"), then a press on the drawer's title closes the hits, so a ticked person no longer shows twice. The two are listed under "2 selected". |
| `6-shared-review.png` | Lumen's carry: Jo Lin and Kim Park get the same role, scope and dates, so the review is one card. It holds both "You are giving Manager to …" lines, then "Applies to: Sales North" once. Behind the drawer on desk, the role's page keeps its look, with no Roles · People · Audit log tabs. |

DOM readings from the run:
- **People, every device:**
  - The head is the four columns. There are three people and groups, with no `.tag`, no checkbox and no "CN=".
  - The name button holds the name only. "(You)" follows it, outside the button. A group's path is the button's accessible description (Prism).
  - Alex's rows, read from the DOM in all ten cases: ["Member, Support leads, Administrator" · "Whole Hub"], then ["Manager" · "Sales North" · `OU=Groups,DC=example,DC=test`]. In zh-TW: [「成員、支援組長、管理員」 · 「整個 Hub」], then [「主管」 · "Sales North" · the same path].
  - Support Team has two Manager rows for Sales North, each with its own path.
- **Rows on desk and the tablet:** each cell's first line is level with the name's line, within 1 px.
- **"(You)":** in en, 4 px of space follows the name on every device. In zh, 「（你）」 follows the name directly.
- **The bar:** the filter and the switch share a row on desk and the tablet. On the phone the switch sits below the filter.
- **Touch:** on the phone and the tablet, the filter, the switch's options, the names and Assign are each at least 44 px tall. So is every drawer control, at every step.
- **No overflow and no mid-word breaks**, on the People tab and in the drawer.
- **Review off:** its text against the drawer measures 6.58:1 in light and 8.39:1 in dark. With the shared off colour (text-3 mixed 75 % into the page) it was 3.67:1 and 5.34:1.
- **Hits:** a tick keeps them open, so several hits of one search can be ticked. A press outside the search closes them, but a press on a hit does not.
- **Behind the Review:** no top tabs, and the role's heading stays in place, before and after Back.

The never-enabled banner ("Chat, sharing and Fleet permissions use the existing rules until enabled in the allowed list.") now shows only on a change that grants or widens something (Prism). A lowered limit, an earlier end or a removal shows no banner:
- **Pictured:** the rig's Hub has never enabled roles, so the banner shows on sheet 6's grant.
- **Not pictured:** the changes without it. Unit tests cover each one.
