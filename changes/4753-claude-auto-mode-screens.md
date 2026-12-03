---
section: Fixed
---
- **Claude Code 2.1.334 auto-mode screens:** an agent started with permission prompts on no longer reports ready while Claude asks "Make auto mode your default permission mode?". AgEnD answers "No, keep manual mode", so the agent keeps the permission mode it was started with. "Auto mode can't check actions in this session" now waits in Needs you for a person; AgEnD never answers it.
- **MCP tool approvals in a long folder:** when Claude cuts its "Yes, and don't ask again …" option because the agent's folder path is long, the approval card in Needs you and the chat still offers Yes and No.
