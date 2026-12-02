# M-4096 evidence: an agent settles its Hub sharing policy with its owner by conversation

Captured on the dev tip `a173bf65e` with the scratch Fleet fixture only: no fleet, CLI, tmux, Hub or account. People and agents are made up.

- `chat-1-ask-*`, `chat-2-draft-*`, `chat-3-saved-*`: the real Fleet web chat. The conversation is seeded into the chat history (see `src/chat.mts`); the buttons are the real reply-button component. Nothing is patched. The tools and the skill in the design do not exist yet, so the frames have no function.
- `asker-*`: the asker's waiting line, copied from the M-4050 evidence (a design mock on the real Hub one-to-one page).

Cases: desk-light-zh-TW, desk-dark-en, phone-light-en, phone-dark-zh-TW. English and zh-TW use different fixture agents.

Run from a dev checkout: `REPO=$PWD OUT=<dir> PW_DIR=$PWD MATRIX=<cases> npx tsx <this folder>/src/chat.mts`.

Not pictured: Discord and Telegram, the Needs you item, the reminder, a refused press, the expired state.
