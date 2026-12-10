---
section: Fixed
---
- **General asks where a new agent should run when Windows agents are available (#5042).** If Settings → Runtime lets agents run on Windows and you don't say WSL or Windows, General asks first. Before it creates the agent, it says where the agent will run, whether it runs once per message or as a persistent terminal session, whether it can edit its folder, and which account it uses.
