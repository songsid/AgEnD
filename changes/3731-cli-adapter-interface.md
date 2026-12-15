---
section: Changed
---
- **A new optional `cli_adapter` setting prepares for CLIs that don't run in a terminal (#3731).** `tmux`, the default, is how every agent already runs, so nothing changes for an agent that leaves it unset. An agent with a value this version doesn't have doesn't start, and a Windows runtime agent refuses the setting altogether. It can be set per agent or under `defaults`.
