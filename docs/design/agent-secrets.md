# Give an agent a secret (M-4302)

## Current dashboard flow

Send a secret and a reply to a secret request use the same masked, multiline dashboard form. New values
start at Top secret. A request can show a purpose, expected field labels and a reason for suggesting
Secret. The person chooses. Replacing a value can preserve or increase its protection. Only its saver
can explicitly confirm a lower level on the agent page, against the version they saw.

Discord and Telegram direct the named administrator to the dashboard chat. A live, configured HTTPS
hostname allows a direct button. Otherwise a private notice explains where to open the form.
The dashboard checks the verified session and the requested account. The older modal and private
message flows below are historical.

## Original design

The encrypted store that superseded this design keeps records outside the workspace. Other agents and programs running
as the Fleet's operating-system account can access them. See [the current security model](../SECURITY.md).

A person hands an agent a value such as an API token. The value is saved to a private file in the agent's folder, and the
agent gets only the name and path. The value never enters web chat history, the channel echo, search, logs or the
agent's message. There are two ways in:

- **Send:** the person starts it from the web chat composer (§2).
- **Ask:** the agent asks for one with the reply tool, and only the named person can answer (§4).

Phases, each its own PR reviewed by Fable:

| Phase | Scope |
|---|---|
| P1 | The saver (§1), the composer Send (§2), the agent page list with replace and delete (§3) |
| P2 | Ask: the reply-tool mode, its card on the web and on Discord (§4.1–§4.3) |
| P3 | Ask on Telegram (§4.4) |

## 1. The saver (shared by every path)

`saveAgentSecret(instance, name, value, {replace})` is the only writer.

- **Folder.** The agent's working folder, the realpath that `workspaceRoot()` gives, then `.agend-secrets/`. This is
  AgEnD's own folder, not `secrets/`, which projects often have and sometimes track in git. It is created with mode
  0700 and a marker file, `.agend-folder`. It is refused if it is a symlink, isn't a directory, isn't owned by the
  fleet's user, has group or other mode bits (a WSL folder on /mnt/c shows 0777), or has no marker (AgEnD didn't make
  it).
  - **`.gitignore`.** Every write checks that `.agend-secrets/.gitignore` holds exactly `*`, and writes it again (by
    rename) when it doesn't. A working folder that is a git repo then never commits a secret.
  - **The name keeps "secret".** The workspace viewer (`workspace-file-policy.ts`) hides any path part containing
    "secret". That is the only rule keeping a value out of Files, Changes and Follow, so a test pins it.
- **Name.** It must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` and is case-sensitive. It is never a dotfile (the
  `.gitignore`, the marker and temp files can't be named), and it never becomes more of a path than
  `.agend-secrets/<name>`. The person's display name is never part of it.
- **Value.** 1–4000 characters of valid UTF-8 with no NUL. It is stored exactly as given: no trimming and no newline is
  added. 4000 is Discord's TextInput limit, so all three surfaces accept the same values.
- **Write.**
  1. A temp file `.agend-secrets/.<name>.<random>.tmp` is opened with `O_CREAT|O_EXCL|O_NOFOLLOW` and mode 0600, then
     written and fsynced.
  2. It is put in place:
     - **New name:** hard-linked to `<name>`. A link never replaces an existing name, so two saves can't both win. On
       a filesystem without hard links: check, then rename.
     - **Replace:** renamed over `<name>`. Rename replaces a symlink entry rather than following it.
  3. The file in place must be a regular file, owned by this user, with no group or other bits. Otherwise it is
     removed and the save fails closed.

  Every failure removes the temp file and reports a fixed code, never the value or a filesystem message. Temp files
  older than an hour (left by a save that died) are removed when the saver runs.
- **Replace.** If `.agend-secrets/<name>` exists and `replace` isn't set, the result is `exists` and nothing is written. The
  caller asks the person and sends again with `replace: true`.
- **What the agent gets.** One fleet message, delivered as the person (`deliverHumanToInstance`, the same path as a web
  chat message), with this text:
  `🔒 <person> saved the secret "<name>" for you at <path>. Use it from the file, for example "$(cat '<path>')" in a command. Don't print it, echo it or put it in a message.`
  That line is what the chat's history, the search index, the activity log and the human receipt hold. Nothing else
  is recorded. It isn't echoed to the channel.
- **What 0600 protects against.** Other OS users on the computer. It doesn't separate agents of the same fleet: they
  run as the same user. Agents that share a working folder share `.agend-secrets/`. The note on the agent page says
  this (§3).

## 2. Send from the web composer (P1)

- **Entry.** A 🔒 "Send a secret" item next to the attach button in the composer. It opens a small dialog with Name and
  Value fields. Value is `type=password` with `autocomplete=off` and `spellcheck=${false}`, and has a show/hide toggle.
