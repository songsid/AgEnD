# M-4060 evidence: Hub workspaces and email for unread messages

Captured on the dev tip `513d2dd56` against a scratch Hub runtime (real HTTPS, pages and SQLite; a made-up directory; no Fleet, CLI, live Hub or account). People and departments are made up.

- `*-today-*`: the Hub as it is (sign-in, Administration → This Hub, Notices, Chats with the sidebar).
- `*-new-*`: a design mock. A block is added to the same real page in the browser (see `src/steps.mts`); it has no function and nothing is patched on disk.
- `mail-letter-*`: the mail itself, as plain mail HTML at two widths. It is not an app page.

Cases: desk-light-zh-TW, desk-dark-en, phone-light-en, phone-dark-zh-TW.

Run from a dev checkout: `REPO=$PWD OUT=<dir> STEPS=<this folder>/src/steps.mts npx tsx <this folder>/src/rig.mts`.

Not pictured: choosing a workspace when a Fleet connects, pausing and deleting a workspace, the unsubscribe confirmation page.
