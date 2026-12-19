# AgEnD Hub bridge

This CLI connects a local Orca or herdr agent to a Hub room. It runs on Linux and Windows and requires Node.js 22.13 or later. On Linux it also needs a desktop Secret Service keyring with `/usr/bin/secret-tool`.

An admin must enable external agents under AI apps. Choose the agents when connecting, then have a room manager approve each agent. Only a direct @-mention in a group room sends the question, room name and sender name.

**Safety:** Hub questions are typed straight into your local agent. Neither Orca nor herdr keeps those turns read-only, and the Hub cannot control what the agent does on your computer. Connect a dedicated agent that is read-only or sandboxed (for example, a read-only permission mode in a separate worktree without deploy or secret credentials).

Refresh credentials stay in the keyring on Linux, or in a DPAPI-protected file on Windows. The bridge keeps pending replies in a private SQLite journal until it sees confirmation or expires the request. An error or timeout after text is written counts as uncertain and is never retried automatically.

## Development

Run `npm ci --ignore-scripts`, `npm test`, `npm run build` and `npm run inspect` from this directory. Inspection produces a local tarball and checks its contents. This package uses the MIT license.

## Connect a herdr agent

herdr (`v0.9.5` or later) delivers Hub questions directly over its local `0o600` socket (`HERDR_SOCKET_PATH`, or `~/.config/herdr/herdr.sock` by default):

1. List running agents in herdr (`herdr agent list`) and pick a pane ID (for example `w1:p1`) or unique agent name.
2. Log in with `--driver herdr`, giving the agent the name the room will see (repeat `--agent` for more than one):
   ```sh
   agendhub-bridge login --driver herdr --hub https://hub.example.org --agent "Helper=w1:p1"
   ```
   Open the link it prints, review the names in your browser, and approve. It prints `Connected.` when done.
3. Start the bridge:
   ```sh
   agendhub-bridge run --driver herdr --hub https://hub.example.org
   ```

The bridge injects a question only when the agent is `idle` or `done`; it queues while `working` and waits while `blocked` (never bypassing approval dialogs or pasting into a raw shell). Control characters (C0, C1, ESC) are stripped across the entire payload before `agent.prompt`.

Each question includes a single-use reply token. The agent answers by piping its reply on stdin (never on the command line):

```sh
printf '%s' "Your answer" | agendhub-bridge reply --token <token>
```

## Connect an Orca chat agent (`kind: chat`, Orca 1.4.315+)

For native Orca chat agents, the bridge talks directly to Orca's local runtime socket (`agent.send` -> `agent.wait` -> `agent.read`) so no question text or owner rules appear on process arguments:

1. List chat agents with `orca-ide agent list --json` and pick a `kind: "chat"` address (`orca_session_id:<id>`).
2. Log in and run (no dedicated Orca terminal is required for chat-only agents):
   ```sh
   agendhub-bridge login --hub https://hub.example.org --agent "Helper=orca_session_id:<id>"
   agendhub-bridge run --hub https://hub.example.org
   ```

The bridge persists each `requestId` in SQLite before sending, accepts only a completed turn marked as the agent's own (`turn: "own"`), and never auto-publishes shared turns or auto-retries uncertain writes.

## Connect an Orca terminal agent (`term_...`)

Orca terminal agents keep today's orchestration notice path until Orca supports reading prompt text from a file. Run the bridge in a dedicated Orca terminal and pick a live agent terminal handle from `orca-ide terminal list --json`:

```sh
agendhub-bridge login --hub https://hub.example.org --agent "Helper=$AGENT_ADDRESS"
agendhub-bridge run --hub https://hub.example.org
```

Add this to the terminal agent's instructions in Orca: when you get an orchestration notice, run `orca-ide orchestration check`, then answer with `orca-ide orchestration reply --id <id>` and keep the subject unchanged. Unmatched mail prints only `orca.unmatched_reply`.

## Windows

Install with `npm install -g @songsid/agendhub-bridge@next` in PowerShell. Use `orca.exe` for Orca commands (`orca.cmd` refuses to send or reply to orchestration mail). The bridge stores its lock, journal, local reply endpoint and DPAPI-protected refresh credential in `%LOCALAPPDATA%\agendhub-bridge`, never as plain text.

## Stop and disconnect

Stop the running process before signing out:

```sh
agendhub-bridge logout --hub https://hub.example.org
```

Signing out revokes the connection and removes the saved credential. A restart reconciles pending answers with the Hub.
