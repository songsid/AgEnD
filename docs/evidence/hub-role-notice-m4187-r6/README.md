# The first administrator's notice at the top, and the #4886 carries (M-4187 R6)

Every sheet comes from two real-app runs at source `dd4639d71`, with a clean tree, no page errors, and the rig committed at that head (`capture.mts.txt`):
- **en:** 97 checks, 19 frames. PASS.
- **zh-TW**, in a browser started with `--lang=zh-TW`: 97 checks, 19 frames. PASS.

Earlier runs led to this head:
- **At `823263870`, the vision pass** found the zh notice breaking 「8」 from 「台 Fleet」 at a line end, the en sentence ending on "is saved." alone, and the phone review frames showing only the top of the page. `525460eb1` joined the count to its unit with no-break spaces and set the sentence with `text-wrap: pretty`. The rig then took the phone review as a whole-page frame.
- **The en run at `823263870`** failed one check, the gap between a person's scope rows. That was the rig's measure: an inline span's bottom, which leaves out the half-leading under a wrapped line, read against a block's top. The rig now measures line box to line box, and keeps the old reading as `inkGaps`. That reading is 15 px where the roles wrap and 12 px elsewhere, while the line-box gap is 12 px everywhere on desk and the tablet.
- **At `525460eb1`** both runs passed, but the leader's capture review found the zh desk line ending 「…一次取得（最多」. `dd4639d71` binds the whole limit with no-break spaces, "up to 8 Fleets" and 「（最多 8 台 Fleet）」, three each. The approved words are unchanged.

**Setup:** as R5's, in `../hub-role-people-m4187-r5/`:
- a separately initialized production Hub runtime (HTTPS, SQLite) on 127.0.0.1, with synthetic AD people and groups, and no Fleet;
- the policy seeded through the real checked preview and apply;
- one headless Chromium at a time, on desk 1440 (clicks), a phone at 390, and a 1024×768 touch tablet.

The signed-in person is the first administrator, who has never applied their own defaults. The Hub has never enabled roles, so "Who can do what" shows its "No limits yet" lines.

| sheet | what it shows |
|---|---|
| `1-notice-desk.png` | The notice heads Roles and permissions, above its tabs. It is a bordered note with a warning-coloured edge: the heading "Give yourself chat, sharing and Fleets" / 「為自己開啟聊天、分享和 Fleet」, one sentence (two in en), and "Apply new defaults for myself" beside them. Close-ups in light and dark, then the whole page. The lead sentence under the title is gone. |
| `2-notice-phone-tablet.png` | On a phone the button sits under the words at full width. The touch tablet keeps it beside them. |
| `3-notice-three-tabs.png` | The notice stays on People and Audit log, so the tab strip sits in the same place on every tab. |
| `4-notice-review.png` | The button opens the review of the first administrator's defaults, and the notice hides there, on desk and on the phone (whole-page frames). Back brings it back (checked, not pictured). Nothing is saved. |
| `5-people-carries.png` | The #4886 carries. Each role's name stays whole: "Support leads" on the en tablet no longer breaks between its words. One person's scope rows are 12 px apart in en and zh alike. |
| `6-permissions-zh.png` | The #4881/#4886 carry. In Permissions → Who can do what, the zh chat line's link reads 「目前沒有限制：所有可以登入的人，但仍要 Agent 擁有者允許」. It ends on a word, so no underline runs under a full-width bracket's blank half. The en line is shown for comparison. |

DOM readings from the runs:
- **The notice:**
  - It is the first child of the Roles and permissions part, before its tabs, with the approved words.
  - It has a solid border and a 3 px start edge.
  - Its button is beside the words on desk and the tablet, and under them at full width on the phone. It is 44 px tall on touch and 36 px on desk.
  - "up to 8 Fleets" and 「最多 8 台 Fleet」 each hold three no-break spaces. Read line by line, no line ends on 「（最多」, 「（」, "up" or "up to". On zh desk, line 2 starts 「（最多 8 台 Fleet），儲存前…」.
  - No word is broken inside it, and the page has no sideways overflow.
- **The tab strip:** on Roles, People and Audit log it sits at the same offset (desk and tablet: 150 px in en and 126 px in zh; phone: 254 px and 230 px).
- **Hidden:** on a role's page, a person's page, the new-role wizard and the review. After Back from the review, it is shown again.
- **People:** every role name is on one line on every device. The gap between one person's scope rows is 12 px, line box to line box, on desk and the tablet in both languages. On the phone, where each person is a card, it is 16 px in both.
- **Nothing is saved:** the assignment count is unchanged, and the first administrator's defaults remain unused (`rootSelfUsed` false).
