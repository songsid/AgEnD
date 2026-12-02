# M-4028 / M-4026: Access overview when reads fail or an answer is lost

These screenshots come from the real web app at the source commit recorded in `receipt.json`. It is the realistic fixture (`scripts/manual/smoke-fixture`), with real HTTP, sessions and DOM, inert agents and synthetic names. Failures are injected only at the browser's network layer, using Playwright routes:
- `/ui/outside` and `/ui/page-share` answer 502;
- the sign-out POST is aborted, so the connection drops and no answer comes.

Reproduce with: `PW_DIR=<dir with node_modules/playwright-core> REPO=<checkout> OUT=<dir> FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/access-overview-unknown-m4028/capture.mts`

## Frames

Each frame is named `<device>-<theme>-<language>-<state>.png`. There are 8 cases: desktop and phone, light and dark, en and zh-TW.

- **`1-unknown`**: the owner read and one share list failed. The page shows "Couldn't check" / 「無法確認」, and never "Not set up", "Off" or "None":
  - the **Owner verification** facts, with **Check again** / 「重新確認」;
  - **Shared links**, with its own **Check again**;
  - **Connections from outside**.

  The devices count is still shown, because its own read answered. On a phone the page scrolls inside, so **`1b-unknown-entry`** and **`1c-unknown-owner`** show the two cards.
- **`2-checked-again`**: the reads answer again, and **Check again** shows the real facts.
- **`3-signout-unknown`**: a sign-out whose answer never came. The dialog is closed. The Devices card says "No answer came back, so it isn't known whether … was signed out. The list has been read again." / 「沒有收到回應，不確定 … 是否已登出。已重新讀取清單。」 The buttons work again after that re-read.

## Checks in `receipt.json` (64 of 64 pass)

- The unknown facts say so, never off, not set up or none.
- Connections from outside says unknown rather than vanishing.
- The devices count stays.
- Check again reads the facts.
- After a lost sign-out answer, the dialog is closed, the outcome is said unknown, and the buttons are usable once the re-read is done.
- There were no CSP violations.

Close the public link follows the same path when its answer is lost; the unit tests cover it.
