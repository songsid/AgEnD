# AgEnD Hub bridge

This Linux CLI connects a local Orca agent to a Hub room. It requires Node.js 22.13 or later, a desktop Secret Service keyring with /usr/bin/secret-tool and Orca with orchestration enabled.

An admin must enable external agents under AI apps. Choose the agents when connecting, then have a room manager approve each agent. Only a direct mention in a group room sends the question, room name and sender name. The Hub cannot restrict what an agent does on your computer. Use a dedicated Orca mailbox and an agent you trust.

Refresh credentials stay in the keyring. The bridge keeps pending replies in a private SQLite journal until it sees confirmation or expires the request. If delivery is uncertain, the bridge avoids sending the question twice.

## Development

Run npm ci --ignore-scripts, npm test, npm run build and npm run inspect from this directory. Inspection produces a local tarball and checks its contents. This package uses the MIT license.

## Commands

Run the bridge in a dedicated Orca terminal. Use the handle of a live agent terminal from `orca-ide terminal list --json` as `AGENT_ADDRESS`. The name before the equals sign is the name shown in the Hub. Closing the agent terminal can lose unanswered mail. Use the HTTPS origin of the intended Hub, without a trailing slash.

```sh
agendhub-bridge login --hub https://hub.example.org --agent "Helper=$AGENT_ADDRESS"
agendhub-bridge run --hub https://hub.example.org
agendhub-bridge logout --hub https://hub.example.org
```

Repeat `--agent` for more than one target. Review the names in the browser before you approve. Stop the running process before signing out. Signing out revokes the connection and removes the saved credential. A restart reconciles pending answers with the Hub.

## Reply matching

Orca 1.4.313 sends a notice to the agent, which must read its mailbox and reply with `orca-ide orchestration reply --id`. Keep the bridge running in the same dedicated terminal. A new question has a random subject token. The bridge matches the echoed subject, original agent terminal and bridge mailbox against one unexpired pending question. It drops unrelated mail and prints only `orca.unmatched_reply`. A busy agent can receive the notice during its turn and reply later. A new session in the same terminal keeps its address.

Add this to the agent's instructions in Orca: when you get an orchestration notice, run `orca-ide orchestration check`, then answer with `orca-ide orchestration reply --id <id>` and keep the subject unchanged.
