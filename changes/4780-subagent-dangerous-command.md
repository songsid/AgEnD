---
section: Fixed
---
- **A subagent's dangerous command is declined again:** when a Claude Code agent's subagent ran a command Claude flagged as dangerous (its prompt reads "Bash command · from the general-purpose agent"), AgEnD left it waiting for you instead of answering No and telling the agent to rewrite it. It now declines it like the main agent's. A prompt AgEnD does hold for you shows its own answer buttons in Needs you, and a subagent's permission prompt while background agents run is now held with its buttons instead of going unnoticed.
