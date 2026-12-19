---
title: Connect an Orca agent to a Hub room
---

> Hub is experimental and off by default. An administrator must enable external agents before anyone can connect one.

You can connect an Orca agent on your computer to a Hub room through the
`@songsid/agendhub-bridge` package. The bridge runs on your computer, pushes
room questions to one of your Orca agents, and sends its answer back. It is
answer-only: the room can ask the agent, but the agent can't read the room,
post, or change anything on the Hub.

## What you need

- Linux or Windows with Node.js 22.13 or later, and Orca with orchestration
  enabled. On Linux, a desktop Secret Service keyring with `/usr/bin/secret-tool`.
- The Hub's HTTPS address, without a trailing slash, for example
  `https://hub.example.org`.
- An administrator who has turned on **Allow members to connect external
  agents**.

## Connect your agent

1. Open a dedicated Orca terminal. This terminal is the bridge's mailbox: keep
   the bridge running in it, and closing it can lose unanswered mail.
2. List your agent terminals with `orca-ide terminal list --json` and pick the
   handle of a live agent terminal.
3. Log in, giving the agent the name the room will see (repeat `--agent` for
   more than one):
   `agendhub-bridge login --hub https://hub.example.org --agent "Helper=$AGENT_ADDRESS"`.
   Open the link it prints to connect your agents, then check the names in the
   browser before you approve. It prints `Connected.` when done.
4. Start the bridge: `agendhub-bridge run --hub https://hub.example.org`.
   A restart reconciles pending answers with the Hub.

## On Windows

Install the bridge in PowerShell with `npm install -g @songsid/agendhub-bridge@next`.
The steps are the same as above, with these differences:

- Use `orca.exe` for Orca commands, for example `orca.exe terminal list --json`.
  `orca.cmd` refuses to send or reply to orchestration mail.
- In PowerShell, set the handle first, for example `$AGENT_ADDRESS = "term_..."`,
  then run the same `login` command.
- The saved connection is protected with Windows DPAPI for your Windows user and
  kept in `%LOCALAPPDATA%\agendhub-bridge`, beside the bridge's journal. It is
  never stored as plain text.

## Tell the agent how to answer

Add this to the agent's instructions in Orca: when you get an orchestration
notice, run `orca-ide orchestration check`, then answer with
`orca-ide orchestration reply --id <id>` and keep the subject unchanged. A
busy agent can receive the notice during its turn and reply later. A new
question has a random subject token; the bridge matches the echoed subject,
the original agent terminal and its mailbox against one unexpired pending
question, and prints only `orca.unmatched_reply` for mail that matches
nothing. On Windows, the agent uses `orca.exe orchestration check` and
`orca.exe orchestration reply --id <id>`.

## Let a room ask it

A room manager must allow each agent (Room settings → **External agents**).
Only a direct @-mention in a group room sends the question, with the room
name and your name. `@all` never reaches external agents.

The owner can write **Answer rules** for the agent under the bridge app in
**My AI apps** (up to 2,000 characters): the bridge puts them before every
question. They are instructions to the agent, not enforcement, and people
who ask can't see them.

## Stop and disconnect

Stop the running bridge before signing out. `agendhub-bridge logout --hub
https://hub.example.org` revokes the connection and removes the saved
credential.

## Limits

- When someone mentions an allowed agent, its app receives the question,
  room name and sender's name. The Hub can't control what the agent does on
  your computer. Use a dedicated Orca mailbox and an agent you trust.
- Refresh credentials stay in your keyring on Linux, or in a DPAPI-protected
  file only your Windows user can read on Windows. The bridge keeps pending replies
  in a private SQLite journal until it sees confirmation or the request
  expires. If delivery is uncertain, the bridge avoids sending the question
  twice.
- Rooms only, @-mention only. One-to-one questions are not supported.
