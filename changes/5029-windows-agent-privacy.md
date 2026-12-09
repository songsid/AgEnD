---
section: Fixed
---
- **A Windows agent that can't start safely is now refused up front, with the reason (#5029).** If another Windows account, such as Codex's Windows sandbox, can change the folder where AgEnD would keep a terminal-session Windows agent's files, AgEnD refuses before creating its topic or folder and suggests running each message separately or using WSL. It used to create the agent and remove it again seconds later with only "Change could not be applied."