- **Who may use it.** Only a request whose web authority is `web-verified`: an admin session, its account's
  authorization current, over any listener the verified-authority policy allows. The route asks the same
  `evaluateWebAuthority` the chat send asks.
  - Refused: guests, unverified sessions, the CLI's header token and non-admins (403).
  - Not refused: the quick link. An admin verified there can already chat with an agent that has a shell. Refusing the
    masked path would only push them to paste the token into the chat.
- **Route.** `POST /ui/secrets` with `{instance, name, value, replace?, clientId}`. It is its own endpoint and doesn't
  go through `/ui/send` or the outgoing queue, so a value is never stored for retry.
  - It goes through the same write gate as `/ui/send` (same origin, the session's CSRF value).
  - The body is capped at 16 KiB. A too-large, unreadable or non-object body is answered `400 invalid_body`, and its
    content is never logged or echoed.

  The route:
  1. parses the body;
  2. checks authority;
  3. calls the saver;
  4. delivers the line;
  5. answers `{ok, name, path}`, or `409 {error:"exists"}`, or a fixed error.

  A repeated `clientId` within 10 minutes answers the first result, so a double click doesn't turn into "exists". The
  value is dropped from memory when the handler returns. Error answers and logs never contain the body.
- **The dialog.** On `exists` it asks "Replace the saved secret "<name>"?" and resends with `replace: true`. On success
  it closes, and the chat shows the delivered line like any other sent message.

## 3. Manage from the agent page (P1)

Details & settings → Workspace gets a "Secrets" block that reads and writes on its own, like the connectors row.

- `GET /ui/secrets?instance=` lists the names with the time each was saved. Values, dotfiles and temp files are never
  returned.
- Each row has Replace, which opens the same dialog with the name locked, and Delete
  (`POST /ui/secrets/delete {instance, name}`, after a confirmation). Delete removes the file and tells the agent in one
  line: `🔒 <person> deleted the secret "<name>".`
- The same authority as §2 applies. The note under the block says the files are readable by this computer's user and by
  every agent that works in this folder.

## 4. Ask: the agent requests a secret (P2, P3)

### 4.1 The reply-tool mode

`reply` takes `secret_request: { name, for }`.

- `for` is the person as their message header names them: `name@dc#ID`, `name@tg#ID` (§4.4), or `name@web#ID`
  (`@web:v` / `@web:g` are accepted as `@web`). `text` is still required: it is shown above the ask's line.
- It can't be combined with `buttons`, `poll` or `stickers`.
- A Discord person must be someone who may already talk to this agent there (a fleet admin or an allowlisted user,
  never a fleet bot; a ClassicBot room gives its members no exception), and the reply must go to Discord. Otherwise the call is refused with a plain-language reply error.
  - Threat: an agent that has been prompt-injected asks a bystander in a shared channel for a credential.
- The card says which agent asks, for what name, and where it will be saved. The agent's reply text appears above it.
- **Limits.** One pending request per (instance, person), and at most 5 asks per agent an hour. This stops an agent
  that loops, or has been injected, from spamming cards.
- **If the name is saved already.** The card says it replaces the saved `<name>`, so an injected ask can't quietly swap
  out a working token.
- The pending request is `{id (128-bit random), instance, name, person, chat, expires}` (src/secret-requests.ts). It
  lives 15 minutes, can be answered once (a second submit while the first saves is refused), and is held in memory. A
  restart ends it: its Discord button then answers "This ask has ended." (the card itself is not edited, since the
  message id was in memory), and the agent can ask again.
- On an answer: the saver (§1, with `replace: true`, because the agent asked by name). The agent gets a system notice
  in the ask's chat (the poll-results path): `🔒 <person> saved the secret "<name>" you asked for at <path>. …`. The
  card is edited to "<person> saved "<name>"". When it expires, the card is edited to "This ask for "<name>" ended."
  and the agent gets `🔒 <person> didn't answer your ask for the secret "<name>" within 15 minutes.`
- The example command in the agent's lines quotes the path as one shell word (`'…'\''…'`), so a `'` in the path is
  safe (Fable, P1 review).

### 4.2 Web (P2)

- A web person is `{adapterId: "web", userId}`, where `userId` is the id a web message header carries (the signed-in
  account's platform user id). A web ask made from a Discord topic adds "Answer it in the web chat." to the Discord line.
- The card (chat-thread.js; its strings registered by panel-chat.js, its consumer) shows a masked input
  (`type=password`, `autocomplete=off`) and Save in every non-guest session, with "Only <person> can answer.". The
  server decides: `POST /ui/secret-request {instance, id, value}` (16 KiB cap) needs §2's web-verified authority, and the
  session's person must be `for`; otherwise 403 `secret_request_not_for_you`. An ended ask is 410, a bad value 400.
  The id travels in the body, never in a URL. Save empties the field after a save; the value is never kept on the page.
- A guest's page shows "Only <person> can answer." with no field.
- The ask is live only: it rides the reply's SSE message and the history's copy, the `secret_request` event moves it to
  saved or ended, and web-chat.json never stores it (a restart drops it, like reply buttons).
- A request posted in Discord shows the read-only "Waiting for <person> to answer in Discord." in the web chat. The
  person answers where they were asked.

### 4.3 Discord (P2)

- The card has one button, `Enter secret`, with custom id `sr:<id>`. The button handler today calls `deferUpdate()`
  first (`discord.ts` interactionCreate). `sr:` buttons branch before that, because a modal has to be the
  interaction's first response.
- A press from someone other than `for` gets an ephemeral "This ask is for <person>.". With no fleet listener the press
  is acknowledged (`deferUpdate`) so Discord shows no failure.
- A press from `for` opens `showModal` with one short-style TextInput (label = the name, required, max 4000).
- The modal submit (`srm:<id>`) is handled by a new `isModalSubmit()` branch. It sits before any generic interaction
  logging. Nothing serializes `interaction.fields` or the modal's components, including discord.js debug output. It defers an ephemeral reply, hands
  `{id, userId, value}` to the fleet's listener only, and edits in the outcome ("Saved "<name>". The agent was told
  where it is." or the refusal). The modal content is never posted.
- Discord has no password masking in modals. The value is visible on the person's own screen while they type, and it
  passes through Discord's servers.

### 4.4 Telegram (P3)

Telegram has no modal and no masked input in chat, so the value is sent in the person's private chat with the bot.

- **Who.** `for` is `name@tg#ID`, and the reply must go to Telegram. The person passes the same check as on Discord: a
  fleet admin or someone the bot's connection lets speak, never a fleet bot, with no ClassicBot-room exception.
- **In a group.** The reply's **Enter secret** is a URL button to `https://t.me/<bot>?start=sr_<id>` (the start
  parameter allows `A–Z a–z 0–9 _ -`, up to 64 characters). Anyone can see the id. It grants nothing on its own,
  because starting checks the Telegram user id against the ask's person. If the bot's username isn't known yet, the
  reply is refused with a plain error.
