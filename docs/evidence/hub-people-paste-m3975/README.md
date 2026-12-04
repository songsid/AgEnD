# M-3975 PR 2: Paste a list of people

These screenshots come from the real sealed Hub (its factory, HTTPS, SQLite and shipped UI) at the source commit recorded in `receipt.json`.

## Setup

- The directory is inert and holds synthetic people only.
- People search is turned on through the real admin card, and a real refresh reads the directory.
- Each paste is resolved through the place's own route: `POST /hub/v1/teams/candidates` for teams, `POST /hub/v1/admin/group-policy/people/resolve` for "Let colleagues join".
- There is no live AD, Fleet, CLI or model.
- Reproduce with: `CHROME=<chromium> PW_DIR=<dir with playwright-core> OUT=<dir> npx tsx scripts/manual/hub-people-paste-m3975/capture.mts`

## Frames

Each frame is named `<device>-<language>-<theme>-<state>.png`. There are 8 cases: desktop and phone, en and zh-TW, light and dark. The phone cases are 390 px wide with a tall viewport, so the whole card fits in one frame. The English hint names commas, semicolons and new lines; the zh-TW hint also names 頓號 (、), which English text doesn't use. Both languages accept all of them.

- **`team-paste-box`**: a new team, **Add member** → **Paste a list**. The box holds a mixed list separated by commas, a semicolon, 、 and new lines.
- **`team-paste-review`**: after **Find these people**. Each row has one of these states:
  - exact matches (an account, an email, or a whole name with one holder) are ticked;
  - two partial matches (`王大同`, `Alex`) show what was typed → who was found, unticked;
  - `Dana Lee` matches two people, to pick from with their departments;
  - one entry is not found.

  The count line reads "3 ready · 3 to choose · 1 not found" (en) or 「可新增 3 人 · 待選擇 3 筆 · 找不到 1 筆」 (zh-TW). Nothing is added yet.
  The second Dana Lee is the person already ticked through the email address; in the pick-one group that radio is disabled and marked "Already in this list".
- **`team-after-add`**: one partial is ticked and one Dana Lee is picked, then **Add 5 people** (zh-TW 「加入 5 人」) is pressed. The people join the team's draft (Save is still to come). One line under the box says "Not added: Alex, nobody-here (back in the box). Added 5. Press Save to finish." (zh-TW 「沒有加入：Alex、nobody-here（已放回輸入框）。已加入 5 人。按「儲存」後才會生效。」), and those two entries are back in the box. The frame reaches the team's Save row.
- **`team-paste-already`**: the same people pasted again. Anyone already in the draft is marked "Already in this team" / 「已在這個團隊」, and the count line says "Already in this team: 1" / 「已在這個團隊：1 人」.
- **`desktop-en-light-paste-off.png`** and **`desktop-zh-TW-light-paste-off.png`**: while People search is off, the "Paste a list" entry is disabled and says why (it opens no box); the zh-TW text names 管理員.
- **`desktop-en-light-allowed-list-review.png`**: the same box in "Let colleagues join".

## Checks in `receipt.json`

- the count line and the done line, in both languages;
- the add button reads 「加入 N 人」 in a team;
- every × lines up at the right, and an unticked radio has at least 3:1 contrast;
- the whole pasted sample shows in the box;
- the picked people, and only those, are in the draft;
- every card and the page fit their width;
- the index was read through `readIndexPeople`;
- there were no browser errors;
- only requests to the Hub itself were made;
- the sha256 of each frame and each served asset is recorded.
