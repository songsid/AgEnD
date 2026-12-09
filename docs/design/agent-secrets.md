# Give an agent a secret (M-4302)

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

- **Folder.** The agent's working folder, the realpath that `workspaceRoot()` gives, then `secrets/`. The `secrets/`
  folder is created with mode 0700. It is refused if it is a symlink, isn't a directory, or isn't owned by the fleet's
  user (lstat). On first creation it gets `secrets/.gitignore` containing `*`, so a working folder that is a git repo
  never commits a secret (the rule also covers the `.gitignore` itself).
- **Name.** It must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, is case-sensitive, and can't be `.gitignore` (the
  leading-character rule already ensures this). A name never becomes part of a path beyond `secrets/<name>`.
- **Value.** 1–4000 characters of valid UTF-8 with no NUL. It is stored exactly as given: no trimming and no newline is
  added. 4000 is Discord's TextInput limit, so all three surfaces accept the same values.
- **Write.** A temp file `secrets/.<name>.<random>.tmp` is opened with `O_CREAT|O_EXCL|O_NOFOLLOW` and mode 0600, then
  written, fsynced and renamed over `secrets/<name>`. Rename replaces a symlink entry rather than following it. The mode
  is checked again after the rename, the same check `writeSecretFile` makes. A failure removes the temp file and
  reports a fixed reason without the value or the raw filesystem error.
- **Replace.** If `secrets/<name>` exists and `replace` isn't set, the result is `exists` and nothing is written. The
  caller asks the person and sends again with `replace: true`.
- **What the agent gets.** One fleet message, delivered as the person (`deliverHumanToInstance`, the same path as a web
  chat message), with this text:
  `🔒 <person> saved the secret "<name>" for you at <path>. Use it from the file, for example $(cat <path>) in a command. Don't print it, echo it or put it in a message.`
  That line is what history, the echo, the search index, the activity log and the human receipt hold. Nothing else is
  recorded.
- **What 0600 protects against.** Other OS users on the computer. It doesn't separate agents of the same fleet: they
  run as the same user. Agents that share a working folder share `secrets/`. The note on the agent page says this
  (§3).

## 2. Send from the web composer (P1)

- **Entry.** A 🔒 "Send a secret" item next to the attach button in the composer. It opens a small dialog with Name and
  Value fields. Value is `type=password` with `autocomplete=off` and `spellcheck=${false}`, and has a show/hide toggle.
- **Who may use it.** Only a request whose web authority is `web-verified` (an admin session on its own surface),
  reached either locally or over the named link. The quick link and guests are refused (403 `secret_not_allowed`). The
  route asks the same `evaluateWebAuthority` the chat send asks. It adds only the quick-link refusal, because a
  temporary link is the wrong place to type a credential.
- **Route.** `POST /ui/secrets` with `{instance, name, value, replace?, clientId}`. It is its own endpoint and doesn't
  go through `/ui/send` or the outgoing queue, so a value is never stored for retry. The route:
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

- `GET /ui/secrets?instance=` lists the names with the time each was saved. Values are never returned.
- Each row has Replace, which opens the same dialog with the name locked, and Delete
  (`DELETE /ui/secrets {instance, name}`, after a confirmation). Delete removes the file and tells the agent in one
  line: `🔒 <person> deleted the secret "<name>".`
- The same authority as §2 applies. The note under the block says the files are readable by this computer's user and by
  every agent that works in this folder.

## 4. Ask: the agent requests a secret (P2, P3)

### 4.1 The reply-tool mode

`reply` takes `secret_request: { name, for }`.

- `for` is the person's `#ID` from a message header in this chat.
- It can't be combined with `buttons`, `poll` or `stickers`.
- The person must be someone who may already talk to this agent here (a fleet admin or an allowlisted user on this
  platform). Otherwise the call is refused with `secret_request_person`.
  - Threat: an agent that has been prompt-injected asks a bystander in a shared channel for a credential.
- The card says which agent asks, for what name, and where it will be saved. The agent's reply text appears above it.
- The pending request is `{id (128-bit random), instance, name, person, chat, expires}`. It lives 15 minutes, can be
  answered once, and is held in memory. A restart ends it, the card then says the request ended, and the agent can ask
  again.
- On an answer: the saver (§1, with `replace: true`, because the agent asked by name), then the §1 line. The card is
  edited to "<person> saved "<name>"". When it expires, the card is edited to "This request ended" and the agent gets
  `🔒 <person> didn't answer the request for "<name>".`

### 4.2 Web (P2)

- The card shows an inline masked input and a Save button only in sessions whose person is `for`. Everyone else sees
  "Waiting for <person>".
- `POST /ui/secret-request {instance, id, value}` checks that the session's person is `for` and that the authority is
  §2's. The id travels in the body, never in a URL.
- A request posted in Discord or Telegram shows the read-only "Waiting for <person>" line in the web chat. The person
  answers where they were asked, because linking a web account to a Discord or Telegram account is out of scope.

### 4.3 Discord (P2)

- The card has one button, `Enter secret`, with custom id `sr:<id>`. The button handler today calls `deferUpdate()`
  first (`discord.ts` interactionCreate). `sr:` buttons branch before that, because a modal has to be the
  interaction's first response.
- A press from someone other than `for` gets an ephemeral "This request is for <person>.".
- A press from `for` opens `showModal` with one short-style TextInput (label = the name, required, max 4000).
- The modal submit (`srm:<id>`) is handled by a new `isModalSubmit()` branch. It runs the saver, then replies with an
  ephemeral "Saved.". The modal content is never posted.
- Discord has no password masking in modals. The value is visible on the person's own screen while they type, and it
  passes through Discord's servers.

### 4.4 Telegram (P3)

Telegram has no modal and no masked input in chat.

- **Group chat.** The card's URL button opens `https://t.me/<bot>?start=sr_<id>` (the start parameter allows `A–Z a–z
  0–9 _ -`, up to 64 characters). Anyone can see the id. It grants nothing on its own, because the redemption checks
  the Telegram user id.
- **In the DM.** `/start sr_<id>` from `for` asks: "Send the value for "<name>" as your next message. I'll delete it
  once it's saved."
  - The person's next private message within 10 minutes is taken before `handleInboundMessage` logs, screens, indexes
    or delivers anything. This is the same place as the #4145 login-token screen.
  - The value goes to the saver, then the bot calls `deleteMessage` on it (bots may delete incoming private messages
    within 48 hours) and confirms.
  - If the delete fails, the confirmation asks the person to delete the message themselves.
  - Telegram keeps the message on its servers until it is deleted.
- **A request made in the DM itself.** The button is a callback that asks directly.
- **Alternative.** A Telegram Mini App form with a real masked input, served over the named link. It needs a
  published HTTPS web link and `initData` validation, so it waits for demand.

## 5. Risks

- **The agent prints the value.** The line tells it not to, and the value isn't in its context unless it reads the
  file. Nothing can enforce this. An agent that `cat`s the file puts the value in its own transcript.
- **Shared folders.** Agents that share a working folder share `secrets/` (§1).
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
  - mode 0600 and folder 0700;
  - symlinked `secrets/` and a symlinked target are refused or replaced safely;
  - `exists` without replace;
  - the `.gitignore` is written once.
- Route:
  - quick link, guest and non-admin are refused;
  - the value is absent from `web-chat.json`, the search index, the activity log, the receipts and every response;
  - `clientId` dedupe works.
- UI:
  - the dialog;
  - the replace confirmation;
  - the agent page list and delete.
