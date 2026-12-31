---
title: 'Connect Muse to your AgEnD personal assistant'
description: Create a token, add the MCP connector in Muse, run the two-way helper, and exchange messages and files both ways.
---

Connect your personal assistant (for example Muse) to this Fleet's agents. Then you can ask Muse to talk to an agent, an agent can send you text and files, and Muse can send files back and post directly — all under your name.

You create the token on the AgEnD computer's local dashboard, or over the fixed link as a verified administrator with your own Discord or Telegram account. Muse uses it over this Fleet's fixed link.

[Setup guide for AI assistants](../assistant-setup/)

## 1. Create a token

Open **Settings → Access & security → Personal assistant**. Press **Create token**, give it a **Name**, and press **Create**. **Copy it now. It won't be shown again.**

The token is bound to the administrator who created it: messages sent with it count as yours. If you lose the secret, revoke the token and create a new one.

## 2. Add the MCP connector in Muse

Use your fixed link's address plus `/mcp/fleet`. Muse can't reach a localhost address. In Muse, add this address and token as a custom connector.

Set the fixed hostname first in **Settings → Access & security → Public & sharing** (**Fixed public hostname**); the Personal assistant card then shows the cloud address to use.

To check the connection, ask Muse to list your agents (`list_agents`). To talk to one, ask Muse to send it a message (`send_message`; without an agent, General answers) and read the answer back (`read_answer`). Short replies come straight back, and longer work is handed off and read back later.

## 3. Run the helper for two-way messaging

The MCP connector alone does not wake the assistant: Muse only acts when you talk to it. For messages that start on the Fleet side, run the WebSocket helper on the assistant computer. That computer needs AgEnD installed. From an npm install:

```sh
set +x
umask 077
queue=$(mktemp -d)
read -rsp 'Token: ' token; echo
printf '%s' "$token" | node "$(npm root -g)/@songsid/agend/dist/connect/assistant-daemon.js" https://YOUR_HOST "$queue"
unset token
```

(From a checkout, use `node dist/connect/assistant-daemon.js` instead.) Use a new private directory, pass the token on standard input, and use the fixed-link origin as the address (no `/mcp/fleet` path). Wait for the `ready` signal. Each `pending` line after that means one message stored locally.

Only one assistant connection per Fleet at a time. To switch to another token, revoke the old token in **Settings → Access & security → Personal assistant** first: stopping the helper doesn't release the subscription. If another token holds the subscription, the helper refuses with "Another token is connected to the personal assistant inbox."

A `pending` line proves the Fleet saved the message, not that Muse read it. The assistant side needs an integration that reads each message and removes it only after handing it to the session.

## 4. Let agents and rooms reach the assistant

Any agent can send you text and up to five files from its working folder with the `send_to_assistant` tool (or `agend-agent send-to-assistant "text" [relative paths…]`), using relative paths. Hidden files (names starting with a dot) can't be attached. Agents on a remote computer or a Windows runtime can send text only. ClassicBot rooms can use it too; their files are limited to inbox and scratch paths.

A queued result means the Fleet saved the message. It does not confirm that the assistant read it — that needs the helper in step 3 and an integration that consumes the message.

## 5. Send files and post from the assistant

From the assistant side, over the helper connection, Muse can send a message with files to an agent (up to five files, 25 MiB in total), and the agent starts working on a reply. Agents on a remote computer or a Windows runtime can't receive files: a send with files to them is refused. It can also post directly: to an agent's web chat (`web:<agent>`, dashboard only), an agent topic (`topic:<agent>`), General (`general`), or a ClassicBot room (`room:<instance>`). `general` reaches General only when the Fleet has exactly one General agent; with two, the send is refused. The last three go to the Discord or Telegram chat and need web echo on there — rooms use their own echo setting. A direct post appears in the chat without making the agent reply.

Everything from the assistant shows as sent by you via Muse; channel copies carry a `[via assistant]` tag. The assistant's messages carry no human approval: they can never approve actions.

Sends are one at a time. If the outcome is uncertain, check the destination before sending again — a retry with identical input returns the recorded outcome, while a changed request is refused.

## Limits

- Up to five files per message, 25 MiB combined (your Fleet's lower upload limits apply when set).
- Text up to 16,384 characters per message.
- One assistant connection per Fleet at a time; to switch, revoke the old token. Revoking disconnects the MCP connector and the helper at once. Removing the connector in Muse leaves the token valid, so revoke it here too.

## FAQ

**Muse doesn't react to a pending message. Is something broken?**
No. The connector only answers when you talk to Muse, and the helper only stores messages locally. Something on the assistant side must read each message and hand it to the session.

**I started the helper with a new token and got "Another token is connected".**
Revoke the old token in **Settings → Access & security → Personal assistant**, then connect the new one.

**Can the assistant approve a permission prompt for me?**
No. Assistant messages can never approve actions.

**Do direct posts wake the agent?**
No. A post appears in the chat, and only a `send_message` makes the agent reply.

**Which chats can the assistant post to?**
A `web:` post appears in the agent's web chat on the dashboard. A `topic:`, `general`, or `room:` post goes to the Discord or Telegram chat — the agent's topic, General, or the room's channel — and needs web echo on (rooms use their own echo setting). No other destinations.
