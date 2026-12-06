# Tick members and remove them from a role (M-4187 R3)

All sheets come from one run at source `65ab7eaf4`: 302 checks, 54 frames, PASS, no page errors.

**Setup** (the same as R2's, in `../hub-role-page-m4187-r2/`):
- **The Hub:** the real Hub web app, served by a separately initialized production Hub runtime (HTTPS, SQLite) on 127.0.0.1. It has synthetic directory people and AD groups and no Fleet.
- **The browser:** one headless Chromium (156). A rig fontconfig adds a variable Noto Sans TC, so CJK semibold renders as it does on a real machine.
- **The rig:** `capture.mts.txt`, built on the repo fixture `scripts/manual/hub-roles-m3223`. Run it with `REPO`, `OUT`, `PW_DIR`, `CHROME`, `RIG_FONTCONFIG` and `EXTRA=1`. Every R2 check is kept; R3 adds the selection checks below.
- **Seeded policy:** the real checked preview and apply. It added:
  - a custom role;
  - Alex as Manager, as the custom role and as Administrator;
  - the AD group Support Team as Manager for Sales North;
  - for sheet 7 only, a second Sales North in another OU.
- **Input:** desk is driven by clicks. The phone (390) and the touch tablet (1024×768) are driven by taps.
- **Nothing is saved:** the run never saves the removal. It stops at the review, goes Back, then clears the selection.

| sheet | what it shows |
|---|---|
| `1-desk-ticked.png` | Manager's Members on desk: before (the Assign bar) and with Alex ticked, in light/dark × en/zh-TW. The ticked row is tinted, the head box shows a dash, and the bar reads "1 selected · Remove from this role · Clear selection" (「已選取 1 項 · 從這個角色移除 · 取消選取」). |
| `2-phone-ticked.png` | The same on the phone, before and with a tick, in light/dark × en/zh-TW. The header row is hidden, so "Select all" sits at the top left of the bar, in the rows' box column. The bar keeps two rows in both states. The ticked member is tinted as one block. |
| `3-tablet-touch-ticked.png` | The 1024 touch tablet with a tick, en/zh-TW. The table layout is the same as desk, with 44 px box targets. |
| `4-review-at-top.png` | After Select all → Remove from this role: the review takes the page's place at the top. There are no top tabs and no "Who can do what" summary. It has Back and Save changes. Desk, tablet and phone, en/zh-TW. |
| `5-disabled-rows.png` | Administrator's Members. The first administrator's box is disabled, with its reason under the name. Alex's box is live. Desk and phone, en/zh-TW. |
| `6-r2-frames-kept.png` | R2 views at this head: Permissions, the assignment panel, the touch-tablet comparison table and the tablet's role page. |
| `7-same-name.png` | Two same-named AD groups as scopes (desk and phone), and the assignment panel opened from a member (desk en/zh-TW). |

DOM readings from the run:
- **Nothing moves:** ticking leaves the table top and the bar height unchanged. The table top is at 418 on desk, 530 on the phone and 436 on the tablet. The bar height is 36, 96 and 44 px.
- **Tint:** the ticked row's background is accent 9 % over the surface (light `color(srgb 0.874 0.905 0.939)`, dark `color(srgb 0.211 0.232 0.258)`). The unticked row stays transparent.
- **The head box** shows a dash with one of two rows ticked. Select all ticks both rows: "2 selected".
- **Back from the review** keeps both ticks, and Clear selection restores the Assign bar.
- **The review** heading sits at y=188 on desk and the tablet, and y=202 on the phone. There is no summary, no top tab row, and no sticky bar over it.
- **Phone:** every box is level with its name (≤ 1 px), the first administrator's row included. Select all's box shares the rows' box column (x=33 for both).
- **Touch:** every row box's target is 44 × 44. Every visible control on the phone and the tablet is at least 44 px tall: with and without a selection, and on the review.
- **Disabled boxes:** the first administrator's box is disabled; Alex's is not.
- **No overflow and no mid-word breaks,** with and without a selection.
- **All R2 readings hold:**
  - the page opens at the top, with one tab list;
  - AD groups show by name;
  - Type sits at one x on every role page;
  - the marks are 22.5 px wide, with labels at one x;
  - the CJK title is bold.
