# A role's page: Members table and Permissions tabs (M-4187 R2)

Sheets 1–6 come from one run at source `f61176fd`: 173 checks, 34 frames, PASS, no page errors. Sheets 7 and 8 come from an extra run at `f29ab297` (`ONLY=none EXTRA=1`): 19 checks, 4 frames, PASS, no page errors. The code changes between the two heads touch only same-named groups, the panel's group path and its placement, the phone wrap of a long path, focus on back and the Members count. None of those changes what sheets 1–6 show.

**Setup:**
- **The Hub:** the real Hub web app, served by a separately initialized production Hub runtime (HTTPS, SQLite) on 127.0.0.1. It has synthetic directory people and AD groups and no Fleet.
- **The browser:** one headless Chromium (156). A rig fontconfig adds a variable Noto Sans TC, so CJK semibold renders as it does on a real machine.
- **The rig:** `capture.mts.txt`, built on the repo fixture `scripts/manual/hub-roles-m3223`. Run it with `REPO`, `OUT`, `PW_DIR`, `CHROME` and `RIG_FONTCONFIG`. `ONLY`, `LANGS` and `THEMES` narrow it.
- **Seeded policy:** the rig used the real checked preview and apply. It added:
  - a custom role, named in the capture's language ("Support leads" / 支援組長);
  - Alex as Manager, as the custom role and as Administrator;
  - the AD group Support Team as Manager for the AD group Sales North, ending 2027-03-31.
- **Names:** Alex signs in once before the frames. The Hub takes a member's name from its people table, which sign-in writes.
- **Input:** desk is driven by clicks. The phone (390) and the touch tablet (1024×768) are driven by taps.

| sheet | what it shows |
|---|---|
| `1-role-opens-at-top.png` | Manager opened on the touch tablet and the phone, at the device's own viewport. The "‹ Roles" link and the title are at the top. Permissions' summary steps aside, leaving one tab row under the role. Also the phone role list, with its intro below the top edge. |
| `2-desk-members.png` | Manager's Members tab on desk in light/dark × en/zh-TW. The facts line reads "Built-in · Default Fleet limit 2". The table columns are Name, Type, Applies to and Ends. The AD group shows its name ("Support Team"), not its path, and its scope "Sales North". Ends is shown to the minute. |
| `3-phone-members.png` | The same tab on the phone. Each member is one block: the name, then each fact under its column's name. |
| `4-permissions.png` | The Permissions tab: three always-open groups and a fixed-width ✓/– mark, in desk en/zh-TW (light and dark), phone and tablet. Manager reads "Permissions · 5 of 11". |
| `5-administrator-members.png` | Administrator's Members tab. The first administrator's fixed row comes first and is not a link. Alex's row opens his assignment. Desk and phone, en/zh-TW. |
| `6-touch-tablet.png` | The 1024 touch tablet. The table fits with no sideways scroll. The team tag is on one line, the role names sit level, and each head lists its holders one per line. Also Manager's Members tab. |
| `7-member-opens-its-assignment.png` | Pressing "Support Team" opens that assignment, desk en/zh-TW. The panel names the group and its scope by name, each with its path ("OU=Groups,DC=example,DC=test") under it, the same form the table uses. The chip's path sits 4 px under the chip, at the chip label's size (11 px). The panel contains no "CN=". The limit reads "Default Fleet limit: 2" / 「預設 Fleet 台數上限：2」. |
| `8-same-named-groups.png` | Two AD groups named Sales North in different OUs, one with a long path ("OU=EMEA Regional Offices,OU=Groups,…"), as Manager's scopes. Desk and phone, en. Each Applies-to cell carries its path under the name. The phone block wraps the long path inside its cell. Every path's right edge is inside its cell's content box and the table's border, on desk and phone. The tab still reads "Members · 2": Support Team holds the role twice and counts once. |

DOM readings from the run, desk, phone and tablet unless noted:
- **Top of the page:** the back link sits at y=167 on desk and tablet, and y=185 on the phone. No sticky bar covers the viewport's top (0 px). There is one tab list under the role, "Members · 2 | Permissions · 5 of 11" (zh 「指派對象 · 2 | 權限 · 5／11」).
- **Members:** the header reads Name, Type, Applies to, Ends. The rows are "Alex Chen · 陳同仁 · Person · Whole Hub · No end date" and "Support Team · AD group · Sales North · 3/31/2027, 6:00 PM" (zh 2027/3/31 18:00). No text contains "OU=".
- **Column widths:** Type starts at the same x on Manager's and Administrator's pages.
- **Marks:** 11 marks, 5 ✓ for Manager. Every mark is 22.5 px wide, and every label starts at the same x.
- **Groups:** three group headings, none collapsed.
- **Whole words:** no word is broken mid-word on the role page or in the table.
- **Overflow:** no page overflow, and the table needs no sideways scroll on desk 1440 or on the 1024 tablet.
- **CJK weight:** the zh role title renders 1.54× the ink of regular text (bold face).
- **Touch targets:** every visible control on the phone and the tablet is at least 44 px tall, the first administrator's block included.
- **Phone list:** "N of 11 permissions · Default Fleet limit N".
