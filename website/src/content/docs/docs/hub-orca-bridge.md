---
title: Connect an Orca or herdr agent to a Hub room
---

> Hub is experimental and off by default. An administrator must enable external agents before anyone can connect one.

You can connect a local Orca or herdr agent on your computer to a Hub room
through the `@songsid/agendhub-bridge` package. The bridge runs on your
computer, delivers room questions into your agent, and sends its answer back.
It is answer-only: the room can ask the agent, but the agent can't read the
room, post, or change anything on the Hub.

> **Safety:** Hub questions are typed straight into your local agent. Neither
> Orca nor herdr limits what the agent does with these questions, so connect a
> dedicated agent that is read-only or sandboxed (for example, a read-only mode
> in a separate worktree without deploy or secret credentials).

## What you need

- Linux or Windows with Node.js 22.13 or later, and either **herdr** (`v0.9.5`
  or later) or **Orca** (`v1.4.315` or later for direct chat delivery, or Orca
  with orchestration enabled for terminal agents). On Linux, a desktop Secret
  Service keyring with `/usr/bin/secret-tool`.
- The Hub's HTTPS address, without a trailing slash, for example
  `https://hub.example.org`.
- An administrator who has turned on **Allow members to connect external
  agents**.

## Install the bridge

On Linux and Windows, install it first: `npm install -g @songsid/agendhub-bridge@next`.

## Connect a herdr agent

herdr agents receive Hub questions directly over herdr's local socket, readable
only by your user (nothing goes on command arguments):

1. Find your live agent pane ID (for example `w1:p1`) or unique agent name
   with `herdr agent list`.
2. Log in with `--driver herdr`, giving the agent the name the room will see
   (repeat `--agent` for more than one):
   `agendhub-bridge login --driver herdr --hub https://hub.example.org --agent "Helper=w1:p1"`.
   Open the link it prints, review the names in the browser before approving,
   and wait for `Connected.`.
3. Start the bridge:
   `agendhub-bridge run --driver herdr --hub https://hub.example.org`.

The bridge delivers a question only when the agent is `idle` or `done`; it
queues while `working` and waits while `blocked` (never bypassing approval
dialogs or pasting into a raw shell). Control characters are removed from the
whole message before it is sent. Each question carries a single-use reply
token: the agent answers once by sending its reply on stdin, never on the
command line, to `agendhub-bridge reply --token <token>`.

## Connect an Orca chat agent

For native Orca chat agents (Orca `1.4.315` or later), the bridge talks over
Orca's local runtime socket (`agent send` → `agent wait` → `agent read`) with
nothing on command arguments:

1. List agents with `orca-ide agent list --json` and pick a `kind: "chat"`
   session address (`orca_session_id:<id>`).
2. Log in (no dedicated Orca terminal is needed for chat-only agents):
   `agendhub-bridge login --hub https://hub.example.org --agent "Helper=orca_session_id:<id>"`.
3. Start the bridge:
   `agendhub-bridge run --hub https://hub.example.org`.

The bridge persists each request ID before sending, accepts only a reply marked
as the agent's own (`turn: "own"`), never publishes a shared reply, and never
auto-retries an uncertain write.

## Connect an Orca terminal agent (`term_...`)

Orca terminal agents still get a "you have 1 message" notice, and the agent
then reads and answers it with `orca-ide orchestration` (until Orca can read
prompt text from a file). Because the agent only gets a notice, it needs the
extra instruction in step 5 so it checks its mailbox and replies:

1. Open a dedicated Orca terminal. This terminal is the bridge's mailbox: keep
   the bridge running in it, and closing it can lose unanswered mail.
2. List your agent terminals with `orca-ide terminal list --json` and pick the
   handle of a live agent terminal.
3. Log in:
   `agendhub-bridge login --hub https://hub.example.org --agent "Helper=$AGENT_ADDRESS"`.
4. Start the bridge:
   `agendhub-bridge run --hub https://hub.example.org`.
5. Add this to the terminal agent's instructions in Orca: when you get an
   orchestration notice, run `orca-ide orchestration check`, then answer with
   `orca-ide orchestration reply --id <id>` and keep the subject unchanged.

## On Windows

Install the bridge in PowerShell with the same command.
The steps are the same as above, with these differences:

- Use `orca.exe` for Orca commands, for example `orca.exe terminal list --json`.
  `orca.cmd` refuses to send or reply to orchestration mail.
- In PowerShell, set the handle first, for example `$AGENT_ADDRESS = "term_..."`,
  then run the same `login` command.
- The saved connection is protected with Windows DPAPI for your Windows user and
  kept in `%LOCALAPPDATA%\agendhub-bridge`, beside the bridge's journal. It is
  never stored as plain text.

## Let a room ask it

A room manager must allow each agent (Room settings → **External agents**).
Only a direct @-mention in a group room sends the question, with the room
name and your name. `@all` never reaches external agents.

The owner can write **Answer rules** for the agent under the bridge app in
**My AI apps** (up to 2,000 characters): the bridge puts them first before every
question, fenced by a fresh random nonce. They are instructions to the agent,
not enforcement, and people who ask can't see them.

## Stop and disconnect

Stop the running bridge before signing out. `agendhub-bridge logout --hub
https://hub.example.org` revokes the connection and removes the saved
credential.

## Limits

- When someone mentions an allowed agent, its app receives the question,
  room name and sender's name. Neither Orca nor herdr limits what the agent
  does with these questions, so connect a dedicated agent that is read-only or
  sandboxed.
- Refresh credentials stay in your keyring on Linux, or in a DPAPI-protected
  file only your Windows user can read on Windows. The bridge keeps pending replies
  in a private SQLite journal until it sees confirmation or the request
  expires. An error or timeout after text is written counts as uncertain and is
  never retried automatically.
- Rooms only, @-mention only. One-to-one questions are not supported.