- **In the person's private chat.** The reply's button is a callback (`sr:<id>`) that starts the same way.
- **Starting.** `/start sr_<id>` (or the button) from that person, in their private chat, gets: "Send the value for
  "<name>" as your next message. I'll delete it once it's saved." with a Cancel button (`srx:<id>`). Anyone else is
  told whose ask it is. The deep link is taken by the adapter and never becomes a message.
- **The capture.** It takes only the person's next plain-text private message that doesn't start with `/`, within
  10 minutes.
  - A command ends it ("Stopped waiting for "<name>". Nothing was saved.") and then goes on as usual. Cancel ends it
    the same way. The ask itself stays open until its 15 minutes are up, so the person can start again.
  - Anything else (a photo, a sticker) goes on as usual, and the capture stays.
  - The capture also ends when the ask ends (answered elsewhere, or expired).
  - The update is taken in the adapter's first middleware, right after the update-id dedup and the bot's own-message
    skip: before the downtime handling, every handler and `handleInboundMessage` (its logging, screening, search index
    and delivery). It is never emitted as a message.
  - The value goes to the saver (`answerSecretRequest`, the same exact-person check as the other paths). Then the bot
    calls `deleteMessage` on it (bots may delete incoming private messages within 48 hours) and confirms.
  - If the delete fails, the confirmation asks the person to delete the message themselves.
  - Telegram keeps the message on its servers until it is deleted.
  - A capture lives in the adapter's memory only. After a restart nothing is captured, and the next message is
    ordinary.
- **Alternative.** A Telegram Mini App form with a real masked input, served over the named link. It needs a
  published HTTPS web link and `initData` validation, so it waits for demand.

## 5. Risks

- **The agent prints the value.** The line tells it not to, and the value isn't in its context unless it reads the
  file. Nothing can enforce this. An agent that `cat`s the file puts the value in its own transcript.
- **Shared folders.** Agents that share a working folder share `.agend-secrets/` (§1).
- **Request phishing.** It is limited to people who already talk to the agent here. The card names the agent and the
  destination path. Requests expire in 15 minutes and are one-shot.
- **Retries.** The value is never queued for retry and is never part of an error. A lost answer means the person sends
  again.
- **Native Windows agents.** File modes don't apply. The saver refuses with `secret_not_supported` until there is an
  ACL design.

## 6. Tests (P1)

- Saver:
  - name rules;
  - value limits;
  - exact bytes;
  - mode 0600 and folder 0700 with its marker;
  - a symlinked folder, a folder without the marker and a group- or other-readable folder are refused;
  - a symlinked target is replaced, never written through;
  - `exists` without replace;
  - the `.gitignore` is written again when changed;
  - stale temp files are swept.
- The workspace viewer lists `.agend-secrets` only as hidden, and refuses to list it, open a file in it or diff one.
- Route:
  - guests, unverified sessions, the header token and a write without CSRF are refused;
  - on the good path and every error path (too large, bad JSON, bad name, bad value, unknown or Windows agent), a
    canary value is absent from what the agent is handed, the chat's events and history, the activity log, the logs
    and every response;
  - `clientId` dedupe works.
- UI:
  - the dialog;
  - the replace confirmation;
  - the agent page list and delete.
