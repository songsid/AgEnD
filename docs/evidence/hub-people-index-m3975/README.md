# M-3975: Administration → People search (#4650)

These screenshots come from the real sealed Hub (its factory, HTTPS, SQLite and shipped UI) at the source commit recorded in `receipt.json`.

## Setup

- The directory is inert, with synthetic people only. Its `readIndexPeople` feeds the real index, and the admin's switch, refresh and search run through the real routes.
- There is no live AD, Fleet, CLI or model.
- Reproduce with: `CHROME=<chromium> PW_DIR=<dir with playwright-core> OUT=<dir> npx tsx scripts/manual/hub-people-index-m3975/capture.mts`

## Frames

Each frame is named `<device>-<language>-<theme>-<state>.png`. There are 8 cases: desktop and phone, en and zh-TW, light and dark.

- **`off`**: the card as a Hub starts. The switch is off, and the line says search asks the directory and matches only the start of a name or account.
- **`on`**: after turning the switch on. A real refresh has run, and the card shows the last refresh time and the count (6 people), the nightly-refresh note and **Refresh now**.
- **`desktop-en-light-surname-search.png`**: the shipped "Let colleagues join" person search. Typing only the surname 王 finds the two people whose display names start with a made-up unit prefix (`UX7-王小明`, `UX8-王大同`). Before this change, a surname alone found nobody.

## Checks in `receipt.json`

- every card and the page fit their width;
- the index was read through `readIndexPeople`;
- there were no browser errors;
- only requests to the Hub itself were made;
- the sha256 of each frame and each served asset is recorded.
