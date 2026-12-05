# Roles page as one comparison table (M-4187 R1)

All sheets come from one run at source `866e1ad9`: 61 checks, 25 frames, PASS, no page errors.

**Setup:**
- **The Hub:** the real Hub web app, served by a separately initialized production Hub runtime (HTTPS, SQLite) on 127.0.0.1. It has synthetic directory people and no Fleet.
- **The browser:** one headless Chromium (156).
- **The rig:** the repo fixture `scripts/manual/hub-roles-m3223`, extended for these frames as `capture.mts.txt`. Run it with `REPO`, `OUT`, `PW_DIR` and `CHROME`; `ONLY=tablet-touch` runs the tablet alone.
- **Seeded policy:** before the frames, the rig went through the real checked preview and apply. It added a custom role, "Support leads" (4 permissions, Fleet limit 2), plus one person assigned to Manager and to Support leads. The seeded person is written by key, so role pages name them "Unknown person".
- **Input:** desk and phone are driven by clicks. The touch tablet (1024×768) is driven by taps.

| sheet | what it shows |
|---|---|
| `1-desk-table.png` | The Roles card on desk, in light/dark × en/zh-TW. Roles are columns with Administrator last. Each column head is one link: the name, then its type and holders in grey. The 11 shown permissions are rows in three groups, marked ✓ or –. The two team rows carry "Takes effect when team views open". The foot row is the default Fleet limit. |
| `2-phone-list.png` | The phone page in light/dark × en/zh-TW. Each role is one row with its type, holders, "N of 11 permissions · Fleet limit N" and ›. |
| `3-administrator-11-of-11.png` | Administrator's role page, Permissions tab. It reads "Permissions · 11 of 11", every mark is ✓, and the line ends "…including creating rooms". Desk (scaled 0.6) and phone, in en/zh-TW. |
| `4-touch-tablet.png` | The 1024 touch tablet. The table fits (four roles, team tags included, no sideways scroll). It also shows Administrator's Permissions tab. |
| `5-custom-role-11-rows.png` | A custom role's page (Support leads), Permissions tab, desk in en/zh-TW. It reads "4 of 11" and lists the same 11 rows its count uses, with Hub administration "–". |

DOM readings from the run:
- **Whole words:** no word is broken mid-word in the table's head, row labels or corner, on desk or tablet. The rig compares each text node's rendered lines with its word count.
- **Overflow:** no case overflows the page horizontally (0 px). The table needs no sideways scroll on desk 1440 or on the 1024 tablet (0 px).
- **Layout:** desk and tablet show the table and hide the list. The phone shows the list and hides the table.
- **Columns:** Manager, Member, Support leads, Administrator (zh: 主管, 成員, Support leads, 管理員). Each column head holds exactly one button.
- **Rows:** 11 permission rows. Exactly two carry the tag, "Takes effect when team views open" (zh: 團隊檢視開放後生效). On desk and tablet each tag sits on its own line under the row label; on the desk it is a single line.
- **Phone list:**
  - Manager: 5 of 11 · Fleet limit 2
  - Member: 3 of 11 · 1
  - Support leads: 4 of 11 · 2
  - Administrator: 11 of 11 · 8
- **Administrator's role page:** 11 marks, all ✓, on desk, phone and tablet.
- **Support leads' role page:** 11 marks, 4 of them ✓; the tab reads "Permissions · 4 of 11" (zh: 權限 · 4／11).
- **Tap targets:** on the phone and the tablet, every visible control is at least 44 px tall.
