# Tick members and remove them from a role (M-4187 R3)

Sheets 1–6 and 8 come from one run at source `cfffd27a0`: 322 checks, 58 frames, PASS, no page errors. Sheets 7 and 9 come from a narrowed run at `d206c972b` (`ONLY=none EXTRA=1`): 28 checks, 6 frames, PASS, no page errors.

The code changes between the two heads are:
- `659d4de8b`: the review's "Applies to" label is its own box, and the scope with its path wraps beside it. Only the review's markup and CSS changed.
- `d206c972b`: the review derives removals itself, with the same output for an administrator; a delegated assigner's nested note has no link. The rig signs in as the administrator, so that note is covered by a mounted test.

Neither change touches what sheets 1–6 and 8 show, except sheet 4's review lines. Those carry no path there (no name is shared), so the new layout draws them as before.

**Setup** (the same as R2's, in `../hub-role-page-m4187-r2/`):
- **The Hub:** the real Hub web app, served by a separately initialized production Hub runtime (HTTPS, SQLite) on 127.0.0.1. It has synthetic directory people and AD groups and no Fleet.
- **The browser:** one headless Chromium (156). A rig fontconfig adds a variable Noto Sans TC, so CJK semibold renders as it does on a real machine.
- **The rig:** `capture.mts.txt`, built on the repo fixture `scripts/manual/hub-roles-m3223`. Run it with `REPO`, `OUT`, `PW_DIR`, `CHROME`, `RIG_FONTCONFIG` and `EXTRA=1`. Every R2 check is kept; R3 adds the selection checks below.
- **Seeded policy:** the real checked preview and apply. It added:
  - a custom role;
  - Alex as Manager, as the custom role, as Administrator and as Member;
  - the AD group Support Team as Manager for Sales North;
  - for sheets 7 and 9, the same group as Manager for a second Sales North in another OU.
- **The nested group:** for sheet 8, the rig also stores a legacy AD group carried over with nested groups ("Field Ops", `includeNested`) on Member. The Roles route refuses to create one, so the rig writes it into the scratch Hub's store directly. The UI is unpatched.
- **Input:** desk is driven by clicks. The phone (390) and the touch tablet (1024×768) are driven by taps.
- **Nothing is saved:** the run never saves a removal. It stops at the review, goes Back, then clears the selection.

| sheet | what it shows |
|---|---|
| `1-desk-ticked.png` | Manager's Members on desk: before (the Assign bar) and with Alex ticked, in light/dark × en/zh-TW. The ticked row is tinted, the head box shows a dash, and the bar reads "1 selected · Remove from this role · Clear selection" (「已選取 1 項 · 從這個角色移除 · 取消選取」). |
| `2-phone-ticked.png` | The same on the phone, before and with a tick, in light/dark × en/zh-TW. The header row is hidden, so "Select all" sits at the top left of the bar, in the rows' box column. The bar keeps two rows in both states. The ticked member is tinted as one block. |
| `3-tablet-touch-ticked.png` | The 1024 touch tablet with a tick, en/zh-TW. The table layout is the same as desk, with 44 px box targets. |
| `4-review-at-top.png` | After Select all → Remove from this role: the review takes the page's place at the top, with no top tabs and no "Who can do what" summary. Each removal names the group by its name (never the DN), then the scope that leaves, in bold ("Applies to: Whole Hub" / 「適用範圍：Sales North」). No name here is shared, so no path shows. It ends with Back and Save changes. Desk, tablet and phone, en/zh-TW. |
| `5-disabled-rows.png` | Administrator's Members. The first administrator's box is disabled (a grey fill and a light border), with its reason under the name. Alex's box is live. Desk and phone, en/zh-TW. |
| `6-r2-frames-kept.png` | R2 views at this head: Permissions, the assignment panel, the touch-tablet comparison table and the tablet's role page. |
| `7-same-name.png` | Two same-named AD groups as scopes (desk and phone), and the assignment panel opened from a member (desk en/zh-TW). |
| `8-nested-row.png` | Member's page, desk en and phone zh-TW. Alex's row is live. The nested group's row has a disabled box and the note "This group includes nested groups. Remove it in the allowed list." / 「這個群組包含子群組，請到允許清單移除。」. Under the note, on its own line, is the page's text link "Open the allowed list" / 「開啟允許清單」. |
| `9-two-scopes-review.png` | Prism's P2-2 case: Support Team holds Manager in both Sales North scopes. Both rows are ticked, then Remove. The review has two "Support Team" lines. Each names its scope, with that scope's own path right under it ("OU=Groups,…" and "OU=EMEA Regional Offices,…"), the same form as the table. Desk en and phone zh-TW. |

DOM readings from the run:
- **Nothing moves:** ticking leaves the table top and the bar height unchanged. The table top is at 418 on desk, 530 on the phone and 436 on the tablet. The bar height is 36, 96 and 44 px.
- **Tint:** the ticked row's background is accent 9 % over the surface (light `color(srgb 0.874 0.905 0.939)`, dark `color(srgb 0.211 0.232 0.258)`). The unticked row stays transparent.
- **The head box** shows a dash with one of two rows ticked. Select all ticks both rows: "2 selected".
- **Back from the review** keeps both ticks, and Clear selection restores the Assign bar.
- **The review:**
  - Its heading sits at y=188 on desk and the tablet, and y=202 on the phone. There is no summary, no top tab row, and no sticky bar over it.
  - With two same-named scopes there are two lines, no subject path, and each scope's own distinct path. No line contains "CN=".
- **Phone:** every box is level with its name (≤ 1 px), the first administrator's row included. Select all's box shares the rows' box column (x=33 for both).
- **Touch:** every row box's target is 44 × 44. Every visible control on the phone and the tablet is at least 44 px tall: with and without a selection, on the review, and on the nested row.
- **Disabled boxes:**
  - The first administrator's and the nested group's boxes are disabled, with a fill of rgb(236,236,236) and a light border. A live box has rgb(244,244,244) and a 2 px text-coloured border.
  - The nested row's link is the accent colour, not the note's grey. It sits on its own line under the note and goes to `/ui/hub/admin?view=allowed-list`.
  - The link is 44 px tall on the phone. On desk it is 36 px, the same as the member name links beside it.
- **Each box's name** says the member and the scope ("Select Support Team, Sales North"). This is checked in the unit tests, not in the frames.
- **No overflow and no mid-word breaks,** with and without a selection.
- **All R2 readings hold:**
  - the page opens at the top, with one tab list;
  - AD groups show by name;
  - Type sits at one x on every role page;
  - the marks are 22.5 px wide, with labels at one x;
  - the CJK title is bold.
