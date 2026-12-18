# M-4794: the quick-replies fold, open and closed

Captured with `scripts/manual/smoke/smoke-4794-qr-toggle.mts` on the shared smoke fixture (no fleet, headless Chromium 1259,
coordinator GO on rig-slot, 16:08:37–16:09:05Z), on the base `148e5b21` (before) and the fix (after). Desk 1366×900, phone
390×844, three synthetic quick replies. Heights in CSS px, from `getBoundingClientRect`. The chevron's centre offset is from
its circle's centre (before: the text glyph's own box, which includes the font's line box, so the visual offset of "⌄"
is not shown in that number; see the pictures).

| side | case | reply line open → closed | dock open → closed | composer box top | chevron box | centre offset dx, dy (open / closed) |
|---|---|---|---|---|---|---|
| before | desk-light | 40 → 32 | 158 → 150 | 798 → 798 | 11×16 → 5×16 | 0, 0 / 0, 0 |
| before | desk-dark | 40 → 32 | 158 → 150 | 798 → 798 | 11×16 → 5×16 | 0, 0 / 0, 0 |
| before | phone-light | 52 → 44 | 172 → 164 | 774 → 774 | 12×17 → 5×17 | 0, -0.5 / 0, -0.5 |
| before | phone-dark | 52 → 44 | 172 → 164 | 774 → 774 | 12×17 → 5×17 | 0, -0.5 / 0, -0.5 |
| after | desk-light | 40 → 40 | 158 → 158 | 798 → 798 | 16×16 → 16×16 | 0, 0 / 0, 0 |
| after | desk-dark | 40 → 40 | 158 → 158 | 798 → 798 | 16×16 → 16×16 | 0, 0 / 0, 0 |
| after | phone-light | 52 → 52 | 172 → 172 | 774 → 774 | 16×16 → 16×16 | 0, 0 / 0, 0 |
| after | phone-dark | 52 → 52 | 172 → 172 | 774 → 774 | 16×16 → 16×16 | 0, 0 / 0, 0 |

Pictures: `before/` and `after/`, `<device>-<theme>-<open|closed>.png` (the dock, cropped to the viewport width).
