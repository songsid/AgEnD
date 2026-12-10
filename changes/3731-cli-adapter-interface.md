---
section: Changed
---
- **A new optional `cli_adapter` setting prepares for CLIs that don't run in a terminal (#3731).** Nothing changes today: `tmux`, the only value it accepts and the default, is how every agent already runs. Any other value is refused when the configuration loads, and a Windows runtime agent refuses the setting altogether. It can be set per agent or under `defaults`.
