# One add drawer for people and AD groups (M-4187 R4)

Sheets 1–3 and 8 come from one run at source `286755cb1`, with a clean tree: 412 checks, 90 frames, PASS, no page errors.
Sheets 4–7 were retaken at `aa1e38414` after the review fixes, in two runs one after the other: en, then zh-TW in a browser started with `--lang=zh-TW`, so the native date fields read in Chinese. Each run is 213 checks and 45 frames, PASS. The sources of sheets 1–3 and 8 are unchanged by those fixes.

**Setup** (as R2's and R3's, in `../hub-role-page-m4187-r2/`):
- **The Hub:** the real Hub web app, served by a separately initialized production Hub runtime (HTTPS, SQLite) on 127.0.0.1. It has synthetic directory people and AD groups and no Fleet.
- **Directory search:** the people search and the group search answer by the start of a name, as the directory does. The people are Alex, Jo Lin, Kim Park and Lee Wang. The AD groups are Support Team, plus Sales North in two OUs.
- **The browser:** one headless Chromium (156). A rig fontconfig adds a variable Noto Sans TC, so CJK semibold renders as it does on a real machine.
- **The rig:** `capture.mts.txt`. Run it with `REPO`, `OUT`, `PW_DIR`, `CHROME` and `RIG_FONTCONFIG`. For zh, add `LANGS=zh-TW RIG_BROWSER_LANG=zh-TW`.
- **Seeded policy:** the real checked preview and apply. It added:
  - a custom role;
  - Alex as Manager, as the custom role, as Administrator and as Member;
  - the AD group Support Team as Manager for each Sales North (one with an end date).
- **Input:** desk is driven by clicks. The phone (390) and the touch tablet (1024×768) are driven by taps and typing.
- **Nothing is saved:** every flow stops at its review, goes Back, then Cancel. The run checks that the policy still has the same assignments at the end.

**Frames:** a plain frame is the real viewport, so the drawer's foot shows where it sits. A frame named `…-all` grows the viewport to the drawer's whole body, so every part is in one picture.

| sheet | what it shows |
|---|---|
| `1-add-empty.png` | Manager → Assign people or AD groups. The drawer is titled "Assign Manager" / 「指派「主管」」, with no role menu and no "Who receives it" menu. It shows one search, "Paste a list", the two Applies to radio rows, and the folded More options. The foot reads "Choose who receives the role." / 「請選擇指派對象。」 and Review is off. |
| `2-add-picked.png` | Three searches ("Su", "Jo", "Ki"), each hit ticked: Support Team, Jo Lin and Kim Park. A group's hit shows its name, "AD group" and its path. The ticked ones are listed under "3 selected", each with Remove. The foot asks for the group: "Choose the AD group this role applies to." |
| `3-add-scope.png` | The group searched inside the first radio row, and the first Sales North picked. Its path is under it, and Change sits at the row's right edge. Nothing is missing, so the foot counts ("3 selected") and Review is on. |
| `4-more-options.png` | More options opened. The Fleet limit is a field (91 px on desk, 112 px on touch) with the role's default as its placeholder ("2") and a hint: "Leave it empty to use the role's default (2)." / 「留空就使用角色預設（2 台）。」 |
| `5-add-review.png` | The server's check. There is one line per new assignment, each by name ("You are giving Manager to Support Team."). What happens reads "No one loses anything they can do now." / 「沒有人會失去目前能做的事。」 It lists only what was set: "Applies to: Sales North". That name is shared by two groups, so its path shows under it. No line contains "CN=". |
| `6-edit.png` | A member's name (Support Team) opens that assignment, titled "Change Support Team in “Manager”" / 「變更 Support Team 在「主管」的設定」. The subject is fixed, the fold is open, and Change is at the edge. Changing the end gives a review headed "You are changing Manager for Support Team." / 「你要變更 Support Team 的「主管」角色。」, with one fact: "Ends: 3/31/2027, 6:00 PM → 6/30/2027, 6:00 PM". |
| `7-remove-confirm.png` | Alex ticked on Manager's page, then Remove from this role. The review's confirm uses the danger style (red) and reads "Remove from this role" / 「從這個角色移除」, not Save changes. Alex also holds Administrator, so What happens reads "No one loses anything they can do now." The review card sits 16 px under the page's intro line. |
| `8-people-only.png` | Administrator's drawer. It shows the people-only line, "Find a person" in place of the one search, and Whole Hub as a fact with its reason. A search for "Su" finds no AD group. Also the People tab's Assign: it asks for the role (Member first, Administrator last). |

DOM readings from the run:
- **The foot is always in view:** after every step, on every device, the foot's box lies inside the viewport.
- **Touch:** every control in the drawer on the phone and the tablet is at least 44 px tall. Each hit row and radio row is a 44 px label.
- **Level:** each checkbox and radio sits within 0.5 px of its label's first line.
- **Change at the edge:** the chosen group's Change button ends at the row's content edge (0 px), in the add drawer and when editing.
- **"You" beside the name (Lumen, #4877):** on desk and the tablet, the first administrator's "You" tag sits on the name's line. That row is 94 px (the note under it takes two lines); before, it was 118 px with the tag on a line of its own. The Members columns are now Applies to 28 % and Ends 20 % (they were 32 % and 24 %), so Name has 278 px on desk.
- **No overflow and no mid-word breaks:** inside the drawer and on the page, in every state. A path's parts are separate text pieces (a break is allowed after each comma), and none is broken inside.
- **Nothing saved:** the assignment count is unchanged at the end of every case.
