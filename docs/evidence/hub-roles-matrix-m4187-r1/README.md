# Roles page as one comparison table (M-4187 R1)

Every sheet here comes from source `9dfe2dea`. The pages are the real Hub web app, served by a separately initialized production Hub runtime (HTTPS, SQLite) on 127.0.0.1, with synthetic directory people and no Fleet. Captures ran in one headless Chromium per run. The rig is the repo fixture `scripts/manual/hub-roles-m3223`, extended for these frames: `capture.mts.txt` (run with `REPO`, `OUT`, `PW_DIR`, `CHROME`, and `ONLY=tablet-touch` for the tablet run).

Before the frames, the rig set up the policy through the real checked preview and apply calls:
- a custom role, "Support leads" (4 permissions, Fleet limit 2);
- a person assignment to Manager;
- a person assignment to Support leads.

The seeded person is written by key, so the role page names them "Unknown person". The rig never searched the directory for them.

The frames came from two runs:
- **Run 1:** desk 1440 and phone 390, each in light and dark, en and zh-TW, 43 checks. Its one failed step was the tablet's last case. On the tablet a mouse click on the below-the-fold Permissions tab missed, while a tap always switched it. A touch tablet is driven by taps.
- **Run 2:** the touch tablet only (1024×768, touch emulated), 9 checks, PASS.

Neither run had page errors.

| sheet | what it shows |
|---|---|
| `1-desk-table.png` | The Roles card on desk: roles as columns (Administrator last), the 11 shown permissions as rows in three groups, ✓/–, and the default Fleet limit row. Light/dark × en/zh-TW. |
| `2-phone-list.png` | The phone page: one row per role with its type, who holds it, "N of 11 permissions · Fleet limit N" and ›. Light/dark × en/zh-TW. |
| `3-administrator-11-of-11.png` | Administrator's role page, Permissions tab: "Permissions · 11 of 11" and every mark ✓. The line reads "…including creating rooms". Desk (scaled 0.6) and phone, en/zh-TW. |
| `4-touch-tablet.png` | The 1024 touch tablet: the table fits (four roles, no sideways scroll), and Administrator's Permissions tab after a tap. |

DOM readings from the same runs:
- No case overflows the page horizontally (0 px).
- Desk and tablet show the table and hide the list. The phone shows the list and hides the table.
- The table needs no sideways scroll on desk 1440 or on the 1024 tablet (0 px). Before `9dfe2dea` the tablet's table was 56 px too wide.
- Columns, in order: Manager, Member, Support leads, Administrator (zh: 主管, 成員, Support leads, 管理員). There are 11 permission rows.
- Phone list: Manager 5 of 11 · Fleet limit 2; Member 3 of 11 · 1; Support leads 4 of 11 · 2; Administrator 11 of 11 · 8.
- Administrator's role page: 11 permission marks, all ✓, on desk, phone and tablet.
- On the phone and the tablet, every visible control is at least 44 px tall.
