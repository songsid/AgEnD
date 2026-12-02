---
section: Fixed
---
- **Claude MCP tool confirmations wait for you:** When a Claude agent's MCP tool asks "Do you want to proceed?", the agent now shows in Needs you as waiting for permission, and AgEnD never presses a key on it. This covers the tool's own confirmation that asks even with bypass permissions on (`❯ No / Yes`, such as a connector's "Permanently delete …?"), which used to stall the agent with nothing in Needs you. It also covers the numbered prompt in a narrow pane. AgEnD used to read that one as a dangerous-command prompt and choose No, which refused the tool call without a word. Answer it in the agent's terminal.
