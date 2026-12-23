---
section: Added
---
- **Sub-topics in the web chat (#5126).** Branch a conversation into a child chat: Branch into a sub-topic on a message, or New sub-topic in the chat header. The sub-topic is a copy of the agent with its own worktree and branch (or its own folder outside git), started from the recent messages and your brief. When you archive it, it writes a conclusion for the parent agent, and you can reopen it later. A sub-topic idle for 24 hours is archived, and an archived one is deleted after 30 days. If it has uncommitted changes, you're asked first. An agent can also propose one, and only your Start opens it. Up to 6 open per agent and 30 per Fleet. Web chat only for now.
