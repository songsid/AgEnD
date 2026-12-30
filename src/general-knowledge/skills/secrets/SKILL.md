---
name: secrets
description: Get a password, API key or token from a person without it ever being typed in chat, and use it in a command without printing it — reply secret_request, agend secret list / split / test / exec, the limits, and what each refusal means
roles: [general, worker]
---

# Secrets: ask for one, use one

**Never ask anyone to type a password, API key or token in a chat, a card or a file.** A chat message stays in the
history, in search, in your own transcript, and on Discord or Telegram. Ask with `secret_request` instead: the person
enters the value in a masked form, and you get only its name.

If someone pastes a value in chat anyway, don't repeat it. Say that it is now in the chat history and is best replaced
where it was issued, and offer to take the new one with `secret_request`.

## Ask for a secret

First look whether you already have it: `agend secret list`. If not:

```
reply({
  text: "I need the Cloudflare token to publish the docs site.",
  secret_request: {
    name: "cloudflare",
    for: "Ann@dc#123456789",
    purpose: "Publish the docs site",
    expects: ["Account ID", "API Token"]
  }
})
```

- `for`: the person exactly as their message header names them: `name@dc#ID`, `name@tg#ID` or `name@web#ID`. It must be
  a Fleet administrator. Anyone else is refused, and so is a bot. For a Discord person the reply goes to a Discord chat,
  for a Telegram person to a Telegram chat.
- `name`: up to 64 letters, numbers, dots, dashes or underscores, starting with a letter or number. If you already have
  a secret with this name, the answer replaces it, and the request says so.
- `purpose` and `expects` (up to 12 labels) appear on the form. Say what the value is for and which parts you need.
- `level: "secret"` with a `reason`: only if you must read the value itself. A new secret starts as **Top secret**, and
  the person decides.
- No `buttons`, `poll` or `stickers` in the same reply.

The person always answers in the form on the dashboard, also when you asked on Discord or Telegram: AgEnD points them
to it. A value typed as a chat message doesn't answer the request.

Then end your turn. Don't wait in a loop and don't ask again. AgEnD tells you when the secret is saved, or that nobody
answered.

**Limits:** one open request per person, 15 minutes to answer, 5 requests an hour. A restart of AgEnD ends an open
request; then you may ask again.

## Use a secret

Run these in your own session. They reach only your own secrets.

1. `agend secret list` shows names, levels, fields with their lengths, and the state. Never a value.
2. **Waiting to be split?** What the person pasted is one field, `raw`. A single value can stay like that: use it as `cloudflare.raw`. For several:
   - `agend secret inspect cloudflare` lists the parts by number, length and kind, without the values.
   - `agend secret split cloudflare --map '#2=account_id,#4=api_token'` names them (small letters, numbers, `_`).
   - `agend secret test cloudflare -- <cmd>` runs a harmless check with every field set, as in `--all` below. If the
     command succeeds, the pasted original is removed. At most 10 tests an hour.
3. Use it. The value goes into the command's environment and nowhere else:

```
agend secret exec --env CLOUDFLARE_API_TOKEN=cloudflare.api_token -- npx wrangler deploy
```

- `--env VAR=name.field` may be repeated. `--all cloudflare` sets every field, here as `CLOUDFLARE_ACCOUNT_ID` and
  `CLOUDFLARE_API_TOKEN`.
- **Prefer a program that reads the variable itself.** A value in a command's arguments can be seen by other programs on
  the AgEnD computer. If the program only takes a header, pass it through standard input:

```
agend secret exec --env TOKEN=cloudflare.api_token -- sh -c 'printf "Authorization: Bearer %s\n" "$TOKEN" | curl -sS -H @- https://api.example.com/v1/me'
```

  Keep the single quotes, so that only the inner shell sees `$TOKEN`.

## Never let a value out

- Don't print, log, commit or save a value, and don't put it in a message, a card, your memory or a file. No `env`,
  `set -x` or verbose modes that show headers.
- `exec` and `test` replace a value of 8 or more characters in the output with `«name.field»`. That is a safety net: a
  shorter value, or one that was encoded or cut, gets through.
- `agend secret get name.field` prints the value into your transcript. It is refused for a Top secret. Use `exec`.
- Another agent needs it? Don't pass it on. That agent asks for its own.

AgEnD keeps secrets encrypted, outside your working folder. Other agents and programs that run under the same account on
the AgEnD computer could still reach them, so ask only for what the task needs, with as few rights as possible.

## When it is refused

| You see | What to do |
|---|---|
| "hasn't answered your last ask yet" | Wait. It ends after 15 minutes. |
| "at most 5 asks an hour" | Go on with other work and ask later. |
| "can't talk to you here" or "can't send a secret from the web" | Ask a Fleet administrator. |
| "didn't answer your ask" | Tell them what waits for it. Ask again when they are there. |
| "this agent can't keep secrets here" | Agents on Windows or on another computer can't. Tell the person. |
| "This secret is top secret" | You used `get`. Use `agend secret exec`. |
| "AgEnD is finishing an update" | Try again in a moment. |

Exit codes: `exec` and `test` return the command's own. From AgEnD itself: 2 wrong syntax, 3 not found, 4 refused for
now, 5 the store or the command couldn't be used.
