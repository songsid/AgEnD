# M-4050 evidence: sharing policy on a shared agent's first Hub question

Captured on the dev tip `513d2dd56` with scratch fixtures only: no fleet, CLI, tmux, live Hub, directory or account. People and agents are made up.

- `*-today-*` and `asker/busy-*`: the product as it is.
- `*-new-*` and `asker/new-*`: a design mock. A block is added to the same real page in the browser (see `src/copy.mts`); it has no function and nothing is patched on disk. The asker frames change one line of text.

| Frames | Page | Fixture |
|---|---|---|
| `settings-*` | Fleet dashboard, Settings → Hub, Shared agents | `scripts/manual/smoke-fixture`, pairing and exposures answered with fixture data as in `hub-share-lapse-m3543` |
| `needs-*` | Fleet dashboard, Needs you | `scripts/manual/smoke-fixture`, one real "Hub work held" item |
| `asker/*` | Hub one-to-one chat with a waiting question | `scripts/manual/hub-reply-guard-m3938/capture.mts` (busy case), with a second frame after the text change |

Cases: desk-light-zh-TW, desk-dark-en, phone-light-en, phone-dark-zh-TW.

Run from a dev checkout: `REPO=$PWD OUT=<dir> PW_DIR=$PWD MATRIX=<cases> npx tsx <this folder>/src/settings.mts` (and `needs.mts`); `asker.mts` takes `OUT`, `PW_DIR` (playwright-core) and `CHROME`.

Not pictured: the card in General's chat, the Discord and Telegram button version, the edit-wording step, the expiry and reminder lines.
